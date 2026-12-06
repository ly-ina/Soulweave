#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-gold.mjs —— 真人金标集检索基准（不切时间、不合成正例）。
 *
 * 与 bench-replay 的分工：
 *   bench-replay 测「历史回放时矩阵能不能自己长对」，正例是合成的；
 *   bench-gold   测「给定一条真实问法，能不能捞回当时那条记忆」，gold 是人工标的。
 *
 * 用法：
 *   node scripts/bench-gold.mjs
 *   node scripts/bench-gold.mjs --gold=bench/gold-50.jsonl --out=E:/tmp/gold.json
 *   node scripts/bench-gold.mjs --db=C:/.../soul-memory.db --k=5
 */
import '../io-node.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummaries, scenePicker, searchSummariesHybrid, RETRIEVAL_QUERY_INSTRUCTION } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const GOLD = arg('gold', 'bench/gold-50.jsonl')
const OUT = arg('out', `E:/dsh_work/lanxi/tmp/bench-gold-${stamp()}.json`)
const K = Number(arg('k', 5))
const EMBEDDER = arg('embedder', 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs')
const MODEL = arg('model', 'E:/dsh_work/models/')
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'
const TAU = Number(arg('tau', 0))
const MIN_DF = Number(arg('min-df', 2))
const MAX_DF_RATIO = Number(arg('max-df-ratio', 0.2))

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}
const ratio = (n, d) => (d ? n / d : 0)
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0)

function loadGold(path) {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
}

function decodeVec(blob) {
  if (!blob) return null
  if (blob instanceof Float32Array) return blob
  const u8 = blob instanceof Uint8Array ? blob : new Uint8Array(blob)
  const copy = new Uint8Array(u8.byteLength)
  copy.set(u8)
  return new Float32Array(copy.buffer)
}
const cosine = (a, b) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

function metrics(ranked, gold) {
  const goldSet = new Set(gold)
  const topK = ranked.slice(0, K)
  const hitK = topK.filter((id) => goldSet.has(id)).length
  const first = ranked.findIndex((id) => goldSet.has(id))
  let dcg = 0
  topK.forEach((id, i) => {
    if (goldSet.has(id)) dcg += 1 / Math.log2(i + 2)
  })
  const idcg = [...Array(Math.min(goldSet.size, K)).keys()].reduce((s, i) => s + 1 / Math.log2(i + 2), 0)
  return {
    recall: ratio(hitK, Math.min(goldSet.size, K)),
    hit1: ranked[0] && goldSet.has(ranked[0]) ? 1 : 0,
    mrr: first >= 0 ? 1 / (first + 1) : 0,
    ndcg: idcg ? dcg / idcg : 0,
    falseRate: topK.length ? 1 - ratio(hitK, topK.length) : 1,
    topK,
  }
}

function summarize(rows, zoneRows = []) {
  const avg = (k) => mean(rows.map((r) => r[k]))
  return {
    n: rows.length,
    recall: +avg('recall').toFixed(3),
    hit1: +avg('hit1').toFixed(3),
    mrr: +avg('mrr').toFixed(3),
    ndcg: +avg('ndcg').toFixed(3),
    falseRate: +avg('falseRate').toFixed(3),
    zonePurity: zoneRows.length ? +mean(zoneRows).toFixed(3) : null,
  }
}

// ---- 1. 读全库（含 memprobe t=0，金标不按时间切） ----
const db = new DatabaseSync(DB_PATH, { readOnly: true })
const summaries = db
  .prepare(`SELECT id, sid, turn, zone, layer, text FROM summary WHERE layer='search' AND text <> ''`)
  .all()
const byId = new Map(summaries.map((s) => [s.id, s]))
const zoneById = new Map(summaries.map((s) => [s.id, s.zone]))
const gold = loadGold(GOLD)
const missing = gold.flatMap((g) => g.gold.filter((id) => !byId.has(id)).map((id) => `${g.id}->${id}`))
if (missing.length) {
  console.error(`gold 有 ${missing.length} 个 id 不在库里：`, missing.slice(0, 5))
  process.exit(1)
}
console.log(`库 ${DB_PATH}\nsummary ${summaries.length} · gold ${gold.length} 条 · K=${K}`)

// ---- 2. FTS 临时表（全库 frag） ----
const tok = createTokenizer()
db.exec('CREATE VIRTUAL TABLE temp.frag_fts USING fts5(frag_id UNINDEXED, toks)')
const insFts = db.prepare('INSERT INTO temp.frag_fts(frag_id, toks) VALUES (?,?)')
const fragRows = db.prepare(`SELECT id, text FROM frag WHERE text <> ''`).all()
db.exec('BEGIN')
for (const f of fragRows) insFts.run(f.id, tok.tokenize(f.text).join(' '))
db.exec('COMMIT')
const fragToSum = new Map()
for (const r of db.prepare(`SELECT frag_id, summary_id FROM frag_summary`).all()) {
  if (byId.has(r.summary_id)) fragToSum.set(r.frag_id, r.summary_id)
}
const ftsQuery = db.prepare(
  `SELECT frag_id, bm25(frag_fts) AS score FROM temp.frag_fts
    WHERE frag_fts MATCH ? ORDER BY score LIMIT 400`,
)
console.log(`FTS：frag ${fragRows.length} 条`)

// ---- 3. 向量（直接读 summary_vec，不重算全库） ----
const vecById = new Map()
for (const r of db.prepare(`SELECT summary_id, vec FROM summary_vec WHERE model = ?`).all(MODEL_ID)) {
  const v = decodeVec(r.vec)
  if (v) vecById.set(r.summary_id, v)
}
console.log(`向量：summary_vec ${vecById.size} 条`)

const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL })
// 查询侧必须和产品一致带检索指令（文档侧 summary_vec 不带），
// 否则 bench 与线上是两套编码，分数不可比。
const qVecs = await emb.embed(gold.map((g) => RETRIEVAL_QUERY_INSTRUCTION + g.query))
emb.close?.()
console.log(`query 向量：${qVecs.length} 条`)

// ---- 4. 检索器 ----
function runFts(qtext) {
  const terms = [...new Set(tok.tokenize(qtext))]
  if (!terms.length) return []
  const match = terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ')
  let rows
  try {
    rows = ftsQuery.all(match)
  } catch {
    return []
  }
  const best = new Map()
  for (const r of rows) {
    const sid = fragToSum.get(r.frag_id)
    if (!sid) continue
    const score = -Number(r.score)
    if (!best.has(sid) || score > best.get(sid)) best.set(sid, score)
  }
  return [...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
}

function runGraph(qtext, scenePick, extra = {}) {
  return searchSummaries(db, qtext, {
    limit: K, expand: 1, tokenizer: tok, scenePick,
    minDf: MIN_DF, maxDfRatio: MAX_DF_RATIO, minAssoc: TAU,
    ...extra,
  }).map((x) => x.summary.id)
}

// 词网当独立召回通道：不按稀有度硬过滤（minDf/maxDfRatio 全放开），
// 只按词面覆盖与关联打分。用来测「锚点是情景组合、不是稀有词」这条假设。
function runWordNetLoose(qtext, expand = 0, limit = 20) {
  return searchSummaries(db, qtext, {
    limit, expand, tokenizer: tok, minDf: 1, maxDfRatio: 1, minAssoc: 0,
  }).map((x) => x.summary.id)
}

// RRF 融合：向量 top50 + 词网 top20（不按稀有度过滤）。词网是独立召回通道，
// 不是向量候选池里的加成项——这是 2026-11-29 15:58 伊纳纠正后的正确接法。
function rrfWordNet(qv, qtext, wv = 2, ww = 1, expand = 1, depth = 20, k = 60) {
  const vs = vectorScored(qv, 50)
  const ws = runWordNetLoose(qtext, expand, depth)
  const m = new Map()
  vs.forEach((x, i) => m.set(x.id, (m.get(x.id) || 0) + wv / (k + i + 1)))
  ws.forEach((id, i) => m.set(id, (m.get(id) || 0) + ww / (k + i + 1)))
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
}

// 情景锚点 = 多个查询词在同一摘要里共同出现（coverage），不是单个稀有词。
// 单字/纯符号丢掉；覆盖率只数不同 kw，避免长摘要靠重复刷分。
function coverageChannel(qtext, minMatch = 2, limit = 20) {
  const terms = [...new Set(tok.tokenize(qtext).filter((t) => t.length >= 2))]
  if (terms.length < minMatch) return []
  return db.prepare(
    `SELECT l.summary_id AS id, COUNT(DISTINCT l.kw_id) AS cov, SUM(l.weight) AS w
       FROM kw_link l JOIN kw k ON k.id = l.kw_id
      WHERE k.term IN (${terms.map(() => '?').join(',')})
      GROUP BY l.summary_id HAVING cov >= ? ORDER BY cov DESC, w DESC LIMIT ?`,
  ).all(...terms, minMatch, limit).map((r) => r.id)
}

function coverageFuse(qv, qtext, boost, minMatch = 2, limit = 20) {
  const vs = vectorScored(qv, 50)
  const cov = coverageChannel(qtext, minMatch, limit)
  const maxCov = Math.max(1, ...cov.map((id) => 1))
  const m = new Map(vs.map((x) => [x.id, x.sim]))
  for (const id of cov) {
    if (!m.has(id)) {
      const v = vecById.get(id)
      if (v) m.set(id, cosine(qv, v))
    }
  }
  const covSet = new Set(cov)
  return [...m.entries()]
    .map(([id, sim]) => ({ id, score: sim + (covSet.has(id) ? boost : 0) }))
    .sort((a, b) => b.score - a.score).slice(0, K).map((x) => x.id)
}

function rrfWordNet2(qv, qtext, wv = 2, ww = 1, minMatch = 2, k = 60) {
  const vs = vectorScored(qv, 50)
  const ws = coverageChannel(qtext, minMatch, 20)
  const m = new Map()
  vs.forEach((x, i) => m.set(x.id, (m.get(x.id) || 0) + wv / (k + i + 1)))
  ws.forEach((id, i) => m.set(id, (m.get(id) || 0) + ww / (k + i + 1)))
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
}

// 置信门控：向量 top1 足够像就信向量；不确定时才让词网 coverage 补召回。
function gateFuse(qv, qtext, thr, boost = 0.15) {
  const vs = vectorScored(qv, 50)
  if (!vs.length) return []
  if (vs[0].sim >= thr) return vs.slice(0, K).map((x) => x.id)
  return coverageFuse(qv, qtext, boost)
}

function runGraphScene(qtext, qv) {
  if (!qv) return []
  const pick = scenePicker(db, qv, { model: MODEL_ID, maxScenes: 2 })
  return runGraph(qtext, pick)
}

function vectorScored(qv, n = 100) {
  if (!qv) return []
  const scored = []
  for (const [id, v] of vecById) scored.push({ id, sim: cosine(qv, v) })
  return scored.sort((a, b) => b.sim - a.sim).slice(0, n)
}

function runVector(qv) {
  return vectorScored(qv, K).map((x) => x.id)
}

function graphScored(qtext, scenePick, n = 200) {
  return searchSummaries(db, qtext, {
    limit: n, expand: 1, tokenizer: tok, scenePick,
    minDf: MIN_DF, maxDfRatio: MAX_DF_RATIO, minAssoc: TAU,
  }).map((x) => ({ id: x.summary.id, score: x.score }))
}

// 向量先召 top-N，词网只做重排/加成（不把词网自己的候选塞进来）。
function vectorGraphRerank(qv, qtext, lambda, scenePick = null, n = 50) {
  const vs = vectorScored(qv, n)
  if (!vs.length) return []
  const gs = graphScored(qtext, scenePick, 300)
  const maxG = gs[0]?.score || 1
  const gmap = new Map(gs.map((x) => [x.id, x.score / maxG]))
  return vs
    .map((x) => ({ id: x.id, score: x.sim + lambda * (gmap.get(x.id) || 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, K)
    .map((x) => x.id)
}

// 锚点加成：向量召回，但候选里若含查询中的稀有关键词（df<=20）则加分。
// 词网只负责「准」——稀有词/标识符命中；语义仍由向量负责。
const dfStmt = db.prepare('SELECT SUM(df) AS df FROM kw WHERE term = ?')
function rareTerms(qtext, maxDf = 20) {
  return [...new Set(tok.tokenize(qtext))].filter((t) => (Number(dfStmt.get(t)?.df) || 0) <= maxDf)
}
function vectorGraphAnchor(qv, qtext, boost, n = 50, lambda = 0, maxDf = 20) {
  const vs = vectorScored(qv, n)
  if (!vs.length) return []
  const rare = rareTerms(qtext, maxDf)
  const has = rare.length
    ? db.prepare(
        `SELECT 1 AS hit FROM kw_link l JOIN kw k ON k.id = l.kw_id
          WHERE l.summary_id = ? AND k.term IN (${rare.map(() => '?').join(',')}) LIMIT 1`,
      )
    : null
  let gmap = new Map()
  if (lambda > 0) {
    const gs = graphScored(qtext, null, 300)
    const maxG = gs[0]?.score || 1
    gmap = new Map(gs.map((x) => [x.id, x.score / maxG]))
  }
  return vs
    .map((x) => ({
      id: x.id,
      score: x.sim + lambda * (gmap.get(x.id) || 0) + (has && has.get(x.id, ...rare) ? boost : 0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, K)
    .map((x) => x.id)
}

// 锚点当召回通道（不是重排）：向量 top50 ∪ 稀有词命中的摘要，再统一打分。
// 这是唯一能证明词网「补召回」而不是「重排」的臂。
function anchorUnion(qv, qtext, boost, maxDf = 20, extra = 300) {
  const vs = vectorScored(qv, 50)
  if (!vs.length) return []
  const rare = rareTerms(qtext, maxDf)
  const cand = new Map(vs.map((x) => [x.id, x.sim]))
  const anchorIds = new Set()
  if (rare.length) {
    const rows = db.prepare(
      `SELECT DISTINCT l.summary_id AS id, SUM(l.weight) AS w
         FROM kw_link l JOIN kw k ON k.id = l.kw_id
        WHERE k.term IN (${rare.map(() => '?').join(',')})
        GROUP BY l.summary_id ORDER BY w DESC LIMIT ?`,
    ).all(...rare, extra)
    for (const r of rows) {
      anchorIds.add(r.id)
      if (!cand.has(r.id)) {
        const v = vecById.get(r.id)
        if (v) cand.set(r.id, cosine(qv, v))
      }
    }
  }
  return [...cand.entries()]
    .map(([id, sim]) => ({ id, score: sim + (anchorIds.has(id) ? boost : 0) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, K)
    .map((x) => x.id)
}

function fullVectorRank(qv, goldId) {
  if (!qv) return null
  const all = vectorScored(qv, Number.MAX_SAFE_INTEGER)
  const i = all.findIndex((x) => x.id === goldId)
  return i >= 0 ? i + 1 : null
}

function quotaMerge(g, v, gN, vN) {
  const out = []
  for (let i = 0; i < Math.max(gN, vN); i++) {
    if (g[i] && !out.includes(g[i])) out.push(g[i])
    if (v[i] && !out.includes(v[i])) out.push(v[i])
  }
  return out.slice(0, K)
}

function rrfMerge(lists) {
  const score = new Map()
  for (const list of lists) {
    list.forEach((id, i) => score.set(id, (score.get(id) || 0) + 1 / (60 + i + 1)))
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
}

// ---- 5. 跑 ----
const anchorCfgs = []
for (const maxDf of [5, 10, 20, 50]) {
  for (const boost of [0.01, 0.02, 0.04, 0.08, 0.16]) {
    anchorCfgs.push({ name: `a${maxDf}b${String(Math.round(boost * 100)).padStart(2, '0')}`, maxDf, boost })
  }
}
anchorCfgs.push({ name: 'a20u08', maxDf: 20, boost: 0.08, union: true })
const result = {
  fts: [], graph: [], graphScene: [], graphCluster: [], graphExpand: [], graphCE: [],
  vector: [], hybrid32: [], hybrid14: [], rrf: [],
  vg05: [], vg10: [], vg20: [], vg30: [], vg50: [], vgs10: [],
  wn10: [], wne10: [],
  rw21: [], rw11: [], rw31: [], rw21n: [],
  cov: [], cf08: [], cf15: [], cw21: [], cw31: [],
  g50: [], g55: [], g60: [],

}
const zones = Object.fromEntries(Object.keys(result).map((k) => [k, []]))
const details = []

for (let i = 0; i < gold.length; i++) {
  const g = gold[i]
  const qv = qVecs[i]
  const fts = runFts(g.query)
  const graph = runGraph(g.query)
  const graphCluster = runGraph(g.query, null, { clusterCap: true })
  const graphExpand = runGraph(g.query, null, { clusterExpand: true })
  const graphCE = runGraph(g.query, null, { clusterCap: true, clusterExpand: true })
  const graphScene = runGraphScene(g.query, qv)
  const wn10 = runWordNetLoose(g.query, 0, 20)
  const wne10 = runWordNetLoose(g.query, 1, 20)
  const rw21 = rrfWordNet(qv, g.query, 2, 1, 1)
  const rw11 = rrfWordNet(qv, g.query, 1, 1, 1)
  const rw31 = rrfWordNet(qv, g.query, 3, 1, 1)
  const rw21n = rrfWordNet(qv, g.query, 2, 1, 0)
  const cov = coverageChannel(g.query, 2, 20)
  const cf08 = coverageFuse(qv, g.query, 0.08)
  const cf15 = coverageFuse(qv, g.query, 0.15)
  const cw21 = rrfWordNet2(qv, g.query, 2, 1, 2)
  const cw31 = rrfWordNet2(qv, g.query, 3, 1, 2)
  const g50 = gateFuse(qv, g.query, 0.50)
  // 产品口径：soul_recall 实际走的混合检索（向量主导 + 词图/BM25 补召回 + entry 先验）
  const product = searchSummariesHybrid(db, g.query, {
    limit: K, expand: 1, tokenizer: tok, queryVec: qv, vectorModel: MODEL_ID,
  }).map((h) => h.summary.id)
  const g55 = gateFuse(qv, g.query, 0.55)
  const g60 = gateFuse(qv, g.query, 0.60)
  const vecTop1 = qv ? (vectorScored(qv, 1)[0]?.sim ?? null) : null
  const vector = runVector(qv)
  const hybrid32 = quotaMerge(graph, vector, 3, 2)
  const hybrid14 = quotaMerge(graph, vector, 1, 4)
  const rrf = rrfMerge([graph, vector])
  // 向量 top1 钉死，其余名次交给融合：历史 fusion-report 的 pin1 策略。
  const pin1Bench = vector.length ? [vector[0], ...rrf.filter((id) => id !== vector[0])].slice(0, K) : rrf.slice(0, K)
  // 2026-12-06：bench 自拼的 pin1 不代表产品行为——产品 pin1 在 retrieve 内部算，
  // 且块级召回已接进融合。这里 pin1 直接取 product，旧算法留作 pin1Bench 供历史对照。
  const pin1 = product
  const pick = qv ? scenePicker(db, qv, { model: MODEL_ID, maxScenes: 2 }) : null
  const vg05 = vectorGraphRerank(qv, g.query, 0.05)
  const vg10 = vectorGraphRerank(qv, g.query, 0.1)
  const vg20 = vectorGraphRerank(qv, g.query, 0.2)
  const vg30 = vectorGraphRerank(qv, g.query, 0.3)
  const vg50 = vectorGraphRerank(qv, g.query, 0.5)
  const vgs10 = vectorGraphRerank(qv, g.query, 0.1, pick)
  const vgA03 = vectorGraphAnchor(qv, g.query, 0.03)
  const vgA06 = vectorGraphAnchor(qv, g.query, 0.06)
  const vgA12 = vectorGraphAnchor(qv, g.query, 0.12)
  const vgX = vectorGraphAnchor(qv, g.query, 0.03, 50, 0.1)
  const vgY = vectorGraphAnchor(qv, g.query, 0.06, 50, 0.1)

  const anchorArms = {}
  for (const c of anchorCfgs) {
    anchorArms[c.name] = c.union
      ? anchorUnion(qv, g.query, c.boost, c.maxDf)
      : vectorGraphAnchor(qv, g.query, c.boost, 50, 0, c.maxDf)
  }
  const named = { fts, graph, graphScene, graphCluster, graphExpand, graphCE, vector, product, hybrid32, hybrid14, rrf, pin1, pin1Bench, vg05, vg10, vg20, vg30, vg50, vgs10, wn10, wne10, rw21, rw11, rw31, rw21n, cov, cf08, cf15, cw21, cw31, g50, g55, g60, ...anchorArms }
  for (const [name, ranked] of Object.entries(named)) {
    ;(result[name] ||= []).push(metrics(ranked, g.gold))
    const top = ranked.slice(0, K)
    ;(zones[name] ||= []).push(top.length ? top.filter((id) => zoneById.get(id) === byId.get(g.gold[0])?.zone).length / top.length : 0)
  }
  const qset = new Set(tok.tokenize(g.query))
  const goldTerms = new Set(tok.tokenize(byId.get(g.gold[0]).text))
  const shared = [...qset].filter((t) => goldTerms.has(t))
  const rareQ = rareTerms(g.query, 20)
  const goldKw = new Set(db.prepare('SELECT k.term FROM kw_link l JOIN kw k ON k.id = l.kw_id WHERE l.summary_id = ?').all(g.gold[0]).map((r) => r.term))
  const rareGold = rareQ.filter((t) => goldKw.has(t))
  details.push({
    id: g.id, type: g.type, query: g.query, gold: g.gold,
    overlap: shared.length, shared: shared.slice(0, 12),
    vecRankFull: qv ? fullVectorRank(qv, g.gold[0]) : null,
    vecTop1,
    rare: rareQ, rareGold,
    ranks: Object.fromEntries(Object.entries(named).map(([k, v]) => [k, v.indexOf(g.gold[0]) >= 0 ? v.indexOf(g.gold[0]) + 1 : null])),
    topK: Object.fromEntries(Object.entries(named).map(([k, v]) => [k, v.slice(0, K)])),
  })
}

const report = {
  at: new Date().toISOString(),
  db: DB_PATH,
  gold: GOLD,
  k: K,
  corpus: { summaries: summaries.length, vectors: vecById.size, frags: fragRows.length },
  overall: Object.fromEntries(Object.keys(result).map((k) => [k, summarize(result[k], zones[k])])),
  byType: {},
  details,
}
const reportTypes = [...new Set(gold.map((g) => g.type))]
for (const type of reportTypes) {
  const idx = gold.map((g, i) => (g.type === type ? i : -1)).filter((i) => i >= 0)
  report.byType[type] = Object.fromEntries(
    Object.keys(result).map((k) => [k, summarize(idx.map((i) => result[k][i]), idx.map((i) => zones[k][i]))]),
  )
}
const comb = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r }
const signP = (win, loss) => { const n = win + loss; if (!n) return 1; let tail = 0; for (let i = 0; i <= Math.min(win, loss); i++) tail += comb(n, i); return Math.min(1, (2 * tail) / 2 ** n) }
report.compare = {}
for (const arm of Object.keys(result)) {
  if (arm === 'vector') continue
  const rows = []
  let w1 = 0, l1 = 0, wr = 0, lr = 0
  for (let i = 0; i < gold.length; i++) {
    const a = result[arm][i], b = result.vector[i]
    const dh = a.hit1 - b.hit1
    if (dh > 0) w1++
    else if (dh < 0) l1++
    const dr = a.recall - b.recall
    if (dr > 0) wr++
    else if (dr < 0) lr++
    if (dh !== 0 || dr !== 0) rows.push({ id: gold[i].id, type: gold[i].type, query: gold[i].query, hit1: [b.hit1, a.hit1], recall: [b.recall, a.recall] })
  }
  report.compare[arm] = { hit1: { win: w1, loss: l1, p: signP(w1, l1) }, recall: { win: wr, loss: lr, p: signP(wr, lr) }, changed: rows }
}
writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8')

console.log('\n整体：')
for (const [k, v] of Object.entries(report.overall)) {
  console.log(`${k.padEnd(10)} R@${K} ${v.recall.toFixed(3)}  Hit@1 ${v.hit1.toFixed(3)}  MRR ${v.mrr.toFixed(3)}  nDCG ${v.ndcg.toFixed(3)}  误召回 ${v.falseRate.toFixed(3)}`)
}
for (const type of reportTypes) {
  console.log(`\n${type} (n=${report.byType[type].fts.n})：`)
  for (const [k, v] of Object.entries(report.byType[type])) {
    console.log(`${k.padEnd(10)} R@${K} ${v.recall.toFixed(3)}  Hit@1 ${v.hit1.toFixed(3)}  MRR ${v.mrr.toFixed(3)}`)
  }
}
console.log(`\nJSON → ${OUT}`)
db.close()

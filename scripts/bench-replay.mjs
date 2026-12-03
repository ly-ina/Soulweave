#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-replay.mjs —— 历史回放消融基准。
 *
 * 目的：在这个库还只有「原文库 + 普通检索」时，给矩阵层（kw 图）一个可重复的
 * 对照数字，而不是靠「感觉好用」。做法：
 *
 *   1. 读全库 summary，按 t 升序切两段：前 60% = 冷启动语料，后 40% = 查询来源。
 *   2. 只用前段**重建一个隔离的内存矩阵**（summary / kw / kw_link，权重与
 *      core/tree/ingest.mjs 一致：tf × log(1 + N/df)，每条 summary 留 top-8 词）。
 *   3. 从后段抽样本当 query，正例有两种造法：
 *        --mode=weak     （默认）共享 ≥2 个稀有词，Jaccard 最高的前段 summary。
 *                        只测直接命中，图扩散没有用武之地。
 *        --mode=semantic 用本地 bge-small 算余弦，取 cosine ≥ --sim、且与 query
 *                        **不共享任何词**的前段 summary。这才是「同话题不同词」。
 *   4. 对照组：
 *        A. frag-fts   —— 前段原文用同一 tokenizer 切词后建 FTS5，BM25 排序
 *        C. kw-graph   —— core/tree/retrieve.mjs 的 searchSummaries
 *        D. vector     —— 纯余弦 topK（只在 semantic 模式，当天花板参考）
 *   5. 指标：Recall@5 / Hit@1 / MRR / 误召回率（top5 中不属正例的比例）。
 *
 * 局限：semantic 模式的 ground truth 来自另一个模型，不是人工标注；它能证明
 * 「有没有跟上语义」，不能证明「人觉得对不对」。人工标注是下一关。
 *
 * 用法：
 *   node scripts/bench-replay.mjs
 *   node scripts/bench-replay.mjs --mode=semantic --samples=200 --sim=0.75
 *   node scripts/bench-replay.mjs --mode=semantic --embedder=E:/dsh_work/lanxi/tools/semantic-search/embed.mjs
 */
import '../io-node.mjs' // 必须先装配宿主 IO，否则 terms.mjs 的 existsSync 恒 false、词表读不进
import { DatabaseSync } from 'node:sqlite'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createTokenizer } from '../core/tree/terms.mjs'
import { searchSummaries, scenePicker } from '../core/tree/retrieve.mjs'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const DEFAULT_EMBEDDER = 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'
const DEFAULT_MODEL = 'E:/dsh_work/models/' // 模型父目录；modelId 由 embed.mjs 默认给 Xenova/bge-small-zh-v1.5
const TOPK = 8 // 与 ingest.mjs 的 rec.topk 默认值一致

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const DB_PATH = arg('db', DEFAULT_DB)
const SAMPLES = Number(arg('samples', 200))
const K = Number(arg('k', 5))
const CUTOFF = Number(arg('cutoff', 0.6))
const SEED = Number(arg('seed', 42))
const MIN_SHARED = Number(arg('min-shared', 2))
const MODE = arg('mode', 'weak')
const SIM = Number(arg('sim', 0.75))
const EMBEDDER = arg('embedder', DEFAULT_EMBEDDER)
const MODEL = arg('model', DEFAULT_MODEL)
const OUT = arg('out', `E:/dsh_work/lanxi/tmp/bench-replay-${MODE}-${stamp()}.json`)

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

// ---- 固定种子随机（mulberry32），保证可复现 ----
function rng(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function shuffle(arr, rand) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
function mean(xs) {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0
}
function ratio(n, d) {
  return d ? n / d : 0
}
function iso(t) {
  return new Date(Number(t)).toISOString().replace('T', ' ').slice(0, 19)
}
function cosine(a, b) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s // 两边都已归一化
}

// ---- 1. 读前段 summary ----
const db = new DatabaseSync(DB_PATH, { readOnly: true })
const all = db
  .prepare(
    `SELECT id, sid, turn, zone, layer, text, t
       FROM summary
      WHERE t > 0 AND text <> ''
      ORDER BY t ASC, id ASC`,
  )
  .all()
if (all.length < 50) {
  console.error(`summary 太少（${all.length}），这个库还不适合做回放基准。`)
  process.exit(1)
}
const cutIdx = Math.max(1, Math.min(all.length - 1, Math.floor(all.length * CUTOFF)))
const oldPart = all.slice(0, cutIdx)
const newPart = all.slice(cutIdx)
const cutoffT = oldPart[oldPart.length - 1].t
console.log(
  `库 ${DB_PATH}\nsummary ${all.length} → 前段 ${oldPart.length}（t<${cutoffT}，${iso(cutoffT)}）` +
    ` / 后段 ${newPart.length}（t≥${newPart[0].t}，${iso(newPart[0].t)}）· mode=${MODE}`,
)

// ---- 2. 在前段上重建隔离矩阵 ----
const tok = createTokenizer()
const mem = new DatabaseSync(':memory:')
mem.exec(`
  CREATE TABLE summary (
    id TEXT PRIMARY KEY, sid TEXT NOT NULL, turn INTEGER NOT NULL,
    zone TEXT NOT NULL DEFAULT 'misc', layer TEXT NOT NULL DEFAULT 'search',
    text TEXT NOT NULL, t INTEGER NOT NULL
  );
  CREATE TABLE kw (
    id INTEGER PRIMARY KEY, term TEXT NOT NULL, scene TEXT NOT NULL DEFAULT '',
    df INTEGER NOT NULL DEFAULT 0, UNIQUE(term, scene)
  );
  CREATE TABLE kw_link (
    summary_id TEXT NOT NULL, kw_id INTEGER NOT NULL, tf INTEGER NOT NULL DEFAULT 1,
    weight REAL NOT NULL DEFAULT 1, PRIMARY KEY (summary_id, kw_id)
  );
  CREATE INDEX kw_link_k ON kw_link(kw_id);
  CREATE INDEX kw_link_s ON kw_link(summary_id);
`)

const memTerms = new Map() // summaryId -> Map(term -> tf)
const kwId = new Map() // term -> id
const insSum = mem.prepare('INSERT INTO summary(id,sid,turn,zone,layer,text,t) VALUES (?,?,?,?,?,?,?)')
const insKw = mem.prepare('INSERT INTO kw(term,scene,df) VALUES (?,?,0) ON CONFLICT(term,scene) DO NOTHING')
const findKw = mem.prepare('SELECT id FROM kw WHERE term = ? AND scene = ?')
const insLink = mem.prepare('INSERT OR REPLACE INTO kw_link(summary_id,kw_id,tf,weight) VALUES (?,?,?,1)')

mem.exec('BEGIN')
for (const s of oldPart) {
  insSum.run(s.id, s.sid, s.turn, s.zone, s.layer, s.text, s.t)
  const tf = new Map()
  for (const term of tok.tokenize(s.text)) tf.set(term, (tf.get(term) || 0) + 1)
  memTerms.set(s.id, tf)
  for (const [term, f] of tf) {
    insKw.run(term, '')
    let id = kwId.get(term)
    if (!id) {
      id = findKw.get(term, '')?.id
      kwId.set(term, id)
    }
    insLink.run(s.id, id, f)
  }
}
mem.exec('COMMIT')

// df + 权重（与 ingest.mjs 同式），再每条 summary 砍到 top-8
mem.exec('BEGIN')
mem.exec('UPDATE kw SET df=(SELECT COUNT(*) FROM kw_link WHERE kw_id=kw.id)')
const N = oldPart.length
const linkStmt = mem.prepare('SELECT kw_id, tf FROM kw_link WHERE summary_id=?')
const updW = mem.prepare('UPDATE kw_link SET weight=? WHERE summary_id=? AND kw_id=?')
const delLink = mem.prepare('DELETE FROM kw_link WHERE summary_id=? AND kw_id=?')
const dfOf = mem.prepare('SELECT df FROM kw WHERE id=?')
for (const s of oldPart) {
  const scored = []
  for (const r of linkStmt.all(s.id)) {
    const df = Math.max(1, Number(dfOf.get(r.kw_id)?.df) || 1)
    const w = Number((r.tf * Math.log(1 + N / df)).toFixed(4))
    if (w > 0) {
      updW.run(w, s.id, r.kw_id)
      scored.push([r.kw_id, w])
    } else delLink.run(s.id, r.kw_id)
  }
  scored.sort((a, b) => b[1] - a[1])
  for (const [kid] of scored.slice(TOPK)) delLink.run(s.id, kid)
}
mem.exec('COMMIT')
const withTerms = [...memTerms.values()].filter((m) => m.size > 0).length
const avgTerms = [...memTerms.values()].reduce((s, m) => s + m.size, 0) / Math.max(1, memTerms.size)
console.log(
  `内存矩阵：summary ${oldPart.length} / 有词 ${withTerms} / 平均词 ${avgTerms.toFixed(2)}` +
    ` / kw ${mem.prepare('SELECT COUNT(*) c FROM kw').get().c} / link ${mem.prepare('SELECT COUNT(*) c FROM kw_link').get().c}`,
)

const dfMap = new Map(mem.prepare('SELECT term, df FROM kw').all().map((r) => [r.term, r.df]))
const oldIds = new Set(oldPart.map((s) => s.id))
const zoneById = new Map(all.map((s) => [s.id, s.zone]))
const zonePurity = (ids, zone) => {
  const top = ids.slice(0, K)
  return top.length ? top.filter((id) => zoneById.get(id) === zone).length / top.length : 0
}
const oldTf = memTerms
const rare = (term) => {
  const df = dfMap.get(term) || 0
  return df > 0 && df <= Math.max(3, Math.floor(oldPart.length * 0.02))
}
function sharedRare(qtf, sTf) {
  let shared = 0
  for (const [t] of qtf) {
    if (!rare(t)) continue
    if (sTf.has(t)) shared++
  }
  return shared
}
function sharedAny(qtf, sTf) {
  for (const [t] of qtf) if (sTf.has(t)) return true
  return false
}

// ---- 3. 前段原文建 FTS5（同一 tokenizer 切词） ----
db.exec('CREATE VIRTUAL TABLE temp.frag_fts USING fts5(frag_id UNINDEXED, toks)')
const insFts = db.prepare('INSERT INTO temp.frag_fts(frag_id, toks) VALUES (?,?)')
const fragRows = db
  .prepare(`SELECT id, text FROM frag WHERE t > 0 AND t < ? AND text <> ''`)
  .all(cutoffT)
db.exec('BEGIN')
for (const f of fragRows) insFts.run(f.id, tok.tokenize(f.text).join(' '))
db.exec('COMMIT')
console.log(`前段原文 FTS5：${fragRows.length} 条 frag`)

const fragToSum = new Map()
for (const r of db
  .prepare(
    `SELECT fs.frag_id, fs.summary_id FROM frag_summary fs
       JOIN summary s ON s.id = fs.summary_id
      WHERE s.t < ?`,
  )
  .all(cutoffT)) {
  if (oldIds.has(r.summary_id)) fragToSum.set(r.frag_id, r.summary_id)
}
const ftsQuery = db.prepare(
  `SELECT frag_id, bm25(frag_fts) AS score FROM temp.frag_fts
    WHERE frag_fts MATCH ? ORDER BY score LIMIT 200`,
)

// ---- 4. 采样 + 标注 ----
const rand = rng(SEED)
let samples = []
let oldVecs = null
let queryVecs = new Map() // summaryId -> vec（semantic 模式）

const wantsSem = MODE === 'semantic' || MODE === 'mixed'
const wantsWeak = MODE === 'weak' || MODE === 'mixed'
const semTarget = MODE === 'mixed' ? Math.ceil(SAMPLES / 2) : SAMPLES
const weakTarget = MODE === 'mixed' ? Math.floor(SAMPLES / 2) : SAMPLES
let emb = null
let embedBatched = null

if (wantsSem) {
  const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
  emb = await createEmbedder({ modelDir: MODEL })
  console.log(`载入 embedder：${emb.modelId}`)
  embedBatched = async (texts, label) => {
    const out = []
    const B = 128
    for (let i = 0; i < texts.length; i += B) {
      const part = await emb.embed(texts.slice(i, i + B))
      out.push(...part)
      if ((i / B) % 5 === 0) process.stdout.write(`\r${label} ${Math.min(i + B, texts.length)}/${texts.length}`)
    }
    process.stdout.write('\n')
    return out
  }
  oldVecs = await embedBatched(oldPart.map((s) => s.text), '前段向量')
  const qCand = shuffle(newPart, rand).slice(0, Math.max(semTarget * 4, 600))
  const qv = await embedBatched(qCand.map((s) => s.text), '查询向量')
  qCand.forEach((s, i) => queryVecs.set(s.id, qv[i]))

  let semN = 0
  for (const q of qCand) {
    if (semN >= semTarget) break
    const qv1 = queryVecs.get(q.id)
    const qtf = new Map()
    for (const t of tok.tokenize(q.text)) qtf.set(t, (qtf.get(t) || 0) + 1)
    const scored = []
    for (let i = 0; i < oldPart.length; i++) {
      const sim = cosine(qv1, oldVecs[i])
      if (sim >= SIM && !sharedAny(qtf, oldTf.get(oldPart[i].id) || new Map())) {
        scored.push({ id: oldPart[i].id, sim })
      }
    }
    if (!scored.length) continue
    scored.sort((a, b) => b.sim - a.sim)
    samples.push({ q, gold: scored.slice(0, 5).map((x) => x.id), sim: scored[0].sim, kind: 'sem' })
    semN++
  }
}

if (wantsWeak) {
  let weakN = 0
  const candidates = shuffle(
    newPart.filter((s) => {
      const tf = new Map()
      for (const t of tok.tokenize(s.text)) tf.set(t, (tf.get(t) || 0) + 1)
      return [...tf.keys()].filter(rare).length >= MIN_SHARED
    }),
    rand,
  )
  for (const q of candidates) {
    if (weakN >= weakTarget) break
    const qtf = new Map()
    for (const t of tok.tokenize(q.text)) qtf.set(t, (qtf.get(t) || 0) + 1)
    const scored = []
    for (const s of oldPart) {
      const shared = sharedRare(qtf, oldTf.get(s.id) || new Map())
      if (shared >= MIN_SHARED) scored.push({ id: s.id, shared })
    }
    if (!scored.length) continue
    scored.sort((a, b) => b.shared - a.shared)
    samples.push({ q, gold: scored.slice(0, 5).map((x) => x.id), sim: null, kind: 'weak' })
    weakN++
  }
}
// mixed 模式下 weak 样本也要有查询向量，否则融合组会空转
if (wantsSem) {
  const missing = samples.filter((s) => !queryVecs.has(s.q.id)).map((s) => s.q)
  if (missing.length) {
    const mv = await embedBatched(missing.map((s) => s.text), '补齐查询向量')
    missing.forEach((s, i) => queryVecs.set(s.id, mv[i]))
  }
}
emb?.close?.()
console.log(`样本：可用（有正例）${samples.length}`)
if (!samples.length) {
  console.error('没有可用样本：把 --sim 调低、或 --min-shared 调小试试。')
  process.exit(2)
}

// ---- 5. 检索 ----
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
function runGraph(qtext) {
  return searchSummaries(mem, qtext, { limit: K, expand: 1, tokenizer: tok }).map((x) => x.summary.id)
}
// 产品实际路径：先用查询向量挑语境，再限定 scene 检索（apply.mjs 的 wordnetRecall）
function runGraphScene(q) {
  const qv = queryVecs.get(q.id)
  if (!qv) return []
  const pick = scenePicker(mem, qv, { model: 'Xenova/bge-small-zh-v1.5', maxScenes: 2 })
  return searchSummaries(mem, q.text, { limit: K, expand: 1, tokenizer: tok, scenePick: pick })
    .map((x) => x.summary.id)
}
const oldIndex = new Map(oldPart.map((s, i) => [s.id, i]))
function runVector(q) {
  const qv = queryVecs.get(q.id)
  if (!qv) return []
  return oldPart
    .map((s, i) => ({ id: s.id, sim: cosine(qv, oldVecs[i]) }))
    .sort((a, b) => b.sim - a.sim)
    .slice(0, K)
    .map((x) => x.id)
}
/**
 * 配额融合：图和向量各出固定名额，交替排。
 * RRF 会被「路数多的一方」挤占（图给 50 个候选、向量只有 5 个进 top5），
 * 所以这里直接分配名额，quota 形如 "3+2" = 图 3 个 + 向量 2 个。
 */
function runHybrid(q, quota) {
  const qv = queryVecs.get(q.id)
  if (!qv) return []
  const [gN, vN] = String(quota).split('+').map(Number)
  const g = searchSummaries(mem, q.text, { limit: Math.max(gN, 1), expand: 1, tokenizer: tok })
    .slice(0, gN)
    .map((x) => x.summary.id)
  const v = oldPart
    .map((s, i) => ({ id: s.id, sim: cosine(qv, oldVecs[i]) }))
    .sort((a, b) => b.sim - a.sim)
    .slice(0, vN)
    .map((x) => x.id)
  const out = []
  for (let i = 0; i < Math.max(gN, vN); i++) {
    if (g[i] && !out.includes(g[i])) out.push(g[i])
    if (v[i] && !out.includes(v[i])) out.push(v[i])
  }
  return out.slice(0, K)
}

function metrics(ranked, gold) {
  const goldSet = new Set(gold)
  const topK = ranked.slice(0, K)
  const hitK = topK.filter((id) => goldSet.has(id)).length
  const first = ranked.findIndex((id) => goldSet.has(id))
  return {
    recall: ratio(hitK, Math.min(gold.length, K)),
    hit1: ranked[0] && goldSet.has(ranked[0]) ? 1 : 0,
    mrr: first >= 0 ? 1 / (first + 1) : 0,
    falseRate: topK.length ? 1 - ratio(hitK, topK.length) : 1,
  }
}

const LAMBDAS = wantsSem ? ['4+1', '3+2', '2+3', '1+4'] : [] // 图名额 + 向量名额
if (MODE === 'semantic' && arg('dump', '0') === '1') {
  const s0 = samples[0]
  const qv0 = queryVecs.get(s0.q.id)
  const base0 = searchSummaries(mem, s0.q.text, { limit: 50, expand: 1, tokenizer: tok })
  console.log('\n[debug] q=', s0.q.id, 'gold=', s0.gold)
  console.log('[debug] graph top5', base0.slice(0, 5).map((x) => [x.summary.id, +x.score.toFixed(3)]))
  console.log(
    '[debug] gold 的 cosine',
    s0.gold.map((id) => [id, +cosine(qv0, oldVecs[oldIndex.get(id)]).toFixed(3)]),
  )
  const goldRank = [...oldPart]
    .map((s, i) => ({ id: s.id, sim: cosine(qv0, oldVecs[i]) }))
    .sort((a, b) => b.sim - a.sim)
    .findIndex((x) => s0.gold.includes(x.id))
  console.log('[debug] 最佳 gold 在纯向量里的排名（0 起）=', goldRank)
  for (const l of LAMBDAS) console.log(`[debug] hybrid λ=${l} top5`, runHybrid(s0.q, l))
}
const results = {
  fts: [], graph: [], graphScene: [], vector: [],
  hybrid: Object.fromEntries(LAMBDAS.map((l) => [l, []])),
  zone: {
    fts: [], graph: [], graphScene: [], vector: [],
    hybrid: Object.fromEntries(LAMBDAS.map((l) => [l, []])),
  },
}
for (const s of samples) {
  const ftsIds = runFts(s.q.text)
  const graphIds = runGraph(s.q.text)
  results.fts.push(metrics(ftsIds, s.gold))
  results.graph.push(metrics(graphIds, s.gold))
  results.zone.fts.push(zonePurity(ftsIds, s.q.zone))
  results.zone.graph.push(zonePurity(graphIds, s.q.zone))
  if (wantsSem) {
    const gsIds = runGraphScene(s.q)
    results.graphScene.push(metrics(gsIds, s.gold))
    results.zone.graphScene.push(zonePurity(gsIds, s.q.zone))
  } else {
    results.graphScene.push(metrics([], s.gold))
    results.zone.graphScene.push(0)
  }
  if (wantsSem) {
    const vecIds = runVector(s.q)
    results.vector.push(metrics(vecIds, s.gold))
    results.zone.vector.push(zonePurity(vecIds, s.q.zone))
    for (const l of LAMBDAS) {
      const hyIds = runHybrid(s.q, l)
      results.hybrid[l].push(metrics(hyIds, s.gold))
      results.zone.hybrid[l].push(zonePurity(hyIds, s.q.zone))
    }
  }
}

function summarize(rows, zoneRows = []) {
  return {
    n: rows.length,
    recall5: Number(mean(rows.map((r) => r.recall)).toFixed(4)),
    hit1: Number(mean(rows.map((r) => r.hit1)).toFixed(4)),
    mrr: Number(mean(rows.map((r) => r.mrr)).toFixed(4)),
    falseRate: Number(mean(rows.map((r) => r.falseRate)).toFixed(4)),
    zonePurity: Number(mean(zoneRows).toFixed(4)),
  }
}
function summarizeKind(key, kind) {
  const rows = []
  const zones = []
  samples.forEach((s, i) => {
    if (s.kind === kind) { rows.push(results[key][i]); zones.push(results.zone[key][i]) }
  })
  return summarize(rows, zones)
}
function summarizeHybrid(kind, l) {
  const rows = []
  const zones = []
  samples.forEach((s, i) => {
    if (s.kind === kind) { rows.push(results.hybrid[l][i]); zones.push(results.zone.hybrid[l][i]) }
  })
  return summarize(rows, zones)
}
const kindStats = () =>
  Object.fromEntries(
    ['weak', 'sem'].map((kind) => [
      kind,
      {
        n: samples.filter((s) => s.kind === kind).length,
        fts: summarizeKind('fts', kind),
        graph: summarizeKind('graph', kind),
        ...(wantsSem
          ? { graphScene: summarizeKind('graphScene', kind), vector: summarizeKind('vector', kind) }
          : {}),
        ...(wantsSem
          ? { hybrid: Object.fromEntries(LAMBDAS.map((l) => [l, summarizeHybrid(kind, l)])) }
          : {}),
      },
    ]),
  )

const report = {
  generatedAt: new Date().toISOString(),
  db: DB_PATH,
  mode: MODE,
  params: {
    samples: samples.length,
    k: K,
    cutoff: CUTOFF,
    seed: SEED,
    minShared: MIN_SHARED,
    sim: MODE === 'semantic' ? SIM : null,
    topk: TOPK,
  },
  corpus: {
    summaryTotal: all.length,
    oldPart: oldPart.length,
    newPart: newPart.length,
    cutoffT,
    cutoffIso: iso(cutoffT),
    fragFts: fragRows.length,
  },
  metrics: {
    fts: summarize(results.fts, results.zone.fts),
    graph: summarize(results.graph, results.zone.graph),
    ...(wantsSem
      ? {
          graphScene: summarize(results.graphScene, results.zone.graphScene),
          vector: summarize(results.vector, results.zone.vector),
          hybrid: Object.fromEntries(
            LAMBDAS.map((l) => [l, summarize(results.hybrid[l], results.zone.hybrid[l])]),
          ),
        }
      : {}),
  },
  perSample: samples.map((s, i) => ({
    q: s.q.id,
    kind: s.kind,
    qText: s.q.text.slice(0, 120),
    gold: s.gold,
    sim: s.sim,
    fts: results.fts[i],
    graph: results.graph[i],
    graphScene: results.graphScene[i],
    ...(MODE === 'semantic' ? { vector: results.vector[i] } : {}),
  })),
}

const fmt = (m) =>
  `Recall@${K} ${m.recall5.toFixed(3)} · Hit@1 ${m.hit1.toFixed(3)} · MRR ${m.mrr.toFixed(3)} · 误召回 ${m.falseRate.toFixed(3)} · 区纯 ${m.zonePurity.toFixed(3)}`
console.log(`\n=== 回放结果（${MODE}，n=%d, k=%d）===`, samples.length, K)
if (MODE === 'mixed') {
  const ks = kindStats()
  for (const kind of ['weak', 'sem']) {
    console.log(`\n-- ${kind}（n=${ks[kind].n}）--`)
    console.log('A frag-fts  ', fmt(ks[kind].fts))
    console.log('C kw-graph  ', fmt(ks[kind].graph))
    if (ks[kind].graphScene) console.log('C2 graph+scene', fmt(ks[kind].graphScene))
    if (ks[kind].vector) console.log('D vector    ', fmt(ks[kind].vector))
    if (ks[kind].hybrid) {
      for (const [l, m] of Object.entries(ks[kind].hybrid)) console.log(`E rrf k=${l}    `, fmt(m))
    }
  }
  console.log('\n-- 总计 --')
}
console.log('A frag-fts  ', fmt(report.metrics.fts))
console.log('C kw-graph  ', fmt(report.metrics.graph))
if (report.metrics.graphScene) console.log('C2 graph+scene', fmt(report.metrics.graphScene))
if (report.metrics.vector) console.log('D vector    ', fmt(report.metrics.vector))
if (report.metrics.hybrid) {
  for (const [l, m] of Object.entries(report.metrics.hybrid)) console.log(`E quota ${l.padEnd(4)}`, fmt(m))
}
console.log(`\nJSON → ${OUT}`)
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8')
db.close()
mem.close()

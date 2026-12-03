#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/sweep-fusion.mjs —— 词网 × 向量融合的多路扫描（给并行测试用）。
 *
 * 设计原则：
 *   1. 只在 dev 分片上选配置；选完的 top-N 才在 test 分片上验一次，防在 50 题上过拟合。
 *   2. 词网必须以「自己排出的候选列表」参与融合，不做稀有词硬过滤。
 *   3. 每个配置都报逐题 win/loss，不只看均值——±1 题 ≈ 2 分，均值会骗人。
 *
 * 用法：
 *   node scripts/sweep-fusion.mjs                       # dev 扫描 + test 验证 top5
 *   node scripts/sweep-fusion.mjs --split=dev           # 只看 dev
 *   node scripts/sweep-fusion.mjs --top=10 --out=E:/tmp/fusion.json
 */
import '../io-node.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createTokenizer } from '../core/tree/terms.mjs'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const GOLD = arg('gold', 'bench/gold-50.jsonl')
const OUT = arg('out', '')
const K = Number(arg('k', 5))
const TOP = Number(arg('top', 5))
const SPLIT_ONLY = arg('split', '')
const FOLDS = Number(arg('folds', '1'))
const SEED = Number(arg('seed', '20261129'))
const EMBEDDER = arg('embedder', 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs')
const MODEL = arg('model', 'E:/dsh_work/models/')
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0)
const loadGold = (path) => readFileSync(path, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
function decodeVec(blob) {
  if (!blob) return null
  const u8 = blob instanceof Uint8Array ? blob : new Uint8Array(blob)
  const copy = new Uint8Array(u8.byteLength)
  copy.set(u8)
  return new Float32Array(copy.buffer)
}
const cosine = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }

function metrics(ranked, gold) {
  const gs = new Set(gold)
  const top = ranked.slice(0, K)
  const hit = top.filter((id) => gs.has(id)).length
  const first = ranked.findIndex((id) => gs.has(id))
  let dcg = 0
  top.forEach((id, i) => { if (gs.has(id)) dcg += 1 / Math.log2(i + 2) })
  const idcg = [...Array(Math.min(gs.size, K)).keys()].reduce((s, i) => s + 1 / Math.log2(i + 2), 0)
  return {
    recall: hit / Math.min(gs.size, K),
    hit1: ranked[0] && gs.has(ranked[0]) ? 1 : 0,
    mrr: first >= 0 ? 1 / (first + 1) : 0,
    ndcg: idcg ? dcg / idcg : 0,
  }
}
const recallAt = (ranked, goldIds, k) => {
  const gs = new Set(goldIds)
  if (!gs.size) return 0
  let hit = 0
  for (const id of ranked.slice(0, k)) if (gs.has(id)) hit += 1
  return hit / gs.size
}
const summarize = (rows) => ({
  n: rows.length,
  recall: +mean(rows.map((r) => r.recall)).toFixed(3),
  hit1: +mean(rows.map((r) => r.hit1)).toFixed(3),
  mrr: +mean(rows.map((r) => r.mrr)).toFixed(3),
  ndcg: +mean(rows.map((r) => r.ndcg)).toFixed(3),
})
const byType = (rows) => {
  const groups = {}
  for (const row of rows) {
    const type = gold[row.i]?.type || 'unknown'
    ;(groups[type] ??= []).push(row)
  }
  return Object.fromEntries(Object.entries(groups).map(([type, list]) => [type, summarize(list)]))
}

// ---- 数据 ----
const db = new DatabaseSync(DB_PATH, { readOnly: true })
const summaries = db.prepare(`SELECT id, zone, text FROM summary WHERE layer='search' AND text <> ''`).all()
const byId = new Map(summaries.map((s) => [s.id, s]))
const gold = loadGold(GOLD)
const missing = gold.flatMap((g) => g.gold.filter((id) => !byId.has(id)).map((id) => `${g.id}->${id}`))
if (missing.length) { console.error('gold 有 id 不在库里：', missing.slice(0, 5)); process.exit(1) }

const vecById = new Map()
for (const r of db.prepare(`SELECT summary_id, vec FROM summary_vec WHERE model = ?`).all(MODEL_ID)) {
  const v = decodeVec(r.vec)
  if (v) vecById.set(r.summary_id, v)
}
const ids = [...vecById.keys()]
const tok = createTokenizer()
const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL })
const qVecs = await emb.embed(gold.map((g) => g.query))
emb.close?.()
console.log(`库 ${DB_PATH}\nsummary ${summaries.length} · vec ${vecById.size} · gold ${gold.length} · K=${K}`)

// ---- 分片：按 id 哈希分层（同类型内 60/40），避免按题面难易偏置 ----
function bucket(g) {
  let h = 0
  for (const ch of g.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return h % 5 < 3 ? 'dev' : 'test'
}
const split = { dev: [], test: [] }
gold.forEach((g, i) => split[bucket(g)].push(i))
console.log(`分片：dev ${split.dev.length} · test ${split.test.length}`)

// ---- 预计算：向量列表 + 词网 coverage 列表（都只算一次） ----
const vecLists = new Map()
function vectorList(i, depth = 100) {
  const key = `${i}:${depth}`
  if (vecLists.has(key)) return vecLists.get(key)
  const qv = qVecs[i]
  const scored = ids.map((id) => ({ id, sim: cosine(qv, vecById.get(id)) }))
  scored.sort((a, b) => b.sim - a.sim)
  const list = scored.slice(0, depth)
  vecLists.set(key, list)
  return list
}

const covCache = new Map()
function coverageList(i, minMatch = 2, depth = 20) {
  const key = `${i}:${minMatch}:${depth}`
  if (covCache.has(key)) return covCache.get(key)
  const terms = [...new Set(tok.tokenize(gold[i].query).filter((t) => t.length >= 2))]
  if (terms.length < minMatch) { covCache.set(key, []); return [] }
  const rows = db.prepare(
    `SELECT l.summary_id AS id, COUNT(DISTINCT l.kw_id) AS cov, SUM(l.weight) AS w
       FROM kw_link l JOIN kw k ON k.id = l.kw_id
      WHERE k.term IN (${terms.map(() => '?').join(',')})
      GROUP BY l.summary_id HAVING cov >= ? ORDER BY cov DESC, w DESC LIMIT ?`,
  ).all(...terms, minMatch, depth)
  covCache.set(key, rows.map((r) => r.id))
  return covCache.get(key)
}

// ---- 融合器 ----
function rrf(vs, ws, wv, ww, rk) {
  const m = new Map()
  vs.forEach((x, i) => m.set(x.id, (m.get(x.id) || 0) + wv / (rk + i + 1)))
  ws.forEach((id, i) => m.set(id, (m.get(id) || 0) + ww / (rk + i + 1)))
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
}
function covAdd(vs, ws, boost) {
  const wsSet = new Set(ws)
  return vs.map((x) => ({ id: x.id, sim: x.sim + (wsSet.has(x.id) ? boost : 0) }))
    .sort((a, b) => b.sim - a.sim).slice(0, K).map((x) => x.id)
}

const configs = []
for (const wv of [1, 2, 3, 4, 6])
  for (const ww of [0.25, 0.5, 1, 2])
    for (const m of [1, 2, 3])
      for (const d of [10, 20, 50])
        for (const rk of [20, 60, 100])
          configs.push({ name: `rrf_v${wv}_w${ww}_m${m}_d${d}_k${rk}`, kind: 'rrf', wv, ww, m, d, rk })
for (const boost of [0.05, 0.1, 0.15, 0.2, 0.3])
  for (const m of [1, 2, 3])
    for (const d of [10, 20])
      configs.push({ name: `add_b${boost}_m${m}_d${d}`, kind: 'add', boost, m, d })

function run(cfg, i) {
  const vs = vectorList(i, 100)
  const ws = coverageList(i, cfg.m, cfg.d)
  let list = cfg.kind === 'rrf' ? rrf(vs, ws, cfg.wv, cfg.ww, cfg.rk) : covAdd(vs, ws, cfg.boost)
  // pin1：向量 top1 永远保第一位，词网只争 2–5 名。
  // 扫描已证明融合是「拿 top1 换 R@5」；这个变体测能不能只吃召回、不丢榜首。
  if (cfg.pin1 && vs[0] && list.includes(vs[0].id)) list = [vs[0].id, ...list.filter((id) => id !== vs[0].id)]
  return list.slice(0, K)
}

const baseConfigs = [...configs]
configs.push(...baseConfigs.map((c) => ({ ...c, name: `pin_${c.name}`, pin1: 1 })))

function evaluate(idx, cfg) {
  const rows = idx.map((i) => ({ i, ...metrics(run(cfg, i), gold[i].gold) }))
  return { ...summarize(rows), byType: byType(rows), rows }
}

function baseline(idx) {
  return idx.map((i) => ({ i, ...metrics(vectorList(i, 100).slice(0, K).map((x) => x.id), gold[i].gold) }))
}

function winLoss(cfgRows, baseRows) {
  let wr = 0, lr = 0, w1 = 0, l1 = 0
  const changed = []
  for (let j = 0; j < cfgRows.length; j++) {
    const a = cfgRows[j], b = baseRows[j]
    if (a.recall > b.recall) wr++
    else if (a.recall < b.recall) lr++
    if (a.hit1 > b.hit1) w1++
    else if (a.hit1 < b.hit1) l1++
    if (a.recall !== b.recall || a.hit1 !== b.hit1) {
      changed.push({ id: gold[a.i].id, type: gold[a.i].type, query: gold[a.i].query, recall: [b.recall, a.recall], hit1: [b.hit1, a.hit1] })
    }
  }
  return { recall: [wr, lr], hit1: [w1, l1], changed }
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function shuffled(n, rand) {
  const a = [...Array(n).keys()]
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

function comb(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r }
function signP(win, loss) { const n = win + loss; if (!n) return 1; let t = 0; for (let i = 0; i <= Math.min(win, loss); i++) t += comb(n, i); return Math.min(1, (2 * t) / 2 ** n) }

// ---- 候选臂：查询侧一跳扩展（bench-only，不改 core） ----
if (arg('arm', '') === 'query-expand') {
  const { rank: armRank, rewrite: armRewrite } = await import(new URL('../bench/arms/query-expand.mjs', import.meta.url).href)
  const armCtx = { db, tokenizer: tok }
  const armConfigs = []
  for (const n of [3, 5, 8])
    for (const decay of [0.5, 0.3])
      armConfigs.push({ name: `qe_n${n}_d${decay}`, n, decay })
  const armLists = new Map()
  function armList(i, cfg) {
    const key = `${i}:${cfg.n}:${cfg.decay}`
    if (armLists.has(key)) return armLists.get(key)
    const ids = armRank(gold[i].query, armCtx, { n: cfg.n, decay: cfg.decay, depth: 100 })
    armLists.set(key, ids)
    return ids
  }
  function armRun(cfg, i) {
    const vs = vectorList(i, 100)
    const ws = armList(i, cfg)
    if (!ws.length) return vs.slice(0, K).map((x) => x.id)
    const m = new Map()
    const rk = 60
    vs.forEach((x, j) => m.set(x.id, (m.get(x.id) || 0) + 1 / (rk + j + 1)))
    ws.forEach((id, j) => m.set(id, (m.get(id) || 0) + 1 / (rk + j + 1)))
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
  }
  const typeDelta = (r, b) => {
    const out = {}
    for (const type of Object.keys(b.byType)) {
      const x = r.byType[type], y = b.byType[type]
      out[type] = x && y ? +(x.recall - y.recall).toFixed(3) : 0
    }
    return out
  }
  const idx = [...gold.keys()]
  const baseRows = baseline(idx)
  const base = { ...summarize(baseRows), byType: byType(baseRows) }
  console.log(`\n[query-expand · all ${idx.length}] vector 基线 R@5 ${base.recall} · Hit@1 ${base.hit1} · MRR ${base.mrr}`)
  for (const [type, stat] of Object.entries(base.byType)) {
    const hits = stat.recall * stat.n
    console.log(`  ${type.padEnd(10)} n=${stat.n} R@5 ${stat.recall} (${hits.toFixed(1)}) · Hit@1 ${stat.hit1}`)
  }
  const table = armConfigs.map((cfg) => {
    const rows = idx.map((i) => {
      const ranked = armRun(cfg, i)
      return { i, ...metrics(ranked, gold[i].gold), recall20: recallAt(ranked, gold[i].gold, 20) }
    })
    const wl = winLoss(rows, baseRows)
    const semRows = rows.filter((r) => gold[r.i].type === 'semantic')
    const semBase = baseRows.filter((r) => gold[r.i].type === 'semantic')
    const semWl = winLoss(semRows, semBase)
    const by = byType(rows)
    const r = summarize(rows)
    return {
      name: cfg.name, cfg, ...r,
      deltaR: +(r.recall - base.recall).toFixed(3),
      deltaH: +(r.hit1 - base.hit1).toFixed(3),
      deltaByType: typeDelta({ ...r, byType: by }, base),
      semantic: by.semantic,
      semanticWins: semWl.recall[0], semanticLosses: semWl.recall[1],
      winR: wl.recall[0], lossR: wl.recall[1],
      changed: wl.changed,
    }
  })
  table.sort((a, b) => (b.semantic?.recall || 0) - (a.semantic?.recall || 0) || b.recall - a.recall)
  console.log('\n配置（按 semantic R@5；Δ 相对向量基线）：')
  for (const r of table) {
    const d = r.deltaByType
    console.log(`${r.name.padEnd(16)} all ${r.recall} (Δ${r.deltaR >= 0 ? '+' : ''}${r.deltaR})  sem ${r.semantic?.recall} (Δ${d.semantic >= 0 ? '+' : ''}${d.semantic}, ${r.semanticWins}/${r.semanticLosses})  real ${d.real >= 0 ? '+' : ''}${d.real}  amb ${d.ambiguous >= 0 ? '+' : ''}${d.ambiguous}  W/L ${r.winR}/${r.lossR}`)
  }
  // 主判据（先定后跑）：semantic ΔR@5 ≥ +0.05 且 real Δ ≥ −0.01 且总 R@5 不降。
  const candidates = table.filter((r) => r.deltaByType.semantic >= 0.05 && r.deltaByType.real >= -0.01 && r.deltaR >= 0)
  console.log(`\n满足主判据（sem +0.05 / real -0.01 / all 不降）：${candidates.length ? candidates.map((r) => r.name).join(', ') : '无'}`)
  let stability = null
  if (candidates.length) {
    const chosen = candidates[0]
    // 5 个 seed，按类型分层 60/40，只在 40% 上比较方向。
    stability = []
    for (let s = 0; s < 5; s++) {
      const rand = mulberry32(SEED + s * 7919)
      const test = []
      for (const type of ['real', 'semantic', 'ambiguous']) {
        const pool = idx.filter((i) => gold[i].type === type)
        const order = shuffled(pool.length, rand)
        const cut = Math.floor(pool.length * 0.6)
        for (const j of order.slice(cut)) test.push(pool[j])
      }
      const bRows = baseline(test)
      const cRows = test.map((i) => ({ i, ...metrics(armRun(chosen.cfg, i), gold[i].gold) }))
      const semB = summarize(bRows.filter((r) => gold[r.i].type === 'semantic'))
      const semC = summarize(cRows.filter((r) => gold[r.i].type === 'semantic'))
      const allB = summarize(bRows), allC = summarize(cRows)
      stability.push({
        seed: SEED + s * 7919,
        semDelta: +(semC.recall - semB.recall).toFixed(3),
        allDelta: +(allC.recall - allB.recall).toFixed(3),
        semN: semB.n,
      })
      console.log(`seed ${SEED + s * 7919}  sem Δ${stability[s].semDelta >= 0 ? '+' : ''}${stability[s].semDelta} (n=${semB.n})  all Δ${stability[s].allDelta >= 0 ? '+' : ''}${stability[s].allDelta}`)
    }
    const sameDir = stability.filter((x) => x.semDelta > 0).length
    console.log(`semantic 同向：${sameDir}/5（判据 ≥4/5）`)
  }
  // 变体 B：扩展词拼回 query，重新编码向量，再与原始向量 RRF。
  let rewriteTable = null, rewriteStability = null
  if (arg('rewrite', '') === '1') {
    const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
    const emb2 = await createEmbedder({ modelDir: MODEL })
    const rConfigs = [3, 5, 8].map((n) => ({ name: `qev_n${n}`, n }))
    const rVecs = new Map()
    for (const cfg of rConfigs) {
      rVecs.set(cfg.n, await emb2.embed(gold.map((g) => armRewrite(g.query, armCtx, { n: cfg.n }))))
    }
    emb2.close?.()
    const rLists = new Map()
    function rewriteVecList(i, cfg, depth = 100) {
      const key = `${i}:${cfg.n}:${depth}`
      if (rLists.has(key)) return rLists.get(key)
      const qv = rVecs.get(cfg.n)[i]
      const scored = ids.map((id) => ({ id, sim: cosine(qv, vecById.get(id)) }))
      scored.sort((a, b) => b.sim - a.sim)
      const list = scored.slice(0, depth)
      rLists.set(key, list)
      return list
    }
    function rewriteRun(cfg, i) {
      const vs = vectorList(i, 100), ws = rewriteVecList(i, cfg)
      const m = new Map(), rk = 60
      vs.forEach((x, j) => m.set(x.id, (m.get(x.id) || 0) + 1 / (rk + j + 1)))
      ws.forEach((x, j) => m.set(x.id, (m.get(x.id) || 0) + 1 / (rk + j + 1)))
      return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
    }
    rewriteTable = rConfigs.map((cfg) => {
      const rows = idx.map((i) => ({ i, ...metrics(rewriteRun(cfg, i), gold[i].gold), recall20: recallAt(rewriteRun(cfg, i), gold[i].gold, 20) }))
      const by = byType(rows), r = summarize(rows)
      return { name: cfg.name, cfg, ...r, deltaR: +(r.recall - base.recall).toFixed(3), deltaByType: typeDelta({ ...r, byType: by }, base), semantic: by.semantic, changed: winLoss(rows, baseRows).changed }
    })
    console.log('\n变体 B（扩展词拼回 query → 重编码 → 与原向量 RRF）：')
    for (const r of rewriteTable) {
      const d = r.deltaByType
      console.log(`${r.name.padEnd(10)} all ${r.recall} (Δ${d ? '' : ''}${r.deltaR >= 0 ? '+' : ''}${r.deltaR})  sem ${r.semantic?.recall} (Δ${d.semantic >= 0 ? '+' : ''}${d.semantic})  real (Δ${d.real >= 0 ? '+' : ''}${d.real})  amb (Δ${d.ambiguous >= 0 ? '+' : ''}${d.ambiguous})`)
    }
    rewriteStability = []
    const best = [...rewriteTable].sort((a, b) => (b.semantic?.recall || 0) - (a.semantic?.recall || 0))[0]
    for (let s = 0; s < 5; s++) {
      const rand = mulberry32(SEED + s * 7919)
      const test = []
      for (const type of ['real', 'semantic', 'ambiguous']) {
        const pool = idx.filter((i) => gold[i].type === type)
        const cut = Math.floor(pool.length * 0.6)
        for (const j of shuffled(pool.length, rand).slice(cut)) test.push(pool[j])
      }
      const bRows = baseline(test)
      const cRows = test.map((i) => ({ i, ...metrics(rewriteRun(best.cfg, i), gold[i].gold) }))
      const semB = summarize(bRows.filter((r) => gold[r.i].type === 'semantic'))
      const semC = summarize(cRows.filter((r) => gold[r.i].type === 'semantic'))
      const allB = summarize(bRows), allC = summarize(cRows)
      rewriteStability.push({ seed: SEED + s * 7919, semDelta: +(semC.recall - semB.recall).toFixed(3), allDelta: +(allC.recall - allB.recall).toFixed(3) })
      console.log(`  seed ${SEED + s * 7919}  sem Δ${rewriteStability[s].semDelta >= 0 ? '+' : ''}${rewriteStability[s].semDelta}  all Δ${rewriteStability[s].allDelta >= 0 ? '+' : ''}${rewriteStability[s].allDelta}`)
    }
    console.log(`  变体 B 最优 ${best.name}；semantic 同向 ${rewriteStability.filter((x) => x.semDelta > 0).length}/5`)
  }
  const outPath = OUT || `E:/dsh_work/lanxi/tmp/query-expand-${stamp()}.json`
  writeFileSync(outPath, JSON.stringify({ db: DB_PATH, gold: GOLD, k: K, baseline: base, table, stability, rewriteTable, rewriteStability }, null, 2), 'utf8')
  console.log(`\nJSON → ${outPath}`)
  db.close()
  process.exit(0)
}

// ---- 候选天花板：只看向量候选池在 topK 里能装回多少 gold（不融合） ----
if (arg('ceiling', '0') === '1') {
  const idx = [...gold.keys()]
  for (const k of [1, 3, 5, 10, 20, 30, 50, 100, 200]) {
    const rows = idx.map((i) => ({ i, recall: recallAt(vectorList(i, 1000).map((x) => x.id), gold[i].gold, k) }))
    const meanAll = +(rows.reduce((s, r) => s + r.recall, 0) / rows.length).toFixed(3)
    const semRows = rows.filter((r) => gold[r.i].type === 'semantic')
    const sem = +(semRows.reduce((s, r) => s + r.recall, 0) / Math.max(1, semRows.length)).toFixed(3)
    console.log(`top${String(k).padEnd(3)} R@k ${meanAll} · sem ${sem}`)
  }
  db.close()
  process.exit(0)
}

// ---- 全量模式：所有 50 题上逐题配对，看方向与符号检验（不做分片） ----
if (arg('all', '0') === '1') {
  const idx = [...gold.keys()]
  const baseRows = baseline(idx)
  const base = { ...summarize(baseRows), byType: byType(baseRows) }
  console.log(`\n[all ${idx.length}] vector 基线 R@5 ${base.recall} · Hit@1 ${base.hit1} · MRR ${base.mrr}`)
  for (const [type, stat] of Object.entries(base.byType)) {
    console.log(`  ${type.padEnd(10)} n=${stat.n} R@5 ${stat.recall} · Hit@1 ${stat.hit1} · MRR ${stat.mrr}`)
  }
  const table = configs.map((cfg) => {
    const r = evaluate(idx, cfg)
    const wl = winLoss(r.rows, baseRows)
    return {
      name: cfg.name, cfg, recall: r.recall, hit1: r.hit1, mrr: r.mrr, ndcg: r.ndcg, byType: r.byType,
      deltaR: +(r.recall - base.recall).toFixed(3), deltaH: +(r.hit1 - base.hit1).toFixed(3),
      winR: wl.recall[0], lossR: wl.recall[1], winH: wl.hit1[0], lossH: wl.hit1[1],
      pR: +signP(wl.recall[0], wl.recall[1]).toFixed(3), pH: +signP(wl.hit1[0], wl.hit1[1]).toFixed(3),
      changed: wl.changed,
    }
  })
  table.sort((a, b) => b.recall - a.recall || b.hit1 - a.hit1 || b.mrr - a.mrr)
  console.log('前 15（逐题配对；p 为符号检验双侧）：')
  for (const r of table.slice(0, 15)) {
    console.log(`${r.name.padEnd(28)} R@5 ${r.recall} (Δ${r.deltaR >= 0 ? '+' : ''}${r.deltaR}, ${r.winR}/${r.lossR}, p=${r.pR})  Hit@1 ${r.hit1} (Δ${r.deltaH >= 0 ? '+' : ''}${r.deltaH}, ${r.winH}/${r.lossH}, p=${r.pH})`)
  }
  const outPath = OUT || `E:/dsh_work/lanxi/tmp/fusion-all-${stamp()}.json`
  writeFileSync(outPath, JSON.stringify({ db: DB_PATH, gold: GOLD, k: K, baseline: base, table }, null, 2), 'utf8')
  console.log(`\nJSON → ${outPath}`)
  db.close()
  process.exit(0)
}

// ---- 多分片模式：固定配置集，在 20 次随机 30/20 分片上估计均值±方差 ----
if (FOLDS > 1) {
  const rand = mulberry32(SEED)
  const perCfg = configs.map(() => ({ recall: [], hit1: [], mrr: [] }))
  const baseStats = { recall: [], hit1: [] }
  for (let f = 0; f < FOLDS; f++) {
    const idx = shuffled(gold.length, rand)
    const evalIdx = idx.slice(30)
    const b = summarize(baseline(evalIdx))
    baseStats.recall.push(b.recall); baseStats.hit1.push(b.hit1)
    configs.forEach((cfg, ci) => {
      const r = evaluate(evalIdx, cfg)
      perCfg[ci].recall.push(r.recall); perCfg[ci].hit1.push(r.hit1); perCfg[ci].mrr.push(r.mrr)
    })
  }
  const avg = (xs) => mean(xs)
  const sd = (xs) => { const m = avg(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))) }
  const table = configs.map((cfg, ci) => {
    const R = perCfg[ci].recall, H = perCfg[ci].hit1
    const wins = R.filter((x, i) => x > baseStats.recall[i]).length
    const losses = R.filter((x, i) => x < baseStats.recall[i]).length
    return {
      name: cfg.name, cfg,
      recall: +avg(R).toFixed(3), recallSd: +sd(R).toFixed(3),
      hit1: +avg(H).toFixed(3), hit1Sd: +sd(H).toFixed(3),
      mrr: +avg(perCfg[ci].mrr).toFixed(3),
      deltaR: +(avg(R) - avg(baseStats.recall)).toFixed(3),
      deltaH: +(avg(H) - avg(baseStats.hit1)).toFixed(3),
      winR: wins, lossR: losses, folds: FOLDS,
    }
  })
  table.sort((a, b) => b.recall - a.recall || b.hit1 - a.hit1)
  console.log(`\n${FOLDS} 次随机 30/20 分片（seed ${SEED}）`)
  console.log(`vector 基线：R@5 ${avg(baseStats.recall).toFixed(3)}±${sd(baseStats.recall).toFixed(3)} · Hit@1 ${avg(baseStats.hit1).toFixed(3)}±${sd(baseStats.hit1).toFixed(3)}`)
  console.log('前 20（按平均 R@5；win/loss = 相对向量基线的分片数）：')
  for (const r of table.slice(0, 20)) {
    console.log(`${r.name.padEnd(28)} R@5 ${r.recall}±${r.recallSd}  Hit@1 ${r.hit1}±${r.hit1Sd}  ΔR ${r.deltaR >= 0 ? '+' : ''}${r.deltaR}  ΔH ${r.deltaH >= 0 ? '+' : ''}${r.deltaH}  W/L ${r.winR}/${r.lossR}`)
  }
  const stable = table.filter((r) => r.winR >= FOLDS * 0.8 && r.deltaH >= 0)
  console.log(`\n稳定候选（R@5 胜率 ≥80% 且 Hit@1 不降）：${stable.length ? stable.map((r) => r.name).join(', ') : '无'}`)
  const outPath = OUT || `E:/dsh_work/lanxi/tmp/fusion-cv-${stamp()}.json`
  writeFileSync(outPath, JSON.stringify({ db: DB_PATH, gold: GOLD, k: K, folds: FOLDS, seed: SEED, baseline: { recall: avg(baseStats.recall), hit1: avg(baseStats.hit1) }, table }, null, 2), 'utf8')
  console.log(`\nJSON → ${outPath}`)
  db.close()
  process.exit(0)
}

const devBase = baseline(split.dev)
const testBase = baseline(split.test)

const devResults = configs.map((cfg) => {
  const r = evaluate(split.dev, cfg)
  const wl = winLoss(r.rows, devBase)
  return { name: cfg.name, cfg, recall: r.recall, hit1: r.hit1, mrr: r.mrr, ndcg: r.ndcg, winLoss: wl }
})
devResults.sort((a, b) => b.recall - a.recall || b.hit1 - a.hit1 || b.mrr - a.mrr)

const baseDev = summarize(devBase)
const baseTest = summarize(testBase)
console.log(`\n[dev] vector 基线 R@5 ${baseDev.recall} · Hit@1 ${baseDev.hit1} · MRR ${baseDev.mrr}`)
console.log('dev 前 15：')
for (const r of devResults.slice(0, 15)) {
  console.log(`${r.name.padEnd(28)} R@5 ${r.recall}  Hit@1 ${r.hit1}  MRR ${r.mrr}  win/loss R ${r.winLoss.recall[0]}/${r.winLoss.recall[1]}  H ${r.winLoss.hit1[0]}/${r.winLoss.hit1[1]}`)
}

const finalists = devResults.slice(0, TOP)
for (const r of finalists) {
  const t = evaluate(split.test, r.cfg)
  r.test = { recall: t.recall, hit1: t.hit1, mrr: t.mrr, ndcg: t.ndcg, winLoss: winLoss(t.rows, testBase) }
}
console.log(`\n[test] vector 基线 R@5 ${baseTest.recall} · Hit@1 ${baseTest.hit1} · MRR ${baseTest.mrr}`)
console.log(`test 验证 dev top${TOP}：`)
for (const r of finalists) {
  const t = r.test
  console.log(`${r.name.padEnd(28)} R@5 ${t.recall}  Hit@1 ${t.hit1}  MRR ${t.mrr}  win/loss R ${t.winLoss.recall[0]}/${t.winLoss.recall[1]}  H ${t.winLoss.hit1[0]}/${t.winLoss.hit1[1]}`)
}

const outPath = OUT || `E:/dsh_work/lanxi/tmp/fusion-sweep-${stamp()}.json`
writeFileSync(outPath, JSON.stringify({
  db: DB_PATH, gold: GOLD, k: K, split: { dev: split.dev.length, test: split.test.length },
  baselines: { dev: baseDev, test: baseTest },
  dev: devResults.map(({ rows, ...r }) => r),
  finalists,
}, null, 2), 'utf8')
console.log(`\nJSON → ${outPath}`)
db.close()

#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-cmb.mjs —— 外部基准：中文陪伴记忆 Benchmark 2.2（开发集）。
 *
 * 只测**检索侧**：按每个考点的 cutoff_turn 逐轮喂历史，建一个隔离的矩阵库，
 * 用 core/tree/retrieve.mjs 的 searchSummaries 取 top-k，和 answer-key 的
 * evidence_turns 对账。不生成、不判分、不联网、不花钱。
 *
 * --vectors=1 时额外给每轮摘要写 summary_vec，并在检索侧把词图结果与
 * 向量 top-N 做 RRF 融合，输出 matrix（纯词图）和 matrix-vec（融合）两行。
 *
 * 用法：
 *   node scripts/bench-cmb.mjs --k=5 --out=E:/dsh_work/bench/cmb-matrix-dev.json
 *   node scripts/bench-cmb.mjs --vectors=1 --out=E:/dsh_work/bench/cmb-matrix-vec-dev.json
 */
import '../io-node.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createTokenizer } from '../core/tree/terms.mjs'
import { ensureTreeSchema } from '../core/tree/schema.mjs'
import { buildTurnRecord, ingestTurn } from '../core/tree/ingest.mjs'
import { searchSummaries, loadVectors, vectorHits, rrfFuse } from '../core/tree/retrieve.mjs'

const ROOT = 'E:/dsh_work/bench/cmb/dataset'
const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const LIMIT = Number(arg('limit', 0)) || 0
const PERSONA = arg('persona', '')
const K = Number(arg('k', 5)) || 5
const VECTORS = arg('vectors', '0') === '1'
const OUT = arg('out', `E:/dsh_work/lanxi/tmp/bench-cmb-${Date.now()}.json`)
const QPREFIX = '为这个句子生成表示以用于检索相关文章：'
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'

const jl = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

const histories = {
  M01: jl(`${ROOT}/histories/M01.jsonl`),
  M02: jl(`${ROOT}/histories/M02.jsonl`),
}
const inputs = jl('E:/dsh_work/bench/exam-inputs.jsonl').filter(
  (x) => x.persona && (!PERSONA || x.persona === PERSONA),
)
const key = new Map(jl(`${ROOT}/review-only/answer-key.jsonl`).map((x) => [x.id, x]))

const tok = createTokenizer()
const db = new DatabaseSync(':memory:')
ensureTreeSchema(db)

let embedder = null
const vecCache = new Map() // summaryId -> Float32Array
if (VECTORS) {
  const mod = await import('file:///E:/dsh_work/lanxi/tools/semantic-search/embed.mjs')
  embedder = await mod.createEmbedder({ cachePath: 'E:/dsh_work/bench/embed-cache.db' })
}

const state = {}
for (const p of Object.keys(histories)) state[p] = { pos: 0, ingested: 0 }

async function ingestUntil(persona, cutoff) {
  const h = histories[persona]
  const s = state[persona]
  const recs = []
  while (s.pos < cutoff && s.pos < h.length) {
    const t = h[s.pos]
    const ts = Date.parse(t['逻辑时间']) || 0
    const rec = buildTurnRecord({
      sid: persona,
      turn: Number(t['轮次']),
      msgs: [
        { role: 'user', text: String(t['用户消息'] || ''), seq: Number(t['轮次']) * 10 + 1, t: ts },
        { role: 'assistant', text: String(t['助手回复'] || ''), seq: Number(t['轮次']) * 10 + 2, t: ts + 1000 },
      ],
      tokenizer: tok,
    })
    if (rec) {
      ingestTurn(db, rec)
      s.ingested++
      if (VECTORS && rec.text) recs.push(rec)
    }
    s.pos++
  }
  if (VECTORS && recs.length) {
    const vecs = await embedder.embed(recs.map((r) => r.text))
    const up = db.prepare(
      `INSERT INTO summary_vec(summary_id, model, dim, vec) VALUES (?,?,?,?)
       ON CONFLICT(summary_id) DO UPDATE SET model=excluded.model, dim=excluded.dim, vec=excluded.vec`,
    )
    for (let i = 0; i < recs.length; i++) {
      const vec = Float32Array.from(vecs[i])
      up.run(recs[i].id, MODEL_ID, vec.length, Buffer.from(vec.buffer))
      vecCache.set(recs[i].id, vec)
    }
  }
}

const turnOf = (summaryId) => {
  const m = /:t(\d+)$/.exec(String(summaryId || ''))
  return m ? Number(m[1]) : null
}

const rows = []
const todoAll = inputs
  .filter((x) => key.has(x.id))
  .sort((a, b) => a.cutoff_turn - b.cutoff_turn || a.id.localeCompare(b.id))
const todo = LIMIT ? todoAll.slice(0, LIMIT) : todoAll
const qvecCache = new Map()

for (const it of todo) {
  await ingestUntil(it.persona, Number(it.cutoff_turn))
  const hits = searchSummaries(db, it.question, { limit: K, tokenizer: tok })
  const got = hits.map((h) => turnOf(h.summary?.id)).filter((n) => n != null)
  const gold = (key.get(it.id)?.evidence_turns || []).map(Number)
  const pack = (channel, gotTurns) => {
    const hitTurns = gotTurns.filter((n) => gold.includes(n))
    const rank = gotTurns.findIndex((n) => gold.includes(n))
    return {
      id: it.id,
      channel,
      persona: it.persona,
      cutoff: it.cutoff_turn,
      gold,
      got: gotTurns,
      hit: hitTurns.length > 0,
      firstHitRank: rank < 0 ? 0 : rank + 1,
      coverage: gold.length ? hitTurns.length / gold.length : 0,
    }
  }
  rows.push(pack('matrix', got))
  if (VECTORS) {
    if (!qvecCache.has(it.id)) {
      const [qv] = await embedder.embed([QPREFIX + it.question])
      qvecCache.set(it.id, Float32Array.from(qv))
    }
    // 只对当前 cutoff 前已入库的摘要算向量（vecCache 本身只含已 ingest 的）
    const vh = vectorHits(vecCache, qvecCache.get(it.id), { limit: Math.max(K * 4, 20) })
    const fused = rrfFuse([hits.map((h) => h.summary?.id).filter(Boolean), vh.map(([id]) => id)], { limit: K })
    rows.push(pack('matrix-vec', fused.map((id) => turnOf(id)).filter((n) => n != null)))
  }
  if (rows.length % 200 < 2) console.error(`... ${rows.length}/${todo.length * (VECTORS ? 2 : 1)} ingested=${state[it.persona].ingested}`)
}

const summarize = (channel) => {
  const list = rows.filter((r) => r.channel === channel)
  const n = list.length || 1
  const hit1 = list.filter((r) => r.firstHitRank === 1).length
  const hitK = list.filter((r) => r.hit).length
  const mrr = list.reduce((s, r) => s + (r.firstHitRank ? 1 / r.firstHitRank : 0), 0) / n
  const cov = list.reduce((s, r) => s + r.coverage, 0) / n
  return { n: list.length, hit1Rate: hit1 / n, hitRate: hitK / n, mrr, coverage: cov }
}
const byChannel = {}
for (const ch of VECTORS ? ['matrix', 'matrix-vec'] : ['matrix']) byChannel[ch] = summarize(ch)

// 单元级（twin_id 同组必须全部通过；无 twin 的 control 不算分）
const unitize = (channel) => {
  const units = new Map()
  for (const r of rows.filter((x) => x.channel === channel)) {
    const k = key.get(r.id)
    if (!k) continue
    if (!k.twin_id && k.kind === 'control') continue
    const u = k.twin_id || r.id
    if (!units.has(u)) units.set(u, [])
    units.get(u).push(r.hit)
  }
  const all = [...units.values()]
  return { nUnits: all.length, unitPass: all.filter((xs) => xs.every(Boolean)).length, unitPassRate: +(all.filter((xs) => xs.every(Boolean)).length / all.length).toFixed(4) }
}
for (const ch of Object.keys(byChannel)) byChannel[ch].unit = unitize(ch)

const result = { k: K, vectors: VECTORS, byChannel, rows }
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(result, null, 2))
console.log(JSON.stringify({ k: K, vectors: VECTORS, byChannel }, null, 2))
console.log(`out=${OUT}`)

#!/usr/bin/env node
/**
 * 只读实验：三通道原始分 + 特征化 rerank，能否超过固定 RRF。
 *
 * 特征只用「同一 query 内可比」的量：各通道名次、1/rank、分数与通道内最大值之比、
 * 命中通道数、query 词在摘要文本里的覆盖率、摘要长度。
 * 评估：5 折交叉验证（逻辑回归手写），holdout 每折，报 hit@5 / MRR。
 * 另在 blind-30 上跑全量（只做观察，不参与调参）。
 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummaries, searchFragBm25, searchSummaryVectors } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const PREFIX = '为这个句子生成表示以用于检索相关文章：'
const POOL = 100
const MODEL = 'Xenova/bge-small-zh-v1.5'
const TRAIN = 'bench/gold-120.jsonl'
const BLIND = 'bench/gold-blind-30.jsonl'

const load = (p) => readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
const train = load(TRAIN)
const blind = load(BLIND)
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const vecs = await emb.embed([...train, ...blind].map((g) => PREFIX + g.query))
const db = new DatabaseSync(DB, { readOnly: true })
const tok = createTokenizer()

function featuresFor(g, qv) {
  const kw = searchSummaries(db, g.query, { limit: POOL, expand: 1, tokenizer: tok })
  const bm = searchFragBm25(db, g.query, { limit: POOL, tokenizer: tok })
  const vec = searchSummaryVectors(db, qv, { limit: POOL, model: MODEL })
  const kwRank = new Map(kw.map((h, i) => [h.summary?.id, { r: i + 1, s: h.score ?? 0 }]))
  const bmRank = new Map(bm.map((h, i) => [h.id, { r: i + 1, s: h.score ?? 0 }]))
  const vecRank = new Map(vec.map((h, i) => [h.id, { r: i + 1, s: h.score ?? 0 }]))
  const maxKw = Math.max(1e-9, ...kw.map((h) => h.score ?? 0))
  const maxBm = Math.max(1e-9, ...bm.map((h) => h.score ?? 0))
  const maxVec = Math.max(1e-9, ...vec.map((h) => h.score ?? 0))
  const ids = new Set([...kwRank.keys(), ...bmRank.keys(), ...vecRank.keys()])
  const qterms = [...new Set(tok.tokenize(g.query))]
  const stmt = db.prepare('SELECT text FROM summary WHERE id = ?')
  const rows = []
  for (const id of ids) {
    const k = kwRank.get(id)
    const b = bmRank.get(id)
    const v = vecRank.get(id)
    const text = stmt.get(id)?.text || ''
    const covered = qterms.filter((t) => text.includes(t)).length / Math.max(1, qterms.length)
    const f = [
      k ? 1 : 0, b ? 1 : 0, v ? 1 : 0,
      k ? 1 / k.r : 0, b ? 1 / b.r : 0, v ? 1 / v.r : 0,
      k ? k.s / maxKw : 0, b ? b.s / maxBm : 0, v ? v.s / maxVec : 0,
      covered,
      Math.min(1, text.length / 200),
    ]
    rows.push({ id, f, label: g.gold.includes(id) ? 1 : 0 })
  }
  return rows
}

const sets = [
  { name: 'train120', gold: train, vecs: vecs.slice(0, train.length) },
  { name: 'blind30', gold: blind, vecs: vecs.slice(train.length) },
]
const goldLenStmt = db.prepare('SELECT text FROM summary WHERE id = ?')
const goldLenOf = (ids) => Math.max(0, ...ids.map((id) => (goldLenStmt.get(id)?.text || '').length))
const data = {}
for (const s of sets) {
  data[s.name] = s.gold.map((g, i) => ({ qid: g.id, type: g.type, goldLen: goldLenOf(g.gold), rows: featuresFor(g, s.vecs[i]) }))
}

// ---- 逻辑回归（全批量梯度下降 + L2） ----
const NF = data.train120[0].rows[0].f.length
function trainLR(samples, { epochs = 400, lr = 0.6, l2 = 1e-3 } = {}) {
  const w = new Float64Array(NF)
  let b = 0
  const pos = samples.filter((s) => s.label === 1).length
  const neg = samples.length - pos
  const wpos = neg / Math.max(1, pos)
  for (let e = 0; e < epochs; e++) {
    const gw = new Float64Array(NF)
    let gb = 0
    for (const s of samples) {
      let z = b
      for (let i = 0; i < NF; i++) z += w[i] * s.f[i]
      const p = 1 / (1 + Math.exp(-z))
      const err = (p - s.label) * (s.label === 1 ? wpos : 1)
      for (let i = 0; i < NF; i++) gw[i] += err * s.f[i]
      gb += err
    }
    const n = samples.length
    for (let i = 0; i < NF; i++) w[i] -= lr * (gw[i] / n + l2 * w[i])
    b -= lr * (gb / n)
  }
  return { w, b }
}
const score = (m, f) => { let z = m.b; for (let i = 0; i < NF; i++) z += m.w[i] * f[i]; return z }
const evalRows = (preds) => {
  const hits = preds.map((p) => (p.goldRank >= 0 && p.goldRank < 5 ? 1 : 0))
  const rr = preds.map((p) => (p.goldRank >= 0 ? 1 / (p.goldRank + 1) : 0))
  const by = {}
  for (const t of ['semantic', 'real', 'ambiguous']) {
    const sub = preds.filter((p) => p.type === t)
    if (sub.length) by[t] = +(sub.reduce((s, p) => s + (p.goldRank >= 0 && p.goldRank < 5 ? 1 : 0), 0) / sub.length).toFixed(3)
  }
  return { hit5: +(hits.reduce((a, c) => a + c, 0) / hits.length).toFixed(3), mrr: +(rr.reduce((a, c) => a + c, 0) / rr.length).toFixed(3), byType: by }
}
function rankOf(rows, scorer) {
  const sorted = [...rows].sort((a, b) => scorer(b) - scorer(a))
  return sorted.findIndex((r) => r.label === 1)
}
function baseline(rows) {
  // 生产 RRF：kw 0.5 / bm 1 / vec 1，k=60
  const rrf = rows.map((r) => {
    const [kwp, bmp, vp] = [r.f[0], r.f[1], r.f[2]]
    // f[3..5] 存的是 1/rank；这里还原 rank 后用生产公式 weight/(60+rank+1)。
    const [kwr, bmr, vr] = [r.f[3] ? 1 / r.f[3] : 0, r.f[4] ? 1 / r.f[4] : 0, r.f[5] ? 1 / r.f[5] : 0]
    return { r, s: (kwp ? 0.5 / (60 + kwr + 1) : 0) + (bmp ? 1 / (60 + bmr + 1) : 0) + (vp ? 1 / (60 + vr + 1) : 0) }
  })
  const sorted = rrf.sort((a, b) => b.s - a.s)
  return sorted.findIndex((x) => x.r.label === 1)
}

// 5 折
const foldOf = (i) => i % 5
const preds = data.train120.map(() => null)
for (let k = 0; k < 5; k++) {
  const trainS = data.train120.filter((_, i) => foldOf(i) !== k).flatMap((d) => d.rows)
  const model = trainLR(trainS)
  data.train120.forEach((d, i) => { if (foldOf(i) === k) preds[i] = { qid: d.qid, type: d.type, goldRank: rankOf(d.rows, (r) => score(model, r.f)) } })
}
const basePreds = data.train120.map((d) => ({ qid: d.qid, type: d.type, goldRank: baseline(d.rows) }))
const fullModel = trainLR(data.train120.flatMap((d) => d.rows))
const blindPreds = data.blind30.map((d) => ({ qid: d.qid, type: d.type, goldRank: rankOf(d.rows, (r) => score(fullModel, r.f)) }))
const blindBase = data.blind30.map((d) => ({ qid: d.qid, type: d.type, goldRank: baseline(d.rows) }))

// ---- 消融：逐项砍特征，看哪一项真正扛着提升 ----
const maskOf = (drop) => { const m = new Array(NF).fill(1); for (const i of drop) m[i] = 0; return m }
const masked = (rows, m) => rows.map((r) => ({ ...r, f: r.f.map((x, i) => (m[i] ? x : 0)) }))
const ablations = {}
for (const [name, drop] of [
  ['full', []],
  ['no-length', [10]],
  ['no-covered', [9]],
  ['no-length-no-covered', [9, 10]],
  ['rank-only', [0, 1, 2, 6, 7, 8, 9, 10]],
]) {
  const m = maskOf(drop)
  const oof = data.train120.map(() => null)
  for (let k = 0; k < 5; k++) {
    const tr = masked(data.train120.filter((_, i) => foldOf(i) !== k).flatMap((d) => d.rows), m)
    const model = trainLR(tr)
    data.train120.forEach((d, i) => { if (foldOf(i) === k) oof[i] = { qid: d.qid, type: d.type, goldRank: rankOf(masked(d.rows, m), (r) => score(model, r.f)) } })
  }
  const model = trainLR(masked(data.train120.flatMap((d) => d.rows), m))
  const blindP = data.blind30.map((d) => ({ qid: d.qid, type: d.type, goldLen: d.goldLen, goldRank: rankOf(masked(d.rows, m), (r) => score(model, r.f)) }))
  const byLen = (preds) => {
    const part = (lo, hi) => {
      const sub = preds.filter((p) => p.goldLen >= lo && p.goldLen < hi)
      return sub.length ? { n: sub.length, hit5: +(sub.filter((p) => p.goldRank >= 0 && p.goldRank < 5).length / sub.length).toFixed(3) } : { n: 0 }
    }
    return { short: part(0, 150), long: part(150, 1e9) }
  }
  ablations[name] = {
    train120_5fold: evalRows(oof),
    blind30: evalRows(blindP),
    blind30_byLen: byLen(blindP),
    weights: [...model.w].map((x) => +x.toFixed(3)),
  }
}

const out = {
  weights: [...fullModel.w].map((x) => +x.toFixed(4)), bias: +fullModel.b.toFixed(4),
  train120: { baseline: evalRows(basePreds), lr5fold: evalRows(preds) },
  blind30: { baseline: evalRows(blindBase), lr: evalRows(blindPreds) },
  ablations,
}
console.log('variant                  gold120_5fold(hit5/mrr)   blind30(hit5/mrr)')
const fmt = (e) => `${e.hit5.toFixed(3)}/${e.mrr.toFixed(3)}`
console.log(`${'baseline'.padEnd(24)} ${fmt(out.train120.baseline).padEnd(26)} ${fmt(out.blind30.baseline)}`)
for (const [name, a] of Object.entries(out.ablations)) {
  console.log(`${name.padEnd(24)} ${fmt(a.train120_5fold).padEnd(26)} ${fmt(a.blind30)}`)
}
console.log('\nblind30 by gold length (short<150 / long>=150), hit@5:')
for (const [name, a] of Object.entries(out.ablations)) {
  const s = a.blind30_byLen.short, l = a.blind30_byLen.long
  console.log(`${name.padEnd(24)} short ${s.n ? s.hit5 : '-'}   long ${l.n ? l.hit5 : '-'}`)
}
db.close()

#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-cmb-baselines.mjs —— CMB 2.2 开发集检索侧基线。
 *
 * 三个通道，同一把尺子（evidence_turns）：
 *   recent6  只取截止前最近 6 轮
 *   bm25     全历史分词 BM25（df 用全库，近似）
 *   dense    bge-small-zh-v1.5 余弦；查询分别测 raw / 官方 instruction 前缀
 *
 * 用法：node scripts/bench-cmb-baselines.mjs
 */

import '../io-node.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createTokenizer } from '../core/tree/terms.mjs'
import { createEmbedder } from 'file:///E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'

const ROOT = 'E:/dsh_work/bench/cmb/dataset'
const OUT = 'E:/dsh_work/bench/cmb-baselines-dev.json'
const K = 5
const QPREFIX = '为这个句子生成表示以用于检索相关文章：'

const jl = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const histories = { M01: jl(`${ROOT}/histories/M01.jsonl`), M02: jl(`${ROOT}/histories/M02.jsonl`) }
const inputs = jl('E:/dsh_work/bench/exam-inputs.jsonl')
const key = new Map(jl(`${ROOT}/review-only/answer-key.jsonl`).map((x) => [x.id, x]))

const tok = createTokenizer()
const docs = []
for (const [persona, hist] of Object.entries(histories)) {
  for (const t of hist) {
    docs.push({
      turn: Number(t['轮次']),
      persona,
      text: `用户：${t['用户消息'] || ''}\n小满：${t['助手回复'] || ''}`,
    })
  }
}
console.log(`docs=${docs.length}`)

// ---- BM25 ----
const tokenized = docs.map((d) => [...new Set(tok.tokenize(d.text))])
const df = new Map()
for (const terms of tokenized) for (const t of terms) df.set(t, (df.get(t) || 0) + 1)
const avgdl = tokenized.reduce((s, x) => s + x.length, 0) / tokenized.length
function bm25(query, allowed) {
  const qs = [...new Set(tok.tokenize(query))]
  const scored = []
  for (const i of allowed) {
    const terms = tokenized[i]
    if (!terms.length) continue
    let s = 0
    for (const q of qs) {
      if (!terms.includes(q)) continue
      const f = terms.filter((x) => x === q).length
      const n = df.get(q) || 1
      s += Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * ((f * 2.2) / (f + 1.2 * (0.25 + 0.75 * terms.length / avgdl)))
    }
    if (s > 0) scored.push([i, s])
  }
  scored.sort((a, b) => b[1] - a[1])
  return scored.slice(0, K).map(([i]) => docs[i])
}

// ---- dense ----
const embedder = await createEmbedder({ cachePath: 'E:/dsh_work/bench/embed-cache.db' })
console.log('embedding docs...')
const docVecs = []
const BATCH = 64
for (let i = 0; i < docs.length; i += BATCH) {
  const slice = docs.slice(i, i + BATCH).map((d) => d.text)
  const vecs = await embedder.embed(slice)
  for (const v of vecs) docVecs.push(v)
  if ((i / BATCH) % 20 === 0) console.log(`  ${docVecs.length}/${docs.length}`)
}
console.log(`docVecs=${docVecs.length}`)
const dot = (a, b) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}
const items = inputs.filter((x) => key.has(x.id))
async function embedAll(texts) {
  const out = []
  for (let i = 0; i < texts.length; i += BATCH) {
    const vecs = await embedder.embed(texts.slice(i, i + BATCH))
    for (const v of vecs) out.push(v)
  }
  return out
}
console.log('embedding queries...')
const qrawArr = await embedAll(items.map((x) => x.question))
const qpreArr = await embedAll(items.map((x) => QPREFIX + x.question))
const qraw = new Map(items.map((x, i) => [x.id, qrawArr[i]]))
const qpre = new Map(items.map((x, i) => [x.id, qpreArr[i]]))

const byPersona = {}
const rows = []
const addMetric = (name, r, res) => {
  const b = (byPersona[name] ||= { n: 0, hit: 0, hit1: 0, mrr: 0 })
  b.n++
  b.hit += res.hit ? 1 : 0
  b.hit1 += res.rank === 1 ? 1 : 0
  b.mrr += res.rank ? 1 / res.rank : 0
  rows.push({ id: r.id, channel: name, gold: res.gold, got: res.got, rank: res.rank })
}
const judge = (gold, gotTurns) => {
  const i = gotTurns.findIndex((n) => gold.includes(n))
  return { hit: i >= 0, rank: i < 0 ? 0 : i + 1, gold, got: gotTurns }
}

for (const it of items) {
  if (!key.has(it.id)) continue
  const gold = (key.get(it.id)?.evidence_turns || []).map(Number)
  const cutoff = Number(it.cutoff_turn)
  const allowed = docs.map((d, i) => (d.persona === it.persona && d.turn < cutoff ? i : -1)).filter((i) => i >= 0)
  // recent6
  addMetric('recent6', it, judge(gold, allowed.slice(-6).map((i) => docs[i].turn)))
  // bm25
  addMetric('bm25', it, judge(gold, bm25(it.question, allowed).map((d) => d.turn)))
  // dense
  if (!qraw.has(it.id)) qraw.set(it.id, await qvec(it.question))
  if (!qpre.has(it.id)) qpre.set(it.id, await qvec(QPREFIX + it.question))
  for (const [name, qv] of [['dense-raw', qraw.get(it.id)], ['dense-prefix', qpre.get(it.id)]]) {
    const scored = allowed.map((i) => [i, dot(qv, docVecs[i])]).sort((a, b) => b[1] - a[1]).slice(0, K)
    addMetric(name, it, judge(gold, scored.map(([i]) => docs[i].turn)))
  }
}

for (const b of Object.values(byPersona)) {
  b.hitRate = b.hit / b.n
  b.hit1Rate = b.hit1 / b.n
  b.mrr /= b.n
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify({ k: K, byPersona, rows }, null, 2))
console.log(JSON.stringify({ k: K, byPersona }, null, 2))
console.log(`out=${OUT}`)

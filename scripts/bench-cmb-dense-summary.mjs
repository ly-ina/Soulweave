#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-cmb-dense-summary.mjs —— CMB 2.2 开发集：dense-summary 基线。
 *
 * 目的：把「矩阵本身弱」和「extractiveSummary 压缩丢信息」分开。
 * 这里读的文本和矩阵读的**完全同一份**：buildTurnRecord(...).text（即 summary.text），
 * 不走原文全文，也不额外加摘要。唯一变量是检索方式（dense 余弦 vs 矩阵）。
 *
 * 两个通道：dense-summary-raw / dense-summary-prefix（查询前缀同 bge 官方 instruction）。
 * 输出逐题 rows + 行级/单元级汇总（twin_id 同组必须全部通过）。
 *
 * 用法：node scripts/bench-cmb-dense-summary.mjs [--persona M01]
 */
import '../io-node.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createTokenizer } from '../core/tree/terms.mjs'
import { buildTurnRecord } from '../core/tree/ingest.mjs'
import { createEmbedder } from 'file:///E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'

const ROOT = 'E:/dsh_work/bench/cmb/dataset'
const OUT = 'E:/dsh_work/bench/cmb-dense-summary-dev.json'
const K = 5
const QPREFIX = '为这个句子生成表示以用于检索相关文章：'

const argv = process.argv.slice(2)
const PERSONA = (() => {
  const i = argv.indexOf('--persona')
  return i >= 0 ? argv[i + 1] : null
})()

const jl = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const histories = {
  M01: jl(`${ROOT}/histories/M01.jsonl`),
  M02: jl(`${ROOT}/histories/M02.jsonl`),
}
const inputs = jl('E:/dsh_work/bench/exam-inputs.jsonl').filter((x) => !PERSONA || x.persona === PERSONA)
const key = new Map(jl(`${ROOT}/review-only/answer-key.jsonl`).map((x) => [x.id, x]))

const tok = createTokenizer()

// ---- 1. 预计算每轮摘要文本（与 bench-cmb.mjs ingest 的输入完全一致）----
const docs = []
for (const [persona, hist] of Object.entries(histories)) {
  if (PERSONA && persona !== PERSONA) continue
  for (const t of hist) {
    const turn = Number(t['轮次'])
    const ts = Date.parse(t['逻辑时间']) || 0
    const rec = buildTurnRecord({
      sid: persona,
      turn,
      msgs: [
        { role: 'user', text: String(t['用户消息'] || ''), seq: turn * 10 + 1, t: ts },
        { role: 'assistant', text: String(t['助手回复'] || ''), seq: turn * 10 + 2, t: ts + 1000 },
      ],
      tokenizer: tok,
    })
    if (rec) docs.push({ persona, turn: rec.turn, text: rec.text })
  }
}
console.log(`docs=${docs.length}`)

// ---- 2. 嵌入摘要文本 ----
const embedder = await createEmbedder({ cachePath: 'E:/dsh_work/bench/embed-cache.db' })
const BATCH = 64
const docVecs = []
for (let i = 0; i < docs.length; i += BATCH) {
  const vecs = await embedder.embed(docs.slice(i, i + BATCH).map((d) => d.text))
  for (const v of vecs) docVecs.push(v)
  if ((i / BATCH) % 20 === 0) console.log(`  ${docVecs.length}/${docs.length}`)
}
console.log(`docVecs=${docVecs.length}`)

const dot = (a, b) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}
const embedAll = async (texts) => {
  const out = []
  for (let i = 0; i < texts.length; i += BATCH) {
    const vecs = await embedder.embed(texts.slice(i, i + BATCH))
    for (const v of vecs) out.push(v)
  }
  return out
}

const items = inputs.filter((x) => key.has(x.id))
console.log(`items=${items.length}`)
console.log('embedding queries...')
const qrawArr = await embedAll(items.map((x) => x.question))
const qpreArr = await embedAll(items.map((x) => QPREFIX + x.question))

// 按 persona 分桶，避免逐题扫全库
const byP = {}
for (let i = 0; i < docs.length; i++) (byP[docs[i].persona] ||= []).push(i)

const rows = []
const judge = (gold, gotTurns) => {
  const i = gotTurns.findIndex((n) => gold.includes(n))
  return { hit: i >= 0, rank: i < 0 ? 0 : i + 1, gold, got: gotTurns }
}

for (let qi = 0; qi < items.length; qi++) {
  const it = items[qi]
  const gold = (key.get(it.id)?.evidence_turns || []).map(Number)
  const cutoff = Number(it.cutoff_turn)
  const allowed = (byP[it.persona] || []).filter((i) => docs[i].turn < cutoff)
  for (const [name, qv] of [
    ['dense-summary-raw', qrawArr[qi]],
    ['dense-summary-prefix', qpreArr[qi]],
  ]) {
    const scored = allowed
      .map((i) => [i, dot(qv, docVecs[i])])
      .sort((a, b) => b[1] - a[1])
      .slice(0, K)
    rows.push({ id: it.id, channel: name, ...judge(gold, scored.map(([i]) => docs[i].turn)) })
  }
}

// ---- 3. 行级 + 单元级汇总 ----
const summarize = (channel) => {
  const list = rows.filter((r) => r.channel === channel)
  const rowHit = list.filter((r) => r.hit).length
  const units = new Map()
  for (const r of list) {
    const k = key.get(r.id)
    if (!k) continue
    // 无 twin 的 control 行不单独计分（沿用 CMB 口径）
    if (!k.twin_id && k.kind === 'control') continue
    const u = k.twin_id || r.id
    if (!units.has(u)) units.set(u, [])
    units.get(u).push(r.hit)
  }
  const uAll = [...units.values()]
  const uPass = uAll.filter((xs) => xs.every(Boolean)).length
  return {
    nRows: list.length,
    rowHit,
    rowHitRate: +(rowHit / list.length).toFixed(4),
    nUnits: uAll.length,
    unitPass: uPass,
    unitPassRate: +(uPass / uAll.length).toFixed(4),
  }
}

const out = { k: K, byChannel: {}, rows }
for (const ch of ['dense-summary-raw', 'dense-summary-prefix']) out.byChannel[ch] = summarize(ch)
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(out, null, 2))
console.log(JSON.stringify(out.byChannel, null, 2))
console.log(`out=${OUT}`)

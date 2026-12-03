#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-paraphrase.mjs —— 「换说法」召回损耗基准。
 *
 * 每条样本 = 一个真实摘要目标 + 两种问法：
 *   literal：从摘要正文里截的短语，用来确认这条摘要在词图上「本来够得着」；
 *   para   ：人工换一种说法，避开摘要里的原词，模拟人回忆时不给原话。
 *
 * 指标：searchSummaries(top24) 与 searchMatrixRecall(top10) 里目标摘要的排名。
 * 这不是准确率，是「同一目标换词后还找不找得回来」的对照。
 *
 * 用法：
 *   node scripts/bench-paraphrase.mjs
 *   node scripts/bench-paraphrase.mjs --set=bench/paraphrase-15.json --db=C:/.../soul-memory.db
 *   node scripts/bench-paraphrase.mjs --out=E:/tmp/para.json
 */
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { searchSummaries } from '../core/tree/retrieve.mjs'
import { searchMatrixRecall } from '../core/tree/recall-bridge.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const stamp = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const SET = arg('set', 'bench/paraphrase-15.json')
const OUT = arg('out', `E:/dsh_work/lanxi/tmp/bench-paraphrase-${stamp()}.json`)
const GRAPH_K = Number(arg('graph-k', 24))
const FINAL_K = Number(arg('final-k', 10))

const cases = JSON.parse(readFileSync(SET, 'utf8'))
const db = new DatabaseSync(DB_PATH, { readOnly: true })
const tok = createTokenizer()

const rank = (ids, target) => {
  const i = ids.indexOf(target)
  return i < 0 ? null : i + 1
}

const rows = []
for (const c of cases) {
  const targetRow = db.prepare('SELECT text FROM summary WHERE id = ?').get(c.target)
  const seeds = [...new Set(tok.tokenize(c.para))]
  const shared = targetRow ? seeds.filter((s) => String(targetRow.text).includes(s)) : []

  const litGraph = searchSummaries(db, c.literal, { limit: GRAPH_K, presence: false }).map((h) => h.summary.id)
  const litFinal = searchMatrixRecall(DB_PATH, c.literal, FINAL_K, {}).entries.map((e) => e.id)

  const paraGraph = searchSummaries(db, c.para, { limit: GRAPH_K, presence: false }).map((h) => h.summary.id)
  const paraFinal = searchMatrixRecall(DB_PATH, c.para, FINAL_K, {}).entries.map((e) => e.id)

  rows.push({
    label: c.label,
    target: c.target,
    literal: c.literal,
    para: c.para,
    targetFound: Boolean(targetRow),
    seeds,
    shared,
    litGraph: rank(litGraph, c.target),
    litFinal: rank(litFinal, c.target),
    paraGraph: rank(paraGraph, c.target),
    paraFinal: rank(paraFinal, c.target),
  })
}

const n = rows.length
const hit = (k, top) => rows.filter((r) => r[k] != null && r[k] <= top).length
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—')

console.log('label | 换说法后与目标共享的词 | literal 图' + GRAPH_K + ' | literal 终' + FINAL_K + ' | para 图' + GRAPH_K + ' | para 终' + FINAL_K)
for (const r of rows) {
  const f = (v) => (v == null ? '—' : String(v))
  console.log(`${r.label} | ${r.shared.join(',') || '无'} | ${f(r.litGraph)} | ${f(r.litFinal)} | ${f(r.paraGraph)} | ${f(r.paraFinal)}`)
}

const summary = {
  n,
  db: DB_PATH,
  set: SET,
  graphK: GRAPH_K,
  finalK: FINAL_K,
  literal: { graph: hit('litGraph', GRAPH_K), final: hit('litFinal', FINAL_K) },
  paraphrase: { graph: hit('paraGraph', GRAPH_K), final: hit('paraFinal', FINAL_K) },
  noSharedTerm: rows.filter((r) => r.shared.length === 0).length,
}
console.log(`\n汇总 n=${n}`)
console.log(`literal 图${GRAPH_K} ${summary.literal.graph}/${n} (${pct(summary.literal.graph, n)})  终${FINAL_K} ${summary.literal.final}/${n} (${pct(summary.literal.final, n)})`)
console.log(`para    图${GRAPH_K} ${summary.paraphrase.graph}/${n} (${pct(summary.paraphrase.graph, n)})  终${FINAL_K} ${summary.paraphrase.final}/${n} (${pct(summary.paraphrase.final, n)})`)
console.log(`para 与目标零共享词：${summary.noSharedTerm}/${n}`)

writeFileSync(OUT, JSON.stringify({ summary, rows }, null, 2), 'utf8')
console.log(`\n[out] ${OUT}`)





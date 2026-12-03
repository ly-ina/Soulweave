#!/usr/bin/env node
/**
 * 只读诊断：gold 命中的摘要 vs 未命中的候选，在「索引型/枚举型」指标上有没有区分度。
 * 如果分布重叠严重，就不要做这个特征。
 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummariesHybrid, RETRIEVAL_QUERY_INSTRUCTION } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const load = (p) => readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))

const metrics = (text) => {
  const n = Math.max(1, text.length)
  const digits = (text.match(/[0-9]/g) || []).length
  const seps = (text.match(/[：:；;|→·①-⑳]/g) || []).length
  const paths = (text.match(/[A-Za-z]:\\|\/[\w.-]+\//g) || []).length
  const lines = text.split('\n').filter((l) => l.trim()).length
  return {
    len: text.length,
    digit: digits / n,
    sep: seps / n,
    path: paths / Math.max(1, lines),
    lines,
  }
}

const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const db = new DatabaseSync(DB, { readOnly: true })
const tok = createTokenizer()

// 无选择偏差：gold 摘要全取；背景从 summary 表随机抽（固定种子）。
const rows = { gold: [], other: [] }
const goldIds = new Set()
for (const file of ['bench/gold-120.jsonl', 'bench/gold-blind-30.jsonl']) {
  for (const g of load(file)) for (const id of g.gold) goldIds.add(id)
}
const getText = db.prepare('SELECT text FROM summary WHERE id = ?')
for (const id of goldIds) {
  const s = getText.get(id)
  if (s) rows.gold.push(metrics(s.text || ''))
}
const pool = db.prepare('SELECT id, text FROM summary ORDER BY id').all()
let seed = 42
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); ;[pool[i], pool[j]] = [pool[j], pool[i]] }
for (const r of pool.slice(0, 600)) rows.other.push(metrics(r.text || ''))
const med = (arr, k) => { const s = arr.map((x) => x[k]).sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? 0 }
const mean = (arr, k) => arr.reduce((s, x) => s + x[k], 0) / Math.max(1, arr.length)
const auc = (key) => {
  const g = rows.gold.map((x) => x[key]), o = rows.other.map((x) => x[key])
  let win = 0
  for (const a of g) for (const b of o) win += a > b ? 1 : a === b ? 0.5 : 0
  return win / Math.max(1, g.length * o.length)
}
console.log(`gold=${rows.gold.length} other=${rows.other.length}`)
console.log('metric   gold_mean  other_mean  gold_med  other_med  AUC(gold>other)')
for (const k of ['len', 'digit', 'sep', 'path', 'lines']) {
  console.log(`${k.padEnd(8)} ${mean(rows.gold, k).toFixed(3).padStart(9)} ${mean(rows.other, k).toFixed(3).padStart(11)} ${med(rows.gold, k).toString().padStart(9)} ${med(rows.other, k).toString().padStart(10)} ${auc(k).toFixed(3).padStart(8)}`)
}
db.close()

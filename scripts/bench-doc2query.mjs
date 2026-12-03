#!/usr/bin/env node
/**
 * 只读原型：doc2query（把笔记改写成用户可能怎么问）能否桥接 zero-overlap 查询。
 *
 * 封闭池实验：对 N 条 gold 摘要各生成 3 条口语问题，比较
 *   raw  = 直接用摘要原文当文档
 *   d2q  = 用生成的问题当文档
 * 在同一个 N 候选池里，原 gold query 能否命中自己的摘要。
 *
 *   node scripts/bench-doc2query.mjs --type=semantic --n=40
 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { RETRIEVAL_QUERY_INSTRUCTION } from '../core/tree/retrieve.mjs'

const arg = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : dflt
}
const N = Number(arg('n', '40'))
const TYPE = arg('type', 'semantic')
const MODEL = arg('model', 'qwen3:8b')
const OLLAMA = arg('ollama', 'http://127.0.0.1:11434')
const CONC = Number(arg('conc', '3'))
const SYSTEM = `你是个人记忆库的索引生成器。下面给一条笔记，请站在用户以后翻找它的角度，写出 3 条他可能说出口的口语化问题或描述。
规则：
- 输出 JSON：{"queries":["...","...","..."]}
- 每条不超过 60 字，像真人临时想起来的说法，可用「那个/后来/当时」这类口语；
- 必须保留笔记里的关键实体/术语，但不要照抄整句；
- 不要编造笔记里没有的数字、日期、人名；
- 不要解释，不要 markdown。`

async function gen(text) {
  const res = await fetch(`${OLLAMA.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, stream: false, think: false, format: 'json',
      options: { temperature: 0.4, num_predict: 300 },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `【笔记】\n${text.slice(0, 1200)}` },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error(`ollama ${res.status}`)
  const j = await res.json()
  let s = String(j?.message?.content || '')
  const a = s.indexOf('{'); const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) s = s.slice(a, b + 1)
  let parsed = null
  try { parsed = JSON.parse(s) } catch {}
  return (Array.isArray(parsed?.queries) ? parsed.queries : []).map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 3)
}

const gold = readFileSync('bench/gold-120.jsonl', 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
  .filter((g) => !TYPE || g.type === TYPE).slice(0, N)
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true })
const getText = db.prepare('SELECT text FROM summary WHERE id=?')
const items = gold.map((g) => ({ ...g, text: String(getText.get(g.gold[0])?.text || '') })).filter((g) => g.text)
const generated = new Array(items.length)
let next = 0
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < items.length) {
    const i = next++
    try { generated[i] = await gen(items[i].text) } catch (e) { generated[i] = []; console.error(`gen fail ${items[i].id}: ${e.message}`) }
  }
}))
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const qvecs = await emb.embed(items.map((g) => RETRIEVAL_QUERY_INSTRUCTION + g.query))
const rawDocs = await emb.embed(items.map((g) => g.text))
const d2qDocs = await emb.embed(items.map((g, i) => (generated[i] || []).join('\n') || g.text))
const bothDocs = await emb.embed(items.map((g, i) => `${g.text}\n${(generated[i] || []).join('\n')}`))
const dot = (a, b) => { let s = 0; for (let k = 0; k < a.length; k++) s += a[k] * b[k]; return s }
function rankFor(qv, docs, self) {
  const scored = docs.map((d, i) => ({ i, s: dot(qv, d) })).sort((a, b) => b.s - a.s)
  return scored.findIndex((x) => x.i === self)
}
const acc = { raw: [0, 0], d2q: [0, 0], both: [0, 0] }
const rows = []
for (let i = 0; i < items.length; i++) {
  const r = rankFor(qvecs[i], rawDocs, i)
  const d = rankFor(qvecs[i], d2qDocs, i)
  const b = rankFor(qvecs[i], bothDocs, i)
  for (const [k, v] of [['raw', r], ['d2q', d], ['both', b]]) {
    if (v === 0) acc[k][0]++
    if (v >= 0 && v < 5) acc[k][1]++
  }
  rows.push({ id: items[i].id, rawRank: r, d2qRank: d, bothRank: b, q: items[i].query, generated: generated[i] })
}
const pct = (x) => +(x / items.length).toFixed(3)
console.log(JSON.stringify({
  n: items.length, type: TYPE,
  raw: { hit1: pct(acc.raw[0]), hit5: pct(acc.raw[1]) },
  d2q: { hit1: pct(acc.d2q[0]), hit5: pct(acc.d2q[1]) },
  both: { hit1: pct(acc.both[0]), hit5: pct(acc.both[1]) },
  rows: rows.slice(0, 6),
}, null, 2))
db.close()

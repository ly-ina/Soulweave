#!/usr/bin/env node
/**
 * 只读：用 371 条真实 query 抽查生产重排，专找「长而跑题」的 top1。
 * 可疑判据：top1 摘要 >250 字，且 query 词覆盖率 <0.3。
 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummariesHybrid, RETRIEVAL_QUERY_INSTRUCTION } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const labels = JSON.parse(readFileSync('tmp/labels.json', 'utf8'))
const seen = new Set()
const queries = []
for (const s of labels.sessions) {
  for (const c of s.calls) {
    if (c.name !== 'soul_recall' && c.name !== 'memory_search') continue
    const q = String(c.args.query || c.args.q || '').trim()
    if (!q || q.length < 3 || seen.has(q)) continue
    seen.add(q)
    queries.push(q)
  }
}
const pick = queries.filter((_, i) => i % Math.max(1, Math.floor(queries.length / 40)) === 0).slice(0, 40)

const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const vecs = await emb.embed(pick.map((q) => RETRIEVAL_QUERY_INSTRUCTION + q))
const db = new DatabaseSync(DB, { readOnly: true })
const tok = createTokenizer()

let suspicious = 0
const rows = []
for (let i = 0; i < pick.length; i++) {
  const hits = searchSummariesHybrid(db, pick[i], { limit: 5, pool: 30, tokenizer: tok, queryVec: vecs[i], vectorModel: 'Xenova/bge-small-zh-v1.5' })
  if (!hits.length) continue
  const top = hits[0].summary
  const qterms = [...new Set(tok.tokenize(pick[i]))]
  const covered = qterms.length ? qterms.filter((t) => (top.text || '').includes(t)).length / qterms.length : 0
  const len = (top.text || '').length
  const bad = len > 250 && covered < 0.3
  if (bad) suspicious += 1
  rows.push({ q: pick[i], len, covered: +covered.toFixed(2), score: hits[0].score, bad, top: (top.text || '').slice(0, 70).replace(/\n/g, ' ') })
}
console.log(`queries=${pick.length} suspicious=${suspicious} (${(suspicious / pick.length * 100).toFixed(0)}%)`)
console.log('\n--- suspicious top1')
for (const r of rows.filter((x) => x.bad)) console.log(`[len=${r.len} cov=${r.covered}] ${r.q}\n    -> ${r.top}`)
console.log('\n--- normal top1 (sample 6)')
for (const r of rows.filter((x) => !x.bad).slice(0, 6)) console.log(`[len=${r.len} cov=${r.covered}] ${r.q}\n    -> ${r.top}`)
db.close()

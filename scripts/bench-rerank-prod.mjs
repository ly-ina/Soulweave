#!/usr/bin/env node
/** 只读：生产 searchSummariesHybrid（已接入白盒重排）在 gold-120 / blind-30 上的 hit@5 与 MRR。 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummariesHybrid, RETRIEVAL_QUERY_INSTRUCTION } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const sets = [
  ['gold-120', 'bench/gold-120.jsonl'],
  ['blind-30', 'bench/gold-blind-30.jsonl'],
]
const load = (p) => readFileSync(p, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const db = new DatabaseSync(DB, { readOnly: true })
const tok = createTokenizer()
const out = {}
for (const [name, file] of sets) {
  const gold = load(file)
  const vecs = await emb.embed(gold.map((g) => RETRIEVAL_QUERY_INSTRUCTION + g.query))
  const preds = []
  for (let i = 0; i < gold.length; i++) {
    const hits = searchSummariesHybrid(db, gold[i].query, { limit: 5, pool: 30, tokenizer: tok, queryVec: vecs[i], vectorModel: 'Xenova/bge-small-zh-v1.5' })
    const rank = hits.findIndex((h) => gold[i].gold.includes(h.summary.id))
    preds.push({ type: gold[i].type, rank })
  }
  const hit5 = preds.filter((p) => p.rank >= 0).length / preds.length
  const mrr = preds.reduce((s, p) => s + (p.rank >= 0 ? 1 / (p.rank + 1) : 0), 0) / preds.length
  const by = {}
  for (const t of ['semantic', 'real', 'ambiguous']) {
    const sub = preds.filter((p) => p.type === t)
    if (sub.length) by[t] = +(sub.filter((p) => p.rank >= 0).length / sub.length).toFixed(3)
  }
  out[name] = { n: preds.length, hit5: +hit5.toFixed(3), mrr: +mrr.toFixed(3), byType: by }
}
console.log(JSON.stringify(out, null, 2))
db.close()

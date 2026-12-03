#!/usr/bin/env node
/** 只读：gold-blind-30 每条 gold 在三路各自的名次，定位瓶颈通道。 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummaries, searchFragBm25, searchSummaryVectors } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'
import { RETRIEVAL_QUERY_INSTRUCTION } from '../core/tree/retrieve.mjs'

const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true })
const tok = createTokenizer()
const gold = readFileSync('bench/gold-blind-30.jsonl', 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const vecs = await emb.embed(gold.map((g) => RETRIEVAL_QUERY_INSTRUCTION + g.query))
const LIM = 100
let stats = { n: 0, any5: 0, kw5: 0, bm5: 0, vec5: 0, any20: 0, none100: 0 }
for (let i = 0; i < gold.length; i++) {
  const g = gold[i]
  const id = g.gold[0]
  const kw = searchSummaries(db, g.query, { limit: LIM, expand: 1, tokenizer: tok }).map((h) => h.summary.id)
  const bm = searchFragBm25(db, g.query, { limit: LIM, tokenizer: tok }).map((h) => h.id)
  const vec = searchSummaryVectors(db, vecs[i], { limit: LIM, model: 'Xenova/bge-small-zh-v1.5' }).map((h) => h.id)
  const ri = (a) => a.indexOf(id)
  const r = { kw: ri(kw), bm: ri(bm), vec: ri(vec) }
  const best = Math.min(...Object.values(r).filter((x) => x >= 0))
  const any5 = Object.values(r).some((x) => x >= 0 && x < 5)
  const any20 = Object.values(r).some((x) => x >= 0 && x < 20)
  const none100 = Object.values(r).every((x) => x < 0)
  stats.n++; if (any5) stats.any5++; if (r.kw >= 0 && r.kw < 5) stats.kw5++; if (r.bm >= 0 && r.bm < 5) stats.bm5++; if (r.vec >= 0 && r.vec < 5) stats.vec5++
  if (any20) stats.any20++; if (none100) stats.none100++
  console.log(`${g.id}\t${g.type}\tkw=${r.kw}\tbm=${r.bm}\tvec=${r.vec}\tbest=${Number.isFinite(best) ? best : '>100'}`)
}
console.log(JSON.stringify(stats))
db.close()

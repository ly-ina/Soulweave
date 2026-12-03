#!/usr/bin/env node
/** 只读：生产三路 RRF 下，查询侧检索指令（bge 官方前缀）是否仍增益。 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummariesHybrid } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const GOLD = process.argv.find((a) => a.startsWith('--gold='))?.slice(7) || 'bench/gold-blind-30.jsonl'
const PREFIX = '为这个句子生成表示以用于检索相关文章：'
const gold = readFileSync(GOLD, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const rawVecs = await emb.embed(gold.map((g) => g.query))
const preVecs = await emb.embed(gold.map((g) => PREFIX + g.query))
const db = new DatabaseSync(DB, { readOnly: true })
const tok = createTokenizer()
const model = 'Xenova/bge-small-zh-v1.5'

function evalOne(qv) {
  const rows = []
  for (let i = 0; i < gold.length; i++) {
    const g = gold[i]
    const hits = searchSummariesHybrid(db, g.query, {
      limit: 5, expand: 1, tokenizer: tok, queryVec: qv[i], vectorModel: model,
    })
    const ids = hits.map((h) => h.summary.id)
    const rank = ids.indexOf(g.gold[0])
    rows.push({ type: g.type, hit: rank >= 0 ? 1 : 0, rr: rank >= 0 ? 1 / (rank + 1) : 0 })
  }
  const avg = (f) => rows.reduce((s, r) => s + f(r), 0) / rows.length
  const byType = {}
  for (const t of ['semantic', 'real', 'ambiguous']) {
    const sub = rows.filter((r) => r.type === t)
    byType[t] = sub.length ? { n: sub.length, hit: +(sub.reduce((s, r) => s + r.hit, 0) / sub.length).toFixed(3) } : null
  }
  return { hit5: +avg((r) => r.hit).toFixed(3), mrr: +avg((r) => r.rr).toFixed(3), byType }
}

const raw = evalOne(rawVecs)
const pre = evalOne(preVecs)
console.log(JSON.stringify({ gold: GOLD, raw, pre, deltaHit: +(pre.hit5 - raw.hit5).toFixed(3), deltaMrr: +(pre.mrr - raw.mrr).toFixed(3) }, null, 2))
db.close()

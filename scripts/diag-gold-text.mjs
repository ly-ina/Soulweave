#!/usr/bin/env node
/** 只读：打印 gold-blind-30 漏题的 query 与 gold 摘要原文，人工看语义距离。 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { searchSummaries } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'
const db = new DatabaseSync('C:/Users/Lenovo/.dsh/soulweave/soul-memory.db', { readOnly: true })
const tok = createTokenizer()
const gold = readFileSync('bench/gold-blind-30.jsonl', 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
const get = db.prepare('SELECT text FROM summary WHERE id=?')
for (const g of gold) {
  const rows = searchSummaries(db, g.query, { limit: 5, expand: 1, tokenizer: tok })
  if (rows.some((r) => r.summary.id === g.gold[0])) continue
  console.log(`\n[${g.id}/${g.type}] ${g.query}\n  -> ${String(get.get(g.gold[0])?.text || '').slice(0, 260).replace(/\n/g, ' ')}`)
}
db.close()

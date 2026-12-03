#!/usr/bin/env node
/** 只读诊断：gold-blind-30 漏掉的题，是「词不进原文」还是「有词但没排上来」。 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { searchSummaries, searchSummaryVectors } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'
const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const gold = readFileSync('bench/gold-blind-30.jsonl', 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l))
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const qvecs = await emb.embed(gold.map((g) => g.query))
const db = new DatabaseSync(DB, { readOnly: true })
const tok = createTokenizer()
const fragStmt = db.prepare('SELECT f.text FROM frag f JOIN frag_summary fs ON fs.frag_id=f.id WHERE fs.summary_id=?')
const sumStmt = db.prepare('SELECT text FROM summary WHERE id=?')

const stat = { n: 0, hit: 0, miss: 0, rankOk: 0, noSeedAnywhere: 0, seedInFragOnly: 0, seedInSummary: 0, graphCandidate: 0, vecTop5: 0, vecTop50: 0, vecTop200: 0, vecNoRank: 0, rows: [] }
for (let gi = 0; gi < gold.length; gi++) {
  const g = gold[gi]
  stat.n++
  const seeds = [...new Set(tok.tokenize(g.query).filter((t) => t.length >= 2))]
  const rows = searchSummaries(db, g.query, { limit: 50, expand: 1, tokenizer: tok })
  const ids = rows.map((r) => r.summary.id)
  const rank = ids.indexOf(g.gold[0])
  const vrows = searchSummaryVectors(db, qvecs[gi], { limit: 300, model: 'Xenova/bge-small-zh-v1.5' })
  const vids = vrows.map((r) => r.id)
  const vrank = vids.indexOf(g.gold[0])
  if (vrank >= 0 && vrank < 5) stat.vecTop5++
  else if (vrank >= 0 && vrank < 50) stat.vecTop50++
  else if (vrank >= 0) stat.vecTop200++
  else stat.vecNoRank++
  if (rank >= 0 && rank < 5) { stat.hit++; continue }
  stat.miss++
  if (rank >= 0) stat.rankOk++
  const sumText = String(sumStmt.get(g.gold[0])?.text || '')
  const fragText = fragStmt.all(g.gold[0]).map((r) => r.text).join('\n')
  const sumToks = new Set(tok.tokenize(sumText))
  const fragToks = new Set(tok.tokenize(fragText))
  const inSum = seeds.some((s) => sumToks.has(s))
  const inFrag = seeds.some((s) => fragToks.has(s))
  if (inSum) stat.seedInSummary++
  if (inFrag) stat.seedInFragOnly++
  if (!inSum && !inFrag) stat.noSeedAnywhere++
  // gold 摘要的关键词里，是否有 query 种子（直接边匹配即可召回，不需要扩词）
  const kw = new Set(db.prepare('SELECT k.term FROM kw_link l JOIN kw k ON k.id=l.kw_id WHERE l.summary_id=?').all(g.gold[0]).map((r) => r.term))
  const graph = seeds.some((s) => kw.has(s))
  if (graph) stat.graphCandidate++
  stat.rows.push({ id: g.id, type: g.type, rank, vrank, seeds: seeds.slice(0, 8), inSum, inFrag, graph, q: g.query })
}
console.log(JSON.stringify(stat, null, 2))
db.close()

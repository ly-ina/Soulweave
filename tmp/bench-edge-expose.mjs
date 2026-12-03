import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummariesHybrid } from '../core/tree/retrieve.mjs'

const DB_PATH = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const K = 5
const gold = readFileSync('bench/gold-120.jsonl', 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l))
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const qVecs = await emb.embed(gold.map(g => g.query)); emb.close?.()
const db = new DatabaseSync(DB_PATH, { readOnly: true })
const EDGE = db.prepare('SELECT a,b,kind FROM fact_edge WHERE a=? OR b=?')
const TXT = db.prepare('SELECT id,text FROM summary WHERE id=?')
const kindOf = id => { const r = EDGE.all(id, id); return r.length }

let exposed = 0
const detail = []
for (let i = 0; i < gold.length; i++) {
  const g = gold[i]
  const goldIds = new Set(Array.isArray(g.gold) ? g.gold : [g.gold])
  const rows30 = searchSummariesHybrid(db, g.query, { limit: 30, queryVec: qVecs[i], vectorModel: 'Xenova/bge-small-zh-v1.5' })
  const seeds = rows30.slice(0, 10)
  const edgeSeeds = seeds.filter(r => kindOf(r.summary.id) > 0)
  const baseTop5 = rows30.slice(0, 5).map(r => r.summary.id)
  const m = new Map(rows30.map(r => [r.summary.id, r.score]))
  for (const r of seeds) for (const e of EDGE.all(r.summary.id, r.summary.id)) {
    const nb = e.a === r.summary.id ? e.b : e.a
    const s = r.score * 0.5
    if (s > (m.get(nb) || 0)) m.set(nb, s)
  }
  const edgeTop5 = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id)
  if (edgeSeeds.length) exposed++
  const rBase = baseTop5.filter(id => goldIds.has(id)).length
  const rEdge = edgeTop5.filter(id => goldIds.has(id)).length
  if (rBase !== rEdge) {
    detail.push({ i, q: g.query.slice(0, 50), d: rEdge - rBase, seeds: edgeSeeds.map(r => TXT.get(r.summary.id)?.text?.slice(0, 50)) })
  }
}
console.log('exposed(有边种子的题):', exposed, '/', gold.length, (exposed / gold.length * 100).toFixed(1) + '%')
console.log('变化题数:', detail.length)
for (const d of detail) console.log(JSON.stringify(d))

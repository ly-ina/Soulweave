import '../io-node.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummariesHybrid } from '../core/tree/retrieve.mjs'

const DB_PATH = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const GOLD = 'bench/gold-120.jsonl'
const K = 5
const EMBEDDER = 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'
const MODEL = 'E:/dsh_work/models/'
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'

const gold = readFileSync(GOLD, 'utf8').split(/\r?\n/).filter(l => l.trim()).map(l => JSON.parse(l))
const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL })
const qVecs = await emb.embed(gold.map(g => g.query))
emb.close?.()

const db = new DatabaseSync(DB_PATH, { readOnly: true })
console.log('vec models:', JSON.stringify(db.prepare('SELECT model, count(*) n FROM summary_vec GROUP BY model').all()))
const EDGE = db.prepare('SELECT a,b,kind FROM fact_edge WHERE a=? OR b=?')

function rank(g, i, limit) {
  return searchSummariesHybrid(db, g.query, { limit, queryVec: qVecs[i], vectorModel: MODEL_ID })
}

function expand(rows, decay, kinds) {
  const m = new Map(rows.map(r => [r.summary.id, r.score]))
  for (const r of rows.slice(0, 10)) {
    for (const e of EDGE.all(r.summary.id, r.summary.id)) {
      if (!kinds.includes(e.kind)) continue
      const nb = e.a === r.summary.id ? e.b : e.a
      const s = r.score * decay
      if (s > (m.get(nb) || 0)) m.set(nb, s)
    }
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, K).map(([id]) => id)
}

function metrics(ranked, goldIds) {
  const gs = new Set(goldIds)
  const top = ranked.slice(0, K)
  const hits = top.filter(id => gs.has(id)).length
  const first = ranked.findIndex(id => gs.has(id))
  return { recall: hits / Math.min(gs.size, K), hit1: ranked[0] && gs.has(ranked[0]) ? 1 : 0, rr: first >= 0 ? 1 / (first + 1) : 0 }
}

const configs = [
  { name: 'base', kind: 'base' },
  { name: 'edge-all-0.5', decay: 0.5, kinds: ['co_topic', 'same_fact'] },
  { name: 'edge-all-0.3', decay: 0.3, kinds: ['co_topic', 'same_fact'] },
  { name: 'edge-all-0.8', decay: 0.8, kinds: ['co_topic', 'same_fact'] },
  { name: 'edge-same-0.5', decay: 0.5, kinds: ['same_fact'] },
  { name: 'edge-topic-0.5', decay: 0.5, kinds: ['co_topic'] },
]

const res = {}
for (const c of configs) res[c.name] = []
for (let i = 0; i < gold.length; i++) {
  const g = gold[i]
  const goldIds = Array.isArray(g.gold) ? g.gold : [g.gold]
  const rows5 = rank(g, i, K)
  const rows30 = rank(g, i, 30)
  const baseIds = rows5.map(r => r.summary.id)
  res.base.push(metrics(baseIds, goldIds))
  for (const c of configs) {
    if (c.kind === 'base') continue
    res[c.name].push(metrics(expand(rows30, c.decay, c.kinds), goldIds))
  }
}

const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0
const lines = ['| 配置 | R@5 | Hit@1 | MRR |', '|---|---|---|---|']
for (const c of configs) {
  lines.push(`| ${c.name} | ${(mean(res[c.name].map(x => x.recall)) * 100).toFixed(1)}% | ${(mean(res[c.name].map(x => x.hit1)) * 100).toFixed(1)}% | ${mean(res[c.name].map(x => x.rr)).toFixed(3)} |`)
}
console.log(lines.join('\n'))

// 逐题胜负 vs base
const base = res.base
for (const c of configs) {
  if (c.kind === 'base') continue
  let w = 0, l = 0, t = 0
  for (let i = 0; i < base.length; i++) {
    const d = res[c.name][i].recall - base[i].recall
    if (d > 1e-9) w++; else if (d < -1e-9) l++; else t++
  }
  console.log(`${c.name}: W${w} L${l} T${t}`)
}
writeFileSync('tmp/bench-edge-result.json', JSON.stringify({ configs, res }, null, 1))

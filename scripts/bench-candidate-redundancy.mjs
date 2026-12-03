import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db', { readOnly: true })
const rows = db
  .prepare(
    `SELECT e.turn, e.rank, e.score, e.summary_id, s.text, s.scene_id, s.zone
       FROM recall_event e LEFT JOIN summary s ON s.id = e.summary_id
      WHERE e.summary_id IS NOT NULL
      ORDER BY e.turn, e.rank`,
  )
  .all()

const byTurn = new Map()
for (const row of rows) {
  if (!byTurn.has(row.turn)) byTurn.set(row.turn, [])
  byTurn.get(row.turn).push(row)
}

function bigrams(text) {
  const clean = String(text ?? '').toLowerCase().replace(/[^\p{Script=Han}a-z0-9]+/gu, '')
  const out = new Set()
  for (let i = 0; i < clean.length - 1; i += 1) out.add(clean.slice(i, i + 2))
  return out
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const item of a) if (b.has(item)) inter += 1
  return inter / (a.size + b.size - inter)
}

const turns = [...byTurn.entries()].filter(([, list]) => list.length >= 2)
let highPairs = 0
let totalPairs = 0
const samples = []
for (const [turn, list] of turns) {
  const sorted = [...list].sort((a, b) => a.rank - b.rank)
  const base = bigrams(sorted[0].text)
  for (const other of sorted.slice(1)) {
    totalPairs += 1
    const sim = jaccard(base, bigrams(other.text))
    const sameScene = sorted[0].scene_id && sorted[0].scene_id === other.scene_id
    if (sim >= 0.4 || sameScene) {
      highPairs += 1
      if (samples.length < 5) {
        samples.push({ turn, sim: Number(sim.toFixed(2)), sameScene: Boolean(sameScene), a: String(sorted[0].text).slice(0, 28), b: String(other.text).slice(0, 28) })
      }
    }
  }
}

console.log(`多候选轮次 ${turns.length}；top1 与其余候选配对 ${totalPairs} 对`)
console.log(`高重复配对（bigram Jaccard≥0.4 或同一 scene）${highPairs} 对，占 ${totalPairs ? ((highPairs / totalPairs) * 100).toFixed(1) : 0}%`)
for (const sample of samples) console.log(` turn ${sample.turn} sim=${sample.sim} scene=${sample.sameScene}\n   ${sample.a}\n   ${sample.b}`)
db.close()

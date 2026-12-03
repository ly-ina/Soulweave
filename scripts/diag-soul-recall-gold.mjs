#!/usr/bin/env node
/**
 * 只读：soul_recall 端到端命中基线（不含需要外部 embedding 的向量词网块）。
 * 口径：createRecall 全源文本 + approved 命题矩阵；输出里出现 gold 摘要 id、
 * sid:t<turn>、或它的任一片段短定位（sid8#seq）算命中。
 */
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createRecall } from '../core/recall.mjs'
import { searchMatrixRecall } from '../core/tree/recall-bridge.mjs'

const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const GOLD = new URL('../bench/gold-blind-30.jsonl', import.meta.url)
const items = readFileSync(GOLD, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
const db = new DatabaseSync(DB, { readOnly: true })
const goldOf = (id) => {
  const s = db.prepare('SELECT id, sid, turn FROM summary WHERE id = ?').get(id)
  if (!s) return null
  const frags = db.prepare('SELECT f.id, f.sid, f.seq FROM frag_summary fs JOIN frag f ON f.id = fs.frag_id WHERE fs.summary_id = ?').all(id)
  return { ...s, frags }
}
const recall = createRecall({
  soulPath: 'E:/dsh_work/lanxi/soul.md',
  notesDir: 'E:/dsh_work/lanxi/notes',
  stateDir: 'C:/Users/Lenovo/.dsh/soul',
  memoryDbPath: DB,
  soulIndexDir: 'E:/dsh_work/lanxi/tools/soul-index',
  routerPath: 'E:/dsh_work/lanxi/rules/router.md',
  rulesDir: 'E:/dsh_work/lanxi/rules',
})
const buckets = {}
const rows = []
const times = []
for (const it of items) {
  const g = goldOf(it.gold[0])
  const t0 = Date.now()
  const res = await recall({ query: it.query, limit: 3 })
  const m = await searchMatrixRecall(DB, it.query, 3, {})
  const ms = Date.now() - t0
  times.push(ms)
  const lines = String(res?.text ?? '').split('\n')
  for (const e of m?.entries ?? []) lines.push(`- ${e.loc} · ${e.snippet}`)
  let rank = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const hit = g && (line.includes(g.id) || line.includes(`${g.sid}:t${g.turn}`) || g.frags.some((f) => line.includes(`${String(f.sid).slice(0, 8)}#${f.seq}`) || line.includes(f.id)))
    if (hit) { rank = i + 1; break }
  }
  const b = (buckets[it.type] ??= { n: 0, hit1: 0, hit3: 0, any: 0 })
  b.n += 1
  if (rank === 1) b.hit1 += 1
  if (rank > 0 && rank <= 3) b.hit3 += 1
  if (rank > 0) b.any += 1
  rows.push({ id: it.id, type: it.type, rank, ms, gold: g ? `${g.sid}:t${g.turn}` : 'MISSING' })
}
const pct = (n) => `${Math.round((n / items.length) * 100)}%`
const p = (q) => { const a = [...times].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * q))] }
console.log(JSON.stringify({
  overall: { n: items.length, hit1: rows.filter((r) => r.rank === 1).length, hit3: rows.filter((r) => r.rank > 0 && r.rank <= 3).length, any: rows.filter((r) => r.rank > 0).length, empty: rows.filter((r) => r.rank === 0).length },
  byType: buckets,
  latencyMs: { p50: p(0.5), p95: p(0.95), max: Math.max(...times) },
}, null, 2))
console.log(rows.map((r) => `${r.id} ${r.type.padEnd(9)} rank=${r.rank} ${r.ms}ms ${r.gold}`).join('\n'))

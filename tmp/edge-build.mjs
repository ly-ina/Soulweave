import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { splitAnchor } from '../core/tree/fact-key.mjs'

const DB = 'C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db'
const db = new DatabaseSync(DB)
const tiers = JSON.parse(fs.readFileSync(new URL('./kw-pairs3.json', import.meta.url), 'utf8'))
const sm = new Map(db.prepare('SELECT id, text, primary_frag_id FROM summary').all().map(r => [r.id, r]))

const BAD_SRC = /^(Agent [0-9a-f-]+ sent a message|\[花园通道\]|Background subagent|\[model changed:|\[curator\])/
function norm(t) {
  const { anchor, body } = splitAnchor(String(t || '').trim())
  return body.replace(/^\s*※记\s*/, '').replace(/\s+/g, '')
}
function classify(ta, tb) {
  const a = norm(ta), b = norm(tb)
  if (!a || !b) return 'co_topic'
  if (a === b) return 'same_fact'
  if (a.length >= 8 && b.length >= 8 && (a.startsWith(b) || b.startsWith(a))) return 'same_fact'
  return 'co_topic'
}

const seen = new Set()
const cand = []
for (const p of [...tiers.hard3, ...tiers.cn3]) {
  if (BAD_SRC.test(p.ta) || BAD_SRC.test(p.tb)) continue
  if (seen.has(p.a + '\u0001' + p.b)) continue
  seen.add(p.a + '\u0001' + p.b)
  cand.push(p)
}
cand.sort((x, y) => y.shared.length - x.shared.length)

// 每节点最多 3 条
const deg = new Map()
const final = []
for (const p of cand) {
  const da = deg.get(p.a) || 0, db_ = deg.get(p.b) || 0
  if (da >= 3 || db_ >= 3) continue
  const A = sm.get(p.a), B = sm.get(p.b)
  if (!A || !B) continue
  final.push({ ...p, kind: classify(A.text, B.text), a_frag: A.primary_frag_id, b_frag: B.primary_frag_id })
  deg.set(p.a, da + 1); deg.set(p.b, db_ + 1)
}

const kinds = {}
for (const f of final) kinds[f.kind] = (kinds[f.kind] || 0) + 1
console.log('cand:', cand.length, 'final(after deg cap):', final.length, JSON.stringify(kinds))
console.log('nodes:', deg.size, ' maxDeg:', Math.max(...deg.values()))
console.log('same_fact 示例:', final.filter(f => f.kind === 'same_fact').slice(0, 3).map(f => `${f.shared.join('|')} :: ${String(f.ta).slice(0, 40)}`))
console.log('co_topic 示例:', final.filter(f => f.kind === 'co_topic').slice(0, 3).map(f => `${f.shared.join('|')} :: ${String(f.ta).slice(0, 40)}`))

const ins = db.prepare(`INSERT OR IGNORE INTO fact_edge (a,b,kind,why,cos,gram,a_frag,b_frag,created_at)
  VALUES (?,?,?,?,?,?,?,?,?)`)
const now = Date.now()
let added = 0
db.exec('BEGIN')
for (const f of final) {
  const r = ins.run(f.a, f.b, f.kind, '共享词:' + f.shared.join('|'), null, null, f.a_frag, f.b_frag, now)
  added += r.changes
}
db.exec('COMMIT')
console.log('inserted:', added)
console.log('fact_edge total:', db.prepare('SELECT count(*) n FROM fact_edge').get().n)
console.log('kinds now:', JSON.stringify(db.prepare('SELECT kind, count(*) n FROM fact_edge GROUP BY kind').all()))
console.log('distinct nodes:', db.prepare('SELECT count(*) n FROM (SELECT a x FROM fact_edge UNION SELECT b FROM fact_edge)').get().n)

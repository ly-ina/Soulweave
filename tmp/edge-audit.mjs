import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db', { readOnly: true })
const rows = db.prepare(`SELECT * FROM fact_edge WHERE kind='co_topic' ORDER BY rowid DESC LIMIT 200`).all()
const pick = []
for (let i = 0; i < 10; i++) pick.push(rows[Math.floor(i * rows.length / 10)])
for (const r of pick) {
  const A = db.prepare('SELECT text FROM summary WHERE id=?').get(r.a)
  const B = db.prepare('SELECT text FROM summary WHERE id=?').get(r.b)
  console.log('\n---', r.why)
  console.log('A:', String(A?.text).slice(0, 150))
  console.log('B:', String(B?.text).slice(0, 150))
}

import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db', { readOnly: true })
for (const t of ['kw', 'kw_link', 'summary']) {
  console.log('==', t)
  console.log(db.prepare(`PRAGMA table_info(${t})`).all().map(c => `${c.name}:${c.type}`).join(' '))
  console.log('rows:', db.prepare(`SELECT count(*) n FROM ${t}`).get().n)
}
console.log('kw_link sample:', JSON.stringify(db.prepare('SELECT * FROM kw_link LIMIT 3').all()))
console.log('kw sample:', JSON.stringify(db.prepare('SELECT * FROM kw LIMIT 5').all()))
console.log('kw df dist:', JSON.stringify(db.prepare('SELECT CASE WHEN df=2 THEN 2 WHEN df<=5 THEN 5 WHEN df<=30 THEN 30 WHEN df<=100 THEN 100 ELSE 999 END b, count(*) n FROM kw GROUP BY b').all()))

import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db')
const PAT = /^(background job|\[花园通道\]|\[curator\]|\[model changed:|Background subagent|Agent [0-9a-f-]+ sent a message|L1 整页缩略|L2 裁图)/
const rows = db.prepare(`SELECT e.rowid rid, e.a, e.b, sa.text ta, sb.text tb FROM fact_edge e
  JOIN summary sa ON sa.id=e.a JOIN summary sb ON sb.id=e.b`).all()
const bad = rows.filter(r => PAT.test(String(r.ta)) || PAT.test(String(r.tb)))
console.log('total:', rows.length, 'bad:', bad.length)
for (const r of bad.slice(0, 10)) console.log(' -', String(r.ta).slice(0, 60), '||', String(r.tb).slice(0, 60))
const del = db.prepare('DELETE FROM fact_edge WHERE rowid=?')
db.exec('BEGIN')
for (const r of bad) del.run(r.rid)
db.exec('COMMIT')
console.log('after:', db.prepare('SELECT count(*) n FROM fact_edge').get().n,
  JSON.stringify(db.prepare('SELECT kind, count(*) n FROM fact_edge GROUP BY kind').all()))

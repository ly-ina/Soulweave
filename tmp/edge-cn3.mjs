import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
const tiers = JSON.parse(fs.readFileSync(new URL('./kw-pairs3.json', import.meta.url), 'utf8'))
console.log('=== cn3(shared>=4, 无硬词) 随机 18 ===')
const c = tiers.cn3
for (let i = 0; i < Math.min(18, c.length); i++) {
  const s = c[Math.floor(i * c.length / 18)]
  console.log(`\n[${s.shared.length}] ${s.sameSid ? '同会话' : '跨会话'}  ${s.shared.join(' | ')}`)
  console.log('   A:', String(s.ta).slice(0, 74))
  console.log('   B:', String(s.tb).slice(0, 74))
}
const db = new DatabaseSync('C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db', { readOnly: true })
console.log('\n=== fact_edge 现有 ===')
console.log('rows:', db.prepare('SELECT count(*) n FROM fact_edge').get().n)
for (const r of db.prepare('SELECT * FROM fact_edge LIMIT 5').all()) console.log(JSON.stringify(r).slice(0, 300))
console.log('kinds:', JSON.stringify(db.prepare('SELECT kind, count(*) n FROM fact_edge GROUP BY kind').all()))
// 确认 summary id 形如
console.log('summary id sample:', db.prepare('SELECT id FROM summary LIMIT 3').all().map(r => r.id))

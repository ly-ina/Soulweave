import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
const db = new DatabaseSync('C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db', { readOnly: true })

const kw = new Map(db.prepare('SELECT id, term, df FROM kw').all().map(r => [r.id, r]))
const sm = new Map(db.prepare('SELECT id, sid, turn, zone, text, t FROM summary').all().map(r => [r.id, r]))

// 词形过滤：像「具体名词/标识符」，不像碎片
const STOP = new Set(['这个','那个','什么','以及','但是','所以','因为','如果','就是','可以','已经','还是','不是','没有','一个','我们','你们','他们','自己','现在','然后','时候','地方','东西','事情','问题','需要','应该','可能','进行','出现','发现','觉得','知道','看到','听到','起来','出来','下来','上来','过去','回来'])
function goodTerm(term, df) {
  if (df < 2 || df > 30) return false
  if (!term || term.length < 2 || term.length > 24) return false
  if (STOP.has(term)) return false
  if (/^\d+$/.test(term)) return false
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(term)) return false
  if (/^[，。；：、！？（）【】「」《》\s]+$/.test(term)) return false
  return true
}

// term -> [summary_id]
const inv = new Map()
for (const r of db.prepare('SELECT summary_id, kw_id FROM kw_link').all()) {
  const k = kw.get(r.kw_id)
  if (!k || !goodTerm(k.term, k.df)) continue
  if (!inv.has(k.term)) inv.set(k.term, [])
  inv.get(k.term).push(r.summary_id)
}

const pairs = new Map() // a|b -> {shared:[], a,b}
function addPair(a, b, term) {
  if (a === b) return
  const [x, y] = a < b ? [a, b] : [b, a]
  const key = x + '\u0001' + y
  let p = pairs.get(key)
  if (!p) { p = { a: x, b: y, shared: [] }; pairs.set(key, p) }
  p.shared.push(term)
}
for (const [term, list] of inv) {
  if (list.length < 2 || list.length > 30) continue
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) addPair(list[i], list[j], term)
}
console.log('terms used:', inv.size, 'raw pairs:', pairs.size)

const strong = []
for (const p of pairs.values()) {
  if (p.shared.length < 2) continue
  const A = sm.get(p.a), B = sm.get(p.b)
  if (!A || !B) continue
  if (A.text === B.text) continue               // 纯副本不算
  const sameSid = A.sid === B.sid
  const dt = Math.abs((A.t || 0) - (B.t || 0))
  strong.push({ a: p.a, b: p.b, shared: p.shared.sort(), sameSid, dtH: +(dt / 3600).toFixed(1), ta: A.text, tb: B.text })
}
strong.sort((x, y) => y.shared.length - x.shared.length || x.dtH - y.dtH)
console.log('strong(>=2 共享词):', strong.length, ' sameSid:', strong.filter(s => s.sameSid).length)
fs.writeFileSync(new URL('./kw-pairs.json', import.meta.url), JSON.stringify(strong, null, 1))

console.log('\n--- top 25 ---')
for (const s of strong.slice(0, 25)) {
  console.log(`\n[${s.shared.length}] sameSid=${s.sameSid} dt=${s.dtH}h  ${s.shared.join(' | ')}`)
  console.log('   A:', String(s.ta).slice(0, 85))
  console.log('   B:', String(s.tb).slice(0, 85))
}

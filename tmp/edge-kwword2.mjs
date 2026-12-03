import { DatabaseSync } from 'node:sqlite'
import { detectFactKey } from '../core/tree/fact-key.mjs'
import fs from 'node:fs'
const db = new DatabaseSync('C:\\Users\\Lenovo\\.dsh\\soulweave\\soul-memory.db', { readOnly: true })

const kw = new Map(db.prepare('SELECT id, term, df FROM kw').all().map(r => [r.id, r]))
const sm = new Map(db.prepare('SELECT id, sid, turn, zone, text, t, primary_frag_id FROM summary').all().map(r => [r.id, r]))

const STOP = new Set(['这个','那个','什么','以及','但是','所以','因为','如果','就是','可以','已经','还是','不是','没有','一个','我们','你们','他们','自己','现在','然后','时候','地方','东西','事情','问题','需要','应该','可能','进行','出现','发现','觉得','知道','看到','听到','起来','出来','下来','上来','过去','回来','之后','之前','一下','一样','这么','那么','怎么','为了','只是','不过','而且','虽然','或者','还有','一些','这些','那些','这样','那样'])
const EN_STOP = new Set(['model','changed:','above','turns','were','point','continues','generated','assistant','user','summary','report','true','false','null','text','test','file','path'])
function cnTerm(term, df) {
  if (df < 2 || df > 30) return false
  if (!term || term.length < 2 || term.length > 24) return false
  if (STOP.has(term) || EN_STOP.has(term)) return false
  if (/^\d+$/.test(term)) return false
  return /[\u4e00-\u9fa5]{2,}/.test(term)   // 必须含连续两个中文
}

const inv = new Map()
for (const r of db.prepare('SELECT summary_id, kw_id FROM kw_link').all()) {
  const k = kw.get(r.kw_id)
  if (!k || !cnTerm(k.term, k.df)) continue
  if (!inv.has(k.term)) inv.set(k.term, [])
  inv.get(k.term).push(r.summary_id)
}

const pairs = new Map()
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
console.log('cn terms:', inv.size, 'raw pairs:', pairs.size)

const out = []
let inj = 0, dup = 0
for (const p of pairs.values()) {
  if (p.shared.length < 2) continue
  const A = sm.get(p.a), B = sm.get(p.b)
  if (!A || !B) continue
  if (!detectFactKey(A.text) || !detectFactKey(B.text)) { inj++; continue }
  if (A.text === B.text) { dup++; continue }
  const sameSid = A.sid === B.sid
  const dt = Math.abs((A.t || 0) - (B.t || 0))
  out.push({ a: p.a, b: p.b, shared: p.shared.sort(), sameSid, dtH: +(dt / 3600).toFixed(1), ta: A.text, tb: B.text })
}
out.sort((x, y) => y.shared.length - x.shared.length)
const dist = {}
for (const o of out) dist[o.shared.length] = (dist[o.shared.length] || 0) + 1
console.log('kept:', out.length, 'inject excluded:', inj, 'dup excluded:', dup)
console.log('shared-len dist:', JSON.stringify(dist))
console.log('sameSid:', out.filter(o => o.sameSid).length, 'crossSid:', out.filter(o => !o.sameSid).length)
fs.writeFileSync(new URL('./kw-pairs2.json', import.meta.url), JSON.stringify(out, null, 1))

console.log('\n--- 随机抽 20 条（shared>=3）---')
const pool = out.filter(o => o.shared.length >= 3)
for (let i = 0; i < Math.min(20, pool.length); i++) {
  const s = pool[Math.floor(i * pool.length / 20)]
  console.log(`\n[${s.shared.length}] sameSid=${s.sameSid} dt=${s.dtH}h  ${s.shared.join(' | ')}`)
  console.log('   A:', String(s.ta).slice(0, 80))
  console.log('   B:', String(s.tb).slice(0, 80))
}

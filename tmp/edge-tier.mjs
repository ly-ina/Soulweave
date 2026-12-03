import fs from 'node:fs'
const raw = JSON.parse(fs.readFileSync(new URL('./kw-pairs2.json', import.meta.url), 'utf8'))

const HARD = /[A-Za-z0-9_.\/\\-]{3,}/
function isHard(t) { return HARD.test(t) || /^[\u4e00-\u9fa5]{4,}$/.test(t) }
const BAD_SRC = /^(Agent [0-9a-f-]+ sent a message|\[花园通道\]|Background subagent|\[model changed:|\[curator\])/

const tiers = { hard3: [], cn3: [], weak: [] }
for (const p of raw) {
  if (BAD_SRC.test(p.ta) || BAD_SRC.test(p.tb)) continue
  const hard = p.shared.filter(isHard).length
  if (p.shared.length >= 3 && hard >= 1) tiers.hard3.push({ ...p, hard })
  else if (p.shared.length >= 4) tiers.cn3.push({ ...p, hard })
  else if (p.shared.length === 3) tiers.weak.push({ ...p, hard })
}
for (const [k, v] of Object.entries(tiers)) console.log(k, v.length)
console.log('hard3 sameSid:', tiers.hard3.filter(x => x.sameSid).length, ' crossSid:', tiers.hard3.filter(x => !x.sameSid).length)

fs.writeFileSync(new URL('./kw-pairs3.json', import.meta.url), JSON.stringify(tiers, null, 1))
console.log('\n=== hard3 随机 24 条 ===')
const h = tiers.hard3
for (let i = 0; i < Math.min(24, h.length); i++) {
  const s = h[Math.floor(i * h.length / 24)]
  console.log(`\n[${s.shared.length}/hard${s.hard}] ${s.sameSid ? '同会话' : '跨会话'}  ${s.shared.join(' | ')}`)
  console.log('   A:', String(s.ta).slice(0, 76))
  console.log('   B:', String(s.tb).slice(0, 76))
}

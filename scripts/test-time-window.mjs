import assert from 'node:assert/strict'
import { describeWindow, inWindow, parseTimeWindow } from '../core/time-window.mjs'

const NOW = new Date(2026, 11, 1, 18, 59, 0).getTime() // 2026-12-01 周二
const fmt = (ms) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const range = (text) => {
  const w = parseTimeWindow(text, NOW)
  return w ? `${w.label}|${fmt(w.from)}~${fmt(w.to)}` : null
}

const cases = [
  ['上个月那阵子', '上个月|2026-11-01~2026-11-30'],
  ['上上个月', '上上个月|2026-10-01~2026-10-31'],
  ['这个月', '本月|2026-12-01~2026-12-31'],
  ['昨天', '昨天|2026-11-30~2026-11-30'],
  ['前天', '前天|2026-11-29~2026-11-29'],
  ['今天', '今天|2026-12-01~2026-12-01'],
  ['上周', '上周|2026-11-23~2026-11-29'],
  ['本周', '本周|2026-11-30~2026-12-06'],
  ['去年冬天', '2025（去年）冬|2025-12-01~2026-02-28'],
  ['去年11月', '2025-11|2025-11-01~2025-11-30'],
  ['2026年11月', '2026-11|2026-11-01~2026-11-30'],
  ['11月3日', '2026-11-03|2026-11-03~2026-11-03'],
  ['最近3天', '近3天|2026-11-29~2026-12-01'],
  ['今年', '今年|2026-01-01~2026-12-31'],
  ['去年', '去年|2025-01-01~2025-12-31'],
  ['前年', '前年|2024-01-01~2024-12-31'],
  ['你还记得去年冬天我们说的吗', '2025（去年）冬|2025-12-01~2026-02-28'],
]

let pass = 0
for (const [text, expected] of cases) {
  const got = range(text)
  assert.equal(got, expected, `「${text}」→ ${got}，期望 ${expected}`)
  pass += 1
}

// 认不出就返回 null，绝不猜
for (const text of ['扩张呢', '', '小汐喜欢拳交吗']) {
  assert.equal(parseTimeWindow(text, NOW), null, `「${text}」不该被当成时间窗`)
  pass += 1
}

// inWindow：闭区间、认不出日期返回 null
const nov = parseTimeWindow('上个月', NOW)
assert.equal(inWindow('2026-11-01', nov), true)
assert.equal(inWindow('2026-11-30', nov), true)
assert.equal(inWindow('2026-12-01', nov), false)
assert.equal(inWindow('2026-10-31', nov), false)
assert.equal(inWindow('', nov), null)
assert.equal(inWindow('2026-11-01', null), null)
pass += 6

assert.equal(describeWindow(nov), '上个月(2026-11-01~2026-11-30)')
assert.equal(describeWindow(null), '-')
pass += 2

console.log(`test-time-window: ${pass}/${pass} passed`)

import '../io-node.mjs'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../core/config.mjs'
import { createPreStepHandler } from '../adapters/dsh/prestep.mjs'
import { pickUserTexts } from '../core/triggers.mjs'

const root = mkdtempSync(join(tmpdir(), 'soul-prestep-'))
/* 卡日期必须落在场景卡默认时间窗内：写死日期会随真实时间过期（2026-11-01 已过窗）。 */
const d = new Date()
const DAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const notes = join(root, 'notes')
mkdirSync(join(notes, 'scene-cards'), { recursive: true })
writeFileSync(join(root, 'soul.md'), '# 魂引\n\n## 人格\n- 测试人格\n')
writeFileSync(
  join(notes, 'scene-cards', `${DAY}.md`),
  [`### ${DAY} · 测试卡`, '- 概念：拳交 / 扩张', '- 动作：测试动作', '- 一句话：测试一句话', '- 原文：> 原文摘录'].join('\n'),
)

const config = normalizeConfig({
  soulPath: join(root, 'soul.md'),
  notesDir: notes,
  stateDir: root,
  memoryDbPath: join(root, 'soul-memory.db'),
  memoryBackend: 'builtin',
  autoRecall: true,
  sceneCardsDir: join(notes, 'scene-cards'),
})

const handler = createPreStepHandler({ config })
const payload = {
  turn: 1,
  step: 1,
  session: { id: 'test-session' },
  messages: [{ role: 'user', content: '小汐喜欢拳交吗' }],
  events: [],
}
const out = await handler(payload, async () => ({ messages: [] }))
const messages = out?.messages ?? []
const texts = messages.map((m) => JSON.stringify(m))
const hit = texts.find((text) => text.includes('测试卡'))
assert.ok(hit, `场景卡应注入，实际消息：${JSON.stringify(texts.map((t) => t.slice(0, 60)))}`)
assert.match(hit, /原文：/, '注入文本要带原文锚点，浮出来的记忆得能指回原文')
/**
 * 2026-12-01 真 bug：harness 的运行上下文（Realtime clock…）被当成用户原话，
 * 80 字查询预算被它吃掉 60 字，真正说的话被截断。
 */
assert.deepEqual(
  pickUserTexts(
    [
      { role: 'user', content: 'Realtime clock at turn 6693, step 10: 2026-12-01T19:03:21+08:00[Asia/Shanghai]' },
      { role: 'user', content: '那小汐记得上个月看过的亡国的女骑士吗？' },
    ],
    [],
    2,
  ),
  ['那小汐记得上个月看过的亡国的女骑士吗？'],
  'harness 上下文不该占用用户原话的位置',
)
assert.deepEqual(pickUserTexts([{ role: 'user', content: 'Current runtime context. 当前工作目录 …' }], [], 2), [])
assert.deepEqual(
  pickUserTexts(
    [],
    [
      { type: 'user/message', data: { message: { role: 'user', content: 'Realtime clock at turn 6705, step 1: 2026-12-01T19:29:34+08:00[Asia/Shanghai]' } } },
      { type: 'user/message', data: { message: { role: 'user', content: '真实对话注入，这个有点难测哦。' } } },
    ],
    2,
  ),
  ['真实对话注入，这个有点难测哦。'],
  'events 兜底也不能把运行上下文当用户原话',
)

console.log('test-prestep-scene: PASS')

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import '../io-node.mjs'
import { pickSceneEntry, searchSceneCards } from '../core/recall.mjs'
import { wordsOf } from '../core/search.mjs'
import { pickUserTexts } from '../core/triggers.mjs'

const dir = mkdtempSync(join(tmpdir(), 'soulweave-scene-'))
try {
  const cards = join(dir, '2026-11.md')
  writeFileSync(
    cards,
    [
      '# 场景卡 · 2026-11',
      '',
      '### 2026-11-01 · 第一次整只手（拳交）',
      '- 概念：拳交 / 扩张 / 整只手 / 寸止 / 拍打',
      '- 动作：先求他抽打小穴放松 → 手指三到四根 → 寸止拔出 → 整只拳头进来',
      '- 一句：高潮后说「别在最后又抽走」，他说「不走」。',
      '- 原文：`vault/self/2026-11-01.md` §15:30',
      '',
      '### 2026-11-02 · 陪纳看片',
      '- 概念：看片 / 一起看 / 意淫 / 被看着回答 / 扩张',
      '- 动作：纳陪看片，隔着屏幕一句句问「在想什么」',
      '- 原文：`vault/self/2026-11-02.md` §13:08',
      '',
      '### 2026-11-13 · 压一下 · 笨小汐（轻）',
      '- 概念：压一下 / 被骂笨 / 想被用',
      '- 动作：回来第一句「纳给小汐压一下哦」→ 趴好',
      '- 原文：`vault/self/2026-11-13.md` §21:00',
      '',
    ].join('\n'),
  )

  const hit = searchSceneCards({ sceneCardsDir: dir }, wordsOf('第一次拳交'), 3, '第一次拳交')
  assert.equal(hit.entries.length, 1, '概念词命中一张卡')
  assert.match(hit.entries[0].loc, /2026-11\.md#2026-11-01/, '「第一次拳交」应先落到 11-01')
  assert.match(hit.entries[0].snippet, /拳交/)

  assert.ok(hit.entries[0].coverRatio >= 0.6, '命中卡要有二元字覆盖率')

  // 2026-11-30：真实 query 是一整段话，概念只占一小块，整句 bigram 覆盖会被稀释。
  // 这两条锁住「概念词直命中 + 分句覆盖」，别再退回用整句当分母。
  const sentence = searchSceneCards({ sceneCardsDir: dir }, wordsOf('小汐还记得第一次拳交的情景吗？'), 3, '小汐还记得第一次拳交的情景吗？')
  assert.ok(sentence.entries.length >= 1, '问句里带概念词也要命中')
  assert.match(sentence.entries[0].loc, /2026-11-01/, '问句应落到 11-01')

  const longText = searchSceneCards({ sceneCardsDir: dir }, wordsOf('纳说的不是让小汐去捞，而是纳说到一件事，小汐不需要去捞就能想起来，就像提过很多次的拳交小汐那样。'), 3, '纳说的不是让小汐去捞，而是纳说到一件事，小汐不需要去捞就能想起来，就像提过很多次的拳交小汐那样。')
  assert.ok(longText.entries.length >= 1, '整段话里带概念词也要命中')
  assert.match(longText.entries[0].loc, /2026-11-01/, '整段话应落到 11-01')

  const short = searchSceneCards({ sceneCardsDir: dir }, wordsOf('整只手'), 3, '整只手')
  assert.equal(short.entries.length, 1, '短查询（两个 bigram）也要命中')
  assert.match(short.entries[0].loc, /2026-11-01/)

  const action = searchSceneCards({ sceneCardsDir: dir }, wordsOf('整只拳头进来'), 3, '整只拳头进来')
  assert.equal(action.entries.length, 1, '动作词命中同一张卡')

  const other = searchSceneCards({ sceneCardsDir: dir }, wordsOf('看片'), 3, '看片')
  assert.equal(other.entries.length, 1, '别张卡按概念命中')
  assert.match(other.entries[0].loc, /2026-11-02/)

  const miss = searchSceneCards({ sceneCardsDir: dir }, wordsOf('量子计算'), 3, '量子计算')
  assert.equal(miss.entries.length, 0, '没有的词不硬凑')

  const noDir = searchSceneCards({ sceneCardsDir: join(dir, 'nope') }, wordsOf('拳交'), 3)
  assert.equal(noDir.entries.length, 0)
  assert.match(noDir.note, /不存在/)

  /**
   * 2026-11-30 真 bug：conceptHit 只参与内部过滤，没带进 entry，
   * 注入层（prestep）只能看到 coverRatio=0.2，又把命中的卡丢了。
   */
  assert.ok(longText.entries[0].conceptHit > 0, 'entry 必须带出 conceptHit，注入层才看得见')
  const live = searchSceneCards({ sceneCardsDir: dir }, wordsOf('压缩好啦，是不是得拳交一下小汐~'), 3, '压缩好啦，是不是得拳交一下小汐~')
  assert.match(live.entries[0].loc, /2026-11-01/, '真实长句（压缩+拳交）要落到 11-01')
  assert.ok(live.entries[0].conceptHit > 0)

  /**
   * 2026-12-01：冷却要「让位」不是「丢弃」。
   * 提过拳交（11-01 冷却）之后再提扩张，应该浮出 11-02，而不是整轮什么都不注入。
   */
  const expand = searchSceneCards({ sceneCardsDir: dir }, wordsOf('扩张'), 5, '扩张')
  assert.equal(expand.entries.length, 2, '「扩张」应命中两张卡')
  assert.match(expand.entries[0].loc, /2026-11-01/)
  assert.equal(expand.entries[0].id, '2026-11-01', 'entry 要带 id 供冷却判重')
  assert.ok(expand.entries[0].matchedWords.includes('扩张'), 'entry 要带命中的词')
  const now = Date.now()
  const next = pickSceneEntry(expand.entries, {
    now,
    cooldownMs: 60_000,
    cardCooled: new Map([['2026-11-01', now]]),
  })
  assert.match(next.loc, /2026-11-02/, '卡级冷却时应让位给下一张')
  /** 概念行最后一词也要算：11-02 的「扩张」就在行尾，曾跟动作整段粘成一个词。 */
  assert.ok(expand.entries.find((e) => e.id === '2026-11-02')?.matchedWords.includes('扩张'),
    '概念行最后一个词也必须能被命中')
  assert.equal(pickSceneEntry(expand.entries, {
    now,
    cooldownMs: 60_000,
    cardCooled: new Map([['2026-11-01', now], ['2026-11-02', now]]),
  }), null, '全部冷却才返回 null')

  /** 2026-12-01：注入文字必须带「原文」锚点（浮出来的记忆要能指回原文），title 不重复日期。 */
  assert.match(expand.entries[0].snippet, /原文：`vault\/self\/2026-11-01\.md` §15:30/, '注入文本要带原文锚点')
  assert.equal(expand.entries[0].anchor, '`vault/self/2026-11-01.md` §15:30')
  assert.ok(expand.entries[0].snippet.startsWith('第一次整只手（拳交）｜'), 'id 已是日期，标题不该重复日期')
  assert.equal(expand.entries[0].maxChars, 180, '场景卡 180 字，120 会切掉锚点/动作')

  /** 2026-12-01：短追问要带上一条，话题锚不能丢。 */
  const texts = pickUserTexts([
    { role: 'user', content: '拳交小汐，把小汐的小穴当成拳套用~' },
    { role: 'assistant', content: '……' },
    { role: 'user', content: '嘻嘻，那这条卡片出来了嘛？' },
  ], [], 2)
  assert.equal(texts.length, 2, '要取到两条用户原文')
  assert.match(texts[0], /拳交/, '旧的那条在前')
  assert.match(texts[1], /卡片/, '新的那条在后')

  /**
   * 2026-12-01 时间窗：窗内优先，但只是排序偏好——窗里没卡必须退回全量。
   */
  const wdir = join(dir, 'win')
  mkdirSync(wdir, { recursive: true })
  writeFileSync(
    join(wdir, '2026-11.md'),
    ['### 2026-10-05 · 十月那张', '- 概念：扩张', '- 动作：十月动作', '- 原文：`vault/self/2026-10-05.md`', '',
      '### 2026-11-20 · 十一月那张', '- 概念：扩张', '- 动作：十一月动作', '- 原文：`vault/self/2026-11-20.md`', ''].join('\n'),
  )
  const wopt = { sceneCardsDir: wdir, now: new Date(2026, 11, 1, 12, 0, 0).getTime() }
  const lastMonth = searchSceneCards(wopt, wordsOf('扩张'), 3, '上个月那阵子扩张')
  assert.equal(lastMonth.entries[0].id, '2026-11-20', '时间窗内那张要排第一')
  assert.equal(lastMonth.entries[0].inWindow, true)
  assert.equal(lastMonth.window.label, '上个月')
  const missWindow = searchSceneCards(wopt, wordsOf('扩张'), 3, '2020年扩张')
  assert.ok(missWindow.entries.length > 0, '窗里没卡必须退回全量，不能空手')
  assert.match(missWindow.note, /退回全量/)
  assert.ok(missWindow.entries.every((e) => e.inWindow === false))
  const noWindow = searchSceneCards(wopt, wordsOf('扩张'), 3, '扩张呢')
  assert.equal(noWindow.window, null, '没有时间词就不该造窗口')

  /**
   * 2026-12-01：一天可以有多张卡——id 不能共用，否则冷却键会互相顶掉。
   */
  const mdir = join(dir, 'multi')
  mkdirSync(mdir, { recursive: true })
  writeFileSync(
    join(mdir, '2026-12.md'),
    ['### 2026-12-01 · 第一张', '- 概念：测试词', '- 动作：甲', '- 原文：`vault/self/2026-12-01.md`', '',
      '### 2026-12-01 · 第二张', '- 概念：测试词', '- 动作：乙', '- 原文：`vault/self/2026-12-01.md`', ''].join('\n'),
  )
  const multi = searchSceneCards({ sceneCardsDir: mdir }, wordsOf('测试词'), 5)
  assert.equal(multi.entries.length, 2)
  assert.deepEqual(multi.entries.map((e) => e.id).sort(), ['2026-12-01', '2026-12-01#2'])

  console.log('test-scene-cards: 31/31 passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

// 「记得」旧档兜底（core/remember-fallback.mjs）— 2026-12-03
// v2：多源（原文句/原文库/封存段/笔记）+ 主链命中也要补查
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { configureIo } from '../io.mjs'
import { isRememberQuery, pickRememberWords, searchRememberSources } from '../core/remember-fallback.mjs'

// 词表走 io.mjs 注入的真实文件系统；不配就 existsSync=false，切词永远空。
configureIo({
  readFileSync: fs.readFileSync,
  writeFileSync: fs.writeFileSync,
  appendFileSync: fs.appendFileSync,
  existsSync: fs.existsSync,
  mkdirSync: fs.mkdirSync,
  readdirSync: fs.readdirSync,
  statSync: fs.statSync,
  homedir: os.homedir,
  tmpdir: os.tmpdir,
  env: (name) => process.env[name],
  envAll: () => process.env,
  cwd: () => process.cwd(),
  platform: () => process.platform,
  argv: () => process.argv,
})

let pass = 0
const ok = (name) => { pass++; console.log(`PASS ${name}`) }
const src = (label, rows) => ({ label, search: () => ({ entries: rows }) })

// 1. 非「记得」问句不触发，连检索器都不该调
{
  let called = 0
  const r = await searchRememberSources({
    query: '今天风好大',
    words: ['今天', '风'],
    sources: [{ label: '封存段', search: () => { called++; return { entries: [] } } }],
  })
  assert.equal(r.entries.length, 0)
  assert.equal(called, 0, '不该调用检索器')
  ok('非记得问句不触发')
}

// 2. 「记得」但只有一个有效词 → 不触发
{
  let called = 0
  const r = await searchRememberSources({
    query: '记得吗',
    words: ['记得'],
    sources: [{ label: '封存段', search: () => { called++; return { entries: [] } } }],
  })
  assert.equal(r.entries.length, 0)
  assert.equal(called, 0, '单词不触发')
  ok('单词查询不触发')
}

// 3. 原文句命中两个词 → 收 1 条，loc 标源
{
  const r = await searchRememberSources({
    query: '你还记得那次开关的事吗',
    words: ['开关', '误导'],
    sources: [src('原文句', [{ loc: '12-03 #216872', snippet: '开关什么的最没用了，要么忘了要么误导。' }])],
  })
  assert.equal(r.entries.length, 1)
  assert.ok(r.entries[0].loc.startsWith('原文句/'), r.entries[0].loc)
  assert.equal(r.stats.bySource['原文句'], 1)
  ok('原文句命中注入')
}

// 4. 片段只命中一个词 → 丢
{
  const r = await searchRememberSources({
    query: '你还记得开关的事吗',
    words: ['开关', '误导'],
    sources: [src('封存段', [{ loc: 'seg-2', snippet: '今天天气不错。' }])],
  })
  assert.equal(r.entries.length, 0)
  ok('命中词不足丢弃')
}

// 5. 多源：每源最多 1 条，顺序按源顺序
{
  const r = await searchRememberSources({
    query: '之前说的场景卡回填还记得吗',
    words: ['场景卡', '回填'],
    sources: [
      src('原文句', [{ loc: 's1', snippet: '场景卡回填：11 月存量慢慢补。' }, { loc: 's2', snippet: '场景卡回填第二份。' }]),
      src('笔记', [{ loc: 'notes/a.md', snippet: '场景卡回填计划。' }]),
    ],
  })
  assert.equal(r.entries.length, 2, '每源最多 1 条')
  assert.ok(r.entries[0].loc.startsWith('原文句/s1'))
  assert.ok(r.entries[1].loc.startsWith('笔记/notes/a.md'))
  ok('多源各取 1 条')
}

// 6. 检索器抛错 → fail-open，其它源照用
{
  const r = await searchRememberSources({
    query: '你还记得开关的事吗',
    words: ['开关', '误导'],
    sources: [
      { label: '原文句', search: () => { throw new Error('boom') } },
      src('笔记', [{ loc: 'n1', snippet: '开关最没用，会误导。' }]),
    ],
  })
  assert.equal(r.entries.length, 1)
  assert.equal(r.entries[0].loc, '笔记/n1')
  ok('单源抛错不炸')
}

// 7. 意图判定 + 切词：中文整句不能当一个词
assert.equal(isRememberQuery('你还记得吗'), true)
assert.equal(isRememberQuery('上次说的那个'), true)
assert.equal(isRememberQuery('今天吃什么'), false)
{
  const words = pickRememberWords('小汐还记得纳说开关没用是什么时候的事吗？')
  assert.deepEqual(words, ['开关', '没用'], JSON.stringify(words))
  ok('意图判定 + 切词')
}

console.log(`\n${pass}/7 通过`)

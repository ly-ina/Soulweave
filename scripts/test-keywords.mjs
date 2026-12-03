// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { extractRecords } from '../core/record-extract.mjs'
import { normalizeKeyword, splitKeywordList } from '../core/keywords.mjs'
import { routeRecords } from '../memory/route.mjs'
import { listTodos, openDb } from '../memory/builtin.mjs'

// 1. 归一化
assert.equal(normalizeKeyword('  ＤｅｅｐＳｅｅｋ  '), 'deepseek')
assert.equal(normalizeKeyword('記憶庫'), '记忆库')
assert.equal(normalizeKeyword('「重啟」'), '重启')
assert.deepEqual(splitKeywordList('重啟、deepseek, 記憶庫；重启'), ['重启', 'deepseek', '记忆库'])

// 2. 提取：正文与关键词分离
const r = extractRecords('※记：今天修好了重启问题 ｜ 关键词：重啟、DeepSeek')
assert.equal(r.records.length, 1)
assert.equal(r.records[0].text, '今天修好了重启问题')
assert.deepEqual(r.records[0].keywords, ['重启', 'deepseek'])

// 3. 括号式
const r2 = extractRecords('※办：明天交材料（关键词：材料, 待办）')
assert.equal(r2.records[0].text, '明天交材料')
assert.deepEqual(r2.records[0].keywords, ['材料', '待办'])

// 4. 自定义动词（扩展点）
const r3 = extractRecords('※查：旧事', { triggers: { recall: '', todo: '', settle: '', lookup: '※查' } })
assert.equal(r3.records.length, 1)
assert.equal(r3.records[0].kind, 'lookup')
assert.deepEqual(r3.byKind.lookup.map((x) => x.text), ['旧事'])
assert.deepEqual(r3.byKind.recall, [])

// 5. 落库 + 标准词复用
const dir = mkdtempSync(join(tmpdir(), 'soulweave-kw-'))
const dbPath = join(dir, 'test.db')
try {
  const a = routeRecords([{ kind: 'recall', text: '第一条', keywords: ['重啟', '記憶庫'] }], { dbPath })
  assert.equal(a.ok, true)
  // 第二行用全半角/繁体/大小写变体，应复用第一次的标准写法
  const b = routeRecords([{ kind: 'recall', text: '第二条', keywords: ['重启', '记忆库'] }], { dbPath })
  assert.equal(b.ok, true)
  const db = openDb(dbPath)
  const rows = db.prepare('select content, keywords from memories order by created_at').all()
  db.close()
  const byText = new Map(rows.map((row) => [row.content, row.keywords]))
  assert.equal(byText.get('第一条'), '重启 记忆库')
  assert.equal(byText.get('第二条'), '重启 记忆库')

  // todo 也带关键词
  const c = routeRecords([{ kind: 'todo', text: '明天交材料', keywords: ['材料'] }], { dbPath })
  assert.equal(c.ok, true)
  const todos = listTodos(dbPath, { limit: 10 })
  assert.equal(todos.length, 1)
  assert.equal(todos[0].keywords, '材料')
  console.log('ALL PASS')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

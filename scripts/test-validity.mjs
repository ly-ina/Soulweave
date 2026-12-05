// 2026-12-05 时效 / 取代链回归。跑：node scripts/test-validity.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { putMemory, getMemory, search, supersede } from '../memory/builtin.mjs'
import { remember } from '../core/remember.mjs'
import { openDatabase } from '../storage/index.mjs'

const root = mkdtempSync(join(tmpdir(), 'soul-validity-'))
const dbPath = join(root, 'm.db')
const NOW = 1_800_000_000_000
const HOUR = 3_600_000
let pass = 0
function ok(cond, name) {
  if (!cond) throw new Error('FAIL: ' + name)
  pass += 1
  console.log('ok', pass, '-', name)
}

try {
  const a = putMemory(dbPath, { content: '永久有效：纳喜欢蓝色', level: 'fact', importance: 3 })
  const future = putMemory(dbPath, { content: '未来生效：下个月换新键盘', level: 'fact', valid_from: NOW + HOUR })
  const past = putMemory(dbPath, { content: '已过期：旧的排期是周三', level: 'fact', valid_until: NOW - HOUR })
  const live = putMemory(dbPath, { content: '有期限但还活着：本周内纳有效', level: 'fact', valid_until: NOW + HOUR })

  ok(a.ok && future.ok && past.ok && live.ok, '四种写法都能落库')
  ok(getMemory(dbPath, future.id).valid_from === NOW + HOUR, 'valid_from 按毫秒存回')
  ok(getMemory(dbPath, past.id).valid_until === NOW - HOUR, 'valid_until 按毫秒存回')

  const hit = search(dbPath, ['纳'], 10, { now: NOW })
  const texts = hit.entries.map((e) => e.snippet)
  ok(texts.some((t) => t.includes('永久有效')), '永久条命中')
  ok(texts.some((t) => t.includes('本周内纳有效')), '未过期条命中')
  ok(!texts.some((t) => t.includes('未来生效')), '未来生效条不命中')
  ok(!texts.some((t) => t.includes('已过期')), '已过期条不命中')

  const before = search(dbPath, ['键盘'], 10, { now: NOW })
  ok(before.entries.length === 0, '未来条按词也搜不到')

  // 取代链：A -> B
  const oldOne = putMemory(dbPath, { content: '旧结论：魂织不打 1.0', level: 'fact' })
  const newOne = putMemory(dbPath, { content: '新结论：魂织 0.13 先走', level: 'fact' })
  const sup = supersede(dbPath, oldOne.id, newOne.id, { now: NOW })
  ok(sup.ok, 'supersede 返回 ok')
  ok(getMemory(dbPath, oldOne.id).superseded_by === newOne.id, '旧条 superseded_by 指向新条')
  const after = search(dbPath, ['结论'], 10, { now: NOW })
  ok(after.entries.length === 1, '被取代后只剩新条')
  ok(after.entries[0].snippet.includes('0.13'), '剩下的确实新条')

  const db = openDatabase(dbPath)
  const edge = db.prepare("select a,b from memory_edge where relation='supersedes'").all()
  db.close()
  ok(edge.length === 1 && edge[0].a === oldOne.id && edge[0].b === newOne.id, 'supersedes 边写进 memory_edge')

  // remember 层
  const cfg = { memoryDbPath: join(root, 'r.db') }
  const r1 = remember(cfg, { content: '旧记忆：截止日是周五', kind: 'fact' })
  ok(r1.ok, 'remember 写第一条')
  const r2 = remember(cfg, { content: '新记忆：截止日改到周一', kind: 'fact', supersedes: r1.id })
  ok(r2.ok && r2.supersedes?.id === r1.id, 'remember 带 supersedes')
  const rHit = search(cfg.memoryDbPath, ['截止日'], 10)
  ok(rHit.entries.length === 1 && rHit.entries[0].snippet.includes('周一'), 'remember 取代后只剩新条')
  const rBad = remember(cfg, { content: '第三条', supersedes: 'm-not-exist' })
  ok(rBad.ok === false, 'supersedes 目标不存在时拒绝')
  const rBad2 = remember(cfg, { content: '时间倒挂', valid_from: NOW + HOUR, valid_until: NOW })
  ok(rBad2.ok === false, 'valid_until <= valid_from 时拒绝')

  // 老库迁移：没有三列、已有数据，读路径不能整条降级
  const { DatabaseSync } = await import('node:sqlite')
  const oldPath = join(root, 'old.db')
  const oldDb = new DatabaseSync(oldPath)
  oldDb.exec(`create table memories (
    id text primary key, title text default '', content text not null, keywords text default '',
    importance integer default 1, status text default 'active', corrected integer default 0,
    project text default '', level text default 'fact', created_at integer, updated_at integer,
    sha text default '', source_session text default '', source_turn text default '',
    goal text default '', version integer default 1)`)
  oldDb.prepare("insert into memories (id,content,importance,level,status) values ('m-old','老库里的记忆：纳的旧结论',3,'lesson','active')").run()
  oldDb.close()
  const oldHit = search(oldPath, ['老库'], 5)
  ok(oldHit.entries.length === 1, '老库缺列时 search 自动迁移并命中')
  const { listHeads } = await import('../memory/builtin.mjs')
  ok(listHeads(oldPath, 5).length === 1, '老库缺列时 listHeads 也命中')

  console.log(`\nPASS ${pass}/${pass}`)
} finally {
  rmSync(root, { recursive: true, force: true })
}

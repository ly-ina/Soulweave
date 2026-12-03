// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/backfill-net.mjs —— 把已有的 memories / todos 补进词网。
 *
 * 0.12.12 起新写入会自动桥接；这个脚本补历史（老条目、或桥接上线前写的）。
 *
 * 默认 dry-run，只看数量不写库。--apply 才写，写前用 VACUUM INTO 备份。
 * 幂等：summary id 是 `memprobe:<记忆/待办 id>`，重复跑只覆盖不翻倍。
 *
 * 用法：
 *   node scripts/backfill-net.mjs                 # 只统计
 *   node scripts/backfill-net.mjs --apply         # 备份后写入
 *   node scripts/backfill-net.mjs --db <path> --apply
 *   node scripts/backfill-net.mjs --all-todos     # 已完成的待办也回填
 */
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { bridgeEntries } from '../adapters/dsh/net-bridge.mjs'
import { openDatabase, closeQuietly } from '../storage/index.mjs'
import { parseKeywords } from '../memory/builtin.mjs'

const args = process.argv.slice(2)
const has = (n) => args.includes(`--${n}`)
const opt = (n, def) => {
  const i = args.indexOf(`--${n}`)
  return i >= 0 ? args[i + 1] : def
}

const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const DB = opt('db', process.env.SOULWEAVE_MEMORY_DB || join(DSH_HOME, 'soulweave', 'soul-memory.db'))
const APPLY = has('apply')
const ALL_TODOS = has('all-todos')

if (!existsSync(DB)) {
  console.error(`记忆库不存在：${DB}`)
  process.exit(1)
}

const db = openDatabase(DB)
if (!db) {
  console.error(`打不开记忆库：${DB}`)
  process.exit(1)
}

let entries = []
try {
  const memories = db
    .prepare("select id, content, keywords, created_at from memories where status = 'active' order by created_at")
    .all()
  const todoSql = ALL_TODOS
    ? "select id, content, keywords, created_at from todos order by created_at"
    : "select id, content, keywords, created_at from todos where status = 'pending' order by created_at"
  const todos = db.prepare(todoSql).all()

  entries = [
    ...memories.map((m) => ({
      id: m.id, text: m.content, keywords: parseKeywords(m.keywords), t: Number(m.created_at) || undefined,
    })),
    ...todos.map((x) => ({
      id: x.id, text: x.content, keywords: parseKeywords(x.keywords), t: Number(x.created_at) || undefined,
    })),
  ]

  console.log(`库：${DB}（${(statSync(DB).size / 1024 / 1024).toFixed(0)} MB）`)
  console.log(`记忆 ${memories.length} 条；待办 ${todos.length} 条${ALL_TODOS ? '（含已完成）' : '（只 pending）'}；合计 ${entries.length} 条待桥接`)
  if (!APPLY) {
    console.log('dry-run：没写库。确认后加 --apply。')
    process.exit(0)
  }
} finally {
  closeQuietly(db)
}

if (entries.length === 0) {
  console.log('没有要回填的条目。')
  process.exit(0)
}

// 写前备份：VACUUM INTO 是 SQLite 原生的一致性快照，比复制文件安全。
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const backup = `${DB}.bak-${stamp}`
{
  const src = openDatabase(DB)
  if (!src) {
    console.error('备份失败：打不开源库')
    process.exit(1)
  }
  try {
    src.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
  } catch (error) {
    console.error(`备份失败：${String(error?.message ?? error)}`)
    process.exit(1)
  } finally {
    closeQuietly(src)
  }
}
console.log(`已备份：${backup}`)

const started = Date.now()
const res = bridgeEntries(DB, entries)
const ms = Date.now() - started
console.log(`桥接完成：写入 ${res.written}，失败 ${res.failed}，跳过 ${res.skipped}，耗时 ${ms} ms`)
if (res.failed > 0) process.exit(1)

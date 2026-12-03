// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * 触发词条目 → 词网桥接的独立测试。
 * 运行：node scripts/test-net-bridge.mjs
 */
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { routeRecords } from '../memory/route.mjs'
import { bridgeEntries } from '../adapters/dsh/net-bridge.mjs'
import { closeQuietly, openDatabase } from '../storage/index.mjs'
import { ensureTreeSchema } from '../core/tree/schema.mjs'

const dir = mkdtempSync(join(tmpdir(), 'soulweave-bridge-'))
const dbPath = join(dir, 'soul-memory.db')
let failed = 0
const ok = (cond, label) => {
  if (!cond) failed += 1
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}`)
}

try {
  const now = new Date('2026-11-28T13:00:00+08:00')
  const res = routeRecords(
    [
      { kind: 'recall', text: '我在改词网的写入链路', keywords: ['词网', '魂织'] },
      { kind: 'todo', text: '明天九点把桥接测试补完', keywords: ['测试'] },
    ],
    { dbPath, now },
  )
  ok(res.written.memories.length === 1, '记忆落库')
  ok(res.written.todos.length === 1, '待办落库')
  ok((res.written.todos[0].keywords || []).includes('测试'), '待办 written 带关键词')

  const entries = [
    ...res.written.memories.map((m) => ({ id: m.id, text: m.text, keywords: m.keywords, t: now.getTime() })),
    ...res.written.todos.map((x) => ({ id: x.id, text: x.text, keywords: x.keywords, t: now.getTime() })),
  ]
  const first = bridgeEntries(dbPath, entries, { now: now.getTime() })
  ok(first.written === 2, `桥接写入 2 条（实际 ${first.written}）`)

  const db = openDatabase(dbPath)
  ensureTreeSchema(db)
  const sums = db.prepare("SELECT id, text, sid FROM summary WHERE sid = 'memprobe'").all()
  ok(sums.length === 2, `词网 summary 2 条（实际 ${sums.length}）`)
  ok(sums.every((s) => s.id.startsWith('memprobe:')), 'summary id 带 memprobe 前缀')

  const terms = db.prepare("SELECT term, df FROM kw WHERE term IN ('词网','魂织','测试') ORDER BY term").all()
  ok(terms.length === 3, `关键词长成 kw 节点 3 个（实际 ${terms.length}）`)
  ok(terms.every((t) => t.df >= 1), 'kw df ≥ 1')

  const links = db.prepare(
    "SELECT COUNT(*) AS n FROM kw_link l JOIN kw k ON k.id = l.kw_id WHERE k.term IN ('词网','魂织','测试')",
  ).get()
  ok(Number(links.n) === 3, `kw_link 3 条（实际 ${links.n}）`)

  // 重复消费同一批：summary / kw_link 都不许翻倍
  const second = bridgeEntries(dbPath, entries, { now: now.getTime() })
  ok(second.written === 2, '重复桥接不报错')
  const sums2 = db.prepare("SELECT COUNT(*) AS n FROM summary WHERE sid = 'memprobe'").get()
  ok(Number(sums2.n) === 2, `重复桥接后 summary 仍 2 条（实际 ${sums2.n}）`)
  const links2 = db.prepare(
    "SELECT COUNT(*) AS n FROM kw_link l JOIN kw k ON k.id = l.kw_id WHERE k.term IN ('词网','魂织','测试')",
  ).get()
  ok(Number(links2.n) === 3, `重复桥接后 kw_link 仍 3 条（实际 ${links2.n}）`)
  closeQuietly(db)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(failed === 0 ? 'ALL PASS' : `${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)

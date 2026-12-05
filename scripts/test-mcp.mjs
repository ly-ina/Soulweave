#!/usr/bin/env node
// scripts/test-mcp.mjs —— 第二个宿主（MCP stdio）全链路验收
//
// 为什么单独有这一支：0.13 起 storage / IO 不再自带默认实现，
// 驱动注册是宿主职责。dsh 入口在 index.js 注册，MCP 入口漏了就会
// 「initialize 能过、一写库就失败」——只读自检抓不到。这条测试
// 起真实的 stdio 子进程，走 JSON-RPC 写库，覆盖 valid_from /
// valid_until / supersedes 与 memory_edge。
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createInterface } from 'node:readline'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'sw-mcp-'))
const dbPath = join(dir, 'mem.db')
let pass = 0
let fail = 0
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`ok   ${name}`) }
  else { fail++; console.log(`FAIL ${name}${extra ? ' :: ' + extra : ''}`) }
}

const child = spawn(process.execPath, [join(ROOT, 'adapters', 'mcp', 'server.mjs'), '--db', dbPath], {
  cwd: ROOT,
  stdio: ['pipe', 'pipe', 'pipe'],
})
const rl = createInterface({ input: child.stdout })
const pending = new Map()
let seq = 0
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.id != null && pending.has(msg.id)) {
    const { resolve } = pending.get(msg.id)
    pending.delete(msg.id)
    resolve(msg)
  }
})
let stderr = ''
child.stderr.on('data', (d) => { stderr += d })

function rpc(method, params) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout ${method} id=${id}`)), 15000)
    pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m) } })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n')
  })
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n')
}
async function call(name, args) {
  const res = await rpc('tools/call', { name, arguments: args })
  if (res.error) throw new Error(`${name}: ${res.error.message}`)
  return res.result?.content?.map((c) => c.text).join('\n') ?? ''
}

const iso = (ms) => new Date(ms).toISOString()
const now = Date.now()
const HOUR = 3600_000

try {
  const init = await rpc('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'acceptance', version: '0' },
  })
  ok(init.result?.serverInfo?.name === 'soulweave-memory', 'MCP initialize', JSON.stringify(init.result))
  notify('notifications/initialized')

  // 1. 永久有效
  const a = await call('soul_remember', { content: '永久有效：纳喜欢先取证再下结论', level: 'fact' })
  ok(/已写入 fact/.test(a), 'MCP 写入永久条', a)

  // 2. 未来生效（明天）
  const b = await call('soul_remember', {
    content: '未来生效：明天开始纳改用新网关',
    level: 'fact',
    valid_from: iso(now + 24 * HOUR),
    valid_until: iso(now + 48 * HOUR),
  })
  ok(/已写入 fact/.test(b), 'MCP 写入未来生效条', b)

  // 3. 已过期（昨天失效）
  const c = await call('soul_remember', {
    content: '已过期：纳上周在旧网关调试',
    level: 'fact',
    valid_until: iso(now - 24 * HOUR),
  })
  ok(/已写入 fact/.test(c), 'MCP 写入已过期条', c)

  // 4. 当前有效窗口
  const d = await call('soul_remember', {
    content: '窗口内：纳本周用新网关',
    level: 'fact',
    valid_from: iso(now - HOUR),
    valid_until: iso(now + HOUR),
  })
  ok(/已写入 fact/.test(d), 'MCP 写入窗口内条', d)

  // 召回：永久 + 窗口内命中，未来 / 过期不命中
  const r1 = await call('soul_recall', { query: '纳' })
  ok(r1.includes('永久有效'), '召回命中永久条')
  ok(r1.includes('窗口内'), '召回命中窗口内条')
  ok(!r1.includes('未来生效'), '召回不命中未来条')
  ok(!r1.includes('已过期'), '召回不命中过期条')

  // 5. supersede：新条取代永久条
  const oldId = (a.match(/·\s*(\S+)/) || [])[1]
  ok(!!oldId, '取出旧条 id', a)
  const e = await call('soul_remember', {
    content: '取代后：纳现在要求先取证再下结论，且写测试',
    level: 'fact',
    supersedes: oldId,
  })
  ok(new RegExp(`取代 ${oldId}`).test(e), 'MCP supersedes 写入成功', e)

  const r2 = await call('soul_recall', { query: '纳' })
  ok(!r2.includes('永久有效'), '旧条被取代后不再召回')
  ok(r2.includes('取代后'), '新条可召回')

  // 6. 数据库字段与边
  const db = new DatabaseSync(dbPath, { readOnly: true })
  const rowB = db.prepare('select valid_from, valid_until, superseded_by from memories where content like ?').get('%未来生效%')
  ok(Math.abs(Number(rowB.valid_from) - (now + 24 * HOUR)) < 2000, '未来条 valid_from 落库为未来', String(rowB.valid_from))
  const rowC = db.prepare('select valid_until from memories where content like ?').get('%已过期%')
  ok(Number(rowC.valid_until) < now, '过期条 valid_until 落库为过去', String(rowC.valid_until))
  const rowOld = db.prepare('select superseded_by from memories where id=?').get(oldId)
  ok(rowOld?.superseded_by && rowOld.superseded_by !== '', '旧条 superseded_by 已写', JSON.stringify(rowOld))
  const edge = db.prepare("select a,b from memory_edge where relation='supersedes'").all()
  ok(edge.length === 1 && edge[0].a === oldId, 'supersedes 边写入 memory_edge', JSON.stringify(edge))
  db.close()
} catch (err) {
  fail++
  console.log('FAIL 运行异常 ::', err?.message)
  if (stderr) console.log('--- stderr ---\n' + stderr.slice(-3000))
} finally {
  child.stdin.end()
  child.kill()
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}

console.log(`\nPASS ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)

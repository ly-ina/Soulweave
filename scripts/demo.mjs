// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/demo.mjs —— 30 秒看一次真实召回。
 *
 * 只读。对真库跑几条查询，打印每条的：
 *   时间窗 → 矩阵候选（id / 分数 / 是否落在窗内）→ 最终 note → 耗时 ms。
 *
 * 用法：
 *   node scripts/demo.mjs
 *   node scripts/demo.mjs "上个月 文件夹 加密" "去年冬天 画图"
 *   node scripts/demo.mjs --db C:\path\to\soul-memory.db
 */
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { existsSync } from 'node:fs'
import { searchMatrixRecall } from '../core/tree/recall-bridge.mjs'
import { describeWindow, parseTimeWindow } from '../core/time-window.mjs'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const DEFAULT_QUERIES = ['文件夹 加密', '上个月 摘要 定位', '去年冬天 画图']

const argv = process.argv.slice(2)
let dbPath = DEFAULT_DB
const queries = []
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--db') dbPath = argv[++i] || dbPath
  else queries.push(argv[i])
}
if (!queries.length) queries.push(...DEFAULT_QUERIES)

if (!existsSync(dbPath)) {
  console.error(`记忆库不存在：${dbPath}`)
  console.error('真库默认在 C:/Users/Lenovo/.dsh/soulweave/soul-memory.db，可用 --db 指定。')
  process.exit(1)
}

const now = Date.now()
console.log(`# Soulweave demo · ${dbPath}`)
console.log(`# ${new Date(now).toLocaleString('zh-CN')} · ${queries.length} 条查询\n`)

for (const query of queries) {
  const window = parseTimeWindow(query, now)
  const t0 = performance.now()
  const out = searchMatrixRecall(dbPath, query, 3, { now })
  const ms = performance.now() - t0
  console.log(`## ${query}`)
  console.log(`时间窗：${window ? describeWindow(window) : '（没提到时间）'}`)
  console.log(`结果：${out.note} · ${ms.toFixed(1)}ms`)
  for (const entry of out.entries ?? []) {
    const inWin = entry.inWindow === null || entry.inWindow === undefined ? '' : ` inwin=${entry.inWindow}`
    console.log(`  - ${entry.id}  score=${entry.score}${inWin}`)
    const snippet = String(entry.snippet ?? '').replace(/\s+/g, ' ').slice(0, 90)
    if (snippet) console.log(`    ${snippet}`)
  }
  console.log('')
}

// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/test-restore.mjs —— 恢复演练（1.0 信任底线）。
 *
 * 只做一件事：把真实库用 `VACUUM INTO` 拍成一致性快照，然后把快照当成
 * 「灾难后恢复出来的库」逐项验收：
 *   1. 快照能打开、integrity_check = ok；
 *   2. 恢复库与源库的核心表行数一致（没截断、没漏表）；
 *   3. 恢复库可写（tree_meta 写入读回）；
 *   4. 关掉再打开，完整性仍然 ok。
 *
 * 不动源库；默认跑完删临时快照，`--keep` 保留。
 * 用法：node scripts/test-restore.mjs [--db=路径] [--keep]
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const SRC = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const KEEP = process.argv.includes('--keep')
const CORE_TABLES = ['memories', 'kw', 'kw_link', 'summary', 'frag']

const fail = (msg) => {
  console.error('FAIL ' + msg)
  process.exitCode = 1
}
const count = (db, table) => {
  try {
    return Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n)
  } catch {
    return null
  }
}

if (!fs.existsSync(SRC)) {
  console.error(`FAIL 源库不存在：${SRC}`)
  process.exit(2)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soul-restore-'))
const bak = path.join(dir, 'backup.db')
const t0 = Date.now()

try {
  const src = new DatabaseSync(SRC)
  src.exec(`VACUUM INTO '${bak.replace(/'/g, "''")}'`)
  const srcCounts = Object.fromEntries(CORE_TABLES.map((t) => [t, count(src, t)]))
  src.close()
  console.log(`快照完成：${(fs.statSync(SRC).size / 1048576).toFixed(1)}MB → ${(fs.statSync(bak).size / 1048576).toFixed(1)}MB，${Date.now() - t0}ms`)

  const b = new DatabaseSync(bak)
  const integrity = String(b.prepare('PRAGMA integrity_check').get().integrity_check ?? '')
  if (integrity !== 'ok') fail(`快照完整性：${integrity}`)
  else console.log('PASS 快照完整性 ok')

  for (const t of CORE_TABLES) {
    const n = count(b, t)
    if (n === null) fail(`恢复库缺表 ${t}`)
    else if (n !== srcCounts[t]) fail(`${t} 行数不一致：源 ${srcCounts[t]} / 恢复 ${n}`)
    else console.log(`PASS ${t} 行数一致 ${n}`)
  }

  b.exec("INSERT INTO tree_meta(k, v) VALUES('restore_drill', 'ok') ON CONFLICT(k) DO UPDATE SET v=excluded.v")
  if (b.prepare("SELECT v FROM tree_meta WHERE k='restore_drill'").get()?.v !== 'ok') fail('恢复库不可写')
  else console.log('PASS 恢复库可写')
  b.close()

  const again = new DatabaseSync(bak)
  const re = String(again.prepare('PRAGMA integrity_check').get().integrity_check ?? '')
  again.close()
  if (re !== 'ok') fail(`重开完整性：${re}`)
  else console.log('PASS 重开完整性 ok')
} finally {
  if (KEEP) console.log('保留快照：' + bak)
  else fs.rmSync(dir, { recursive: true, force: true })
}

if (!process.exitCode) console.log(`DRILL_PASS ${Date.now() - t0}ms`)

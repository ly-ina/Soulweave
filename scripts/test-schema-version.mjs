// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/test-schema-version.mjs —— schema 版本门测试（1.0）。
 *
 * 三条行为：
 *   1. 新库：ensureTreeSchema 后版本 = TREE_SCHEMA_VERSION；
 *   2. 高版本库（模拟用新版插件写过的库）：拒绝写入，抛 SOULWEAVE_SCHEMA_TOO_NEW，
 *      且不覆盖原版本号；
 *   3. 低版本库：跑幂等迁移，版本升到当前，并记下 schema_migrated_from。
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureTreeSchema, readTreeSchemaVersion, TREE_SCHEMA_VERSION } from '../core/tree/schema.mjs'

let failed = 0
const ok = (cond, msg) => {
  if (cond) console.log('PASS ' + msg)
  else { console.error('FAIL ' + msg); failed++ }
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soul-schema-'))
try {
  // 1. 新库
  const fresh = path.join(dir, 'fresh.db')
  const a = new DatabaseSync(fresh)
  ensureTreeSchema(a)
  ok(readTreeSchemaVersion(a) === TREE_SCHEMA_VERSION, `新库写版本 ${TREE_SCHEMA_VERSION}`)

  // 2. 高版本拒绝写入
  a.prepare("INSERT INTO tree_meta(k,v) VALUES('schema_version','999') ON CONFLICT(k) DO UPDATE SET v=excluded.v").run()
  let err = null
  try { ensureTreeSchema(a) } catch (e) { err = e }
  ok(err?.code === 'SOULWEAVE_SCHEMA_TOO_NEW', '高版本库抛 SOULWEAVE_SCHEMA_TOO_NEW')
  ok(readTreeSchemaVersion(a) === 999, '拒绝写入后版本号未被覆盖')
  a.close()

  // 3. 低版本迁移
  const old = path.join(dir, 'old.db')
  const b = new DatabaseSync(old)
  ensureTreeSchema(b)
  b.prepare("INSERT INTO tree_meta(k,v) VALUES('schema_version','9') ON CONFLICT(k) DO UPDATE SET v=excluded.v").run()
  ensureTreeSchema(b)
  ok(readTreeSchemaVersion(b) === TREE_SCHEMA_VERSION, `旧库迁移到 ${TREE_SCHEMA_VERSION}`)
  const from = b.prepare("SELECT v FROM tree_meta WHERE k='schema_migrated_from'").get()?.v
  ok(from === '9', '记录 schema_migrated_from=9')
  b.close()
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
if (failed) { console.error(`${failed} 项失败`); process.exit(1) }
console.log('SCHEMA_VERSION_PASS')

#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/rebuild-kw-expand.mjs —— 从 kw_link 全量重建 kw_expand 物化共现表。
 *
 * 什么时候跑：
 *   - 升级到 0.12.80 后第一次（建表 + 填存量）；
 *   - 批量脚本改过 kw_link（没有走触发器维护）之后；
 *   - 怀疑表漂移时（脚本会先打印前后行数）。
 *
 * kw_expand 是纯缓存，删了能重生，所以不备份、不写备份文件。
 *
 *   node scripts/rebuild-kw-expand.mjs
 *   node scripts/rebuild-kw-expand.mjs --db=E:/tmp/copy.db
 *   node scripts/rebuild-kw-expand.mjs --stats   # 只体检，不重建
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { ensureTreeSchema } from '../core/tree/schema.mjs'
import { rebuildExpand, expandStats } from '../core/tree/expand.mjs'

const argv = process.argv.slice(2)
const arg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : dflt
}
const flag = (name) => argv.includes(`--${name}`)
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const STATS_ONLY = flag('stats')

const db = new DatabaseSync(DB)
ensureTreeSchema(db)
const before = expandStats(db)
console.log(`before rows=${before.rows} pairs=${before.pairs} terms=${before.terms} links=${before.links}`)

if (STATS_ONLY) {
  db.close()
  process.exit(0)
}

const r = rebuildExpand(db)
const after = expandStats(db)
console.log(`after  rows=${after.rows} pairs=${after.pairs} terms=${after.terms} ms=${r.ms}`)
console.log(`integrity=${db.prepare('PRAGMA integrity_check').get()?.integrity_check}`)
db.close()

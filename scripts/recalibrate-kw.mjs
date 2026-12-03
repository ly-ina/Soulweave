#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/recalibrate-kw.mjs —— 把 kw_link 的权重按当前 N / df 重算一遍。
 *
 * 背景：旧权重是写入那一刻按当时的语料规模算的，语料长大之后不再更新。
 * 实测 50955 条边里 99.8% 与公式不符，早期的边被压到 0.86，新边是 9.0，
 * 排序实际变成了「按写入年代」。详见 core/tree/weights.mjs。
 *
 * 用法：
 *   node scripts/recalibrate-kw.mjs                 # 只报告（dry-run）
 *   node scripts/recalibrate-kw.mjs --apply         # 先 VACUUM INTO 备份，再重算
 *   node scripts/recalibrate-kw.mjs --db=... --no-backup --apply
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { dirname, basename, join } from 'node:path'
import { kwWeightStats, recalibrateKwWeights } from '../core/tree/weights.mjs'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const flag = (name) => process.argv.includes(`--${name}`)

const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = flag('apply')
const BACKUP = !flag('no-backup')

if (!existsSync(DB_PATH)) {
  console.error(`找不到库：${DB_PATH}`)
  process.exit(2)
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const backupPath = join(dirname(DB_PATH), `${basename(DB_PATH, '.db')}.bak-${stamp}.db`)

if (APPLY && BACKUP) {
  const db = new DatabaseSync(DB_PATH)
  db.prepare('VACUUM INTO ?').run(backupPath)
  db.close()
  console.log(`备份 → ${backupPath}`)
}

const db = new DatabaseSync(DB_PATH)
const before = kwWeightStats(db)
console.log('重算前', JSON.stringify(before))
const result = recalibrateKwWeights(db, { dryRun: !APPLY })
console.log(APPLY ? '重算后' : '预估', JSON.stringify(result))
if (APPLY) console.log('复核', JSON.stringify(kwWeightStats(db)))
db.close()

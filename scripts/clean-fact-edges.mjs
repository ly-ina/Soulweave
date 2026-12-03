#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * 清理 `fact_edge` 里的 `phrase` 垃圾边（寒暄语重复 / 措辞相近但无信息）。
 *
 * 背景：fact_edge 是 2026-12-02 的实验产物，当时把「寒暄语重复」也写成了边；
 * 消费者 relatedByEdges 本来就不吃 phrase（CHANGELOG 0.12.65）。这里只做一次性清账，
 * 不改召回行为。`co_topic` / `same_fact` 保留，后者由 mergeSameFact 做摘要去重。
 *
 * 用法：
 *   node scripts/clean-fact-edges.mjs --db=<path>            # 只预览，不写
 *   node scripts/clean-fact-edges.mjs --db=<path> --apply    # VACUUM INTO 备份后删 phrase
 *
 * 老库没有 fact_edge 表时如实说「没有这张表」，退出 0。
 */
import '../io-node.mjs'
import '../storage/node-sqlite.mjs'
import { existsSync } from '../io.mjs'
import { DatabaseSync } from 'node:sqlite'

const argOf = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const dbPath = argOf('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const apply = process.argv.includes('--apply')

if (!existsSync(dbPath)) {
  console.error(`找不到库：${dbPath}`)
  process.exit(2)
}

const db = new DatabaseSync(dbPath)
const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='fact_edge'").get()
if (!table) {
  console.log(`fact_edge: 没有这张表（${dbPath}），无需清理`)
  db.close()
  process.exit(0)
}

const counts = (d) => d.prepare('SELECT kind, COUNT(*) AS n FROM fact_edge GROUP BY kind ORDER BY n DESC').all()
const before = counts(db)
const phrase = Number(db.prepare("SELECT COUNT(*) AS n FROM fact_edge WHERE kind = 'phrase'").get()?.n) || 0
console.log('清理前:', JSON.stringify(before))
console.log(`phrase 垃圾边: ${phrase} 条`)

if (!phrase) {
  console.log('没有 phrase 边，无需清理')
  db.close()
  process.exit(0)
}

if (!apply) {
  console.log('预览模式：未写库。确认后加 --apply 执行（会先 VACUUM INTO 备份）。')
  db.close()
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
const backup = `${dbPath}.bak-fact-edge-${stamp}`
db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)

// 校验备份行数，不一致就中止（不删源库）。
const bdb = new DatabaseSync(backup, { readOnly: true })
const bakCount = Number(bdb.prepare('SELECT COUNT(*) AS n FROM fact_edge').get()?.n) || 0
const srcCount = Number(db.prepare('SELECT COUNT(*) AS n FROM fact_edge').get()?.n) || 0
bdb.close()
if (bakCount !== srcCount) {
  console.error(`备份校验失败：源 ${srcCount} 行，备份 ${bakCount} 行；已中止，未删数据`)
  db.close()
  process.exit(3)
}

const info = db.prepare("DELETE FROM fact_edge WHERE kind = 'phrase'").run()
console.log(`已删 phrase: ${info.changes} 条`)
console.log('清理后:', JSON.stringify(counts(db)))
console.log(`备份: ${backup}`)
db.close()

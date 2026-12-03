#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/backfill-primary-frag.mjs —— 给旧 summary 回填主来源 frag。
 *
 * 默认 dry-run（只读打开）；加 --apply 才写库，写前先 VACUUM INTO 备份，
 * 再补列、再回填。只动 primary_* 三列，不动正文与其他表。
 *
 * 用法：
 *   node scripts/backfill-primary-frag.mjs
 *   node scripts/backfill-primary-frag.mjs --apply
 */

import '../io-node.mjs'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureTreeSchema } from '../core/tree/schema.mjs'
import { pickPrimaryFrag } from '../core/tree/ingest.mjs'

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = process.argv.includes('--apply')

const db = new DatabaseSync(DB_PATH, { readOnly: !APPLY })

function summaryColumns() {
  return db.prepare('PRAGMA table_info(summary)').all().map((c) => c.name)
}

let backup = ''
if (APPLY) {
  const backupDir = join(dirname(DB_PATH), 'backups')
  mkdirSync(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  backup = join(backupDir, `soul-memory.pre-primary-${stamp}.db`)
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
  console.log(`backup: ${backup}`)
  ensureTreeSchema(db)
}

const cols = new Set(summaryColumns())
const hasPrimary = cols.has('primary_frag_id')
const selectPrimary = hasPrimary ? ', primary_frag_id, primary_method' : ''
const summaries = db
  .prepare(
    `SELECT id, sid, turn, model, text${selectPrimary}
       FROM summary WHERE layer='search' AND text <> ''`,
  )
  .all()
const frags = db.prepare(`SELECT id, sid, seq, idx, role, text FROM frag WHERE text <> ''`).all()
const fragById = new Map(frags.map((f) => [f.id, f]))
const sources = new Map()
for (const r of db.prepare(`SELECT frag_id, summary_id FROM frag_summary`).all()) {
  if (!sources.has(r.summary_id)) sources.set(r.summary_id, [])
  sources.get(r.summary_id).push(r.frag_id)
}

const updates = []
const methodDist = {}
const unresolved = []
for (const s of summaries) {
  const cand = (sources.get(s.id) || []).map((id) => fragById.get(id)).filter(Boolean)
  const p = pickPrimaryFrag(s.text, cand)
  const landingOnly = !p && /^\s*※/.test(s.text)
  if (!p && !landingOnly) {
    unresolved.push({ id: s.id, model: s.model, text: s.text.slice(0, 100), sourceCount: cand.length })
    continue
  }
  const method = p?.method || 'landing_only'
  const fragId = p?.fragId || null
  const confidence = p?.confidence ?? 1
  methodDist[method] = (methodDist[method] || 0) + 1
  if (!hasPrimary || s.primary_frag_id !== fragId || s.primary_method !== method) {
    updates.push({ id: s.id, fragId, method, confidence })
  }
}

console.log(JSON.stringify({
  db: DB_PATH,
  apply: APPLY,
  backup,
  summary: summaries.length,
  updates: updates.length,
  unresolved: unresolved.length,
  methods: methodDist,
  unresolvedExamples: unresolved.slice(0, 10),
}, null, 2))

if (!APPLY) {
  db.close()
  process.exit(0)
}

const upd = db.prepare(
  `UPDATE summary SET primary_frag_id=?, primary_method=?, primary_confidence=? WHERE id=?`,
)
db.exec('BEGIN IMMEDIATE')
try {
  for (const u of updates) upd.run(u.fragId, u.method, u.confidence, u.id)
  db.exec('COMMIT')
} catch (e) {
  db.exec('ROLLBACK')
  throw e
}

const check = db.prepare('PRAGMA integrity_check').get()
const filled = db.prepare(`SELECT COUNT(*) n FROM summary WHERE primary_frag_id IS NOT NULL`).get().n
console.log(JSON.stringify({ applied: updates.length, filled, integrity: check?.integrity_check }, null, 2))
db.close()

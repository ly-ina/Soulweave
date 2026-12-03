#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/backfill-provenance.mjs —— 把旧 meow 库的溯源字段补回新 memories 表。
 *
 * 旧库有 source_turn_ids / source_files，新 memories 只有 source_session / source_turn。
 * 本脚本只补两列，不动正文、不动 id、不删旧库。
 *
 * 用法：
 *   node scripts/backfill-provenance.mjs
 *   node scripts/backfill-provenance.mjs --db=E:/tmp/soul-memory-backfill.db --apply
 */
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = process.argv.includes('--apply')
const OLD_DBS = (arg('old', 'C:/Users/Lenovo/.dsh/soulweave/memory.db,E:/dsh_work/.dsh-meow/memory.db,E:/dsh_work/lumi-game/.dsh-meow/memory.db')).split(',')
const TABLES = ['lesson', 'rules', 'fact', 'project', 'topic', 'user', 'soul']
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()
const sha = (s) => createHash('sha256').update(s).digest('hex')
const nonEmpty = (s) => s && s !== '[]'

const byId = new Map()
const bySha = new Map()
for (const path of OLD_DBS) {
  let db
  try { db = new DatabaseSync(path, { readOnly: true }) } catch { continue }
  for (const table of TABLES) {
    let rows = []
    try { rows = db.prepare(`SELECT * FROM "${table}"`).all() } catch { continue }
    for (const r of rows) {
      if ((r.status || 'active') !== 'active') continue
      const rec = { table, r, sha: sha(norm(r.content)) }
      const prev = byId.get(r.id)
      if (!prev || (!nonEmpty(prev.r.source_turn_ids) && nonEmpty(r.source_turn_ids))) byId.set(r.id, rec)
      const prevS = bySha.get(rec.sha)
      if (!prevS || (!nonEmpty(prevS.r.source_turn_ids) && nonEmpty(r.source_turn_ids))) bySha.set(rec.sha, rec)
    }
  }
  db.close()
}

const db = new DatabaseSync(DB, { readOnly: !APPLY })
if (APPLY) {
  const cols = new Set(db.prepare('PRAGMA table_info(memories)').all().map((r) => r.name))
  if (!cols.has('source_turn_ids')) db.exec("ALTER TABLE memories ADD COLUMN source_turn_ids TEXT DEFAULT '[]'")
  if (!cols.has('source_files')) db.exec("ALTER TABLE memories ADD COLUMN source_files TEXT DEFAULT '[]'")
}
const hasCols = new Set(db.prepare('PRAGMA table_info(memories)').all().map((r) => r.name))
const canRead = hasCols.has('source_turn_ids')
const rows = db.prepare(`SELECT id,content,${canRead ? 'source_turn_ids,source_files' : "'[]' source_turn_ids,'[]' source_files"} FROM memories`).all()

let byIdHit = 0, byShaHit = 0, would = 0, applied = 0
const samples = []
for (const n of rows) {
  let src = byId.get(n.id)
  let how = 'id'
  if (!src) { src = bySha.get(sha(norm(n.content))); how = 'sha' }
  if (!src) continue
  if (how === 'id') byIdHit++; else byShaHit++
  const st = src.r.source_turn_ids || '[]'
  const sf = src.r.source_files || '[]'
  if (!nonEmpty(st) && !nonEmpty(sf)) continue
  would++
  if (samples.length < 8) samples.push({ id: n.id, how, st, sf })
  if (APPLY) {
    const cur = db.prepare('SELECT source_turn_ids,source_files FROM memories WHERE id=?').get(n.id)
    if (nonEmpty(cur?.source_turn_ids) || nonEmpty(cur?.source_files)) continue
    db.prepare('UPDATE memories SET source_turn_ids=?, source_files=? WHERE id=?').run(st, sf, n.id)
    applied++
  }
}
if (!APPLY) db.close()
else db.close()

console.log(JSON.stringify({ db: DB, apply: APPLY, memories: rows.length, byIdHit, byShaHit, wouldGetProvenance: would, applied }, null, 2))
for (const s of samples) console.log('-', s.id, s.how, 'turns=', s.st, 'files=', s.sf)

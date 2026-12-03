// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/open-summary.mjs —— 按 summary id 展开摘要与原文指针。
 *
 * 这是 soul_open 的读路径：只读、按需、不批量注入。
 */

import { closeQuietly, openReadonly } from '../../storage/index.mjs'

export const OPEN_MAX_IDS = 5
const TEXT_MAX = 900
const FRAG_MAX = 400
const FRAG_LIMIT = 2

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * @param {string} dbPath
 * @param {string[]} ids
 * @returns {{entries:Array, missing:string[], note:string}}
 */
export function openSummaries(dbPath, ids = []) {
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id ?? '').trim()).filter(Boolean))].slice(
    0,
    OPEN_MAX_IDS,
  )
  if (!dbPath) return { entries: [], missing: wanted, note: '无记忆库路径' }
  if (wanted.length === 0) return { entries: [], missing: [], note: '没有要展开的 id' }
  let db = null
  try {
    db = openReadonly(dbPath)
    if (!db) return { entries: [], missing: wanted, note: '记忆库打不开' }
    const summaryStmt = db.prepare('SELECT id, sid, turn, zone, layer, text, t, primary_frag_id FROM summary WHERE id = ?')
    const fragStmt = db.prepare(`
      SELECT f.id, f.sid, f.seq, f.idx, f.role, f.text
      FROM frag f JOIN frag_summary fs ON fs.frag_id = f.id
      WHERE fs.summary_id = ?
      ORDER BY f.seq, f.idx
      LIMIT ?
    `)
    const entries = []
    const missing = []
    for (const id of wanted) {
      const row = summaryStmt.get(id)
      if (!row) {
        missing.push(id)
        continue
      }
      const frags = fragStmt.all(id, FRAG_LIMIT).map((frag) => ({
        id: frag.id,
        role: frag.role ?? '',
        text: clip(frag.text, FRAG_MAX),
      }))
      entries.push({
        id: row.id,
        sid: row.sid,
        turn: row.turn,
        zone: row.zone,
        layer: row.layer,
        at: row.t ?? null,
        text: clip(row.text, TEXT_MAX),
        primaryFragId: row.primary_frag_id ?? '',
        frags,
      })
    }
    return { entries, missing, note: '' }
  } catch (error) {
    return { entries: [], missing: wanted, note: `读取失败：${String(error?.message ?? error)}` }
  } finally {
    closeQuietly(db)
  }
}

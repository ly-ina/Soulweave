// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/feedback.mjs —— 召回记账（弱标签的地基）。
 *
 * 只记「谁被召回、排第几、有没有注入」，不碰原文、不做判断。
 * 后续的 opening / correction 信号都往 recall_event 里追加行。
 */

import { closeQuietly, openReadWrite } from '../../storage/index.mjs'
import { ensureTreeSchema } from './schema.mjs'

const MAX_EVENTS = 64

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * @param {string} dbPath
 * @param {{session?:string,turn?:number,step?:number,querySha?:string,queryTerms?:string,events?:Array}} input
 * @returns {{ok:boolean,count:number,error?:string}}
 */
export function recordRecallEvents(dbPath, input = {}) {
  const events = Array.isArray(input.events) ? input.events.slice(0, MAX_EVENTS) : []
  if (!dbPath || events.length === 0) return { ok: false, count: 0, error: 'no-events' }
  let db = null
  try {
    db = openReadWrite(dbPath)
    if (!db) return { ok: false, count: 0, error: 'no-driver' }
    ensureTreeSchema(db)
    const stmt = db.prepare(`
      INSERT INTO recall_event
        (at, session, turn, step, query_sha, query_terms, summary_id, rank, score, channel, injected)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const at = Date.now()
    let count = 0
    for (const event of events) {
      const summaryId = String(event?.summary_id ?? event?.id ?? '').trim()
      if (!summaryId) continue
      stmt.run(
        at,
        String(input.session ?? ''),
        num(input.turn),
        num(input.step),
        String(input.querySha ?? ''),
        String(input.queryTerms ?? ''),
        summaryId,
        num(event?.rank),
        num(event?.score),
        String(event?.channel ?? 'recall'),
        event?.injected === true ? 1 : 0,
      )
      count += 1
    }
    return { ok: true, count }
  } catch (error) {
    return { ok: false, count: 0, error: String(error?.message ?? error) }
  } finally {
    closeQuietly(db)
  }
}

/** 给统计脚本用：最近 N 天的召回汇总。 */
export function recallFeedbackStats(db, days = 7) {
  const since = Date.now() - Math.max(1, Number(days) || 7) * 86_400_000
  const rows = db
    .prepare(`
      SELECT channel, injected, COUNT(*) AS n, COUNT(DISTINCT summary_id) AS uniq
      FROM recall_event WHERE at >= ? GROUP BY channel, injected ORDER BY channel, injected
    `)
    .all(since)
  return rows
}

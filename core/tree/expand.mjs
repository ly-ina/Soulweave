// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/expand.mjs —— kw_expand 物化共现表的维护。
 *
 * 真源是 kw_link：同一摘要里两个词一起出现，就有一笔加权共现 w += w1·w2。
 * kw_expand 只是把 expandTerms 每次查询都要现算的两跳 join 提前算好。
 *
 * 在线写入由 schema.mjs 里的三个触发器维护；这里只负责：
 *   - rebuildExpand：从 kw_link 全量重算（迁移、批量写入后、怀疑漂移时用）
 *   - expandStats：只读体检（行数、覆盖率、离群值）
 *
 * 表本身随时可删可重建（9476 条摘要实测 ~1.5s），不做迁移备份。
 */
import { ensureTreeSchema } from './schema.mjs'

/**
 * 从 kw_link 全量重建 kw_expand。
 * @param {any} db
 * @param {{logger?:{info?:Function, warn?:Function}}} [opts]
 * @returns {{rows:number, pairs:number, terms:number, ms:number}}
 */
export function rebuildExpand(db, opts = {}) {
  const logger = opts.logger
  const t0 = Date.now()
  // 重建时先摘掉 kw_pair 的联动触发器：650k 行的 DELETE/INSERT 若每行都去
  // 改一次词级表，重建会从秒级掉到分钟级。批量算完再统一重建，最后恢复触发器。
  const pairTriggers = ['kw_pair_ai', 'kw_pair_au', 'kw_pair_ad']
  let dropped = false
  try {
    for (const t of pairTriggers) {
      db.exec(`DROP TRIGGER IF EXISTS ${t}`)
      dropped = true
    }
    db.exec('BEGIN')
    try {
      db.exec('DELETE FROM kw_expand')
      db.exec('DELETE FROM kw_df')
      db.exec('DELETE FROM kw_pair')
      db.exec(`
        INSERT INTO kw_expand(a, b, w, n)
        SELECT l1.kw_id, l2.kw_id, SUM(l1.weight * l2.weight), COUNT(*)
          FROM kw_link l1
          JOIN kw_link l2 ON l2.summary_id = l1.summary_id AND l2.kw_id <> l1.kw_id
         GROUP BY l1.kw_id, l2.kw_id
      `)
      // kw_df：跨 scene 的词级 df 汇总，expandTerms 下沉 SQL 时直接 join。
      db.exec(`
        INSERT INTO kw_df(term, df)
        SELECT term, SUM(df) FROM kw GROUP BY term
      `)
      // 词级共现：把 kw_expand 的 kw.id 对折成 term 对。
      db.exec(`
        INSERT INTO kw_pair(a, b, w, n)
        SELECT ka.term, kb.term, SUM(e.w), SUM(e.n)
          FROM kw_expand e
          JOIN kw ka ON ka.id = e.a
          JOIN kw kb ON kb.id = e.b
         GROUP BY ka.term, kb.term
      `)
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch {}
      throw e
    }
  } finally {
    if (dropped) ensureTreeSchema(db)
  }
  const rows = Number(db.prepare('SELECT COUNT(*) AS n FROM kw_expand').get()?.n || 0)
  const pairs = Number(db.prepare('SELECT COUNT(*) AS n FROM kw_pair').get()?.n || 0)
  const terms = Number(db.prepare('SELECT COUNT(DISTINCT a) AS n FROM kw_pair').get()?.n || 0)
  const ms = Date.now() - t0
  try {
    logger?.info?.(`[kw_expand] rebuilt rows=${rows} pairs=${pairs} terms=${terms} ms=${ms}`)
  } catch {}
  return { rows, pairs, terms, ms }
}

/**
 * 只读体检：表里有没有、覆盖多少词、和 kw_link 的规模是否对得上。
 * @param {any} db
 */
export function expandStats(db) {
  let rows = 0
  let terms = 0
  let pairs = 0
  try {
    rows = Number(db.prepare('SELECT COUNT(*) AS n FROM kw_expand').get()?.n || 0)
    terms = Number(db.prepare('SELECT COUNT(DISTINCT a) AS n FROM kw_expand').get()?.n || 0)
    pairs = Number(db.prepare('SELECT COUNT(*) AS n FROM kw_pair').get()?.n || 0)
  } catch {
    return { ready: false, rows: 0, terms: 0, pairs: 0, links: 0 }
  }
  const links = Number(db.prepare('SELECT COUNT(*) AS n FROM kw_link').get()?.n || 0)
  return { ready: rows > 0, rows, terms, pairs, links }
}

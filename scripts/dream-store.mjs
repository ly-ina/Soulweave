// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-store.mjs —— Dreaming 落账层（可追溯 / 可审计 / 可回滚）。
 *
 * 原则：
 *   1. 只加表，不改现有表的列；迁移幂等（CREATE TABLE IF NOT EXISTS）。
 *   2. 命中原文 frag 的原文永不改写；Rewrite 只改 summary.text，旧文本进 summary_version。
 *   3. 每条提案都记 source_quote 与 quote_ok；quote 不逐字通过 → risk=high，必须人审。
 *   4. 所有状态变化留时间戳与 run_id；rollback 就是把 summary_version 最新一条写回去。
 *
 * 用法：
 *   node scripts/dream-store.mjs --db=<path> --migrate
 *   node scripts/dream-store.mjs --selftest
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'

const DDL = [
  `CREATE TABLE IF NOT EXISTS dream_run (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     started_at  TEXT NOT NULL,
     finished_at TEXT,
     status      TEXT NOT NULL DEFAULT 'running',   -- running | done | failed | aborted
     mode        TEXT NOT NULL DEFAULT 'audit',     -- audit | idle
     provider    TEXT,
     model       TEXT,
     cursor_from TEXT,
     cursor_to   TEXT,
     n_total     INTEGER DEFAULT 0,
     n_faithful  INTEGER DEFAULT 0,
     n_unfaithful INTEGER DEFAULT 0,
     n_needs_review INTEGER DEFAULT 0,
     n_applied   INTEGER DEFAULT 0,
     note        TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS dream_proposal (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     run_id      INTEGER NOT NULL,
     summary_id  TEXT NOT NULL,
     kind        TEXT NOT NULL,                     -- rewrite | missing_fact | relink | promote
     verdict     TEXT,                              -- faithful | unfaithful | uncertain | needsReview
     risk        TEXT NOT NULL DEFAULT 'high',      -- low | high
     source_quote TEXT,
     quote_ok    INTEGER NOT NULL DEFAULT 0,
     payload     TEXT,                              -- JSON：rewrite / missing_critical / claims …
     status      TEXT NOT NULL DEFAULT 'pending',   -- pending | accepted | rejected | applied
     created_at  TEXT NOT NULL,
     decided_at  TEXT,
     applied_at  TEXT,
     decided_by  TEXT,
     note        TEXT,
     UNIQUE(run_id, summary_id, kind)
   )`,
  `CREATE TABLE IF NOT EXISTS summary_version (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     summary_id  TEXT NOT NULL,
     version     INTEGER NOT NULL,
     text        TEXT NOT NULL,
     reason      TEXT,
     run_id      INTEGER,
     created_at  TEXT NOT NULL,
     UNIQUE(summary_id, version)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_dream_proposal_status ON dream_proposal(status, risk)`,
  `CREATE INDEX IF NOT EXISTS idx_dream_proposal_summary ON dream_proposal(summary_id)`,
  `CREATE INDEX IF NOT EXISTS idx_summary_version_summary ON summary_version(summary_id, version)`,
]

const nowIso = () => new Date().toISOString()

export function openDreamStore(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')

  const store = {
    db,
    migrate() {
      for (const sql of DDL) db.exec(sql)
      return DDL.length
    },

    createRun({ mode = 'audit', provider = null, model = null, cursorFrom = null } = {}) {
      const info = db
        .prepare(
          `INSERT INTO dream_run (started_at, status, mode, provider, model, cursor_from)
           VALUES (?, 'running', ?, ?, ?, ?)`,
        )
        .run(nowIso(), mode, provider, model, cursorFrom)
      return Number(info.lastInsertRowid)
    },

    finishRun(runId, { status = 'done', cursorTo = null, stats = {}, note = null } = {}) {
      db.prepare(
        `UPDATE dream_run SET finished_at=?, status=?, cursor_to=?,
           n_total=?, n_faithful=?, n_unfaithful=?, n_needs_review=?, n_applied=?, note=?
         WHERE id=?`,
      ).run(
        nowIso(),
        status,
        cursorTo,
        stats.total ?? 0,
        stats.faithful ?? 0,
        stats.unfaithful ?? 0,
        stats.needsReview ?? 0,
        stats.applied ?? 0,
        note,
        runId,
      )
    },

    /** 提案入库；quote_ok=false 一律 risk=high。返回 proposal id（重复则返回已有 id）。 */
    addProposal({
      runId,
      summaryId,
      kind,
      verdict = null,
      sourceQuote = null,
      quoteOk = false,
      payload = null,
      risk = null,
      note = null,
    }) {
      const finalRisk = risk ?? (quoteOk ? 'low' : 'high')
      const info = db
        .prepare(
          `INSERT OR IGNORE INTO dream_proposal
             (run_id, summary_id, kind, verdict, risk, source_quote, quote_ok, payload, status, created_at, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        )
        .run(
          runId,
          summaryId,
          kind,
          verdict,
          finalRisk,
          sourceQuote,
          quoteOk ? 1 : 0,
          payload == null ? null : JSON.stringify(payload),
          nowIso(),
          note,
        )
      if (info.changes) return Number(info.lastInsertRowid)
      const row = db
        .prepare(`SELECT id FROM dream_proposal WHERE run_id=? AND summary_id=? AND kind=?`)
        .get(runId, summaryId, kind)
      return row ? Number(row.id) : null
    },

    listPending({ risk = null, limit = 50 } = {}) {
      const sql = risk
        ? `SELECT * FROM dream_proposal WHERE status='pending' AND risk=? ORDER BY id LIMIT ?`
        : `SELECT * FROM dream_proposal WHERE status='pending' ORDER BY risk DESC, id LIMIT ?`
      const rows = risk ? db.prepare(sql).all(risk, limit) : db.prepare(sql).all(limit)
      return rows.map((r) => ({ ...r, payload: r.payload ? JSON.parse(r.payload) : null }))
    },

    decide(proposalId, { status, by = 'human', note = null }) {
      if (!['accepted', 'rejected', 'applied'].includes(status)) throw new Error(`非法状态: ${status}`)
      db.prepare(`UPDATE dream_proposal SET status=?, decided_at=?, decided_by=?, note=COALESCE(?, note) WHERE id=?`).run(
        status,
        nowIso(),
        by,
        note,
        proposalId,
      )
    },

    /** 应用一条 rewrite 提案：旧文本进 summary_version，再改 summary.text。 */
    applyRewrite(proposalId, { by = 'human' } = {}) {
      const p = db.prepare(`SELECT * FROM dream_proposal WHERE id=?`).get(proposalId)
      if (!p) throw new Error(`proposal ${proposalId} 不存在`)
      if (p.kind !== 'rewrite') throw new Error(`proposal ${proposalId} 不是 rewrite`)
      if (p.status === 'applied') return { applied: false, reason: 'already-applied' }
      const payload = p.payload ? JSON.parse(p.payload) : {}
      const nextText = String(payload.rewrite || '').trim()
      if (!nextText) throw new Error('payload.rewrite 为空')

      const row = db.prepare(`SELECT id, text FROM summary WHERE id=?`).get(p.summary_id)
      if (!row) throw new Error(`summary ${p.summary_id} 不存在`)

      let maxV = db.prepare(`SELECT COALESCE(MAX(version),0) AS v FROM summary_version WHERE summary_id=?`).get(row.id).v
      // version 1 = 原始文本（首次改写时补记），此后按序递增
      if (maxV === 0) {
        db.prepare(
          `INSERT INTO summary_version (summary_id, version, text, reason, run_id, created_at)
           VALUES (?, 1, ?, 'original', ?, ?)`,
        ).run(row.id, row.text, p.run_id, nowIso())
        maxV = 1
      }
      const newV = maxV + 1
      db.prepare(
        `INSERT INTO summary_version (summary_id, version, text, reason, run_id, created_at)
         VALUES (?, ?, ?, 'dream-rewrite', ?, ?)`,
      ).run(row.id, newV, nextText, p.run_id, nowIso())
      db.prepare(`UPDATE summary SET text=? WHERE id=?`).run(nextText, row.id)
      db.prepare(
        `UPDATE dream_proposal SET status='applied', decided_at=?, decided_by=?, applied_at=? WHERE id=?`,
      ).run(nowIso(), by, nowIso(), proposalId)
      return { applied: true, summaryId: row.id, version: newV, before: row.text, after: nextText }
    },

    /** 回滚到某一版（默认最新存档的上一版）。 */
    rollback(summaryId, { toVersion = null } = {}) {
      const rows = db
        .prepare(`SELECT * FROM summary_version WHERE summary_id=? ORDER BY version`)
        .all(summaryId)
      if (!rows.length) throw new Error(`summary ${summaryId} 没有版本记录`)
      const target = toVersion == null ? rows[rows.length - 1] : rows.find((r) => r.version === toVersion)
      if (!target) throw new Error(`version ${toVersion} 不存在`)
      const cur = db.prepare(`SELECT text FROM summary WHERE id=?`).get(summaryId)
      const maxV = rows[rows.length - 1].version
      db.prepare(
        `INSERT INTO summary_version (summary_id, version, text, reason, run_id, created_at)
         VALUES (?, ?, ?, 'rollback', NULL, ?)`,
      ).run(summaryId, maxV + 1, target.text, nowIso())
      db.prepare(`UPDATE summary SET text=? WHERE id=?`).run(target.text, summaryId)
      return { summaryId, from: cur?.text, to: target.text, restoredVersion: target.version }
    },

    stats() {
      const one = (sql, ...a) => db.prepare(sql).get(...a)
      return {
        runs: one(`SELECT COUNT(*) AS n FROM dream_run`).n,
        proposals: one(`SELECT COUNT(*) AS n FROM dream_proposal`).n,
        pending: one(`SELECT COUNT(*) AS n FROM dream_proposal WHERE status='pending'`).n,
        highRisk: one(`SELECT COUNT(*) AS n FROM dream_proposal WHERE status='pending' AND risk='high'`).n,
        versions: one(`SELECT COUNT(*) AS n FROM summary_version`).n,
      }
    },
  }
  return store
}

// ---------------------------------------------------------------- selftest
if (process.argv.includes('--selftest')) {
  const { rmSync, mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'dream-store-'))
  const path = join(dir, 'test.db')
  const { DatabaseSync: DS } = await import('node:sqlite')
  const seed = new DS(path)
  seed.exec(`CREATE TABLE summary (id TEXT PRIMARY KEY, text TEXT); INSERT INTO summary VALUES ('s1','旧摘要')`)
  seed.close()

  const st = openDreamStore(path)
  st.migrate()
  const runId = st.createRun({ provider: 'rules' })
  const p1 = st.addProposal({ runId, summaryId: 's1', kind: 'rewrite', quoteOk: true, payload: { rewrite: '新摘要' } })
  const p2 = st.addProposal({ runId, summaryId: 's1', kind: 'missing_fact', quoteOk: false, payload: { missing: ['x'] } })
  console.log('run', runId, 'p1', p1, 'p2', p2)
  console.log('pending', JSON.stringify(st.listPending()))
  console.log('apply', JSON.stringify(st.applyRewrite(p1)))
  console.log('now', st.db.prepare(`SELECT text FROM summary WHERE id='s1'`).get())
  console.log('rollback', JSON.stringify(st.rollback('s1', { toVersion: 1 })))
  console.log('now', st.db.prepare(`SELECT text FROM summary WHERE id='s1'`).get())
  console.log('stats', JSON.stringify(st.stats()))
  st.finishRun(runId, { stats: { total: 1, needsReview: 1 } })
  st.db.close()
  rmSync(dir, { recursive: true, force: true })
}

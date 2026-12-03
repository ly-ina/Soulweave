#!/usr/bin/env node
/**
 * dream-backfill-kw.mjs —— 给「0 词摘要」按摘要文本补关键词（只补差额，不删存量）。
 *
 * 默认目标：当前一条 kw_link 都没有的 summary。
 * --ids-file=xx.json 可指定一组 summary id（数组）。
 * --replace 才清空目标摘要的旧边重抽；默认只 add missing。
 *
 * 与 ingestTurn 同一顺序：插 link → 重算 df → 算 weight → 按 weight 保留 topk。
 * 不碰 summary.text / frag。
 *
 *   node scripts/dream-backfill-kw.mjs
 *   node scripts/dream-backfill-kw.mjs --apply --topk=8
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, basename, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { createTokenizer } from '../core/tree/terms.mjs'
import { kwWeight, recalibrateKwWeights, kwWeightStats } from '../core/tree/weights.mjs'
import { openDreamStore } from './dream-store.mjs'

const argv = process.argv.slice(2)
const arg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : dflt
}
const flag = (name) => argv.includes(`--${name}`)
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = flag('apply')
const BACKUP = !flag('no-backup')
const REPLACE = flag('replace')
const TOPK = Math.max(1, Number(arg('topk', 8)) || 8)
const IDS_FILE = arg('ids-file', '')

let backupPath = ''
if (APPLY && BACKUP) {
  backupPath = join(
    dirname(DB),
    `${basename(DB, '.db')}.bak-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.db`,
  )
  const bdb = new DatabaseSync(DB)
  bdb.prepare('VACUUM INTO ?').run(backupPath)
  bdb.close()
}

const db = new DatabaseSync(DB)
const N = Number(db.prepare('SELECT COUNT(*) c FROM summary').get()?.c) || 1
const beforeStats = kwWeightStats(db)
const beforeZero = Number(
  db.prepare('SELECT COUNT(*) c FROM summary s WHERE NOT EXISTS (SELECT 1 FROM kw_link l WHERE l.summary_id=s.id)').get()?.c,
) || 0

const ids = IDS_FILE
  ? JSON.parse(readFileSync(IDS_FILE, 'utf8')).map(Number)
  : db
      .prepare('SELECT s.id FROM summary s WHERE NOT EXISTS (SELECT 1 FROM kw_link l WHERE l.summary_id=s.id) ORDER BY s.id')
      .all()
      .map((r) => r.id)

const tok = createTokenizer()
const readText = db.prepare('SELECT text FROM summary WHERE id=?')
const delLinks = db.prepare('DELETE FROM kw_link WHERE summary_id=?')
const insLink = db.prepare('INSERT OR IGNORE INTO kw_link(summary_id,kw_id,tf,weight) VALUES (?,?,?,0)')
const upsertKw = db.prepare('INSERT INTO kw(term,scene,df) VALUES (?,?,0) ON CONFLICT(term,scene) DO NOTHING')
const findKw = db.prepare('SELECT id FROM kw WHERE term=? AND scene=?')
const readDf = db.prepare('SELECT df FROM kw WHERE id=?')
const updDf = db.prepare('UPDATE kw SET df=(SELECT COUNT(*) FROM kw_link WHERE kw_id=kw.id) WHERE id=?')
const updW = db.prepare('UPDATE kw_link SET weight=? WHERE summary_id=? AND kw_id=?')
const delLink = db.prepare('DELETE FROM kw_link WHERE summary_id=? AND kw_id=?')

const plan = []
let skipped = 0
for (const id of ids) {
  const row = readText.get(id)
  if (!row?.text) { skipped++; continue }
  const tf = tok.count(row.text)
  if (!tf || tf.size === 0) { skipped++; continue }
  plan.push({ id, tf })
}
console.log(`库 ${DB}${backupPath ? `\n备份 → ${backupPath}` : ''}`)
console.log(`模式：${APPLY ? 'APPLY' : 'dry-run'}；目标 ${ids.length} 条，可补 ${plan.length}，跳过 ${skipped}；replace=${REPLACE}；topk=${TOPK}`)
console.log(`当前 0 词摘要 ${beforeZero}`)

if (APPLY) {
  const store = openDreamStore(DB)
  const runId = store.createRun({ mode: 'backfill-kw', provider: 'rules' })
  let summaries = 0
  let added = 0
  let pruned = 0
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const p of plan) {
      if (REPLACE) delLinks.run(p.id)
      const existing = new Set(
        db.prepare('SELECT kw_id FROM kw_link WHERE summary_id=?').all(p.id).map((r) => r.kw_id),
      )
      const budget = REPLACE ? TOPK : Math.max(0, TOPK - existing.size)
      if (budget === 0) { summaries++; continue }
      const touched = []
      for (const [term, f] of p.tf) {
        upsertKw.run(term, '')
        const kid = findKw.get(term, '')?.id
        if (!kid || existing.has(kid)) continue
        insLink.run(p.id, kid, f)
        existing.add(kid)
        touched.push(kid)
        added++
      }
      for (const kid of touched) updDf.run(kid)
      const scored = []
      for (const kid of touched) {
        const df = Math.max(1, Number(readDf.get(kid)?.df) || 1)
        const w = kwWeight(p.tf.get(db.prepare('SELECT term FROM kw WHERE id=?').get(kid)?.term) || 1, df, N)
        if (w > 0) {
          updW.run(Number(w.toFixed(4)), p.id, kid)
          scored.push([kid, w])
        } else {
          delLink.run(p.id, kid)
          pruned++
        }
      }
      // 只限制「本次新增」的部分：已有边不动。目标摘要原本 0 词时就是完整 topk。
      scored.sort((a, b) => b[1] - a[1])
      for (const [kid] of scored.slice(budget)) {
        delLink.run(p.id, kid)
        pruned++
      }
      for (const kid of touched) updDf.run(kid)
      summaries++
    }
    // 全局 df + 权重收口（与 ingest 的收尾一致）
    db.prepare('UPDATE kw SET df=(SELECT COUNT(*) FROM kw_link WHERE kw_id=kw.id)').run()
    db.exec('DELETE FROM kw WHERE df=0')
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch {}
    store.finishRun(runId, { status: 'failed', note: String(err?.message || err) })
    throw err
  }
  const cal = recalibrateKwWeights(db)
  const afterStats = kwWeightStats(db)
  const afterZero = Number(
    db.prepare('SELECT COUNT(*) c FROM summary s WHERE NOT EXISTS (SELECT 1 FROM kw_link l WHERE l.summary_id=s.id)').get()?.c,
  ) || 0
  store.finishRun(runId, { status: 'done', stats: { summaries, added, pruned, afterZero } })
  console.log(`已写：补 ${summaries} 条摘要 / ${added} 条边；0 词 ${beforeZero}→${afterZero}`)
  console.log(`权重：${beforeStats.stale}/${beforeStats.total} → ${afterStats.stale}/${afterStats.total}（重标定 ${cal.changed ?? cal.updated ?? '?'}）`)
  console.log(`run=${runId}`)
} else {
  console.log('dry-run：不写库。加 --apply 执行（默认先备份）。')
}
db.close()

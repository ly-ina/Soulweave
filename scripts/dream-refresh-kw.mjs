// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-refresh-kw.mjs —— Dreaming P1 收尾：摘要改过之后，重抽它的关键词。
 *
 * 只动 kw / kw_link 这一层：摘要文本已由 dream-repair 落账（带 summary_version），
 * 这里按新文本重算 tf、重挂词边、再按当前 N/df 全局校准权重。
 * 不碰 frag、不碰 summary.text、不碰 primary_frag。
 *
 *   node scripts/dream-refresh-kw.mjs --dry-run
 *   node scripts/dream-refresh-kw.mjs --apply
 *   node scripts/dream-refresh-kw.mjs --apply --run=3
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createTokenizer } from '../core/tree/terms.mjs'
import { kwWeight, recalibrateKwWeights, kwWeightStats } from '../core/tree/weights.mjs'
import { openDreamStore } from './dream-store.mjs'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = process.argv.includes('--apply')
const RUN = arg('run', null)
const TOPK = Number(arg('topk', 8)) || 8

const db = new DatabaseSync(DB)
const tok = createTokenizer()

const ids = RUN
  ? db.prepare("SELECT DISTINCT summary_id AS id FROM dream_proposal WHERE status='applied' AND run_id=? AND summary_id IS NOT NULL").all(Number(RUN))
  : db.prepare("SELECT DISTINCT summary_id AS id FROM dream_proposal WHERE status='applied' AND summary_id IS NOT NULL").all()

const oldStats = kwWeightStats(db)
console.log(`待重抽关键词 ${ids.length} 条${APPLY ? '' : '（dry-run，不写库）'}；权重漂移 ${oldStats.stale}/${oldStats.total}`)

const N = Number(db.prepare('SELECT COUNT(*) AS n FROM summary').get()?.n) || 1
const upsertKw = db.prepare('INSERT INTO kw(term,scene,df) VALUES (?,?,0) ON CONFLICT(term,scene) DO NOTHING')
const findKw = db.prepare('SELECT id FROM kw WHERE term = ? AND scene = ?')
const insLink = db.prepare('INSERT OR REPLACE INTO kw_link(summary_id,kw_id,tf,weight) VALUES (?,?,?,1)')
const delLinks = db.prepare('DELETE FROM kw_link WHERE summary_id=?')
const updDf = db.prepare('UPDATE kw SET df=(SELECT COUNT(*) FROM kw_link WHERE kw_id=kw.id) WHERE id=?')
const readDf = db.prepare('SELECT df FROM kw WHERE id=?')
const updW = db.prepare('UPDATE kw_link SET weight=? WHERE summary_id=? AND kw_id=?')
const delLink = db.prepare('DELETE FROM kw_link WHERE summary_id=? AND kw_id=?')

let changed = 0
let words = 0
const store = APPLY ? openDreamStore(DB) : null
const runId = store ? store.createRun({ mode: 'relink', provider: 'rules' }) : null
if (APPLY) db.exec('BEGIN IMMEDIATE')
try {
  for (const { id } of ids) {
    const row = db.prepare('SELECT text FROM summary WHERE id=?').get(id)
    if (!row) continue
    const tf = tok.count(row.text)
    if (!tf || tf.size === 0) continue
    if (!APPLY) { changed++; words += tf.size; continue }
    delLinks.run(id)
    const touched = []
    for (const [term, f] of tf) {
      upsertKw.run(term, '')
      const kid = findKw.get(term, '')?.id
      if (!kid) continue
      insLink.run(id, kid, f)
      touched.push([kid, f])
    }
    const scored = []
    for (const [kid, f] of touched) {
      updDf.run(kid)
      const df = Math.max(1, Number(readDf.get(kid)?.df) || 1)
      const w = kwWeight(f, df, N)
      if (w > 0) { updW.run(Number(w.toFixed(4)), id, kid); scored.push([kid, w]) }
      else delLink.run(id, kid)
    }
    scored.sort((a, b) => b[1] - a[1])
    for (const [kid] of scored.slice(TOPK)) delLink.run(id, kid)
    for (const [kid] of touched) updDf.run(kid)
    // 修剪后按最终 df 重算保留边（与 ingestTurn 同一顺序）
    for (const r of db.prepare("SELECT l.kw_id, l.tf, k.df FROM kw_link l JOIN kw k ON k.id=l.kw_id WHERE l.summary_id=?").all(id)) {
      updW.run(Number(kwWeight(r.tf, r.df, N).toFixed(4)), id, r.kw_id)
    }
    changed++
    words += scored.length
  }
  if (APPLY) db.exec('COMMIT')
} catch (e) {
  if (APPLY) { try { db.exec('ROLLBACK') } catch {} }
  throw e
}

if (APPLY) {
  const rec = recalibrateKwWeights(db)
  const stats = kwWeightStats(db)
  store.finishRun(runId, { stats: { total: changed, applied: changed, needsReview: stats.stale }, note: `kw refresh + recalibrate ${JSON.stringify(rec)}` })
  store.db.close()
  console.log(`已重抽 ${changed} 条，词边 ${words} 条；全局校准`, JSON.stringify(rec), `；复核 ${JSON.stringify(stats)}；run=${runId}`)
} else {
  console.log(`可重抽 ${changed} 条，词边约 ${words} 条`)
}
db.close()

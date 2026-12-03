#!/usr/bin/env node
/**
 * dream-frag-kw.mjs —— 从原文 frag 给摘要补「差额关键词」。
 *
 * 动机：摘要只是定位器，关键词却只从摘要文本长；原文里有、摘要里没有的词
 * （如查询里的「搬家」/「托运」）永远进不了词图。这里按摘要聚合其 frag，
 * 抽 tf，排除已有词，只补 top-K 个，再全局重算 df/权重。
 *
 * 只改 kw / kw_link，不改 summary / frag。默认 dry-run；--apply 先备份。
 *
 *   node scripts/dream-frag-kw.mjs --topk=3
 *   node scripts/dream-frag-kw.mjs --db=E:/tmp/copy.db --apply --no-backup --topk=3
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, basename, join } from 'node:path'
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
const TOPK = Math.max(1, Number(arg('topk', 3)) || 3)
const MAX_TF = Math.max(1, Number(arg('max-tf', 2)) || 2)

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
const beforeLinks = Number(db.prepare('SELECT COUNT(*) c FROM kw_link').get()?.c) || 0
const tok = createTokenizer()

// 摘要 → 原文文本
const fragBySid = new Map()
for (const r of db.prepare('SELECT fs.summary_id AS sid, f.text AS text FROM frag_summary fs JOIN frag f ON f.id=fs.frag_id').all()) {
  fragBySid.set(r.sid, (fragBySid.get(r.sid) || '') + '\n' + r.text)
}

const existing = new Map()
for (const r of db.prepare('SELECT l.summary_id sid, k.term term FROM kw_link l JOIN kw k ON k.id=l.kw_id').all()) {
  if (!existing.has(r.sid)) existing.set(r.sid, new Set())
  existing.get(r.sid).add(r.term)
}

// 第一遍：每摘要 tf + 全局 df（以摘要为单位）
const tfBySid = new Map()
const df = new Map()
for (const [sid, text] of fragBySid) {
  const tf = tok.count(text)
  tfBySid.set(sid, tf)
  for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1)
}

const plans = []
let skippedNoFrag = 0
for (const s of db.prepare('SELECT id, text FROM summary').all()) {
  const tf = tfBySid.get(s.id)
  if (!tf) { skippedNoFrag++; continue }
  const have = existing.get(s.id) || new Set()
  const scored = []
  for (const [term, f] of tf) {
    if (have.has(term)) continue
    const w = kwWeight(Math.min(f, MAX_TF), df.get(term) || 1, N)
    if (w > 0) scored.push([term, Math.min(f, MAX_TF), w])
  }
  scored.sort((a, b) => b[2] - a[2])
  if (scored.length) plans.push({ id: s.id, picked: scored.slice(0, TOPK) })
}

console.log(`库 ${DB}${backupPath ? `\n备份 → ${backupPath}` : ''}`)
console.log(`模式：${APPLY ? 'APPLY' : 'dry-run'}；topk=${TOPK}；摘要 ${N}，可补 ${plans.length}，无原文 ${skippedNoFrag}`)
console.log(`样例：${plans.slice(0, 5).map((p) => `${p.id}→${p.picked.map((x) => x[0]).join('/')}`).join(' | ')}`)

if (APPLY) {
  const store = openDreamStore(DB)
  const runId = store.createRun({ mode: 'frag-kw', provider: 'rules' })
  const upsertKw = db.prepare('INSERT INTO kw(term,scene,df) VALUES (?,?,0) ON CONFLICT(term,scene) DO NOTHING')
  const findKw = db.prepare('SELECT id FROM kw WHERE term=? AND scene=?')
  const insLink = db.prepare('INSERT OR IGNORE INTO kw_link(summary_id,kw_id,tf,weight) VALUES (?,?,?,0)')
  let added = 0
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const p of plans) {
      for (const [term, tf] of p.picked) {
        upsertKw.run(term, '')
        const kid = findKw.get(term, '')?.id
        if (!kid) continue
        insLink.run(p.id, kid, tf)
        added++
      }
    }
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
  const afterLinks = Number(db.prepare('SELECT COUNT(*) c FROM kw_link').get()?.c) || 0
  store.finishRun(runId, { status: 'done', stats: { added, afterLinks, weight: afterStats } })
  console.log(`已写：补 ${added} 条边；${beforeLinks}→${afterLinks}`)
  console.log(`权重：${beforeStats.stale}/${beforeStats.total} → ${afterStats.stale}/${afterStats.total}（重标定 ${cal.changed ?? '?'}）`)
  console.log(`run=${runId}`)
} else {
  console.log('dry-run：不写库。加 --apply 执行（默认先备份）。')
}
db.close()

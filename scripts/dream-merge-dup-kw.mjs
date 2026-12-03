#!/usr/bin/env node
/**
 * dream-merge-dup-kw.mjs —— 把「引号词」并进干净同名，按摘要级去重。
 *
 * 和 dream-normalize-kw 的区别：那个按词面合并，会把引号边整块并进干净词，
 * 让干净词凭空多出 tf=6 的边（2026-11-30 实测金标被挤掉）。这里按边判断：
 *
 *   - 同一条摘要上干净边已存在     → 引号边是纯重复，直接删（不改排序）
 *   - 同一条摘要上只有引号边       → 并进干净词，tf 取 min(原 tf, --cap-tf=1)
 *   - 干净同名只在别的 scene       → 引号词改名（保留自己的 scene），tf 同样封顶
 *
 * 默认 dry-run；--apply 先 VACUUM INTO 备份。写完重算 df + 全局权重。
 *
 *   node scripts/dream-merge-dup-kw.mjs
 *   node scripts/dream-merge-dup-kw.mjs --db=E:/tmp/copy.db --apply --cap-tf=1
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, basename, join } from 'node:path'
import { kwWeightStats, recalibrateKwWeights } from '../core/tree/weights.mjs'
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
const CAP_TF = Math.max(0, Number(arg('cap-tf', 1)) || 0)
const SHOW = Math.max(0, Number(arg('show', 8)) || 0)
const GATE = flag('gate')
const DROP_ONLY = flag('drop-only')
const MIN_CLEAN_DF = Math.max(0, Number(arg('min-clean-df', 0)) || 0)
const LOWER_ASCII = !flag('no-lower')
const gateOk = (t) => /^[\u3400-\u9fff]{2,}$/.test(t) || /^[a-zA-Z][a-zA-Z0-9_.\-:]{2,}$/.test(t)

function unwrapTerm(t) {
  let s = String(t || '').trim()
  for (let i = 0; i < 3; i++) {
    const next = s.replace(/^["'“”‘’「」『』\[\]【】()（）]+|["'“”‘’「」『』\[\]【】()（）]+$/g, '').trim()
    if (next === s) break
    s = next
  }
  // 分词器对纯 ASCII 一律小写；词面归一化必须跟它同口径，否则「干净同名」判不出来
  if (LOWER_ASCII && /^[\x20-\x7e]+$/.test(s)) s = s.toLowerCase()
  return s
}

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
const beforeStats = kwWeightStats(db)
const beforeTerms = Number(db.prepare('SELECT COUNT(*) c FROM kw').get()?.c) || 0
const beforeLinks = Number(db.prepare('SELECT COUNT(*) c FROM kw_link').get()?.c) || 0

const rows = db.prepare('SELECT id, term, scene, df FROM kw').all()
const byTerm = new Map()
for (const r of rows) {
  if (!byTerm.has(r.term)) byTerm.set(r.term, [])
  byTerm.get(r.term).push(r)
}
const linkStmt = db.prepare('SELECT summary_id, tf FROM kw_link WHERE kw_id=?')
const linksOf = (id) => linkStmt.all(id)

const plans = [] // {wrapped, clean|null, rename:boolean, links:[{summary_id,tf}]}
for (const w of rows) {
  const u = unwrapTerm(w.term)
  if (u === w.term) continue
  const twins = byTerm.get(u) || []
  if (!twins.length) continue
  if (GATE && !gateOk(u)) continue
  const sameScene = twins.find((t) => t.scene === w.scene) || null
  if (MIN_CLEAN_DF > 0 && (!sameScene || Number(sameScene.df) < MIN_CLEAN_DF)) continue
  plans.push({ wrapped: w, clean: sameScene, rename: !sameScene, dropOnly: DROP_ONLY, links: linksOf(w.id) })
}

let dedupeEdges = 0
let mergedEdges = 0
let renamedTerms = 0
let droppedTerms = 0
let touchedSummaries = new Set()
for (const p of plans) {
  if (p.rename) {
    renamedTerms++
    mergedEdges += p.links.length
    for (const l of p.links) touchedSummaries.add(l.summary_id)
    continue
  }
  const cleanSet = new Set(linksOf(p.clean.id).map((l) => l.summary_id))
  for (const l of p.links) {
    touchedSummaries.add(l.summary_id)
    if (cleanSet.has(l.summary_id)) dedupeEdges++
    else mergedEdges++
  }
  if (!p.links.length) droppedTerms++
}

console.log(`库 ${DB}${backupPath ? `\n备份 → ${backupPath}` : ''}`)
console.log(`模式：${APPLY ? 'APPLY' : 'dry-run'}；cap-tf=${CAP_TF}；gate=${GATE}；drop-only=${DROP_ONLY}`)
console.log(
  `引号词有干净同名 ${plans.length} 个；同 scene 合并 ${plans.filter((p) => !p.rename).length}，改名保留 scene ${renamedTerms}`,
)
console.log(`边：纯重复删除 ${dedupeEdges}，净并进 ${mergedEdges}；涉及摘要 ${touchedSummaries.size}`)
console.log(
  `样例：${plans
    .slice(0, SHOW)
    .map((p) => `${p.wrapped.term}${p.rename ? `→${unwrapTerm(p.wrapped.term)}(改名)` : `→${p.clean.term}`}`)
    .join(' · ')}`,
)

if (APPLY) {
  const store = openDreamStore(DB)
  const runId = store.createRun({ mode: 'merge-dup-kw', provider: 'rules' })
  const findKw = db.prepare('SELECT id, df FROM kw WHERE term=? AND scene=?')
  const insLink = db.prepare(
    `INSERT INTO kw_link(summary_id,kw_id,tf,weight) VALUES (?,?,?,0)
     ON CONFLICT(summary_id,kw_id) DO UPDATE SET tf=MAX(tf, excluded.tf)`,
  )
  const delLink = db.prepare('DELETE FROM kw_link WHERE summary_id=? AND kw_id=?')
  const delLinksOf = db.prepare('DELETE FROM kw_link WHERE kw_id=?')
  const delKw = db.prepare('DELETE FROM kw WHERE id=?')
  const updTerm = db.prepare('UPDATE kw SET term=? WHERE id=?')
  let deduped = 0
  let merged = 0
  let renamed = 0
  try {
    db.exec('BEGIN IMMEDIATE')
    for (const p of plans) {
      const cap = (v) => Math.max(1, CAP_TF > 0 ? Math.min(CAP_TF, Number(v) || 1) : Number(v) || 1)
      if (p.dropOnly) {
        delLinksOf.run(p.wrapped.id)
        delKw.run(p.wrapped.id)
        deduped += p.links.length
        continue
      }
      if (p.rename) {
        // 别的 scene 有同名：改名后 (term,scene) 仍然唯一；边保留，tf 封顶
        updTerm.run(unwrapTerm(p.wrapped.term), p.wrapped.id)
        db.prepare('UPDATE kw_link SET tf=? WHERE kw_id=?').run(cap(1), p.wrapped.id)
        renamed++
        continue
      }
      for (const l of p.links) {
        const exists = db.prepare('SELECT 1 x FROM kw_link WHERE summary_id=? AND kw_id=?').get(l.summary_id, p.clean.id)
        if (exists) {
          delLink.run(l.summary_id, p.wrapped.id)
          deduped++
        } else {
          insLink.run(l.summary_id, p.clean.id, cap(l.tf))
          delLink.run(l.summary_id, p.wrapped.id)
          merged++
        }
      }
      delLinksOf.run(p.wrapped.id)
      delKw.run(p.wrapped.id)
    }
    // df 以实际边重算；清掉空词
    db.prepare('UPDATE kw SET df=(SELECT COUNT(*) FROM kw_link WHERE kw_id=kw.id)').run()
    db.exec('DELETE FROM kw WHERE df = 0')
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch {}
    store.finishRun(runId, { status: 'failed', note: String(err?.message || err) })
    throw err
  }
  const cal = recalibrateKwWeights(db)
  const afterStats = kwWeightStats(db)
  const afterTerms = Number(db.prepare('SELECT COUNT(*) c FROM kw').get()?.c) || 0
  const afterLinks = Number(db.prepare('SELECT COUNT(*) c FROM kw_link').get()?.c) || 0
  store.finishRun(runId, {
    status: 'done',
    stats: { deduped, merged, renamed, afterTerms, afterLinks, weight: afterStats },
  })
  console.log(`已写：删重复边 ${deduped}，净并入 ${merged}，改名 ${renamed}`)
  console.log(`词 ${beforeTerms}→${afterTerms}，边 ${beforeLinks}→${afterLinks}`)
  console.log(`权重：${beforeStats.stale}/${beforeStats.total} → ${afterStats.stale}/${afterStats.total}（重标定 ${cal.updated}）`)
  console.log(`run=${runId}`)
} else {
  console.log('dry-run：不写库。加 --apply 执行（默认先备份）。')
}
db.close()

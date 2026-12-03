#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-normalize-kw.mjs —— 关键词层第 1 层修复：把不可达的词拉回可达。
 *
 * 背景（2026-11-30 体检）：15,559 个 kw 里 5,388 个是带引号/括号的形态
 * （`"插件状态"`、`["@我"`），分词器只产出干净小写词，这些词永远匹配不到；
 * 其中 3,510 个拆开后没有同名干净词——它们关联的摘要当前等于没有关键词。
 * 这不是垃圾词该删，是**归一化缺口**。
 *
 * 做法（只动 kw / kw_link，不碰 summary / frag）：
 *   1. 词面归一化：去首尾引号括号空白、ASCII 小写；按 (term, scene) 分组合并；
 *   2. 合并时 kw_link 的 tf 相加，重复边并成一条；
 *   3. 重算全部 kw.df；按当前 N/df 重标定 kw_link.weight。
 *
 * 用法：
 *   node scripts/dream-normalize-kw.mjs                 # dry-run（默认）
 *   node scripts/dream-normalize-kw.mjs --apply         # 先 VACUUM INTO 备份再写
 *   node scripts/dream-normalize-kw.mjs --apply --no-backup
 *   node scripts/dream-normalize-kw.mjs --db=C:/... --show=10
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { dirname, basename, join } from 'node:path'
import { recalibrateKwWeights, kwWeightStats, kwWeight } from '../core/tree/weights.mjs'
import { openDreamStore } from './dream-store.mjs'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const flag = (name) => process.argv.includes(`--${name}`)
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = flag('apply')
const BACKUP = !flag('no-backup')
const SHOW = Math.max(0, Number(arg('show', 8)))

if (!existsSync(DB)) {
  console.error(`找不到库：${DB}`)
  process.exit(2)
}

/** 词面归一化：只做「分词器能产出」的形态，不做语义改写。 */
export function normalizeTerm(raw) {
  let s = String(raw || '').trim()
  // 反复剥掉包裹的引号/括号（memprobe 可能写 ["词"] 这种两层）
  for (let i = 0; i < 4; i++) {
    const next = s.replace(/^[\s"'[{(（【「]+/, '').replace(/[\s"'\]})）】」]+$/, '').trim()
    if (next === s) break
    s = next
  }
  s = s.replace(/\s+/g, ' ')
  if (/^[\x20-\x7e]+$/.test(s)) s = s.toLowerCase()
  return s
}

const backupPath = join(
  dirname(DB),
  `${basename(DB, '.db')}.bak-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.db`,
)
if (APPLY && BACKUP) {
  const bdb = new DatabaseSync(DB)
  bdb.prepare('VACUUM INTO ?').run(backupPath)
  bdb.close()
  console.log(`备份 → ${backupPath}`)
}

const db = new DatabaseSync(DB)
const N = Number(db.prepare('SELECT COUNT(*) c FROM summary').get()?.c) || 1
const beforeStats = kwWeightStats(db)
const rows = db
  .prepare(
    `SELECT k.id, k.term, k.scene, k.df,
            (SELECT COUNT(*) FROM kw_link l WHERE l.kw_id = k.id) AS links
     FROM kw k`,
  )
  .all()
const beforeTerms = rows.length
const beforeLinks = Number(db.prepare('SELECT COUNT(*) c FROM kw_link').get()?.c) || 0
// 归一化后已经有干净同名的词 = 改名合并；没有的 = 新打通
const termSet = new Set(rows.map((r) => r.term))

// 分组：归一化词 + scene
const groups = new Map()
let changedTerms = 0
for (const r of rows) {
  const norm = normalizeTerm(r.term)
  if (norm !== r.term) changedTerms++
  const key = `${norm}\u0000${r.scene}`
  if (!groups.has(key)) groups.set(key, { norm, scene: r.scene, members: [] })
  groups.get(key).members.push(r)
}

const plans = []
for (const g of groups.values()) {
  if (!g.norm) {
    plans.push({ type: 'drop', group: g, survivor: null })
    continue
  }
  // 优先留原名就是归一化词的那条；否则留关联边最多的（同数取小 id）
  const exact = g.members.find((m) => m.term === g.norm)
  const survivor =
    exact ||
    [...g.members].sort((a, b) => Number(b.links) - Number(a.links) || Number(a.id) - Number(b.id))[0]
  const others = g.members.filter((m) => m.id !== survivor.id)
  if (others.length || survivor.term !== g.norm) {
    plans.push({ type: 'merge', group: g, survivor, others })
  }
}

// --no-new：只合并到已有的干净同名词，不把「只有引号形态」的词新打通。
// 用来隔离「新打通」对召回的影响（2026-11-30 实测新打通的边会挤掉金标）。
const NO_NEW = flag('no-new')
// --new-only：反过来——只把没有干净同名的词新打通，不并入已有词。
const NEW_ONLY = flag('new-only')
// --gate：只归一化「高精度词面」——中文 ≥2 字或英文 ≥3 字符，排除纯数字/
// 标点/停用词。用来验证「不是归一化错，是放得太粗」。
const GATE = flag('gate')
const CAP_TF = Math.max(0, Number(arg('cap-tf', 0)) || 0)
const gateOk = (norm) =>
  /^[\u3400-\u9fff]{2,}$/.test(norm) || /^[a-z][a-z0-9_.\-:]{2,}$/.test(norm)
const mergePlans = plans.filter(
  (p) =>
    p.type === 'merge' &&
    !(NO_NEW && !termSet.has(p.group.norm)) &&
    !(NEW_ONLY && termSet.has(p.group.norm)) &&
    (!GATE || gateOk(p.group.norm)),
)
const dropPlans = plans.filter((p) => p.type === 'drop')
const linksMoved = mergePlans.reduce((a, p) => a + p.others.reduce((x, m) => x + Number(m.links), 0), 0)
const linksDropped = dropPlans.reduce((a, p) => a + p.group.members.reduce((x, m) => x + Number(m.links), 0), 0)
const summariesTouched = new Set()
for (const p of mergePlans) {
  if (p.survivor.term !== p.group.norm) {
    for (const r of db.prepare('SELECT summary_id FROM kw_link WHERE kw_id=?').all(p.survivor.id)) summariesTouched.add(r.summary_id)
  }
  for (const m of p.others) {
    for (const r of db.prepare('SELECT summary_id FROM kw_link WHERE kw_id=?').all(m.id)) summariesTouched.add(r.summary_id)
  }
}

console.log(`模式：${APPLY ? 'APPLY' : 'dry-run'}`)
console.log(
  `词 ${beforeTerms} / 边 ${beforeLinks}；需归一化 ${changedTerms} 个词面，合并组 ${mergePlans.length}，清空组 ${dropPlans.length}`,
)
console.log(`预计迁移边 ${linksMoved}，丢弃空词边 ${linksDropped}，涉及摘要 ${summariesTouched.size}`)
console.log(
  `样例：${mergePlans
    .slice(0, SHOW)
    .map((p) => `${p.survivor.term}${p.survivor.term !== p.group.norm ? `→${p.group.norm}` : ''}${p.others.length ? `(+${p.others.length})` : ''}`)
    .join(' · ')}`,
)
if (dropPlans.length) console.log(`空词样例：${dropPlans.slice(0, SHOW).map((p) => p.group.members.map((m) => m.term).join('/')).join(' · ')}`)

if (APPLY) {
  const store = openDreamStore(DB)
  const runId = store.createRun({ mode: 'normalize-kw', provider: 'rules' })
  const tx = db.prepare('BEGIN IMMEDIATE')
  const insLink = db.prepare(
    `INSERT INTO kw_link(summary_id, kw_id, tf, weight) VALUES (?,?,?,0)
     ON CONFLICT(summary_id, kw_id) DO UPDATE SET tf = MAX(tf, excluded.tf)`,
  )
  const delLinksOf = db.prepare('DELETE FROM kw_link WHERE kw_id=?')
  const delKw = db.prepare('DELETE FROM kw WHERE id=?')
  const updTerm = db.prepare('UPDATE kw SET term=?, df=(SELECT COUNT(*) FROM kw_link WHERE kw_id=kw.id) WHERE id=?')
  let merged = 0
  let dropped = 0
  try {
    tx.run()
    for (const p of [...mergePlans, ...dropPlans]) {
      if (p.type === 'drop') {
        for (const m of p.group.members) {
          delLinksOf.run(m.id)
          delKw.run(m.id)
          dropped++
        }
        continue
      }
      // 只有引号形态、没有干净同名的词是「新打通」的边：它的 tf 来自
      // memprobe 的评分口径（常见固定 6），不是词频。直接沿用会让这些边
      // 以 6 倍压过正常词频边（2026-11-30 实测：gold real 88%→75%）。
      // 新打通的一律先按 tf=1 进矩阵；有干净同名的才保留原 tf。
      const isNewTerm = !termSet.has(p.group.norm)
      const fixTf = (v) => {
        const n = Math.max(1, Number(v) || 1)
        return CAP_TF > 0 ? Math.min(CAP_TF, n) : n
      }
      if (isNewTerm) db.prepare('UPDATE kw_link SET tf=1 WHERE kw_id=?').run(p.survivor.id)
      for (const m of p.others) {
        for (const l of db.prepare('SELECT summary_id, tf FROM kw_link WHERE kw_id=?').all(m.id)) {
          insLink.run(l.summary_id, p.survivor.id, isNewTerm ? 1 : fixTf(l.tf))
        }
        delLinksOf.run(m.id)
        delKw.run(m.id)
        merged++
      }
      updTerm.run(p.group.norm, p.survivor.id)
    }
    // 全部 kw.df 以 kw_link 实际行数重算；孤立词删掉（没有边就没有检索价值）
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
  const beforeZero = Number(
    db.prepare('SELECT COUNT(*) c FROM summary s WHERE NOT EXISTS (SELECT 1 FROM kw_link l WHERE l.summary_id=s.id)').get()?.c,
  ) || 0
  store.finishRun(runId, {
    status: 'done',
    stats: { merged, dropped, afterTerms, afterLinks, linksMoved, linksDropped, weight: afterStats },
  })
  console.log(`已写：合并 ${merged}，丢弃 ${dropped}；词 ${beforeTerms}→${afterTerms}，边 ${beforeLinks}→${afterLinks}`)
  console.log(`权重：${beforeStats.stale}/${beforeStats.total} → ${afterStats.stale}/${afterStats.total}（重标定 ${cal.updated}）`)
  console.log(`run=${runId}；0 词摘要当前 ${beforeZero}`)
} else {
  console.log('dry-run：不写库。加 --apply 执行（默认先备份）。')
}
db.close()

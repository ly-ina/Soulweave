// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-repair.mjs —— Dreaming 第一次真写：修结构缺陷（不调模型）。
 *
 * 只做一件事：把「结构哨兵」判为缺陷的摘要，用当前 extractiveSummary 从它
 * 关联的 frag 重新抽一遍，通过校验后落账——旧文本进 summary_version，可回滚。
 *
 * 校验（任一不过就跳过，绝不硬写）：
 *   1. 新摘要非空、长度 ≤ SUMMARY_MAX
 *   2. 新摘要不含裸 \r / \t
 *   3. 新摘要正文（去结尾 …）在关联 frag 里逐字可定位
 *
 * 用法：
 *   node scripts/dream-repair.mjs --dry-run            # 只看会改多少条
 *   node scripts/dream-repair.mjs --backup
 *   node scripts/dream-repair.mjs --apply --limit=50
 */
import '../io-node.mjs'
import { copyFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { extractiveSummary, normalizeForSummary, locatableIn, cutAtBoundary, SUMMARY_MAX } from '../core/tree/summary.mjs'
import { openDreamStore } from './dream-store.mjs'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = process.argv.includes('--apply')
const LIMIT = Number(arg('limit', 0)) || 0
const SHOW = Number(arg('show', 3)) || 3

if (process.argv.includes('--backup')) {
  const dest = `${DB}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
  copyFileSync(DB, dest)
  console.log(`备份 ${dest}`)
}

const NARRATION = /^(反思完毕|已写入|写了\s*\d+\s*条|接下来我|让我来)/
const ELL = /(\u2026|\.\.\.)\s*$/

/** 宽松定位：整段命中；或（截断导致尾部不齐时）前 90% 逐字命中。 */
function isLocatable(text, all) {
  return locatableIn(text, all)
}

const read = new DatabaseSync(DB, { readOnly: true })
const rows = read
  .prepare(
    `SELECT s.id, s.text, s.src_len, s.primary_frag_id, f.text AS frag
     FROM summary s LEFT JOIN frag f ON f.id = s.primary_frag_id`,
  )
  .all()
const linkStmt = read.prepare(
  `SELECT f.id, f.role, f.text FROM frag f JOIN frag_summary fs ON fs.frag_id=f.id
   WHERE fs.summary_id=? ORDER BY f.seq, f.idx`,
)

const defects = []
for (const r of rows) {
  const text = String(r.text || '')
  const linked = linkStmt.all(r.id)
  const all = linked.map((x) => x.text).join('\n')
  const body = normalizeForSummary(text.replace(ELL, ''))
  const segs = body.split(/\s*\u2192\s*/).filter(Boolean)
  const locatable = body.length < 8 || isLocatable(text, all)
  const dirty = /\r|\t/.test(text)
  // 过程话开头，或者 `用户 → 已写入…` 这种把助手收尾话接进摘要的
  const noisy = NARRATION.test(text) || /\u2192\s*[^。]{0,8}(反思完毕|已写入|写了\s*\d*\s*条|接下来我|让我来)/.test(text)
  // primary_frag_id 为空但 frag_summary 有链接不算断链——能不能重抽看 linked
  const orphan = r.frag == null && linked.length === 0
  if (!locatable || dirty || noisy || orphan) defects.push({ ...r, linked })
}
read.close()

const targets = LIMIT ? defects.slice(0, LIMIT) : defects
console.log(`结构缺陷 ${defects.length} 条；本次处理 ${targets.length} 条${APPLY ? '' : '（dry-run，不写库）'}`)

const planned = []
const reasons = { unchanged: 0, too_long: 0, still_dirty: 0, not_locatable: 0, no_source: 0 }
for (const r of targets) {
  const msgs = r.linked.map((f) => ({ role: f.role, text: f.text }))
  const all = r.linked.map((f) => f.text).join('\n')
  let next = extractiveSummary(msgs).trim()
  // 兜底：抽取器还带 stripNoise（会摘掉图链/markdown），定位不过就直接用原文前缀当定位器——
  // 摘要的定义是「能逐字指回原文的那一段」，原文前缀永远满足这一点。
  if (next && !isLocatable(next, all)) {
    const userFrag = r.linked.find((f) => f.role === 'user')
    if (userFrag) {
      const raw = normalizeForSummary(userFrag.text).replace(/\s+/g, ' ').trim()
      const cand = cutAtBoundary(raw, SUMMARY_MAX)
      if (isLocatable(cand, all)) next = cand
    }
  }
  const body = normalizeForSummary(next.replace(ELL, ''))
  const segs = body.split(/\s*\u2192\s*/).filter(Boolean)
  const ok =
    next.length > 0 &&
    next.length <= SUMMARY_MAX + 2 &&
    !/\r|\t/.test(next) &&
    isLocatable(next, all) &&
    next !== r.text
  if (!ok) {
    reasons[next === r.text ? 'unchanged' : next.length > SUMMARY_MAX + 2 ? 'too_long' : /\r|\t/.test(next) ? 'still_dirty' : 'not_locatable']++
    continue
  }
  planned.push({ id: r.id, before: r.text, after: next })
}

console.log(`校验通过可修 ${planned.length} 条`, JSON.stringify(reasons))
for (const p of planned.slice(0, SHOW)) {
  console.log(`- ${p.id}\n  旧: ${p.before.slice(0, 90).replace(/\r/g, '␍')}\n  新: ${p.after.slice(0, 90)}`)
}
if (!APPLY) process.exit(0)

const store = openDreamStore(DB)
store.migrate()
const runId = store.createRun({ mode: 'repair', provider: 'rules', model: 'extractive-v2' })
let applied = 0
let failed = 0
for (const p of planned) {
  try {
    const pid = store.addProposal({
      runId,
      summaryId: p.id,
      kind: 'rewrite',
      verdict: 'structural-repair',
      quoteOk: true,
      payload: { rewrite: p.after, before: p.before, why: 'sentinel: not_locatable/dirty_ws/assistant_noise' },
    })
    store.applyRewrite(pid, { by: 'dream-repair' })
    applied++
  } catch (e) {
    failed++
    if (failed <= 3) console.log(`  跳过 ${p.id}: ${e.message}`)
  }
}
store.finishRun(runId, { status: 'done', stats: { total: planned.length, applied } })
console.log(`已修 ${applied} 条，失败 ${failed} 条，run=${runId}`)
console.log('回滚：node -e "…store.rollback(id,{toVersion:1})"（每条都留了 version=1 原文）')
store.db.close()

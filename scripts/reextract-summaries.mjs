// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/reextract-summaries.mjs —— 用当前 extractiveSummary 重压旧摘要。
 *
 * 只做一件事：对指定 model 的摘要，用它与 frag_summary 关联的 frag 重建消息，
 * 再抽一遍；校验通过后原地替换 text（summary.id 不变），旧文本写进回滚文件。
 *
 * 校验（任一不过就跳过，绝不硬写）：
 *   1. 新摘要非空、长度 ≤ SUMMARY_MAX
 *   2. 不含裸 \r / \t
 *   3. 新摘要正文（去结尾 …）在关联 frag 里逐字可定位
 *
 * 用法：
 *   node scripts/reextract-summaries.mjs                  # dry-run
 *   node scripts/reextract-summaries.mjs --show=10
 *   node scripts/reextract-summaries.mjs --backup
 *   node scripts/reextract-summaries.mjs --apply --rollback=path.json
 */
import '../io-node.mjs'
import { copyFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { extractiveSummary, normalizeForSummary, locatableIn, cutAtBoundary, SUMMARY_MAX } from '../core/tree/summary.mjs'
import { INGEST_MODEL } from '../core/tree/ingest.mjs'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const APPLY = process.argv.includes('--apply')
const LIMIT = Number(arg('limit', 0)) || 0
const SHOW = Number(arg('show', 8)) || 8
const MODEL = arg('model', 'extractive-v1')
const ROLLBACK = arg('rollback', 'E:/tmp/summary-reextract-rollback.json')

if (process.argv.includes('--backup')) {
  const dest = `${DB}.bak-reextract-${new Date().toISOString().replace(/[:.]/g, '-')}`
  copyFileSync(DB, dest)
  console.log(`备份 ${dest}`)
}

const ELL = /(\u2026|\.\.\.)\s*$/

/** 宽松定位：整段命中；或（截断导致尾部不齐时）前 90% 逐字命中。 */
function isLocatable(text, all) {
  return locatableIn(text, all)
}

/** 同一 seq 的 frag 是带 80 字重叠的切片：按最大后缀/前缀重合拼回原消息。 */
function joinOverlap(list) {
  let acc = ''
  for (const f of list) {
    const t = String(f.text || '')
    if (!acc) { acc = t; continue }
    let ov = 0
    for (let k = Math.min(80, acc.length, t.length); k > 0; k--) {
      if (acc.endsWith(t.slice(0, k))) { ov = k; break }
    }
    acc += t.slice(ov)
  }
  return acc
}

/** 按 seq 分组 → 一条消息；顺序 = seq, idx。 */
function toMessages(linked) {
  const groups = new Map()
  for (const f of linked) {
    const key = String(f.seq)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(f)
  }
  return [...groups.values()].map((g) => ({ role: g[0].role, text: joinOverlap(g) }))
}

const read = new DatabaseSync(DB, { readOnly: true })
const rows = read
  .prepare(
    `SELECT s.id, s.sid, s.turn, s.text, s.model, s.src_len
     FROM summary s
     WHERE s.model = ? AND s.sid NOT LIKE 'memprobe:%'
     ORDER BY s.sid, s.turn`,
  )
  .all(MODEL)
const linkStmt = read.prepare(
  `SELECT f.id, f.role, f.text, f.seq, f.idx FROM frag f JOIN frag_summary fs ON fs.frag_id=f.id
   WHERE fs.summary_id=? ORDER BY f.seq, f.idx`,
)
const countStmt = read.prepare('SELECT COUNT(*) AS n FROM frag_summary WHERE summary_id=?')

const stats = {
  total: rows.length,
  changed: 0,
  unchanged: 0,
  empty: 0,
  too_long: 0,
  not_locatable: 0,
  no_source: 0,
  before: { short20: 0, mid20_39: 0, long40_79: 0, xlong80: 0, arrow: 0, sumLen: 0 },
  after: { short20: 0, mid20_39: 0, long40_79: 0, xlong80: 0, arrow: 0, sumLen: 0 },
}
const planned = []
for (const r of rows) {
  const before = String(r.text || '')
  stats.before.sumLen += before.length
  if (before.length < 20) stats.before.short20++
  else if (before.length < 40) stats.before.mid20_39++
  else if (before.length < 80) stats.before.long40_79++
  else stats.before.xlong80++
  if (before.includes('→')) stats.before.arrow++

  const linked = linkStmt.all(r.id)
  if (linked.length === 0) stats.no_source++

  // 先按 seq 把带重叠的 frag 拼回原消息：思考块被切在多个 frag 里时，
  // 只有拼回去才能整块识别（否则会从下一段中间捡出半句话）。
  const msgs = toMessages(linked)
  const all = msgs.map((m) => m.text).join('\n')
  let next = extractiveSummary(msgs).trim()

  if (next && !isLocatable(next, all)) {
    const userFrag = linked.find((f) => f.role === 'user')
    if (userFrag) {
      const raw = normalizeForSummary(userFrag.text).replace(/\s+/g, ' ').trim()
      const cand = cutAtBoundary(raw, SUMMARY_MAX)
      if (isLocatable(cand, all)) next = cand
    }
  }

  if (!next) { stats.empty++; continue }
  if (next.length > SUMMARY_MAX + 2) { stats.too_long++; continue }
  if (/\r|\t/.test(next)) { stats.too_long++; continue }
  if (!isLocatable(next, all)) { stats.not_locatable++; continue }

  stats.after.sumLen += next.length
  if (next.length < 20) stats.after.short20++
  else if (next.length < 40) stats.after.mid20_39++
  else if (next.length < 80) stats.after.long40_79++
  else stats.after.xlong80++
  if (next.includes('→')) stats.after.arrow++

  if (next === before) { stats.unchanged++; continue }
  stats.changed++
  planned.push({ id: r.id, before, after: next, count: countStmt.get(r.id).n })
}

const DUMP = arg('dump', '')
if (DUMP) writeFileSync(DUMP, JSON.stringify(planned, null, 0))
const pct = (n) => `${((n / stats.total) * 100).toFixed(1)}%`
console.log(`model=${MODEL} 共 ${stats.total} 条${APPLY ? '' : '（dry-run，不写库）'}`)
console.log(`可替换 ${stats.changed} · 不变 ${stats.unchanged} · 空 ${stats.empty} · 超长 ${stats.too_long} · 定位失败 ${stats.not_locatable} · 无 frag ${stats.no_source}`)
const buckets = [
  ['<20', 'short20'],
  ['20-39', 'mid20_39'],
  ['40-79', 'long40_79'],
  ['80+', 'xlong80'],
]
console.log('长度分布  旧 / 新')
for (const [label, key] of buckets) {
  console.log(`  ${label.padEnd(6)} ${String(stats.before[key]).padStart(5)} ${pct(stats.before[key]).padStart(6)} → ${String(stats.after[key]).padStart(5)} ${pct(stats.after[key]).padStart(6)}`)
}
console.log(`含 → 的摘要  ${stats.before.arrow} → ${stats.after.arrow}`)
console.log(`平均长度    ${(stats.before.sumLen / stats.total).toFixed(1)} → ${(stats.after.sumLen / stats.total).toFixed(1)}`)

const gained = planned.filter((p) => p.after.includes('→') && !p.before.includes('→'))
console.log(`\n新增助手内容的样本（${gained.length} 条）`)
for (const p of gained.slice(0, SHOW)) {
  console.log(`- ${p.id} [frags=${p.count}]\n  旧: ${p.before.slice(0, 110)}\n  新: ${p.after.slice(0, 110)}`)
}
console.log(`\n其他改动样本`)
for (const p of planned.filter((p) => !(p.after.includes('→') && !p.before.includes('→'))).slice(0, Math.max(0, SHOW - gained.length))) {
  console.log(`- ${p.id}\n  旧: ${p.before.slice(0, 110)}\n  新: ${p.after.slice(0, 110)}`)
}

if (!APPLY) {
  read.close()
  process.exit(0)
}

const targets = LIMIT ? planned.slice(0, LIMIT) : planned
writeFileSync(ROLLBACK, JSON.stringify(targets.map((p) => ({ id: p.id, text: p.before })), null, 0))
console.log(`\n回滚文件 ${ROLLBACK}（${targets.length} 条）`)

read.close()
const db = new DatabaseSync(DB)
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;')
const upd = db.prepare('UPDATE summary SET text=?, model=? WHERE id=?')
let done = 0
db.exec('BEGIN')
try {
  for (const p of targets) {
    upd.run(p.after, INGEST_MODEL, p.id)
    done++
  }
  db.exec('COMMIT')
} catch (e) {
  db.exec('ROLLBACK')
  throw e
}
db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
db.close()
console.log(`已写入 ${done} 条，model=${INGEST_MODEL}`)

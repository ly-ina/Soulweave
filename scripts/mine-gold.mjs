#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/mine-gold.mjs —— 从真实会话里挖「用户当时怎么问 → 当轮 summary」金标。
 *
 * 不是合成正例：query 是原文里真实用户消息，gold 是同一轮落下的 summary。
 * 只做自动配对和粗过滤，输出标 type=mined；采样给人看后再决定能不能当正式金标。
 *
 * 用法：
 *   node scripts/mine-gold.mjs --out=bench/gold-mined.jsonl --limit=300
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const MEM_DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const RAW_DB = arg('raw', 'E:/dsh_work/lanxi/tools/soul-index/out/soul.db')
const OUT = arg('out', 'bench/gold-mined.jsonl')
const LIMIT = Number(arg('limit', 300))
const MIN_SUMMARY = Number(arg('min-summary', 30))
const MIN_QUERY = Number(arg('min-query', 10))
const MAX_QUERY = Number(arg('max-query', 200))

const db = new DatabaseSync(MEM_DB, { readOnly: true })
const raw = new DatabaseSync(RAW_DB, { readOnly: true })

const SYSTEM_PREFIX = [
  'Realtime clock', 'Time sampled', 'The approval policy', 'Current runtime',
  '<system-reminder>', '可能相关的记忆', '[meow-memory-reflect]', '[dsh-',
  '[tool', '[pwsh]', '[present]', '[memory_', '[tool 结果]', '【记忆】',
  'The following workspace instructions', 'A skill is a reusable',
]
const isSystem = (t) => SYSTEM_PREFIX.some((p) => t.startsWith(p))
const BAD_TOOL = [/ops_/, /\bJSON\b/, /原样传/, /只做一件事/, /记忆巡检/, /select:/, /query 用/, /工具表/, /\{"script"/, /不用改写/, /逐字复述/]
const isToolish = (t) => BAD_TOOL.some((r) => r.test(t))
const isQuestion = (t) => /[?？]/.test(t) || /(什么|怎么|为什么|哪|多少|是不是|有没有|能不能|要不要|吗|呢)/.test(t)
const clean = (t) => t.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
const bigrams = (s) => {
  const set = new Set()
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2)
    if (/[\u4e00-\u9fff]/.test(g) || /[a-z0-9]/i.test(g)) set.add(g)
  }
  return set
}
const coverage = (a, b) => {
  if (!a.size || !b.size) return 0
  let hit = 0
  for (const g of a) if (b.has(g)) hit++
  return hit / Math.min(a.size, b.size)
}

const summaries = db.prepare(`
  SELECT id, sid, turn, t, text FROM summary
  WHERE layer='search' AND sid LIKE 'session-%' AND length(text) >= ?
  ORDER BY sid, turn
`).all(MIN_SUMMARY)
const bySid = new Map()
for (const s of summaries) {
  if (!bySid.has(s.sid)) bySid.set(s.sid, [])
  bySid.get(s.sid).push(s)
}

const out = []
const seen = new Set()
for (const [sid, list] of bySid) {
  let msgs
  try {
    msgs = raw.prepare('SELECT seq,time,role,text FROM messages WHERE sid=? ORDER BY seq').all(sid)
  } catch { continue }
  if (!msgs.length) continue
  for (let i = 0; i < list.length; i++) {
    const s = list[i]
    const lo = s.t
    const hi = i + 1 < list.length ? list[i + 1].t : Number.MAX_SAFE_INTEGER
    if (!(hi > lo)) continue
    const inTurn = msgs.filter((m) => m.time >= lo && m.time < hi)
    if (!inTurn.length) continue

    // summary 必须能在这一轮里找到一段高重合的 assistant 原文，防止 summary 对错轮。
    const sb = bigrams(s.text)
    let best = 0
    for (const m of inTurn) {
      if (m.role !== 'assistant') continue
      best = Math.max(best, coverage(sb, bigrams(m.text)))
    }
    if (best < 0.28) continue

    const candidates = inTurn
      .filter((m) => m.role === 'user')
      .map((m) => ({ ...m, text: clean(m.text) }))
      .filter((m) => m.text.length >= MIN_QUERY && m.text.length <= MAX_QUERY)
      .filter((m) => !isSystem(m.text))
      .filter((m) => !isToolish(m.text))
      .filter((m) => isQuestion(m.text))
      .filter((m) => (m.text.match(/[\u4e00-\u9fff]/g) || []).length >= 4)
      .filter((m) => !/^[\\/]?[A-Za-z]:\\/.test(m.text) || m.text.length > 30)
    if (!candidates.length) continue

    // 取这一轮最长的真实用户消息：通常就是这一轮的主问题。
    candidates.sort((a, b) => b.text.length - a.text.length)
    const q = candidates[0].text
    // 防泄漏：summary 里原样带着 query 的，检索会退化成字符串匹配。
    if (s.text.includes(q)) continue
    if (coverage(bigrams(q), sb) >= 0.75) continue
    const key = q.slice(0, 80)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: `m${String(out.length + 1).padStart(3, '0')}`,
      query: q,
      gold: [s.id],
      type: 'mined',
      source: sid,
      match: Number(best.toFixed(2)),
    })
    if (out.length >= LIMIT) break
  }
  if (out.length >= LIMIT) break
}

writeFileSync(OUT, out.map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
console.log(`mined ${out.length} → ${OUT}`)
console.log(`sessions=${bySid.size} summaries=${summaries.length}`)
for (const x of out.slice(0, 8)) console.log(`- ${x.id} [${x.match}] ${x.query.slice(0, 70)}`)

#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/probe-primary-frag.mjs —— 只读探针：给旧 summary 找「主来源 frag」。
 *
 * 不写库。先看现有 9014 条摘要能按什么方法回填：
 *   exact        摘要文本与来源 frag 完全一致
 *   arrow        「用户首句 → 回应首句」拆开后两段各自前缀命中
 *   prefix       摘要/来源 frag 互为前缀
 *   overlap      词重叠兜底
 *   unresolved   无法判断
 *
 * 用法：
 *   node scripts/probe-primary-frag.mjs [--db path] [--out path]
 */

import '../io-node.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createTokenizer } from '../core/tree/terms.mjs'

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const OUT = arg('out', '.out/probe-primary-frag.json')

const db = new DatabaseSync(DB_PATH, { readOnly: true })
const tok = createTokenizer()
const norm = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim()

const summaries = db
  .prepare(`SELECT id, sid, turn, model, text FROM summary WHERE layer='search' AND text <> ''`)
  .all()
const frags = db.prepare(`SELECT id, sid, seq, idx, role, text FROM frag WHERE text <> ''`).all()
const fragById = new Map(frags.map((f) => [f.id, f]))
const sources = new Map()
for (const r of db.prepare(`SELECT frag_id, summary_id FROM frag_summary`).all()) {
  if (!sources.has(r.summary_id)) sources.set(r.summary_id, [])
  sources.get(r.summary_id).push(r.frag_id)
}

function commonPrefixLen(a, b) {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a[i] === b[i]) i++
  return i
}
function overlapScore(a, b) {
  const A = new Set(tok.tokenize(a))
  const B = new Set(tok.tokenize(b))
  if (!A.size || !B.size) return 0
  let hit = 0
  for (const t of A) if (B.has(t)) hit++
  return hit / Math.min(A.size, B.size)
}

function bestPrefix(part, candidates) {
  const p = norm(part)
  if (!p) return null
  let best = null
  for (const f of candidates) {
    const t = norm(f.text)
    const c = commonPrefixLen(p, t)
    if (c < Math.min(8, p.length)) continue
    const score = c / p.length
    if (!best || score > best.score) best = { frag: f, score, method: 'prefix' }
  }
  return best
}

function choose(part, candidates) {
  const p = norm(part)
  if (!p) return null
  const exact = candidates.filter((f) => norm(f.text) === p)
  if (exact.length) {
    exact.sort((a, b) => a.seq - b.seq || a.idx - b.idx)
    return { frag: exact[0], score: 1, method: exact.length === 1 ? 'exact' : 'exact_multi', matches: exact.length }
  }
  const pre = bestPrefix(p, candidates)
  if (pre) return pre
  let best = null
  for (const f of candidates) {
    const score = overlapScore(p, f.text)
    if (score >= 0.5 && (!best || score > best.score)) best = { frag: f, score, method: 'overlap' }
  }
  return best
}

const rows = []
for (const s of summaries) {
  const cand = (sources.get(s.id) || []).map((id) => fragById.get(id)).filter(Boolean)
  const text = norm(s.text)
  let primary = null
  let secondary = null
  let method = 'unresolved'
  let note = ''

  if (text.includes(' → ')) {
    const [u, a] = text.split(' → ', 2)
    primary = choose(u, cand)
    secondary = choose(a, cand)
    if (primary && secondary) method = 'arrow_pair'
    else if (primary || secondary) method = 'arrow_partial'
    note = `parts=${u.length}/${a.length}`
  } else {
    primary = choose(text, cand)
    method = primary?.method || 'unresolved'
  }

  rows.push({
    id: s.id,
    sid: s.sid,
    turn: s.turn,
    model: s.model,
    text: s.text,
    sourceCount: cand.length,
    method,
    primaryFragId: primary?.frag.id || null,
    primaryRole: primary?.frag.role || null,
    primaryScore: primary ? +primary.score.toFixed(3) : null,
    secondaryFragId: secondary?.frag.id || null,
    secondaryRole: secondary?.frag.role || null,
    secondaryScore: secondary ? +secondary.score.toFixed(3) : null,
    note,
  })
}

const dist = {}
for (const r of rows) dist[r.method] = (dist[r.method] || 0) + 1
const resolved = rows.filter((r) => r.primaryFragId).length
const unresolved = rows.filter((r) => !r.primaryFragId)
const byModel = {}
for (const model of [...new Set(rows.map((r) => r.model))]) {
  const sub = rows.filter((r) => r.model === model)
  byModel[model] = {
    n: sub.length,
    resolved: sub.filter((r) => r.primaryFragId).length,
    pct: +(sub.filter((r) => r.primaryFragId).length / sub.length * 100).toFixed(1),
  }
}
const report = {
  generatedAt: new Date().toISOString(),
  db: DB_PATH,
  summaryTotal: rows.length,
  resolved,
  resolvedPct: +(resolved / rows.length * 100).toFixed(1),
  methods: dist,
  byModel,
  unresolved: unresolved.slice(0, 30).map((r) => ({ id: r.id, model: r.model, text: r.text.slice(0, 120), sourceCount: r.sourceCount, note: r.note })),
  rows,
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(report, null, 2))

console.log(`summary ${rows.length} · 可定主来源 ${resolved} (${report.resolvedPct}%) · unresolved ${unresolved.length}`)
console.log('方法分布：' + JSON.stringify(dist))
console.log('按模型：' + JSON.stringify(byModel))
for (const r of unresolved.slice(0, 10)) console.log(`? ${r.id} src=${r.sourceCount} ${JSON.stringify(r.text.slice(0, 80))}`)
console.log(`报告：${OUT}`)

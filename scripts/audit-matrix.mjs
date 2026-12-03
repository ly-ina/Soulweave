#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/audit-matrix.mjs —— 矩阵审计（只读）。
 *
 * 方向：矩阵是结构坐标系，不是召回层。这里不拿 Recall@5 当主指标，
 * 只查「摘要能不能唯一指回它自己的原文片段」。
 *
 * 第一项：
 *   summary.text → FTS(frag) → 自己的来源 frag 排第几？
 *   来源以 frag_summary 为准（buildTurnRecord 写入的真实链接）。
 *
 * 同时比较三种查询形态，分清是「文本没信号」还是「BM25 排序把来源挤下去」：
 *   or     = 词 OR（现有检索路径）
 *   and    = 词 AND
 *   phrase = 连续短语
 *
 * 输出：
 *   每种形态的命中率 @1/@3/@5/@10/@20、最好名次分布、
 *   top1 是否落在自己的来源集合、top1 文本是否等于摘要、miss 样例。
 *
 * 用法：
 *   node scripts/audit-matrix.mjs [--db path] [--out path] [--limit 200]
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
const OUT = arg('out', '.out/matrix-audit.json')
const DEPTH = Number(arg('limit', '200')) || 200
const MODES = ['or', 'and', 'phrase']

const db = new DatabaseSync(DB_PATH, { readOnly: true })
const tok = createTokenizer()

// ---- 1. 读 summary 与真实来源链接 ----
const summaries = db
  .prepare(`SELECT id, sid, turn, zone, model, text FROM summary WHERE layer='search' AND text <> ''`)
  .all()
const byId = new Map(summaries.map((s) => [s.id, s]))

const frags = db.prepare(`SELECT id, sid, seq, idx, role, text FROM frag WHERE text <> ''`).all()
const fragById = new Map(frags.map((f) => [f.id, f]))

const sources = new Map() // summary_id -> [frag_id]
const fragToSummary = new Map() // frag_id -> first summary_id（只用于看 top1 指回谁）
for (const r of db.prepare(`SELECT frag_id, summary_id FROM frag_summary`).all()) {
  if (!byId.has(r.summary_id) || !fragById.has(r.frag_id)) continue
  if (!sources.has(r.summary_id)) sources.set(r.summary_id, [])
  sources.get(r.summary_id).push(r.frag_id)
  if (!fragToSummary.has(r.frag_id)) fragToSummary.set(r.frag_id, r.summary_id)
}

const cases = summaries.filter((s) => (sources.get(s.id) || []).length > 0)
const noSource = summaries.length - cases.length

// ---- 2. 临时 FTS（全库 frag）----
db.exec('CREATE VIRTUAL TABLE temp.frag_fts USING fts5(frag_id UNINDEXED, toks)')
const insFts = db.prepare('INSERT INTO temp.frag_fts(frag_id, toks) VALUES (?,?)')
db.exec('BEGIN')
for (const f of frags) insFts.run(f.id, tok.tokenize(f.text).join(' '))
db.exec('COMMIT')

const ftsQuery = db.prepare(
  `SELECT frag_id, bm25(frag_fts) AS score FROM temp.frag_fts
    WHERE frag_fts MATCH ? ORDER BY score LIMIT ?`,
)

function termsOf(text) {
  return [...new Set(tok.tokenize(text))]
}
function matchExpr(text, mode) {
  const terms = termsOf(text)
  if (!terms.length) return ''
  const quoted = terms.map((t) => `"${t.replace(/"/g, '""')}"`)
  if (mode === 'and') return quoted.join(' AND ')
  if (mode === 'phrase') return `"${terms.join(' ').replace(/"/g, '""')}"`
  return quoted.join(' OR ')
}

function norm(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---- 3. 逐条 × 每种查询形态 ----
const rows = []
for (const s of cases) {
  const src = sources.get(s.id)
  const srcSet = new Set(src)
  const srcNorm = new Set(src.map((id) => norm(fragById.get(id)?.text)))
  const base = {
    id: s.id,
    sid: s.sid,
    turn: s.turn,
    zone: s.zone,
    model: s.model,
    text: s.text,
    sourceCount: src.length,
    sourceRoles: [...new Set(src.map((id) => fragById.get(id)?.role).filter(Boolean))],
    termCount: termsOf(s.text).length,
  }
  base.modes = {}
  for (const mode of MODES) {
    const q = matchExpr(s.text, mode)
    let ranked = []
    if (q) {
      try {
        ranked = ftsQuery.all(q, DEPTH)
      } catch {
        ranked = []
      }
    }
    const ranks = []
    ranked.forEach((r, i) => {
      const frag = fragById.get(r.frag_id)
      if (srcSet.has(r.frag_id)) ranks.push({ kind: 'id', rank: i + 1 })
      else if (frag && srcNorm.has(norm(frag.text))) ranks.push({ kind: 'text', rank: i + 1 })
    })
    const best = ranks.length ? Math.min(...ranks.map((x) => x.rank)) : null
    const top1 = ranked[0] ? fragById.get(ranked[0].frag_id) : null
    base.modes[mode] = {
      bestRank: best,
      top1Frag: top1?.id || null,
      top1Role: top1?.role || null,
      top1IsSource: top1 ? srcSet.has(top1.id) : false,
      top1TextEqual: top1 ? norm(top1.text) === norm(s.text) : false,
      top1MappedSummary: top1 ? (fragToSummary.get(top1.id) || null) : null,
    }
  }
  rows.push(base)
}

// ---- 4. 汇总 ----
function pct(n, d) {
  return d ? +(n / d * 100).toFixed(1) : null
}
function summarize(mode) {
  const pick = (r) => r.modes[mode]
  const n = rows.length
  const at = (k) => rows.filter((r) => pick(r).bestRank != null && pick(r).bestRank <= k).length
  const top1Source = rows.filter((r) => pick(r).top1IsSource).length
  const top1Text = rows.filter((r) => pick(r).top1TextEqual).length
  const top1Own = rows.filter((r) => pick(r).top1MappedSummary === r.id).length
  const top1AnyMapped = rows.filter((r) => pick(r).top1MappedSummary != null).length
  const rankBuckets = {
    '1': rows.filter((r) => pick(r).bestRank === 1).length,
    '2-3': rows.filter((r) => pick(r).bestRank >= 2 && pick(r).bestRank <= 3).length,
    '4-5': rows.filter((r) => pick(r).bestRank >= 4 && pick(r).bestRank <= 5).length,
    '6-10': rows.filter((r) => pick(r).bestRank >= 6 && pick(r).bestRank <= 10).length,
    '11-20': rows.filter((r) => pick(r).bestRank >= 11 && pick(r).bestRank <= 20).length,
    '21-50': rows.filter((r) => pick(r).bestRank >= 21 && pick(r).bestRank <= 50).length,
    '51+': rows.filter((r) => pick(r).bestRank > 50).length,
    miss: rows.filter((r) => pick(r).bestRank == null).length,
  }
  const byModel = {}
  for (const model of [...new Set(rows.map((r) => r.model))]) {
    const sub = rows.filter((r) => r.model === model)
    byModel[model] = {
      n: sub.length,
      hit1: pct(sub.filter((r) => pick(r).bestRank === 1).length, sub.length),
      hit5: pct(sub.filter((r) => pick(r).bestRank != null && pick(r).bestRank <= 5).length, sub.length),
      hit20: pct(sub.filter((r) => pick(r).bestRank != null && pick(r).bestRank <= 20).length, sub.length),
      top1Source: pct(sub.filter((r) => pick(r).top1IsSource).length, sub.length),
      top1Text: pct(sub.filter((r) => pick(r).top1TextEqual).length, sub.length),
    }
  }
  const misses = rows
    .filter((r) => pick(r).bestRank == null || pick(r).bestRank > 20)
    .sort((a, b) => (pick(a).bestRank ?? 9999) - (pick(b).bestRank ?? 9999))
    .slice(0, 30)
    .map((r) => ({ ...r, modes: { [mode]: pick(r) } }))
  return {
    top1Source: { n: top1Source, pct: pct(top1Source, n) },
    top1TextEqual: { n: top1Text, pct: pct(top1Text, n) },
    top1MapsToOwnSummary: { n: top1Own, pct: pct(top1Own, n) },
    top1MapsToAnySummary: { n: top1AnyMapped, pct: pct(top1AnyMapped, n) },
    hitAt: Object.fromEntries([1, 3, 5, 10, 20].map((k) => [k, { n: at(k), pct: pct(at(k), n) }])),
    rankBuckets,
    byModel,
    misses,
  }
}
const modes = Object.fromEntries(MODES.map((m) => [m, summarize(m)]))

const report = {
  generatedAt: new Date().toISOString(),
  db: DB_PATH,
  direction: 'summary -> frag localization（不是召回评估）',
  depth: DEPTH,
  summaryTotal: summaries.length,
  audited: cases.length,
  noSource,
  shortSummaryNoTerms: rows.filter((r) => r.termCount === 0).length,
  modes,
  rows,
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(report, null, 2))

console.log(`summary ${summaries.length} · 有来源 ${cases.length} · 无来源 ${noSource}`)
for (const mode of MODES) {
  const m = modes[mode]
  console.log(
    `[${mode}] top1来源 ${m.top1Source.pct}% · top1文本等于摘要 ${m.top1TextEqual.pct}% · ` +
      `@1 ${m.hitAt[1].pct}% · @5 ${m.hitAt[5].pct}% · @20 ${m.hitAt[20].pct}% · miss ${m.rankBuckets.miss}`,
  )
}
console.log(`短摘要无 token：${report.shortSummaryNoTerms}`)
console.log('or 名次分布：' + JSON.stringify(modes.or.rankBuckets))
console.log('or 按模型：' + JSON.stringify(modes.or.byModel))
console.log(`报告：${OUT}`)

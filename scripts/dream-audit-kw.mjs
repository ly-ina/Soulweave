#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-audit-kw.mjs —— 关键词层只读体检 + 金标召回基线。
 *
 * 回答三个问题：
 *   1. 关键词本身干不干净（脏词、孤儿、df 漂移、每条摘要几个词）；
 *   2. 只靠关键词（不借向量）在 gold-blind-30 上能捞回多少；
 *   3. 召回漏在哪个 query type 上（real / semantic / ambiguous）。
 *
 * 只读：不建表、不写库、不改权重。所有写操作都属于后续的修复脚本。
 *
 * 用法：
 *   node scripts/dream-audit-kw.mjs
 *   node scripts/dream-audit-kw.mjs --gold=bench/gold-blind-30.jsonl --k=5
 *   node scripts/dream-audit-kw.mjs --json=E:/tmp/kw-audit.json
 *   node scripts/dream-audit-kw.mjs --db=C:/.../soul-memory.db --show=8
 */
import '../io-node.mjs'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { searchSummaries } from '../core/tree/retrieve.mjs'
import { createTokenizer, STOPWORDS } from '../core/tree/terms.mjs'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const flag = (name) => process.argv.includes(`--${name}`)

const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const GOLD = arg('gold', 'bench/gold-blind-30.jsonl')
const K = Math.max(1, Number(arg('k', 5)))
const SHOW = Math.max(0, Number(arg('show', 5)))
const JSON_OUT = arg('json', '')

if (!existsSync(DB_PATH)) {
  console.error(`找不到库：${DB_PATH}`)
  process.exit(2)
}

const db = new DatabaseSync(DB_PATH, { readOnly: true })
const N = Number(db.prepare('SELECT COUNT(*) c FROM summary').get()?.c) || 1
const report = { db: DB_PATH, generatedAt: new Date().toISOString(), N, k: K }

const pct = (a, b) => (b ? Number(((a / b) * 100).toFixed(2)) : 0)
const round = (x, d = 4) => Number(Number(x).toFixed(d))
const chars = (s) => [...String(s || '')].length
const isCjk = (s) => /^[\u3400-\u9fff]+$/.test(s)
const isNumeric = (s) => /^[\d.%+\-:/]+$/.test(s)
const isPunct = (s) => /^[^\p{L}\p{N}]+$/u.test(s)

// ───────────────────────── 1. 关键词层体检 ─────────────────────────
console.log('== 关键词层 ==')
const kwRows = db.prepare(`
  SELECT k.id, k.term, k.df,
         (SELECT COUNT(*) FROM kw_link l WHERE l.kw_id = k.id) AS links
  FROM kw k
`).all()
const linkCount = Number(db.prepare('SELECT COUNT(*) c FROM kw_link').get()?.c) || 0
const linkOrphans = Number(
  db.prepare('SELECT COUNT(*) c FROM kw_link l LEFT JOIN kw k ON k.id = l.kw_id WHERE k.id IS NULL').get()?.c,
) || 0
const sumRows = db.prepare('SELECT id, text FROM summary').all()

const unwrapTerm = (s) =>
  String(s || '')
    .replace(/^[\s"'[{(（【「]+/, '')
    .replace(/[\s"'\]})）】」]+$/, '')
    .trim()
const cats = {
  empty: [],
  one_char: [],
  numeric: [],
  punct: [],
  stopword: [],
  wrapped: [], // memprobe 把 JSON 数组/带引号的串直接当词写进来
  uppercase_ascii: [], // 分词器输出小写，含大写 ASCII 的词永远匹配不到
  too_common: [], // df/N > 0.2
  too_long: [],
  no_links: [],
  df_drift: [],
}
for (const r of kwRows) {
  const t = String(r.term || '')
  if (!t.trim()) cats.empty.push(r)
  else {
    if (unwrapTerm(t) !== t) cats.wrapped.push(r)
    if (/^[A-Za-z0-9_.\-:]+$/.test(t) && /[A-Z]/.test(t)) cats.uppercase_ascii.push(r)
    if (chars(t) === 1) cats.one_char.push(r)
    if (isNumeric(t)) cats.numeric.push(r)
    if (isPunct(t)) cats.punct.push(r)
    if (STOPWORDS.has(t)) cats.stopword.push(r)
    if (chars(t) > 32) cats.too_long.push(r)
  }
  if (Number(r.df) / N > 0.2) cats.too_common.push(r)
  if (Number(r.links) === 0) cats.no_links.push(r)
  if (Number(r.df) !== Number(r.links)) cats.df_drift.push(r)
}

const junkIds = new Set()
for (const key of ['empty', 'numeric', 'punct', 'stopword', 'too_common', 'too_long', 'no_links']) {
  for (const r of cats[key]) junkIds.add(r.id)
}
const junkLinks = kwRows.filter((r) => junkIds.has(r.id)).reduce((a, r) => a + Number(r.links), 0)
report.kw = {
  totalTerms: kwRows.length,
  totalLinks: linkCount,
  junkTerms: junkIds.size,
  junkRatioPct: pct(junkIds.size, kwRows.length),
  junkLinks,
  junkLinkRatioPct: pct(junkLinks, linkCount),
  linkOrphans,
  categories: {},
}
for (const [key, rows] of Object.entries(cats)) {
  report.kw.categories[key] = { count: rows.length, sample: rows.slice(0, SHOW).map((r) => r.term) }
  console.log(`  ${key.padEnd(11)} ${String(rows.length).padStart(6)}  ${rows.slice(0, SHOW).map((r) => r.term).join(' · ')}`)
}
console.log(`  合计词 ${kwRows.length} / 边 ${linkCount}；脏词 ${junkIds.size} (${pct(junkIds.size, kwRows.length)}%)，脏词关联边 ${junkLinks} (${pct(junkLinks, linkCount)}%)`)
console.log(`  kw_link 指向不存在词：${linkOrphans}`)

// 归一化可达性：分词器只产出干净小写词，带引号/大写 ASCII 的词永远匹配不到
const termSet = new Set(kwRows.map((r) => r.term))
const unwrapMap = new Map()
for (const r of cats.wrapped) {
  const u = unwrapTerm(r.term)
  if (u) unwrapMap.set(u, (unwrapMap.get(u) || 0) + Number(r.links))
}
const unwrappedAbsent = [...unwrapMap.keys()].filter((u) => !termSet.has(u))
report.kw.normalization = {
  wrappedTerms: cats.wrapped.length,
  wrappedLinks: cats.wrapped.reduce((a, r) => a + Number(r.links), 0),
  distinctUnwrapped: unwrapMap.size,
  unwrappedWithoutCleanTwin: unwrappedAbsent.length,
  uppercaseTerms: cats.uppercase_ascii.length,
  sampleUnwrappedAbsent: unwrappedAbsent.slice(0, SHOW),
}
console.log(
  `  归一化：带引号 ${cats.wrapped.length} 词 / ${report.kw.normalization.wrappedLinks} 边；拆开后 ${unwrapMap.size} 个词，其中 ${unwrappedAbsent.length} 个没有干净同名（当前完全搜不到）`,
)
console.log(`  大写 ASCII ${cats.uppercase_ascii.length} 词（分词器全小写）`)

// 每条摘要挂几个词
const perSummary = new Map()
for (const r of db.prepare('SELECT summary_id, COUNT(*) c FROM kw_link GROUP BY summary_id').all()) {
  perSummary.set(r.summary_id, Number(r.c))
}
const dist = { '0': 0, '1': 0, '2': 0, '3-5': 0, '6-10': 0, '11-20': 0, '21+': 0 }
const zeroKw = []
for (const s of sumRows) {
  const c = perSummary.get(s.id) || 0
  if (c === 0) zeroKw.push(s)
  if (c === 0) dist['0']++
  else if (c === 1) dist['1']++
  else if (c === 2) dist['2']++
  else if (c <= 5) dist['3-5']++
  else if (c <= 10) dist['6-10']++
  else if (c <= 20) dist['11-20']++
  else dist['21+']++
}
const linkedCount = sumRows.length - zeroKw.length
const totalKwEdges = [...perSummary.values()].reduce((a, b) => a + b, 0)
report.summaryKw = {
  summaries: sumRows.length,
  zeroKw: zeroKw.length,
  zeroKwPct: pct(zeroKw.length, sumRows.length),
  avgPerLinked: linkedCount ? round(totalKwEdges / linkedCount, 2) : 0,
  avgPerAll: round(totalKwEdges / sumRows.length, 2),
  distribution: dist,
  zeroKwSample: zeroKw.slice(0, SHOW).map((s) => ({ id: s.id, text: String(s.text || '').slice(0, 80) })),
}
console.log(`  摘要 ${sumRows.length}；0 词 ${zeroKw.length} (${pct(zeroKw.length, sumRows.length)}%)；平均 ${report.summaryKw.avgPerAll} 词/条`)
console.log(`  分布 ${JSON.stringify(dist)}`)

// df 漂移样本
if (cats.df_drift.length) {
  report.kw.dfDriftSample = cats.df_drift.slice(0, SHOW).map((r) => ({ term: r.term, df: r.df, links: r.links }))
  console.log(`  df 漂移样本 ${cats.df_drift.slice(0, SHOW).map((r) => `${r.term}(${r.df}≠${r.links})`).join(' · ')}`)
}

// ───────────────────────── 2. 金标召回基线（纯关键词） ─────────────────────────
function loadGold(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l))
}
function evalMode(items, opts) {
  const tok = createTokenizer()
  const buckets = new Map()
  let hitSum = 0
  let rrSum = 0
  let empty = 0
  const misses = []
  for (const it of items) {
    const gold = Array.isArray(it.gold) ? it.gold : [it.gold]
    const goldSet = new Set(gold.filter(Boolean))
    const rows = searchSummaries(db, it.query, { ...opts, limit: K, tokenizer: tok })
    if (!rows.length) empty++
    let first = 0
    let hits = 0
    rows.forEach((r, i) => {
      if (goldSet.has(r.summary.id)) {
        hits++
        if (!first) first = i + 1
      }
    })
    const recall = goldSet.size ? Math.min(1, hits / Math.min(goldSet.size, K)) : 0
    const rr = first ? 1 / first : 0
    hitSum += recall
    rrSum += rr
    const b = it.type || 'unknown'
    if (!buckets.has(b)) buckets.set(b, { n: 0, hit: 0, rr: 0, empty: 0 })
    const bb = buckets.get(b)
    bb.n++
    bb.hit += recall
    bb.rr += rr
    if (!rows.length) bb.empty++
    if (!first) misses.push({ id: it.id, type: b, query: it.query, top: rows.slice(0, 3).map((r) => String(r.summary.text || '').slice(0, 40)), gold })
  }
  const n = items.length || 1
  return {
    n: items.length,
    recallAtK: round(hitSum / n),
    mrr: round(rrSum / n),
    emptyQueries: empty,
    buckets: Object.fromEntries(
      [...buckets.entries()].map(([k, v]) => [k, { n: v.n, recallAtK: round(v.hit / v.n), mrr: round(v.rr / v.n), empty: v.empty }]),
    ),
    misses,
  }
}

console.log('\n== 金标召回（纯关键词） ==')
const gold = loadGold(GOLD)
report.gold = { path: GOLD, fileExists: gold.length > 0, modes: {} }
if (gold.length) {
  const modes = [
    ['kw', { expand: 0 }],
    ['kw+expand1', { expand: 1 }],
    ['kw+expand2', { expand: 2 }],
  ]
  for (const [name, opts] of modes) {
    const r = evalMode(gold, opts)
    report.gold.modes[name] = { ...r, misses: undefined }
    console.log(`  ${name.padEnd(10)} n=${r.n}  R@${K}=${(r.recallAtK * 100).toFixed(1)}%  MRR=${r.mrr.toFixed(3)}  空=${r.emptyQueries}`)
    console.log(`             ${Object.entries(r.buckets).map(([k, v]) => `${k}:${(v.recallAtK * 100).toFixed(0)}%/${v.n}`).join('  ')}`)
    if (name === 'kw+expand1') report.gold.missesExpand1 = r.misses
  }
  // 漏召回明细：纯关键词全空或 top5 无 gold 的 query
  if (report.gold.missesExpand1?.length) {
    console.log(`  漏召回 ${report.gold.missesExpand1.length} 条：`)
    for (const m of report.gold.missesExpand1.slice(0, SHOW)) {
      console.log(`    [${m.type}] ${m.id} ${m.query}  → top: ${m.top.join(' | ') || '空'}`)
    }
  }
} else {
  console.log(`  跳过：找不到 ${GOLD}`)
}

if (JSON_OUT) {
  writeFileSync(JSON_OUT, JSON.stringify(report, null, 2))
  console.log(`\n报告 → ${JSON_OUT}`)
}
db.close()

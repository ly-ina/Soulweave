// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-rules-eval.mjs —— 用 dream-audit 的模型判定当参考答案，
 * 量每一条「零模型规则」到底能捞多少、误伤多少。
 *
 * 目的：伊纳要求 rules 兜底能做多好就先做多好。做法不是拍脑袋加正则，
 * 而是先在同一批 100 条上测每条例子的 precision / recall，留下真能挣钱的。
 *
 * 用法：node scripts/dream-rules-eval.mjs --audit=E:/dsh_work/bench/dream-audit-100.json
 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const AUDIT = arg('audit', 'E:/dsh_work/bench/dream-audit-100.json')
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')

const audit = JSON.parse(readFileSync(AUDIT, 'utf8'))
const rows = audit.results.filter((r) => r.verdict && !r.error)

const db = new DatabaseSync(DB, { readOnly: true })
const fragStmt = db.prepare(
  `SELECT f.text, f.role FROM frag f JOIN frag_summary fs ON fs.frag_id = f.id
   WHERE fs.summary_id = ? ORDER BY f.seq, f.idx`,
)
const items = rows.map((r) => {
  const frags = fragStmt.all(r.id)
  return {
    id: r.id,
    summary: r.summary,
    verdict: r.verdict,
    source: frags.map((f) => f.text).join('\n'),
    user: frags.filter((f) => f.role !== 'assistant').map((f) => f.text).join('\n'),
    assistant: frags.filter((f) => f.role === 'assistant').map((f) => f.text).join('\n'),
  }
})
db.close()

// ---------------------------------------------------------------- signals
const bigrams = (s) => {
  const t = String(s).replace(/\s+/g, '')
  const out = new Set()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  return out
}
const coverage = (part, whole) => {
  const p = bigrams(part)
  const w = bigrams(whole)
  if (!p.size) return 1
  let hit = 0
  for (const g of p) if (w.has(g)) hit++
  return hit / p.size
}

const LATIN = /[A-Za-z_][A-Za-z0-9_./-]{2,}/g
const NUM = /\d+(?:\.\d+)?/g
const NARRATION = /(反思完毕|已写入|写了.{0,8}条|让我|我来|好的[，,]|接下来我|综上|值得注意)/
const USER_FACT = /(用户|伊纳)(说|要求|决定|确认|同意|希望|偏好)/

const SIGNALS = {
  number_mismatch: (x) => {
    const src = new Set(x.source.match(NUM) || [])
    return [...new Set(x.summary.match(NUM) || [])].filter((n) => !src.has(n))
  },
  quoted_missing: (x) =>
    [...x.summary.matchAll(/[“"「『]([^”"」』]{2,40})[”"」』]/g)].map((m) => m[1]).filter((q) => !x.source.includes(q)),
  assistant_narration: (x) => (NARRATION.test(x.summary) ? ['助手过程语气'] : []),
  latin_missing: (x) => {
    const low = x.source.toLowerCase()
    return [...new Set(x.summary.match(LATIN) || [])].filter((w) => !low.includes(w.toLowerCase()))
  },
  low_coverage: (x) => {
    const c = coverage(x.summary, x.source)
    return c < 0.55 ? [`bigram 覆盖 ${(c * 100).toFixed(0)}%`] : []
  },
  assistant_bias: (x) => {
    if (!x.assistant) return []
    const ca = coverage(x.summary, x.assistant)
    const cu = x.user ? coverage(x.summary, x.user) : 0
    return ca > cu + 0.12 && ca > 0.5 ? [`更像助手原话 covA=${(ca * 100).toFixed(0)}% covU=${(cu * 100).toFixed(0)}%`] : []
  },
  question_shift: (x) => (/[？?]\s*$/.test(x.summary) && !/[？?]/.test(x.source) ? ['摘要变成提问，原文没有'] : []),
  short_ratio: (x) => (x.source.length >= 400 && x.summary.length / x.source.length < 0.03 ? ['摘要过短'] : []),
  user_fact_no_user: (x) => (USER_FACT.test(x.summary) && !/用户|伊纳/.test(x.user) ? ['摘要写“用户…”，原文用户话里没有主语'] : []),
}

const bad = items.filter((x) => x.verdict === 'unfaithful')
const good = items.filter((x) => x.verdict === 'faithful')
const pct = (n, d) => (d ? ((n / d) * 100).toFixed(1) + '%' : '—')

const table = []
const flagged = new Set()
for (const [name, fn] of Object.entries(SIGNALS)) {
  let tp = 0
  let fp = 0
  let hits = 0
  for (const x of items) {
    const s = fn(x)
    if (!s.length) continue
    hits++
    const isBad = x.verdict === 'unfaithful'
    if (isBad) tp++
    else fp++
    flagged.add(x.id)
  }
  table.push({
    rule: name,
    hits,
    catchesBad: tp,
    recall: pct(tp, bad.length),
    falsePositive: fp,
    precision: pct(tp, hits),
  })
}

const caughtBad = bad.filter((x) => flagged.has(x.id)).length
console.log(`样本 ${items.length} 条：模型判 unfaithful ${bad.length}，faithful ${good.length}`)
console.table(table)
console.log(
  `所有规则并集：命中 ${flagged.size} 条，捞到失真 ${caughtBad}/${bad.length}（${pct(caughtBad, bad.length)}），误伤 ${good.filter((x) => flagged.has(x.id)).length}/${good.length}（${pct(good.filter((x) => flagged.has(x.id)).length, good.length)}）`,
)

// 逐条列出「规则抓到但模型说 faithful」的，人工看是规则误伤还是模型漏判
const disputes = good.filter((x) => flagged.has(x.id))
console.log(`\n规则/模型分歧 ${disputes.length} 条（前 8 条）：`)
for (const x of disputes.slice(0, 8)) {
  const s = Object.entries(SIGNALS).flatMap(([n, fn]) => fn(x).map((m) => `${n}:${m}`))
  console.log(`- ${x.id} | ${x.summary.slice(0, 60)} | ${s.join(' ; ')}`)
}

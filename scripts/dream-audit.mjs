#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-audit.mjs —— Dreaming P0：只读审计（不写库）。
 *
 * 取最近若干条 summary，连同它指向的原始 frag 一起交给本地 Ollama，
 * 判断：摘要是否忠实、漏了哪些关键事实、是否与原文不符、能否改写。
 * 结果只写 JSON 报告，不改任何表。
 *
 * 用法：
 *   node scripts/dream-audit.mjs --limit=5
 *   node scripts/dream-audit.mjs --limit=50 --out=E:/dsh_work/bench/dream-audit.json
 */
import '../io-node.mjs'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const LIMIT = Number(arg('limit', 20)) || 20
const MIN_SRC = Number(arg('min-src', 120)) || 120
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const OUT = arg('out', 'E:/dsh_work/bench/dream-audit.json')
const MODEL = arg('model', 'qwen3:8b')
const SAMPLE = arg('sample', 'recent')
const OLLAMA = arg('ollama', 'http://127.0.0.1:11434')

const db = new DatabaseSync(DB, { readOnly: true })
const fragStmt = db.prepare(
  `SELECT f.text FROM frag f JOIN frag_summary fs ON fs.frag_id = f.id
   WHERE fs.summary_id = ? ORDER BY f.seq, f.idx`,
)
const rows = db
  .prepare(
    `SELECT id, sid, turn, text, src_len FROM summary
     WHERE src_len >= ? AND length(text) >= 8
     ORDER BY ${SAMPLE === 'random' ? 'RANDOM()' : 'turn DESC'} LIMIT ?`,
  )
  .all(MIN_SRC, LIMIT)
for (const r of rows) r.frags = fragStmt.all(r.id).map((x) => x.text)
db.close()

const SYSTEM = `你是记忆审计员。给你一段对话原文和一条摘要。你的任务不是凭印象判断，而是逐条给证据。
只输出一个 JSON 对象，不要解释，不要 markdown。字段：
- verdict: "faithful" | "unfaithful" | "uncertain"
- claims: 数组，最多 4 条。摘要里的关键表述逐条列：
  {"text":"摘要里的表述","quote":"原文中支持它的原句，必须逐字摘录，不改写、不加省略号；找不到就空字符串"}
- missing_critical: 字符串数组。原文里用户明确交代、且以后对话可能需要用到的事实，摘要完全没覆盖；没有就 []。寒暄、过程描述、助手的话不算。
- rewrite: 字符串。只有 verdict 为 "unfaithful" 时，给一条不超过 80 字的更忠实摘要；否则空字符串 ""。
硬规则：quote 必须是原文里连续出现的一段字；编造引用比漏判更严重。`

const call = async (summaryText, sourceText) => {
  const body = {
    model: MODEL,
    stream: false,
    think: false,
    format: 'json',
    options: { temperature: 0.1, num_predict: 800 },
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `【原文】\n${sourceText}\n\n【摘要】\n${summaryText}` },
    ],
  }
  const t0 = Date.now()
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const j = await res.json()
  let content = String(j.message?.content || '')
  const a = content.indexOf('{')
  const b = content.lastIndexOf('}')
  if (a >= 0 && b > a) content = content.slice(a, b + 1)
  let verdict
  try {
    verdict = JSON.parse(content)
  } catch {
    verdict = { verdict: null, claims: [], missing_critical: [], rewrite: '', parse_error: content.slice(0, 200) }
  }
  // 机制校验：模型给的 quote 必须真的在原文里逐字出现，否则这条 claim 无证据。
  if (Array.isArray(verdict.claims)) {
    verdict.claims = verdict.claims.slice(0, 4).map((c) => {
      const quote = String(c?.quote || '').trim()
      return { text: String(c?.text || ''), quote, quote_ok: !!quote && sourceText.includes(quote) }
    })
    verdict.unsupported = verdict.claims.filter((c) => !c.quote_ok).length
    // 声明 faithful 却拿不出逐字引文 → 不许当成 faithful，降级 needsReview
    if (verdict.verdict === 'faithful' && verdict.unsupported > 0) verdict.verdict = 'needsReview'
  }
  return { ...verdict, ms: Date.now() - t0 }
}

const results = []
for (let i = 0; i < rows.length; i++) {
  const r = rows[i]
  const frags = r.frags
  const source = frags.join('\n') || '(原文缺失)'
  process.stderr.write(`[${i + 1}/${rows.length}] ${r.id} src=${r.src_len} frags=${frags.length}\n`)
  try {
    const v = await call(r.text, source)
    results.push({
      id: r.id,
      turn: r.turn,
      summary: r.text,
      src_len: r.src_len,
      frag_count: frags.length,
      ...v,
    })
  } catch (e) {
    results.push({ id: r.id, turn: r.turn, summary: r.text, src_len: r.src_len, error: String(e.message || e) })
  }
}

const ok = results.filter((x) => !x.error && x.verdict)
const bad = ok.filter((x) => x.verdict === 'unfaithful')
const claims = ok.flatMap((x) => x.claims || [])
const needsReview = ok.filter((x) => x.verdict === 'needsReview')
const trusted = ok.filter((x) => x.verdict === 'faithful')
const report = {
  model: MODEL,
  db: DB,
  audited: results.length,
  judged: ok.length,
  unfaithful: bad.length,
  unfaithfulRate: ok.length ? +(bad.length / ok.length).toFixed(3) : null,
  claims: claims.length,
  claimsWithoutQuote: claims.filter((c) => !c.quote_ok).length,
  claimsWithoutQuoteRate: claims.length ? +(claims.filter((c) => !c.quote_ok).length / claims.length).toFixed(3) : null,
  needsReview: needsReview.length,
  needsReviewIds: needsReview.map((x) => x.id),
  faithfulTrusted: trusted.length,
  avgMs: ok.length ? Math.round(ok.reduce((s, x) => s + (x.ms || 0), 0) / ok.length) : null,
  results,
}
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, JSON.stringify(report, null, 2))
console.log(
  JSON.stringify(
    {
      model: MODEL,
      audited: report.audited,
      judged: report.judged,
      unfaithful: report.unfaithful,
      unfaithfulRate: report.unfaithfulRate,
      avgMs: report.avgMs,
      samples: bad.slice(0, 3).map((x) => ({ id: x.id, summary: x.summary, missing: x.missing, wrong: x.wrong })),
    },
    null,
    2,
  ),
)
console.log(`out=${OUT}`)

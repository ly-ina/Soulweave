#!/usr/bin/env node
/**
 * 只读实验：本地 LLM 查询改写 → 多查询 RRF，能否补 zero-overlap 的 semantic 题。
 *
 *   node scripts/bench-rewrite-query.mjs --gold=bench/gold-120.jsonl --limit=40
 *   node scripts/bench-rewrite-query.mjs --gold=bench/gold-120.jsonl --limit=0 --out=E:/tmp/rewrite.json
 *
 * 不改 core，不写库。改写结果只用于测召回。
 */
import '../io-node.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { searchSummariesHybrid } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'
import { RETRIEVAL_QUERY_INSTRUCTION } from '../core/tree/retrieve.mjs'

const arg = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : dflt
}
const DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const GOLD = arg('gold', 'bench/gold-120.jsonl')
const LIMIT = Number(arg('limit', '40'))
const OUT = arg('out', '')
const MODEL = arg('model', 'qwen3:8b')
const OLLAMA = arg('ollama', 'http://127.0.0.1:11434')
const CONC = Number(arg('conc', '3'))
const MAXQ = 3

const SYSTEM = `你是个人记忆库的查询改写器。用户会用口语回忆一件旧事，你要把它改写成适合检索技术笔记/对话记录的查询。
规则：
- 输出 JSON：{"queries":["...","...","..."]}，最多 3 条；
- 每条不超过 80 字，保留原意，补出可能的专业术语、英文名、命令名；
- 不要编造具体数字、日期、人名；不确定的用上位词；
- 三条之间尽量互补：一条偏关键词、一条偏完整陈述、一条偏同义改写；
- 不要解释，不要 markdown。`

async function rewrite(query) {
  const res = await fetch(`${OLLAMA.replace(/\/$/, '')}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, stream: false, think: false, format: 'json',
      options: { temperature: 0.2, num_predict: 400 },
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: `【口语回忆】\n${query}` },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error(`ollama ${res.status}`)
  const j = await res.json()
  let s = String(j?.message?.content || '')
  const a = s.indexOf('{'); const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) s = s.slice(a, b + 1)
  let parsed = null
  try { parsed = JSON.parse(s) } catch {}
  const qs = Array.isArray(parsed?.queries) ? parsed.queries : []
  return qs.map((x) => String(x ?? '').trim()).filter((x) => x && x.length <= 200 && x !== query).slice(0, MAXQ)
}

const all = readFileSync(GOLD, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
const gold = LIMIT > 0 ? all.slice(0, LIMIT) : all
const { createEmbedder } = await import(pathToFileURL('E:/dsh_work/lanxi/tools/semantic-search/embed.mjs').href)
const emb = await createEmbedder({ modelDir: 'E:/dsh_work/models/' })
const db = new DatabaseSync(DB, { readOnly: true })
const tok = createTokenizer()
const model = 'Xenova/bge-small-zh-v1.5'

// 并发改写
const rewrites = new Array(gold.length)
let next = 0
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < gold.length) {
    const i = next++
    try { rewrites[i] = await rewrite(gold[i].query) } catch (e) { rewrites[i] = []; console.error(`rewrite fail ${gold[i].id}: ${e.message}`) }
  }
}))

function rrfFuse(rankLists, weights) {
  const score = new Map()
  const first = new Map()
  rankLists.forEach((ids, wi) => {
    ids.forEach((id, rank) => {
      score.set(id, (score.get(id) || 0) + weights[wi] / (60 + rank + 1))
      if (!first.has(id)) first.set(id, wi)
    })
  })
  return [...score.entries()].sort((a, b) => b[1] - a[1] || first.get(a[0]) - first.get(b[0])).map(([id]) => id)
}

const rows = []
for (let i = 0; i < gold.length; i++) {
  const g = gold[i]
  const qs = [g.query, ...(rewrites[i] || [])]
  const vecs = await emb.embed(qs.map((q) => RETRIEVAL_QUERY_INSTRUCTION + q))
  const lists = qs.map((q, qi) => {
    const hits = searchSummariesHybrid(db, q, {
      limit: 20, expand: 1, tokenizer: tok, queryVec: vecs[qi], vectorModel: model,
    })
    return hits.map((h) => h.summary.id)
  })
  const base = lists[0]
  const rewriteLists = lists.slice(1)
  const fused = rrfFuse([base, ...rewriteLists], [1, ...rewriteLists.map(() => 0.7)])
  const bestRewrite = rewriteLists.length
    ? rewriteLists.map((ids) => ids.indexOf(g.gold[0])).filter((r) => r >= 0).sort((a, b) => a - b)[0] ?? -1
    : -1
  const rankOf = (ids) => ids.indexOf(g.gold[0])
  rows.push({
    id: g.id, type: g.type, rank: rankOf(base), fused: rankOf(fused),
    bestRewrite, rewrites: qs.slice(1),
  })
}

const hit5 = (k) => rows.filter((r) => r[k] >= 0 && r[k] < 5).length / rows.length
const mrr = (k) => rows.reduce((s, r) => s + (r[k] >= 0 ? 1 / (r[k] + 1) : 0), 0) / rows.length
const byType = {}
for (const t of ['semantic', 'real', 'ambiguous']) {
  const sub = rows.filter((r) => r.type === t)
  byType[t] = sub.length ? {
    n: sub.length,
    base: +(sub.filter((r) => r.rank >= 0 && r.rank < 5).length / sub.length).toFixed(3),
    fused: +(sub.filter((r) => r.fused >= 0 && r.fused < 5).length / sub.length).toFixed(3),
    bestRewrite: +(sub.filter((r) => r.bestRewrite >= 0 && r.bestRewrite < 5).length / sub.length).toFixed(3),
  } : null
}
const report = {
  gold: GOLD, n: rows.length, model,
  base: { hit5: +hit5('rank').toFixed(3), mrr: +mrr('rank').toFixed(3) },
  fused: { hit5: +hit5('fused').toFixed(3), mrr: +mrr('fused').toFixed(3) },
  oracleRewrite: { hit5: +hit5('bestRewrite').toFixed(3) },
  byType,
  rows,
}
if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2))
console.log(JSON.stringify({ ...report, rows: rows.slice(0, 12) }, null, 2))
db.close()

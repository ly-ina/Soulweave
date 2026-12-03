#!/usr/bin/env node
/**
 * dream-dup-audit.mjs —— 只读：引号词与干净同名成对时，边到底是不是重复。
 *
 * 输出四类（按 summary 级判断）：
 *   both     同一条摘要上引号边和干净边都有 → 纯重复，可删，不改排序
 *   wOnly    只有引号边 → 合并后是净新增证据
 *   cOnly    只有干净边（引号词在别处有边）→ 引号边不贡献
 *   tfDiff   两类边的 tf 分布
 *
 * 用法：node scripts/dream-dup-audit.mjs [--db path] [--json]
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'

const argv = process.argv.slice(2)
const arg = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : dflt
}
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const JSON_OUT = argv.includes('--json')
const db = new DatabaseSync(DB, { readOnly: true })

function unwrapTerm(t) {
  let s = String(t || '').trim()
  for (let i = 0; i < 3; i++) {
    const m = s.match(/^["'“”‘’「」『』\[\]【】()（）]+|["'“”‘’「」『』\[\]【】()（）]+$/g)
    if (!m) break
    const next = s.replace(/^["'“”‘’「」『』\[\]【】()（）]+|["'“”‘’「」『』\[\]【】()（）]+$/g, '').trim()
    if (next === s) break
    s = next
  }
  return s
}

const kws = db.prepare('SELECT id, term, scene, df FROM kw').all()
const byTerm = new Map()
for (const k of kws) {
  if (!byTerm.has(k.term)) byTerm.set(k.term, [])
  byTerm.get(k.term).push(k)
}
const linkStmt = db.prepare('SELECT summary_id, tf FROM kw_link WHERE kw_id=?')
const linksOf = new Map()
for (const k of kws) linksOf.set(k.id, linkStmt.all(k.id))

const stats = { pairs: 0, both: 0, wOnly: 0, cOnly: 0, scenesDiffer: 0 }
const tfW = []
const tfC = []
const samples = { both: [], wOnly: [] }
let wrappedTerms = 0
let wrappedLinks = 0

for (const w of kws) {
  const u = unwrapTerm(w.term)
  if (u === w.term) continue
  const twins = byTerm.get(u) || []
  if (!twins.length) continue
  wrappedTerms++
  const wl = linksOf.get(w.id) || []
  wrappedLinks += wl.length
  const cSet = new Set()
  for (const t of twins) for (const l of linksOf.get(t.id) || []) cSet.add(l.summary_id)
  stats.pairs++
  if (!twins.some((t) => t.scene === w.scene)) stats.scenesDiffer++
  for (const l of wl) {
    tfW.push(l.tf)
    if (cSet.has(l.summary_id)) {
      stats.both++
      if (samples.both.length < 10) samples.both.push(`${w.term} @ ${l.summary_id} tf=${l.tf}`)
    } else {
      stats.wOnly++
      if (samples.wOnly.length < 10) samples.wOnly.push(`${w.term}->${u} @ ${l.summary_id} tf=${l.tf}`)
    }
  }
  for (const t of twins) for (const l of linksOf.get(t.id) || []) tfC.push(l.tf)
}

const dist = (arr) => {
  const m = new Map()
  for (const v of arr) m.set(v, (m.get(v) || 0) + 1)
  return [...m.entries()].sort((a, b) => a[0] - b[0]).slice(0, 12)
}
const out = {
  db: DB,
  wrappedTermsWithTwin: wrappedTerms,
  wrappedLinks,
  pairs: stats.pairs,
  scenesDiffer: stats.scenesDiffer,
  bySummary: { both: stats.both, wOnly: stats.wOnly },
  tfWrapped: dist(tfW),
  tfClean: dist(tfC),
  samples,
}
if (JSON_OUT) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`库 ${DB}`)
  console.log(`有干净同名的引号词 ${wrappedTerms} 个 / ${wrappedLinks} 条边（跨 scene ${stats.scenesDiffer}）`)
  console.log(`按摘要判：两边都有 ${stats.both}（纯重复，可删）；只有引号边 ${stats.wOnly}（合并是净新增）`)
  console.log(`引号边 tf 分布 ${JSON.stringify(out.tfWrapped)}`)
  console.log(`干净边 tf 分布 ${JSON.stringify(out.tfClean)}`)
  console.log(`both 样例：${samples.both.join(' · ')}`)
  console.log(`wOnly 样例：${samples.wOnly.join(' · ')}`)
}

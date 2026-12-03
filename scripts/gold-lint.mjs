#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/gold-lint.mjs —— gold 集的机械校验（只读）。
 *
 * 查：字段完整 / id 唯一且格式对 / gold 都在库里 / query 不重复 /
 *     每类数量 / 实词重叠分布（分词器算 query ∩ gold summary 内容词）。
 *
 * 用法：
 *   node scripts/gold-lint.mjs                                  # bench/gold-120.jsonl
 *   node scripts/gold-lint.mjs --file=bench/gold-50.jsonl
 *   node scripts/gold-lint.mjs --min-total=120 --min-semantic=40 --semantic-max-overlap=1
 *
 * 退出码：0 = 全过；1 = 有硬错误（字段/唯一性/库里查不到/数量不足/semantic 重叠超标）。
 */
import '../io-node.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createTokenizer } from '../core/tree/terms.mjs'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const FILE = arg('file', 'bench/gold-120.jsonl')
const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const MIN_TOTAL = Number(arg('min-total', 120))
const MIN_SEMANTIC = Number(arg('min-semantic', 40))
const SEM_MAX_OVERLAP = Number(arg('semantic-max-overlap', 1))
// 老 50 条是既有基线，不改也不拿来卡新标准；新追加的部分（id >= strict-from）才按新规则硬判。
const STRICT_FROM = Number(arg('strict-from', 51))
const isNew = (it) => Number(String(it.id).slice(1)) >= STRICT_FROM
const TYPES = new Set(['semantic', 'real', 'ambiguous'])
const FIELDS = new Set(['id', 'query', 'gold', 'type', 'source'])

const errors = []
const legacy = []
const fail = (id, msg) => errors.push(`${id}: ${msg}`)

// ---- 读文件 ----
const raw = readFileSync(FILE, 'utf8')
const items = []
raw.split('\n').forEach((line, i) => {
  if (!line.trim()) return
  let it
  try { it = JSON.parse(line) } catch { fail(`L${i + 1}`, '不是合法 JSON'); return }
  if (typeof it !== 'object' || it === null) { fail(`L${i + 1}`, '不是对象'); return }
  const extra = Object.keys(it).filter((k) => !FIELDS.has(k))
  const miss = ['id', 'query', 'gold', 'type', 'source'].filter((k) => !(k in it))
  if (extra.length) fail(`L${i + 1}`, `多余字段 ${extra.join(',')}`)
  if (miss.length) fail(`L${i + 1}`, `缺字段 ${miss.join(',')}`)
  items.push(it)
})
if (!items.length) { console.error(`空文件：${FILE}`); process.exit(1) }

// ---- id / 字段 / 唯一性 ----
const ids = new Set()
const queries = new Map()
for (const it of items) {
  if (!/^g\d{3,}$/.test(String(it.id || ''))) fail(it.id, 'id 格式应为 gNNN')
  if (ids.has(it.id)) fail(it.id, 'id 重复')
  ids.add(it.id)
  if (typeof it.query !== 'string' || !it.query.trim()) fail(it.id, 'query 为空')
  const qk = String(it.query || '').trim()
  if (queries.has(qk)) fail(it.id, `query 与 ${queries.get(qk)} 重复`)
  queries.set(qk, it.id)
  if (!TYPES.has(it.type)) fail(it.id, `type 非法：${it.type}`)
  if (!Array.isArray(it.gold) || !it.gold.length) fail(it.id, 'gold 必须是非空数组')
  if (it.type === 'ambiguous' && Array.isArray(it.gold) && it.gold.length < 2) {
    const msg = 'ambiguous gold 应 ≥2 条'
    if (isNew(it)) fail(it.id, msg); else legacy.push(`${it.id} ${msg}`)
  }
  if (!String(it.source || '').trim()) fail(it.id, 'source 为空')
}

// ---- 库里存在性 + id 排序 ----
const db = new DatabaseSync(DB_PATH, { readOnly: true })
const has = db.prepare('SELECT 1 x FROM summary WHERE id = ?')
const getText = db.prepare('SELECT text FROM summary WHERE id = ?')
for (const it of items) {
  for (const g of it.gold || []) {
    if (!has.get(g)) fail(it.id, `gold 不在库里：${g}`)
  }
}
const seq = items.map((it) => Number(String(it.id).slice(1))).sort((a, b) => a - b)
for (let i = 1; i < seq.length; i++) {
  if (seq[i] === seq[i - 1]) fail(`g${seq[i]}`, '编号重复')
}

// ---- 类型统计 ----
const byType = { semantic: 0, real: 0, ambiguous: 0 }
for (const it of items) byType[it.type] = (byType[it.type] || 0) + 1
if (items.length < MIN_TOTAL) fail('总计', `只有 ${items.length} 条，低于 ${MIN_TOTAL}`)
if ((byType.semantic || 0) < MIN_SEMANTIC) fail('semantic', `只有 ${byType.semantic} 条，低于 ${MIN_SEMANTIC}`)

// ---- 实词重叠（分词器内容词）----
const tok = createTokenizer()
const hist = new Map() // overlap -> count
const byTypeHist = {}
const violations = []
const legacyOv = []
for (const it of items) {
  const q = new Set(tok.tokenize(it.query))
  let maxOv = 0
  const detail = []
  for (const g of it.gold || []) {
    const row = getText.get(g)
    if (!row) continue
    const s = new Set(tok.tokenize(row.text))
    const ov = [...q].filter((w) => s.has(w))
    if (ov.length > maxOv) maxOv = ov.length
    detail.push({ gold: g, ov })
  }
  it._ov = { max: maxOv, detail }
  hist.set(maxOv, (hist.get(maxOv) || 0) + 1)
  byTypeHist[it.type] ||= new Map()
  byTypeHist[it.type].set(maxOv, (byTypeHist[it.type].get(maxOv) || 0) + 1)
  if (it.type === 'semantic' && maxOv > SEM_MAX_OVERLAP) {
    const msg = `${it.id} 重叠 ${maxOv}：${detail.flatMap((d) => d.ov).join(',')} — ${it.query}`
    if (isNew(it)) violations.push(msg); else legacyOv.push(msg)
  }
}
if (violations.length) fail('semantic', `${violations.length} 条重叠超过 ${SEM_MAX_OVERLAP}`)

// ---- 输出 ----
const pct = (n) => ((n / items.length) * 100).toFixed(0).padStart(3)
console.log(`文件 ${FILE}`)
console.log(`总 ${items.length} 条 · semantic ${byType.semantic} · real ${byType.real} · ambiguous ${byType.ambiguous}`)
console.log(`id g${String(seq[0]).padStart(3, '0')} … g${String(seq[seq.length - 1]).padStart(3, '0')}`)
console.log('\n实词重叠直方图（query ∩ gold summary，分词器内容词）：')
for (const k of [...hist.keys()].sort((a, b) => a - b)) {
  console.log(`  ${k} 个重叠  ${String(hist.get(k)).padStart(3)} 条  ${pct(hist.get(k))}%`)
}
console.log('\n按类型（最大重叠）：')
for (const t of TYPES) {
  const h = byTypeHist[t]
  if (!h) continue
  const parts = [...h.keys()].sort((a, b) => a - b).map((k) => `${k}:${h.get(k)}`)
  console.log(`  ${t.padEnd(9)} ${parts.join('  ')}`)
}
if (violations.length) {
  console.log('\nsemantic 重叠超标（新题）：')
  for (const v of violations) console.log('  ' + v)
}
if (legacyOv.length || legacy.length) {
  console.log(`\n遗留 g001–g0${STRICT_FROM - 1}（不改，仅记录，不参与新标准判定）：`)
  for (const v of legacyOv) console.log('  ' + v)
  for (const v of legacy) console.log('  ' + v)
}
if (errors.length) {
  console.log(`\n✗ ${errors.length} 个错误：`)
  for (const e of errors) console.log('  ' + e)
  db.close()
  process.exit(1)
}
console.log('\n✓ lint 通过')
db.close()

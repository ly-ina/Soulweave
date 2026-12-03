#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/build-term-clusters.mjs —— 用 kw_vec 做词簇，填 term_cluster。
 *
 * 2026-11-29 第一轮教训（纳：噪声可以合并，但不能只看常见词/向量）：
 *   裸向量 cos>=0.90 会把反义词并一起：左边/右边 0.954、上午/下午 0.932、
 *   三分之一/三分之二 0.919；英文短缩写在 bge 里更是退化（PowerShell × CDP = 1.0000）。
 *   所以向量只做候选，不单独定案。分三档：
 *     A 归一化同形：去掉引号/括号/标点后同一个词（"CDP / CDP" / ["CDP）—— 纯噪声，直接并。
 *     B 形态变体：同为中文、canonical 一个包含另一个、且 cos>=0.90（哈哈/哈哈哈，一点点/一点一点）。
 *     C 语义候选：中文、非包含、cos>=0.90、且共现 PMI<=0 —— 只报告，不自动并（反义词混在这里）。
 *
 * 用法：
 *   node scripts/build-term-clusters.mjs                    # 只报告
 *   node scripts/build-term-clusters.mjs --apply            # 写 term_cluster（A+B）
 *   node scripts/build-term-clusters.mjs --sample=30 --json=x.json
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { writeFileSync } from 'node:fs'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
function arg(name, fallback) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))
  if (!hit) return fallback
  return hit.includes('=') ? hit.slice(name.length + 3) : '1'
}

const DB_PATH = arg('db', DEFAULT_DB)
const COS = Number(arg('cos', 0.9))
const PMI_MAX = Number(arg('pmi-max', 0))
const SAMPLE = Number(arg('sample', 30))
const APPLY = arg('apply', '0') === '1'
// B 档（形态变体）实测对 gold-50 无增益（2026-11-29），默认只落 A 档归一化。
// 需要复现旧结果时传 --tier=ab。
const USE_B = String(arg('tier', 'a')).includes('b')
const JSON_OUT = arg('json', '')

const CJK = /[\u4e00-\u9fff]/
const canon = (t) =>
  String(t)
    .toLowerCase()
    .replace(/[^\u4e00-\u9fffa-z0-9]/g, '')

const db = new DatabaseSync(DB_PATH)
db.exec(`
  CREATE TABLE IF NOT EXISTS term_cluster (
    term TEXT PRIMARY KEY,
    cluster_id INTEGER NOT NULL,
    size INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS term_cluster_c ON term_cluster(cluster_id);
`)
const N = Number(db.prepare('SELECT COUNT(*) AS n FROM summary').get()?.n) || 1
const rows = db.prepare(
  `SELECT v.term, v.vec, v.dim, SUM(k.df) AS df
     FROM kw_vec v JOIN kw k ON k.term = v.term
    GROUP BY v.term ORDER BY df DESC`,
).all()
if (!rows.length) {
  console.error('kw_vec 是空的，先跑 scripts/build-term-vectors.mjs')
  process.exit(1)
}

const n = rows.length
const dim = rows[0].dim
const terms = new Array(n)
const dfArr = new Float64Array(n)
const canonArr = new Array(n)
const vecs = new Float32Array(n * dim)
for (let i = 0; i < n; i++) {
  const r = rows[i]
  if (r.dim !== dim) throw new Error(`维度不一致：${r.term} ${r.dim} != ${dim}`)
  terms[i] = r.term
  dfArr[i] = Number(r.df) || 1
  canonArr[i] = canon(r.term)
  const f = new Float32Array(r.vec.buffer, r.vec.byteOffset, r.dim)
  let norm = 0
  for (let d = 0; d < dim; d++) norm += f[d] * f[d]
  norm = Math.sqrt(norm) || 1
  for (let d = 0; d < dim; d++) vecs[i * dim + d] = f[d] / norm
}
const cosOf = (i, j) => {
  const oi = i * dim, oj = j * dim
  let s = 0
  for (let d = 0; d < dim; d++) s += vecs[oi + d] * vecs[oj + d]
  return s
}

// ---- 共现（只用来挡「互补」）----
const summOf = new Map()
for (const l of db.prepare('SELECT l.summary_id AS sid, k.term FROM kw_link l JOIN kw k ON k.id=l.kw_id').all()) {
  if (!summOf.has(l.term)) summOf.set(l.term, new Set())
  summOf.get(l.term).add(l.sid)
}
function pmiOf(i, j) {
  const a = summOf.get(terms[i]), b = summOf.get(terms[j])
  if (!a || !b) return 0
  let co = 0
  for (const x of a) if (b.has(x)) co++
  if (!co) return -Infinity
  return Math.log((co * N) / (dfArr[i] * dfArr[j]))
}

// ---- union-find ----
const parent = new Int32Array(n)
for (let i = 0; i < n; i++) parent[i] = i
function find(x) {
  while (parent[x] !== x) {
    parent[x] = parent[parent[x]]
    x = parent[x]
  }
  return x
}
const link = (a, b) => {
  const ra = find(a), rb = find(b)
  if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb)
}

// A：归一化同形
const byCanon = new Map()
for (let i = 0; i < n; i++) {
  const c = canonArr[i]
  if (!c) continue
  if (!byCanon.has(c)) byCanon.set(c, [])
  byCanon.get(c).push(i)
}
let aMerged = 0
for (const ids of byCanon.values()) {
  for (let k = 1; k < ids.length; k++) { link(ids[0], ids[k]); aMerged++ }
}

// 包含关系不等于同义：CDP验证 是 验证 的一种（下位词），不能并。
// 只放行「短词 + 虚词/量词/语气」或「短词里的字重复一遍」这两种形态变体。
const FUNC_CHARS = new Set('的了着过们一不很就都也还又再最更太呢吗啊吧呀哦嘛么点儿个子上下里来说去')
const safeExtra = (shortC, longC) => {
  const extra = longC.replace(shortC, '')
  if (!extra) return false
  for (const ch of extra) if (!FUNC_CHARS.has(ch) && !shortC.includes(ch)) return false
  return true
}

// B：中文形态变体（canonical 包含 + 安全增量 + cos）
let bMerged = 0
const tierB = []
for (let i = 0; i < n; i++) {
  if (!CJK.test(terms[i])) continue
  const ci = canonArr[i]
  if (ci.length < 2) continue
  for (let j = i + 1; j < n; j++) {
    if (!CJK.test(terms[j])) continue
    const cj = canonArr[j]
    if (cj.length < 2 || ci === cj) continue
    const contains = ci.includes(cj) || cj.includes(ci)
    if (!contains) continue
    if (!safeExtra(ci.length < cj.length ? ci : cj, ci.length < cj.length ? cj : ci)) continue
    const s = cosOf(i, j)
    if (s >= COS) { tierB.push([Number(s.toFixed(4)), terms[i], terms[j]]); if (USE_B) { link(i, j); bMerged++ } }
  }
}

// C：语义候选（只报告）
const tierC = []
for (let i = 0; i < n; i++) {
  if (!CJK.test(terms[i])) continue
  const ci = canonArr[i]
  for (let j = i + 1; j < n; j++) {
    if (!CJK.test(terms[j])) continue
    const cj = canonArr[j]
    if (ci === cj || ci.includes(cj) || cj.includes(ci)) continue
    const s = cosOf(i, j)
    if (s < COS) continue
    const pmi = pmiOf(i, j)
    if (pmi > PMI_MAX) continue
    tierC.push([Number(s.toFixed(4)), terms[i], terms[j], Number.isFinite(pmi) ? Number(pmi.toFixed(2)) : null])
  }
}
tierC.sort((a, b) => b[0] - a[0])
tierB.sort((a, b) => b[0] - a[0])

// ---- 汇总 ----
const groups = new Map()
for (let i = 0; i < n; i++) {
  const r = find(i)
  if (!groups.has(r)) groups.set(r, [])
  groups.get(r).push(i)
}
const clusters = [...groups.values()]
  .map((idxs) => ({
    terms: idxs.map((i) => terms[i]),
    dfSum: idxs.reduce((a, i) => a + dfArr[i], 0),
  }))
  .sort((a, b) => b.terms.length - a.terms.length || b.dfSum - a.dfSum)
const multi = clusters.filter((c) => c.terms.length > 1)
const sizes = multi.map((c) => c.terms.length)

console.log(`词 ${n} · dim ${dim} · cos>=${COS} · A 归一化合并 ${aMerged} · B 形态变体合并 ${bMerged}`)
console.log(`簇 ${clusters.length}（多词簇 ${multi.length}，单词 ${clusters.length - multi.length}）`)
if (sizes.length) console.log(`多词簇：最大 ${Math.max(...sizes)} · 平均 ${(sizes.reduce((a, b) => a + b, 0) / sizes.length).toFixed(2)}`)
console.log(`\n---- 前 ${SAMPLE} 个多词簇 ----`)
for (const c of multi.slice(0, SAMPLE)) console.log(`[${c.terms.length}] ${c.terms.join(' / ')}`)
console.log(`\n---- 形态变体样本（B）----`)
for (const [s, a, b] of tierB.slice(0, 15)) console.log(s.toFixed(3), a, '~', b)
console.log(`\n---- 语义候选（C，共 ${tierC.length} 对，只报告不并）----`)
for (const [s, a, b, pmi] of tierC.slice(0, 25)) console.log(s.toFixed(3), a, '~', b, `pmi=${pmi}`)

if (JSON_OUT) {
  writeFileSync(JSON_OUT, JSON.stringify({ clusters, tierB, tierC }, null, 2), 'utf8')
  console.log(`\n完整结果 → ${JSON_OUT}`)
}

if (APPLY) {
  const now = Date.now()
  const ins = db.prepare('INSERT INTO term_cluster(term, cluster_id, size, updated_at) VALUES (?,?,?,?)')
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('DELETE FROM term_cluster')
    let cid = 0
    for (const c of clusters) {
      for (const t of c.terms) ins.run(t, cid, c.terms.length, now)
      cid++
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  console.log(`\n已写 term_cluster：${clusters.length} 簇 / ${n} 词`)
}
db.close()

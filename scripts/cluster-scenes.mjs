#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/cluster-scenes.mjs —— 用 summary 向量给高频词分语境簇（dry-run 优先）。
 *
 * 定位：向量是**判断器**，不是检索器。它在这里只判断一件事：
 * 「同一个词出现在不同语境里，能不能被分开」。判断结果以后写进 kw.scene，
 * 检索端只认 scene，不再需要向量。图长密之后，这一步就可以不再跑。
 *
 * 现在只做观察：给定词，取它所有 summary 的向量，k-means 分 k 簇，
 * 打印每簇大小 + 离中心最近的几条摘要。确认簇有意义，再谈写库。
 *
 * 用法：
 *   node scripts/cluster-scenes.mjs --term=重启 --k=3
 *   node scripts/cluster-scenes.mjs --term=压缩 --k=4 --per=4
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const DB_PATH = arg('db', DEFAULT_DB)
const TERM = arg('term', '重启')
const K = Number(arg('k', 3))
const PER = Number(arg('per', 3))

function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function dot(a, b) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}
function dist2(a, b) {
  let s = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i]
    s += d * d
  }
  return s
}
function centroid(vecs) {
  const dim = vecs[0].length
  const c = new Float32Array(dim)
  for (const v of vecs) for (let i = 0; i < dim; i++) c[i] += v[i] / vecs.length
  return c
}

const db = new DatabaseSync(DB_PATH, { readOnly: true })
const rows = db
  .prepare(
    `SELECT s.id, s.text, s.t, v.vec
       FROM kw k
       JOIN kw_link l ON l.kw_id = k.id
       JOIN summary s ON s.id = l.summary_id
       JOIN summary_vec v ON v.summary_id = s.id
      WHERE k.term = ? AND k.scene = ''
      ORDER BY s.t ASC`,
  )
  .all(TERM)
if (!rows.length) {
  console.error(`词「${TERM}」没有带向量的 link。`)
  process.exit(1)
}
console.log(`词「${TERM}」：${rows.length} 条 summary，k=${K}`)

const vecs = rows.map((r) => new Float32Array(r.vec.buffer, r.vec.byteOffset, Math.floor(r.vec.byteLength / 4)))
const rand = rng(20261128)

// k-means++ 简化：第一个随机，之后选距已选中心最远的
const centers = [vecs[Math.floor(rand() * vecs.length)]]
while (centers.length < K) {
  let best = -1
  let bestD = -1
  for (let i = 0; i < vecs.length; i++) {
    let d = Infinity
    for (const c of centers) d = Math.min(d, dist2(vecs[i], c))
    if (d > bestD) {
      bestD = d
      best = i
    }
  }
  centers.push(vecs[best])
}

let assign = new Array(vecs.length).fill(0)
for (let iter = 0; iter < 15; iter++) {
  let moved = 0
  for (let i = 0; i < vecs.length; i++) {
    let best = 0
    let bestD = Infinity
    for (let c = 0; c < centers.length; c++) {
      const d = dist2(vecs[i], centers[c])
      if (d < bestD) {
        bestD = d
        best = c
      }
    }
    if (assign[i] !== best) moved++
    assign[i] = best
  }
  for (let c = 0; c < centers.length; c++) {
    const members = vecs.filter((_, i) => assign[i] === c)
    if (members.length) centers[c] = centroid(members)
  }
  if (!moved) break
}

const clusters = Array.from({ length: K }, () => [])
for (let i = 0; i < rows.length; i++) clusters[assign[i]].push(i)

for (let c = 0; c < K; c++) {
  const idx = clusters[c]
  const sims = idx.map((i) => ({ i, sim: dot(vecs[i], centers[c]) })).sort((a, b) => b.sim - a.sim)
  console.log(`\n--- 簇 ${c + 1}：${idx.length} 条 ---`)
  for (const x of sims.slice(0, PER)) {
    const r = rows[x.i]
    console.log(`  [${new Date(Number(r.t)).toISOString().slice(0, 16).replace('T', ' ')}] ${r.text.slice(0, 100)}`)
  }
}
db.close()

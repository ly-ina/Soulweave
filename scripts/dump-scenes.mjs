#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dump-scenes.mjs —— 打印某个词各 scene 簇的代表摘要（离中心最近几条）。
 * 用途：人工标注 probe 集之前，先看清每个簇到底装了什么。
 *
 *   node scripts/dump-scenes.mjs --terms=小小,压缩,记忆 --per=3
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const MODEL = arg('model', 'Xenova/bge-small-zh-v1.5')
const TERMS = String(arg('terms', '小小,压缩')).split(',').map((s) => s.trim()).filter(Boolean)
const PER = Number(arg('per', 3))

const db = new DatabaseSync(DB_PATH, { readOnly: true })

function vecOf(blob) {
  if (!blob || blob.byteLength < 4) return null
  return new Float32Array(blob.buffer, blob.byteOffset, Math.floor(blob.byteLength / 4))
}
function norm(v) {
  let n2 = 0
  for (let i = 0; i < v.length; i++) n2 += v[i] * v[i]
  const n = Math.sqrt(n2) || 1
  for (let i = 0; i < v.length; i++) v[i] /= n
  return v
}
function dot(a, b) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

for (const term of TERMS) {
  const rows = db.prepare(`
    SELECT k.scene AS scene, l.summary_id AS sid, s.text AS text, v.vec AS vec
    FROM kw k
    JOIN kw_link l ON l.kw_id = k.id
    JOIN summary s ON s.id = l.summary_id
    JOIN summary_vec v ON v.summary_id = l.summary_id
    WHERE k.term = ? AND v.model = ?
  `).all(term.toLowerCase(), MODEL)
  console.log(`\n### ${term}  (${rows.length} 条带向量)`)
  if (!rows.length) continue
  const byScene = new Map()
  for (const r of rows) {
    const sc = r.scene ?? ''
    if (!byScene.has(sc)) byScene.set(sc, [])
    byScene.get(sc).push(r)
  }
  for (const [sc, list] of [...byScene.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const vecs = list.map((r) => norm(new Float32Array(vecOf(r.vec))))
    const dim = vecs[0].length
    const c = new Float32Array(dim)
    for (const v of vecs) for (let i = 0; i < dim; i++) c[i] += v[i] / vecs.length
    norm(c)
    const ranked = list
      .map((r, i) => ({ r, sim: dot(c, vecs[i]) }))
      .sort((a, b) => b.sim - a.sim)
      .slice(0, PER)
    console.log(`  [${sc || '(空)'}] n=${list.length}`)
    for (const { r, sim } of ranked) {
      console.log(`    ${sim.toFixed(3)} ${String(r.text).replace(/\s+/g, ' ').slice(0, 80)}`)
    }
  }
}
db.close()

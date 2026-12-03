#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/bench-qprefix.mjs —— bge 检索指令前缀的对照片（bench-only）。
 *
 * 背景：`summary_vec` 落库时是「文档」编码；查询侧如果直接编原句，
 * bge-zh-v1.5 的检索指令没带上，等于非对称检索少了一半训练条件。
 * 这里不换模型，只对比 query 前加官方检索指令后的 R@5 / Hit@1。
 *
 * 用法：
 *   node scripts/bench-qprefix.mjs
 *   node scripts/bench-qprefix.mjs --gold=bench/gold-120.jsonl --out=E:/tmp/qprefix.json
 */
import '../io-node.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const GOLD = arg('gold', 'bench/gold-120.jsonl')
const OUT = arg('out', '')
const EMBEDDER = arg('embedder', 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs')
const MODEL_DIR = arg('model', 'E:/dsh_work/models/')
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'
const K = 5
const SEED = Number(arg('seed', '20261129'))

const QUERY_PREFIX = '为这个句子生成表示以用于检索相关文章：'

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}
function decodeVec(blob) {
  if (!blob) return null
  const u8 = blob instanceof Uint8Array ? blob : new Uint8Array(blob)
  const copy = new Uint8Array(u8.byteLength)
  copy.set(u8)
  return new Float32Array(copy.buffer)
}
const cosine = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function shuffled(n, rand) {
  const a = [...Array(n).keys()]
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

const gold = readFileSync(GOLD, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l))
const db = new DatabaseSync(DB_PATH)
const vecById = new Map()
for (const r of db.prepare('SELECT summary_id, vec FROM summary_vec WHERE model = ?').all(MODEL_ID)) {
  const v = decodeVec(r.vec)
  if (v) vecById.set(r.summary_id, v)
}
const ids = [...vecById.keys()]
db.close()

const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL_DIR })

async function evalVariant(prefix, subset) {
  const qVecs = await emb.embed(subset.map((i) => prefix + gold[i].query))
  return subset.map((i, j) => {
    const gs = new Set(gold[i].gold)
    const scored = ids.map((id) => ({ id, sim: cosine(qVecs[j], vecById.get(id)) }))
    scored.sort((a, b) => b.sim - a.sim)
    const top = scored.slice(0, K)
    const hit = top.filter((x) => gs.has(x.id)).length
    return {
      i,
      type: gold[i].type,
      recall: hit / Math.min(gs.size, K),
      hit1: gs.has(top[0]?.id) ? 1 : 0,
      at5: top.filter((x) => gs.has(x.id)).length,
    }
  })
}

const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0)
function stats(rows) {
  const out = { n: rows.length, recall: +mean(rows.map((r) => r.recall)).toFixed(3), hit1: +mean(rows.map((r) => r.hit1)).toFixed(3) }
  for (const type of ['real', 'semantic', 'ambiguous']) {
    const sub = rows.filter((r) => r.type === type)
    out[type] = { n: sub.length, recall: +mean(sub.map((r) => r.recall)).toFixed(3), hit1: +mean(sub.map((r) => r.hit1)).toFixed(3), hits: sub.reduce((s, r) => s + r.at5, 0) }
  }
  return out
}

const idx = [...gold.keys()]
const raw = stats(await evalVariant('', idx))
const zh = stats(await evalVariant(QUERY_PREFIX, idx))
console.log(`gold ${gold.length} · vec ${ids.length}`)
for (const [name, s] of [['raw', raw], ['zh ', zh]]) {
  console.log(`${name} all R@5 ${s.recall} H@1 ${s.hit1} | sem ${s.semantic.recall} (${s.semantic.hits}/${s.semantic.n}) H@1 ${s.semantic.hit1} | real ${s.real.recall} | amb ${s.ambiguous.recall}`)
}
console.log(`Δ all ${(zh.recall - raw.recall).toFixed(3)} · sem ${(zh.semantic.recall - raw.semantic.recall).toFixed(3)} · real ${(zh.real.recall - raw.real.recall).toFixed(3)} · amb ${(zh.ambiguous.recall - raw.ambiguous.recall).toFixed(3)}`)

// 5 seed 分层 60/40：只在 40% 上比 direction。
const stability = []
for (let s = 0; s < 5; s++) {
  const rand = mulberry32(SEED + s * 7919)
  const test = []
  for (const type of ['real', 'semantic', 'ambiguous']) {
    const pool = idx.filter((i) => gold[i].type === type)
    const cut = Math.floor(pool.length * 0.6)
    for (const j of shuffled(pool.length, rand).slice(cut)) test.push(pool[j])
  }
  const r = stats(await evalVariant('', test))
  const z = stats(await evalVariant(QUERY_PREFIX, test))
  const row = {
    seed: SEED + s * 7919,
    semDelta: +(z.semantic.recall - r.semantic.recall).toFixed(3),
    allDelta: +(z.recall - r.recall).toFixed(3),
    realDelta: +(z.real.recall - r.real.recall).toFixed(3),
    semN: r.semantic.n,
  }
  stability.push(row)
  console.log(`seed ${row.seed} sem Δ${row.semDelta >= 0 ? '+' : ''}${row.semDelta} (n=${row.semN}) all Δ${row.allDelta >= 0 ? '+' : ''}${row.allDelta} real Δ${row.realDelta >= 0 ? '+' : ''}${row.realDelta}`)
}
const sameDir = stability.filter((x) => x.semDelta > 0).length
console.log(`semantic 同向：${sameDir}/5`)

const outPath = OUT || `E:/dsh_work/lanxi/tmp/qprefix-${stamp()}.json`
writeFileSync(outPath, JSON.stringify({ db: DB_PATH, gold: GOLD, model: MODEL_ID, prefix: QUERY_PREFIX, raw, zh, stability }, null, 2), 'utf8')
console.log(`JSON → ${outPath}`)
emb.close?.()

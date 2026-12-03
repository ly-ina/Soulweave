#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/build-scenes.mjs —— 用向量给高频词分语境簇，写进 kw.scene。
 *
 * 定位：向量是判断器。它只判断「同一个词的不同用法能不能分开」，
 * 判断一次就沉淀成图结构（kw.scene），以后检索不依赖向量。
 * 图长密之后这一步可以不再跑。
 *
 * 规则：
 *   - 只处理 df ≥ --min-df 的词（默认 20），低频词 scene 留空；
 *   - 每个词独立 k-means（k 按 df 定：<50 → 2，<200 → 3，否则 4）；
 *   - 小于 --min-size（默认 8）的簇并回最大簇，避免碎片；
 *   - 原 kw 行留作 c0，新簇插 (term, 'c1'..) 新行，kw_link 改指向；
 *   - 写入前 VACUUM INTO 备份，--apply 才落库，默认 dry-run。
 *
 * 用法：
 *   node scripts/build-scenes.mjs --limit=20          # dry-run 看前 20 个词
 *   node scripts/build-scenes.mjs --apply             # 全量写入（先自动备份）
 *   node scripts/build-scenes.mjs --apply --min-df=50 # 只做更高频词
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { ensureTreeSchema } from '../core/tree/schema.mjs'
import { statSync, mkdirSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const DB_PATH = arg('db', DEFAULT_DB)
const MIN_DF = Number(arg('min-df', 5))
const MIN_SIZE = Number(arg('min-size', 3))
const LIMIT = Number(arg('limit', 0))
const REMAP_MIN = Number(arg('remap-min', 0.8))
const APPLY = process.argv.includes('--apply') || arg('apply', '0') === '1'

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
function dist2(a, b) {
  let s = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i]
    s += d * d
  }
  return s
}
function centroid(vecs) {
  const c = new Float32Array(vecs[0].length)
  for (const v of vecs) for (let i = 0; i < v.length; i++) c[i] += v[i] / vecs.length
  return c
}
function normalize(v) {
  let n2 = 0
  for (let i = 0; i < v.length; i++) n2 += v[i] * v[i]
  const nv = Math.sqrt(n2)
  if (!nv) return v
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i++) out[i] = v[i] / nv
  return out
}
function cos(a, b) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}
function blobToVec(buf, dim) {
  if (!buf || buf.byteLength < 4) return null
  const n = dim || Math.floor(buf.byteLength / 4)
  return new Float32Array(buf.buffer, buf.byteOffset, n)
}
function kmeans(vecs, k, seed) {
  const rand = rng(seed)
  const centers = [vecs[Math.floor(rand() * vecs.length)]]
  while (centers.length < k) {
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
  const assign = new Array(vecs.length).fill(0)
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
  return assign
}

// 稳定种子：同一个词每次重跑得到同样的初始化，便于对比
function hashTerm(term) {
  let h = 0
  for (let i = 0; i < term.length; i += 1) h = (h * 31 + term.charCodeAt(i)) % 100000
  return h
}

const db = new DatabaseSync(DB_PATH)
ensureTreeSchema(db)
const MODEL =
  arg('model', '') || db.prepare('SELECT model FROM summary_vec LIMIT 1').get()?.model || 'unknown'
const getOldCenters = db.prepare(
  'SELECT scene, n, centroid, dim FROM kw_scene WHERE term = ? AND model = ? ORDER BY n DESC',
)

/**
 * 标签稳定化：新簇中心与旧的 (term, scene) 中心做余弦匹配，匹配上的沿用旧名；
 * 匹配不上的按簇大小顺序取最小空闲 cN。这样 k-means 的重排不会改 scene 名字。
 */
function assignSceneNames(term, fresh) {
  const names = new Array(fresh.length).fill(null)
  const used = new Set()
  const old = getOldCenters.all(term, MODEL)
  if (old.length) {
    const pairs = []
    for (let i = 0; i < fresh.length; i++) {
      for (let j = 0; j < old.length; j++) {
        const ov = blobToVec(old[j].centroid, old[j].dim)
        if (!ov || ov.length !== fresh[i].vec.length) continue
        pairs.push({ i, j, s: cos(fresh[i].vec, ov) })
      }
    }
    pairs.sort((a, b) => b.s - a.s)
    for (const p of pairs) {
      if (names[p.i] || used.has(p.j) || p.s < REMAP_MIN) continue
      names[p.i] = old[p.j].scene
      used.add(p.j)
    }
  }
  let next = 0
  for (let i = 0; i < fresh.length; i++) {
    if (names[i]) continue
    while (used.has(`c${next}`)) next++
    names[i] = `c${next}`
    used.add(`c${next}`)
  }
  return names
}

// 幂等：按 term 汇总 df，不看 scene。重复跑时已分过簇的词也重新聚一遍，
// 新写入的 staging 行（scene=''）会一起被吸收（2026-11-28 修）。
const words = db
  .prepare(
    `SELECT term, SUM(df) AS df FROM kw
      GROUP BY term HAVING SUM(df) >= ?
      ORDER BY df DESC`,
  )
  .all(MIN_DF)
const targets = LIMIT > 0 ? words.slice(0, LIMIT) : words
console.log(`待分词 ${words.length} 个（df ≥ ${MIN_DF}），本次处理 ${targets.length} 个 · ${APPLY ? 'APPLY' : 'DRY-RUN'}`)

const getLinks = db.prepare(
  `SELECT DISTINCT l.summary_id, v.vec
     FROM kw k
     JOIN kw_link l ON l.kw_id = k.id
     JOIN summary_vec v ON v.summary_id = l.summary_id
    WHERE k.term = ? ORDER BY l.summary_id`,
)
const getText = db.prepare('SELECT text FROM summary WHERE id = ?')
function vecOf(row) {
  return new Float32Array(row.vec.buffer, row.vec.byteOffset, Math.floor(row.vec.byteLength / 4))
}

let appliedWords = 0
let appliedLinks = 0
const plan = []
for (const w of targets) {
  const links = getLinks.all(w.term)
  if (links.length < MIN_SIZE * 2) continue
  const k = w.df < 50 ? 2 : w.df < 200 ? 3 : 4
  const vecs = links.map((r) => new Float32Array(r.vec.buffer, r.vec.byteOffset, Math.floor(r.vec.byteLength / 4)))
  const assign = kmeans(vecs, k, 20261128 + hashTerm(w.term))
  // 小簇并回最大簇
  const sizes = Array.from({ length: k }, (_, c) => assign.filter((x) => x === c).length)
  const big = sizes.indexOf(Math.max(...sizes))
  for (let i = 0; i < assign.length; i++) if (sizes[assign[i]] < MIN_SIZE) assign[i] = big
  const finalSizes = new Map()
  for (const a of assign) finalSizes.set(a, (finalSizes.get(a) || 0) + 1)
  // 标签稳定化：按簇大小降序编号（c0 = 最大簇），否则 k-means 标签顺序
  // 每次重跑都会漂，probe/文档里的 c0/c1 就对不上了（2026-11-28 踩过）。
  const realClusters = [...finalSizes.entries()]
    .filter(([, n]) => n >= MIN_SIZE)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
  if (realClusters.length < 2) continue

  const fresh = realClusters.map(([c, n]) => {
    const members = links.filter((_, i) => assign[i] === c)
    const vec = normalize(centroid(members.map((m) => vecOf(m))))
    return { n, vec, members }
  })
  const names = assignSceneNames(w.term, fresh)
  const entry = { word: w.term, df: w.df, clusters: [], links: [], centers: [] }
  fresh.forEach((f, idx) => {
    entry.clusters.push({ scene: names[idx], n: f.n, sample: getText.get(f.members[0].summary_id)?.text.slice(0, 70) })
    entry.links.push({ scene: names[idx], ids: f.members.map((m) => m.summary_id) })
    entry.centers.push({ scene: names[idx], n: f.n, vec: f.vec })
  })
  plan.push(entry)
  appliedWords++
  appliedLinks += links.length
}

for (const p of plan.slice(0, LIMIT > 0 ? LIMIT : 12)) {
  console.log(`\n[${p.word}] df=${p.df} → ${p.clusters.length} 簇`)
  for (const c of p.clusters) console.log(`  ${c.scene} n=${c.n}  ${c.sample}`)
}

if (!APPLY) {
  console.log(`\nDRY-RUN：将处理 ${appliedWords} 个词 / ${appliedLinks} 条 link。加 --apply 落库。`)
  db.close()
  process.exit(0)
}

// ---- apply：先备份 ----
const backup = `${DB_PATH}.bak-scenes-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}`
mkdirSync(dirname(backup), { recursive: true })
if (!existsSync(backup)) {
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
  console.log(`备份 → ${backup} (${(statSync(backup).size / 1024 / 1024).toFixed(1)} MB)`)
}

const insKw = db.prepare('INSERT INTO kw(term, scene, df) VALUES (?,?,0)')
const findKw = db.prepare('SELECT id FROM kw WHERE term = ? AND scene = ?')
const updLink = db.prepare('UPDATE kw_link SET kw_id = ? WHERE kw_id = ? AND summary_id = ?')
const clearCenters = db.prepare('DELETE FROM kw_scene WHERE term = ?')
const putCenter = db.prepare(
  `INSERT INTO kw_scene(term, scene, n, dim, centroid, model, updated_at)
   VALUES (?,?,?,?,?,?,?)`,
)
const now = Date.now()

db.exec('BEGIN IMMEDIATE')
try {
  const rowsOf = db.prepare('SELECT id, scene FROM kw WHERE term = ? ORDER BY id')
  const relink = db.prepare(
    'UPDATE kw_link SET kw_id = ? WHERE summary_id = ? AND kw_id IN (SELECT id FROM kw WHERE term = ?)',
  )
  for (const p of plan) {
    const rows = rowsOf.all(p.word)
    if (!rows.length) continue
    // 复用同名 scene 的旧行（幂等）；不够再插
    const byScene = new Map(rows.map((r) => [r.scene ?? '', r.id]))
    for (const c of p.links) {
      let kid = byScene.get(c.scene)
      if (!kid) {
        insKw.run(p.word, c.scene)
        kid = findKw.get(p.word, c.scene).id
        byScene.set(c.scene, kid)
      }
      for (const id of c.ids) relink.run(kid, id, p.word)
    }
    // 中心表跟着 scene 一起重写：检索端只读这里，不再现算向量
    clearCenters.run(p.word)
    // 同一 scene 可能从多个簇合并而来（小簇并回大簇），中心表主键是 (term, scene)，只留第一个。
    const seenScene = new Set()
    for (const c of p.centers) {
      if (seenScene.has(c.scene)) continue
      seenScene.add(c.scene)
      putCenter.run(p.word, c.scene, c.n, c.vec.length, Buffer.from(c.vec.buffer), MODEL, now)
    }
  }
  db.exec('COMMIT')
} catch (e) {
  db.exec('ROLLBACK')
  throw e
}
db.exec('UPDATE kw SET df = (SELECT COUNT(*) FROM kw_link WHERE kw_id = kw.id)')
db.exec('DELETE FROM kw WHERE df = 0')
console.log(`APPLY 完成：${appliedWords} 词 / ${appliedLinks} link`)
console.log('scene 分布：', db.prepare("SELECT scene, count(*) c FROM kw GROUP BY scene ORDER BY c DESC LIMIT 8").all())
db.close()

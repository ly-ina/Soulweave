#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/build-term-vectors.mjs —— 给 df>=2 的词建词级向量，填 kw_vec。
 *
 * 只服务离线聚类（scripts/build-term-clusters.mjs），检索端不读这张表。
 * 2026-11-29：纳提的「噪声词簇」——先判断哪些词根本是同一个意思，再谈合并。
 * 裸词向量不能直接检索（11-26 实测无区分度），但判断「今天≈现在」够用。
 *
 * 用法：
 *   node scripts/build-term-vectors.mjs                     # 只补缺失
 *   node scripts/build-term-vectors.mjs --force             # 全量重算
 *   node scripts/build-term-vectors.mjs --min-df=2 --limit=200
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const DEFAULT_EMBEDDER = 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'
const DEFAULT_MODEL = 'E:/dsh_work/models/'
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'
const BATCH = 64

function arg(name, fallback) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))
  if (!hit) return fallback
  return hit.includes('=') ? hit.slice(name.length + 3) : '1'
}

const DB_PATH = arg('db', DEFAULT_DB)
const EMBEDDER = arg('embedder', DEFAULT_EMBEDDER)
const MODEL = arg('model', DEFAULT_MODEL)
const FORCE = arg('force', '0') === '1'
const LIMIT = Number(arg('limit', 0))
const MIN_DF = Number(arg('min-df', 2))

function vecToBuf(v) {
  const f = new Float32Array(v)
  return Buffer.from(f.buffer)
}

const db = new DatabaseSync(DB_PATH)
db.exec(`
  CREATE TABLE IF NOT EXISTS kw_vec (
    term TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    dim INTEGER NOT NULL,
    vec BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  )
`)

const all = db.prepare(
  'SELECT term, SUM(df) AS df FROM kw GROUP BY term HAVING SUM(df) >= ? ORDER BY SUM(df) DESC',
).all(MIN_DF)

const existing = new Set(
  FORCE
    ? []
    : db.prepare('SELECT term FROM kw_vec WHERE model = ?').all(MODEL_ID).map((r) => r.term),
)
let todo = all.filter((r) => !existing.has(r.term))
if (LIMIT > 0) todo = todo.slice(0, LIMIT)
console.log(`df>=${MIN_DF} 的词 ${all.length} · 已有向量 ${all.length - todo.length} · 本次待算 ${todo.length}`)
if (!todo.length) {
  db.close()
  process.exit(0)
}

const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL })
console.log(`模型：${emb.modelId}`)

const up = db.prepare(
  `INSERT INTO kw_vec(term, model, dim, vec, updated_at) VALUES (?,?,?,?,?)
   ON CONFLICT(term) DO UPDATE SET model=excluded.model, dim=excluded.dim, vec=excluded.vec, updated_at=excluded.updated_at`,
)
const now = Date.now()
const t0 = Date.now()
let done = 0
for (let i = 0; i < todo.length; i += BATCH) {
  const part = todo.slice(i, i + BATCH)
  const vecs = await emb.embed(part.map((r) => r.term))
  db.exec('BEGIN')
  try {
    for (let j = 0; j < part.length; j++) {
      const v = vecs[j]
      up.run(part[j].term, MODEL_ID, v.length, vecToBuf(v), now)
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  done += part.length
  const sec = (Date.now() - t0) / 1000
  process.stdout.write(`\r${done}/${todo.length}  ${(done / Math.max(0.1, sec)).toFixed(1)} 词/秒  ${sec.toFixed(1)}s`)
}
process.stdout.write('\n')
emb.close?.()
console.log(`写入 kw_vec 完成：${done} 条，${((Date.now() - t0) / 1000).toFixed(1)}s`)
console.log('表内合计：', db.prepare('SELECT COUNT(*) c FROM kw_vec').get().c)
db.close()

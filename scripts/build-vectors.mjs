#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/build-vectors.mjs —— 给 summary 补句子级向量，填 summary_vec。
 *
 * 为什么只挂 summary：2026-11-26 实测裸词向量没有区分度，句子级才有。
 * 模型走 lanxi/tools/semantic-search/embed.mjs（bge-small-zh-v1.5，512 维，
 * 本地 ONNX，归一化后的 CLS pooling），有文本哈希缓存，重跑只算新句子。
 *
 * 用法：
 *   node scripts/build-vectors.mjs                  # 只补缺失
 *   node scripts/build-vectors.mjs --force           # 全量重算
 *   node scripts/build-vectors.mjs --limit=100       # 先试 100 条
 *   node scripts/build-vectors.mjs --embedder=E:/.../embed.mjs --model=E:/dsh_work/models/
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const DEFAULT_EMBEDDER = 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'
const DEFAULT_MODEL = 'E:/dsh_work/models/'
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'
const BATCH = 128

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const DB_PATH = arg('db', DEFAULT_DB)
const EMBEDDER = arg('embedder', DEFAULT_EMBEDDER)
const MODEL = arg('model', DEFAULT_MODEL)
const FORCE = arg('force', '0') === '1'
const LIMIT = Number(arg('limit', 0))

function vecToBuf(v) {
  const f = new Float32Array(v)
  return Buffer.from(f.buffer)
}

const db = new DatabaseSync(DB_PATH)
const all = db.prepare(`SELECT id, text FROM summary WHERE text <> '' ORDER BY t ASC`).all()
const existing = new Set(
  FORCE ? [] : db.prepare('SELECT summary_id FROM summary_vec').all().map((r) => r.summary_id),
)
let todo = all.filter((s) => !existing.has(s.id))
if (LIMIT > 0) todo = todo.slice(0, LIMIT)
console.log(`summary ${all.length} · 已有向量 ${existing.size} · 本次待算 ${todo.length}`)
if (!todo.length) {
  db.close()
  process.exit(0)
}

const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL })
console.log(`模型：${emb.modelId}`)

const up = db.prepare(
  `INSERT INTO summary_vec(summary_id, model, dim, vec) VALUES (?,?,?,?)
   ON CONFLICT(summary_id) DO UPDATE SET model=excluded.model, dim=excluded.dim, vec=excluded.vec`,
)
const t0 = Date.now()
let done = 0
for (let i = 0; i < todo.length; i += BATCH) {
  const part = todo.slice(i, i + BATCH)
  const vecs = await emb.embed(part.map((s) => s.text))
  db.exec('BEGIN')
  try {
    for (let j = 0; j < part.length; j++) {
      const v = vecs[j]
      up.run(part[j].id, MODEL_ID, v.length, vecToBuf(v))
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  done += part.length
  const sec = (Date.now() - t0) / 1000
  process.stdout.write(`\r${done}/${todo.length}  ${(done / Math.max(0.1, sec)).toFixed(1)} 条/秒  ${sec.toFixed(1)}s`)
}
process.stdout.write('\n')
emb.close?.()
console.log(`写入 summary_vec 完成：${done} 条，${((Date.now() - t0) / 1000).toFixed(1)}s`)
console.log('表内合计：', db.prepare('SELECT COUNT(*) c FROM summary_vec').get().c)
db.close()

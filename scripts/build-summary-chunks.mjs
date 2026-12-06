#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/build-summary-chunks.mjs —— 给 memprobe 长条目做分块向量。
 *
 * 为什么要分块（2026-12-06 实测）：
 *   memprobe 平均 256 字，其他摘要平均 31.7 字；一条 memprobe 常把好几件事
 *   塞在一起（三段演进 / 项目全貌 / 设计三步走）。整条编一个向量，查询只命中
 *   其中一个点时会被其他段落稀释。train-92 上 68 条 memprobe 金标里，
 *   13 条全库向量排名在 100 名以外——扩候选池救不回来，必须块级编码。
 *
 * 做法：
 *   只在 memprobe 条目上切（session 切片不动，避免一次改两处）。
 *   按句末/分号/①②③ 切成 60–180 字的块，块级向量写 summary_chunk。
 *   父条目原文仍留在 summary，检索返回时按 summary_id 聚合。
 *
 * 用法：
 *   node scripts/build-summary-chunks.mjs              # 只补缺失
 *   node scripts/build-summary-chunks.mjs --force      # 全量重算
 *   node scripts/build-summary-chunks.mjs --limit=20   # 先试 20 条
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const DEFAULT_EMBEDDER = 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'
const DEFAULT_MODEL = 'E:/dsh_work/models/'
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'
const BATCH = 128

const MIN_CHUNK = 60
const MAX_CHUNK = 180
const MIN_SPLIT_LEN = 200 // 短于这个长度的条目不切，单块=原条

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

// 在句末、分号后切；在 ①②③ 前切。不拆英文标识符/URL（它们不含这些标点）。
function splitPieces(text) {
  return text
    .split(/(?<=[。；;！？])|(?=[①-⑩])/u)
    .map((s) => s.trim())
    .filter(Boolean)
}

// 相邻片合并到接近 MAX_CHUNK，单片超长再硬切。
function packPieces(pieces) {
  const packed = []
  let cur = ''
  for (const p of pieces) {
    if (!cur) cur = p
    else if ((cur + p).length <= MAX_CHUNK) cur += p
    else {
      packed.push(cur)
      cur = p
    }
  }
  if (cur) packed.push(cur)
  const out = []
  for (const s of packed) {
    if (s.length <= MAX_CHUNK * 1.5) out.push(s)
    else for (let i = 0; i < s.length; i += MAX_CHUNK) out.push(s.slice(i, i + MAX_CHUNK))
  }
  return out
}

function chunkText(text) {
  const clean = String(text || '').trim()
  if (!clean) return []
  if (clean.length < MIN_SPLIT_LEN) return [clean]
  let chunks = packPieces(splitPieces(clean))
  // 合并后如果只剩一块、且比原文短很多，说明切点没起作用，退回原条。
  if (chunks.length <= 1) return [clean]
  // 太短的尾块并进前一块。
  for (let i = chunks.length - 1; i > 0; i--) {
    if (chunks[i].length < MIN_CHUNK) {
      chunks[i - 1] = chunks[i - 1] + chunks[i]
      chunks.splice(i, 1)
    }
  }
  return chunks
}

const db = new DatabaseSync(DB_PATH)
db.exec(`
  CREATE TABLE IF NOT EXISTS summary_chunk (
    chunk_id   TEXT PRIMARY KEY,
    summary_id TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    text       TEXT NOT NULL,
    model      TEXT NOT NULL,
    dim        INTEGER NOT NULL,
    vec        BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS summary_chunk_s ON summary_chunk(summary_id);
`)

const all = db
  .prepare(`SELECT id, text FROM summary WHERE id LIKE 'memprobe:%' AND text <> '' ORDER BY t ASC`)
  .all()
const existing = new Set(
  FORCE ? [] : db.prepare('SELECT summary_id FROM summary_chunk').all().map((r) => r.summary_id),
)
let todo = all.filter((s) => !existing.has(s.id))
if (LIMIT > 0) todo = todo.slice(0, LIMIT)
console.log(`memprobe ${all.length} · 已有分块 ${existing.size} · 本次待算 ${todo.length}`)
if (!todo.length) {
  db.close()
  process.exit(0)
}

const plans = []
let chunked = 0
let single = 0
for (const s of todo) {
  const chunks = chunkText(s.text)
  if (chunks.length > 1) chunked++
  else single++
  chunks.forEach((text, seq) => plans.push({ id: s.id, seq, text }))
}
const lens = plans.map((p) => p.text.length).sort((a, b) => a - b)
console.log(
  `切块：${todo.length} 条 → ${plans.length} 块（多块 ${chunked} 条 / 单块 ${single} 条）` +
    ` · 块长 p50=${lens[lens.length >> 1]} p90=${lens[Math.floor(lens.length * 0.9)]} max=${lens[lens.length - 1]}`,
)

const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL })
console.log(`模型：${emb.modelId}`)

const up = db.prepare(
  `INSERT INTO summary_chunk(chunk_id, summary_id, seq, text, model, dim, vec) VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(chunk_id) DO UPDATE SET text=excluded.text, model=excluded.model, dim=excluded.dim, vec=excluded.vec`,
)
const t0 = Date.now()
let done = 0
for (let i = 0; i < plans.length; i += BATCH) {
  const part = plans.slice(i, i + BATCH)
  const vecs = await emb.embed(part.map((p) => p.text))
  db.exec('BEGIN')
  try {
    for (let j = 0; j < part.length; j++) {
      const v = vecs[j]
      up.run(`${part[j].id}#${part[j].seq}`, part[j].id, part[j].seq, part[j].text, MODEL_ID, v.length, vecToBuf(v))
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  done += part.length
  const sec = (Date.now() - t0) / 1000
  process.stdout.write(`\r${done}/${plans.length}  ${(done / Math.max(0.1, sec)).toFixed(1)} 块/秒  ${sec.toFixed(1)}s`)
}
process.stdout.write('\n')
emb.close?.()
console.log(`写入 summary_chunk 完成：${done} 块，${((Date.now() - t0) / 1000).toFixed(1)}s`)
console.log('表内合计：', db.prepare('SELECT COUNT(*) c FROM summary_chunk').get().c)
db.close()

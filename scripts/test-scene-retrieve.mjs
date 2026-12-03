#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/test-scene-retrieve.mjs —— 验证「向量判断语境 → 图检索」这条链。
 *
 * 只做一件事：同一个词在不同 query 下，scenePicker 是否挑到不同的 scene，
 * 以及限定 scene 后 top-5 是否真的换了语境。
 *
 * 用法：
 *   node scripts/test-scene-retrieve.mjs
 *   node scripts/test-scene-retrieve.mjs --q="小小纳" --q="小小汐外包"
 *   node scripts/test-scene-retrieve.mjs --top=5 --maxScenes=2 --minGain=0.02
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { searchSummaries, sceneGroups, pickScenes, scenePicker } from '../core/tree/retrieve.mjs'

const DEFAULT_DB = 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db'
const DEFAULT_EMBEDDER = 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs'
const DEFAULT_MODEL = 'E:/dsh_work/models/'
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
function argAll(name) {
  return process.argv.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3))
}

const DB_PATH = arg('db', DEFAULT_DB)
const EMBEDDER = arg('embedder', DEFAULT_EMBEDDER)
const MODEL = arg('model', DEFAULT_MODEL)
const TOP = Number(arg('top', 5))
const MAX_SCENES = Number(arg('maxScenes', 2))
const MIN_GAIN = Number(arg('minGain', 0.02))
const MIN_SIM = Number(arg('minSim', 0))

const QUERIES = argAll('q').length
  ? argAll('q')
  : ['小小纳今天乖不乖', '小小汐外包给纳做的东西', '压缩记忆让上下文变小', '压缩包怎么解压', '魂织的记忆矩阵', 'lumi-game 那个小游戏']

const db = new DatabaseSync(DB_PATH, { readOnly: true })
const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL })
console.log(`db=${DB_PATH}\nmodel=${emb.modelId || MODEL_ID} top=${TOP} maxScenes=${MAX_SCENES} minGain=${MIN_GAIN}\n`)

const short = (s, n = 48) => String(s || '').replace(/\s+/g, ' ').slice(0, n)

for (const q of QUERIES) {
  const [qv0] = await emb.embed([q])
  const qv = qv0 instanceof Float32Array ? qv0 : Float32Array.from(qv0)
  // 归一化（embed 输出一般已归一，双保险）
  let n2 = 0
  for (let i = 0; i < qv.length; i++) n2 += qv[i] * qv[i]
  const nv = Math.sqrt(n2) || 1
  for (let i = 0; i < qv.length; i++) qv[i] /= nv

  console.log(`\n=== ${q}`)
  const decisions = []
  const pick = scenePicker(db, qv, {
    model: MODEL_ID,
    maxScenes: MAX_SCENES,
    minGain: MIN_GAIN,
    minSim: MIN_SIM,
    log: (e) => decisions.push(e),
  })

  const base = searchSummaries(db, q, { limit: TOP, expand: 1 })
  const scen = searchSummaries(db, q, { limit: TOP, expand: 1, scenePick: pick })

  if (decisions.length) {
    for (const d of decisions) {
      const gs = d.groups.map(([s, n]) => `${s || '(空)'}:${n}`).join(' ')
      console.log(`  [判断] ${d.term}  {${gs}}  → ${d.picked ? d.picked.map((s) => s || '(空)').join(',') : '不限制'}`)
    }
  } else {
    console.log('  [判断] 无多语境词，未收窄')
  }

  console.log('  -- 基线')
  base.forEach((r, i) => console.log(`   ${i + 1}. ${r.score.toFixed(2)} ${short(r.summary.text)}`))
  console.log('  -- 限定 scene')
  scen.forEach((r, i) => console.log(`   ${i + 1}. ${r.score.toFixed(2)} ${short(r.summary.text)}`))
  const bIds = base.map((r) => r.summary.id)
  const sIds = scen.map((r) => r.summary.id)
  const kept = sIds.filter((id) => bIds.includes(id)).length
  console.log(`  重合 ${kept}/${TOP}`)
}

db.close()

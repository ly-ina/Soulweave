#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * tools/tree-query.mjs —— 按词查树索引（验收用）。
 *
 *   node tools/tree-query.mjs "文件夹 加密" [--limit 8] [--no-expand] [--frags]
 *   node tools/tree-query.mjs "小小纳" --scene     # 先用向量判断语境，再限定 scene 检索
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { searchSummaries, expandTerms, summaryFrags, scenePicker } from '../core/tree/retrieve.mjs'
import { createTokenizer } from '../core/tree/terms.mjs'

const args = process.argv.slice(2)
const has = (n) => args.includes(`--${n}`)
const opt = (n, def) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : def }
let query = ''
for (let i = 0; i < args.length; i += 1) {
  if (args[i].startsWith('--')) {
    if (['limit', 'mem-db', 'embedder', 'model', 'maxScenes', 'minGain'].includes(args[i].slice(2))) i += 1
    continue
  }
  query = args[i]
}
const MEM = opt('mem-db', `${process.env.USERPROFILE || 'C:\\Users\\Lenovo'}\\.dsh\\soulweave\\soul-memory.db`)
const limit = Number(opt('limit', 8))
const db = new DatabaseSync(MEM, { readOnly: true })
const tok = createTokenizer()
const seeds = [...new Set(tok.tokenize(query))]
console.log(`query: ${query}\nseeds: ${seeds.join(' / ') || '(空)'}`)

// --scene：向量判断语境，图只在该语境里检索（2026-11-28）
let scenePick = null
if (has('scene')) {
  const EMBEDDER = opt('embedder', process.env.SOULWEAVE_EMBEDDER || '')
  const MODEL_DIR = opt('model', process.env.SOULWEAVE_MODEL_DIR || '')
  if (!EMBEDDER || !MODEL_DIR) {
    console.error('--scene 需要 --embedder/--model，或设置 SOULWEAVE_EMBEDDER / SOULWEAVE_MODEL_DIR')
    process.exit(2)
  }
  const MODEL_ID = 'Xenova/bge-small-zh-v1.5'
  const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
  const emb = await createEmbedder({ modelDir: MODEL_DIR })
  const [raw] = await emb.embed([query])
  const qv = raw instanceof Float32Array ? raw : Float32Array.from(raw)
  let n2 = 0
  for (let i = 0; i < qv.length; i++) n2 += qv[i] * qv[i]
  const nv = Math.sqrt(n2) || 1
  for (let i = 0; i < qv.length; i++) qv[i] /= nv
  scenePick = scenePicker(db, qv, {
    model: MODEL_ID,
    maxScenes: Number(opt('maxScenes', 2)),
    minGain: Number(opt('minGain', 0.02)),
    log: (e) => {
      const g = e.groups.map(([s, n]) => `${s || '(空)'}:${n}`).join(' ')
      console.log(`scene ${e.term} {${g}} → ${e.picked ? e.picked.map((s) => s || '(空)').join(',') : '不限制'}`)
    },
  })
  if (typeof emb.close === 'function') await emb.close()
}

if (has('no-expand') === false) {
  const ex = expandTerms(db, seeds, { topk: 8, sceneOf: scenePick })
  if (ex.length) console.log('expand:', ex.map((e) => `${e.term}:${e.score}`).join(', '))
}
const rows = searchSummaries(db, query, { limit, tokenizer: tok, expand: has('no-expand') ? 0 : 1, scenePick })
for (const r of rows) {
  console.log(`\n[${r.score}] ${r.summary.zone}/${r.summary.layer}  ${r.summary.id}`)
  console.log(`  ${r.summary.text}`)
  console.log(`  hits: ${r.hits.join(' / ')}`)
  if (has('frags')) for (const f of summaryFrags(db, r.summary.id).slice(0, 2)) console.log(`  frag[${f.role}] ${f.text.slice(0, 100).replace(/\n/g, ' ')}`)
}

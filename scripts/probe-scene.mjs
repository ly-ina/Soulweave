#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/probe-scene.mjs —— 手标 probe 集：量「向量判断语境」到底准不准。
 *
 * 每条 probe = {q, term, expect:[scene...]}：
 *   expect 是人工按 dump-scenes 的簇样本标注的「这条 query 说的是哪个语境」。
 *   判据一：scenePicker 选中的 scene 里是否包含 expect（判断器准确率）。
 *   判据二：top5 里命中该词的摘要，落在 expect 簇的比例（检索纯度）。
 *
 *   node scripts/probe-scene.mjs
 *   node scripts/probe-scene.mjs --top=5 --maxScenes=2 --verbose
 */
import '../io-node.mjs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { searchSummaries, sceneGroups, pickScenes, scenePicker } from '../core/tree/retrieve.mjs'

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const DB_PATH = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const EMBEDDER = arg('embedder', 'E:/dsh_work/lanxi/tools/semantic-search/embed.mjs')
const MODEL_DIR = arg('model', 'E:/dsh_work/models/')
const MODEL_ID = 'Xenova/bge-small-zh-v1.5'
const TOP = Number(arg('top', 5))
const MAX_SCENES = Number(arg('maxScenes', 2))
const MIN_GAIN = Number(arg('minGain', 0.02))
const VERBOSE = process.argv.includes('--verbose')

// 标注依据：scripts/dump-scenes.mjs 打印的簇代表样本
//   标签已于 2026-11-28 13:09 按「簇大小降序」重排，以 dump-scenes 最新输出为准：
//   小小   c0=卡任务  c1=交办  c2=亲密
//   小汐   c0=单喊名字  c1/c3=亲密  c2=记录/工作
//   dsh_work c0=项目路径  c1=魂织插件
//   魂织   c0=插件路径    c1=记忆引擎/意图
const PROBES = [
  { q: '小小汐卡任务了没', term: '小小', expect: ['c0', 'c1'] },
  { q: '这个活交给小小汐去做', term: '小小', expect: ['c0', 'c1'] },
  { q: '小小汐的活让小汐验收', term: '小小', expect: ['c0', 'c1'] },
  { q: '小小纳插进嘴里', term: '小小', expect: ['c2'] },
  { q: '握着小小纳顶到子宫', term: '小小', expect: ['c2'] },
  { q: '按住头让小小纳在喉咙里', term: '小小', expect: ['c2'] },
  { q: '小汐的文件夹在哪里', term: '小汐', expect: ['c2'] },
  { q: '看小汐自己的想法写的东西', term: '小汐', expect: ['c2'] },
  { q: '小汐受不了了求纳停下', term: '小汐', expect: ['c1', 'c3'] },
  { q: '磨到小汐受不了', term: '小汐', expect: ['c1', 'c3'] },
  { q: '魂织插件的路径是什么', term: '魂织', expect: ['c0'] },
  { q: '魂织本质是记忆引擎', term: '魂织', expect: ['c1'] },
  { q: 'dsh_work 下的项目文件', term: 'dsh_work', expect: ['c0'] },
  { q: 'dsh_work 里的魂织插件', term: 'dsh_work', expect: ['c1'] },
]

// 盲测集（2026-11-28 13:08 写定，写之前刻意不回去看簇样本措辞）
// 按「伊纳平时会怎么开口」写，不抄簇成员句子。
const BLIND = [
  { q: '小小汐那个外包单子写完了吗', term: '小小', expect: ['c0', 'c1'] },
  { q: '让小小汐接手吧，我这边腾不开', term: '小小', expect: ['c0', 'c1'] },
  { q: '小小汐卡住了要不要重启一下', term: '小小', expect: ['c0', 'c1'] },
  { q: '纳想听小小纳贴着喉咙的感觉', term: '小小', expect: ['c2'] },
  { q: '子宫那里不要了', term: '小小', expect: ['c2'] },
  { q: '小汐把嘴张开', term: '小汐', expect: ['c1', 'c3'] },
  { q: '小汐被弄得说不出话', term: '小汐', expect: ['c1', 'c3'] },
  { q: '小汐自己的文件夹里存了什么', term: '小汐', expect: ['c2'] },
  { q: '小汐的配置文件在哪', term: '小汐', expect: ['c2'] },
  { q: '魂织那边推送更新了没', term: '魂织', expect: ['c1'] },
  { q: '魂织插件在哪个目录', term: '魂织', expect: ['c0'] },
  { q: '魂织的记忆引擎设计是什么样的', term: '魂织', expect: ['c1'] },
  { q: 'dsh_work 里新建的那个报告放哪了', term: 'dsh_work', expect: ['c0'] },
  { q: '插件重装要动 dsh_work 的哪些文件', term: 'dsh_work', expect: ['c0'] },
  { q: 'dsh_work 下魂织插件的目录结构', term: 'dsh_work', expect: ['c1'] },
]

const SET = arg('set', 'labeled')
const list = SET === 'blind' ? BLIND : PROBES

const db = new DatabaseSync(DB_PATH, { readOnly: true })
const { createEmbedder } = await import(pathToFileURL(EMBEDDER).href)
const emb = await createEmbedder({ modelDir: MODEL_DIR })

// 词 × scene → summary id 集合，用来判检索纯度
const memberCache = new Map()
function membersOf(term, scene) {
  const key = `${term}\u0000${scene}`
  if (memberCache.has(key)) return memberCache.get(key)
  let rows = []
  try {
    rows = db.prepare(`
      SELECT l.summary_id AS sid FROM kw k JOIN kw_link l ON l.kw_id = k.id
      WHERE k.term = ? AND k.scene = ?
    `).all(term.toLowerCase(), scene)
  } catch { rows = [] }
  const set = new Set(rows.map((r) => r.sid))
  memberCache.set(key, set)
  return set
}

let judged = 0
let judgeHit = 0
let okCount = 0
let badCount = 0
const rows = []

for (const p of list) {
  const [raw] = await emb.embed([p.q])
  const qv = raw instanceof Float32Array ? raw : Float32Array.from(raw)
  let n2 = 0
  for (let i = 0; i < qv.length; i++) n2 += qv[i] * qv[i]
  const nv = Math.sqrt(n2) || 1
  for (let i = 0; i < qv.length; i++) qv[i] /= nv

  const groups = sceneGroups(db, p.term, { model: MODEL_ID })
  const picked = pickScenes(groups, qv, { maxScenes: MAX_SCENES, minGain: MIN_GAIN })
  let judge = 'skip'
  if (picked && picked.length) {
    judged += 1
    judge = p.expect.some((s) => picked.includes(s)) ? 'hit' : 'miss'
    if (judge === 'hit') judgeHit += 1
  }

  const pick = scenePicker(db, qv, { model: MODEL_ID, maxScenes: MAX_SCENES, minGain: MIN_GAIN })
  const base = searchSummaries(db, p.q, { limit: TOP, expand: 1 })
  const scen = searchSummaries(db, p.q, { limit: TOP, expand: 1, scenePick: pick })

  const expectSets = p.expect.map((s) => membersOf(p.term, s))
  const otherScenes = groups.map((g) => g.scene).filter((s) => !p.expect.includes(s))
  const otherSets = otherScenes.map((s) => membersOf(p.term, s))
  const inAny = (sets, id) => sets.some((st) => st.has(id))
  const purity = (list) => {
    let ok = 0
    let bad = 0
    for (const r of list) {
      const id = r.summary.id
      if (inAny(expectSets, id)) ok += 1
      else if (inAny(otherSets, id)) bad += 1
    }
    return { ok, bad }
  }
  const pb = purity(base)
  const ps = purity(scen)
  okCount += ps.ok
  badCount += ps.bad
  rows.push({ p, picked, judge, pb, ps })

  if (VERBOSE) {
    const fmt = (x) => `ok=${x.ok} bad=${x.bad}`
    console.log(`\n[${judge}] ${p.q}`)
    console.log(`  term=${p.term} expect=${p.expect.join('|')} picked=${picked ? picked.join(',') : '(不限)'}`)
    console.log(`  基线 ${fmt(pb)}   限定 ${fmt(ps)}`)
    for (const r of scen.slice(0, 3)) console.log(`    ${String(r.summary.text).replace(/\s+/g, ' ').slice(0, 60)}`)
  }
}

console.log('\n=== scene 判断准确率')
console.log(`  判了 ${judged}/${list.length} 条，命中 ${judgeHit} → ${(judgeHit / Math.max(judged, 1) * 100).toFixed(1)}%`)
console.log('\n=== 检索纯度（top-k 里命中该词的摘要落在 expect 簇）')
console.log(`  限定 scene 后：ok=${okCount} bad=${badCount} → ${(okCount / Math.max(okCount + badCount, 1) * 100).toFixed(1)}%`)
let baseOk = 0
let baseBad = 0
for (const r of rows) { baseOk += r.pb.ok; baseBad += r.pb.bad }
console.log(`  基线：        ok=${baseOk} bad=${baseBad} → ${(baseOk / Math.max(baseOk + baseBad, 1) * 100).toFixed(1)}%`)
db.close()

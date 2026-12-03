#!/usr/bin/env node
// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/learn-merge-rules.mjs —— 从 伊纳 的词对裁定里归纳可判定的合并规则。
 *
 * 定位：机器只负责挡「明显不能并」的，正面认定仍交给裁定或上下文证据。
 * 每条规则必须回放 bench/term-merge-labels.jsonl 全部历史裁定，错一条就报出来。
 *
 * 用法：
 *   node scripts/learn-merge-rules.mjs
 *   node scripts/learn-merge-rules.mjs --candidates=E:/tmp/term-clusters-v2.json
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
function arg(name, fallback) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`))
  if (!hit) return fallback
  return hit.includes('=') ? hit.slice(name.length + 3) : '1'
}
const LABELS = arg('labels', join(ROOT, 'bench', 'term-merge-labels.jsonl'))
const CANDIDATES = arg('candidates', 'E:/tmp/term-clusters-v2.json')

// 反义语素：两词等长、只有这些位置不同，且每一处不同都成反义对 → 不并
const ANTONYM = new Map([
  ['上', '下'], ['左', '右'], ['前', '后'], ['昨', '今'], ['来', '去'],
  ['进', '出'], ['早', '晚'], ['开', '关'], ['大', '小'], ['多', '少'],
  ['内', '外'], ['高', '低'], ['新', '旧'], ['真', '假'], ['有', '无'],
  ['是', '非'], ['远', '近'], ['快', '慢'], ['冷', '热'], ['里', '外'],
])
const antonymOf = (ch) => {
  for (const [x, y] of ANTONYM) {
    if (ch === x) return y
    if (ch === y) return x
  }
  return null
}
const NEG = /^[不没无别]/
const RESULT_OUT = '掉'
const DIRECTION_OUT = new Set(['出', '进', '回', '过'])

const rules = [
  {
    id: 'R_ANTONYM',
    desc: '等长且每一处差异都是反义语素',
    verdict: 'no',
    test(a, b) {
      if (a.length !== b.length) return false
      let diff = 0
      for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue
        diff++
        if (antonymOf(a[i]) !== b[i]) return false
      }
      return diff > 0
    },
  },
  {
    id: 'R_NEGATION',
    desc: '一个是另一个加否定前缀（不/没/无/别）',
    verdict: 'no',
    test(a, b) {
      if (Math.abs(a.length - b.length) !== 1) return false
      const [long, short] = a.length > b.length ? [a, b] : [b, a]
      for (let i = 0; i < long.length; i++) {
        if (NEG.test(long[i]) && long.slice(0, i) + long.slice(i + 1) === short) return true
      }
      return false
    },
  },
  {
    id: 'R_COMPLEMENT',
    desc: '同词根 + 结果补语掉 vs 方向补语出/进/回/过',
    verdict: 'no',
    test(a, b) {
      if (a.length !== b.length || a.length < 2) return false
      const pa = a.slice(0, -1), pb = b.slice(0, -1)
      if (pa !== pb) return false
      const sa = a.slice(-1), sb = b.slice(-1)
      return (sa === RESULT_OUT && DIRECTION_OUT.has(sb)) || (sb === RESULT_OUT && DIRECTION_OUT.has(sa))
    },
  },
]

function classify(a, b) {
  for (const r of rules) if (r.test(a, b)) return r
  return null
}

const labels = readFileSync(LABELS, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .map((l) => JSON.parse(l))

let covered = 0, wrong = 0
const misses = []
for (const l of labels) {
  const r = classify(l.a, l.b)
  if (!r) { misses.push(l); continue }
  covered++
  if (r.verdict !== l.label) {
    wrong++
    console.log(`✗ ${r.id} 误判：${l.a} ~ ${l.b} 规则说 ${r.verdict}，伊纳裁定 ${l.label}`)
  }
}
console.log(`裁定 ${labels.length} 对 · 规则自动判定 ${covered} 对（${((covered / labels.length) * 100).toFixed(1)}%）· 误判 ${wrong}`)
console.log(`规则：${rules.map((r) => `${r.id}(${r.verdict})`).join(' · ')}`)
console.log(`规则判不了、仍要人看：${misses.length} 对`)
for (const m of misses) console.log(`  ? ${m.a} ~ ${m.b} (${m.label})`)

if (CANDIDATES) {
  try {
    const data = JSON.parse(readFileSync(CANDIDATES, 'utf8'))
    const known = new Set(labels.map((l) => [l.a, l.b].sort().join('\u0000')))
    const pending = (data.tierC || []).filter(([, a, b]) => !known.has([a, b].sort().join('\u0000')))
    console.log(`\n候选里未裁定 ${pending.length} 对：`)
    for (const [cos, a, b] of pending) {
      const r = classify(a, b)
      console.log(`  ${r ? `[${r.id}] 不并` : '? 待裁'}  ${a} ~ ${b}  cos=${cos}`)
    }
  } catch (e) {
    console.log(`\n（读不到候选文件 ${CANDIDATES}：${e.message}）`)
  }
}

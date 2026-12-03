// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/recall-miss-report.mjs —— 把「本来该被想起、却没被想起」的回合摊开看。
 *
 * 输入：<stateDir>/recall-miss*.jsonl（含轮转存档，按文件名排序后逐行读）。
 * 输出：总数 / 按天 / 按原因 / 高频查询词 / 最近 20 条。
 *
 * 用法：
 *   node scripts/recall-miss-report.mjs
 *   node scripts/recall-miss-report.mjs --dir C:\Users\Lenovo\.dsh\soulweave
 *   node scripts/recall-miss-report.mjs --json
 *
 * 只读，不写任何文件；日志为空时如实说「还没有哑火记录」。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const DEFAULT_DIR = 'C:\\Users\\Lenovo\\.dsh\\soulweave'

function parseArgs(argv) {
  const out = { dir: DEFAULT_DIR, json: false, top: 20 }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') out.json = true
    else if (arg === '--dir') out.dir = argv[++i] || out.dir
    else if (arg === '--top') out.top = Math.max(1, Number(argv[++i]) || out.top)
  }
  return out
}

const localDay = (iso) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'unknown'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function readRecords(dir) {
  if (!existsSync(dir)) return { files: [], records: [], bad: 0 }
  const files = readdirSync(dir)
    .filter((name) => /^recall-miss.*\.jsonl$/.test(name))
    .sort()
  const records = []
  let bad = 0
  for (const name of files) {
    const text = readFileSync(join(dir, name), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        records.push(JSON.parse(line))
      } catch {
        bad += 1
      }
    }
  }
  return { files, records, bad }
}

function tally(items) {
  const map = new Map()
  for (const item of items) map.set(item, (map.get(item) ?? 0) + 1)
  return [...map.entries()].sort((a, b) => b[1] - a[1])
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const { files, records, bad } = readRecords(args.dir)

  const byDay = tally(records.map((r) => localDay(r.at ?? '')))
  const byReason = tally(records.map((r) => String(r.reason ?? r.kind ?? 'unknown')))
  const byTerm = tally(records.flatMap((r) => (Array.isArray(r.terms) ? r.terms : [])))
  const recent = [...records]
    .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
    .slice(0, args.top)

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ dir: args.dir, files, total: records.length, bad, byDay, byReason, byTerm, recent }, null, 2)}\n`)
    return
  }

  console.log(`# recall-miss 报告`)
  console.log(`目录：${args.dir}`)
  console.log(`文件：${files.length} 个${files.length ? `（${files.join(' / ')}）` : ''}`)
  console.log(`记录：${records.length} 条${bad ? `（另有 ${bad} 行解析失败）` : ''}`)
  if (records.length === 0) {
    console.log('\n还没有哑火记录。这不是坏了：说明这些回合都召回到了东西，')
    console.log('或者还没跑过会写 miss 的路径（autoRecall / 场景卡）。')
    return
  }
  console.log(`\n## 按天\n${byDay.map(([k, n]) => `- ${k}：${n}`).join('\n')}`)
  console.log(`\n## 按原因\n${byReason.map(([k, n]) => `- ${k}：${n}`).join('\n')}`)
  console.log(`\n## 高频查询词（Top ${Math.min(15, byTerm.length)}）`)
  console.log(byTerm.slice(0, 15).map(([k, n]) => `- ${k}：${n}`).join('\n') || '- （没有 terms）')
  console.log(`\n## 最近 ${recent.length} 条`)
  for (const r of recent) {
    const q = String(r.q ?? '').replace(/\s+/g, ' ').slice(0, 80)
    const terms = Array.isArray(r.terms) && r.terms.length ? ` terms=${r.terms.join(',')}` : ''
    console.log(`- ${r.at ?? '?'} [${r.reason ?? '?'}] scene=${r.sceneN ?? '-'} matrix=${r.matrixN ?? '-'}${terms} q=${q}`)
  }
}

main()

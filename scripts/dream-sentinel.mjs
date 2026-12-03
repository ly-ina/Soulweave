// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-sentinel.mjs —— 结构哨兵：只读扫描，不调模型。
 *
 * 只判「结构上成不成立」，不判「内容对不对」：
 *   dirty_ws        摘要里带裸 \r / \t（定位时 includes 会失败，人看也难看）
 *   not_locatable   去掉结尾省略号后，正文在它指向的所有 frag 里都找不到（定位器失效）
 *   truncated       结尾有省略号（提示过截断，可接受，记账）
 *   too_short       长度 < 8 字（定位器太短，召回撑不住）
 *   assistant_noise 混入助手过程语气
 *   multi_frag      `→` 拼接多条 frag（设计如此，但单指针 primary_frag_id 覆盖不全）
 *
 * 用法：
 *   node scripts/dream-sentinel.mjs                        # 全库，只打印汇总
 *   node scripts/dream-sentinel.mjs --limit=1000 --json=out.json
 *   node scripts/dream-sentinel.mjs --fix-hint             # 顺带打印可修的样本
 */
import '../io-node.mjs'
import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { normalizeForSummary, locatableIn } from '../core/tree/summary.mjs'

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : def
}
const DB = arg('db', 'C:/Users/Lenovo/.dsh/soulweave/soul-memory.db')
const LIMIT = Number(arg('limit', 0)) || 0
const JSON_OUT = arg('json', '')
const SHOW = Number(arg('show', 3)) || 3

const NARRATION = /^(反思完毕|已写入|写了\s*\d+\s*条|接下来我|让我来)/
const ELL = /(\u2026|\.\.\.)\s*$/

const db = new DatabaseSync(DB, { readOnly: true })
const rows = db
  .prepare(
    `SELECT s.id, s.text, s.src_len, s.model, f.text AS frag
     FROM summary s LEFT JOIN frag f ON f.id = s.primary_frag_id
     ${LIMIT ? 'LIMIT ' + LIMIT : ''}`,
  )
  .all()
const links = db.prepare(
  `SELECT f.text FROM frag f JOIN frag_summary fs ON fs.frag_id=f.id WHERE fs.summary_id=?`,
)

const cat = {
  dirty_ws: [],
  not_locatable: [],
  truncated: [],
  too_short: [],
  assistant_noise: [],
  multi_frag: [],
  missing_frag: [],
}
for (const r of rows) {
  const text = String(r.text || '')
  if (/\r|\t/.test(text)) cat.dirty_ws.push(r.id)
  if (ELL.test(text)) cat.truncated.push(r.id)
  if (text.trim().length < 8) cat.too_short.push(r.id)
  if (NARRATION.test(text)) cat.assistant_noise.push(r.id)
  if (text.includes('\u2192')) cat.multi_frag.push(r.id)

  const linked = links.all(r.id)
  // 断链 = 主指针没了、且 frag_summary 也一条都连不上；只有主指针空但有链接的，算脏数据不算坏
  if (r.frag == null && linked.length === 0) cat.missing_frag.push(r.id)

  // 太短（<8 字，含只有 ... 的）已计入 too_short，不再重复判定位失败
  if (normalizeForSummary(text.replace(ELL, '')).length >= 8) {
    if (!locatableIn(text, linked.map((x) => x.text).join('\n'))) cat.not_locatable.push(r.id)
  }
}
db.close()

const pct = (n) => `${((n / rows.length) * 100).toFixed(2)}%`
console.log(`结构哨兵 · ${rows.length} 条摘要 · ${DB}`)
for (const [k, v] of Object.entries(cat)) {
  console.log(`  ${k.padEnd(16)} ${String(v.length).padStart(6)}  ${pct(v.length)}`)
  if (SHOW && v.length) console.log(`    e.g. ${v.slice(0, SHOW).join(' , ')}`)
}
// 硬缺陷 = 结构上真的坏了；not_locatable 是「文字被净化过、但指针还在」，算软缺陷
const hard = cat.dirty_ws.length + cat.missing_frag.length + cat.assistant_noise.length
console.log(`\n硬缺陷合计 ${hard}（dirty_ws + missing_frag + assistant_noise）`)
console.log(`软缺陷合计 ${cat.not_locatable.length + cat.truncated.length + cat.too_short.length}（not_locatable/truncated/too_short）`)
if (JSON_OUT) {
  writeFileSync(JSON_OUT, JSON.stringify({ db: DB, total: rows.length, cat }, null, 1))
  console.log(`报告写入 ${JSON_OUT}`)
}
process.exit(0)

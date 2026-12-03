// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * bench/arms/query-expand.mjs —— 候选臂 01：查询侧一跳扩展。
 *
 * 只做 bench 用，不接进 core：
 *   query 内容词 → 词网一跳共现词（衰减）→ 用「扩展词」给摘要打分 → rankedIds。
 *
 * 关键设计：种子词权重 1，扩展词按 decay 衰减。sweep 里现有的 coverageList
 * 只做精确词面覆盖，没有一跳；这条臂多出来的信息是「用关联词把零词面题桥过去」。
 * decay 只有相对种子才有意义，所以种子必须留在打分里。
 *
 * 导出 rank(query, ctx, cfg) => rankedIds；ctx = { db, tokenizer }。
 */
import { expandTerms } from '../../core/tree/retrieve.mjs'

const EXPAND_TOPK = 8 // 一次算到 8，按 cfg.n 截，避免重复查词网
const expansionCache = new Map()

function expansionsFor(query, ctx) {
  const key = String(query || '')
  if (expansionCache.has(key)) return expansionCache.get(key)
  const seeds = [...new Set(ctx.tokenizer.tokenize(key).filter((t) => t.length >= 2))]
  // 种子词是扩展词的锚，权重 1；扩展词按 decay 衰减（decay 是相对种子而言的）。
  const list = seeds.length
    ? expandTerms(ctx.db, seeds, { topk: EXPAND_TOPK, minDf: 2, maxDfRatio: 0.2 })
    : []
  const out = { seeds, expansions: list }
  expansionCache.set(key, out)
  return out
}

/**
 * @param {string} query
 * @param {{db:any, tokenizer:any}} ctx
 * @param {{n?:number, decay?:number, depth?:number}} [cfg]
 * @returns {string[]} 摘要 id，按扩展词证据降序
 */
export function rank(query, ctx, cfg = {}) {
  const n = Math.max(1, Number(cfg.n ?? 5))
  const decay = Number(cfg.decay ?? 0.5)
  const depth = Number(cfg.depth ?? 100)
  const { seeds, expansions } = expansionsFor(query, ctx)
  if (!seeds.length) return []
  const weights = new Map(seeds.map((t) => [t, 1]))
  for (const e of expansions.slice(0, n)) {
    if (!weights.has(e.term)) weights.set(e.term, decay * Number(e.score || 0))
  }

  const stmt = ctx.db.prepare(`
    SELECT l.summary_id AS id, SUM(l.weight) AS w, COUNT(DISTINCT l.kw_id) AS cov
      FROM kw_link l JOIN kw k ON k.id = l.kw_id
     WHERE k.term = ?
     GROUP BY l.summary_id
  `)
  const acc = new Map()
  for (const [term, tw] of weights) {
    if (!(tw > 0)) continue
    for (const r of stmt.all(term)) {
      const cur = acc.get(r.id) || { score: 0, cov: 0 }
      cur.score += Number(r.w || 0) * tw
      cur.cov += Number(r.cov || 0)
      acc.set(r.id, cur)
    }
  }
  return [...acc.entries()]
    .sort((a, b) => b[1].score - a[1].score || b[1].cov - a[1].cov)
    .slice(0, depth)
    .map(([id]) => id)
}

/**
 * 变体 B：把一跳扩展词直接拼回查询文本，交给向量侧重新编码。
 * 图列表失败时，这是「扩展词到底有没有补上语义」的最后一次便宜检验。
 */
export function rewrite(query, ctx, cfg = {}) {
  const n = Math.max(1, Number(cfg.n ?? 5))
  const { expansions } = expansionsFor(query, ctx)
  const terms = expansions.slice(0, n).map((e) => e.term)
  return terms.length ? `${query} ${terms.join(' ')}` : String(query)
}

export function clearCache() {
  expansionCache.clear()
}

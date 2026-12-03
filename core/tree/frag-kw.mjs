// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/frag-kw.mjs —— 原文 frag 的「差额关键词」选取（纯函数）。
 *
 * 摘要只是定位器，关键词如果只从摘要文本长，原文里有、摘要里没有的词
 * （查询里的「搬家」/「托运」）永远进不了词图。这里把一轮 frag 的 tf
 * 摊开，排除已有词，按 kwWeight 选 top-K。
 *
 * df 口径由调用方注入：
 *   - 离线批处理（scripts/dream-frag-kw.mjs）：df = 含该词的摘要数（按 frag 文本统计）；
 *   - 在线增量（core/tree/ingest.mjs）：df = 词图里现有的 kw.df（未知词按 1）。
 * 两条路的选取规则一致，只有 df 估计精度不同；权重最终都由 kw.df 重标定。
 */

/** 把一轮的 frag 文本拼成词频表。 */
export function fragTfOf(frags, tokenizer) {
  if (!tokenizer || !Array.isArray(frags) || frags.length === 0) return new Map()
  const text = frags.map((f) => String(f?.text || '')).filter(Boolean).join('\n')
  return text ? tokenizer.count(text) : new Map()
}

/**
 * @param {Map<string,number>} tf       候选词频
 * @param {Set<string>} exclude         已有词（term 原文）
 * @param {(term:string, tf:number)=>number} weightOf
 * @param {{topk?:number,maxTf?:number}} [opts]
 * @returns {Array<{term:string,tf:number,weight:number}>}
 */
export function pickFragKeywords(tf, exclude, weightOf, opts = {}) {
  const topk = Math.max(0, Number(opts.topk) || 0)
  const maxTf = Math.max(1, Number(opts.maxTf) || 2)
  if (!topk || !(tf instanceof Map)) return []
  const have = exclude instanceof Set ? exclude : new Set()
  const scored = []
  for (const [term, raw] of tf) {
    if (have.has(term)) continue
    const capped = Math.min(Number(raw) || 0, maxTf)
    if (capped <= 0) continue
    const weight = Number(weightOf(term, capped)) || 0
    if (weight > 0) scored.push({ term, tf: capped, weight })
  }
  scored.sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term))
  return scored.slice(0, topk)
}

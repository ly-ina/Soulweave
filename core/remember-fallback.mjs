// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/remember-fallback.mjs —— 「记得」类问题的旧档兜底（2026-12-03）。
 *
 * 背景：自动召回链路是「场景卡 → 摘要矩阵 → 旧记忆后端」，三条都在记忆库里。
 * 封存段（旧对话）、笔记（md）、原文句（句级原话）、原文库（旧会话全量）根本不在链上——
 * 可「你还记得吗」问的常常正是这几处。
 *
 * 2026-12-03 v2（伊纳指出「为什么还自己调工具查」）：矩阵命中不等于答得上。
 * 今天它命中的是另一条泛记忆，真正那句在原文库里。所以「记得」问句一律把
 * 四个旧档源都查一遍，命中就排到主链前面（注入只挑第一条）。
 *
 * 收得很紧，宁可不注入：
 *   1. 只有问句里带「记得 / 之前说 / 上次说」这类词才走；
 *   2. 词至少 2 个（单词查询谁都能凑上）；
 *   3. 每个源最多取 1 条，片段里至少命中 2 个词才收。
 *
 * 纯函数：检索器由调用方注入，便于测试与分层（core 不 import node:*）。
 */
import { asText, clip } from './text.mjs'
import { createTokenizer } from './tree/terms.mjs'

/** 「记得」意图：只有带这类词才补查旧档。 */
export const REMEMBER_HINT = /记得|记不记得|之前说|之前提|上次说|上次提|我说过|以前说/

export function isRememberQuery(query) {
  return REMEMBER_HINT.test(asText(query))
}

/**
 * 「记得」问句里挑检索词：不能用 wordsOf（只按空白切，中文整句会当一个词），
 * 也不能把整句交给 hitAll。取最长的四个内容词——只留两个会把「漫画」这种
 * 真正的关键词挤掉（2026-12-07：query「记得之前看过什么猎奇的漫画」挑出
 * 「看过|猎奇」，漫画没进检索词）。
 */
const REMEMBER_STOP = new Set([
  '记得', '记不记得', '之前', '上次', '以前', '说过', '提过', '吗', '呢', '的', '了',
  '那次', '这次', '什么', '怎么', '为什么', '哪个', '哪儿', '事情', '东西',
  // 自称/称呼不是内容词：带上它们，封存段要同时含名字，命中率直接掉一半。
  '小汐', '蓝汐', '伊纳', '自己',
])
let rememberTokenizer = null
export function pickRememberWords(query, max = 4) {
  rememberTokenizer ??= createTokenizer()
  return [...new Set(rememberTokenizer.tokenize(String(query || '')))]
    .filter((w) => w.length >= 2 && !REMEMBER_STOP.has(w))
    .sort((a, b) => b.length - a.length)
    .slice(0, Math.max(1, Number(max) || 4))
}

/** 同步抛错也要吃掉：检索器是外部注入的，不能让它炸掉整条自动召回。 */
function safeSearch(fn, label) {
  if (typeof fn !== 'function') return Promise.resolve({ entries: [], note: `${label}检索器不可用` })
  try {
    return Promise.resolve(fn()).catch((e) => ({ entries: [], note: `${label}失败：${e?.message ?? e}` }))
  } catch (e) {
    return Promise.resolve({ entries: [], note: `${label}失败：${e?.message ?? e}` })
  }
}

/**
 * @param {{query:string, words:string[], sources:{label?:string,id?:string,search:Function}[], limit?:number, snippetLen?:number}} input
 * @returns {Promise<{entries:{loc:string,snippet:string}[], note:string, stats:{take:number, bySource:Record<string,number>}}>}
 */
export async function searchRememberSources(input = {}) {
  const query = asText(input.query)
  const words = (Array.isArray(input.words) ? input.words : []).map(asText).filter((w) => w.length >= 2)
  const limit = Math.max(1, Math.min(Number(input.limit) || 2, 3))
  const snippetLen = Number(input.snippetLen) || 200
  const stats = { take: 0, bySource: {} }
  // 2026-12-07（伊纳）：只剩一个内容词的问法（「调教成现在这样」）不该整条不跑；
  // 弱命中配额已经限死 1 条，不会泛滥。
  if (!isRememberQuery(query) || words.length < 1) return { entries: [], note: '不满足兜底条件', stats }

  const sources = (Array.isArray(input.sources) ? input.sources : [])
    .filter((s) => typeof s?.search === 'function')
    .map((s) => ({ label: asText(s.label) || asText(s.id) || '?', search: s.search }))
  const results = await Promise.all(sources.map((s) => safeSearch(() => s.search(words, 5), s.label)))

  const entries = []
  sources.forEach((source, i) => {
    const rows = (results[i]?.entries ?? []).slice()
    // 回音过滤：片段里带「还记得 / 之前说」的多半是问题本身（原文库整条 user 消息都会入库），
    // 拿它当证据等于把问题再抄一遍。只在还有别的候选时才丢。
    const snippetOf = (r) => asText(r?.snippet ?? r?.content ?? r?.text)
    const nonEcho = rows.filter((r) => !isRememberQuery(snippetOf(r)))
    const pool = nonEcho.length ? nonEcho : rows
    // 原文库同时收 assistant 的行；「纳说过什么」优先取 user 的原话，
    // 免得拿我自己的复述当证据。
    const userRows = pool.filter((r) => asText(r?.role) === 'user')
    let taken = 0
    for (const row of (userRows.length ? userRows : pool).slice(0, 1)) {
      const snippet = asText(row?.snippet ?? row?.content ?? row?.text)
      if (!snippet) continue
      const hay = `${snippet}\n${asText(row?.title)}`
      const seedHits = words.filter((w) => hay.includes(w)).length
      /**
       * 2026-12-07（伊纳：换个说法就查不到）：
       * 两个词都命中是强证据；只命中一个词也不再直接丢——但只当兜底，
       * 排在所有强命中后面。0 个词仍然不收（那才是真的不相干）。
       * 共现扩展词试过一版：kw 表里混着 URL/SQL/变量名，扩出来是噪声，弃用。
       */
      if (seedHits < 1) continue
      const loc = asText(row?.loc ?? row?.id ?? row?.path) || '-'
      entries.push({ loc: `${source.label}/${loc}`, snippet: clip(snippet, snippetLen), seedHits })
      taken += 1
    }
    stats.bySource[source.label] = taken
  })
  stats.take = entries.length
  if (!entries.length) return { entries: [], note: '旧档无命中', stats }
  const strong = entries.filter((e) => e.seedHits >= 2)
  const weak = entries.filter((e) => e.seedHits < 2)
  /**
   * 2026-12-07（伊纳定的配额）：弱命中证据薄，不能把注入位挤满。
   *   强命中（≥2 词）最多 2 条；
   *   有强命中时一条弱命中都不收；
   *   一条强命中都没有，才收 1 条弱命中（按 source 顺序）。
   */
  const picked = strong.length ? strong.slice(0, 2) : weak.slice(0, 1)
  return {
    entries: picked.slice(0, limit).map(({ seedHits, ...rest }) => rest),
    note: '记得·旧档兜底',
    stats,
  }
}

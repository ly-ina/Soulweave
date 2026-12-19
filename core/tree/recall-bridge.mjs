// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/recall-bridge.mjs —— 运行时召回桥：查询 → 摘要候选 → 打分 → 摘要。
 *
 * 2026-12-03：**命题门已从运行时彻底移除**。
 * 小样本 A/B（gold-blind-30，温态）：有门 top3 6/30、无门 7/30；空结果 13 vs 11；
 * 延迟 11.82ms vs 11.54ms——门没有带来准确率，也没有省时间，只多一层误差。
 * `prop_claim` / `room_projection` 表保留为历史证据，运行时不再读、不再写。
 *
 * 现在的分工只有一层：
 *   - 词图检索负责「像不像」：`searchSummaries` 先给候选；
 *   - 摘要正文的种子词覆盖负责「算不算数」：命中覆盖 < 0.4 不注入。
 * pair / 关键词只参与召回，不单独开门。
 *
 * 无命中时返回空 entries，由调用方回退旧记忆后端。
 */
import { createTokenizer, SINGLE_COMMON_CHARS } from './terms.mjs'
import { searchSummaries, summaryFrags } from './retrieve.mjs'
import { describeWindow, inWindow as inTimeWindow, parseTimeWindow } from '../time-window.mjs'
import { openReadonly, closeQuietly } from '../../storage/index.mjs'
import { appendFileSync, existsSync, mkdirSync } from '../../io.mjs'
import { dirname, join } from '../../path.mjs'

/**
 * 2026-12-03 scene-miss 观测：只在「最终空结果」时记录被哪一段过滤掉，不改检索行为。
 * 落 <库目录>/recall-miss.jsonl；SOULWEAVE_MISS_LOG=0 可关闭；写失败静默。
 */
function logRecallMiss(dbPath, payload) {
  if (String(globalThis.process?.env?.SOULWEAVE_MISS_LOG ?? '1') === '0') return
  const p = String(dbPath || '')
  if (!p || p === ':memory:' || (!p.includes('/') && !p.includes('\\'))) return
  try {
    const dir = dirname(p)
    if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'recall-miss.jsonl'), `${JSON.stringify({ t: new Date().toISOString(), ...payload })}\n`, 'utf8')
  } catch { /* 观测不能影响召回 */ }
}

/* 2026-12-06：长句兜底（确定性规则，不做分数拟合）。
   病根：整句种子越多，coverage 的分母越大，长句必然过不了 0.4——320 条空结果里
   320 条都是 lowCoverage。这是度量口径问题，不是阈值高低问题。
   规则（只数证据，不算概率）：
     1) 剥掉系统注入块（<system-reminder>…</system-reminder>、以【…】开头的整行）；
     2) 按中英文标点切句，最多 3 段，每段至少 3 字；
     3) 逐句召回；同一条摘要被 >=2 个不同分句命中 → 收（交叉证据）；
     4) 只被 1 个分句命中时，要求该分句与摘要正文有 >=6 字的连续公共子串 → 收；
     5) 其余丢弃。宁可少注入，也不注入只是撞词的。
   只在原路径空结果时调用，正常路径零开销、零回退。 */
function cleanInjectedText(text) {
  return String(text || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .split('\n')
    .filter((line) => !/^\s*【[^】]*】/.test(line))
    .join('\n')
}

function splitRecallSentences(text) {
  return cleanInjectedText(text)
    .split(/[。！？!?；;\n]+/)
    .flatMap((part) => part.split(/[，,、]+/))
    .map((part) => part.trim())
    .filter((part) => part.length >= 3)
    .slice(0, 3)
}

/** 最长连续公共子串长度（中文按字）。确定性计数，不是相似度打分。 */
function longestCommonRun(a, b) {
  const x = String(a || '')
  const y = String(b || '').slice(0, 800)
  if (!x || !y) return 0
  let prev = new Uint16Array(y.length + 1)
  let best = 0
  for (let i = 1; i <= x.length; i += 1) {
    const cur = new Uint16Array(y.length + 1)
    for (let j = 1; j <= y.length; j += 1) {
      if (x[i - 1] === y[j - 1]) {
        cur[j] = prev[j - 1] + 1
        if (cur[j] > best) best = cur[j]
      }
    }
    prev = cur
  }
  return best
}

function segmentRecall(db, query, limit, opts = {}) {
  const sentences = splitRecallSentences(query)
  if (!sentences.length) return []
  const candidates = new Map()
  for (const sentence of sentences) {
    let hits = []
    try {
      hits = searchSummaries(db, sentence, {
        limit: Math.max(limit * 8, 160),
        expand: 1,
        tokenizer: opts.tokenizer,
        presence: false,
        window: opts.window,
      })
    } catch { hits = [] }
    for (const hit of hits) {
      const s = hit.summary
      if (!s || !s.id) continue
      const text = String(s.text || '').trim()
      if (!text) continue
      const cur = candidates.get(s.id) || { summary: s, text, sentences: new Set() }
      cur.sentences.add(sentence)
      candidates.set(s.id, cur)
    }
  }
  const picked = []
  for (const item of candidates.values()) {
    const cross = item.sentences.size
    let run = 0
    for (const sentence of item.sentences) run = Math.max(run, longestCommonRun(sentence, item.text))
    if (cross < 2 && run < 6) continue
    picked.push({
      id: item.summary.id,
      loc: `摘要#${item.summary.id}`,
      snippet: item.text,
      content: item.text,
      /* 排序值只反映证据等级：交叉一句算一档，连续公共子串最多再加 20。 */
      score: cross * 100 + Math.min(run, 20),
      seedHits: [...item.sentences],
      coverage: null,
      inWindow: null,
      fragIds: fragIdsOfSummary(db, item.summary),
    })
  }
  picked.sort((a, b) => b.score - a.score)
  return picked.slice(0, limit)
}

/** 摘要 → 片段 id 列表，主片段排最前（原文邻域从主片段往外取）。 */
function fragIdsOfSummary(db, summary) {
  let ids = []
  try {
    ids = summaryFrags(db, summary.id).map((f) => f.id)
  } catch {
    /* 下钻失败就退回主来源 */
  }
  if (!ids.length && summary.primary_frag_id) ids = [summary.primary_frag_id]
  if (summary.primary_frag_id && ids.length > 1) {
    ids = [summary.primary_frag_id, ...ids.filter((id) => id !== summary.primary_frag_id)]
  }
  return ids
}

const ORIGIN_RADIUS = 1
const ORIGIN_MAX_CHARS = 160

/**
 * 原文只有在真的补上摘要没说的东西时才值得注入。
 * 摘要本来就摘自同一句原文时，贴两遍只是白花预算；memprobe 这类自足条目，
 * primary_frag 可能是无关片段，更不能硬贴。
 */
export function originAdds(summary, origin) {
  const norm = (s) =>
    String(s ?? '')
      .replace(/\s+/g, '')
      .replace(/[，。！？、；：""''（）()【】「」『』~～…·\-—→]/g, '')
      .replace(/^(纳|汐|用户|助手)/, '')
  const a = norm(summary)
  const b = norm(origin)
  if (!a || !b || a === b) return false
  if (b.includes(a)) return b.length >= a.length + 4
  if (a.includes(b)) return false
  const grams = (s) => {
    const set = new Set()
    for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2))
    return set
  }
  const ga = grams(a)
  const gb = grams(b)
  if (!ga.size) return false
  let hit = 0
  for (const g of ga) if (gb.has(g)) hit += 1
  const overlap = hit / ga.size
  /* 高度重合说明就是同一句话换了个壳，不值得再贴一遍。 */
  if (overlap >= 0.85) return false
  return overlap >= 0.25
}

/**
 * 原文邻域：摘要只是定位器，光注入摘要容易「看见卡片却想不起来」。
 * 取主片段所在 seq 前后各一条原文，拼成一句可核对的真话；取不到就返回 null。
 * 只读，不写库。
 */
export function originOfSummary(db, summary, fragIds = []) {
  const primaryId = String(summary?.primary_frag_id || '') || String((fragIds ?? [])[0] || '')
  if (!primaryId) return null
  let anchor = null
  try {
    anchor = db.prepare('SELECT id, sid, seq, idx, role, text FROM frag WHERE id = ?').get(primaryId)
  } catch {
    return null
  }
  if (!anchor) return null
  let rows = []
  try {
    rows = db
      .prepare('SELECT id, role, seq, idx, text FROM frag WHERE sid = ? AND seq BETWEEN ? AND ? ORDER BY seq, idx')
      .all(anchor.sid, Number(anchor.seq) - ORIGIN_RADIUS, Number(anchor.seq) + ORIGIN_RADIUS)
  } catch {
    rows = []
  }
  if (!rows.length) rows = [anchor]
  const text = rows
    .map((row) => {
      const who = row.role === 'user' ? '纳' : row.role === 'assistant' ? '汐' : ''
      const body = String(row.text ?? '').replace(/\s+/g, ' ').trim()
      return body ? `${who ? `${who}：` : ''}${body}` : ''
    })
    .filter(Boolean)
    .join(' / ')
  if (!text) return null
  return { fragId: anchor.id, text: text.length > ORIGIN_MAX_CHARS ? `${text.slice(0, ORIGIN_MAX_CHARS)}…` : text }
}

const RELATED_MAX = 3
const RELATED_SNIPPET_CHARS = 80

/**
 * 2026-12-02：`fact_edge` 的第一个消费者。
 *
 * 边 = 可审计的共享证据（`why` 写着共享了哪些词），不是相似度分数。
 * 只做 1 跳补充展示，不参与排序。理由是实测：`bench-edge-expose` 在有向量排序的
 * gold-120 上沿边扩展，Top5 **变化题数 0**——边本身由词重叠生成，能沿边到的东西
 * 用同样的词本来就能召回到，扩展不增加召回，只增加可解释的上下文。
 *
 * `phrase`（寒暄语重复）不消费：那是「你好」跟「你好」连边，没有信息。
 * 老库没有 fact_edge 表时静默返回空，不报错。
 */
export function relatedByEdges(db, summaryId, exclude = new Set(), limit = 2) {
  if (!db || !summaryId) return []
  let rows = []
  try {
    rows = db
      .prepare("SELECT a, b, kind, why FROM fact_edge WHERE (a = ? OR b = ?) AND kind IN ('co_topic','same_fact') LIMIT 8")
      .all(summaryId, summaryId)
  } catch {
    return []
  }
  const out = []
  for (const row of rows) {
    if (out.length >= limit) break
    const other = row.a === summaryId ? row.b : row.a
    if (!other || exclude.has(other)) continue
    let text = ''
    try {
      text = String(db.prepare('SELECT text FROM summary WHERE id = ?').get(other)?.text ?? '').replace(/\s+/g, ' ').trim()
    } catch {
      text = ''
    }
    if (!text) continue
    out.push({
      id: other,
      kind: String(row.kind || ''),
      why: String(row.why || ''),
      snippet: text.length > RELATED_SNIPPET_CHARS ? `${text.slice(0, RELATED_SNIPPET_CHARS)}…` : text,
    })
  }
  return out
}

/**
 * 2026-12-03：`same_fact` 合并去重（纯函数）。
 *
 * 同一组「同一事实」的摘要只留正文最长的一条（信息更多），名次取组内最好的那个。
 * 输入是已排序的 entries 与 [a,b] 对；不改输入，返回新数组。没有边时原样返回。
 */
export function mergeSameFact(entries, pairs) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length < 2 || !Array.isArray(pairs) || !pairs.length) return list
  const index = new Map(list.map((entry, i) => [entry.id, i]))
  const parent = list.map((_, i) => i)
  const find = (x) => {
    let cur = x
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]]
      cur = parent[cur]
    }
    return cur
  }
  let linked = false
  for (const [a, b] of pairs) {
    const ia = index.get(a)
    const ib = index.get(b)
    if (ia === undefined || ib === undefined) continue
    const ra = find(ia)
    const rb = find(ib)
    if (ra !== rb) parent[rb] = ra
    linked = true
  }
  if (!linked) return list

  const groups = new Map()
  for (let i = 0; i < list.length; i += 1) {
    const root = find(i)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(i)
  }
  const drop = new Set()
  const replaceAt = new Map()
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue
    let best = idxs[0]
    for (const i of idxs) {
      const len = String(list[i].content || list[i].snippet || '').length
      const bestLen = String(list[best].content || list[best].snippet || '').length
      if (len > bestLen) best = i
    }
    const at = Math.min(...idxs)
    if (best !== at) replaceAt.set(at, list[best])
    for (const i of idxs) if (i !== at) drop.add(i)
  }
  return list
    .map((entry, i) => (replaceAt.has(i) ? { ...replaceAt.get(i), mergedSameFact: true } : entry))
    .filter((_, i) => !drop.has(i))
}

/** 查候选之间的 same_fact 边；老库没有 fact_edge 表时静默返回空。 */
function sameFactPairsAmong(db, ids) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : []
  if (!db || list.length < 2) return []
  const marks = list.map(() => '?').join(',')
  try {
    return db
      .prepare(`SELECT a, b FROM fact_edge WHERE kind = 'same_fact' AND a IN (${marks}) AND b IN (${marks})`)
      .all(...list, ...list)
      .map((row) => [row.a, row.b])
  } catch {
    return []
  }
}

/**
 * 时间窗偏好：窗内有命中就只留窗内的；窗内一条都没有就退回全量。
 * 纯函数，便于单测；「宁可重复一点，也不要提了却什么都没有」。
 */
export function preferInWindow(entries, window) {
  const list = Array.isArray(entries) ? entries : []
  if (!window) return { entries: list, note: '' }
  const hits = list.filter((entry) => entry.inWindow === true)
  const note = ` win=${describeWindow(window)} inwin=${hits.length}/${list.length}`
  if (hits.length) return { entries: hits, note }
  return { entries: list, note: `${note} -> 退回全量` }
}

/** 摘要的 `t`（秒或毫秒）→ 本地日期串；解析不了返回 ''（当作「不知道」。） */
function localDateOf(t) {
  const n = Number(t)
  if (!n) return ''
  const d = new Date(n > 1e12 ? n : n * 1000)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const RECENT_CHAR_WINDOW_MS = 24 * 60 * 60 * 1000

/** 仅手动补查：一次聚合统计字频，不在不同查询或不同库间共享过期分数。 */
function charIdfFor(db, chars) {
  const cols = chars.map((_, i) => `SUM(instr(text, ?) > 0) AS c${i}`).join(', ')
  const row = db.prepare(`SELECT COUNT(*) AS n, ${cols} FROM summary`).get(...chars)
  return new Map(chars.map((ch, i) => [ch, Math.log(1 + (row.n + 10) / (1 + row[`c${i}`]))]))
}

/**
 * 最近 24 小时的单字召回兜底。
 *
 * 整词索引把「等级 / 降级 / 级别」当成三个互不相干的词；但它们在同一个「级」上。
 * 这里只在最近 24 小时里放开单字：先用 lexicon-base 分词取出查询的内容字（去掉
 * 单字停用词），再按全库单字 IDF 和命中数打分；单字太常见、或只撞上一个常见实义字
 * 时不收。24 小时外不走这条路，避免单字把旧库噪音全翻出来。
 */
export function recentCharRecall(db, query, opts = {}) {
  const text = String(query || '')
  if (!text) return []
  const tok = opts.tokenizer || createTokenizer()
  const chars = typeof tok.contentChars === 'function' ? tok.contentChars(text) : []
  if (!chars.length) return []
  const now = Number(opts.now) || Date.now()
  const windowMs = RECENT_CHAR_WINDOW_MS
  const from = now - windowMs
  let rows = []
  try {
    rows = db
      .prepare(`
        SELECT id, sid, turn, text, t
          FROM summary
         WHERE t IS NOT NULL AND t > 0
           AND (CASE WHEN t > 1000000000000 THEN t ELSE t * 1000 END) BETWEEN ? AND ?
         ORDER BY (CASE WHEN t > 1000000000000 THEN t ELSE t * 1000 END) DESC, id
         LIMIT ?
      `)
      .all(from, now, Math.max(1, Number(opts.candidates) || 1000))
  } catch {
    return []
  }
  if (!rows.length) return []
  let idf
  try { idf = charIdfFor(db, chars) } catch { return [] }
  const minHits = Math.max(1, Math.ceil(chars.length / 2))
  const out = []
  for (const row of rows) {
    const body = String(row.text || '').trim()
    if (!body) continue
    const hits = chars.filter((ch) => body.includes(ch))
    if (hits.length < minHits) continue
    /* 只撞上「小/大/等」这类常见实义字时不算证据；级/降/汐这类字可以。 */
    if (hits.length === 1 && SINGLE_COMMON_CHARS.has(hits[0])) continue
    const raw = Number(row.t || 0)
    const ms = raw > 1e12 ? raw : raw * 1000
    const recency = Math.max(0, 1 - Math.max(0, now - ms) / windowMs)
    const idfSum = hits.reduce((sum, ch) => sum + (idf.get(ch) || 0), 0)
    const score = Math.min(120, idfSum * 10 * (0.7 + 0.3 * recency))
    out.push({
      id: row.id,
      text: body,
      t: ms,
      charHits: hits,
      charCoverage: Number((hits.length / chars.length).toFixed(3)),
      charRecency: Number(recency.toFixed(3)),
      charScore: Number(score.toFixed(3)),
    })
  }
  out.sort((a, b) => b.charScore - a.charScore || b.t - a.t)
  return out.slice(0, Math.max(1, Number(opts.limit) || 40))
}

/**
 * 摘要矩阵召回：词图给候选，正文覆盖给置信，时间窗给偏好。
 *
 * 2026-12-03 起不再有任何命题/房间判定；名字也从 `searchClaimRecall` 改回本名，
 * 调用方改名 `searchMatrixRecall`，避免旧名字继续暗示「有命题门」。
 *
 * @param {string} dbPath
 * @param {string} query
 * @param {number} [limit]
 * @param {{tokenizer?:any, window?:any, now?:number, project?:string, recentChars?:boolean}} [opts]
 * @returns {{entries:Array<{id:string,loc:string,snippet:string,content:string,score:number}>, note:string}}
 */
export function searchMatrixRecall(dbPath, query, limit = 3, opts = {}) {
  if (!dbPath) return { entries: [], note: '无记忆库路径' }
  let db = null
  try {
    db = openReadonly(dbPath)
    if (!db) return { entries: [], note: '记忆库打不开' }

    const tok = opts.tokenizer || createTokenizer()
    const seeds = [...new Set(tok.tokenize(String(query || '')))]
    /* 2026-12-02：时间窗是排序偏好，不是硬过滤——窗里一条都没有时必须退回全量。 */
    const window = opts.window ?? parseTimeWindow(String(query || ''), Number(opts.now) || Date.now())

    // 默认入口（含 pre-step）不分字、不扫近期摘要。只有显式手动补查允许纯单字或生词。
    const manual = opts.recentChars === true
    if (!seeds.length && !manual) {
      logRecallMiss(dbPath, { stage: 'no-seeds', query: String(query || ''), seeds })
      return { entries: [], note: '查询没有可检索词' }
    }

    // 多取一些候选；不靠频次补。召回层关掉在场权重，避免双重惩罚旧摘要。
    // 2026-12-06：候选池不能跟输出条数一起缩。`limit=3` 时池只有 24 条，
    // 覆盖门一筛就只剩个位数；gold-92 实测池提到 160 后 R@5 0.511→0.543，
    // 再加深到 320 不再变化（29ms/次）。160 是深度下限，不是相关性阈值。
    const nowMs = Number(opts.now) || Date.now()
    const hits = seeds.length ? searchSummaries(db, String(query), { limit: Math.max(limit * 8, 160), expand: 1, tokenizer: tok, presence: false, window }) : []

    // 查询词的 IDF：稀有词命中权重高，常用词压低。
    // 覆盖用「命中词 idf 和 / 全部查询词 idf 和」，短摘要不会被绝对条数歧视。
    const N = Number(db.prepare('SELECT COUNT(*) c FROM summary').get()?.c || 1)
    const idfStmt = db.prepare('SELECT df FROM kw WHERE term = ? LIMIT 1')
    const seedIdf = new Map()
    let totalIdf = 0
    for (const t of seeds) {
      const df = Number(idfStmt.get(t)?.df || 0)
      const idf = Math.log(1 + N / (1 + df))
      seedIdf.set(t, idf)
      totalIdf += idf
    }

    const scored = []
    const seen = new Set()
    // 2026-12-03 scene-miss 观测计数：只用于空结果时说明被哪一段挡掉。
    let emptyText = 0
    let noSeedHit = 0
    let lowCoverage = 0
    for (const hit of hits) {
      const s = hit.summary
      if (!s || !s.id || seen.has(s.id)) continue
      const fragIds = fragIdsOfSummary(db, s)
      const text = String(s.text || '').trim()
      if (!text) { emptyText += 1; continue }

      // 只认查询种子在摘要正文里的命中；词图展开只负责召回，不负责过门。
      const seedHits = seeds.filter((t) => text.includes(t))
      if (!seedHits.length) { noSeedHit += 1; continue }
      const matchedIdf = seedHits.reduce((sum, t) => sum + (seedIdf.get(t) || 0), 0)
      const coverage = totalIdf > 0 ? matchedIdf / totalIdf : 0
      if (coverage < 0.4) { lowCoverage += 1; continue }

      const ageDays = s.t ? (nowMs - (s.t > 1e12 ? s.t : s.t * 1000)) / 86400000 : 999
      // 长度归一化只影响排序，不当门槛。
      const lengthNorm = 1 / (1 + Math.log(1 + text.length / 200))
      // 在场项目加权：命中当前 workspace 名的摘要优先，压过过期项目。
      const project = String(opts.project || '').toLowerCase()
      const projectHit = project.length >= 2 && text.toLowerCase().includes(project) ? 1 : 0
      const quality = (Number(hit.score) || 0) * (0.2 + coverage) * lengthNorm / (1 + ageDays / 90) * (1 + 0.5 * projectHit)
      seen.add(s.id)
      scored.push({
        id: s.id,
        loc: `摘要#${s.id}`,
        snippet: text,
        content: text,
        score: Number(quality.toFixed(3)),
        seedHits,
        coverage: Number(coverage.toFixed(3)),
        inWindow: window ? inTimeWindow(localDateOf(s.t), window) : null,
        /* 原文邻域只在最终命中的几条上查，避免给所有候选白查一遍。 */
        fragIds,
      })
    }
    /* 2026-12-19：最近 24 小时单字兜底。整词命中会把「等级/降级/级别」隔开，
       24h 内按内容单字补召回；只在最近窗口内放开，不把单字匹配扩大到全库。 */
    const recentChars = manual
      ? recentCharRecall(db, String(query || ''), { now: nowMs, tokenizer: tok, limit: 40 })
      : []
    if (recentChars.length) {
      const recentById = new Map(recentChars.map((item) => [item.id, item]))
      for (const entry of scored) {
        const extra = recentById.get(entry.id)
        if (!extra) continue
        entry.charHits = extra.charHits
        entry.charCoverage = extra.charCoverage
        entry.charRecent = true
        if (extra.charScore > entry.score) entry.score = extra.charScore
      }
      const present = new Set(scored.map((entry) => entry.id))
      for (const extra of recentChars) {
        if (present.has(extra.id)) continue
        scored.push({
          id: extra.id,
          loc: `摘要#${extra.id}`,
          snippet: extra.text,
          content: extra.text,
          score: extra.charScore,
          seedHits: [],
          charHits: extra.charHits,
          charCoverage: extra.charCoverage,
          charRecent: true,
          coverage: null,
          inWindow: window ? inTimeWindow(localDateOf(extra.t), window) : null,
          fragIds: fragIdsOfSummary(db, { id: extra.id, text: extra.text, t: extra.t }),
        })
      }
    }
    scored.sort((a, b) => b.score - a.score)
    /* 原路径空结果时才走长句兜底；有结果时一个字都不动。 */
    let segmented = false
    if (!scored.length && seeds.length) {
      const segmentHits = segmentRecall(db, query, limit, { tokenizer: tok, window })
      if (segmentHits.length) {
        segmented = true
        for (const entry of segmentHits) scored.push(entry)
      }
    }
    const { entries: pool, note: windowNote } = preferInWindow(scored, window)
    // same_fact 合并：去重后再切片，避免重复摘要白占名额。
    const mergedPool = mergeSameFact(pool, sameFactPairsAmong(db, pool.map((entry) => entry.id)))
    const scoredEntries = mergedPool.slice(0, limit)
    for (const entry of scoredEntries) {
      const origin = originOfSummary(db, {}, entry.fragIds)
      if (origin && originAdds(entry.snippet, origin.text)) entry.origin = origin.text
      delete entry.fragIds
    }

    /* 2026-12-02：沿 fact_edge 取 1 跳邻居，只补上下文不改排序。总预算 3 条，
       且不与本次命中重复——命中的东西已经在上面的正文里了。 */
    const relatedSeen = new Set(scoredEntries.map((entry) => entry.id))
    let relatedCount = 0
    for (const entry of scoredEntries) {
      if (relatedCount >= RELATED_MAX) break
      const related = relatedByEdges(db, entry.id, relatedSeen, 2)
      for (const item of related) {
        relatedSeen.add(item.id)
        relatedCount += 1
      }
      if (related.length) entry.related = related
    }
    const entries = scoredEntries
    if (!entries.length) {
      logRecallMiss(dbPath, {
        stage: 'empty',
        query: String(query || ''),
        seeds,
        candidates: hits.length,
        emptyText,
        noSeedHit,
        lowCoverage,
        window: window ? describeWindow(window) : '',
      })
      return { entries: [], note: '矩阵低置信，不注入', suppressFallback: true }
    }
    return { entries, note: `矩阵命中 ${scoredEntries.length} 条${segmented ? '（切句兜底）' : ''}${relatedCount ? `，相关 ${relatedCount}` : ''}${windowNote}` }
  } catch (error) {
    return { entries: [], note: `矩阵召回失败：${String(error?.message ?? error)}` }
  } finally {
    closeQuietly(db)
  }
}

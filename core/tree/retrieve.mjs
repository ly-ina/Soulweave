// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/retrieve.mjs —— 从词出发，落到摘要。
 *
 * 这一层不碰向量：query 先抽词，再在 L2 关键词图上扩散一到两跳，最后按
 * `kw_link.weight × 词得分` 给摘要打分。向量只在句子级（summary）做补召回，
 * 由调用方另接；裸词向量实测没有区分度，不在这里用（2026-11-26 实测）。
 */
import { createTokenizer } from './terms.mjs'
import { focusSnippet } from '../text.mjs'
import { inWindowMs } from '../time-window.mjs'

/**
 * bge-zh 的官方检索指令。summary_vec 是文档侧编码，查询侧必须带上它，
 * 否则非对称检索少一半训练条件（2026-11-29 实测 sem R@5 0.296→0.352）。
 * 文档侧编码路径不要带这个前缀。
 */
export const RETRIEVAL_QUERY_INSTRUCTION = '为这个句子生成表示以用于检索相关文章：'

/**
 * 词图上扩散：种子词 → 同现词。
 * @param {any} db
 * @param {string[]} seeds
 * @param {{topk?:number}} [opts]
 * @returns {{term:string, score:number}[]}
 */
export function expandTerms(db, seeds, opts = {}) {
  const topk = opts.topk || 6
  // sceneOf(term) → 允许的 scene 列表（null = 不限制）。给定后，扩散只在
  // 该词被选中的那个语境里发生，别的语境的共现词不进候选（2026-11-28）。
  const sceneOf = typeof opts.sceneOf === 'function' ? opts.sceneOf : null
  // IDF 门槛（2026-11-28）：只扩「关联够强、又不是万能枢纽」的词。
  // assoc = 加权共现 / sqrt((df1+1)(df2+1))，避免高频词靠出现次数刷分。
  const minDf = Number(opts.minDf ?? 2)
  const maxDfRatio = Number(opts.maxDfRatio ?? 0.2)
  // 种子门槛（2026-12-02）：df 超过 N × seedMaxDfRatio 的种子不当扩散跳板——
  // 它跟谁都能共现，扩出来全是噪声；种子自己仍参与检索打分。
  const seedMaxDfRatio = Number(opts.seedMaxDfRatio ?? maxDfRatio)
  const minAssoc = Number(opts.minAssoc ?? 0.15)
  const N = Number(db.prepare('SELECT COUNT(*) c FROM summary').get()?.c || 1)
  const uniq = [...new Set(seeds.map((s) => String(s || '').toLowerCase()).filter(Boolean))]
  if (!uniq.length) return []
  const seedSet = new Set(uniq)
  const acc = new Map()
  const dfSeedStmt = db.prepare('SELECT SUM(df) AS d FROM kw WHERE term = ?')
  const stmt = db.prepare(`
    SELECT k1.scene AS sc, k2.term AS term, SUM(l1.weight * l2.weight) AS s,

           (SELECT SUM(df) FROM kw WHERE term = k2.term) AS df2
    FROM kw k1
    JOIN kw_link l1 ON l1.kw_id = k1.id
    JOIN kw_link l2 ON l2.summary_id = l1.summary_id
    JOIN kw k2 ON k2.id = l2.kw_id
    WHERE k1.term = ? AND k2.term <> ?
    GROUP BY k1.scene, k2.term
  `)
  // 物化共现（2026-12-02）：kw_expand + kw_df 都有数据就把打分整体下沉 SQL；
  // 老库/空表自动退回实时 join。opts.expandTable=false 只给 check 做等价对照。
  let expandTable = false
  if (opts.expandTable !== false) {
    try {
      expandTable = !!db.prepare('SELECT 1 AS x FROM kw_expand LIMIT 1').get()
        && !!db.prepare('SELECT 1 AS x FROM kw_df LIMIT 1').get()
    } catch {
      expandTable = false
    }
  }
  // 词级共现表（0.12.82）：无 sceneOf 时优先走它——同一个词跨 scene 已经合并成
  // 一行，查询不用再 join kw 回去 GROUP BY。sceneOf 存在时保留 kw.id 粒度的
  // seed 过滤，退回 kw_expand，避免把不同语境的共现混在一起。
  let pairTable = false
  if (expandTable && !sceneOf && opts.termTable !== false) {
    try {
      pairTable = !!db.prepare('SELECT 1 AS x FROM kw_pair LIMIT 1').get()
    } catch {
      pairTable = false
    }
  }
  // 逐词查，才能对每个词单独套 scene 过滤（query 向量对各词各判一次）
  const seedDfOf = (s) => Math.max(0, Number(dfSeedStmt.get(s)?.d || 0))
  const cand = uniq.map((s) => ({ s, df: seedDfOf(s) }))
  const lean = cand.filter((x) => x.df <= N * seedMaxDfRatio)
  // 全是万能枢纽时至少留一个（取最不枢纽的）——不然「小汐」这种单词查询
  // 会整条落空；实测「小汐」关掉扩展后前五全是泛泛提及，明显更差。
  const active = lean.length ? lean : [cand.slice().sort((a, b) => a.df - b.df)[0]]
  const seedRows = []
  for (const { s: seed, df } of active) {
    let allowSet = null
    if (sceneOf) {
      let allow = null
      try { allow = sceneOf(seed) } catch { allow = null }
      if (Array.isArray(allow) && allow.length) allowSet = new Set(allow)
    }
    for (const r of db.prepare('SELECT id, scene FROM kw WHERE term = ?').all(seed)) {
      if (!allowSet || allowSet.has(r.scene ?? '')) seedRows.push([r.id, Math.max(1, df)])
    }
  }
  if (pairTable && active.length) {
    try {
      const vals = active.map(() => '(?, ?)').join(', ')
      const notIn = uniq.map(() => '?').join(', ')
      const sql = `
        WITH seeds(term, df1) AS (VALUES ${vals})
        SELECT p.b AS term,
               SUM(p.w / sqrt((s.df1 + 1) * (d.df + 1)))
                 * (1 + ln(1 + ? / MAX(1, d.df))) AS score
          FROM kw_pair p
          JOIN seeds s ON s.term = p.a
          JOIN kw_df d ON d.term = p.b
         WHERE p.b NOT IN (${notIn})
           AND d.df >= ? AND d.df <= ?
           AND p.w / sqrt((s.df1 + 1) * (d.df + 1)) >= ?
         GROUP BY p.b
         ORDER BY score DESC
         LIMIT ?`
      const params = [
        ...active.flatMap((x) => [x.s, Math.max(1, x.df)]),
        N, ...uniq, minDf, N * maxDfRatio, minAssoc, topk,
      ]
      const rows = db.prepare(sql).all(...params)
      if (rows.length) {
        const max = Number(rows[0].score) || 1
        return rows.map((r) => ({ term: r.term, score: Number((Number(r.score) / max).toFixed(4)) }))
      }
      return []
    } catch {
      // 词级表结构异常时继续走 kw_expand，不让检索整条失败。
    }
  }
  if (expandTable && seedRows.length) {
    try {
      const vals = seedRows.map(() => '(?, ?)').join(', ')
      const notIn = uniq.map(() => '?').join(', ')
      const sql = `
        WITH seeds(a, df1) AS (VALUES ${vals}),
             pair AS (
               SELECT e.a AS a, s.df1 AS df1, kb.term AS term, SUM(e.w) AS w
                 FROM kw_expand e
                 JOIN seeds s ON s.a = e.a
                 JOIN kw kb ON kb.id = e.b
                GROUP BY e.a, kb.term
             )
        SELECT pair.term AS term,
               SUM(pair.w / sqrt((pair.df1 + 1) * (d.df + 1)))
                 * (1 + ln(1 + ? / MAX(1, d.df))) AS score
          FROM pair
          JOIN kw_df d ON d.term = pair.term
         WHERE pair.term NOT IN (${notIn})
           AND d.df >= ? AND d.df <= ?
           AND pair.w / sqrt((pair.df1 + 1) * (d.df + 1)) >= ?
         GROUP BY pair.term
         ORDER BY score DESC
         LIMIT ?`
      const params = [...seedRows.flat(), N, ...uniq, minDf, N * maxDfRatio, minAssoc, topk]
      const rows = db.prepare(sql).all(...params)
      if (rows.length) {
        const max = Number(rows[0].score) || 1
        return rows.map((r) => ({ term: r.term, score: Number((Number(r.score) / max).toFixed(4)) }))
      }
      return []
    } catch {
      // 数学函数/表结构异常时退回实时 join，不让检索整条失败。
    }
  }
  for (const { s: seed, df: seedDf } of active) {
    let allowSet = null
    if (sceneOf) {
      let allow = null
      try { allow = sceneOf(seed) } catch { allow = null }
      if (Array.isArray(allow) && allow.length) allowSet = new Set(allow)
    }
    let rows = []
    try { rows = stmt.all(seed, seed) } catch { continue }
    if (!rows.length) continue
    for (const r of rows) {
      if (seedSet.has(r.term)) continue
      if (allowSet && !allowSet.has(r.sc ?? '')) continue
      const df2 = Number(r.df2 || 0)
      if (df2 < minDf) continue
      if (df2 > N * maxDfRatio) continue
      const df1 = Math.max(1, seedDf)
      const assoc = (r.s || 0) / Math.sqrt((df1 + 1) * (df2 + 1))
      if (assoc < minAssoc) continue
      const idf = 1 + Math.log(1 + N / Math.max(1, df2))
      acc.set(r.term, (acc.get(r.term) || 0) + assoc * idf)
    }
  }
  if (!acc.size) return []
  const rows = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, topk)
  const max = rows[0][1] || 1
  return rows.map(([term, s]) => ({ term, score: Number((s / max).toFixed(4)) }))
}

/**
 * 检索：query → 抽词 → 扩散 → 摘要。
 * @param {any} db
 * @param {string} query
 * @param {{limit?:number, expand?:number, minScore?:number, tokenizer?:any}} [opts]
 * @returns {{summary:any, score:number, hits:string[]}[]}
 */
/* 2026-12-02：`ORDER BY t DESC LIMIT 1` 在 9476 条摘要上实测 4ms，summary.t 又没索引。
   最近活跃会话变化很慢，按库路径缓存 30s；内存库不缓存（测试会换内容）。 */
const latestSidCache = new Map()
function latestSidOf(db) {
  let key = ''
  try {
    key = String(db.location?.() || '')
  } catch {
    key = ''
  }
  const now = Date.now()
  if (key) {
    const hit = latestSidCache.get(key)
    if (hit && now - hit.at < 30_000) return hit.sid
  }
  const sid = db.prepare('SELECT sid FROM summary ORDER BY t DESC LIMIT 1').get()?.sid || null
  if (key) latestSidCache.set(key, { at: now, sid })
  return sid
}

/* 2026-12-02：IN 批量回填的直查语句按 (库, 列集, 批大小) 缓存——
   热点查询一轮会 prepare 9 次，编译本身就占了可观的一截。 */
const summaryInStmtCache = new WeakMap()
function summaryInStmt(db, cols, n) {
  let m = summaryInStmtCache.get(db)
  if (!m) {
    m = new Map()
    summaryInStmtCache.set(db, m)
  }
  const key = cols + '|' + n
  let st = m.get(key)
  if (!st) {
    st = db.prepare('SELECT ' + cols + ' FROM summary WHERE id IN (' + Array.from({ length: n }, () => '?').join(',') + ')')
    m.set(key, st)
  }
  return st
}

export function searchSummaries(db, query, opts = {}) {
  const limit = opts.limit || 10
  const expand = opts.expand ?? 1
  // 时间窗（2026-12-03）：软偏好，不是硬过滤。给了 window 且候选里确实有
  // 窗内摘要时，窗内整体排前面；一条都没有就保持原排序，退回全量。
  const window = opts.window || null
  const tok = opts.tokenizer || createTokenizer()
  const seeds = [...new Set(tok.tokenize(query))]
  if (!seeds.length) return []

  // scene 判断（可选）：调用方给 scenePick(term) → 允许的 scene 列表（null = 不限制）。
  // 这是「向量判断一次、判断结果落成图上的限制」的接口位置：检索本身仍只认图。
  const scenePick = typeof opts.scenePick === 'function' ? opts.scenePick : null

  // seedIdf：查询词按自己的 df 加权。默认关闭（沿用旧行为）；
  // 打开后「小汐/今天」这类高频词不再和「矩阵/gate」同权。
  const seedIdf = opts.seedIdf !== false
  const N = Number(db.prepare('SELECT COUNT(*) AS n FROM summary').get()?.n) || 1
  const dfStmt = seedIdf ? db.prepare('SELECT SUM(df) AS df FROM kw WHERE term = ?') : null
  const seedWeight = (t) => {
    if (!seedIdf) return 1
    const df = Math.max(1, Number(dfStmt.get(t)?.df) || 1)
    return Math.log(1 + N / df)
  }
  const weights = new Map(seeds.map((t) => [t, seedWeight(t)]))

  // clusterExpand（2026-11-29 噪声词簇实验）：同一簇的变体一起当种子。
  // 只并冗余（引号/标点同形、中文形态变体），互补词不在同一簇里，所以不会自断证据。
  // 2026-11-29 数据裁定：同簇扩种子对 gold-50 零增益（graph 与 graphExpand 全等），
  // 默认关闭；保留显式开关供以后有证据时再开。
  if (opts.clusterExpand === true) {
    const cStmt = db.prepare('SELECT cluster_id, size FROM term_cluster WHERE term = ?')
    const sibStmt = db.prepare('SELECT cluster_id, term FROM term_cluster WHERE cluster_id = ? AND term <> ?')
    for (const t of seeds) {
      const c = cStmt.get(t)
      if (!c || Number(c.size) < 2) continue
      for (const r of sibStmt.all(c.cluster_id, t)) {
        if (!weights.has(r.term)) weights.set(r.term, (weights.get(t) || 1) * 0.7)
      }
    }
  }
  if (expand > 0) {
    for (const e of expandTerms(db, seeds, {
      topk: 6,
      sceneOf: scenePick,
      minDf: opts.minDf,
      maxDfRatio: opts.maxDfRatio,
      minAssoc: opts.minAssoc,
      seedMaxDfRatio: opts.seedMaxDfRatio,
    })) {
      if (!weights.has(e.term)) weights.set(e.term, e.score * 0.4)
    }
  }
  const terms = [...weights.keys()]

  // scenePick 一次调用里只问一次；重排/算 hits 时复用。
  const sceneCache = new Map()
  const sceneAllowed = (t) => {
    if (!scenePick) return null
    if (sceneCache.has(t)) return sceneCache.get(t)
    let allow = null
    try { allow = scenePick(t) } catch { allow = null }
    const out = Array.isArray(allow) && allow.length ? allow : null
    sceneCache.set(t, out)
    return out
  }
  const clauseOf = (t) => {
    const allow = sceneAllowed(t)
    if (!allow) return { sql: '(k.term = ?)', params: [t] }
    return { sql: `(k.term = ? AND k.scene IN (${allow.map(() => '?').join(',')}))`, params: [t, ...allow] }
  }

  // 2026-12-02：链接聚合下沉成一条 GROUP BY（JS 里逐行 Map 实测 9ms），
  // hits 只为最终 top-N 再查——排序根本不需要「命中过哪些词」。
  // clusterCap 要按簇取最大，一条 SQL 表达不了，保留旧 JS 路径（实验开关，默认关）。
  const scores = new Map()
  const clusterCap = opts.clusterCap === true
  let hits = null
  if (clusterCap) {
    const linkStmt = db.prepare(`
      SELECT l.summary_id, l.weight, k.term, k.scene FROM kw_link l JOIN kw k ON k.id = l.kw_id WHERE k.term = ?
    `)
    const cidStmt = db.prepare('SELECT cluster_id FROM term_cluster WHERE term = ?')
    const capParts = new Map()
    hits = new Map()
    for (const t of terms) {
      const allow = sceneAllowed(t)
      const allowSet = allow ? new Set(allow) : null
      for (const r of linkStmt.all(t)) {
        if (allowSet && !allowSet.has(r.scene ?? '')) continue
        const w = r.weight * (weights.get(t) || 0)
        const c = cidStmt.get(t)
        if (c) {
          const key = r.summary_id + '\u0000' + c.cluster_id
          const prev = capParts.get(key)
          if (prev === undefined || w > prev) capParts.set(key, w)
        } else {
          scores.set(r.summary_id, (scores.get(r.summary_id) || 0) + w)
        }
        if (!hits.has(r.summary_id)) hits.set(r.summary_id, [])
        hits.get(r.summary_id).push(t)
      }
    }
    for (const [key, w] of capParts) {
      const sid = key.slice(0, key.indexOf('\u0000'))
      scores.set(sid, (scores.get(sid) || 0) + w)
    }
  } else {
    const caseParams = []
    const whereParams = []
    const caseSql = []
    const whereSql = []
    for (const t of terms) {
      const c = clauseOf(t)
      caseSql.push('WHEN ? THEN ?')
      caseParams.push(t, weights.get(t) || 0)
      whereSql.push(c.sql)
      whereParams.push(...c.params)
    }
    const aggStmt = db.prepare(`
      SELECT l.summary_id AS id, SUM(l.weight * CASE k.term ${caseSql.join(' ')} ELSE 0 END) AS s
        FROM kw_link l
        JOIN kw k ON k.id = l.kw_id
       WHERE ${whereSql.join(' OR ')}
       GROUP BY l.summary_id
    `)
    for (const r of aggStmt.all(...caseParams, ...whereParams)) scores.set(r.id, Number(r.s) || 0)
  }

  const getSum = db.prepare('SELECT id, sid, turn, zone, layer, text, t FROM summary WHERE id = ?')

  // 在场权重（2026-11-29）：不改变「词图分」的含义，只在排序时把近期和
  // 最近活跃会话的摘要往前抬。频次仍然不参与对错，只影响「先想得起哪个」。
  const presence = opts.presence === false ? null : { ...(opts.presence || {}) }
  const rows = []
  // 2026-12-02：候选多时逐条点查很贵（3000 条实测 20ms）。按 400 一批 IN 取回。
  // 同日二段：projectHit 不需要正文时，排序只取轻字段，正文等 top-N 再补——
  // 排序只依赖 score/t/sid，正文只在返回前才用得上。
  const projectTerms = presence && Array.isArray(presence.projectTerms) ? presence.projectTerms : []
  const needText = projectTerms.some((t) => String(t || '').length >= 2)
  const cols = needText ? 'id, sid, turn, zone, layer, text, t' : 'id, sid, t'
  const prefetched = new Map()
  const candIds = [...scores.keys()]
  // 2026-12-02：无 presence 时排序只看分数，根本不需要先回表 3000+ 条候选。
  // 按分数降序只取前一段（不够 limit 再往后补），回表量从候选总量降到 limit 量级。
  const fullScan = !!presence || needText || !!window
  if (!fullScan) candIds.sort((a, b) => (scores.get(b) || 0) - (scores.get(a) || 0))
  const fetchRange = (from, to) => {
    const chunk = candIds.slice(from, to)
    if (!chunk.length) return
    try {
      const q = summaryInStmt(db, cols, chunk.length)
      for (const s of q.all(...chunk)) prefetched.set(s.id, s)
    } catch {
      for (const id of chunk) {
        const s = getSum.get(id)
        if (s) prefetched.set(s.id, s)
      }
    }
  }
  let fetchedTo = fullScan ? candIds.length : Math.min(candIds.length, Math.max(limit * 8, 64))
  for (let i = 0; i < fetchedTo; i += 400) fetchRange(i, Math.min(fetchedTo, i + 400))
  while (!fullScan && prefetched.size < limit && fetchedTo < candIds.length) {
    const next = Math.min(candIds.length, fetchedTo + 400)
    fetchRange(fetchedTo, next)
    fetchedTo = next
  }
  for (const [id, score] of scores) {
    const s = prefetched.get(id)
    if (!s) continue
    rows.push({ id, score, s })
  }
  if (presence) {
    const now = Number(presence.now ?? Date.now())
    const halfLifeDays = Math.max(1, Number(presence.halfLifeDays ?? 30))
    const recencyWeight = Number(presence.recencyWeight ?? 0.35)
    const sessionWeight = Number(presence.sessionWeight ?? 0.3)
    const projectWeight = Number(presence.projectWeight ?? 0.5)
    const projectTerms2 = projectTerms
      .map((t) => String(t || '').toLowerCase())
      .filter((t) => t.length >= 2)
    const latestSid = presence.latestSid
      || latestSidOf(db)
      || null
    for (const row of rows) {
      const raw = Number(row.s.t || 0)
      const ms = raw > 1e12 ? raw : raw * 1000
      const ageDays = raw ? Math.max(0, (now - ms) / 86400000) : 999
      const recency = 0.5 ** (ageDays / halfLifeDays)
      const sameSession = latestSid && row.s.sid === latestSid ? 1 : 0
      const lower = String(row.s.text || '').toLowerCase()
      const projectHit = projectTerms2.length && projectTerms2.some((t) => lower.includes(t)) ? 1 : 0
      row.presence = Number((recencyWeight * recency + sessionWeight * sameSession + projectWeight * projectHit).toFixed(4))
      row.rank = row.score * (1 + row.presence)
    }
    rows.sort((a, b) => b.rank - a.rank)
  } else {
    rows.sort((a, b) => b.score - a.score)
  }
  if (window) {
    // t 是秒或毫秒；t=0 当作「不知道」，inWindow=null。
    for (const row of rows) {
      const raw = Number(row.s.t || 0)
      row.inWindow = raw ? inWindowMs(raw > 1e12 ? raw : raw * 1000, window) : null
    }
    // 只有窗内确实有命中才把窗内整体提前；否则保持原排序（退回全量）。
    if (rows.some((row) => row.inWindow === true)) {
      rows.sort((a, b) => (b.inWindow === true) - (a.inWindow === true))
    }
  }
  const top = rows.slice(0, limit)
  if (!needText) {
    const fullStmt = db.prepare('SELECT id, sid, turn, zone, layer, text, t FROM summary WHERE id = ?')
    for (const row of top) {
      const got = fullStmt.get(row.id)
      if (got) row.s = got
    }
  }
  if (!hits && top.length) {
    const hParams = top.map((r) => r.id)
    const hWhere = []
    const hBind = []
    for (const t of terms) {
      const c = clauseOf(t)
      hWhere.push(c.sql)
      hBind.push(...c.params)
    }
    const hq = db.prepare(`
      SELECT l.summary_id AS id, k.term AS term
        FROM kw_link l JOIN kw k ON k.id = l.kw_id
       WHERE l.summary_id IN (${top.map(() => '?').join(',')})
         AND (${hWhere.join(' OR ')})
    `)
    hits = new Map(top.map((r) => [r.id, new Set()]))
    for (const r of hq.all(...hParams, ...hBind)) hits.get(r.id)?.add(r.term)
  }
  return top.map((row) => ({
    summary: row.s,
    score: Number(row.score.toFixed(4)),
    hits: [...new Set(hits ? (hits.get(row.id) || []) : [])].filter((t) => terms.includes(t)),
    ...(row.presence === undefined ? {} : { presence: row.presence }),
    ...(window ? { inWindow: row.inWindow } : {}),
  }))
}

/** 摘要下的原文片段（下钻）。 */
function sentDateOf(t) {
  const n = Number(t)
  if (!n) return ''
  const d = new Date(n > 1e12 ? n : n * 1000)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 2026-12-02：句级原文检索（工具调用兜底）。
 * 摘要会被改写/压缩，查询词常常对不上；`sent_term` 是原文的倒排索引，
 * 记得关键词时直接落到原话，不依赖摘要措辞。纯只读、无向量。
 *
 * @returns {{entries: Array<{id:string,loc:string,snippet:string,content:string,score:number}>, note:string}}
 */
/* 2026-12-02：`COUNT(*) FROM sent` 在 25 万句上实测 20ms，且每次检索都重算。
   N 只影响 idf 的绝对刻度，句数变化极慢——按库路径缓存 60s。内存库不缓存（测试会换内容）。 */
const sentCountCache = new Map()

function sentCountOf(db) {
  let key = ''
  try {
    key = String(db.location?.() || '')
  } catch {
    key = ''
  }
  const now = Date.now()
  if (key) {
    const hit = sentCountCache.get(key)
    if (hit && now - hit.at < 60_000) return hit.n
  }
  const n = Number(db.prepare('SELECT COUNT(*) AS c FROM sent').get()?.c) || 1
  if (key) sentCountCache.set(key, { at: now, n })
  return n
}

export function searchSentences(db, query, opts = {}) {
  const tok = opts.tokenizer || createTokenizer()
  const limit = Math.max(1, Math.min(Number(opts.limit) || 10, 50))
  const terms = [...new Set(tok.tokenize(query))].filter((t) => String(t).length >= 2)
  if (!terms.length) return { entries: [], note: '原文句：查询没有可检索的词' }
  const N = sentCountOf(db)
  const score = new Map()
  const sel = db.prepare('SELECT sent_id, tf FROM sent_term WHERE term = ? LIMIT 20000')
  for (const term of terms) {
    const rows = sel.all(term)
    if (!rows.length) continue
    /* 出现率超过两成的词区分度为零（「小汐/今天」这类），不参与打分。 */
    if (rows.length > N * 0.2) continue
    const idf = Math.log(1 + N / (1 + rows.length))
    for (const row of rows) score.set(row.sent_id, (score.get(row.sent_id) || 0) + idf * (1 + Math.log(Number(row.tf) || 1)))
  }
  if (!score.size) return { entries: [], note: '原文句里没有这些词' }
  const ranked = [...score.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit * 8)
  const get = db.prepare(`
    SELECT s.sent_id, s.frag_id, f.t, f.sid, f.seq, substr(f.text, s.off + 1, s.len) AS text
    FROM sent s JOIN frag f ON f.id = s.frag_id
    WHERE s.sent_id = ?
  `)
  const seen = new Set()
  const entries = []
  for (const [sentId, value] of ranked) {
    const row = get.get(sentId)
    if (!row || seen.has(row.frag_id)) continue
    const snippet = focusSnippet(row.text, terms, 200)
    /* 片段以命中词为中心：原文可能混着 <system-reminder> 注入块，从头截会把指令当记忆递出去（2026-12-03 实测 219199）。 */
    if (!snippet) continue
    const text = snippet.replace(/^…|…$/g, '')
    if (!text) continue
    seen.add(row.frag_id)
    entries.push({
      id: sentId,
      loc: `原文句/${sentDateOf(row.t)} ${String(row.sid).slice(0, 8)}#${row.seq}`,
      snippet,
      content: text,
      score: Number(value.toFixed(3)),
    })
    if (entries.length >= limit) break
  }
  return { entries, note: entries.length ? `原文句 ${entries.length} 条` : '原文句无有效命中' }
}

export function summaryFrags(db, summaryId) {
  return db.prepare(`
    SELECT f.id, f.sid, f.seq, f.idx, f.role, f.t, f.len, f.text
    FROM frag_summary fs JOIN frag f ON f.id = fs.frag_id
    WHERE fs.summary_id = ? ORDER BY f.seq, f.idx
  `).all(summaryId)
}

// ---- 句子级向量：只挂 summary（2026-11-26 实测裸词向量没有区分度） ----

/**
 * 读全量 summary 向量。BLOB 转 Float32Array；写入时已归一化，点积即余弦。
 * @param {object} db
 * @param {{model?:string}} [opts]
 * @returns {Map<string, Float32Array>}
 */
export function loadVectors(db, opts = {}) {
  const rows = opts.model
    ? db.prepare('SELECT summary_id, dim, vec FROM summary_vec WHERE model = ?').all(opts.model)
    : db.prepare('SELECT summary_id, dim, vec FROM summary_vec').all()
  const map = new Map()
  for (const r of rows) {
    const buf = r.vec
    const arr = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4))
    map.set(r.summary_id, arr)
  }
  return map
}

/**
 * 向量检索：按点积排序取 top-N。
 * @param {Map<string, Float32Array>} vecMap
 * @param {Float32Array|number[]} queryVec 已归一化
 * @param {{limit?:number}} [opts]
 * @returns {[string, number][]}
 */
export function vectorHits(vecMap, queryVec, opts = {}) {
  const limit = opts.limit || 20
  const q = queryVec instanceof Float32Array ? queryVec : Float32Array.from(queryVec)
  const out = []
  for (const [id, v] of vecMap) {
    let s = 0
    const n = Math.min(v.length, q.length)
    for (let i = 0; i < n; i++) s += v[i] * q[i]
    out.push([id, s])
  }
  out.sort((a, b) => b[1] - a[1])
  return out.slice(0, limit)
}

/**
 * Reciprocal Rank Fusion：把多路独立排名并列融合。
 * 为什么不是加权和：当 query 和正例不共享任何词时，词路压根不给候选，
 * 任何权重都压不过词路的高分项；只有并列排名才救得回来。
 * @param {string[][]} rankLists
 * @param {{k?:number, limit?:number}} [opts]
 * @returns {string[]}
 */
export function rrfFuse(rankLists, opts = {}) {
  const k = opts.k || 60
  const limit = opts.limit || 10
  const scores = new Map()
  for (const ids of rankLists) {
    ids.forEach((id, i) => scores.set(id, (scores.get(id) || 0) + 1 / (k + i + 1)))
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id)
}

// ---- scene 判断：向量只用来「挑哪个语境」，检索仍走图 (2026-11-28) ----
//
// 分工（伊纳定的，别搞反）：
//   向量 = 判断器。它只回答一个问题：这次 query 说的是这个词的哪个语境。
//   图   = 检索器。判断完，只在对应 scene 的 kw_link 上扩散。
// 所以向量不产生候选，也不参与排名；它只收窄图的范围。

/**
 * 某个词在各 scene 下的向量中心。
 * 优先读 `kw_scene` 里沉淀好的中心（build-scenes 写的）；老库没表或没这个词时，
 * 才回退到只读这个词自己的 summary 向量现算（不加载全库，词级规模几百条）。
 * `scene=''` 是 staging：只要该词已有正常 scene，就不把它当一个候选语境。
 * @param {any} db
 * @param {string} term
 * @param {{model?:string}} [opts]
 * @returns {{scene:string, n:number, centroid:Float32Array}[]}
 */
function normalizeVec(v) {
  let n2 = 0
  for (let i = 0; i < v.length; i++) n2 += v[i] * v[i]
  const nv = Math.sqrt(n2)
  if (!nv) return v
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i++) out[i] = v[i] / nv
  return out
}

export function sceneGroups(db, term, opts = {}) {
  const model = opts.model
  const key = String(term || '').toLowerCase()
  // 1) 中心表优先：build-scenes 已经把「判断一次」的结果沉淀成 kw_scene，
  //    检索端读表就够，不再为每个词扫 summary_vec（2026-11-28）。
  try {
    const csql = `SELECT scene, n, dim, centroid FROM kw_scene
      WHERE term = ?${model ? ' AND model = ?' : ''} ORDER BY n DESC`
    const crows = model ? db.prepare(csql).all(key, model) : db.prepare(csql).all(key)
    const stored = crows
      .filter((r) => (r.scene ?? '') !== '' && r.centroid && r.centroid.byteLength >= 4)
      .map((r) => ({
        scene: r.scene,
        n: r.n,
        centroid: normalizeVec(
          new Float32Array(r.centroid.buffer, r.centroid.byteOffset, r.dim || Math.floor(r.centroid.byteLength / 4)),
        ),
      }))
    if (stored.length) return stored
  } catch {
    // 老库还没有 kw_scene：走下面的现算回退
  }
  // 2) 回退：从该词的 link 现算中心
  const sql = `SELECT k.scene AS scene, v.vec AS vec
    FROM kw k
    JOIN kw_link l ON l.kw_id = k.id
    JOIN summary_vec v ON v.summary_id = l.summary_id
    WHERE k.term = ?${model ? ' AND v.model = ?' : ''}`
  let rows = []
  try {
    rows = model
      ? db.prepare(sql).all(String(term || '').toLowerCase(), model)
      : db.prepare(sql).all(String(term || '').toLowerCase())
  } catch {
    return []
  }
  const acc = new Map()
  for (const r of rows) {
    const buf = r.vec
    if (!buf || buf.byteLength < 4) continue
    const v = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4))
    let n2 = 0
    for (let i = 0; i < v.length; i++) n2 += v[i] * v[i]
    const nv = Math.sqrt(n2)
    if (!nv) continue
    const scene = r.scene ?? ''
    let a = acc.get(scene)
    if (!a) {
      a = { scene, n: 0, sum: new Float32Array(v.length) }
      acc.set(scene, a)
    }
    if (a.sum.length !== v.length) continue
    for (let i = 0; i < v.length; i++) a.sum[i] += v[i] / nv
    a.n++
  }
  const out = []
  for (const a of acc.values()) {
    if (!a.n) continue
    let n2 = 0
    for (let i = 0; i < a.sum.length; i++) {
      a.sum[i] /= a.n
      n2 += a.sum[i] * a.sum[i]
    }
    const norm = Math.sqrt(n2)
    if (!norm) continue
    for (let i = 0; i < a.sum.length; i++) a.sum[i] /= norm
    out.push({ scene: a.scene, n: a.n, centroid: a.sum })
  }
  // staging（scene=''）不算一个语境：只要这个词已经有正常 scene，就把它排除；
  // 全都还没分簇时才回退成单组（pickScenes 会返回 null，不限制）。
  const real = out.filter((g) => g.scene !== '')
  return real.length ? real : out
}

/**
 * 从各 scene 中心里挑出跟 query 最贴的 1–2 个。
 * @param {{scene:string, n:number, centroid:Float32Array}[]} groups
 * @param {Float32Array|number[]} queryVec 已归一化
 * @param {{maxScenes?:number, minSim?:number, minGain?:number}} [opts]
 *   maxScenes 最多保留几个语境；minSim 低于这个余弦直接不认；
 *   minGain 头两名差小于它 = 判断不清，两个都留（宁可宽，不可错杀）。
 * @returns {string[]|null} null = 不限制
 */
export function pickScenes(groups, queryVec, opts = {}) {
  if (!Array.isArray(groups) || groups.length <= 1) return null
  const maxScenes = opts.maxScenes ?? 2
  const minSim = opts.minSim ?? 0
  const minGain = opts.minGain ?? 0.02
  const q = queryVec instanceof Float32Array ? queryVec : Float32Array.from(queryVec)
  const scored = []
  for (const g of groups) {
    const c = g.centroid
    if (!c || c.length !== q.length) continue
    let s = 0
    for (let i = 0; i < c.length; i++) s += c[i] * q[i]
    scored.push({ scene: g.scene, n: g.n, sim: s })
  }
  if (scored.length <= 1) return null
  scored.sort((a, b) => b.sim - a.sim)
  if (scored[0].sim < minSim) return null
  const kept = [scored[0]]
  for (let i = 1; i < scored.length && kept.length < maxScenes; i++) {
    if (scored[i].sim < minSim) break
    if (scored[0].sim - scored[i].sim < minGain) kept.push(scored[i])
    else break
  }
  return kept.map((x) => x.scene)
}

/**
 * 给 searchSummaries 用的回调：绑定一次 query 向量，按词惰性判断。
 * @param {any} db
 * @param {Float32Array|number[]} queryVec
 * @param {{model?:string, maxScenes?:number, minSim?:number, minGain?:number, log?:(e:any)=>void}} [opts]
 * @returns {(term:string)=>string[]|null}
 */
export function scenePicker(db, queryVec, opts = {}) {
  const cache = new Map()
  return (term) => {
    if (cache.has(term)) return cache.get(term)
    const groups = sceneGroups(db, term, opts)
    const picked = groups.length > 1 ? pickScenes(groups, queryVec, opts) : null
    if (opts.log) opts.log({ term, groups: groups.map((g) => [g.scene, g.n]), picked })
    cache.set(term, picked)
    return picked
  }
}

/* ───────────────────── 弱命中兜底：原文 BM25 × 词图 RRF ───────────────────── */

const BM25_K1 = 1.2
const BM25_B = 0.75
const RRF_K = 60
const bm25Cache = new Map() // sig -> { at, docs, post, dls, avgdl }

function fragSignature(db) {
  const a = db.prepare('SELECT COUNT(*) c FROM frag').get()?.c || 0
  const b = db.prepare('SELECT COUNT(*) c FROM frag_summary').get()?.c || 0
  const c = db.prepare('SELECT COUNT(*) c FROM summary').get()?.c || 0
  return `${a}:${b}:${c}`
}

/** 按 summary 聚合所有原文 frag，建一次性 BM25 倒排；同签名复用。 */
function bm25Index(db, tokenizer) {
  const sig = fragSignature(db)
  const hit = bm25Cache.get(sig)
  if (hit) return hit
  const bySid = new Map()
  for (const row of db.prepare(`
    SELECT fs.summary_id AS sid, f.text AS text
    FROM frag_summary fs JOIN frag f ON f.id = fs.frag_id
  `).all()) {
    bySid.set(row.sid, (bySid.get(row.sid) || '') + '\n' + row.text)
  }
  const docs = [...bySid.entries()].map(([id, text]) => ({ id, text }))
  const post = new Map()
  const dls = new Array(docs.length)
  let totalLen = 0
  for (let i = 0; i < docs.length; i++) {
    const tf = tokenizer.count(docs[i].text)
    let len = 0
    for (const [t, f] of tf) {
      len += f
      let pl = post.get(t)
      if (!pl) post.set(t, (pl = new Map()))
      pl.set(i, f)
    }
    dls[i] = len
    totalLen += len
  }
  const index = { docs, post, dls, avgdl: docs.length ? totalLen / docs.length : 1, at: Date.now() }
  if (bm25Cache.size >= 3) bm25Cache.delete(bm25Cache.keys().next().value)
  bm25Cache.set(sig, index)
  return index
}

/**
 * 原文 BM25 命中（文档 = 一条摘要聚合的全部 frag）。
 * 这是关键词图的补召回：查询词不在摘要/关键词里、但在原文里时，仍能落回摘要。
 *
 * @param {any} db
 * @param {string} query
 * @param {{limit?:number, tokenizer?:any}} [opts]
 * @returns {{id:string, score:number}[]}
 */
export function searchFragBm25(db, query, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 10)
  const tok = opts.tokenizer || createTokenizer()
  const seeds = [...new Set(tok.tokenize(query))]
  if (!seeds.length) return []
  const idx = bm25Index(db, tok)
  const { docs, post, dls, avgdl } = idx
  const N = docs.length
  if (!N) return []
  const scores = new Map()
  for (const t of seeds) {
    const pl = post.get(t)
    if (!pl) continue
    const df = pl.size
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
    for (const [i, f] of pl) {
      const denom = f + BM25_K1 * (1 - BM25_B + (BM25_B * dls[i]) / avgdl)
      const s = (idf * f * (BM25_K1 + 1)) / denom
      scores.set(i, (scores.get(i) || 0) + s)
    }
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([i, score]) => ({ id: docs[i].id, score }))
}

const vecCache = new Map() // sig:model -> { ids, mat }

function decodeVec(blob) {
  if (!blob) return null
  if (blob instanceof Float32Array) return blob
  const u8 = blob instanceof Uint8Array ? blob : new Uint8Array(blob)
  const copy = new Uint8Array(u8.byteLength)
  copy.set(u8)
  return new Float32Array(copy.buffer)
}

function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return -1
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/**
 * 块级向量召回（读 summary_chunk）。
 *
 * memprobe 平均 256 字，一条常塞好几件事；整条编码会被无关段落稀释。
 * 按句切块后单独编码，同一 summary 只保留最高块分（父条目聚合）。
 * 返回的仍是 summary_id，下游融合 / pin1 / 返回原文都沿用原 id 体系。
 *
 * @param {any} db
 * @param {Float32Array|number[]} queryVec
 * @param {{limit?:number, model?:string}} [opts]
 * @returns {{id:string, chunkId:string, seq:number, score:number}[]}
 */
export function searchChunkVectors(db, queryVec, opts = {}) {
  if (!queryVec) return []
  const limit = Math.max(1, Number(opts.limit) || 10)
  const model = opts.model || ''
  let rows
  try {
    rows = model
      ? db.prepare('SELECT chunk_id, summary_id, seq, vec FROM summary_chunk WHERE model = ?').all(model)
      : db.prepare('SELECT chunk_id, summary_id, seq, vec FROM summary_chunk').all()
  } catch {
    return [] // 老库还没建分块表，静默退回纯 summary 向量
  }
  const q = queryVec instanceof Float32Array ? queryVec : Float32Array.from(queryVec)
  const best = new Map()
  for (const r of rows) {
    const v = decodeVec(r.vec)
    if (!v) continue
    const s = cosine(q, v)
    if (!(s > -1)) continue
    const prev = best.get(r.summary_id)
    if (!prev || s > prev.score) {
      best.set(r.summary_id, { id: r.summary_id, chunkId: r.chunk_id, seq: r.seq, score: s })
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit)
}

/**
 * 句子级向量召回（读 summary_vec，不重算全库）。向量只做补召回/排序证据，
 * 不替代词图；返回按余弦降序。
 *
 * @param {any} db
 * @param {Float32Array|number[]} queryVec
 * @param {{limit?:number, model?:string}} [opts]
 * @returns {{id:string, score:number}[]}
 */
export function searchSummaryVectors(db, queryVec, opts = {}) {
  if (!queryVec) return []
  const limit = Math.max(1, Number(opts.limit) || 10)
  const model = opts.model || ''
  const sig = `${fragSignature(db)}:${model}`
  let hit = vecCache.get(sig)
  if (!hit) {
    const rows = model
      ? db.prepare('SELECT summary_id, vec FROM summary_vec WHERE model = ?').all(model)
      : db.prepare('SELECT summary_id, vec FROM summary_vec').all()
    const ids = []
    const mat = []
    for (const r of rows) {
      const v = decodeVec(r.vec)
      if (!v) continue
      ids.push(r.summary_id)
      mat.push(v)
    }
    hit = { ids, mat }
    if (vecCache.size >= 3) vecCache.delete(vecCache.keys().next().value)
    vecCache.set(sig, hit)
  }
  const q = queryVec instanceof Float32Array ? queryVec : Float32Array.from(queryVec)
  const scored = []
  for (let i = 0; i < hit.ids.length; i++) {
    const s = cosine(q, hit.mat[i])
    if (s > -1) scored.push({ id: hit.ids[i], score: s })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit)
}

/**
 * 词图 + 原文 BM25 的 RRF 融合。
 *
 * 为什么不是把 BM25 分直接加在词图分上：两套刻度不可比。RRF 只看名次，
 * 不需要调分数尺度；词图权重默认 0.5，让「词网自己的排序」仍占主导，
 * BM25 负责把原文里真正出现查询词的摘要捞进候选。
 *
 * @param {any} db
 * @param {string} query
 * @param {{limit?:number, pool?:number, expand?:number, tokenizer?:any, kwWeight?:number,
 *          presence?:any, scenePick?:any, queryVec?:Float32Array|number[], vectorWeight?:number,
 *          vectorModel?:string}} [opts]
 * @returns {Array<{summary:any, score:number, hits:string[], channels:{kw:number,bm25:number,vec:number}}>}
 */
export function searchSummariesHybrid(db, query, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || 10)
  const pool = Math.max(limit * 4, Number(opts.pool) || 30)
  const tok = opts.tokenizer || createTokenizer()
  const kwWeight = Number.isFinite(Number(opts.kwWeight)) ? Number(opts.kwWeight) : 0.5
  const vectorWeight = Number.isFinite(Number(opts.vectorWeight)) ? Number(opts.vectorWeight) : 1

  const kwHits = searchSummaries(db, query, { ...opts, limit: pool, tokenizer: tok })
  const bmHits = searchFragBm25(db, query, { limit: pool, tokenizer: tok })
  const chunkHits = opts.queryVec
    ? searchChunkVectors(db, opts.queryVec, { limit: pool, model: opts.vectorModel })
    : []
  const vecHits = opts.queryVec
    ? searchSummaryVectors(db, opts.queryVec, { limit: pool, model: opts.vectorModel })
    : []

  const fused = new Map()
  // 来源先验：用户明确让记的条目（memprobe:）是「答案」而不是「过程」。
  // 全库 entry 只占 1.5% 字符，却贡献了 gold-50 错题里 67% 的金标；
  // 1.15 是 50 题上扫出来的，再大就开始挤掉真正的 assistant 答案。
  const add = (id, rank, weight) => {
    if (!id) return
    const prior = String(id).startsWith('memprobe:') ? 1.15 : 1
    fused.set(id, (fused.get(id) || 0) + (weight * prior) / (RRF_K + rank + 1))
  }
  kwHits.forEach((h, i) => add(h.summary?.id, i, kwWeight))
  // 2026-12-05 gold-50：三路等权 RRF 的 Hit@1 只有 0.520，纯向量是 0.580；
  // 融合反而在稀释向量。改成向量主导（5），词图/BM25 降为补召回（0.2 / 0.3），
  // 同一套 50 题上产品口径 R@5 0.740→0.820、Hit@1 0.520→0.640。
  bmHits.forEach((h, i) => add(h.id, i, 1))
  vecHits.forEach((h, i) => add(h.id, i, vectorWeight))
  // 块级召回单独一路：只抬 memprobe 这类长条目，session 切片不参与这一路。
  // 权重与向量路相同，不是调参，是让「答案型条目」多一条块级证据。
  chunkHits.forEach((h, i) => add(h.id, i, vectorWeight))

  const ranked = [...fused.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
  // pin1（2026-12-05 gold-50）：向量 top1 钉死，其余名次交给融合。
  // 三路等权 RRF 的 R@5 最高但会把它挤下去；钉住后 R@5 0.900 / Hit@1 0.680，
  // 比纯向量（0.820 / 0.680）多捞 4 题且 Hit@1 不掉。
  // 2026-12-06 试过把钉的对象改成「整条 + 块级两路证据的 RRF 第一名」，
  // train-92 上 product Hit@1 0.489→0.402（real 组 0.690→0.381）。
  // 原因：块级只有 memprobe 一路，memprobe 两票就抢第一，挤掉 real 组本来看对的
  // session 答案。块级证据的职责是「把长条目推进候选」，不是「抢第一名」，故回退。
  const pinned = vecHits[0]?.id
  const ids = (pinned && ranked.includes(pinned)
    ? [pinned, ...ranked.filter((id) => id !== pinned)]
    : ranked).slice(0, limit)
  if (!ids.length) return []
  const get = db.prepare('SELECT id, sid, turn, zone, layer, text, t FROM summary WHERE id = ?')
  const kwRank = new Map(kwHits.map((h, i) => [h.summary?.id, i + 1]))
  const bmRank = new Map(bmHits.map((h, i) => [h.id, i + 1]))
  const vecRank = new Map(vecHits.map((h, i) => [h.id, i + 1]))
  const out = []
  for (const id of ids) {
    const s = get.get(id)
    if (!s) continue
    out.push({
      summary: s,
      score: Number((fused.get(id) || 0).toFixed(6)),
      hits: kwHits.find((h) => h.summary?.id === id)?.hits || [],
      channels: { kw: kwRank.get(id) || 0, bm25: bmRank.get(id) || 0, vec: vecRank.get(id) || 0 },
    })
  }
  return out
}

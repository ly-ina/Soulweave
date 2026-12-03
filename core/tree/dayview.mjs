// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/dayview.mjs —— 一天的「日视图」（读出侧，不新增事实源）。
 *
 * 只做一件事：把某一天已经存在的 summary 按时间聚成 5–10 个事件，
 * 每段带指针回 frag（原文切片 id），并列出当天有原文、却没有摘要覆盖的时段。
 *
 * 三条纪律：
 *   1. 不生成新事实。事件文字全部来自 summary 原文拼接，标 [摘要视图]。
 *   2. 摘要缺失就写缺失，不拿相邻时段补。模糊必须被标注。
 *   3. 指针是 frag.id（sid:seq:idx），点回原文才叫读到事实。
 *
 * 纯函数：接受已打开的 DatabaseSync，不自己开关库。
 */

export const DAYVIEW_VERSION = 1
const MINUTE = 60 * 1000
const DEFAULT_GAP_MS = 20 * MINUTE
export const MIN_EVENTS = 5
export const MAX_EVENTS = 10

/** 把 YYYY-MM-DD + 时区偏移换成 [start, end) 毫秒。 */
export function parseDayRange(date, tzOffsetMinutes = 480) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''))
  if (!m) throw new Error(`日期格式应为 YYYY-MM-DD：${date}`)
  const [, y, mo, d] = m.map(Number)
  const utc = Date.UTC(y, mo - 1, d)
  const probe = new Date(utc)
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
    throw new Error(`日期不存在：${date}`)
  }
  const start = utc - tzOffsetMinutes * MINUTE
  return { start, end: start + 24 * 60 * MINUTE, tzOffsetMinutes }
}

/** 取某天所有 summary 及其关联 frag，按时间升序。 */
function readDayRows(db, start, end) {
  return db.prepare(`
    SELECT s.id AS summary_id, s.sid AS session_id, s.turn, s.zone, s.layer, s.t, s.text AS summary_text,
           f.id AS frag_id, f.seq, f.idx, f.role, f.t AS frag_t
      FROM summary s
      LEFT JOIN frag_summary fs ON fs.summary_id = s.id
      LEFT JOIN frag f ON f.id = fs.frag_id
     WHERE s.t >= ? AND s.t < ?
     ORDER BY s.t ASC, f.seq ASC, f.idx ASC
  `).all(start, end)
}

/** 当天有原文、但没有任何 summary 关联的 frag。 */
function readUncoveredFrags(db, start, end) {
  return db.prepare(`
    SELECT f.id AS frag_id, f.sid AS session_id, f.seq, f.idx, f.role, f.t
      FROM frag f
      LEFT JOIN frag_summary fs ON fs.frag_id = f.id
     WHERE f.t >= ? AND f.t < ? AND fs.frag_id IS NULL
     ORDER BY f.t ASC
  `).all(start, end)
}

/** 把按时间排好的一串东西切成「间隔 > gapMs 就断开」的段。 */
export function groupByGap(items, gapMs = DEFAULT_GAP_MS, timeOf = (x) => x.t) {
  const groups = []
  let cur = []
  let last = null
  for (const it of items) {
    const t = timeOf(it)
    if (cur.length && Number.isFinite(t) && Number.isFinite(last) && t - last > gapMs) {
      groups.push(cur)
      cur = []
    }
    cur.push(it)
    if (Number.isFinite(t)) last = t
  }
  if (cur.length) groups.push(cur)
  return groups
}

/** 段数超标时，反复合并「间隔最短」的相邻两段。 */
function mergeDown(groups, maxEvents, timeOf = (x) => x.t) {
  const out = groups.slice()
  while (out.length > maxEvents) {
    let best = 0
    let bestGap = Infinity
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i][out[i].length - 1]
      const b = out[i + 1][0]
      const gap = timeOf(b) - timeOf(a)
      if (gap < bestGap) { bestGap = gap; best = i }
    }
    out.splice(best, 2, [...out[best], ...out[best + 1]])
  }
  return out
}

/** 段数太少时，把最长的段按条数二分，直到够数（不伪造语义边界，只是时间窗切分）。 */
function splitUp(groups, target, timeOf = (x) => x.t) {
  const out = groups.map((g) => g.slice())
  while (out.length < target) {
    let idx = -1
    let score = -1
    for (let i = 0; i < out.length; i++) {
      const g = out[i]
      if (g.length < 2) continue
      const span = timeOf(g[g.length - 1]) - timeOf(g[0])
      const s = g.length * 1e9 + (Number.isFinite(span) ? span : 0)
      if (s > score) { score = s; idx = i }
    }
    if (idx < 0) break
    const g = out[idx]
    const mid = Math.floor(g.length / 2)
    out.splice(idx, 1, g.slice(0, mid), g.slice(mid))
  }
  return out
}

function clip(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length <= n ? s : `${s.slice(0, n)}…`
}

function topZone(items) {
  const count = new Map()
  for (const it of items) count.set(it.zone, (count.get(it.zone) || 0) + 1)
  let best = ''
  let n = 0
  for (const [z, c] of count) if (c > n) { best = z; n = c }
  return best || 'misc'
}

function hhmm(t, tzOffsetMinutes) {
  if (!Number.isFinite(t)) return '--:--'
  const d = new Date(t + tzOffsetMinutes * MINUTE)
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

/**
 * 构建日视图。
 * @param {object} db 已打开的 DatabaseSync（由调用方开关，本模块不碰驱动）
 * @param {{date?: string, tzOffsetMinutes?: number, maxEvents?: number, gapMs?: number}} opts
 */
export function buildDayView(db, opts = {}) {
  const tzOffsetMinutes = Number.isFinite(opts.tzOffsetMinutes) ? opts.tzOffsetMinutes : 480
  const now = Date.now()
  const date = opts.date || new Date(now + tzOffsetMinutes * MINUTE).toISOString().slice(0, 10)
  const { start, end } = parseDayRange(date, tzOffsetMinutes)
  const maxEvents = Math.min(MAX_EVENTS, Math.max(1, Number.isFinite(opts.maxEvents) ? opts.maxEvents : 8))
  const gapMs = Number.isFinite(opts.gapMs) ? opts.gapMs : DEFAULT_GAP_MS

  const rows = readDayRows(db, start, end)
  const bySummary = new Map()
  for (const r of rows) {
    let item = bySummary.get(r.summary_id)
    if (!item) {
      item = {
        id: r.summary_id, sessionId: r.session_id, turn: r.turn, zone: r.zone || 'misc',
        layer: r.layer, t: r.t, text: String(r.summary_text || ''), frags: [],
      }
      bySummary.set(r.summary_id, item)
    }
    if (r.frag_id) {
      item.frags.push({ id: r.frag_id, seq: r.seq, idx: r.idx, role: r.role, t: r.frag_t })
    }
  }
  const summaries = [...bySummary.values()].sort((a, b) => a.t - b.t)
  const rawGroups = groupByGap(summaries, gapMs)
  const merged = mergeDown(rawGroups, maxEvents)
  const targetMin = Math.min(MIN_EVENTS, maxEvents, summaries.length)
  const groups = splitUp(merged, targetMin)

  const events = groups.map((items) => {
    const frags = []
    const seen = new Set()
    for (const it of items) {
      for (const f of it.frags) {
        if (seen.has(f.id)) continue
        seen.add(f.id)
        frags.push(f)
      }
    }
    frags.sort((a, b) => (a.t ?? 0) - (b.t ?? 0))
    const texts = items.map((it) => clip(it.text, 45))
    const shown = texts.slice(0, 3)
    const more = texts.length - shown.length
    return {
      start: items[0].t,
      end: items[items.length - 1].t,
      turnFrom: Math.min(...items.map((it) => it.turn)),
      turnTo: Math.max(...items.map((it) => it.turn)),
      zone: topZone(items),
      summaryCount: items.length,
      text: shown.join('；') + (more > 0 ? `；…另 ${more} 条` : ''),
      frags,
      fragIds: frags.map((f) => f.id),
    }
  })

  const uncoveredRows = readUncoveredFrags(db, start, end)
  const uncovered = groupByGap(uncoveredRows, gapMs).map((items) => ({
    start: items[0].t,
    end: items[items.length - 1].t,
    count: items.length,
    fragIds: items.map((f) => f.frag_id),
  }))

  return {
    version: DAYVIEW_VERSION,
    date,
    tzOffsetMinutes,
    start,
    end,
    summaryCount: summaries.length,
    fragCount: summaries.reduce((n, s) => n + s.frags.length, 0),
    eventCount: events.length,
    events,
    uncovered,
    truncatedGroups: rawGroups.length > groups.length,
  }
}

const NOTE = '注：事件文字是抽取式摘要的拼接，不是事实；点回 frag 指针才算读到原文。'

/** 渲染成给人看的短文本。 */
export function renderDayView(view, opts = {}) {
  const tz = view.tzOffsetMinutes
  const lines = []
  lines.push(`【日视图 ${view.date} · UTC${tz >= 0 ? '+' : '-'}${Math.abs(tz / 60)}】`)
  if (!view.summaryCount) {
    lines.push('这一天没有摘要记录。')
    if (view.uncovered.length) {
      lines.push(`另有 ${view.uncovered.length} 段原文未被摘要（见下）。`)
    } else {
      lines.push('也没有原文切片。')
    }
  } else {
    lines.push(`摘要 ${view.summaryCount} 条 · 原文 ${view.fragCount} 条 · 事件 ${view.eventCount} 段`)
    view.events.forEach((e, i) => {
      lines.push('')
      lines.push(`${i + 1}. ${hhmm(e.start, tz)}–${hhmm(e.end, tz)} · turn ${e.turnFrom}–${e.turnTo} · ${e.zone} · 摘要 ${e.summaryCount} 条`)
      lines.push(`   [摘要视图] ${e.text}`)
      const shown = e.fragIds.slice(0, 3)
      const rest = e.fragIds.length - shown.length
      lines.push(`   指针：${shown.join(' · ')}${rest > 0 ? ` · +${rest} 条` : ''}`)
    })
  }
  if (view.uncovered.length) {
    lines.push('')
    lines.push('未覆盖时段（有原文、无摘要）：')
    for (const g of view.uncovered.slice(0, 5)) {
      lines.push(`  · ${hhmm(g.start, tz)}–${hhmm(g.end, tz)} · ${g.count} 条原文 · ${g.fragIds[0]}${g.count > 1 ? ' …' : ''}`)
    }
    if (view.uncovered.length > 5) lines.push(`  · …另 ${view.uncovered.length - 5} 段`)
  } else if (view.summaryCount) {
    lines.push('')
    lines.push('未覆盖时段：无（当天原文全部有摘要）。')
  }
  if (opts.note !== false) {
    lines.push('')
    lines.push(NOTE)
  }
  return lines.join('\n')
}

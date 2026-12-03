// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/time-window.mjs —— 把「上个月那阵子」这类模糊时间说法换成一段可审的日期区间（零宿主依赖）。
 *
 * 设计口径（2026-12-01 伊纳定）：
 *   1. 时间窗是**排序偏好**，不是硬过滤。窗里一张卡都没有时必须退回全量，
 *      「宁可重复一点，也不要提了却什么都没有」。
 *   2. 只认能落成明确起止的写法。认不出就返回 null，绝不猜。
 *   3. 区间按本地时区算 [from, to] 闭区间，日期粒度到天。
 */

const DAY = 86_400_000

const startOfDay = (ms) => {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

const endOfDay = (ms) => startOfDay(ms) + DAY - 1

const dayWindow = (ms) => {
  const from = startOfDay(ms)
  return { from, to: endOfDay(ms) }
}

const monthWindow = (year, monthIndex) => {
  const from = new Date(year, monthIndex, 1).getTime()
  const to = new Date(year, monthIndex + 1, 1).getTime() - 1
  return { from, to }
}

const yearWindow = (year) => ({
  from: new Date(year, 0, 1).getTime(),
  to: new Date(year + 1, 0, 1).getTime() - 1,
})

const seasonWindow = (year, season) => {
  // 冬跨年：12 月 + 次年 1、2 月
  if (season === '冬') {
    // 冬 = 12 月 + 次年 1、2 月（到次年 3 月 1 日前一秒）
    return { from: new Date(year, 11, 1).getTime(), to: new Date(year + 1, 2, 1).getTime() - 1 }
  }
  const spans = { 春: [2, 3], 夏: [5, 6], 秋: [8, 9] }
  const [m1, m2] = spans[season]
  const from = new Date(year, m1, 1).getTime()
  const to = new Date(year, m2 + 1, 1).getTime() - 1
  return { from, to }
}

const shiftMonth = (year, monthIndex, delta) => {
  const d = new Date(year, monthIndex + delta, 1)
  return { year: d.getFullYear(), month: d.getMonth() }
}

/**
 * @param {string} text 用户原话（不是切词后的词表——「上个月」会被切碎）
 * @param {number} nowMs 基准时刻，测试可注入
 * @returns {{from:number,to:number,label:string,kind:string}|null}
 */
export function parseTimeWindow(text, nowMs = Date.now()) {
  /* 2026-12-01 真 bug：查询里混进 ISO 时间戳（2026-12-01T11:02:52）时，
     会被当成「这一天的日期窗」，把「上个月」整个顶掉。先把时间戳剥掉。 */
  const raw = (typeof text === 'string' ? text : '')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, ' ')
  if (raw.trim() === '') return null
  const now = new Date(nowMs)
  const Y = now.getFullYear()
  const M = now.getMonth()
  const D = now.getDate()

  const wrap = (range, label, kind) => ({ ...range, label, kind })

  // —— 年/季/月/日 的显式修饰词先摘出来，供后面的「去年的冬天」这类组合用 ——
  const relYear = /前年/.test(raw) ? -2 : /去年|上一年/.test(raw) ? -1 : /今年|本年/.test(raw) ? 0 : null

  // 1) 具体日期：YYYY-MM-DD / YYYY年M月D日 / M月D日 / M月
  const ymd = raw.match(/(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})[日号]?/)
  if (ymd) {
    const [y, m, d] = [Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])]
    const t = new Date(y, m, d).getTime()
    return wrap(dayWindow(t), `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, 'day')
  }
  const ym = raw.match(/(20\d{2})[-/年](\d{1,2})月?/)
  if (ym) {
    const [y, m] = [Number(ym[1]), Number(ym[2]) - 1]
    return wrap(monthWindow(y, m), `${y}-${String(m + 1).padStart(2, '0')}`, 'month')
  }
  /* 「去年11月」这种带年份修饰的月份，得在「去年=整年」之前接住。 */
  const relYm = raw.match(/(去年|今年|前年)\s*(\d{1,2})月/)
  if (relYm) {
    const y = Y + (relYm[1] === '去年' ? -1 : relYm[1] === '前年' ? -2 : 0)
    const m = Number(relYm[2]) - 1
    return wrap(monthWindow(y, m), `${y}-${String(m + 1).padStart(2, '0')}`, 'month')
  }
  const md = raw.match(/(\d{1,2})月(\d{1,2})[日号]/)
  if (md) {
    const y = relYear === null ? Y : Y + relYear
    const t = new Date(y, Number(md[1]) - 1, Number(md[2])).getTime()
    return wrap(dayWindow(t), `${y}-${String(Number(md[1])).padStart(2, '0')}-${String(Number(md[2])).padStart(2, '0')}`, 'day')
  }
  const yOnly = raw.match(/(20\d{2})年(?!\d)/)
  if (yOnly) {
    const y = Number(yOnly[1])
    return wrap(yearWindow(y), String(y), 'year')
  }

  // 2) 季节（可带 去年/今年/前年）
  const season = raw.match(/(春天|春季|春|夏天|夏季|夏|秋天|秋季|秋|冬天|冬季|冬)/)
  if (season && /季|天/.test(season[1])) {
    const ch = season[1][0]
    const baseYear = relYear === null ? Y : Y + relYear
    // 没写年份时：冬天在 1、2 月要算到上一个冬天
    const year = relYear === null && ch === '冬' && M <= 1 ? Y - 1 : baseYear
    const label = `${year}${relYear === null ? '' : '（去年）'}${ch}`
    return wrap(seasonWindow(year, ch), label, 'season')
  }

  // 3) N 个月 / N 周 / N 天 以内
  const spanMonth = raw.match(/(?:最近|近|这)\s*(\d{1,2})\s*个?月/)
  if (spanMonth) {
    const n = Math.max(1, Number(spanMonth[1]))
    const start = shiftMonth(Y, M, -(n - 1))
    return wrap(
      { from: new Date(start.year, start.month, 1).getTime(), to: endOfDay(nowMs) },
      `近${n}个月`,
      'span',
    )
  }
  const spanDay = raw.match(/(?:最近|近|这)\s*(\d{1,3})\s*天/)
  if (spanDay) {
    const n = Math.max(1, Number(spanDay[1]))
    return wrap({ from: startOfDay(nowMs - (n - 1) * DAY), to: endOfDay(nowMs) }, `近${n}天`, 'span')
  }

  // 4) 日粒度
  if (/大前天/.test(raw)) return wrap(dayWindow(nowMs - 3 * DAY), '大前天', 'day')
  if (/前天/.test(raw)) return wrap(dayWindow(nowMs - 2 * DAY), '前天', 'day')
  if (/昨天|昨日/.test(raw)) return wrap(dayWindow(nowMs - DAY), '昨天', 'day')
  if (/今天|今日|今晚/.test(raw)) return wrap(dayWindow(nowMs), '今天', 'day')

  // 5) 周粒度（周一为一周起点）
  const mondayOf = (ms) => {
    const d = new Date(startOfDay(ms))
    const wd = (d.getDay() + 6) % 7
    return d.getTime() - wd * DAY
  }
  if (/上上周|上上星期/.test(raw)) {
    const from = mondayOf(nowMs) - 14 * DAY
    return wrap({ from, to: from + 7 * DAY - 1 }, '上上周', 'week')
  }
  if (/上周|上个?星期|上星期/.test(raw)) {
    const from = mondayOf(nowMs) - 7 * DAY
    return wrap({ from, to: from + 7 * DAY - 1 }, '上周', 'week')
  }
  if (/这周|本周|这星期|本星期/.test(raw)) {
    const from = mondayOf(nowMs)
    return wrap({ from, to: from + 7 * DAY - 1 }, '本周', 'week')
  }

  // 6) 月粒度
  if (/上上个月|上上月/.test(raw)) {
    const s = shiftMonth(Y, M, -2)
    return wrap(monthWindow(s.year, s.month), '上上个月', 'month')
  }
  if (/上个月|上月|上一个月/.test(raw)) {
    const s = shiftMonth(Y, M, -1)
    return wrap(monthWindow(s.year, s.month), '上个月', 'month')
  }
  if (/这个月|本月|这一个月/.test(raw)) return wrap(monthWindow(Y, M), '本月', 'month')
  if (relYear !== null && relYear !== 0) {
    const y = Y + relYear
    // 「去年」不带月时按整年算；「去年11月」上面已被 md/ym 分支接住
    return wrap(yearWindow(y), relYear === -1 ? '去年' : '前年', 'year')
  }
  if (/今年|本年/.test(raw)) return wrap(yearWindow(Y), '今年', 'year')

  return null
}

/** 毫秒时间戳是否落在窗口里。解析不了就返回 null（调用方当作「不知道」）。 */
export function inWindowMs(ms, window) {
  if (!window) return null
  const n = Number(ms)
  if (!Number.isFinite(n) || n <= 0) return null
  return n >= window.from && n <= window.to
}

/** 日期串 `2026-11-01` 是否落在窗口里。解析不了就返回 null（调用方当作「不知道」）。 */
export function inWindow(dateStr, window) {
  if (!window || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr ?? ''))) return null
  const [y, m, d] = String(dateStr).split('-').map(Number)
  const t = new Date(y, m - 1, d).getTime()
  return inWindowMs(t, window)
}

/** 临时用：把区间印成人能看的一行，进日志用。 */
export function describeWindow(window) {
  if (!window) return '-'
  const fmt = (ms) => {
    const d = new Date(ms)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  return `${window.label}(${fmt(window.from)}~${fmt(window.to)})`
}

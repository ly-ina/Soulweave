// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * memory/origin-anchor.mjs —— 场景卡「原文」锚点的纯解析（2026-12-02）。
 *
 * 卡的写法是 `vault/self/2026-11-11.md §19:36`（日记坐标），
 * 同一段对话的原文又落在 frag 表里（t 为毫秒）。这里只把锚点翻成
 * 「可查询的时段」，不碰数据库、不碰 fs，方便 core 层与 check 直接测。
 *
 * 为什么要有它：场景卡负责「概念词 → 哪天」，但只给 vault 路径时，
 * 日记没解锁就成了一条死路；有了时段就能直接落到 frag 原文。
 */

const ANCHOR_RE = /vault\/self\/(\d{4}-\d{2}-\d{2})\.md[`\s]*(?:§\s*(\d{1,2}):(\d{2}))?/;

/** `vault/self/2026-11-11.md §19:36` → { date, hh, mm, raw }；认不出返回 null。 */
export function parseOriginAnchor(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const m = ANCHOR_RE.exec(raw);
  if (!m) return null;
  return {
    date: m[1],
    hh: m[2] === undefined ? null : Number(m[2]),
    mm: m[3] === undefined ? null : Number(m[3]),
    raw,
  };
}

/**
 * 锚点 → 查询区间 [from, to)（epoch 毫秒，与 frag.t 同单位）。
 * 带时刻：默认前后各留 3 / 6 分钟（一场对话不会只有一句话）；
 * 不带时刻：整天。时区默认 UTC+8。
 */
export function anchorRangeMs(anchor, options = {}) {
  if (!anchor || typeof anchor !== 'object') return null;
  const tz = Number.isFinite(Number(options.tzOffsetMinutes)) ? Number(options.tzOffsetMinutes) : 480;
  const beforeMin = Number.isFinite(Number(options.beforeMin)) ? Number(options.beforeMin) : 3;
  const afterMin = Number.isFinite(Number(options.afterMin)) ? Number(options.afterMin) : 6;
  const [y, mo, d] = String(anchor.date || '').split('-').map(Number);
  if (!y || !mo || !d) return null;
  const timed = Number.isInteger(anchor.hh) && Number.isInteger(anchor.mm);
  const base = Date.UTC(y, mo - 1, d, timed ? anchor.hh : 0, timed ? anchor.mm : 0) - tz * 60_000;
  if (timed) return { from: base - beforeMin * 60_000, to: base + afterMin * 60_000, timed: true };
  return { from: base, to: base + 24 * 60 * 60_000, timed: false };
}

/** 给日志/输出用的人话锚点。 */
export function describeAnchor(anchor) {
  if (!anchor) return '';
  if (Number.isInteger(anchor.hh) && Number.isInteger(anchor.mm)) {
    return `${anchor.date} ${String(anchor.hh).padStart(2, '0')}:${String(anchor.mm).padStart(2, '0')}`;
  }
  return String(anchor.date || '');
}

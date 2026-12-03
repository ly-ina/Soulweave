// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/tree/recall-candidates.mjs —— 上一轮召回的「备选待读」单槽。
 *
 * 2026-11-29 伊纳的设计：
 *   精准注入 top1；top2..N 不写库、不进上下文，只在进程内留一轮。
 *   如果 top1 想起来的不对，小汐可以调 soul_open 看备选，再按 id 展开。
 *
 * 约束：
 *   - 单槽。下一轮召回直接覆盖；不按 session 分桶（插件宿主里通常只有一个活跃会话，
 *     多会话并发时后写的赢，这是已知且可接受的 v1 限制）。
 *   - 只存摘要 id / 短片段 / 分数，不存原文；原文仍按 frag 指针回库取。
 *   - 10 分钟 TTL：会话停了以后不残留。
 */

const TTL_MS = 10 * 60_000
const SNIPPET_MAX = 120

let slot = null

function clipText(value, max = SNIPPET_MAX) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * @param {{session?:string,turn?:number,querySha?:string,entries?:Array}} input
 */
export function putRecallCandidates(input = {}) {
  const rows = Array.isArray(input.entries) ? input.entries : []
  const items = []
  for (const row of rows) {
    const id = String(row?.id ?? '').trim()
    if (!id) continue
    items.push({
      rank: items.length + 1,
      id,
      text: clipText(row?.text ?? row?.snippet ?? row?.content),
      score: Number(row?.score) || 0,
      injected: row?.injected === true,
    })
  }
  slot = {
    at: Date.now(),
    session: String(input.session ?? ''),
    turn: Number(input.turn) || 0,
    querySha: String(input.querySha ?? ''),
    items,
  }
  return slot
}

/** 取上一轮备选；过期返回 null。 */
export function getRecallCandidates({ maxAgeMs = TTL_MS } = {}) {
  if (!slot) return null
  if (Date.now() - slot.at > maxAgeMs) return null
  return slot
}

/** 把某条备选标记为已展开（只影响本次进程内显示，不落库）。 */
export function markCandidateOpened(id) {
  if (!slot) return false
  const hit = slot.items.find((item) => item.id === id)
  if (!hit) return false
  hit.opened = true
  return true
}

/** 仅供测试/诊断。 */
export function clearRecallCandidates() {
  slot = null
}

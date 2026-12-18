// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/recall-state.mjs —— 召回条目挑选/渲染、重载冷却、状态行发射计划（零宿主依赖）。
 *
 * 2026-11-19 解耦第 4 块：从 index.js 原样搬出，逻辑未改。
 */
import { asText, clip } from './text.mjs'

export const SOUL_STATE_KIND = 'soul-state'

/** 触发器注入的消息来源（2026-11-10）：单独一种 kind，便于日志与测试区分。 */
export const SOUL_TRIGGER_KIND = 'soul-trigger'

/** 每轮关键记忆召回的消息来源（2026-11-11 v2）：另一种 kind，预算上排在 trigger 之后。 */
export const SOUL_RECALL_KIND = 'soul-recall'

/** 2026-11-26 v0.12.2 第六路：L1 图 2 跳联想补召回（与 recall 分开，日志好统计）。 */
export const SOUL_ASSOC_KIND = 'soul-assoc'

/** 召回正文与查询文本的截断长度（字）。 */
export const RECALL_TEXT_MAX_CHARS = 120

/**
 * 从 `backend.search` 的返回里挑第一条可用召回（v2）。
 *
 * 现有三个后端的 `search` 实际返回 `{ entries: [{ loc, snippet }], note }`，
 * `loc` 形如 `记忆库/fact#f00001`；交办单写的则是 `[{ id, content }]` 这种直给形状。
 * 这里两种都收：缺 id 或缺正文的行跳过，凑不出完整一对就返回 null（宁可不注入）。
 */
export function pickRecallEntry(result) {
  const rows = Array.isArray(result) ? result : Array.isArray(result?.entries) ? result.entries : []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const loc = asText(String(row.loc ?? ''))
    const rawId = asText(String(row.id ?? ''))
    const id = rawId || (loc.includes('#') ? asText(loc.slice(loc.lastIndexOf('#') + 1)) : '')
    const summary = asText(String(row.content ?? '')) || asText(String(row.snippet ?? ''))
    /* 2026-12-02：矩阵命中可带原文邻域；摘要说「是什么」，原文说「当时到底说了什么」。 */
    const origin = asText(String(row.origin ?? '')).trim()
    /* 2026-12-02：fact_edge 邻居是「同一件事的另一段」，带 why（共享了哪些词）一起进正文。 */
    const related = Array.isArray(row.related)
      ? row.related
          .map((item) => (item?.why ? `${item.why}→${String(item.snippet ?? '')}` : String(item?.snippet ?? '')))
          .filter(Boolean)
          .join('；')
      : ''
    const content = [summary, origin ? `原文：${origin}` : '', related ? `相关：${related}` : ''].filter(Boolean).join('｜')
    /* 2026-12-01：条目可以自带 maxChars（场景卡要带「原文」锚点，120 字放不下）。 */
    const autoMax = origin ? RECALL_TEXT_MAX_CHARS + 100 : 0
    const maxChars = Number(row.maxChars) > 0 ? Number(row.maxChars) : autoMax
    if (id && content) return { id, content, ...(maxChars > 0 ? { maxChars } : {}) }
  }
  return null
}

/** 召回注入格式：`【记忆】<id> · <正文，截 120 字>`。 */
export function renderRecall(item) {
  const limit = Number(item?.maxChars) > 0 ? Number(item.maxChars) : RECALL_TEXT_MAX_CHARS
  return `【记忆·过去${item.unverified ? '·未核验' : ''}】${item.id} · ${clip(item.content, limit)}`
}

/** 与 trigger 同一条规则：压缩重载轮清掉本会话召回冷却，避免「消息被压掉、冷却又不补」。 */
export function resetRecallCooldownOnReload(cooledBySession, sessionKey, shadowPlan) {
  if (shadowPlan?.injectStable === true) cooledBySession.delete(sessionKey)
}

/**
 * 动态段这一步发不发（伊纳 2026-11-04 拍板）。
 *
 * 一个 turn 里时间、工作区、未结数、分区计数、lesson 头都不变，第二步再发一遍纯重复：
 * 每 step 发 83 tok，一次 10 步的工具对话就堆 830 tok；每 turn 首 step 只堆 83 tok。
 *
 * - `stableDue`（压缩重载 / 哈希变化）：不管第几步，stable + state 一起补发；
 * - `step === 1`：发；
 * - 其余 step：不发（`skip-step`）；
 * - 没有 step 信息时用 per-session 的 `lastStateTurn` 兜底，同一 turn 不重复发。
 *
 * @returns {{ emit: boolean, why: 'turn-first'|'reload'|'skip-step' }}
 */
/**
 * 状态段发送计划（2026-12-15）：
 * - `emit` 仍是「每 turn 首 step / 压缩重载」的门，trigger/recall 继续用它；
 * - `send` 才是「这条 soul-state 消息本身要不要发」——正文（去掉时间行）没变就不发，
 *   免得每轮现状重复沉进历史、加速压缩。
 * - 不传 stateHash 时保持旧行为：send === emit。
 *
 * @returns {{ emit: boolean, why: string, send: boolean, sendWhy: string }}
 */
export function planStateEmit(input = {}) {
  const turn = Number(input.turn)
  const step = Number(input.step)
  const lastStateTurn = Number(input.lastStateTurn)
  const stableDue = input.stableDue === true
  const hasTurn = Number.isFinite(turn)
  const hasStep = Number.isFinite(step) && step > 0
  let emit = true
  let why = 'turn-first'
  if (stableDue) {
    emit = true
    why = 'reload'
  } else if (hasStep) {
    emit = step === 1
    why = emit ? 'turn-first' : 'skip-step'
  } else if (hasTurn && lastStateTurn === turn) {
    emit = false
    why = 'skip-step'
  }
  if (!emit) return { emit, why, send: false, sendWhy: why }
  const stateHash = asText(input.stateHash)
  if (stateHash === '') return { emit, why, send: true, sendWhy: why }
  if (stableDue) return { emit, why, send: true, sendWhy: 'reload' }
  const lastStateHash = asText(input.lastStateHash)
  if (lastStateHash === '') return { emit, why, send: true, sendWhy: 'first' }
  if (stateHash !== lastStateHash) return { emit, why, send: true, sendWhy: 'changed' }
  return { emit, why, send: false, sendWhy: 'unchanged' }
}
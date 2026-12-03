// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * triggers —— 触发词清单加载与选择（零宿主依赖）。
 */

import { existsSync, readFileSync } from '../io.mjs'
import { asText, asInt, estimateTokens } from './text.mjs'
import { textOfMessage, lastUserTexts } from './budget.mjs'

export function loadTriggers(triggerPath) {
  const file = asText(triggerPath)
  if (!file) return { ok: false, triggers: [], error: '未配置 triggerPath' }
  if (!existsSync(file)) return { ok: false, triggers: [], error: '文件不存在' }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const list = Array.isArray(parsed?.triggers) ? parsed.triggers : []
    const triggers = []
    for (const item of list) {
      if (item?.enabled === false) continue
      const id = asText(item?.id)
      const text = asText(item?.text)
      const keywords = Array.isArray(item?.keywords)
        ? item.keywords.map((word) => asText(word)).filter(Boolean)
        : []
      if (!id || !text || keywords.length === 0) continue
      triggers.push({ id, keywords, text })
    }
    return { ok: true, triggers, error: '' }
  } catch (error) {
    return { ok: false, triggers: [], error: String(error?.message ?? error) }
  }
}

/**
 * 从清单里挑本轮该注入的条目（纯函数）。
 * - 大小写不敏感**子串**匹配（中文没有词边界，子串是唯一便宜的口径）；
 * - 按命中关键词数降序，取前 `maxEntries` 条；
 * - 累加正文估算 token 超 `budgetTokens` 就停（不做单条截断）。
 *
 * @returns {Array<{id: string, text: string, hits: number}>}
 */
export function selectTriggers(userText, triggers, options = {}) {
  const text = asText(userText)
  if (!text) return []
  const maxEntries = asInt(options.maxEntries, 2, 1, 5)
  const budgetTokens = asInt(options.budgetTokens, 200, 50, 600)
  const lower = text.toLowerCase()
  const scored = []
  for (const trigger of Array.isArray(triggers) ? triggers : []) {
    const id = asText(trigger?.id)
    const body = asText(trigger?.text)
    if (!id || !body) continue
    const keywords = Array.isArray(trigger?.keywords) ? trigger.keywords : []
    let hits = 0
    for (const word of keywords) {
      const value = asText(word).toLowerCase()
      if (value !== '' && lower.includes(value)) hits += 1
    }
    if (hits > 0) scored.push({ id, text: body, hits })
  }
  scored.sort((a, b) => b.hits - a.hits)
  const picked = []
  let spent = 0
  for (const item of scored) {
    if (picked.length >= maxEntries) break
    const cost = estimateTokens(item.text)
    if (spent + cost > budgetTokens) break
    picked.push(item)
    spent += cost
  }
  return picked
}

/**
 * 2026-11-10 v1.1 修复：pre-step 时 `payload.events` 里可能还没有本轮 user 消息，
 * 旧实现 lastUserTexts(events,1) 会拿到更早的压缩摘要（里面常含「魂织」等词），导致串触发。
 * 优先取 `payload.messages` 尾部当前消息；跳过注入的 soul-* 消息；events 只作兜底。
 */
export function pickTriggerText(messages, events) {
  const tail = Array.isArray(messages) ? messages.slice(-4) : []
  for (let index = tail.length - 1; index >= 0; index -= 1) {
    const message = tail[index]
    const kind = message?.source?.kind
    if (kind && String(kind).startsWith('soul')) continue
    /* 2026-12-03：注入块（soul-recall / soul-state / time-context / meow 快照）都带 form=snapshot，
       一律不是人写的——上一轮它被当成用户原话，污染了召回查询。 */
    if (message?.source?.form === 'snapshot') continue
    if (message?.role && message.role !== 'user') continue
    const text = textOfMessage(message).trim()
    if (text) return text
  }
  return lastUserTexts(events, 1)[0] ?? ''
}

/**
 * 2026-12-01：召回查询取最近 n 条用户原文（旧→新）。
 *
 * 只取最后一条会让「嘻嘻，那这条卡片出来了嘛？」这种短追问彻底失去话题，
 * 于是矩阵拿「卡片」去捞出一条毫不相干的新闻出卡规则。带上前一条，话题锚还在。
 */
/**
 * 2026-12-01 真 bug：harness 每轮会塞一条 role=user 的运行上下文
 * （`Realtime clock at turn 6693…` / `Current runtime context.`），
 * 它被当成「用户原话」抢走了查询预算——80 字里 60 字是时钟，
 * 真正说的话只剩 20 字，「漫画」被截掉，场景卡一张都匹配不上。
 * 认得出就整条跳过；认不出照旧。
 */
const HARNESS_CONTEXT_RE = /^(Realtime clock at turn|Current runtime context\.|This is an automatically generated checkpoint|\[compact|\[已压缩)/

export function isHarnessContext(text) {
  return HARNESS_CONTEXT_RE.test(String(text ?? '').trim())
}

export function pickUserTexts(messages, events, n = 2) {
  const out = []
  const tail = Array.isArray(messages) ? messages.slice(-8) : []
  for (let index = tail.length - 1; index >= 0 && out.length < n; index -= 1) {
    const message = tail[index]
    const kind = message?.source?.kind
    if (kind && String(kind).startsWith('soul')) continue
    /* 2026-12-03：注入块（soul-recall / soul-state / time-context / meow 快照）都带 form=snapshot，
       一律不是人写的——上一轮它被当成用户原话，污染了召回查询。 */
    if (message?.source?.form === 'snapshot') continue
    if (message?.role && message.role !== 'user') continue
    const text = textOfMessage(message).trim()
    if (text && !isHarnessContext(text)) out.push(text)
  }
  if (out.length < n) {
    for (const text of lastUserTexts(events, n)) {
      // events 兜底也要过同一个闸：运行上下文不是用户原话。
      if (text && !isHarnessContext(text) && !out.includes(text)) out.push(text)
    }
  }
  return out.slice(0, n).reverse()
}

/** 2026-11-10 v1.1：压缩重载轮清掉本会话触发冷却，避免「消息被压掉、冷却又不补」。 */
export function resetTriggerCooldownOnReload(cooledBySession, sessionKey, shadowPlan) {
  if (shadowPlan?.injectStable === true) cooledBySession.delete(sessionKey)
}

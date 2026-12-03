// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * core/text.mjs —— 纯文本小工具（零宿主依赖）。
 *
 * 2026-11-19 解耦第 1 块：从 index.js 原样搬出，逻辑未改。
 */

import { appendFileSync, env, existsSync, fileURLToPath, homedir, mkdirSync, renameSync, statSync } from '../io.mjs'
import { createHash } from '../sha256.mjs'

import { dirname, join, resolve } from '../io.mjs'

/** CJK 判定（全角标点也算一个 token）。 */
export const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/

export function asText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function asInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

/** 与 `dsh-context-index` / `dsh-sealed-segments` 同一口径，便于横向对比。 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let units = 0
  for (const ch of text) units += CJK.test(ch) ? 1 : 0.34
  return Math.ceil(units)
}

export function clip(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (max <= 0) return ''
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

export function dsHome() {
  return asText(env('DSH_HOME')) || join(homedir(), '.dsh')
}

export function sha256(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

/** 运行日志超过上限就滚动：soul.log → .1 → .2 → .3，最老的丢弃。 */
export const LOG_MAX_BYTES = 8 * 1024 * 1024
export const LOG_KEEP = 3

function rotateLog(logPath, maxBytes = LOG_MAX_BYTES, keep = LOG_KEEP) {
  try {
    if (!existsSync(logPath)) return
    if (statSync(logPath).size < maxBytes) return
    for (let index = keep - 1; index >= 1; index -= 1) {
      const from = `${logPath}.${index}`
      if (existsSync(from)) renameSync(from, `${logPath}.${index + 1}`)
    }
    renameSync(logPath, `${logPath}.1`)
  } catch {
    /* 滚动失败不影响写日志：宁可大一点，也不能丢这一行 */
  }
}

export function appendLog(logPath, line, options = {}) {
  try {
    mkdirSync(dirname(logPath), { recursive: true })
    rotateLog(logPath, options.maxBytes, options.keep)
    appendFileSync(logPath, `${line}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export function logLine(at, action, detail) {
  return `${new Date(at).toISOString()} ${action} ${detail}`
}

export function tableColumns(db, table) {
  try {
    return db.prepare(`pragma table_info(${table})`).all().map((row) => row.name)
  } catch {
    return []
  }
}
/**
 * 去掉注入用的指令块。原文（frag）存的是整条消息，harness 会把工作区指令、
 * 记忆快照以 <system-reminder> 形式附在用户消息里——它们不是记忆内容，
 * 落进召回片段就是噪声（2026-12-03 实测：219199 号片段开头全是指令）。
 */
export function stripDirectives(text) {
  return String(text ?? '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<system-reminder[^>]*\/>/gi, ' ')
    .replace(/<system-reminder>[\s\S]*$/i, ' ')
    .replace(/<\/?system-reminder[^>]*>/gi, ' ')
}

/**
 * 截一段「看得见内容」的片段：先清指令块，再以命中词为中心取窗。
 * 命中词一个都不剩（原文里只有指令块）时返回空串，让调用方丢掉这条——
 * 宁可不注入，也不拿指令块冒充记忆。
 */
export function focusSnippet(text, words = [], size = 200) {
  const value = stripDirectives(text).replace(/\s+/g, ' ').trim()
  if (!value) return ''
  const lower = value.toLowerCase()
  const hits = (Array.isArray(words) ? words : [words])
    .map((word) => String(word ?? '').toLowerCase())
    .filter((word) => word.length >= 1)
    .map((word) => lower.indexOf(word))
    .filter((index) => index >= 0)
  if (!hits.length) return clip(value, size)
  const first = Math.min(...hits)
  const start = Math.max(0, first - 20)
  const end = Math.min(value.length, start + size)
  return `${start > 0 ? '…' : ''}${value.slice(start, end)}${end < value.length ? '…' : ''}`
}

/** 本文件所在目录（core/）。 */
export const CORE_DIR = dirname(fileURLToPath(import.meta.url))
/** 包根目录（core/ 的上一级）。 */
export const PLUGIN_DIR = resolve(CORE_DIR, '..')



// Soulweave · © 2026 ly-ina · 专有许可（见 LICENSE）
/**
 * scripts/dream-provider.mjs —— Dreaming 审判层：provider 抽象 + 机制校验。
 *
 * 设计原则（2026-11-30 定）：
 *   模型只负责「提案」——判忠实、挑漏掉的事实、给改写；
 *   机制负责「账本」——引文必须逐字出现在原文里，否则这条提案不算数。
 *   没有模型时也要能跑：rules provider 只产疑点清单，不下结论。
 *
 * provider：
 *   ollama  —— 本地 /api/chat（默认 qwen3:8b，think:false）
 *   openai  —— 任意 OpenAI 兼容 /chat/completions（DeepSeek / 通义 / vLLM / LM Studio …）
 *   rules   —— 纯规则，零模型零网络，只产 suspects，verdict 恒为 uncertain
 *
 * 用法（库）：
 *   import { createJudge, verifyClaims } from './dream-provider.mjs'
 *   const judge = createJudge({ provider: 'ollama', model: 'qwen3:8b' })
 *   const out = await judge.judge({ summaryText, sourceText })
 *   const checked = verifyClaims(out, sourceText)   // 引用不通的 claim 会被标掉
 */
import '../io-node.mjs'

const SYSTEM = `你是记忆审计员。给你一段对话原文和一条摘要。你的任务不是凭印象判断，而是逐条给证据。
只输出一个 JSON 对象，不要解释，不要 markdown。字段：
- verdict: "faithful" | "unfaithful" | "uncertain"
- claims: 数组，最多 4 条。摘要里的关键表述逐条列：
  {"text":"摘要里的表述","quote":"原文中支持它的原句，必须逐字摘录，不改写、不加省略号；找不到就空字符串"}
- missing_critical: 字符串数组。原文里用户明确交代、且以后对话可能需要用到的事实，摘要完全没覆盖；没有就 []。寒暄、过程描述、助手的话不算。
- rewrite: 字符串。只有 verdict 为 "unfaithful" 时，给一条不超过 80 字的更忠实摘要；否则空字符串 ""。
硬规则：quote 必须是原文里连续出现的一段字；编造引用比漏判更严重。`

const clip = (s, n) => (String(s ?? '').length > n ? String(s).slice(0, n) + '…' : String(s ?? ''))

function parseJsonLoose(text) {
  let s = String(text ?? '')
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) s = s.slice(a, b + 1)
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

/** 把模型的自由输出收成统一结构；解析失败给 uncertain，绝不默认 faithful。 */
function normalize(j) {
  const verdict = ['faithful', 'unfaithful', 'uncertain'].includes(j?.verdict) ? j.verdict : 'uncertain'
  const claims = Array.isArray(j?.claims)
    ? j.claims
        .slice(0, 6)
        .map((c) => ({
          text: String(c?.text ?? '').trim(),
          quote: String(c?.quote ?? '').trim(),
        }))
        .filter((c) => c.text)
    : []
  const missing = Array.isArray(j?.missing_critical)
    ? j.missing_critical.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 6)
    : []
  return { verdict, claims, missing_critical: missing, rewrite: String(j?.rewrite ?? '').trim() }
}

// ---------------------------------------------------------------- providers

function makeOllama({ model = 'qwen3:8b', endpoint = 'http://127.0.0.1:11434', timeoutMs = 120_000 } = {}) {
  return {
    name: `ollama:${model}`,
    async judge({ summaryText, sourceText }) {
      const t0 = Date.now()
      const res = await fetch(`${endpoint.replace(/\/$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          think: false,
          format: 'json',
          options: { temperature: 0.1, num_predict: 800 },
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: `【原文】\n${sourceText}\n\n【摘要】\n${summaryText}` },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) throw new Error(`ollama ${res.status}: ${clip(await res.text(), 200)}`)
      const j = await res.json()
      const parsed = parseJsonLoose(j?.message?.content)
      return { ...normalize(parsed), raw: parsed, ms: Date.now() - t0, provider: `ollama:${model}` }
    },
  }
}

function makeOpenAI({
  model = 'deepseek-chat',
  endpoint = 'https://api.deepseek.com/v1',
  apiKey = process.env.DREAM_API_KEY || process.env.OPENAI_API_KEY || '',
  timeoutMs = 120_000,
  extraHeaders = {},
} = {}) {
  if (!apiKey) throw new Error('openai provider 需要 apiKey（或 DREAM_API_KEY / OPENAI_API_KEY）')
  return {
    name: `openai:${model}`,
    async judge({ summaryText, sourceText }) {
      const t0 = Date.now()
      const res = await fetch(`${endpoint.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, ...extraHeaders },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 900,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM },
            { role: 'user', content: `【原文】\n${sourceText}\n\n【摘要】\n${summaryText}` },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) throw new Error(`openai ${res.status}: ${clip(await res.text(), 200)}`)
      const j = await res.json()
      const parsed = parseJsonLoose(j?.choices?.[0]?.message?.content)
      return { ...normalize(parsed), raw: parsed, ms: Date.now() - t0, provider: `openai:${model}` }
    },
  }
}

// ---------------------------------------------------------------- rules

/** 摘要里出现、原文里找不到的数字 / 引号内容 / 专名，先记成疑点。 */
function ruleSuspects(summaryText, sourceText) {
  const out = []
  const nums = (s) => String(s).match(/\d+(?:\.\d+)?/g) || []
  const srcNums = new Set(nums(sourceText))
  const badNums = [...new Set(nums(summaryText).filter((n) => !srcNums.has(n)))]
  if (badNums.length) out.push(`摘要里的数字在原文找不到：${badNums.join(', ')}`)

  // 摘要里被引号括起来的片段，原文应当逐字存在
  for (const m of String(summaryText).matchAll(/[“"「『]([^”"」』]{2,40})[”"」』]/g)) {
    if (!String(sourceText).includes(m[1])) out.push(`引号内容原文找不到：${m[1]}`)
  }

  // 摘要混入助手自述 / 过程语气
  if (/(反思完毕|已写入|写了.{0,6}条|让我|我来|好的[，,]|接下来我)/.test(summaryText)) {
    out.push('摘要疑似混入助手自述或过程语气')
  }

  // 原文长、摘要短到不合比例
  const ratio = String(summaryText).length / Math.max(1, String(sourceText).length)
  if (String(sourceText).length >= 400 && ratio < 0.03) out.push(`摘要过短：${summaryText.length}/${sourceText.length} 字`)

  return out
}

function makeRules() {
  return {
    name: 'rules',
    async judge({ summaryText, sourceText }) {
      const t0 = Date.now()
      const suspects = ruleSuspects(summaryText, sourceText)
      return {
        verdict: 'uncertain', // 规则层不下结论，只把疑点交给人/模型
        claims: [],
        missing_critical: [],
        rewrite: '',
        suspects,
        raw: null,
        ms: Date.now() - t0,
        provider: 'rules',
      }
    },
  }
}

// ---------------------------------------------------------------- public

export function createJudge(opts = {}) {
  const provider = String(opts.provider || 'ollama').toLowerCase()
  if (provider === 'rules') return makeRules()
  if (provider === 'openai') return makeOpenAI(opts)
  if (provider === 'ollama') return makeOllama(opts)
  throw new Error(`未知 provider: ${opts.provider}（支持 ollama / openai / rules）`)
}

/**
 * 机制校验：引文必须逐字出现在原文里。
 * 返回 { claims:[{...,quoteOk}], unsupported, needsReview }
 *   unsupported   = 找不到引文的 claim 数（>0 时禁止 faithful，只能 needsReview）
 *   needsReview   = 是否必须移交人工/复判
 */
export function verifyClaims(result, sourceText) {
  const src = String(sourceText ?? '')
  const claims = (result?.claims || []).map((c) => ({
    ...c,
    quoteOk: !!c.quote && src.includes(c.quote),
  }))
  const unsupported = claims.filter((c) => !c.quoteOk).length
  const needsReview = result?.verdict === 'faithful' && unsupported > 0
  return {
    ...result,
    claims,
    unsupported,
    needsReview,
    verdict: needsReview ? 'needsReview' : result?.verdict || 'uncertain',
  }
}

// ---------------------------------------------------------------- self-test
if (process.argv.includes('--selftest')) {
  const src = '用户说：这个项目要用 vite，端口定 5173。助手回了一句好。'
  const cases = [
    { summaryText: '项目用 vite，端口 5173。', sourceText: src },
    { summaryText: '项目用 vite，端口 8080。', sourceText: src },
    { summaryText: '反思完毕，写了三条新内容', sourceText: '用户说明天再聊。' },
  ]
  const judge = createJudge({ provider: 'rules' })
  for (const c of cases) {
    const r = await judge.judge(c)
    console.log(JSON.stringify({ summary: c.summaryText, verdict: r.verdict, suspects: r.suspects }, null, 0))
  }
  const fake = { verdict: 'faithful', claims: [{ text: 'a', quote: '端口定 5173' }, { text: 'b', quote: '不存在的句子' }] }
  console.log(JSON.stringify(verifyClaims(fake, src)))
}

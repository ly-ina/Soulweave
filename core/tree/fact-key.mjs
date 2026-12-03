/**
 * 事实键：把「同一件事的 N 次表达」归到同一个 key 上。
 *
 * 只做两件不需要模型的事：
 *  1) 常驻注入/模板（每轮重复的系统上下文）——按内容标识归并
 *  2) 完全同文（忽略空白与标点差异）——按归一化文本归并
 *
 * 措辞不同的同一事实不在这里判断：那需要候选 + 原文引证，
 * 由上层（fact-nodes 构建）处理。这里绝不猜语义。
 */

const INJECT_RULES = [
  [/^记忆库在 \.dsh-meow/i, 'inject:rule-memdb'],
  [/^魂织是人格层插件，路径/i, 'inject:rule-soulweave'],
  [/^vault 打不开是设计不是损坏/i, 'inject:rule-vault'],
  [/^画图只有一套/i, 'inject:rule-draw'],
  [/^判断视频内容读字幕原文/i, 'inject:rule-bili'],
  [/^只做一件事：调用/, 'inject:one-shot-task'],
  [/^请调用 memory_dream/, 'inject:memory-dream'],
  [/^\[记忆巡检\]/, 'inject:mem-patrol'],
  [/^\[花园通道\]/, 'inject:garden-channel'],
  [/^\[看屏幕\]/, 'inject:screen-event'],
  [/^Background subagent .* finished/, 'inject:subagent-done'],
  [/^Agent session-.* sent a message/, 'inject:agent-msg'],
  [/earlier messages as well when a finding changes/, 'inject:sys-prompt-en'],
  [/｜｜DSML｜｜/, 'inject:dsml'],
  [/<thinking>/, 'inject:thinking-xml'],
  [/^（伊纳发来 \d+ 张图片，已存为 /, 'inject:img-placeholder'],
  [/^<skill|^<system|^<context/, 'inject:xml-block'],
  [/^\[curator\] 上下文 \d+%/, 'inject:curator-metric'],
  [/^L1 整页缩略：\d+px/, 'inject:l1-thumb'],
  [/^\[model changed:/, 'inject:model-changed'],
  [/^background job [a-z]+-/i, 'inject:background-job'],
  [/^\[curator\]/, 'inject:curator-any'],
]

/** 命令式/占位式回复：有事件价值，但没有可复述内容，不进事实层。 */
const TRIVIAL_EXACT = new Set([
  '...', '[skip]', 'DONE', 'Done', 'done', 'Commit.', 'Run.', '没事', '无事',
  '好。', '好', '嗯。', '嗯', '嗯嗯。', '嗯嗯', '嗯呢。', '嗯呢', '嗯呐。', '嗯呐',
  '晚安。', '晚安', '早。', '早', '继续', '继续。', '可以', '可以。', '行。', '行',
])
const TRIVIAL_RE = [
  /^[。.、…·\s]+$/,
  /^[（(][^）)]{0,12}[）)]$/,
]

export function normalizeFactText(text) {
  return String(text || '')
    .replace(/\s+/g, '')
    .replace(/[，。！？；：、,.;:!?'"”‘’（）()【】\[\]…—\-]/g, '')
    .toLowerCase()
}

/** FNV-1a 32 位，够做去重键；不做安全用途。 */
export function hashText(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = (h * 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export function injectKindOf(text) {
  const t = String(text || '').trim()
  if (!t) return null
  for (const [re, kind] of INJECT_RULES) if (re.test(t)) return kind
  return null
}

export function isTrivialReply(text) {
  const t = String(text || '').trim()
  if (!t) return true
  if (TRIVIAL_EXACT.has(t)) return true
  if (t.length <= 8 && TRIVIAL_RE.some((re) => re.test(t))) return true
  return false
}

/** 摘要里的「锚点 → 结论」拼接格式：箭头后才是本轮真正的内容。 */
const ARROW_RE = /\s*(?:→|->|=>)\s*/

/** 模板化收尾空话：没有任何可复述内容。 */
const TEMPLATE_TAILS = new Set([
  '本组整理完成', '本组整理完成。', '记完了', '记完了。', '记忆整理完了', '记忆整理完了。',
  '记忆整理完成', '记忆整理完成。', '规则读完了', '规则读完了。', '整理完了', '整理完了。',
  '可以压', '可以压。', '压吧', '压吧。',
])

/**
 * 把摘要拆成「锚点 / 结论」：箭头前是上一轮锚点（常驻注入的高发区），
 * 箭头后才是本轮结论。没有箭头就整条当结论。
 */
export function splitAnchor(text) {
  const t = String(text || '').trim()
  const m = t.split(ARROW_RE)
  if (m.length < 2) return { anchor: '', body: t }
  return { anchor: m[0].trim(), body: m.slice(1).join(' → ').trim() }
}

/**
 * @returns {{key:string, kind:'inject'|'text', value:string, anchor?:string}|null}
 *   null = 不进事实层（纯应答/空/模板空话）
 */
export function detectFactKey(text) {
  const t = String(text || '').trim()
  if (!t || isTrivialReply(t)) return null
  const { anchor, body } = splitAnchor(t)
  const injAnchor = anchor ? injectKindOf(anchor) : null
  // 箭头后是模板空话：整条只剩锚点，本质是注入的一次复述
  if (injAnchor && (!body || TEMPLATE_TAILS.has(body))) {
    return { key: injAnchor, kind: 'inject', value: anchor, anchor }
  }
  // 有真实结论：只对结论建键，锚点不参与
  const content = body || t
  if (isTrivialReply(content) || TEMPLATE_TAILS.has(content)) return null
  const inj = injectKindOf(content)
  if (inj) return { key: inj, kind: 'inject', value: content }
  const norm = normalizeFactText(content)
  if (norm.length < 6) return null
  return { key: 'text:' + hashText(norm), kind: 'text', value: content, anchor: anchor || undefined }
}

import fs from 'node:fs'
let s = fs.readFileSync('core/tree/fact-key.mjs','utf8')
s = s.replace(
`/**
 * @returns {{key:string, kind:'inject'|'text', value:string}|null}
 *   null = 不进事实层（纯应答/空）
 */
export function detectFactKey(text) {
  const t = String(text || '').trim()
  if (!t || isTrivialReply(t)) return null
  const inj = injectKindOf(t)
  if (inj) return { key: inj, kind: 'inject', value: t }
  const norm = normalizeFactText(t)
  if (norm.length < 6) return null
  return { key: 'text:' + hashText(norm), kind: 'text', value: t }
}`,
`/** 摘要里的「锚点 → 结论」拼接格式：箭头后才是本轮真正的内容。 */
const ARROW_RE = /\\s*(?:→|->|=>)\\s*/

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
}`)
fs.writeFileSync('core/tree/fact-key.mjs', s, 'utf8')
console.log('patched')

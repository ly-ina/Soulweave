// 聊天模式的模型侧护栏。
// DSML 是模型自己的工具调用写法；工具被隐藏时它仍可能照旧吐出来。
// 这些标记一旦按普通文字落进上下文，下一轮会被模型当成范例继续模仿，
// 所以发请求前要把历史里的原始标记清掉，并在聊天模式明确告诉模型别调工具。

export const CHAT_MODE_NOTE =
  '【聊天模式】当前只开放只读工具 soul_recall（查记忆 / 封存段 / 笔记）。想起旧事、需要确认记忆时主动调用它；不要调用其他工具，也不要输出其他工具调用格式或标记。其余时候用自然语言聊天即可。'

const DSML_TAG = /<[^>\n]{0,30}DSML[^>\n]{0,30}>/i
const TOOL_HINT = /\b(?:calls?|invoke|parameter)\b/i

export function hasRawToolMarkup(text) {
  return typeof text === 'string' && DSML_TAG.test(text) && TOOL_HINT.test(text)
}

// 只清 assistant 的原始工具标记；用户消息里提到 DSML 是在说这件事本身，不能误删。
export function stripRawToolMarkup(message) {
  if (!message || message.role !== 'assistant') return message
  const content = message.content
  if (typeof content === 'string') {
    return hasRawToolMarkup(content) ? null : message
  }
  if (!Array.isArray(content)) return message
  let changed = false
  const kept = []
  for (const block of content) {
    if (block?.type === 'text' && hasRawToolMarkup(block.text)) {
      changed = true
      continue
    }
    kept.push(block)
  }
  if (!changed) return message
  return kept.length > 0 ? { ...message, content: kept } : null
}

export function isChatModeNote(message) {
  if (!message || message.role !== 'user') return false
  if (message.source?.kind === 'soulweave-chat') return true
  const blocks = Array.isArray(message.content) ? message.content : []
  return blocks.some(
    (block) => block?.type === 'text' && typeof block.text === 'string' && block.text.startsWith('【聊天模式】'),
  )
}

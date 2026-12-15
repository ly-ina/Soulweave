// Read the same bounded journal window as the desktop UI. Do not resume the
// agent, walk JSONL files, or retain an open follow subscription per request.
async function first(open, type) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    for await (const frame of open(controller.signal)) {
      if (frame.type !== type) break
      return frame
    }
    throw new Error(`missing ${type}`)
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

function visible(records) {
  const messages = []
  for (const { event } of records) {
    if (!event || event.surfaceOp !== 'append') continue
    const d = event.data
    const human = event.type === 'user/message' && d?.source?.kind === 'user'
    const reply = event.type === 'assistant/message' && d?.message?.role === 'assistant'
    if (!human && !reply) continue
    const content = human ? d.content : d.message.content
    if (!Array.isArray(content)) continue
    if (reply && (content.some(b => /^tool/i.test(b?.type)) || /tool/i.test(d.message.stopReason))) continue
    const text = content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('')
    if (text.trim()) messages.push({ role: human ? 'user' : 'assistant', text })
  }
  return messages
}

export function createHistory(ctx) {
  const sessions = ctx.sessionController
  // Coalesce concurrent list requests; never trust an id based solely on a
  // previous UI list. Fail closed if the archive feed cannot be read.
  let pending
  async function roots() {
    const [{items}, {value}] = await Promise.all([
      sessions.list({}, AbortSignal.timeout(15000)),
      first(s => ctx.workspaceController.follow(s), 'baseline'),
    ])
    if (!Array.isArray(value.archivedSessionIds)) throw new Error('archive state unavailable')
    const archived = new Set(value.archivedSessionIds)
    return items.filter(x => x.sessionId && !x.parentSessionId && x.origin !== 'subagent' && !archived.has(x.sessionId))
      .sort((a,b) => b.updatedAt - a.updatedAt)
  }
  const index = () => pending ??= roots().finally(() => { pending = undefined })
  let last
  return {
    async list() {
      return (await index()).map(x => {
        const title = x.projections?.values?.title
        const name = typeof title === 'string' ? title : title?.title
        return { id: x.sessionId, title: name || `会话 ${x.sessionId.slice(-8)}` }
      })
    },
    async history(id) {
      const row = (await index()).find(x => x.sessionId === id)
      if (!row) throw new Error('会话不存在或已归档')
      const key = JSON.stringify([id,row.running,row.updatedAt,row.projections?.asOfSeq])
      if (last?.key !== key || Date.now() >= last.until) {
        const request = {address:{kind:'session',sessionId:id},maxMessages:128}
        const result = first(s => sessions.follow(request,s), 'snapshot').then(frame => ({
          messages: visible(frame.records), busy: Boolean(row.running),
        }))
        last = {key, result, until:Date.now() + (row.running ? 1000 : 15000)}
        result.catch(() => { if (last?.result === result) last = undefined })
        return result
      }
      return last.result
    },
  }
}

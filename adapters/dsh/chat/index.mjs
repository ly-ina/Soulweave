import { createMoonMode } from './mode.mjs'
import { createHistory } from './history.mjs'
import { CHAT_MODE_NOTE, isChatModeNote, stripRawToolMarkup } from './guard.mjs'
import { createSoulMessage } from '../../../core/prompt.mjs'

export const inject = ['webServer', 'agents', 'tools', 'sessionController', 'workspaceController']

export function handler(history, mode, ctxResolve) {
  return async (req, res, peer) => {
    const send = (status, value, type = 'application/json') => {
      res.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': type + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'; script-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'",
      })
      res.end(type === 'application/json' ? JSON.stringify(value) : value)
    }
    if (peer?.principal?.kind !== 'owner' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)) {
      return send(403, { error: '仅限本机所有者' })
    }
    const path = req.url.split('?')[0]
    if (
      path !== '/moon-chat/api' ||
      req.method !== 'POST' ||
      req.headers['x-moon-chat'] !== '1' ||
      req.headers['content-type'] !== 'application/json' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(req.headers.host?.replace(/:\d+$/, '')) ||
      !(
        (!req.headers.origin && !req.headers['sec-fetch-site']) ||
        (req.headers['sec-fetch-site'] === 'same-origin' && req.headers.origin === 'http://' + req.headers.host)
      )
    ) {
      return send(403, { error: '仅限本机同源窗口' })
    }
    try {
      const chunks = []
      let n = 0
      for await (const b of req) {
        n += b.length
        if (n > 65536) return send(413, { error: '消息过长' })
        chunks.push(b)
      }
      const { op, id, text } = JSON.parse(Buffer.concat(chunks).toString())
      if (typeof id !== 'string' || !/^session-[a-z0-9-]{1,100}$/i.test(id)) return send(400, { error: '请选择会话' })
      if (op === 'state') return send(200, { ...mode.status(id), soulweaveChat: true })
      if (op === 'switch' && typeof text === 'boolean') {
        if (!(await history.list()).some((row) => row.id === id)) return send(403, { error: '会话不可用' })
        if (text && !mode.status(id).live) await ctxResolve(id)
        return send(200, { ...(await mode.setChat(id, text)), soulweaveChat: true })
      }
      if (op === 'toggle') {
        if (!(await history.list()).some((row) => row.id === id)) return send(403, { error: '会话不可用' })
        const current = !!mode.status(id).chat
        if (!current && !mode.status(id).live) await ctxResolve(id)
        return send(200, { ...(await mode.setChat(id, !current)), soulweaveChat: true })
      }
      return send(400, { error: '仅支持模式查询和切换' })
    } catch (e) {
      const known = ['NOT_LIVE', 'BUSY', 'NO_MODEL', 'UNSUPPORTED_TOOLS', 'INVALID_TEXT', 'DISPOSED'].includes(e?.code)
      const where = e?.stack?.match(/(mode|history|index)\.mjs:(\d+)/)?.[0] || 'API'
      return send(409, { error: known ? `${e.message}（${e.code}）` : `发送未确认（${where}），请核对桌面记录` })
    }
  }
}

export function createChatPreStep(mode, options = {}) {
  const sent = options.sent instanceof Set ? options.sent : new Set()
  const handler = async (payload, next) => {
    const decision = await next()
    if (!decision || decision.kind === 'reject') return decision
    const messages = Array.isArray(decision.messages) ? decision.messages : []
    const id = payload?.agent?.session?.id ?? payload?.agent?.id
    let changed = false
    const cleaned = []
    for (const message of messages) {
      const nextMessage = stripRawToolMarkup(message)
      if (nextMessage !== message) changed = true
      if (nextMessage) cleaned.push(nextMessage)
    }
    if (id && mode.isChat(id)) {
      const hasNote = cleaned.some(isChatModeNote)
      if (!hasNote && !sent.has(id)) {
        cleaned.push(createSoulMessage(CHAT_MODE_NOTE, 'soulweave-chat'))
        changed = true
      }
      sent.add(id)
    }
    return changed ? { ...decision, messages: cleaned } : decision
  }
  // 压缩成功（无 error）后清掉这个会话的记账，下一轮重新注入一次。
  handler.reset = (sessionId) => {
    if (typeof sessionId === 'string' && sessionId) sent.delete(sessionId)
  }
  return handler
}

export function apply(ctx) {
  const history = createHistory(ctx)
  const mode = createMoonMode(ctx)
  ctx.provide('soulweaveChat', {
    autoChat: (id) => mode.autoChat(id),
    isChat: (id) => mode.isChat(id),
    status: (id) => mode.status(id),
  })
  ctx.effect(() => {
    const off = ctx.webServer.register({
      kind: 'exact',
      auth: 'required',
      path: '/moon-chat/api',
      handler: handler(history, mode, (id) => ctx.sessionController.resolveAgent(id)),
    })
    const chatPreStep = typeof ctx.on === 'function' ? createChatPreStep(mode) : undefined
    const offPreStep = chatPreStep
      ? ctx.on('agent/pre-step', chatPreStep, { prepend: true })
      : undefined
    let offCompaction
    if (typeof ctx.on === 'function') {
      try {
        offCompaction = ctx.on('session/event', (session, event) => {
          if (event?.type !== 'compaction/end') return
          const error = event?.data?.error
          if (error !== undefined && error !== null && error !== '') return
          chatPreStep?.reset(session?.id)
        })
      } catch {
        // 监听挂不上时仍保留「同会话只注入一次」的记账。
      }
    }
    return () => {
      off()
      offPreStep?.()
      offCompaction?.()
      mode.dispose()
      history.dispose?.()
    }
  })
}

import { randomUUID } from 'node:crypto'

function error(code, message) {
  return Object.assign(new Error(message), { code })
}

function pending(agent) {
  return agent.status !== 'idle' || agent.inbox.nextTurn.length !== 0 || agent.inbox.nextStep.length !== 0
}

// 聊天模式只保留只读的记忆召回，工作类工具仍全部隐藏。
export const CHAT_ALLOWED_TOOLS = Object.freeze(['soul_recall'])

function toolName(tool) {
  return typeof tool === 'string' ? tool : tool?.name
}

function namesOf(tools) {
  return tools.map(toolName).filter(Boolean)
}

// Local owner only. Caller checks owner, session visibility and archive state.
// Intentionally no resume, command parsing, attachments or change to the saved preset.
export function createMoonMode(ctx) {
  const leases = new Map()
  const autoPending = new Set()
  let closed = false

  function release(lease) {
    if (leases.get(lease.agent.id) !== lease) return
    try {
      lease.undo()
      leases.delete(lease.agent.id)
    } catch {
      ctx.logger?.warn?.('Moon: tool restriction not released; retrying at idle')
    }
  }

  function acquire(agent, pinned = false) {
    const sessionId = agent.id
    const before = ctx.tools.getAll(agent).length
    const undo = agent.ctx.tools.restrict({ allow: [...CHAT_ALLOWED_TOOLS] })
    let removeOverlay
    const lease = {
      agent,
      before,
      after: null,
      pinned,
      undo() {
        try { removeOverlay?.() } finally { undo() }
      },
    }
    leases.set(sessionId, lease)
    try {
      // Restriction masks inherited tools, but PTC / agent-local entries can
      // survive. Keep only soul_recall on the visible surface; keep a reversible
      // host overlay for the rest, and fail closed if anything else leaks.
      let visible = ctx.tools.getAll(agent)
      if (namesOf(visible).some((name) => !CHAT_ALLOWED_TOOLS.includes(name)) && typeof agent.ctx.tools.setHosts === 'function') {
        const allowed = visible.filter((tool) => CHAT_ALLOWED_TOOLS.includes(toolName(tool)))
        try {
          removeOverlay = agent.ctx.tools.setHosts({
            include() { return () => {} },
            get(name) { return allowed.find((tool) => toolName(tool) === name) },
            getAll() { return allowed },
          })
        } catch { throw error('UNSUPPORTED_TOOLS', '当前会话无法隔离工具，未发送') }
        visible = ctx.tools.getAll(agent)
      }
      const after = lease.after = visible.length
      const names = namesOf(visible)
      if (names.length !== CHAT_ALLOWED_TOOLS.length || names.some((name) => !CHAT_ALLOWED_TOOLS.includes(name))) {
        throw error('UNSUPPORTED_TOOLS', `工具面未收敛到 ${CHAT_ALLOWED_TOOLS.join(', ')}（仍有 ${after} 个），未发送`)
      }
      return lease
    } catch (e) {
      release(lease)
      throw e
    }
  }

  // This event is synchronous: do not wait for whenIdle alone, since the driver
  // can immediately enter another (desktop) turn with no idle transition.
  const offEvent = ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const lease = leases.get(session.id)
    if (lease?.agent.session === session && !lease.pinned) release(lease)
    if (autoPending.delete(session.id)) {
      const agent = ctx.agents.get(session.id)
      if (agent && agent.session === session && !leases.has(session.id)) {
        try {
          acquire(agent, true)
        } catch (e) {
          ctx.logger?.warn?.(`Moon: auto chat not applied: ${e?.message ?? e}`)
        }
      }
    }
  })
  const offAgent = ctx.on('agent/disposed', ({ agent }) => {
    autoPending.delete(agent.id)
    const lease = leases.get(agent.id)
    if (lease?.agent === agent) {
      release(lease)
      leases.delete(agent.id) // the scope itself has now unwound
    }
  })

  function status(sessionId) {
    const agent = ctx.agents.get(sessionId)
    const lease = leases.get(sessionId)
    return {
      live: !!agent, busy: (!!lease && !lease.pinned) || (!!agent && pending(agent)), active: !!lease, chat: !!lease?.pinned,
      ...(lease && { before: lease.before, after: lease.after }),
    }
  }

  async function send(sessionId, text, pin=false) {
    if (closed) throw error('DISPOSED', '聊天入口已停用')
    if (!pin && (typeof text !== 'string' || !text.trim() || text.length > 32768)) {
      throw error('INVALID_TEXT', '请输入不超过 32768 字符的消息')
    }
    const agent = ctx.agents.get(sessionId)
    if (!agent || agent.id !== sessionId || agent.session.id !== sessionId) {
      throw error('NOT_LIVE', '请先在桌面端打开这个会话')
    }
    const busy = () => error('BUSY', '会话忙，请稍后发送')
    if (leases.has(sessionId) || pending(agent)) throw busy()
    if (!pin && !agent.model.current()) throw error('NO_MODEL', '请先在桌面端选择模型')

    // The public idle status also covers maintenance. Reserve the actual idle
    // boundary; followup's wake latches until runMaintenance exits its finally.
    let reservation
    try {
      reservation = agent.runMaintenance(async signal => {
        if (signal.aborted || pending(agent) || ctx.agents.get(sessionId) !== agent) throw busy()
        const lease = acquire(agent, pin)
        try {
          if (pin) return { lease, reply: status(sessionId) }
          const messageId = randomUUID()
          agent.followup(Object.freeze({
            id: messageId, role: 'user',
            content: Object.freeze([Object.freeze({ type: 'text', text })]),
            source: Object.freeze({ kind: 'user', rpcId: randomUUID() }),
          }))
          return { lease, reply: { ok: true, sessionId, messageId, before: lease.before, after: lease.after } }
        } catch (e) {
          release(lease)
          throw e
        }
      })
    } catch (e) {
      if (e.message?.includes('already has active work')) throw busy()
      throw e
    }
    const { lease, reply } = await reservation
    // Covers cancellation / an append failure before turn/end. A stale promise
    // cannot lift a newer restriction on the same id.
    if(!pin) agent.whenIdle().then(() => release(lease), () => release(lease))
    return reply
  }

  function dispose() {
    if (closed) return
    closed = true
    offEvent()
    offAgent()
    for (const lease of leases.values()) release(lease)
  }
  async function setChat(id,on){
    const lease=leases.get(id)
    if(on && !lease)return send(id,null,true)
    if(lease && (!lease.pinned || pending(lease.agent)))throw error('BUSY','请等当前轮结束再切换')
    if(!on && lease)release(lease)
    return status(id)
  }

  // QQ 入站把当前会话切到聊天模式。空闲时当场切；忙时只记一个标记，
  // 等当前轮 turn/end 的同步事件里再套上，避免驱动立刻进入下一轮时漏掉。
  async function autoChat(id) {
    if (closed) throw error('DISPOSED', '聊天入口已停用')
    const existing = leases.get(id)
    if (existing?.pinned) return status(id)
    const agent = ctx.agents.get(id)
    if (!agent || agent.id !== id || agent.session.id !== id) {
      throw error('NOT_LIVE', '请先在桌面端打开这个会话')
    }
    if (existing || pending(agent)) {
      autoPending.add(id)
      return { ...status(id), queued: true }
    }
    try {
      return await setChat(id, true)
    } catch (e) {
      if (e?.code === 'BUSY') {
        autoPending.add(id)
        return { ...status(id), queued: true }
      }
      throw e
    }
  }

  function isChat(id) {
    return !!leases.get(id)?.pinned
  }

  return { send, status, dispose, setChat, autoChat, isChat }
}

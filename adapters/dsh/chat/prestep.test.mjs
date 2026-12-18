import test from 'node:test'
import assert from 'node:assert/strict'
import { createChatPreStep } from './index.mjs'
import { isChatModeNote } from './guard.mjs'

const raw = '<|DSML|>invoke name="pwsh"><|DSML|>parameter name="command" string="true">x</|DSML|>parameter>'

test('chat pre-step drops raw tool markup and injects the chat-mode note', async () => {
  const handler = createChatPreStep({ isChat: () => true })
  const decision = {
    kind: 'continue',
    messages: [
      { role: 'assistant', content: [{ type: 'text', text: raw }] },
      { role: 'user', content: [{ type: 'text', text: '摸摸' }] },
    ],
  }
  const out = await handler({ agent: { session: { id: 'session-test' } } }, async () => decision)
  assert.equal(out.messages.length, 2)
  assert.equal(out.messages[0].role, 'user')
  assert.equal(isChatModeNote(out.messages[1]), true)
})

test('work mode still strips poisoned raw markup but adds no chat note', async () => {
  const handler = createChatPreStep({ isChat: () => false })
  const decision = {
    kind: 'continue',
    messages: [
      { role: 'assistant', content: [{ type: 'text', text: raw }] },
      { role: 'user', content: [{ type: 'text', text: '继续干活' }] },
    ],
  }
  const out = await handler({ agent: { session: { id: 'session-test' } } }, async () => decision)
  assert.equal(out.messages.length, 1)
  assert.equal(out.messages[0].role, 'user')
})

test('same chat session gets the note only on its first pre-step', async () => {
  const handler = createChatPreStep({ isChat: () => true })
  const payload = { agent: { session: { id: 'session-once' } } }
  const make = () => ({
    kind: 'continue',
    messages: [{ role: 'user', content: [{ type: 'text', text: '在吗' }] }],
  })

  const first = await handler(payload, async () => make())
  assert.equal(first.messages.some(isChatModeNote), true)

  const second = await handler(payload, async () => make())
  assert.equal(second.messages.some(isChatModeNote), false)
})

test('compaction reset injects the chat note once again', async () => {
  const handler = createChatPreStep({ isChat: () => true })
  const payload = { agent: { session: { id: 'session-compact' } } }
  const make = () => ({
    kind: 'continue',
    messages: [{ role: 'user', content: [{ type: 'text', text: '继续' }] }],
  })

  assert.equal((await handler(payload, async () => make())).messages.some(isChatModeNote), true)
  handler.reset('session-compact')
  assert.equal((await handler(payload, async () => make())).messages.some(isChatModeNote), true)
  assert.equal((await handler(payload, async () => make())).messages.some(isChatModeNote), false)
})

test('a new session has its own first-shot note', async () => {
  const handler = createChatPreStep({ isChat: () => true })
  const make = () => ({
    kind: 'continue',
    messages: [{ role: 'user', content: [{ type: 'text', text: '新会话' }] }],
  })

  const a = await handler({ agent: { session: { id: 'session-a' } } }, async () => make())
  const b = await handler({ agent: { session: { id: 'session-b' } } }, async () => make())
  assert.equal(a.messages.some(isChatModeNote), true)
  assert.equal(b.messages.some(isChatModeNote), true)
})

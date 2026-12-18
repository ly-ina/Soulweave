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

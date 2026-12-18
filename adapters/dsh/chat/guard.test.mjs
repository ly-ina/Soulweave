import test from 'node:test'
import assert from 'node:assert/strict'
import { CHAT_MODE_NOTE, isChatModeNote, stripRawToolMarkup } from './guard.mjs'

const raw = '<|DSML|>invoke name="pwsh"><|DSML|>parameter name="command" string="true">Get-Content x</|DSML|>parameter></|DSML|>invoke>'

test('strips raw DSML markup from assistant messages only', () => {
  const assistant = { role: 'assistant', content: [{ type: 'text', text: raw }] }
  assert.equal(stripRawToolMarkup(assistant), null)

  const normal = { role: 'assistant', content: [{ type: 'text', text: '正常回复' }] }
  assert.equal(stripRawToolMarkup(normal), normal)

  const user = { role: 'user', content: [{ type: 'text', text: '刚才那段 <|DSML|> 是 bug' }] }
  assert.equal(stripRawToolMarkup(user), user)
})

test('keeps legitimate text next to a raw markup block', () => {
  const message = {
    role: 'assistant',
    content: [
      { type: 'text', text: raw },
      { type: 'text', text: '这句还在' },
    ],
  }
  const cleaned = stripRawToolMarkup(message)
  assert.deepEqual(cleaned.content, [{ type: 'text', text: '这句还在' }])
})

test('recognises the injected chat-mode note', () => {
  const note = {
    role: 'user',
    content: [{ type: 'text', text: CHAT_MODE_NOTE }],
    source: { kind: 'soulweave-chat' },
  }
  assert.equal(isChatModeNote(note), true)
  assert.equal(isChatModeNote({ role: 'user', content: [{ type: 'text', text: '普通消息' }] }), false)
})

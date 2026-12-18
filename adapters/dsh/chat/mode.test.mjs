import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createMoonMode } from './mode.mjs'

function fixture() {
  const events = new EventEmitter()
  function agent(id) {
    const idle = Promise.withResolvers()
    const a = {
      id, session: { id }, status: 'idle', idle,
      model: { current: () => ({ model: 'fake' }) },
      inbox: { nextStep: [], nextTurn: [] },
      ctx: { tools: { restrict({ allow }) {
        assert.deepEqual(allow, ['soul_recall'])
        a.allow = allow
        a.masked = true
        return () => { a.masked = false; a.released++ }
      } } },
      released: 0,
      runMaintenance: job => job(new AbortController().signal),
      followup(msg) { assert.ok(this.masked); this.msg = msg; this.status = 'running' },
      whenIdle: () => idle.promise,
    }
    return a
  }
  const a = agent('a'), b = agent('b')
  const ctx = {
    agents: { get: id => new Map([['a', a], ['b', b]]).get(id) },
    tools: { getAll: agent => agent.overlay ? agent.overlay.getAll(agent) : agent.masked ? [...(agent.allow?.includes('soul_recall') ? [{ name: 'soul_recall' }] : []), ...(agent.local || [])] : [{ name: 'work' }, { name: 'soul_recall' }] },
    on(name, fn) { events.on(name, fn); return () => events.off(name, fn) },
  }
  return { mode: createMoonMode(ctx), a, b, events, end: session => events.emit('session/event', session, { type: 'turn/end' }) }
}

test('local entries hidden for one turn; overlay removed on failure or completion', async () => {
  for (const fail of [false,true]) {
    const {mode,a,b,end}=fixture()
    a.local=[{name:'read_image'}]
    a.ctx.tools.setHosts = registry => {a.overlay=registry;return ()=>delete a.overlay}
    if(fail){a.followup=()=>{throw Error('queue failed')};await assert.rejects(mode.send('a','hi'),/queue failed/)}
    else {assert.equal((await mode.send('a','hi')).after,1);assert.ok(a.overlay);assert.deepEqual(a.overlay.getAll(a).map(t=>t.name),['soul_recall']);assert.ok(!b.overlay);end(a.session)}
    assert.ok(!a.overlay && !a.masked)
  }
})

test('composer switch stays local across turns and never sends',async()=>{
 const {a,b,end,mode}=fixture()
 assert.equal((await mode.setChat('a',true)).after,1)
 end(a.session);end(a.session);assert.ok(a.masked&&!b.masked&&!a.msg)
 a.status='running';await assert.rejects(mode.setChat('a',false),{code:'BUSY'})
 a.status='idle';assert.equal((await mode.setChat('a',false)).chat,false);assert.equal(a.released,1)
})
test('only target agent masked; release at turn end before queued desktop turn', async () => {
  const { mode, a, b, end } = fixture()
  const sent = await mode.send('a', 'hello')
  assert.equal(sent.before, 2); assert.equal(sent.after, 1)
  assert.equal(a.msg.id, sent.messageId); assert.equal(a.msg.content[0].text, 'hello')
  assert.ok(!b.masked); assert.ok(mode.status('a').active)
  await assert.rejects(mode.send('a', 'duplicate'), { code: 'BUSY' })
  await mode.send('b', 'second')
  end({ id: 'a' }); assert.ok(a.masked)
  end(a.session); assert.ok(!a.masked && b.masked)
  a.idle.resolve(); await a.idle.promise; assert.equal(a.released, 1)
  mode.dispose(); assert.ok(!b.masked)
  await assert.rejects(mode.send('b', 'later'), { code: 'DISPOSED' })
})

test('no admission on unknown session, pending inbox, maintenance, missing model or empty text', async () => {
  const { mode, a } = fixture()
  await assert.rejects(mode.send('x', 'hi'), { code: 'NOT_LIVE' })
  await assert.rejects(mode.send('a', ' '), { code: 'INVALID_TEXT' })
  a.inbox.nextStep.push(1)
  await assert.rejects(mode.send('a', 'hi'), { code: 'BUSY' })
  a.inbox.nextStep.pop()
  a.runMaintenance = () => { throw Error('already has active work') }
  await assert.rejects(mode.send('a', 'hi'), { code: 'BUSY' })
  a.model.current = () => undefined
  await assert.rejects(mode.send('a', 'hi'), { code: 'NO_MODEL' })
  assert.equal(a.released, 0)
})

test('non-inherited tools fail closed; send exception restores mask', async () => {
  const { mode, a } = fixture()
  a.local = [{ name: 'run_code' }]
  await assert.rejects(mode.send('a', 'hi'), { code: 'UNSUPPORTED_TOOLS' })
  assert.ok(!a.masked && !a.msg)
  a.local = []; a.followup = () => { throw Error('admission') }
  await assert.rejects(mode.send('a', 'hi'), /admission/)
  assert.equal(a.released, 2); assert.equal(mode.status('a').active, false)
})

test('missing turn/end and agent disposal release only their own leases', async () => {
  const { mode, a, b, events } = fixture()
  await mode.send('a', 'hi'); await mode.send('b', 'hi')
  a.idle.resolve(); await a.idle.promise
  assert.ok(!a.masked && b.masked)
  events.emit('agent/disposed', { agent: b }); assert.ok(!b.masked)
  mode.dispose(); assert.equal(events.listenerCount('session/event'), 0)
})

test('autoChat pins when idle and catches the next turn boundary when busy', async () => {
  const { mode, a, end } = fixture()
  assert.equal((await mode.autoChat('a')).chat, true)
  assert.ok(a.masked)
  await mode.setChat('a', false)
  assert.ok(!a.masked)

  a.status = 'running'
  const queued = await mode.autoChat('a')
  assert.equal(queued.queued, true)
  assert.ok(!a.masked)
  a.status = 'idle'
  end(a.session)
  assert.ok(a.masked)
  assert.equal(mode.status('a').chat, true)
  mode.dispose()
})

import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'

import { recordDeskInput, turnId } from '@harnessdesk/protocol'

import { evidenceDesk } from './fixtures/evidence-desk.js'
import { FakeRuntime, FAKE_RUNTIME_ID, type FakeSession } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('Quit lets a reply already being sent to an idle conversation finish', async t => {
  const { host, runtime, repo } = await evidenceDesk(t)
  const cwd = join(tempDir('hd-quit-reply-'), 'checkout')
  await repo.git('worktree', 'add', '-q', '--detach', cwd)
  const session = await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd } })
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const live = runtime.sessions.get(session.id)!
  runtime.onSend = () => {}
  await host.call('turn/send', { ...address, input: [{ type: 'text', text: 'First message' }] })
  live.finish()
  await until(() => host.workInProgress() === 0)
  assert.equal(host.workingConversations(), 0, 'an idle conversation needs no quit question')

  let entered!: () => void
  let ready!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const context = new Promise<void>(resolve => { ready = resolve })
  const send = live.send.bind(live)
  live.send = async (...args) => {
    entered()
    await context
    return send(...args)
  }
  const input = [{ type: 'text' as const, text: 'Reply I want to keep' }]
  const sending = host.call('turn/queue', { ...address, input })
  try {
    await Promise.race([started, sending])
    const record = host.registry.get(FAKE_RUNTIME_ID, session.id)!
    assert.deepEqual([record.running.size, record.queue.messages.length], [0, 0])
    assert.deepEqual([host.workInProgress(), host.workingConversations()], [1, 1],
      'Quit must see the message before the agent starts its turn')
  } finally {
    ready()
    await sending
  }
  assert.deepEqual(await sending, { queuedId: null, sent: true })
  assert.deepEqual([host.workInProgress(), host.workingConversations()], [1, 1],
    'the turn still needs the host after the send completes')
  live.finish()
  await until(() => host.workInProgress() === 0)
  assert.equal(host.workingConversations(), 0, 'Quit can exit after the reply finishes')
  const record = host.registry.get(FAKE_RUNTIME_ID, session.id)!
  assert.deepEqual(record.session.turns.at(-1)?.items.find(item => item.type === 'userMessage')?.content, recordDeskInput(input))
})

test('a reply that cannot reach the agent stops holding Quit', async t => {
  const { host, runtime, repo } = await evidenceDesk(t)
  const session = await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: repo.dir } })
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const live = runtime.sessions.get(session.id)!
  for (const failure of [new Error('The agent refused the reply.'), new DOMException('The send was cancelled.', 'AbortError')]) {
    live.sendFailure = failure
    await assert.rejects(host.call('turn/queue', { ...address, input: [{ type: 'text', text: 'My reply' }] }), { message: failure.message })
    assert.deepEqual([host.workInProgress(), host.workingConversations()], [0, 0])
  }
})

test('a reply still awaiting the agent cannot hold Quit beyond its send deadline', async t => {
  const { host, runtime, repo } = await evidenceDesk(t, { sendAcceptDeadlineMs: 1_000 })
  const session = await host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: repo.dir } })
  const live = runtime.sessions.get(session.id)!
  let refuse!: (reason: Error) => void
  let entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  live.send = () => new Promise((_resolve, reject) => { refuse = reject; entered() })
  const sending = host.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'My reply' }] })
  try {
    await Promise.race([started, sending])
    assert.deepEqual([host.workInProgress(), host.workingConversations()], [1, 1])
    await until(() => host.workInProgress() === 0)
    assert.equal(host.workingConversations(), 0, 'the original send is still unanswered')
  } finally {
    refuse?.(new Error('The agent shut down.'))
    await assert.rejects(sending, /The agent shut down/)
  }
})

/**
 * What "Keep agents running after HarnessDesk quits" waits on. The shell
 * hides its windows on Quit while this is above zero, and quits for real once
 * it falls to zero, so a turn must count from the moment it is sent until the
 * agent answers, and nothing may count once it has.
 */
test('a sent turn counts as work in progress until the agent finishes it', async t => {
  const runtime = new FakeRuntime()
  const held: FakeSession[] = []
  runtime.onSend = session => { held.push(session) }
  const h = await start({ catalogRefreshMs: 0 }, undefined, runtime)
  t.after(() => stop(h))
  assert.equal(h.host.workInProgress(), 0)

  const first = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } })
  const second = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } })
  assert.equal(h.host.workInProgress(), 0, 'an open conversation with nothing sent is not work')

  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: first.id, input: [{ type: 'text', text: 'one' }] })
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: second.id, input: [{ type: 'text', text: 'two' }] })
  assert.equal(h.host.workInProgress(), 2)

  held[0]!.finish('done')
  await until(() => h.host.workInProgress() === 1)
  held[1]!.finish('done')
  await until(() => h.host.workInProgress() === 0)
})

test('a conversation whose sub-agents outlast its own turn still counts until they finish', async t => {
  const h = await start({ catalogRefreshMs: 0 })
  t.after(() => stop(h))
  const session = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } })
  const turn = { id: turnId('root'), status: 'inProgress' as const, items: [], startedAt: 1 }
  h.runtime.emit({ type: 'turn/started', sessionId: session.id, turn })
  h.runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'active' } })
  h.runtime.emit({ type: 'turn/completed', sessionId: session.id, turn: { ...turn, status: 'completed' } })
  h.runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle', subagentsRunning: true } })
  await until(() => h.host.registry.get(FAKE_RUNTIME_ID, session.id)?.session.status.type === 'idle')
  assert.equal(h.host.workInProgress(), 1, 'the root turn ended, but a sub-agent is still working')
  h.runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
  await until(() => h.host.workInProgress() === 0)
})

test('a reply on its way out of a paused queue is work, so a quit waits for it', async t => {
  const runtime = new FakeRuntime()
  runtime.onSend = () => {}
  const h = await start({ catalogRefreshMs: 0 }, undefined, runtime)
  t.after(() => stop(h))
  const session = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } })
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await h.host.call('turn/send', { ...address, input: [{ type: 'text', text: 'first turn' }] })
  const queued = await h.host.call('turn/queue', { ...address, input: [{ type: 'text', text: 'reply to keep' }] })
  await h.host.call('turn/interrupt', address)
  const record = h.host.registry.get(FAKE_RUNTIME_ID, session.id)!
  await until(() => record.queue.status === 'paused' && record.running.size === 0)
  let deliver: (() => void) | undefined
  const live = record.live!, send = live.send.bind(live)
  live.send = async (...args) => { await new Promise<void>(resolve => { deliver = resolve }); return send(...args) }
  const sending = h.host.call('turn/queue/now', { ...address, id: queued.queuedId! })
  await until(() => deliver !== undefined)
  assert.deepEqual([record.queue.status, record.queue.messages[0]?.state], ['paused', 'sending'])
  assert.equal(h.host.workInProgress(), 1)
  deliver?.()
  await sending
})

test('a paused reply lets the desk quit and survives the next start', async t => {
  const runtime = new FakeRuntime()
  runtime.onSend = () => {}
  const first = await start({ catalogRefreshMs: 0 }, undefined, runtime)
  let current = first
  t.after(() => stop(current))
  const session = await first.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: first.stateDir } })
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await first.host.call('turn/send', { ...address, input: [{ type: 'text', text: 'first turn' }] })
  const input = [{ type: 'text' as const, text: 'reply to keep' }]
  await first.host.call('turn/queue', { ...address, input })
  await first.host.call('turn/interrupt', address)
  const record = first.host.registry.get(FAKE_RUNTIME_ID, session.id)!
  await until(() => record.queue.status === 'paused' && record.running.size === 0)
  const paused = record.queue
  assert.deepEqual(paused.messages.map(message => message.input), [recordDeskInput(input)])

  await t.test('the paused reply is idle', () => {
    assert.equal(first.host.workInProgress(), 0)
  })

  await halt(first)
  const sent: string[] = []
  const restartedRuntime = new FakeRuntime()
  restartedRuntime.onSend = (live, words) => { sent.push(words); live.finish() }
  const second = await start({ catalogRefreshMs: 0 }, first.stateDir, restartedRuntime)
  current = second
  const client = await Client.connect(second.server)
  try {
    await t.test('the reply and its pause are restored in a new window', async () => {
      const readSync = () => client.notifications.find(message => 'method' in message && message.method === 'sync')
      await client.until(() => readSync() !== undefined)
      const sync = readSync()
      assert.deepEqual(sync?.params.queues, [{ ...address, queue: paused }])
      assert.equal(second.host.workInProgress(), 0)
      assert.equal(second.runtime.resumes, 0)
      assert.deepEqual(sent, [])
    })

    await t.test('Send now delivers the restored reply once', async () => {
      await client.call('turn/queue/now', { ...address, id: paused.messages[0]!.id })
      assert.deepEqual(sent, ['reply to keep'])
      assert.deepEqual(second.host.registry.queues(), [])
    })
  } finally {
    client.close()
  }

  await halt(second)
  current = await start({ catalogRefreshMs: 0 }, first.stateDir)
  await t.test('the delivered reply stays gone on another restart', () => {
    assert.deepEqual(current.host.registry.queues(), [])
  })
})

const until = async (condition: () => boolean, ms = 5_000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

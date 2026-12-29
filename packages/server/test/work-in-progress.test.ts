import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { recordDeskInput, turnId, type AgentSession } from '@harnessdesk/protocol'

import { Logger } from '../src/log.js'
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

/** A chat at work with these replies behind it, on a desk of its own. */
const waitingBehind = async (replies: readonly { readonly text: string; readonly sendAt?: number }[], options: Parameters<typeof start>[0] = {}, able: { readonly steer?: boolean } = {}) => {
  const runtime = new FakeRuntime(), info = runtime.info
  Object.defineProperty(runtime, 'info', { value: { ...info, capabilities: { ...info.capabilities, ...able } } })
  runtime.onSend = () => {}
  const desk = await start({ catalogRefreshMs: 0, ...options }, undefined, runtime)
  const session = await desk.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: desk.stateDir } })
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await desk.host.call('turn/send', { ...address, input: [{ type: 'text', text: 'first turn' }] })
  for (const { text, ...when } of replies) await desk.host.call('turn/queue', { ...address, input: [{ type: 'text', text }], ...when })
  return { desk, address, record: desk.host.registry.get(FAKE_RUNTIME_ID, session.id)! }
}

/** The same home, opened again with an agent that says it starts, as real ones do: what waits there, and what went to it. */
const openAgain = async (stateDir: string, address: { readonly sessionId: string }) => {
  const sent: string[] = [], runtime = new FakeRuntime()
  runtime.onSend = (live, words) => { sent.push(words); live.finish() }
  const desk = await start({ catalogRefreshMs: 0 }, stateDir, runtime)
  const ready = runtime.health()
  runtime.setHealth({ state: 'starting' }); runtime.setHealth(ready)
  const queue = () => desk.host.registry.queues().find(one => String(one.sessionId) === String(address.sessionId))?.queue
  return { desk, sent, queue, words: () => (queue()?.messages ?? []).map(({ input }) => input.map(part => part.type === 'text' ? part.text : '').join('')) }
}

test('replies waiting behind a running turn come back held after a quit, and go only when the person says so', async t => {
  const { desk, address, record } = await waitingBehind([{ text: 'then this' }, { text: 'and this' }])
  let current = desk
  t.after(() => stop(current))
  assert.deepEqual([record.queue.status, record.running.size], ['waiting', 1])
  await halt(desk)
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  assert.deepEqual([again.queue()?.status, again.queue()?.reason, again.words()], ['paused', 'Stopped when HarnessDesk quit.', ['then this', 'and this']])
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual([again.sent, again.desk.host.workInProgress()], [[], 0], 'nothing goes by itself')
  await again.desk.host.call('turn/queue/now', { ...address, id: again.queue()!.messages[0]!.id })
  await until(() => again.sent.length === 2 && again.queue() === undefined)
  assert.deepEqual(again.sent, ['then this', 'and this'])
  await halt(again.desk)
  const third = await openAgain(desk.stateDir, address)
  current = third.desk
  assert.deepEqual(third.words(), [], 'what went is not there again')
})

test('Continue after a quit sends what was held, in order, and nothing of its own', async t => {
  const { desk, address } = await waitingBehind([{ text: 'then this' }, { text: 'and this' }])
  let current = desk
  t.after(() => stop(current))
  await halt(desk)
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  await again.desk.host.call('turn/queue/flush', address)
  await until(() => again.sent.length === 2 && again.queue() === undefined)
  assert.deepEqual(again.sent, ['then this', 'and this'])
})

test('a reply already handed to the agent as the desk quits is not kept a second time', async t => {
  const { desk, address, record } = await waitingBehind([{ text: 'on its way' }, { text: 'behind it' }])
  let current = desk
  t.after(() => stop(current))
  let reached = false, refuse!: (error: Error) => void
  record.live!.send = () => { reached = true; return new Promise((_resolve, reject) => { refuse = reject }) }
  ;(record.live as FakeSession).finish()
  await until(() => reached)
  assert.deepEqual(record.queue.messages.map(message => message.state), ['sending', 'queued'])
  await desk.server.close()
  const ending = desk.host.dispose()
  refuse(new Error('The agent shut down.'))
  await ending
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  assert.deepEqual([again.queue()?.status, again.words()], ['paused', ['behind it']])
})

/** What is handed to this chat's agent from here on. */
const handed = (live: AgentSession): string[] => {
  const words: string[] = [], send = live.send.bind(live)
  live.send = (input, options) => { words.push(input.map(part => part.type === 'text' ? part.text : '').join('')); return send(input, options) }
  return words
}

test('a reply picked up as the desk quits, and not yet with the agent, is kept with the rest', async t => {
  const { desk, address, record } = await waitingBehind([{ text: 'next' }, { text: 'after it' }])
  let current = desk
  t.after(() => stop(current))
  await desk.server.close()
  const given = handed(record.live!)
  ;(record.live as FakeSession).finish()
  assert.deepEqual([record.queue.messages.map(message => message.state), given], [['sending', 'queued'], []])
  await desk.host.dispose()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.deepEqual(given, [], 'nor does it go once the desk has ended')
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  assert.deepEqual([again.queue()?.status, again.queue()?.reason, again.words(), again.sent], ['paused', 'Stopped when HarnessDesk quit.', ['next', 'after it'], []])
})

test('Send now that is still stopping the turn as the desk quits hands nothing over, and keeps the reply', async t => {
  const { desk, address, record } = await waitingBehind([{ text: 'urgent' }, { text: 'after it' }], {}, { steer: false })
  let current = desk, stopped!: () => void
  t.after(() => stop(current))
  const given = handed(record.live!)
  const stopping = new Promise<void>(reached => { record.live!.interrupt = () => { reached(); return new Promise<void>(done => { stopped = done }) } })
  const now = desk.host.call('turn/queue/now', { ...address, id: record.queue.messages[0]!.id }).catch(() => {})
  await stopping
  await desk.server.close()
  const ending = desk.host.dispose()
  stopped(); await now; await ending
  assert.deepEqual(given, [])
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  assert.deepEqual([again.queue()?.status, again.words(), again.sent], ['paused', ['urgent', 'after it'], []])
})

test('Send now on a message set for later, cut off by the quit, keeps the message, and it waits for no time', async t => {
  const { desk, address, record } = await waitingBehind([{ text: 'for later', sendAt: Date.now() + 60_000 }], {}, { steer: false })
  let current = desk, stopped!: () => void
  t.after(() => stop(current))
  await desk.host.call('turn/queue/update', { ...address, id: record.queue.messages[0]!.id, input: [{ type: 'text', text: 'for later' }] })
  const before = record.queue.messages[0]!.rev
  const stopping = new Promise<void>(reached => { record.live!.interrupt = () => { reached(); return new Promise<void>(done => { stopped = done }) } })
  const now = desk.host.call('turn/queue/now', { ...address, id: record.queue.messages[0]!.id }).catch(() => {})
  await stopping
  await desk.server.close()
  const ending = desk.host.dispose()
  stopped(); await now; await ending
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  assert.deepEqual([again.queue()?.status, again.words(), again.queue()?.messages[0]?.sendAt], ['paused', ['for later'], undefined])
  assert.deepEqual([before, again.queue()?.messages[0]?.rev], [1, 2], 'its edits are counted on across the restart, and losing its time is one')
})

test('a quit with nothing left to save asks nothing of the database', async t => {
  const warned: string[] = [], logger = new Logger('test', { console: false })
  logger.warn = message => { warned.push(message) }
  const { desk, address } = await waitingBehind([{ text: 'then this' }], { logger })
  let current = desk
  t.after(() => stop(current))
  await desk.host.call('turn/interrupt', address)
  const other = new DatabaseSync(join(desk.stateDir, 'sessions.sqlite'))
  other.exec('BEGIN IMMEDIATE')
  await desk.server.close()
  const from = Date.now(), ending = desk.host.dispose()
  const took = Date.now() - from
  other.exec('ROLLBACK'); other.close()
  await ending
  assert.ok(took < 2_000, `${took} ms`)
  assert.deepEqual(warned.filter(line => line.includes('replies still waiting')), [])
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  assert.deepEqual([again.queue()?.status, again.words()], ['paused', ['then this']])
})

test('an agent that starts again holds no message set for later beside a reply with a hold of its own', async t => {
  const { desk, record } = await waitingBehind([{ text: 'refused before' }, { text: 'for later', sendAt: Date.now() + 1_500 }])
  t.after(() => stop(desk))
  const held = record.queue.messages[0]!.id, ready = desk.runtime.health(), sent: string[] = []
  desk.runtime.onSend = (live, words) => { sent.push(words); live.finish() }
  desk.host.registry.holdBehind(record, id => id === held, 'The agent refused it.')
  desk.runtime.setHealth({ state: 'starting' }); desk.runtime.setHealth(ready)
  await until(() => sent.length > 0)
  assert.deepEqual([sent, record.queue.messages.map(message => message.held)], [['for later'], ['The agent refused it.']])
})

test('the reason after a quit is not that of a message still timed for later', async t => {
  const { desk, address, record } = await waitingBehind([{ text: 'then this' }, { text: 'for later', sendAt: Date.now() + 60_000 }])
  let current = desk
  t.after(() => stop(current))
  const later = record.queue.messages[1]!.id
  desk.host.registry.holdBehind(record, id => id === later, 'It was stopped in the archive.')
  await halt(desk)
  const again = await openAgain(desk.stateDir, address)
  current = again.desk
  assert.deepEqual([again.queue()?.reason, again.words()], ['Stopped when HarnessDesk quit.', ['then this', 'for later']])
})

test('a message set for later goes with the desk, and one kept beside a waiting reply does not go by itself', async t => {
  const alone = await waitingBehind([{ text: 'for later', sendAt: Date.now() + 60_000 }]), sendAt = Date.now() + 3_000
  const beside = await waitingBehind([{ text: 'then this' }, { text: 'for later', sendAt }])
  let currents = [alone.desk, beside.desk]
  t.after(async () => { for (const one of currents) await stop(one) })
  await halt(alone.desk); await halt(beside.desk)
  const [without, held] = [await openAgain(alone.desk.stateDir, alone.address), await openAgain(beside.desk.stateDir, beside.address)]
  currents = [without.desk, held.desk]
  assert.deepEqual(without.words(), [], 'as its menu says')
  assert.deepEqual([held.queue()?.status, held.words()], ['paused', ['then this', 'for later']], 'as after a Stop')
  await new Promise(resolve => setTimeout(resolve, Math.max(0, sendAt - Date.now()) + 300))
  assert.deepEqual([held.sent, held.queue()?.status], [[], 'paused'], 'its time has come, and the person has not')
})

test('a desk that cannot save the replies still quits, and its log says so', async t => {
  const warned: string[] = []
  const logger = new Logger('test', { console: false })
  logger.child = () => logger
  logger.warn = message => { warned.push(message) }
  const { desk } = await waitingBehind([{ text: 'then this' }], { logger })
  t.after(() => stop(desk))
  const database = new DatabaseSync(join(desk.stateDir, 'sessions.sqlite'))
  database.exec('DROP TABLE paused_replies')
  database.close()
  const began = Date.now()
  await halt(desk)
  assert.ok(Date.now() - began < 5_000, 'the quit does not wait for it')
  assert.ok(warned.some(one => /repl(y|ies) could not be saved/.test(one)), warned.join('\n'))
})

const until = async (condition: () => boolean, ms = 5_000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

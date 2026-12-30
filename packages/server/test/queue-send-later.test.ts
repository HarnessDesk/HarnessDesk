import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'

import { sessionId, splitContext, type Session, type SessionQueue, type UserContent } from '@harnessdesk/protocol'

import { SEND_LATER_CHECK_MS, SendLaterAlarm } from '../src/send-later.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop } from './fixtures/harness.js'
import { WORK } from './fixtures/work-folder.js'

/**
 * Send later: a message the person wrote now, to go at a time they chose.
 *
 * The clock is node:test's, switched on once the host and its socket are up,
 * so an hour passes in a tick. The socket itself needs no timer, and every
 * wait below yields to the event loop (`settle`) rather than sleeping.
 */

const HOUR = 60 * 60_000

const queueOf = (client: Client): SessionQueue | null => {
  for (let index = client.events.length - 1; index >= 0; index -= 1) {
    const event = client.events[index]
    if (event?.type === 'session/queue') return event.queue
  }
  return null
}

const text = (message: { input: readonly UserContent[] }): string => {
  const part = message.input[0]
  return part?.type === 'text' ? part.text : ''
}

/** Lets the socket and the host run until `predicate` holds, without any timer. */
const settle = async (predicate: () => boolean, what: string): Promise<void> => {
  for (let round = 0; round < 2_000; round += 1) {
    if (predicate()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error(`never settled: ${what}`)
}

/** A few turns of the event loop for something that should *not* happen. */
const idle = async (): Promise<void> => {
  for (let round = 0; round < 50; round += 1) await new Promise((resolve) => setImmediate(resolve))
}

/** Exactly these messages went: each as soon as it did, however slow the computer, and then none after them. */
const saidAre = async (said: () => string[], expected: readonly string[], message = 'these went, in this order'): Promise<void> => {
  await settle(() => said().length >= expected.length, `${expected.length} messages, not ${JSON.stringify(said())}`)
  await idle()
  assert.deepEqual(said(), expected, message)
}

/**
 * `wallClock` keeps the timers' clock apart from the date, as a computer that
 * sleeps does: its timers stand still while the wall clock moves on.
 */
const setUp = async (t: TestContext, wallClock = false, runtime?: FakeRuntime) => {
  const harness = await start({}, undefined, runtime)
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const session = (await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } })) as Session
  // Off for the socket's own teardown: `stop` closes it with real timers.
  t.after(() => t.mock.timers.reset())
  t.mock.timers.enable({ apis: wallClock ? ['setTimeout'] : ['setTimeout', 'Date'], now: Date.now() })
  const record = () => harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  const said = (): string[] => record().session.turns.flatMap((turn) => turn.items.flatMap((item) =>
    item.type === 'userMessage' && item.content[0]?.type === 'text' ? [splitContext(item.content[0].text).text] : []))
  const live = (): FakeSession => harness.runtime.sessions.get(session.id) as FakeSession
  const queue = (line: string, sendAt?: number) => client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: line }], ...(sendAt === undefined ? {} : { sendAt }),
  }) as Promise<{ queuedId: string | null; sent: boolean }>
  return { harness, client, session, record, said, live, queue }
}

test('a timed message waits on an idle conversation, and goes once at its time', async (t) => {
  const { harness, client, said, queue } = await setUp(t)
  const result = await queue('summarise what changed today', Date.now() + HOUR)
  assert.equal(result.sent, false)
  assert.ok(result.queuedId)
  await settle(() => queueOf(client)?.messages.length === 1, 'the queued row')
  assert.equal(queueOf(client)?.messages[0]?.sendAt, Date.now() + HOUR)
  assert.equal(harness.host.sendLaterAt, Date.now() + HOUR)

  t.mock.timers.tick(HOUR - 1)
  await idle()
  assert.deepEqual(said(), [], 'never before its time')

  t.mock.timers.tick(1)
  await settle(() => said().length === 1, 'the timed message to go')
  assert.deepEqual(said(), ['summarise what changed today'])
  await settle(() => queueOf(client)?.messages.length === 0, 'the queue to empty')
  assert.equal(harness.host.sendLaterAt, null)

  t.mock.timers.tick(HOUR)
  await idle()
  assert.equal(said().length, 1, 'sent exactly once')
})

test('an untimed message is not held behind a timed one', async (t) => {
  const { client, said, queue, live } = await setUp(t)
  await queue('later', Date.now() + HOUR)
  const now = await queue('now')
  assert.equal(now.sent, true, 'idle: sent at once, as before')
  await settle(() => said().length === 1, 'the untimed message')
  assert.deepEqual(said(), ['now'])

  // Busy: an untimed one queues, and goes at the turn's end past the timed one.
  await queue('next')
  await settle(() => queueOf(client)?.messages.length === 2, 'two waiting')
  live().finish()
  await settle(() => said().length === 2, 'the untimed one at the turn end')
  assert.deepEqual(said(), ['now', 'next'])
  await settle(() => queueOf(client)?.messages.length === 1, 'the timed one left')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['later'])
})

test('timed messages go in the order of their times, and the alarm moves to the earliest', async (t) => {
  const { harness, client, said, queue, live } = await setUp(t)
  const start = Date.now()
  await queue('at two hours', start + 2 * HOUR)
  assert.equal(harness.host.sendLaterAt, start + 2 * HOUR)
  await queue('at one hour', start + HOUR)
  assert.equal(harness.host.sendLaterAt, start + HOUR, 'set again for the earlier time')
  await settle(() => queueOf(client)?.messages.length === 2, 'both rows')

  t.mock.timers.tick(HOUR)
  await settle(() => said().length === 1, 'the earlier one')
  assert.deepEqual(said(), ['at one hour'])
  assert.equal(harness.host.sendLaterAt, start + 2 * HOUR)
  live().finish()

  t.mock.timers.tick(HOUR)
  await settle(() => said().length === 2, 'the later one')
  assert.deepEqual(said(), ['at one hour', 'at two hours'])
})

test('cancel, edit and Send now work on a timed message', async (t) => {
  const { harness, client, session, said, queue } = await setUp(t)
  const start = Date.now()
  const first = await queue('dropped', start + HOUR)
  const second = await queue('edited', start + 2 * HOUR)
  assert.equal(harness.host.sendLaterAt, start + HOUR)

  await client.call('turn/queue/cancel', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: first.queuedId })
  assert.equal(harness.host.sendLaterAt, start + 2 * HOUR, 'a cancelled message leaves no alarm of its own')
  t.mock.timers.tick(HOUR)
  await idle()
  assert.deepEqual(said(), [])

  await client.call('turn/queue/update', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: second.queuedId, input: [{ type: 'text', text: 'edited, still timed' }],
  })
  await settle(() => queueOf(client)?.messages[0] !== undefined && text(queueOf(client)!.messages[0]!) === 'edited, still timed', 'the edit')
  assert.equal(queueOf(client)?.messages[0]?.sendAt, start + 2 * HOUR, 'an edit keeps the time')

  await client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: second.queuedId })
  await settle(() => said().length === 1, 'Send now')
  assert.deepEqual(said(), ['edited, still timed'])
  assert.equal(harness.host.sendLaterAt, null)
  t.mock.timers.tick(2 * HOUR)
  await idle()
  assert.equal(said().length, 1, 'not sent a second time at its old time')
})

test('a timed message due while a turn runs waits for the turn to end', async (t) => {
  const { client, said, queue, live } = await setUp(t)
  await queue('timed', Date.now() + HOUR)
  await queue('busy now')
  await settle(() => said().length === 1, 'the first turn')

  t.mock.timers.tick(HOUR)
  await saidAre(said, ['busy now'], 'not into the running turn')
  assert.equal(queueOf(client)?.messages.length, 1)

  live().finish()
  await settle(() => said().length === 2, 'the turn end')
  assert.deepEqual(said(), ['busy now', 'timed'])
})

test('a turn that fails holds what was due, never a message timed for later', async (t) => {
  const { client, said, queue, live } = await setUp(t)
  await queue('first')
  await settle(() => said().length === 1, 'the first turn')
  await queue('at two', Date.now() + HOUR)
  await settle(() => queueOf(client)?.messages.length === 1, 'the timed row')

  live().fail('You have hit your usage limit.')
  await idle()
  assert.equal(queueOf(client)?.status, 'waiting', 'tomorrow’s message is not held by tonight’s failure')

  t.mock.timers.tick(HOUR)
  await settle(() => said().length === 2, 'the timed message after the limit')
  assert.deepEqual(said(), ['first', 'at two'])
})

test('deleting the conversation takes its timed messages and their alarm with it', async (t) => {
  const { harness, session, queue } = await setUp(t)
  await queue('never', Date.now() + HOUR)
  assert.notEqual(harness.host.sendLaterAt, null)
  harness.host.registry.delete(FAKE_RUNTIME_ID, sessionId(session.id))
  assert.equal(harness.host.sendLaterAt, null)
})

test('a stopped host keeps no alarm, and the next one sets it again', async (t) => {
  const first = await start()
  const client = await Client.connect(first.server)
  const session = (await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } })) as Session
  const sendAt = Date.now() + HOUR
  await client.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: words('for later'), sendAt })
  assert.equal(first.host.sendLaterAt, sendAt)
  client.close()
  await halt(first)
  assert.equal(first.host.sendLaterAt, null)

  const second = await start({}, first.stateDir)
  t.after(() => stop(second))
  assert.deepEqual(second.host.registry.queues().map(({ queue }) => queue.messages.map(text)), [['for later']])
  assert.equal(second.host.sendLaterAt, sendAt)
})

test('the alarm rings once for the earliest time ahead, and can be cleared', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 })
  let rang = 0
  const alarm = new SendLaterAlarm(() => { rang += 1 })
  alarm.arm([5_000, 3_000, 500])
  assert.equal(alarm.at, 3_000, 'a time already passed is not armed')
  alarm.arm([5_000, 2_000])
  assert.equal(alarm.at, 2_000)
  t.mock.timers.tick(999)
  assert.equal(rang, 0)
  t.mock.timers.tick(1)
  assert.equal(rang, 1)
  assert.equal(alarm.at, null)
  alarm.arm([9_000])
  alarm.clear()
  t.mock.timers.tick(10_000)
  assert.equal(rang, 1)
})

test('an alarm set again after its time passed unrung still rings for it, once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const wall = { now: 1_000 }
  t.mock.method(Date, 'now', () => wall.now)
  let rang = 0
  const alarm = new SendLaterAlarm(() => { rang += 1 })
  alarm.arm([5_000, 90_000])
  // Asleep past the first time; a queue changes before the timer can ring.
  wall.now = 60_000
  alarm.arm([5_000, 90_000])
  alarm.arm([5_000, 80_000])
  t.mock.timers.tick(1)
  assert.equal(rang, 1)
  // It has been looked at: the message may wait for its turn, and is not rung for again.
  alarm.arm([5_000, 80_000])
  assert.equal(alarm.at, 80_000)
})

test('waking and changing another queue first does not lose a message whose time passed', async (t) => {
  const wall = { now: Date.now() }
  t.mock.method(Date, 'now', () => wall.now)
  const { client, session, said, queue } = await setUp(t, true)
  await queue('at two in the morning', wall.now + 3 * HOUR)
  const later = await queue('tomorrow', wall.now + 24 * HOUR)
  await settle(() => queueOf(client)?.messages.length === 2, 'both queued rows')

  wall.now += 3 * HOUR + 5 * 60_000
  await client.call('turn/queue/cancel', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: later.queuedId! })
  await settle(() => queueOf(client)?.messages.length === 1, 'the other row removed')
  t.mock.timers.tick(1)
  await settle(() => said().length === 1, 'the overdue message')
  assert.deepEqual(said(), ['at two in the morning'])
})

test('a computer that slept through the time sends the message within a minute of waking', async (t) => {
  const wall = { now: Date.now() }
  t.mock.method(Date, 'now', () => wall.now)
  const { harness, client, said, queue } = await setUp(t, true)
  await queue('at two in the morning', wall.now + 3 * HOUR)
  await settle(() => queueOf(client)?.messages.length === 1, 'the queued row')
  assert.equal(harness.host.sendLaterAt, wall.now + 3 * HOUR)

  // Asleep: three hours on the wall, none on the timers.
  wall.now += 3 * HOUR + 5 * 60_000
  await idle()
  assert.deepEqual(said(), [])

  t.mock.timers.tick(SEND_LATER_CHECK_MS)
  await settle(() => said().length === 1, 'the message at the first look after waking')
  assert.deepEqual(said(), ['at two in the morning'])
})

test('flush and Send now return once their own message is on its way, not before', async (t) => {
  const { harness, client, session, said, queue, live } = await setUp(t)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await queue('first')
  await settle(() => said().length === 1, 'the first turn')
  await queue('timed one', Date.now() + HOUR)
  await queue('timed two', Date.now() + HOUR)
  await queue('untimed')
  live().fail('You have hit your usage limit.')
  await settle(() => queueOf(client)?.status === 'paused', 'the queue held by the failure')
  t.mock.timers.tick(HOUR)
  await saidAre(said, ['first'], 'a held queue waits, timed or not')

  await harness.host.call('turn/queue/flush', at)
  assert.deepEqual(said(), ['first', 'timed one'], 'the flush awaited its own send')
  live().finish()
  await settle(() => said().length === 3, 'the next due message at the turn end')
  live().finish()
  await settle(() => said().length === 4, 'the last one')
  assert.deepEqual(said(), ['first', 'timed one', 'timed two', 'untimed'])

  const later = await queue('send me now', Date.now() + HOUR)
  live().finish()
  await idle()
  await harness.host.call('turn/queue/now', { ...at, id: later.queuedId! })
  assert.equal(said().at(-1), 'send me now', 'Send now awaited its own send')
})

test('closing a conversation keeps its timed messages: it is reopened and sent at their time', async (t) => {
  const { harness, client, session, said, queue, record } = await setUp(t)
  await queue('after the close', Date.now() + HOUR)
  await client.call('session/close', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await settle(() => record().live === null, 'the conversation closed')
  assert.notEqual(harness.host.sendLaterAt, null, 'the alarm stays')
  t.mock.timers.tick(HOUR)
  await settle(() => said().length === 1, 'the message at its time')
  assert.deepEqual(said(), ['after the close'])
})

test('a timed message whose send fails goes back behind the timed messages it overtook', async (t) => {
  const { client, said, queue, live } = await setUp(t)
  await queue('first')
  await settle(() => said().length === 1, 'the first turn')
  await queue('tomorrow', Date.now() + 24 * HOUR)
  await queue('next')
  await settle(() => queueOf(client)?.messages.length === 2, 'two waiting')
  live().sendFailure = new Error('The agent refused the message.')
  live().finish()
  await settle(() => queueOf(client)?.status === 'paused', 'the failed send pauses the queue')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['tomorrow', 'next'], 'back where it was, not ahead of tomorrow')
})

const refusal = 'The agent would not take it.'
const words = (line: string): readonly UserContent[] => [{ type: 'text', text: line }]
const at = (session: Session) => ({ runtime: FAKE_RUNTIME_ID, sessionId: session.id })
const shown = (client: Client) => [queueOf(client)?.status, queueOf(client)?.reason, queueOf(client)?.messages.map(text)]

function gate() {
  let open!: () => void
  const ready = new Promise<void>((resolve) => { open = resolve })
  return { ready, open }
}

/** A message sent straight out, still on its way. The answer refuses it. */
async function sendUntilRefused(t: TestContext, client: Client, live: FakeSession, session: Session, reason = refusal) {
  const asked = gate(), answer = gate()
  t.mock.method(live, 'send', async () => {
    asked.open()
    await answer.ready
    throw Object.assign(new Error(reason), { rpcCode: -32600 })
  }, { times: 1 })
  const direct = assert.rejects(client.call('turn/send', { ...at(session), input: words('direct message') }))
  await asked.ready
  return () => { answer.open(); return direct }
}

for (const alreadyDue of [true, false]) {
  test(`an older reply ${alreadyDue ? 'due with another' : 'due later'} goes, and the one behind a refused message is held`, { timeout: 10_000 }, async (t) => {
    const wall = { now: Date.now() }
    t.mock.method(Date, 'now', () => wall.now)
    const { client, session, said, queue, live } = await setUp(t, true)
    await queue('first older reply', wall.now + HOUR)
    await queue('second older reply', wall.now + (alreadyDue ? HOUR : 2 * HOUR))
    if (alreadyDue) wall.now += HOUR
    const refuse = await sendUntilRefused(t, client, live(), session)
    assert.equal((await queue('words behind it')).sent, false)
    if (!alreadyDue) wall.now += HOUR
    await refuse()
    await settle(() => queueOf(client)?.messages.length === 2, 'the first older reply to leave the queue')
    assert.deepEqual(said(), ['first older reply'])
    if (alreadyDue) assert.equal(queueOf(client)?.status, 'waiting', 'the second older reply only waits for the first')
    else wall.now += HOUR
    live().finish()
    await idle()
    const older = ['first older reply', 'second older reply']
    assert.deepEqual(said(), older, 'the second older reply still goes')
    live().finish()
    await saidAre(said, older, 'the follow-up waits for the person')
    assert.deepEqual(shown(client), ['paused', refusal, ['words behind it']])

    await client.call('turn/queue/flush', at(session))
    live().finish()
    await saidAre(said, [...older, 'words behind it'], 'each one went once')
  })
}

test('an older reply still in its delivery checks goes, and the one behind the refused message is held', { timeout: 10_000 }, async (t) => {
  const { harness, client, session, said, queue, live } = await setUp(t)
  const older = await queue('older reply', Date.now() + HOUR)
  const checking = gate(), checked = gate()
  t.mock.method(harness.host.registry, 'queuedAdmission', (_record: unknown, id: string) => id === older.queuedId ? () => {
    checking.open()
    return checked.ready
  } : undefined)
  t.mock.timers.tick(HOUR)
  await checking.ready
  try {
    const refuse = await sendUntilRefused(t, client, live(), session)
    assert.equal((await queue('words behind it')).sent, false)
    await refuse()
  } finally { checked.open() }
  await settle(() => said().length === 1, 'the older reply after its checks')
  live().finish()
  await saidAre(said, ['older reply'])
  assert.deepEqual(shown(client), ['paused', refusal, ['words behind it']])
})

test('an older reply put back as the refusal lands is not left waiting', { timeout: 20_000 }, async (t) => {
  const { harness, client, session, said, queue, live } = await setUp(t)
  // The refusal is let through a few steps earlier or later each time, across the moment the reply is put back.
  for (let steps = 0; steps < 24; steps += 1) {
    const older = await queue(`older ${steps}`, Date.now() + HOUR)
    const checking = gate(), checked = gate()
    let refuse: (() => Promise<void>) | undefined
    const admission = t.mock.method(harness.host.registry, 'queuedAdmission', (_record: unknown, id: string) => id === older.queuedId ? async () => {
      checking.open()
      await checked.ready
      const through = refuse
      refuse = undefined
      if (through) void (async () => { for (let step = 0; step < steps; step += 1) await null; await through() })()
    } : undefined)
    t.mock.timers.tick(HOUR)
    await checking.ready
    refuse = await sendUntilRefused(t, client, live(), session)
    checked.open()
    await settle(() => said().length === steps + 1, `the older reply, ${steps} steps apart`)
    live().finish()
    await idle()
    admission.mock.restore()
  }
})

test('replies let go on the phone while the message is on its way are not held by its refusal', { timeout: 10_000 }, async (t) => {
  const { harness, client, session, said, queue, live } = await setUp(t)
  await queue('the first turn')
  await queue('held before')
  live().fail('You have hit your usage limit.')
  await settle(() => queueOf(client)?.status === 'paused', 'the held queue')
  const refuse = await sendUntilRefused(t, client, live(), session)
  await queue('follow-up')
  await harness.host.call('workspace/session/queue', { id: `${FAKE_RUNTIME_ID}:${session.id}`, action: 'continue' })
  await queue('typed after Continue')
  await refuse()
  await settle(() => said().length === 2, 'the reply that was held before')
  live().finish()
  await saidAre(said, ['the first turn', 'held before', 'follow-up'], 'the person had let the follow-up go')
  live().finish()
  await idle()
  assert.equal(said().length, 3)
  assert.deepEqual(shown(client), ['paused', refusal, ['typed after Continue']], 'what came after Continue is held')
})

test('a quit while an older reply runs keeps the held reply and the agent’s reason', { timeout: 10_000 }, async (t) => {
  const first = await start()
  const client = await Client.connect(first.server)
  const session = (await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } })) as Session
  const live = first.runtime.sessions.get(session.id) as FakeSession
  const queue = (line: string) => client.call('turn/queue', { ...at(session), input: words(line) })
  await queue('the first turn')
  await queue('older reply')
  await queue('second older reply')
  const refuse = await sendUntilRefused(t, client, live, session)
  await queue('words behind it')
  live.finish()
  await refuse()
  await settle(() => queueOf(client)?.messages.length === 2, 'the older reply to go')
  client.close()
  await halt(first)

  const second = await start({}, first.stateDir)
  t.after(() => stop(second))
  await settle(() => second.host.registry.queues().length === 1, 'the queue that was kept')
  const { queue: kept } = second.host.registry.queues()[0]!
  assert.deepEqual([kept.status, kept.reason, kept.messages.at(-1) && text(kept.messages.at(-1)!)], ['paused', refusal, 'words behind it'])
  assert.equal(kept.messages.some((message) => text(message) === 'older reply'), false, 'what went does not come back')
})

test('a queue saved by the version before opens held, and goes when the person lets it', { timeout: 10_000 }, async (t) => {
  const first = await start()
  const session = await first.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } }) as Session
  await halt(first)
  const saved = { status: 'paused', reason: 'The turn was stopped.', messages: [
    { id: 'q-old-1', input: words('saved first'), queuedAt: 1, state: 'queued', person: true },
    { id: 'q-old-2', input: words('saved second'), queuedAt: 2, state: 'queued', person: true },
  ] }
  const db = new DatabaseSync(join(first.stateDir, 'sessions.sqlite'))
  db.prepare('INSERT INTO paused_replies(runtime,id,queue) VALUES(?,?,?)').run(FAKE_RUNTIME_ID, session.id, JSON.stringify(saved))
  db.close()

  const second = await start({}, first.stateDir)
  t.after(() => stop(second))
  await settle(() => second.host.registry.queues().length === 1, 'the saved queue')
  assert.deepEqual(second.host.registry.queues()[0]!.queue, saved)
  await second.host.call('turn/queue/flush', at(session))
  assert.deepEqual(second.host.registry.queues()[0]!.queue.messages.map(text), ['saved second'], 'the first one went, the next waits its turn')
  assert.equal(second.host.registry.queues()[0]!.queue.status, 'waiting')
})

test('taking back the held reply never leaves an older timed one waiting', { timeout: 10_000 }, async (t) => {
  for (const whileHeld of [true, false]) {
    const { client, session, said, queue, live } = await setUp(t)
    await queue('older timed reply', Date.now() + HOUR)
    const refuse = await sendUntilRefused(t, client, live(), session)
    const behind = await queue('words behind it')
    await refuse()
    await settle(() => queueOf(client)?.status === 'paused', 'the held follow-up')
    const takeBack = () => client.call('turn/queue/cancel', { ...at(session), id: behind.queuedId! })
    if (!whileHeld) await takeBack()
    t.mock.timers.tick(HOUR)
    await idle()
    if (whileHeld) await takeBack()
    await saidAre(said, ['older timed reply'], whileHeld ? 'taken back after the older one was due' : 'taken back before it')
    assert.deepEqual(shown(client), ['waiting', null, []])
    live().finish()
    t.mock.timers.reset()
  }
})

test('Send now lets the reply scheduled behind a refused message go too, at its own time', { timeout: 10_000 }, async (t) => {
  const { client, session, said, queue, live } = await setUp(t)
  const other = await queue('another scheduled reply', Date.now() + 2 * HOUR)
  const refuse = await sendUntilRefused(t, client, live(), session)
  await queue('scheduled behind it', Date.now() + HOUR)
  await refuse()
  await client.call('turn/queue/now', { ...at(session), id: other.queuedId! })
  live().finish()
  await saidAre(said, ['another scheduled reply'], 'the scheduled one waits for its time')
  t.mock.timers.tick(HOUR)
  await saidAre(said, ['another scheduled reply', 'scheduled behind it'])
})

for (const steer of [false, true]) {
  test(`Send now during a turn lets the other held replies go when the agent ${steer ? 'can' : 'cannot'} be steered`, { timeout: 10_000 }, async (t) => {
    const { client, session, said, queue, live } = await setUp(t, false, new FakeRuntime({ capabilities: { steer } }))
    const refuse = await sendUntilRefused(t, client, live(), session)
    const first = await queue('B')
    await queue('C')
    await refuse()
    await client.call('turn/send', { ...at(session), input: words('sent again') })
    await client.call('turn/queue/now', { ...at(session), id: first.queuedId! })
    await settle(() => queueOf(client)?.messages.length === 1, 'B to leave the queue')
    assert.equal(live().steers.length, steer ? 1 : 0)
    live().finish()
    await saidAre(said, ['sent again', ...(steer ? [] : ['B']), 'C'])
  })
}

test('Send now lets the other held replies go after an older reply’s turn failed', { timeout: 10_000 }, async (t) => {
  const { client, session, said, queue, live } = await setUp(t)
  await queue('the first turn')
  await queue('older reply')
  const refuse = await sendUntilRefused(t, client, live(), session)
  const first = await queue('B')
  await queue('C')
  live().finish()
  await refuse()
  await settle(() => said().length === 2, 'the older reply')
  live().fail('You have hit your usage limit.')
  await idle()
  await client.call('turn/queue/now', { ...at(session), id: first.queuedId! })
  live().finish()
  await saidAre(said, ['the first turn', 'older reply', 'B', 'C'])
})

test('a reply scheduled while the conversation reopens for a refused message is held', { timeout: 10_000 }, async (t) => {
  const { harness, client, session, said, queue, record } = await setUp(t)
  await client.call('session/close', at(session))
  await settle(() => record().live === null, 'the conversation closed')
  const reopening = gate(), reopen = gate()
  const resume = harness.runtime.resumeSession.bind(harness.runtime)
  harness.runtime.resumeSession = async (...args) => {
    reopening.open()
    await reopen.ready
    const live = await resume(...args) as FakeSession
    live.sendFailure = Object.assign(new Error(refusal), { rpcCode: -32600 })
    return live
  }
  const direct = assert.rejects(client.call('turn/send', { ...at(session), input: words('direct message') }), /would not take it/)
  await reopening.ready
  await queue('scheduled meanwhile', Date.now() + HOUR)
  reopen.open()
  await direct
  t.mock.timers.tick(HOUR)
  await idle()
  assert.deepEqual(said(), [])
  assert.deepEqual(shown(client), ['paused', refusal, ['scheduled meanwhile']])
})

test('a due reply goes past a held one ahead of it', { timeout: 10_000 }, async (t) => {
  const { client, session, said, queue, live } = await setUp(t)
  const refuse = await sendUntilRefused(t, client, live(), session)
  await queue('words behind it')
  await refuse()
  await queue('scheduled after it', Date.now() + HOUR)
  t.mock.timers.tick(HOUR)
  await settle(() => said().length > 0, 'the due reply goes')
  await saidAre(said, ['scheduled after it'])
  assert.deepEqual(shown(client), ['paused', refusal, ['words behind it']])
})

test('a late refusal holds only what came before the next message', { timeout: 10_000 }, async (t) => {
  const { client, session, said, queue, live } = await setUp(t)
  const refuse = await sendUntilRefused(t, client, live(), session)
  await queue('behind message 1')
  await client.call('turn/send', { ...at(session), input: words('message 2') })
  await queue('behind message 2')
  await refuse()
  live().finish()
  await saidAre(said, ['message 2', 'behind message 2'])
  assert.deepEqual(shown(client), ['paused', refusal, ['behind message 1']])
})

test('a refusal without words still holds what is behind it', { timeout: 10_000 }, async (t) => {
  const { client, session, said, queue, live } = await setUp(t)
  const refuse = await sendUntilRefused(t, client, live(), session, '')
  await queue('words behind it')
  await refuse()
  await idle()
  assert.deepEqual(said(), [])
  assert.equal(queueOf(client)?.status, 'paused')
  assert.ok(queueOf(client)?.reason)
})

test('Send now on a queue shown as held by a refusal sends that reply, and the rest follow', { timeout: 10_000 }, async (t) => {
  const { client, session, said, queue, live } = await setUp(t)
  const refuse = await sendUntilRefused(t, client, live(), session)
  await queue('first behind it')
  const second = await queue('second behind it')
  await refuse()
  await settle(() => queueOf(client)?.status === 'paused', 'the held queue')
  await queue('typed while held')
  await idle()
  assert.deepEqual(said(), [], 'words typed behind held ones do not overtake them')
  await client.call('turn/queue/now', { ...at(session), id: second.queuedId! })
  for (let turn = 0; turn < 3; turn += 1) { live().finish(); await idle() }
  assert.deepEqual(said(), ['second behind it', 'first behind it', 'typed while held'])
})

test('the alarm looks at the clock at least once a minute, however far ahead the time', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  let rang = 0
  const alarm = new SendLaterAlarm(() => { rang += 1 })
  alarm.arm([3 * HOUR])
  assert.equal(alarm.at, 3 * HOUR)
  t.mock.timers.tick(SEND_LATER_CHECK_MS - 1)
  assert.equal(rang, 0)
  t.mock.timers.tick(1)
  assert.equal(rang, 1)
})

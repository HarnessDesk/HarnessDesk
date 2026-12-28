import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { sessionId, splitContext, type Session, type SessionQueue, type UserContent } from '@harnessdesk/protocol'

import { SEND_LATER_CHECK_MS, SendLaterAlarm } from '../src/send-later.js'
import { FAKE_RUNTIME_ID, type FakeSession } from './fixtures/fake-runtime.js'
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

/**
 * `wallClock` keeps the timers' clock apart from the date, as a computer that
 * sleeps does: its timers stand still while the wall clock moves on.
 */
const setUp = async (t: TestContext, wallClock = false) => {
  const harness = await start()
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
  await idle()
  assert.deepEqual(said(), ['busy now'], 'not into the running turn')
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

test('the queue lives in memory: a timed message does not survive a host restart', async (t) => {
  const first = await start()
  const client = await Client.connect(first.server)
  const session = (await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } })) as Session
  await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'while closed' }], sendAt: Date.now() + 60_000,
  })
  assert.notEqual(first.host.sendLaterAt, null)
  client.close()
  await halt(first)
  assert.equal(first.host.sendLaterAt, null, 'a stopped host keeps no alarm')

  const second = await start({}, first.stateDir)
  t.after(() => stop(second))
  assert.deepEqual(second.host.registry.queues(), [])
  assert.equal(second.host.sendLaterAt, null)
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
  await idle()
  assert.deepEqual(said(), ['first'], 'a held queue waits, timed or not')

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

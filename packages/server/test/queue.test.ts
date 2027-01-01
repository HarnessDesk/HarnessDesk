import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { approvalId, sessionId, splitContext, turnId, type Session, type SessionQueue, type UserContent } from '@harnessdesk/protocol'

import { QUEUE_LIMIT } from '../src/registry.js'
import { FAKE_RUNTIME_ID, FakeRuntime, type FakeSession } from './fixtures/fake-runtime.js'
import { Client, start, stop } from './fixtures/harness.js'
import { WORK } from './fixtures/work-folder.js'

/**
 * Typing while the agent works.
 *
 * The behaviour these hold is the one the feature exists for: **a message the
 * user typed is never lost**. Not when the agent cannot take input mid-turn,
 * not when the turn fails, not when the window reloads. Every test below is
 * one way that used to be false.
 */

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

/** A session with a turn already running, which is the state this is all about. */
const busySession = async (
  client: Client,
  harness: Awaited<ReturnType<typeof start>>,
): Promise<{ session: Session; live: FakeSession }> => {
  const session = (await client.call('session/create', {
    runtime: FAKE_RUNTIME_ID,
    options: { cwd: WORK },
  })) as Session
  await client.call('turn/send', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'the first thing' }],
  })
  await client.until(() => client.events.some((event) => event.type === 'turn/started'))
  return { session, live: harness.runtime.sessions.get(session.id) as FakeSession }
}

test('what waits behind a message the agent refuses is held with the reason, not left waiting for a turn', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  live.finish()
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  await client.until(() => record.session.status.type === 'idle')
  let refuse = () => {}
  const asked = new Promise<void>((reached) => {
    t.mock.method(live, 'send', () => new Promise((_done, fail) => {
      refuse = () => fail(Object.assign(new Error('The agent would not take it.'), { rpcCode: -32600 }))
      reached()
    }), { times: 1 })
  })
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const first = assert.rejects(client.call('turn/send', { ...at, input: [{ type: 'text', text: 'first' }] }), /would not take it/)
  await asked
  assert.equal((await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'and this' }] }) as { sent: boolean }).sent, false)
  refuse()
  await first
  await client.until(() => queueOf(client)?.status === 'paused')
  assert.deepEqual([queueOf(client)?.reason, queueOf(client)?.messages.map(text)], ['The agent would not take it.', ['and this']])
})

test('a message typed mid-turn waits, and goes out when the turn ends', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)

  const result = (await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'and then run the tests' }],
  })) as { queuedId: string | null; sent: boolean }
  assert.equal(result.sent, false)
  assert.ok(result.queuedId)

  await client.until(() => queueOf(client)?.messages.length === 1)
  assert.equal(queueOf(client)?.status, 'waiting')

  live.finish()
  await client.until(() => queueOf(client)?.messages.length === 0)
  await assert.rejects(client.call('turn/queue/update', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    id: result.queuedId!,
    input: [{ type: 'text', text: 'too late' }],
  }), /no longer waiting/i)

  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))
  const prompts = record!.session.turns.flatMap((turn) =>
    turn.items.filter((item) => item.type === 'userMessage'),
  )
  // The person's words, whole: a context envelope riding on a turn would
  // only obscure what this is measuring.
  assert.deepEqual(
    prompts.map((item) =>
      splitContext(item.type === 'userMessage' && item.content[0]?.type === 'text' ? item.content[0].text : '').text,
    ),
    ['the first thing', 'and then run the tests'],
  )
})

test('several messages go out one turn at a time, in the order they were typed', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)

  for (const line of ['second', 'third', 'fourth']) {
    await client.call('turn/queue', {
      runtime: FAKE_RUNTIME_ID,
      sessionId: session.id,
      input: [{ type: 'text', text: line }],
    })
  }
  await client.until(() => queueOf(client)?.messages.length === 3)

  // Each finish releases exactly one: merging two of the user's messages into
  // one turn would put words in their mouth.
  live.finish()
  await client.until(() => queueOf(client)?.messages.length === 2)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['third', 'fourth'])

  live.finish()
  await client.until(() => queueOf(client)?.messages.length === 1)
  live.finish()
  await client.until(() => queueOf(client)?.messages.length === 0)

  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))
  assert.equal(record!.session.turns.length, 4)
})

test('a turn that was stopped holds the queue rather than firing it', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)

  await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'still waiting' }],
  })
  await client.until(() => queueOf(client)?.messages.length === 1)

  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')
  assert.equal(queueOf(client)?.messages.length, 1)
  assert.match(queueOf(client)?.reason ?? '', /stopped/i)

  // Nothing new ran: pressing Stop must not become "send the next thing".
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))
  assert.equal(record!.session.turns.length, 1)

  // And the way out is one call, with the message intact.
  await client.call('turn/queue/flush', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await client.until(() => queueOf(client)?.messages.length === 0)
  assert.equal(
    harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!.session.turns.length,
    2,
  )
})

test('a turn that failed holds the queue and repeats the backend\'s reason', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)

  await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'the follow-up' }],
  })
  await client.until(() => queueOf(client)?.messages.length === 1)

  // The case this rule is for: sending the rest of the queue into a limit
  // would fail every one of them and spend the retries doing it.
  live.fail('You have hit your usage limit.')
  await client.until(() => queueOf(client)?.status === 'paused')
  assert.equal(queueOf(client)?.reason, 'You have hit your usage limit.')
  assert.equal(
    harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!.session.turns.length,
    1,
  )
})

test('Dismiss publishes the held queue and explains why a newly due reply stays waiting', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const session = await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } }) as Session
  const target = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const record = harness.host.registry.get(target.runtime, target.sessionId)!
  const now = Date.now(), sendAt = now + 60_000
  t.mock.timers.enable({ apis: ['Date'], now })
  await client.call('turn/queue', { ...target, sendAt, input: [{ type: 'text', text: 'Send the report' }] })
  assert.equal(queueOf(client)?.messages[0]?.sendAt, sendAt)
  harness.host.registry.pauseQueue(record, 'Delivery could not be confirmed.', { afterUnconfirmedSend: true })
  const held = record.queue
  assert.equal(held.unconfirmedSend, true)

  t.mock.timers.setTime(sendAt)
  client.events.length = 0
  await assert.rejects(client.call('turn/queue/clear', { ...target, onlyUnconfirmed: true }), /reply is due and is still waiting/i)
  assert.deepEqual(queueOf(client), JSON.parse(JSON.stringify(held)))
  assert.equal(record.queue, held)
  assert.equal(record.session.turns.length, 0)
})

test('a queued message can be dropped, reordered, and thrown away wholesale', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)

  const ids: string[] = []
  for (const line of ['a', 'b', 'c']) {
    const result = (await client.call('turn/queue', {
      runtime: FAKE_RUNTIME_ID,
      sessionId: session.id,
      input: [{ type: 'text', text: line }],
    })) as { queuedId: string }
    ids.push(result.queuedId)
  }
  await client.until(() => queueOf(client)?.messages.length === 3)

  await client.call('turn/queue/move', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    id: ids[2],
    to: 0,
  })
  await client.until(() => queueOf(client)?.messages[0] !== undefined && text(queueOf(client)!.messages[0]!) === 'c')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['c', 'a', 'b'])

  await client.call('turn/queue/cancel', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    id: ids[0],
  })
  await client.until(() => queueOf(client)?.messages.length === 2)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['c', 'b'])

  // A second cancel of the same id is not an error: it already left.
  await client.call('turn/queue/cancel', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    id: ids[0],
  })

  await client.call('turn/queue/clear', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await client.until(() => queueOf(client)?.messages.length === 0)
})

test('editing replaces one queued input in place and emits one queue event', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const secondWindow = await Client.connect(harness.server)
  t.after(() => secondWindow.close())
  const { session } = await busySession(client, harness)
  const inputs: UserContent[][] = [
    [{ type: 'text', text: 'first' }],
    [{ type: 'text', text: 'middle' }, { type: 'mention', name: 'a.ts', path: '/w/a.ts' }],
    [{ type: 'text', text: 'last' }],
  ]
  const ids: string[] = []
  for (const input of inputs) {
    ids.push((await client.call('turn/queue', {
      runtime: FAKE_RUNTIME_ID, sessionId: session.id, input,
    }) as { queuedId: string }).queuedId)
  }
  await client.until(() => queueOf(client)?.messages.length === 3)
  await secondWindow.until(() => secondWindow.notifications.some((notification) =>
    'method' in notification && notification.method === 'sync',
  ))
  await secondWindow.until(() => queueOf(secondWindow)?.messages.length === 3)
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  // A paused queue retains its held state through an edit during a running turn.
  harness.host.registry.pauseQueue(record, 'The turn stopped.')
  const before = record.queue.messages[1]!
  const eventsBefore = client.events.filter((event) => event.type === 'session/queue').length
  const secondEventsBefore = secondWindow.events.filter((event) => event.type === 'session/queue').length
  const replacement: UserContent[] = [
    { type: 'text', text: 'revised middle' },
    { type: 'mention', name: 'b.ts', path: '/w/b.ts' },
  ]
  await client.call('turn/queue/update', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: ids[1]!, input: replacement,
  })
  await client.until(() => text(queueOf(client)!.messages[1]!) === 'revised middle')
  await secondWindow.until(() => text(queueOf(secondWindow)!.messages[1]!) === 'revised middle')
  const after = record.queue.messages[1]!
  assert.equal(after.id, before.id)
  assert.equal(after.queuedAt, before.queuedAt)
  assert.equal(after.state, before.state)
  assert.deepEqual(after.input.map((part) => part.type === 'text'
    ? { type: part.type, text: part.text }
    : part.type === 'mention'
      ? { type: part.type, name: part.name, path: part.path }
      : { type: part.type }), [
    { type: 'text', text: 'revised middle' },
    { type: 'mention', name: 'b.ts', path: '/w/b.ts' },
  ])
  assert.equal(record.queue.status, 'paused')
  assert.deepEqual(record.queue.messages.map(text), ['first', 'revised middle', 'last'])
  assert.equal(client.events.filter((event) => event.type === 'session/queue').length, eventsBefore + 1)
  assert.equal(secondWindow.events.filter((event) => event.type === 'session/queue').length, secondEventsBefore + 1)
})

test('editing a stale or currently sending queued id refuses without restoring it', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)
  const id = (await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'queued' }],
  }) as { queuedId: string }).queuedId
  await client.until(() => queueOf(client)?.messages.length === 1)
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  harness.host.registry.cancelQueued(record, id)
  await assert.rejects(client.call('turn/queue/update', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, id, input: [{ type: 'text', text: 'stale' }],
  }), /no longer waiting/i)
  assert.equal(record.queue.messages.some((message) => message.id === id), false)

  const sendingId = (await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'sending' }],
  }) as { queuedId: string }).queuedId
  harness.host.registry.markSending(record)
  await assert.rejects(client.call('turn/queue/update', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: sendingId, input: [{ type: 'text', text: 'too late' }],
  }), /being delivered/i)
  assert.equal(text(record.queue.messages[0]!), 'sending')
})

test('the host queue registry refuses empty content and never stores an empty message', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)
  const id = (await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'keep this' }],
  }) as { queuedId: string }).queuedId
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  assert.throws(() => harness.host.registry.updateQueued(record, id, []), /empty/i)
  assert.throws(() => harness.host.registry.enqueue(record, 'empty', []), /at least one/i)

  for (const text of ['', '   ', '\n\t']) {
    const input = [{ type: 'text' as const, text }]
    assert.throws(() => harness.host.registry.updateQueued(record, id, input), /empty/i)
    assert.throws(() => harness.host.registry.enqueue(record, `empty-${text.length}`, input), /empty/i)
  }

  harness.host.registry.enqueue(record, 'attachment-only', [
    { type: 'mention', name: 'plan.md', path: '/w/plan.md' },
  ])
  assert.equal(record.queue.messages.some((message) => message.input.length === 0), false)
})

test('queueing on an idle conversation sends at once', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())

  const session = (await client.call('session/create', {
    runtime: FAKE_RUNTIME_ID,
    options: { cwd: WORK },
  })) as Session
  const result = (await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'go' }],
  })) as { queuedId: string | null; sent: boolean }

  // Otherwise the message would sit waiting for a turn that never starts.
  assert.deepEqual(result, { queuedId: null, sent: true })
  await client.until(() => client.events.some((event) => event.type === 'turn/started'))
})

test('the queue survives the window closing and reopening', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))

  const first = await Client.connect(harness.server)
  const { session } = await busySession(first, harness)
  await first.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'do not lose me' }],
  })
  await first.until(() => queueOf(first)?.messages.length === 1)
  first.close()
  await new Promise((resolve) => setTimeout(resolve, 50))

  const second = await Client.connect(harness.server)
  t.after(() => second.close())
  await second.until(() => second.notifications.some((m) => 'method' in m && m.method === 'sync'))
  const sync = second.notifications.find((m) => 'method' in m && m.method === 'sync')
  assert.ok(sync && 'method' in sync && sync.method === 'sync')
  assert.equal(sync.params.queues.length, 1)
  assert.equal(text(sync.params.queues[0]!.queue.messages[0]!), 'do not lose me')
})

test('a full queue is refused out loud rather than swallowing the message', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)

  for (let index = 0; index < QUEUE_LIMIT; index += 1) {
    await client.call('turn/queue', {
      runtime: FAKE_RUNTIME_ID,
      sessionId: session.id,
      input: [{ type: 'text', text: `message ${index}` }],
    })
  }
  await assert.rejects(
    client.call('turn/queue', {
      runtime: FAKE_RUNTIME_ID,
      sessionId: session.id,
      input: [{ type: 'text', text: 'one too many' }],
    }),
    /already waiting/,
  )
  assert.equal(queueOf(client)?.messages.length, QUEUE_LIMIT)
})

test('flushing is refused while a turn is running, and says what to do instead', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)

  await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'later' }],
  })
  await assert.rejects(
    client.call('turn/queue/flush', { runtime: FAKE_RUNTIME_ID, sessionId: session.id }),
    /still running/,
  )
})

test('“send this when it is back” sends it when it is back', async (t) => {
  // The queue is held when the agent goes down, and the way back is the
  // button on the held queue. Before this, pressing it re-paused with the
  // same sentence forever: the drain found no live handle and gave up,
  // although the agent it was waiting for had already returned.
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)

  await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'say this when you can' }],
  })
  await client.until(() => queueOf(client)?.messages.length === 1)

  harness.runtime.setHealth({ state: 'unavailable', reason: 'unknown', message: 'restarting' })
  await client.until(() => queueOf(client)?.status === 'paused')
  harness.runtime.setHealth({ state: 'ready' })

  await client.call('turn/queue/flush', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await client.until(() => queueOf(client)?.messages.length === 0)
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))
  assert.equal(record?.queue.status, 'waiting', 'the hold is over, not renewed')
  assert.ok(record?.live, 'and the conversation is attached again')
})

test('two drains racing for one queue send the message once', async (t) => {
  // The drain lock used to go on only after the wait for a live
  // conversation, so two triggers in the same breath — say a double-pressed
  // flush — both passed the "already draining" check and the same message
  // went to the agent twice.
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)

  await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'exactly once' }],
  })
  await client.until(() => queueOf(client)?.messages.length === 1)

  // Down and back: the reopening is the await the two drains race across.
  harness.runtime.setHealth({ state: 'unavailable', reason: 'unknown', message: 'restarting' })
  await client.until(() => queueOf(client)?.status === 'paused')
  harness.runtime.setHealth({ state: 'ready' })

  // The loser of the race may be told the turn already runs; what matters is
  // below — how many times the agent was handed the message.
  const flush = (): Promise<unknown> =>
    client.call('turn/queue/flush', { runtime: FAKE_RUNTIME_ID, sessionId: session.id }).catch(() => null)
  await Promise.all([flush(), flush()])
  await client.until(() => queueOf(client)?.messages.length === 0)
  // A beat for a straggling duplicate to land before it is counted absent.
  await new Promise((resolve) => setTimeout(resolve, 50))

  const sends = client.events.filter(
    (event) =>
      event.type === 'item/started' &&
      event.item.type === 'userMessage' &&
      event.item.content.some((part) => part.type === 'text' && part.text === 'exactly once'),
  )
  assert.equal(sends.length, 1, 'the queued message went out exactly once')
})

test('the agent going down holds the queue instead of dropping it', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)

  await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'survive the crash' }],
  })
  await client.until(() => queueOf(client)?.messages.length === 1)

  harness.runtime.setHealth({ state: 'unavailable', reason: 'crashed', message: 'gone' })
  await client.until(() => client.notifications.some((m) => 'method' in m && m.method === 'runtime/healthChanged'))

  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))
  assert.equal(record!.queue.messages.length, 1)
  assert.equal(record!.queue.status, 'paused')
})

test('turn/queue does not send two immediate turns when send resolves before turn/started arrives (#424)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())

  const session = (await client.call('session/create', {
    runtime: FAKE_RUNTIME_ID,
    options: { cwd: WORK },
  })) as Session

  const live = harness.runtime.sessions.get(session.id) as FakeSession
  // Delay turn/started event until after send() has resolved
  const originalSend = live.send.bind(live)
  live.send = async (input) => {
    const turn = ++(live as unknown as { _turnCounter: number })._turnCounter || 1
    ;(live as unknown as { _turnCounter: number })._turnCounter = turn
    const id = ('fake-turn-' + turn) as any
    const first = input[0]
    setTimeout(() => {
      harness.runtime.emit({
        type: 'turn/started',
        sessionId: live.id,
        turn: { id, items: [], status: 'inProgress' },
      })
      harness.runtime.emit({
        type: 'item/started',
        sessionId: live.id,
        turnId: id,
        item: { id: ('u-' + turn) as any, type: 'userMessage', content: [...input] },
      })
      harness.runtime.emit({
        type: 'item/started',
        sessionId: live.id,
        turnId: id,
        item: { id: ('a-' + turn) as any, type: 'assistantMessage', text: '' },
      })
      harness.runtime.emit({
        type: 'item/delta',
        sessionId: live.id,
        turnId: id,
        itemId: ('a-' + turn) as any,
        delta: {
          kind: 'assistantText',
          text: first?.type === 'text' ? `echo: ${first.text}` : 'echo',
        },
      })
    }, 25)
    return id
  }

  const firstCall = (await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'first' }],
  })) as { queuedId: string | null; sent: boolean }

  const secondCall = (await client.call('turn/queue', {
    runtime: FAKE_RUNTIME_ID,
    sessionId: session.id,
    input: [{ type: 'text', text: 'second' }],
  })) as { queuedId: string | null; sent: boolean }

  assert.deepEqual(firstCall, { queuedId: null, sent: true })
  assert.equal(secondCall.sent, false, 'second call is queued, not sent immediately')
  assert.ok(secondCall.queuedId, 'second call received a queuedId')
})

const prompts = (harness: Awaited<ReturnType<typeof start>>, id: string): string[] =>
  harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(id))!.session.turns.flatMap((turn) =>
    turn.items.flatMap((item) =>
      item.type === 'userMessage' && item.content[0]?.type === 'text' ? [splitContext(item.content[0].text).text] : []))

const queueTwo = async (client: Client, id: string): Promise<string[]> => {
  const ids: string[] = []
  for (const line of ['second', 'third']) {
    const result = (await client.call('turn/queue', {
      runtime: FAKE_RUNTIME_ID, sessionId: id, input: [{ type: 'text', text: line }],
    })) as { queuedId: string | null }
    ids.push(result.queuedId!)
  }
  await client.until(() => queueOf(client)?.messages.length === 2)
  return ids
}

test('“Send now” on a waiting message adds it to the running turn where the agent can take it', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)
  const [, third] = await queueTwo(client, session.id)

  await client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: third! })
  await client.until(() => queueOf(client)?.messages.length === 1)
  // Picked out of order, taken into this turn, and the rest still waits for it to end.
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second'])
  assert.equal(queueOf(client)?.status, 'waiting')
  assert.ok(client.events.some((event) => event.type === 'item/delta' && event.delta.kind === 'assistantText' && event.delta.text === ' +third'))
  assert.equal(harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!.session.turns.length, 1)
})

test('a Stop holds a waiting message when “Send now” can no longer add it to the turn', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const [, third] = await queueTwo(client, session.id)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  let refuse: (error: Error) => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.steer = () => new Promise<void>((_, reject) => { refuse = reject; resolve() })
  })

  const sending = client.call('turn/queue/now', { ...at, id: third! }).catch(() => null)
  await reached
  await client.call('turn/interrupt', at)
  await client.until(() => queueOf(client)?.status === 'paused')
  refuse(new Error('No active turn.'))
  await sending

  assert.equal(queueOf(client)?.status, 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('“Send now” on an agent that cannot be steered stops the turn and sends that message next', async (t) => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)
  const [, third] = await queueTwo(client, session.id)

  await client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: third! })
  await client.until(() => prompts(harness, session.id).length === 2)
  // The stop was the person's way of making room, so it does not hold the queue.
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'third'])
  await client.until(() => queueOf(client)?.messages.length === 1)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second'])
  assert.equal(queueOf(client)?.status, 'waiting')
})

test('a refused steer leaves a timed reply queued when the turn ends before the refusal arrives', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'second' }] })
  const sendAt = Date.now() + 60_000
  const { queuedId } = await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'later' }], sendAt }) as { queuedId: string }
  let refuse: (error: Error) => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.steer = () => new Promise<void>((_, reject) => { refuse = reject; resolve() })
  })
  const sending = assert.rejects(client.call('turn/queue/now', { ...at, id: queuedId }), /The agent refused/)
  await reached
  await live.interrupt()
  refuse(Object.assign(new Error('The agent refused.'), { rpcCode: -32602 }))
  await sending

  assert.equal(queueOf(client)?.status, 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(message => [text(message), message.sendAt]), [['second', undefined], ['later', sendAt]])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('a “Send now” the agent refuses holds the reply that came after it in sight, with the reason', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  live.finish()
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  await client.until(() => client.events.some(event => event.type === 'turn/completed'))
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const sendAt = Date.now() + 60_000
  const { queuedId } = await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'later' }], sendAt }) as { queuedId: string }
  let refuse: (error: Error) => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.send = () => new Promise((_, reject) => { refuse = reject; resolve() })
  })
  const sending = client.call('turn/queue/now', { ...at, id: queuedId }).catch(() => null)
  await reached
  await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'after it' }] })
  refuse(Object.assign(new Error('The agent refused.'), { rpcCode: -32602 }))
  await sending
  await client.until(() => queueOf(client)?.status === 'paused')
  assert.match(queueOf(client)?.reason ?? '', /The agent refused/)
  assert.deepEqual(record.queue.messages.map(message => [text(message), message.sendAt, message.state]), [['later', sendAt, 'queued'], ['after it', undefined, 'queued']])
})

for (const steer of [false, true]) {
  test(`a refused “Send now” preserves waiting replies when the agent refuses to ${steer ? 'steer' : 'stop'}`, async (t) => {
    const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer } }))
    t.after(() => stop(harness))
    const client = await Client.connect(harness.server)
    t.after(() => client.close())
    const { session, live } = await busySession(client, harness)
    const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
    const [, third] = await queueTwo(client, session.id)
    if (!steer) {
      await live.interrupt()
      await client.until(() => queueOf(client)?.status === 'paused')
      await client.call('turn/send', { ...at, input: [{ type: 'text', text: 'a separate turn' }] })
    }
    const timed = await client.call('turn/queue', {
      ...at, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 60_000,
    }) as { queuedId: string }
    const before = queueOf(client)
    assert.equal(before?.status, steer ? 'waiting' : 'paused')
    assert.equal(before?.messages.length, 3)
    const refuse = async () => { throw Object.assign(new Error('The agent refused.'), { rpcCode: -32602 }) }
    if (steer) live.steer = refuse
    else live.interrupt = refuse
    for (const id of [timed.queuedId, third!]) {
      await assert.rejects(client.call('turn/queue/now', { ...at, id }), /The agent refused/)
      assert.deepEqual(queueOf(client), before)
    }
    if (!steer) {
      live.finish()
      await client.until(() => client.events.some(event => event.type === 'turn/completed' && event.turn.status === 'completed'))
      assert.deepEqual(prompts(harness, session.id), ['the first thing', 'a separate turn'])
    }
  })
}

test('a Stop pressed after “Send now” holds the queue though the agent ends the turn cleanly', async (t) => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const [, third] = await queueTwo(client, session.id)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  // The agent takes the stop and winds the turn down in its own time.
  live.interrupt = async () => {}
  await client.call('turn/queue/now', { ...at, id: third! })
  await client.call('turn/interrupt', at)
  live.finish()
  await client.until(() => client.events.some(event => event.type === 'turn/completed' && event.turn.status === 'completed'))

  await client.until(() => queueOf(client)?.status === 'paused')
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
})

test('a Stop pressed while a waiting message is being delivered puts it back, held', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  let admit = (): void => {}
  const reached = new Promise<void>(resolve => {
    harness.host.registry.enqueue(record, 'checked', [{ type: 'text', text: 'second' }], undefined,
      () => new Promise<void>(done => { admit = done; resolve() }))
  })
  await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'third' }] })

  live.finish()
  await reached
  await client.call('turn/interrupt', at).catch(() => null)
  admit()
  await client.until(() => queueOf(client)?.status === 'paused' && queueOf(client)?.messages.every(message => message.state === 'queued') === true)
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
})

test('stopping a task holds a waiting message that “Send now” was adding to it', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  Object.assign(harness.runtime.info, { briefModes: { write: { settings: [], how: 'Asks first' } } })
  const cwd = await mkdtemp(join(tmpdir(), 'queue-brief-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const { run, sessionId: id } = await client.call('brief/start', { brief: 'the first thing', cwd, seat: { runtime: FAKE_RUNTIME_ID } }) as { run: string; sessionId: string }
  const live = harness.runtime.sessions.get(id) as FakeSession
  const [, third] = await queueTwo(client, id)
  const started = prompts(harness, id)
  let refuse: (error: Error) => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.steer = () => new Promise<void>((_, reject) => { refuse = reject; resolve() })
  })

  const sending = client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: id, id: third! }).catch(() => null)
  await reached
  assert.equal('nothingStopped' in (await client.call('brief/stop', { run }) as object), false)
  refuse(new Error('No active turn.'))
  await sending
  assert.equal(queueOf(client)?.status, 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.deepEqual(prompts(harness, id), started)
  assert.equal((await client.call('brief/stop', { run }) as { nothingStopped?: true }).nothingStopped, true, 'its turn is over, so a second stop has nothing to end')
})

for (const how of ['turn/queue/cancel', 'turn/queue/clear'] as const) test(`a message taken back on its way into the turn never reaches the agent (${how})`, async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const [second] = await queueTwo(client, session.id)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  // The folder is looked at before it goes; taken back in that moment.
  const sending = harness.host.call('turn/queue/now', { ...at, id: second! } as never)
  assert.equal(record.queue.messages[0]?.state, 'sending', 'it is on its way')
  await harness.host.call(how, { ...at, ...(how === 'turn/queue/cancel' ? { id: second! } : {}) } as never)
  await sending
  assert.equal(live.steers.length, 0)
  assert.deepEqual(record.queue.messages.map(text), how === 'turn/queue/cancel' ? ['third'] : [])
})

test('a message Send now was pressed for goes as it stood: no edit reaches it while the turn stops', async (t) => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const [second, third] = await queueTwo(client, session.id)
  const interrupt = live.interrupt.bind(live)
  let go = (): void => {}
  const asked = new Promise<void>(resolve => {
    live.interrupt = async () => { await new Promise<void>(done => { go = done; resolve() }); await interrupt() }
  })
  const sending = client.call('turn/queue/now', { ...at, id: second! })
  await asked
  await assert.rejects(client.call('turn/queue/update', { ...at, id: second!, input: [{ type: 'text', text: 'something else' }] }), /being delivered and can no longer be updated/)
  await client.call('turn/queue/update', { ...at, id: third!, input: [{ type: 'text', text: 'third, changed' }] })
  go()
  await sending
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'second'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['third, changed'])
})

test('a second Send now cannot replace one waiting for the turn to end', async (t) => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const [second, third] = await queueTwo(client, session.id)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const end = live.interrupt.bind(live)
  live.interrupt = async () => {}
  await client.call('turn/queue/now', { ...at, id: third! })
  live.interrupt = async () => assert.fail('The second request cannot interrupt again')
  await assert.rejects(client.call('turn/queue/now', { ...at, id: second! }), /another Send now/i)

  await end()
  await client.until(() => prompts(harness, session.id).length === 2 && queueOf(client)?.messages.length === 1)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'third'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second'])
  assert.equal(queueOf(client)?.status, 'waiting')
})

test('Send now keeps ownership while an interrupt receipt trails the end of the turn', async t => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const [first, second] = await queueTwo(client, session.id)
  const interrupt = live.interrupt.bind(live)
  let receipt = (): void => {}
  const ended = new Promise<void>((resolve, reject) => {
    live.interrupt = async () => {
      await interrupt().catch(reject)
      await new Promise<void>(done => { receipt = done; resolve() })
    }
  })
  const sending = client.call('turn/queue/now', { ...at, id: first! })
  await ended
  try {
    await assert.rejects(client.call('turn/queue/now', { ...at, id: second! }), /another Send now/i)
  } finally {
    receipt()
    await sending
  }
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'second'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['third'])
})

test('a “Send now” that cannot be delivered on an idle conversation goes back to its place and time', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'second' }] })
  const sendAt = Date.now() + 60_000
  const { queuedId } = await client.call('turn/queue', {
    ...at, input: [{ type: 'text', text: 'later' }], sendAt,
  }) as { queuedId: string }
  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')
  const before = queueOf(client)
  live.sendFailure = Object.assign(new Error('The agent refused.'), { rpcCode: -32602 })

  await client.call('turn/queue/now', { ...at, id: queuedId })
  assert.deepEqual(queueOf(client), before)
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('an unconfirmed Send now does not get replayed when that turn ends', async t => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  live.finish()
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  harness.host.registry.enqueue(record, 'now', [{ type: 'text', text: 'Send just once' }])
  const send = live.send.bind(live)
  live.send = async (input, options) => {
    live.send = send
    await send(input, options)
    throw new Error('The acceptance was lost.')
  }
  await client.call('turn/queue/now', { ...at, id: 'now' })
  live.finish()
  await client.until(() => client.events.filter(event => event.type === 'turn/completed').length === 2)
  assert.equal(queueOf(client)?.status, 'paused')
  assert.equal(queueOf(client)?.unconfirmedSend, true)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'Send just once'])

  const { queuedId: other } = await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'Try a different reply' }] }) as { queuedId: string }
  await client.call('turn/queue/now', { ...at, id: other })
  live.finish()
  await client.until(() => client.events.filter(event => event.type === 'turn/completed').length === 3)
  assert.equal(queueOf(client)?.unconfirmedSend, true)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['Send just once'])
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'Send just once', 'Try a different reply'])
})

test('Stop can interrupt a queued reply whose turn starts before its receipt', async t => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await queueTwo(client, session.id)

  const send = live.send.bind(live)
  let accept = (): void => {}
  const started = new Promise<void>(resolve => {
    live.send = async (...args) => {
      const turn = await send(...args)
      await new Promise<void>(done => { accept = done; resolve() })
      return turn
    }
  })
  live.finish()
  await started
  try {
    await client.call('turn/interrupt', address)
    assert.equal(live.busy, false)
  } finally { accept() }
  await client.until(() => queueOf(client)?.messages.length === 1)
  assert.equal(queueOf(client)?.status, 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['third'])
})

test('the send deadline drains replies already waiting when an accepted turn is never reported', async t => {
  const harness = await start({ sendAcceptDeadlineMs: 300 })
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)

  const send = live.send.bind(live)
  live.send = async () => {
    live.send = send
    return turnId('never-reported')
  }
  live.finish()
  await client.until(() => queueOf(client)?.messages.length === 0, 2_000, 'the tail to drain without another action')
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'third'])
})

test('the send deadline releases an unreported turn without draining held replies', async t => {
  const harness = await start({ sendAcceptDeadlineMs: 300 })
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const address = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  await client.call('turn/queue', { ...address, input: [{ type: 'text', text: 'taken in silence' }] })
  await client.call('turn/queue', { ...address, input: [{ type: 'text', text: 'and on' }] })

  let taken = 0
  const send = live.send.bind(live)
  live.send = async () => { taken += 1; return turnId('never-reported') }
  live.finish()
  await client.until(() => taken === 1 && queueOf(client)?.messages.length === 1)
  live.send = send
  await assert.rejects(client.call('turn/interrupt', address), /still starting/)

  await new Promise(resolve => setTimeout(resolve, 400))
  assert.equal(queueOf(client)?.status, 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['and on'])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
  await client.call('turn/queue/flush', address)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'and on'])
})

test('Send now keeps its choice while reopening a conversation', async t => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const timed = async (line: string) => (await client.call('turn/queue', {
    ...at, input: [{ type: 'text', text: line }], sendAt: Date.now() + 60_000,
  }) as { queuedId: string }).queuedId
  const first = await timed('First choice')
  const second = await timed('Second choice')
  live.finish()
  await client.call('session/close', at)
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  await client.until(() => !record.live)
  const resume = harness.runtime.resumeSession.bind(harness.runtime)
  let open = (): void => {}
  const reopening = new Promise<void>(resolve => {
    harness.runtime.resumeSession = async (...args) => {
      await new Promise<void>(done => { open = done; resolve() })
      return resume(...args)
    }
  })
  const sending = client.call('turn/queue/now', { ...at, id: first })
  await reopening
  try {
    await assert.rejects(client.call('turn/queue/now', { ...at, id: second }), /another Send now/i)
  } finally {
    open()
    await sending
  }
  assert.equal(prompts(harness, session.id).at(-1), 'First choice')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['Second choice'])
})

/** Holds every message on its way to the agent, as an agent that is still starting does, until `go`. */
const holdSend = (live: FakeSession): { reached: Promise<void>; go: () => void } => {
  const send = live.send.bind(live)
  let go = (): void => {}
  const reached = new Promise<void>(resolve => {
    live.send = async (...args) => {
      await new Promise<void>(done => { go = done; resolve() })
      live.send = send
      return send(...args)
    }
  })
  return { reached, go: () => go() }
}

/** What the person must never read for this: an agent's words for having no turn to add to, or to stop. */
const plainly = (error: unknown): boolean => {
  assert.equal((error as Error).message, 'A message is still on its way to the agent.')
  return true
}

for (const steer of [true, false]) for (const chat of ['new', 'reopened'] as const) {
  test(`Send now waits while the first message of a ${chat} chat has no turn yet, where the agent can${steer ? '' : 'not'} be steered`, async (t) => {
    const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer } }))
    t.after(() => stop(harness))
    const client = await Client.connect(harness.server)
    t.after(() => client.close())
    const session = (await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } })) as Session
    const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
    const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
    let live = harness.runtime.sessions.get(session.id) as FakeSession
    if (chat === 'reopened') {
      await client.call('turn/send', { ...at, input: [{ type: 'text', text: 'before' }] })
      await client.until(() => record.running.size === 1)
      live.finish()
      await client.until(() => record.session.status.type === 'idle')
      await client.call('session/close', at)
      await client.until(() => !record.live)
      // The agent gives the conversation back on a new handle, whose first send is held like any other.
      const resume = harness.runtime.resumeSession.bind(harness.runtime)
      harness.runtime.resumeSession = async (...args) => {
        const opened = await resume(...args)
        live = opened as FakeSession
        held = holdSend(live)
        return opened
      }
    }
    let held = chat === 'new' ? holdSend(live) : null
    const first = client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'first' }] })
    await client.until(() => held !== null)
    await held!.reached
    const { queuedId } = await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'second' }] }) as { queuedId: string }
    await client.until(() => queueOf(client)?.messages.length === 1)
    assert.equal(queueOf(client)?.delivering, true, 'the queue says a message is on its way, so Send now is not offered')

    await assert.rejects(client.call('turn/queue/now', { ...at, id: queuedId }), plainly)
    assert.deepEqual([queueOf(client)?.status, queueOf(client)?.messages.map(text)], ['waiting', ['second']])

    held!.go()
    await first
    await client.until(() => record.running.size === 1 && queueOf(client)?.delivering === undefined)
    // With a turn to act on, it does what it says.
    await client.call('turn/queue/now', { ...at, id: queuedId })
    await client.until(() => queueOf(client)?.messages.length === 0)
  })
}

test('Send now waits between a turn’s end and the next one’s beginning', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const [, third] = await queueTwo(client, session.id)
  assert.equal(queueOf(client)?.delivering, undefined)
  const held = holdSend(live)
  live.finish()
  await held.reached
  await client.until(() => queueOf(client)?.messages[0]?.state === 'sending')
  assert.equal(queueOf(client)?.delivering, true)

  await assert.rejects(client.call('turn/queue/now', { ...at, id: third! }), plainly)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])

  held.go()
  await client.until(() => queueOf(client)?.messages.length === 1 && queueOf(client)?.delivering === undefined)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'second'])
})

test('an agent that has no turn to add to is never quoted at the person', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const [, third] = await queueTwo(client, session.id)
  live.steer = async () => { throw new Error('Cannot steer: no turn is currently running in this session.') }
  const over = { message: 'The turn ended before it could take the message.' }
  await assert.rejects(client.call('turn/queue/now', { ...at, id: third! }), over)
  await assert.rejects(client.call('turn/steer', { ...at, input: [{ type: 'text', text: 'and this' }] }), over)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
})

test('Send now stays off for an agent that takes longer to start than a send counts as busy', async (t) => {
  const harness = await start({ sendAcceptDeadlineMs: 1_000 })
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  live.finish()
  await client.until(() => record.session.status.type === 'idle')
  await client.call('session/close', at)
  await client.until(() => !record.live)
  const resume = harness.runtime.resumeSession.bind(harness.runtime)
  let open = (): void => {}
  const starting = new Promise<void>(resolve => {
    harness.runtime.resumeSession = async (...args) => {
      await new Promise<void>(done => { open = done; resolve() })
      return resume(...args)
    }
  })
  const first = client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'first' }] })
  await starting
  try {
    const { queuedId } = await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'second' }] }) as { queuedId: string }
    // Well past the time a send counts as busy, with the agent still not there.
    await new Promise(resolve => setTimeout(resolve, 1_500))
    assert.equal(queueOf(client)?.delivering, true)
    await assert.rejects(client.call('turn/queue/now', { ...at, id: queuedId }), plainly)
    assert.deepEqual(queueOf(client)?.messages.map(text), ['second'])
  } finally {
    open()
  }
  await first
  await client.until(() => queueOf(client)?.delivering === undefined)
})

test('Send now is offered again, in the end, where the agent never answers', async (t) => {
  const harness = await start({ sendAcceptDeadlineMs: 1_000, sendOutLimitMs: 2_000 })
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const session = (await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: WORK } })) as Session
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const held = holdSend(harness.runtime.sessions.get(session.id) as FakeSession)
  const first = client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'first' }] })
  await held.reached
  try {
    await client.call('turn/queue', { ...at, input: [{ type: 'text', text: 'second' }] })
    await client.until(() => queueOf(client)?.delivering === true)
    await client.until(() => queueOf(client)?.messages.length === 1 && queueOf(client)?.delivering === undefined)
  } finally {
    held.go()
  }
  await first
})

test('Send now adds nothing to a review turn, and never quotes the agent about it', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const [, third] = await queueTwo(client, session.id)
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  harness.runtime.emit({ type: 'item/started', sessionId: session.id, turnId: [...record.running][0]!,
    item: { id: 'review-1' as never, type: 'review', phase: 'entered', review: 'uncommitted changes' } })
  let asked = 0
  live.steer = async () => { asked += 1; throw Object.assign(new Error('cannot steer a review turn'), { rpcCode: -32600 }) }
  await assert.rejects(client.call('turn/queue/now', { ...at, id: third! }), { message: 'A review is running, and takes no message until it ends.' })
  assert.equal(asked, 0)
  assert.deepEqual([queueOf(client)?.status, queueOf(client)?.messages.map(text)], ['waiting', ['second', 'third']])
})

// The composer's send button says this before the press: how many wait before it, and that nothing goes yet.
test('a message sent from the window to a held queue waits behind the others, and lets none of them go', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')

  const answer = await client.call('turn/queue', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: 'fourth' }] }) as { sent: boolean }
  assert.equal(answer.sent, false)
  await client.until(() => queueOf(client)?.messages.length === 3)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(queueOf(client)?.status, 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third', 'fourth'])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('“Send now” on a held queue sends that message first and lets the rest follow', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const [, third] = await queueTwo(client, session.id)
  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')

  await client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: third! })
  await client.until(() => prompts(harness, session.id).length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'third'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second'])
  assert.equal(queueOf(client)?.status, 'waiting')

  // A message that has already gone is not an error.
  await client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: third! })
})

test('“Send now” between a held turn’s end and the agent saying it is idle sends, never steers into nothing', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const [, third] = await queueTwo(client, session.id)
  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')
  // The turn is gone, but the status that trails it still says active.
  const record = harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!
  assert.equal(record.running.size, 0)
  record.session = { ...record.session, status: { type: 'active' } }

  await client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: third! })
  await client.until(() => prompts(harness, session.id).length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'third'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second'])
})

const REASON = 'I declined that: use the staging database'
const queueReason = (client: Client, id: string, words = REASON) => client.call('turn/queue', {
  runtime: FAKE_RUNTIME_ID, sessionId: id, input: [{ type: 'text', text: words }], afterDeny: true,
}) as Promise<{ queuedId: string | null; sent: boolean }>

test('a refusal’s reason goes next and leaves the other replies held when the agent stops', async (t) => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)

  const id = approvalId('declined-request')
  const answered = live.askApproval(id)
  const decision = { type: 'option', optionId: 'opt-1' }
  await client.call('approval/respond', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, approvalId: id, decision })
  assert.deepEqual(await answered, decision)
  const result = await queueReason(client, session.id)
  assert.equal(result.sent, false)
  await client.until(() => queueOf(client)?.messages.length === 3)
  assert.deepEqual(queueOf(client)?.messages.map(text), [REASON, 'second', 'third'])

  // The agent ends the turn on the refusal, as some do: the turn reads as stopped, and the reason still goes.
  await live.interrupt()
  await client.until(() => prompts(harness, session.id).length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON])
  await client.until(() => queueOf(client)?.messages.length === 2)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused')
  live.finish()
  await client.until(() => client.events.some(event => event.type === 'turn/completed' && event.turn.status === 'completed'))
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON])
})

test('a reason that arrives after the refusal ended the turn goes first and leaves the queue held', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')

  await queueReason(client, session.id)
  await client.until(() => prompts(harness, session.id).length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON])
  // The agent has the reason before this window hears that it left the queue.
  await client.until(() => queueOf(client)?.messages.length === 2)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused')
})

test('two refusals’ reasons that wait for the turn’s end go in order, past the replies held behind them', async (t) => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  const other = 'I declined that: not this file'
  await queueReason(client, session.id)
  await queueReason(client, session.id, other)
  await client.until(() => queueOf(client)?.messages.length === 4)
  assert.deepEqual(queueOf(client)?.messages.map(text), [REASON, other, 'second', 'third'])

  await live.interrupt()
  await client.until(() => prompts(harness, session.id).length === 2 && queueOf(client)?.messages.length === 3)
  live.finish()
  await client.until(() => prompts(harness, session.id).length === 3 && queueOf(client)?.messages.length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON, other])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused')
})

test('a refusal’s reason that arrives behind a delivery still goes once that delivery is through', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const [, third] = await queueTwo(client, session.id)
  let take = (): void => {}
  const reached = new Promise<void>(resolve => {
    live.steer = () => new Promise<void>(done => { take = done; resolve() })
  })

  const sending = client.call('turn/queue/now', { runtime: FAKE_RUNTIME_ID, sessionId: session.id, id: third! })
  await reached
  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')
  await queueReason(client, session.id)
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
  take()
  await sending
  await client.until(() => prompts(harness, session.id).length === 2 && queueOf(client)?.messages.length === 1)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second'])
  assert.equal(queueOf(client)?.status, 'paused')
})

test('a Stop pressed after a refusal’s reason still holds the queue, the reason first in it', async (t) => {
  const harness = await start({}, undefined, new FakeRuntime({ capabilities: { steer: false } }))
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)
  await queueTwo(client, session.id)
  await queueReason(client, session.id)
  await client.until(() => queueOf(client)?.messages.length === 3)

  // The agent carried on after the refusal; the person then stops it, which always holds.
  await client.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await client.until(() => queueOf(client)?.status === 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), [REASON, 'second', 'third'])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('a desktop decline receipt that arrives after Stop keeps its reason held', async t => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const ask = approvalId('deny-after-stop')
  void live.askApproval(ask)
  await client.until(() => client.events.some(event => event.type === 'approval/requested'))
  const respond = live.respondToApproval.bind(live)
  let receipt = (): void => {}
  const answered = new Promise<void>(resolve => {
    live.respondToApproval = async (id, decision) => {
      await respond(id, decision)
      await new Promise<void>(done => { receipt = done; resolve() })
    }
  })
  await queueTwo(client, session.id)
  const declining = client.call('approval/respond', { ...at, approvalId: ask, decision: { type: 'option', optionId: 'opt-1' }, reason: 'use staging' })
  await answered
  try { await client.call('turn/interrupt', at) } finally { receipt() }
  assert.equal(await declining, null)
  assert.equal(queueOf(client)?.status, 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), ['I declined that: use staging', 'second', 'third'], 'first, as when it came before the Stop')
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('a reason given while cancelling the turn waits for the turn to end and goes next, never into the turn it cancels', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  const steered: unknown[] = []
  live.steer = async (input) => { steered.push(input) }
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: session.id }
  const ask = approvalId('cancel-only')
  const answered = live.askApproval(ask, { label: 'Cancel turn', intent: 'cancel' })
  await client.until(() => client.events.some(event => event.type === 'approval/requested'))
  await assert.rejects(client.call('approval/respond', { ...at, approvalId: ask, decision: { type: 'option', optionId: 'opt-0' }, reason: 'use staging' }), /A reason goes with a deny only/)

  const decision = { type: 'option', optionId: 'opt-1' }
  assert.equal(await client.call('approval/respond', { ...at, approvalId: ask, decision, reason: 'use staging' }), null)
  assert.deepEqual(await answered, decision)
  assert.deepEqual(steered, [], 'the turn is on its way out, and would take the words with it')
  await client.until(() => queueOf(client)?.messages.length === 3)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['I declined that: use staging', 'second', 'third'])

  // The same choice as the window spells it. Two reasons go in the order they were given.
  const again = approvalId('cancel-again'), second = live.askApproval(again, { label: 'Cancel turn', intent: 'cancel' })
  await client.until(() => client.events.filter(event => event.type === 'approval/requested').length === 2)
  assert.equal(await client.call('approval/respond', { ...at, approvalId: again, decision: { type: 'cancel' }, reason: 'and ask first' }), null)
  await second
  await client.until(() => queueOf(client)?.messages.length === 4)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['I declined that: use staging', 'I declined that: and ask first', 'second', 'third'])
  await client.call('turn/queue/cancel', { ...at, id: queueOf(client)!.messages[1]!.id })
  await client.until(() => queueOf(client)?.messages.length === 3)

  // The agent ends the turn it was told to cancel.
  await live.interrupt()
  await client.until(() => prompts(harness, session.id).length === 2 && queueOf(client)?.messages.length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', 'I declined that: use staging'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused', 'what was typed before the cancel waits for the person')
})

test('a refusal’s reason joins the turn that asked, where the agent can take a message during one (#2832)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)

  const result = await queueReason(client, session.id)
  assert.deepEqual(result, { queuedId: null, sent: true })
  // The person's own words, in this turn; nothing stopped, and what was typed before still waits for its end.
  assert.deepEqual(live.steers.map(one => ({ text: one.input[0]?.type === 'text' && one.input[0].text, relayed: one.relayed })), [{ text: REASON, relayed: false }])
  assert.equal(harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!.running.size, 1)
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'waiting')
})

test('a refusal’s reason the turn would not take waits at the head and goes when the turn ends (#2832)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  live.steer = async () => { throw Object.assign(new Error('This turn takes no message.'), { rpcCode: -32602 }) }

  const result = await queueReason(client, session.id)
  assert.equal(result.sent, false)
  assert.ok(result.queuedId)
  await client.until(() => queueOf(client)?.messages.length === 3)
  assert.deepEqual(queueOf(client)?.messages.map(text), [REASON, 'second', 'third'])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])

  await live.interrupt()
  await client.until(() => prompts(harness, session.id).length === 2 && queueOf(client)?.messages.length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused')
})

test('a Stop pressed while a refusal’s reason is on its way into the turn holds it with the rest (#2832)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  let refuse: (error: Error) => void = () => {}
  let joinOnly: boolean | undefined
  const reached = new Promise<void>(resolve => {
    live.steer = (_input, opts) => new Promise<void>((_, reject) => { joinOnly = opts?.joinOnly; refuse = reject; resolve() })
  })

  const reason = queueReason(client, session.id)
  await reached
  // The queue holds these words, so the agent's side must not open a turn with them once the turn is over.
  assert.equal(joinOnly, true)
  await client.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await client.until(() => client.events.some(event => event.type === 'turn/completed'))
  refuse(new Error('No active turn.'))
  assert.equal((await reason).sent, false)
  await client.until(() => queueOf(client)?.status === 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), [REASON, 'second', 'third'])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('a turn that ends on its own while a refusal’s reason is on its way still gets it next (#2832)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  let refuse: (error: Error) => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.steer = () => new Promise<void>((_, reject) => { refuse = reject; resolve() })
  })

  const reason = queueReason(client, session.id)
  await reached
  // The agent took the refusal as the end of its turn.
  await live.interrupt()
  await client.until(() => client.events.some(event => event.type === 'turn/completed'))
  refuse(new Error('No active turn.'))
  await reason
  await client.until(() => prompts(harness, session.id).length === 2 && queueOf(client)?.messages.length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused')
})

test('waiting replies stay held when the turn stops as it takes a refusal’s reason', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  let take: () => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.steer = () => new Promise<void>(taken => { take = taken; resolve() })
  })

  const reason = queueReason(client, session.id)
  await reached
  await live.interrupt()
  await client.until(() => queueOf(client)?.status === 'paused')
  take()
  assert.deepEqual(await reason, { queuedId: null, sent: true })
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused')
})

test('two refusals’ reasons join the turn one after the other (#2832)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  const steered: string[] = []
  let take: () => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.steer = (input) => {
      steered.push(input[0]?.type === 'text' ? input[0].text : '')
      if (steered.length > 1) return Promise.resolve()
      resolve()
      return new Promise<void>(taken => { take = taken })
    }
  })

  const first = queueReason(client, session.id)
  await reached
  const second = queueReason(client, session.id, 'I declined that: not this file')
  await client.until(() => queueOf(client)?.messages.length === 4)
  take()
  assert.deepEqual(await first, { queuedId: null, sent: true })
  assert.deepEqual(await second, { queuedId: null, sent: true })
  assert.deepEqual(steered, [REASON, 'I declined that: not this file'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'waiting')
})

test('a second refusal is not taken for a Stop when the turn ends on its own (#2832)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  await queueTwo(client, session.id)
  const steered: string[] = []
  let refuse: (error: Error) => void = () => {}
  const reached = new Promise<void>(resolve => {
    live.steer = (input) => {
      steered.push(input[0]?.type === 'text' ? input[0].text : '')
      if (steered.length > 1) return Promise.resolve()
      resolve()
      return new Promise<void>((_, reject) => { refuse = reject })
    }
  })

  const first = queueReason(client, session.id)
  await reached
  const second = queueReason(client, session.id, 'I declined that: not this file')
  await client.until(() => queueOf(client)?.messages.length === 4)
  await live.interrupt()
  await client.until(() => client.events.some(event => event.type === 'turn/completed'))
  refuse(new Error('No active turn.'))
  await Promise.all([first, second])
  // The first starts the next turn, the second joins it, and the interrupted turn holds the ordinary replies.
  await client.until(() => queueOf(client)?.messages.length === 2)
  assert.deepEqual(prompts(harness, session.id), ['the first thing', REASON])
  assert.deepEqual(steered, [REASON, 'I declined that: not this file'])
  assert.deepEqual(queueOf(client)?.messages.map(text), ['second', 'third'])
  assert.equal(queueOf(client)?.status, 'paused')
})

test('a Stop holds every refusal’s reason still on its way (#2832)', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session, live } = await busySession(client, harness)
  let refuse: (error: Error) => void = () => {}
  const steered: string[] = []
  const reached = new Promise<void>(resolve => {
    live.steer = (input) => {
      steered.push(input[0]?.type === 'text' ? input[0].text : '')
      resolve()
      return new Promise<void>((_, reject) => { refuse = reject })
    }
  })

  const first = queueReason(client, session.id)
  await reached
  const second = queueReason(client, session.id, 'I declined that: not this file')
  await client.until(() => queueOf(client)?.messages.length === 2)
  await client.call('turn/interrupt', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  await client.until(() => client.events.some(event => event.type === 'turn/completed'))
  refuse(new Error('No active turn.'))
  assert.equal((await first).sent, false)
  assert.equal((await second).sent, false)
  await client.until(() => queueOf(client)?.status === 'paused')
  assert.deepEqual(queueOf(client)?.messages.map(text), [REASON, 'I declined that: not this file'])
  assert.deepEqual(steered, [REASON])
  assert.deepEqual(prompts(harness, session.id), ['the first thing'])
})

test('a refusal’s reason is never timed, and the flag is either set or absent', async (t) => {
  const harness = await start()
  t.after(() => stop(harness))
  const client = await Client.connect(harness.server)
  t.after(() => client.close())
  const { session } = await busySession(client, harness)
  const base = { runtime: FAKE_RUNTIME_ID, sessionId: session.id, input: [{ type: 'text', text: REASON }] }
  await assert.rejects(client.call('turn/queue', { ...base, afterDeny: true, sendAt: Date.now() + 60_000 }), /never at a time/)
  await assert.rejects(client.call('turn/queue', { ...base, afterDeny: false }), /expected true/)
  assert.equal(harness.host.registry.get(FAKE_RUNTIME_ID, sessionId(session.id))!.queue.messages.length, 0)
})

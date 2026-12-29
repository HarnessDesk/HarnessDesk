import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { agentClosedMessage } from '@harnessdesk/protocol'

import type { FakeRuntime, FakeSession } from './fixtures/fake-runtime.js'
import { claimed, desk, execution, scopeOf, start, whenChanged } from './fixtures/flow-host-evidence.js'

/*
 * One ended turn hands a card back once (#2901). The end is reported twice, by
 * the turn and by the idle signal behind it, and an agent begins the turn it
 * accepted a moment after it accepts it.
 */

const FLOW = `
version: 2
name: Write it
roles:
  author: { kind: agent, uses: implementer }
  person: { kind: person, outcomes: [done] }
seed: { role: author, title: Write it }
rules:
  - { id: decide, on: author, then: { role: person, title: Decide } }
`

test('a seat whose turn ends gets its card back once for that end, and again for the next one', { timeout: 120_000 }, async (t) => {
  const d = await desk(t)
  const runtime = d.runtimes[0]!
  const run = await start(d, FLOW, {})
  const [card] = await claimed(d, run.goal, 'author', 1)
  const seat = scopeOf(card!)
  const session = await whenChanged(d, () => runtime.sessions.get(seat.sessionId as never) ?? null, 'the seat open')
  await whenChanged(d, () => session.busy ? true : null, 'the seat in a turn')
  if ((await execution(d, run.id)).operations.some((one) => one.kind === 'turn' && one.state === 'prepared')) {
    session.finish()
    await whenChanged(d, () => session.busy ? true : null, 'the seat in its first turn of work')
  }

  const orders: string[] = []
  const send = session.send.bind(session)
  const emit = runtime.emit.bind(runtime)
  let reported = 0
  session.send = async (input, opts) => {
    orders.push(input.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'))
    // Delay the report, while returning the same ID the fake will report.
    const events: Parameters<FakeRuntime['emit']>[0][] = []
    runtime.emit = event => { events.push(event) }
    try {
      const accepted = await send(input, opts)
      setTimeout(() => {
        for (const event of events) emit(event)
        reported++
      }, 250)
      return accepted
    } finally {
      runtime.emit = emit
    }
  }
  const idle = () => runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
  const end = () => { session.finish(); idle(); setTimeout(idle, 100) }

  for (const times of [1, 2]) {
    end()
    await whenChanged(d, () => reported >= times && session.busy ? true : null, `hand-back ${times}, begun`)
    assert.equal(orders.length, times, 'one order for one ended turn')
  }
  for (const order of orders) assert.match(order, /^Card #1 on this Goal is yours/)

  const stored = await execution(d, run.id)
  assert.equal(stored.state, 'running')
  end()
  await whenChanged(d, () => reported >= 3 && session.busy ? true : null, 'the third and last hand-back')
  assert.equal(orders.length, 3, 'three ended turns used the three hand-backs, and no fewer')
})

/**
 * The agent's program goes away, with everything it held in memory, and no
 * turn is reported as ended. `told` is how the adapter says so: each
 * conversation first and then its health, or its health alone.
 */
const crash = (runtime: FakeRuntime, told: 'each' | 'health'): void => {
  const open = [...runtime.sessions.values()].map((one) => one.id)
  runtime.sessions.clear()
  if (told === 'each') for (const sessionId of open) runtime.emit({ type: 'session/detached', sessionId, ended: { message: agentClosedMessage('Fake'), at: Date.now() } })
  runtime.setHealth({ state: 'unavailable', reason: 'crashed', message: 'The agent exited.' })
}

/** A Run whose first agent is still in the turn that briefed it, its card decided and waiting; and every order that conversation is sent. */
const briefed = async (t: TestContext) => {
  const d = await desk(t)
  const runtime = d.runtimes[0]!
  const orders: string[] = []
  const resume = runtime.resumeSession.bind(runtime)
  const heard = new WeakSet<object>()
  /** What a send does instead of beginning a turn, once. */
  const instead: { send: (() => Promise<never>) | null } = { send: null }
  const listen = <T extends { send: FakeSession['send'] }>(session: T): T => {
    if (heard.has(session)) return session
    heard.add(session)
    const send = session.send.bind(session)
    session.send = async (input, opts) => {
      const text = input.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
      if (/^Card #1 on this Goal is yours/.test(text)) {
        orders.push(text)
        const other = instead.send
        instead.send = null
        if (other) return other()
      }
      return send(input, opts)
    }
    return session
  }
  runtime.resumeSession = async (id, options) => listen(await resume(id, options) as FakeSession)
  const run = await start(d, FLOW, {})
  const [card] = await claimed(d, run.goal, 'author', 1)
  const id = scopeOf(card!).sessionId as never
  const first = listen(await whenChanged(d, () => runtime.sessions.get(id) ?? null, 'the seat open'))
  await whenChanged(d, async () => first.busy && (await execution(d, run.id)).operations.some((one) => one.kind === 'turn' && one.state === 'prepared') ? true : null, 'its card waiting for the brief')
  /** The conversation working on its card, `times` orders in. */
  const working = (times: number) => whenChanged(d, () => orders.length === times && runtime.sessions.get(id)?.busy ? runtime.sessions.get(id)! : null, `at work on order ${times}`)
  const settled = async (times: number) => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(orders.length, times, 'one order for one lost turn')
    assert.equal((await execution(d, run.id)).state, 'running')
  }
  return { d, run, runtime, orders, first, instead, working, settled }
}

for (const reason of ['notInstalled', 'spawnFailed', 'crashed'] as const) test(`a writer whose agent is ${reason} at desk start ${reason === 'notInstalled' ? 'comes back and gets its card once' : 'stops the Run with the startup failure'} (#2936)`, { timeout: 120_000 }, async (t) => {
  const returns = reason === 'notInstalled'
  const { d, run, first, working, settled } = await briefed(t)
  first.finish()
  await working(1)
  await settled(1)
  await d.host.dispose()

  const later = await desk(t, undefined, { stateDir: d.stateDir, skipStart: true })
  const runtime = later.runtimes[0]!
  const start = runtime.start.bind(runtime)
  let starts = 0
  runtime.start = async () => {
    starts++
    if (returns && starts > 1) return start()
    runtime.setHealth({ state: 'starting' })
    // The failed start cuts short the open that was waiting for it.
    if (starts === 1) await whenChanged(later, () => later.host.registry.opens(runtime.info.id, first.id).pending ? true : null, 'the Seat reopening')
    const message = returns ? 'The agent program is missing.' : 'The agent program would not run.'
    runtime.setHealth({ state: 'unavailable', reason, message })
    throw new Error(message)
  }
  await later.host.start()
  const after = await whenChanged(later, async () => {
    const now = await execution(later, run.id)
    return now.state === 'stalled' || runtime.sessions.get(first.id)?.busy ? now : null
  }, 'the card handed back or the Run stopped')
  if (returns) {
    assert.equal(after.state, 'running', after.reason ?? '')
    assert.equal(runtime.resumes, 1)
    assert.equal(starts, 2)
  } else {
    assert.match(after.reason ?? '', reason === 'crashed' ? /is not running: The agent program would not run\./ : /could not be started: The agent program would not run\./)
    assert.equal(starts, 4)
  }
})

test('an agent whose program goes away in the middle of a turn gets its card back once, however it says so (#2935)', { timeout: 120_000 }, async (t) => {
  const { runtime, first, working, settled } = await briefed(t)
  first.finish()
  await working(1)
  for (const [times, told] of [[2, 'each'], [3, 'health']] as const) {
    crash(runtime, told)
    runtime.setHealth({ state: 'ready' })
    await working(times)
    await settled(times)
  }
})

test('an agent whose program goes away while it is being briefed gets its first card once (#2935)', { timeout: 120_000 }, async (t) => {
  const { runtime, orders, working, settled } = await briefed(t)
  assert.equal(orders.length, 0)
  crash(runtime, 'each')
  runtime.setHealth({ state: 'ready' })
  await working(1)
  await settled(1)
})

test('an agent that does not come up again by itself is started by the desk, and gets its card back once', { timeout: 120_000 }, async (t) => {
  const { runtime, first, working, settled } = await briefed(t)
  const starts = { asked: 0 }
  const start = runtime.start.bind(runtime)
  runtime.start = async () => { starts.asked += 1; await start() }
  first.finish()
  await working(1)
  crash(runtime, 'each')
  await working(2)
  await settled(2)
  assert.equal(starts.asked, 1)
})

test('an agent that stops at every start is asked once for each try, and then its Run stops and says why', { timeout: 120_000 }, async (t) => {
  const { d, run, runtime, orders, first, working, settled } = await briefed(t)
  const starts = { asked: 0 }
  runtime.start = async () => {
    starts.asked += 1
    runtime.setHealth({ state: 'starting' })
    runtime.setHealth({ state: 'unavailable', reason: 'spawnFailed', message: 'The agent did not start.' })
    throw new Error('The agent did not start.')
  }
  first.finish()
  await working(1)
  await settled(1)
  crash(runtime, 'each')
  const stopped = await whenChanged(d, async () => {
    const now = await execution(d, run.id)
    return now.state === 'stalled' ? now : null
  }, 'the Run stopped')
  assert.match(stopped.reason ?? '', /^The agent stopped while it was working on card #1, and did not come back: .*The agent did not start\./)
  assert.equal(starts.asked, 4, 'at once, and after each of the three waits')
  assert.equal(orders.length, 1, 'nothing was sent to an agent that was not there')
})

test('an agent whose turn is reported as failed before its program is reported gone is said to have stopped, unless it was removed', { timeout: 180_000 }, async (t) => {
  for (const removed of [false, true]) {
    const { d, run, runtime, first, working, settled } = await briefed(t)
    first.finish()
    await working(1)
    await settled(1)
    runtime.start = async () => {
      runtime.setHealth({ state: 'unavailable', reason: 'spawnFailed', message: 'The agent did not start.' })
      throw new Error('The agent did not start.')
    }
    for (const session of [...runtime.sessions.values()]) if (session.busy) session.fail('The agent exited mid-turn.', 'runtimeUnavailable')
    crash(runtime, 'health')
    if (removed) await d.host.unregister(runtime.info.id)
    const stopped = await whenChanged(d, async () => {
      const now = await execution(d, run.id)
      return now.state === 'stalled' ? now : null
    }, 'the Run stopped')
    if (removed) assert.match(stopped.reason ?? '', /^Card #1 could not be handed back to its Seat: /)
    else assert.match(stopped.reason ?? '', /^The agent stopped while it was working on card #1, and did not come back: .*The agent did not start\. Its work so far is kept\. Check the agent in Settings › Runtimes, then choose Run again\.$/)
  }
})

test('an agent that is up again only after the second try still gets its card back (#2935)', { timeout: 120_000 }, async (t) => {
  const { d, run, runtime, first, working, settled } = await briefed(t)
  first.finish()
  await working(1)
  const start = runtime.start.bind(runtime)
  runtime.start = async () => { throw new Error('The agent did not start.') }
  crash(runtime, 'each')
  await new Promise((resolve) => setTimeout(resolve, 4_000))
  assert.equal((await execution(d, run.id)).state, 'running', 'an agent that is down is waited for')
  runtime.start = start
  await working(2)
  await settled(2)
})

test('an agent whose program goes away while its card is being sent gets it once more, whatever it answers (#2935)', { timeout: 120_000 }, async (t) => {
  const { runtime, first, instead, working, settled } = await briefed(t)
  instead.send = async () => {
    crash(runtime, 'each')
    // The words are the agent's own, with no code to go by.
    throw new Error('the pipe closed')
  }
  first.finish()
  await new Promise((resolve) => setTimeout(resolve, 200))
  runtime.setHealth({ state: 'ready' })
  await working(2)
  await settled(2)
})

test('Run again takes over the files the earlier Run’s agent had claimed (#2935)', { timeout: 120_000 }, async (t) => {
  const d = await desk(t)
  const runtime = d.runtimes[0]!
  const earlier = await start(d, FLOW, {})
  const [card] = await claimed(d, earlier.goal, 'author', 1)
  const seat = scopeOf(card!)
  const file = 'src/greeting.ts'
  assert.doesNotMatch(await d.host.teamPlane.claim(card!.id, seat, [file]), /^Refused/)
  // Its turns end with the card still open until the Team stops handing it back.
  await whenChanged(d, async () => {
    const session = runtime.sessions.get(seat.sessionId as never)
    if (session?.busy) {
      // At work for a moment: a turn over the instant it begins is only noticed at the next look.
      await new Promise((resolve) => setTimeout(resolve, 300))
      session.finish()
      runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
    }
    return (await execution(d, earlier.id)).state === 'stalled' ? true : null
  }, 'the Run stopped short')

  const again = { root: d.host.teamPlane.stateFor(earlier.goal).root, source: FLOW, continues: earlier.id }
  const { token, problems } = await d.host.call('flow/preview', again)
  assert.ok(token, JSON.stringify(problems))
  const next = await d.host.call('flow/start-goal', { ...again, sentence: 'Write it', token })
  d.runs.push(next.id)
  const taken = await whenChanged(d, async () => {
    const id = (await execution(d, next.id)).rounds[0]?.cards[0]
    return d.host.teamPlane.stateFor(earlier.goal).intents.find((one) => one.id === id && one.claim) ?? null
  }, 'the new Run’s card taken')
  assert.notEqual(taken.id, card!.id)
  assert.match(await d.host.teamPlane.claim(taken.id, scopeOf(taken), [file]), /now own src\/greeting\.ts/)
  assert.equal((await execution(d, earlier.id)).state, 'stalled', 'the earlier Run keeps how it ended')
})

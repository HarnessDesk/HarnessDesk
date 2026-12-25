import assert from 'node:assert/strict'
import { test } from 'node:test'

import { turnId } from '@harnessdesk/protocol'

import type { FakeRuntime } from './fixtures/fake-runtime.js'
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
  session.send = async (input, opts) => {
    orders.push(input.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'))
    setTimeout(() => void send(input, opts), 250)
    return turnId(`accepted-${orders.length}`)
  }
  const idle = () => runtime.emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
  const end = () => { session.finish(); idle(); setTimeout(idle, 100) }

  for (const times of [1, 2]) {
    end()
    await whenChanged(d, () => orders.length >= times && session.busy ? true : null, `hand-back ${times}, begun`)
    assert.equal(orders.length, times, 'one order for one ended turn')
  }
  for (const order of orders) assert.match(order, /^Card #1 on this Goal is yours/)

  const stored = await execution(d, run.id)
  assert.equal(stored.state, 'running')
  end()
  await whenChanged(d, () => orders.length >= 3 && session.busy ? true : null, 'the third and last hand-back')
  assert.equal(orders.length, 3, 'three ended turns used the three hand-backs, and no fewer')
})

/** The agent's program goes away, with everything it held in memory, and no turn is reported as ended; then it is up again. */
const crash = (runtime: FakeRuntime): void => {
  runtime.sessions.clear()
  runtime.setHealth({ state: 'unavailable', reason: 'crashed', message: 'The agent stopped.' })
  runtime.setHealth({ state: 'ready' })
}

test('an agent whose program goes away in the middle of a turn gets its card back once it is up again (#2935)', { timeout: 120_000 }, async (t) => {
  const d = await desk(t)
  const runtime = d.runtimes[0]!
  const run = await start(d, FLOW, {})
  const [card] = await claimed(d, run.goal, 'author', 1)
  const seat = scopeOf(card!)
  const first = await whenChanged(d, () => runtime.sessions.get(seat.sessionId as never) ?? null, 'the seat open')
  await whenChanged(d, () => first.busy ? true : null, 'the seat in a turn')
  const orders = async () => (await execution(d, run.id)).operations.filter((one) => one.kind === 'turn' && one.state === 'finished').length
  if (await orders() === 0) {
    first.finish()
    await whenChanged(d, async () => first.busy && await orders() === 1 ? true : null, 'the seat in its first turn of work')
  }

  let last = first
  for (const times of [1, 2]) {
    crash(runtime)
    last = await whenChanged(d, async () => {
      const live = runtime.sessions.get(seat.sessionId as never)
      return live && live !== last && live.busy && await orders() === 1 + times ? live : null
    }, `hand-back ${times}`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(await orders(), 1 + times, 'one order for one lost turn')
  }
  assert.equal((await execution(d, run.id)).state, 'running')
})

test('an agent whose program goes away while it is being briefed gets its first card once (#2935)', { timeout: 120_000 }, async (t) => {
  const d = await desk(t)
  const runtime = d.runtimes[0]!
  const run = await start(d, FLOW, {})
  const [card] = await claimed(d, run.goal, 'author', 1)
  const seat = scopeOf(card!)
  const first = await whenChanged(d, () => runtime.sessions.get(seat.sessionId as never) ?? null, 'the seat open')
  await whenChanged(d, () => first.busy ? true : null, 'the seat in a turn')
  const turns = async () => (await execution(d, run.id)).operations.filter((one) => one.kind === 'turn')
  if (!(await turns()).some((one) => one.state === 'prepared')) return t.skip('the brief was over before the card was decided')
  crash(runtime)
  await whenChanged(d, async () => (await turns()).every((one) => one.state === 'finished') && runtime.sessions.get(seat.sessionId as never)?.busy ? true : null, 'the first order')
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal((await turns()).length, 1)
  assert.equal((await execution(d, run.id)).state, 'running')
})

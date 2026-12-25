import assert from 'node:assert/strict'
import { test } from 'node:test'

import { turnId } from '@harnessdesk/protocol'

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

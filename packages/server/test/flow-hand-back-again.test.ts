import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { SessionGoneError } from '@harnessdesk/protocol'

import { agent, goalRig } from './fixtures/flow-goal-rig.js'

/*
 * A card going back to its Seat when the conversation will not open, and when
 * an order was accepted but its turn has not begun.
 */

const WRITE = `
version: 2
name: Write
roles:
  author: { kind: agent, uses: writer }
seed: { role: author, title: Write }
rules: []
`
const AGENTS = [agent('writer', ['done'])]
const WAITS = { reopenWaitsMs: [20, 20, 20], orderBeginMs: 60 }

const started = async (t: TestContext, options: object = {}) => {
  const rig = await goalRig(t, { executionOptions: { ...WAITS, ...options } })
  const run = await rig.start(WRITE, AGENTS)
  await rig.flows.flush()
  const orders = () => rig.events.filter((one) => one === 'order:seat-1').length
  const read = () => rig.executions.runs().find((one) => one.id === run.id)!
  const { runtime, sessionId } = rig.sessionOf('seat-1')
  const ended = async () => { await rig.flows.reArm(runtime, sessionId) }
  /** The agent's program went away; `cutOff` when a turn was running in it. */
  const stopped = async (cutOff = true) => { await rig.flows.agentStopped(runtime, sessionId, cutOff) }
  return { rig, run, orders, read, ended, stopped }
}

const until = async (what: string, reached: () => boolean): Promise<void> => {
  const deadline = Date.now() + 20_000
  while (!reached()) {
    if (Date.now() > deadline) throw new Error(`never reached: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
const quiet = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const refusal = (code: string, message: string) => Object.assign(new Error(message), { code })

test('a conversation that will not open after its turn is tried again, and its card goes back once it opens (#2919)', async (t) => {
  const { rig, orders, read, ended } = await started(t)
  let left = 2
  rig.onReseat = () => { if (left > 0) { left -= 1; throw refusal('notRunning', 'the agent is not running') } }
  await ended()
  assert.equal(read().state, 'running', 'a first refusal is not the end of the Run')
  // The idle signal behind the same end neither spends a try nor sends the card.
  await ended()
  assert.equal(orders(), 1)
  await until('the card sent again', () => orders() === 2)
  await rig.flows.flush()
  assert.equal(left, 0)
  assert.equal(read().state, 'running')
  await quiet(80)
  assert.equal(orders(), 2, 'sent once')
})

test('a conversation that never opens again stops the Run with the reason (#2919)', async (t) => {
  const { rig, orders, read, ended } = await started(t)
  let asked = 0
  rig.onReseat = () => { asked += 1; throw refusal('notRunning', 'the agent is not running') }
  await ended()
  await until('the Run stopped', () => read().state !== 'running')
  assert.equal(read().state, 'stalled')
  assert.equal(read().reason, 'Card #1 could not be handed back to its Seat: the agent is not running')
  assert.equal(asked, 4, 'asked once, and once after each wait')
  assert.equal(orders(), 1)
})

test('a conversation the agent no longer has stops the Run at once, and a failure of the moment is tried once more (#2919)', async (t) => {
  {
    const { rig, read, ended } = await started(t)
    let asked = 0
    rig.onReseat = () => { asked += 1; throw new SessionGoneError('the agent keeps no record of that conversation') }
    await ended()
    assert.equal(read().state, 'stalled')
    assert.match(read().reason ?? '', /^Card #1 could not be handed back to its Seat: the agent keeps no record/)
    assert.equal(asked, 1, 'asking again would get the same answer')
  }
  {
    const { rig, read, ended } = await started(t)
    let asked = 0
    // The desk takes a member out of its Team at the second such refusal in a row (`#teamLive`).
    rig.onReseat = () => { asked += 1; throw new Error('it took too long to answer') }
    await ended()
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().state, 'stalled')
    assert.equal(asked, 2)
  }
})

test('a Run stopped, or a Seat closed, while a conversation is tried again (#2919)', async (t) => {
  {
    const { rig, run, orders, read, ended } = await started(t)
    let asked = 0
    rig.onReseat = () => { asked += 1; throw refusal('notRunning', 'the agent is not running') }
    await ended()
    await rig.flows.stopRun(run.id, 'Not needed', 'person')
    await quiet(100)
    assert.equal(read().state, 'stopped')
    assert.equal(asked, 1, 'a stopped Run asks nothing more')
    assert.equal(orders(), 1)
  }
  {
    const { rig, read, ended } = await started(t)
    rig.onReseat = () => { throw refusal('notRunning', 'the agent is not running') }
    await ended()
    rig.seats.set('seat-1', { ...rig.seats.get('seat-1')!, closed: { at: Date.now(), why: 'released' } })
    await until('the Run stopped', () => read().state !== 'running')
    assert.match(read().reason ?? '', /^The Seat for card #1 is closed, so its card was not handed back\./)
  }
})

test('a Seat that began a turn while its conversation was opening is left to that turn (#2919)', async (t) => {
  const { rig, orders, read, ended } = await started(t)
  rig.onReseat = (seat) => { rig.busySeats.add(String(seat.id)); throw refusal('sessionBusy', 'it is in use') }
  await ended()
  await quiet(80)
  assert.equal(read().state, 'running')
  assert.equal(orders(), 1)
  rig.busySeats.clear()
  rig.onReseat = null
  await ended()
  assert.equal(orders(), 2, 'the end of that turn hands the card back')
})

test('a desk that starts sends one order for one ended turn, and the turn that begins answers it (#2920)', async (t) => {
  const { rig, orders, read, ended } = await started(t, { orderBeginMs: 250 })
  await rig.restart()
  // The agent ends a turn before the start reaches its Run, and takes a moment to begin the one it accepted.
  rig.lastTurns.set('seat-1', 'turn-1')
  await ended()
  assert.equal(orders(), 2, 'handed back for the ended turn')
  await rig.flows.resume()
  await rig.flows.flush()
  assert.equal(orders(), 2, 'and not a second time by the start')
  rig.lastTurns.set('seat-1', 'turn-2')
  await quiet(400)
  assert.equal(orders(), 2, 'the order began, so nothing is owed')
  await ended()
  assert.equal(orders(), 3, 'its own end hands the card back')
  assert.equal(read().state, 'running')
})

const NOT_BEGUN = 'Card #1 was handed back to its Seat while the desk was starting, and the Seat took it but did not begin. Open its conversation to see why.'

test('an order accepted while the desk starts and never begun stops the Run and says so, whichever sent it (#2920)', async (t) => {
  for (const first of ['turn-ended', 'start'] as const) {
    const { rig, orders, read, ended } = await started(t)
    await rig.restart()
    rig.lastTurns.set('seat-1', 'turn-1')
    if (first === 'turn-ended') await ended()
    await rig.flows.resume()
    await rig.flows.flush()
    if (first === 'start') await ended()
    assert.equal(orders(), 2, `${first}: one order for the ended turn`)
    assert.equal(read().state, 'running')
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().state, 'stalled')
    assert.equal(read().reason, NOT_BEGUN)
    assert.equal(orders(), 2, `${first}: and never a second`)
  }
})

test('the card a start handed back is answered by the turn that begins (#2920)', async (t) => {
  const { rig, orders, read, ended } = await started(t)
  await rig.restart()
  rig.lastTurns.set('seat-1', 'turn-1')
  await rig.flows.resume()
  await rig.flows.flush()
  await ended()
  rig.busySeats.add('seat-1')
  rig.lastTurns.set('seat-1', 'turn-2')
  await quiet(150)
  assert.equal(read().state, 'running')
  assert.equal(orders(), 2)
})

test('a start leaves a conversation that is being tried again to that try (#2919)', async (t) => {
  const { rig, orders, read, ended } = await started(t, { reopenWaitsMs: [150] })
  await rig.restart()
  rig.lastTurns.set('seat-1', 'turn-1')
  let left = 1
  let asked = 0
  rig.onReseat = () => { asked += 1; if (left > 0) { left -= 1; throw refusal('notRunning', 'the agent is not running') } }
  await ended()
  await rig.flows.resume()
  await rig.flows.flush()
  assert.equal(asked, 1, 'the start asks nothing of its own')
  assert.equal(orders(), 1)
  await until('the card sent again', () => orders() === 2)
  assert.equal(read().state, 'running')
})

test('a try that opens the conversation is watched too, and a Seat that was busy at the look is looked at again (#2920)', async (t) => {
  {
    const { rig, orders, read, ended } = await started(t, { reopenWaitsMs: [60] })
    await rig.restart()
    rig.lastTurns.set('seat-1', 'turn-1')
    let left = 1
    rig.onReseat = () => { if (left > 0) { left -= 1; throw refusal('notRunning', 'the agent is not running') } }
    await ended()
    await rig.flows.resume()
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(orders(), 2)
    assert.equal(read().reason, NOT_BEGUN)
  }
  {
    const { rig, orders, read } = await started(t)
    await rig.restart()
    rig.lastTurns.set('seat-1', 'turn-1')
    await rig.flows.resume()
    // A person's message is on its way when the look comes, and then fails without a turn.
    rig.busySeats.add('seat-1')
    await quiet(150)
    assert.equal(read().state, 'running')
    rig.busySeats.delete('seat-1')
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(orders(), 2)
    assert.equal(read().reason, NOT_BEGUN)
  }
})

test('a card a start handed to a conversation with no turn on record goes out once (#2920)', async (t) => {
  const { rig, orders, read, ended } = await started(t, { orderBeginMs: 400 })
  await rig.restart()
  await rig.flows.resume()
  await rig.flows.flush()
  assert.equal(orders(), 2)
  await ended()
  assert.equal(orders(), 2, 'an idle signal before any turn is not the end of one')
  rig.lastTurns.set('seat-1', 'turn-1')
  await ended()
  assert.equal(orders(), 3)
  assert.equal(read().state, 'running')
})

test('a paused Run is not stopped for a Seat that has not begun, and a replaced round is not looked at (#2920)', async (t) => {
  for (const held of ['paused', 'superseded'] as const) {
    const rig = await goalRig(t, { executionOptions: WAITS })
    const run = await rig.startTriggered(WRITE, AGENTS)
    await rig.flows.resumeTriggered(run.id)
    await rig.flows.flush()
    await rig.restart()
    rig.lastTurns.set('seat-1', 'turn-1')
    await rig.flows.resume()
    await rig.flows.flush()
    const orders = () => rig.events.filter((one) => one === 'order:seat-1').length
    const read = () => rig.executions.runs().find((one) => one.id === run.id)!
    const sent = orders()
    if (held === 'paused') await rig.flows.holdTriggered(run.id, 'Every trigger is paused. Resume triggers to continue.')
    else await rig.flows.supersedeTriggered(run.id, 'A newer head arrived.', 'round', 'a'.repeat(64))
    await quiet(200)
    assert.equal(read().state, 'running', held)
    if (held === 'superseded') continue
    await rig.flows.resumeTriggered(run.id)
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, NOT_BEGUN)
    assert.equal(orders(), sent)
  }
})

test('a desk that closes while a conversation is opening records no ending and hands nothing out (#2919)', async (t) => {
  for (const opens of [true, false]) {
    const { rig, orders, read, ended } = await started(t, { reopenWaitsMs: [] })
    rig.onReseat = () => { rig.executions.dispose(); if (!opens) throw new Error('The desk is closing.') }
    await ended()
    assert.equal(read().state, 'running')
    assert.equal(orders(), 1)
  }
})

test('an idle signal during a pause does not have the card sent again at its release, and a turn that ended does (#2920)', async (t) => {
  for (const ends of [false, true]) {
    const rig = await goalRig(t, { executionOptions: { ...WAITS, orderBeginMs: 2_000 } })
    const run = await rig.startTriggered(WRITE, AGENTS)
    await rig.flows.resumeTriggered(run.id)
    await rig.flows.flush()
    await rig.restart()
    rig.lastTurns.set('seat-1', 'turn-1')
    await rig.flows.resume()
    await rig.flows.flush()
    const orders = () => rig.events.filter((one) => one === 'order:seat-1').length
    const sent = orders()
    await rig.flows.holdTriggered(run.id, 'Every trigger is paused. Resume triggers to continue.')
    if (ends) rig.lastTurns.set('seat-1', 'turn-2')
    const { runtime, sessionId } = rig.sessionOf('seat-1')
    await rig.flows.reArm(runtime, sessionId)
    await rig.flows.resumeTriggered(run.id)
    await rig.flows.flush()
    assert.equal(orders(), sent + (ends ? 1 : 0))
  }
})

test('the order a start sends is watched when an earlier one was begun and ended, or a message was on its way (#2920)', async (t) => {
  for (const before of ['begun', 'busy'] as const) {
    const { rig, orders, read, ended } = await started(t)
    await rig.restart()
    rig.lastTurns.set('seat-1', 'turn-1')
    await ended()
    if (before === 'begun') rig.lastTurns.set('seat-1', 'turn-2')
    else rig.busySeats.add('seat-1')
    await rig.flows.resume()
    await rig.flows.flush()
    rig.busySeats.delete('seat-1')
    assert.equal(orders(), before === 'begun' ? 3 : 2)
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, NOT_BEGUN)
  }
})

test('a card somebody blocked before its Seat began stops the Run with their reason (#2920)', async (t) => {
  const { rig, run, read } = await started(t)
  await rig.restart()
  rig.lastTurns.set('seat-1', 'turn-1')
  await rig.flows.resume()
  await rig.flows.flush()
  await rig.team.intentAction(run.goal, 1, 'block', 'Wait for the new design')
  await until('the Run stopped', () => read().state !== 'running')
  assert.match(read().reason ?? '', /^Card #1 was deliberately blocked outside its Seat: Wait for the new design\./)
})

test('an agent’s own handoff never changes the word it answered in the reason its Run ended', async (t) => {
  const rig = await goalRig(t)
  const run = await rig.start(WRITE, [agent('writer', ['merged'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'merged', handoff: JSON.stringify({ comparisonMerge: { already: true } }) }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  assert.match(rig.executions.runs().find((one) => one.id === run.id)!.reason ?? '', /answered merged; /)
})

test('an agent that stops in the middle of a turn has the card handed back once it can be reached (#2935)', async (t) => {
  const { rig, orders, read, stopped } = await started(t)
  let left = 2
  rig.onReseat = () => { if (left > 0) { left -= 1; throw refusal('notRunning', 'the agent is not running') } }
  await stopped()
  assert.equal(read().state, 'running')
  await until('the card sent again', () => orders() === 2)
  await quiet(80)
  assert.equal(orders(), 2, 'sent once')
  assert.equal(read().state, 'running')
})

test('an agent that stops and does not come back stops the Run, which says what happened and what to do (#2935)', async (t) => {
  {
    const { rig, orders, read, stopped } = await started(t)
    rig.onReseat = () => { throw refusal('notInstalled', 'The agent is not installed on this machine.') }
    await stopped()
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().state, 'stalled')
    assert.equal(read().reason, 'The agent stopped while it was working on card #1, and could not be started again: The agent is not installed on this machine. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.')
    assert.equal(orders(), 1)
  }
  {
    const { rig, read, stopped } = await started(t)
    rig.onReseat = () => { throw new SessionGoneError('the agent keeps no record of that conversation') }
    await stopped()
    assert.equal(read().state, 'stalled')
    assert.equal(read().reason, 'The agent stopped while it was working on card #1, and its conversation could not be opened again: the agent keeps no record of that conversation. Its work so far is kept. Choose Run again to go on.')
  }
})

test('an agent that keeps stopping is not handed the card for ever (#2935)', async (t) => {
  const { orders, read, stopped } = await started(t)
  for (const sent of [2, 3, 4]) { await stopped(); assert.equal(orders(), sent) }
  await stopped()
  assert.equal(orders(), 4)
  assert.equal(read().state, 'stalled')
  assert.equal(read().reason, 'The agent stopped again while it was working on card #1. The Team had already handed the card back 3 times in an hour, so it stopped there. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.')
})

test('an order an agent took and never began goes out again when the agent stops, and a resting agent is owed nothing (#2935)', async (t) => {
  {
    const { rig, orders, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    await ended()
    assert.equal(orders(), 2)
    await stopped(false)
    assert.equal(orders(), 3, 'the order that went with the agent is sent again')
  }
  {
    const { rig, orders, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    await ended()
    rig.lastTurns.set('seat-1', 'turn-2')
    await stopped(false)
    assert.equal(orders(), 2, 'nothing was cut off')
  }
})

test('an agent that stops while its Run is stopped or its card is done is left alone (#2935)', async (t) => {
  const { rig, run, orders, read, stopped } = await started(t)
  await rig.flows.stopRun(run.id, 'Not needed', 'person')
  await stopped()
  assert.equal(orders(), 1)
  assert.equal(read().state, 'stopped')
})

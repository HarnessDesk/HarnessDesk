import assert from 'node:assert/strict'
import { mock, test, type TestContext } from 'node:test'

import { SessionGoneError } from '@harnessdesk/protocol'

import { QUESTION_STOP } from '../src/findings/rounds.js'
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

/*
 * The desk's own waits run out only while a test is waiting (`until`, `quiet`).
 * On a busy machine they would otherwise run out between two of its steps.
 */
const deskWaits = new Set([...WAITS.reopenWaitsMs, WAITS.orderBeginMs])
let waiting = false
const whileWaiting = async (wait: () => Promise<void>): Promise<void> => {
  waiting = true
  try { await wait() } finally { waiting = false }
}
const setTimer = globalThis.setTimeout
mock.method(globalThis, 'setTimeout', (run: () => void, ms?: number) => {
  if (ms === undefined || !deskWaits.has(ms)) return setTimer(run, ms)
  const timer = setTimer(() => { if (waiting) run(); else timer.refresh() }, ms)
  return timer
})

const started = async (t: TestContext, options: { reopenWaitsMs?: number[]; orderBeginMs?: number; orderSeenMs?: number } = {}) => {
  for (const ms of [...options.reopenWaitsMs ?? [], options.orderBeginMs ?? WAITS.orderBeginMs, ...(options.orderSeenMs === undefined ? [] : [options.orderSeenMs])]) deskWaits.add(ms)
  const rig = await goalRig(t, { executionOptions: { ...WAITS, ...options } })
  const run = await rig.start(WRITE, AGENTS)
  await rig.flows.flush()
  const orders = () => rig.events.filter((one) => one === 'order:seat-1').length
  const read = () => rig.executions.runs().find((one) => one.id === run.id)!
  const { runtime, sessionId } = rig.sessionOf('seat-1')
  const ended = async () => { await rig.flows.reArm(runtime, sessionId) }
  /** The agent's program went away; `cutOff` when a turn was running in it. */
  const stopped = async (cutOff = true) => {
    rig.busySeats.delete('seat-1')
    rig.agentIs = 'down'
    await rig.flows.agentStopped(runtime, sessionId, cutOff)
  }
  return { rig, run, orders, read, ended, stopped }
}

const until = (what: string, reached: () => boolean): Promise<void> => whileWaiting(async () => {
  const deadline = Date.now() + 20_000
  while (!reached()) {
    if (Date.now() > deadline) throw new Error(`never reached: ${what}`)
    await new Promise((resolve) => setTimer(resolve, 5))
  }
})
const quiet = (ms: number): Promise<void> => whileWaiting(() => new Promise((resolve) => { setTimer(resolve, ms) }))
/** Every order from here on begins a turn as it is taken, as an agent's does. */
const takesOrders = (rig: Awaited<ReturnType<typeof goalRig>>): void => {
  let turn = 100
  rig.onOrder = (seat) => { rig.lastTurns.set(String(seat.id), `turn-${++turn}`); rig.busySeats.add(String(seat.id)) }
}
/** The desk quits and starts again: the engine that went takes its timers with it. */
const restart = async (rig: Awaited<ReturnType<typeof goalRig>>): Promise<void> => {
  await rig.flows.flush()
  rig.flows.dispose()
  await rig.restart()
}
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
    assert.match(read().reason ?? '', /^The Seat for card #1 is closed, and no other Seat can take its card\./)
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
  await restart(rig)
  // The agent ends a turn before the start reaches its Run, and takes a moment to begin the one it accepted.
  rig.lastTurns.set('seat-1', 'turn-1')
  await ended()
  assert.equal(orders(), 2, 'handed back for the ended turn')
  await rig.flows.resume()
  await rig.flows.flush()
  assert.equal(orders(), 2, 'and not a second time by the start')
  rig.lastTurns.set('seat-1', 'turn-2')
  rig.busySeats.add('seat-1')
  await quiet(400)
  assert.equal(orders(), 2, 'the order began, so nothing is owed')
  rig.busySeats.delete('seat-1')
  await ended()
  assert.equal(orders(), 3, 'its own end hands the card back')
  assert.equal(read().state, 'running')
})

const NOT_BEGUN = 'Card #1 was handed back to its Seat while the desk was starting, and the Seat took it but did not begin. Open its conversation to see why.'

test('an order accepted while the desk starts and never begun stops the Run and says so, whichever sent it (#2920)', async (t) => {
  for (const first of ['turn-ended', 'start'] as const) {
    const { rig, orders, read, ended } = await started(t)
    await restart(rig)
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
  await restart(rig)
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
  await restart(rig)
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
    await restart(rig)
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
    await restart(rig)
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
  await restart(rig)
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
    await restart(rig)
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
    await restart(rig)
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
    await restart(rig)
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
  await restart(rig)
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
  takesOrders(rig)
  let left = 2
  rig.onReseat = () => { if (left > 0) { left -= 1; throw refusal('notRunning', 'the agent is not running') } }
  await stopped()
  assert.equal(read().state, 'running')
  await until('the card sent again', () => orders() === 2)
  await quiet(150)
  assert.equal(orders(), 2, 'sent once')
  assert.equal(read().state, 'running')
})

test('an agent that stops and does not come back stops the Run, which says what happened and what to do (#2935)', async (t) => {
  {
    const { rig, orders, read, stopped } = await started(t)
    let asked = 0
    rig.onReseat = () => { asked += 1; throw refusal('notInstalled', 'The agent is not installed on this machine.') }
    await stopped()
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().state, 'stalled')
    assert.equal(read().reason, 'The agent stopped while it was working on card #1, and did not come back: The agent is not installed on this machine. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.')
    assert.equal(asked, 4, 'asked once, and once after each wait')
    assert.equal(orders(), 1)
  }
  {
    const { rig, read, stopped } = await started(t)
    rig.onReseat = () => { rig.agentIs = 'up'; throw new SessionGoneError('the agent keeps no record of that conversation') }
    await stopped()
    assert.equal(read().state, 'stalled')
    assert.equal(read().reason, 'The agent stopped while it was working on card #1, and its conversation could not be opened again: the agent keeps no record of that conversation. Its work so far is kept. Choose Run again to go on.')
  }
})

test('an agent that is down once its turn has ended is said to have stopped, whatever its refusal says', async (t) => {
  const next = 'and did not come back: the pipe closed. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.'
  // Its turn is reported as ended before its program is reported gone, and the refusal carries no code.
  for (const [cutOff, reason] of [
    [true, `The agent stopped while it was working on card #1, ${next}`],
    [false, `The agent stopped between turns, with card #1 still open, ${next}`],
  ] as const) {
    const { rig, orders, read, ended } = await started(t)
    rig.turnCutOff = cutOff
    rig.onReseat = () => { rig.agentIs = 'down'; throw new Error('the pipe closed') }
    await ended()
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, reason)
    assert.equal(orders(), 1)
  }
})

test('an agent a person stopped is not said to have left by itself', async (t) => {
  for (const by of ['its turn', 'its program'] as const) {
    const { rig, read, ended, stopped } = await started(t)
    rig.turnCutOff = true
    rig.onReseat = () => { rig.agentIs = 'stopped'; throw refusal('notRunning', 'the agent is not running') }
    await (by === 'its turn' ? ended() : stopped())
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, 'Card #1 could not be handed back to its Seat: the agent is not running', by)
  }
})

test('an agent that is up and only refuses the card is not said to have stopped', async (t) => {
  const { rig, read, ended } = await started(t)
  rig.turnCutOff = true
  rig.onReseat = () => { throw refusal('sessionBusy', 'it is in use') }
  await ended()
  await until('the Run stopped', () => read().state !== 'running')
  assert.equal(read().reason, 'Card #1 could not be handed back to its Seat: it is in use')
})

test('an agent that keeps stopping is not handed the card for ever, and the Run counts only what happened (#2935)', async (t) => {
  {
    const { rig, orders, read, stopped } = await started(t)
    takesOrders(rig)
    for (const sent of [2, 3, 4]) { await stopped(); assert.equal(orders(), sent) }
    await stopped()
    assert.equal(orders(), 4)
    assert.equal(read().state, 'stalled')
    assert.equal(read().reason, 'The agent stopped while it was working on card #1. The Team had already tried to hand the card back 3 times in the last hour, so it stopped there. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.')
  }
  {
    // A Flow that hands nothing back: its first crash is no "again", and nothing was handed back "0 times".
    const rig = await goalRig(t, { executionOptions: WAITS })
    const run = await rig.start(WRITE.replace('name: Write', 'name: Write\nrearm: 0'), AGENTS)
    await rig.flows.flush()
    const { runtime, sessionId } = rig.sessionOf('seat-1')
    await rig.flows.agentStopped(runtime, sessionId, true)
    const read = rig.executions.runs().find((one) => one.id === run.id)!
    assert.equal(read.state, 'stalled')
    assert.equal(read.reason, 'The agent stopped while it was working on card #1. This Flow does not hand a card back, so it stopped there. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.')
  }
})

test('an order an agent took and never began goes out again when the agent stops, and a finished card is owed nothing (#2935)', async (t) => {
  {
    const { rig, orders, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    await ended()
    assert.equal(orders(), 2)
    takesOrders(rig)
    await stopped(false)
    assert.equal(orders(), 3, 'the order that went with the agent is sent again')
    await quiet(150)
    assert.equal(orders(), 3)
  }
  {
    const { rig, run, orders, stopped } = await started(t)
    await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
    await rig.flows.flush()
    await stopped(false)
    await quiet(150)
    assert.equal(orders(), 1, 'nothing was cut off')
    assert.ok(run.id)
  }
})

test('an agent that stops before it begins, and again leaves its card unbegun, stops the Run (#2935)', async (t) => {
  for (const restarted of [true, false]) {
    const { rig, orders, read, ended, stopped } = await started(t)
    if (restarted) await restart(rig)
    rig.lastTurns.set('seat-1', 'turn-1')
    if (restarted) { await rig.flows.resume(); await rig.flows.flush() } else await ended()
    assert.equal(orders(), 2)
    await stopped(false)
    assert.equal(orders(), 3, 'handed back for the order that was lost')
    assert.equal(read().state, 'running')
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, 'Card #1 was handed back to its Seat after its agent stopped, and the Seat took it but did not begin. Open its conversation to see why.')
    assert.equal(orders(), 3)
  }
})

test('a Run never reads as running over an open card nobody will move, whatever left it so (#2935)', async (t) => {
  const GONE = 'The Seat for card #1 is closed, and no other Seat can take its card. This run cannot continue; start a new one to pick up the work.'
  const letGo = (rig: Awaited<ReturnType<typeof goalRig>>): void => {
    rig.seats.set('seat-1', { ...rig.seats.get('seat-1')!, closed: { at: Date.now(), why: 'released' } })
  }
  for (const when of ['before the first look', 'while it is tried again', 'while its order is out', 'as its turn ends'] as const) {
    const { rig, read, ended, stopped } = await started(t)
    if (when === 'before the first look') {
      const looking = stopped()
      letGo(rig)
      await looking
    } else if (when === 'while it is tried again') {
      rig.onReseat = () => { throw refusal('notRunning', 'the agent is not running') }
      await stopped()
      letGo(rig)
    } else if (when === 'while its order is out') {
      rig.lastTurns.set('seat-1', 'turn-1')
      await stopped()
      letGo(rig)
    } else {
      letGo(rig)
      await ended()
    }
    await until(`the Run stopped: ${when}`, () => read().state !== 'running')
    assert.equal(read().state, 'stalled', when)
    assert.equal(read().reason, GONE, when)
  }
  {
    // The Seat is there and idle, its last turn is over, and no end was ever reported.
    const { rig, orders, read, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    await ended()
    rig.lastTurns.set('seat-1', 'turn-2')
    takesOrders(rig)
    await stopped(false)
    assert.equal(orders(), 2, 'not at once: its end may still be on its way')
    await until('the card handed back', () => orders() === 3)
    assert.equal(read().state, 'running')
  }
})

test('a card lost with the agent while it was being sent is handed back, and one whose turn began is never sent twice (#2935)', async (t) => {
  const goesAway = (rig: Awaited<ReturnType<typeof goalRig>>, code: string, began: boolean): void => {
    rig.onOrder = () => {
      takesOrders(rig)
      if (began) rig.lastTurns.set('seat-1', 'turn-begun')
      throw refusal(code, 'the agent exited')
    }
  }
  for (const code of ['notRunning', 'crashed']) {
    const { rig, orders, read, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    goesAway(rig, code, false)
    await ended()
    assert.equal(orders(), 2)
    assert.equal(read().state, 'running', 'no refusal')
    // The host reports the same end a moment later.
    await stopped(false)
    await until('the card sent again', () => orders() === 3)
    await quiet(150)
    assert.equal(orders(), 3, 'once')
    assert.equal(read().state, 'running')
  }
  {
    // The first order of all, before the Seat had any turn.
    const rig = await goalRig(t, { executionOptions: WAITS })
    goesAway(rig, 'crashed', false)
    const run = await rig.start(WRITE, AGENTS)
    await rig.flows.flush()
    const orders = () => rig.events.filter((one) => one === 'order:seat-1').length
    await until('the card sent again', () => orders() === 2)
    await quiet(150)
    assert.equal(orders(), 2)
    assert.equal(rig.executions.runs().find((one) => one.id === run.id)!.state, 'running')
  }
  {
    // Its turn began before the program went: the end the host reports is the one hand-back.
    const { rig, orders, read, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    goesAway(rig, 'crashed', true)
    await Promise.all([ended(), stopped(true)])
    await until('the card handed back for the turn that was cut off', () => orders() === 3)
    await quiet(150)
    assert.equal(orders(), 3, 'one hand-back for one cut-off turn')
    assert.equal(read().state, 'running')
  }
  {
    // It began, and it goes on: the send that failed asks for nothing.
    const { rig, orders, ended } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    rig.onOrder = () => { rig.lastTurns.set('seat-1', 'turn-begun'); rig.busySeats.add('seat-1'); throw refusal('crashed', 'the agent exited') }
    await ended()
    await quiet(200)
    assert.equal(orders(), 2, 'never sent twice')
  }
  {
    // Any other refusal is the agent's answer, and stops the Run at once.
    const { rig, orders, read, ended } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    rig.onOrder = () => { throw new Error('the message is too long') }
    await ended()
    assert.equal(orders(), 2)
    assert.equal(read().state, 'stalled')
    assert.equal(read().reason, 'Card #1 could not be handed to its Seat again: the message is too long')
  }
})

test('an agent that goes away before it begins, and stays away, is not said to have been at work (#2935)', async (t) => {
  const away = 'did not come back: the agent is not running. Any earlier work is kept. Check the agent in Settings › Runtimes, then choose Run again.'
  {
    const { rig, read, stopped } = await started(t)
    rig.onReseat = () => { throw refusal('notRunning', 'the agent is not running') }
    await stopped(false)
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, `The agent stopped before it had begun card #1, and ${away}`)
  }
  {
    const { rig, read, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    await ended()
    rig.onReseat = () => { throw refusal('notRunning', 'the agent is not running') }
    await stopped(false)
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, `The agent stopped before it had begun card #1 again, and ${away}`)
  }
})

test('a hand-back that never reached the agent is counted as a try, and an agent between turns is not said to have been at work (#2935)', async (t) => {
  {
    const rig = await goalRig(t, { executionOptions: WAITS })
    const run = await rig.start(WRITE.replace('name: Write', 'name: Write\nrearm: 1'), AGENTS)
    await rig.flows.flush()
    rig.lastTurns.set('seat-1', 'turn-1')
    rig.onOrder = () => { throw refusal('crashed', 'the agent exited') }
    const { runtime, sessionId } = rig.sessionOf('seat-1')
    await rig.flows.reArm(runtime, sessionId)
    const read = () => rig.executions.runs().find((one) => one.id === run.id)!
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, 'The agent stopped before it had begun card #1 again. The Team had already tried to hand the card back once in the last hour, so it stopped there. Any earlier work is kept. Check the agent in Settings › Runtimes, then choose Run again.')
  }
  {
    const { rig, read, ended, stopped } = await started(t)
    rig.lastTurns.set('seat-1', 'turn-1')
    await ended()
    rig.lastTurns.set('seat-1', 'turn-2')
    rig.onReseat = () => { throw refusal('notRunning', 'the agent is not running') }
    await stopped(false)
    await until('the Run stopped', () => read().state !== 'running')
    assert.equal(read().reason, 'The agent stopped between turns, with card #1 still open, and did not come back: the agent is not running. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.')
  }
})

test('whatever hands a card over, a Seat that takes it and does not begin stops the Run (#2935)', async (t) => {
  const NEVER = 'Card #1 was handed to its Seat, and the Seat took it but did not begin. Open its conversation to see why.'
  for (const by of ['the round', 'an ended turn', 'a release', 'a release after its agent stopped'] as const) {
    const rig = await goalRig(t, { executionOptions: WAITS })
    const run = await rig.startTriggered(WRITE, AGENTS)
    if (by !== 'the round') takesOrders(rig)
    await rig.flows.resumeTriggered(run.id)
    await rig.flows.flush()
    const read = () => rig.executions.runs().find((one) => one.id === run.id)!
    const orders = () => rig.events.filter((one) => one === 'order:seat-1').length
    const { runtime, sessionId } = rig.sessionOf('seat-1')
    assert.equal(orders(), 1)
    if (by !== 'the round') {
      await quiet(100)
      assert.equal(read().state, 'running', `${by}: a card that is worked on is left alone`)
      rig.onOrder = null
      rig.busySeats.delete('seat-1')
      if (by === 'an ended turn') await rig.flows.reArm(runtime, sessionId)
      else {
        const pause = () => { rig.triggerGate = () => ({ reason: 'Every trigger is paused.', transient: true }) }
        if (by === 'a release') { pause(); await rig.flows.reArm(runtime, sessionId) }
        else { rig.onReseat = pause; await rig.flows.agentStopped(runtime, sessionId, true) }
        assert.equal(orders(), 1, `${by}: held`)
        rig.onReseat = null
        rig.triggerGate = null
        await rig.flows.resumeTriggered(run.id)
      }
      assert.equal(orders(), 2, by)
    }
    const sent = orders()
    await until(`the Run stopped: ${by}`, () => read().state !== 'running')
    assert.equal(read().state, 'stalled', by)
    assert.equal(read().reason, NEVER, by)
    assert.equal(orders(), sent, `${by}: and it is not sent again`)
  }
})

test('a returned turn ID counts as a start even before the turn is reported (#2947)', async (t) => {
  const rig = await goalRig(t, { executionOptions: WAITS })
  rig.onOrder = () => 'card-turn'
  const run = await rig.start(WRITE, AGENTS)
  await rig.flows.flush()

  await quiet(2 * WAITS.orderBeginMs)
  await rig.flows.flush()
  assert.equal(rig.executions.stored(run.id)?.state, 'running')
})

test('a turn the agent named and never reports still stops the Run in the end (#2947)', async (t) => {
  const { rig, orders, read, ended } = await started(t, { orderSeenMs: 400 })
  rig.onOrder = () => 'card-turn'
  rig.lastTurns.set('seat-1', 'prior-turn')
  await ended()
  assert.equal(orders(), 2)
  await quiet(2 * WAITS.orderBeginMs)
  await rig.flows.flush()
  assert.equal(read().state, 'running', 'the news of a named turn may be late')
  await until('the Run stopped', () => read().state !== 'running')
  assert.equal(read().state, 'stalled')
  assert.equal(read().reason, 'Card #1 was accepted by its Seat, but the agent did not report the turn. Open its conversation to see why.')
  assert.equal(orders(), 2, 'and it is not sent again')
})

test('a turn whose history leaves memory as it ends still answers its order (#2947)', async (t) => {
  const { rig, orders, ended } = await started(t)
  rig.lastTurns.set('seat-1', 'prior-turn')
  rig.onOrder = () => 'card-turn'
  await ended()
  assert.equal(orders(), 2)
  rig.lastTurns.set('seat-1', 'card-turn')
  const end = ended()
  rig.lastTurns.delete('seat-1')
  await end
  assert.equal(orders(), 3)
})

test('losing turn history while an acknowledged order is out does not send it twice (#2947)', async (t) => {
  const { rig, orders, ended, stopped } = await started(t)
  const { runtime, sessionId } = rig.sessionOf('seat-1')
  rig.onOrder = () => 'card-turn'
  rig.lastTurns.set('seat-1', 'prior-turn')
  await ended()
  assert.equal(orders(), 2)

  rig.lastTurns.delete('seat-1')
  assert.equal(rig.flows.orderPending(runtime, sessionId), true)
  await ended()
  assert.equal(orders(), 2, 'the acknowledged order is still out')

  rig.lastTurns.set('seat-1', 'unrelated-turn')
  await ended()
  assert.equal(orders(), 2, 'only the acknowledged turn answers the order')

  rig.onOrder = () => 'replacement-turn'
  await stopped(false)
  assert.equal(orders(), 3, 'the lost order can be handed back')

  rig.lastTurns.set('seat-1', 'replacement-turn')
  assert.equal(rig.flows.orderPending(runtime, sessionId), false)
  await ended()
  assert.equal(orders(), 4, 'the acknowledged turn ending allows a hand-back')
})

test('a stopped agent loses its acknowledged order while its conversation is still busy (#2947)', async (t) => {
  const rig = await goalRig(t, { executionOptions: WAITS })
  rig.onOrder = () => 'lost-turn'
  await rig.start(WRITE, AGENTS)
  await rig.flows.flush()
  const { runtime, sessionId } = rig.sessionOf('seat-1')
  rig.busySeats.add('seat-1')
  rig.agentIs = 'down'
  await rig.flows.agentStopped(runtime, sessionId, true, [])
  assert.equal(rig.flows.orderPending(runtime, sessionId), false)
})

test('a first order is watched when its Seat accepts it but the journal write fails (#2948)', async (t) => {
  const rig = await goalRig(t, { executionOptions: WAITS })
  const run = await rig.startTriggered(WRITE, AGENTS)
  rig.files.failOnce = (next) => next.operations.some((one) => one.key === 'turn:1:0' && one.state === 'finished')
  await rig.flows.resumeTriggered(run.id)
  assert.equal(rig.files.failOnce, null)
  assert.deepEqual(rig.events.filter((one) => one.startsWith('order:')), ['order:seat-1'])

  await quiet(2 * WAITS.orderBeginMs)
  await rig.flows.flush()
  const current = rig.executions.stored(run.id)!
  assert.equal(current.state, 'stalled')
  assert.match(current.reason ?? '', /the Seat took it but did not begin/)
})

test('a hand-back is watched when its Seat accepts it but the journal write fails (#2948)', async (t) => {
  const { rig, orders, read, ended } = await started(t)
  rig.lastTurns.set('seat-1', 'turn-1')
  rig.files.failOnce = (next) => next.operations.some((one) => one.key === 'turn:1:0:1' && one.state === 'finished')
  await assert.rejects(ended(), /the journal write failed/)
  assert.equal(orders(), 2)

  await quiet(2 * WAITS.orderBeginMs)
  await rig.flows.flush()
  assert.equal(read().state, 'stalled')
  assert.match(read().reason ?? '', /the Seat took it but did not begin/)
  assert.equal(orders(), 2)
})

test('an agent stopped in a different turn is said to have an open card (#2949)', async (t) => {
  for (const rearm of [0, 3]) {
    for (const running of ['card-turn', 'person-turn']) {
      const rig = await goalRig(t, { executionOptions: WAITS })
      rig.onOrder = () => 'card-turn'
      const run = await rig.start(WRITE.replace('name: Write', `name: Write\nrearm: ${rearm}`), AGENTS)
      await rig.flows.flush()
      const { runtime, sessionId } = rig.sessionOf('seat-1')
      rig.lastTurns.set('seat-1', running)
      rig.agentIs = 'down'
      rig.onReseat = () => { throw refusal('notRunning', 'the agent is not running') }
      const read = () => rig.executions.stored(run.id)!

      await rig.flows.agentStopped(runtime, sessionId, true, [running])
      await until('the Run stopped', () => read().state === 'stalled')
      const reason = running === 'card-turn' ? 'The agent stopped while it was working on card #1' : 'The agent stopped with card #1 still open'
      const end = rearm === 0 ? '. This Flow does not hand a card back, so it stopped there.' : ', and did not come back: the agent is not running.'
      assert.equal(read().reason, `${reason}${end} Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.`)
    }
  }
})

test('a cut-off turn reported before the agent stops is attributed to the order only by its ID (#2949)', async (t) => {
  const rig = await goalRig(t, { executionOptions: WAITS })
  rig.onOrder = () => 'card-turn'
  const run = await rig.start(WRITE, AGENTS)
  await rig.flows.flush()
  const { runtime, sessionId } = rig.sessionOf('seat-1')
  rig.lastTurns.set('seat-1', 'card-turn')
  rig.busySeats.add('seat-1')
  await rig.flows.reArm(runtime, sessionId)

  rig.lastTurns.set('seat-1', 'person-turn')
  rig.busySeats.delete('seat-1')
  rig.turnCutOff = true
  rig.onReseat = () => { rig.agentIs = 'down'; throw refusal('notRunning', 'the agent is not running') }
  const read = () => rig.executions.stored(run.id)!
  await rig.flows.reArm(runtime, sessionId)
  await until('the Run stopped', () => read().state === 'stalled')
  assert.equal(read().reason, 'The agent stopped with card #1 still open, and did not come back: the agent is not running. Its work so far is kept. Check the agent in Settings › Runtimes, then choose Run again.')
})

test('a pause while a conversation is opened again holds its card, and the release hands it back once (#2935)', async (t) => {
  for (const why of ['stopped', 'ended'] as const) {
    const rig = await goalRig(t, { executionOptions: WAITS })
    const run = await rig.startTriggered(WRITE, AGENTS)
    await rig.flows.resumeTriggered(run.id)
    await rig.flows.flush()
    const orders = () => rig.events.filter((one) => one === 'order:seat-1').length
    const { runtime, sessionId } = rig.sessionOf('seat-1')
    const sent = orders()
    rig.lastTurns.set('seat-1', 'turn-1')
    rig.onReseat = () => { rig.triggerGate = () => ({ reason: 'Every trigger is paused.', transient: true }) }
    if (why === 'stopped') await rig.flows.agentStopped(runtime, sessionId, true)
    else await rig.flows.reArm(runtime, sessionId)
    await quiet(150)
    assert.equal(orders(), sent, `${why}: nothing goes out under a pause`)
    assert.equal(rig.executions.runs().find((one) => one.id === run.id)!.state, 'running')
    rig.onReseat = null
    rig.triggerGate = null
    takesOrders(rig)
    await rig.flows.resumeTriggered(run.id)
    await quiet(150)
    assert.equal(orders(), sent + 1, `${why}: once`)
  }
})

test('an agent that stops while its Run is stopped or its card is done is left alone (#2935)', async (t) => {
  const { rig, run, orders, read, stopped } = await started(t)
  await rig.flows.stopRun(run.id, 'Not needed', 'person')
  await stopped()
  assert.equal(orders(), 1)
  assert.equal(read().state, 'stopped')
})

const TWO = `
version: 2
name: Two writers
roles:
  author: { kind: agent, uses: [writer, second], isolate: true }
seed: { role: author, title: Write }
rules: []
`
const ANSWER = { question: 'Which base branch?', answer: 'main' }

/** Two Seats at work on a card each: the first asks a question, the second is the one a stall could leave behind. */
const twoSeats = async (t: TestContext) => {
  const rig = await goalRig(t, { executionOptions: WAITS })
  const run = await rig.start(TWO, [...AGENTS, agent('second', ['done'])])
  await rig.flows.flush()
  const orders = (seat: string) => rig.events.filter((one) => one === `order:${seat}`).length
  assert.deepEqual([orders('seat-1'), orders('seat-2')], [1, 1])
  for (const seat of ['seat-1', 'seat-2']) { rig.lastTurns.set(seat, `${seat}-turn-1`); rig.busySeats.add(seat) }
  takesOrders(rig)
  const asker = rig.sessionOf('seat-1')
  const other = rig.sessionOf('seat-2')
  const read = () => rig.executions.runs().find((one) => one.id === run.id)!
  return {
    rig, run, orders, read, other,
    ask: async () => {
      assert.equal(await rig.flows.stopForQuestion(asker.runtime, asker.sessionId, QUESTION_STOP), true)
      assert.equal(read().state, 'stalled')
    },
    answer: () => {
      rig.busySeats.delete('seat-1')
      return rig.flows.answerQuestion(asker.runtime, asker.sessionId, ANSWER, async () => {})
    },
    inTurn: () => rig.flows.answeredInTurn(asker.runtime, asker.sessionId),
  }
}

for (const by of ['answer', 'kept answer', 'its own turn'] as const) {
  for (const left of ['waiting to connect', 'its turn ended', 'its agent stopped'] as const) {
    const what = `${by}, ${left}`
    test(`a question answered moves on a Seat its stall left waiting: ${what} (#2956)`, async (t) => {
      const { rig, run, orders, read, other, ask, answer, inTurn } = await twoSeats(t)
      if (left === 'waiting to connect') {
        rig.busySeats.delete('seat-2')
        rig.onReseat = () => { throw refusal('notRunning', 'the agent is not running') }
        await rig.flows.reArm(other.runtime, other.sessionId)
        rig.onReseat = null
      }
      await ask()
      if (left !== 'waiting to connect') {
        rig.busySeats.delete('seat-2')
        if (left === 'its turn ended') await rig.flows.reArm(other.runtime, other.sessionId)
        else await rig.flows.agentStopped(other.runtime, other.sessionId, true)
      }
      await quiet(80)
      assert.equal(orders('seat-2'), 1, `${what}: nothing goes out while the Run is stopped`)
      if (by === 'its own turn') await inTurn()
      else if (by === 'answer') assert.equal(await answer(), true)
      else {
        rig.failOrderTimes = 2
        await assert.rejects(answer(), /kept on the run/)
        await quiet(80)
        assert.equal(orders('seat-2'), 1, `${what}: nor while the answer is kept`)
        await rig.flows.continueAnswer(run.id)
      }
      assert.equal(read().state, 'running', what)
      await until(`${what}: the other card handed back`, () => orders('seat-2') === 2)
      await quiet(80)
      assert.equal(orders('seat-2'), 2, `${what}: once`)
      assert.equal(orders('seat-1'), by === 'its own turn' ? 1 : 2, `${what}: the Seat that asked hears its answer once`)
      assert.equal(read().state, 'running', what)
    })
  }
}

test('a question answered leaves a Seat still at work to its turn, and a Seat that is gone stops the Run (#2956)', async (t) => {
  {
    const { orders, read, ask, answer } = await twoSeats(t)
    await ask()
    assert.equal(await answer(), true)
    await quiet(120)
    assert.equal(orders('seat-2'), 1)
    assert.equal(read().state, 'running')
  }
  {
    const { rig, orders, read, ask, answer } = await twoSeats(t)
    await ask()
    rig.busySeats.delete('seat-2')
    rig.seats.set('seat-2', { ...rig.seats.get('seat-2')!, closed: { at: Date.now(), why: 'released' } })
    assert.equal(await answer(), true, 'the answer was delivered all the same')
    assert.equal(orders('seat-1'), 2)
    assert.equal(read().state, 'stalled')
    assert.match(read().reason ?? '', /^The Seat for card #2 is closed, and no other Seat can take its card\./)
  }
})

test('an acknowledged order lost while the Run waits for an answer is handed back once (#2956)', async (t) => {
  const { rig, orders, other, ask, answer } = await twoSeats(t)
  rig.busySeats.delete('seat-2')
  rig.onOrder = () => 'accepted-before-the-stall'
  await rig.flows.reArm(other.runtime, other.sessionId)
  assert.equal(orders('seat-2'), 2)

  await ask()
  assert.equal(rig.flows.orderPending(other.runtime, other.sessionId), true)
  await rig.flows.agentStopped(other.runtime, other.sessionId, false)
  assert.equal(rig.flows.orderPending(other.runtime, other.sessionId), false)
  await quiet(80)
  assert.equal(orders('seat-2'), 2)

  takesOrders(rig)
  assert.equal(await answer(), true)
  await until('the Seat got its lost order back', () => orders('seat-2') === 3)
  await quiet(80)
  assert.equal(orders('seat-2'), 3)
})

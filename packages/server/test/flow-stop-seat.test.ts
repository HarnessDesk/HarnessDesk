import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GoalView, SeatRecord } from '@harnessdesk/protocol'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'
import { claimed, desk, E2E, start, TASK } from './fixtures/flow-host-evidence.js'

/*
 * What a person can stop on a Team that waits for them: the whole run, though
 * it is stalled rather than going on, and one Seat on its own. Both record
 * first, let go through the release every Seat leaves by, and keep the work.
 */

const TWO = `version: 2
name: Review twice
roles:
  reviewer: { kind: agent, uses: [reviewer-a, reviewer-b], grant: read }
seed: { role: reviewer, title: Review it }
rules: []
`
const TWO_AGENTS = [agent('reviewer-a', ['approve']), agent('reviewer-b', ['approve'])]
const HOST = `version: 2
name: Investigation
inputs: { task: { label: Task } }
roles:
  researcher: { kind: agent, uses: [researcher], grant: edit, independentOf: [] }
  you: { kind: person, outcomes: [agreed] }
seed: { role: researcher, title: "{{task}}" }
rules:
  - { id: ask, on: researcher, when: { any: [gathered] }, then: { role: you, title: Decide } }
messaging: board-only
`
const after = <T>(events: readonly T[], from: number): readonly T[] => events.slice(from)

test('a run that waits for the person can be stopped: recorded, its Seats interrupted and let go, its cards kept', async t => {
  const rig = await goalRig(t)
  const run = await rig.start(TWO, TWO_AGENTS)
  const [first, second] = run.rounds[0]!.seats as [string, string]
  rig.busySeats.add(second)
  await rig.flows.stopSeat(run.goal, first)
  assert.equal(rig.flows.executionOf(run.id)?.state, 'stalled', 'the run waits for the person')
  const cards = rig.board(run.goal).intents.length
  const from = rig.events.length
  const stopped = await rig.flows.stopRun(run.id, 'Not needed any more.')
  assert.deepEqual([stopped.state, stopped.reason, stopped.end], ['stopped', 'Not needed any more.', { kind: 'stopped', by: 'person' }])
  assert.deepEqual(after(rig.events, from), [`interrupt:${second}`, `release:${second}`])
  assert.ok(run.rounds[0]!.seats.every(id => rig.seats.get(id)?.closed), 'no Seat is left open')
  assert.equal(rig.board(run.goal).intents.length, cards, 'every card is kept')
})

test('stopping a Seat that holds a card stalls its run first, and the turn it ends is handed nothing again', async t => {
  const rig = await goalRig(t)
  const run = await rig.start(TWO, TWO_AGENTS)
  const [first, second] = run.rounds[0]!.seats as [string, string]
  rig.turnsEndLater = true
  rig.busySeats.add(first)
  rig.busySeats.add(second)
  const from = rig.events.length
  await rig.flows.stopSeat(run.goal, first)
  const waiting = rig.flows.executionOf(run.id)!
  assert.equal(waiting.state, 'stalled')
  assert.match(waiting.reason ?? '', /^You stopped reviewer-a while it held card #\d+, so this run waits for you\. Stop the run, or run it again\.$/)
  assert.deepEqual(after(rig.events, from), [`interrupt:${first}`], 'its turn is still ending, so it is not let go yet')
  assert.match(waiting.pendingReleaseNote ?? '', /turn to end/)

  rig.busySeats.delete(first)
  const { runtime, sessionId } = rig.sessionOf(first)
  await rig.flows.reArm(runtime, sessionId)
  rig.flows.retryRelease(runtime, sessionId)
  await rig.flows.flush()
  assert.deepEqual(after(rig.events, from), [`interrupt:${first}`, `release:${first}`], 'let go once, never ordered again')
  assert.equal(rig.seats.get(second)?.closed, null, 'the other Seat is untouched')
})

test('stopping a Seat that blocked its own card stalls the run too, and never hands the card back to it', async t => {
  const rig = await goalRig(t)
  const run = await rig.start(TWO, TWO_AGENTS)
  const first = run.rounds[0]!.seats[0]!
  const card = run.rounds[0]!.cards[0]!
  const { runtime, sessionId } = rig.sessionOf(first)
  await rig.team.intentAction(run.goal, card, 'block', 'Waiting for the figures.')
  await rig.flows.flush()
  rig.turnsEndLater = true
  rig.busySeats.add(first)
  const from = rig.events.length
  await rig.flows.stopSeat(run.goal, first)
  assert.equal(rig.flows.executionOf(run.id)?.state, 'stalled')
  assert.match(rig.flows.executionOf(run.id)?.reason ?? '', new RegExp(`#${card}\\b`))
  rig.busySeats.delete(first)
  await rig.flows.reArm(runtime, sessionId)
  rig.flows.retryRelease(runtime, sessionId)
  await rig.flows.flush()
  assert.deepEqual(after(rig.events, from), [`interrupt:${first}`, `release:${first}`])
})

test('stopping a Seat of a run that waits for something else makes it wait for this too', async t => {
  const rig = await goalRig(t)
  const run = await rig.start(TWO, TWO_AGENTS)
  const [first, second] = run.rounds[0]!.seats as [string, string]
  await rig.flows.stopSeat(run.goal, first)
  assert.match(rig.flows.executionOf(run.id)?.reason ?? '', /^You stopped reviewer-a /)
  await rig.flows.stopSeat(run.goal, second)
  const waiting = rig.flows.executionOf(run.id)!
  assert.equal(waiting.state, 'stalled')
  assert.match(waiting.reason ?? '', /^You stopped reviewer-b /, 'the reason a reply would resume on is no longer the one recorded')
})

test('an answer kept for one Seat cannot put the run back to work while another card has nobody left', async t => {
  const rig = await goalRig(t)
  const run = await rig.start(TWO, TWO_AGENTS)
  const [first, second] = run.rounds[0]!.seats as [string, string]
  const card = run.rounds[0]!.cards[1]!
  const saved = rig.executions.stored(run.id)!
  await rig.files.save({ ...saved, state: 'stalled', reason: 'It is kept on this run.', keptAnswer: { at: 1, seat: second, card, question: 'Which?', answer: 'First', canContinue: true, refusal: null } })
  await rig.restart()
  assert.equal(rig.flows.executionOf(run.id)?.keptAnswer?.canContinue, true)
  await rig.flows.stopSeat(run.goal, first)
  const kept = rig.flows.executionOf(run.id)?.keptAnswer
  assert.deepEqual([kept?.answer, kept?.canContinue], ['First', false])
  assert.match(kept?.refusal ?? '', /^Card #\d+ has no Seat left to finish it/)
  await assert.rejects(rig.flows.continueAnswer(run.id), /has no Seat left to finish it/)
  assert.equal(rig.flows.executionOf(run.id)?.state, 'stalled')
})

test('stopping a Seat whose card is done leaves its run going', async t => {
  const rig = await goalRig(t)
  const run = await rig.start(TWO, TWO_AGENTS)
  const [first, second] = run.rounds[0]!.seats as [string, string]
  await rig.team.intentAction(run.goal, run.rounds[0]!.cards[0]!, 'done', undefined, 'approve')
  await rig.flows.flush()
  await rig.flows.stopSeat(run.goal, first)
  assert.ok(rig.seats.get(first)?.closed)
  assert.equal(rig.flows.executionOf(run.id)?.state, 'running')
  assert.equal(rig.seats.get(second)?.closed, null)
})

test('stopping a Seat refuses one of another Team before it touches anything', async t => {
  const rig = await goalRig(t)
  const run = await rig.start(TWO, TWO_AGENTS)
  const from = rig.events.length
  await assert.rejects(rig.flows.stopSeat('another-team', run.rounds[0]!.seats[0]!), /not kept on this Team/)
  assert.deepEqual(after(rig.events, from), [])
  assert.equal(rig.flows.executionOf(run.id)?.state, 'running')
})

test('over the wire, a Seat inside its turn is stopped where Remove refuses it, and the stalled run then stops', E2E, async t => {
  const d = await desk(t)
  const run = await start(d, HOST, TASK)
  const [card] = await claimed(d, run.goal, 'researcher', 1)
  const runtime = d.runtimes.find(one => one.info.id === card!.claim!.runtime)!
  const session = runtime.sessions.get(card!.claim!.sessionId)!
  const seats = async (): Promise<readonly SeatRecord[]> => (await d.host.call('goal/read', { goal: run.goal }) as GoalView).members
  const seat = (await seats())[0]!
  await assert.rejects(d.host.call('goal/release', { goal: run.goal, seat: seat.id }), /Stop this Seat's current turn/)
  await d.host.call('goal/seat/stop', { goal: run.goal, seat: seat.id })
  assert.equal(d.host.registry.get(runtime.info.id, session.id)?.running.size, 0, 'its turn ended')
  assert.deepEqual((await seats()).filter(one => one.id === seat.id && !one.closed), [], 'its Seat is closed')
  assert.ok(d.host.registry.get(runtime.info.id, session.id)?.session.turns.length, 'its conversation is kept')
  assert.equal((await d.host.call('flow/execution', { run: run.id })).state, 'stalled')

  const stopped = await d.host.call('flow/execution/stop', { run: run.id, reason: 'Enough.' })
  assert.deepEqual([stopped.state, stopped.reason], ['stopped', 'Enough.'])
  assert.equal((await d.host.call('goal/read', { goal: run.goal }) as GoalView).goal.state, 'open', 'the Team is not wrapped')
})

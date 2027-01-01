import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  agentAnswered, connectionGapsAfter, connectionWaitWords, cutTurn, itemId, mergeRead, reduceSession, runtimeId, sessionId, turnElapsedMs, turnId, turnOfflineMs,
  type AgentEvent, type AgentItem, type ConnectionGap, type Session, type Turn,
} from '../src/index.js'

/** A believable wall-clock instant: `believableInstant` refuses anything older than the app. */
const T0 = Date.UTC(2026, 11, 30, 12)
const MIN = 60_000

const id = sessionId('s1')
const at = turnId('t1')
const turn = (extra: Partial<Turn> = {}): Turn => ({ id: at, items: [], status: 'completed', startedAt: T0, completedAt: T0 + 6 * MIN, durationMs: 6 * MIN, ...extra })
const offline: AgentEvent = { type: 'error', sessionId: id, error: { message: 'Reconnecting... waiting for network', code: 'network', retrying: true, retry: { offline: true } } }
const slow: AgentEvent = { type: 'error', sessionId: id, error: { message: 'Reconnecting... 2/5', code: 'network', retrying: true, retry: { attempt: 2, of: 5 } } }
const limit: AgentEvent = { type: 'error', sessionId: id, error: { message: 'Usage limit', code: 'credits', retrying: false } }
const item = (type: AgentItem['type'], extra: object = {}): AgentItem => ({ id: itemId(type), type, ...extra }) as AgentItem
const answered: AgentEvent = { type: 'item/started', sessionId: id, turnId: at, item: item('assistantMessage', { text: '' }) }
const done = (status: Turn['status']): AgentEvent => ({ type: 'turn/completed', sessionId: id, turn: turn({ status }) })

/** The gaps after each event in turn, stamped at the given minutes. */
const heard = (events: readonly (readonly [number, AgentEvent])[]): readonly ConnectionGap[] =>
  events.reduce<readonly ConnectionGap[]>((gaps, [minute, event]) => connectionGapsAfter(gaps, event, T0 + minute * MIN) ?? gaps, [])

test('the connection goes once however many tries are told, and comes back with what the agent sends next', () => {
  assert.deepEqual(heard([[1, offline], [2, offline], [5, answered]]), [{ wentAt: T0 + MIN, backAt: T0 + 5 * MIN }])
  assert.deepEqual(heard([[1, offline], [2, answered], [3, offline], [4, answered]]), [{ wentAt: T0 + MIN, backAt: T0 + 2 * MIN }, { wentAt: T0 + 3 * MIN, backAt: T0 + 4 * MIN }])
})

test('a slow service or a full limit is not a lost connection', () => {
  assert.deepEqual(heard([[1, slow], [2, limit]]), [])
  // A try the chat no longer calls "No connection" ends the stretch.
  assert.deepEqual(heard([[1, offline], [3, slow]]), [{ wentAt: T0 + MIN, backAt: T0 + 3 * MIN }])
})

test('a turn that ends without the connection says so, and giving up is not coming back', () => {
  const gaveUp: AgentEvent = { type: 'error', sessionId: id, error: { message: 'No connection', code: 'network', retrying: false } }
  assert.deepEqual(heard([[1, offline], [4, gaveUp], [5, done('failed')]]), [{ wentAt: T0 + MIN, endedAt: T0 + 5 * MIN }])
  assert.deepEqual(heard([[1, offline], [5, done('interrupted')]]), [{ wentAt: T0 + MIN, endedAt: T0 + 5 * MIN }])
  assert.deepEqual(heard([[1, offline], [5, { type: 'session/closed', sessionId: id }]]), [{ wentAt: T0 + MIN, endedAt: T0 + 5 * MIN }])
  assert.deepEqual(heard([[1, offline], [5, done('completed')]]), [{ wentAt: T0 + MIN, backAt: T0 + 5 * MIN }])
})

test("what happens on this computer meanwhile is not the connection coming back", () => {
  for (const event of [
    { type: 'item/started', sessionId: id, turnId: at, item: item('userMessage', { content: [] }) },
    { type: 'item/delta', sessionId: id, turnId: at, itemId: itemId('c'), delta: { kind: 'commandOutput', chunk: 'ready' } },
    { type: 'item/completed', sessionId: id, turnId: at, item: item('command', { command: 'ls', status: 'completed' }) },
    { type: 'item/started', sessionId: id, turnId: at, item: item('notice', { text: 'x' }) },
  ] as AgentEvent[]) assert.equal(agentAnswered(event), false, JSON.stringify(event))
  assert.equal(agentAnswered({ type: 'item/delta', sessionId: id, turnId: at, itemId: itemId('a'), delta: { kind: 'assistantText', text: 'On' } }), true)
  // A compaction is a request to the model: one that finished got through.
  assert.equal(agentAnswered({ type: 'item/completed', sessionId: id, turnId: at, item: item('compaction') }), true)
  assert.equal(agentAnswered({ type: 'item/started', sessionId: id, turnId: at, item: item('compaction') }), false)
})

test('the time a turn worked leaves out the time without a connection, running or over', () => {
  const gaps = [{ wentAt: T0 + MIN, backAt: T0 + 5 * MIN }]
  assert.equal(turnElapsedMs(turn(), T0), 6 * MIN, 'no record, no claim')
  assert.equal(turnOfflineMs(turn(), T0), 0)
  assert.equal(turnElapsedMs(turn({ connectionGaps: gaps }), T0), 2 * MIN)
  const out = turn({ status: 'inProgress', completedAt: null, durationMs: null, connectionGaps: [{ wentAt: T0 + MIN }] })
  assert.equal(turnElapsedMs(out, T0 + 3 * MIN), MIN, 'the clock stands while the connection is away')
  assert.equal(turnElapsedMs(out, T0 + 9 * MIN), MIN)
  assert.equal(turnOfflineMs(out, T0 + 9 * MIN), 8 * MIN)
  // A turn over with an open gap and no end of its own claims nothing.
  assert.equal(turnOfflineMs(turn({ status: 'interrupted', completedAt: null, connectionGaps: [{ wentAt: T0 + MIN }] }), T0 + 9 * MIN), 0)
})

test('the wait is said only when there was one worth saying', () => {
  const waited = (ms: number) => connectionWaitWords(turn({ connectionGaps: [{ wentAt: T0 + MIN, backAt: T0 + MIN + ms }] }), T0)
  assert.equal(connectionWaitWords(turn(), T0), null)
  assert.equal(waited(9_000), null)
  assert.equal(waited(4 * MIN), '4m 0s without a connection')
})

test('a turn the app cuts off ends its wait where it ends', () => {
  const running = turn({ status: 'inProgress', completedAt: null, durationMs: null, connectionGaps: [{ wentAt: T0 + MIN }] })
  const cut = cutTurn(running, T0 + 3 * MIN)
  assert.deepEqual(cut.connectionGaps, [{ wentAt: T0 + MIN, endedAt: T0 + 3 * MIN }])
  assert.equal(turnElapsedMs(cut, T0 + 60 * MIN), MIN)
})

test('the waits stay on the turn through its end and through a read that has never heard of them', () => {
  const held: Session = {
    id, runtime: runtimeId('codex'), cwd: '/repo', status: { type: 'idle' }, createdAt: 1, updatedAt: 1, itemsLoaded: true,
    turns: [turn({ status: 'inProgress', completedAt: null, durationMs: null })],
  }
  const gaps = [{ wentAt: T0 + MIN, backAt: T0 + 5 * MIN }]
  const told = reduceSession(held, { type: 'turn/connection', sessionId: id, turnId: at, gaps })
  assert.deepEqual(told.turns[0]!.connectionGaps, gaps)
  assert.deepEqual(reduceSession(told, done('completed')).turns[0]!.connectionGaps, gaps)
  assert.deepEqual(mergeRead(told, { ...held, turns: [turn()] }).turns[0]!.connectionGaps, gaps)
  // A read taken before the connection came back cannot open the wait again.
  assert.deepEqual(mergeRead(told, { ...held, turns: [turn({ connectionGaps: [{ wentAt: T0 + MIN }] })] }).turns[0]!.connectionGaps, gaps)
})

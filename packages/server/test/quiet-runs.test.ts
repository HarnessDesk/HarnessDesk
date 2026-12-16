import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  approvalId, itemId, runtimeId, sessionId, sessionKey, turnId,
  type AgentEvent, type AgentItem, type SessionKey,
} from '@harnessdesk/protocol'

import { QuietRuns } from '../src/quiet-runs.js'

const runtime = runtimeId('fixture')
const session = sessionId('conversation')
const child = sessionId('helper')
const key = sessionKey(runtime, session)
const turn = { id: turnId('turn'), status: 'inProgress', items: [] } as const
const minute = 60_000
const command: AgentItem = { id: itemId('step'), type: 'command', status: 'inProgress', command: 'ls', cwd: '/work', actions: [], origin: 'agent' }
const tool: AgentItem = { id: itemId('tool'), type: 'toolCall', status: 'inProgress', tool: 'read', source: { kind: 'builtin' }, args: null }
const delegate: Extract<AgentItem, { type: 'subagent' }> = { id: itemId('delegate'), type: 'subagent', status: 'completed', action: 'spawn',
  members: [{ sessionId: child, state: 'running' }] }
const delta = (sessionId = session): AgentEvent => ({
  type: 'item/delta', sessionId, turnId: turn.id, itemId: itemId('text'), delta: { kind: 'assistantText', text: 'More' },
})

function fixture() {
  let now = 1000
  let schedules = 0
  const alarms = new Map<() => void, number>()
  const changes: { key: SessionKey; since: number | undefined }[] = []
  const tracker = new QuietRuns((key, since) => changes.push({ key, since }), {
    now: () => now,
    schedule: (delay, fire) => {
      schedules++
      alarms.set(fire, now + delay)
      assert.equal(alarms.size, 1)
      return () => { alarms.delete(fire) }
    },
  })
  const advance = (ms: number) => {
    const until = now + ms
    for (const [fire, at] of alarms) if (at <= until) { now = Math.max(now, at); alarms.delete(fire); fire() }
    now = until
  }
  const observe = (event: AgentEvent) => tracker.observe(runtime, event)
  const start = (sessionId = session) => observe({ type: 'turn/started', sessionId, turn })
  const item = (item: AgentItem, type: 'item/started' | 'item/completed' = 'item/started') => observe({ type, sessionId: session, turnId: turn.id, item })
  const link = (parent = session, helper = child) => observe({
    type: 'item/completed', sessionId: parent, turnId: turn.id,
    item: { ...delegate, members: [{ sessionId: helper, state: null }] },
  })
  return { tracker, changes, alarms, advance, observe, start, item, link, now: () => now,
    schedules: () => schedules, sleep: (ms: number) => { now += ms } }
}

test('streaming keeps the earlier wakeup and recomputes only when it fires', () => {
  const f = fixture()
  f.start()
  for (let i = 0; i < 20; i++) {
    f.advance(1000)
    f.observe(delta())
  }
  assert.equal(f.schedules(), 1)
  const activity = f.now()
  f.advance(5 * minute - 20_000)
  assert.equal(f.schedules(), 2)
  assert.deepEqual(f.changes, [])
  f.advance(20_000)
  assert.deepEqual(f.changes, [{ key, since: activity }])
})

test('streaming delays quiet and bookkeeping does not; a transition is sent once', () => {
  const f = fixture()
  f.observe({ type: 'session/status', sessionId: session, status: { type: 'active' } })
  f.advance(20 * minute)
  assert.equal(f.alarms.size, 0)
  f.start()
  f.advance(4 * minute)
  f.observe(delta())
  const lastActivity = f.now()
  f.advance(4 * minute)
  f.observe({ type: 'session/title', sessionId: session, title: 'A new title' })
  assert.deepEqual(f.changes, [])
  f.advance(minute)
  assert.deepEqual(f.changes, [{ key, since: lastActivity }])
  f.advance(30 * minute)
  assert.equal(f.changes.length, 1)
  f.observe(delta())
  assert.deepEqual(f.changes.at(-1), { key, since: undefined })
})

test('a command, tool or running helper gets fifteen minutes; the next short period starts when it finishes', () => {
  for (const step of [command, tool, delegate]) {
    const f = fixture()
    f.start()
    f.item(step)
    f.advance(15 * minute - 1)
    assert.equal(f.changes.length, 0, step.type)
    f.advance(1)
    assert.deepEqual(f.changes, [{ key, since: 1000 }])
    if (step.type === 'subagent')
      f.observe({ type: 'turn/completed', sessionId: child, turn: { ...turn, status: 'completed' } })
    else f.item({ ...step, status: 'completed' }, 'item/completed')
    f.advance(5 * minute - 1)
    assert.equal(f.changes.length, 2)
    f.advance(1)
    assert.equal(f.changes.at(-1)?.since, 1000 + 15 * minute)
  }
})

test('an approval or question from the conversation or a helper pauses it until the last answer', () => {
  const f = fixture()
  const question = approvalId('question')
  const permission = approvalId('permission')
  const decide = { outcome: 'abandoned', reason: 'Closed' } as const
  f.start()
  f.advance(5 * minute)
  f.observe({ type: 'approval/requested', approval: { type: 'userInput', id: question, sessionId: session, turnId: turn.id,
    requestedAt: f.now(), tool: 'ask', questions: [] } })
  f.link()
  f.observe({ type: 'approval/requested', approval: { type: 'command', id: permission, sessionId: child, turnId: turn.id,
    requestedAt: f.now(), command: 'ls', cwd: '/work', actions: [], options: [] } })
  assert.deepEqual(f.changes.at(-1), { key, since: undefined })
  f.advance(30 * minute)
  f.observe({ type: 'approval/resolved', approvalId: question, sessionId: session, resolution: decide })
  assert.equal(f.alarms.size, 0)
  f.observe({ type: 'approval/resolved', approvalId: permission, sessionId: child, resolution: decide })
  f.advance(5 * minute - 1)
  assert.equal(f.changes.length, 2)
  f.advance(1)
  assert.equal(f.changes.at(-1)?.since, f.now() - 5 * minute)
})

test('a helper delta, plan, diff and usage reset the same period', () => {
  const f = fixture()
  f.start()
  f.item(delegate, 'item/completed')
  for (const event of [
    delta(child),
    { type: 'turn/plan', sessionId: child, turnId: turn.id, steps: [] },
    { type: 'turn/diff', sessionId: child, turnId: turn.id, diff: '' },
    { type: 'usage/updated', sessionId: child, usage: { total: { input: 1 } } },
  ] as AgentEvent[]) {
    f.advance(14 * minute)
    f.observe(event)
    assert.deepEqual(f.changes, [])
  }
  f.advance(15 * minute)
  assert.equal(f.changes.at(-1)?.since, f.now() - 15 * minute)
})

test('a running background command alone renews and extends the next turn', () => {
  const f = fixture()
  f.start()
  f.observe({ type: 'session/tasks', sessionId: session, tasks: [{ id: 'job', kind: 'command', state: 'running', label: 'Build', stoppable: true }] })
  f.observe({ type: 'turn/completed', sessionId: session, turn: { ...turn, status: 'completed' } })
  f.observe({ type: 'session/status', sessionId: session, status: { type: 'idle' } })
  f.observe({ type: 'turn/started', sessionId: session, turn: { ...turn, id: turnId('next') } })
  f.advance(15 * minute - 1)
  assert.deepEqual(f.changes, [])
  f.advance(1)
  assert.deepEqual(f.changes, [{ key, since: 1000 }])
  f.observe({ type: 'session/tasks', sessionId: session, tasks: [] })
  const finished = f.now()
  assert.deepEqual(f.changes.at(-1), { key, since: undefined })
  f.advance(5 * minute)
  assert.deepEqual(f.changes.at(-1), { key, since: finished })
})

test('a running helper carries across turns and an update tagged with its original turn renews silence', () => {
  const f = fixture()
  f.start()
  f.item(delegate, 'item/completed')
  f.observe({ type: 'turn/completed', sessionId: session, turn: { ...turn, status: 'completed', items: [delegate] } })
  f.observe({ type: 'session/status', sessionId: session, status: { type: 'idle', subagentsRunning: true } })
  f.observe({ type: 'turn/started', sessionId: session, turn: { ...turn, id: turnId('next') } })
  f.advance(14 * minute)
  assert.deepEqual(f.changes, [])
  f.item(delegate, 'item/completed')
  const activity = f.now()
  f.advance(15 * minute - 1)
  assert.deepEqual(f.changes, [])
  f.advance(1)
  assert.deepEqual(f.changes, [{ key, since: activity }])
  f.item({ ...delegate, members: [{ sessionId: child, state: 'completed' }] }, 'item/completed')
  f.advance(5 * minute)
  assert.deepEqual(f.changes.at(-1), { key, since: f.now() - 5 * minute })
})

for (const end of ['answer', 'detach'] as const) test(`a helper question survives idle and turn completion until ${end}`, () => {
  const f = fixture()
  f.start()
  f.link()
  f.start(child)
  const id = approvalId('question')
  f.observe({ type: 'approval/requested', approval: { type: 'userInput', id, sessionId: child, turnId: turn.id,
    requestedAt: f.now(), tool: 'ask', questions: [] } })
  f.observe({ type: 'turn/completed', sessionId: child, turn: { ...turn, status: 'completed' } })
  f.observe({ type: 'session/status', sessionId: child, status: { type: 'idle' } })
  f.advance(20 * minute)
  assert.deepEqual(f.changes, [])
  if (end === 'answer') f.observe({ type: 'approval/resolved', approvalId: id, sessionId: child,
    resolution: { outcome: 'abandoned', reason: 'Withdrawn' } })
  else f.observe({ type: 'session/closed', sessionId: child })
  const activity = f.now()
  f.advance(5 * minute)
  assert.deepEqual(f.changes, [{ key, since: activity }])
})

test('reopening a parent still observes a question held by its attached helper', () => {
  const f = fixture()
  f.start()
  f.link()
  f.start(child)
  f.observe({ type: 'approval/requested', approval: { type: 'userInput', id: approvalId('question'), sessionId: child, turnId: turn.id,
    requestedAt: f.now(), tool: 'ask', questions: [] } })
  f.observe({ type: 'session/detached', sessionId: session })
  f.start()
  f.advance(16 * minute)
  assert.deepEqual(f.changes, [])
})

for (const wake of ['read', 'alarm'] as const) test(`a late ${wake} restarts every pending period and preserves existing Quiet`, () => {
  const f = fixture()
  const other = sessionId('other')
  const toolOwner = sessionId('tool-owner')
  const otherKey = sessionKey(runtime, other)
  const toolKey = sessionKey(runtime, toolOwner)
  f.start()
  f.advance(5 * minute)
  f.start(other)
  f.observe({ type: 'turn/started', sessionId: toolOwner, turn: { ...turn, items: [command] } })
  f.sleep(7 * minute)
  if (wake === 'alarm') f.advance(0)
  else f.tracker.reconcileWake()
  assert.equal(f.tracker.since(otherKey), undefined)
  assert.equal(f.tracker.since(key), 1000)
  const resumed = f.now()
  f.advance(5 * minute)
  assert.equal(f.tracker.since(otherKey), resumed)
  f.advance(10 * minute)
  assert.equal(f.tracker.since(toolKey), resumed)
})

test('reading a Quiet fact leaves due transitions to the shared alarm', () => {
  const f = fixture()
  const other = sessionId('other')
  f.start()
  f.start(other)
  f.sleep(6 * minute)
  assert.equal(f.tracker.since(key), undefined)
  assert.deepEqual(f.changes, [])
  f.advance(0)
  assert.deepEqual(f.changes, [{ key, since: 1000 }, { key: sessionKey(runtime, other), since: 1000 }])
})

test('completion, accepted stop and runtime exit clear quiet, with no alarm left behind', () => {
  const f = fixture()
  for (const end of [
    () => f.observe({ type: 'turn/completed', sessionId: session, turn: { ...turn, status: 'completed' } }),
    () => f.tracker.stopped(key)(),
    () => f.tracker.runtimeExited(runtime),
  ]) {
    const before = f.changes.length
    f.start()
    f.advance(5 * minute)
    end()
    assert.deepEqual(f.changes.at(-1), { key, since: undefined })
    assert.equal(f.changes.length, before + 2)
    assert.equal(f.alarms.size, 0)
    f.observe(delta())
    f.advance(20 * minute)
    assert.equal(f.changes.length, before + 2)
  }
})

test('Keep waiting applies to one quiet period; sessions share an alarm and stale actions do nothing', () => {
  const f = fixture()
  const other = sessionId('other')
  f.start()
  f.advance(minute)
  f.start(other)
  f.advance(4 * minute)
  f.tracker.keepWaiting(key, 1000)
  assert.equal(f.tracker.since(key), undefined)
  f.advance(minute)
  assert.equal(f.tracker.since(sessionKey(runtime, other)), 1000 + minute)
  f.advance(20 * minute)
  assert.equal(f.tracker.since(key), undefined)
  f.observe(delta())
  f.advance(5 * minute - 1)
  assert.equal(f.tracker.since(key), undefined)
  f.advance(1)
  f.tracker.keepWaiting(key, 1000)
  assert.equal(f.tracker.since(key), f.now() - 5 * minute)
})


test('nested helper activity reaches each live ancestor and a delayed stop leaves a new turn alone', () => {
  const f = fixture()
  const childKey = sessionKey(runtime, child)
  f.start()
  f.link()
  f.start(child)
  const nested = sessionId('nested')
  f.link(child, nested)
  f.advance(4 * minute)
  f.observe(delta(nested))
  f.advance(4 * minute)
  assert.equal(f.tracker.since(childKey), undefined)

  const accepted = f.tracker.stopped(key)
  const next = { ...turn, id: turnId('next') }
  f.observe({ type: 'turn/started', sessionId: session, turn: next })
  accepted()
  f.advance(5 * minute)
  assert.equal(f.tracker.since(key), undefined, 'the helper is still running during the next turn')
  f.advance(10 * minute)
  assert.equal(f.tracker.since(key), f.now() - 15 * minute)
})

// A consult is held to the read grant the desk gave it, and a person cannot give it another; and a Flow seat or a consult whose chain
// cannot be read keeps the limit it was given. The desk is built as `consult.test.ts` builds it.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import { CONSULT_GRANT, NO_LIMITS, type CapabilityGrant, type FlowRun, type GrantView, type SeatCeiling } from '@harnessdesk/protocol'

import type { QuestionTimers } from '../src/host.js'
import { openSessionDatabase } from '../src/session-database.js'
import { claimed, desk, E2E, start, TASK, type Desk } from './fixtures/flow-host-evidence.js'
import { HoldFake, type HoldSession } from './fixtures/hold-runtime.js'

const ASKS = `version: 2
name: "Ask, then fix"
description: "One fixer, who may ask another agent one question."
inputs:
  task:
    label: "Task"
roles:
  fixer:
    kind: agent
    uses: [implementer]
    grant: edit
    independentOf: []
    ask: { seats: [holdfake], times: 1, timeoutSeconds: 30 }
seed: { role: fixer, title: "{{task}}" }
rules: []
messaging: board-only
`

const manualTimers = (): QuestionTimers => {
  const live = new Map<number, { fire: () => void; ms: number }>()
  let next = 0
  return {
    setTimer: (fire, ms) => { next += 1; live.set(next, { fire, ms }); return next },
    clearTimer: (timer) => { live.delete(timer as number) },
  }
}

const asking = async (t: TestContext): Promise<{ readonly d: Desk; readonly holds: HoldFake; readonly caller: { readonly runtime: string; readonly sessionId: string } }> => {
  const d = await desk(t, undefined, { consultTimers: manualTimers() })
  const holds = new HoldFake('holdfake')
  d.host.register(holds)
  await holds.start()
  const run = await start(d, ASKS, TASK)
  const [card] = await claimed(d, run.goal, 'fixer', 1)
  return { d, holds, caller: { runtime: card!.claim!.runtime, sessionId: card!.claim!.sessionId } }
}

test('a consult has the read grant the desk gave it, and a person cannot give it another', E2E, async (t) => {
  const a = await asking(t)
  const grant: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: [] }
  let view: GrantView | undefined
  let told: SeatCeiling | null | undefined
  let refusal: string | null = 'not asked'
  a.holds.onSend = (session) => {
    void (async () => {
      const at = { runtime: 'holdfake' as never, sessionId: String(session.id) as never }
      view = await a.d.host.call('session/grant', at)
      told = (a.d.host.ceilingGate as unknown as { readonly port: { ceilingOf(runtime: string, sessionId: string): SeatCeiling | null } }).port.ceilingOf('holdfake', String(session.id))
      refusal = await a.d.host.call('session/grant/set', { ...at, grant }).then(() => null, (error: unknown) => (error instanceof Error ? error.message : String(error)))
      ;(session as HoldSession).finish('4')
    })()
  }
  await a.d.host.consultPlane.ask({ agent: 'holdfake', question: 'q', context: null }, a.caller)
  assert.deepEqual(view, { grant: CONSULT_GRANT, source: 'consult', editable: false, pending: false, dims: {} })
  assert.deepEqual(told, { level: 'read', hold: 'held' }, 'the desk itself holds a consult to read: that is proof of the level, whatever its agent says')
  assert.match(refusal ?? 'it was allowed', /A seat keeps the limits it was opened with/)
})

/** The ceiling the gate is told of a conversation, as the host answers it: the gate keeps its door to the host to itself. */
const toldOf = (d: Desk, runtime: string, sessionId: string): SeatCeiling | null =>
  (d.host.ceilingGate as unknown as { readonly port: { ceilingOf(runtime: string, sessionId: string): SeatCeiling | null } }).port.ceilingOf(runtime, sessionId)

/**
 * What the chain above a conversation looks like when it cannot be read: a grant stored on a conversation nothing here holds, and, for
 * the conversation, a recorded parent that nothing holds either. The runtime stores a grant, so something above may narrow it.
 */
const unreadableAbove = (t: TestContext, d: Desk): ((runtime: string, child: string) => void) => {
  const db = openSessionDatabase(join(d.stateDir, 'sessions.sqlite'))
  t.after(() => db.close())
  return (runtime, child) => {
    db.prepare('INSERT OR REPLACE INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(runtime, 'elsewhere', JSON.stringify({ ...NO_LIMITS, level: 'edit', write: [] }), 'person', 0)
    db.prepare('INSERT OR REPLACE INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(runtime, child, runtime, `above-${child}`)
  }
}
const PENDING: GrantView = { grant: null, source: 'none', editable: false, pending: true, dims: {} }

test('a consult whose chain cannot be read keeps the read the desk holds it to at the gate, as it did before a grant could be stored', E2E, async (t) => {
  const a = await asking(t)
  const unreadable = unreadableAbove(t, a.d)
  let view: GrantView | undefined
  let told: SeatCeiling | null | undefined
  a.holds.onSend = (session) => {
    void (async () => {
      try {
        unreadable('holdfake', String(session.id))
        view = await a.d.host.call('session/grant', { runtime: 'holdfake' as never, sessionId: String(session.id) as never })
        told = toldOf(a.d, 'holdfake', String(session.id))
      } finally { (session as HoldSession).finish('4') }
    })()
  }
  await a.d.host.consultPlane.ask({ agent: 'holdfake', question: 'q', context: null }, a.caller)
  assert.deepEqual(view, PENDING, 'what lies above the consult cannot be read')
  assert.deepEqual(told, { level: 'read', hold: 'held' }, 'and the gate is still told that the desk holds it to read')
})

const GATE_CHECK = `
name: Gate check
roles:
  worker:
    kind: agent
    seat: fake
    permission: read
    outcomes: [done]
    order: Do the one thing.
seed:
  role: worker
  title: The one thing
`

test("a flow's seat whose chain cannot be read keeps its role's permission at the gate, as it did before a grant could be stored", E2E, async (t) => {
  const d = await desk(t)
  const unreadable = unreadableAbove(t, d)
  const room = await d.host.teamPlane.createRoom(d.root, 'Gate room')
  const run = (await d.host.call('flow/start', { room: room.id, source: GATE_CHECK })) as FlowRun
  const [seat] = run.seats
  assert.ok(seat, 'the flow seated its role')
  const given = toldOf(d, seat.runtime, seat.sessionId)
  assert.deepEqual(given, { level: 'edit', hold: 'asked' }, 'the role is held to read, which is edit, and nothing proves it of its agent')
  unreadable(seat.runtime, seat.sessionId)
  assert.deepEqual(await d.host.call('session/grant', { runtime: seat.runtime as never, sessionId: seat.sessionId as never }), PENDING, 'what lies above the seat cannot be read now')
  assert.deepEqual(toldOf(d, seat.runtime, seat.sessionId), given, 'and the gate is still told what the flow gave its role')
})

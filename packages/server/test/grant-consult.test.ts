// A consult is held to the read grant the desk gave it, and a person cannot give it another. The desk is built as `consult.test.ts` builds it.
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'

import { CONSULT_GRANT, NO_LIMITS, type CapabilityGrant, type GrantView, type SeatCeiling } from '@harnessdesk/protocol'

import type { QuestionTimers } from '../src/host.js'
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

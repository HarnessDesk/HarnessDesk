import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { DatabaseSync } from 'node:sqlite'

import { NO_LIMITS, type CapabilityGrant } from '@harnessdesk/protocol'

import type { QuestionTimers } from '../src/host.js'
import { openSessionDatabase } from '../src/session-database.js'
import { claimed, desk, E2E, start, TASK, type Desk } from './fixtures/flow-host-evidence.js'
import { HoldFake, type HoldSession } from './fixtures/hold-runtime.js'

/*
 * `ask_agent` on a real desk, held to what a conversation's limits say of whom it may ask (`delegate`). The rules in order are
 * `grant-delegate.test.ts` and `consult-plane.test.ts`; this file is the host's half: the grant read the way the desk tools' gate
 * reads it (`#gateGrantOf`), so a conversation whose limits cannot be read to the top delegates to nobody, and the role's own list
 * is something a grant can only narrow.
 */

const FLOW = `version: 2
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

const idleTimers = (): QuestionTimers => {
  let next = 0
  const live = new Map<number, () => void>()
  return { setTimer: (fire) => { next += 1; live.set(next, fire); return next }, clearTimer: (timer) => { live.delete(timer as number) } }
}

interface Asking {
  readonly d: Desk
  readonly holds: HoldFake
  readonly caller: { readonly runtime: string; readonly sessionId: string }
}

/** A desk with a running fixer seat that may ask `holdfake`, and nobody else. */
const asking = async (t: TestContext): Promise<Asking> => {
  const d = await desk(t, undefined, { consultTimers: idleTimers() })
  const holds = new HoldFake('holdfake')
  d.host.register(holds)
  await holds.start()
  const run = await start(d, FLOW, TASK)
  const [card] = await claimed(d, run.goal, 'fixer', 1)
  return { d, holds, caller: { runtime: card!.claim!.runtime, sessionId: card!.claim!.sessionId } }
}

/** A grant row and an edge, written straight into the index, as a backup or an older desk leaves them. */
const index = (a: Asking, write: (db: DatabaseSync) => void): void => {
  const db = openSessionDatabase(join(a.d.stateDir, 'sessions.sqlite'))
  try { write(db) } finally { db.close() }
}
const rowFor = (db: DatabaseSync, runtime: string, id: string, grant: CapabilityGrant): void => {
  db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run(runtime, id, JSON.stringify(grant), 'person', 0)
}
const edgeFor = (db: DatabaseSync, runtime: string, id: string, parent: string): void => {
  db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)').run(runtime, id, runtime, parent)
}

const refusal = (expected: string, message: RegExp) => (error: unknown): boolean =>
  (error as { wireCode?: string }).wireCode === expected && message.test((error as Error).message)

const answerWith = (holds: HoldFake, text: string): void => {
  holds.onSend = (session) => { setImmediate(() => (session as HoldSession).finish(text)) }
}

test('a stored delegate that names nobody the role may ask withholds ask_agent and refuses the ask before anything opens', E2E, async (t) => {
  const a = await asking(t)
  answerWith(a.holds, '4') // so an ask that is wrongly let through is answered and fails the test, not left to wait
  assert.deepEqual(a.d.host.withheldTools(a.caller), [], 'without a stored limit the seat is offered the tool, as before')
  index(a, (db) => rowFor(db, a.caller.runtime, a.caller.sessionId, { ...NO_LIMITS, delegate: ['somebody-else'] }))
  assert.deepEqual(a.d.host.withheldTools(a.caller), ['ask_agent'], 'its limits name nobody its role lets it ask')
  await assert.rejects(a.d.host.consultPlane.ask({ agent: 'holdfake', question: 'q', context: null }, a.caller),
    refusal('askNotAllowed', /may not ask another agent/))
  assert.equal(a.holds.createOptions.length, 0, 'the refused ask opened nothing')
})

test('a stored delegate that names the role\'s agent leaves the tool offered, and one wider than the role adds nobody', E2E, async (t) => {
  const a = await asking(t)
  answerWith(a.holds, '4')
  index(a, (db) => rowFor(db, a.caller.runtime, a.caller.sessionId, { ...NO_LIMITS, delegate: ['holdfake', 'fake'] }))
  assert.deepEqual(a.d.host.withheldTools(a.caller), [], 'the role\'s agent is named, so the tool is offered')
  await assert.rejects(a.d.host.consultPlane.ask({ agent: 'fake', question: 'q', context: null }, a.caller),
    refusal('askNotAllowed', /may ask only: holdfake/))
  assert.equal(a.holds.createOptions.length, 0, 'a name the limits allow but the role does not is refused as it was')
  const answer = await a.d.host.consultPlane.ask({ agent: 'holdfake', question: 'What is 2+2?', context: null }, a.caller)
  assert.equal(answer.text, '4')
})

test('a stored limit that leaves delegate as any changes nothing of whom the seat may ask', E2E, async (t) => {
  const a = await asking(t)
  answerWith(a.holds, '4')
  index(a, (db) => rowFor(db, a.caller.runtime, a.caller.sessionId, { ...NO_LIMITS, level: 'read', write: [a.d.root] }))
  assert.deepEqual(a.d.host.withheldTools(a.caller), [])
  assert.equal((await a.d.host.consultPlane.ask({ agent: 'holdfake', question: 'q', context: null }, a.caller)).text, '4')
})

test('a seat whose limits cannot be read to the top delegates to nobody: the tool is withheld and the ask is refused', E2E, async (t) => {
  const a = await asking(t)
  answerWith(a.holds, '4')
  index(a, (db) => {
    // A conversation above it that the desk has no place for, and one limit somewhere in the runtime, so what is above may narrow it.
    rowFor(db, a.caller.runtime, 'unrelated-chat', { ...NO_LIMITS, write: [a.d.root] })
    edgeFor(db, a.caller.runtime, a.caller.sessionId, 'ghost-above')
  })
  assert.deepEqual(a.d.host.withheldTools(a.caller), ['ask_agent'])
  await assert.rejects(a.d.host.consultPlane.ask({ agent: 'holdfake', question: 'q', context: null }, a.caller),
    refusal('askNotAllowed', /may not ask another agent/))
  assert.equal(a.holds.createOptions.length, 0)
})

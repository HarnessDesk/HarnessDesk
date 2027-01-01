import assert from 'node:assert/strict'
import { test } from 'node:test'

import { checkRetryRefusal } from '@harnessdesk/protocol'

import { checkAttemptsOf } from '../src/evidence/check-attempts.js'
import { TAIL_LIMIT } from '../src/evidence/records.js'
import { CHECK_CWD_OUTSIDE, CHECK_IN_PROJECT_FROM_AWAY, SEAT_IN_PROJECT_FROM_AWAY, sourceDigest } from '../src/flow-execution.js'
import { executionOf } from '../src/flow-recovery.js'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'

/*
 * A v2 check step runs through the same bounded runner a person's own check
 * uses, records its result as evidence before the card is marked done, and
 * never runs the same command twice without a person's consent.
 */

const CHECK_FLOW = `
version: 2
name: One writer, one gate
roles:
  author: { kind: agent, uses: writer }
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass, "2": fail }, otherwise: fail, timeout: 30 }
seed: { role: author, title: Write it }
rules:
  - { id: check, on: author, when: { every: [done] }, then: { role: gate, title: Verify } }
`

/** The two that start work away from the desk. Both are promised that it never happens in the project's own folder. */
const AWAY = [
  { via: 'phone', client: 'device-1', name: 'Jane’s phone', request: '6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a01' },
  { via: 'browser', client: 'device-3', name: 'Chrome on macOS', request: '6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a02' },
  { via: 'assistant', client: 'device-2', name: 'Example Assistant', request: '6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a03' },
] as const

const checks = (events: readonly string[]) => events.filter((one) => one.startsWith('check:'))

test('a check retains its output and waits for durable evidence before completing the card', async (t) => {
  const rig = await goalRig(t)
  rig.checkOutcomes.set('pnpm verify', { exit: 2, timedOut: false, tail: 'FAIL: 1 test' })
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  assert.deepEqual(checks(rig.events), ['check:pnpm verify'], 'the exact command ran, once')
  const board = rig.board(run.goal)
  const gate = board.intents.find((one) => one.role === 'gate')
  assert.equal(gate?.state, 'done')
  assert.equal(gate?.outcome, 'fail', 'a fresh failure defeats the default, mapped by the exact exit code')
  const completed = board.channel.find(one => one.kind === 'signal' && one.intent === gate?.id && one.signal === 'completed')
  assert.ok(completed?.kind === 'signal')
  assert.deepEqual(completed.by, { kind: 'flow', name: 'One writer, one gate' })
  assert.equal(completed.detail, 'check answered fail')
})

test('a failed check hands its bounded output to the writer it sends back', async t => {
  const rig = await goalRig(t)
  const output = 'test progress '.repeat(100) + '\nFAIL: Cart total should include tax'
  rig.checkOutcomes.set('pnpm verify', { exit: 2, timedOut: false, tail: output })
  const run = await rig.start(CHECK_FLOW + '  - { id: fix, on: gate, when: { every: [fail] }, then: { role: author, title: Fix the failed check } }\n', [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()

  const cards = rig.board(run.goal).intents
  assert.deepEqual(cards.map(card => card.role), ['author', 'gate', 'author'])
  assert.equal(cards[2]!.state, 'claimed')
  assert.ok([...rig.orderTexts.values()].flat().some(text => text.includes('Fix the failed check') && text.includes(output)))
  rig.checkOutcomes.set('pnpm verify', { exit: 0, timedOut: false, tail: 'PASS' })
  await rig.flows.retryCheck(run.id, cards[1]!.id)
  await rig.flows.flush()
  const retried = rig.board(run.goal).intents
  assert.equal(retried[1]!.outcome, 'pass')
  assert.equal(retried[1]!.handoff, null, 'the passing check clears the old failure from its card')
  assert.deepEqual(retried[2], cards[2], 'the writer has already started the repair')
})

test('a failed check’s card says when only the end of its output was kept', async t => {
  const rig = await goalRig(t)
  rig.checkOutcomes.set('pnpm verify', { exit: 2, timedOut: false, tail: 'x'.repeat(TAIL_LIMIT - 6) + '\nboom\n' })
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  assert.match(gate.handoff ?? '', /^Check output, its end only:\n/)
})

test('a finished check records how its command ended, and a card says when the desk kept only the end', async t => {
  const rig = await goalRig(t)
  rig.checkOutcomes.set('pnpm verify', { exit: 2, timedOut: false, tail: 'short, though only the end\n', cut: true })
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  assert.match(gate.handoff ?? '', /^Check output, its end only:\n/)
  const ran = rig.flows.executionOf(run.id)!.operations.find((one) => one.kind === 'check' && one.card === gate.id)!
  assert.deepEqual([ran.state, ran.exit, ran.timedOut], ['finished', 2, false])
})

test('a check whose evidence cannot be saved stalls the run rather than completing on an unsaved fact', async (t) => {
  const rig = await goalRig(t)
  rig.checkEvidenceFails = true
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const board = rig.board(run.goal)
  assert.equal(board.intents.find((one) => one.role === 'gate')?.state, 'open', 'the gate card was never marked done')
  const execution = rig.flows.executionsFor(run.goal)[0]!
  assert.equal(execution.state, 'stalled')
  assert.match(execution.reason ?? '', /evidence could not be saved/)
})

test('restart never repeats a started check without a person’s consent', async (t) => {
  const rig = await goalRig(t)
  // Simulates the desk dying between the check finishing and that being saved:
  // the save that would persist "finished" never lands, so the file stops at "started".
  rig.files.dieWhen = (stored) => stored.operations.some((one) => one.key.startsWith('check:') && one.state === 'finished')
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1')).catch(() => {})
  await rig.flows.flush().catch(() => {})

  const restarted = await rig.restart()
  await restarted.flows.load()
  await restarted.flows.flush()
  const board = rig.board(run.goal)
  const gate = board.intents.find((one) => one.role === 'gate')
  // Either it finished before the simulated crash (nothing to reconcile) or it is
  // held uncertain for a person — either way the command is not silently repeated.
  if (gate?.state !== 'done') {
    const execution = restarted.executions.stored(run.id)!
    assert.equal(execution.state, 'stalled')
    assert.match(execution.reason ?? '', /interrupted|Run again/)
  }
  assert.deepEqual([...new Set(checks(rig.events))], ['check:pnpm verify'], 'the command text never ran more than once')
})

for (const afterCard of [false, true]) test(`restart replays a finished check result after ${afterCard ? 'the card save' : 'the operation save'} without repeating the command`, async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo', { at: 'a'.repeat(40), dirty: false })
  rig.checkOutcomes.set('pnpm verify', { exit: 2, timedOut: false, tail: 'FAIL: retained output' })
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  const save = rig.files.save.bind(rig.files)
  rig.files.save = async (stored) => {
    const finished = stored.operations.some((one) => one.key.startsWith('check:') && one.state === 'finished')
    const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')
    if (finished && afterCard && gate?.state === 'done') {
      rig.files.dead = true
      throw new Error('desk stopped after card save')
    }
    await save(stored)
    if (finished && !afterCard) {
      rig.files.dead = true
      throw new Error('desk stopped after operation save')
    }
  }
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1')).catch(() => {})
  await rig.flows.flush().catch(() => {})
  assert.equal(rig.board(run.goal).intents.find((one) => one.role === 'gate')?.state, afterCard ? 'done' : 'open')
  await rig.restart()
  await rig.flows.resume()
  await rig.flows.flush()
  const board = rig.board(run.goal)
  const gate = board.intents.find((one) => one.role === 'gate')!
  assert.equal(gate.state, 'done')
  assert.equal(gate.outcome, 'fail')
  assert.ok((rig.facts.get(run.goal) ?? []).some((one) => one.fact.kind === 'check' && one.fact.tail === 'FAIL: retained output'))
  assert.equal(board.channel.filter((one) => one.kind === 'signal' && one.signal === 'completed' && one.intent === gate.id).length, 1)
  assert.deepEqual(checks(rig.events), ['check:pnpm verify'])
  assert.equal(rig.flows.executionOf(run.id)!.state, 'settled')
})

test('restart applies a recorded check completion while its run waits for a person', async (t) => {
  const rig = await goalRig(t)
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  await rig.team.intentAction(run.goal, gate.id, 'reopen')
  const stored = rig.executions.stored(run.id)!
  const operation = stored.operations.find((one) => one.kind === 'check')!
  await rig.files.save({ ...stored, state: 'stalled', reason: 'Waiting for a person',
    checkCompletions: { [operation.key]: { outcome: 'pass', tail: '' } } })
  await rig.restart()
  await rig.flows.flush()
  assert.equal(rig.board(run.goal).intents.find((one) => one.id === gate.id)!.state, 'done')
  assert.equal(rig.flows.executionOf(run.id)!.state, 'stalled')
  assert.deepEqual(checks(rig.events), ['check:pnpm verify'])
})

test('an authorized retry clears the earlier pending completion before its command starts', async (t) => {
  const rig = await goalRig(t)
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  let holdCleanup = true
  const save = rig.files.save.bind(rig.files)
  rig.files.save = async (stored) => {
    if (holdCleanup && stored.operations.some((one) => one.kind === 'check' && one.state === 'finished') &&
      Object.keys(stored.checkCompletions ?? {}).length === 0) throw new Error('completion cleanup save failed')
    await save(stored)
  }
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  assert.equal(Object.keys(rig.executions.stored(run.id)!.checkCompletions ?? {}).length, 1)
  holdCleanup = false
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  rig.checksRunUntilStopped = () => {}
  try {
    await rig.flows.retryCheck(run.id, gate.id)
    const entry = (await rig.files.list()).find((one) => (one.raw as { id: string }).id === run.id)!
    assert.doesNotThrow(() => executionOf(entry.raw), 'the started retry remains readable after a restart')
    assert.deepEqual(rig.executions.stored(run.id)!.checkCompletions, {})
  } finally {
    await rig.flows.stopRun(run.id)
    await rig.flows.flush()
  }
})

test('a check cwd is confined to the project: `../` and an absolute path both refuse', async (t) => {
  for (const cwd of ['../../etc', '/etc']) {
    const rig = await goalRig(t)
    const flow = CHECK_FLOW.replace('otherwise: fail, timeout: 30', `otherwise: fail, timeout: 30, cwd: "${cwd}"`)
    const run = await rig.start(flow, [agent('writer', ['done'])])
    await rig.flows.flush()
    await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
    await rig.flows.flush()
    assert.deepEqual(checks(rig.events), [], `no command ran for cwd ${cwd}`)
    const execution = rig.flows.executionsFor(run.goal)[0]!
    assert.equal(execution.state, 'stalled')
    assert.equal(execution.reason, CHECK_CWD_OUTSIDE)
  }
})

test('a check run through a fresh evidence append leaves an exact, distinct fact each time the round reopens', async (t) => {
  const LOOP = `
version: 2
name: Fix then gate, repeatedly
roles:
  author: { kind: agent, uses: writer }
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }
  person: { kind: person, outcomes: [done] }
seed: { role: author, title: Write it }
rules:
  - { id: check, on: author, when: { every: [done] }, then: { role: gate, title: Verify } }
  - { id: pass, on: gate, when: { every: [pass] }, then: { role: person, title: Ship it } }
  - { id: fail, on: gate, when: { every: [fail] }, then: { role: author, title: Fix it } }
budget: { rounds: 5, without-progress: 2 }
`
  const rig = await goalRig(t)
  rig.checkOutcomes.set('pnpm verify', { exit: 1, timedOut: false, tail: 'still red' })
  const run = await rig.start(LOOP, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  assert.deepEqual(checks(rig.events), ['check:pnpm verify'])
  let board = rig.board(run.goal)
  assert.equal(board.intents.find((one) => one.role === 'gate')?.outcome, 'fail')
  const fixCard = board.intents.find((one) => one.role === 'author' && one.id !== 1)
  assert.ok(fixCard, 'a fix round opened after the failing gate')

  rig.checkOutcomes.set('pnpm verify', { exit: 0, timedOut: false, tail: '' })
  await rig.team.complete(fixCard!.id, { outcome: 'done' }, rig.sessionOf(`seat-${rig.seats.size}`))
  await rig.flows.flush()
  assert.deepEqual(checks(rig.events), ['check:pnpm verify', 'check:pnpm verify'], 'the same command ran again, once, for the new round')
  board = rig.board(run.goal)
  const gates = board.intents.filter((one) => one.role === 'gate')
  assert.equal(gates.length, 2, 'each round got its own gate card')
  assert.deepEqual(gates.map((one) => one.outcome), ['fail', 'pass'])
})

/*
 * Two isolated writers, one gate with no explicit cwd: the gate must fan out
 * over each writer's own checkout — one card and one fact per revision —
 * never pick one of the two arbitrarily by running a single aggregate card
 * in a checkout neither writer actually worked in.
 */
const FAN_OUT_FLOW = `
version: 2
name: Two writers, one gate
roles:
  author: { kind: agent, uses: writer, count: 2, isolate: true, grant: edit }
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }
seed: { role: author, title: Write it }
rules:
  - { id: check, on: author, when: { every: [done] }, then: { role: gate, title: Verify } }
`

test('a check with no explicit cwd fans out over each predecessor subject: one card and fact per revision', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo/.lanes/1', { at: 'sha-writer-1', dirty: false })
  rig.heads.set('/repo/.lanes/2', { at: 'sha-writer-2', dirty: false })
  const run = await rig.start(FAN_OUT_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.team.complete(2, { outcome: 'done' }, rig.sessionOf('seat-2'))
  await rig.flows.flush()

  assert.deepEqual(checks(rig.events), ['check:pnpm verify', 'check:pnpm verify'], 'the command ran once per subject, not once in total')
  assert.deepEqual(rig.checkCwds, ['/repo/.lanes/1', '/repo/.lanes/2'], 'each ran in its own predecessor checkout, never a shared or arbitrary one')
  const board = rig.board(run.goal)
  const gates = board.intents.filter((one) => one.role === 'gate')
  assert.equal(gates.length, 2, 'one card per subject — never one aggregate card standing in for both')
  assert.ok(gates.every((one) => one.state === 'done'))
  // Each fact is bound to its own revision, not the other subject's.
  const contexts = rig.checkContexts.map((raw) => JSON.parse(raw!) as { subjects: readonly { at: string; cwd: string }[] })
  assert.deepEqual(contexts.map((one) => one.subjects.map((s) => s.at)), [['sha-writer-1', 'sha-writer-2'], ['sha-writer-1', 'sha-writer-2']])
})

test('a check with no predecessor subject keeps one aggregate card in the Goal checkout', async (t) => {
  // A seed check — no predecessor round at all — is the other way width stays
  // 1 with no explicit `cwd`: there is nothing to fan out over.
  const rig = await goalRig(t)
  const flow = `
version: 2
name: Gate first
roles:
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }
  person: { kind: person, outcomes: [done] }
seed: { role: gate, title: Verify }
rules:
  - { id: pass, on: gate, when: { every: [pass] }, then: { role: person, title: Ship it } }
`
  const run = await rig.start(flow, [])
  await rig.flows.flush()
  assert.deepEqual(checks(rig.events), ['check:pnpm verify'], 'exactly one aggregate command')
  assert.deepEqual(rig.checkCwds, ['/repo'], 'in the Goal checkout, having no predecessor subject to fan out over')
  const board = rig.board(run.goal)
  assert.equal(board.intents.filter((one) => one.role === 'gate').length, 1, 'one aggregate card')
  const context = JSON.parse(rig.checkContexts[0]!) as { subjects: readonly unknown[] }
  assert.deepEqual(context.subjects, [], 'no subject exists yet to report')
})

test('a Run started away from the desk never runs a check in the project’s own folder: with no work of its own to run on, the check is refused', async (t) => {
  const seedCheck = `
version: 2
name: Gate first
roles:
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }
  person: { kind: person, outcomes: [done] }
seed: { role: gate, title: Verify }
rules:
  - { id: pass, on: gate, when: { every: [pass] }, then: { role: person, title: Ship it } }
`
  for (const startedBy of AWAY) for (const flow of [seedCheck, seedCheck.replace('timeout: 30 }', 'timeout: 30, cwd: "packages/app" }')]) {
    const rig = await goalRig(t)
    const run = await rig.flows.startGoal({
      root: '/repo', sentence: 'Finish the change', source: flow, sourcePath: null, compiled: rig.compile(flow, []),
      authorization: { sourceDigest: sourceDigest(flow), commandDigest: sourceDigest(''), approvedAt: 1 }, startedBy,
    })
    await rig.flows.flush()
    assert.deepEqual(checks(rig.events), [], 'no command ran')
    assert.deepEqual(rig.checkCwds, [], 'and none in the project’s folder')
    const execution = rig.flows.executionsFor(run.goal)[0]!
    assert.equal(execution.startedBy?.via, startedBy.via)
    assert.equal(execution.state, 'stalled')
    assert.equal(execution.reason, CHECK_IN_PROJECT_FROM_AWAY)
  }
  // The same Flow started at the desk runs where it always has.
  const rig = await goalRig(t)
  await rig.start(seedCheck, [])
  await rig.flows.flush()
  assert.deepEqual(rig.checkCwds, ['/repo'])
})

test('a Run started away from the desk never opens a seat in the project’s own folder: a reader with no work to be handed is refused before it opens', async (t) => {
  // An isolated writer, a rule with no `when`, a reader that shares whatever it is handed, and then the check.
  const flow = `
version: 2
name: Write, look, check
roles:
  writer: { kind: agent, uses: writer, isolate: true, grant: edit }
  reader: { kind: agent, uses: reader, grant: read }
  verify: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }
seed: { role: writer, title: Write it }
rules:
  - { id: next, on: writer, then: { role: reader, title: Look at it } }
  - { id: check, on: reader, when: { every: [done] }, then: { role: verify, title: Check it } }
`
  const agents = [agent('writer', ['done']), agent('reader', ['done'])]
  const started = async (startedBy?: (typeof AWAY)[number]) => {
    const rig = await goalRig(t)
    const run = await rig.flows.startGoal({
      root: '/repo', sentence: 'Finish the change', source: flow, sourcePath: null, compiled: rig.compile(flow, agents),
      authorization: { sourceDigest: sourceDigest(flow), commandDigest: sourceDigest(''), approvedAt: 1 }, ...(startedBy ? { startedBy } : {}),
    })
    await rig.flows.flush()
    // The person abandons the writer's card. The rule after it has no `when`, so the Flow goes on with nothing to hand the reader.
    const writer = rig.board(run.goal).intents.find((card) => card.role === 'writer')!
    await rig.team.intentAction(run.goal, writer.id, 'abandon')
    await rig.flows.flush()
    return { rig, execution: rig.flows.executionsFor(run.goal)[0]! }
  }
  for (const startedBy of AWAY) {
    const away = await started(startedBy)
    assert.deepEqual([...away.rig.seats.values()].map((seat) => seat.checkout.cwd), ['/repo/.lanes/1'], 'only the writer was seated, in a checkout of its own')
    assert.equal(away.execution.state, 'stalled')
    assert.equal(away.execution.reason, SEAT_IN_PROJECT_FROM_AWAY)
    assert.deepEqual(checks(away.rig.events), [], 'and no check ran')
  }
  // The same Flow started at the desk seats the reader where it always has.
  const desk = await started()
  assert.deepEqual([...desk.rig.seats.values()].map((seat) => seat.checkout.cwd), ['/repo/.lanes/1', '/repo'])
})

test('a start whose Team could not be made is settled then and there, not left running until a restart', async (t) => {
  const byPhone = { via: 'phone', client: 'device-1', name: 'Jane’s phone', request: '6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a21' } as const
  const agents = [agent('writer', ['done'])]
  const start = (rig: Awaited<ReturnType<typeof goalRig>>, startedBy?: typeof byPhone) => rig.flows.startGoal({
    root: '/repo', sentence: 'Finish the change', source: CHECK_FLOW, sourcePath: null, compiled: rig.compile(CHECK_FLOW, agents),
    authorization: { sourceDigest: sourceDigest(CHECK_FLOW), commandDigest: sourceDigest(''), approvedAt: 1 }, ...(startedBy ? { startedBy } : {}),
  })
  // Whoever asked may no longer start it by the time its Team is to be made: no Team, the Run stopped with that reason,
  // and the reason is what the caller hears. Also when the project went first: what the person did is the reason to give.
  for (const goalFails of [null, 'before'] as const) {
    const withdrawn = await goalRig(t)
    withdrawn.goalFails = goalFails
    let asked = 0
    const refusal = new Error('This phone is no longer allowed to start work on this computer.')
    await assert.rejects(withdrawn.flows.startGoal({
      root: '/repo', sentence: 'Finish the change', source: CHECK_FLOW, sourcePath: null, compiled: withdrawn.compile(CHECK_FLOW, agents),
      authorization: { sourceDigest: sourceDigest(CHECK_FLOW), commandDigest: sourceDigest(''), approvedAt: 1 }, startedBy: byPhone,
      stillAllowed: () => { asked += 1; throw refusal },
    }), (error: unknown) => error === refusal)
    assert.ok(asked >= 1)
    assert.equal(withdrawn.goals.size, 0, 'no Team was made')
    const [left] = withdrawn.executions.runs()
    assert.deepEqual([left!.state, left!.goal, left!.reason], ['stopped', '', refusal.message])
    assert.deepEqual(withdrawn.events.filter((one) => one.startsWith('open:')), [])
  }
  // And one that is still allowed is asked once, and starts.
  const allowed = await goalRig(t)
  let once = 0
  const began = await allowed.flows.startGoal({
    root: '/repo', sentence: 'Finish the change', source: CHECK_FLOW, sourcePath: null, compiled: allowed.compile(CHECK_FLOW, agents),
    authorization: { sourceDigest: sourceDigest(CHECK_FLOW), commandDigest: sourceDigest(''), approvedAt: 1 }, stillAllowed: () => { once += 1 },
  })
  assert.deepEqual([once, began.state, allowed.goals.size], [1, 'running', 1])

  // Started at the desk and from a phone alike: the Run was journaled, its Team could not be made, and nothing else exists.
  for (const startedBy of [undefined, byPhone]) {
    const rig = await goalRig(t)
    rig.goalFails = 'before'
    await assert.rejects(start(rig, startedBy), /could not be made/)
    const [run] = rig.executions.runs()
    assert.ok(run)
    assert.deepEqual([run.state, run.goal], ['stopped', ''], 'ended, with the reason, while the desk is still up')
    assert.match(run.reason ?? '', /could not be made: the project folder moved/)
    assert.deepEqual(run.operations.filter((one) => one.key === 'start').map((one) => one.state), ['finished'])
    if (startedBy) assert.deepEqual(rig.flows.startedFromDevice('phone', 'device-1', byPhone.request), { id: run.id, goal: '', running: false }, 'a phone asking after its key is not told it is still starting')
    // Its place in the day was given back, so a record put together again from the Runs does not count it.
    assert.equal(rig.flows.phoneStartsWhere(() => true), 0)
    // A restart finds nothing left to settle.
    const restarted = await rig.restart()
    assert.deepEqual(restarted.executions.runs().map((one) => [one.state, one.reason]), [[run.state, run.reason]])
  }
  // The Team was made and the call still failed: the Run is found by the Team that carries it, and goes on from there.
  const rig = await goalRig(t)
  rig.goalFails = 'after'
  const run = await start(rig)
  await rig.flows.flush()
  assert.notEqual(run.goal, '')
  assert.equal(rig.flows.executionsFor(run.goal)[0]!.state, 'running')
  assert.deepEqual(rig.events.filter((one) => one.startsWith('open:')), ['open:seat-1'], 'its first seat opened in that Team')
  assert.equal(rig.executions.runs().length, 1)

  // Whether the Team was saved cannot be told: the start stays as it is, for the restart to settle, and is not ended as having none.
  const doubt = await goalRig(t)
  doubt.goalFails = 'unknown'
  await assert.rejects(start(doubt, byPhone), /could not be flushed/)
  const [pending] = doubt.executions.runs()
  assert.deepEqual([pending!.state, pending!.goal], ['running', ''])
  assert.deepEqual(doubt.flows.startedFromDevice('phone', 'device-1', byPhone.request), { id: pending!.id, goal: '', running: true })
  doubt.goalsUnknown.clear()
  const settled = await doubt.restart()
  assert.deepEqual(settled.executions.runs().map((one) => one.state), ['stopped'], 'the restart looks again and settles it')

  // The Team is kept but has no board yet: the Run does not read as running with no step. It stalls, and says why.
  const bare = await goalRig(t)
  bare.goalFails = 'unpublished'
  const stalled = await start(bare)
  assert.equal(stalled.goal, 'goal-with-no-board')
  assert.equal(stalled.state, 'stalled')
  assert.ok(stalled.reason)
  assert.deepEqual(stalled.rounds, [])
})

test('a stored Run that carries a field this desk no longer writes is still read, and stops as any other', async (t) => {
  const rig = await goalRig(t)
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  // A development desk wrote the request that stopped a Run on the Run itself. Nothing reads it now.
  const stored = JSON.parse(JSON.stringify(rig.executions.stored(run.id))) as Record<string, unknown>
  const older = { ...stored, stoppedBy: { via: 'phone', client: 'device-1', request: '6f1c2f0e-8d0a-4c57-9a43-2b7f6f1f0a11', at: 5 } }
  assert.equal(executionOf(older).id, run.id)
  assert.deepEqual({ ...executionOf(older), stoppedBy: undefined }, { ...executionOf(stored), stoppedBy: undefined })
  await rig.flows.stopRun(run.id, 'Stopped from Jane’s phone')
  assert.equal(rig.flows.runOf(run.id)?.state, 'stopped')
  assert.deepEqual(rig.flows.runOf(run.id), { team: run.goal, state: 'stopped' })
  assert.equal(rig.flows.runOf('run-nowhere'), null)
})

test('a check that names an explicit cwd keeps its one aggregate card, whatever the predecessor width', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo/.lanes/1', { at: 'sha-writer-1', dirty: false })
  rig.heads.set('/repo/.lanes/2', { at: 'sha-writer-2', dirty: false })
  const flow = FAN_OUT_FLOW.replace(
    'gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }',
    'gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30, cwd: "sub" }',
  )
  const run = await rig.start(flow, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.team.complete(2, { outcome: 'done' }, rig.sessionOf('seat-2'))
  await rig.flows.flush()

  // This rig keeps no real `/repo` on disk, so resolving `cwd: "sub"` under
  // it refuses before anything spawns — exactly like the existing confinement
  // test above. What matters here is what mattered before either writer
  // finished: exactly one card was opened for `gate`, not one per subject.
  const board = rig.board(run.goal)
  assert.equal(board.intents.filter((one) => one.role === 'gate').length, 1, 'one aggregate card, never one per subject')
  assert.deepEqual(checks(rig.events), [])
  const execution = rig.flows.executionsFor(run.goal)[0]!
  assert.equal(execution.reason, CHECK_CWD_OUTSIDE)
})

/*
 * Each check card's checkout and revision are written down when its round
 * opens, and nothing re-derives them later: a retry runs exactly there, at
 * exactly that revision, or stalls and says why. Re-reading the writers at
 * retry time paired cards with whatever checkouts happened to be clean then.
 */
test('a retry runs the checkout its card was planned for, even after another writer’s checkout changed', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo/.lanes/1', { at: 'sha-writer-1', dirty: false })
  rig.heads.set('/repo/.lanes/2', { at: 'sha-writer-2', dirty: false })
  rig.failEvidenceIn.add('/repo/.lanes/2')
  const run = await rig.start(FAN_OUT_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.team.complete(2, { outcome: 'done' }, rig.sessionOf('seat-2'))
  await rig.flows.flush()
  assert.equal(rig.flows.executionsFor(run.goal)[0]!.state, 'stalled', 'the second check could not save its evidence')
  const second = rig.board(run.goal).intents.filter((one) => one.role === 'gate')[1]!

  // The first writer's checkout picks up uncommitted changes; the second is untouched. A restart reads the plan back.
  rig.heads.set('/repo/.lanes/1', { at: 'sha-writer-1', dirty: true })
  const restarted = await rig.restart()
  await restarted.flows.flush()
  await restarted.flows.retryCheck(run.id, second.id)
  await restarted.flows.flush()

  assert.deepEqual(rig.checkCwds, ['/repo/.lanes/1', '/repo/.lanes/2', '/repo/.lanes/2'], 'the retry ran in its own card’s checkout, never the other writer’s')
  assert.equal(rig.board(run.goal).intents.find((one) => one.id === second.id)?.state, 'done')
})

test('a retry whose planned revision has moved stalls with the reason instead of checking something else', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo/.lanes/1', { at: 'sha-writer-1', dirty: false })
  rig.heads.set('/repo/.lanes/2', { at: 'sha-writer-2', dirty: false })
  rig.failEvidenceIn.add('/repo/.lanes/2')
  const run = await rig.start(FAN_OUT_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.team.complete(2, { outcome: 'done' }, rig.sessionOf('seat-2'))
  await rig.flows.flush()
  const second = rig.board(run.goal).intents.filter((one) => one.role === 'gate')[1]!

  rig.heads.set('/repo/.lanes/2', { at: 'sha-writer-2-amended', dirty: false })
  await rig.flows.retryCheck(run.id, second.id)
  await rig.flows.flush()

  assert.deepEqual(rig.checkCwds, ['/repo/.lanes/1', '/repo/.lanes/2'], 'nothing ran a second time')
  const execution = rig.flows.executionsFor(run.goal)[0]!
  assert.equal(execution.state, 'stalled')
  assert.match(execution.reason ?? '', new RegExp(`#${second.id}.*moved`))
})

/*
 * #1094: `evidence: [{ check: gate }]`, naming the check role's own id
 * rather than the command it runs, used to be silently unmatchable — the
 * fact a check role leaves carries the literal command it ran, never the
 * role's id, so the round would wait forever with nothing telling anyone
 * why. The role's own id is now read as its command before the guard is
 * matched, so the round opens exactly as it would if the rule had named
 * "pnpm verify" itself.
 */
test('an evidence guard naming a check role’s own id opens the round once that role’s check passes (#1094)', async (t) => {
  const GUARDED_BY_ROLE_ID = `
version: 2
name: Fix then gate, guarded by the gate role's own id
roles:
  author: { kind: agent, uses: writer, grant: edit }
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }
  person: { kind: person, outcomes: [shipped] }
seed: { role: author, title: Write it }
rules:
  - { id: check, on: author, when: { every: [done] }, then: { role: gate, title: Verify } }
  - { id: ship, on: gate, when: { every: [pass], evidence: [{ check: gate }] }, then: { role: person, title: Ship it } }
`
  const rig = await goalRig(t)
  // The evidence guard's subject is the writer's own head: a clean commit to judge the check's fact against.
  rig.heads.set('/repo', { at: 'sha-author', dirty: false })
  const run = await rig.start(GUARDED_BY_ROLE_ID, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  assert.deepEqual(checks(rig.events), ['check:pnpm verify'])
  const board = rig.board(run.goal)
  assert.equal(board.intents.find((one) => one.role === 'gate')?.outcome, 'pass')
  assert.ok(board.intents.find((one) => one.role === 'person'), 'the guard, naming the role’s own id, opened the person round once the check passed')

  const unknown = GUARDED_BY_ROLE_ID.replace('check: gate', 'check: unknown')
  await assert.rejects(() => rig.start(unknown, [agent('writer', ['done'])]), /Rule "ship" waits for a check called "unknown".*name a check role or its command/)
})

test('a writer with uncommitted changes stops the check round before any command runs', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo/.lanes/1', { at: 'sha-writer-1', dirty: false })
  rig.heads.set('/repo/.lanes/2', { at: 'sha-writer-2', dirty: true })
  const run = await rig.start(FAN_OUT_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.team.complete(2, { outcome: 'done' }, rig.sessionOf('seat-2'))
  await rig.flows.flush()

  assert.deepEqual(checks(rig.events), [], 'neither writer was checked alone in the other’s place')
  const execution = rig.flows.executionsFor(run.goal)[0]!
  assert.equal(execution.state, 'stalled')
  assert.match(execution.reason ?? '', /#2.*not committed/)
})

for (const ended of ['settled', 'stopped'] as const) test(`a ${ended} run refuses a check preview and retry without changing its board`, async (t) => {
  const rig = await goalRig(t)
  const source = ended === 'stopped' ? CHECK_FLOW + '\n  - { id: work, on: gate, then: { role: author, title: More work } }\n' : CHECK_FLOW
  const run = await rig.start(source, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  if (ended === 'stopped') await rig.flows.stopRun(run.id)
  assert.equal(rig.flows.executionOf(run.id)!.state, ended)
  const card = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  const before = rig.flows.executionOf(run.id)!
  const board = rig.board(run.goal).intents
  const count = checks(rig.events).length
  /* The window shows this sentence beside a disabled control without asking; it is the host's, word for word. */
  const operation = before.operations.find((one) => one.kind === 'check' && one.card === card.id)!
  await assert.rejects(rig.flows.previewCheck(run.id, card.id), { message: checkRetryRefusal(ended, operation.state) })
  await assert.rejects(rig.flows.previewCheck(run.id, card.id), /run is (?:stopped|done)\. Start a new run/i)
  await assert.rejects(rig.flows.retryCheck(run.id, card.id), /run is (?:stopped|done)\. Start a new run/i)
  await rig.flows.flush()
  assert.equal(checks(rig.events).length, count)
  assert.deepEqual(rig.board(run.goal).intents, board)
  assert.deepEqual(rig.flows.executionOf(run.id), before)
})

for (const stop of ['run', 'goal', 'settled-goal'] as const) test(`a queued ${stop} stop catches a retry admitted before its controller exists and waits for completion`, async (t) => {
  const rig = await goalRig(t)
  const source = stop === 'settled-goal'
    ? CHECK_FLOW.replace('seed:', '  person: { kind: person, outcomes: [done] }\nseed:') + '\n  - { id: work, on: gate, then: { role: person, title: Decide } }\n'
    : CHECK_FLOW + '\n  - { id: work, on: gate, then: { role: author, title: More work } }\n'
  const run = await rig.start(source, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  const approved = await rig.flows.previewCheck(run.id, gate.id)
  const before = checks(rig.events).length
  rig.checksRunUntilStopped = () => {}
  const retry = rig.flows.retryCheck(run.id, gate.id, approved)
  try {
    if (stop === 'settled-goal') {
      await retry
      const person = rig.board(run.goal).intents.find((one) => one.role === 'person')!
      await rig.team.intentAction(run.goal, person.id, 'done', undefined, 'done')
      await rig.flows.wakeEvidence(run.goal)
      assert.equal(rig.flows.executionOf(run.id)!.state, 'settled')
    }
    if (stop !== 'run') await rig.flows.stopGoal(run.goal)
    else await rig.flows.stopRun(run.id)
    await retry
    if (stop === 'settled-goal') {
      assert.ok(rig.events.includes('check-stopped:pnpm verify'), 'Stop returned only after the already-launched retry stopped')
    } else {
      assert.equal(checks(rig.events).length, before, 'the queued retry never launched after Stop was requested')
    }
    assert.equal(rig.flows.executionOf(run.id)!.operations.find((one) => one.card === gate.id)?.state, 'uncertain')
    await assert.rejects(rig.flows.retryCheck(run.id, gate.id, approved), /Start a new run/)
  } finally {
    rig.flows.interruptChecks(run.goal)
    await rig.flows.flush()
  }
})

test('retry returns after launch while the check is still running, and a concurrent retry cannot duplicate it', async (t) => {
  const rig = await goalRig(t)
  rig.checkEvidenceFails = true
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  rig.checkEvidenceFails = false
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  let launched!: () => void
  const launch = new Promise<void>((resolve) => { launched = resolve })
  rig.checksRunUntilStopped = launched
  const retry = rig.flows.retryCheck(run.id, gate.id)
  try {
    await launch
    const result = await Promise.race([
      retry,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
    ])
    assert.ok(result, 'retry must return before its long-running check finishes')
    assert.equal(result.state, 'running')
    await assert.rejects(rig.flows.previewCheck(run.id, gate.id), { message: checkRetryRefusal('running', 'started') })
    await assert.rejects(rig.flows.retryCheck(run.id, gate.id), /not waiting|running/)
    assert.equal(checks(rig.events).length, 2)
  } finally {
    rig.flows.interruptChecks(run.goal)
    await rig.flows.flush()
  }
})

test('concurrent sibling retries wait for every live check and advance once, in either completion order', async (t) => {
  for (const order of [[0, 1], [1, 0]]) {
    const rig = await goalRig(t)
    rig.heads.set('/repo/.lanes/1', { at: 'sha-writer-1', dirty: false })
    rig.heads.set('/repo/.lanes/2', { at: 'sha-writer-2', dirty: false })
    rig.checkOutcomes.set('pnpm verify', { exit: 1, timedOut: false, tail: 'first failure' })
    const source = FAN_OUT_FLOW.replace('seed:', '  person: { kind: person, outcomes: [shipped] }\nseed:') +
      '\n  - { id: wait, on: gate, when: { every: [fail], evidence: [{ ci: green }] }, then: { role: person, title: Ship } }\n' +
      '\n  - { id: ship, on: gate, when: { every: [pass] }, then: { role: person, title: Ship } }\n'
    const run = await rig.start(source, [agent('writer', ['done'])])
    await rig.flows.flush()
    await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
    await rig.team.complete(2, { outcome: 'done' }, rig.sessionOf('seat-2'))
    await rig.flows.flush()
    const gates = rig.board(run.goal).intents.filter((one) => one.role === 'gate')
    assert.equal(gates.length, 2)
    const release = new Map<string, () => void>()
    rig.waitCheck = (cwd) => new Promise<void>((resolve) => { release.set(cwd, resolve) })
    rig.checkOutcomes.set('pnpm verify', { exit: 0, timedOut: false, tail: 'passed again' })
    try {
      for (const gate of gates) await rig.flows.retryCheck(run.id, gate.id)
      release.get(`/repo/.lanes/${order[0]! + 1}`)!()
      const deadline = Date.now() + 2000
      while (rig.flows.executionOf(run.id)!.operations.find((one) => one.key === `check:2:${order[0]}`)?.state !== 'finished') {
        if (Date.now() > deadline) throw new Error('The first retry never completed.')
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      // Drain queued completion/advance work without waiting for the other live check.
      await rig.flows.wakeEvidence(run.goal)
      assert.equal(rig.flows.executionOf(run.id)!.state, 'running', 'a live sibling is not interrupted')
      assert.equal(rig.board(run.goal).intents.some((one) => one.role === 'person'), false, 'routing waits for both answers')
      release.get(`/repo/.lanes/${order[1]! + 1}`)!()
      await rig.flows.flush()
      assert.equal(rig.flows.executionOf(run.id)!.state, 'running')
      assert.equal(rig.board(run.goal).intents.filter((one) => one.role === 'person').length, 1)
      assert.equal(checks(rig.events).length, 4, 'only the two consented retries ran')
    } finally {
      for (const resolve of release.values()) resolve()
      await rig.flows.flush()
    }
  }
})

test('otherwise retry and a catch-all rule route non-landing outcomes back through a bounded check loop', async (t) => {
  for (const guard of ['when: { every: [retry] }, ', '']) {
    const rig = await goalRig(t)
    const source = CHECK_FLOW.replace('otherwise: fail', 'otherwise: retry') + `\n  - { id: retry, on: gate, ${guard}then: { role: gate, title: Try again } }\nbudget: { rounds: 4, without-progress: 2 }\n`
    rig.checkOutcomes.set('pnpm verify', { exit: 1, timedOut: false, tail: 'try later' })
    const run = await rig.start(source, [agent('writer', ['done'])])
    await rig.flows.flush()
    await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
    await rig.flows.flush()
    assert.ok(checks(rig.events).length > 1, 'the declared rule reruns the check')
    assert.equal(rig.flows.executionOf(run.id)!.state, 'stalled', 'the existing loop budget still bounds retries')
  }
})

test('a check asked for again is not opened once whoever asked may no longer ask, after the wait for the Run’s turn', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo', { at: 'before-check', dirty: false })
  rig.checkEvidenceFails = true
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  const approved = await rig.flows.previewCheck(run.id, gate.id)
  const before = JSON.stringify(rig.executions.stored(run.id)), ran = checks(rig.events).length
  let may = true
  const asked = rig.flows.retryCheck(run.id, gate.id, approved, () => { if (!may) throw new Error('taken back') })
  may = false
  await assert.rejects(asked, /taken back/)
  await rig.flows.flush()
  assert.equal(JSON.stringify(rig.executions.stored(run.id)), before, 'the Run is as it was')
  assert.equal(checks(rig.events).length, ran)
})

test('fresh consent retries an interrupted check in its own moved checkout, but refuses movement after preview', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo', { at: 'before-check', dirty: false })
  rig.checkEvidenceFails = true
  const run = await rig.start(CHECK_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  const before = await rig.flows.previewCheck(run.id, gate.id)
  rig.heads.set(before.command.cwd, { at: 'after-check', dirty: false })
  await assert.rejects(rig.flows.retryCheck(run.id, gate.id, before), /checkout changed/)
  const approved = await rig.flows.previewCheck(run.id, gate.id)
  rig.checkEvidenceFails = false
  await rig.flows.retryCheck(run.id, gate.id, approved)
  await rig.flows.flush()
  assert.equal(checks(rig.events).length, 2)
  assert.equal(rig.board(run.goal).intents.find((one) => one.id === gate.id)!.state, 'done')
  assert.equal(rig.executions.stored(run.id)!.checkPlans?.['2']?.targets[0]?.at, 'after-check')
})

test('rerunning a finished earlier check keeps its downstream cards without opening duplicates', async (t) => {
  const rig = await goalRig(t)
  const source = CHECK_FLOW.replace('seed:', '  referee: { kind: person, outcomes: [landed] }\nseed:') + '\n  - { id: to-person, on: gate, when: { every: [pass] }, then: { role: referee, title: Land } }\n'
  const run = await rig.start(source, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const before = rig.board(run.goal).intents
  const gate = before.find((one) => one.role === 'gate')!
  const referee = before.find((one) => one.role === 'referee')!
  await rig.flows.retryCheck(run.id, gate.id)
  await rig.flows.flush()
  assert.equal(rig.board(run.goal).intents.length, before.length)
  assert.equal(rig.board(run.goal).intents.find((one) => one.id === referee.id)!.state, 'open')
  assert.equal(checks(rig.events).length, 2)
})

for (const downstream of ['running', 'stalled'] as const) {
  for (const evidenceFails of [false, true]) {
    test(`retrying an earlier check preserves ${downstream} downstream work (${evidenceFails ? 'unsaved' : 'saved'} evidence)`, async (t) => {
      const rig = await goalRig(t)
      const source = `
version: 2
name: A gate before work
roles:
  gate: { kind: check, run: "pnpm verify", exits: { "0": pass }, otherwise: fail, timeout: 30 }
  author: { kind: agent, uses: writer }
seed: { role: gate, title: Check first }
rules:
  - { id: work, on: gate, when: { every: [pass] }, then: { role: author, title: Write it } }
`
      rig.failOrder = downstream === 'stalled'
      const run = await rig.start(source, [agent('writer', ['done'])])
      await rig.flows.flush()
      const before = rig.flows.executionOf(run.id)!
      assert.equal(before.state, downstream)
      if (downstream !== 'running') assert.ok(before.reason)
      const board = rig.board(run.goal).intents
      const gate = board.find((one) => one.role === 'gate')!
      const author = board.find((one) => one.role === 'author')!
      const seats = [...rig.seats.values()]
      rig.checkEvidenceFails = evidenceFails
      rig.checkOutcomes.set('pnpm verify', { exit: 1, timedOut: false, tail: 'new answer' })
      const launched = await rig.flows.retryCheck(run.id, gate.id)
      assert.equal(launched.state, before.state, 'launch does not reactivate downstream work')
      assert.equal(launched.reason, before.reason)
      await rig.flows.flush()
      const after = rig.flows.executionOf(run.id)!
      assert.equal(after.state, before.state)
      assert.equal(after.reason, before.reason)
      assert.deepEqual(after.rounds, before.rounds)
      assert.deepEqual([...rig.seats.values()], seats, 'the downstream Seats stay as they were')
      assert.deepEqual(rig.board(run.goal).intents.find((one) => one.id === author.id), author)
      assert.equal(rig.board(run.goal).intents.length, board.length)
      assert.equal(after.operations.find((one) => one.key === 'check:1:0')?.state, evidenceFails ? 'uncertain' : 'finished')
      const retried = rig.board(run.goal).intents.find((one) => one.id === gate.id)!
      assert.equal(retried.state, evidenceFails ? 'open' : 'done')
      assert.equal(retried.outcome, evidenceFails ? gate.outcome : 'fail')
      assert.equal(checks(rig.events).length, 2, 'only the consented check ran again')
    })
  }
}

/*
 * `flow/check/attempts` words each recorded result with the Flow's own mapping,
 * and the engine answers a check's card with that same mapping — so the read
 * and the card can be held to each other, for a status the Flow names, one it
 * does not, and a timeout.
 */
const WORDED_FLOW = CHECK_FLOW.replace('exits: { "0": pass, "2": fail }, otherwise: fail', 'exits: { "0": pass, "2": fix }, otherwise: stuck')
  .replace('seed:', '  person: { kind: person, outcomes: [done] }\nseed:') + '  - { id: to-person, on: gate, then: { role: person, title: Decide } }\n'

for (const [what, result, word] of [
  ['a status the flow names', { exit: 0, timedOut: false, tail: 'all green' }, 'pass'],
  ['another status the flow names', { exit: 2, timedOut: false, tail: 'FAIL: 1 test' }, 'fix'],
  ['a status the flow names no outcome for', { exit: 7, timedOut: false, tail: 'odd' }, 'stuck'],
  ['a timeout', { exit: null, timedOut: true, tail: 'It ran past 30s and was stopped.' }, 'stuck'],
] as const) test(`the attempt read words ${what} exactly as the engine answered the card`, async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo', { at: 'sha-author', dirty: false })
  rig.checkOutcomes.set('pnpm verify', result)
  const run = await rig.start(WORDED_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  const { attempts: [attempt, ...more] } = await checkAttemptsOf(rig.flows.executionOf(run.id)!, gate.id, async () => ({ records: rig.facts.get(run.goal) ?? [], complete: true }))
  assert.equal(more.length, 0)
  assert.equal(attempt!.outcome, word)
  assert.equal(attempt!.outcome, gate.outcome, 'the card was answered with the word the read gives')
  assert.deepEqual([attempt!.exit, attempt!.timedOut, attempt!.tail, attempt!.commit], [result.exit, result.timedOut, result.tail, 'sha-author'])
})

test('a check run again adds an attempt and leaves the earlier one exactly as it was recorded', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo', { at: 'sha-author', dirty: false })
  rig.checkOutcomes.set('pnpm verify', { exit: 2, timedOut: false, tail: 'FAIL: 1 test' })
  const run = await rig.start(WORDED_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  const read = () => checkAttemptsOf(rig.flows.executionOf(run.id)!, gate.id, async () => ({ records: rig.facts.get(run.goal) ?? [], complete: true }))
  const before = (await read()).attempts
  assert.equal(before.length, 1)

  rig.checkOutcomes.set('pnpm verify', { exit: 0, timedOut: false, tail: 'all green' })
  await rig.flows.retryCheck(run.id, gate.id)
  await rig.flows.flush()
  const after = (await read()).attempts
  assert.deepEqual(after.map((one) => [one.n, one.outcome, one.tail]), [[1, 'fix', 'FAIL: 1 test'], [2, 'pass', 'all green']])
  assert.deepEqual(after[0], before[0], 'the first attempt is the record it was, byte for byte')
  assert.equal(rig.board(run.goal).intents.find((one) => one.id === gate.id)!.outcome, 'pass', 'the card carries the latest attempt’s word')
})

test('a retry is refused on the run’s and the check’s own words only where the host’s preview refuses on them', async (t) => {
  const rig = await goalRig(t)
  rig.heads.set('/repo', { at: 'sha-author', dirty: false })
  const run = await rig.start(WORDED_FLOW, [agent('writer', ['done'])])
  await rig.flows.flush()
  await rig.team.complete(1, { outcome: 'done' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  const gate = rig.board(run.goal).intents.find((one) => one.role === 'gate')!
  const execution = rig.flows.executionOf(run.id)!
  const operation = execution.operations.find((one) => one.kind === 'check' && one.card === gate.id)!
  assert.deepEqual([execution.state, operation.state], ['running', 'finished'])
  assert.equal(checkRetryRefusal(execution.state, operation.state), null, 'a finished check on a running run is not refused on those words')
  await rig.flows.previewCheck(run.id, gate.id)
})

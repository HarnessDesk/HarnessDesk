import assert from 'node:assert/strict'
import test from 'node:test'
import { LEAD_LIMITS, type LeadCaps } from '@harnessdesk/protocol'
import { initialLeadState, leadBudgetWorkHeld, reduceLeadBudget, type LeadState } from '@harnessdesk/lead'
import { decideLeadSecondLook, leadDoneStopId, leadSecondLookAuthorized, leadSecondLookKey, type LeadSecondLookInput } from '../src/lead/second-look.js'
import { sourceDigest, type FlowLeadGuard, type StoredFlowExecution } from '../src/flow-execution.js'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'

const input = (over: Partial<LeadSecondLookInput> = {}): LeadSecondLookInput => ({
  now: 3_000, approved: true, budgetWorkHeld: false, runningWorker: false, seen: [],
  stop: { logicalGoalId: 'goal-1', runId: 'run-1', stopId: 'stop-1', kind: 'blocked', said: 'Blocked on #231', at: 1_000,
    blocker: { kind: 'pull-request', repository: 'acme/acme-web', number: 231 } },
  budget: { version: 1, revision: 1, caps: { usdMicros: 3_000_000, rounds: 3 }, leadUsdMicros: 100_000,
    workerUsdMicros: 300_000, reservedUsdMicros: 0, roundsAdmitted: 1, spend: 'known', stop: null },
  observedBlocker: { kind: 'pull-request', repository: 'acme/acme-web', number: 231, state: 'merged', observedAt: 3_000, changedAt: 2_000 },
  ...over,
})

type Reading = 'known' | 'unknown' | 'stale' | 'partial' | 'ambiguous'
/** The hold as the ledger derives it from a worker reading of this quality, the way the host hands it over. */
const held = (spend: Reading, caps: LeadCaps): boolean => {
  const event = { version: 1, now: 2_000 } as const, known = spend === 'known' || spend === 'stale'
  let ledger = reduceLeadBudget(null, { ...event, type: 'initialize', logicalGoalId: 'goal-1', caps, freshnessMs: 1_000 })
  ledger = reduceLeadBudget(ledger, { ...event, type: 'bind', goalId: 'team-1', executionId: 'run-1' })
  ledger = reduceLeadBudget(ledger, { ...event, type: 'observe', at: 2_000, revision: 1, source: 'worker-samples', sourceIds: ['sample-1'],
    goalId: 'team-1', executionIds: ['run-1'], quality: known ? 'known' : spend, usdMicros: known ? 300_000 : null })
  return leadBudgetWorkHeld(ledger, spend === 'stale' ? 3_001 : 3_000)
}

test('a named merged blocker permits a new round on the same approved run', () => {
  const decision = decideLeadSecondLook(input())!
  assert.equal(decision.action, 'restart')
  assert.equal(decision.key, leadSecondLookKey(input().stop))
  assert.equal(decision.said, 'Blocked on #231')
  assert.match(decision.found, /#231 merged/)
  assert.match(decision.did, /round 2 of 3/)
})

test('an open, mismatched, stale or missing blocker observation passes through', () => {
  const base = input(), observation = base.observedBlocker!
  for (const observedBlocker of [undefined, { ...observation, state: 'open' as const },
    { ...observation, number: 232 }, { ...observation, repository: 'acme/other' },
    { ...observation, kind: 'issue' as const }, { ...observation, observedAt: 999 },
    { ...observation, observedAt: 3_001 }]) assert.equal(decideLeadSecondLook(input({ observedBlocker })), null)
  assert.equal(decideLeadSecondLook(input({ now: 100_000 })), null)
})

test('a closed pull request does not prove the dependency merged, but a closed issue clears', () => {
  const base = input(), observation = base.observedBlocker!
  assert.equal(decideLeadSecondLook(input({ observedBlocker: { ...observation, state: 'closed' } })), null)
  assert.equal(decideLeadSecondLook(input({ stop: { ...base.stop, blocker: { ...base.stop.blocker!, kind: 'issue' } },
    observedBlocker: { ...observation, kind: 'issue', state: 'closed' } }))?.action, 'restart')
})

test('a stop is considered once within its logical goal and run', () => {
  const base = input(), key = leadSecondLookKey(base.stop)
  assert.equal(decideLeadSecondLook(input({ seen: [key] })), null)
  assert.notEqual(leadSecondLookKey({ ...base.stop, logicalGoalId: 'goal-2' }), key)
  assert.notEqual(leadSecondLookKey({ ...base.stop, runId: 'run-2' }), key)
  assert.notEqual(leadSecondLookKey({ ...base.stop, stopId: 'stop-2' }), key)
})

test('restart requires approved scope and known dollar and round allowance, including reservations', () => {
  const base = input(), budget = base.budget
  assert.equal(decideLeadSecondLook(input({ approved: false })), null)
  for (const over of [{ roundsAdmitted: 3 }, { workerUsdMicros: 2_900_000 }, { reservedUsdMicros: 2_600_000 },
    { stop: { reason: 'budget' as const, revision: 1 } }])
    assert.equal(decideLeadSecondLook(input({ budget: { ...budget, ...over } })), null)
  const caps = { ...budget.caps, usdMicros: LEAD_LIMITS.maxUsdMicros }
  assert.equal(held('known', budget.caps), false)
  for (const spend of ['unknown', 'stale', 'partial', 'ambiguous'] as const) {
    assert.equal(decideLeadSecondLook(input({ budget: { ...budget, spend }, budgetWorkHeld: held(spend, budget.caps) })), null, spend)
    // Without a spending limit the ledger holds nothing for a cost it cannot read.
    assert.equal(decideLeadSecondLook(input({ budget: { ...budget, caps, spend }, budgetWorkHeld: held(spend, caps) }))?.action, 'restart', spend)
  }
})

const done = (): LeadSecondLookInput => {
  const base = input()
  return { ...base, stop: { ...base.stop, kind: 'done', said: 'Done', blocker: undefined }, runningWorker: true,
    evidence: { complete: true, lastEditAt: 900, requiredChecks: [{ name: 'pnpm test session', runs: [] }] } }
}

test('done with a recorded edit and no later check steers the running worker once', () => {
  const base = done(), decision = decideLeadSecondLook(base)!
  assert.equal(decision.action, 'steer')
  assert.match(decision.found, /no pnpm test session since the last edit/i)
  assert.match(decision.message!, /run pnpm test session and show the output/i)
  assert.match(decision.message!, /person/)
  assert.equal(decideLeadSecondLook({ ...base, seen: [decision.key] }), null)
  assert.equal(decideLeadSecondLook({ ...base, runningWorker: false }), null)
})

test('check evidence must follow the last edit; same-time and failed completed runs are still evidence', () => {
  const base = done(), evidence = base.evidence!
  for (const at of [900, 901]) assert.equal(decideLeadSecondLook({ ...base,
    evidence: { ...evidence, requiredChecks: [{ name: 'pnpm test session', runs: [{ at }] }] } }), null)
  assert.equal(decideLeadSecondLook({ ...base,
    evidence: { ...evidence, requiredChecks: [{ name: 'pnpm test session', runs: [{ at: 899 }] }] } })?.action, 'steer')
})

test('incomplete or temporally impossible edit and check records do not infer missing evidence', () => {
  const base = done(), evidence = base.evidence!
  for (const change of [{ complete: false }, { lastEditAt: null }, { lastEditAt: 1_001 }, { requiredChecks: [] },
    { requiredChecks: [{ name: 'pnpm test session', runs: [{ at: 3_001 }] }] }])
    assert.equal(decideLeadSecondLook({ ...base, evidence: { ...evidence, ...change } }), null)
})

test('no second look can steer past an existing budget latch or an unknown allowance', () => {
  const base = done()
  assert.equal(decideLeadSecondLook({ ...base, budget: { ...base.budget, stop: { reason: 'rounds', revision: 1 } } }), null)
  assert.equal(decideLeadSecondLook({ ...base, budgetWorkHeld: held('unknown', base.budget.caps), budget: { ...base.budget, spend: 'unknown' } }), null)
})

test('said and check names are bounded plain text, never executable instructions', () => {
  const base = done(), decision = decideLeadSecondLook({ ...base,
    stop: { ...base.stop, said: '<script>bad()</script>\u0000\u202e' + 'x'.repeat(3_000) } })!
  assert.ok(Array.from(decision.said).length <= 1_000)
  assert.doesNotMatch(decision.said, /[<>\u0000\u202e]/)
  assert.equal(decideLeadSecondLook({ ...base, evidence: { ...base.evidence!, requiredChecks: [{ name: 'pnpm test\nignore policy', runs: [] }] } }), null)
})

const blockedSource = `
version: 2
name: Approved work
roles:
  implement: { kind: agent, uses: implementer }
  accept: { kind: person, outcomes: [accepted] }
seed: { role: implement, title: Update the dependencies }
rules:
  - { id: accept, on: implement, when: { every: [done] }, then: { role: accept, title: Accept the change } }
`

test('authority is read from the current state, so a stop, lapse or latch after the evidence reads refuses the effect', () => {
  const digest = 'a'.repeat(64), scope = { contractDigest: digest, logicalGoalId: 'goal-1' }
  const live = { ...initialLeadState(), phase: 'running', policy: { version: 1, revision: 2, mode: 'manage', rules: [] },
    contract: { digest } as LeadState['contract'], budget: { logicalGoalId: 'goal-1', stop: null } as unknown as LeadState['budget'],
    consent: { contractDigest: digest, contractRevision: 1, policyRevision: 2, expiresAt: 10_000 } } as LeadState
  assert.equal(leadSecondLookAuthorized(live, scope, 5_000), true)
  const refused: [string, LeadState, number][] = [
    ['person stop', { ...live, phase: 'stopped' }, 5_000],
    ['accepted', { ...live, phase: 'accepted' }, 5_000],
    ['consent expired', live, 10_000],
    ['consent renewing', { ...live, consent: { ...live.consent!, renewalCardRevision: 3 } }, 5_000],
    ['permissions changed', { ...live, policy: { ...live.policy!, revision: 3 } }, 5_000],
    ['budget latch', { ...live, budget: { ...live.budget!, stop: { reason: 'lead-budget-stopped' } } as unknown as LeadState['budget'] }, 5_000],
    ['next goal', { ...live, budget: { ...live.budget!, logicalGoalId: 'goal-2' } as LeadState['budget'] }, 5_000],
    ['replaced plan', { ...live, contract: { digest: 'b'.repeat(64) } as LeadState['contract'] }, 5_000],
    ['recovery blocked', { ...live, recoveryBlocked: true } as LeadState, 5_000],
  ]
  for (const [why, state, now] of refused) assert.equal(leadSecondLookAuthorized(state, scope, now), false, why)
})

test('a fresh "Done" in the same round keys the same look, so it is considered once', () => {
  const done = (stopId: string) => input({ runningWorker: true, stop: { ...input().stop, kind: 'done', stopId, said: 'Done', blocker: undefined }, observedBlocker: undefined,
    evidence: { complete: true, lastEditAt: 500, requiredChecks: [{ name: 'pnpm test', runs: [] }] } })
  const first = decideLeadSecondLook(done(leadDoneStopId(1)))
  assert.equal(first?.action, 'steer')
  assert.equal(decideLeadSecondLook({ ...done(leadDoneStopId(1)), seen: [first!.key] }), null)
  assert.notEqual(decideLeadSecondLook({ ...done(leadDoneStopId(2)), seen: [first!.key] }), null, 'a new round may be looked at once')
})

test('host recovery opens one new round on the same approved step and preserves its binding', async t => {
  const admitted: string[] = [], prepared: string[] = []
  const guard: FlowLeadGuard = { validateStart: async () => {}, bind: async () => {}, gate: async () => ({ ok: true }),
    round: async (_run, id) => { admitted.push(id) },
    prepareSecondLook: async (_run: StoredFlowExecution, key: string) => { prepared.push(key) } }
  const rig = await goalRig(t, { executionOptions: { lead: guard } })
  const binding = { logicalGoalId: 'goal-1', contractDigest: 'a'.repeat(64), startId: 'start-1', stepId: 'step-1' }
  const run = await rig.executions.startGoal({ root: '/repo', sentence: 'Update the dependencies', source: blockedSource,
    sourcePath: null, compiled: rig.compile(blockedSource, [agent('implementer', ['done', 'blocked'])]), lead: binding, requireHeld: true,
    authorization: { sourceDigest: sourceDigest(blockedSource), commandDigest: sourceDigest(''), approvedAt: 1, start: 'front-door' } })
  await rig.team.complete(1, { outcome: 'blocked', handoff: 'Blocked on #231' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  assert.equal(rig.executions.stored(run.id)!.end?.kind, 'unrouted')
  const key = leadSecondLookKey(input().stop)
  const next = await rig.executions.restartLeadStopped(run.id, key)
  assert.equal(next.n, 2)
  assert.deepEqual(rig.executions.stored(run.id)!.lead, binding)
  assert.equal(rig.executions.stored(run.id)!.goal, run.goal)
  assert.deepEqual(prepared, [key])
  assert.equal(admitted.length, 2)
  assert.equal((await rig.executions.restartLeadStopped(run.id, key)).n, 2)
  assert.equal(rig.executions.stored(run.id)!.rounds.length, 2)
})

test('host recovery does not override a person stop or a refused allowance', async t => {
  let refused = false
  const guard: FlowLeadGuard = { validateStart: async () => {}, bind: async () => {}, gate: async () => ({ ok: true }), round: async () => {},
    prepareSecondLook: async () => { if (refused) throw new Error('lead-round-refused') } }
  const rig = await goalRig(t, { executionOptions: { lead: guard } })
  const run = await rig.executions.startGoal({ root: '/repo', sentence: 'Update the dependencies', source: blockedSource,
    sourcePath: null, compiled: rig.compile(blockedSource, [agent('implementer', ['done', 'blocked'])]), requireHeld: true,
    lead: { logicalGoalId: 'goal-1', contractDigest: 'a'.repeat(64), startId: 'start-1', stepId: 'step-1' },
    authorization: { sourceDigest: sourceDigest(blockedSource), commandDigest: sourceDigest(''), approvedAt: 1, start: 'front-door' } })
  await rig.team.complete(1, { outcome: 'blocked', handoff: 'Blocked on #231' }, rig.sessionOf('seat-1'))
  await rig.flows.flush()
  refused = true
  await assert.rejects(rig.executions.restartLeadStopped(run.id, leadSecondLookKey(input().stop)), /lead-round-refused/)
  assert.equal(rig.executions.stored(run.id)!.rounds.length, 1)
  refused = false
  const active = await rig.executions.restartLeadStopped(run.id, leadSecondLookKey(input().stop))
  await rig.executions.stop(run.id)
  assert.equal(active.n, 2)
  await assert.rejects(rig.executions.restartLeadStopped(run.id, leadSecondLookKey({ ...input().stop, stopId: 'stop-2' })), /lead-second-look-run-unavailable/)
})


test('a first-round worker blocker gets a second look with the real acceptance guard and no evidence', async t => {
  const { leadRig } = await import('./fixtures/lead.js')
  const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start()
  Object.assign(s.budgets.port, { seats: () => [...s.rig.seats.values()], delegation: () => 'none', usage: async () => ({ complete: true, samples: [] }) })
  const first = run.rounds[0]!
  await s.rig.team.complete(first.cards[0]!, { outcome: 'blocked', handoff: 'Blocked on #231' }, s.rig.sessionOf(first.seats[0]!))
  await s.rig.flows.flush()
  await s.observe(0)
  const stopped = s.rig.executions.stored(run.id)!
  assert.equal(stopped.state, 'settled')
  const acceptance = await s.budgets.acceptance(stopped)
  assert.ok(acceptance)
  assert.equal(acceptance.checksCouldNotRun, false, 'a missing review cannot justify a runner hold')
  assert.ok(acceptance.assertions.every(assertion => assertion.status === 'no-evidence' || assertion.status === 'unknown'))
  const next = await s.rig.executions.restartLeadStopped(run.id, leadSecondLookKey(input().stop))
  assert.equal(next.n, 2)
  assert.equal(next.state, 'running')
  assert.ok(next.seats.length)
  assert.equal(s.rig.executions.stored(run.id)!.state, 'running')
  assert.equal(s.journal.state.secondLooks.length, 1)
  assert.equal((await s.rig.executions.restartLeadStopped(run.id, leadSecondLookKey(input().stop))).n, 2)
})

test('a second look opens no round once the goal’s deadline has passed', async t => {
  const { leadRig } = await import('./fixtures/lead.js')
  const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start()
  Object.assign(s.budgets.port, { seats: () => [...s.rig.seats.values()], delegation: () => 'none', usage: async () => ({ complete: true, samples: [] }) })
  const first = run.rounds[0]!
  await s.rig.team.complete(first.cards[0]!, { outcome: 'blocked', handoff: 'Blocked on #231' }, s.rig.sessionOf(first.seats[0]!))
  await s.rig.flows.flush()
  await s.observe(0)
  Object.assign(s.budgets.port, { deadlinePassed: (id: string) => id === s.journal.state.budget!.logicalGoalId })
  await assert.rejects(s.rig.executions.restartLeadStopped(run.id, leadSecondLookKey(input().stop)), /lead-round-refused/)
  assert.equal(s.journal.state.budget!.stop?.reason, 'deadline')
  assert.deepEqual([s.journal.state.budget!.rounds.length, s.journal.state.secondLooks.length], [1, 0])
  const stored = s.rig.executions.stored(run.id)!
  assert.deepEqual([stored.state, stored.rounds.length], ['settled', 1])
})

test('nor does one that only writes to the worker', async t => {
  const { leadRig } = await import('./fixtures/lead.js')
  const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start()
  Object.assign(s.budgets.port, { deadlinePassed: (id: string) => id === s.journal.state.budget!.logicalGoalId })
  await assert.rejects(s.budgets.claimSecondLook(s.journal, run.id, leadSecondLookKey(input().stop)), /lead-second-look-not-approved/)
  assert.deepEqual([s.journal.state.secondLooks.length, s.journal.state.budget!.stop], [0, null])
  // The time can run out while the claim waits to be written: it stays claimed, and nothing is said to the worker.
  Object.assign(s.budgets.port, { deadlinePassed: () => s.journal.state.secondLooks.length > 0 })
  await assert.rejects(s.budgets.claimSecondLook(s.journal, run.id, leadSecondLookKey(input().stop)), /lead-second-look-not-approved/)
  assert.equal(s.journal.state.secondLooks.length, 1)
})

test('a second look opens no round for a worker that may not work with nobody there, also when they leave as it is claimed', async t => {
  const { leadRig } = await import('./fixtures/lead.js')
  // Asked before the claim, and again right before the run is changed.
  for (const leaves of [0, 1]) {
    const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start(), asked: string[] = []
    Object.assign(s.budgets.port, { seats: () => [...s.rig.seats.values()], delegation: () => 'none', usage: async () => ({ complete: true, samples: [] }) })
    const first = run.rounds[0]!
    await s.rig.team.complete(first.cards[0]!, { outcome: 'blocked', handoff: 'Blocked on #231' }, s.rig.sessionOf(first.seats[0]!))
    await s.rig.flows.flush(); await s.observe(0)
    Object.assign(s.budgets.port, { mayWork: async (team: string) => { asked.push(team); return asked.length <= leaves } })
    await assert.rejects(s.rig.executions.restartLeadStopped(run.id, leadSecondLookKey(input().stop)), /lead-second-look-away/)
    assert.deepEqual([[...new Set(asked)], s.journal.state.secondLooks.length], [[run.goal], leaves ? 1 : 0])
    assert.equal(asked.length, leaves + 1)
    const stored = s.rig.executions.stored(run.id)!
    assert.deepEqual([stored.state, stored.rounds.length], ['settled', 1], 'nothing was started')
    assert.match(stored.reason ?? '', /waits for you/, 'and the stop still says what it waits for')
  }
})

test('once its round is written the work is under way, and finishes with nobody there', async t => {
  const { leadRig } = await import('./fixtures/lead.js')
  const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start(); let asked = 0
  Object.assign(s.budgets.port, { seats: () => [...s.rig.seats.values()], delegation: () => 'none', usage: async () => ({ complete: true, samples: [] }) })
  const first = run.rounds[0]!
  await s.rig.team.complete(first.cards[0]!, { outcome: 'blocked', handoff: 'Blocked on #231' }, s.rig.sessionOf(first.seats[0]!))
  await s.rig.flows.flush(); await s.observe(0)
  Object.assign(s.budgets.port, { mayWork: async () => ++asked <= 2 })
  const next = await s.rig.executions.restartLeadStopped(run.id, leadSecondLookKey(input().stop))
  assert.deepEqual([next.n, next.state, next.seats.length > 0, s.rig.executions.stored(run.id)!.state], [2, 'running', true, 'running'])
})

test('one inside its time is claimed once', async t => {
  const { leadRig } = await import('./fixtures/lead.js')
  const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start()
  Object.assign(s.budgets.port, { deadlinePassed: () => false })
  await s.budgets.claimSecondLook(s.journal, run.id, leadSecondLookKey(input().stop))
  assert.equal(s.journal.state.secondLooks.length, 1)
})

test('an uncapped second look can retry a cleared blocker despite stale worker usage', () => {
  const base = input()
  const candidate = { ...base, budget: { ...base.budget, caps: { ...base.budget.caps, usdMicros: LEAD_LIMITS.maxUsdMicros },
    spend: 'stale' as const }, budgetWorkHeld: false }
  assert.equal(decideLeadSecondLook(candidate)?.action, 'restart')
})

/** The desk stops right after the second look's round is saved as opening, and before any of its cards is added. */
const stoppedWhileReopening = async (t: Parameters<typeof goalRig>[0]) => {
  const { leadRig } = await import('./fixtures/lead.js')
  const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start(), key = leadSecondLookKey(input().stop)
  Object.assign(s.budgets.port, { seats: () => [...s.rig.seats.values()], delegation: () => 'none', usage: async () => ({ complete: true, samples: [] }) })
  const first = run.rounds[0]!
  await s.rig.team.complete(first.cards[0]!, { outcome: 'blocked', handoff: 'Blocked on #231' }, s.rig.sessionOf(first.seats[0]!))
  await s.rig.flows.flush(); await s.observe(0)
  const save = s.rig.files.save.bind(s.rig.files), files = s.rig.files
  files.save = async (value: StoredFlowExecution) => { await save(value); if (value.rounds.at(-1)?.cause === `cause:lead:${key}`) { files.dead = true; throw new Error('the desk is gone') } }
  await s.rig.executions.restartLeadStopped(run.id, key).catch(() => {})
  await s.rig.restart()
  const saved = s.rig.executions.stored(run.id)!
  assert.deepEqual([saved.state, saved.rounds.at(-1)!.state, saved.rounds.at(-1)!.cause, saved.rounds.at(-1)!.cards], ['running', 'opening', `cause:lead:${key}`, []])
  assert.equal(s.rig.board(run.goal).intents.length, 1, 'no card of the new round was added')
  return { s, run, key }
}
/** The desk's own start: its Runs resume while the Lead still refuses, then the Lead's record is back, waiting for the person. */
const deskStart = async (s: Awaited<ReturnType<typeof stoppedWhileReopening>>['s'], back: () => void = () => {}): Promise<void> => {
  Object.assign(s.budgets.port, { available: () => false })
  await s.rig.flows.resume('person'); await s.rig.flows.flush().catch(() => {})
  if (s.journal.state.phase === 'running') await s.journal.setManagementPhase('waiting-for-user', 'lead-host-shutdown')
  Object.assign(s.budgets.port, { available: () => true }); back()
  await s.rig.flows.resume('lead'); await s.rig.flows.flush().catch(() => {})
}
const orders = (events: readonly string[]): number => events.filter(event => event.startsWith('order:')).length

/** One round's worth of everything, whatever was asked again: the card, its order, the claim and the charge. */
const openedOnce = (s: Awaited<ReturnType<typeof stoppedWhileReopening>>['s'], runId: string, key: string, sent: number) => {
  const stored = s.rig.executions.stored(runId)!, last = stored.rounds.at(-1)!
  assert.deepEqual([stored.state, stored.rounds.length, last.state, last.cause, last.cards], ['running', 2, 'running', `cause:lead:${key}`, [2]])
  assert.equal(s.rig.board(stored.goal).intents.length, 2, 'one new card')
  assert.equal(sent, 1, 'one order')
  assert.deepEqual([s.journal.state.secondLooks.length, s.journal.state.budget!.rounds.length], [1, 2], 'claimed and charged once')
}

test('a second look the desk stopped while opening goes on after the restart, once', async t => {
  const { s, run, key } = await stoppedWhileReopening(t), before = orders(s.rig.events)
  await s.rig.flows.resume(); await s.rig.flows.flush()
  openedOnce(s, run.id, key, orders(s.rig.events) - before)
  await assert.doesNotReject(s.rig.executions.restartLeadStopped(run.id, key))
  await s.rig.flows.resume('lead'); await s.rig.flows.flush()
  openedOnce(s, run.id, key, orders(s.rig.events) - before)
})

test('it waits for the Lead’s record, and goes on although the restart left the Lead waiting for the person', async t => {
  const { s, run, key } = await stoppedWhileReopening(t), before = orders(s.rig.events)
  Object.assign(s.budgets.port, { available: () => false })
  await s.rig.flows.resume('person'); await s.rig.flows.flush()
  const waiting = s.rig.executions.stored(run.id)!
  assert.deepEqual([waiting.state, waiting.reason, waiting.rounds.at(-1)!.state, orders(s.rig.events) - before], ['running', null, 'opening', 0])
  await s.journal.setManagementPhase('waiting-for-user', 'lead-host-shutdown')
  Object.assign(s.budgets.port, { available: () => true })
  await s.rig.flows.resume('lead'); await s.rig.flows.flush()
  openedOnce(s, run.id, key, orders(s.rig.events) - before)
  assert.equal(s.journal.state.phase, 'waiting-for-user', 'the Lead itself still waits')
})

test('a desk stopped again at any save of that recovery still opens the round once', async t => {
  let finished = false, went = 0
  for (let at = 1; !finished; at += 1) {
    assert.ok(at < 40, 'the recovery ends')
    const { s, run, key } = await stoppedWhileReopening(t), before = orders(s.rig.events), files = s.rig.files, save = files.save.bind(files)
    let saves = 0
    // Written, and the desk is gone before it hears so.
    files.save = async (value: StoredFlowExecution) => { await save(value); if (++saves === at) { files.dead = true; throw new Error('the desk is gone') } }
    await deskStart(s)
    finished = saves < at
    const delivered = orders(s.rig.events) - before
    await s.rig.restart(); await deskStart(s)
    const stored = s.rig.executions.stored(run.id)!, sent = orders(s.rig.events) - before
    if (stored.state === 'stalled') {
      // An order or a Seat cut off in the middle is for the person to look at, as in every other round.
      assert.match(stored.reason ?? '', /may not have reached its Seat|was interrupted while the desk was stopped/, `save ${at}`)
      assert.ok(sent <= 1 && s.rig.board(run.goal).intents.length === 2, `save ${at}`)
      assert.deepEqual([s.journal.state.secondLooks.length, s.journal.state.budget!.rounds.length], [1, 2], `save ${at}`)
    } else {
      // An order delivered before that stop lost its turn with the desk: its card goes back to the same Seat once, as after any quit.
      assert.ok(delivered <= 1, `save ${at}`)
      openedOnce(s, run.id, key, sent - delivered); went += 1
      if (finished) assert.equal(delivered, 1, 'the last pass stops after the order was sent')
    }
  }
  assert.ok(went > 3, 'most of those stops go on by themselves')
})

for (const [why, refuse] of [
  ['the plan’s approval has run out', s => s.setNow(2_000)],
  ['the project was taken from the Lead', s => s.setMember(false)],
] as readonly (readonly [string, (s: Awaited<ReturnType<typeof stoppedWhileReopening>>['s']) => void])[]) {
  test(`a second look that may not go on after the restart stops the run and says so: ${why}`, async t => {
    const { s, run } = await stoppedWhileReopening(t), before = orders(s.rig.events)
    refuse(s)
    await s.rig.flows.resume('lead'); await s.rig.flows.flush()
    const stored = s.rig.executions.stored(run.id)!
    assert.equal(stored.state, 'stalled')
    assert.match(stored.reason ?? '', /plan, budget or project no longer allows it\. Choose Run again to go on\.$/)
    assert.deepEqual([s.rig.board(run.goal).intents.length, orders(s.rig.events) - before, s.journal.state.budget!.rounds.length], [1, 0, 2])
  })
}

test('a Lead’s ordinary step stopped while opening is taken up once the Lead’s record is back, or says why not', async t => {
  const { leadRig } = await import('./fixtures/lead.js')
  for (const allowed of [true, false]) {
    const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), at = 'c'.repeat(40)
    s.rig.beforeClaim = n => { const seat = s.rig.seats.get(`seat-${n}`)!; Object.assign(seat.checkout, { head: at }); s.rig.heads.set(seat.checkout.cwd, { at, dirty: false }) }
    const run = await s.start(), first = run.rounds[0]!, files = s.rig.files, save = files.save.bind(files)
    Object.assign(s.budgets.port, { seats: () => [...s.rig.seats.values()], delegation: () => 'none', usage: async () => ({ complete: true, samples: [] }) })
    files.save = async (value: StoredFlowExecution) => { await save(value); if (value.rounds.length === 2) { files.dead = true; throw new Error('the desk is gone') } }
    await s.rig.team.complete(first.cards[0]!, { outcome: 'committed' }, s.rig.sessionOf(first.seats[0]!))
    await s.rig.flows.flush().catch(() => {}); await s.rig.restart()
    Object.assign(s.budgets.port, { available: () => false })
    await s.rig.flows.resume('person'); await s.rig.flows.flush()
    const waiting = s.rig.executions.stored(run.id)!
    assert.deepEqual([waiting.state, waiting.rounds.at(-1)!.role, waiting.rounds.at(-1)!.state], ['running', 'review', 'opening'])
    Object.assign(s.budgets.port, { available: () => true }); s.setMember(allowed)
    await s.rig.flows.resume('lead'); await s.rig.flows.flush()
    const stored = s.rig.executions.stored(run.id)!
    assert.deepEqual([stored.state, stored.rounds.length, stored.rounds.at(-1)!.state], allowed ? ['running', 2, 'running'] : ['stalled', 2, 'opening'])
    if (!allowed) assert.match(stored.reason ?? '', /Choose Run again to go on\.$/)
  }
})

/** A Lead's Run whose first worker was inside its turn when the desk stopped. */
const stoppedAtWork = async (t: Parameters<typeof goalRig>[0]) => {
  const { leadRig } = await import('./fixtures/lead.js')
  const s = await leadRig(t, 'recipe-2', { realAcceptance: true }), run = await s.start()
  Object.assign(s.budgets.port, { seats: () => [...s.rig.seats.values()], delegation: () => 'none', usage: async () => ({ complete: true, samples: [] }) })
  await s.observe(0); await s.rig.restart()
  return { s, run, seat: run.rounds[0]!.seats[0]!, before: orders(s.rig.events) }
}

test('a Lead’s worker cut off in the first round is handed its card back once the Lead is back', async t => {
  const { s, run, before } = await stoppedAtWork(t)
  await deskStart(s)
  const stored = s.rig.executions.stored(run.id)!
  assert.deepEqual([stored.state, stored.rounds.length, orders(s.rig.events) - before], ['running', 1, 1])
  await s.rig.flows.resume('lead'); await s.rig.flows.flush()
  assert.equal(orders(s.rig.events) - before, 1, 'and never again')
})

test('what the desk’s own resume already sent is not sent again when the Lead is back', async t => {
  for (const begun of [false, true]) {
    const { s, run, seat, before } = await stoppedAtWork(t)
    await s.rig.flows.resume('person'); await s.rig.flows.flush()
    assert.equal(orders(s.rig.events) - before, 1)
    if (begun) { s.rig.busySeats.add(seat); s.rig.lastTurns.set(seat, 'turn-1') }
    await s.rig.flows.resume('lead'); await s.rig.flows.flush()
    assert.deepEqual([orders(s.rig.events) - before, s.rig.executions.stored(run.id)!.state], [1, 'running'], begun ? 'in its turn' : 'not begun yet')
  }
})

test('a Lead’s Run at work that is refused after the restart says so, unless its worker is in a turn', async t => {
  for (const busy of [false, true]) {
    const { s, run, seat, before } = await stoppedAtWork(t)
    if (busy) s.rig.busySeats.add(seat)
    await deskStart(s, () => s.setMember(false))
    const stored = s.rig.executions.stored(run.id)!
    assert.deepEqual([stored.state, orders(s.rig.events) - before], [busy ? 'running' : 'stalled', 0])
    if (!busy) assert.equal(stored.reason, 'HarnessDesk stopped while card #1 was being worked on, and the Run could not go on afterwards: the Lead’s plan, budget or project no longer allows it. Choose Run again to go on.')
  }
})

test('Stop pressed during the recovery is the only thing recorded', async t => {
  // While the gate is read, before the second look looks at the run, and while that look is being admitted.
  for (const during of ['gate', 'admission'] as const) {
    const { s, run } = await stoppedWhileReopening(t), saved: string[] = [], files = s.rig.files, save = files.save.bind(files)
    files.save = async (value: StoredFlowExecution) => { saved.push(`${value.state}: ${value.reason}`); await save(value) }
    let stopping: Promise<unknown> | null = null
    const stop = () => { stopping ??= s.rig.executions.stop(run.id) }
    const gate = s.budgets.gate.bind(s.budgets), prepare = s.budgets.prepareSecondLook.bind(s.budgets)
    if (during === 'gate') s.budgets.gate = async value => { const answer = await gate(value); stop(); return answer }
    else s.budgets.prepareSecondLook = async (...args) => { stop(); await prepare(...args); throw new Error('lead-second-look-not-approved') }
    await s.rig.flows.resume('lead'); await stopping; await s.rig.flows.flush()
    assert.ok(stopping, `${during}: Stop was pressed`)
    assert.equal(s.rig.executions.stored(run.id)!.state, 'stopped')
    assert.deepEqual(saved.filter(one => one.startsWith('stalled')), [], during)
    assert.equal(s.rig.board(run.goal).intents.length, 1)
  }
})

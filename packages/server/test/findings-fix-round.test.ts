import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { EvidenceRecord } from '@harnessdesk/protocol'

import { findingsRig, SHA2, type FindingsRig } from './fixtures/findings-rig.js'

/*
 * `when: { findings: open }` on the real flow engine and findings plane: a
 * reviewer that approves while findings it raised are still open sends the
 * writer back once; a person's declined exception is not the writer's to
 * answer; and a spent budget goes to the handoff, which says how many are
 * still open.
 */

const FLOW = (budget = 10): string => `
version: 2
name: Write and review
roles:
  fixer: { kind: agent, uses: implementer, grant: edit, independentOf: [] }
  reviewer: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [] }
  referee: { kind: person, outcomes: [merged, dropped] }
complete: { referee: [merged, dropped] }
seed: { role: fixer, title: "Fix it" }
rules:
  - { id: to-review, on: fixer, then: { role: reviewer, title: "Review the fix" } }
  - { id: again, on: reviewer, when: { any: [request-changes] }, then: { role: fixer, title: "Repair the findings" } }
  - { id: fix-open-findings, on: reviewer, when: { every: [approve], findings: open }, then: { role: fixer, title: "Answer the open findings" } }
  - { id: hand, on: reviewer, when: { every: [approve] }, then: { role: referee, title: "Hand over, open {{findings.open}}" } }
messaging: board-only
wait: 240
budget: { rounds: ${budget}, without-progress: 5 }
`

const rig = (t: { after(fn: () => Promise<void>): void }, budget?: number): Promise<FindingsRig> =>
  findingsRig(t, { reviewers: ['code-reviewer'], flow: FLOW(budget) })

/** The open reviewer card's own Seat reviews the committed work: raises what it was given, then approves. */
const review = async (
  f: FindingsRig,
  raises: readonly { readonly request: string; readonly category: 'ordinary' | 'security' | 'regression'; readonly blocking: boolean }[],
  verdict: 'approve' | 'request-changes' = 'approve',
): Promise<string[]> => {
  const card = f.cards('reviewer').find((one) => one.state === 'claimed')!
  const holder = [...f.rig.seats.values()].find((seat) => seat.session.sessionId === card.claim?.sessionId)!
  const candidate = await f.candidate(card.id, String(holder.id))
  const ids: string[] = []
  for (const one of raises) {
    const made = await f.plane.raise({ intent: card.id, candidate: candidate.id, request: one.request, title: one.request, body: `Body of ${one.request}`, category: one.category, blocking: one.blocking }, f.scope(String(holder.id)))
    ids.push(made.id)
  }
  await f.finishReviews(verdict)
  return ids
}

const titles =(f: FindingsRig, role: string): string[] => f.cards(role).map((card) => card.title)

test('an approve that leaves open findings sends the writer back before the handoff', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  await review(f, [{ request: 'nit', category: 'ordinary', blocking: false }])
  assert.deepEqual(titles(f, 'fixer'), ['Fix it', 'Answer the open findings'])
  assert.equal(f.cards('referee').length, 0, 'the person is not asked yet')
})

test('an approve with nothing open goes straight to the handoff', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  await review(f, [])
  assert.deepEqual(titles(f, 'fixer'), ['Fix it'])
  assert.deepEqual(titles(f, 'referee'), ['Hand over, open 0'])
})

test('the writer is sent back once: a second approve with the finding still open goes to the person, who is told how many', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  await review(f, [{ request: 'nit', category: 'ordinary', blocking: false }])
  await f.finishFixer()
  await review(f, [{ request: 'another', category: 'ordinary', blocking: false }])
  assert.equal(f.cards('fixer').length, 2, 'no third writer round')
  assert.deepEqual(titles(f, 'referee'), ['Hand over, open 2'])
})

test('a spent budget goes to the person with the open count, and nothing is dropped', async (t) => {
  const f = await rig(t, 3)
  await f.finishFixer()
  await review(f, [{ request: 'nit', category: 'ordinary', blocking: false }])
  assert.equal(f.cards('fixer').length, 1, 'a budget of 3 cannot hold a repair, its review and the handoff')
  assert.deepEqual(titles(f, 'referee'), ['Hand over, open 1'])
})

test('a request for changes still outranks it', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  await review(f, [{ request: 'bug', category: 'ordinary', blocking: true }], 'request-changes')
  assert.deepEqual(titles(f, 'fixer'), ['Fix it', 'Repair the findings'])
})

test('a security finding the person declined does not send the writer back', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  const [security] = await review(f, [{ request: 'xss', category: 'security', blocking: false }])
  assert.ok(f.rig.executions.stored(f.run)!.findings!.stopped, 'the run waits for a person to decide the security finding')
  assert.equal(f.cards('fixer').length, 1, 'nothing is sent to the writer before the person decides')
  const view = await f.plane.runView(f.run)
  assert.deepEqual(view.pendingExceptions, [security])
  await f.plane.decideRun({ goal: f.goal, run: f.run, round: view.round, stamp: view.stamp, action: { kind: 'decline-exceptions', findings: [security!] }, reason: 'not exploitable here' })
  await f.rig.flows.flush()
  assert.equal(f.rig.executions.stored(f.run)!.findings!.extraRound, null)
  assert.equal(f.cards('fixer').length, 1, 'a declined finding is not the writer’s to answer')
  assert.deepEqual(titles(f, 'referee'), ['Hand over, open 0'])
  // The list beside that sentence names what it counts, and the Goal's own list still holds the declined one.
  const left = await f.plane.list({ goal: f.goal, filter: 'open', run: f.run })
  assert.deepEqual([left.rows.length, left.totals!.open], [0, 0])
  assert.deepEqual((await f.plane.list({ goal: f.goal, filter: 'open' })).rows.map((one) => one.id), [security])
})

test('a security finding the person admitted goes to the writer', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  const [security] = await review(f, [{ request: 'xss', category: 'security', blocking: false }])
  const view = await f.plane.runView(f.run)
  await f.plane.decideRun({ goal: f.goal, run: f.run, round: view.round, stamp: view.stamp, action: { kind: 'admit-exceptions', findings: [security!] }, reason: 'real' })
  await f.rig.flows.flush()
  assert.equal(f.rig.executions.stored(f.run)!.findings!.extraRound, null)
  assert.deepEqual(titles(f, 'fixer'), ['Fix it', 'Answer the open findings'])
})

test('rounds a person authorized past the budget leave room for the repair', async (t) => {
  const f = await rig(t, 3)
  const file = join(f.rig.dir, 'flows-v2', `${encodeURIComponent(f.run)}.json`)
  const stored = JSON.parse(await readFile(file, 'utf8'))
  stored.findings = { ...stored.findings, extraRound: { after: 1, reason: 'one more try', count: 4 } }
  await writeFile(file, JSON.stringify(stored))
  await f.restart()
  await f.finishFixer()
  await review(f, [{ request: 'nit', category: 'ordinary', blocking: false }])
  assert.deepEqual(titles(f, 'fixer'), ['Fix it', 'Answer the open findings'], 'the authorization holds a repair, its review and the handoff')
  assert.equal(f.cards('referee').length, 0)
})

test('a repair round half opened before a restart is recovered as the repair, not read as the repair already used', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  await review(f, [{ request: 'nit', category: 'ordinary', blocking: false }])
  const file = join(f.rig.dir, 'flows-v2', `${encodeURIComponent(f.run)}.json`)
  const stored = JSON.parse(await readFile(file, 'utf8'))
  const repair = stored.rounds.at(-1)
  assert.equal(repair.role, 'fixer')
  assert.match(repair.cause, /^after:\d+:fix-open-findings$/)
  stored.rounds[stored.rounds.length - 1] = { ...repair, state: 'opening' }
  await writeFile(file, JSON.stringify(stored))
  await f.restart()
  const recovered = f.rig.executions.stored(f.run)!.rounds.at(-1)!
  assert.equal(recovered.role, 'fixer', 'the recovered round keeps the repair it was opened for')
  assert.notEqual(recovered.state, 'opening')
  assert.deepEqual(titles(f, 'fixer'), ['Fix it', 'Answer the open findings'])
  assert.equal(f.cards('referee').length, 0, 'the person is not handed the run in place of the repair')
})

/** A ledger carry keeps its original run and round while changing active owner. */
const carryAdvisory = async (f: FindingsRig, category: 'ordinary' | 'security' = 'ordinary'): Promise<string> => {
  const id = 'finding-00000000-0000-4000-8000-000000000001'
  const at = '1'.repeat(40)
  const origin = { goal: 'earlier-goal', run: 'earlier-run', round: 2, card: 2, seat: 'earlier-reviewer', at }
  const raised: EvidenceRecord = {
    id: 'earlier-raise', fact: { kind: 'finding', id, state: 'open', at },
    card: { board: origin.goal, id: origin.card }, checkout: { cwd: '/repo', branch: 'fix' },
    seat: origin.seat, round: origin.round, observedAt: 1, posted: null,
    finding: { version: 1, sequence: 1, operation: 'earlier-raise', origin,
      event: { kind: 'raise', title: 'Carried advisory', body: 'Still open.', category, blocking: false, related: null, anchor: null } },
  }
  const carried: EvidenceRecord = {
    ...raised, id: 'carry-to-current', card: null, seat: null, round: null, observedAt: 2,
    finding: { version: 1, sequence: 2, operation: 'carry-to-current', origin,
      event: { kind: 'carry', from: origin.goal, receipt: 'earlier-receipt', to: f.goal } },
  }
  await f.store.append('/repo', 'evidence', [{ type: 'evidence', record: raised }, { type: 'evidence', record: carried }])
  const view = await f.view(id)
  assert.equal(view.ownerGoal, f.goal)
  assert.equal(view.origin.run, 'earlier-run')
  assert.equal(view.problem, null)
  return id
}

for (const category of ['ordinary', 'security'] as const) test(`the handoff counts a carried ${category} advisory without spending the current run's repair round`, async t => {
  const f = await rig(t)
  await carryAdvisory(f, category)
  const gate = await f.plane.gate(f.run)
  assert.equal(gate?.open, 1)
  assert.deepEqual(gate?.openByRound, {}, 'the earlier run does not own a round in this run')
  await f.finishFixer()
  await review(f, [])
  assert.equal(f.cards('fixer').length, 1, 'carried findings alone do not request the one repair round')
  assert.deepEqual(titles(f, 'referee'), ['Hand over, open 1'])
})

test('the handoff counts both carried and current-run advisories after the one repair round', async t => {
  const f = await rig(t)
  await carryAdvisory(f)
  await f.finishFixer()
  await review(f, [{ request: 'current nit', category: 'ordinary', blocking: false }])
  assert.deepEqual(titles(f, 'fixer'), ['Fix it', 'Answer the open findings'])
  const gate = await f.plane.gate(f.run)
  assert.equal(gate?.open, 2)
  assert.equal(gate?.openByRound?.[2], 1, 'only the finding raised by this review counts toward its repair')
  await f.finishFixer()
  await review(f, [])
  assert.deepEqual(titles(f, 'referee'), ['Hand over, open 2'])
})


test('a blocking regression from the repair review opens the last agreed writer round', async (t) => {
  const f = await rig(t, 5)
  await f.finishFixer()
  await review(f, [{ request: 'first bug', category: 'ordinary', blocking: true }], 'request-changes')
  f.rig.heads.set('/repo', { at: SHA2, dirty: false })
  await f.finishFixer()
  const [regression] = await review(f, [{ request: 'repair regression', category: 'regression', blocking: true }], 'request-changes')
  const view = await f.plane.runView(f.run)
  assert.deepEqual(view.pendingExceptions, [])
  assert.equal(view.blocking, 2)
  assert.equal(f.cards('fixer').at(-1)?.state, 'claimed')
  assert.equal(f.cards('fixer').length, 3)
  assert.ok(f.rig.executions.stored(f.run)!.findings!.series.some(series => series.exceptions.includes(regression!)))
  assert.equal(f.rig.executions.stored(f.run)!.findings!.extraRound, null)
})

test('a blocking security finding on the first review goes straight to the writer', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  const [security] = await review(f, [{ request: 'access check', category: 'security', blocking: true }], 'request-changes')
  const view = await f.plane.runView(f.run)
  assert.deepEqual(view.pendingExceptions, [])
  assert.equal(f.cards('fixer').at(-1)?.state, 'claimed')
  assert.ok(f.rig.executions.stored(f.run)!.findings!.series.some(series => series.initial.includes(security!)))
})

test('an approval with a new blocking regression still opens the last agreed writer round', async (t) => {
  const f = await rig(t, 5)
  await f.finishFixer()
  await review(f, [{ request: 'first advisory', category: 'ordinary', blocking: false }])
  assert.equal(f.cards('fixer').length, 2, 'the advisory repair cycle was already used')
  f.rig.heads.set('/repo', { at: SHA2, dirty: false })
  await f.finishFixer()
  await review(f, [{ request: 'repair regression', category: 'regression', blocking: true }])
  assert.equal(f.cards('fixer').length, 3)
  assert.equal(f.cards('referee').length, 0)
})

test('a partial decision stays paused and the final decision uses the existing budget', async (t) => {
  const f = await rig(t)
  await f.finishFixer()
  const [security, regression] = await review(f, [
    { request: 'security', category: 'security', blocking: false },
    { request: 'regression', category: 'regression', blocking: false },
  ], 'request-changes')
  const decide = async (kind: 'admit-exceptions' | 'decline-exceptions', finding: string) => {
    const view = await f.plane.runView(f.run)
    await f.plane.decideRun({ goal: f.goal, run: f.run, round: view.round, stamp: view.stamp, action: { kind, findings: [finding] }, reason: '' })
    await f.rig.flows.flush()
  }
  await decide('admit-exceptions', security!)
  assert.deepEqual((await f.plane.runView(f.run)).pendingExceptions, [regression])
  assert.equal(f.cards('fixer').length, 1)
  await decide('decline-exceptions', regression!)
  assert.equal(f.cards('fixer').length, 2)
  assert.equal(f.rig.executions.stored(f.run)!.findings!.extraRound, null)
})

test('a decision at the round limit reveals the ceiling without spending another round', async (t) => {
  const f = await rig(t, 2)
  await f.finishFixer()
  const [security] = await review(f, [{ request: 'security', category: 'security', blocking: false }], 'request-changes')
  const view = await f.plane.runView(f.run)
  assert.deepEqual(view.pendingExceptions, [security])
  await f.plane.decideRun({ goal: f.goal, run: f.run, round: view.round, stamp: view.stamp, action: { kind: 'admit-exceptions', findings: [security!] }, reason: '' })
  await f.rig.flows.flush()
  assert.equal((await f.plane.runView(f.run)).ceilingStop, true)
  assert.equal(f.cards('fixer').length, 1)
})

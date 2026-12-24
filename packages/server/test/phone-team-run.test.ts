import assert from 'node:assert/strict'
import test from 'node:test'

import type { EvidenceRecord, FlowExecution, FlowRoundState, PhoneRunNeed } from '@harnessdesk/protocol'

import { parseFlowPolicy } from '../src/flow-policy.js'
import { phoneTeamRun, phoneTeamRunLight, type PhoneRunFacts } from '../src/phone-team-run.js'

/*
 * What a phone is told of a Run is derived from what the desk recorded: a check's exit status and the commit it ran
 * at, a review's verdict and the commit it read, and the commit the change is on now. These tests hand the derivation
 * those records and nothing else, so no sentence an agent wrote can move a state.
 */

const GOAL = 'goal-1'
const A = 'a'.repeat(40), B = 'b'.repeat(40)

const SOURCE = [
  'version: 2',
  'name: Write, check and review',
  'inputs:',
  '  work: { label: Task }',
  'roles:',
  '  writer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }',
  '  verify: { kind: check, run: "pnpm test", exits: { "0": pass }, otherwise: fail, timeout: 900 }',
  '  reviewer: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [writer] }',
  '  referee: { kind: person, outcomes: [merged, dropped], review: true }',
  'complete: { referee: [merged, dropped] }',
  'seed: { role: writer, title: "{{work}}" }',
  'rules:',
  '  - { id: to-verify, on: writer, when: { every: [committed] }, then: { role: verify, title: Check the change } }',
  '  - { id: to-review, on: verify, when: { every: [pass] }, then: { role: reviewer, title: Review the change } }',
  '  - { id: fix-again, on: reviewer, when: { any: [request-changes] }, then: { role: writer, title: Answer the review } }',
  '  - { id: to-person, on: reviewer, when: { every: [approve], evidence: [{ review: approve }] }, then: { role: referee, title: Merge the reviewed change } }',
  'messaging: board-only',
  'wait: 240',
  '',
].join('\n')

const policy = (source = SOURCE) => {
  const parsed = parseFlowPolicy(source)
  assert.equal(parsed.document?.format, 'agents', JSON.stringify(parsed.problems))
  return parsed.document!.flow
}

const round = (n: number, role: string, state: FlowRoundState['state'], seats: string[] = []): FlowRoundState =>
  ({ n, role, cards: [n], seats, evidence: [], state, cause: `r${n}` })

const execution = (rounds: FlowRoundState[], over: Partial<FlowExecution> = {}, source = SOURCE): FlowExecution => ({
  version: 2, id: 'flow-run-1', goal: GOAL, document: { format: 'agents', flow: policy(source) }, state: 'running', rounds, operations: [],
  legacyRun: null, reason: null, startedAt: 1000, startedBy: { via: 'phone', client: 'device-1', name: 'Jane’s phone', request: 'key-1' }, ...over,
})

let serial = 0
const check = (at: string, exit: number | null, over: Partial<Extract<EvidenceRecord['fact'], { kind: 'check' }>> = {}, record: Partial<EvidenceRecord> = {}): EvidenceRecord => ({
  id: `e${++serial}`, fact: { kind: 'check', name: 'verify', run: 'pnpm test', exit, timedOut: false, at, counted: true, dirty: false, tail: exit === 0 ? 'ok 12 tests' : 'not ok 3\n1 failed', ...over },
  card: { board: GOAL, id: 2 }, round: 2, seat: null, observedAt: 2000 + serial, ...record,
})
const review = (at: string, verdict: string, by = 'seat-reviewer', record: Partial<EvidenceRecord> = {}): EvidenceRecord => ({
  id: `e${++serial}`, fact: { kind: 'review', verdict, by, at }, card: { board: GOAL, id: 3 }, round: 3, seat: by, observedAt: 3000 + serial, ...record,
})

const SEATS: Record<string, { role: string; agent: { name: string; model?: string } }> = {
  'seat-writer': { role: 'writer', agent: { name: 'Agent A', model: 'Model One' } },
  'seat-reviewer': { role: 'reviewer', agent: { name: 'Agent B' } },
}

const card = (id: number, role: string, state: 'open' | 'claimed' | 'done', outcome?: string) => ({ id, title: `${role} card`, state, role, ...(outcome ? { outcome } : {}) }) as PhoneRunFacts['cards'][number]

/** The Run at the person's step: written, checked, reviewed, and the referee's card open. */
const atReferee = (records: EvidenceRecord[], commit: string | null = A, asks: PhoneRunNeed[] = [], over: Partial<FlowExecution> = {}): PhoneRunFacts => ({
  execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', 'closed', ['seat-reviewer']), round(4, 'referee', 'running')], over),
  cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve'), card(4, 'referee', 'open')],
  records, subject: { commit, branch: 'hd/goal-1', candidates: commit === null ? 0 : 1 },
  seat: id => SEATS[id] ?? null, asks,
})

test('checks passed, an independent approval and the person’s step are three facts, and together they read as ready', () => {
  const run = phoneTeamRun(atReferee([check(A, 0), review(A, 'approve')]))!
  assert.equal(run.state, 'ready')
  assert.equal(run.landing, 'waiting-for-you')
  assert.deepEqual(run.checks.map(one => [one.name, one.command, one.state, one.exit, one.outcome, one.commit]), [['verify', 'pnpm test', 'passed', 0, 'pass', A]])
  assert.deepEqual(run.reviews.map(one => [one.role, one.reviewer.name, one.independent, one.verdict, one.approves, one.commit, one.stale]),
    [['reviewer', 'Agent B', true, 'approve', true, A, false]])
  assert.deepEqual(run.needs, [{ kind: 'desk', title: 'referee card', detail: 'This step is decided at the computer.' }], 'the merge waits at the desk')
  assert.deepEqual(run.steps.map(step => [step.n, step.role, step.kind, step.state, step.outcome]),
    [[1, 'writer', 'agent', 'done', 'committed'], [2, 'verify', 'check', 'done', 'pass'], [3, 'reviewer', 'agent', 'done', 'approve'], [4, 'referee', 'person', 'running', undefined]])
  assert.deepEqual(run.steps[0]!.agent, { name: 'Agent A', model: 'Model One' })
  assert.deepEqual({ run: run.run, team: run.team, flow: run.flow, startedBy: run.startedBy, startedByName: run.startedByName, subject: run.subject },
    { run: 'flow-run-1', team: GOAL, flow: { name: 'Write, check and review' }, startedBy: 'phone', startedByName: 'Jane’s phone', subject: { commit: A, branch: 'hd/goal-1', candidates: 1 } })
  assert.deepEqual(phoneTeamRunLight(run), { id: 'flow-run-1', state: 'ready', needs: 1, fromPhone: true })
})

test('a failing check never reads as ready, whatever the board or a review says', () => {
  // The card's own word is "pass" and the reviewer approved; the recorded exit status is what counts.
  for (const [what, record] of [
    ['a non-zero exit', check(A, 1)],
    ['a timeout', check(A, null, { timedOut: true })],
    ['a zero exit that timed out', check(A, 0, { timedOut: true })],
    ['a run that never exited', check(A, null)],
  ] as const) {
    const run = phoneTeamRun(atReferee([record, review(A, 'approve')]))!
    assert.equal(run.checks[0]!.state, 'failed', what)
    assert.equal(run.landing, 'not-ready', what)
    assert.equal(run.state, 'checks-failed', what)
  }
  // A pass that was not about a commit at all: a checkout with uncommitted changes, or one the desk could not prove stayed put.
  for (const [what, record] of [
    ['a dirty checkout', check(A, 0, { dirty: true })],
    ['a result the desk did not count', check(A, 0, { counted: false })],
    ['a result a backup brought', check(A, 0, {}, { restored: { at: 1 } })],
  ] as const) {
    const run = phoneTeamRun(atReferee([record, review(A, 'approve')]))!
    assert.equal(run.checks[0]!.state, 'stale', what)
    assert.notEqual(run.state, 'ready', what)
    assert.equal(run.landing, 'not-ready', what)
  }
  // A later failure defeats an earlier pass of the same commit; an earlier failure is not defeated by nothing.
  const flipped = phoneTeamRun(atReferee([check(A, 0), check(A, 1), review(A, 'approve')]))!
  assert.equal(flipped.checks[0]!.state, 'failed')
  assert.equal(flipped.checks[0]!.exit, 1)
  // A seat's own advisory run of the check is never the check's result.
  const advisory = phoneTeamRun(atReferee([check(A, 0, { advisory: true, counted: false }), review(A, 'approve')]))!
  assert.equal(advisory.checks[0]!.state, 'not-run')
  assert.notEqual(advisory.state, 'ready')
  // No check result at all is not a pass.
  assert.equal(phoneTeamRun(atReferee([review(A, 'approve')]))!.landing, 'not-ready')
  // What the command printed is sent without the desk's paths.
  const leaked = phoneTeamRun({ ...atReferee([check(A, 1, { tail: 'fail in /home/jane/acme-app/src/a.ts\n1 failed' })]) })!
  assert.ok(!(leaked.checks[0]!.tail ?? '').includes('/home/jane'), leaked.checks[0]!.tail ?? '')
})

test('a change after a review makes that review, and the check, stale', () => {
  // Checked and approved at A; the writer's checkout is now on B.
  const run = phoneTeamRun(atReferee([check(A, 0), review(A, 'approve')], B))!
  assert.deepEqual(run.checks.map(one => [one.state, one.commit]), [['stale', A]])
  assert.deepEqual(run.reviews.map(one => [one.stale, one.approves, one.commit]), [[true, true, A]])
  assert.equal(run.landing, 'not-ready')
  assert.equal(run.state, 'needs-you', 'the person’s step still waits, and nothing says the change is ready')
  // Checked again at B, with the review still of A: the check counts and the review does not.
  const rechecked = phoneTeamRun(atReferee([check(A, 0), review(A, 'approve'), check(B, 0)], B))!
  assert.equal(rechecked.checks[0]!.state, 'passed')
  assert.equal(rechecked.landing, 'not-ready')
  // Reviewed again at B: only the latest verdict of the seat is listed, and now all of it is about B.
  const rereviewed = phoneTeamRun(atReferee([check(A, 0), review(A, 'approve'), check(B, 0), review(B, 'approve')], B))!
  assert.deepEqual(rereviewed.reviews.map(one => [one.commit, one.stale]), [[B, false]])
  assert.equal(rereviewed.state, 'ready')
  // Uncommitted work in the writer's checkout is on no commit: nothing recorded is about it.
  const dirty = phoneTeamRun(atReferee([check(A, 0), review(A, 'approve')], null))!
  assert.deepEqual([dirty.checks[0]!.state, dirty.reviews[0]!.stale, dirty.landing], ['stale', true, 'not-ready'])
})

test('an approval counts only from a role the Flow declares independent, and a request for changes is said', () => {
  // The same Flow with a reviewer that is not declared independent of the writer.
  const dependent = SOURCE.replace('independentOf: [writer]', 'independentOf: []')
  const facts = atReferee([check(A, 0), review(A, 'approve')])
  const run = phoneTeamRun({ ...facts, execution: execution([...facts.execution.rounds], {}, dependent) })!
  assert.equal(run.reviews[0]!.independent, false)
  assert.equal(run.landing, 'not-ready')
  assert.notEqual(run.state, 'ready')
  // A request for changes on the current commit, with the Run ended.
  const ended = execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', 'closed', ['seat-reviewer'])],
    { state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 7 }, reason: 'The run used its 7 rounds.', currentEndedAt: 9000 })
  const asked = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'request-changes')]), execution: ended,
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'request-changes')] })!
  assert.deepEqual([asked.state, asked.landing, asked.reviews[0]!.approves, asked.reason, asked.endedAt], ['changes-requested', 'not-ready', false, 'The run used its 7 rounds.', 9000])
  // One seat approves and another, on the same commit, does not: the change is not ready.
  const split = phoneTeamRun(atReferee([check(A, 0), review(A, 'approve'), review(A, 'request-changes', 'seat-second')]))!
  assert.equal(split.landing, 'not-ready')
  // A word the Flow does not name as its approval is not one, even if it sounds like it.
  assert.equal(phoneTeamRun(atReferee([check(A, 0), review(A, 'looks-good')]))!.reviews[0]!.approves, false)
})

test('what a seat asks comes first, the person’s stop is said, and a merge the person recorded reads as landed', () => {
  const ask: PhoneRunNeed = { kind: 'approval', title: 'writer: Run a command', session: 'agent-a:s1', request: 'hd1:abc', risk: 'high' }
  const waiting = phoneTeamRun(atReferee([check(A, 0), review(A, 'approve')], A, [ask]))!
  assert.equal(waiting.state, 'needs-you', 'a seat that asks is first, even when the change is otherwise ready')
  assert.deepEqual(waiting.needs[0], ask)
  assert.equal(waiting.landing, 'waiting-for-you', 'the three facts stand as they are')
  assert.deepEqual(phoneTeamRunLight(waiting), { id: 'flow-run-1', state: 'needs-you', needs: 2, fromPhone: true })

  const working = phoneTeamRun({ execution: execution([round(1, 'writer', 'running', ['seat-writer'])]), cards: [card(1, 'writer', 'claimed')], records: [],
    subject: { commit: null, branch: null, candidates: 1 }, seat: id => SEATS[id] ?? null, asks: [] })!
  assert.deepEqual([working.state, working.landing, working.checks[0]!.state, working.needs.length], ['running', 'not-ready', 'not-run', 0])

  const stopped = phoneTeamRun({ ...atReferee([check(A, 1)]), execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed')],
    { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped from Jane’s phone' }) })!
  assert.deepEqual([stopped.state, stopped.reason], ['stopped', 'Stopped from Jane’s phone'])

  const facts = atReferee([check(A, 0), review(A, 'approve')])
  const landed = phoneTeamRun({ ...facts, execution: execution(facts.execution.rounds.map(one => ({ ...one, state: 'closed' as const })), { state: 'settled', end: { kind: 'complete' } }),
    cards: [...facts.cards.slice(0, 3), card(4, 'referee', 'done', 'merged')] })!
  assert.deepEqual([landed.state, landed.landing, landed.needs.length], ['done', 'landed', 0])

  // A Run from the window says desk, one from another door says other, and neither carries a phone's name.
  assert.equal(phoneTeamRun(atReferee([], A, [], { startedBy: null }))!.startedBy, 'desk')
  const other = phoneTeamRun(atReferee([], A, [], { startedBy: { via: 'mcp', client: 'example-client@1.0.0' } }))!
  assert.deepEqual([other.startedBy, other.startedByName], ['other', undefined])
  assert.equal(phoneTeamRunLight(other).fromPhone, undefined)
})

test('only this Run’s own records are read, and a run of the old format has nothing to read', () => {
  // A pass and an approval recorded for another card of the same Team (an earlier Run's) are not this Run's.
  const foreign = [check(A, 0, {}, { card: { board: GOAL, id: 90 }, round: 2 }), review(A, 'approve', 'seat-reviewer', { card: { board: GOAL, id: 91 } })]
  const run = phoneTeamRun(atReferee(foreign))!
  assert.deepEqual([run.checks[0]!.state, run.reviews.length, run.landing], ['not-run', 0, 'not-ready'])
  // Several writing checkouts have no single commit: nothing can be about "the" change.
  const compared = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')], null), subject: { commit: null, branch: null, candidates: 2 } })!
  assert.deepEqual([compared.subject.candidates, compared.landing], [2, 'not-ready'])
  const legacy = { ...execution([]), document: { format: 'legacy', flow: {} } } as unknown as FlowExecution
  assert.equal(phoneTeamRun({ ...atReferee([]), execution: legacy }), null)
})

test('a request for changes is never an approval, even where the Flow routes on it as recorded evidence', () => {
  // The loop back to the writer is guarded by the recorded verdict, beside the hand-over to the person.
  const guarded = SOURCE.replace("when: { any: [request-changes] }, then: { role: writer", "when: { any: [request-changes], evidence: [{ review: request-changes }] }, then: { role: writer")
  assert.notEqual(guarded, SOURCE)
  const ended = (verdict: string) => {
    const facts = atReferee([check(A, 0), review(A, verdict)])
    return phoneTeamRun({ ...facts,
      execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', 'closed', ['seat-reviewer'])],
        { state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 7 } }, guarded),
      cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', verdict)] })!
  }
  const asked = ended('request-changes')
  assert.deepEqual([asked.reviews[0]!.approves, asked.landing, asked.state], [false, 'not-ready', 'changes-requested'])
  // The same Run with an approval does read as approved: the rule is about the word, not the Flow.
  assert.deepEqual([ended('approve').reviews[0]!.approves, ended('approve').landing], [true, 'waiting-for-you'])
  // A word of the Flow's own that hands the work to a person is still not the plain approval.
  const own = SOURCE.replace('when: { every: [approve], evidence: [{ review: approve }] }', 'when: { every: [reject], evidence: [{ review: reject }] }')
  const facts = atReferee([check(A, 0), review(A, 'reject')])
  const rejected = phoneTeamRun({ ...facts, execution: execution([...facts.execution.rounds], {}, own) })!
  assert.deepEqual([rejected.reviews[0]!.approves, rejected.landing], [false, 'not-ready'])
  // And where the hand-over rule names its word, another approving word is not it.
  assert.equal(phoneTeamRun(atReferee([check(A, 0), review(A, 'approved')]))!.reviews[0]!.approves, false)
})

test('a Run that stopped with a round unanswered is not ready, whatever was recorded before it stopped', () => {
  const closed = [round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed')]
  const cards = [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'claimed')]
  // Three reviewers were asked and one has approved; the person, or the phone, stops the Run there.
  for (const [what, over] of [
    ['stopped by the person', { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped from Jane’s phone' }],
    ['stalled on a seat', { state: 'stalled', end: { kind: 'stalled' }, reason: 'A seat could not be opened.' }],
  ] as const) {
    const run = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]), cards,
      execution: execution([...closed, round(3, 'reviewer', 'running', ['seat-reviewer', 'seat-second', 'seat-third'])], over) })!
    assert.equal(run.landing, 'not-ready', what)
    assert.notEqual(run.state, 'ready', what)
  }
  // The reviewer approved with findings open, the repair round opened, and the Run ran out before the writer committed.
  const repair = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve'), card(4, 'writer', 'claimed')],
    execution: execution([...closed, round(3, 'reviewer', 'closed', ['seat-reviewer']), round(4, 'writer', 'running', ['seat-writer'])],
      { state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 7 }, reason: 'The run used its 7 rounds.' }) })!
  assert.deepEqual([repair.landing, repair.state], ['not-ready', 'done'])
  assert.deepEqual(repair.steps.at(-1), { n: 4, role: 'writer', kind: 'agent', state: 'stopped', agent: { name: 'Agent A', model: 'Model One' } })
})

test('a Run the engine stopped has every round closed, and one with a card unanswered is still not ready', () => {
  // As the engine leaves a stopped Run: every round is marked closed, answered or not. The cards keep what was answered.
  const closed = [round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', 'closed', ['seat-reviewer', 'seat-second', 'seat-third'])]
  const threeAsked = { ...round(3, 'reviewer', 'closed', ['seat-reviewer', 'seat-second', 'seat-third']), cards: [3, 5, 6] }
  const stopped = { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped from Jane’s phone' } as const
  // Three reviewers were asked, one approved, and the person stopped the Run: two cards were never answered.
  for (const [what, left] of [['still held by their seats', 'claimed'], ['abandoned by the stop', 'abandoned'], ['never taken', 'open']] as const) {
    const run = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]),
      execution: execution([closed[0]!, closed[1]!, threeAsked], stopped),
      cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve'),
        { ...card(5, 'reviewer', 'open'), state: left }, { ...card(6, 'reviewer', 'open'), state: left }] })!
    assert.equal(run.landing, 'not-ready', what)
    assert.equal(run.state, 'stopped', what)
    assert.deepEqual(run.steps.map(step => step.state), ['done', 'done', 'stopped'], what)
  }
  // A card that was closed with no answer on it is not an answer either.
  const blank = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]), execution: execution(closed, stopped),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done')] })!
  assert.equal(blank.landing, 'not-ready')
  // Stopped with every card answered, checks passed and the approval of this commit recorded: the three facts hold.
  const whole = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]), execution: execution(closed, stopped),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve')] })!
  assert.deepEqual([whole.landing, whole.state], ['waiting-for-you', 'ready'])
  // A repair that was asked for and not made, in a Run that then ran out: its writer card has no answer.
  const repair = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]),
    execution: execution([...closed.slice(0, 2), round(3, 'reviewer', 'closed', ['seat-reviewer']), round(4, 'writer', 'closed', ['seat-writer'])],
      { state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 7 }, reason: 'The run used its 7 rounds.' }),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve'), card(4, 'writer', 'claimed')] })!
  assert.deepEqual([repair.landing, repair.state], ['not-ready', 'done'])
})

test('a card the person abandoned while the Flow went on leaves nothing undone: only the last round’s cards are read', () => {
  // Three reviewers were asked. Two asked for changes and the person abandoned the third's card; the Flow's rule
  // (any request for changes) opened the repair without that seat. The writer committed B, the check passed at B,
  // and all three reviewers approved B. The engine opens a round only once the one before it was decided.
  const reviewers = ['seat-reviewer', 'seat-second', 'seat-third']
  const rounds = (last: FlowRoundState[]): FlowRoundState[] => [
    round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'),
    { ...round(3, 'reviewer', 'closed', reviewers), cards: [3, 5, 6] },
    { ...round(4, 'writer', 'closed', ['seat-writer']), cards: [7] }, { ...round(5, 'verify', 'closed'), cards: [8] },
    ...last,
  ]
  const before = [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'request-changes'), card(5, 'reviewer', 'done', 'request-changes'),
    { ...card(6, 'reviewer', 'open'), state: 'abandoned' as const }, card(7, 'writer', 'done', 'committed'), card(8, 'verify', 'done', 'pass')]
  const at = (id: number, n: number) => ({ card: { board: GOAL, id }, round: n })
  const records = [check(A, 0), review(A, 'request-changes'), review(A, 'request-changes', 'seat-second', at(5, 3)), check(B, 0, {}, at(8, 5)),
    ...reviewers.map((seat, index) => review(B, 'approve', seat, at(9 + index, 6)))]
  const secondReview = { ...round(6, 'reviewer', 'closed', reviewers), cards: [9, 10, 11] }
  const approved = [9, 10, 11].map(id => card(id, 'reviewer', 'done', 'approve'))
  const facts = (execution_: FlowExecution, cards: PhoneRunFacts['cards']): PhoneRunFacts => ({ ...atReferee(records, B), execution: execution_, cards })

  // At the person's step: ready, and the step with the abandoned card is done, since the Flow went on past it.
  const waiting = phoneTeamRun(facts(execution(rounds([secondReview, { ...round(7, 'referee', 'running'), cards: [12] }])), [...before, ...approved, card(12, 'referee', 'open')]))!
  assert.deepEqual([waiting.landing, waiting.state], ['waiting-for-you', 'ready'])
  assert.deepEqual(waiting.steps.map(step => step.state), ['done', 'done', 'done', 'done', 'done', 'done', 'running'])
  assert.deepEqual(waiting.reviews.map(one => [one.approves, one.stale, one.commit]), [[true, false, B], [true, false, B], [true, false, B]])
  // Stopped there, with every round closed as the engine leaves it: the same three facts hold, and no earlier step reads as stopped.
  const stopped = phoneTeamRun(facts(execution(rounds([secondReview, { ...round(7, 'referee', 'closed'), cards: [12] }]), { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped at the desk' }),
    [...before, ...approved, card(12, 'referee', 'open')]))!
  assert.deepEqual([stopped.landing, stopped.state], ['waiting-for-you', 'ready'])
  assert.deepEqual(stopped.steps.slice(0, 6).map(step => step.state), ['done', 'done', 'done', 'done', 'done', 'done'])
  // While the second review is still out, the Run is running and not ready: the last round's cards are what is read.
  const out = [card(9, 'reviewer', 'done', 'approve'), card(10, 'reviewer', 'claimed'), card(11, 'reviewer', 'claimed')]
  const during = phoneTeamRun(facts(execution(rounds([{ ...secondReview, state: 'running' }])), [...before, ...out]))!
  assert.deepEqual([during.landing, during.state], ['not-ready', 'running'])
  // Stopped during it, the round is closed by the stop with two cards unanswered: not ready, and that step reads as stopped.
  const cut = phoneTeamRun(facts(execution(rounds([secondReview]), { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped from Jane’s phone' }), [...before, ...out]))!
  assert.deepEqual([cut.landing, cut.state], ['not-ready', 'stopped'])
  assert.deepEqual(cut.steps.map(step => step.state), ['done', 'done', 'done', 'done', 'done', 'stopped'])
  // The abandoned card in the last round, with no rule to carry the Flow on, is still work left undone.
  const stalled = phoneTeamRun(facts(execution(rounds([]).slice(0, 3), { state: 'stalled', end: { kind: 'stalled' }, reason: 'No rule matched.' }), before.slice(0, 5)))!
  assert.equal(stalled.landing, 'not-ready')
  assert.notEqual(stalled.state, 'ready')
})

test('a change the person dropped is not ready: the person’s own answer ends it, whatever the checks and reviews say', () => {
  const facts = atReferee([check(A, 0), review(A, 'approve')])
  const closed = facts.execution.rounds.map(one => ({ ...one, state: 'closed' as const }))
  // Checked, approved, and then declined at the person's step: the Flow's other terminal answer.
  const dropped = phoneTeamRun({ ...facts, execution: execution(closed, { state: 'settled', end: { kind: 'complete' } }),
    cards: [...facts.cards.slice(0, 3), card(4, 'referee', 'done', 'dropped')] })!
  assert.deepEqual([dropped.landing, dropped.state], ['not-ready', 'done'])
  assert.deepEqual(dropped.steps.at(-1), { n: 4, role: 'referee', kind: 'person', state: 'done', outcome: 'dropped' })
  assert.deepEqual(phoneTeamRunLight(dropped).state, 'done')
  // The green evidence is still shown as what it is; it no longer says the change waits for a merge.
  assert.deepEqual([dropped.checks[0]!.state, dropped.reviews[0]!.approves], ['passed', true])
  // Merged stays landed, and an open person step still waits.
  const merged = phoneTeamRun({ ...facts, execution: execution(closed, { state: 'settled', end: { kind: 'complete' } }),
    cards: [...facts.cards.slice(0, 3), card(4, 'referee', 'done', 'merged')] })!
  assert.deepEqual([merged.landing, merged.state], ['landed', 'done'])
  assert.deepEqual([phoneTeamRun(facts)!.landing, phoneTeamRun(facts)!.state], ['waiting-for-you', 'ready'])
})

test('what a check printed is cleaned whole and then cut, so a cut never leaves a value without its name', () => {
  // The kept tail is 2,000 characters. Here the cut falls right after `password=`, so the value would lead the tail.
  const after = `hunter2-swordfish\n${'ok 1 test\n'.repeat(250)}`
  const printed = `${'setup line\n'.repeat(40)}password=${after.slice(0, 2000)}`
  assert.equal(printed.slice(-2000).startsWith('hunter2-swordfish'), true, 'the cut alone would start with the value')
  const run = phoneTeamRun(atReferee([check(A, 1, { tail: printed }), review(A, 'approve')]))!
  const tail = run.checks[0]!.tail ?? ''
  assert.ok(!tail.includes('hunter2-swordfish'), tail.slice(0, 80))
  assert.ok(tail.length <= 2000 && tail.includes('ok 1 test'))
})

test('a kept record that begins inside a line loses that piece: a path cut there no longer looks like a path', () => {
  // A record keeps the last 4,000 characters, so a full one can begin in the middle of a home path.
  const piece = 'ers/jane/code/app/a.ts:3 failed'
  const rest = `${'x'.repeat(60)}\n`.repeat(80)
  const kept = `${piece}\n${rest}`.slice(0, 4000).padEnd(4000, '.')
  assert.equal(kept.length, 4000)
  const tail = phoneTeamRun(atReferee([check(A, 1, { tail: kept }), review(A, 'approve')]))!.checks[0]!.tail ?? ''
  assert.ok(!tail.includes('jane'), tail.slice(0, 60))
  // A shorter record is whole, and its first line stays.
  const short = phoneTeamRun(atReferee([check(A, 1, { tail: 'first line\nsecond line' }), review(A, 'approve')]))!.checks[0]!.tail
  assert.equal(short, 'first line\nsecond line')
})

test('a Run the Lead started is another door’s, not the desk’s', () => {
  const lead = phoneTeamRun({ ...atReferee([], A, [], { startedBy: null }), lead: true })!
  assert.equal(lead.startedBy, 'other')
  assert.equal(phoneTeamRun(atReferee([], A, [], { startedBy: null }))!.startedBy, 'desk', 'the window’s own start is still the desk’s')
})

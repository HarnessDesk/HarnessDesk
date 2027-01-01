import assert from 'node:assert/strict'
import test from 'node:test'

import type { EvidenceRecord, FlowExecution, FlowRoundState, PhoneRunNeed } from '@harnessdesk/protocol'
import { WAITING_FINDINGS } from '@harnessdesk/protocol'
import { encodeComparisonMerge } from '@harnessdesk/client/views'

import { assistantResult } from '../src/assistant-device.js'
import { browserDeskResult } from '../src/browser-desk.js'
import { browserTeamRun } from '../src/browser-device.js'
import { parseFlowPolicy } from '../src/flow-policy.js'
import { phoneTeamRun, phoneTeamRunLight, withoutRunAgain, type PhoneRunFacts } from '../src/phone-team-run.js'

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
const confirmedMerge = (already = false) => ({
  ...card(4, 'referee', 'done', 'merged'),
  handoff: encodeComparisonMerge({ version: 1, run: 'flow-run-1', card: 1, revision: A, commit: A, branch: 'main', at: 1, ...(already ? { already: true } : {}) }),
})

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
  assert.deepEqual(phoneTeamRunLight(run), { id: 'flow-run-1', state: 'ready', needs: 1, fromPhone: true, path: run.path })
})

test('each single-seat step carries its own card title and the readable conversation for that round', () => {
  const facts = atReferee([])
  const seats = new Map([
    ['first', { ...SEATS['seat-writer']!, session: 'agent:first' }],
    ['second', { ...SEATS['seat-writer']!, session: 'agent:second' }],
  ])
  const run = phoneTeamRun({
    ...facts,
    execution: execution([
      round(1, 'writer', 'closed', ['first']), round(2, 'writer', 'closed', ['second']),
      round(3, 'writer', 'running', ['first', 'second']), round(4, 'referee', 'running'),
    ]),
    cards: [
      { ...card(1, 'writer', 'done', 'committed'), title: 'Write the reconnect card' },
      { ...card(2, 'writer', 'done', 'committed'), title: 'Repair the reconnect card' },
      card(3, 'writer', 'claimed'), card(4, 'referee', 'open'),
    ],
    seat: id => seats.get(id) ?? null,
  })!
  assert.deepEqual(run.steps.map(step => [step.title, step.session]), [
    ['Write the reconnect card', 'agent:first'], ['Repair the reconnect card', 'agent:second'],
    ['writer card', undefined], ['referee card', undefined],
  ])
  // A browser that may read this desk's conversations is told which one a step is, as the phone is. One that agreed to
  // the list of work only is not, and neither is an assistant.
  const read = ['read'] as const
  const browser = browserDeskResult('workspace/team/run/read', run, read) as { steps: readonly { readonly n: number; readonly session?: string }[] }
  assert.deepEqual(browser.steps.map(step => [step.n, step.session]), [[1, 'agent:first'], [2, 'agent:second'], [3, undefined], [4, undefined]])
  // Cut row by row: one that cannot be read takes no other row's conversation, and a session of another kind is none.
  const odd = browserDeskResult('workspace/team/run/read', { ...run, steps: [null, { n: 'one', session: 'agent:lost' }, { ...run.steps[1], session: 7 }, run.steps[0]] }, read) as typeof browser
  assert.deepEqual(odd.steps.map(step => [step.n, step.session]), [[2, undefined], [1, 'agent:first']])
  for (const told of [browserTeamRun(run), assistantResult('workspace/team/run/read', run, read)]) assert.ok(!JSON.stringify(told).includes('agent:first'))
})

test('the round a Run is in is counted as the window counts it', () => {
  const budget = (rounds: number) => ({ findings: { budget: { rounds, withoutProgress: 2 }, closedRounds: [], idleRounds: 0 } }) as unknown as Partial<FlowExecution>
  const twice = [round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', 'closed', ['seat-reviewer']), round(4, 'writer', 'running', ['seat-writer'])]
  const at = (rounds: FlowRoundState[], over: Partial<FlowExecution>, source?: string) => phoneTeamRun({ ...atReferee([]), execution: execution(rounds, over, source) })!.round
  // A write, its check and its review are one round of the ten steps; the person's step after them opens none and takes one.
  assert.deepEqual(at(twice, budget(10)), { now: 2, of: 3 })
  assert.deepEqual(at(atReferee([]).execution.rounds as FlowRoundState[], budget(10)), { now: 1, of: 3 })
  // A Flow that never goes back is counted in its own steps.
  const straight = SOURCE.replace(/.*fix-again.*\n/, '')
  assert.deepEqual(at(twice.slice(0, 3), budget(7), straight), { now: 3, of: 7 })
  // With no limit on the record there is nothing to count towards, and before the first step nothing to count.
  assert.equal(at(twice, {}), undefined)
  assert.equal(at([], budget(10)), undefined)
  const run = phoneTeamRun({ ...atReferee([]), execution: execution(twice, budget(10)) })!
  assert.deepEqual((browserDeskResult('workspace/team/run/read', run, ['read']) as Record<string, unknown>)['round'], { now: 2, of: 3 })
  assert.equal('round' in (browserDeskResult('workspace/team/run/read', { ...run, round: { now: 'two', of: 3 } }, ['read']) as object), false)
})

test('an unavailable seat keeps the masked card title without a chat address', () => {
  const facts = atReferee([])
  const run = phoneTeamRun({
    ...facts,
    cards: facts.cards.map(card => card.id === 1 ? { ...card, title: 'Review /home/jane/notes.txt with dev@example.com\nExtra instructions' } : card),
  })!
  assert.equal(run.steps[0]!.title, 'Review … with …')
  assert.equal(run.steps[0]!.agent?.name, 'Agent A')
  assert.equal(Object.hasOwn(run.steps[0]!, 'session'), false)
})

test('the phone describes a Flow’s real ending before and after its last step opens', () => {
  const source = SOURCE.replaceAll('referee', 'land').replace('outcomes: [merged, dropped], review: true', 'outcomes: [accepted, dropped]')
    .replace('land: [merged, dropped]', 'land: [accepted, dropped]').replace('Merge the reviewed change', 'Accept the checked plan')
  const facts = atReferee([])
  const before = phoneTeamRun({ ...facts, execution: execution(facts.execution.rounds.slice(0, 3), {}, source) })!
  assert.equal(before.plan!.steps.at(-1)!.name, 'Accept the checked plan')
  assert.equal(before.path!.at(-1)!.name, 'Accept the checked plan')

  const opened = phoneTeamRun({ ...facts, execution: execution([...facts.execution.rounds.slice(0, 3), round(4, 'land', 'running')], {}, source),
    cards: [...facts.cards.slice(0, 3), { ...card(4, 'land', 'open'), title: 'Accept the plan with its revised checks' }] })!
  assert.equal(opened.path!.at(-1)!.name, 'Accept the plan with its revised checks')
  assert.equal(opened.steps.at(-1)!.title, 'Accept the plan with its revised checks')
  assert.equal(opened.needs[0]!.title, 'Accept the plan with its revised checks')
})

test('a phone is told what of the Run is already on the branch its open step would merge into', () => {
  const facts = atReferee([check(A, 0), review(A, 'approve')])
  const landed = { branch: 'main', at: B, since: 'c'.repeat(40) }
  assert.deepEqual(phoneTeamRun({ ...facts, landed })!.needs,
    [{ kind: 'desk', title: 'referee card', detail: 'This Team’s revision bbbbbbb is already on main. This step is decided at the computer.' }])
  assert.equal(phoneTeamRun({ ...facts, landed: null })!.needs[0]!.detail, 'This step is decided at the computer.')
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
  // What the check printed stays on the desk: the reading says that it failed, and with which command.
  const printed = phoneTeamRun({ ...atReferee([check(A, 1, { tail: 'fail in /home/jane/acme-app/src/a.ts\n1 failed' })]) })!
  assert.deepEqual(Object.keys(printed.checks[0]!).sort(), ['at', 'command', 'commit', 'exit', 'name', 'outcome', 'state'])
  assert.ok(!JSON.stringify(printed).includes('jane') && !JSON.stringify(printed).includes('1 failed'))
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
  assert.equal(run.state, 'needs-you')
  assert.equal(phoneTeamRunLight(run).state, 'needs-you')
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
  assert.deepEqual(phoneTeamRunLight(waiting), { id: 'flow-run-1', state: 'needs-you', needs: 2, fromPhone: true, path: waiting.path })

  const working = phoneTeamRun({ execution: execution([round(1, 'writer', 'running', ['seat-writer'])]), cards: [card(1, 'writer', 'claimed')], records: [],
    subject: { commit: null, branch: null, candidates: 1 }, seat: id => SEATS[id] ?? null, asks: [] })!
  assert.deepEqual([working.state, working.landing, working.checks[0]!.state, working.needs.length], ['running', 'not-ready', 'not-run', 0])

  const stopped = phoneTeamRun({ ...atReferee([check(A, 1)]), execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed')],
    { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped from Jane’s phone' }) })!
  assert.deepEqual([stopped.state, stopped.reason, stopped.stoppedBy, stopped.stoppedByName], ['stopped', 'Stopped from Jane’s phone', 'person', undefined])
  // Somebody else's stop is not said as the person's, and a Run nobody stopped says nothing of it (#2902).
  const by = (end: NonNullable<FlowExecution['end']>) => {
    const run = phoneTeamRun({ ...atReferee([check(A, 1)]), execution: execution([round(1, 'writer', 'closed', ['seat-writer'])], { state: 'stopped', end, reason: 'Not needed now' }) })!
    return [run.stoppedBy, run.stoppedByName]
  }
  assert.deepEqual(by({ kind: 'stopped', by: 'person', via: { via: 'mcp', client: 'Example assistant@2.1.0' } }), ['assistant', 'Example assistant'])
  assert.deepEqual(by({ kind: 'stopped', by: 'person', via: { via: 'lead' } }), ['lead', undefined])
  assert.deepEqual(by({ kind: 'stopped', by: 'desk' }), ['desk', undefined])
  assert.ok(!('stoppedBy' in working))

  const facts = atReferee([check(A, 0), review(A, 'approve')])
  const landed = phoneTeamRun({ ...facts, execution: execution(facts.execution.rounds.map(one => ({ ...one, state: 'closed' as const })), { state: 'settled', end: { kind: 'complete' } }),
    cards: [...facts.cards.slice(0, 3), confirmedMerge()] })!
  assert.deepEqual([landed.state, landed.landing, landed.needs.length, landed.landedInPlace, landed.steps.at(-1)!.outcome], ['done', 'landed', 0, undefined, 'merged'])
  // Approved on the branch the Team worked on: it is where it belongs, and nobody merged anything.
  const approved = phoneTeamRun({ ...facts, execution: execution(facts.execution.rounds.map(one => ({ ...one, state: 'closed' as const })), { state: 'settled', end: { kind: 'complete' } }),
    cards: [...facts.cards.slice(0, 3), confirmedMerge(true)] })!
  assert.deepEqual([approved.state, approved.landing, approved.landedInPlace, approved.steps.at(-1)!.outcome], ['done', 'landed', true, 'approved'])
  const recorded = phoneTeamRun({ ...facts, execution: execution(facts.execution.rounds.map(one => ({ ...one, state: 'closed' as const })), { state: 'settled', end: { kind: 'complete' } }),
    cards: [...facts.cards.slice(0, 3), card(4, 'referee', 'done', 'merged')] })!
  assert.deepEqual([recorded.state, recorded.landing, recorded.steps.at(-1)!.outcome], ['done', 'not-ready', 'approved'])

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
  // The same Run with an approval does read as approved: the rule is about the word, not the Flow. A Run that ran out
  // of rounds is still not ready; the one the Flow took on to its person is.
  assert.deepEqual([ended('approve').reviews[0]!.approves, ended('approve').landing], [true, 'not-ready'])
  const handed = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]), execution: execution([...atReferee([]).execution.rounds], {}, guarded) })!
  assert.deepEqual([handed.reviews[0]!.approves, handed.landing], [true, 'waiting-for-you'])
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
  assert.deepEqual(repair.steps.at(-1), { n: 4, at: 0, role: 'writer', title: 'writer card', kind: 'agent', state: 'stopped', agent: { name: 'Agent A', model: 'Model One' } })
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
  // Stopped with every card answered, checks passed and the approval of this commit recorded: the three facts hold,
  // and the Run still says stopped. The Flow had not handed the change to its person, and never ended by itself.
  const whole = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]), execution: execution(closed, stopped),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve')] })!
  assert.deepEqual([whole.landing, whole.state], ['not-ready', 'stopped'])
  assert.deepEqual(whole.checks.map(one => one.state), ['passed'])
  assert.deepEqual(whole.reviews.map(one => [one.approves, one.stale]), [[true, false]])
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
  // Stopped there, with every round closed as the engine leaves it: a stopped Run waits for nobody, and says stopped.
  // The same three facts are still said, and no earlier step reads as stopped.
  const stopped = phoneTeamRun(facts(execution(rounds([secondReview, { ...round(7, 'referee', 'closed'), cards: [12] }]), { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped at the desk' }),
    [...before, ...approved, card(12, 'referee', 'open')]))!
  assert.deepEqual([stopped.landing, stopped.state], ['not-ready', 'stopped'])
  assert.deepEqual(stopped.reviews.map(one => [one.approves, one.stale]), [[true, false], [true, false], [true, false]])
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
  assert.deepEqual(dropped.steps.at(-1), { n: 4, at: 3, role: 'referee', title: 'referee card', kind: 'person', state: 'done', outcome: 'dropped' })
  assert.deepEqual(phoneTeamRunLight(dropped).state, 'done')
  // The green evidence is still shown as what it is; it no longer says the change waits for a merge.
  assert.deepEqual([dropped.checks[0]!.state, dropped.reviews[0]!.approves], ['passed', true])
  // Merged stays landed, and an open person step still waits.
  const merged = phoneTeamRun({ ...facts, execution: execution(closed, { state: 'settled', end: { kind: 'complete' } }),
    cards: [...facts.cards.slice(0, 3), confirmedMerge()] })!
  assert.deepEqual([merged.landing, merged.state], ['landed', 'done'])
  assert.deepEqual([phoneTeamRun(facts)!.landing, phoneTeamRun(facts)!.state], ['waiting-for-you', 'ready'])
})

test('nothing a check printed is in what a phone reads of a Run, in the page or in its light form', () => {
  // A word only the check's output holds, in a Run nobody previewed for a phone: one started at the desk.
  const MARKER = 'marker-only-the-check-printed'
  const printed = ['< Set-Cookie: sid="abc123def"; Path=/', 'password="first line', `${MARKER}" and more`, `1 test failed: ${MARKER}`].join('\n')
  for (const records of [[check(A, 1, { tail: printed }), review(A, 'approve')], [check(A, 0, { tail: printed }), review(A, 'approve')], [check('b'.repeat(40), 0, { tail: printed })]]) {
    const run = phoneTeamRun(atReferee(records, A, [], { startedBy: null }))!
    assert.equal(run.startedBy, 'desk')
    assert.ok(!JSON.stringify(run).includes(MARKER) && !JSON.stringify(run).includes('abc123def'), JSON.stringify(run.checks))
    assert.ok(!JSON.stringify(phoneTeamRunLight(run)).includes(MARKER))
    assert.ok(!('tail' in run.checks[0]!))
    // The command is the Flow file's own text, and is still there.
    assert.equal(run.checks[0]!.command, 'pnpm test')
  }
})

test('a Run the Lead started is another door’s, not the desk’s', () => {
  const lead = phoneTeamRun({ ...atReferee([], A, [], { startedBy: null }), lead: true })!
  assert.equal(lead.startedBy, 'other')
  assert.equal(phoneTeamRun(atReferee([], A, [], { startedBy: null }))!.startedBy, 'desk', 'the window’s own start is still the desk’s')
})

// ------------------------------------------------------------------ ready only once the Flow has nothing more of its own to do

const flowOf = (roles: string[], rules: string[], complete = 'complete: { referee: [merged, dropped] }'): string => [
  'version: 2', 'name: A Flow', 'inputs:', '  work: { label: Task }', 'roles:',
  '  writer: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }',
  '  verify: { kind: check, run: "pnpm test", exits: { "0": pass }, otherwise: fail, timeout: 900 }',
  ...roles, ...(complete ? [complete] : []), 'seed: { role: writer, title: "{{work}}" }', 'rules:',
  '  - { id: to-verify, on: writer, when: { every: [committed] }, then: { role: verify, title: Check the change } }',
  ...rules, 'messaging: board-only', 'wait: 240', '',
].join('\n')
const READER = (id: string): string => `  ${id}: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [writer] }`
const REFEREE = '  referee: { kind: person, outcomes: [merged, dropped], review: true }'
/** Writer, check, a first reader, a second reader, and then the person. */
const TWO_READERS = flowOf([READER('first'), READER('second'), REFEREE], [
  '  - { id: to-first, on: verify, when: { every: [pass] }, then: { role: first, title: Read it once } }',
  '  - { id: to-second, on: first, when: { every: [approve] }, then: { role: second, title: Read it again } }',
  '  - { id: to-person, on: second, when: { every: [approve] }, then: { role: referee, title: Merge the change } }',
])
/** One reader on the usual road; a second one only when the first asks for changes. */
const BRANCH_READER = flowOf([READER('reviewer'), READER('second-opinion'), REFEREE], [
  '  - { id: to-review, on: verify, when: { every: [pass] }, then: { role: reviewer, title: Review the change } }',
  '  - { id: to-person, on: reviewer, when: { every: [approve] }, then: { role: referee, title: Merge the change } }',
  '  - { id: ask-again, on: reviewer, when: { any: [request-changes] }, then: { role: second-opinion, title: Read it too } }',
  '  - { id: agreed, on: second-opinion, when: { every: [approve] }, then: { role: referee, title: Merge the change } }',
])
/** The same branch, in a Flow that ends with its reader and has no step for a person. */
const BRANCH_NO_PERSON = flowOf([READER('reviewer'), READER('second-opinion')], [
  '  - { id: to-review, on: verify, when: { every: [pass] }, then: { role: reviewer, title: Review the change } }',
  '  - { id: ask-again, on: reviewer, when: { any: [request-changes] }, then: { role: second-opinion, title: Read it too } }',
], '')

/** Written, checked, and read by the role in round 3, which approved; `more` is what came after. */
const afterFirstRead = (source: string, reader: string, over: Partial<FlowExecution> = {}, more: { rounds?: FlowRoundState[]; cards?: PhoneRunFacts['cards'][number][]; records?: EvidenceRecord[] } = {}): PhoneRunFacts => ({
  ...atReferee([check(A, 0), review(A, 'approve', 'seat-first'), ...(more.records ?? [])]),
  execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, reader, 'closed', ['seat-first']), ...(more.rounds ?? [])], over, source),
  cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, reader, 'done', 'approve'), ...(more.cards ?? [])],
})
const STOPPED = { state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'Stopped from Jane’s phone' } as const
const STALLED = { state: 'stalled', end: { kind: 'stalled' }, reason: 'A seat could not be opened.' } as const
const OUT = { state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 3 }, reason: 'The run used its 3 rounds.' } as const

test('a Run is not ready while a reader the Flow sends the change to next has not read it', () => {
  // The first reader approved. The Flow's next step is the second reader, whose round has not opened.
  for (const [what, over] of [['stopped there', STOPPED], ['stalled there', STALLED], ['out of rounds there', OUT], ['still running, between the two rounds', {}]] as const) {
    const run = phoneTeamRun(afterFirstRead(TWO_READERS, 'first', over))!
    assert.equal(run.landing, 'not-ready', what)
    assert.notEqual(run.state, 'ready', what)
    assert.deepEqual(run.checks.map(one => one.state), ['passed'], `${what}: the facts themselves are as they were`)
    assert.deepEqual(run.reviews.map(one => [one.role, one.approves, one.stale]), [['first', true, false]], what)
  }
  // The second reader's round opened and it has not answered: not ready, as before.
  const asked = phoneTeamRun(afterFirstRead(TWO_READERS, 'first', {}, { rounds: [round(4, 'second', 'running', ['seat-second'])], cards: [card(4, 'second', 'claimed')] }))!
  assert.equal(asked.landing, 'not-ready')
  // Both have read this commit and the Flow has reached its person: ready.
  const both = phoneTeamRun(afterFirstRead(TWO_READERS, 'first', {}, {
    rounds: [round(4, 'second', 'closed', ['seat-second']), round(5, 'referee', 'running')], cards: [card(4, 'second', 'done', 'approve'), card(5, 'referee', 'open')],
    records: [review(A, 'approve', 'seat-second', { card: { board: GOAL, id: 4 }, round: 4 })],
  }))!
  assert.deepEqual([both.landing, both.state], ['waiting-for-you', 'ready'])
})

test('a Run stopped where its Flow may still call for a repair is not ready, and one the Flow took to its person is', () => {
  // The reader approved; with findings still open the Flow sends the change back, and otherwise on to the person.
  const source = SOURCE.replace("  - { id: to-person,", "  - { id: repair, on: reviewer, when: { every: [approve], findings: open }, then: { role: writer, title: Close the findings } }\n  - { id: to-person,")
  assert.equal(parseFlowPolicy(source).document?.format, 'agents', JSON.stringify(parseFlowPolicy(source).problems))
  for (const [what, over] of [['stopped', STOPPED], ['stalled', STALLED], ['out of rounds', OUT]] as const) {
    assert.equal(phoneTeamRun(afterFirstRead(source, 'reviewer', over))!.landing, 'not-ready', what)
  }
  // The Flow decided: it opened the person's step, so no repair was called for.
  const decided = phoneTeamRun(afterFirstRead(source, 'reviewer', {}, { rounds: [round(4, 'referee', 'running')], cards: [card(4, 'referee', 'open')] }))!
  assert.deepEqual([decided.landing, decided.state], ['waiting-for-you', 'ready'])
})

test('a Run that was stopped or stalled is never ready, whatever its checks and reviews say', () => {
  // The Flow of the first tests: after the reader's approval the one step left is the person's, and it never opened.
  for (const [what, over, state] of [['stopped by the person', STOPPED, 'stopped'], ['out of rounds', OUT, 'done'], ['stalled', STALLED, 'needs-you']] as const) {
    const run = phoneTeamRun(afterFirstRead(SOURCE, 'reviewer', over))!
    assert.deepEqual([run.landing, run.state], ['not-ready', state], what)
    assert.deepEqual(run.checks.map(one => one.state), ['passed'], `${what}: the facts are still said as they are`)
  }
  // A stall is said, for the person to look at.
  assert.ok(phoneTeamRun(afterFirstRead(SOURCE, 'reviewer', STALLED))!.needs.some(need => need.kind === 'desk' && /stalled/.test(need.title)))
  // Still running between two rounds, the engine has not said what comes next: not ready until it opens the person's step.
  assert.equal(phoneTeamRun(afterFirstRead(SOURCE, 'reviewer'))!.landing, 'not-ready')
})

test('a reader the Flow has on only one branch does not keep the other branch from ever reading ready', () => {
  // The usual road: the reviewer approves and the Flow goes to its person. The second opinion is never asked.
  const atPerson = phoneTeamRun(afterFirstRead(BRANCH_READER, 'reviewer', {}, { rounds: [round(4, 'referee', 'running')], cards: [card(4, 'referee', 'open')] }))!
  assert.deepEqual([atPerson.landing, atPerson.state], ['waiting-for-you', 'ready'])
  // Stopped before that step opened, it is a stopped Run.
  assert.equal(phoneTeamRun(afterFirstRead(BRANCH_READER, 'reviewer', STOPPED))!.landing, 'not-ready')
  // A Flow with no step for a person ends with its reader's approval, and reads ready then.
  const ended = phoneTeamRun(afterFirstRead(BRANCH_NO_PERSON, 'reviewer', { state: 'settled', end: { kind: 'unrouted', card: 3, outcome: 'approve' } }))!
  assert.equal(ended.landing, 'waiting-for-you')
  // On the other branch the second opinion is what the Flow calls for next, and it is waited for.
  const changes: PhoneRunFacts = { ...afterFirstRead(BRANCH_READER, 'reviewer', STOPPED), cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'request-changes')] }
  assert.equal(phoneTeamRun({ ...changes, records: [check(A, 0), review(A, 'request-changes', 'seat-first')] })!.landing, 'not-ready')
})

// ------------------------------------------------------------------ ready, cell by cell

type LastKind = 'agent' | 'check' | 'person' | 'host'
type Cards = 'none' | 'open' | 'abandoned' | 'answered'
type Next = 'nothing' | 'person' | 'agent'
const WORD: Record<LastKind, string> = { agent: 'approve', check: 'pass', person: 'go', host: 'succeeded' }
const LAST: Record<LastKind, string> = {
  agent: '  last: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [] }',
  check: '  last: { kind: check, run: "pnpm lint", exits: { "0": pass }, otherwise: fail, timeout: 900 }',
  person: '  last: { kind: person, outcomes: [go, merged] }',
  host: '  last: { kind: job, job: { plugin: release, kind: upload, input: {} } }',
}
const AFTER: Record<Exclude<Next, 'nothing'>, string> = {
  person: '  after: { kind: person, outcomes: [merged, dropped] }',
  agent: '  after: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }',
}
/** Writer, check, an approving reader, then the step under test and what the Flow's rules may open after it. */
const tableFlow = (last: LastKind, next: Next): string => flowOf(
  [READER('first'), LAST[last], ...(next === 'nothing' ? [] : [AFTER[next]])],
  ['  - { id: to-first, on: verify, when: { every: [pass] }, then: { role: first, title: Read it } }',
    '  - { id: to-last, on: first, when: { every: [approve] }, then: { role: last, title: The last step } }',
    ...(next === 'nothing' ? [] : [`  - { id: to-after, on: last, when: { every: [${WORD[last]}] }, then: { role: after, title: What follows } }`])], '')
const STATES = { running: {}, settled: { state: 'settled', end: { kind: 'complete' } }, stopped: STOPPED, stalled: STALLED } as const

const cell = (state: keyof typeof STATES, last: LastKind, cards: Cards, next: Next): PhoneRunFacts => {
  const source = tableFlow(last, next)
  assert.equal(parseFlowPolicy(source).document?.format, 'agents', `${last}/${next}: ${JSON.stringify(parseFlowPolicy(source).problems)}`)
  const fourth = cards === 'none' ? [] : [cards === 'answered' ? card(4, 'last', 'done', WORD[last]) : { ...card(4, 'last', 'open'), state: cards } as PhoneRunFacts['cards'][number]]
  // As the engine leaves it: a round is closed once its cards were answered, and every round is closed when a Run ends.
  const open = state === 'running' && cards !== 'answered'
  return afterFirstRead(source, 'first', STATES[state], {
    rounds: [{ ...round(4, 'last', open ? 'running' : 'closed'), cards: cards === 'none' ? [] : [4] }], cards: fourth,
    // A check that was answered has its result, on this commit; one that was not has none.
    records: last === 'check' && cards === 'answered' ? [check(A, 0, { name: 'last', run: 'pnpm lint' }, { card: { board: GOAL, id: 4 }, round: 4 })] : [],
  })
}

/**
 * R: the phone says the change waits for its person. A dash: it does not. One letter for each state, in the order
 * running, settled, stopped, stalled. The checks passed and an independent reader approved in every cell, so what
 * differs is only where the Flow stands.
 */
const READY: Record<string, string> = {
  // The last round is the person's. It waits for them while the Run is running and their card is open: not answered,
  // and not abandoned. A Run that is not running waits for nobody.
  'person/none': '----', 'person/open': 'R---', 'person/abandoned': '----',
  // They answered. Whatever the answer leads to, the change does not wait for them (a merge reads as landed, apart).
  'person/answered/nothing': '----', 'person/answered/person': '----', 'person/answered/agent': '----',
  // The last round is an agent's, a check's or a plugin's. Unanswered, it is work still owed.
  'agent/none': '----', 'agent/open': '----', 'agent/abandoned': '----',
  'check/none': '----', 'check/open': '----', 'check/abandoned': '----',
  'host/none': '----', 'host/open': '----', 'host/abandoned': '----',
  // Answered: ready once the engine settled the Run there, and only then. It read every rule and fired none, whatever
  // a rule looks like from outside. Running, it has not said; stopped or stalled, the Run did not end by itself.
  'agent/answered/nothing': '-R--', 'agent/answered/person': '-R--', 'agent/answered/agent': '-R--',
  'check/answered/nothing': '-R--', 'check/answered/person': '-R--', 'check/answered/agent': '-R--',
  'host/answered/nothing': '-R--', 'host/answered/person': '-R--', 'host/answered/agent': '-R--',
}

test('ready is said in two cases and no other: every state, kind of last round, card and next step', () => {
  const states = Object.keys(STATES) as (keyof typeof STATES)[]
  let cells = 0
  const wrong: string[] = []
  for (const last of ['person', 'agent', 'check', 'host'] as const) {
    for (const cards of ['none', 'open', 'abandoned', 'answered'] as const) {
      for (const next of cards === 'answered' ? ['nothing', 'person', 'agent'] as const : ['nothing'] as const) {
        const key = cards === 'answered' ? `${last}/${cards}/${next}` : `${last}/${cards}`
        const expected = READY[key]
        assert.equal(expected?.length, 4, `the table has a row for ${key}`)
        states.forEach((state, at) => {
          const run = phoneTeamRun(cell(state, last, cards, next))!
          const said = run.landing === 'waiting-for-you' ? 'R' : '-'
          cells += 1
          if (said !== expected![at]) wrong.push(`${key} while ${state}: said ${run.landing} (${run.state}), expected ${expected![at] === 'R' ? 'waiting-for-you' : 'not-ready'}`)
          if ((run.state === 'ready') !== (run.landing === 'waiting-for-you')) wrong.push(`${key} while ${state}: state ${run.state} with landing ${run.landing}`)
        })
      }
    }
  }
  assert.equal(cells, 96)
  assert.deepEqual(wrong, [])
})

test('an assistant is told each of those Runs in the state the phone reads, on the Run and on the list', () => {
  const seen = new Map<string, number>()
  for (const state of Object.keys(STATES) as (keyof typeof STATES)[]) for (const last of ['person', 'agent', 'check', 'host'] as const) {
    for (const [cards, next] of [['none', 'nothing'], ['open', 'nothing'], ['abandoned', 'nothing'], ['answered', 'nothing'], ['answered', 'person'], ['answered', 'agent']] as const) {
      const run = phoneTeamRun(cell(state, last, cards, next))!, light = phoneTeamRunLight(run), at = `${last}/${cards}/${next} while ${state}`
      const told = assistantResult('workspace/team/run/read', run, ['read']) as { readonly state: string }
      const listed = assistantResult('workspace/read', { items: [{ id: GOAL, kind: 'team', title: 'Fix it', phase: 'running', updatedAt: 1, team: { run: light } }] }, ['read']) as { readonly items: readonly { readonly team?: { readonly run: { readonly state: string } } }[] }
      assert.equal(told.state, run.state, at)
      assert.equal(listed.items[0]!.team!.run.state, run.state, at)
      seen.set(run.state, (seen.get(run.state) ?? 0) + 1)
    }
  }
  assert.ok(seen.has('ready') && seen.size > 3, JSON.stringify([...seen]))
})

test('the rows a table of kinds cannot name: how a plugin’s step ended, a person’s card left behind, and how the engine settled', () => {
  const lastIs = (last: LastKind, next: Next, over: Partial<FlowExecution>, fourth: PhoneRunFacts['cards'][number], unconditional = false): PhoneRunFacts => {
    const source = unconditional ? tableFlow(last, next).replace(`when: { every: [${WORD[last]}] }, then: { role: after`, 'then: { role: after') : tableFlow(last, next)
    assert.equal(parseFlowPolicy(source).document?.format, 'agents', JSON.stringify(parseFlowPolicy(source).problems))
    return afterFirstRead(source, 'first', over, { rounds: [round(4, 'last', 'closed')], cards: [fourth] })
  }
  /** The Flow lists these words as endings of its last step, an agent's, and the Run settled complete on `word`. */
  const listing = (words: readonly string[], word: string): PhoneRunFacts => {
    const source = tableFlow('agent', 'nothing').replace('seed:', `complete: { last: [${words.join(', ')}] }\nseed:`)
    assert.equal(parseFlowPolicy(source).document?.format, 'agents', JSON.stringify(parseFlowPolicy(source).problems))
    return afterFirstRead(source, 'first', { state: 'settled', end: { kind: 'complete' } }, { rounds: [round(4, 'last', 'closed')], cards: [card(4, 'last', 'done', word)] })
  }
  const left = (state: 'open' | 'abandoned') => ({ ...card(4, 'last', 'open'), state }) as PhoneRunFacts['cards'][number]
  const rows: readonly (readonly [string, PhoneRunFacts, 'waiting-for-you' | 'not-ready'])[] = [
    // The person abandoned their card, a rule with no `when` leads on to an agent, and the round budget ended the Run before that round opened.
    ['a person’s card abandoned, an agent owed, out of rounds', lastIs('person', 'agent', OUT, left('abandoned'), true), 'not-ready'],
    ['a person’s card abandoned, an agent owed, stalled', lastIs('person', 'agent', STALLED, left('abandoned'), true), 'not-ready'],
    // A plugin's step that did not come to its good word ends the Run itself, and its card carries the word.
    ['a consent answered no', lastIs('host', 'nothing', { state: 'stopped', end: { kind: 'consent', card: 4, outcome: 'no' }, reason: 'You said no.' }, card(4, 'last', 'done', 'no')), 'not-ready'],
    ['a job that failed', lastIs('host', 'nothing', { state: 'stopped', end: { kind: 'job', card: 4, outcome: 'failed' }, reason: 'The upload failed.' }, card(4, 'last', 'done', 'failed')), 'not-ready'],
    ['a job that expired', lastIs('host', 'nothing', { state: 'stopped', end: { kind: 'job', card: 4, outcome: 'expired' }, reason: 'The upload took too long.' }, card(4, 'last', 'done', 'expired')), 'not-ready'],
    // A stop abandons the person's open card; a stall leaves it open. Neither Run waits for an answer any more.
    ['stopped, with the person’s card abandoned', lastIs('person', 'nothing', STOPPED, left('abandoned')), 'not-ready'],
    ['stalled, with the person’s card still open', lastIs('person', 'nothing', STALLED, left('open')), 'not-ready'],
    // The engine's two ways of ending by itself after work that was answered.
    ['settled, complete', lastIs('agent', 'nothing', { state: 'settled', end: { kind: 'complete' } }, card(4, 'last', 'done', 'approve')), 'waiting-for-you'],
    ['settled, no rule left for the answer', lastIs('agent', 'agent', { state: 'settled', end: { kind: 'unrouted', card: 4, outcome: 'approve' } }, card(4, 'last', 'done', 'approve')), 'waiting-for-you'],
    // An agent whose last word no rule takes up ended the Run all the same. It waits for its person only when that
    // word says the work was finished or approved; a refusal, or a word the reading does not know, does not.
    ...(['approve', 'approved', 'agreed', 'committed', 'done', 'gathered', 'merged', 'met', 'picked', 'published'] as const).map(word =>
      [`settled on an agent’s "${word}"`, lastIs('agent', 'nothing', { state: 'settled', end: { kind: 'unrouted', card: 4, outcome: word } }, card(4, 'last', 'done', word)), 'waiting-for-you'] as const),
    ...(['refused', 'request-changes', 'disagree', 'neither', 'not-met', 'blocked', 'a-word-of-its-own'] as const).map(word =>
      [`settled on an agent’s "${word}"`, lastIs('agent', 'nothing', { state: 'settled', end: { kind: 'unrouted', card: 4, outcome: word } }, card(4, 'last', 'done', word)), 'not-ready'] as const),
    // A Flow with no rule and no list of endings for its last step is ended by the engine as complete whatever the
    // word was, and a word a person gave at the desk records no review. The word is judged all the same.
    ...(['refused', 'request-changes', 'disagree', 'a-word-of-its-own'] as const).map(word =>
      [`settled complete with no list of endings, on "${word}"`, lastIs('agent', 'nothing', { state: 'settled', end: { kind: 'complete' } }, card(4, 'last', 'done', word)), 'not-ready'] as const),
    // Where the Flow itself lists a word of its own as an ending, it is the Flow's to say.
    ['settled complete on a word of its own that the Flow lists', listing(['a-word-of-its-own'], 'a-word-of-its-own'), 'waiting-for-you'],
    // A word that refuses is never a change waiting to be merged, listed or not.
    ...(['refused', 'request-changes', 'disagree', 'neither', 'not-met'] as const).map(word => [`settled complete on "${word}", which the Flow lists`, listing([word, 'approve'], word), 'not-ready'] as const),
    ['settled complete on "approve", which the Flow lists', listing(['approve'], 'approve'), 'waiting-for-you'],
  ]
  for (const [what, facts, expected] of rows) {
    const run = phoneTeamRun(facts)!
    assert.equal(run.landing, expected, `${what}: ${run.state}`)
    assert.equal(run.state === 'ready', expected === 'waiting-for-you', what)
  }
})

test('the four Runs that read wrongly: a drop with no complete map, changes asked for, a round with no card yet, an unused repair rule', () => {
  const referee = '  referee: { kind: person, outcomes: [merged, dropped, changes], review: true }'
  const toRef = '  - { id: to-person, on: first, when: { every: [approve] }, then: { role: referee, title: Merge the change } }'
  const toFirst = '  - { id: to-first, on: verify, when: { every: [pass] }, then: { role: first, title: Read it } }'
  // The person answered `dropped`, in a Flow that lists no ending answers: the engine ends the Run on any answer of a step no rule leaves.
  const plain = flowOf([READER('first'), referee], [toFirst, toRef], '')
  const dropped = phoneTeamRun(afterFirstRead(plain, 'first', { state: 'settled', end: { kind: 'complete' } }, { rounds: [round(4, 'referee', 'closed')], cards: [card(4, 'referee', 'done', 'dropped')] }))!
  assert.deepEqual([dropped.landing, dropped.state], ['not-ready', 'done'])
  // The same Flow, and the person merged: landed, as before.
  const merged = phoneTeamRun(afterFirstRead(plain, 'first', { state: 'settled', end: { kind: 'complete' } }, { rounds: [round(4, 'referee', 'closed')], cards: [confirmedMerge()] }))!
  assert.deepEqual([merged.landing, merged.state], ['landed', 'done'])
  // The person sent it back to the writer, and the Run stopped before that round opened.
  const back = flowOf([READER('first'), referee], [toFirst, toRef, '  - { id: again, on: referee, when: { any: [changes] }, then: { role: writer, title: Answer the person } }'], '')
  for (const [what, over] of [['stopped', STOPPED], ['stalled', STALLED], ['out of rounds', OUT]] as const) {
    const run = phoneTeamRun(afterFirstRead(back, 'first', over, { rounds: [round(4, 'referee', 'closed')], cards: [card(4, 'referee', 'done', 'changes')] }))!
    assert.equal(run.landing, 'not-ready', what)
    assert.notEqual(run.state, 'ready', what)
  }
  // A second reader's round was journaled and the Run stopped before its first card was added.
  const empty = phoneTeamRun(afterFirstRead(TWO_READERS, 'first', STOPPED, { rounds: [{ ...round(4, 'second', 'closed'), cards: [] }] }))!
  assert.deepEqual([empty.landing, empty.state], ['not-ready', 'stopped'])
  // The reader approved with nothing open, and the engine settled the Run: the repair rule it did not use owes nothing.
  const repair = flowOf([READER('first')], [toFirst, '  - { id: repair, on: first, when: { every: [approve], findings: open }, then: { role: writer, title: Close the findings } }'], '')
  const settled = phoneTeamRun(afterFirstRead(repair, 'first', { state: 'settled', end: { kind: 'unrouted', card: 3, outcome: 'approve' } }))!
  assert.deepEqual([settled.landing, settled.state], ['waiting-for-you', 'ready'])
  // The same Run stopped there, before the engine had said so: it may still owe the repair.
  assert.equal(phoneTeamRun(afterFirstRead(repair, 'first', STOPPED))!.landing, 'not-ready')
})

test('an open step of the person’s reads ready only when one of its answers lands the change', () => {
  const READ = ['  - { id: to-first, on: verify, when: { every: [pass] }, then: { role: first, title: Read it } }', '  - { id: to-gate, on: first, when: { every: [approve] }, then: { role: gate, title: Decide } }']
  const NEXT = '  next: { kind: agent, uses: [implementer], isolate: true, grant: edit, independentOf: [] }'
  const atGate = (gate: string, rules: string[] = [], complete = '', roles: string[] = []): { landing: string; state: string; needs: number } => {
    const source = flowOf([READER('first'), gate, ...roles], [...READ, ...rules], complete)
    assert.equal(parseFlowPolicy(source).document?.format, 'agents', JSON.stringify(parseFlowPolicy(source).problems))
    const run = phoneTeamRun(afterFirstRead(source, 'first', {}, { rounds: [round(4, 'gate', 'running')], cards: [card(4, 'gate', 'open')] }))!
    return { landing: run.landing, state: run.state, needs: run.needs.filter(need => need.kind === 'desk').length }
  }
  // Its only answer sends the work on to another agent: answering it is not merging, and the step is listed as what the Run needs.
  const on = atGate('  gate: { kind: person, outcomes: [go] }', ['  - { id: on, on: gate, then: { role: next, title: Go on } }'], '', [NEXT])
  assert.deepEqual(on, { landing: 'not-ready', state: 'needs-you', needs: 1 })
  assert.equal(atGate('  gate: { kind: person, outcomes: [go] }', ['  - { id: on, on: gate, when: { every: [go] }, then: { role: next, title: Go on } }'], '', [NEXT]).landing, 'not-ready')
  // A merge is an answer that lands the change.
  assert.deepEqual(atGate('  gate: { kind: person, outcomes: [merged, dropped] }'), { landing: 'waiting-for-you', state: 'ready', needs: 1 })
  // So is a word the Flow lists as an ending for that step, with nothing routed on from it.
  assert.equal(atGate('  gate: { kind: person, outcomes: [shipped] }', [], 'complete: { gate: [shipped] }').landing, 'waiting-for-you')
  // Listed as an ending and routed on all the same: the rule wins in the engine, so it is not an ending here either.
  assert.equal(atGate('  gate: { kind: person, outcomes: [shipped] }', ['  - { id: on, on: gate, when: { any: [shipped] }, then: { role: next, title: Go on } }'], 'complete: { gate: [shipped] }', [NEXT]).landing, 'not-ready')
  // A word nothing lists as an ending: not ready, and still what the Run needs.
  assert.deepEqual(atGate('  gate: { kind: person, outcomes: [shipped] }'), { landing: 'not-ready', state: 'needs-you', needs: 1 })
})

test('an earlier answer of the person’s that the Flow went on from does not decline the change', () => {
  // The Flow lists `go` as an ending of its gate and also routes it on. The rule wins: the work went on to a second
  // reader and reached the person's merge step.
  const source = flowOf([READER('first'), '  gate: { kind: person, outcomes: [go] }', READER('second'), '  referee: { kind: person, outcomes: [merged, dropped], review: true }'], [
    '  - { id: to-first, on: verify, when: { every: [pass] }, then: { role: first, title: Read it } }',
    '  - { id: to-gate, on: first, when: { every: [approve] }, then: { role: gate, title: Decide } }',
    '  - { id: to-second, on: gate, when: { every: [go] }, then: { role: second, title: Read it again } }',
    '  - { id: to-person, on: second, when: { every: [approve] }, then: { role: referee, title: Merge the change } }',
  ], 'complete: { gate: [go], referee: [merged, dropped] }')
  assert.equal(parseFlowPolicy(source).document?.format, 'agents', JSON.stringify(parseFlowPolicy(source).problems))
  const later = {
    rounds: [round(4, 'gate', 'closed'), round(5, 'second', 'closed', ['seat-second']), round(6, 'referee', 'running')],
    cards: [card(4, 'gate', 'done', 'go'), card(5, 'second', 'done', 'approve'), card(6, 'referee', 'open')],
    records: [review(A, 'approve', 'seat-second', { card: { board: GOAL, id: 5 }, round: 5 })],
  }
  const run = phoneTeamRun(afterFirstRead(source, 'first', {}, later))!
  assert.deepEqual([run.landing, run.state], ['waiting-for-you', 'ready'])
  // The step that ended the Run is the one that can decline it: the referee drops the change.
  const dropped = phoneTeamRun(afterFirstRead(source, 'first', { state: 'settled', end: { kind: 'complete' } },
    { ...later, rounds: [later.rounds[0]!, later.rounds[1]!, round(6, 'referee', 'closed')], cards: [later.cards[0]!, later.cards[1]!, card(6, 'referee', 'done', 'dropped')] }))!
  assert.deepEqual([dropped.landing, dropped.state], ['not-ready', 'done'])
})


test('the Teams card path and the plan share the declared step order', () => {
  const facts = atReferee([])
  const under = phoneTeamRun({
    ...facts,
    execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'running')]),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'open')],
  })!
  assert.deepEqual(under.path, [
    { name: 'Writer', state: 'done' }, { name: 'Verify', state: 'working' },
    { name: 'Reviewer', state: 'future' }, { name: 'Merge the reviewed change', state: 'future' },
  ], 'desktop done → done, current → working, future → future')
  assert.deepEqual(under.plan, {
    steps: [{ name: 'Writer', kind: 'agent' }, { name: 'Verify', kind: 'check' }, { name: 'Reviewer', kind: 'agent' }, { name: 'Merge the reviewed change', kind: 'person' }],
    links: [{ from: 0, to: 1, word: 'committed' }, { from: 1, to: 2, word: 'pass' },
      { from: 2, to: 0, word: 'request-changes' }, { from: 2, to: 3, word: 'approve' }],
    start: 0,
  })
  assert.deepEqual(under.steps.map(step => step.at), [0, 1])
  assert.deepEqual(phoneTeamRunLight(under).path, under.path)
  assert.equal(phoneTeamRun(facts)?.path?.at(-1)?.state, 'waiting', 'desktop waiting → waiting')
  const blocked = { ...facts, execution: execution([round(1, 'writer', 'waiting-evidence')]), cards: [card(1, 'writer', 'claimed')] }
  assert.equal(phoneTeamRun(blocked)?.path?.[0]?.state, 'blocked', 'desktop blocked → blocked: it waits for evidence, not for the person')
  const stopped = { ...blocked, execution: execution([round(1, 'writer', 'closed')], { state: 'stopped' }) }
  assert.equal(phoneTeamRun(stopped)?.path?.[0]?.state, 'stopped', 'desktop stopped → stopped; the board has no live timing for stopping')
})

test('a step is read from its latest round, as the desk’s own drawing reads it', () => {
  const stands = (over: Partial<PhoneRunFacts>, step = 0) => phoneTeamRun({ ...atReferee([]), ...over })?.path?.[step]?.state
  // The review sent it back: the writer had finished once, and works again.
  const again = { execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', 'closed', ['seat-reviewer']), round(4, 'writer', 'running', ['seat-writer'])]),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'request-changes'), card(4, 'writer', 'claimed')] }
  assert.equal(stands(again), 'working')
  assert.equal(stands({ ...again, waiting: new Set(['seat-writer']) }), 'waiting', 'its seat asks the person')
  assert.equal(stands({ ...again, waiting: new Set(['seat-reviewer']) }), 'working', 'another seat’s question is not this step’s')
  // Its card blocked by hand, which stalls the Run: still a step that waits for the person.
  const byHand = { ...again, execution: { ...again.execution, state: 'stalled' as const }, cards: [...again.cards.slice(0, 3), { ...card(4, 'writer', 'open'), state: 'blocked' as const, blockedBy: 'hand' as const, blockedReason: 'Which key do I use?' }] }
  assert.equal(stands({ ...byHand, waiting: new Set(['seat-writer']) }), 'waiting')
  assert.equal(stands(byHand), 'blocked')
  // A check run again after its round closed is at work, though the round is not open.
  const checking = { execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed')],
    { operations: [{ id: 'check-1', kind: 'check', card: 2, state: 'started' } as unknown as FlowExecution['operations'][number]] }), cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'open')] }
  assert.equal(stands(checking, 1), 'working')
  // A round with one of its two answers in is not done, and a stalled Run is held up, not waiting for the person.
  const two = { ...round(1, 'writer', 'running', ['a', 'b']), cards: [1, 2] }
  assert.equal(stands({ execution: execution([two]), cards: [card(1, 'writer', 'done', 'committed'), card(2, 'writer', 'open')] }), 'working')
  assert.equal(stands({ execution: execution([two], { state: 'stalled' }), cards: [card(1, 'writer', 'done', 'committed'), card(2, 'writer', 'open')] }), 'blocked')
  assert.equal(stands({ execution: execution([round(1, 'referee', 'running')]), cards: [card(1, 'referee', 'open')] }, 3), 'waiting')
})

test('a plugin step waits for the person only while its question is open', () => {
  const at = (over: Partial<FlowExecution>, more: Partial<PhoneRunFacts> = {}) => {
    const run = execution([round(1, 'ask', 'running')], { steps: [{ phase: 'started', role: 'ask', card: 1, kind: 'consent', operation: 'op-1', run: 'flow-run-1', consentId: 'c1' }] as unknown as FlowExecution['steps'], ...over })
    const flow = run.document.format === 'agents' ? run.document.flow : null
    assert.ok(flow)
    const asked = { ...run, document: { ...run.document, flow: { ...flow, roles: [{ id: 'ask', kind: 'consent', consent: { plugin: 'p', action: 'a', for: 'b' } }] } } } as unknown as FlowExecution
    const page = phoneTeamRun({ ...atReferee([]), execution: asked, cards: [card(1, 'ask', 'open')], ...more })
    return [page?.path?.[0]?.state, page?.state, page?.needs.length]
  }
  assert.deepEqual(at({}, { consents: new Set([1]) }), ['waiting', 'needs-you', 1])
  assert.deepEqual(at({}), ['working', 'running', 0], 'it was asked, and nothing asks now')
  assert.deepEqual(at({}, { consents: new Set([2]) }), ['working', 'running', 0], 'another step’s question')
  assert.equal(at({ state: 'stalled' })[0], 'blocked')
  assert.equal(at({ state: 'stopped' })[0], 'stopped')
})

test('the plan omits unnamed rules, names multiplicity only above one, and is all-or-nothing at its limits', () => {
  const facts = atReferee([])
  const flow = policy()
  const writer = flow.roles[0]!
  assert.equal(writer.kind, 'agent')
  if (writer.kind !== 'agent') throw new Error('Expected agent role')
  const read = (definition: typeof flow) => phoneTeamRun({ ...facts,
    execution: { ...facts.execution, document: { format: 'agents', flow: definition } },
  })!
  const rules = flow.rules.map(({ when: _when, ...rule }) => rule)
  const many = { ...flow, roles: [{ ...writer, uses: ['one', 'two'] }, ...flow.roles.slice(1)], rules }
  const plan = read(many).plan!
  assert.equal(plan.steps[0]!.count, 2)
  assert.ok(plan.links.every(link => !('word' in link)))
  assert.ok(!JSON.stringify(plan).includes('pnpm test'))
  const roles = [...flow.roles, ...Array.from({ length: 37 }, (_, i) => ({ ...writer, id: `extra-${i}` }))]
  for (const over of [
    read({ ...flow, roles }),
    read({ ...flow, rules: Array.from({ length: 121 }, (_, i) => ({ ...flow.rules[0]!, id: `extra-${i}` })) }),
  ]) {
    assert.equal(over.plan, undefined)
    assert.ok(over.steps.every(step => !('at' in step)))
  }
  assert.equal(read({ ...flow, roles }).path?.length, 40)
})

test('a step whose answer sent the work back is not reached until it opens again', () => {
  // The causes are the host's own: the round before and the rule that fired.
  const rounds = [round(1, 'writer', 'closed', ['seat-writer']), { ...round(2, 'verify', 'closed'), cause: 'after:1:written' },
    { ...round(3, 'reviewer', 'closed', ['seat-reviewer']), cause: 'after:2:passed' }, { ...round(4, 'referee', 'closed'), cause: 'after:3:approved', personRequested: 4 },
    { ...round(5, 'writer', 'running', ['seat-writer']), cause: 'after:4: review-again', personRequested: 4 }]
  const cards = [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve'),
    { ...card(4, 'referee', 'done'), state: 'abandoned' as const, note: 'Sent back to the writer' }, card(5, 'writer', 'claimed')]
  const run = phoneTeamRun({ ...atReferee([]), execution: execution(rounds), cards })!
  assert.deepEqual(run.path!.map(step => step.state), ['working', 'future', 'future', 'future'])
  // The rounds already taken stay the record of the Run.
  assert.deepEqual(run.steps.slice(0, 4).map(step => step.state), ['done', 'done', 'done', 'done'])
  const over = phoneTeamRun({ ...atReferee([]), execution: execution(rounds, { state: 'stopped' }), cards })!
  assert.deepEqual(over.path!.slice(1).map(step => step.state), ['done', 'done', 'done'])
})

/* Why a Run stands still. Every way one can is a row here; the ones with nothing to say are the next test's. */

/** The Run while its reviewer has the change: written and checked, the review asked for. */
const atReviewer = (over: Partial<FlowExecution> = {}, last: FlowRoundState['state'] = 'running', cards?: PhoneRunFacts['cards']): PhoneRunFacts => ({
  ...atReferee([check(A, 0)]),
  execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', last, ['seat-reviewer'])], over),
  cards: cards ?? [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'claimed')],
})
const answered = (outcome: string) => [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', outcome)]
const held = (heldFor: string) => ({ intake: { trigger: 'trigger-1', dispatchHeld: true, heldFor } }) as unknown as Partial<FlowExecution>
const byAssistant = { kind: 'stopped', by: 'person', via: { via: 'mcp', client: 'Builder@1.0' } } as const

test('for a device with no Run again, why says the rest and leaves out what sends its person there', () => {
  const stalled = (reason: string) => phoneTeamRun(atReviewer({ state: 'stalled', end: { kind: 'stalled' }, reason }))!.why!
  for (const [why, left] of [
    // Only the words about the button go. What else the sentence says is still true, and still worth doing.
    [stalled('The Seat for card #3 could not be opened: src/a.ts is locked.\nA round’s cards start together, so card #4 was not started either.\nNext: choose an available model, then choose Run again.'),
      'The Seat for card #3 could not be opened: src/a.ts is locked.\nA round’s cards start together, so card #4 was not started either.\nNext: choose an available model.'],
    [stalled('Card #3 is still open and nobody is working on it. Open its conversation to see why, then choose Run again.'), 'Card #3 is still open and nobody is working on it. Open its conversation to see why.'],
    [stalled('This check was interrupted. Inspect its effects, then choose Run again.'), 'This check was interrupted. Inspect its effects.'],
    [stalled('Any earlier work is kept. Check the agent in Settings › Runtimes, then choose Run again.'), 'Any earlier work is kept. Check the agent in Settings › Runtimes.'],
    ['Card #3: its checkout has changes. Commit them. If the Run stays waiting, stop it and choose Run again.', 'Card #3: its checkout has changes. Commit them. If the Run stays waiting, stop it.'],
    ['The Seat would not take your answer. Send it again, or Run again.', 'The Seat would not take your answer. Send it again.'],
    ['The Fix step answered “blocked”, and the Flow has no next step for that answer.\nRun again from the first step, or decide the task yourself on the Board.', 'The Fix step answered “blocked”, and the Flow has no next step for that answer.\nThis goes on at the computer.'],
    // A sentence with nothing else in it goes, and a line with nothing left on it.
    [stalled('It could not go on. Choose Run again to go on.'), 'It could not go on.'],
    ['You answered Not now. The Run stopped at your answer on Merge. Wrap the Team, or Run again from the first step.', 'You answered Not now. The Run stopped at your answer on Merge.'],
    [stalled('The 2 “review” cards were not opened: no split.\nNext: choose Run again. The “plan” card needs to record its split of the files when it finishes.'),
      'The 2 “review” cards were not opened: no split.\nThe “plan” card needs to record its split of the files when it finishes.'],
    ['It could not go on.\nNext: choose Run again.', 'It could not go on.'],
  ] as const) assert.equal(withoutRunAgain(why), left)
  // The button is meant only by its name as the desk writes it. Anyone's own words stay, and so does the last word there is.
  for (const why of ['Writer: Ask Sam for the key, or run again later.', 'Writer: Wait for the build, then run again.', 'Reviewer: Should I wrap the Team, or run again from the first step?', 'The check was run again.\n\nIt failed twice.',
    'Writer: Which key do I use?', 'Choose Run again to go on.', 'Next: choose Run again.', 'Wrap the Team, or Run again from the first step.']) assert.equal(withoutRunAgain(why), why)
})

test('a Run that goes on while its seat stands still says what holds the seat, and on which step', () => {
  const at = (over: Partial<PhoneRunFacts>) => { const run = phoneTeamRun({ ...atReferee([]), execution: execution([round(1, 'writer', 'running', ['seat-writer'])]), cards: [card(1, 'writer', 'claimed')], ...over })!; return [run.state, run.path?.[0]?.state, run.why] }
  const held = (seat: string, why: string): Partial<PhoneRunFacts> => ({ waiting: new Set([seat]), holds: new Map([[seat === 'seat-writer' ? 1 : 3, why]]) })
  assert.deepEqual(at({}), ['running', 'working', undefined])
  assert.deepEqual(at(held('seat-writer', 'Agent A reached its usage limit')), ['running', 'waiting', 'Writer: Agent A reached its usage limit'])
  assert.deepEqual(at(held('seat-reviewer', 'Queued work is paused')), ['running', 'working', undefined], 'a seat of another step holds nothing up')
  assert.deepEqual(at({ ...held('seat-writer', 'Queued work is paused'), cards: [card(1, 'writer', 'done', 'committed')] })[2], undefined, 'its work is in')
  // The card's own words come first, as they do on the seat's row in the window.
  const byHand = { ...card(1, 'writer', 'open'), state: 'blocked' as const, blockedBy: 'hand' as const, blockedReason: 'Which key do I use?' }
  assert.deepEqual(at({ ...held('seat-writer', 'Queued work is paused'), cards: [byHand] }), ['running', 'waiting', 'Writer: Which key do I use?'])
})

test('a Run that stands still says why, in the words the window uses', () => {
  for (const [what, facts, why] of [
    ['stalled', atReviewer({ state: 'stalled', end: { kind: 'stalled' }, reason: 'The Seat for card #3 could not be opened: its model is gone.\nNext: fix what stopped card #3, then choose Run again.' }),
      'The Seat for card #3 could not be opened: its model is gone.\nNext: fix what stopped card #3, then choose Run again.'],
    ['stalled, in the words of an older desk', atReviewer({ state: 'stalled', end: { kind: 'stalled' }, reason: 'Rule to-review: Lane lane-1 was retained for review; its checkout and ports were kept.' }),
      'Its checkout and ports were kept for review.'],
    ['an answer that could not be handed over', atReviewer({ state: 'stalled', end: { kind: 'stalled' }, keptAnswer: { card: 3 } as unknown as FlowExecution['keptAnswer'], reason: 'Card #3: your answer could not be handed to its Seat. It is kept on this run.' }),
      'Card #3: your answer could not be handed to its Seat. It is kept on this run.'],
    ['out of rounds', atReviewer({ state: 'stopped', end: { kind: 'budget', which: 'rounds', used: 7 }, reason: 'The run used its 7 rounds.' }, 'closed'), 'The run used its 7 rounds.'],
    ['an answer no rule follows', atReviewer({ state: 'settled', end: { kind: 'unrouted', card: 3, outcome: 'blocked' }, reason: '"reviewer card" (#3) answered blocked; no rule continues from it, so this waits for you — to-person did not apply: it needs approve.' }, 'closed', answered('blocked')),
      'The Reviewer step answered “blocked”, and the Flow has no next step for that answer.\nRun again from the first step, or decide the task yourself on the Board.'],
    ['the person’s own answer ended it', { ...atReferee([]), execution: execution(atReferee([]).execution.rounds.map(one => ({ ...one, state: 'closed' as const })), { state: 'settled', end: { kind: 'unrouted', card: 4, outcome: 'dropped' }, reason: '"referee card" (#4) answered dropped; no rule continues from it.' }),
      cards: [...answered('approve'), card(4, 'referee', 'done', 'dropped')] },
      'You answered dropped. The Run stopped at your answer on Referee. Wrap the Team, or Run again from the first step.'],
    ['a plugin’s step ended it', atReviewer({ state: 'stopped', end: { kind: 'job', card: 3, outcome: 'failed' }, reason: 'Job #3 failed.' }, 'closed'), 'Job #3 failed.'],
    ['an assistant stopped it', atReviewer({ state: 'stopped', end: byAssistant, reason: 'The plan changed.' }, 'closed'), 'The plan changed.'],
    ['findings wait for a person', atReviewer({ reason: `Rule to-person: ${WAITING_FINDINGS(2)}` }, 'waiting-evidence', answered('approve')), WAITING_FINDINGS(2)],
    ['a checkout waits for a person', atReviewer({ reason: 'Rule to-review: Waiting for card #1: its checkout has no commit to judge.' }, 'waiting-evidence', answered('approve')),
      'Card #1: its checkout has no commit to judge. Create a commit in that checkout. If the Run stays waiting, stop it and choose Run again.'],
    ['its next step waits for evidence', atReviewer({ reason: 'Rule to-person: Waiting for card #3: its review is of an earlier commit.' }, 'waiting-evidence', answered('approve')), 'Waiting for card #3: its review is of an earlier commit.'],
    ['every trigger is paused', atReviewer(held('Every trigger is paused. Resume triggers to continue.')), 'Every trigger is paused. Resume triggers to continue.'],
  ] as const) assert.equal(phoneTeamRun(facts)!.why, why, what)
})

/** The Run stopped on its check, which answered `fail`; `over` is what its card holds. */
const atFailedCheck = (over: { handoff?: string | null; note?: string }): PhoneRunFacts => ({ ...atReferee([]),
  execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed')],
    { state: 'settled', end: { kind: 'unrouted', card: 2, outcome: 'fail' }, reason: '"verify card" (#2) answered fail; no rule continues from it, so this waits for you — to-review did not apply: it needs pass.' }),
  cards: [card(1, 'writer', 'done', 'committed'), { ...card(2, 'verify', 'done', 'fail'), ...over }],
})
const NEXT = 'Run again from the first step, or decide the task yourself on the Board.'

test('a phone is sent nothing of what a check printed', () => {
  const line = '✖ PRINTED-BY-THE-CHECK is reachable'
  for (const over of [
    { handoff: `Check output:\n${line}`, note: line },
    { handoff: `Check output, its end only:\nPRINTED-first\n${line}`, note: line },
    { handoff: 'Check output:\nIt ran past 5s and was stopped.\nPRINTED' },
    {},
  ]) {
    const run = phoneTeamRun(atFailedCheck(over))!
    assert.equal(run.why, `The check failed. Its output is on the computer.\n${NEXT}`)
    for (const sent of [JSON.stringify(run), JSON.stringify(phoneTeamRunLight(run)), withoutRunAgain(run.why!)]) {
      assert.doesNotMatch(sent, /PRINTED|It ran past/, sent)
    }
  }
  assert.equal(withoutRunAgain(phoneTeamRun(atFailedCheck({}))!.why!), 'The check failed. Its output is on the computer.\nThis goes on at the computer.')
})

test('a stop no step follows is told by why alone, with no record of the host’s beside it', () => {
  const run = phoneTeamRun(atFailedCheck({ handoff: 'Check output:\nboom: no route' }))!
  assert.equal('reason' in run, false, String(run.reason))
  assert.doesNotMatch(run.why!, /did not apply|#2/)
})

test('a check that passes with an answer no step follows does not read as ready, and says why', () => {
  const run = phoneTeamRun({ ...atReferee([check(A, 0), review(A, 'approve')]),
    execution: execution([round(1, 'writer', 'closed', ['seat-writer']), round(2, 'verify', 'closed'), round(3, 'reviewer', 'closed', ['seat-reviewer']), { ...round(4, 'verify', 'closed'), cards: [5] }],
      { state: 'settled', end: { kind: 'unrouted', card: 5, outcome: 'no-pr' } }),
    cards: [card(1, 'writer', 'done', 'committed'), card(2, 'verify', 'done', 'pass'), card(3, 'reviewer', 'done', 'approve'), card(5, 'verify', 'done', 'no-pr')],
  })!
  assert.equal(run.landing, 'not-ready')
  assert.equal(run.state, 'needs-you')
  assert.equal(phoneTeamRunLight(run).state, 'needs-you')
  assert.match(run.why ?? '', /no-pr|check failed/i)
})

test('a Run that moves, waits with words of its own, is done or was stopped by its person gives no reason', () => {
  for (const [what, facts] of [
    ['under way', atReviewer()],
    ['under way, with a note of the desk’s on it', atReviewer({ reason: 'Waiting for the required checks to run again.' })],
    ['a seat asks', { ...atReviewer(), asks: [{ kind: 'question', title: 'Reviewer asks', detail: 'Which branch?', session: 'agent-a:s1', request: 'q-1' }] as PhoneRunNeed[] }],
    ['the person’s step is open', atReferee([])],
    ['ready', atReferee([check(A, 0), review(A, 'approve')])],
    ['ready, where the Flow ends on the approval', atReviewer({ state: 'settled', end: { kind: 'unrouted', card: 3, outcome: 'approve' } }, 'closed', answered('approve'))],
    ['complete', atReviewer({ state: 'settled', end: { kind: 'complete' }, reason: '"reviewer card" (#3) answered approve; this run is complete.' }, 'closed', answered('approve'))],
    ['the person stopped it', atReviewer({ state: 'stopped', end: { kind: 'stopped', by: 'person' }, reason: 'I changed my mind.' }, 'closed')],
    ['an assistant stopped it and gave no reason', atReviewer({ state: 'stopped', end: byAssistant, reason: 'An assistant stopped this run.' }, 'closed')],
  ] as const) {
    const run = phoneTeamRun(what.startsWith('ready, where') ? { ...facts, records: [check(A, 0), review(A, 'approve')] } : facts)!
    assert.equal('why' in run, false, `${what}: ${run.why}`)
  }
})

test('the reason is cleaned like any other text for a phone, and holds one no longer than it can show', () => {
  const why = phoneTeamRun(atReviewer({ state: 'stalled', end: { kind: 'stalled' }, reason: `The Seat could not open in /home/jane/work/storefront for dev@example.com twice.\nTOKEN=abc123def456 ${'It was tried again. '.repeat(80)}` }))!.why!
  assert.ok(why.startsWith('The Seat could not open in … for … twice.\n'), why)
  for (const kept of ['/home', 'jane', 'example.com', 'abc123']) assert.ok(!why.includes(kept), kept)
  assert.ok(why.length <= 600)
})

test('the reason reaches a browser with an account called by its agent, and no assistant', () => {
  const run = phoneTeamRun(atReviewer({ state: 'stalled', end: { kind: 'stalled' }, reason: 'Agent A Jane work is signed out on this phone, so its Seat stopped 3 times.' }))!
  const made = browserDeskResult('workspace/team/run/read', run, ['read'], [{ typed: 'Agent A Jane work', agent: 'Agent A' }]) as Record<string, unknown>
  assert.equal(made['why'], 'Agent A is signed out in this browser, so its Seat stopped 3 times.')
  assert.equal('reason' in made, false)
  assert.equal('why' in (browserDeskResult('workspace/team/run/read', { ...run, why: 7 }, ['read']) as object), false, 'a value of another kind is left out')
  assert.ok(!JSON.stringify(assistantResult('workspace/team/run/read', run, ['read'])).includes('signed out'))
})

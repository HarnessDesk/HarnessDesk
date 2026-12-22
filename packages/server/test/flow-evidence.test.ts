import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FINDINGS_WAITS, isFindingsWait, WAITING_FINDINGS, WAITING_EXCEPTION, type EvidenceView, type Freshness } from '@harnessdesk/protocol'

import {
  AMBIGUOUS_REVIEWS,
  MISSING_EVIDENCE,
  NO_SUBJECT,
  chooseFact,
  evidenceGuard,
  evidenceValues,
  renderCardTemplate,
  renderEvidence,
  readyGuard,
  reviewGap,
  PERSON_REVIEWER_ID,
  WAITING_LEDGER,
  type FactChoice,
  type FlowEvidenceContext,
  type FlowSubject,
} from '../src/flow-evidence.js'
import { agent, goalRig } from './fixtures/flow-goal-rig.js'

/*
 * Evidence guards read what the desk already observed, never a message or a
 * card's own outcome, and only facts the invariant at `FlowSubject` lets
 * speak: filed on a card of the finished round's dependency walk, at the
 * subject's own revision, fresh, and observed here.
 *
 * The shape used throughout: writers on cards 1 and 2 (round 1), a check on
 * cards 3 and 4 (round 2), a judge on card 5 (round 3, Seat `seat-judge`).
 * Every fact is filed where the desk really files it — a check on its check
 * card, a review on the judge's card, an observed diff or pull request on the
 * writer's card with no round.
 */

const FRESH: Freshness = { state: 'fresh' }
const STALE: Freshness = { state: 'behind', commits: 3 }

let nextId = 1
const view = (input: {
  readonly kind: 'check' | 'ci' | 'review' | 'pr' | 'diff'
  readonly card: number
  readonly round?: number | null
  readonly at: string
  readonly freshness?: Freshness
  readonly restored?: boolean
  readonly board?: string
  readonly run?: string
  readonly exit?: number | null
  readonly verdict?: string
  readonly by?: string
  readonly checksState?: 'passed' | 'failed' | 'cancelled' | 'pending'
  readonly prState?: 'open' | 'merged' | 'closed'
  readonly files?: number
}): EvidenceView => {
  const id = `fact-${nextId++}`
  const fact =
    input.kind === 'check'
      ? { kind: 'check' as const, name: 'gate', run: input.run ?? 'pnpm verify', exit: input.exit === undefined ? 0 : input.exit, timedOut: false, at: input.at, dirty: false, tail: '' }
      : input.kind === 'ci'
        ? { kind: 'ci' as const, checks: [{ name: 'build', state: input.checksState ?? 'passed', url: null }], at: input.at }
        : input.kind === 'review'
          ? { kind: 'review' as const, verdict: input.verdict ?? 'picked', by: input.by ?? 'seat-judge', at: input.at }
          : input.kind === 'pr'
            ? { kind: 'pr' as const, number: 7, head: input.at, state: input.prState ?? 'open', url: null }
            : { kind: 'diff' as const, files: input.files ?? 1, added: 1, removed: 0, from: 'base', to: input.at }
  return {
    record: {
      id, fact, card: { board: input.board ?? 'goal-1', id: input.card }, checkout: { cwd: '/repo', branch: 'work' },
      seat: input.kind === 'review' ? (input.by ?? 'seat-judge') : null,
      round: input.round === undefined ? null : input.round, observedAt: nextId, posted: null,
      ...(input.restored ? { restored: { at: 1 } } : {}),
    },
    freshness: input.freshness ?? FRESH,
    by: null,
  }
}

const subject = (card: number, at: string): FlowSubject => ({ card, round: 1, checkout: { cwd: `/repo/.lanes/${card}`, branch: `lane-${card}` }, at })

const A = subject(1, 'sha-a')
const B = subject(2, 'sha-b')

test('a review at the same head cannot satisfy a different host-bound PR base', () => {
  const first = { repository: 'acme/widgets', number: 7, head: 'sha-a', baseRef: 'main', baseTip: 'base-one' }
  const next = { ...first, baseTip: 'base-two' }
  const old = view({ kind: 'review', card: 5, round: 3, at: 'sha-a', verdict: 'picked' })
  assert.equal(old.record.fact.kind, 'review')
  if (old.record.fact.kind !== 'review') return
  const fact = { ...old, record: { ...old.record, fact: { ...old.record.fact, reviewTarget: first } } }
  assert.equal(evidenceGuard([{ review: 'picked' }], judged([{ ...A, reviewTarget: next }], [fact])).state, 'waiting')
  assert.equal(evidenceGuard([{ review: 'picked' }], judged([{ ...A, reviewTarget: first }], [fact])).state, 'matched')
})

/** The judge round finished, over the writers `subjects`, with the check cards between. */
const judged = (subjects: readonly FlowSubject[], facts: readonly EvidenceView[], extra: Partial<FlowEvidenceContext> = {}): FlowEvidenceContext => ({
  goal: 'goal-1',
  finished: { n: 3, role: 'judge', cards: [5], seats: ['seat-judge'], evidence: [], state: 'closed', cause: 'after:2:to-judge' },
  subjects,
  unsettled: [],
  cards: [5, 3, 4, ...subjects.map((one) => one.card)],
  reviewers: ['seat-judge'],
  facts,
  outcomes: ['picked'],
  ...extra,
})

/** The check round finished, over the writers `subjects`. */
const checked = (subjects: readonly FlowSubject[], facts: readonly EvidenceView[]): FlowEvidenceContext => ({
  ...judged(subjects, facts),
  finished: { n: 2, role: 'verify', cards: [3, 4], seats: [], evidence: [], state: 'closed', cause: 'after:1:to-verify' },
  cards: [3, 4, ...subjects.map((one) => one.card)],
  reviewers: [],
  outcomes: ['pass', 'pass'],
})

// ------------------------------------------------------------- chooseFact

test('chooseFact: the last observation of one question decides, and a stale last one waits', () => {
  const pass = (id: string): FactChoice => ({ id, question: 'check', at: 'sha-a', fresh: true, passed: true })
  const fail = (id: string): FactChoice => ({ id, question: 'check', at: 'sha-a', fresh: true, passed: false })
  const scope = { question: 'check', at: 'sha-a' }
  assert.equal(chooseFact([pass('p1'), fail('f1')], scope).state, 'fail', 'a later failure defeats an earlier pass')
  const later = chooseFact([fail('f1'), pass('p1')], scope)
  assert.equal(later.state === 'pass' ? later.fact.id : null, 'p1', 'a later pass wins')
  assert.equal(chooseFact([pass('p1'), { ...pass('p2'), fresh: false }], scope).state, 'missing', 'a stale last observation hides an older fresh pass')
  assert.equal(chooseFact([pass('p1')], { question: 'check', at: 'sha-b' }).state, 'missing', 'another revision is another question')
  assert.equal(chooseFact([{ ...pass('p1'), passed: null }], scope).state, 'missing', 'not a verdict yet')
})

// ---------------------------------------------------------- where facts come from

test('a check filed on the check card speaks for the writer it checked, by revision', () => {
  const onA = view({ kind: 'check', card: 3, round: 2, at: 'sha-a' })
  const onB = view({ kind: 'check', card: 4, round: 2, at: 'sha-b' })
  const both = evidenceGuard([{ check: 'pnpm verify' }], checked([A, B], [onA, onB]))
  assert.equal(both.state, 'matched', 'the facts are on cards 3 and 4, the subjects are cards 1 and 2')
  assert.deepEqual(both.state === 'matched' ? [...both.evidence].sort() : null, [onA.record.id, onB.record.id].sort())

  // One writer without its passing check: every subject must pass.
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A, B], [onA])).state, 'waiting')
  // Another command's pass is not this check's.
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [view({ kind: 'check', card: 3, round: 2, at: 'sha-a', run: 'true' })])).state, 'waiting')
})

test('a fact outside the dependency walk, on another Goal, or brought by a backup never speaks', () => {
  const pass = (extra: Partial<Parameters<typeof view>[0]>) => view({ kind: 'check', card: 3, round: 2, at: 'sha-a', ...extra })
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [pass({ card: 9 })])).state, 'waiting', 'a card this walk never crossed')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [pass({ board: 'goal-2' })])).state, 'waiting', 'another Goal’s card with the same number')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [pass({ restored: true })])).state, 'waiting', 'restored, so unproven here')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [pass({ freshness: STALE })])).state, 'waiting', 'stale')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [pass({ at: 'sha-old' })])).state, 'waiting', 'an older revision of the same writer')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [pass({})])).state, 'matched', 'the exact fact is still found')
})

test('missing evidence waits; a fresh explicit failure is no-match so a failure route can fire', () => {
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [])).state, 'waiting')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [view({ kind: 'check', card: 3, round: 2, at: 'sha-a', exit: 1 })])).state, 'no-match')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [
    view({ kind: 'check', card: 3, round: 2, at: 'sha-a' }), view({ kind: 'check', card: 3, round: 2, at: 'sha-a', exit: 1 }),
  ])).state, 'no-match', 'the later failure at the same revision wins')
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [view({ kind: 'check', card: 3, round: 2, at: 'sha-a', exit: null })])).state, 'no-match', 'a check that never exited did not pass')
})

test('observed facts carry no round, and are found on the writer’s own card by revision', () => {
  const research: FlowEvidenceContext = {
    ...judged([A], []), finished: { n: 1, role: 'research', cards: [1], seats: ['seat-1'], evidence: [], state: 'closed', cause: 'seed' },
    cards: [1], reviewers: ['seat-1'], outcomes: ['gathered'],
  }
  const diff = view({ kind: 'diff', card: 1, at: 'sha-a' })
  const matched = evidenceGuard([{ diff: true }], { ...research, facts: [diff] })
  assert.deepEqual(matched.state === 'matched' ? matched.evidence : null, [diff.record.id])
  assert.equal(evidenceGuard([{ diff: true }], { ...research, facts: [view({ kind: 'diff', card: 1, at: 'sha-a', files: 0 })] }).state, 'no-match', 'an empty diff is an observed "nothing changed"')
  assert.equal(evidenceGuard([{ diff: true }], { ...research, facts: [view({ kind: 'diff', card: 1, at: 'sha-old' })] }).state, 'waiting', 'a diff of an older head')

  const ci = (state: 'passed' | 'failed' | 'cancelled' | 'pending') => ({ ...research, facts: [view({ kind: 'ci', card: 1, at: 'sha-a', checksState: state })] })
  assert.equal(evidenceGuard([{ ci: 'green' }], ci('passed')).state, 'matched')
  assert.equal(evidenceGuard([{ ci: 'green' }], ci('pending')).state, 'waiting', 'still running is not a verdict')
  assert.equal(evidenceGuard([{ ci: 'green' }], ci('failed')).state, 'no-match')
  assert.equal(evidenceGuard([{ ci: 'green' }], ci('cancelled')).state, 'no-match', 'cancelled is never green')

  const pr = (state: 'open' | 'merged' | 'closed') => ({ ...research, facts: [view({ kind: 'pr', card: 1, at: 'sha-a', prState: state })] })
  assert.equal(evidenceGuard([{ pr: 'open' }], pr('open')).state, 'matched')
  const merge = evidenceGuard([{ pr: 'merged' }], pr('open'))
  assert.equal(merge.state, 'waiting', 'an open pull request may still merge')
  assert.match(merge.state === 'waiting' ? merge.reason : '', /Merge the pull request for lane-1.*desk sees it merged/)
  const ciWait = evidenceGuard([{ ci: 'green' }, { pr: 'open' }], ci('pending'))
  assert.equal(ciWait.state === 'waiting' && 'pullRequest' in ciWait, false, 'pending CI is not a PR action')
  assert.equal(evidenceGuard([{ pr: 'merged' }], pr('closed')).state, 'no-match', 'a closed one will not')
  assert.equal(evidenceGuard([{ pr: 'open' }], pr('merged')).state, 'no-match')
})

test('a pull request that moved to another head no longer passes at its old head', () => {
  const writer = { ...A, checkout: { cwd: '/repo', branch: 'work' } }
  const before = view({ kind: 'pr', card: 1, at: writer.at })
  const moved = view({ kind: 'pr', card: 1, at: 'sha-other', freshness: STALE })
  const waiting = evidenceGuard([{ pr: 'open' }], judged([writer], [before, moved]))
  assert.equal(waiting.state, 'waiting')
  assert.match(waiting.state === 'waiting' ? waiting.reason : '', /Pull request #7.*at a different revision/)
  assert.equal(evidenceGuard([{ pr: 'open' }], judged([writer], [before, moved, before])).state, 'matched')
})

// ------------------------------------------------------------------ reviews

test('a review filed on the judge’s card speaks for the one candidate it names', () => {
  const review = view({ kind: 'review', card: 5, round: 3, at: 'sha-a' })
  const one = evidenceGuard([{ review: 'picked' }], judged([A], [review]))
  assert.equal(one.state, 'matched', 'the review is on card 5, the subject on card 1')
  assert.deepEqual(one.state === 'matched' ? one.evidence : null, [review.record.id], 'the review id is carried as the rule’s evidence')
  assert.equal(evidenceGuard([{ review: 'picked' }], judged([A], [view({ kind: 'review', card: 5, round: 3, at: 'sha-a', verdict: 'neither' })])).state, 'no-match')
  assert.equal(evidenceGuard([{ review: 'picked' }], judged([A], [view({ kind: 'review', card: 5, round: 3, at: 'sha-a', by: 'seat-other' })])).state, 'waiting', 'a Seat that is not this round’s reviewer')
})

test('a review of one of two attempts at the same revision selects its own checkout', () => {
  const attempt = { ...B, at: A.at }
  const pick = view({ kind: 'review', card: 5, round: 3, at: attempt.at })
  const result = evidenceGuard([{ review: 'picked' }], judged([A, attempt], [
    { ...pick, record: { ...pick.record, checkout: attempt.checkout } },
  ]))
  assert.equal(result.state, 'matched')
  assert.deepEqual(result.state === 'matched' ? result.subjects : [], [attempt])
})

test('the winner revision is singular and every guard shares it', () => {
  const checkA = view({ kind: 'check', card: 3, round: 2, at: 'sha-a' })
  const checkB = view({ kind: 'check', card: 4, round: 2, at: 'sha-b', exit: 1 })
  const two = { reviewers: ['seat-r1', 'seat-r2'], finished: { n: 3, role: 'judge', cards: [5, 6], seats: ['seat-r1', 'seat-r2'], evidence: [], state: 'closed' as const, cause: 'x' }, cards: [5, 6, 3, 4, 1, 2] }
  const reviewA1 = view({ kind: 'review', card: 5, round: 3, at: 'sha-a', by: 'seat-r1' })
  const reviewB2 = view({ kind: 'review', card: 6, round: 3, at: 'sha-b', by: 'seat-r2' })
  const split = evidenceGuard([{ review: 'picked' }], judged([A, B], [checkA, checkB, reviewA1, reviewB2], two))
  assert.deepEqual(split, { state: 'waiting', reason: AMBIGUOUS_REVIEWS }, 'never a partial match at each')

  const reviewA2 = view({ kind: 'review', card: 6, round: 3, at: 'sha-a', by: 'seat-r2' })
  const agreed = evidenceGuard([{ check: 'pnpm verify' }, { review: 'picked' }], judged([A, B], [checkA, checkB, reviewA1, reviewA2], two))
  assert.equal(agreed.state, 'matched', 'the review narrows first, whatever order the rule lists its guards in')
  assert.deepEqual(agreed.state === 'matched' ? agreed.subjects.map((one) => one.card) : null, [1])
  assert.deepEqual(agreed.state === 'matched' ? [...agreed.evidence].sort() : null, [reviewA1.record.id, reviewA2.record.id, checkA.record.id].sort())

  const onlyOne = evidenceGuard([{ review: 'picked' }], judged([A, B], [reviewA1], two))
  assert.equal(onlyOne.state, 'waiting', 'every required reviewer must have judged the chosen revision')

  const aFails = view({ kind: 'check', card: 3, round: 2, at: 'sha-a', exit: 1 })
  assert.equal(evidenceGuard([{ review: 'picked' }, { check: 'pnpm verify' }], judged([A, B], [aFails, reviewA1, reviewA2], two)).state, 'no-match', 'the winner’s own check failed')
})

test('a writer with no clean head waits, unless a review already chose another', () => {
  const dirty = { unsettled: [{ card: 2, why: 'its checkout has changes that are not committed' }] }
  const checks = [view({ kind: 'check', card: 3, round: 2, at: 'sha-a' })]
  const waits = evidenceGuard([{ check: 'pnpm verify' }], { ...checked([A], checks), ...dirty })
  assert.equal(waits.state, 'waiting', 'card 2 is not quietly left out of “every subject”')
  assert.match(waits.state === 'waiting' ? waits.reason : '', /card #2: its checkout has changes/)
  const review = view({ kind: 'review', card: 5, round: 3, at: 'sha-a' })
  assert.equal(evidenceGuard([{ review: 'picked' }], judged([A], [review], dirty)).state, 'matched')
  assert.deepEqual(evidenceGuard([{ check: 'pnpm verify' }], checked([], [])), { state: 'waiting', reason: NO_SUBJECT })
})

test('head movement between guard and dispatch leaves nothing to authorize', () => {
  const passed = view({ kind: 'check', card: 3, round: 2, at: 'sha-a' })
  assert.equal(evidenceGuard([{ check: 'pnpm verify' }], checked([A], [passed])).state, 'matched')
  assert.notEqual(evidenceGuard([{ check: 'pnpm verify' }], checked([subject(1, 'sha-c')], [passed])).state, 'matched')
})

// ------------------------------------------------------------------ rendering

test('renderEvidence and card templates are one pass over an allowlisted field', () => {
  assert.equal(renderEvidence('Card at {{evidence.check.at}}.', { 'check.at': 'sha-a' }), 'Card at sha-a.')
  assert.equal(renderEvidence('{{evidence.review.verdict}}', { 'review.verdict': '{{evidence.check.at}}' }), '{{evidence.check.at}}', 'no recursive expansion')
  assert.throws(() => renderEvidence('{{evidence.check.author}}', { 'check.author': 'x' }), /not supported/)
  assert.throws(() => renderEvidence('{{evidence.check.at.sha}}', {}), /not supported/)
  assert.throws(() => renderEvidence('{{evidence.review.at}}', {}), (error: Error) => error.message === MISSING_EVIDENCE)

  assert.equal(
    renderCardTemplate('{{task}} at {{evidence.review.at}} {{unknown}}', { task: 'Ship {{evidence.review.at}}' }, { 'review.at': 'sha-a' }),
    'Ship {{evidence.review.at}} at sha-a {{unknown}}',
    'an input that looks like a field stays literal; an unknown ordinary slot stays as written',
  )
  assert.throws(() => renderCardTemplate('Merge {{evidence.review.at}}', {}, {}), (error: Error) => error.message === MISSING_EVIDENCE)
})

test('evidence values are only the fields every fact agrees on', () => {
  const a = view({ kind: 'review', card: 5, round: 3, at: 'sha-a' }).record
  const b = view({ kind: 'review', card: 6, round: 3, at: 'sha-b', by: 'seat-2' }).record
  const check = view({ kind: 'check', card: 3, round: 2, at: 'sha-a' }).record
  assert.deepEqual(evidenceValues([a, check]), {
    'review.at': 'sha-a', 'review.short': 'sha-a', 'review.branch': 'work', 'review.verdict': 'picked', 'review.by': 'seat-judge',
    'check.at': 'sha-a', 'check.name': 'gate', 'check.exit': '0',
  })
  assert.equal(evidenceValues([a, b])['review.at'], undefined, 'two revisions give no single one')
  assert.equal(evidenceValues([a, b])['review.verdict'], 'picked')
})

test('a review names its short revision and the branch it was read on', () => {
  const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
  const review = view({ kind: 'review', card: 5, round: 3, at: sha }).record
  const values = evidenceValues([review])
  assert.equal(values['review.short'], 'a1b2c3d')
  assert.equal(values['review.branch'], 'work')
  assert.equal(renderEvidence('revision {{evidence.review.short}} on {{evidence.review.branch}}', values), 'revision a1b2c3d on work')
  const detached = evidenceValues([{ ...review, checkout: { cwd: '/repo', branch: null } }])
  assert.equal(detached['review.branch'], 'a detached HEAD', 'a detached checkout is said, never a missing field that stalls the run')
  const elsewhere = evidenceValues([review, { ...review, id: 'fact-other', checkout: { cwd: '/repo', branch: 'other' } }])
  assert.equal(elsewhere['review.branch'], undefined, 'two branches give no single one')
  assert.equal(elsewhere['review.short'], 'a1b2c3d')
})

test('a review gap compares agent reviews, ignoring restored facts and person answers', () => {
  const subject = { ...A, checkout: { cwd: '/repo', branch: 'work' } }
  const approved = view({ kind: 'review', card: 5, at: 'old', verdict: 'approve' })
  const current = view({ kind: 'review', card: 6, at: A.at, verdict: 'approve' })
  const person = view({ kind: 'review', card: 7, at: 'old', verdict: 'approve', by: PERSON_REVIEWER_ID })
  assert.equal(reviewGap(subject, [person.record], []), null, 'a person answer is not an approving agent review')
  assert.deepEqual(reviewGap(subject, [approved.record], []), { approved: 'old' })
  assert.equal(reviewGap(subject, [approved.record], [approved, current]), null, 'an agent has read the current head')
  assert.deepEqual(reviewGap(subject, [approved.record], [approved, { ...current, record: { ...current.record, restored: { at: 1 } } }]), { approved: 'old' })
  const personCurrent = view({ kind: 'review', card: 7, at: A.at, by: PERSON_REVIEWER_ID })
  assert.deepEqual(reviewGap(subject, [approved.record], [approved, personCurrent]), { approved: 'old' }, 'a person answer does not replace an agent review')
  assert.equal(reviewGap(subject, [current.record], []), null, 'the approved revision is still current')
})

test('a historical review of the current head cannot close a later approval gap', () => {
  const subject = { ...A, checkout: { cwd: '/repo', branch: 'work' } }
  const historical = view({ kind: 'review', card: 3, round: 2, at: A.at, verdict: 'request-changes' })
  const approved = view({ kind: 'review', card: 5, round: 4, at: 'approved', verdict: 'approve' })
  assert.deepEqual(reviewGap(subject, [approved.record], [historical, approved]), { approved: 'approved' })
  const sameTime = { ...historical, record: { ...historical.record, observedAt: approved.record.observedAt } }
  assert.deepEqual(reviewGap(subject, [approved.record], [sameTime, approved]), { approved: 'approved' })
  const later = view({ kind: 'review', card: 7, round: 6, at: A.at, verdict: 'approve' })
  assert.equal(reviewGap(subject, [approved.record], [historical, approved, later]), null)
})

test('a review gap reads "since" from append order, not the host clock (#2547)', () => {
  const subject = { ...A, checkout: { cwd: '/repo', branch: 'work' } }
  const approved = view({ kind: 'review', card: 5, round: 4, at: 'approved', verdict: 'approve' })
  const later = view({ kind: 'review', card: 7, round: 6, at: A.at, verdict: 'approve' })
  // The clock moved backward: appended after the approval, stamped before it.
  const backward = { ...later, record: { ...later.record, observedAt: approved.record.observedAt - 10 } }
  assert.equal(reviewGap(subject, [approved.record], [approved, backward]), null)
  // Appended before the approval, stamped after it: still history.
  const earlier = { ...later, record: { ...later.record, observedAt: approved.record.observedAt + 10 } }
  assert.deepEqual(reviewGap(subject, [approved.record], [earlier, approved]), { approved: 'approved' })
})

// ------------------------------------------------------------- findings (phase 7)
/*
 * Named additions for the findings ledger: a ready rule of a run that keeps
 * findings also waits on its open admitted blockers — and clearing them never
 * stands in for a fresh check, CI or review. A run saved before the ledger is
 * judged exactly as it always was.
 */

test('empty blockers with stale checks cannot become ready', () => {
  const guards = [{ review: 'approve' }, { check: 'pnpm verify' }, { ci: 'green' as const }]
  const facts = [
    view({ kind: 'review', card: 5, round: 3, at: 'sha-a', verdict: 'approve', by: 'seat-judge' }),
    view({ kind: 'check', card: 3, round: 2, at: 'sha-a', freshness: STALE }),
    view({ kind: 'ci', card: 1, at: 'sha-a', freshness: STALE }),
  ]
  const clear = { blockers: 0, pending: false, unreadable: false }
  const stale = readyGuard(guards, judged([A], facts), clear)
  assert.equal(stale.state, 'waiting', 'every approval and zero blockers, and still not ready')
  assert.equal(stale.state === 'waiting' ? stale.reason : null, 'Waiting for a passing check at this revision.', 'the phase-6 reason, unchanged')
  // Fresh evidence, but a blocker still open: the findings wait comes first.
  const fresh = [facts[0]!, view({ kind: 'check', card: 3, round: 2, at: 'sha-a' }), view({ kind: 'ci', card: 1, at: 'sha-a' })]
  const blocked = readyGuard(guards, judged([A], fresh), { ...clear, blockers: 2 })
  assert.deepEqual(blocked, { state: 'waiting', reason: WAITING_FINDINGS(2) })
  assert.deepEqual(readyGuard(guards, judged([A], fresh), { ...clear, pending: true }), { state: 'waiting', reason: WAITING_EXCEPTION })
  // A ledger that cannot be read is not an empty one.
  assert.deepEqual(readyGuard(guards, judged([A], fresh), { ...clear, unreadable: true }), { state: 'waiting', reason: WAITING_LEDGER })
  assert.deepEqual(readyGuard(guards, judged([A], fresh), null), { state: 'waiting', reason: WAITING_LEDGER })
  assert.equal(readyGuard(guards, judged([A], fresh), clear).state, 'matched')
})

test('every readyGuard findings branch is classified, while evidence and legacy branches stay neutral', () => {
  const guards = [{ review: 'approve' }]
  const facts = [view({ kind: 'review', card: 5, round: 3, at: 'sha-a', verdict: 'approve', by: 'seat-judge' })]
  const context = judged([A], facts)
  const clear = { blockers: 0, pending: false, unreadable: false }
  const waits = [
    readyGuard(guards, context, null),
    readyGuard(guards, context, { ...clear, unreadable: true }),
    readyGuard(guards, context, { ...clear, pending: true }),
    readyGuard(guards, context, { ...clear, blockers: 2 }),
    readyGuard(guards, judged([A, B], facts), { ...clear, blockers: 3, byCheckout: { [B.checkout.cwd]: 1 } }),
  ]
  assert.deepEqual(new Set(waits.flatMap(result => result.state === 'waiting' ? [result.reason] : [])),
    new Set(FINDINGS_WAITS.map(wait => typeof wait === 'string' ? wait : wait(2))))
  for (const result of waits) {
    assert.equal(result.state, 'waiting')
    if (result.state !== 'waiting') continue
    assert.equal(isFindingsWait(result.reason), true, result.reason)
    assert.equal(isFindingsWait(`Rule after-review: ${result.reason}`), true, result.reason)
  }
  for (const result of [
    readyGuard([], context, { ...clear, unreadable: true, pending: true, blockers: 2 }),
    readyGuard(guards, context),
    readyGuard(guards, context, clear),
    readyGuard(guards, judged([A, B], facts), { ...clear, blockers: 1, byCheckout: { [B.checkout.cwd]: 1 } }),
    ...[{ review: 'approve' }, { check: 'pnpm verify' }, { ci: 'green' as const }, { pr: 'merged' as const }, { diff: true as const }].map(guard => readyGuard([guard], judged([A], []), clear)),
  ]) assert.equal(isFindingsWait(result.state === 'waiting' ? result.reason : null), false)
})

test('plain legacy flow unchanged', async (t) => {
  // A rule with no evidence guards is no ready gate: findings never hold it.
  assert.equal(readyGuard([], judged([A], []), { blockers: 5, pending: true, unreadable: false }).state, 'matched')
  // Without the ledger's say — a run saved before it — the guard is the phase-6 guard, verdict for verdict.
  const facts = [view({ kind: 'review', card: 5, round: 3, at: 'sha-a', verdict: 'approve', by: 'seat-judge' })]
  assert.deepEqual(readyGuard([{ review: 'approve' }], judged([A], facts)), evidenceGuard([{ review: 'approve' }], judged([A], facts)))
  // A run saved before findings bookkeeping keeps no budget: it goes past three rounds with no stop, and its file is not rewritten into a new shape.
  const rig = await goalRig(t)
  const LOOP = `
version: 2
name: A long relay
roles:
  one: { kind: agent, uses: writer }
seed: { role: one, title: Step }
rules:
  - { id: again, on: one, when: { every: [done] }, then: { role: one, title: Step again } }
`
  const run = await rig.start(LOOP, [agent('writer', ['done'])])
  await rig.flows.flush()
  // As a run saved before this phase: its file carries no findings bookkeeping.
  const stored = rig.executions.stored(run.id)!
  const { findings: _findings, ...legacy } = stored
  await rig.files.save(legacy as typeof stored)
  const restarted = await rig.restart()
  assert.equal(restarted.executions.stored(run.id)?.findings, undefined, 'read back as it was written: no coercion')
  await restarted.flows.resume()
  await restarted.flows.flush()
  for (let step = 1; step <= 4; step += 1) {
    const open = rig.board(run.goal).intents.find((one) => one.state === 'claimed')!
    const seat = [...rig.seats.values()].find((one) => one.session.sessionId === open.claim?.sessionId)!
    await rig.team.complete(open.id, { outcome: 'done' }, rig.sessionOf(String(seat.id)))
    await rig.flows.flush()
  }
  const after = rig.executions.stored(run.id)!
  assert.equal(after.state, 'running', 'no budget stopped it')
  assert.equal(after.rounds.length, 5, 'five rounds, past a three-round default it never had')
  assert.equal(after.findings, undefined)
})

test('a selected review subject excludes only readable blockers on the other current subjects', () => {
  const facts = [view({ kind: 'review', card: 5, round: 3, at: A.at })]
  const context = judged([A, B], facts)
  const gate = { blockers: 2, byCheckout: { [B.checkout.cwd]: 2 }, pending: false, unreadable: false }
  assert.equal(readyGuard([{ review: 'picked' }], context, gate).state, 'matched')
  assert.deepEqual(readyGuard([{ review: 'picked' }], context, { ...gate, blockers: 3 }), { state: 'waiting', reason: WAITING_FINDINGS(1) }, 'picked, carried, or damaged blockers stay in the total')
  assert.deepEqual(readyGuard([{ review: 'picked' }], context, { ...gate, unreadable: true }), { state: 'waiting', reason: WAITING_LEDGER })
  assert.deepEqual(readyGuard([{ review: 'picked' }], context, { ...gate, pending: true }), { state: 'waiting', reason: WAITING_EXCEPTION })
  assert.deepEqual(readyGuard([{ review: 'picked' }], judged([B], []), gate), { state: 'waiting', reason: WAITING_FINDINGS(2) }, 'no selected subject means no exemption')
  assert.deepEqual(readyGuard([{ check: 'pnpm verify' }], context, gate), { state: 'waiting', reason: WAITING_FINDINGS(2) }, 'an ordinary guard still counts every blocker')
  assert.deepEqual(readyGuard([{ review: 'picked' }], judged([A], facts), { ...gate, byCheckout: { [A.checkout.cwd]: 2 } }), { state: 'waiting', reason: WAITING_FINDINGS(2) }, 'a single-subject review still blocks')
})

test('a selected review also excludes a known unselected checkout that became dirty', () => {
  const facts = [view({ kind: 'review', card: 5, round: 3, at: A.at })]
  const dirty = { card: B.card, why: 'its checkout has changes that are not committed', checkout: B.checkout }
  const context = judged([A], facts, { unsettled: [dirty] })
  const gate = { blockers: 1, byCheckout: { [B.checkout.cwd]: 1 }, pending: false, unreadable: false }
  assert.equal(readyGuard([{ review: 'picked' }], context, gate).state, 'matched')
})

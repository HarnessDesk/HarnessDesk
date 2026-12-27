import assert from 'node:assert/strict'
import { it } from 'node:test'
import { withWriteReviewCheck, type FlowExecution } from '@harnessdesk/protocol'
import { reviewRound, roundWords } from '../../src/views/review-round.js'
import { runTimeline } from '../../src/views/run-timeline.js'

/** Write and review: fixer, reviewer, back to the fixer, and a person after an approve. */
const writeAndReview = (): FlowExecution => ({
  version: 2, id: 'run', goal: 'team', state: 'running', reason: null, legacyRun: null, operations: [],
  rounds: ['fixer', 'reviewer', 'fixer', 'reviewer', 'referee'].map((role, i) => ({ n: i + 1, role, cards: [i + 1], seats: [], evidence: [], state: i === 4 ? 'running' : 'closed', cause: 'rule' })),
  findings: { budget: { rounds: 7, withoutProgress: 2 }, closedRounds: [1, 2, 3, 4], idleRounds: 0 },
  document: { format: 'agents', flow: { version: 2, name: 'Write and review', inputs: [], roles: [
    { id: 'fixer', kind: 'agent', uses: ['implementer'], seats: [], isolate: false, grant: 'edit', independentOf: [] },
    { id: 'reviewer', kind: 'agent', uses: ['code-reviewer'], seats: [], isolate: false, grant: 'read', independentOf: ['fixer'] },
    { id: 'referee', kind: 'person', outcomes: ['merged', 'dropped'] },
  ], rules: [
    { id: 'review-it', on: 'fixer', then: { role: 'reviewer', title: 'Review' } },
    { id: 'fix-again', on: 'reviewer', when: { any: ['request-changes'] }, then: { role: 'fixer', title: 'Fix' } },
    { id: 'hand-over', on: 'reviewer', when: { every: ['approve'] }, then: { role: 'referee', title: 'Approve' } },
  ], seed: { role: 'fixer', title: 'Write' }, messaging: 'board-only', wait: 1 } },
} as unknown as FlowExecution)

it('counts a write and its review as one round on every surface that says Round', () => {
  const execution = writeAndReview()
  // The Run card's "Round 2 of 3", and each step named by the round it belongs to.
  assert.deepEqual(reviewRound(execution, null), { now: 2, of: 3 })
  assert.deepEqual([1, 2, 3, 4, 5].map(n => roundWords(execution, n)), ['Round 1', 'Round 1', 'Round 2', 'Round 2', 'Round 2'])
  const titles = runTimeline({ execution, cards: [] }).rows.filter(row => row.kind === 'round').map(row => row.title)
  assert.deepEqual(titles, ['Round 1 · fixer', 'Round 1 · reviewer', 'Round 2 · fixer', 'Round 2 · reviewer', 'Round 2 · referee'])
})

it('keeps the agreed review limit when a failed check sends work back early', () => {
  const original = writeAndReview()
  assert.equal(original.document.format, 'agents')
  const flow = withWriteReviewCheck({ ...original.document.flow, budget: { rounds: 7, withoutProgress: 2 } }, 'pnpm test')
  const execution = {
    ...original,
    document: { ...original.document, flow },
    findings: { ...original.findings!, budget: flow.budget! },
    rounds: ['fixer', 'verify', 'fixer', 'verify', 'reviewer', 'referee'].map((role, index) => ({
      ...original.rounds[0]!, n: index + 1, role,
    })),
  }
  assert.deepEqual(reviewRound(execution, null), { now: 2, of: 3 })
  assert.deepEqual(execution.rounds.map(round => roundWords(execution, round.n)),
    ['Round 1', 'Round 1', 'Round 2', 'Round 2', 'Round 2', 'Round 2'])
})

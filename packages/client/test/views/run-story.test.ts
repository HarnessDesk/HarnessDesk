import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { endedOnPersonAnswer, type FlowExecution } from '@harnessdesk/protocol'
import { runNeedsAttention } from '../../src/views/run-attention.js'
import { runStory, stepsNotReached } from '../../src/views/run-story.js'

/** The Alignment Flow's shape: propose, a person aligns, then build. */
const alignment = (patch: Partial<FlowExecution> = {}): FlowExecution => ({
  version: 2, id: 'run', goal: 'team', state: 'running', reason: null, legacyRun: null, operations: [],
  rounds: [{ n: 1, role: 'propose', cards: [1], seats: ['analyst'], evidence: [], state: 'running', cause: 'seed' }],
  document: { format: 'agents', flow: { version: 2, name: 'Alignment', inputs: [], roles: [
    { id: 'propose', kind: 'agent', uses: ['requirements-analyst'], seats: [], isolate: false, grant: 'read', independentOf: [] },
    { id: 'align', kind: 'person', outcomes: ['agreed', 'disagree'] },
    { id: 'build', kind: 'agent', uses: ['implementer'], seats: [], isolate: false, grant: 'edit', independentOf: [] },
  ], rules: [], seed: { role: 'propose', title: 'Plan' }, messaging: 'board-only', wait: 1 } }, ...patch,
} as FlowExecution)

describe('runStory', () => {
  it('tells an outcome no rule routes as the step that answered, the steps not reached, and what to do', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'disagree' },
      reason: '"Plan" (#1) answered disagree; no rule continues from it, so this waits for you',
      rounds: [{ ...alignment().rounds[0]!, state: 'closed' }] })
    assert.deepEqual(stepsNotReached(execution), ['align', 'build'])
    assert.deepEqual(runStory({ execution }), { state: 'needs-you', from: 'run', title: 'Propose answered disagree',
      detail: 'Nothing in Alignment follows “disagree”, so Align and Build were not reached. Run again with a changed task, or decide the task yourself on the Board.' })
  })
  it('tells a person’s own answer that ended the Run as their decision, not as a question still waiting', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 2, outcome: 'disagree' },
      rounds: [{ ...alignment().rounds[0]!, state: 'closed' }, { n: 2, role: 'align', cards: [2], seats: [], evidence: [], state: 'closed', cause: 'rule' }] as FlowExecution['rounds'] })
    assert.equal(endedOnPersonAnswer(execution), true)
    assert.deepEqual(runStory({ execution }), { state: 'stopped', from: 'run', title: 'You answered disagree',
      detail: 'The Run stopped at your answer on Align, so Build was not reached. Wrap the Team, or Run again with a changed task.' })
    assert.equal(runNeedsAttention(execution, false), false)
    assert.equal(endedOnPersonAnswer(alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'disagree' } })), false)
  })
  it('puts the Run’s own ending before a review publication refusal', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'disagree' } })
    const story = runStory({ execution, publication: { label: 'Not posted', tone: 'warning', needsYou: true },
      findingReason: 'This review round closed without a recorded review.' })
    assert.equal(story.title, 'Propose answered disagree')
  })
  it('says working, settled, stopped and budget endings in one place', () => {
    assert.equal(runStory({ execution: alignment() }).state, 'working')
    assert.deepEqual(runStory({ execution: alignment({ state: 'settled', end: { kind: 'complete' } }) }), { state: 'done', from: 'run', title: 'Settled', detail: 'Nothing waits.' })
    assert.deepEqual(runStory({ execution: alignment({ state: 'stopped', end: { kind: 'stopped', by: 'person' } }) }), { state: 'stopped', from: 'run', title: 'Stopped by you', detail: null })
    assert.deepEqual(runStory({ execution: alignment({ state: 'stalled', end: { kind: 'budget', which: 'rounds', used: 3 }, reason: 'Rule x: Three rounds used.' }),
      reasonWords: text => text.replace(/^Rule x: /, '') }), { state: 'needs-you', from: 'run', title: 'Round budget reached', detail: 'Three rounds used.' })
    assert.equal(runStory({ execution: alignment({ state: 'settled', end: { kind: 'complete' } }), publication: { label: 'Not posted', tone: 'warning', needsYou: true }, findingReason: 'Post it.' }).title, 'Not posted')
  })
})

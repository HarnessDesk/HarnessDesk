import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { endedOnPersonAnswer, type FlowExecution } from '@harnessdesk/protocol'
import { runNeedsAttention } from '../../src/views/run-attention.js'
import { runStory, stepsNotReached } from '../../src/views/run-story.js'
import { ownStopReason, runStopper, stoppedLine, stoppedWords } from '../../src/views/run-stopper.js'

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
  it('offers actions available when an unrouted answer ends a Flow with a fixed task', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'no-pr' },
      reason: 'No new changes were committed.', rounds: [{ ...alignment().rounds[0]!, state: 'closed' }] })
    assert.match(runStory({ execution }).detail ?? '', /Run again from the first step, or decide the task yourself on the Board/)
  })
  it('tells an outcome no rule routes as the step that answered, the steps not reached, and what to do', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'disagree' },
      reason: '"Plan" (#1) answered disagree; no rule continues from it, so this waits for you',
      rounds: [{ ...alignment().rounds[0]!, state: 'closed' }] })
    assert.deepEqual(stepsNotReached(execution), ['align', 'build'])
    assert.deepEqual(runStory({ execution }), { state: 'needs-you', from: 'run', title: 'Propose answered disagree',
      detail: 'Nothing in Alignment follows “disagree”, so Align and Build were not reached. Run again from the first step, or decide the task yourself on the Board.' })
  })
  it('tells a person’s own answer that ended the Run as their decision, not as a question still waiting', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 2, outcome: 'disagree' },
      rounds: [{ ...alignment().rounds[0]!, state: 'closed' }, { n: 2, role: 'align', cards: [2], seats: [], evidence: [], state: 'closed', cause: 'rule' }] as FlowExecution['rounds'] })
    assert.equal(endedOnPersonAnswer(execution), true)
    assert.deepEqual(runStory({ execution }), { state: 'stopped', from: 'run', title: 'You answered disagree',
      detail: 'The Run stopped at your answer on Align, so Build was not reached. Wrap the Team, or Run again from the first step.' })
    // An approval that merged nothing is told as the approval it was, though `merged` is what is recorded.
    const merged = { ...execution, end: { kind: 'unrouted', card: 2, outcome: 'merged' } } as FlowExecution
    const answer = (receipt: object) => runStory({ execution: merged, cards: [{ id: 2, role: 'align', title: 'Approve', state: 'done', outcome: 'merged', handoff: JSON.stringify({ comparisonMerge: receipt }) }] }).title
    assert.equal(answer({ already: true }), 'You answered approved')
    assert.equal(answer({}), 'You answered approved')
    assert.equal(runNeedsAttention(execution, false), false)
    assert.equal(endedOnPersonAnswer(alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'disagree' } })), false)
  })
  it('puts the Run’s own ending before a review publication refusal', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'disagree' } })
    const story = runStory({ execution, publication: { label: 'Not posted', tone: 'warning', needsYou: true },
      findingReason: 'This review round closed without a recorded review.' })
    assert.equal(story.title, 'Propose answered disagree')
  })
  it('says who stopped a Run once, whoever it was, and keeps a reason that says more', () => {
    const ends: readonly (readonly [NonNullable<FlowExecution['end']>, string, string])[] = [
      [{ kind: 'stopped', by: 'person' }, 'You stopped this Run. No further step starts.', 'Stopped by you'],
      [{ kind: 'stopped', by: 'person', via: { via: 'cli', client: 'harnessdesk@1.0.0' } }, 'the person stopped this flow', 'Stopped by you · From the command line'],
      [{ kind: 'stopped', by: 'person', via: { via: 'mcp', client: 'Example assistant@2.1.0' } }, 'An assistant stopped this Run.', 'Stopped by an assistant · Example assistant'],
      [{ kind: 'stopped', by: 'person', via: { via: 'lead' } }, 'The Lead stopped this Run', 'Stopped by the Lead'],
      [{ kind: 'stopped', by: 'desk' }, 'The desk stopped this Run. Its cards and findings are kept.', 'Stopped by the desk'],
    ]
    for (const [end, plain, said] of ends) {
      const stopper = runStopper(end)!
      assert.equal(stoppedWords(stopper, plain), said)
      assert.equal(stoppedWords(stopper, null), said)
      assert.equal(stoppedWords(stopper, 'Not needed now'), `Not needed now · ${stoppedLine(stopper)}`)
      assert.equal(runStory({ execution: alignment({ state: 'stopped', end, reason: plain }) }).detail, null)
    }
    // Only the whole sentence says nothing more: what a person wrote after it stays.
    assert.equal(ownStopReason('You stopped this Run because the branch is wrong.'), 'You stopped this Run because the branch is wrong.')
  })
  it('says working, settled, stopped and budget endings in one place', () => {
    assert.equal(runStory({ execution: alignment() }).state, 'working')
    assert.deepEqual(runStory({ execution: alignment({ state: 'settled', end: { kind: 'complete' } }) }), { state: 'done', from: 'run', title: 'Settled', detail: 'Nothing waits.' })
    assert.deepEqual(runStory({ execution: alignment({ state: 'stopped', end: { kind: 'stopped', by: 'person' } }) }), { state: 'stopped', from: 'run', title: 'Stopped by you', detail: null })
    // Somebody else's stop is named as theirs, and its reason is news to the person (#2902).
    const by = (end: FlowExecution['end']) => { const { title, detail } = runStory({ execution: alignment({ state: 'stopped', end, reason: 'Not needed now' }) }); return [title, detail, stoppedLine(runStopper(end)!)] }
    assert.deepEqual(by({ kind: 'stopped', by: 'person', via: { via: 'mcp', client: 'Example assistant@2.1.0' } }), ['Stopped by an assistant', 'Not needed now', 'By an assistant · Example assistant'])
    assert.deepEqual(by({ kind: 'stopped', by: 'person', via: { via: 'lead' } }), ['Stopped by the Lead', 'Not needed now', 'By the Lead'])
    assert.deepEqual(by({ kind: 'stopped', by: 'person', via: { via: 'cli', client: 'harnessdesk@1.0.0' } }), ['Stopped by you', null, 'By you · From the command line'])
    assert.deepEqual(by({ kind: 'stopped', by: 'person', via: { via: 'phone', client: 'device-1', name: 'Jane’s phone' } }), ['Stopped by you', null, 'By you · From a phone'])
    assert.deepEqual(by({ kind: 'stopped', by: 'desk' }), ['Stopped by the desk', 'Not needed now', 'By the desk'])
    assert.deepEqual(runStory({ execution: alignment({ state: 'stalled', end: { kind: 'budget', which: 'rounds', used: 3 }, reason: 'Rule x: Three rounds used.' }),
      reasonWords: text => text.replace(/^Rule x: /, '') }), { state: 'needs-you', from: 'run', title: 'Round budget reached', detail: 'Three rounds used.' })
    assert.equal(runStory({ execution: alignment({ state: 'settled', end: { kind: 'complete' } }), publication: { label: 'Not posted', tone: 'warning', needsYou: true }, findingReason: 'Post it.' }).title, 'Not posted')
  })
})

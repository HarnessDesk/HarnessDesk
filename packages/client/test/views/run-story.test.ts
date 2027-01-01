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
  it('tells an answer no rule routes as a plain sentence naming the step, and keeps the host’s record for Details', () => {
    const execution = alignment({ state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'disagree' },
      reason: '"Plan" (#1) answered disagree; no rule continues from it, so this waits for you',
      rounds: [{ ...alignment().rounds[0]!, state: 'closed' }] })
    assert.deepEqual(stepsNotReached(execution), ['align', 'build'])
    assert.deepEqual(runStory({ execution }), { state: 'needs-you', from: 'run',
      title: 'The Propose step answered “disagree”, and the Flow has no next step for that answer.',
      detail: 'Run again from the first step, or decide the task yourself on the Board.',
      unrouted: { status: 'No next step', output: null, record: '"Plan" (#1) answered disagree; no rule continues from it, so this waits for you' } })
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
    assert.equal(story.title, 'The Propose step answered “disagree”, and the Flow has no next step for that answer.')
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

/** Write, check, review: the Flow whose stops a person is told about. */
const writeFlow = (patch: Partial<FlowExecution> = {}): FlowExecution => ({
  version: 2, id: 'run', goal: 'team', state: 'settled', reason: null, legacyRun: null, operations: [],
  rounds: [], document: { format: 'agents', flow: { version: 2, name: 'Write, test and review', inputs: [], roles: [
    { id: 'write', kind: 'agent', uses: ['implementer'], seats: [], isolate: true, independentOf: [], grant: 'edit' },
    { id: 'check', kind: 'check', check: { run: 'pnpm test', timeout: 60, exits: { 0: 'pass' }, otherwise: 'fail' } },
    { id: 'review', kind: 'agent', uses: ['code-reviewer'], seats: [], isolate: false, independentOf: ['write'], grant: 'read' },
    { id: 'merge', kind: 'person', outcomes: ['merged', 'dropped'] },
  ], rules: [{ id: 'check-work', on: 'write', when: { every: ['committed'], evidence: [{ diff: true }] }, then: { role: 'check', title: 'Check' } }],
  seed: { role: 'write', title: 'Write' }, messaging: 'board-only', wait: 1 } }, ...patch,
} as unknown as FlowExecution)

/** `writeFlow` with its check step's exit words, or its rules, as another Flow file would write them. */
const flowWith = (patch: { exits?: Record<string, string>; otherwise?: string; rules?: readonly unknown[] }): FlowExecution['document'] => {
  const own = writeFlow().document.flow
  return { format: 'agents', flow: { ...own, ...(patch.rules ? { rules: patch.rules } : {}),
    roles: own.roles.map(role => role.id === 'check' ? { ...role, check: { run: 'x', timeout: 60, exits: patch.exits ?? { 0: 'pass' }, otherwise: patch.otherwise ?? 'fail' } } : role) } } as unknown as FlowExecution['document']
}

const round = (n: number, role: string, card: number, cause = 'seed') =>
  ({ n, role, cards: [card], seats: [], evidence: [], state: 'closed', cause }) as FlowExecution['rounds'][number]

describe('a check that failed', () => {
  const failed = (handoff: string | null, outcome = 'fail') => runStory({
    execution: writeFlow({ rounds: [round(1, 'write', 1), round(2, 'check', 2, 'after:1:check-work')],
      end: { kind: 'unrouted', card: 2, outcome },
      reason: `"Check the committed change" (#2) answered ${outcome}; no rule continues from it, so this waits for you` }),
    cards: [{ id: 2, role: 'check', title: 'Check the committed change', state: 'done', outcome, handoff }],
  })
  const printed = (...lines: string[]) => `Check output:\n${lines.join('\n')}`
  const next = 'Run again from the first step, or decide the task yourself on the Board.'

  it('says so with the line of its output that names what failed, and keeps the whole output to be shown', () => {
    const story = failed(printed('\u001b[31m✖ the build server is reachable\u001b[39m (12.5ms)', 'ℹ tests 1', 'ℹ fail 1', '✖ failing tests:', '  AssertionError: no route'))
    assert.equal(story.title, 'The check failed: ✖ the build server is reachable')
    assert.equal(story.detail, next)
    assert.deepEqual(story.unrouted, { status: 'Check failed',
      output: '✖ the build server is reachable (12.5ms)\nℹ tests 1\nℹ fail 1\n✖ failing tests:\n  AssertionError: no route',
      record: '"Check the committed change" (#2) answered fail; no rule continues from it, so this waits for you' })
  })
  it('says only that it failed when it printed nothing', () => {
    for (const handoff of [null, printed(''), printed('   ', '----')]) {
      assert.equal(failed(handoff).title, 'The check failed.')
    }
    assert.equal(failed(null).unrouted?.output, null)
  })
  it('takes a line that reads as the failure, and otherwise the last one said', () => {
    const line = (...lines: string[]) => failed(printed(...lines)).title
    assert.equal(line('Compiling 40 files', 'src/a.ts(3,1): error TS2304: Cannot find name x', 'Done in 2s'), 'The check failed: src/a.ts(3,1): error TS2304: Cannot find name x')
    assert.equal(line('✔ reports an error when offline', 'not ok 2 - saves the file', '# fail 1'), 'The check failed: not ok 2 - saves the file')
    assert.equal(line('looking', 'port 4000 is taken', ' ELIFECYCLE  Command failed with exit code 1.'), 'The check failed: port 4000 is taken')
  })
  it('cuts a long line and cleans what a command printed', () => {
    const title = failed(printed(`✖ ${'x'.repeat(400)}`)).title
    assert.ok(title.length <= 'The check failed: '.length + 120, String(title.length))
    assert.ok(title.endsWith('…'), title)
    const hostile = failed(printed('✖ safe\u202e txt\u0007\u001b]0;title\u0007 done\u0000'))
    assert.equal(hostile.title, 'The check failed: ✖ safe txt done')
    assert.equal(hostile.unrouted?.output, '✖ safe txt done')
  })
  it('reads the Flow’s own word for a failed command as a failure, and a word of a command that passed as an answer', () => {
    const own = writeFlow().document.flow
    const flow = { ...own, roles: own.roles.map(role => role.id === 'check' ? { ...role, check: { run: 'x', timeout: 60, exits: { 0: 'no-pr' }, otherwise: 'red' } } : role) }
    const at = (outcome: string, handoff: string | null) => runStory({
      execution: writeFlow({ document: { format: 'agents', flow } as unknown as FlowExecution['document'], rounds: [round(1, 'check', 2)], end: { kind: 'unrouted', card: 2, outcome } }),
      cards: [{ id: 2, role: 'check', title: 'Check', state: 'done', outcome, handoff }],
    }).title
    assert.equal(at('red', printed('✖ nope')), 'The check failed: ✖ nope')
    assert.equal(at('no-pr', null), 'The Check step answered “no-pr”, and the Flow has no next step for that answer.')
  })
})

describe('a writer that said it was done and changed nothing', () => {
  const nothing = 'check-work did not apply: card #7\'s checkout has no committed change since its step began, so there is no diff'
  const reason = `"Answer the review" (#7) answered committed; no rule continues from it, so this waits for you — ${nothing}`
  const at = (rounds: FlowExecution['rounds'], reviewed: string) => runStory({
    execution: writeFlow({ rounds, end: { kind: 'unrouted', card: 7, outcome: 'committed' }, reason }),
    cards: [{ id: 3, role: 'review', title: 'Review', state: 'done', outcome: reviewed }, { id: 7, role: 'write', title: 'Answer the review', state: 'done', outcome: 'committed' }],
  })

  it('says so, and that the review’s request is still open', () => {
    const story = at([round(1, 'write', 1), round(2, 'review', 3), round(3, 'write', 7, 'after:2:repair-work')], 'request-changes')
    assert.equal(story.title, 'The writer said it was done but changed nothing. The review’s request is still open.')
    assert.equal(story.detail, 'Run again from the first step, or decide the task yourself on the Board.')
    assert.deepEqual(story.unrouted, { status: 'Nothing changed', output: null, record: reason })
  })
  it('claims no open request where no review asked for one', () => {
    const plain = 'The writer said it was done but changed nothing.'
    assert.equal(at([round(1, 'write', 7)], 'approve').title, plain)
    assert.equal(at([round(1, 'merge', 3), round(2, 'write', 7, 'after:1:review-again')], 'request-changes').title, plain)
    assert.equal(at([round(1, 'review', 3), round(2, 'write', 7, 'after:1:next')], 'approve').title, plain)
  })
})

describe('the line a failed check is told by', () => {
  type Ran = { exit: number | null; timedOut: boolean }
  const story = (handoff: string | null, more: { outcome?: string; document?: FlowExecution['document']; ran?: Ran } = {}) => {
    const outcome = more.outcome ?? 'fail'
    return runStory({
      execution: writeFlow({ ...(more.document ? { document: more.document } : {}), rounds: [round(1, 'check', 2)], end: { kind: 'unrouted', card: 2, outcome },
        operations: more.ran ? [{ key: 'check:1:0', kind: 'check', state: 'finished', card: 2, seat: null, ...more.ran }] : [] }),
      cards: [{ id: 2, role: 'check', title: 'Check', state: 'done', outcome, handoff }],
    })
  }
  const printed = (...lines: string[]) => `Check output:\n${lines.join('\n')}`
  const title = (...lines: string[]) => story(printed(...lines)).title

  it('quotes npm’s own lines when nothing else was said', () => {
    assert.equal(title('npm error Missing script: "check"', 'npm error', 'npm error To see a list of scripts, run:', 'npm error   npm run',
      'npm error A complete log of this run can be found in: /home/dev/.npm/_logs/a.log'), 'The check failed: npm error Missing script: "check"')
    assert.equal(title('npm error code 1', 'npm error path /home/dev/app', 'npm error command failed'), 'The check failed: npm error command failed')
    assert.equal(title('boom: the port is taken', 'npm error Lifecycle script `test` failed with error:'), 'The check failed: boom: the port is taken')
  })
  it('does not quote a line that says something passed', () => {
    for (const passed of ['PASS src/error-boundary.test.ts', 'test parse_error ... ok', 'tests/test_error.py::test_error PASSED [ 50%]', '--- PASS: TestErrorPath (0.00s)', '✓ reports a failure']) {
      assert.equal(title(passed, 'exit status 2'), 'The check failed: exit status 2', passed)
      assert.equal(title(passed), 'The check failed.', passed)
    }
  })
  it('knows a test runner’s own marks, and steps over its headings', () => {
    assert.equal(title('Tests: 1 failed', '  ✕ adds numbers (3 ms)'), 'The check failed: ✕ adds numbers')
    assert.equal(title('=================================== FAILURES ===================================', '___________________________ test_total ___________________________', 'E   assert 1 == 2', 'FAILED tests/t.py::test_total - assert 1 == 2'),
      'The check failed: FAILED tests/t.py::test_total - assert 1 == 2')
    assert.equal(title('failures:', 'test cart::total ... FAILED'), 'The check failed: test cart::total ... FAILED')
    assert.equal(title('looking for errors', ' FAIL  src/cart.test.ts > adds tax'), 'The check failed: FAIL src/cart.test.ts > adds tax')
  })
  it('never skips a line a test runner marked as failed, whatever words are in its name', () => {
    for (const marked of ['✖ shows no error for a valid address', '✕ returns PASSED for a match', 'not ok 2 - reports 0 failures', '--- FAIL: TestNoError']) {
      assert.equal(title('looking', marked, 'exit status 1'), `The check failed: ${marked}`, marked)
    }
    assert.equal(title('tests/a.py::test_no_errors FAILED [ 50%]', 'boom'), 'The check failed: tests/a.py::test_no_errors FAILED [ 50%]')
  })
  it('says it ran past its time, whatever it printed before', () => {
    assert.equal(title('expected 3 attempts', '✖ slow', 'It ran past 600s and was stopped.'), 'The check failed: It ran past 600s and was stopped.')
  })
  it('never quotes the first line of an output only the end of which was kept', () => {
    const marked = story('Check output, its end only:\nrror: half a line\nboom: no route')
    assert.equal(marked.title, 'The check failed: boom: no route')
    assert.equal(marked.unrouted?.output, 'rror: half a line\nboom: no route')
    assert.equal(marked.unrouted?.outputCut, true)
    assert.equal(story(printed('boom: no route')).unrouted?.outputCut, undefined)
    assert.equal(story('Check output, its end only:\nrror: the whole of one long line').title, 'The check failed.')
    // A card written before the desk marked it: an output as long as the desk keeps.
    assert.equal(story(printed('rror: half a line', 'boom: route not found', 'x '.repeat(1_980))).title, 'The check failed: boom: route not found')
  })
  const answered = (word: string) => `The Check step answered “${word}”, and the Flow has no next step for that answer.`
  const boom = printed('boom: no route')
  const ran = (exit: number | null, timedOut = false): Ran => ({ exit, timedOut })

  it('says failed for fail, failed, the Flow’s otherwise word and a time limit, and names any other answer', () => {
    assert.equal(story(boom, { ran: ran(1) }).title, 'The check failed: boom: no route')
    assert.equal(story(null, { outcome: 'failed', document: flowWith({ exits: { 0: 'pass', 1: 'failed' } }), ran: ran(1) }).title, 'The check failed.')
    assert.equal(story(boom, { outcome: 'red', document: flowWith({ otherwise: 'red' }), ran: ran(2) }).title, 'The check failed: boom: no route')
    const listed = story(boom, { outcome: 'retry', document: flowWith({ exits: { 0: 'pass', 1: 'retry' } }), ran: ran(1) })
    assert.equal(listed.title, answered('retry'))
    assert.equal(listed.unrouted?.status, 'No next step')
    assert.equal(listed.unrouted?.output, 'boom: no route')
    const timed = story(printed('It ran past 5s and was stopped.'), { outcome: 'slow', document: flowWith({ exits: { 0: 'pass', null: 'slow' } }), ran: ran(null, true) })
    assert.equal(timed.title, 'The check failed: It ran past 5s and was stopped.')
  })
  it('never calls a command that exited 0 failed', () => {
    for (const document of [flowWith({ exits: { 0: 'fail' }, otherwise: 'pass' }), flowWith({ exits: {}, otherwise: 'fail' })]) {
      assert.equal(story(null, { document, ran: ran(0) }).title, answered('fail'))
    }
    assert.equal(story(null, { outcome: 'pass', document: flowWith({ exits: {}, otherwise: 'pass' }), ran: ran(0) }).title, answered('pass'))
  })
  it('reads a Run with no record of how its command ended from the words and the output kept', () => {
    assert.equal(story(boom).title, 'The check failed: boom: no route')
    assert.equal(story(null).title, 'The check failed.')
    assert.equal(story(null, { document: flowWith({ exits: { 0: 'fail' }, otherwise: 'pass' }) }).title, answered('fail'))
    assert.equal(story(boom, { outcome: 'retry', document: flowWith({ exits: { 0: 'pass', 1: 'retry' } }) }).title, answered('retry'))
  })
})

describe('which writer changed nothing', () => {
  const nothing = (card: number) => `check-work did not apply: card #${card}'s checkout has no committed change since its step began, so there is no diff`
  const at = (over: { cards?: number[]; outcome?: string; why?: string; rules?: readonly unknown[] }) => {
    const outcome = over.outcome ?? 'committed'
    const cards = over.cards ?? [7]
    return runStory({
      execution: writeFlow({ ...(over.rules ? { document: flowWith({ rules: over.rules }) } : {}),
        rounds: [{ ...round(1, 'write', cards[0]!), cards }], end: { kind: 'unrouted', card: 7, outcome },
        reason: `"Write" (#7) answered ${outcome}; no rule continues from it, so this waits for you — ${over.why ?? nothing(7)}` }),
      cards: cards.map(id => ({ id, role: 'write', title: 'Write', state: 'done' as const, outcome })),
    }).title
  }
  const generic = (word: string) => `The Write step answered “${word}”, and the Flow has no next step for that answer.`

  it('says it was done only where a rule names that answer', () => {
    const any = [{ id: 'check-work', on: 'write', when: { evidence: [{ diff: true }] }, then: { role: 'check', title: 'Check' } }]
    assert.equal(at({ rules: any, outcome: 'blocked' }), generic('blocked'))
    assert.equal(at({ outcome: 'blocked' }), generic('blocked'))
    assert.equal(at({ why: 'another-rule did not apply: card #7\'s checkout has no committed change since its step began, so there is no diff' }), generic('committed'))
  })
  it('speaks of one writer where the step had several, and of none where the card named is not this step’s', () => {
    assert.equal(at({ cards: [6, 7] }), 'One writer said it was done but changed nothing.')
    assert.equal(at({ why: nothing(3) }), generic('committed'))
  })
})

describe('a title with a dash in it', () => {
  const nothing = 'check-work did not apply: card #7\'s checkout has no committed change since its step began, so there is no diff'
  const at = (end: FlowExecution['end'], reason: string) => runStory({
    execution: writeFlow({ rounds: [round(1, 'write', 7)], end, reason }),
    cards: [{ id: 7, role: 'write', title: 'Tidy — the cart', state: 'done', outcome: 'committed' }],
  }).title
  const said = 'The writer said it was done but changed nothing.'

  it('goes by what the host recorded of the writer', () => {
    assert.equal(at({ kind: 'unrouted', card: 7, outcome: 'committed', unchanged: true }, '"Tidy — the cart" (#7) answered committed'), said)
  })
  it('reads an older Run’s reason from the host’s own words on, past any title', () => {
    const end = { kind: 'unrouted', card: 7, outcome: 'committed' } as const
    assert.equal(at(end, `"Tidy — the cart" (#7) answered committed; no rule continues from it, so this waits for you — ${nothing}`), said)
    assert.match(at(end, `"Tidy — ${nothing}" (#7) answered committed; no rule continues from it, so this waits for you`), /no next step/)
  })
})

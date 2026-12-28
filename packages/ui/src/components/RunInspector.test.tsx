import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { mergeReviewFixture, runFixture } from '../preview/run-view-fixture'
import { shapeFixture } from '../preview/run-shapes-fixture'
import { RunInspector, type RunInspectorProps } from './RunInspector'
import { RunSteps } from './RunSteps'
import { runTimeline } from '../lib/run-timeline'
import type { Evidence, FindingRunState, FlowCheckAttempt, Freshness } from '@harnessdesk/protocol'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const render = (props: Partial<RunInspectorProps> = {}) => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const fixture = runFixture('person')
  act(() => root.render(<RunInspector input={fixture} selectedRow={null} seats={[]} {...props} />))
  return { container, root, close: () => act(() => root.unmount()) }
}
it('reads the stopped card state in its header and keeps Abandon as a board release', async () => {
  const fixture = runFixture('running')
  const input = { ...fixture, execution: { ...fixture.execution, state: 'stopped' as const, endedAt: Date.now() } }
  const onAbandon = vi.fn(async () => {})
  const view = render({ input, selectedRow: 'card-4-4', onAbandon })
  try {
    expect(view.container.textContent).toContain('Stopped')
    const abandon = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Abandon card…')!
    expect(abandon.title).toBe('Releases this card on the board; no further step starts.')
    act(() => abandon.click())
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(one => one.textContent === 'Abandon card')!
    await act(async () => confirm.click())
    expect(onAbandon).toHaveBeenCalledWith(4)
  } finally { view.close() }
})
it('reads the Run, its frozen base, budget and Seats without inventing absent facts', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, base: { remote: 'origin', branch: 'main', at: 'abc123' } } },
    seats: [{ id: 'seat-0', name: 'Alpha', override: 'Balanced · Medium', cost: { unit: 'turns', value: 3, estimated: false } }] })
  try {
    for (const text of ['Brief', fixture.execution.brief!, 'Build and review', '3f9a1c', 'Alpha', 'Balanced · Medium', 'origin · main · abc123', 'Started by you', 'rounds', '3 turns']) expect(view.container.textContent).toContain(text)
    const base = [...view.container.querySelectorAll('[data-slot="summary-item"]')].find(row => row.querySelector('dt')?.textContent === 'Base')
    expect(base?.querySelector('[data-slot="middle-truncate"]')?.textContent).toContain('origin · main · abc123')
    expect(view.container.textContent).not.toContain('This Run did not record:')
  } finally { view.close() }
})
it('shows card input and predecessor handoffs, findings and review before its conversation link', () => {
  const fixture = runFixture()
  const onOpen = vi.fn()
  const view = render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card, dependsOn: card.id === 3 ? [1] : [], detail: card.id === 3 ? 'Review the bounded retry' : null, handoff: card.id === 1 ? 'Added a ceiling' : null })) }, selectedRow: 'card-3-3', seats: [{ id: 'seat-1', name: 'Beta', onOpen }],
    publication: { round: 3, state: 'local', reason: 'Posting is off for this Team.', pr: null, cards: [3] } })
  try {
    for (const text of ['Input', 'Review the bounded retry', 'Added a ceiling', 'Findings', 'Cap the attempts.', 'This desk only', 'Posting is off for this Team.', 'Cost']) expect(view.container.textContent).toContain(text)
    const buttons = [...view.container.querySelectorAll('button')]
    expect(buttons.at(-1)?.textContent).toBe('Open the conversation')
    act(() => buttons.at(-1)!.click())
    expect(onOpen).toHaveBeenCalledOnce()
  } finally { view.close() }
})
it('shows only recorded dependency handoffs, including a nonadjacent source round', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card,
    dependsOn: card.id === 3 ? [1] : [],
    handoff: card.id === 1 ? 'Handed source package' : card.id === 2 ? 'Unrelated check package' : null,
  })) }, selectedRow: 'card-3-3' })
  try {
    expect(view.container.textContent).toContain('Handed source package')
    expect(view.container.textContent).not.toContain('Unrelated check package')
  } finally { view.close() }
})
it('does not invent input for an independently opened round with no dependencies', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card,
    dependsOn: [], handoff: card.id === 2 ? 'Earlier but not handed' : null,
  })) }, selectedRow: 'card-3-3' })
  try { expect(view.container.textContent).not.toContain('Earlier but not handed') } finally { view.close() }
})
const completion = 'Finish this with complete_claim and an outcome of exactly one of: approved, request-changes.'
const split = 'Finish this with complete_claim\'s split as well: the agreed split of files for the "writer" round, one list of path patterns for each of its 2 cards, in card order, no two overlapping. Each of those cards will own only its own list.'
it.each(['card', 'person'] as const)('shows the %s sentence without host-added completion and split instructions', kind => {
  const fixture = runFixture(kind === 'person' ? 'person' : 'running')
  const id = kind === 'person' ? 4 : 3
  const sentence = 'Keep <strong>the last failure</strong> visible.\u001b[31m Read the complete_claim contract in the guide.\u001b[0m'
  const view = render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card,
    detail: card.id === id ? [sentence, completion, split, split.replace('"writer"', '"reviewer"')].join('\n\n') : null,
  })) }, selectedRow: `${kind}-${id}-${id}` })
  try {
    expect(view.container.textContent).toContain('Keep <strong>the last failure</strong> visible. Read the complete_claim contract in the guide.')
    expect(view.container.textContent).not.toContain('Finish this with')
    expect(view.container.textContent).not.toContain('\u001b')
    expect(view.container.querySelector('strong')).toBeNull()
  } finally { view.close() }
})
it.each(['card', 'person'] as const)('uses the %s fallback when detail contains only host-added instructions', kind => {
  const fixture = runFixture(kind === 'person' ? 'person' : 'running')
  const id = kind === 'person' ? 4 : 3
  const view = render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card,
    detail: card.id === id ? `${completion}\n\n${split}` : null,
  })) }, selectedRow: `${kind}-${id}-${id}` })
  try {
    if (kind === 'person') expect(view.container.textContent).toContain('Answer the review')
    else expect(view.container.querySelector('[aria-label="Input"]')).toBeNull()
    expect(view.container.textContent).not.toContain('complete_claim')
  } finally { view.close() }
})
// A Flow's `detail: |` block keeps one trailing newline, and the host then joins
// its own paragraphs with a blank line: three newlines are stored before them.
const block = 'Fix the retry loop.\n\nOpen a pull request for it when it is done and working.\n'
const withDetail = (kind: 'card' | 'person', detail: string) => {
  const fixture = runFixture(kind === 'person' ? 'person' : 'running')
  const id = kind === 'person' ? 4 : 3
  return render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card, detail: card.id === id ? detail : null })) }, selectedRow: `${kind}-${id}-${id}` })
}
it.each(['card', 'person'] as const)('strips the host instructions after a %s sentence written as a YAML block', kind => {
  const detail = [block, completion].join('\n\n')
  expect(detail).toContain('working.\n\n\nFinish this with')
  const view = withDetail(kind, detail)
  try {
    expect(view.container.textContent).toContain('Open a pull request for it when it is done and working.')
    expect(view.container.textContent).not.toContain('Finish this with')
    expect(view.container.textContent).not.toContain('complete_claim')
  } finally { view.close() }
})
it.each(['card', 'person'] as const)('strips the completion and every split paragraph after a %s block sentence', kind => {
  const view = withDetail(kind, [block, completion, split, split.replace('"writer"', '"reviewer"')].join('\n\n'))
  try {
    expect(view.container.textContent).toContain('Fix the retry loop.')
    expect(view.container.textContent).not.toContain('Finish this with')
    expect(view.container.textContent).not.toContain('agreed split')
  } finally { view.close() }
})
it('strips a split paragraph that follows a block sentence with no completion line', () => {
  const view = withDetail('card', [block, split].join('\n\n'))
  try {
    expect(view.container.textContent).toContain('Open a pull request for it when it is done and working.')
    expect(view.container.textContent).not.toContain('agreed split')
  } finally { view.close() }
})
it('keeps the blank lines inside an authored sentence exactly as written', () => {
  const view = withDetail('card', ['First.\n\n\nSecond, after two blank lines.\n', completion].join('\n\n'))
  try {
    expect(view.container.textContent).toContain('First.\n\n\nSecond, after two blank lines.')
    expect(view.container.textContent).not.toContain('Finish this with')
  } finally { view.close() }
})
it('does not strip an instruction-shaped paragraph that is not the last one', () => {
  const view = withDetail('card', [completion, 'Then say what you changed.'].join('\n\n'))
  try {
    expect(view.container.textContent).toContain('Finish this with complete_claim')
    expect(view.container.textContent).toContain('Then say what you changed.')
  } finally { view.close() }
})
it.each([
  ['a Run no rule continues', 'running', { state: 'settled', end: { kind: 'unrouted', card: 1, outcome: 'unclear' } }, 'Needs you'],
  ['a Run at its round limit', 'running', { state: 'stopped', end: { kind: 'budget', budget: 'rounds', limit: 3 } }, 'Needs you'],
  ['a finished Run', 'running', { state: 'settled', end: { kind: 'complete' } }, 'Done'],
  ['a Run waiting for your answer', 'person', {}, 'Needs you'],
  ['a Run at work', 'running', {}, 'Running'],
] as const)('gives %s the word the other Team pages use', (_, scene, patch, word) => {
  const fixture = runFixture(scene)
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, ...patch } as typeof fixture.execution } })
  try {
    const run = [...view.container.querySelectorAll('[data-slot="tool-section"]')].find(one => /^Run/.test(one.textContent ?? ''))
    expect(run?.textContent?.startsWith(`Run${word}`)).toBe(true)
  } finally { view.close() }
})
it('says Needs you when only the Team knows what waits', () => {
  const view = render({ input: runFixture('running'), waiting: true })
  try { expect(view.container.textContent).toContain('RunNeeds you') } finally { view.close() }
})
it('shows that a checkout waits for you and how to proceed in Run Details', () => {
  const fixture = runFixture('running')
  const view = render({ input: { ...fixture, execution: {
    ...fixture.execution,
    rounds: fixture.execution.rounds.map((round, index, rounds) => index === rounds.length - 1 ? { ...round, state: 'waiting-evidence' } : round),
    reason: 'Rule next: Waiting for card #3: its checkout has changes that are not committed.',
  } } })
  try {
    expect(view.container.textContent).toContain('RunNeeds you')
    expect(view.container.textContent).toContain('Commit or discard the changes in that checkout.')
    expect(view.container.textContent).toContain('If the Run stays waiting, stop it and choose Run again.')
  } finally { view.close() }
})

const findingsState = (extraRound: FindingRunState['extraRound']): FindingRunState => ({
  version: 1, budget: { rounds: 3, withoutProgress: 2 }, closedRounds: [1, 2, 3, 4], idleRounds: 1,
  progress: [], series: [], stopped: null, extraRound, overrides: [], lastDecision: null,
})
it.each([
  { extra: { after: 3, count: 2, reason: 'Finish the repair' }, limit: 5 },
  // Older recorded authorizations have no count and authorize one round.
  { extra: { after: 3, reason: 'Finish the repair' } as FindingRunState['extraRound'], limit: 4 },
  { extra: { after: 1, count: 1, reason: 'Read the repaired ledger' }, limit: 3 },
  { extra: null, limit: 3 },
])('reads the effective round budget as $limit', ({ extra, limit }) => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, findings: findingsState(extra) } } })
  try {
    expect(view.container.textContent).toContain(`Budget4 of ${limit} rounds`)
    expect(view.container.textContent).toContain('Without progress1 of 2 rounds')
    if (extra) {
      expect(view.container.textContent).toContain(extra.reason)
      expect(view.container.textContent).toContain('Authorized after round')
    }
  } finally { view.close() }
})
const sectionText = (container: HTMLElement, title: string): string =>
  [...container.querySelectorAll('section')].find(one => one.textContent?.startsWith(title))?.textContent ?? ''
it.each([
  { name: 'declares no budget', budget: undefined },
  // A Flow's declared budget is what a new Run would freeze, not what this one recorded.
  { name: 'declares a budget', budget: { rounds: 7, withoutProgress: 4 } },
])('says the limit was not recorded for an agents-format Run with no findings record, whose Flow $name', ({ budget }) => {
  const fixture = runFixture()
  const { document } = fixture.execution
  if (document.format !== 'agents') throw new Error('Expected an agents-format fixture')
  const execution = { ...fixture.execution, document: { ...document, flow: { ...document.flow, ...(budget ? { budget } : {}) } } }
  expect(execution.findings).toBeUndefined()
  const view = render({ input: { ...fixture, execution } })
  try {
    const budgets = sectionText(view.container, 'Run')
    expect(view.container.querySelector('[data-slot=run-recording-gaps]')).toBeNull()
    expect(budgets).not.toContain('Budget')
    expect(budgets).not.toContain(' of ')
    expect(budgets).not.toContain('Limit 2')
    expect(budgets).not.toMatch(/Limit \d/)
  } finally { view.close() }
})
it('still reads the limits a Run recorded', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, findings: findingsState(null) } } })
  try {
    const budgets = sectionText(view.container, 'Run')
    expect(budgets).toContain('Budget4 of 3 rounds')
    expect(budgets).toContain('Without progress1 of 2 rounds')
    expect(budgets).not.toContain('not recorded')
  } finally { view.close() }
})
const READING = 'Reading findings…'
const UNREAD = 'Findings could not be read'
const NONE = 'No findings recorded'
it.each([
  { name: 'have not landed', findings: undefined, findingsRead: undefined, shown: READING },
  { name: 'have not landed and are being read', findings: undefined, findingsRead: 'reading' as const, shown: READING },
  { name: 'have not landed and could not be read', findings: undefined, findingsRead: 'failed' as const, shown: UNREAD },
  { name: 'were all read and there are none', findings: [], findingsRead: undefined, shown: '' },
  // None here yet is not none: the rest of them may be on a page still to come, or the read may have failed.
  { name: 'are only partly read and none is here yet', findings: [], findingsRead: 'reading' as const, shown: READING },
  { name: 'could not be read and none is here', findings: [], findingsRead: 'failed' as const, shown: UNREAD },
])('says "$shown" for a card whose findings $name', ({ findings, findingsRead, shown }) => {
  const view = render({ input: { ...runFixture(), findings }, findingsRead, selectedRow: 'card-3-3' })
  try {
    expect(sectionText(view.container, 'Findings')).toContain(shown)
    for (const other of [READING, UNREAD, NONE]) if (other !== shown) expect(view.container.textContent).not.toContain(other)
  } finally { view.close() }
})
// The findings row exists only because there are findings, and a card shows the ones that are its own.
it.each([
  ...[undefined, 'reading' as const, 'failed' as const].map(findingsRead => ({ selectedRow: 'card-3-3', findingsRead })),
  ...[undefined, 'reading' as const, 'failed' as const].map(findingsRead => ({ selectedRow: 'findings-3', findingsRead })),
])('shows the finding it has on $selectedRow when the read is $findingsRead', ({ selectedRow, findingsRead }) => {
  const view = render({ input: runFixture(), findingsRead, selectedRow })
  try {
    expect(sectionText(view.container, 'Findings')).toContain('Cap the attempts.')
    for (const placeholder of [READING, UNREAD, NONE]) expect(view.container.textContent).not.toContain(placeholder)
  } finally { view.close() }
})
it('does not call a card’s findings none while the ones read so far are another card’s', () => {
  const fixture = runFixture()
  const view = render({ input: fixture, findingsRead: 'reading', selectedRow: 'card-1-1' })
  try {
    expect(sectionText(view.container, 'Findings')).toContain(READING)
    expect(view.container.textContent).not.toContain('Cap the attempts.')
    expect(view.container.textContent).not.toContain(NONE)
  } finally { view.close() }
  const read = render({ input: fixture, selectedRow: 'card-1-1' })
  try {
    expect(read.container.querySelector('[aria-label="Findings"]')).toBeNull()
    expect(read.container.textContent).not.toContain(READING)
  } finally { read.close() }
})
it('keeps markup literal and removes terminal escape sequences from handoffs and findings', () => {
  const fixture = runFixture()
  const unsafe = '<img src=x onerror="alert(1)">\u001b[31mred\u001b[0m\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007'
  const view = render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card, handoff: unsafe })), findings: fixture.findings.map(finding => ({ ...finding, body: unsafe })) }, selectedRow: 'card-3-3' })
  try {
    expect(view.container.textContent).toContain('<img src=x onerror="alert(1)">redlink')
    expect(view.container.textContent).not.toContain('\u001b')
    expect(view.container.querySelector('img,script,a')).toBeNull()
  } finally { view.close() }
})
it('shows the latest matching check command, recorded location, limit, mapping and output', () => {
  const fixture = runFixture()
  const record = fixture.evidence.cards[0]!.facts[0]!.record
  if (record.fact.kind !== 'check') throw new Error('Expected a check fixture')
  const checkFact = record.fact
  const view = render({ input: { ...fixture, evidence: { ...fixture.evidence, cards: [{ ...fixture.evidence.cards[0]!, facts: [{ ...fixture.evidence.cards[0]!.facts[0]!, record: { ...record, checkout: { cwd: 'project', branch: 'test' }, fact: { ...checkFact, tail: '12 tests passed' } } }] }] } }, selectedRow: 'check-2-2' })
  try {
    for (const text of ['pnpm verify', 'project', '600 seconds', 'Exit 0 → Pass', 'Latest result', 'Passed', '12 tests passed']) expect(view.container.textContent).toContain(text)
  } finally { view.close() }
})
it('does not show another round’s check output as the selected result', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, cards: fixture.cards.map(card => ({ ...card, outcome: null })), evidence: { ...fixture.evidence, cards: [{ ...fixture.evidence.cards[0]!, facts: fixture.evidence.cards[0]!.facts.map(fact => ({ ...fact, record: { ...fact.record, round: 99 } })) }] } }, selectedRow: 'check-2-2' })
  try { expect(view.container.textContent).toContain('Output is not kept for this check'); expect(view.container.textContent).toContain('Result unavailable') } finally { view.close() }
})
it('reads a person’s sentence and declared outcomes as inert text', () => {
  const fixture = runFixture('person')
  const view = render({ input: fixture, selectedRow: 'person-4-4' })
  try { expect(view.container.textContent).toContain('Answer the review'); expect(view.container.textContent).toContain('Approved'); expect(view.container.querySelector('button:not([data-slot="tool-section-fold"])')).toBeNull() } finally { view.close() }
})
it('says beside a merged answer where the person’s own edits are', () => {
  const fixture = runFixture('person')
  const note = 'Your own uncommitted changes conflicted on coming back. They are kept in stash@{0}.'
  const cards = fixture.cards.map(card => card.id === 4 ? { ...card, state: 'done' as const, outcome: 'merged',
    handoff: JSON.stringify({ comparisonMerge: { version: 1, run: fixture.execution.id, card: 1, revision: 'a'.repeat(40), commit: 'a'.repeat(40), branch: 'main', at: 1, note } }) } : card)
  const view = render({ input: { ...fixture, cards }, selectedRow: 'person-4-4' })
  try { expect(view.container.textContent).toContain(note); expect(view.container.textContent).not.toContain('comparisonMerge') } finally { view.close() }
})
it('says approved where the person’s answer merged nothing, and merged where it did', () => {
  const drawn = runFixture('person')
  const flow = drawn.execution.document.flow
  const fixture = { ...drawn, execution: { ...drawn.execution, document: { ...drawn.execution.document, flow: { ...flow,
    roles: flow.roles.map(role => role.kind === 'person' ? { ...role, outcomes: ['merged', 'dropped'] } : role) } } } } as unknown as typeof drawn
  for (const [already, said] of [[true, 'Approved'], [false, 'Merged']] as const) {
    const cards = fixture.cards.map(card => card.id === 4 ? { ...card, state: 'done' as const, outcome: 'merged',
      handoff: JSON.stringify({ comparisonMerge: { version: 1, run: fixture.execution.id, card: 1, revision: 'a'.repeat(40), commit: 'a'.repeat(40), branch: 'main', at: 1, ...(already ? { already } : {}) } }) } : card)
    const view = render({ input: { ...fixture, cards }, selectedRow: 'person-4-4' })
    try {
      expect(sectionText(view.container, 'Answer')).toContain(said)
      // The step's possible answers read the same as the one given.
      expect(sectionText(view.container, 'Outcomes')).toContain(`${said} · Dropped`)
    } finally { view.close() }
  }
})
it('offers no answers for a person’s step that was given up', () => {
  const fixture = runFixture('person')
  const cards = fixture.cards.map(card => card.id === 4 ? { ...card, state: 'abandoned' as const, outcome: null } : card)
  const view = render({ input: { ...fixture, cards }, selectedRow: 'person-4-4', onAnswer: vi.fn(), onPickAttempt: () => {} })
  try {
    expect(view.container.textContent).toContain('Answer the review')
    expect(view.container.textContent).not.toContain('Outcomes')
  } finally { view.close() }
})
it('says who stopped the Run beside the reason, as the board does', () => {
  const fixture = runFixture('running')
  const stopped = (end: object, reason: string | null) => ({ ...fixture, execution: { ...fixture.execution, state: 'stopped', end: { kind: 'stopped', ...end }, reason } as typeof fixture.execution })
  for (const [end, reason, said] of [
    [{ by: 'person', via: { via: 'mcp', client: 'Acme Helper@1.0' } }, 'Wrong branch', 'Wrong branch · By an assistant · Acme Helper'],
    // A reason that only says it was stopped adds nothing to who stopped it, so that is said once, and as a whole sentence: nothing stands beside it.
    [{ by: 'person' }, 'You stopped this Run. No further step starts.', 'Stopped by you'],
    [{ by: 'person', via: { via: 'phone', client: 'device-1' } }, 'the person stopped this flow', 'Stopped by you · From a phone'],
    [{ by: 'person', via: { via: 'mcp', client: 'Acme Helper@1.0' } }, 'An assistant stopped this Run.', 'Stopped by an assistant · Acme Helper'],
    [{ by: 'person', via: { via: 'lead' } }, 'The Lead stopped this Run.', 'Stopped by the Lead'],
    [{ by: 'desk' }, 'The desk stopped this Run.', 'Stopped by the desk'],
    [{ by: 'desk' }, null, 'Stopped by the desk'],
  ] as const) {
    const view = render({ input: stopped(end, reason) })
    try {
      expect(view.container.textContent).toContain(said)
      expect(view.container.textContent).not.toMatch(/stopped this (?:Run|flow)/i)
    } finally { view.close() }
  }
})
it('reads findings rows and falls back to the Run when the selected card is gone', () => {
  const fixture = runFixture()
  const view = render({ input: fixture, selectedRow: 'findings-3' })
  try { expect(view.container.textContent).toContain('Cap the attempts.') } finally { view.close() }
  const missing = render({ input: fixture, selectedRow: 'card-99-99' })
  try { expect(missing.container.textContent).toContain('Brief') } finally { missing.close() }
})
it('does not assign a round publication to a card the round record does not name', () => {
 const view=render({input:runFixture(),selectedRow:'card-3-3',publication:{round:3,state:'posted',reason:null,pr:7,cards:[99]}})
 try {
  expect(view.container.querySelector('[aria-label="Review"]')).toBeNull()
  expect(sectionText(view.container,'Review')).not.toContain('Posted to #7')
 } finally {view.close()}
})

/*
 * A check run again: the inspector lists what the desk recorded each time it
 * ran, with each attempt's output kept as it was, and offers *Run again…* last.
 */
const gate = (patch: { state?: 'running' | 'stalled' | 'settled' | 'stopped'; operation?: 'started' | 'finished' | 'uncertain' | null } = {}) => {
  const fixture = runFixture()
  const operations = patch.operation === null ? [] : [{ key: 'check:2:0', kind: 'check' as const, state: patch.operation ?? 'finished', card: 2, seat: null }]
  return { ...fixture, execution: { ...fixture.execution, state: patch.state ?? 'running', operations: [...fixture.execution.operations, ...operations] } }
}
const attempt = (n: number, patch: Partial<FlowCheckAttempt> = {}): FlowCheckAttempt =>
  ({ id: `attempt-${n}`, n, at: Date.now() - (3 - n) * 600_000, commit: `c0ffee${n}`, exit: n === 1 ? 1 : 0, timedOut: false, outcome: n === 1 ? 'fail' : 'pass', tail: `output of attempt ${n}`, ...patch })
const button = (container: HTMLElement, label: string) => [...container.querySelectorAll('button')].find(one => one.textContent === label)

it('lists each recorded attempt newest first, with its output behind a link and the earlier output exactly as recorded', () => {
  const input = { ...gate(), attempts: new Map([[2, [attempt(1), attempt(2)]]]) }
  const view = render({ input, selectedRow: 'check-2-2' })
  try {
    const attempts = sectionText(view.container, 'Attempts')
    expect(attempts.indexOf('Attempt 2')).toBeGreaterThan(-1)
    expect(attempts.indexOf('Attempt 2')).toBeLessThan(attempts.indexOf('Attempt 1'))
    for (const text of ['Failed', 'Passed', 'Exit 1', 'Exit 0', 'c0ffee1', 'c0ffee2']) expect(attempts).toContain(text)
    expect(attempts).not.toContain('output of attempt')
    const first = view.container.querySelector('[data-attempt="1"]') as HTMLElement
    const show = button(first, 'Show output')!
    expect(show.getAttribute('aria-expanded')).toBe('false')
    act(() => show.click())
    expect(first.textContent).toContain('output of attempt 1')
    expect(view.container.querySelector('[data-attempt="2"]')!.textContent).not.toContain('output of attempt 2')
    act(() => button(first, 'Hide output')!.click())
    expect(first.textContent).not.toContain('output of attempt 1')
  } finally { view.close() }
})

it('names the commit an attempt ran at by its first twelve characters, and the whole of it on hover', () => {
  const sha = 'a1b2c3d4e5f6'.repeat(3) + 'a1b2'
  const view = render({ input: { ...gate(), attempts: new Map([[2, [attempt(1, { commit: sha }), attempt(2)]]]) }, selectedRow: 'check-2-2' })
  try {
    const one = view.container.querySelector('[data-attempt="1"]') as HTMLElement
    expect(one.textContent).toContain('a1b2c3d4e5f6')
    expect(one.textContent).not.toContain('a1b2c3d4e5f6a')
    expect(one.querySelector(`[title="${sha}"]`)).not.toBeNull()
  } finally { view.close() }
})

it('has no Attempts section for a check with one result or none, which the Latest result already reads', () => {
  for (const attempts of [new Map([[2, [attempt(1)]]]), new Map([[2, []]]), undefined]) {
    const view = render({ input: { ...gate(), ...(attempts ? { attempts } : {}) }, selectedRow: 'check-2-2' })
    try { expect(view.container.textContent).not.toContain('Attempts') } finally { view.close() }
  }
})

it.each([
  { read: 'reading' as const, shown: 'Reading attempts…' },
  { read: 'failed' as const, shown: 'Earlier attempts could not be read' },
])('says "$shown" while a check’s attempts are not here, and never calls them none', ({ read, shown }) => {
  const view = render({ input: gate(), attemptsRead: read, selectedRow: 'check-2-2' })
  try {
    expect(sectionText(view.container, 'Attempts')).toContain(shown)
    expect(view.container.textContent).not.toContain('Attempt 1')
  } finally { view.close() }
  // The read of another check's attempts is not this one's: a card with none of its own still says it is reading.
  const other = render({ input: { ...gate(), attempts: new Map([[9, [attempt(1), attempt(2)]]]) }, attemptsRead: read, selectedRow: 'check-2-2' })
  try { expect(sectionText(other.container, 'Attempts')).toContain(shown) } finally { other.close() }
})

it('shows readable attempts and says when the history is incomplete', () => {
  const view = render({ input: { ...gate(), attempts: new Map([[2, [attempt(1, { n: null })] ]]), incompleteAttempts: new Set([2]) }, selectedRow: 'check-2-2' })
  try {
    const attempts = sectionText(view.container, 'Attempts')
    expect(attempts).toContain('Recorded result')
    expect(attempts).not.toContain('Attempt 1')
    expect(attempts).toContain('Attempt history could not be read completely.')
  } finally { view.close() }
})

it.each(['reading', 'failed'] as const)('shows the attempts it has whatever the read of them says, and says nothing of a check it already knows ran once (%s)', read => {
  const some = render({ input: { ...gate(), attempts: new Map([[2, [attempt(1), attempt(2)]]]) }, attemptsRead: read, selectedRow: 'check-2-2' })
  try {
    expect(sectionText(some.container, 'Attempts')).toContain('Attempt 2')
    expect(some.container.textContent).not.toContain('Reading attempts…')
    expect(some.container.textContent).not.toContain('could not be read')
  } finally { some.close() }
  const once = render({ input: { ...gate(), attempts: new Map([[2, [attempt(1)]]]) }, attemptsRead: read, selectedRow: 'check-2-2' })
  try {
    expect(once.container.textContent).not.toContain('Attempts')
    expect(once.container.textContent).not.toContain('could not be read')
  } finally { once.close() }
})

it('keeps markup literal and removes terminal escape sequences from an attempt’s output, as it does for the latest', () => {
  const unsafe = '<img src=x onerror="alert(1)">\u001b[31mred\u001b[0m\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007<script>1</script> & more'
  const input = { ...gate(), attempts: new Map([[2, [attempt(1, { tail: unsafe }), attempt(2, { tail: unsafe })]]]) }
  const view = render({ input, selectedRow: 'check-2-2' })
  try {
    for (const one of [1, 2]) act(() => button(view.container.querySelector(`[data-attempt="${one}"]`) as HTMLElement, 'Show output')!.click())
    const shown = [...view.container.querySelectorAll('[data-attempt] [data-slot="code-text"]')].map(one => one.textContent)
    expect(shown).toHaveLength(2)
    for (const one of shown) expect(one).toBe('<img src=x onerror="alert(1)">redlink<script>1</script> & more')
    expect(view.container.textContent).not.toContain('\u001b')
    expect(view.container.querySelector('img,script,a')).toBeNull()
  } finally { view.close() }
})

it('puts Run again… last in a check’s inspector, enabled while the Run and the check allow it', () => {
  const input = { ...gate(), attempts: new Map([[2, [attempt(1), attempt(2)]]]) }
  const view = render({ input, selectedRow: 'check-2-2' })
  try {
    const buttons = [...view.container.querySelectorAll('button')]
    expect(buttons.at(-1)!.textContent).toBe('Run again…')
    expect(buttons.at(-1)!.disabled).toBe(false)
    expect(view.container.textContent).not.toContain('Start a new run')
  } finally { view.close() }
})

it.each([
  { name: 'settled Run', patch: { state: 'settled' as const }, reason: 'This run is done. Start a new run to run this check again.' },
  { name: 'stopped Run', patch: { state: 'stopped' as const, operation: 'uncertain' as const }, reason: 'This run is stopped. Start a new run to run this check again.' },
  { name: 'check still running', patch: { operation: 'started' as const }, reason: 'This check is not waiting to be run again.' },
])('keeps the host’s reason and only an actionable refused control for a $name', ({ patch, reason }) => {
  const view = render({ input: gate(patch), selectedRow: 'check-2-2' })
  try {
    const again = button(view.container, 'Run again…')
    if ('state' in patch) expect(again).toBeUndefined()
    else expect(again!.hasAttribute('disabled') || again!.getAttribute('aria-disabled') === 'true').toBe(true)
    const shown = [...view.container.querySelectorAll('*')].filter(one => one.children.length === 0 && one.textContent === reason)
    expect(shown.some(one => !one.closest('.sr-only'))).toBe(true)
  } finally { view.close() }
})

it.each([
  { state: 'stopped' as const, shown: 'Stopped' },
  { state: 'stalled' as const, shown: 'Needs you' },
])('reads an interrupted check’s latest result as $shown in a $state Run, as the timeline does', ({ state, shown }) => {
  const fixture = gate({ state, operation: 'uncertain' })
  // Stop leaves a check card open and unanswered, with nothing recorded for the command it cut short.
  const input = { ...fixture, evidence: null,
    cards: fixture.cards.map(card => card.id === 2 ? { ...card, state: 'open' as const, claim: null, outcome: null } : card) }
  expect(runTimeline(input).rows.find(row => row.id === 'check-2-2')?.status).toBe(shown)
  const view = render({ input, selectedRow: 'check-2-2' })
  try {
    expect(sectionText(view.container, 'Latest result')).toBe(`Latest result${shown}`)
    if (state === 'stopped') expect(view.container.textContent).not.toContain('Needs you')
  } finally { view.close() }
})

it.each([
  { finished: 'done' as const, word: 'Done' },
  { finished: 'abandoned' as const, word: 'Stopped' },
])('says $word of a stopped Run’s interrupted check once it is $finished, in its row and its inspector', ({ finished, word }) => {
  const fixture = gate({ state: 'stopped', operation: 'uncertain' })
  const input = { ...fixture, evidence: null,
    execution: { ...fixture.execution, rounds: fixture.execution.rounds.map(round => ({ ...round, state: 'closed' as const })) },
    cards: fixture.cards.map(card => card.id === 2 ? { ...card, state: finished, claim: null, outcome: null } : card) }
  const steps = document.createElement('div')
  const root = createRoot(steps)
  act(() => root.render(<RunSteps input={input} selectedRow={null} onSelect={() => {}} timeline />))
  const view = render({ input, selectedRow: 'check-2-2' })
  try {
    const row = steps.querySelector('[data-row="check-2-2"]')!
    expect(row.textContent).toContain(word)
    expect(row.textContent).not.toContain(finished === 'done' ? 'Stopped' : 'Done')
    expect(sectionText(view.container, 'Latest result')).toBe(`Latest result${word}`)
    expect(view.container.textContent).not.toContain('Needs you')
  } finally { view.close(); act(() => root.unmount()) }
})

/** The controls the connected view hands the inspector; none are present unless a caller gives them. */
// These lifecycle assertions count actions; recorded-fact disclosures dispatch no work.
const buttonsOf = (container: HTMLElement) => [...container.querySelectorAll('button:not([data-slot="tool-section-fold"])')].map(one => one.textContent).filter(label => label !== 'Recorded facts')

it('keeps an abandon question and its late refusal with the Run and card it belongs to (#1342)', async () => {
  const fixture = runFixture()
  let refuse!: (error: Error) => void
  const pending = new Promise<void>((_resolve, reject) => { refuse = reject })
  const onAbandon = vi.fn(() => pending)
  const input = { ...fixture, cards: fixture.cards.map(card => [3, 4].includes(card.id) ? { ...card, state: 'open' as const, claim: null } : card) }
  const view = render({ input, selectedRow: 'card-4-4', onAbandon })
  const draw = (next: typeof input, selectedRow: string) => act(() => view.root.render(<RunInspector input={next} selectedRow={selectedRow} seats={[]} onAbandon={onAbandon} />))
  const button = (label: string) => [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(one => one.textContent === label)!
  const question = () => document.body.querySelector('[role="alertdialog"]')
  try {
    act(() => view.container.querySelector<HTMLButtonElement>('button:not([data-slot="tool-section-fold"])')!.click())
    act(() => button('Abandon card').click())
    expect(onAbandon).toHaveBeenCalledWith(4)
    const completed = { ...input, cards: input.cards.map(card => card.id === 4 ? { ...card, state: 'done' as const } : card) }
    draw(completed, 'card-4-4')
    expect(question()).toBeNull()
    draw(completed, 'card-3-3')
    expect(question()).toBeNull()
    act(() => view.container.querySelector<HTMLButtonElement>('button:not([data-slot="tool-section-fold"])')!.click())
    expect(question()?.textContent).toContain('Abandon card #3?')
    await act(async () => { refuse(new Error('Late refusal for #4')); await pending.catch(() => {}) })
    expect(question()?.textContent).not.toContain('Late refusal')
    expect(button('Abandon card').disabled).toBe(false)
    // A reused card number in another Run also starts with a fresh question.
    draw({ ...completed, execution: { ...completed.execution, id: 'another-run' } }, 'card-3-3')
    expect(question()).toBeNull()
  } finally { view.close() }
})
it('offers abandoning a card that has not finished, before its conversation link', () => {
  const fixture = runFixture()
  const onAbandon = vi.fn().mockResolvedValue(undefined)
  const view = render({ input: fixture, selectedRow: 'card-4-4', seats: [{ id: 'seat-0', name: 'Alpha', onOpen: () => {} }], onAbandon })
  try {
    expect(buttonsOf(view.container)).toEqual(['Abandon card…', 'Open the conversation'])
    act(() => [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Abandon card…')!.click())
    const dialog = document.body.querySelector('[role="alertdialog"]')
    expect(dialog?.textContent).toContain('Abandon card #4?')
    // The fixture Run's frozen Flow carries the rule `written`, which hands a writer's round to the verify check.
    expect(dialog?.querySelector('[data-slot="modal-dialog-body"] p')?.textContent).toBe('The rule that follows the writer role still fires, so abandoning this card opens the verify check.')
    expect(dialog?.textContent).toContain('Alpha holds this card now.')
  } finally {
    act(() => [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(one => one.textContent === 'Keep it')?.click())
    view.close()
  }
})
it('offers no abandoning for a card that has finished, or when nothing can abandon', () => {
  const fixture = runFixture()
  const done = render({ input: fixture, selectedRow: 'card-3-3', seats: [{ id: 'seat-1', name: 'Beta', onOpen: () => {} }], onAbandon: vi.fn() })
  try { expect(buttonsOf(done.container)).toEqual(['Open the conversation']) } finally { done.close() }
  const none = render({ input: fixture, selectedRow: 'card-4-4', seats: [{ id: 'seat-0', name: 'Alpha', onOpen: () => {} }] })
  try { expect(buttonsOf(none.container)).toEqual(['Open the conversation']) } finally { none.close() }
})
it.each(['person', 'check'] as const)('offers to abandon an unfinished %s card from its inspector', async kind => {
  const fixture = kind === 'person' ? runFixture('person') : runFixture()
  const cardId = kind === 'person' ? 4 : 2
  const input = kind === 'person' ? fixture : {
    ...fixture,
    execution: { ...fixture.execution, rounds: fixture.execution.rounds.map(round => round.n === 2 ? { ...round, state: 'running' as const } : round) },
    cards: fixture.cards.map(card => card.id === cardId ? { ...card, state: 'open' as const, outcome: null } : card),
  }
  const onAbandon = vi.fn().mockResolvedValue(undefined)
  const view = render({ input, selectedRow: kind === 'person' ? 'person-4-4' : 'check-2-2', onAbandon })
  try {
    const abandon = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Abandon card…')
    expect(abandon).toBeDefined()
    act(() => abandon!.click())
    const dialog = document.body.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain(`Abandon card #${cardId}?`)
    await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Abandon card')!.click())
    expect(onAbandon).toHaveBeenCalledWith(cardId)
  } finally {
    act(() => [...document.body.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(button => button.textContent === 'Keep it')?.click())
    view.close()
  }
})
it('answers a person’s step from its inspector with the words its role declares', async () => {
  const fixture = runFixture('person')
  const onAnswer = vi.fn().mockResolvedValue(undefined)
  const view = render({ input: fixture, selectedRow: 'person-4-4', onAnswer, onPickAttempt: () => {} })
  try {
    expect(view.container.textContent).toContain('Answer the review')
    expect(view.container.textContent).toContain('Approved finishes the Run.')
    expect(view.container.textContent).not.toContain('Outcomes')
    expect(buttonsOf(view.container)).toEqual(['Approved'])
    await act(async () => view.container.querySelector<HTMLButtonElement>('button:not([data-slot="tool-section-fold"])')!.click())
    expect(onAnswer).toHaveBeenCalledWith(4, 'approved', '')
  } finally { view.close() }
})
const leftOf = (rows: readonly object[], over: object = {}) => ({ read: 'done' as const, again: vi.fn(),
  page: { goal: 'g', stamp: 's', rows, next: null, totals: { all: 9, open: rows.length, blocking: 0 }, problem: null } as never, ...over })
it('says which findings a person’s answer leaves open, not only how many', () => {
  const fixture = runFixture('person')
  const open = runFixture('findings').findings![0]!
  const rows = [open, { ...open, id: 'claimed', title: 'The backoff needs a cap' }]
  const answering = { onAnswer: vi.fn(), onPickAttempt: () => {} }
  // The rows are the host's own list for this Run, never this Goal's findings counted again here.
  const input = { ...fixture, findings: [{ ...open, id: 'losing', title: 'A losing attempt’s finding' }] }
  const view = render({ input, findingsLeft: leftOf(rows), selectedRow: 'person-4-4', ...answering })
  const section = () => view.container.querySelector('[aria-label="Findings still open"]')
  const again = (props: Partial<RunInspectorProps>) => act(() => view.root.render(<RunInspector input={input} selectedRow="person-4-4" seats={[]} {...answering} {...props} />))
  const answer = () => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Approved')!
  try {
    expect(section()?.textContent).toContain('The retry loop needs a ceiling')
    expect(section()?.textContent).toContain('The backoff needs a cap')
    expect(section()?.textContent).not.toContain('losing attempt')
    // Each is an entry of its own, so two never read as one.
    expect(section()?.querySelector('[data-slot="tool-entries"]')?.childElementCount).toBe(2)
    expect(answer().disabled).toBe(false)
    // More than one page: how many it leaves out, and where they are.
    again({ findingsLeft: leftOf(rows, { page: { ...leftOf(rows).page as object, next: 'more', totals: { all: 9, open: 5, blocking: 0 } } }) })
    expect(section()?.textContent).toContain('3 more are in this Team’s Findings.')
    // Not read yet: nobody answers before they can be named.
    again({ findingsLeft: leftOf([], { page: null, read: 'reading' }) })
    expect(section()?.textContent).toContain('Reading findings…')
    expect(answer().disabled).toBe(true)
    // Could not be read: it says so, offers it again, and leaves the answer to the person.
    const failed = leftOf([], { page: null, read: 'failed' })
    again({ findingsLeft: failed })
    expect(section()?.textContent).toContain('They could not be read.')
    expect(answer().disabled).toBe(false)
    act(() => [...section()!.querySelectorAll('button')].find(one => one.textContent === 'Try again')!.click())
    expect(failed.again).toHaveBeenCalledOnce()
    // A newer read that failed keeps the list, and says that it may be old.
    again({ findingsLeft: leftOf(rows, { read: 'failed' }) })
    expect(section()?.textContent).toContain('this list may be out of date')
    expect(section()?.textContent).toContain('The backoff needs a cap')
    // None left is nothing to say.
    again({ findingsLeft: leftOf([]) })
    expect(section()).toBeNull()
  } finally { view.close() }
  // Read without an answer to give, it is history: today's list is not what the person saw.
  const read = render({ input, findingsLeft: leftOf(rows), selectedRow: 'person-4-4' })
  try { expect(read.container.querySelector('[aria-label="Findings still open"]')).toBeNull() } finally { read.close() }
})
it('pins a person’s answer, note and Abandon below what they are answering, so a long proposal scrolls above them', () => {
  const fixture = runFixture('person')
  const long = 'Plan: one importer, one parser, and a fixture for each.'
  const input = { ...fixture, cards: fixture.cards.map(card => card.id === 4 ? { ...card, dependsOn: [3] } : card.id === 3 ? { ...card, handoff: long } : card) }
  const view = render({ input, selectedRow: 'person-4-4', onAnswer: vi.fn(), onPickAttempt: () => {}, onAbandon: vi.fn() })
  try {
    const foot = view.container.querySelector<HTMLElement>('[data-slot="tool-pinned-foot"]')!
    expect(foot.className).toContain('sticky')
    expect(foot.className).toContain('bottom-0')
    expect(foot.querySelector('[data-slot="step-answer"]')).not.toBeNull()
    expect(foot.querySelector('textarea')).not.toBeNull()
    expect([...foot.querySelectorAll('button')].map(one => one.textContent)).toContain('Abandon card…')
    // The proposal is above the foot, outside it, and the foot is the step's last block.
    expect(view.container.textContent).toContain('What you are answering')
    expect(view.container.textContent).toContain('one importer')
    expect(foot.textContent).not.toContain('one importer')
    expect(foot.nextElementSibling).toBeNull()
  } finally { view.close() }
})
it('takes a note that wraps and grows, and shows the revision asked for on the answered step', () => {
  const fixture = runFixture('person')
  const open = render({ input: fixture, selectedRow: 'person-4-4', onAnswer: vi.fn(), onPickAttempt: () => {} })
  try {
    const field = open.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]')!
    expect(field.className).toContain('max-h-')
    expect(field.className).toContain('overflow-y-auto')
  } finally { open.close() }
  const request = 'Split the importer into two steps.\nKeep the parser as it is.'
  const answered = { ...fixture, cards: fixture.cards.map(card => card.id === 4 ? { ...card, state: 'done' as const, outcome: 'revise', handoff: request } : card) }
  const view = render({ input: answered, selectedRow: 'person-4-4', onAnswer: vi.fn(), onPickAttempt: () => {} })
  try {
    expect(view.container.textContent).toContain(`You asked for a revision: ${request}`)
  } finally { view.close() }
})
it('keeps a person’s answered step as text, with the answer it was given', () => {
  const fixture = runFixture('person')
  const answered = { ...fixture, cards: fixture.cards.map(card => card.id === 4 ? { ...card, state: 'done' as const, outcome: 'approved' } : card) }
  const view = render({ input: answered, selectedRow: 'person-4-4', onAnswer: vi.fn(), onPickAttempt: () => {} })
  try {
    expect(view.container.textContent).toContain('Outcomes')
    expect(view.container.textContent).toContain('Answer')
    expect(view.container.querySelector('button:not([data-slot="tool-section-fold"])')).toBeNull()
  } finally { view.close() }
})
it('opens the picker over a person’s review step', async () => {
  const fixture = runFixture('person')
  const review = { ...fixture, execution: { ...fixture.execution, document: { ...fixture.execution.document, flow: { ...fixture.execution.document.flow,
    rules: [{ id: 'land', on: 'person', when: { every: ['approved'], evidence: [{ review: 'approved' }] }, then: { role: 'writer', title: 'Merge' } }] } } } } as unknown as typeof fixture
  const onPickAttempt = vi.fn()
  const view = render({ input: review, selectedRow: 'person-4-4', onAnswer: vi.fn(), onPickAttempt })
  try {
    expect(buttonsOf(view.container)).toEqual(['Pick an attempt…'])
    await act(async () => view.container.querySelector<HTMLButtonElement>('button:not([data-slot="tool-section-fold"])')!.click())
    expect(onPickAttempt).toHaveBeenCalledExactlyOnceWith(4)
  } finally { view.close() }
})

it('names the three decisions at a final merge step', async () => {
  const view = render({ input: mergeReviewFixture(), selectedRow: 'person-4-4', onAnswer: vi.fn(), onPickAttempt: vi.fn(), onSendBack: vi.fn(), onAbandon: vi.fn() })
  try {
    const labels = buttonsOf(view.container)
    expect(labels).toEqual(['Approve and merge…', 'Send back to the writer…', 'End run without merging…'])
    await act(async () => [...view.container.querySelectorAll('button')].find(button => button.textContent === labels[2])!.click())
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('End this run without merging?')
  } finally { view.close() }
})

it('isolates answer state when selection changes while the previous card is waiting on a refusal', async () => {
  const fixture = runFixture('person')
  const input = {
    ...fixture,
    execution: { ...fixture.execution, rounds: fixture.execution.rounds.map(round => round.n === 4 ? { ...round, cards: [4, 5] } : round) },
    cards: [...fixture.cards, { ...fixture.cards[3]!, id: 5, title: 'Second person step', createdAt: fixture.cards[3]!.createdAt + 1, updatedAt: fixture.cards[3]!.updatedAt + 1 }],
  }
  let refuse!: (error: Error) => void
  const onAnswer = vi.fn((card: number) => card === 4 ? new Promise<void>((_resolve, reject) => { refuse = reject }) : Promise.resolve())
  const view = render({ input, selectedRow: 'person-4-4', onAnswer, onPickAttempt: () => {} })
  try {
    const note = () => view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    if (!setter) throw new Error('no value setter — typing would be a no-op')
    act(() => { setter.call(note(), 'first card note'); note().dispatchEvent(new Event('input', { bubbles: true })) })
    const firstAnswer = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Approved')!
    act(() => firstAnswer.click())
    expect(onAnswer).toHaveBeenCalledWith(4, 'approved', 'first card note')

    act(() => view.root.render(<RunInspector input={input} selectedRow="person-4-5" seats={[]} onAnswer={onAnswer} onPickAttempt={() => {}} />))
    const secondAnswer = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Approved')!
    expect(note().value).toBe('')
    expect(secondAnswer.disabled).toBe(false)

    await act(async () => { refuse(new Error('This card was already answered.')); await Promise.resolve() })
    expect(view.container.querySelector('[role="alert"]')).toBeNull()
    expect(secondAnswer.disabled).toBe(false)
    expect(note().value).toBe('')
  } finally { view.close() }
})

it('shortens the selected check command and keeps the full command on hover', () => {
  const input = runFixture('live-polish')
  const view = render({ input, selectedRow: 'check-2-2', home: '/home/dev' })
  try {
    expect(view.container.textContent).toContain('PATH=/usr/bin:~/bin node ~/tools/land.mjs --check')
    expect(view.container.querySelector('[title="PATH=/usr/bin:/home/dev/bin node /home/dev/tools/land.mjs --check"]')).not.toBeNull()
  } finally { view.close() }
})

it('uses flat sections, toned Seat states and canonical panel facts for the Run summary', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, base: { remote: 'origin', branch: 'main', at: 'abc123' } } },
    seats: [{ id: 'seat-0', name: 'Alpha', override: 'Balanced · Medium', cost: { unit: 'turns', value: 3, estimated: false } }] })
  try {
    expect([...view.container.querySelectorAll('[data-slot="tool-section"]')].map(one => one.getAttribute('aria-label'))).toEqual(['Brief', 'Seats', 'Run'])
    expect(view.container.querySelector('[data-slot="icon-tile"]')).toBeNull()
    expect(view.container.querySelector('[data-slot="chip"][data-tone="info"]')?.textContent).toBe('Working')
    expect(view.container.querySelector('[data-slot="summary-card"]')).not.toBeNull()
    expect(view.container.querySelector('[data-slot="content-footer"]')).not.toBeNull()
  } finally { view.close() }
})
it('omits the Seats section when the Run recorded no Seat details', () => {
  const fixture = runFixture()
  const view = render({ input: fixture, seats: [] })
  try {
    expect([...view.container.querySelectorAll('[data-slot="tool-section"]')].some(one => /^Seats\b/.test(one.getAttribute('aria-label') ?? ''))).toBe(false)
    expect(view.container.querySelector('[data-slot="run-recording-gaps"]')).toBeNull()
  } finally { view.close() }
})
it('gives the observed pull request its state and check counts, and the recorded budgets labelled meters', () => {
  const fixture = runFixture()
  const facts = [
    { kind: 'pr' as const, number: 412, head: 'abc123', state: 'open' as const, url: 'https://example.com/pull/412' },
    { kind: 'ci' as const, at: 'abc123', checks: [{ name: 'Verify', state: 'failed' as const, url: null }, { name: 'Build', state: 'passed' as const, url: null }] },
    { kind: 'diff' as const, files: 3, added: 177, removed: 82, from: 'base123', to: 'abc123' },
  ]
  const input = { ...fixture, execution: { ...fixture.execution, findings: { version: 1 as const, budget: { rounds: 24, withoutProgress: 3 }, closedRounds: [1, 2, 3], idleRounds: 1, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null } },
    evidence: { ...fixture.evidence, cards: [{ card: 1, running: [], facts: facts.map((fact, n) => ({ by: null, freshness: { state: 'fresh' as const }, record: { id: `summary-${n}`, observedAt: n, round: 1, fact, checkout: { root: '/work/demo', cwd: '/work/demo', commonDir: '/work/demo/.git', head: 'abc123', branch: 'fix/checkout' } } })) }] } }
  const view = render({ input, flowFile: <button>Flow file</button> })
  try {
    const cards = [...view.container.querySelectorAll('[data-slot="tool-section"]')]
    expect(cards.map(one => one.getAttribute('aria-label'))).toEqual(['Brief', 'Pull request #412', 'Run'])
    const pr = cards[1]!
    expect(pr.querySelector('[data-slot="chip"][data-tone="success"]')?.textContent).toBe('Open')
    expect(pr.querySelector('[data-slot="tool-section-actions"] button')?.textContent).toBe('Open')
    expect(pr.querySelector('[data-slot="middle-truncate"]')?.textContent).toContain('fix/checkout')
    expect(pr.querySelector('[data-slot="text"][data-tone="danger"]')?.textContent).toBe('1 failed')
    expect(pr.querySelector('[data-slot="change-stats"]')).not.toBeNull()
    for (const [label, value, max, reading] of [['Budget', 3, 24, '3 of 24 rounds'], ['Without progress', 1, 3, '1 of 3 rounds']] as const) {
      const meter = view.container.querySelector(`[role="progressbar"][aria-label="${label}"]`)
      expect(meter?.getAttribute('aria-valuenow')).toBe(String(value))
      expect(meter?.getAttribute('aria-valuemax')).toBe(String(max))
      expect(meter?.textContent).toContain(reading)
    }
    expect(cards[2]!.querySelector('[data-slot="tool-section-actions"] button')?.textContent).toBe('Flow file')
  } finally { view.close() }
})
it('omits unavailable optional summary facts without a missing-field inventory', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, brief: null, revision: null, base: undefined, findings: undefined } } })
  try {
    expect(view.container.querySelector('[data-slot="run-recording-gaps"]')).toBeNull()
    expect(view.container.textContent).not.toContain('No brief recorded')
    expect(view.container.textContent).not.toContain('Revision not recorded')
    expect(view.container.textContent).not.toContain('Limit not recorded')
    expect(view.container.textContent).not.toContain('Seat not recorded')
  } finally { view.close() }
})

it('uses the wrapped Team state to omit the check retry act even if its Run is still running', () => {
  const view = render({ input: runFixture('running'), selectedRow: 'check-2-2', teamState: 'wrapped' })
  try {
    expect(view.container.textContent).toContain('This Team is wrapped')
    expect([...view.container.querySelectorAll('button')].some(one => one.textContent === 'Run again…')).toBe(false)
  } finally { view.close() }
})
it('uses a singular footer for a Run with one round', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, rounds: fixture.execution.rounds.slice(0, 1) } } })
  try {
    expect(view.container.querySelector('[data-slot="content-footer"]')?.textContent).toContain('1 round')
    expect(view.container.querySelector('[data-slot="content-footer"]')?.textContent).not.toContain('1 rounds')
  } finally { view.close() }
})

it.each(['other Run', 'restored', 'stale CI', 'other-head CI', 'dirty diff', 'other-head diff', 'stale diff'] as const)(
  'keeps newer %s evidence out of the Run summary', scenario => {
    const fixture = runFixture()
    const current: Evidence[] = [
      { kind: 'pr', number: 412, head: 'abc123', state: 'open', url: 'https://example.com/pull/412' },
      { kind: 'ci', at: 'abc123', checks: [{ name: 'Verify', state: 'passed', url: null }] },
      { kind: 'diff', files: 3, added: 177, removed: 82, from: 'base123', to: 'abc123' },
    ]
    const observe = (fact: Evidence, n: number, freshness: Freshness = { state: 'fresh' }) => ({ by: null, freshness,
      record: { id: `scope-${n}`, observedAt: n, round: 1, fact,
        checkout: { root: '/work/demo', cwd: '/work/demo', commonDir: '/work/demo/.git', head: 'abc123', branch: 'fix/current' } } })
    const foreign: Evidence = scenario === 'other Run' || scenario === 'restored'
      ? { kind: 'pr', number: 999, head: 'other123', state: 'closed', url: 'https://example.com/pull/999' }
      : scenario.endsWith('CI')
        ? { kind: 'ci', at: scenario === 'other-head CI' ? 'other123' : 'abc123', checks: [{ name: 'Foreign', state: 'failed', url: null }] }
        : { kind: 'diff', files: 90, added: 999, removed: 888, from: 'base123', to: scenario === 'other-head diff' ? 'other123' : 'abc123', dirty: scenario === 'dirty diff' }
    const newer = observe(foreign, 100, scenario.startsWith('stale') ? { state: 'behind', commits: 1 } : { state: 'fresh' })
    const input = { ...fixture, evidence: { ...fixture.evidence, cards: [
      { card: 1, running: [], facts: current.map((fact, n) => observe(fact, n)) },
      { card: scenario === 'other Run' ? 999 : 1, running: [], facts: [{ ...newer,
        record: { ...newer.record, ...(scenario === 'restored' ? { restored: { at: 101 } } : {}) } }] },
    ] } }
    const view = render({ input })
    try {
      const pr = [...view.container.querySelectorAll('[data-slot="tool-section"]')].find(section => section.getAttribute('aria-label')?.startsWith('Pull request'))!
      expect(pr.getAttribute('aria-label')).toBe('Pull request #412')
      expect(pr.querySelector('[data-slot="chip"]')?.textContent).toBe('Open')
      expect(pr.textContent).toContain('1 passed')
      expect(pr.textContent).not.toContain('failed')
      expect(pr.querySelector('[data-slot="change-stats"]')?.textContent).toBe('+177−82')
    } finally { view.close() }
  },
)
it.each([null, 'run', 'missing-selection'])('inspectionOnly adds no Summary for selection %s', selectedRow => {
  const view = render({ inspectionOnly: true, selectedRow })
  try { expect(view.container.textContent).toBe(''); expect(view.container.querySelector('[data-slot="run-inspector"]')).toBeNull() }
  finally { view.close() }
})
it.each([
  ['person', 'Person', 'Approved'],
  ['verify', 'Check', 'pnpm verify'],
  ['writer', 'Agent', 'Edit'],
])('inspects the frozen unreached %s step without inventing a recorded result or answer action', (id, kind, detail) => {
  const fixture = runFixture('empty')
  const onAnswer = vi.fn(async () => {}), onAbandon = vi.fn(async () => {})
  const view = render({ input: fixture, inspectionOnly: true, selectedRow: `step:${id}`, onAnswer, onAbandon, onPickAttempt: vi.fn() })
  try {
    const inspector = view.container.querySelector('[data-slot="run-inspector"]')
    expect(inspector).not.toBeNull()
    expect(inspector?.textContent).toContain('Not reached')
    expect(inspector?.textContent).toContain('This step has not opened a round.')
    expect(inspector?.textContent).toContain(kind)
    expect(inspector?.textContent).toContain(detail)
    if (id === 'verify') expect(inspector?.textContent).toContain('600 seconds')
    expect(view.container.querySelector('[aria-label="Run"]')).toBeNull()
    expect(view.container.querySelector('[aria-label="Seats"]')).toBeNull()
    expect(view.container.querySelector('[aria-label="Your answer"]')).toBeNull()
    expect(view.container.querySelector('[aria-label="Latest result"]')).toBeNull()
    expect([...view.container.querySelectorAll('button')].map(button => button.getAttribute('data-slot'))).toEqual(['tool-section-fold'])
    expect(onAnswer).not.toHaveBeenCalled()
    expect(onAbandon).not.toHaveBeenCalled()
  } finally { view.close() }
})

it.each([
  ['person', 'person', 'Answer the review', 'Your answer'],
  ['verify', 'running', 'Verify the change', 'Latest result'],
  ['writer', 'running', 'Answer the review', 'Cost'],
] as const)('keeps the selected %s step inspectable when its first recorded round arrives', (id, scene, title, section) => {
  const props = { seats: [], inspectionOnly: true, selectedRow: `step:${id}`, onAnswer: vi.fn(async () => {}), onPickAttempt: vi.fn() }
  const view = render({ ...props, input: runFixture('empty') })
  try {
    expect(view.container.textContent).toContain('Not reached')
    act(() => view.root.render(<RunInspector {...props} input={runFixture(scene)} />))
    expect(view.container.querySelector('[data-slot="run-inspector"]')).not.toBeNull()
    expect(view.container.textContent).toContain(title)
    expect(view.container.textContent).not.toContain('Not reached')
    expect(view.container.textContent).not.toContain('This step has not opened a round.')
    expect(view.container.textContent).toContain(section)
    expect(view.container.querySelector('[aria-label="Run"]')).toBeNull()
    expect(view.container.querySelector('[aria-label="Seats"]')).toBeNull()
    expect(props.onAnswer).not.toHaveBeenCalled()
  } finally { view.close() }
})

it('marks the primary recorded card selected when a retained step opens several cards', () => {
  const onSelect = vi.fn()
  const view = render({ input: shapeFixture('comparison'), inspectionOnly: true, selectedRow: 'step:competitor', onSelect })
  try {
    const cards = view.container.querySelectorAll<HTMLButtonElement>('[aria-label="Recorded cards"] [data-slot="list-row"]')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.getAttribute('aria-current')).toBe('true')
    expect(cards[1]!.getAttribute('aria-current')).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
    act(() => cards[1]!.click())
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('card-1-2')
  } finally { view.close() }
})

it('keeps a step’s earlier card in view when its next round stopped before it had one', () => {
  const fixture = runFixture('running')
  const writer = fixture.execution.rounds.find(one => one.role === 'writer')!
  const next = { ...writer, n: 99, cards: [], state: 'running' as const }
  const input = { ...fixture, execution: { ...fixture.execution, state: 'stalled' as const, rounds: [...fixture.execution.rounds, next] } }
  const view = render({ input, inspectionOnly: true, selectedRow: 'step:writer' })
  try {
    expect(view.container.textContent).toMatch(/#\d+ · /)
    expect(view.container.textContent).not.toContain('No card recorded')
  } finally { view.close() }
})

it('inspectionOnly retains a valid selected step without another Run or Seats summary', () => {
  const view = render({ inspectionOnly: true, selectedRow: 'person-4-4' })
  try {
    expect(view.container.textContent).toContain('Answer the review')
    expect(view.container.querySelector('[data-slot="run-inspector"]')).not.toBeNull()
    expect(view.container.querySelector('[data-slot="panel-frame"]')).toBeNull()
    expect(view.container.textContent).not.toContain('This Run did not record:')
  } finally {view.close()}
})


it('keeps selected-card detail flat and omits recorded-empty sections without hiding unknown cost', () => {
  const fixture = runFixture()
  const view = render({ input: { ...fixture, findings: [], cards: fixture.cards.map(card => ({ ...card, detail: null, handoff: null, note: null })) }, selectedRow: 'card-3-3' })
  try {
    expect(view.container.querySelector('[data-slot="tool-section"] [data-slot="tool-section"]')).toBeNull()
    for (const empty of ['No input recorded', 'No handoff recorded', 'No findings recorded', 'No review recorded']) expect(view.container.textContent).not.toContain(empty)
    expect(view.container.textContent).toContain('Not recorded')
    expect(view.container.querySelector('[aria-label="Cost"]')).toBeNull()
  } finally { view.close() }
})

it('shows recorded parallel cards as selectable compact rows with Seat glyphs', () => {
  const fixture = runFixture()
  const first = fixture.cards[0]!
  const input = { ...fixture, execution: { ...fixture.execution, rounds: fixture.execution.rounds.map(round => round.n === 1 ? { ...round, cards: [1, 5] } : round) }, cards: [...fixture.cards, { ...first, id: 5, title: 'Second attempt' }] }
  const onSelect = vi.fn()
  const view = render({ input, selectedRow: 'card-1-1', onSelect, faces: new Map([['seat-0', <span data-seat-face="">Seat face</span>]]) })
  try {
    const rows = view.container.querySelectorAll('[aria-label="Recorded cards"] [data-slot="list-row"]')
    expect(rows).toHaveLength(2)
    expect(view.container.querySelector('[data-slot="timeline-card"]')).toBeNull()
    expect(rows[0]?.querySelector('[data-seat-face]')).not.toBeNull()
    expect(rows[0]?.querySelector('[data-slot="icon-tile"]')).toBeNull()
    act(() => (rows[1] as HTMLButtonElement).click())
    expect(onSelect).toHaveBeenCalledWith('card-1-5')
  } finally { view.close() }
})


it('keeps long recorded input behind an explicit disclosure and preserves its whole text', () => {
  const detail = 'Read the complete recorded task. '.repeat(80)
  const view = withDetail('card', detail)
  try {
    expect(view.container.textContent).not.toContain(detail)
    const disclosure = [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent?.includes('Read full text'))!
    act(() => disclosure.click())
    expect(view.container.textContent).toContain(detail.trim())
  } finally { view.close() }
})


it('reads a long summary Brief through one disclosure and keeps unknown cost explicit', () => {
  const fixture = runFixture()
  const brief = 'Keep this complete sentence available. '.repeat(6)
  const view = render({ input: { ...fixture, execution: { ...fixture.execution, brief } } })
  try {
    const section = view.container.querySelector('[data-slot="tool-section"][aria-label="Brief"]')!
    const body = section.querySelector<HTMLElement>('[data-slot="tool-section-body"]')!
    expect(body.hidden).toBe(true)
    expect(sectionText(view.container, 'Run')).toContain('CostNot recorded')
    act(() => section.querySelector<HTMLButtonElement>('[data-slot="tool-section-fold"]')!.click())
    expect(body.hidden).toBe(false)
    expect(body.textContent).toContain(brief)
    expect(section.querySelector('[data-slot="tool-fold"]')).toBeNull()
  } finally { view.close() }
})


it('keeps a long observed check location on the canonical path line with complete accessible text', () => {
  const fixture = runFixture(), cwd = `/workspace/${'nested checkout folder/'.repeat(25)}repo`
  const input = { ...fixture, evidence: { ...fixture.evidence, cards: fixture.evidence.cards.map(group => ({ ...group, facts: group.facts.map(one => ({ ...one, record: { ...one.record,
    checkout: { root: '/workspace', cwd, commonDir: '/workspace/.git', head: 'abc123', branch: 'review/demo' } } })) })) } }
  const view = render({ input, selectedRow: 'check-2-2' })
  try {
    const where = view.container.querySelector('[aria-label="Where"]')!
    expect(where.querySelector('[data-slot="middle-truncate"]')?.textContent).toContain(cwd)
    expect(where.textContent).not.toContain('Declared folder')
    expect(where.textContent).not.toContain('Run location not recorded')
  } finally { view.close() }
})

it('keeps exact compared-attempt revisions accessible without wrapping them as prose', () => {
  const view = render({ input: shapeFixture('comparison'), selectedRow: 'card-3-5' })
  try {
    const revisions = view.container.querySelectorAll('[aria-label="Compared attempts"] [data-slot="middle-truncate"]')
    expect(revisions).toHaveLength(2)
    expect(revisions[0]?.textContent).toContain('a'.repeat(40))
    expect(revisions[1]?.textContent).toContain('b'.repeat(40))
  } finally { view.close() }
})

it('keeps a declared folder separate from an unknown observed Run location', () => {
  const fixture = runFixture(), cwd = `/workspace/${'declared folder/'.repeat(25)}repo`
  const document = fixture.execution.document
  if (document.format !== 'agents') throw new Error('Expected an agents-format fixture')
  const input = { ...fixture, evidence: null, execution: { ...fixture.execution, document: { ...document, flow: { ...document.flow,
    roles: document.flow.roles.map(role => role.id === 'verify' && role.kind === 'check' && role.check ? { ...role, check: { ...role.check, cwd } } : role),
  } } } }
  const view = render({ input, selectedRow: 'check-2-2' })
  try {
    const where = view.container.querySelector('[aria-label="Where"]')!
    expect(where.querySelector('[data-slot="middle-truncate"]')?.textContent).toContain(cwd)
    expect(where.textContent).toContain('Declared folder')
    expect(where.textContent).toContain('Run location not recorded')
  } finally { view.close() }
})


it('lets every recorded Run information card fold with its summary and actions intact', () => {
  const view = render({ input: runFixture(), seats: [{ id: 'seat-0', name: 'Alpha' }], flowFile: <button>Open flow</button> })
  try {
    const sections = [...view.container.querySelectorAll('[data-slot="tool-section"]')]
    expect(sections.length).toBeGreaterThan(1)
    for (const section of sections) {
      const toggle = section.querySelector<HTMLButtonElement>('[data-slot="tool-section-fold"]')!
      expect(toggle, section.getAttribute('aria-label')!).not.toBeNull()
      if (toggle.getAttribute('aria-expanded') === 'true') act(() => toggle.click())
      expect(section.querySelector<HTMLElement>('[data-slot="tool-section-body"]')!.hidden).toBe(true)
    }
    const run = view.container.querySelector('[data-slot="tool-section"][aria-label="Run"]')!
    expect(run.querySelector('[data-slot="tool-section-value"]')?.textContent).toBeTruthy()
    expect([...run.querySelectorAll('button')].find(one => one.textContent === 'Open flow')?.closest('[data-slot="tool-section-body"]')).toBeNull()
  } finally { view.close() }
})
it('shows a person what they are answering: the round before theirs, and its round as the Run counts it', () => {
  const fixture = runFixture('person')
  const card = fixture.cards.find(one => one.id === 4)!
  const own = fixture.execution.rounds.find(one => one.cards.includes(4))!
  const before = fixture.execution.rounds.filter(one => one.n < own.n).sort((a, b) => b.n - a.n)[0]!
  const view = render({ input: { ...fixture, cards: fixture.cards.map(one => ({ ...one,
    dependsOn: one.id === card.id ? [] : one.dependsOn,
    handoff: before.cards.includes(one.id) ? `The proposed plan from #${one.id}` : one.id === card.id ? null : 'Not this one',
  })) }, selectedRow: `person-4-4` })
  try {
    const section = [...view.container.querySelectorAll('section, [data-slot="section"], div')].find(one => one.textContent?.startsWith('What you are answering'))
    expect(section?.textContent).toContain(`The proposed plan from #${before.cards[0]}`)
    expect(section?.textContent).not.toContain('Not this one')
  } finally { view.close() }
})

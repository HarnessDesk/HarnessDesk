import { TopBarProvider, WorkViewControlsOutlet, TopBarOutlet } from '../panels/top-bar'
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { StoreProvider } from '../state/context'
import type { AppSnapshot, AppStore } from '../state/store'
import { emptyFindingsState, type FindingsListState } from '../lib/findings'
import { overviewReport } from '../preview/team-overview-fixture'
import { runFixture, runTeamStore } from '../preview/run-view-fixture'
import { runTimeline } from '../lib/run-timeline'
import { TeamRunView } from './TeamRunView'
import { RunInspector } from './RunInspector'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
it('Try again retries the inspector’s failed review read and clears its warning', async () => {
  const fixture = runFixture()
  const execution = { ...fixture.execution, findings: { version: 1 as const, budget: { rounds: 3, withoutProgress: 2 }, closedRounds: [], idleRounds: 0, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null } }
  const base = runTeamStore()
  const read = vi.fn().mockRejectedValueOnce(new Error('Read unavailable')).mockResolvedValue(undefined)
  const retryTimeline = vi.fn()
  const store = new Proxy(base, { get(target, key) { if (key === 'loadFindingRun') return read; return Reflect.get(target, key) } })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<StoreProvider store={store}><TopBarProvider><WorkViewControlsOutlet owner="" /><TopBarOutlet owner="" fallback={{place:"Recorded Run",more:()=>null}} /><TeamRunView execution={execution} origin={null} onOpenSeat={() => {}}
      model={runTimeline({ ...fixture, execution })} number={1} selectedRow={null} onSelect={() => {}} onRetry={retryTimeline} /></TopBarProvider></StoreProvider>))
    expect(container.textContent).toContain('Review details could not be read.')
    const retry = [...container.querySelectorAll('button')].find(button => button.textContent === 'Try again')!
    await act(async () => retry.click())
    expect(retryTimeline).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(2)
    expect(container.textContent).not.toContain('Review details could not be read.')
  } finally { act(() => root.unmount()) }
})

/** The Run fixture's store, with the parts of its snapshot and the verbs a test varies. */
const storeWith = (change: (snapshot: AppSnapshot) => Partial<AppSnapshot> = () => ({}), verbs: Record<string, unknown> = {}): AppStore => {
  const base = runTeamStore()
  const snapshot = { ...base.getSnapshot(), ...change(base.getSnapshot()) }
  return new Proxy(base, { get(target, key) {
    if (key === 'getSnapshot') return () => snapshot
    if (typeof key === 'string' && key in verbs) return verbs[key]
    return Reflect.get(target, key)
  } })
}
const mount = async (store: AppStore, props: Partial<ComponentProps<typeof TeamRunView>> = {}) => {
  // Drawing assertions start after the lazy engine has loaded, independent of suite order.
  if (props.drawFlow) await import('../design/patterns/FlowCanvas/Engine')
  const fixture = runFixture('complete')
  const container = document.createElement('div')
  const root = createRoot(container)
  /** Renders the view again with other props, as a Run that moves to another Goal would. */
  const show = (next: Partial<ComponentProps<typeof TeamRunView>> = {}, nextStore = store) => act(async () => root.render(<StoreProvider store={nextStore}><TopBarProvider><WorkViewControlsOutlet owner="" /><TopBarOutlet owner="" fallback={{place:"Recorded Run",more:()=>null}} /><TeamRunView execution={fixture.execution} origin={null} onOpenSeat={() => {}}
    model={runTimeline(fixture)} number={1} selectedRow="card-3-3" onSelect={() => {}} {...props} {...next} /></TopBarProvider></StoreProvider>))
  await show()
  return { container, show, close: () => act(() => root.unmount()) }
}
const sectionText = (container: HTMLElement, title: string): string =>
  [...container.querySelectorAll('section, [data-slot="summary-item"]')].find(one => one.textContent?.startsWith(title))?.textContent ?? ''

it('totals each recorded Seat once in the standalone Run summary rather than borrowing the Goal total', async () => {
  const store = storeWith(snapshot => ({ runtimes: snapshot.runtimes.map(runtime => ({ ...runtime,
    capabilities: { ...runtime.capabilities, metered: true } })) }))
  const view = await mount(store, {selectedRow:"run"})
  try {
    expect(view.container.querySelector('[data-slot="run-inspector"]')!.textContent).toContain('$0.85')
  } finally { view.close() }
})

it('qualifies the standalone summary cost when a Run Seat has no recorded usage', async () => {
  const fixture = runFixture('complete')
  const execution = { ...fixture.execution, rounds: fixture.execution.rounds.map((round, index) =>
    index === 0 ? { ...round, seats: [...round.seats, 'unrecorded-seat'] } : round) }
  const view = await mount(storeWith(), { execution, selectedRow:"run", model: runTimeline({ ...fixture, execution }) })
  try {
    expect(view.container.querySelector('[data-slot="run-inspector"]')!.textContent).toContain('96 turns · Partial')
  } finally { view.close() }
})

it.each(['member', 'answer', 'missing'] as const)('reads wrapped Run Seats with a conversation %s pointer', async pointer => {
  const open = vi.fn()
  const store = storeWith(snapshot => {
    const goal = snapshot.goals.get('overview-team')!
    const reviewer = goal.members[1]!
    const receipt = {
      version: 1 as const, id: 'wrapped-run-receipt', goal: goal.goal.id, sentence: goal.goal.sentence,
      wrappedAt: 2, summary: 'Reviewed.', cards: [], seats: goal.members.map(seat => seat.id),
      members: goal.members.map((seat, index) => ({ seat: seat.id, agent: seat.agent?.name ?? null, seatLabel: seat.seatLabel,
        name: `Implementer ${index + 1}`, model: 'Asked for', ran: { on: [{ model: `Model ${index + 1}`, effort: null }], workedMs: 1000 },
        ...(pointer === 'member' && seat.id === reviewer.id ? { session: seat.session } : {}) })),
      answers: pointer === 'answer' ? [{ seat: reviewer.id, session: reviewer.session, turn: null, text: 'Reviewed.', partial: false, stopReason: null }] : [],
      evidence: [], lanes: [], revisions: [], citations: [], gaps: [],
    }
    return { goals: new Map([[goal.goal.id, { ...goal, goal: { ...goal.goal, state: 'wrapped', receipt: receipt.id }, members: [], receipt }]]) }
  })
  const view = await mount(store, { selectedRow: 'run', onOpenSeat: open })
  try {
    const seats = sectionText(view.container, 'Seats')
    expect(seats).toContain('Implementer 1')
    expect(seats).toContain('Implementer 2')
    expect(seats).toContain('Model 1')
    expect(seats).toContain('Model 2')
    await view.show({ selectedRow: 'card-3-3' })
    const inspector = view.container.querySelector('[data-slot="run-inspector"]')!
    const button = [...inspector.querySelectorAll('button')].find(one => one.textContent === 'Open the conversation')
    if (pointer === 'missing') {
      expect(button).toBeUndefined()
      expect(inspector.textContent).toContain('Conversation not kept')
    } else {
      expect(button).toBeDefined()
      await act(async () => button!.click())
      expect(open).toHaveBeenCalledWith('codex\0overview-1')
      expect(costOf(view.container)).not.toContain('Not recorded')
    }
  } finally { view.close() }
})
it('keeps both receipt Seats when one conversation worked in earlier and later rounds', async () => {
  const open = vi.fn()
  const store = storeWith(snapshot => {
    const goal = snapshot.goals.get('overview-team')!
    const writer = goal.members[0]!
    const receipt = {
      version: 1 as const, id: 'repeated-seat-receipt', goal: goal.goal.id, sentence: goal.goal.sentence,
      wrappedAt: 2, summary: 'Reviewed.', cards: [], seats: ['seat-0', 'seat-1'],
      members: [
        { seat: 'seat-0', agent: 'Earlier writer', seatLabel: 'Codex · First Seat', session: writer.session },
        { seat: 'seat-1', agent: 'Later reviewer', seatLabel: 'Codex · Second Seat', session: writer.session },
      ], answers: [], evidence: [], lanes: [], revisions: [], citations: [], gaps: [],
    }
    return { goals: new Map([[goal.goal.id, { ...goal, goal: { ...goal.goal, state: 'wrapped', receipt: receipt.id }, members: [], receipt }]]),
      runtimes: snapshot.runtimes.map(runtime => ({ ...runtime, capabilities: { ...runtime.capabilities, metered: true } })) }
  })
  const view = await mount(store, { selectedRow: 'run', onOpenSeat: open })
  try {
    expect(sectionText(view.container, 'Seats')).toContain('Earlier writer')
    expect(sectionText(view.container, 'Seats')).toContain('Later reviewer')
    expect(sectionText(view.container, 'Seats')).toContain('First Seat')
    expect(sectionText(view.container, 'Seats')).toContain('Second Seat')
    expect(view.container.textContent).not.toContain('Seat not recorded')
    for (const [row, cost] of [['card-1-1', '$0.64'], ['card-3-3', '$0.21']]) {
      await view.show({ selectedRow: row })
      expect(costOf(view.container)).toContain(cost)
      const inspector = view.container.querySelector('[data-slot="run-inspector"]')!
      const button = [...inspector.querySelectorAll('button')].find(one => one.textContent === 'Open the conversation')!
      expect(button).toBeDefined()
      await act(async () => button.click())
      expect(open).toHaveBeenLastCalledWith('codex\0overview-0')
    }
  } finally { view.close() }
})
it.each(['breakdown', 'seat', 'missing'] as const)('shows known usage for a receipt Seat without a conversation (runtime from %s)', async source => {
  let report = overviewReport()
  const store = storeWith(snapshot => {
    const goal = snapshot.goals.get('overview-team')!
    if (source !== 'breakdown') {
      report = { ...report, seats: source === 'seat' ? goal.members : [],
        breakdowns: report.breakdowns.map(partition => ({ ...partition, rows: partition.rows.map(row => ({ ...row, session: null })) })) }
    }
    const receipt = {
      version: 1 as const, id: 'unlinked-seat-receipt', goal: goal.goal.id, sentence: goal.goal.sentence,
      wrappedAt: 2, summary: 'Reviewed.', cards: [], seats: ['seat-1'],
      members: [{ seat: 'seat-1', agent: 'Beta', seatLabel: 'Reviewer' }],
      answers: [], evidence: [], lanes: [], revisions: [], citations: [], gaps: [],
    }
    return { goals: new Map([[goal.goal.id, { ...goal, goal: { ...goal.goal, state: 'wrapped', receipt: receipt.id }, members: [], receipt }]]),
      runtimes: snapshot.runtimes.map(runtime => ({ ...runtime, capabilities: { ...runtime.capabilities, metered: true } })) }
  }, { readGoalInsight: async () => report })
  const view = await mount(store)
  try {
    expect(costOf(view.container)).toContain(source === 'missing' ? '38 turns' : '$0.21')
    expect(view.container.textContent).toContain('Conversation not kept')
    expect(view.container.textContent).not.toContain('Open the conversation')
  } finally { view.close() }
})
const tryAgain = (container: HTMLElement): HTMLButtonElement =>
  [...container.querySelectorAll('button')].find(button => button.textContent === 'Try again')!

it('reads the cards from the Team, as the timeline beside the inspector does', async () => {
  const store = storeWith(snapshot => {
    const goal = snapshot.goals.get('overview-team')!
    // The Goal's own copy of the board is behind the Team's: its card has an older title.
    const stale = { ...goal.board, intents: goal.board.intents.map(card => card.id === 3 ? { ...card, title: 'An older title from the Goal copy' } : card) }
    return { goals: new Map([['overview-team', { ...goal, board: stale }]]) }
  })
  const view = await mount(store)
  try {
    expect(view.container.querySelector('[data-slot="run-inspector"]')?.textContent).toContain('#3 · Review the change')
    expect(view.container.textContent).not.toContain('An older title from the Goal copy')
  } finally { view.close() }
})
it('falls back to the Goal’s board when the Team has not been heard from', async () => {
  const store = storeWith(snapshot => ({ teams: new Map([...snapshot.teams].filter(([id]) => id !== 'overview-team')) }))
  const view = await mount(store)
  try { expect(view.container.querySelector('[data-slot="run-inspector"]')?.textContent).toContain('#3 · Review the change') } finally { view.close() }
})

const costOf = (container: HTMLElement): string => sectionText(container, 'Cost')
it('keeps a Seat’s cost on screen while the report is read again', async () => {
  const insight = vi.fn().mockResolvedValueOnce(overviewReport()).mockImplementation(() => new Promise(() => {}))
  const view = await mount(storeWith(() => ({}), { readGoalInsight: insight }), { problem: 'Some reads failed.', onRetry: () => {} })
  try {
    expect(costOf(view.container)).not.toContain('Not recorded')
    const recorded = costOf(view.container)
    await act(async () => tryAgain(view.container).click())
    expect(insight).toHaveBeenCalledTimes(2)
    expect(costOf(view.container)).toBe(recorded)
  } finally { view.close() }
})
it('keeps a Seat’s cost on screen when reading the report again fails', async () => {
  const insight = vi.fn().mockResolvedValueOnce(overviewReport()).mockRejectedValue(new Error('Usage is unavailable'))
  const view = await mount(storeWith(() => ({}), { readGoalInsight: insight }), { problem: 'Some reads failed.', onRetry: () => {} })
  try {
    const recorded = costOf(view.container)
    expect(recorded).not.toContain('Not recorded')
    await act(async () => tryAgain(view.container).click())
    expect(insight).toHaveBeenCalledTimes(2)
    expect(costOf(view.container)).toBe(recorded)
  } finally { view.close() }
})
it('says a Seat’s cost is not recorded when the first read of the report fails', async () => {
  const view = await mount(storeWith(() => ({}), { readGoalInsight: vi.fn().mockRejectedValue(new Error('Usage is unavailable')) }))
  try { expect(costOf(view.container)).toContain('Not recorded') } finally { view.close() }
})
it('does not show one Goal’s cost under another while the other’s report is being read', async () => {
  const insight = vi.fn().mockResolvedValueOnce(overviewReport()).mockImplementation(() => new Promise(() => {}))
  const store = storeWith(snapshot => {
    // The same Team under a second id, for the Run to move to.
    const team = snapshot.teams.get('overview-team')!
    const goal = snapshot.goals.get('overview-team')!
    const other = { ...team, id: 'other-team' }
    return { teams: new Map([...snapshot.teams, [other.id, other]]),
      goals: new Map([...snapshot.goals, [other.id, { ...goal, goal: { ...goal.goal, id: other.id }, board: other }]]) }
  }, { readGoalInsight: insight })
  const view = await mount(store)
  try {
    expect(costOf(view.container)).not.toContain('Not recorded')
    await view.show({ execution: { ...runFixture('complete').execution, goal: 'other-team' } })
    expect(insight).toHaveBeenLastCalledWith('other-team')
    expect(costOf(view.container)).toContain('Not recorded')
  } finally { view.close() }
})

it('uses the room report without its own initial, minute, or retry usage read', async () => {
  vi.useFakeTimers()
  const insight = vi.fn().mockResolvedValue(overviewReport())
  const findings = vi.fn().mockResolvedValue(undefined)
  const execution = { ...runFixture().execution, state: 'running' as const }
  const view = await mount(storeWith(() => ({}), { readGoalInsight: insight, loadFindingRun: findings }), {
    execution, insight: overviewReport(), problem: 'Some reads failed.', onRetry: () => {},
  })
  try {
    expect(costOf(view.container)).not.toContain('Not recorded')
    expect(insight).not.toHaveBeenCalled()
    expect(findings).toHaveBeenCalledOnce()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(insight).not.toHaveBeenCalled()
    expect(findings).toHaveBeenCalledTimes(2)
    await act(async () => tryAgain(view.container).click())
    expect(insight).not.toHaveBeenCalled()
    expect(findings).toHaveBeenCalledTimes(3)
  } finally { view.close(); vi.useRealTimers() }
})
it('keeps a shared pending, failed, or other Goal report unrecorded rather than reading or inventing zero cost', async () => {
  const insight = vi.fn().mockResolvedValue(overviewReport())
  const view = await mount(storeWith(() => ({}), { readGoalInsight: insight }), { insight: null })
  try {
    expect(costOf(view.container)).toContain('Not recorded')
    expect(costOf(view.container)).not.toContain('$0.00')
    await view.show({ insight: { ...overviewReport(), goal: 'other-team' } })
    expect(costOf(view.container)).toContain('Not recorded')
    await view.show({ insight: overviewReport() })
    expect(costOf(view.container)).not.toContain('Not recorded')
    expect(insight).not.toHaveBeenCalled()
  } finally { view.close() }
})
it('keeps the newest standalone usage report when an older minute read answers later', async () => {
  vi.useFakeTimers()
  const report = overviewReport()
  const newer = { ...report, breakdowns: report.breakdowns.map(part => ({ ...part, rows: part.rows.map(row => ({ ...row,
    amounts: { ...row.amounts, turns: { ...row.amounts.turns, value: 999 } },
  })) })) }
  let finish!: (value: typeof report) => void
  const insight = vi.fn().mockResolvedValueOnce(report)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve })).mockResolvedValue(newer)
  const view = await mount(storeWith(() => ({}), { readGoalInsight: insight }), {
    execution: { ...runFixture().execution, state: 'running' as const },
  })
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(insight).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(insight).toHaveBeenCalledTimes(3)
    expect(costOf(view.container)).toContain('999 turns')
    await act(async () => finish(report))
    expect(costOf(view.container)).toContain('999 turns')
  } finally { view.close(); vi.useRealTimers() }
})
it('does not reuse a standalone report after the connection owner changes or accept its late answer', async () => {
  let finish!: (value: ReturnType<typeof overviewReport>) => void
  const oldRead = vi.fn().mockResolvedValueOnce(overviewReport()).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const nextRead = vi.fn().mockImplementation(() => new Promise(() => {}))
  const view = await mount(storeWith(() => ({}), { readGoalInsight: oldRead }), { problem: 'Some reads failed.', onRetry: () => {} })
  try {
    expect(costOf(view.container)).not.toContain('Not recorded')
    await act(async () => tryAgain(view.container).click())
    await view.show({}, storeWith(() => ({}), { readGoalInsight: nextRead }))
    expect(nextRead).toHaveBeenCalledOnce()
    expect(costOf(view.container)).toContain('Not recorded')
    await act(async () => finish(overviewReport()))
    expect(costOf(view.container)).toContain('Not recorded')
  } finally { view.close() }
})
it('retains its own initial and minute usage reads when mounted without a room report', async () => {
  vi.useFakeTimers()
  const insight = vi.fn().mockResolvedValue(overviewReport())
  const view = await mount(storeWith(() => ({}), { readGoalInsight: insight }), {
    execution: { ...runFixture().execution, state: 'running' as const },
  })
  try {
    expect(insight).toHaveBeenCalledOnce()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(insight).toHaveBeenCalledTimes(2)
  } finally { view.close(); vi.useRealTimers() }
})

const READING = 'Reading findings…'
const UNREAD = 'Findings could not be read'
const NONE = 'No findings recorded'
const list = (change: Partial<FindingsListState>): FindingsListState => ({ ...emptyFindingsState('all'), ...change })
/** What a successful read of a Goal with no findings leaves: the host answers real totals, never a bare empty list. */
const read = { totals: { all: 0, open: 0, blocking: 0 } }
const withFindings = (state: FindingsListState | undefined) =>
  storeWith(() => ({ findings: new Map<string, FindingsListState>(state ? [['overview-team', state]] : []) }))
const onlySays = (container: HTMLElement, shown: string): void => {
  if (shown === NONE) expect(sectionText(container, 'Findings')).toBe('')
  else expect(sectionText(container, 'Findings')).toContain(shown)
  for (const other of [READING, UNREAD, NONE]) if (other !== shown) expect(container.textContent).not.toContain(other)
}
// The room reads every finding of the Goal; until that list has landed and is whole, none here is not none.
it.each([
  { name: 'has not been asked for', state: undefined, shown: READING },
  { name: 'is loading its first page', state: list({ loading: true }), shown: READING },
  { name: 'is the list of another filter', state: { ...emptyFindingsState('open'), ...read }, shown: READING },
  { name: 'is loading a further page', state: list({ loadingMore: true, next: 'page-3', ...read }), shown: READING },
  { name: 'is loading a page and has no cursor to say which', state: list({ loadingMore: true, ...read }), shown: READING },
  { name: 'has pages still to read', state: list({ next: 'page-2', ...read }), shown: READING },
  { name: 'failed with nothing read', state: list({ error: 'Read unavailable', stale: true }), shown: UNREAD },
  { name: 'cannot be shown as complete', state: list({ problem: 'Some evidence records could not be read.' }), shown: UNREAD },
  { name: 'was read whole and is empty', state: list(read), shown: NONE },
  // A reload keeps what the read before it found, so an empty ledger does not flicker to "reading" each time it is asked again.
  { name: 'is being reloaded after it was read whole and found empty', state: list({ ...read, loading: true }), shown: NONE },
])('reads the findings as "$shown" when their list $name', async ({ state, shown }) => {
  const view = await mount(withFindings(state))
  try { onlySays(view.container, shown) } finally { view.close() }
})
it.each([
  { name: 'is being reloaded', state: { loading: true } },
  { name: 'is being added to', state: { loadingMore: true, next: 'page-3' } },
  { name: 'failed to reload', state: { error: 'Read unavailable', stale: true } },
  { name: 'has pages still to read', state: { next: 'page-2' } },
])('keeps showing the findings it already has when their list $name', async ({ state }) => {
  // Rows from the running scene belong to the same Run (the fixtures share its id).
  const view = await mount(withFindings(list({ ...read, ...state, rows: runFixture('running').findings })))
  try {
    expect(sectionText(view.container, 'Findings')).toContain('Cap the attempts.')
    for (const placeholder of [READING, UNREAD, NONE]) expect(view.container.textContent).not.toContain(placeholder)
  } finally { view.close() }
})
it('does not read another filter’s list as the Goal’s findings', async () => {
  // An "open" list is only some of them, so the card waits for the list of all of them rather than show part.
  const view = await mount(withFindings({ ...emptyFindingsState('open'), ...read, rows: runFixture('running').findings }))
  try {
    onlySays(view.container, READING)
    expect(view.container.textContent).not.toContain('Cap the attempts.')
  } finally { view.close() }
})
it('does not call a card’s findings none while more of them remain to be read', async () => {
  // The rows in hand are another card’s: this card’s may be on a page not yet read.
  const rows = runFixture('running').findings
  const partial = await mount(withFindings(list({ ...read, rows, next: 'page-2' })), { selectedRow: 'card-1-1' })
  try { onlySays(partial.container, READING) } finally { partial.close() }
  const whole = await mount(withFindings(list({ ...read, rows })), { selectedRow: 'card-1-1' })
  try { onlySays(whole.container, NONE) } finally { whole.close() }
  // Asked again after a push, the whole list read before it still says what it found.
  const reloading = await mount(withFindings(list({ ...read, rows, loading: true })), { selectedRow: 'card-1-1' })
  try { onlySays(reloading.container, NONE) } finally { reloading.close() }
})

const flowing = { flow: <p data-testid="the-flow">The drawing</p> }
const choice = (container: HTMLElement, name: string): { click: () => Promise<void> } => ({click: async () => {
  await act(async () => container.querySelector<HTMLButtonElement>(':is([data-bar-act], [data-slot="work-view-row"]) button[title="Timeline"], :is([data-bar-act], [data-slot="work-view-row"]) button[title="Flow"]')!.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]')].find(one => one.textContent === name)!.click())
}})
it('gives the Flow the whole pane: the inspector steps aside on the Flow tab and returns with the timeline', async () => {
  const view = await mount(storeWith(), flowing)
  try {
    expect(view.container.querySelector('[data-slot="run-inspector"]')).not.toBeNull()
    expect(view.container.querySelector('[data-slot="run-header"]')).toBeNull()
    await choice(view.container, 'Flow').click()
    expect(view.container.querySelector('[data-testid="the-flow"]')).not.toBeNull()
    expect(view.container.querySelector('[data-slot="run-inspector"]')).toBeNull()
    expect(view.container.querySelector('[data-slot="run-header"]')).toBeNull()
    await choice(view.container, 'Timeline').click()
    expect(view.container.querySelector('[data-testid="the-flow"]')).toBeNull()
    expect(view.container.querySelector('[data-slot="run-inspector"]')).not.toBeNull()
  } finally { view.close() }
})
it('keeps the inspector beside the timeline when there is no Flow to show', async () => {
  const view = await mount(storeWith())
  try {
    expect(view.container.querySelector('[role="radiogroup"]')).toBeNull()
    expect(view.container.querySelector('[data-slot="run-inspector"]')).not.toBeNull()
  } finally { view.close() }
})
it('answers to a caller that chooses the tab, and keeps the pane its own while it does', async () => {
  const onView = vi.fn()
  const view = await mount(storeWith(), { ...flowing, view: 'flow', onView })
  try {
    expect(view.container.querySelector('[data-testid="the-flow"]')).not.toBeNull()
    expect(view.container.querySelector('[data-slot="run-inspector"]')).toBeNull()
    await choice(view.container, 'Timeline').click()
    expect(onView).toHaveBeenCalledWith('timeline')
    // The caller has not moved the tab, so neither has the pane.
    expect(view.container.querySelector('[data-testid="the-flow"]')).not.toBeNull()
    expect(view.container.querySelector('[data-slot="run-inspector"]')).toBeNull()
    await view.show({ view: 'timeline' })
    expect(view.container.querySelector('[data-slot="run-inspector"]')).not.toBeNull()
  } finally { view.close() }
})

it('hands the attempts it was given, and why they are missing, to the check’s inspector', async () => {
  const attempt = (n: number) => ({ id: `attempt-${n}`, n, at: Date.now() - (3 - n) * 600_000, commit: `c0ffee${n}`, exit: n === 1 ? 1 : 0, timedOut: false, outcome: n === 1 ? 'fail' : 'pass', tail: `output ${n}` })
  const view = await mount(storeWith(), { selectedRow: 'check-2-2', attempts: new Map([[2, [attempt(1), attempt(2)]]]) })
  try {
    expect(sectionText(view.container, 'Attempts')).toContain('Attempt 2')
    expect(sectionText(view.container, 'Attempts')).toContain('Attempt 1')
    await view.show({ attempts: new Map([[2, [attempt(1), attempt(2)]]]), incompleteAttempts: new Set([2]) })
    expect(sectionText(view.container, 'Attempts')).toContain('Attempt history could not be read completely.')
    expect(sectionText(view.container, 'Attempts')).toContain('Recorded result')
    expect(sectionText(view.container, 'Attempts')).not.toContain('Attempt 1')
    await view.show({ attempts: undefined, attemptsRead: 'reading' })
    expect(sectionText(view.container, 'Attempts')).toContain('Reading attempts…')
    await view.show({ attempts: undefined, attemptsRead: 'failed' })
    expect(sectionText(view.container, 'Attempts')).toContain('Earlier attempts could not be read')
    await view.show({ attempts: undefined, attemptsRead: undefined })
    expect(view.container.textContent).not.toContain('Attempts')
  } finally { view.close() }
})

/** The store with another scene of the Run fixture on the Team's board, as the running Team holds it. */
const sceneStore = (scene: 'running' | 'person', verbs: Record<string, unknown> = {}): AppStore => storeWith(snapshot => {
  const fixture = runFixture(scene)
  const team = { ...snapshot.teams.get('overview-team')!, intents: fixture.cards, channel: fixture.signals }
  return { teams: new Map([[team.id, team]]), flowExecutions: new Map([[fixture.execution.id, fixture.execution]]) }
}, verbs)
const mountScene = async (scene: 'running' | 'person', store: AppStore, props: Partial<ComponentProps<typeof TeamRunView>>) => {
  const fixture = runFixture(scene)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(<StoreProvider store={store}><TopBarProvider><WorkViewControlsOutlet owner="" /><TopBarOutlet owner="" fallback={{place:"Recorded Run",more:()=>null}} /><TeamRunView execution={fixture.execution} origin={null} onOpenSeat={() => {}}
    model={runTimeline(fixture)} number={1} selectedRow={scene === 'person' ? 'person-4-4' : 'card-4-4'} onSelect={() => {}} {...props} /></TopBarProvider></StoreProvider>))
  return { container, close: () => { act(() => root.unmount()); container.remove() } }
}
const press = (label: string, within: ParentNode = document.body) =>
  act(async () => ([...within.querySelectorAll('button')].find(one => one.textContent === label) as HTMLButtonElement).click())

it('abandons a card from its inspector with the request the board makes', async () => {
  const teamIntent = vi.fn().mockResolvedValue(undefined)
  const view = await mountScene('running', sceneStore('running', { teamIntent }), {})
  try {
    await press('Abandon card…', view.container)
    expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain('Abandon card #4?')
    expect(teamIntent).not.toHaveBeenCalled()
    await press('Abandon card')
    // The board's own menu calls `teamIntent(room, id, 'abandon')` and nothing else.
    expect(teamIntent).toHaveBeenCalledTimes(1)
    expect(teamIntent).toHaveBeenCalledWith('overview-team', 4, 'abandon')
  } finally { view.close() }
})
it('reads what the Run still leaves open for the person it asks, and only then', async () => {
  const fixture = runFixture('person')
  const execution = { ...fixture.execution, findings: { version: 1, budget: { rounds: 3, withoutProgress: 2 }, closedRounds: [], idleRounds: 0, series: [] } as never }
  const rows = runFixture('findings').findings!.slice(0, 1)
  const request = vi.fn(async (method: string, _params?: unknown) => method === 'finding/list'
    ? { goal: execution.goal, stamp: 's', rows, next: null, totals: { all: 4, open: 1, blocking: 0 }, problem: null } : null)
  const store = storeWith(snapshot => ({ teams: new Map([['overview-team', { ...snapshot.teams.get('overview-team')!, intents: fixture.cards }]]), flowExecutions: new Map([[execution.id, execution]]) }), { transport: { request } })
  const lists = () => request.mock.calls.filter(([method]) => method === 'finding/list')
  const other = await mountScene('person', store, { execution, selectedRow: 'card-3-3' })
  try { expect(lists()).toEqual([]) } finally { other.close() }
  const view = await mountScene('person', store, { execution, onPickAttempt: () => {} })
  try {
    expect(lists()).toEqual([['finding/list', { goal: execution.goal, run: execution.id, filter: 'open' }]])
    expect(view.container.querySelector('[aria-label="Findings still open"]')?.textContent).toContain(rows[0]!.title)
  } finally { view.close() }
})
it('waits for findings when a person step selected before opening gets its card', async () => {
  const fixture = runFixture('person')
  const execution = { ...fixture.execution, findings: { version: 1 as const, budget: { rounds: 3, withoutProgress: 2 }, closedRounds: [], idleRounds: 0, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null } }
  const before = { ...execution, rounds: execution.rounds.slice(0, -1) }
  const cards = fixture.cards.slice(0, -1)
  const rows = runFixture('findings').findings!.slice(0, 1)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const request = vi.fn(async (method: string) => {
    if (method !== 'finding/list') return null
    await pending
    return { goal: execution.goal, stamp: 's', rows, next: null, totals: { all: 1, open: 1, blocking: 0 }, problem: null }
  })
  const store = (opened: boolean) => storeWith(snapshot => ({
    teams: new Map([[execution.goal, { ...snapshot.teams.get(execution.goal)!, intents: opened ? fixture.cards : cards }]]),
    flowExecutions: new Map([[execution.id, opened ? execution : before]]),
  }), { transport: { request } })
  const select = vi.fn()
  const view = await mount(store(false), { drawFlow: true, unified: true, execution: before, model: runTimeline({ execution: before, cards }),
    selectedRow: null, onSelect: select, onPickAttempt: () => {} })
  try {
    act(() => view.container.querySelector<HTMLButtonElement>('[data-slot="run-flow-section"] button[data-step-row="person"]')!.click())
    expect(select).toHaveBeenCalledWith('step:person')
    const selectedRow = 'step:person'
    await view.show({ selectedRow })
    expect(view.container.textContent).toContain('This step has not opened a round.')
    expect(request).not.toHaveBeenCalledWith('finding/list', expect.anything())
    await view.show({ selectedRow, execution, model: runTimeline({ ...fixture, execution }) }, store(true))
    const answer = () => view.container.querySelector<HTMLButtonElement>('[aria-label="Your answer"] button')
    const left = () => view.container.querySelector('[aria-label="Findings still open"]')?.textContent
    expect(answer()?.disabled).toBe(true)
    expect(left()).toContain('Reading findings…')
    await act(async () => release())
    expect(left()).toContain(rows[0]!.title)
    expect(answer()?.disabled).toBe(false)
  } finally { view.close() }
})
it('leaves the keyed abandon question for the Run’s stop question without abandoning its card', async () => {
  const teamIntent = vi.fn()
  const onStop = vi.fn()
  const view = await mountScene('running', sceneStore('running', { teamIntent }), { onStop })
  try {
    await press('Abandon card…', view.container)
    await press('Stop the run instead')
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull()
    expect(onStop).toHaveBeenCalledOnce()
    expect(teamIntent).not.toHaveBeenCalled()
  } finally { view.close() }
})
it('answers a person\'s step from its inspector with the request the board makes', async () => {
  const teamIntent = vi.fn().mockResolvedValue(undefined)
  const onPickAttempt = vi.fn()
  const view = await mountScene('person', sceneStore('person', { teamIntent }), { onPickAttempt })
  try {
    await press('Approved', view.container)
    expect(teamIntent).toHaveBeenCalledWith('overview-team', 4, 'done', undefined, 'approved')
  } finally { view.close() }
})
it('keeps a person\'s step as text when the pane gives it no way to the board', async () => {
  const view = await mountScene('person', sceneStore('person'), {})
  try { expect([...view.container.querySelectorAll('button')].map(one => one.textContent)).not.toContain('Approved') } finally { view.close() }
})
it('gives the note written in the inspector as the context the next round reads', async () => {
  const teamIntent = vi.fn().mockResolvedValue(undefined)
  const view = await mountScene('person', sceneStore('person', { teamIntent }), { onPickAttempt: () => {} })
  try {
    const note = view.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Note"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => { setter.call(note, 'Looks right.'); note.dispatchEvent(new Event('input', { bubbles: true })) })
    await press('Approved', view.container)
    expect(teamIntent).toHaveBeenCalledWith('overview-team', 4, 'done', undefined, 'approved', 'Looks right.')
  } finally { view.close() }
})

it('uses the separately read check history for the Flow count and keeps incomplete history unknown', async () => {
  const attempts = new Map([[2, [1000, 2000].map((at, i) => ({ id: `result-${i + 1}`, at, n: i + 1, commit: '3f9a1c', exit: 0, timedOut: false, outcome: 'passes', tail: 'Passed' }))]])
  const view = await mount(storeWith(), { drawFlow: true, view: 'flow', attempts })
  try {
    const check = () => view.container.querySelector('[data-step="verify"]')!
    expect(check().textContent).toContain('×2')
    await view.show({ incompleteAttempts: new Set([2]) })
    expect(check().textContent).not.toContain('×2')
    expect(view.container.querySelector('[data-step-row="verify"] [title="Run count unavailable"]')?.textContent).toBe('—')
  } finally { view.close() }
})


it('keeps a check count unknown when a failed refresh retains older results, and restores it after recovery', async () => {
  const attempts = new Map([[2, [1000, 2000].map((at, i) => ({ id: `result-${i + 1}`, at, n: i + 1, commit: '3f9a1c', exit: 0, timedOut: false, outcome: 'passes', tail: 'Passed' }))]])
  const view = await mount(storeWith(), { drawFlow: true, view: 'flow', attempts })
  try {
    const check = () => view.container.querySelector('[data-step="verify"]')!
    expect(check().textContent).toContain('×2')
    await view.show({ attemptsRead: 'failed' })
    expect(check().textContent).not.toContain('×2')
    expect(view.container.querySelector('[data-step-row="verify"] [title="Run count unavailable"]')?.textContent).toBe('—')
    await view.show({ attemptsRead: undefined })
    expect(check().textContent).toContain('×2')
    expect(view.container.querySelector('[data-step-row="verify"] [data-slot="list-row-trail"]')?.textContent).toContain('2 runs')
    expect(view.container.querySelector('[data-step-row="verify"] [title="Run count unavailable"]')).toBeNull()
  } finally { view.close() }
})


it('omits check retry in a wrapped Team even while its Run still reads running', async () => {
  const fixture = runFixture('running')
  const store = storeWith(snapshot => {
    const goal = snapshot.goals.get(fixture.execution.goal)!
    return { goals: new Map([[goal.goal.id, { ...goal, goal: { ...goal.goal, state: 'wrapped' } }]]) }
  })
  const view = await mount(store, { execution: fixture.execution, model: runTimeline(fixture), selectedRow: 'check-2-2' })
  try {
    const inspector = view.container.querySelector('[data-slot="run-inspector"]')!
    expect(inspector.textContent).toContain('This Team is wrapped')
    expect([...inspector.querySelectorAll('button')].some(one => one.textContent === 'Run again…')).toBe(false)
  } finally { view.close() }
})

it('names the current Run view beside Stop and preserves stopping', async () => {
  const onStop = vi.fn()
  const view = await mount(storeWith(), { ...flowing, onStop, execution: { ...runFixture('running').execution, state: 'running' } })
  try {
    // The bar takes the act; which half is on stands over the view.
    const buttons = [...view.container.querySelectorAll<HTMLButtonElement>(':is([data-slot="work-view-row"], [data-bar-act]) button')]
    expect(buttons.map(button => button.textContent)).toEqual(['Stop run…', 'Timeline'])
    expect(view.container.querySelector('button[title="View"]')).toBeNull()
    await choice(view.container, 'Flow').click()
    expect(view.container.querySelector('button[title="Flow"]')).not.toBeNull()
    act(() => buttons[0]!.click())
    expect(onStop).toHaveBeenCalledOnce()
  } finally { view.close() }
})

it('unifies the recorded Flow and concise recent activity without a Flow or Timeline view picker', async () => {
  const view = await mount(storeWith(), { drawFlow: true, unified: true, selectedRow: null })
  try {
    expect(view.container.querySelector('[data-slot="run-flow"]')).not.toBeNull()
    expect(view.container.querySelector('[data-presentation="activity"]')).not.toBeNull()
    expect(view.container.querySelector('[aria-label="Run timeline"]')).toBeNull()
    expect([...view.container.querySelectorAll('button')].some(button => button.textContent === 'Flow' || button.textContent === 'Timeline')).toBe(false)
    act(() => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Full record')!.click())
    expect(view.container.querySelector('[aria-label="Run timeline"]')).not.toBeNull()
  } finally { view.close() }
})

it('opens the linked Reviewer chat from the Flow and selects its record from recent activity', async () => {
  const store = storeWith()
  const fixture = runFixture('complete')
  const goal = store.getSnapshot().goals.get(fixture.execution.goal)!
  const reviewer = goal.members.find(member => member.id === 'seat-1')!
  const openSeat = vi.fn()
  const select = vi.fn()
  const view = await mount(store, { drawFlow: true, unified: true, selectedRow: null, onOpenSeat: openSeat, onSelect: select })
  try {
    const step = view.container.querySelector<HTMLButtonElement>('[data-slot="run-flow"] button[data-step-row="reviewer"]')!
    const row = view.container.querySelector<HTMLButtonElement>('button[data-presentation="activity"][data-step-row="reviewer"]')!
    expect(row.querySelector('[data-slot="list-row-title"]')?.textContent).toBe('Reviewer')
    act(() => step.click())
    act(() => row.click())
    expect(openSeat.mock.calls).toEqual([[`${reviewer.session.runtime}\0${reviewer.session.sessionId}`]])
    expect(select).toHaveBeenCalledExactlyOnceWith('card-3-3')
  } finally { view.close() }
})

it('reveals a selected older round in the unified full record', async () => {
  const fixture = runFixture('attempts')
  const view = await mount(storeWith(), { execution: fixture.execution, model: runTimeline(fixture), unified: true, drawFlow: true, selectedRow: 'card-1-1' })
  try {
    const toggle = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'Recent activity')!
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    expect(view.container.querySelector('[data-row="card-1-1"]')).not.toBeNull()
  } finally { view.close() }
})

it('opens the exact recorded person card when choosing its Flow step', async () => {
  const fixture = runFixture('person'), select = vi.fn()
  const view = await mount(storeWith(), { drawFlow: true, unified: true, execution: fixture.execution, model: runTimeline(fixture), onSelect: select })
  try {
    const person = view.container.querySelector<HTMLButtonElement>('button[data-step-row="person"]')!
    act(() => person.click())
    expect(select).toHaveBeenCalledWith('person-4-4')
  } finally { view.close() }
})

it('shows an unlinked agent step’s card in Details when chosen in the Flow drawing (#2952)', async () => {
  const fixture = runFixture('person'), select = vi.fn()
  const props = { drawFlow: true, unified: true, execution: fixture.execution, model: runTimeline(fixture), onSelect: select }
  const view = await mount(storeWith(() => ({ teams: new Map(), goals: new Map() })), props)
  try {
    const round = fixture.execution.rounds.find(one => fixture.execution.document.flow.roles.some(role => role.id === one.role && role.kind === 'agent'))!
    act(() => view.container.querySelector<HTMLButtonElement>(`button[data-step-row="${round.role}"]`)!.click())
    const chosen = select.mock.calls.at(-1)![0] as string
    const details = document.createElement('div'), root = createRoot(details)
    act(() => root.render(<RunInspector input={fixture} seats={[]} selectedRow={chosen} inspectionOnly />))
    const card = fixture.execution.rounds.filter(one => one.role === round.role).at(-1)!.cards[0]!
    expect(details.textContent).toContain(`#${card} · ${fixture.cards.find(one => one.id === card)!.title}`)
    act(() => root.unmount())
  } finally { view.close() }
})

it('compares only the linked Runs, their recorded sources, settings and card-scoped checks from Run details', async () => {
  const fixture = runFixture('complete')
  const original = { ...fixture.execution, id: 'first', base: { remote: 'origin', branch: 'main', at: 'aaa1111' },
    overrides: { writer: [{ runtime: 'alpha', model: 'Quick' }] } }
  const execution = { ...original, id: 'second', continues: original.id, state: 'stopped' as const,
    base: { ...original.base, at: 'bbb2222' }, overrides: { writer: [{ runtime: 'alpha', model: 'Thorough' }] },
    rounds: [{ ...original.rounds[1]!, cards: [20] }] }
  const earlierCheck = fixture.evidence.cards[0]!
  const evidence = { ...fixture.evidence, cards: [earlierCheck, { ...earlierCheck, card: 20, facts: [{ ...earlierCheck.facts[0]!,
    record: { ...earlierCheck.facts[0]!.record, id: 'second-check', fact: { kind: 'check' as const, name: 'verify', run: 'pnpm verify', exit: 1, timedOut: false, dirty: true, at: 'bbb2222', tail: 'Retry failed' } } }] },
    { ...earlierCheck, card: 300, facts: [{ ...earlierCheck.facts[0]!, record: { ...earlierCheck.facts[0]!.record,
      fact: { kind: 'check' as const, name: 'unrelated check', run: 'another test', exit: 0, timedOut: false, dirty: false, at: 'xyz', tail: '' } } }] }] }
  const source = vi.fn(async (id: string) => ({ source: 'same source', vars: { task: id === 'first' ? 'Original input' : 'Revised input' } }))
  const store = storeWith(() => ({ flowExecutions: new Map([[original.id, original], [execution.id, execution]]),
    boardEvidence: new Map([[execution.goal, evidence]]) }), { flowExecutionSource: source })
  const view = await mount(store, { execution, model: runTimeline({ ...fixture, execution }), selectedRow: 'run' })
  try {
    expect(source).not.toHaveBeenCalled()
    const compare = [...view.container.querySelectorAll('button')].find(one => one.textContent === 'Compare runs')
    expect(compare).toBeDefined()
    await act(async () => compare!.click())
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Original input')
    expect(dialog.textContent).toContain('Revised input')
    const changed = [...dialog.querySelectorAll('th[scope="row"]')].filter(one => one.textContent?.includes('Changed'))
    expect(changed.map(one => one.textContent?.toLowerCase())).toEqual(expect.arrayContaining(['taskchanged', 'writer seatschanged']))
    expect(dialog.textContent).toContain('Quick')
    expect(dialog.textContent).toContain('Thorough')
    expect(dialog.textContent).toContain('aaa1111')
    expect(dialog.textContent).toContain('bbb2222')
    expect(dialog.textContent).toContain('Passed')
    expect(dialog.textContent).toContain('Failed')
    expect(dialog.textContent).toContain('Exit 0')
    expect(dialog.textContent).toContain('Exit 1')
    expect(dialog.textContent).toContain('Uncommitted changes')
    expect(dialog.textContent).not.toContain('unrelated check')
    expect(source.mock.calls.map(([id]) => id).sort()).toEqual(['first', 'second'])
  } finally { view.close() }
})

it('keeps available evidence when the earlier saved inputs or check records are unavailable', async () => {
  const fixture = runFixture('complete')
  const original = { ...fixture.execution, id: 'first' }
  const execution = { ...original, id: 'second', continues: original.id }
  const store = storeWith(() => ({ flowExecutions: new Map([[original.id, original]]), boardEvidence: new Map(),
    boardEvidenceFailed: new Set([execution.goal]) }), {
    flowExecutionSource: async (id: string) => { if (id === original.id) throw new Error('Missing original source')
      return { source: 'new source', vars: { task: 'Available successor input' } } },
  })
  const view = await mount(store, { execution, model: runTimeline({ ...fixture, execution }), selectedRow: 'run' })
  try {
    const compare = [...view.container.querySelectorAll('button')].find(one => one.textContent === 'Compare runs')
    expect(compare).toBeDefined()
    await act(async () => compare!.click())
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Saved inputs unavailable')
    expect(dialog.textContent).toContain('Available successor input')
    expect(dialog.textContent).toContain('Check evidence unavailable')
    expect(dialog.textContent).not.toContain('No checks recorded')
  } finally { view.close() }
})

it('requests uncached board evidence on opening a standalone comparison and settles an unavailable read', async () => {
  const fixture = runFixture('complete')
  const original = { ...fixture.execution, id: 'original' }
  const execution = { ...original, id: 'successor', continues: original.id }
  const loadBoardEvidence = vi.fn(async () => {})
  const store = storeWith(() => ({ flowExecutions: new Map([[original.id, original]]), boardEvidence: new Map() }),
    { loadBoardEvidence, flowExecutionSource: async () => ({ source: 'saved', vars: {} }) })
  const view = await mount(store, { execution, model: runTimeline({ ...fixture, execution }), selectedRow: 'run' })
  try {
    expect(loadBoardEvidence).not.toHaveBeenCalled()
    await act(async () => [...view.container.querySelectorAll('button')].find(one => one.textContent === 'Compare runs')!.click())
    expect(loadBoardEvidence).toHaveBeenCalledExactlyOnceWith(execution.goal)
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain('Check evidence unavailable')
  } finally { view.close() }
})

/** A person's step that was sent back for another review, and the step asked again once that review is in. */
const sentBackForReview = (again = false) => {
  const fixture = runFixture('person')
  const rounds = fixture.execution.rounds.map(round => round.n === 4 ? { ...round, state: 'closed' as const, personRequested: 4 } : round)
  const reviewer = { n: 5, role: 'reviewer', cards: [5], seats: ['seat-1'], evidence: [], cause: 'after:4: review-again', state: again ? 'closed' as const : 'running' as const, personRequested: 4 }
  const asked = { n: 6, role: 'person', cards: [6], seats: [], evidence: [], cause: 'after:5:approved', state: 'running' as const, personRequested: 4 }
  const execution = { ...fixture.execution, rounds: [...rounds, reviewer, ...(again ? [asked] : [])] }
  const cards = [...fixture.cards.map(card => card.id === 4 ? { ...card, state: 'abandoned' as const, note: 'Sent back for another review' } : card),
    { ...fixture.cards[2]!, id: 5, state: again ? 'done' as const : 'claimed' as const, outcome: again ? 'approve' : null },
    ...(again ? [{ ...fixture.cards[3]!, id: 6, state: 'open' as const }] : [])]
  return { ...fixture, execution, cards }
}
const following = () => {
  const storeOf = (source: ReturnType<typeof runFixture>) => storeWith(snapshot => ({
    teams: new Map([...snapshot.teams].map(([id, team]) => [id, { ...team, intents: source.cards }])),
  }))
  const before = runFixture('person'), waiting = sentBackForReview(), asked = sentBackForReview(true)
  // One window: the same store object, whose snapshot moves on as the Run does.
  let now = storeOf(before)
  const store = new Proxy({} as AppStore, { get: (_target, key) => Reflect.get(now, key) })
  const onSelect = vi.fn()
  const to = (source: typeof before, selectedRow: string) => {
    now = storeOf(source)
    return { execution: source.execution, model: runTimeline(source), selectedRow, onSelect }
  }
  return { before, waiting, asked, store, to, onSelect }
}

it('Details, standing on a step that sent its work back, goes on to the new one when it opens', async () => {
  const run = following()
  const view = await mount(run.store, run.to(run.before, 'person-4-4'))
  try {
    await view.show(run.to(run.waiting, 'person-4-4'))
    expect(run.onSelect).not.toHaveBeenCalled()
    await view.show(run.to(run.asked, 'person-4-4'))
    expect(run.onSelect).toHaveBeenCalledExactlyOnceWith('person-6-6')
  } finally { view.close() }
})

it('Details stays where the person put it, and on an old step they go back to', async () => {
  const run = following()
  const view = await mount(run.store, run.to(run.before, 'person-4-4'))
  try {
    await view.show(run.to(run.waiting, 'card-3-3'))
    await view.show(run.to(run.asked, 'card-3-3'))
    expect(run.onSelect).not.toHaveBeenCalled()
    // Chosen again once the new step is there: it is the record they want.
    await view.show(run.to(run.asked, 'person-4-4'))
    expect(run.onSelect).not.toHaveBeenCalled()
  } finally { view.close() }
})

it('a sent-back step reads in Details as the Flow reads it, and never Abandoned', async () => {
  const details = async (source: ReturnType<typeof sentBackForReview>) => {
    const store = storeWith(snapshot => ({ teams: new Map([...snapshot.teams].map(([id, team]) => [id, { ...team, intents: source.cards }])) }))
    const view = await mount(store, { execution: source.execution, model: runTimeline(source), selectedRow: 'person-4-4' })
    const text = view.container.querySelector('[data-slot="run-inspector"]')!.textContent!
    view.close()
    return text
  }
  const waiting = await details(sentBackForReview())
  expect(waiting).toContain('Not started')
  expect(waiting).toContain('Sent back for another review')
  expect(waiting).not.toMatch(/Abandoned|0 of 1 answered/)
  // Once the step has been asked again, the old card is history and says what was done with it.
  const asked = await details(sentBackForReview(true))
  expect(asked).not.toMatch(/Not started|Abandoned|0 of 1 answered/)
  expect(asked).toContain('Sent back for another review')
})

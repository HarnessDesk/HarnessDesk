import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentEntry, InsightReport } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { AgentSeatCosts } from './AgentSeatCosts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement; let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

const entry = {
  id: 'reviewer', origin: 'project', path: '/repo/.harnessdesk/agents/reviewer/AGENT.md', digest: 'same', shadows: [], problems: [],
  definition: { id: 'reviewer', name: 'Reviewer', description: '', permission: 'read', answers: [], produces: [], skills: [], brief: 'review', prefer: [{ runtime: 'runtime', model: 'expensive' }, { runtime: 'runtime', model: 'cheap' }] },
} as unknown as AgentEntry
const metric = (value: number | null) => ({ value, quality: value === null ? 'unknown' as const : 'exact' as const, unit: 'usd' as const, basis: 'vendorMetered' as const, sourceIds: ['source'], coverage: value === null ? 'none' as const : 'complete' as const, missing: [] })
const report = (): InsightReport => ({
  id: 'report', generatedAt: 10, query: { root: '/repo', from: 0, to: 10 }, goal: null, receipt: null,
  goals: [{ id: 'goal-1', root: '/repo', sentence: 'Review one', state: 'wrapped' } as never],
  seats: [
    { id: 'left', agent: { id: 'reviewer', name: 'Reviewer', origin: 'project' }, briefDigest: 'same', seat: { runtime: 'runtime', model: 'expensive' }, seatLabel: 'Expensive', board: 'goal-1', checkout: { project: '/repo' }, session: { runtime: 'runtime', sessionId: 'left' }, openedAt: 0, closed: null },
    { id: 'right', agent: { id: 'reviewer', name: 'Reviewer', origin: 'project' }, briefDigest: 'same', seat: { runtime: 'runtime', model: 'cheap' }, seatLabel: 'Cheap', board: 'goal-1', checkout: { project: '/repo' }, session: { runtime: 'runtime', sessionId: 'right' }, openedAt: 0, closed: null },
  ] as never,
  totals: { usd: metric(12), tokens: { ...metric(null), unit: 'tokens', basis: 'observed' }, activeMs: { ...metric(null), unit: 'milliseconds', basis: 'unknown' }, turns: { ...metric(2), unit: 'count', basis: 'observed' } }, elapsedMs: { ...metric(null), unit: 'milliseconds', basis: 'unknown' },
  breakdowns: [], sources: [{ id: 'source', kind: 'corpus', label: 'Transcript', observedAt: 0, checkedAt: 10, stale: false, problem: null }], recordedSpend: [], provenance: { state: 'available', note: '' }, gaps: [],
})

it('reads and reviews historical seats for the physical non-Git project opened through an alias', async () => {
  const workspace = { path: '/work/selected', realPath: '/repo', folderIdentity: 'original', name: 'selected', lastOpenedAt: 1 }
  const readAgentInsight = vi.fn(async (project?: string) => project === workspace.realPath ? report() : { ...report(), seats: [] })
  const previewInsightOrder = vi.fn(async () => ({ stamp: null, current: [], proposed: [], labels: [], report: { leftPerGoalUsd: metric(null), sources: [] } }))
  const snapshot = { ...emptySnapshot(), workspace }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  expect(container.textContent).toContain('Expensive')
  const order = [...container.querySelectorAll('button')].find(button => button.textContent === 'Order by cost')!
  expect(order.disabled).toBe(false)
  await act(async () => order.click())
  expect(previewInsightOrder).toHaveBeenCalledWith(expect.objectContaining({ root: '/repo', goals: ['goal-1'] }))
})

it('asks to reopen an unavailable selection without reading unrelated historical costs', async () => {
  const workspace = { path: '/work/previous', name: 'previous', requiresOpen: true as const, lastOpenedAt: 1 }
  const readAgentInsight = vi.fn(async () => report())
  const snapshot = { ...emptySnapshot(), workspace }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  expect(readAgentInsight).not.toHaveBeenCalled()
  expect(container.textContent).toMatch(/reopen the project/i)
  expect(container.textContent).not.toContain('Expensive')
})

it('closes a reviewed local order when a new folder identity is selected at the same path', async () => {
  const workspace = { path: '/repo', realPath: '/repo', folderIdentity: 'first', name: 'repo', lastOpenedAt: 1 }
  let snapshot = { ...emptySnapshot(), workspace }
  const store = {
    subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight: async () => report(),
    previewInsightOrder: async () => ({ stamp: 'first', proposed: [], labels: [], report: { leftPerGoalUsd: metric(1), sources: [] } }),
  } as unknown as AppStore
  const render = () => act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await render()
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Order by cost')!.click())
  expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  snapshot = { ...snapshot, workspace: { ...workspace, folderIdentity: 'second' } }
  await render()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('offers an explicit reviewed order only for two historical candidates with a shared completed Goal', async () => {
  const readAgentInsight = vi.fn(async () => report())
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } }, seating: { revision: 0, path: '/tmp/seating.json', entries: [{ id: 'reviewer', seats: entry.definition!.prefer }], problems: [] } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder: vi.fn(), applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})
  const order = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Order by cost')
  expect(order).toBeTruthy()
  expect(order?.hasAttribute('disabled')).toBe(false)
  expect(container.textContent).toContain('Expensive')
  expect(readAgentInsight).toHaveBeenCalledWith('/repo', 'reviewer', 'project')
})

it.each([
  { label: 'no override', override: null },
  { label: 'an override that can be removed during review', override: [entry.definition!.prefer[1]!, { runtime: 'unmeasured' }, entry.definition!.prefer[0]!] },
])('sends the Agent’s defaults and compares the selected seats with $label', async ({ override }) => {
  const readAgentInsight = vi.fn(async () => report())
  const previewInsightOrder = vi.fn(async () => ({ stamp: 'swap', expiresAt: 20, current: entry.definition!.prefer, proposed: [...entry.definition!.prefer].reverse(), labels: ['Expensive', 'Cheap'], report: { leftPerGoalUsd: metric(12), sources: [] }, reason: null }))
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } }, seating: { revision: 0, path: '/tmp/seating.json', entries: override ? [{ id: entry.id, seats: override }] : [], problems: [] } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder, applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})
  const order = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Order by cost')
  await act(async () => order?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  const selected = override ?? entry.definition!.prefer
  expect(previewInsightOrder).toHaveBeenCalledWith(expect.objectContaining({
    current: entry.definition!.prefer,
    left: expect.objectContaining({ seat: selected[0] }),
    right: expect.objectContaining({ seat: selected.at(-1) }),
  }))
})

it('shows the actual current order beside a reviewed swap', async () => {
  const readAgentInsight = vi.fn(async () => report())
  const previewInsightOrder = vi.fn(async () => ({
    stamp: 'swap', expiresAt: 20, current: entry.definition!.prefer, proposed: [...entry.definition!.prefer].reverse(), labels: ['Expensive', 'Cheap'],
    report: { leftPerGoalUsd: metric(12), sources: [] }, reason: null,
  }))
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } }, seating: { revision: 0, path: '/tmp/seating.json', entries: [{ id: 'reviewer', seats: entry.definition!.prefer }], problems: [] } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder, applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})
  const order = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Order by cost')
  await act(async () => order?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await act(async () => {})
  expect(previewInsightOrder).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain('Current orderExpensive, Cheap')
  expect(document.body.textContent).toContain('Proposed ordercheap, expensive')
})

it('keeps an unavailable historical source visible when the Agent has no Seats', async () => {
  const unavailable = {
    ...report(),
    seats: [],
    sources: [{ id: 'unavailable-source', kind: 'corpus' as const, label: 'Recorded usage', observedAt: null, checkedAt: 10, stale: false, problem: 'Recorded usage is unavailable.' }],
  }
  const readAgentInsight = vi.fn(async () => unavailable)
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder: vi.fn(), applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})
  expect(container.textContent).toContain('No historical Seats were recorded')
  expect(container.textContent).toContain('Recorded usage')
  expect(container.textContent).toContain('Unavailable')
  expect(container.textContent).toContain('Recorded usage is unavailable.')
})

it('wraps the empty-state reason sentence instead of clipping it', async () => {
  const empty = { ...report(), seats: [] }
  const readAgentInsight = vi.fn(async () => empty)
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder: vi.fn(), applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})

  const row = [...container.querySelectorAll('[data-wrap]')].find((el) => el.textContent === 'Unknown historical usage stays unassigned.')
  expect(row).toBeTruthy()
})

it('keeps generic historical gaps visible beside partial Agent Seats', async () => {
  const partial = { ...report(), gaps: ['Some historical usage is unavailable.'] }
  const readAgentInsight = vi.fn(async () => partial)
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder: vi.fn(), applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})
  expect(container.textContent).toContain('Expensive')
  expect(container.textContent).toContain('Some historical usage is unavailable.')
})

it('wraps every unavailable source’s full failure sentence instead of clipping it, one row per source', async () => {
  const longSentence = 'Recorded usage is unavailable because the folder that holds this Agent’s own transcripts could not be opened for reading on this machine.'
  const secondSentence = 'A second, differently unavailable recorded usage source.'
  const multiFailure = {
    ...report(),
    seats: [],
    sources: [
      { id: 'unavailable-one', kind: 'corpus' as const, label: 'Recorded usage', observedAt: null, checkedAt: 10, stale: false, problem: longSentence },
      { id: 'unavailable-two', kind: 'corpus' as const, label: 'Recorded usage', observedAt: null, checkedAt: 10, stale: false, problem: secondSentence },
    ],
  }
  const readAgentInsight = vi.fn(async () => multiFailure)
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder: vi.fn(), applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})

  // `data-wrap` is what the stylesheet keys on to let a sentence run to a
  // second line instead of being ellipsised — see Row's description, which wraps unless it is a name or a path (`truncateDesc`). The
  // empty-state row (no historical Seats, since `seats` is empty here) wraps
  // its own reason too, and sits first in the card.
  const wrapped = [...container.querySelectorAll('[data-wrap]')]
  expect(wrapped.map((el) => el.textContent)).toEqual(['Unknown historical usage stays unassigned.', longSentence, secondSentence])
})

it('keeps a group-level gap note outside the Rows card rather than flush against it', async () => {
  const withGapAndFailure = {
    ...report(),
    seats: [],
    sources: [{ id: 'unavailable', kind: 'corpus' as const, label: 'Recorded usage', observedAt: null, checkedAt: 10, stale: false, problem: 'Recorded usage is unavailable.' }],
    gaps: ['Some historical usage is unavailable.'],
  }
  const readAgentInsight = vi.fn(async () => withGapAndFailure)
  const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight, previewInsightOrder: vi.fn(), applyInsightOrder: vi.fn() } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  await act(async () => {})

  const note = [...container.querySelectorAll('[data-slot="note"]')].find((el) => el.textContent === 'Some historical usage is unavailable.')
  expect(note).toBeTruthy()
  // The failed-source row's wrapped desc span sits, by Row's own fixed
  // markup, three levels below the Rows card: the desc span, inside
  // rowText, inside the row itself, inside the card — not a guess at a
  // hashed CSS-module class name.
  const wrappedDesc = container.querySelector('[data-wrap]')
  expect(wrappedDesc).toBeTruthy()
  const card = wrappedDesc!.parentElement!.parentElement!.parentElement!
  expect(card.contains(note!)).toBe(false)
})


it('shares the normal cohort note and keeps missing briefs with their Seats', async () => {
 const base = report()
 const seats = [...base.seats, { ...base.seats[0]!, id: 'missing', seatLabel: 'Missing brief', briefDigest: null }]
 const shown = withSeatNotes({ ...base, seats }, ['Recorded brief cohort', 'Recorded brief cohort', 'Brief cohort unavailable'])
 const snapshot = { ...emptySnapshot(), workspace: { path: '/repo', name: 'repo', lastOpenedAt: 0, repo: { root: '/repo' } } }
 const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight: vi.fn(async () => shown) } as unknown as AppStore
 await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
 expect([...container.querySelectorAll('[data-slot="note"]')].filter(note => note.textContent === 'Recorded brief cohort')).toHaveLength(1)
 const rows = [...container.querySelectorAll('[data-slot="row"]')]
 expect(rows).toHaveLength(3)
 for (const row of rows) expect(row.textContent).not.toContain('Recorded brief cohort')
 expect(container.textContent).toContain('Missing briefBrief cohort unavailable')
})

const withSeatNotes = (base: InsightReport, notes: readonly (string | null)[]): InsightReport => ({
 ...base, breakdowns: [{ dimension: 'seat', reason: null, unattributed: base.totals,
   rows: base.seats.map((seat, index) => ({ key: seat.id, seat: seat.id, label: seat.seatLabel, goal: seat.board, session: null, message: null,
     amounts: base.totals, elapsedMs: base.elapsedMs, note: notes[index] ?? null })),
 }],
})

it('reads varying cohort notes from the host seat rows, including a third state', async () => {
 const shown = withSeatNotes(report(), ['Historical brief changed', null])
 const snapshot = emptySnapshot()
 const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight: vi.fn(async () => shown) } as unknown as AppStore
 await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
 const rows = [...container.querySelectorAll('[data-slot="row"]')]
 expect(rows[0]?.textContent).toContain('Historical brief changed')
 expect(rows[1]?.textContent).not.toContain('Historical brief changed')
 expect(container.textContent).not.toContain('Recorded brief cohort')
})

it('shares an all-missing cohort note outside the historical Seat rows', async () => {
 const base = report()
 const shown = withSeatNotes({ ...base, seats: base.seats.map(seat => ({ ...seat, briefDigest: null })) }, ['Brief cohort unavailable', 'Brief cohort unavailable'])
 const snapshot = emptySnapshot()
 const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight: vi.fn(async () => shown) } as unknown as AppStore
 await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
 for (const row of container.querySelectorAll('[data-slot="row"]')) expect(row.textContent).not.toContain('Brief cohort unavailable')
 expect([...container.querySelectorAll('[data-slot="note"]')].filter(note => note.textContent === 'Brief cohort unavailable')).toHaveLength(1)
})

it('groups identical historical costs and gives the scan limit without a range instruction', async () => {
  const base = report()
  const seat = base.seats[0]!
  const seats = [seat, { ...seat, id: 'duplicate' }, { ...seat, id: 'paid' }, { ...seat, id: 'paid-again' }]
  const shown = withSeatNotes({ ...base, seats, gaps: ['Insight stopped at 64 MiB of source data. Choose a narrower range.'] }, [])
  const seatBreakdown = shown.breakdowns[0]!
  const result = { ...shown, breakdowns: [{ ...seatBreakdown, rows: seatBreakdown.rows.map((row, index) => ({
    ...row, amounts: { ...row.amounts, usd: metric(index < 2 ? null : 12) },
  })) }] }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readAgentInsight: async () => result } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><AgentSeatCosts entry={entry} /></StoreProvider>))
  expect([...container.querySelectorAll('[data-slot="row"]')].map(row => row.textContent)).toEqual([
    'ExpensiveNo cost recorded', 'Expensive$12.00',
  ])
  expect(container.textContent).toContain('Insight stopped at 64 MiB of source data.')
  expect(container.textContent).not.toContain('Choose a narrower range')
})

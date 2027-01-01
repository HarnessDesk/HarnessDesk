import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GoalReceipt as Receipt } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import stylesSettings from '../design/patterns/Settings.module.css'
import { GoalReceipt } from './GoalReceipt'
import { overviewReport } from '../preview/team-overview-fixture'
import { teamRecordStore } from '../preview/frames-team-record'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement; let root: Root
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container) })
afterEach(() => { act(() => root.unmount()); container.remove() })

it('keeps partial answers, retained lanes and gaps explicit while escaping hostile text', () => {
  const receipt = {
    version: 1, id: 'r1', goal: 'g1', sentence: 'Ship', wrappedAt: 4, summary: '<img src=x onerror=alert(1)>',
    cards: [{ id: 1, resolution: 'dropped', reason: 'Out of scope' }], seats: ['seat-1'], evidence: ['fact-1'],
    answers: [{ seat: 'seat-1', session: { runtime: 'codex', sessionId: 's1' }, turn: 't1', text: '<script>bad()</script>', partial: true, stopReason: 'cancelled' }],
    lanes: [{ lane: 'l1', cwd: '/repo/lane', dirty: true, retained: true }], revisions: [{ cwd: '/repo', head: null, dirty: null }], citations: [], gaps: ['Spend was not recorded.'],
  } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('script')).toBeNull()
  expect(container.textContent).toContain('<script>bad()</script>')
  expect(container.textContent).toContain('Partial · cancelled')
  expect(container.textContent).toContain('Dirty checkout retained')
  expect(container.textContent).toContain('Spend was not recorded.')
  expect(container.textContent).toContain('this page shows the Team as it was then')
  expect(container.querySelector('input, select, textarea')).toBeNull()
})

const baseReceipt = {
  version: 1, id: 'r1', goal: 'g1', sentence: 'Ship', wrappedAt: 4, summary: 'Finished.',
  cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [],
} as unknown as Receipt

it('keeps the recorded comparison disposition distinct from ordinary and historical dropped cards', () => {
  const receipt: Receipt = { ...baseReceipt, cards: [
    { id: 1, title: 'Same title', resolution: 'dropped', reason: 'My edited reason', notKept: true },
    { id: 2, title: 'Same title', resolution: 'dropped', reason: 'Not kept after comparing the attempts.' },
  ] }
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  expect([...container.querySelectorAll('[data-slot="state-mark"]')].map(mark => [mark.textContent, mark.getAttribute('data-state')])).toEqual([['Not kept', 'quiet'], ['Dropped', 'quiet']])
})

it('a trigger Goal’s receipt keeps its origin and exact stop reason; an ordinary receipt names neither', () => {
  const receipt = {
    ...baseReceipt,
    intake: { trigger: 'review-pr', source: 'pull-request', label: 'from PR #12', stop: { reason: 'out of budget', detail: 'The daily cap was reached before this round closed.', at: 10 } },
  } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  expect(container.textContent).toContain('Opened from PR #12.')
  expect(container.textContent).toContain('Out of budget.')
  expect(container.textContent).toContain('The daily cap was reached before this round closed.')

  act(() => root.render(<GoalReceipt receipt={baseReceipt} root="/repo" />))
  expect(container.textContent).not.toContain('Opened from')
})

it('an old receipt with no findings field never claims none were found', () => {
  act(() => root.render(<GoalReceipt receipt={baseReceipt} root="/repo" />))
  expect(container.textContent).toContain('Not recorded')
  expect(container.textContent).not.toContain('None')
})

it('an explicitly empty version-1 receipt says so, distinctly from an old one', () => {
  const receipt = { ...baseReceipt, findings: { version: 1, evidence: [], findings: [], overrides: [] } } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  expect(container.textContent).toContain('None')
  expect(container.textContent).not.toContain('were not recorded')
})

it('a populated receipt shows a repair claim honestly and a person override without editing the finding', () => {
  const finding = {
    id: 'finding-0001', origin: { goal: 'g1', run: 'run-1', round: 2, card: 1, seat: 'seat-1', at: 'a'.repeat(40) },
    ownerGoal: 'g1', title: 'Off-by-one', body: '', category: 'ordinary', blocking: true, related: null, anchor: null,
    lifecycle: { state: 'repaired', confirmed: false, repairs: ['a'.repeat(40)] }, sequence: 2, evidence: ['ev-1'], posted: [],
    restored: false, problem: null,
  }
  const override = { by: 'person', run: 'run-1', round: 3, at: 'b'.repeat(40), findings: ['finding-0001'], reason: 'shipping with a tracked follow-up', decidedAt: 10 }
  const receipt = { ...baseReceipt, findings: { version: 1, evidence: ['ev-1'], findings: [finding], overrides: [override] } } as unknown as Receipt
  const opened: string[] = []
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" onOpenFinding={(id) => opened.push(id)} />))
  expect(container.textContent).toContain('Repair claimed · awaiting review')
  const row = [...container.querySelectorAll('button')].find(one => one.textContent?.includes('Off-by-one'))!
  expect(row.querySelector('[data-slot="row-title"]')?.textContent).toBe('Off-by-one')
  expect(row.querySelector('[title="#finding-0001"]')).not.toBeNull()
  expect(container.textContent).not.toContain('Repair accepted')
  expect(container.textContent).toContain('shipping with a tracked follow-up')
  act(() => row.click())
  expect(opened).toEqual(['finding-0001'])
})

it('says a long lifecycle whole at the finding row\'s end, never in the fixed icon mark', () => {
  const finding = {
    id: 'finding-0001', origin: { goal: 'g1', run: 'run-1', round: 2, card: 1, seat: 'seat-1', at: 'a'.repeat(40) },
    ownerGoal: 'g1', title: 'Off-by-one', body: '', category: 'ordinary', blocking: true, related: null, anchor: null,
    lifecycle: { state: 'repaired', confirmed: false, repairs: ['a'.repeat(40)] }, sequence: 2, evidence: ['ev-1'], posted: [],
    restored: false, problem: null,
  }
  const receipt = { ...baseReceipt, findings: { version: 1, evidence: ['ev-1'], findings: [finding], overrides: [] } } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  const rows = [...container.getElementsByClassName(stylesSettings.row!)]
  const target = rows.find((one) => one.textContent?.includes('Off-by-one'))!
  expect(target.querySelector('[data-slot="row-ctl"] [data-slot="state-mark"]')?.textContent).toBe('Repair claimed · awaiting review')
  expect(target.classList.contains(stylesSettings.rowRecord!)).toBe(true)
  expect(target.getElementsByClassName(stylesSettings.rowMark!)[0]?.querySelector('[data-slot="state-mark"]') ?? null).toBeNull()
})

/*
 * #875: "what each Seat answered" only means something if the reader can
 * tell which Seat that was without going and looking it up elsewhere — so
 * the receipt has to carry the name itself, not just the Seat's id.
 */
it('labels a Seat answer and its evidence by name, from the receipt’s own members — not a raw id', () => {
  const receipt = {
    version: 1, id: 'r1', goal: 'g1', sentence: 'Ship', wrappedAt: 4, summary: 'Done.',
    cards: [], seats: ['seat-1', 'seat-2'],
    members: [
      { seat: 'seat-1', agent: 'Code reviewer', seatLabel: 'Claude · Sonnet', model: 'Sonnet', ran: { on: [{ model: 'Sonnet', effort: null }, { model: 'Opus', effort: 'High' }], workedMs: 252_000 } },
      { seat: 'seat-2', agent: null, seatLabel: 'Codex · gpt-5.6' },
    ],
    evidence: ['fact-1', 'fact-2'],
    evidenceSeats: [
      { id: 'fact-1', seat: 'seat-1' },
      { id: 'fact-2', seat: null },
    ],
    answers: [
      { seat: 'seat-1', session: { runtime: 'claude-code', sessionId: 's1' }, turn: 't1', text: 'Two cases added. Six pass.', partial: false, stopReason: null },
      { seat: 'seat-2', session: { runtime: 'codex', sessionId: 's2' }, turn: 't2', text: 'Filed as blocked.', partial: false, stopReason: null },
    ],
    lanes: [], revisions: [], citations: [], gaps: [],
  } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  const text = container.textContent ?? ''
  // The model it last ran on, the other said too, and the time; what it was seated on only where no turn was kept.
  expect(text).toContain('Code reviewer · Claude · Opus · High, earlier Sonnet')
  expect(text).toContain('· 4m')
  expect(text).toContain('Codex · seated on gpt-5.6')
  expect(text).not.toContain('seat-1')
  expect(text).not.toContain('seat-2')
  // Evidence: named by the Seat that produced it when one did, and said to be
  // the desk's own when none did — an id either way is a reference, not the
  // headline.
  expect(text).toContain('fact-1')
  expect(text).toContain('fact-2')
  expect(text).toContain('Observed by the desk')
})

it('does not repeat an Agent name when the Seat label adds nothing', () => {
  const receipt = {
    ...baseReceipt,
    seats: ['seat-1'],
    members: [{ seat: 'seat-1', agent: 'Alpha', seatLabel: 'Alpha' }],
    answers: [{ seat: 'seat-1', session: { runtime: 'codex', sessionId: 's1' }, turn: 't1', text: 'Done.', partial: false, stopReason: null }],
  } as unknown as Receipt
  for (const seatLabel of ['Alpha', '']) {
    act(() => root.render(<GoalReceipt receipt={{ ...receipt, members: [{ seat: 'seat-1', agent: 'Alpha', seatLabel }] }} root="/repo" />))
    expect(container.textContent).not.toContain('Alpha ·')
    expect(container.textContent).toContain('Alpha')
  }
})

/*
 * A restored Seat — history a backup brought, never one this wrap held —
 * produces real evidence but has no entry in `members`, which excludes it
 * the same way `seats` does. `evidenceSeats` carries that Seat's own
 * `seatLabel` directly for exactly this case, so the row still reads as a
 * name rather than falling all the way to the bare evidence id.
 */
it('names evidence from a restored Seat by its own recorded seatLabel, absent from members', () => {
  const receipt = {
    version: 1, id: 'r1', goal: 'g1', sentence: 'Ship', wrappedAt: 4, summary: 'Done.',
    cards: [], seats: [], members: [], evidence: ['fact-restored'],
    evidenceSeats: [{ id: 'fact-restored', seat: 'restored-seat', seatLabel: 'Claude · Opus' }],
    answers: [], lanes: [], revisions: [], citations: [], gaps: [],
  } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  const text = container.textContent ?? ''
  expect(text).toContain('Claude · Opus')
  expect(text).not.toContain('restored-seat')
  expect(text).toContain('fact-restored')
})

const settle = () => act(async () => {})

it('a citation row opens its retained detail in a dialog, reading through the store', async () => {
  const receipt = {
    version: 1, id: 'r1', goal: 'g1', sentence: 'Ship', wrappedAt: 4, summary: 'Done.',
    cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [],
    citations: [{ goal: 'source-goal', receipt: 'r-source', project: '/repo', path: '.harnessdesk/memory/decisions.md', at: 'a'.repeat(40) }],
    gaps: [],
  } as unknown as Receipt
  const snapshot = { ...emptySnapshot(), status: 'open' } as unknown as AppSnapshot
  const readMemoryCitation = vi.fn(async () => ({
    state: 'retained' as const,
    snapshot: {
      version: 1 as const,
      citation: receipt.citations[0]!,
      text: 'Chose the flat file.',
      receipt: { version: 1, id: 'r-source', goal: 'source-goal', sentence: 'Chose the format', wrappedAt: 1, summary: '', cards: [], seats: [], evidence: [], answers: [], lanes: [], revisions: [], citations: [], gaps: [] },
      seats: [],
      capturedAt: 1,
      missingSeatIds: [],
    },
    sourceAvailable: true,
    revisionAvailable: true,
    restored: false,
  }))
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, readMemoryCitation } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><GoalReceipt receipt={receipt} root="/repo" /></StoreProvider>))
  const trigger = [...container.querySelectorAll('button')].find((one) => one.textContent?.includes('.harnessdesk/memory/decisions.md'))
  expect(trigger).toBeTruthy()
  act(() => trigger!.click())
  await settle()
  expect(readMemoryCitation).toHaveBeenCalledWith('/repo', receipt.citations[0])
  expect(document.body.textContent).toContain('Chose the flat file.')
  const closeButton = [...document.body.querySelectorAll('button')].find((one) => one.getAttribute('aria-label') === 'Close' || one.textContent === 'Close')
  act(() => (closeButton ?? document.body.querySelector('[role="dialog"] button'))?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await settle()
})

it('falls back to the raw id when a receipt predates the members it would need to name a Seat', () => {
  const receipt = {
    version: 1, id: 'r1', goal: 'g1', sentence: 'Ship', wrappedAt: 4, summary: 'Done.',
    cards: [], seats: ['seat-1'], evidence: ['fact-1'],
    answers: [{ seat: 'seat-1', session: { runtime: 'codex', sessionId: 's1' }, turn: 't1', text: 'Done.', partial: false, stopReason: null }],
    lanes: [], revisions: [], citations: [], gaps: [],
  } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  const text = container.textContent ?? ''
  expect(text).toContain('seat-1')
  expect(text).toContain('fact-1')
  expect(text).toContain('Recorded evidence ID')
})

it('renders labelled card groups, titled work and speaker-led prose with old-card fallbacks', () => {
  const receipt = { ...baseReceipt,
    cards: [{ id: 1, title: 'Bound the retry', seat: 'seat-1', resolution: 'finished', reason: null }, { id: 2, resolution: 'dropped', reason: 'Out of scope' }],
    members: [{ seat: 'seat-1', agent: 'Alpha', seatLabel: 'Alpha', role: 'Writer' }],
    answers: [{ seat: 'seat-1', session: { runtime: 'fake', sessionId: 'one' }, turn: null, text: 'Checked the retry budget.', partial: true, stopReason: 'interrupted' }],
  } as unknown as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  expect(container.textContent).not.toContain('As recorded when wrapped')
  // What finished is the page's own first words, not a card with a heading over it.
  const summary = container.querySelector('[data-receipt-summary]')!
  expect(summary.textContent).toBe('Finished.')
  expect(summary.closest('[data-slot="rows"]')).toBeNull()
  expect(container.textContent).toContain('Bound the retry')
  expect(container.textContent).toContain('Dropped')
  expect(container.textContent).toContain('Out of scope')
  const answer = [...container.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.includes('Checked the retry budget.'))!
  expect(answer.querySelector('[data-slot="row-title"]')?.textContent).toContain('Alpha')
  expect(answer.querySelector('[data-slot="row-title"]')?.textContent).toContain('Writer')
  expect(answer.querySelector('code')).toBeNull()
  expect(answer.querySelector('[data-slot="row-ctl"]')).toBeNull()
  expect(answer.textContent).toContain('Partial · interrupted')
  expect(container.textContent).not.toContain('Alpha · Alpha')
})

it('Cost retains the total footer and Sources retains observation age', () => {
  const base = overviewReport()
  const report = { ...base, totals: { ...base.totals, usd: { ...base.totals.usd, value: 3, sourceIds: ['total-source'] } },
    sources: [{ id: 'total-source', kind: 'corpus' as const, label: 'Recorded agent usage', observedAt: 0, checkedAt: Date.now(), stale: true, problem: null }] }
  const insight = { report, loading: false, problem: null, onRefresh: () => {} }
  act(() => root.render(<GoalReceipt receipt={baseReceipt} root="/repo" insight={insight} />))
  const record = container.querySelector('[data-footer]')!
  expect(record.textContent).toContain('$3.00')
  expect(record.textContent).toContain('Recorded usage')
  act(() => [...container.querySelectorAll('button')].find(button => button.textContent === 'Sources')!.click())
  expect(document.body.textContent).toContain('Recorded agent usage')
  expect(document.body.textContent).toContain('minutes since observation')
  const unknown = { ...report, sources: [{ ...report.sources[0]!, observedAt: null }] }
  act(() => root.render(<GoalReceipt receipt={baseReceipt} root="/repo" insight={{ ...insight, report: unknown }} />))
  expect(document.body.textContent).toContain('Observation time unavailable')
  const partial = { ...unknown, totals: { ...unknown.totals, usd: { ...unknown.totals.usd, quality: 'floor' as const, coverage: 'partial' as const } } }
  act(() => root.render(<GoalReceipt receipt={baseReceipt} root="/repo" insight={{ ...insight, report: partial }} />))
  expect(record.textContent).toContain('At least')
  expect(record.textContent).toContain('Estimated known subtotal')
})

it('puts a speaker’s own mark on its name’s line and what it said under the mark', () => {
  const receipt = { ...baseReceipt, members: [{ seat: 'seat-1', agent: 'Alpha', seatLabel: 'Alpha' }],
    answers: [{ seat: 'seat-1', session: { runtime: 'fake', sessionId: 'one' }, turn: null, text: 'Checked the budget.', partial: false, stopReason: null }] } as Receipt
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  const answer = [...container.querySelectorAll('[data-slot="row"]')].find(one => one.textContent?.includes('Checked the budget.'))!
  expect(answer.querySelector('[data-slot="row-mark"]')).toBeNull()
  const name = answer.querySelector('[data-slot="row-title"] [data-slot="member-name"]')!
  expect(name.querySelector('[data-slot="member-mark"]')?.getAttribute('aria-hidden')).toBe('true')
  expect(name.querySelector('[data-slot="icon-tile"]')).toBeNull()
  expect(name.lastElementChild?.getAttribute('data-slot')).toBe('member-description')
  expect(answer.querySelector('[data-slot="member-description"]')?.textContent).toBe('Checked the budget.')
})

it('preview accounting uses the Team’s own Seats and every partition adds up to Record', async () => {
  for (const scene of ['wrapped', 'shared', 'empty'] as const) {
    const store = teamRecordStore(scene)
    const goal = store.getSnapshot().goals.get('overview-team')!
    const report = await store.readGoalInsight(goal.goal.id)
    expect(report.breakdowns.map(one => one.dimension).sort()).toEqual(['agent', 'goal', 'seat'])
    const seats = new Set(goal.receipt!.seats)
    for (const row of report.breakdowns.find(one => one.dimension === 'seat')!.rows) expect(seats.has(row.seat!)).toBe(true)
    for (const breakdown of report.breakdowns) {
      const sum = breakdown.rows.reduce((total, row) => total + row.amounts.usd.value!, breakdown.unattributed.usd.value!)
      expect(sum).toBeCloseTo(report.totals.usd.value!, 8)
    }
  }
})

it('names work rows from the frozen title, with an honest fallback for older receipts', () => {
  const receipt = { ...baseReceipt, cards: [
    { id: 1, title: 'Keep the last failure visible', resolution: 'finished' as const, reason: null },
    { id: 2, resolution: 'dropped' as const, reason: null },
    { id: 3, title: '   ', resolution: 'finished' as const, reason: null },
  ] }
  act(() => root.render(<GoalReceipt receipt={receipt} root="/repo" />))
  const titles = [...container.querySelectorAll('[data-slot="row-title"]')].map(one => one.textContent)
  expect(titles).toContain('#1Keep the last failure visible')
  expect(titles).toContain('#2Card title not recorded')
  expect(titles).toContain('#3Card title not recorded')
})

it('draws no heading over nothing', () => {
  act(() => root.render(<GoalReceipt receipt={{ ...baseReceipt, cards: [], gaps: [] } as unknown as Receipt} root="/repo" />))
  expect([...container.querySelectorAll('[data-slot="section-name"]')].map(one => one.textContent)).not.toContain('Work')
  for (const rows of container.querySelectorAll('[data-slot="rows"]')) expect(rows.childElementCount).toBeGreaterThan(0)
})

it('names what a wrap leaves in one line for each kind and reason, and nothing where nothing stays', () => {
  const lanes = [{ lane: 'l1', cwd: '/desk/lane-a', dirty: false, retained: true }]
  const show = (receipt: object) => act(() => root.render(<GoalReceipt receipt={{ ...baseReceipt, lanes, ...receipt } as unknown as Receipt} root="/repo" />))
  const rows = () => [...container.querySelectorAll('[data-slot="row"]')].map(row => row.querySelector('[data-slot="row-title"]')!.textContent)
  show({ kept: [
    { what: 'worktree', names: ['/desk/lane-b'], why: 'files that are nowhere else' },
    { what: 'branch', names: ['harnessdesk/lane-b', 'harnessdesk/lane-c'], why: 'still checked out' },
  ] })
  expect(container.textContent).toContain('Kept')
  expect(rows()).toEqual(['1 worktree: files that are nowhere else', '2 branches: still checked out'])
  expect([...container.querySelectorAll('[data-slot="row-desc"]')].map(one => one.textContent)).toEqual(['/desk/lane-b', 'harnessdesk/lane-b, harnessdesk/lane-c'])
  // What it says is what stays: not that a worktree the wrap takes away is retained.
  expect(container.textContent).not.toContain('retained')
  // The lanes by whose they were, and what can be done, before the names.
  const members = ['a', 'b', 'c'].map((id, at) => ({ seat: `seat-${id}`, agent: ['Writer', 'Writer', 'Reviewer'][at], seatLabel: 'Opus', role: null }))
  show({ members, kept: [
    { what: 'worktree', names: ['/desk/lane-a'], seats: ['seat-a'], why: 'files that are nowhere else', todo: 'Commit or move the files.' },
    { what: 'branch', names: ['harnessdesk/lane-b', 'harnessdesk/lane-c'], seats: ['seat-b', 'seat-c'], why: 'commits that were not merged', todo: 'Merge the work.' },
    { what: 'branch', names: ['harnessdesk/x', 'harnessdesk/y'], seats: ['seat-a', 'seat-b'], why: 'in the middle of a rebase' },
    { what: 'branch', names: ['harnessdesk/z'], seats: ['unknown'], why: 'Git could not be read' },
  ] })
  expect(rows()).toEqual([
    'Writer · Opus’s worktree: files that are nowhere else',
    'Writer · Opus’s and Reviewer’s branches: commits that were not merged',
    'Writer · Opus’s 2 branches: in the middle of a rebase',
    '1 branch: Git could not be read',
  ])
  expect([...container.querySelectorAll('[data-slot="row-desc"]')].map(one => one.textContent)).toEqual([
    'Commit or move the files. /desk/lane-a', 'Merge the work. harnessdesk/lane-b, harnessdesk/lane-c', 'harnessdesk/x, harnessdesk/y', 'harnessdesk/z'])
  show({ kept: [] })
  expect(rows()).toEqual([])
  expect(container.textContent).not.toMatch(/Kept|Retained/)
  // Wrapped before the desk looked: it says what it recorded then.
  show({})
  expect(container.textContent).toContain('Clean checkout retained')
})

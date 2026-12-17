import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, type LedgerDay, type LedgerReport, type RuntimeId, type RuntimeInfo } from '@harnessdesk/protocol'

import { DestinationPageScope } from '../panels/destination-page'
import { StoreProvider } from '../state/context'
import type { AppStore } from '../state/store'
import { UsageActivity } from './UsageActivity'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const CLAUDE = runtimeId('claude')
const CODEX = runtimeId('codex')

const NOW = new Date('2026-09-20T12:00:00').getTime()
const DAY = 86_400_000

/** A realistic-enough month: two agents, one of them heavier, none of it in the future. */
const ledgerReport = (): LedgerReport => {
  const daily: LedgerDay[] = []
  for (let back = 0; back < 60; back += 1) {
    const day = new Date(NOW)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - back)
    const dow = day.getDay()
    if (dow === 0 || dow === 6) continue // weekends quiet
    daily.push({ day: day.getTime(), runtime: CLAUDE, cost: 4 + (back % 5), tokens: 400_000 + back * 1000 })
    if (back % 3 === 0) daily.push({ day: day.getTime(), runtime: CODEX, cost: 1, tokens: 90_000 })
  }
  return {
    days: 365,
    currency: 'USD',
    totalCost: daily.reduce((sum, entry) => sum + entry.cost, 0),
    totalTokens: daily.reduce((sum, entry) => sum + entry.tokens, 0),
    provenance: 'listPrice',
    coverage: { priced: daily.length, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 60, daysRequested: 365 },
    rows: [],
    daily,
    scannedAt: NOW,
  }
}

const byId = new Map<RuntimeId, RuntimeInfo>([
  [CLAUDE, { id: CLAUDE, presentation: { name: 'Claude Code' } } as RuntimeInfo],
  [CODEX, { id: CODEX, presentation: { name: 'Codex' } } as RuntimeInfo],
])

const renderBand = async (ledger = vi.fn(async () => ledgerReport())): Promise<{ ledger: typeof ledger }> => {
  const store = { subscribe: () => () => {}, getSnapshot: () => ({}), ledger } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <UsageActivity byId={byId} scope={null} now={NOW} />
      </StoreProvider>,
    )
    await Promise.resolve()
    await Promise.resolve()
  })
  return { ledger }
}

const groupedLedgerReport = (hourly?: LedgerReport['hourly'], hoursKnownFor: readonly RuntimeId[] = [CLAUDE]): LedgerReport => {
  const report = ledgerReport()
  return {
    ...report,
    // A runtime-grouped report has one aggregate row, while its daily entries
    // retain runtime attribution for the heatmap.
    rows: [{ key: 'all', label: 'All agents', runtime: null, tokens: report.totalTokens, cost: report.totalCost, hasUnpriced: false }],
    coverage: { ...report.coverage, hoursKnownFor },
    ...(hourly === undefined ? {} : { hourly }),
  }
}

const renderSuppliedReport = async (report: LedgerReport): Promise<void> => {
  const store = { subscribe: () => () => {}, getSnapshot: () => ({}), ledger: vi.fn(async () => report) } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <UsageActivity byId={byId} scope={null} now={NOW} report={report} />
      </StoreProvider>,
    )
    await Promise.resolve()
  })
}

const choose = (text: string): void => {
  const option = [...container.querySelectorAll('select option')].find(node => node.textContent === text) as HTMLOptionElement | undefined
  expect(option, `no choice for ${text}`).toBeDefined()
  const select = option!.parentElement as HTMLSelectElement
  select.value = option!.value
  select.dispatchEvent(new Event('change', {bubbles:true}))
}

it('queries a full year, independent of the money band’s own range', async () => {
  const { ledger } = await renderBand()
  expect(ledger).toHaveBeenCalledWith(expect.objectContaining({ days: 365, groupBy: 'runtime' }))
})

it('refetches the ledger once a scan finishes (#990 item 7)', async () => {
  const ledger = vi.fn(async () => ledgerReport())
  const store = { subscribe: () => () => {}, getSnapshot: () => ({}), ledger } as unknown as AppStore
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <UsageActivity byId={byId} scope={null} now={NOW} scanFinishedAt={1} />
      </StoreProvider>,
    )
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(ledger).toHaveBeenCalledTimes(1)

  // A later scan's own finish time — the same prop `Usage.tsx` already
  // passes from `snapshot.scan?.finishedAt` — has to trigger a second
  // fetch, or the band keeps whatever it queried before the first scan
  // completed while every other band on the screen moves on.
  await act(async () => {
    root.render(
      <StoreProvider store={store}>
        <UsageActivity byId={byId} scope={null} now={NOW} scanFinishedAt={2} />
      </StoreProvider>,
    )
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(ledger).toHaveBeenCalledTimes(2)
})

it('switches from recent weeks to one row per agent and then the year', async () => {
  await renderBand()
  expect(container.textContent).toContain('When it ran')
  // The Year view's facts name the leading agent, but Codex never leads this
  // fixture — it only appears once the grid draws one row per agent.
  expect(container.textContent).not.toContain('Codex')

  await act(async () => choose('By runtime'))
  expect(container.textContent).toContain('Claude Code')
  expect(container.textContent).toContain('Codex')

  await act(async () => choose('Last 12 months'))
  expect(container.textContent).not.toContain('Codex')
})

it('switches the measure from tokens to cost, changing what the facts read', async () => {
  await renderBand()
  const before = container.textContent ?? ''
  expect(before).toMatch(/M|K/) // a token figure, formatted short

  await act(async () => choose('Cost'))
  const after = container.textContent ?? ''
  expect(after).toContain('$')
})

it('counts hour coverage from daily runtime attribution on a runtime-grouped report', async () => {
  await renderSuppliedReport(groupedLedgerReport([{ runtime: CLAUDE, weekday: 1, hour: 10, requests: 2, tokens: 100 }]))
  await act(async () => choose('By hour'))
  expect(container.textContent).toContain('known for 1 of 2 runtimes')
})

it('keeps hourly figures unknown when hourly is absent, but shows a quiet year for an empty hourly array', async () => {
  await renderBand()
  await act(async () => choose('By hour'))
  expect(container.querySelector('[data-role="metric"]')?.textContent).toBe('—')
  expect(container.textContent).toContain('No hours recorded yet')
  expect(container.querySelector('[role="group"]')).toBeNull()
  expect(container.querySelector('[data-slot="chart-foot"]')).toBeNull()

  await renderSuppliedReport(groupedLedgerReport([], [CLAUDE, CODEX]))
  await act(async () => choose('By hour'))
  expect(container.querySelector('[data-role="metric"]')?.textContent).toBe('0')
  expect(container.textContent).not.toContain('No hours recorded yet')
  expect(container.querySelector('[role="group"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="chart-foot"]')).not.toBeNull()
})

it('keeps day and hour measures independently when switching views', async () => {
  await renderSuppliedReport(groupedLedgerReport([{ runtime: CLAUDE, weekday: 1, hour: 10, requests: 2, tokens: 100 }]))
  await act(async () => choose('Cost'))
  await act(async () => choose('By hour'))
  expect(container.textContent).toContain('Tokens with a recorded hour')
  await act(async () => choose('Calls'))
  expect(container.textContent).toContain('Calls, last 12 months')
  await act(async () => choose('Last 12 months'))
  expect(container.textContent).toContain('$')
  await act(async () => choose('By hour'))
  expect(container.textContent).toContain('Calls, last 12 months')
})

it('does not show the not-recorded swatch in the hour view', async () => {
  await renderBand()
  expect(container.textContent).toContain('No record yet')
  await act(async () => choose('By hour'))
  expect(container.textContent).not.toContain('No record yet')
})

it("reads a scope no day can be priced for as \"unpriced\", never \"$0\" (#990 item 6)", async () => {
  const day = new Date(NOW)
  day.setHours(0, 0, 0, 0)
  const daily: LedgerDay[] = [{ day: day.getTime(), runtime: CLAUDE, cost: 0, tokens: 400_000 }]
  const unpricedLedger = (): LedgerReport => ({
    days: 365,
    currency: 'USD',
    totalCost: null as unknown as number,
    totalTokens: 400_000,
    provenance: 'listPrice',
    coverage: { priced: 0, unpriced: 1, unmetered: 0, estimated: 0, daysCovered: 1, daysRequested: 365 },
    rows: [],
    daily,
    scannedAt: NOW,
  })
  await renderBand(vi.fn(async () => unpricedLedger()))

  await act(async () => choose('Cost'))
  // Scoped to the facts card's own total — the first `metric` figure on the
  // band — since a busiest-day tie in an all-not-scanned fixture like this
  // one is a pre-existing, unrelated edge case this test is not about.
  const total = container.querySelector('[data-role="metric"]')
  expect(total?.textContent).toBe('unpriced')
})

it("notes a partly-priced year without hiding it inside the total (#990 item 6)", async () => {
  const daily: LedgerDay[] = []
  for (let back = 0; back < 5; back += 1) {
    const day = new Date(NOW)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - back)
    daily.push({ day: day.getTime(), runtime: CLAUDE, cost: back === 0 ? 0 : 4, tokens: 400_000 })
  }
  const partlyUnpriced = (): LedgerReport => ({
    days: 365,
    currency: 'USD',
    totalCost: 16,
    totalTokens: daily.reduce((sum, entry) => sum + entry.tokens, 0),
    provenance: 'listPrice',
    coverage: { priced: 4, unpriced: 1, unmetered: 0, estimated: 0, daysCovered: 5, daysRequested: 365 },
    rows: [],
    daily,
    scannedAt: NOW,
  })
  await renderBand(vi.fn(async () => partlyUnpriced()))

  await act(async () => choose('Cost'))
  expect(container.textContent).toContain('year includes unpriced usage')
  await act(async () => choose('Last 12 months'))
  expect(container.textContent).toContain('some unpriced')
})

it('shows a per-agent breakdown in the active cell’s tooltip', async () => {
  await renderBand()
  // Scoped to the grid itself: the foot's legend swatches wear the same
  // `data-level`/`data-state` attributes and would otherwise be picked up too.
  const gridEl = container.querySelector('[role="group"]') as HTMLElement
  // A cell with a non-zero level is guaranteed to carry a tooltip — level 0
  // covers both the quiet zero days and the ones with nothing to point at.
  const target = [...gridEl.querySelectorAll<HTMLElement>('[data-level]')].find(
    (element) => element.dataset['level'] !== '0',
  )
  if (!target) throw new Error('expected at least one non-empty cell in the fixture')
  await act(async () => {
    // React derives enter/leave from bubbling `pointerover`/`pointerout` —
    // `pointerenter` itself does not bubble, so a raw dispatch of it never
    // reaches the delegated listener.
    target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  })
  const tip = container.querySelector('[data-slot="chart-tip"]')
  expect(tip).not.toBeNull()
  expect(tip?.textContent).toContain('Claude Code')
})


it('levels By agent rows off each agent\'s own cells, not the combined daily totals (#990 item 4)', async () => {
  // Claude spends roughly ten times what Codex does. Under the
  // combined-totals bug every one of Codex's active cells sits well inside
  // Claude's own first quartile and reads as level 1 no matter what Codex
  // itself did that day; levelled off its own cells instead, Codex's own
  // busiest day — a spike well above its usual — reads above the bottom of
  // the scale.
  const daily: LedgerDay[] = []
  for (let back = 0; back < 30; back += 1) {
    const day = new Date(NOW)
    day.setHours(0, 0, 0, 0)
    day.setDate(day.getDate() - back)
    daily.push({ day: day.getTime(), runtime: CLAUDE, cost: 100, tokens: 1_000_000 })
    // Codex's own busiest day (back === 15) spikes to roughly half of
    // Claude's typical day — still a fraction of Claude's total, but well
    // clear of Codex's own quiet baseline.
    const codexTokens = back === 15 ? 500_000 : 50_000
    daily.push({ day: day.getTime(), runtime: CODEX, cost: codexTokens / 10_000, tokens: codexTokens })
  }
  const ledgerReportSkewed = (): LedgerReport => ({
    days: 365,
    currency: 'USD',
    totalCost: daily.reduce((sum, entry) => sum + entry.cost, 0),
    totalTokens: daily.reduce((sum, entry) => sum + entry.tokens, 0),
    provenance: 'listPrice',
    coverage: { priced: daily.length, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 30, daysRequested: 365 },
    rows: [],
    daily,
    scannedAt: NOW,
  })
  await renderBand(vi.fn(async () => ledgerReportSkewed()))

  await act(async () => choose('By runtime'))

  // Rows are sorted most-total-first (Claude, then Codex) and drawn as one
  // Fragment per row, so the flat cell list — including the not-scanned
  // placeholders that carry no `data-level` — is Claude's 91 columns
  // followed by Codex's own 91, the same row-major order `HeatGrid`'s own
  // keyboard tests rely on.
  const gridEl = container.querySelector('[role="group"]') as HTMLElement
  const cells = [...gridEl.querySelectorAll<HTMLElement>('[data-level], [data-state]')]
  const AGENT_SPAN_DAYS = 91
  const codexCells = cells.slice(AGENT_SPAN_DAYS, AGENT_SPAN_DAYS * 2).filter((cell) => cell.hasAttribute('data-level'))
  const codexBusiest = codexCells.reduce((best, cell) =>
    Number(best.dataset['level']) >= Number(cell.dataset['level']) ? best : cell,
  )
  expect(codexCells.length).toBeGreaterThan(0)
  expect(codexBusiest.dataset['level']).not.toBe('1')
})

it('defers its own year read until the retained page is active',async()=>{
 const ledger=vi.fn(async()=>ledgerReport())
 const store={subscribe:()=>()=>{},getSnapshot:()=>({}),ledger} as unknown as AppStore
 const draw=async(active:boolean)=>act(async()=>root.render(<StoreProvider store={store}><DestinationPageScope owner="destination:dashboard" active={active}><UsageActivity byId={byId} scope={null} now={NOW} /></DestinationPageScope></StoreProvider>))
 await draw(false);expect(ledger).not.toHaveBeenCalled()
 await draw(true);expect(ledger).toHaveBeenCalledTimes(1)
})

it('opens on 91 dates, counts only days with records, and reuses the query for the year', async () => {
  const { ledger } = await renderBand()
  const days = new Set(ledgerReport().daily.map(row => row.day)).size
  expect(container.querySelector<HTMLSelectElement>('select[aria-label="Show by"]')?.value).toBe('recent')
  expect(container.querySelector('select[aria-label="Inspect day"]')?.children).toHaveLength(91)
  expect(container.textContent).toContain(`${days} / 91`)
  await act(async () => choose('Last 12 months'))
  expect(container.querySelector('select[aria-label="Inspect day"]')?.children).toHaveLength(365)
  expect(container.textContent).toContain(`${days} / 365`)
  expect(ledger).toHaveBeenCalledTimes(1)
})

it('ignores an injected hourly measure outside the offered calls and tokens', async () => {
  const changed = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => ({}) } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><UsageActivity byId={byId} scope={null} now={NOW}
    report={groupedLedgerReport([{ runtime: CLAUDE, weekday: 1, hour: 10, requests: 2, tokens: 100 }])}
    view="hour" hourMetric="calls" onHourMetricChange={changed} /></StoreProvider>))
  const measure = container.querySelector<HTMLSelectElement>('select[aria-label="Measure"]')!
  const injected = document.createElement('option'); injected.value = 'cost'; injected.textContent = 'Injected'; measure.append(injected)
  await act(async () => { measure.value = 'cost'; measure.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(changed).not.toHaveBeenCalled()
  expect(container.textContent).toContain('calls')
})

it('names the hourly subset and states tokens without a recorded hour once', async () => {
  const runtime = runtimeId('hour-fixture')
  const day = new Date(NOW); day.setHours(0, 0, 0, 0)
  const report: LedgerReport = { ...ledgerReport(), totalTokens: 300, daily: [
    { day: day.getTime(), runtime, cost: 0, tokens: 100 },
    { day: day.getTime(), runtime, cost: 0, tokens: 200 },
  ], hourly: [{ runtime, weekday: day.getDay(), hour: 10, requests: 1, tokens: 100 }],
    coverage: { ...ledgerReport().coverage, hoursKnownFor: [runtime] } }
  await renderSuppliedReport(report)
  await act(async () => choose('By hour'))
  expect(container.textContent).toContain('Tokens with a recorded hour')
  expect(container.textContent).toContain('200 tokens have no recorded hour.')
  expect(container.textContent?.match(/200 tokens have no recorded hour\./g)).toHaveLength(1)
})


it('uses sentence case for every calendar and hourly figure label', async () => {
  const report = { ...ledgerReport(), daily: [], totalTokens: 0, totalCost: 0 }
  await renderSuppliedReport(report)
  const labels = () => [...container.querySelectorAll('[data-slot="stat-label"]')].map(label => label.textContent)
  expect(labels()).toEqual(['Tokens', 'Days with records'])
  expect(container.querySelector('[data-role="metric"]')?.textContent).toBe('—')
  const view = container.querySelector<HTMLSelectElement>('select[aria-label="Show by"]')!
  await act(async () => { view.value = 'agent'; view.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(container.textContent).toContain('No runtime activity recorded in this period')
  await act(async () => { view.value = 'hour'; view.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(labels()).toEqual(['Tokens, last 12 months', 'Days with records'])
})

it('lets a person inspect missing, unpriced and measured days with a native picker', async () => {
  const today = new Date(NOW).setHours(0, 0, 0, 0)
  const report = ledgerReport()
  await renderSuppliedReport({ ...report, totalCost: null, daily: [
    { day: today, runtime: CODEX, tokens: 1_234_567, cost: 0 },
    { day: today - 2 * DAY, runtime: CODEX, tokens: 0, cost: 0 },
  ], coverage: { ...report.coverage, unpriced: 1 } })
  await act(async () => choose('Cost'))
  const grid = container.querySelector('[role="group"]')!
  expect(grid.querySelectorAll('[data-state="unpriced"]')).toHaveLength(1)
  expect(grid.querySelectorAll('[data-level="0"]')).toHaveLength(1)
  const picker = container.querySelector<HTMLSelectElement>('select[aria-label="Inspect day"]')!
  expect(container.querySelector('output')?.textContent).toBe('1,234,567 tokens · unpriced')
  await act(async () => { picker.selectedIndex = 1; picker.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(container.querySelector('output')?.textContent).toBe('No record yet')
  await act(async () => { picker.selectedIndex = 2; picker.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(container.querySelector('output')?.textContent).toMatch(/^0 tokens/)
})

// UX round 12-15: a selected day read "154,863,905 tokens · 43.237812 USD", six decimals and no basis.
it.each([[43.237812, '$43.24'], [304.237812, '$304.24']])('says a daily cost of %d in cents and names its basis', async (cost, money) => {
  const day = new Date(NOW).setHours(0, 0, 0, 0)
  const report = { ...ledgerReport(), daily: [{ day, runtime: CODEX, tokens: 154_863_905, cost }] }
  await renderSuppliedReport(report)
  await act(async () => choose('Cost'))
  expect(container.querySelector('output')?.textContent).toBe(`154,863,905 tokens · ${money} list-price equivalent`)
  await renderSuppliedReport({ ...report, provenance: 'vendorMetered' })
  expect(container.querySelector('output')?.textContent).toBe(`154,863,905 tokens · ${money} as the agents recorded`)
})

it('shows a priced zero and keeps the same zero ambiguous when the report has mixed pricing', async () => {
  const day = new Date(NOW).setHours(0, 0, 0, 0)
  const report = { ...ledgerReport(), daily: [{ day, runtime: CODEX, tokens: 15, cost: 0 }] }
  await renderSuppliedReport(report)
  await act(async () => choose('Cost'))
  expect(container.querySelector('output')?.textContent).toBe('15 tokens · $0 list-price equivalent')
  await renderSuppliedReport({ ...report, coverage: { ...report.coverage, unpriced: 1 } })
  expect(container.querySelector('output')?.textContent).toBe('15 tokens · price unknown')
})

// UX round 12-15: "Days with records 127 / 365" above "Active days 126", with nothing saying why they differ.
it('says how many recorded days had nothing in them when Active days is short of Days with records', async () => {
  const report = ledgerReport()
  const quiet = new Date(NOW)
  quiet.setHours(0, 0, 0, 0)
  quiet.setDate(quiet.getDate() - 1) // a Saturday: no daily entry
  await renderSuppliedReport({ ...report, coverage: { ...report.coverage, coveredDays: [quiet.getTime()] } })
  const days = new Set(report.daily.map(row => row.day)).size
  expect(container.textContent).toContain(`${days + 1} / 91`)
  const active = [...container.querySelectorAll('[data-slot="stat-label"]')].find(label => label.textContent === 'Active days')
  expect(active?.closest('[data-slot="stat"]')?.textContent).toContain('1 day on record had no tokens')
})

it('adds nothing under Active days when it matches Days with records', async () => {
  await renderSuppliedReport(ledgerReport())
  expect(container.textContent).not.toContain('on record had no')
})

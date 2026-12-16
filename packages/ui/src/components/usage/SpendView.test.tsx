import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NO_CAPABILITIES, runtimeId, type LedgerReport, type RuntimeInfo } from '@harnessdesk/protocol'

import type { ChartMetric } from '../../lib/ledger'
import { tintsFor } from '../../design'
import { runtimeTint } from '../../lib/accounts'
import { SpendView } from './SpendView'
import { tintsForRoster } from './shared'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })

const runtime = (id: string, name: string, brand?: string): RuntimeInfo => ({
  id: runtimeId(id), capabilities: NO_CAPABILITIES, presentation: { name, ...(brand ? { brand } : {}) },
}) as RuntimeInfo
const roster = [runtime('alpha', 'Alpha', 'codex'), runtime('beta', 'Beta', 'claudecode'), runtime('gamma', 'Gamma', 'cursor')]
const now = new Date(2026, 9, 16, 12).getTime()
const day = new Date(2026, 9, 16).getTime()

const draw = (infos: RuntimeInfo[]) => {
  const ledger: LedgerReport = {
    days: 7, currency: 'USD', totalCost: infos.length, totalTokens: infos.length * 100, provenance: 'listPrice',
    coverage: { priced: infos.length, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 1, daysRequested: 7, earliestDay: day, coveredDays: [day] },
    rows: infos.map(info => ({ key: info.id, label: info.presentation.name, runtime: info.id, tokens: 100, cost: 1, hasUnpriced: false })),
    daily: infos.map(info => ({ day, runtime: info.id, cost: 1, tokens: 100 })), scannedAt: now,
  }
  act(() => root.render(<SpendView ledger={ledger} wideLedger={null} byId={new Map(infos.map(info => [info.id, info]))}
    agentTints={tintsForRoster(infos)} scan={null} now={now} range={7} onRangeChange={() => {}}
    metric="tokens" onMetricChange={() => {}} mode="bars" onModeChange={() => {}} onScan={() => {}} pivot="runtime" onPivotChange={() => {}} />))
}

const assertSeries = (infos: RuntimeInfo[], expected: string[]) => {
  const plot = host.querySelector('[data-slot="day-columns"] [role="group"]')!
  const column = plot.children[6]!.firstElementChild as HTMLElement
  expect(column.className).toContain('bg-(--hd-secondary-foreground)')
  expect(column.children).toHaveLength(0)
  expect(host.querySelector('[data-slot="chart-key"]')).toBeNull()
  act(() => plot.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })))
  for (const [index, info] of infos.entries()) {
    const row = [...host.querySelectorAll('tbody tr')].find(node => node.textContent?.includes(info.presentation.name))!
    expect(row.querySelector('[data-slot="icon-tile"]')?.getAttribute('data-tint')).toBe(expected[index])
    expect(host.querySelector('[data-slot="chart-tip"]')?.textContent).toContain(info.presentation.name)
  }
}

it('draws a neutral daily total while retaining agent faces and attributed tooltip readings', () => {
  draw(roster)
  assertSeries(roster, roster.map(runtimeTint))
})

it('gives a duplicate roster face its existing alternate tint', () => {
  const infos = [roster[0]!, runtime('alpha-copy', 'Alpha copy', 'codex'), ...roster.slice(1)]
  const reserved = new Set(infos.map(runtimeTint))
  const alternate = tintsFor(infos.map(info => String(info.id))).find(tint => !reserved.has(tint))!
  draw(infos)
  assertSeries(infos, [runtimeTint(infos[0]), alternate, ...roster.slice(1).map(runtimeTint)])
})

it.each(['unreported', 'partial'] as const)('labels %s token and request coverage in Spend', accounting => {
  const [info, reported] = roster as [RuntimeInfo, RuntimeInfo, ...RuntimeInfo[]]
  const partial = accounting === 'partial'
  const yesterday = new Date(2026, 9, 15).getTime()
  const earlier = new Date(2026, 9, 14).getTime()
  const missing = { day, runtime: info.id, cost: 0, tokens: 0, accounting: 'unreported' as const, turns: 1 }
  const ledger: LedgerReport = {
    days: 3, currency: 'USD', totalCost: null, totalTokens: partial ? 120 : null, provenance: 'unknown', accounting,
    coverage: { priced: 0, unpriced: partial ? 2 : 0, unmetered: 0, estimated: 0, daysCovered: partial ? 3 : 1, daysRequested: 3 },
    rows: [{ key: info.id, label: info.presentation.name, runtime: info.id, tokens: null, cost: null, hasUnpriced: false, accounting: 'unreported' }],
    daily: [
      missing,
      ...(partial ? [
        { ...missing, day: yesterday },
        { day: yesterday, runtime: reported.id, cost: 0, tokens: 120, requests: 2 },
        { day: earlier, runtime: reported.id, cost: 0, tokens: 0, requests: 0 },
      ] : []),
    ],
    scannedAt: now,
  }
  act(() => root.render(<SpendView ledger={ledger} wideLedger={null} byId={new Map(roster.map(info => [info.id, info]))}
    agentTints={tintsForRoster(roster)} scan={null} now={now} range={3} onRangeChange={() => {}}
    metric="tokens" onMetricChange={() => {}} mode="bars" onModeChange={() => {}} onScan={() => {}} pivot="runtime" onPivotChange={() => {}} />))
  const click = (label: string) => act(() => [...host.querySelectorAll('button')].find(button => button.textContent === label)!.click())
  expect(host.textContent).toContain(`${partial ? 2 : 0} of 3 days with reported usage`)
  click('Usage details')
  expect(host.textContent).toContain(partial ? 'Recorded tokens120Known subtotal' : 'Recorded tokensNot reported')
  expect(host.textContent).toContain(partial ? 'Requests with known cost0 / 2Known subtotal' : 'Requests with known costNot reported')
  click('Daily values')
  const daily = host.querySelector('table[aria-label="Daily values"]')
  const values = [...(daily?.querySelectorAll('tbody td:last-child') ?? [])].map(cell => cell.textContent)
  expect(values).toEqual(partial ? ['0', '120 known', 'Tokens not reported'] : ['No record yet', 'No record yet', 'Tokens not reported'])
  if (partial) expect(host.textContent).toContain('120 · Known subtotal')
})

it.each(['bars', 'line'] as const)('shows rowless dates as unknown in %s and keeps an observed zero', mode => {
  const info = roster[0]!
  const dayAt = (back: number) => new Date(2026, 9, 16 - back).getTime()
  const ledger: LedgerReport = {
    days: 5, currency: 'USD', totalCost: 5, totalTokens: 100, provenance: 'listPrice',
    coverage: { priced: 2, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 2, daysRequested: 5, earliestDay: dayAt(4), coveredDays: [dayAt(4), dayAt(2)] },
    rows: [{ key: info.id, label: info.presentation.name, runtime: info.id, tokens: 100, cost: 5, hasUnpriced: false }],
    daily: [{ day: dayAt(4), runtime: info.id, cost: 5, tokens: 100 }, { day: dayAt(2), runtime: info.id, cost: 0, tokens: 0 }], scannedAt: now,
  }
  act(() => root.render(<SpendView ledger={ledger} wideLedger={null} byId={new Map([[info.id, info]])}
    agentTints={tintsForRoster([info])} scan={null} now={now} range={5} onRangeChange={() => {}}
    metric="cost" onMetricChange={() => {}} mode={mode} onModeChange={() => {}} onScan={() => {}} pivot="runtime" onPivotChange={() => {}} />))
  const plot = host.querySelector('[aria-label="Spend per day for the last 5 days"]')!
  const press = (key: string) => act(() => plot.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  press('Home')
  press('ArrowRight')
  expect(host.querySelector('[aria-live]')?.textContent).toContain('No record yet')
  expect(host.querySelector('[data-slot="chart-tip"]')?.textContent).toContain('No record yet')
  expect((plot.children[1]?.firstElementChild as HTMLElement).style.background).toContain('--hd-chart-heat-not-scanned')
  press('ArrowRight')
  expect(host.querySelector('[aria-live]')?.textContent).toContain('Nothing spent')
  expect(host.querySelector('[data-slot="chart-tip"]')?.textContent).toContain('Nothing spent')
  press('ArrowRight')
  expect(host.querySelector('[aria-live]')?.textContent).toContain('No record yet')
  if (mode === 'line') expect(host.querySelectorAll('svg path[stroke="var(--hd-accent)"]')).toHaveLength(2)
})

it('ranks by the selected measure, qualifies mixed pricing and keeps missing costs unknown', () => {
  const [a, b] = roster as [RuntimeInfo, RuntimeInfo, ...RuntimeInfo[]]
  const ledger: LedgerReport = {
    days: 7, currency: 'USD', totalCost: 12, totalTokens: 1000, provenance: 'mixed',
    coverage: { priced: 20, unpriced: 30, unmetered: 0, estimated: 0, daysCovered: 1, daysRequested: 7, turnsKnownFor: [b.id] },
    rows: [
      { key: a.id, label: 'Alpha', runtime: null, cost: 12, tokens: 100, requests: 20, hasUnpriced: false },
      { key: b.id, label: 'Beta', runtime: null, cost: 0, tokens: 900, requests: 30, turns: 3, hasUnpriced: true },
    ],
    daily: [
      { day, runtime: a.id, cost: 12, tokens: 100 },
      { day, runtime: b.id, cost: 0, tokens: 900, turns: 3 },
    ], scannedAt: now,
  }
  const View = () => {
    const [metric, setMetric] = useState<ChartMetric>('tokens')
    return <SpendView ledger={ledger} wideLedger={null} byId={new Map(roster.map(info => [info.id, info]))} agentTints={tintsForRoster(roster)}
      scan={null} now={now} range={7} onRangeChange={() => {}} mode="bars" onModeChange={() => {}} onScan={() => {}}
      pivot="runtime" onPivotChange={() => {}} metric={metric} onMetricChange={setMetric} />
  }
  act(() => root.render(<View />))
  const select = host.querySelector<HTMLSelectElement>('[aria-label="Measure"]')!
  const selectMetric = (next: ChartMetric) => act(() => { select.value = next; select.dispatchEvent(new Event('change', { bubbles: true })) })
  const ranked = () => [...host.querySelectorAll('[data-dashboard-table="ranked"] tbody tr')].map(row => [...row.children].map(cell => cell.textContent))
  const detailsButton = [...host.querySelectorAll('button')].find(button => button.textContent === 'Usage details')!
  expect(detailsButton.getAttribute('aria-expanded')).toBe('false')
  act(() => detailsButton.click())
  expect(host.textContent).toContain('Metered and estimated cost')
  expect(host.textContent).toContain('Known subtotal')
  expect(host.textContent).toContain('20 / 50')
  expect(ranked()[0]).toEqual(['Beta', '90%', '900', '30', '—'])
  selectMetric('cost')
  expect(ranked()[0]).toEqual(['Alpha', '100%', '100', '20', '$12.00'])
  expect(ranked()[1]?.[1]).toBe('—')
  selectMetric('turns')
  expect(ranked()[0]).toEqual(['Beta', '100%', '900', '3', '—'])
  expect(ranked()[1]?.[1]).toBe('—')
  const details = [...host.querySelectorAll('button')].find(button => button.textContent === 'Daily values')!
  act(() => details.click())
  expect(details.getAttribute('aria-expanded')).toBe('true')
  const days = host.querySelector('[aria-label="Daily values"]')!
  expect(days.querySelectorAll('tbody tr')).toHaveLength(7)
  expect(days.querySelector('tbody tr:last-child td:last-child')?.textContent).toBe('3')
})

it('includes known turns in the folded share while leaving its incomplete count unknown', () => {
  const agent = roster[0]!
  const rows = [7, 6, 5, 4, 3, 2, 1, undefined].map((turns, index) => ({
    key: String(index), label: `Model ${index}`, runtime: agent.id,
    turns, tokens: 100, cost: 1, hasUnpriced: false, requests: 5,
  }))
  const ledger: LedgerReport = {
    days: 7, currency: 'USD', totalCost: 8, totalTokens: 800, provenance: 'vendorMetered',
    coverage: { priced: 40, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 1, daysRequested: 7 },
    rows, daily: [{ day, runtime: agent.id, tokens: 800, cost: 8 }], scannedAt: now,
  }
  act(() => root.render(<SpendView ledger={ledger} wideLedger={null} byId={new Map()} agentTints={tintsForRoster(roster)}
    scan={null} now={now} range={7} onRangeChange={() => {}} mode="bars" onModeChange={() => {}} onScan={() => {}}
    pivot="model" onPivotChange={() => {}} metric="turns" onMetricChange={() => {}} />))
  const other = host.querySelector('[data-dashboard-table="ranked"] tbody tr:last-child')!
  expect([...other.children].map(cell => cell.textContent)).toEqual(['Other · 2', '4%', '200', '—', '$2.00'])
  const detailsButton = [...host.querySelectorAll('button')].find(button => button.textContent === 'Usage details')!
  expect(detailsButton.getAttribute('aria-expanded')).toBe('false')
  act(() => detailsButton.click())
  expect(host.textContent).toContain('Vendor-reported cost')
  expect(host.textContent).toContain('Requests with reported cost')
})

// UX round 12-15: "Known cost" read as final while fewer than a fifth of the transcripts were read.
it('marks every Spend figure as a sum so far while a first read is still counting', () => {
  const infos = roster.slice(0, 1)
  const ledger: LedgerReport = {
    days: 7, currency: 'USD', totalCost: 12.5, totalTokens: 1_000, provenance: 'listPrice',
    coverage: { priced: 3, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 1, daysRequested: 7, earliestDay: day, coveredDays: [day] },
    rows: infos.map(info => ({ key: info.id, label: info.presentation.name, runtime: info.id, tokens: 1_000, cost: 12.5, hasUnpriced: false })),
    daily: infos.map(info => ({ day, runtime: info.id, cost: 12.5, tokens: 1_000 })), scannedAt: null,
  }
  act(() => root.render(<SpendView ledger={ledger} wideLedger={null} byId={new Map(infos.map(info => [info.id, info]))}
    agentTints={tintsForRoster(infos)} scan={{ running: true, filesDone: 120, filesTotal: 900 }} now={now} range={7} onRangeChange={() => {}}
    metric="cost" onMetricChange={() => {}} mode="bars" onModeChange={() => {}} onScan={() => {}} pivot="runtime" onPivotChange={() => {}} />))
  const text = host.textContent ?? ''
  expect(text).toContain('$12.50 so far')
  expect(text).toContain('120 of 900 files read')
  expect([...host.querySelectorAll('th')].map(cell => cell.textContent)).toContain('Known cost so far')
  expect(text).toContain('Still counting: these grow until every transcript is read.')
})

// UX round 12-15: Spend's table read "Known cost" with nothing saying whether the money was recorded or priced
// from the tokens, while Activity's day line named its basis.
it.each([
  ['listPrice', 'Known cost: list-price equivalent.'],
  ['vendorMetered', 'Known cost: as the agents recorded.'],
  ['mixed', 'Known cost: recorded or list-price.'],
] as const)('names the %s basis of the Known cost column under the table', (provenance, words) => {
  const infos = roster.slice(0, 1)
  const ledger: LedgerReport = {
    days: 7, currency: 'USD', totalCost: 201, totalTokens: 1_000, provenance,
    coverage: { priced: 3, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 7, daysRequested: 7, earliestDay: day, coveredDays: [day] },
    rows: infos.map(info => ({ key: info.id, label: info.presentation.name, runtime: info.id, tokens: 1_000, cost: 201, hasUnpriced: false, requests: 3 })),
    daily: infos.map(info => ({ day, runtime: info.id, cost: 201, tokens: 1_000 })), scannedAt: now,
  }
  act(() => root.render(<SpendView ledger={ledger} wideLedger={null} byId={new Map(infos.map(info => [info.id, info]))}
    agentTints={tintsForRoster(infos)} scan={null} now={now} range={7} onRangeChange={() => {}}
    metric="tokens" onMetricChange={() => {}} mode="bars" onModeChange={() => {}} onScan={() => {}} pivot="runtime" onPivotChange={() => {}} />))
  expect([...host.querySelectorAll('th')].map(cell => cell.textContent)).toContain('Known cost')
  expect(host.textContent).toContain(words)
})

it('names the basis and what it leaves out when some requests have no price', () => {
  const infos = roster.slice(0, 2)
  const ledger: LedgerReport = {
    days: 7, currency: 'USD', totalCost: 12, totalTokens: 2_000, provenance: 'listPrice',
    coverage: { priced: 3, unpriced: 2, unmetered: 0, estimated: 0, daysCovered: 7, daysRequested: 7, earliestDay: day, coveredDays: [day] },
    rows: infos.map((info, index) => ({ key: info.id, label: info.presentation.name, runtime: info.id, tokens: 1_000, cost: index ? 0 : 12, hasUnpriced: index === 1, requests: 3 })),
    daily: infos.map(info => ({ day, runtime: info.id, cost: 6, tokens: 1_000 })), scannedAt: now,
  }
  act(() => root.render(<SpendView ledger={ledger} wideLedger={null} byId={new Map(infos.map(info => [info.id, info]))}
    agentTints={tintsForRoster(infos)} scan={null} now={now} range={7} onRangeChange={() => {}}
    metric="tokens" onMetricChange={() => {}} mode="bars" onModeChange={() => {}} onScan={() => {}} pivot="runtime" onPivotChange={() => {}} />))
  expect(host.textContent).toContain('Known cost: list-price equivalent. It excludes requests with unavailable pricing.')
})

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runtimeId, type LedgerReport } from '@harnessdesk/protocol'

import { OverviewStrip, stripChartMetric, type StripMetric } from './OverviewStrip'
import { Spend } from './shared'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const RANGE = 30
const NOW = new Date(2026, 9, 10, 12).getTime()
const alpha = runtimeId('alpha')
const dayBack = (back: number) => new Date(2026, 9, 10 - back).getTime()

/** `days` days ending today, one row a day; `perDay(back)` is that day's tokens, and cost is a hundredth of it. */
const report = (days: number, perDay: (back: number) => number, extra: Partial<LedgerReport> = {}): LedgerReport => {
  const daily = Array.from({ length: days }, (_, index) => {
    const back = days - 1 - index
    const tokens = perDay(back)
    return { day: dayBack(back), runtime: alpha, cost: tokens / 100, tokens, turns: tokens / 10 }
  })
  const tokens = daily.reduce((sum, entry) => sum + entry.tokens, 0)
  return {
    days,
    currency: 'USD',
    totalCost: tokens / 100,
    totalTokens: tokens,
    provenance: 'listPrice',
    coverage: {
      priced: days, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: days, daysRequested: days,
      earliestDay: dayBack(days - 1), coveredDays: daily.map(entry => entry.day), turnsKnownFor: [alpha],
    },
    rows: [{ key: 'alpha', label: 'alpha', runtime: null, cost: tokens / 100, tokens, hasUnpriced: false }],
    daily,
    scannedAt: NOW - 60_000,
    totals: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: days, turns: tokens / 10 },
    ...extra,
  }
}

/** The Overview as `OverviewView` lays it out: the strip, and the chart under it, fed the same two reports. */
const drawOverview = (ledger: LedgerReport, wide: LedgerReport, metric: StripMetric) => {
  act(() => root.render(<>
    <OverviewStrip reports={[]} ledger={ledger} wideLedger={wide} range={RANGE} now={NOW}
      metric={metric} onMetricChange={() => {}} onOpenPlan={() => {}} />
    <Spend ledger={ledger} wideLedger={wide} byId={new Map()} tintOf={() => 'blue'} scan={null} now={NOW}
      range={RANGE} mode="bars" onModeChange={() => {}} onScan={() => {}} aggregate metric={stripChartMetric(metric)} />
  </>))
  const cell = host.querySelector<HTMLElement>('button[aria-pressed="true"]')!
  const chart = host.querySelector<HTMLElement>('[data-slot="chart-frame"]')!
  return {
    stripTrend: cell.querySelector('[data-slot="delta"]')?.textContent ?? null,
    chartTrend: chart.querySelector('[data-slot="delta"]')?.textContent ?? null,
  }
}

describe('the Overview strip and the chart under it give one figure one answer', () => {
  // The current window is wholly read; the month before it is still being
  // read by the desk's first scan, so it holds only part of its usage yet.
  // Compared with that, the window looks like it grew; it did not.
  const current = report(RANGE, () => 1030, { scannedAt: null, windowRead: true })
  const halfReadWide = report(RANGE * 2, back => back < RANGE ? 1030 : 900, { scannedAt: null })

  it.each(['tokens', 'turns', 'value'] as const)('shows no %s trend in either place against a previous month still being read', (metric) => {
    const { stripTrend, chartTrend } = drawOverview(current, halfReadWide, metric)
    expect(chartTrend).toBeNull()
    expect(stripTrend).toBe(chartTrend)
  })

  it.each(['tokens', 'turns', 'value'] as const)('shows the same %s trend in both places once both months are read', (metric) => {
    const ledger = report(RANGE, () => 990)
    const wide = report(RANGE * 2, back => back < RANGE ? 990 : 1000)
    const { stripTrend, chartTrend } = drawOverview(ledger, wide, metric)
    expect(chartTrend).toBe('↓1%')
    expect(stripTrend).toBe(chartTrend)
  })
})

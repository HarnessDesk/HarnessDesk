import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runtimeId, type LedgerReport, type SpendProvenance } from '@harnessdesk/protocol'

import { OverviewStrip } from './OverviewStrip'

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

const ledger = (provenance: SpendProvenance): LedgerReport =>
  ({
    days: 1,
    currency: 'USD',
    totalCost: provenance === 'unknown' ? null : 12,
    totalTokens: 100,
    provenance,
    coverage: { priced: 1, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 1, daysRequested: 1 },
    rows: [],
    daily: [],
    scannedAt: null,
  }) as LedgerReport

describe('OverviewStrip usage cost cell', () => {
  it.each([
    ['listPrice', 'list-price equivalent', 'list price'],
    ['vendorMetered', 'as the agents recorded', 'recorded'],
    ['mixed', 'recorded or list-price', 'mixed'],
    ['unknown', 'spend unavailable', null],
  ] as const)('names the %s figure, a word of its basis beside it and the whole of it in the title', (provenance, phrase, word) => {
    act(() =>
      root.render(
        <OverviewStrip
          reports={[]}
          ledger={ledger(provenance)}
          wideLedger={null}
          range={30}
          now={Date.parse('2026-09-30T12:00:00Z')}
          metric="value"
          onMetricChange={() => {}}
          onOpenPlan={() => {}}
        />,
      ),
    )

    const valueButton = host.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    expect(valueButton?.textContent?.startsWith('Usage cost')).toBe(true)
    expect(valueButton?.textContent).not.toContain('Selected')
    expect(valueButton?.getAttribute('title')).toBe(`Usage cost (${phrase}). Switch the chart below to cost per day`)
    if (provenance === 'unknown') expect(valueButton?.textContent).toContain('—')
    // UX round 12-15: the total stood beside Paid with nothing saying it was priced rather than billed.
    if (word) expect(valueButton?.textContent).toContain(`$12.00${word}`)
    else expect(valueButton?.textContent).not.toMatch(/list price|recorded|mixed/)
  })
})


describe('OverviewStrip Turns cell', () => {
  it.each([undefined, 0, 12])('only shows turns when they are reported (%s)', (turns) => {
    const report = { ...ledger('listPrice'), totals: { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 1, ...(turns === undefined ? {} : { turns }) } }
    act(() => root.render(<OverviewStrip reports={[]} ledger={report} wideLedger={null} range={30} now={0} metric="value" onMetricChange={() => {}} onOpenPlan={() => {}} />))
    const tile = host.querySelector('button[title^="Turns"]')
    if (turns === undefined) expect(tile).toBeNull()
    else expect(tile?.textContent).toContain(String(turns))
  })
})


it.each([0, 7])('shows the known partial turns subtotal %s with its coverage', (count) => {
  const alpha = runtimeId('alpha'), beta = runtimeId('beta'), gamma = runtimeId('gamma')
  const report = { ...ledger('listPrice'), coverage: { ...ledger('listPrice').coverage, turnsKnownFor: [alpha, beta] },
    rows: [], daily: [
      { day: 1, runtime: alpha, cost: 0, tokens: 1, turns: count },
      { day: 2, runtime: beta, cost: 0, tokens: 1, turns: 0 },
      { day: 2, runtime: gamma, cost: 0, tokens: 1, turns: 100 },
    ] }
  act(() => root.render(<OverviewStrip reports={[]} ledger={report} wideLedger={null} range={30} now={0} metric="value" onMetricChange={() => {}} onOpenPlan={() => {}} />))
  const tile = host.querySelector('button[title^="Turns"]')
  expect(tile?.textContent).toContain(String(count))
  expect(tile?.textContent).toContain('known for 2 of 3 runtimes')
  expect(tile?.textContent).not.toContain('paid a turn')
  expect(tile?.textContent).not.toContain('—')
})

it('keeps the qualifier and suppresses per-turn pricing and trends for partial coverage', () => {
  const alpha = runtimeId('alpha'), beta = runtimeId('beta')
  const report = { ...ledger('listPrice'), totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 1, turns: 99 },
    coverage: { ...ledger('listPrice').coverage, turnsKnownFor: [alpha] },
    daily: [{ day: 1, runtime: alpha, cost: 0, tokens: 1, turns: 4 }, { day: 1, runtime: beta, cost: 0, tokens: 1 }] }
  const paid = [{ runtime: alpha, lanes: [], billing: { fee: { amount: 30, currency: 'USD', period: 'month' } } }] as unknown as Parameters<typeof OverviewStrip>[0]['reports']
  act(() => root.render(<OverviewStrip reports={paid} ledger={report} wideLedger={report} range={30} now={Date.parse('2026-09-30T12:00:00Z')} metric="value" onMetricChange={() => {}} onOpenPlan={() => {}} />))
  const tile = host.querySelector('button[title^="Turns"]')!
  expect(tile.textContent).toContain('known for 1 of 2 runtimes')
  expect(tile.textContent).toContain('4')
  expect(tile.textContent).not.toContain('99')
  expect(tile.textContent).not.toContain('paid a turn')
  expect(tile.textContent).not.toContain('%')
})

it('does not compare a complete current total with a partial previous period', () => {
  const alpha = runtimeId('alpha'), beta = runtimeId('beta')
  const now = new Date(2026, 8, 30, 12).getTime()
  const today = new Date(2026, 8, 30).getTime(), yesterday = new Date(2026, 8, 29).getTime()
  const base = ledger('listPrice')
  const current = { ...base, totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 1, turns: 8 },
    coverage: { ...base.coverage, turnsKnownFor: [alpha], earliestDay: yesterday },
    daily: [{ day: today, runtime: alpha, cost: 0, tokens: 1, turns: 8 }] }
  const wide = { ...current, days: 2, daily: [
    { day: yesterday, runtime: alpha, cost: 0, tokens: 1, turns: 2 },
    { day: yesterday, runtime: beta, cost: 0, tokens: 1, turns: 0 },
    ...current.daily,
  ] }
  const draw = (previous: LedgerReport) => act(() => root.render(<OverviewStrip reports={[]} ledger={current} wideLedger={previous} range={1} now={now} metric="value" onMetricChange={() => {}} onOpenPlan={() => {}} />))
  draw({ ...wide, coverage: { ...wide.coverage, turnsKnownFor: [alpha, beta] } })
  expect(host.querySelector('button[title^="Turns"]')?.textContent).toContain('%')
  draw(wide)
  expect(host.querySelector('button[title^="Turns"]')?.textContent).not.toContain('%')
  const missing = { ...wide, coverage: { ...wide.coverage, turnsKnownFor: [alpha, beta] },
    daily: wide.daily.map(entry => entry.runtime === beta ? { ...entry, turns: undefined } : entry) }
  draw(missing)
  expect(host.querySelector('button[title^="Turns"]')?.textContent).not.toContain('%')
})

it('does not invent a subtotal when a covered daily count is missing', () => {
  const alpha = runtimeId('alpha'), beta = runtimeId('beta')
  const report = { ...ledger('listPrice'), coverage: { ...ledger('listPrice').coverage, turnsKnownFor: [alpha] },
    rows: [], daily: [{ day: 1, runtime: alpha, cost: 0, tokens: 1 }, { day: 1, runtime: beta, cost: 0, tokens: 1 }] }
  act(() => root.render(<OverviewStrip reports={[]} ledger={report} wideLedger={null} range={30} now={0} metric="value" onMetricChange={() => {}} onOpenPlan={() => {}} />))
  expect(host.querySelector('button[title^="Turns"]')?.textContent).toContain('—')
})

it('counts runtimes in both partial-coverage captions', () => {
  const alpha = runtimeId('alpha'), beta = runtimeId('beta')
  const report = { ...ledger('listPrice'), coverage: { ...ledger('listPrice').coverage, turnsKnownFor: [alpha] }, rows: [
    { key: 'alpha', label: 'Alpha', runtime: alpha, cost: 12, tokens: 100, hasUnpriced: false },
    { key: 'beta', label: 'Beta', runtime: beta, cost: null, tokens: null, hasUnpriced: true },
  ] }
  act(() => root.render(<OverviewStrip reports={[]} ledger={report} wideLedger={null} range={30} now={0} metric="value" onMetricChange={() => {}} onOpenPlan={() => {}} />))
  for (const label of ['Turns', 'Tokens']) expect(host.querySelector(`button[title^="${label}"]`)?.textContent).toContain('known for 1 of 2 runtimes')
})

it('compares cost only for covered dates with matching currency and pricing', () => {
  const today = new Date(2026, 8, 30).getTime()
  const yesterday = new Date(2026, 8, 29).getTime()
  const runtime = runtimeId('alpha')
  const current = { ...ledger('listPrice'), daily: [{ day: today, runtime, cost: 12, tokens: 100 }] }
  const wide = { ...current, days: 2, daily: [{ day: yesterday, runtime, cost: 6, tokens: 50 }, ...current.daily] }
  const draw = (report: LedgerReport, previous: LedgerReport) => {
    act(() => root.render(<OverviewStrip reports={[]} ledger={report} wideLedger={previous} range={1}
      now={today} metric="value" onMetricChange={() => {}} onOpenPlan={() => {}} />))
    return host.querySelector('button[title^="Usage cost"] [data-slot="delta"]')?.textContent
  }
  expect(draw(current, wide)).toContain('100%')
  expect(draw(current, { ...wide, coverage: { ...wide.coverage, unpriced: 1 } })).toBeUndefined()
  expect(draw({ ...current, coverage: { ...current.coverage, daysCovered: 0 }, daily: [] }, wide)).toBeUndefined()
  expect(draw(current, { ...wide, provenance: 'vendorMetered' })).toBeUndefined()
  expect(draw(current, { ...wide, currency: 'EUR' })).toBeUndefined()
})

describe('OverviewStrip during a first read of the transcripts', () => {
  it('says it is reading instead of showing the empty store as zero', () => {
    const empty = { ...ledger('listPrice'), totalCost: 0, totalTokens: 0 }
    act(() =>
      root.render(
        <OverviewStrip
          reports={[]}
          ledger={empty}
          wideLedger={null}
          range={30}
          now={Date.parse('2026-09-30T12:00:00Z')}
          metric="tokens"
          onMetricChange={() => {}}
          onOpenPlan={() => {}}
          reading
        />,
      ),
    )
    const text = host.textContent ?? ''
    // Nothing has been read through yet, so this is the one long read, and it says so.
    expect(text).toContain('Reading transcripts for the first time…')
    expect(host.querySelector('button[aria-pressed="true"]')?.getAttribute('title')).toContain('Only this first read takes long')
    expect(text).not.toMatch(/Tokens\s*0/)
    expect(text).not.toContain('$0')
    // The pressed cell still says which measure the chart below plots.
    expect(host.querySelector('button[aria-pressed="true"]')?.textContent).toContain('Tokens')
  })

  it('before any report has arrived, it does not claim the read is the first', () => {
    act(() =>
      root.render(
        <OverviewStrip reports={[]} ledger={null} wideLedger={null} range={30} now={Date.parse('2026-09-30T12:00:00Z')}
          metric="tokens" onMetricChange={() => {}} onOpenPlan={() => {}} reading progress={{ filesDone: 3, filesTotal: 40 }} />,
      ),
    )
    const text = host.textContent ?? ''
    expect(text).toContain('Reading transcripts… 3 of 40 files')
    expect(host.querySelectorAll('[data-slot="stat"]')).toHaveLength(4)
    expect(host.querySelector('button[title^="Turns"]')?.textContent).toContain('—')
    expect(text).not.toContain('for the first time')
  })

  // UX round 12-15: "Counting…" in every figure for minutes on a long first read. A partial sum now shows, always
  // marked "so far", so it is never read as the total.
  it('shows a sum of the files read so far marked as one, never as the total, and says how far the read has got', () => {
    // The scan commits each transcript as it reads it: 760 files in, a sum of them is not the total.
    const partial = { ...ledger('listPrice'), totalCost: 4.5, totalTokens: 12_000 }
    act(() =>
      root.render(
        <OverviewStrip
          reports={[]}
          ledger={partial}
          wideLedger={null}
          range={30}
          now={Date.parse('2026-09-30T12:00:00Z')}
          metric="tokens"
          onMetricChange={() => {}}
          onOpenPlan={() => {}}
          reading
          progress={{ filesDone: 760, filesTotal: 7115 }}
        />,
      ),
    )
    const text = host.textContent ?? ''
    expect(text).toContain('$4.50so far')
    expect(text).toContain('12Kso far')
    expect(text.match(/\$4\.50/g)).toHaveLength(1)
    expect(text).not.toContain('Counting…')
    expect(text).toContain('760 of 7,115 files read')
    expect(text).not.toContain('Reading transcripts…')
    expect(host.querySelector('button[aria-pressed="true"]')?.getAttribute('title')).toContain('still reading')
  })
})

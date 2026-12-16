import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { FIND_EVENT } from '../../lib/transcript-find'
import type { LedgerReport, LedgerRow } from '@harnessdesk/protocol'

import { StoreProvider } from '../../state/context'
import { emptySnapshot, type AppStore } from '../../state/store'
import { ProjectsView } from './ProjectsView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()) })

const row = (name: string, tokens: number, cost: number | null, hasUnpriced = false): LedgerRow => ({
  key: name, label: name, runtime: null, tokens, cost, hasUnpriced,
})
const draw = (rows: LedgerRow[], current: string | null = null) => {
  const ledger: LedgerReport = { rows, days: 30, daily: [], currency: 'USD', scannedAt: null, totalCost: null, totalTokens: null, provenance: 'mixed',
    coverage: { priced: 2, unpriced: 2, unmetered: 0, estimated: 0, daysRequested: 30, daysCovered: 3 } }
  const snapshot = emptySnapshot()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><ProjectsView root={current} scope={null} ledger={ledger} range={30}
    onRangeChange={() => {}} insightView="goal" onInsightViewChange={() => {}} onGoal={() => {}}
    insightReport={null} insightProblem={null} rangeDays={30} onInsightRangeChange={() => {}} /></StoreProvider>))
  return host.querySelector('[data-dashboard-table="projects"]')!
}

it('ranks projects by tokens and distinguishes unpriced usage, known subtotals and recorded zeros', () => {
  const table = draw([row('Storefront', 9, 0), { ...row('Library', 15, 1.5, true), requests: 0 }, row('Unknown project', 10, 0, true)])
  expect([...table.querySelectorAll('tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.querySelector('button')?.getAttribute('aria-label') ?? td.textContent))).toEqual([
    ['Library', '15', '0', '$1.50Known subtotal'], ['Unknown project', '10', '—', '—'], ['Storefront', '9', '—', '$0'],
  ])
})

it('says when projects have no reported usage and labels a mixed project’s recorded subtotal', () => {
  const table = draw([
    { ...row('Unreported', 0, null), tokens: null, accounting: 'unreported' },
    { ...row('Mixed', 120, null), requests: 2, accounting: 'partial' },
    { ...row('Quiet', 0, null), requests: 0 },
  ])
  const groups = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')]
  expect(groups.map(group => [...group.cells].slice(1).map(cell => cell.textContent))).toEqual([
    ['120 known', '2 known'], ['0', '0'], ['Not reported', 'Not reported'],
  ])
  act(() => groups[2]!.querySelector('button')!.click())
  expect(table.querySelector('[data-variant="detail"]')?.textContent).toContain('Tokens not reported · Requests not reported')
})

it('omits wholly unknown columns and reveals the next batch of projects', () => {
  const table = draw(Array.from({ length: 15 }, (_, i) => row('Project ' + i, i, null, true)))
  expect([...table.querySelectorAll('th')].map(th => th.textContent)).toEqual(['Project', 'Tokens'])
  expect(table.querySelectorAll('tbody tr')).toHaveLength(10)
  const more = [...host.querySelectorAll('button')].find(button => button.textContent === 'Show more projects')!
  act(() => more.click())
  expect(table.querySelectorAll('tbody tr')).toHaveLength(15)
  expect(host.textContent).not.toContain('Show more projects')
})

it('discloses the full checkout path and exact counts for similar project names', () => {
  const name = 'shared/very-long-project-name-with-the-same-prefix'
  const first = '/work/release/' + name
  const second = '/work/preview/' + name
  const table = draw([{ ...row(name, 1234567, 0), key: first, requests: 1200 }, { ...row(name, 900, null), key: second }])
  const toggles = [...table.querySelectorAll('button')]
  expect(toggles.map(toggle => toggle.getAttribute('aria-label'))).toEqual([first, second])
  act(() => toggles[0]!.click())
  const detail = () => table.querySelector('[data-variant="detail"]')
  expect(detail()?.textContent).toContain(first)
  expect(detail()?.textContent).toContain('1,234,567 tokens · 1,200 requests')
  act(() => toggles[1]!.click())
  expect(detail()?.textContent).toContain(second)
  expect(toggles[0]!.getAttribute('aria-expanded')).toBe('false')
  act(() => toggles[1]!.click())
  expect(detail()).toBeNull()
})

// UX round 12-15: 524 projects in one ranking, and no way to find one.
const names = (table: Element) => [...table.querySelectorAll('tbody tr')].map(tr => tr.querySelector('button')?.getAttribute('aria-label'))
const type = (value: string) => {
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Filter projects"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('narrows the projects by name or path and says how many of them match', () => {
  const table = draw([{ ...row('storefront', 30, null), key: '/work/shop/storefront' }, { ...row('library', 20, null), key: '/work/books/library' }, { ...row('ledger', 10, null), key: '/work/shop/ledger' }])
  type('SHOP')
  expect(names(table)).toEqual(['storefront', 'ledger'])
  expect(host.textContent).toContain('2 of 3 projects')
  type('libr')
  expect(names(table)).toEqual(['library'])
  type('nothing like it')
  expect(host.textContent).toContain('No project matches “nothing like it”')
  type('')
  expect(names(host.querySelector('[data-dashboard-table="projects"]')!)).toEqual(['storefront', 'library', 'ledger'])
})

it('leads with the project open in the window, out of rank, and says why', () => {
  const table = draw([{ ...row('storefront', 30, null), key: '/work/storefront' }, { ...row('library', 5, null), key: '/work/library' }], '/work/library')
  expect(names(table)).toEqual(['library', 'storefront'])
  expect(table.querySelector('tbody tr')?.textContent).toContain('This project')
  expect([...table.querySelectorAll('tbody tr')][1]?.textContent).not.toContain('This project')
})

it('takes ⌘F to the project filter', () => {
  document.body.append(host)
  draw([row('storefront', 30, null)])
  act(() => { window.dispatchEvent(new CustomEvent(FIND_EVENT)) })
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Filter projects')
  host.remove()
})

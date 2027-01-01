import type { ComponentProps } from 'react'
import { installTopBarTestLayout } from '../test/top-bar-layout'
import { DestinationPageScope } from '../panels/destination-page'
import { TopBarProvider, TopBarOutlet } from '../panels/top-bar'
import { ShellHostsProvider, ShellOutlets } from '../panels/shell-hosts'
import { fixedSubject } from '../state/workbench'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RuntimeInfo, RuntimeId, UsageLane, UsageReport } from '@harnessdesk/protocol'
import { NO_CAPABILITIES, runtimeId } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { DashboardPage as UsageBody, type DashboardView } from './Usage'

const Usage = (props: ComponentProps<typeof UsageBody>) => <TopBarProvider><ShellHostsProvider><DestinationPageScope owner="destination:dashboard" active><UsageBody {...props} /></DestinationPageScope><TopBarOutlet owner="destination:dashboard" fallback={{place:'Dashboard',more:()=>null}} /></ShellHostsProvider></TopBarProvider>
installTopBarTestLayout()

/**
 * The Dashboard's rail-as-views restructure (the whole-page study's option B):
 * one rail row per view rather than per account, the account itself a choice
 * in the header that every view reads the same way.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const low: RuntimeInfo = {
  id: runtimeId('low-agent'),
  name: 'Low Agent',
  capabilities: { ...NO_CAPABILITIES, account: true, metered: true },
  presentation: { name: 'Low Agent' },
} as unknown as RuntimeInfo

const good: RuntimeInfo = {
  id: runtimeId('good-agent'),
  name: 'Good Agent',
  capabilities: { ...NO_CAPABILITIES, account: true, metered: true },
  presentation: { name: 'Good Agent' },
} as unknown as RuntimeInfo

const lane = (usedPercent: number): UsageLane => ({
  id: 'weekly',
  label: 'Weekly',
  scope: null,
  usedPercent,
  windowMinutes: 7 * 24 * 60,
  resetsAt: Date.now() + 86_400_000,
  usageKnown: true,
})

const reportFor = (info: RuntimeInfo, usedPercent: number): UsageReport => ({
  runtime: info.id,
  account: null,
  plan: null,
  lanes: [lane(usedPercent)],
  credits: null,
  spend: null,
  reached: null,
  source: { kind: 'api', label: 'from a fake source' },
  fetchedAt: Date.now(),
  staleAfterMs: 5 * 60_000,
  error: null,
})

const makeStore = (): AppStore => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    runtimes: [low, good],
    activeRuntime: low.id,
    usage: [reportFor(low, 90), reportFor(good, 10)],
  } as AppSnapshot
  return {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    workSubject: () => fixedSubject(snapshot.layout),
    transport: { request: vi.fn(async () => null) },
    loadAccounts: vi.fn(async () => {}),
    hostTime: () => ({ lowerMs: Date.now(), upperMs: Date.now() }),
    loadUsage: vi.fn(async () => {}),
    refreshUsage: vi.fn(async () => {}),
    ledger: vi.fn(async () => null),
    setUsageTracked: vi.fn(),
    setSpendChartMode: vi.fn(),
    scanUsage: vi.fn(),
    openGoal: vi.fn(),
    readUsageInsight: vi.fn(async () => null),
  } as unknown as AppStore
}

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
  vi.restoreAllMocks()
})

/** A harness that owns `view`/`scope` the way `App.tsx` does — `Usage` itself is fully controlled. */
const Harness = ({ initial = 'overview' as DashboardView }: { initial?: DashboardView }) => {
  const [view, setView] = useState<DashboardView>(initial)
  const [scope, setScope] = useState<RuntimeId | null>(null)
  return (
    <Usage
      view={view}
      scope={scope}
      onView={setView}
      onScope={setScope}
      onSignIn={() => {}}
    />
  )
}

const render = async (initial: DashboardView = 'overview', store = makeStore()): Promise<void> => {
  await act(async () =>
    root.render(
      <StoreProvider store={store}>
        <Harness initial={initial} />
      </StoreProvider>,
    ),
  )
}

const railButton = (label: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(label))
  expect(button, `no rail row for "${label}"`).toBeDefined()
  return button!
}

const readNote = (): string | undefined => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Refresh')?.title

describe('the Dashboard first body row lists views', () => {
  it('keeps Overview accounts in roster order when refreshed readings and response order change', async () => {
    const store = makeStore()
    const snapshot = store.getSnapshot()
    vi.mocked(store.refreshUsage).mockImplementation(async () => {
      Object.assign(snapshot, { usage: [reportFor(good, 95), reportFor(low, 20)] })
    })
    await render('overview', store)
    const cards = () => [...host.querySelectorAll('article')].filter(card => card.textContent?.match(/Low Agent|Good Agent/))
    expect(cards().map(card => card.textContent)).toEqual([expect.stringContaining('Low Agent'), expect.stringContaining('Good Agent')])

    const refresh = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Refresh')!
    await act(async () => refresh.click())
    expect(cards().map(card => card.textContent)).toEqual([
      expect.stringMatching(/Low Agent.*80%/),
      expect.stringMatching(/Good Agent.*5%/),
    ])
  })

  it.each([
    [-3 * 3_600_000, 'Read 3h ago'],
    [60_000, 'Read 2m ago'],
  ])('qualifies a reading from %s ms after this desk opened', async (offset, expected) => {
    const startedAt = performance.timeOrigin
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + 3 * 60_000)
    const store = makeStore()
    Object.assign(store.getSnapshot(), { usage: store.getSnapshot().usage.map(report => ({ ...report, fetchedAt: startedAt + offset })) })
    await render('overview', store)
    expect(document.body.textContent).toContain(expected)
  })

  it.each([-30, 30])('uses Host time with a renderer wall offset of %s minutes', async offset => {
    const hostNow = Date.now()
    const store = makeStore()
    store.hostTime = () => ({ lowerMs: hostNow, upperMs: hostNow + 1 })
    Object.assign(store.getSnapshot(), { usage: store.getSnapshot().usage.map(report => ({ ...report, fetchedAt: hostNow - 60_000 })) })
    vi.spyOn(Date, 'now').mockReturnValue(hostNow + offset * 60_000)
    await render('overview', store)
    expect(document.body.textContent).toContain('Read 1m ago')
  })

  it.each([-30, 30])('keeps a Short reading, summary, and Plans count at %s minute wall skew with a silent runtime', async offset => {
    const hostNow = Date.now()
    const store = makeStore()
    const reading = { ...reportFor(low, 90), fetchedAt: hostNow - 60_000 }
    Object.assign(store.getSnapshot(), { usage: [reading], usageAsked: [good.id] })
    store.hostTime = () => ({ lowerMs: hostNow, upperMs: hostNow + 1 })
    vi.spyOn(Date, 'now').mockReturnValue(hostNow + offset * 60_000)
    await render('overview', store)
    expect(host.textContent).toContain('Low Agent is running low.')
    expect(host.querySelector('output[aria-label="Plans with little or no room"]')?.textContent ?? '').toContain('1 low')
    const card = [...host.querySelectorAll('article')].find(node => node.textContent?.includes('Low Agent'))
    expect(card?.textContent).toContain('May run out early')
    expect(store.getSnapshot().usage[0]).toBe(reading)
    expect(store.getSnapshot().usage[0]?.fetchedAt).toBe(reading.fetchedAt)
  })

  it('updates the Plans count and summary when the first Host sample arrives', async () => {
    const hostNow = Date.now()
    const store = makeStore()
    let snapshot = { ...store.getSnapshot(), usage: [{ ...reportFor(low, 90), fetchedAt: hostNow - 60_000 }], usageAsked: [good.id] }
    let interval: { lowerMs: number; upperMs: number } | null = null
    const listeners = new Set<() => void>()
    store.getSnapshot = () => snapshot
    store.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
    store.hostTime = () => interval
    await render('overview', store)
    expect(host.querySelector('output[aria-label="Plans with little or no room"]')?.textContent ?? '').not.toContain('1 low')
    expect(host.textContent).not.toContain('Low Agent is running low.')
    await act(async () => { interval = { lowerMs: hostNow, upperMs: hostNow + 1 }; snapshot = { ...snapshot }; listeners.forEach(listener => listener()) })
    expect(host.querySelector('output[aria-label="Plans with little or no room"]')?.textContent ?? '').toContain('1 low')
    expect(host.textContent).toContain('Low Agent is running low.')
    const card = [...host.querySelectorAll('article')].find(node => node.textContent?.includes('Low Agent'))
    expect(card?.textContent).toContain('May run out early')
    expect([...card!.querySelectorAll('[title]')].find(node => node.textContent === 'May run out early')?.getAttribute('title')).toBe('At the rate it is going, a limit runs out before it resets. Slow down, or move work to another account, to keep going until then.')
  })

  it('says it is reading transcripts on a first scan, then shows the figures by itself when the scan ends', async () => {
    const store = makeStore()
    const empty = { days: 30, currency: 'USD', totalCost: 0, totalTokens: 0, provenance: 'listPrice',
      coverage: { priced: 0, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 0, daysRequested: 30 },
      rows: [], daily: [], scannedAt: null }
    const read = { ...empty, totalCost: 1314, totalTokens: 2_500_000, coverage: { ...empty.coverage, priced: 1, daysCovered: 30 },
      scannedAt: Date.now() }
    let snapshot = { ...store.getSnapshot(), scan: { running: true, filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0,
      startedAt: Date.now(), finishedAt: null, error: null } } as AppSnapshot
    const listeners = new Set<() => void>()
    store.getSnapshot = () => snapshot
    store.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
    store.ledger = vi.fn(async () => (snapshot.scan?.finishedAt ? read : empty) as never)
    await render('overview', store)
    expect(host.textContent).toContain('Reading transcripts for the first time…')
    expect(host.textContent).not.toContain('$0')
    await act(async () => {
      snapshot = { ...snapshot, scan: { ...snapshot.scan!, running: false, finishedAt: Date.now() } }
      listeners.forEach(listener => listener())
    })
    await act(async () => { await Promise.resolve() })
    expect(host.textContent).not.toMatch(/Reading transcripts( for the first time)?…/)
    expect(host.textContent).toContain('$1,314')
  })

  it('asks again on each of the store’s scan ticks, not on each file, and holds the totals while still counting', async () => {
    const store = makeStore()
    const empty = { days: 30, currency: 'USD', totalCost: 0, totalTokens: 0, provenance: 'listPrice',
      coverage: { priced: 0, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 0, daysRequested: 30 },
      rows: [], daily: [], scannedAt: null }
    // What the store holds after the newest transcripts: real rows, no finished scan behind them yet.
    const partial = { ...empty, totalCost: 210, totalTokens: 400_000, coverage: { ...empty.coverage, priced: 1, daysCovered: 30 },
      daily: [{ day: Date.now(), runtime: 'good', cost: 210, tokens: 400_000 }] }
    let snapshot = { ...store.getSnapshot(), scanRefresh: 0, scan: { running: true, filesDone: 0, filesTotal: 7115, bytesDone: 0, bytesTotal: 0,
      startedAt: Date.now(), finishedAt: null, error: null } } as AppSnapshot
    const listeners = new Set<() => void>()
    const progress = async (filesDone: number, tick = false) => {
      await act(async () => {
        snapshot = { ...snapshot, scanRefresh: snapshot.scanRefresh + (tick ? 1 : 0), scan: { ...snapshot.scan!, filesDone } }
        listeners.forEach(listener => listener())
      })
      await act(async () => { await Promise.resolve() })
    }
    store.getSnapshot = () => snapshot
    store.subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
    store.ledger = vi.fn(async () => ((snapshot.scan?.filesDone ?? 0) > 0 ? partial : empty) as never)
    await render('overview', store)
    expect(host.textContent).toContain('Reading transcripts for the first time…')
    // Twenty files of seven thousand: the store ticks at the first count, and the figures follow.
    const asked = vi.mocked(store.ledger).mock.calls.length
    await progress(20, true)
    expect(vi.mocked(store.ledger).mock.calls.length).toBeGreaterThan(asked)
    // A sum of twenty files is not the total. It shows, and every place it shows it is marked as one (UX round 12-15).
    expect(host.textContent).toContain('$210.00so far')
    expect(host.textContent).not.toMatch(/\$210(?!\.00 ?so far)/)
    expect(host.textContent).toContain('20 of 7,115 files read')
    // Said once: the headline counts, the line under it is only the progress (blind test round 24).
    expect(host.textContent).not.toContain('Still counting ·')
    expect(host.textContent).toMatch(/all agent use on this Mac/i)
    expect(host.textContent).not.toMatch(/Reading transcripts( for the first time)?…/)

    // Progress between ticks asks nothing new; the next tick does. Until that
    // answer lands the last one stays on screen: the figures never blank back
    // to a dash between two totals.
    const waiting: ((value: unknown) => void)[] = []
    const later = { ...partial, totalCost: 480, daily: [{ ...partial.daily[0]!, cost: 480 }] }
    const before = vi.mocked(store.ledger).mock.calls.length
    vi.mocked(store.ledger).mockImplementation(() => new Promise(resolve => { waiting.push(resolve) }) as never)
    await progress(40)
    expect(vi.mocked(store.ledger).mock.calls.length).toBe(before)
    expect(host.textContent).toContain('40 of 7,115 files read')
    await progress(60, true)
    expect(vi.mocked(store.ledger).mock.calls.length).toBeGreaterThan(before)
    expect(host.textContent).toContain('$210.00so far')
    await act(async () => { waiting.forEach(land => land(later)); await Promise.resolve() })
    expect(host.textContent).toContain('$480.00so far')
    expect(host.textContent).not.toMatch(/\$480(?!\.00 ?so far)/)
    expect(host.textContent).toContain('60 of 7,115 files read')

    // The read finishes: now the sum is the total, and it shows.
    vi.mocked(store.ledger).mockImplementation(async () => ({ ...later, scannedAt: Date.now() }) as never)
    await act(async () => {
      snapshot = { ...snapshot, scanRefresh: snapshot.scanRefresh + 1, scan: { ...snapshot.scan!, running: false, filesDone: 7115, finishedAt: Date.now() } }
      listeners.forEach(listener => listener())
    })
    await act(async () => { await Promise.resolve() })
    await vi.waitFor(() => expect(host.textContent).toContain('$480.00'))
    expect(host.textContent).not.toContain('Counting…')
    expect(host.textContent).not.toMatch(/\$480(?:\.00)? ?so far/)
  })

  it('shows an unverified read when the Host has no clock capability', async () => {
    const store = makeStore()
    Object.assign(store.getSnapshot(), { usage: [reportFor(low, 90)], usageAsked: [good.id] })
    store.hostTime = () => null
    await render('overview', store)
    expect(readNote()).toBe('Read time unverified')
    expect(document.body.textContent).toContain('Not current')
    // Each word explains itself on hover, and the page says once whose history it counts.
    const notCurrent = [...host.querySelectorAll('[title]')].find(node => node.textContent === 'Not current')
    expect(notCurrent?.getAttribute('title')).toContain('last figures the agent reported')
    expect([...host.querySelectorAll('[title]')].some(node => node.textContent === 'Last known figures — it may have used more since'
      && node.getAttribute('title')?.includes('Refresh asks again'))).toBe(true)
    expect(document.querySelector('h1')?.title).toContain('whole history on this Mac, not only work done in HarnessDesk')
    expect(host.textContent).not.toContain('Low Agent is running low.')
    expect(host.querySelector('output[aria-label="Plans with little or no room"]')?.textContent ?? '').not.toContain('1 low')
  })

  it.each([true, false])('includes a healthy account with limits (native metering: %s)', async metered => {
    const store = makeStore()
    Object.assign(store.getSnapshot(), { runtimes: [low, { ...good, capabilities: { ...good.capabilities, metered } }] })
    await render('overview', store)
    const region = host.querySelector('section[aria-label="What is left"]')!
    expect(region.textContent).toContain('Low Agent')
    expect(region.textContent).toContain('Good Agent')
    expect(region.querySelectorAll('article')).toHaveLength(2)
  })

  it('switches the page shown when a different row is clicked', async () => {
    await render('overview')
    expect(document.body.textContent).toContain('What is left')
    await act(async () => railButton('Activity').click())
    expect(document.body.textContent).toContain('When it ran')
    expect(document.body.textContent).not.toContain('What is left')
  })

  it('shows the low count beside the tablist when an account is spent or low', async () => {
    await render('overview')
    const badge = host.querySelector('output[aria-label="Plans with little or no room"]')
    expect(badge?.textContent).toContain('1 low')
    expect(badge?.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('warning')
    expect(badge?.closest('[role="tablist"]')).toBeNull()
  })

  it('keeps the shared tabs in view order with one keyboard tab stop', async () => {
    await render('overview')
    const rows = ['Overview', 'Plans', 'Spend', 'Activity', 'Projects'].map(label =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === label)!)
    await act(async () => rows[0]!.focus())
    expect(document.activeElement).toBe(rows[0])
    expect(rows.map(row => row.tabIndex)).toEqual([0, -1, -1, -1, -1])

  })
})

describe('the header’s account scope', () => {
  const openScopeMenu = async (): Promise<void> => {
    const trigger = document.querySelector<HTMLButtonElement>('[title="Scope the dashboard to one runtime"]')!
    await act(async () => trigger.click())
  }

  const chooseAccount = async (name: string): Promise<void> => {
    await openScopeMenu()
    const row = [...document.querySelectorAll('[role="menuitemradio"]')].find((node) =>
      node.textContent?.includes(name),
    )
    expect(row, `no scope row for "${name}"`).toBeDefined()
    await act(async () => (row as HTMLElement).click())
  }

  const scopeTrigger = (): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>('[title="Scope the dashboard to one runtime"]')!

  it('takes the read note from the selected account rather than an older account outside its scope', async () => {
    const startedAt = performance.timeOrigin
    vi.spyOn(Date, 'now').mockReturnValue(startedAt + 3 * 60_000)
    const store = makeStore()
    Object.assign(store.getSnapshot(), { usage: store.getSnapshot().usage.map(report => ({ ...report,
      fetchedAt: report.runtime === low.id ? startedAt - 3_600_000 : startedAt + 60_000,
    })) })
    await render('overview', store)
    // All runtimes: the newest reading, and the older one named with its own age, as its card has it. It is said on
    // the button that reads them again.
    expect(readNote()).toBe('Read 2m ago · Low Agent 1h ago')
    await chooseAccount('Good Agent')
    expect(readNote()).toBe('Read 2m ago')
  })

  it('scopes whichever view is open, not only the one it was chosen from', async () => {
    await render('spend')
    expect(document.querySelector('[data-topbar-title]')).toBeNull()
    await chooseAccount('Low Agent')
    // The scope moves the control beside the title, the same thing clicking
    // that account in the old rail used to do — the title itself stays the
    // view's own name (review of #1057, NIT 3).
    expect(document.querySelector('[data-topbar-title]')).toBeNull()
    expect(scopeTrigger().textContent).toContain('Low Agent')
  })

  it('keeps the scope when the rail switches views', async () => {
    await render('overview')
    await chooseAccount('Low Agent')
    expect(scopeTrigger().textContent).toContain('Low Agent')
    await act(async () => railButton('Activity').click())
    expect(document.querySelector('[data-topbar-title]')).toBeNull()
    expect(scopeTrigger().textContent).toContain('Low Agent')
  })
})

describe('Dashboard drill-downs and deferred reads', () => {
  it('opens the selected account directly in Plans', async () => {
    await render()
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="View plan details for Good Agent"]')!.click())
    expect(host.querySelector('button[aria-label="Details for Good Agent"]')?.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector('button[aria-label="Details for Low Agent"]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('only reads the scoped calendar when Activity opens and retains its selection', async () => {
    const store = makeStore()
    const ledger = vi.mocked(store.ledger)
    ledger.mockImplementation(async ({ days }) => ({
      days, currency: 'USD', totalCost: null, totalTokens: 0, provenance: 'unknown',
      coverage: { priced: 0, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 0, daysRequested: days },
      rows: [], daily: [], scannedAt: null,
    }))
    await render('plans', store)
    expect(ledger).not.toHaveBeenCalled()
    const scope = document.querySelector<HTMLButtonElement>('[title="Scope the dashboard to one runtime"]')!
    await act(async () => scope.click())
    const agent = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent?.includes('Low Agent'))!
    await act(async () => agent.click())
    await act(async () => railButton('Overview').click())
    expect(ledger.mock.calls.map(([query]) => query.days)).toEqual([30, 60])
    await act(async () => railButton('Activity').click())
    expect(ledger).toHaveBeenLastCalledWith({ days: 365, groupBy: 'runtime', runtime: low.id })
    // The Dashboard's choices are in-page menus: a native popup never shows in a view of the desk.
    const showBy = () => document.querySelector<HTMLButtonElement>('button[title="Show by"]')!
    expect(showBy().textContent).toContain('Recent weeks')
    await act(async () => showBy().click())
    const byRuntime = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent?.includes('By runtime'))!
    await act(async () => byRuntime.click())
    await act(async () => railButton('Overview').click())
    await act(async () => railButton('Activity').click())
    expect(showBy().textContent).toContain('By runtime')
    expect(ledger).toHaveBeenCalledTimes(3)
  })
})

// UX round 12-15: the Projects range and Spend's Measure, range and Bars controls opened nothing anyone could see —
// a native popup is drawn outside the page. Each is now an in-page menu that opens and applies.
describe('Dashboard choices open in the page and apply', () => {
  const emptyLedger = async ({ days }: { days: number }) => ({
    days, currency: 'USD', totalCost: null, totalTokens: 0, provenance: 'unknown' as const,
    coverage: { priced: 0, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: 0, daysRequested: days },
    rows: [], daily: [], scannedAt: null,
  })
  const choose = async (control: string, option: string): Promise<void> => {
    const trigger = document.querySelector<HTMLButtonElement>(`button[title="${control}"]`)
    expect(trigger, `no menu control "${control}"`).not.toBeNull()
    expect(document.querySelector(`select[aria-label="${control}"]`)).toBeNull()
    await act(async () => trigger!.click())
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(node => node.textContent?.trim().startsWith(option))
    expect(item, `"${control}" offers no "${option}"`).toBeDefined()
    await act(async () => item!.click())
  }

  it('lets the project table read another range', async () => {
    const store = makeStore()
    vi.mocked(store.ledger).mockImplementation(emptyLedger as never)
    await render('projects', store)
    await choose('Project ledger range', '7d')
    expect(vi.mocked(store.ledger)).toHaveBeenLastCalledWith(expect.objectContaining({ days: 7, groupBy: 'project' }))
  })

  it('lets Spend change its measure, range and chart', async () => {
    const store = makeStore()
    vi.mocked(store.ledger).mockImplementation(emptyLedger as never)
    await render('spend', store)
    await choose('How far back', '90d')
    expect(vi.mocked(store.ledger).mock.calls.some(([query]) => query.days === 90)).toBe(true)
    const details = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.includes('Usage details'))
    if (details && details.getAttribute('aria-expanded') !== 'true') await act(async () => details.click())
    await choose('Bars or line', 'Line')
    expect(store.setSpendChartMode).toHaveBeenCalledWith('line')
    const before = document.querySelector<HTMLButtonElement>('button[title="Measure"]')!.textContent
    await choose('Measure', 'Cost')
    expect(document.querySelector<HTMLButtonElement>('button[title="Measure"]')!.textContent).not.toBe(before)
  })
})

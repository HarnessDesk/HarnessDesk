import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SCENES } from '../../site-demo/scenes'
import { SiteScene } from '../../site-demo/scene'
import { dashboardData } from '../../site-demo/dashboard'
import { PAGE_SCENES } from '../../site-demo/pages'
import { RACE_PAGES } from '../../site-demo/race-pages'
import { raceStore, README_RACE_URLS } from './readme-race'
import { mountedViews } from '../state/workbench'
import { buildYearGrid, busiestDay, busiestWeekday, dayLabelLong, leadingAgent, streaksFor, WEEKDAY_NAMES } from '../lib/heat'
import { formatTokens } from '../lib/context-usage'
import { planRows } from '../lib/plans-table'
import { periodTotals, stackDaily } from '../lib/ledger'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const NOW = new Date('2026-10-08T13:30:00').getTime()
let root: Root
let host: HTMLDivElement
const message = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { data }))
const press = async (name: string, scope: ParentNode = host) => {
  const control = [...scope.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"], button')]
    .find(node => (node.textContent ?? '').trim() === name || node.getAttribute('aria-label') === name)
  if (control) { await act(async () => control.click()); return control }
  const option = [...scope.querySelectorAll<HTMLOptionElement>('select option')].find(node => node.textContent?.trim() === name)
  expect(option, name).toBeDefined()
  const select = option!.parentElement as HTMLSelectElement
  await act(async () => { select.value = option!.value; select.dispatchEvent(new Event('change', {bubbles:true})) })
  return select
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.removeAttribute('data-hd-dark-theme')
})

it('registers the full Dashboard, three focused 672 × 432 views, the 800 × 500 tour pages, the 1200 × 750 hero race and the two showcase scenes', () => {
  expect(Object.keys(SCENES).filter(name => !name.startsWith('home-'))).toEqual(['dashboard', 'dashboard-spend', 'dashboard-limits', 'dashboard-activity',
    'tour-teams', 'tour-run', 'tour-flows', 'tour-library', 'tour-runtimes', 'tour-chats', 'hero-race', 'showcase-run', 'showcase-board'])
  expect(SCENES['hero-race']).toEqual({ width: 1200, height: 750 })
  expect(SCENES['showcase-run']).toEqual({ width: 1260, height: 520 })
  expect(SCENES['showcase-board']).toEqual({ width: 1480, height: 540 })
  for (const name of ['tour-teams', 'tour-run', 'tour-flows', 'tour-library', 'tour-runtimes', 'tour-chats'] as const) {
    expect(SCENES[name]).toEqual({ width: 800, height: 500 })
  }
  expect(SCENES.dashboard).toMatchObject({ width: 960, height: 600 })
  for (const name of ['dashboard-spend', 'dashboard-limits', 'dashboard-activity'] as const) {
    expect(SCENES[name]).toEqual({ width: 672, height: 432 })
  }
})

it.each(['light', 'dark'] as const)('boots focused Spend in %s and changes the chart with Line', async theme => {
  await act(async () => root.render(<SiteScene name="dashboard-spend" theme={theme} />))
  expect([...host.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label'))).toEqual(['What it cost'])
  expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'dark')
  const scene = host.querySelector<HTMLElement>('[data-site-scene]')!
  expect([scene.style.width, scene.style.height]).toEqual(['672px', '432px'])
  expect(host.textContent).not.toContain('Rescan')
  const before = host.innerHTML
  await press('Line')
  expect(host.innerHTML).not.toBe(before)
  expect([...host.querySelectorAll('[role="radio"][aria-checked="true"], select option:checked')].find(node => ['Line','Bars','By runtime'].includes(node.textContent ?? ''))?.textContent).toBe('Line')
  await press('7d')
  expect(host.textContent).toContain('Last 7 days')
  await act(async () => message({ type: 'theme', value: theme === 'light' ? 'dark' : 'light' }))
  expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'light')
})

it.each(['light', 'dark'] as const)('boots focused Limits in %s and opens and closes the first account', async theme => {
  await act(async () => root.render(<SiteScene name="dashboard-limits" theme={theme} />))
  expect([...host.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label'))).toEqual(['What is left'])
  expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'dark')
  expect(host.textContent).toContain('Windows')
  expect(host.textContent).toContain('Allowances')
  expect(host.textContent).toContain('Balances')
  expect(host.querySelectorAll('tbody > tr')).toHaveLength(6)
  const account = host.querySelector<HTMLElement>('button[aria-expanded]')!
  const before = host.innerHTML
  await act(async () => account.click())
  expect(account.getAttribute('aria-expanded')).toBe('true')
  expect(host.innerHTML).not.toBe(before)
  expect(host.textContent).toContain('Value')
  await act(async () => account.click())
  expect(account.getAttribute('aria-expanded')).toBe('false')
})

it.each(['light', 'dark'] as const)('boots focused Activity in %s and changes to By runtime with reduced motion', async theme => {
  await act(async () => root.render(<SiteScene name="dashboard-activity" theme={theme} motion="reduce" />))
  expect([...host.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label'))).toEqual(['When it ran'])
  expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'dark')
  expect(host.textContent).toContain('141.6B')
  const before = host.innerHTML
  await press('By runtime')
  expect(host.innerHTML).not.toBe(before)
  expect(host.querySelector('[aria-label="Tokens or cost per day, per runtime, last 13 weeks"]')).not.toBeNull()
  await act(async () => { message({ type: 'visible', value: false }); vi.advanceTimersByTime(60_000) })
  expect([...host.querySelectorAll('[role="radio"][aria-checked="true"], select option:checked')].find(node => ['Line','Bars','By runtime'].includes(node.textContent ?? ''))?.textContent).toBe('By runtime')
  await press('Cost')
  expect(host.textContent).not.toContain('141.6B')
})

it.each(['light', 'dark'] as const)('boots the entire shipping Dashboard in %s at cost, and follows live theme messages', async theme => {
  await act(async () => root.render(<StrictMode><SiteScene name="dashboard" theme={theme} /></StrictMode>))
  expect([...host.querySelectorAll('section[aria-label]')].map(node => node.getAttribute('aria-label')))
    .toEqual(['What it cost', 'Where it went', 'What is left', 'When it ran'])
  expect(host.querySelector('[aria-label="Window navigation"]')).toBeNull()
  expect(host.querySelector('[data-scene-pointer]')).toBeNull()
  expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'dark')
  await act(async () => message({ type: 'theme', value: theme === 'light' ? 'dark' : 'light' }))
  expect(document.body.hasAttribute('data-hd-dark-theme')).toBe(theme === 'light')
})

it('serves both race lanes from pages beside the demo', () => {
  expect(Object.keys(RACE_PAGES).sort()).toEqual(Object.values(README_RACE_URLS).sort())
  const served = Object.keys(import.meta.glob('../../site-demo/public/race/*.html')).map(path => path.replace('../../site-demo/public/', ''))
  expect(Object.values(RACE_PAGES).sort()).toEqual(served.sort())
})

it('points both of the hero race’s Browsers at the lanes, not at the preview tile page', () => {
  const urls = mountedViews(raceStore('light').getSnapshot().workbench)
    .flatMap(({ mounted }) => mounted.view.kind === 'browser' ? mounted.view.tabs.map(tab => tab.url) : [])
    .sort()
  expect(urls).toEqual(Object.values(README_RACE_URLS).sort())
  expect(urls.some(url => url.includes('tile-page'))).toBe(false)
})

it('changes the chart, breakdown, range, account detail and activity through real controls', async () => {
  await act(async () => root.render(<SiteScene name="dashboard" />))
  const before = host.innerHTML
  await press('Line')
  expect(host.innerHTML).not.toBe(before)
  expect([...host.querySelectorAll('[role="radio"][aria-checked="true"], select option:checked')].find(node => ['Line','Bars','By runtime'].includes(node.textContent ?? ''))?.textContent).toBe('Line')
  const breakdown = host.querySelector('section[aria-label="Where it went"]')!
  await press('By model', breakdown)
  expect(breakdown.textContent).toContain('claude-opus-5-5')
  expect([...breakdown.querySelectorAll('th')].map(node => node.textContent)).toEqual(['Name', 'Share'])
  expect(breakdown.textContent).toContain('Other · 34')
  await press('By project', breakdown)
  expect(breakdown.textContent).toContain('storefront')
  expect(breakdown.textContent).not.toContain('claude-opus-5-5')
  await press('7d')
  expect(host.textContent).toContain('Last 7 days')
  const account = host.querySelector('section[aria-label="What is left"] button[aria-expanded]') as HTMLElement
  await act(async () => account.click())
  expect(account.getAttribute('aria-expanded')).toBe('true')
  expect(host.textContent).toMatch(/22%\s*left/)
  expect(host.textContent).toContain('Pro')
  expect(host.textContent).toContain('Value')
  // Pace is said as a time: the demo's Weekly runs out before its reset.
  expect(host.textContent).toMatch(/Runs out ~[^,]+, before its [^.]+ reset/)
  const activity = host.querySelector('section[aria-label="When it ran"]')!
  await press('By hour', activity)
  expect(activity.querySelector('[aria-label="Tokens or calls by local weekday and hour, last 12 months"]')).not.toBeNull()
  await press('Calls', activity)
  expect(activity.textContent).toContain('Calls, last 12 months')
  await press('By runtime', activity)
  expect(host.querySelector('[aria-label="Tokens or cost per day, per runtime, last 13 weeks"]')).not.toBeNull()
})

it('omits the cost footer and every unscanned year hatch', async () => {
  await act(async () => root.render(<SiteScene name="dashboard" />))
  const cost = host.querySelector('section[aria-label="What it cost"]')!
  expect(cost.querySelector('[data-slot="chart-foot"]')).toBeNull()
  expect(cost.querySelector('[data-slot="chart-hint"]')?.textContent).toBe('30 of 30 days with usage')
  expect(cost.textContent).not.toContain('Rescan')
  const year = host.querySelector('section[aria-label="When it ran"]')!
  expect(year.querySelector('[data-state="not-scanned"]')).toBeNull()
  expect(year.textContent).not.toContain('No record yet')
})

it.each([undefined, 'reduce'] as const)('stays interactive without auto-cycling, including motion=%s and hidden messages', async motion => {
  await act(async () => root.render(<SiteScene name="dashboard" motion={motion} />))
  await press('Line')
  await act(async () => { message({ type: 'visible', value: true }); vi.advanceTimersByTime(20_000) })
  await act(async () => { message({ type: 'visible', value: false }); vi.advanceTimersByTime(60_000) })
  expect([...host.querySelectorAll('[role="radio"][aria-checked="true"], select option:checked')].find(node => ['Line','Bars','By runtime'].includes(node.textContent ?? ''))?.textContent).toBe('Line')
  await press('Bars')
  expect([...host.querySelectorAll('[role="radio"][aria-checked="true"], select option:checked')].find(node => ['Line','Bars','By runtime'].includes(node.textContent ?? ''))?.textContent).toBe('Bars')
  expect(host.querySelector('[data-scene-pointer]')).toBeNull()
})

it('keeps synthetic usage accounts in distinct placeholder domains', () => {
  const accounts = dashboardData(NOW).store.getSnapshot().usage.slice(0, 2).map(report => report.account)
  expect(accounts.every(account => account?.endsWith('@example.com') === true)).toBe(true)
  expect(new Set(accounts).size === accounts.length).toBe(true)
})

it('supplies a busy, consistent year and six correctly classified demo accounts', () => {
  const data = dashboardData(NOW)
  const snapshot = data.store.getSnapshot()
  expect(snapshot.runtimes.map(info => info.presentation.name)).toEqual([
    'Claude Code', 'Grok Build', 'Codex', 'Gemini CLI', 'Cline', 'OpenCode', 'Antigravity CLI', 'DeepSeek',
  ])
  expect(snapshot.usage.map(report => report.account)).toEqual([
    'dev@example.com', 'assistant@example.com', 'review@example.com', 'studio@example.com', null, 'api@example.com',
  ])
  const rows = planRows(snapshot.usage, NOW)
  // The demo's Codex Weekly runs out before its reset, which is Short, not merely Low.
  expect(rows.map(row => row.status)).toEqual(['short', 'ready', 'ready', 'ready', 'ready', 'ready'])
  expect(Object.fromEntries(rows.map(row => [row.report.account ?? 'signed-in', row.view.hero?.remainingPercent ?? null]))).toEqual({
    'dev@example.com': 22, 'assistant@example.com': 64, 'review@example.com': 93,
    'studio@example.com': 88, 'signed-in': 100, 'api@example.com': null,
  })
  const ledger = data.ledger(30, 'runtime')
  expect(ledger.totalCost).toBeCloseTo(27_418, 0)
  const week = periodTotals(stackDaily(ledger, NOW), [7])[0]!
  // Last seven days includes today; its still-running bucket makes this partial.
  expect(week.cost).toBeCloseTo(6_218.8, 1)
  expect(data.ledger(7, 'runtime').totalCost).toEqual(expect.closeTo(week.cost, 1))
  expect(week).not.toHaveProperty('partial')
  expect(week).not.toHaveProperty('change')
  expect(ledger.daily.filter(row => row.day === Math.max(...ledger.daily.map(day => day.day))).reduce((sum, row) => sum + row.cost, 0)).toBeCloseTo(138.4, 1)
  const year = data.ledger(365, 'runtime')
  expect(year.totalTokens).toBeCloseTo(141_600_000_000, -1)
  const cells = buildYearGrid(year, NOW).weeks.flat().filter(cell => cell !== null)
  expect(cells).toHaveLength(365)
  expect(cells.every(cell => cell.scanned)).toBe(true)
  expect(cells.filter(cell => cell.tokens > 0)).toHaveLength(354)
  expect(streaksFor(cells, 'tokens')).toEqual({ current: 61, best: 61 })
  const busiest = busiestDay(cells, 'tokens')!
  expect(new Date(busiest.day).getMonth()).toBe(8)
  expect(new Date(busiest.day).getDay()).toBe(0)
  expect(busiest.tokens).toBeCloseTo(10_300_000_000, -1)
  expect(new Set(cells.filter(cell => cell.tokens > 0).map(cell => new Date(cell.day).getMonth())).size).toBe(12)
  const roster = new Set(snapshot.runtimes.map(info => info.id))
  expect(year.daily.every(row => roster.has(row.runtime))).toBe(true)
  expect(year.hourly!.every(row => roster.has(row.runtime))).toBe(true)
  expect(year.hourly!.reduce((sum, row) => sum + row.tokens, 0)).toBeCloseTo(year.totalTokens!, -1)
  const next = dashboardData(NOW + 86_400_000).ledger(365, 'runtime')
  expect(Math.max(...next.daily.map(day => day.day))).toBe(Math.max(...year.daily.map(day => day.day)) + 86_400_000)
  expect(data.ledger(365, 'runtime')).toBe(year)
  const runtime = next.daily[0]!.runtime
  const dailyTuesday = next.daily.filter(row => row.runtime === runtime && new Date(row.day).getDay() === 2).reduce((sum, row) => sum + row.tokens, 0)
  const hourlyTuesday = next.hourly!.filter(row => row.runtime === runtime && row.weekday === 2).reduce((sum, row) => sum + row.tokens, 0)
  expect(hourlyTuesday).toBeCloseTo(dailyTuesday, -1)
})

it('gives every weekday work in every month, with lighter weekends and a gradual ramp', () => {
  const cells = buildYearGrid(dashboardData(NOW).ledger(365, 'runtime'), NOW).weeks.flat().filter(cell => cell !== null)
  const monthOf = (day: number) => `${new Date(day).getFullYear()}-${new Date(day).getMonth() + 1}`
  for (const month of new Set(cells.map(cell => monthOf(cell.day)))) for (let weekday = 0; weekday < 7; weekday++) {
    const days = cells.filter(cell => monthOf(cell.day) === month && new Date(cell.day).getDay() === weekday)
    expect(days.filter(cell => cell.tokens > 0).length, `month ${month}, weekday ${weekday}`).toBeGreaterThanOrEqual(Math.min(2, days.length))
  }
  const ordinary = cells.filter(cell => cell.tokens > 0 && cell.tokens < 10_000_000_000)
  const average = (days: typeof cells) => days.reduce((sum, day) => sum + day.tokens, 0) / days.length
  expect(average(ordinary.filter(cell => [0, 6].includes(new Date(cell.day).getDay()))))
    .toBeLessThan(average(ordinary.filter(cell => ![0, 6].includes(new Date(cell.day).getDay()))))
  const quarters = [0, 1, 2, 3].map(index => average(cells.slice(index * 91, (index + 1) * 91)))
  expect(quarters[1]).toBeGreaterThan(quarters[0]!)
  expect(quarters[2]).toBeGreaterThan(quarters[1]!)
  expect(quarters[3]).toBeGreaterThan(quarters[2]!)
  expect(cells.filter(cell => cell.tokens === 0).length).toBeGreaterThan(0)
  expect(cells.filter(cell => cell.tokens > 0).length).toBeGreaterThan(330)
})

it('renders Activity facts and its busiest weekday from the fictional year', async () => {
  const cells = buildYearGrid(dashboardData(NOW).ledger(365, 'runtime'), NOW).weeks.flat().filter(cell => cell !== null)
  await act(async () => root.render(<SiteScene name="dashboard" />))
  const facts = host.querySelectorAll('section[aria-label="When it ran"] [data-slot="chart-card"] [data-slot="stat"]')
  expect(facts[0]?.textContent).toBe(`Tokens${formatTokens(cells.reduce((sum, cell) => sum + cell.tokens, 0))}Last 12 months`)
  expect(facts[1]?.textContent).toBe('Days with records365 / 365')
  const active = cells.filter(cell => cell.tokens > 0).length
  const idle = 365 - active
  // Active days says why it trails Days with records: the recorded days that used no tokens.
  expect(facts[2]?.textContent).toBe(`Active days${active}${idle > 0 ? `${idle} ${idle === 1 ? 'day' : 'days'} on record had no tokens` : ''}`)
  const streak = streaksFor(cells, 'tokens')
  expect(facts[3]?.textContent).toBe(`Recorded streak${streak.current} daysBest: ${streak.best} days`)
  expect(host.textContent).toContain(`Busiest on ${WEEKDAY_NAMES[busiestWeekday(cells, 'tokens')!]}s`)
  const peak = busiestDay(cells, 'tokens')!
  expect(facts[4]?.textContent).toBe(`Busiest day${formatTokens(peak.tokens)}${dayLabelLong(peak.day)}`)
  expect(leadingAgent(cells, 'tokens')).toBe('claude')
  expect(facts[5]?.textContent).toBe('Did the most' + dashboardData(NOW).store.getSnapshot().runtimes[0]!.presentation.name)
})

it.each([
  ['tour-teams', 'teams'],
  ['tour-run', 'work'],
  ['tour-flows', 'flows'],
  ['tour-library', 'library'],
  ['tour-runtimes', 'settings'],
  ['tour-chats', 'work'],
] as const)('opens %s on its destination with the agents named', (name, kind) => {
  vi.useRealTimers()
  const snapshot = PAGE_SCENES[name]().getSnapshot()
  expect(snapshot.workbench.navigation.current.kind).toBe(kind)
  const names = snapshot.runtimes.map(info => info.presentation.name)
  expect(names.length).toBeGreaterThan(0)
  for (const one of names) expect(one).not.toMatch(/^(Alpha|Beta|Gamma)$/)
})

/** A visitor whose system asks for reduced motion, with no `?motion=reduce` on the URL. */
const systemReducesMotion = () => vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: media.includes('prefers-reduced-motion'), onchange: null,
  addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }))
const boardColumn = (name: string) => [...host.querySelectorAll('[data-slot="board-column"]')].find(one => one.querySelector('h3')?.textContent?.trim().startsWith(name))
const steps = () => [...host.querySelectorAll('[data-showcase="run"] [data-slot="flow-graph"] [data-step-row]')].map(one => one.getAttribute('data-step-row'))
const pass = async (seconds: number) => { await act(async () => { vi.advanceTimersByTime(seconds * 1000) }) }

it('draws the Run\'s path and the board, each settled under reduced motion', async () => {
  await act(async () => root.render(<SiteScene name="showcase-run" theme="light" motion="reduce" />))
  /* jsdom has no layout, so the graph draws its list of steps: every step of the settled path is a row of the graph. */
  expect(steps()).toEqual(['write', 'check', 'review', 'fix', 'land', 'you'])
  expect(host.textContent).toContain('Waiting for you')
  await act(async () => root.render(<SiteScene name="showcase-board" theme="light" motion="reduce" />))
  expect([...host.querySelectorAll('[data-slot="board-column"] h3')].map(one => one.textContent?.trim().replace(/\d+$/, ''))).toEqual(['Needs you', 'Working', 'In review', 'To do', 'Ready'])
  /* The working job finished with its evidence, so it sits in Ready, not Working or Needs you. */
  expect(boardColumn('Ready')!.textContent).toContain('#4')
  expect(boardColumn('Working')!.textContent).not.toContain('#4')
  expect(boardColumn('Needs you')!.textContent).not.toContain('#4')
})

it('plays the board\'s loop: the next job is taken up, then the working one is finished into Ready', async () => {
  await act(async () => root.render(<SiteScene name="showcase-board" theme="light" />))
  expect(boardColumn('To do')!.textContent).toContain('#5')
  expect(boardColumn('Working')!.textContent).toContain('#4')
  await pass(3.4)
  expect(boardColumn('Working')!.textContent).toContain('#5')
  expect(boardColumn('To do')!.textContent).not.toContain('#5')
  expect(boardColumn('Working')!.textContent).toContain('#4')
  await pass(3)
  expect(boardColumn('Ready')!.textContent).toContain('#4')
  expect(boardColumn('Working')!.textContent).not.toContain('#4')
  expect(boardColumn('Working')!.textContent).toContain('#5')
})

it('plays the Run\'s loop to the node that waits for you', async () => {
  await act(async () => root.render(<SiteScene name="showcase-run" theme="light" />))
  expect(host.textContent).not.toContain('Waiting for you')
  await pass(7)
  expect(host.textContent).toContain('Waiting for you')
})

it('moves a pointer to the verdict only when motion is welcome', async () => {
  await act(async () => root.render(<SiteScene name="hero-race" theme="light" motion="reduce" />))
  expect(host.querySelector('[data-race-pointer]')).toBeNull()
  await act(async () => root.render(<SiteScene name="hero-race" theme="light" />))
  expect(host.querySelector('[data-race-pointer]')).not.toBeNull()
})

it('walks the pointer through waiting, moving, pressing and leaving as the loop plays', async () => {
  await act(async () => root.render(<SiteScene name="hero-race" theme="light" />))
  const phase = () => host.querySelector<HTMLElement>('[data-race-pointer]')!.dataset.phase
  expect(phase()).toBe('waiting')
  await pass(7.5)
  expect(phase()).toBe('moving')
  await pass(1)
  expect(phase()).toBe('pressed')
  await pass(2)
  expect(phase()).toBe('hidden')
})

it('honours the system\'s reduced-motion setting without a URL flag: no pointer, and every scene settled', async () => {
  systemReducesMotion()
  await act(async () => root.render(<SiteScene name="hero-race" theme="light" />))
  expect(host.querySelector('[data-site-scene]')?.getAttribute('data-scene-motion')).toBe('reduce')
  expect(host.querySelector('[data-race-pointer]')).toBeNull()
  await act(async () => root.render(<SiteScene name="showcase-run" theme="light" />))
  expect(host.textContent).toContain('Waiting for you')
  await act(async () => root.render(<SiteScene name="showcase-board" theme="light" />))
  expect(boardColumn('Ready')!.textContent).toContain('#4')
  await pass(10)
  expect(boardColumn('Ready')!.textContent).toContain('#4')
})

it('keeps the tour sidebar inert, and puts the attribute back when a render clears it', async () => {
  await act(async () => root.render(<SiteScene name="tour-run" theme="light" motion="reduce" />))
  const columns = [...host.querySelectorAll('[data-left-column]')]
  expect(columns.length).toBeGreaterThan(0)
  for (const column of columns) expect(column.hasAttribute('inert')).toBe(true)
  await act(async () => { columns[0]!.removeAttribute('inert') })
  expect(columns[0]!.hasAttribute('inert')).toBe(true)
})

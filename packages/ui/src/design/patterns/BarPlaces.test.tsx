import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BarPlacesProvider, BarViews, type BarPlaces } from './BarPlaces'
import { Page } from './Page'
import { PageOptions } from './PageOptions'
import { TopBar } from './TopBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })

/** A window with one bar and one page under it. */
const Window = ({ children, compact = false }: { children: ReactNode; compact?: boolean }) => {
  const [places, setPlaces] = useState<BarPlaces | null>(null)
  return <><TopBar place={null} places={setPlaces} more={() => null}
    {...(compact ? { tools: <button>Files</button>, compact: { more: () => null } } : {})} />
    <main><BarPlacesProvider value={places}>{children}</BarPlacesProvider></main></>
}
const bar = () => host.querySelector('[data-slot="top-bar"]')!
const page = () => host.querySelector('main')!
const Teams = () => {
  const [words, setWords] = useState('')
  return <Page width="wide"><PageOptions title="Teams" action={{ label: 'New Team', run: () => {} }}
    choices={[{ id: 'project', label: 'Project', value: '', items: [{ value: '', label: 'All projects' }], change: () => {} }]}
    search={{ label: 'Search Teams', value: words, change: setWords }} /><p>Cards for {words || 'everything'}</p></Page>
}

test('a page puts its name, its search, its choice and its act in the bar and keeps no head of its own', () => {
  act(() => root.render(<Window><Teams /></Window>))
  expect(bar().querySelector('[data-topbar="name"] h1')?.textContent).toBe('Teams')
  const acts = bar().querySelector('[data-topbar="acts"]')!
  expect(acts.querySelector('input')).not.toBeNull()
  expect(acts.querySelector('select')).not.toBeNull()
  expect([...acts.querySelectorAll('button')].at(-1)?.textContent).toBe('New Team')
  expect(page().querySelector('h1, input, select, button')).toBeNull()
  expect(host.querySelectorAll('h1')).toHaveLength(1)
})

test('a choice that comes once the page has read stands before the act, which keeps the edge', () => {
  const Changes = ({ read }: { read: boolean }) => <Page width="wide"><PageOptions title="Changes" action={{ label: 'Back to the conversation', quiet: true, run: () => {} }}
    choices={read ? [{ id: 'view', label: 'Changes views', value: 'all', items: [{ value: 'all', label: 'Everything' }], change: () => {} }] : []} /></Page>
  act(() => root.render(<Window><Changes read={false} /></Window>))
  const back = [...bar().querySelectorAll('button')].find(one => one.textContent === 'Back to the conversation')
  expect(back).toBeDefined()
  act(() => root.render(<Window><Changes read /></Window>))
  const parts = [...bar().querySelectorAll('[data-topbar="acts"] :is(select, button)')]
  expect(parts.map(one => one.tagName)).toEqual(['SELECT', 'BUTTON'])
  expect(parts[1], 'the act is the same button: what had the keyboard keeps it').toBe(back)
})

test('a field in the bar still belongs to its page', () => {
  act(() => root.render(<Window><Teams /></Window>))
  const field = bar().querySelector('input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'retry')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(page().textContent).toContain('Cards for retry')
  expect(bar().querySelector('input')).toBe(field)
})

test('without a bar over it a page draws its head in place, and behind another page it draws none', () => {
  act(() => root.render(<Teams />))
  expect(host.querySelector('h1')?.textContent).toBe('Teams')
  act(() => root.render(<BarPlacesProvider value={null}><Teams /></BarPlacesProvider>))
  expect(host.querySelector('h1')).toBeNull()
  expect(host.textContent).toContain('Cards for')
})

test('a page with a centred column names itself in the page, and in the bar where the window is narrow', async () => {
  measured(1000)
  act(() => root.render(<Window><Page width="reading"><PageOptions title="Code reviewer"><button>Start</button></PageOptions><p>Reads the diff.</p></Page></Window>))
  const name = () => host.querySelector('h1')!, start = () => [...host.querySelectorAll('button')].find(one => one.textContent === 'Start')!
  const head = page().querySelector('[data-page-head]')!
  expect(head.contains(name())).toBe(true)
  expect(name().getAttribute('data-role')).toBe('page')
  expect(head.contains(start())).toBe(true)
  expect(bar().querySelector('[data-topbar="acts"]')?.textContent).toBe('')
  act(() => start().focus())
  await act(async () => { measured(600); window.dispatchEvent(new Event('resize')) })
  expect(bar().contains(name())).toBe(true)
  expect(bar().contains(start())).toBe(true)
  expect(page().querySelector('[data-page-head]')).toBeNull()
  expect(document.activeElement).toBe(start())
  expect(host.querySelectorAll('h1')).toHaveLength(1)
})

test('the bar knows how wide a wide page is, so in a very wide window the name still stands over the words', () => {
  act(() => root.render(<Window><Page width="wide"><PageOptions title="Teams" /></Page></Window>))
  expect(bar().querySelector('[data-bar-name]')?.getAttribute('data-measure')).toBe('wide')
})

const VIEWS = [{ value: 'overview', label: 'Work' }, { value: 'board', label: 'Tasks', count: 2 }, { value: 'room', label: 'Chat' }]

test('the views stand in the bar after the name', () => {
  const change = vi.fn()
  act(() => root.render(<Window><BarViews label="Team views" items={VIEWS} value="overview" onChange={change} /></Window>))
  const views = bar().querySelector('[data-topbar="views"]')!
  expect([...views.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['Work', 'Tasks2', 'Chat'])
  expect(bar().querySelector('[data-topbar="place"]')?.nextElementSibling).toBe(views)
  act(() => views.querySelectorAll<HTMLElement>('[role="tab"]')[1]!.click())
  expect(change).toHaveBeenCalledWith('board')
})

/** jsdom has no layout: each part is as wide as its place says, and the row as wide as the test says. */
const measured = (row: number) => {
  const wide: Record<string, number> = { 'data-bar-fields': 320, 'data-bar-act': 100, 'data-bar-views': 200, 'data-topbar-full-tools': 200 }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.dataset.slot === 'top-bar' ? row
      : this.hasAttribute('data-bar-name') ? 60
        : Object.entries(wide).find(([name]) => this.hasAttribute(name) && !this.hidden)?.[1] ?? 0
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 0, height: 0, width, toJSON: () => ({}) } as DOMRect
  })
}
const Full = () => <Page width="wide"><PageOptions title="Dashboard" action={{ label: 'Refresh', quiet: true, run: () => {} }}
  search={{ label: 'Search', value: '', change: () => {} }} /><BarViews label="Views" items={VIEWS} value="overview" onChange={() => {}} /></Page>

test('a bar that gets narrow gives search to the page first, then its tools to More, then the views to one word', () => {
  measured(1000)
  act(() => root.render(<Window compact><Full /></Window>))
  expect(bar().querySelector('input')).not.toBeNull()
  act(() => { measured(700); window.dispatchEvent(new Event('resize')) })
  expect(bar().querySelector('input')).toBeNull()
  expect(page().querySelector('input')).not.toBeNull()
  expect(bar().getAttribute('data-fold')).toBe('0')
  act(() => { measured(500); window.dispatchEvent(new Event('resize')) })
  expect(bar().getAttribute('data-fold')).toBe('1')
  expect(bar().querySelector('[data-bar-views]')?.hasAttribute('hidden')).toBe(false)
  act(() => { measured(300); window.dispatchEvent(new Event('resize')) })
  expect(bar().querySelector('[data-bar-views]')?.hasAttribute('hidden')).toBe(true)
  expect(bar().querySelector('[data-bar-view]')?.textContent).toContain('Work')
  expect(bar().querySelector('[data-topbar="name"] h1')?.textContent).toBe('Dashboard')
  act(() => { measured(1000); window.dispatchEvent(new Event('resize')) })
  expect(bar().querySelector('input')).not.toBeNull()
  expect(page().querySelector('input')).toBeNull()
  expect(bar().querySelector('[data-bar-views]')?.hasAttribute('hidden')).toBe(false)
})

test('the keyboard goes along with a control that moves to the page and back', async () => {
  measured(1000)
  act(() => root.render(<Window compact><Teams /></Window>))
  const at = async (width: number) => { await act(async () => { measured(width); window.dispatchEvent(new Event('resize')) }) }
  const field = () => host.querySelector('input')!
  act(() => { field().focus(); field().setSelectionRange(0, 0) })
  for (const [width, where] of [[500, page], [1000, bar]] as const) {
    await at(width)
    expect(where().contains(field())).toBe(true)
    expect(document.activeElement).toBe(field())
  }
  act(() => host.querySelector('select')!.focus())
  await at(500)
  expect(page().contains(document.activeElement)).toBe(true)
  expect(document.activeElement).toBe(host.querySelector('select'))
  // Somewhere else by now: it stays there.
  await at(1000)
  const elsewhere = document.createElement('button')
  host.append(elsewhere)
  act(() => field().focus())
  act(() => elsewhere.focus())
  await at(500)
  expect(document.activeElement).toBe(elsewhere)
})

test('a page’s act goes last, to the end of its first row, and the keyboard with it', async () => {
  measured(380)
  act(() => root.render(<Window compact><Full /></Window>))
  const refresh = () => [...host.querySelectorAll('button')].find(one => one.textContent === 'Refresh')!
  expect(bar().querySelector('[data-bar-views]')?.hasAttribute('hidden')).toBe(true)
  expect(bar().contains(refresh())).toBe(true)
  act(() => refresh().focus())
  await act(async () => { measured(240); window.dispatchEvent(new Event('resize')) })
  expect(page().querySelector('[data-page-controls]')?.lastElementChild?.contains(refresh())).toBe(true)
  expect(document.activeElement).toBe(refresh())
})

test('views that become one button take the keyboard with them, and give it back to the view that is on', async () => {
  measured(1000)
  act(() => root.render(<Window><BarViews label="Team views" items={VIEWS} value="overview" onChange={() => {}} /></Window>))
  act(() => bar().querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!.focus())
  await act(async () => { measured(300); window.dispatchEvent(new Event('resize')) })
  expect(document.activeElement).toBe(bar().querySelector('[data-bar-view] button'))
  await act(async () => { measured(1000); window.dispatchEvent(new Event('resize')) })
  expect(document.activeElement).toBe(bar().querySelector('[role="tab"][aria-selected="true"]'))
})

test('a name that is cut is whole on hover, with what the page is for after it', () => {
  act(() => root.render(<Window><PageOptions title="A reviewer with a long name" /></Window>))
  expect(host.querySelector('h1')?.title).toBe('A reviewer with a long name')
  act(() => root.render(<Window><PageOptions title="Agents" about="Reusable roles." /></Window>))
  expect(host.querySelector('h1')?.title).toBe('Agents — Reusable roles.')
})

test('a page that is none of its views says so where the views are one button', () => {
  measured(300)
  act(() => root.render(<Window><BarViews label="Team views" items={VIEWS} value="runs" onChange={() => {}} /></Window>))
  const button = bar().querySelector('[data-bar-view] button')!
  expect(button.textContent).toBe('Views')
  expect(button.getAttribute('aria-label')).toBe('Team views')
})

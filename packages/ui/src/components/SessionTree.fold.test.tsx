import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type RuntimeInfo, type SessionSummary } from '@harnessdesk/protocol'

import { LeftColumnBody } from '../design'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { SessionTree } from './SessionTree'

/** How many rows of a project the list draws, and which. */
const RUNTIME = runtimeId('demo')
const PITCH = 34
let host: HTMLDivElement
let root: Root
/** The list's own height, in rows. Null is a list nothing can measure. */
let rowsHigh: number | null
let resized: (() => void)[]

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  rowsHigh = null
  resized = []
  vi.stubGlobal('ResizeObserver', class {
    constructor(tell: () => void) { resized.push(tell) }
    observe() {} unobserve() {} disconnect() {}
  })
  const isBody = (element: Element) => element.getAttribute('data-region') === 'sidebar-content'
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return isBody(this) && rowsHigh !== null ? rowsHigh * PITCH : 0
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const bottom = this.parentElement && isBody(this.parentElement) ? this.parentElement.querySelectorAll('[data-left-row]').length * PITCH : 0
    return { top: 0, left: 0, right: 0, width: 0, bottom, height: bottom, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const chat = (id: string, updatedAt: number, more: Partial<SessionSummary> = {}): SessionSummary => ({
  id: sessionId(id), runtime: RUNTIME, title: id, preview: null, cwd: '/shop', repo: { root: '/shop', worktree: false },
  status: { type: 'idle' }, createdAt: 1, updatedAt, ...more,
})
const chats = (count: number, name = 'chat', more: Partial<SessionSummary> = {}) =>
  Array.from({ length: count }, (_, index) => chat(`${name}-${index + 1}`, 1000 - index, more))
/** A chat in a worktree. `maker` is the chat it was made for, when that is another one. */
const inTree = (path: string, more: { done?: true; maker?: string; project?: string } = {}): Partial<SessionSummary> => ({
  cwd: path, repo: { root: more.project ?? '/shop', worktree: true }, worktree: {
    path, branch: `harnessdesk/${path.split('/').at(-1)}`, state: 'present', ...(more.done ? { done: true } : {}),
    ...(more.maker ? { madeFor: { runtime: RUNTIME, sessionId: sessionId(more.maker), title: more.maker, preview: null, createdAt: 1 } } : {}),
  },
})

const desk = (history: readonly SessionSummary[]) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async () => null) as never)
  Object.assign(store.getSnapshot(), {
    status: 'open', activeRuntime: RUNTIME, historyCursor: null,
    runtimes: [{ id: RUNTIME, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo],
    workspace: { path: '/shop', name: 'shop', lastOpenedAt: 1 }, workspaces: [{ path: '/shop', name: 'shop', lastOpenedAt: 1 }],
  })
  listed(store, history)
  return { store, request }
}
/** The store tells the screen once a frame. */
const step = async (change: () => void): Promise<void> => {
  await act(async () => { change(); await new Promise((done) => setTimeout(done, 30)) })
}
const listed = (store: AppStore, upserted: readonly SessionSummary[]): void => {
  const { handlers } = store.transport as unknown as { handlers: { onNotification: (one: unknown) => void } }
  handlers.onNotification({ method: 'session/indexChanged', params: { upserted, removed: [] } })
}
const draw = async (store: AppStore): Promise<void> => {
  await step(() => root.render(<StoreProvider store={store}><LeftColumnBody><SessionTree now={2000} /></LeftColumnBody></StoreProvider>))
}
const change = async (store: AppStore, upserted: readonly SessionSummary[]): Promise<void> => {
  await step(() => listed(store, upserted))
}
const shown = (project = '/shop') =>
  [...host.querySelectorAll(`[data-project-root="${project}"] [data-region="session-row"] [data-slot="sidebar-menu-button"]`)].map((row) => row.getAttribute('aria-label'))
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)
const resize = async (rows: number): Promise<void> => {
  rowsHigh = rows
  await step(() => resized.forEach((tell) => tell()))
}
/** What the list draws besides a project's chats: the project's own row, and Show more. */
const FURNITURE = 2

it('fills the room there is before it hides a chat', async () => {
  rowsHigh = 8 + FURNITURE
  await draw(desk(chats(12)).store)
  expect(shown()).toEqual(chats(8).map((one) => one.title))
  expect(button('Show more')!.title).toBe('4 more conversations')
})

it('shows the last chat rather than a row that says one more', async () => {
  rowsHigh = 12 + 1
  await draw(desk(chats(12)).store)
  expect(shown()).toHaveLength(12)
  expect(button('Show more')).toBeUndefined()
})

it('follows the height of the window, both ways', async () => {
  rowsHigh = 6 + FURNITURE
  await draw(desk(chats(20)).store)
  expect(shown()).toHaveLength(6)
  await resize(12 + FURNITURE)
  expect(shown()).toHaveLength(12)
  await resize(9 + FURNITURE)
  expect(shown()).toHaveLength(9)
  await resize(2)
  expect(shown()).toHaveLength(5)
})

it('takes no chat away when another project opens below', async () => {
  rowsHigh = 8 + FURNITURE + 1
  const { store } = desk([...chats(12), ...chats(9, 'other', { cwd: '/site', repo: { root: '/site', worktree: false } })])
  store.toggleCollapsed('/site')
  await draw(store)
  expect(shown()).toHaveLength(8)
  await step(() => store.toggleCollapsed('/site'))
  expect(shown()).toHaveLength(8)
  expect(shown('/site')).toHaveLength(5)
})

it('moves no chat in under the pointer', async () => {
  rowsHigh = 8 + FURNITURE
  const { store } = desk(chats(12))
  await draw(store)
  const list = host.querySelector('[data-region="session-tree"]')!
  await step(() => { list.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })) })
  rowsHigh = 9 + FURNITURE
  await change(store, [chat('chat-12', 1)])
  expect(shown()).toHaveLength(8)
  await step(() => { list.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })) })
  expect(shown()).toHaveLength(9)
})

it('keeps a project opened with Show more open after a reload', async () => {
  const saved: Record<string, unknown> = {}
  const first = desk(chats(12))
  first.request.mockImplementation((async (method: string, params: object) => {
    if (method === 'app/state/set') Object.assign(saved, (params as { patch: object }).patch)
    return null
  }) as never)
  await draw(first.store)
  await step(() => button('Show more')!.click())
  expect(shown()).toHaveLength(12)
  await vi.waitFor(() => expect(JSON.stringify(saved)).toContain('/shop'))

  const second = desk(chats(12))
  second.request.mockImplementation((async (method: string) => method === 'app/state/get' ? saved : null) as never)
  await second.store.loadPreferences()
  await step(() => root.render(null))
  await draw(second.store)
  expect(shown()).toHaveLength(12)
  await step(() => button('Show less')!.click())
  expect(shown()).toHaveLength(5)
})

it('hides a chat of a worktree only once its work is known to be done, and keeps its reviewer out of it', async () => {
  const { store, request } = desk([...chats(9), chat('reviewer', 20, inTree('/trees/a', { maker: 'maker' })), chat('maker', 10, inTree('/trees/a')), chat('merged', 9, inTree('/trees/b', { done: true }))])
  await draw(store)
  expect(shown()).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'maker'])
  await change(store, [chat('maker', 10, inTree('/trees/a', { done: true }))])
  expect(shown()).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-5'])
  // The rows say it: nothing is asked of git to draw them.
  expect(request.mock.calls.filter(([method]) => method === 'worktree/list')).toEqual([])
})

it('keeps the chats of a worktree in sight when the one it was made for is archived', async () => {
  const { store } = desk([...chats(9), chat('second', 20, inTree('/trees/a', { maker: 'archived' }))])
  await draw(store)
  expect(shown()).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'second'])
})

it('hears of work in a project that is not open, and asks for no list of its worktrees', async () => {
  const other = { cwd: '/site', repo: { root: '/site', worktree: false } }
  const { store, request } = desk([...chats(2), ...chats(9, 'site', other), chat('site-maker', 10, inTree('/trees/c', { project: '/site' }))])
  await draw(store)
  expect(shown('/site')).toEqual(['site-1', 'site-2', 'site-3', 'site-4', 'site-maker'])
  await change(store, [chat('site-maker', 10, inTree('/trees/c', { project: '/site', done: true }))])
  expect(shown('/site')).toEqual(['site-1', 'site-2', 'site-3', 'site-4', 'site-5'])
  expect(request.mock.calls.filter(([method]) => method === 'worktree/list')).toEqual([])
})

const pointer = (kind: 'pointerover' | 'pointerout') => step(() => {
  host.querySelector('[data-region="session-tree"]')!.dispatchEvent(new PointerEvent(kind, { bubbles: true, ...(kind === 'pointerout' ? { relatedTarget: document.body } : {}) }))
})

it('puts no other chat under a resting pointer', async () => {
  const { store } = desk([...chats(9), chat('working', 1, inTree('/trees/a'))])
  await draw(store)
  const before = ['chat-1', 'chat-2', 'chat-3', 'chat-4', 'working']
  expect(shown()).toEqual(before)
  await pointer('pointerover')
  // One would leave the few that are shown, and another would come in above them.
  await change(store, [chat('working', 1, inTree('/trees/a', { done: true })), chat('chat-7', 994, inTree('/trees/b'))])
  expect(shown()).toEqual(before)
  await pointer('pointerout')
  expect(shown()).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'chat-7'])
})

/** Every row on screen, whatever its project. */
const every = () => [...host.querySelectorAll('[data-region="session-tree"] [data-slot="sidebar-menu-button"]')].map((row) => row.getAttribute('aria-label') ?? row.textContent)
const at = (root: string): Partial<SessionSummary> => ({ cwd: root, repo: { root, worktree: false } })

it('moves nothing on screen while the pointer rests, and lets new chats in when it leaves', async () => {
  const { store } = desk([...chats(12), ...chats(3, 'site', at('/site'))])
  await draw(store)
  await pointer('pointerover')
  const before = every()
  await change(store, [chat('new-1', 5000), chat('new-2', 5001)])
  expect(every()).toEqual(before)
  // Nor does a project that is new: a third one would fold the others away.
  await change(store, [chat('elsewhere', 5002, at('/elsewhere'))])
  expect(every()).toEqual(before)
  await pointer('pointerout')
  expect(shown().slice(0, 2)).toEqual(['new-2', 'new-1'])
  expect(every()).toContain('Other projects')
})

it('holds back nothing the person asked for: a search, older chats, another agent', async () => {
  const { store, request } = desk(chats(2))
  await draw(store)
  // Typed with the pointer over the list, which holds again before the answer is there.
  await step(() => root.render(<StoreProvider store={store}><LeftColumnBody><SessionTree now={2000} searching filter="found" /></LeftColumnBody></StoreProvider>))
  await pointer('pointerover')
  await change(store, [chat('found', 3000)])
  expect(shown()).toContain('found')
  await draw(store)
  await pointer('pointerout')
  await pointer('pointerover')
  request.mockImplementation((async (method: string) => method === 'session/index' ? { data: [chat('found', 3000), ...chats(2), chat('older', 3)], nextCursor: null } : null) as never)
  await step(() => { void store.loadHistory({ reset: true }) })
  expect(shown()).toContain('older')
})

it('asks once about the open project’s worktrees when the window is back in front, and when its list is opened', async () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const { store, request } = desk([...chats(9), ...chats(9, 'site', at('/site'))])
  const asked = () => request.mock.calls.filter(([method]) => method === 'worktree/list').map(([, params]) => (params as { root: string }).root)
  await draw(store)
  expect(asked()).toEqual([])
  // One return can be told twice.
  await step(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')) })
  expect(asked()).toEqual(['/shop'])
  await step(() => { window.dispatchEvent(new Event('focus')) })
  expect(asked()).toEqual(['/shop', '/shop'])
  request.mockClear()
  const more = () => [...host.querySelectorAll<HTMLButtonElement>('button')].filter((one) => /^Show (more|less)$/.test(one.textContent?.trim() ?? ''))
  await step(() => more()[0]!.click())
  expect(asked()).toEqual(['/shop'])
  // Not when it is closed again, and not for a project that is not open.
  await step(() => more()[0]!.click())
  await step(() => more()[1]!.click())
  expect(asked()).toEqual(['/shop'])
})

it('changes no row under the pointer when the window changes height', async () => {
  rowsHigh = 10 + FURNITURE
  await draw(desk(chats(20)).store)
  await pointer('pointerover')
  await resize(7 + FURNITURE)
  expect(shown()).toHaveLength(10)
  await pointer('pointerout')
  expect(shown()).toHaveLength(7)
})

it('keeps the row that has the keyboard when the window gets lower', async () => {
  rowsHigh = 10 + FURNITURE
  await draw(desk(chats(20)).store)
  const row = [...host.querySelectorAll<HTMLElement>('[data-region="session-row"] [data-slot="sidebar-menu-button"]')][9]!
  await step(() => row.focus())
  await resize(7 + FURNITURE)
  expect(document.activeElement).toBe(row)
  expect(shown()).toEqual([...chats(7).map((one) => one.title), 'chat-10'])
})

/** Three projects; the last has one chat, and stands under "Other projects". */
const threeProjects = () => {
  const at = (root: string): Partial<SessionSummary> => ({ cwd: root, repo: { root, worktree: false } })
  const lone = chat('lone', 5, at('/lone'))
  const { store, request } = desk([...chats(2), chat('site', 9, at('/site')), lone])
  request.mockImplementation((async (method: string, params: { archived?: boolean; removed?: boolean }) => {
    if ((method === 'session/archive' && params.archived === false) || (method === 'session/remove' && params.removed === false)) listed(store, [{ ...lone, archived: false }])
    return {}
  }) as never)
  return { store, lone }
}
const undo = (store: AppStore) => step(() => { store.getSnapshot().notices.at(-1)!.action!.run() })

it.each([
  ['archived', (store: AppStore, lone: SessionSummary) => store.archiveSession(lone.id, lone.runtime, 'lone')],
  ['archived with others', (store: AppStore, lone: SessionSummary) => store.archiveSessions([lone])],
  ['removed', (store: AppStore, lone: SessionSummary) => store.removeSession(lone.id, lone.runtime)],
])('brings the only chat of a project back in sight after Undo when it was %s', async (_how, take) => {
  const { store, lone } = threeProjects()
  store.setOthersOpen(true)
  await draw(store)
  expect(shown('/lone')).toEqual(['lone'])
  await step(() => { void take(store, lone) })
  expect(shown('/lone')).toEqual([])
  // Folded meanwhile, or closed by its project's return: either way the chat must not look lost.
  await step(() => { store.setOthersOpen(false); store.setListPrefs({ collapsed: ['/lone'] }) })
  await undo(store)
  await step(() => {})
  expect(shown('/lone')).toEqual(['lone'])

  // It is opened once, for the Undo: folding it again holds.
  await step(() => store.setListPrefs({ collapsed: ['/lone'] }))
  await change(store, [{ ...lone, archived: false, updatedAt: 6 }])
  expect(shown('/lone')).toEqual([])
})

it('brings the only chat without a project back in sight after Undo', async () => {
  const lone = chat('lone', 5, { cwd: '', repo: null })
  const { store, request } = desk([...chats(2), lone])
  request.mockImplementation((async (method: string, params: { archived?: boolean }) => {
    if (method === 'session/archive' && params.archived === false) listed(store, [{ ...lone, archived: false }])
    return {}
  }) as never)
  const rows = () => [...host.querySelectorAll('[data-no-folder] [data-region="session-row"]')].length
  await draw(store)
  await step(() => { void store.archiveSession(lone.id, lone.runtime) })
  await undo(store)
  await step(() => {})
  expect(rows()).toBe(1)
})

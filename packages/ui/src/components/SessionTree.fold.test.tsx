import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type RuntimeInfo, type SessionSummary, type Worktree } from '@harnessdesk/protocol'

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
const inTree = (path: string): Partial<SessionSummary> => ({
  cwd: path, repo: { root: '/shop', worktree: true }, worktree: { path, branch: `harnessdesk/${path.split('/').at(-1)}`, state: 'present' },
})
const tree = (path: string, maker: string, unmerged = true): Worktree => ({
  path, branch: `harnessdesk/${path.split('/').at(-1)}`, head: 'a'.repeat(40), isMain: false, managed: true,
  chat: { runtime: RUNTIME, sessionId: sessionId(maker), title: maker, preview: null, createdAt: 1 },
  ...(unmerged ? { unmerged: true as const } : {}),
})

const desk = (history: readonly SessionSummary[], worktrees: Record<string, readonly Worktree[]> = {}) => {
  const store = new AppStore('ws://localhost:0/')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { root?: string }) =>
    method === 'worktree/list' ? worktrees[params.root!] ?? [] : null) as never)
  Object.assign(store.getSnapshot(), {
    status: 'open', activeRuntime: RUNTIME, historyCursor: null, worktrees: worktrees['/shop'] ?? [],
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

it('never hides a chat whose work is not merged, and keeps its reviewer out of it', async () => {
  const { store } = desk(
    [...chats(9), chat('reviewer', 20, inTree('/trees/a')), chat('maker', 10, inTree('/trees/a')), chat('merged', 9, inTree('/trees/b'))],
    { '/shop': [tree('/trees/a', 'maker'), tree('/trees/b', 'merged', false)] },
  )
  await draw(store)
  expect(shown()).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'maker'])
})

it('keeps the newest chat of an unmerged worktree when the one it was made for is archived', async () => {
  const { store } = desk(
    [...chats(9), chat('second', 20, inTree('/trees/a')), chat('third', 10, inTree('/trees/a'))],
    { '/shop': [tree('/trees/a', 'archived-maker')] },
  )
  await draw(store)
  expect(shown()).toEqual(['chat-1', 'chat-2', 'chat-3', 'chat-4', 'second'])
})

it('knows the unmerged work of a project that is not the open one, and hears when it is merged', async () => {
  const other = { cwd: '/site', repo: { root: '/site', worktree: false } }
  const made = chat('site-maker', 10, { ...inTree('/trees/c'), repo: { root: '/site', worktree: true }, lastCompletedAt: 10, lastOpenedAt: 11 })
  const trees: Record<string, readonly Worktree[]> = { '/site': [tree('/trees/c', 'site-maker')] }
  const { store } = desk([...chats(2), ...chats(9, 'site', other), made], trees)
  await draw(store)
  await step(() => {})
  expect(shown('/site')).toEqual(['site-1', 'site-2', 'site-3', 'site-4', 'site-maker'])

  trees['/site'] = [tree('/trees/c', 'site-maker', false)]
  await change(store, [{ ...made, lastCompletedAt: 12, lastOpenedAt: 13 }])
  await act(async () => { await vi.waitFor(() => expect(store.getSnapshot().projectWorktrees.get('/site')?.[0]?.unmerged).toBeUndefined(), { timeout: 3000 }) })
  await step(() => {})
  expect(shown('/site')).toEqual(['site-1', 'site-2', 'site-3', 'site-4', 'site-5'])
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

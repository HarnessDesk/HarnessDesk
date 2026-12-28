import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type RuntimeInfo, type SessionSummary } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { SessionTree } from './SessionTree'

/**
 * The list is brought to a conversation when that conversation is opened, once.
 * Nothing else moves it: it used to jump back to the open row each time the row
 * was drawn again, which a long list does as the person rolls away and back, and
 * a long message ended up queued in the wrong chat.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
/** The titles of the rows the list asked the browser to bring into view. */
let shown: string[]

beforeEach(() => {
  container = document.createElement('div')
  // jsdom has no layout: give the real virtualizer a scroller whose list moves with scrollTop.
  container.style.overflowY = 'auto'
  document.body.appendChild(container)
  root = createRoot(container)
  shown = []
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
    shown.push(this.textContent?.trim() ?? '')
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this === container ? 0 : -container.scrollTop
    return { x: 0, y: top, top, left: 0, bottom: top + 100, right: 320, width: 320, height: 100, toJSON: () => ({}) }
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const runtime = runtimeId('demo')
const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
const chat = (id: string, updatedAt: number) =>
  ({ id: sessionId(id), runtime, title: id, preview: null, cwd: '/project', status: { type: 'idle' }, createdAt: 1, updatedAt, archived: false }) as SessionSummary
const workspace = { path: '/project', name: 'project', lastOpenedAt: 1 }
/** Sixty chats, newest first: enough that the list draws only the rows near the window. */
const CHATS = Array.from({ length: 60 }, (_, index) => chat(`chat-${index + 1}`, 1000 - index))
const keyOf = (id: string) => sessionKey(runtime, sessionId(id))

const list = async (active: string, history: SessionSummary[] = CHATS) => {
  const base = emptySnapshot()
  let state = {
    ...base, status: 'open', activeRuntime: runtime, runtimes: [info], history, historyIdentity: history,
    workspace, workspaces: [workspace], activeSessionKey: keyOf(active),
    listPrefs: { ...base.listPrefs, expandedProjects: ['/project'] },
  } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const publish = (change: Partial<AppSnapshot>) => act(() => { state = { ...state, ...change }; listeners.forEach(listener => listener()) })
  const prefs = (change: Partial<AppSnapshot['listPrefs']>) => publish({ listPrefs: { ...state.listPrefs, ...change } })
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => state,
    setListPrefs: vi.fn(),
    loadWorktrees: async () => {},
    toggleCollapsed: (folder: string) => prefs({ collapsed: state.listPrefs.collapsed.includes(folder) ? [] : [folder] }),
    openSession: async () => {},
  } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={2000} /></StoreProvider>))
  return {
    publish,
    open: (id: string) => publish({ activeSessionKey: keyOf(id) }),
    listed: (next: SessionSummary[]) => publish({ history: next, historyIdentity: next }),
    fold: () => prefs({ collapsed: ['/project'] }),
    unfold: () => prefs({ collapsed: [] }),
  }
}

const roll = (top: number) => act(() => { container.scrollTop = top; container.dispatchEvent(new Event('scroll')) })
const drawn = (title: string) => [...container.querySelectorAll('[data-region="session-row"] [data-slot="sidebar-menu-button"]')]
  .some(row => row.textContent?.trim() === title)

it('stays where the person rolled it when the open row is drawn again', async () => {
  await list('chat-2')
  expect(shown).toEqual(['chat-2'])
  shown = []

  roll(1500)
  expect(drawn('chat-2')).toBe(false)
  roll(0)
  expect(drawn('chat-2')).toBe(true)

  expect(shown).toEqual([])
})

it('does not move when a chat starts, ends or is sorted anew', async () => {
  const { listed } = await list('chat-2')
  roll(1500)
  shown = []

  listed([chat('started', 3000), ...CHATS])
  expect(container.scrollTop).toBe(1500)
  listed(CHATS.slice(1))
  expect(container.scrollTop).toBe(1500)
  listed(CHATS.map(one => one.title === 'chat-50' ? { ...one, updatedAt: 4000 } : one))
  expect(container.scrollTop).toBe(1500)

  expect(shown).toEqual([])
})

it('does not move when the project is folded and unfolded', async () => {
  const { fold, unfold } = await list('chat-2')
  shown = []

  fold()
  expect(drawn('chat-2')).toBe(false)
  unfold()

  expect(drawn('chat-2')).toBe(true)
  expect(shown).toEqual([])
  expect(container.scrollTop).toBe(0)
})

it('brings another chat into view when it is opened, once, though its row is not drawn yet', async () => {
  const { open, listed } = await list('chat-2')
  shown = []
  expect(drawn('chat-45')).toBe(false)

  open('chat-45')
  expect(shown).toEqual(['chat-45'])

  listed([chat('started', 3000), ...CHATS])
  roll(0)
  roll(1500)
  expect(shown).toEqual(['chat-45'])
})

it('brings an opened chat into view when the history lists it only afterwards', async () => {
  const { open, listed } = await list('chat-2')
  shown = []

  open('from-a-link')
  expect(shown).toEqual([])
  listed([...CHATS, chat('from-a-link', 1)])

  expect(shown).toEqual(['from-a-link'])
})

it('opens the folded project of an opened chat and brings its row into view', async () => {
  const { open, fold } = await list('chat-2')
  fold()
  shown = []

  open('chat-45')

  expect(shown).toEqual(['chat-45'])
})

it.each(['wheel', 'pointerdown', 'touchstart', 'keydown'])('leaves the person where they are once they used the list (%s) before the row arrived', async (type) => {
  const { open, listed } = await list('chat-2')
  shown = []
  open('from-a-link')

  act(() => { container.querySelector('[data-region="session-tree"]')!.dispatchEvent(new Event(type, { bubbles: true })) })
  listed([...CHATS, chat('from-a-link', 1)])

  expect(shown).toEqual([])
})

it('keeps the height of the rows it stops drawing, so the list does not fold up under the person', async () => {
  // A browser reports a row taken out of the document once more, at no size.
  let report = () => {}
  vi.stubGlobal('ResizeObserver', class {
    private readonly seen = new Set<Element>()
    constructor(callback: ResizeObserverCallback) {
      const earlier = report
      report = () => {
        earlier()
        callback([...this.seen].map(target => ({ target, contentRect: { height: target.isConnected ? 34 : 0 } }) as ResizeObserverEntry), this as unknown as ResizeObserver)
      }
    }
    observe(target: Element) { this.seen.add(target) }
    unobserve(target: Element) { this.seen.delete(target) }
    disconnect() { this.seen.clear() }
  })
  await list('chat-2')
  act(() => report())

  roll(1500)
  act(() => report())

  const above = container.querySelector<HTMLElement>('[data-virtual-project="true"] > [aria-hidden="true"]:first-child')
  const first = Number(container.querySelector<HTMLElement>('[data-virtual-index]')!.dataset.virtualIndex)
  expect(first).toBeGreaterThan(0)
  expect(Number.parseFloat(above?.style.height ?? '0')).toBeGreaterThanOrEqual(first * 34)
})

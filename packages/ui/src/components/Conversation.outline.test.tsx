import '../panels/builtins'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { itemId, sessionId, splitSessionKey, sessionKey, turnId, type Session } from '@harnessdesk/protocol'

import { KeyboardHereContext, PaneProvider, StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { PROMPT_STEP_EVENT } from '../lib/prompt-outline'
import { Conversation } from './Conversation'
import { TopBarProvider, TopBarOutlet, WorkDetailsOutlet } from '../panels/top-bar'

/**
 * Your messages: a list of what the person asked, a way back to each, and a
 * step to the one before or after the one at the top.
 */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const KEY = sessionKey('codex', sessionId('s-1'))
const OTHER = sessionKey('codex', sessionId('s-2'))

const session = (asked: number): Session => ({
  id: sessionId('s-1'), runtime: 'codex', cwd: '/repo', status: { type: 'idle' },
  createdAt: 1_000, updatedAt: 9_000, itemsLoaded: true,
  turns: Array.from({ length: asked }, (_, index) => ({
    id: turnId(`t-${index + 1}`), status: 'completed', startedAt: 1_800_000_000_000 + index * 60_000,
    items: [
      { id: itemId(`u-${index + 1}`), type: 'userMessage', content: [{ type: 'text', text: `Ask number ${index + 1}\nmore detail` }] },
      { id: itemId(`a-${index + 1}`), type: 'assistantMessage', text: `Answer ${index + 1}.` },
    ],
  })),
} as unknown as Session)

const rig = (asked: number) => {
  let snapshot = {
    ...emptySnapshot(),
    status: 'open',
    workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 },
    runtimes: [{ id: 'codex', name: 'OpenAI Codex', presentation: { name: 'Codex' }, capabilities: {} }] as unknown as AppSnapshot['runtimes'],
    sessions: new Map([[KEY, session(asked)], [OTHER, { ...session(asked), id: sessionId('s-2') }]]),
    activeSessionKey: KEY,
  } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  return {
    /** Streams a word into the last answer, as an agent writing would. */
    stream: () => {
      const current = snapshot.sessions.get(KEY)!
      const turns = current.turns.map((one, index) => index === current.turns.length - 1
        ? { ...one, items: [...one.items, { id: itemId(`s-${Math.random()}`), type: 'assistantMessage', text: 'more words' }] } : one)
      snapshot = { ...snapshot, sessions: new Map(snapshot.sessions).set(KEY, { ...current, turns } as Session) } as AppSnapshot
      listeners.forEach(one => one())
    },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }, getSnapshot: () => snapshot, queueEdits: new Map(), workSubject: () => `session:${KEY}`,
    refreshWorkspaceGit: vi.fn(async () => {}), send: vi.fn(), setOption: vi.fn(), notice: vi.fn(),
    refreshTasks: vi.fn(), loadHistory: vi.fn(), resumeSession: vi.fn(), readSeatAgent: vi.fn(),
    seatRecord: vi.fn(async () => null), readSeatAttachments: vi.fn(async () => null), loadAccounts: vi.fn(),
    agentCatalog: vi.fn(async () => []), acpRegistry: vi.fn(async () => ({ agents: [], fetchedAt: null })),
    addAgent: vi.fn(async () => null), openFrontDoor: vi.fn(), closeFrontDoor: vi.fn(),
    flowCatalog: vi.fn(async () => []), agentsIn: vi.fn(async () => []), openGoal: vi.fn(),
    // Details asks which limits the conversation holds when it was announced none: this fixture has none to report.
    grantView: vi.fn(async () => null),
    // Details reads the project's saved run command.
    transport: { request: vi.fn(async () => ({ commands: [] })) },
  } as unknown as AppStore & { stream: () => void }
}

const render = (store: AppStore & { stream?: () => void }, keyboardHere: boolean | null = true, key = KEY): void => {
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <TopBarProvider><PaneProvider scope={{ paneId: 'p1', view: { kind: 'conversation', session: key as never }, sessionKey: key as never }}>
          <TopBarOutlet owner="p1" fallback={{ place: 'New session', more: () => null }} /><WorkDetailsOutlet owner="p1" />
          <KeyboardHereContext.Provider value={keyboardHere}><Conversation
            onChooseProject={() => undefined} onSignIn={() => undefined} onOpenUsage={() => undefined} onOpenRuntimes={() => undefined}
          /></KeyboardHereContext.Provider>
        </PaneProvider></TopBarProvider>
      </StoreProvider>,
    )
  })
}

const button = () => container.querySelector<HTMLButtonElement>('button[aria-label="Your messages"]')
const open = () => act(() => { button()!.click() })
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]

it('offers Your messages only from six messages', () => {
  render(rig(5))
  expect(button()).toBeNull()
  act(() => root.unmount())
  root = createRoot(container)
  render(rig(6))
  expect(button()).not.toBeNull()
})

it('lists each message by its first line, in order, and scrolls to the one chosen', () => {
  render(rig(7))
  open()
  expect(rows().map(row => row.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Ask number 1')]))
  expect(rows()).toHaveLength(7)
  expect(rows().map(row => row.textContent?.match(/Ask number \d/)?.[0])).toEqual(
    [1, 2, 3, 4, 5, 6, 7].map(n => `Ask number ${n}`))
  expect(rows()[0]!.textContent).not.toContain('more detail')
  const scrolled = vi.mocked(Element.prototype.scrollIntoView)
  scrolled.mockClear()
  act(() => { rows()[2]!.click() })
  expect(scrolled).toHaveBeenCalledTimes(1)
  const target = scrolled.mock.contexts[0] as HTMLElement
  expect(target.getAttribute('data-turn')).toBe('t-3')
  expect(target.getAttribute('data-part')).toBe('prompt')
  expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
})

it('paints the message it went to with the find highlight, then lets go', () => {
  vi.useFakeTimers()
  const highlights = new Map<string, unknown>()
  vi.stubGlobal('CSS', { highlights, escape: (value: string) => value })
  vi.stubGlobal('Highlight', class { constructor(public ranges: Range[]) {} })
  render(rig(6))
  open()
  act(() => { rows()[1]!.click() })
  expect(highlights.has('hd-find-active')).toBe(true)
  act(() => { vi.advanceTimersByTime(2_000) })
  expect(highlights.has('hd-find-active')).toBe(false)
  vi.useRealTimers()
})

// Lay the messages out one screen apart; `at` is the one at the top.
const layOut = (at: number) => {
  const scroller = container.querySelector<HTMLElement>('[data-live-transcript]')!
  scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
  scroller.querySelectorAll<HTMLElement>('[data-part="prompt"]').forEach((element, index) => {
    element.getBoundingClientRect = () => ({ top: (index - at) * 600 }) as DOMRect
  })
}
const step = (direction: 'previous' | 'next') => act(() => { window.dispatchEvent(new CustomEvent(PROMPT_STEP_EVENT, { detail: direction })) })
const lastScrolledTo = () => (vi.mocked(Element.prototype.scrollIntoView).mock.contexts.at(-1) as HTMLElement | undefined)?.getAttribute('data-turn')

it('steps to the message before or after the one at the top', () => {
  render(rig(6))
  layOut(3)
  step('previous')
  expect(lastScrolledTo()).toBe('t-3')
  step('next')
  expect(lastScrolledTo()).toBe('t-5')
})

it('does nothing at either end, and nothing when the keyboard is in another pane', () => {
  render(rig(6))
  layOut(0)
  step('previous')
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  layOut(5)
  step('next')
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  act(() => root.unmount())
  root = createRoot(container)
  render(rig(6), false)
  layOut(3)
  step('next')
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
})

const jumpToLatest = () => [...container.querySelectorAll('button')].some(one => one.textContent === 'Jump to latest')

it('releases auto-follow when a message is chosen, and a streaming update then moves nothing', () => {
  const store = rig(6)
  render(store)
  expect(jumpToLatest()).toBe(false)
  open()
  act(() => { rows()[1]!.click() })
  expect(jumpToLatest()).toBe(true)
  const scrolled = vi.mocked(Element.prototype.scrollIntoView)
  const scrollTo = vi.fn()
  container.querySelector<HTMLElement>('[data-live-transcript]')!.scrollTo = scrollTo as never
  const before = scrolled.mock.calls.length
  act(() => { store.stream() })
  act(() => { store.stream() })
  expect(scrolled.mock.calls.length).toBe(before)
  expect(scrollTo).not.toHaveBeenCalled()
  expect(jumpToLatest()).toBe(true)
  // The list is still there and still lists every message.
  open()
  expect(rows()).toHaveLength(6)
})

it('lists a message only when the transcript has a prompt to scroll to', () => {
  render(rig(8))
  open()
  const entries = rows().length
  expect(entries).toBe(8)
  expect(container.querySelectorAll('[data-part="prompt"]')).toHaveLength(entries)
})

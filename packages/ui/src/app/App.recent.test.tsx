import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey } from '@harnessdesk/protocol'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'

vi.mock('../lib/desktop', () => ({ desktop: () => undefined, hasInlineBrowser: () => false, isDesktop: () => false,
  onOpenGoal: () => () => {}, onOpenSession: () => () => {}, onShortcut: () => () => {}, setTraySummary: () => {}, setWindowTitle: () => {} }))
vi.mock('../panels/Workbench', () => ({ Workbench: ({ sidebar, pages }: { sidebar: ReactNode; pages: ReactNode }) => <>{sidebar}{pages}</> }))
vi.mock('../components/Sidebar', () => ({ Sidebar: () => <div data-sidebar /> }))
vi.mock('../components/FrontDoor', () => ({ FrontDoor: () => null }))
vi.mock('../components/Notices', () => ({ Notices: () => null }))
vi.mock('../components/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('../components/ImportOffer', () => ({ ImportOffer: () => null }))
vi.mock('../design', async importOriginal => ({ ...await importOriginal<object>(), Toaster: () => null }))
vi.mock('../state/theme', () => ({ useTheme: () => 'light' }))
import { App } from './App'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CODEX = runtimeId('codex')
const keyOf = (id: string) => sessionKey(CODEX, sessionId(id))
let container: HTMLDivElement, root: ReturnType<typeof createRoot>
beforeEach(() => {
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
})
afterEach(() => { act(() => root.unmount()); container.remove() })

/** A store whose open conversation the test moves, as opening one would. */
const harness = () => {
  const store = new AppStore('ws://localhost:0/')
  const listeners = new Set<() => void>()
  let held = { ...store.getSnapshot(), status: 'open' as const,
    sessions: new Map(['a', 'b', 'c'].map(id => [keyOf(id), { id, runtime: CODEX, cwd: '/w', status: { type: 'idle' }, createdAt: 0, updatedAt: 0, turns: [], archived: false }])) } as unknown as ReturnType<AppStore['getSnapshot']>
  store.getSnapshot = () => held
  store.subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
  store.refreshCatalogIfStale = vi.fn(async () => {})
  store.transport.request = vi.fn(async (method: string) => method === 'workspace/recent' ? [] : {}) as typeof store.transport.request
  const opened: string[] = []
  const lag = { ms: 0, pending: [] as (() => void)[] }
  store.openSession = vi.fn(async (id: string) => { opened.push(id); if (lag.ms) lag.pending.push(() => activate(id)); else activate(id) }) as unknown as typeof store.openSession
  const activate = (id: string) => { held = { ...held, activeSessionKey: keyOf(id) }; listeners.forEach(listener => listener()) }
  /** `to` carries on the conversation `from` began, under another agent's key. */
  const link = (from: string, to: string) => {
    const lineage = { conversationId: 'linked', segments: [from, to].map(id => ({ runtime: CODEX, sessionId: sessionId(id) })) }
    held = { ...held, conversationLineages: new Map([from, to].map(id => [keyOf(id), lineage])) } as unknown as typeof held
  }
  return { store, opened, activate, lag, link }
}
const press = (type: 'keydown' | 'keyup', init: KeyboardEventInit) => act(() => {
  document.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }))
})
const tab = (shiftKey = false) => press('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey })
const release = () => press('keyup', { key: 'Control', code: 'ControlLeft' })

it('Control-Tab opens the conversation that was open before, and again returns', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b'))
  tab(); release()
  expect(opened).toEqual(['a'])
  tab(); release()
  expect(opened).toEqual(['a', 'b'])
})

it('walks further back while Control is held, and the stop it ends on becomes the most recent', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b')); act(() => activate('c'))
  tab(); tab()
  expect(opened).toEqual(['b', 'a'])
  tab(true)
  expect(opened).toEqual(['b', 'a', 'b'])
  release()
  tab(); release()
  expect(opened.at(-1)).toBe('c')
})

it('leaves Control-Tab alone while a dialog is open', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b'))
  const dialog = document.createElement('div'); dialog.setAttribute('role', 'dialog'); document.body.append(dialog)
  tab(); release()
  expect(opened).toEqual([])
  dialog.remove()
  tab(); release()
  expect(opened).toEqual(['a'])
})

it('leaves Control-Tab to the terminal when it has focus', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b'))
  const host = document.createElement('div'); host.className = 'xterm'; const area = document.createElement('textarea'); host.append(area); document.body.append(host)
  act(() => { area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })) })
  host.remove()
  expect(opened).toEqual([])
})

it('is not blocked by a hidden dialog or the floating sidebar', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b'))
  const hidden = document.createElement('div'); hidden.setAttribute('role', 'dialog'); hidden.setAttribute('aria-hidden', 'true')
  const floating = document.createElement('div'); floating.setAttribute('role', 'dialog'); floating.setAttribute('data-floating', '')
  document.body.append(hidden, floating)
  tab(); release()
  hidden.remove(); floating.remove()
  expect(opened).toEqual(['a'])
})

it('does not record a conversation the walk passed through after Control is released', async () => {
  const { store, opened, activate, lag } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b')); act(() => activate('c'))
  lag.ms = 1
  tab(); tab(); release()
  expect(opened).toEqual(['b', 'a'])
  // The opens finish late and out of step: b arrives after Control is up, then a.
  act(() => lag.pending[0]!()); act(() => lag.pending[1]!())
  lag.ms = 0; lag.pending.length = 0
  tab(); release()
  // a is the most recent, so the previous one is c; not b.
  expect(opened.at(-1)).toBe('c')
})

it('ends a walk on a blur, so the next conversation opened is recorded', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b')); act(() => activate('c'))
  tab()
  act(() => { window.dispatchEvent(new Event('blur')) })
  act(() => activate('a'))
  tab(); release()
  expect(opened).toEqual(['b', 'b'])
})

it('ends a walk on a key pressed without Control', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b'))
  tab()
  press('keydown', { key: 'x', code: 'KeyX' })
  act(() => activate('c'))
  tab(); release()
  // A fresh walk from c goes to a; a walk still frozen would have gone back to b.
  expect(opened).toEqual(['a', 'a'])
})

it('takes a held, repeating Tab as one step', async () => {
  const { store, opened, activate } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b')); act(() => activate('c'))
  tab(); press('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, repeat: true }); release()
  expect(opened).toEqual(['b'])
})

it('counts a conversation that changed agents as one stop', async () => {
  const { store, opened, activate, link } = harness()
  await act(async () => root.render(<StoreProvider store={store}><App /></StoreProvider>))
  act(() => activate('a')); act(() => activate('b'))
  link('b', 'c'); act(() => activate('c'))
  tab(); release()
  expect(opened).toEqual(['a'])
  // Back again by its current agent, not the one it began with.
  tab(); release()
  expect(opened).toEqual(['a', 'c'])
})

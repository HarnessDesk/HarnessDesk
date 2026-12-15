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
  store.openSession = vi.fn(async (id: string) => { opened.push(id); activate(id) }) as unknown as typeof store.openSession
  const activate = (id: string) => { held = { ...held, activeSessionKey: keyOf(id) }; listeners.forEach(listener => listener()) }
  return { store, opened, activate }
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
  dialog.remove()
  expect(opened).toEqual([])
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

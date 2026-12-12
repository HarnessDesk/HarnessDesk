import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type RuntimeInfo, type SessionSummary } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { heldOrder } from '../lib/held-order'
import { SessionTree } from './SessionTree'

/**
 * Round 17's blind test: a new conversation appeared at the top of its
 * project while the tester reached for a row, every row slid down one, and
 * the click opened the wrong conversation. Under the pointer the rows keep
 * their places; the new one waits at the end until the pointer leaves.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const titles = (): string[] => [...container.querySelectorAll('button')]
  .map((one) => one.textContent?.trim() ?? '')
  .filter((text) => text.startsWith('session-'))

const runtime = runtimeId('demo')
const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
const row = (id: string, updatedAt: number) =>
  ({ id: sessionId(id), runtime, title: `session-${id}`, preview: null, cwd: '/project', status: { type: 'idle' }, createdAt: 1, updatedAt, archived: false }) as SessionSummary
const open = { path: '/project', name: 'project', lastOpenedAt: 1 }
const stateWith = (history: SessionSummary[], extra: Partial<AppSnapshot> = {}): AppSnapshot => ({
  ...emptySnapshot(), status: 'open', activeRuntime: runtime, runtimes: [info], history, historyIdentity: history,
  workspace: open, workspaces: [open], ...extra,
}) as unknown as AppSnapshot
const BEFORE = [row('first', 9), row('second', 5)]
const AFTER = [row('new', 15), row('second', 12), row('first', 9)]

/** The list, held under the pointer, with a new conversation and a moved one waiting. */
const heldList = async () => {
  let state = stateWith(BEFORE)
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => state,
    setListPrefs: vi.fn(),
  } as unknown as AppStore
  const publish = (next: AppSnapshot) => act(() => { state = next; listeners.forEach((listener) => listener()) })
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={20} /></StoreProvider>))
  expect(titles()).toEqual(['session-first', 'session-second'])
  const tree = container.querySelector<HTMLElement>('[data-region="session-tree"]')!
  act(() => { tree.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: null })) })
  return { tree, publish }
}

const REAL = ['session-new', 'session-second', 'session-first']
const HELD = ['session-first', 'session-second', 'session-new']

it('keeps the rows in place under the pointer and puts a new conversation at the end until it leaves', async () => {
  const { tree, publish } = await heldList()
  // A conversation started elsewhere, and an older one moved: neither moves a row under the pointer.
  publish(stateWith(AFTER))
  expect(titles()).toEqual(HELD)
  act(() => { tree.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })) })
  expect(titles()).toEqual(REAL)
})

it('shows a conversation the person creates or opens in its real place at once, never parked at the end', async () => {
  const { publish } = await heldList()
  publish(stateWith(AFTER, { activeSessionKey: sessionKey(runtime, sessionId('new')) }))
  expect(titles()).toEqual(REAL)
})

it('applies a pin change made under the pointer at once', async () => {
  const { publish } = await heldList()
  publish(stateWith(AFTER, { listPrefs: { ...emptySnapshot().listPrefs, pinned: ['/project'] } }))
  expect(titles()).toEqual(REAL)
})

for (const [what, act_] of [
  ['a click in the list', (tree: HTMLElement) => tree.dispatchEvent(new MouseEvent('click', { bubbles: true }))],
  ['a drag starting', (tree: HTMLElement) => tree.dispatchEvent(new Event('dragstart', { bubbles: true }))],
  ['a key in the list', (tree: HTMLElement) => tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))],
  ['the window losing focus', () => window.dispatchEvent(new Event('blur'))],
] as const) {
  it(`lets the real order through on ${what}`, async () => {
    const { tree, publish } = await heldList()
    publish(stateWith(AFTER))
    expect(titles()).toEqual(HELD)
    act(() => { act_(tree) })
    expect(titles()).toEqual(REAL)
  })
}

it('orders held rows by their last places and new rows after, in their own order', () => {
  const places = new Map([['b', 0], ['a', 1]])
  expect(heldOrder(['x', 'a', 'y', 'b'], (one) => one, places)).toEqual(['b', 'a', 'x', 'y'])
  expect(heldOrder(['x', 'a'], (one) => one, null)).toEqual(['x', 'a'])
})

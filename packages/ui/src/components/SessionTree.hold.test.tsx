import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, type RuntimeInfo, type SessionSummary } from '@harnessdesk/protocol'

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

it('keeps the rows in place under the pointer and puts a new conversation at the end until it leaves', async () => {
  const runtime = runtimeId('demo')
  const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
  const row = (id: string, updatedAt: number) =>
    ({ id: sessionId(id), runtime, title: `session-${id}`, preview: null, cwd: '/project', status: { type: 'idle' }, createdAt: 1, updatedAt, archived: false }) as SessionSummary
  const open = { path: '/project', name: 'project', lastOpenedAt: 1 }
  const stateWith = (history: SessionSummary[]): AppSnapshot => ({
    ...emptySnapshot(), status: 'open', activeRuntime: runtime, runtimes: [info], history, historyIdentity: history,
    workspace: open, workspaces: [open],
  }) as unknown as AppSnapshot
  let state = stateWith([row('first', 9), row('second', 5)])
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
  // A new conversation starts, and the older one moves: neither moves a row under the pointer.
  publish(stateWith([row('new', 15), row('second', 12), row('first', 9)]))
  expect(titles()).toEqual(['session-first', 'session-second', 'session-new'])

  act(() => { tree.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: document.body })) })
  expect(titles()).toEqual(['session-new', 'session-second', 'session-first'])
})

it('orders held rows by their last places and new rows after, in their own order', () => {
  const places = new Map([['b', 0], ['a', 1]])
  expect(heldOrder(['x', 'a', 'y', 'b'], (one) => one, places)).toEqual(['b', 'a', 'x', 'y'])
  expect(heldOrder(['x', 'a'], (one) => one, null)).toEqual(['x', 'a'])
})

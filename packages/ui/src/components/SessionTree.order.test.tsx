import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { sessionKey, type SessionSummary } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import { useConversationOrder } from './SessionTree'

/**
 * The order the previous/next and ⌘1–9 keys walk is the sidebar's (#2352),
 * read from the model the sidebar is drawn from, so it holds with the sidebar
 * folded away.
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

const summary = (id: string, cwd: string, updatedAt: number): SessionSummary => ({
  id, runtime: 'codex', title: id, preview: '', cwd, status: { type: 'notLoaded' },
  createdAt: 1, updatedAt, git: null, repo: null,
}) as unknown as SessionSummary
const key = (id: string): string => String(sessionKey('codex', id))

let seen: readonly string[] = []
const Probe = () => {
  seen = useConversationOrder()
  return null
}

const orderOf = async (history: readonly SessionSummary[], prefs: Partial<AppSnapshot['listPrefs']> = {}): Promise<readonly string[]> => {
  const open = { path: '/work/alpha', name: 'alpha', lastOpenedAt: 1 }
  const snapshot = {
    ...emptySnapshot(), status: 'open', runtimes: [], history, historyIdentity: history,
    workspace: open, workspaces: [open],
    listPrefs: { ...emptySnapshot().listPrefs, ...prefs },
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  await act(async () => root.render(<StoreProvider store={store}><Probe /></StoreProvider>))
  return seen
}

it('lists the open project newest first, then the next project', async () => {
  const order = await orderOf([
    summary('a-old', '/work/alpha', 10),
    summary('b-1', '/work/beta', 99),
    summary('a-new', '/work/alpha', 50),
  ])
  expect(order).toEqual([key('a-new'), key('a-old'), key('b-1')])
})

it('puts Pinned first, in pin order, and names a pinned conversation once', async () => {
  const order = await orderOf(
    [summary('a-1', '/work/alpha', 50), summary('a-2', '/work/alpha', 40), summary('b-1', '/work/beta', 99)],
    { pinnedSessions: [key('b-1'), key('a-2')] },
  )
  expect(order).toEqual([key('b-1'), key('a-2'), key('a-1')])
})

it('skips a project the list has folded', async () => {
  const order = await orderOf(
    [summary('a-1', '/work/alpha', 50), summary('b-1', '/work/beta', 99)],
    { collapsed: ['/work/beta'] },
  )
  expect(order).toEqual([key('a-1')])
})

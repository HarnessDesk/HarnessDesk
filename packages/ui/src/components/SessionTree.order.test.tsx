import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { sessionKey, type SessionSummary, type TeamState, type Session } from '@harnessdesk/protocol'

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

const orderOf = async (history: readonly SessionSummary[], prefs: Partial<AppSnapshot['listPrefs']> = {}, extra: Partial<AppSnapshot> = {}): Promise<readonly string[]> => {
  const open = { path: '/work/alpha', name: 'alpha', lastOpenedAt: 1 }
  const snapshot = {
    ...emptySnapshot(), status: 'open', runtimes: [], history, historyIdentity: history,
    workspace: open, workspaces: [open],
    listPrefs: { ...emptySnapshot().listPrefs, ...prefs }, ...extra,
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

const team = (id: string, updatedAt: number, members: string[], root = '/work/alpha'): TeamState => ({
  id, name: id, updatedAt, root, members, messaging: true, intents: [], channel: [],
}) as unknown as TeamState

it('walks Team seats in roster order at their Team’s position among loose conversations', async () => {
  const members = [summary('seat-first', '/work/clone', 5), summary('seat-second', '/work/alpha', 90)]
  const order = await orderOf([
    summary('loose-new', '/work/alpha', 100), ...members,
    summary('loose-old', '/work/alpha', 10),
  ], { pinnedSessions: [key('seat-second')] }, {
    teams: new Map([['build', team('build', 50, members.map(one => String(sessionKey(one.runtime, one.id))))]]),
  })
  expect(order).toEqual(['loose-new', 'seat-first', 'seat-second', 'loose-old'].map(key))
})

it('includes live-only seats and excludes seats with no openable conversation', async () => {
  const live = { ...summary('live-seat', '/work/alpha', 1), turns: [], itemsLoaded: true } as unknown as Session
  const order = await orderOf([], {}, {
    teams: new Map([['build', team('build', 50, [key('absent-seat'), key('live-seat')])]]),
    sessions: new Map([[sessionKey('codex', 'live-seat'), live]]),
  })
  expect(order).toEqual([key('live-seat')])
})

it('skips Team seats when their project is folded or its folder is gone', async () => {
  const members = [summary('folded-seat', '/work/alpha', 5), summary('gone-seat', '/work/beta', 5)]
  const order = await orderOf(members, { collapsed: ['/work/alpha'] }, {
    teams: new Map([
      ['folded', team('folded', 50, [key('folded-seat')])],
      ['gone', team('gone', 50, [key('gone-seat')], '/work/beta')],
    ]),
    foldersGone: new Map([['/work/beta', 'gone']]),
  })
  expect(order).toEqual([])
})

it('keeps an openable seat under its visible Team when the seat’s own checkout is gone', async () => {
  const member = summary('kept-seat', '/work/deleted-clone', 5)
  const order = await orderOf([member], {}, {
    teams: new Map([['build', team('build', 50, [key('kept-seat')])]]),
    foldersGone: new Map([['/work/deleted-clone', 'gone']]),
  })
  expect(order).toEqual([key('kept-seat')])
})

it('walks a project only a chat that changed agents holds, with no saved folder, only while Other projects is open', async () => {
  const kept = { ...summary('kept', '/work/removed', 99),
    conversation: { conversationId: 'c', segments: [{ runtime: 'codex', sessionId: 'earlier' }, { runtime: 'codex', sessionId: 'kept' }] } } as unknown as SessionSummary
  const gone = { workspace: null, workspaces: [] }
  expect(await orderOf([kept, summary('a-1', '/work/alpha', 50)], {}, gone)).toEqual([key('a-1')])
  expect(await orderOf([kept, summary('a-1', '/work/alpha', 50)], { othersOpen: true }, gone)).toEqual([key('a-1'), key('kept')])
})

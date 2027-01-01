import { ROW_STATE_TITLE } from '../design'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describe, afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'

import {
  runtimeId,
  approvalId,
  itemId,
  sessionId,
  sessionKey,
  turnId,
  wrapContext,
  type CommandItem,
  type ConversationLineage,
  type RuntimeInfo,
  type GoalView,
  type FlowExecution,
  type Session,
  type SessionSummary,
  type TeamState,
  type WireNotification,
} from '@harnessdesk/protocol'
import type { TransportEvents } from '../lib/transport'

import { StoreProvider } from '../state/context'
import { AppStore, emptySnapshot, type AppSnapshot } from '../state/store'
import { SessionTree } from './SessionTree'
import { teamSeats } from '../lib/team-seats'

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

/** Rows as wide as twenty-six letters, a letter being one pixel. */
const narrowRows = () => {
  const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { width: this.dataset.part === 'ruler' ? this.textContent!.length : this.dataset.slot === 'name-truncate' ? 26 : 0 } as DOMRect
  })
  onTestFinished(() => box.mockRestore())
}
const drawnName = (name: HTMLElement): string => name.dataset.cut ?? name.firstChild!.textContent!

it('shows the beginning unless a displayed conversation in the same project shares it', async () => {
  narrowRows()
  const store = new AppStore('ws://localhost:0/')
  const runtime = runtimeId('demo')
  const titles = [
    'Make a 12 second launch clip for the notes app',
    'MAKE A 12 SECOND LAUNCH clip for the calendar app',
    'Write the migration notes for the store',
    'Build the release for the demo',
    'Check the latest export',
    'Build the release for the store',
    'Write the migration notes for the library',
    'Name the export after its day',
  ]
  const history = titles.map((title, index) => ({
    id: sessionId(`chat-${index}`), runtime, title, preview: null,
    cwd: index === 6 ? '/other' : '/project', status: { type: 'idle' },
    createdAt: 1, updatedAt: titles.length - index, archived: false,
  }) as SessionSummary)
  Object.assign(store.getSnapshot(), { history, workspace: { path: '/project', name: 'project' } })
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={20} /></StoreProvider>))
  const row = (index: number) => [...container.querySelectorAll<HTMLButtonElement>('button[title]')]
    .find(button => button.title.startsWith(`${titles[index]} · `))
  const names = () => new Map([...container.querySelectorAll<HTMLElement>('[data-slot="name-truncate"]')]
    .map(name => [name.firstChild!.textContent, drawnName(name)]))
  expect(names().get(titles[0]!)).toBe('Make a 12 … notes app')
  expect(names().get(titles[1]!)).toBe('MAKE A 12 … calendar app')
  // Its namesake is in another project, or not shown: the beginning is enough.
  expect(names().get(titles[2]!)).toBe('Write the migration notes…')
  expect(names().get(titles[3]!)).toBe('Build the release for the…')
  expect(row(5)).toBeUndefined()
  await act(async () => {
    [...container.querySelectorAll('button')].find(button => button.textContent === 'Show more')!.click()
    // The store tells the screen once a frame.
    await new Promise(done => setTimeout(done, 30))
  })
  expect(names().get(titles[3]!)).toBe('Build the release … demo')
  expect(names().get(titles[5]!)).toBe('Build the release … store')
  expect(row(2)?.title).toContain(titles[2])
})

it('opens the selected sidebar conversation beside the current subject', async () => {
  const store = new AppStore('ws://localhost:0/')
  const runtime = runtimeId('demo'), id = sessionId('secondary')
  const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
  const summary = { id, runtime, title: 'Secondary conversation', preview: null, cwd: '/project', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, archived: false } as SessionSummary
  const session = { ...summary, itemsLoaded: true, turns: [{ id: 'turn', status: 'completed', items: [{ id: 'answer', type: 'assistantMessage', text: 'Unique secondary answer' }] }] } as unknown as Session
  Object.assign(store.getSnapshot(), { status: 'open', activeRuntime: runtime, runtimes: [info], history: [summary], workspace: { path: '/project', name: 'project' } })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => method === 'session/read' || method === 'session/resume' ? session : []) as never)
  const before = store.getSnapshot().activeSessionKey
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  const menu = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(button => button.getAttribute('aria-label')?.includes('Secondary conversation'))!
  act(() => menu.click())
  const open = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Open on the right'))!
  await act(async () => open.click())
  expect((store.getSnapshot() as AppSnapshot & { adjacentSession?: { key: string } }).adjacentSession?.key).toBe(sessionKey(runtime, id))
  expect(store.getSnapshot().sessions.get(sessionKey(runtime, id))?.turns[0]?.items[0]).toMatchObject({ text: 'Unique secondary answer' })
  expect(store.getSnapshot().activeSessionKey).toBe(before)
  expect(request.mock.calls.some(([method]) => method === 'session/close')).toBe(false)
})

it('leaves out the open conversations the host says are archived on every connection, and lists a restored one once', async () => {
  const store = new AppStore('ws://localhost:0/')
  const runtime = runtimeId('demo')
  const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
  const row = (id: string, archived = false) =>
    ({ id: sessionId(id), runtime, title: `session-${id}`, preview: null, cwd: '/project', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, archived }) as SessionSummary
  // The host says so only where it is: an open conversation carries no word about it.
  const open = (id: string, archived?: true) => {
    const { archived: _row, ...facts } = row(id)
    return { ...facts, ...(archived ? { archived } : {}), itemsLoaded: false, turns: [] } as unknown as Session
  }
  Object.assign(store.getSnapshot(), { status: 'open', activeRuntime: runtime, workspace: { path: '/project', name: 'project' } })
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) =>
    method === 'session/index' ? { data: [row('kept')], nextCursor: null } : null) as never)
  const notify = (store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification
  const connect = (sessions: readonly Session[]) => act(async () => {
    notify({ method: 'sync', params: { runtimes: [info], sessions } } as unknown as WireNotification)
    await store.loadHistory({ reset: true })
  })
  // The store wakes the list once a frame.
  const shows = (...titles: string[]) => vi.waitFor(() => expect(rowTitles(container).sort()).toEqual(titles))
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={10} /></StoreProvider>))
  await connect([open('kept'), open('one', true), open('two')])
  await shows('session-kept', 'session-two')
  // Archived in another window while this one was away.
  await connect([open('kept'), open('one', true), open('two', true)])
  await shows('session-kept')
  await act(async () => notify({ method: 'session/indexChanged', params: { upserted: [row('one')], removed: [] } } as unknown as WireNotification))
  await shows('session-kept', 'session-one')
})

it('shows a host pin spelled runtime:id as pinned and first, and unpins it from the row menu', async () => {
  const store = new AppStore('ws://localhost:0/')
  const runtime = runtimeId('demo')
  const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
  const row = (id: string, title: string, updatedAt: number) =>
    ({ id: sessionId(id), runtime, title, preview: null, cwd: '/project', status: { type: 'idle' }, createdAt: 1, updatedAt, archived: false }) as SessionSummary
  Object.assign(store.getSnapshot(), { status: 'open', activeRuntime: runtime, runtimes: [info], workspace: { path: '/project', name: 'project' } })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async () => null) as never)
  // The session id carries a colon, so only the first one separates the runtime.
  const notify = (store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification
  act(() => notify({ method: 'session/indexChanged', params: {
    upserted: [row('newer', 'session-newer', 9), row('older:part', 'session-older', 2)], removed: [], pinnedSessions: ['demo:older:part'],
  } } as WireNotification))
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={10} /></StoreProvider>))
  const pinned = container.querySelector('[data-sidebar-band="pinned"]')
  expect(pinned).toBeTruthy()
  expect(rowTitles(pinned as HTMLElement)).toEqual(['session-older'])
  expect(rowTitles(container)[0]).toBe('session-older')
  const menu = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(button => button.getAttribute('aria-label')?.includes('session-older'))!
  act(() => menu.click())
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.some(item => item.textContent?.trim() === 'Pin')).toBe(false)
  const unpin = items.find(item => item.textContent?.includes('Unpin'))!
  expect(unpin).toBeTruthy()
  await act(async () => unpin.click())
  expect(request).toHaveBeenCalledWith('session/pin', { runtime, sessionId: 'older:part', pinned: false })
})

it('keeps Archive self-explanatory without a subtitle', () => {
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const summary = {
    id: 'session-1',
    runtime: runtime.id,
    title: 'Conversation one',
    preview: null,
    cwd: '/repo',
    status: { type: 'notLoaded' },
    createdAt: 1,
    updatedAt: 2,
    archived: false,
  } as unknown as SessionSummary
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    history: [summary],
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })

  const conversation = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Conversation one',
  )
  if (!conversation) throw new Error('conversation row did not render')
  act(() => {
    conversation.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }),
    )
  })

  const archive = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (button) => button.textContent?.startsWith('Archive'),
  )
  expect(archive?.textContent).toBe('Archive')
})

it('keeps one tab stop and moves row focus with arrows, Home, End, and type-ahead', () => {
  const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
  const summary = (id: string, title: string): SessionSummary => ({
    id, runtime: runtime.id, title, preview: null, cwd: '/repo',
    status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 2, archived: false,
  }) as unknown as SessionSummary
  const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id,
    runtimes: [runtime], history: [summary('one', 'Alpha'), summary('two', 'Bravo'), summary('three', 'Charlie')] } as unknown as AppSnapshot
  const openSession = vi.fn()
  const toggleCollapsed = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openSession, toggleCollapsed } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  const rows = [...container.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')]
  expect(rows[0]!.tabIndex).toBe(0)
  const alpha = rows.find((row) => row.textContent?.trim() === 'Alpha')!
  const bravo = rows.find((row) => row.textContent?.trim() === 'Bravo')!
  const charlie = rows.find((row) => row.textContent?.trim() === 'Charlie')!
  expect(bravo.tabIndex).toBe(-1)
  // The project row holds the tree's one stop, so its New session (+) is the next Tab stop beside it (#2397).
  const plus = rows[0]!.closest('[data-left-row]')!.querySelector('[data-slot="sidebar-menu-action"]')
  expect(plus?.getAttribute('tabindex')).toBe('0')

  act(() => rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(alpha)
  act(() => alpha.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(rows[0])

  act(() => alpha.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  expect(document.activeElement).toBe(bravo)
  // The stop moved to a conversation row, and the project's + left the Tab order with it.
  expect(plus?.getAttribute('tabindex')).toBe('-1')
  act(() => bravo.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true })))
  expect(document.activeElement).toBe(charlie)
  act(() => charlie.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
  expect(document.activeElement).toBe(rows[0])
  act(() => (document.activeElement as HTMLButtonElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })))
  expect(document.activeElement).toBe(charlie)
  act(() => charlie.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(openSession).toHaveBeenCalledWith('three', { runtime: runtime.id, browsing: true })
  act(() => rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })))
  expect(toggleCollapsed).toHaveBeenCalled()
})

it('a Team opens once and expands and collapses independently', () => {
  const member = summary({ id: 'room-member' })
  const key = String(sessionKey(member.runtime, member.id))
  const roomEntry = room({ id: 'room', name: 'Build', members: [key] })
  const { container: tree, store } = treeWith([roomEntry], [member], [], { collapsed: ['room'] })
  const opener = roomRow(tree, 'Build') as HTMLButtonElement
  expect(opener.getAttribute('aria-expanded')).toBe('false')
  expect(tree.querySelector('[aria-label*="agents in Build"]')).not.toBeNull()
  expect(tree.querySelector('[data-nested="true"]')).toBeNull()
  act(() => opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(store.openTeamRoom).toHaveBeenCalledTimes(1)
  expect(store.openTeamRoom).toHaveBeenCalledWith('room')
  act(() => opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
  expect(store.openTeamRoom).toHaveBeenCalledTimes(1)
  expect(opener.getAttribute('aria-expanded')).toBe('true')
  expect(tree.querySelector('[data-nested="true"]')).not.toBeNull()
  act(() => opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })))
  expect(opener.getAttribute('aria-expanded')).toBe('false')
})

it('ArrowLeft from a Team focuses its owning project without opening the Team', () => {
  const member = summary({ id: 'room-member' })
  const { container: tree, store } = treeWith([room({ id: 'room', name: 'Build', members: [String(sessionKey(member.runtime, member.id))] })], [member])
  const opener = roomRow(tree, 'Build')
  act(() => opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(tree.querySelector('[aria-expanded="true"]'))
  expect(store.openTeamRoom).not.toHaveBeenCalled()
})

it('opens the Team at its waiting member and otherwise uses the saved Team page', () => {
  const last = summary({ id: 'last-seat' })
  const waiting = summary({ id: 'waiting-seat' })
  const key = sessionKey(waiting.runtime, waiting.id)
  const board = room({ id: 'room', name: 'Build', members: [sessionKey(last.runtime, last.id), key].map(String) })
  const { container: tree, store, update } = treeWith([board], [last, waiting])
  const external = sessionKey(waiting.runtime, sessionId('unrelated'))
  const approval = { type: 'permission', id: approvalId('pending'), sessionId: waiting.id, requestedAt: 1, summary: 'Run the check', options: [] } as AppSnapshot['approvals'][number]['approval']
  update({ approvals: [{ key: external, approval }, { key, approval }] })

  act(() => roomRow(tree, 'Build').click())
  expect(store.openTeamRoom).toHaveBeenCalledExactlyOnceWith(board.id, key)

  update({ approvals: [{ key: external, approval }] })
  act(() => roomRow(tree, 'Build').click())
  expect(store.openTeamRoom).toHaveBeenLastCalledWith(board.id)
})


it('the Team owning the active conversation starts expanded and can fold', () => {
  const member = summary({ id: 'room-member' })
  const { container: tree } = treeWith([room({ id: 'room', name: 'Build', members: [String(sessionKey(member.runtime, member.id))] })], [member], [], {}, undefined, sessionKey(member.runtime, member.id))
  const opener = roomRow(tree, 'Build')
  opener.focus()
  expect(document.activeElement).toBe(opener)
  expect(opener.getAttribute('aria-expanded')).toBe('true')
  expect(tree.querySelector('[data-nested="true"]')).not.toBeNull()
  act(() => opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })))
  expect(opener.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(opener)
})


it('keeps a collapsed Team as one navigation row inside a virtual project', () => {
  const first = summary({ id: 'first-member', updatedAt: 1000 })
  const second = summary({ id: 'second-member', updatedAt: 999 })
  const members = [String(sessionKey(first.runtime, first.id)), String(sessionKey(second.runtime, second.id))]
  const loose = Array.from({ length: 51 }, (_, index) => summary({ id: `loose-${index}`, updatedAt: 500 - index }))
  const { container: tree } = treeWith([room({ id: 'virtual-room', name: 'Virtual room', updatedAt: 2000, members })], [first, second, ...loose])
  for (let page = 0; page < 1; page += 1) {
    const more = [...tree.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')].find((one) => /more$/.test(one.textContent?.trim() ?? ''))!
    act(() => more.click())
  }
  const mounted = tree.querySelector<HTMLButtonElement>('[data-virtual-index] [data-slot="sidebar-menu-button"]')!
  act(() => mounted.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })))
  const labels = [...tree.querySelectorAll<HTMLElement>('[data-slot="sidebar-menu-label"]')].map((one) => one.textContent?.trim())
  expect(labels).not.toContain('first-member')
  expect(labels).not.toContain('second-member')
  const team = roomRow(tree, 'Virtual room')
  act(() => team.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(document.activeElement?.textContent?.trim()).toBe('loose-0')
  expect(tree.querySelector('[data-nested="true"]')).toBeNull()
})


it('uses the rendered room and indexed session names for virtual type-ahead', () => {
  const renamed = summary({ id: 'renamed', title: 'Chosen conversation name', updatedAt: 1000 })
  const rest = Array.from({ length: 51 }, (_, index) => summary({ id: `other-${index}`, updatedAt: 500 - index }))
  const board = room({ id: 'goal-room', name: 'Old room name', updatedAt: 2000 })
  const baseGoal = triggerGoalView(board)
  const goal: GoalView = { ...baseGoal, goal: { ...baseGoal.goal, sentence: 'Visible Goal Title' } }
  const snapshot = {
    ...emptySnapshot(), status: 'open', workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 },
    workspaces: [{ path: '/repo', name: 'repo', lastOpenedAt: 1 }], history: [renamed, ...rest],
    sessions: new Map([[sessionKey(renamed.runtime, renamed.id), { ...renamed, title: 'Stale runtime title' }]]),
    teams: new Map([[board.id, board]]), goals: new Map([[board.id, goal]]),
    listPrefs: { ...emptySnapshot().listPrefs, expandedProjects: ['/repo'] },
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  const project = container.querySelector<HTMLElement>('[data-virtual-project="true"][data-virtual-labels]')!
  const labels = JSON.parse(project.dataset.virtualLabels ?? '[]') as string[]
  expect(labels).toContain('Chosen conversation name')
  expect(labels).not.toContain('Stale runtime title')
  expect(labels).toContain('Visible Goal Title')
})

it('uses a plain fallback when a history row outlives its runtime', () => {
  const row = summary({ id: 'orphan', runtime: runtimeId('removed-runtime-id'), title: 'Orphan conversation' })
  const { container: tree } = treeWith([], [row])
  const button = [...tree.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')].find((one) => one.textContent?.trim() === 'Orphan conversation')!
  expect(button.title).not.toContain('removed-runtime-id')
  act(() => button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })))
  const refusal = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent?.includes('Delete'))!
  expect(refusal.textContent).not.toContain('removed-runtime-id')
})

it('moves into an unmounted windowed conversation and mounts it before focusing', () => {
  // Give jsdom the scroll geometry a browser would report after a jump.
  container.style.overflowY = 'auto'
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this === container ? 0 : -container.scrollTop
    return { x: 0, y: top, top, left: 0, bottom: top + 100, right: 320, width: 320, height: 100, toJSON: () => ({}) }
  })
  onTestFinished(() => rect.mockRestore())
  const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
  const summary = (index: number): SessionSummary => ({
    id: `session-${index}`, runtime: runtime.id, title: `Session${index}`, preview: null, cwd: '/repo',
    status: { type: 'notLoaded' }, createdAt: 1, updatedAt: index, archived: false,
  }) as unknown as SessionSummary
  let snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id,
    runtimes: [runtime], history: Array.from({ length: 60 }, (_, index) => summary(index)) } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) }, getSnapshot: () => snapshot,
    loadWorktrees: async () => {},
    setProjectExpanded: (folders: readonly string[]) => {
      snapshot = { ...snapshot, listPrefs: { ...snapshot.listPrefs, expandedProjects: folders } }
      listeners.forEach((listener) => listener())
    },
  } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))

  const more = () => [...container.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')]
    .find((button) => /more$/.test(button.textContent?.trim() ?? ''))!
  for (let page = 0; page < 1; page += 1) {
    const button = more()
    act(() => button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  }

  const target = container.querySelector<HTMLButtonElement>('[data-virtual-index="5"] [data-slot="sidebar-menu-button"]')
  expect(target).not.toBeNull()
  expect(target?.closest('[data-virtual-count]')?.getAttribute('data-virtual-count')).toBe('60')
  const windowed = container.querySelector('[data-virtual-project="true"]')!
  const focusRow = (key: string) => {
    const active = document.activeElement as HTMLButtonElement
    act(() => active.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  }
  act(() => target!.focus())
  focusRow('End')
  expect((document.activeElement as HTMLElement).closest('[data-virtual-index]')?.getAttribute('data-virtual-index')).toBe('59')
  act(() => (document.activeElement as HTMLButtonElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true })))
  expect((document.activeElement as HTMLElement).closest('[data-virtual-index]')?.getAttribute('data-virtual-index')).toBe('0')
  act(() => (document.activeElement as HTMLButtonElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })))
  for (const key of 'Session59') focusRow(key)
  expect((document.activeElement as HTMLElement).closest('[data-virtual-index]')?.getAttribute('data-virtual-index')).toBe('0')

  const mounted = [...windowed.querySelectorAll<HTMLElement>('[data-virtual-index]')]
  const lastIndex = Number(mounted.at(-1)?.dataset.virtualIndex)
  const next = lastIndex + 1
  expect(windowed.querySelector(`[data-virtual-index="${next}"]`)).toBeNull()
  const lastButton = mounted.at(-1)?.querySelector<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')!
  act(() => lastButton.focus())
  focusRow('ArrowDown')
  const focused = document.activeElement as HTMLElement
  expect(focused.closest('[data-virtual-index]')?.getAttribute('data-virtual-index')).toBe(String(next))
  expect(windowed.querySelector(`[data-virtual-index="${next}"]`)).not.toBeNull()
})

it('uses one fixed trailing slot for conversation state and actions', () => {
  const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
  const summary = (id: string, status: 'idle' | 'active'): SessionSummary => ({
    id, runtime: runtime.id, title: id, preview: null, cwd: '/repo',
    status: { type: status }, createdAt: 1, updatedAt: 2, archived: false,
  }) as unknown as SessionSummary
  const waiting = summary('waiting', 'idle')
  const waitingKey = sessionKey(runtime.id, sessionId('waiting'))
  const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id,
    runtimes: [runtime], history: [summary('quiet', 'idle'), summary('busy', 'active'), waiting],
    sessions: new Map([[waitingKey, { ...waiting, turns: [] } as unknown as Session]]),
    approvals: [{ key: waitingKey, approval: {} }],
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  const rows = [...container.querySelectorAll<HTMLElement>('[data-left-row]')]
  const quiet = rows.find((row) => row.textContent?.includes('quiet'))!
  const busy = rows.find((row) => row.textContent?.includes('busy'))!
  const needsYou = rows.filter((row) => row.textContent?.includes('waiting'))
  expect(quiet.querySelector('[data-left-mark]')).toBeNull()
  expect(busy.querySelectorAll('[data-left-mark]')).toHaveLength(1)
  expect(busy.querySelector('button')!.title).toContain('Running')
  expect(needsYou.length).toBeGreaterThan(0)
  for (const row of needsYou) {
    expect(row.querySelectorAll('[data-left-mark]')).toHaveLength(1)
    expect(row.querySelector('[data-left-mark][aria-label="Waiting for your approval"]')?.getAttribute('aria-label')).toBe('Waiting for your approval')
  }
  const label = busy.querySelector('[data-slot="sidebar-menu-label"]')!
  const classes = label.className
  const action = busy.querySelector<HTMLElement>('[data-slot="sidebar-menu-action"]')!
  expect(action.closest('[data-left-trailing]')?.parentElement).toBe(busy)
  action.focus()
  expect(busy.querySelector('[data-slot="sidebar-menu-label"]')).toBe(label)
  expect(label.className).toBe(classes)
})

it('a background conversation spins and keeps running facts on hover', () => {
  // The turn is over and the row would read idle, but the agent sent
  // something to the background and walked away. Its hover line keeps that fact.
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: { deleteHistory: 'trash' },
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const summary = (id: string, title: string): SessionSummary =>
    ({
      id,
      runtime: runtime.id,
      title,
      preview: null,
      cwd: '/repo',
      status: { type: 'idle' },
      createdAt: 1,
      updatedAt: 2,
      archived: false,
    }) as unknown as SessionSummary
  const busy = sessionKey(runtime.id, sessionId('with-task'))
  const quiet = sessionKey(runtime.id, sessionId('without'))
  const task = (state: 'running' | 'completed') =>
    ({ id: `t-${state}`, label: 'Watch the tests', kind: 'command', state, stoppable: state === 'running' }) as const
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    history: [summary('with-task', 'Busy one'), summary('without', 'Quiet one')],
    tasks: new Map([
      [busy, [task('completed'), task('running')]],
      [quiet, [task('completed')]],
    ]),
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })

  const row = (title: string): HTMLButtonElement => {
    const found = [...container.querySelectorAll('button')].find((button) => button.textContent === title)
    if (!found) throw new Error(`no row called ${title}`)
    return found as HTMLButtonElement
  }
  const glyph = (title: string): HTMLElement | null => row(title).parentElement?.querySelector('[data-slot="spinner"]') ?? null
  expect(glyph('Busy one')).not.toBeNull()
  expect(row('Busy one').parentElement?.querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Working')
  expect(row('Busy one').parentElement?.querySelector('[data-left-mark]')?.getAttribute('title')).toBe(ROW_STATE_TITLE.working)
  expect(row('Busy one').title).toContain('running in the background')
  // Finished work carries no background activity fact.
  expect(glyph('Quiet one')).toBeNull()
  expect(row('Quiet one').title).not.toContain('background')
})

it('two flow seats of one role, on different runtimes, read apart on their own line at compact density (#uc3)', () => {
  // Measured on UC3's own review flow: three seats — Claude Code, DeepSeek,
  // Antigravity — all opened as "Code reviewer" (the role's own title, the
  // same for every seat of it), and at the app's default compact density the
  // sidebar drew three identical rows with nothing on any of them to tell a
  // person which vendor was which. The agent's name is a word, so it is a chip
  // on the title's own line (rule 9) — earned only where titles collide, and
  // costing no row height.
  const claude = {
    id: 'claude-code',
    name: 'Claude',
    capabilities: {},
    presentation: { name: 'Claude' },
  } as unknown as RuntimeInfo
  const dsh = {
    id: 'dsh',
    name: 'DeepSeek',
    capabilities: {},
    presentation: { name: 'DeepSeek' },
  } as unknown as RuntimeInfo
  const rowOf = (id: string, runtime: RuntimeInfo, title: string): SessionSummary =>
    ({
      id,
      runtime: runtime.id,
      title,
      preview: null,
      cwd: '/repo',
      status: { type: 'notLoaded' },
      createdAt: 1,
      updatedAt: 2,
      archived: false,
    }) as unknown as SessionSummary
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: claude.id,
    runtimes: [claude, dsh],
    history: [
      rowOf('session-1', claude, 'Code reviewer'),
      rowOf('session-2', dsh, 'Code reviewer'),
      rowOf('session-3', dsh, 'Refill the cache'),
    ],
  } as AppSnapshot
  // The app's own default — nothing here picks "comfortable".
  expect(snapshot.listPrefs.density).toBe('compact')
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })

  const rows = [...container.querySelectorAll('button')].filter((button) =>
    button.textContent?.includes('Code reviewer'),
  )
  expect(rows).toHaveLength(2)
  expect(rows[0]!.querySelector('[aria-label="Claude"]')).not.toBeNull()
  expect(rows[1]!.querySelector('[aria-label="DeepSeek"]')).not.toBeNull()
  for (const row of rows) expect(row.querySelector('[class*="rowMeta"]')).toBeNull()

  // A title only one row wears already says which conversation it is: no
  // chip, and no second line either.
  const alone = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Refill the cache'),
  )!
  expect(alone.querySelector('[data-slot="chip"]')).toBeNull()
  expect(alone.querySelector('[class*="rowMeta"]')).toBeNull()
})

/**
 * Rooms in the tree.
 *
 * A project holds as many rooms as the work wants, the same way it holds
 * sessions, so a room is a row *under its project* and the conversations in it
 * are one level further in. This replaces a single line above the whole tree
 * that read "Room · 2 open · 1 claimed" for whichever folder happened to be
 * open: it stood over every project while naming one, it could only ever name
 * one, and the counts on it were a status readout in a place meant for
 * destinations.
 */
const summary = (over: { id: string } & Partial<Omit<SessionSummary, 'id'>>): SessionSummary =>
  ({
    runtime: 'codex',
    title: over.id,
    preview: null,
    cwd: '/repo',
    status: { type: 'notLoaded' },
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    // A live conversation always has these; the tree reads them to say what
    // an agent is doing, and a fixture without them crashes the row.
    turns: [],
    ...over,
  }) as unknown as SessionSummary

const room = (over: {
  id: string
  name: string
  updatedAt?: number
  members?: string[]
  root?: string
  realRoot?: string
  intents?: { state: string }[]
  channel?: { kind: string; state: string }[]
}) =>
  ({
    id: over.id,
    name: over.name,
    updatedAt: over.updatedAt ?? 1,
    root: over.root ?? '/repo',
    ...(over.realRoot ? { realRoot: over.realRoot } : {}),
    members: over.members ?? [],
    messaging: true,
    intents: over.intents ?? [],
    channel: over.channel ?? [],
  }) as unknown as TeamState

const treeWith = (
  rooms: readonly TeamState[],
  sessions: readonly SessionSummary[] = [],
  /** Live conversations the history has not caught up with yet. */
  live: readonly SessionSummary[] = [],
  prefs: Partial<AppSnapshot['listPrefs']> = {},
  /** The folder the desk has open, when it is not the plain repository root. */
  open: { path: string; name: string; lastOpenedAt: number; repo?: unknown; realPath?: string } = {
    path: '/repo',
    name: 'repo',
    lastOpenedAt: 1,
  },
  activeSessionKey: AppSnapshot['activeSessionKey'] = null,
  goals: ReadonlyMap<string, GoalView> = new Map(),
  /** Extra store methods a test needs answered — `RoomOrigin`'s `triggerGoal`, say. */
  storeOverrides: Partial<AppStore> = {},
  now = 3,
): { container: HTMLElement; store: AppStore; update: (patch: Partial<AppSnapshot>) => void } => {
  let snapshot = {
    ...emptySnapshot(),
    status: 'open',
    workspace: open,
    workspaces: [open],
    history: sessions,
    activeSessionKey,
    sessions: new Map(live.map((one) => [sessionKey(one.runtime, one.id), one])),
    listPrefs: { ...emptySnapshot().listPrefs, ...prefs },
    teams: new Map(rooms.map((one) => [one.id, one])),
    goals,
  } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    toggleCollapsed: vi.fn(),
    setOthersOpen: vi.fn(),
    loadWorktrees: async () => {},
    setProjectExpanded: (folders: readonly string[], expanded: boolean) => {
      snapshot = { ...snapshot, listPrefs: { ...snapshot.listPrefs, expandedProjects: expanded ? [...folders] : [] } }
      listeners.forEach((listener) => listener())
    },
    openTeamRoom: vi.fn(),
    setTeamFramePage: vi.fn(),
    openSession: vi.fn(),
    triggerGoal: vi.fn(async () => null),
    refreshWorkspaceGit: async () => {},
    loadTeamRuns: vi.fn(async () => {}),
    loadBoardEvidence: vi.fn(async () => {}),
    loadLanePreferences: vi.fn(async () => {}),
    previewGoalWrap: vi.fn(() => new Promise<never>(() => {})),
    ...storeOverrides,
  } as unknown as AppStore
  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={now} />
      </StoreProvider>,
    )
  })
  return {
    container,
    store,
    update: (patch: Partial<AppSnapshot>) => {
      snapshot = { ...snapshot, ...patch } as typeof snapshot
      act(() => listeners.forEach((listener) => listener()))
    },
  }
}

it('project name and trailing disclosure share the fold, aria-expanded and unchanged right-click menu', () => {
  const view = treeWith([], [summary({ id: 'one', runtime: runtimeId('agent') })])
  const toggle = vi.fn(() => {
    const snapshot = view.store.getSnapshot()
    view.update({ listPrefs: { ...snapshot.listPrefs, collapsed: snapshot.listPrefs.collapsed.length ? [] : ['/repo'] } })
  })
  Object.assign(view.store, { toggleCollapsed: toggle })
  const heading = container.querySelector<HTMLButtonElement>('[data-project-root="/repo"] button[data-draggable]')!
  const name = heading.querySelector<HTMLElement>('[data-left-fold-name]') ?? heading.querySelector<HTMLElement>('[data-slot="sidebar-menu-label-content"]')!
  const arrow = heading.querySelector<SVGElement>('[data-slot="disclosure-chevron"]')!
  expect(arrow).not.toBeNull()
  expect(name.nextElementSibling).toBe(arrow)
  expect(heading.getAttribute('aria-expanded')).toBe('true')
  act(() => name.click())
  expect(heading.getAttribute('aria-expanded')).toBe('false')
  expect(arrow.hasAttribute('data-open')).toBe(false)
  act(() => arrow.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(heading.getAttribute('aria-expanded')).toBe('true')
  expect(arrow.hasAttribute('data-open')).toBe(true)
  expect(toggle).toHaveBeenCalledTimes(2)
  act(() => heading.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })))
  expect(document.querySelector('[role="menu"]')).not.toBeNull()
  expect([...document.querySelectorAll('[role="menuitem"]')].some(item => item.textContent === 'Pin')).toBe(true)
  expect(toggle).toHaveBeenCalledTimes(2)
})

it('No folder and Other projects follow the same name-then-disclosure rule', () => {
  treeWith([], [summary({ id: 'unknown', runtime: runtimeId('agent'), cwd: '' }),
    summary({ id: 'one', runtime: runtimeId('agent'), cwd: '/one' }),
    summary({ id: 'two', runtime: runtimeId('agent'), cwd: '/two' })])
  for (const label of ['Chats', 'Other projects']) {
    const heading = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    expect(heading).not.toBeNull()
    const name = heading.querySelector('[data-left-fold-name]') ?? heading.querySelector('[data-slot="sidebar-menu-label-content"]')!
    expect(name.nextElementSibling?.getAttribute('data-slot')).toBe('disclosure-chevron')
    expect(heading.querySelector('[data-slot="sidebar-menu-icon"]')).toBeNull()
    expect(heading.getAttribute('aria-expanded')).toBe('false')
  }
})

it.each(['project', 'Other projects', 'Team'])('does not report matches hidden by a %s fold as an empty search', (fold) => {
  const match = summary({ id: 'needle', cwd: fold === 'Other projects' ? '/elsewhere' : '/repo' })
  const rooms = fold === 'Team' ? [room({ id: 'team', name: 'Matching Team', members: [String(sessionKey(match.runtime, match.id))] })] : []
  const sessions = fold === 'Other projects'
    ? [match, summary({ id: 'second', cwd: '/second' }), summary({ id: 'third', cwd: '/third' })]
    : [match]
  const prefs = fold === 'project' ? { collapsed: ['/repo'] } : { othersOpen: false }
  const { store } = treeWith(rooms, sessions, [], prefs, undefined, null, undefined, {})
  act(() => root.render(
    <StoreProvider store={store}>
      <SessionTree now={3} searching searchEmptyState={<div data-testid="empty-search">No conversations match “needle”.</div>} />
    </StoreProvider>,
  ))
  expect(container.querySelector('[data-region="session-row"]')).toBeNull()
  expect(container.querySelector('[data-testid="empty-search"]')).toBeNull()
})

it('returns focus to the session row after closing its pointer-opened actions', async () => {
  const { container: tree } = treeWith([], [summary({ id: 'focus-return' })])
  const row = tree.querySelector<HTMLButtonElement>('[data-region="session-row"] [data-slot="sidebar-menu-button"]')!
  const actions = tree.querySelector<HTMLButtonElement>('button[aria-label="Actions for focus-return"]')!
  act(() => {
    // A pointer press focuses the action before its click opens the menu.
    actions.focus()
    actions.click()
  })
  await act(async () => {
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'))
  })
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  })))
  await act(async () => {
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"]')).toBeNull()
      expect(document.activeElement).toBe(row)
    })
  })
})

it('draws a Working conversation once inside its project and includes it in the count', () => {
  const active = summary({
    id: 'session-active',
    status: { type: 'active' },
  }) as SessionSummary & { turns: unknown[] }
  active.turns = [{ id: 't1', status: 'inProgress', items: [{ type: 'reasoning', text: 'working' }] }]
  const others = Array.from({ length: 10 }, (_, index) => summary({ id: `session-${index}` }))
  const { container: tree } = treeWith([], [active, ...others], [active], {}, undefined, sessionKey('codex', sessionId(active.id)))

  expect(rowTitles(tree).filter((title) => title === 'session-active')).toHaveLength(1)
  expect(tree.querySelector('[data-tone="working"]')).toBeNull()
  expect([...tree.querySelectorAll('button')].some((button) => button.textContent?.endsWith('more'))).toBe(true)
  expect(tree.querySelectorAll('[data-active="true"]')).toHaveLength(1)
})

it('keeps a working Seat under its Team', () => {
  const active = summary({
    id: 'session-room-member',
    status: { type: 'active' },
  }) as SessionSummary & { turns: unknown[] }
  active.turns = [{ id: 't1', status: 'inProgress', items: [{ type: 'reasoning', text: 'working' }] }]
  const { container: tree } = treeWith(
    [room({ id: 'r1', name: 'Release room', members: [sessionKey('codex', active.id)] })],
    [active],
    [active],
  )

  expect(rowTitles(tree).filter((title) => title === 'session-room-member')).toHaveLength(0)
  expect(roomRow(tree, 'Release room').title).toContain('Working')
})

it('keeps a conversation in its project when its turn ends', () => {
  const active = summary({
    id: 'session-active',
    status: { type: 'active' },
  }) as SessionSummary & { turns: unknown[] }
  active.turns = [{ id: 't1', status: 'inProgress', items: [{ type: 'reasoning', text: 'working' }] }]
  const view = treeWith([], [active], [active])
  expect(rowTitles(view.container).filter((title) => title === 'session-active')).toHaveLength(1)
  const completed = {
    ...active,
    status: { type: 'idle' },
    turns: [{ id: 't1', status: 'completed', items: [] }],
  } as unknown as SessionSummary
  view.update({
    sessions: new Map(),
    history: [completed],
  })
  const project = view.container.querySelector('[data-virtual-project="true"]')
  expect(project && rowTitles(project as HTMLElement)).toEqual(['session-active'])
  expect(view.container.querySelector('[data-tone="working"]')).toBeNull()
})

it('draws a pinned conversation once in Pinned, preserving pin order and hiding the empty group', () => {
  const first = summary({ id: 'session-first' })
  const second = summary({ id: 'session-second' })
  const working = summary({ id: 'session-working', status: { type: 'active' } }) as SessionSummary & { turns: unknown[] }
  working.turns = [{ id: 't1', status: 'inProgress', items: [{ type: 'reasoning', text: 'working' }] }]
  const empty = treeWith([], [first])
  expect(empty.container.querySelector('[data-sidebar-band="pinned"]')).toBeNull()

  const view = treeWith([], [first, second, working], [working], {
    pinnedSessions: [sessionKey('codex', second.id), sessionKey('codex', first.id)],
  })
  const pinned = view.container.querySelector('[data-sidebar-band="pinned"]')
  expect(pinned).toBeTruthy()
  expect(rowTitles(pinned as HTMLElement)).toEqual(['session-second', 'session-first'])
  const project = view.container.querySelector('[data-project-root]')!
  expect(Boolean(pinned!.compareDocumentPosition(project) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
  expect(rowTitles(view.container).filter((title) => title === 'session-first')).toHaveLength(1)
  expect(rowTitles(view.container).filter((title) => title === 'session-second')).toHaveLength(1)
  expect(view.container.querySelectorAll('[data-active="true"]')).toHaveLength(0)
})

it('compares visible pinned and unpinned titles in their own project', () => {
  narrowRows()
  const first = summary({ id: 'notes', title: 'Prepare the launch notes for the web app' })
  const second = summary({ id: 'desktop', title: 'Prepare the launch notes for the desktop app' })
  const unrelated = summary({ id: 'mobile', title: 'Prepare the launch notes for the mobile app', cwd: '/other' })
  const { store, update } = treeWith([], [first, second, unrelated])
  const pin = (...rows: SessionSummary[]) => update({
    listPrefs: { ...store.getSnapshot().listPrefs, pinnedSessions: rows.map(row => sessionKey(row.runtime, row.id)) },
  })
  const endings = () => [...container.querySelectorAll<HTMLElement>('[data-region="session-row"] [data-slot="name-truncate"]')].map(drawnName).filter(name => name.includes(' … '))
  const web = 'Prepare the … web app', desktop = 'Prepare the … desktop app'
  expect(endings()).toEqual([web, desktop])
  pin(first, unrelated)
  const pinned = container.querySelector('[data-sidebar-band="pinned"]')!
  expect(drawnName(pinned.querySelector('[data-slot="name-truncate"]')!)).toBe(web)
  expect(endings()).toEqual([web, desktop])
  pin(first, second, unrelated)
  expect(endings()).toEqual([web, desktop])
  update({ listPrefs: { ...store.getSnapshot().listPrefs, collapsed: ['/repo'], pinnedSessions: [sessionKey(first.runtime, first.id)] } })
  expect(endings()).toEqual([])
})

it('reveals the active session in a collapsed project', () => {
  const active = summary({ id: 'active' })
  const { store } = treeWith(
    [],
    [active],
    [],
    { collapsed: ['/repo'] },
    { path: '/other', name: 'other', lastOpenedAt: 1 },
    sessionKey('codex', sessionId('active')),
  )

  expect(store.toggleCollapsed).toHaveBeenCalledWith('/repo')
})

it('opens Other projects when the active session belongs to a far project', () => {
  const active = summary({ id: 'active', cwd: '/far' })
  const { store } = treeWith(
    [],
    [
      active,
      summary({ id: 'near-one', cwd: '/one' }),
      summary({ id: 'near-two', cwd: '/two' }),
      summary({ id: 'near-three', cwd: '/three' }),
    ],
    [],
    {},
    { path: '/current', name: 'current', lastOpenedAt: 1 },
    sessionKey('codex', sessionId('active')),
  )

  expect(store.setOthersOpen).toHaveBeenCalledWith(true)
  const fold = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.startsWith('Other projects'))
  expect(fold?.querySelector('[data-left-fold-name]')?.nextElementSibling?.getAttribute('data-slot')).toBe('disclosure-chevron')
  expect(fold?.closest('[data-sidebar="group"]')).toBeNull()
  expect(fold?.parentElement?.querySelector('[data-left-mark]')?.textContent).toBe('4')
})

it('shows five conversations and a Show more control with the remaining count in its title', () => {
  const sessions = Array.from({ length: 25 }, (_, index) => summary({ id: `session-${index + 1}`, updatedAt: index + 1 }))
  const { container: tree } = treeWith([], sessions)
  const more = [...tree.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Show more')!
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(5)
  expect(more.title).toBe('20 more conversations')
  expect(more.querySelector('[data-slot="sidebar-menu-icon"]')).not.toBeNull()
  act(() => more.click())
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(25)
  expect([...tree.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Show more')).toBe(false)
})

it('expands all conversations and folds them again', () => {
  const sessions = Array.from({ length: 40 }, (_, index) => summary({ id: `session-${index + 1}`, updatedAt: index + 1 }))
  const { container: tree } = treeWith([], sessions)
  const toggle = (label: string) => [...tree.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)!
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(5)
  expect(toggle('Show more').title).toBe('35 more conversations')
  act(() => toggle('Show more').click())
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(40)
  act(() => toggle('Show less').click())
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(5)
})

it('keeps running and waiting conversations visible ahead of the overflow', () => {
  const running = Array.from({ length: 5 }, (_, index) => summary({ id: `session-running-${index}`, updatedAt: index + 1, status: { type: 'active' } }))
  const waiting = summary({ id: 'session-waiting-for-approval', updatedAt: 1 })
  const finished = Array.from({ length: 5 }, (_, index) => summary({ id: `session-finished-${index}`, updatedAt: index + 10 }))
  const { container: tree, update } = treeWith([], [...finished, ...running, waiting])
  update({ approvals: [{ key: sessionKey(waiting.runtime, waiting.id), approval: {
    id: approvalId('pending-command'), sessionId: waiting.id, requestedAt: 1, type: 'command', command: 'echo ready', cwd: '/repo', actions: [], options: [],
  } }] })
  const visible = [...tree.querySelectorAll<HTMLElement>('[data-region="session-row"]')].map(row => row.dataset.sessionKey)
  expect(visible).toEqual(expect.arrayContaining([...running, waiting].map(row => sessionKey(row.runtime, row.id))))
  expect(visible).toHaveLength(6)
  expect([...tree.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Show more')?.title).toBe('5 more conversations')
})

it('windows a project after expanding past 50 rows', () => {
  const sessions = Array.from({ length: 70 }, (_, index) => summary({ id: `session-${index + 1}`, updatedAt: index + 1 }))
  const { container: tree } = treeWith([], sessions)
  const more = [...tree.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Show more')!
  act(() => more.click())
  expect(tree.querySelectorAll('[data-region="session-row"]').length).toBeLessThan(60)
  expect(tree.querySelector('[data-virtual-labels]')).not.toBeNull()
  expect([...tree.querySelectorAll('button')].some(button => button.textContent?.trim() === 'Show less')).toBe(true)
})

it('only mutates the row whose selected conversation slice changed', () => {
  const sessions = [summary({ id: 'changed' }), summary({ id: 'untouched' })]
  const { container: tree, update } = treeWith([], sessions)
  const changed = tree.querySelector<HTMLElement>('[data-region="session-row"] button')!
  const untouched = [...tree.querySelectorAll<HTMLElement>('[data-region="session-row"] button')][1]!
  const changedMutations: MutationRecord[] = []
  const untouchedMutations: MutationRecord[] = []
  const changedObserver = new MutationObserver((records) => changedMutations.push(...records))
  const untouchedObserver = new MutationObserver((records) => untouchedMutations.push(...records))
  changedObserver.observe(changed, { attributes: true, childList: true, characterData: true, subtree: true })
  untouchedObserver.observe(untouched, { attributes: true, childList: true, characterData: true, subtree: true })

  update({ activeSessionKey: sessionKey('codex', sessionId('changed')) })
  // The active row is selected and gains aria-current. The other row's DOM is
  // unchanged, proving the store event did not fan out through every row.
  return Promise.resolve().then(() => {
    expect(changed.getAttribute('aria-current')).toBe('page')
    expect(changedMutations.length).toBeGreaterThan(0)
    expect(untouchedMutations).toHaveLength(0)
    changedObserver.disconnect()
    untouchedObserver.disconnect()
  })
})

it('keeps the active session visible beyond the five-row preview', () => {
  const active = summary({ id: 'active', updatedAt: 1 })
  const sessions = [
    active,
    ...Array.from({ length: 10 }, (_, index) =>
      summary({ id: `session-${index + 1}`, updatedAt: index + 2 }),
    ),
  ]
  const { container: tree } = treeWith(
    [],
    sessions,
    [],
    {},
    { path: '/other', name: 'other', lastOpenedAt: 1 },
    sessionKey('codex', sessionId('active')),
  )

  const row = [...tree.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === 'active',
  )
  expect(row?.hasAttribute('data-active')).toBe(true)
})

it('reveals and scrolls an active session outside the five-row preview', () => {
  const scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  try {
    const active = summary({ id: 'active-far', updatedAt: 1 })
    const sessions = [
      ...Array.from({ length: 35 }, (_, index) => summary({ id: `session-${index + 1}`, updatedAt: index + 3 })),
      active,
    ]
    const { container: tree } = treeWith(
      [], sessions, [], {}, undefined,
      sessionKey('codex', sessionId('active-far')),
    )

    expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(5)
    expect(tree.querySelector('button[data-active]')?.textContent).toBe('active-far')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  } finally {
    scrollIntoView.mockRestore()
  }
})

it('scrolls the active session row into view', () => {
  const scrollIntoView = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {})
  try {
    const active = summary({ id: 'active', updatedAt: 1 })
    const sessions = [
      active,
      ...Array.from({ length: 5 }, (_, index) =>
        summary({ id: `session-${index + 1}`, updatedAt: index + 2 }),
      ),
    ]
    const { container: tree } = treeWith(
      [],
      sessions,
      [],
      {},
      undefined,
      sessionKey('codex', sessionId('active')),
    )

    expect(tree.querySelector('button[data-active]')?.textContent).toBe('active')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  } finally {
    scrollIntoView.mockRestore()
  }
})

const roomRow = (where: HTMLElement, name: string): HTMLButtonElement => {
  const row = where.querySelector<HTMLButtonElement>(`[data-slot="sidebar-menu-button"][aria-label="Room ${name}"]`)
  if (!row) throw new Error(`Missing Team row ${name}`)
  return row
}

const rowTitles = (where: HTMLElement): string[] =>
  [...where.querySelectorAll('button')]
    .map((one) => one.textContent?.trim() ?? '')
    .filter((text) => text.startsWith('session-'))

/** A trigger's Goal, as `snapshot.goals` holds it, for a room of the same id. */
const triggerGoalView = (board: TeamState, activity: GoalView['activity'] = 'working'): GoalView => ({
  goal: {
    id: board.id, root: '/repo', cwd: '/repo', sentence: board.name, state: 'open', revision: 1,
    checkout: 'shared', dependsOn: [], origin: { kind: 'trigger', trigger: 'triage-issue', event: 'e1' },
    createdAt: 1, updatedAt: 4, receipt: null,
  },
  activity, waitingOn: [], members: [], board, receipt: null, problem: null,
})

/** The Team header names the work; each folded Seat keeps its own conversation title. */
it('names waiting Teams by their Goal and retains attention on collapsed Teams', () => {
  const key1 = sessionKey('codex', sessionId('s1'))
  const key2 = sessionKey('codex', sessionId('s2'))
  const roomA = room({ id: 'g1', name: 'Issue #42, from trigger triage-issue', members: [key1] })
  const roomB = room({ id: 'g2', name: 'Issue #43, from trigger triage-issue', members: [key2] })
  const s1 = summary({ id: 's1', title: 'Triager' })
  const s2 = summary({ id: 's2', title: 'Triager' })
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    workspace: { path: '/repo', name: 'repo', lastOpenedAt: 1 },
    workspaces: [{ path: '/repo', name: 'repo', lastOpenedAt: 1 }],
    history: [s1, s2],
    sessions: new Map([[key1, s1], [key2, s2]]),
    teams: new Map([['g1', roomA], ['g2', roomB]]),
    goals: new Map([['g1', triggerGoalView(roomA, 'needs-you')], ['g2', triggerGoalView(roomB, 'needs-you')]]),
    approvals: [{ key: key1, approval: {} }, { key: key2, approval: {} }],
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))

  expect(container.querySelector('[data-tone="waiting"]')).toBeNull()
  for (const name of ['Issue #42', 'Issue #43']) {
    const row = roomRow(container, name)
    expect(row.textContent).toBe(name)
    expect(row.title).toContain('Needs you')
    expect(row.closest('[data-left-row]')?.querySelector('[aria-label="Needs you"]')).not.toBeNull()
    expect(row.querySelectorAll('[data-slot="chip"]')).toHaveLength(0)
    expect(row.querySelector('[class*="rowMeta"]')).toBeNull()
    expect(container.querySelector('[data-nested="true"]')).toBeNull()
  }
})


it('draws a trigger Goal’s subject on one line and names its activity on hover', async () => {
  const board = room({ id: 'g1', name: 'Issue #43, from trigger triage-issue', updatedAt: 4 })
  const triggerGoal = vi.fn(async () => ({
    goal: 'g1', trigger: 'triage-issue', source: 'issue' as const, label: 'from issue #43', url: null, budget: null, waits: [],
  }))
  const { container: tree } = treeWith([board], [], [], {}, undefined, null, new Map([['g1', triggerGoalView(board)]]), { triggerGoal })
  await act(async () => { await Promise.resolve() })

  const row = roomRow(tree, 'Issue #43')
  const head = row.querySelector('[data-slot="sidebar-menu-label"]')
  expect(head?.textContent).toBe('Issue #43')
  expect(row.querySelectorAll('[data-slot="chip"]')).toHaveLength(0)
  expect(row.closest('[data-left-row]')?.querySelector('[data-slot="spinner"]')).not.toBeNull()
  expect(row.title).toContain('Working')
  expect(row.querySelector('[class*="rowMeta"]')).toBeNull()
  expect(row.textContent).not.toContain('from issue')
  expect(row.textContent).not.toContain('triage-issue')
  // No second line competes with the name for the row's height.
  expect(row.querySelector('[class*="groupCount"], [class*="roomClaimed"]')).toBeNull()
  expect(triggerGoal).not.toHaveBeenCalled()
})

it('a collapsed Team keeps its own row beside loose conversations', () => {
  const { container: tree } = treeWith(
    [room({ id: 'r1', name: 'Checkout rewrite', members: [sessionKey('codex', sessionId('session-1'))] })],
    [summary({ id: 'session-1' }), summary({ id: 'session-2' })],
  )

  const row = roomRow(tree, 'Checkout rewrite')
  expect(row.textContent).toContain('Checkout rewrite')
  expect(row.getAttribute('data-slot')).toBe('sidebar-menu-button')
  expect(row.tagName).toBe('BUTTON')
  expect(tree.querySelector('[data-nested="true"]')).toBeNull()
  expect(rowTitles(tree)).toEqual(['session-2'])
})


it('shows Goal activity and keeps wrapped Goals on the Teams page', () => {
  const openBoard = room({ id: 'g1', name: 'Ship release', updatedAt: 4 })
  const wrappedBoard = room({ id: 'g2', name: 'Prepare release', updatedAt: 3 })
  const view = (board: TeamState, state: 'open' | 'wrapped', activity: GoalView['activity']): GoalView => ({
    goal: { id: board.id, root: '/repo', cwd: '/repo', sentence: board.name, state, revision: 1, checkout: 'shared', dependsOn: [], origin: { kind: 'person' }, createdAt: 1, updatedAt: board.updatedAt, receipt: state === 'wrapped' ? 'r1' : null },
    activity,
    waitingOn: [],
    members: [],
    board,
    receipt: null,
    problem: null,
  })
  const goals = new Map([
    ['g1', view(openBoard, 'open', 'needs-you')],
    ['g2', view(wrappedBoard, 'wrapped', null)],
  ])
  const { container: tree } = treeWith([openBoard, wrappedBoard], [], [], {}, undefined, null, goals)

  expect(roomRow(tree, 'Ship release').title).toContain('Needs you')
  expect(tree.textContent).not.toContain('Wrapped · 1')
  expect(tree.querySelector('[aria-label="Room Prepare release"]')).toBeNull()
})

it('keeps receipt conversations off the sidebar without live or legacy membership', () => {
  const board = room({ id: 'record-team', name: 'Read completed work' })
  const base = triggerGoalView(board)
  const view = { ...base, goal: { ...base.goal, state: 'wrapped' }, members: [], receipt: {
    seats: ['keeper', 'older', 'missing'],
    members: [
      { seat: 'keeper', agent: 'Keeper', seatLabel: 'Writer', session: { runtime: 'codex', sessionId: 'kept' } },
      { seat: 'older', agent: 'Reviewer', seatLabel: 'Reviewer' },
      { seat: 'missing', agent: 'Gamma', seatLabel: 'Reviewer' },
    ],
    answers: [{ seat: 'older', session: { runtime: 'codex', sessionId: 'older-answer' } }],
  } } as unknown as GoalView
  const { container: tree, store } = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, view]]))
  expect(tree.textContent).not.toContain('Wrapped')
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
  expect(store.openSession).not.toHaveBeenCalled()
})

/* A receipt can retain one conversation for several Seats; all remain off the sidebar after wrap. */
it('keeps repeated receipt Seats off the sidebar', () => {
  const board = room({ id: 'record-team', name: 'Read completed work' })
  const base = triggerGoalView(board)
  const view = { ...base, goal: { ...base.goal, state: 'wrapped' }, members: [], receipt: {
    seats: ['first', 'again'],
    members: [
      { seat: 'first', agent: 'Keeper', seatLabel: 'Writer', session: { runtime: 'codex', sessionId: 'kept' } },
      { seat: 'again', agent: 'Second', seatLabel: 'Reviewer', session: { runtime: 'codex', sessionId: 'kept' } },
    ],
    answers: [],
  } } as unknown as GoalView
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const { container: tree } = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, view]]))
    expect(tree.textContent).not.toContain('Wrapped')
    expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
    expect(errors.mock.calls.map(call => String(call[0])).filter(text => text.includes('same key'))).toEqual([])
  } finally { errors.mockRestore() }
})

/* Unlinked receipt Seats stay in the wrapped Team’s Agents list, outside the sidebar. */
it('keeps unlinked receipt Seats off the sidebar', () => {
  const board = room({ id: 'record-team', name: 'Read completed work' })
  const base = triggerGoalView(board)
  const view = { ...base, goal: { ...base.goal, state: 'wrapped' }, members: [], receipt: {
    seats: ['keeper', 'lost', 'lost-too'],
    members: [
      { seat: 'keeper', agent: 'Keeper', seatLabel: 'Writer', session: { runtime: 'codex', sessionId: 'kept' } },
      { seat: 'lost', agent: 'Gamma', seatLabel: 'Reviewer' },
      { seat: 'lost-too', agent: 'Delta', seatLabel: 'Reviewer' },
    ],
    answers: [],
  } } as unknown as GoalView
  const { container: tree } = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, view]]))
  expect(tree.textContent).not.toContain('Wrapped')
  expect(tree.querySelectorAll('[data-nested="true"]')).toHaveLength(0)
  expect(tree.textContent).not.toMatch(/Gamma|Delta|Keeper/)
})

it('a conversation in a Team stays out of loose rows', () => {
  // Two rows for one session — the room's copy and a loose copy — would make
  // the tree disagree with itself about how many conversations there are, and
  // leave no way to tell which of the two could be pinned or deleted.
  const { container: tree } = treeWith(
    [room({ id: 'r1', name: 'Checkout rewrite', members: [sessionKey('codex', sessionId('session-1'))] })],
    [summary({ id: 'session-1' }), summary({ id: 'session-2' })],
  )
  expect(rowTitles(tree).filter((title) => title === 'session-1')).toHaveLength(0)
  expect(rowTitles(tree)).toContain('session-2')
})

it('a Team starts folded independently of legacy project preferences', () => {
  const { container: tree, store } = treeWith([room({ id: 'r1', name: 'Checkout rewrite', members: [sessionKey('codex', sessionId('session-1'))] })], [summary({ id: 'session-1' })], [], { collapsed: ['r1'] })
  const opener = roomRow(tree, 'Checkout rewrite')
  expect(opener.getAttribute('aria-expanded')).toBe('false')
  expect(opener.closest('[data-left-row]')?.querySelector('[data-slot="sidebar-menu-action"]')?.getAttribute('aria-label')).toBe('Actions for Checkout rewrite')
  expect(tree.querySelector('[data-nested="true"]')).toBeNull()
  expect(store.openTeamRoom).not.toHaveBeenCalled()
})


it('the Team row answers Enter and Space exactly once', () => {
  const { container: tree, store } = treeWith([room({ id: 'r1', name: 'Checkout rewrite' })])
  const row = roomRow(tree, 'Checkout rewrite')
  expect([...tree.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')][0]!.tabIndex).toBe(0)
  expect(row.tabIndex).toBe(-1)

  // Enter and Space open the room, and Space does not also scroll the list.
  for (const key of ['Enter', ' ']) {
    const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => { row.dispatchEvent(press) })
    expect(press.defaultPrevented, key).toBe(true)
  }
  expect(store.openTeamRoom).toHaveBeenCalledTimes(2)
  expect(store.openTeamRoom).toHaveBeenLastCalledWith('r1')

  expect(row.querySelector('[aria-label^="Actions for"]')).toBeNull()
})

it('a Team ArrowRight preserves project disclosure and does not open the Team', () => {
  const { container: tree, store } = treeWith([room({ id: 'r1', name: 'Checkout rewrite' })])
  const row = roomRow(tree, 'Checkout rewrite')
  act(() => row.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
  expect(store.openTeamRoom).not.toHaveBeenCalled()
  expect(tree.querySelector('[aria-expanded="true"]')).not.toBeNull()
  act(() => row.click())
  expect(store.openTeamRoom).toHaveBeenCalledTimes(1)
})


it('the row itself opens the room', () => {
  const { container: tree, store } = treeWith([room({ id: 'r1', name: 'Checkout rewrite' })])
  act(() => roomRow(tree, 'Checkout rewrite').click())
  expect(store.openTeamRoom).toHaveBeenCalledWith('r1')
})

it('several rooms in one project are several rows', () => {
  const { container: tree } = treeWith([
    room({ id: 'r1', name: 'Checkout rewrite' }),
    room({ id: 'r2', name: 'Tax rounding' }),
  ])
  expect(roomRow(tree, 'Checkout rewrite')).toBeTruthy()
  expect(roomRow(tree, 'Tax rounding')).toBeTruthy()
})

it('orders rooms and loose conversations together by recency', () => {
  const { container: tree } = treeWith(
    [
      room({ id: 'r1', name: 'Zeta', updatedAt: 10 }),
      room({ id: 'r2', name: 'Alpha', updatedAt: 30 }),
    ],
    [summary({ id: 'Loose', updatedAt: 20 })],
  )

  const nested = tree.querySelector('[data-virtual-project="true"]')
  if (!nested) throw new Error('project rows did not render')
  const rows = [...nested.children].map((child) => {
    const roomRow = child.querySelector('[aria-label^="Room "]')
    if (roomRow) return roomRow.getAttribute('aria-label')
    return child.querySelector('button')?.textContent?.trim() ?? null
  })
  expect(rows).toEqual(['Room Alpha', 'Loose', 'Room Zeta'])
})

it('moves pinned conversations out of the project while leaving the room row', () => {
  const first = summary({ id: 'Pinned first', updatedAt: 10 })
  const second = summary({ id: 'Pinned second', updatedAt: 100 })
  const { container: tree } = treeWith(
    [room({ id: 'r1', name: 'Recent room', updatedAt: 50 })],
    [first, second],
    [],
    { pinnedSessions: [sessionKey('codex', second.id), sessionKey('codex', first.id)] },
  )

  const nested = tree.querySelector('[data-virtual-project="true"]')
  if (!nested) throw new Error('project rows did not render')
  const rows = [...nested.children].map((child) => {
    const roomRow = child.querySelector('[aria-label^="Room "]')
    if (roomRow) return roomRow.getAttribute('aria-label')
    return child.querySelector('button')?.textContent?.trim() ?? null
  })
  expect(rows).toEqual(['Room Recent room'])
})

it('a room in a project the tree was not already showing still gets a row', () => {
  /* A room is only ever drawn from inside a project group, and the groups are
     built from the *sessions* — so a room whose root no session in `history`
     resolved to had nowhere to be drawn and was dropped without a trace.
     Seen live: thirteen rooms in the store, one row in the tree, and the five
     for the folder being worked in were the missing ones while a room from
     another project stayed. The roots disagree for real reasons — a project
     no conversation has reached `history` from yet, a folder opened through a
     symlink, a parent folder standing in for the repository under it — and a
     room is a thing somebody made and named, so it is reached, not filtered. */
  const { container: tree } = treeWith([
    room({ id: 'r1', name: 'HarnessDesk' }),
    room({ id: 'r2', name: 'Checkout rewrite', root: '/checkout-api' }),
    room({ id: 'r3', name: 'Tax rounding', root: '/checkout-api' }),
  ])
  expect(roomRow(tree, 'HarnessDesk')).toBeTruthy()
  expect(roomRow(tree, 'Checkout rewrite')).toBeTruthy()
  expect(roomRow(tree, 'Tax rounding')).toBeTruthy()
  // The project it belongs to is named, rather than the rooms being orphaned
  // under whichever folder happened to have a row.
  expect(
    [...tree.querySelectorAll('button')].some((one) => one.textContent?.includes('checkout-api')),
  ).toBe(true)
})

/**
 * The workspace list keeps the folder at the spelling it was opened at
 * (never `realpath`'d), but its sessions are grouped by `repo.root`, which
 * git resolves through a link. A project opened at its own top through one —
 * macOS keeps its temporary folders behind `/var` → `/private/var` — used to
 * be homed at the raw spelling while its own sessions and rooms grouped under
 * the resolved one: the same folder, filed under two keys, showed up twice
 * in the sidebar, one of them empty (#898).
 */
it('a project opened through a symlink is one row, not two', () => {
  const real = '/private/var/folders/x/work/widgets'
  const link = '/var/folders/x/work/widgets'
  const { container: tree } = treeWith(
    [],
    [summary({ id: 'session-1', cwd: real, repo: { root: real, worktree: false } })],
    [],
    {},
    { path: link, name: 'widgets', lastOpenedAt: 1, repo: { root: real, worktree: false } },
  )
  const widgetsRows = [...tree.querySelectorAll('button')].filter(
    (one) => one.textContent?.includes('widgets'),
  )
  expect(widgetsRows).toHaveLength(1)
})

/**
 * A Goal started in that same project keeps the folder as it was opened —
 * the link's spelling, which is where its work is cut from — while the row
 * is homed at git's resolved one. Its room used to earn a second row of its
 * own under that spelling, filed with the projects you are not standing in:
 * the same folder twice, once open and once under "Other projects", and the
 * room missing from the row it belongs to.
 */
it('a room started in a project opened through a symlink is drawn in that project’s one row', () => {
  const real = '/private/var/folders/x/work/widgets'
  const link = '/var/folders/x/work/widgets'
  const { container: tree } = treeWith(
    [
      room({ id: 'goal-1', name: 'Fix the retry', root: link }),
      room({ id: 'other-1', name: 'Elsewhere', root: '/elsewhere' }),
      room({ id: 'other-2', name: 'Further', root: '/further' }),
    ],
    [summary({ id: 'session-1', cwd: real, repo: { root: real, worktree: false } })],
    [],
    { othersOpen: true },
    { path: link, name: 'widgets', lastOpenedAt: 1, repo: { root: real, worktree: false } },
  )
  const widgetsRows = [...tree.querySelectorAll('button')].filter((one) => one.textContent?.trim().startsWith('widgets'))
  expect(widgetsRows).toHaveLength(1)
  expect(tree.textContent).toContain('Fix the retry')
})

it('files a linked room under its resolved project when the folder is no longer open', () => {
  const real = '/private/var/folders/x/work/widgets'
  const link = '/var/folders/x/work/widgets'
  const { container: tree } = treeWith(
    [
      room({ id: 'goal-1', name: 'Fix the retry', root: link, realRoot: real }),
      room({ id: 'other-1', name: 'Elsewhere', root: '/elsewhere' }),
      room({ id: 'other-2', name: 'Further', root: '/further' }),
    ],
    [summary({ id: 'session-1', cwd: real, repo: { root: real, worktree: false } })],
    [],
    { othersOpen: true },
    { path: '/repo', name: 'repo', lastOpenedAt: 1 },
  )
  const widgetsRows = [...tree.querySelectorAll('button')].filter((one) => one.textContent?.trim().startsWith('widgets'))
  expect(widgetsRows).toHaveLength(1)
  expect(tree.textContent).toContain('Fix the retry')
})

it('keeps a Team visible without offering a new session at its unresolved recent folder', () => {
  const shortcut = '/work/shortcut'
  const view = treeWith([room({ id: 'saved', name: 'Review release notes', root: shortcut })])
  view.update({ workspace: null, workspaces: [{ path: shortcut, name: 'shortcut', lastOpenedAt: 1, requiresOpen: true }] })
  const folder = view.container.querySelector('[data-project-root="/work/shortcut"]')
  expect(folder).toBeTruthy()
  expect(folder?.querySelector('[aria-label^="New session in "]')).toBeNull()
})

it('shows one non-git project at its opened spelling and starts its session in the captured directory (#907)', () => {
  const real = '/private/var/folders/x/work/scratch'
  const link = '/var/folders/x/work/scratch'
  const startSessionIn = vi.fn()
  const { container: tree } = treeWith(
    [],
    [summary({ id: 'session-1', cwd: real, repo: null })],
    [],
    {},
    { path: link, name: 'scratch', lastOpenedAt: 1, realPath: real },
    null,
    new Map(),
    { startSessionIn },
  )
  const scratchRows = [...tree.querySelectorAll('button')].filter((one) => one.textContent?.includes('scratch'))
  expect(scratchRows).toHaveLength(1)
  const plus = tree.querySelector('[aria-label^="New session in "]')
  if (!plus) throw new Error('no "New session in" button on the folded row')
  act(() => (plus as HTMLElement).click())
  expect(scratchRows[0]!.getAttribute('title')).toContain(link)
  expect(startSessionIn).toHaveBeenCalledWith(real)
})

it('keeps the first live conversation at its opened alias in the existing non-git project row', () => {
  const link = '/tmp/demo-notes'
  const real = '/private/tmp/demo-notes'
  const startSessionIn = vi.fn()
  const opened = { path: link, realPath: real, name: 'demo-notes', lastOpenedAt: 1 }
  const view = treeWith([], [], [], { othersOpen: true }, opened, null, new Map(), { startSessionIn })
  const roots = () => [...view.container.querySelectorAll<HTMLElement>('[data-project-root]')].map(row => row.dataset.projectRoot)
  expect(roots()).toEqual([real])

  const conversation = summary({ id: 'notes', title: 'New conversation', cwd: link, repo: null })
  const key = sessionKey(conversation.runtime, conversation.id)
  view.update({ sessions: new Map([[key, conversation as Session]]), activeSessionKey: key })
  expect(roots()).toEqual([real])
  expect(view.container.textContent).not.toContain('No conversations yet')
  const row = view.container.querySelector<HTMLButtonElement>('[data-region="session-row"] button')!
  expect(row.getAttribute('aria-current')).toBe('page')
  act(() => row.click())
  expect(view.store.openSession).toHaveBeenCalledWith(conversation.id, { runtime: conversation.runtime, browsing: true })

  const saved = { ...conversation, title: 'Review the notes', cwd: real }
  view.update({ history: [saved], historyIdentity: [saved] })
  expect(roots()).toEqual([real])
  expect(view.container.querySelector('[data-region="session-row"]')?.textContent).toContain(saved.title)
  const plus = view.container.querySelector<HTMLButtonElement>('[aria-label="New session in demo-notes"]')!
  act(() => plus.click())
  expect(startSessionIn).toHaveBeenCalledExactlyOnceWith(real)

  const other = { path: '/projects/other', name: 'other', lastOpenedAt: 2 }
  view.update({ workspace: other, workspaces: [other, opened] })
  act(() => view.container.querySelector<HTMLButtonElement>('[aria-label="New session in demo-notes"]')!.click())
  expect(startSessionIn).toHaveBeenLastCalledWith(real)
})

it('keeps an open project menu when only the conversation’s original alias disappears', async () => {
  const link = '/shortcuts/desk', real = '/projects/alpha'
  const chosen = { path: link, realPath: real, name: 'desk', lastOpenedAt: 1 }
  const other = { path: '/other', name: 'other', lastOpenedAt: 2 }
  const chat = summary({ id: 'notes', cwd: link })
  const openTerminal = vi.fn(), archiveSessions = vi.fn(async () => true), forgetWorkspace = vi.fn()
  const missing = { ...chat, folderGone: true, availableProjectFolder: real }
  const readProjectSessions = vi.fn(async () => [missing])
  const view = treeWith([], [chat], [], { othersOpen: true }, other, null, new Map(), { openTerminal, archiveSessions, forgetWorkspace, readProjectSessions })
  view.update({ workspaces: [other, chosen], historyIdentity: [chat], health: { state: 'ready' } as AppSnapshot['health'] })
  const selector = `[data-project-root="${real}"]`
  const project = view.container.querySelector<HTMLElement>(selector)!
  act(() => project.querySelector('button')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const terminal = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Open terminal')!
  expect(terminal).toBeTruthy()
  view.update({ history: [missing], historyIdentity: [missing], foldersGone: new Map([[link, 'Folder no longer exists.']]) })
  expect(view.container.querySelector(selector)).toBe(project)
  expect(project.querySelector('[data-region="session-row"]')).toBeNull()
  expect(terminal.isConnected).toBe(true)
  await act(async () => terminal.click())
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith({ cwd: real })
  act(() => project.querySelector('button')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Remove project…')!
  await act(async () => remove.click())
  const confirm = document.querySelector<HTMLElement>('[aria-label="Remove project"]')!
  expect(confirm.textContent).toContain('1 conversation')
  await act(async () => [...confirm.querySelectorAll('button')].find(button => button.textContent === 'Remove')!.click())
  expect(archiveSessions).toHaveBeenCalledExactlyOnceWith([missing], expect.any(Function), { forgetting: true })
  expect(forgetWorkspace).toHaveBeenCalledExactlyOnceWith(link)
  // The history still identifies this project after the recent workspace rolls off.
  view.update({ workspaces: [other] })
  expect(view.container.querySelector(selector)).toBe(project)
  const gone = { ...chat, folderGone: true }
  view.update({ history: [gone], historyIdentity: [gone], workspaces: [other, chosen] })
  expect(view.container.querySelector(selector)).toBeNull()
})

it('uses the verified package for current project actions before and after its opened link disappears', async () => {
  const link = '/shortcuts/desk', real = '/projects/alpha/packages/desk'
  const project = '/projects/alpha'
  const chosen = { path: link, realPath: real, name: 'desk', lastOpenedAt: 1, repo: { root: project, worktree: false } }
  const chat = summary({ id: 'notes', cwd: link, repo: chosen.repo })
  const startSessionIn = vi.fn(), openTerminal = vi.fn()
  const view = treeWith([], [chat], [], {}, chosen, null, new Map(), { startSessionIn, openTerminal })
  view.update({ health: { state: 'ready' } as AppSnapshot['health'] })
  const row = view.container.querySelector<HTMLElement>(`[data-project-root="${project}"]`)!
  const plus = row.querySelector<HTMLButtonElement>('[aria-label^="New session in "]')!
  act(() => plus.click())
  expect(startSessionIn).toHaveBeenLastCalledWith(real)
  const missing = { ...chat, folderGone: true, availableProjectFolder: real }
  view.update({ history: [missing], historyIdentity: [missing], foldersGone: new Map([[link, 'Folder no longer exists.']]) })
  act(() => plus.click())
  expect(startSessionIn).toHaveBeenLastCalledWith(real)
  act(() => row.querySelector('button')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const terminal = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Open terminal')!
  await act(async () => terminal.click())
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith({ cwd: real })
})

it('keeps an empty project actionable after only its alias disappears and removes it when its physical directory disappears', async () => {
  const link = '/shortcuts/desk', real = '/projects/alpha/packages/desk', repo = '/projects/alpha'
  const chosen = { path: link, realPath: real, name: 'desk', lastOpenedAt: 1, repo: { root: repo, worktree: false } }
  const startSessionIn = vi.fn(), openTerminal = vi.fn()
  const view = treeWith([], [], [], {}, chosen, null, new Map(), { startSessionIn, openTerminal })
  view.update({ foldersGone: new Map([[link, 'Folder no longer exists.']]), health: { state: 'ready' } as AppSnapshot['health'] })
  const selector = `[data-project-root="${repo}"]`
  const row = view.container.querySelector<HTMLElement>(selector)!
  act(() => row.querySelector<HTMLButtonElement>('[aria-label^="New session in "]')!.click())
  expect(startSessionIn).toHaveBeenCalledExactlyOnceWith(real)
  act(() => row.querySelector('button')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const terminal = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === 'Open terminal')!
  await act(async () => terminal.click())
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith({ cwd: real })
  view.update({ unavailableWorkspaceFolder: real })
  expect(view.container.querySelector(selector)).toBeNull()
})

it.each([
  { link: '/shortcuts/desk', cwd: '/shortcuts/desk' },
  { link: '/shortcuts/desk', cwd: '/projects/alpha' },
  { link: '/projects/alpha/shortcut', cwd: '/projects/alpha/shortcut' },
  { link: '/shortcuts/worktrees/desk', cwd: '/shortcuts/worktrees/desk' },
])('targets the saved project when revisiting a link that may now lead elsewhere ($cwd)', async ({ link, cwd }) => {
  const real = '/projects/alpha'
  const opened = { path: link, realPath: real, name: 'desk', lastOpenedAt: 1 }
  const other = { path: '/projects/other', name: 'other', lastOpenedAt: 2 }
  const startSessionIn = vi.fn(), openWorkspace = vi.fn(), openTerminal = vi.fn()
  const view = treeWith([], [summary({ id: 'notes', cwd, repo: null })], [], { othersOpen: true }, opened, null,
    new Map(), { startSessionIn, openWorkspace, openTerminal })
  view.update({ workspace: other, workspaces: [other, opened], health: { state: 'ready' } as AppSnapshot['health'] })
  const project = view.container.querySelector<HTMLElement>(`[data-project-root="${real}"]`)!
  expect(project?.textContent).toContain('notes')
  act(() => project.querySelector<HTMLButtonElement>('[aria-label="New session in alpha"]')!.click())
  const heading = project.querySelector<HTMLButtonElement>('button[data-draggable]')!
  for (const label of ['Open terminal', 'Open workspace']) {
    act(() => heading.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.querySelector('[data-menu-label]')?.textContent === label)!
    await act(async () => action.click())
  }
  expect(startSessionIn).toHaveBeenCalledExactlyOnceWith(real)
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith({ cwd: real })
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith(real, { chosen: true })
})

it('two rooms of one name in a project outside the tree are two rows', () => {
  /* The five that went missing shared a name, so a single key collapsing them
     would have looked like the same defect. It is the id that keys the row —
     both are drawn, and both are reachable. */
  const { container: tree, store } = treeWith([
    room({ id: 'r1', name: 'Checkout rewrite', root: '/checkout-api' }),
    room({ id: 'r2', name: 'Checkout rewrite', root: '/checkout-api' }),
  ])
  const rows = [...tree.querySelectorAll('button[aria-label^="Room "]')].filter(
    (one) => one.getAttribute('aria-label') === 'Room Checkout rewrite',
  )
  expect(rows).toHaveLength(2)
  act(() => (rows[1] as HTMLElement).click())
  expect(store.openTeamRoom).toHaveBeenCalledWith('r2')
})

/** One per project row: the + button carries the project's name. */
const projectRows = (where: HTMLElement): string[] =>
  [...where.querySelectorAll('[aria-label^="New session in "]')].map(
    (one) => one.getAttribute('aria-label')?.replace('New session in ', '') ?? '',
  )

it('a room in a project the tree is already showing does not add a second row', () => {
  // The guard the two tests above lean on: the loop must be a no-op for the
  // ordinary case. Without it every project with a room would draw twice, and
  // a test that only ever asks about *absent* projects would not notice.
  const { container: tree } = treeWith(
    [room({ id: 'r1', name: 'Checkout rewrite' })],
    [summary({ id: 'session-1' })],
  )
  expect(projectRows(tree)).toEqual(['repo'])
  expect(roomRow(tree, 'Checkout rewrite')).toBeTruthy()
})

it('a Team-only project reveals its matching Seat under an agent filter', () => {
  /* The member lookup used to be starved rather than filtered: it consulted
     the live session map only while no filter was set, which was the right
     rule by accident and only for as long as the room's own project carried
     its members. A project the tree draws *for the room's sake* has no
     sessions, so every member resolved to nothing and a full room read "No
     agents in here yet" under a filter its members matched. */
  const codex = summary({ id: 'session-1', runtime: runtimeId('codex'), cwd: '/checkout-api' })
  const claude = summary({ id: 'session-2', runtime: runtimeId('claude-code'), cwd: '/checkout-api' })
  const both = room({
    id: 'r1',
    name: 'Checkout rewrite',
    root: '/checkout-api',
    members: [
      sessionKey(runtimeId('codex'), sessionId('session-1')),
      sessionKey(runtimeId('claude-code'), sessionId('session-2')),
    ],
  })
  // No history at all, so this project is in the tree only because the room is.
  const { container: tree } = treeWith([both], [], [codex, claude], { agent: runtimeId('codex') })
  expect(roomRow(tree, 'Checkout rewrite')).toBeTruthy()
  expect(tree.querySelector('[data-nested="true"]')).not.toBeNull()
  expect(tree.querySelectorAll('[data-region="seat-row"]')).toHaveLength(1)
  expect(rowTitles(tree)).toEqual([])
  expect(teamSeats(undefined, both, null).map(one => String(one.key))).toEqual(both.members)
})


it('a room-only project waits inside "Other projects" like any project you have not opened', () => {
  /* Where the extra folder ends up, said out loud. A pushed row is never the
     current one — the fallback above would have made that row already — and
     never pinned, so past two projects it folds away like every other project
     you are not standing in. Reachable, and not pretending to be where you
     are working. */
  const rooms = [room({ id: 'r1', name: 'Checkout rewrite', root: '/checkout-api' })]
  const elsewhere = [summary({ id: 'session-1' }), summary({ id: 'session-2', cwd: '/tax' })]
  const shut = treeWith(rooms, elsewhere)
  expect(projectRows(shut.container)).toEqual(['repo'])
  expect(() => roomRow(shut.container, 'Checkout rewrite')).toThrow()
  expect(shut.container.textContent).toContain('Other projects')

  const open = treeWith(rooms, elsewhere, [], { othersOpen: true })
  expect(projectRows(open.container)).toContain('checkout-api')
  expect(roomRow(open.container, 'Checkout rewrite')).toBeTruthy()
})

it('a room keyed at the repository belongs to the row homed at the subfolder you have open', () => {
  /* The seam between two deliberate rules, which nothing owned a test for.
     `homeOf` homes a project at the subfolder you have open — `projects.test.ts`
     pins that — while `Team.createRoom` overwrites whatever root it is handed
     with the *repository*. So opening `<repo>/packages/ui` and making a room
     there gives a room rooted at `<repo>` and a row homed at `packages/ui`.
     Compared as strings that drew the project twice: one folder holding the
     conversations, a second holding the room. */
  const sub = '/repo/packages/ui'
  const open = { path: sub, name: 'ui', lastOpenedAt: 1, repo: { root: '/repo', worktree: false } }
  const here = summary({ id: 'session-1', cwd: sub, repo: { root: '/repo', worktree: false } })
  const made = room({ id: 'r1', name: 'Checkout rewrite', root: '/repo' })

  const { container: tree } = treeWith([made], [here], [], {}, open)
  expect(projectRows(tree)).toEqual(['ui'])
  expect(roomRow(tree, 'Checkout rewrite')).toBeTruthy()
})

/**
 * A navigation tree never renders an empty-state sentence (taste survey G9):
 * several freshly opened Goals, none seated yet, used to repeat "No agents in
 * here yet — open it to add one." under every one of them, one Goal already
 * reading "Working" at the same time. The row's own trailing count already
 * says 0, which is what a tree shows for empty — nothing more.
 */
it('keeps an empty room quiet without a zero or empty-state sentence', () => {
  const { container: tree } = treeWith([room({ id: 'r1', name: 'Checkout rewrite' })])
  const row = roomRow(tree, 'Checkout rewrite')
  expect(row.parentElement?.textContent).not.toContain('No agents in here yet')
  expect(row.parentElement?.querySelector('[data-left-mark]')).toBeNull()
  expect(row.parentElement?.textContent).not.toContain('0')
})

it('keeps a live-only member owned by its Team before history catches up', () => {
  /* Adding an agent from the room's own rail put it in the roster while the
     tree said "No agents in here yet" directly beneath it — a conversation
     reaches `sessions` a beat before it reaches `history`, and the room was
     drawn from `history` alone. */
  const fresh = summary({ id: 'session-9', title: 'Untitled session' })
  const { container: tree } = treeWith(
    [room({ id: 'r1', name: 'Checkout rewrite', members: [sessionKey('codex', sessionId('session-9'))] })],
    [],
    [fresh],
  )
  expect(roomRow(tree, 'Checkout rewrite')).toBeTruthy()
  expect(tree.querySelector('[data-nested="true"]')).toBeNull()
  expect(tree.textContent).not.toContain('Untitled session')
})


it('a filtered list does not smuggle a member back in through the live map', () => {
  // The filter applies to every other row; a room that ignored it would list
  // the conversation the person had just narrowed away.
  const fresh = summary({ id: 'session-9', runtime: runtimeId('cursor'), title: 'Filtered away' })
  const { container: tree } = treeWith(
    [room({ id: 'r1', name: 'Checkout rewrite', members: [sessionKey('cursor', sessionId('session-9'))] })],
    // One conversation that survives the filter, so the project has a row for
    // the room to sit under at all.
    [summary({ id: 'session-1' })],
    [fresh],
    { agent: runtimeId('codex') },
  )
  expect(roomRow(tree, 'Checkout rewrite')).toBeTruthy()
  expect(tree.textContent).not.toContain('Filtered away')
  expect(tree.querySelector('[data-nested="true"]')).toBeNull()
})


it('a room reserves its trailing badge for messages and explains other counts on hover', () => {
  const { container: tree } = treeWith([
    room({ id: 'r1', name: 'Checkout rewrite', intents: [{ state: 'claimed' }, { state: 'open' }], channel: [{ kind: 'message', state: 'held' }] }),
  ])
  const row = roomRow(tree, 'Checkout rewrite')
  expect(row.title).toContain('1 claimed job')
  const badge = row.closest('[data-left-row]')?.querySelector('[data-left-mark]')
  expect(badge).toBeNull()
  expect(row.title).toContain('1 held message')
})

it('a filtered Team row never presents member counts as an unfiltered total', () => {
  /* `members` is resolved against what the tree is showing, so under an agent
     filter it is a subset. Stating it as "N conversations in this room" told
     the reader the room was smaller than it is — all three reviewers of
     PR #51 caught it independently. */
  const codex = summary({ id: 's1', runtime: runtimeId('codex') })
  const claude = summary({ id: 's2', runtime: runtimeId('claude-code') })
  const both = room({ id: 'r1', name: 'Checkout rewrite', members: [
    sessionKey(runtimeId('codex'), sessionId('s1')),
    sessionKey(runtimeId('claude-code'), sessionId('s2')),
  ] })

  const plain = treeWith([both], [codex, claude])
  expect(roomRow(plain.container, 'Checkout rewrite').textContent).toBe('Checkout rewrite')
  expect(plain.container.querySelector('[data-nested="true"]')).toBeNull()
  const filtered = treeWith([both], [codex], [], { agent: runtimeId('codex') })
  expect(roomRow(filtered.container, 'Checkout rewrite').textContent).toBe('Checkout rewrite')
  expect(teamSeats(undefined, both, null).map(one => String(one.key))).toHaveLength(2)
})


it('no board readout stands over the whole tree', () => {
  // The old line said "Room · 2 open · 1 claimed" above every project while
  // describing one of them. Counts belong on the room's own row and inside it.
  const { container: tree } = treeWith([
    room({ id: 'r1', name: 'Checkout rewrite' }),
    room({ id: 'r2', name: 'Tax rounding', root: '/other' }),
  ])
  expect(tree.textContent).not.toContain('claimed')
})

/*
 * The name the person just gave a conversation shows before the history list
 * has caught up. A rename patches the open session at once and re-reads the
 * history after it; 138 renames in a row left the sidebar reading "Untitled
 * session" down the whole list for the better part of a minute while the
 * room's rail — which reads the live sessions — already had every name.
 */
it('a row shows the live session\'s title before the history list has it', () => {
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: { deleteHistory: 'trash' },
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const id = sessionId('renamed')
  const key = sessionKey(runtime.id, id)
  const summary = {
    id,
    runtime: runtime.id,
    title: null,
    preview: null,
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 2,
    archived: false,
  } as unknown as SessionSummary
  const live = { id, runtime: runtime.id, title: '/about', turns: [], status: { type: 'idle' }, cwd: '/repo' } as unknown as Session
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    history: [summary],
    sessions: new Map([[key, live]]),
  } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })
  expect(container.textContent).toContain('/about')
  expect(container.textContent).not.toContain('Untitled session')
})

it('keeps an indexed rename when a live session refresh returns the runtime title', () => {
  const row = summary({ id: 'renamed', title: 'Chosen conversation name' })
  const key = sessionKey(row.runtime, row.id)
  let snapshot = {
    ...emptySnapshot(), status: 'open', history: [row],
    sessions: new Map([[key, { ...row, title: row.title, turns: [] }]]),
  } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => snapshot,
  } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  const labels = () => [...container.querySelectorAll('[data-slot="sidebar-menu-label"]')].map(node => node.textContent)
  expect(labels()).toContain('Chosen conversation name')

  // Opening the conversation or resuming its runtime can return the agent's
  // original metadata while the index still holds the person's chosen name.
  act(() => {
    snapshot = { ...snapshot, sessions: new Map([[key, { ...row, title: 'Stale runtime title', turns: [] } as unknown as Session]]) }
    for (const listener of listeners) listener()
  })
  expect(labels()).toContain('Chosen conversation name')
  expect(labels()).not.toContain('Stale runtime title')
})

it('gives a conversation open in this window a row even when its agent lists no history', () => {
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const key = sessionKey(runtimeId('agent'), sessionId('live-1'))
  const live = {
    id: 'live-1',
    runtime: 'agent',
    title: null,
    preview: null,
    cwd: '/repo/.claude/worktrees/fix-107',
    status: { type: 'active' },
    createdAt: 1,
    updatedAt: 2,
    turns: [
      {
        id: 'turn-1',
        items: [{ type: 'userMessage', content: [{ type: 'text', text: 'Fix the countdown roll-over' }] }],
      },
    ],
    itemsLoaded: true,
  } as unknown as Session
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    activeSessionKey: key,
    runtimes: [runtime],
    // The agent lists nothing: no `session/list`, so the history is empty.
    history: [],
    sessions: new Map([[key, live]]),
    // The checkout is open, which is what lets a worktree path name it: a
    // guess read off a path may name a project, never invent one.
    workspaces: [{ path: '/repo' }],
  } as unknown as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })

  const row = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.includes('Fix the countdown roll-over'),
  )
  expect(row, 'the open conversation has a row, named by its first ask').toBeDefined()
  expect(row?.hasAttribute('data-active')).toBe(true)
  // A worktree conversation is filed under the checkout it belongs to.
  expect(container.textContent).toContain('repo')
})

it('names a live row after the person’s first ask as soon as it is typed', () => {
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const key = sessionKey(runtimeId('agent'), sessionId('live-2'))
  const empty = {
    id: 'live-2',
    runtime: 'agent',
    title: null,
    preview: null,
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
    itemsLoaded: true,
  } as unknown as Session
  // The same conversation once the first message went out: the status is
  // back to idle — nothing but the transcript differs from the empty one.
  const asked = {
    ...empty,
    turns: [
      {
        id: 'turn-1',
        items: [
          {
            type: 'userMessage',
            content: [{ type: 'text', text: 'Rename the branch\n\n<context source="HarnessDesk">\nsign it\n</context>' }],
          },
        ],
      },
    ],
  } as unknown as Session
  let snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    activeSessionKey: key,
    runtimes: [runtime],
    history: [],
    sessions: new Map([[key, empty]]),
    workspaces: [{ path: '/repo' }],
  } as unknown as AppSnapshot
  const listeners = new Set<() => void>()
  const store = {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })
  const rows = () => [...container.querySelectorAll('button[data-active]')].map((row) => row.textContent ?? '')
  expect(rows()[0]).toContain('Untitled session')

  act(() => {
    snapshot = { ...snapshot, sessions: new Map([[key, asked]]) } as unknown as AppSnapshot
    for (const listener of listeners) listener()
  })
  expect(rows()[0]).toContain('Rename the branch')
  expect(rows()[0]).not.toContain('sign it')
})

it('uses the first ask while the history row still has no title or preview', () => {
  const key = sessionKey('codex', sessionId('sent-task'))
  const firstAsk = 'List the storefront files and tell me where the product cards are implemented.'
  const indexed = summary({ id: 'sent-task', title: null, preview: null })
  const live = {
    ...indexed,
    status: { type: 'active' }, updatedAt: 2,
    turns: [{ id: 'turn-1', items: [{ type: 'userMessage', content: [{ type: 'text', text: firstAsk }] }] }],
  } as unknown as SessionSummary
  const { container: tree } = treeWith([], [indexed], [live], {}, undefined, key)

  const row = tree.querySelector<HTMLButtonElement>('button[data-active]')
  // The row says a short name; the whole of what was asked is on its hover.
  expect(row?.textContent).toContain('List the storefront files')
  expect(row?.textContent).not.toContain('product cards')
  expect(row?.title.split('\n')[0]).toContain(firstAsk)
  expect(row?.textContent).not.toContain('Untitled session')
})

it('says nothing but its name on the hover of a chat somebody named', () => {
  const named = summary({ id: 'named', title: 'Storefront map', preview: 'List the storefront files and tell me where the product cards are implemented.' })
  const { container: tree } = treeWith([], [named], [])
  const row = [...tree.querySelectorAll<HTMLElement>('button[title]')].find(one => one.textContent?.includes('Storefront map'))
  expect(row?.title).toContain('Storefront map')
  expect(row?.title).not.toContain('product cards')
})

it('reads the ask past the context blocks the composer puts before it', () => {
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const key = sessionKey(runtimeId('agent'), sessionId('live-3'))
  // What the composer sends with a chip attached: the context in a text
  // block of its own, then the typed words in another.
  const live = {
    id: 'live-3',
    runtime: 'agent',
    title: null,
    preview: null,
    cwd: '/repo',
    status: { type: 'active' },
    createdAt: 1,
    updatedAt: 2,
    turns: [
      {
        id: 'turn-1',
        items: [
          {
            type: 'userMessage',
            content: [
              { type: 'text', text: wrapContext('Page', 'the page it was looking at') },
              { type: 'text', text: 'Make the header sticky' },
            ],
          },
        ],
      },
    ],
    itemsLoaded: true,
  } as unknown as Session
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    activeSessionKey: key,
    runtimes: [runtime],
    history: [],
    sessions: new Map([[key, live]]),
    workspaces: [{ path: '/repo' }],
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })
  const row = container.querySelector('button[data-active]')
  expect(row?.textContent).toContain('Make the header sticky')
  expect(row?.textContent).not.toContain('Untitled session')
  expect(row?.textContent).not.toContain('the page it was looking at')
})

/**
 * The mark that says so before the click.
 *
 * A deleted worktree takes every conversation that ran in it, so one refusal
 * is enough to know about all of them — which is the case this came from: a
 * review room's three members in one worktree (#127). The mark is a glyph on
 * the same right rail as the worktree one, in the same ink, because both are
 * facts about *where* a row ran.
 */
it('marks a row whose folder is gone, and leaves the others unmarked', () => {
  // A conversation in a folder that is gone is not listed under a project;
  // the rows that still show it — a search is asking for it, a person pinned
  // it — are the ones that wear the mark, which is what this holds.

  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const summary = (id: string, title: string, cwd: string): SessionSummary =>
    ({
      id,
      runtime: runtime.id,
      title,
      preview: null,
      cwd,
      status: { type: 'idle' },
      createdAt: 1,
      updatedAt: 2,
      archived: false,
    }) as unknown as SessionSummary
  const said = 'Agent cannot open this conversation: its folder no longer exists (/repo/gone).'
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    history: [
      summary('s-gone', 'Ran in the worktree', '/repo/gone'),
      summary('s-here', 'Ran in the checkout', '/repo'),
    ],
    foldersGone: new Map([['/repo/gone', said]]),
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} searching />
      </StoreProvider>,
    )
  })

  const marks = [...container.querySelectorAll('[role="img"]')].filter((one) =>
    one.getAttribute('aria-label')?.includes('folder no longer exists'),
  )
  expect(marks).toHaveLength(1)
  // The refusal is the hover line, so the row answers "why" without a click.
  expect(marks[0]?.getAttribute('title')).toContain('folder no longer exists')
})

it('shows the folder-gone mark before any click with the listing-sourced sentence', () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const summary = (id: string, title: string, cwd: string): SessionSummary =>
    ({
      id,
      runtime: runtime.id,
      title,
      preview: null,
      cwd,
      status: { type: 'idle' },
      createdAt: 1,
      updatedAt: 2,
      archived: false,
    }) as unknown as SessionSummary
  const listingSaid = "This conversation's folder no longer exists (/repo/gone)."
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    runtimes: [runtime],
    history: [
      summary('s-gone', 'Ran in the worktree', '/repo/gone'),
      summary('s-here', 'Ran in the checkout', '/repo'),
    ],
    foldersGone: new Map([['/repo/gone', listingSaid]]),
  } as AppSnapshot
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} searching />
      </StoreProvider>,
    )
  })

  const marks = [...container.querySelectorAll('[role="img"]')].filter((one) =>
    one.getAttribute('aria-label')?.includes('folder no longer exists'),
  )
  expect(marks).toHaveLength(1)
  expect(marks[0]?.getAttribute('title')).toContain("This conversation's folder no longer exists (/repo/gone).")
})

it('renames an inactive session without opening it or changing active session (#388)', async () => {
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const summaryA = {
    id: 'session-a',
    runtime: runtime.id,
    title: 'Active Conversation',
    preview: null,
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 2,
    archived: false,
  } as unknown as SessionSummary
  const summaryB = {
    id: 'session-b',
    runtime: runtime.id,
    title: 'Inactive Conversation',
    preview: null,
    cwd: '/repo',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 2,
    archived: false,
  } as unknown as SessionSummary

  const keyA = sessionKey(runtime.id, summaryA.id)
  const keyB = sessionKey(runtime.id, summaryB.id)

  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    activeSessionKey: keyA,
    runtimes: [runtime],
    history: [summaryA, summaryB],
  } as AppSnapshot

  const openSession = vi.fn()
  const renameSession = vi.fn()
  const store = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    openSession,
    renameSession,
  } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })

  // Find the menu button for session B
  const menuButtons = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
  expect(menuButtons.length).toBeGreaterThanOrEqual(2)
  const menuB = menuButtons.find((btn) => btn.getAttribute('aria-label')?.includes('Inactive Conversation'))
  expect(menuB).toBeDefined()

  act(() => {
    menuB!.click()
  })

  const menu = document.querySelector('[role="menu"]')!
  expect(menu.closest('[data-popup-kind]')?.getAttribute('data-menu-icons')).toBe('all')
  expect([...menu.querySelectorAll<HTMLElement>('[data-menu-row]')].every(item => item.querySelector('[data-menu-icon]'))).toBe(true)
  expect([...menu.querySelectorAll<HTMLElement>(':scope > [role="menuitem"]')]
    .map((item) => item.querySelector('[data-menu-label]')?.textContent?.trim()))
    .toEqual(['Rename', 'Pin', 'Open on the right', 'Branch from here', 'Copy title', 'Archive', 'Remove from HarnessDesk', 'Delete everywhere…'])
  expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(3)
  // The bin belongs to the deletion alone; Remove leaves the agent's copy and must not look like it.
  expect([...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .filter(item => item.querySelector('[data-menu-icon] .lucide-trash-2'))
    .map(item => item.querySelector('[data-menu-label]')?.textContent?.trim())).toEqual(['Delete everywhere…'])
  const branchOption = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((item) => item.textContent?.includes('Branch from here'))!
  expect(branchOption.getAttribute('title')).toBe('This agent cannot branch a conversation, so Branch from here starts a new one that carries the full transcript.')
  expect(branchOption.querySelector('[data-menu-hint]')).toBeNull()
  const deleteOption = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find((item) => item.textContent?.includes('Delete everywhere…'))!
  expect(deleteOption.getAttribute('aria-disabled')).toBe('true')
  expect(deleteOption.hasAttribute('data-danger')).toBe(true)
  expect(deleteOption.querySelector('[data-menu-icon]')).not.toBeNull()
  expect(deleteOption.getAttribute('title')).toBe('Agent doesn’t support deletion.')
  expect(deleteOption.querySelector('[data-menu-hint]')?.textContent).toBe('Agent doesn’t support deletion.')

  // Click Rename in context menu
  const renameOption = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes('Rename'),
  )
  expect(renameOption).toBeDefined()


  act(() => {
    renameOption!.click()
  })

  // An input should appear for renaming
  const input = container.querySelector<HTMLInputElement>('input')
  expect(input).toBeDefined()
  expect(input?.value).toBe('Inactive Conversation')
  // Typing replaces the title rather than appending to it (#2352).
  expect([input?.selectionStart, input?.selectionEnd]).toEqual([0, 'Inactive Conversation'.length])
  // It stands in for the row: the row's own box, at the height the row had.
  expect(input?.dataset.size).toBe('row')
  expect(input?.closest('[data-left-rename]')).not.toBeNull()
  expect(input?.style.minHeight).toBe('')

  // Change input and press Enter
  act(() => {
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value',
    )!.set!
    nativeInputValueSetter.call(input, 'Renamed Conversation')
    input!.dispatchEvent(new Event('input', { bubbles: true }))
    input!.dispatchEvent(new Event('change', { bubbles: true }))
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })

  // Must not open session B
  expect(openSession).not.toHaveBeenCalled()
  // Must call renameSession with the title and keyB
  expect(renameSession).toHaveBeenCalledWith('Renamed Conversation', keyB)
})

it('starts Rename with the name the row shows, selected, even when that name is the first message', () => {
  const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
  const untitled = {
    id: 'session-u', runtime: runtime.id, title: null, preview: 'In one sentence, what is this project?',
    cwd: '/repo', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, archived: false,
  } as unknown as SessionSummary
  const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id, runtimes: [runtime], history: [untitled] } as AppSnapshot
  const renameSession = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openSession: vi.fn(), renameSession } as unknown as AppStore
  act(() => { root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>) })

  const shown = 'In one sentence, what is this project?'
  const actions = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
    .find(button => button.getAttribute('aria-label') === `Actions for ${shown}`)
  expect(actions).toBeDefined()
  act(() => actions!.click())
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Rename'))!
  act(() => rename.click())

  const input = container.querySelector<HTMLInputElement>('[data-left-rename] input')!
  expect(input.value).toBe(shown)
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, shown.length])

  // Confirmed as offered, nothing is renamed: the row keeps following its first message.
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(renameSession).not.toHaveBeenCalled()
})

it('starts Rename with the shown name where an agent lists the chat by the message itself', () => {
  const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
  const asked = 'can you please fix the footer?'
  const row = { id: 'session-m', runtime: runtime.id, title: asked, preview: asked, cwd: '/repo', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, archived: false } as unknown as SessionSummary
  const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id, runtimes: [runtime], history: [row] } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openSession: vi.fn(), renameSession: vi.fn() } as unknown as AppStore
  act(() => { root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>) })
  act(() => [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(button => button.getAttribute('aria-label') === 'Actions for Fix the footer')!.click())
  act(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Rename'))!.click())
  expect(container.querySelector<HTMLInputElement>('[data-left-rename] input')!.value).toBe('Fix the footer')
})

it('shows a name the person gave however it begins, in the row and in Rename, and reads a host that says nothing of it as before', () => {
  const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
  const preview = 'Release note for 2.14', title = 'Release note for 2.14 with every fix since the last one and the names of those who helped'
  for (const [named, shown] of [[true, title], [undefined, preview]] as const) {
    const row = { id: 'session-g', runtime: runtime.id, title, preview, ...(named ? { named } : {}), cwd: '/repo', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, archived: false } as unknown as SessionSummary
    const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id, runtimes: [runtime], history: [row] } as AppSnapshot
    const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openSession: vi.fn(), renameSession: vi.fn() } as unknown as AppStore
    act(() => { root.render(<StoreProvider key={shown} store={store}><SessionTree now={3} /></StoreProvider>) })
    act(() => [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(button => button.getAttribute('aria-label') === `Actions for ${shown}`)!.click())
    act(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Rename'))!.click())
    expect(container.querySelector<HTMLInputElement>('[data-left-rename] input')!.value).toBe(shown)
  }
})

it('starts Rename on a numbered row with the name alone, never its (2)', () => {
  const runtime = { id: 'agent', name: 'Agent', capabilities: {}, presentation: { name: 'Agent' } } as unknown as RuntimeInfo
  const asked = (id: string, createdAt: number) => ({
    id, runtime: runtime.id, title: null, preview: 'Sleep 20 seconds test',
    cwd: '/repo', status: { type: 'idle' }, createdAt, updatedAt: createdAt, archived: false,
  } as unknown as SessionSummary)
  const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: runtime.id, runtimes: [runtime], history: [asked('session-a', 1), asked('session-b', 2)] } as AppSnapshot
  const renameSession = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, openSession: vi.fn(), renameSession } as unknown as AppStore
  act(() => { root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>) })

  const actions = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')]
    .find(button => button.getAttribute('aria-label') === 'Actions for Sleep 20 seconds test (2)')
  expect(actions).toBeDefined()
  act(() => actions!.click())
  act(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Rename'))!.click())
  const input = container.querySelector<HTMLInputElement>('[data-left-rename] input')!
  expect(input.value).toBe('Sleep 20 seconds test')
  // Left as offered, nothing is renamed, and the number never becomes part of a name.
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(renameSession).not.toHaveBeenCalled()
})

it('keeps a pinned gone-folder row’s worktree and Needs you marks without duplicate activity', () => {
  const one = summary({ id: 'four-marks', cwd: '/repo/gone', repo: { root: '/repo', worktree: true }, git: { branch: 'fix/rail' }, status: { type: 'active' } })
  const { update } = treeWith([], [one], [one], { pinnedSessions: [String(sessionKey(one.runtime, one.id))] })
  update({
    foldersGone: new Map([[one.cwd, 'The folder no longer exists.']]),
    approvals: [{ key: sessionKey(one.runtime, one.id), approval: {
      id: approvalId('rail-approval'), sessionId: one.id, type: 'command', requestedAt: 1,
      command: 'pwd', cwd: one.cwd, actions: [], options: [],
    } }],
  })
  const row = container.querySelector('[data-region="session-row"] [data-left-row]')!
  expect(row.querySelectorAll('[data-left-mark]')).toHaveLength(1)
  expect(row.querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Waiting for your approval')
  expect(row.querySelector('[data-slot="spinner"]')).toBeNull()
  const facts = row.querySelector('button')!.title
  expect(facts).toContain('Worktree')
  expect(facts).toContain('The folder no longer exists.')
  expect(facts).toContain('The transcript can be read; nothing more can be sent.')
  expect(facts).toContain('Waiting for your approval')
})


/* Right after a start no Run has been read, and an open Team's activity reads "working" until it is ready to wrap: a
   stopped Team turned the ring until its page was opened (#2906). The desk's stage already knows. */
it.each([
  ['stopped', 'you-blocked', 'stopped', false],
  ['open with nothing going', 'idle', 'idle', false],
  ['working', 'working', 'running', true],
  ['about to start', 'queued', 'start-queued', true],
  ['from a desk that sends no stage', undefined, undefined, true],
] as const)('a Team that is %s shows work only when the desk says it is going, before its Run is read', (_what, stage, stageReason, working) => {
  const seat = summary({ id: 'session-held' })
  const board = room({ id: 'goal-after-start', name: 'Check the rail', members: stage === 'you-blocked' ? [sessionKey('codex', seat.id)] : [],
    // An ended Run keeps the card its Seat was holding.
    ...(stage === 'you-blocked' ? { intents: [{ id: 1, title: 'Write the change', state: 'claimed', createdAt: 1, updatedAt: 2, files: [], dependsOn: [], role: null, detail: null,
      outcome: null, note: null, handoff: null, blockedBy: null, blockedReason: null, claim: { runtime: 'codex', sessionId: seat.id, at: 2 } }] } : {}) } as never)
  const { container: tree } = treeWith([board], [seat], [], {}, undefined, null,
    new Map([[board.id, { ...triggerGoalView(board, 'working'), ...(stage ? { stage, stageReason } : {}) } as never]]))
  const row = roomRow(tree, board.name)
  expect(row.title.includes('Working')).toBe(working)
  expect(row.closest('[data-left-row]')?.querySelector('[data-slot="spinner"]') !== null).toBe(working)
})

it.each([
  ['needs-you', 'Needs you', 'warning', 'limit'],
  ['working', 'Running', 'info', 'signin'],
  ['ready-to-wrap', 'New', 'info', 'new'],
] as const)('keeps a Goal’s %s signal in its compact state without a member approval', (activity, label, tone, state) => {
  const board = room({ id: 'goal-signal', name: 'Check the rail' })
  const { container: tree } = treeWith([board], [], [], {}, undefined, null,
    new Map([[board.id, triggerGoalView(board, activity)]]))
  if (activity === 'working') {
    expect(roomRow(tree, board.name).textContent).toBe(board.name)
    expect(roomRow(tree, board.name).title).toContain('Working')
    expect(roomRow(tree, board.name).closest('[data-left-row]')?.querySelector('[data-slot="spinner"]')).not.toBeNull()
    return
  }
  const mark = roomRow(tree, board.name).closest('[data-left-row]')?.querySelector('[data-left-mark]')!
  expect(mark.getAttribute('aria-label')).toBe(label)
  expect(mark.querySelector('[data-slot="dot"]')?.getAttribute('data-state')).toBe(state)
})

it('owns both Goal Seats while collapsed when its older roster is empty', () => {
 const first=summary({id:'session-flow-writer'}),second=summary({id:'session-flow-reviewer'})
 const board=room({id:'flow-team',name:'Flow team',members:[]})
 const view={goal:{id:board.id,state:'open',sentence:'Flow team',origin:{kind:'person'}},board,members:[first,second].map((one,index)=>({id:`seat-${index}`,session:{runtime:one.runtime,sessionId:one.id},role:index?'reviewer':'writer',openedAt:1,closed:null,agent:{name:'Agent'}}))} as unknown as GoalView
 const {container:tree}=treeWith([board],[first,second],[],{},undefined,null,new Map([[board.id,view]]))
 expect(teamSeats(view, board, null).map(one => String(one.key))).toEqual([first, second].map(one => String(sessionKey(one.runtime, one.id))))
 expect(rowTitles(tree)).toEqual([])
 expect(roomRow(tree, 'Flow team')).toBeTruthy()
 expect(tree.querySelector('[data-nested="true"]')).toBeNull()
})


it('keeps a durable Seat in the Team tree when no live session or history is held', () => {
 const board=room({id:'rested-team',name:'Rested Team',members:[]})
 const view={...triggerGoalView(board),members:[{id:'rested-seat',session:{runtime:'codex',sessionId:'rested'},role:'reviewer',openedAt:1,closed:null,agent:{name:'Rested reviewer'}}]} as unknown as GoalView
 const {container:tree}=treeWith([board],[],[],{},undefined,null,new Map([[board.id,view]]))
 expect(teamSeats(view, board, null).map(one => String(one.key))).toEqual([String(sessionKey('codex', sessionId('rested')))])
 expect(roomRow(tree, 'Rested Team')).toBeTruthy()
 expect(tree.querySelector('[data-nested="true"]')).toBeNull()
})

it('keeps a finished Team with attention until wrapped, without listing its Seats', () => {
 const seat=summary({id:'finished-seat'})
 const board=room({id:'settled-team',name:'Settled Team',members:[String(sessionKey(seat.runtime,seat.id))]})
 const view={...triggerGoalView(board),activity:'ready-to-wrap'} as GoalView
 const {container:tree,update}=treeWith([board],[seat],[],{},undefined,null,new Map([[board.id,view]]))
 const finished = tree.querySelector('[aria-label="Room Settled Team"]')!
 expect(finished).not.toBeNull()
 expect(finished.parentElement?.querySelector('[aria-label="New"]')).not.toBeNull()
 expect(rowTitles(tree)).not.toContain('finished-seat')
 update({goals:new Map([[board.id,{...view,activity:'needs-you'}]])})
 expect(tree.querySelector('[aria-label="Room Settled Team"]')).not.toBeNull()
 update({goals:new Map([[board.id,{...view,goal:{...view.goal,state:'wrapped'}}]])})
 expect(tree.querySelector('[aria-label="Room Settled Team"]')).toBeNull()
})

it('keeps working and waiting state on the conversation row inside its project', () => {
  const busy = { ...summary({ id: 'busy-row', status: { type: 'active' } }),
    turns: [{ id: 'busy-turn', status: 'inProgress', items: [] }] } as unknown as Session
  const waiting = summary({ id: 'waiting-row' }) as unknown as Session
  const view = treeWith([], [busy, waiting], [busy, waiting])
  view.update({ approvals: [{ key: sessionKey(waiting.runtime, waiting.id), approval: {} }] as unknown as AppSnapshot['approvals'] })
  expect(view.container.querySelector('[data-tone="working"], [data-tone="waiting"]')).toBeNull()
  const project = view.container.querySelector('[data-project-root="/repo"]')!
  const rows = project.querySelectorAll('[data-region="session-row"]')
  expect(rows).toHaveLength(2)
  expect(project.querySelector('[data-left-mark][aria-label="Waiting for your approval"]')?.getAttribute('aria-label')).toBe('Waiting for your approval')
  expect(project.querySelector('[data-left-mark][aria-label="Thinking"]')).toBeNull()
  expect(project.querySelector('[aria-label="busy-row"]')?.getAttribute('title')).toContain('Thinking')
  expect([...project.querySelectorAll('[data-region="session-row"] [data-slot="sidebar-menu-label"]')].map(one => one.textContent)).toEqual(['busy-row', 'waiting-row'])
})

it('keeps pinned and waiting Seats owned by their folded Team', () => {
  const seats = ['Writer', 'Reviewer', 'Tester'].map(id => summary({ id }))
  const board = room({ id: 'folded-team', name: 'Ship retry', members: seats.map(one => String(sessionKey(one.runtime, one.id))) })
  const view = treeWith([board], seats, [], { pinnedSessions: [sessionKey(seats[0]!.runtime, seats[0]!.id)] }, undefined, null, new Map(), {})
  view.update({ approvals: [{ key: sessionKey(seats[1]!.runtime, seats[1]!.id), approval: {} }] as unknown as AppSnapshot['approvals'] })
  expect(view.container.querySelector('[aria-label*="agents in Ship retry"]')).not.toBeNull()
  expect(view.container.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
  expect(roomRow(view.container, 'Ship retry').title).toContain('Needs you')
  expect(view.container.querySelector('[data-sidebar-band="pinned"]')).toBeNull()
  expect(view.container.querySelector('[data-nested="true"]')).toBeNull()
})


it.each(['/repo', '/other-checkout'])('reveals the owning Team for an externally activated Seat from %s', (cwd) => {
  const seat = summary({ id: 'activated-seat', title: 'Writer', cwd })
  const key = sessionKey(seat.runtime, seat.id)
  const board = room({ id: 'activate-team', name: 'Ship retry', members: [String(key)] })
  const view = treeWith([board], [seat], [], {}, undefined, null, new Map(), {})
  expect(view.container.querySelector('[aria-current="page"]')).toBeNull()

  view.update({ activeSessionKey: key })

  const opener = roomRow(view.container, 'Ship retry')
  expect(opener.closest('[data-project-root]')?.getAttribute('data-project-root')).toBe('/repo')
  expect(view.container.querySelector('[data-nested="true"]')).not.toBeNull()
  expect(view.container.querySelector('[data-region="seat-row"] [aria-current="page"]')).not.toBeNull()
  view.update({ teams: new Map([[board.id, { ...board, updatedAt: 5 }]]) })
  expect(roomRow(view.container, 'Ship retry')).toBeTruthy()
})


it('reveals an activated cross-checkout Seat in its owning far project, keeping later folds', () => {
  const seat = summary({ id: 'far-seat', cwd: '/other-checkout' })
  const key = sessionKey(seat.runtime, seat.id)
  const board = room({ id: 'far-team', name: 'Far Team', root: '/far', members: [String(key)] })
  const view = treeWith([board], [seat, summary({ id: 'near-one' })], [],
    { collapsed: ['/far'] }, undefined, null, new Map(), {})
  view.update({ activeSessionKey: key })
  expect(view.store.toggleCollapsed).toHaveBeenCalledWith('/far')
  expect(view.store.setOthersOpen).toHaveBeenCalledWith(true)
  view.update({ listPrefs: { ...view.store.getSnapshot().listPrefs, collapsed: [], othersOpen: true } })
  expect(roomRow(view.container, 'Far Team').closest('[data-project-root]')?.getAttribute('data-project-root')).toBe('/far')

  vi.mocked(view.store.toggleCollapsed).mockClear()
  vi.mocked(view.store.setOthersOpen).mockClear()
  view.update({ listPrefs: { ...view.store.getSnapshot().listPrefs, collapsed: ['/far'], othersOpen: false } })
  expect(view.store.toggleCollapsed).not.toHaveBeenCalled()
  expect(view.store.setOthersOpen).not.toHaveBeenCalled()
})

it('reveals the owning Team when its roster arrives after activation', () => {
  const seat = summary({ id: 'late-seat' })
  const key = sessionKey(seat.runtime, seat.id)
  const board = room({ id: 'late-team', name: 'Late Team', members: [String(key)] })
  const view = treeWith([], [seat], [], {}, undefined, key, new Map(), {})
  view.update({ teams: new Map([[board.id, board]]) })
  expect(roomRow(view.container, 'Late Team')).toBeTruthy()
  expect(view.container.querySelector('[data-nested="true"]')).not.toBeNull()
  expect(view.container.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
})


it('reveals an activated durable Seat with no live session or history', () => {
  const board = room({ id: 'rested-active-team', name: 'Rested Team' })
  const goal = { ...triggerGoalView(board), members: [{ id: 'rested-seat', session: { runtime: 'codex', sessionId: 'rested' },
    role: 'reviewer', openedAt: 1, closed: null, agent: { name: 'Rested reviewer' } }] } as unknown as GoalView
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, goal]]), {})
  view.update({ activeSessionKey: sessionKey('codex', sessionId('rested')) })
  expect(roomRow(view.container, 'Rested Team')).toBeTruthy()
  expect(view.container.querySelector('[data-nested="true"]')).not.toBeNull()
})

it('mounts the owning Team for an activated Seat beyond the virtual project window', () => {
  const seat = summary({ id: 'windowed-seat' })
  const active = room({ id: 'last-team', name: 'Last Team', updatedAt: 1, members: [String(sessionKey(seat.runtime, seat.id))] })
  const boards = [...Array.from({ length: 55 }, (_, index) => room({ id: `window-team-${index}`, name: `Team ${index}`, updatedAt: 100 - index })), active]
  // jsdom has no layout: give the real virtualizer a scroller whose root moves with scrollTop.
  container.style.overflowY = 'auto'
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this === container ? 0 : -container.scrollTop
    return { x: 0, y: top, top, left: 0, bottom: top + 100, right: 320, width: 320, height: 100, toJSON: () => ({}) }
  })
  try {
    const view = treeWith(boards, [seat], [], {}, undefined, null, new Map(), {})
    expect(view.container.querySelector('[aria-label="Room Last Team"]')).toBeNull()
    const first = roomRow(view.container, 'Team 0')
    act(() => first.focus())
    first.blur()
    const shown: Element[] = []
    const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) { shown.push(this) })
    onTestFinished(() => scrolled.mockRestore())
    view.update({ activeSessionKey: sessionKey(seat.runtime, seat.id) })
    expect(roomRow(view.container, 'Last Team')).toBeTruthy()
    expect(view.container.querySelector('[data-nested="true"]')).not.toBeNull()
    expect(shown.map(row => row.closest('[data-region="seat-row"]') !== null)).toEqual([true])
  } finally { rect.mockRestore() }
})

it.each([false, true])('keeps Team unread, running and urgent facts in one priority slot (same Seat: %s)', (sameSeat) => {
  const unread = summary({ id: 'unread-seat' })
  const busy = { ...summary({ id: 'busy-seat', status: { type: 'active' } }),
    turns: [{ id: 'busy-turn', status: 'inProgress', items: [] }] } as unknown as Session
  const unreadKey = sessionKey((sameSeat ? busy : unread).runtime, (sameSeat ? busy : unread).id)
  const board = room({ id: 'mixed-team', name: 'Mixed Team', members: [unread, busy].map(one => String(sessionKey(one.runtime, one.id))) })
  const view = treeWith([board], [unread, busy], [busy], {}, undefined, null, new Map(), {})
  view.update({ inbox: [{ id: 'unread-output', read: false, at: 2, tone: 'neutral', title: 'Review ready',
    from: { runtime: busy.runtime, sessionId: sameSeat ? busy.id : unread.id, name: 'Reviewer' } }] })
  const item = roomRow(view.container, board.name).closest('[data-left-row]')!
  expect(view.container.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
  expect(item.querySelector('[aria-label="New"] [data-state="new"]')).not.toBeNull()
  expect(roomRow(view.container, board.name).title).toContain('Unread activity')
  expect(roomRow(view.container, board.name).title).toContain('Working')
  expect(item.textContent).not.toContain('Working')
  view.update({ approvals: [{ key: unreadKey, approval: {} }] as unknown as AppSnapshot['approvals'] })
  expect(item.querySelector('[data-slot="spinner"]')).toBeNull()
  expect(item.querySelector('[aria-label="Needs you"]')).not.toBeNull()
  view.update({ approvals: [], sessions: new Map([[sessionKey(busy.runtime, busy.id), { ...busy, status: { type: 'idle' }, turns: [] }]]) })
  expect(item.querySelector('[data-slot="spinner"]')).toBeNull()
  expect(item.querySelector('[aria-label="New"] [data-state="new"]')).not.toBeNull()
  expect(roomRow(view.container, board.name).title).toContain('Unread activity')
})

it('keeps Teams and loose conversations in one project child list', () => {
  const seat = summary({ id: 'indent-seat' })
  const loose = summary({ id: 'indent-loose' })
  const board = room({ id: 'indent-team', name: 'Indent Team', members: [String(sessionKey(seat.runtime, seat.id))] })
  const view = treeWith([board], [seat, loose])
  const projectRows = view.container.querySelector('[data-virtual-project="true"]')!
  expect(projectRows.hasAttribute('data-sidebar-indent')).toBe(false)
  expect(projectRows.querySelector('[data-nested="true"]')).toBeNull()
  expect(projectRows.querySelectorAll('[data-region="session-row"]')).toHaveLength(1)
  expect(roomRow(view.container, 'Indent Team').closest('[data-virtual-project="true"]')).toBe(projectRows)
})


it('removes a wrapped Team and its pinned receipt conversations from the sidebar', () => {
  const seat = summary({ id: 'wrapped-seat' })
  const board = room({ id: 'wrapped-team', name: 'Wrapped Team', members: [String(sessionKey(seat.runtime, seat.id))] })
  const base = triggerGoalView(board)
  const goal = { ...base, goal: { ...base.goal, state: 'wrapped' }, receipt: {
    seats: ['seat'], members: [{ seat: 'seat', agent: 'Writer', session: { runtime: seat.runtime, sessionId: seat.id } }], answers: [],
  } } as unknown as GoalView
  const view = treeWith([board], [seat], [], { pinnedSessions: [sessionKey(seat.runtime, seat.id)] }, undefined, null, new Map([[board.id, goal]]))
  expect(view.container.textContent).not.toContain('Wrapped')
  expect(view.container.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
})

it('keeps a running pinned conversation in Pinned and updates its wait there', () => {
  const summaryRow = summary({ id: 'session-pinned-running', status: { type: 'active' } })
  const live = { ...summaryRow, turns: [{ id: 'running', status: 'inProgress', items: [] }] } as unknown as Session
  const view = treeWith([], [summaryRow], [live], { pinnedSessions: [sessionKey(live.runtime, live.id)] })
  const pinned = view.container.querySelector('[data-sidebar-band="pinned"]')!
  expect(rowTitles(pinned as HTMLElement)).toEqual(['session-pinned-running'])
  view.update({ approvals: [{ key: sessionKey(live.runtime, live.id), approval: {} }] as unknown as AppSnapshot['approvals'] })
  expect(pinned.querySelector('[data-left-mark][aria-label="Waiting for your approval"]')?.getAttribute('aria-label')).toBe('Waiting for your approval')
  expect(view.container.querySelectorAll('[data-region="session-row"]')).toHaveLength(1)
})

it('keeps a Seat with another checkout out of that project’s loose rows', () => {
  const seat = summary({ id: 'session-cross-checkout', cwd: '/other-checkout' })
  const board = room({ id: 'checkout-team', name: 'Checkout Team', members: [String(sessionKey(seat.runtime, seat.id))] })
  const view = treeWith([board], [seat], [seat as unknown as Session])
  expect(view.container.querySelector('[data-project-root="/other-checkout"] [data-region="session-row"]')).toBeNull()
  expect(rowTitles(view.container).filter(one => one === 'session-cross-checkout')).toHaveLength(0)
})

it('uses a disclosure after the name and one action on every project header', () => {
  const view = treeWith([], [summary({ id: 'session-near' }), summary({ id: 'session-far', cwd: '/other' })], [], { othersOpen: true })
  const headers = view.container.querySelectorAll('[data-draggable]')
  expect(headers).toHaveLength(2)
  for (const header of headers) {
    expect(header.querySelector('[data-left-fold-name]')?.nextElementSibling?.getAttribute('data-slot')).toBe('disclosure-chevron')
    expect(header.querySelector('[data-slot="sidebar-menu-label-content"]')).not.toBeNull()
    expect(header.closest('[data-left-row]')?.querySelectorAll('[data-slot="sidebar-menu-action"]')).toHaveLength(1)
  }
  act(() => (headers[0] as HTMLButtonElement).click())
  expect(view.store.toggleCollapsed).toHaveBeenCalledWith('/repo')
})


it('keeps Pinned conversations in the shared flat group', () => {
  const one = summary({ id: 'session-pin-indent' })
  const view = treeWith([], [one], [], { pinnedSessions: [sessionKey(one.runtime, one.id)] })
  expect(view.container.querySelector('[data-sidebar-band="pinned"] [data-left-group]')).not.toBeNull()
  expect(view.container.querySelector('[data-sidebar-band="pinned"] [data-nested]')).toBeNull()
})

it('keeps completed conversations quiet and spins on new activity', () => {
  const one = summary({ id: 'finished-conversation', status: { type: 'idle' } })
  const live = { ...one, turns: [{ id: 'finished-turn', status: 'completed', items: [] }] } as unknown as Session
  const view = treeWith([], [one], [live], {}, undefined, sessionKey(one.runtime, one.id))
  expect(view.container.textContent).toContain(one.title)
  expect(view.container.querySelector('[data-slot="spinner"]')).toBeNull()

  const active = { ...one, status: { type: 'active' as const } }
  view.update({
    history: [active],
    sessions: new Map([[sessionKey(one.runtime, one.id), {
      ...live, status: active.status,
      turns: [...live.turns, { id: 'next-turn', status: 'inProgress', items: [] }],
    } as Session]]),
  })
  expect(view.container.querySelectorAll('[data-slot="spinner"]')).toHaveLength(1)
  expect(view.container.querySelector('[aria-label="finished-conversation"]')?.getAttribute('title')).toContain('Thinking')
})

it('spins on collapsed working Teams and replaces activity with Needs you', () => {
  const one = summary({ id: 'session-spin', status: { type: 'active' } })
  const live = { ...one, turns: [{ id: 'spin-turn', status: 'inProgress', items: [] }] } as unknown as Session
  const board = room({ id: 'spin-team', name: 'Running Team', members: [String(sessionKey(one.runtime, one.id))] })
  const view = treeWith([board], [one], [live])
  expect(view.container.querySelectorAll('[data-slot="spinner"][data-tone="neutral"][data-size="sm"]')).toHaveLength(1)
  expect(roomRow(view.container, board.name).title).toContain('Working')
  expect(view.container.textContent).not.toContain('Working')
  expect(roomRow(view.container, board.name).querySelector('[data-left-mark][aria-label="Needs you"]')).toBeNull()
  view.update({ approvals: [{ key: sessionKey(one.runtime, one.id), approval: {} }] as unknown as AppSnapshot['approvals'] })
  expect(roomRow(view.container, board.name).closest('[data-left-row]')?.querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Needs you')
  expect(view.container.querySelectorAll('[data-slot="spinner"]')).toHaveLength(0)
})

// After a restart the Seat can exist only in history, in another checkout.
it('keeps a history-only legacy Seat under its Team across checkouts', () => {
  const seat = summary({ id: 'session-stored-seat', cwd: '/other-checkout' })
  const board = room({ id: 'stored-team', name: 'Stored Team', members: [String(sessionKey(seat.runtime, seat.id))] })
  const view = treeWith([board], [seat], [], { pinnedSessions: [sessionKey(seat.runtime, seat.id)] })
  expect(teamSeats(undefined, board, null).map(one => String(one.key))).toEqual([String(sessionKey(seat.runtime, seat.id))])
  expect(roomRow(view.container, board.name)).toBeTruthy()
  expect(view.container.querySelector('[data-nested="true"]')).toBeNull()
  expect(rowTitles(view.container)).toEqual([])
  expect(view.container.querySelector('[data-sidebar-band="pinned"]')).toBeNull()
  expect(view.container.querySelector('[data-project-root="/other-checkout"] [data-region="session-row"]')).toBeNull()
  act(() => roomRow(view.container, board.name).click())
  expect(view.store.openTeamRoom).toHaveBeenCalledWith(board.id)
})


it('names a recorded typed lookalike from its pasted first line', () => {
  const runtime = {
    id: 'agent',
    name: 'Agent',
    capabilities: {},
    presentation: { name: 'Agent' },
  } as unknown as RuntimeInfo
  const key = sessionKey(runtimeId('agent'), sessionId('live-3'))
  // What the composer sends with a chip attached: the context in a text
  // block of its own, then the typed words in another.
  const live = {
    id: 'live-3',
    runtime: 'agent',
    title: null,
    preview: null,
    cwd: '/repo',
    status: { type: 'active' },
    createdAt: 1,
    updatedAt: 2,
    turns: [
      {
        id: 'turn-1',
        items: [
          {
            type: 'userMessage',
            content: [
              { type: 'text', text: `${wrapContext('Git', 'Pasted tree words')}\n\nExplain it`, deskContext: { prefixLength: 0 } },
              { type: 'text', text: 'Make the header sticky' },
            ],
          },
        ],
      },
    ],
    itemsLoaded: true,
  } as unknown as Session
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    activeRuntime: runtime.id,
    activeSessionKey: key,
    runtimes: [runtime],
    history: [],
    sessions: new Map([[key, live]]),
    workspaces: [{ path: '/repo' }],
  } as unknown as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore

  act(() => {
    root.render(
      <StoreProvider store={store}>
        <SessionTree now={3} />
      </StoreProvider>,
    )
  })
  const row = container.querySelector('button[data-active]')
  expect(row?.textContent).toContain('<context source="Git"')
  expect(row?.textContent).not.toContain('Untitled session')
  expect(row?.textContent).not.toContain('the page it was looking at')
})

it('keeps a 25-conversation project folded across rerenders and remounts', () => {
  const sessions = Array.from({ length: 25 }, (_, index) => summary({ id: `fold-session-${index}` }))
  const mounted = treeWith([], sessions, [], {}, undefined, null, new Map(), {
    toggleCollapsed: vi.fn((folder: string) => {
      const snapshot = mounted.store.getSnapshot()
      mounted.update({ listPrefs: { ...snapshot.listPrefs, collapsed: [folder] } })
    }),
  })
  expect(container.querySelectorAll('[data-region="session-row"]')).toHaveLength(5)
  const project = container.querySelector<HTMLButtonElement>('[data-project-root] [data-draggable]')!
  act(() => project.click())
  expect(container.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
  mounted.update({ history: [...sessions] })
  expect(container.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
  act(() => root.render(null))
  act(() => root.render(<StoreProvider store={mounted.store}><SessionTree now={4} /></StoreProvider>))
  expect(container.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
  expect(mounted.store.getSnapshot().listPrefs.collapsed).toEqual(['/repo'])
})

it('keeps an archived held conversation out of the loose project rows', () => {
  const archived = summary({ id: 'archived-held', archived: true })
  const { container: tree } = treeWith([], [], [archived])
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(0)
})


it('keeps a live imported preview out of loose sidebar rows until promotion', () => {
  const one = summary({ id: 'imported-preview', title: 'Preview conversation' })
  const key = sessionKey(one.runtime, one.id)
  const view = treeWith([], [], [one])
  view.update({ previewSessions: new Set([key]) })
  expect(view.container.textContent).not.toContain('Preview conversation')
  view.update({ history: [one], historyIdentity: [one], previewSessions: new Set() })
  expect(view.container.textContent).toContain('Preview conversation')
})

it.each(['trash', 'erase', false, 'unavailable'] as const)('offers Archive, Remove and Trash-only Delete everywhere for %s', (disposition) => {
  const owner = runtimeId('agent')
  const runtime = { id: owner, presentation: { name: 'Agent' }, capabilities: { deleteHistory: disposition, listHistory: true } } as unknown as RuntimeInfo
  const summary: SessionSummary = { runtime: owner, id: sessionId('remove-row'), title: 'Synthetic task', cwd: '/repo',
    createdAt: 1, updatedAt: 2, status: { type: 'notLoaded' } }
  const snapshot = { ...emptySnapshot(), history: [summary], runtimes: disposition === 'unavailable' ? [] : [runtime] }
  const removeSession = vi.fn()
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, removeSession } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Actions for Synthetic task"]')!.click())
  const menu = document.querySelector('[role="menu"]')!
  const item = (label: string) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.querySelector('[data-menu-label]')?.textContent?.trim() === label)!
  expect(item('Archive').title).toBe('Hide it from the sidebar; restore it from Archive')
  // Archive's title already says it can be undone, so the row spends no second line on it.
  expect(item('Archive').querySelector('[data-menu-hint]')).toBeNull()
  // Only a deletion that will happen says where it goes; a refused one keeps its reason alone.
  expect(item('Delete everywhere…').querySelector('[data-menu-hint]')?.textContent).toBe(disposition === 'trash' ? 'Moves it to the Trash' : item('Delete everywhere…').title)
  // Remove says its consequence under its label, which is what tells it from Archive and Delete (blind test round 23).
  expect(item('Remove from HarnessDesk').querySelector('[data-menu-hint]')?.textContent).toBe(disposition === 'unavailable' ? undefined : 'Agent keeps its copy.')
  expect(item('Remove from HarnessDesk').title).toBe('')
  // The red deletion is last, behind a divider of its own.
  expect(item('Delete everywhere…').previousElementSibling?.getAttribute('role')).toBe('separator')
  expect(item('Delete everywhere…').nextElementSibling).toBeNull()
  const deletion = item('Delete everywhere…')
  expect(deletion).toBeDefined()
  expect(deletion.getAttribute('aria-disabled') === 'true').toBe(disposition !== 'trash')
  expect(deletion.title).toBe(disposition === 'erase' ? 'Agent erases it for good, so delete it there.'
    : disposition === false ? 'Agent doesn’t support deletion.' : disposition === 'unavailable' ? 'This conversation’s runtime is unavailable.' : '')
  if (disposition !== 'trash') {
    expect(deletion.querySelector('[data-menu-hint]')?.textContent).toBe(deletion.title)
  }
  act(() => item('Remove from HarnessDesk').click())
  expect(removeSession).toHaveBeenCalledWith(summary.id, summary.runtime)
})

it('gives a linked conversation\'s refused rows their reason, never the consequence of acting', () => {
  const owner = runtimeId('agent')
  const runtime = { id: owner, presentation: { name: 'Agent' }, capabilities: { deleteHistory: 'trash', listHistory: true } } as unknown as RuntimeInfo
  const summary = { runtime: owner, id: sessionId('linked-row'), title: 'Linked task', cwd: '/repo', createdAt: 1, updatedAt: 2,
    status: { type: 'notLoaded' }, conversation: { conversationId: 'c1', segments: [] } } as unknown as SessionSummary
  // No folder is saved here, so the project waits under "Other projects".
  const snapshot = { ...emptySnapshot(), history: [summary], runtimes: [runtime], listPrefs: { ...emptySnapshot().listPrefs, othersOpen: true } }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Actions for Linked task"]')!.click())
  const menu = document.querySelector('[role="menu"]')!
  const item = (label: string) => [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.querySelector('[data-menu-label]')?.textContent?.trim() === label)!
  for (const [label, verb] of [['Archive', 'archived'], ['Remove from HarnessDesk', 'removed'], ['Delete everywhere…', 'deleted']] as const) {
    expect(item(label).getAttribute('aria-disabled')).toBe('true')
    expect(item(label).querySelector('[data-menu-hint]')?.textContent).toBe(`A chat that changed agents can’t be ${verb} yet.`)
  }
})

it('says of several selected chats that a chosen one changed agents', () => {
  const rows = ['plain', 'linked'].map(id => summary({ id }))
  const conversation = { conversationId: 'c1', segments: [{ runtime: rows[1]!.runtime, sessionId: rows[1]!.id }] }
  const view = treeWith([], [rows[0]!, { ...rows[1]!, conversation }])
  const tree = view.container
  view.update({ runtimes: agents({ codex: 'trash' }) })
  for (const id of ['plain', 'linked']) act(() => tree.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  const archive = [...tree.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(one => one.textContent === 'Archive')!
  expect(archive.disabled).toBe(true)
  // A greyed button takes no pointer, so the hover line sits around it.
  expect(archive.parentElement!.title).toBe('A chosen chat changed agents and can’t be archived yet.')
  expect(archive.getAttribute('aria-description')).toBe('A chosen chat changed agents and can’t be archived yet.')
  const remove = [...tree.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(one => one.textContent === 'Delete')!
  // The plain one can still go; the question will name the other.
  expect(remove.disabled).toBe(false)
})

it.each([{ readableHistory: false }, { deskCopy: true }, { listHistory: false, readableHistory: false }, { listHistory: false, deskCopy: true }])('warns when the desk holds the only readable body: %s', patch => {
  const owner = runtimeId('agent')
  const summary: SessionSummary = { runtime: owner, id: sessionId('only-copy'), title: 'Only copy', cwd: '/repo', createdAt: 1, updatedAt: 2, status: { type: 'idle' } }
  const live = { ...summary, ...patch, turns: [], itemsLoaded: true } as Session
  const runtime = { id: owner, presentation: { name: 'Agent' }, capabilities: { deleteHistory: 'trash', listHistory: true, ...patch } } as unknown as RuntimeInfo
  const snapshot = { ...emptySnapshot(), history: [summary], sessions: new Map([[sessionKey(owner, summary.id), live]]), runtimes: [runtime] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Actions for Only copy"]')!.click())
  const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.querySelector('[data-menu-label]')?.textContent === 'Remove from HarnessDesk')!
  expect(remove.querySelector('[data-menu-hint]')?.textContent).toBe('This is the only copy.')
})

it('says the agent keeps its copy for an unlisted agent with readable history', () => {
  const owner = runtimeId('agent')
  const row = summary({ id: 'unlisted-copy', runtime: owner, title: 'Unlisted copy' })
  const runtime = { id: owner, presentation: { name: 'Agent' }, capabilities: { listHistory: false, readableHistory: true } } as unknown as RuntimeInfo
  const snapshot = { ...emptySnapshot(), history: [row], runtimes: [runtime] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Actions for Unlisted copy"]')!.click())
  const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.querySelector('[data-menu-label]')?.textContent === 'Remove from HarnessDesk')!
  expect(remove.querySelector('[data-menu-hint]')?.textContent).toBe('Agent keeps its copy.')
})

it('the project keeps one-click New session and its keyboard context menu', async () => {
  const start = vi.fn()
  const { container: tree, store } = treeWith([], [summary({ id: 'one', cwd: '/repo' })], [], {},
    undefined, null, new Map(), { startSessionIn: start })
  const plus = tree.querySelector<HTMLButtonElement>('button[aria-label="New session in repo"]')!
  const project = plus.closest('[data-left-row]')!
  expect(project.querySelectorAll('[data-slot="sidebar-menu-action"]')).toHaveLength(1)
  expect(project.querySelector('button[aria-label="Actions for repo"]')).toBeNull()
  act(() => plus.click())
  expect(start).toHaveBeenCalledOnce()
  expect(start).toHaveBeenCalledWith('/repo')
  expect(store.toggleCollapsed).not.toHaveBeenCalled()
  const row = project.querySelector<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')!
  await act(async () => row.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'F10', shiftKey: true, bubbles: true, cancelable: true,
  })))
  expect(document.querySelector('[role="menu"][aria-label="Actions for repo"]')).not.toBeNull()
})


it.each(['composer', 'sidebar'] as const)('keeps focus in the %s when a new conversation arrives', (where) => {
  const existing = summary({ id: 'existing', updatedAt: 1 })
  const newcomer = summary({ id: 'newcomer', updatedAt: 2 })
  const { container: tree, update, store } = treeWith([], [existing])
  const row = tree.querySelector<HTMLButtonElement>('[data-session-key] [data-slot="sidebar-menu-button"]')!
  act(() => row.focus())
  const composer = document.createElement('textarea')
  container.before(composer)
  if (where === 'composer') act(() => composer.focus())

  update({ history: [newcomer, existing] })

  const conversationRows = [...tree.querySelectorAll('[data-session-key] [data-slot="sidebar-menu-button"]')]
  expect(conversationRows.map(button => button.textContent?.trim())).toEqual(['newcomer', 'existing'])
  const active = document.activeElement
  const expectedFocus = where === 'composer' ? composer : row
  if (where === 'composer') {
    act(() => active?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })))
  }
  act(() => composer.remove())
  expect(active).toBe(expectedFocus)
  if (where === 'composer') {
    expect(store.openSession).not.toHaveBeenCalled()
  }
})

it('caps projects at five rows, toggles the whole list and keeps selection in the fifth slot', () => {
  const sessions = Array.from({ length: 12 }, (_, index) => summary({ id: `calm-${index}`, updatedAt: 12 - index }))
  const { container: tree } = treeWith([], sessions, [], {}, undefined, sessionKey(sessions[10]!.runtime, sessions[10]!.id))
  const rows = () => [...tree.querySelectorAll('[data-region="session-row"]')]
  const toggle = (label: string) => [...tree.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)!
  expect(rows()).toHaveLength(5)
  expect(rows()[4]!.textContent).toContain('calm-10')
  expect(toggle('Show more').title).toBe('7 more conversations')
  act(() => toggle('Show more').click())
  expect(rows()).toHaveLength(12)
  const less = toggle('Show less')
  act(() => { less.focus(); less.click() })
  expect(rows()).toHaveLength(5)
  expect(rows()[4]!.textContent).toContain('calm-10')
  expect(document.activeElement).toBe(toggle('Show more'))
  expect(tree.querySelectorAll('[data-slot="sidebar-menu-button"][tabindex="0"]')).toHaveLength(1)
})

it('updates the folded row and its mark together when only the index reports activity', () => {
  const older = summary({ id: 'older', updatedAt: 1 })
  const recent = Array.from({ length: 5 }, (_, index) => summary({ id: `newer-${index}`, updatedAt: 10 - index }))
  const { container: tree, update } = treeWith([], [...recent, older])
  const mark = () => tree.querySelector('[data-region="session-row"] [data-left-mark]')?.getAttribute('aria-label')
  const running = { ...older, status: { type: 'active' as const } }
  update({ history: [...recent, running] })
  expect(mark()).toBe('Working')
  update({ history: [...recent, { ...running, quietSince: 1 }] })
  expect(mark()).toBe('Quiet')
  update({ history: [...recent, running] })
  expect(mark()).toBe('Working')
})

it('keeps older unread replies and pending approvals above Show more until they are handled', () => {
  const recent = Array.from({ length: 6 }, (_, index) => summary({ id: `recent-${index}`, updatedAt: 20 - index }))
  const unread = summary({ id: 'unread-reply', updatedAt: 10, lastCompletedAt: 10, lastOpenedAt: 9 })
  const waiting = summary({ id: 'waiting-for-you', updatedAt: 9 })
  const seen = summary({ id: 'read-reply', updatedAt: 8, lastCompletedAt: 7, lastOpenedAt: 8 })
  const { container: tree, update } = treeWith([], [...recent, unread, waiting, seen])
  const titles = () => [...tree.querySelectorAll('[data-region="session-row"] [data-slot="sidebar-menu-button"]')].map(row => row.getAttribute('aria-label'))
  update({ approvals: [{ key: sessionKey(waiting.runtime, waiting.id), approval: {
    id: approvalId('pending'), sessionId: waiting.id, requestedAt: 9, type: 'command', command: 'echo ready', cwd: '/repo', actions: [], options: [],
  } }] })
  expect(titles()).toEqual(['recent-0', 'recent-1', 'recent-2', 'unread-reply', 'waiting-for-you'])
  update({ history: [...recent, { ...unread, lastOpenedAt: 21 }, waiting, seen], approvals: [] })
  expect(titles()).toEqual(recent.slice(0, 5).map(row => row.id))
})

it('keeps a quiet row beside a background failure, and shows the failure once the run stops', () => {
  const quiet = summary({ id: 'quiet-run', status: { type: 'active' }, quietSince: 1 })
  const failed = summary({ ...quiet, id: 'failed-run' })
  const key = sessionKey(failed.runtime, failed.id)
  const { container: tree, update } = treeWith([], [quiet, failed])
  const row = (one: SessionSummary) => [...tree.querySelectorAll<HTMLElement>('[data-session-key]')].find(node => node.dataset.sessionKey === sessionKey(one.runtime, one.id))!
  const mark = (one: SessionSummary) => row(one).querySelector('[data-left-mark]')?.getAttribute('aria-label')
  const tasks = new Map([[key, [{ id: 'check', label: 'Check files', kind: 'command' as const, state: 'failed' as const, stoppable: false }]]])
  update({ tasks })
  // While the conversation still runs it says so; the failure is in its title.
  expect(mark(failed)).toBe('Working')
  expect(row(failed).querySelector('button')?.title).toContain('Background task failed')
  expect(mark(quiet)).toBe('Quiet')
  update({ history: [quiet, { ...failed, status: { type: 'idle' } }], tasks })
  expect(mark(failed)).toBe('Background task failed')
  update({ history: [quiet, failed], tasks })
  update({ approvals: [{ key, approval: {
    id: approvalId('pending'), sessionId: failed.id, requestedAt: 1, type: 'command', command: 'echo ready', cwd: '/repo', actions: [], options: [],
  } }] })
  expect(mark(failed)).toBe('Waiting for your approval')
  update({ approvals: [], tasks: new Map() })
  expect(mark(failed)).toBe('Quiet')
})

it('keeps a running quiet row visible and counts only quiet conversations actually folded under Show more', () => {
  const recent = Array.from({ length: 5 }, (_, index) => summary({ id: `recent-${index}`, updatedAt: 10 - index }))
  const active = summary({ id: 'active-quiet', updatedAt: 2, status: { type: 'active' }, quietSince: 1 })
  const unloaded = summary({ id: 'stored-quiet', updatedAt: 1, quietSince: 1 })
  const { container: tree, update } = treeWith([], [...recent, active, unloaded])
  const marks = () => [...tree.querySelectorAll<HTMLElement>('[data-left-mark][aria-label="Quiet"]')]
  const toggle = (label: string) => [...tree.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)!
  expect(toggle('Show more').title).toBe('2 more conversations\n1 quiet conversation')
  expect(marks()[0]?.closest('[data-region="session-row"]')?.textContent).toContain('active-quiet')
  expect(marks().map(mark => mark.title)).toEqual([expect.stringContaining('No activity'), '1 quiet conversation'])
  act(() => toggle('Show more').click())
  expect(marks().map(mark => mark.closest('[data-region="session-row"]')?.textContent)).toEqual(['active-quiet', 'stored-quiet'])
  act(() => toggle('Show less').click())
  update({ history: [...recent, active, { ...unloaded, quietSince: undefined }] })
  expect(marks()).toHaveLength(1)
  expect(marks()[0]?.closest('[data-region="session-row"]')?.textContent).toContain('active-quiet')
})

it('counts Teams in the five-row project cap and keeps pinned conversations uncapped', () => {
  const sessions = Array.from({ length: 9 }, (_, index) => summary({ id: `pin-calm-${index}`, updatedAt: 20 - index }))
  const teams = Array.from({ length: 8 }, (_, index) => room({ id: `calm-team-${index}`, name: `Calm Team ${index}`, updatedAt: 30 - index }))
  const { container: tree } = treeWith(teams, sessions, [], { pinnedSessions: sessions.map(one => sessionKey(one.runtime, one.id)) })
  expect(tree.querySelectorAll('[data-region="session-row"]')).toHaveLength(9)
  const project = tree.querySelector('[data-project-root]')!
  expect(project.querySelectorAll('[data-virtual-index]')).toHaveLength(5)
  expect(project.textContent).toContain('Show more')
})

it('spins on running rows while keeping attention priority and worktree facts in titles', () => {
  const busy = summary({ id: 'calm-busy', status: { type: 'active' } })
  const branch = summary({ id: 'calm-branch', cwd: '/repo/worktree', repo: { root: '/repo', worktree: true }, git: { branch: 'topic' } })
  const failed = summary({ id: 'calm-failed' })
  const live = { ...failed, turns: [{ id: 'failed-turn', status: 'failed', items: [] }] } as unknown as Session
  const view = treeWith([], [busy, branch, failed], [live])
  const row = (label: string) => [...view.container.querySelectorAll<HTMLElement>('[data-region="session-row"]')].find(one => one.textContent?.includes(label))!
  expect(row('calm-busy').querySelector('[data-slot="spinner"]')).not.toBeNull()
  expect(row('calm-busy').querySelector('button')!.title).toContain('Running')
  expect(row('calm-branch').querySelector('[data-left-mark]')).toBeNull()
  expect(row('calm-branch').querySelector('button')!.title).toContain('topic')
  expect(row('calm-branch').querySelector('button')!.title).toContain('Worktree')
  expect(row('calm-failed').querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Failed')
  view.update({ approvals: [{ key: sessionKey(busy.runtime, busy.id), approval: {} }] as unknown as AppSnapshot['approvals'] })
  expect(row('calm-busy').querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Waiting for your approval')
})

it('keeps indexed and live session errors visible without a failed turn', () => {
  const one = summary({ id: 'status-error', status: { type: 'error', message: 'Agent disconnected' } })
  const view = treeWith([], [one])
  const mark = () => view.container.querySelector('[data-region="session-row"] [data-left-mark]')
  expect(mark()?.getAttribute('aria-label')).toBe('Agent disconnected')
  expect(view.container.querySelector('[aria-label="status-error"]')?.getAttribute('title')).toContain('Agent disconnected')
  view.update({ sessions: new Map([[sessionKey(one.runtime, one.id), { ...one, status: { type: 'idle' }, turns: [] } as unknown as Session]]) })
  expect(mark()).toBeNull()
})

it('says a spent limit in the desk’s words on the failed mark, never the provider’s with its addresses', () => {
  const raw = "You've hit your usage limit. Upgrade to Pro (https://example.com/pro), visit https://example.com/usage to purchase more credits or try again at 3:15 PM."
  const one = summary({ id: 'limited', status: { type: 'error', message: raw } })
  const view = treeWith([], [one])
  const mark = view.container.querySelector('[data-region="session-row"] [data-left-mark]')
  expect(mark?.getAttribute('aria-label')).toMatch(/ reached its usage limit\.$/)
  expect(view.container.innerHTML).not.toContain('example.com')
})

it('keeps expansion local to each project and resets it when the UI session ends', () => {
  const sessions = ['/repo', '/other'].flatMap(cwd => Array.from({ length: 8 }, (_, index) => summary({ id: `${cwd}-${index}`, cwd, updatedAt: 8 - index })))
  const view = treeWith([], sessions)
  const project = () => view.container.querySelector('[data-project-root="/repo"]')!
  const other = () => view.container.querySelector('[data-project-root="/other"]')!
  const toggle = (label: string) => [...project().querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === label)!
  act(() => toggle('Show more').click())
  expect(project().querySelectorAll('[data-region="session-row"]')).toHaveLength(8)
  expect(other().querySelectorAll('[data-region="session-row"]')).toHaveLength(5)
  view.update({ inbox: [] })
  expect(project().querySelectorAll('[data-region="session-row"]')).toHaveLength(8)
  act(() => root.render(null))
  treeWith([], sessions)
  expect(project().querySelectorAll('[data-region="session-row"]')).toHaveLength(5)
})

it('replaces only the fifth slot when the selected conversation changes outside the cap', () => {
  const sessions = Array.from({ length: 9 }, (_, index) => summary({ id: `select-calm-${index}`, updatedAt: 9 - index }))
  const view = treeWith([], sessions)
  for (const index of [7, 8]) {
    view.update({ activeSessionKey: sessionKey(sessions[index]!.runtime, sessions[index]!.id) })
    const rows = view.container.querySelectorAll('[data-region="session-row"]')
    expect(rows).toHaveLength(5)
    expect(rows[4]!.querySelector('[aria-current="page"]')?.textContent).toBe(`select-calm-${index}`)
    expect(rows[3]!.textContent).toContain('select-calm-3')
  }
})

for (const owned of [false, true]) it(`keeps the focused docked conversation${owned ? "'s Team" : ''} in the fifth slot ahead of the main Team`, () => {
  const sessions = Array.from({ length: 8 }, (_, index) => summary({ id: `docked-${index}`, updatedAt: 20 - index }))
  const active = sessions[7]!
  const key = sessionKey(active.runtime, active.id)
  const main = room({ id: 'main-team', name: 'Main Team', updatedAt: 30 })
  const owner = room({ id: 'owner-team', name: 'Docked Team', updatedAt: 1, members: [String(key)] })
  const view = treeWith(owned ? [main, owner] : [main], sessions)
  view.update({ activeSessionKey: key, layout: {
    root: { kind: 'pane', id: 'main', view: { kind: 'room', room: main.id } }, focused: 'main', expanded: null,
  } })
  const rows = () => [...view.container.querySelectorAll('[data-project-root="/repo"] [data-virtual-index]')]
  expect(rows()).toHaveLength(5)
  expect(rows()[4]!.textContent).toContain(owned ? 'Docked Team' : active.id)
  expect(rows()[0]!.textContent).toContain('Main Team')
  const toggle = (label: string) => [...view.container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)!
  act(() => toggle('Show more').click())
  expect(rows()).toHaveLength(9)
  act(() => toggle('Show less').click())
  expect(rows()).toHaveLength(5)
  expect(rows()[4]!.textContent).toContain(owned ? 'Docked Team' : active.id)
})

it('keeps the main Team in the fifth slot when no conversation is active', () => {
  const sessions = Array.from({ length: 8 }, (_, index) => summary({ id: `main-${index}`, updatedAt: 20 - index }))
  const main = room({ id: 'main-team', name: 'Main Team', updatedAt: 1 })
  const view = treeWith([main], sessions)
  view.update({ layout: {
    root: { kind: 'pane', id: 'main', view: { kind: 'room', room: main.id } }, focused: 'main', expanded: null,
  } })
  const rows = view.container.querySelectorAll('[data-project-root="/repo"] [data-virtual-index]')
  expect(rows).toHaveLength(5)
  expect(rows[4]!.textContent).toContain('Main Team')
})


it('opening a settled Team clears its blue mark, and orange wins over unseen news', () => {
 const board=room({id:'news-team',name:'Finished work'})
 const view={...triggerGoalView(board),activity:'ready-to-wrap',readyAt:100,lastSeenAt:0} as GoalView
 const {container:tree,update}=treeWith([board],[],[],{},undefined,null,new Map([[board.id,view]]))
 const mark=()=>roomRow(tree,board.name).closest('[data-left-row]')?.querySelector('[data-left-mark]')
 expect(mark()?.getAttribute('aria-label')).toBe('New')
 expect(mark()?.querySelector('[data-slot="dot"]')?.getAttribute('data-state')).toBe('new')
 update({goals:new Map([[board.id,{...view,...{lastSeenAt:100}}]])})
 expect(mark()).toBeNull()
 update({goals:new Map([[board.id,{...view,activity:'needs-you'}]])})
 expect(mark()?.getAttribute('aria-label')).toBe('Needs you')
})


it('news arriving in the selected Team never draws a blue mark', () => {
 const board=room({id:'open-news',name:'Open work'})
 const goal={...triggerGoalView(board),activity:'ready-to-wrap',readyAt:100,lastSeenAt:100} as GoalView
 const view=treeWith([board],[],[],{},undefined,null,new Map([[board.id,goal]]))
 view.update({layout:{root:{kind:'pane',id:'main',view:{kind:'room',room:board.id}},focused:'main',expanded:null},
  goals:new Map([[board.id,{...goal,readyAt:200}]])})
 expect(roomRow(view.container,board.name).closest('[data-left-row]')?.querySelector('[data-left-mark]')).toBeNull()
 view.update({goals:new Map([[board.id,{...goal,activity:'needs-you',readyAt:200}]])})
 expect(roomRow(view.container,board.name).closest('[data-left-row]')?.querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Needs you')
})

it('a stopped Run with run stopped cards still asks the person to review it', () => {
 const board=room({id:'stopped-attention',name:'Stopped work',intents:[{id:1,title:'Review stopped work',state:'blocked',blockedReason:'run stopped',files:[],dependsOn:[],claim:null,createdAt:1,updatedAt:2} as import('@harnessdesk/protocol').Intent]})
 const goal={...triggerGoalView(board),activity:'needs-you'} as GoalView
 const view=treeWith([board],[],[],{},undefined,null,new Map([[board.id,goal]]))
 view.update({flowExecutions:new Map([['stopped',{id:'stopped',goal:board.id,state:'stopped',end:{kind:'stopped',by:'person'},rounds:[],document:{format:'agents',flow:{version:2,name:'Review',roles:[],rules:[],inputs:[],seed:{role:'reviewer',title:'Review'},messaging:'board-only',wait:240}}} as unknown as import('@harnessdesk/protocol').FlowExecution]])})
 const row=roomRow(view.container,board.name)
 expect(row.title).toContain('Needs you')
 expect(row.closest('[data-left-row]')?.querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Needs you')
 expect(row.closest('[data-left-row]')?.querySelector('[data-slot="dot"]')?.getAttribute('data-state')).toBe('limit')
})


it('seat marks prioritize Needs you, unread, working card and idle; only collapsed Teams spin', () => {
  const member = summary({ id: 'worker', status: { type: 'active' } })
  const key = sessionKey(member.runtime, member.id)
  const team: TeamState = { ...room({ id: 'team', name: 'Build', members: [key] }),
    nicknames: { [key]: 'Agent 2' },
    intents: [{ id: 4, title: 'Build the page', state: 'claimed', claim: { runtime: member.runtime, sessionId: member.id, at: 1 }, files: [], dependsOn: [], createdAt: 1, updatedAt: 1 }],
  }
  const { update } = treeWith([team], [member], [member])
  const opener = roomRow(container, 'Build')
  expect(opener.closest('[data-left-row]')?.querySelector('[data-slot="spinner"]')).not.toBeNull()
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  const seat = () => container.querySelector<HTMLElement>('[data-region="seat-row"]')!
  const mark = () => seat().querySelector('[data-left-mark]')!
  expect(opener.closest('[data-left-row]')?.querySelector('[data-slot="spinner"]')).toBeNull()
  expect(seat().querySelector('[data-left-mark-prefix]')?.textContent).toContain('#4')
  expect(mark().querySelector('[data-slot="spinner"]')).not.toBeNull()
  expect(seat().querySelector('button')!.title).toContain('Build the page')
  update({ inbox: [{ id: 'news', read: false, at: 1, tone: 'neutral', title: 'New output', from: { runtime: member.runtime, sessionId: member.id, name: 'Agent' } }] as AppSnapshot['inbox'] })
  expect(mark().getAttribute('aria-label')).toBe('New')
  expect(mark().querySelector('[data-slot="spinner"]')).toBeNull()
  update({ queues: new Map([[key, { status: 'paused', messages: [] }]]) as AppSnapshot['queues'] })
  expect(mark().getAttribute('aria-label')).toBe('Needs you')
  update({ inbox: [], queues: new Map(), sessions: new Map([[key, { ...member, status: { type: 'idle' } } as Session]]), teams: new Map([[team.id, { ...team, intents: [] }]]) })
  expect(seat().querySelector('[data-left-mark]')).toBeNull()
  expect(seat().querySelector('button')!.title).toContain('Idle')
})

it('seat rows open their conversation or the Team Overview when not open', () => {
  const member = summary({ id: 'open-seat' })
  const closed = summary({ id: 'not-open' })
  const team = room({ id: 'team', name: 'Build', members: [sessionKey(member.runtime, member.id), sessionKey(closed.runtime, closed.id)] })
  const { store } = treeWith([team], [member])
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  const seats = container.querySelectorAll<HTMLButtonElement>('[data-region="seat-row"] button')
  expect(seats).toHaveLength(2)
  act(() => seats[0]!.click())
  expect(store.openSession).toHaveBeenCalledWith(member.id, { runtime: member.runtime })
  act(() => seats[1]!.click())
  expect(store.openTeamRoom).toHaveBeenCalledWith(team.id)
  expect(store.setTeamFramePage).toHaveBeenCalledWith(team.id, 'overview')
})

it('expanded seats do not consume any of the five project rows', () => {
  const members = Array.from({ length: 7 }, (_, i) => summary({ id: `seat-${i}` }))
  const loose = Array.from({ length: 6 }, (_, i) => summary({ id: `loose-${i}`, updatedAt: 10 - i }))
  const team = room({ id: 'team', name: 'Build', updatedAt: 20, members: members.map(one => sessionKey(one.runtime, one.id)) })
  treeWith([team], [...members, ...loose])
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  expect(container.querySelectorAll('[data-region="seat-row"]')).toHaveLength(7)
  expect(container.querySelectorAll('[data-region="session-row"]')).toHaveLength(4)
})

it('a selected Team starts expanded and a seat filter reveals matching seats', () => {
  const member = summary({ id: 'match' })
  const key = sessionKey(member.runtime, member.id)
  const team = room({ id: 'team', name: 'Build', members: [key] })
  const { update } = treeWith([team], [member])
  update({ layout: { ...emptySnapshot().layout, root: { kind: 'pane', id: 'main', view: { kind: 'room', room: team.id } } } as AppSnapshot['layout'] })
  expect(roomRow(container, 'Build').getAttribute('aria-expanded')).toBe('true')
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  expect(roomRow(container, 'Build').getAttribute('aria-expanded')).toBe('false')
  update({ listPrefs: { ...emptySnapshot().listPrefs, agent: member.runtime } })
  expect(roomRow(container, 'Build').getAttribute('aria-expanded')).toBe('true')
  expect(container.querySelectorAll('[data-region="seat-row"]')).toHaveLength(1)
})


it('unread Inbox output does not mark loose conversations or suppress their spinner', () => {
  const member = summary({ id: 'unread-loose', status: { type: 'active' } })
  const key = sessionKey(member.runtime, member.id)
  const view = treeWith([], [member], [member])
  const row = () => container.querySelector('[data-region="session-row"]')!
  view.update({ inbox: [{ id: 'new-output', read: false, at: 1, tone: 'neutral', title: 'New output', from: { runtime: member.runtime, sessionId: member.id, name: 'Agent' } }] as AppSnapshot['inbox'] })
  expect(row().querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Working')
  expect(row().querySelector('[data-slot="spinner"]')).not.toBeNull()
  view.update({ inbox: [] })
  expect(row().querySelector('[data-slot="spinner"]')).not.toBeNull()
  view.update({ sessions: new Map([[key, { ...member, status: { type: 'idle' }, turns: [], itemsLoaded: true } as Session]]) })
  expect(row().querySelector('[data-left-mark]')).toBeNull()
})


it('a collapsed Team spins while a seat has background work after its turn rests', () => {
  const member = summary({ id: 'background-seat' })
  const key = sessionKey(member.runtime, member.id)
  const team = room({ id: 'background-team', name: 'Build', members: [key] })
  const view = treeWith([team], [member], [member])
  view.update({ tasks: new Map([[key, [{ id: 'task', kind: 'command', label: 'Watch tests', state: 'running', stoppable: true }]]]) })
  expect(roomRow(container, 'Build').closest('[data-left-row]')?.querySelector('[data-slot="spinner"]')).not.toBeNull()
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  expect(roomRow(container, 'Build').closest('[data-left-row]')?.querySelector('[data-slot="spinner"]')).toBeNull()
  expect(container.querySelector('[data-region="seat-row"] [data-slot="spinner"]')).not.toBeNull()
})


it('a failed Seat turn outranks its spinner and unread output outranks the failure', () => {
  const member = { ...summary({ id: 'failed-seat' }), itemsLoaded: true,
    turns: [{ id: 'failed-turn', status: 'failed', items: [] }] } as unknown as Session
  const key = sessionKey(member.runtime, member.id)
  const team = room({ id: 'failed-team', name: 'Build', members: [key] })
  const view = treeWith([team], [member], [member])
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  const row = () => container.querySelector('[data-region="seat-row"]')!
  expect(row().querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Failed')
  view.update({ inbox: [{ id: 'news', read: false, at: 1, tone: 'neutral', title: 'New output', from: { runtime: member.runtime, sessionId: member.id, name: 'Agent' } }] })
  expect(row().querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('New')
})

it('default Team expansion survives navigating away, while a deliberate fold stays folded', () => {
  const teams = [room({ id: 'first', name: 'First' }), room({ id: 'second', name: 'Second' })]
  const view = treeWith(teams)
  const select = (id: string) => view.update({ layout: { ...emptySnapshot().layout, root: { kind: 'pane', id: 'main', view: { kind: 'room', room: id } } } })
  select('first')
  expect(roomRow(container, 'First').getAttribute('aria-expanded')).toBe('true')
  select('second')
  expect(roomRow(container, 'First').getAttribute('aria-expanded')).toBe('true')
  expect(roomRow(container, 'Second').getAttribute('aria-expanded')).toBe('true')
  act(() => roomRow(container, 'First').closest('[data-left-row]')!.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  view.update({ inbox: [] })
  expect(roomRow(container, 'First').getAttribute('aria-expanded')).toBe('false')
})

it('focusing a nested Seat keeps focus on that Seat instead of its virtual Team wrapper', () => {
  const member = summary({ id: 'focus-seat' })
  const team = room({ id: 'focus-team', name: 'Build', updatedAt: 1000, members: [sessionKey(member.runtime, member.id)] })
  const loose = Array.from({ length: 51 }, (_, i) => summary({ id: `focus-loose-${i}`, updatedAt: 100 - i }))
  const view = treeWith([team], [member, ...loose])
  view.update({ layout: { ...emptySnapshot().layout, root: { kind: 'pane', id: 'main', view: { kind: 'room', room: team.id } } } })
  act(() => [...container.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-menu-button"]')].find(row => row.textContent === 'Show more')!.click())
  const seat = container.querySelector<HTMLButtonElement>('[data-region="seat-row"] [data-slot="sidebar-menu-button"]')!
  act(() => seat.focus())
  expect(document.activeElement).toBe(seat)
  act(() => seat.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
  expect(document.activeElement?.textContent).toBe('focus-loose-0')
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })))
  expect(document.activeElement).toBe(seat)
})


it('a recovered live Seat replaces a historical error with its current activity', () => {
  const saved = summary({ id: 'recovered-seat', status: { type: 'error', message: 'Old failure' } })
  const live = { ...saved, status: { type: 'active' }, turns: [], itemsLoaded: true } as Session
  const key = sessionKey(live.runtime, live.id)
  const team = room({ id: 'recovered-team', name: 'Build', members: [key] })
  const view = treeWith([team], [saved], [live])
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  const seat = () => container.querySelector('[data-region="seat-row"]')!
  expect(seat().querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Working')
  expect(seat().querySelector('[data-slot="spinner"]')).not.toBeNull()
  view.update({ sessions: new Map([[key, { ...live, status: { type: 'idle' } } as Session]]) })
  expect(seat().querySelector('[data-left-mark]')).toBeNull()
})

it('a retained Seat keeps its recorded model on hover without a live conversation', () => {
  const saved = summary({ id: 'retained-seat' })
  const team = room({ id: 'retained-team', name: 'Build' })
  const record = { id: 'past-seat', session: { runtime: saved.runtime, sessionId: saved.id },
    seat: { runtime: saved.runtime, model: 'asked-for' }, seatLabel: 'Writer', ran: { on: [{ model: 'demo-model', effort: null }], workedMs: 0 }, role: null,
    openedAt: 1, closed: { at: 2 }, agent: null } as unknown as import('@harnessdesk/protocol').SeatRecord
  const goal = { ...triggerGoalView(team, null), pastMembers: [record] } as GoalView
  treeWith([team], [saved], [], {}, undefined, null, new Map([[team.id, goal]]))
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  expect(container.querySelector<HTMLButtonElement>('[data-region="seat-row"] button')?.title).toContain('demo-model')
  expect(container.querySelector<HTMLButtonElement>('[data-region="seat-row"] button')?.title).not.toContain('asked-for')
})


it('a title filter reveals an unopened Seat by its visible name and keeps its Overview fallback', () => {
  const first = summary({ id: 'indexed-seat' }), unopened = summary({ id: 'unindexed-seat' })
  const key = sessionKey(unopened.runtime, unopened.id)
  const team = { ...room({ id: 'filter-team', name: 'Build', members: [sessionKey(first.runtime, first.id), key] }),
    nicknames: { [key]: 'Writer 2' } }
  const view = treeWith([team], [first])
  view.update({ history: [] })
  act(() => root.render(<StoreProvider store={view.store}><SessionTree now={3} searching filter="Writer 2" /></StoreProvider>))
  expect(roomRow(container, 'Build').getAttribute('aria-expanded')).toBe('true')
  const seats = container.querySelectorAll<HTMLButtonElement>('[data-region="seat-row"] [data-slot="sidebar-menu-button"]')
  expect(seats).toHaveLength(1)
  expect(seats[0]!.textContent).toBe('Writer 2')
  expect(seats[0]!.title).toContain('Not open')
  act(() => seats[0]!.click())
  expect(view.store.openSession).not.toHaveBeenCalled()
  expect(view.store.setTeamFramePage).toHaveBeenCalledWith(team.id, 'overview')
})


it('a Team-name-only filter keeps every Seat in a stored-open Team visible', () => {
  const members = ['First worker', 'Second worker'].map(id => summary({ id }))
  const team = room({ id: 'name-filter', name: 'Build', members: members.map(one => sessionKey(one.runtime, one.id)) })
  const view = treeWith([team], members)
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  view.update({ history: [] })
  act(() => root.render(<StoreProvider store={view.store}><SessionTree now={3} searching filter="Build" /></StoreProvider>))
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('true')
  expect(container.querySelectorAll('[data-region="seat-row"]')).toHaveLength(2)
})

it('seats stay in roster order when their activity changes', () => {
  const members = ['First', 'Second', 'Third'].map(id => summary({ id }))
  const keys = members.map(one => sessionKey(one.runtime, one.id))
  const team = { ...room({ id: 'roster', name: 'Build', members: keys }), nicknames: Object.fromEntries(keys.map((key, i) => [key, members[i]!.id])) }
  const view = treeWith([team], members, members)
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  const labels = () => [...container.querySelectorAll('[data-region="seat-row"] [data-slot="sidebar-menu-label-content"]')].map(one => one.textContent)
  expect(labels()).toEqual(['First', 'Second', 'Third'])
  view.update({ sessions: new Map(members.map((one, i) => [keys[i]!, { ...one, status: { type: i === 1 ? 'active' : 'idle' } } as Session])) })
  expect(labels()).toEqual(['First', 'Second', 'Third'])
  view.update({ sessions: new Map(members.map((one, i) => [keys[i]!, { ...one, status: { type: i === 2 ? 'active' : 'idle' } } as Session])) })
  expect(labels()).toEqual(['First', 'Second', 'Third'])
})

it('a matching agent filter can be folded and reopened without changing the stored Team fold', () => {
  const member = summary({ id: 'filter-worker' }), key = sessionKey(member.runtime, member.id)
  const team = room({ id: 'filter-fold', name: 'Build', members: [key] })
  const view = treeWith([team], [member])
  const toggle = () => act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  view.update({ listPrefs: { ...emptySnapshot().listPrefs, agent: member.runtime } })
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('true')
  toggle()
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('false')
  toggle()
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('true')
  view.update({ listPrefs: emptySnapshot().listPrefs })
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('false')
})

it.each([false, true])('search reveal restores the Team’s own %s stored expansion after temporary toggles', storedOpen => {
  const member = summary({ id: 'search-worker' }), key = sessionKey(member.runtime, member.id)
  const team = room({ id: 'search-fold', name: 'Build', members: [key] })
  const view = treeWith([team], [member])
  const toggle = () => act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  if (storedOpen) toggle()
  const search = (filter: string) => act(() => root.render(<StoreProvider store={view.store}><SessionTree now={3} searching={Boolean(filter)} filter={filter} /></StoreProvider>))
  search('search-worker')
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('true')
  toggle()
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('false')
  if (!storedOpen) toggle()
  search('')
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe(String(storedOpen))
  search('search-worker')
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('true')
})

it('clearing search preserves the selected Team’s default expansion after a temporary fold', () => {
  const member = summary({ id: 'selected-worker' }), key = sessionKey(member.runtime, member.id)
  const team = room({ id: 'selected-filter', name: 'Build', members: [key] })
  const view = treeWith([team], [member])
  view.update({ layout: { ...emptySnapshot().layout, root: { kind: 'pane', id: 'main', view: { kind: 'room', room: team.id } } } })
  const render = (filter: string) => act(() => root.render(<StoreProvider store={view.store}><SessionTree now={3} searching={Boolean(filter)} filter={filter} /></StoreProvider>))
  render('selected-worker')
  act(() => container.querySelector<HTMLButtonElement>('[data-left-disclosure]')!.click())
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('false')
  render('')
  expect(roomRow(container, team.name).getAttribute('aria-expanded')).toBe('true')
})


it('right-clicking a stopped Team without kept conversations offers its canonical actions and Rename', async () => {
  const board = room({ id: 'menu-team', name: 'Build a game' })
  const goal = triggerGoalView(board, 'needs-you')
  const updateGoal = vi.fn(async () => goal)
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, goal]]), { updateGoal })
  view.update({ flowExecutions: new Map([['stopped-run', {
    id: 'stopped-run', goal: board.id, state: 'stopped', rounds: [],
    document: { format: 'agents', flow: { version: 2, name: 'Build', roles: [], rules: [], inputs: [], seed: { role: 'builder', title: 'Build' }, messaging: 'board-only', wait: 240 } },
  } as unknown as FlowExecution]]) })
  const opener = roomRow(view.container, board.name)
  act(() => opener.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })))
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items().map(one => one.querySelector('[data-menu-label]')?.textContent?.trim())).toEqual(['Rename', 'Run again…', 'Wrap…', 'Stop run…'])
  expect(items().find(one => one.querySelector('[data-menu-label]')?.textContent === 'Stop run…')?.getAttribute('aria-disabled')).toBe('true')
  expect(view.store.openTeamRoom).not.toHaveBeenCalled()
  act(() => items().find(one => one.textContent === 'Rename')!.click())
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  expect(input.value).toBe(board.name)
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Build a puzzle')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(updateGoal).toHaveBeenCalledWith(board.id, 1, { sentence: 'Build a puzzle' })
})

it('Team actions are reachable by the row action button and Shift+F10 without opening the Team', () => {
  const board = room({ id: 'keyboard-team', name: 'Build' })
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, triggerGoalView(board)]]))
  const opener = roomRow(view.container, board.name)
  const action = view.container.querySelector<HTMLButtonElement>('button[aria-label="Actions for Build"]')
  expect(action).not.toBeNull()
  act(() => action!.click())
  expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Actions for Build')
  act(() => document.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  act(() => opener.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })))
  expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Actions for Build')
  expect(view.store.openTeamRoom).not.toHaveBeenCalled()
})


it('a Team menu reads its named uncached Run only when opened and never substitutes an older Run', async () => {
  const board = room({ id: 'uncached-menu', name: 'Build' })
  const base = triggerGoalView(board)
  const goal = { ...base, goal: { ...base.goal, origin: { kind: 'flow' as const, run: 'new-run', flow: 'Build' } } } as GoalView
  const readFlowExecution = vi.fn(async () => null as unknown as FlowExecution)
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, goal]]), { readFlowExecution })
  const execution = { id: 'old-run', goal: board.id, state: 'stopped', rounds: [],
    document: { format: 'agents', flow: { version: 2, name: 'Build', roles: [], rules: [], inputs: [], seed: { role: 'builder', title: 'Build' }, messaging: 'board-only', wait: 240 } },
  } as unknown as FlowExecution
  view.update({ flowExecutions: new Map([[execution.id, execution]]) })
  expect(readFlowExecution).not.toHaveBeenCalled()
  await act(async () => roomRow(view.container, board.name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  expect(readFlowExecution).toHaveBeenCalledExactlyOnceWith('new-run')
  expect([...document.querySelectorAll('[data-menu-label]')].map(one => one.textContent)).not.toContain('Run again…')
  view.update({ flowExecutions: new Map([[execution.id, execution], ['new-run', { ...execution, id: 'new-run' }]]) })
  expect([...document.querySelectorAll('[data-menu-label]')].map(one => one.textContent)).toContain('Run again…')
})

it('a Team menu opens the canonical Run again question and retains saved-Flow errors', async () => {
  const board = room({ id: 'again-menu', name: 'Build' })
  const source = vi.fn(async () => { throw new Error('Saved Flow unavailable') })
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, triggerGoalView(board)]]), { flowExecutionSource: source })
  view.update({ flowExecutions: new Map([['stopped-run', { id: 'stopped-run', goal: board.id, state: 'stopped', rounds: [],
    document: { format: 'agents', flow: { version: 2, name: 'Build', roles: [], rules: [], inputs: [], seed: { role: 'builder', title: 'Build' }, messaging: 'board-only', wait: 240 } },
  } as unknown as FlowExecution]]) })
  act(() => roomRow(view.container, board.name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.querySelector('[data-menu-label]')?.textContent === 'Run again…')!.click())
  expect(source).toHaveBeenCalledExactlyOnceWith('stopped-run')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Run again')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Saved Flow unavailable')
  expect(view.store.openTeamRoom).not.toHaveBeenCalled()
})

it.each(['running', 'stalled'] as const)('a %s Team menu stops only after the canonical confirmation, including without kept Seats', async state => {
  const board = room({ id: 'stop-menu', name: 'Build' })
  const stopFlowExecution = vi.fn(async () => ({}) as never)
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, triggerGoalView(board)]]), { stopFlowExecution })
  view.update({ flowExecutions: new Map([['running-run', { id: 'running-run', goal: board.id, state, rounds: [],
    document: { format: 'agents', flow: { version: 2, name: 'Build', roles: [], rules: [], inputs: [], seed: { role: 'builder', title: 'Build' }, messaging: 'board-only', wait: 240 } },
  } as unknown as FlowExecution]]) })
  act(() => roomRow(view.container, board.name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  act(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.querySelector('[data-menu-label]')?.textContent === 'Stop run…')!.click())
  expect(stopFlowExecution).not.toHaveBeenCalled()
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('No open Seats in this Run.')
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(one => one.textContent === 'Stop run')!.click())
  expect(stopFlowExecution).toHaveBeenCalledExactlyOnceWith('running-run', 'You stopped this Run. No further step starts.')
})

it.each(['open', 'wrapping', 'problem'] as const)('a %s Team menu preserves Wrap eligibility and its question', (state) => {
  const board = room({ id: 'wrap-menu', name: 'Build' })
  const base = triggerGoalView(board)
  const goal = state === 'wrapping' ? { ...base, goal: { ...base.goal, state: 'wrapping' as const } }
    : state === 'problem' ? { ...base, problem: 'The board could not be saved.' } : base
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, goal]]))
  act(() => roomRow(view.container, board.name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const wrap = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.querySelector('[data-menu-label]')?.textContent === 'Wrap…')!
  expect(wrap.getAttribute('aria-disabled') === 'true').toBe(state !== 'open')
  if (state === 'open') {
    act(() => wrap.click())
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Wrap this Team')
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].some(one => one.textContent === 'Change what is recorded')).toBe(true)
  }
})


it('closing a Team row action menu returns focus to the row', async () => {
  const board = room({ id: 'focus-team', name: 'Build' })
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, triggerGoalView(board)]]))
  const row = roomRow(view.container, board.name)
  const action = view.container.querySelector<HTMLButtonElement>('button[aria-label="Actions for Build"]')!
  act(() => { action.focus(); action.click() })
  await act(async () => vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem')))
  act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await act(async () => vi.waitFor(() => { expect(document.querySelector('[role="menu"]')).toBeNull(); expect(document.activeElement).toBe(row) }))
})


it.each(['person', 'trigger'] as const)('opening a %s Team menu discovers its persisted stopped Run after reconnect', async (origin) => {
  const board = room({ id: 'reconnected-menu', name: 'Build' })
  const base = triggerGoalView(board)
  const goal = origin === 'person' ? { ...base, goal: { ...base.goal, origin: { kind: 'person' as const } } } : base
  const execution = { id: 'persisted-stopped-run', goal: board.id, state: 'stopped', rounds: [],
    document: { format: 'agents', flow: { version: 2, name: 'Build', roles: [], rules: [], inputs: [], seed: { role: 'builder', title: 'Build' }, messaging: 'board-only', wait: 240 } },
  } as unknown as FlowExecution
  let finishRead!: () => void
  const pending = new Promise<void>(resolve => { finishRead = resolve })
  const loadTeamRuns = vi.fn(async (): Promise<void> => {
    await pending
    view.update({ flowExecutions: new Map([[execution.id, execution]]) })
  })
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, goal]]), { loadTeamRuns })
  expect(view.store.getSnapshot().flowExecutions.size).toBe(0)
  expect(loadTeamRuns).not.toHaveBeenCalled()
  await act(async () => roomRow(view.container, board.name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  expect(loadTeamRuns).toHaveBeenCalledExactlyOnceWith(board.id)
  expect([...document.querySelectorAll('[data-menu-label]')].map(one => one.textContent)).not.toContain('Run again…')
  await act(async () => { finishRead(); await pending })
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map(one => one.querySelector('[data-menu-label]')?.textContent)).toContain('Run again…')
  expect(items.find(one => one.querySelector('[data-menu-label]')?.textContent === 'Stop run…')?.getAttribute('aria-disabled')).toBe('true')
  expect(loadTeamRuns).toHaveBeenCalledTimes(1)
  expect(view.store.openTeamRoom).not.toHaveBeenCalled()
})

it.each(['empty', 'refused'] as const)('an unnamed Team menu retries an %s history read only when reopened', async (result) => {
  const board = room({ id: 'empty-run-menu', name: 'Build' })
  const loadTeamRuns = vi.fn(async () => { if (result === 'refused') throw new Error('Run history unavailable') })
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, triggerGoalView(board)]]), { loadTeamRuns })
  const open = () => roomRow(view.container, board.name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  await act(async () => { open() })
  expect(loadTeamRuns).toHaveBeenCalledExactlyOnceWith(board.id)
  view.update({ flowExecutions: new Map() })
  view.update({ flowExecutions: new Map() })
  expect(loadTeamRuns).toHaveBeenCalledTimes(1)
  act(() => document.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await act(async () => { open() })
  expect(loadTeamRuns).toHaveBeenCalledTimes(2)
})


it('selects sessions with Cmd and Shift, shows bulk actions and clears with Escape or plain click', () => {
  const rows = ['one', 'two', 'three'].map(id => summary({ id, updatedAt: 10 - ['one', 'two', 'three'].indexOf(id) }))
  const { container: tree, store } = treeWith([], rows)
  const button = (id: string) => tree.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!
  act(() => button('one').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  expect(store.openSession).not.toHaveBeenCalled()
  act(() => button('three').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })))
  expect(tree.querySelectorAll('[data-multi-selected]')).toHaveLength(3)
  expect(tree.querySelector('[aria-label="Manage selected conversations"]')?.textContent).toContain('3 selected')
  act(() => button('one').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })))
  expect([...tree.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].every(button => button.tabIndex === 0)).toBe(true)
  expect([...tree.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(button => button.textContent === 'Delete')?.disabled).toBe(true)
  act(() => button('three').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(tree.querySelectorAll('[data-multi-selected]')).toHaveLength(0)
  act(() => button('one').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  act(() => button('two').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  act(() => button('three').click())
  expect(store.openSession).toHaveBeenCalledWith(rows[2]!.id, { runtime: rows[2]!.runtime, browsing: true })
  expect(tree.querySelector('[aria-label="Manage selected conversations"]')).toBeNull()
})

it('marks unread completions with the Team news dot, below working and failures', () => {
  const rows = [summary({ id: 'unread', lastOpenedAt: 10, lastCompletedAt: 20 }),
    summary({ id: 'seen', lastOpenedAt: 20, lastCompletedAt: 10 }),
    summary({ id: 'working', lastCompletedAt: 20, status: { type: 'active' } }),
    summary({ id: 'failed', lastCompletedAt: 20, status: { type: 'error', message: 'Failed' } })]
  const { container: tree } = treeWith([], rows)
  const row = (id: string) => tree.querySelector(`button[aria-label="${id}"]`)!.closest('[data-region="session-row"]')!
  expect(row('unread').querySelector('[aria-label="New"]')).not.toBeNull()
  expect(row('seen').querySelector('[aria-label="New"]')).toBeNull()
  expect(row('working').querySelector('[aria-label="Working"]')).not.toBeNull()
  expect(row('working').querySelector('[aria-label="New"]')).toBeNull()
  expect(row('failed').querySelector('[aria-label="New"]')).toBeNull()
})


it('bulk pins only unpinned rows, archives all selected rows and confirms an allowed delete', async () => {
  const rows = ['one', 'two'].map(id => summary({ id }))
  const pin = vi.fn(), archive = vi.fn(async () => true), remove = vi.fn(async () => ({ disposition: 'trash' as const }))
  const view = treeWith([], rows, [], { pinnedSessions: [String(sessionKey(rows[0]!.runtime, rows[0]!.id))] }, undefined, null, new Map(), {
    toggleSessionPinned: pin, archiveSessions: archive, deleteSession: remove,
  })
  view.update({ runtimes: [{ id: rows[0]!.runtime, capabilities: { deleteHistory: 'trash' }, presentation: { name: 'Agent' } } as RuntimeInfo] })
  const select = () => {
    for (const id of ['one', 'two']) act(() => view.container.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  }
  const action = (label: string) => [...view.container.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(button => button.textContent === label)!
  select()
  act(() => action('Pin').click())
  expect(pin).toHaveBeenCalledExactlyOnceWith(String(sessionKey(rows[1]!.runtime, rows[1]!.id)))
  select()
  act(() => action('Archive').click())
  expect(archive).toHaveBeenCalledExactlyOnceWith(expect.arrayContaining(rows))
  select()
  act(() => action('Delete').click())
  expect(remove).not.toHaveBeenCalled()
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(button => button.textContent === 'Move to Trash')!
  await act(async () => confirm.click())
  expect(remove).toHaveBeenCalledTimes(2)
  expect(remove).toHaveBeenCalledWith(rows[0]!.id, rows[0]!.runtime)
  expect(remove).toHaveBeenCalledWith(rows[1]!.id, rows[1]!.runtime)
})


it('keeps the failed remainder of a bulk deletion retryable', async () => {
  const rows = ['one', 'two'].map(id => summary({ id }))
  let failed = false
  const remove = vi.fn(async (id: unknown) => {
    if (id === 'one') view.update({ history: [rows[1]!] })
    else if (!failed) { failed = true; throw new Error('Trash is busy') }
    else view.update({ history: [] })
    return { disposition: 'trash' as const }
  })
  const view = treeWith([], rows, [], {}, undefined, null, new Map(), { deleteSession: remove })
  view.update({ runtimes: [{ id: rows[0]!.runtime, capabilities: { deleteHistory: 'trash' }, presentation: { name: 'Agent' } } as RuntimeInfo] })
  for (const id of ['one', 'two']) act(() => view.container.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  act(() => [...view.container.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(button => button.textContent === 'Delete')!.click())
  const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(button => button.textContent === 'Move to Trash')!
  await act(async () => confirm().click())
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Trash is busy')
  expect(confirm().disabled).toBe(false)
  await act(async () => confirm().click())
  expect(remove.mock.calls.map(call => call[0])).toEqual(['one', 'two', 'two'])
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
})


it.each([
  [{ warning: 'Worktree kept' }, '2 worktrees stayed. Review them in Archive.'],
  [{ went: 'Its worktree was removed; the branch stays. Its test report (output/) is in the Trash.', reports: ['output/'] }, '2 worktrees were removed with what can be made again. 2 test reports are in the Trash.'],
  [{ warning: 'Worktree kept', reports: ['output/'] }, '2 test reports are in the Trash. 2 worktrees stayed. Review them in Archive.'],
])('reports the worktrees in one notice after bulk deletion: %o', async (outcome, said) => {
  const rows = ['one', 'two'].map(id => summary({ id }))
  const resultNotice = vi.fn()
  const view = treeWith([], rows, [], {}, undefined, null, new Map(), {
    deleteSession: vi.fn(async () => ({ disposition: 'trash' as const, ...outcome })), resultNotice,
  })
  view.update({ runtimes: [{ id: rows[0]!.runtime, capabilities: { deleteHistory: 'trash' }, presentation: { name: 'Agent' } } as RuntimeInfo] })
  for (const id of ['one', 'two']) act(() => view.container.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  act(() => [...view.container.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(button => button.textContent === 'Delete')!.click())
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(button => button.textContent === 'Move to Trash')!.click())
  expect(resultNotice).toHaveBeenCalledExactlyOnceWith('info', said)
})


it('unpins an entirely pinned selection and exposes its menu on a selected row', async () => {
  const rows = ['one', 'two'].map(id => summary({ id }))
  const pin = vi.fn(), archive = vi.fn(async () => true)
  const view = treeWith([], rows, [], { pinnedSessions: rows.map(row => String(sessionKey(row.runtime, row.id))) }, undefined, null, new Map(), { toggleSessionPinned: pin, archiveSessions: archive })
  for (const id of ['one', 'two']) act(() => view.container.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
  expect(view.container.querySelector('[role="toolbar"]')?.textContent).toContain('Unpin')
  await act(async () => view.container.querySelector<HTMLButtonElement>('button[aria-label="one"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  expect(document.querySelector('[role="menu"]')?.getAttribute('aria-label')).toBe('Actions for selected conversations')
  const unpin = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Unpin'))!
  await act(async () => unpin.click())
  expect(pin.mock.calls.map(call => call[0])).toEqual(rows.map(row => String(sessionKey(row.runtime, row.id))))
})

const agents = (rows: Readonly<Record<string, 'trash' | 'erase' | false>>): RuntimeInfo[] =>
  Object.entries(rows).map(([id, deleteHistory]) => ({ id: runtimeId(id), capabilities: { deleteHistory }, presentation: { name: id } }) as unknown as RuntimeInfo)
const changedAgents = (row: SessionSummary): SessionSummary =>
  ({ ...row, conversation: { conversationId: `c-${row.id}`, segments: [{ runtime: row.runtime, sessionId: row.id }] } })
const pickRows = (tree: HTMLElement, ids: readonly string[]) => {
  for (const id of ids) act(() => tree.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })))
}
const bulkButton = (tree: HTMLElement, label: string) =>
  [...tree.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find(one => one.textContent === label)!

it('asks once, naming how many go and which stay and why, then moves only those', async () => {
  const rows = [summary({ id: 'goes', runtime: runtimeId('Trashing') }), summary({ id: 'erased', runtime: runtimeId('Erasing') }),
    summary({ id: 'refused', runtime: runtimeId('Refusing') }), changedAgents(summary({ id: 'linked', runtime: runtimeId('Trashing') })),
    summary({ id: 'orphan', runtime: runtimeId('Gone') })]
  const remove = vi.fn(async () => ({ disposition: 'trash' as const }))
  const view = treeWith([], rows, [], {}, undefined, null, new Map(), { deleteSession: remove })
  view.update({ runtimes: agents({ Trashing: 'trash', Erasing: 'erase', Refusing: false }) })
  pickRows(view.container, rows.map(row => row.id))
  const button = bulkButton(view.container, 'Delete')
  expect(button.disabled).toBe(false)
  act(() => button.click())
  expect(remove).not.toHaveBeenCalled()
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Delete 1 of 5 conversations everywhere?')
  expect(dialog.textContent).toContain('1 moves to the Trash.')
  expect(dialog.textContent).toContain('4 stay:')
  expect([...dialog.querySelectorAll('li')].map(line => line.textContent).sort()).toEqual([
    'erased · Erasing erases it for good, so delete it there.',
    'linked · A chat that changed agents can’t be deleted yet.',
    'orphan · This conversation’s runtime is unavailable.',
    'refused · Refusing doesn’t support deletion.',
  ])
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Move to Trash')!.click())
  expect(remove.mock.calls).toEqual([['goes', 'Trashing']])
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  // What stayed is still chosen, so Archive is one press away.
  for (const id of ['erased', 'refused', 'linked', 'orphan']) {
    expect(view.container.querySelector(`button[aria-label="${id}"]`)!.getAttribute('aria-pressed')).toBe('true')
  }
})

it.each([
  ['their agents cannot', { one: 'erase', two: false } as const, [], 'Their agents can’t move them to the Trash. Archive them instead.'],
  ['their agents are unavailable', {}, [], 'Their agents are unavailable. Archive them instead.'],
  ['all changed agents', { one: 'trash', two: 'trash' } as const, ['one', 'two'], 'Chats that changed agents can’t be deleted yet.'],
  ['one changed agents', { one: 'trash', two: 'erase' } as const, ['one'], 'None can be deleted. To Archive the rest, unselect chats that changed agents.'],
])('keeps Delete off when none can go, and says why: %s', async (_, capabilities, linked, line) => {
  const rows = ['one', 'two'].map(id => summary({ id, runtime: runtimeId(id) }))
    .map(row => (linked as readonly string[]).includes(row.id) ? changedAgents(row) : row)
  const view = treeWith([], rows)
  view.update({ runtimes: agents(capabilities) })
  pickRows(view.container, ['one', 'two'])
  const button = bulkButton(view.container, 'Delete')
  expect(button.disabled).toBe(true)
  // A greyed button takes no pointer, so the hover line sits around it.
  expect(button.parentElement!.title).toBe(line)
  expect(button.getAttribute('aria-description')).toBe(line)
  await act(async () => view.container.querySelector<HTMLButtonElement>('button[aria-label="one"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.querySelector('[data-menu-label]')?.textContent === 'Delete')!
  expect(item.querySelector('[data-menu-hint]')?.textContent).toBe(line)
})

it('toggles focused rows with Shift+Space and Cmd+Space and limits aria-pressed to a selection', () => {
  const rows = ['one', 'two'].map(id => summary({ id }))
  const view = treeWith([], rows)
  const button = (id: string) => view.container.querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`)!
  expect(button('one').hasAttribute('aria-pressed')).toBe(false)
  act(() => button('one').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ', shiftKey: true })))
  expect(button('one').getAttribute('aria-pressed')).toBe('true')
  expect(button('two').getAttribute('aria-pressed')).toBe('false')
  act(() => button('two').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: ' ', metaKey: true })))
  expect(view.container.querySelectorAll('[data-multi-selected]')).toHaveLength(2)
  expect(view.store.openSession).not.toHaveBeenCalled()
  act(() => button('one').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
  expect(button('one').hasAttribute('aria-pressed')).toBe(false)
})

it('never shows New for the adjacent conversation on screen', () => {
  const row = summary({ id: 'visible', lastCompletedAt: 20, lastOpenedAt: 10 })
  const view = treeWith([], [row])
  view.update({ adjacentSession: { key: sessionKey(row.runtime, row.id), subject: 'session:agent:main', loading: false, error: null } })
  expect(view.container.querySelector('[aria-label="New"]')).toBeNull()
  view.update({ adjacentSession: null })
  expect(view.container.querySelector('[aria-label="New"]')).not.toBeNull()
})

it('allows explicit cleanup of a stopped protected Run from the Team menu only after confirmation', async () => {
  const board = room({ id: 'protected-stop-menu', name: 'Build' })
  const stopFlowExecution = vi.fn(async () => ({}) as never)
  const view = treeWith([board], [], [], {}, undefined, null, new Map([[board.id, triggerGoalView(board)]]), { stopFlowExecution })
  view.update({ flowExecutions: new Map([['protected-run', { id: 'protected-run', goal: board.id, state: 'stopped', canStop: true, rounds: [],
    document: { format: 'agents', flow: { version: 2, name: 'Build', roles: [], rules: [], inputs: [], seed: { role: 'builder', title: 'Build' }, messaging: 'board-only', wait: 240 } },
  } as unknown as FlowExecution]]) })
  act(() => roomRow(view.container, board.name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(one => one.querySelector('[data-menu-label]')?.textContent === 'Stop run…')!
  expect(action.getAttribute('aria-disabled')).not.toBe('true')
  act(() => action.click())
  expect(stopFlowExecution).not.toHaveBeenCalled()
  const dialog = document.querySelector('[role="alertdialog"]')!
  expect(dialog.textContent).toContain('Finish stopping this Run?')
  await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === 'Stop run')!.click())
  expect(stopFlowExecution).toHaveBeenCalledExactlyOnceWith('protected-run', 'You stopped this Run. No further step starts.')
})

it('lists switched native sessions once under the original title and current agent', async () => {
  const store = new AppStore('ws://localhost:0/')
  const first = { runtime: runtimeId('first'), sessionId: sessionId('one') }
  const last = { runtime: runtimeId('last'), sessionId: sessionId('two') }
  const conversation = { conversationId: 'exchange', segments: [first, last] }
  const rows = conversation.segments.map((segment, i): SessionSummary => ({ ...segment, id: segment.sessionId, conversation,
    title: i ? 'Continuation' : 'Original question', cwd: '/project', createdAt: i, updatedAt: i, status: { type: 'idle' } }))
  Object.assign(store.getSnapshot(), { status: 'open', activeRuntime: first.runtime, workspace: { path: '/project', name: 'project' },
    runtimes: conversation.segments.map(({ runtime }) => ({ id: runtime, presentation: { name: runtime }, capabilities: {} })) })
  const notify = (store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification
  act(() => notify({ method: 'session/indexChanged', params: { upserted: rows, removed: [] } } as WireNotification))
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>))
  const entries = container.querySelectorAll('[data-region="session-row"]')
  expect(entries).toHaveLength(1)
  expect(entries[0]?.getAttribute('data-session-key')).toBe(sessionKey(first.runtime, first.sessionId))
  expect(entries[0]?.textContent).toContain('Original question')
  expect(entries[0]?.querySelector('[aria-label="last"]')).not.toBeNull()
})

it('says how long ago a conversation was last active on its row\'s hover, with no visible column (blind test round 23)', () => {
  const owner = runtimeId('agent')
  const hour = 60 * 60 * 1000
  const row: SessionSummary = { runtime: owner, id: sessionId('dated'), title: 'Dated task', cwd: '/repo', createdAt: 0, updatedAt: 10 * hour, status: { type: 'notLoaded' } }
  const runtime = { id: owner, presentation: { name: 'Agent' }, capabilities: { listHistory: true } } as unknown as RuntimeInfo
  const snapshot = { ...emptySnapshot(), history: [row], runtimes: [runtime] }
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => root.render(<StoreProvider store={store}><SessionTree now={13 * hour} /></StoreProvider>))
  const button = container.querySelector<HTMLButtonElement>('[data-region="session-row"] [data-left-row] button')!
  expect(button.title.split(' · ')).toContain('3h ago')
  expect(button.textContent).not.toContain('3h ago')
})

// Blind test round 25 (G9): two conversations started side by side were both
// named "Sleep 20 seconds test" by their agent and could not be told apart.
// The later one is numbered in the list; the first keeps its name.
it('numbers a later conversation whose name repeats a sibling’s in the same project', () => {
  const first = summary({ id: 'session-a', title: 'session-sleep test', createdAt: 10, updatedAt: 30 })
  const second = summary({ id: 'session-b', title: 'session-sleep test', createdAt: 20, updatedAt: 40 })
  const other = summary({ id: 'session-c', title: 'session-other', createdAt: 5, updatedAt: 5 })
  const { container: tree } = treeWith([], [first, second, other])
  expect(rowTitles(tree)).toEqual(['session-sleep test (2)', 'session-sleep test', 'session-other'])
})

// A race's rows read the same, and the name is what clips.
it('says which agent each of a race’s alike rows is, on the label’s own line', () => {
  const alpha = { id: 'alpha', name: 'Alpha', capabilities: {}, presentation: { name: 'Alpha' } } as unknown as RuntimeInfo
  const beta = { id: 'beta', name: 'Beta', capabilities: {}, presentation: { name: 'Beta' } } as unknown as RuntimeInfo
  const raced = (id: string, runtime: RuntimeInfo, createdAt: number) => ({
    id, runtime: runtime.id, title: null, preview: 'Add a day-to-night sky cycle',
    cwd: `/repo/${id}`, repo: { root: '/repo', worktree: true }, status: { type: 'idle' }, createdAt, updatedAt: createdAt, archived: false,
  } as unknown as SessionSummary)
  const snapshot = { ...emptySnapshot(), status: 'open', activeRuntime: alpha.id, runtimes: [alpha, beta],
    history: [raced('race-a', alpha, 1), raced('race-b', beta, 2)] } as AppSnapshot
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot } as unknown as AppStore
  act(() => { root.render(<StoreProvider store={store}><SessionTree now={3} /></StoreProvider>) })
  const rows = [...container.querySelectorAll<HTMLElement>('[data-region="session-row"] [data-left-row]')]
  expect(rows).toHaveLength(2)
  const badges = rows.map((row) => row.querySelector('[data-left-badge]')?.textContent)
  expect(badges.sort()).toEqual(['Alpha', 'Beta'])
  // The word replaces the number, which clipped away with the name.
  expect(rows.some((row) => row.textContent?.includes('(2)'))).toBe(false)
})

// M25: the orange dot on a row waiting on an approval said nothing of what for.
it('says a row waits for an approval, in words a screen reader hears', () => {
  const one = summary({ id: 'asks' })
  const { update } = treeWith([], [one], [one])
  update({ approvals: [{ key: sessionKey(one.runtime, one.id), approval: {} }] as unknown as AppSnapshot['approvals'] })
  const row = container.querySelector('[data-region="session-row"] [data-left-row]')!
  expect(row.querySelector('[data-left-mark]')?.getAttribute('aria-label')).toBe('Waiting for your approval')
  expect(row.querySelector('button')!.title).toContain('Waiting for your approval. Open it to allow or decline.')
})

it('marks a server failure only when it was not a requested stop', () => {
  const one = summary({ id: 'server', status: { type: 'idle' } })
  const key = sessionKey(one.runtime, one.id)
  const { update } = treeWith([], [one])
  const task = { id: 'web', label: 'web', server: { name: 'web', url: null }, kind: 'command' as const, stoppable: false, exitCode: 143 }
  const mark = () => container.querySelector('[data-region="session-row"] [data-left-mark]')?.getAttribute('aria-label')
  update({ tasks: new Map([[key, [{ ...task, state: 'failed' }]]]) })
  expect(mark()).toBe('Background task failed')
  update({ tasks: new Map([[key, [{ ...task, state: 'stopped' }]]]) })
  expect(mark()).not.toBe('Background task failed')
})

it('clears a command failure from the sidebar when its turn completes', () => {
  const one = summary({ id: 'retry-check', status: { type: 'idle' } })
  const key = sessionKey(one.runtime, one.id)
  const startedAt = 1_800_000_000_000
  const command: CommandItem = { id: itemId('check'), type: 'command', command: 'pnpm test', cwd: one.cwd,
    origin: 'agent', status: 'failed', actions: [], exitCode: 1 }
  const turn = { id: turnId('reply'), startedAt, items: [command] }
  const live: Session = { ...one, turns: [{ ...turn, status: 'inProgress' }], itemsLoaded: true }
  const { update } = treeWith([], [one], [live])
  const task = { id: 'check', itemId: command.id, label: 'Check the build', kind: 'command' as const,
    state: 'failed' as const, stoppable: false, endedAt: startedAt + 2 }
  update({ tasks: new Map([[key, [task]]]) })
  const row = container.querySelector<HTMLButtonElement>('[data-region="session-row"] button')!
  expect(row.title).toContain('Background task failed')

  update({ sessions: new Map([[key, { ...live, turns: [{ ...turn, status: 'completed', completedAt: startedAt + 3 }] }]]) })
  expect(row.title).not.toContain('Background task failed')

  update({ tasks: new Map([[key, [{ ...task, endedAt: startedAt + 4 }]]]) })
  expect(row.title).toContain('Background task failed')
})

it('distinguishes a failed background task from a pending approval', () => {
  const one = summary({ id: 'build', status: { type: 'idle' } })
  const key = sessionKey(one.runtime, one.id)
  const live = { ...one, turns: [{ id: 'reply', status: 'completed', items: [
    { id: 'answer', type: 'assistantMessage', text: 'The report is ready. Anything else?' },
  ] }] } as unknown as Session
  const { update } = treeWith([], [one], [live])
  update({ tasks: new Map([[key, [{ id: 'check', label: 'Check the build', kind: 'command', state: 'failed', stoppable: false }]]]) })
  const mark = () => container.querySelector('[data-region="session-row"] [data-left-mark]')
  expect(mark()?.getAttribute('aria-label')).toBe('Background task failed')
  expect(mark()?.getAttribute('title')).toContain('Background task failed')
  update({ approvals: [{ key, approval: {} }] as unknown as AppSnapshot['approvals'] })
  expect(mark()?.getAttribute('aria-label')).toBe('Waiting for your approval')
})

it('offers Mark as unread only on a conversation that finished a turn and is not already new', async () => {
  const store = new AppStore('ws://localhost:0/')
  const runtime = runtimeId('demo')
  const info = { id: runtime, presentation: { name: 'Demo' }, capabilities: {} } as RuntimeInfo
  const row = (id: string, extra: Partial<SessionSummary>) =>
    ({ id: sessionId(id), runtime, title: `Title ${id}`, preview: null, cwd: '/project', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, archived: false, ...extra }) as SessionSummary
  Object.assign(store.getSnapshot(), { status: 'open', activeRuntime: runtime, runtimes: [info], workspace: { path: '/project', name: 'project' },
    history: [row('seen', { lastCompletedAt: 5, lastOpenedAt: 6 }), row('fresh', { lastCompletedAt: 7, lastOpenedAt: 6 }), row('never', {}),
      row('switched', { lastCompletedAt: 5, lastOpenedAt: 6 }), row('newest', {})],
    // Changed agents, and the new one has not finished a turn yet.
    conversationLineages: new Map(['switched', 'newest'].map(id => [sessionKey(runtime, sessionId(id)),
      { conversationId: 'c1', segments: [{ runtime, sessionId: sessionId('switched') }, { runtime, sessionId: sessionId('newest') }] }])) })
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async () => null) as never)
  await act(async () => root.render(<StoreProvider store={store}><SessionTree now={10} /></StoreProvider>))
  const items = (title: string): string[] => {
    const menu = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(button => button.getAttribute('aria-label')?.includes(title))!
    act(() => menu.click())
    const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(item => item.textContent?.trim() ?? '')
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    return labels
  }
  expect(items('Title fresh')).not.toContain('Mark as unread')
  expect(items('Title never')).not.toContain('Mark as unread')
  expect(items('Title switched')).not.toContain('Mark as unread')
  const labels = items('Title seen')
  expect(labels).toContain('Mark as unread')
  const menu = [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')].find(button => button.getAttribute('aria-label')?.includes('Title seen'))!
  act(() => menu.click())
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.includes('Mark as unread'))!.click())
  expect(request).toHaveBeenCalledWith('session/markUnread', { runtime, sessionId: 'seen' })
})

it('shows a neutral quiet mark on the original row, below waiting, failed and folder gone', () => {
  const first = summary({ id: 'first', runtime: runtimeId('fixture') })
  const last = summary({ id: 'last', runtime: runtimeId('second-fixture'), status: { type: 'active' }, quietSince: 1 })
  const rootKey = sessionKey(first.runtime, first.id), activeKey = sessionKey(last.runtime, last.id)
  const lineage = { conversationId: 'linked', segments: [{ runtime: first.runtime, sessionId: first.id }, { runtime: last.runtime, sessionId: last.id }] } as ConversationLineage
  const view = treeWith([], [first, last], [], { pinnedSessions: [rootKey] }, undefined, null, new Map(), {}, 12 * 60_000 + 1)
  view.update({ conversationLineages: new Map([[rootKey, lineage], [activeKey, lineage]]) })
  const byKey = (key: string) => [...view.container.querySelectorAll<HTMLElement>('[data-session-key]')]
    .find(row => row.dataset.sessionKey === key)
  const mark = () => byKey(rootKey)?.querySelector('[data-left-mark]')
  expect(mark()?.getAttribute('aria-label')).toBe('Quiet')
  expect(mark()?.getAttribute('title')).toBe('No activity for 12 min. It may still be working. Open it to check.')
  expect(byKey(rootKey)?.querySelector('button')?.title).toContain('No activity for 12 min.')
  expect(byKey(activeKey)).toBeUndefined()
  expect(view.container.querySelector('[aria-label="Needs you"]')).toBeNull()

  view.update({ history: [first, { ...last, status: { type: 'error' } }] })
  expect(mark()?.getAttribute('aria-label')).toBe('Failed')
  view.update({ history: [first, last], foldersGone: new Map([[first.cwd, 'Folder no longer exists.']]) })
  expect(mark()?.getAttribute('aria-label')).toContain('Folder no longer exists.')
  view.update({ queues: new Map([[activeKey, { status: 'paused', messages: [] }]]) })
  expect(mark()?.getAttribute('aria-label')).toBe('Needs you')
})

it('marks a chat whose merge stopped as needing the person, says what for, and lets a running turn come first', () => {
  const row = summary({ id: 'merge' })
  const key = sessionKey(row.runtime, row.id)
  const view = treeWith([], [row], [])
  const mark = () => [...view.container.querySelectorAll<HTMLElement>('[data-session-key]')].find(one => one.dataset.sessionKey === key)?.querySelector('[data-left-mark]')
  const merge = { path: row.cwd, base: 'main', branch: 'harnessdesk/parser', at: 1 }
  view.update({ merges: new Map([[key, { ...merge, phase: 'waiting' }]]) })
  expect(mark()).toBeFalsy()
  view.update({ merges: new Map([[key, { ...merge, phase: 'stopped', reason: 'Not merged into main: 1 file still had conflicts.' }]]) })
  expect(mark()?.getAttribute('aria-label')).toBe('The merge you asked for stopped')
  expect(mark()?.getAttribute('title')).toBe('The merge you asked for stopped. Open it to see why.')
  view.update({ history: [{ ...row, status: { type: 'active' } }] })
  expect(mark()?.getAttribute('aria-label')).toBe('Working')
})

it('shows the live clear even when a sidebar result still carries a quiet timestamp', () => {
  const row = summary({ id: 'quiet-hit', status: { type: 'active' }, quietSince: 1 })
  const key = sessionKey(row.runtime, row.id)
  const view = treeWith([], [row], [], { pinnedSessions: [key] }, undefined, null, new Map(), {}, 12 * 60_000 + 1)
  const quiet = () => view.container.querySelector('[data-left-mark][aria-label="Quiet"]')
  expect(quiet()).not.toBeNull()
  view.update({ sessions: new Map([[key, { ...row, quietSince: undefined, turns: [] } as unknown as Session]]) })
  expect(quiet()).toBeNull()
})

describe('a project that only chats that changed agents still hold', () => {
  const changed = (id: string, cwd: string) => ({
    ...summary({ id, cwd }),
    conversation: { conversationId: id, segments: [{ runtime: runtimeId('codex'), sessionId: sessionId(`${id}-earlier`) }, { runtime: runtimeId('codex'), sessionId: sessionId(id) }] },
  })
  const projects = (tree: HTMLElement): string[] => [...tree.querySelectorAll<HTMLElement>('[data-project-root]')].map(one => one.dataset.projectRoot!)
  const otherRow = (tree: HTMLElement) => [...tree.querySelectorAll('button')].find(one => one.textContent?.startsWith('Other projects'))
  /* What the sidebar holds after Remove, and after a restart: the history, and no saved folder that names the project. */
  const draw = (rows: readonly SessionSummary[], saved: readonly string[] = [], prefs: Partial<AppSnapshot['listPrefs']> = {}) => {
    const view = treeWith([], rows, [], prefs)
    view.update({ workspace: null, workspaces: saved.map(path => ({ path, name: path, lastOpenedAt: 1 })) })
    return view
  }

  it('waits under Other projects even when it is the only one', () => {
    const shut = draw([changed('kept', '/work/removed')])
    expect(otherRow(shut.container)).toBeDefined()
    expect(projects(shut.container)).toEqual([])
    const open = draw([changed('kept', '/work/removed')], [], { othersOpen: true })
    expect(projects(open.container)).toEqual(['/work/removed'])
    expect(open.container.querySelector('[data-session-key]')).not.toBeNull()
  })

  it('does not count toward the two that are always shown', () => {
    const view = draw([changed('kept', '/work/removed'), summary({ id: 'a', cwd: '/work/a' }), summary({ id: 'b', cwd: '/work/b' })])
    expect([...projects(view.container)].sort()).toEqual(['/work/a', '/work/b'])
    expect(otherRow(view.container)).toBeDefined()
  })

  it.each([
    { case: 'three or more projects are listed', rows: [changed('kept', '/work/removed'), ...['a', 'b', 'c'].map(id => summary({ id, cwd: `/work/${id}` }))], saved: [] },
  ])('stays there when $case', ({ rows, saved }) => {
    expect(projects(draw(rows, saved).container)).not.toContain('/work/removed')
  })

  it.each([
    { case: 'a saved folder names it again', rows: [changed('kept', '/work/removed')], saved: ['/work/removed'], prefs: {} },
    { case: 'an ordinary chat is beside it', rows: [changed('kept', '/work/removed'), summary({ id: 'plain', cwd: '/work/removed' })], saved: [], prefs: {} },
    { case: 'the person pins it again', rows: [changed('kept', '/work/removed')], saved: [], prefs: { pinned: ['/work/removed'] } },
  ])('is shown as any project when $case', ({ rows, saved, prefs }) => {
    const view = draw(rows, saved, prefs)
    expect(projects(view.container)).toEqual(['/work/removed'])
    expect(otherRow(view.container)).toBeUndefined()
  })

  it('opens Other projects for the chat of it that is on screen', () => {
    const kept = changed('kept', '/work/removed')
    const view = treeWith([], [kept], [], {}, undefined, sessionKey(kept.runtime, kept.id))
    view.update({ workspace: null, workspaces: [] })
    view.update({ activeSessionKey: null })
    vi.mocked(view.store.setOthersOpen).mockClear()
    view.update({ activeSessionKey: sessionKey(kept.runtime, kept.id) })
    expect(view.store.setOthersOpen).toHaveBeenCalledWith(true)
  })
})

it('shows the first ask with a working mark and hands the row over to the real chat once', () => {
  const view = treeWith([])
  const first = { text: 'Fix the parser', project: '/repo', runtime: runtimeId('demo') }
  view.update({ draftsStarting: new Map([[0, first]]) })
  const rows = () => view.container.querySelectorAll('button[aria-label="Fix the parser"]')
  expect(rows()).toHaveLength(1)
  expect(rows()[0]?.parentElement?.querySelector('[aria-label="Working"]')).not.toBeNull()
  expect(view.container.textContent).not.toContain('No conversations yet')
  const chat: Session = {
    id: sessionId('new-chat'), runtime: first.runtime, cwd: '/repo', preview: 'Fix the parser',
    createdAt: 3, updatedAt: 3, status: { type: 'idle' }, turns: [], itemsLoaded: true,
  }
  const key = sessionKey(chat.runtime, chat.id)
  view.update({ draftsStarting: new Map([[0, { ...first, session: key }]]), sessions: new Map([[key, chat]]) })
  expect(rows()).toHaveLength(1)
  expect(rows()[0]?.parentElement?.querySelector('[aria-label="Working"]')).not.toBeNull()
})

it.each(['project', 'Chats'] as const)('keeps the first row in its final place in %s', (place) => {
  const inChats = place === 'Chats'
  const folder = inChats ? '/chats' : '/repo'
  const older = summary({ id: 'older-start', cwd: folder, title: 'Review checklist', updatedAt: 1 })
  const pin = summary({ id: 'pin-start', cwd: folder, title: 'Release notes', updatedAt: 0 })
  const made = summary({ id: 'just-started', cwd: folder, title: 'Fix the parser', updatedAt: 3 })
  const key = sessionKey(made.runtime, made.id)
  const team = room({ id: 'release-team', name: 'Release Team', updatedAt: 4 })
  const toggle = vi.fn((root: string) => view.update({
    listPrefs: { ...view.store.getSnapshot().listPrefs, collapsed: view.store.getSnapshot().listPrefs.collapsed.filter(path => path !== root) },
  }))
  const view = treeWith(inChats ? [] : [team], [older, pin], [],
    { collapsed: ['/repo'], pinnedSessions: [sessionKey(pin.runtime, pin.id)] },
    undefined, null, new Map(), { toggleCollapsed: toggle })
  if (inChats) view.update({ workspace: null, workspaces: [], chatsFolderRoots: [folder] })
  const order = () => [...view.container.querySelectorAll('button')].map(one => (one.getAttribute('aria-label') ?? one.textContent?.trim())?.replace(/^Room /, ''))
    .filter(name => ['Release notes', 'Release Team', 'Fix the parser', 'Review checklist'].includes(name ?? ''))
  const start = { text: 'Fix the parser', runtime: made.runtime, pane: 'p1', project: inChats ? undefined : folder, pressedAt: 2 }
  const tree = view.container.querySelector('[data-region="session-tree"]')!
  act(() => tree.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  view.update({ draftsStarting: new Map([[0, start]]) })
  const during = order()
  expect(during).toContain('Fix the parser')
  if (!inChats) expect(view.store.getSnapshot().listPrefs.collapsed).toEqual([])
  else expect(view.container.querySelector('[data-no-folder] button[aria-label="Fix the parser"]')).not.toBeNull()
  view.update({ draftsStarting: new Map([[0, { ...start, session: key }]]), history: [made, older, pin] })
  expect(order()).toEqual(during)
  view.update({ draftsStarting: new Map(), activeSessionKey: key })
  expect(order()).toEqual(during)
  expect(during).toEqual(inChats ? ['Release notes', 'Fix the parser', 'Review checklist']
    : ['Release notes', 'Release Team', 'Fix the parser', 'Review checklist'])
})


const buttonsForHandoff = (view: ReturnType<typeof treeWith>) => [...view.container.querySelectorAll<HTMLButtonElement>(
  '[data-starting-row] [data-slot="sidebar-menu-button"], [data-session-key] [data-slot="sidebar-menu-button"]',
)]

it.each([false, true])('keeps overlapping starts in press order through handoff (pointer held: %s)', (held) => {
  const view = treeWith([])
  const first = summary({ id: 'first-chat', title: 'First ask', updatedAt: 12 })
  const second = summary({ id: 'second-chat', title: 'Second ask', updatedAt: 11 })
  const firstKey = sessionKey(first.runtime, first.id)
  const secondKey = sessionKey(second.runtime, second.id)
  const before = { text: 'First ask', runtime: first.runtime, project: '/repo', pressedAt: 1, session: firstKey }
  const after = { text: 'Second ask', runtime: second.runtime, project: '/repo', pressedAt: 2, session: secondKey }
  const titles = () => buttonsForHandoff(view).map(button => button.getAttribute('aria-label'))
  const pane = view.store.getSnapshot().layout.focused
  view.update({ draftIds: new Map([[pane, 2]]), draftsStarting: new Map([[1, before], [2, after]]) })
  expect(titles()).toEqual(['Second ask', 'First ask'])
  if (held) act(() => view.container.querySelector('[data-region="session-tree"]')!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })))
  view.update({ draftsStarting: new Map([[2, after]]), history: [first], startedDraftRows: new Map([[firstKey, { draft: 1, pressedAt: 1, updatedAt: 12 }]]) })
  expect(titles()).toEqual(['Second ask', 'First ask'])
  view.update({ draftsStarting: new Map(), history: [first, second], activeSessionKey: secondKey, startedDraftRows: new Map([
    [firstKey, { draft: 1, pressedAt: 1, updatedAt: 12 }], [secondKey, { draft: 2, pressedAt: 2, updatedAt: 11 }],
  ]) })
  expect(titles()).toEqual(['Second ask', 'First ask'])
  view.update({ history: [{ ...first, updatedAt: 13 }, second] })
  expect(titles()).toEqual(held ? ['Second ask', 'First ask'] : ['First ask', 'Second ask'])
})

it('shows a matching start under an empty project with an agent filter', () => {
  const agent = runtimeId('agent')
  const view = treeWith([], [], [], { agent })
  view.update({ draftsStarting: new Map([[0, { runtime: agent, text: 'Fix the parser', project: '/repo' }]]) })
  expect(view.container.querySelector('[data-project-root="/repo"] button[aria-label="Fix the parser"]')).not.toBeNull()
  view.update({ listPrefs: { ...view.store.getSnapshot().listPrefs, agent: runtimeId('another-agent') } })
  expect(view.container.querySelector('button[aria-label="Fix the parser"]')).toBeNull()
})

it.each([0, 60])('transfers focus from the starting row with %i older chats', (count) => {
  const older = Array.from({ length: count }, (_, index) => summary({ id: `older-${index}`, updatedAt: 1 }))
  const view = treeWith([], older, [], { expandedProjects: ['/repo'] })
  const pane = view.store.getSnapshot().layout.focused
  const made = summary({ id: 'new-chat', title: 'Fix the parser', updatedAt: 3 })
  const key = sessionKey(made.runtime, made.id)
  const start = { text: made.title!, project: '/repo', pane, runtime: made.runtime, pressedAt: 2, session: key }
  view.update({ draftsStarting: new Map([[0, start]]) })
  const button = () => view.container.querySelector<HTMLButtonElement>('button[aria-label="Fix the parser"]')!
  act(() => button().focus())
  expect(document.activeElement).toBe(button())
  view.update({ activeSessionKey: key, history: [made, ...older], draftsStarting: new Map(),
    startedDraftRows: new Map([[key, { draft: 0, pressedAt: 2, updatedAt: 3 }]]) })
  expect(document.activeElement).toBe(button())
  expect(button().tabIndex).toBe(0)
  if (count) expect(button().closest('[data-virtual-project="true"]')).not.toBeNull()
})


it('leaves focus on a different row when the starting row hands over', () => {
  const older = summary({ id: 'older', title: 'Review checklist', updatedAt: 1 })
  const view = treeWith([], [older])
  const made = summary({ id: 'made', title: 'Fix the parser', updatedAt: 3 })
  const key = sessionKey(made.runtime, made.id)
  view.update({ draftsStarting: new Map([[0, { text: 'Fix the parser', runtime: made.runtime, project: '/repo', session: key }]]) })
  const other = buttonsForHandoff(view).find(button => button.getAttribute('aria-label') === older.title)!
  act(() => other.focus())
  view.update({ history: [made, older], activeSessionKey: key, draftsStarting: new Map(),
    startedDraftRows: new Map([[key, { draft: 0, pressedAt: 2, updatedAt: 3 }]]) })
  expect(document.activeElement).toBe(other)
})

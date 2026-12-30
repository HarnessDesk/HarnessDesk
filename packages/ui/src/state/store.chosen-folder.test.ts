import { beforeEach, expect, it, vi } from 'vitest'

import {
  runtimeId, sessionId, sessionKey, turnId,
  type HostMethodName, type Session, type SessionSummary, type WireNotification, type WorkspaceEntry,
} from '@harnessdesk/protocol'

import { fromAnotherFolder, latestTurnHere, missingSessionFolder, sessionFolderRecord } from '../lib/session-folders'
import type { TransportEvents } from '../lib/transport'
import { AppStore } from './store'

/**
 * Only a person choosing a folder is their word that it is the project. The window says so on the calls a person's
 * press makes and on no other, and an open conversation follows the folder the press moved it to.
 */
const runtime = runtimeId('agent')
const ID = sessionId('s1')
const KEY = sessionKey(runtime, ID)
const PROJECT = '/home/jane/storefront'
const entry: WorkspaceEntry = { path: PROJECT, realPath: PROJECT, folderIdentity: '1:2:2', name: 'storefront', lastOpenedAt: 1 }
const OLD = { path: PROJECT, identity: '1:1:1' }
const NEW = { path: PROJECT, identity: '1:2:2' }
const session = (over: Partial<Session> = {}): Session => ({
  id: ID, runtime, cwd: PROJECT, folderBinding: OLD, status: { type: 'idle' }, createdAt: 1, updatedAt: 1, turns: [], itemsLoaded: true, ...over,
})
const row = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: ID, runtime, title: 'Cart totals', preview: null, cwd: PROJECT, folderBinding: NEW, folderGone: false,
  status: { type: 'notLoaded' }, createdAt: 1, updatedAt: 1, ...over,
})

let store: AppStore
let request: ReturnType<typeof vi.fn>
beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  request = vi.fn(async (method: HostMethodName, _params?: unknown) => {
    if (method === 'workspace/open' || method === 'workspace/pick') return entry
    if (method === 'workspace/recent') return [entry]
    if (method === 'session/index') return { data: [], nextCursor: null }
    if (method.endsWith('/list')) return []
    return null
  })
  vi.spyOn(store.transport, 'request').mockImplementation(request as never)
})

/** What each `workspace/open` carried. */
const opens = () => request.mock.calls.filter(([method]) => method === 'workspace/open').map(([, params]) => params as Record<string, unknown>)

it('a person’s choice carries the mark', async () => {
  await store.openWorkspace(PROJECT, { chosen: true })
  expect(opens()[0]).toEqual({ path: PROJECT, chosen: true })
  request.mockClear()
  await store.openCheckout(PROJECT)
  expect(opens()[0]).toEqual({ path: PROJECT, chosen: true })
  request.mockClear()
  await store.reopenWorkspaceInPlace('/home/jane/other', undefined, true)
  expect(opens()[0]).toEqual({ path: '/home/jane/other', chosen: true })
})

it('the folder picker is its own method, which the host takes as the press', async () => {
  await store.pickWorkspace()
  expect(request.mock.calls.filter(([method]) => method === 'workspace/pick')).toEqual([['workspace/pick', {}]])
})

it('the window’s own opens carry no mark: a plain open, a reopen for a form, an assistant’s folder', async () => {
  await store.openWorkspace(PROJECT)
  await store.reopenWorkspaceInPlace('/home/jane/other')
  await store.goToAddedProject({ path: PROJECT, identity: '1:2:2' })
  expect(opens().length).toBeGreaterThanOrEqual(3)
  expect(opens().filter(params => 'chosen' in params)).toEqual([])
})

it('an open conversation follows the folder the press moved it to, and takes a reply again', () => {
  Object.assign(store.getSnapshot(), { sessions: new Map([[KEY, session()]]), history: [row({ folderBinding: OLD, folderGone: true, folderReplaced: true })] })
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'session/indexChanged', params: { upserted: [row({ folderSince: 100 })], removed: [] } } as WireNotification)
  const open = store.getSnapshot().sessions.get(KEY)!
  expect(open.folderBinding).toEqual(NEW)
  expect(open.folderSince).toBe(100)
  const record = sessionFolderRecord(store.getSnapshot(), open as unknown as SessionSummary)
  expect(missingSessionFolder(record, store.getSnapshot())).toBeNull()
})

it('a conversation on screen changes to Folder changed as soon as the host has measured it, though its agent has it open', () => {
  const before = row({ folderBinding: OLD, folderGone: false })
  Object.assign(store.getSnapshot(), { sessions: new Map([[KEY, session()]]), history: [before], historyIdentity: [before], retainedFolderSessions: new Set([KEY]) })
  const shown = () => missingSessionFolder(sessionFolderRecord(store.getSnapshot(), store.getSnapshot().sessions.get(KEY)! as unknown as SessionSummary), store.getSnapshot())
  expect(shown()).toBeNull()
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'session/indexChanged', params: { upserted: [row({ folderBinding: OLD, folderGone: true, folderReplaced: true })], removed: [] } } as WireNotification)
  expect(shown()).toBe('Folder changed')
})

it('an open conversation follows its folder’s birth, and its turns stay of this folder', () => {
  Object.assign(store.getSnapshot(), { sessions: new Map([[KEY, session({ folderBinding: { path: PROJECT, identity: '1:2:9' } })]]), history: [] })
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'session/indexChanged', params: { upserted: [row()], removed: [] } } as WireNotification)
  expect(store.getSnapshot().sessions.get(KEY)!.folderBinding).toEqual(NEW)
  expect(store.getSnapshot().sessions.get(KEY)!.folderSince).toBeUndefined()
})

const turn = (completedAt: number) => ({ id: turnId(`t${completedAt}`), items: [], status: 'completed' as const, diff: '--- a/x\n+++ b/x\n', completedAt })

it('a turn from before the press, or of a replaced folder, is not the present folder’s', () => {
  const snapshot = { ...store.getSnapshot(), history: [row({ folderSince: 100 })], sessions: new Map() }
  expect(fromAnotherFolder(snapshot, KEY, turn(50))).toBe(true)
  expect(fromAnotherFolder(snapshot, KEY, turn(150))).toBe(false)
  expect(latestTurnHere(snapshot, session({ turns: [turn(50)] }))).toBeUndefined()
  expect(latestTurnHere(snapshot, session({ turns: [turn(50), turn(150)] }))?.completedAt).toBe(150)
  const replaced = { ...snapshot, history: [row({ folderReplaced: true, folderGone: true })] }
  expect(fromAnotherFolder(replaced, KEY, turn(150))).toBe(true)
  expect(latestTurnHere(replaced, session({ turns: [turn(150)] }))).toBeUndefined()
})

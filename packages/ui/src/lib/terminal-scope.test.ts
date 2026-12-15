import { expect, it } from 'vitest'
import { runtimeId, sessionId, sessionKey, type SessionSummary } from '@harnessdesk/protocol'
import { destinationOf, type Destination } from '../state/destinations'
import { emptySnapshot, type AppSnapshot } from '../state/store'
import { terminalCwdForSnapshot } from './terminal-scope'

const snapshotAt = (current: Destination): AppSnapshot => {
  const base = emptySnapshot()
  return {
    ...base,
    workspace: { path: '/synthetic/project' } as NonNullable<AppSnapshot['workspace']>,
    workbench: {
      ...base.workbench,
      navigation: { ...base.workbench.navigation, current },
    },
  }
}

it('uses the conversation workspace or the folder-backed changes review', () => {
  expect(terminalCwdForSnapshot(snapshotAt(destinationOf({ kind: 'conversation', session: null })))).toBe('/synthetic/project')
  expect(terminalCwdForSnapshot(snapshotAt({
    kind: 'changes-review', root: '/synthetic/review', returnTo: { kind: 'conversation', session: null },
  }))).toBe('/synthetic/review')
})

it('uses the chosen project on page destinations', () => {
  expect(terminalCwdForSnapshot(snapshotAt({
    kind: 'settings', route: { kind: 'section', section: 'general', focus: null },
  }))).toBe('/synthetic/project')
  expect(terminalCwdForSnapshot(snapshotAt({ kind: 'dashboard', view: 'overview', scope: null }))).toBe('/synthetic/project')
})

it('uses the visibly opened project settings instead of a retained workspace', () => {
  expect(terminalCwdForSnapshot(snapshotAt({ kind: 'settings', route: { kind: 'project', root: '/synthetic/selected' } }))).toBe('/synthetic/selected')
})

it('recovers only the current window’s matching project folder and keeps a conversation’s original cwd', () => {
  const alias = '/synthetic/link', physical = '/synthetic/project'
  const base = snapshotAt({ kind: 'dashboard', view: 'overview', scope: null })
  const row: SessionSummary = { id: sessionId('chat'), runtime: runtimeId('demo'), createdAt: 1, updatedAt: 1,
    status: { type: 'idle' }, cwd: alias, folderGone: true }
  const snapshot = { ...base, workspace: { path: alias, realPath: physical, name: 'project', lastOpenedAt: 1 },
    foldersGone: new Map([[alias, 'Folder no longer exists.']]) }
  expect(terminalCwdForSnapshot({ ...snapshot, history: [row] })).toBe(physical)
  expect(terminalCwdForSnapshot({ ...snapshot, history: [{ ...row, availableProjectFolder: '/synthetic/other' }] })).toBe(physical)
  const verified = { ...snapshot, historyIdentity: [{ ...row, availableProjectFolder: physical }] }
  expect(terminalCwdForSnapshot(verified)).toBe(physical)
  expect(terminalCwdForSnapshot({ ...verified, foldersGone: new Map() })).toBe(physical)
  const key = sessionKey(row.runtime, row.id)
  expect(terminalCwdForSnapshot({ ...verified,
    workbench: snapshotAt(destinationOf({ kind: 'conversation', session: key })).workbench,
    activeSessionKey: key, sessions: new Map([[key, { ...row, turns: [], itemsLoaded: true }]]),
  })).toBeNull()
})

/* A removed worktree: the conversation says so, and its terminal is not offered
   anywhere else either — it failed with a general refusal that then followed
   the person into a healthy conversation (mara-45). */
it('offers no terminal for a conversation whose folder is gone, and one again once it is back', () => {
  const row: SessionSummary = { id: sessionId('chat'), runtime: runtimeId('demo'), createdAt: 1, updatedAt: 1,
    status: { type: 'idle' }, cwd: '/synthetic/project/.worktrees/removed' }
  const key = sessionKey(row.runtime, row.id)
  const at = {
    ...snapshotAt(destinationOf({ kind: 'conversation', session: key })),
    activeSessionKey: key, sessions: new Map([[key, { ...row, turns: [], itemsLoaded: true }]]),
  }
  expect(terminalCwdForSnapshot(at)).toBe(row.cwd)
  expect(terminalCwdForSnapshot({ ...at, foldersGone: new Map([[row.cwd, 'This worktree folder is no longer available.']]) })).toBeNull()
})

it('refuses when no project is chosen on a page, even with a retained conversation', () => {
  const snapshot = snapshotAt({ kind: 'teams', filter: 'active' })
  const sessions = new Map(snapshot.sessions).set('old' as never, { cwd: '/synthetic/old-conversation' } as never)
  expect(terminalCwdForSnapshot({ ...snapshot, sessions, activeSessionKey: 'old' as never, workspace: null })).toBeNull()
})

it('uses the active conversation’s own captured folder across a project change', () => {
  const key = sessionKey(runtimeId('demo'), sessionId('original'))
  const base = snapshotAt(destinationOf({ kind: 'conversation', session: key }))
  const row = { runtime: runtimeId('demo'), id: sessionId('original'), cwd: '/desk/chosen', createdAt: 1,
    updatedAt: 1, status: { type: 'idle' as const }, folderBinding: { path: '/desk/alpha/packages/app' } }
  const snapshot = { ...base, activeSessionKey: key, sessions: new Map([[key, { ...row, itemsLoaded: true, turns: [] }]]),
    workspace: { path: '/desk/chosen', realPath: '/desk/beta', name: 'Beta', lastOpenedAt: 2 } }
  expect(terminalCwdForSnapshot(snapshot)).toBe(row.folderBinding.path)
  const { folderBinding: _capture, ...legacy } = row
  expect(terminalCwdForSnapshot({ ...snapshot, historyIdentity: [row],
    sessions: new Map([[key, { ...legacy, itemsLoaded: true, turns: [] }]]) })).toBe(row.folderBinding.path)
})

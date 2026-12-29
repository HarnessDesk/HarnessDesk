import { expect, it } from 'vitest'
import { isChatFolder, recentWorkspace, requiresWorkspaceOpen, workspaceForActions } from './chats'
import { emptySnapshot } from '../state/snapshot'

it('groups unknown folders and recorded host allocations, including their descendants', () => {
  const folders = ['/data/chats/2026-10-16-ABC123', '/old/2026-10-15-DEF456']
  expect(isChatFolder('', folders)).toBe(true)
  expect(isChatFolder(folders[0]!, folders)).toBe(true)
  expect(isChatFolder(`${folders[0]}/notes`, folders)).toBe(true)
  expect(isChatFolder(folders[1]!, folders)).toBe(true)
  for (const project of ['/data/chats', '/data/chats/project', '/data/chats/2026-10-16-existing', '/data/chats-project']) {
    expect(isChatFolder(project, folders)).toBe(false)
  }
})

it('does not infer ownership from the configured parent or a dated name', () => {
  expect(isChatFolder('/2026-10-16-ABC123', [])).toBe(false)
  expect(isChatFolder('/project', [''])).toBe(false)
})

it('addresses an empty project by the exact package captured at open even when the alias has no history', () => {
  const workspace = { path: '/chosen', realPath: '/projects/alpha/packages/ui', name: 'chosen', lastOpenedAt: 1 }
  const snapshot = { ...emptySnapshot(), workspace }
  expect(workspaceForActions(snapshot)?.path).toBe(workspace.realPath)
  const missingAlias = { ...snapshot, foldersGone: new Map([[workspace.path, 'Gone']]) }
  expect(workspaceForActions(missingAlias)?.path).toBe(workspace.realPath)
  expect(snapshot.workspace.path).toBe('/chosen')
})

it('keeps a separately verified recent project available below an unresolved folder', () => {
  const old = { path: '/work', name: 'Work', lastOpenedAt: 1, requiresOpen: true as const }
  const child = { path: '/work/chosen', realPath: '/work/app', folderIdentity: 'child', name: 'App', lastOpenedAt: 2 }
  const current = { path: '/other', realPath: '/other', folderIdentity: 'other', name: 'Other', lastOpenedAt: 3 }
  const snapshot = { ...emptySnapshot(), workspace: current, workspaces: [current, child, old] }
  expect(requiresWorkspaceOpen(snapshot, child.realPath)).toBe(false)
  expect(requiresWorkspaceOpen(snapshot, child.path)).toBe(false)
  for (const path of [old.path, '/work/another', '/work/app/nested']) {
    expect(requiresWorkspaceOpen(snapshot, path)).toBe(true)
  }
  expect(requiresWorkspaceOpen({ ...snapshot, workspaces: [current, { ...child, folderIdentity: undefined }, old] }, child.realPath)).toBe(true)
  expect(requiresWorkspaceOpen({ ...snapshot, workspaces: [current, { ...child, requiresOpen: true }, old] }, child.realPath)).toBe(true)
})

it('refreshes known matching folders and legacy selections without borrowing a different recorded open', () => {
  const legacy = { path: '/chosen', name: 'chosen', lastOpenedAt: 1 }
  const known = { ...legacy, realPath: '/project/pkg', git: { branch: 'main' } }
  const fresh = { ...known, git: { branch: 'topic' }, lastOpenedAt: 2 }
  expect(recentWorkspace(known, [fresh])).toBe(fresh)
  expect(recentWorkspace(known, [legacy])).toBe(known)
  expect(recentWorkspace(legacy, [fresh])).toBe(legacy)
  expect(recentWorkspace(legacy, [known])).toBe(known)
  const unresolved = { ...legacy, lastOpenedAt: 2, git: { branch: 'legacy' } }
  expect(recentWorkspace(legacy, [unresolved])).toBe(unresolved)
})

it('takes the folder’s birth as the host saved it again, for the same recorded open', () => {
  const opened = { path: '/chosen', realPath: '/project', folderIdentity: '1:2:9', name: 'chosen', lastOpenedAt: 1 }
  const again = { ...opened, folderIdentity: '1:2:3' }
  expect(recentWorkspace(opened, [again])).toBe(again)
  // Opened again at another folder, the window stays with the one it has.
  expect(recentWorkspace(opened, [{ ...again, lastOpenedAt: 2 }])).toMatchObject({ path: '/project', folderIdentity: '1:2:9' })
})

it('recognizes an exact physical folder across Windows spellings and distinguishes nested packages', () => {
  const opened = { path: 'C:/chosen', realPath: 'C:/project/pkg', name: 'chosen', lastOpenedAt: 1 }
  const matching = { ...opened, realPath: 'c:\\PROJECT\\pkg', lastOpenedAt: 2 }
  expect(recentWorkspace(opened, [matching])).toBe(matching)
  const nested = { ...opened, realPath: 'C:/project/pkg/sub', lastOpenedAt: 3 }
  expect(recentWorkspace(opened, [nested])).toMatchObject({ path: opened.realPath, realPath: opened.realPath })
})

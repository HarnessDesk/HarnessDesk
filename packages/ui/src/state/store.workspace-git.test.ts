import { expect, it, vi } from 'vitest'
import type { WorkspaceEntry } from '@harnessdesk/protocol'
import { AppStore } from './store'

const main = { path: '/work/main', name: 'main', lastOpenedAt: 1, git: { branch: 'main', sha: 'unchanged' } }
const tree = { path: '/work/tree', name: 'tree', lastOpenedAt: 0, git: { branch: 'topic', sha: null } }
const status = (sha: string | null) => ({ root: tree.path, branch: 'topic', headSha: sha, files: [], ahead: 0, behind: 0 })
const rig = () => {
  const store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { workspace: main, workspaces: [main, tree] })
  return store
}

it('refreshes another checkout without switching folders or reordering recents', async () => {
  const store = rig()
  vi.spyOn(store.transport, 'request').mockResolvedValue(status('beef123') as never)
  await store.refreshWorkspaceGit(tree.path)
  expect(store.getSnapshot().workspace).toBe(main)
  expect(store.getSnapshot().workspaces).toEqual([main, { ...tree, git: { branch: 'topic', sha: 'beef123' } }])
})

it('keeps the newest read when an older Git answer arrives last', async () => {
  const store = rig()
  let resolve!: (value: unknown) => void
  vi.spyOn(store.transport, 'request').mockReturnValueOnce(new Promise(done => { resolve = done }) as never)
    .mockResolvedValueOnce(status('beef123') as never)
  const old = store.refreshWorkspaceGit(tree.path)
  await store.refreshWorkspaceGit(tree.path)
  resolve(status(null))
  await old
  expect(store.getSnapshot().workspaces[1]?.git?.sha).toBe('beef123')
  expect(store.getSnapshot().workspaceGitFacts.get(tree.path)?.sha).toBe('beef123')
})

it('preserves established facts when a Git read fails', async () => {
  const store = rig()
  const snapshot = store.getSnapshot()
  vi.spyOn(store.transport, 'request').mockRejectedValue(new Error('Unavailable'))
  await store.refreshWorkspaceGit(tree.path)
  expect(store.getSnapshot()).toBe(snapshot)
})

it('retains a confirmed non-repository answer for a root absent from recents', async () => {
  const store = rig()
  vi.spyOn(store.transport, 'request').mockResolvedValue(null as never)
  await store.refreshWorkspaceGit('/work/plain')
  expect(store.getSnapshot().workspaceGitFacts.has('/work/plain')).toBe(true)
  expect(store.getSnapshot().workspaceGitFacts.get('/work/plain')).toBeNull()
})

it('retains the open repository facts when another folder heads recents', async () => {
  const store = rig()
  vi.spyOn(store.transport, 'request').mockResolvedValue([{ ...tree }, { ...main, git: null }] as never)
  await store.loadWorkspaces()
  expect(store.getSnapshot().workspace?.git).toEqual(main.git)
})

const alias = '/work/chosen'
const selected = (realPath: string, lastOpenedAt: number): WorkspaceEntry => ({
  path: alias, realPath, name: 'chosen', lastOpenedAt, git: { branch: realPath, sha: null },
})
const alpha = selected('/work/alpha', 1), beta = selected('/work/beta', 2)

it('drops a pending Git answer when the recent folder becomes unresolved', async () => {
  const store = rig()
  let finish!: (value: unknown) => void
  const request = vi.spyOn(store.transport, 'request').mockReturnValue(new Promise(resolve => { finish = resolve }) as never)
  const pending = store.refreshWorkspaceGit(alias)
  Object.assign(store.getSnapshot(), { workspaces: [{ path: alias, name: 'chosen', lastOpenedAt: 1, requiresOpen: true }] })
  finish(status('1234567'))
  expect(await pending).toBe(false)
  expect(store.getSnapshot().workspaceGitFacts.has(alias)).toBe(false)
  expect(await store.armWorktree(alias, 'topic')).toBe(false)
  expect(request).toHaveBeenCalledTimes(1)
})

it('keeps an unresolved legacy alias in recents until the person opens it', async () => {
  const store = new AppStore('ws://localhost:0/')
  const old = { path: alias, name: 'chosen', lastOpenedAt: 1, requiresOpen: true }
  let selected = false
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'workspace/recent') return [selected ? beta : old]
    if (method === 'workspace/open') { selected = true; return beta }
    return []
  }) as never)
  await store.loadWorkspaces()
  expect(store.getSnapshot().workspaces).toEqual([old])
  expect(store.getSnapshot().workspace).toBeNull()
  expect(await store.openWorkspace(alias)).toBe(true)
  expect(store.getSnapshot().workspace).toEqual(beta)
})

it('keeps the current project and its panes when another window explicitly rebinds its alias', async () => {
  const store = rig()
  Object.assign(store.getSnapshot(), { workspace: alpha, workspaces: [alpha] })
  const historical = { ...alpha, path: alpha.realPath!, name: 'alpha', git: null }
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) =>
    method === 'workspace/recent' ? [beta, historical] : method === 'workspace/open' ? beta : []) as never)
  store.openDefaultView({ kind: 'git', root: alpha.realPath! })
  const workbench = store.getSnapshot().workbench
  await store.loadWorkspaces()
  expect(store.getSnapshot().workspace).toMatchObject({ path: alpha.realPath, realPath: alpha.realPath, git: alpha.git })
  expect(store.getSnapshot().workbench).toBe(workbench)
  expect(store.getSnapshot().workspaces[0]).toBe(beta)
  await store.openWorkspace(alias)
  expect(store.getSnapshot().workspace).toEqual(beta)
})

it('a recent read started before an explicit open cannot remove the newly opened spelling', async () => {
  const store = rig()
  Object.assign(store.getSnapshot(), { workspace: alpha })
  let finish!: (entries: WorkspaceEntry[]) => void, first = true
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'workspace/open') return beta
    if (method !== 'workspace/recent') return []
    if (!first) return [beta]
    first = false
    return new Promise<WorkspaceEntry[]>(done => { finish = done })
  }) as never)
  const late = store.loadWorkspaces()
  await store.openWorkspace(alias)
  finish([alpha])
  await late
  expect(store.getSnapshot().workspace).toEqual(beta)
  expect(store.getSnapshot().workspaces).toEqual([beta])
})

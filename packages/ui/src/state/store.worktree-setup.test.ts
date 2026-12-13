import { expect, it, vi } from 'vitest'
import { runtimeId } from '@harnessdesk/protocol'
import { AppStore } from './store'

it('creates the armed checkout only on Run setup and runs through terminal/open before any agent turn', async () => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'workspace/open') return { path: '/project', name: 'project', lastOpenedAt: 1 }
    if (method === 'runtime/sessionDefaults' || method === 'worktree/list' || method === 'workspace/recent') return []
    if (method === 'worktree/create') return { path: '/project/feature', branch: 'harnessdesk/feature', isMain: false }
    if (method === 'terminal/open') return { terminalId: 'setup-pty', runtime }
    return null
  }) as never)
  await store.selectRuntime(runtime); await store.openWorkspace('/project'); store.setWindowSize(1280, 800)
  await store.armWorktree('/project', 'feature', 'development')
  expect(request.mock.calls.some(([method]) => method === 'worktree/create' || method === 'terminal/open')).toBe(false)
  const run = (store as unknown as { runWorktreeSetup?: (command: string) => Promise<boolean> }).runWorktreeSetup
  expect(run).toBeTypeOf('function')
  await run!.call(store, 'pnpm install --frozen-lockfile')
  expect(request).toHaveBeenCalledWith('worktree/create', { root: '/project', name: 'feature', base: 'development' })
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: '/project/feature', command: 'pnpm install --frozen-lockfile' }))
  expect(request.mock.calls.some(([method]) => method === 'session/create' || method === 'turn/send')).toBe(false)
  expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/project/feature' })
})

it('a late checkout cannot run setup in or repoint a newer draft', async () => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  let finish!: (value: unknown) => void
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'workspace/open') return { path: '/project', name: 'project', lastOpenedAt: 1 }
    if (method === 'runtime/sessionDefaults' || method === 'worktree/list' || method === 'workspace/recent') return []
    if (method === 'worktree/create') return new Promise(resolve => { finish = resolve })
    return null
  }) as never)
  await store.selectRuntime(runtime); await store.openWorkspace('/project'); store.setWindowSize(1280, 800)
  await store.armWorktree('/project', 'first')
  const opening = store.runWorktreeSetup('pnpm install')
  store.startDraftIn({ kind: 'worktree', root: '/project', name: 'newer' })
  finish({ path: '/project/first', branch: 'harnessdesk/first', isMain: false })
  expect(await opening).toBe(false)
  expect(request.mock.calls.some(([method]) => method === 'terminal/open')).toBe(false)
  expect(store.getSnapshot().draftPlace).toMatchObject({ name: 'newer' })
})

it('Run setup materializes the default isolated draft before any agent turn', async () => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'workspace/open') return { path: '/project', name: 'project', lastOpenedAt: 1, git: { branch: 'development', sha: 'a'.repeat(40) }, repo: { root: '/project', worktree: false } }
    if (method === 'runtime/sessionDefaults' || method === 'worktree/list' || method === 'workspace/recent') return []
    if (method === 'worktree/create') return { path: '/project/default-tree', branch: 'harnessdesk/default', isMain: false }
    if (method === 'terminal/open') return { terminalId: 'default-setup', runtime }
    return null
  }) as never)
  await store.selectRuntime(runtime); await store.openWorkspace('/project'); store.setWindowSize(1280, 800); store.newDraft()
  expect(store.getSnapshot().draftPlace).toBeNull()
  expect(await store.runWorktreeSetup('pnpm install')).toBe(true)
  expect(request).toHaveBeenCalledWith('worktree/create', expect.objectContaining({ root: '/project', fromDefault: true }))
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: '/project/default-tree', command: 'pnpm install' }))
  expect(request.mock.calls.some(([method]) => method === 'session/create' || method === 'turn/send')).toBe(false)
})

it('runs setup for an alias at the captured package and leaves its original workspace selected', async () => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  const workspace = { path: '/shortcuts/project', realPath: '/work/alpha/pkg', folderIdentity: 'alpha', name: 'project', lastOpenedAt: 1 }
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string) => {
    if (method === 'workspace/open') return workspace
    if (method === 'workspace/verifyFolder') return true
    if (method === 'workspace/recent') return [workspace]
    if (method === 'runtime/sessionDefaults' || method === 'worktree/list') return []
    if (method === 'worktree/create') return { path: '/trees/dev', branch: 'dev', isMain: false }
    if (method === 'terminal/open') return { terminalId: 'setup', runtime }
    return null
  }) as never)
  await store.selectRuntime(runtime)
  await store.openWorkspace(workspace.path)
  store.setWindowSize(1280, 800)
  await store.armWorktree(workspace.realPath, 'dev')
  expect(store.getSnapshot().workspace?.path).toBe(workspace.path)
  expect(await store.runWorktreeSetup('pwd')).toBe(true)
  expect(request).toHaveBeenCalledWith('worktree/create', { root: workspace.realPath, name: 'dev',
    expectedFolder: { path: workspace.realPath, identity: workspace.folderIdentity } })
})

it('a Run setup click on another draft starts its own setup while the first is still being created (#2560)', async () => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  const pending: ((value: unknown) => void)[] = []
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: string, params: { name?: string }) => {
    if (method === 'workspace/open') return { path: '/project', name: 'project', lastOpenedAt: 1 }
    if (method === 'runtime/sessionDefaults' || method === 'worktree/list' || method === 'workspace/recent') return []
    if (method === 'worktree/create') return new Promise(resolve => { pending.push(() => resolve({ path: `/project/${params.name}`, branch: `harnessdesk/${params.name}`, isMain: false })) })
    if (method === 'terminal/open') return { terminalId: 'setup-pty', runtime }
    return null
  }) as never)
  await store.selectRuntime(runtime); await store.openWorkspace('/project'); store.setWindowSize(1280, 800)
  await store.armWorktree('/project', 'first')
  const first = store.runWorktreeSetup('pnpm install')
  // The same draft clicked again is the same setup, not a second checkout.
  expect(store.runWorktreeSetup('pnpm install')).toBe(first)
  store.startDraftIn({ kind: 'worktree', root: '/project', name: 'newer' })
  const second = store.runWorktreeSetup('pnpm install')
  expect(second).not.toBe(first)
  const creates = () => request.mock.calls.filter(([method]) => method === 'worktree/create').map(([, params]) => (params as { name: string }).name)
  expect(creates()).toEqual(['first', 'newer'])
  for (const finish of pending) finish(undefined)
  expect(await first).toBe(false)
  expect(await second).toBe(true)
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: '/project/newer', command: 'pnpm install' }))
  expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/project/newer' })
})

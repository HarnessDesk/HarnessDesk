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
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: '/project/feature', command: ['/bin/sh', '-c', 'pnpm install --frozen-lockfile'] }))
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
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: '/project/default-tree', command: ['/bin/sh', '-c', 'pnpm install'] }))
  expect(request.mock.calls.some(([method]) => method === 'session/create' || method === 'turn/send')).toBe(false)
})

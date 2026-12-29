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

/**
 * A window on a project whose desk holds the questions it is told to, so that
 * Send can be pressed while Run setup is still making the worktree.
 */
const busyDesk = async (hold: (method: string, params: { name?: string }) => boolean, draft: 'armed' | 'automatic' = 'armed') => {
  const store = new AppStore('ws://localhost:0/'), runtime = runtimeId('alpha')
  const held: { method: string; name?: string; answer(): void; refuse(message: string): void }[] = []
  let trees = 0, chats = 0
  const request = vi.spyOn(store.transport, 'request').mockImplementation(((method: string, params: { name?: string; path?: string; options?: { cwd?: string } }) => {
    const answer = (): unknown => {
      // A Git project's draft starts in a worktree of its own without anything being armed.
      const automatic = draft === 'automatic' && params.path === '/project'
      if (method === 'workspace/open') return { path: params.path, name: 'project', lastOpenedAt: 1,
        ...(automatic ? { git: { branch: 'main', sha: 'a'.repeat(40) }, repo: { root: '/project', worktree: false } } : { git: null }) }
      if (method === 'runtime/sessionDefaults' || method === 'worktree/list' || method === 'workspace/recent') return []
      // As the host does it: a name already taken gets a number after it.
      if (method === 'worktree/create') { const taken = trees++ > 0 && params.name === 'feature'; return { path: `/trees/${params.name}${taken ? '-2' : ''}`, branch: `harnessdesk/${params.name}`, isMain: false } }
      if (method === 'terminal/open') return { terminalId: 'setup-pty', runtime }
      if (method === 'session/create') return { runtime, id: `chat-${++chats}`, cwd: params.options?.cwd, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0 }
      if (method === 'turn/queue') return { queuedId: null, sent: true }
      return null
    }
    if (!hold(method, params)) return Promise.resolve().then(answer)
    return new Promise((resolve, reject) => held.push({ method, ...(params.name ? { name: params.name } : {}), answer: () => resolve(answer()), refuse: (message) => reject(new Error(message)) }))
  }) as never)
  await store.selectRuntime(runtime); await store.openWorkspace('/project'); store.setWindowSize(1280, 800)
  if (draft === 'armed') await store.armWorktree('/project', 'feature')
  else store.newDraft()
  const asked = (method: string) => request.mock.calls.filter(([one]) => one === method).map(([, params]) => params as Record<string, unknown>)
  const order = () => request.mock.calls.map(([method]) => method as string).filter((method) => ['worktree/create', 'terminal/open', 'session/create', 'turn/queue'].includes(method))
  return { store, held, asked, order }
}
const settle = async (): Promise<void> => { for (let turn = 0; turn < 12; turn++) await new Promise((done) => setTimeout(done, 0)) }
const WORDS = [{ type: 'text', text: 'Fix the parser' }] as const

it('Send during Run setup waits for that worktree and starts in it, once, with the setup running there', async () => {
  const { store, held, asked, order } = await busyDesk((method) => method === 'worktree/create')
  const setup = store.runWorktreeSetup('pnpm install')
  const sent = store.queue(WORDS)
  await settle()
  expect(asked('session/create')).toEqual([])
  for (const one of held.splice(0)) one.answer()
  await settle()
  for (const one of held.splice(0)) one.answer()
  expect(await setup).toBe(true)
  expect(await sent).toBe(true)
  expect(order()).toEqual(['worktree/create', 'terminal/open', 'session/create', 'turn/queue'])
  expect(asked('terminal/open')).toEqual([expect.objectContaining({ cwd: '/trees/feature', command: 'pnpm install' })])
  expect(asked('session/create')).toEqual([expect.objectContaining({ options: expect.objectContaining({ cwd: '/trees/feature' }) })])
  // The terminal went with the draft into the chat it became.
  const subject = `session:${store.getSnapshot().activeSessionKey}`
  expect(Object.values(store.getSnapshot().workbench.toolOwners)).toEqual([subject])
})

it('a setup that finishes before the start reaches its worktree is still the one it starts in', async () => {
  const { store, held, asked } = await busyDesk((method) => method === 'worktree/create' || method === 'session/startRecovery/begin')
  const setup = store.runWorktreeSetup('pnpm install')
  const sent = store.queue(WORDS)
  await settle()
  held.find((one) => one.method === 'worktree/create')!.answer()
  expect(await setup).toBe(true)
  held.find((one) => one.method === 'session/startRecovery/begin')!.answer()
  await settle()
  for (const one of held.filter((entry) => entry.method === 'worktree/create').slice(1)) one.answer()
  expect(await sent).toBe(true)
  expect(asked('worktree/create')).toHaveLength(1)
  expect(asked('session/create')).toEqual([expect.objectContaining({ options: expect.objectContaining({ cwd: '/trees/feature' }) })])
})

it('a worktree the setup could not make is said by the waiting start, which keeps the message and does not hang', async () => {
  const { store, held, asked } = await busyDesk((method) => method === 'worktree/create')
  const setup = store.runWorktreeSetup('pnpm install')
  const sent = store.queue(WORDS)
  await settle()
  for (const one of held.splice(0)) one.refuse('No space left on the disk.')
  await settle()
  for (const one of held.splice(0)) one.refuse('No space left on the disk.')
  expect(await setup).toBe(false)
  expect(await sent).toBe(false)
  expect(asked('worktree/create')).toHaveLength(1)
  expect(asked('session/create')).toEqual([])
  expect(asked('terminal/open')).toEqual([])
  expect(store.getSnapshot().draftsStarting.size).toBe(0)
  expect(store.getSnapshot().notices.filter((one) => one.message === 'No space left on the disk.')).toHaveLength(1)
})

it('a start of another draft is not held up by a setup still making its worktree', async () => {
  const { store, held, asked } = await busyDesk((method, params) => method === 'worktree/create' && params.name === 'feature')
  const setup = store.runWorktreeSetup('pnpm install')
  store.newDraft()
  await store.armWorktree('/project', 'newer')
  expect(await store.queue(WORDS)).toBe(true)
  expect(asked('session/create')).toEqual([expect.objectContaining({ options: expect.objectContaining({ cwd: '/trees/newer' }) })])
  for (const one of held.splice(0)) one.answer()
  expect(await setup).toBe(false)
})

it('Stop ends the wait for a setup, which goes on and keeps its worktree', async () => {
  const { store, held, asked } = await busyDesk((method) => method === 'worktree/create')
  const setup = store.runWorktreeSetup('pnpm install')
  const sent = store.queue(WORDS)
  await settle()
  store.stopStart([...store.getSnapshot().draftsStarting.keys()][0]!)
  expect(await sent).toBe(false)
  for (const one of held.splice(0)) one.answer()
  expect(await setup).toBe(true)
  await settle()
  expect(asked('session/create')).toEqual([])
  expect(asked('session/startRecovery/takeBack')).toEqual([])
  expect(store.getSnapshot().draftPlace).toMatchObject({ kind: 'existing', path: '/trees/feature' })
})

const subjectOf = (store: AppStore): string => `session:${store.getSnapshot().activeSessionKey}`
const answer = async (held: { method: string; answer(): void }[], method: string): Promise<void> => {
  held.splice(held.findIndex((one) => one.method === method), 1)[0]!.answer()
  await settle()
}

it('Run setup pressed while a start makes its worktree runs in that one, before the chat starts in it', async () => {
  const { store, held, asked, order } = await busyDesk((method) => method === 'worktree/create')
  const sent = store.queue(WORDS)
  await settle()
  const setup = store.runWorktreeSetup('pnpm install')
  expect(store.runWorktreeSetup('pnpm install')).toBe(setup)
  await settle()
  expect(asked('worktree/create')).toHaveLength(1)
  await answer(held, 'worktree/create')
  expect(await setup).toBe(true)
  expect(await sent).toBe(true)
  expect(order()).toEqual(['worktree/create', 'terminal/open', 'session/create', 'turn/queue'])
  expect(asked('terminal/open')).toEqual([expect.objectContaining({ cwd: '/trees/feature', command: 'pnpm install' })])
  expect(asked('session/create')).toEqual([expect.objectContaining({ options: expect.objectContaining({ cwd: '/trees/feature' }) })])
  expect(Object.values(store.getSnapshot().workbench.toolOwners)).toEqual([subjectOf(store)])
})

it('Run setup pressed before a start has asked for its worktree does not ask first', async () => {
  for (const draft of ['armed', 'automatic'] as const) {
    const { store, held, asked, order } = await busyDesk((method) => method === 'session/startRecovery/begin', draft)
    const sent = store.queue(WORDS)
    await settle()
    const setup = store.runWorktreeSetup('pnpm install')
    await settle()
    expect(asked('worktree/create'), draft).toHaveLength(0)
    await answer(held, 'session/startRecovery/begin')
    expect(await setup, draft).toBe(true)
    expect(await sent, draft).toBe(true)
    expect(order(), draft).toEqual(['worktree/create', 'terminal/open', 'session/create', 'turn/queue'])
    const made = `/trees/${asked('worktree/create')[0]!['name'] as string}`
    expect(asked('terminal/open'), draft).toEqual([expect.objectContaining({ cwd: made })])
    expect(asked('session/create'), draft).toEqual([expect.objectContaining({ options: expect.objectContaining({ cwd: made }) })])
  }
})

it('a worktree the start could not make runs no setup and is asked for once', async () => {
  const { store, held, asked } = await busyDesk((method) => method === 'worktree/create')
  const sent = store.queue(WORDS)
  await settle()
  const setup = store.runWorktreeSetup('pnpm install')
  held.splice(0)[0]!.refuse('No space left on the disk.')
  expect(await setup).toBe(false)
  expect(await sent).toBe(false)
  expect(asked('worktree/create')).toHaveLength(1)
  expect(asked('terminal/open')).toEqual([])
  expect(store.getSnapshot().notices.filter((one) => one.message === 'No space left on the disk.')).toHaveLength(1)
})

it('Stop leaves the setup its worktree: it is not taken back from under it', async () => {
  const { store, held, asked } = await busyDesk((method) => method === 'worktree/create')
  const sent = store.queue(WORDS)
  await settle()
  const setup = store.runWorktreeSetup('pnpm install')
  store.stopStart([...store.getSnapshot().draftsStarting.keys()][0]!)
  expect(await sent).toBe(false)
  await answer(held, 'worktree/create')
  expect(await setup).toBe(true)
  await settle()
  expect(asked('session/startRecovery/takeBack')).toEqual([])
  expect(asked('session/create')).toEqual([])
  expect(asked('terminal/open')).toEqual([expect.objectContaining({ cwd: '/trees/feature' })])
})

it('a start that ends without asking for a worktree says the setup did not start', async () => {
  const { store, asked } = await busyDesk((method) => method === 'session/startRecovery/begin')
  const sent = store.queue(WORDS)
  await settle()
  const setup = store.runWorktreeSetup('pnpm install')
  store.stopStart([...store.getSnapshot().draftsStarting.keys()][0]!)
  expect(await sent).toBe(false)
  expect(await setup).toBe(false)
  expect(asked('worktree/create')).toEqual([])
  expect(store.getSnapshot().notices.map((one) => one.message)).toContain('Setup was not started because the chat did not start.')
})

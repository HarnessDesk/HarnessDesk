import { beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type HostMethodName, type Session, type WorkspaceEntry } from '@harnessdesk/protocol'
import { focusedPane } from './layout'
import { AppStore } from './store'

/** An assistant that opened HarnessDesk names the project it works in, and the window goes there. */

const AGENT = runtimeId('sample-agent')
const HERE: WorkspaceEntry = { path: '/work/here', name: 'here', lastOpenedAt: 2 }
const THERE: WorkspaceEntry = { path: '/work/there', name: 'there', lastOpenedAt: 1 }
const conversation = (id: string, cwd: string): Session => ({ id: sessionId(id), runtime: AGENT, cwd, title: id, status: { type: 'idle' }, turns: [], itemsLoaded: true, createdAt: 1, updatedAt: 1 })
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
let store: AppStore
let recent: () => readonly WorkspaceEntry[] | Promise<readonly WorkspaceEntry[]>
let refuse: string | null
const opened = () => vi.mocked(store.transport.request).mock.calls.filter(([name]) => name === 'workspace/open').map(([, params]) => params)

beforeEach(async () => {
  store = new AppStore('ws://localhost:0/')
  recent = () => [HERE, THERE]
  refuse = null
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { sessionId: string; path: string }) => {
    if (method === 'session/read' || method === 'session/resume') return conversation(params.sessionId, HERE.path)
    if (method === 'workspace/open') {
      if (refuse) throw new Error(refuse)
      return { ...[HERE, THERE].find(one => one.path === params.path) ?? { name: 'new', lastOpenedAt: 3 }, path: params.path }
    }
    if (method === 'workspace/recent') return recent()
    if (method === 'worktree/list') return []
    if (method === 'app/state/get') return { layouts: {} }
    return null
  }) as never)
  await store.loadPreferences()
  await store.loadWorkspaces()
  expect(store.getSnapshot().workspace?.path).toBe(HERE.path)
})

it('goes to the project, off a conversation in another one and off any other page', async () => {
  await store.openSession(sessionId('mine'), { runtime: AGENT })
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'mine'))
  store.openDestination({ kind: 'teams', filter: 'active' })
  await store.showProject(THERE.path)
  expect(opened()).toEqual([{ path: THERE.path, listed: true }])
  expect(store.getSnapshot().workspace?.path).toBe(THERE.path)
  expect(focusedPane(store.getSnapshot().layout)?.view).toEqual({ kind: 'conversation', session: null })
  expect(store.getSnapshot().workbench.navigation.current.kind).toBe('work')
})

it('leaves the window as it is when it is in that project already, in its own checkout or in one of its worktrees', async () => {
  await store.openSession(sessionId('mine'), { runtime: AGENT })
  const before = opened().length
  await store.showProject(HERE.path)
  const inside = (worktree: boolean, root = THERE.path) => Object.assign(store.getSnapshot(), { workspace: { path: '/elsewhere/part', name: 'part', lastOpenedAt: 3, repo: { root, worktree } } })
  inside(true)
  await store.showProject(THERE.path)
  // Git names a repository by its real path; the person may have opened it through a link.
  recent = () => [HERE, { ...THERE, realPath: '/physical/there', folderIdentity: 'one' }]
  inside(true, '/physical/there')
  await store.showProject(THERE.path)
  expect(opened()).toHaveLength(before)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'mine'))
  // A folder of the repository opened as a project of its own is another project.
  inside(false)
  await store.showProject(THERE.path)
  expect(opened()).toHaveLength(before + 1)
  expect(store.getSnapshot().workspace?.path).toBe(THERE.path)
})

it('shows the project’s work, not the page that was left open over it', async () => {
  await store.openCheckout(THERE.path)
  store.openDestination({ kind: 'teams', filter: 'active' })
  await store.openCheckout(HERE.path)
  await store.openCheckout(THERE.path)
  expect(store.getSnapshot().workbench.navigation.current.kind).toBe('teams')
  await store.openCheckout(HERE.path)
  await store.showProject(THERE.path)
  expect(store.getSnapshot().workspace?.path).toBe(THERE.path)
  expect(store.getSnapshot().workbench.navigation.current.kind).toBe('work')
})

it('is on the project’s work from the first, and leaves the person where they go next', async () => {
  await store.openCheckout(THERE.path)
  store.openDestination({ kind: 'teams', filter: 'active' })
  await store.openCheckout(HERE.path)
  const list = deferred<readonly WorkspaceEntry[]>()
  let reads = 0
  recent = () => ++reads > 1 ? list.promise : [HERE, THERE]
  const showing = store.showProject(THERE.path)
  await vi.waitFor(() => expect(store.getSnapshot().workspace?.path).toBe(THERE.path))
  // The list is still being read.
  expect(store.getSnapshot().workbench.navigation.current.kind).toBe('work')
  store.openDestination({ kind: 'teams', filter: 'active' })
  list.resolve([THERE, HERE])
  await showing
  expect(store.getSnapshot().workbench.navigation.current.kind).toBe('teams')
})

it('writes the saved panes only when it has changed them, for another window may have newer ones', async () => {
  const saves = async () => {
    await new Promise(done => setTimeout(done, 60)) // writes are gathered for a frame
    return vi.mocked(store.transport.request).mock.calls.filter(([method, params]) => method === 'app/state/set' && 'layouts' in (params as { patch: object }).patch).length
  }
  await store.openCheckout(THERE.path)
  store.openDestination({ kind: 'teams', filter: 'active' })
  await store.openCheckout(HERE.path)
  const before = await saves()
  await store.showProject(THERE.path)
  expect(await saves()).toBe(before + 1)
  await store.openCheckout(HERE.path)
  const settled = await saves()
  await store.showProject(THERE.path)
  expect(await saves()).toBe(settled)
})

it('gives way to where the person has gone meanwhile', async () => {
  const list = deferred<readonly WorkspaceEntry[]>()
  recent = () => list.promise
  const showing = store.showProject(THERE.path)
  await vi.waitFor(() => expect(vi.mocked(store.transport.request).mock.calls.filter(([method]) => method === 'workspace/recent').length).toBeGreaterThan(1))
  store.openDestination({ kind: 'teams', filter: 'active' })
  list.resolve([HERE, THERE])
  await showing
  expect(opened()).toEqual([])
  expect(store.getSnapshot().workbench.navigation.current.kind).toBe('teams')
})

it('never adds back a project the person closed since the assistant named it', async () => {
  recent = () => [HERE]
  await store.showProject(THERE.path)
  expect(opened()).toEqual([])
  expect(store.getSnapshot().workspace?.path).toBe(HERE.path)
  // Nor one the person has to open again themselves.
  recent = () => [HERE, { ...THERE, requiresOpen: true }]
  await store.showProject(THERE.path)
  expect(opened()).toEqual([])
})

it('waits for a window that is still starting, and is not taken back by what that window last had open', async () => {
  const fresh = new AppStore('ws://localhost:0/')
  const list = deferred<readonly WorkspaceEntry[]>()
  let reads = 0
  vi.spyOn(fresh.transport, 'connect').mockImplementation(() => {})
  vi.spyOn(fresh.transport, 'status', 'get').mockReturnValue('open')
  vi.spyOn(fresh.transport, 'request').mockImplementation((async (method: HostMethodName, params: { path: string }) => {
    if (method === 'host/hello') return { runtimes: [], capabilities: {}, home: '/home/dev', stateDir: '/home/dev/.desk' }
    if (method === 'workspace/recent') return ++reads === 1 ? list.promise : [HERE, THERE]
    if (method === 'workspace/open') return { ...THERE, path: params.path }
    if (method === 'app/state/get') return { layouts: {} }
    if (method === 'worktree/list') return []
    return null
  }) as never)
  const starting = fresh.connect().catch(() => {})
  await vi.waitFor(() => expect(reads).toBe(1))
  const showing = fresh.showProject(THERE.path)
  await Promise.resolve()
  expect(vi.mocked(fresh.transport.request).mock.calls.some(([method]) => method === 'workspace/open')).toBe(false)
  list.resolve([HERE, THERE])
  await showing
  await starting
  expect(fresh.getSnapshot().workspace?.path).toBe(THERE.path)
})

it('a folder the person has just added is opened as the one they were shown, and the window goes to it', async () => {
  const folder = { path: '/work/new', identity: 'the one shown' }
  expect(await store.goToAddedProject(folder)).toBe(true)
  expect(opened()).toEqual([{ path: folder.path, expectedFolder: folder, added: true }])
  expect(store.getSnapshot().workspace?.path).toBe(folder.path)
  refuse = 'This folder changed after it was shown.'
  expect(await store.goToAddedProject({ path: '/work/other', identity: 'gone' })).toBe(false)
  expect(store.getSnapshot().workspace?.path).toBe(folder.path)
})

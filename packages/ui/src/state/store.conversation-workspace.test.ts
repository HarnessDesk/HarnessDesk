import { beforeEach, expect, it, vi } from 'vitest'
import { runtimeId, sessionId, sessionKey, type HostMethodName, type Session, type SessionSummary, type WorkspaceEntry } from '@harnessdesk/protocol'
import { AppStore } from './store'
import { emptyWorkbench } from './workbench'
import { focusedPane, only } from './layout'
import { destinationOf, visitDestination } from './destinations'

const AGENT = runtimeId('sample-agent')
const OLD: WorkspaceEntry = { path: '/work/old', name: 'old', lastOpenedAt: 1 }
const TREE: WorkspaceEntry = { path: '/worktrees/storefront/fix', name: 'fix', lastOpenedAt: 2, repo: { root: '/work/storefront', origin: 'example.com/acme/storefront', worktree: true } }
const conversation = (id: string, cwd = TREE.path): Session => ({ id: sessionId(id), runtime: AGENT, cwd, title: id, status: { type: 'idle' }, turns: [], itemsLoaded: true, createdAt: 1, updatedAt: 1 })
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
let store: AppStore
let read: (id: string) => Session | Promise<Session>
let resume: (id: string) => Session | Promise<Session>
let open: (path: string) => WorkspaceEntry | Promise<WorkspaceEntry>
let pick: () => WorkspaceEntry | null | Promise<WorkspaceEntry | null>
const calls = (method: string) => vi.mocked(store.transport.request).mock.calls.filter(([name]) => name === method)

it('follows the selected chat’s captured directory when another project now owns its old spelling', async () => {
  const saved = { path: '/physical/original', identity: 'first' }
  const alias = '/saved/project'
  Object.assign(store.getSnapshot(), { workspace: { ...OLD, path: alias, realPath: '/physical/replacement', folderIdentity: 'next' } })
  read = id => ({ ...conversation(id, alias), folderBinding: saved })
  resume = id => conversation(id, alias)
  await store.openSession(sessionId('kept'), { runtime: AGENT })
  expect(calls('workspace/open').map(([, params]) => params)).toEqual([{ path: saved.path, expectedFolder: saved }])
  expect(store.getSnapshot().workspace?.path).toBe(saved.path)
})
beforeEach(async () => {
  store = new AppStore('ws://localhost:0/')
  Object.assign(store.getSnapshot(), { workspace: OLD, workspaces: [OLD] })
  read = id => conversation(id)
  resume = id => conversation(id)
  open = path => ({ ...TREE, path })
  pick = () => open('/work/third')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { sessionId: string; path: string }) => {
    if (method === 'session/read') return read(params.sessionId)
    if (method === 'session/resume') return resume(params.sessionId)
    if (method === 'session/restoreWorktree') return { cwd: TREE.path }
    if (method === 'workspace/open') return open(params.path)
    if (method === 'workspace/pick') return pick()
    if (method === 'workspace/recent') return [OLD, TREE]
    if (method === 'worktree/list') return []
    if (method === 'session/remove') return { undoUntil: null, warning: null }
    if (method === 'app/state/get') {
      const saved = emptyWorkbench()
      const view = { kind: 'conversation' as const, session: sessionKey(AGENT, 'saved-in-target') }
      return { layouts: { [OLD.path]: saved, [TREE.path]: { ...saved, main: only(saved.main, view), navigation: visitDestination(saved.navigation, destinationOf(view)) } } }
    }
    return null
  }) as never)
  await store.loadPreferences()
})

it('opens the worktree itself when its repository is closed, without restoring or resuming another conversation', async () => {
  const shown: string[] = []
  store.subscribe(() => { const key = store.getSnapshot().activeSessionKey; if (key) shown.push(key) })
  await store.openSession(sessionId('chosen'), { runtime: AGENT })
  expect(store.getSnapshot().workspace).toMatchObject(TREE)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'chosen'))
  expect(calls('workspace/open').map(([, params]) => params)).toEqual([{ path: TREE.path }])
  expect(calls('session/read').map(([, params]) => params)).toEqual([{ runtime: AGENT, sessionId: 'chosen', reopen: true }])
  expect(calls('session/resume')).toHaveLength(1)
  await vi.waitFor(() => expect(new Set(shown)).toEqual(new Set([sessionKey(AGENT, 'chosen')])))
})

it('keeps the current conversation when the requested project refuses a new draft', async () => {
  read = resume = id => conversation(id, OLD.path)
  await store.openSession(sessionId('kept'), { runtime: AGENT })
  open = () => { throw new Error('This project no longer exists.') }
  const draft = vi.spyOn(store, 'newDraft')
  await store.startSessionIn('/missing/project')
  expect(draft).not.toHaveBeenCalled()
  expect(store.getSnapshot().workspace?.path).toBe(OLD.path)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'kept'))
})

it.each(['open', 'recent'] as const)('keeps a newer selection when a project draft is still waiting for its %s response', async stage => {
  const opening = deferred<WorkspaceEntry>(), recent = deferred<void>()
  if (stage === 'open') open = path => path === TREE.path ? opening.promise : OLD
  else vi.spyOn(store, 'loadWorkspaces').mockImplementationOnce(() => recent.promise)
  const draft = vi.spyOn(store, 'newDraft')
  const requested = store.startSessionIn(TREE.path)
  await vi.waitFor(() => expect(stage === 'open' ? calls('workspace/open').length === 1 : store.getSnapshot().workspace?.path === TREE.path).toBe(true))
  const chosen = stage === 'open' ? OLD : TREE
  read = resume = id => conversation(id, chosen.path)
  await store.openSession(sessionId('newer'), { runtime: AGENT })
  opening.resolve(TREE)
  recent.resolve()
  await requested
  expect(draft).not.toHaveBeenCalled()
  expect(store.getSnapshot().workspace?.path).toBe(chosen.path)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'newer'))
})

it('creates one draft in the requested project after the open succeeds', async () => {
  const draft = vi.spyOn(store, 'newDraft')
  await store.startSessionIn(TREE.path)
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
  expect(draft).toHaveBeenCalledOnce()
})

it.each(['system', 'in-app'] as const)('keeps Teams open after a %s folder choice', async picker => {
  const teams = { kind: 'teams', filter: 'active' } as const
  store.openDestination(teams)
  pick = () => TREE

  const opened = picker === 'system'
    ? await store.pickWorkspace({ keepPage: teams })
    : await store.openWorkspace(TREE.path, { keepPage: teams })

  expect(opened).toBe(true)
  expect(store.getSnapshot().workspace).toMatchObject(TREE)
  expect(store.getSnapshot().workbench.navigation.current).toEqual(teams)
})

it('does not return to Teams when a native picker resolves after navigation', async () => {
  const teams = { kind: 'teams', filter: 'active' } as const
  const answer = deferred<WorkspaceEntry>()
  store.openDestination(teams)
  pick = () => answer.promise
  const picking = store.pickWorkspace({ keepPage: teams })
  const agents = { kind: 'agents', id: null } as const
  store.openDestination(agents)
  answer.resolve(TREE)
  expect(await picking).toBe(false)
  expect(store.getSnapshot().workbench.navigation.current).toEqual(agents)
  expect(store.getSnapshot().workspace).toMatchObject(OLD)
})

it.each([true, false, null])('checks the empty current project at its captured directory before starting a draft (%j)', async available => {
  const chosen = { ...OLD, path: '/shortcuts/project', realPath: '/work/alpha/package', folderIdentity: 'alpha' }
  Object.assign(store.getSnapshot(), { workspace: chosen, workspaces: [chosen] })
  const request = vi.mocked(store.transport.request).mockResolvedValueOnce(available as never)
  const draft = vi.spyOn(store, 'newDraft')
  await store.startSessionIn(chosen.realPath)
  expect(request).toHaveBeenCalledWith('workspace/verifyFolder', { folder: { path: chosen.realPath, identity: 'alpha' } })
  expect(calls('workspace/open')).toHaveLength(0)
  expect(draft).toHaveBeenCalledTimes(available === true ? 1 : 0)
  expect(store.getSnapshot().workspace).toBe(chosen)
})

it('discards a late directory check after an explicit project switch', async () => {
  const chosen = { ...OLD, path: '/shortcuts/project', realPath: '/work/alpha/package', folderIdentity: 'alpha' }
  Object.assign(store.getSnapshot(), { workspace: chosen, workspaces: [chosen] })
  const checked = deferred<boolean>()
  vi.mocked(store.transport.request).mockReturnValueOnce(checked.promise as never)
  const draft = vi.spyOn(store, 'newDraft')
  const starting = store.startSessionIn(chosen.path)
  await store.openWorkspace(TREE.path)
  checked.resolve(true)
  await starting
  expect(draft).not.toHaveBeenCalled()
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
})

it('keeps a later new-draft click in the current workspace when an earlier folder open returns', async () => {
  const older = deferred<WorkspaceEntry>()
  open = path => path === TREE.path ? older.promise : OLD
  const draft = vi.spyOn(store, 'newDraft')
  const requested = store.startSessionIn(TREE.path)
  await store.startSessionIn(OLD.path)
  older.resolve(TREE)
  await requested
  expect(draft).toHaveBeenCalledOnce()
  expect(store.getSnapshot().workspace?.path).toBe(OLD.path)
})

it('does not reopen the folder on another conversation in the same workspace', async () => {
  await store.openSession(sessionId('first'), { runtime: AGENT })
  await store.openSession(sessionId('second'), { runtime: AGENT })
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'second'))
  expect(calls('workspace/open')).toHaveLength(1)
})

it.each([{ reveal: false }, { restoring: true }, { restoring: true, reveal: false }])('background/layout reads keep the workspace (%j)', async options => {
  await store.openSession(sessionId('background'), { runtime: AGENT, ...options })
  expect(store.getSnapshot().workspace).toBe(OLD)
  expect(calls('workspace/open')).toHaveLength(0)
})

it.each(['read', 'open'] as const)('a delayed %s cannot select an older conversation or workspace', async stage => {
  const pendingRead = deferred<Session>()
  const pendingOpen = deferred<WorkspaceEntry>()
  if (stage === 'read') read = id => id === 'older' ? pendingRead.promise : conversation(id, OLD.path)
  else {
    read = id => conversation(id, id === 'older' ? TREE.path : OLD.path)
    open = path => path === TREE.path ? pendingOpen.promise : OLD
  }
  resume = id => conversation(id, id === 'older' ? TREE.path : OLD.path)
  const pending = store.openSession(sessionId('older'), { runtime: AGENT })
  if (stage === 'open') await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(1))
  await store.openSession(sessionId('newer'), { runtime: AGENT })
  pendingRead.resolve(conversation('older'))
  pendingOpen.resolve(TREE)
  await pending
  expect(store.getSnapshot().workspace).toBe(OLD)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'newer'))
})

it('uses the resumed folder when worktree recovery moves the conversation', async () => {
  resume = id => conversation(id, '/work/storefront')
  await store.openSession(sessionId('recovered'), { runtime: AGENT })
  expect(store.getSnapshot().workspace?.path).toBe('/work/storefront')
  expect(focusedPane(store.getSnapshot().layout).view).toEqual({ kind: 'conversation', session: sessionKey(AGENT, 'recovered') })
})

it('follows a worktree recreated at the same path during resume', async () => {
  let recovered = false
  open = path => {
    if (!recovered) throw new Error('The worktree has been removed.')
    return { ...TREE, path }
  }
  resume = id => { recovered = true; return conversation(id) }
  await store.openSession(sessionId('restored-tree'), { runtime: AGENT })
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'restored-tree'))
  expect(store.getSnapshot().notices).toEqual([])
})

it('reopens an explicitly recreated worktree using the folder returned by the host', async () => {
  read = id => conversation(id, `${TREE.path}/missing`)
  await expect(store.recreateWorktree(sessionKey(AGENT, 'recreated'))).resolves.toBeNull()
  expect(calls('session/resume').map(([, params]) => params)).toEqual([
    { runtime: AGENT, sessionId: 'recreated', options: { cwd: TREE.path } },
  ])
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
})

it('leaves a deleted conversation folder to the inline resume refusal', async () => {
  open = path => { throw new Error(`ENOENT: no such file or directory, stat '${path}'`) }
  const message = `Agent cannot open this conversation: its folder no longer exists (${TREE.path}).`
  resume = () => { throw Object.assign(new Error(message), { code: 'sessionFolderGone' }) }
  await store.openSession(sessionId('gone'), { runtime: AGENT })
  expect(store.getSnapshot().foldersGone.get(TREE.path)).toBe(message)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'gone'))
  expect(store.getSnapshot().notices).toEqual([])
})

it('Open again from a conversation stays on it, whatever its folder’s saved panes hold', async () => {
  open = () => { throw new Error('The project folder changed.') }
  await store.openSession(sessionId('chosen'), { runtime: AGENT })
  const chosen = sessionKey(AGENT, 'chosen')
  expect(store.getSnapshot().workspace?.path).toBe(OLD.path)
  expect(store.getSnapshot().activeSessionKey).toBe(chosen)
  open = path => ({ ...TREE, path })
  const shown = new Set<string | null>()
  store.subscribe(() => shown.add(store.getSnapshot().activeSessionKey))
  expect(await store.openWorkspace(TREE.path, { chosen: true, staysOn: chosen })).toBe(true)
  expect(calls('workspace/open').at(-1)![1]).toEqual({ path: TREE.path, chosen: true })
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
  expect(store.getSnapshot().activeSessionKey).toBe(chosen)
  await vi.waitFor(() => expect(shown).toEqual(new Set([chosen])))
})

it('Open again leaves the folder’s own panes as they are when another conversation is in front', async () => {
  expect(await store.openWorkspace(TREE.path, { chosen: true, staysOn: sessionKey(AGENT, 'beside') })).toBe(true)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'saved-in-target'))
})

it('still reports an explicit folder-open failure', async () => {
  open = () => { throw new Error('The folder is unavailable.') }
  expect(await store.openWorkspace(TREE.path)).toBe(false)
  expect(store.getSnapshot().notices).toEqual([expect.objectContaining({ message: 'The folder is unavailable.' })])
})

it('reports a folder-follow failure if resume succeeds but its workspace still cannot open', async () => {
  open = () => { throw new Error('The folder is unreadable.') }
  await store.openSession(sessionId('unreadable'), { runtime: AGENT })
  expect(store.getSnapshot().notices).toEqual([expect.objectContaining({ message: 'The folder is unreadable.' })])
})

it('a late resume with a changed folder cannot take the workspace from a newer conversation', async () => {
  const pendingResume = deferred<Session>()
  read = id => conversation(id, id === 'older' ? TREE.path : OLD.path)
  resume = id => id === 'older' ? pendingResume.promise : conversation(id, OLD.path)
  open = path => path === OLD.path ? OLD : TREE
  const pending = store.openSession(sessionId('older'), { runtime: AGENT })
  await vi.waitFor(() => expect(calls('session/resume')).toHaveLength(1))
  await store.openSession(sessionId('newer'), { runtime: AGENT })
  pendingResume.resolve(conversation('older', '/work/storefront'))
  await pending
  expect(store.getSnapshot().workspace).toBe(OLD)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'newer'))
})


it('a folder reply cannot select a conversation removed while it was opening', async () => {
  const pendingOpen = deferred<WorkspaceEntry>()
  open = () => pendingOpen.promise
  const pending = store.openSession(sessionId('removed'), { runtime: AGENT })
  await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(1))
  await store.removeSession(sessionId('removed'), AGENT)
  pendingOpen.resolve(TREE)
  await pending
  expect(store.getSnapshot().workspace).toBe(OLD)
  expect(store.getSnapshot().activeSessionKey).toBeNull()
  expect(calls('session/resume')).toHaveLength(0)
})

it('keeps the source workspace layout when the loading conversation moves to its folder', async () => {
  await store.openSession(sessionId('chosen'), { runtime: AGENT })
  open = () => OLD
  await store.openWorkspace(OLD.path)
  expect(store.getSnapshot().activeSessionKey).toBeNull()
})

it.each(['read', 'open'] as const)('keeps the original source layout across overlapping %s requests', async stage => {
  // A real source conversation, not an empty pane: returning must recover it.
  read = resume = id => conversation(id, id === 'source' ? OLD.path : TREE.path)
  await store.openSession(sessionId('source'), { runtime: AGENT })
  const source = store.getSnapshot().workbench
  const pendingRead = deferred<Session>()
  const pendingOpen = deferred<WorkspaceEntry>()
  read = id => stage === 'read' && id === 'abandoned' ? pendingRead.promise : conversation(id)
  let firstOpen = true
  open = () => {
    if (stage === 'open' && firstOpen) { firstOpen = false; return pendingOpen.promise }
    return TREE
  }
  const pending = store.openSession(sessionId('abandoned'), { runtime: AGENT })
  if (stage === 'open') await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(1))
  await store.openSession(sessionId('chosen'), { runtime: AGENT })
  pendingRead.resolve(conversation('abandoned'))
  pendingOpen.resolve(TREE)
  await pending
  open = () => OLD
  await store.openWorkspace(OLD.path)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'source'))
  expect(store.getSnapshot().workbench.main).toEqual(source.main)
  expect(store.getSnapshot().workbench.navigation).toEqual(source.navigation)
})

it.each([
  { stage: 'read', picker: false }, { stage: 'open', picker: false },
  { stage: 'read', picker: true }, { stage: 'open', picker: true },
])('an explicit folder open preserves the source layout during a pending $stage (picker: $picker)', async ({ stage, picker }) => {
  read = resume = id => conversation(id, id === 'source' ? OLD.path : TREE.path)
  await store.openSession(sessionId('source'), { runtime: AGENT })
  const source = store.getSnapshot().workbench
  const pendingRead = deferred<Session>()
  const pendingOpen = deferred<WorkspaceEntry>()
  read = id => id === 'abandoned' && stage === 'read' ? pendingRead.promise : conversation(id)
  open = path => path === TREE.path && stage === 'open' ? pendingOpen.promise : { ...OLD, path }
  const pending = store.openSession(sessionId('abandoned'), { runtime: AGENT })
  if (stage === 'open') await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(1))
  if (picker) await store.pickWorkspace()
  else await store.openWorkspace('/work/third')
  pendingRead.resolve(conversation('abandoned'))
  pendingOpen.resolve(TREE)
  await pending
  await store.openWorkspace(OLD.path)
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'source'))
  expect(store.getSnapshot().workbench.main).toEqual(source.main)
  expect(store.getSnapshot().workbench.navigation).toEqual(source.navigation)
})

it.each(['conversation', 'folder'] as const)('reconciles host activation after a stale folder open is overtaken by a %s', async selection => {
  const pendingOpen = deferred<WorkspaceEntry>()
  let hostWorkspace = OLD.path
  read = resume = id => conversation(id, id === 'older' ? TREE.path : OLD.path)
  open = async path => {
    const workspace = path === TREE.path ? await pendingOpen.promise : { ...OLD, path }
    // The real endpoint activates shell and plugin scope before returning.
    hostWorkspace = workspace.path
    return workspace
  }
  const pending = store.openSession(sessionId('older'), { runtime: AGENT })
  await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(1))
  if (selection === 'conversation') await store.openSession(sessionId('newer'), { runtime: AGENT })
  else await store.openWorkspace('/work/third')
  const selected = store.getSnapshot().workbench
  pendingOpen.resolve(TREE)
  await pending
  expect(hostWorkspace).toBe(store.getSnapshot().workspace?.path)
  expect(store.getSnapshot().workbench).toBe(selected)
  if (selection === 'conversation') expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'newer'))
})

it('a newer folder choice also supersedes an in-flight host reconciliation', async () => {
  const pendingOpen = deferred<WorkspaceEntry>()
  const pendingCorrection = deferred<WorkspaceEntry>()
  let hostWorkspace = OLD.path
  read = resume = id => conversation(id, id === 'older' ? TREE.path : OLD.path)
  open = async path => {
    const workspace = path === TREE.path ? await pendingOpen.promise
      : path === OLD.path ? await pendingCorrection.promise : { ...OLD, path }
    hostWorkspace = workspace.path
    return workspace
  }
  const pending = store.openSession(sessionId('older'), { runtime: AGENT })
  await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(1))
  await store.openSession(sessionId('newer'), { runtime: AGENT })
  pendingOpen.resolve(TREE)
  await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(2))
  await store.openWorkspace('/work/latest')
  const selected = store.getSnapshot().workbench
  pendingCorrection.resolve(OLD)
  await pending
  expect(hostWorkspace).toBe('/work/latest')
  expect(store.getSnapshot().workspace?.path).toBe('/work/latest')
  expect(store.getSnapshot().workbench).toBe(selected)
})

it('asks only to go back to its own project after opening another in place, never to open it (#2946)', async () => {
  const folder = { path: '/physical/old', identity: 'first' }
  Object.assign(store.getSnapshot(), { workspace: { ...OLD, realPath: folder.path, folderIdentity: folder.identity } })
  await store.reopenWorkspaceInPlace('/work/third')
  expect(calls('workspace/open').map(([, params]) => params)).toEqual([
    { path: '/work/third' },
    { path: folder.path, expectedFolder: folder, restore: true },
  ])
})

it('reconciles host activation when a folder picker overlaps an automatic folder open', async () => {
  const third = { ...OLD, path: '/work/third' }
  const pendingPick = deferred<WorkspaceEntry>()
  const pendingOpen = deferred<WorkspaceEntry>()
  let hostWorkspace = OLD.path
  pick = () => { hostWorkspace = third.path; return pendingPick.promise }
  open = async path => {
    const workspace = path === TREE.path ? await pendingOpen.promise : { ...OLD, path }
    hostWorkspace = workspace.path
    return workspace
  }
  const picking = store.pickWorkspace()
  const pending = store.openSession(sessionId('older'), { runtime: AGENT })
  await vi.waitFor(() => expect(calls('workspace/open')).toHaveLength(1))
  pendingOpen.resolve(TREE)
  await pending
  pendingPick.resolve(third)
  await picking
  expect(hostWorkspace).toBe(third.path)
  expect(store.getSnapshot().workspace?.path).toBe(third.path)
})

it('opening a checkout from a menu does not leave the conversation in front (#2342)', async () => {
  await store.openSession(sessionId('chosen'), { runtime: AGENT })
  // The workspace switches but the folder has no saved panes to bring back:
  // the window stays on the conversation, whose folder is another one.
  vi.spyOn(store, 'openWorkspace').mockImplementation(async path => {
    Object.assign(store.getSnapshot(), { workspace: { ...TREE, path } })
    return true
  })

  expect(await store.openCheckout('/work/storefront')).toBe(true)

  expect(store.getSnapshot().workspace).toMatchObject({ path: '/work/storefront' })
  expect(store.getSnapshot().activeSessionKey).toBeNull()
  expect(focusedPane(store.getSnapshot().layout)?.view).toEqual({ kind: 'conversation', session: null })
})

it('opening a checkout with no conversation in front only switches the workspace', async () => {
  expect(await store.openCheckout('/work/storefront')).toBe(true)
  expect(store.getSnapshot().workspace).toMatchObject({ path: '/work/storefront' })
  expect(store.getSnapshot().activeSessionKey).toBeNull()
})

it('opening a checkout leaves a new-session page in main alone when a conversation is only docked (#2342)', async () => {
  const draft = vi.spyOn(store, 'newDraft')
  vi.spyOn(store, 'openWorkspace').mockImplementation(async path => {
    Object.assign(store.getSnapshot(), { workspace: { ...TREE, path } })
    return true
  })
  // Main already shows the new-session page; a conversation is active elsewhere.
  Object.assign(store.getSnapshot(), {
    layout: only(store.getSnapshot().layout, { kind: 'conversation', session: null }),
    activeSessionKey: sessionKey(AGENT, 'docked'),
  })

  expect(await store.openCheckout('/work/storefront')).toBe(true)
  expect(draft).not.toHaveBeenCalled()
})

it('opening a checkout keeps the destination\'s restored panes even when they hold the same conversation (#2342)', async () => {
  await store.openSession(sessionId('saved-in-target'), { runtime: AGENT })
  vi.spyOn(store, 'openWorkspace').mockImplementation(async path => {
    // The destination's saved layout comes back: new panes, same conversation.
    const view = { kind: 'conversation' as const, session: sessionKey(AGENT, 'saved-in-target') }
    Object.assign(store.getSnapshot(), { workspace: { ...TREE, path }, layout: only(store.getSnapshot().layout, view) })
    return true
  })

  expect(await store.openCheckout('/work/storefront')).toBe(true)

  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, 'saved-in-target'))
})

it('opening a checkout replaces a Team room in the main pane (#2342)', async () => {
  vi.spyOn(store, 'openWorkspace').mockImplementation(async path => {
    Object.assign(store.getSnapshot(), { workspace: { ...TREE, path } })
    return true
  })
  Object.assign(store.getSnapshot(), { layout: only(store.getSnapshot().layout, { kind: 'room', room: 'demo' } as never) })

  expect(await store.openCheckout('/work/storefront')).toBe(true)

  expect(focusedPane(store.getSnapshot().layout)?.view).toEqual({ kind: 'conversation', session: null })
})

it('starts "New session" in the project, not the worktree the last conversation left the window in', async () => {
  const project: WorkspaceEntry = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 3 }
  open = path => path === project.path ? project : { ...TREE, path }
  await store.openSession(sessionId('in-worktree'), { runtime: AGENT })
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
  const started = vi.spyOn(store, 'startSessionIn')
  store.newProjectDraft()
  expect(started).toHaveBeenCalledWith('/work/storefront')
  await vi.waitFor(() => expect(store.getSnapshot().workspace?.path).toBe(project.path))
})

it('keeps "New session" in the open folder when it is not a worktree', () => {
  const started = vi.spyOn(store, 'startSessionIn')
  const draft = vi.spyOn(store, 'newDraft')
  store.newProjectDraft()
  expect(started).not.toHaveBeenCalled()
  expect(draft).toHaveBeenCalledOnce()
})

it('"New session" with no folder chosen opens the no-folder draft, not a picker', () => {
  Object.assign(store.getSnapshot(), { workspace: null, draftPlace: null })
  const started = vi.spyOn(store, 'startSessionIn')
  store.newProjectDraft()
  expect(started).not.toHaveBeenCalled()
  expect(focusedPane(store.getSnapshot().layout)?.view).toEqual({ kind: 'conversation', session: null })
  expect(store.getSnapshot().workspace).toBeNull()
  // No place: the first send lets the host make the chat's folder.
  expect(store.getSnapshot().draftPlace).toBeNull()
})

it('lands in the project, not the worktree, when leaving Settings finds its conversation gone', async () => {
  const project: WorkspaceEntry = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 3 }
  open = path => path === project.path ? project : { ...TREE, path }
  read = () => { throw new Error('No stored conversation.') }
  const view = { kind: 'conversation' as const, session: sessionKey(AGENT, 'gone') }
  // Settings, with nothing behind it but that conversation.
  const navigation = { current: { kind: 'settings' as const, route: { kind: 'section' as const, section: 'general' as const } }, back: [destinationOf(view)], forward: [] }
  Object.assign(store.getSnapshot(), { workspace: TREE, workspaces: [TREE, project], workbench: { ...store.getSnapshot().workbench, navigation } })
  await store.leaveSettings()
  await vi.waitFor(() => expect(store.getSnapshot().workspace?.path).toBe(project.path))
  expect(focusedPane(store.getSnapshot().layout)?.view).toEqual({ kind: 'conversation', session: null })
})

it('leaves Settings at the first press when the gone conversation’s project cannot be opened', async () => {
  const project: WorkspaceEntry = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 3 }
  open = () => { throw new Error('This project no longer exists.') }
  read = () => { throw new Error('No stored conversation.') }
  const view = { kind: 'conversation' as const, session: sessionKey(AGENT, 'gone') }
  const navigation = { current: { kind: 'settings' as const, route: { kind: 'section' as const, section: 'general' as const } }, back: [destinationOf(view)], forward: [] }
  Object.assign(store.getSnapshot(), { workspace: TREE, workspaces: [TREE, project], workbench: { ...store.getSnapshot().workbench, navigation } })
  await store.leaveSettings()
  expect(calls('workspace/open').map(([, params]) => params)).toEqual([{ path: project.path, expectedFolder: { path: project.path } }])
  expect(store.getSnapshot().workbench.navigation.current.kind).toBe('work')
  expect(focusedPane(store.getSnapshot().layout)?.view).toEqual({ kind: 'conversation', session: null })
})

it('lands in the project, not the worktree, after archiving the conversation in front', async () => {
  const project: WorkspaceEntry = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 3 }
  open = path => path === project.path ? project : { ...TREE, path }
  await store.openSession(sessionId('to-archive'), { runtime: AGENT })
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
  const base = vi.mocked(store.transport.request).getMockImplementation()!
  vi.mocked(store.transport.request).mockImplementation(((method: HostMethodName, params: never) =>
    method === 'session/archive' ? Promise.resolve({ warning: null }) : base(method, params)) as never)
  await store.archiveSession(sessionId('to-archive'), AGENT, 'To archive')
  await vi.waitFor(() => expect(store.getSnapshot().workspace?.path).toBe(project.path))
  expect(store.getSnapshot().activeSessionKey).toBeNull()
})

it.each(['listed', 'a Team member'] as const)('leaves an archived conversation (%s) with its row, not once its worktree is gone, and only once', async kind => {
  const project: WorkspaceEntry = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 3 }
  open = path => path === project.path ? project : { ...TREE, path }
  await store.openSession(sessionId('slow'), { runtime: AGENT })
  const base = vi.mocked(store.transport.request).getMockImplementation()!
  const answer = deferred<null>()
  vi.mocked(store.transport.request).mockImplementation(((method: HostMethodName, params: never) =>
    method === 'session/archive' ? answer.promise : base(method, params)) as never)
  const archiving = store.archiveSession(sessionId('slow'), AGENT, 'Slow')
  const row = { id: sessionId('slow'), runtime: AGENT, cwd: TREE.path, updatedAt: 1, createdAt: 1, status: { type: 'notLoaded' }, archived: true } as unknown as SessionSummary
  const handlers = (store.transport as unknown as { handlers: { onNotification(value: unknown): void } }).handlers
  handlers.onNotification({ method: 'session/indexChanged', params: kind === 'listed' ? { upserted: [row], removed: [] }
    : { upserted: [], removed: [{ runtime: AGENT, id: row.id, archived: true }] } })
  expect(store.getSnapshot().activeSessionKey).toBeNull()
  await vi.waitFor(() => expect(store.getSnapshot().workspace?.path).toBe(project.path))
  // Opened again from Archive before the answer: that is where the person is now.
  await store.openSession(sessionId('slow'), { runtime: AGENT })
  answer.resolve(null)
  await archiving
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId('slow')))
})

it('leaves the person where they went while the rest of a project was still being archived', async () => {
  const project: WorkspaceEntry = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 3 }
  open = path => path === project.path ? project : { ...TREE, path }
  await store.openSession(sessionId('first'), { runtime: AGENT })
  const base = vi.mocked(store.transport.request).getMockImplementation()!
  let finish = (): void => {}
  vi.mocked(store.transport.request).mockImplementation(((method: HostMethodName, params: { sessionId: string }) =>
    method !== 'session/archive' ? base(method, params as never)
      : params.sessionId === 'first' ? Promise.resolve(null) : new Promise(resolve => { finish = () => resolve(null) })) as never)
  const row = (id: string) => ({ id: sessionId(id), runtime: AGENT, cwd: TREE.path, updatedAt: 1, createdAt: 1, status: { type: 'notLoaded' } }) as unknown as SessionSummary
  const archiving = store.archiveSessions([row('first'), row('slow')])
  await vi.waitFor(() => expect(store.getSnapshot().workspace?.path).toBe(project.path))
  await store.openSession(sessionId('elsewhere'), { runtime: AGENT })
  finish()
  await archiving
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().activeSessionKey).toBe(sessionKey(AGENT, sessionId('elsewhere')))
})

it('leaves a split\'s own new-session page alone when the archived worktree conversation was not the pane in front', async () => {
  const project: WorkspaceEntry = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 3 }
  open = path => path === project.path ? project : { ...TREE, path }
  await store.openSession(sessionId('beside'), { runtime: AGENT })
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
  // Two panes side by side: the conversation, and a new-session page that holds the focus.
  const held = focusedPane(store.getSnapshot().layout)
  Object.assign(store.getSnapshot(), { layout: { root: { kind: 'split', id: 'split-1', direction: 'row', ratio: 0.5, first: held,
    second: { kind: 'pane', id: 'draft-beside', view: { kind: 'conversation', session: null } } }, focused: 'draft-beside', expanded: null } })
  const base = vi.mocked(store.transport.request).getMockImplementation()!
  vi.mocked(store.transport.request).mockImplementation(((method: HostMethodName, params: never) =>
    method === 'session/archive' ? Promise.resolve({ warning: null }) : base(method, params)) as never)
  const toProject = vi.spyOn(store, 'newProjectDraft')
  await store.archiveSession(sessionId('beside'), AGENT, 'Beside')
  expect(toProject).not.toHaveBeenCalled()
  expect(focusedPane(store.getSnapshot().layout).id).toBe('draft-beside')
  expect(store.getSnapshot().workspace?.path).toBe(TREE.path)
})

import { beforeEach, expect, it, vi } from 'vitest'

import { runtimeId, sessionId, sessionKey, type HostMethodName, type Session } from '@harnessdesk/protocol'

import { AppStore } from './store'
import { activeView, dockViews, terminals as terminalsIn } from './workbench'
import { BLANK, type BrowserView, type PaneId } from './layout'
import type { TransportEvents } from '../lib/transport'

const RUNTIME = runtimeId('codex')
const ID = sessionId('terminal-folder')
const PROJECT = '/repo'
const WORKTREE = '/repo/.harnessdesk/worktrees/feature'
const conversation = (): Session => ({
  id: ID,
  runtime: RUNTIME,
  cwd: WORKTREE,
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
}) as Session

let store: AppStore

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName) => {
    if (method === 'runtime/sessionDefaults') return []
    if (method === 'workspace/open') return { path: PROJECT, name: 'repo', lastOpenedAt: 1 }
    if (method === 'session/read' || method === 'session/resume') return conversation()
    if (method === 'terminal/open') return { terminalId: 'fixture-pty', runtime: RUNTIME }
    if (method === 'workspace/recent') return []
    return null
  }) as never)
})

it('opens a conversation terminal in that conversation’s worktree', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 800)

  await store.openTerminal()

  expect(store.transport.request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: WORKTREE, sessionId: ID }))
  const subject = store.workSubject()!
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'terminal', open: true })
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(false)
  expect(terminalsIn(store.getSnapshot().workbench)).toHaveLength(1)
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(true)
  expect(vi.mocked(store.transport.request).mock.calls.filter(([method]) => method === 'terminal/open')).toHaveLength(1)
  store.closeTerminal('fixture-pty')
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(false)
})

it('tucks away a docked terminal when narrowing and reopens its retained tab on request', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 840)
  await store.openTerminal()
  const subject = store.workSubject()!
  const work = store.getSnapshot().layout

  store.setWindowSize(900, 640)
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(false)
  expect(store.getSnapshot().layout).toBe(work)
  expect(terminalsIn(store.getSnapshot().workbench).map(terminal => terminal.terminalId)).toEqual(['fixture-pty'])
  expect(store.transport.request).not.toHaveBeenCalledWith('terminal/close', expect.anything())

  store.toggleWorkPanel()
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(true)
  store.setWindowSize(880, 640)
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(true)
  expect(vi.mocked(store.transport.request).mock.calls.filter(([method]) => method === 'terminal/open')).toHaveLength(1)

  store.setWindowSize(1280, 840)
  store.swapWorkPane()
  store.setWindowSize(900, 640)
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ open: true, expanded: true })
})

it('admits the current project’s verified physical folder and retains it as the host scope', async () => {
  const alias = '/shortcuts/current', physical = '/projects/alpha'
  await store.selectRuntime(RUNTIME)
  const session = { ...conversation(), cwd: alias, folderGone: true, availableProjectFolder: physical }
  Object.assign(store.getSnapshot(), { workspace: { path: alias, realPath: physical, name: 'current', lastOpenedAt: 1 },
    foldersGone: new Map([[alias, 'Folder no longer exists.']]), history: [session], historyIdentity: [session] })
  const request = vi.mocked(store.transport.request)
  request.mockClear()
  await store.openTerminal({ cwd: physical })
  const opens = request.mock.calls.filter(([method]) => method === 'workspace/open').map(([, params]) => params)
  expect(opens.length).toBeGreaterThan(0)
  expect(opens.every(params => 'path' in params && params.path === physical)).toBe(true)
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: physical }))
  expect(store.getSnapshot().workspace?.path).toBe(alias)
})

it('closes a terminal created by a restart after the original tab closes', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openTerminal()
  let finish!: (value: unknown) => void
  const request = vi.mocked(store.transport.request)
  request.mockImplementation((async (method: HostMethodName) => method === 'terminal/open'
    ? new Promise(resolve => { finish = resolve }) : null) as never)
  const restart = store.restartTerminal('fixture-pty')
  store.closeTerminal('fixture-pty')
  finish({ terminalId: 'orphan-pty', runtime: RUNTIME })
  await restart
  expect(request).toHaveBeenCalledWith('terminal/close', { terminalId: 'orphan-pty' })
  expect(terminalsIn(store.getSnapshot().workbench)).toHaveLength(0)
})

it('starts only one replacement while a terminal restart is pending', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openTerminal()
  const pending: ((value: unknown) => void)[] = []
  const request = vi.mocked(store.transport.request)
  request.mockImplementation((async (method: HostMethodName) => method === 'terminal/open'
    ? new Promise(resolve => pending.push(resolve)) : null) as never)
  const first = store.restartTerminal('fixture-pty')
  const second = store.restartTerminal('fixture-pty')
  pending.forEach((finish, index) => finish({ terminalId: `replacement-${index}`, runtime: RUNTIME }))
  await Promise.all([first, second])
  expect(pending).toHaveLength(1)
  expect(terminalsIn(store.getSnapshot().workbench)).toMatchObject([{ terminalId: 'replacement-0' }])
  expect(store.takeTerminalKeys('replacement-0')).toBe(true)
  expect(store.takeTerminalKeys('replacement-0')).toBe(false)
})

it('new default terminals use the chosen project without the retained conversation context on pages', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 800)
  store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'general', focus: null } })
  await store.openTerminal()
  expect(store.transport.request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: PROJECT }))
  const opened = vi.mocked(store.transport.request).mock.calls.find(([method]) => method === 'terminal/open')!
  expect(opened[1]).not.toHaveProperty('sessionId')
  await store.openTerminal({ cwd: '/synthetic/retained-shell' })
  expect(store.transport.request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: '/synthetic/retained-shell' }))
})

it.each(['Back', 'leave Settings'] as const)('%s returns to retained work without reopening its folder or resetting its terminal', async action => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 800)
  await store.openTerminal()
  store.resizePanel('right', 460)
  store.resizePanel('bottom', 280)
  const before = store.getSnapshot()
  // The retained conversation can be in a worktree of the selected project.
  expect(before.workspace?.path).not.toBe(conversation().cwd)
  const settings = { kind: 'settings', route: { kind: 'section', section: 'general', focus: null } } as const
  store.openDestination(settings)
  vi.mocked(store.transport.request).mockClear()

  if (action === 'Back') await store.navigateBack()
  else await store.leaveSettings()
  const expectRetained = () => {
    const after = store.getSnapshot()
    expect(after.workspace).toBe(before.workspace)
    expect(after.layout).toEqual(before.layout)
    expect(after.workbench.right).toEqual(before.workbench.right)
    expect(after.workbench.bottom).toEqual(before.workbench.bottom)
    expect(after.workbench.frameTools).toEqual(before.workbench.frameTools)
    expect(terminalsIn(after.workbench)).toEqual(terminalsIn(before.workbench))
    expect(store.transport.request).not.toHaveBeenCalledWith('workspace/open', expect.anything())
  }
  expectRetained()
  await store.navigateForward()
  expect(store.getSnapshot().workbench.navigation.current).toEqual(settings)
  expectRetained()
  await store.navigateBack()
  store.openDestination({ kind: 'dashboard', view: 'overview', scope: null })
  expectRetained()
  await store.navigateBack()
  expectRetained()
})

it('keeps a late terminal with the subject that opened it', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  const owner = store.workSubject()!
  let finish!: (value: unknown) => void
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName) => method === 'terminal/open'
    ? new Promise(resolve => { finish = resolve }) : null) as never)
  const opening = store.openTerminal()
  store.openDefaultView({ kind: 'room', room: 'another-team' })
  const other = store.workSubject()!
  finish({ terminalId: 'late-pty', runtime: RUNTIME })
  await opening
  const workbench = store.getSnapshot().workbench
  const held = workbench.bottom.root.kind === 'stack' ? workbench.bottom.root.views[0]! : null
  expect(held).not.toBeNull()
  expect(workbench.toolOwners[held!.id]).toBe(owner)
  expect(workbench.frameTools[other]).toBeUndefined()
})

it('closing a terminal door during allocation retains the late process without reopening or duplicating it', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  let finish!: (value: unknown) => void
  const request = vi.mocked(store.transport.request)
  request.mockImplementation((async (method: HostMethodName) => method === 'terminal/open'
    ? new Promise(resolve => { finish = resolve }) : null) as never)
  store.chooseWorkTool('terminal', 'terminal', true)
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(request.mock.calls.filter(([method]) => method === 'terminal/open')).toHaveLength(1)
  finish({ terminalId: 'pending-pty', runtime: RUNTIME })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(store.getSnapshot().workbench.frameTools[store.workSubject()!]?.open).toBe(false)
  expect(terminalsIn(store.getSnapshot().workbench)).toHaveLength(1)
})

it('a pending draft terminal follows that same pane when it becomes a session', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  const draft = store.workSubject()!, paneId = store.getSnapshot().layout.focused
  let finish!: (value: unknown) => void
  const previous = vi.mocked(store.transport.request).getMockImplementation()!
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'terminal/open') return new Promise(resolve => { finish = resolve })
    if (method === 'session/create') return { ...conversation(), cwd: PROJECT }
    return previous(method, params as never)
  }) as never)
  store.chooseWorkTool('terminal', 'terminal', true)
  const key = await store.newSession()
  expect(key).not.toBeNull()
  const subject = store.workSubject()!
  expect(subject).not.toBe(draft)
  expect(store.getSnapshot().layout.focused).toBe(paneId)
  finish({ terminalId: 'promoted-pty', runtime: RUNTIME })
  await new Promise(resolve => setTimeout(resolve, 0))
  const workbench = store.getSnapshot().workbench
  const held = workbench.bottom.root.kind === 'stack' ? workbench.bottom.root.views[0]! : null
  expect(workbench.toolOwners[held!.id]).toBe(subject)
  expect(workbench.frameTools[draft]).toBeUndefined()
  store.chooseWorkTool('terminal', 'terminal', true)
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(vi.mocked(store.transport.request).mock.calls.filter(([method]) => method === 'terminal/open')).toHaveLength(1)
})

it('a promoted request cannot clear a newer pending door after its draft subject is reused', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  const draft = store.workSubject()!
  const pending: ((value: unknown) => void)[] = []
  const previous = vi.mocked(store.transport.request).getMockImplementation()!
  vi.mocked(store.transport.request).mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'terminal/open') return new Promise(resolve => pending.push(resolve))
    if (method === 'session/create') return { ...conversation(), cwd: PROJECT }
    return previous(method, params as never)
  }) as never)
  store.chooseWorkTool('terminal', 'terminal', true)
  await store.newSession()
  const promoted = store.workSubject()!
  store.newDraft()
  expect(store.workSubject()).toBe(draft)
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(pending).toHaveLength(2)
  pending[0]!({ terminalId: 'first-promoted-pty', runtime: RUNTIME })
  await new Promise(resolve => setTimeout(resolve, 0))
  store.chooseWorkTool('terminal', 'terminal', true)
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(pending).toHaveLength(2)
  pending[1]!({ terminalId: 'new-draft-pty', runtime: RUNTIME })
  await new Promise(resolve => setTimeout(resolve, 0))
  const workbench = store.getSnapshot().workbench
  const entries = workbench.bottom.root.kind === 'stack' ? workbench.bottom.root.views : []
  expect(entries.map(entry => workbench.toolOwners[entry.id])).toEqual([promoted, draft])
})

it('an early refused allocation releases its own pending-door guard', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1200, 100)
  store.chooseWorkTool('terminal', 'terminal', true)
  await new Promise(resolve => setTimeout(resolve, 0))
  store.setWindowSize(1200, 900)
  store.chooseWorkTool('terminal', 'terminal', true)
  store.chooseWorkTool('terminal', 'terminal', true)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(terminalsIn(store.getSnapshot().workbench)).toHaveLength(1)
})

it.each(['settings', 'changes-review'] as const)('admits the selected %s folder before opening its terminal without switching workspaces', async kind => {
  const admitted = new Set([WORKTREE])
  const request = vi.mocked(store.transport.request)
  request.mockImplementation((async (method: HostMethodName, params: { path?: string; cwd?: string }) => {
    if (method === 'workspace/open') {
      admitted.add(params.path!)
      return { path: params.path, name: 'repo', lastOpenedAt: 1 }
    }
    if (method === 'terminal/open') {
      if (!admitted.has(params.cwd!)) throw new Error('outside every open workspace')
      return { terminalId: 'project-pty', runtime: RUNTIME }
    }
    return null
  }) as never)
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(WORKTREE)
  store.setWindowSize(1280, 800)
  store.openDestination(kind === 'settings'
    ? { kind, route: { kind: 'project', root: PROJECT } }
    : { kind, root: PROJECT, returnTo: { kind: 'conversation', session: null } })
  const before = store.getSnapshot()
  request.mockClear()

  await store.openTerminal()

  expect(terminalsIn(store.getSnapshot().workbench)).toEqual([expect.objectContaining({ cwd: PROJECT, terminalId: 'project-pty' })])
  expect(store.getSnapshot().workspace).toBe(before.workspace)
  expect(store.getSnapshot().workbench.navigation).toBe(before.workbench.navigation)
  expect(request.mock.calls.filter(([method]) => method === 'workspace/open').map(([, params]) => params)).toEqual([{ path: PROJECT }, { path: WORKTREE }])
  expect(request).toHaveBeenCalledWith('terminal/open', expect.not.objectContaining({ sessionId: expect.anything() }))
})

it('does not allocate a terminal if admitting the selected folder fails', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(WORKTREE)
  store.setWindowSize(1280, 800)
  store.openDestination({ kind: 'settings', route: { kind: 'project', root: '/synthetic/missing' } })
  const request = vi.mocked(store.transport.request)
  request.mockClear()
  request.mockImplementation((async (method: HostMethodName, params: { path?: string }) => {
    if (method === 'workspace/open' && params.path === '/synthetic/missing') throw new Error('Folder is missing')
    return null
  }) as never)

  await store.openTerminal()

  expect(request.mock.calls.some(([method]) => method === 'terminal/open')).toBe(false)
  expect(store.getSnapshot().notices.at(-1)?.message).toBe('Folder is missing')
})

it('closing the dock during folder admission prevents a late terminal allocation', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  const selected = '/synthetic/selected'
  store.openDestination({ kind: 'settings', route: { kind: 'project', root: selected } })
  let admit!: (value: unknown) => void
  const request = vi.mocked(store.transport.request)
  request.mockClear()
  request.mockImplementation((async (method: HostMethodName, params: { path?: string }) => {
    if (method === 'workspace/open' && params.path === selected) return new Promise(resolve => { admit = resolve })
    return null
  }) as never)

  const opening = store.openTerminal()
  store.closeTerminalDock()
  expect(admit).toBeTypeOf('function')
  admit({ path: selected, name: 'selected', lastOpenedAt: 1 })
  await opening

  expect(request.mock.calls.some(([method]) => method === 'terminal/open')).toBe(false)
})


it('closing one subject terminal preserves other subjects and fences only its pending New shell', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  const request = vi.mocked(store.transport.request), previous = request.getMockImplementation()!
  let serial = 0
  const pending = new Map<string, (value: unknown) => void>()
  request.mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'terminal/open') {
      const id = `scoped-pty-${++serial}`
      if (serial > 2) return new Promise(resolve => pending.set(id, resolve))
      return { terminalId: id, runtime: RUNTIME }
    }
    return previous(method, params as never)
  }) as never)
  const subjectA = store.workSubject()!
  await store.openTerminal()
  store.openDefaultView({ kind: 'room', room: 'terminal-b' })
  const subjectB = store.workSubject()!
  await store.openTerminal()
  const openingB = store.openTerminal()
  await store.openSession(ID, { runtime: RUNTIME })
  const openingA = store.openTerminal()
  store.openDefaultView({ kind: 'room', room: 'terminal-b' })
  store.closeTerminalDock(subjectB)
  expect(terminalsIn(store.getSnapshot().workbench).map(one => one.terminalId)).toEqual(['scoped-pty-1'])
  pending.get('scoped-pty-3')!({ terminalId: 'scoped-pty-3', runtime: RUNTIME })
  pending.get('scoped-pty-4')!({ terminalId: 'scoped-pty-4', runtime: RUNTIME })
  await Promise.all([openingB, openingA])
  const workbench = store.getSnapshot().workbench
  expect(terminalsIn(workbench).map(one => one.terminalId)).toEqual(['scoped-pty-1', 'scoped-pty-4'])
  expect(workbench.frameTools[subjectA]).toMatchObject({ tool: 'terminal', open: true })
  expect(workbench.frameTools[subjectB]).toMatchObject({ tool: 'terminal', open: false })
  expect(request.mock.calls.filter(([method]) => method === 'terminal/close').map(([, params]) => params))
    .toEqual([{ terminalId: 'scoped-pty-2' }, { terminalId: 'scoped-pty-3' }])
})

it.each(['direct', 'door', 'promoted door'] as const)('session removal fences a pending %s terminal without reviving its owner', async mode => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  if (mode !== 'promoted door') await store.openSession(ID, { runtime: RUNTIME })
  store.showViewIn('right', { kind: 'file', path: '/repo/retained.md', runtime: RUNTIME })
  const file = dockViews(store.getSnapshot().workbench.right)[0]!
  let finish!: (value: unknown) => void
  const request = vi.mocked(store.transport.request), previous = request.getMockImplementation()!
  request.mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'terminal/open') return new Promise(resolve => { finish = resolve })
    if (method === 'session/create') return { ...conversation(), cwd: PROJECT }
    return previous(method, params as never)
  }) as never)
  const opening = mode === 'direct' ? store.openTerminal() : (store.chooseWorkTool('terminal', 'terminal', true), Promise.resolve())
  if (mode === 'promoted door') await store.newSession()
  const subject = store.workSubject()!
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'session/removed', params: { runtime: RUNTIME, sessionId: ID, deleted: true } })
  expect(store.getSnapshot().workbench.frameSubjects[subject]).toBeUndefined()
  finish({ terminalId: 'removed-late-pty', runtime: RUNTIME })
  await opening
  await new Promise(resolve => setTimeout(resolve, 0))
  const workbench = store.getSnapshot().workbench
  expect(workbench.frameSubjects[subject]).toBeUndefined()
  expect(workbench.frameTools[subject]).toBeUndefined()
  expect(terminalsIn(workbench)).toEqual([])
  expect(dockViews(workbench.right)).toContainEqual(file)
  expect(workbench.toolOwners[file.id]).toBe(subject)
  expect(request).toHaveBeenCalledWith('terminal/close', { terminalId: 'removed-late-pty' })
  request.mockClear()
  store.revealView(file.id)
  expect(store.getSnapshot().workbench).toBe(workbench)
  expect(request.mock.calls.some(([method]) => method === 'session/read' || method === 'session/resume')).toBe(false)
})


it('a global close releases pending door guards so a fresh request can open immediately', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  const pending: ((value: unknown) => void)[] = []
  const request = vi.mocked(store.transport.request), previous = request.getMockImplementation()!
  request.mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'terminal/open') return new Promise(resolve => pending.push(resolve))
    return previous(method, params as never)
  }) as never)
  store.chooseWorkTool('terminal', 'terminal', true)
  store.closeTerminalDock()
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(pending).toHaveLength(2)
  pending[0]!({ terminalId: 'globally-closed-pty', runtime: RUNTIME })
  await new Promise(resolve => setTimeout(resolve, 0))
  store.chooseWorkTool('terminal', 'terminal', true)
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(pending).toHaveLength(2)
  pending[1]!({ terminalId: 'fresh-pty', runtime: RUNTIME })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(terminalsIn(store.getSnapshot().workbench).map(one => one.terminalId)).toEqual(['fresh-pty'])
  expect(request).toHaveBeenCalledWith('terminal/close', { terminalId: 'globally-closed-pty' })
})


it('uses the bound conversation and its runtime for shell restart, and keeps an explicit project action separate', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 800)
  const alias = '/desk/current', folder = { path: '/desk/alpha/package', identity: 'original' }
  const workspace = { path: alias, realPath: '/desk/beta/package', folderIdentity: 'later', name: 'Beta', lastOpenedAt: 2 }
  const owner = sessionKey(RUNTIME, ID), peer = runtimeId('terminal-provider')
  const row = { ...conversation(), cwd: alias, folderBinding: folder }
  Object.assign(store.getSnapshot(), { workspace, sessions: new Map([[owner, row]]), activeSessionKey: owner })
  const request = vi.mocked(store.transport.request)
  request.mockImplementation((async (method: HostMethodName) => method === 'terminal/open' ? { terminalId: 'shell', runtime: peer } : null) as never)
  await store.openTerminal()
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ runtime: RUNTIME, cwd: folder.path, sessionId: ID, expectedFolder: folder }))
  request.mockClear()
  await store.restartTerminal('shell')
  expect(request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ runtime: RUNTIME, cwd: folder.path, sessionId: ID }))
  request.mockClear()
  await store.openTerminal({ cwd: alias })
  const opened = request.mock.calls.find(([method]) => method === 'terminal/open')!
  expect(opened[1]).toMatchObject({ cwd: workspace.realPath, expectedFolder: { path: workspace.realPath, identity: 'later' } })
  expect(opened[1]).not.toHaveProperty('sessionId')
})

/** A blank browser tab to press Run in, and a way to read where that tab is now. */
const blankBrowser = () => {
  store.openBrowser()
  const workbench = store.getSnapshot().workbench
  const mount = [...dockViews(workbench.right), ...dockViews(workbench.bottom)].find(one => one.view.kind === 'browser')!
  const view = mount.view as BrowserView
  const paneId = mount.id as PaneId, tabId = view.active
  expect(view.tabs.find(tab => tab.id === tabId)?.url).toBe(BLANK)
  const url = () => {
    const now = store.getSnapshot().workbench
    const found = [...dockViews(now.right), ...dockViews(now.bottom)].find(one => one.id === mount.id)!.view as BrowserView
    return found.tabs.find(tab => tab.id === tabId)?.url
  }
  return { paneId, tabId, url }
}
const output = (text: string, terminalId = 'fixture-pty') => {
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'terminal/output', params: { terminalId, data: btoa(text) } } as never)
}

it('runs the project from a blank browser and loads the first local address it prints into that tab', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  await store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
  expect(store.transport.request).toHaveBeenCalledWith('terminal/open', expect.objectContaining({ cwd: PROJECT, command: 'pnpm dev', purpose: 'browser-run' }))
  // Vite bolds the port, and a chunk can end mid-address: neither is read short.
  output('  VITE ready\n  Local:   \x1b[36mhttp://localhost:\x1b[1m51')
  expect(tab.url()).toBe(BLANK)
  output('73\x1b[22m/\x1b[39m\n')
  expect(tab.url()).toBe('http://localhost:5173/')
  // One shot: a second address later is the server's business, not the tab's.
  output('  Network: http://127.0.0.1:5174/\n')
  expect(tab.url()).toBe('http://localhost:5173/')
})

it('catches an address the server prints before the terminal has answered with its id', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  const request = vi.mocked(store.transport.request)
  const fallback = request.getMockImplementation()!
  let answer!: () => void
  request.mockImplementation(((method: HostMethodName, params: unknown) => method === 'terminal/open'
    ? new Promise(resolve => { answer = () => resolve({ terminalId: 'quick-pty', runtime: RUNTIME }) })
    : fallback(method as never, params as never)) as never)
  const running = store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith('terminal/open', expect.anything()))
  // A fast server: its address is out before `terminal/open` answers.
  output('  Local:   http://localhost:4321/\n', 'quick-pty')
  answer()
  await running
  expect(tab.url()).toBe('http://localhost:4321/')
})

for (const [label, printed] of [
  ['an address whose host is past an @', '  Local: http://localhost:3000@evil.com\n'],
  ['a remote address with a local-looking path', '  Local: https://evil.com/localhost:80\n'],
] as const) {
  it(`never loads ${label} into the tab`, async () => {
    await store.selectRuntime(RUNTIME)
    await store.openWorkspace(PROJECT)
    store.setWindowSize(1280, 800)
    const tab = blankBrowser()
    await store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
    output(printed)
    expect(tab.url()).toBe(BLANK)
  })
}

it('leaves a tab the person has since taken somewhere else', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  await store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
  // The server is slow; meanwhile the person typed an address of their own.
  store.navigateBrowserTab(tab.paneId, tab.tabId, 'https://example.com/docs')
  output('  Local: http://localhost:5173/\n')
  expect(tab.url()).toBe('https://example.com/docs')
})

const exited = (exitCode: number, terminalId = 'fixture-pty') => {
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  handlers.onNotification({ method: 'terminal/exited', params: { terminalId, exitCode } } as never)
}

it('keeps an early sandbox listen refusal on the Browser tab with the terminal that reported it', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  const request = vi.mocked(store.transport.request)
  const fallback = request.getMockImplementation()!
  request.mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method !== 'terminal/open') return fallback(method as never, params as never)
    output('Error: listen EPERM: operation not permitted 0.0.0.0:4173\n    at startServer (dev.js:12:8)\n')
    exited(1)
    return { terminalId: 'fixture-pty', runtime: RUNTIME }
  }) as never)
  await store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
  expect(tab.url()).toBe(BLANK)
  expect(store.getSnapshot().browserRunFailures.get(tab.tabId)).toEqual({
    terminalId: 'fixture-pty', exitCode: 1, sandbox: true,
    line: 'Error: listen EPERM: operation not permitted 0.0.0.0:4173',
  })
})

it('shows a sandbox startup refusal even when no terminal could be opened', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  const request = vi.mocked(store.transport.request)
  const fallback = request.getMockImplementation()!
  request.mockImplementation((async (method: HostMethodName, params: unknown) => {
    if (method === 'terminal/open') throw new Error('sandbox-exec: Operation not permitted')
    return fallback(method as never, params as never)
  }) as never)
  await store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
  expect(tab.url()).toBe(BLANK)
  expect(store.getSnapshot().browserRunFailures.get(tab.tabId)).toEqual({
    sandbox: true, line: 'sandbox-exec: Operation not permitted',
  })
})

it('keeps the browser in front while the project it started runs in a terminal tab beside it', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  const subject = store.workSubject()!
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'browser', open: true })
  await store.runProjectInBrowser({ cwd: WORKTREE, command: 'npm ci && npm run dev', session: sessionKey(RUNTIME, ID), paneId: tab.paneId, tabId: tab.tabId })
  const intent = store.getSnapshot().workbench.frameTools[subject]!
  // The page appears where the person pressed; the terminal waits in its own tab.
  expect(intent).toMatchObject({ tool: 'browser', open: true })
  expect(intent.tabs?.map(one => one.mode)).toEqual(expect.arrayContaining(['browser', 'terminal']))
  expect(intent.selectedTerminal).toBeDefined()
  output('  Local: http://localhost:5190/\n')
  expect(tab.url()).toBe('http://localhost:5190/')
  expect(store.getSnapshot().workbench.frameTools[subject]?.tool).toBe('browser')
})

it('says in the blank tab when the project stopped before printing an address, with its last line', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  await store.runProjectInBrowser({ cwd: WORKTREE, command: 'npm run dev', session: sessionKey(RUNTIME, ID), paneId: tab.paneId, tabId: tab.tabId })
  output('\r\n> lantern@0.0.1 dev\r\n> vite --port 5190\r\n\r\n\x1b[31msh: vite: command not found\x1b[39m\r\n')
  exited(127)
  expect(store.getSnapshot().browserRunFailures.get(tab.tabId)).toEqual({ terminalId: 'fixture-pty', exitCode: 127, line: 'sh: vite: command not found' })
  expect(tab.url()).toBe(BLANK)
  // Open terminal brings that terminal's tab to the front.
  const subject = store.workSubject()!
  store.showTerminal('fixture-pty')
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'terminal', open: true })
  // The next press starts clean.
  await store.runProjectInBrowser({ cwd: WORKTREE, command: 'npm run dev', session: sessionKey(RUNTIME, ID), paneId: tab.paneId, tabId: tab.tabId })
  expect(store.getSnapshot().browserRunFailures.has(tab.tabId)).toBe(false)
})

for (const [label, run] of [
  ['a server that stops after printing its address', () => { output('  Local: http://localhost:5190/\n'); exited(1) }],
  ['a command that ends cleanly', () => { output('built in 2s\n'); exited(0) }],
  ['a run stopped with Ctrl-C', () => { output('starting\n'); exited(130) }],
  ['a run stopped by a signal', () => { output('starting\n'); exited(143) }],
  ['a terminal the person closed', () => { output('starting\n'); store.closeTerminal('fixture-pty'); exited(1) }],
] as const) {
  it(`does not call ${label} a failure`, async () => {
    await store.selectRuntime(RUNTIME)
    await store.openWorkspace(PROJECT)
    store.setWindowSize(1280, 800)
    const tab = blankBrowser()
    await store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
    run()
    expect(store.getSnapshot().browserRunFailures.size).toBe(0)
  })
}

it('reads a character split across two output chunks whole', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  const tab = blankBrowser()
  await store.runProjectInBrowser({ cwd: PROJECT, command: 'pnpm dev', paneId: tab.paneId, tabId: tab.tabId })
  const bytes = new TextEncoder().encode('✗ Cannot find module “vite”\n')
  const handlers = (store.transport as unknown as { handlers: TransportEvents }).handlers
  const send = (part: Uint8Array) => handlers.onNotification({ method: 'terminal/output', params: { terminalId: 'fixture-pty', data: btoa(String.fromCharCode(...part)) } } as never)
  // The cut falls inside the three bytes of ✗.
  send(bytes.slice(0, 1))
  send(bytes.slice(1))
  exited(1)
  expect(store.getSnapshot().browserRunFailures.get(tab.tabId)?.line).toBe('✗ Cannot find module “vite”')
})

it('Open terminal brings the terminal forward where no conversation holds the frame', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  store.setWindowSize(1280, 800)
  let next = 0
  const request = vi.mocked(store.transport.request)
  const fallback = request.getMockImplementation()!
  request.mockImplementation(((method: HostMethodName, params: unknown) => method === 'terminal/open'
    ? Promise.resolve({ terminalId: `pty-${++next}`, runtime: RUNTIME })
    : fallback(method as never, params as never)) as never)
  await store.openTerminal({ cwd: PROJECT })
  await store.openTerminal({ cwd: PROJECT })
  const active = () => activeView(store.getSnapshot().workbench.bottom)?.view
  expect(active()).toMatchObject({ terminalId: 'pty-2' })
  store.showTerminal('pty-1')
  expect(active()).toMatchObject({ terminalId: 'pty-1' })
})

it('Show Terminal brings back the terminal the conversation has, never a second one beside it', async () => {
  await store.selectRuntime(RUNTIME)
  await store.openWorkspace(PROJECT)
  await store.openSession(ID, { runtime: RUNTIME })
  store.setWindowSize(1280, 800)
  await store.openTerminal()
  const subject = store.workSubject()!
  const opens = () => vi.mocked(store.transport.request).mock.calls.filter(([method]) => method === 'terminal/open')
  expect(opens()).toHaveLength(1)
  // Showing while it shows: nothing new, and it stays open.
  store.showView('terminal')
  expect(opens()).toHaveLength(1)
  expect(terminalsIn(store.getSnapshot().workbench)).toHaveLength(1)
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'terminal', open: true })
  // Put away, then shown again: the same terminal comes back.
  store.chooseWorkTool('terminal', 'terminal', true)
  expect(store.getSnapshot().workbench.frameTools[subject]?.open).toBe(false)
  store.showView('terminal')
  expect(store.getSnapshot().workbench.frameTools[subject]).toMatchObject({ tool: 'terminal', open: true })
  expect(opens()).toHaveLength(1)
  expect(terminalsIn(store.getSnapshot().workbench)).toHaveLength(1)
})

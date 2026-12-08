import { describe, expect, it, vi } from 'vitest'
import {
  HOST_APPROVALS_FOLDERS_PREFERENCE,
  HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE,
  HOST_APPROVALS_OPTION_ID,
  hostApprovalsOption,
  runtimeId,
  sessionId,
  sessionKey,
  type ConfigOption,
  type HostMethodName,
  type Session,
  type SessionSummary,
  type WireNotification,
  type WorkspaceEntry,
} from '@harnessdesk/protocol'
import { AppStore } from './store'

/**
 * Approvals remembered per project. A choice made in the composer or in a
 * conversation is kept for the project, the next conversation the person
 * starts from the composer there starts on it, a default saved for the agent
 * in Settings wins, and removing the project forgets it.
 */

const runtime = runtimeId('agent-a')
const HOST = HOST_APPROVALS_OPTION_ID
const app: WorkspaceEntry = { path: '/work/app', name: 'app', lastOpenedAt: 1 }
const site: WorkspaceEntry = { path: '/work/site', name: 'site', lastOpenedAt: 2 }

const hostControl = (values?: Record<string, unknown>): ConfigOption[] =>
  [hostApprovalsOption(values?.[HOST] === 'allow' ? 'allow' : 'ask')]
/** An agent with a permission control of its own: the host offers none. */
const ownControl = (values?: Record<string, unknown>): ConfigOption[] => [{
  id: 'mode', label: 'Mode', category: '_permissions', type: 'select', currentValue: String(values?.['mode'] ?? 'ask'),
  recommendedValue: 'ask', choices: [{ value: 'ask', label: 'Ask' }, { value: 'yolo', label: 'Yolo', risk: 'high' }],
}]
/** An agent that declares a control of its own under the host's id. */
const claimedId = (values?: Record<string, unknown>): ConfigOption[] => [{
  id: HOST, label: 'Approvals', category: 'other', type: 'select', currentValue: String(values?.[HOST] ?? 'ask'),
  choices: [{ value: 'ask', label: 'Ask' }, { value: 'allow', label: 'Allow' }],
}]

const notify = (store: AppStore, message: WireNotification): void => {
  const transport = store.transport as unknown as { handlers: { onNotification(notification: WireNotification): void } }
  transport.handlers.onNotification(message)
}

const setup = async (options: {
  declare?: (values?: Record<string, unknown>) => ConfigOption[]
  preferences?: Record<string, unknown>
  workspace?: WorkspaceEntry
  sessionCreate?: Partial<Session>
} = {}) => {
  const store = new AppStore('ws://localhost:0/')
  const declare = options.declare ?? hostControl
  let held: Record<string, unknown> = { ...options.preferences }
  let revision = 0
  const workspace = options.workspace ?? app
  const request = vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: Record<string, unknown>) => {
    if (method === 'app/state/get') return held
    if (method === 'app/state/set') { held = { ...held, ...(params['patch'] as Record<string, unknown>) }; return {} }
    if (method === 'app/approvals/remember') {
      const listed = held[HOST_APPROVALS_FOLDERS_PREFERENCE]
      const others = (Array.isArray(listed) ? listed as string[] : []).filter((one) => one !== params['path'])
      held = { ...held, [HOST_APPROVALS_FOLDERS_PREFERENCE]: params['allow'] ? [...others, params['path']] : others }
      return { epoch: 'host', revision: ++revision, folders: held[HOST_APPROVALS_FOLDERS_PREFERENCE] }
    }
    if (method === 'runtime/sessionDefaults') return declare(params['values'] as Record<string, unknown> | undefined)
    if (method === 'session/create') {
      return { runtime, id: sessionId('started'), cwd: workspace.path, status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0, ...options.sessionCreate }
    }
    if (method === 'workspace/recent') return held['__workspaces'] ?? [app, site]
    return {}
  }) as never)
  Object.assign(store.getSnapshot(), {
    activeRuntime: runtime, workspaces: [app, site], workspace,
    draftPlace: { kind: 'existing', path: workspace.path, branch: null },
  })
  await store.loadPreferences()
  await store.loadDraftOptions()
  const created = () => (request.mock.calls.find(([method]) => method === 'session/create')?.[1] as { options: { options?: Record<string, unknown> } } | undefined)?.options.options ?? {}
  /** What the host was asked to remember, one project at a time. */
  const writes = () => request.mock.calls.filter(([method]) => method === 'app/approvals/remember')
    .map(([, params]) => [(params as { path: string }).path, (params as { allow: boolean }).allow])
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
  return { store, request, created, writes, settle, held: () => held }
}

describe('Approvals remembered per project', () => {
  it('a project remembered as Allow starts its next conversation from the composer on Allow, and the composer says so', async () => {
    const { store, created } = await setup({ preferences: { [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'] } })
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    await store.send([{ type: 'text', text: 'Hello' }])
    expect(created()[HOST]).toBe('allow')
  })

  it('another project, and a project never chosen for, start on Ask me', async () => {
    const { store, created } = await setup({ preferences: { [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/site'] } })
    expect(store.getSnapshot().draftApprovals).toBe('ask')
    await store.send([{ type: 'text', text: 'Hello' }])
    expect(created()[HOST]).toBe('ask')
  })

  it('a remembered Allow never reaches an agent’s own permission control, or a control it declares under the host’s id', async () => {
    for (const declare of [ownControl, claimedId]) {
      const { store, created } = await setup({ declare, preferences: { [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'] } })
      expect(store.getSnapshot().draftApprovals).toBeNull()
      await store.send([{ type: 'text', text: 'Hello' }])
      expect(created()[HOST]).not.toBe('allow')
      expect(created()['mode']).not.toBe('yolo')
    }
  })

  it('a default saved for the agent in Settings wins over the project’s memory', async () => {
    const { store, created } = await setup({ preferences: {
      [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'], draftValues: { [runtime]: { [HOST]: 'ask' } },
    } })
    expect(store.getSnapshot().draftApprovals).toBeNull()
    await store.send([{ type: 'text', text: 'Hello' }])
    expect(created()[HOST]).toBe('ask')
  })

  it('a start that is not from the composer does not take the project’s Allow', async () => {
    const { store, created } = await setup({ preferences: { [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'] } })
    await store.newSession({ cwd: '/work/app', reveal: false })
    expect(created()[HOST]).not.toBe('allow')
  })

  it('picking in the composer is kept for the project, not for the agent, and turning it back to Ask me is kept too', async () => {
    const { store, writes, settle, held, created } = await setup()
    await store.setOption(HOST, 'allow')
    await settle()
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    expect(writes()).toEqual([['/work/app', true]])
    expect(held()['draftValues']).toBeUndefined()
    await store.setOption(HOST, 'ask')
    await settle()
    expect(writes()).toEqual([['/work/app', true], ['/work/app', false]])
    expect(held()[HOST_APPROVALS_FOLDERS_PREFERENCE]).toEqual([])
    expect(store.getSnapshot().draftApprovals).toBe('ask')
    await store.send([{ type: 'text', text: 'Hello' }])
    expect(created()[HOST]).toBe('ask')
  })

  it('a draft with no project keeps its pick in the window and never writes it down', async () => {
    const { store, writes, settle, created } = await setup()
    Object.assign(store.getSnapshot(), { draftPlace: { kind: 'chats' } })
    await store.setOption(HOST, 'allow')
    await settle()
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    expect(writes()).toEqual([])
    await store.send([{ type: 'text', text: 'Hello' }])
    expect(created()[HOST]).toBe('allow')
  })

  it('picking in a conversation is kept for its project, a worktree counting as the project it was cut from', async () => {
    const { store, request, writes, settle } = await setup()
    const live: Session = { runtime, id: sessionId('wt'), cwd: '/work/app-worktrees/task', status: { type: 'idle' }, turns: [],
      createdAt: 0, updatedAt: 0, options: hostControl() } as unknown as Session
    const key = sessionKey(runtime, live.id)
    const summary = { runtime, id: live.id, cwd: live.cwd, repo: { root: '/work/app', worktree: true } } as unknown as SessionSummary
    Object.assign(store.getSnapshot(), { sessions: new Map([[key, live]]), history: [summary] })
    await store.setOption(HOST, 'allow', key)
    await settle()
    expect(request.mock.calls.some(([method]) => method === 'session/options/set')).toBe(true)
    expect(writes()).toEqual([['/work/app', true]])
    await store.setOption(HOST, 'ask', key)
    await settle()
    expect(writes()).toEqual([['/work/app', true], ['/work/app', false]])
  })

  it('a pick the host refused is not remembered', async () => {
    const { store, request, writes, settle } = await setup()
    const live = { runtime, id: sessionId('seat'), cwd: '/work/app', status: { type: 'idle' }, turns: [], createdAt: 0, updatedAt: 0,
      options: hostControl() } as unknown as Session
    const key = sessionKey(runtime, live.id)
    Object.assign(store.getSnapshot(), { sessions: new Map([[key, live]]) })
    const answer = request.getMockImplementation()!
    request.mockImplementation((async (method: HostMethodName, params: unknown) => {
      if (method === 'session/options/set') throw new Error('A seat under a ceiling asks you before each action.')
      return (answer as (m: HostMethodName, p: unknown) => unknown)(method, params)
    }) as never)
    await store.setOption(HOST, 'allow', key)
    await settle()
    expect(writes()).toEqual([])
    expect(store.getSnapshot().approvalsAllowFolders.has('/work/app')).toBe(false)
  })

  it('removing the project forgets its choice', async () => {
    const { store } = await setup({ preferences: { [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'], __workspaces: [site] } })
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    await store.forgetWorkspace('/work/app')
    expect(store.getSnapshot().approvalsAllowFolders.has('/work/app')).toBe(false)
  })

  it('a choice made in another window reaches this one, and an older word from the host never undoes a newer one', async () => {
    const { store } = await setup()
    expect(store.getSnapshot().draftApprovals).toBe('ask')
    notify(store, { method: 'app/approvals/changed', params: { epoch: 'host', revision: 2, folders: ['/work/app'] } })
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    notify(store, { method: 'app/approvals/changed', params: { epoch: 'host', revision: 1, folders: [] } })
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    notify(store, { method: 'app/approvals/changed', params: { epoch: 'host', revision: 3, folders: [] } })
    expect(store.getSnapshot().draftApprovals).toBe('ask')
  })

  it('this window’s choice stays on screen while another window’s change arrives, and both end up kept', async () => {
    const { store, request, settle } = await setup()
    const answer = request.getMockImplementation()!
    let release = (): void => {}
    request.mockImplementation((async (method: HostMethodName, params: unknown) => {
      if (method !== 'app/approvals/remember') return (answer as (m: HostMethodName, p: unknown) => unknown)(method, params)
      await new Promise<void>((resolve) => { release = resolve })
      return { epoch: 'host', revision: 2, folders: ['/work/site', '/work/app'] }
    }) as never)
    await store.setOption(HOST, 'allow')
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    // Another window allowed the site first; the host says so before it answers this one.
    notify(store, { method: 'app/approvals/changed', params: { epoch: 'host', revision: 1, folders: ['/work/site'] } })
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    release()
    await settle()
    expect([...store.getSnapshot().approvalsAllowFolders].sort()).toEqual(['/work/app', '/work/site'])
  })

  it('a hand-off draft shows and starts on the choice of the project it starts in, not the window’s', async () => {
    for (const [remembered, expected] of [[['/work/app'], 'ask'], [['/work/site'], 'allow']] as const) {
      const { store, request, created } = await setup({ preferences: { [HOST_APPROVALS_FOLDERS_PREFERENCE]: remembered } })
      // The draft carries a conversation from the site while the window shows the app.
      const handoff = { runtime, sessionId: sessionId('source'), carry: { kind: 'summary' }, agentName: 'Agent', title: 'Source', cwd: '/work/site' }
      Object.assign(store.getSnapshot(), { draftPlace: null, draftHandoff: handoff })
      await store.loadDraftOptions()
      expect(store.getSnapshot().draftApprovals).toBe(expected)
      await store.send([{ type: 'text', text: 'Hello' }])
      const create = request.mock.calls.find(([method]) => method === 'session/create')?.[1] as { options: { cwd?: string } } | undefined
      expect(create?.options.cwd).toBe('/work/site')
      expect(created()[HOST]).toBe(expected)
    }
  })

  it('a choice the host could not keep is said, and the window goes back to what the host holds', async () => {
    const { store, request, settle } = await setup({ preferences: { [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'] } })
    const answer = request.getMockImplementation()!
    request.mockImplementation((async (method: HostMethodName, params: unknown) => {
      if (method === 'app/approvals/remember') throw new Error('The disk is full.')
      return (answer as (m: HostMethodName, p: unknown) => unknown)(method, params)
    }) as never)
    await store.setOption(HOST, 'ask')
    await settle()
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    expect(store.getSnapshot().notices.some((notice) => /Couldn.t remember Approvals/.test(notice.message))).toBe(true)
  })

  it('a window that reconnects to a restarted host takes the host’s list, not the Allow it saw before', async () => {
    const { store, request, created } = await setup()
    const handlers = (store.transport as unknown as { handlers: { onStatus(value: string): void } }).handlers
    // Window 1 has seen Allow for the app from the host it was connected to.
    notify(store, { method: 'app/approvals/changed', params: { epoch: 'before', revision: 7, folders: ['/work/app'] } })
    expect(store.getSnapshot().draftApprovals).toBe('allow')
    // A read begun before the restart answers for the old host.
    const answer = request.getMockImplementation()!
    let late!: (value: unknown) => void
    request.mockImplementation((async (method: HostMethodName, params: unknown) => method === 'app/state/get'
      ? new Promise((resolve) => { late = resolve })
      : (answer as (m: HostMethodName, p: unknown) => unknown)(method, params)) as never)
    const oldRead = store.loadPreferences()
    // The host restarts; another window turns the app to Ask me meanwhile.
    handlers.onStatus('reconnecting')
    request.mockImplementation((async (method: HostMethodName, params: unknown) => method === 'app/state/get'
      ? { [HOST_APPROVALS_FOLDERS_PREFERENCE]: [], [HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE]: { epoch: 'after', revision: 1, folders: [] } }
      : (answer as (m: HostMethodName, p: unknown) => unknown)(method, params)) as never)
    handlers.onStatus('open')
    await store.loadPreferences()
    expect(store.getSnapshot().draftApprovals).toBe('ask')
    // The old host's answer, arriving last, changes nothing.
    late({ [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'], [HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE]: { epoch: 'before', revision: 99, folders: ['/work/app'] } })
    await oldRead
    notify(store, { method: 'app/approvals/changed', params: { epoch: 'before', revision: 100, folders: ['/work/app'] } })
    expect(store.getSnapshot().draftApprovals).toBe('ask')
    await store.send([{ type: 'text', text: 'Hello' }])
    expect(created()[HOST]).toBe('ask')
  })

  it('a malformed list version is not trusted', async () => {
    const { store } = await setup({ preferences: {
      [HOST_APPROVALS_FOLDERS_PREFERENCE]: ['/work/app'],
      [HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE]: { epoch: '', revision: -1, folders: ['/work/app'] },
    } })
    expect(store.getSnapshot().draftApprovals).toBe('ask')
  })
})

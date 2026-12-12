import { beforeEach, expect, it, vi } from 'vitest'

import {
  runtimeId,
  sessionId,
  sessionKey,
  type AgentEntry,
  type HostMethodName,
  type SeatPlan,
  type Session,
  type WorkspaceEntry,
} from '@harnessdesk/protocol'

import { seatAgentKey } from '../lib/agents'
import { AppStore } from './store'

/**
 * The roster, in the window: read for the folder that is open, a dry run of it
 * beside it, and read again when the host says it changed — but only by a
 * window that had read it, so a window that never shows an Agent reads no file.
 *
 * Also: a slow answer is never drawn over a newer one. `loadAgents` and
 * `loadAgentPlans` can overlap — a workspace switch, an `agent/changed`, a
 * sign-in — and an older request answering last must never draw the previous
 * project's roster, or plans keyed by id for the wrong project, over what a
 * newer request already put on screen.
 */

const ENTRY: AgentEntry = {
  id: 'code-reviewer',
  origin: 'builtin',
  path: '/app/agents/code-reviewer/AGENT.md',
  digest: 'd',
  shadows: [],
  problems: [],
  definition: {
    id: 'code-reviewer',
    name: 'Code reviewer',
    description: null,
    ceiling: 'edit',
    ceilingFrom: 'permission',
    answers: [],
    produces: [],
    skills: [],
    mcp: [],
    prefer: [{ runtime: 'claude-code' }],
    brief: 'Review.',
  },
}
const identityOf = ({ path, origin, digest }: AgentEntry) => ({ path, origin, digest })
const PLAN: SeatPlan = { id: 'code-reviewer', identity: identityOf(ENTRY), from: 'prefer', winner: null, blocked: null, ceiling: null, candidates: [] }
const WORKSPACE = { path: '/work/storefront/pkg', name: 'pkg', lastOpenedAt: 1 }

let store: AppStore
let asked: { method: HostMethodName; params: unknown }[]

beforeEach(() => {
  store = new AppStore('ws://localhost:0/')
  asked = []
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    if (method === 'agent/list') return [ENTRY]
    if (method === 'agent/seat/dry') return [PLAN]
    if (method === 'workspace/open') return WORKSPACE
    if (method === 'workspace/recent') return [WORKSPACE]
    return null
  }) as never)
})

const handlers = () =>
  (store.transport as unknown as {
    handlers: {
      onNotification(notification: unknown): void
      onEvent(runtime: unknown, event: unknown): void
    }
  }).handlers

it('reads the roster for the open folder, then which seat each Agent would take', async () => {
  await store.openWorkspace(WORKSPACE.path)
  asked.length = 0
  await store.loadAgents()
  // Only the roster's own verbs: opening a folder sets off other reads of its own.
  expect(asked.filter((one) => one.method.startsWith('agent/')).map((one) => [one.method, one.params])).toEqual([
    ['agent/list', { project: WORKSPACE.path }],
    ['agent/seat/dry', { project: WORKSPACE.path }],
  ])
  expect(store.getSnapshot().agents).toEqual([ENTRY])
  expect(store.getSnapshot().agentsProject).toBe(WORKSPACE.path)
  expect(store.getSnapshot().agentPlans.get('code-reviewer')).toEqual(PLAN)
})

it('reads again when the host says the roster changed — once this window has read it', async () => {
  handlers().onNotification({ method: 'agent/changed', params: { project: null } })
  await Promise.resolve()
  expect(asked.some((one) => one.method === 'agent/list')).toBe(false)

  await store.loadAgents()
  asked.length = 0
  handlers().onNotification({ method: 'agent/changed', params: { project: null } })
  await vi.waitFor(() =>
    expect(asked.filter((one) => one.method.startsWith('agent/')).map((one) => one.method)).toEqual([
      'agent/list',
      'agent/seat/dry',
    ]),
  )
})

it('weighs the seats again when a sign-in changes what can be seated', async () => {
  await store.loadAgents()
  asked.length = 0
  handlers().onEvent(runtimeId('cursor'), { type: 'account/changed', runtime: runtimeId('cursor') })
  await vi.waitFor(() => expect(asked.some((one) => one.method === 'agent/seat/dry')).toBe(true))
})

/**
 * A notice names the project it is about (`{ project }`): `null` is this
 * machine's roster or `seating.json`, and either touches every open project;
 * a named one matters only when it is the one this window shows. The dry run
 * asks every runtime a question, so a notice for a project nobody here is
 * looking at is not worth that.
 */
it('reloads on a notice naming this window\'s own project, or none — and ignores one naming another', async () => {
  // No workspace is open here, so `agentsProject` is null once this resolves.
  await store.loadAgents()
  asked.length = 0

  handlers().onNotification({ method: 'agent/changed', params: { project: '/some/other/project' } })
  await Promise.resolve()
  expect(asked.some((one) => one.method === 'agent/list')).toBe(false)

  handlers().onNotification({ method: 'agent/changed', params: { project: null } })
  await vi.waitFor(() => expect(asked.some((one) => one.method === 'agent/list')).toBe(true))
})

/** A deferred promise, so a test can control exactly when a mocked request answers. */
const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((r, j) => {
    resolve = r
    reject = j
  })
  return { promise, resolve, reject }
}

it('lets a roster waiter return while ordinary loads still wait for their own plans', async () => {
  const first = deferred<readonly SeatPlan[]>()
  const second = deferred<readonly SeatPlan[]>()
  const dry = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  answering({ 'agent/list': () => [ENTRY], 'agent/seat/dry': dry })
  await store.loadAgents('roster')
  expect(store.getSnapshot().agents).toEqual([ENTRY])
  const complete = vi.fn()
  const load = store.loadAgents().then(complete)
  await vi.waitFor(() => expect(dry).toHaveBeenCalledTimes(2))
  expect(complete).not.toHaveBeenCalled()
  second.resolve([PLAN])
  await load
  first.reject(new Error('Superseded plan read failed.'))
  await Promise.resolve()
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toEqual(PLAN)
  expect(store.getSnapshot().agentPlansFailed).toBe(false)
})

it('keeps a refused choice stale when a newer roster read supersedes its refresh', async () => {
  await store.loadAgents()
  const old = deferred<readonly AgentEntry[]>()
  const current = deferred<readonly AgentEntry[]>()
  const list = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  answering({ 'agent/list': list, 'agent/seat/dry': () => [] })
  const refresh = store.loadAgents('roster')
  const replacement = store.loadAgents()
  old.resolve([ENTRY])
  await refresh
  expect(store.getSnapshot().agentsStale).toBe(true)
  current.resolve([{ ...ENTRY, digest: 'replacement' }])
  await replacement
  expect(store.getSnapshot().agentsStale).toBe(false)
  expect(store.getSnapshot().agents?.[0]?.digest).toBe('replacement')
})

it('never lets an older loadAgents answer draw its project over a newer one', async () => {
  const workspaceA: WorkspaceEntry = { path: '/work/a', name: 'a', lastOpenedAt: 1 }
  const workspaceB: WorkspaceEntry = { path: '/work/b', name: 'b', lastOpenedAt: 2 }
  const entryA: AgentEntry = { ...ENTRY, id: 'from-a' }
  const entryB: AgentEntry = { ...ENTRY, id: 'from-b' }
  const listFor = new Map<string, ReturnType<typeof deferred<readonly AgentEntry[]>>>()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    if (method === 'agent/list') {
      const project = (params as { project?: string }).project ?? ''
      const entry = listFor.get(project) ?? deferred<readonly AgentEntry[]>()
      listFor.set(project, entry)
      return entry.promise
    }
    if (method === 'agent/seat/dry') return []
    if (method === 'workspace/open') {
      return (params as { path: string }).path === workspaceA.path ? workspaceA : workspaceB
    }
    return null
  }) as never)

  await store.openWorkspace(workspaceA.path)
  const olderLoad = store.loadAgents() // agent/list(a) — pending
  await store.openWorkspace(workspaceB.path)
  const newerLoad = store.loadAgents() // agent/list(b) — pending

  // The newer request settles first — the ordinary case, not just a contrived one.
  listFor.get(workspaceB.path)!.resolve([entryB])
  await newerLoad
  expect(store.getSnapshot().agents).toEqual([entryB])
  expect(store.getSnapshot().agentsProject).toBe(workspaceB.path)

  // The older one finally answers. It must not win just because it is the one still open.
  listFor.get(workspaceA.path)!.resolve([entryA])
  await olderLoad
  expect(store.getSnapshot().agents).toEqual([entryB])
  expect(store.getSnapshot().agentsProject).toBe(workspaceB.path)
})

it.each(['same checkout', 'different checkout'])('shows only plans for the newly accepted definitions in the %s', async scope => {
  const second = scope === 'same checkout' ? WORKSPACE : { ...WORKSPACE, path: '/work/second' }
  const firstPlan = { ...PLAN, identity: { ...identityOf(ENTRY), digest: '1' }, blocked: 'First definition refused' }
  const freshPlan = { ...PLAN, identity: { ...identityOf(ENTRY), digest: '2' }, blocked: 'Second definition refused' }
  const pending = deferred<readonly SeatPlan[]>()
  const retry = deferred<readonly SeatPlan[]>()
  let reads = 0, dryRuns = 0
  answering({
    'workspace/open': raw => (raw as { path: string }).path === second.path ? second : WORKSPACE,
    'agent/list': () => [{ ...ENTRY, digest: String(++reads) }],
    'agent/seat/dry': () => (++dryRuns === 1 ? [firstPlan] : dryRuns === 2 ? pending.promise : retry.promise),
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toEqual(firstPlan)
  await store.openWorkspace(second.path)
  await vi.waitFor(() => expect(store.getSnapshot().agents?.[0]?.digest).toBe('2'))
  expect(store.getSnapshot().agentPlans.size).toBe(0)
  expect(store.getSnapshot().agentPlansFailed).toBe(false)
  pending.reject(new Error('Seats unavailable'))
  await vi.waitFor(() => expect(store.getSnapshot().agentPlansFailed).toBe(true))
  expect(store.getSnapshot().agentPlans.size).toBe(0)
  const retried = store.loadAgentPlans()
  expect(store.getSnapshot().agentPlansFailed).toBe(false)
  retry.resolve([freshPlan])
  await retried
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toEqual(freshPlan)
  expect([reads, dryRuns]).toEqual([2, 3])
})

it.each(['returns', 'fails'])('ignores an old checkout plan that %s before the new checkout list arrives', async result => {
  const second = { ...WORKSPACE, path: '/work/second' }
  const newerList = deferred<readonly AgentEntry[]>()
  const late = deferred<readonly SeatPlan[]>()
  const current = { ...PLAN, identity: { ...identityOf(ENTRY), digest: 'second' }, blocked: 'Current checkout' }
  let first = true
  answering({
    'workspace/open': raw => (raw as { path: string }).path === second.path ? second : WORKSPACE,
    'agent/list': raw => (raw as { project: string }).project === second.path ? newerList.promise : [ENTRY],
    'agent/seat/dry': raw => {
      if ((raw as { project: string }).project === second.path) return [current]
      if (first) { first = false; return [PLAN] }
      return late.promise
    },
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  const delayed = store.loadAgentPlans()
  await store.openWorkspace(second.path)
  const retained = store.getSnapshot().agentPlans
  if (result === 'returns') late.resolve([{ ...PLAN, blocked: 'Superseded' }])
  else late.reject(new Error('Previous checkout failed'))
  await delayed
  expect(store.getSnapshot().agentPlans).toBe(retained)
  expect(store.getSnapshot().agentPlansFailed).toBe(false)
  newerList.resolve([{ ...ENTRY, digest: 'second' }])
  await vi.waitFor(() => expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toEqual(current))
})

it('reloads a requested roster on native folder selection and No folder, and ignores a late folder read', async () => {
  const picked: WorkspaceEntry = { path: '/work/linked/pkg', name: 'pkg', lastOpenedAt: 2,
    checkoutRoot: '/work/linked', repo: { root: '/work/main', worktree: true } }
  const delayed = deferred<readonly AgentEntry[]>()
  const requests: Array<string | null> = []
  const refreshed = { ...ENTRY, id: 'current-global' }
  let nativeSelection: WorkspaceEntry | null = picked
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: { project?: string }) => {
    if (method === 'workspace/pick') return nativeSelection
    if (method === 'workspace/recent') return [picked]
    if (method === 'agent/list') {
      requests.push(params.project ?? null)
      return params.project ? delayed.promise : [requests.length === 1 ? ENTRY : refreshed]
    }
    return []
  }) as never)
  await store.loadAgents()
  await store.pickWorkspace()
  expect(requests).toEqual([null, picked.path])
  nativeSelection = null
  expect(await store.pickWorkspace()).toBe(false)
  expect(requests).toEqual([null, picked.path])
  store.clearDraftFolder()
  expect(requests).toEqual([null, picked.path, null])
  delayed.resolve([{ ...ENTRY, id: 'previous-folder' }])
  await vi.waitFor(() => expect(store.getSnapshot().agents).toEqual([refreshed]))
  expect(store.getSnapshot().agentsProject).toBeNull()
})

it('waits for the new roster before starting its dry run on a sign-in', async () => {
  const workspaceA: WorkspaceEntry = { path: '/work/a', name: 'a', lastOpenedAt: 1 }
  const workspaceB: WorkspaceEntry = { path: '/work/b', name: 'b', lastOpenedAt: 2 }
  const planA: SeatPlan = { ...PLAN, blocked: null }
  const planB: SeatPlan = { ...PLAN, blocked: 'from B, and must never be shown while A is on screen' }
  const listDeferredB = deferred<readonly AgentEntry[]>()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    if (method === 'workspace/open') {
      return (params as { path: string }).path === workspaceA.path ? workspaceA : workspaceB
    }
    if (method === 'agent/list') {
      const project = (params as { project?: string }).project
      return project === workspaceA.path ? [ENTRY] : listDeferredB.promise
    }
    if (method === 'agent/seat/dry') {
      const project = (params as { project?: string }).project
      return [project === workspaceA.path ? planA : planB]
    }
    return null
  }) as never)

  // Baseline: the roster and its plan are up for project A.
  await store.openWorkspace(workspaceA.path)
  await store.loadAgents()
  expect(store.getSnapshot().agentsProject).toBe(workspaceA.path)
  expect(store.getSnapshot().agentPlans.get(PLAN.id)).toEqual(planA)

  // B is open, with A's roster retained until B's own listing answers.
  await store.openWorkspace(workspaceB.path)
  expect(store.getSnapshot().agentsProject).toBe(workspaceA.path)

  // A sign-in asks for fresh plans while the displayed definitions still belong to A.
  await store.loadAgentPlans()
  expect(store.getSnapshot().agentPlans.get(PLAN.id)).toEqual(planA)
  expect(asked.filter(one => one.method === 'agent/seat/dry').map(one => one.params)).toEqual([{ project: workspaceA.path }])
  listDeferredB.resolve([ENTRY])
  await vi.waitFor(() => expect(store.getSnapshot().agentPlans.get(PLAN.id)).toEqual(planB))
  expect(store.getSnapshot().agentsProject).toBe(workspaceB.path)
  expect(asked.filter(one => one.method === 'agent/seat/dry').map(one => one.params)).toEqual([
    { project: workspaceA.path }, { project: workspaceB.path },
  ])
})

/**
 * The very first `loadAgents()` a window ever makes can still be pending —
 * `agents` stays `null` until one answers — when the folder switches under
 * it. `openWorkspace`'s own reload is gated so a window that never asked for
 * Agents never reads one, and that gate used to read `agents !== null`
 * ("has a load ever *answered*"), not "has one ever been *requested*" — so a
 * workspace switch during this still-pending first read found `agents` still
 * `null`, started no replacement load, and the first read then applied
 * unopposed once it landed: for the folder that was open when it *started*,
 * not the one on screen once it *finished*.
 */
it('a workspace switch during the still-pending first roster read starts its own load, and the stale first answer cannot win', async () => {
  const workspaceA: WorkspaceEntry = { path: '/work/a', name: 'a', lastOpenedAt: 1 }
  const workspaceB: WorkspaceEntry = { path: '/work/b', name: 'b', lastOpenedAt: 2 }
  const entryA: AgentEntry = { ...ENTRY, id: 'from-a' }
  const entryB: AgentEntry = { ...ENTRY, id: 'from-b' }
  const listFor = new Map<string, ReturnType<typeof deferred<readonly AgentEntry[]>>>()
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    if (method === 'agent/list') {
      const project = (params as { project?: string }).project ?? ''
      const entry = listFor.get(project) ?? deferred<readonly AgentEntry[]>()
      listFor.set(project, entry)
      return entry.promise
    }
    if (method === 'agent/seat/dry') return []
    if (method === 'workspace/open') {
      return (params as { path: string }).path === workspaceA.path ? workspaceA : workspaceB
    }
    return null
  }) as never)

  // The window's very first roster read, for A — never answered in this test.
  await store.openWorkspace(workspaceA.path)
  const firstLoad = store.loadAgents()
  expect(store.getSnapshot().agents).toBeNull() // still pending

  // The folder switches to B while that first read is still in flight. This
  // must start B's own load — the window has, after all, already asked to
  // see Agents once — rather than waiting for the stale A read to land.
  await store.openWorkspace(workspaceB.path)
  await vi.waitFor(() =>
    expect(asked.filter((one) => one.method === 'agent/list').map((one) => one.params)).toEqual([
      { project: workspaceA.path },
      { project: workspaceB.path },
    ]),
  )

  listFor.get(workspaceB.path)!.resolve([entryB])
  await vi.waitFor(() => expect(store.getSnapshot().agents).toEqual([entryB]))
  expect(store.getSnapshot().agentsProject).toBe(workspaceB.path)

  // The stale first read for A finally answers. It must not win just because
  // it was the one already running when the window first asked.
  listFor.get(workspaceA.path)!.resolve([entryA])
  await firstLoad
  expect(store.getSnapshot().agents).toEqual([entryB])
  expect(store.getSnapshot().agentsProject).toBe(workspaceB.path)
})

/**
 * `agent/changed` names the watched project root, which for a folder opened
 * inside a linked worktree is that worktree's own top — never `repo.root`,
 * which is deliberately the *main* checkout (so the session list can group a
 * worktree under the project it is a checkout of). A window whose workspace
 * carries only `repo.root` and not `checkoutRoot` would compare the notice
 * against the wrong folder and never reload.
 */
it('reloads on a notice naming a linked worktree\'s own top, opened at a subfolder of it — not the main checkout `repo.root` names', async () => {
  const worktree: WorkspaceEntry = {
    path: '/work/link', realPath: '/work/tree/pkg',
    name: 'pkg',
    lastOpenedAt: 1,
    repo: { root: '/work/main', worktree: true },
    checkoutRoot: '/work/tree',
  }
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    if (method === 'agent/list') return [ENTRY]
    if (method === 'agent/seat/dry') return [PLAN]
    if (method === 'workspace/open') return worktree
    if (method === 'workspace/recent') return [worktree]
    return null
  }) as never)

  await store.openWorkspace(worktree.path)
  await store.loadAgents()
  asked.length = 0

  // The main checkout: nobody is showing that folder's roster, ever, from here.
  handlers().onNotification({ method: 'agent/changed', params: { project: '/work/main' } })
  await Promise.resolve()
  expect(asked.some((one) => one.method === 'agent/list')).toBe(false)

  // A watch on the opened package itself reports its measured physical directory.
  handlers().onNotification({ method: 'agent/changed', params: { project: '/work/tree/pkg' } })
  await vi.waitFor(() => expect(asked.some(one => one.method === 'agent/list')).toBe(true))
  asked.length = 0

  // The worktree's own top: exactly what this window's roster is for.
  handlers().onNotification({ method: 'agent/changed', params: { project: '/work/tree' } })
  await vi.waitFor(() => expect(asked.some((one) => one.method === 'agent/list')).toBe(true))
})

/**
 * The reviewer's own probe: two dry runs for the *same* project, the newer
 * settled first — nothing about project mismatch is at stake here, only
 * whether an older generation can still overwrite a newer one that already
 * landed. Without `loadAgentPlans`'s own generation guard this goes green for
 * the wrong reason (the project-match check alone would not catch it, since
 * both answers are for the one project this window shows).
 */
it('never lets an older dry run for the same project overwrite a newer one that already answered', async () => {
  await store.loadAgents()
  const older = deferred<readonly SeatPlan[]>()
  const newer = deferred<readonly SeatPlan[]>()
  let call = 0
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    if (method === 'agent/seat/dry') {
      call += 1
      return call === 1 ? older.promise : newer.promise
    }
    return null
  }) as never)

  const olderCall = store.loadAgentPlans()
  const newerCall = store.loadAgentPlans()

  const oldPlan: SeatPlan = { ...PLAN, blocked: 'old' }
  const newPlan: SeatPlan = { ...PLAN, blocked: 'new' }
  newer.resolve([newPlan])
  await newerCall
  expect(store.getSnapshot().agentPlans.get(PLAN.id)).toEqual(newPlan)

  older.resolve([oldPlan])
  await olderCall
  expect(store.getSnapshot().agentPlans.get(PLAN.id)).toEqual(newPlan)
})

/**
 * `store.startAsAgent`: a fresh dry run for the one Agent (a sign-in since
 * the menu was drawn changes the answer), seated in the open folder when it
 * allows one, or the refusal sheet raised — never opening anything — when it
 * does not. A refusal only an open seat could find arrives from the host's
 * own `seatRefused` list instead.
 */

const SEATED: Session = {
  id: sessionId('s1'),
  runtime: runtimeId('claude-code'),
  cwd: WORKSPACE.path,
  title: 'Code reviewer',
  status: { type: 'idle' },
  createdAt: 0,
  updatedAt: 0,
  turns: [],
  itemsLoaded: true,
}

const seatPlan = (winner: number | null): SeatPlan => ({
  id: 'code-reviewer',
  identity: identityOf(ENTRY),
  from: 'prefer',
  winner,
  blocked: null,
  ceiling: winner === null ? null : { level: 'edit', hold: 'asked' },
  candidates: [
    {
      seat: { runtime: 'cursor' },
      label: 'Cursor',
      runtimeName: 'Cursor',
      state: winner === null ? 'passed' : 'taken',
      reason: winner === null ? { kind: 'signedOut' } : null,
      fix: winner === null ? { kind: 'signIn', runtime: 'cursor' } : null,
    },
  ],
})

const answering = (answers: Partial<Record<HostMethodName, (params: unknown) => unknown>>) =>
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    const answer = answers[method]
    if (answer) return answer(params)
    if (method === 'workspace/open') return WORKSPACE
    if (method === 'workspace/recent') return [WORKSPACE]
    return null
  }) as never)

it('a start the plan already refuses opens nothing, and raises the sheet with every candidate', async () => {
  answering({ 'agent/seat/dry': () => [seatPlan(null)] })
  await store.openWorkspace(WORKSPACE.path)
  expect(await store.startAsAgent('code-reviewer')).toBeNull()
  expect(asked.some((one) => one.method === 'agent/seat')).toBe(false)
  expect(store.getSnapshot().seatRefusal?.candidates.map((one) => one.reason)).toEqual([{ kind: 'signedOut' }])
  // The dry run alone never opens anything.
  expect(store.getSnapshot().seatRefusal?.opened).toBe(false)
  store.dismissSeatRefusal()
  expect(store.getSnapshot().seatRefusal).toBeNull()
})

it('starts an Agent in the verified project behind an old unavailable alias', async () => {
  const alias = '/work/selected', physical = '/work/project'
  answering({
    'workspace/open': () => ({ ...WORKSPACE, path: alias, realPath: physical, folderIdentity: 'current' }),
    'session/index': () => ({ data: [{ ...SEATED, cwd: alias, folderBinding: null, folderGone: true }] }),
    'agent/seat/dry': () => [seatPlan(0)],
    'agent/seat': () => ({ ...SEATED, cwd: physical }),
  })
  await store.openWorkspace(alias)
  await store.selectRuntime(SEATED.runtime)
  await store.loadHistory({ reset: true })
  expect(store.getSnapshot().foldersGone.has(alias)).toBe(true)
  expect(await store.startAsAgent('code-reviewer')).toBe(sessionKey(SEATED.runtime, SEATED.id))
  expect(asked.find(one => one.method === 'agent/seat')?.params).toMatchObject({ cwd: physical, project: physical })
})

it('refreshes the selected Agent and its seat in the captured folder after its alias moves', async () => {
  const alias = '/work/selected', physical = '/work/alpha', other = '/work/beta'
  const entry: AgentEntry = { ...ENTRY, origin: 'project', path: physical + '/.harnessdesk/agents/code-reviewer/AGENT.md' }
  const plan = { ...seatPlan(0), identity: identityOf(entry) }
  let moved = false
  const projectRead = (params: unknown) => {
    const { project } = params as { project: string }
    if (project !== physical && (project !== alias || moved)) throw new Error('The selected folder changed.')
  }
  answering({
    'workspace/open': () => ({ ...WORKSPACE, path: alias, realPath: physical, folderIdentity: 'alpha' }),
    'agent/list': params => { projectRead(params); return [entry] },
    'agent/seat/dry': params => { projectRead(params); return [plan] },
    'agent/seat': () => ({ ...SEATED, cwd: physical }),
  })
  await store.openWorkspace(alias)
  await store.loadAgents()
  const selected = store.getSnapshot().agents![0]!
  moved = true
  asked.length = 0
  handlers().onNotification({ method: 'agent/changed', params: { project: other } })
  expect(asked).toEqual([])
  handlers().onNotification({ method: 'agent/changed', params: { project: physical } })
  await vi.waitFor(() => expect(asked.map(one => one.method)).toContain('agent/list'))
  await store.loadAgents()
  expect(store.getSnapshot()).toMatchObject({ agentsProject: alias, agentsStale: false, agentsProblem: null, agentPlansFailed: false })
  expect(store.getSnapshot().agentPlans.get(entry.id)).toEqual(plan)
  expect(await store.startAsAgent(selected)).toBe(sessionKey(SEATED.runtime, SEATED.id))
  const scope = { project: physical, expectedFolder: { path: physical, identity: 'alpha' } }
  expect(asked.filter(one => one.method === 'agent/list').map(one => one.params)).toEqual([scope, scope])
  const checks = asked.filter(one => one.method === 'agent/seat/dry').map(one => one.params)
  expect(checks).toContainEqual(scope)
  expect(checks.at(-1)).toEqual({ ...scope, ids: [entry.id], intent: 'start' })
  expect(asked.find(one => one.method === 'agent/seat')?.params).toEqual({ id: entry.id, ...scope, cwd: physical, expected: identityOf(entry) })
  expect(store.getSnapshot().notices).toEqual([])
})

it.each(['path', 'identity'])('drops earlier plans and a pending Start when the same alias opens a different folder %s', async change => {
  const alias = '/work/selected', alpha = '/work/alpha', beta = '/work/beta'
  const oldPlan = { ...seatPlan(0), from: 'machine' as const }, pendingPlan = deferred<readonly SeatPlan[]>()
  const pendingRoster = deferred<readonly AgentEntry[]>()
  let identity = 'first', physical = alpha, holdPlans = false, holdRoster = false
  answering({
    'workspace/open': () => ({ ...WORKSPACE, path: alias, realPath: physical, folderIdentity: identity }),
    'agent/list': () => holdRoster ? pendingRoster.promise : [ENTRY],
    'agent/seat/dry': () => holdPlans ? pendingPlan.promise : [seatPlan(null)],
    'agent/seat': () => SEATED,
  })
  await store.openWorkspace(alias)
  await store.loadAgents()
  holdPlans = true
  const checking = store.loadAgentPlans(), starting = store.startAsAgent(ENTRY)
  holdRoster = true
  physical = change === 'path' ? beta : alpha
  identity = 'second'
  await store.openWorkspace(alias)
  await vi.waitFor(() => expect(asked.filter(one => one.method === 'agent/list')).toHaveLength(2))
  expect(store.getSnapshot().agentsStale).toBe(true)
  pendingPlan.resolve([oldPlan])
  await checking
  expect(await starting).toBeNull()
  expect(asked.some(one => one.method === 'agent/seat')).toBe(false)
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).not.toEqual(oldPlan)
  holdPlans = false
  pendingRoster.resolve([ENTRY])
  await vi.waitFor(() => expect(store.getSnapshot().agentsStale).toBe(false))
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toEqual(seatPlan(null))
})

it('reloads a legacy selection when a matching recent supplies its verified physical folder', async () => {
  const legacy: WorkspaceEntry = { ...WORKSPACE, path: '/work/selected' }
  const bound = { ...legacy, realPath: '/work/alpha', folderIdentity: 'alpha' }
  let recent: WorkspaceEntry = legacy
  answering({
    'workspace/open': () => legacy,
    'workspace/recent': () => [recent],
    'agent/list': () => [ENTRY],
    'agent/seat/dry': () => [PLAN],
  })
  await store.openWorkspace(legacy.path)
  await store.loadAgents()
  asked.length = 0
  recent = bound
  await store.loadWorkspaces()
  await vi.waitFor(() => expect(asked.filter(one => one.method.startsWith('agent/'))).toEqual([
    { method: 'agent/list', params: { project: bound.realPath, expectedFolder: { path: bound.realPath, identity: bound.folderIdentity } } },
    { method: 'agent/seat/dry', params: { project: bound.realPath, expectedFolder: { path: bound.realPath, identity: bound.folderIdentity } } },
  ]))
  expect(store.getSnapshot()).toMatchObject({ agentsStale: false, agentsProject: legacy.path })
})

it('a start the plan allows is seated in the open folder, and shown', async () => {
  answering({ 'agent/seat/dry': () => [seatPlan(0)], 'agent/seat': () => SEATED })
  await store.openWorkspace(WORKSPACE.path)
  const key = await store.startAsAgent('code-reviewer')
  expect(key).toBe(sessionKey(runtimeId('claude-code'), SEATED.id))
  expect(asked.find((one) => one.method === 'agent/seat')?.params).toEqual({
    id: 'code-reviewer',
    cwd: WORKSPACE.path,
    project: WORKSPACE.path,
  })
  expect(store.getSnapshot().sessions.has(key!)).toBe(true)
  expect(store.getSnapshot().seatRefusal).toBeNull()
})

it('refuses a selected definition from another checkout before and after its dry run', async () => {
  const other = { ...WORKSPACE, path: '/work/other', name: 'other' }
  const first = { ...ENTRY, path: '/work/first/AGENT.md', digest: 'first' }
  const second = { ...ENTRY, path: '/work/other/AGENT.md', digest: 'other' }
  const planned = deferred<readonly SeatPlan[]>()
  answering({
    'workspace/open': raw => (raw as { path: string }).path === other.path ? other : WORKSPACE,
    'agent/list': raw => (raw as { project: string }).project === other.path ? [second] : [first],
    'agent/seat/dry': raw => (raw as { ids?: string[] }).ids ? planned.promise : [],
    'agent/seat': () => SEATED,
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  const starting = store.startAsAgent(first)
  await store.openWorkspace(other.path)
  await vi.waitFor(() => expect(store.getSnapshot().agentsProject).toBe(other.path))
  planned.resolve([{ ...seatPlan(0), identity: identityOf(second) }])
  expect(await starting).toBeNull()
  const requests = asked.length
  expect(await store.startAsAgent(first)).toBeNull()
  expect(asked.slice(requests).some(item => item.method === 'agent/seat/dry')).toBe(false)
  expect(asked.some(item => item.method === 'agent/seat')).toBe(false)
  expect(await store.startAsAgent(second)).toBeTruthy()
  expect(asked.find(item => item.method === 'agent/seat')?.params).toMatchObject({ id: ENTRY.id, project: other.path, expected: { path: second.path, origin: second.origin, digest: second.digest } })
})

it('keeps a failed catalogue read-only during a retry of the same folder', async () => {
  const refresh = deferred<readonly AgentEntry[]>()
  let reads = 0
  answering({ 'agent/list': () => {
    reads++
    if (reads === 2) throw new Error('Read failed')
    return reads === 1 ? [ENTRY] : refresh.promise
  }, 'agent/seat/dry': () => [] })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  await store.loadAgents()
  const retry = store.loadAgents()
  expect(store.getSnapshot().agentsStale).toBe(true)
  const count = asked.length
  expect(await store.startAsAgent(ENTRY)).toBeNull()
  expect(asked.slice(count).some(call => call.method === 'agent/seat/dry')).toBe(false)
  refresh.resolve([ENTRY])
  await retry
  expect(store.getSnapshot().agentsStale).toBe(false)
})

it.each([
  ['content', { ...identityOf(ENTRY), digest: 'replacement' }],
  ['path', { ...identityOf(ENTRY), path: '/other/AGENT.md' }],
  ['source', { ...identityOf(ENTRY), origin: 'user' }],
  ['unreadable file', { ...identityOf(ENTRY), digest: null }],
  ['missing file', null],
  ['older host', undefined],
] as const)('discards a dry run with a different or unverified %s while preserving other confirmed plans', async (_cause, identity) => {
  const other = { ...ENTRY, id: 'another', path: '/app/agents/another/AGENT.md' }
  const mismatch = { ...seatPlan(0), identity }
  const matching = { ...PLAN, id: other.id, identity: identityOf(other) }
  answering({ 'agent/list': () => [ENTRY, other], 'agent/seat/dry': params =>
    (params as { ids?: readonly string[] }).ids ? [{ ...mismatch, winner: null }] : [mismatch, matching],
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  expect([...store.getSnapshot().agentPlans.keys()]).toEqual([other.id])
  expect(store.getSnapshot().agentPlansFailed).toBe(true)
  expect(await store.startAsAgent(ENTRY)).toBeNull()
  expect(store.getSnapshot().seatRefusal).toBeNull()
  expect(store.getSnapshot().agentPlans.has(ENTRY.id)).toBe(false)
  expect(asked.filter(call => call.method === 'agent/list')).toHaveLength(1)
  expect(asked.filter(call => call.method === 'agent/seat/dry')).toHaveLength(2)
  expect(asked.some(call => call.method === 'agent/seat')).toBe(false)
})

it.each(['completes', 'fails'])('retains checked seats during an unchanged refresh and preserves a newer individual check when the older refresh %s', async outcome => {
  const pending = deferred<readonly SeatPlan[]>()
  let bulk = 0
  const fresh = seatPlan(0)
  answering({ 'agent/list': () => [{ ...ENTRY }], 'agent/seat': () => SEATED, 'agent/seat/dry': params =>
    (params as { ids?: readonly string[] }).ids ? [fresh] : ++bulk === 1 ? [PLAN] : pending.promise,
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  const refresh = store.loadAgents()
  await vi.waitFor(() => expect(bulk).toBe(2))
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toBe(PLAN)
  expect(await store.startAsAgent(ENTRY)).toBeTruthy()
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toBe(fresh)
  if (outcome === 'completes') pending.resolve([PLAN])
  else pending.reject(new Error('Seats unavailable'))
  await refresh
  expect(store.getSnapshot().agentPlans.get(ENTRY.id)).toBe(fresh)
})

it('an older batch cannot restore a previously allowed plan after a newer Start discovers a replacement', async () => {
  const pending = deferred<readonly SeatPlan[]>()
  const old = seatPlan(0)
  const replaced = { ...old, identity: { ...identityOf(ENTRY), digest: 'replacement' } }
  let batches = 0
  answering({ 'agent/list': () => [ENTRY], 'agent/seat/dry': params =>
    (params as { ids?: readonly string[] }).ids ? [replaced] : ++batches === 1 ? [old] : pending.promise,
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  const older = store.loadAgentPlans()
  expect(await store.startAsAgent(ENTRY)).toBeNull()
  expect(asked.some(call => call.method === 'agent/seat')).toBe(false)
  pending.resolve([old])
  await older
  expect(store.getSnapshot().agentPlans.has(ENTRY.id)).toBe(false)
  expect(store.getSnapshot().agentPlansFailed).toBe(true)
  expect(store.getSnapshot().seatRefusal).toBeNull()
})

it('a higher ceiling a person chose is the seating’s grant; without one the host seats at its default (#897)', async () => {
  answering({ 'agent/seat/dry': () => [seatPlan(0)], 'agent/seat': () => SEATED })
  await store.openWorkspace(WORKSPACE.path)
  await store.startAsAgent('code-reviewer', { ceiling: 'merge' })
  expect(asked.filter((one) => one.method === 'agent/seat').map((one) => one.params)).toEqual([
    { id: 'code-reviewer', cwd: WORKSPACE.path, project: WORKSPACE.path, permission: 'merge' },
  ])
})

it('a fix asked for from deep inside is held until the shell takes it where it is fixed', () => {
  store.askSeatFix({ kind: 'signIn', runtime: 'cursor' }, 'code-reviewer')
  expect(store.getSnapshot().seatFix).toEqual({ fix: { kind: 'signIn', runtime: 'cursor' }, agent: 'code-reviewer' })
  store.askSeatFix(null)
  expect(store.getSnapshot().seatFix).toBeNull()
})

it('a refusal only an open seat could find raises the same sheet, from the host’s own list — and says a seat was tried', async () => {
  answering({
    'agent/seat/dry': () => [seatPlan(0)],
    'agent/seat': () => {
      throw Object.assign(new Error('No seat could be opened for this Agent'), {
        code: 'seatRefused',
        data: {
          candidates: [
            {
              ...seatPlan(null).candidates[0],
              reason: { kind: 'openedOtherwise', differences: [{ field: 'effort', asked: 'high', running: 'low' }] },
              fix: { kind: 'seats' },
            },
          ],
        },
      })
    },
  })
  await store.openWorkspace(WORKSPACE.path)
  expect(await store.startAsAgent('code-reviewer')).toBeNull()
  expect(store.getSnapshot().seatRefusal?.candidates[0]?.reason).toEqual({
    kind: 'openedOtherwise',
    differences: [{ field: 'effort', asked: 'high', running: 'low' }],
  })
  // It tried a seat before this failed — "Nothing was opened" would be false.
  expect(store.getSnapshot().seatRefusal?.opened).toBe(true)
})

it('a seat opened and its brief could not be handed over says so in a sentence naming the Agent, never the host’s', async () => {
  answering({
    'agent/list': () => [ENTRY],
    'agent/seat/dry': () => [seatPlan(0)],
    'agent/seat': () => {
      throw Object.assign(new Error('Code reviewer was seated on Claude · Opus 5 · High, and its brief could not be handed over, so the conversation was closed: disk full'), {
        code: 'briefNotHandedOver',
      })
    },
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  expect(await store.startAsAgent('code-reviewer')).toBeNull()
  // No refusal sheet: this is not a list of candidates, and nothing about a seat spec reaches the UI.
  expect(store.getSnapshot().seatRefusal).toBeNull()
  const notice = store.getSnapshot().notices.at(-1)
  expect(notice?.message).toContain('Code reviewer')
  expect(notice?.message).not.toContain('Opus 5 · High')
})

/**
 * `readSeatAgent`: the Agent a seated conversation was seated as, read once
 * per folder and id, and again once the roster moves. A conversation with no
 * `agent` setting — the plain path — never asks: `useSeatAgent` reads nothing
 * for it (its own tests, per surface), and this store method itself is
 * simply never called for one.
 */
it('reads the Agent a seated conversation was seated as once, for its folder, and again when the roster moves', async () => {
  answering({ 'agent/read': () => ENTRY })
  store.readSeatAgent('/w/storefront', 'code-reviewer')
  store.readSeatAgent('/w/storefront', 'code-reviewer')
  await vi.waitFor(() =>
    expect(store.getSnapshot().seatAgents.get(seatAgentKey('/w/storefront', 'code-reviewer'))).toEqual(ENTRY),
  )
  expect(asked.filter((one) => one.method === 'agent/read').map((one) => one.params)).toEqual([
    { id: 'code-reviewer', project: '/w/storefront' },
  ])
  handlers().onNotification({ method: 'agent/changed', params: { project: null } })
  await vi.waitFor(() => expect(asked.filter((one) => one.method === 'agent/read')).toHaveLength(2))
})

it('a read that fails leaves the Agent unread, rather than saying it is gone', async () => {
  answering({
    'agent/read': () => {
      throw new Error('offline')
    },
  })
  store.readSeatAgent('/w/storefront', 'code-reviewer')
  await vi.waitFor(() => expect(asked.some((one) => one.method === 'agent/read')).toBe(true))
  // Still unread — not `null`, which would say the Agent is gone.
  expect(store.getSnapshot().seatAgents.has(seatAgentKey('/w/storefront', 'code-reviewer'))).toBe(false)
})

it('customizing and removing read the roster again, and say why when the host refuses', async () => {
  const copy = { ...ENTRY, origin: 'user' as const, path: '/u/.harnessdesk/agents/code-reviewer/AGENT.md' }
  answering({
    'agent/list': () => [copy],
    // loadAgents() below draws a dry run too; this test cares about neither its shape nor its content.
    'agent/seat/dry': () => [],
    'agent/copy': () => copy,
    'agent/remove': () => {
      throw new Error('Moving an Agent to the Trash needs the desktop app.')
    },
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  asked.length = 0
  expect(await store.customizeAgent('code-reviewer', 'builtin', 'user')).toEqual(copy)
  expect(asked.find((one) => one.method === 'agent/copy')?.params).toEqual({
    id: 'code-reviewer',
    from: 'builtin',
    to: 'user',
    project: WORKSPACE.path,
  })
  await vi.waitFor(() => expect(asked.some((one) => one.method === 'agent/list')).toBe(true))
  await expect(store.trashAgent('code-reviewer', 'user')).rejects.toThrow('needs the desktop app')
})

it('copies a new Agent into the selected checkout while the previous roster is still visible', async () => {
  answering({ 'agent/list': () => [ENTRY], 'agent/seat/dry': () => [], 'agent/copy': () => ENTRY })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  await store.customizeAgent('code-reviewer', 'builtin', 'project', '/w/other-checkout')
  expect(asked.find(one => one.method === 'agent/copy')?.params).toEqual({
    id: 'code-reviewer', from: 'builtin', to: 'project', project: '/w/other-checkout',
  })
})

it("reads this Mac's seats when asked, keeps what setting them answers, and reads them again when they change", async () => {
  const seating = { revision: 1, path: '/u/.harnessdesk/seating.json', entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }] }], problems: [] }
  answering({
    'agent/seating/read': () => seating,
    'agent/seating/set': () => ({ ...seating, revision: 2, entries: [] }),
    'agent/seat/dry': () => [],
  })
  expect(store.getSnapshot().seating).toBeNull()
  await store.loadSeating()
  expect(store.getSnapshot().seating).toEqual(seating)
  await store.setSeating('code-reviewer', null, seating.entries[0]!.seats)
  expect(asked.find((one) => one.method === 'agent/seating/set')?.params).toEqual({
    id: 'code-reviewer',
    seats: null,
    expected: seating.entries[0]!.seats,
  })
  expect(store.getSnapshot().seating?.entries).toEqual([])
  asked.length = 0
  handlers().onNotification({ method: 'agent/changed', params: { project: null } })
  await vi.waitFor(() => expect(asked.some((one) => one.method === 'agent/seating/read')).toBe(true))
})

it('never lets a seating read delayed across a write move the state backward', async () => {
  const before = {
    revision: 1,
    path: '/u/.harnessdesk/seating.json',
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }] }],
    problems: [],
  }
  const after = {
    ...before,
    revision: 2,
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'claude-code' }] }],
  }
  const staleRead = deferred<typeof before>()
  answering({
    'agent/seating/read': () => staleRead.promise,
    'agent/seating/set': () => after,
    'agent/seat/dry': () => [],
  })

  const read = store.loadSeating()
  await store.setSeating('code-reviewer', after.entries[0]!.seats)
  expect(store.getSnapshot().seating).toEqual(after)

  staleRead.resolve(before)
  await read
  expect(store.getSnapshot().seating).toEqual(after)
})

it('keeps a successful seating write authoritative while its notification reload is pending or fails', async () => {
  vi.spyOn(store.transport, 'request').mockResolvedValueOnce({} as never)
  await store.loadPreferences()
  const before = {
    revision: 1,
    path: '/u/.harnessdesk/seating.json',
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }] }],
    problems: [],
  }
  const after = {
    ...before,
    revision: 2,
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'claude-code' }] }],
  }
  const setAnswer = deferred<typeof after>()
  const notificationRead = deferred<typeof after>()
  let reads = 0
  answering({
    'agent/seating/read': () => (++reads === 1 ? before : notificationRead.promise),
    'agent/seating/set': () => {
      handlers().onNotification({ method: 'agent/changed', params: { project: null } })
      return setAnswer.promise
    },
    'agent/seat/dry': () => [],
  })

  await store.loadSeating()
  const write = store.setSeating('code-reviewer', after.entries[0]!.seats, before.entries[0]!.seats)
  await vi.waitFor(() => expect(reads).toBe(2))

  setAnswer.resolve(after)
  await write
  expect(store.getSnapshot().seating).toEqual(after)

  notificationRead.reject(new Error('notification reload failed'))
  await vi.waitFor(() => expect(store.getSnapshot().inbox.at(-1)?.title).toContain('notification reload failed'))
  expect(store.getSnapshot().seating).toEqual(after)
})

it('keeps a newer authoritative notification result over an older seating write result', async () => {
  const before = {
    revision: 1,
    path: '/u/.harnessdesk/seating.json',
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }] }],
    problems: [],
  }
  const afterWrite = {
    ...before,
    revision: 2,
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'claude-code' }] }],
  }
  const afterNewerChange = {
    ...before,
    revision: 3,
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'cursor' }] }],
  }
  const setAnswer = deferred<typeof afterWrite>()
  const notificationRead = deferred<typeof afterNewerChange>()
  let reads = 0
  answering({
    'agent/seating/read': () => (++reads === 1 ? before : notificationRead.promise),
    'agent/seating/set': () => {
      handlers().onNotification({ method: 'agent/changed', params: { project: null } })
      return setAnswer.promise
    },
    'agent/seat/dry': () => [],
  })

  await store.loadSeating()
  const write = store.setSeating('code-reviewer', afterWrite.entries[0]!.seats, before.entries[0]!.seats)
  await vi.waitFor(() => expect(reads).toBe(2))

  notificationRead.resolve(afterNewerChange)
  await vi.waitFor(() => expect(store.getSnapshot().seating).toEqual(afterNewerChange))
  setAnswer.resolve(afterWrite)
  await write

  expect(store.getSnapshot().seating).toEqual(afterNewerChange)
})

it('draws a successful seating set after a pre-write external read applied and the write notification reload failed', async () => {
  const initial = {
    revision: 3,
    path: '/u/.harnessdesk/seating.json',
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }] }],
    problems: [],
  }
  const before = {
    ...initial,
    revision: 4,
    entries: [...initial.entries, { id: 'scout', seats: [{ runtime: 'cursor' }] }],
  }
  const after = {
    ...before,
    revision: 5,
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'claude-code' }] }, before.entries[1]!],
  }
  const externalRead = deferred<typeof before>()
  const setAnswer = deferred<typeof after>()
  let reads = 0
  answering({
    'agent/seating/read': () => {
      reads += 1
      if (reads === 1) return initial
      if (reads === 2) return externalRead.promise
      throw new Error('the write notification reload failed')
    },
    'agent/seating/set': () => setAnswer.promise,
    'agent/seat/dry': () => [],
  })

  await store.loadSeating()
  const write = store.setSeating('code-reviewer', after.entries[0]!.seats, initial.entries[0]!.seats)
  let writeSettled = false
  void write.then(() => {
    writeSettled = true
  })

  // An unrelated external change asks after the local set, but answers with
  // the state from before that set reaches the host's serialized file queue.
  handlers().onNotification({ method: 'agent/changed', params: { project: null, revision: before.revision } })
  await vi.waitFor(() => expect(reads).toBe(2))
  externalRead.resolve(before)
  await vi.waitFor(() => expect(store.getSnapshot().seating).toEqual(before))

  // The set now writes revision 5. Its own notification arrives before its
  // result, as the host sends it, but that reload fails. The successful set
  // result is still the authoritative state that must be drawn.
  handlers().onNotification({ method: 'agent/changed', params: { project: null, revision: after.revision } })
  await vi.waitFor(() => expect(reads).toBe(3))
  await Promise.resolve()
  expect(writeSettled).toBe(false)
  setAnswer.resolve(after)
  await write

  expect(writeSettled).toBe(true)
  expect(store.getSnapshot().seating).toEqual(after)
})

it('ignores an older seating revision that answers after a newer set result', async () => {
  const before = {
    revision: 8,
    path: '/u/.harnessdesk/seating.json',
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'codex' }] }],
    problems: [],
  }
  const after = {
    ...before,
    revision: 9,
    entries: [{ id: 'code-reviewer', seats: [{ runtime: 'claude-code' }] }],
  }
  const olderRead = deferred<typeof before>()
  const setAnswer = deferred<typeof after>()
  let reads = 0
  answering({
    'agent/seating/read': () => (++reads === 1 ? before : olderRead.promise),
    'agent/seating/set': () => setAnswer.promise,
    'agent/seat/dry': () => [],
  })

  await store.loadSeating()
  const write = store.setSeating('code-reviewer', after.entries[0]!.seats, before.entries[0]!.seats)
  handlers().onNotification({ method: 'agent/changed', params: { project: null } })
  await vi.waitFor(() => expect(reads).toBe(2))

  setAnswer.resolve(after)
  await write
  expect(store.getSnapshot().seating).toEqual(after)

  olderRead.resolve(before)
  await olderRead.promise
  await Promise.resolve()
  expect(store.getSnapshot().seating).toEqual(after)
})

/**
 * Correction 1 (task-16-corrections.md): a real change is not always told by
 * a notice — a second window's set() answers `wrote: false` and pushes
 * nothing when it changes nothing — so `setSeating` re-reads the plans
 * itself, once its own write answers, rather than waiting on a notice that
 * may never come.
 */
it('re-reads the plans once its own set answers, without waiting for a notice', async () => {
  let dryRuns = 0
  answering({
    'agent/seating/set': () => ({ revision: 1, path: '/u/.harnessdesk/seating.json', entries: [], problems: [] }),
    'agent/seat/dry': () => {
      dryRuns += 1
      return []
    },
  })
  await store.setSeating('code-reviewer', null)
  expect(dryRuns).toBe(1)
})

it('shows and writes an Agent’s ceiling line in the roster’s project, and draws the answer at once', async () => {
  const projectEntry: AgentEntry = { ...ENTRY, origin: 'project', path: '/work/storefront/.harnessdesk/agents/code-reviewer/AGENT.md' }
  const written: AgentEntry = { ...projectEntry, digest: 'written', definition: { ...projectEntry.definition!, ceilingFrom: 'ceiling', ceiling: 'read' } }
  answering({
    'agent/list': () => [projectEntry],
    'agent/seat/dry': () => [],
    'agent/ceiling/preview': () => ({ path: projectEntry.path, digest: 'preview-digest', line: 3, before: 'permission: read', after: 'ceiling: read', diff: 'diff' }),
    'agent/ceiling/write': () => written,
  })
  await store.openWorkspace(WORKSPACE.path)
  await store.loadAgents()
  asked.length = 0
  const preview = await store.previewCeiling(projectEntry, 'read')
  expect(preview.digest).toBe('preview-digest')
  await store.writeCeiling(projectEntry, 'read', preview.digest)
  expect(asked.map((one) => [one.method, one.params])).toEqual([
    ['agent/ceiling/preview', { id: 'code-reviewer', origin: 'project', project: WORKSPACE.path, level: 'read' }],
    ['agent/ceiling/write', { id: 'code-reviewer', origin: 'project', project: WORKSPACE.path, level: 'read', digest: 'preview-digest' }],
  ])
  expect(store.getSnapshot().agents).toEqual([written])
})

it('user updates omit project and built-ins never reach the wire', async () => {
  const user: AgentEntry = { ...ENTRY, origin: 'user', path: '/u/agents/code-reviewer/AGENT.md' }
  answering({
    'agent/ceiling/preview': () => ({ path: user.path, digest: 'd', line: 1, before: null, after: 'ceiling: read', diff: 'diff' }),
    'agent/ceiling/write': () => user,
  })
  await store.previewCeiling(user, 'read')
  await store.writeCeiling(user, 'read', 'd')
  expect(asked.map((one) => one.params)).toEqual([
    { id: 'code-reviewer', origin: 'user', level: 'read' },
    { id: 'code-reviewer', origin: 'user', level: 'read', digest: 'd' },
  ])
  asked.length = 0
  await expect(store.previewCeiling(ENTRY, 'read')).rejects.toThrow('Customize it first')
  await expect(store.writeCeiling(ENTRY, 'read', 'd')).rejects.toThrow('Customize it first')
  expect(asked).toEqual([])
})

it('a completed write in the previous project cannot replace this project’s roster', async () => {
  const workspaceA: WorkspaceEntry = { path: '/work/a', name: 'a', lastOpenedAt: 1 }
  const workspaceB: WorkspaceEntry = { path: '/work/b', name: 'b', lastOpenedAt: 2 }
  const entryA: AgentEntry = { ...ENTRY, origin: 'project', path: '/work/a/.harnessdesk/agents/code-reviewer/AGENT.md' }
  // Keep the exact target identity to isolate the project-scope guard: the
  // newer roster may already have re-read this same linked Agent path.
  const entryB: AgentEntry = { ...ENTRY, origin: 'project', path: entryA.path, digest: 'newer-b' }
  const writtenA: AgentEntry = { ...entryA, digest: 'written-a', definition: { ...entryA.definition!, ceilingFrom: 'ceiling' } }
  const pending = deferred<AgentEntry>()
  let open = workspaceA
  vi.spyOn(store.transport, 'request').mockImplementation((async (method: HostMethodName, params: unknown) => {
    asked.push({ method, params })
    if (method === 'workspace/open') {
      open = (params as { path: string }).path === workspaceA.path ? workspaceA : workspaceB
      return open
    }
    if (method === 'workspace/recent') return [workspaceA, workspaceB]
    if (method === 'agent/list') return open.path === workspaceA.path ? [entryA] : [entryB]
    if (method === 'agent/seat/dry') return []
    if (method === 'agent/ceiling/write') return pending.promise
    return null
  }) as never)
  await store.openWorkspace(workspaceA.path)
  await store.loadAgents()
  const write = store.writeCeiling(entryA, 'read', 'd')
  await store.openWorkspace(workspaceB.path)
  await vi.waitFor(() => expect(store.getSnapshot().agentsProject).toBe(workspaceB.path))
  pending.resolve(writtenA)
  await write
  expect(store.getSnapshot().agents).toEqual([entryB])
})

it('targets the open physical folder for Agent file actions after its selected spelling moves', async () => {
  const alias = '/work/selected', physical = '/work/alpha'
  const entry: AgentEntry = { ...ENTRY, origin: 'project', path: physical + '/.harnessdesk/agents/code-reviewer/AGENT.md' }
  answering({
    'workspace/open': () => ({ ...WORKSPACE, path: alias, realPath: physical, folderIdentity: 'first' }),
    'agent/list': () => [entry], 'agent/seat/dry': () => [],
    'agent/ceiling/write': () => entry, 'attachment/edit/write': () => entry,
    'agent/copy': () => entry, 'agent/create': () => entry,
  })
  await store.openWorkspace(alias)
  await store.loadAgents()
  asked.length = 0
  await store.readAgentNotes(entry.id, entry.origin)
  await store.readAgentAttachments(entry.id, entry.origin)
  await store.previewCeiling(entry, 'read')
  await store.writeCeiling(entry, 'read', 'digest')
  await store.previewAttachmentEdit(entry, [], [])
  await store.writeAttachmentEdit(entry, [], [], 'digest')
  await store.clearAgentNotes(entry.id, 'project', 'digest')
  await store.revealAgent(entry.id, entry.origin)
  await store.customizeAgent(entry.id, entry.origin, 'user')
  await store.saveAsAgent({ name: 'Reader', description: '', ceiling: 'read', seat: { runtime: 'cursor' }, to: 'project' })
  await store.trashAgent(entry.id, 'project')
  const files = asked.filter(one => one.method !== 'agent/list' && one.method !== 'agent/seat/dry')
  expect(files).toHaveLength(11)
  expect(files.map(one => (one.params as { project: string }).project)).toEqual(Array(11).fill(physical))
})

it.each(['ceiling', 'attachments'])('ignores a late %s write after another folder takes the same selected spelling', async kind => {
  const alias = '/work/selected', physical = '/work/worktree'
  const entry: AgentEntry = { ...ENTRY, origin: 'project', path: physical + '/.harnessdesk/agents/code-reviewer/AGENT.md' }
  const later = { ...entry, digest: 'second-read' }, pending = deferred<AgentEntry>()
  let identity = 'first'
  answering({
    'workspace/open': () => ({ ...WORKSPACE, path: alias, realPath: physical, folderIdentity: identity }),
    'agent/list': () => identity === 'first' ? [entry] : [later], 'agent/seat/dry': () => [],
    'agent/ceiling/write': () => pending.promise, 'attachment/edit/write': () => pending.promise,
  })
  await store.openWorkspace(alias)
  await store.loadAgents()
  const write = kind === 'ceiling' ? store.writeCeiling(entry, 'read', 'digest') : store.writeAttachmentEdit(entry, [], [], 'digest')
  identity = 'second'
  await store.openWorkspace(alias)
  await vi.waitFor(() => expect(store.getSnapshot().agents).toEqual([later]))
  const earlier = { ...entry, digest: 'first-saved' }
  pending.resolve(earlier)
  expect(await write).toEqual(earlier)
  expect(store.getSnapshot().agents).toEqual([later])
})

it('retains the selected package binding for Agent requests that address its checkout top', async () => {
  const path = '/work/selected', physical = '/work/main/package', checkout = '/work/main'
  const expectedFolder = { path: physical, identity: 'package-one' }
  const entry: AgentEntry = { ...ENTRY, origin: 'project', path: checkout + '/.harnessdesk/agents/code-reviewer/AGENT.md' }
  const target = { kind: 'agent' as const, origin: 'project' as const, root: checkout, id: entry.id }
  answering({
    'workspace/open': () => ({ ...WORKSPACE, path, realPath: physical, folderIdentity: expectedFolder.identity, checkoutRoot: checkout }),
    'agent/list': () => [entry], 'agent/seat/dry': () => [{ ...seatPlan(0), identity: identityOf(entry) }],
    'agent/seat': () => ({ ...SEATED, cwd: physical }), 'agent/copy': () => entry, 'agent/create': () => entry,
  })
  await store.openWorkspace(path)
  asked.length = 0
  await store.loadAgents()
  await store.readAuthoring(target)
  await store.previewAgentEdit(target, 'd', { key: 'ceiling', value: 'read' })
  await store.previewAuthoringSave({ target, expected: null, source: 'new' })
  await store.readAgent(entry.id, checkout)
  await store.previewCeiling(entry, 'read')
  await store.readAgentAttachments(entry.id, entry.origin)
  await store.readAgentNotes(entry.id, entry.origin)
  await store.reviewAttachments(entry.id, entry.origin, physical)
  await store.revealAgent(entry.id, entry.origin)
  await store.customizeAgent(entry.id, 'builtin', 'project', checkout)
  await store.saveAsAgent({ name: 'Helper', description: '', seat: { runtime: 'cursor' }, ceiling: 'read', to: 'project' })
  await store.startAsAgent(entry)
  const scoped = asked.filter(one => /^(agent\/|attachment\/|authoring\/)/.test(one.method))
  expect(scoped.map(one => one.method)).toContain('agent/seat')
  for (const request of scoped) expect(request.params, request.method).toMatchObject({ expectedFolder })
  asked.length = 0
  await store.agentsIn('/elsewhere')
  expect(asked).toEqual([{ method: 'agent/list', params: { project: '/elsewhere' } }])
})

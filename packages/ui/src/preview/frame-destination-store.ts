import { DEFAULT_LANE_PREFERENCES, parseClientMessage, sameWorkspaceFolderIdentity } from '@harnessdesk/protocol'
import { projectActionFolder } from '../lib/chats'
import type { TransportEvents } from '../lib/transport'
import { AppStore, type AppSnapshot } from '../state/store'
import type { Worktree, HostMethodName, HostParams, RuntimeId, SessionId } from '@harnessdesk/protocol'
import { runtimeId, sessionId, sessionKey, sessionIndexCompare, sessionIndexCursorOf } from '@harnessdesk/protocol'
import { focusedPane } from '../state/layout'
import { destinationOf } from '../state/destinations'
import { answerAssistants } from './assistants-fixture'
import { PREVIEW_PAGE_PICTURE, PREVIEW_PLAY, playFindingTurn } from './browser-work-fixture'
import { captureHealth, provenancePage, sceneCommit } from './provenance-fixture'
export const frameDestinationStore = (fixture: AppStore, { workspaceOutsideGit = false, playConversation = false } = {}): AppStore => {
  const store = new AppStore('ws://localhost:0/')
  // The preview destination shares its fixture's explicit clock.
  store.hostTime = () => fixture.hostTime()
  const seed: AppSnapshot = fixture.getSnapshot()
  const playKey = playConversation ? seed.activeSessionKey : null
  if (playKey) {
    const session = seed.sessions.get(playKey)!
    const cart = { ...session, title: 'Check the cart', status: { type: 'idle' as const }, turns: [playFindingTurn()] }
    Object.assign(seed, {
      sessions: new Map(seed.sessions).set(playKey, cart),
      history: seed.history.map(one => sessionKey(one.runtime, one.id) === playKey ? cart : one),
    })
  }
  const setupFixture = new URLSearchParams(location.search).has('frame-worktree-setup')
  if (setupFixture && seed.workspace) {
    if (new URLSearchParams(location.search).get('frame-worktree-setup') === 'default') Object.assign(seed, { draftPlace: null, workspace: { ...seed.workspace, git: { branch: 'development', sha: 'a'.repeat(40) }, repo: { root: seed.workspace.path, worktree: false }, realPath: seed.workspace.path, checkoutRoot: seed.workspace.path } })
    else Object.assign(seed, { draftPlace: { kind: 'worktree', root: seed.workspace.path, name: 'setup-preview', base: 'development' } })
  }
  let setupCheckout: Worktree | null = null
  const view = focusedPane(seed.layout).view
  const current = destinationOf(view.kind === 'conversation' || view.kind === 'room' ? view : { kind: 'conversation', session: null })
  Object.assign(store.getSnapshot(), seed, { workbench: { ...seed.workbench, navigation: { current, back: [], forward: [] } } })
  const fixtureRequest = fixture.transport.request.bind(fixture.transport)
  // Capture after the scene applies its initial facts; keep the full index
  // when the store replaces its displayed first page with a smaller slice.
  let indexedHistory: AppSnapshot['history'] | null = null
  let terminalSequence = 0
  store.transport.request = (async (method: HostMethodName, params: HostParams<HostMethodName>) => {
    if (method === 'workspace/verifyFolder') {
      const { folder } = params as HostParams<'workspace/verifyFolder'>
      const known = projectActionFolder(store.getSnapshot(), folder.path)
      return known?.path === folder.path && (folder.identity === undefined || sameWorkspaceFolderIdentity(folder.identity, known.identity))
    }
    if (method === 'simulator/state') return fixture.readSimulator()
    if (method === 'simulator/setDefault') return fixture.setDefaultSimulator((params as HostParams<'simulator/setDefault'>).udid)
    if (method === 'simulator/remove') return fixture.removeSimulator((params as HostParams<'simulator/remove'>).udid)
    if (method === 'simulator/boot') return fixture.bootSimulator((params as HostParams<'simulator/boot'>).udid)
    if (method === 'simulator/frame') return fixture.readSimulatorFrame((params as HostParams<'simulator/frame'>).udid)
    if (method === 'simulator/tap') {
      const { udid, x, y, frameId } = params as HostParams<'simulator/tap'>
      return fixture.tapSimulator(udid, x, y, frameId)
    }
    if (setupFixture && method === 'worktree/create') {
      setupCheckout = { path: '/work/setup-preview', branch: 'harnessdesk/setup-preview', isMain: false, head: 'a'.repeat(40), managed: true }
      return setupCheckout
    }
    if (setupFixture && method === 'workspace/open') {
      const path = (params as { path: string }).path
      if (path === setupCheckout?.path || path === seed.workspace?.path) return { path, realPath: path, name: path.split('/').at(-1) ?? path, lastOpenedAt: 1 }
    }
    // Page terminals admit their named folder without navigating the fixture.
    if (method === 'workspace/open' && store.getSnapshot().workbench.navigation.current.kind !== 'work') {
      const { path } = params as HostParams<'workspace/open'>
      return { path, realPath: path, name: path.split('/').at(-1) || path, lastOpenedAt: 1 }
    }
    // Only the interactive server scene simulates a host completing Stop.
    // The rail layout scene keeps the row mounted while testing its controls.
    if (method === 'tasks/stop' && new URLSearchParams(location.search).has('frame-servers')) {
      const { runtime, sessionId, taskId } = params as HostParams<'tasks/stop'>
      const held = store.getSnapshot().tasks.get(sessionKey(runtime, sessionId)) ?? []
      const task = held.find(one => one.id === taskId && one.stoppable && one.state === 'running')
      if (!task) return { stopped: false }
      const tasks = held.map(one => one === task ? { ...one, state: 'stopped' as const, endedAt: Date.now(), stoppable: false } : one)
      // The scene owns the host list. Re-read it through the real task store
      // so the conversation and Details see the same stopped record.
      const key = sessionKey(runtime, sessionId)
      Object.assign(store.getSnapshot(), { tasks: new Map(store.getSnapshot().tasks).set(key, tasks) })
      await store.refreshTasks(key)
      return { stopped: true }
    }
    // What the scene holds is what the desk keeps: a frame that sets a conversation's
    // tasks answers a read of them with those, whatever its agent keeps itself.
    if (method === 'tasks/list') {
      const query = params as HostParams<'tasks/list'>
      return store.getSnapshot().tasks.get(sessionKey(query.runtime, query.sessionId)) ?? []
    }
    if (method === 'jobs/list') return store.getSnapshot().pluginJobs ?? []
    // Taken: the request goes, as it does in the app.
    if (method === 'approval/respond') return null
    if (method === 'session/read' || method === 'session/resume') {
      const query = params as { runtime: RuntimeId; sessionId: SessionId }
      const session = store.getSnapshot().sessions.get(sessionKey(query.runtime, query.sessionId))
      if (!session) throw new Error('Synthetic session is unavailable')
      return session
    }
    if (method === 'session/index') {
      const query = params as HostParams<'session/index'>
      if (query.archived === 'only') return fixtureRequest(method, params as never)
      const rows = [...(indexedHistory ??= store.getSnapshot().history)].filter(row => !row.archived && (!query.runtimes || query.runtimes.includes(row.runtime))).sort(sessionIndexCompare)
      const start = query.cursor ? rows.findIndex(row => sessionIndexCursorOf(row) === query.cursor) + 1 : 0
      const data = rows.slice(start, start + (query.pageSize ?? 50))
      return { data, nextCursor: start + data.length < rows.length && data.length ? sessionIndexCursorOf(data[data.length - 1]!) : null }
    }
    if (method === 'team/peers') return fixture.teamPeers((params as HostParams<'team/peers'>).room)
    if (method === 'attachment/seat') return fixture.readSeatAttachments((params as HostParams<'attachment/seat'>).seat)
    if (method === 'evidence/board') {
      const { room } = params as HostParams<'evidence/board'>
      const observed = seed.boardEvidence.get(room)
      if (observed) return observed
      const project = seed.teams.get(room)?.root ?? seed.goals.get(room)?.goal.root
      if (!project) throw new Error('Synthetic room is unavailable')
      const checks = await fixture.projectChecks(project)
      return {
        room, stamp: Date.now(), cards: [], checks: checks.checks.map(check => check.name),
        refused: checks.problems.flatMap(problem => problem.check ? [{ name: problem.check, why: problem.text }] : []),
        unreadable: checks.problems.filter(problem => !problem.check).map(problem => problem.text).join('; ') || null,
      }
    }
    if (method === 'evidence/seat') {
      const query = params as HostParams<'evidence/seat'>
      return fixture.seatRecord(runtimeId(query.runtime), sessionId(query.sessionId))
    }
    if (method === 'finding/list') {
      const reading = await fixtureRequest(method, params as never)
      if (reading !== null && reading !== undefined) return reading
      const query = params as HostParams<'finding/list'>
      await fixture.loadFindings(query.goal, query.filter)
      const state = fixture.getSnapshot().findings.get(query.goal)
      if (!state) throw new Error('Synthetic findings ledger is unavailable')
      return { goal: query.goal, stamp: 'fixture-ledger', rows: state.rows, next: state.next, totals: state.totals, problem: state.problem }
    }
    if (method === 'provenance/commits') {
      const { root, shas } = params as HostParams<'provenance/commits'>
      return provenancePage(shas.map(sha => ({ ...sceneCommit('unknown'), sha })), captureHealth({ project: root }))
    }
    if (method === 'flow/executions') {
      const { team, project, active } = params as HostParams<'flow/executions'>
      const current = store.getSnapshot()
      const runs = [...current.flowExecutions.values()]
      const continued = new Set(runs.map(run => run.continues).filter(Boolean))
      return runs.filter(run => (!team || run.goal === team)
        && (!project || current.goals.get(run.goal)?.goal.root === project)
        && (active === false || !continued.has(run.id) && (run.state === 'running' || run.state === 'stalled')))
        .map(run => { const round = run.rounds.at(-1); return {
          id: run.id, team: run.goal, flow: run.document.flow.name, state: run.state,
          round: round?.n ?? null, role: round?.role ?? null, reason: run.reason,
          startedAt: current.goals.get(run.goal)?.goal.createdAt ?? 0,
        } })
    }
    if (method === 'flow/execution') {
      const run = store.getSnapshot().flowExecutions.get((params as HostParams<'flow/execution'>).run)
      if (!run) throw new Error('Synthetic Run is unavailable')
      return run
    }
    if (method === 'insight/goal') return fixture.readGoalInsight((params as HostParams<'insight/goal'>).goal)
    if (method === 'git/diffRange') {
      const { root, from, to } = params as HostParams<'git/diffRange'>
      return fixture.readWorkDiff(root, from, to)
    }
    if (method === 'flow/check/attempts') {
      const { run, card } = params as HostParams<'flow/check/attempts'>
      return fixture.readCheckAttempts(run, card)
    }
    if (method === 'finding/publications') {
      const { goal, run } = params as HostParams<'finding/publications'>
      return fixture.readFindingPublications(goal, run)
    }
    if (method === 'finding/read') {
      const { goal, finding, cursor } = params as HostParams<'finding/read'>
      return fixture.readFinding(goal, finding, cursor)
    }
    if (method === 'trigger/goal') return fixture.triggerGoal((params as HostParams<'trigger/goal'>).goal)
    if (method === 'team/messaging') {
      const { room, enabled } = params as HostParams<'team/messaging'>
      const current = store.getSnapshot().teams.get(room)
      if (!current) throw new Error('Synthetic Team is unavailable')
      const state = { ...current, messaging: enabled }
      ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification({ method: 'team/changed', params: { state } })
      return null
    }
    if (method === 'goal/seen') {
      const { goal } = params as HostParams<'goal/seen'>
      const view = store.getSnapshot().goals.get(goal)
      if (!view) throw new Error('Synthetic Team is unavailable')
      // The preview eagerly acknowledges news, including a newsAt hint whose
      // inbox save is pending. Like the host, use our clock, never the hint,
      // and compose the Goal read with the current board facts.
      const next = { ...view, board: store.getSnapshot().teams.get(goal) ?? view.board, lastSeenAt: Date.now() }
      ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification({ method: 'goal/changed', params: { view: next } })
      return next
    }
    if (method === 'app/state/get') return {}
    if (method === 'app/state/set') return {}
    // Assistants and their daily number are host state, answered by the fixture's own stubs.
    if (method.startsWith('assistants/')) return answerAssistants(store.assistants.state, method, params)
    if (method === 'app/mcpStarts/get') return fixture.loadMcpStarts()
    if (method === 'app/mcpStarts/set') {
      const { revision, dailyStarts } = params as HostParams<'app/mcpStarts/set'>
      return fixture.setMcpStarts(revision, dailyStarts)
    }
    const query = params as { runtime: RuntimeId; root: string; project: string; account: string; plan?: string|null }
    if (method === 'runtime/account') return store.getSnapshot().accountsByRuntime[query.runtime] ?? seed.accountsByRuntime[query.runtime] ?? {accounts:[],signInMethods:[]}
    if (method === 'runtime/resources') return fixture.runtimeResources()
    if (method === 'runtime/health') return fixture.healthFor(query.runtime)
    if (method === 'runtime/limits') return fixture.limitsFor(query.runtime)
    if (method === 'runtime/options') return fixture.optionsFor(query.runtime)
    if (method === 'runtime/sessionDefaults') {
      const defaults = params as HostParams<'runtime/sessionDefaults'>
      const options = await fixture.newSessionDefaultsFor(defaults.runtime)
      return options.map(option => {
        const value = defaults.values?.[option.id]
        if (option.disabled) return option
        if (option.type === 'select' && typeof value === 'string' && option.choices.some(choice => choice.value === value)) return { ...option, currentValue: value }
        if (option.type === 'boolean' && typeof value === 'boolean') return { ...option, currentValue: value }
        return option
      })
    }
    if (method === 'usage/plan/read') return fixture.readPlan(query)
    if (method === 'acp/catalog') return fixture.agentCatalog()
    if (method === 'acp/registry') return fixture.acpRegistry()
    if (method === 'agent/list') return fixture.agentsIn(query.project)
    const detail = params as { id: string; origin: 'project' | 'user' | 'builtin'; target: Parameters<AppStore['readAuthoring']>[0]; ids: readonly string[]; agent: string; goals: readonly string[] }
    if (method === 'insight/agent') return fixture.readAgentInsight(query.root, detail.agent, detail.origin)
    if (method === 'authoring/read') return fixture.readAuthoring(detail.target)
    if (method === 'authoring/save/pending') return fixture.authoringPending()
    if (method === 'attachment/agent') return fixture.readAgentAttachments(detail.id, detail.origin)
    if (method === 'attachment/notes') return fixture.readAgentNotes(detail.id, detail.origin)
    if (method === 'agent/seat/dry') return (detail.ids ?? [...seed.agentPlans.keys()]).map(id => seed.agentPlans.get(id)).filter(Boolean)
    if (method === 'agent/seating/read') return seed.seating
    if (method === 'insight/goals') return fixture.readGoalInsights(detail.goals)
    if (method === 'finding/conversation') {
      const { runtime, sessionId } = params as HostParams<'finding/conversation'>
      return sessionKey(runtime, sessionId) === playKey ? PREVIEW_PLAY.findings : []
    }
    if (method === 'finding/picture') return { name: 'Cart after adding', url: PREVIEW_PAGE_PICTURE }
    if (method === 'finding/run') {
      const {goal,run} = params as {goal:string;run:string}
      const reading = fixture.getSnapshot().findingRuns.get(run)
      if (reading?.goal === goal) return reading
      return {goal,run,round:0,finished:0,total:0,embargoed:false,open:0,blocking:0,reason:null,ceilingStop:false,stamp:'fixture-empty',publication:'local',rounds:[],reviewersFinished:null,reviewersTotal:null,pendingExceptions:[],repair:null,boundPr:null,unbound:null,undecidable:null}
    }
    if (method === 'usage/reports' || method === 'usage/refresh') return seed.usage
    if (method === 'usage/ledger') return fixture.ledger(params as Parameters<AppStore['ledger']>[0])
    if (method === 'insight/usage') return fixture.readUsageInsight(params as Parameters<AppStore['readUsageInsight']>[0])
    if (method === 'capability/list') return seed.contributions.filter(contribution => contribution.kind === (params as {kind:string}).kind)
    if (method === 'plugin/inspect') return {id:'sample',name:'Sample plugin',permissions:['Read workspace files'],alreadyInstalled:false,manifestDigest:'0'.repeat(64)}
    if (method === 'plugin/list') return fixture.getSnapshot().plugins
    if (method === 'plugin/setEnabled') {
      const { pluginId, enabled } = params as {pluginId:string;enabled:boolean}
      await fixture.setPluginEnabled(pluginId, enabled)
      return undefined
    }
    if (method === 'plugin/install' || method === 'plugin/configure') return undefined
    if (method === 'plugin/uninstall') return {}
    if (method === 'plugin/data/read') return { kept: true }
    if (method === 'plugin/project/read') return fixture.getSnapshot().projectPlugins
    if (method === 'flow/catalog') return fixture.flowCatalog(query.root)
    if (method === 'evidence/checks') return fixture.projectChecks(query.project)
    if (method === 'trigger/list') return fixture.projectTriggers(query.root)
    if (method === 'lane/preferences') return seed.lanePreferences ?? DEFAULT_LANE_PREFERENCES
    if (method === 'lane/list') return seed.lanes
    if (method === 'trigger/preferences') return fixture.triggerPreferences()
    if (method === 'history/status') return seed.historyImports[query.runtime] ?? null
    if (method === 'history/list') return await fixtureRequest(method, params as never) ?? { data: [], nextCursor: null }
    if (method === 'credentials/list') return fixture.listCredentials()
    if (method === 'runtime/hooks') return fixture.loadHooks()
    if (method === 'runtime/mcp/list') return fixture.loadMcpServers()
    if (method === 'provenance/status') return []
    if (method === 'runtime/catalog') return fixture.loadCatalog()
    if (method === 'runtime/apps/search') return {apps:[]}
    // Generic frame menus need a folder outside Git; review frames keep
    // their own fixture's status, even without workspace Git metadata.
    if (workspaceOutsideGit && method === 'git/status' && query.root === store.getSnapshot().workspace?.path && !store.getSnapshot().workspace?.git) return null
    if (method === 'worktree/list') return setupCheckout ? [...seed.worktrees, setupCheckout] : store.getSnapshot().worktrees
    if (method === 'git/branches') return fixture.listBranches(query.root)
    if (method === 'runtime/installs') return null
    if (method === 'runtime/warm') return {ready:true}
    if (method === 'terminal/stop') {
      const { terminalId } = params as HostParams<'terminal/stop'>
      ;(store.transport as unknown as { handlers: TransportEvents }).handlers.onNotification({ method: 'terminal/exited', params: { terminalId, exitCode: 0 } })
      return null
    }
    if (method === 'terminal/open') {
      // Exercise the host wire's shell-text/argv contract in the preview too.
      parseClientMessage({ id: 1, method, params })
      const terminalId = ++terminalSequence === 1 ? 'frame-pty' : `frame-pty-${terminalSequence}`
      return {terminalId,runtime:seed.activeRuntime}
    }
    const reading = await fixtureRequest(method, params as never)
    if (reading !== null && reading !== undefined) return reading
    if (method === 'storage/usage') return {database:{bytes:148*1024**2},snapshots:{count:3,bytes:420*1024**2,files:['2026-10-09','2026-10-08','2026-10-07'].map(day=>({name:`sessions-${day}.sqlite`,bytes:140*1024**2}))},cachedPreviews:{count:18,bytes:86*1024**2},worktrees:{count:24,bytes:8.6*1024**3,kept:0,computing:false,unmeasured:0,sizes:[]}}
    if (method === 'storage/kept') return []
    if (method === 'terminal/write' || method === 'terminal/resize' || method === 'terminal/close') return null
    throw new Error(`Synthetic page fixture has no answer for ${method}`)
  }) as typeof store.transport.request
  return store
}

/** Fixture event only: publish connection state through the real store's snapshot wake. */
export const setFrameConnection = (store: AppStore,status: AppSnapshot['status']): void => {
  ;(store.transport as unknown as {handlers:TransportEvents}).handlers.onStatus(status)
}

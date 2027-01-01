import { leadSceneProjection } from './lead-fixture'
import { createLeadFixtureStore } from './frames-lead'
import { installSkillPageFixture } from './skill-page-fixture'
import { README_RUNTIME_NAMES } from './readme-names'
import { installLibraryChangesFixture, LibraryWriteToastFixture } from './library-changes-fixture'
import { installEditorMainFixture } from './editor-main-fixture'
import { EditorModeSelection, editorModeFixture, installEditorModeFixture, type EditorModeScene } from './frames-editor-mode'
import { installExplorerFixture } from './editor-explorer-fixture'
import { PREVIEW_FINDINGS } from './findings-fixture'
import { browserQuestion, browserStretchTurn } from './browser-work-fixture'
import { dashboardDestinationStore, pacedUsage } from './dashboard-destination-fixture'
import { AccountNamingFrame, agentsDestinationStore } from './agents-destination-fixture'
import { pluginsDestinationStore } from './plugins-destination-fixture'
import { reviewPageStore, type ReviewScene } from './review-page-fixture'
import { comparisonVerdictStore } from './comparison-verdict-fixture'
import { signInSeed } from './signin-fixture'
import { App } from '../app/App'
import { APPROVAL_CASES } from './approval-cases'
import { FRAME_WALL_DESTINATIONS, type FrameWallDestination } from './frame-wall-kinds'
import { accountWithAssistants, assistantAccountAskFixture, assistantAskFixture, assistantProjectFixture, assistantsFixture } from './assistants-fixture'
import { frameDestinationStore, setFrameConnection } from './frame-destination-store'
import { framePageIds, framePageRoute } from './frame-page-route'
import { shortcutFor } from '../lib/shortcuts'
import { toggleTerminal } from '../components/TerminalToggle'
import { sidebarGeometryFixture } from './sidebar-geometry-fixture'
import { runTeamStore, equivalentRunFixture, type RunScene } from './run-view-fixture'
import { sidebarStructureFixture } from './sidebar-structure-fixture'
import { useEffect, useMemo, useState } from 'react'
import { approvalId, contributionId, pluginInstanceId, GLOBAL_SCOPE, itemId, NO_CAPABILITIES, runtimeId, sessionKey, turnId, type Approval, type AcpRegistryAgentInfo, type CapabilityContribution, type UiContribution, type UiBlock, type AgentItem, type BackgroundTask, type ConfigOption, type HostMethodName, type HostParams, type LedgerReport, type Turn, type RuntimeId, type RuntimeInfo, type SessionSummary, type WireNotification } from '@harnessdesk/protocol'
import { installPanelComponent } from '../slots/PanelBlocks'

installPanelComponent()
import { gitWorktrees } from './git-fixture'
import { TopBar, TopBarToolButton, Dot, MenuItem, Page, PageOptions } from '../design'
import { PlusIcon, PencilIcon, RetryIcon, StopIcon, CommentIcon, ExpandIcon, ArrowRightIcon, SquareMenuIcon, TerminalIcon, FilePlusIcon, GlobeIcon, FolderIcon } from '../components/Icons'
import { PopupWall } from './popup-wall'
import { triggerGoalStatus } from './intake-fixture'
import { type Section } from '../components/Settings'
import { Sidebar } from '../components/Sidebar'
import { sidebarStorefrontRecencyFixture } from './sidebar-projects-fixture'
import { Workbench } from '../panels/Workbench'
import { ShellProvider } from '../panels/views'
import { ShellHostsProvider, ShellOutlets } from '../panels/shell-hosts'
import { TopBarProvider } from '../panels/top-bar'
import { StoreProvider, useStore } from '../state/context'
import type { PaneView } from '../state/layout'
import type { AppSnapshot, AppStore } from '../state/store'
import { useTheme } from '../state/theme'
import { emptyWorkbench, toggleWorkRail, workRailOpen } from '../state/workbench'
import { PREVIEW_SESSION_KEY, previewStore, runtime as previewRuntime } from './harness'
import { teamRecordStore } from './frames-team-record'
import { teamStartStore } from './frames-team-start'
import { TEAM_START_SOURCES } from './team-start-fixture'
import { overviewTeamStore } from './team-overview-fixture'
import { teamsPageStore } from './teams-page-fixture'
import { usagePreviewStore } from './usage-fixture'
import { libraryAuditFixtureStore } from './library-audit-fixture'
import { installNamesFixture } from './names-fixture'

/**
 * The frame wall: the real workbench and sidebar, with one destination in
 * main, for `e2e/ui-system/frame-wall.spec.ts` to capture. Every page uses
 * the same App registry and permanent shell as navigation.
 * Placeholder fixtures only.
 */
type Destination = FrameWallDestination
const sectionFor = (destination: Destination): Section => destination === 'settings-runtimes' ? 'runtimes'
  : destination === 'library' ? 'library' : destination === 'plugins' ? 'plugins' : 'general'

const mainShowing = (view: PaneView) =>
  ({ root: { kind: 'pane' as const, id: 'wall-main', view }, focused: 'wall-main', expanded: null })

/** `view` in main, the left column standing, the right panel closed. */
const showing = (store: AppStore, view: PaneView, session: AppSnapshot['activeSessionKey']): AppStore => {
  const main = mainShowing(view)
  Object.assign(store.getSnapshot(), {
    workbench: { ...emptyWorkbench(), main },
    layout: main,
    sidebarCollapsed: false,
    sidebarFloating: false,
    activeSessionKey: session,
  })
  return store
}

export const triggerTeamStore = (): AppStore => {
  const source = overviewTeamStore('running').getSnapshot()
  const goal = source.goals.get('overview-team')!
  const store = previewStore({ ...source, goals: new Map(source.goals).set('overview-team', {
    ...goal, goal: { ...goal.goal, origin: { kind: 'trigger', trigger: 'fixture-trigger', event: 'fixture-event' } },
  }) })
  return new URLSearchParams(location.search).get('popup') === 'origin-details' ? new Proxy(store, { get(target, key) {
    if (key === 'triggerGoal') return async () => triggerGoalStatus({ goal: 'overview-team', trigger: 'fixture-trigger', budget: null })
    return Reflect.get(target, key)
  } }) : store
}

const frameRunStore = (scene: RunScene) => {
  const source = runTeamStore(scene)
  const own = previewStore(source.getSnapshot())
  return new Proxy(own, { get(target, key) {
    if (key === 'flowCatalog' || key === 'flowSource' || key === 'flowExecutionSource' || key === 'readGoalInsight' || key === 'teamPeers') return Reflect.get(source, key)
    return Reflect.get(target, key)
  } })
}

const frameEquivalentRunStore = () => {
  const store = frameRunStore('complete')
  const fixture = equivalentRunFixture()
  const snapshot = store.getSnapshot()
  const team = snapshot.teams.get('overview-team')!
  const goal = snapshot.goals.get(team.id)!
  const board = { ...team, intents: fixture.cards, channel: fixture.signals ?? [] }
  Object.assign(snapshot, { teams: new Map(snapshot.teams).set(team.id, board),
    goals: new Map(snapshot.goals).set(team.id, { ...goal, board }),
    flowExecutions: new Map([[fixture.execution.id, fixture.execution]]), boardEvidence: new Map() })
  return store
}

const popupContent = (store: AppStore): AppStore => {
  const snapshot = store.getSnapshot()
  const contexts: readonly CapabilityContribution[] = [
    { id: contributionId('frame.context.image'), owner: pluginInstanceId('frame-fixture'), revision: 1, scope: GLOBAL_SCOPE, kind: 'context', label: 'Current page preview', form: 'resource', chip: { description: 'A synthetic view of the page.', icon: 'image' } },
    { id: contributionId('frame.context.diff'), owner: pluginInstanceId('frame-fixture'), revision: 1, scope: GLOBAL_SCOPE, kind: 'context', label: 'Working tree changes', form: 'resource', chip: { description: 'Synthetic changes for preview.', icon: 'diff' } },
    { id: contributionId('frame.context.issue'), owner: pluginInstanceId('frame-fixture'), revision: 1, scope: GLOBAL_SCOPE, kind: 'context', label: 'Issue reference', form: 'resource', chip: { description: 'A synthetic issue reference.', icon: 'issue' } },
    { id: contributionId('frame.context.check'), owner: pluginInstanceId('frame-fixture'), revision: 1, scope: GLOBAL_SCOPE, kind: 'context', label: 'Last test run', form: 'resource', chip: { description: 'A synthetic test result.', icon: 'check' } },
    { id: contributionId('frame.context.notes'), owner: pluginInstanceId('frame-fixture'), revision: 1, scope: GLOBAL_SCOPE, kind: 'context', label: 'Project notes', form: 'instructions', chip: { description: 'Synthetic project guidance.' } },
  ]
  store.listBranches = async () => ['main', 'feature/storefront-checkout-diagnostics-and-retry-policy', 'feature/catalogue', 'release/next', 'fix/search', 'feature/发布前检查'].map((name, at) => ({ name, current: at === 0, committedAt: Date.now() - (at + 1) * 60_000 }))
  if (new URLSearchParams(location.search).get('popup') === 'other-agents') {
    const missing = snapshot.runtimes.at(-1)!.id
    Object.assign(snapshot, { usage: snapshot.usage.filter(report => report.runtime !== missing) })
  }
  const names = ['Storefront catalogue review and checkout diagnostics', '发布前检查和目录兼容性说明', 'Warehouse inventory reconciliation and retry policy']
  Object.assign(snapshot, {
    runtimes: snapshot.runtimes.map((runtime, at) => ({ ...runtime, presentation: { ...runtime.presentation, name: names[at] ?? runtime.presentation.name } })),
    contributions: [...snapshot.contributions, ...contexts],
  })
  return store
}

const storeFor = (destination: Destination): AppStore => {
  switch (destination) {
    case 'left-work': return showing(previewStore(sidebarStructureFixture(previewStore().getSnapshot())),
      { kind: 'room', room: 'structure-team' }, null)
    case 'navigation': {
      const fixture = previewStore(new URLSearchParams(location.search).has('frame-recency')
        ? sidebarStorefrontRecencyFixture(previewStore().getSnapshot()) : undefined)
      return showing(fixture, { kind: 'conversation', session: PREVIEW_SESSION_KEY }, PREVIEW_SESSION_KEY)
    }
    case 'conversation': {
      const store = popupContent(showing(previewStore(new URLSearchParams(window.location.search).has('sidebar-geometry')
        ? sidebarGeometryFixture(previewStore().getSnapshot()) : undefined), { kind: 'conversation', session: PREVIEW_SESSION_KEY }, PREVIEW_SESSION_KEY))
      if (new URLSearchParams(location.search).has('frame-local-server')) {
        const snapshot = store.getSnapshot(), session = snapshot.sessions.get(PREVIEW_SESSION_KEY)!
        Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, { ...session, turns: [{
          id: turnId('local-server'), status: 'completed', items: [{ id: itemId('local-server-url'), type: 'assistantMessage', text: 'The app is ready at [Open local app](http://localhost:5733/).' }],
        }] }) })
      }
      if (new URLSearchParams(location.search).has('frame-servers')) {
        const long = new URLSearchParams(location.search).get('frame-servers') === 'long'
        const name = long ? 'terminal-find-preview' : 'storefront'
        const tasks: readonly BackgroundTask[] = [{ id: 'owned-server', label: name, ...(long ? { startedAt: Date.now() - 432_060_000 } : {}), server: { name, url: 'http://localhost:5733/' }, kind: 'command', state: 'running', command: 'pnpm dev', output: 'Local: http://localhost:5733/\n', stoppable: true }]
        Object.assign(store.getSnapshot(), { tasks: new Map([[PREVIEW_SESSION_KEY, tasks]]),
          runtimes: store.getSnapshot().runtimes.map(info => ({ ...info, capabilities: { ...info.capabilities, backgroundTasks: true } })) })
      }
      // Every card a conversation's rail can hold at once, with names as long as real ones are: a server that has run for
      // hours, work still going, one failure among what is over. `frame-context` sets how full the window is.
      if (new URLSearchParams(location.search).get('frame-rail') === 'full') {
        const snapshot = store.getSnapshot(), session = snapshot.sessions.get(PREVIEW_SESSION_KEY)!, now = Date.now(), minute = 60_000
        const over = (id: string, label: string, command: string, more: Partial<BackgroundTask> = {}): BackgroundTask =>
          ({ id, label, command, kind: 'command', state: 'completed', stoppable: false, startedAt: now - 20 * minute, endedAt: now - 18 * minute, output: 'Done.\n', ...more })
        const tasks: readonly BackgroundTask[] = [
          { id: 'rail-server', label: 'terminal-find-preview', server: { name: 'terminal-find-preview', url: 'http://127.0.0.1:54935/' }, kind: 'command', state: 'running', stoppable: true, startedAt: now - (14 * 60 + 45) * minute,
            command: 'pnpm --filter @acme/storefront exec vite --host 127.0.0.1 --port $PORT --strictPort', output: '9:41:07 AM [vite] (client) hmr update /src/checkout/Summary.tsx\n' },
          { id: 'rail-watch', label: 'Watch the checkout tests while the summary changes', kind: 'command', state: 'running', stoppable: true, startedAt: now - 12 * minute, command: 'pnpm vitest --watch src/checkout', output: 'Test Files  4 passed (4)\n     Tests  38 passed (38)\n' },
          over('rail-build', 'Build the storefront', 'pnpm build'), over('rail-lint', 'Lint the storefront', 'pnpm lint'), over('rail-types', 'Check the types', 'pnpm typecheck'),
          over('rail-e2e', 'Run the checkout end to end', 'pnpm e2e checkout', { state: 'failed', exitCode: 1, output: '1 failed\n' }),
        ]
        const percent = Number(new URLSearchParams(location.search).get('frame-context') ?? Number.NaN)
        Object.assign(snapshot, { tasks: new Map([[PREVIEW_SESSION_KEY, tasks]]),
          runtimes: snapshot.runtimes.map(info => ({ ...info, capabilities: { ...info.capabilities, backgroundTasks: true } })),
          sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, { ...session,
            ...(session.usage && Number.isFinite(percent) ? { usage: { ...session.usage, contextWindow: 200_000, contextUsed: percent * 2_000 } } : {}),
            turns: session.turns.map((turn, at) => at === session.turns.length - 1 ? { ...turn,
              diff: 'diff --git a/src/worktrees.ts b/src/worktrees.ts\n--- a/src/worktrees.ts\n+++ b/src/worktrees.ts\n@@ -1 +1,2 @@\n-const a = 1\n+const a = 2\n+const b = 3\n',
              plan: [{ step: 'Find where the list is read', status: 'completed' }, { step: 'Keep only branches that resolve', status: 'inProgress' }, { step: 'Cover it with a test', status: 'pending' }] } : turn) }) })
      }
      return store
    }
    case 'draft': return popupContent(showing(previewStore(), { kind: 'conversation', session: null }, null))
    case 'team-run-recorded': return showing(frameRunStore('running'), { kind: 'room', room: 'overview-team' }, null)
    case 'team-run-not-reached': return showing(frameRunStore('empty'), { kind: 'room', room: 'overview-team' }, null)
    case 'team-run-equivalent': return showing(frameEquivalentRunStore(), { kind: 'room', room: 'overview-team' }, null)
    case 'team-run-repeated': return showing(frameRunStore('many'), { kind: 'room', room: 'overview-team' }, null)
    case 'team': return showing(overviewTeamStore(new URLSearchParams(location.search).has('frame-play') ? 'findings-and-posting' : (new URLSearchParams(location.search).has('frame-fix8-stop') || new URLSearchParams(location.search).has('frame-fix9-stop') || new URLSearchParams(location.search).has('frame-fix10-stop')) ? 'needs-you' : 'running'), { kind: 'room', room: 'overview-team' }, null)
    case 'team-trigger': return showing(triggerTeamStore(), { kind: 'room', room: 'overview-team' }, null)
    case 'team-receipt': return showing(teamRecordStore('wrapped'), { kind: 'room', room: 'overview-team' }, null)
    case 'teams': {
      const fixture=teamsPageStore(new URLSearchParams(location.search).get('frame-empty')==='1'?'empty':'active')
      const session=[...fixture.getSnapshot().sessions.keys()][0]??null
      return showing(fixture,{kind:'conversation',session},session)
    }
    case 'dashboard': return usagePreviewStore()
    case 'agents':
    case 'agent':
    case 'settings':
    case 'settings-general':
    case 'settings-navigation':
    case 'settings-search':
    case 'settings-runtimes':
    case 'library':
    case 'plugins':
    case 'changes-review': return showing(previewStore(), { kind: 'conversation', session: PREVIEW_SESSION_KEY }, PREVIEW_SESSION_KEY)
  }
}

const TopBarProbe = () => {
  const [tab, setTab] = useState('findings')
  const [filter, setFilter] = useState('all')
  const [railOpen, setRailOpen] = useState(true)
  const [tool, setTool] = useState<string | null>(null)
  const [parentChoice, setParentChoice] = useState('')
  const parents = new URLSearchParams(location.search).get('frame-parents') === '1'
  const doors = [
    { value: 'terminal', label: 'Terminal', Icon: TerminalIcon },
    { value: 'changes', label: 'Changes', Icon: FilePlusIcon },
    { value: 'browser', label: 'Browser', Icon: GlobeIcon },
    { value: 'files', label: 'Files', Icon: FolderIcon },
  ]
  return <div data-parent-choice={parentChoice} data-frame-id="frame-wall" className="h-screen bg-background">
    <TopBar place={parents ? 'Jane Doe' : 'Checkout retry · 長いチーム名'}
      state={parents ? undefined : <Dot tone="warning" title="Needs you" aria-label="Needs you" />}
      placeMenu={parents ? undefined : close => <>
        <MenuItem icon={<PencilIcon />} label="Rename" onSelect={close} />
        <MenuItem icon={<RetryIcon />} label="Run again…" onSelect={close} />
        <MenuItem icon={<CommentIcon />} label="Wrap…" onSelect={close} />
        <MenuItem icon={<StopIcon />} label="Stop run…" onSelect={close} />
      </>}
      tools={parents ? undefined : <>
        <TopBarToolButton data-work-rail-toggle aria-label="Toggle rail" title="Toggle rail" aria-expanded={railOpen} aria-pressed={railOpen} onClick={() => setRailOpen(value => !value)}><SquareMenuIcon /></TopBarToolButton>
        <span data-work-tools-divider aria-hidden="true" />
        {doors.map(({ value, label, Icon }) => <TopBarToolButton key={value} data-work-tool={value} aria-label={label} title={label} aria-pressed={tool === value} onClick={() => setTool(current => current === value ? null : value)}><Icon /></TopBarToolButton>)}
      </>}
      more={close => parents ? <>{['Settings', 'Runtimes', 'Alpha'].map(label => <MenuItem key={label} icon={<ArrowRightIcon />} label={label} onSelect={() => { setParentChoice(label); close() }} />)}</>
        : <MenuItem icon={<ExpandIcon />} label="Fill the window" onSelect={close} />} />
    <Page width="reading"><PageOptions action={{ label: parents ? 'Start a conversation with this account' : 'New job', icon: parents ? undefined : <PlusIcon />, run: () => {} }}
      choices={parents ? [] : [
        { id: 'page', label: 'Team views', value: tab, mode: 'menu', items: ['Overview', 'Run', 'Board', 'Chat', 'Findings', 'Runs'].map(label => ({ value: label.toLowerCase(), label })), change: setTab },
        { id: 'filter', label: 'Findings filter', value: filter, mode: 'menu', items: ['All', 'Open', 'Blocking'].map(label => ({ value: label.toLowerCase(), label })), change: setFilter },
      ]} /></Page>
  </div>
}

/** One of every panel block after the first, for a rail card's edge. */
const EVERY_PANEL_BLOCK: readonly UiBlock[] = [
  { type: 'keyValue', entries: [{ label: 'Branch', value: 'main' }] },
  { type: 'list', items: [{ label: 'Read the brief', done: true }, { label: 'Write the change' }] },
  { type: 'actions', actions: [{ label: 'Refresh', command: 'frame.refresh' }] },
  { type: 'code', text: 'const answer = 42' },
  { type: 'document', title: 'Report', sections: [{ heading: 'Summary', text: 'All checks passed.' }] },
  { type: 'table', columns: [{ key: 'step', label: 'Step' }, { key: 'state', label: 'State' }], rows: [{ step: 'Review', state: 'Passed' }] },
  { type: 'tree', nodes: [{ label: 'src', expanded: true, children: [{ label: 'index.ts' }] }] },
  { type: 'diff', path: 'src/index.ts', patch: '@@ -1 +1 @@\n-const answer = 41\n+const answer = 42\n' },
]

export const FrameWall = () => {
  const themeStore = useStore()
  useTheme()
  const requested = new URLSearchParams(location.search).get('frame-wall')
  const destination: Destination = FRAME_WALL_DESTINATIONS.find((one) => one === requested) ?? 'conversation'
  const query = new URLSearchParams(location.search)
  const requestedTheme = query.get('theme')
  useEffect(() => {
    if (requestedTheme === 'light' || requestedTheme === 'dark') themeStore.setTheme(requestedTheme)
  }, [requestedTheme, themeStore])
  const requestedSurface = query.get('surface')
  useEffect(() => {
    if (requestedSurface === 'cards' || requestedSurface === 'sheet') themeStore.setSurface(requestedSurface)
  }, [requestedSurface, themeStore])
  const store = useMemo(() => {
    const complete = previewStore()
    const ids = framePageIds(complete.getSnapshot())
    const value = query.get('frame-review-scene')
    const scene: ReviewScene = value==='empty'||value==='not-repository'||value==='large'||value==='folded'||value==='long'||value==='answered' ? value : 'tree'
    const routeQuery = new URLSearchParams(query)
    if (destination === 'agent') { routeQuery.set('frame-wall','agents'); routeQuery.set('frame-detail','agent') }
    if (destination.startsWith('settings') && destination !== 'settings') { routeQuery.set('frame-wall','settings'); routeQuery.set('frame-section',sectionFor(destination)) }
    const initial = framePageRoute(routeQuery, {...ids,agent:'code-reviewer'})
    const next = destination==='dashboard' && initial?.kind==='dashboard' ? dashboardDestinationStore({...initial,borrowed:query.get('frame-borrowed')==='1',emptyUsage:query.get('frame-empty-usage')==='1',unpricedPaid:query.get('frame-unpriced-paid')==='1',paced:query.get('frame-paced')==='1',resetSince:query.get('frame-reset-since')==='1'})
      : destination==='agents'||destination==='agent' ? agentsDestinationStore(routeQuery)
      : destination==='plugins' ? pluginsDestinationStore(routeQuery)
      : destination==='changes-review'||destination==='navigation' && query.get('frame-review')==='1'
        ? frameDestinationStore(showing(reviewPageStore(scene), {kind:'conversation',session:PREVIEW_SESSION_KEY},PREVIEW_SESSION_KEY))
      : destination === 'conversation' && query.get('frame-fix5-no-changes') === '1'
        ? frameDestinationStore(reviewPageStore('empty'))
      : destination === 'library' && (query.get('frame-library-state') === 'autopilot' || query.get('frame-library-state') === 'import')
        ? frameDestinationStore(showing(libraryAuditFixtureStore(query.get('frame-library-state') as 'autopilot' | 'import'), { kind: 'conversation', session: PREVIEW_SESSION_KEY }, PREVIEW_SESSION_KEY))
      : destination === 'settings' && query.has('frame-features') ? createLeadFixtureStore('settings-configured')
      : frameDestinationStore(storeFor(destination), {
        workspaceOutsideGit: true,
        playConversation: destination === 'conversation' && query.get('frame-findings') === '1',
      })
    if (destination === 'left-work' && query.has('collaboration')) {
      Object.assign(next.getSnapshot(), { leadAvailable: true })
      next.lead.changed({ method: 'lead/changed', params: leadSceneProjection('empty') })
    }
    const featureScene = query.get('frame-features')
    if (featureScene) {
      const features = featureScene === 'problem'
        ? { lead: true, mobile: true, problem: { kind: 'preferences' as const, message: 'The saved feature settings could not be read. Repair them to continue.' } }
        : { lead: featureScene === 'on', mobile: featureScene === 'on' }
      Object.assign(next.getSnapshot(), { features, leadAvailable: features.lead && !features.problem, phoneLink: features.mobile && !features.problem })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = async (method, params) => {
        if (featureScene === 'save-error' && method === 'app/features/set') throw new Error('Feature settings could not be saved. Try again.')
        if (method === 'lead/chats/control') return { project: null, chats: [] } as never
        if (method === 'phone/state') return { ...next.phone.state, enabled: next.getSnapshot().features?.mobile === true && !next.getSnapshot().features?.problem, deskName: 'Studio', deskId: 'preview-desk', port: 4455 } as never
        if (method === 'app/features/read') return next.getSnapshot().features as never
        if (method === 'app/features/set' || method === 'app/features/repair') {
          const nextFeatures = method === 'app/features/repair' ? { lead: false, mobile: false }
            : { ...next.getSnapshot().features!, [(params as { feature: string }).feature]: (params as { enabled: boolean }).enabled }
          if (nextFeatures.mobile && !nextFeatures.problem) await request('app/features/set', { feature: 'mobile', enabled: true })
          ;(next.transport as unknown as { handlers: { onNotification(value: unknown): void } }).handlers.onNotification({ method: 'app/features/changed', params: nextFeatures })
          return nextFeatures as never
        }
        return request(method, params)
      }
      if (features.mobile && !features.problem) {
        next.phone.changed({ method: 'phone/changed', params: { enabled: true, deskName: 'Studio', deskId: 'preview-desk', port: 4455, relay: 'off', devices: [], pending: [], usedCodes: [], replacedCodes: [], refusals: [], refusalsMore: 0 } })
      }
    }
    // A phone that showed its code: `ask`, it waits; `away`, its link dropped and it may come back; `full`, there is no room for it by now; `gone`, it may not.
    const phoneScene = query.get('frame-phone')
    if (phoneScene === 'ask' || phoneScene === 'away' || phoneScene === 'full' || phoneScene === 'gone') next.phone.changed({ method: 'phone/changed', params: { ...next.phone.state, enabled: true, usedCodes: ['preview-code'],
      pending: [{ id: 'preview-ask', name: 'Jane Doe’s phone', deviceId: 'A1B2C3D4E5F6', requestedAt: Date.now(), code: 'preview-code', ...(phoneScene === 'ask' ? {} : { left: phoneScene }) }] } })
    const assistantScene = query.get('frame-assistants')
    if (assistantScene) next.assistants.changed({ method: 'assistants/changed', params: assistantScene === 'list' || assistantScene === 'connect' ? assistantsFixture(Date.now()) : assistantScene === 'account' ? assistantAccountAskFixture(Date.now()) : assistantScene === 'project' ? assistantProjectFixture(Date.now()) : assistantAskFixture(Date.now(), assistantScene === 'more') })
    // A code for one elsewhere needs an account that makes one, and its connection, which this desk then has.
    if (assistantScene === 'connect') Object.assign(next.getSnapshot(), { harnessDeskAccount: accountWithAssistants })
    if (assistantScene === 'connect') next.phone.changed({ method: 'phone/changed', params: { ...next.phone.state, enabled: true, relay: 'connected' } })
    if (destination === 'library') installSkillPageFixture(next, query.get('frame-skill-state'))
    if (destination === 'library' && (query.get('frame-kind') === 'changes' || query.has('frame-write-toast'))) installLibraryChangesFixture(next, query.get('frame-changes-empty') === '1')
    if (destination === 'library' && query.get('frame-empty') === '1') {
      Object.assign(next.getSnapshot(), { skills: [] })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = async (method, params) => {
        if (method === 'runtime/skills') return [] as never
        const result = await request(method, params)
        return method === 'library/read' ? { ...result as import('@harnessdesk/protocol').Library, entries: [] } : result
      }
    }
    if (initial && !['dashboard','agents','agent','plugins'].includes(destination)) next.openDestination(initial)
    if (destination === 'settings' && query.has('frame-delayed-defaults')) {
      const ready = new Promise<void>(resolve => {
        window.addEventListener('preview:defaults-ready', () => resolve(), { once: true })
      })
      const options: readonly ConfigOption[] = [
        { id: 'access', category: '_permissions', label: 'Access', type: 'select', currentValue: 'workspace', choices: [{ value: 'workspace', label: 'Workspace' }] },
        { id: 'model', category: 'model', label: 'Model', type: 'select', currentValue: 'standard', choices: [{ value: 'standard', label: 'Standard' }] },
        { id: 'effort', category: 'thought_level', label: 'Effort', type: 'select', currentValue: 'normal', choices: [{ value: 'normal', label: 'Normal' }] },
      ]
      next.newSessionDefaultsFor = async () => { await ready; return options }
    }
    if (destination==='changes-review') next.openReview()
    if (query.get('layout-registry') === '1') {
      next.acpRegistry = async () => ({
        agents: Array.from({ length: 10 }, (_, index): AcpRegistryAgentInfo => ({
          id: `preview-runtime-${index + 1}`,
          name: `Runtime ${String(index + 1).padStart(2, '0')}`,
          version: '1.0.0',
          description: 'Synthetic registry entry for layout checks.',
          run: 'npx',
          available: true,
          registered: false,
        })),
        fetchedAt: 1,
      })
    }
    if (query.get('frame-runtime-management') === '1') {
      const detected = { id: 'detected-agent', name: 'Detected Agent', version: '1.0', description: 'Available on this Mac.',
        run: 'binary' as const, available: true, installed: { path: '/opt/bin/detected-agent', version: '1.0', channelLabel: 'Standalone' } }
      const notifications = (next.transport as unknown as { handlers: { onNotification(value: WireNotification): void } }).handlers
      next.acpRegistry = async () => ({ fetchedAt: 1, agents: [{ ...detected,
        registered: next.getSnapshot().runtimes.some(runtime => runtime.id === detected.id) }] })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = async (method, params) => {
        if (method === 'runtime/health') return { state: 'ready' } as never
        if (method === 'acp/remove') {
          notifications.onNotification({ method: 'runtime/removed', params: params as HostParams<'acp/remove'> })
          return null as never
        }
        if (method !== 'acp/register') return request(method, params)
        const { custom } = params as HostParams<'acp/register'>
        const id = runtimeId(custom ? 'custom-agent' : detected.id)
        const existing = next.getSnapshot().runtimes.find(runtime => runtime.id === id)
        if (existing) return { runtime: id, info: existing, alreadyAdded: true } as never
        if (custom && custom.command !== '/opt/bin/custom-agent') {
          throw Object.assign(new Error(`No executable was found at “${custom.command}”.`), { code: 'agentCommandMissing' })
        }
        const name = custom?.name ?? detected.name
        const info: RuntimeInfo = { id, name, presentation: { name }, capabilities: NO_CAPABILITIES, origin: 'registry' }
        notifications.onNotification({ method: 'runtime/added', params: { info } })
        return { runtime: id, info } as never
      }
    }
    // Additional Details states for the same real frame; all data is synthetic.
    const detailsCase = query.get('frame-details-case')
    const snapshot = next.getSnapshot()
    const recovery = query.get('frame-recovery')
    if (destination === 'conversation' && (recovery === 'worktree' || recovery === 'folder')) {
      const session = snapshot.sessions.get(PREVIEW_SESSION_KEY)!
      const worktree = recovery === 'worktree' ? { path: session.cwd, branch: 'harnessdesk/checkout-retry', state: 'removed' as const } : undefined
      Object.assign(snapshot, {
        foldersGone: new Map([[session.cwd, 'The folder no longer exists.']]),
        history: [{ ...session, worktree, folderGone: true }, ...snapshot.history.filter(row => sessionKey(row.runtime, row.id) !== PREVIEW_SESSION_KEY)],
      })
    }
    // Settings › Runtimes with the Dashboard's kept reading and pacing note (#2094, Q15).
    if (destination === 'settings-runtimes' && query.get('frame-paced') === '1') Object.assign(snapshot, { usage: pacedUsage(snapshot.usage, Date.now()) })
    // A tracked agent nothing answered for, by its name (frame-silent=Alpha): its readings are dropped wherever the
    // frame reads usage, so the Dashboard and Settings › Runtimes draw it as Not reporting (#2111).
    const silentName = query.get('frame-silent')
    if (silentName && (destination === 'dashboard' || destination === 'settings-runtimes')) {
      const silent = new Set(snapshot.runtimes.filter(info => info.presentation.name === silentName).map(info => info.id))
      const heard = <T extends { readonly runtime: string }>(reports: readonly T[]) => reports.filter(report => !silent.has(report.runtime as never))
      Object.assign(snapshot, { usage: heard(snapshot.usage), usageAsked: snapshot.runtimes.map((entry) => entry.id) })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method: string, params: unknown) => {
        const result = await request(method as never, params as never)
        return (method === 'usage/reports' || method === 'usage/refresh') && Array.isArray(result) ? heard(result as never) : result
      }) as typeof next.transport.request
    }
    if (query.has('readme-names')) Object.assign(snapshot, { runtimes: snapshot.runtimes.map(info => {
      const name = README_RUNTIME_NAMES[info.presentation.name] ?? info.presentation.name
      return { ...info, name, presentation: { ...info.presentation, name } }
    }) })
    if (destination === 'conversation' && query.has('frame-editor')) {
      const editor = query.get('frame-editor')
      installEditorMainFixture(next, editor === 'entry' || editor === 'reading' ? editor : 'source')
    }
    if (destination === 'conversation' && query.has('frame-editor-mode')) installEditorModeFixture(next, query.get('frame-editor-mode') as EditorModeScene)
    if (destination === 'conversation' && query.has('frame-explorer')) installExplorerFixture(next, query.get('frame-explorer')!)
    if (destination === 'team-receipt' && query.get('frame-fix8-receipt-finding') === '1') {
      const goal = snapshot.goals.get('overview-team')!
      const finding = { ...PREVIEW_FINDINGS[0]!, ownerGoal: goal.goal.id, origin: { ...PREVIEW_FINDINGS[0]!.origin, goal: goal.goal.id } }
      Object.assign(snapshot, { goals: new Map(snapshot.goals).set(goal.goal.id, { ...goal, receipt: {
        ...goal.receipt!, findings: { version: 1, evidence: [], findings: [finding], overrides: [] },
      } }), findings: new Map() })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'finding/list') return { goal: goal.goal.id, stamp: 'receipt-ledger', rows: [finding],
          next: null, totals: { all: 1, open: 1, blocking: 1 }, problem: null }
        return request(method, params as never)
      }) as typeof next.transport.request
    }
    if (destination === 'team' && query.get('frame-fix9-no-findings') === '1') {
      Object.assign(snapshot, { goals: new Map(), flowExecutions: new Map() })
    }
    if (destination === 'team-receipt' && query.get('frame-fix9-findings') === '1') {
      const goal = snapshot.goals.get('overview-team')!
      const run = snapshot.flowExecutions.get('overview-run')!
      const findings = Array.from({ length: 5 }, (_, i) => ({ ...PREVIEW_FINDINGS[0]!,
        id: `kept-finding-${i}`, title: i === 0 ? 'Accepted repair' : `Advisory finding ${i}`,
        ownerGoal: goal.goal.id, origin: { ...PREVIEW_FINDINGS[0]!.origin, goal: goal.goal.id, run: run.id },
        blocking: i === 0, lifecycle: { state: i === 0 ? 'repaired' as const : 'open' as const, confirmed: i === 0, repairs: [] },
      }))
      const view: import('@harnessdesk/protocol').FindingRunView = { run: run.id, goal: goal.goal.id,
        round: 4, finished: 4, total: 24, embargoed: false, open: 0, blocking: 0, reason: 'The run was stopped before this was posted, so it stays on the desk.',
        ceilingStop: false, stamp: 'stopped-review', publication: 'partial', rounds: [], reviewersFinished: 1, reviewersTotal: 1,
        pendingExceptions: [], repair: null, boundPr: null, unbound: null,
        undecidable: 'This Team is wrapped. Its findings are history here; carry them into an open Team to decide them.' }
      Object.assign(snapshot, { goals: new Map(snapshot.goals).set(goal.goal.id, { ...goal, receipt: {
        ...goal.receipt!, findings: { version: 1, evidence: [], findings, overrides: [] },
      } }), findings: new Map(), flowExecutions: new Map([[run.id, { ...run, findings: { version: 1, budget: { rounds: 24, withoutProgress: 3 }, closedRounds: [1, 2, 3, 4], idleRounds: 0, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null }, state: 'stopped', end: { kind: 'stopped', by: 'person' } }]]),
        findingRuns: new Map([[run.id, view]]) })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => method === 'finding/run' ? view : request(method, params as never)) as typeof next.transport.request
    }
    if (destination === 'team' && (query.get('frame-fix8-stop') === '1' || query.get('frame-fix9-stop') === '1' || query.get('frame-fix10-stop') === '1')) {
      Object.assign(snapshot, { approvals: snapshot.approvals.map(({ key, approval }) => ({ key, approval: {
        id: approval.id, sessionId: approval.sessionId, requestedAt: approval.requestedAt, type: 'command', command: query.get('frame-fix10-stop') === '1' ? 'ls -la' : 'echo synthetic', cwd: '/work/storefront', actions: [],
        options: [{ id: 'allow', label: 'Allow', intent: 'approve' }, { id: 'deny', label: 'Deny', intent: 'deny' }],
      } })) })
      if (query.get('frame-fix9-stop') === '1' || query.get('frame-fix10-stop') === '1') {
        const goal = snapshot.goals.get('overview-team')!
        const run = snapshot.flowExecutions.get('overview-run')!
        const member = { ...goal.members[1]!, agent: { ...goal.members[1]!.agent!, name: 'Researcher' }, role: 'researcher' }
        if (query.get('frame-fix10-stop') === '1') {
          const key = sessionKey(member.session.runtime, member.session.sessionId)
          const session = snapshot.sessions.get(key)!
          Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(key, { ...session, status: { type: 'active' },
            turns: [{ id: turnId('pending-command'), status: 'inProgress', startedAt: Date.now() - 60_000, items: [{
              id: itemId('pending-list'), type: 'command', origin: 'agent', command: 'ls -la', cwd: '/work/storefront', status: 'inProgress',
              actions: [{ type: 'listFiles', command: 'ls -la', path: '/work/storefront' }],
            }] }] }) })
        }
        Object.assign(snapshot, { goals: new Map(snapshot.goals).set(goal.goal.id, { ...goal, members: [member] }),
          flowExecutions: new Map([[run.id, { ...run, rounds: [{ ...run.rounds[0]!, n: 1, role: 'researcher', seats: [member.id], cards: [2] }],
            findings: { version: 1, budget: { rounds: 7, withoutProgress: 2 }, closedRounds: [], idleRounds: 0, progress: [], series: [], stopped: null, extraRound: null, overrides: [], lastDecision: null } }]]) })
      }
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method !== 'flow/execution/stop') return request(method, params as never)
        const run = snapshot.flowExecutions.get((params as { run: string }).run)!
        const events = next.transport as unknown as { handlers: { onEvent(runtime: import('@harnessdesk/protocol').RuntimeId, event: import('@harnessdesk/protocol').AgentEvent): void; onNotification(notification: import('@harnessdesk/protocol').WireNotification): void } }
        for (const { key, approval } of snapshot.approvals) events.handlers.onEvent(snapshot.sessions.get(key)!.runtime, { type: 'approval/resolved', sessionId: approval.sessionId,
          approvalId: approval.id, resolution: { outcome: 'abandoned', reason: 'Run stopped' } })
        if (query.get('frame-fix9-stop') === '1' || query.get('frame-fix10-stop') === '1') {
          const goal = snapshot.goals.get(run.goal)!
          const pastMembers = goal.members.map(seat => ({ ...seat, closed: { at: Date.now(), why: 'released' as const } }))
          events.handlers.onNotification({ method: 'goal/changed', params: { view: { ...goal, members: [], pastMembers } } })
          events.handlers.onNotification({ method: 'team/changed', params: { state: { ...goal.board, members: [] } } })
        }
        return { ...run, ...(query.get('frame-fix10-stop') === '1' ? { endedAt: Date.now(), currentEndedAt: Date.now() } : {}), state: 'stopped', reason: 'The person stopped this run.', end: { kind: 'stopped', by: 'person' },
          rounds: run.rounds.map(round => ({ ...round, state: 'closed' })) }
      }) as typeof next.transport.request
    }
    if (destination === 'dashboard' && query.get('frame-fix8-unattributed') === '1') {
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        const report = await request(method, params as never)
        return method === 'insight/usage' ? { ...report as object, breakdowns: [], gaps: [], sources: [] } : report
      }) as typeof next.transport.request
    }
    if (destination === 'dashboard' && query.get('frame-fix8-ledger') === '1') {
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method !== 'usage/ledger') return request(method, params as never)
        const days = (params as { days: number }).days, runtime = snapshot.activeRuntime!
        const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
        const daily = Array.from({ length: days }, (_, i) => i).filter(i => ![1, 3, 5].includes(i % 7)).map(i => ({
          day: new Date(today.getFullYear(), today.getMonth(), today.getDate() - i).getTime(), runtime,
          cost: i % 4 === 0 ? 0 : (i + 1) / 10, tokens: 100, requests: 1,
        })).sort((a, b) => a.day - b.day)
        return { days, currency: 'USD', totalCost: daily.reduce((sum, day) => sum + day.cost, 0), totalTokens: daily.length * 100,
          provenance: 'mixed', coverage: { priced: daily.length - 1, unpriced: 1, unmetered: 0, estimated: 0,
            daysCovered: daily.length, daysRequested: days, coveredDays: daily.map(day => day.day), earliestDay: daily[0]?.day },
          daily, rows: [{ key: 'fixture', label: 'Recorded work', runtime, cost: daily.reduce((sum, day) => sum + day.cost, 0), tokens: 100 * daily.length, hasUnpriced: true }], scannedAt: Date.now() }
      }) as typeof next.transport.request
    }

    // A desk's first read of the transcripts, partway (blind test round 11,
    // G12): `window` has read back past the last 30 days, so their figures
    // show while the older history is read; `start` has counted nothing yet.
    const firstRead = destination === 'dashboard' ? query.get('frame-first-read') : null
    if (firstRead === 'window' || firstRead === 'start') {
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        const report = await request(method, params as never)
        if (method !== 'usage/ledger') return report
        const days = (params as { days: number }).days
        if (firstRead === 'start') return { ...report as LedgerReport, scannedAt: null, daily: [], rows: [], totalCost: null, totalTokens: 0, totals: undefined }
        return { ...report as LedgerReport, scannedAt: null, ...(days <= 30 ? { windowRead: true } : {}) }
      }) as typeof next.transport.request
      Object.assign(next.getSnapshot(), { scan: { running: true, filesDone: firstRead === 'start' ? 0 : 940, filesTotal: 7115,
        bytesDone: 0, bytesTotal: 0, startedAt: Date.now() - 60_000, finishedAt: null, error: null } })
    }
    if (destination === 'dashboard' && query.get('frame-fix9-silent') === '1') {
      Object.assign(snapshot, { accountsByRuntime: Object.fromEntries(snapshot.runtimes.map(info => [info.id, { accounts: [], signInMethods: [] }])) })
    }

    if (destination === 'dashboard' && query.has('frame-fix9-project')) {
      const workspace = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1, repo: { root: '/work/storefront' } }
      Object.assign(snapshot, { workspace: query.get('frame-fix9-project') === 'none' ? null : workspace })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        const report = await request(method, params as never)
        if (method !== 'insight/usage') return report
        const one = report as import('@harnessdesk/protocol').InsightReport
        return { ...one, breakdowns: [], recordedSpend: [], sources: [], gaps: [],
          totals: Object.fromEntries(Object.entries(one.totals).map(([key, value]) => [key, { ...value, value: 0 }])) }
      }) as typeof next.transport.request
    }

    if (destination === 'dashboard' && query.get('frame-fix9-hours') === '1') {
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method !== 'usage/ledger') return request(method, params as never)
        const runtime = snapshot.activeRuntime!, day = new Date(); day.setHours(0, 0, 0, 0)
        return { days: (params as { days: number }).days, currency: 'USD', totalCost: 0, totalTokens: 300, provenance: 'metered',
          daily: [{ day: day.getTime(), runtime, cost: 0, tokens: 100 }, { day: day.getTime(), runtime, cost: 0, tokens: 200 }],
          hourly: [{ runtime, weekday: day.getDay(), hour: 10, requests: 1, tokens: 100 }], rows: [], scannedAt: Date.now(),
          coverage: { priced: 2, unpriced: 0, unmetered: 0, estimated: 0, hoursKnownFor: [runtime], coveredDays: [day.getTime()], daysCovered: 1, daysRequested: 365 } }
      }) as typeof next.transport.request
    }

    if (destination === 'dashboard' && query.get('frame-fix10-ledger') === 'partial') {
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method !== 'usage/ledger') return request(method, params as never)
        const days = (params as { days: number }).days, runtime = snapshot.activeRuntime!
        const today = new Date(); today.setHours(0, 0, 0, 0)
        const day = (back: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime()
        const coveredDays = [3, 4, 6].filter(back => back < days).map(day)
        const daily = [3, 4, 6].filter(back => back < days).map((back, index) => ({ day: day(back), runtime, cost: [10.01, 9.03, 4.05][index]!, tokens: 10 }))
        const totalCost = daily.reduce((sum, row) => sum + row.cost, 0)
        return { days, currency: 'USD', totalCost, totalTokens: daily.length * 10, provenance: 'metered',
          coverage: { priced: daily.length, unpriced: 0, unmetered: 0, estimated: 0, daysCovered: coveredDays.length, daysRequested: days, coveredDays, earliestDay: day(6) },
          daily, rows: [{ key: 'recorded', label: 'Recorded work', runtime, cost: totalCost, tokens: daily.length * 10, hasUnpriced: false }], scannedAt: Date.now() }
      }) as typeof next.transport.request
    }

    if (destination === 'dashboard' && query.has('frame-fix9-ledger')) {
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method !== 'usage/ledger') return request(method, params as never)
        const days = (params as { days: number }).days, runtime = snapshot.activeRuntime!
        const today = new Date(); today.setHours(0, 0, 0, 0)
        const coveredDays = Array.from({ length: days }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - i).getTime())
          .filter((_, i) => query.get('frame-fix9-ledger') !== 'mixed' || i > 2)
        const daily = coveredDays.map(day => ({ day, runtime, cost: query.get('frame-fix9-ledger') === 'mixed' ? 2 : 0, tokens: 10, requests: 1 }))
        return { days, currency: 'USD', totalCost: daily.reduce((sum, one) => sum + one.cost, 0), totalTokens: daily.length * 10,
          provenance: 'metered', coverage: { priced: daily.length, unpriced: 0, unmetered: 0, estimated: 0,
            daysCovered: coveredDays.length, daysRequested: days, coveredDays, earliestDay: Math.min(...coveredDays) },
          daily, rows: [{ key: 'recorded', label: 'Recorded work', runtime, cost: daily.reduce((sum, one) => sum + one.cost, 0), tokens: daily.length * 10, hasUnpriced: false }], scannedAt: Date.now() }
      }) as typeof next.transport.request
    }

    if (destination === 'conversation' && query.get('frame-palette-files') === '1') {
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method: HostMethodName, params: unknown, options?: { signal?: AbortSignal }) => {
        if (method === 'workspace/files') {
          const needle = (params as { query: string }).query.toLowerCase()
          return needle.includes('sweep-index')
            ? [{ path: '/work/storefront/src/sweep-index.ts', relativePath: 'src/sweep-index.ts', kind: 'file' as const, score: 100 }]
            : []
        }
        return request(method, params as never, options)
      }) as typeof next.transport.request
    }
    if (destination.startsWith('settings') && query.get('frame-fix9-signout') === '1') {
      const base = snapshot.runtimes[0]!
      const info = { ...base, capabilities: { ...base.capabilities, account: true }, presentation: { ...base.presentation, name: 'Fixture agent' } }
      Object.assign(snapshot, { runtimes: [info], activeRuntime: info.id, health: null, healthByRuntime: {}, usage: [],
        accountsByRuntime: { [info.id]: { accounts: [], signInMethods: [{ id: 'browser', label: 'Sign in', flow: 'browser' }] } } })
    }
    if (query.get('frame-settings-round4') === '1') {
      const base = snapshot.runtimes[0]!
      const names = ['Runtime 1', 'Runtime 2', 'Runtime 3', 'Runtime 4', 'Runtime 5', 'Runtime 6',
        'Runtime 07', 'Runtime 08', 'Runtime 09', 'Runtime 10', 'Runtime 11', 'Runtime 12'] as const
      const ids: readonly RuntimeId[] = ['codex', 'claude', 'cursor', 'gemini', 'deepseek', 'windsurf',
        'round4-runtime-07', 'round4-runtime-08', 'round4-runtime-09', 'round4-runtime-10',
        'round4-runtime-11', 'round4-runtime-12'] as RuntimeId[]
      const versions = ['0.149.0', '1.0.0', null, null, null, '1.0.0', null, null, null, null, null, null] as const
      const levels = ['read', 'edit', 'publish', 'merge'] as const
      const runtimes = names.map((name, index) => {
        const held = index === 0 ? new Set(['read', 'edit'])
          : index === 1 ? new Set<string>()
            : new Set(levels.filter((_, levelIndex) => (index + levelIndex) % 2 === 0))
        const ceilings = Object.fromEntries(levels.filter(level => held.has(level)).map(level => [level, {
          settings: [], how: 'Held by this preview runtime.',
        }]))
        return {
          ...base,
          id: ids[index]!,
          name,
          version: versions[index],
          ceilings,
          capabilities: { ...base.capabilities, account: index === 5 || base.capabilities.account, listHistory: index < 6, extensionStore: index === 0 },
          presentation: { ...base.presentation, name },
        }
      })
      const healthByRuntime = { ...snapshot.healthByRuntime }
      delete healthByRuntime[ids[5]!]
      Object.assign(snapshot, {
        // This roster illustrates ready accounts; its inherited readings are up to 20 minutes old.
        usage: snapshot.usage.map(report => ({ ...report, staleAfterMs: 30 * 60_000 })),
        runtimes,
        activeRuntime: ids[0],
        skills: [{
          name: 'preview-skill',
          displayName: 'Preview Skill',
          description: 'A synthetic instruction bundle for the Settings preview.',
          shortDescription: 'Synthetic preview entry.',
          enabled: true,
          path: '~/.config/harnessdesk/skills/preview-skill',
          scope: 'user',
        }],
        healthByRuntime,
        accountsByRuntime: { ...snapshot.accountsByRuntime, [ids[5]!]: {
          accounts: [],
          signInMethods: [{ id: 'browser', label: 'Sign in in your browser', flow: 'browser' }],
        } },
      })
    }
    if (destination === 'conversation' && query.get('frame-fix5-runtime-unavailable') === '1') {
      const seed = signInSeed('refused')
      const runtimes = seed.runtimes!.slice(1, 6)
      const selected = runtimes[0]!
      const accounts = { ...seed.accountsByRuntime }
      accounts[runtimes[3]!.id] = accounts[runtimes[2]!.id]!
      Object.assign(snapshot, {
        runtimes: runtimes.map(runtime => ({
          ...runtime,
          capabilities: { ...runtime.capabilities, account: true },
        })),
        activeRuntime: selected.id,
        accountsByRuntime: accounts,
        healthByRuntime: {
          ...snapshot.healthByRuntime,
          [selected.id]: {
            state: 'unavailable', reason: 'spawnFailed',
            message: 'The selected runtime cannot start.',
            remediation: 'Install it in Settings, then try again.',
          },
        },
      })
    }
    if (query.get('frame-short-title') === '1') {
      const session = snapshot.sessions.get(PREVIEW_SESSION_KEY)
      if (!session) throw new Error('the short-title conversation fixture is missing its session')
      // The bar calls a chat what the list calls it, so both are given the short name.
      const title = 'Extract the address form'
      const short = (rows: readonly SessionSummary[]) => rows.map(row => row.id === session.id ? { ...row, title } : row)
      Object.assign(snapshot, {
        sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, { ...session, title, status: { type: 'idle' }, turns: [] }),
        history: short(snapshot.history), historyIdentity: short(snapshot.historyIdentity),
      })
    }
    if (query.get('frame-sidebar-notice') === '1') Object.assign(snapshot, { goalMigrationPending: true })
    if (query.get('frame-conversation-actions') === '1') {
      Object.assign(snapshot, { runtimes: snapshot.runtimes.map(runtime => ({
        ...runtime, capabilities: { ...runtime.capabilities, memory: true, compaction: true, undo: true },
      })) })
    }
    // An agent that keeps no list of background work: the Details panel says so instead of listing nothing.
    if (query.get('frame-no-background') === '1') {
      Object.assign(snapshot, { tasks: new Map(), runtimes: snapshot.runtimes.map(runtime => ({
        ...runtime, capabilities: { ...runtime.capabilities, backgroundTasks: false },
      })) })
    }
    if (query.get('frame-sidebar-hidden') === '1') Object.assign(snapshot, { sidebarCollapsed: true, sidebarFloating: false })
    if (query.get('frame-status') === 'tasks' || query.get('frame-status') === 'tasks-crowded') {
      const task: BackgroundTask = { id: 'frame-task', label: 'Review the checkout', kind: 'command', state: 'running',
        command: 'node review.mjs', cwd: '/work/storefront', stoppable: false }
      const tasks: readonly BackgroundTask[] = query.get('frame-status') === 'tasks-crowded'
        ? [{ ...task, label: 'Check the storefront preview after rebuilding the checkout and refreshing the fixture' },
            { ...task, id: 'frame-finished-task', label: 'Build the storefront', state: 'completed' as const, output: 'Build complete.' }]
        : [task]
      Object.assign(snapshot, { tasks: new Map([[PREVIEW_SESSION_KEY, tasks]]) })
    }
    if (['connecting', 'reconnecting', 'closed'].includes(query.get('frame-status') ?? '')) Object.assign(snapshot, { status: query.get('frame-status') })
    if (destination === 'team' && query.get('frame-member-actions') === '1') {
      Object.assign(snapshot, { runtimes: snapshot.runtimes.map(runtime => ({
        ...runtime, capabilities: { ...runtime.capabilities, compaction: true, undo: true },
      })) })
    }
    if (destination === 'draft' && detailsCase === 'armed') {
      Object.assign(snapshot, { draftPlace: { kind: 'worktree', root: snapshot.workspace?.path ?? '/work/storefront', name: 'checkout retry', base: 'main' } })
    }
    // The composer's own default: nothing picked, so the first message goes to a fresh worktree.
    // "Starts in" says that, as the composer's New worktree chip does, rather than the project's branch.
    if (destination === 'draft' && detailsCase === 'automatic' && snapshot.workspace) {
      Object.assign(snapshot, { draftPlace: null, draftHandoff: null,
        workspace: { ...snapshot.workspace, repo: { root: snapshot.workspace.path, worktree: false }, git: { ...snapshot.workspace.git, branch: 'main', sha: 'abc1234', dirty: false } } })
    }
    if (destination === 'draft' && query.get('frame-work-in') === 'linked') {
      const workspace = snapshot.workspace
      const worktrees = gitWorktrees()
      const main = worktrees.find(entry => entry.isMain)
      if (workspace && main) Object.assign(snapshot, {
        workspace: { ...workspace, path: `${main.path}/review`, name: 'Review worktree', repo: { root: main.path, worktree: true }, git: { branch: 'feature/preview-review' } },
        worktrees,
        draftPlace: { kind: 'existing', path: main.path, branch: main.branch ?? null },
      })
    }
    if (destination === 'draft' && query.get('frame-work-in') === 'race' && snapshot.workspace) {
      const race = comparisonVerdictStore('person').getSnapshot()
      const execution = [...race.flowExecutions.values()][0]!
      const goal = race.goals.get(execution.goal)!
      const project = snapshot.workspace.path
      const worktrees = goal.members.map((_, index) => ({ ...gitWorktrees()[1]!,
        path: `${project}/attempt-${index + 1}`, branch: `attempt-${index + 1}`, locked: null,
      }))
      const members = goal.members.map((seat, index) => ({ ...seat,
        seat: { ...seat.seat, model: `Model ${index + 1}` },
        // What each attempt ran on, which is what a lane's badge says.
        ran: { on: [{ model: `Model ${index + 1}`, effort: null }], workedMs: 60_000 },
        checkout: { cwd: worktrees[index]!.path, branch: worktrees[index]!.branch, project, head: null },
      }))
      const board = { ...goal.board, name: 'Add a diagnostic command that checks the working directory and describes each missing configuration value' }
      Object.assign(snapshot, { worktrees, draftPlace: null, flowExecutions: race.flowExecutions,
        workspace: { ...snapshot.workspace, repo: { root: project, worktree: false }, git: { branch: 'main', sha: 'abc1234' } },
        teams: new Map([[execution.goal, board]]), goals: new Map([[execution.goal, { ...goal, board, members }]]),
      })
    }
    if (query.get('frame-fix8-signin') === '1') {
      const [first, second] = snapshot.runtimes
      const failed = { state: 'unavailable' as const, reason: 'missing' as const, message: 'The agent cannot start.', remediation: 'Choose a working installation.' }
      Object.assign(snapshot, { runtimes: [first!, { ...second!, capabilities: { ...second!.capabilities, account: true } }], activeRuntime: first!.id, health: failed,
        healthByRuntime: { [first!.id]: failed, [second!.id]: { state: 'ready' } },
        accountsByRuntime: { ...snapshot.accountsByRuntime, [second!.id]: { ...snapshot.accountsByRuntime[second!.id]!, accounts: [], signInMethods: snapshot.accountsByRuntime[first!.id]!.signInMethods } },
      })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        const runtime = (params as { runtime: RuntimeId }).runtime
        if (method === 'runtime/health') return snapshot.healthByRuntime[runtime]
        if (method === 'runtime/account') return snapshot.accountsByRuntime[runtime]
        return request(method, params as never)
      }) as typeof next.transport.request
    }
    if (query.get('frame-fix8-palette') === '1') {
      const entry = snapshot.agents!.find(one => one.definition)!
      const agent = { ...entry, id: 'unavailable-reviewer', path: '/app/agents/unavailable-reviewer/AGENT.md',
        definition: { ...entry.definition!, id: 'unavailable-reviewer', name: 'Unavailable reviewer' } }
      const plan = { id: agent.id, identity: { path: agent.path, origin: agent.origin, digest: agent.digest },
        from: 'prefer' as const, winner: null, blocked: null, candidates: [], ceiling: { level: 'read' as const, hold: 'asked' as const } }
      Object.assign(snapshot, { agents: [agent], agentPlans: new Map([[agent.id, plan]]) })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'agent/list') return [agent]
        if (method === 'agent/seat/dry') return [plan]
        return request(method, params as never)
      }) as typeof next.transport.request
    }
    if (destination === 'draft' && query.get('frame-fix8-worktree') === '1') {
      Object.assign(snapshot, { workspace: { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1,
        git: { branch: 'main' }, repo: { root: '/work/storefront', worktree: false } } })
    }
    if (destination === 'draft' && query.get('frame-session-isolation') === '1') {
      Object.assign(snapshot, { workspace: { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1,
        git: { branch: 'main', sha: '1234567' }, repo: { root: '/work/storefront', worktree: false } } })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'git/status') return { branch: 'main', headSha: '1234567', staged: [], unstaged: [], untracked: [] }
        return request(method, params as never)
      }) as typeof next.transport.request
    }
    if (destination === 'draft' && query.get('frame-fix8-permission-profile') === '1') {
      Object.assign(snapshot, { draftOptions: [{ id: 'permissions', type: 'select', category: '_permissions', label: 'Permissions', currentValue: ':workspace', choices: [
        { value: ':read-only', label: 'Read only' }, { value: ':workspace', label: 'Workspace write' },
        { value: ':danger-full-access', label: 'Full access', risk: 'high', description: 'Can change any file.' },
        { value: 'ci', label: 'ci', group: 'Profiles', description: 'Checks files using the project configuration.' },
      ] }, { id: 'approvals', type: 'select', category: '_permissions', label: 'Approvals', currentValue: 'on-request', choices: [{ value: 'on-request', label: 'When it asks' }] }] })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'runtime/sessionDefaults') return snapshot.draftOptions!.map(option => ({ ...option,
          currentValue: (params as { values?: Record<string, string> }).values?.[option.id] ?? option.currentValue,
        }))
        return request(method, params as never)
      }) as typeof next.transport.request
    }
    if (destination === 'draft' && query.get('frame-composer-labels') === '1') {
      // A plain folder: no repository facts reads as "checking Git" and widens the row.
      Object.assign(snapshot, snapshot.workspace ? { workspace: { ...snapshot.workspace, repo: null } } : {})
      Object.assign(snapshot, { draftOptions: [
        { id: 'sandbox', type: 'select', category: '_permissions', label: 'Sandbox', currentValue: 'workspace', choices: [
          { value: 'read', label: 'Read only' }, { value: 'workspace', label: 'Workspace' },
        ] },
        { id: 'mode', type: 'select', category: 'mode', label: 'Mode', currentValue: 'default', choices: [
          { value: 'default', label: 'Default' }, { value: 'plan', label: 'Plan' },
        ] },
      ] })
    }
    if (['draft', 'conversation'].includes(destination) && query.get('frame-composer-values') === '1') {
      const fullComposerRow = query.get('frame-fix6-folder') !== null
      const solLow = query.get('frame-fix6-model') === 'sol-low'
      const modelValue = solLow ? 'gpt-6.1-sol' : 'gpt-6.2-sol'
      const modelLabel = query.get('frame-fix6-model') === 'long'
        ? 'GPT-6.2-Sol with extended context for repository review'
        : solLow ? 'GPT-6.1-Sol' : 'GPT-6.2-Sol'
      const effortValue = solLow ? 'low' : 'medium'
      const effortLabel = solLow ? 'Low' : 'medium'
      const composerValues: ConfigOption[] = [
        { id: 'sandbox', type: 'select', category: '_permissions', label: 'Sandbox', currentValue: 'workspace-write', choices: [
          { value: 'workspace-write', label: 'Workspace write' },
          ...(fullComposerRow ? [{ value: 'read-only', label: 'Read only' }] : []),
        ] },
        { id: 'mode', type: 'select', category: 'mode', label: 'Mode', currentValue: 'default', choices: [
          { value: 'default', label: 'Default' },
          ...(fullComposerRow ? [{ value: 'plan', label: 'Plan' }] : []),
        ] },
        { id: 'model', type: 'select', category: 'model', label: 'Model', currentValue: modelValue, choices: [
          { value: modelValue, label: modelLabel },
        ] },
        { id: 'reasoning_effort', type: 'select', category: 'thought_level', label: 'Reasoning effort', currentValue: effortValue, choices: [
          { value: effortValue, label: effortLabel },
        ] },
        ...(fullComposerRow ? [{ id: 'format', type: 'boolean' as const, category: 'other' as const, label: 'Summary format', currentValue: true }] : []),
      ]
      // These frames measure the toolbar for a plain folder; a workspace with no
      // repository facts at all reads as "checking Git" and widens the row.
      if (destination === 'draft') Object.assign(snapshot, {
        draftOptions: composerValues,
        ...(snapshot.workspace ? { workspace: { ...snapshot.workspace, repo: null } } : {}),
      })
      else {
        const session = snapshot.sessions.get(PREVIEW_SESSION_KEY)
        if (session) Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, { ...session, options: composerValues }) })
      }
    }
    // This explicit range state has recorded synthetic source facts. The
    // parent Team fixture still keeps its unavailable Changes reason.
    if (destination === 'team' && query.get('frame-work-range') === '1') {
      Object.assign(snapshot, {
        worktrees: [{ ...gitWorktrees()[0]!, path: '/work/storefront', branch: 'retry-checkout' }],
        flowExecutions: new Map([...snapshot.flowExecutions].map(([id, execution]) => [id, {
          ...execution, target: { kind: 'branch' as const, label: 'Retry checkout', base: '1111111', head: '2222222', pr: null, dirty: false },
        }])),
      })
    }
    if (query.get('frame-no-folder') === '1') {
      Object.assign(snapshot, {workspace:null,activeSessionKey:null,sessions:new Map()})
      // No folder and no conversation is the new-session page: a pane still naming the one taken away would be an unopened transcript.
      if (destination === 'conversation') { const main = mainShowing({ kind: 'conversation', session: null }); Object.assign(snapshot, { layout: main, workbench: { ...snapshot.workbench, main } })
        // The person's own pick: one the desk made would move off an agent that cannot start, and the page is about that agent.
        if (snapshot.activeRuntime) void next.selectRuntime(snapshot.activeRuntime) }
    }
    if (destination === 'draft' && query.get('frame-fix5-storefront') === '1') {
      const workspace = { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 }
      Object.assign(snapshot, { workspace, workspaces: [workspace], activeSessionKey: null, sessions: new Map() })
    }
    const fix6Folder = query.get('frame-fix6-folder')
    if (destination === 'draft' && (fix6Folder === 'storefront' || fix6Folder === 'pricing-service')) {
      const workspace = { path: `/work/${fix6Folder}`, name: fix6Folder, lastOpenedAt: 1, repo: null }
      Object.assign(snapshot, { workspace, workspaces: [workspace], activeSessionKey: null, sessions: new Map() })
    }
    if (destination === 'draft' && query.get('frame-fix5-long-folder') === '1') {
      const path = '/work/this-is-a-very-long-storefront-folder-name'
      const workspace = { path, name: path.split('/').at(-1)!, lastOpenedAt: 1 }
      Object.assign(snapshot, { workspace, workspaces: [workspace], activeSessionKey: null, sessions: new Map() })
    }
    if (destination === 'draft' && query.has('frame-fix8-readiness')) {
      const state = query.get('frame-fix8-readiness')
      const health = state === 'starting' ? { state: 'starting' as const } : {
        state: 'unavailable' as const, reason: 'unreadable' as const,
        message: 'The agent failed its version check.', remediation: 'Choose a working installation in Settings.',
      }
      Object.assign(snapshot, { health, healthByRuntime: { ...snapshot.healthByRuntime, [snapshot.activeRuntime!]: health } })
      // This frame is the runtime the person picked, not a first-launch default.
      void next.selectRuntime(snapshot.activeRuntime!)
    }
    const session = snapshot.sessions.get(PREVIEW_SESSION_KEY)
    if (destination === 'conversation' && session && query.get('frame-long-code') === '1') {
      const code = `\`\`\`python\nresult = assemble(${Array(16).fill('checkout_result').join(', ')})  # END_OF_LINE\n\`\`\``
      Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, {
        ...session, turns: [...session.turns, { id: turnId('long-code-turn'), status: 'completed',
          items: [{ id: itemId('long-code'), type: 'assistantMessage', text: code, phase: 'final' }] }],
      }) })
    }
    // A chat that came back from its agent without part of what this window had shown.
    if (destination === 'conversation' && session && query.has('frame-missing-copy')) {
      Object.assign(snapshot, { missingFromCopy: new Map([[PREVIEW_SESSION_KEY, {
        words: 'The retry now checks the order status before charging.', after: session.turns[session.turns.length - 1]!.id,
      }]]) })
    }
    if (destination === 'conversation' && session && query.has('frame-chat-review')) {
      const team = teamStartStore()
      const base = 'a83d210f'.repeat(5)
      const head = 'ef644e03'.repeat(5)
      const cwd = '/work/storefront'
      const title = 'Avoid retrying fulfilled orders'
      const brief = 'A fulfilled order should never be charged twice.'
      Object.assign(snapshot, { runtimes: team.getSnapshot().runtimes, sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, {
        ...session, cwd, title, goal: null, git: { branch: 'fix/order-retry', sha: base }, status: { type: 'idle' },
        turns: [{ id: turnId('order-retry'), status: 'completed', items: [
          { id: itemId('task'), type: 'userMessage', content: [{ type: 'text', text: brief }] },
          { id: itemId('tests'), type: 'command', command: 'pnpm test', status: 'completed', actions: [], cwd, origin: 'agent', exitCode: 0 },
          { id: itemId('answer'), type: 'assistantMessage', text: 'The retry now checks the order status before charging.' },
        ] }],
      }) })
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'session/reviewBase') return { sha: base, source: 'recorded' }
        if (method === 'git/status') return { root: cwd, headSha: head, branch: 'fix/order-retry', files: [], ahead: 1, behind: 0 }
        if (method === 'authoring/read') return { source: TEAM_START_SOURCES.review }
        if (method === 'flow/catalog') return team.flowCatalog(cwd)
        if (method === 'authoring/start/preview') {
          const input = params as import('@harnessdesk/protocol').FrontDoorPreviewInput
          const checked = await team.previewFrontDoor(input, { publish: false })
          return { ...checked, vars: { head, base, pr: 'none', ...input.vars },
            target: { label: 'Committed changes', head, base, dirty: false, independence: 'unknown' } }
        }
        return request(method, params as never)
      }) as typeof next.transport.request
    }
    const narrowApproval = query.get('frame-narrow-approval') === '1'
    if (destination === 'conversation' && session && (narrowApproval || query.get('frame-fix5-command-approval') === '1')) {
      Object.assign(snapshot, {
        approvals: [{
          key: PREVIEW_SESSION_KEY,
          approval: {
            id: approvalId('frame-command-approval'),
            sessionId: session.id,
            requestedAt: 1,
            type: 'command',
            command: 'ls -la',
            cwd: '/work/storefront',
            options: narrowApproval ? [
              { id: 'deny', label: 'Reject this command', intent: 'deny' },
              { id: 'once', label: 'Allow this command once', intent: 'approve' },
              { id: 'session', label: 'Allow similar commands for this conversation', intent: 'approveAlways' },
              { id: 'always', label: 'Remember permission for matching commands', intent: 'approveAlways' },
            ] : [
              { id: 'deny', label: 'Deny', intent: 'deny' },
              { id: 'session', label: 'Allow for this session', intent: 'approveAlways' },
              { id: 'allow', label: 'Allow', intent: 'approve' },
            ],
          },
        }],
      })
    }
    if (destination === 'conversation' && session && (query.get('frame-fix8-command-waiting') === '1' || query.get('frame-fix9-command-waiting') === '1')) {
      const command = { id: itemId('waiting-command'), type: 'command' as const, command: query.get('frame-fix9-command-waiting') === '1' ? 'ls -la' : 'echo synthetic', cwd: '/work/storefront',
        origin: 'agent' as const, status: 'inProgress' as const, actions: query.get('frame-fix9-command-waiting') === '1' ? [{ type: 'listFiles' as const, command: 'ls -la', path: '/work/storefront' }] : [], startedAt: Date.now() - 1000 }
      Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, { ...session,
        status: { type: 'active' as const }, turns: [{ id: turnId('waiting-turn'), status: 'inProgress' as const, items: [command] }],
      }), approvals: [{ key: PREVIEW_SESSION_KEY, approval: { id: approvalId('waiting-approval'), sessionId: session.id,
        turnId: turnId('waiting-turn'), itemId: command.id, requestedAt: Date.now(), type: 'command', command: command.command,
        cwd: command.cwd, actions: [], options: [{ id: 'allow', label: 'Allow', intent: 'approve' }, { id: 'deny', label: 'Deny', intent: 'deny' }],
      } }] })
    }
    const dockCase = query.get('frame-approval-dock')
    if (destination === 'conversation' && session && dockCase) {
      const path = 'src/cart.ts'
      const withBars = query.has('frame-approval-bars')
      const job = { id: itemId('dock-job'), type: 'command' as const, command: 'pnpm test', cwd: '/work/storefront',
        status: 'inProgress' as const, origin: 'agent' as const, actions: [] }
      const turn = { id: turnId('dock-edit-turn'), status: 'inProgress' as const, items: [
        ...Array.from({ length: 50 }, (_, index) => ({
          id: itemId(`cart-note-${index}`), type: 'assistantMessage' as const, text: `Cart review note ${index + 1}`,
        })),
        ...(withBars ? [job] : []),
      ] }
      const key = PREVIEW_SESSION_KEY
      const base = { id: approvalId('dock-edit'), sessionId: session.id, requestedAt: 1 }
      const once = [{ id: 'no', label: 'Deny', intent: 'deny' as const }, { id: 'yes', label: 'Allow', intent: 'approve' as const }]
      const command = Array.from({ length: dockCase === 'command-long' ? 40 : 1 }, (_, index) => `printf 'cart case ${index + 1}\\n'`).join('\n')
      const lines = dockCase === 'edit' ? 400 : 3
      const paths = dockCase === 'edit-many' ? [path, ...Array.from({ length: 5 }, (_, index) => `src/cart-${index + 2}.ts`)] : [path]
      const kind = dockCase.startsWith('kind-') ? APPROVAL_CASES[dockCase.slice('kind-'.length) as keyof typeof APPROVAL_CASES] : undefined
      const approval: Approval = kind ? { ...kind.approval, id: base.id, sessionId: base.sessionId } : dockCase.startsWith('command') ? { ...base, type: 'command', options: once, actions: [],
        cwd: '/work/storefront', command, reason: 'Check the checkout before submitting changes. '.repeat(dockCase === 'command-long' ? 15 : 7),
      } : dockCase.startsWith('question') ? { ...base, type: 'userInput', tool: 'question', questions: [{
        id: 'quantity', question: 'How many items should the cart keep?', multiSelect: false, text: dockCase === 'question-long' ? true : undefined,
        options: Array.from({ length: dockCase === 'question-long' ? 6 : 2 }, (_, index) => ({ id: String(index + 1), label: `Keep ${index + 1}` })),
      }] } : dockCase === 'access' ? { ...base, type: 'permission', summary: 'Allow access to status.example.com?',
        networkAccess: { host: 'status.example.com' }, network: ['status.example.com'], options: once,
      } : { ...base, type: 'fileChange', changes: paths.map(path => ({
        path, diff: [`@@ -1,0 +1,${lines} @@`, ...Array.from({ length: lines }, (_, index) => `+return ${index + 1}`)].join('\n'),
        kind: { type: 'update' },
      })), options: [once[0]!, { id: 'session', label: 'Yes, allow all edits during this session', intent: 'approveAlways' }, once[1]!],
      }
      const initial = ['Check the empty cart', 'Add a quantity test', 'Run checkout tests'].map((text, index) => ({
        id: `queued-${index}`, input: [{ type: 'text' as const, text }], state: 'queued' as const, queuedAt: index + 1,
      }))
      Object.assign(snapshot, {
        workbench: workRailOpen(snapshot.workbench) ? toggleWorkRail(snapshot.workbench) : snapshot.workbench,
        sessions: new Map(snapshot.sessions).set(key, { ...session, goal: withBars ? { objective: 'Check the cart before publishing the storefront update', status: 'active', tokensUsed: 5_000, tokenBudget: 20_000, timeUsedSeconds: 600 } : null,
          status: { type: 'active' as const }, turns: [...session.turns, turn] }),
        queues: new Map(snapshot.queues).set(key, { status: 'waiting', messages: dockCase === 'edit' && !query.has('frame-no-queue') || withBars ? initial : [] }),
        approvals: query.has('frame-approval-arrival') ? [] : [{ key, approval }],
      })
      const emit = (event: import('@harnessdesk/protocol').AgentEvent) => {
        const transport = next.transport as unknown as { handlers: { onEvent(runtime: RuntimeId, event: import('@harnessdesk/protocol').AgentEvent): void } }
        transport.handlers.onEvent(session.runtime, event)
      }
      const request = next.transport.request
      let sequence = initial.length
      next.transport.request = (async (method, params, options) => {
        if (method === 'turn/queue' || method === 'turn/queue/update' || method === 'turn/queue/move' || method === 'turn/queue/cancel') {
          const messages = [...(next.getSnapshot().queues.get(key)?.messages ?? [])]
          let queuedId: string | null = null
          if (method === 'turn/queue') {
            const { input } = params as HostParams<'turn/queue'>
            queuedId = `queued-${sequence++}`
            messages.push({ id: queuedId, input, state: 'queued', queuedAt: Date.now() })
          } else {
            const { id } = params as HostParams<'turn/queue/update' | 'turn/queue/move' | 'turn/queue/cancel'>
            const at = messages.findIndex(row => row.id === id)
            const row = messages[at]
            if (row && method === 'turn/queue/update') messages[at] = { ...row, input: (params as HostParams<'turn/queue/update'>).input }
            else if (row) {
              messages.splice(at, 1)
              if (method === 'turn/queue/move') messages.splice((params as HostParams<'turn/queue/move'>).to, 0, row)
            }
          }
          emit({ type: 'session/queue', sessionId: session.id, queue: { messages, status: 'waiting' } })
          return method === 'turn/queue' ? { queuedId, sent: false } : null
        }
        if (method === 'turn/interrupt') {
          emit({ type: 'turn/completed', sessionId: session.id, turn: { ...turn, status: 'interrupted' } })
          emit({ type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
          return null
        }
        return request(method, params, options)
      }) as typeof request
      if (query.has('frame-approval-arrival')) {
        window.addEventListener('preview:request-edit', () => emit({ type: 'approval/requested', approval }), { once: true })
      }
    }
    if (destination === 'conversation' && session && query.get('frame-fix5-live-title') === '1') {
      const task = 'List the storefront files and tell me where the product cards are implemented.'
      const live = {
        ...session,
        title: null,
        preview: null,
        turns: [{
          id: turnId('frame-fix5-live-title'),
          status: 'completed' as const,
          items: [{ id: itemId('frame-fix5-live-title'), type: 'userMessage' as const, content: [{ type: 'text' as const, text: task }] }],
        }],
      }
      // An index row that has not caught up carries no title yet; an indexed title
      // would win over the live one, so a placeholder here is not a real state.
      const stale = { ...live, title: null, preview: null }
      Object.assign(snapshot, {
        sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, live),
        history: [stale],
        historyIdentity: [stale],
      })
    }
    if (destination === 'conversation' && session && query.get('frame-fix5-missing-runtime') === '1') {
      const runtime = runtimeId('synthetic-missing-runtime')
      const key = sessionKey(runtime, session.id)
      const installed = query.get('frame-installed') === '1'
      const info = previewRuntime(runtime, 'Demo Agent')
      next.agentCatalog = async () => [{ key: runtime, name: info.presentation.name, available: installed,
        registered: next.getSnapshot().runtimes.some(entry => entry.id === runtime),
        requires: { command: 'demo', found: installed } }]
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'acp/register' && installed) {
          const events = next.transport as unknown as { handlers: import('../lib/transport').TransportEvents }
          events.handlers.onNotification({ method: 'runtime/added', params: { info } })
          return { runtime, info }
        }
        if (method === 'session/opened') return null
        return request(method, params as never)
      }) as typeof next.transport.request
      const saved = {
        ...session,
        runtime,
        title: 'Judge the storefront layout',
        goal: null,
        cwd: '/work/storefront',
        status: { type: 'idle' as const },
        createdAt: 1,
        updatedAt: 2,
        turns: installed ? [{ id: turnId('review'), status: 'completed' as const, items: [
          { id: itemId('reply'), type: 'assistantMessage' as const, text: 'The storefront fits on a small screen.' },
        ] }] : [],
        itemsLoaded: installed,
      }
      const summary = { ...saved, status: { type: 'notLoaded' as const } }
      Object.assign(snapshot, {
        sessions: new Map([[key, saved]]),
        history: [summary],
        historyIdentity: [summary],
        activeSessionKey: key,
      })
      showing(next, { kind: 'conversation', session: key }, key)
    }
    if (destination === 'conversation' && session && query.get('frame-fix8-kept') === '1') {
      const kept = { ...session, title: 'Kept conversation', itemsLoaded: true, deskCopy: true,
        turns: [{ id: turnId('kept-turn'), status: 'completed' as const, items: [
          { id: itemId('kept-message'), type: 'assistantMessage' as const, text: 'First kept message' },
        ] }] }
      Object.assign(snapshot, { sessions: new Map([[PREVIEW_SESSION_KEY, { ...kept, turns: [], itemsLoaded: false }]]),
        teams: new Map(), goals: new Map(), workspaces: [],
        healthByRuntime: { ...snapshot.healthByRuntime, [session.runtime]: {
          state: 'unavailable' as const, reason: 'unreadable' as const, message: 'The agent failed its version check.',
          remediation: 'Choose a working installation in Settings.',
        } }, history: [{ ...kept, status: { type: 'notLoaded' as const } }], historyIdentity: [{ ...kept, status: { type: 'notLoaded' as const } }],
      })
      // Keep the supplied history stable when the sidebar mounts its empty filter.
      next.searchHistory = async () => {}
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'session/read') return kept
        if (method === 'session/resume') throw new Error('The agent failed its version check.')
        return request(method, params as never)
      }) as typeof next.transport.request
    }
    if (destination === 'conversation' && session && query.get('frame-fix6-runtime-unavailable') === '1') {
      const message = 'A runtime was found at /work/fixture/bin/agent, but did not report its version.'
      const unavailable = {
        ...session,
        title: 'Review the fixture changes',
        createdAt: 1,
        updatedAt: 2,
        status: { type: 'idle' as const },
        turns: [],
        itemsLoaded: true,
      }
      Object.assign(snapshot, {
        theme: query.get('theme') === 'dark' ? 'dark' : 'light',
        activeRuntime: session.runtime,
        activeSessionKey: PREVIEW_SESSION_KEY,
        sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, unavailable),
        healthByRuntime: {
          ...snapshot.healthByRuntime,
          [session.runtime]: { state: 'unavailable' as const, reason: 'unreadable' as const, message },
        },
      })
      showing(next, { kind: 'conversation', session: PREVIEW_SESSION_KEY }, PREVIEW_SESSION_KEY)
    }
    if (destination === 'conversation' && session && query.get('frame-overflow') === '1') {
      const longToken = 'x'.repeat(600)
      const items: AgentItem[] = [
        { id: itemId('frame-overflow-user'), type: 'userMessage', content: [{ type: 'text', text: longToken }] },
        { id: itemId('frame-overflow-answer'), type: 'assistantMessage', text: longToken, phase: 'final' },
        { id: itemId('frame-overflow-heading'), type: 'assistantMessage', text: `# ${longToken}`, phase: 'final' },
        { id: itemId('frame-overflow-notice'), type: 'notice', text: longToken },
        { id: itemId('frame-overflow-tool'), type: 'toolCall', tool: 'read', source: { kind: 'builtin' }, status: 'completed',
          args: { value: longToken }, result: [{ type: 'text', text: longToken }] },
      ]
      Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, {
        ...session,
        turns: [...session.turns, { id: turnId('frame-overflow'), status: 'completed', items }],
      }) })
    }
    if (destination === 'navigation' && session) Object.assign(snapshot,{sessions:new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY,{...session,turns:Array.from({length:30},(_,index)=>({...session.turns[0]!,id:turnId(`retained-turn-${index}`),items:session.turns[0]!.items.map((item,at)=>({...item,id:itemId(`retained-item-${index}-${at}`)}))}))})})
    if (destination === 'conversation' && session && ['active', 'complete', 'cleared', 'asked'].includes(detailsCase ?? '')) {
      const plan = [
        { step: 'Review the checkout and the recorded changes', status: 'completed' as const },
        { step: 'Check the long account-recovery path and retry behavior', status: detailsCase === 'complete' ? 'completed' as const : 'inProgress' as const },
        { step: 'Report the evidence and the remaining limitations', status: detailsCase === 'complete' ? 'completed' as const : 'pending' as const },
      ]
      const active = detailsCase === 'active'
      const turns: Turn[] = [...session.turns, {
        id: turnId('frame-plan'), status: active ? 'inProgress' : 'completed', plan,
        diff: active ? [
          'diff --git a/src/checkout.ts b/src/checkout.ts', '@@ -1 +1,2 @@', '-startOrder()', '+const order = currentOrder()', '+retry(order)',
          'diff --git a/test/checkout.ts b/test/checkout.ts', '@@ -0,0 +1 @@', '+checkRetry()',
        ].join('\n') : null,
        items: [{
          id: itemId('frame-subagents'), type: 'subagent', action: 'spawn', status: 'completed',
          prompt: 'Check the recovery path against the recorded changes.',
          members: [
            { sessionId: 'frame-review', nickname: 'Recovery reviewer', role: 'Review', state: active ? 'running' : 'completed', openable: false },
            { sessionId: 'frame-checkout', nickname: 'Checkout reviewer', state: 'completed', openable: false },
            { sessionId: 'frame-tests', nickname: 'Test reviewer', state: 'completed', openable: false },
          ],
        }],
      }]
      if (detailsCase === 'cleared') turns.push({ id: turnId('frame-plan-cleared'), status: 'completed', plan: [], items: [] })
      const tokens = { totalTokens: 96000, inputTokens: 94000, outputTokens: 2000, cachedInputTokens: 0, reasoningOutputTokens: 0 }
      Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, {
        ...session, turns,
        ...(active ? { status: { type: 'active' }, usage: { total: tokens, last: tokens, contextUsed: 96000, contextWindow: 128000 } } : {}),
        ...(detailsCase === 'asked' ? { settings: { ...session.settings, cwd: session.cwd, model: session.settings?.model ?? 'model-a', ceiling: { level: 'read', hold: 'asked' } } } : {}),
      }) })
    }
    // A Side by side attempt: its folder and its branch are both a lane's own id, longer than a rail is wide.
    if (destination === 'conversation' && session && query.get('frame-lane') === '1') {
      const lane = 'lane-6f0d2c1e-93b7-4a58-b1c4-2e7d9a5f3c08'
      const cwd = `/work/storefront/.worktrees/${lane}`
      Object.assign(snapshot, {
        sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, { ...session, cwd, git: { branch: lane } }),
        history: snapshot.history.map(one => one.id === session.id && one.runtime === session.runtime ? { ...one, cwd, repo: { root: '/work/storefront', worktree: true } } : one),
        worktrees: [{ ...gitWorktrees()[1]!, path: cwd, branch: lane, locked: null }],
      })
    }
    if (destination === 'conversation' && session && query.get('frame-failed-test') === '1') {
      const output = ['✖ compares the title', 'ℹ tests 1', 'ℹ fail 1', '', '✖ failing tests:', '',
        'AssertionError: expected two, received one', ...Array.from({ length: 40 }, (_, at) => `    at test case ${at + 1}`)].join('\n')
      Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, {
        ...session, turns: [...session.turns, {
          id: turnId('frame-failed-test'), status: 'completed' as const,
          items: [{ id: itemId('frame-test-command'), type: 'command', command: 'node --test', cwd: session.cwd,
            origin: 'agent', actions: [], status: 'failed', exitCode: 1, output }],
        }],
      }) })
    }
    if (query.get('frame-composer-turn') === '1' && session) {
      Object.assign(snapshot, { runtimes: snapshot.runtimes.map(runtime => runtime.id === session.runtime
        ? { ...runtime, capabilities: { ...runtime.capabilities, steer: true } }
        : runtime) })
    }
    if (destination === 'conversation' && session && query.get('frame-browser-attachments') === '1') {
      Object.assign(snapshot, { runtimes: snapshot.runtimes.map(runtime => runtime.id === session.runtime
        ? { ...runtime, capabilities: { ...runtime.capabilities, imageInput: true } }
        : runtime) })
    }
    if (destination === 'conversation' && session && query.get('frame-browser-driving') === '1') {
      const driverName = query.get('frame-browser-driver')
      Object.assign(snapshot, { runtimes: snapshot.runtimes.map(runtime => runtime.id === session.runtime
        ? { ...runtime, capabilities: { ...runtime.capabilities, pluginTools: true },
          presentation: { ...runtime.presentation, name: driverName ?? runtime.presentation.name } }
        : runtime),
        sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, {
        ...session, status: { type: 'active' as const }, turns: [...session.turns, {
          id: turnId('frame-browser-turn'), status: 'inProgress' as const,
          items: [{ id: itemId('frame-browser-call'), type: 'toolCall' as const, tool: 'browser_click',
            source: { kind: 'builtin' as const }, status: 'inProgress' as const, args: { selector: 'Checkout' } }],
        }],
      }) })
    }
    // Browser work: a finished stretch as its one card (frame-browser-stretch=1), and the browser's
    // questions to the person — a new site as an approval card, a hand-off as the pane's bar where
    // the app draws the page, and as an ordinary card where it does not, as here; and full
    // developer access to the conversation's browser (frame-browser-ask=site|browser|resize|handoff).
    if (destination === 'conversation' && session && query.get('frame-browser-stretch') === '1') {
      const current = snapshot.sessions.get(PREVIEW_SESSION_KEY) ?? session
      Object.assign(snapshot, { sessions: new Map(snapshot.sessions).set(PREVIEW_SESSION_KEY, { ...current, turns: [...current.turns, browserStretchTurn()] }) })
    }
    const browserAsk = query.get('frame-browser-ask')
    if (destination === 'conversation' && session && (browserAsk === 'signIn' || browserAsk === 'site' || browserAsk === 'browser' || browserAsk === 'resize' || browserAsk === 'handoff')) {
      const agent = snapshot.runtimes.find((entry) => entry.id === snapshot.activeRuntime)?.presentation.name ?? 'The agent'
      Object.assign(snapshot, { approvals: [browserQuestion(PREVIEW_SESSION_KEY, session, browserAsk, agent)] })
    }
    if (destination === 'conversation' && query.get('frame-fix8-filter') === '1') {
      const runtime = snapshot.activeRuntime!
      const history = ['Lead', 'Review'].map((title, index) => ({ id: `filter-${index}`, runtime, title, preview: null,
        cwd: `/work/storefront/.worktrees/${title.toLowerCase()}`, repo: { root: '/work/storefront', worktree: true },
        status: { type: 'notLoaded' as const }, createdAt: 1, updatedAt: 2 }))
      const request = next.transport.request.bind(next.transport)
      next.transport.request = (async (method, params) => {
        if (method === 'session/index') return { data: history, nextCursor: null }
        if (method === 'session/search') return { data: [], nextCursor: null }
        return request(method, params as never)
      }) as typeof next.transport.request
      Object.assign(snapshot, { sessions: new Map(), teams: new Map(), goals: new Map(),
        workspace: { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 }, workspaces: [] })
      void next.loadHistory({ reset: true })
    }
    const tool = query.get('frame-tool'), path = query.get('frame-tool-path')
    if (tool === 'file' && path) next.openFile(path)
    else if (tool === 'preview' && path) next.openPreview(path)
    else if (tool === 'git') next.openGitHistory()
    else if (tool === 'tasks' || tool === 'trajectory' || tool === 'agents' || tool === 'activity' || tool === 'changes') next.openDetailsTab(tool)
    if (tool === 'plugin' || tool === 'plugin-unavailable') {
      const contribution: UiContribution = {
        id: contributionId('frame.plugin'), owner: pluginInstanceId('frame-fixture'), revision: 1, scope: GLOBAL_SCOPE,
        kind: 'ui', slot: 'details.tab', label: 'Recorded work', order: 0, component: 'hd.panel',
        mounts: tool === 'plugin' ? ['right'] : ['bottom'],
        // `frame-plugin-blocks=1` adds one of every block kind, so a rail card's
        // edge is measured against the whole vocabulary (tool-section-inset.spec.ts).
        data: { title: 'Recorded work', blocks: [{ type: 'markdown', text: 'Synthetic work facts · 長い記録' }, ...(query.get('frame-plugin-blocks') === '1' ? EVERY_PANEL_BLOCK : [])] },
      }
      Object.assign(next.getSnapshot(), { contributions: [contribution] })
      next.showViewIn('right', { kind: 'plugin', contribution: contribution.id, label: contribution.label, mounts: contribution.mounts! })
    }
    if (query.get('frame-terminal') === '1') void next.openTerminal()
    // Many chats, most in worktrees named by an id (frame-names=draft|chat|list).
    const names = query.get('frame-names')
    if (names) installNamesFixture(next, names)
    // The page's App reads its theme from this store, not the outer one: a
    // `?theme=` that only reached the outer store left a destination on
    // "system", which a capture's emulated scheme answered and an embedded
    // review window, on a light desktop, did not.
    if (requestedTheme === 'light' || requestedTheme === 'dark') next.setTheme(requestedTheme)
    // The same holds for `?surface=`: Appearance and any later `useTheme()`
    // inside the page read this store's surface.
    if (requestedSurface === 'cards' || requestedSurface === 'sheet') next.setSurface(requestedSurface)
    return next
  }, [destination, location.search])
  useEffect(() => {
    // Seed the real store's private history page before a capture can observe
    // the sidebar's debounced empty search restoring that page.
    const ready = store.loadHistory({ reset: true })
    const api={ready, setLook: (look: 'desk' | 'studio') => store.setLook(look), editorState: () => store.getSnapshot().editorState, changeEditorDisk: (kind?: 'delete') => kind === 'delete' ? editorModeFixture(store)?.deleteOnDisk() : editorModeFixture(store)?.changeOnDisk(), resizeLeft:(width:number)=>store.resizePanel('sidebar',width), finishStoppedTurn: () => {
      const snapshot = store.getSnapshot(), goal = snapshot.goals.get('overview-team')
      const member = goal?.pastMembers?.[0]
      if (!member || new URLSearchParams(location.search).get('frame-fix10-stop') !== '1') return
      const key = sessionKey(member.session.runtime, member.session.sessionId), session = snapshot.sessions.get(key)!
      const events = store.transport as unknown as { handlers: { onEvent(runtime: RuntimeId, event: import('@harnessdesk/protocol').AgentEvent): void } }
      events.handlers.onEvent(session.runtime, { type: 'turn/completed', sessionId: session.id,
        turn: { ...session.turns.at(-1)!, status: 'interrupted', completedAt: Date.now() } })
      events.handlers.onEvent(session.runtime, { type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
    }}
    const finishComposerTurn = (): void => {
      if (new URLSearchParams(location.search).get('frame-composer-turn') !== '1') return
      const session = store.getSnapshot().sessions.get(PREVIEW_SESSION_KEY)
      const turn = session?.turns.at(-1)
      if (!session || !turn) return
      const events = store.transport as unknown as { handlers: { onEvent(runtime: RuntimeId, event: import('@harnessdesk/protocol').AgentEvent): void } }
      events.handlers.onEvent(session.runtime, { type: 'turn/completed', sessionId: session.id,
        turn: { ...turn, status: 'completed', completedAt: Date.now() } })
      events.handlers.onEvent(session.runtime, { type: 'session/status', sessionId: session.id, status: { type: 'idle' } })
    }
    Object.assign(window, { __hdFrameWall: { ...api, finishComposerTurn } })
    return()=>{delete(window as Window & {__hdFrameWall?:typeof api}).__hdFrameWall}
  },[store])
  useEffect(() => {
    const onConnection = (event: Event) => {
      const status: unknown = (event as CustomEvent).detail
      if (status === 'open' || status === 'connecting' || status === 'reconnecting' || status === 'closed') setFrameConnection(store,status)
    }
    window.addEventListener('harnessdesk:preview-connection', onConnection)
    return () => { window.removeEventListener('harnessdesk:preview-connection', onConnection) }
  }, [store,destination])
  if (requested === 'topbar') return <TopBarProbe />
  return <StoreProvider store={store}>
    <div data-frame-id="frame-wall" data-destination={destination} className="h-screen min-h-0 overflow-hidden bg-background"><App/><AccountNamingFrame/><LibraryWriteToastFixture shape={new URLSearchParams(location.search).get('frame-write-toast')} /><PopupWall/><EditorModeSelection/></div>
  </StoreProvider>
}

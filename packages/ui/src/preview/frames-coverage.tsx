import { RetainedComponentsCoverage } from './coverage-retained-components'
import { LibraryChangesFixture } from './library-destination-fixture'
import { ComposerShell, ComposerText, Notice, NoticeHost, Input, Text, ToolSection } from '../design'
import { libraryNoticeResults } from './notice-fixture'
import { SettingsPreviewScope } from './settings-pages'
import { MessageActions } from '../components/MessageActions'
import { TopBarProvider } from '../panels/top-bar'
import { ShellHostsProvider, ShellOutlets } from '../panels/shell-hosts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { NO_LIMITS, runtimeId, type FlowPreview, type GrantView, type RuntimeInfo, type Session, type UsageReport } from '@harnessdesk/protocol'

import { AccessFold } from '../components/AccessFold'
import { AgentPageSections, FieldEditDialog, PreferFieldDialog } from '../components/AgentFields'
import { HandoffSheet, ModeControl, MoreControl, PermissionControl } from '../components/ComposerControls'
import { ContextReferencePicker } from '../components/ContextReferencePicker'
import { FlowStart } from '../components/FlowStart'
import { TroubleNote } from '../components/GitAskAgent'
import { ConfirmDialog, KeepCommitsDialog } from '../components/GitDialogs'
import { RefreshHeldDialog } from '../components/RefreshHeldDialog'
import { AddWorktreeDialog } from '../components/GitWorktrees'
import { SessionBranchesDialog } from '../components/SessionBranches'
import { AdjacentTranscript } from '../components/AdjacentTranscript'
import { PlanSteps, StepNameScope } from '../components/Items'
import { ImportDialog, LibraryFlows, PlanDialog, ResolveDialog } from '../components/LibraryActions'
import { Notices, NoticeStripOutlet, SidebarNotices } from '../components/Notices'
import { Publication } from '../components/Publication'
import { Deliverables, JobsBar } from '../components/SessionBars'
import { AddAgents, PlanSection, UsageMeter, UsageSection } from '../components/SettingsAgents'
import { AsleepAlert, Card, Runway } from '../components/usage/shared'
import { UncommittedFiles, WorktreeProblem } from '../components/WorktreeAlerts'
import { Boundary } from './boundary'
import { SessionWorktreesCoverage } from './frames-session-worktrees'
import { Dial, Frame } from './main'
import { libraryColumnsFor, LIBRARY, PREVIEW_AGENTS, PREVIEW_ROOM, PREVIEW_SESSION_KEY, previewPrimaryRuntime, previewStore, store } from './harness'
import { PREVIEW_ROOT, previewUsage } from './sidebar-fixture'
import { GEMINI_UNTRUSTED_PREVIEW, REVIEWER_REASONS_PREVIEW } from './flow-fixture'
import { ShellProvider } from '../panels/views'
import { StoreProvider, PaneProvider } from '../state/context'
import type { AppStore } from '../state/store'
import type { LayoutNode } from '../state/layout'
import { dockViews, emptyWorkbench, fixedSubject, normalizeFixedWorkbench } from '../state/workbench'
import { Workbench } from '../panels/Workbench'
import { BrowserHandoffBar } from '../components/BrowserPane'
import { BrowserStretch } from '../components/BrowserStretch'
import { browserQuestion, browserStretchTurn } from './browser-work-fixture'

const COLUMNS = libraryColumnsFor(LIBRARY.runtimes)
const base = store.getSnapshot()
const active = base.sessions.get(PREVIEW_SESSION_KEY)!
const coverageStore = previewStore({
  ...base,
  status: 'reconnecting',
  goalMigrationPending: true,
  notices: [{ id: 'coverage-toast', level: 'warning', message: 'Preview notice fixture', action: null }] as never,
  sessions: new Map([[PREVIEW_SESSION_KEY, {
    ...active,
    turns: [...active.turns, { status: 'inProgress', items: [{ id: 'coverage-command', type: 'command', status: 'inProgress', command: 'pnpm verify', startedAt: Date.now() - 12_000, actions: [] }] }],
  } as never]]),
})
// An agent's own permission request holding a command: the strip says it waits.
const waitingStore = previewStore({
  ...base,
  sessions: new Map([[PREVIEW_SESSION_KEY, {
    ...active,
    turns: [...active.turns, { status: 'inProgress', items: [{ id: 'coverage-held', type: 'command', status: 'inProgress', command: 'curl -s https://example.com', startedAt: Date.now() - 8_000, actions: [] }] }],
  } as never]]),
  approvals: [{ key: PREVIEW_SESSION_KEY, approval: { id: 'coverage-held-approval', sessionId: active.id, itemId: 'coverage-held', requestedAt: Date.now(), type: 'permission', summary: 'curl -s https://example.com', options: [] } }] as never,
})
// A pressed refresh met work that may never say it is over.
const restartHeldStore = previewStore({ ...base, refreshHeld: { runtime: base.activeRuntime, reason: 'A command it left running still works.' } } as never)
// An agent that handed the browser to the person: the pane carries the bar.
const handoffStore = previewStore({
  ...base,
  approvals: [browserQuestion(PREVIEW_SESSION_KEY, active, 'handoff', base.runtimes.find((entry) => entry.id === base.activeRuntime)?.presentation.name ?? 'The agent')],
})
// The pane draws the bar only over an in-app page, which the preview has
// none of, so the bar is drawn here on its own.
const handoffEntry = handoffStore.getSnapshot().approvals[0]!
const browserStretchItems = browserStretchTurn().items.filter((item) => item.type !== 'userMessage')
/**
 * The Access fold as the details panel keeps it, in four of the states a conversation can be in: limits the agent is proved to hold,
 * limits only asked of it, a seat's, which a person is shown and may not change, and none at all, which a person may turn on. The
 * folders it lists are the host's own, in the view, as the desk gives them. What turning a folder off does is the runtime's own
 * sentence (`grantControls`), as it is on the desk, so the fold never names a runtime.
 */
const accessRuntime = {
  ...previewPrimaryRuntime(),
  grantControls: { write: {
    settings: [],
    how: 'Workspace sandbox limited to these folders; anything past it asks you',
    includesCwd: true,
    folderOff: 'Turning this off removes this folder for this agent.',
  } },
} as RuntimeInfo
const accessGrant = { ...NO_LIMITS, write: [active.cwd], delegate: [runtimeId('claude')] }
const accessViews: readonly (readonly [string, GrantView])[] = [
  ['Limits held', { grant: accessGrant, source: 'person', editable: true, folders: [active.cwd], pending: false,
    dims: { write: { hold: 'held', how: 'Workspace sandbox limited to these folders; anything past it asks you', why: null, temporary: true } } }],
  ['Limits only asked', { grant: accessGrant, source: 'person', editable: true, folders: [active.cwd], pending: false,
    dims: { write: { hold: 'asked', how: null, why: 'A permission profile is active, and this agent does not report which folders it may change under one.' } } }],
  ['A seat\'s limits', { grant: accessGrant, source: 'seat', editable: false, pending: false, dims: {} }],
  // Last, so a seat's stays the third fold the spec reads.
  ['No extra limits', { grant: null, source: 'none', editable: true, folders: [active.cwd], pending: false, dims: {} }],
]
const accessSession = (view: GrantView): Session => ({
  ...active,
  settings: { ...active.settings, cwd: active.cwd, model: active.settings?.model ?? 'model-a', grant: view },
})
const noticeBase = store.getSnapshot()
const noticeWorkbench = (() => {
  const workbench = emptyWorkbench()
  return {
    ...workbench,
    main: {
      root: { kind: 'pane' as const, id: 'notice-pane', view: { kind: 'conversation' as const, session: PREVIEW_SESSION_KEY } },
      focused: 'notice-pane',
      expanded: null,
    },
    right: {
      ...workbench.right,
      root: {
        kind: 'stack' as const,
        id: 'notice-overlay',
        views: [{ id: 'notice-overlay-view', view: { kind: 'activity' as const } }],
        active: 'notice-overlay-view',
      },
    },
  }
})()
// A spent window still uses the generic fallback on a board or hidden composer.
// Forecasts are covered separately: they only draw on a composer or Dashboard.
const noticeQuota: UsageReport = {
  runtime: runtimeId('codex'),
  account: null,
  plan: null,
  lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: Date.now() + 3.5 * 24 * 60 * 60_000, usageKnown: true }],
  credits: null,
  spend: null,
  reached: null,
  source: { kind: 'api', label: 'from the preview fixture' },
  fetchedAt: Date.now(),
  staleAfterMs: 60_000,
  error: null,
}
const noticeLayoutStore = (id: string, options: {
  readonly view?: Extract<LayoutNode, { kind: 'pane' }>['view']
  readonly narrow?: boolean
  readonly zoom?: 'sidebar' | 'right' | 'bottom' | null
  readonly split?: boolean
  readonly splitBoardFocus?: boolean
  readonly folderGone?: boolean
  readonly stripSurface?: boolean
  readonly pendingRoomApproval?: boolean
  readonly narrowRoom?: boolean
} = {}) => {
  const paneId = `${id}-pane`
  const view = options.view ?? { kind: 'conversation' as const, session: PREVIEW_SESSION_KEY }
  const second = options.split ? {
    kind: 'pane' as const,
    id: `${id}-other`,
    view: options.splitBoardFocus ? { kind: 'activity' as const } : { kind: 'conversation' as const, session: PREVIEW_SESSION_KEY },
  } : null
  const root = second ? {
    kind: 'split' as const, id: `${id}-split`, direction: 'row' as const, ratio: 0.5,
        first: { kind: 'pane' as const, id: paneId, view }, second,
  } : { kind: 'pane' as const, id: paneId, view }
  const legacyWorkbench = {
    ...noticeWorkbench,
    main: { root, focused: second ? second.id : paneId, expanded: null },
    ...(options.zoom === 'sidebar' ? {
      sidebar: {
        ...noticeWorkbench.sidebar,
        root: { kind: 'stack' as const, id: `${id}-sidebar`, views: [{ id: `${id}-sidebar-view`, view: { kind: 'activity' as const } }], active: `${id}-sidebar-view` },
      },
    } : {}),
    ...(options.zoom === 'right' ? { zoom: { area: 'right' as const, scope: 'window' as const } } : {}),
    ...(options.zoom === 'sidebar' ? { zoom: { area: 'sidebar' as const, scope: 'window' as const } } : {}),
  }
  // Legacy saved docks enter through the production fixed-frame migration;
  // retired zoom and sidebar docks cannot create a second notice host.
  const subject = fixedSubject(legacyWorkbench.main)
  const focused = second ?? { kind: 'pane' as const, id: paneId, view }
  const workbench = subject ? {
    ...legacyWorkbench,
    frameTools: { [subject]: { tool: 'activity' as const, mode: 'activity', open: true } },
    toolOwners: Object.fromEntries(dockViews(legacyWorkbench.right).map(one => [one.id, subject])),
    frameSubjects: { [subject]: { paneId: focused.id, view: focused.view } },
  } : legacyWorkbench
  const active = noticeBase.sessions.get(PREVIEW_SESSION_KEY)!
  const approvalKey = noticeBase.teams.get(PREVIEW_ROOM)?.members[0] ?? PREVIEW_SESSION_KEY
  const result = previewStore({
    ...noticeBase,
    status: options.stripSurface ? 'reconnecting' : 'open',
    activeRuntime: runtimeId('codex'),
    activeSessionKey: PREVIEW_SESSION_KEY,
    account: null,
    accountsByRuntime: {},
    agentNotices: [],
    preferencesLoaded: true,
    noticePolicy: { muted: [], records: {}, seen: [], surfaces: {}, kept: [] },
    narrowWindow: options.narrow ?? false,
    usage: [noticeQuota],
    workbench: normalizeFixedWorkbench(workbench).workbench,
    ...(options.pendingRoomApproval ? { approvals: [{ key: approvalKey, approval: { id: 'preview-room-approval', type: 'command', kind: 'shell', command: 'pnpm test', cwd: PREVIEW_ROOT } }] as never } : {}),
    layout: { ...noticeBase.layout, root, focused: second ? second.id : paneId, expanded: null },
    sessions: new Map([[PREVIEW_SESSION_KEY, active]]),
    ...(options.folderGone ? { foldersGone: new Map([[active.cwd, 'The preview folder is unavailable.']]) } : {}),
  } as never)
  // Below the fixed fold, the right tool floats beside the visible composer.
  if (options.narrow) result.setWindowWidth(679)
  return result
}

const NoticeLayoutFrame = ({ id, title, options }: { readonly id: string; readonly title: string; readonly options?: Parameters<typeof noticeLayoutStore>[1] }) => {
  const store = useMemo(() => noticeLayoutStore(id, options), [id, options])
  const viewport = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = viewport.current
    if (!element || !options?.split) return
    // Split previews must fold the rail against their embedded viewport.
    const measure = () => store.setWindowSize(element.clientWidth, element.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [store, options?.split])
  return <Frame id={id} title={title}>
    <div
      ref={viewport}
      data-testid="notice-layout-canvas"
      className="h-[620px] min-w-0 overflow-hidden border"
      style={options?.narrowRoom ? { width: '900px' } : undefined}
    >
      <StoreProvider store={store}>
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <TopBarProvider><ShellHostsProvider><Workbench sidebar={<div className="p-2">Preview sidebar</div>} /><ShellOutlets activeOwner={null} /></ShellHostsProvider></TopBarProvider>
        </ShellProvider>
      </StoreProvider>
    </div>
  </Frame>
}
const DIALOGS = ['off', 'edit agent', 'prefer agent', 'handoff', 'confirm', 'worktree', 'session branches', 'issue picker', 'import', 'resolve', 'plan', 'library flow', 'add agents', 'keep commits', 'restart held'] as const
type Dialog = (typeof DIALOGS)[number]

const issueReferences = async (query: string) => [
  { ref: 'https://github.com/acme/widgets/issues/42', title: '#42 Preserve the draft when changing folders', detail: 'Issue' },
  { ref: 'https://github.com/acme/widgets/pull/37', title: '#37 Show review progress in the conversation', detail: 'Pull request' },
  { ref: 'https://github.com/acme/widgets/issues/24', title: '#24 Keep the active row visible during search', detail: 'Issue' },
].filter(row => row.title.toLowerCase().includes(query.toLowerCase()))

const IssuePickerCoverage = () => {
  const [open, setOpen] = useState(true)
  const [picked, setPicked] = useState<{ ref: string; title?: string }>()
  const message = useRef<HTMLTextAreaElement>(null)
  return <>
    <ComposerShell>
      {picked && <output aria-label="Attached reference">
        <Text>{picked.title}</Text>
        <Text>{picked.ref}</Text>
      </output>}
      <ComposerText ref={message} aria-label="Message" rows={1} />
    </ComposerShell>
    {open && <ContextReferencePicker
      label="Issue or pull request"
      placeholder="Search by title, or enter a URL or #123"
      emptyLabel="No open issues or pull requests."
      suggest={issueReferences}
      returnFocus={() => message.current}
      onPick={(ref, title) => {
        setPicked({ ref, title })
        setOpen(false)
      }}
      onClose={() => setOpen(false)}
    />}
  </>
}


const flowSceneStore = (preview: FlowPreview): AppStore => new Proxy(store, {
  get(target, property, receiver) {
    if (property === 'flowGeneration') return () => 0
    if (property === 'flowCatalog') return async () => [{ id: 'preview-state', origin: 'project', path: 'flow.yml', name: 'Preview flow', description: null, format: 'agents', problem: null, shadows: [] }]
    if (property === 'agentsIn') return async () => PREVIEW_AGENTS
    if (property === 'flowSource') return async () => 'version: 2\n'
    if (property === 'previewFlow') return async () => preview
    const value = Reflect.get(target, property, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  },
}) as AppStore

const SelectedFlowPreview = ({ preview }: { readonly preview: FlowPreview }) => {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const select = host.current?.querySelector<HTMLSelectElement>('select')
      if (!select || select.disabled) return
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(select, 'preview-state')
      select.dispatchEvent(new Event('change', { bubbles: true }))
      window.clearInterval(timer)
    }, 10)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <StoreProvider store={flowSceneStore(preview)}>
      <div ref={host} className="p-4"><FlowStart root={PREVIEW_ROOT} disabled={false} onChange={() => {}} /></div>
    </StoreProvider>
  )
}

/* Whole windows, each a real `Workbench`, drawn to show where a notice goes.
   Every one carries its own composer, model control and conversation rail, so
   on the default page they would multiply what the specs there look for by
   one of each — `preview.html?notice-placement` is where they live, gated the
   way `?empty` and `?side-by-side` are, and where `notice-layouts.spec.ts`
   reads them. */
export const NoticePlacementFrames = () => (
  <>
    <NoticeLayoutFrame id="coverage-notice-narrow-overlay" title="Notice placement — narrow window overlay" options={{ narrow: true }} />
    <NoticeLayoutFrame id="coverage-notice-room-board" title="Notice placement — room board without a composer" options={{ view: { kind: 'room', room: PREVIEW_ROOM } as never }} />
    <NoticeLayoutFrame id="coverage-notice-room-pending-approval" title="Notice placement — inline approval with a persistent composer" options={{ view: { kind: 'room', room: PREVIEW_ROOM } as never, pendingRoomApproval: true }} />
    <NoticeLayoutFrame id="coverage-notice-room-container-query" title="Notice placement — narrow room with a floating rail" options={{ view: { kind: 'room', room: PREVIEW_ROOM } as never, stripSurface: true, narrowRoom: true }} />
    <NoticeLayoutFrame id="coverage-notice-folder-gone" title="Notice placement — folder-gone conversation" options={{ folderGone: true }} />
    <NoticeLayoutFrame id="coverage-notice-zoomed-sidebar" title="Notice placement — zoomed sidebar" options={{ zoom: 'sidebar' }} />
    <NoticeLayoutFrame id="coverage-notice-zoomed-dock" title="Notice placement — zoomed dock" options={{ zoom: 'right' }} />
    <NoticeLayoutFrame id="coverage-notice-split-composers" title="Notice placement — split with two composers" options={{ split: true }} />
    <NoticeLayoutFrame id="coverage-notice-split-unfocused-composer" title="Notice placement — visible composer beside focused activity" options={{ split: true, splitBoardFocus: true }} />
    <NoticeLayoutFrame id="coverage-notice-composer-strip" title="Notice placement — dropped link above the composer" options={{ stripSurface: true }} />
    <NoticeLayoutFrame id="coverage-notice-pane-bar-strip" title="Notice placement — dropped link below a tool pane bar" options={{ view: { kind: 'activity' as const } as never, stripSurface: true }} />
  </>
)

/**
 * State-gated exports get a truthful fixture here rather than a file-wide
 * pass from a sibling. Dialogs begin closed and the coverage test sweeps the
 * same dial a person uses, so the ordinary preview remains a useful screen.
 */
export const CoverageFrames = () => {
  const [dialog, setDialog] = useState<Dialog>('off')
  const entry = PREVIEW_AGENTS[0]!
  const target = { kind: 'agent', origin: 'project', id: entry.id } as const
  return (
    <>
      <div className="my-4 flex flex-wrap items-center gap-3">
        <Dial label="coverage state" value={dialog} options={DIALOGS} onChange={setDialog} />
      </div>
      <Boundary>
        {dialog === 'edit agent' && <FieldEditDialog fieldKey="ceiling" target={target} digest={entry.digest ?? 'preview-agent'} initial="read" onOpenFile={() => {}} onClose={() => setDialog('off')} onSaved={() => setDialog('off')} />}
        {dialog === 'prefer agent' && <PreferFieldDialog entry={entry} target={target} digest={entry.digest ?? 'preview-agent'} initial={entry.definition?.prefer ?? []} onOpenFile={() => {}} onClose={() => setDialog('off')} onSaved={() => setDialog('off')} />}
        {dialog === 'handoff' && <HandoffSheet from="Alpha" to="Beta" onCancel={() => setDialog('off')} onConfirm={() => setDialog('off')} />}
        {dialog === 'confirm' && <ConfirmDialog title="Confirm this change" body="Review the change before continuing." confirmLabel="Continue" act={async () => null} onDone={() => setDialog('off')} />}
        {dialog === 'worktree' && <AddWorktreeDialog root={PREVIEW_ROOT} refs={null} onDone={() => setDialog('off')} />}
        {dialog === 'session branches' && <SessionBranchesDialog root={PREVIEW_ROOT} onDone={() => setDialog('off')} />}
        {dialog === 'issue picker' && <IssuePickerCoverage />}
        {dialog === 'import' && <ImportDialog library={LIBRARY as never} columns={COLUMNS} onClose={() => setDialog('off')} onPlan={() => setDialog('plan')} />}
        {dialog === 'resolve' && <ResolveDialog entry={LIBRARY.entries[0]! as never} columns={COLUMNS} onClose={() => setDialog('off')} onPlan={() => setDialog('plan')} />}
        {dialog === 'plan' && <PlanDialog title="Preview library change" intents={[]} columns={COLUMNS} cwd={PREVIEW_ROOT} onClose={() => setDialog('off')} onApplied={() => setDialog('off')} />}
        {dialog === 'library flow' && <LibraryFlows flow={{ type: 'import' }} setFlow={() => setDialog('off')} library={LIBRARY as never} columns={COLUMNS} cwd={PREVIEW_ROOT} onApplied={() => setDialog('off')} />}
        {dialog === 'add agents' && <SettingsPreviewScope><AddAgents onBack={() => setDialog('off')} onDone={() => setDialog('off')} /></SettingsPreviewScope>}
        {dialog === 'keep commits' && <KeepCommitsDialog root={PREVIEW_ROOT} left={{ count: 2, at: '3f9a1c2', leave: 'preview-leave' }} go={async () => 'Switched to main.'} onDone={() => setDialog('off')} />}
        {dialog === 'restart held' && <StoreProvider store={restartHeldStore}><RefreshHeldDialog /></StoreProvider>}
      </Boundary>
      <Frame id="coverage-field-density" title="Fields — comfortable density">
        <div data-hd-density="comfortable" className="flex flex-col gap-3 p-4">
          <Text as="h2" role="section">Field measures</Text>
          <Input aria-label="Comfortable field" defaultValue="Review the change" />
        </div>
      </Frame>
      <Frame id="coverage-adjacent-transcript" title="Conversation — read-only transcript">
        <PaneProvider scope={{ paneId: 'coverage-adjacent-transcript', view: { kind: 'conversation', session: PREVIEW_SESSION_KEY }, sessionKey: PREVIEW_SESSION_KEY }}>
          <div className="h-[540px]"><AdjacentTranscript session={active} /></div>
        </PaneProvider>
      </Frame>
      <Frame id="coverage-answer-actions" title="Answer actions">
        <PaneProvider scope={{ paneId: 'coverage-answer-actions', view: { kind: 'conversation', session: PREVIEW_SESSION_KEY }, sessionKey: PREVIEW_SESSION_KEY }}>
          <div className="p-4"><MessageActions text="A recorded placeholder answer." /></div>
        </PaneProvider>
      </Frame>
      <Frame id="coverage-agent-fields" title="Agent — editable field sections">
        <div className="p-4"><AgentPageSections entry={entry}><StepNameScope items={[]} root={PREVIEW_ROOT}><PlanSteps todos={[{ label: 'Read the Agent file', done: true }, { label: 'Preview the saved edit', done: false }] as never} /></StepNameScope></AgentPageSections></div>
      </Frame>
      <Frame id="coverage-composer-controls" title="Composer — permission, mode and more controls">
        <div className="flex items-center gap-2 p-4"><PermissionControl /><ModeControl /><MoreControl /></div>
      </Frame>
      <Frame id="coverage-access-fold" title="Details — what a conversation may change: held, only asked, a seat's, and none">
        <div data-testid="access-fold-rail" className="flex flex-col gap-3 p-4" style={{ width: 'var(--hd-info-card-width)' }}>
          {accessViews.map(([label, view]) => <ToolSection key={label} label={label}><AccessFold session={accessSession(view)} runtime={accessRuntime} /></ToolSection>)}
        </div>
      </Frame>
      <Frame id="coverage-goal-flow" title="Goal — choose a flow">
        <div className="p-4"><FlowStart root={PREVIEW_ROOT} disabled={false} onChange={() => {}} /></div>
      </Frame>
      <Frame id="coverage-flow-review-reasons" title="Flow — reviewer candidate reasons and provider warning">
        <SelectedFlowPreview preview={REVIEWER_REASONS_PREVIEW} />
      </Frame>
      <Frame id="coverage-flow-gemini-trust" title="Flow — a seat that cannot use the board in this folder">
        <SelectedFlowPreview preview={GEMINI_UNTRUSTED_PREVIEW} />
      </Frame>
      <Frame id="coverage-session-background" title="Session — background work and deliverables">
        <StoreProvider store={coverageStore}><div className="p-4"><JobsBar /><Deliverables /></div></StoreProvider>
      </Frame>
      <Frame id="coverage-browser-stretch" title="Browser — a finished stretch of calls as one card">
        <div className="p-4"><BrowserStretch items={browserStretchItems} running={false} root={PREVIEW_ROOT} register="light" /></div>
      </Frame>
      <Frame id="coverage-browser-handoff" title="Browser — the agent handed the browser to the person">
        {/* The bar alone: the pane the person drives has its own frame
            (frames-empty-browser), and a bar drawn over a separate pane reads
            to the alignment census as a header off that pane's body. */}
        <StoreProvider store={handoffStore}>
          <BrowserHandoffBar handoff={{ key: handoffEntry.key, approval: handoffEntry.approval as Extract<typeof handoffEntry.approval, { type: 'permission' }> }} />
        </StoreProvider>
      </Frame>
      <Frame id="coverage-session-held" title="Session — a command held by the agent's permission request">
        <StoreProvider store={waitingStore}><div className="p-4"><JobsBar /></div></StoreProvider>
      </Frame>
      <Frame id="coverage-row-alerts" title="Rows — usage and worktree alerts">
        <div className="p-4">
          <UsageSection limits={null} name="Preview" />
          <UsageMeter window={{ label: 'Weekly', usedPercent: 50, windowMinutes: 10_080, resetsAt: Date.now() + 3_600_000 }} />
          <PlanSection runtime={previewUsage[0]!.runtime} account={previewUsage[0]!.account!} report={previewUsage[0]} isKey />
          <Runway reports={previewUsage} now={Date.now()} accountsByRuntime={{}} accountPrefs={{}} />
          <AsleepAlert silent={{ info: { id: runtimeId('cursor'), presentation: { name: 'Gamma' } }, reason: 'Its usage file has not appeared yet.' } as never} />
          <UncommittedFiles changes={{ files: ['src/example.ts'] } as never} title="Uncommitted changes">Commit or stash these files first.</UncommittedFiles>
          <WorktreeProblem>This checkout could not be updated.</WorktreeProblem>
          <TroubleNote message="This checkout needs attention." trouble={null} onAsk={() => {}} />
        </div>
      </Frame>
      <Frame id="coverage-session-worktrees" title="Session worktrees — recreate, branches left behind, archive setting">
        <SessionWorktreesCoverage />
      </Frame>
      <Frame id="coverage-usage-history" title="Usage — an earlier unverified reading">
        <StoreProvider store={coverageStore}>
          <Card report={{ ...noticeQuota, lanes: [], reached: null, error: { message: 'Refresh failed', needsSignIn: true },
            historical: { fetchedAt: Date.now() - 3_600_000, lanes: [{ id: 'saved-1', label: 'Window 1', usedPercent: 40, windowMinutes: 300, resetsAt: null }], credits: { remaining: 42, unit: 'USD' } } }}
            info={null} now={Date.now()} onRefresh={() => {}} onStopTracking={() => {}} />
        </StoreProvider>
      </Frame>
      <Frame id="coverage-publication" title="Publication — a reviewable pull request">
        <div className="p-4"><Publication root={PREVIEW_ROOT} item={{ reference: { kind: 'pullRequest', repo: 'acme/storefront', number: 42, url: 'https://example.com/acme/storefront/pull/42', state: 'open', title: 'Keep preview coverage honest', author: 'Jane Doe', files: 2, additions: 14, deletions: 3, excerpt: 'Adds coverage fixtures.' } } as never} /></div>
      </Frame>
      <Frame id="coverage-notices" title="Notices — strip, inbox and toast">
        <StoreProvider store={coverageStore}>
          <div className="p-4 flex flex-col gap-3"><Notices /><NoticeStripOutlet host /><SidebarNotices />
            <NoticeHost size="compact">{libraryNoticeResults.map((message, index) => <Notice key={index} {...message} />)}</NoticeHost>
          </div>
        </StoreProvider>
      </Frame>
      <Frame id="coverage-library" title="Library — Changes made here">
        <div className="h-[900px]"><LibraryChangesFixture /></div>
      </Frame>
      <RetainedComponentsCoverage />
      <Frame id="coverage-panel-actions" title="Panel actions context">
        <ShellProvider actions={{ chooseProject: () => {}, signIn: () => {}, openUsage: () => {}, openRuntimes: () => {}, openAgents: () => {}, reviewImports: () => {} }}>
          <div className="p-4">Panel actions are available here.</div>
        </ShellProvider>
      </Frame>
    </>
  )
}

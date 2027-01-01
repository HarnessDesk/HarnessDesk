import { ComputerUseFrames } from './frames-computer-use'
import { McpTestFrames, McpTestPreview } from './frames-mcp-test'
import { GitGatewayFrames } from './frames-git-gateway'
import { MergeBackFrames } from './frames-merge-back'
import { WalkthroughFrames } from './frames-walkthrough'
import { ConflictViewFrames } from './frames-conflict-view'
import { PlaceQuestionFrames } from './frames-place-questions'
import { SessionWorktreeFrames } from './frames-session-worktrees'
import { LeadFrames } from './harness'
import './update-bridge'
import { HarnessDeskAccountPreview } from './harnessdesk-account-fixture'
import { Issue1675Frames } from './issue-1675-fixture'
import { ConversationDefaultsPreview } from './defaults-fixture'
import { LibraryUpdateFrames } from './frames-library-updates'
import { LibraryGithubFrames } from './frames-library-github'
import { ProjectPolishFrame } from './frames-project-polish'
import { FlowsDestinationFixture } from './flows-destination-fixture'
import { RepositoryStatesPreview } from './repository-states'
import { RepositoryMenuRepairsPreview } from './repository-menu-repairs'
import { WorkspaceRecoveryPreview } from './workspace-recovery'
import { CurrentPagePreview, PagePreview } from './page-preview'
import { DashboardDestinationFixture } from './dashboard-destination-fixture'
import { withAwaySwitches } from './away-fixture'
import { SettingsPreview as Settings, RuntimesPreview as RuntimesSection, WorkspacesPreview as WorkspacesSection } from './settings-pages'
import { FRAME } from '../design'
import { NativeServersPreview } from './native-servers'
import { TeamViewFrame } from './TeamViewFrame'
import { ConversationFrame } from './ConversationFrame'
import { SettingsNavigationProbe } from './frames-left-column'
import { LeftColumnWorkProbe } from './frames-left-column'
import { LeftColumnProbe } from './frames-left-column'
import { TeamStartFrames } from './frames-team-start'
import { RaceEntryFrames } from './frames-race-entry'
import { OptionalJudgeFrame } from './frames-optional-judge'
import { ReleaseStills } from './release-stills'
import { ReadmeRace } from './readme-race'
import { ReadmeTile } from './readme-tiles'
import { TeamFrame } from './frames-team-frame'
import { FrameWall } from './frames-frame-wall'
import { RunDockFrame } from './frames-run-dock'
import { IconFollowupsFrames } from './frames-icon-followups'
import { AppTierFrames } from './frames-app-tier'
import { PanelFiguresFrames } from './frames-panel-figures'
import { TurnPolishFrames } from './frames-turn-polish'
import { capabilityListsStore } from './capability-lists-fixture'
import { CompactPanelFrames, compactAgentsStore, compactChangesStore, shapeChangesStore } from './compact-panels-fixture'
import { quoteChangesStore } from './diff-quote-fixture'
import { TablesFamily } from '../design/explorer/tables-family'
import { NoticesFrame } from './frames-notices'
import { FaultFrames } from './frames-faults'
import { CatalogueRefusedUndo } from '../design/explorer/boards'
import { SidebarStructureExample } from './sidebar-structure-fixture'
import { SiteRunPreview } from '../../site-demo/run-demo'
import { SiteScene } from '../../site-demo/scene'
import { isSceneName } from '../../site-demo/scenes'
import { TeamRecordFrames } from './frames-team-record'
import { TeamWordsRepairPreview } from './team-words-repairs-fixture'
import { TeamsPageFrames } from './frames-teams-page'
import { CliInstallFrame } from './frames-cli-install'
import { lazy, StrictMode, Suspense, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { GUIDES_MODES, useGuides, useGuidesMode } from '../design/explorer/guides'
import { requestedSteps, runSceneSteps } from './scene-steps'

import { itemId, runtimeId, sessionId, sessionKey, turnId, type RuntimeId, type Session, type Worktree, type WorktreeChanges } from '@harnessdesk/protocol'

import { BringHome } from '../components/BringHome'
import { Conversation } from '../components/Conversation'
import { CommitProvenance, CommitSeatLabels } from '../components/CommitProvenance'
import { ProjectProvenance } from '../components/ProjectProvenance'
import { ActivityView, AgentsView, ChangesView, TrajectoryView } from '../components/Details'
import { ObservedDialog } from '../components/EvidenceChips'
import { RunCheck } from '../components/RunCheck'
import { ProjectChecks } from '../components/ProjectChecks'
import { ProjectFlows } from '../components/ProjectFlows'
import { TriggerSettings } from '../components/TriggerSettings'
import { ProjectTriggers } from '../components/ProjectTriggers'
import { TriggerArm } from '../components/TriggerArm'
import { FlowUpdate } from '../components/FlowUpdate'
import { RaceStart } from '../components/RaceStart'
import { FlowRunStatus } from '../components/FlowRunStatus'
import { RetryCheck } from '../components/RetryCheck'
import { AppearanceSection } from '../components/SettingsYou'
import { LibrarySection } from '../components/Library'
import { NewSessionChoice } from '../components/NewSessionChoice'
import { SeatSheet } from '../components/SeatSheet'
import { SaveAsAgentDialog } from '../components/SaveAsAgent'
import { type Section } from '../components/Settings'
import { type DashboardView } from '../components/Usage'
import { SignIn } from '../components/SignIn'

import { SIGN_IN_SCENES, SIGN_IN_SELECTED, accountPoolSeed, runtimesSeed, signInSeed, type SignInScene } from './signin-fixture'
import { RemoveWorktree } from './../components/RemoveWorktree'
import { CollaborationSidebar, Sidebar } from '../components/Sidebar'
import { GoalBudgetDetail } from '../components/SessionBars'
import '../design/foundation/tokens.reading.css'
import { BoardListFrames } from './frames-board-list'
import { FinishedBoardFrames } from './frames-finished-board'
import { ReviewedBoardFrames } from './frames-reviewed-board'
import { TeamBoardPane } from '../components/TeamBoardPane'
import { TeamFramePreview } from './TeamFramePreview'
import { ApprovalDialog, ApprovalReason, EmptyState, LeftColumnLayout, NativeSelect, PaneColumn, ToolSection } from '../design'
import { PaneProvider, StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { SignInMode } from '../components/SignInMode'
import { emptySnapshot, type AppSnapshot, type AppStore } from '../state/store'
import {
  Boundary,
  EDGE_ROOM,
  EMPTY_ROOM,
  Mount,
  PREVIEW_EMPTY_SESSION_KEY,
  PREVIEW_PLANS,
  PREVIEW_ROOM,
  PREVIEW_SESSION_KEY,
  previewStore,
  runtime,
  store,
  TEAM,
} from './harness'
import { PublicationCard } from '../components/Publication'
import { usagePreviewStore } from './usage-fixture'
import { denseTurns, PREVIEW_ROOT } from './sidebar-fixture'
import {
  sidebarFolderlessFixture,
  sidebarOpenSearchFixture,
  sidebarProjectsFixture,
  sidebarProjectsUnloadedSearchFixture,
} from './sidebar-projects-fixture'
import { EVIDENCE_BOARD, EVIDENCE_ROOM, EVIDENCE_TEAM, PREVIEW_UNSEEN } from './evidence-fixture'
import { captureHealth, commitProvenance, provenanceDetail, provenanceSeat, PROVENANCE_ROOT, PROVENANCE_SHA } from './provenance-fixture'
import { PREVIEW_FLOW_GOAL, PREVIEW_GOAL, PREVIEW_SCHEDULED_GOAL, PREVIEW_TRIGGER_GOAL } from './goal-fixture'
import { GOAL_INTAKE_SCENES, mentionDefinition, requestDefinition, requestHistoryPage, sceneArmPreview, sceneGoalStatus, triggerDecisionsPage, triggerFiring, triggerHistoryPage, triggerProjectView, triggerView, TRIGGER_ARM_SCENES, type GoalIntakeScene, type TriggerArmScene } from './intake-fixture'
import { FLOW_EXECUTION_SCENES, sceneFlowExecution, type FlowExecutionScene } from './flow-fixture'
import { COMPOSER_SESSION_KEY, composerStore } from './composer-fixture'
import { BOARD_TOOL_FRAMES, boardToolFrame } from './approval-fixture'
import { MessageQueue } from '../components/MessageQueue'
import { FindingFrames, GoalFrames } from './frames-goals'
import { PanelFrames } from './frames-panels'
import { CoverageFrames, NoticePlacementFrames } from './frames-coverage'
import { PersonReviewBoard } from '../design/surfaces/surfaces'
import { SettingsFrames } from './frames-settings'
import { StorageFrames } from './frames-storage'
import { HistoryFrames } from './frames-history'
import { RuntimeStartFrames } from './frames-runtime-start'
import { InstalledAgentsFrames } from './frames-installed-agents'
import { TranscriptFrames } from './frames-transcript'
import { LibraryDevFrames } from './frames-library-dev'
import { LibraryOptionFrames } from './frames-library-options'
import { FlowOverlayFrames } from './frames-flow-overlay'
import { FlowCanvasFrames } from './frames-flow-canvas'
import { FlowGraphFrames } from './frames-flow-graph'
import { ShapeGraphFrames } from './frames-shape-graph'
import { RunShapesFrame } from './frames-run-shapes'
import { SHAPE_SCENES } from './run-shapes-fixture'
import { RunViewFrames, RunEndingRigFrames, RunAgainExample, RunAgainFrames, RUN_AGAIN_STATES } from './frames-run-view'
import { InapplicableActionsFrames } from './frames-inapplicable-actions'
import { RunInspectorFrames } from './frames-run-inspector'
import { ReviewPublicationFrames } from './frames-review-publication'
import { RunDialogFrame } from './frames-run-work'
import { ABANDON_VARIANTS, RunControlsFrames, type AbandonVariant } from './frames-run-controls'
import { overviewPreviewStore, TeamOverviewFrames, TeamOverviewPreview } from './frames-team-overview'
import { STOP_RUN_DIALOG_STATES, STOP_RUN_STATES, StopRunDialogFrames, StopRunFrames } from './frames-stop-run'
import { SideBySideFrames, ComparisonVerdictPreview, TileBrowserFrames } from './frames-side-by-side'
import { AgentBriefFrames } from './frames-agent-brief'
import { ProposedPlanFrames } from './frames-proposed-plan'
import { HeaderStatusFrames } from './frames-header-status'
import { LeadChatFrames } from './frames-lead-chat'
import { ReadCeilingFrames } from './frames-read-ceiling'
import { CarryOnFrames } from './frames-carry-on'
import { IdleStopFrames } from './frames-idle-stop'
import { QuietRunFrames } from './frames-quiet-runs'
import { TypedAnswerFrames } from './frames-typed-answers'
import { NetworkAccessFrames } from './frames-network-access'
import { PluginStepFrames } from './frames-plugin-step'
import { EndCardFrames } from './frames-end-card'
import { MachinesFrames } from './frames-machines'
import { EmptyBrowserFrames } from './frames-empty-browser'
import { SubagentFlowFrames } from './frames-subagent-flow'
import { TurnErrorFrames } from './frames-turn-errors'
import { FoldLongTurnFrames } from './frames-fold-long-turns'
import { ComposerSlotsFrames } from './frames-composer-slots'
import { CjkSpecimen } from './cjk-specimen'
import { BRIEF_SCENES, FlowBriefDialog, type BriefScene } from './flow-brief-content'
import '../styles/app.css'
import { installOverlayScrollbarTracking } from '../styles/overlay-scrollbars'

const SHOW_COMPOSER = new URLSearchParams(window.location.search).has('composer')
const SHOW_NARROW_OVERVIEW = new URLSearchParams(window.location.search).get('team-overview') === 'narrow'
/* A second full `<Conversation>` duplicates every ambient header element —
   the plan strip, its "other agents" trigger — which is exactly what broke
   the composer frames above before they were gated the same way. Only on
   `preview.html?empty`, for the same reason. */
const SHOW_EMPTY = new URLSearchParams(window.location.search).has('empty')
/* The conversation map's own long transcript, swapped in for `s1` rather than
   given a session of its own — the map is the one thing on the page that
   reads differently with dozens of turns instead of one, and every other
   fixture on this screen still wants the ordinary short exchange. */
const SHOW_DENSE = new URLSearchParams(window.location.search).has('dense')
/* Up to four more full `<Conversation>`s, one per tile — the duplication
   `?empty` is gated against, four times over. Only on
   `preview.html?side-by-side`; the coverage sweep visits this Team's shared
   composer as well as the design page's standalone grids. */
const SHOW_SIDE_BY_SIDE = new URLSearchParams(window.location.search).has('side-by-side')
/* The Library's UX option mockups are a design record for the owner, not a
   shipped surface: they render only on `preview.html?library-options`, so the
   default page the UI-system census reads holds shipped components alone.
   Phase 1 of the Library plan deletes them once the real components exist. */
const SHOW_LIBRARY_OPTIONS = new URLSearchParams(window.location.search).has('library-options')
const SHOW_COMPOSER_SLOTS = new URLSearchParams(window.location.search).has('composer-slots')
/* Eleven whole `Workbench` windows that show where a notice goes: each one adds
   a composer, a model control and a conversation rail of its own, so they
   render only on `preview.html?notice-placement` and the default page keeps one
   of each. */
const SHOW_NOTICE_PLACEMENT = new URLSearchParams(window.location.search).has('notice-placement')
const SHOW_BOARD_TOOL_APPROVALS = new URLSearchParams(window.location.search).has('board-tool-approvals')
/* Which of the Dashboard's five rail rows the preview frame opens on — the
   rig's own way to shoot each view without clicking through the rail by
   hand: `preview.html?view=spend`. Falls back to the dial beside the frame. */
const DASHBOARD_VIEW_PARAM = new URLSearchParams(window.location.search).get('view')
const SIDEBAR_VARIANT_PARAM = new URLSearchParams(window.location.search).get('sidebar')
/* Painted only when asked for: the fixture draws its two pictures at load. */
const composerWaiting = SHOW_COMPOSER ? composerStore(store.getSnapshot()) : store
const composerPaused = SHOW_COMPOSER ? composerStore(store.getSnapshot(), true) : store
const settingsListsStore = capabilityListsStore(new URLSearchParams(location.search).get('capability-lists') === 'stress')
const sidebarNoFolderStore = previewStore({ workspace: null, workspaces: [], history: [], activeSessionKey: null })
/* A session with a folder but no turns: both inline actions belong to this
   empty state, and a draft without a folder cannot exercise the Team link. */
const emptyConversationStore = SHOW_EMPTY ? previewStore({
  workspace: { path: '/work/storefront', name: 'storefront', lastOpenedAt: 1 },
  runtimes: [runtime('codex', 'Alpha')],
  activeSessionKey: PREVIEW_EMPTY_SESSION_KEY,
  sessions: new Map([[PREVIEW_EMPTY_SESSION_KEY, {
    id: sessionId('preview-empty'),
    runtime: runtimeId('codex'),
    cwd: '/work/storefront',
    status: { type: 'idle' },
    createdAt: 1,
    updatedAt: 1,
    turns: [],
    itemsLoaded: true,
  }]]),
}) : store
/* The same empty conversation a moment after its first message went: the
   agent has not taken it yet, so the pane shows the message as sent. */
const startingConversationStore = SHOW_EMPTY ? previewStore({
  ...emptyConversationStore.getSnapshot(),
  firstSends: new Map([[PREVIEW_EMPTY_SESSION_KEY, { text: 'Add a dark mode toggle to the settings page.' }]]),
}) : store
/* The same send, after its worktree has been in the making for more than a moment. */
const writingWorktreeStore = SHOW_EMPTY ? previewStore({
  ...emptyConversationStore.getSnapshot(),
  firstSends: new Map([[PREVIEW_EMPTY_SESSION_KEY, { text: 'Add a dark mode toggle to the settings page.', stage: 'worktree' }]]),
}) : store
/* A message to a conversation whose folder was replaced, while its agent ends the session from before; then a moment after. */
const waitingSendStore = (ending: boolean) => SHOW_EMPTY ? previewStore({
  ...emptyConversationStore.getSnapshot(),
  sessions: new Map([[PREVIEW_EMPTY_SESSION_KEY, {
    ...emptyConversationStore.getSnapshot().sessions.get(PREVIEW_EMPTY_SESSION_KEY)!,
    status: { type: 'idle', ...(ending ? { endingEarlier: true } : {}) },
    turns: [{ id: turnId('before'), status: 'completed', startedAt: 1, completedAt: 2, items: [
      { type: 'userMessage', id: itemId('before-asked'), content: [{ type: 'text', text: 'Which page shows the opening hours?' }] },
      { type: 'assistantMessage', id: itemId('before-said'), text: 'The contact page, above the map.' },
    ] }],
  } as unknown as Session]]),
  waitingSends: new Map([[PREVIEW_EMPTY_SESSION_KEY, { text: 'Add the hours for the holidays there.', after: new Set(['before']) }]]),
}) : store
const waitingEarlierStore = waitingSendStore(true), waitedEarlierStore = waitingSendStore(false)
/* A test run's hundreds of refused pushes into throwaway repositories, as one
   line, and the one refused in the project itself on a line of its own. */
const deskNote = (id: string, command: string, fold?: string) => ({ id, type: 'notice', kind: 'git:steering', ...(fold ? { fold } : {}),
  text: `Not pushed · ${command} · ${command.includes(' -C ') ? 'Git global options' : 'Unsupported push option --tags'}${command.includes(' -C ') ? ' cannot be translated safely.' : '.'}` })
const throwawayNotes = (from: number, count: number) => Array.from({ length: count }, (_, at) =>
  deskNote(`note-${from + at}`, `git -C /tmp/test-repo-${from + at} push origin main`, 'Not pushed in temporary folders'))
const foldedNotesStore = SHOW_EMPTY ? previewStore({
  ...emptyConversationStore.getSnapshot(),
  sessions: new Map([[PREVIEW_EMPTY_SESSION_KEY, {
    ...emptyConversationStore.getSnapshot().sessions.get(PREVIEW_EMPTY_SESSION_KEY)!,
    turns: [{ id: 'turn-notes' as never, status: 'completed', items: [
      { id: 'ask' as never, type: 'userMessage', content: [{ type: 'text', text: 'Run the tests.' }] },
      ...throwawayNotes(1, 213),
      deskNote('note-own', 'git push --tags'),
      ...throwawayNotes(214, 1),
      { id: 'answer' as never, type: 'assistantMessage', phase: 'final', text: 'All 214 tests passed. The one push of your tags was not made.' },
    ] }] as never,
  }]]),
}) : store
const sidebarProjectsStore = previewStore(sidebarProjectsFixture(store.getSnapshot()))
const sidebarFolderlessStore = previewStore(sidebarFolderlessFixture(store.getSnapshot()))
const sidebarProjectsSearchStore = previewStore(sidebarProjectsUnloadedSearchFixture(store.getSnapshot()))
const sidebarProjectsSearchBeforeStore = previewStore(sidebarProjectsUnloadedSearchFixture(store.getSnapshot(), true))
const sidebarOpenSearchStore = previewStore(sidebarOpenSearchFixture(store.getSnapshot()))

const previewProvenance = commitProvenance({ seats: [{ ...provenanceSeat(7), runtime: 'codex', session: { runtime: 'codex', sessionId: 'conversation-7' } }] })
const previewMutable = store as unknown as { patch(partial: Partial<AppSnapshot>): void }
// The focused finding specimen has no theme dial of its own.
if (new URLSearchParams(window.location.search).get('findings') === 'seat' || new URLSearchParams(window.location.search).has('merge-back') || new URLSearchParams(window.location.search).has('conflict-view') || new URLSearchParams(window.location.search).has('session-worktrees') || new URLSearchParams(window.location.search).has('walkthrough') || new URLSearchParams(window.location.search).has('machines')) {
  previewMutable.patch({ theme: new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light' })
}
/**
 * The store this page mounted, for a spec that has to stage state in it.
 *
 * A spec cannot reach it by importing `./harness` itself. Once Vite has
 * hot-reloaded `harness.tsx` (or a module it imports), the page runs
 * `harness.tsx?t=…` and the bare URL is a second module instance with a second
 * store, so the spec changes a store nothing mounted and the screen it then
 * reads is unchanged (#1313). This file is the page's one entry, loaded once
 * whatever URL names it, so the `store` it holds is the one the page mounts
 * its frames on. `e2e/ui-system/trajectory-layout.spec.ts` is the caller.
 * The focused Overview mounts its own store and has no gallery conversation
 * or folderless sidebar, so its hook exposes only that mounted store.
 */
;(window as unknown as { __hdPreview: unknown }).__hdPreview = SHOW_NARROW_OVERVIEW
  ? { store: overviewPreviewStore() }
  : { store, sessionKey: PREVIEW_SESSION_KEY, sidebarFolderlessStore }
// The roster and chat share the real name role; populate this Goal's chat
// with the existing rig messages so both treatments can be read together.
previewMutable.patch({
  teams: new Map(store.getSnapshot().teams).set(PREVIEW_GOAL.goal.id, {
    ...PREVIEW_GOAL.board, channel: TEAM.channel,
  }),
})
previewMutable.patch({ captureHealth: new Map([[PROVENANCE_ROOT, captureHealth()]]) })
/* One Agent notice, addressed to the preview conversation, so `ComposerNotices` — mounted inside it — has something real to draw rather than its own "nothing asking" empty return. */
previewMutable.patch({
  agentNotices: [
    {
      id: 'notice-preview-1',
      where: 'composer',
      title: 'Found a second place this same check runs',
      body: 'Worth folding into one — want me to open a follow-up?',
      task: 'Fold the duplicate check into one',
      from: { runtime: 'codex', sessionId: 's1', name: 'Alpha' },
      at: Date.now(),
    },
  ],
})
/* `Panes`'s own default layout — the one `emptySnapshot()` gives every store
   until something opens a session into it — is one pane showing the empty
   pitch, "What should we build?", which is a thin thing for a frame whose
   whole point is showing the split tree itself. A real split, the preview
   conversation beside a file, is what that frame exists to draw. Nothing
   else on this page reads `snapshot.layout` — `Conversation` and its
   siblings are all scoped by their own explicit `PaneProvider`, never by
   this one — so overriding it here cannot narrow any other frame. */
previewMutable.patch({
  layout: {
    root: {
      kind: 'split',
      id: 'split-preview',
      direction: 'row',
      ratio: 0.55,
      first: { kind: 'pane', id: 'pane-preview-conversation', view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } },
      second: { kind: 'pane', id: 'pane-preview-file', view: { kind: 'file', path: '/work/project/lib/brands.ts', runtime: runtimeId('codex') } },
    },
    focused: 'pane-preview-conversation',
    expanded: null,
  } as never,
})
if (SHOW_DENSE) {
  const key = sessionKey(runtimeId('codex'), 's1' as never)
  const session = store.getSnapshot().sessions.get(key)
  if (session) previewMutable.patch({ sessions: new Map(store.getSnapshot().sessions).set(key, { ...session, turns: denseTurns }) })
}

/**
 * A real streaming turn, for the one thing only a browser can answer:
 * whether the auto-scroll that follows it can undo a reader's own release
 * before the frame is out (#983 round 1). Appends one chunk to the
 * conversation's own last turn every `intervalMs`, exactly as a live agent's
 * items arrive, so `Conversation.tsx`'s real `onScroll` and layout effect run
 * on real growth and a real native `scroll` event — jsdom fires neither.
 * `e2e/ui-system/transcript-follow.spec.ts` is the one caller.
 */
;(window as unknown as { __hdStreamPreview: (chunks: number, intervalMs: number) => Promise<void> }).__hdStreamPreview =
  async (chunks: number, intervalMs: number): Promise<void> => {
    const snapshot = store.getSnapshot()
    const target = snapshot.sessions.get(PREVIEW_SESSION_KEY)
    if (!target) throw new Error('[preview] no session at PREVIEW_SESSION_KEY to stream into')
    const turnIndex = target.turns.length - 1
    const turn = target.turns[turnIndex] as { id: string; items: readonly unknown[] }
    // Grown locally rather than re-read each tick: the turn's own identity
    // and status stay exactly what the fixture gave them, so this is the one
    // thing changing — new items landing — not a second, confounding change
    // this test does not care about.
    let items = turn.items.slice()
    for (let index = 0; index < chunks; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
      items = [...items, { id: `stream-${index}`, type: 'assistantMessage', text: `streamed chunk ${index}` }]
      const currentSnapshot = store.getSnapshot()
      const currentSession = currentSnapshot.sessions.get(PREVIEW_SESSION_KEY)!
      const turns = currentSession.turns.slice()
      turns[turnIndex] = { ...turn, items } as never
      const sessions = new Map(currentSnapshot.sessions)
      sessions.set(PREVIEW_SESSION_KEY, { ...currentSession, turns } as never)
      previewMutable.patch({ sessions })
    }
  }
Object.assign(store as unknown as Record<string, unknown>, {
  readProvenance: async () => ({ project: PROVENANCE_ROOT, revision: 1, health: captureHealth(), commits: [previewProvenance] }),
  readProvenanceSeat: async () => new URLSearchParams(window.location.search).has('historical-seat')
    ? { ...provenanceDetail(7), seat: { ...provenanceDetail(7).seat!, openedAt: Date.UTC(2026, 8, 18, 15, 0) } }
    : ({ seat: null, session: previewProvenance.seats[0]!.session, unavailable: 'The historical Seat record is unavailable.' }),
  loadCaptureHealth: async () => {},
  setCapture: async (_root: string, enabled: boolean) => {
    const health = captureHealth({ enabled, state: enabled ? 'healthy' : 'stopped', revision: enabled ? 3 : 2, reason: enabled ? 'Capture is current for the refs Git exposes.' : 'Capture is off on this machine.', nextStep: enabled ? 'No action needed.' : 'Turn capture on.' })
    previewMutable.patch({ captureHealth: new Map([[PROVENANCE_ROOT, health]]) })
    return health
  },
  retryCapture: async () => captureHealth(),
})

// The one run `goal-flow`'s own reservation names — its header reads
// whichever of these `flowExecutions` holds, exactly as a real room does.
previewMutable.patch({ flowExecutions: new Map([['preview-flow-run', sceneFlowExecution('pinned')]]) })
/** Set from the "flow scene" Dial; `flowExecutions` is read synchronously off the snapshot, never fetched. */
const setPreviewFlowExecutionScene = (scene: FlowExecutionScene): void => {
  previewMutable.patch({ flowExecutions: new Map([['preview-flow-run', sceneFlowExecution(scene)]]) })
}

// The project's own trigger list is mutable here: arming and disarming the
// switch in "Project — its triggers" below writes back into this state, the
// same way the capture switch above does, so the preview page is something
// a person can actually operate rather than a frozen screenshot.
let goalIntakeScene: GoalIntakeScene = 'pull-request'
/** Read by `triggerGoal` below; set from the "goal intake scene" Dial. */
const setPreviewGoalIntakeScene = (scene: GoalIntakeScene): void => {
  goalIntakeScene = scene
  /* The one scene that is not the trigger's own status: a member of the room
     asking before it runs a command, which the room draws in its composer's
     slot. The rest clear it, so no scene inherits another's question. */
  previewMutable.patch({
    approvals: scene === 'approval'
      ? [{
          key: sessionKey(runtimeId('codex'), 'c1'),
          approval: {
            id: 'preview-approval', type: 'command', kind: 'shell', command: 'pnpm test', cwd: PREVIEW_TRIGGER_GOAL.goal.cwd,
            reason: 'Runs the project’s tests before the review is written.',
            options: [
              { id: 'yes', label: 'Allow', intent: 'approve' },
              { id: 'always', label: 'Allow for this session', intent: 'approveAlways' },
              { id: 'no', label: 'Deny', intent: 'deny' },
            ],
          },
        }] as never
      : [],
  })
}

const baseTriggers = triggerProjectView()
// The last row is an armed mention trigger still observing: its History lists triage decisions with Re-evaluate.
let previewTriggers = { ...baseTriggers, triggers: [...baseTriggers.triggers, triggerView({ id: 'ask-dex', definition: mentionDefinition(), armed: true, state: 'armed' }),
  // A request trigger, armed: a comment that starts with @harnessdesk on a pull request is handed to the Lead.
  triggerView({ id: 'ask-desk', definition: requestDefinition(), armed: true, state: 'armed', last: requestHistoryPage().items[0]! })] }
let previewDecisions = triggerDecisionsPage()
Object.assign(store as unknown as Record<string, unknown>, {
  projectTriggers: async () => previewTriggers,
  triggerStopHistory: async () => ({ retainedStopTriggers: [], stopHistoryFull: false }),
  triggerDecisions: async () => previewDecisions,
  setTriggerMode: async (_root: string, _id: string, mode: 'observe' | 'act') => {
    previewDecisions = { ...previewDecisions, mode }
    return previewDecisions
  },
  reevaluateTriggerDecision: async (_root: string, _id: string, decision: string) => {
    const found = previewDecisions.decisions.find((one) => one.id === decision)
    if (!found) throw new Error(`[preview] no decision named ${decision}`)
    return { ...found, evaluations: found.evaluations + 1 }
  },
  previewTrigger: async (_root: string, id: string) => sceneArmPreview((TRIGGER_ARM_SCENES as readonly string[]).includes(id) ? (id as TriggerArmScene) : 'ready'),
  armTrigger: async (_root: string, id: string) => {
    const armed = previewTriggers.triggers.find((one) => one.id === id)
    if (!armed) throw new Error(`[preview] no trigger named ${id}`)
    const next = { ...armed, armed: true, state: 'armed' as const }
    previewTriggers = { ...previewTriggers, triggers: previewTriggers.triggers.map((one) => (one.id === id ? next : one)) }
    return next
  },
  disarmTrigger: async (_root: string, id: string) => {
    const off = previewTriggers.triggers.find((one) => one.id === id)
    if (!off) throw new Error(`[preview] no trigger named ${id}`)
    const next = { ...off, armed: false, state: 'off' as const }
    previewTriggers = { ...previewTriggers, triggers: previewTriggers.triggers.map((one) => (one.id === id ? next : one)) }
    return next
  },
  // Answered for the Goal asked about: the room reads a status only when it
  // names the Goal it is showing, and the fixture's own id is a different one.
  triggerGoal: async (goal: string) => (goal === PREVIEW_TRIGGER_GOAL.goal.id ? { ...sceneGoalStatus(goalIntakeScene), goal } : null),
  respondToApproval: async () => { previewMutable.patch({ approvals: [] }) },
  triggerHistory: async (_root: string, id: string) => id === 'ask-desk' ? requestHistoryPage() : triggerHistoryPage({
    items: [
      triggerFiring(),
      triggerFiring({ id: 'firing-2', subject: '11', outcome: 'skipped', reason: 'A stranger’s head; forks are never run.', goal: null, run: null, round: null, head: 'b'.repeat(40) }),
      triggerFiring({ id: 'firing-3', subject: '11', outcome: 'duplicate', reason: null }),
    ],
    next: null,
  }),
})

/**
 * The screen preview: real screens on a stubbed store, in a browser.
 *
 * `pnpm --filter @harnessdesk/ui run dev`, then /preview.html. Dev-only —
 * the build's rollup inputs never list this page. It exists because the
 * screens worth restyling are exactly the ones that need a host: the Team
 * tab wants a board with traffic on it, the Library wants four agents'
 * directories, and neither state can be arranged on demand in the real app.
 * Here the store is a fixture and every theme dial is on the page, so a
 * change to a screen or to the token layer can be seen in every palette in
 * under a minute.
 *
 * The store and the fixture under it are `./harness`, which the design
 * explorer's surface boards mount too — so a screen looks the same in the
 * catalogue as it does here, for the reason that it is the same screen.
 */

/** Catalogue Teams each own a synthetic frame, alongside the shared screen rig. */
const TeamStandaloneFrame = ({room, overview = false}:{room:string;overview?:boolean}) => {
  const own=useMemo(()=> {
    const frame=previewStore(store.getSnapshot())
    Object.assign(frame,{teamPeers:store.teamPeers.bind(store),triggerGoal:store.triggerGoal.bind(store),readGoalInsight:store.readGoalInsight.bind(store),
      respondToApproval: async (key: Parameters<AppStore['respondToApproval']>[0], id: Parameters<AppStore['respondToApproval']>[1]) => {
        frame.patch({ approvals: frame.getSnapshot().approvals.filter(one => one.key !== key || one.approval.id !== id) })
        return { ok: true as const }
      },
    })
    return frame
  },[])
  return <Mount with={own}><TeamFramePreview room={room} view={overview ? { kind: 'room', room, framePage: 'overview' } : undefined} /></Mount>
}

// An explicit specimen list is for focused contracts only. Catalogue-wide scans
// omit it, so no exported component disappears from the coverage census.
const selectedFrames = new Set((new URLSearchParams(window.location.search).get('frames') ?? '').split(',').filter(Boolean))

/** A stand-in pane, so the frame's own edges are what the frame shows. */
export const Frame = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => selectedFrames.size && !selectedFrames.has(id) ? null : (
  <section data-frame-id={id} className="min-w-0">
    <h2 data-preview-caption="" className="mb-2 text-sm font-semibold text-muted-foreground">{title}</h2>
    <div className="overflow-hidden rounded-lg border bg-background">
      <Boundary>{children}</Boundary>
    </div>
  </section>
)

/**
 * The two worktree dialogs, on a store of their own.
 *
 * They are the one pair of screens that cannot be reached from the page's main
 * fixture: each reads `worktree/changes` over the wire and neither is a pane,
 * so the interesting state — a checkout git calls clean that is holding an
 * `.env` — has no way to be arranged except by answering that read. A dialog
 * also covers the page while it is open, so this is off by default and chosen
 * from the dial above.
 *
 * The values are the ones worth looking at: nothing uncommitted, and two
 * ignored entries of the two different kinds — a file git never had, and a
 * folder that can be built again (#209).
 */
const DIALOG_TREE: Worktree = {
  path: '/state/worktrees/storefront-1a/checkout-retry',
  branch: 'harnessdesk/checkout-retry',
  head: 'b',
  isMain: false,
  managed: true,
}

const DIALOG_MAIN: Worktree = { path: '/work/storefront', branch: 'main', head: 'a', isMain: true, managed: false }

const DIALOG_CHANGES = {
  modified: 0,
  untracked: 0,
  unpushedCommits: 2,
  files: [],
  ignored: ['.env', 'uploads/', 'dist/', 'node_modules/'],
  ignoredCount: 4,
  rebuildable: ['node_modules/'],
  rebuildableCount: 1,
  ownInside: ['dist/notes.txt'],
  ownInsideCount: 1,
  stateId: 'preview',
} satisfies WorktreeChanges & { stateId: string }

const WorktreeDialogs = ({ which, onClose }: { which: 'remove' | 'bring back'; onClose: () => void }) => {
  const snapshot = {
    ...emptySnapshot(),
    status: 'open',
    /* A runtime with no brand in it. The bring-back dialog asks the agent to
       commit only when the tree is dirty, which this fixture's never is, so the
       name is off camera — and `pnpm layering` is right that a brand name
       written into the shell is how that rule rots. */
    runtimes: [runtime('agent', 'The agent')],
    activeRuntime: runtimeId('agent'),
    worktrees: [DIALOG_MAIN, DIALOG_TREE],
    sessions: new Map(),
  } as unknown as AppSnapshot
  const dialogStore = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    transport: { request: async () => {
      // `?partly`: files Git calls clean though it does not have all that is in them; `?partly=several` names more than one.
      const partly = new URLSearchParams(location.search).get('partly')
      if (partly !== null) return { ...DIALOG_CHANGES, ignored: [], ignoredCount: 0, rebuildable: [], rebuildableCount: 0, ownInside: [], ownInsideCount: 0,
        partlyInGit: { files: partly === 'several' ? ['analysis/run.ipynb', 'analysis/compare.ipynb', 'notes/ends.txt'] : ['analysis/run.ipynb'], id: 'preview' } }
      if (which !== 'remove' || !new URLSearchParams(location.search).has('dirty-check')) return DIALOG_CHANGES
      await new Promise<void>(resolve => {
        window.addEventListener('preview:worktree-checked', () => resolve(), { once: true })
      })
      return { ...DIALOG_CHANGES, modified: 8, files: Array.from({ length: 8 }, (_, index) => `src/file-${index + 1}.ts`) }
    } },
    removeWorktree: async () => false,
    bringWorktreeHome: async () => null,
  } as unknown as AppStore
  return (
    <StoreProvider store={dialogStore}>
      {which === 'remove' ? (
        <RemoveWorktree worktree={DIALOG_TREE} onClose={onClose} />
      ) : (
        <BringHome worktree={DIALOG_TREE} onClose={onClose} />
      )}
    </StoreProvider>
  )
}

/**
 * Sign-in on a roster of its own: every state the dialog draws is one scene
 * of `signin-fixture.ts`, and each scene opens on the agent that shows it.
 * "On its own" is the window a runtime's own Sign in opens: no roster.
 */
const SignInPreview = ({ scene, onClose }: { scene: SignInScene; onClose: () => void }) => {
  const own = useMemo(() => previewStore(signInSeed(scene)), [scene])
  return (
    <StoreProvider store={own}>
      <SignIn runtime={SIGN_IN_SELECTED[scene]} roster={scene !== 'connected, on its own'} onClose={onClose} />
    </StoreProvider>
  )
}

/* The page itself, not a second Settings sheet: a page has one Settings
   window, and the specs that find it by its name are right to expect one. */
const RuntimesPreview = () => {
  const own = useMemo(() => {
    // `?key-scene=` puts DeepSeek's key where one of the sign-in scenes does.
    const query = new URLSearchParams(window.location.search)
    if (query.get('accounts') === 'pool') return withAwaySwitches(previewStore(accountPoolSeed()))
    const scene = query.get('key-scene')
    return withAwaySwitches(previewStore(runtimesSeed(SIGN_IN_SCENES.find((one) => one === scene))))
  }, [])
  return (
    <StoreProvider store={own}>
      <div className="mx-auto max-w-[760px] px-8 py-10">
        <RuntimesSection onSignIn={() => {}} />
      </div>
    </StoreProvider>
  )
}


const RuntimeCostPreview = () => {
  useTheme()
  return <div className="min-h-screen bg-background text-foreground"><RuntimesPreview /></div>
}

export const Dial = <T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly T[]
  onChange: (next: T) => void
}) => (
  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
    {label}
    <NativeSelect value={value} onChange={(event) => onChange(event.target.value as T)}>
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </NativeSelect>
  </label>
)

/** Lines over every frame — boxes, rails, gaps and overflow. Alt+G cycles it. */
const GuidesDial = () => {
  const [mode, setMode] = useGuidesMode()
  return <Dial label="guides" value={mode} options={GUIDES_MODES} onChange={setMode} />
}

const SETTINGS_SECTIONS = [
  'profile',
  'general',
  'appearance',
  'notifications',
  'shortcuts',
  'workspaces',
  'archive',
  'runtimes',
  'models',
  'skills',
  'hooks',
  'extensions',
  'library',
  'plugins',
  'permissions',
  'browser',
  'computer',
  'machines',
] as const satisfies readonly Section[]

/** Keep appearance subscriptions off the catalogue parent: its independent
 * specimens inherit the CSS and keep their own store subscriptions. */
const PreviewTheme = () => { useTheme(); return null }

const PreviewAppearanceControls = ({ compact = false }: { compact?: boolean }) => {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const theme = (
        <Dial
          label="theme"
          value={snapshot.theme}
          options={['system', 'light', 'dark'] as const}
          onChange={(next) => store.setTheme(next)}
        />
  )
  const look = (
        <Dial
          label="interface"
          value={snapshot.look}
          options={['desk', 'studio'] as const}
          onChange={(next) => store.setLook(next)}
        />
  )
  if (compact) return <>{theme}{look}</>
  return <>{theme}
        <Dial
          label="palette"
          value={snapshot.palette}
          options={['harnessdesk', 'editorial', 'shadcn'] as const}
          onChange={(next) => store.setPalette(next)}
        />
        <Dial
          label="accent"
          value={snapshot.accent}
          options={['default', 'violet', 'green', 'rose', 'orange', 'mono'] as const}
          onChange={(next) => store.setAccent(next)}
        />
    {look}
        <Dial
          label="corners"
          value={snapshot.corners}
          options={['default', 'square', 'round'] as const}
          onChange={(next) => store.setCorners(next)}
        />
        <Dial
          label="surface"
          value={snapshot.surface}
          options={['cards', 'sheet'] as const}
          onChange={(next) => store.setSurface(next)}
        />
        <Dial
          label="faces"
          value={snapshot.faces}
          options={['round', 'square'] as const}
          onChange={(next) => store.setFaces(next)}
        />
  </>
}

const PreviewSaveAsAgent = ({ onClose }: { onClose: () => void }) => {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
  return <SaveAsAgentDialog session={snapshot.sessions.get(PREVIEW_SESSION_KEY)!} onClose={onClose} />
}

const PreviewContent = () => {
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('measure-preview')) {
      const measured = window as unknown as { __hdPreviewParentCommits?: number }
      measured.__hdPreviewParentCommits = (measured.__hdPreviewParentCommits ?? 0) + 1
    }
  })
  // The whole `Section`, not just the dial's shortlist: the sheet's own nav
  // rail writes back here too, and it offers every page.
  const [settingsSection, setSettingsSection] = useState<Section>('general')
  const [dialog, setDialog] = useState<
    | 'off'
    | 'remove'
    | 'bring back'
    | 'sign in'
    | 'new session'
    | 'seat sheet'
    | 'save as agent'
    | 'what was observed'
    | 'run a check'
    | 'retry check'
    | 'retry check refused'
    | 'flow update'
    | 'flow customize'
    | 'race'
    | 'trigger arm'
  >('off')
  const [armScene, setArmScene] = useState<TriggerArmScene>('ready')
  const [signInScene, setSignInScene] = useState<SignInScene>('refused')
  const [goalScene, setGoalScene] = useState<GoalIntakeScene>('pull-request')
  const [flowScene, setFlowScene] = useState<FlowExecutionScene>('pinned')
  // The Agents window's own rail selection: the overview, or one Agent's own page.
  const [agentsFocus, setAgentsFocus] = useState<string>('overview')
  const [dashboardView, setDashboardView] = useState<DashboardView>(
    (DASHBOARD_VIEW_PARAM as DashboardView | null) ?? 'overview',
  )
  const [dashboardScope, setDashboardScope] = useState<RuntimeId | null>(null)
  const dashboardStore = useMemo(() => usagePreviewStore(), [])
  if (new URLSearchParams(window.location.search).has('storage')) return <StorageFrames />
  if (new URLSearchParams(window.location.search).has('history')) return <HistoryFrames />
  if (new URLSearchParams(window.location.search).has('icon-followups')) return <IconFollowupsFrames />
  if (new URLSearchParams(window.location.search).has('app-tier')) return <AppTierFrames />
  if (new URLSearchParams(window.location.search).has('panel-figures')) return <PanelFiguresFrames />
  if (new URLSearchParams(window.location.search).has('turn-polish')) return <TurnPolishFrames />
  return (
    <div className="min-h-full bg-background p-4 text-foreground">
      <section aria-label="Provenance preview">
        <Frame id="provenance-seats" title="History — associated Seats"><CommitSeatLabels value={previewProvenance} /><CommitProvenance root={PROVENANCE_ROOT} sha={PROVENANCE_SHA} /></Frame>
        <Frame id="project-capture" title="Project — capture"><ProjectProvenance root={PROVENANCE_ROOT} /></Frame>
      </section>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="text-sm font-semibold">Screen preview</span>
        <GuidesDial />
        <PreviewAppearanceControls />
        <Dial
          label="dialog"
          value={dialog}
          options={['off', 'remove', 'bring back', 'sign in', 'new session', 'seat sheet', 'save as agent', 'what was observed', 'run a check', 'retry check', 'retry check refused', 'flow update', 'flow customize', 'race', 'trigger arm'] as const}
          onChange={setDialog}
        />
        <Dial label="trigger arm scene" value={armScene} options={TRIGGER_ARM_SCENES} onChange={setArmScene} />
        <Dial label="sign in scene" value={signInScene} options={SIGN_IN_SCENES} onChange={setSignInScene} />
        <Dial
          label="goal intake scene"
          value={goalScene}
          options={GOAL_INTAKE_SCENES}
          onChange={(next) => { setGoalScene(next); setPreviewGoalIntakeScene(next) }}
        />
        <Dial
          label="flow scene"
          value={flowScene}
          options={FLOW_EXECUTION_SCENES}
          onChange={(next) => { setFlowScene(next); setPreviewFlowExecutionScene(next) }}
        />
      </div>
      {/* Sign-in stands on a store of its own, seeded by `signin-fixture.ts`:
          the page's roster is all signed in, which is the one roster this
          dialog never has to help with. The scene dial picks which state it
          opens on. */}
      {dialog === 'sign in' && <SignInPreview key={signInScene} scene={signInScene} onClose={() => setDialog('off')} />}
      {dialog === 'what was observed' && (
        <ObservedDialog
          id={1}
          title={EVIDENCE_TEAM.intents[0]?.title ?? ''}
          card={EVIDENCE_BOARD.cards[0]}
          onClose={() => setDialog('off')}
        />
      )}
      {dialog === 'run a check' && (
        <RunCheck
          unseen={PREVIEW_UNSEEN}
          card={2}
          busy={false}
          record={false}
          onRun={() => setDialog('off')}
          onCancel={() => setDialog('off')}
        />
      )}
      {dialog === 'new session' && <NewSessionChoice onClose={() => setDialog('off')} />}
      {dialog === 'retry check' && <RetryCheck run="run-preview" card={7} onClose={() => setDialog('off')} />}
      {dialog === 'retry check refused' && <RetryCheck run="run-preview-ended" card={7} onClose={() => setDialog('off')} />}
      {dialog === 'flow update' && (
        <FlowUpdate root={PREVIEW_ROOT} id="old-fix" mode="update" onClose={() => setDialog('off')} onApplied={() => setDialog('off')} />
      )}
      {dialog === 'flow customize' && (
        <FlowUpdate root={PREVIEW_ROOT} id="comparison" mode="customize" onClose={() => setDialog('off')} onApplied={() => setDialog('off')} />
      )}
      {dialog === 'race' && (
        <RaceStart root={PREVIEW_ROOT} task="Fix the retry bug" onClose={() => setDialog('off')} />
      )}
      {dialog === 'trigger arm' && (
        <TriggerArm root={PREVIEW_ROOT} id={armScene} onClose={() => setDialog('off')} onArmed={() => setDialog('off')} />
      )}
      {dialog === 'seat sheet' && (
        <SeatSheet
          refusal={{
            agent: 'security-reviewer',
            name: 'Security reviewer',
            blocked: null,
            opened: false,
            candidates: PREVIEW_PLANS.get('security-reviewer')?.candidates ?? [],
          }}
          onClose={() => setDialog('off')}
          onFix={() => setDialog('off')}
        />
      )}
      {dialog === 'save as agent' && (
        <PreviewSaveAsAgent onClose={() => setDialog('off')} />
      )}
      {dialog === 'remove' || dialog === 'bring back' ? (
        <WorktreeDialogs which={dialog} onClose={() => setDialog('off')} />
      ) : null}
      {/* The board, in a pane of its own — which is one of the two shapes it
          really has (the other is the room's right half, further down). It is
          first here because it is the widest surface the token layer touches:
          a button, a chip, a card, a column ground and an empty state all in
          one screen, so a change to the system is visible here before it is
          hunted for anywhere else. */}
      <Frame id="board-populated" title="Board — the pane, with work on it">
        <div className="h-[560px]">
          <TeamViewFrame room={PREVIEW_ROOM} page="board"><TeamBoardPane room={PREVIEW_ROOM} /></TeamViewFrame>
        </div>
      </Frame>

      {/* The two real permission-card states shown by the design catalogue:
          Gemini offered an allow-always choice, or its permanent approval
          setting is off. */}
      {SHOW_BOARD_TOOL_APPROVALS && <div className="grid grid-cols-3 gap-4">
        {BOARD_TOOL_FRAMES.map(({ state, caseId, title }) => {
          const frame = boardToolFrame(state, () => {})
          return (
            <Frame key={state} id={caseId} title={title}>
              <ApprovalDialog title="Permission" icon={null} focused={false} focusKey={`preview-board-tool-${state}`} placement="docked" actions={frame.actions}>
                <ApprovalReason title={frame.note.title}>{frame.note.text}</ApprovalReason>
              </ApprovalDialog>
            </Frame>
          )
        })}
      </div>}
      <Frame id="board-person-review" title="Board — choose an attempt for the person judge">
        <div className="h-[560px]">
          <PersonReviewBoard />
        </div>
      </Frame>
      <Frame id="board-observed" title="Board — what the desk observed">
        <div className="h-[640px]">
          <TeamViewFrame room={EVIDENCE_ROOM} page="board"><TeamBoardPane room={EVIDENCE_ROOM} /></TeamViewFrame>
        </div>
      </Frame>
      <Frame id="board-empty" title="Board — the empty state">
        <div className="h-[420px]">
          <TeamViewFrame room={EMPTY_ROOM} page="board"><TeamBoardPane room={EMPTY_ROOM} /></TeamViewFrame>
        </div>
      </Frame>
      {/* Narrow on purpose: the room gives its board whatever the rail left
          over, and every truncation bug this fixture exists for only appears
          at a width the card cannot have all of. */}
      <Frame id="board-edges" title="Board — the edges, at the width the room leaves it">
        <div className="h-[560px] w-[760px]">
          <TeamViewFrame room={EDGE_ROOM} page="board"><TeamBoardPane room={EDGE_ROOM} /></TeamViewFrame>
        </div>
      </Frame>
      {/* Settings uses the real App destination frame with a synthetic store. */}
      <Frame id="settings-sheet" title="Settings — the main page and its navigation">
        <div className="relative h-[940px]" style={{ transform: 'translateZ(0)' }}>
          {/* The page is the caller's, so the dial drives it directly and the
              real column navigation writes back to the same state — no remount,
              and clicking around in here moves the dial with it. */}
          <StoreProvider store={settingsListsStore}><Settings
            section={settingsSection}
            onSection={setSettingsSection}
          /></StoreProvider>
        </div>
      </Frame>
      <div className="my-4 flex flex-wrap items-center gap-3">
        <Dial
          label="settings page"
          value={settingsSection}
          options={SETTINGS_SECTIONS}
          onChange={setSettingsSection}
        />
      </div>
      {/* Settings › Runtimes on a roster that needs something: the page's own
          frame, because the sheet above opens on the all-signed-in fixture,
          which is the one roster this page never has to help with. */}
      <Frame id="runtimes-status" title="Runtimes — what needs you, then what is ready">
        <RuntimesPreview />
      </Frame>
      {/* The Agents window: the owner's left-menu decision, in its own
          top-level screen, never a Settings page — the same containment
          trick as Settings and Usage, both main pages too. */}
      <Frame id="agents-roster" title="Agents — the roster, and a selected Agent">
        <div className="relative h-[940px]" style={{ transform: 'translateZ(0)' }}>
          <CurrentPagePreview page={{kind:'agents',id:agentsFocus==='overview'?null:agentsFocus}} />
        </div>
      </Frame>
      <div className="my-4 flex flex-wrap items-center gap-3">
        <Dial
          label="agents focus"
          // Task 15's page states remain here. Task 16 adds the four seating
          // frames to the same dial: 'release-checker' has no list on this Mac;
          // 'code-reviewer' has two seats, one passed over with a fix;
          // 'security-reviewer' has a broken seating entry; and Add a seat…
          // opens the fourth, the word-only dialog.
          value={agentsFocus}
          options={['overview', 'release-checker', 'code-reviewer', 'security-reviewer', 'draft'] as const}
          onChange={setAgentsFocus}
        />
      </div>
      <Frame id="workspace-project" title="Settings › Workspaces — a project">
        <div className="p-4">
          <WorkspacesSection focus={PREVIEW_ROOT} />
        </div>
      </Frame>
      <Frame id="workspace-triggers" title="Flows — Triggers on this Mac">
        <div className="p-4">
          <TriggerSettings />
        </div>
      </Frame>
      {/* The Dashboard, at the width the window really opens it at. Its rail
          is now five views rather than one row per account; the header's own
          "All accounts ▾" scopes whichever view is open, so picking an
          account in here shows the burn-down band on Plans the way the app
          does.

          It needs the same `transform` the Settings frame above does, and for
          the same reason: `Usage` is an main page, which is
          `position: fixed`. Without a containing block it escaped its frame
          and painted over the *whole* preview page — every other frame on
          this page became unreachable, and a screenshot of any of them came
          back as the Dashboard. One line, and the trap is already documented
          four frames up. */}
      <Frame id="dashboard-overview" title="Dashboard — what is left, what it cost, where it went">
        <div className="relative h-[900px]" style={{ transform: 'translateZ(0)' }}>
          <StoreProvider store={dashboardStore}>
            <DashboardDestinationFixture view={dashboardView} scope={dashboardScope} />
          </StoreProvider>
        </div>
      </Frame>
      <div className="my-4 flex flex-wrap items-center gap-3">
        <Dial
          label="dashboard view"
          value={dashboardView}
          options={['overview', 'plans', 'spend', 'activity', 'projects'] as const}
          onChange={setDashboardView}
        />
      </div>

      {/* The conversation, which is the app. It is scoped by a `PaneProvider`
          exactly the way the workbench scopes it, so this is the same
          component the window renders and not a reduced one — the transcript,
          its header, and the composer under it. */}
      <Frame id="conversation-composer" title="Conversation — the transcript and its composer">
        <div className="h-[820px]">
          <PaneProvider
            scope={{
              paneId: 'preview' as never,
              view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never,
              sessionKey: PREVIEW_SESSION_KEY,
            }}
          >
            <ConversationFrame><Conversation
              onChooseProject={() => {}}
              onSignIn={() => {}}
              onOpenUsage={() => {}}
              onOpenRuntimes={() => {}}
            /></ConversationFrame>
          </PaneProvider>
        </div>
      </Frame>

      {/* A conversation with its folder and no turns: the transcript's own
          pitch and both inline actions before the first message.
          Only on `preview.html?empty` — see `SHOW_EMPTY` above. */}
      {SHOW_EMPTY && (
        <Frame id="conversation-empty" title="Conversation — the empty pane">
          <div className="h-[560px]">
            <StoreProvider store={emptyConversationStore}>
              <PaneProvider
                scope={{
                  paneId: 'preview-empty' as never,
                  view: { kind: 'conversation', session: PREVIEW_EMPTY_SESSION_KEY } as never,
                  sessionKey: PREVIEW_EMPTY_SESSION_KEY,
                }}
              >
                <ConversationFrame><Conversation
                  onChooseProject={() => {}}
                  onSignIn={() => {}}
                  onOpenUsage={() => {}}
                  onOpenRuntimes={() => {}}
                /></ConversationFrame>
              </PaneProvider>
            </StoreProvider>
          </div>
        </Frame>
      )}
      {SHOW_EMPTY && (
        <Frame id="conversation-starting" title="Conversation — the first message on its way">
          <div className="h-[560px]">
            <StoreProvider store={startingConversationStore}>
              <PaneProvider
                scope={{
                  paneId: 'preview-starting' as never,
                  view: { kind: 'conversation', session: PREVIEW_EMPTY_SESSION_KEY } as never,
                  sessionKey: PREVIEW_EMPTY_SESSION_KEY,
                }}
              >
                <ConversationFrame><Conversation
                  onChooseProject={() => {}}
                  onSignIn={() => {}}
                  onOpenUsage={() => {}}
                  onOpenRuntimes={() => {}}
                /></ConversationFrame>
              </PaneProvider>
            </StoreProvider>
          </div>
        </Frame>
      )}
      {SHOW_EMPTY && (
        <Frame id="conversation-starting-worktree" title="Conversation — its worktree takes long">
          <div className="h-[560px]">
            <StoreProvider store={writingWorktreeStore}>
              <PaneProvider
                scope={{
                  paneId: 'preview-starting-worktree' as never,
                  view: { kind: 'conversation', session: PREVIEW_EMPTY_SESSION_KEY } as never,
                  sessionKey: PREVIEW_EMPTY_SESSION_KEY,
                }}
              >
                <ConversationFrame><Conversation
                  onChooseProject={() => {}}
                  onSignIn={() => {}}
                  onOpenUsage={() => {}}
                  onOpenRuntimes={() => {}}
                /></ConversationFrame>
              </PaneProvider>
            </StoreProvider>
          </div>
        </Frame>
      )}
      {SHOW_EMPTY && (
        <Frame id="conversation-waiting-earlier" title="Conversation — waits for its agent’s earlier session">
          <div className="h-[560px]">
            <StoreProvider store={waitingEarlierStore}>
              <PaneProvider
                scope={{
                  paneId: 'preview-waiting-earlier' as never,
                  view: { kind: 'conversation', session: PREVIEW_EMPTY_SESSION_KEY } as never,
                  sessionKey: PREVIEW_EMPTY_SESSION_KEY,
                }}
              >
                <ConversationFrame><Conversation
                  onChooseProject={() => {}}
                  onSignIn={() => {}}
                  onOpenUsage={() => {}}
                  onOpenRuntimes={() => {}}
                /></ConversationFrame>
              </PaneProvider>
            </StoreProvider>
          </div>
        </Frame>
      )}
      {SHOW_EMPTY && (
        <Frame id="conversation-waited-earlier" title="Conversation — a moment after">
          <div className="h-[560px]">
            <StoreProvider store={waitedEarlierStore}>
              <PaneProvider
                scope={{
                  paneId: 'preview-waited-earlier' as never,
                  view: { kind: 'conversation', session: PREVIEW_EMPTY_SESSION_KEY } as never,
                  sessionKey: PREVIEW_EMPTY_SESSION_KEY,
                }}
              >
                <ConversationFrame><Conversation
                  onChooseProject={() => {}}
                  onSignIn={() => {}}
                  onOpenUsage={() => {}}
                  onOpenRuntimes={() => {}}
                /></ConversationFrame>
              </PaneProvider>
            </StoreProvider>
          </div>
        </Frame>
      )}
      {SHOW_EMPTY && (
        <Frame id="conversation-folded-notes" title="Conversation — a test run’s refused pushes, folded">
          <div className="h-[560px]">
            <StoreProvider store={foldedNotesStore}>
              <PaneProvider
                scope={{
                  paneId: 'preview-folded-notes' as never,
                  view: { kind: 'conversation', session: PREVIEW_EMPTY_SESSION_KEY } as never,
                  sessionKey: PREVIEW_EMPTY_SESSION_KEY,
                }}
              >
                <ConversationFrame><Conversation
                  onChooseProject={() => {}}
                  onSignIn={() => {}}
                  onOpenUsage={() => {}}
                  onOpenRuntimes={() => {}}
                /></ConversationFrame>
              </PaneProvider>
            </StoreProvider>
          </div>
        </Frame>
      )}

      {/* The card a publication chip opens on hover: the forge's own crest,
          state, size and excerpt. Rendered directly — no transcript in this
          fixture set carries a publication item yet. */}
      <Frame id="publication-card" title="Publication card — a pull request">
        <div className="w-[320px] rounded-(--hd-radius-lg) shadow-[inset_0_0_0_1px_var(--hd-border-strong)] bg-(--hd-popover)">
          <PublicationCard
            reference={{
              kind: 'pullRequest',
              action: 'opened',
              repo: 'harnessdesk/harnessdesk',
              number: 748,
              url: 'https://github.com/harnessdesk/harnessdesk/pull/748',
              title: 'Converge the conversation, its cards and its bars onto the design system',
              state: 'open',
              author: 'shane',
              additions: 214,
              deletions: 58,
              files: 6,
              excerpt: 'Screens compose the parts design/ already owns instead of drawing their own appearance.',
              via: 'gh',
              signature: null,
            }}
          />
        </div>
      </Frame>

      {/* The composer holding everything it can at once, on a store of its
          own: a model list that folds behind a filter, a build with a newer
          one out, three messages waiting, and a sent message with two
          pictures to open in the lightbox. Only on `preview.html?composer`:
          a second conversation on the page would give every spec that finds
          "the" model trigger or "the" transcript two of them. */}
      {SHOW_COMPOSER && <>
      <Frame id="composer-pickers" title="Composer — its pickers, the queue and a picture">
        <div className="h-[820px]" data-preview="composer">
          <StoreProvider store={composerWaiting}>
            <PaneProvider
              scope={{
                paneId: 'preview-composer' as never,
                view: { kind: 'conversation', session: COMPOSER_SESSION_KEY } as never,
                sessionKey: COMPOSER_SESSION_KEY,
              }}
            >
              <ConversationFrame><Conversation
                onChooseProject={() => {}}
                onSignIn={() => {}}
                onOpenUsage={() => {}}
                onOpenRuntimes={() => {}}
              /></ConversationFrame>
            </PaneProvider>
          </StoreProvider>
        </div>
      </Frame>
      <Frame id="composer-paused" title="Composer — a paused queue">
        <div className="p-4" data-preview="queue-paused">
          <StoreProvider store={composerPaused}>
            <PaneProvider
              scope={{
                paneId: 'preview-queue' as never,
                view: { kind: 'conversation', session: COMPOSER_SESSION_KEY } as never,
                sessionKey: COMPOSER_SESSION_KEY,
              }}
            >
              <MessageQueue />
            </PaneProvider>
          </StoreProvider>
        </div>
      </Frame>
      </>}

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[380px_1fr]">
        {/* The two right-dock panels, at the width the dock actually gives
            them — a panel judged at full width is not the panel. */}
        <Frame id="panel-changes" title="Side panel — Changes">
          <div className="h-[420px]">
            <PaneProvider
              scope={{
                paneId: 'preview' as never,
                view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never,
                sessionKey: PREVIEW_SESSION_KEY,
              }}
            >
              <StoreProvider store={compactChangesStore}><ChangesView /></StoreProvider>
            </PaneProvider>
          </div>
        </Frame>
        <Frame id="panel-changes-shape" title="Side panel — Changes, stage and discard">
          <div className="h-[420px]">
            <PaneProvider
              scope={{
                paneId: 'preview' as never,
                view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never,
                sessionKey: PREVIEW_SESSION_KEY,
              }}
            >
              <StoreProvider store={shapeChangesStore}><ChangesView /></StoreProvider>
            </PaneProvider>
          </div>
        </Frame>
        <Frame id="panel-trajectory" title="Side panel — Trajectory">
          <div className="h-[420px]">
            <PaneProvider
              scope={{
                paneId: 'preview' as never,
                view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never,
                sessionKey: PREVIEW_SESSION_KEY,
              }}
            >
              <TrajectoryView />
            </PaneProvider>
          </div>
        </Frame>
        <Frame id="panel-agents" title="Side panel — Agents">
          <div className="h-[420px]">
            <PaneProvider
              scope={{
                paneId: 'preview' as never,
                view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never,
                sessionKey: PREVIEW_SESSION_KEY,
              }}
            >
              <StoreProvider store={compactAgentsStore}><AgentsView /></StoreProvider>
            </PaneProvider>
          </div>
        </Frame>
        <Frame id="panel-activity" title="Side panel — Activity, this week's audit">
          <div className="h-[420px]">
            <PaneProvider
              scope={{
                paneId: 'preview' as never,
                view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never,
                sessionKey: PREVIEW_SESSION_KEY,
              }}
            >
              <ActivityView />
            </PaneProvider>
          </div>
        </Frame>
        <Frame id="panel-changes-quote" title="Side panel — Changes, quote a diff line">
          <div className="h-[420px]">
            <PaneProvider
              scope={{
                paneId: 'preview' as never,
                view: { kind: 'conversation', session: PREVIEW_SESSION_KEY } as never,
                sessionKey: PREVIEW_SESSION_KEY,
              }}
            >
              <StoreProvider store={quoteChangesStore}><ChangesView /></StoreProvider>
            </PaneProvider>
          </div>
        </Frame>
        <Frame id="project-flows" title="Project — its flows">
          <div className="p-4">
            <ProjectFlows root={PREVIEW_ROOT} current />
          </div>
        </Frame>
        <Frame id="flow-status" title="Flow — run status, interrupted check">
          <div className="p-4">
            <FlowRunStatus
              execution={{
                version: 2, id: 'run-preview', goal: PREVIEW_ROOM, document: { format: 'agents', flow: { version: 2, name: 'Fix and review', inputs: [], roles: [], rules: [], seed: { role: 'verify', title: 'Check the fix' }, messaging: 'board-only', wait: 240 } },
                state: 'stalled',
                rounds: [{ n: 2, role: 'verify', cards: [7], seats: [], evidence: [], state: 'running', cause: 'x' }],
                operations: [{ key: 'check:2:0', kind: 'check', state: 'uncertain', card: 7, seat: null }],
                legacyRun: null, reason: 'This check was interrupted. Inspect its effects, then choose Run again.',
              }}
            />
          </div>
        </Frame>
        <Frame id="project-checks" title="Project — its checks">
          <div className="p-4">
            <ProjectChecks root={PREVIEW_ROOT} />
          </div>
        </Frame>
        <Frame id="project-triggers" title="Project — its triggers">
          <div className="p-4">
            <ProjectTriggers root={PREVIEW_ROOT} />
          </div>
        </Frame>
      </div>

      {new URLSearchParams(window.location.search).has('compact-panels') && <CompactPanelFrames />}

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-[380px_1fr]">
        {/* The sidebar at its real width, on the plate it really sits on:
            the right edge only reads true against the column's own ground. */}
        <Frame id="sidebar-column" title={`Sidebar — ${FRAME.sidebar.width}px column`}>
          <div
            className="h-[720px]"
            style={{ width: FRAME.sidebar.width, background: 'var(--hd-sidebar-plate, transparent)' }}
          >
            <Mount with={SIDEBAR_VARIANT_PARAM === 'open-search'
              ? sidebarOpenSearchStore
              : SIDEBAR_VARIANT_PARAM === 'folderless' ? sidebarFolderlessStore
              : SIDEBAR_VARIANT_PARAM === 'projects-search-before'
              ? sidebarProjectsSearchBeforeStore
              : SIDEBAR_VARIANT_PARAM === 'projects-search'
                ? sidebarProjectsSearchStore
                : SIDEBAR_VARIANT_PARAM === 'projects' ? sidebarProjectsStore : store}>
              <Sidebar
                onOpenSettings={() => {}}
                onOpenTeams={() => {}} onOpenAgents={() => {}}
                onOpenUsage={() => {}}
                onBrowseFolders={() => {}}
                onSignIn={() => {}}
                onSearch={() => {}}
              />
            </Mount>
          </div>
        </Frame>
        {SIDEBAR_VARIANT_PARAM === 'compact' && <Frame id="sidebar-compact" title="Sidebar — 200px column">
          <div className="h-[720px]" style={{ width: 200, background: 'var(--hd-sidebar-plate, transparent)' }}>
            <Sidebar
              onOpenSettings={() => {}}
              onOpenTeams={() => {}} onOpenAgents={() => {}}
              onOpenUsage={() => {}}
              onBrowseFolders={() => {}}
              onSignIn={() => {}}
              onSearch={() => {}}
            />
          </div>
        </Frame>}
        {SIDEBAR_VARIANT_PARAM === 'no-folder' && <Frame id="sidebar-no-folder" title="Sidebar — no project folder">
          <div className="h-[540px]" style={{ width: FRAME.sidebar.width, background: 'var(--hd-sidebar-plate, transparent)' }}>
            <Mount with={sidebarNoFolderStore}>
              <Sidebar
                onOpenSettings={() => {}}
                onOpenTeams={() => {}} onOpenAgents={() => {}}
                onOpenUsage={() => {}}
                onBrowseFolders={() => {}}
                onSignIn={() => {}}
                onSearch={() => {}}
              />
            </Mount>
          </div>
        </Frame>}
        <div className="col-span-full"><Frame id="goal-roster" title="Goal — state, roster and channel">
          <div className="h-[540px]">
            <TeamStandaloneFrame room={PREVIEW_GOAL.goal.id} />
          </div>
        </Frame></div>
        <div className="col-span-full"><Frame id="goal-triggered" title="Goal — opened by a trigger">
          <div className="h-[540px]">
            <TeamStandaloneFrame key={goalScene} room={PREVIEW_TRIGGER_GOAL.goal.id} />
          </div>
        </Frame></div>
        <div className="col-span-full"><Frame id="goal-scheduled" title="Goal — opened by a schedule, named by its local run time">
          <div className="h-[540px]">
            <TeamStandaloneFrame room={PREVIEW_SCHEDULED_GOAL.goal.id} />
          </div>
        </Frame></div>
        {/* A front-door start's own header meta: a pinned revision ("at
            a1b2c3d on branch feature"), a diff or working-tree's label alone
            (no head to repeat), or a person's own stop line — all read off
            `flowExecutions`, never fetched, so the "flow scene" Dial above
            is what moves this frame. */}
      <div className="col-span-full"><Frame id="goal-front-door" title="Goal — a front-door start's pinned revision or stop line">
          <div className="h-[540px]">
            <TeamStandaloneFrame key={flowScene} room={PREVIEW_FLOW_GOAL.goal.id} overview />
          </div>
        </Frame></div>
      </div>

      {/* Full width, like every other Settings frame on this page — the same
          two-column grid above has exactly four cells (2×2) for its sidebar
          and three Goal frames; a fifth item auto-placed into it lands back
          in the 380px sidebar column, not the wide one, which is what
          crushed this frame's own text to one word a line. */}
      <Frame id="settings-library" title="Library">
        <div className="h-[540px]">
          <CurrentPagePreview page={{kind:'library',section:'skill'}} />
        </div>
      </Frame>
      {SHOW_LIBRARY_OPTIONS && <LibraryDevFrames />}
      {SHOW_LIBRARY_OPTIONS && <LibraryOptionFrames />}
      <Frame id="settings-appearance" title="Settings › Appearance">
        <div className="p-4">
          <AppearanceSection />
        </div>
      </Frame>

      <Frame id="tables-family" title="Tables: the family"><div className="p-4"><TablesFamily /></div></Frame>
      <SettingsFrames />
      <McpTestFrames />
      {new URLSearchParams(window.location.search).has('runtime-start') && <RuntimeStartFrames />}
      <Frame id="typography-cjk" title="CJK — reading text and controls">
        <CjkSpecimen />
      </Frame>
      <GoalFrames />
      <RunAgainFrames />
      <StopRunDialogFrames scene={STOP_RUN_DIALOG_STATES.find(one => one === new URLSearchParams(window.location.search).get('stop-run-dialog'))} />
      <TranscriptFrames />
      <PanelFrames />
      <CoverageFrames />
      <GitGatewayFrames />
      {SHOW_SIDE_BY_SIDE && <SideBySideFrames />}
      {new URLSearchParams(window.location.search).has('run-inspector') && <RunInspectorFrames />}
      {new URLSearchParams(window.location.search).has('flow-graph') && <FlowGraphFrames />}
      {new URLSearchParams(window.location.search).has('run-controls') && <RunControlsFrames variant={ABANDON_VARIANTS.find((one: AbandonVariant) => one === new URLSearchParams(window.location.search).get('abandon')) ?? null} />}
      {new URLSearchParams(window.location.search).has('teams-page') && <TeamsPageFrames />}
      {new URLSearchParams(window.location.search).has('sidebar-structure') && <SidebarStructureExample />}
      {new URLSearchParams(window.location.search).has('team-record') && <TeamRecordFrames />}
      {new URLSearchParams(window.location.search).has('team-overview') && <TeamOverviewFrames />}
      {new URLSearchParams(window.location.search).has('stop-run') && <StopRunFrames scene={STOP_RUN_STATES.find(one => one === new URLSearchParams(window.location.search).get('stop-run')) ?? 'running'} />}
      {SHOW_COMPOSER_SLOTS && <ComposerSlotsFrames />}
      {SHOW_NOTICE_PLACEMENT && <NoticePlacementFrames />}
    </div>
  )
}

// The effect is a sibling of the catalogue so every focused early return keeps
// theming without subscribing the catalogue parent to the whole store.
const Preview = () => <><PreviewTheme /><PreviewContent /></>

/** An audited Run frame mounts only its own synthetic data, like the Brief dialog. */
const RunPreview = () => {
  useTheme()
  const params = new URLSearchParams(window.location.search)
  if (params.has('run-shapes')) return <RunShapesFrame scene={SHAPE_SCENES.find(one => one === params.get('run-shapes')) ?? 'comparison'} count={Number(params.get('count') ?? 3)} standalone={params.has('standalone')} />
  if (params.has('run-dock')) return <RunDockFrame older={params.has('older')} />
  if (params.has('run-again')) return <RunAgainExample opened scene={RUN_AGAIN_STATES.find(one => one === params.get('run-again')) ?? 'default'} />
  if (params.has('run-ending-rig')) return <RunEndingRigFrames />
  return <><RunViewFrames />{params.has('run-inspector') && <RunInspectorFrames />}</>
}

const PluginJobFrames = lazy(async () => ({ default: (await import('./plugin-jobs-fixture')).PluginJobFrames }))

/** Focused browser contracts opt in; the complete catalogue remains the default. */
const IsolatedPreview = () => {
  const params = new URLSearchParams(window.location.search)
  let frames
  if (params.has('team-record')) frames = <TeamRecordFrames />
  else if (params.has('flow-graph')) frames = <FlowGraphFrames />
  else if (params.has('team-overview')) frames = <TeamOverviewFrames />
  else if (params.has('sidebar-structure')) frames = <SidebarStructureExample />
  else if (params.has('teams-page')) frames = <TeamsPageFrames />
  else if (params.has('run-controls')) frames = <RunControlsFrames variant={ABANDON_VARIANTS.find(one => one === params.get('abandon')) ?? null} />
  else if (params.has('run-inspector')) frames = <RunInspectorFrames />
  else if (params.has('side-by-side')) frames = <SideBySideFrames />
  else if (params.has('composer-slots')) frames = <ComposerSlotsFrames />
  else if (params.has('plugin-jobs')) frames = <Suspense fallback={null}><PluginJobFrames /></Suspense>
  else throw new Error('Unknown isolated preview: name a supported fixture')
  return <div className="min-h-full bg-background p-4 text-foreground">
    <PreviewTheme />
    <PreviewAppearanceControls compact />
    {frames}
  </div>
}

const container = document.getElementById('root')
if (!container) throw new Error('#root is missing from preview.html')

const TablesPreview = () => {
  useTheme()
  return <div className="bg-background p-4 text-foreground"><Frame id="tables-family" title="Tables: the family"><div className="p-4"><TablesFamily /></div></Frame></div>
}


const PublicationPreview = () => {
  useTheme()
  return <ReviewPublicationFrames />
}

const RefusedUndoPreview = () => {
  const theme = useTheme()
  return <div data-frame-id="undo-refused" className="h-screen bg-background">
    <PaneColumn inset="reading" page>
      <CatalogueRefusedUndo theme={theme} />
    </PaneColumn>
  </div>
}

const FindingsPreview = () => {
  useTheme()
  return <div className="min-h-screen bg-background p-4 text-foreground"><FindingFrames scene={new URLSearchParams(window.location.search).get('findings')} /></div>
}

const siteSceneParam = new URLSearchParams(window.location.search).get('site-scene') ?? ''
const siteScene = isSceneName(siteSceneParam) ? siteSceneParam : null
/** A stable native specimen for guides mutation tests; empty optional app cards stay omitted. */
const GuidesFixPreview = () => {
  useTheme()
  return <div data-frame-id="guides-fix" className="w-64 max-w-full p-4">
    <ToolSection label="Background tasks"><EmptyState tight title="Nothing to list" description="This runtime keeps no background task list." /></ToolSection>
  </div>
}
/* Guides draw over every route: each `Frame` is a page of its own, and a
   route without frames is one page. Alt+G steps through the modes. */
const PreviewGuides = () => {
  useGuides(() => {
    const frames = [...document.querySelectorAll('[data-frame-id]')].filter((one) => !one.parentElement?.closest('[data-frame-id]'))
    return frames.length ? frames : [container.firstElementChild ?? container]
  })
  return null
}

/* A scene from the review board names the clicks that reach its state. */
const SceneSteps = () => {
  useEffect(() => {
    const steps = requestedSteps()
    const controller = new AbortController()
    if (steps) void runSceneSteps(steps, controller.signal)
    return () => controller.abort()
  }, [])
  return null
}

const previewQuery = new URLSearchParams(window.location.search)
const readingStudy = previewQuery.get('reading-study') === 'on'
const collaboration = readingStudy || previewQuery.get('collaboration') === 'on'
if (readingStudy) document.body.dataset.hdReading = 'compact'

installOverlayScrollbarTracking()
createRoot(container).render(
  <StrictMode>
    <PreviewGuides />
    <SceneSteps />
    <StoreProvider store={store}>
      <LeftColumnLayout.Provider value={readingStudy ? 'stacked' : 'standard'}>
      <CollaborationSidebar.Provider value={collaboration}>
      <GoalBudgetDetail.Provider value={readingStudy}>
      <SignInMode.Provider value="embedded">
        {SHOW_NARROW_OVERVIEW ? <TeamOverviewPreview /> : new URLSearchParams(window.location.search).has('desk-account') ? <HarnessDeskAccountPreview /> : new URLSearchParams(window.location.search).has('lead-synthetic') ? <LeadFrames />
          : new URLSearchParams(window.location.search).has('lead-chat') ? <LeadChatFrames />
          : new URLSearchParams(window.location.search).has('guides-fix') ? <GuidesFixPreview />
          : new URLSearchParams(window.location.search).has('issue-1675') ? <Issue1675Frames /> : siteScene
          ? <SiteScene name={siteScene} theme={new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'} motion={new URLSearchParams(window.location.search).get('motion') === 'reduce' ? 'reduce' : undefined} />
          : new URLSearchParams(window.location.search).has('flows-page')
            ? <FlowsDestinationFixture />
          : new URLSearchParams(window.location.search).has('race-entry')
            ? <RaceEntryFrames />
          : new URLSearchParams(window.location.search).has('repository-states')
          ? <RepositoryStatesPreview />
          : new URLSearchParams(window.location.search).has('repository-menu-repairs')
          ? <RepositoryMenuRepairsPreview />
          : new URLSearchParams(window.location.search).has('optional-judge')
          ? <OptionalJudgeFrame />
          : new URLSearchParams(window.location.search).has('workspace-recovery')
          ? <WorkspaceRecoveryPreview />
          : new URLSearchParams(window.location.search).has('team-start')
          ? <TeamStartFrames />
          : new URLSearchParams(window.location.search).has('tile-browsers')
          ? <TileBrowserFrames />
          : new URLSearchParams(window.location.search).has('team-words-repairs')
          ? <TeamWordsRepairPreview scene={new URLSearchParams(window.location.search).get('team-words-repairs') === 'wrap' ? 'wrap' : 'overview'} />
          : new URLSearchParams(window.location.search).has('shape-graph')
          ? <ShapeGraphFrames />
          : new URLSearchParams(window.location.search).has('header-status')
          ? <HeaderStatusFrames />
          : new URLSearchParams(window.location.search).has('runtime-cost')
          ? <RuntimeCostPreview />
          : new URLSearchParams(window.location.search).has('native-servers')
          ? <NativeServersPreview />
          : new URLSearchParams(window.location.search).get('frame-wall') === 'left-work-pattern'
          ? <LeftColumnWorkProbe />
          : new URLSearchParams(window.location.search).get('frame-wall') === 'left-column'
          ? <LeftColumnProbe />
          : new URLSearchParams(window.location.search).get('frame-wall') === 'settings-middle'
          ? <SettingsNavigationProbe />
          : new URLSearchParams(window.location.search).has('conversation-defaults')
          ? <ConversationDefaultsPreview />
          : new URLSearchParams(window.location.search).has('walkthrough')
          ? <WalkthroughFrames selected={new URLSearchParams(window.location.search).get('walkthrough') || null}
              narrow={new URLSearchParams(window.location.search).has('narrow')} />
          : new URLSearchParams(window.location.search).has('merge-back')
          ? <MergeBackFrames selected={new URLSearchParams(window.location.search).get('merge-back') || null} />
          : new URLSearchParams(window.location.search).has('conflict-view')
          ? <ConflictViewFrames selected={new URLSearchParams(window.location.search).get('conflict-view') || null} />
          : new URLSearchParams(window.location.search).has('place-questions') ? <PlaceQuestionFrames />
          : new URLSearchParams(window.location.search).has('session-worktrees')
          ? <SessionWorktreeFrames selected={new URLSearchParams(window.location.search).get('session-worktrees') || null} />
          : new URLSearchParams(window.location.search).has('git-gateway')
          ? <GitGatewayFrames selected={new URLSearchParams(window.location.search).get('git-gateway')} />
          : new URLSearchParams(window.location.search).has('mcp-test')
          ? <McpTestPreview />
          : new URLSearchParams(window.location.search).has('library-updates')
          ? <LibraryUpdateFrames />
          : new URLSearchParams(window.location.search).has('library-github')
          ? <LibraryGithubFrames />
          : new URLSearchParams(window.location.search).has('frame-wall')
          ? <FrameWall />
          : new URLSearchParams(window.location.search).has('team-frame')
          ? <TeamFrame />
          : new URLSearchParams(window.location.search).has('inapplicable-actions')
          ? <InapplicableActionsFrames />
          : new URLSearchParams(window.location.search).has('flow-canvas')
          ? <FlowCanvasFrames />
          : new URLSearchParams(window.location.search).has('release-stills')
          ? <ReleaseStills />
          : new URLSearchParams(window.location.search).has('readme-race')
          ? <ReadmeRace />
          : new URLSearchParams(window.location.search).has('readme-tile')
          ? <ReadmeTile />
          : new URLSearchParams(window.location.search).has('site-run')
          ? <SiteRunPreview />
          : new URLSearchParams(window.location.search).has('finished-board')
          ? <FinishedBoardFrames />
          : new URLSearchParams(window.location.search).has('reviewed-board')
          ? <ReviewedBoardFrames />
          : new URLSearchParams(window.location.search).has('board-list')
          ? <BoardListFrames />
          : new URLSearchParams(window.location.search).has('tables')
          ? <TablesPreview />
          : new URLSearchParams(window.location.search).has('undo-refused')
          ? <RefusedUndoPreview />
          : new URLSearchParams(window.location.search).has('project-polish')
          ? <ProjectPolishFrame />
          : new URLSearchParams(window.location.search).has('faults')
          ? <FaultFrames />
          : new URLSearchParams(window.location.search).has('notices')
          ? <NoticesFrame />
          : new URLSearchParams(window.location.search).has('findings')
          ? <FindingsPreview />
          : new URLSearchParams(window.location.search).has('agent-brief')
          ? <AgentBriefFrames />
          : new URLSearchParams(window.location.search).has('proposed-plan')
          ? <ProposedPlanFrames />
          : new URLSearchParams(window.location.search).has('comparison-verdict')
          ? <ComparisonVerdictPreview />
          : new URLSearchParams(window.location.search).has('read-ceiling')
          ? <ReadCeilingFrames />
          : new URLSearchParams(window.location.search).has('carry-on')
          ? <CarryOnFrames />
          : new URLSearchParams(window.location.search).has('turn-errors')
          ? <TurnErrorFrames />
          : new URLSearchParams(window.location.search).has('fold-long-turns')
          ? <FoldLongTurnFrames />
          : new URLSearchParams(window.location.search).has('end-card')
          ? <EndCardFrames />
          : new URLSearchParams(window.location.search).has('idle-stop')
          ? <IdleStopFrames />
          : new URLSearchParams(window.location.search).has('quiet-runs')
          ? <QuietRunFrames />
          : previewQuery.has('machines')
          ? <MachinesFrames />
          : new URLSearchParams(window.location.search).has('computer-use')
          ? <ComputerUseFrames />
          : new URLSearchParams(window.location.search).has('typed-answers')
          ? <TypedAnswerFrames />
          : new URLSearchParams(window.location.search).has('network-access')
          ? <NetworkAccessFrames />
          : new URLSearchParams(window.location.search).has('plugin-step')
          ? <PluginStepFrames />
          : new URLSearchParams(window.location.search).has('empty-browser')
          ? <EmptyBrowserFrames />
          : new URLSearchParams(window.location.search).has('subagent-flow')
          ? <SubagentFlowFrames />
          : new URLSearchParams(window.location.search).has('cli-install')
          ? <CliInstallFrame />
          : new URLSearchParams(window.location.search).has('runtime-start-only')
          ? <RuntimeStartFrames />
          : new URLSearchParams(window.location.search).has('installed-agents')
          ? <InstalledAgentsFrames />
          : new URLSearchParams(window.location.search).has('review-publication')
          ? <PublicationPreview />
          : new URLSearchParams(window.location.search).has('run-dialog')
          ? <RunDialogFrame dialog={new URLSearchParams(window.location.search).get('run-dialog')} />
          : new URLSearchParams(window.location.search).has('flow-brief')
          ? <FlowBriefDialog scene={(BRIEF_SCENES.find((one) => one === new URLSearchParams(window.location.search).get('flow-brief')) ?? 'empty') as BriefScene} />
          : new URLSearchParams(window.location.search).has('flow-overlay') ? <FlowOverlayFrames />
          : ['run-shapes', 'run-view', 'run-again', 'run-ending-rig', 'run-dock'].some(one => new URLSearchParams(window.location.search).has(one)) ? <RunPreview /> : new URLSearchParams(window.location.search).has('isolate') ? <IsolatedPreview /> : <Preview />}
      </SignInMode.Provider>
      </GoalBudgetDetail.Provider>
      </CollaborationSidebar.Provider>
      </LeftColumnLayout.Provider>
    </StoreProvider>
  </StrictMode>,
)

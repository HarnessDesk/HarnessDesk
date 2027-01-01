import type { ScanProgress } from '@harnessdesk/protocol'
import type { BrowserPageSize } from '@harnessdesk/protocol'
import type { DeskFeature, DeskFeatureState } from '@harnessdesk/protocol'
import { activeSegmentKey, canSwitchConversation, conversationHistory, conversationPanels, conversationRows, rowSegmentKey, segmentKey } from './conversation'
import type { ConversationLineage } from '@harnessdesk/protocol'
import type { Intent } from '@harnessdesk/protocol'
import { sanitizeText } from '../lib/sanitize'
import { personIdleMs } from '../lib/person-used'
import { ownCheckouts, putAway } from '../lib/wrap-draft'
import { sessionVisible } from './session-visible'
import { AdjacentReadChanges, preserveAdjacentLocal, reconcileAdjacentRead } from './adjacent-read'
import { commitsLeft, type CommitsLeft } from '../lib/commits-left'
import { comparisonMergeOf } from '../lib/comparison-merge'
import { isChatFolder, projectActionFolder, readChatsPreferences, recentWorkspace, requiresWorkspaceOpen, workspaceFolderAt, workspaceForActions } from '../lib/chats'
import { groupByProject, newSessionRootOf, projectGroupRootOf, seatProjectsOf, type ProjectGroup } from '../lib/projects'
import { isRuntimeNotRegistered, RUNTIME_NOT_ADDED } from '../lib/session-unavailable'
import { copyFolderFor } from '../lib/session-worktree'
import { browserRunUrl, decodeTerminalChunk, firstLocalUrl, lastPrintedLine, refusedServerListen } from '../lib/conversation-servers'
import { cacheTextSize, cachedTextSize, isTextSize, stepTextSize, type TextSize } from '../lib/text-size'
import { applicableLevels, draftCarriedOf, readCarriedLevels, withCarriedLevel } from '../lib/carried-levels'
import { readLastModels, startingModel, withLastModel } from '../lib/last-models'
import { selectedChoice } from '../lib/options'
import { defaultsFolder, startKey, withoutStartsOf, type StartModel } from '../lib/agent-default'
import { draftApprovalsOf, draftApprovalsProject, draftStartFolder, hostApprovalsIn, sessionProjectOf, withStartingApprovals, type HostApprovals } from '../lib/folder-approvals'
import { isGitNotInstalled } from '../lib/git-view'
import { canIsolateDraft, keepsWorkspacePlace } from '../lib/draft-isolation'
import { automaticWorktreeName, messageText } from '../lib/worktree-branch'
import { askedAgain, isMessageOwner, keptKey, keptOwner, madeFrom, madePlace, readDraftWorktrees, newWindowName, sameChoice, savedOwner, windowName, type DraftWorktree } from '../lib/draft-worktree'
import { agentAnswered, asksQuestion, browserProfileSession, sameWorkspaceFolderIdentity, namingOpeningOf, isBrowserProfile, sessionBrowserProfile, recommendedOptionValues, refuseOptionValue, leftToChoose, sessionModel, supersededUsageNotices, USAGE_CROSSING_KIND } from '@harnessdesk/protocol'
import { createLeadState, type LeadState } from './lead'
import { createAssistantsState } from './assistants'
import { createPhoneState } from './phone'
import { createSeatCarryOnState } from './seat-carry-on'
import { readDiffPrefs } from '../editor'
import { effectiveWindowMode, sameFileDocument, isDirtyDocument, type FileTransfer, type EditorLineTarget } from '../editor'
import { filePathInRoot } from '../lib/file-link'
import { lineNotes } from '../lib/line-notes'
import { availableDestinationHistory, destinationAvailable, destinationOf, leaveSettingsDestination, sameDestination, visitDestination, stepDestination, type PageDestination, type WorkView, type DestinationHistory } from './destinations'
import { emptyLibraryView, type LibraryViewSection, type LibraryViewState } from './library-views'
import { FRAME } from '../design/frame'
import { measureSessionFolders, missingSessionFolder, sessionFolderRecord } from '../lib/session-folders'
import { conversationFolder, terminalCwdForSnapshot } from '../lib/terminal-scope'
import { type TeamChatLayout, type TeamFramePage } from './layout'
import { replaceTeamPayload } from './workbench'
import { settleConversationTool, conversationToolContext, fixedToolRefusal, forgetFrameSubject, supportsFixedTool, admitFixedTool, chooseSubjectTool, addSubjectToolTab, closeWorkToolTab as closeToolTab, selectWorkToolTab as selectToolTab, toolOf, revealFixedTool, type WorkTool } from './frame-tools'
import { activeView, fixedSubject, isolateSessionBrowserProfiles, normalizeFixedWorkbench, withoutSessionBrowser } from './workbench'
import { readTeamsPrefs, teamListRow } from '../lib/teams-list'
import { HeardTranscript, turnHolds } from './heard-transcript'
import { factsOf, transcriptBodyFingerprint, transcriptFingerprint, transcriptSessionFingerprint, withListFactsOf } from './transcript-fingerprint'
import { teamsInput } from '../lib/teams-snapshot'
import { roomFoldersGone } from '../lib/room-folders'
import {
  CARRY_ON_PREFERENCE,
  HOST_APPROVALS_FOLDERS_PREFERENCE,
  HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE,
  HOST_APPROVALS_OPTION_ID,
  carryOnPolicyOf,
  type CarryOnDecision,
  type CarryOnIncidentView,
  type CarryOnKey,
  type CarryOnPolicy,
  DEFAULT_QUESTION_WAIT,
  QUESTION_WAIT_PREFERENCE,
  questionWaitOf,
  type QuestionWait,
  JOB_WAKE_PREFERENCE,
  jobWakeOf,
  NAME_CHATS_PREFERENCE,
  INDEPENDENT_AGENTS_PREFERENCE,
  agentPairKey,
  independentAgentsOf,
  nameChatsOf,
  ARCHIVE_WORKTREE_PREFERENCE,
  DEFAULT_ARCHIVE_WORKTREE,
  archiveWorktreeOf,
  type ArchiveWorktreeMode,
  mergeRead,
  canonicalTranscriptBody,
  PendingConversationNotices,
  PendingTranscript,
  APPROVAL_EXPIRED,
  networkDestination,
  readRuntimeNotices,
  runtimeNoticeKey,
  orderTasks,
  reduceSession,
  sessionKey,
  titledAs,
  sessionIndexCursorOf,
  sessionIndexCompare,
  splitSessionKey,
  typedUserText,
  type AccountStatus,
  type ExtensionEvent,
  type PluginInstance,
  type BackgroundTask,
  type BoardEvidence,
  type CheckUnseen,
  type SeatRecord,
  type ProjectChecks,
  type AgentEntry,
  type AgentEvent,
  type TranscriptWatermark,
  type AgentItem,
  type AgentOrigin,
  type ApprovalDecision,
  type ApprovalId,
  type CapabilityContribution,
  type CapabilityGrant,
  type ConfigOption,
  type ContributionKind,
  findOption,
  type GrantView,
  type EditorDocument,
  type EditorEvent,
  type MachineSeating,
  type ModelInfo,
  type NoticeLevel,
  type McpServer,
  type OptionValue,
  type ReviewRequest,
  type ScopeQuery,
  type CommandAsk,
  type PhoneCardAsk,
  type RuntimeCatalog,
  type RuntimePlugin,
  type SeatFix,
  type SeatPlan,
  type LedgerQuery,
  type LedgerReport,
  type PlanEntry,
  type PlanRead,
  type PlanReadParams,
  type PlanSetInput,
  type RateLimits,
  type UsageReport,
  type RuntimeHealth,
  type AgentRegisterRequest,
  type AcpRegistryCatalogInfo,
  type AgentTemplateInfo,
  type InstallInfo,
  type InstallationCheck,
  type RunsUnseen,
  type WorktreeFate,
  type RuntimeId,
  type RuntimeInboxEntry,
  type Session,
  type Turn,
  type TurnId,
  type SessionQueue,
  type PersonNotice,
  type SessionId,
  type SessionKey,
  type SessionSettings,
  type SessionDeletion,
  type SessionSummary,
  type WorkspaceEntry,
  type WorkspaceFolderBinding,
  type WorkspaceSelection,
  type TeamInbound,
  type TeamPeerInfo,
  type TeamSnapshotOrder,
  type TeamState,
  type TriggerArmPreview,
  type TriggerDecision,
  type TriggerDecisionsPage,
  type TriggerUnconfirmedStop,
  type TriggerGoalStatus,
  type TriggerMode,
  type TriggerHistoryPage,
  type TriggerPreferences,
  type McpStartsView,
  type NewSignIn,
  type PluginSecretWrite,
  type BrowserSitesChange,
  type BrowserSitesView,
  type TriggerProjectView,
  type TriggerView,
  type FlowDryRun,
  type FlowEntry,
  type FlowCheckAttempt,
  type FlowCheckAttempts,
  type FlowExecution,
  type ReviewCandidate,
  type FlowFile,
  type FlowOrigin,
  type FlowPreview,
  type FlowRunOptions,
  type FlowUpdatePreview,
  type FlowUpdateResult,
  type CarryFindingsInput,
  type CeilingLevel,
  type FindingDetailPage,
  type FindingRunView,
  type FindingPublicationsView,
  type FindingView,
  type FlowRun,
  type FlowExecutionSummary,
  type FlowSeat,
  type SeatStart,
  type SeatStarts,
  type GoalCreateInput,
  type GoalId,
  type GoalReceipt,
  type GoalSeatRequest,
  type GoalView,
  type HostParams,
  type HostResult,
  type Lane,
  type LanePreferences,
  type SessionPointer,
  type WrapChoices,
  type WrapPreview,
  type TerminalSize,
  type UiDecoration,
  type UserContent,
  type WireNotification,
  type InsightQuery,
  type InsightGoalsReport,
  type InsightReport,
  type InsightCompareQuery,
  type InsightComparison,
  type InsightOrderQuery,
  type InsightOrderPreview,
  type Worktree,
  type WorktreeMergeAsked,
  type WorktreeMergeBack,
  type WorktreeMergeSeen,
  type WorktreeMergeState,
  type AgentFieldEdit,
  type AuthoringDocument,
  type AuthoringPending,
  type AuthoringSaveInput,
  type AuthoringSavePreview,
  type AuthoringSaveResult,
  type AuthoringIssue,
  type AuthoringTarget,
  type FlowPolicy,
  type FrontDoorPreview,
  type FrontDoorPreviewInput,
  type StartContext,
  type TriggerDefinition,
  type TriggerSource,
  type WritableAuthoringTarget,
  isBusy,
  isNoticeTurn,
  isStoppable,
  NO_MODELS_AVAILABLE,
} from '@harnessdesk/protocol'

import { staleDefaults, type StaleDefault } from '../lib/composer-slots'
import { accountKey, accountName, agentKeyOf, type AccountPrefs, type AccountPrefsMap } from '../lib/accounts'
import { readAccountPools, type AccountPool } from '../lib/account-pool'
import { invalidateInstalledAgents } from '../lib/first-run'
import { canBeFixedInATerminal, readyInsteadOf } from '../lib/readiness'
import { carryOnInboxTitle, carryOnKept, CARRY_ON_STOPPED_BEFORE, keptCarryOnWords, turnRefusedForBilling } from '../lib/carry-on'
import type { ApprovalResponseResult } from '../lib/needs-you'
import { isAvatarId } from '../lib/avatars'
import { applyProfile, readAppIcon, readProfile, sameProfile, storedProfile, type ProfilePatch } from '../lib/profile'
import { coalesce } from '../lib/coalesce'
import { acceptedFindingEvidence, emptyFindingsState, type FindingFilter, type FindingsListState } from '../lib/findings'
import { openExternal, setDockIcon, type PromptLink } from '../lib/desktop'
import { handOverToComposer, joinBlock } from '../lib/compose'
import { describeQueued, queuedChips, type QueueEdit } from '../lib/queue'
import { matchPromptLinkProject, promptLinkContext, promptLinkRepoText } from '../lib/prompt-link'
import { splitContext, wrapContext } from '../lib/context-envelope'
import {
  readEditorPrefs, editorConversation, updateEditorConversation, openEditorTab, keepEditorTab,
  closeEditorTab, setEditorTabView, readEditorState, persistEditorState,
  type WindowMode, type ExplorerFilter, type EditorConversation, type FileDocumentState, type FileLiveDocumentState, type FileViewMode, type OpenEditorTabOptions,
} from '../editor'
import { readColumnWidths } from '../lib/git-columns'
import { readSystemNotifications } from '../lib/system-notifications'
import { indexedSessionLabel, indexedSessionMatches, labelInWindow, sessionLabel, shortLabel } from '../lib/sessions'
import { laterSaid, runsCounted } from '../lib/runs-unseen'
import { asSentence, countOf, namesOfArchived, wentWithPackages, type Archived } from '../lib/archived'
import { WORKTREES_FOCUS, afterRemoveSaid, worktreesRemoved, worktreesStayed, type WorktreeFacts } from '../lib/worktree-words'
import { seatLabelsOf } from '../lib/seat-names'
import { goalRunOf } from '../lib/goal-run'
import { hasConversation, teamSeats } from '../lib/team-seats'
import { isStale } from '../lib/versions'
import { atWindow } from '../lib/window-return'
import { homeRelativeText, isPathInside } from '../lib/paths'
import { folderRefusal } from '../lib/workspace-recovery'
import { buildHandoff, type Carry } from '../lib/handoff'
import { livePlanEdits, withPlanEdit, type PlanEdit } from '../lib/plan-edits'
import type { Todo } from '../lib/todos'
import type { MergeBackSeen } from '../lib/merge-back'
import { recordedTeamRange } from '../lib/team-changes'
import { crossings, toastName, usageAccount } from '../lib/usage-alerts'
import { explainedBySignIn } from '../lib/sign-in-refusal'
import { BrowserTileRegistry, browserProfileKey, type BrowserTileMount } from '../lib/browser-tiles'
import { focusTile, fromStored, toStored, type SideBySideState } from '../lib/side-by-side'
import { anyOpened, blockedWords, matchesAgentDefinition, refusalOf, sameAgentsWorkspace, seatAgentKey } from '../lib/agents'
import { TeamInbox, waitingDecisionOf } from '../lib/team-inbox'
import { kept as keptInInbox, repeated as repeatedInInbox, markedRead, readInbox, type InboxEntry } from '../lib/inbox'
import {
  classifyNotice,
  contentKeyFor,
  afterDismiss,
  type NoticeIdentity,
  type NoticePolicy,
  type NoticeSurface,
  readNoticePolicy,
  surfaceFor,
  wasKept,
  withKept,
  withMuted,
  withoutKept,
  withSurface,
} from '../lib/notice-policy'

import {
  close as closePaneIn,
  collapse as collapseIn,
  conversationPane,
  expand as expandIn,
  settleExpansion,
  strayPanels,
  strayTerminals,
  show as showIn,
  findPane,
  focus as focusPaneIn,
  focusedPane,
  emptyView,
  openView as openViewIn,
  panes,
  only as onlyIn,
  sameView,
  addBrowserTab,
  claimBrowser,
  frontDrivenTab,
  browserView,
  duplicateBrowserTab,
  keepBrowserTabs,
  moveBrowserTab,
  drivenBrowserTab,
  patchBrowserTab,
  removeBrowserTab,
  BLANK,
  type BrowserDevice,
  type BrowserTab,
  type BrowserView,
  prune,
  resize as resizeIn,
  sessionOf,
  singleConversation,
  split as splitIn,
  type Layout,
  type Pane,
  type PaneId,
  type PaneView,
  type Split,
} from './layout'
import {
  DOCKS,
  areaVisible,
  sidebarCannotHaveColumn,
  sidebarPlacement,
  activate as activateIn,
  activeTerminal,
  closeEmptyTerminalFrame,
  areaOfMount,
  dockViews,
  resizeDockSplit as resizeDockSplitIn,
  splitDock as splitDockIn,
  areaVisible as areaVisibleIn,
  focusView as focusViewIn,
  findView as findViewIn,
  mountedViews as mountedViewsIn,
  removeAt as removeAtIn,
  viewAt,
  collapseDock as collapseDockIn,
  dock as dockIn,
  emptyWorkbench,
  mountOfTerminal,
  moveView as moveViewIn,
  readWorkbench,
  replaceView as replaceViewIn,
  resizeDock as resizeDockIn,
  rightPanelDrawn,
  tuckTerminalOnResize,
  settle as settleWorkbench,
  terminals as terminalsIn,
  toggleDock as toggleDockIn,
  toggleWorkRail as toggleWorkRailIn,
  togglePageRail as togglePageRailIn,
  swapWorkPane as swapWorkPaneIn,
  undock as undockIn,
  unzoom as unzoomIn,
  visibleInspector,
  zoomArea as zoomAreaIn,
  type AreaId,
  type DockId,
  type MountedId,
  type StackId,
  type Workbench,
  type Zoom,
} from './workbench'
import { defaultArea, permits } from '../panels/views'
import { applyLoginAwaitsCode, applyLoginCompleted, startedLogin, type LoginState } from './login'
import { readCustomPresets, type AgentPreset } from './presets'
import { readHiddenApps } from './app-pages'
import { Transport, transportUrl } from '../lib/transport'
import { requestChangesReveal, requestWorkReveal, type WorkPart } from '../lib/changes-reveal'
import { sayOwnMessage } from '../lib/own-message'
import { HostClockController } from './host-clock'
import type { HostTimeInterval } from '../lib/host-clock'

/** How many decisions Agents may have waiting on composers at once; the oldest give way. */
const AGENT_NOTICE_LIMIT = 6

/** What one account read came back with: a refusal is `failed`, never an empty answer. */
type AccountAnswer = { readonly failed: boolean; readonly status: AccountStatus | null }
type AccountReadOptions = { readonly background?: boolean }
/** An answer kept to be shown, and no proof of who is signed in now. One that lists nobody has nothing to mark. */
const asLastKnown = (status: AccountStatus): AccountStatus =>
  status.accounts.length > 0 && !status.lastKnown ? { ...status, lastKnown: true } : status

/** A failed account read is asked again this soon, then twice as long each time, up to the last. */
const ACCOUNT_RETRY_FIRST_MS = 2_000
/** How long after the person opens or picks a terminal its attach may still take the keyboard. */
const TERMINAL_KEYS_MS = 10_000
/**
 * How long a conversation a person is going through stays on screen before
 * its agent is started for it: longer than a glance on the way to the next
 * one, shorter than it takes to read a reply and decide to answer.
 */
export const READ_DWELL_MS = 1_500
const ACCOUNT_RETRY_LAST_MS = 60_000
const ACCOUNT_READ_TIMEOUT_MS = 10_000

const withQuietSince = <T extends Session | SessionSummary>(session: T, since: number | null): T => {
  if (session.quietSince === (since ?? undefined)) return session
  const { quietSince: _previous, ...rest } = session
  return (since === null ? rest : { ...rest, quietSince: since }) as T
}

const summaryOfSession = (session: Session): SessionSummary => ({
  id: session.id,
  runtime: session.runtime,
  title: session.title ?? null,
  ...(session.named ? { named: true as const } : {}),
  preview: session.preview ?? null,
  cwd: session.cwd,
  ...(session.folderBinding !== undefined ? { folderBinding: session.folderBinding } : {}),
  status: session.status,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  git: session.git ?? null,
  repo: null,
  archived: session.archived ?? false,
})

/**
 * Renderer state.
 *
 * A plain observable store rather than a state library: the host is already the
 * source of truth, so this is a projection with a small amount of view-local
 * state on top. `useSyncExternalStore` reads it, which keeps React 18 concurrent
 * rendering correct without a dependency.
 */

import {
  emptySnapshot,
  defaultRuntimeOf,
  draftIdOf,
  closedTurnFilesKey, withClosedTurnFiles,
  type AppSnapshot,
  type AuditRow,
  type BrowserRunFailure,
  type DraftHandoff,
  type DraftPlace,
  type Notice,
  type NoticeAction,
  type ArchivedRunning,
  type PendingApproval,
  type PolicyRule,
  type RouteInfo,
  type SeatRefusal,
  type StoredCredential,
  type FirstSend,
  type DraftStart,
} from './snapshot'

/** The app-state key the desktop shell also reads (`packages/desktop/electron/keep-running.mjs`). */
export const KEEP_AGENTS_RUNNING_PREFERENCE = 'keepAgentsRunning'

export type {
  AppSnapshot,
  AuditRow,
  DraftHandoff,
  DraftPlace,
  Notice,
  NoticeAction,
  PendingApproval,
  PolicyRule,
  RouteInfo,
  SeatRefusal,
  StoredCredential,
} from './snapshot'
import { Drafts, newSessionDraftKey, UNSCOPED_RECOVERY_KEY, type NewRecoverableDraft, type RecoverableDraft } from './drafts'
import type { DraftStartPlace, FailedStart, StartMade } from '@harnessdesk/protocol'
import { cacheFailedStart, clearCachedFailedStart, pendingFailedStarts } from './failed-start-cache'
import { FirstStart, MESSAGE_RETURNED, SettingsRefused, STARTING_PICK, startNeeds, StartStopped, type DraftPick } from './first-start'
export type { RecoverableDraft } from './drafts'
export { defaultRuntimeOf, emptySnapshot } from './snapshot'

/** Above this, a shell's exit code is 128 plus the signal that ended it. */
const SIGNAL_EXIT = 128

/** How often a running scan's figures are asked for again, at most. */
export const SCAN_REFRESH_MS = 5_000

/** How many folders the list remembers having been asked to forget. */
const FORGOTTEN_FOLDERS_KEPT = 2000

export type UnheldCeilings = 'seat' | 'refuse'

interface TerminalOpenOptions {
  readonly session?: SessionKey
  readonly cwd?: string
  readonly command?: string | readonly string[]
  readonly size?: TerminalSize
  /** Adds the terminal's tab without selecting it: what the person was looking at stays in front. */
  readonly background?: boolean
}

interface EarlyTerminalOutput {
  readonly text: string
  readonly decoder: TextDecoder
  readonly exitCode?: number
}

/**
 * What opening a folder is held to: only the folder a person was shown, and, with `listed`, only one that is still a
 * project. With `atWork` its work comes up, and not a page left open over it. `added` is the person adding a project.
 */
interface ProjectOpening {
  readonly expectedFolder?: WorkspaceFolderBinding | undefined
  readonly listed?: true
  readonly atWork?: true
  /** A person's own choice of this folder, which the host takes as their word that it is the project. */
  readonly chosen?: true
  readonly added?: true
  /** The conversation this was pressed in: the one in front stays there, and the folder's saved panes do not replace it. */
  readonly staysOn?: SessionKey | undefined
}

/** A worktree Run setup asked for and Git is still making. */
interface PendingSetup {
  /** The draft box it was asked for in. */
  readonly box: SessionKey
  /** The start that has taken that box since, and whether it waits for this very worktree. */
  holder?: FirstStart
  awaited?: boolean
}

interface WorkspaceDraft {
  readonly pane: Pane
  readonly handoff: AppSnapshot['draftHandoff']
  readonly id: number
  readonly key: SessionKey
}

interface OpenDraftOptions {
  readonly split?: Split['direction']
  readonly contextPicker?: string
}

/** A saved profile owns its model; recommendations fill only its other controls. */
const draftRecommendations = (options: readonly ConfigOption[], saved: Readonly<Record<string, OptionValue>>) => {
  const values = recommendedOptionValues(options)
  if (options.some(option => option.category === '_profile' && Boolean(saved[option.id]) && !option.disabled
    && refuseOptionValue(option, saved[option.id]!) === null)) {
    for (const option of options) if (option.category === 'model') delete values[option.id]
  }
  return values
}

const NOT_SENT = 'Your message was not sent.'

/** How long the agent may take to answer a pick, or to say what a new chat would start with. */
export const PICK_WAIT_MS = 60_000

/** How long a dialog waits to hear what an agent would start a new conversation on, before it leaves that to the agent. */
export const SEAT_START_WAIT_MS = 4_000

/** How long after an agent failed to say it before a dialog asks it again. */
export const SEAT_START_RETRY_MS = 5_000

/** One agent's answer as a dialog holds it: the value once heard, or when it failed to give one. */
interface HeardStart {
  readonly runtime: string
  readonly cwd: string
  value: SeatStart | null
  failedAt: number | null
  ready: Promise<void>
}

/** Settles when `work` does, or after `ms`, whichever comes first. */
const settledWithin = (work: Promise<unknown>, ms: number): Promise<void> => new Promise((resolve) => {
  const done = () => { clearTimeout(timer); resolve() }
  const timer = setTimeout(done, ms)
  void work.then(done, done)
})

const START_GIT_REFUSAL = 'Could not check this folder’s Git state. Try again, or choose Local.'

/** A message as its conversation shows it before it is on the transcript. */
const sentAs = (input: readonly UserContent[]): FirstSend => {
  const attached = input.filter((part) => part.type !== 'text')
  return { text: messageText(input), ...(attached.length > 0 ? { attached } : {}) }
}

class NoAnswer extends Error { constructor() { super('The agent did not answer.') } }

/** The answer, or `NoAnswer`: a question nobody answers may not hold up a chat for good. */
const answered = <T,>(work: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new NoAnswer()), PICK_WAIT_MS)
  void work.then(resolve, reject).finally(() => clearTimeout(timer))
})

/** A reason that ends as a sentence, so that another one can follow it. */
const ended = (text: string): string => /[.!?…]$/.test(text) ? text : `${text}.`

/** By agent, then by model: the settings kept for that model. */
type ModelDrafts = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, OptionValue>>>>>>

const pickWords = (label: string, value: OptionValue, name: string): string =>
  typeof value === 'boolean' ? `turn ${value ? 'on' : 'off'} ${label}` : `set ${label} to ${name}`

const modelOf = (options: readonly ConfigOption[]): ConfigOption | undefined =>
  options.find((one) => one.category === 'model') ?? options.find((one) => one.id === 'model')

/** The name a list gives a value, or the value itself where it has none. */
const valueName = (option: ConfigOption | undefined, value: OptionValue): string =>
  (option?.type === 'select' ? option.choices.find((one) => one.value === value)?.label : undefined) ?? String(value)

/** Why a pick is not in the list the runtime answered with, to follow a colon. */
const pickRefusal = (options: readonly ConfigOption[], id: string, value: OptionValue): string => {
  const option = findOption(options, id), model = modelOf(options)
  const on = model?.type === 'select' && model.id !== id ? model.choices.find((one) => one.value === model.currentValue)?.label : undefined
  if (!option) return `${on ?? 'the agent'} does not have this setting.`
  if (option.disabled) return option.disabled
  if (option.type !== 'select') return 'the agent left it as it was.'
  const choice = option.choices.find((one) => one.value === value)
  if (!choice) return `${on ?? 'the agent'} does not offer it.`
  if (choice.disabled) return choice.disabled
  return `it stays on ${option.choices.find((one) => one.value === option.currentValue)?.label ?? option.currentValue}.`
}

/** The subject of a message that taking something back failed, and can be tried again. */
const UNDO_FAILED_SUBJECT = 'undo-failed:'

/** One notice's Undo, kept for ⌘Z: the rows it is for, and the toast it was said in. */
interface TakeBack {
  readonly removed: boolean
  readonly rows: Map<SessionKey, Archived>
  subject: string
  /** When a removal can no longer be undone. */
  until?: number
  /** Asked for and not answered yet: it has its place, and nothing to undo so far. */
  pending: boolean
  /** ⌘Z was pressed while it was pending: it is taken back as soon as it is done. */
  wanted: boolean
  /** Asked back and not answered yet. They keep their place, so one that fails is still the next for ⌘Z. */
  readonly going: Set<SessionKey>
}

/** The revision of the Lead's latest reply, 0 before its first. */
const leadReply = (lead: LeadState): number => lead.thread?.messages.reduce((last, message) => message.role === 'assistant' ? message.revision : last, 0) ?? 0

export class AppStore {
  #windowModeChanged = false
  #editorPreferencesLoaded = false
  /** Whether the person has picked the runtime new drafts run as, now or on an earlier launch (`#startOnReadyRuntime`). */
  #runtimePicked = false
  #removedDefault: { runtime: RuntimeId; fallback: RuntimeId | null } | null = null
  readonly #editorChanged = new Set<string>()
  readonly #editorTouched = new Set<string>()
  /** What each conversation has typed and not sent. See `state/drafts`. */
  readonly drafts: Drafts
  /** Waiting messages being changed and not saved, by the chat they wait in (`WaitingMessages`). */
  readonly queueEdits = new Map<string, QueueEdit>()
  #appIconExplicit = false
  #harnessDeskAccountRevision = 0
  #harnessDeskAccountRequested = false
  #captureEpoch = 0
  #captureList = 0
  /**
   * Bumped on a workspace switch or a lost connection: a flow surface binds
   * an in-flight catalogue read, preview or update preview to the value it
   * held when the request began, and discards the reply once this has moved
   * on — the same shape as `#agentsGeneration`, for the same reason a stale
   * preview must read as though it never arrived rather than replace what a
   * newer root or a fresh connection already answered.
   */
  #flowGeneration = 0
  /** Usage pushes land per runtime, before a slow sibling lets the batch reply return. */
  readonly #usageEvents = new Map<RuntimeId, number>()
  /**
   * Counts an agent's removals and additions, so an answer asked for before one is not kept after it. A sync does not
   * count: a request made while the link was down is only sent, and answered, after the sync that reconnecting brings.
   */
  readonly #usageOwners = new Map<RuntimeId, number>()

  #keepCaptureHealth(health: import('@harnessdesk/protocol').CaptureHealth): void {
    if (health.revision < (this.#snapshot.provenanceRevision.get(health.project) ?? -1)) return
    this.#patch({
      captureHealth: new Map(this.#snapshot.captureHealth).set(health.project, health),
      provenanceRevision: new Map(this.#snapshot.provenanceRevision).set(health.project, health.revision),
    })
  }

  async readProvenance(root: string, shas: readonly string[]): Promise<import('@harnessdesk/protocol').ProjectProvenance> {
    const epoch = this.#captureEpoch
    const value = await this.transport.request('provenance/commits', { root, shas })
    if (epoch === this.#captureEpoch) this.#keepCaptureHealth(value.health)
    return value
  }

  readProvenanceSeat(root: string, seat: string): Promise<import('@harnessdesk/protocol').ProvenanceSeatDetail> {
    return this.transport.request('provenance/seat', { root, seat })
  }

  async loadCaptureHealth(root?: string): Promise<void> {
    const epoch = this.#captureEpoch
    const sequence = root === undefined ? ++this.#captureList : this.#captureList
    const before = this.#snapshot.captureHealth
    const values = await this.transport.request('provenance/status', root === undefined ? {} : { root })
    if (epoch !== this.#captureEpoch || (root === undefined && sequence !== this.#captureList)) return
    if (root === undefined) {
      const present = new Set(values.map((value) => value.project))
      const captureHealth = new Map(this.#snapshot.captureHealth)
      const provenanceRevision = new Map(this.#snapshot.provenanceRevision)
      for (const [project, health] of before) {
        if (!present.has(project) && captureHealth.get(project) === health) {
          captureHealth.delete(project)
          provenanceRevision.delete(project)
        }
      }
      this.#patch({ captureHealth, provenanceRevision })
    }
    for (const health of values) this.#keepCaptureHealth(health)
  }

  async setCapture(root: string, enabled: boolean): Promise<import('@harnessdesk/protocol').CaptureHealth> {
    const epoch = this.#captureEpoch
    const health = await this.transport.request('provenance/capture', { root, enabled })
    if (epoch === this.#captureEpoch) this.#keepCaptureHealth(health)
    return health
  }

  async retryCapture(root: string): Promise<import('@harnessdesk/protocol').CaptureHealth> {
    const epoch = this.#captureEpoch
    const health = await this.transport.request('provenance/retry', { root })
    if (epoch === this.#captureEpoch) this.#keepCaptureHealth(health)
    return health
  }

  // -------------------------------------------------------------- intake
  /**
   * A project's own consent revision only ever grows. A `trigger/list` reply
   * carries its own, and `trigger/changed` pushes it independently — a list
   * request started before an arm can land after it, and its older number
   * must not walk the revision back down, which is what a component's
   * `useEffect` on `triggerRevisions[root]` depends on to know to re-read.
   * The host stays authoritative for armed state and history: this counter
   * is invalidation only, never a cache of the view itself.
   */
  #keepTriggerRevision(project: string, revision: number): void {
    if (revision <= (this.#snapshot.triggerRevisions[project] ?? -1)) return
    this.#patch({ triggerRevisions: { ...this.#snapshot.triggerRevisions, [project]: revision } })
  }

  async projectTriggers(root: string): Promise<TriggerProjectView> {
    const view = await this.transport.request('trigger/list', { root })
    // The host names a project by its canonical path; this window may have opened it by another (a symlink).
    const roots = this.#triggerRoots.get(view.project) ?? new Set<string>()
    this.#triggerRoots.set(view.project, roots.add(root))
    this.#keepTriggerRevision(root, view.revision)
    return view
  }

  /** The roots this window read each canonical project's triggers by. */
  readonly #triggerRoots = new Map<string, Set<string>>()

  /**
   * A `trigger/changed` push is news whatever number it carries — a source's
   * status can move without a new consent revision, and the host numbers its
   * journal and its consent apart — so it invalidates by moving each
   * affected revision forward: the project it names, every root this window
   * read that project by, and every one of them for the machine's own
   * controls (no project). Never backwards.
   */
  #triggersChanged(project: string, revision: number): void {
    const keys = project === '' ? [...this.#triggerRoots.values()].flatMap((roots) => [...roots]) : [project, ...(this.#triggerRoots.get(project) ?? [])]
    for (const key of new Set(keys)) this.#keepTriggerRevision(key, Math.max(revision, (this.#snapshot.triggerRevisions[key] ?? 0) + 1))
  }

  previewTrigger(root: string, id: string): Promise<TriggerArmPreview> {
    return this.transport.request('trigger/preview', { root, id })
  }

  async armTrigger(root: string, id: string, token: string): Promise<TriggerView> {
    const view = await this.transport.request('trigger/arm', { root, id, token })
    // The exact new consent revision arrives on `trigger/changed`; bumping
    // ahead of it here only nudges a mounted `ProjectTriggers` to re-read
    // immediately rather than wait for that round trip, and the guard above
    // keeps the eventual real number from ever being walked backwards.
    this.#keepTriggerRevision(root, (this.#snapshot.triggerRevisions[root] ?? 0) + 1)
    return view
  }

  async disarmTrigger(root: string, id: string): Promise<TriggerView> {
    const view = await this.transport.request('trigger/disarm', { root, id })
    this.#keepTriggerRevision(root, (this.#snapshot.triggerRevisions[root] ?? 0) + 1)
    return view
  }

  /** A trigger's source stopped at a gap watches from now: what changed in the gap is skipped, never replayed. */
  async rebaselineTrigger(root: string, id: string): Promise<TriggerView> {
    const view = await this.transport.request('trigger/rebaseline', { root, id })
    this.#keepTriggerRevision(root, (this.#snapshot.triggerRevisions[root] ?? 0) + 1)
    return view
  }

  triggerHistory(root: string, id: string, cursor?: string): Promise<TriggerHistoryPage> {
    return this.transport.request('trigger/history', cursor === undefined ? { root, id } : { root, id, cursor })
  }

  triggerPreferences(): Promise<TriggerPreferences> {
    return this.transport.request('trigger/preferences', {})
  }

  async setTriggerPreferences(revision: number, paused: boolean, dailyUsd: number): Promise<TriggerPreferences> {
    const next = await this.transport.request('trigger/preferences/set', { revision, paused, dailyUsd })
    this.#patch({ triggerPreferences: next })
    return next
  }

  triggerGoal(goal: string): Promise<TriggerGoalStatus | null> {
    return this.transport.request('trigger/goal', { goal: goal as GoalId })
  }

  /** A mention trigger's triage decisions on this machine, its mode, and the work threads it opened. */
  triggerDecisions(root: string, id: string): Promise<TriggerDecisionsPage> {
    return this.transport.request('trigger/decisions', { root, id })
  }

  /** Judge one decision's comment again, as it reads now; an accept in act mode opens work at most once. */
  reevaluateTriggerDecision(root: string, id: string, decision: string): Promise<TriggerDecision> {
    return this.transport.request('trigger/decision/reevaluate', { root, id, decision })
  }

  /** Read locally retained stop history independently of trigger configuration. */
  triggerStopHistory(root: string): Promise<Pick<TriggerProjectView, 'retainedStopTriggers' | 'stopHistoryFull'>> {
    return this.transport.request('trigger/stop-unconfirmed/list', { root })
  }

  /** Acknowledge uncertainty without retrying or claiming a stop succeeded. */
  reviewTriggerStop(root: string, id: string, stop: string): Promise<TriggerUnconfirmedStop> {
    return this.transport.request('trigger/stop-unconfirmed/review', { root, id, stop })
  }

  /** Switch a mention trigger between recording what it would do and acting on it. */
  setTriggerMode(root: string, id: string, mode: TriggerMode): Promise<TriggerDecisionsPage> {
    return this.transport.request('trigger/mode', { root, id, mode })
  }

  /** How long an agent's question waits when nobody is here, before its run stops for you. */
  async loadQuestionWait(): Promise<QuestionWait> {
    try {
      return questionWaitOf(await this.transport.request('app/state/get', {}))
    } catch {
      return DEFAULT_QUESTION_WAIT
    }
  }

  async setQuestionWait(value: QuestionWait): Promise<boolean> {
    return this.#writePreference({ [QUESTION_WAIT_PREFERENCE]: value }, 'How long a question waits when nobody is here')
  }

  #independentWrites: Promise<unknown> = Promise.resolve()

  /**
   * Keeps what the person said of two agents, for every later start on this desk, with how the two
   * were set up when they were asked about (`setup`, from the question). One at a time, since each
   * write carries the others. False when it was not saved, and the person is told.
   */
  sayIndependent(pair: readonly [string, string], setup: string, different: boolean): Promise<boolean> {
    const write = this.#independentWrites.then(async () => {
      try {
        const said = independentAgentsOf(await this.transport.request('app/state/get', {}))
        await this.transport.request('app/state/set', { patch: { [INDEPENDENT_AGENTS_PREFERENCE]: { ...said, [agentPairKey(...pair)]: { different, setup } } } })
        return true
      } catch (error) {
        this.resultNotice('error', `Your answer could not be saved. ${describe(error)}`)
        return false
      }
    })
    this.#independentWrites = write
    return write
  }

  /** Whether a background job's end may open a turn in the idle conversation that started it (Settings › Permissions). */
  async loadJobWake(): Promise<boolean> {
    try {
      return jobWakeOf(await this.transport.request('app/state/get', {}))
    } catch {
      return true
    }
  }

  async setJobWake(value: boolean): Promise<boolean> {
    return this.#writePreference({ [JOB_WAKE_PREFERENCE]: value }, 'Whether a job’s end wakes the agent')
  }

  /** Whether a chat nobody named gets a name from its own agent (Settings › General). */
  async loadNameChats(): Promise<boolean> {
    try {
      return nameChatsOf(await this.transport.request('app/state/get', {}))
    } catch {
      return true
    }
  }

  async setNameChats(value: boolean): Promise<boolean> {
    return this.#writePreference({ [NAME_CHATS_PREFERENCE]: value }, 'Whether chats are named automatically')
  }

  /** What archiving does with a conversation's worktree and its branch (Settings › Archive). */
  async loadArchiveWorktree(): Promise<ArchiveWorktreeMode> {
    try {
      return archiveWorktreeOf(await this.transport.request('app/state/get', {}))
    } catch {
      return DEFAULT_ARCHIVE_WORKTREE
    }
  }

  async setArchiveWorktree(value: ArchiveWorktreeMode): Promise<boolean> {
    return this.#writePreference({ [ARCHIVE_WORKTREE_PREFERENCE]: value }, 'What archiving does with a worktree')
  }

  /**
   * The carry-on rules, read again from the host: the desk's and every
   * agent's own (`accountPools`). An "Always do this" answered in another
   * window, or answered here just before the link dropped, is written by the
   * host, and this window hears no push for a preference — so Settings asks
   * when it is shown, and a reconnect reads it too. A read that a write from
   * this window overtook is dropped: the write is newer.
   */
  async loadCarryOnPolicy(): Promise<CarryOnPolicy> {
    await this.readCarryOnRules()
    return this.#snapshot.carryOnPolicy
  }

  /**
   * Reads both levels of the rule until a read is applied, and says whether
   * one was. A read never starts while a write of the rules is in flight — it
   * waits for the write to settle — and one a write overtook is asked again,
   * three times at most. False means this window still holds only its own
   * copy: a page that writes the whole map must not write it from that.
   */
  async readCarryOnRules(): Promise<boolean> {
    for (let tries = 0; tries < 3; tries++) {
      if (this.#carryOnWrites > 0) await this.#carryOnRulesIdle()
      const revision = this.#carryOnRulesRevision
      let preferences: Readonly<Record<string, unknown>> | undefined
      try {
        preferences = await this.transport.request('app/state/get', {})
      } catch {
        // The rule this window holds is the best it has.
        return false
      }
      const result = this.#applyCarryOnRules(preferences, revision, false)
      if (result === 'applied') return true
      if (result === 'empty') return false
    }
    return false
  }

  /** Settles once no write of the rules is in flight. */
  #carryOnRulesIdle(): Promise<void> {
    if (this.#carryOnWrites === 0) return Promise.resolve()
    return new Promise(resolve => this.#carryOnIdleWaiters.push(resolve))
  }

  /**
   * Applies a read of the rules unless a write of this window's is newer:
   * `'overtaken'` when one finished since, `'held'` while one is in flight —
   * which, for a read nobody is waiting on, asks for another when it settles.
   */
  #applyCarryOnRules(preferences: Readonly<Record<string, unknown>> | undefined, revision: number, rereadWhenSettled = true): 'applied' | 'overtaken' | 'held' | 'empty' {
    if (!preferences || typeof preferences !== 'object') return 'empty'
    if (this.#carryOnWrites > 0) {
      if (rereadWhenSettled) this.#carryOnRulesStale = true
      return 'held'
    }
    if (revision !== this.#carryOnRulesRevision) return 'overtaken'
    this.#patch({ carryOnPolicy: carryOnPolicyOf(preferences), accountPools: readAccountPools(preferences['accountPools']) })
    return 'applied'
  }

  /** A local write of the rule, held in flight so no read of the rules lands across it. */
  async #writingCarryOnRules<T>(write: () => Promise<T>): Promise<T> {
    this.#carryOnRulesRevision++
    this.#carryOnWrites++
    try {
      return await write()
    } finally {
      this.#carryOnRulesRevision++
      this.#carryOnWrites--
      if (this.#carryOnWrites === 0) {
        const waiters = this.#carryOnIdleWaiters
        this.#carryOnIdleWaiters = []
        for (const resolve of waiters) resolve()
        if (this.#carryOnRulesStale) {
          this.#carryOnRulesStale = false
          void this.loadCarryOnPolicy()
        }
      }
    }
  }

  /** Writes the whole rule, as the validator takes it; a write that did not land puts the old one back. */
  async setCarryOnPolicy(carryOnPolicy: CarryOnPolicy): Promise<boolean> {
    const before = this.#snapshot.carryOnPolicy
    this.#patch({ carryOnPolicy })
    const kept = await this.#writingCarryOnRules(() => this.#writePreference({ [CARRY_ON_PREFERENCE]: carryOnPolicy }, 'What happens when a usage limit is reached'))
    if (!kept && this.#snapshot.carryOnPolicy === carryOnPolicy) this.#patch({ carryOnPolicy: before })
    return kept
  }

  /**
   * Every live carry-on incident, whole. Asked on each connect, so a card a
   * reload or a dropped link took away comes back. A host that cannot answer
   * yet leaves what this window holds: an empty list would say nothing is
   * stuck, which it does not know.
   *
   * The list is reconciled one conversation at a time, through the same path
   * as a push, so the inbox hears of a question asked while this window was
   * away. A conversation a push changed while the list was being read keeps
   * the push, and a list from a connection that has since dropped is not
   * applied at all. A kept question the list no longer asks was answered
   * elsewhere, and is marked read.
   */
  async loadCarryOn(): Promise<void> {
    const generation = this.#chatConnectionGeneration
    // Stamped again when the request goes out: its place in the host's order.
    let stamp = ++this.#carryOnSeq
    let answer: { readonly incidents: readonly CarryOnIncidentView[] }
    try {
      answer = await this.transport.request('carryOn/list', {}, { onSend: () => { stamp = ++this.#carryOnSeq } })
    } catch {
      // Carry-on is the host's; a host without it has nothing live to show.
      return
    }
    if (!answer || !Array.isArray(answer.incidents) || generation !== this.#chatConnectionGeneration) return
    // One read serves both: a seat's question belongs to its Team's notice, and the seats' state keeps those.
    this.seatCarryOn.listed(answer.incidents)
    const listed = new Map<string, CarryOnIncidentView>(answer.incidents.map(incident => [sessionKey(incident.runtime, incident.sessionId), incident]))
    const held = this.#snapshot.carryOnIncidents
    for (const at of new Set<string>([...held.keys(), ...listed.keys()])) {
      if ((this.#carryOnTouched.get(at) ?? 0) >= stamp) continue
      const next = listed.get(at) ?? null
      const current = held.get(at)
      const side = next ?? current
      if (!side) continue
      this.#carryOnChanged(next, { runtime: side.runtime, sessionId: side.sessionId }, stamp)
    }
    this.#whenInboxReady(() => this.#settleAnsweredCarryOn())
  }

  /** Kept carry-on copies already re-read in this window. */
  readonly #rewordedCarryOn = new Set<string>()

  /**
   * Kept carry-on copies written by an older desk, re-read from their record (sam-38): a billing refusal kept as
   * "reached its usage limit" before billing had words of its own reads its conversation's failed turn and says
   * billing, and an older Stop's "stopped at your answer" says the person stopped it. Each copy is read once per
   * window and keeps its read state.
   */
  async #rewordKeptCarryOn(): Promise<void> {
    const stale = this.#snapshot.inbox.filter(entry => entry.kind === 'usage:carry-on' && !this.#rewordedCarryOn.has(entry.id) &&
      (entry.title.includes(' reached its usage limit') || entry.body === CARRY_ON_STOPPED_BEFORE))
    for (const entry of stale) {
      this.#rewordedCarryOn.add(entry.id)
      let billing = false
      if (entry.from && entry.title.includes(' reached its usage limit')) {
        try {
          const session = await this.transport.request('session/read', { runtime: entry.from.runtime as RuntimeId, sessionId: entry.from.sessionId as SessionId })
          billing = turnRefusedForBilling([...session.turns].reverse().find(turn => turn.error?.code === 'credits')?.error)
        } catch { /* An unreadable conversation keeps the words it was kept with. */ }
      }
      const words = keptCarryOnWords(entry, billing)
      const current = this.#snapshot.inbox.find(one => one.id === entry.id)
      if (!current || (words.title === current.title && words.body === current.body)) continue
      this.#setInbox(this.#snapshot.inbox.map(one => one.id === entry.id ? { ...one, ...words } : one))
    }
  }

  /** Marks read every kept carry-on question this window no longer sees asked. */
  #settleAnsweredCarryOn(): void {
    const asked = new Set([...this.#snapshot.carryOnIncidents.values()].filter(entry => entry.state === 'asked').map(carryOnKept))
    const answered = this.#snapshot.inbox.filter(entry => {
      if (entry.read || entry.kind !== 'usage:carry-on') return false
      return /^carry-on:.+:(?:asked|back)$/.test(entry.id) && !asked.has(entry.id)
    })
    if (answered.length > 0) this.#setInbox(answered.reduce((inbox, entry) => markedRead(inbox, entry.id), this.#snapshot.inbox))
  }

  /**
   * The person's answer to an asked incident. The answer the host gives back
   * replaces the card at once rather than waiting for the push — unless a
   * push for the conversation arrived while the answer was on its way, which
   * is newer. "Always do this" is written by the host, and mirrored here, at
   * the level the incident named, so Settings and the next write from this
   * window agree with it.
   *
   * A refusal (a stale target, a host without the service) is thrown for the
   * card to say beside its buttons. A stale refusal carries the incident as
   * the host now has it, or none; that is applied first, so the card the
   * refusal is said on is the current one. Nothing is retried.
   *
   * When the answer moved the conversation, the same press goes to where it
   * went on. The move takes seconds: somebody who has gone to another
   * conversation or page by then is left there.
   */
  async decideCarryOn(decision: CarryOnDecision): Promise<CarryOnIncidentView> {
    const before = [...this.#snapshot.carryOnIncidents.values()].find(entry => entry.incidentId === decision.incidentId)
    const from = before && sessionKey(before.runtime, before.sessionId)
    const looking = (): boolean => from !== undefined && this.#snapshot.activeSessionKey === from && sessionVisible(this.#snapshot, from)
    const pressedThere = looking()
    const generation = this.#chatConnectionGeneration
    // Stamped again when the request goes out: an answer made while the link
    // was down is sent after a reconnect's list, so the list must not outrank it.
    let stamp = ++this.#carryOnSeq
    const fresh = (at: string): boolean => generation === this.#chatConnectionGeneration && (this.#carryOnTouched.get(at) ?? 0) < stamp
    let incident: CarryOnIncidentView
    try {
      // "Always do this" is a write of the rule, by the host: no read of the rules lands across it.
      const ask = () => this.transport.request('carryOn/decide', decision, { onSend: () => { stamp = ++this.#carryOnSeq } })
      ;({ incident } = await (decision.always ? this.#writingCarryOnRules(ask) : ask()))
    } catch (error) {
      const refusal = error as { code?: unknown; data?: unknown }
      const data = refusal.data as { incident?: CarryOnIncidentView | null } | undefined
      if (refusal.code === 'carryOnStale' && data && typeof data === 'object' && 'incident' in data) {
        const now = data.incident ?? null
        const side = now ?? before
        if (side && fresh(sessionKey(side.runtime, side.sessionId))) this.#carryOnChanged(now, { runtime: side.runtime, sessionId: side.sessionId }, stamp)
      }
      throw error
    }
    if (fresh(sessionKey(incident.runtime, incident.sessionId))) this.#carryOnChanged(incident, { runtime: incident.runtime, sessionId: incident.sessionId }, stamp)
    // The host saved the answer as the rule, and pushes no preference back: shown here as it was saved. Going on now,
    // and another account of the same agent, are for this once.
    const picked = decision.target === undefined ? undefined : before?.others.find(one => one.runtime === decision.target)
    const rule = decision.choice === 'continue' || (decision.choice === 'switch' && picked?.sameAgent) ? null : decision.choice === 'switch' ? 'handoff' : decision.choice
    if (decision.always && rule) {
      const scope = before?.alwaysScope ?? incident.alwaysScope
      if (scope === 'desk') this.#patch({ carryOnPolicy: { ...this.#snapshot.carryOnPolicy, onLimit: rule } })
      else {
        const agent = agentKeyOf(incident.runtime, this.#snapshot.runtimes)
        this.#patch({ accountPools: { ...this.#snapshot.accountPools, [agent]: { ...this.#snapshot.accountPools[agent], whenOut: rule } } })
      }
    }
    const next = incident.link ?? { runtime: incident.runtime, sessionId: incident.sessionId }
    if (incident.state === 'moved' && pressedThere && looking() && sessionKey(next.runtime, next.sessionId) !== from) {
      void this.openSession(next.sessionId, { runtime: next.runtime })
    }
    return incident
  }

  /**
   * One incident's new state, from the push, an answer or the list. The card
   * reads the map; the inbox keeps one copy of each state worth reading
   * later — of an ordinary chat only, since a seat's question is its Team's
   * notice and a Lead chat's is the Lead's inbox.
   */
  #carryOnChanged(incident: CarryOnIncidentView | null, key: CarryOnKey, stamp = ++this.#carryOnSeq, resolvedByReply = false): void {
    const at = sessionKey(key.runtime, key.sessionId)
    this.#carryOnTouched.set(at, stamp)
    const previous = this.#snapshot.carryOnIncidents.get(at)
    const carryOnIncidents = new Map(this.#snapshot.carryOnIncidents)
    if (incident) carryOnIncidents.set(at, incident)
    else carryOnIncidents.delete(at)
    this.#patch({ carryOnIncidents })
    this.#whenInboxReady(() => this.#keepCarryOn(previous, incident, resolvedByReply))
  }

  /** Inbox work runs against the kept inbox and the real notice policy, so it waits for the preferences. */
  #whenInboxReady(work: () => void): void {
    if (this.#snapshot.preferencesLoaded) work()
    else this.#pendingInboxWork.push(work)
  }

  #keepCarryOn(previous: CarryOnIncidentView | undefined, incident: CarryOnIncidentView | null, resolvedByReply: boolean): void {
    // A card can go away after a reply without anyone reading the inbox copy.
    if (!resolvedByReply && previous?.state === 'asked' && (incident?.state !== 'asked' || carryOnKept(incident) !== carryOnKept(previous))) {
      const asked = carryOnKept(previous)
      if (this.#snapshot.inbox.some(entry => entry.id === asked && !entry.read)) this.markInboxRead(asked)
    }
    if (!incident || incident.owner !== 'chat' || (previous && carryOnKept(previous) === carryOnKept(incident))) return
    const title = carryOnInboxTitle(incident)
    const id = carryOnKept(incident)
    if (!title || surfaceFor(this.#snapshot.noticePolicy, 'usage:carry-on') === null) return
    // Kept once: keeping again would mark a read copy unread.
    if (this.#snapshot.inbox.some(entry => entry.id === id)) return
    this.keep({
      id,
      kind: 'usage:carry-on',
      tone: incident.state === 'asked' || incident.state === 'stopped' ? 'warning' : 'info',
      title,
      ...(incident.note ? { body: incident.note } : {}),
      at: Date.now(),
      from: { runtime: incident.runtime, sessionId: incident.sessionId, name: incident.from.name },
    })
  }

  /** Tells the desk the person is using this window. A desk that does not know the word goes on without it. */
  async personHere(): Promise<void> {
    try { await this.transport.request('app/here', {}) } catch { /* Said again within the minute, while the window is used. */ }
  }

  /** Whether this desk lets local clients answer on the person's behalf. */
  async loadClientsMayAnswer(): Promise<boolean> {
    try {
      const preferences = await this.transport.request('app/state/get', {})
      return preferences['clientsMayAnswer'] === true
    } catch {
      return false
    }
  }

  async setClientsMayAnswer(value: boolean): Promise<boolean> {
    return this.#writePreference({ clientsMayAnswer: value }, 'Letting local clients answer for you')
  }

  /** How many starts assistants may make a day, and how many today has left. `null` when the desk cannot say. */
  async loadMcpStarts(): Promise<McpStartsView | null> {
    try {
      return await this.transport.request('app/mcpStarts/get', {})
    } catch {
      return null
    }
  }

  /** Changes the daily number, from the revision last read. `null` when it was not saved, with a notice saying why. */
  async setMcpStarts(revision: number, dailyStarts: number): Promise<McpStartsView | null> {
    try {
      return await this.transport.request('app/mcpStarts/set', { revision, dailyStarts })
    } catch (error) {
      this.resultNotice('error', `Starts a day could not be saved. ${describe(error)}`)
      return null
    }
  }

  listSignIns() {
    return this.transport.request('app/signIns/list', {})
  }

  addSignIn(input: NewSignIn) {
    return this.transport.request('app/signIns/add', input)
  }

  replaceSignIn(id: string, password: string) {
    return this.transport.request('app/signIns/replace', { id, password })
  }

  removeSignIn(id: string) {
    return this.transport.request('app/signIns/remove', { id })
  }

  /** A plugin's declared secrets: whether each is set, whose and its role. Never a value. */
  listPluginSecrets(pluginId: string) {
    return this.transport.request('plugin/secrets/list', { pluginId })
  }

  /** Whether uninstalling a plugin deletes data it saved with the desk, in any project; null when the host cannot tell. */
  async pluginDataKept(pluginId: string): Promise<boolean | null> {
    return (await this.transport.request('plugin/data/read', { pluginId })).kept
  }

  /** Stores one secret for a plugin. The value goes to the host and the answer carries none. */
  setPluginSecret(input: PluginSecretWrite) {
    return this.transport.request('plugin/secrets/set', input)
  }

  removePluginSecret(pluginId: string, name: string) {
    return this.transport.request('plugin/secrets/remove', { pluginId, name })
  }

  /** Settings › Browser › Sites: the local default and the standing rules. `null` when the desk cannot say. */
  async loadBrowserSites(): Promise<BrowserSitesView | null> {
    try {
      return await this.transport.request('app/browserSites/get', {})
    } catch {
      return null
    }
  }

  /** One change to the browser's sites. `null` when it was not saved, with a notice saying why. */
  async changeBrowserSites(change: BrowserSitesChange): Promise<BrowserSitesView | null> {
    try {
      return await this.transport.request('app/browserSites/set', change)
    } catch (error) {
      this.resultNotice('error', `The browser's sites could not be saved. ${describe(error)}`)
      return null
    }
  }

  /** What happens when a Goal a trigger opened cannot hold a Seat's ceiling. Mirrors `loadUnheldCeilings`. */
  async loadUnattendedCeilings(): Promise<UnheldCeilings> {
    try {
      const preferences = await this.transport.request('app/state/get', {})
      const stored = preferences['unheldCeilings']
      const unattended = typeof stored === 'object' && stored !== null
        ? (stored as { unattended?: unknown }).unattended
        : undefined
      return unattended === 'seat' ? 'seat' : 'refuse'
    } catch {
      return 'refuse'
    }
  }

  /**
   * Writes only the unattended unheld-ceiling preference, first reading the
   * current object so the watched value already there is never erased: the
   * host's `app/state/set` replaces `unheldCeilings` whole rather than
   * merging inside it.
   */
  async setUnattendedCeilings(value: UnheldCeilings): Promise<void> {
    let watched: unknown
    try {
      const preferences = await this.transport.request('app/state/get', {})
      const stored = preferences['unheldCeilings']
      watched = typeof stored === 'object' && stored !== null ? (stored as { watched?: unknown }).watched : undefined
    } catch {
      watched = undefined
    }
    await this.#writePreference(
      { unheldCeilings: { ...(watched === 'seat' || watched === 'refuse' ? { watched } : {}), unattended: value } },
      'What happens when a trigger’s Goal cannot hold a ceiling',
    )
  }

  // A window that has not had a usage answer yet says so, so no agent is called Not reporting before it was asked.
  #snapshot: AppSnapshot = { ...emptySnapshot(), usageAsked: [], textSize: cachedTextSize() }
  #accountOwners = new Map<RuntimeId, number>()
  #teamFrameSerial = 0
  /**
   * The Library's view choices per section, for as long as this window is
   * open. See `state/library-views` — never a preference, never persisted.
   */
  readonly #libraryViewListeners = new Set<() => void>()
  #libraryViews: Record<LibraryViewSection, LibraryViewState> = { skill: emptyLibraryView(), mcp: emptyLibraryView() }
  readonly #sessionRemovalRevisions = new Map<SessionKey, number>()
  #adjacentGeneration = 0
  #adjacentReadChanges: { key: SessionKey; changes: AdjacentReadChanges; collectingFences: boolean; lastBody: Session | undefined; localChanged: boolean } | null = null
  #adjacentRelease: (() => void) | null = null
  #listeners = new Set<() => void>()
  readonly #storageListeners = new Set<(usage: import('@harnessdesk/protocol').StorageUsage) => void>()
  subscribeStorageUsage(listener: (usage: import('@harnessdesk/protocol').StorageUsage) => void): () => void {
    this.#storageListeners.add(listener)
    return () => { this.#storageListeners.delete(listener) }
  }

  readonly transport: Transport
  readonly #hostClock: HostClockController
  #clockListening = false
  readonly #clockVisibility = () => { if (document.visibilityState !== 'hidden') this.#hostClock.resume() }

  hostTime(): HostTimeInterval | null { return this.#hostClock.read() }
  readonly lead: ReturnType<typeof createLeadState>
  readonly phone: ReturnType<typeof createPhoneState>
  /** The assistants the person lets use this desk, and any asking now. */
  readonly assistants: ReturnType<typeof createAssistantsState>
  /** Carry-on questions of Team and Flow seats, answered from the Team's `limit` notice. */
  readonly seatCarryOn: ReturnType<typeof createSeatCarryOnState>
  #featureRevision = 0
  #chatRootsVersion: { epoch: string; revision: number } | null = null
  #chatConnectionGeneration = 0
  /**
   * Carry-on's fences. Every incident state is stamped with the moment its
   * news set out (`#carryOnSeq`): a push when it arrives, a list or an answer
   * when its request was written to the socket — which, for one made while
   * the link was down, is when the reconnect flushes it. A conversation keeps the stamp of the state it
   * shows (`#carryOnTouched`), and a state stamped earlier never replaces it,
   * so a list sent before an answer never outranks that answer, whichever
   * comes back first.
   *
   * `#carryOnRulesRevision` moves when a local write of the rule (desk or
   * agent) starts and again when it settles, and no read of the rules is
   * applied while one is in flight (`#carryOnWrites`): a read sent before the
   * write landed, or before a reconnect flushed it, never undoes it. A read
   * dropped that way is read again: at once when the write has finished, or
   * when the last one in flight settles (`#carryOnRulesStale`). Inbox work waits for the kept inbox and the
   * notice policy (`#pendingInboxWork`).
   */
  #carryOnSeq = 0
  readonly #carryOnTouched = new Map<string, number>()
  #carryOnRulesRevision = 0
  #carryOnWrites = 0
  #carryOnRulesStale = false
  #carryOnIdleWaiters: (() => void)[] = []
  #pendingInboxWork: (() => void)[] = []
  // This authority is preparatory only: no body is evicted until the Host's
  // complete notification and durable-receipt guarantees are enabled.
  readonly #transcriptAuthority = new Map<SessionKey, { watermark: TranscriptWatermark; lastFingerprint: string | null; sessionFingerprint: string; hostTitle: string | null }>()
  readonly #transcriptCursors = new Map<SessionKey, { watermark: TranscriptWatermark; lastFingerprint: string | null }>()
  readonly #transcriptOwners = new Map<SessionKey, Set<symbol>>()
  readonly #transcriptSnapshotRequests = new Map<SessionKey, symbol>()
  // A gap or contradictory cursor needs semantic reconciliation, not merely
  // another numerically newer snapshot. No unload is enabled in this state.
  readonly #transcriptRecoveryBlocked = new Set<SessionKey>()
  // Only an unbroken, verified-cursor invalidation chain may be re-proved.
  readonly #transcriptReproof = new Map<SessionKey, { watermark: TranscriptWatermark; change: number; connection: number; removal: number; draftRevision: number; body: WeakRef<Session>; fingerprint: string; owners: Set<symbol> }>()
  readonly #transcriptOrphans = new Set<PendingTranscript>()
  /** `watermark`: of the copy it was unloaded against. `latest`: the newest this window heard of the chat. `titled`: a name was told since.
   * `ends`: how many turns ended since. `refused`: how many had when a copy was last refused. */
  readonly #releasedTranscripts = new Map<SessionKey, { watermark: TranscriptWatermark; latest: TranscriptWatermark; connection: number; removal: number; hostTitle: string | null; titled: boolean; heard: HeardTranscript; changed: number; ends: number; refused?: number; lastEvent?: { fence: TranscriptWatermark; text: string }; asked: boolean; inFlight?: Promise<boolean>; flightConnection?: number }>()
  /** What the chats in `missingFromCopy` lacked when they were opened, and still lack. */
  readonly #missingFromCopy = new Map<SessionKey, { heard: HeardTranscript; newer: boolean; lost: ReadonlyMap<string, string> }[]>()
  /** Released chats removed while it was unclear what they held. Nothing is unloaded over them. */
  readonly #releasedOrphans: { watermark: TranscriptWatermark; heard: HeardTranscript }[] = []
  readonly #transcriptPending = new Map<SessionKey, { owner: object; capture: PendingTranscript; base: TranscriptWatermark; connection: number; removal: number; inFlight: boolean; dirty: boolean; eligible: boolean }>()
  readonly #transcriptReceipts = new Map<SessionKey, { authority: { watermark: TranscriptWatermark; lastFingerprint: string | null; sessionFingerprint: string; hostTitle: string | null }; change: number; planningChange: number; draftRevision: number }>()
  readonly #transcriptTouches = new Map<SessionKey, number>()
  #transcriptClock = 0
  #transcriptPressureTail: Promise<void> = Promise.resolve()
  #transcriptCacheEnabled = false
  #transcriptPolicyGeneration = 0
  #transcriptDrain: Promise<void> | null = null
  #transcriptPressureRunning = false
  #transcriptPressureDirty = false
  #pendingStartupLayouts = 0
  #transcriptChange = 0

  /** Cursor presence alone is not an eviction receipt or a verified current body. */
  transcriptCacheVerified(runtime: RuntimeId, id: SessionId): boolean {
    return this.#transcriptAuthority.has(sessionKey(runtime, id))
  }

  retainTranscript(runtime: RuntimeId, id: SessionId): () => void {
    const key = sessionKey(runtime, id), token = Symbol()
    const owners = this.#transcriptOwners.get(key) ?? new Set<symbol>()
    owners.add(token)
    this.#transcriptOwners.set(key, owners)
    this.#transcriptTouches.set(key, ++this.#transcriptClock)
    this.#transcriptAuthority.delete(key)
    this.#transcriptReceipts.delete(key)
    this.#transcriptChange++
    let released = false
    return () => {
      if (released) return
      released = true
      const reproof = this.#transcriptReproof.get(key), current = this.#snapshot.sessions.get(key)
      let advance = false
      try {
        advance = !!reproof && reproof.change === this.#transcriptChange && reproof.owners.has(token) &&
          reproof.connection === this.#chatConnectionGeneration && reproof.removal === (this.#sessionRemovalRevisions.get(key) ?? 0) &&
          reproof.draftRevision === this.drafts.revision && current === reproof.body.deref() && !!current?.itemsLoaded &&
          transcriptSessionFingerprint(current) === reproof.fingerprint && !this.#transcriptPending.has(key) &&
          this.#transcriptOrphans.size === 0 && this.#releasedOrphans.length === 0
      } catch { /* An unrepresentable body cannot advance the proof chain. */ }
      owners.delete(token)
      if (owners.size === 0 && this.#transcriptOwners.get(key) === owners) {
        this.#transcriptOwners.delete(key)
        this.#transcriptChange++
        this.#scheduleTranscriptPressure()
      } else {
        this.#transcriptChange++
      }
      if (advance && reproof && this.#transcriptReproof.get(key) === reproof) {
        reproof.owners.delete(token)
        reproof.change = this.#transcriptChange
      }
    }
  }

  /** Scalar-only diagnostics; eligibility and bytes remain unknown without proof. */
  transcriptCacheStats(): { loadedFullBodies: number; releasedBodies: number; trackedRecoveryRecords: number; enabled: boolean; pressureRunning: boolean; pressureDirty: boolean; eligibleBodies: null; eligibleBytes: null } {
    let loadedFullBodies = 0
    for (const session of this.#snapshot.sessions.values()) if (session.itemsLoaded) loadedFullBodies++
    let releasedWithEvents = 0
    for (const descriptor of this.#releasedTranscripts.values()) if (descriptor.changed) releasedWithEvents++
    return { loadedFullBodies, releasedBodies: this.#releasedTranscripts.size,
      trackedRecoveryRecords: this.#transcriptPending.size + this.#transcriptOrphans.size + this.#releasedOrphans.length + releasedWithEvents,
      enabled: this.#transcriptCacheEnabled, pressureRunning: this.#transcriptPressureRunning, pressureDirty: this.#transcriptPressureDirty,
      eligibleBodies: null, eligibleBytes: null }
  }

  /** Restore the default cache policy and return the current pressure drain. */
  enableTranscriptCache(): Promise<void> {
    if (!this.#transcriptCacheEnabled) {
      this.#transcriptCacheEnabled = true
      this.#transcriptPolicyGeneration++
      this.#scheduleTranscriptPressure()
    }
    return this.#transcriptDrain ?? Promise.resolve()
  }

  /** Stop new policy unloads and wait for the owned drain to finish. */
  async disableTranscriptCache(): Promise<void> {
    this.#transcriptCacheEnabled = false
    this.#transcriptPolicyGeneration++
    this.#transcriptPressureDirty = false
    const drain = this.#transcriptDrain
    if (drain) await drain
  }

  #scheduleTranscriptPressure(): void {
    if (!this.#transcriptCacheEnabled) return
    this.#transcriptPressureDirty = true
    if (this.#transcriptPressureRunning || this.#pendingStartupLayouts > 0) return
    this.#transcriptPressureRunning = true
    const generation = this.#transcriptPolicyGeneration
    const drain = Promise.resolve().then(() => this.#drainTranscriptPressure(generation))
    this.#transcriptDrain = drain
    void drain.then(() => { if (this.#transcriptDrain === drain) this.#transcriptDrain = null })
  }

  async #drainTranscriptPressure(generation: number): Promise<void> {
    // Once a burst actually releases a body, finish this drain at a lower
    // count so later passes can refill to the normal high water.
    let burst = false
    const active = () => this.#transcriptCacheEnabled && this.#transcriptPolicyGeneration === generation && this.#pendingStartupLayouts === 0
    try {
      while (active() && this.#transcriptPressureDirty) {
        this.#transcriptPressureDirty = false
        for (;;) {
          const planned = await this.prepareTranscriptPressure(burst ? { count: 32, bytes: 8 * 1024 * 1024 } : undefined)
          if (!active() || planned.length === 0) break
          let unloaded = false
          for (const key of planned) {
            if (!active()) break
            const { runtime, id } = splitSessionKey(key)
            if (await this.#unloadTranscript(runtime, id, active)) { unloaded = true; break }
          }
          if (!unloaded) break
          burst = true
          // Each mutation starts a fresh proof round; a prior plan is not a
          // receipt authorizing any later unload.
        }
      }
    } catch {
      // An unexpected refusal keeps every candidate loaded. A later lifecycle
      // change, rather than a timer, may request another pass.
    } finally {
      this.#transcriptPressureRunning = false
      if (this.#transcriptPressureDirty) this.#scheduleTranscriptPressure()
    }
  }

  /** Plan only; each unload still requires a fresh receipt and guard. */
  planTranscriptEvictions(limits: { count: number; bytes: number } = { count: 128, bytes: 8 * 1024 * 1024 }): readonly SessionKey[] {
    if (!Number.isSafeInteger(limits.count) || limits.count < 0 || !Number.isSafeInteger(limits.bytes) || limits.bytes < 0) return []
    const candidates: { key: SessionKey; bytes: number; touched: number }[] = []
    for (const [key] of this.#transcriptAuthority) {
      const session = this.#snapshot.sessions.get(key)
      if (!session || !this.#currentTranscriptPlanningReceipt(key, session)) continue
      try {
        candidates.push({ key, bytes: canonicalTranscriptBody(session.turns).bytes, touched: this.#transcriptTouches.get(key) ?? 0 })
      } catch { this.#transcriptAuthority.delete(key); this.#transcriptReceipts.delete(key) }
    }
    candidates.sort((a, b) => a.touched - b.touched || String(a.key).localeCompare(String(b.key)))
    let count = candidates.length, bytes = candidates.reduce((sum, candidate) => sum + candidate.bytes, 0)
    const planned: SessionKey[] = []
    for (const candidate of candidates) {
      if (count <= limits.count && bytes <= limits.bytes) break
      planned.push(candidate.key)
      count--; bytes -= candidate.bytes
    }
    return planned
  }

  // Planning may reuse an unchanged proof; an actual unload always obtains a new one.
  #currentTranscriptPlanningReceipt(key: SessionKey, session: Session): boolean {
    const authority = this.#transcriptAuthority.get(key), receipt = this.#transcriptReceipts.get(key)
    if (!authority || !receipt || receipt.authority !== authority || receipt.planningChange !== this.#transcriptChange || receipt.draftRevision !== this.drafts.revision) {
      this.#transcriptReceipts.delete(key)
      return false
    }
    if (!session.itemsLoaded || this.#transcriptRecoveryBlocked.has(key) || this.#transcriptPending.has(key) || this.#transcriptProtected(key, session)) return false
    try {
      if (transcriptSessionFingerprint(session) === authority.sessionFingerprint) return true
    } catch { /* Unsupported bodies remain loaded. */ }
    this.#transcriptAuthority.delete(key)
    this.#transcriptReceipts.delete(key)
    return false
  }

  /** Prepare only; this does not unload any candidate. */
  prepareTranscriptPressure(limits: { count: number; bytes: number } = { count: 128, bytes: 8 * 1024 * 1024 }): Promise<readonly SessionKey[]> {
    const run = this.#transcriptPressureTail.then(async () => {
      if (!Number.isSafeInteger(limits.count) || limits.count < 0 || !Number.isSafeInteger(limits.bytes) || limits.bytes < 0) return []
      const candidates: { key: SessionKey; bytes: number; touched: number }[] = []
      for (const [key, session] of this.#snapshot.sessions) {
        if (!session.itemsLoaded || (this.#transcriptRecoveryBlocked.has(key) && !this.#canReproofTranscript(key, session)) || this.#transcriptProtected(key, session)) continue
        try { candidates.push({ key, bytes: canonicalTranscriptBody(session.turns).bytes, touched: this.#transcriptTouches.get(key) ?? 0 }) } catch { /* Keep unsupported bodies. */ }
      }
      if (candidates.length <= limits.count && candidates.reduce((sum, item) => sum + item.bytes, 0) <= limits.bytes) return []
      candidates.sort((a, b) => a.touched - b.touched || String(a.key).localeCompare(String(b.key)))
      const checked: SessionKey[] = []
      let provenCount = 0, provenBytes = 0
      let change = this.#transcriptChange, draftRevision = this.drafts.revision
      const countProof = (key: SessionKey, validNow = false): void => {
        const session = this.#snapshot.sessions.get(key)
        if (!session || (!validNow && !this.#currentTranscriptPlanningReceipt(key, session))) return
        try { const bytes = canonicalTranscriptBody(session.turns).bytes; provenCount++; provenBytes += bytes } catch { /* Keep unsupported bodies. */ }
      }
      for (const candidate of candidates) {
        const session = this.#snapshot.sessions.get(candidate.key)
        const validNow = !!session && this.#currentTranscriptPlanningReceipt(candidate.key, session)
        if (!validNow) {
          const { runtime, id } = splitSessionKey(candidate.key)
          await this.prepareTranscriptEviction(runtime, id)
        }
        checked.push(candidate.key)
        // An awaited proof may have crossed a body, owner, or draft change.
        // Recount only current receipts rather than carrying stale authority.
        // The successful check immediately above is reusable only when no
        // proof was awaited and these generations still match.
        if (change !== this.#transcriptChange || draftRevision !== this.drafts.revision) {
          change = this.#transcriptChange; draftRevision = this.drafts.revision
          provenCount = 0; provenBytes = 0
          for (const key of checked) countProof(key)
        } else countProof(candidate.key, validNow)
        if (provenCount > limits.count || provenBytes > limits.bytes) {
          const planned = this.planTranscriptEvictions(limits)
          if (planned.length) return planned
        }
      }
      return this.planTranscriptEvictions(limits)
    })
    this.#transcriptPressureTail = run.then(() => {}, () => {})
    return run
  }

  async #readOwnedTranscript(runtime: RuntimeId, id: SessionId): Promise<Session> {
    return this.#withTranscriptOwner(sessionKey(runtime, id), () => this.transport.request('session/read', { runtime, sessionId: id }))
  }

  /** A historical segment is read without selecting or resuming its session. */
  readHandoffText(runtime: RuntimeId, sessionId: SessionId): Promise<string | null> {
    return this.transport.request('session/handoffText', { runtime, sessionId })
  }

  async recoverAgentSwitch(params: HostParams<'session/switchRecovery'>): Promise<void> {
    try {
      const conversation = await this.transport.request('session/switchRecovery', params)
      if (conversation) this.#rememberConversations([{ conversation }], false)
      if (params.action === 'releaseAllocation') {
        this.#switchAttempts.delete(sessionKey(params.runtime, params.sessionId))
        this.withdrawNotice(`switch-agent:${sessionKey(params.runtime, params.sessionId)}`)
        this.resultNotice('info', 'The switch was cleared. Choose an agent when you are ready.')
      }
    } catch (error) { this.resultNotice('error', describe(error)) }
  }

  async readConversationSegment(runtime: RuntimeId, id: SessionId, signal: AbortSignal): Promise<Session> {
    const key = sessionKey(runtime, id)
    return this.#withTranscriptOwner(key, () => this.transport.request('session/read', { runtime, sessionId: id }, { signal }))
  }

  async #withTranscriptOwner<T>(key: SessionKey, operation: () => Promise<T>): Promise<T> {
    const { runtime, id } = splitSessionKey(key), release = this.retainTranscript(runtime, id)
    try {
      if (this.#releasedTranscripts.has(key) && !await this.restoreTranscript(runtime, id)) throw new Error('The saved conversation could not be restored')
      return await operation()
    } finally { release() }
  }

  #transcriptMounted(key: SessionKey): boolean {
    const workbench = this.#snapshot.workbench
    const views = [
      ...panes(this.#snapshot.layout.root).map(pane => pane.view),
      ...mountedViewsIn(workbench).map(entry => entry.mounted.view),
      ...Object.values(workbench.frameSubjects).map(subject => subject.view),
    ]
    return views.some(view => {
      if (view.kind === 'conversation' || view.kind === 'terminal') return view.session === key
      if (view.kind !== 'room') return false
      if (view.chatMember === key || view.watching?.includes(key) || view.sideBySide?.tiles.includes(key) ||
          view.sideBySide?.pinned?.includes(key) || view.sideBySide?.focused === key || view.sideBySide?.expanded === key) return true
      const team = this.#snapshot.teams.get(view.room)
      return !team || team.members.includes(key)
    })
  }

  #transcriptProtected(key: SessionKey, session: Session): boolean {
    const handoff = this.#snapshot.draftHandoff
    return this.#transcriptOwners.has(key) || this.#transcriptMounted(key) ||
      this.#snapshot.loadingSessions.has(key) || this.#deleting.has(key) ||
      this.#snapshot.listPrefs.pinnedSessions.includes(key) || !!this.drafts.live(key) || this.drafts.recoverable(key).length > 0 ||
      !!this.#snapshot.queues.get(key)?.messages.length || !!this.#snapshot.tasks.get(key)?.some(task => task.state === 'running') ||
      !!this.#snapshot.planEdits[key]?.length ||
      this.#snapshot.approvals.some(entry => entry.key === key) ||
      !!handoff && sessionKey(handoff.runtime, handoff.sessionId) === key ||
      session.status.type !== 'idle' || session.turns.some(turn => turn.status === 'inProgress') || !!session.partialHistory
  }

  #canReproofTranscript(key: SessionKey, session: Session): boolean {
    const proof = this.#transcriptReproof.get(key)
    if (!proof || proof.change !== this.#transcriptChange || proof.connection !== this.#chatConnectionGeneration ||
        proof.removal !== (this.#sessionRemovalRevisions.get(key) ?? 0) || proof.draftRevision !== this.drafts.revision ||
        proof.body.deref() !== session || !session.itemsLoaded || this.#transcriptPending.has(key) ||
        this.#transcriptOrphans.size > 0 || this.#releasedOrphans.length > 0) return false
    try { return transcriptSessionFingerprint(session) === proof.fingerprint } catch { return false }
  }

  async verifyTranscriptCache(runtime: RuntimeId, id: SessionId): Promise<boolean> {
    const key = sessionKey(runtime, id), before = this.#snapshot.sessions.get(key), change = this.#transcriptChange, draftRevision = this.drafts.revision
    const reproof = this.#transcriptReproof.get(key)
    const blocked = this.#transcriptRecoveryBlocked.has(key)
    const safeReproof = blocked && !!before && this.#canReproofTranscript(key, before)
    if (!before?.itemsLoaded || (blocked && !safeReproof) || this.#transcriptPending.has(key) || this.#transcriptProtected(key, before) || !globalThis.crypto?.subtle) return false
    const request = Symbol()
    this.#transcriptReceipts.delete(key)
    this.#transcriptSnapshotRequests.set(key, request)
    try {
      const sessionFingerprint = transcriptSessionFingerprint(before)
      const bodyFingerprint = transcriptBodyFingerprint(before)
      const local = canonicalTranscriptBody(before.turns).canonical
      const snapshot = await this.transport.request('session/cache-snapshot', { runtime, sessionId: id })
      if (!snapshot || snapshot.session.runtime !== runtime || snapshot.session.id !== id || !snapshot.session.itemsLoaded ||
          this.#transcriptProtected(key, snapshot.session) || !this.#validTranscriptFence(snapshot.watermark) || !/^[a-f0-9]{64}$/.test(snapshot.identity)) return false
      // What the host's copy leaves out stays here when the messages go, so it is no difference.
      if (bodyFingerprint !== transcriptBodyFingerprint({ ...before, ...snapshot.session })) return false
      if (local !== canonicalTranscriptBody(snapshot.session.turns).canonical) return false
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(local))
      const identity = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
      if (identity !== snapshot.identity || this.#snapshot.sessions.get(key) !== before || this.#transcriptChange !== change || this.drafts.revision !== draftRevision || this.#transcriptSnapshotRequests.get(key) !== request || this.#transcriptProtected(key, before)) return false
      const current = this.#transcriptAuthority.get(key)?.watermark
      if (current && (current.epoch !== snapshot.watermark.epoch || current.generation !== snapshot.watermark.generation)) {
        this.#transcriptRecoveryBlocked.add(key)
        this.#transcriptAuthority.delete(key)
        return false
      }
      if (current && current.epoch === snapshot.watermark.epoch && current.generation === snapshot.watermark.generation &&
          (snapshot.watermark.sequence < current.sequence || snapshot.watermark.revision < current.revision ||
            (snapshot.watermark.sequence === current.sequence && snapshot.watermark.revision !== current.revision))) return false
      if (sessionFingerprint !== transcriptSessionFingerprint(before)) return false
      if (safeReproof) {
        if (!reproof || this.#transcriptReproof.get(key) !== reproof || this.#transcriptPending.has(key) || this.#transcriptOrphans.size || this.#releasedOrphans.length ||
            snapshot.watermark.epoch !== reproof.watermark.epoch || snapshot.watermark.generation !== reproof.watermark.generation ||
            snapshot.watermark.sequence < reproof.watermark.sequence || snapshot.watermark.revision < reproof.watermark.revision ||
            (snapshot.watermark.sequence === reproof.watermark.sequence && snapshot.watermark.revision !== reproof.watermark.revision)) return false
        this.#transcriptRecoveryBlocked.delete(key)
        this.#transcriptReproof.delete(key)
      }
      this.#transcriptReproof.delete(key)
      this.#transcriptAuthority.set(key, { watermark: snapshot.watermark, lastFingerprint: null, sessionFingerprint, hostTitle: snapshot.session.title ?? null })
      this.#transcriptCursors.set(key, { watermark: snapshot.watermark, lastFingerprint: null })
      return true
    } catch { return false } finally {
      if (this.#transcriptSnapshotRequests.get(key) === request) this.#transcriptSnapshotRequests.delete(key)
    }
  }

  /** Verify the Host receipt without dropping a body. Activation has separate gates. */
  async prepareTranscriptEviction(runtime: RuntimeId, id: SessionId): Promise<boolean> {
    if (!await this.verifyTranscriptCache(runtime, id)) return false
    const key = sessionKey(runtime, id), session = this.#snapshot.sessions.get(key), authority = this.#transcriptAuthority.get(key)
    if (!session || !authority || this.#transcriptProtected(key, session)) return false
    const change = this.#transcriptChange, draftRevision = this.drafts.revision
    try {
      const identity = transcriptFingerprint(canonicalTranscriptBody(session.turns).canonical)
      const receipt = await this.transport.request('session/prepare-eviction', { runtime, sessionId: id, identity })
      if (!receipt || !this.#validTranscriptFence(receipt) || receipt.identity !== identity) return false
      const expected = authority.watermark
      if (receipt.epoch !== expected.epoch || receipt.generation !== expected.generation || receipt.revision !== expected.revision || receipt.sequence !== expected.sequence) return false
      const current = this.#snapshot.sessions.get(key) === session && this.#transcriptAuthority.get(key) === authority &&
        this.#transcriptChange === change && this.drafts.revision === draftRevision && !this.#transcriptProtected(key, session) &&
        transcriptSessionFingerprint(session) === authority.sessionFingerprint
      if (current) this.#transcriptReceipts.set(key, { authority, change, planningChange: change, draftRevision })
      return current
    } catch { return false }
  }

  /** Explicit request; scheduler-driven unloads use the same receipt checks. */
  async unloadTranscript(runtime: RuntimeId, id: SessionId): Promise<boolean> {
    return this.#unloadTranscript(runtime, id, () => true)
  }

  async #unloadTranscript(runtime: RuntimeId, id: SessionId, permitted: () => boolean): Promise<boolean> {
    const key = sessionKey(runtime, id)
    if (!permitted() || this.#releasedTranscripts.has(key) || !await this.prepareTranscriptEviction(runtime, id) || !permitted()) return false
    const session = this.#snapshot.sessions.get(key), receipt = this.#transcriptReceipts.get(key), authority = this.#transcriptAuthority.get(key)
    if (!session || !receipt || !authority || receipt.authority !== authority || receipt.change !== this.#transcriptChange ||
        receipt.draftRevision !== this.drafts.revision || this.#transcriptProtected(key, session) || this.#transcriptRecoveryBlocked.has(key) ||
        this.#transcriptPending.has(key) || !session.itemsLoaded || transcriptSessionFingerprint(session) !== authority.sessionFingerprint) return false
    this.#releasedTranscripts.set(key, { watermark: authority.watermark, latest: authority.watermark, connection: this.#chatConnectionGeneration,
      removal: this.#sessionRemovalRevisions.get(key) ?? 0, hostTitle: authority.hostTitle, titled: false, heard: new HeardTranscript(session.turns), changed: 0, ends: 0, asked: false })
    const sessions = new Map(this.#snapshot.sessions)
    sessions.set(key, { ...session, turns: [], itemsLoaded: false })
    this.#transcriptReceipts.delete(key)
    this.#transcriptAuthority.delete(key)
    this.#transcriptReproof.delete(key)
    this.#patch({ sessions }, { preserveSessionMembership: true })
    return true
  }

  /**
   * Puts the messages of an unloaded chat back from the host's copy of them, which has to hold every word, output,
   * attachment and item this window held and heard. A chat that moved on while it was asked for is asked for again.
   * A chat somebody `asked` for is read as opening it reads it when the host has no settled copy to give, and shown as
   * the host has it, with a sentence that says so, when part of what was here is not in there. Unasked, a refused copy
   * is asked for again only once a turn has ended.
   */
  async restoreTranscript(runtime: RuntimeId, id: SessionId, asked = true): Promise<boolean> {
    const key = sessionKey(runtime, id), released = this.#releasedTranscripts.get(key)
    if (!released) return true
    const connection = this.#chatConnectionGeneration
    if (!asked && released.refused === released.ends) return false
    released.asked ||= asked
    if (released.inFlight && released.flightConnection === connection) return released.inFlight
    const release = this.retainTranscript(runtime, id)
    let ends = released.ends
    const attempt = async (): Promise<boolean | 'moved' | 'refused'> => {
      const { latest, changed } = released
      ends = released.ends
      const snapshot = await this.transport.request('session/cache-snapshot', { runtime, sessionId: id })
      if (!snapshot && !released.asked) return false
      const { keptArchived: _kept, ...session } = snapshot ? { ...snapshot.session, keptArchived: undefined } : await this.transport.request('session/read', { runtime, sessionId: id })
      const held = this.#snapshot.sessions.get(key)
      if (!held || held.itemsLoaded || this.#releasedTranscripts.get(key) !== released || connection !== this.#chatConnectionGeneration ||
          released.removal !== (this.#sessionRemovalRevisions.get(key) ?? 0) ||
          session.runtime !== runtime || session.id !== id || !session.itemsLoaded || session.partialHistory) return false
      const { heard } = released
      let newer = false, advanced = false
      if (snapshot) {
        const { watermark, identity } = snapshot, newest = released.latest
        if (!this.#validTranscriptFence(watermark) || !/^[a-f0-9]{64}$/.test(identity) ||
            transcriptFingerprint(canonicalTranscriptBody(session.turns).canonical) !== identity) return 'refused'
        const known = watermark.epoch === newest.epoch && watermark.generation === newest.generation
        if (known && (watermark.sequence < newest.sequence || watermark.revision < newest.revision)) return newest !== latest ? 'moved' : 'refused'
        newer = known && watermark.sequence > newest.sequence
        // The host moved on from the copy this body was, and told nothing of the chat: what it has now is the chat.
        advanced = newer && !released.changed
      }
      let missing: ReadonlyMap<string, string> | null = null
      if (!advanced && !heard.heldBy(session.turns, newer)) {
        if (!snapshot && released.changed !== changed) return 'moved'
        // Nothing is written by showing it, and what it lacks is not on the screen either way. An empty copy shows nothing.
        if (!released.asked || !session.turns.length) return 'refused'
        missing = heard.missingFrom(session.turns, newer)
      }
      // The last thing said wins, whoever said it. What was told here stands in the held conversation, and only fills
      // what the copy leaves out.
      const { title, named: _named, ...rest } = held, copy = { ...factsOf(session.title === undefined ? held : rest), ...session, turns: heard.fill(session.turns),
        ...(snapshot || released.changed === changed ? {} : { status: held.status }) }
      const sessions = new Map(this.#snapshot.sessions)
      // A window still showing the name the host's copy had was told no other: a newer one on that copy is news to it.
      sessions.set(key, withListFactsOf(copy, !released.titled && (title ?? null) === released.hostTitle ? rest : held))
      this.#patch({ sessions })
      if (missing) this.#missingFromCopy.set(key, [...this.#missingFromCopy.get(key) ?? [], { heard, newer, lost: missing }])
      this.#settleMissing(key, copy.turns, held.turns, !!missing)
      this.#releasedTranscripts.delete(key)
      this.#transcriptRecoveryBlocked.delete(key)
      if (snapshot) this.#transcriptCursors.set(key, { watermark: snapshot.watermark, lastFingerprint: null })
      return true
    }
    const run = (async (): Promise<boolean> => {
      try {
        let result = await attempt()
        for (let again = 0; result === 'moved' && again < 2; again++) result = await attempt()
        if (result === 'moved' || result === 'refused') released.refused = ends
        return result === true
      } catch { return false }
      finally { release() }
    })()
    released.inFlight = run
    released.flightConnection = connection
    void run.then(opened => {
      if (released.inFlight === run) { released.inFlight = undefined; released.flightConnection = undefined; released.asked = false }
      // Its turn ended while the refused copy was on its way.
      if (!opened && released.refused === ends && released.ends !== ends) void this.restoreTranscript(runtime, id, false)
    })
    return run
  }

  /**
   * Says what a chat still lacks, now that it is as `turns` has it: less once a later copy brings some of it back, and
   * nothing once all of it is there. Its place moves only with a new loss, or when its turn is gone or named otherwise.
   */
  #settleMissing(key: SessionKey, turns: readonly Turn[], before: readonly Turn[], found = false): void {
    const told = this.#missingFromCopy.get(key), shown = this.#snapshot.missingFromCopy.get(key), last = turns[turns.length - 1]
    if (!told || !last) return
    const still = told.flatMap(entry => {
      const now = entry.heard.missingFrom(turns, entry.newer), lost = new Map([...entry.lost].filter(([place]) => now?.has(place)))
      return lost.size ? [{ ...entry, lost }] : []
    })
    if (!still.length) { this.dismissMissingFromCopy(key); return }
    this.#missingFromCopy.set(key, still)
    // A piece can be lost to two copies in turn.
    const words = still.reduce<string[]>((all, { lost }) => [...all, ...[...lost.values()].filter(piece => piece && !all.includes(piece))], []).join('\n\n')
    const after = found || !shown ? last.id : turns.some(turn => turn.id === shown.after) ? shown.after : (turns[before.findIndex(turn => turn.id === shown.after)] ?? last).id
    if (shown?.words !== words || shown.after !== after) this.#patch({ missingFromCopy: new Map(this.#snapshot.missingFromCopy).set(key, { words, after }) })
  }

  /** The person has read that part of a chat is not in the saved conversation. */
  dismissMissingFromCopy(key: SessionKey): void {
    this.#missingFromCopy.delete(key)
    if (!this.#snapshot.missingFromCopy.has(key)) return
    const missingFromCopy = new Map(this.#snapshot.missingFromCopy)
    missingFromCopy.delete(key)
    this.#patch({ missingFromCopy })
  }

  /** Moves the newest this window heard of an unloaded chat to `fence`, and notes whether something was missed before it. */
  #heardOfReleased(released: { latest: TranscriptWatermark; heard: HeardTranscript }, fence: unknown): void {
    if (!this.#validTranscriptFence(fence)) { released.heard.missed(false); return }
    const { latest } = released, same = fence.epoch === latest.epoch && fence.generation === latest.generation
    if (!same || fence.sequence > latest.sequence) released.latest = fence
    if (!same || fence.sequence !== latest.sequence + 1) released.heard.missed(same && fence.sequence > latest.sequence)
  }

  #validTranscriptFence(value: unknown): value is TranscriptWatermark {
    if (!value || typeof value !== 'object') return false
    const fence = value as Partial<TranscriptWatermark>
    return typeof fence.epoch === 'string' && !!fence.epoch && typeof fence.generation === 'string' && !!fence.generation &&
      Number.isSafeInteger(fence.revision) && (fence.revision ?? -1) >= 0 && Number.isSafeInteger(fence.sequence) && (fence.sequence ?? -1) >= 0
  }

  async #recoverTranscript(runtime: RuntimeId, id: SessionId, pending: { owner: object; capture: PendingTranscript; base: TranscriptWatermark; connection: number; removal: number; inFlight: boolean; dirty: boolean; eligible: boolean }): Promise<void> {
    const key = sessionKey(runtime, id)
    if (pending.inFlight || !pending.eligible) return
    pending.inFlight = true
    pending.dirty = false
    const change = this.#transcriptChange, draftRevision = this.drafts.revision
    try {
      const snapshot = await this.transport.request('session/cache-snapshot', { runtime, sessionId: id })
      const captured = pending.capture.inspect()
      const held = this.#snapshot.sessions.get(key)
      const cursor = captured.watermark
      if (!snapshot || !held || this.#transcriptChange !== change || this.drafts.revision !== draftRevision || this.#transcriptPending.get(key) !== pending || pending.connection !== this.#chatConnectionGeneration ||
          pending.removal !== (this.#sessionRemovalRevisions.get(key) ?? 0) || captured.unresolved || !cursor || !pending.eligible ||
          snapshot.session.runtime !== runtime || snapshot.session.id !== id || !snapshot.session.itemsLoaded || snapshot.session.partialHistory ||
          !this.#validTranscriptFence(snapshot.watermark) || snapshot.watermark.epoch !== pending.base.epoch ||
          snapshot.watermark.generation !== pending.base.generation || snapshot.watermark.sequence < cursor.sequence ||
          snapshot.watermark.revision < cursor.revision || !/^[a-f0-9]{64}$/.test(snapshot.identity) ||
          transcriptFingerprint(canonicalTranscriptBody(snapshot.session.turns).canonical) !== snapshot.identity) return
      // This first recovery slice accepts only an empty held transcript and
      // an actual snapshot containing every captured unseen assistant delta.
      // Nonempty or richer local material remains protected for reconciliation.
      if (held.turns.length !== 0 || transcriptBodyFingerprint({ ...held, turns: [] }) !== transcriptBodyFingerprint({ ...snapshot.session, turns: [] })) return
      for (const turn of captured.turns) for (const item of turn.items) {
        const text = item.delta.assistantText
        const found = snapshot.session.turns.find(value => value.id === turn.id)?.items.find(value => value.id === item.id)
        if (typeof text !== 'string' || !found || found.type !== 'assistantMessage' || !found.text.includes(text)) return
      }
      if (!pending.capture.retire({ ...snapshot.watermark, full: true, identityValid: true }, pending.owner, true)) return
      const sessions = new Map(this.#snapshot.sessions)
      sessions.set(key, withListFactsOf(snapshot.session, held))
      this.#patch({ sessions })
      this.#transcriptPending.delete(key)
      this.#transcriptCursors.set(key, { watermark: snapshot.watermark, lastFingerprint: null })
      this.#transcriptRecoveryBlocked.delete(key)
    } catch { /* Retain the body and pending material; another event can retry. */ }
    finally {
      pending.inFlight = false
      if (pending.dirty && this.#transcriptPending.get(key) === pending) void this.#recoverTranscript(runtime, id, pending)
    }
  }

  #acceptTranscriptEvent(runtime: RuntimeId, event: AgentEvent, fence: unknown): void {
    const id = event.type === 'session/started' ? event.session.id : event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : undefined
    if (!id) {
      // An addressed cursor that cannot be associated with a session is not
      // proof that any held session saw the complete stream.
      if (fence !== undefined) {
        this.#transcriptChange++
        for (const key of this.#transcriptCursors.keys()) this.#transcriptRecoveryBlocked.add(key)
        this.#transcriptAuthority.clear()
        this.#transcriptCursors.clear()
      }
      this.#onEvent(runtime, event)
      return
    }
    const key = sessionKey(runtime, id), released = this.#releasedTranscripts.get(key)
    if (released) {
      const valid = this.#validTranscriptFence(fence), last = released.lastEvent, text = JSON.stringify(event)
      if (valid && last?.text === text && last.fence.epoch === fence.epoch && last.fence.generation === fence.generation &&
          last.fence.sequence === fence.sequence && last.fence.revision === fence.revision) return
      released.lastEvent = valid ? { fence, text } : undefined
      this.#heardOfReleased(released, fence)
      released.changed++
      if (event.type === 'turn/completed' || event.type === 'session/detached') released.ends++
      this.#transcriptChange++
      this.#transcriptRecoveryBlocked.add(key)
      this.#transcriptCursors.delete(key)
      const message = event.type.startsWith('turn/') || event.type.startsWith('item/') || event.type === 'notice' || event.type === 'error'
      if (event.type === 'session/started') {
        const { title, named: _named, archived: _archived, quietSince: _quiet, ...facts } = factsOf(event.session), held = this.#snapshot.sessions.get(key)
        // The name the host's copy had all along is no answer to one a person gave in the list.
        const named = title != null && (released.titled || title !== released.hostTitle)
        if (named) released.titled = true
        if (held) this.#patch({ sessions: new Map(this.#snapshot.sessions).set(key, named ? titledAs({ ...held, ...facts }, event.session) : { ...held, ...facts }) })
      } else if (!message) {
        if (event.type === 'session/title') released.titled = true
        this.#onEvent(runtime, event)
      }
      if (message || event.type === 'session/started') {
        released.heard.hear(event)
        this.#notifyPublication(event)
      }
      void this.restoreTranscript(runtime, id, false)
      return
    }
    const entry = this.#transcriptAuthority.get(key), cursorEntry = this.#transcriptCursors.get(key), previous = cursorEntry?.watermark
    this.#transcriptChange++
    this.#transcriptReceipts.delete(key)
    let fingerprint: string | null = null
    if (previous) {
      try { fingerprint = transcriptFingerprint(JSON.stringify(event)) } catch { /* An unrepresentable event cannot authorize eviction. */ }
    }
    let pending = this.#transcriptPending.get(key)
    if (pending && (pending.connection !== this.#chatConnectionGeneration || pending.removal !== (this.#sessionRemovalRevisions.get(key) ?? 0))) {
      // Keep the old owner's data without feeding a replacement owner's events
      // into it. Recovery of orphaned incarnations is deliberately unresolved.
      this.#transcriptOrphans.add(pending.capture)
      this.#transcriptPending.delete(key)
      pending = undefined
    }
    const isExactDuplicate = previous && this.#validTranscriptFence(fence) && fence.epoch === previous.epoch && fence.generation === previous.generation && fence.sequence === previous.sequence && fence.revision === previous.revision && !!cursorEntry?.lastFingerprint && fingerprint === cursorEntry.lastFingerprint
    const isGap = previous && this.#validTranscriptFence(fence) && fence.epoch === previous.epoch && fence.generation === previous.generation && fence.sequence > previous.sequence + 1 && fence.revision >= previous.revision
    if (!pending && previous && !isExactDuplicate && (isGap || !this.#validTranscriptFence(fence) || fence.epoch !== previous.epoch || fence.generation !== previous.generation || fence.sequence <= previous.sequence)) {
      const owner = {}
      pending = { owner, capture: new PendingTranscript({ runtime, sessionId: id, owner }), base: previous, connection: this.#chatConnectionGeneration, removal: this.#sessionRemovalRevisions.get(key) ?? 0, inFlight: false, dirty: false,
        eligible: !!isGap && event.type === 'item/delta' && event.delta.kind === 'assistantText' && (this.#snapshot.sessions.get(key)?.turns.length === 0) }
      this.#transcriptPending.set(key, pending)
    }
    if (pending) {
      const result = pending.capture.observe(event, fence, pending.owner)
      if (result === 'duplicate') return
      if (result === 'unresolved' || result === 'ignored') { if (this.#adjacentReadChanges?.key === key) { this.#adjacentReadChanges.changes.unseen = true; this.#adjacentReadChanges.changes.coverageInvalid = true } pending.eligible = false; this.#transcriptRecoveryBlocked.add(key); this.#transcriptAuthority.delete(key); this.#transcriptCursors.delete(key); return }
      if ((event.type !== 'item/delta' && event.type !== 'session/status') || (event.type === 'item/delta' && event.delta.kind !== 'assistantText')) {
        pending.eligible = false
        const held = this.#snapshot.sessions.get(key)
        if (held) pending.capture.retainLocal(held, pending.owner)
        if (event.type === 'session/started') return
      }
      pending.dirty = true
    }
    if (previous && this.#validTranscriptFence(fence) && fence.epoch === previous.epoch && fence.generation === previous.generation &&
        fence.sequence <= previous.sequence) {
      if (fence.sequence !== previous.sequence || fence.revision !== previous.revision || !cursorEntry?.lastFingerprint ||
          fingerprint !== cursorEntry.lastFingerprint) { if (this.#adjacentReadChanges?.key === key) { this.#adjacentReadChanges.changes.unseen = true; this.#adjacentReadChanges.changes.coverageInvalid = true } this.#transcriptRecoveryBlocked.add(key); this.#transcriptAuthority.delete(key); this.#transcriptCursors.delete(key) }
      return
    }
    const next = previous && this.#validTranscriptFence(fence) && fence.epoch === previous.epoch && fence.generation === previous.generation &&
      fence.sequence === previous.sequence + 1 && fence.revision >= previous.revision ? fence : null
    if (previous && !next) { if (this.#adjacentReadChanges?.key === key) { this.#adjacentReadChanges.changes.unseen = true; this.#adjacentReadChanges.changes.coverageInvalid = true } this.#transcriptRecoveryBlocked.add(key); this.#transcriptCursors.delete(key) }
    if (next && fingerprint) this.#transcriptCursors.set(key, { watermark: next, lastFingerprint: fingerprint })
    this.#transcriptAuthority.delete(key)
    const beforeAdjacentEvent = this.#adjacentReadChanges?.key === key ? this.#snapshot.sessions.get(key) : undefined
    this.#onEvent(runtime, event)
    if (this.#adjacentReadChanges?.key === key) {
      const owner = this.#adjacentReadChanges, after = this.#snapshot.sessions.get(key)
      if (owner.collectingFences) {
        if (beforeAdjacentEvent !== owner.lastBody) owner.localChanged = true
        owner.changes.observeFence(this.#validTranscriptFence(fence) ? fence : null)
        owner.lastBody = after
      }
      owner.changes.observe(event, beforeAdjacentEvent, after)
    }
    if (pending) void this.#recoverTranscript(runtime, id, pending)
    const current = this.#snapshot.sessions.get(key)
    if (next && fingerprint && current && entry && !this.#transcriptProtected(key, current)) {
      // A later receipt must re-verify the whole session. Keep only the cursor
      // and last-event fingerprint here; do not serialize a body per delta.
      this.#transcriptAuthority.set(key, { watermark: next, lastFingerprint: fingerprint, sessionFingerprint: entry!.sessionFingerprint, hostTitle: entry!.hostTitle })
    }
  }

  #applyChatRoots(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false
    const snapshot = value as { epoch?: unknown; revision?: unknown; roots?: unknown }
    if (typeof snapshot.epoch !== 'string' || !snapshot.epoch || !Number.isSafeInteger(snapshot.revision) || (snapshot.revision as number) < 0 ||
        !Array.isArray(snapshot.roots) || !snapshot.roots.every(root => typeof root === 'string')) return false
    const current = this.#chatRootsVersion
    if (current && (snapshot.epoch !== current.epoch || (snapshot.revision as number) <= current.revision)) return true
    this.#chatRootsVersion = { epoch: snapshot.epoch, revision: snapshot.revision as number }
    this.#keepChatRoots(snapshot.roots as string[])
    return true
  }

  #keepChatRoots(values: readonly string[]): void {
    const roots = [...new Set(values)]
    const old = this.#snapshot.chatsFolderRoots
    if (roots.length !== old.length || roots.some((root, index) => root !== old[index])) this.#patch({ chatsFolderRoots: roots })
  }

  #applyChatsPreferences(preferences: Readonly<Record<string, unknown>>, generation: number): void {
    if (generation !== this.#chatConnectionGeneration) return
    const parsed = readChatsPreferences(preferences)
    const valid = this.#applyChatRoots(preferences['chatsFolderRootsSnapshot'])
    if (!valid && !Object.hasOwn(preferences, 'chatsFolderRootsSnapshot') && !this.#chatRootsVersion) this.#keepChatRoots(parsed.chatsFolderRoots)
    this.#patch({ chatsFolder: parsed.chatsFolder })
  }

  constructor(url = transportUrl()) {
    this.drafts = new Drafts(undefined, {
      onMemoryOnly: () => this.infoNotice('warning', 'Draft not saved for a reload — it stays only while this window is open.', 'app:drafts'),
      onTooLong: () => this.infoNotice('warning', 'This draft is too long to keep after HarnessDesk quits.', 'app:drafts'),
    })
    this.#snapshot = { ...this.#snapshot, recoverableDrafts: this.drafts.recoverableSnapshot() }
    this.drafts.onRecoverableChange(() => this.#patch({ recoverableDrafts: this.drafts.recoverableSnapshot() }))
    const pending = pendingFailedStarts()
    for (const [id, start] of pending) this.#failedStartChanges.set(id, start)
    this.#snapshot = { ...this.#snapshot,
      failedStarts: [...pending.values()].filter((start): start is FailedStart => start !== null),
      pendingFailedStarts: new Map([...pending.keys()].map(id => [id, 'local' as const])),
    }
    this.transport = new Transport(url, {
      onEvent: (runtime, event, fence) => this.#acceptTranscriptEvent(runtime, event, fence),
      onRequest: (method, params) => {
        if (method === 'session/cache-snapshot' || method === 'session/prepare-eviction' || !params || typeof params !== 'object') return
        const target = params as { runtime?: unknown; sessionId?: unknown }
        const { runtime: runtimeValue, sessionId: targetSession } = target
        if (typeof runtimeValue !== 'string' || !runtimeValue || typeof targetSession !== 'string' || !targetSession) return
        return this.retainTranscript(runtimeValue as RuntimeId, targetSession as SessionId)
      },
      onNotification: (notification) => {
        if (notification.method === 'session/cache-invalidated') {
          this.#transcriptChange++
          const key = sessionKey(notification.params.runtime, notification.params.sessionId)
          if (this.#adjacentReadChanges?.key === key && this.#adjacentReadChanges.collectingFences) {
            const fence = notification.params.watermark
            this.#adjacentReadChanges.changes.observeFence(this.#validTranscriptFence(fence) ? fence : null)
          }
          const released = this.#releasedTranscripts.get(key)
          const cursor = this.#transcriptCursors.get(key)?.watermark, prior = this.#transcriptReproof.get(key)
          const floor = cursor ?? (prior?.change === this.#transcriptChange - 1 && prior.connection === this.#chatConnectionGeneration &&
            prior.removal === (this.#sessionRemovalRevisions.get(key) ?? 0) ? prior.watermark : undefined)
          const incoming = notification.params.watermark
          // A continuous, known session invalidation only changes that session's
          // planning evidence. Actual unload receipts still carry the original
          // global change and must be freshly proved before a body is dropped.
          if (floor && this.#snapshot.sessions.has(key) && !released && !this.#transcriptPending.has(key) &&
              this.#transcriptOrphans.size === 0 && this.#releasedOrphans.length === 0 &&
              this.#validTranscriptFence(incoming) && incoming.epoch === floor.epoch && incoming.generation === floor.generation &&
              incoming.sequence === floor.sequence + 1 && incoming.revision >= floor.revision) {
            for (const [other, receipt] of this.#transcriptReceipts) {
              if (other !== key && receipt.planningChange === this.#transcriptChange - 1) receipt.planningChange = this.#transcriptChange
            }
          }
          if (!released && !this.#transcriptPending.has(key) && floor && this.#validTranscriptFence(incoming) &&
              incoming.epoch === floor.epoch && incoming.generation === floor.generation &&
              incoming.sequence > floor.sequence && incoming.revision >= floor.revision) {
            const body = this.#snapshot.sessions.get(key)
            try {
              if (!body?.itemsLoaded) throw new Error('No loaded transcript')
              const fingerprint = transcriptSessionFingerprint(body)
              if (!cursor && prior && (prior.body.deref() !== body || prior.fingerprint !== fingerprint || prior.draftRevision !== this.drafts.revision)) throw new Error('Transcript changed during invalidation')
              this.#transcriptReproof.set(key, { watermark: incoming, change: this.#transcriptChange, connection: this.#chatConnectionGeneration,
                removal: this.#sessionRemovalRevisions.get(key) ?? 0, draftRevision: this.drafts.revision, body: new WeakRef(body),
                fingerprint, owners: new Set(this.#transcriptOwners.get(key)) })
            } catch { this.#transcriptReproof.delete(key) }
          } else this.#transcriptReproof.delete(key)
          if (released) {
            this.#heardOfReleased(released, notification.params.watermark)
            if (released.changed) void this.restoreTranscript(notification.params.runtime, notification.params.sessionId, false)
            this.#transcriptRecoveryBlocked.add(key)
          }
          if (this.#transcriptCursors.has(key)) this.#transcriptRecoveryBlocked.add(key)
          this.#transcriptAuthority.delete(key)
          this.#transcriptCursors.delete(key)
          this.#transcriptReceipts.delete(key)
        }
        if (notification.method === 'chats/rootsChanged') this.#applyChatRoots(notification.params)
        if (notification.method === 'app/approvals/changed') this.#applyApprovals(notification.params)
        if (notification.method === 'app/inbox/kept') this.#keptByHost(notification.params.entry)
        if (notification.method === 'command/questionClosed') {
          const { ask } = notification.params
          const commandWithdrawals = new Set([...this.#snapshot.commandWithdrawals, ask].slice(-64))
          const commandQuestion = this.#snapshot.commandQuestion
          this.#patch({ commandWithdrawals, ...(commandQuestion?.ask.ask === ask ? { commandQuestion: null } : {}) })
        }
        if (notification.method === 'account/changed') {
          this.#harnessDeskAccountRequested = true
          this.#harnessDeskAccountRevision += 1
          this.#patch({ harnessDeskAccount: notification.params.status })
        }
        if (notification.method === 'app/features/changed') { ++this.#featureRevision; this.#applyFeatures(notification.params) }
        const said = notification.method === 'lead/changed' ? leadReply(this.lead.state) : undefined
        this.lead.changed(notification)
        if (said !== undefined && this.#snapshot.workbench.navigation.current.kind === 'lead' && leadReply(this.lead.state) > said)
          this.#answerShown('lead')
        if (this.#snapshot.features?.mobile && !this.#snapshot.features.problem) this.phone.changed(notification)
        this.assistants.changed(notification)
        if (notification.method === 'runtime/defaultsChanged') {
          const { runtime, values } = notification.params
          // A read already on its way was asked about the values these replace.
          this.#nextDraftRevision(runtime)
          this.#draftsByRuntime = { ...this.#draftsByRuntime, [runtime]: values }
          if (this.#snapshot.activeRuntime === runtime) {
            this.#patch({ draftValues: this.#pickedDraftValues(runtime) })
            void this.loadDraftOptions()
          } else void this.newSessionDefaultsFor(runtime).catch(() => {})
        }
        this.seatCarryOn.changed(notification)
        if (notification.method === 'provenance/changed') {
          const { project, revision, health } = notification.params
          if (revision > (this.#snapshot.provenanceRevision.get(project) ?? -1)) this.#keepCaptureHealth(health)
        }
        if (notification.method === 'sync') {
          for (const [key, pending] of this.#transcriptPending) {
            const held = this.#snapshot.sessions.get(key)
            if (held) pending.capture.retainLocal(held, pending.owner)
            pending.eligible = false
          }
          this.#transcriptChange++
          for (const key of this.#transcriptCursors.keys()) this.#transcriptRecoveryBlocked.add(key)
          this.#transcriptAuthority.clear()
          this.#transcriptCursors.clear()
          this.#transcriptReceipts.clear()
          const sessions = new Map<SessionKey, Session>()
          const rawSessions = Array.isArray(notification.params.sessions)
            ? notification.params.sessions
            : []
          for (const session of rawSessions) {
            if (session && typeof session === 'object' && session.runtime && session.id) {
              const key = sessionKey(session.runtime, session.id)
              const held = this.#snapshot.sessions.get(key)
              // A closed body's metadata is silent about the transcript this
              // window already shows. A full sync still replaces it outright.
              // What the list says of it is not the body's, and may have changed while this window was away.
              const released = this.#releasedTranscripts.get(key)
              released?.heard.missed(false)
              const synced = held && (released || this.#transcriptPending.has(key))
                ? withListFactsOf(released ? { ...held, ...factsOf(session) } : held, session)
                : !session.itemsLoaded && held
                  // Entire turns may have arrived while disconnected. Keep the
                  // displayed text until the visible pane reads the latest body.
                  ? { ...mergeRead(held, session), turns: held.turns, itemsLoaded: false }
                  : session
              sessions.set(key, this.#pendingConversationNotices.apply(synced))
            }
          }
          for (const key of this.#transcriptTouches.keys()) if (!sessions.has(key)) this.#transcriptTouches.delete(key)
          // Replaced by the host's current waiting replies and unconfirmed sends.
          const queues = new Map<SessionKey, SessionQueue>()
          for (const entry of Array.isArray(notification.params.queues) ? notification.params.queues : []) {
            queues.set(sessionKey(entry.runtime, entry.sessionId), entry.queue)
          }
          // And the merges it was asked for: one can have been made, or have stopped, while no window was open.
          const merges = new Map<SessionKey, WorktreeMergeAsked>()
          for (const entry of Array.isArray(notification.params.merges) ? notification.params.merges : []) {
            merges.set(sessionKey(entry.runtime, entry.sessionId), entry.merge)
          }
          // Same rule for background tasks: the host sends every conversation
          // that has any, so one that is missing has none left.
          const tasks = new Map<SessionKey, readonly BackgroundTask[]>()
          for (const entry of Array.isArray(notification.params.tasks) ? notification.params.tasks : []) {
            tasks.set(sessionKey(entry.runtime, entry.sessionId), entry.tasks)
          }
          // Every runtime's health arrives with the sync, so the broken ones
          // are drawn broken from the first frame, not once each is selected.
          const healthByRuntime: Record<string, RuntimeHealth> = {}
          for (const entry of Array.isArray(notification.params.health) ? notification.params.health : []) {
            healthByRuntime[entry.runtime] = entry.health
          }
          const runtimes = Array.isArray(notification.params.runtimes)
            ? notification.params.runtimes
            : []
          if (this.#snapshot.runtimes.some(old => !runtimes.some(current => current.id === old.id))) invalidateInstalledAgents(this)
          for (const id of new Set([...this.#snapshot.runtimes.map(runtime => runtime.id), ...runtimes.map(runtime => runtime.id)])) {
            this.#accountOwners.set(id, (this.#accountOwners.get(id) ?? 0) + 1)
          }
          // Anything already asked was asked over an earlier connection, maybe of a host that has since started
          // its agents again.
          const askedBefore = this.#accountReads.size > 0
          this.#patch({
            sessions,
            seatActivities: new Map(),
            queues,
            merges,
            tasks,
            runtimes,
            healthByRuntime,
            plugins: Array.isArray(notification.params.plugins) ? notification.params.plugins : [],
            contributions: Array.isArray(notification.params.contributions) ? notification.params.contributions : [],
            activeRuntime:
              this.#snapshot.activeRuntime ?? runtimes[0]?.id ?? null,
            defaultRuntime:
              this.#snapshot.defaultRuntime ?? this.#snapshot.activeRuntime ?? runtimes[0]?.id ?? null,
          })
          for (const runtime of runtimes) this.#historyRemovedRuntimes.delete(runtime.id)
          if (askedBefore) {
            const held = { ...this.#snapshot.accountsByRuntime }
            for (const runtime of runtimes) this.#holdFromBefore(held, runtime.id)
            this.#patch({ accountsByRuntime: held })
            void this.loadAccounts({ background: true })
          }
          if (this.#historyLoaded || this.#historyPageChanges) void this.loadHistory({ reset: true, reconcile: true })
          void this.refreshRuntime({ background: true })
          void this.#resumeVisible()
          this.#scheduleTranscriptPressure()
        }
        if (notification.method === 'extension') {
          this.#onExtensionEvent(notification.params.event)
        }
        if (notification.method === 'runtime/healthChanged') {
          const id = notification.params.runtime
          if (notification.params.health.state === 'unavailable') {
            for (const key of this.#snapshot.retainedFolderSessions) {
              if (splitSessionKey(key).runtime === id) this.#retainMovedFolderSession(key, false)
            }
          }
          const previous = this.#snapshot.accountsByRuntime[id]
          const unverified = notification.params.health.state !== 'ready'
            && this.#snapshot.runtimes.find(entry => entry.id === id)?.slot?.forgetUnknown
          if (unverified) this.#accountReads.set(id, (this.#accountReads.get(id) ?? 0) + 1)
          // Every runtime's health is kept, so pickers and settings can draw
          // a dead agent dead wherever it appears.
          this.#patch({
            healthByRuntime: {
              ...this.#snapshot.healthByRuntime,
              [notification.params.runtime]: notification.params.health,
            },
            ...(unverified ? { accountsByRuntime: { ...this.#snapshot.accountsByRuntime, [id]: { accounts: [], signInMethods: previous?.signInMethods ?? [], unchecked: true } } } : {}),
          })
          // A sibling that came back may be where a spent account's sessions go.
          this.#startOnReadyRuntime()
          // `health` stays the *active* runtime's; taking any runtime's would
          // let a second account still starting up report the one you are
          // using as unavailable.
          if (notification.params.runtime === this.#snapshot.activeRuntime) {
            this.#activeHealthChange++
            this.#patch({
              health: notification.params.health,
              ...(unverified ? { account: this.#snapshot.accountsByRuntime[id] ?? null } : {}),
            })
            if (notification.params.health.state === 'ready') void this.refreshRuntime({ background: true })
          } else if (notification.params.health.state === 'ready') {
            // An account that has just come up can finally say how to sign in.
            void this.loadAccounts({ background: true })
          }
        }
        if (notification.method === 'flow/catalog/changed') this.#invalidateFlowCatalog()
        if (notification.method === 'consent/pending/changed') void this.refreshPendingConsent()
        if (notification.method === 'jobs/changed') {
          // The whole list, as `jobs/list` answers it: replaced, never merged.
          this.#patch({ pluginJobs: notification.params.jobs })
        }
        if (notification.method === 'runtime/infoChanged') {
          // Replace, never merge: the host sends the whole description, and
          // a field that went away (an update that was installed) must go.
          const { runtime, info } = notification.params
          this.#patch({
            runtimes: this.#snapshot.runtimes.map((entry) => (entry.id === runtime ? info : entry)),
          })
        }
        if (notification.method === 'runtime/added') {
          // A second account of an agent already in the list. Appended rather
          // than re-synced: a full sync would drop the panes' scroll and the
          // history page the user is halfway down.
          const { info } = notification.params
          this.#accountOwners.set(info.id, (this.#accountOwners.get(info.id) ?? 0) + 1)
          this.#historyRemovedRuntimes.delete(info.id)
          if (!this.#snapshot.runtimes.some((entry) => entry.id === info.id)) {
            this.#usageOwners.set(info.id, (this.#usageOwners.get(info.id) ?? 0) + 1)
            this.#patch({ runtimes: [...this.#snapshot.runtimes, info] })
            const removedDefault = this.#removedDefault
            if (removedDefault?.runtime === info.id) {
              this.#removedDefault = null
              if (defaultRuntimeOf(this.#snapshot) === removedDefault.fallback) {
                if (this.#snapshot.activeRuntime === removedDefault.fallback) void this.selectRuntime(info.id, { remember: false })
                else this.#patch({ defaultRuntime: info.id })
              }
            }
            // Its usage is read now, so it gets its reading or its Not reporting card without waiting for a refresh;
            // until that read is back it is not in `usageAsked`, and nothing calls it silent (#2111 review round 4).
            if (!(this.#snapshot.usageAsked ?? []).includes(info.id)) void this.loadUsage()
          }
          void this.loadAccounts({ background: true })
          // A runtime just added may be exactly what an Agent's `prefer` names.
          if (this.#agentsRequested) void this.loadAgentPlans()
        }
        if (notification.method === 'runtime/removed') {
          invalidateInstalledAgents(this)
          const { runtime } = notification.params
          const adjacent = this.#snapshot.adjacentSession
          if (adjacent && splitSessionKey(adjacent.key).runtime === runtime) {
            this.#adjacentGeneration++
            this.#patch({ adjacentSession: { ...adjacent, loading: false, error: 'This runtime is unavailable.' } })
          }
          this.#transcriptChange++
          for (const key of this.#transcriptCursors.keys()) if (splitSessionKey(key).runtime === runtime) { this.#transcriptRecoveryBlocked.add(key); this.#transcriptCursors.delete(key) }
          for (const key of this.#transcriptAuthority.keys()) if (splitSessionKey(key).runtime === runtime) this.#transcriptAuthority.delete(key)
          for (const key of this.#transcriptReceipts.keys()) if (splitSessionKey(key).runtime === runtime) this.#transcriptReceipts.delete(key)
          for (const key of this.#transcriptTouches.keys()) if (splitSessionKey(key).runtime === runtime) this.#transcriptTouches.delete(key)
          this.#accountOwners.set(runtime, (this.#accountOwners.get(runtime) ?? 0) + 1)
          this.#usageOwners.set(runtime, (this.#usageOwners.get(runtime) ?? 0) + 1)
          // An in-flight search can hold this runtime's rows. Invalidate the
          // request before filtering visible history so a late response cannot
          // put them back, then ask again for the runtimes still present.
          this.#historyRequestId += 1
          this.#historyPageRemovedRuntimes?.add(runtime)
          this.#historyRemovedRuntimes.add(runtime)
          this.#historyRows = this.#historyRows.filter(row => row.runtime !== runtime)
          const runtimes = this.#snapshot.runtimes.filter((entry) => entry.id !== runtime)
          const removedDefault = this.#snapshot.activeRuntime === runtime
          // A hand-off's agent that is gone gives way to the saved default.
          const keptDefault = this.#snapshot.defaultRuntime !== runtime
            && runtimes.some((entry) => entry.id === this.#snapshot.defaultRuntime) ? this.#snapshot.defaultRuntime : null
          const activeRuntime = removedDefault
            ? (keptDefault ?? runtimes[0]?.id ?? null)
            : this.#snapshot.activeRuntime
          // A default that is gone gives way to the agent new sessions now use.
          const defaultRuntime = this.#snapshot.defaultRuntime === runtime ? activeRuntime : this.#snapshot.defaultRuntime
          if (defaultRuntimeOf(this.#snapshot) === runtime && !this.#removedDefault) {
            this.#removedDefault = { runtime, fallback: defaultRuntime ?? activeRuntime }
          } else if (this.#removedDefault?.fallback === runtime) {
            this.#removedDefault = { ...this.#removedDefault, fallback: defaultRuntime ?? activeRuntime }
          }
          const searchQuery = this.#historyQuery
          const accountsByRuntime = { ...this.#snapshot.accountsByRuntime }
          delete accountsByRuntime[runtime]
          const healthByRuntime = { ...this.#snapshot.healthByRuntime }
          delete healthByRuntime[runtime]
          this.#forgetStartModels(runtime, { reads: true })
          this.#patch({
            runtimes,
            historyLoading: Boolean(searchQuery) || this.#historyPageChanges !== null,
            accountsByRuntime,
            healthByRuntime,
            usage: this.#snapshot.usage.filter((report) => report.runtime !== runtime),
            usageAsked: (this.#snapshot.usageAsked ?? []).filter((id) => id !== runtime),
            activeRuntime,
            defaultRuntime,
            historyIdentity: this.#snapshot.historyIdentity.filter((entry) => entry.runtime !== runtime),
            history: this.#snapshot.history.filter((entry) => entry.runtime !== runtime),
          })
          if (removedDefault && activeRuntime) void this.loadRoutes()
          if (searchQuery) void this.searchHistory(searchQuery)
          // Whatever a plan had it seated on may no longer be offered at all.
          if (this.#agentsRequested) void this.loadAgentPlans()
        }
        if (notification.method === 'storage/usageChanged') for (const listener of this.#storageListeners) listener(notification.params)
        if (notification.method === 'history/importChanged') {
          const { runtime, ...state } = notification.params
          this.#historyImportReads.set(runtime, (this.#historyImportReads.get(runtime) ?? 0) + 1)
          this.#patch({ historyImports: { ...this.#snapshot.historyImports, [runtime]: state },
            ...(state.state !== 'running' ? { historyRevision: this.#snapshot.historyRevision + 1 } : {}) })
        }
        if (notification.method === 'session/quietChanged') {
          const { runtime, sessionId, quietSince } = notification.params
          this.#changeQuiet(sessionKey(runtime, sessionId), quietSince)
        }
        if (notification.method === 'session/indexChanged') {
          const pins = pinsFromHost(notification.params.pinnedSessions)
          if (pins) this.#sessionPinsRevision++
          const pinsChanged = pins && (pins.length !== this.#snapshot.listPrefs.pinnedSessions.length || pins.some((key, index) => key !== this.#snapshot.listPrefs.pinnedSessions[index]))
          this.#patch({ historyRevision: this.#snapshot.historyRevision + 1, ...(pinsChanged ? { listPrefs: { ...this.#snapshot.listPrefs, pinnedSessions: pins } } : {}) })
          // A hold is pending until the host's own update shows the row unread; only then does a read row mean it was opened elsewhere.
          for (const row of notification.params.upserted) {
            const held = String(sessionKey(row.runtime, row.id))
            if (!this.#markedUnread.has(held)) continue
            if ((row.lastCompletedAt ?? 0) > (row.lastOpenedAt ?? 0)) this.#markedUnread.set(held, 'seen')
            else if (this.#markedUnread.get(held) === 'seen') this.#markedUnread.delete(held)
          }
          for (const row of notification.params.upserted) if ((row.lastCompletedAt ?? 0) > (row.lastOpenedAt ?? 0) && sessionVisible(this.#snapshot, sessionKey(row.runtime, row.id))) {
            if (this.#markedUnread.has(String(sessionKey(row.runtime, row.id)))) continue
            void this.transport.request('session/opened', { runtime: row.runtime, sessionId: row.id }).catch(error => this.resultNotice('error', describe(error)))
          }
          this.#changeHistory(notification.params.upserted, notification.params.removed, notification.params.firstPageCursor)
          // A folder opened again moved its conversations to the one there now: an open one follows.
          for (const row of notification.params.upserted) {
            const open = this.#snapshot.sessions.get(sessionKey(row.runtime, row.id)), held = open?.folderBinding
            // Or its saved birth was: the same folder, after an older one was unpacked into it.
            const moved = row.folderBinding && held?.path === row.folderBinding.path && !sameWorkspaceFolderIdentity(held.identity, row.folderBinding.identity)
            if (!open || !(moved || row.folderSince && open.folderSince !== row.folderSince)) continue
            this.#setSession({ ...open, folderSince: row.folderSince, folderBinding: row.folderBinding })
            // It went along to the folder that was opened again: what was refused over the one before is done with.
            const key = sessionKey(row.runtime, row.id)
            this.withdrawNotice(refusedNotice(key))
            if (folderRefusal(this.#lastResumeRefusal.get(key) ?? '')) this.withdrawNotice(resumeNotice(key))
          }
          // A Team's member and imported history are in no list: their archive is said beside the removal.
          for (const row of [...notification.params.upserted, ...notification.params.removed]) if (row.archived) this.#closeArchiving(sessionKey(row.runtime, row.id))
          for (const row of notification.params.upserted) if (row.archived === false) this.#leftArchive(sessionKey(row.runtime, row.id))
          // Listed again: a removal of it was undone, here or in another window.
          this.#forgetTakeBacks(notification.params.upserted.map(row => sessionKey(row.runtime, row.id)), true)
          // Archived in another window: what runs for it is known a moment after the row has gone.
          if ([...notification.params.upserted, ...notification.params.removed].some(row => row.archived)) {
            clearTimeout(this.#archivedRunningTimer)
            this.#archivedRunningTimer = setTimeout(() => void this.#readArchivedRunning(), 1_500)
          }
        }
        if (notification.method === 'session/removed') {
          if (notification.params.deleted) this.#forgetDeleted(sessionKey(notification.params.runtime, notification.params.sessionId))
          this.#transcriptChange++
          this.#transcriptAuthority.delete(sessionKey(notification.params.runtime, notification.params.sessionId))
          this.#dropRemoved(
            sessionKey(notification.params.runtime, notification.params.sessionId),
            notification.params.deleted,
          )
        }
        if (notification.method === 'agent/changed') {
          /* A file under the roster moved, or this machine's seats did. Read
             again only when a load has been asked for at least once — a
             window that never showed an Agent has nothing drawn from the
             roster to go stale — and only for a project this window shows:
             `null` is this machine's roster or `seating.json`, either of
             which touches every open project; a named one is the watched
             project root, which for a folder opened inside its checkout is
             that checkout's top rather than the folder itself — so both
             spellings of "this window's project" are checked. `checkoutRoot`,
             never `workspace.repo?.root`: for a linked worktree the latter is
             deliberately the *main* checkout, which the watch does not name.
             The dry run asks every runtime a question, so a notice for a
             project nobody here is looking at is not worth that. */
          const { project } = notification.params
          const workspace = this.#snapshot.workspace
          if (this.#agentsRequested && (project === null || project === workspace?.path ||
            project === workspace?.realPath || project === workspace?.checkoutRoot)) {
            void this.loadAgents()
          }
          // Every Agent a conversation was seated as, read again: a brief that moved on says so on its card.
          for (const key of this.#snapshot.seatAgents.keys()) {
            const [cwd, id] = JSON.parse(key) as [string, string]
            this.readSeatAgent(cwd, id)
          }
          // This Mac's seats may be what changed; read them again only where a
          // page has read them. A seating notice says which host revision it
          // represents, so one already drawn needs no round trip. Roster
          // notices carry none and preserve the older conservative reload.
          if (
            this.#snapshot.seating !== null &&
            (notification.params.revision === undefined ||
              notification.params.revision > this.#snapshot.seating.revision)
          ) {
            void this.loadSeating()
          }
        }
        if (notification.method === 'session/removed') {
          this.#dropRemoved(
            sessionKey(notification.params.runtime, notification.params.sessionId),
            notification.params.deleted,
          )
        }
        if (notification.method === 'usage/updated') {
          // One account at a time, so a slow source never holds up a fast one.
          const { report } = notification.params
          this.#usageEvents.set(report.runtime, (this.#usageEvents.get(report.runtime) ?? 0) + 1)
          const before = this.#snapshot.usage
          // One account however it is spelled: `null` and `"  "` are the same none (review of #216).
          const rest = before.filter(
            (entry) => entry.runtime !== report.runtime || usageAccount(entry) !== usageAccount(report),
          )
          const usage = [...rest, report]
          this.#patch({ usage })
          this.#syncUsageLimits()
          this.#announceUsage(before, usage)
          this.#startOnReadyRuntime()
        }
        if (notification.method === 'usage/removed') {
          const { runtime, account } = notification.params
          this.#usageEvents.set(runtime, (this.#usageEvents.get(runtime) ?? 0) + 1)
          this.#patch({
            usage: this.#snapshot.usage.filter(
              (entry) => entry.runtime !== runtime || usageAccount(entry) !== usageAccount({ account }),
            ),
          })
          // A sibling whose spent report went away is not out any more.
          this.#startOnReadyRuntime()
        }
        if (notification.method === 'usage/scanProgress') {
          this.#patch({ scan: notification.params.progress })
          this.#scanRefresh(notification.params.progress)
        }
        if (notification.method === 'carryOn/changed') {
          const { incident, key, resolvedByReply } = notification.params
          this.#carryOnChanged(incident, key, undefined, resolvedByReply)
        }
        if (notification.method === 'session/worktreeKept') {
          const { runtime, sessionId, message, aside } = notification.params
          this.resultNotice(aside ? 'warning' : 'info', message, aside ? this.#openFolder(runtime, sessionId) : undefined)
        }
        if (notification.method === 'session/turnCommitted') {
          const { runtime, sessionId, turnId } = notification.params
          const turn = closedTurnFilesKey(sessionKey(runtime, sessionId), turnId)
          this.#patch({ answeredTurns: new Map(this.#snapshot.answeredTurns).set(turn, (this.#snapshot.answeredTurns.get(turn) ?? 0) + 1) })
        }
        if (notification.method === 'worktree/mergeAsked') {
          const { runtime, sessionId, merge } = notification.params
          const key = sessionKey(runtime, sessionId)
          this.#keepMerge(key, merge)
          if (merge?.phase !== 'stopped') this.withdrawNotice(`merge:${key}`)
          // Told on the page the person is on: the computer's own notification stays away while the app is in front.
          if (merge?.phase === 'stopped' && !sessionVisible(this.#snapshot, key)) {
            const name = labelInWindow(this.#snapshot, runtime, sessionId), why = merge.reason ?? `Not merged into ${merge.base}.`
            this.resultNotice('warning', sanitizeText(`${name ? `“${name}”: ` : ''}${why.length > 240 ? `${why.slice(0, 239)}…` : why}`),
              { label: 'Open', run: () => void this.openSession(sessionId, { runtime }) }, undefined, `merge:${key}`)
            // Once it is on screen, it says so itself.
            this.#noticeWatches.set(`merge:${key}`, () => sessionVisible(this.#snapshot, key) ? 'settled' : null)
          }
        }
        if (notification.method === 'session/startRecovery/linked') {
          const { start: id, runtime, sessionId } = notification.params
          for (const start of this.#starts.values()) {
            if (start.record?.id === id) this.#updateDraftStart(start, { session: sessionKey(runtime, sessionId) })
          }
        }
        if (notification.method === 'session/startRecovery/changed') void this.#restoreFailedStarts()
        if (notification.method === 'person/notice') {
          this.#personNotice(notification.params.notice)
        }
        if (notification.method === 'seat/activity') {
          const activity = notification.params
          const seatActivities = new Map(this.#snapshot.seatActivities)
          seatActivities.set(JSON.stringify([activity.goal, activity.seat]), activity)
          this.#patch({ seatActivities })
        }
        if (notification.method === 'seat/ran') {
          const { goal, seat, ran } = notification.params
          const view = this.#snapshot.goals.get(goal)
          if (view) {
            const now = (one: SeatRecord): SeatRecord => one.id === seat ? { ...one, ran } : one
            this.#patch({ goals: new Map(this.#snapshot.goals).set(goal, { ...view, members: view.members.map(now),
              ...(view.pastMembers ? { pastMembers: view.pastMembers.map(now) } : {}) }) })
          }
        }
        if (notification.method === 'team/changed') {
          const { state } = notification.params
          const priorBoard = this.#snapshot.teams.get(state.id)
          if (!this.#currentTeamCapture(state.captured) || (compareTeamCapture(state.captured, priorBoard?.captured) ?? 0) < 0) return
          const order = ++this.#goalReadOrder
          const previous = this.#goalOrders.get(state.id)
          this.#goalOrders.set(state.id, { view: previous?.view ?? 0, board: order, present: order })
          const teams = new Map(this.#snapshot.teams).set(state.id, state)
          const current = this.#snapshot.goals.get(state.id)
          const goals = current ? new Map(this.#snapshot.goals).set(state.id, { ...current, board: state }) : this.#snapshot.goals
          this.#patch({ teams, goals })
        }
        if (notification.method === 'goal/changed') {
          this.#keepGoal(notification.params.view)
        }
        if (notification.method === 'finding/changed') {
          // Invalidation only, never a claim's body: reload the affected Goal, coalesced against a burst of these.
          this.#findingsRefresh(notification.params.goal)
        }
        if (notification.method === 'flow/changed') {
          // Whole, for the reason the board is: a round opening changes what
          // every card beside it means.
          const { room, runs } = notification.params
          const flowRuns = new Map(this.#snapshot.flowRuns)
          flowRuns.set(room, runs)
          this.#patch({ flowRuns })
        }
        if (notification.method === 'flow/execution-changed') {
          // Whole, for the same reason: a round or an evidence write changes
          // what a run status surface should be showing right now.
          const { execution } = notification.params
          const flowExecutions = new Map(this.#snapshot.flowExecutions)
          const previous = flowExecutions.get(execution.id)
          const selectionChanged = acceptedFindingEvidence(previous) !== acceptedFindingEvidence(execution)
          flowExecutions.set(execution.id, execution)
          this.#patch({ flowExecutions })
          // A person authorising extra rounds changes the findings run's budget
          // and current blind-round counts without changing the findings ledger.
          // Refresh the cached run views from this same push, rather than leaving
          // the Findings tab with the old denominator until it is reopened —
          // Accepted route evidence also changes which attempts read Not kept.
          // Reload the list for that transition; routine pushes still preserve
          // a person's paging position (#1094, #1091).
          if (selectionChanged) this.#findingsRefresh(execution.goal)
          else this.#findingRunsRefresh(execution.goal)
        }
        if (notification.method === 'evidence/changed') {
          const { room, evidence } = notification.params
          this.#keepBoardEvidence(room, evidence)
        }
        if (notification.method === 'trigger/changed') this.#triggersChanged(notification.params.project, notification.params.revision)
        if (notification.method === 'trigger/attention') {
          const { attention } = notification.params
          this.#patch({
            triggerAttention: { ...this.#snapshot.triggerAttention, [attention.id]: attention },
          })
        }
        if (notification.method === 'team/removed') {
          const { room } = notification.params
          this.#goalReads.delete(room)
          this.#goalOrders.delete(room)
          for (const list of this.#goalLists.values()) list.removed.add(room)
          const goals = new Map(this.#snapshot.goals)
          goals.delete(room)
          const teams = new Map(this.#snapshot.teams)
          teams.delete(room)
          const boardEvidence = new Map(this.#snapshot.boardEvidence)
          boardEvidence.delete(room)
          const boardEvidenceFailed = new Set(this.#snapshot.boardEvidenceFailed)
          boardEvidenceFailed.delete(room)
          const seatActivities = new Map([...this.#snapshot.seatActivities].filter(([, activity]) => activity.goal !== room))
          this.#patch({ goals, teams, boardEvidence, boardEvidenceFailed, seatActivities })
          /* A pane pointed at a room that no longer exists is a surface backed
             by nothing — it would draw the empty board rather than say why. It
             goes with the room, and whatever the pane was replacing comes
             back, which is what Back would have done. */
          this.#closeViewsOf(room)
        }
        if (notification.method === 'editor/plane') {
          // Whole, never merged — the host sends the complete plane on every
          // change, so a document that is missing is one that was closed.
          const editorPlane = notification.params.documents
          this.#patch({ editorPlane })
          this.#showEditorPlane(editorPlane)
        }
        if (notification.method === 'terminal/output' || notification.method === 'terminal/exited') {
          // Terminal bytes bypass the snapshot: they go straight to the pane
          // that draws them, and re-rendering the window per chunk would be
          // the worst possible use of a frame.
          for (const listener of this.#terminalListeners.get(notification.params.terminalId) ?? []) {
            listener(notification)
          }
          // A press of the browser's Run is waiting for its terminal's id;
          // whatever is printed meanwhile is kept for it, bounded.
          if (this.#earlyOutputHolds > 0) {
            const id = notification.params.terminalId
            const held = this.#earlyOutput.get(id)
            if (held !== undefined || this.#earlyOutput.size < 8) {
              const decoder = held?.decoder ?? new TextDecoder()
              const entry = held ?? { decoder, text: '' }
              this.#earlyOutput.set(id, notification.method === 'terminal/output'
                ? { ...entry, text: (entry.text + decodeTerminalChunk(decoder, notification.params.data)).slice(-16_384) }
                : { ...entry, exitCode: notification.params.exitCode })
            }
          }
        }
      },
      onStatus: (status) => {
        const previous = this.#snapshot.status
        if (status !== 'open') {
          if (previous === 'open' || this.#teamSnapshotEpoch !== undefined) this.#teamConnection++
          this.#teamSnapshotEpoch = undefined
          if (this.#snapshot.retainedFolderSessions.size) this.#patch({ retainedFolderSessions: new Set() })
          this.#hostClock.disconnect()
          if (status === 'closed' && this.#clockListening) { document.removeEventListener('visibilitychange', this.#clockVisibility); window.removeEventListener('focus', this.#clockVisibility); this.#clockListening = false }
          this.#transcriptChange++
          for (const key of this.#transcriptCursors.keys()) this.#transcriptRecoveryBlocked.add(key)
          this.#transcriptAuthority.clear()
          this.#transcriptCursors.clear()
          this.#transcriptReceipts.clear()
          this.#pendingRead++
          this.#patch({ pendingConsent: null })
          this.#chatConnectionGeneration += 1
          if (this.#snapshot.adjacentSession) this.#patch({ adjacentSession: { ...this.#snapshot.adjacentSession, loading: false, error: 'Connection lost. Reconnecting…' } })
          this.#chatRootsVersion = null
          // A restarted host numbers the Approvals list afresh; the next read takes it whole.
          this.#approvalsSeen = null
          this.#approvalsRead = null
          this.#featureRevision += 1
          this.#captureEpoch += 1
          this.#flowGeneration += 1
          this.#patch({ status, features: null, leadAvailable: false, captureHealth: new Map(), provenanceRevision: new Map(), retries: new Map() })
          this.lead.reset()
          this.phone.reset()
          this.assistants.reset()
          this.seatCarryOn.reset()
        } else {
          this.#patch({ status })
          if (previous !== 'open') { void this.#keepDrafts(); void this.#restoreFailedStarts(); void this.#readArchivedRunning(); void this.#readAside() }
          if (previous === 'reconnecting') {
            this.#invalidateFlowCatalog()
            void this.#negotiateClock()
            const adjacent = this.#snapshot.adjacentSession
            if (adjacent) { const { runtime, id } = splitSessionKey(adjacent.key); void this.openAdjacentSession(id, runtime) }
            void this.#refreshLeadAvailability()
            const generation = this.#chatConnectionGeneration
            // The same read refreshes the carry-on rules: an "Always do this" the host wrote while the link was down.
            const rules = this.#carryOnRulesRevision
            void this.transport.request('app/state/get', {}).then(preferences => {
              this.#applyChatsPreferences(preferences, generation)
              if (this.#applyCarryOnRules(preferences, rules) === 'overtaken') void this.loadCarryOnPolicy()
            }).catch(() => {})
          }
          if (previous !== 'open') void this.loadCaptureHealth().catch(() => {})
          // An assistant that opened HarnessDesk may already be asking when the window first connects.
          if (previous !== 'open') void this.assistants.refresh().catch(() => {})
          // Chat and seat questions alike: a seat already waiting on a person, or one a dropped link took away, comes back.
          if (previous !== 'open') void this.loadCarryOn()
          // A Flow's approval answered or withdrawn while the link was down.
          if (previous !== 'open') void this.refreshPendingConsent()
          if (previous === 'reconnecting' && this.#harnessDeskAccountRequested) void this.loadHarnessDeskAccount()
          // A job that ended while the link was down sent its `jobs/changed` to no one, and a restarted desk has
          // marked what it left running as interrupted: a Jobs list already read is read again.
          if (previous !== 'open' && this.#snapshot.pluginJobs !== null) void this.refreshJobs()
        }
      },
    })
    this.#hostClock = new HostClockController(() => this.transport.request('host/clock', {}), () => this.#patch({}))
    this.lead = createLeadState(this.transport, () => this.#snapshot.leadAvailable)
    this.phone = createPhoneState(this.transport)
    this.assistants = createAssistantsState(this.transport)
    this.phone.subscribe(() => { const phoneLink = this.#snapshot.features?.mobile === true && !this.#snapshot.features.problem; if (phoneLink !== this.#snapshot.phoneLink) this.#patch({ phoneLink }) })
    this.seatCarryOn = createSeatCarryOnState(this.transport)
    this.seatCarryOn.subscribe(() => this.#patch({ seatCarryOn: this.seatCarryOn.state, seatMoves: this.seatCarryOn.moves }))
    this.#watchWindowWidth()
    this.enableTranscriptCache()
    // Closing or reloading: the desk sees which by whether a window comes back under this name.
    if (typeof window !== 'undefined') window.addEventListener('pagehide', () => {
      void this.transport.request('app/window', { window: this.#windowName, page: this.#page, leaving: true }).catch(() => {})
    })
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  getSnapshot = (): AppSnapshot => this.#snapshot

  // ------------------------------------------------------------------ startup

  /** What was written and not sent, from before a quit; from here on the desk is told of every change. */
  async #keepDrafts(): Promise<void> {
    await this.drafts.connect({
      read: () => this.transport.request('app/unsent/get', {}),
      keep: async (key, draft, again, over) => {
        const answer = await this.transport.request('app/unsent/keep', { key, draft, over, ...(again ? { again } : {}) })
        return answer?.gone ? 'gone' : answer?.kept !== false
      },
    }).catch(() => {})
  }

  async #updateHarnessDeskAccount(request: () => Promise<import('@harnessdesk/protocol').HarnessDeskAccountStatus>): Promise<void> {
    this.#harnessDeskAccountRequested = true
    const revision = ++this.#harnessDeskAccountRevision
    const status = await request()
    if (revision === this.#harnessDeskAccountRevision) this.#patch({ harnessDeskAccount: status })
  }

  async loadHarnessDeskAccount(): Promise<void> {
    // A push or a later action supersedes this read, including its failure.
    const revision = this.#harnessDeskAccountRevision + 1
    try {
      await this.#updateHarnessDeskAccount(() => this.transport.request('account/status', {}))
    } catch {
      // A host without account support still opens the local desk.
      if (revision === this.#harnessDeskAccountRevision) this.#patch({ harnessDeskAccount: null })
    }
  }

  async signInToHarnessDesk(): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/signIn', {}))
  }
  async recoverHarnessDeskStorage(): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/recoverStorage', {}))
  }
  async openHarnessDeskSignIn(): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/openSignIn', {}))
  }
  async cancelHarnessDeskSignIn(): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/cancel', {}))
  }
  async signOutOfHarnessDesk(localOnly?: boolean): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/signOut', localOnly ? { localOnly: true } : {}))
  }
  async deleteHarnessDeskAccount(expected: HostParams<'account/delete'>): Promise<void> {
    try {
      await this.#updateHarnessDeskAccount(() => this.transport.request('account/delete', expected))
    } catch (error) {
      // The deletion superseded any status read already waiting on the connection.
      if ((error as { code?: unknown } | null)?.code === 'accountConfirmationStale') void this.loadHarnessDeskAccount()
      throw error
    }
  }
  async updateHarnessDeskProfile(nickname: string | null): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/updateProfile', { nickname }))
  }
  async renameHarnessDesk(name: string): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/renameDesk', { name }))
  }
  async setHarnessDeskReachable(reachable: boolean): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/setReachable', { reachable }))
  }
  async unlinkHarnessDeskPhone(deviceId: string): Promise<void> {
    await this.#updateHarnessDeskAccount(() => this.transport.request('account/unlinkPhone', { deviceId }))
  }

  #readPhoneLink(on: boolean): void { if (on) void this.phone.refresh().catch(() => {}); else this.phone.reset() }

  #readLeadChatControl(): void {
    void this.lead.readChatControl().catch(error => {
      // The facade exposes the reason in the chat's control notice. Without a
      // mounted conversation, keep a diagnostic instead of silently losing it.
      if (!this.#snapshot.activeSessionKey) console.warn('Lead chat control could not be read', error)
    })
  }

  #applyFeatures(features: DeskFeatureState): void {
    const previous = this.#snapshot
    const leadAvailable = features.lead === true && !features.problem
    const mobile = features.mobile === true && !features.problem
    this.#patch({ features, leadAvailable, phoneLink: mobile })
    if (!leadAvailable) this.lead.reset()
    else if (!previous.leadAvailable) this.#readLeadChatControl()
    if (!mobile) this.phone.reset()
    else if (!previous.phoneLink) this.#readPhoneLink(true)
  }

  readComputer(): Promise<import('@harnessdesk/protocol').ComputerState> {
    return this.transport.request('computer/state', {})
  }

  configureComputer(settings: import('@harnessdesk/protocol').ComputerSettings): Promise<import('@harnessdesk/protocol').ComputerState> {
    return this.transport.request('computer/configure', { settings })
  }

  requestComputerPermissions(): Promise<import('@harnessdesk/protocol').ComputerState> {
    return this.transport.request('computer/requestPermissions', {})
  }

  openComputerPermissionSettings(permission: import('@harnessdesk/protocol').ComputerPermission): Promise<void> {
    return this.transport.request('computer/openPermissionSettings', { permission })
  }

  readSimulator(): Promise<import('@harnessdesk/protocol').SimulatorState> {
    return this.transport.request('simulator/state', {})
  }

  setDefaultSimulator(udid: string | null): Promise<string | null> {
    return this.transport.request('simulator/setDefault', { udid })
  }

  removeSimulator(udid: string): Promise<void> {
    return this.transport.request('simulator/remove', { udid })
  }

  bootSimulator(udid: string): Promise<void> {
    return this.transport.request('simulator/boot', { udid })
  }

  readSimulatorFrame(udid: string): Promise<import('@harnessdesk/protocol').IosFrame> {
    return this.transport.request('simulator/frame', { udid })
  }

  tapSimulator(udid: string, x: number, y: number, frameId: string) {
    return this.transport.request('simulator/tap', { udid, x, y, frameId })
  }

  async loadFeatures(): Promise<void> {
    const revision = ++this.#featureRevision
    const state = await this.transport.request('app/features/read', {})
    if (revision === this.#featureRevision) this.#applyFeatures(state)
  }

  async setFeature(feature: DeskFeature, enabled: boolean): Promise<void> {
    const revision = ++this.#featureRevision
    const state = await this.transport.request('app/features/set', { feature, enabled })
    if (revision === this.#featureRevision) this.#applyFeatures(state)
  }

  async repairFeatures(): Promise<void> {
    const revision = ++this.#featureRevision
    const state = await this.transport.request('app/features/repair', {})
    if (revision === this.#featureRevision) this.#applyFeatures(state)
  }

  async #refreshLeadAvailability(): Promise<void> {
    try { await this.loadFeatures() } catch { /* Remain disabled until the host answers. */ }
  }

  async #negotiateClock(): Promise<void> {
    const generation = this.#chatConnectionGeneration
    try {
      const hello = await this.transport.request('host/hello', { clientVersion: '0.1.0' })
      if (generation === this.#chatConnectionGeneration && this.transport.status === 'open') this.#hostClock.connect(hello.capabilities?.hostClock === true)
    } catch { /* Unsupported or disconnected: keep the estimate unverified. */ }
  }

  /** The window's own last project is back, or there was none. */
  #started: Promise<unknown> = Promise.resolve()

  async connect(): Promise<void> {
    // The host can replay full sessions before the saved workspace is known.
    // Wait until its panes own their transcripts before requesting eviction
    // proofs, which otherwise transfer the very body about to be displayed.
    this.#pendingStartupLayouts++
    const preferences = this.#connectAndLoadPreferences()
    const workspace = preferences.then(() => this.loadWorkspaces()).finally(() => {
      this.#pendingStartupLayouts--
      this.#scheduleTranscriptPressure()
    })
    this.#started = workspace.catch(() => {})
    await Promise.all([
      workspace,
      preferences.then(({ history }) => Promise.all([
        history, this.refreshRuntime({ background: true }), this.loadPlugins(), this.loadAccounts({ background: true }),
      ])),
    ])
    // Goal history is additive to the ordinary conversation path. A damaged
    // migration stays visible as Goal-specific recovery state without making
    // the rest of the desk unusable.
    await this.loadGoals().catch(() => undefined)
    await this.#teamInbox.hydrate(this, () => this.#patch({}))
    // The header strip is up from the first frame, so what every plan has left
    // is loaded once here rather than on the first ⌘U. Cached readings answer
    // most of these without anyone being asked again.
    void this.loadUsage()
    // The editor plane is pushed the moment the socket opens, which is before
    // any of the above has run — so a plugin's file, marked while this window
    // was closed, arrived with no runtime to open it into. Projected again
    // now that there is one; a plane that was already shown is a no-op.
    this.#showEditorPlane(this.#snapshot.editorPlane)
  }

  async #connectAndLoadPreferences(): Promise<{ history: Promise<void> }> {
    if (!this.#clockListening) { document.addEventListener('visibilitychange', this.#clockVisibility); window.addEventListener('focus', this.#clockVisibility); this.#clockListening = true }
    this.transport.connect()
    await this.#waitForOpen()
    const generation = this.#chatConnectionGeneration
    const hello = await this.transport.request('host/hello', { clientVersion: '0.1.0' })
    if (generation === this.#chatConnectionGeneration && this.transport.status === 'open') this.#hostClock.connect(hello.capabilities?.hostClock === true)
    this.#patch({
      runtimes: hello.runtimes,
      activeRuntime: this.#snapshot.activeRuntime ?? hello.runtimes[0]?.id ?? null,
      defaultRuntime: this.#snapshot.defaultRuntime ?? this.#snapshot.activeRuntime ?? hello.runtimes[0]?.id ?? null,
      credentialProtection: hello.credentialProtection,
      home: hello.home,
      stateDir: hello.stateDir,
      goalMigrationPending: hello.goalMigrationPending,
    })
    void this.loadFeatures().catch(() => {})
    // The local index does not wait for an agent or its account catalogue.
    const history = this.loadHistory({ reset: true })
    // Preferences first: they may restore the runtime the user last worked
    // with, and everything below loads for whichever runtime is active.
    await this.loadPreferences()
    // Cloud account reads must never hold the local desk's startup open.
    void this.loadHarnessDeskAccount()
    return { history }
  }

  async #waitForOpen(): Promise<void> {
    if (this.transport.status === 'open') return
    await new Promise<void>((resolve) => {
      const off = this.subscribe(() => {
        if (this.#snapshot.status === 'open') {
          off()
          resolve()
        }
      })
    })
  }

  /**
   * Chooses the agent new sessions run as.
   *
   * A preference, not a navigation. The conversation on screen belongs to its
   * own agent and stays exactly where it is; the session list is every
   * agent's and stays where it was scrolled to; only a draft — which has no
   * agent of its own — takes on the new one, through `useRuntime()`. This
   * used to blank the list and replace the focused conversation with an
   * empty draft, and the whole window blinked for a pick that changes what
   * ⌘N does next.
   *
   * What the window already knows about the agent is swapped in the same
   * frame — its drafts, its health, its accounts — so nothing waits on the
   * wire that does not have to. What only the agent can answer (its models,
   * options, routes, skills, limits) is cleared and asked for, because a
   * Codex model list under a Claude label would be a lie for as long as the
   * request took.
   */
  async selectRuntime(runtime: RuntimeId, options: { readonly remember?: boolean; readonly save?: boolean; readonly thisChat?: boolean; readonly background?: boolean; readonly welcomeAdd?: boolean; readonly goingBack?: boolean } = {}): Promise<void> {
    // A pick the desk made for the person (`remember: false`) is not theirs:
    // it is not saved, and it leaves the first-launch pick free to move again.
    // It also reads in the background, which starts no idle agent, unless a
    // press of theirs made it (`background: false`: Add).
    // A pick for one draft (`thisChat`) is the person's, but for that chat
    // alone: it is not saved and the default for new sessions stays (#2421).
    // `save: false` is the person's pick for this one conversation only — a
    // hand-off: it holds for now, but the default the next launch starts
    // with stays the one they chose.
    const thisChat = options.thisChat === true
    const remember = options.remember !== false && !thisChat
    const save = remember && options.save !== false
    const replacingRemovedDefault = save && this.#removedDefault !== null
    if (save) this.#removedDefault = null
    const keepsDefault = thisChat || options.save === false
    const background = options.background ?? options.remember === false
    if (remember) this.#runtimePicked = true
    const draft = focusedPane(this.#snapshot.layout).view
    // The desk going back to its default for a fresh draft (`goingBack`) is nobody's pick.
    const chosen = options.welcomeAdd ? 'welcome' : options.remember !== false && !options.goingBack ? 'person' : null
    if (draft.kind === 'conversation' && draft.session === null && chosen) {
      const id = draftIdOf(this.#snapshot)
      if (this.#snapshot.draftRuntimeChoices.get(id) !== chosen) {
        this.#patch({ draftRuntimeChoices: new Map(this.#snapshot.draftRuntimeChoices).set(id, chosen) })
      }
    }
    // A pick that keeps the default keeps the one it leaves, even one never
    // named before: a fresh desk's first agent is the default until someone
    // moves it.
    if (keepsDefault && this.#snapshot.defaultRuntime == null && this.#snapshot.activeRuntime) this.#patch({ defaultRuntime: this.#snapshot.activeRuntime })
    const defaultMoves = !keepsDefault && defaultRuntimeOf(this.#snapshot) !== runtime
    if (defaultMoves) this.#patch({ defaultRuntime: runtime })
    // An agent that crashed says "select the runtime again to restart it",
    // and this is the selecting. The catalogue refresh is the verb that
    // restarts it — and only a crash is restartable that way: an agent that
    // is still starting, or that its launch check blocked, is refused by the
    // refresher and would only cost a round trip. Picking the agent already
    // picked is otherwise a no-op.
    const health = this.#snapshot.healthByRuntime[runtime]
    const crashed = health?.state === 'unavailable' && health.reason === 'crashed'
    if (runtime === this.#snapshot.activeRuntime) {
      // The draft already runs it for itself, or a hand-off left it in use
      // without making it the default; an explicit pick of it — choosing it
      // from Settings — is still the new default, and is saved like any
      // other (#2421).
      if (save && (defaultMoves || replacingRemovedDefault)) void this.#writePreference({ activeRuntime: runtime }, 'The runtime you picked')
      if (crashed) await this.refreshCatalog()
      // Picking the one the draft already shows asks for controls that never arrived: an idle agent's,
      // which the launch leaves unread, or a read that failed.
      else if (!background && !this.#snapshot.draftOptions && !this.#snapshot.draftsBeingRead.has(runtime)
        && health?.state !== 'starting' && health?.state !== 'unavailable') void this.loadDraftOptions({ fresh: true })
      return
    }
    this.#patch({
      activeRuntime: runtime,
      // A hand-off's agent, or a draft's own pick, is in use for that
      // conversation, not the default.
      ...(!keepsDefault ? { defaultRuntime: runtime } : {}),
      health: this.#snapshot.healthByRuntime[runtime] ?? null,
      account: this.#snapshot.accountsByRuntime[runtime] ?? null,
      // The drafts a runtime was left with come back when it is selected again.
      draftValues: this.#pickedDraftValues(runtime),
      models: [],
      runtimeOptions: [],
      draftOptions: null,
      limits: null,
      skills: [],
    })
    this.#draftListed = null
    // Remembered across launches; losing the user's runtime pick on every
    // restart made the shell feel like it had a favourite vendor.
    if (save) void this.#writePreference({ activeRuntime: runtime }, 'The runtime you picked')
    // Choosing a crashed agent is also "selecting it again": it comes back
    // up, and its health change re-reads the surface once it is ready.
    if (crashed) void this.refreshCatalog()
    await this.refreshRuntime({ background, pick: !background })
  }

  #activeRuntimeRefresh = 0
  #activeHealthChange = 0

  /** Reloads the selected agent's catalogue; the sidebar belongs to the host index. */
  async refreshRuntime({ background = false, pick = false }: AccountReadOptions & { readonly pick?: boolean } = {}): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    const refresh = ++this.#activeRuntimeRefresh
    const healthChange = this.#activeHealthChange
    // Applied as it arrives: what is read beside it can take a minute, and who is signed in does not wait for it.
    // The per-agent map is keyed by agent, so this read counts wherever the user has moved to — as one more
    // numbered read, never over a newer one.
    const account = this.#readAccount(runtime, background).then(([read, answer]) => {
      this.#applyAccounts([[runtime, read, answer]])
      if (this.#snapshot.activeRuntime === runtime) this.#patch({ account: this.#snapshot.accountsByRuntime[runtime] ?? null })
    })
    const [polledHealth, , limits, models, runtimeOptions] = await Promise.all([
      this.transport.request('runtime/health', { runtime }).catch(() => null),
      account,
      this.transport.request('runtime/limits', { runtime }).catch(() => null),
      this.transport.request('runtime/models', { runtime }).catch(() => [] as ModelInfo[]),
      this.transport.request('runtime/options', { runtime }).catch(() => [] as ConfigOption[]),
    ])
    if (this.#snapshot.activeRuntime !== runtime) return
    // Discovery can report idle again while cached models are being read.
    // A health notification supersedes only the health sampled by this poll.
    const health = healthChange === this.#activeHealthChange ? polledHealth : this.#snapshot.health
    // No ready event is coming for an idle agent, so a person's own pick of one asks, with the read that starts it.
    // Even when a later refresh owns the catalogue: that one is no pick, and would drop it.
    if (pick && health?.state === 'idle') void this.loadDraftOptions({ fresh: true })
    // Only the latest refresh for the selected runtime owns its catalogue.
    if (refresh !== this.#activeRuntimeRefresh) return
    // The per-runtime maps are what every seat, card and pane reads; a
    // poll that answered only the singular slots left them one step behind,
    // and a crash seen here alone was one the seat could not restart.
    const startedBefore = this.#accountsBeforeStart.get(runtime)
    this.#patch({
      health,
      account: this.#snapshot.accountsByRuntime[runtime] ?? null,
      limits: this.#usageLimits(limits),
      models,
      runtimeOptions,
      ...(health ? { healthByRuntime: { ...this.#snapshot.healthByRuntime, [runtime]: health } } : {}),
    })
    // A start first heard of from this poll: the answer above was asked before it, so ask once more.
    if (health?.state === 'ready' && this.#accountsBeforeStart.get(runtime) !== startedBefore) void this.#askAccounts([runtime], background)
    if (health?.state === 'ready') {
      void this.loadSkills()
      void this.loadDraftOptions()
    }
    void this.loadRoutes()
  }

  // ------------------------------------------------------------ model routes

  #routeRead = 0

  async loadRoutes(): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    const read = ++this.#routeRead
    try {
      const routes = await this.transport.request('routes/list', { runtime })
      if (read !== this.#routeRead) return
      // A deleted route must not silently ride into the next session.
      const selected = this.#snapshot.draftRouteId
      this.#patch({ routes, draftRouteId: routes.some(route => route.id === selected) ? selected : null })
    } catch {
      if (read === this.#routeRead) this.#patch({ routes: [] })
    }
  }

  setDraftRoute(routeId: string | null): void {
    this.#patch({ draftRouteId: routeId })
  }

  async saveRoute(route: {
    id?: string
    name: string
    endpoint: string
    wireProtocol: string
    credentialRef: string
    model?: string
  }): Promise<void> {
    try {
      await this.transport.request('routes/save', route)
      await this.loadRoutes()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async deleteRoute(id: string): Promise<void> {
    try {
      await this.transport.request('routes/delete', { id })
      await this.loadRoutes()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** What every agent did here, whichever vendor made it. */
  readWorkDiff(root: string, from: string, to: string): Promise<{ diff: string }> {
    return this.transport.request('git/diffRange', { root, from, to })
  }

  async loadAudit(sinceDays = 7): Promise<readonly AuditRow[]> {
    const root = this.#snapshot.workspace?.path
    return this.transport
      .request('audit/query', { ...(root ? { root } : {}), sinceDays })
      .then((rows) => [...rows])
      .catch(() => [])
  }

  /** The host-level permission rules, stored in preferences. */
  async loadPolicyRules(): Promise<readonly PolicyRule[]> {
    try {
      const preferences = await this.transport.request('app/state/get', {})
      const raw = preferences['permissionPolicy']
      return Array.isArray(raw) ? (raw as PolicyRule[]) : []
    } catch {
      return []
    }
  }

  async savePolicyRules(rules: readonly PolicyRule[]): Promise<void> {
    try {
      await this.transport.request('app/state/set', { patch: { permissionPolicy: rules } })
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async listCredentials(): Promise<readonly StoredCredential[]> {
    return this.transport
      .request('credentials/list', {})
      .then((list) => [...list])
      .catch(() => [])
  }

  /**
   * What a plugin contributes **where you are** — the host's answer, not a
   * filter over the pushed list.
   *
   * The renderer is sent every contribution on connect and again whenever a
   * plugin's set changes, which is the right shape for drawing them and the
   * wrong one for this question: a contribution carries a scope — this
   * workspace, this agent, this conversation, this turn — and only the host
   * evaluates it (`scopeApplies`). Everything the renderer filters by hand
   * filters by *kind* alone, so a scoped contribution reads as global here.
   * Asking is the only way to get the real answer.
   *
   * `kind` is required by the wire, so a caller wanting several asks for
   * several; the calls are local and this is a settings surface, not a
   * per-keystroke path.
   */
  async listCapabilities(
    kind: ContributionKind,
    scope: ScopeQuery,
  ): Promise<readonly CapabilityContribution[]> {
    return this.transport.request('capability/list', { kind, ...scope }).catch((error) => {
      this.infoNotice('error', describe(error))
      return [] as readonly CapabilityContribution[]
    })
  }

  /** The value goes host-ward once and is never readable back. */
  async storeCredential(name: string, value: string): Promise<string | null> {
    try {
      const { ref } = await this.transport.request('credentials/store', { name, value })
      return ref
    } catch (error) {
      this.resultNotice('error', describe(error))
      return null
    }
  }

  /**
   * Forgets a stored secret.
   *
   * A key outlives the thing that made it: `routes/delete` drops the
   * credential its route was the last owner of, but a route that never
   * finished saving leaves one behind with no owner and — until this — no
   * way to reach it. The value was never readable from here, so this is the
   * only verb the renderer has ever had over one.
   */
  async deleteCredential(ref: string): Promise<boolean> {
    try {
      await this.transport.request('credentials/delete', { ref })
      return true
    } catch (error) {
      this.resultNotice('error', describe(error))
      return false
    }
  }

  #draftOptionsWait = false

  /** Reads the new-session options that waited for somebody to be at the window. */
  async loadWaitingDraftOptions(): Promise<void> {
    if (this.#draftOptionsWait) await this.loadDraftOptions()
  }

  /** The failure last told for each agent's new-session options, so the same one is told once. */
  readonly #draftOptionsFailure = new Map<RuntimeId, string>()

  /**
   * Tells a failed read of an agent's new-session options, once, as a toast
   * about that agent: choosing another agent takes it down. A read the agent's
   * own stop cut short is not news — the agent was restarted or set to rest
   * under it, and the next read asks again — so it is not told (blind test
   * sam-27: choosing Local raised "Couldn't load …'s options: The agent was
   * stopped", and it stayed over the next agent's draft).
   */
  #tellDraftOptionsFailure(runtime: RuntimeId, error: unknown, from: 'draft' | 'live'): void {
    const failure = describe(error)
    if (STOPPED_UNDER_IT.test(failure)) return
    // An agent with no model to start on says so on the draft itself, in its runtime's own sentence
    // (`RuntimeInfo.modelsUnavailable`); a toast would only say it twice.
    if (from === 'draft' && (error as { code?: unknown } | null)?.code === NO_MODELS_AVAILABLE) return
    // The draft's own read speaks only for the agent chosen, and once per failure (#2332); a live
    // option change re-reads for the conversation that changed, and says every refusal it meets.
    if (from === 'draft') {
      if (this.#snapshot.activeRuntime !== runtime || explainedBySignIn(error, this.#snapshot.accountsByRuntime[runtime])
        || this.#draftOptionsFailure.get(runtime) === failure) return
      this.#draftOptionsFailure.set(runtime, failure)
    }
    this.resultNotice('warning', `Couldn't load ${this.#agentPossessive(runtime)} options: ${failure}`, undefined, undefined, draftOptionsSubject(runtime))
    // About nothing on screen once another agent, conversation or page is up.
    const chosen = this.#snapshot.activeRuntime, gone = this.#goneElsewhere(null)
    this.#noticeWatches.set(draftOptionsSubject(runtime), () => this.#snapshot.activeRuntime !== chosen || gone() ? 'left' : null)
  }

  /** The agent a failure belongs to, as a possessive from its presentation name. */
  #agentPossessive(runtime: RuntimeId | null): string {
    const name = this.#snapshot.runtimes.find(entry => entry.id === runtime)?.presentation.name
    return name ? `${name}'s` : "the agent's"
  }

  readonly #draftReads = new Map<RuntimeId, number>()

  /** Counted, so reads that overlap leave the runtime named in `draftsBeingRead` until the last is in. */
  #countDraftRead(runtime: RuntimeId, by: 1 | -1): void {
    this.#draftReads.set(runtime, (this.#draftReads.get(runtime) ?? 0) + by)
    this.#patch({ draftsBeingRead: new Set([...this.#draftReads].filter(([, count]) => count > 0).map(([id]) => id)) })
  }

  /**
   * Refreshes what the next session would start with. Draft picks the user
   * already made ride along so the runtime re-declares the list with them
   * applied; picks the runtime now refuses (a model that vanished with an
   * account change) stay visible as warnings and are excluded from starts.
   */
  async loadDraftOptions({ fresh = false }: { readonly fresh?: boolean } = {}): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    // A resting agent would be started for this. With nobody at the window, it is asked when somebody comes back.
    // `fresh` is a person's own asking, which starts it wherever the window's focus is by now.
    this.#draftOptionsWait = !fresh && !atWindow() && this.#snapshot.healthByRuntime[runtime]?.state === 'idle'
    if (this.#draftOptionsWait) return
    this.#countDraftRead(runtime, 1)
    let failed = false
    const options = await this.newSessionDefaultsFor(runtime, undefined, { fresh }).catch(error => {
      failed = true
      // Said once for a failure, not again each time something re-reads the same options: a health change, a
      // folder switch or a settings load would otherwise bring the same toast back over any conversation (#2332).
      this.#tellDraftOptionsFailure(runtime, error, 'draft')
      return []
    })
    this.#countDraftRead(runtime, -1)
    if (!failed) {
      this.#draftOptionsFailure.delete(runtime)
      this.withdrawNotice(draftOptionsSubject(runtime))
    }
    if (this.#snapshot.activeRuntime !== runtime) return
    // An accepted answer is on the controls already (`#rememberDraftDefaults`), and one that a pick or a newer
    // read overtook must not go over what those put there: the button went back to the old model for as long as
    // the pick took. What it does do is fill in controls that have nothing.
    if (failed || (!this.#snapshot.draftOptions && !this.#draftPicks.get(runtime)?.length)) this.#listDraft(runtime, options)
  }

  // ------------------------------------------------------------------ sign-in

  /**
   * Starts a sign-in the runtime drives. What comes back is what to show; the
   * outcome arrives later as an `account/loginCompleted` event and is folded
   * into `snapshot.logins[runtime]`, so the view reads state rather than
   * awaiting — the flow finishes in another application, often after the
   * window that started it has been closed and reopened.
   */
  readonly #loginStartEpoch = new Map<RuntimeId, number>()
  readonly #loginStarts = new Map<RuntimeId, Set<Map<string, Extract<AgentEvent, { type: 'account/loginCompleted' }>>>>()

  async startLogin(runtime: RuntimeId, method: string): Promise<void> {
    const epoch = (this.#loginStartEpoch.get(runtime) ?? 0) + 1
    this.#loginStartEpoch.set(runtime, epoch)
    const early = new Map<string, Extract<AgentEvent, { type: 'account/loginCompleted' }>>()
    const starts = this.#loginStarts.get(runtime) ?? new Set<typeof early>()
    starts.add(early)
    this.#loginStarts.set(runtime, starts)
    try {
      const start = await this.transport.request('runtime/login', { runtime, method })
      if (this.#loginStartEpoch.get(runtime) !== epoch) {
        void this.transport.request('runtime/login/cancel', { runtime, loginId: start.loginId }).catch(() => {})
        return
      }
      const event = early.get(start.loginId)
      if (event?.reason === 'wait-expired' && !event.success) {
        this.#setLogin(runtime, null)
        this.resultNotice('info', 'Stopped waiting. The agent may still finish signing in.')
      } else {
        const login = startedLogin(method, start)
        this.#setLogin(runtime, event ? applyLoginCompleted(login, event) : login)
      }
    } catch (error) {
      if (this.#loginStartEpoch.get(runtime) === epoch) this.resultNotice('error', describe(error))
    } finally {
      starts.delete(early)
      if (starts.size === 0) this.#loginStarts.delete(runtime)
    }
  }

  #setLogin(runtime: RuntimeId, login: LoginState | null): void {
    const logins = { ...this.#snapshot.logins }
    if (login) logins[runtime] = login
    else delete logins[runtime]
    this.#patch({ logins })
  }

  // ------------------------------------------------------------ navigation

  #navigationQueue: Promise<void> = Promise.resolve()
  #navigationEpoch = 0
  /**
   * What each queued Back, Forward or leave-Settings step expects to find: the
   * epoch and folder at the time it was asked for. A history step that moves
   * to another folder moves every pending ticket with it, so the steps queued
   * behind it carry on; a navigation from outside changes the epoch under
   * them, and they stand down.
   */
  #historyTickets = new Set<{ epoch: number; project: string | null }>()
  #historyTicket(): { ticket: { epoch: number; project: string | null }; stillSelected: () => boolean } {
    const ticket = { epoch: this.#navigationEpoch, project: this.#snapshot.workspace?.path ?? null }
    this.#historyTickets.add(ticket)
    return { ticket, stillSelected: () => ticket.epoch === this.#navigationEpoch && (this.#snapshot.workspace?.path ?? null) === ticket.project }
  }
  /** The source before a provisional conversation replaced it; shared by overlapping opens. */
  #conversationWorkspaceSource: { navigation: number; path: string | null; workbench: Workbench } | null = null

  openDestination(page: PageDestination): void {
    if (!destinationAvailable(page, this.#snapshot.leadAvailable)) return
    this.#navigationEpoch += 1
    this.#setWorkbench({ ...this.#snapshot.workbench,
      navigation: visitDestination(this.#snapshot.workbench.navigation, page) })
    this.closeFloatingSidebar()
  }
  replaceDestination(page: PageDestination): void {
    if (!destinationAvailable(page, this.#snapshot.leadAvailable)) return
    this.#navigationEpoch += 1
    this.#setWorkbench({ ...this.#snapshot.workbench,
      navigation: visitDestination(this.#snapshot.workbench.navigation, page, true) })
  }
  returnToWork(): void {
    const view = focusedPane(this.#snapshot.layout).view
    if (view.kind === 'conversation' || view.kind === 'room') this.#selectWork(view)
  }
  /**
   * The review page of the work in front. In a Team that is a member's: the one
   * whose Changes asked for it, or the one whose page is open. A Team with a
   * Flow's recorded range keeps opening the project unless a member is named.
   * `whole`: from all that is not merged yet, so the page opens on that.
   * `commit`: from one picked in the History of `root`. It is that folder's, so
   * a member is named only where that is the folder it works in.
   */
  openReview(asked?: SessionKey | null, whole = false, commit?: { readonly root: string; readonly sha: string }): void {
    const view = focusedPane(this.#snapshot.layout).view
    if (view.kind !== 'conversation' && view.kind !== 'room') return
    const named = view.kind === 'room' ? asked ?? (recordedTeamRange(this.#snapshot, view.room) ? null : view.chatMember) : null
    const at = named ? this.#snapshot.sessions.get(named)?.cwd : undefined
    const member = named && at !== undefined && (!commit || at === commit.root) ? named : null
    const key = view.kind === 'conversation' ? view.session : member
    const session = key ? this.#snapshot.sessions.get(key) : null
    this.openDestination({ kind: 'changes-review', root: commit?.root ?? session?.cwd ?? this.#snapshot.workspace?.path ?? null, returnTo: view, ...(member ? { member } : {}), ...(whole ? { whole: true } : {}), ...(commit ? { commit: commit.sha } : {}) })
  }
  /**
   * Select already mounted work for a review quote, without resuming or sending.
   */
  selectWork(view: WorkView): boolean {
    if (view.kind === 'conversation' && view.session && !this.#snapshot.sessions.has(view.session)) return false
    this.#selectWork(view)
    return true
  }
  #selectWork(request: WorkView, chatMember?: SessionKey): void {
    const remembered = focusedPane(this.#snapshot.layout).view
    // Opening a Team by identity returns to its remembered view; an explicit
    // history payload must instead be restored in full, even for the same room.
    const previous = [this.#snapshot.workbench.navigation.current, ...this.#snapshot.workbench.navigation.back.slice().reverse()]
      .find((entry) => entry.kind === 'work' && entry.view.kind === 'room' && request.kind === 'room' && entry.view.room === request.room)
    const selected = request.kind === 'room' && Object.keys(request).length === 2
      ? remembered.kind === 'room' && remembered.room === request.room ? remembered
        : previous?.kind === 'work' ? previous.view : request
      : request
    const view = chatMember !== undefined && selected.kind === 'room'
      ? { ...selected, framePage: 'room' as const, chatLayout: 'thread' as const, chatMember }
      : selected
    const main = (remembered.kind === 'conversation' || remembered.kind === 'room')
      && sameDestination(destinationOf(remembered), destinationOf(view)) ? this.#snapshot.layout
      : settleExpansion(singleConversation(onlyIn(this.#snapshot.layout, view)))
    this.#navigationEpoch += 1
    this.#setWorkbench({ ...this.#snapshot.workbench, main,
      navigation: visitDestination(this.#snapshot.workbench.navigation, destinationOf(view)) })
  }
  #recordSelectedWork(before: DestinationHistory): void {
    const view = focusedPane(this.#snapshot.layout).view
    if (view.kind !== 'conversation' && view.kind !== 'room') return
    this.#navigationEpoch += 1
    this.#setWorkbench({ ...this.#snapshot.workbench,
      navigation: visitDestination(before, destinationOf(view)) })
  }
  /** Forget unreadable work visits without discarding the pages around them. */
  #withoutSessionHistory(key: SessionKey): DestinationHistory {
    const history = this.#snapshot.workbench.navigation
    const keep = (entry: DestinationHistory['current']) => !(entry.kind === 'work' && entry.view.kind === 'conversation' && entry.view.session === key)
    const clearReturn = (entry: DestinationHistory['current']): DestinationHistory['current'] =>
      entry.kind === 'changes-review' && entry.returnTo.kind === 'conversation' && entry.returnTo.session === key
        ? { ...entry, returnTo: { kind: 'conversation', session: null } }
        : entry.kind === 'changes-review' && entry.member === key ? { kind: entry.kind, root: entry.root, returnTo: entry.returnTo } : entry
    return { current: clearReturn(history.current), back: history.back.filter(keep).map(clearReturn), forward: history.forward.filter(keep).map(clearReturn) }
  }
  /**
   * A history step to a conversation in another folder shows it in its own
   * folder, as a click on its row would, and keeps the step's history: the
   * window's Back and Forward run across projects (#2351). `here` means the
   * conversation belongs to this folder, or its folder would not open, so the
   * caller shows it in place.
   */
  async #historyInItsFolder(key: SessionKey, after: DestinationHistory, project: string | null): Promise<'shown' | 'superseded' | 'here' | 'removed'> {
    // A page hides work without leaving it. Revealing that same conversation
    // must retain its docks and terminals, even when its checkout differs
    // from the selected project; reopening the folder restores another layout.
    const retained = focusedPane(this.#snapshot.layout).view
    if (retained.kind === 'conversation' && retained.session === key) return 'here'
    const cwd = this.#snapshot.sessions.get(key)?.cwd
    if (!cwd || cwd === project) return 'here'
    const source = { path: project, workbench: this.#snapshot.workbench }
    // A removal while the folder opens prunes history without moving the
    // epoch, so the step also checks the conversation is still held, as
    // `openSession` does (#2532): otherwise the late folder reply restores a
    // pane for it and `after` makes it the current destination again.
    const removal = this.#sessionRemovalRevisions.get(key) ?? 0
    const stillHeld = () => (this.#sessionRemovalRevisions.get(key) ?? 0) === removal
    const navigation = ++this.#navigationEpoch
    const selected = await this.#openWorkspace(cwd, () => navigation === this.#navigationEpoch && stillHeld(), key, source)
    if (!stillHeld()) {
      if (navigation !== this.#navigationEpoch || (this.#snapshot.workspace?.path ?? null) !== project) return 'superseded'
      // Only the conversation went away: the bump above was this step's own,
      // so this step and the ones behind it go on through the pruned history.
      for (const ticket of this.#historyTickets) if (ticket.project === project) ticket.epoch = navigation
      return 'removed'
    }
    if (selected !== null) {
      if (selected !== this.#navigationEpoch) return 'superseded'
      // Nothing from outside intervened: the steps still queued follow this one.
      const folder = this.#snapshot.workspace?.path ?? null
      for (const ticket of this.#historyTickets) { ticket.epoch = selected; ticket.project = folder }
      this.#setWorkbench({ ...this.#snapshot.workbench, navigation: after })
      this.closeFloatingSidebar()
      return 'shown'
    }
    if (navigation === this.#navigationEpoch && (this.#snapshot.workspace?.path ?? null) === project) {
      // The folder would not open and nothing from outside intervened: the
      // bump above was this step's own, so the steps behind it follow it.
      for (const ticket of this.#historyTickets) if (ticket.project === project) ticket.epoch = navigation
      return 'here'
    }
    return 'superseded'
  }
  #enqueueHistory(direction: 'back' | 'forward'): Promise<void> {
    const { ticket, stillSelected } = this.#historyTicket()
    const step = async (): Promise<void> => {
      if (!stillSelected()) return
      while (stillSelected()) {
        const after = stepDestination(this.#snapshot.workbench.navigation, direction)
        if (!after) return
        const target = after.current
        if (target.kind === 'work' && target.view.kind === 'conversation' && target.view.session) {
          const { runtime, id } = splitSessionKey(target.view.session)
          if (!await this.openSession(id, { runtime, reveal: false, shown: true, preserveLayoutOnReadFailure: true })) {
            if (!stillSelected()) return
            this.#setWorkbench({ ...this.#snapshot.workbench, navigation: this.#withoutSessionHistory(target.view.session) })
            continue
          }
          const shown = stillSelected() ? await this.#historyInItsFolder(target.view.session, after, ticket.project) : 'superseded'
          if (shown === 'removed') continue
          if (shown !== 'here') return
        } else if (!stillSelected()) return
        const remembered = focusedPane(this.#snapshot.layout).view
        const unchanged = target.kind !== 'work' || ((remembered.kind === 'conversation' || remembered.kind === 'room')
          && sameDestination(destinationOf(remembered), target))
        const main = unchanged || target.kind !== 'work' ? this.#snapshot.layout
          : settleExpansion(singleConversation(onlyIn(this.#snapshot.layout, target.view)))
        this.#setWorkbench({ ...this.#snapshot.workbench, main, navigation: after })
        this.closeFloatingSidebar()
        return
      }
    }
    const run = async (): Promise<void> => {
      try { await step() } finally { this.#historyTickets.delete(ticket) }
    }
    const next = this.#navigationQueue.then(run, run)
    this.#navigationQueue = next.catch(() => {})
    return next
  }
  leaveSettings(): Promise<void> {
    const { ticket, stillSelected } = this.#historyTicket()
    const step = async (): Promise<void> => {
      if (!stillSelected()) return
      let skipped = false
      while (stillSelected()) {
        const history = this.#snapshot.workbench.navigation
        const after = leaveSettingsDestination(history)
        if (!after) {
          if (history.current.kind === 'settings') {
            if (!skipped) this.returnToWork()
            // The project first. Where it cannot be opened, the folder open now: one press still leaves Settings.
            else if (!await this.newProjectDraft() && this.#snapshot.workbench.navigation.current === history.current) this.newDraft()
          }
          return
        }
        const target = after.current
        if (target.kind === 'work' && target.view.kind === 'conversation' && target.view.session) {
          const { runtime, id } = splitSessionKey(target.view.session)
          if (!await this.openSession(id, { runtime, reveal: false, shown: true, preserveLayoutOnReadFailure: true })) {
            if (!stillSelected()) return
            this.#setWorkbench({ ...this.#snapshot.workbench, navigation: this.#withoutSessionHistory(target.view.session) })
            skipped = true
            continue
          }
          const shown = stillSelected() ? await this.#historyInItsFolder(target.view.session, after, ticket.project) : 'superseded'
          if (shown === 'removed') continue
          if (shown !== 'here') return
        } else if (!stillSelected()) return
        const remembered = focusedPane(this.#snapshot.layout).view
        const unchanged = target.kind !== 'work' || ((remembered.kind === 'conversation' || remembered.kind === 'room')
          && sameDestination(destinationOf(remembered), target))
        const main = unchanged || target.kind !== 'work' ? this.#snapshot.layout
          : settleExpansion(singleConversation(onlyIn(this.#snapshot.layout, target.view)))
        this.#setWorkbench({ ...this.#snapshot.workbench, main, navigation: after })
        this.closeFloatingSidebar()
        return
      }
    }
    const run = async (): Promise<void> => {
      try { await step() } finally { this.#historyTickets.delete(ticket) }
    }
    const next = this.#navigationQueue.then(run, run)
    this.#navigationQueue = next.catch(() => {})
    return next
  }
  navigateBack(): Promise<void> { return this.#enqueueHistory('back') }
  navigateForward(): Promise<void> { return this.#enqueueHistory('forward') }

  /**
   * The Library's remembered view choices for one section: its filter,
   * search, chip and layout choice. Read by retained sections and
   * written as the person changes it, so leaving for Changes and coming
   * back keeps the view they left.
   */
  libraryView(section: LibraryViewSection): LibraryViewState { return this.#libraryViews[section] }
  subscribeLibraryViews = (listener: () => void): (() => void) => {
    this.#libraryViewListeners.add(listener)
    return () => { this.#libraryViewListeners.delete(listener) }
  }
  /** View edits notify their readers without rebuilding the global app snapshot. */
  setLibraryView(section: LibraryViewSection, view: LibraryViewState): void {
    if (this.#libraryViews[section] === view) return
    this.#libraryViews[section] = view
    for (const listener of this.#libraryViewListeners) listener()
  }

  /**
   * A prompt link (`harnessdesk://new`): a new chat's draft in the project it
   * names, with the composer filled and marked as from a link. That is all it
   * does — it never sends, never starts a run or a Flow, and never touches a
   * permission or a setting. The person reads the draft and presses Send.
   *
   * The project must already be one the desk has: a link cannot make the
   * desk open, clone or trust a folder. When none matches, a notice says
   * which repository to open first. A draft already typed in the new-chat
   * composer is set aside to restore, never overwritten.
   */
  async fillFromPromptLink(link: PromptLink): Promise<'filled' | 'unmatched' | 'not-opened' | 'not-taken' | 'superseded'> {
    // The newest link wins: one still waiting on the host when another
    // arrives must not, on its return, navigate or replace the newer draft.
    const generation = ++this.#promptLinkGeneration
    const current = (): boolean => generation === this.#promptLinkGeneration
    const workspaces = await this.transport.request('workspace/recent', {}).catch(() => this.#snapshot.workspaces)
    if (!current()) return 'superseded'
    const project = matchPromptLinkProject(link.repo, workspaces)
    const folder = workspaceFolderAt(project)
    if (!folder) {
      this.notice('warning', `Open this repository first: ${promptLinkRepoText(link.repo)}`)
      return 'unmatched'
    }
    const matches = () => {
      const opened = workspaceFolderAt(this.#snapshot.workspace)
      return opened?.path === folder.path && (!folder.identity || sameWorkspaceFolderIdentity(opened.identity, folder.identity))
    }
    if (matches()) {
      const available = await this.transport.request('workspace/verifyFolder', { folder }).catch(() => null)
      if (!current()) return 'superseded'
      if (available !== true) {
        this.notice('warning', `Open this repository first: ${promptLinkRepoText(link.repo)}`)
        return 'not-opened'
      }
    } else {
      // A link overtaken while its folder opens must not land that folder
      // after a newer link (which may not have needed to open one at all).
      const previous = this.#conversationWorkspaceSource?.navigation === this.#navigationEpoch
        ? this.#conversationWorkspaceSource : undefined
      const navigation = ++this.#navigationEpoch
      await this.#openWorkspace(folder.path, () => current() && navigation === this.#navigationEpoch,
        undefined, previous, undefined, { expectedFolder: folder })
    }
    if (!current()) return 'superseded'
    if (!matches()) return 'not-opened'
    this.newDraft()
    const draftKey = newSessionDraftKey(this.#snapshot)
    const held = this.drafts.live(draftKey)
    if (held && (held.attachments.length > 0 || (held.text.trim() && held.text !== link.prompt))) {
      this.addRecoverableDraft(draftKey, {
        text: held.text,
        attachments: held.attachments,
        reason: 'saved',
        detail: 'Saved when a link opened a draft in this project.',
      })
    }
    // Kept for a composer drawn later, and handed to the new draft on screen
    // now — that pane's draft alone, once it is drawn.
    this.drafts.setLive(draftKey, { text: link.prompt, attachments: [] })
    this.#patch({ promptLinkDraft: { text: link.prompt, context: promptLinkContext(link) } })
    const taken = await handOverToComposer({ text: link.prompt, paneId: this.#snapshot.layout.focused, newDraft: true }, { live: current })
    if (!current()) return 'superseded'
    return taken ? 'filled' : 'not-taken'
  }

  /** The draft a prompt link filled was edited or sent: it is the person's own now. */
  endPromptLinkDraft(): void {
    if (this.#snapshot.promptLinkDraft) this.#patch({ promptLinkDraft: null })
  }

  /**
   * Switches the window to a checkout from a menu: that folder is the
   * workspace, and the middle shows its new-session page. Opening the
   * workspace alone changed only the sidebar's selection while a conversation
   * was in front: the conversation keeps its own folder, so nothing on screen
   * moved. With no conversation in front, or when the folder's own saved panes
   * came back, there is nothing to add.
   */
  async openCheckout(path: string): Promise<boolean> {
    // What the MAIN pane shows, not `activeSessionKey`, which also answers for a
    // conversation docked beside a draft that is already the new-session page.
    // A conversation or a room is set aside; a new-session page is left alone.
    const shown = (): boolean => {
      const layout = this.#snapshot.layout
      const focused = findPane(layout, layout.focused)
      const pane = focused && focused.view.kind === 'conversation' ? focused : panes(layout.root).find(one => one.view.kind === 'conversation')
      if (pane) return pane.view.kind === 'conversation' && pane.view.session !== null
      return focused?.view.kind === 'room'
    }
    const before = this.#snapshot.layout
    const wasShown = shown()
    const opened = await this.openWorkspace(path, { chosen: true })
    if (!opened || this.#snapshot.workspace?.path !== path) return opened
    // Only the view the switch left untouched is set aside: when the
    // destination brought back its own saved panes, those are the new view,
    // even if they hold the same conversation.
    if (wasShown && this.#snapshot.layout === before && shown()) this.newDraft()
    return opened
  }

  /**
   * Goes to a project an assistant opened HarnessDesk on. A window that has only just started first has its own last
   * project back, so that does not land on top of this one. Nothing moves when the window is in the project already or
   * in one of its worktrees, or when the person goes somewhere else meanwhile. One they have closed since is not opened
   * again: opening it is what adds it. Nor is one whose folder only they can open again. What comes up is the project's
   * work: its saved panes can hold another page over them, such as Teams.
   */
  async showProject(path: string): Promise<void> {
    await this.#started
    const navigation = this.#navigationEpoch
    const listed = await this.transport.request('workspace/recent', {}).catch(() => [])
    const project = listed.find(one => one.path === path && !one.requiresOpen)
    const here = this.#snapshot.workspace
    if (!project || navigation !== this.#navigationEpoch || here?.path === path
      || (here?.repo?.worktree && [path, project.realPath].includes(here.repo.root))) return
    const expectedFolder = workspaceFolderAt(project)
    await this.openWorkspace(path, { listed: true, atWork: true, ...(expectedFolder ? { expectedFolder } : {}) })
  }

  /** Adds the folder a person was asked about, and goes there: an assistant opened HarnessDesk on it. */
  goToAddedProject(folder: WorkspaceFolderBinding): Promise<boolean> {
    return this.openWorkspace(folder.path, { atWork: true, expectedFolder: folder, added: true })
  }

  /**
   * "New session" from the shell (the left column, ⌘N, the palette): a fresh
   * draft in the project. When the window is in a linked worktree, which is
   * where opening the last conversation left it, the draft starts from the
   * checkout the worktree was cut from — the project itself — rather than
   * silently in the last conversation's worktree. A worktree is still one
   * choice away under "Work in".
   */
  newProjectDraft(options?: OpenDraftOptions): Promise<boolean> {
    const workspace = this.#snapshot.workspace
    const here = workspace?.realPath ?? workspace?.path ?? null
    const root = here ? newSessionRootOf(workspace, here) : null
    if (root && root !== here && !requiresWorkspaceOpen(this.#snapshot, root)) {
      return options ? this.startSessionIn(root, options) : this.startSessionIn(root)
    }
    this.newDraft(options)
    return Promise.resolve(true)
  }

  /**
   * "New session" from a form that names a project, such as New Team. It goes
   * to that project by the shell's rule — out of a linked worktree, to the
   * checkout it was cut from — and takes the words already written to the new
   * session's message box, after any draft waiting there. Answers whether the
   * session opened: until it has, the words are still the form's to hold.
   */
  async newSessionWith(folder: string, words: string): Promise<boolean> {
    const entry = [this.#snapshot.workspace, ...this.#snapshot.workspaces]
      .find(one => one && (one.path === folder || one.realPath === folder))
    const root = newSessionRootOf(entry, folder)
    if (!await this.startSessionIn(requiresWorkspaceOpen(this.#snapshot, root) ? folder : root)) return false
    const added = words.trim()
    if (!added) return true
    const key = newSessionDraftKey(this.#snapshot)
    const held = this.drafts.live(key)
    const waiting = held?.text ?? ''
    const there = waiting.trim() === added || waiting.trimEnd().endsWith(`\n\n${added}`)
    const text = there ? waiting : waiting.trim() ? joinBlock(waiting, added) : added
    this.drafts.setLive(key, { ...held, text, attachments: held?.attachments ?? [] })
    // A new-session page already on screen holds its own copy of the box.
    void handOverToComposer({ text, replace: true, sessionKey: null, paneId: this.#snapshot.layout.focused },
      { live: () => newSessionDraftKey(this.#snapshot) === key })
    return true
  }

  /** One click on a workspace group's +: that folder, a fresh draft. Answers whether the draft opened. */
  async startSessionIn(path: string, options?: OpenDraftOptions): Promise<boolean> {
    if (!this.#canUseProjectFolder(path)) return false
    const bound = workspaceFolderAt(this.#snapshot.workspace, path)
    if (bound) {
      const selected = ++this.#navigationEpoch
      const available = await this.transport.request('workspace/verifyFolder', { folder: bound }).catch(() => null)
      if (selected !== this.#navigationEpoch) return false
      if (available !== true) {
        this.resultNotice('warning', FOLDER_UNVERIFIED, undefined, undefined, folderNotice(path))
        return false
      }
      this.#folderOpened(path)
    } else if (this.#snapshot.workspace?.path === path) {
      // Choosing the open folder also retires an older switch that is still waiting.
      this.#navigationEpoch += 1
    } else {
      const picker = options?.contextPicker
      const selected = await this.#selectWorkspace(path, picker !== undefined,
        { expectedFolder: projectActionFolder(this.#snapshot, path) ?? { path } }, picker)
      // The picker's draft was opened along with the folder.
      if (picker !== undefined) return selected !== null
      if (selected !== this.#navigationEpoch || this.#snapshot.workspace?.path !== path) return false
    }
    this.newDraft(options)
    return true
  }

  /** Pins a project to the top of the list, or unpins it. */
  togglePinned(root: string): void {
    const pinned = this.#snapshot.listPrefs.pinned
    this.setListPrefs({
      pinned: pinned.includes(root) ? pinned.filter((entry) => entry !== root) : [...pinned, root],
    })
  }

  /**
   * Folds a row in the tree shut, or opens it.
   *
   * The key is a project's root or a room's id — the list holds both now, and
   * the fold is the same fold. Kept in preferences rather than in component
   * state so a room you shut stays shut across a relaunch, which is the whole
   * reason to shut one.
   */
  toggleCollapsed(key: string): void {
    const collapsed = this.#snapshot.listPrefs.collapsed
    this.setListPrefs({
      collapsed: collapsed.includes(key)
        ? collapsed.filter((entry) => entry !== key)
        : [...collapsed, key],
    })
  }

  /**
   * Folds every project shut, or opens all of them. The roots are passed in
   * rather than derived here: the store keeps sessions, and which folders
   * those sessions group into is the list's answer, not the store's.
   */
  setProjectsCollapsed(roots: readonly string[], collapsed: boolean): void {
    const current = this.#snapshot.listPrefs.collapsed
    this.setListPrefs({
      collapsed: collapsed
        ? [...new Set([...current, ...roots])]
        : current.filter((entry) => !roots.includes(entry)),
    })
  }

  /**
   * Moves a project to a place in the list, by hand.
   *
   * There is one manual order in this app and it is `pinned`: an ordered list
   * of the projects the user has put somewhere on purpose. So dropping a
   * project into that run *is* pinning it at that index, and dropping one
   * past the end of the run — onto the automatic part of the list — unpins
   * it and gives it back to the sort. No second ordering, no "manual" sort
   * mode that has to explain what it does to the projects nobody dragged.
   */
  moveProject(root: string, toIndex: number): void {
    const pinned = this.#snapshot.listPrefs.pinned.filter((entry) => entry !== root)
    if (toIndex < 0 || toIndex > pinned.length) {
      this.setListPrefs({ pinned })
      return
    }
    this.setListPrefs({ pinned: [...pinned.slice(0, toIndex), root, ...pinned.slice(toIndex)] })
  }

  /** Hide binds only settled work to the revision currently held here. */
  setTeamHidden(id: string, hidden: boolean): void {
    const input = teamsInput(this.#snapshot).find(one => one.team.id === id)
    if (!input) return
    const row = teamListRow(input, this.#snapshot.teamsPrefs)
    if (hidden && !row.ready) return
    const marks = { ...this.#snapshot.teamsPrefs.hidden }
    if (hidden) marks[id] = row.change
    else delete marks[id]
    const teamsPrefs = { ...this.#snapshot.teamsPrefs, hidden: marks }
    this.#patch({ teamsPrefs })
    void this.#writePreference({ teamsPrefs }, 'Hidden Teams')
  }

  /** The host owns read time so every window and relaunch reads the same news. */
  markTeamSeen(id: string, newsAt = 0): void {
    if (!this.#snapshot.goals.has(id)) return
    const connection = this.#teamConnection
    void this.transport.request('goal/seen', { goal: id, newsAt }).then(view => {
      if (connection === this.#teamConnection && view?.goal.id === id) this.#keepGoalMarks(view)
    }).catch(error => this.notice('warning', `Team read mark was not saved: ${error instanceof Error ? error.message : String(error)}`))
  }

  /** Whether the "Other projects" fold is open. */
  /** Shows every conversation of a project, or its first few again. `folders` is the project under each of its names, its own first. */
  setProjectExpanded(folders: readonly string[], expanded: boolean): void {
    const rest = (this.#snapshot.listPrefs.expandedProjects ?? []).filter((entry) => !folders.includes(entry))
    this.setListPrefs({ expandedProjects: expanded ? [...rest, folders[0]!] : rest })
  }

  setOthersOpen(open: boolean): void {
    this.setListPrefs({ othersOpen: open })
  }

  /** Conversations marked unread while on screen: the visible-open rule must not clear the mark at once. */
  #markedUnread = new Map<string, 'pending' | 'seen'>()

  /**
   * Keeps a conversation's "New" mark until it is opened again. One on screen is not closed: the mark shows once it
   * is no longer visible, and opening it again clears it. A linked conversation's row shows its newest segment's
   * times, so that segment is the one marked. Only a conversation on screen needs holding: any other is simply unread.
   * The hold is this window's; another window that shows the conversation opens it, which clears the mark.
   */
  markSessionUnread(key: string): void {
    const target = activeSegmentKey(this.#snapshot.conversationLineages, key as SessionKey)
    const held = sessionVisible(this.#snapshot, target)
    if (held) this.#markedUnread.set(target, 'pending')
    void this.transport.request('session/markUnread', address(target))
      .catch(error => { this.#markedUnread.delete(target); this.resultNotice('error', describe(error)) })
  }

  keepWaiting(key: SessionKey, quietSince: number): void {
    const target = activeSegmentKey(this.#snapshot.conversationLineages, key)
    void this.transport.request('session/keepWaiting', { ...address(target), quietSince })
      .catch(error => this.resultNotice('warning', describe(error)))
  }

  /** Pins a session to the top of its group, or unpins it. */
  toggleSessionPinned(key: string): void {
    void this.transport.request('session/pin', { ...address(key as SessionKey), pinned: !this.#snapshot.listPrefs.pinnedSessions.includes(key) })
      .catch(error => this.resultNotice('error', describe(error)))
  }

  /** Shows a conversation's worktree in the file browser, wherever its folder stands. */
  async revealWorktree(runtime: RuntimeId, sessionId: SessionId): Promise<void> {
    try {
      await this.transport.request('session/revealWorktree', { runtime, sessionId })
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  #openFolder(runtime: RuntimeId, id: SessionId): NoticeAction {
    return { label: 'Open folder', run: () => void this.revealWorktree(runtime, id) }
  }

  readonly #asideSaid = new Set<string>()
  /** Worktrees whose folder could not be put back, also at the last start. Said once in a window. */
  async #readAside(): Promise<void> {
    const rows = await this.transport.request('session/worktreesAside', {}).catch(() => null)
    if (!Array.isArray(rows)) return
    for (const { runtime, sessionId, title, path, folder } of rows as HostResult<'session/worktreesAside'>) {
      if (this.#asideSaid.has(folder)) continue
      this.#asideSaid.add(folder)
      this.resultNotice('warning', `The worktree${title ? ` of “${title}”` : ''} could not be put back at ${path}, because something else stands there. Its files are in ${folder}.`, this.#openFolder(runtime, sessionId))
    }
  }

  /** Shows a folder in the OS file browser. The desktop shell supplies the hand-off. */
  async revealWorkspace(path: string): Promise<void> {
    try {
      await this.transport.request('workspace/reveal', { path })
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** Reads the project independently of the sidebar's page, search and agent filter. */
  async readProjectSessions(group: ProjectGroup, signal?: AbortSignal): Promise<readonly SessionSummary[]> {
    const rows = new Map<SessionKey, SessionSummary>()
    const pendingProjectFolder = (row: SessionSummary): boolean =>
      row.folderPending === true && row.folderBinding !== null &&
      group.folders.some(folder => isPathInside(row.folderBinding?.path ?? row.cwd, folder))
    const readPage = (cursor: string | undefined, pageSignal?: AbortSignal) =>
      this.transport.request('session/index', {
        pageSize: 500, includeTeamSeats: true, ...(cursor ? { cursor } : {}),
      }, { signal: pageSignal })
    const deadline = new AbortController()
    const readSignal = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      let cursor: string | undefined
      while (true) {
        let page = await readPage(cursor, signal)
        while (!readSignal.aborted && page.data.some(pendingProjectFolder)) {
          // Only this project's pending folders get a chance to refine the
          // count. Keep the last page if that background measurement stalls.
          timeout ??= setTimeout(() => deadline.abort(), 1_500)
          await new Promise<void>(resolve => setTimeout(resolve, 100))
          if (readSignal.aborted) break
          const refreshed = await readPage(cursor, readSignal).catch(() => null)
          if (!refreshed) break
          page = refreshed
        }
        signal?.throwIfAborted()
        for (const row of page.data) rows.set(sessionKey(row.runtime, row.id), row)
        if (!page.nextCursor) break
        cursor = page.nextCursor
      }
    } finally { clearTimeout(timeout) }

    const snapshot = this.#snapshot
    const shown = [...group.sessions, ...(group.hiddenSessions ?? [])].filter(row => !row.archived)
    // Search can show a conversation the desk index does not hold.
    for (const row of shown) {
      const key = sessionKey(row.runtime, row.id)
      if (!rows.has(key)) rows.set(key, row)
    }
    // An open conversation can reach the window before the index records it.
    for (const [key, session] of snapshot.sessions) {
      if (session.archived || snapshot.previewSessions.has(key) || this.#historyExcluded.has(key)) continue
      if (!rows.has(key)) rows.set(key, summaryOfSession(session))
    }

    // Full pages can reveal a switched conversation the window has never held.
    const lineages = new Map(snapshot.conversationLineages)
    for (const row of [...shown, ...rows.values()]) {
      const lineage = row.conversation
      const first = lineage?.segments[0]
      if (!first || !lineage || (lineages.get(segmentKey(first))?.segments.length ?? 0) > lineage.segments.length) continue
      for (const segment of lineage.segments) lineages.set(segmentKey(segment), lineage)
    }
    const listed = conversationRows([...rows.values()], snapshot.historyIdentity, lineages)
      .filter(row => !isChatFolder(row.cwd, snapshot.chatsFolderRoots))
    const projects = groupByProject(listed, snapshot.workspaces, snapshot.workspace,
      { seatProjects: seatProjectsOf(snapshot.goals), goneFolders: new Set(snapshot.foldersGone.keys()) })
    // More history can supply a different home for this repository. The rows
    // already shown under the menu's project still belong in its question.
    const home = projects.find(project => project.root === group.root) ??
      projects.find(project => project.folders.includes(group.root))
    const keys = new Set(shown.map(row => rowSegmentKey(lineages, sessionKey(row.runtime, row.id))))
    for (const project of projects) {
      if (project.root !== home?.root) continue
      // A folder and its repository can produce the same home independently.
      // A reused alias with no verified binding supplies no new membership.
      for (const row of project.sessions) {
        if (row.folderBinding !== null) keys.add(sessionKey(row.runtime, row.id))
      }
    }
    return listed.filter(row => keys.has(sessionKey(row.runtime, row.id)) || pendingProjectFolder(row))
  }

  /**
   * What the archive question can say of these worktrees: what Settings › Archive does with them, which the desk
   * knows to have had nothing uncommitted after their last turn, and where each stands now. No git is run.
   */
  async readWorktreeFacts(paths: readonly string[]): Promise<WorktreeFacts & { readonly mode: ArchiveWorktreeMode }> {
    const [mode, found] = await Promise.all([this.loadArchiveWorktree(),
      this.transport.request('session/worktreeFacts', { paths }).catch(() => null)])
    return { mode, clean: new Set(found?.clean), branched: new Set(found?.branched), detached: new Set(found?.detached),
      tests: new Set(found?.tests), changed: new Set(found?.changed) }
  }

  readonly #archiveListeners = new Set<() => void>()

  /** What this window was last told of each conversation: true while it is in the archive. */
  readonly #toldArchived = new Map<SessionKey, boolean>()

  /** Called when the archive may hold other conversations than it did: one went into it, came back or was deleted. */
  onArchiveChanged(listener: () => void): () => void {
    this.#archiveListeners.add(listener)
    return () => { this.#archiveListeners.delete(listener) }
  }

  #archiveChanged(): void {
    for (const listener of this.#archiveListeners) listener()
  }

  /** A deletion changes the archive unless the conversation is known to have been in the list. */
  #forgetDeleted(key: SessionKey): void {
    const listed = this.#toldArchived.get(key) === false || this.#snapshot.historyIdentity.some(row => sessionKey(row.runtime, row.id) === key)
    this.#toldArchived.delete(key)
    if (!listed) this.#archiveChanged()
  }

  /** How many conversations of a project are in the archive, over every page of it. */
  async countArchivedIn(group: ProjectGroup, signal?: AbortSignal): Promise<number> {
    const snapshot = this.#snapshot
    const rows: SessionSummary[] = []
    let cursor: string | undefined
    do {
      const page = await this.transport.request('session/index', {
        archived: 'only', pageSize: 500,
        ...(snapshot.runtimes.length ? { runtimes: snapshot.runtimes.map(runtime => runtime.id) } : {}),
        ...(cursor ? { cursor } : {}),
      }, { signal })
      signal?.throwIfAborted()
      rows.push(...page.data)
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    const projects = groupByProject(rows.filter(row => !isChatFolder(row.cwd, snapshot.chatsFolderRoots)), snapshot.workspaces, snapshot.workspace,
      { seatProjects: seatProjectsOf(snapshot.goals), goneFolders: new Set(snapshot.foldersGone.keys()) })
    return projects
      .filter(project => project.root === group.root || group.folders.includes(project.root) || project.folders.includes(group.root))
      .reduce((count, project) => count + project.sessions.length, 0)
  }

  /** Settings › Workspaces, listing the worktrees of this project. */
  showWorktrees(project: string): void {
    this.openDestination({ kind: 'settings', route: { kind: 'section', section: 'workspaces', focus: `${WORKTREES_FOCUS}${project}` } })
  }

  /** Where worktrees that stayed are listed, with the way there. */
  #inWorktrees(project: string, count = 1): NonNullable<Notice['place']> {
    return { text: count === 1 ? 'The worktree is listed in' : 'The worktrees are listed in', label: 'Settings › Workspaces',
      run: () => this.showWorktrees(project) }
  }

  /**
   * Archives the confirmed sessions on their owning runtimes. Reports whether
   * every requested session was archived, so a partial removal keeps its folder.
   * `forgetting`: their project leaves the list next, and its worktrees are then listed in the archive only.
   */
  async archiveSessions(
    sessions: readonly SessionSummary[], canArchive: (row: SessionSummary) => boolean = () => true,
    { forgetting = false }: { readonly forgetting?: boolean } = {},
  ): Promise<boolean> {
    const done: SessionSummary[] = [], running: SessionSummary[] = [], runs: (RunsUnseen | undefined)[] = []
    const aside: { readonly summary: SessionSummary; readonly said: string }[] = []
    let kept = 0, went = 0
    let archiveReadFailure: string | undefined
    // What the host did with each conversation's worktree, under the folder it was in.
    const worktrees: { readonly folder: string; readonly fate: WorktreeFate; readonly project?: string; readonly packages: boolean }[] = []
    const takeBack = this.#expectTakeBack(false)
    const one = async (summary: SessionSummary): Promise<void> => {
      if (!canArchive(summary)) return
      try {
        const outcome = await this.#archive(summary.runtime, summary.id)
        const fate = outcome?.worktree
        if (fate) worktrees.push({ folder: summary.worktree?.path ?? sessionKey(summary.runtime, summary.id), fate, project: summary.repo?.root, packages: Boolean(outcome?.went) })
        if (outcome?.aside) aside.push({ summary, said: outcome.warning! })
        else if (outcome?.warning && !fate) kept++
        if (outcome?.went) went++
        if (outcome?.running) { running.push(summary); runs.push(outcome.runs) }
        this.#changeHistory([{ ...summary, archived: true }])
        const key = sessionKey(summary.runtime, summary.id)
        // At once: by the end of a long list the person may be somewhere else.
        this.#closeArchiving(key)
        done.push(summary)
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'homeFileUnreadable') archiveReadFailure = describe(error)
      }
    }
    // A few at a time: each waits on its agent, and a project of forty took twenty seconds one by one.
    const waiting = [...sessions]
    await Promise.all(Array.from({ length: Math.min(4, waiting.length) }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) await one(next)
    }))
    const failed = sessions.length - done.length
    if (done.length === 0) {
      this.#settleTakeBack(takeBack)
      if (failed > 0) this.resultNotice('error', archiveReadFailure ??
        (failed === 1 ? 'The conversation could not be archived.' : `None of the ${failed} conversations could be archived.`))
      return failed === 0
    }
    const nameOf = (row: SessionSummary): Archived => ({ runtime: row.runtime, id: row.id, label: sessionLabel(row) })
    const all = done.map(nameOf), subject = `archived:${all.length}:${Date.now()}`
    this.#aboutArchived(subject, all)
    // One that several shared is gone when any of them let it go: the last one archived takes it.
    const gone = new Map(worktrees.filter(one => one.fate.folder === 'removed').map(one => [one.folder, one]))
    const stayed = new Map<string, (typeof worktrees)[number]>()
    for (const one of worktrees) {
      // Of what several were told about one folder, what it holds says the most.
      if (!gone.has(one.folder) && (!stayed.has(one.folder) || one.fate.uncommitted || one.fate.files || one.fate.commits)) stayed.set(one.folder, one)
    }
    const removed = [...gone.values()].filter(one => !one.packages)
    // One notice has one way on, and it must lead to them. Those Settings keeps are in no list of the archive.
    const projects = new Set([...stayed.values()].map(one => one.project))
    const project = !forgetting && projects.size === 1 ? [...projects][0] : undefined
    const unlisted = !project && [...stayed.values()].some(one => one.fate.why === 'setting')
    const place = project ? this.#inWorktrees(project, stayed.size) : unlisted ? undefined : this.#inArchive(done.length)
    this.resultNotice(failed > 0 ? 'warning' : 'info', [
      `Archived ${done.length} conversation${done.length === 1 ? '' : 's'}${project || unlisted ? ', now in Settings › Archive' : ''}.`,
      failed > 0 && `${failed} could not be archived.`,
      runsCounted(runs),
      stayed.size > 0 && worktreesStayed([...stayed.values()].map(one => one.fate)),
      kept > 0 && `${countOf(kept)} stayed for review.`,
      removed.length > 0 && worktreesRemoved(removed.map(one => one.fate)),
      wentWithPackages(went, worktrees.reduce((count, { fate }) => count + (fate.reports?.length ?? 0), 0)), archiveReadFailure].filter(Boolean).join(' '), {
      label: 'Undo',
      run: () => this.#undoArchived(subject),
    }, place, subject, running.length === 0 ? undefined : this.#stopAction('Stop', running.map(nameOf), subject))
    this.#settleTakeBack(takeBack, all, subject)
    for (const { summary, said } of aside) this.resultNotice('warning', said, this.#openFolder(summary.runtime, summary.id))
    if (running.length) void this.#readArchivedRunning()
    return failed === 0
  }

  /** Archives asked for in this window whose conversation is still on the screen. */
  readonly #archiving = new Set<SessionKey>()

  async #archive(runtime: RuntimeId, sessionId: SessionId): Promise<HostResult<'session/archive'>> {
    const key = sessionKey(runtime, sessionId)
    this.#archiving.add(key)
    try { return await this.transport.request('session/archive', { runtime, sessionId, archived: true }) }
    catch (error) { this.#archiving.delete(key); throw error }
  }

  /**
   * Closes the conversation with its row. The answer comes only when its
   * worktree is gone, which takes seconds, and until then the page would still
   * invite a reply. Once: one opened again from Archive meanwhile stays.
   */
  #closeArchiving(key: SessionKey): void {
    if (this.#archiving.delete(key) && this.#closeArchived(key)) this.newProjectDraft()
  }

  /** Closes an archived conversation's pane, and says whether that left a new-session page in its worktree. */
  #closeArchived(key: SessionKey): boolean {
    this.#closeSessionBrowser(key)
    this.#closeSavedConversation(key)
    const pane = panes(this.#snapshot.layout.root).find((entry) => sessionOf(entry) === key)
    if (!pane) return false
    const wasFocused = focusedPane(this.#snapshot.layout).id === pane.id
    this.closePane(pane.id)
    // Closing the conversation you were in leaves a new-session page in
    // the folder it ran in. When that was a worktree, the page lands in
    // the project instead, the same place "New session" starts. A draft
    // some other split already held is not this page, so it is left be.
    const left = findPane(this.#snapshot.layout, pane.id)
    const drafted = left !== undefined && left.view.kind === 'conversation' && !sessionOf(left)
    return wasFocused && drafted && Boolean(this.#snapshot.workspace?.repo?.worktree)
  }

  /**
   * Closes the browser an archived conversation worked in, here and in the saved
   * layout of every other folder. Left open it is loaded again at each start, a
   * process of its own for a page whose server went with the conversation.
   */
  #closeSessionBrowser(key: SessionKey): void {
    const { runtime, id } = splitSessionKey(key)
    const profile = sessionBrowserProfile(runtime, id)
    this.closeBrowser(profile)
    const here = this.#snapshot.workspace?.path
    const changed = Object.entries(this.#layouts ?? {}).flatMap(([path, raw]) => {
      // One saved with panels in places they no longer open in is moved over whole when its folder is opened, never half here.
      if (path === here || strayPanels(raw).length || strayTerminals(raw).length) return []
      const saved = readWorkbench(raw)
      const next = saved && withoutSessionBrowser(saved, profile)
      return next && next !== saved ? [[path, next] as const] : []
    })
    if (!changed.length) return
    this.#layouts = { ...this.#layouts, ...Object.fromEntries(changed) }
    this.#persistLayouts()
  }

  /**
   * Takes an archived conversation out of what is saved for every other folder, as its pane closes in this one.
   * Left there it is on the screen again when that folder is next opened, though its project was removed from the
   * list meanwhile. One opened from Archive afterwards is saved anew.
   */
  #closeSavedConversation(key: SessionKey): void {
    const here = this.#snapshot.workspace?.path
    const changed = Object.entries(this.#layouts ?? {}).flatMap(([path, raw]) => {
      // One saved with panels in places they no longer open in is moved over whole when its folder is opened, never half here.
      if (path === here || strayPanels(raw).length || strayTerminals(raw).length) return []
      const saved = readWorkbench(raw)
      const pane = saved && panes(saved.main.root).find(one => sessionOf(one) === key)
      if (!saved || !pane) return []
      const main = closePaneIn(saved.main, pane.id)
      // The page in front follows the pane. The archived conversation is not left behind it to come Back to.
      const navigation = sameDestination(saved.navigation.current, destinationOf({ kind: 'conversation', session: key }))
        ? visitDestination(saved.navigation, destinationOf({ kind: 'conversation', session: null }), true)
        : saved.navigation
      return [[path, { ...saved, main, navigation }] as const]
    })
    if (!changed.length) return
    this.#layouts = { ...this.#layouts, ...Object.fromEntries(changed) }
    this.#persistLayouts()
  }

  /** Where an archived conversation went, with the way there: its row just leaves the list. */
  #inArchive(count = 1): NonNullable<Notice['place']> {
    return { text: count === 1 ? 'It is in' : 'They are in', label: 'Settings › Archive',
      run: () => this.openDestination({ kind: 'settings', route: { kind: 'section', section: 'archive', focus: null } }) }
  }

  /** Drops a folder from the opened list; the folder itself is untouched. */
  async forgetWorkspace(path: string): Promise<void> {
    try {
      await this.transport.request('workspace/forget', { path })
      if (this.#snapshot.workspace?.path === path) this.clearDraftFolder()
      // Removing the project forgets its Approvals choice; the host did the same.
      if (this.#snapshot.approvalsAllowFolders.has(path)) {
        this.#patch({ approvalsAllowFolders: new Set([...this.#snapshot.approvalsAllowFolders].filter((one) => one !== path)) })
      }
      await this.loadWorkspaces()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /**
   * Stops mentioning folders that no longer exist.
   *
   * Nothing about the conversations that ran there changes: they are not
   * archived or deleted, the agent's own history is untouched, and search and
   * the archive still find them. What goes is this app's own record of the
   * folder — one that was opened as a workspace is forgotten, the way
   * removing a project forgets one — and the list's "N folders are gone"
   * line, which stops counting it. Said first, so the line answers at once;
   * the host's forgetting follows it.
   */
  async forgetFolders(folders: readonly string[]): Promise<void> {
    const forgotten = [...new Set([...(this.#snapshot.listPrefs.forgottenFolders ?? []), ...folders])]
    // A list that only ever grows would be a preference file that does too.
    this.setListPrefs({ forgottenFolders: forgotten.slice(-FORGOTTEN_FOLDERS_KEPT) })
    const opened = new Set(this.#snapshot.workspaces.map((workspace) => workspace.path))
    const known = folders.filter((folder) => opened.has(folder))
    if (known.length === 0) return
    try {
      for (const path of known) await this.transport.request('workspace/forget', { path })
      await this.loadWorkspaces()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  // ------------------------------------------------- accounts, per runtime

  /**
   * Who every runtime is signed in as, for the Agents settings section.
   *
   * Numbered per agent, because reads overlap: three whole passes fire within
   * a few hundred milliseconds of adding an account — on `runtime/added`, on
   * that account's health going ready, and after the add resolves — and a
   * retry or `refreshRuntime` can ask one agent meanwhile. The answer that
   * **resolves** last must not be the one that counts: one slow sibling was
   * enough for the earliest pass, taken before the new account could answer,
   * to land after the others and delete its status again. So each read takes
   * the agent's next number when it is asked, and only the agent's newest
   * read may land; an older one is discarded.
   */
  #accountReads = new Map<RuntimeId, number>()

  /**
   * The number of the last account read asked before each agent's latest start.
   * An answer to that read or an earlier one says who was signed in before it.
   */
  #accountsBeforeStart = new Map<RuntimeId, number>()

  /**
   * From the moment an agent starts, what it had said about who is signed in is
   * from before: kept to be shown, marked `lastKnown`, until a read asked from
   * now on answers.
   */
  #holdFromBefore(accounts: Partial<Record<RuntimeId, AccountStatus>>, id: RuntimeId): void {
    this.#accountsBeforeStart.set(id, this.#accountReads.get(id) ?? 0)
    const held = accounts[id]
    if (held) accounts[id] = asLastKnown(held)
  }

  /**
   * The agents whose newest account read failed, and the one re-ask for them.
   *
   * A read that failed used to drop the agent's status and leave it there:
   * nothing asked again until some other event happened to, so an agent
   * whose read failed once sat at "Not checked yet" with nothing on any
   * surface to press (#1021). A failure now keeps the last answer that
   * arrived, if one did, and the agent is asked again on its own — soon at
   * first, then less often — until it answers.
   *
   * Kept as the store's own state rather than carried by whichever pass
   * failed, so no later read can lose one: whatever lands, the agents still
   * failing are exactly these, and the timer asks exactly these. Only they
   * are asked — re-reading the whole roster for one agent that never
   * answers would be a status call to every agent, every minute, for as long
   * as the window is open — and never one that is unavailable: its health
   * coming back up is what re-reads it.
   */
  /** Each failing agent, with the number of the read that failed. */
  #accountFailed = new Map<RuntimeId, number>()
  #accountRetry: ReturnType<typeof setTimeout> | null = null
  #accountRetryDelay = ACCOUNT_RETRY_FIRST_MS

  async loadAccounts({ background = false }: AccountReadOptions = {}): Promise<void> {
    await this.#askAccounts(this.#snapshot.runtimes.map((runtime) => runtime.id), background)
  }

  #accountChanged(runtime: RuntimeId, background = false): void {
    if (!background) this.#forgetStartModels(runtime, { reads: true })
    // Siblings may share credentials. Only the runtime reporting an actual
    // sign-in change needs to bypass its normal polling interval.
    void this.#askAccounts(this.#snapshot.runtimes.filter(entry => entry.id !== runtime).map(entry => entry.id))
    void this.#askAccounts([runtime], background)
    void this.refreshRuntime({ background: background || runtime !== this.#snapshot.activeRuntime })
  }

  /**
   * Asks one runtime now what the desk asks every runtime when it connects:
   * who is signed in (a foreground read, which may start the agent) and its
   * plan window. For a runtime just added, so it settles to Ready or to the
   * real reason instead of sitting at "Not checked yet" until a first send.
   */
  async checkRuntime(id: RuntimeId): Promise<void> {
    await Promise.all([this.#askAccounts([id], false), this.refreshUsage(id)])
  }

  /** Explicitly start and read one retained account, without changing selection. */
  async checkAccount(id: RuntimeId): Promise<void> {
    const owner = this.#snapshot.runtimes.find(runtime => runtime.id === id)
    if (!owner?.slot?.forgetUnknown) return
    const generation = this.#accountOwners.get(id)
    try {
      const verdict = await this.transport.request('runtime/refreshCatalog', { runtime: id })
      if (!verdict.refreshed) throw new Error(verdict.reason ?? 'The agent could not be checked.')
      if (this.#accountOwners.get(id) !== generation) return
      const read = (this.#accountReads.get(id) ?? 0) + 1
      this.#accountReads.set(id, read)
      const status = await this.#requestAccount(id)
      if (this.#accountOwners.get(id) !== generation) return
      this.#applyAccounts([[id, read, { failed: false, status }]])
      if (!status || status.unchecked) throw new Error('The agent did not confirm its account status.')
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async #askAccounts(ids: readonly RuntimeId[], background = true): Promise<void> {
    // Each as it arrives: one slow agent holds nobody else's answer.
    await Promise.all(ids.map(async (id) => this.#applyAccounts([[id, ...(await this.#readAccount(id, background))]])))
  }

  /** One agent's read, numbered as it is asked. A failure is the request refusing, never an answer. */
  async #readAccount(id: RuntimeId, background: boolean): Promise<readonly [number, AccountAnswer]> {
    const read = (this.#accountReads.get(id) ?? 0) + 1
    this.#accountReads.set(id, read)
    const answer = await this.#requestAccount(id, background).then(
      (status): AccountAnswer => ({ failed: false, status }),
      (): AccountAnswer => ({ failed: true, status: null }),
    )
    return [read, answer]
  }

  /** A stuck host must not hold account loading or sign-in discovery forever. */
  async #requestAccount(id: RuntimeId, background = false) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`runtime/account timed out after ${ACCOUNT_READ_TIMEOUT_MS}ms`))
        controller.abort()
      }, ACCOUNT_READ_TIMEOUT_MS)
    })
    try {
      return await Promise.race([
        this.transport.request('runtime/account', { runtime: id, ...(background ? { background } : {}) }, { signal: controller.signal }),
        deadline,
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  #applyAccounts(entries: readonly (readonly [RuntimeId, number, AccountAnswer])[]): void {
    const roster = new Set(this.#snapshot.runtimes.map((runtime) => runtime.id))
    const accountsByRuntime: Partial<Record<RuntimeId, AccountStatus>> = {}
    // An agent that went away goes with it, whichever read lands after.
    for (const [id, status] of Object.entries(this.#snapshot.accountsByRuntime) as [RuntimeId, AccountStatus][]) {
      if (roster.has(id)) accountsByRuntime[id] = status
    }
    for (const [id, read, answer] of entries) {
      if (!roster.has(id) || this.#accountReads.get(id) !== read) continue
      if (answer.failed) {
        // A failed read says nothing new about who is signed in, so the
        // last answer stands rather than being thrown away for no answer.
        // Marked as that: it is no proof of who is signed in now.
        this.#accountFailed.set(id, read)
        const kept = accountsByRuntime[id]
        if (kept) accountsByRuntime[id] = asLastKnown(kept)
        continue
      }
      this.#accountFailed.delete(id)
      // Asked before the agent last started: it is shown, and proves nothing about the agent as it is now.
      const current = read > (this.#accountsBeforeStart.get(id) ?? 0)
      if (answer.status) accountsByRuntime[id] = current ? answer.status : asLastKnown(answer.status)
      else delete accountsByRuntime[id]
      // Signed out somewhere else: in another window, from a phone, in the agent's own program.
      const said = answer.status
      if (current && said && said.accounts.length === 0 && !said.unchecked && !said.unasked && !said.signInNotRequired) this.#noteSignedIn(id, false)
    }
    this.#patch({ accountsByRuntime })
    this.#scheduleAccountRetry()
    // A sibling just signed in may be where a spent account's sessions go.
    this.#startOnReadyRuntime()
  }

  /**
   * The agents still worth asking again: failed, still here, not known to be
   * down, and with no newer read of their own already out — that read will
   * say, and asking again beside it only throws one answer away.
   */
  #accountsToRetry(): RuntimeId[] {
    const roster = new Set(this.#snapshot.runtimes.map((runtime) => runtime.id))
    for (const id of this.#accountFailed.keys()) {
      if (!roster.has(id) || this.#snapshot.healthByRuntime[id]?.state === 'unavailable') this.#accountFailed.delete(id)
    }
    return [...this.#accountFailed].filter(([id, read]) => this.#accountReads.get(id) === read).map(([id]) => id)
  }

  #scheduleAccountRetry(): void {
    if (this.#accountsToRetry().length === 0) {
      if (this.#accountRetry) clearTimeout(this.#accountRetry)
      this.#accountRetry = null
      // The wait starts over only once nothing is failing: a read still out
      // for a failing agent is not a recovery.
      if (this.#accountFailed.size === 0) this.#accountRetryDelay = ACCOUNT_RETRY_FIRST_MS
      return
    }
    // One re-ask at a time, kept once set: another failure landing meanwhile
    // is already covered by it, and must not push it later.
    if (this.#accountRetry) return
    const delay = this.#accountRetryDelay
    this.#accountRetry = setTimeout(() => {
      this.#accountRetry = null
      // A timer that was cleared before it fired did not consume a wait. If it
      // does fire, keep the backoff even when a newer read makes this re-ask
      // unnecessary; a still-failing account has not recovered.
      this.#accountRetryDelay = Math.min(delay * 2, ACCOUNT_RETRY_LAST_MS)
      const ids = this.#accountsToRetry()
      if (ids.length === 0) {
        if (this.#accountFailed.size === 0) this.#accountRetryDelay = ACCOUNT_RETRY_FIRST_MS
        return
      }
      void this.#askAccounts(ids)
    }, delay)
  }

  /**
   * Signs in to one agent without the user choosing how: the first method the
   * runtime can drive on its own. Key methods are skipped — they need a field
   * to paste into, which is the sign-in page's job, not a one-click button's.
   *
   * The ways in are asked for when the snapshot does not have them rather than
   * read as an empty list, because the caller this is written for is "add an
   * account, then sign into it": the account is seconds old, and a runtime
   * that has not answered `runtime/account` yet is one this used to treat as
   * an agent with no sign-in at all — returning silently, so the button that
   * made the account did nothing else. Nothing here is silent now.
   *
   * Three different endings, because they are three different facts and the
   * user's next move differs for each: the ask itself failed, the agent
   * answered and offers nothing this window can drive, or it offers only a
   * key — which the sign-in page *can* take, so sending someone to a terminal
   * for it would be false. Collapsing them into one sentence is the smaller
   * version of the silence this method exists to fix.
   */
  async signInAgent(runtime: RuntimeId): Promise<void> {
    const name =
      this.#snapshot.runtimes.find((entry) => entry.id === runtime)?.presentation.name ?? 'That runtime'
    const known = this.#snapshot.accountsByRuntime[runtime]?.signInMethods
    let methods = known
    if (methods === undefined) {
      try {
        methods = (await this.#requestAccount(runtime)).signInMethods
      } catch (error) {
        // "Could not ask" is not "has no way in". The old sentence sent people
        // to a terminal over a socket that had blinked.
        this.resultNotice('error', `${name} could not be asked how to sign in: ${describe(error)}`)
        return
      }
    }
    const method = methods.find((entry) => entry.flow === 'browser' || entry.flow === 'deviceCode')
    if (!method) {
      const key = methods.find((entry) => entry.flow === 'apiKey')
      this.resultNotice(
        'error',
        key
          ? `${name} signs in with a key. Open its sign-in page and paste one there.`
          : `${name} has no sign-in this window can start. Open its own tool to sign in.`,
      )
      return
    }
    await this.startLogin(runtime, method.id)
    // No URL means the agent opened the browser itself — ACP's `authenticate`
    // does — so there is nothing here to open and nothing to report.
    const url = this.#snapshot.logins[runtime]?.start.url
    if (url) openExternal(url)
  }

  /**
   * An agent that authenticates with a pasted secret. The value goes to the
   * host and into the credential broker; it is never kept in the snapshot,
   * never logged, and cannot be read back — the account list only says that
   * one is stored.
   */
  async storeApiKey(runtime: RuntimeId, methodId: string, value: string): Promise<boolean> {
    const trimmed = value.trim()
    if (trimmed.length === 0) return false
    try {
      const { applied, waits } = await this.transport.request('runtime/apiKey/store', {
        runtime,
        methodId,
        value: trimmed,
      })
      await this.loadAccounts()
      this.#noteSignedIn(runtime, true)
      if (runtime === this.#snapshot.activeRuntime) await this.refreshRuntime()
      const name = this.#snapshot.runtimes.find((info) => info.id === runtime)?.presentation.name
      // An agent reads its environment at startup, so what the user needs to
      // know is not "saved" but whether the key is in the agent yet.
      this.resultNotice(
        'info',
        applied === 'restarted'
          ? `Key stored. ${name ?? 'The runtime'} restarted with it.`
          : applied === 'busy'
            ? `Key stored. ${waits ?? `${name ?? 'The runtime'} is still working; the new key is used once that ends or is stopped.`}`
            : applied === 'deferred'
              ? 'Key stored. It can be picked up the next time the agent starts.'
              : 'Key stored.',
      )
      return true
    } catch (error) {
      this.resultNotice('error', describe(error))
      return false
    }
  }

  async clearApiKey(runtime: RuntimeId, methodId: string): Promise<void> {
    try {
      const { waits } = await this.transport.request('runtime/apiKey/clear', { runtime, methodId }) ?? {}
      this.#noteSignedIn(runtime, false)
      await this.loadAccounts()
      if (runtime === this.#snapshot.activeRuntime) await this.refreshRuntime()
      if (waits) this.resultNotice('info', `Key removed. ${waits}`)
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** Abandons a sign-in still in flight, and tells the runtime so. */
  async cancelLogin(runtime: RuntimeId): Promise<void> {
    this.#loginStartEpoch.set(runtime, (this.#loginStartEpoch.get(runtime) ?? 0) + 1)
    const pending = this.#snapshot.logins[runtime]
    this.#setLogin(runtime, null)
    if (!pending || pending.outcome.type !== 'pending') return
    await this.transport
      .request('runtime/login/cancel', { runtime, loginId: pending.start.loginId })
      .catch(() => {})
  }

  /**
   * Hands the sign-in in progress the code its browser page showed. The code
   * is a secret, and passes through here without being kept: not in the
   * snapshot, not in a notice. True once it reached the agent; whether it was
   * right arrives as the flow's `account/loginCompleted`.
   */
  async submitLoginCode(runtime: RuntimeId, code: string): Promise<boolean> {
    const pending = this.#snapshot.logins[runtime]
    if (!pending || pending.outcome.type !== 'pending') return false
    try {
      await this.transport.request('runtime/login/code', { runtime, loginId: pending.start.loginId, code })
      return true
    } catch (error) {
      // The host's refusal is a sentence about the code, never the code.
      this.resultNotice('error', describe(error))
      return false
    }
  }

  /** Clears a settled sign-in from view. Use `cancelLogin` for one still pending. */
  dismissLogin(runtime: RuntimeId): void {
    if (this.#snapshot.logins[runtime]) this.#setLogin(runtime, null)
  }

  /**
   * One more account of the same agent, then straight into signing it in.
   *
   * Two calls rather than one because they fail differently: the slot is made
   * and registered first, so a sign-in the user abandons leaves a visible
   * empty account to retry — not a first account quietly overwritten, which is
   * what a single "sign in again" used to do.
   */
  async addAccount(runtime: RuntimeId, name?: string): Promise<RuntimeId | null> {
    try {
      const { runtime: added } = await this.transport.request('runtime/account/add', { runtime, ...(name?.trim() ? { name: name.trim() } : {}) })
      await this.loadAccounts()
      return added
    } catch (error) {
      this.resultNotice('error', describe(error))
      return null
    }
  }

  /**
   * One more account of the same agent, paid for by the user's own endpoint.
   *
   * Unlike `addAccount` there is no sign-in to follow: the key is the whole
   * credential, it travels once, and it is a reference in the broker before
   * this resolves. Same agent, same models — only the bill moves.
   */
  async addGatewayAccount(
    runtime: RuntimeId,
    gateway: { name: string; endpoint: string; apiKey: string },
  ): Promise<RuntimeId | null> {
    try {
      const { runtime: added } = await this.transport.request('runtime/account/add', {
        runtime,
        gateway,
      })
      // No `refreshRuntimes` here: the host pushes `runtime/added` with the
      // new row's info, gateway and all, before this request resolves.
      await this.loadAccounts()
      return added
    } catch (error) {
      this.resultNotice('error', describe(error))
      return null
    }
  }

  /**
   * The agents this build can register without the user writing JSON.
   * Asked when the add-agent surface opens, because availability is a fact
   * about the machine right now — a CLI installed since the last look counts.
   */
  async agentCatalog(): Promise<readonly AgentTemplateInfo[]> {
    return this.transport.request('acp/catalog', {}).catch(() => [])
  }

  /**
   * The public ACP registry, through the host's cache. Asked when a surface
   * that offers agents opens; a host that cannot reach the registry answers
   * with the sentence saying so rather than an error.
   */
  async acpRegistry(): Promise<AcpRegistryCatalogInfo> {
    return this.transport.request('acp/registry', {}).catch(() => ({
      agents: [],
      fetchedAt: null,
      unavailable: 'The ACP registry could not be read.',
    }))
  }

  /**
   * Registers an agent — a known template, a registry entry or a custom
   * command — and lets the host bring it up. The new row arrives as
   * `runtime/added`; failing to start is the runtime's own health to report,
   * on its own row.
   */
  async addAgent(request: AgentRegisterRequest): Promise<RuntimeId | null> {
    const outcome = await this.addAgentTelling(request)
    if ('error' in outcome) {
      this.resultNotice('error', outcome.error)
      return null
    }
    return outcome.runtime
  }

  /**
   * The same registration, refusing in words instead of a notice — for a
   * surface that has room to say why in place, like the sign-in page's
   * registry pane, where a notice would land behind the dialog.
   */
  async addAgentTelling(
    request: AgentRegisterRequest,
  ): Promise<{ runtime: RuntimeId; existingName?: string } | { error: string; field?: 'command' }> {
    try {
      const { runtime, info, alreadyAdded } = await this.transport.request('acp/register', request)
      return alreadyAdded ? { runtime, existingName: info.presentation.name } : { runtime }
    } catch (error) {
      return { error: describe(error), ...(error instanceof Error && (error as { code?: unknown }).code === 'agentCommandMissing' ? { field: 'command' } : {}) }
    }
  }

  /** Unregisters an agent the registry owns. Its software and history stay. */
  /**
   * Every copy of an agent on this machine, looked for afresh — what the
   * agent's settings page shows under Install. Null when the host has no
   * knowledge of this agent, which is what the page says then.
   */
  async installsFor(runtime: RuntimeId): Promise<InstallInfo | null> {
    return this.transport.request('runtime/installs', { runtime }).catch(() => null)
  }

  /** Pins one copy as the one that answers, or clears the pin with null. */
  async useInstall(runtime: RuntimeId, path: string | null): Promise<InstallInfo | null> {
    try {
      return await this.transport.request('runtime/installs/use', { runtime, path })
    } catch (error) {
      this.resultNotice('error', `The install could not be chosen: ${describe(error)}`)
      return null
    }
  }

  /** Replaces a download HarnessDesk made with the registry's current build. */
  async updateAgent(runtime: RuntimeId): Promise<boolean> {
    try {
      await this.transport.request('acp/update', { runtime })
      return true
    } catch (error) {
      this.resultNotice('error', `The update did not go through: ${describe(error)}`)
      return false
    }
  }

  async removeAgent(runtime: RuntimeId): Promise<boolean> {
    try {
      await this.transport.request('acp/remove', { runtime })
      return true
    } catch (error) {
      this.resultNotice('error', describe(error))
      return false
    }
  }

  /** Signs an account out and forgets its credential home. Shared sessions stay. */
  async removeAccount(runtime: RuntimeId): Promise<void> {
    try {
      await this.transport.request('runtime/account/remove', { runtime })
      this.#noteSignedIn(runtime, false)
      await this.loadAccounts()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async signOutAgent(runtime: RuntimeId): Promise<void> {
    try {
      await this.transport.request('runtime/logout', { runtime })
      this.#noteSignedIn(runtime, false)
      await this.loadAccounts()
      if (runtime === this.#snapshot.activeRuntime) await this.refreshRuntime()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** Runtime-wide options for any runtime's card, not only the active one. */
  async optionsFor(runtime: RuntimeId): Promise<readonly ConfigOption[]> {
    return this.transport.request('runtime/options', { runtime }).catch(() => [])
  }

  /** The models any runtime offers, for its settings page rather than the composer. */
  async modelsFor(runtime: RuntimeId): Promise<readonly ModelInfo[]> {
    return this.transport.request('runtime/models', { runtime }).catch(() => [])
  }

  /**
   * The model a fresh conversation on this agent in `cwd` starts with when
   * nothing names one: the agent's own configuration settles it, so it is
   * read from the agent's new-session defaults (no composer pick applied),
   * never from the catalogue's default, which that configuration can
   * override (#2323). The agent's note and current effort travel with it.
   * Null when the agent cannot say. Each call asks again, since that
   * configuration can change; the last answer stays in `startModels`, for a
   * menu or a page that must not ask only to show a word.
   */
  startModelFor(runtime: RuntimeId, cwd?: string): Promise<StartModel | null> {
    // Seats on the same agent and folder share one read while it is in flight (#2524).
    const key = startKey(runtime, cwd)
    const pending = this.#startModelReads.get(key)
    if (pending) return pending
    const read: Promise<StartModel | null> = this.#readStartModel(runtime, cwd).then(answer => {
      // Dropped while it was read: it speaks for the account before the change.
      if (answer !== undefined && this.#startModelReads.get(key) === read) this.#keepStartModel(key, answer)
      return answer ?? null
    }).finally(() => { if (this.#startModelReads.get(key) === read) this.#startModelReads.delete(key) })
    this.#startModelReads.set(key, read)
    return read
  }

  #keepStartModel(key: string, answer: StartModel | null): void {
    const { startModels } = this.#snapshot
    if (key in startModels && JSON.stringify(startModels[key]) === JSON.stringify(answer)) return
    this.#patch({ startModels: { ...startModels, [key]: answer } })
  }

  /**
   * What an agent starts with may be another model now: its catalogue or its
   * account changed. `reads` drops the answers on their way too, which an
   * account change makes another account's. A catalogue change does not:
   * waking the agent for the read is what changes it, and the answer comes
   * after the event on the same connection. What was forgotten is counted,
   * so a menu that shows it can ask again (`useAskAgentStart`).
   */
  #forgetStartModels(runtime: RuntimeId, { reads = false }: { readonly reads?: boolean } = {}): void {
    const dropped = reads ? [...this.#startModelReads.keys()].filter(key => (JSON.parse(key) as [string])[0] === runtime) : []
    for (const key of dropped) this.#startModelReads.delete(key)
    const { startModels: held, startModelsForgotten: forgotten } = this.#snapshot
    const startModels = withoutStartsOf(held, runtime)
    if (startModels === held && dropped.length === 0) return
    this.#patch({ startModels, startModelsForgotten: { ...forgotten, [runtime]: (forgotten[runtime] ?? 0) + 1 } })
  }

  readonly #startModelReads = new Map<string, Promise<StartModel | null>>()

  /**
   * What a New Team closed without starting held, per project, for the dialog to come back as it was. Kept for this
   * window's life only and never sent anywhere; the dialog owns its shape (`FrontDoor`).
   */
  readonly keptTeamDrafts = new Map<string, unknown>()

  /** Undefined when the question failed, which is no answer. */
  async #readStartModel(runtime: RuntimeId, cwd?: string): Promise<StartModel | null | undefined> {
    // `fresh`: a Composer or Settings pick already applied to the shared draft
    // is not what a bare Seat starts with, so it must not be read back here.
    const options = await this.transport.request('runtime/sessionDefaults', { runtime, ...(cwd ? { cwd } : {}), fresh: true }).catch(() => undefined)
    if (!options) return options
    const option = findOption(options, 'model')
    if (option?.type !== 'select' || typeof option.currentValue !== 'string' || !option.currentValue) return null
    // The note belongs to the selected choice; `description` describes the control.
    const effort = options.find(one => one.category === 'thought_level' && one.type === 'select')
    const level = effort?.type === 'select' && effort.currentValue ? effort : null
    return { model: option.currentValue, note: selectedChoice(option)?.description?.trim() || null,
      effort: level?.currentValue ?? null, effortLabel: level ? selectedChoice(level)?.label || level.currentValue : null }
  }

  /** What an open dialog has heard each agent would start a new conversation on, by agent, folder and picks. */
  readonly #seatStarts = new Map<string, HeardStart>()

  #seatStartKey(runtime: string, cwd: string): string {
    return JSON.stringify([runtime, cwd, this.savedNewSessionDefaults(runtime as RuntimeId)])
  }

  /**
   * What seats nobody chose a model for on these agents are offered in `cwd`: what a new conversation there would
   * start on, asked the composer's own way (`newSessionDefaultsFor`) and remembering nothing. One read per agent and
   * folder while a dialog is open, another after a new pick, and it is waited for a few seconds at most. An agent that
   * has not said by then, or cannot, is left out, and its seats open as their agent has them. A failure is not kept:
   * it is asked again a few seconds later, so one that was signing in or starting is heard without reopening.
   */
  async startsFor(runtimes: readonly string[], cwd: string): Promise<SeatStarts> {
    const read = await Promise.all(runtimes.map(async (runtime) => {
      const key = this.#seatStartKey(runtime, cwd)
      let held = this.#seatStarts.get(key)
      // Not once for each letter typed: a failed one is asked again only when a moment has passed.
      if (!held || held.failedAt !== null && Date.now() - held.failedAt >= SEAT_START_RETRY_MS) {
        const entry: HeardStart = { runtime, cwd, value: null, failedAt: null, ready: Promise.resolve() }
        const answer = this.#readSeatStart(runtime as RuntimeId, cwd).catch(() => null)
        entry.ready = settledWithin(answer.then((value) => {
          entry.value = value
          if (!value) entry.failedAt = Date.now()
        }), SEAT_START_WAIT_MS)
        this.#seatStarts.set(key, entry)
        held = entry
      }
      await held.ready
      return held.value ? [[runtime, held.value] as const] : []
    }))
    return Object.fromEntries(read.flat())
  }

  /** What has already been heard for `cwd` under the picks as they are, without asking or waiting. */
  #heardSeatStarts(cwd: string): SeatStarts {
    return Object.fromEntries([...this.#seatStarts].flatMap(([key, held]) =>
      held.value && held.cwd === cwd && key === this.#seatStartKey(held.runtime, cwd) ? [[held.runtime, held.value] as const] : []))
  }

  async #readSeatStart(runtime: RuntimeId, cwd: string): Promise<SeatStart | null> {
    const options = await this.newSessionDefaultsFor(runtime, cwd, { fresh: true, values: this.savedNewSessionDefaults(runtime) })
    const model = findOption(options, 'model')
    if (model?.type !== 'select' || typeof model.currentValue !== 'string' || !model.currentValue) return null
    // The desk sets a seat's effort on the control of this name; under any other it is left to the agent.
    const effort = findOption(options, 'effort')
    return { model: model.currentValue, ...(effort?.type === 'select' && effort.currentValue ? { effort: effort.currentValue } : {}) }
  }

  runtimeResources() { return this.transport.request('runtime/resources', {}) }
  recycleRuntime(runtime: RuntimeId) { return this.transport.request('runtime/recycle', { runtime }) }

  /**
   * Re-asks the specified runtime (the active one by default) what it offers
   * now. The new list arrives by `catalog/changed`; the returned check says
   * whether the binary changed. One a person `pressed` says why it did not
   * happen, and asks whether to go on (`anyway`) where only background work
   * stood in the way.
   */
  async refreshCatalog(runtime = this.#snapshot.activeRuntime, { pressed = false, anyway = false } = {}): Promise<InstallationCheck | null> {
    if (!runtime) return null
    this.#patch({ catalogRefreshing: true, refreshHeld: null })
    try {
      const folder = defaultsFolder(this.#snapshot, null)
      const known = startKey(runtime, folder) in this.#snapshot.startModels
      const result = await this.transport.request('runtime/refreshCatalog', { runtime, ...(anyway ? { anyway } : {}) })
      // Asked for by a person, on a page that marks the default: it is read again with the rest.
      if (known && result.refreshed) void this.startModelFor(runtime, folder)
      if (pressed && !result.refreshed && result.reason) {
        if (result.anyway) this.#patch({ refreshHeld: { runtime, reason: result.reason } })
        else this.resultNotice('info', result.reason)
      }
      return result.installation
    } catch (error) {
      if (pressed) this.resultNotice('error', describe(error))
      return null
    } finally {
      this.#patch({ catalogRefreshing: false })
    }
  }

  /** The person's answer to `refreshHeld`. */
  answerRefreshHeld(restart: boolean): void {
    const held = this.#snapshot.refreshHeld
    this.#patch({ refreshHeld: null })
    if (held && restart) void this.refreshCatalog(held.runtime, { pressed: true, anyway: true })
  }

  /**
   * Starts one runtime if it is idle and re-reads what it declares, for a seat
   * menu that cannot say whether it holds a ceiling until it has run once: a
   * model read alone never starts it. The answer arrives by `runtime/infoChanged`.
   */
  async readDeclarations(runtime: RuntimeId): Promise<void> {
    await this.transport.request('runtime/refreshCatalog', { runtime }).catch(() => null)
  }

  /** The person says they signed in somewhere else: the agent is asked, and who is signed in is read again. */
  async checkSignIn(runtime: RuntimeId): Promise<void> {
    await this.readDeclarations(runtime)
    await this.#askAccounts([runtime], false)
  }

  /** The focus-return version: only when the last answer is old enough to doubt. */
  async refreshCatalogIfStale(): Promise<void> {
    const runtime = this.#snapshot.runtimes.find((entry) => entry.id === this.#snapshot.activeRuntime)
    if (!runtime || !isStale(runtime)) return
    await this.transport.request('runtime/refreshCatalog', { runtime: runtime.id, background: true }).catch(() => null)
  }

  #lookingAgain: Promise<void> | null = null

  /**
   * The machine may have changed while the person was away: the host reads the
   * PATH again and asks again the runtimes that had no program they could run.
   * Settles once that PATH is read, so a list of what is installed can be read
   * after it. Several askers at once share one look.
   */
  lookAgain(): Promise<void> {
    return this.#lookingAgain ??= this.transport.request('runtime/lookAgain', {})
      .then(() => {}, () => {}).finally(() => { this.#lookingAgain = null })
  }

  /** The focus-return version: only when a runtime here says that something is missing, or too old. */
  async lookAgainIfMissing(): Promise<void> {
    if (this.#snapshot.runtimes.some((entry) => canBeFixedInATerminal(this.#snapshot.healthByRuntime[entry.id]))) await this.lookAgain()
  }

  async healthFor(runtime: RuntimeId): Promise<RuntimeHealth | null> {
    return this.transport.request('runtime/health', { runtime }).catch(() => null)
  }

  async limitsFor(runtime: RuntimeId): Promise<RateLimits | null> {
    return this.transport.request('runtime/limits', { runtime }).catch(() => null)
  }

  // -------------------------------------------------------------------- usage

  /**
   * Every metered account's standing. Cheap and cached host-side, so the
   * screen can ask on open without thinking about it.
   */
  async loadUsage(): Promise<void> {
    const events = new Map(this.#usageEvents)
    const owners = new Map(this.#usageOwners)
    const asking = this.#snapshot.runtimes.map((entry) => entry.id)
    try {
      const reports = await this.transport.request('usage/reports', {})
      const unchanged = (runtime: RuntimeId): boolean =>
        this.#usageOwners.get(runtime) === owners.get(runtime) && this.#usageEvents.get(runtime) === events.get(runtime)
      this.#patch({ usageAsked: this.#askedAlso(asking, reports, owners), usage: [
        ...this.#snapshot.usage.filter((report) => !unchanged(report.runtime)),
        ...reports.filter((report) => unchanged(report.runtime)),
      ] })
      this.#syncUsageLimits()
      // A reading that arrives here, and not as a push, can retire a notice as well as one a refresh brings.
      this.#retireSupersededUsage(this.#snapshot.usage)
      // A host with a fresh reading cached answers here and sends no update,
      // so a spent account found at connect is the pool's to move too.
      this.#startOnReadyRuntime()
    } catch {
      // A host that cannot answer leaves the last reading in place; the cards
      // show their own age, which is the honest thing to show.
    }
  }

  /**
   * One account's own stored plan fee/budget and its matching suggestion —
   * never every account's, so a card can never be handed a report or entry
   * that belongs to a sibling account on the same runtime (BLOCKING 3). A
   * transport failure (the socket itself, not a `plans.json` read — that
   * comes back as `refusal`) answers as nothing rather than throwing.
   */
  async readPlan(params: PlanReadParams): Promise<PlanRead> {
    return this.transport
      .request('usage/plan/read', params)
      .catch(() => ({ entry: null, suggestion: null, refusal: null }))
  }

  /** Sets — or, given `null`, clears — one account's fee and/or budget, then re-asks for reports so the change shows. */
  async setPlan(input: PlanSetInput): Promise<PlanEntry> {
    const entry = await this.transport.request('usage/plan/set', input)
    await this.loadUsage()
    return entry
  }

  /**
   * A toast when a plan crosses 80% and again at 95%.
   *
   * Only for a line the desk watched being crossed: `crossings` compares two
   * readings, so nothing fires on the first sight of a lane and a launch into
   * an already-spent account is silent. Being *out* is a condition rather than
   * an event and belongs to the banner, not here.
   */
  /**
   * `usageAsked` with the agents one answered read covered added: the host answers only once every agent's read has
   * settled. A reply counts only for the registrations it covered when sent.
   */
  #askedAlso(asking: readonly RuntimeId[], reports: readonly UsageReport[], owners: ReadonlyMap<RuntimeId, number>): readonly RuntimeId[] {
    const asked = new Set(this.#snapshot.usageAsked ?? [])
    for (const id of [...asking, ...reports.map((report) => report.runtime)]) {
      if (this.#usageOwners.get(id) === owners.get(id)) asked.add(id)
    }
    return [...asked]
  }

  /** Reuse an accepted host reading, only for the credential the timestamped limits name. */
  #usageLimits(limits: RateLimits | null): RateLimits | null {
    if (!limits || limits.fetchedAt === undefined || limits.account === undefined || limits.planLimitsUnavailable) return limits
    const report = this.#snapshot.usage.find(entry => entry.runtime === this.#snapshot.activeRuntime &&
      (entry.account ?? '') === (limits.account ?? ''))
    if (!report) return limits
    // A failed source can retain its last good figures, but cannot renew compact quota.
    if (!Number.isFinite(report.fetchedAt) || report.fetchedAt <= 0) return { ...limits, fetchedAt: 0 }
    if (Number.isFinite(limits.fetchedAt) && limits.fetchedAt > report.fetchedAt) return limits
    if (report.error) return { ...limits, fetchedAt: 0 }
    return {
      ...limits,
      planType: report.plan,
      planLabel: report.planLabel,
      lanes: report.lanes,
      windows: report.lanes.map(lane => ({
        label: lane.scope ? `${lane.label} · ${lane.scope}` : lane.label,
        usedPercent: lane.usedPercent,
        windowMinutes: lane.windowMinutes,
        resetsAt: lane.resetsAt,
      })),
      reached: report.reached,
      credits: report.credits ?? undefined,
      hasCredits: report.credits !== null,
      balance: report.credits?.remaining ?? null,
      unlimited: report.credits?.unlimited === true,
      billing: report.billing ?? limits.billing,
      source: report.source,
      fetchedAt: report.fetchedAt,
      staleAfterMs: report.staleAfterMs,
      account: report.account,
    }
  }

  #syncUsageLimits(): void {
    const limits = this.#usageLimits(this.#snapshot.limits)
    if (limits !== this.#snapshot.limits) this.#patch({ limits })
  }

  /* A notice whose figures a newer read no longer bears out leaves: a window back under its line, or one in a cycle
     the notice did not see, said something that is no longer so (#2111). The host's phone and Lead projection drop
     the same notices by the same rule, so this only keeps the saved inbox from carrying them. */
  #retireSupersededUsage(after: readonly UsageReport[]): void {
    const names = new Map(this.#snapshot.runtimes.map((entry) => [entry.id, entry.presentation.name] as const))
    const superseded = supersededUsageNotices(this.#snapshot.inbox, after, Date.now(), names)
    if (superseded.size > 0) this.#setInbox(this.#snapshot.inbox.filter(entry => !superseded.has(entry.id)))
  }

  #announceUsage(before: readonly UsageReport[], after: readonly UsageReport[]): void {
    const nameFor = (runtime: RuntimeId, account: string | null): string =>
      toastName(
        this.#snapshot.runtimes.find((entry) => entry.id === runtime)?.presentation.name ?? String(runtime),
        runtime,
        account,
        this.#snapshot.accountsByRuntime[runtime]?.accounts ?? [],
        this.#snapshot.accountPrefs,
        this.#snapshot.hideAccountAddresses,
      )
    const now = Date.now()
    // A notice a newer read no longer bears out leaves before any new crossing is said.
    this.#retireSupersededUsage(after)
    for (const alert of crossings(before, after, nameFor, this.#snapshot.runtimes, now)) {
      this.#keepInfo({ type: 'notice', class: 'info', kind: USAGE_CROSSING_KIND, level: 'warning', message: alert.message, contentKey: alert.contentKey })
    }
  }

  /** Asks the sources again — one agent, or all of them. */
  async refreshUsage(runtime?: RuntimeId): Promise<void> {
    const events = new Map(this.#usageEvents)
    const owners = new Map(this.#usageOwners)
    const asking = runtime ? [runtime] : this.#snapshot.runtimes.map((entry) => entry.id)
    try {
      const reply = await this.transport.request(
        'usage/refresh',
        runtime ? { runtime } : {},
      )
      // A newer push owns that runtime, even if this older batch still has
      // its former account. Unrelated runtimes in the reply still land.
      const reports = reply.filter((report) =>
        this.#usageOwners.get(report.runtime) === owners.get(report.runtime) &&
        this.#usageEvents.get(report.runtime) === events.get(report.runtime))
      /* One account however it is spelled, as in `usage/updated` (review of
         #216). The account is quoted, for the reason `laneKey` quotes it: a
         `:` in a name would otherwise let one account's key read as another's
         — `a:b` with no account and `a` with account `b` are one string
         (round 2 of #216). */
      const keyOf = (report: UsageReport): string => `${report.runtime}:${JSON.stringify(usageAccount(report))}`
      const touched = new Set(reports.map(keyOf))
      const before = this.#snapshot.usage
      const kept = before.filter((entry) => !touched.has(keyOf(entry)))
      const usage = [...kept, ...reports]
      // The agents this refresh covered are asked, as a first read's are: without it, a start whose first
      // `usage/reports` failed would hide each silent agent's card for as long as the window is open.
      this.#patch({ usage, usageAsked: this.#askedAlso(asking, reply, owners) })
      this.#syncUsageLimits()
      this.#announceUsage(before, usage)
      this.#startOnReadyRuntime()
    } catch {
      // Same as above: keep what we have rather than blank the screen.
    }
  }

  /** Tokens and money from the agents' own transcripts. */
  async ledger(query: LedgerQuery): Promise<LedgerReport | null> {
    return this.transport.request('usage/ledger', query).catch(() => null)
  }

  /** Insight is intentionally pull-only: hidden screens never trigger a corpus read. */
  readGoalInsight(goal: string): Promise<InsightReport> { return this.transport.request('insight/goal', { goal }) }
  /** Several Teams at once, at most `INSIGHT_GOALS_LIMIT`: the host reads each project's ledger once for all of them. */
  readGoalInsights(goals: readonly string[]): Promise<InsightGoalsReport> { return this.transport.request('insight/goals', { goals }) }
  readUsageInsight(query: InsightQuery): Promise<InsightReport> { return this.transport.request('insight/usage', query) }
  #insightSelection(root: string | undefined): WorkspaceSelection {
    const workspace = this.#snapshot.workspace
    if (workspace?.requiresOpen && (!root || root === workspace.path || root === workspace.realPath || root === workspace.repo?.root)) {
      throw new Error('Reopen the project folder to view historical seat costs.')
    }
    if (root && workspace?.repo?.root === root) {
      const expectedFolder = workspaceFolderAt(workspace)
      if (expectedFolder) return { expectedFolder }
    }
    return this.#agentSelection(root)
  }
  async readAgentInsight(root: string | undefined, agent: string, origin: AgentOrigin): Promise<InsightReport> {
    return this.transport.request('insight/agent', { ...(root ? { root } : {}), agent, origin, ...this.#insightSelection(root) })
  }
  compareInsight(query: InsightCompareQuery): Promise<InsightComparison> { return this.transport.request('insight/compare', query) }
  async previewInsightOrder(query: InsightOrderQuery): Promise<InsightOrderPreview> {
    return this.transport.request('insight/order/preview', { ...query, ...this.#insightSelection(query.root) })
  }
  async applyInsightOrder(stamp: string): Promise<MachineSeating> {
    const seating = await this.transport.request('insight/order/apply', { stamp })
    this.#patch({ seating })
    return seating
  }
  clearInsightRequests(): void { /* request owners use generations; no global cache is retained */ }

  /** Starts a transcript scan; progress arrives as a notification. */
  async scanUsage(full = false): Promise<void> {
    try {
      this.#patch({ scan: await this.transport.request('usage/scan', full ? { full: true } : {}) })
    } catch {
      // Nothing to do: the button stays available.
    }
  }

  async setOptionFor(runtime: RuntimeId, id: string, value: OptionValue): Promise<void> {
    try {
      await this.transport.request('runtime/options/set', { runtime, optionId: id, value })
      if (runtime === this.#snapshot.activeRuntime) await this.refreshRuntime()
    } catch (error) {
      this.resultNotice('warning', `Couldn't change ${this.#agentPossessive(runtime)} option: ${describe(error)}`)
    }
  }


  async logout(): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    try {
      await this.transport.request('runtime/logout', { runtime })
      this.#noteSignedIn(runtime, false)
      await this.refreshRuntime()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  #historyImportReads = new Map<RuntimeId, number>()

  async loadHistoryImport(runtime: RuntimeId): Promise<void> {
    const read = (this.#historyImportReads.get(runtime) ?? 0) + 1
    this.#historyImportReads.set(runtime, read)
    const state = await this.transport.request('history/status', { runtime })
    if (this.#historyImportReads.get(runtime) !== read) return
    this.#patch({ historyImports: { ...this.#snapshot.historyImports, [runtime]: state } })
  }

  // ------------------------------------------------------------------ history

  /** Pages desk conversations from the host's local index, independently of agents. */
  async loadHistory(options: { reset?: boolean; reconcile?: boolean } = {}): Promise<void> {
    if ((this.#historyQuery && !options.reconcile) || (this.#snapshot.historyLoading && !options.reset)) return
    const requestId = ++this.#historyPageRequestId
    const capacity = options.reconcile ? this.#historyCapacity : options.reset || !this.#historyLoaded ? 50 : this.#historyCapacity + 50
    // Notifications received after this read started are newer than its page.
    const changes = new Map<SessionKey, SessionSummary | null>()
    const quietChanges = new Map<SessionKey, number | null>()
    this.#pendingHistoryQuiet.add(quietChanges)
    this.#historyPageChanges = changes
    this.#historyPageFirstCursor = undefined
    const removedRuntimes = new Set<RuntimeId>()
    this.#historyPageRemovedRuntimes = removedRuntimes
    // A background reconciliation must not take ownership of search loading.
    if (!this.#historyQuery) this.#patch({ historyLoading: true })
    try {
      const runtimes = this.#snapshot.listPrefs.agent === null ? undefined : this.#snapshot.runtimes
        .filter(info => agentKeyOf(info.id, this.#snapshot.runtimes) === this.#snapshot.listPrefs.agent).map(info => info.id)
      const pageSize = options.reconcile ? Math.min(500, capacity) : 50
      let page = await this.transport.request('session/index', {
        pageSize, ...(runtimes ? { runtimes } : {}),
        ...(!options.reset && this.#historyCursor ? { cursor: this.#historyCursor } : {}),
      })
      while (options.reconcile && capacity > 500 && page.data.length < capacity && page.nextCursor) {
        if (requestId !== this.#historyPageRequestId) return
        const next = await this.transport.request('session/index', {
          pageSize: Math.min(500, capacity - page.data.length), cursor: page.nextCursor,
          ...(runtimes ? { runtimes } : {}),
        })
        page = { data: [...page.data, ...next.data], nextCursor: next.nextCursor }
      }
      if (requestId !== this.#historyPageRequestId) return
      this.#rememberConversations(page.data)
      const rows = new Map<SessionKey, SessionSummary>()
      if (!options.reset) {
        for (const row of this.#historyRows) rows.set(sessionKey(row.runtime, row.id), row)
      }
      for (const row of page.data) {
        const key = sessionKey(row.runtime, row.id)
        if ((rows.get(key)?.updatedAt ?? -Infinity) > row.updatedAt) continue
        rows.set(key, row)
      }
      for (const [key, row] of changes) {
        if (row) rows.set(key, row)
        else rows.delete(key)
      }
      for (const [key, since] of quietChanges) {
        const row = rows.get(key)
        if (row) rows.set(key, withQuietSince(row, since))
      }
      const merged = [...rows.values()].filter(row => !row.archived && !removedRuntimes.has(row.runtime) && this.#historyEligible(row)).sort(sessionIndexCompare)
      const history = merged.slice(0, capacity)
      const identity = new Map(this.#snapshot.historyIdentity.map(row => [sessionKey(row.runtime, row.id), row]))
      if (options.reset && this.#historyAgent === this.#snapshot.listPrefs.agent) for (const row of this.#historyRows) identity.delete(sessionKey(row.runtime, row.id))
      for (const row of history) {
        identity.set(sessionKey(row.runtime, row.id), row)
        this.#historyExcluded.delete(sessionKey(row.runtime, row.id))
      }
      for (const [key, row] of changes) {
        if (row && identity.has(key)) identity.set(key, rows.get(key) ?? row)
        else if (!row) identity.delete(key)
      }
      this.#historyRows = history
      const asked = !options.reconcile || this.#historyAgent !== this.#snapshot.listPrefs.agent
      this.#historyAgent = this.#snapshot.listPrefs.agent
      const nextFoldersGone = measureSessionFolders(this.#snapshot, history)
      this.#historyCapacity = capacity
      this.#historyLoaded = true
      this.#historyRetryDelay = ACCOUNT_RETRY_FIRST_MS
      if (this.#historyRetry) { clearTimeout(this.#historyRetry); this.#historyRetry = null }
      const removedFromPage = page.data.some(row => changes.get(sessionKey(row.runtime, row.id)) === null)
      this.#historyCursor = merged.length > capacity
        ? sessionIndexCursorOf(history.at(-1)!)
        : removedFromPage && page.nextCursor
          ? history.length > 0 ? sessionIndexCursorOf(history.at(-1)!) : page.nextCursor
          : capacity === 50 && this.#historyPageFirstCursor !== undefined
          ? this.#historyPageFirstCursor
          : page.nextCursor ?? null
      this.#patch({
        previewSessions: new Set([...this.#snapshot.previewSessions].filter(key => !page.data.some(row => sessionKey(row.runtime, row.id) === key))),
        ...nextFoldersGone,
        historyIdentity: [...identity.values()].filter(row => !this.#historyRemovedRuntimes.has(row.runtime)),
        ...(!this.#historyQuery ? { history, historyCursor: this.#historyCursor } : {}),
        historyLoaded: true,
        ...(asked ? { historyPages: this.#snapshot.historyPages + 1 } : {}),
        ...([...history, ...identity.values()].some(row => row.lastCompletedAt !== undefined) ? { deskWorked: true } : {}),
      })
    } catch (error) {
      this.#backgroundNotice('warning', describe(error))
      // Until a first page lands, nothing that waits on the index can settle:
      // the first-run welcome, and the archived-work check behind it. So the
      // first read is asked again after a growing wait, as that check's own
      // failures are (#2553); a later page's failure leaves the loaded one.
      if (!this.#historyLoaded && requestId === this.#historyPageRequestId) this.#retryFirstHistory()
    } finally {
      this.#pendingHistoryQuiet.delete(quietChanges)
      if (requestId === this.#historyPageRequestId) {
        this.#historyPageChanges = null
        this.#historyPageRemovedRuntimes = null
        if (!this.#historyQuery) this.#patch({ historyLoading: false })
      }
    }
  }

  #retryFirstHistory(): void {
    const delay = this.#historyRetryDelay
    this.#historyRetryDelay = Math.min(delay * 2, ACCOUNT_RETRY_LAST_MS)
    if (this.#historyRetry) clearTimeout(this.#historyRetry)
    this.#historyRetry = setTimeout(() => {
      this.#historyRetry = null
      if (!this.#historyLoaded) void this.loadHistory({ reset: true })
    }, delay)
  }

  #historyEligible(row: SessionSummary): boolean {
    return !this.#historyRemovedRuntimes.has(row.runtime) && (this.#snapshot.listPrefs.agent === null ||
      agentKeyOf(row.runtime, this.#snapshot.runtimes) === this.#snapshot.listPrefs.agent)
  }

  /** Applies an index change without disturbing a live search or its results. */
  #changeHistory(
    upserted: readonly SessionSummary[],
    removed: readonly { runtime: RuntimeId; id: SessionId; archived?: boolean }[] = [],
    firstPageCursor?: string | null,
  ): void {
    const changes = new Map<SessionKey, SessionSummary | null>()
    this.#rememberConversations(upserted)
    // A worktree keeps its chat's name when that chat leaves the list, so it follows a rename here.
    const worktrees = this.#snapshot.worktrees.map(tree => {
      const row = tree.chat && upserted.find(row => row.id === tree.chat!.sessionId && row.runtime === tree.chat!.runtime)
      return !row || row.title === undefined || row.title === tree.chat!.title ? tree : { ...tree, chat: { ...tree.chat!, title: row.title } }
    })
    if (worktrees.some((tree, index) => tree !== this.#snapshot.worktrees[index])) this.#patch({ worktrees })
    for (const row of upserted.filter(row => !this.#historyRemovedRuntimes.has(row.runtime))) changes.set(sessionKey(row.runtime, row.id), row.archived ? null : row)
    for (const row of removed) changes.set(sessionKey(row.runtime, row.id), null)
    for (const [key, row] of changes) {
      this.#historyPageChanges?.set(key, row)
      if (row) this.#historyExcluded.delete(key)
      else this.#historyExcluded.add(key)
    }
    const identity = new Map(this.#snapshot.historyIdentity.map(row => [sessionKey(row.runtime, row.id), row]))
    // Archiving or removing the conversation that finished a turn does not
    // make the desk new again: the fact is kept before the row leaves.
    const deskWorked = this.#snapshot.deskWorked === true || upserted.some(row => row.lastCompletedAt !== undefined) ||
      [...changes].some(([key, row]) => !row && identity.get(key)?.lastCompletedAt !== undefined)
    /* What went into the archive or came out of it, by what the host says: also a conversation this window never had
       loaded. Told of the same again, nothing moved. */
    let moved = false
    for (const row of upserted) {
      const key = sessionKey(row.runtime, row.id), archived = row.archived === true, told = this.#toldArchived.get(key)
      if (archived ? told !== true : told === true || told === undefined && !identity.has(key)) moved = true
      this.#toldArchived.set(key, archived)
    }
    for (const row of removed) {
      if (!row.archived) continue
      const key = sessionKey(row.runtime, row.id)
      if (this.#toldArchived.get(key) !== true) moved = true
      this.#toldArchived.set(key, true)
    }
    for (const [key, row] of changes) { if (row && identity.has(key)) identity.set(key, row); else if (!row) identity.delete(key) }
    const rows = new Map(this.#historyRows.map(row => [sessionKey(row.runtime, row.id), row]))
    for (const [key, row] of changes) {
      if (row && this.#historyEligible(row)) rows.set(key, row)
      else rows.delete(key)
    }
    const merged = [...rows.values()].sort(sessionIndexCompare)
    const history = merged.slice(0, this.#historyCapacity)
    if (this.#snapshot.listPrefs.agent === null && this.#historyCapacity === 50 && firstPageCursor !== undefined) {
      const removedFromWindow = this.#historyRows.some(row =>
        changes.get(sessionKey(row.runtime, row.id)) === null,
      )
      // The host's replacement at row fifty may be a row this window has not
      // read yet. Keep the loaded boundary through later metadata notices too.
      if (this.#historyCursor === null) this.#historyCursor = firstPageCursor
      else if (removedFromWindow && history.length > 0) {
        this.#historyCursor = sessionIndexCursorOf(history.at(-1)!)
      }
      this.#historyPageFirstCursor = this.#historyCursor
    }
    if (merged.length > this.#historyCapacity) {
      this.#historyCursor = sessionIndexCursorOf(history.at(-1)!)
      if (this.#historyCapacity === 50) this.#historyPageFirstCursor = this.#historyCursor
    }
    this.#historyRows = history
    for (const row of history) identity.set(sessionKey(row.runtime, row.id), row)
    let sessions = this.#snapshot.sessions
    for (const row of upserted) {
      const key = sessionKey(row.runtime, row.id)
      const live = sessions.get(key)
      if (!live) {
        if (this.#adjacentReadChanges?.key === key) this.#adjacentReadChanges.changes.quietBeforeBody = row.quietSince ?? null
        continue
      }
      const { title, named } = row.title === undefined ? live : row
      const archived = row.archived === undefined ? live.archived : row.archived
      if (live.title === title && live.named === named && live.archived === archived && live.quietSince === row.quietSince) continue
      const next = new Map(sessions)
      const indexed = titledAs({ ...live, archived, quietSince: row.quietSince }, { title, named })
      next.set(key, indexed)
      this.#observeSessionMetadata(key, live, indexed)
      sessions = next
    }
    // One the list leaves out, as a Team's member, can still be held here and has an archive of its own.
    for (const { runtime, id, archived } of removed) {
      const key = sessionKey(runtime, id), live = sessions.get(key)
      if (!live || archived === undefined || live.archived === archived) continue
      const indexed = { ...live, archived }
      sessions = new Map(sessions).set(key, indexed)
      this.#observeSessionMetadata(key, live, indexed)
    }
    const nextFoldersGone = measureSessionFolders(this.#snapshot, upserted)
    this.#patch({
      previewSessions: new Set([...this.#snapshot.previewSessions].filter(key => !upserted.some(row => sessionKey(row.runtime, row.id) === key))),
      ...nextFoldersGone,
      historyIdentity: [...identity.values()],
      ...(sessions !== this.#snapshot.sessions ? { sessions } : {}),
      ...(!this.#historyQuery ? { history, historyCursor: this.#historyCursor } : {}),
      ...(deskWorked && this.#snapshot.deskWorked !== true ? { deskWorked: true } : {}),
    })
    if (moved) this.#archiveChanged()
  }

  #observeSessionMetadata(key: SessionKey, before: Session, after: Session): void {
    const owner = this.#adjacentReadChanges
    if (owner?.key !== key) return
    if (owner.collectingFences) {
      if (owner.lastBody !== before) owner.localChanged = true
      else { owner.changes.observeIndex(before, after); owner.lastBody = after }
    } else owner.changes.observeIndex(before, after)
  }

  #changeQuiet(key: SessionKey, since: number | null): void {
    for (const changes of this.#pendingHistoryQuiet) changes.set(key, since)
    const update = (rows: readonly SessionSummary[]): readonly SessionSummary[] => {
      const at = rows.findIndex(row => sessionKey(row.runtime, row.id) === key)
      if (at < 0) return rows
      const row = withQuietSince(rows[at]!, since)
      if (row === rows[at]) return rows
      const next = [...rows]
      next[at] = row
      return next
    }
    const previous = this.#historyRows
    this.#historyRows = update(previous)
    const history = this.#snapshot.history === previous ? this.#historyRows : update(this.#snapshot.history)
    const historyIdentity = update(this.#snapshot.historyIdentity)
    let sessions = this.#snapshot.sessions
    const live = sessions.get(key)
    if (!live && this.#adjacentReadChanges?.key === key) this.#adjacentReadChanges.changes.quietBeforeBody = since
    if (live) {
      const next = withQuietSince(live, since)
      if (next !== live) {
        sessions = new Map(sessions).set(key, next)
        this.#observeSessionMetadata(key, live, next)
      }
    }
    if (sessions !== this.#snapshot.sessions || history !== this.#snapshot.history || historyIdentity !== this.#snapshot.historyIdentity)
      this.#patch({ sessions, history, historyIdentity })
  }

  /**
   * Answers whether the desk has worked (#2346). The sidebar index holds only
   * its newest page, leaves archived conversations out and reads only the
   * runtimes registered now, so the host answers from every retained row
   * instead: archived or not, on any runtime it has held, a since-removed one
   * included (#2553). Asked only while the loaded index shows no finished
   * turn, so a desk whose recent work shows never pays for it. A failed read
   * is asked again after a growing wait rather than leaving the answer unknown.
   */
  async checkDeskWorked(): Promise<void> {
    if (this.#snapshot.deskWorked !== null) return
    this.#deskWorkedCheck ??= (async () => {
      try {
        const answered = await this.transport.request('session/deskWorked', {})
        if (this.#snapshot.deskWorked === true) return
        const worked = answered === true || [...this.#snapshot.history, ...this.#snapshot.historyIdentity].some(row => row.lastCompletedAt !== undefined)
        this.#patch({ deskWorked: worked })
        this.#deskWorkedRetryDelay = ACCOUNT_RETRY_FIRST_MS
      } catch (error) {
        this.#backgroundNotice('warning', describe(error))
        const delay = this.#deskWorkedRetryDelay
        this.#deskWorkedRetryDelay = Math.min(delay * 2, ACCOUNT_RETRY_LAST_MS)
        if (this.#deskWorkedRetry) clearTimeout(this.#deskWorkedRetry)
        this.#deskWorkedRetry = setTimeout(() => {
          this.#deskWorkedRetry = null
          void this.checkDeskWorked()
        }, delay)
      } finally {
        this.#deskWorkedCheck = null
      }
    })()
    await this.#deskWorkedCheck
  }

  /** Filters the list by name. Only the desk's own conversations: a chat its agent keeps for itself is found in Imported. */
  async searchHistory(query: string): Promise<void> {
    this.#historyQuery = query.trim()
    if (!this.#historyQuery) {
      this.#historyRequestId += 1
      this.#patch({ history: this.#historyRows, historyCursor: this.#historyCursor, historyLoading: this.#historyPageChanges !== null })
      return
    }
    const requestId = ++this.#historyRequestId
    const quietChanges = new Map<SessionKey, number | null>()
    this.#pendingHistoryQuiet.add(quietChanges)
    this.#patch({ historyLoading: true })
    try {
      // The window holds only the pages it has read, and no Seat's conversation, so the desk is asked for names on
      // the rest. An older host sends none, or refuses the method, and the filter reads what is loaded.
      const named = await this.transport
        .request('transcripts/searchPage', { query: this.#historyQuery, namesOnly: true, includeTeamSeats: true })
        .then((result) => result?.named ?? [])
        .catch(() => [] as SessionSummary[])
      const labels = seatLabelsOf(this.#snapshot)
      const seatNames = new Map([...this.#snapshot.teams.values()].flatMap(team => {
        const goal = this.#snapshot.goals.get(team.id)
        return teamSeats(goal, team, goalRunOf(team.id, goal, this.#snapshot.flowExecutions))
          .filter(hasConversation).map(seat => [String(seat.key), seat.name] as const)
      }))
      const needle = query.trim().toLocaleLowerCase()
      // A loaded row is the fresher of the two, and both answer to the one rule below.
      const known = new Map([...named, ...this.#snapshot.historyIdentity].map(row => [sessionKey(row.runtime, row.id), row]))
      const local = [...known.values()].filter(row => {
        const key = sessionKey(row.runtime, row.id)
        const live = this.#snapshot.sessions.get(key)
        const first = live?.turns.flatMap(turn => turn.items).find(item => item.type === 'userMessage')
        const preview = first?.type === 'userMessage' ? first.content.filter(part => part.type === 'text').map(part => part.text).join('') : null
        const shown = { ...live, preview: live?.preview ?? preview }
        return indexedSessionMatches(row, shown, needle) || [indexedSessionLabel(row, shown, labels.get(String(key))), seatNames.get(String(key))]
          .some(label => label?.toLocaleLowerCase().includes(needle))
      })
      const results = local
        .filter((row) => this.#snapshot.runtimes.some((entry) => entry.id === row.runtime))
        .map(row => {
          const since = quietChanges.get(sessionKey(row.runtime, row.id))
          return since === undefined ? row : withQuietSince(row, since)
        })
        .sort((a, b) => b.updatedAt - a.updatedAt)
      if (requestId !== this.#historyRequestId) return
      this.#rememberConversations(results)
      const nextFoldersGone = measureSessionFolders(this.#snapshot, results)
      this.#patch({
        ...nextFoldersGone,
        history: results,
        historyCursor: null,
      })
    } catch (error) {
      this.#backgroundNotice('warning', describe(error))
    } finally {
      this.#pendingHistoryQuiet.delete(quietChanges)
      if (requestId === this.#historyRequestId) this.#patch({ historyLoading: false })
    }
  }

  #retainMovedFolderSession(key: SessionKey, retained: boolean): void {
    if (this.#snapshot.retainedFolderSessions.has(key) === retained) return
    const sessions = new Set(this.#snapshot.retainedFolderSessions)
    if (retained) sessions.add(key)
    else sessions.delete(key)
    this.#patch({ retainedFolderSessions: sessions })
  }

  #recordSessionFolder(session: SessionSummary, gone: boolean | undefined, refusal?: string): void {
    const row = sessionFolderRecord(this.#snapshot, session)
    if (gone === undefined && row.folderBinding) return
    const measured = { ...row, folderGone: gone ?? false }
    const changes = measureSessionFolders(this.#snapshot, [measured], { refusal, verified: gone === false })
    if (changes.foldersGone || changes.boundFolderStates) this.#patch(changes)
  }

  /** A saved pane carries a key, not an origin. The desk index confirms adoption. */
  #markPreview(key: SessionKey): void {
    if (this.#snapshot.previewSessions.has(key) || this.#snapshot.historyIdentity.some(row => sessionKey(row.runtime, row.id) === key)) return
    this.#patch({ previewSessions: new Set([...this.#snapshot.previewSessions, key]) })
  }

  #ensureHistorySummary(session: Session): void {
    const key = sessionKey(session.runtime, session.id)
    if (this.#snapshot.previewSessions.has(key) || session.archived || this.#snapshot.sessions.get(key)?.archived || this.#historyExcluded.has(key)) return
    if ([...this.#snapshot.teams.values()].some(team => team.members.includes(key))) return
    if (this.#snapshot.historyIdentity.some(row => sessionKey(row.runtime, row.id) === key)) return
    this.#changeHistory([summaryOfSession(session)])
  }

  #archiveHistory(runtime: RuntimeId, id: SessionId): void {
    const key = sessionKey(runtime, id)
    const live = this.#snapshot.sessions.get(key)
    const row = this.#snapshot.historyIdentity.find(one => sessionKey(one.runtime, one.id) === key)
      ?? (live ? summaryOfSession(live) : null)
    if (row) this.#changeHistory([{ ...row, archived: true }])
    else this.#changeHistory([], [{ runtime, id }])
  }

  // ----------------------------------------------------------------- sessions

  /** Before connection the empty roster is provisional. Removal is definitive. */
  #runtimeAbsent(runtime: RuntimeId): boolean {
    return this.#historyRemovedRuntimes.has(runtime) ||
      (this.#snapshot.status === 'open' && !this.#snapshot.runtimes.some(entry => entry.id === runtime))
  }

  /** A secondary reader owns a visibility lease, never a shared session handle. */
  closeAdjacentSession(): void {
    this.#adjacentReadChanges = null
    this.#adjacentGeneration++
    this.#adjacentRelease?.()
    this.#adjacentRelease = null
    if (this.#snapshot.adjacentSession) this.#patch({ adjacentSession: null })
  }

  async openAdjacentSession(requestedId: SessionId, requestedRuntime: RuntimeId): Promise<void> {
    const subject = this.workSubject()
    if (!subject) return
    if (this.#snapshot.workbench.navigation.current.kind !== 'work') this.returnToWork()
    const key = activeSegmentKey(this.#snapshot.conversationLineages, sessionKey(requestedRuntime, requestedId))
    const { runtime, id } = splitSessionKey(key)
    const generation = ++this.#adjacentGeneration
    const removal = this.#sessionRemovalRevisions.get(key) ?? 0
    const connection = this.#chatConnectionGeneration
    const visibility = this.retainTranscript(runtime, id)
    const operation = this.retainTranscript(runtime, id)
    this.#adjacentRelease?.()
    this.#adjacentRelease = visibility
    this.#patch({ adjacentSession: { key, subject, loading: true, error: null } })
    this.closeFloatingSidebar()
    if (this.#historyRemovedRuntimes.has(runtime)) {
      this.#patch({ adjacentSession: { key, subject, loading: false, error: 'This runtime is unavailable.' } })
      operation()
      return
    }
    const current = () => generation === this.#adjacentGeneration && this.#snapshot.adjacentSession?.key === key &&
      this.workSubject() === subject && (this.#sessionRemovalRevisions.get(key) ?? 0) === removal && this.#chatConnectionGeneration === connection
    const changes = new AdjacentReadChanges()
    const readOwner = { key, changes, collectingFences: !this.#snapshot.sessions.has(key), lastBody: this.#snapshot.sessions.get(key), localChanged: false }
    this.#adjacentReadChanges = readOwner
    try {
      if (this.#releasedTranscripts.has(key) && !await this.restoreTranscript(runtime, id)) throw new Error('The saved conversation could not be restored.')
      const session = await this.transport.request('session/read', { runtime, sessionId: id })
      if (!current()) return
      if (session.runtime !== runtime || session.id !== id) throw new Error('The conversation returned a different identity.')
      const redirected = this.#rememberConversations([session])
      if (!current()) { await redirected; return }
      if (readOwner.collectingFences && changes.unseen) {
        const snapshot = await this.transport.request('session/cache-snapshot', { runtime, sessionId: id })
        if (!current() || this.#adjacentReadChanges !== readOwner) return
        const observed = changes.coverage
        const held = this.#snapshot.sessions.get(key)
        if (!snapshot || changes.coverageInvalid || readOwner.localChanged || held !== readOwner.lastBody || !observed || !this.#validTranscriptFence(snapshot.watermark) ||
            snapshot.watermark.epoch !== observed.epoch || snapshot.watermark.generation !== observed.generation ||
            snapshot.watermark.sequence < observed.sequence || snapshot.watermark.revision < observed.revision ||
            (snapshot.watermark.sequence === observed.sequence && snapshot.watermark.revision !== observed.revision) ||
            snapshot.session.runtime !== runtime || snapshot.session.id !== id || !snapshot.session.itemsLoaded || snapshot.session.partialHistory ||
            !/^[a-f0-9]{64}$/.test(snapshot.identity) ||
            transcriptFingerprint(canonicalTranscriptBody(snapshot.session.turns).canonical) !== snapshot.identity ||
            this.#transcriptPending.has(key) || this.#releasedTranscripts.has(key) || this.#transcriptOrphans.size > 0 || this.#releasedOrphans.length > 0) {
          throw new Error('The conversation changed without a covering snapshot. Retry to refresh it.')
        }
        // Not held yet, a name given since the read was heard by nothing here: the snapshot is the later of the two.
        const known = held ?? titledAs(session, snapshot.session.title == null ? { title: session.title ?? null, named: session.named } : snapshot.session)
        this.#setSession(preserveAdjacentLocal(changes.applyIndex(withListFactsOf(snapshot.session, known)), held), true)
        readOwner.collectingFences = false
      } else {
        this.#setAdjacentRead(session, changes)
        readOwner.collectingFences = false
      }
      this.#markedUnread.delete(String(key))
      void this.transport.request('session/opened', { runtime, sessionId: id }).catch(error => this.resultNotice('error', describe(error)))
      this.#patch({ adjacentSession: { key, subject, loading: false, error: null } })
    } catch (error) {
      if (!current()) return
      if (isFolderGone(error)) {
        const match = (entry: SessionSummary) => entry.runtime === runtime && entry.id === id
        const missing = this.#snapshot.sessions.get(key) ?? this.#snapshot.history.find(match) ?? this.#snapshot.historyIdentity.find(match)
        this.#retainMovedFolderSession(key, false)
        if (missing) this.#recordSessionFolder(missing, true, describe(error))
      }
      this.#patch({ adjacentSession: { key, subject, loading: false, error: `Could not read: ${describe(error)}` } })
    } finally { if (this.#adjacentReadChanges === readOwner) this.#adjacentReadChanges = null; operation() }
  }

  /** A read has no sequence fence: keep events observed after it began. */
  #setAdjacentRead(read: Session, changes: AdjacentReadChanges): void {
    const key = sessionKey(read.runtime, read.id), held = this.#snapshot.sessions.get(key)
    if (changes.unseen) throw new Error('The conversation changed without a complete event sequence. Retry to refresh it.')
    const indexed = changes.applyIndex(read)
    if (!held || !changes.observed) { this.#setSession(indexed); return }
    this.#setSession(reconcileAdjacentRead(held, indexed, changes), true)
  }

  #switchAttempts = new Map<SessionKey, { target: RuntimeId; id: string }>()

  /** Append-only host lineages can arrive out of order from different reads. */
  #rememberConversations(rows: readonly { readonly conversation?: ConversationLineage }[], openVisible = true): Promise<void> | undefined {
    let next: Map<SessionKey, ConversationLineage> | undefined
    const previous = this.#snapshot.conversationLineages
    const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0
    for (const row of rows) {
      const conversation = row?.conversation
      // An older host can answer an optional lookup without a usable lineage.
      // Leave native navigation and its original read failure intact.
      if (!conversation || !validId(conversation.conversationId) ||
          !Array.isArray(conversation.segments) || !conversation.segments.every(segment =>
            segment && validId(segment.runtime) && validId(segment.sessionId))) continue
      const root = conversation.segments[0]
      if (!root) continue
      const known = (next ?? previous).get(segmentKey(root))
      if (known && known.segments.length > conversation.segments.length) continue
      if (known && known.segments.length === conversation.segments.length) {
        // Only the active handoff can advance without appending a segment. Late index
        // or read replies must never turn an acknowledged delivery back into a pending one.
        const order = { ready: 1, unconfirmed: 2, sent: 3, skipped: 3, dismissed: 3 }
        const before = known.segments.at(-1)?.handoff?.state
        const after: typeof before = conversation.segments.at(-1)?.handoff?.state
        if (!after || before && order[before] >= order[after]) continue
      }
      next ??= new Map(previous)
      for (const segment of conversation.segments) next.set(segmentKey(segment), conversation)
    }
    if (!next) return
    const key = this.#snapshot.activeSessionKey
    const active = key && activeSegmentKey(next, key)
    const adjacent = this.#snapshot.adjacentSession
    this.#patch({ conversationLineages: next })
    this.#setWorkbench(this.#snapshot.workbench)
    if (active && active !== key && openVisible && !this.#snapshot.loadingSessions.has(active)) {
      const { runtime, id } = splitSessionKey(active)
      void this.openSession(id, { runtime, reveal: false, shown: true, preserveLayoutOnReadFailure: true })
    }
    if (adjacent) {
      // A changed main native key releases its old subject’s reader. Reacquire
      // it only when that subject is still the same logical conversation.
      const followedSubject = active && active !== key && adjacent.subject === `session:${key}` &&
        this.workSubject() === `session:${active}` && !this.#snapshot.adjacentSession
      const target = activeSegmentKey(next, adjacent.key)
      if (followedSubject || this.#snapshot.adjacentSession === adjacent && target !== adjacent.key) {
        const { runtime, id } = splitSessionKey(target)
        return this.openAdjacentSession(id, runtime)
      }
    }
  }

  async switchConversationAgent(key: SessionKey, targetRuntime: RuntimeId): Promise<void> {
    const subject = `switch-agent:${key}`
    const session = this.#snapshot.sessions.get(key)
    if (!session || session.runtime === targetRuntime || !canSwitchConversation(this.#snapshot, session)) return
    const previous = this.#switchAttempts.get(key)
    const attempt = previous?.target === targetRuntime ? previous : { target: targetRuntime, id: crypto.randomUUID() }
    this.#switchAttempts.set(key, attempt)
    this.#patch({ switchingConversations: new Set(this.#snapshot.switchingConversations).add(key) })
    try {
      const conversation = await this.transport.request('session/switchAgent', { ...address(key), targetRuntime, attemptId: attempt.id })
      this.#rememberConversations([{ conversation }], false)
      this.#switchAttempts.delete(key)
      // What an earlier try was refused for is no longer so.
      this.withdrawNotice(subject)
      const active = activeSegmentKey(this.#snapshot.conversationLineages, key)
      if (active !== key && this.#snapshot.activeSessionKey === active && !this.#snapshot.loadingSessions.has(active)) {
        const { runtime, id } = splitSessionKey(active)
        await this.openSession(id, { runtime, reveal: false, preserveLayoutOnReadFailure: true })
      }
    } catch (error) {
      const refusal = error as { code?: unknown; data?: { attemptId?: unknown; targetRuntime?: unknown; sessionId?: unknown } } | null
      if (typeof refusal?.code === 'string') this.#switchAttempts.delete(key)
      const data = refusal?.data
      if (refusal?.code === 'switchUnconfirmed' && typeof data?.attemptId === 'string') {
        const attemptId = data.attemptId
        this.resultNotice('warning', 'The switch is unconfirmed. Check the target agent’s chats before clearing this attempt.', {
          label: 'Clear attempt', run: () => void this.recoverAgentSwitch({ ...address(key), action: 'releaseAllocation', attemptId }),
        }, undefined, subject)
      } else if (refusal?.code === 'switchFailed' && data?.targetRuntime === targetRuntime && typeof data.sessionId === 'string') {
        const id = data.sessionId as SessionId
        this.resultNotice('error', describe(error), { label: 'Inspect chat', run: () => void this.openSession(id, { runtime: targetRuntime }) }, undefined, subject)
      } else this.resultNotice('error', describe(error), undefined, undefined, subject)
    } finally {
      const pending = new Set(this.#snapshot.switchingConversations)
      pending.delete(key)
      this.#patch({ switchingConversations: pending })
    }
  }

  /**
   * Opens a conversation: in the pane already showing it, else in the
   * conversation pane (`split` is honoured only when no pane converses, by
   * the layout's one-conversation rule). Reads first so the transcript
   * paints, then resumes so it can take turns.
   */
  async openSession(
    id: SessionId,
    options: {
      /**
       * Which agent holds it. Required, and deliberately never defaulted to
       * the active runtime: ACP agents number their sessions from one, so an
       * id on its own names a different conversation under each agent. Read
       * through the wrong one it is at best a refusal — Codex answers
       * `invalid thread id` to a `claude-code…` string — and at worst someone
       * else's transcript, opened silently under the right-looking title.
       */
      readonly runtime: RuntimeId
      readonly split?: Split['direction']
      /**
       * Which area to read it in. Absent means the main one, which is where a
       * click on a session row has always put it. `right` is how a second
       * transcript gets on screen beside the first — reading what another
       * harness is doing while you work with this one.
       */
      readonly area?: AreaId
      /** Read imported history without adding a sidebar summary before adoption. */
      readonly preview?: boolean
      /** A layout restore rather than a person's click. */
      readonly restoring?: boolean
      /**
       * On screen without being picked: a Team draws its members, Back returns
       * to a page. Like a restore and a preview, it leaves an archived
       * conversation in the archive until the person works in it.
       */
      readonly shown?: boolean
      /** Cwd returned by the host when this conversation's worktree was recreated. */
      readonly restoredCwd?: string
      /**
       * Whether opening it should also *go* to it. True unless said
       * otherwise, because opening a conversation is nearly always going to
       * one — the same exception `newSession` makes, for the same surface.
       *
       * A room draws a member's conversation in a column of its own, so the
       * pane already exists and revealing would replace the room around it.
       * What that column still needs is the half of this that is not
       * navigation: the read and the resume that put the conversation in the
       * snapshot at all. Without it the room's rail could list a member
       * nobody had opened this run — which it now does, deliberately — and
       * clicking it mounted a transcript with no session behind it.
       */
      readonly reveal?: boolean
      readonly preserveLayoutOnReadFailure?: boolean
      /**
       * A person going through conversations, who may be gone in a second. Its
       * agent is not started until they have stayed (`READ_DWELL_MS`) or reach
       * for the composer, unless there is work in it already. The transcript
       * is drawn at once either way.
       */
      readonly browsing?: boolean
      /** Runs on the selected pane after the host has resolved its active segment. */
      readonly onTranscriptReady?: (key: SessionKey) => void
    },
  ): Promise<boolean> {
    const { runtime } = options
    const key = sessionKey(runtime, id)
    const active = activeSegmentKey(this.#snapshot.conversationLineages, key)
    if (active !== key) {
      const next = splitSessionKey(active)
      return this.openSession(next.id, { ...options, runtime: next.runtime })
    }
    // This opening is the one that starts its agent now.
    this.#staying.get(key)?.('left')
    this.#leftUnopened.delete(key)
    const previous = this.#conversationWorkspaceSource?.navigation === this.#navigationEpoch
      ? this.#conversationWorkspaceSource
      : { path: this.#snapshot.workspace?.path ?? null, workbench: this.#snapshot.workbench }
    const removalRevision = this.#sessionRemovalRevisions.get(key) ?? 0
    const stillHeld = () => (this.#sessionRemovalRevisions.get(key) ?? 0) === removalRevision
    // Only a person's main-conversation navigation changes the workspace.
    // Reads for a room, history preview or layout restoration do not navigate.
    let navigation = options.reveal !== false && !options.restoring && (!options.area || options.area === 'main')
      ? ++this.#navigationEpoch : null
    const stillSelected = () => navigation !== null && navigation === this.#navigationEpoch && stillHeld()
    const openLatest = (): Promise<boolean> | null => {
      const current = activeSegmentKey(this.#snapshot.conversationLineages, key)
      if (current === key) return null
      const next = splitSessionKey(current)
      return this.openSession(next.id, { ...options, runtime: next.runtime,
        reveal: options.reveal !== false && (stillSelected() || options.area === 'right'),
        preserveLayoutOnReadFailure: true })
    }
    let folderProblem: unknown = null
    const followFolder = async (session: SessionSummary): Promise<void> => {
      if (!stillSelected()) return
      folderProblem = null
      const folder = sessionFolderRecord(this.#snapshot, session).folderBinding
      const currentFolder = workspaceFolderAt(this.#snapshot.workspace)
      const matches = folder ? currentFolder?.path === folder.path && (!folder.identity || sameWorkspaceFolderIdentity(currentFolder.identity, folder.identity))
        : this.#snapshot.workspace?.path === session.cwd
      if (!matches) {
        const selected = await this.#openWorkspace(folder?.path ?? session.cwd, stillSelected, key, previous,
          error => { folderProblem = error }, { expectedFolder: folder ?? undefined })
        if (selected !== null) {
          // Its own folder, asked for by what it was, is open: what was refused over it is done with.
          this.withdrawNotice(refusedNotice(key))
          navigation = selected
          if (stillSelected()) this.#conversationWorkspaceSource = null
          return
        }
        if (!stillSelected()) return
      }
      this.#showInPane(key, options.split, options.area)
      navigation = this.#navigationEpoch
      this.#conversationWorkspaceSource = matches
        ? null : { ...previous, navigation }
    }
    if (options.preview || options.restoring) this.#markPreview(key)
    // Reading the conversation a draft is carrying — the chip's own link —
    // is not abandoning the hand-off. It waits for the next empty draft.
    const carried = this.#snapshot.draftHandoff
    if (carried && carried.runtime === runtime && carried.sessionId === id) this.#parkedHandoff = carried
    if (options.reveal !== false) {
      this.#showInPane(key, options.split, options.area)
      if (navigation !== null) {
        navigation = this.#navigationEpoch
        this.#conversationWorkspaceSource = { ...previous, navigation }
        // Choosing a conversation is choosing to work in it. A docked
        // terminal clicked earlier would otherwise keep the keyboard, and the
        // conversation's approval would neither take the focus nor answer its
        // number keys: a 1 meant for the card went to the shell.
        this.focusView(null)
      }
    }
    // Choosing a conversation is what a floating sidebar is open for — the one
    // already on screen included, which moves nothing the rule in `#patch` sees.
    if (options.reveal !== false && !options.restoring) this.closeFloatingSidebar()
    const releaseTranscript = this.retainTranscript(runtime, id)
    this.#setLoading(key, true)
    let readSucceeded = false
    try {
      if (this.#releasedTranscripts.has(key) && !await this.restoreTranscript(runtime, id)) throw new Error('The saved conversation could not be restored')
      const shown = options.restoring || options.preview || options.shown
      const { keptArchived, ...session } = await this.#answerAbout(key, () => this.transport.request('session/read', { runtime, sessionId: id, ...(shown ? {} : { reopen: true as const }) }))
      if (!stillHeld()) return false
      this.#rememberConversations([session], false)
      const redirected = openLatest()
      if (redirected) return await redirected
      this.#setSession(session)
      readSucceeded = true
      if (options.reveal !== false || sessionVisible(this.#snapshot, key)) {
        this.#markedUnread.delete(String(key))
        void this.transport.request('session/opened', { runtime, sessionId: id }).catch(error => this.resultNotice('error', describe(error)))
      }
      if (!options.preview && !options.restoring && !keptArchived) this.#ensureHistorySummary(session)
      await followFolder(session)
      if (stillSelected()) options.onTranscriptReady?.(key)
      if (!stillHeld()) return false
      // A removed agent has no live handle to resume. Keep the desk's read
      // in this pane until the person adds the agent back.
      if (this.#runtimeAbsent(runtime)) return true
      // Its agent is asked for by `reachFor`, which takes it out of the archive first.
      if (keptArchived && !this.#reachedFor.has(key)) { this.#openToRead.add(key); return true }
      // Putting its folder back is for working in it.
      let reading = !this.#reachedFor.delete(key) && options.restoredCwd === undefined
      if (options.browsing && reading && !this.#hasWork(session)) {
        this.#setLoading(key, false)
        const stayed = await this.#stay(key)
        if (stayed === 'left') return stillHeld()
        reading = stayed !== 'reached'
        if (!stillHeld()) return false
      }
      const { folderGone, ...live } = await this.#answerAbout(key, () => this.transport.request('session/resume', { runtime, sessionId: id,
        ...(options.restoredCwd ? { options: { cwd: options.restoredCwd } } : {}), ...(reading ? { reading: true as const } : {}) }))
      if (!stillHeld()) return false
      if (reading) this.#openToRead.add(key)
      else this.#openToRead.delete(key)
      // A native resume may still carry the segment's original name.
      // Keep the projected root name from the read or a newer index update.
      const projected = this.#snapshot.conversationLineages.has(key) ? this.#snapshot.sessions.get(key) : null
      this.#setSession(projected ? titledAs({ ...live, preview: projected.preview }, projected) : live)
      // Recreating a removed worktree may instead reopen its main checkout.
      if (folderProblem || session.cwd !== live.cwd || (live.folderBinding !== undefined &&
          (live.folderBinding?.path !== session.folderBinding?.path || !sameWorkspaceFolderIdentity(live.folderBinding?.identity, session.folderBinding?.identity)))) {
        await followFolder(this.#snapshot.sessions.get(key) ?? live)
      }
      // Resume owns a missing-folder refusal and may recreate the checkout.
      // Only a successful resume with a still-unreadable workspace needs a toast.
      if (folderProblem && stillSelected()) this.#sayRefusedIn(key, describe(folderProblem))
      // A conversation that reopened is the only evidence its refusal — gone
      // folder or not — no longer holds.
      this.#lastResumeRefusal.delete(key)
      this.withdrawNotice(`unarchive:${key}`)
      this.withdrawNotice(heldConversationNotice(key))
      this.withdrawNotice(resumeNotice(key))
      this.#retainMovedFolderSession(key, folderGone === true)
      this.#recordSessionFolder(this.#snapshot.sessions.get(key) ?? live, folderGone)
    } catch (error) {
      if (!stillHeld()) return false
      if (!readSucceeded) {
        // A removed runtime can no longer serve its session. The lineage is
        // host-owned and remains addressable even through that former segment.
        const conversation = await this.transport.request('session/conversation', { runtime, sessionId: id }).catch(() => null)
        if (!stillHeld()) return false
        if (conversation) this.#rememberConversations([{ conversation }], false)
        const redirected = openLatest()
        if (redirected) return await redirected
      }
      // A conversation another writer holds is a special kind of failure: the
      // read above already succeeded, so the transcript is on screen and whole
      // — what is missing is only the ability to add to it. The pane keeps
      // what it painted, and the way forward is a copy, which the agent will
      // make even while the original is held.
      /* What the pane managed to paint. The read above usually succeeds even
         when the reopen cannot — the host serves its own stored transcript
         when the agent will not — but on a conversation this desk has never
         opened there is no host copy either, and then both halves fail. */
      const painted = this.#snapshot.sessions.get(key)
      const savedIdentity = painted ? null : (
        this.#snapshot.historyIdentity.find((row) => row.runtime === runtime && row.id === id) ??
        this.#snapshot.history.find((row) => row.runtime === runtime && row.id === id) ??
        null
      )
      const runtimeHealth = this.#snapshot.healthByRuntime[runtime] ??
        (runtime === this.#snapshot.activeRuntime ? this.#snapshot.health : null)
      const runtimeCannotRun = !this.#snapshot.runtimes.some((entry) => entry.id === runtime) ||
        isRuntimeNotRegistered(error) || runtimeHealth?.state === 'unavailable'
      const keptIdentity = Boolean(savedIdentity && runtimeCannotRun && !painted)
      if (savedIdentity && runtimeCannotRun && !painted) {
        // The index owns identity, not messages. Keep its title and folder in
        // the selected pane, but never promote its preview into a transcript.
        this.#setSession({
          ...savedIdentity,
          status: { type: 'idle' },
          turns: [],
          itemsLoaded: false,
        })
        await followFolder(savedIdentity)
      }
      /* The folder it ran in, whether or not its transcript arrived: the
         sidebar row carries the folder too, and where nothing was painted the
         row is the only place it is written down. */
      const missing = isFolderGone(error) ? painted ?? savedIdentity : null
      const goneFolder = missing ? sessionFolderRecord(this.#snapshot, missing) : null
      const firstForFolder = !goneFolder || !missingSessionFolder(goneFolder, this.#snapshot)
      this.#retainMovedFolderSession(key, false)
      if (goneFolder) this.#recordSessionFolder(goneFolder, true, describe(error))
      if (painted && this.#runtimeAbsent(runtime)) return readSucceeded
      if (!keptIdentity && !options.preserveLayoutOnReadFailure && (!painted || (options.restoring && !readSucceeded && !isHeldElsewhere(error) && !isFolderGone(error)))) {
        // The composer stays editable while reading. Save its live draft
        // before clearing the key, where the fresh composer can restore it.
        // A repeated refusal must not save the same draft a second time.
        const draft = !painted ? this.drafts.live(key) : null
        if (draft) {
          this.drafts.addRecoverable(UNSCOPED_RECOVERY_KEY, {
            text: draft.text,
            attachments: draft.attachments,
            reason: 'saved',
            detail: 'The conversation could not open. Restore your draft to the composer you choose.',
          })
          this.drafts.setLive(key, { text: '', attachments: [] })
        }
        // Without a transcript this is a draft, so its next message must
        // create a conversation rather than address the failed one. On a
        // restore, keep the existing cleanup when the read itself failed;
        // a refused resume cannot erase readable history. Match the key,
        // because a delayed refusal may arrive after the person moved on.
        const pane = panes(this.#snapshot.layout.root).find(
          (candidate) => sessionOf(candidate) === key,
        )
        if (pane) {
          this.#setLayout(showIn(this.#snapshot.layout, pane.id, emptyView()))
        } else {
          const docked = mountedViewsIn(this.#snapshot.workbench).find(
            (entry) => entry.mounted.view.kind === 'conversation' && entry.mounted.view.session === key,
          )
          if (docked) this.#setWorkbench(undockIn(this.#snapshot.workbench, docked.mounted.id))
        }
      }
      if (readSucceeded && painted?.itemsLoaded && !painted.partialHistory &&
          error instanceof Error && (error as { code?: unknown }).code === 'sessionContinuationAvailable') {
        this.#setSession({ ...painted, deskCopy: true, continueFromCopy: true })
      } else if ((painted && isRuntimeNotRegistered(error)) ||
          (readSucceeded && this.#snapshot.healthByRuntime[runtime]?.state === 'unavailable')) {
        // The transcript's continuation line owns this persistent refusal.
      } else if (keptIdentity) {
        // The selected pane carries the saved identity and an inline reason.
      } else if (isHeldElsewhere(error)) {
        const subject = heldConversationNotice(key), said = describe(error)
        const say = (onGone?: () => void): void => this.resultNotice('error', said,
          { label: 'Continue in a copy', run: this.#continueInCopy(key), ...(onGone ? { onGone } : {}) }, undefined, subject)
        this.#dropResultNotice(subject)
        this.#noticeWatches.delete(subject)
        // Said while its conversation is not on screen, it stays: there is nothing for it to keep to.
        if (!sessionVisible(this.#snapshot, key)) say()
        // Not said again while it is being opened: the answer says it, or it is no longer so.
        else this.#keepsTo(subject, () => sessionVisible(this.#snapshot, key), say, () => !this.#snapshot.loadingSessions.has(key))
      } else if (isArchivedByAgent(error)) {
        this.#dropResultNotice(`unarchive:${key}`)
        // Named, because the notice outlives the visit: “this conversation” would soon be a different one.
        const known = painted ?? this.#snapshot.sessions.get(key) ?? savedIdentity
        const title = sessionLabel(known ?? {}, '')
        this.resultNotice('error', title ? describe(error).replace(/^This conversation\b/, () => `“${shortLabel(title, 60)}”`) : describe(error), {
          label: 'Unarchive',
          run: () => void this.unarchiveSession(id, runtime).then(back => back ? this.openSession(id, { ...options, runtime }) : false),
        }, undefined, `unarchive:${key}`)
      } else if (isFolderGone(error) && painted) {
        /* A state, not an occurrence — so it is drawn and nothing is
           announced. The conversation is on screen and whole; what is gone is
           the folder it ran in, and with it the ability to add to it. The pane
           says so where the composer would be and the row wears a mark, both
           keyed on the folder: a deleted worktree takes every conversation
           that ran in it, and the three members of one review room used to
           arrive as three identical toasts. Kept on a layout restore for the
           reason the held-elsewhere case is — the transcript is right there,
           and emptying the pane would throw away the only copy left of it. */
      } else if (!options.restoring && (!isFolderGone(error) || firstForFolder)) {
        /* Nothing was painted, so there is no pane to carry the state and no
           transcript to call read-only — the news has nowhere else to go. Said
           once for the **folder** rather than once per conversation, which is
           the whole of the original complaint: one deleted worktree, three
           members, three identical toasts. */
        const text = describe(error)
        // An automatic retry — a room's rail opening a Seat's conversation
        // nobody clicked (`reveal: false`) — says a refusal once per
        // conversation for as long as it keeps failing the same way, cleared
        // above the moment it reopens: polling a conversation the agent does
        // not list yet stacked this sentence once per poll otherwise. A
        // person's own open always gets an answer: the same sentence still on
        // screen is refreshed rather than dropped, and one they dismissed is
        // said again, because an empty pane that says nothing reads as a hang.
        const automatic = options.reveal === false
        if (!automatic || this.#lastResumeRefusal.get(key) !== text) {
          this.#lastResumeRefusal.set(key, text)
          this.#backgroundNotice('error', text, { refresh: !automatic, subject: resumeNotice(key) })
          if (!automatic) this.#leavesWithPage(resumeNotice(key), key)
        }
      }
    } finally {
      this.#setLoading(key, false)
      this.#reachedFor.delete(key)
      releaseTranscript()
    }
    return readSucceeded
  }

  #dropResultNotice(subject: string): void {
    const notices = this.#snapshot.notices.filter(notice => notice.subject !== subject)
    if (notices.length !== this.#snapshot.notices.length) this.#patch({ notices })
  }

  /** Conversations whose agent was started only because they are on screen. */
  readonly #openToRead = new Set<SessionKey>()
  /** Conversations the person reached for before they were open. */
  readonly #reachedFor = new Set<SessionKey>()
  /** Conversations on screen whose agent waits for the person to stay. */
  readonly #staying = new Map<SessionKey, (how: 'stayed' | 'reached' | 'left') => void>()
  /** Conversations left before that, whose agent is still to be started if they come back on screen. */
  readonly #leftUnopened = new Set<SessionKey>()

  /** Work the window has to be attached to at once: a turn, a question, a job, a waiting message. */
  #hasWork(session: Session): boolean {
    const key = sessionKey(session.runtime, session.id)
    return isStoppable(session) || this.#snapshot.approvals.some((entry) => entry.key === key) || this.#snapshot.queues.has(key) ||
      (this.#snapshot.tasks.get(key) ?? []).some((task) => task.state === 'running')
  }

  #stay(key: SessionKey): Promise<'stayed' | 'reached' | 'left'> {
    return new Promise((resolve) => {
      const done = (how: 'stayed' | 'reached' | 'left'): void => {
        clearTimeout(timer)
        if (this.#staying.get(key) === done) this.#staying.delete(key)
        resolve(how)
      }
      const timer = setTimeout(() => {
        if (sessionVisible(this.#snapshot, key)) { done('stayed'); return }
        this.#leftUnopened.add(key)
        done('left')
      }, READ_DWELL_MS)
      this.#staying.set(key, done)
    })
  }

  /** Work began in a conversation nobody had stayed in, or one left before it opened is back on screen. */
  #settleUnopened(): void {
    for (const [key, done] of [...this.#staying]) {
      const session = this.#snapshot.sessions.get(key)
      if (session && this.#hasWork(session)) done('stayed')
    }
    for (const key of [...this.#leftUnopened]) {
      if (!this.#snapshot.sessions.has(key)) { this.#leftUnopened.delete(key); continue }
      if (!sessionVisible(this.#snapshot, key) || this.#snapshot.loadingSessions.has(key)) continue
      this.#leftUnopened.delete(key)
      const { runtime, id } = splitSessionKey(key)
      queueMicrotask(() => void this.openSession(id, { runtime, reveal: false, preserveLayoutOnReadFailure: true, browsing: true }))
    }
  }

  /**
   * The person is about to work in a conversation: they pressed something in
   * its composer or typed there. Its agent is started now if it is still
   * waiting for them to stay, and is no longer let go as one that was only
   * read. Asked of a conversation already in use, it does nothing.
   */
  reachFor(key: SessionKey): void {
    const staying = this.#staying.get(key)
    if (staying) { staying('reached'); return }
    if (this.#snapshot.loadingSessions.has(key)) { this.#reachedFor.add(key); return }
    const unopened = this.#leftUnopened.delete(key)
    if (!this.#openToRead.delete(key) && !unopened) return
    const { runtime, id } = splitSessionKey(key)
    if (this.#runtimeAbsent(runtime)) return
    const removal = this.#sessionRemovalRevisions.get(key) ?? 0
    // A refusal is told by what the person does next, which needs it too.
    void this.#answerAbout(key, () => this.transport.request('session/resume', { runtime, sessionId: id })).then(({ folderGone: _gone, ...live }) => {
      const held = this.#snapshot.sessions.get(key)
      if (!held || (this.#sessionRemovalRevisions.get(key) ?? 0) !== removal) return
      this.#setSession(titledAs({ ...live, preview: held.preview }, held))
    }).catch(() => {})
  }

  /**
   * Starts a conversation in the workspace, or in a fresh worktree of it when
   * `worktree` names one. A worktree session runs on its own branch in its
   * own checkout, so it can edit alongside another without either seeing the
   * other's half-finished work.
   */
  async newSession(
    options: {
      /** Null asks the host for a fresh chat folder instead of the open workspace. */
      readonly cwd?: string | null
      readonly testCommit?: string
      readonly worktree?: string
      /** The branch the worktree starts from. HEAD when absent. */
      readonly base?: string
      readonly fromDefault?: boolean
      /** Independent tasks started from another conversation still need their own checkout. */
      readonly isolated?: boolean
      readonly onCheckout?: (checkout: Worktree) => void | Promise<void>
      /** Return true when the caller presents this refusal. */
      readonly onFailure?: (message: string, error?: unknown) => boolean
      readonly split?: Split['direction']
      /** Start on this runtime instead of the active one. */
      readonly runtime?: RuntimeId
      readonly routeId?: string | null
      /** Which area to read it in; the main one when absent. */
      readonly area?: AreaId
      /**
       * Whether the new conversation takes the screen. True unless said
       * otherwise, because starting one is nearly always going to it.
       *
       * The exception is staffing a room: main is a slot, so revealing the
       * session replaced the very room the person was adding a member *to* —
       * they pressed "Add to room" and were put somewhere else, looking at an
       * empty draft, with no sign the member had joined.
       */
      readonly reveal?: boolean
      /**
       * The Approvals value the composer showed when the person sent, for
       * the agent it showed it for. Only a start from the composer carries
       * one; every other start begins where the agent's own defaults do.
       */
      readonly approvals?: { readonly runtime: RuntimeId; readonly value: HostApprovals }
      /**
       * The permission levels the composer showed as carried from the
       * project's last conversation (`lib/carried-levels`), for the agent it
       * showed them for. Only a start from the composer carries them.
       */
      readonly carried?: { readonly runtime: RuntimeId; readonly values: Readonly<Record<string, string>> }
      /** What the draft's controls said when this was sent. The start is refused rather than made on anything else. */
      readonly values?: Readonly<Record<string, OptionValue>>
      /** The first message this start is for, which holds the page it was sent from. */
      readonly start?: FirstStart
      /** The saved message this start is for. */
      readonly saved?: string
      /**
       * The draft this start was sent from: its pane, its id there, and its
       * first message. The conversation opens in that pane while the pane
       * still holds that draft. When a fresh draft has been shown there since,
       * it lands in the sidebar instead, with a notice that offers to open it,
       * and the pane keeps the new draft and whatever is typed in it.
       */
      readonly draft?: { readonly pane: string; readonly id: number; readonly text: string; readonly key: SessionKey }
    } = {},
  ): Promise<SessionKey | null> {
    const navigation = options.start?.page.navigation ?? this.#navigationEpoch
    const start = options.start
    // Every wait below is a step of the start, where there is one: after Stop nothing further down runs.
    const step: FirstStart['step'] = start ? (work, made) => start.step(work, made) : (work) => work()
    // The desk writes down with the message what each request made for it.
    const message = options.saved ?? start?.record?.id, named = message ? { start: message } : {}
    const candidate = (options.draft && findPane(this.#snapshot.layout, options.draft.pane)) || focusedPane(this.#snapshot.layout)
    const draftPane = options.reveal !== false && options.split === undefined && (!options.area || options.area === 'main')
      && candidate.view.kind === 'conversation' && candidate.view.session === null ? candidate : null
    const draftSubject = draftPane ? `draft:${draftPane.id}` : null
    const runtime = options.runtime ?? this.#snapshot.activeRuntime
    const expectedFolder = workspaceFolderAt(start ? start.page.place.workspace : this.#snapshot.workspace, options.cwd)
    const workspace = options.cwd === null ? undefined : expectedFolder?.path ?? options.cwd ?? this.#snapshot.workspace?.path
    /* A folder this app has proof is gone is never where a session starts.
       Without this, the open folder being the deleted one turned every way
       out of it — the copy a folder-gone conversation offers included — back
       into the same refused `session/create`. */
    if (!runtime || (workspace && this.#snapshot.foldersGone.has(workspace)) || (options.worktree !== undefined && !workspace)) {
      const message = runtime && workspace && this.#snapshot.foldersGone.has(workspace) && options.onFailure
        ? 'The folder this chat would start in is no longer there. Choose another place for it.' : 'Choose a project folder before starting a session.'
      if (!options.onFailure?.(message)) this.resultNotice('warning', message)
      return null
    }
    // Whose worktree this start makes, or uses up: the message's, never the box's, which may hold another draft by now.
    const owner = start ? savedOwner(start.id) : options.saved ? savedOwner(options.saved) : undefined
    try {
      let cwd = workspace
      let worktree = options.worktree, fromDefault = options.fromDefault
      if (options.isolated && worktree === undefined && workspace) {
        const status = await step(() => this.transport.request('git/status', { root: workspace }))
        if (status?.headSha) {
          worktree = `session-${crypto.randomUUID()}`
          fromDefault = true
        }
      }
      if (worktree !== undefined && workspace) {
        const attemptedPlace = this.#snapshot.draftPlace
        // A worktree Run setup is making for this draft is the one to start
        // in: asking for the name again would cut a second one beside it. It
        // is the setup's, so a stopped start does not take it away.
        const setupMakes = start?.page.checkout
        this.#updateDraftStart(start, { stage: 'worktree' })
        const created = await step(setupMakes ?? (() => this.transport.request('worktree/create', {
          root: workspace,
          ...(expectedFolder ? { expectedFolder } : {}),
          name: worktree!,
          ...(options.base ? { base: options.base } : {}),
          ...(fromDefault ? { fromDefault: true } : {}),
          ...named,
        })), setupMakes ? undefined : (tree) => ({ worktree: tree.path })).catch((error: unknown) => {
          // Failed allocation made no usable checkout. Restore only this
          // automatic choice; a newer or explicitly armed place belongs to
          // the person. Successful allocations still survive runtime refusal.
          // Stop on a start that was waiting for a setup's worktree ends the
          // wait only: that place is still being made, and is the setup's.
          if (!(setupMakes && error instanceof StartStopped) &&
            options.reveal !== false && attemptedPlace?.kind === 'worktree' && attemptedPlace.fromDefault &&
            (attemptedPlace.root === workspace || attemptedPlace.root === options.cwd) && attemptedPlace.name === worktree &&
            this.#snapshot.draftPlace === attemptedPlace) this.#patch({ draftPlace: null })
          throw error
        })
        cwd = created.path
        // Kept for the draft until a chat is in it: a retry, or a return to the draft, starts here.
        if (owner && !setupMakes && runtime && created.branch && created.head) {
          this.#keepDraftTree(owner, { path: created.path, branch: created.branch, head: created.head,
            box: options.draft?.key ?? this.#draftTrees.get(owner)?.box ?? (owner as SessionKey), root: options.cwd ?? workspace, name: worktree, runtime,
            ...(options.base ? { base: options.base } : {}), ...(fromDefault ? { fromDefault: true } : {}) })
          // Stop takes away what this start made, so the draft is not left pointing at it.
          start?.onStop(() => { if (this.#draftTrees.get(owner)?.path === created.path) this.#setDraftTree(owner, null) })
        }
        if (options.onCheckout) await step(async () => options.onCheckout!(created))
        void this.loadWorktrees()
        // The worktree exists now. When it is the draft's armed place, the
        // draft points at it: an agent that fails to start leaves the draft as
        // it was, and a retry must start in this worktree, not cut a second
        // one beside it. A race cuts its own worktrees and touches no draft.
        const place = this.#snapshot.draftPlace
        if (options.reveal !== false && place === attemptedPlace && (place?.kind === 'existing' && place.made ||
          place?.kind === 'worktree' && (place.root === workspace || place.root === options.cwd) && place.name === worktree)) {
          const made: DraftPlace = { kind: 'existing', path: created.path, branch: created.branch,
            ...(owner && this.#draftTrees.get(owner)?.path === created.path ? { made: true as const } : {}) }
          if (start) start.put = made
          this.#patch({ draftPlace: made })
        }
      }
      // The picks that ride along belong to the runtime the session starts
      // on. The snapshot's draftValues follow the *active* runtime, and a
      // session started elsewhere — a race, a hand-off — must not inherit
      // another agent's model: the target refuses the value and the session
      // never opens.
      // Validate saved picks at the creation boundary: declarations may have
      // changed since the draft last read them.
      this.#updateDraftStart(start, { stage: 'agent' })
      const values = await step(() => this.#newSessionValues(runtime, cwd ?? null, options.approvals?.runtime === runtime ? options.approvals.value : null,
        options.carried?.runtime === runtime ? options.carried.values : null, options.values, start?.page.options))
      const routeId = options.routeId === undefined ? this.#snapshot.draftRouteId : options.routeId
      const session = await step(() => this.transport.request('session/create', {
        runtime,
        ...(options.testCommit ? { mode: 'test', commit: options.testCommit } : {}),
        ...(expectedFolder && cwd === expectedFolder.path ? { expectedFolder } : {}),
        ...named,
        options: {
          ...(cwd ? { cwd } : {}),
          ...(Object.keys(values).length > 0 ? { options: values } : {}),
          ...(routeId ? { routeId } : {}),
        } as never,
      }), ({ id }) => ({ chat: { runtime, sessionId: id } }))
      if (!cwd && !this.#chatRootsVersion) this.#patch({ chatsFolderRoots: [...new Set([...this.#snapshot.chatsFolderRoots, session.cwd])] })
      const key = sessionKey(runtime, session.id)
      this.#updateDraftStart(start, { session: key })
      this.#setSession(session)
      start?.note({ session: key, delivery: 'ready' })
      // A fresh draft shown in the pane since the send means the person
      // moved on — read again after every wait below, because the window's
      // move to the conversation's folder takes time too.
      const left = (): boolean => options.draft !== undefined && draftIdOf(this.#snapshot, options.draft.pane) !== options.draft.id
      // The person moved on before it was ready. Say where it went, quietly,
      // rather than letting the first message seem to vanish.
      const sayStarted = (): void => {
        const named = sessionLabel({ ...session, preview: options.draft!.text }, '')
        const label = named.length > 48 ? `${named.slice(0, 47)}…` : named
        // A conversation that already failed did not start in any sense the
        // person cares about: say that instead, and keep the words for a
        // failure that arrives after this toast (`#sayStartFailed`).
        const failed = this.#snapshot.sessions.get(key)?.status.type === 'error'
        this.#announcedStarts.set(key, label)
        if (failed) { this.#sayStartFailed(key); return }
        this.resultNotice('info', label ? `“${label}” started` : 'Your conversation started',
          { label: 'Open', run: () => void this.openSession(session.id, { runtime }) }, undefined, `started:${key}`)
      }
      const wanted = options.reveal !== false
      let said = false
      const sayOnce = (): void => {
        if (said || !options.draft) return
        said = true
        sayStarted()
      }
      let reveal = wanted && !left()
      if (left()) sayOnce()
      // A conversation's view state is saved under its own folder, the one a
      // later open of it restores. One started in a worktree, or in a folder
      // the host chose, moves the window there now with the draft's tools, so
      // a page opened beside it is still there after a switch away (#2328).
      if (reveal && session.cwd !== this.#snapshot.workspace?.path && !workspaceFolderAt(this.#snapshot.workspace, session.cwd)) {
        // Adopt the host's folder without replacing the draft and its tools.
        // A newer navigation owns the screen and the host's workspace scope.
        // A folder that will not open leaves a chosen folder's conversation
        // shown where it started, as it always was; only a host-chosen one
        // waits for its folder.
        // New session pressed during the move keeps its draft and its folder.
        start?.onStop(this.#wayBackFrom(session.cwd))
        if (navigation === this.#navigationEpoch) this.#updateDraftStart(start, { stage: 'workspace' })
        const selected = navigation === this.#navigationEpoch
          ? await step(() => this.#openWorkspace(session.cwd, () => navigation === this.#navigationEpoch && !left() && !start?.stopped,
            undefined, undefined, cwd ? () => {} : undefined, { preserveLayout: draftPane !== null }))
          : null
        reveal = selected !== null ? selected === this.#navigationEpoch : Boolean(cwd)
        if (left()) {
          reveal = false
          sayOnce()
        }
      }
      // A first send that was meant to take the screen and did not — a newer
      // navigation took it while the window moved to the conversation's
      // folder — still says where it went. Without this the person stayed on
      // the draft with nothing on screen to say the message had started. Only
      // that case: a folder that would not open is said by its own refusal.
      if (wanted && !reveal && navigation !== this.#navigationEpoch) sayOnce()
      if (reveal) {
        if (options.draft && draftPane) {
          const current = findPane(this.#snapshot.layout, draftPane.id)
          // The follow-up was typed into the draft this session is replacing.
          // Move it before the conversation's composer reads its draft.
          if (current?.view.kind === 'conversation' && current.view.session === null && !left()) {
            this.drafts.moveLive(options.draft.key, key)
          }
        }
        this.#showInPane(key, options.split, options.area, draftPane?.id)
        const promoted = focusedPane(this.#snapshot.layout)
        if (draftSubject && promoted.id === draftPane?.id && promoted.view.kind === 'conversation' && promoted.view.session === key) {
          const before = this.#snapshot.workbench
          const promotedSubject = `session:${key}`
          // Only this confirmed draft-to-session transition may change a
          // pending shell's owner. Ordinary navigation keeps its captured work.
          for (const origin of this.#terminalOpeningOrigins) {
            if (origin.subject === draftSubject && origin.pane?.id === draftPane.id && origin.pane.view === draftPane.view) {
              origin.subject = promotedSubject
              origin.pane = promoted
              if (origin.door && this.#terminalDoorsOpening.get(draftSubject) === origin.door) {
                this.#terminalDoorsOpening.delete(draftSubject)
                this.#terminalDoorsOpening.set(promotedSubject, origin.door)
              }
            }
          }
          const { [draftSubject]: intent, ...frameTools } = before.frameTools
          const { [draftSubject]: scope, ...frameSubjects } = before.frameSubjects
          if (intent || scope) {
            const subject = `session:${key}`
            const pane = focusedPane(before.main)
            this.#setWorkbench(isolateSessionBrowserProfiles({ ...before,
              frameTools: intent ? { ...frameTools, [subject]: intent } : frameTools,
              frameSubjects: { ...frameSubjects, [subject]: { paneId: pane.id, view: pane.view } },
              toolOwners: Object.fromEntries(Object.entries(before.toolOwners).map(([id, owner]) => [id, owner === draftSubject ? subject : owner])),
            }))
          }
        }
      }
      this.#ensureHistorySummary(session)
      this.#draftSent(owner, [cwd, session.cwd])
      return key
    } catch (error) {
      if (error instanceof StartStopped) return null
      const message = describe(error)
      if (!options.onFailure?.(message, error)) this.resultNotice('error', message)
      return null
    }
  }

  #updateDraftStart(start: FirstStart | undefined, patch: Partial<DraftStart>): void {
    if (!start || this.#starts.get(start.page.id) !== start || start.stopped) return
    const sent = this.#snapshot.draftsStarting.get(start.page.id)
    if (sent) this.#patch({ draftsStarting: new Map(this.#snapshot.draftsStarting).set(start.page.id, { ...sent, ...patch }) })
  }

  /** What a stopped start made goes again, unless somebody has used it since: the host judges that, and says what it kept. */
  async #takeStartBack(made: StartMade): Promise<void> {
    try {
      const { chatGone, kept } = await this.transport.request('session/startRecovery/takeBack', made)
      if (made.chat && chatGone) this.#dropRemoved(sessionKey(made.chat.runtime, made.chat.sessionId), false)
      if (kept) this.resultNotice('warning', homeRelativeText(kept, this.#snapshot.home))
      if (made.worktree) await this.loadWorktrees()
    } catch (error) {
      this.resultNotice('warning', `What the stopped start made could not be taken away and is still ${made.worktree ? `at ${homeRelativeText(made.worktree, this.#snapshot.home)}` : 'in the sidebar'}: ${describe(error)}`)
    }
  }

  /** The step a start was stopped in has no answer yet, or its answer was lost: what may be left is named rather than forgotten. */
  #sayStopUnanswered({ worktree }: StartMade, lost: boolean): void {
    const where = worktree && homeRelativeText(worktree, this.#snapshot.home)
    const start = lost ? 'The connection was lost before the start you stopped answered' : 'The start you stopped has not answered yet'
    this.resultNotice('warning', where ? `${start}, so the worktree it made is still at ${where}.`
      : lost ? `${start}. If it made a chat or a worktree, it is in the sidebar or in History › Worktrees.` : `${start}. What it still makes is taken away when it does.`)
  }

  /** Undoes the window's move to a new chat's folder, with the panes and tools as they stood before it. */
  #wayBackFrom(folder: string): () => void {
    const { workspace, workbench, layout, draftIds, detailsTab } = this.#snapshot
    const layouts = this.#layouts, cleared = this.#folderCleared
    return () => {
      const now = this.#snapshot.workspace
      if (now === workspace || (now?.path !== folder && now?.realPath !== folder)) return
      this.#layouts = layouts
      this.#persistLayouts()
      this.#folderCleared = cleared
      // The host was told of the move, and is told of the folder again once that is through.
      this.#workspaceReconcileNeeded = true
      this.#patch({ workspace, workbench, layout, draftIds, detailsTab })
      void this.loadWorktrees()
      void this.loadDraftOptions()
    }
  }

  /**
   * Opens New Team on Side by side with the typed task — dialog state only.
   * `RaceStart` delegates to the ordinary form and its source-bound preview;
   * starting creates one Team through the same `flow/start-goal` path.
   */
  async raceAgents(text: string, draft?: string): Promise<void> {
    this.#patch({ raceStart: { task: text, ...(draft ? { draft } : {}) } })
  }

  /**
   * Closes `/race`'s dialog. A cancel gives the composer back the draft that ran the command, the command and
   * its task as typed: the composer had already cleared it, so cancelling left an empty box (UX round 12-15).
   * A task changed in the dialog is the newer words: `words` goes back in the command's place.
   */
  closeRaceStart(cancelled = false, words?: string): void {
    const draft = cancelled ? this.#snapshot.raceStart?.draft : undefined
    this.#patch({ raceStart: null })
    if (!draft) return
    // To the conversation in front now: a box still drawn for the one just left must not take it.
    const view = focusedPane(this.#snapshot.layout).view
    void handOverToComposer({ text: words ?? draft, ...(view.kind === 'conversation' ? { sessionKey: view.session } : {}) })
  }

  /**
   * Carry a conversation to another agent. No vendor can adopt
   * another's thread, so what travels is the hand-off packet — goal, state,
   * files changed, open plan, commit. It rides as a chip on a fresh draft in
   * the target agent: the chip is the lineage, the textarea stays free for
   * the instruction, and the packet is built when the draft is sent.
   */
  async handOff(
    target: RuntimeId,
    carry: Carry = 'summary',
    key = this.#snapshot.activeSessionKey,
    /**
     * Where the draft starts, when that is not where the source ran — a
     * worktree brought back to the main checkout hands its conversation to
     * the folder the work now lives in, because the one it ran in is gone.
     *
     * `null` is a third answer, and a different one from leaving this out:
     * carry everything except the folder. A conversation whose folder has
     * been deleted has no folder worth naming, and the source's is the one
     * place its copy must not start — see `openCopyElsewhere`.
     */
    options: { readonly cwd?: string | null } = {},
  ): Promise<void> {
    if (!key) {
      // Nothing open to carry — the usage banner offers this over an empty
      // pane and labels it "Switch to …". Doing nothing made it a dead button.
      this.#parkedHandoff = null
      await this.selectRuntime(target)
      return
    }
    const { runtime, id } = splitSessionKey(key)
    const agentName = this.#snapshot.runtimes.find((entry) => entry.id === runtime)?.presentation.name ?? runtime
    const summary = this.#snapshot.history.find((entry) => entry.runtime === runtime && entry.id === id)
    const open = this.#snapshot.sessions.get(key)
    // Some agents never title a conversation; its first ask names it then.
    const firstAsk = open?.turns
      .flatMap((turn) => turn.items)
      .filter((item): item is Extract<AgentItem, { type: 'userMessage' }> => item.type === 'userMessage')
      // By the rule every adapter's preview follows (review of #231).
      .map((item) => namingOpeningOf(item.content))
      .find((text) => text.length > 0)
    const title = shortLabel(indexedSessionLabel(summary ?? {}, { ...open, preview: firstAsk }), 120)
    this.#parkedHandoff = null
    // Carrying one conversation over is not choosing a new default agent:
    // the owner's call (12-12) is that a hand-off moves this chat only.
    await this.selectRuntime(target, { save: false })
    // The switch leaves the conversation on screen — it is a preference, not
    // a navigation — and the chip needs an empty pane on the target to land
    // on, so the draft is opened here, by the one verb that means it — unless
    // the main area already shows one. Keyed on the draft, not on the focus: a
    // restored layout can put a room in the middle, and a docked conversation
    // can hold the focus.
    const drafted = panes(this.#snapshot.layout.root).some(
      (pane) => pane.view.kind === 'conversation' && !sessionOf(pane),
    )
    // Opened on the target, not by `newDraft`, which starts on the default.
    if (!drafted) this.#openDraft()
    this.#parkedHandoff = null
    const cwd = options.cwd !== undefined ? options.cwd : (open?.cwd ?? null)
    if (cwd && isChatFolder(cwd, this.#snapshot.chatsFolderRoots)) this.#setNoDraftFolder()
    this.#patch({
      draftHandoff: {
        runtime,
        sessionId: id as SessionId,
        carry,
        agentName,
        title,
        /* Absent means the source's folder, which is right for an ordinary
           hand-off: the packet names that folder as ground truth. Explicit
           `null` means no folder at all, and is not the same instruction —
           `??` folded the two together, so the one caller with a folder to
           drop could not drop it. */
        cwd,
      },
    })
  }

  clearDraftHandoff(): void {
    this.#parkedHandoff = null
    this.#patch({ draftHandoff: null })
  }

  /**
   * The hand-off set aside while its own source conversation is read.
   *
   * The chip offers to open the original, and opening a conversation is what
   * ends a draft — so without this, one click on "read what I am carrying"
   * threw the hand-off away and left the instruction typed under the *source*
   * agent, one Enter from going to the very agent being left.
   */
  #parkedHandoff: DraftHandoff | null = null
  /** Which prompt link is the newest: an older one still in flight stops where it is. */
  #promptLinkGeneration = 0

  /**
   * The last reopen refusal toasted for a conversation that is not a gone
   * folder — a Seat's own conversation, say, that the agent does not list yet.
   *
   * A gone folder gets a durable fact keyed on the folder (`foldersGone`),
   * which is what stops the identical-toast pile-up for it. This refusal has
   * nowhere as stable to live — the folder is fine, only the agent's word
   * about this one conversation is stale — so an automatic retry is deduped
   * here instead (a person's own open never is): one toast per distinct
   * message per conversation, cleared the moment that
   * conversation actually reopens, so a later, genuinely new failure still
   * gets its own. Without this, a room's rail retrying a Seat's still-loading
   * conversation stacked the same sentence once per retry (measured: three
   * identical toasts for one Antigravity Seat still inside its first turn).
   */
  #lastResumeRefusal = new Map<SessionKey, string>()

  /** The packet a hand-off chip becomes when the draft is sent. */
  async handoffPacket(handoff: DraftHandoff): Promise<string | null> {
    // What this window watched arrive. An ACP agent restarted by a catalogue
    // refresh no longer holds an idle session, and an agent that keeps no
    // store cannot serve one at all — but the conversation is still on
    // screen, and a packet built from nothing while the user looks at the
    // whole transcript is the worst answer available.
    const held = this.#snapshot.sessions.get(sessionKey(handoff.runtime, handoff.sessionId)) ?? null
    let read: Session | null = null
    try {
      read = await this.#readOwnedTranscript(handoff.runtime, handoff.sessionId)
    } catch (error) {
      if (!held) {
        this.resultNotice('warning', describe(error))
        return null
      }
    }
    const items = (session: Session | null): number =>
      session ? session.turns.reduce((total, turn) => total + turn.items.length, 0) : -1
    const session = items(held) > items(read) ? held : read
    if (!session) return null
    const edits = this.#snapshot.planEdits[sessionKey(handoff.runtime, handoff.sessionId)]
    return buildHandoff(
      { agentName: handoff.agentName, session, ...(edits ? { planEdits: edits } : {}) },
      handoff.carry,
    )
  }

  /**
   * A fresh conversation with `runtime`, in the open project, carrying
   * nothing from the one in front — the plain "talk to another agent" that a
   * hand-off is not. It is a draft, as ⌘N is: the agent's thread begins with
   * the first message.
   */
  async newChatWith(runtime: RuntimeId): Promise<void> {
    this.newProjectDraft()
    // Already the draft's agent: a pick for this chat alone, so the default stays, and it is asked if nothing has been.
    await this.selectRuntime(runtime, this.#snapshot.activeRuntime === runtime ? { thisChat: true } : {})
  }

  /** The conversation menu's entry; same hand-off, summary carried. */
  async continueElsewhere(target: RuntimeId, key = this.#snapshot.activeSessionKey): Promise<void> {
    await this.handOff(target, 'summary', key)
  }

  /**
   * Opens an empty pane for the next conversation instead of creating one:
   * the runtime's thread comes into being on the first message, so an
   * abandoned "new session" leaves nothing behind in the backend's history.
   */
  newDraft(options: OpenDraftOptions = {}): void {
    // A new chat starts on the saved default: a hand-off holds its agent for
    // its own chat only (the owner's call, 12-12). The hand-off set aside to
    // read its source is that chat's draft coming back, so it keeps its agent.
    // An agent picked for the last draft alone was for that chat too (#2421).
    if (!this.#parkedHandoff) this.#returnToDefault()
    this.#openDraft(options)
  }

  /**
   * Makes an agent the default for new chats — Settings, the Agents page and
   * the seat menu. Without a hand-off this is `selectRuntime`. While one holds
   * another agent in use, only the default moves: the hand-off's draft or
   * conversation in front stays on its agent, and the next new chat starts on
   * the new default.
   */
  async chooseDefaultRuntime(runtime: RuntimeId): Promise<void> {
    const active = this.#snapshot.activeRuntime, saved = this.#snapshot.defaultRuntime
    if (!active || !saved || active === saved || runtime === active) return this.selectRuntime(runtime)
    if (runtime === saved) {
      if (this.#removedDefault) {
        this.#removedDefault = null
        await this.#writePreference({ activeRuntime: runtime }, 'The runtime you picked')
      }
      // Choosing a crashed default again is still the restart its health asks for.
      const health = this.#snapshot.healthByRuntime[runtime]
      if (health?.state === 'unavailable' && health.reason === 'crashed') await this.refreshCatalog(runtime)
      return
    }
    this.#runtimePicked = true
    this.#removedDefault = null
    this.#patch({ defaultRuntime: runtime })
    await this.#writePreference({ activeRuntime: runtime }, 'The runtime you picked')
  }

  #openDraft(options: OpenDraftOptions = {}): void {
    const place = this.#parkedHandoff?.cwd ?? this.#snapshot.workspace?.path
    const startsInChats = Boolean(place && isChatFolder(place, this.#snapshot.chatsFolderRoots))
    if (startsInChats) this.#setNoDraftFolder()
    const navigation = this.#snapshot.workbench.navigation
    const layout = this.#snapshot.layout
    if (options.split) {
      this.#setLayout(splitIn(layout, layout.focused, options.split, emptyView()))
    } else {
      // Replace a conversation, never a tool: "new session" over a terminal
      // must not silently destroy the terminal.
      const focused = findPane(layout, layout.focused)
      const target =
        focused && focused.view.kind === 'conversation'
          ? focused
          : panes(layout.root).find((pane) => pane.view.kind === 'conversation')
      this.#setLayout(
        target
          ? focusPaneIn(showIn(layout, target.id, emptyView()), target.id)
          /* No conversation to replace — the middle is holding a room. It used
             to split beside it, which is how "New session" from a project's own
             menu opened a second pane to the right of the room rather than a
             session. Main is a slot; the draft takes it. */
          : onlyIn(layout, emptyView()),
      )
    }
    this.#recordSelectedWork(navigation)
    // A hand-off belongs to the draft it was handed to: "New session" must
    // not carry the last one into a conversation that was asked to be empty.
    // The exception is the one set aside to read its own source — that is
    // the way back to the draft it came from.
    // And it starts in the open folder: a worktree chosen for the last draft
    // is a decision about that one, and "New session" is asked to be empty.
    // A draft still making its conversation is left to finish on its own: it
    // lands in the sidebar, and this new draft is free to send its own first
    // message rather than holding it behind the last one.
    const pane = this.#snapshot.layout.focused
    const draftId = options.split ? draftIdOf(this.#snapshot, pane) : ++this.#draftCounter
    this.#patch({
      ...this.#newDraftFields(draftId, options.contextPicker, startsInChats ? null : this.#snapshot.workspace, startsInChats),
      // A split's new pane is a fresh draft already; one shown over a draft
      // that was there is fresh too, though its pane did not change.
      ...(options.split ? {} : { draftIds: new Map(this.#snapshot.draftIds).set(pane, draftId) }) })
    // Hand the keyboard to the composer, the only thing to do in an empty pane.
    window.dispatchEvent(new CustomEvent('harnessdesk:compose', { detail: '' }))
  }

  #newDraftFields(draftId: number, picker: string | undefined, workspace: WorkspaceEntry | null, startsInChats = false): Partial<AppSnapshot> {
    const draftHandoff = this.#parkedHandoff
    this.#parkedHandoff = null
    return {
      draftContextPicker: picker ? { draftId, id: picker } : null,
      draftHandoff, draftPlace: startsInChats ? { kind: 'chats' } : this.#rememberedPlace(workspace),
      promptLinkDraft: null, sidebarFloating: false,
    }
  }

  clearDraftContextPicker(draftId: number): void {
    if (this.#snapshot.draftContextPicker?.draftId === draftId) this.#patch({ draftContextPicker: null })
  }

  #armAutomaticWorktree(root: string, text?: string): Extract<DraftPlace, { kind: 'worktree' }> {
    const place = { kind: 'worktree' as const, root, name: automaticWorktreeName(text), fromDefault: true }
    this.#patch({ draftPlace: place })
    return place
  }

  /** The Approvals value the draft composer shows now, for the agent it shows it for. */
  #composerApprovals(): {
    readonly approvals?: { readonly runtime: RuntimeId; readonly value: HostApprovals }
    readonly carried?: { readonly runtime: RuntimeId; readonly values: Readonly<Record<string, string>> }
  } {
    const runtime = this.#snapshot.activeRuntime, value = this.#snapshot.draftApprovals, carried = this.#snapshot.draftCarried
    return { ...(runtime && value ? { approvals: { runtime, value } } : {}), ...(runtime && carried ? { carried: { runtime, values: carried } } : {}) }
  }

  /**
   * Where a draft's session starts, as chosen on its page: the whole choice,
   * so that it can be kept with the message. The place chosen for it comes
   * first — an existing worktree, or a new one the host cuts now, on the first
   * message unless the person explicitly runs setup first. Then a draft carrying a hand-off,
   * which becomes a session in the source conversation's folder: the packet
   * names that folder as ground truth, and an agent dropped anywhere else
   * either wastes a trip finding it or, worse, answers about the folder it
   * is actually in.
   */
  #chosenPlace(page: FirstStart['page'], text: string): FailedStart['place'] {
    return { ...this.#placeOn(page.place, text), whole: true }
  }

  #placeOn(page: FirstStart['page']['place'], text: string): FailedStart['place'] {
    // A place the person chose outranks the one the packet names: the
    // packet says where the work *was*, the choice says where it goes next.
    // The folder is read where the composer's Approvals value reads it
    // (`draftStartFolder`), so the conversation starts in the project it shows.
    const { draftPlace: place, workspace } = page
    const cwd = draftStartFolder(page)
    if (place?.kind === 'test') return { cwd: place.root, testCommit: place.commit }
    // An armed place keeps its name: the default one was named for the
    // first message when that send armed it, and renaming it on a retry
    // could cut a second checkout beside one still being made.
    if (place?.kind === 'worktree') return { cwd: place.root, worktree: place.name, ...(place.base ? { base: place.base } : {}), ...(place.fromDefault ? { fromDefault: true } : {}) }
    if (place || page.draftHandoff?.cwd || !workspace || keepsWorkspacePlace(workspace)) return { cwd }
    if (workspace.git == null) return { cwd, isolated: true }
    return canIsolateDraft(workspace) ? { cwd, worktree: automaticWorktreeName(text), fromDefault: true } : { cwd }
  }

  /** Settles whether the folder's Git allows a worktree, where the page did not know yet. Null when it cannot be read, which is said. */
  async #settledPlace(start: FirstStart, place: FailedStart['place'], text: string): Promise<FailedStart['place'] | null> {
    const { pane, id, place: page } = start.page
    const root = page.workspace?.path
    const here = (): boolean => pane === this.#snapshot.layout.focused && id === draftIdOf(this.#snapshot, pane) &&
      this.#snapshot.workspace?.path === root && this.#snapshot.draftPlace === null
    let settled = place
    if (place.isolated && root) {
      this.#updateDraftStart(start, { stage: 'git' })
      const checked = await start.step(() => this.refreshWorkspaceGit(root))
      const read = [this.#snapshot.workspace, ...this.#snapshot.workspaces].find((one) => one?.path === root)
      const git = read ? read.git : this.#snapshot.workspaceGitFacts.get(root)
      if (!checked || git === undefined) {
        const detail = start.returnsToBox?.() ? `${START_GIT_REFUSAL} ${MESSAGE_RETURNED}` : START_GIT_REFUSAL
        const subject = `draft-git:${id}`, offered = here()
        const say = (onGone?: () => void): void => this.resultNotice('error', detail, offered ? {
          label: 'Use Local',
          ...(onGone ? { onGone } : {}),
          run: () => {
            this.withdrawNotice(subject)
            if (here()) this.startDraftIn(null, { remember: false })
          },
        } : undefined, undefined, subject)
        this.#noticeWatches.delete(subject)
        if (!offered) say()
        else {
          const gone = this.#goneElsewhere()
          this.#keepsTo(subject, () => here() && !gone(), say)
        }
        return null
      }
      this.withdrawNotice(`draft-git:${id}`)
      settled = this.#chosenPlace({ ...start.page, place: { ...page, workspace: { ...page.workspace!, git } } }, text)
      // Git has answered that there is none, or no commit yet: the folder itself is the place.
      if (settled.isolated) settled = { cwd: place.cwd, whole: true }
    }
    settled = await this.#takeDraftTree(start, settled)
    // Keep the choice before allocation so a failed runtime start retries
    // in the checkout already made for this draft.
    if (root && settled.worktree && page.draftPlace === null && here()) {
      start.put = { kind: 'worktree', root, name: settled.worktree, fromDefault: true }
      this.#patch({ draftPlace: start.put })
    }
    return settled
  }

  /** The first messages on their way, by the draft each was sent from. */
  readonly #starts = new Map<number, FirstStart>()

  /**
   * Send was pressed on a draft: takes down everything its first message
   * starts with, as it stands on the page now. Null while the draft's last
   * message is still starting. Every press ends with `endStart`.
   */
  pressStart(text = ''): FirstStart | null {
    const snapshot = this.#snapshot
    const pane = snapshot.layout.focused, id = draftIdOf(snapshot, pane)
    if (snapshot.draftsStarting.has(id)) return null
    const runtime = snapshot.activeRuntime ?? undefined
    const picks = (runtime && this.#draftPicks.get(runtime)) || []
    // Taken at the press: the setup may be over by the time this start needs its worktree.
    const setup = this.#worktreeSetupOpening
    const start = new FirstStart({ pane, id, draftKey: newSessionDraftKey(snapshot), navigation: this.#navigationEpoch, runtime,
      routeId: snapshot.draftRouteId, ...this.#composerApprovals(),
      place: { draftPlace: snapshot.draftPlace, draftHandoff: snapshot.draftHandoff, workspace: snapshot.workspace },
      values: runtime ? this.#pickedDraftValues(runtime) : {}, options: snapshot.draftOptions ?? [], picks,
      ...(setup && setup.place === snapshot.draftPlace ? { checkout: setup.checkout } : {}) })
    this.#holdForStart(start, setup && setup.place === snapshot.draftPlace ? setup.pending : undefined)
    for (const pick of picks) pick.start = start
    // The page goes back to the choice made on it, unless the person has made another since.
    start.onStop(() => {
      if (start.put && this.#snapshot.draftPlace === start.put && draftIdOf(this.#snapshot, pane) === id) this.#patch({ draftPlace: start.page.place.draftPlace })
    })
    this.#starts.set(id, start)
    const workspace = start.page.place.workspace
    const folder = draftStartFolder(start.page.place)
    const project = !folder || isChatFolder(folder, snapshot.chatsFolderRoots) ? undefined
      : (workspace && projectGroupRootOf(workspace)) || folder
    this.#patch({ draftsStarting: new Map(snapshot.draftsStarting).set(id, { text, preparing: true, pane, project, runtime, pressedAt: Date.now() }) })
    // Publish the press before the next paint. Streaming updates can still wait for their frame.
    queueMicrotask(this.#notify)
    return start
  }

  /** The person no longer wants a draft's first message sent. It goes back to the composer; nothing more is said. */
  stopStart(draft: number): void {
    const start = this.#starts.get(draft)
    if (!start) return
    const held = this.#draftTrees.get(savedOwner(start.id))
    start.stop({
      takeAway: (made) => this.#takeStartBack(made),
      unanswered: (made, lost) => this.#sayStopUnanswered(made, lost),
    })
    // The draft's worktree is not asked about again until the stopped start's chat is gone from it.
    const cleared = start.cleared
    if (!held || !cleared) return
    this.#clearing.set(held.path, cleared)
    void cleared.finally(() => { if (this.#clearing.get(held.path) === cleared) this.#clearing.delete(held.path) })
  }

  /**
   * A press is over, whatever came of it: its draft may send again. The desk forgets the message, which is back with
   * the person, unless it `knows` already what became of it: its agent has it, or it waits in the Inbox.
   */
  endStart(start: FirstStart, knows = false): void {
    if (start.outcome === undefined) {
      start.end(knows)
      if (!knows) this.#giveBackDraftTree(start)
    }
    const { record } = start
    start.record = null
    if (record) {
      this.#sendingFirst.delete(record.id)
      if (!knows) {
        cacheFailedStart(record.id, null)
        this.#failedStartChanges.set(record.id, null)
        void this.#flushFailedStarts()
      } else if (!this.#failedStartChanges.has(record.id)) clearCachedFailedStart(record.id)
    }
    if (this.#starts.get(start.page.id) !== start) return
    this.#starts.delete(start.page.id)
    const draftsStarting = new Map(this.#snapshot.draftsStarting)
    if (draftsStarting.delete(start.page.id)) this.#patch({ draftsStarting })
  }

  /** The first messages this window is sending. However the desk lists them, they are no cards here. */
  readonly #sendingFirst = new Set<string>()
  #saidNotKept = false

  /** Gives the message to the desk before anything is made for it. A desk that cannot keep it says so once, and it goes all the same. */
  async #beginStart(start: FirstStart, record: FailedStart): Promise<void> {
    start.record = record
    this.#sendingFirst.add(record.id)
    // Until the link is back only this window has it, as with every other change the desk has not heard of.
    if (this.transport.status !== 'open') cacheFailedStart(record.id, record)
    try {
      await start.step(() => this.transport.request('session/startRecovery/begin', record))
      clearCachedFailedStart(record.id)
    } catch (error) {
      if (error instanceof StartStopped) throw error
      if ((error as { unanswered?: unknown } | null)?.unanswered === true) return
      clearCachedFailedStart(record.id)
      if (this.#saidNotKept) return
      this.#saidNotKept = true
      this.resultNotice('warning', 'Your message could not be saved while its chat starts. Closing or reloading HarnessDesk before it is sent would lose it.')
    }
  }

  /**
   * Makes the draft's conversation for its first message. Until it exists the
   * draft shows that message as starting, so the send reads as taken — a
   * worktree, an agent and a folder switch can take seconds — and a second
   * one is held rather than cutting a second conversation. The desk keeps the
   * message until `endStart`.
   */
  async #startDraft(start: FirstStart, input: readonly UserContent[], sendAt?: number, onStartSaved?: () => void, onRefusal?: QueueRefusal): Promise<SessionKey | null> {
    const { pane, id, draftKey, runtime, routeId, approvals, carried, values, picks } = start.page
    let detail = 'The session could not start.'
    let taken: Readonly<Record<string, OptionValue>> | undefined
    const left = () => {
      const current = findPane(this.#snapshot.layout, pane)?.view
      return this.#snapshot.layout.focused !== pane || current?.kind !== 'conversation' || current.session !== null ||
        id !== draftIdOf(this.#snapshot, pane) || draftKey !== newSessionDraftKey(this.#snapshot)
    }
    const mine = sentAs(input)
    const settings = { ...(approvals ? { approvals } : {}), ...(carried ? { carried } : {}), values }
    this.#updateDraftStart(start, { ...mine, preparing: undefined, stage: undefined })
    let key: SessionKey | null = null, saved = false, gitRefused = false
    try {
      await this.#beginStart(start, { id: start.id, text: mine.text, input, place: this.#chosenPlace(start.page, mine.text),
        ...(runtime ? { runtime } : {}), routeId, ...settings, ...(sendAt === undefined ? {} : { sendAt }),
        detail: 'HarnessDesk was closed or reloaded before this message was sent.',
        // The project it was written in, where the box is if it comes back.
        ...(start.page.place.workspace ? { project: start.page.place.workspace.path } : {}) })
      // The button names the picks from the moment they are made, so the start waits until the agent took them.
      if (picks.length > 0) await start.step(() => Promise.all(picks.map((pick) => pick.answered)))
      const refusals = picks.flatMap((pick) => pick.refusal === undefined ? [] : [ended(pick.refusal)])
      if (refusals.length > 0) {
        detail = [NOT_SENT, ...refusals].join(' ')
        const held = (runtime && this.#draftsByRuntime[runtime]) || {}
        taken = Object.fromEntries(Object.entries(values).flatMap(([option, value]) =>
          !picks.some((pick) => pick.refusal !== undefined && pick.id === option) ? [[option, value]] : option in held ? [[option, held[option]!]] : []))
        if (!left() && !onRefusal) this.resultNotice('warning', detail)
        return null
      }
      const place = await this.#settledPlace(start, start.record!.place, mine.text)
      if (!place) { detail = START_GIT_REFUSAL; gitRefused = true; return null }
      start.note({ place })
      this.#updateDraftStart(start, { stage: undefined })
      key = await this.newSession({ ...start.record!.place, ...settings, start, ...(runtime ? { runtime } : {}), routeId,
        draft: { pane, id, text: mine.text, key: draftKey },
        onCheckout: tree => start.note({ place: { cwd: tree.path, whole: true } }),
        onFailure: (message, error) => {
          detail = message
          if (error instanceof SettingsRefused) taken = error.taken
          return left() || onRefusal !== undefined
        },
      })
      return key
    } catch (error) {
      if (error instanceof StartStopped) return null
      detail = describe(error)
      if (!left() && !onRefusal) this.resultNotice('error', detail)
      return null
    } finally {
      if (!key && !start.stopped && start.record && left()) {
        const waits = this.#offered({ ...start.record, detail }, taken)
        this.#sendingFirst.delete(waits.id)
        saved = true
        const saving = this.#saveFailedStart(waits)
        onStartSaved?.()
        void saving.then(() => {
          if (!this.#failedStartChanges.has(waits.id) && this.#snapshot.failedStarts.some(start => start.id === waits.id)) {
            this.resultNotice('info', 'First message saved in the Inbox.')
          }
        })
      }
      // One patch: the draft's "starting" hands over to the conversation's
      // first send, so the pane never shows the welcome in between.
      if (this.#starts.get(id) === start) {
        this.#starts.delete(id)
        const draftsStarting = new Map(this.#snapshot.draftsStarting)
        const pressedAt = draftsStarting.get(id)?.pressedAt
        const chat = key ? this.#snapshot.sessions.get(key) : undefined
        draftsStarting.delete(id)
        this.#patch({
          draftsStarting,
          ...(key ? { firstSends: new Map(this.#snapshot.firstSends).set(key, mine) } : {}),
          ...(key && chat && pressedAt !== undefined ? {
            startedDraftRows: new Map(this.#snapshot.startedDraftRows).set(key, { draft: id, pressedAt, updatedAt: chat.updatedAt }),
          } : {}),
        })
      }
      if (!key) {
        if (!saved && !start.stopped && !gitRefused) onRefusal?.(detail)
        this.endStart(start, saved)
      }
    }
  }

  readonly #retryingStarts = new Set<string>()
  // Keep local changes visible during a disconnect and replay only the
  // unacknowledged writes when the host returns. Serialize saves and deletes
  // so a late save cannot put a sent or discarded message back in the Inbox.
  readonly #failedStartChanges = new Map<string, FailedStart | null>()
  #failedStartWrite = Promise.resolve()
  #failedStartRevision = 0

  async #restoreFailedStarts(): Promise<void> {
    try {
      await this.#flushFailedStarts()
      const revision = this.#failedStartRevision
      const saved = await this.transport.request('session/startRecovery/list', {})
      if (!Array.isArray(saved)) return
      if (this.#failedStartRevision !== revision) return this.#restoreFailedStarts()
      const local = this.#snapshot.failedStarts.filter(start => this.#failedStartChanges.has(start.id))
      this.#patch({ failedStarts: [...local, ...saved.filter(start => !this.#failedStartChanges.has(start.id) && !this.#sendingFirst.has(start.id))] })
    } catch {
      // A lost connection will read again when it comes back.
      if (this.transport.status === 'open') this.infoNotice('warning', 'Could not read saved first messages.', 'app:failed-starts')
    }
  }

  #flushFailedStarts(): Promise<void> {
    this.#failedStartWrite = this.#failedStartWrite.then(async () => {
      for (const [id, start] of this.#failedStartChanges) {
        const over = (): void => {
          if (this.#failedStartChanges.get(id) !== start) return
          this.#failedStartChanges.delete(id)
          clearCachedFailedStart(id)
          const pending = new Map(this.#snapshot.pendingFailedStarts)
          pending.delete(id)
          this.#patch({ pendingFailedStarts: pending })
        }
        try {
          if (start) await this.transport.request('session/startRecovery/save', start)
          else await this.transport.request('session/startRecovery/remove', { id })
          over()
        } catch (error) {
          // Only what the desk answers has a code. A Discard it refused is over, and its card is back: done later, it would
          // throw away what another window has sent, or given back, since.
          if (!start && typeof (error as { code?: unknown } | null)?.code === 'string') {
            if (this.#snapshot.pendingFailedStarts.has(id)) this.resultNotice('warning', describe(error))
            over()
            void this.#restoreFailedStarts()
            continue
          }
          // Of a message that was never a card, and is back in its box, there is nothing to look for in the Inbox.
          if (this.#snapshot.pendingFailedStarts.has(id)) this.infoNotice('warning', 'The desk could not confirm a change to a first message. Check the Inbox.', 'app:failed-starts')
        }
      }
    })
    return this.#failedStartWrite
  }

  #changeFailedStart(id: string, start: FailedStart | null): Promise<void> {
    const local = cacheFailedStart(id, start)
    this.#failedStartChanges.set(id, start)
    this.#showFailedStart(id, start, new Map(this.#snapshot.pendingFailedStarts).set(id, local ? 'local' : 'window'))
    return this.#flushFailedStarts()
  }

  #showFailedStart(id: string, start: FailedStart | null, pending = this.#snapshot.pendingFailedStarts): void {
    const current = this.#snapshot.failedStarts
    this.#failedStartRevision++
    const next = !start ? current.filter(one => one.id !== id) : current.some(one => one.id === id)
      ? current.map(one => one.id === id ? start : one) : [start, ...current]
    this.#patch({ failedStarts: next, pendingFailedStarts: pending })
  }

  #saveFailedStart(start: FailedStart): Promise<void> {
    return this.#changeFailedStart(start.id, start)
  }

  /** The saved messages this window was given to act on, as the desk had them, until it does. */
  readonly #claimedStarts = new Map<string, FailedStart>()

  /** Nothing is sent after all: the message is as it was, and no longer in this window's hands. */
  async #giveBackStart(id: string): Promise<void> {
    const start = this.#claimedStarts.get(id)
    if (start && this.#claimedStarts.delete(id)) await this.transport.request('session/startRecovery/save', start).catch(() => {})
  }

  async discardFailedStart(id: string): Promise<void> {
    if (this.#retryingStarts.has(id)) return
    const kept = await this.#messageTree(id, false)
    await this.#changeFailedStart(id, null)
    if (!kept) return
    // A Discard the desk refused is over, and the message keeps its worktree.
    const left = await this.transport.request('session/startRecovery/list', {}).catch(() => undefined)
    if (left === undefined || Array.isArray(left) && left.some((one) => one.id === id)) return
    const tree = await this.#messageTree(id)
    if (!tree) return
    this.#setDraftTree(savedOwner(id), null)
    await this.#dropDraftTree(tree)
  }

  /**
   * Asks the desk whose a saved message is, before anything is made for it:
   * this window's card can be older than what another one did. Null when there
   * is nothing left to do here, which is said.
   */
  async #claimFailedStart(id: string): Promise<FailedStart | null> {
    if (this.#failedStartChanges.has(id)) await this.#flushFailedStarts()
    const card = this.#snapshot.failedStarts.find(one => one.id === id)
    if (!card || this.#failedStartChanges.has(id)) return null
    const claim = await this.transport.request('session/startRecovery/claim', { id })
      .catch((error: unknown) => { this.resultNotice('warning', describe(error)); return null })
    switch (claim?.outcome) {
      case 'sent': {
        this.#showFailedStart(id, null)
        const { runtime, id: session } = splitSessionKey(claim.session)
        this.resultNotice('info', 'Your saved message was already sent', { label: 'Open', run: () => void this.openSession(session, { runtime }) })
        return null
      }
      case 'discarded':
        this.#showFailedStart(id, null)
        this.resultNotice('info', 'This message was discarded in another window.')
        return null
      case 'busy':
        this.resultNotice('info', 'Another window is sending this message.')
        return null
      case 'yours': {
        let start = claim.start ?? card
        this.#claimedStarts.set(id, start)
        // The message is this window's now, and so is the worktree kept for it.
        await this.#messageTree(id)
        if (claim.folderGone) {
          start = { ...start, needs: 'place', detail: start.session ? 'The folder of this chat is no longer there.' : 'The folder this chat would start in is no longer there.' }
        } else if (startNeeds(start) === 'place') start = { ...start, needs: 'place', detail: 'HarnessDesk no longer knows where this chat was to start.' }
        if (start !== card) this.#showFailedStart(id, start)
        // The desk was never given this one, so it takes it before anything is made for it.
        if (!claim.start) await this.#saveFailedStart(start)
        return this.#failedStartChanges.has(id) ? null : start
      }
      default: return null
    }
  }

  /** Puts a saved message back into a message box: the one of its chat, or a new chat's in its project. Answers whether it is there. */
  async openFailedStart(id: string): Promise<boolean> {
    if (this.#retryingStarts.has(id)) return false
    this.#retryingStarts.add(id)
    try {
      const start = await this.#claimFailedStart(id)
      if (!start) return false
      if (start.session && start.delivery !== 'ready') { this.#inspectFirstSend(start.session); return false }
      const chosen = start.needs === 'place' ? null : start.place
      const chat = chosen && start.session ? start.session : null
      if (chat) {
        const { runtime, id: session } = splitSessionKey(chat)
        await this.openSession(session, { runtime })
        if (this.#snapshot.activeSessionKey !== chat) return false
      } else {
        const project = start.project
        if (!project || project === this.#snapshot.workspace?.path || !await this.startSessionIn(project)) this.newDraft()
        const place = chosen && this.#draftPlaceOf(chosen)
        if (place) this.startDraftIn(place, { remember: false })
      }
      const key = chat ?? newSessionDraftKey(this.#snapshot)
      const view = describeQueued(start.input)
      const draft = { text: view.text, attachments: queuedChips(view).map((chip, index) => ({ ...chip, id: `saved-${id}-${index}` })) }
      const held = this.drafts.live(key)
      if (held) this.addRecoverableDraft(key, { ...held, reason: 'saved', detail: 'Saved when a message from the Inbox took its place.' })
      this.drafts.setLive(key, draft)
      // The worktree made for the message goes back into the box with it.
      const tree = chat ? undefined : this.#draftTrees.get(savedOwner(id))
      if (tree) {
        this.#setDraftTree(savedOwner(id), null)
        this.#keepDraftTree(key, { ...tree, box: key, worded: true, passed: false })
        if (tree.path === chosen?.cwd) this.#patch({ draftPlace: madePlace(tree) })
      }
      // A box already on screen holds its own copy.
      void handOverToComposer({ ...draft, ...(chat ? { replace: true, sessionKey: chat } : { newDraft: true }), paneId: this.#snapshot.layout.focused },
        { live: () => (this.#snapshot.activeSessionKey ?? newSessionDraftKey(this.#snapshot)) === key })
      this.#claimedStarts.delete(id)
      await this.#changeFailedStart(id, null)
      return true
    } finally {
      await this.#giveBackStart(id)
      this.#retryingStarts.delete(id)
    }
  }

  /** A kept place as the page's own choice. */
  #draftPlaceOf(place: FailedStart['place']): DraftPlace | null {
    if (place.cwd === null) return { kind: 'chats' }
    if (place.testCommit) return { kind: 'test', root: place.cwd, commit: place.testCommit }
    if (place.worktree) return { kind: 'worktree', root: place.cwd, name: place.worktree, ...(place.base ? { base: place.base } : {}), ...(place.fromDefault ? { fromDefault: true } : {}) }
    return place.isolated ? null : { kind: 'existing', path: place.cwd, branch: null }
  }

  async retryFailedStart(id: string): Promise<void> {
    const saved = this.#snapshot.failedStarts.find(one => one.id === id)
    if (!saved || this.#retryingStarts.has(id)) return
    this.#retryingStarts.add(id)
    try {
      if (saved.session && saved.delivery !== 'ready') {
        this.#inspectFirstSend(saved.session)
        return
      }
      const claimed = await this.#claimFailedStart(id)
      if (!claimed || startNeeds(claimed)) return
      let start = claimed
      if (start.session && start.delivery !== 'ready') {
        this.#inspectFirstSend(start.session)
        return
      }
      // From here it ends sent or saved.
      this.#claimedStarts.delete(id)
      let detail = start.detail
      let taken: Readonly<Record<string, OptionValue>> | undefined
      const key = start.session ?? await this.newSession({ ...start.place, runtime: start.runtime, routeId: start.routeId,
        approvals: start.approvals, carried: start.carried, values: start.values, reveal: false, saved: id,
        onCheckout: tree => { start = { ...start, place: { cwd: tree.path, whole: true } } },
        onFailure: (message, error) => { detail = message; if (error instanceof SettingsRefused) taken = error.taken; return true },
      })
      if (!key) {
        await this.#saveFailedStart(this.#offered({ ...start, detail }, taken))
        return
      }
      // The next try goes on with this chat, which the desk wrote down as it made it.
      start = { ...start, session: key, delivery: 'ready' }
      let desk = true
      const outcome = await this.#withTranscriptOwner(key, () => this.transport.request('session/startRecovery/send', { id, ...address(key) }))
        .catch((error: unknown) => {
          // Only without an answer is there a doubt. Anything else came before the agent was asked, in this window or on the desk.
          if ((error as { unanswered?: unknown } | null)?.unanswered === true) return { outcome: 'unconfirmed' as const, session: key }
          desk = false
          return { outcome: 'refused' as const, detail: describe(error) }
        })
      if (outcome.outcome === 'unconfirmed') {
        const session = outcome.session ?? key
        this.#showFailedStart(id, { ...start, session, delivery: 'unconfirmed' })
        this.#inspectFirstSend(session)
        return
      }
      if (outcome.outcome === 'closed') {
        this.#showFailedStart(id, outcome.start)
        return
      }
      if (outcome.outcome === 'refused') {
        const waits = { ...start, detail: outcome.detail }
        // A refusal of the desk's own is noted there. Any other is given to it, which ends this Retry there too.
        if (desk) this.#showFailedStart(id, waits)
        else await this.#saveFailedStart(waits)
        return
      }
      this.#showFailedStart(id, null)
      const { runtime, id: session } = splitSessionKey(outcome.session)
      this.resultNotice('info', 'Your saved message was sent', { label: 'Open', run: () => void this.openSession(session, { runtime }) })
    } finally {
      await this.#giveBackStart(id)
      this.#retryingStarts.delete(id)
    }
  }

  /**
   * A message whose settings its agent refused waits with the ones the agent
   * does take, and says which those are before it is sent again. Insisting on
   * a refused one left a message nobody could ever send.
   */
  #offered(start: FailedStart, taken: Readonly<Record<string, OptionValue>> | undefined): FailedStart {
    const asked = start.values ?? {}
    const changed = taken ? Object.keys(asked).filter((id) => asked[id] !== taken[id]) : []
    if (!taken || changed.length === 0) return start
    const options = (start.runtime && this.#draftOptionsByRuntime[start.runtime]) || []
    const named = changed.flatMap((id) => {
      const option = findOption(options, id), value = taken[id] ?? option?.currentValue
      return !option || value === undefined || value === null ? [] : [`${option.label} ${typeof value === 'boolean' ? value ? 'on' : 'off' : valueName(option, value)}`]
    })
    const words = named.length > 0 ? `${named.slice(0, -1).join(', ')}${named.length > 1 ? ' and ' : ''}${named.at(-1)}` : 'the agent’s own settings'
    return { ...start, values: taken, detail: `${ended(start.detail)} Retry sends it with ${words}.` }
  }

  #inspectFirstSend(key: SessionKey): void {
    const { runtime, id } = splitSessionKey(key)
    const open = () => void this.openSession(id, { runtime })
    this.resultNotice('warning', 'HarnessDesk could not confirm whether your first message was sent. Check the conversation before sending again.',
      { label: 'Open', run: open }, undefined, `first-send:${key}`)
    // Settled once the agent answers. The message alone does not say so: the desk's copy holds it either way.
    this.#noticeWatches.set(`first-send:${key}`, () => this.#snapshot.sessions.get(key)?.turns
      .some(turn => !isNoticeTurn(turn) && turn.items.some(item => item.type !== 'userMessage')) ? 'settled' : null)
    open()
  }

  /**
   * Conversations whose start was announced by a "started" toast because the
   * person had moved on, by the label that toast used. A failure before the
   * first answer replaces that toast rather than leaving it to say "started"
   * beside a red error; the entry goes at the first answer or failure.
   */
  readonly #announcedStarts = new Map<SessionKey, string>()

  #sayStartFailed(key: SessionKey): void {
    const label = this.#announcedStarts.get(key)
    if (label === undefined) return
    this.#announcedStarts.delete(key)
    const { runtime, id } = splitSessionKey(key)
    this.resultNotice('error', label ? `“${label}” stopped before answering` : 'Your conversation stopped before answering',
      { label: 'Open', run: () => void this.openSession(id, { runtime }) }, undefined, `started:${key}`)
    if (!sessionVisible(this.#snapshot, key)) {
      this.#noticeWatches.set(`started:${key}`, () => sessionVisible(this.#snapshot, key) ? 'settled' : null)
    }
  }

  /** The first message did not get to the agent: the conversation is empty again. */
  #dropFirstSend(key: SessionKey): void {
    if (!this.#snapshot.firstSends.has(key)) return
    const firstSends = new Map(this.#snapshot.firstSends)
    firstSends.delete(key)
    this.#patch({ firstSends })
  }

  /**
   * Starts a turn now — for a conversation that cannot already be running one.
   *
   * `turn/send` does not wait, and an agent asked two things at once cannot
   * answer both: one prompt at a time is all an ACP session has, so a second
   * is refused. Anything that might find the conversation *working* wants
   * `queue` instead, which is the door the composer uses in both states and
   * lets the host decide whether to hold it. This one is for a conversation
   * this gesture just created.
   */
  async send(input: readonly UserContent[], key = this.#snapshot.activeSessionKey): Promise<void> {
    // Typing into an empty workspace is how a session starts: create it, then
    // send, so the first message is one gesture rather than two.
    let start: FirstStart | null = null
    if (!key) {
      start = this.pressStart()
      key = start && await this.#startDraft(start, input)
      if (!key) return
    }
    if (this.#snapshot.switchingConversations.has(key) || activeSegmentKey(this.#snapshot.conversationLineages, key) !== key) {
      this.#dropFirstSend(key)
      if (start) this.endStart(start)
      return
    }
    let sent = false
    try {
      // A first message goes by the one door that knows it (`queue`).
      await this.#withTranscriptOwner(key, (): Promise<unknown> => start?.record ? this.transport.request('turn/queue', { ...address(key!), input, start: start.record.id })
        : this.transport.request('turn/send', { ...address(key!), input }))
      sent = true
      sayOwnMessage([key])
    } catch (error) {
      this.#dropFirstSend(key)
      this.resultNotice('error', describe(error))
    } finally {
      if (start) this.endStart(start, sent)
    }
  }

  async forkSession(key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    const { runtime } = splitSessionKey(key)
    /* An agent that cannot branch a conversation itself gets a copy instead of
       a refusal: a new conversation in the same agent carrying the whole
       transcript. Not `session/switchAgent` — that closes the source, and a
       fork leaves it open. An unknown runtime keeps the native path, which
       refuses in the host's own words. */
    const info = this.#snapshot.runtimes.find((entry) => entry.id === runtime)
    if (info && !info.capabilities.fork) {
      // A copy of a conversation whose folder is gone must not start there.
      const cwd = this.#snapshot.sessions.get(key)?.cwd
      await this.handOff(runtime, 'transcript', key, cwd && this.#snapshot.foldersGone.has(cwd) ? { cwd: null } : {})
      return
    }
    try {
      await this.#openFork(key)
    } catch (error) {
      this.#sayRefusedIn(key, describe(error))
    }
  }

  async #openFork(key: SessionKey, input?: readonly UserContent[], onSent?: () => void): Promise<void> {
    const session = await this.transport.request('session/fork', address(key))
    this.withdrawNotice(heldConversationNotice(key))
    this.withdrawNotice(refusedNotice(key))
    const copy = sessionKey(session.runtime, session.id)
    this.#setSession(session)
    this.#ensureHistorySummary(session)
    if (input) {
      try {
        await this.#withTranscriptOwner(copy, () => this.transport.request('turn/send', { ...address(copy), input }))
        onSent?.()
      } catch (error) {
        this.resultNotice('error', `The copy was made, but its message could not be confirmed. ${describe(error)}`)
      }
    }
    this.#showInPane(copy, 'row')
  }

  #continueInCopy(key: SessionKey, input?: readonly UserContent[]): ContinueInCopy {
    let chosen = false
    return onSent => {
      if (chosen) return
      chosen = true
      void this.#openFork(key, input, onSent).catch(error => this.#sayRefusedIn(key, describe(error)))
    }
  }

  /**
   * Carry a conversation whose folder is gone into one that exists.
   *
   * Not a fork: forking asks the agent to load the conversation from the
   * folder that is missing, which is the wall this started at — and most
   * agents behind the bridge cannot fork at all. What travels is the hand-off
   * packet, the same verb a worktree brought home uses for this exact
   * situation, landing as a chip on a fresh draft in the agent it already
   * belongs to.
   *
   * The explicit `null` is what keeps the deleted folder out: a hand-off
   * carries the source conversation's folder unless it is told otherwise, and
   * the draft would start in the one the banner exists to escape. `null`
   * leaves the draft on the open folder, which the Work in control already
   * shows. That folder is only whatever was looked at last, so `copyFolderFor`
   * names the project's main folder instead where it must not be taken.
   */
  async openCopyElsewhere(key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    const { runtime, id } = splitSessionKey(key)
    await this.handOff(runtime, 'summary', key, { cwd: null })
    const carried = this.#snapshot.draftHandoff
    if (carried?.runtime !== runtime || carried.sessionId !== id) return
    const cwd = copyFolderFor(this.#snapshot, key)
    // A place left on the draft would outrank the folder named here.
    if (cwd) this.#patch({ draftPlace: null, draftHandoff: { ...carried, cwd } })
  }

  /**
   * Puts back a conversation's own worktree from the branch git kept, after
   * it was removed while the conversation stayed, and carries the
   * conversation on there (`session/restoreWorktree`). Resolves to null when
   * it is back, or to the host's refusal in its own words — the notice that
   * asked shows it where the click was.
   *
   * The folder is the same path as before, so the gone mark keyed on it is
   * cleared before the reopen, and the reopen is an ordinary open: a read and
   * a resume in the folder that exists again.
   */
  async recreateWorktree(key = this.#snapshot.activeSessionKey): Promise<string | null> {
    if (!key) return null
    const { runtime, id } = splitSessionKey(key)
    let cwd: string
    try {
      cwd = (await this.transport.request('session/restoreWorktree', { runtime, sessionId: id })).cwd
    } catch (error) {
      return describe(error)
    }
    const restored = this.#snapshot.sessions.get(key)
    if (restored && !restored.folderBinding) this.#recordSessionFolder(restored, false)
    if (this.#snapshot.foldersGone.has(cwd)) {
      const foldersGone = new Map(this.#snapshot.foldersGone)
      foldersGone.delete(cwd)
      this.#patch({ foldersGone })
    }
    this.#lastResumeRefusal.delete(key)
    await this.openSession(id, { runtime, restoredCwd: cwd })
    return null
  }

  /** Sets or clears the session's standing objective. */
  async setGoal(objective: string | null, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.transport.request('session/goal', { ...address(key), objective })
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /**
   * Switch one skill on or off in one agent.
   *
   * `on` names the agent, defaulting to the focused one — which is all the
   * per-agent settings page ever needed, and not enough for the library,
   * whose whole subject is *other* agents. Toggling Cursor's copy from a
   * page opened while Codex is focused would silently switch the wrong
   * agent's skill, so the caller says which and this stops guessing.
   *
   * The refresh follows the same rule: `loadSkills` only ever reads the
   * focused agent, so it is skipped for anyone else and the caller re-reads
   * whatever view it owns. Calling it anyway would refresh a list the person
   * is not looking at and leave the one they are looking at stale.
   */
  async setSkillEnabled(
    skill: { name: string; path?: string | null },
    enabled: boolean,
    on?: RuntimeId,
  ): Promise<void> {
    const runtime = on ?? this.#snapshot.activeRuntime
    if (!runtime) return
    try {
      await this.transport.request('runtime/skills/setEnabled', {
        runtime,
        name: skill.name,
        ...(skill.path ? { path: skill.path } : {}),
        enabled,
      })
      if (runtime === this.#snapshot.activeRuntime) await this.loadSkills()
    } catch (error) {
      this.resultNotice('error', describe(error))
      throw error
    }
  }

  async loadHooks(): Promise<import('@harnessdesk/protocol').HookInfo[]> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return []
    return this.transport.request('runtime/hooks', {
      runtime,
      ...(this.#snapshot.workspace?.path ? { cwd: this.#snapshot.workspace.path } : {}),
    }).then((hooks) => [...hooks])
  }

  /**
   * Re-reads the settings catalogue for the active runtime: its models, and
   * what it says it can be asked to run. Separate from `refreshRuntime` —
   * nothing about health, the account or the draft is in question here.
   */
  async loadCatalogue(): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    const models = await this.transport
      .request('runtime/models', { runtime })
      .catch(() => [] as ModelInfo[])
    if (this.#snapshot.activeRuntime !== runtime) return
    this.#patch({ models })
    await this.loadSkills()
  }

  async loadSkills(): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    try {
      const skills = await this.transport.request('runtime/skills', {
        runtime,
        ...(this.#snapshot.workspace?.path ? { cwd: this.#snapshot.workspace.path } : {}),
      })
      // The default may have moved on while this agent was answering; its
      // skills belong under its own name, not the next agent's.
      if (this.#snapshot.activeRuntime !== runtime) return
      this.#patch({ skills })
    } catch {
      // `runtime/skills` now *throws* when the agent cannot answer (a
      // restarting bridge, a runtime without the method) rather than
      // returning []. Keeping the previous list here would strand another
      // workspace's or runtime's skills on screen — and, after a toggle whose
      // reload failed, show a row in a state the disk does not hold. Clear it:
      // an unanswerable request is not evidence of any particular skill —
      // and a failure that arrives after the default moved on is not
      // evidence about the *next* agent's skills either.
      if (this.#snapshot.activeRuntime !== runtime) return
      this.#patch({ skills: [] })
    }
  }

  /**
   * Archives one conversation, and offers the way back in the same breath.
   *
   * The undo is the point. Archiving is one click from a menu on a row, with
   * no confirmation in front of it, which is only defensible because the row
   * comes straight back — so the toast carries "Undo" rather than reporting
   * what happened and leaving the user to find the archive screen.
   *
   * `owner` is not optional in practice: session ids are unique per agent,
   * not across them, so archiving by the *active* runtime would archive
   * whatever happened to share the id under the agent in front.
   */
  async archiveSession(id: SessionId, owner: RuntimeId, label?: string): Promise<void> {
    const takeBack = this.#expectTakeBack(false)
    try {
      const result = await this.#archive(owner, id)
      this.#archiveHistory(owner, id)
      const key = sessionKey(owner, id)
      this.#closeArchiving(key)
      // And says where it went, with the way there: the row just leaves the
      // list, and a person who did not see the toast's Undo could not tell
      // where the conversation had gone (blind test round 19, G14).
      this.#sayArchived(label, id, owner, result, takeBack)
    } catch (error) {
      this.resultNotice('error', describe(error))
    } finally { this.#settleTakeBack(takeBack) }
  }

  /** What still goes on for it is said in the same breath, with Stop beside Undo: its row and its pane are gone, so nothing else shows it. */
  #sayArchived(label: string | undefined, id: SessionId, owner: RuntimeId, result: HostResult<'session/archive'>, takeBack: TakeBack): void {
    const subject = `archived:${sessionKey(owner, id)}`, one = { runtime: owner, id, label }
    this.#aboutArchived(subject, [one])
    this.resultNotice('info', [label ? `Archived "${label}".` : 'Archived.', result?.running, laterSaid(result?.runs), result?.warning, result?.went].filter(Boolean).join(' '), result?.aside ? this.#openFolder(owner, id) : {
      label: 'Undo',
      run: () => void this.#undoArchives([one]),
    }, this.#inArchive(), subject, result?.running ? this.#stopAction('Stop', [one], subject) : undefined)
    // After the notice: a ⌘Z that waited takes it off again.
    this.#settleTakeBack(takeBack, result?.aside ? [] : [one], subject)
    if (result?.running) void this.#readArchivedRunning()
  }

  /**
   * What the notices of an archive are about, by their subject. One that is
   * back in the list, from here or from another window, is taken off, and a
   * notice about nothing else goes: its Undo is done and its Stop is not for it.
   */
  readonly #archiveNotices = new Map<string, Map<SessionKey, Archived>>()

  #aboutArchived(subject: string, rows: readonly Archived[]): void {
    this.#archiveNotices.set(subject, new Map(rows.map(row => [sessionKey(row.runtime, row.id), row])))
    // The oldest left the screen long ago.
    for (const old of [...this.#archiveNotices.keys()].slice(0, -50)) this.#archiveNotices.delete(old)
  }

  /**
   * Archives and removals this window can still take back, oldest first: what
   * ⌘Z walks. Each is one notice's Undo, and outlives the notice.
   */
  #takeBacks: TakeBack[] = []

  /** Called as an archive or a removal is asked for, which is when it takes its place: the last asked is the newest. */
  #expectTakeBack(removed: boolean): TakeBack {
    const entry: TakeBack = { removed, rows: new Map(), subject: '', pending: true, wanted: false, going: new Set() }
    this.#takeBacks.push(entry)
    return entry
  }

  /**
   * It was answered: these have an Undo now, in the notice of this subject.
   * No rows when it failed or offers none, and then nothing is taken back.
   * Only the first answer counts.
   */
  #settleTakeBack(entry: TakeBack, rows: readonly Archived[] = [], subject = '', until?: number): void {
    if (!entry.pending) return
    entry.pending = false
    entry.subject = subject
    if (until !== undefined) entry.until = until
    for (const row of rows) entry.rows.set(sessionKey(row.runtime, row.id), row)
    if (!entry.rows.size) this.#takeBacks = this.#takeBacks.filter(one => one !== entry)
    else if (entry.wanted) this.#takeBack(entry)
  }

  /** As the notice's own Undo does it, and the notice goes. */
  #takeBack({ removed, rows, going, subject }: TakeBack): void {
    const held = [...rows].flatMap(([key, row]) => going.has(key) ? [] : [row])
    this.withdrawNotice(subject)
    if (removed) for (const { id, runtime } of held) void this.undoRemoveSession(id, runtime)
    else void this.#undoArchives(held)
  }

  /** These are back, or gone: nothing is left to take back for them. */
  #forgetTakeBacks(keys: readonly SessionKey[], removed?: boolean): void {
    // One that is listed again, or gone for good, has nothing more to hear of its removal.
    if (removed !== false) for (const key of keys) this.#removals.delete(key)
    for (const entry of this.#takeBacks) {
      if (removed !== undefined && entry.removed !== removed) continue
      let dropped = false
      for (const key of keys) dropped = entry.rows.delete(key) || dropped
      // A removal back without this window's Undo: its Undo, or what says that failed, has nothing left to offer.
      if (dropped && entry.removed && !entry.rows.size) this.withdrawNotice(entry.subject)
    }
    this.#dropSpentTakeBacks()
  }

  /** Marks these as asked back, in whatever holds them now: an archive or removal made of them afterwards is its own. */
  #askedBack(keys: readonly SessionKey[], removed: boolean): readonly TakeBack[] {
    const holding = this.#takeBacks.filter(entry => entry.removed === removed && keys.some(key => entry.rows.has(key)))
    for (const entry of holding) {
      // Asked again: what said it failed is out of date, on screen and among the notifications.
      if (entry.subject.startsWith(UNDO_FAILED_SUBJECT)) this.withdrawNotice(entry.subject)
      for (const key of keys) if (entry.rows.has(key)) entry.going.add(key)
    }
    return holding
  }

  /** Entries with nothing left to take back. One not answered yet keeps its place. */
  #dropSpentTakeBacks(): void {
    this.#takeBacks = this.#takeBacks.filter(entry => entry.pending || entry.rows.size)
  }

  #undoFailures = 0

  /**
   * Takes back the newest archive or removal that still can be, as its
   * notice's Undo does, or once it is done if it is still on its way. False
   * when there is none. `covered`: a dialog or menu is over the window, and
   * only one still on its way is taken.
   */
  takeBackLast(covered = false): boolean {
    for (const entry of [...this.#takeBacks].reverse()) {
      // Nothing shows until it is done, so a press made again is for this one still, never an older one.
      if (entry.pending) { entry.wanted = true; return true }
      // All of it on its way back already, or gone since: the one before is next.
      if ([...entry.rows.keys()].every(key => entry.going.has(key))) continue
      if (covered) return false
      if (entry.until !== undefined && Date.now() >= entry.until) {
        // Removed for good: an earlier archive of it has nothing to bring back either.
        this.#forgetTakeBacks([...entry.rows.keys()])
        continue
      }
      this.#takeBack(entry)
      return true
    }
    return false
  }

  #leftArchive(key: SessionKey): void {
    this.withdrawNotice(`unarchive:${key}`)
    this.#forgetTakeBacks([key], false)
    for (const [subject, rows] of this.#archiveNotices) {
      if (!rows.delete(key) || rows.size) continue
      this.#archiveNotices.delete(subject)
      this.withdrawNotice(subject)
    }
    if (this.#snapshot.archivedRunning.some(row => sessionKey(row.runtime, row.sessionId) === key)) {
      this.#patch({ archivedRunning: this.#snapshot.archivedRunning.filter(row => sessionKey(row.runtime, row.sessionId) !== key) })
    }
  }

  /** What a notice is about and is not back in the list yet: all that its Undo is for. */
  #stillArchived(subject: string): readonly Archived[] { return [...this.#archiveNotices.get(subject)?.values() ?? []] }

  #undoArchived(subject: string): void { void this.#undoArchives(this.#stillArchived(subject)) }

  /**
   * Brings archived ones back, one after another. What fails and is still
   * archived is offered again, on the message that says so and to ⌘Z.
   */
  async #undoArchives(rows: readonly Archived[]): Promise<void> {
    if (!rows.length) return
    const keys = rows.map(({ id, runtime }) => sessionKey(runtime, id))
    // All at once, so ⌘Z pressed meanwhile goes to the action before this one.
    const holding = this.#askedBack(keys, false)
    // Whatever comes back meanwhile, from here or elsewhere, leaves these.
    const subject = `${UNDO_FAILED_SUBJECT}${++this.#undoFailures}`
    this.#aboutArchived(subject, rows)
    let failure: string | undefined
    for (const { id, runtime } of rows) failure = await this.#undoArchive(id, runtime) ?? failure
    for (const entry of holding) for (const key of keys) entry.going.delete(key)
    if (failure === undefined) return
    const left = this.#stillArchived(subject)
    if (!left.length) return this.resultNotice('error', failure)
    for (const entry of holding) if (this.#takeBacks.includes(entry)) entry.subject = subject
    const what = left.length === 1 ? namesOfArchived(left) || 'It' : `${left.length} sessions`
    this.resultNotice('error', `${what} could not be brought back. ${asSentence(failure)}`,
      { label: 'Try again', run: () => this.#undoArchived(subject) }, undefined, subject)
  }

  /** Stop, on a notice. One that is back in the list since is somebody's to go on with, and is left alone. */
  #stopAction(label: string, running: readonly Archived[], subject: string): NoticeAction {
    return { label, run: () => {
      const all = this.#stillArchived(subject), here = new Set(all.map(row => sessionKey(row.runtime, row.id)))
      const left = running.filter(row => here.has(sessionKey(row.runtime, row.id)))
      if (left.length) void this.#stopArchived(left, all)
    } }
  }

  /** Stop, from the inbox or the row of a worktree it keeps in use. Settles once the desk has answered. */
  async stopArchived(row: Pick<ArchivedRunning, 'runtime' | 'sessionId' | 'title'>, terminal = false): Promise<void> {
    const one = { runtime: row.runtime, id: row.sessionId, label: sessionLabel({ title: row.title }) }
    this.withdrawNotice(`archived:${sessionKey(row.runtime, row.sessionId)}`)
    await this.#stopArchived([one], [one], terminal)
  }

  /**
   * Ends what still runs for these and says so in one notice, which first says
   * that Stop was taken: an agent can need seconds. `all` is everything the
   * notice was about and is still in the archive: its Restore brings all of it back.
   * What did not end gets Stop again beside it, except a question that stays:
   * that is answered in the conversation. `terminal`: all there is to end is a
   * terminal that runs nothing.
   */
  async #stopArchived(running: readonly Archived[], all: readonly Archived[], terminal = false): Promise<void> {
    const keys = running.map(row => sessionKey(row.runtime, row.id)), subject = `stopped:${Date.now()}:${keys.join(' ')}`
    if (all.length) this.#aboutArchived(subject, all)
    // This answer takes the place of an earlier one only where it covers all that one offers a way back for.
    const offered = new Set(all.map(row => sessionKey(row.runtime, row.id)))
    for (const [old, about] of this.#archiveNotices) {
      if (old !== subject && old.startsWith('stopped:') && [...about.keys()].every(key => offered.has(key))) this.withdrawNotice(old)
    }
    for (const key of keys) this.#stopping.add(key)
    this.#patch({ archivedRunning: this.#snapshot.archivedRunning.map(row => keys.includes(sessionKey(row.runtime, row.sessionId)) ? { ...row, stopping: true } : row) })
    this.resultNotice('info', terminal ? `Closing the terminal of ${namesOfArchived(running)}…` : `Stopping ${running.length === 1 ? namesOfArchived(running) || 'it' : `${running.length} conversations`}…`, undefined, undefined, subject, undefined, true)
    const answers = await Promise.all(running.map(({ runtime, id }) => this.transport.request('session/archive', { runtime, sessionId: id, archived: true, stop: true })
      .then(result => ({ result, error: null }), (error: unknown) => ({ result: null, error: describe(error) }))))
    for (const key of keys) this.#stopping.delete(key)
    const which = (test: (at: number) => boolean): readonly Archived[] => running.filter((_, at) => test(at))
    const failed = which(at => answers[at]!.error !== null), still = which(at => !!answers[at]!.result?.running)
    const ended = which(at => answers[at]!.error === null && !answers[at]!.result?.running)
    const again = which(at => answers[at]!.error !== null || !!answers[at]!.result?.running && answers[at]!.result?.runs?.kind !== 'waits')
    const count = (what: 'went' | 'warning') => answers.filter(({ result }) => result?.[what]).length
    const named = (rows: readonly Archived[]) => running.length === 1 ? namesOfArchived(rows) || 'It' : namesOfArchived(rows)
    // Restored meanwhile, all of it: there is nothing left to restore or to stop.
    const back = this.#archiveNotices.has(subject)
    const only = running.length === 1 ? answers[0]!.result : null
    this.resultNotice(failed.length ? 'error' : 'info', [
      ended.length > 0 && (terminal ? `Closed the terminal of ${namesOfArchived(ended)}.` : running.length === 1 && !namesOfArchived(ended) ? 'Stopped.' : `Stopped ${namesOfArchived(ended)}.`),
      still.length > 0 && `${named(still)} did not stop yet.`,
      failed.length > 0 && `${terminal ? `The terminal of ${named(failed)}` : named(failed)} could not be ${terminal ? 'closed' : 'stopped'}. ${asSentence(answers.find(({ error }) => error)!.error!)}`,
      ...(running.length === 1 ? [still.length > 0 && only?.running, still.length > 0 && laterSaid(only?.runs), only?.warning, only?.went]
        : [wentWithPackages(count('went'), answers.reduce((sum, { result }) => sum + (result?.worktree?.reports?.length ?? 0), 0)), count('warning') > 0 && `${countOf(count('warning'))} stayed for review.`]),
    ].filter(Boolean).join(' '), back ? { label: 'Restore', run: () => this.#undoArchived(subject) } : undefined, back ? this.#inArchive(all.length) : undefined, subject,
      back && again.length ? this.#stopAction('Stop again', again, subject) : undefined)
    void this.#readArchivedRunning()
  }

  readonly #stopping = new Set<SessionKey>()
  #archivedRunningTimer: ReturnType<typeof setTimeout> | undefined
  #archivedRunningRead = 0

  /**
   * What still runs for archived conversations: no row and no pane shows them,
   * so the inbox does, for as long as it is so. Asked again every few seconds
   * while there is any, and never otherwise.
   */
  async #readArchivedRunning(): Promise<void> {
    clearTimeout(this.#archivedRunningTimer)
    const mine = ++this.#archivedRunningRead
    if (this.#snapshot.status !== 'open') return
    const rows = await this.transport.request('session/archivedRunning', {}).catch(() => null)
    if (mine !== this.#archivedRunningRead) return
    if (Array.isArray(rows) && (rows.length || this.#snapshot.archivedRunning.length)) {
      this.#patch({ archivedRunning: rows.map((row: ArchivedRunning) => ({ ...row, stopping: this.#stopping.has(sessionKey(row.runtime, row.sessionId)) })) })
    }
    if (this.#snapshot.archivedRunning.length) this.#archivedRunningTimer = setTimeout(() => void this.#readArchivedRunning(), 5_000)
  }

  /** Undo puts the row back where it was seen: a project that left the list with it comes back open. What went wrong, when it did. */
  async #undoArchive(id: SessionId, owner: RuntimeId): Promise<string | undefined> {
    this.#bringBack(id, owner)
    const failure = await this.#unarchive(id, owner)
    if (failure !== undefined) this.broughtBackShown([sessionKey(owner, id)])
    return failure
  }

  #bringBack(id: SessionId, owner: RuntimeId): void {
    this.#patch({ broughtBack: [...new Set([...this.#snapshot.broughtBack, sessionKey(owner, id)])] })
  }

  /** The list has opened what holds these: folding it again is the person's. */
  broughtBackShown(keys: readonly SessionKey[]): void {
    this.#patch({ broughtBack: this.#snapshot.broughtBack.filter((key) => !keys.includes(key)) })
  }

  /** Puts one back in the index; the host pushes the restored summary. */
  async unarchiveSession(id: SessionId, owner: RuntimeId): Promise<boolean> {
    const failure = await this.#unarchive(id, owner)
    if (failure !== undefined) this.resultNotice('error', failure)
    return failure === undefined
  }

  async #unarchive(id: SessionId, owner: RuntimeId): Promise<string | undefined> {
    try {
      const result = await this.transport.request('session/archive', { runtime: owner, sessionId: id, archived: false })
      this.#leftArchive(sessionKey(owner, id))
      if (result?.warning) this.resultNotice('info', result.warning, result.aside ? this.#openFolder(owner, id) : undefined)
    } catch (error) {
      return describe(error)
    }
    return undefined
  }

  /** Remove only the desk's row and copy, with the host's bounded Undo. */
  async removeSession(id: SessionId, owner: RuntimeId): Promise<void> {
    const key = sessionKey(owner, id)
    const releaseTranscript = this.retainTranscript(owner, id)
    this.#deleting.add(key)
    const takeBack = this.#expectTakeBack(true)
    try {
      const { undoUntil, warning, worktree } = await this.transport.request('session/remove', { runtime: owner, sessionId: id, removed: true })
      this.#dropRemoved(key, false)
      // Its own for each removal: a deadline left from an earlier one must not close this notice.
      const subject = `removed:${key}:${undoUntil}`
      // What becomes of its worktree is added to this toast later. Put away before then, it is not brought back.
      const growing = worktree && !warning ? { onGone: () => { if (this.#removals.get(key) === subject) this.#removals.delete(key) } } : undefined
      const say = (words: string | undefined, place?: Notice['place']): void => this.resultNotice('info', words ? `Removed from HarnessDesk. ${words}` : 'Removed from HarnessDesk', {
        label: 'Undo',
        ...(undoUntil === null ? {} : { expiresAt: undoUntil }),
        run: () => void this.undoRemoveSession(id, owner),
      }, place, subject, undefined, false, growing)
      // At once: Undo's seconds are running.
      say(warning)
      if (worktree && !warning) this.#removals.set(key, subject)
      this.#settleTakeBack(takeBack, [{ runtime: owner, id }], subject, undoUntil ?? undefined)
      // Nothing on screen points at its worktree any more, so the notice goes on to say what becomes of it.
      if (this.#removals.get(key) === subject) void this.#sayWorktreeLeft(owner, id, subject, undoUntil, say)
    } catch (error) {
      this.resultNotice('error', describe(error))
    } finally { this.#settleTakeBack(takeBack); this.#deleting.delete(key); releaseTranscript() }
  }

  /** Removals whose notice still waits to hear of the worktree, by the subject of that notice. */
  readonly #removals = new Map<SessionKey, string>()

  async #sayWorktreeLeft(runtime: RuntimeId, sessionId: SessionId, subject: string, undoUntil: number | null,
    say: (words: string, place?: Notice['place']) => void): Promise<void> {
    const key = sessionKey(runtime, sessionId)
    const worktree = await this.transport.request('session/worktreeAfterRemove', { runtime, sessionId }).catch(() => null)
    // Taken back, or removed again, while the desk looked.
    if (this.#removals.get(key) !== subject) return
    this.#removals.delete(key)
    if (!worktree || undoUntil !== null && Date.now() >= undoUntil) return
    say(afterRemoveSaid(worktree), worktree.folder === 'goes' ? undefined : this.#inWorktrees(worktree.project))
  }

  async undoRemoveSession(id: SessionId, owner: RuntimeId): Promise<void> {
    const key = sessionKey(owner, id)
    // Undo was pressed, whether or not it succeeds: its toast is gone, and nothing more is added to it.
    this.#removals.delete(key)
    const holding = this.#askedBack([key], true)
    this.#bringBack(id, owner)
    try {
      const { warning } = await this.transport.request('session/remove', { runtime: owner, sessionId: id, removed: false })
      for (const entry of holding) entry.rows.delete(key)
      this.#dropSpentTakeBacks()
      if (warning) this.resultNotice('info', warning)
    }
    catch (error) {
      this.broughtBackShown([key])
      const entry = holding.find(one => this.#takeBacks.includes(one) && one.rows.has(key))
      entry?.going.delete(key)
      // Back already as far as this window has heard, or too late: there is nothing to offer again.
      if (!entry || entry.until !== undefined && Date.now() >= entry.until) return this.resultNotice('error', describe(error))
      entry.subject = `${UNDO_FAILED_SUBJECT}${++this.#undoFailures}`
      this.resultNotice('error', `The removal could not be undone. ${asSentence(describe(error))}`, {
        label: 'Try again',
        ...(entry.until === undefined ? {} : { expiresAt: entry.until }),
        run: () => void this.undoRemoveSession(id, owner),
      }, undefined, entry.subject)
    }
  }

  /**
   * Deletes one conversation where its agent keeps it. Throws on refusal
   * rather than swallowing it: the caller has already shown a confirmation
   * promising the conversation is gone, and must be able to say it is not.
   */
  async deleteSession(id: SessionId, owner: RuntimeId): Promise<SessionDeletion> {
    const key = sessionKey(owner, id)
    const releaseTranscript = this.retainTranscript(owner, id)
    this.#deleting.add(key)
    const outcome = await this.transport
      .request('session/delete', { runtime: owner, sessionId: id })
      .finally(() => { this.#deleting.delete(key); releaseTranscript() })
    // Closed already, as a rule: the removal arrives first (`#deleting`). A
    // host that answered before it said so still leaves this pane to close.
    const pane = panes(this.#snapshot.layout.root).find((entry) => sessionOf(entry) === key)
    if (pane) this.closePane(pane.id)
    // A deleted conversation's reworded tasks go with it. They are keyed by
    // session and nothing else ever reads them again, so left behind they are
    // a preference that only grows and is sent on every state sync.
    this.forgetPlanEdits(key)
    this.#dropRemoved(key, true)
    return outcome
  }

  /**
   * Conversations this window has asked the host to delete, while it waits for
   * the answer. The host tells every window `session/removed` before it
   * answers, this one included, so here the removal is what closes the pane the
   * conversation was in (`#dropRemoved`). It used to empty it, like any other
   * window's, and then `deleteSession` found no pane showing the conversation
   * left to close, and a split kept an empty pane where it had been.
   */
  readonly #deleting = new Set<SessionKey>()

  /**
   * A conversation the host no longer holds — deleted, or opened for a seat
   * and passed over — taken out of this window, whichever window asked for it
   * to go. `session/removed` is all most windows hear of it, so everything here
   * that points at it goes on that alone: its row and its history row, its
   * queue and background tasks, the approvals it was waiting on, and the pane
   * or panel showing it — and with them the focus, which follows the panes.
   * The pane is emptied, and the person decides what goes there; in the window
   * that asked for the delete it is closed, as a delete always closed it
   * (`#deleting`). Nothing is asked of the host for it: the host has already
   * let it go.
   *
   * Recoveries are pruned only when `session/removed` confirms deletion:
   * pass-over can archive a conversation instead. A window that never held it
   * is left exactly as it was — no new snapshot, so nothing on screen draws
   * again for a conversation it never showed.
   */
  #dropRemoved(key: SessionKey, deleted: boolean): void {
    // Notes on its diff wait in this window: Undo and Archive can bring the conversation back.
    if (deleted) { lineNotes.clear(key); this.dismissMissingFromCopy(key); this.#leftArchive(key); this.#forgetTakeBacks([key]) }
    this.#forgetConversationNotices(key)
    if (this.#snapshot.adjacentSession?.key === key) this.closeAdjacentSession()
    const released = this.#releasedTranscripts.get(key)
    const removal = this.#sessionRemovalRevisions.get(key) ?? 0
    // A deletion only owns material from this connection and incarnation.
    // Older or unsequenced observations remain protected as ambiguous orphans.
    const currentOwner = (owner: { connection: number; removal: number }) =>
      deleted && owner.connection === this.#chatConnectionGeneration && owner.removal === removal
    const matchingCapture = (capture: PendingTranscript, base: TranscriptWatermark) => {
      const observed = capture.inspect()
      return !observed.unresolved && observed.watermark?.epoch === base.epoch && observed.watermark.generation === base.generation
    }
    if (released) {
      const { latest, watermark } = released
      if (!currentOwner(released) || latest.epoch !== watermark.epoch || latest.generation !== watermark.generation) this.#releasedOrphans.push(released)
      this.#releasedTranscripts.delete(key)
    }
    const pending = this.#transcriptPending.get(key)
    if (pending) {
      if (!currentOwner(pending) || !matchingCapture(pending.capture, pending.base)) this.#transcriptOrphans.add(pending.capture)
      this.#transcriptPending.delete(key)
    }
    this.#transcriptChange++
    this.#transcriptAuthority.delete(key)
    this.#transcriptCursors.delete(key)
    this.#transcriptReceipts.delete(key)
    this.#transcriptTouches.delete(key)
    // Reads already in flight cannot recreate what the host has confirmed gone.
    this.#transcriptReproof.delete(key)
    this.#retainMovedFolderSession(key, false)
    this.#sessionRemovalRevisions.set(key, (this.#sessionRemovalRevisions.get(key) ?? 0) + 1)
    this.#cancelTerminalOpenings(`session:${key}`)
    const { runtime, id } = splitSessionKey(key)
    this.#historyPageChanges?.set(key, null)
    this.#historyExcluded.add(key)
    this.#historyRows = this.#historyRows.filter(row => sessionKey(row.runtime, row.id) !== key)
    this.#pendingConversationNotices.delete(runtime, id)
    const { sessions, queues, tasks, history, historyIdentity, approvals } = this.#snapshot
    const shown = panes(this.#snapshot.layout.root).filter((pane) => sessionOf(pane) === key)
    const docked = mountedViewsIn(this.#snapshot.workbench).filter(
      (entry) => entry.mounted.view.kind === 'conversation' && entry.mounted.view.session === key,
    )
    const listed = history.some((entry) => sessionKey(entry.runtime, entry.id) === key)
    const known = historyIdentity.some((entry) => sessionKey(entry.runtime, entry.id) === key)
    const waiting = approvals.some((entry) => entry.key === key)
    const held = sessions.has(key) || queues.has(key) || tasks.has(key) || listed || known || waiting ||
      shown.length > 0 || docked.length > 0 ||
      this.#snapshot.workbench.frameSubjects[`session:${key}`] !== undefined ||
      this.#snapshot.workbench.frameTools[`session:${key}`] !== undefined ||
      (deleted && (this.drafts.live(key) !== null || this.drafts.recoverable(key).length > 0))
    const navigation = this.#withoutSessionHistory(key)
    const historyChanged = JSON.stringify(navigation) !== JSON.stringify(this.#snapshot.workbench.navigation)
    if (!held && !historyChanged) return
    // Where it was on screen first, so the focus moves with the panes rather
    // than being left on a conversation nothing can open any more.
    const closing = this.#deleting.has(key)
    for (const pane of shown) {
      const layout = this.#snapshot.layout
      this.#setLayout(closing ? closePaneIn(layout, pane.id) : showIn(layout, pane.id, emptyView()))
    }
    for (const entry of docked) this.#setWorkbench(undockIn(this.#snapshot.workbench, entry.mounted.id))
    const retained = forgetFrameSubject(this.#snapshot.workbench, `session:${key}`)
    if (retained !== this.#snapshot.workbench || historyChanged) this.#setWorkbench({ ...retained, navigation: this.#withoutSessionHistory(key) })
    const nextSessions = new Map(sessions)
    const nextQueues = new Map(queues)
    const nextTasks = new Map(tasks)
    nextSessions.delete(key)
    nextQueues.delete(key)
    nextTasks.delete(key)
    if (deleted) {
      this.drafts.forget(key)
      this.queueEdits.delete(key)
    }
    this.#patch({
      sessions: nextSessions,
      queues: nextQueues,
      tasks: nextTasks,
      history: listed ? history.filter((entry) => sessionKey(entry.runtime, entry.id) !== key) : history,
      historyIdentity: known ? historyIdentity.filter((entry) => sessionKey(entry.runtime, entry.id) !== key) : historyIdentity,
      approvals: waiting ? approvals.filter((entry) => entry.key !== key) : approvals,
    })
  }

  readonly #sessionRenames = new Map<SessionKey, { requested: number; pending: number; applied: number }>()

  async renameSession(title: string, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    const lineage = this.#snapshot.conversationLineages.get(key)
    const members = new Set(lineage?.segments.map(segmentKey) ?? [key])
    const first = lineage?.segments[0]
    const owner = first ? segmentKey(first) : key
    const renames = this.#sessionRenames.get(owner) ?? { requested: 0, pending: 0, applied: 0 }
    this.#sessionRenames.set(owner, renames)
    const order = ++renames.requested
    renames.pending++
    try {
      await this.#withTranscriptOwner(owner, () => this.transport.request('session/setTitle', { ...address(owner), title }))
      // The host has already kept the newer accepted name when an older reply arrives last.
      if (order < renames.applied) return
      renames.applied = order
      const name = title.trim() || null, called = { title: name, ...(name ? { named: true as const } : {}) }
      let sessions: Map<SessionKey, Session> | undefined
      for (const member of members) {
        const open = this.#snapshot.sessions.get(member)
        if (!open) continue
        sessions ??= new Map(this.#snapshot.sessions)
        sessions.set(member, titledAs(open, called))
      }
      if (sessions) this.#patch({ sessions })
      const rows = this.#snapshot.historyIdentity.filter(row => members.has(sessionKey(row.runtime, row.id)))
      if (rows.length) this.#changeHistory(rows.map(row => titledAs(row, called)))
      // Search keeps its membership and order while it is open. Its copy of
      // a renamed row still needs the accepted name, including in the header.
      if (this.#historyQuery) {
        const history = this.#snapshot.history.map(row => members.has(sessionKey(row.runtime, row.id)) ? titledAs(row, called) : row)
        this.#patch({ history })
      }
    } catch (error) {
      this.resultNotice('error', describe(error))
    } finally {
      if (--renames.pending === 0) this.#sessionRenames.delete(owner)
    }
  }

  /**
   * The limits the host holds a conversation to, asked of it. The host lays a view over a conversation's settings only where there is
   * something to say, so a conversation nothing limits is announced with none, and this is how a window learns that it may be limited.
   * Null when the host cannot say: the person is told nothing, and nothing is offered.
   */
  async grantView(runtime: RuntimeId, id: SessionId): Promise<GrantView | null> {
    try {
      return await this.transport.request('session/grant', { runtime, sessionId: id })
    } catch {
      return null
    }
  }

  /**
   * Sets or clears a conversation's limits; the host answers with what it now holds. The window reads them from settings, and asks for
   * them (`grantView`) where none are announced.
   */
  async setGrant(runtime: RuntimeId, id: SessionId, grant: CapabilityGrant | null): Promise<void> {
    try {
      await this.transport.request('session/grant/set', { runtime, sessionId: id, grant })
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  // -------------------------------------------------------------------- panes

  /** Makes a pane the target of the composer, the shortcuts and the commands. */
  focusPane(paneId: PaneId): void {
    // Working in the split tree is working in the main area: a docked panel
    // that still claimed the focus would keep the sidebar pointed at its own
    // conversation while you typed into a different one.
    const workbench = this.#snapshot.workbench
    this.#setWorkbench(focusViewIn({ ...workbench, main: focusPaneIn(workbench.main, paneId) }, null))
  }

  /** Gives one tool pane the whole pane area; `collapsePane` hands it back. */
  expandPane(paneId: PaneId): void {
    this.#setLayout(expandIn(this.#snapshot.layout, paneId))
  }

  collapsePane(): void {
    this.#setLayout(collapseIn(this.#snapshot.layout))
  }

  /**
   * Closes a pane. A conversation is detached from the runtime but its
   * transcript stays on disk and in the sidebar; a terminal's process is
   * killed, because nothing else would ever see its output again.
   */
  closePane(paneId: PaneId, options: { readonly endWork?: boolean; readonly returnToPrevious?: boolean } = {}): void {
    const pane = findPane(this.#snapshot.layout, paneId)
    if (pane) this.#release(pane.view, options)
    this.#setLayout(closePaneIn(this.#snapshot.layout, paneId))
    const focused = findPane(this.#snapshot.layout, this.#snapshot.layout.focused)
    if (pane?.view.kind !== 'conversation' || focused?.view.kind !== 'conversation' || focused.view.session) return
    // The person's own close (⌘W) of the last conversation goes back to the
    // work they were in before it, as Back would, rather than to a blank
    // draft. The draft is where history runs out.
    const previous = this.#snapshot.workbench.navigation.back.at(-1)
    const closed = pane.view.session
    if (options.returnToPrevious && closed && previous?.kind === 'work'
      && (previous.view.kind === 'room' || (previous.view.session !== null && previous.view.session !== closed))) {
      void this.navigateBack()
      return
    }
    // Otherwise the fresh draft left in its place is a new session like any
    // other: it starts on the default (#2421).
    this.#returnToDefault()
  }

  /**
   * A new session runs as the default: an agent picked for the last draft
   * alone, or the one a hand-off moved its chat to, was for that chat, not
   * the next one (#2421). Called where a fresh draft appears (`newDraft`,
   * never the hand-off's own draft), never when a conversation is sent, so
   * an open conversation's own catalogue is left as it is.
   */
  #returnToDefault(): void {
    const fallback = this.#snapshot.defaultRuntime
    // A default the roster no longer lists is not gone back to; before the
    // roster is known, the saved default is what the window starts on anyway.
    const listed = this.#snapshot.runtimes.length === 0 || this.#snapshot.runtimes.some((entry) => entry.id === fallback)
    if (fallback && fallback !== this.#snapshot.activeRuntime && listed) {
      void this.selectRuntime(fallback, { thisChat: true, goingBack: true })
    }
  }

  /**
   * Lets go of what a view held open. A conversation's turn in flight runs on:
   * closing its pane is "out of the way", never a stop, so the host lets the
   * conversation go once its work ends. `endWork` is for the desk's own closes
   * that mean the conversation is over, such as its folder going away.
   */
  #release(view: PaneView, options: { readonly endWork?: boolean } = {}): void {
    if (view.kind === 'conversation' && view.session) {
      const { runtime, id } = splitSessionKey(view.session)
      const releaseTranscript = this.retainTranscript(runtime, id)
      void this.transport.request('session/close', { ...address(view.session), ...(options.endWork ? {} : { keepWorking: true }) })
        .then(() => { releaseTranscript(); this.#scheduleTranscriptPressure() }, () => { releaseTranscript() })
    }
    if (view.kind === 'terminal') {
      void this.transport.request('terminal/close', { terminalId: view.terminalId }).catch(() => {})
    }
    // Closing the panel is "I need the room", not "throw these pages away":
    // the tabs are kept and the next open brings them back. Only a tab's own
    // × discards a page, which is the one gesture that says so.
    if (view.kind === 'browser') this.#closedBrowsers.set(view.profile ?? 'default', view)
  }

  /** The tabs the browser had when its pane last closed; see `#release`. */
  readonly #closedBrowsers = new Map<string, BrowserView>()

  // -------------------------------------------------------------------- tools

  /**
   * Opens a file where its definition says a file goes — the right-hand edge.
   *
   * It used to be a pane in the middle, which is where every tool lived before
   * the panel system. The registry says `mounts: ['right', 'bottom']` and the
   * middle is a two-valued slot; the two disagreeing was not a harmless
   * difference of opinion, because `readWorkbench` believes the registry: a
   * file opened into the middle came back on the next launch as a tab in the
   * right panel, having moved itself overnight with nobody's hand on it.
   *
   * `split` remains accepted for command compatibility; files use the fixed right panel.
   */
  openFile(path: string, options: { readonly split?: Split['direction'] | null } = {}): void {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    const view: PaneView = { kind: 'file', path, runtime }
    this.openDefaultView(view)
  }

  /**
   * The plane, made visible.
   *
   * A plugin that opened a file expects to see it, and the plane arrives
   * whole on every change — including on connect, and again every time any
   * mark moves. So this opens a pane only for documents this window has not
   * already opened: without that, a linter re-decorating on each keystroke
   * would fight the person for the focused pane several times a second.
   *
   * Documents leaving the plane are deliberately *not* closed. A plugin
   * clearing its marks has finished with a file; the person reading it has
   * not, and a pane that vanished under them would be the app taking
   * something away that they, not the plugin, had been given.
   */
  #shownFromPlane = new Set<string>()

  #showEditorPlane(documents: readonly EditorDocument[]): void {
    // A pane is keyed by `(runtime, path)`, so with no runtime yet there is
    // nothing to open *into*. This is the ordinary case on connect — the
    // plane and the sync arrive in the same breath and the plane can win —
    // so it returns without marking anything, and `connect` projects again
    // once the runtimes are known. Marking first was the bug: a document
    // recorded as shown before the open succeeded was never shown at all.
    if (!this.#snapshot.activeRuntime) return
    const live = new Set(documents.map((document) => document.path))
    // Forget the ones that closed, so a later re-open shows again.
    for (const path of [...this.#shownFromPlane]) {
      if (!live.has(path)) this.#shownFromPlane.delete(path)
    }
    for (const document of documents) {
      if (this.#shownFromPlane.has(document.path)) continue
      this.#shownFromPlane.add(document.path)
      /* Already on screen from the person's own navigation: mark it seen and
         leave the layout alone.
         Both places, because a file is docked now and not a pane — a read of
         `layout.root` alone could never be true, so every plane push counted an
         open file as unseen and re-opened it, taking the panel's active tab
         from whatever the person had moved to. `#roomToShow` and
         `#closeViewsOf` ask the same question the same way. */
      const open = [
        ...panes(this.#snapshot.layout.root).map((pane) => pane.view),
        ...mountedViewsIn(this.#snapshot.workbench).map((entry) => entry.mounted.view),
      ].some((view) => view.kind === 'file' && view.path === document.path)
      if (!open) this.openFile(document.path)
    }
  }

  /** What a plugin marked on one file, for the pane that draws it. */
  decorationsFor(path: string): readonly UiDecoration[] {
    return this.#snapshot.editorPlane.find((document) => document.path === path)?.decorations ?? []
  }

  /**
   * What the person did in an editor, on its way to whichever plugin drains it.
   *
   * Fire-and-forget: a keystroke must not wait on the host, and there is
   * nothing here to recover from if the report is lost — the next one carries
   * the same news.
   */
  reportEditor(event: EditorEvent): void {
    void this.transport.request('editor/report', { event }).catch(() => {})
  }

  /** And a preview, for the same reasons — see `openFile`. */
  openPreview(path: string, options: { readonly split?: Split['direction'] | null } = {}): void {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    const view: PaneView = { kind: 'preview', path, runtime }
    this.openDefaultView(view)
  }

  /**
   * The repository's history, beside the conversation. Keyed by the
   * repository's top level, asked of the host first — a conversation in a
   * subfolder and one at the root are the same project, and should land in
   * the same pane. A folder outside git still opens: the pane is where
   * "not a repository" is said.
   */
  /** The latest history the person asked for; older round trips stand down. */
  #gitHistoryIntent = 0

  /**
   * One room's board, as a pane.
   *
   * No round trip: every room's state is already in the snapshot the host
   * pushes, so unlike `openGitHistory` there is nothing to resolve and no race
   * to guard.
   */
  requestTeamFrame(room: string, page: 'board' | 'run' | 'receipt', runView?: 'timeline' | 'flow', decision?: number): void {
    this.openTeamRoom(room)
    this.#teamFrameSerial = Math.max(this.#teamFrameSerial, ...Object.values(this.#snapshot.teamFrameRequests).map(one => one.serial)) + 1
    this.#patch({ teamFrameRequests: { ...this.#snapshot.teamFrameRequests,
      [room]: { serial: this.#teamFrameSerial, page, ...(runView ? { runView } : {}), ...(decision !== undefined ? { decision } : {}) } } })
  }
  /**
   * A Team, opened at the decision it waits on: a Side by side choice opens its picker, any other card its place on
   * the board, whose menu answers it. An Inbox alert naming a card used to open the Team's Chat and leave the person
   * to find the card (UX round 12-15).
   */
  openTeamDecision(room: string, card: number): void {
    this.requestTeamFrame(room, 'board', undefined, card)
  }
  /**
   * A Team, opened at whatever it waits on the person for when that is a decision, else as it opens: the Inbox's live
   * Needs you row said "Card #3 is yours to answer" and opened the Team wherever it was, Chat included (sam-45). A Run
   * not read yet is read first; the decision then opens only if the person is still on that Team.
   */
  async openTeamWaiting(room: string): Promise<void> {
    const now = waitingDecisionOf(room, this.#snapshot)
    if (now !== null) return this.openTeamDecision(room, now)
    const stalled = () => goalRunOf(room, this.#snapshot.goals.get(room), this.#snapshot.flowExecutions)?.state === 'stalled'
    if (stalled()) return this.requestTeamFrame(room, 'run')
    this.openTeamRoom(room)
    await this.loadTeamRuns(room).catch(() => {})
    const card = waitingDecisionOf(room, this.#snapshot)
    if (this.workSubject() !== `team:${room}`) return
    if (card !== null) this.openTeamDecision(room, card)
    else if (stalled()) this.requestTeamFrame(room, 'run')
  }
  /** Synchronous compare-and-consume: an old component cannot acknowledge a newer opener. */
  consumeTeamFrame(room: string, serial: number): boolean {
    if (this.#snapshot.teamFrameRequests[room]?.serial !== serial) return false
    const { [room]: _request, ...teamFrameRequests } = this.#snapshot.teamFrameRequests
    this.#patch({ teamFrameRequests })
    return true
  }
  openTeamBoard(room?: string): void {
    const base = this.#roomToShow(room)
    if (base) this.requestTeamFrame(base, 'board')
  }

  /**
   * Which room a "show me the board" with no argument means.
   *
   * The room being read, then the one the active conversation is a member of,
   * and otherwise nothing. It deliberately does *not* fall back to a folder
   * the way this used to: a project can hold several rooms, so a folder no
   * longer names one, and inventing a room to satisfy a menu item would open
   * a board nobody made. When there is no room to mean, the command does
   * nothing and the sidebar is where one gets started.
   */
  #roomToShow(room?: string): string | undefined {
    if (room) return room
    /* Both places a room can be on screen, not one.
       A room takes the middle and a board takes an edge — since the board
       stopped opening as a pane, reading only `layout.root` made the one
       surface that names a room invisible to the question "which room do you
       mean". A person with that board open, in a conversation belonging to no
       room, asked for the room and got silence with the answer beside them.
       `#closeViewsOf` reads both; so does this. */
    const held = [
      ...panes(this.#snapshot.layout.root).map((pane) => pane.view),
      ...mountedViewsIn(this.#snapshot.workbench).map((entry) => entry.mounted.view),
    ].find((view) => view.kind === 'room' || view.kind === 'board')
    if (held) return (held as { room: string }).room
    const mine = this.#snapshot.activeSessionKey
    if (!mine) return undefined
    for (const state of this.#snapshot.teams.values()) {
      if (state.members.includes(mine)) return state.id
    }
    return undefined
  }

  /**
   * The team room, as a pane. Same keying and the same absence of a round
   * trip as `openTeamBoard` — the channel is already in the snapshot.
   */
  openTeamRoom(room?: string, chatMember?: SessionKey): void {
    const base = this.#roomToShow(room)
    if (!base) return
    // Like a conversation: a room is a place to go, the one on screen included.
    this.closeFloatingSidebar()
    // Before the conversation, not after it: sessions on the left, the room in
    // the middle, the thread you are reading on the right.
    this.#selectWork({ kind: 'room', room: base }, chatMember)
  }

  openGitHistory(root?: string): void {
    const base =
      root ??
      (this.#snapshot.activeSessionKey
        ? this.#snapshot.sessions.get(this.#snapshot.activeSessionKey)?.cwd
        : undefined) ??
      this.#snapshot.workspace?.path
    if (!base) return
    // Two opens in quick succession race their `git/status` round trips;
    // only the latest may place the pane, or the slower answer re-points it
    // at the repository the person already left.
    const intent = ++this.#gitHistoryIntent
    void this.transport
      .request('git/status', { root: base })
      .then((status) => {
        if (intent !== this.#gitHistoryIntent) return
        this.openDefaultView({ kind: 'git', root: status?.root ?? base })
      })
      .catch(() => {
        if (intent !== this.#gitHistoryIntent) return
        this.openDefaultView({ kind: 'git', root: base })
      })
  }

  #activeBrowserProfile(): string | null {
    const key = this.#snapshot.activeSessionKey
    if (!key) return null
    const { runtime, id } = splitSessionKey(key)
    return sessionBrowserProfile(runtime, id)
  }

  /** The browser pane, if one is open for the requested profile. */
  /**
   * The browser, wherever it is docked.
   *
   * It used to look only in the split tree, which is what made the browser
   * main-only: every tab verb below is addressed by id, and an id from a panel
   * strip is not a pane id. Both are strings and both are found here, so the
   * verbs stopped caring — which is what let the browser take the right-hand
   * edge, where a page being *referred to* belongs.
   */
  #browserPane(profile: string | null = null): { readonly id: string; readonly view: BrowserView } | null {
    const found = findViewIn(this.#snapshot.workbench, browserView(BLANK, profile))
    if (!found) return null
    const id = found.area === 'main' ? found.pane : found.mounted.id
    const view = viewAt(this.#snapshot.workbench, id)
    return view?.kind === 'browser' ? { id, view } : null
  }

  /**
   * A subject's browser intent says the right panel is open on it. With the
   * browser gone — its last tab closed, or an agent closing it — that intent
   * outlived the view and drew an empty panel a third of the window wide.
   */
  #withoutEmptyBrowserIntent(before: Workbench, after: Workbench, id: string): Workbench {
    // Only a view in the right dock has an intent: a browser in the main split
    // has no owner here, and `closePane` never touches `frameTools`.
    const owner = before.toolOwners[id]
    const intent = owner ? after.frameTools[owner] : undefined
    if (!owner || intent?.tool !== 'browser') return after
    const holds = dockViews(after.right).some(one => one.view.kind === 'browser' && after.toolOwners[one.id] === owner)
    // Even a collapsed intent goes: toggling the panel would flip it back to
    // open on a browser that no longer exists.
    return holds ? after : { ...after, frameTools: { ...after.frameTools, [owner]: { ...intent, tool: 'details', mode: 'details', open: false, expanded: false } } }
  }

  readonly #browserTileRegistry = new BrowserTileRegistry()

  mountBrowserTile(profile: string | null, mount: BrowserTileMount): () => void {
    return this.#browserTileRegistry.mount(profile, mount, browserTiles => this.#patch({ browserTiles }))
  }

  #frontBrowserTile(profile: string | null): boolean {
    const tile = this.#snapshot.browserTiles.get(browserProfileKey(profile))
    if (!tile) return false
    const room = viewAt(this.#snapshot.workbench, tile.paneId)
    if (room?.kind !== 'room') return false
    tile.focus?.()
    this.setRoomSideBySide(tile.paneId, focusTile(fromStored(room.sideBySide, room.watching), tile.key))
    this.revealView(tile.paneId)
    if (this.#snapshot.layout.expanded !== null && this.#snapshot.layout.expanded !== tile.paneId) this.#setLayout(collapseIn(this.#snapshot.layout))
    if (this.#snapshot.workbench.zoom && !areaVisibleIn(this.#snapshot.workbench, areaOfMount(this.#snapshot.workbench, tile.paneId))) this.unzoomPanel()
    return true
  }

  /** Applies a change to the browser's view, wherever it is mounted. */
  #patchBrowser(id: string, change: (view: BrowserView) => BrowserView | null): void {
    const current = viewAt(this.#snapshot.workbench, id)
    if (current?.kind !== 'browser') return
    const next = change(current)
    if (next === null) {
      this.#setWorkbench(this.#withoutEmptyBrowserIntent(this.#snapshot.workbench, removeAtIn(this.#snapshot.workbench, id), id))
      return
    }
    if (next !== current) this.#setWorkbench(replaceViewIn(this.#snapshot.workbench, id, next))
  }

  /**
   * Remembers which members a room has up as columns.
   *
   * The room is in the middle, and the middle is a slot: opening anything else
   * replaces it and unmounts the pane. While this lived in the pane's own
   * state, an arrangement of two transcripts was thrown away by the next
   * click, and Back returned an empty room — which defeats the point of Back,
   * since the slot is exactly what Back exists to compensate for. On the view
   * it rides in the workbench, which is persisted per workspace.
   */
  setTeamFramePage(room: string, framePage: TeamFramePage, chatLayout?: TeamChatLayout): void {
    const pane = panes(this.#snapshot.workbench.main.root).find(one => one.view.kind === 'room' && one.view.room === room)
    if (pane?.view.kind !== 'room') return
    const { chatMember: _chatMember, ...current } = pane.view
    if (pane.view.chatMember === undefined && current.framePage === framePage && (chatLayout === undefined || current.chatLayout === chatLayout)) return
    this.#setWorkbench(replaceTeamPayload(this.#snapshot.workbench, pane.id, { ...current, framePage, ...(chatLayout ? { chatLayout } : {}) }))
  }

  /** Opens one Team member's Chat while keeping the Team tab in the one Back history. */
  openTeamMemberChat(room: string, member: SessionKey): void {
    const pane = panes(this.#snapshot.workbench.main.root).find(one => one.view.kind === 'room' && one.view.room === room)
    if (pane?.view.kind !== 'room') return
    const view = { ...pane.view, framePage: 'room' as const, chatLayout: 'thread' as const, chatMember: member }
    const workbench = replaceTeamPayload(this.#snapshot.workbench, pane.id, view)
    const navigation = visitDestination(this.#snapshot.workbench.navigation, destinationOf(view))
    this.#setWorkbench({ ...workbench, navigation })
  }

  setRoomWatching(id: string, watching: readonly SessionKey[]): void {
    const current = viewAt(this.#snapshot.workbench, id)
    if (current?.kind !== 'room') return
    const before = current.watching ?? []
    if (before.length === watching.length && before.every((key, at) => key === watching[at])) return
    this.#setWorkbench(
      replaceTeamPayload(this.#snapshot.workbench, id, { ...current, watching: [...watching] }),
    )
  }

  /** The room's Side by side tiles, written back to its view as they change. */
  setRoomSideBySide(id: string, state: SideBySideState): void {
    const current = viewAt(this.#snapshot.workbench, id)
    if (current?.kind !== 'room') return
    const next = toStored(state)
    if (JSON.stringify(current.sideBySide ?? null) === JSON.stringify(next ?? null)) return
    const { sideBySide: _old, ...rest } = current
    this.#setWorkbench(replaceTeamPayload(this.#snapshot.workbench, id, next ? { ...rest, sideBySide: next } : rest))
  }

  /**
   * Opens the browser pane, at `url` when given, else where it last was.
   * One browser per layout, several tabs inside it.
   *
   * A URL goes to the driven tab. Explicit opens reveal its recorded work;
   * the desktop shell marks agent opens as driven so updating a retained
   * browser cannot replace the destination the person is reading.
   */
  openBrowser(
    url?: string,
    options: { readonly split?: Split['direction'] | null; readonly profile?: string | null; readonly driven?: boolean } = {},
  ): void {
    const workbench = this.#snapshot.workbench
    const subject = fixedSubject(workbench.main)
    const selected = activeView(workbench.right)
    // The Browser button brings back this chat's existing page, even when
    // that page was opened before the chat switched agents.
    const kept = options.profile === undefined && !options.driven && !url && subject
      ? [selected, ...dockViews(workbench.right)].find(one => one?.view.kind === 'browser' && workbench.toolOwners[one.id] === subject)
      : undefined
    const profile = options.profile !== undefined ? options.profile
      : kept?.view.kind === 'browser' ? kept.view.profile ?? null : this.#activeBrowserProfile()
    if (profile !== null && !isBrowserProfile(profile)) {
      throw new Error('Invalid browser profile.')
    }
    const existing = this.#browserPane(profile)
    // The page goes to the driven tab. A person's open shows it; an agent's
    // leaves the person on the tab they chose (`frontDrivenTab`).
    const sendDriven = (view: BrowserView): BrowserView => {
      if (!url) return view
      const driven = drivenBrowserTab(view)
      return frontDrivenTab(patchBrowserTab(view, driven.id, { url }), !options.driven)
    }
    // An open the person made — the globe, a link, a command — makes the
    // browser theirs; only the shell's own opens (`driven`) leave it the agent's.
    const claim = (view: BrowserView): BrowserView => (options.driven ? view : claimBrowser(view))
    if (existing) {
      if (url || !options.driven) this.#patchBrowser(existing.id, (view) => claim(url ? sendDriven(view) : view))
      if (options.driven) this.focusDrivenBrowserTab(profile)
      else if (!this.#frontBrowserTile(profile)) this.revealView(existing.id)
      return
    }
    // A closed panel gets its pages back — including when it is an agent
    // reopening it, which then navigates the driven tab as usual rather
    // than landing on top of whatever the person was reading.
    const restored = this.#closedBrowsers.get(profile ?? 'default')
    this.#closedBrowsers.delete(profile ?? 'default')
    const view = claim(sendDriven(restored ?? browserView(BLANK, profile)))
    // A first tool open can arrive for a background conversation. Its browser
    // belongs to that conversation, even while the person keeps reading another.
    const owner = profile && browserProfileSession(profile)
    const ownerKey = owner ? sessionKey(owner.runtime, owner.sessionId) : null
    const browserSubject = ownerKey ? `session:${ownerKey}` : null
    const before = this.#snapshot.workbench
    const current = fixedSubject(before.main)
    const background = browserSubject !== null && browserSubject !== current
    const preserve = background || before.navigation.current.kind !== 'work' || rightPanelDrawn(before) ||
      before.zoom !== null || before.main.expanded !== null || (current !== null && before.frameTools[current]?.tool === 'browser')
    if (options.driven && preserve) {
      const scope = background ? before.frameSubjects[browserSubject] ?? {
        paneId: before.main.focused, view: { kind: 'conversation' as const, session: ownerKey },
      } : undefined
      const main = scope
        ? { root: { kind: 'pane' as const, id: scope.paneId, view: scope.view }, focused: scope.paneId, expanded: null }
        : before.main
      let admitted = admitFixedTool({ ...before, main }, view)
      if (admitted) {
        const active = activeView(before.right)
        if (active) admitted = activateIn(admitted, 'right', active.id)
        this.#setWorkbench({ ...admitted, main: before.main, navigation: before.navigation, focus: before.focus,
          frameTools: before.frameTools, right: { ...admitted.right, collapsed: before.right.collapsed } })
      }
    } else {
      // Legacy split arguments normalize to the fixed right panel.
      this.openDefaultView(view)
    }
    if (!options.driven) this.#frontBrowserTile(profile)
  }

  /**
   * Opens a view where its definition says it belongs.
   *
   * `mounts[0]` is the default area, so "where does this go" is answered once,
   * in `panels/builtins.tsx`, rather than at each of the dozen call sites that
   * open something.
   */
  openDefaultView(view: PaneView): void {
    if ((view.kind !== 'conversation' && toolOf(view.kind)) || view.kind === 'board' || view.kind === 'run-steps') { this.showViewIn('right', view); return }
    if (view.kind === 'terminal') { this.showViewIn('bottom', view); return }
    const area = defaultArea(view)
    if (area) {
      this.showViewIn(area, view)
      return
    }
    /* A kind the registry has not been told about — which in practice means
       the built-ins were never imported. It used to fall through to a split,
       so a registry that had not loaded produced the one arrangement the rules
       forbid rather than a visible failure. Main is a slot either way. */
    this.#showOnly(view)
  }

  /**
   * Readies the driven tab before tools act, without changing unrelated work.
   * The tab is selected only while the browser is not the person's, or when
   * `force` says the person is meant to look (a hand-off): a person reading
   * another tab keeps it, and the driven one paints behind it.
   */
  focusDrivenBrowserTab(profile: string | null = null, options: { readonly force?: boolean } = {}): void {
    const front = (view: BrowserView): BrowserView => frontDrivenTab(view, options.force)
    const pane = this.#browserPane(profile)
    if (!pane) return
    if (options.force && this.#snapshot.workbench.navigation.current.kind === 'work' && this.#frontBrowserTile(profile)) {
      this.#patchBrowser(pane.id, front)
      return
    }
    const workbench = this.#snapshot.workbench
    const owner = workbench.toolOwners[pane.id]
    if (!options.force || workbench.navigation.current.kind !== 'work' || (owner && owner !== fixedSubject(workbench.main))) {
      // Retained native layers keep their layout box offscreen. An agent
      // can select its driven tab without changing the person's destination.
      this.#patchBrowser(pane.id, front)
      return
    }
    this.revealView(pane.id)
    // A browser hidden behind another pane's expansion cannot paint, and a
    // frozen webview screenshots as a stale frame — the tools are about to
    // look, so the expansion ends first.
    const { expanded } = this.#snapshot.layout
    if (expanded !== null && expanded !== pane.id) this.#setLayout(collapseIn(this.#snapshot.layout))
    // A zoom on some other area hides this one just as completely as an
    // expanded pane did, and for the tools' purposes the effect is the same:
    // a hidden webview stops painting and screenshots as a stale frame.
    const zoom = this.#snapshot.workbench.zoom
    if (zoom && !areaVisibleIn(this.#snapshot.workbench, areaOfMount(this.#snapshot.workbench, pane.id))) {
      this.unzoomPanel()
    }
    this.#patchBrowser(pane.id, front)
  }

  /** Records where a tab is now, so the layout restores there. */
  noteBrowserUrl(paneId: PaneId, tabId: string, url: string): void {
    this.#patchBrowser(paneId, (view) =>
      view.tabs.find((tab) => tab.id === tabId)?.url === url ? view : patchBrowserTab(view, tabId, { url }),
    )
  }

  /** The person used this browser through its chrome: it is theirs. */
  claimBrowser(paneId: PaneId): void {
    this.#patchBrowser(paneId, (view) => claimBrowser(view))
  }

  /**
   * An address the person typed or a server they opened: the page goes there,
   * and the browser is theirs. The last page's title goes with it, so the tab
   * is called by the new address until the new page names itself, rather than
   * "New tab" or the page it has left (UX round 12-15).
   */
  navigateBrowserTab(paneId: PaneId, tabId: string, url: string): void {
    this.#patchBrowser(paneId, (view) => claimBrowser(patchBrowserTab(view, tabId,
      view.tabs.find((tab) => tab.id === tabId)?.url === url ? { url } : { url, title: '' })))
  }

  /** Records what a page calls itself, which is what the tab strip shows. */
  noteBrowserTitle(paneId: PaneId, tabId: string, title: string): void {
    this.#patchBrowser(paneId, (view) =>
      view.tabs.find((tab) => tab.id === tabId)?.title === title ? view : patchBrowserTab(view, tabId, { title }),
    )
  }

  /**
   * A tab the person added makes the browser theirs. One a page opened
   * (`target=_blank`, `window.open`, handed back by the shell) does not: an
   * agent's page can open those on its own, and using a page's content was
   * never what marks a browser the person's.
   */
  newBrowserTab(paneId: PaneId, url?: string, options: { fromPage?: boolean } = {}): void {
    this.#patchBrowser(paneId, (view) => {
      const added = addBrowserTab(view, url ?? BLANK)
      return options.fromPage ? added : claimBrowser(added)
    })
  }

  selectBrowserTab(paneId: PaneId, tabId: string): void {
    this.#patchBrowser(paneId, (view) => (view.active === tabId ? view : claimBrowser({ ...view, active: tabId })))
  }

  /**
   * Pages closed by their own ×, newest first — what ⌘⇧T puts back. Bounded,
   * because this is an undo for a slip, not a second history.
   */
  readonly #closedTabs = new Map<string, BrowserTab[]>()

  /** Puts back the last tab closed by its ×, on the page it was on. */
  reopenClosedBrowserTab(paneId: PaneId): void {
    const view = viewAt(this.#snapshot.workbench, paneId)
    if (view?.kind !== 'browser') return
    const last = this.#closedTabs.get(view.profile ?? 'default')?.pop()
    if (!last) return
    this.#patchBrowser(paneId, (view) => claimBrowser(addBrowserTab(view, last.url)))
  }

  get hasClosedBrowserTabs(): boolean {
    return this.hasClosedBrowserTabsFor(this.#activeBrowserProfile())
  }

  /**
   * Whether a pane of this profile has a closed page to put back. A pane reads
   * its own profile: `reopenClosedBrowserTab` pops from there. The cache is not
   * in the snapshot, but every change to it comes with a change to the view
   * (a tab closed, a tab put back), which is what re-renders the pane.
   */
  hasClosedBrowserTabsFor(profile: string | null): boolean {
    return (this.#closedTabs.get(profile ?? 'default')?.length ?? 0) > 0
  }

  /** Closing the last tab closes the pane, the way closing a window's last tab does. */
  closeBrowserTab(paneId: PaneId, tabId: string): void {
    // Wherever the browser is mounted. Looked up in the split tree alone,
    // this found nothing once the browser lived on the right, and ⌘⇧T had
    // nothing to put back for as long as that lasted.
    const closing = viewAt(this.#snapshot.workbench, paneId)
    if (closing?.kind === 'browser') {
      const tab = closing.tabs.find((entry) => entry.id === tabId)
      if (tab && tab.url !== BLANK) {
        const key = closing.profile ?? 'default'
        this.#closedTabs.set(key, [...(this.#closedTabs.get(key) ?? []).slice(-9), tab])
      }
    }
    // Closing a tab of someone else's pane is the person's doing; the last
    // tab takes the pane with it, so there is nothing left to mark.
    this.#patchBrowser(paneId, (view) => {
      const next = removeBrowserTab(view, tabId)
      return next && claimBrowser(next)
    })
    // That last tab was closed on purpose, so unlike closing the panel there
    // is nothing to bring back — `#release` will have kept it otherwise.
    if (closing?.kind === 'browser' && !this.#browserPane(closing.profile ?? null)) {
      this.#closedBrowsers.delete(closing.profile ?? 'default')
    }
  }

  /** Drags a tab along the strip, as every browser lets you. */
  moveBrowserTab(paneId: PaneId, tabId: string, to: number): void {
    this.#patchBrowser(paneId, (view) => claimBrowser(moveBrowserTab(view, tabId, to)))
  }

  duplicateBrowserTab(paneId: PaneId, tabId: string): void {
    this.#patchBrowser(paneId, (view) => claimBrowser(duplicateBrowserTab(view, tabId)))
  }

  /** "Close other tabs" and "Close tabs to the right", from a tab's own menu. */
  closeOtherBrowserTabs(paneId: PaneId, tabId: string, options: { readonly toTheRight?: boolean } = {}): void {
    this.#patchBrowser(paneId, (view) => {
      const index = view.tabs.findIndex((tab) => tab.id === tabId)
      if (index === -1) return view
      return claimBrowser(keepBrowserTabs(view, (tab, at) => (options.toTheRight ? at <= index : tab.id === tabId)))
    })
  }

  /** Hands the tools a different tab. Exactly one tab carries the mark. */
  setBrowserDriven(paneId: PaneId, tabId: string): void {
    this.#patchBrowser(paneId, (view) =>
      view.driven === tabId || !view.tabs.some((tab) => tab.id === tabId) ? view : { ...view, driven: tabId },
    )
  }

  setBrowserDevice(paneId: PaneId, tabId: string, device: BrowserDevice): void {
    this.#patchBrowser(paneId, (view) => claimBrowser(patchBrowserTab(view, tabId, { device, pageSize: undefined })))
  }

  setBrowserPageSize(paneId: PaneId, tabId: string, size: BrowserPageSize | null): void {
    this.#patchBrowser(paneId, (view) => view.driven === tabId
      ? patchBrowserTab(view, tabId, { pageSize: size ?? undefined })
      : view)
  }

  /**
   * `agent` is the shell reporting that a tool closed its browser. A pane the
   * agent opened goes with it; one the person has used stays as they left it,
   * since closing a page they were reading is not the agent's to do.
   */
  closeBrowser(profile: string | null = this.#activeBrowserProfile(), options: { readonly agent?: boolean } = {}): void {
    const existing = this.#browserPane(profile)
    if (!existing) return
    if (options.agent && existing.view.person) return
    // A pane in the middle or a view in a dock: `closePane` knows only the
    // split tree, and the browser has opened on the right since the panel
    // system — so `browser_close` asked the pane to go and nothing went, and
    // the next `browser_open` waited on a guest the shell had already let go.
    if (findPane(this.#snapshot.layout, existing.id)) this.closePane(existing.id)
    else this.closeView(existing.id)
  }

  /**
   * Closing the dock bumps this. An open still in flight then belongs to a
   * dock the user has since dismissed — the second click of the double click
   * that closed it — and hands its process back instead of re-opening the
   * dock behind them.
   */
  #dockEpoch = 0
  #terminalDoorsOpening = new Map<string, symbol>()
  #terminalRestarts = new Set<string>()
  /** Terminals the person opened or picked, until when they may take the keyboard on attach (`takeTerminalKeys`). */
  readonly #terminalsAskedFor = new Map<string, number>()
  #terminalOpeningOrigins = new Set<{ subject: string | null; pane: ReturnType<typeof findPane>; door: symbol | undefined; cancelled: boolean }>()

  #cancelTerminalOpenings(subject?: string): void {
    for (const origin of this.#terminalOpeningOrigins) {
      if (subject === undefined || origin.subject === subject) origin.cancelled = true
    }
    if (subject === undefined) this.#terminalDoorsOpening.clear()
    else this.#terminalDoorsOpening.delete(subject)
  }

  /**
   * Opens a sandboxed terminal in the retained cache, in the
   * focused conversation's directory and under its permissions when there is
   * one, else in the workspace. Work subjects show the selected terminal in
   * their pane. The process is the runtime's; closing its pane only hides it.
   */
  openTerminal(options: TerminalOpenOptions = {}): Promise<string | undefined> {
    return this.#openTerminal(options)
  }

  /**
   * The empty browser's one button: runs the project's command in a docked
   * terminal and, when the server prints its first loopback address, loads
   * it into the tab the button was in. Only ever from that press; nothing
   * runs on its own. A server that never prints an address keeps running in
   * the dock, and the tab stays where it was.
   *
   * The watch starts before the terminal does: a server can print its
   * address before `terminal/open` answers with the terminal's id, so output
   * is held from the moment of the press and handed to the watcher. And the
   * address only ever fills a tab that is still blank: a person who went
   * somewhere in the meantime keeps the page they chose.
   */
  async runProjectInBrowser(options: { readonly cwd: string; readonly command: string; readonly session?: SessionKey; readonly paneId: PaneId; readonly tabId: string }): Promise<void> {
    this.#setBrowserRunFailure(options.tabId, null)
    const stillBlank = () => this.#browserTab(options.paneId, options.tabId)?.url === BLANK
    this.#earlyOutputHolds += 1
    let terminalId: string | undefined
    let early: EarlyTerminalOutput | undefined
    try {
      // In the background: the page appears where the person pressed, and the
      // terminal waits in its own tab beside it.
      terminalId = await this.#openTerminal({ cwd: options.cwd, command: options.command, background: true, ...(options.session ? { session: options.session } : {}) }, undefined, 'browser-run')
      if (terminalId) early = this.#earlyOutput.get(terminalId)
    } catch (error) {
      const message = describe(error)
      const refused = refusedServerListen(message)
      if (stillBlank()) this.#setBrowserRunFailure(options.tabId, {
        line: refused || lastPrintedLine(message),
        ...(refused || /\bsandbox(?:-exec)?\b/i.test(message) ? { sandbox: true } : {}),
      })
    } finally {
      this.#earlyOutputHolds -= 1
      if (this.#earlyOutputHolds === 0) this.#earlyOutput.clear()
      else if (terminalId) this.#earlyOutput.delete(terminalId)
    }
    if (!terminalId) return
    const id = terminalId
    let printed = early?.text ?? ''
    const decoder = early?.decoder ?? new TextDecoder()
    const navigate = () => {
      const url = browserRunUrl(printed)
      if (!url) return false
      this.#patchBrowser(options.paneId, (view) =>
        view.tabs.find((tab) => tab.id === options.tabId)?.url === BLANK
          ? claimBrowser(patchBrowserTab(view, options.tabId, { url }))
          : view)
      return true
    }
    const reportExit = (exitCode: number) => {
      // Ctrl-C, Stop, and a clean exit do not read as failed starts.
      if (exitCode === 0 || exitCode > SIGNAL_EXIT || !stillBlank() || !mountOfTerminal(this.#snapshot.workbench, id)) return
      const refused = refusedServerListen(printed)
      this.#setBrowserRunFailure(options.tabId, { terminalId: id, exitCode,
        line: refused || lastPrintedLine(printed), ...(refused ? { sandbox: true } : {}),
      })
    }
    if (navigate()) return
    if (early?.exitCode !== undefined) { reportExit(early.exitCode); return }
    const deadline = Date.now() + 60_000
    const off = this.onTerminal(id, (notification) => {
      if (notification.method === 'terminal/exited') {
        off()
        reportExit(notification.params.exitCode)
      } else {
        printed = (printed + decodeTerminalChunk(decoder, notification.params.data)).slice(-16_384)
        if (Date.now() <= deadline && navigate()) off()
      }
    })
  }

  #setBrowserRunFailure(tabId: string, failure: BrowserRunFailure | null): void {
    const current = this.#snapshot.browserRunFailures
    if (!failure && !current.has(tabId)) return
    const next = new Map(current)
    if (failure) next.set(tabId, failure)
    else next.delete(tabId)
    this.#patch({ browserRunFailures: next })
  }

  #browserTab(paneId: PaneId, tabId: string): { readonly url: string } | undefined {
    const view = viewAt(this.#snapshot.workbench, paneId)
    return view?.kind === 'browser' ? view.tabs.find(tab => tab.id === tabId) : undefined
  }

  /** The terminal a press of the browser's Run started, brought to the front from the blank page that says it stopped. */
  showTerminal(terminalId: string): void {
    if (!mountOfTerminal(this.#snapshot.workbench, terminalId)) return
    this.selectTerminal(terminalId)
    if (this.workSubject()) this.selectWorkToolTab('terminal')
  }

  #scanRefreshedAt: number | null = null
  #scanRefreshTimer: ReturnType<typeof setTimeout> | undefined

  /**
   * A first scan commits each transcript as it reads it, so its figures can be
   * asked for again as it goes: the moment anything is counted, then at most
   * every `SCAN_REFRESH_MS` while it keeps counting — never per file, and never
   * only at a tenth of the way, which on a long history was minutes of dashes.
   */
  #scanRefresh(progress: ScanProgress): void {
    if (!progress.running) {
      clearTimeout(this.#scanRefreshTimer)
      this.#scanRefreshTimer = undefined
      this.#scanRefreshedAt = null
      return
    }
    if (progress.filesDone === 0 || this.#scanRefreshTimer !== undefined) return
    const bump = (): void => {
      this.#scanRefreshTimer = undefined
      this.#scanRefreshedAt = Date.now()
      this.#patch({ scanRefresh: this.#snapshot.scanRefresh + 1 })
    }
    const wait = this.#scanRefreshedAt === null ? 0 : this.#scanRefreshedAt + SCAN_REFRESH_MS - Date.now()
    if (wait <= 0) bump()
    else this.#scanRefreshTimer = setTimeout(bump, wait)
  }

  /** How many presses are waiting on a terminal's id; while any is, output is held by terminal. */
  #earlyOutputHolds = 0
  readonly #earlyOutput = new Map<string, EarlyTerminalOutput>()

  async #openTerminal(options: TerminalOpenOptions, door?: symbol, purpose?: 'browser-run'): Promise<string | undefined> {
    if (this.#snapshot.windowHeight < FRAME.bottomPanel.min * 2) {
      this.resultNotice('warning', 'The terminal needs a window at least 240px tall.')
      return
    }
    const runtime = this.#snapshot.activeRuntime
    const sessionKeyNow = this.#snapshot.activeSessionKey
    const terminalSubject = this.workSubject()
    const terminalPane = findPane(this.#snapshot.layout, this.#snapshot.layout.focused)
    const openingDoor = door !== undefined && terminalSubject !== null && this.#terminalDoorsOpening.get(terminalSubject) === door
    const target = options.cwd ?? terminalCwdForSnapshot(this.#snapshot)
    const owner = options.session ?? (options.cwd === undefined ? sessionKeyNow : null)
    const candidate = owner ? this.#snapshot.sessions.get(owner) : undefined
    const captured = candidate && conversationFolder(this.#snapshot, candidate)
    const session = this.#snapshot.workbench.navigation.current.kind === 'work' && candidate && (candidate.cwd === target || captured?.path === target)
      ? candidate : undefined
    if (!session && target && !this.#canUseProjectFolder(target)) return
    const projectFolder = target ? projectActionFolder(this.#snapshot, target) : undefined
    const expectedFolder = session ? captured : projectFolder ?? (options.cwd ? { path: options.cwd } : undefined)
    const cwd = expectedFolder?.path ?? target
    if (!runtime || !cwd) {
      this.resultNotice('warning', 'Choose a project folder before opening a terminal.')
      return
    }
    const epoch = this.#dockEpoch
    const origin = { subject: terminalSubject, pane: terminalPane, door: openingDoor ? door : undefined, cancelled: false }
    this.#terminalOpeningOrigins.add(origin)
    try {
      if (!session && cwd !== this.#snapshot.workspace?.path) {
        // A page can name the main checkout while only a linked worktree
        // is open. Admit that explicit choice without changing the page or
        // its retained workspace, then restore the host's shell/plugin scope.
        this.#workspaceOpensPending += 1
        this.#workspaceReconcileNeeded = true
        try {
          await this.transport.request('workspace/open', { path: cwd, ...(expectedFolder ? { expectedFolder } : {}) })
        } finally {
          await this.#settleWorkspaceOpen()
        }
        if (origin.cancelled || epoch !== this.#dockEpoch) return
      }
      const { terminalId, runtime: provider } = await this.transport.request('terminal/open', {
        runtime: session?.runtime ?? runtime,
        cwd,
        ...(expectedFolder ? { expectedFolder } : {}),
        size: options.size ?? { rows: 24, cols: 80 },
        ...(session ? { sessionId: session.id } : {}),
        ...(options.command ? { command: options.command } : {}),
        ...(purpose ? { purpose } : {}),
      })
      if (origin.cancelled || epoch !== this.#dockEpoch) {
        void this.transport.request('terminal/close', { terminalId }).catch(() => {})
        return
      }
      let opened = dockIn(this.#snapshot.workbench, 'bottom', {
          kind: 'terminal',
          terminalId,
          runtime: provider ?? runtime,
          cwd,
          ...(owner && session ? { session: owner } : {}),
          ...(options.command ? { command: options.command } : {}),
          ...(purpose ? { purpose } : {}),
          ...(purpose && expectedFolder?.identity ? { folderIdentity: expectedFolder.identity } : {}),
        })
      const subject = origin.subject
      if (subject && origin.pane) {
        const mount = dockViews(opened.bottom).find(one => one.view.kind === 'terminal' && one.view.terminalId === terminalId)!
        const currentIntent = opened.frameTools[subject]
        opened = { ...opened, toolOwners: { ...opened.toolOwners, [mount.id]: subject },
          frameSubjects: { ...opened.frameSubjects, [subject]: { paneId: origin.pane.id, view: origin.pane.view } },
          frameTools: { ...opened.frameTools, [subject]: { ...(openingDoor && (currentIntent?.tool !== 'terminal' || !currentIntent.open)
            ? currentIntent ?? { tool: 'terminal', mode: 'terminal', open: false }
            : options.background ? addSubjectToolTab(this.#snapshot.workbench, subject, 'terminal') : chooseSubjectTool(this.#snapshot.workbench, subject, 'terminal')), selectedTerminal: mount.id } } }
      }
      if (!options.background) this.#terminalsAskedFor.set(terminalId, Date.now() + TERMINAL_KEYS_MS)
      this.#setWorkbench(opened)
      return terminalId
    } catch (error) {
      if (purpose === 'browser-run' && !origin.cancelled && epoch === this.#dockEpoch) throw error
      this.resultNotice('error', describe(error))
    } finally {
      this.#terminalOpeningOrigins.delete(origin)
    }
    return undefined
  }

  /** Replaces a tab's exited process with a fresh one of the same shape. */
  async restartTerminal(terminalId = activeTerminal(this.#snapshot.workbench)?.terminalId, keepsFocus?: () => boolean): Promise<void> {
    if (!terminalId || this.#terminalRestarts.has(terminalId)) return
    const view = terminalsIn(this.#snapshot.workbench).find((entry) => entry.terminalId === terminalId)
    if (!view) return
    this.#terminalRestarts.add(terminalId)
    try {
      const { terminalId, runtime: provider } = await this.transport.request('terminal/open', {
        runtime: view.session ? splitSessionKey(view.session).runtime : view.runtime,
        cwd: view.cwd,
        size: { rows: 24, cols: 80 },
        ...(view.session ? { sessionId: splitSessionKey(view.session).id } : {}),
        ...(view.command ? { command: view.command } : {}),
        ...(view.purpose ? { purpose: view.purpose, expectedFolder: { path: view.cwd, ...(view.folderIdentity ? { identity: view.folderIdentity } : {}) } } : {}),
      })
      const mount = mountOfTerminal(this.#snapshot.workbench, view.terminalId)
      if (!mount) {
        void this.transport.request('terminal/close', { terminalId }).catch(() => {})
        return
      }
      void this.transport.request('terminal/close', { terminalId: view.terminalId }).catch(() => {})
      // The tab keeps its place in the strip: the process is new, the tab is
      // not, and re-docking would send it to the end and take the screen from
      // whatever the person had moved to.
      if (activeTerminal(this.#snapshot.workbench)?.terminalId === view.terminalId && keepsFocus?.() !== false) {
        this.#terminalsAskedFor.set(terminalId, Date.now() + TERMINAL_KEYS_MS)
      }
      this.#setWorkbench(replaceViewIn(this.#snapshot.workbench, mount, {
        ...view,
        terminalId,
        runtime: provider ?? view.runtime,
      }))
    } catch (error) {
      this.resultNotice('error', describe(error))
    } finally {
      this.#terminalRestarts.delete(terminalId)
    }
  }

  /** Brings one tab to the screen. */
  selectTerminal(terminalId: string): void {
    const mount = mountOfTerminal(this.#snapshot.workbench, terminalId)
    if (!mount) return
    this.#terminalsAskedFor.set(terminalId, Date.now() + TERMINAL_KEYS_MS)
    this.activateView('bottom', mount)
  }

  /**
   * Whether a terminal that has just attached should take the keyboard: only
   * one the person opened or picked a moment ago, and only once. A terminal
   * also re-attaches when the window moves to another conversation's folder,
   * and one that took the keyboard then caught the key meant for that
   * conversation's approval card — a 1 landed in the shell.
   */
  takeTerminalKeys(terminalId: string): boolean {
    const until = this.#terminalsAskedFor.get(terminalId)
    this.#terminalsAskedFor.delete(terminalId)
    return until !== undefined && Date.now() <= until
  }

  /** Closes one tab and the process in it. */
  closeTerminal(terminalId: string): void {
    const mount = mountOfTerminal(this.#snapshot.workbench, terminalId)
    if (mount) this.closeView(mount)
  }

  /** Closes one subject's shells, or every shell when no subject is supplied. */
  closeTerminalDock(subject?: string): void {
    if (subject === undefined) this.#dockEpoch += 1
    this.#cancelTerminalOpenings(subject)
    let workbench = this.#snapshot.workbench
    for (const view of terminalsIn(workbench)) {
      const mount = mountOfTerminal(workbench, view.terminalId)
      const owner = mount ? workbench.toolOwners[mount] : undefined
      if (subject !== undefined && owner !== undefined && owner !== subject) continue
      this.#release(view)
      if (mount) workbench = undockIn(workbench, mount)
    }
    workbench = { ...workbench, frameTools: Object.fromEntries(Object.entries(workbench.frameTools).map(([owner, intent]) =>
      [owner, intent.tool === 'terminal' && (subject === undefined || owner === subject) ? { ...intent, open: false, expanded: false } : intent])) }
    this.#setWorkbench(workbench)
  }

  /** Collapses the bottom panel to its tab strip, or brings it back. */
  toggleTerminalDock(): void {
    const opening = this.#snapshot.workbench.bottom.collapsed
    const shown = opening ? activeTerminal(this.#snapshot.workbench) : null
    if (shown) this.#terminalsAskedFor.set(shown.terminalId, Date.now() + TERMINAL_KEYS_MS)
    this.togglePanel('bottom')
  }

  resizeTerminalDock(height: number): void {
    this.resizePanel('bottom', height)
  }

  /**
   * Watches the docked dev server's output for the first localhost port it
   * announces and opens the app in the user's browser — the tail of `/dev`.
   * One shot, with a deadline: a server that never says its port just keeps
   * running in the dock, and nothing hangs waiting on it.
   */
  watchDevServerPort(): void {
    const view = activeTerminal(this.#snapshot.workbench)
    if (!view) return
    this.#watchLocalUrl(view.terminalId, (url) => {
      this.resultNotice('info', `Dev server is up — opening ${url}`)
      openExternal(url)
    })
  }

  /** One shot, with a deadline: the first loopback address a terminal prints, colour codes and all. */
  #watchLocalUrl(terminalId: string, found: (url: string) => void, early = ''): void {
    const already = firstLocalUrl(early)
    if (already) {
      found(already)
      return
    }
    let buffer = early
    const decoder = new TextDecoder()
    const off = this.onTerminal(terminalId, (notification) => {
      if (notification.method !== 'terminal/output') return
      // Bounded: a chatty server that never names an address is not kept whole.
      buffer = (buffer + decodeTerminalChunk(decoder, notification.params.data)).slice(-16_384)
      const url = firstLocalUrl(buffer)
      if (!url) return
      cleanup()
      found(url)
    })
    const timer = setTimeout(() => cleanup(), 60_000)
    const cleanup = (): void => {
      clearTimeout(timer)
      off()
    }
  }

  readonly #terminalListeners = new Map<string, Set<(notification: TerminalNotification) => void>>()

  /** Live bytes and the exit of one terminal, for the pane drawing it. */
  onTerminal(terminalId: string, listener: (notification: TerminalNotification) => void): () => void {
    let listeners = this.#terminalListeners.get(terminalId)
    if (!listeners) {
      listeners = new Set()
      this.#terminalListeners.set(terminalId, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.#terminalListeners.delete(terminalId)
    }
  }

  /**
   * Shows a tool view. One tool pane *per kind*: a second file replaces the
   * file pane, a second preview the preview — repeated opens must not slice
   * the window into ever-narrower columns. Different kinds coexist, because
   * the workflows need them together: a game's dev server in the terminal
   * while its page sits in the preview is the whole loop. A replaced
   * terminal's process is closed; nothing would ever see its output again.
   */
  #showView(
    view: PaneView,
    split: Split['direction'] | null,
    place: 'before' | 'after' = 'after',
  ): void {
    const layout = this.#snapshot.layout
    const already = panes(layout.root).find((pane) => sameView(pane.view, view))
    const sameKind = panes(layout.root).find((pane) => pane.view.kind === view.kind)
    if (!already && sameKind) {
      this.#release(sameKind.view)
      this.#setLayout(focusPaneIn(showIn(layout, sameKind.id, view), sameKind.id))
      return
    }
    this.#setLayout(openViewIn(layout, view, split ?? undefined, place))
  }

  resizeSplit(splitId: string, ratio: number): void {
    this.#setLayout(resizeIn(this.#snapshot.layout, splitId, ratio))
  }

  #showInPane(key: SessionKey, _split?: Split['direction'], area?: AreaId, draftPaneId?: PaneId): void {
    if (area && area !== 'main') {
      // Nothing declares an edge for a conversation any more, so `showViewIn`
      // refuses this — kept as the one place that would have to change if a
      // conversation ever became dockable again.
      this.showViewIn(area, { kind: 'conversation', session: key })
      return
    }
    const draft = draftPaneId ? findPane(this.#snapshot.layout, draftPaneId) : undefined
    if (draft?.view.kind === 'conversation' && draft.view.session === null) {
      const view = { kind: 'conversation' as const, session: key }
      const main = focusPaneIn(showIn(this.#snapshot.layout, draft.id, view), draft.id)
      this.#navigationEpoch += 1
      this.#setWorkbench({ ...this.#snapshot.workbench, main,
        navigation: visitDestination(this.#snapshot.workbench.navigation, destinationOf(view)) })
      return
    }
    // A session replaces whatever the middle held, including a room. Splitting
    // is gone: the direction argument survives only so callers need not change.
    this.#showOnly({ kind: 'conversation', session: key })
  }

  /**
   * Applies a layout and persists it for the workspace, so reopening the
   * project brings back the same panes — whose conversations the host still
   * holds if it stayed up, and which resume from history if it did not.
   */
  /** Increments for every fresh draft shown; see `draftIds`. */
  #draftCounter = 0

  /**
   * The draft ids for the panes of `main`: a pane showing a draft keeps its
   * id when `keeps` says it is the same draft, and gets a new one otherwise.
   */
  #draftIdsFor(main: Layout, keeps: (pane: string) => boolean): ReadonlyMap<string, number> {
    const before = this.#snapshot.draftIds
    const next = new Map<string, number>()
    for (const pane of panes(main.root)) {
      if (pane.view.kind !== 'conversation' || pane.view.session !== null) continue
      const id = before.get(pane.id)
      if (!keeps(pane.id)) next.set(pane.id, ++this.#draftCounter)
      else if (id !== undefined) next.set(pane.id, id)
    }
    return next.size === before.size && [...next].every(([pane, id]) => before.get(pane) === id) ? before : next
  }

  #setLayout(next: Layout): void {
    // The one place every layout passes through: whatever asked for it, the
    // screen never shows two conversations, and an expansion never outlives
    // its pane or hides what the focus was just moved to.
    this.#setWorkbench({ ...this.#snapshot.workbench, main: settleExpansion(singleConversation(next)) })
  }

  /**
   * The one write path for where anything is on screen.
   *
   * Every verb in this class that moves, docks, resizes, collapses or zooms
   * ends here, so the workbench's invariants are checked once rather than at
   * each of thirty call sites, `snapshot.layout` is written beside the
   * workbench it mirrors, and the whole arrangement is persisted for the
   * project it belongs to.
   */
  #setWorkbench(next: Workbench): void {
    const mounted = new Set([...this.#releasedTranscripts.keys()].filter(key => this.#transcriptMounted(key)))
    const lineages = this.#snapshot.conversationLineages
    if (lineages.size) {
      let main = next.main
      for (const pane of panes(main.root)) {
        const key = sessionOf(pane)
        if (!key) continue
        const active = activeSegmentKey(lineages, key)
        if (key !== active) main = showIn(main, pane.id, { kind: 'conversation', session: active })
      }
      const navigation = conversationHistory(next.navigation, lineages)
      if (main !== next.main || navigation !== next.navigation) next = { ...next, main, navigation }
      next = conversationPanels(next, lineages)
    }
    let workbench = settleWorkbench(next)
    if (workbench.navigation === this.#snapshot.workbench.navigation && workbench.navigation.current.kind === 'work') {
      const view = focusedPane(workbench.main).view
      if (view.kind === 'conversation' || view.kind === 'room') workbench = { ...workbench,
        navigation: visitDestination(workbench.navigation, destinationOf(view), true) }
    }
    const before = this.#snapshot.layout
    const draftIds = this.#draftIdsFor(workbench.main, (pane) => {
      const was = findPane(before, pane)
      return Boolean(was && was.view.kind === 'conversation' && was.view.session === null)
    })
    this.#patch({ workbench, layout: workbench.main, detailsTab: visibleInspector(workbench), draftIds })
    for (const key of this.#releasedTranscripts.keys()) {
      if (mounted.has(key) || !this.#transcriptMounted(key)) continue
      queueMicrotask(() => {
        if (!this.#releasedTranscripts.has(key) || !this.#transcriptMounted(key)) return
        const { runtime, id } = splitSessionKey(key)
        void this.restoreTranscript(runtime, id).then(restored => {
          if (!restored && this.#releasedTranscripts.has(key) && this.#transcriptMounted(key)) this.resultNotice('error', 'The saved conversation could not be restored')
        })
      })
    }
    // What the patch settled on, which is not always what was asked for: a
    // panel expanded in a sidebar that is not on screen is put back.
    this.#keepWorkbench(this.#snapshot.workbench)
  }

  /** Remembers this workspace's workbench, so reopening it brings back the same panes. */
  #keepWorkbench(workbench: Workbench): void {
    const workspace = this.#snapshot.workspace?.path
    if (!workspace) return
    const layouts = { ...(this.#layouts ?? {}), [workspace]: workbench }
    this.#layouts = layouts
    this.#persistLayouts()
  }

  /**
   * Saved under `layouts` still, and read by `readWorkbench`, which takes both
   * shapes: the key is old, the document inside it is new, and a person
   * upgrading finds their panes rather than an empty window.
   */
  #layouts: Record<string, Workbench> | null = null
  #persistLayouts = coalesce(() => {
    void this.#writePreference({ layouts: this.#layouts ?? {} }, 'The window layout')
  })

  /** Brings back the panels saved for this workspace, or starts with one empty pane. */
  #restoreLayout(workspace: string | null, selected?: { workspace: WorkspaceEntry } & (
    { conversation: SessionKey } | { contextPicker: string }
  ), held?: WorkspaceDraft, keepPage?: PageDestination | 'work'): void {
    this.#navigationEpoch += 1
    const raw = workspace ? this.#layouts?.[workspace] : null
    const saved = readWorkbench(raw, this.#snapshot.windowHeight, this.#snapshot.leadAvailable)
    // Pages belong to the project they were opened for: a browser closed in
    // one workspace must not reappear in the next one.
    this.#closedBrowsers.clear()
    this.#closedTabs.clear()
    // The terminals of a document written before the bottom panel existed. The
    // processes are still running on the host, so they are re-docked rather
    // than dropped — see `strayTerminals`.
    /* Where a displaced tool lands: the area the registry says it opens in,
       and the right edge only if it names none. `defaultArea` can answer
       `main`, which is the one place these cannot go — the pair that belongs
       there is never displaced in the first place, so this is a guard rather
       than a case. */
    const dockFor = (view: PaneView): DockId => {
      const home = defaultArea(view)
      return home && home !== 'main' ? home : 'right'
    }
    // And the tools a document written before that could have kept in main —
    // git, a browser, a file. They are re-docked where they are allowed rather
    // than dropped, so an upgrade moves a panel instead of losing one.
    const rehomed = saved
      ? strayPanels(raw).reduce(
          (acc, view) => dockIn(acc, dockFor(view), view),
          strayTerminals(raw).reduce((acc, view) => dockIn(acc, 'bottom', view), saved),
        )
      : null
    const migration = rehomed ? normalizeFixedWorkbench(rehomed, true) : null
    const restored = migration ? settleWorkbench(isolateSessionBrowserProfiles(migration.workbench)) : emptyWorkbench()
    const current = held && held.handoff === this.#snapshot.draftHandoff ? findPane(this.#snapshot.layout, held.pane.id) : null
    const draft = current?.view.kind === 'conversation' && current.view.session === null ? current : null
    const picker = selected && 'contextPicker' in selected ? selected.contextPicker : undefined
    const draftView = { kind: 'conversation', session: null } as const
    const view = selected && 'conversation' in selected ? { ...draftView, session: selected.conversation }
      : picker && !draft ? draftView : null
    // Going to a conversation in another folder is one step of the window's
    // history, not a jump into that folder's saved one: Back from it returns
    // to where the person was, never to the folder's last New session (#2351).
    const target: Workbench = view ? { ...restored, main: onlyIn(restored.main, view),
      navigation: visitDestination(picker ? restored.navigation : this.#snapshot.workbench.navigation, destinationOf(view)) }
      : draft ? { ...restored, main: { root: draft, focused: draft.id, expanded: null },
        navigation: visitDestination(restored.navigation, destinationOf(draftView)) }
        : restored
    const main = focusedPane(target.main).view
    const page = keepPage !== 'work' ? keepPage : main.kind === 'conversation' || main.kind === 'room' ? destinationOf(main) : undefined
    const destination = page ? { ...target, navigation: visitDestination(target.navigation, page) } : target
    const workbench = settleConversationTool(destination, effectiveWindowMode(this.#snapshot.windowMode, destination) === 'editor', true)
    const draftIds = this.#draftIdsFor(workbench.main, (pane) => !picker && pane === draft?.id)
    const draftId = draftIdOf({ layout: workbench.main, draftIds })
    // Persisting what was just read back would be a no-op write; set directly.
    this.#patch({
      ...(selected ? { workspace: selected.workspace } : {}),
      workbench,
      layout: workbench.main,
      detailsTab: visibleInspector(workbench),
      // Another folder's drafts are fresh ones; only the draft carried here keeps its id.
      draftIds,
      // The composer must see the picker and its draft at the same time.
      ...(picker && selected ? this.#newDraftFields(draftId, picker, selected.workspace) : {}),
    })
    // Its work asked for and already in front changes nothing, and the panes another window saved since are newer.
    if (selected || draft || (keepPage === 'work' ? destination.navigation !== target.navigation : keepPage)) this.#keepWorkbench(this.#snapshot.workbench)
    for (const view of migration?.legacyRoutes ?? []) {
      if (view.kind === 'board') this.openTeamBoard(view.room)
    }
    // Unless the patch settled on something else: a panel saved expanded in a
    // sidebar that opens put away comes back put away, and the document
    // should say so rather than drop the zoom again on every open.
    if (this.#snapshot.workbench !== workbench) this.#keepWorkbench(this.#snapshot.workbench)
    void this.#resumeVisible()
  }

  // ------------------------------------------------------------- panels

  /**
   * The panel verbs.
   *
   * Each is one line over `state/workbench.ts`, which is the point: the rules
   * about what may be docked where, what a close does to the tab beside it and
   * when a zoom has to end live in a pure module with tests, and this class
   * only says which of them a click meant.
   */

  workSubject(): string | null {
    const pane = findPane(this.#snapshot.layout, this.#snapshot.layout.focused)
    const view = pane?.view
    if (view?.kind === 'room') return `team:${view.room}`
    if (view?.kind === 'conversation') return view.session === null ? `draft:${pane!.id}` : `session:${view.session}`
    return null
  }
  chooseWorkTool(tool: WorkTool, mode: string = tool, toggle = false): void {
    if (this.#snapshot.adjacentSession) this.closeAdjacentSession()
    const subject = this.workSubject()
    if (!subject) return
    const before = this.#snapshot.workbench
    if (tool === 'conversation') {
      const pane = findPane(before.main, before.main.focused)!
      const next = admitFixedTool(before, pane.view, toggle, conversationToolContext(before, effectiveWindowMode(this.#snapshot.windowMode, before) === 'editor'))
      if (next) this.#setWorkbench(next)
      return
    }
    const intent = chooseSubjectTool(before, subject, tool, mode, toggle)
    if (tool === 'terminal' && intent.open && !dockViews(before.bottom).some(one => one.view.kind === 'terminal' && (!before.toolOwners[one.id] || before.toolOwners[one.id] === subject))) {
      const pane = findPane(before.main, before.main.focused)!
      this.#setWorkbench({ ...before, frameTools: { ...before.frameTools, [subject]: intent },
        frameSubjects: { ...before.frameSubjects, [subject]: { paneId: pane.id, view: pane.view } } })
      if (!this.#terminalDoorsOpening.has(subject)) {
        const door = Symbol('terminal-door')
        this.#terminalDoorsOpening.set(subject, door)
        // One request owns cleanup, including refusal before allocation. The
        // token follows promotion and cannot clear a reused subject's request.
        void this.#openTerminal({}, door).finally(() => {
          for (const [owner, pending] of this.#terminalDoorsOpening) {
            if (pending === door) this.#terminalDoorsOpening.delete(owner)
          }
        })
      }
      return
    }
    if (intent.open && mode === tool && (tool === 'changes' || tool === 'activity' || tool === 'simulator')
      && !dockViews(before.right).some(one => before.toolOwners[one.id] === subject && one.view.kind === tool)) {
      this.showViewIn('right', { kind: tool })
      return
    }
    const pane = findPane(before.main, before.main.focused)!
    const candidates = dockViews(before.right).filter(one => before.toolOwners[one.id] === subject && one.view.kind === mode)
    const active = activeView(before.right)
    const cached = candidates.find(one => one.id === active?.id && supportsFixedTool(one.view, this.#snapshot.contributions))
      ?? candidates.find(one => supportsFixedTool(one.view, this.#snapshot.contributions)) ?? candidates[0]
    const refusal = cached && fixedToolRefusal(before, cached.id, this.#snapshot.contributions)
    if (refusal) { this.resultNotice('warning', refusal); return }
    const selected = cached && intent.open ? activateIn(before, 'right', cached.id) : before
    const next: Workbench = { ...selected, right: { ...selected.right, collapsed: !intent.open },
      frameTools: { ...before.frameTools, [subject]: intent },
      frameSubjects: { ...before.frameSubjects, [subject]: { paneId: pane.id, view: pane.view } } }
    if (tool === 'terminal' && intent.open) this.#giveKeysToTerminal(next)
    this.#setWorkbench(next)
  }
  selectWorkToolTab(tool: WorkTool): void {
    if (this.#snapshot.adjacentSession) this.closeAdjacentSession()
    const subject = this.workSubject()
    if (!subject) return
    const next = selectToolTab(this.#snapshot.workbench, subject, tool, this.#snapshot.contributions)
    if (tool === 'terminal') this.#giveKeysToTerminal(next)
    this.#setWorkbench(next)
  }

  /** Bringing a kept terminal back is asking for it, as opening a new one is: it takes the keyboard. */
  #giveKeysToTerminal(shown: Workbench): void {
    const shell = activeTerminal(shown)
    if (shell) this.#terminalsAskedFor.set(shell.terminalId, Date.now() + TERMINAL_KEYS_MS)
  }
  closeWorkToolTab(): void {
    const subject = this.workSubject()
    if (subject) this.#setWorkbench(closeToolTab(this.#snapshot.workbench, subject, this.#snapshot.contributions))
  }
  toggleWorkPanel(): void {
    if (this.#snapshot.adjacentSession) { this.closeAdjacentSession(); return }
    const subject = this.workSubject()
    if (!subject) return
    const before = this.#snapshot.workbench
    const current = before.frameTools[subject] ?? { tool: 'details', mode: 'details', open: false } as const
    if (current.tabs?.length === 0) {
      const before = this.#snapshot.workbench
      this.#setWorkbench({ ...before, right: { ...before.right, collapsed: current.open },
        frameTools: { ...before.frameTools, [subject]: { ...current, open: !current.open } } })
      return
    }
    this.chooseWorkTool(current.tool, current.mode, true)
  }
  toggleWorkRail(): void {
    this.#setWorkbench(toggleWorkRailIn(this.#snapshot.workbench))
  }
  /** A destination page's own rail, which has no work subject to belong to. */
  togglePageRail(page: string): void {
    this.#setWorkbench(togglePageRailIn(this.#snapshot.workbench, page))
  }
  swapWorkPane(): void {
    this.#setWorkbench(swapWorkPaneIn(this.#snapshot.workbench))
  }

  /** Mounts a view in an area, bringing it forward if it is already somewhere. */
  showViewIn(area: AreaId, view: PaneView): void {
    if (area === 'right' && this.#snapshot.adjacentSession) this.closeAdjacentSession()
    if (view.kind === 'board') { this.openTeamBoard(view.room); return }
    if (view.kind === 'run-steps') {
      const room = this.#roomToShow()
      if (room) this.requestTeamFrame(room, 'run', 'timeline')
      else this.resultNotice('warning', 'Open a Team to view its Run Timeline.')
      return
    }
    if (toolOf(view.kind) && (view.kind !== 'conversation' || area !== 'main')) {
      if (view.kind === 'plugin' && !supportsFixedTool(view, this.#snapshot.contributions)) {
        this.resultNotice('warning', 'This plugin panel does not support the fixed right panel.')
        return
      }
      const next = admitFixedTool(this.#snapshot.workbench, view, false, conversationToolContext(this.#snapshot.workbench, effectiveWindowMode(this.#snapshot.windowMode, this.#snapshot.workbench) === 'editor'))
      if (!next) {
        this.resultNotice('warning', view.kind === 'simulator' ? 'Open a conversation to view its Simulator.' : 'Open a conversation or Team before opening this tool.')
        return
      }
      this.#setWorkbench(next)
      return
    }
    if (view.kind === 'terminal') area = 'bottom'

    if (!permits(view, area)) return
    if (area === 'main') {
      // Main is a slot: whatever was there is replaced, never split beside.
      this.#showOnly(view)
      return
    }
    this.#setWorkbench(dockIn(this.#snapshot.workbench, area, view))
  }

  /**
   * Put one thing in the middle. What it displaced is not closed.
   *
   * This used to release the outgoing view, on the reasoning that main can
   * only hold a conversation or a room and neither holds anything disposable.
   * A conversation holds the one thing that matters most: its attachment to
   * the agent. Releasing it sends `session/close`, so opening a second agent
   * detached the first — it left the Room, its queued messages were pushed
   * back, and a room of three agents could not be assembled from the UI at all,
   * because only the last one opened was ever live.
   *
   * Replacing what is in the middle is navigation, not closing. The displaced
   * conversation is still in the sidebar, still on the board, and still one
   * Back away. Closing is its own gesture — `closePane` and `closeView` — and
   * that is where releasing belongs.
   */
  #showOnly(view: PaneView): void {
    if (view.kind !== 'conversation' && view.kind !== 'room') return
    this.#selectWork(view)
  }

  /** Closes a docked view, releasing whatever it was holding open. */
  closeView(id: MountedId): void {
    const mounted = this.#snapshot.workbench
    const found = DOCKS.flatMap((area) => dockViews(mounted[area])).find((entry) => entry.id === id)
    if (found) this.#release(found.view)
    let next = undockIn(mounted, id)
    if (found?.view.kind === 'browser') next = this.#withoutEmptyBrowserIntent(mounted, next, id)
    if (found?.view.kind === 'terminal') next = closeEmptyTerminalFrame(next, mounted.toolOwners[id])
    this.#setWorkbench(next)
  }

  /**
   * Docking: the same view, a different area — or, with `into`, the other half
   * of the split it is already in, which is how two halves are put back
   * together.
   */
  moveView(id: string, to: AreaId, into?: StackId): void {
    this.#setWorkbench(moveViewIn(this.#snapshot.workbench, id, to, permits, into))
  }

  activateView(area: DockId, id: MountedId): void {
    this.#setWorkbench(activateIn(this.#snapshot.workbench, area, id))
  }

  /**
   * Brings whatever is at an id to the front, wherever it is: ends a zoom
   * hiding it, opens the panel holding it, puts its tab on top, and gives it
   * the focus.
   *
   * Every "open the X" verb needs this for the case where X is already open,
   * and each of the four steps has been the reason a button appeared to do
   * nothing at least once.
   */
  revealView(id: string): void {
    const refusal = fixedToolRefusal(this.#snapshot.workbench, id, this.#snapshot.contributions)
    if (refusal) { this.resultNotice('warning', refusal); return }
    const fixed = revealFixedTool(this.#snapshot.workbench, id)
    if (fixed) {
      const work = focusedPane(fixed.main).view
      const navigation = work.kind === 'conversation' || work.kind === 'room'
        ? visitDestination(this.#snapshot.workbench.navigation, destinationOf(work)) : fixed.navigation
      if (navigation !== this.#snapshot.workbench.navigation) this.#navigationEpoch += 1
      this.#setWorkbench({ ...fixed, navigation })
      // Hidden subject scopes can survive a cold restore without a loaded
      // conversation. Restore its body in place, without displacing the tool.
      const owner = fixed.toolOwners[id]
      const scope = owner ? fixed.frameSubjects[owner]?.view : undefined
      const key = scope?.kind === 'conversation' ? scope.session : null
      const known = key ? this.#snapshot.sessions.get(key) : undefined
      if (key && !this.#snapshot.loadingSessions.has(key)
        && !(known?.itemsLoaded && (known.status.type === 'active' || known.status.type === 'idle'))) {
        const { runtime, id: sessionId } = splitSessionKey(key)
        void this.openSession(sessionId, { runtime, reveal: false, restoring: true })
      }
      return
    }
    const area = areaOfMount(this.#snapshot.workbench, id)
    if (area === 'main') {
      this.focusPane(id)
      return
    }
    this.#setWorkbench(focusViewIn(activateIn(this.#snapshot.workbench, area, id), id))
  }

  /**
   * Summons a view by kind — the one place that answers "show me X".
   *
   * ⌘K and the conversation header's View group both come here, so the two
   * cannot disagree about what a name does. Kinds that need a subject resolve
   * it the way they always have: the board and the room from the project, the
   * repository from the conversation's folder.
   */
  showView(kind: PaneView['kind']): void {
    switch (kind) {
      case 'simulator':
      case 'run-steps':
        this.showViewIn('right', { kind })
        return
      case 'git':
        this.openGitHistory()
        return
      case 'board':
        this.openTeamBoard()
        return
      case 'room':
        this.openTeamRoom()
        return
      case 'browser':
        this.openBrowser()
        return
      case 'terminal': {
        // The terminal this work already has is shown again, never a second one opened beside it:
        // "Show Terminal" with one open made a duplicate tab (2026-12-15).
        const subject = this.workSubject(), before = this.#snapshot.workbench
        if (subject && before.navigation.current.kind === 'work' && dockViews(before.bottom)
          .some(one => one.view.kind === 'terminal' && (!before.toolOwners[one.id] || before.toolOwners[one.id] === subject))) {
          const intent = before.frameTools[subject]
          if (intent?.tool !== 'terminal' || !intent.open) this.chooseWorkTool('terminal', 'terminal')
          return
        }
        void this.openTerminal()
        return
      }
      case 'changes':
      case 'trajectory':
      case 'agents':
      case 'activity':
      case 'tasks':
        this.setDetailsTab(kind)
        return
      default:
        return
    }
  }

  /**
   * Marks a docked panel as the one being worked in — the dock's answer to
   * `focusPane`. Passing null hands focus back to the main area, which is what
   * a click anywhere in the split tree does.
   */
  focusView(id: MountedId | null): void {
    if ((this.#snapshot.workbench.focus ?? null) === (id ?? null)) return
    this.#setWorkbench(focusViewIn(this.#snapshot.workbench, id))
  }

  resizePanel(area: DockId, size: number): void {
    this.#setWorkbench(resizeDockIn(this.#snapshot.workbench, area, size, this.#snapshot.windowHeight))
  }

  /**
   * Shows two of a panel's views at once, side by side or one above the other.
   *
   * The direction is the split's, not the area's — which is why this takes it
   * as an argument rather than reading a setting. An area-level orientation
   * flag cannot say "a row inside the top half of a column", and that is the
   * second thing anybody wants.
   */
  splitPanel(id: MountedId, direction: 'row' | 'column', place: 'before' | 'after' = 'after'): void {
    this.#setWorkbench(splitDockIn(this.#snapshot.workbench, id, direction, place))
  }

  /** Drags the seam between two halves of one panel. */
  resizePanelSplit(area: DockId, branchId: string, ratio: number): void {
    this.#setWorkbench(resizeDockSplitIn(this.#snapshot.workbench, area, branchId, ratio))
  }

  /** Collapses a panel to its tab strip, or brings it back. */
  togglePanel(area: DockId): void {
    this.#setWorkbench(toggleDockIn(this.#snapshot.workbench, area))
  }

  /** Sets panel visibility without changing its selected retained view. */
  collapsePanel(area: DockId, collapsed: boolean): void {
    this.#setWorkbench(collapseDockIn(this.#snapshot.workbench, area, collapsed))
  }

  /** Gives an area the main content area, or the whole window. Again to leave. */
  zoomPanel(area: AreaId, scope: Zoom['scope']): void {
    this.#setWorkbench(zoomAreaIn(this.#snapshot.workbench, area, scope))
  }

  /**
   * The same, for a pane in the middle — where it is two facts, not one.
   *
   * A zoom names an *area*; inside `main` it is `expanded` that names the
   * pane, so one press means "this thing, alone" only if both move. They were
   * two calls, and two calls are two renders' worth of intermediate state: a
   * moment where the expansion is cleared and the zoom is not, or the reverse.
   * React batches them in one handler and `collapse()` reads nothing about the
   * zoom, so nothing was visibly wrong — but "nothing is wrong as long as the
   * caller happens to be inside an event handler and neither function grows a
   * dependency on the other" is a promise this class should not be making to
   * itself. It is one write now, so there is no order to get right.
   *
   * The expansion goes through the same settling `#setLayout` applies, because
   * bypassing it is how an expansion outlives its pane.
   */
  zoomMainPane(paneId: PaneId, scope: Zoom['scope']): void {
    const workbench = this.#snapshot.workbench
    const held = workbench.zoom
    // A second press of the same scope is a request to leave — the rule
    // `zoomArea` applies below, asked here as well because the expansion has
    // to leave with it.
    const leaving = held?.area === 'main' && held.scope === scope
    const main = leaving ? collapseIn(workbench.main) : expandIn(workbench.main, paneId)
    this.#setWorkbench(
      zoomAreaIn(
        { ...workbench, main: settleExpansion(singleConversation(main)) },
        'main',
        scope,
      ),
    )
  }

  unzoomPanel(): void {
    this.#setWorkbench(unzoomIn(this.#snapshot.workbench))
  }

  /**
   * Every conversation on screen whose transcript the host no longer holds
   * live is resumed from history — in a pane *or* in a panel, and each of
   * them where it already is.
   *
   * Walking only the split tree left a docked transcript blank until somebody
   * clicked it, which is a conversation that restored as an empty box. Then
   * walking both put every one of them in the middle: `openSession` reveals
   * what it opens unless told otherwise, and main is a slot, so the docked
   * one — resumed last — took the pane from the conversation saved there. The
   * person reopened the app to find a different conversation in front and the
   * one they were reading nowhere on screen (#257). A restore is not
   * navigation: nothing here may move what the layout has already placed.
   */
  async #resumeVisible(): Promise<void> {
    const onScreen = [
      ...panes(this.#snapshot.layout.root).map((pane) => ({ view: pane.view, docked: false })),
      ...mountedViewsIn(this.#snapshot.workbench).map((entry) => ({ view: entry.mounted.view, docked: true })),
    ]
    for (const { view } of onScreen) {
      const session = view.kind === 'conversation' ? view.session : null
      if (!session || this.#snapshot.loadingSessions.has(session)) continue
      this.#markPreview(session)
      const known = this.#snapshot.sessions.get(session)
      if (known?.itemsLoaded && (known.status.type === 'active' || known.status.type === 'idle')) continue
      const { runtime, id } = splitSessionKey(session)
      await this.openSession(id, { runtime, restoring: true, reveal: false })
    }
  }

  #setLoading(key: SessionKey, loading: boolean): void {
    const next = new Set(this.#snapshot.loadingSessions)
    if (loading) next.add(key)
    else next.delete(key)
    this.#patch({ loadingSessions: next })
  }

  // ---------------------------------------------------------------- worktrees

  /** Raises the new-worktree dialog for a repository, or puts it away. */
  askCommit(root: string | null): void {
    this.#patch({ commitFor: root })
  }

  #canUseProjectFolder(root: string): boolean {
    if (!requiresWorkspaceOpen(this.#snapshot, root)) return true
    this.resultNotice('warning', 'Open the workspace first.')
    return false
  }

  askNewWorktree(root: string | null): void {
    if (root && !this.#canUseProjectFolder(root)) return
    this.#patch({ newWorktreeFor: root })
  }

  /** Asks to confirm removing the worktree at `path` (`RemoveWorktree`), or puts the question away. */
  askRemoveWorktree(path: string | null): void {
    this.#patch({ removeWorktreeFor: path })
  }

  /**
   * Points a draft at a place — the one in front when it is a draft, or a
   * fresh one when a conversation or a tool has the pane.
   *
   * Never a second draft over one being typed: choosing where the message
   * goes is a decision about the message already in the composer, and
   * replacing the pane would put the choice on an empty one. `null` points
   * it back at the open folder.
   */
  startDraftIn(place: DraftPlace | null, options: { readonly remember?: boolean } = {}): void {
    // The choice is about the draft — the main area's conversation pane —
    // however the focus sits: a tool pane holding it must not turn the choice
    // into a fresh draft, which would drop the hand-off the draft carries.
    const onDraft = panes(this.#snapshot.layout.root).some(
      (pane) => pane.view.kind === 'conversation' && !sessionOf(pane),
    )
    if (!onDraft) this.newDraft()
    const workspace = this.#snapshot.workspace
    if (options.remember !== false) this.#rememberPlaceChoice(workspace, place)
    let shown: DraftPlace | null = place ?? (workspace ? { kind: 'existing', path: workspace.path, branch: workspace.git?.branch ?? null } : null)
    // The same choice again is the worktree already made; another one passes it by until Send.
    const box = newSessionDraftKey(this.#snapshot)
    const tree = this.#draftTrees.get(box)
    if (tree) {
      const same = tree.box === box && (place?.kind === 'existing' ? place.path === tree.path : place?.kind === 'worktree' && sameChoice(tree, place))
      this.#keepDraftTree(box, { ...tree, passed: !same })
      if (same) shown = madePlace(tree)
    }
    this.#patch({ draftPlace: shown })
  }

  // ------------------------------------------------- a draft's own worktree

  /** This window's own: by the draft box each was made for, or by the message that has taken it. */
  readonly #draftTrees = new Map<string, DraftWorktree>()
  #draftTreeWrite: Promise<unknown> = Promise.resolve()
  #windowName = windowName()
  /** This load of the page: what tells it from a copy under the same name. */
  readonly #page = crypto.randomUUID()
  /** Run setup's worktrees that are still being made, and the start that has taken each one's box since. */
  readonly #pendingSetups = new Set<PendingSetup>()
  /** By a worktree's path: the taking back of a stopped start that had it. */
  readonly #clearing = new Map<string, Promise<void>>()
  /** Other windows that have records here, until the desk says one is gone for good. */
  readonly #others = new Set<string>()
  readonly #setupTerminals = new Map<string, string>()

  /** One record, applied to what the host holds now, so another window's records are not written over. */
  #writeKept(key: string, tree: () => DraftWorktree | undefined): void {
    this.#draftTreeWrite = this.#draftTreeWrite.then(async () => {
      try {
        const held = readDraftWorktrees((await this.transport.request('app/state/get', {}))?.['draftWorktrees'])
        const now = tree()
        if (now) held[key] = now
        else delete held[key]
        await this.#writePreference({ draftWorktrees: held }, 'Which worktree was made for a draft')
      } catch { /* this window still knows */ }
    })
  }

  #setDraftTree(owner: string, tree: DraftWorktree | null): void {
    if (tree) this.#draftTrees.set(owner, tree)
    else if (!this.#draftTrees.delete(owner)) return
    this.#writeKept(keptKey(this.#windowName, owner), () => this.#draftTrees.get(owner))
  }

  /** From the press the draft's worktree is this start's alone, one still being made included. */
  #holdForStart(start: FirstStart, awaited: PendingSetup | undefined): void {
    this.#giveToStart(start)
    for (const pending of this.#pendingSetups) {
      if (pending.box !== start.page.draftKey || pending.holder) continue
      pending.holder = start
      pending.awaited = pending === awaited
    }
  }

  #giveToStart(start: FirstStart): void {
    const box = start.page.draftKey, tree = this.#draftTrees.get(box)
    if (!tree) return
    this.#setDraftTree(box, null)
    this.#setDraftTree(savedOwner(start.id), tree)
  }

  /** A start came back without a chat: its worktree is the draft's again, unless the box has one of its own by now. */
  #giveBackDraftTree(start: FirstStart): void {
    const owner = savedOwner(start.id), tree = this.#draftTrees.get(owner)
    if (!tree) return
    this.#setDraftTree(owner, null)
    const box = start.page.draftKey
    if (this.#draftTrees.has(box)) void this.#dropDraftTree(tree)
    // Its words are not back in the box yet, so it has not been seen with any.
    else this.#setDraftTree(box, { ...tree, box, worded: false })
  }

  /** The worktree a saved message keeps, whichever window filed it: the desk says whose the message is. */
  async #messageTree(id: string, take = true): Promise<DraftWorktree | undefined> {
    const owner = savedOwner(id), own = this.#draftTrees.get(owner)
    if (own) return own
    const answer = await this.transport.request('app/state/get', {}).catch(() => null)
    const found = Object.entries(readDraftWorktrees(answer?.['draftWorktrees'])).find(([key]) => keptOwner(key)?.owner === owner)
    if (!found) return undefined
    if (take) {
      this.#writeKept(found[0], () => undefined)
      this.#setDraftTree(owner, found[1])
    }
    return found[1]
  }

  /** A draft has one: the one it had before goes, if it holds nothing of its own. */
  #keepDraftTree(owner: string, tree: DraftWorktree): void {
    const before = this.#draftTrees.get(owner)
    this.#setDraftTree(owner, tree)
    if (before && before.path !== tree.path) void this.#dropDraftTree(before)
  }

  /** The desk removes it only when it holds nothing of its own, and otherwise says in one line that it stays. */
  async #dropDraftTree({ path, root, branch, head }: DraftWorktree): Promise<void> {
    try {
      // A stopped start's chat is taken back first: it is no reason to keep the folder.
      await this.#clearing.get(path)
      const answer = await this.transport.request('worktree/draftDrop', { path, root, branch, head })
      if (answer?.kept) this.resultNotice('warning', homeRelativeText(answer.kept, this.#snapshot.home))
      else {
        const terminal = this.#setupTerminals.get(path)
        if (terminal) this.closeTerminal(terminal)
        this.#setupTerminals.delete(path)
      }
      await this.loadWorktrees()
    } catch (error) {
      this.resultNotice('warning', `The worktree made for your draft is still at ${homeRelativeText(path, this.#snapshot.home)}: ${describe(error)}`)
    }
  }

  /** The place a draft's first message starts in: the worktree made for it, where that still fits and nobody changed it. */
  async #takeDraftTree(start: FirstStart, place: FailedStart['place']): Promise<FailedStart['place']> {
    const { draftKey: box, runtime, checkout, place: page } = start.page
    const tree = this.#draftTrees.get(savedOwner(start.id))
    // A setup still making its worktree hands that one over itself.
    if (!tree || checkout) return place
    const made = page.draftPlace?.kind === 'existing' && page.draftPlace.made === true
    const fits = tree.box === box && !tree.passed && tree.runtime === runtime && (made ? place.cwd === tree.path
      : place.worktree !== undefined && place.cwd !== null &&
        sameChoice(tree, { root: place.cwd, name: place.worktree, ...(place.base ? { base: place.base } : {}), ...(place.fromDefault ? { fromDefault: true } : {}) }))
    if (fits) {
      const clearing = this.#clearing.get(tree.path)
      if (clearing) {
        this.#updateDraftStart(start, { stage: 'worktree' })
        await start.step(() => clearing)
      }
      // An answer that does not come is a doubt: a new one is made, and this one is judged again before it goes.
      const state = await start.step(() => this.transport.request('worktree/draftState',
        { path: tree.path, branch: tree.branch, head: tree.head, ...(tree.settled ? { settled: tree.settled } : {}), ...(tree.setup ? { setup: tree.setup } : {}) })
        .catch(() => ({ takeable: false, stateId: null })))
      if (state?.takeable !== false) return { cwd: tree.path, whole: true }
    }
    // The page named the made one, so the choice behind it is asked for afresh.
    return made ? { cwd: tree.root, worktree: tree.name, ...(tree.base ? { base: tree.base } : {}), ...(tree.fromDefault ? { fromDefault: true } : {}), whole: true } : place
  }

  /** A chat started. A worktree it works in is the chat's now; one its message still keeps was passed by, and goes. */
  #draftSent(owner: string | undefined, folders: readonly (string | undefined)[]): void {
    for (const [one, tree] of [...this.#draftTrees]) if (folders.includes(tree.path)) this.#setDraftTree(one, null)
    const passed = owner ? this.#draftTrees.get(owner) : undefined
    if (!owner || !passed) return
    this.#setDraftTree(owner, null)
    void this.#dropDraftTree(passed)
  }

  /** Run setup's worktree is made: it is filed with the draft it was made for, or with the start that has taken that since. */
  #fileSetupTree(pending: PendingSetup, tree: DraftWorktree, clicked: { readonly id: number; readonly place: DraftPlace }): void {
    const { holder, awaited } = pending
    const inBox = (): void => {
      // Still the same draft: it may have moved to another project's box meanwhile.
      const owner = draftIdOf(this.#snapshot) === clicked.id ? newSessionDraftKey(this.#snapshot) : tree.box
      const now = this.#snapshot.draftPlace
      const passed = owner === tree.box && now !== null && now !== clicked.place && !(now.kind === 'worktree' && sameChoice(tree, now))
      const held = this.#draftTrees.get(owner)
      // A later click's worktree is there already: this one was passed by before it was made.
      if (passed && held && !held.passed) void this.#dropDraftTree(tree)
      else this.#keepDraftTree(owner, { ...tree, worded: Boolean(this.drafts.live(owner)), ...(passed ? { passed: true } : {}) })
    }
    if (!holder || holder.stopped) inBox()
    // The start that waits for it has it from the start.
    else if (awaited && holder.outcome === undefined) this.#keepDraftTree(savedOwner(holder.id), tree)
    // Sent from under it with another place: it goes once a chat or the Inbox has that message.
    else void holder.ended.then((knows) => { if (knows) void this.#dropDraftTree(tree); else inBox() })
  }

  /**
   * Keeps the page and the draft's worktree together through every change: a
   * draft that comes back comes back to it, and one that was emptied and then
   * left is thrown away with it.
   */
  #followDraftTrees(next: { -readonly [K in keyof AppSnapshot]: AppSnapshot[K] }): void {
    if (this.#draftTrees.size === 0 && this.#others.size === 0) return
    const front = (snapshot: AppSnapshot): { readonly box: SessionKey; readonly id: number } | null => {
      const pane = panes(snapshot.layout.root).find((one) => one.view.kind === 'conversation' && one.view.session === null)
      return pane ? { box: newSessionDraftKey(snapshot), id: draftIdOf(snapshot, pane.id) } : null
    }
    const before = front(this.#snapshot), after = front(next)
    const arrived = after !== null && (before?.box !== after.box || before.id !== after.id)
    // Not waited for: what is learned is there for the draft as it stands then.
    if (arrived && this.#others.size > 0) void this.#takeUp()
    if (before && (!after || arrived)) {
      const tree = this.#draftTrees.get(before.box)
      if (tree) {
        if (this.drafts.live(before.box)) {
          if (!tree.worded) this.#setDraftTree(before.box, { ...tree, worded: true })
        } else if (tree.worded) {
          this.#setDraftTree(before.box, null)
          void this.#dropDraftTree(tree)
        }
      }
    }
    const tree = after && this.#draftTrees.get(after.box)
    if (!tree || tree.box !== after.box || tree.passed || next.draftHandoff || !madeFrom(next.workspace, tree)) return
    if (arrived && next.draftPlace === null) next.draftPlace = madePlace(tree)
    const shown = next.draftPlace
    if (!next.activeRuntime || (shown?.kind !== 'existing' && shown?.kind !== 'worktree') || !shown.made) return
    if ((next.activeRuntime === tree.runtime) !== (shown.kind === 'existing')) {
      next.draftPlace = shown.kind === 'existing' ? askedAgain(tree) : madePlace(tree)
    }
  }

  /** What is kept in the preferences: this window's own from before a reload, and what gone windows left. */
  #adoptDraftTrees(value: unknown): void {
    for (const [key, tree] of Object.entries(readDraftWorktrees(value))) {
      const filed = keptOwner(key)
      if (!filed) continue
      // Only words this window has seen can have been erased: the desk may not have given them back yet.
      if (filed.window === this.#windowName) {
        if (!this.#draftTrees.has(filed.owner)) this.#draftTrees.set(filed.owner, { ...tree, worded: Boolean(this.drafts.live(tree.box)) })
      } else if (!isMessageOwner(filed.owner)) this.#others.add(filed.window)
    }
    this.#showMadePlace()
    void this.#takeUp()
  }

  /** Another window's is left alone until the desk knows that one is gone. Nothing waits for that. */
  async #takeUp(): Promise<void> {
    if (this.#others.size === 0) return
    const answer = await this.transport.request('app/window', { window: this.#windowName, page: this.#page, ask: [...this.#others] }).catch(() => null)
    const gone = new Set((answer?.gone ?? []).filter((window) => this.#others.delete(window)))
    if (gone.size === 0) return
    // Read now: it may have made another one since this window last looked.
    const kept = await this.transport.request('app/state/get', {}).catch(() => null)
    for (const [key, tree] of Object.entries(readDraftWorktrees(kept?.['draftWorktrees']))) {
      const filed = keptOwner(key)
      if (!filed || !gone.has(filed.window) || isMessageOwner(filed.owner)) continue
      this.#writeKept(key, () => undefined)
      if (this.#draftTrees.has(filed.owner)) void this.#dropDraftTree(tree)
      else this.#setDraftTree(filed.owner, { ...tree, worded: Boolean(this.drafts.live(tree.box)) })
    }
    this.#showMadePlace()
  }

  /**
   * Tells the desk this window is here. A name a living page has already is a
   * copy's, from a duplicated tab: this one takes its own, and what is filed
   * under the old one stays that page's.
   */
  async #announceWindow(): Promise<void> {
    const answer = await this.transport.request('app/window', { window: this.#windowName, page: this.#page })
    if (!answer?.taken) return
    this.#windowName = newWindowName()
    await this.transport.request('app/window', { window: this.#windowName, page: this.#page })
  }

  /** The draft in front shows the worktree made for it, where nothing else was chosen. */
  #showMadePlace(): void {
    const tree = this.#draftTrees.get(newSessionDraftKey(this.#snapshot))
    if (tree && !tree.passed && this.#snapshot.draftPlace === null && !this.#snapshot.draftHandoff && madeFrom(this.#snapshot.workspace, tree)) {
      this.#patch({ draftPlace: madePlace(tree) })
    }
  }

  /**
   * Runs a setup command in a worktree. Where the worktree is a draft's, what
   * it holds when the command ends is noted, so that what the setup wrote is
   * not later taken for somebody's change.
   */
  async runSetupIn(cwd: string, command: string): Promise<void> {
    let id: string | undefined
    let early: EarlyTerminalOutput | undefined
    const kept = (): [string, DraftWorktree] | undefined => [...this.#draftTrees].find(([, tree]) => tree.path === cwd)
    const running = kept()
    if (running) this.#setDraftTree(running[0], { ...running[1], setup: command })
    // A quick command can end before `terminal/open` answers with its id.
    this.#earlyOutputHolds += 1
    try {
      id = await this.openTerminal({ cwd, command })
      if (id) early = this.#earlyOutput.get(id)
    } finally {
      this.#earlyOutputHolds -= 1
      if (this.#earlyOutputHolds === 0) this.#earlyOutput.clear()
      else if (id) this.#earlyOutput.delete(id)
    }
    if (!id) return
    this.#setupTerminals.set(cwd, id)
    const ended = async (): Promise<void> => {
      const held = kept()
      if (!held) return
      const { branch, head } = held[1]
      const state = await this.transport.request('worktree/draftState', { path: cwd, branch, head, setup: command }).catch(() => null)
      const now = kept()
      if (now && state?.stateId) this.#setDraftTree(now[0], { ...now[1], settled: state.stateId })
    }
    if (early?.exitCode !== undefined) { void ended(); return }
    const off = this.onTerminal(id, (notification) => {
      if (notification.method !== 'terminal/exited') return
      off()
      void ended()
    })
  }

  /**
   * The projects whose next sessions the person chose to start in the folder
   * itself rather than in a worktree of its own. A new draft opens the way
   * the last one was chosen for that project; a worktree armed by name is the
   * one draft's business and clears it, as does choosing New worktree.
   */
  #localDraftFolders = new Set<string>()
  #folderWrite: Promise<unknown> = Promise.resolve()
  #rememberPlaceChoice(workspace: WorkspaceEntry | null, place: DraftPlace | null): void {
    if (!workspace) return
    const local = place === null || (place.kind === 'existing' && place.path === workspace.path)
    if (!local && place?.kind !== 'worktree') return
    if (this.#localDraftFolders.has(workspace.path) === local) return
    if (local) this.#localDraftFolders.add(workspace.path)
    else this.#localDraftFolders.delete(workspace.path)
    // One project's entry, applied to what the host holds now, so a second
    // window's choice for another project is not written over, and a project
    // that is no longer saved is let go.
    const path = workspace.path
    this.#folderWrite = this.#folderWrite.then(async () => {
      try {
        const held = (await this.transport.request('app/state/get', {}))?.['localDraftFolders']
        // Until the project list has loaded nothing can be said to be gone.
        const listed = this.#snapshot.workspaces.map((one) => one.path)
        const saved = { has: (one: string) => listed.length === 0 || one === path || listed.includes(one) }
        const next = new Set((Array.isArray(held) ? held : []).filter((one): one is string => typeof one === 'string' && saved.has(one) && one !== path))
        if (local) next.add(path)
        this.#localDraftFolders = new Set([...next, ...[...this.#localDraftFolders].filter((one) => saved.has(one))])
        await this.#writePreference({ localDraftFolders: [...next] }, 'Where new sessions start')
      } catch { /* the choice still holds for this window */ }
    })
  }
  #rememberedPlace(workspace: WorkspaceEntry | null): DraftPlace | null {
    return workspace && this.#localDraftFolders.has(workspace.path)
      ? { kind: 'existing', path: workspace.path, branch: workspace.git?.branch ?? null }
      : null
  }

  /**
   * Arms the draft to start in a new worktree of `root`, cut on Send or Run setup.
   *
   * The host cuts a worktree only inside a folder it has open, and a draft
   * belongs to the workspace it is in — so a project reached from its own
   * row is opened first, as "New session" on that row does. False when it
   * could not be, and the draft is left as it was.
   */
  async armWorktree(root: string, name: string, base?: string, expected = projectActionFolder(this.#snapshot, root)): Promise<boolean> {
    if (!this.#canUseProjectFolder(root)) return false
    const here = workspaceFolderAt(this.#snapshot.workspace, root)
    if (!here && this.#snapshot.workspace?.path !== root) {
      if (await this.#selectWorkspace(root, false, { expectedFolder: expected ?? { path: root } }) === null) return false
    } else if (expected) {
      const navigation = this.#navigationEpoch
      const verified = await this.transport.request('workspace/verifyFolder', { folder: expected }).catch(() => null)
      if (navigation !== this.#navigationEpoch) return false
      if (verified !== true) {
        this.resultNotice('warning', FOLDER_UNVERIFIED, undefined, undefined, folderNotice(root))
        return false
      }
      this.#folderOpened(root)
    }
    if (this.#snapshot.workspace?.path !== root && !workspaceFolderAt(this.#snapshot.workspace, root)) return false
    this.startDraftIn({ kind: 'worktree', root, name, ...(base ? { base } : {}) })
    return true
  }

  /**
   * The setup on its way, and the draft it is for: the place it cuts, the
   * navigation and the runtime it was clicked in. A repeated click on that
   * same draft gets the same answer; a click on another draft or project
   * starts its own setup rather than waiting for one the navigation has
   * already made moot (#2560).
   */
  #worktreeSetupOpening: { readonly place: DraftPlace | null; readonly navigation: number; readonly runtime: RuntimeId | null; readonly pending: PendingSetup; readonly done: Promise<boolean>; readonly checkout: () => Promise<Worktree> } | null = null

  /** Explicit setup is the one draft action that creates its checkout before Send. */
  runWorktreeSetup(command: string): Promise<boolean> {
    const navigation = this.#navigationEpoch, runtime = this.#snapshot.activeRuntime
    const opening = this.#worktreeSetupOpening
    if (opening && opening.place === this.#snapshot.draftPlace && opening.navigation === navigation && opening.runtime === runtime) return opening.done
    if (!runtime || !command.trim()) return Promise.resolve(false)
    // A chat that is starting asks for this draft's worktree itself: asking here too would cut a second one.
    if (this.#snapshot.draftsStarting.has(draftIdOf(this.#snapshot))) return Promise.resolve(false)
    const automatic = this.#snapshot.draftPlace === null && !this.#snapshot.draftHandoff?.cwd && canIsolateDraft(this.#snapshot.workspace)
    const place = automatic ? this.#armAutomaticWorktree(this.#snapshot.workspace!.path) : this.#snapshot.draftPlace
    if (place?.kind !== 'worktree') return Promise.resolve(false)
    const make = async (): Promise<Worktree> => {
      const expectedFolder = workspaceFolderAt(this.#snapshot.workspace, place.root)
      return this.transport.request('worktree/create', { root: expectedFolder?.path ?? place.root, name: place.name,
        ...(expectedFolder ? { expectedFolder } : {}),
        ...(place.base ? { base: place.base } : {}), ...(place.fromDefault ? { fromDefault: true } : {}) })
    }
    // The draft it is for, as it stands at the click.
    const clicked = { id: draftIdOf(this.#snapshot), place }
    const pending: PendingSetup = { box: newSessionDraftKey(this.#snapshot) }
    this.#pendingSetups.add(pending)
    const made = make()
    void made.catch(() => {}).then(() => {
      // Filed below as soon as it is made; from then on a press finds it in the box.
      this.#pendingSetups.delete(pending)
    })
    const run = async (): Promise<boolean> => {
      try {
        const created = await made
        void this.loadWorktrees()
        if (created.branch && created.head) {
          this.#fileSetupTree(pending, { path: created.path, branch: created.branch, head: created.head, box: pending.box, root: place.root,
            name: place.name, runtime, ...(place.base ? { base: place.base } : {}), ...(place.fromDefault ? { fromDefault: true } : {}) }, clicked)
        }
        // Allocation belongs to the click, but a newer draft or runtime must
        // not inherit its command or be repointed by its late answer.
        if (this.#snapshot.draftPlace !== place || this.#navigationEpoch !== navigation || this.#snapshot.activeRuntime !== runtime) {
          this.resultNotice('info', 'The worktree was created. Setup was not started because the draft changed.')
          return false
        }
        this.#patch({ draftPlace: { kind: 'existing', path: created.path, branch: created.branch,
          ...([...this.#draftTrees.values()].some((tree) => tree.path === created.path) ? { made: true as const } : {}) } })
        await this.runSetupIn(created.path, command)
        return true
      } catch (error) { this.resultNotice('error', describe(error)); return false }
    }
    // Keyed by the place it cuts, which the automatic case has just armed as the draft's.
    const done = run()
    const entry = { place, navigation, runtime, pending, done, checkout: () => done.then(() => made) }
    this.#worktreeSetupOpening = entry
    void entry.done.finally(() => { if (this.#worktreeSetupOpening === entry) this.#worktreeSetupOpening = null })
    return entry.done
  }

  /**
   * Brings a worktree's branch back to the main checkout
   * (`worktree/bringHome`). Resolves to null when it is done, or to what
   * went wrong in the host's own words — the dialog that asked shows the
   * refusal where the click was, not as a toast gone by the time anyone
   * looks for it. 'changed' when the worktree is no longer as the question said
   * (`expect`), or a file Git has only in part is there that it did not name:
   * nothing moved, and the dialog asks again.
   *
   * A conversation cannot follow its folder: its working directory was
   * fixed when it began, and the folder is gone. So the one in front, if it
   * lived there, is carried to a draft in the main checkout by the hand-off
   * packet — the same agent, the packet any hand-off sends — and every other
   * pane still pointed at the folder is closed, as removal closes them.
   */
  async bringWorktreeHome(path: string, partlyInGit?: string, expect?: string): Promise<string | null> {
    const key = this.#snapshot.activeSessionKey
    const inside = (cwd: string): boolean => isPathInside(cwd, path)
    // Read before asking: a refusal can take the folder with it, and then the
    // list is the one place that still says where home was.
    const listed = this.#snapshot.worktrees.some((entry) => entry.path === path)
    const main = this.#snapshot.worktrees.find((entry) => entry.isMain)?.path
    const home = await this.transport
      .request('worktree/bringHome', { path, ...(expect ? { expect } : {}), ...(partlyInGit ? { partlyInGit } : {}) })
      .catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code !== 'worktreeChanged') return describe(error)
        this.resultNotice('warning', describe(error), undefined, undefined, worktreeReviewNotice(path))
        return null
      })
    if (home === null) return 'changed'
    if (typeof home === 'string') {
      // A refusal usually moves nothing. But a switch refused after the
      // worktree had gone, with git refusing to put it back, leaves the folder
      // gone too — and git's own list is what says so. It is asked of the main
      // checkout, which a refusal never moves (the worktree may have been the
      // open folder, and gone), and only a list that was actually read counts:
      // one that could not be read says nothing about the folder. Nor does an
      // empty one — a repository that was read lists its main checkout at
      // least, so an empty answer is the host failing to resolve it.
      const now = main ? await this.transport.request('worktree/list', { root: main }).catch(() => null) : null
      await this.loadWorktrees()
      if (listed && now !== null && now.length > 0 && !now.some((entry) => entry.path === path)) {
        // What a removal does, and the words where they will stay: the dialog
        // that asked closes with the pane it belongs to.
        this.resultNotice('warning', home)
        if (main && this.#snapshot.workspace && inside(this.#snapshot.workspace.path)) await this.openWorkspace(main)
        this.#closeConversationsWhere(inside)
      }
      return home
    }

    this.withdrawNotice(worktreeNotice(path))
    this.withdrawNotice(worktreeReviewNotice(path))
    const folder = home.root.split('/').filter(Boolean).at(-1) ?? home.root
    this.resultNotice(
      'info',
      `${home.from ? `${folder} switched from ${home.from} to ${home.branch}.` : `${folder} is on ${home.branch} now.`}` +
        (home.stays ? '' : ' The worktree folder is gone; the branch keeps every commit.'),
    )
    if (home.warning) this.resultNotice('warning', home.warning)
    // A worktree opened as the workspace went with its folder.
    if (this.#snapshot.workspace && inside(this.#snapshot.workspace.path)) await this.openWorkspace(home.root)
    const session = key ? this.#snapshot.sessions.get(key) : undefined
    if (key && session && inside(session.cwd)) {
      await this.handOff(splitSessionKey(key).runtime, 'summary', key, { cwd: home.root })
    }
    this.#closeConversationsWhere(inside)
    // The main checkout's branch changed under the window; read it again.
    await this.loadWorkspaces()
    return null
  }

  /**
   * Closes every conversation that lives in a folder that is gone — in a pane,
   * and in a panel. Docking a conversation is refused today, but a stored
   * layout still restores one and `#resumeVisible` resumes it, so it is
   * released and undocked, as closing a pane releases one: the agent is told
   * its conversation is over rather than left running in a folder that is gone.
   */
  #closeConversationsWhere(gone: (cwd: string) => boolean): void {
    for (const pane of panes(this.#snapshot.layout.root)) {
      const key = sessionOf(pane)
      const session = key ? this.#snapshot.sessions.get(key) : undefined
      if (session && gone(session.cwd)) this.closePane(pane.id, { endWork: true })
    }
    for (const entry of mountedViewsIn(this.#snapshot.workbench)) {
      const view = entry.mounted.view
      const session = view.kind === 'conversation' && view.session ? this.#snapshot.sessions.get(view.session) : undefined
      if (session && gone(session.cwd)) {
        this.#release(view, { endWork: true })
        this.#setWorkbench(undockIn(this.#snapshot.workbench, entry.mounted.id))
      }
    }
  }

  // ---------------------------------------------------------------- the team

  /** The user adds work to one room's board. */
  async teamAdd(
    room: string,
    args: {
      title: string
      detail?: string
      files?: readonly string[]
      dependsOn?: readonly number[]
      plan?: number
    },
  ): Promise<Intent> {
    return await this.transport.request('team/add', { room, ...args })
  }

  /**
   * The user's verbs over an intent; the host referees, so these always win.
   *
   * `reason` is read on `block` and ignored by the rest. Stopping a job used to
   * be something only the agent holding it could do, so a person who knew a job
   * should not be worked could only abandon it — which says something else, and
   * says it permanently.
   */
  async teamIntent(
    room: string,
    id: number,
    action: 'reopen' | 'abandon' | 'done' | 'release' | 'block',
    reason?: string,
    /**
     * What the person answered, on a card a flow addressed to them. Read on
     * `done`; it is the word the next rule branches on.
     */
    outcome?: string,
    /** The person's own context package, for whatever depends on this card. */
    context?: string,
  ): Promise<void> {
    await this.transport.request('team/intent', {
      room,
      id,
      action,
      ...(reason ? { reason } : {}),
      ...(outcome ? { outcome } : {}),
      ...(context ? { context } : {}),
    })
  }

  /** Posts into the channel — to one member, or to everyone in the room. */
  async teamPost(
    room: string,
    text: string,
    to?: { runtime: RuntimeId; sessionId: SessionId },
  ): Promise<void> {
    const idle = this.#idleAmong(to ? [to] : [])
    await this.transport.request('team/post', { room, text, ...(to ? { to } : {}) })
    sayOwnMessage(idle)
  }

  /**
   * One message to many members, each with its own values, as one action:
   * the host fills the template per recipient, delivers them together and
   * commits the board once.
   */
  async teamHandout(
    room: string,
    template: string,
    recipients: readonly {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly vars?: Readonly<Record<string, string>>
    }[],
  ): Promise<{ batch: string; delivered: number; queued: number; refused: number }> {
    const idle = this.#idleAmong(recipients)
    const tally = await this.transport.request('team/handout', { room, template, recipients })
    sayOwnMessage(idle)
    return tally
  }

  /** The members a message reaches now. One at work has it queued, and its transcript stays where it is read. */
  #idleAmong(members: readonly { readonly runtime: RuntimeId; readonly sessionId: SessionId }[]): SessionKey[] {
    return members.map(one => sessionKey(one.runtime, one.sessionId)).filter(key => {
      const session = this.#snapshot.sessions.get(key)
      return session !== undefined && !isBusy(session)
    })
  }

  /** Board-only mode: off stops agents messaging; claims and signals continue. */
  async teamMessaging(room: string, enabled: boolean): Promise<void> {
    await this.transport.request('team/messaging', { room, enabled })
  }

  /**
   * What one member does with a message addressed to it.
   *
   * The narrow form of board-only: that switch governs every message in the
   * room, this one governs the conversation you point at. `hold` is the
   * interesting mode — nothing is lost, the messages pile up and the chat's
   * "held" count releases them — and it is what a member mid-refactor wants
   * rather than being cut off.
   */
  async setTeamInbound(runtime: RuntimeId, sessionId: SessionId, mode: TeamInbound): Promise<void> {
    await this.transport.request('team/inbound', { runtime, sessionId, mode })
  }

  /** Asks the Team's reviewer to read what it has not read yet, on a Team without a Flow. */
  async teamAskReview(room: string): Promise<void> {
    await this.transport.request('team/ask-review', { room })
  }

  /** Tells those that have not heard of the changes this card is to fix. */
  async teamTellFix(room: string, card: number): Promise<void> {
    await this.transport.request('team/tell-fix', { room, card })
  }

  /** Releases one held message to its receiver. */
  async teamDeliver(room: string, entryId: string): Promise<void> {
    await this.transport.request('team/deliver', { room, entryId })
  }

  /**
   * Who a post can reach in this room, attested by the host. The panel must
   * not derive this from the folder — membership is explicit, and a worktree's
   * conversation belongs to the workspace its checkout hangs off, which only
   * the host resolves.
   */
  async teamPeers(room: string): Promise<readonly TeamPeerInfo[]> {
    return await this.transport.request('team/peers', { room })
  }

  // ------------------------------------------------------------------- Goals

  /** A project list owns its scope once received. A removed room invalidates all older replies about it. */
  #goalLists = new Map<string | undefined, { removed: Set<GoalId>; refreshedRoots: Set<string> }>()
  #goalReadOrder = 0
  #teamConnection = 0
  #teamSnapshotEpoch: string | undefined
  // A document revision orders complete views. Within it, boards can also arrive independently.
  // Presence survives a revision advance from an older read, so an intervening omission cannot erase it.
  #goalOrders = new Map<GoalId, { view: number; board: number; present: number }>()
  #goalReads = new Map<GoalId, {
    pending: number; latest: number; omissions: { order: number; applies: (root?: string) => boolean }[]
  }>()

  #currentTeamCapture(captured?: TeamSnapshotOrder): boolean {
    if (!captured) return true
    this.#teamSnapshotEpoch ??= captured.epoch
    return captured.epoch === this.#teamSnapshotEpoch
  }

  #keepGoalMarks(view: GoalView): void {
    const current = this.#snapshot.goals.get(view.goal.id)
    if (!current || !this.#currentTeamCapture(view.captured)) return
    const lastSeenAt = Math.max(current.lastSeenAt ?? 0, view.lastSeenAt ?? 0)
    const readyAt = Math.max(current.readyAt ?? 0, view.readyAt ?? 0)
    if (lastSeenAt !== (current.lastSeenAt ?? 0) || readyAt !== (current.readyAt ?? 0)) {
      this.#patch({ goals: new Map(this.#snapshot.goals).set(view.goal.id, { ...current, lastSeenAt, readyAt }) })
    }
  }

  #mergeGoal(view: GoalView, order: number, live: boolean): GoalView {
    const id = view.goal.id
    const current = this.#snapshot.goals.get(id)
    const prior = this.#goalOrders.get(id) ?? { view: 0, board: 0, present: 0 }
    const revision = current ? view.goal.revision - current.goal.revision : 0
    const viewOrder = compareTeamCapture(view.captured, current?.captured)
    const currentBoard = this.#snapshot.teams.get(id) ?? current?.board
    const boardOrder = compareTeamCapture(view.board.captured, currentBoard?.captured)
    const newHost = current?.captured && (view.captured ? view.captured.epoch !== current.captured.epoch : this.#teamSnapshotEpoch === undefined)
    // goal/seen also broadcasts a complete goal/changed. A mark alone has no authority over pending details.
    const markOnly = viewOrder === undefined && live && current && revision === 0 && (this.#goalReads.has(id) || this.#goalLists.size > 0)
      && sameGoalExceptMarks(current, view)
    const useView = !current || newHost || revision > 0 || (revision === 0 && !markOnly && (viewOrder ?? order - prior.view) >= 0)
    // A Goal read can wait on evidence or other list entries. The board in it and a pushed board
    // can each have been captured first, independently of the Goal's document revision.
    const useBoard = boardOrder === undefined ? newHost || revision > 0 || (revision === 0 && !markOnly && order >= prior.board) : boardOrder >= 0
    const board = useBoard ? view.board : currentBoard ?? view.board
    this.#goalOrders.set(id, {
      view: useView ? order : prior.view, board: useBoard ? order : prior.board, present: Math.max(order, prior.present),
    })
    const data = useView ? view : current
    const lastSeenAt = Math.max(newHost ? 0 : current?.lastSeenAt ?? 0, view.lastSeenAt ?? 0)
    const readyAt = Math.max(newHost ? 0 : current?.readyAt ?? 0, view.readyAt ?? 0)
    if (data.board === board && data.lastSeenAt === lastSeenAt && data.readyAt === readyAt) return data
    return { ...data, board, lastSeenAt, readyAt }
  }

  #keepGoal(view: GoalView, readOrder?: number): void {
    if (!this.#currentTeamCapture(view.captured)) return
    const merged = this.#mergeGoal(view, readOrder ?? ++this.#goalReadOrder, readOrder === undefined)
    if (merged === this.#snapshot.goals.get(view.goal.id) && merged.board === this.#snapshot.teams.get(view.goal.id) && !this.#snapshot.goalProblem) return
    const goals = new Map(this.#snapshot.goals).set(view.goal.id, merged)
    const teams = new Map(this.#snapshot.teams).set(view.goal.id, merged.board)
    this.#patch({ goals, teams, goalProblem: null })
  }

  async loadGoals(project?: string): Promise<void> {
    const root = project || undefined
    const connection = this.#teamConnection
    const order = ++this.#goalReadOrder
    const read = { removed: new Set<GoalId>(), refreshedRoots: new Set<string>() }
    if (root === undefined) this.#goalLists.clear()
    this.#goalLists.set(root, read)
    if (root === undefined) this.#patch({ goalList: { status: 'loading' }, goalProblem: null })
    try {
      const views = await this.transport.request('goal/list', root ? { root } : {})
      if (connection !== this.#teamConnection || this.#goalLists.get(root) !== read) return
      if (root !== undefined) this.#goalLists.get(undefined)?.refreshedRoots.add(root)
      const { refreshedRoots } = read
      const covers = (project?: string) => root !== undefined ? project === root
        : (project === undefined ? refreshedRoots.size === 0 : !refreshedRoots.has(project))
      const goals = new Map(this.#snapshot.goals)
      const teams = new Map(this.#snapshot.teams)
      const included = new Set(views.map(view => view.goal.id))
      for (const [id, existing] of goals) {
        if (!included.has(id) && covers(existing.goal.root) && (this.#goalOrders.get(id)?.present ?? 0) <= order) {
          goals.delete(id)
          teams.delete(id)
          this.#goalOrders.delete(id)
        }
      }
      for (const view of views) {
        if (!covers(view.goal.root) || read.removed.has(view.goal.id) || !this.#currentTeamCapture(view.captured)) continue
        const kept = this.#mergeGoal(view, order, false)
        goals.set(kept.goal.id, kept)
        teams.set(kept.goal.id, kept.board)
      }
      for (const [id, active] of this.#goalReads) {
        if (goals.has(id)) continue
        active.omissions.push({ order, applies: covers })
      }
      this.#patch({ goals, teams, goalProblem: null, ...(root === undefined ? { goalList: { status: 'ready' } as const } : {}) })
    } catch (error) {
      if (this.#goalLists.get(root) === read) {
        const problem = describe(error)
        this.#patch({ goalProblem: problem, ...(root === undefined ? { goalList: { status: 'failed', error: problem } as const } : {}) })
      }
      throw error
    } finally {
      if (this.#goalLists.get(root) === read) this.#goalLists.delete(root)
    }
  }

  async #refreshGoal(goal: GoalId, acknowledged: string): Promise<void> {
    const connection = this.#teamConnection
    const order = ++this.#goalReadOrder
    const reads = this.#goalReads.get(goal) ?? { pending: 0, latest: 0, omissions: [] }
    const root = this.#snapshot.goals.get(goal)?.goal.root ?? this.#snapshot.teams.get(goal)?.root
    const omitted = (project?: string) => reads.omissions.some(list => order < list.order && list.applies(project))
    reads.pending++
    reads.latest = order
    this.#goalReads.set(goal, reads)
    try {
      const view = await this.transport.request('goal/read', { goal })
      if (connection === this.#teamConnection && this.#goalReads.get(goal) === reads && !omitted(view.goal.root)) {
        this.#keepGoal(view, order)
      }
    } catch (error) {
      if (this.#goalReads.get(goal) === reads && reads.latest === order && !omitted(root)) {
        this.resultNotice('warning', `${acknowledged} Team details could not be refreshed. ${describe(error)}`, {
          label: 'Refresh Team', run: () => { void this.#refreshGoal(goal, acknowledged) },
        })
      }
    } finally {
      if (--reads.pending === 0 && this.#goalReads.get(goal) === reads) this.#goalReads.delete(goal)
    }
  }

  async #confirmedGoal(request: Promise<GoalView>): Promise<GoalView> {
    const connection = this.#teamConnection
    const view = await request
    if (connection === this.#teamConnection) this.#keepGoal(view)
    return view
  }

  async createGoal(input: Omit<GoalCreateInput, 'origin'>): Promise<GoalView> {
    return this.#confirmedGoal(this.transport.request('goal/create', input))
  }

  async startTeam(input: HostParams<'goal/start'>): Promise<GoalView> {
    return this.#confirmedGoal(this.transport.request('goal/start', input))
  }

  async updateGoal(
    goal: GoalId,
    revision: number,
    patch: { readonly sentence?: string; readonly dependsOn?: readonly GoalId[] },
  ): Promise<GoalView> {
    return this.#confirmedGoal(this.transport.request('goal/update', { goal, revision, ...patch }))
  }

  async seatGoal(input: GoalSeatRequest): Promise<SeatRecord> {
    const seat = await this.transport.request('goal/seat', input)
    void this.#refreshGoal(input.goal, 'The Agent was seated.')
    return seat
  }

  async assignGoal(goal: GoalId, card: number, session: SessionPointer): Promise<SeatRecord> {
    const seat = await this.transport.request('goal/assign', { goal, card, session })
    await this.#refreshGoal(goal, 'The conversation was assigned to the card.')
    return seat
  }

  async releaseGoal(goal: GoalId, seat: string): Promise<void> {
    try {
      await this.transport.request('goal/release', { goal, seat })
    } catch (error) {
      // The Seat can already be closed when its card, mail or lane fails to release.
      await this.#refreshGoal(goal, 'The release could not finish.')
      throw error
    }
    await this.#refreshGoal(goal, 'The member was released.')
  }

  /** Ends a Seat's turn and closes it, keeping its conversation. A run whose card it held waits for the person. */
  async stopSeat(goal: GoalId, seat: string): Promise<void> {
    try {
      await this.transport.request('goal/seat/stop', { goal, seat })
    } catch (error) {
      // As in `releaseGoal`: the Seat can already be closed when what it held fails to let go.
      await this.#refreshGoal(goal, 'The stop could not finish.')
      throw error
    }
    await this.#refreshGoal(goal, 'The Seat was stopped.')
  }

  async previewGoalWrap(goal: GoalId, choices: WrapChoices): Promise<WrapPreview> {
    return this.transport.request('goal/preview', { goal, choices })
  }

  async wrapGoal(goal: GoalId, stamp: string, choices: WrapChoices): Promise<GoalReceipt> {
    const before = this.#snapshot.goals.get(goal)?.goal
    const root = before?.root
    const receipt = await this.transport.request('goal/wrap', { goal, stamp, choices })
    await this.#refreshGoal(goal, 'The Team was wrapped.')
    // One notice, leading to what stayed: a worktree where it is removed, anything else on the Team's receipt.
    const { message, worktrees, branches } = putAway(receipt, !before || ownCheckouts(receipt, before, this.#snapshot.lanes))
    this.resultNotice('info', sanitizeText(message), worktrees && root
      ? { label: 'Show worktrees', run: () => this.showWorktrees(root) }
      : { label: branches ? 'Show what stayed' : 'Show receipt', run: () => this.requestTeamFrame(goal, 'receipt') })
    return receipt
  }

  async readGoalReceipt(goal: GoalId): Promise<GoalReceipt | null> {
    return this.transport.request('goal/receipt', { goal })
  }

  async loadLanePreferences(): Promise<void> {
    const [lanePreferences, lanes] = await Promise.all([
      this.transport.request('lane/preferences', {}),
      this.transport.request('lane/list', {}),
    ])
    this.#patch({ lanePreferences, lanes })
  }

  async saveLanePreferences(prefs: LanePreferences): Promise<void> {
    const lanePreferences = await this.transport.request('lane/preferences/set', prefs)
    this.#patch({ lanePreferences })
  }

  async releaseLane(lane: string): Promise<Lane> {
    const released = await this.transport.request('lane/release', { lane })
    this.#patch({ lanes: this.#snapshot.lanes.map((entry) => entry.id === released.id ? released : entry) })
    return released
  }

  async ackGoalMigration(): Promise<void> {
    await this.transport.request('goal/migration/ack', {})
    this.#patch({ goalMigrationPending: false })
  }

  openGoal(goal: string): void {
    this.openTeamRoom(goal)
  }

  // ---------------------------------------------------------------- findings

  /** Late-request discarding: the last call for a Goal wins, by generation rather than arrival order. */
  #findingsLoads = new Map<string, number>()
  /** One coalesced reload per Goal, built lazily: several `finding/changed` in one burst reload it once. */
  #findingsRefreshers = new Map<string, () => void>()
  #findingRunLoads = new Map<string, number>()
  #findingRunReading = new Map<string, { goal: GoalId; run: string; generation: number }>()
  #findingRunPinned = new Map<string, { goal: GoalId; run: string }>()
  #findingRunVisible = new Map<string, { goal: GoalId; run: string }>()

  /** Only active readers and Run rows on screen follow reviewer-result changes. */
  #findingRunReads(goal: GoalId): readonly string[] {
    return [...new Set([
      ...[...this.#findingRunPinned.values(), ...this.#findingRunVisible.values()]
        .filter(read => read.goal === goal).map(read => read.run),
    ])]
  }

  #refreshFindingRun(goal: GoalId, run: string): Promise<void> {
    return this.#readFindingRun(goal, run, JSON.stringify([goal, run]))
  }

  #findingsRefresh(goal: GoalId): void {
    let trigger = this.#findingsRefreshers.get(goal)
    if (!trigger) {
      trigger = coalesce(() => {
        const revisions = this.#snapshot.findingRevisions
        this.#patch({ findingRevisions: new Map(revisions).set(goal, (revisions.get(goal) ?? 0) + 1) })
        const current = this.#snapshot.findings.get(goal)
        if (current) void this.loadFindings(goal, current.filter)
        for (const run of this.#findingRunReads(goal)) void this.#refreshFindingRun(goal, run).catch(() => {})
      })
      this.#findingsRefreshers.set(goal, trigger)
    }
    trigger()
  }

  #findingRunsRefreshers = new Map<string, () => void>()

  /** The cached run views of a Goal only — its round, budget and who has finished — for a push that moves a run but not its ledger. */
  #findingRunsRefresh(goal: GoalId): void {
    let trigger = this.#findingRunsRefreshers.get(goal)
    if (!trigger) {
      trigger = coalesce(() => {
        for (const run of this.#findingRunReads(goal)) void this.#refreshFindingRun(goal, run).catch(() => {})
      })
      this.#findingRunsRefreshers.set(goal, trigger)
    }
    if (this.#findingRunReads(goal).length) trigger()
  }

  #withFindings(goal: GoalId, state: FindingsListState): void {
    const findings = new Map(this.#snapshot.findings)
    findings.set(goal, state)
    this.#patch({ findings })
  }

  /**
   * A page of a Goal's findings. With no cursor this is a fresh first page —
   * a filter change is a fresh read, never a slice of what is cached — and
   * the previous rows stay on screen, marked loading, until it lands. With a
   * cursor this appends to the cached rows of that same filter. A response
   * from a superseded call — the filter changed again, or a newer read for
   * this Goal is already in flight — is discarded rather than shown.
   */
  async loadFindings(goal: GoalId, filter: FindingFilter = 'all', cursor?: string): Promise<void> {
    const generation = (this.#findingsLoads.get(goal) ?? 0) + 1
    this.#findingsLoads.set(goal, generation)
    const previous = this.#snapshot.findings.get(goal)
    const appending = cursor !== undefined && previous !== undefined && previous.filter === filter
    const base = appending ? previous! : (previous?.filter === filter ? previous : emptyFindingsState(filter))
    this.#withFindings(goal, { ...base, loading: !appending, loadingMore: appending, error: null })
    try {
      const page = await this.transport.request('finding/list', {
        goal, filter, ...(cursor !== undefined ? { cursor } : {}),
      })
      if (this.#findingsLoads.get(goal) !== generation) return
      const onto = appending ? this.#snapshot.findings.get(goal) : undefined
      this.#withFindings(goal, {
        filter, rows: appending ? [...(onto?.rows ?? []), ...page.rows] : page.rows,
        next: page.next, totals: page.totals, problem: page.problem,
        loading: false, loadingMore: false, error: null, stale: false,
      })
    } catch (error) {
      if (this.#findingsLoads.get(goal) !== generation) return
      const kept = this.#snapshot.findings.get(goal) ?? emptyFindingsState(filter)
      this.#withFindings(goal, { ...kept, loading: false, loadingMore: false, error: describe(error), stale: true })
    }
  }

  /** One finding's history. Not cached in the snapshot: the detail panel owns its own request and its own paging. */
  async readFinding(goal: GoalId, finding: string, cursor?: string): Promise<FindingDetailPage> {
    return this.transport.request('finding/read', { goal, finding, ...(cursor !== undefined ? { cursor } : {}) })
  }

  async carryFindings(input: CarryFindingsInput): Promise<readonly FindingView[]> {
    const views = await this.transport.request('finding/carry', input)
    // The target's cache, if any, is of a ledger that just gained rows it did not read: drop it rather than patch it.
    this.#findingsLoads.set(input.goal, (this.#findingsLoads.get(input.goal) ?? 0) + 1)
    if (this.#snapshot.findings.has(input.goal)) {
      const findings = new Map(this.#snapshot.findings)
      findings.delete(input.goal)
      this.#patch({ findings })
    }
    return views
  }

  /**
   * The Goal's publication preference. Never written optimistically: the
   * cached Goal only ever reflects a confirmed value, so a refusal here
   * leaves the last confirmed one in place for the Switch to fall back to.
   */
  async setFindingPublication(goal: GoalId, revision: number, enabled: boolean): Promise<GoalView> {
    return this.#confirmedGoal(this.transport.request('finding/publication', { goal, revision, enabled }))
  }

  /** A run's findings, as a person reads and decides them. */
  async loadFindingRun(goal: GoalId, run: string): Promise<void> {
    const key = JSON.stringify([goal, run])
    this.#findingRunPinned.set(key, { goal, run })
    return this.#readFindingRun(goal, run, key)
  }

  /** A Runs row follows reviewer changes only while it is in the visible list. */
  async loadVisibleFindingRun(goal: GoalId, run: string): Promise<void> {
    const key = JSON.stringify([goal, run])
    this.#findingRunVisible.set(key, { goal, run })
    if (this.#findingRunReading.has(key)) return
    return this.#readFindingRun(goal, run, key)
  }

  /** Stop refreshing a Runs row after it scrolls out of view. */
  releaseVisibleFindingRun(goal: GoalId, run: string): void {
    const key = JSON.stringify([goal, run])
    if (this.#findingRunVisible.get(key)?.goal === goal) this.#findingRunVisible.delete(key)
  }

  async #readFindingRun(goal: GoalId, run: string, key: string): Promise<void> {
    const generation = (this.#findingRunLoads.get(key) ?? 0) + 1
    this.#findingRunLoads.set(key, generation)
    this.#findingRunReading.set(key, { goal, run, generation })
    try {
      const view = await this.transport.request('finding/run', { goal, run })
      if (this.#findingRunLoads.get(key) !== generation) return
      const findingRuns = new Map(this.#snapshot.findingRuns)
      findingRuns.set(run, view)
      this.#patch({ findingRuns })
    } finally {
      if (this.#findingRunReading.get(key)?.generation === generation) this.#findingRunReading.delete(key)
    }
  }

  async decideFindingRun(input: HostParams<'finding/decide'>): Promise<FindingRunView> {
    const view = await this.transport.request('finding/decide', input)
    this.#findingRunPinned.set(JSON.stringify([input.goal, input.run]), { goal: input.goal, run: input.run })
    const findingRuns = new Map(this.#snapshot.findingRuns)
    findingRuns.set(input.run, view)
    this.#patch({ findingRuns })
    return view
  }

  /** A run's postings that need a person, and the rounds kept on the desk. Not cached: the panel owns its request. */
  async readFindingPublications(goal: GoalId, run: string): Promise<FindingPublicationsView> {
    return this.transport.request('finding/publications', { goal, run })
  }

  /** Post again, skip or backfill; the run's own view is read again after, since its publication state moved. */
  async publishFinding(input: HostParams<'finding/publish'>): Promise<FindingPublicationsView> {
    try {
      return await this.transport.request('finding/publish', input)
    } finally {
      void this.loadFindingRun(input.goal, input.run).catch(() => {})
    }
  }

  // ------------------------------------------------------------------- flows

  /** The flows this project offers, from the files it keeps them in. */
  async listFlows(root: string): Promise<readonly FlowFile[]> {
    return (await this.transport.request('flow/list', { root })) as readonly FlowFile[]
  }

  /** One flow's text, exactly as it is on disk. */
  async readFlow(root: string, path: string): Promise<string> {
    return (await this.transport.request('flow/read', { root, path })) as string
  }

  /**
   * What this flow would do, spending nothing.
   *
   * Sends the *text* rather than a path, so what is checked is what is in the
   * box — a dialog that dry-ran the last saved version would approve a flow
   * nobody is about to run.
   */
  async dryRunFlow(
    root: string,
    source: string,
    answers?: Readonly<Record<string, readonly string[]>>,
  ): Promise<FlowDryRun> {
    return (await this.transport.request('flow/dry', {
      root,
      source,
      ...(answers ? { answers } : {}),
    })) as FlowDryRun
  }

  /** Seats the flow and opens its seed round. The only call here that spends. */
  async startFlow(
    room: string,
    source: string,
    options: { readonly path?: string; readonly vars?: Readonly<Record<string, string>> } = {},
  ): Promise<FlowRun> {
    const run = (await this.transport.request('flow/start', {
      room,
      source,
      ...(options.path ? { path: options.path } : {}),
      ...(options.vars ? { vars: options.vars } : {}),
    })) as FlowRun
    await this.loadFlowRuns(room)
    return run
  }

  /** Stops a run. The cards stay as the record; every seat is told to stand down. */
  async stopFlow(room: string, run: string): Promise<void> {
    await this.transport.request('flow/stop', { run })
    await this.loadFlowRuns(room)
  }

  /** Every run a room has had, for the surface that draws which round is open. */
  async loadFlowRuns(room: string): Promise<void> {
    try {
      const runs = (await this.transport.request('flow/runs', { room })) as readonly FlowRun[]
      const flowRuns = new Map(this.#snapshot.flowRuns)
      flowRuns.set(room, runs)
      this.#patch({ flowRuns })
    } catch {
      // A room the host no longer has is a room with no runs to draw.
    }
  }

  // ---------------------------------------------------------------- flows v2

  /**
   * Changes on a workspace switch or a lost connection. A flow surface reads
   * this when it starts a request and compares it again when the answer
   * lands: unequal means a newer root or a fresh connection has already
   * moved past what the answer describes, and it is discarded rather than
   * shown. Every method below is otherwise a pure passthrough — it caches
   * nothing in the snapshot itself, the same as `agentsIn`/`plansIn` — so
   * the binding is the caller's, not this store's.
   */
  #pendingRead = 0
  #answering = new Set<string>()

  #invalidateFlowCatalog(): void {
    this.#flowGeneration++
    this.#frontDoorGen++
    const front = this.#snapshot.frontDoor
    this.#patch({ flowCatalogEpoch: this.#snapshot.flowCatalogEpoch + 1,
      ...(front ? { frontDoor: { ...front, preview: null } } : {}) })
  }

  async refreshPendingConsent(): Promise<void> {
    const mine = ++this.#pendingRead
    try {
      const rows = await this.transport.request('consent/pending/read', {})
      if (mine === this.#pendingRead) this.#patch({ pendingConsent: rows })
    } catch {
      if (mine === this.#pendingRead) this.#patch({ pendingConsent: null })
    }
  }

  async answerPendingConsent(input: import('@harnessdesk/protocol').PendingConsentAnswer): Promise<void> {
    const row = this.#snapshot.pendingConsent?.find(item => item.id === input.id)
    if (!row || row.revision !== input.expectedRevision || (input.fromNowOn && !row.fromNowOn) || this.#answering.has(input.id)) {
      throw new Error('This request has changed. Review it again.')
    }
    this.#answering.add(input.id)
    try { await this.transport.request('consent/pending/answer', input) }
    finally {
      await this.refreshPendingConsent()
      this.#answering.delete(input.id)
    }
  }

  flowGeneration(): number {
    return this.#flowGeneration
  }

  /** The flows one project's catalogue offers: its own, then this Mac's, then the ones that ship. Throws. */
  async flowCatalog(root: string): Promise<readonly FlowEntry[]> {
    return this.transport.request('flow/catalog', { root })
  }

  /** One catalogue entry's exact source, as `flowCatalog` names it. Throws. */
  async flowSource(root: string, id: string, origin?: FlowOrigin): Promise<string> {
    return this.transport.request('flow/source', { root, id, ...(origin ? { origin } : {}) })
  }

  /**
   * What this flow would do, spending nothing: every seat it would open, its
   * guards and its commands verbatim. `flow/start-goal` redeems the token
   * this mints, for exactly the inputs and seating it was taken of.
   */
  async previewFlow(root: string, source: string, vars: Readonly<Record<string, string>> = {}, options?: FlowRunOptions & { readonly pluginSource?: import('@harnessdesk/protocol').PluginFlowSource; readonly continues?: string; readonly independent?: readonly string[] }): Promise<FlowPreview> {
    return this.transport.request('flow/preview', { root, source, vars, ...options })
  }

  async flowExecutionSource(run: string): Promise<{ readonly source: string; readonly vars: Readonly<Record<string, string>> }> {
    return this.transport.request('flow/execution/source', { run })
  }

  /** Starts a fresh Run; `continues` keeps it on the earlier Run's Team. */
  async startFlowGoal(input: HostParams<'flow/start-goal'>): Promise<FlowExecution> {
    return this.transport.request('flow/start-goal', input)
  }

  /** The whole-file diff an old flow's Update or a shipped/user flow's Customize would write. Throws. */
  async previewFlowUpdate(root: string, id: string, mode: 'update' | 'customize'): Promise<FlowUpdatePreview> {
    return mode === 'update'
      ? this.transport.request('flow/update/preview', { root, id })
      : this.transport.request('flow/customize/preview', { root, id })
  }

  /** Writes the files a previewed Update or Customize named, once. */
  async applyFlowUpdate(root: string, id: string, token: string, mode: 'update' | 'customize'): Promise<FlowUpdateResult> {
    // The two wire routes disagree on their own shape: an update's token
    // already names its journal, so `id` there would be an unexpected field;
    // a customize is stateless per call and needs it to say what to copy.
    return mode === 'update'
      ? this.transport.request('flow/update/apply', { root, token })
      : this.transport.request('flow/customize/apply', { root, id, token })
  }

  /** Restore this Team’s history, including ended Runs, after a reconnect. */
  async loadTeamRuns(team: string): Promise<void> {
    const summaries = await this.transport.request('flow/executions', { team, active: false })
    await Promise.all(summaries.filter(one => !this.#snapshot.flowExecutions.has(one.id))
      .map(one => this.readFlowExecution(one.id)))
  }

  /** Restore several Teams' history with one observable state patch. */
  async loadTeamRunsBatch(teams: readonly string[]): Promise<{ loaded: ReadonlySet<string>; unavailable: ReadonlySet<string> }> {
    const ids = [...new Set(teams)]
    const unavailable = new Set<string>()
    const listed: { team: string; summaries: readonly FlowExecutionSummary[] }[] = []
    for (let start = 0; start < ids.length; start += 8) {
      listed.push(...await Promise.all(ids.slice(start, start + 8).map(async (team) => {
        try {
          return { team, summaries: await this.transport.request('flow/executions', { team, active: false }) }
        } catch {
          unavailable.add(team)
          return { team, summaries: [] }
        }
      })))
    }

    const teamsByRun = new Map<string, Set<string>>()
    for (const { team, summaries } of listed) {
      for (const summary of summaries) {
        if (this.#snapshot.flowExecutions.has(summary.id)) continue
        const owners = teamsByRun.get(summary.id) ?? new Set<string>()
        owners.add(team)
        teamsByRun.set(summary.id, owners)
      }
    }

    const runs = [...teamsByRun.keys()]
    const executions: PromiseSettledResult<FlowExecution>[] = []
    for (let start = 0; start < runs.length; start += 8) {
      executions.push(...await Promise.allSettled(runs.slice(start, start + 8).map(run => this.transport.request('flow/execution', { run }))))
    }
    const flowExecutions = new Map(this.#snapshot.flowExecutions)
    let changed = false
    executions.forEach((result, index) => {
      const run = runs[index]!
      if (result.status === 'rejected') {
        for (const team of teamsByRun.get(run) ?? []) unavailable.add(team)
        return
      }
      // A push may have supplied a newer copy while these reads were in flight.
      if (!this.#snapshot.flowExecutions.has(result.value.id)) {
        flowExecutions.set(result.value.id, result.value)
        changed = true
      }
    })
    if (changed) this.#patch({ flowExecutions })

    return {
      loaded: new Set(ids.filter(team => !unavailable.has(team))),
      unavailable,
    }
  }

  /** One run's execution state, read fresh — the pull half of `flow/execution-changed`'s push. */
  async readFlowExecution(run: string): Promise<FlowExecution> {
    const execution = await this.transport.request('flow/execution', { run })
    const flowExecutions = new Map(this.#snapshot.flowExecutions)
    flowExecutions.set(execution.id, execution)
    this.#patch({ flowExecutions })
    return execution
  }

  /**
   * Several runs a list needs, eight requests at a time like a Team's
   * history, kept in one state update when the last lands: one patch per
   * answer re-renders the whole list as many times. A run that cannot be
   * read is left out; one a push brought meanwhile is kept as it is.
   */
  async readFlowExecutions(runs: readonly string[]): Promise<void> {
    const ids = [...new Set(runs)]
    const read: PromiseSettledResult<FlowExecution>[] = []
    for (let start = 0; start < ids.length; start += 8) {
      read.push(...await Promise.allSettled(ids.slice(start, start + 8).map(run => this.transport.request('flow/execution', { run }))))
    }
    const flowExecutions = new Map(this.#snapshot.flowExecutions)
    let changed = false
    for (const result of read) {
      if (result.status === 'rejected' || flowExecutions.has(result.value.id)) continue
      flowExecutions.set(result.value.id, result.value)
      changed = true
    }
    if (changed) this.#patch({ flowExecutions })
  }

  /** Stop one Run; the returned record also covers a stale view of a Run that already ended. */
  async stopFlowExecution(run: string, reason: string): Promise<FlowExecution> {
    try {
      const execution = await this.transport.request('flow/execution/stop', { run, reason })
      const flowExecutions = new Map(this.#snapshot.flowExecutions)
      flowExecutions.set(execution.id, execution)
      const flowStopProblems = new Map(this.#snapshot.flowStopProblems)
      flowStopProblems.delete(run)
      this.#patch({ flowExecutions, flowStopProblems })
      return execution
    } catch (error) {
      // The stopped push can arrive before a cleanup listener refuses. Keep
      // that failure outside the dismissible question until a retry succeeds.
      const flowStopProblems = new Map(this.#snapshot.flowStopProblems)
      flowStopProblems.set(run, { reason, message: describe(error) || 'The stop could not finish. Try again to finish stopping this Run.' })
      this.#patch({ flowStopProblems })
      throw error
    }
  }

  /**
   * A fresh preview bound to an interrupted check's exact saved source and
   * inputs — `flow/preview`'s own `retry` param validates that equality on
   * the host, so this can never choose a new command or checkout, only ask
   * again for consent to run the same one. Reads the run's own saved source
   * back first: a renderer that only just opened this run, rather than
   * starting it, otherwise has no way to supply what the equality check asks for.
   */
  async previewFlowRetry(run: string, card: number): Promise<FlowPreview> {
    const execution = this.#snapshot.flowExecutions.get(run) ?? (await this.readFlowExecution(run))
    const goal = this.#snapshot.goals.get(execution.goal)
    const root = goal?.goal.root ?? execution.goal
    const stored = await this.transport.request('flow/execution/source', { run })
    return this.transport.request('flow/preview', { root, source: stored.source, vars: stored.vars, retry: { run, card } })
  }

  /** Redeems a check-retry token, minted only by `previewFlowRetry` above and bound to this exact run and card. */
  async retryFlowCheck(run: string, card: number, token: string): Promise<FlowExecution> {
    const execution = await this.transport.request('flow/check/retry', { run, card, token })
    const flowExecutions = new Map(this.#snapshot.flowExecutions)
    flowExecutions.set(execution.id, execution)
    this.#patch({ flowExecutions })
    return execution
  }

  /**
   * What the desk recorded each time one check card's command ran, oldest first
   * (`flow/check/attempts`) — the earlier results `evidence/board` has folded
   * away. A read that keeps nothing: the Run view holds what it asked for, and
   * asks again when a check's evidence or operation changes.
   */
  async readCheckAttempts(run: string, card: number): Promise<FlowCheckAttempts> {
    return this.transport.request('flow/check/attempts', { run, card })
  }

  /**
   * "Continue with this answer": a stopped run's kept answer, handed to its
   * Seat again. A refusal is the host's own sentence, shown as it is: the
   * answer stays kept, so the action is still there once it can work, and
   * the run's new state arrives on `flow/execution-changed` either way.
   */
  async continueFlowAnswer(run: string): Promise<FlowExecution | null> {
    try {
      const execution = await this.transport.request('flow/answer/continue', { run })
      const flowExecutions = new Map(this.#snapshot.flowExecutions)
      flowExecutions.set(execution.id, execution)
      this.#patch({ flowExecutions })
      return execution
    } catch (error) {
      this.resultNotice('warning', describe(error))
      return null
    }
  }

  async flowReviewCandidates(run: string, card: number): Promise<readonly ReviewCandidate[]> {
    return this.transport.request('flow/review/candidates', { run, card })
  }

  async decideFlowReview(run: string, card: number, candidate: string, verdict: string, expectedBranch?: string, merge?: boolean): Promise<FlowExecution> {
    const execution = await this.transport.request('flow/review/decide', { run, card, candidate, verdict, ...(expectedBranch ? { expectedBranch } : {}), ...(merge ? { merge } : {}) })
    const flowExecutions = new Map(this.#snapshot.flowExecutions)
    flowExecutions.set(execution.id, execution)
    this.#patch({ flowExecutions })
    // The question closes with the answer, so what the saved merge says of the person's own edits is said here too.
    if (merge) {
      const saved = await this.transport.request('team/state', { room: execution.goal }).catch(() => null)
      const note = comparisonMergeOf(run, saved?.intents?.filter((one) => one.id === card) ?? [])?.note
      if (note) this.notice('info', `Merged. ${note}`)
    }
    return execution
  }

  /** Send a moved branch back for review, or send the approved change back to its writer with feedback. */
  async reviewFlowAgain(run: string, card: number, feedback?: string): Promise<FlowExecution> {
    const execution = await this.transport.request('flow/review/again', { run, card, ...(feedback === undefined ? {} : { feedback }) })
    const flowExecutions = new Map(this.#snapshot.flowExecutions)
    flowExecutions.set(execution.id, execution)
    this.#patch({ flowExecutions })
    return execution
  }

  // ------------------------------------------------------------- front door

  /**
   * Every call to `previewFrontDoor` below owns the one live generation:
   * calling it — from any target, any caller — retires whatever the last
   * call was waiting on. A reply that lands once a newer call has already
   * started can never write `frontDoor.preview`, so it can never enable
   * Start on a stale token, however late it arrives.
   */
  #frontDoorGen = 0

  /**
   * Opens the front door for one context, and — to reuse it — one empty Goal at the revision it was seen at.
   * `independent` carries the answers given in this form through an edit of the same shape, where choosing
   * another shape asks again. The desk compares each with the question it would ask now.
   */
  openFrontDoor(context: StartContext, goal?: { readonly id: string; readonly revision: number }, independent?: readonly string[]): void {
    this.#frontDoorGen += 1
    this.#patch({ frontDoor: { context, goal: goal ?? null, preview: null, ...(independent?.length ? { independent } : {}) } })
  }

  /**
   * The person's yes to one of the dry run's questions, by its id: treat that
   * seat as independent of the work it reviews although a provider cannot be
   * read. The next dry run carries it; ask for one after this.
   */
  confirmFrontDoorIndependent(id: string): void {
    const front = this.#snapshot.frontDoor
    if (!front || front.independent?.includes(id)) return
    this.#patch({ frontDoor: { ...front, independent: [...(front.independent ?? []), id] } })
  }

  /** Closes the front door. Any preview in flight becomes stale the instant this runs. */
  closeFrontDoor(): void {
    // The next dialog asks the agents again.
    this.#seatStarts.clear()
    this.#frontDoorGen += 1
    this.#patch({ frontDoor: null })
  }

  /**
   * One dry run, offered what seats nobody chose a model for would start on. Which agents those seats use is the
   * host's answer, so one not yet read is read and the dry run asked once more; what it then holds is what is shown.
   */
  async #frontDoorDryRun(input: FrontDoorPreviewInput): Promise<FrontDoorPreview> {
    const cwd = input.context.root
    // What this dialog has already heard goes with the first ask, so typing a task reads no agent again.
    const starts = this.#heardSeatStarts(cwd)
    const ask = (offered: SeatStarts) => this.transport.request('authoring/start/preview',
      { ...input, ...(Object.keys(offered).length ? { starts: offered } : {}) })
    const preview = await ask(starts)
    const wanted = [...new Set(preview.flow.seats.flatMap(({ plan }) => {
      const seat = plan.winner === null ? undefined : plan.candidates[plan.winner]?.seat
      return seat && leftToChoose(seat) && !starts[seat.runtime] ? [seat.runtime] : []
    }))]
    if (wanted.length === 0) return preview
    const heard = await this.startsFor(wanted, cwd)
    return Object.keys(heard).length ? ask({ ...starts, ...heard }) : preview
  }

  /**
   * The front door's dry run for one chosen shape and its typed inputs.
   * Spends nothing. Clears `frontDoor.preview` the instant it is called —
   * before the request is even sent — so a source or input change disables
   * Start immediately rather than leaving the previous token live while a
   * fresh one is fetched.
   */
  async previewFrontDoor(input: FrontDoorPreviewInput, options: { readonly publish?: boolean } = {}): Promise<FrontDoorPreview> {
    // A retained Flow page owns its local dry run. It must neither retire
    // nor publish into a New Team dialog open above that page.
    if (options.publish === false) return this.#frontDoorDryRun(input)
    const mine = ++this.#frontDoorGen
    if (this.#snapshot.frontDoor) this.#patch({ frontDoor: { ...this.#snapshot.frontDoor, preview: null } })
    // A person is at the dialog to answer, so its dry run asks (#2316).
    // Whoever asks for it — the form, the shape editor inside it — the
    // person's answer to its one question goes with it.
    const independent = input.independent ?? this.#snapshot.frontDoor?.independent ?? []
    const preview = await this.#frontDoorDryRun({ ...input, independent })
    if (mine === this.#frontDoorGen && this.#snapshot.frontDoor) {
      this.#patch({ frontDoor: { ...this.#snapshot.frontDoor, preview } })
    }
    return preview
  }

  /**
   * A shape's exact, host-normalized YAML for one policy — validation and
   * rendering only. Spends nothing and grants nothing; the editor's own
   * source pane and its graph both read through this so neither can drift
   * from what a save would actually write. `over` is the text being edited,
   * kept as written wherever the policy did not change. Throws.
   */
  async renderShape(policy: FlowPolicy, over?: string): Promise<{ readonly source: string; readonly issues: readonly AuthoringIssue[] }> {
    return this.transport.request('authoring/shape/render', { policy, ...(over ? { over } : {}) })
  }

  /** A brand-new trigger's phase-8 defaults, from its own parser. Drafts only: nothing is written or armed. Throws. */
  async draftTrigger(input: { readonly id: string; readonly on: TriggerSource; readonly opens: TriggerDefinition['opens'] }): Promise<TriggerDefinition> {
    return this.transport.request('authoring/triggers/draft', input)
  }

  /** Every trigger's exact, host-normalized YAML, `parseTriggers`-checked before it is offered. Throws. */
  async renderTriggers(definitions: readonly TriggerDefinition[]): Promise<{ readonly source: string; readonly issues: readonly AuthoringIssue[] }> {
    return this.transport.request('authoring/triggers/render', { definitions })
  }

  // ------------------------------------------------------------------ evidence

  async loadBoardEvidence(room: string): Promise<void> {
    if (!this.#snapshot.boardEvidence.has(room) && this.#snapshot.boardEvidenceFailed.has(room)) {
      const boardEvidenceFailed = new Set(this.#snapshot.boardEvidenceFailed)
      boardEvidenceFailed.delete(room)
      this.#patch({ boardEvidenceFailed })
    }
    try {
      this.#keepBoardEvidence(room, (await this.transport.request('evidence/board', { room })) as BoardEvidence)
    } catch {
      // A refresh failure leaves established facts intact. A first-read
      // failure is different: without any answer, the board must say it does
      // not know rather than turn absence into the factual “nothing checked”.
      if (!this.#snapshot.boardEvidence.has(room)) {
        const boardEvidenceFailed = new Set(this.#snapshot.boardEvidenceFailed)
        boardEvidenceFailed.add(room)
        this.#patch({ boardEvidenceFailed })
      }
    }
  }

  async runCheck(
    room: string,
    card: number,
    name: string,
    answer?: { readonly seen: string; readonly digest: string },
  ): Promise<{ readonly kind: 'started' } | { readonly kind: 'unseen'; readonly unseen: CheckUnseen }> {
    try {
      await this.transport.request('evidence/check/run', {
        room,
        card,
        name,
        ...(answer !== undefined ? { seen: answer.seen, digest: answer.digest } : {}),
      })
      return { kind: 'started' }
    } catch (error) {
      const refusal = error as { code?: unknown; data?: unknown }
      if (refusal.code === 'checkUnseen' && refusal.data) {
        return { kind: 'unseen', unseen: refusal.data as CheckUnseen }
      }
      throw error
    }
  }

  async seatRecord(runtime: RuntimeId, sessionId: SessionId): Promise<SeatRecord | null> {
    // An addressed Host read invalidates the same transcript fence. Let an
    // existing restore settle, without restoring a hidden body just for this.
    const restoring = this.#releasedTranscripts.get(sessionKey(runtime, sessionId))?.inFlight
    if (restoring) await restoring
    return (await this.transport.request('evidence/seat', { runtime, sessionId })) as SeatRecord | null
  }

  async projectChecks(project: string): Promise<ProjectChecks> {
    return (await this.transport.request('evidence/checks', { project })) as ProjectChecks
  }

  #keepBoardEvidence(room: string, evidence: BoardEvidence): void {
    const drawn = this.#snapshot.boardEvidence.get(room)
    if (drawn && drawn.stamp > evidence.stamp) return
    const boardEvidence = new Map(this.#snapshot.boardEvidence)
    boardEvidence.set(room, evidence)
    const boardEvidenceFailed = new Set(this.#snapshot.boardEvidenceFailed)
    boardEvidenceFailed.delete(room)
    this.#patch({ boardEvidence, boardEvidenceFailed })
  }

  /** Closes every pane and panel showing one room, wherever they are docked. */
  #closeViewsOf(room: string): void {
    const showing = (view: PaneView): boolean =>
      (view.kind === 'room' || view.kind === 'board') && view.room === room
    for (const pane of panes(this.#snapshot.layout.root)) {
      if (showing(pane.view)) this.#setLayout(showIn(this.#snapshot.layout, pane.id, emptyView()))
    }
    for (const entry of mountedViewsIn(this.#snapshot.workbench)) {
      if (showing(entry.mounted.view)) this.closeView(entry.mounted.id)
    }
  }

  /** Asks the shell to open a settings page — and a thing inside it — or clears the request once it has. */
  askSettings(section: string | null, focus: string | null = null): void {
    this.#patch({ settingsFor: section, settingsFocus: section ? focus : null })
  }

  /** Asks the shell to take a seat's fix where it is fixed (`app/seat-fixes.ts`), or clears the request once it has. */
  askSeatFix(fix: SeatFix | null, agent = ''): void {
    this.#patch({ seatFix: fix ? { fix, agent } : null })
  }

  // ------------------------------------------------------------------ agents
  /** Project files live at the checkout top. Their requesting tab may have opened only a package within it. */
  #agentSelection(project: string | undefined, activeCheckout = true): WorkspaceSelection {
    if (!project) return {}
    const workspace = this.#snapshot.workspace
    if (activeCheckout && workspace?.requiresOpen && (project === workspace.path || project === workspace.checkoutRoot)) {
      throw new Error('Open the intended project folder again before using its Agents.')
    }
    const expectedFolder = activeCheckout && workspace?.checkoutRoot === project
      ? workspaceFolderAt(workspace) : projectActionFolder(this.#snapshot, project)
    return expectedFolder ? { expectedFolder } : {}
  }

  /** File actions belong to the binding behind the displayed roster. */
  #rosterProject(): string | undefined {
    const workspace = this.#agentsWorkspace
    if (!this.#snapshot.agentsProject) return undefined
    if (this.#snapshot.agentsStale || workspace?.requiresOpen || !sameAgentsWorkspace(workspace, this.#snapshot.workspace)) {
      throw new Error('The project changed. Reopen the Agent from the current list.')
    }
    return workspace?.realPath ?? workspace?.path
  }

  #showAgentWrite(workspace: WorkspaceEntry | null, previous: AgentEntry, written: AgentEntry): void {
    const { agents, agentsStale } = this.#snapshot
    if (!agents || agentsStale || !sameAgentsWorkspace(workspace, this.#snapshot.workspace) ||
      !sameAgentsWorkspace(workspace, this.#agentsWorkspace)) return
    this.#patch({ agents: agents.map(one =>
      one.id === written.id && one.path === written.path && one.origin === written.origin && one.digest === previous.digest ? written : one) })
  }

  /** Shows the one line the host would replace, without writing it. */
  async previewCeiling(entry: AgentEntry, level: CeilingLevel): Promise<import('@harnessdesk/protocol').CeilingUpdate> {
    return this.transport.request('agent/ceiling/preview', { ...this.#editTarget(entry), level })
  }

  /** Writes the exact previewed line, bound to that preview's digest. */
  async writeCeiling(entry: AgentEntry, level: CeilingLevel, digest: string): Promise<AgentEntry> {
    const workspace = this.#snapshot.workspace
    const written = await this.transport.request('agent/ceiling/write', { ...this.#editTarget(entry), level, digest })
    this.#showAgentWrite(workspace, entry, written)
    return written
  }

  // -------------------------------------------------------------- authoring

  /** An Agent, a flow or a project's triggers file, exactly as it is on disk, with what is in the way of using it. Throws. */
  async readAuthoring(target: AuthoringTarget): Promise<AuthoringDocument> {
    return this.transport.request('authoring/read', { target, ...this.#agentSelection(target.root, target.kind !== 'flow') })
  }

  async removeFlow(root: string, id: string, origin: 'project' | 'user', expected: string): Promise<void> {
    await this.transport.request('authoring/flow/remove', { target: { kind: 'flow', root, id, origin }, expected })
  }

  /** One field of an Agent, changed in place and previewed against `expected` — the host encodes the value. Throws. */
  async previewAgentEdit(
    target: Extract<WritableAuthoringTarget, { readonly kind: 'agent' }>,
    expected: string,
    edit: AgentFieldEdit,
  ): Promise<AuthoringSavePreview> {
    return this.transport.request('authoring/agent/patch', { target, expected, edit, ...this.#agentSelection(target.root) })
  }

  /** What saving this source (and any new Agents it names) would write, before anything is. Throws. */
  async previewAuthoringSave(input: AuthoringSaveInput): Promise<AuthoringSavePreview> {
    return this.transport.request('authoring/save/preview', { ...input, ...this.#agentSelection(input.target.root, input.target.kind !== 'flow') })
  }

  /** Writes exactly what one preview showed. A token already applied answers its saved result again. Throws. */
  async applyAuthoringSave(token: string): Promise<AuthoringSaveResult> {
    return this.transport.request('authoring/save/apply', { token })
  }

  /** Saves that began and did not finish, each with what is known to have landed. Throws. */
  async authoringPending(): Promise<readonly AuthoringPending[]> {
    return this.transport.request('authoring/save/pending', {})
  }

  /** A recorded, unfinished save, previewed again from what is on disk now. Throws. */
  async resumeAuthoringSave(id: string): Promise<AuthoringSavePreview> {
    return this.transport.request('authoring/save/resume', { id })
  }

  /** Drops the record of an unfinished save. Every file stays exactly as it is. Throws. */
  async discardAuthoringSave(id: string): Promise<readonly AuthoringPending[]> {
    return this.transport.request('authoring/save/discard', { id })
  }

  /** One Agent by its directory name, chosen exactly as `agent/list` chooses; null when nobody defined it. Throws. */
  async readAgent(id: string, project?: string): Promise<AgentEntry | null> {
    return this.transport.request('agent/read', { id, ...(project ? { project } : {}), ...this.#agentSelection(project) })
  }

  /** Any origin, including `builtin` — the read-only front door onto an Agent's declarations, or its notes. */
  #attachmentTarget(named: { readonly id: string; readonly origin: AgentEntry['origin'] }): { readonly id: string; readonly origin: AgentEntry['origin']; readonly project?: string } {
    if (named.origin === 'project') {
      const project = this.#rosterProject()
      if (!project) throw new Error('Open the project that owns this Agent before reading it.')
      return { id: named.id, origin: named.origin, project, ...this.#agentSelection(project) }
    }
    return { id: named.id, origin: named.origin }
  }

  /** `user` or `project` only — writing an Agent's own file, for a ceiling, allowlist or notes edit. */
  #editTarget(named: { readonly id: string; readonly origin: AgentEntry['origin'] }): { readonly id: string; readonly origin: 'user' | 'project'; readonly project?: string } {
    if (named.origin === 'builtin') {
      throw new Error('An Agent that ships with the app is updated by the app. Customize it first.')
    }
    if (named.origin === 'project') {
      const project = this.#rosterProject()
      if (!project) throw new Error('Open the project that owns this Agent before updating it.')
      return { id: named.id, origin: named.origin, project, ...this.#agentSelection(project) }
    }
    return { id: named.id, origin: named.origin }
  }

  /** What an Agent declares (`skills:`/`mcp:`) and what each measured runtime build can do with each kind. */
  async readAgentAttachments(id: string, origin: AgentEntry['origin']): Promise<import('@harnessdesk/protocol').AgentAttachmentsView> {
    return this.transport.request('attachment/agent', this.#attachmentTarget({ id, origin }))
  }

  /** Previews exactly the `skills:`/`mcp:` lines a write would change. */
  async previewAttachmentEdit(entry: AgentEntry, skills: readonly string[], mcp: readonly string[]): Promise<import('@harnessdesk/protocol').AttachmentEditPreview> {
    return this.transport.request('attachment/edit/preview', { ...this.#editTarget(entry), skills, mcp })
  }

  /** Writes exactly the previewed edit, bound to the digest that preview showed. */
  async writeAttachmentEdit(entry: AgentEntry, skills: readonly string[], mcp: readonly string[], digest: string): Promise<AgentEntry> {
    const workspace = this.#snapshot.workspace
    const written = await this.transport.request('attachment/edit/write', { ...this.#editTarget(entry), skills, mcp, digest })
    this.#showAgentWrite(workspace, entry, written)
    return written
  }

  /** Reads `NOTES.md` beside an Agent's file. A missing file is `text: null`. */
  async readAgentNotes(id: string, origin: AgentEntry['origin']): Promise<import('@harnessdesk/protocol').AgentNotesView> {
    return this.transport.request('attachment/notes', this.#attachmentTarget({ id, origin }))
  }

  /** Clears an Agent's notes to empty, bound to the exact digest it was shown at. */
  async clearAgentNotes(id: string, origin: AgentEntry['origin'], digest: string): Promise<import('@harnessdesk/protocol').AgentNotesView> {
    return this.transport.request('attachment/notes/clear', { ...this.#editTarget({ id, origin }), digest })
  }

  /**
   * What a person is asked to approve before this Agent's declared content
   * may load for one runtime, in one project — the exact bytes, never a
   * promise to fetch them again later. `root` must name the project this
   * Agent is actually about to be seated in: trust binds to that project's
   * own incarnation, the same one `agent/seat` itself uses, which for a
   * `user` Agent is never its own folder. No runtime is named: the host
   * reviews for the runtime `agent/seat` will actually choose, and answers
   * which one that is.
   */
  async reviewAttachments(id: string, origin: AgentEntry['origin'], root: string): Promise<import('@harnessdesk/protocol').AttachmentReview> {
    return this.transport.request('attachment/review', { id, origin, root, ...this.#agentSelection(root) })
  }

  /** Records a person's approval of exactly the reviewed token — acknowledging, when it showed any, the values it showed only as set. */
  async approveAttachments(token: string, acknowledgeHidden = false): Promise<void> {
    await this.transport.request('attachment/approve', { token, ...(acknowledgeHidden ? { acknowledgeHidden: true } : {}) })
  }

  /** A Seat's frozen attachment history, by its own immutable id — `null` when nothing was ever recorded for it. */
  async readSeatAttachments(seat: import('@harnessdesk/protocol').SeatId): Promise<import('@harnessdesk/protocol').SeatAttachmentsRecord | null> {
    return this.transport.request('attachment/seat', { seat })
  }

  /** Every committed `.harnessdesk/memory/*.md` file at one exact revision — never re-resolving HEAD per row. */
  async readMemoryFiles(root: string, at: string): Promise<readonly import('@harnessdesk/protocol').MemoryFile[]> {
    return this.transport.request('memory/list', { root, at })
  }

  /** Opens one citation's retained bytes, with truthful missing-source labels. */
  async readMemoryCitation(root: string, citation: import('@harnessdesk/protocol').GoalCitation): Promise<import('@harnessdesk/protocol').MemoryResolution> {
    return this.transport.request('memory/read', { root, citation })
  }

  /** Retains this citation and links it into the Goal being cited into — the one write `goal/cite` itself makes. */
  async citeMemory(goal: GoalId, citation: import('@harnessdesk/protocol').GoalCitation): Promise<void> {
    await this.transport.request('goal/cite', { goal, citation })
    await this.#refreshGoal(goal, 'The citation was saved.')
  }

  /**
   * Numbered against overlapping reads: a workspace switch, an `agent/changed`
   * push and a sign-in can each start one of these while an earlier one is
   * still in flight, and the answer that resolves last must not be the one
   * that started last — an older `agent/list` landing after a newer one would
   * draw the previous project's roster back over the current one. Bumped at
   * the call, checked once the read returns, on the same pattern as
   * `#accountReads`.
   */
  #agentsGeneration = 0
  /** The folder binding behind the displayed roster's selected spelling. */
  #agentsWorkspace: WorkspaceEntry | null = null
  /** Same guard, for the dry run: `agentPlans` carries no project of its own. */
  #agentPlansGeneration = 0
  /** The most recent individual check published for each Agent since the current batch started. */
  #individualPlanChecks = new Map<string, number>()
  #individualPlanOrder = 0
  /**
   * Set the instant a window's first `loadAgents()` call is made, never
   * cleared. `#snapshot.agents` says whether a load has *answered* — it stays
   * `null` for as long as the very first one is in flight — and every place
   * that decides whether to react to a later change (another folder opened, a
   * push, a sign-in) by starting a fresh load used to read that instead. So a
   * workspace switch during the still-pending first read found `agents` still
   * `null`, started no replacement load, and the first read — for the folder
   * that was open when it started, not the one on screen once it landed —
   * applied unopposed: nothing had bumped `#agentsGeneration` since it began,
   * so its own generation check waved it through. This is asked instead:
   * whether a load was ever *requested*, which becomes true the instant the
   * first one is, before it has awaited anything.
   */
  #agentsRequested = false

  /**
   * Reads the Agent roster for the folder that is open, and then which seat
   * each would take here. Two reads, because the listing is a few files and
   * the dry run asks every runtime a question: the list draws first. The host
   * reads the folder as the checkout it is in, so an open subfolder still
   * lists its repository's Agents. A caller rechecking a refused selection
   * can require the fresh roster and leave the shared plans loading.
   */
  async loadAgents(waitFor: 'roster' | 'plans' = 'plans'): Promise<void> {
    this.#agentsRequested = true
    const workspace = this.#snapshot.workspace
    const project = workspaceFolderAt(workspace)?.path ?? workspace?.path
    const generation = ++this.#agentsGeneration
    const sameRoster = sameAgentsWorkspace(this.#agentsWorkspace, workspace)
    if (waitFor === 'roster' || this.#snapshot.agentsProblem !== null || (this.#snapshot.agents !== null && !sameRoster)) {
      this.#patch({ agentsProblem: null, agentsStale: true })
    }
    let agents: readonly AgentEntry[]
    try {
      agents = await this.transport.request('agent/list', project ? { project, ...this.#agentSelection(project) } : {})
    } catch (error) {
      if (generation === this.#agentsGeneration && sameAgentsWorkspace(workspace, this.#snapshot.workspace)) {
        const problem = describe(error)
        this.#patch({ agentsProblem: problem, agentsStale: true })
        this.infoNotice('warning', problem)
      }
      return
    }
    // A newer load started while this one was in flight: its answer, not this one, belongs on screen.
    if (generation !== this.#agentsGeneration || !sameAgentsWorkspace(workspace, this.#snapshot.workspace)) return
    this.#agentsWorkspace = workspace
    this.#patch({ agents, agentsProject: workspace?.path ?? null, agentsStale: false, agentPlansFailed: false, ...(!sameRoster ? { agentPlans: new Map() } : {}) })
    const plans = this.loadAgentPlans()
    if (waitFor === 'roster') void plans.catch(error => this.backgroundFailure(describe(error)))
    else await plans
  }

  /**
   * Which seat each listed Agent would take here — a dry run, which opens
   * nothing. Applied only when it is both the latest dry run asked for and
   * still the project the roster on screen is for: a roster for project A
   * must never be shown seated by a dry run that answered for project B.
   */
  async loadAgentPlans(): Promise<void> {
    const workspace = this.#snapshot.workspace
    const project = workspaceFolderAt(workspace)?.path ?? workspace?.path
    const generation = ++this.#agentPlansGeneration
    const current = () => generation === this.#agentPlansGeneration && !this.#snapshot.agentsStale &&
      sameAgentsWorkspace(workspace, this.#agentsWorkspace) && sameAgentsWorkspace(workspace, this.#snapshot.workspace)
    if (!current()) return
    this.#individualPlanChecks.clear()
    if (this.#snapshot.agentPlansFailed) this.#patch({ agentPlansFailed: false })
    let plans: readonly SeatPlan[] = []
    let failed = false
    try {
      plans = await this.transport.request('agent/seat/dry', project ? { project, ...this.#agentSelection(project) } : {})
    } catch (error) {
      if (!current()) return
      this.infoNotice('warning', describe(error))
      failed = true
    }
    if (!current()) return
    const answers = new Map(plans.map(plan => [plan.id, plan]))
    // An individual Start may already have checked this Agent after this batch began.
    for (const id of this.#individualPlanChecks.keys()) {
      const plan = this.#snapshot.agentPlans.get(id)
      if (plan) answers.set(id, plan)
      else answers.delete(id)
    }
    const roster = this.#snapshot.agents ?? []
    const checked = checkedAgentPlans(roster, answers)
    const incomplete = roster.some(entry => entry.definition && !checked.has(entry.id))
    this.#patch({ agentPlans: checked, agentPlansFailed: incomplete || (failed && !roster.length) })
  }

  /**
   * One project's roster, read for that project rather than the open one —
   * its own Agents, then this machine's and the shipped ones — for its page
   * on Workspaces. Leaves the snapshot's roster alone. Throws the host's
   * refusal, for the page to say.
   */
  async agentsIn(project: string): Promise<readonly AgentEntry[]> {
    return this.transport.request('agent/list', { project, ...this.#agentSelection(project, false) })
  }

  /** Which seat each of one project's Agents would take here — a dry run for that project, opening nothing. Throws. */
  async plansIn(project: string): Promise<readonly SeatPlan[]> {
    return this.transport.request('agent/seat/dry', { project, ...this.#agentSelection(project, false) })
  }

  /**
   * Opens a conversation as an Agent in the open folder — or in `cwd`, a
   * room's — and shows it; or, when nothing can seat it there, opens nothing
   * and raises the refusal sheet with every candidate, its reason and its fix.
   *
   * The plan is asked again first, for this one Agent: a sign-in since the
   * menu was drawn changes the answer, and a plan that already takes no seat
   * refuses without asking the host to open anything. A refusal the host finds
   * only once a seat is open arrives as `seatRefused`, with its own list — that
   * path may have opened, tried and closed or kept a seat before failing, so
   * `opened` carries whether "Nothing was opened" is still true. The folder is
   * also the project the Agent is read for, because that is whose Agents a
   * conversation there should get.
   *
   * `ceiling` is a level a person chose above the default (`edit`), up to the
   * Agent's own — never set by anything but that choice (#897). It travels as
   * the seating's grant; the host still narrows it to the Agent's ceiling.
   */
  async startAsAgent(
    agent: string | AgentEntry,
    options: { readonly cwd?: string; readonly reveal?: boolean; readonly ceiling?: 'publish' | 'merge' } = {},
  ): Promise<SessionKey | null> {
    const id = typeof agent === 'string' ? agent : agent.id
    const workspace = this.#snapshot.workspace
    const selected = options.cwd ?? workspace?.path
    const selection = this.#agentSelection(selected, false)
    const cwd = selection.expectedFolder?.path ?? selected
    // As `newSession`: a folder this app has proof is gone is never where a conversation starts.
    if (!cwd || this.#snapshot.foldersGone.has(cwd)) {
      this.resultNotice('warning', 'Choose a project folder before starting a conversation.')
      return null
    }
    const entry = this.#snapshot.agents?.find((one) => one.id === id)
    // A catalogue action seats the definition the person saw. A folder change
    // or refresh may replace it by another file with the same ID during the dry run.
    const stillSelected = (): boolean => {
      if (typeof agent === 'string') return true
      const current = this.#snapshot.agents?.find(one => one.id === id)
      if (current && matchesAgentDefinition(current, agent) && !this.#snapshot.agentsStale && workspace?.path === selected &&
          sameAgentsWorkspace(workspace, this.#snapshot.workspace) && sameAgentsWorkspace(workspace, this.#agentsWorkspace)) return true
      this.resultNotice('warning', 'The Agent selection changed. Choose it again from the current folder.')
      return false
    }
    if (!stillSelected()) return null
    const name = entry?.definition?.name ?? id
    const generation = this.#agentPlansGeneration
    const order = ++this.#individualPlanOrder
    let plan: SeatPlan | undefined
    try {
      ;[plan] = await this.transport.request('agent/seat/dry', { ids: [id], project: cwd, ...selection, intent: 'start' })
    } catch (error) {
      if (stillSelected()) this.resultNotice('error', describe(error))
      return null
    }
    if (!stillSelected()) return null
    const latest = !this.#snapshot.agentsStale && selected === workspace?.path && sameAgentsWorkspace(workspace, this.#agentsWorkspace) &&
      sameAgentsWorkspace(workspace, this.#snapshot.workspace) &&
      generation === this.#agentPlansGeneration && order > (this.#individualPlanChecks.get(id) ?? 0)
    if ((plan && plan.id !== id) || (typeof agent !== 'string' && !matchesAgentDefinition(agent, plan?.identity))) {
      if (latest) {
        this.#individualPlanChecks.set(id, order)
        const plans = new Map(this.#snapshot.agentPlans)
        plans.delete(id)
        this.#patch({ agentPlans: plans, agentPlansFailed: true })
      }
      this.resultNotice('warning', 'This seat check did not verify the selected Agent. Refresh Agents and choose it again.')
      return null
    }
    const listed = this.#snapshot.agents?.find(one => one.id === id)
    if (plan?.id === id && listed && matchesAgentDefinition(listed, plan.identity) && latest) {
      this.#individualPlanChecks.set(id, order)
      this.#patch({ agentPlans: new Map(this.#snapshot.agentPlans).set(id, plan) })
    }
    if (!plan || plan.winner === null) {
      this.#patch({
        seatRefusal: {
          agent: id,
          name,
          candidates: plan?.candidates ?? [],
          blocked: plan?.blocked ? blockedWords(entry, this.#snapshot.home) : null,
          opened: false,
        },
      })
      return null
    }
    try {
      const session = await this.transport.request('agent/seat', {
        id, cwd, project: cwd, ...selection,
        ...(typeof agent !== 'string' && agent.digest ? { expected: { path: agent.path, origin: agent.origin, digest: agent.digest } } : {}),
        // A person's own choice above the default; without one the host seats at `edit`.
        ...(options.ceiling ? { permission: options.ceiling } : {}),
      })
      this.#setSession(session)
      const key = sessionKey(session.runtime, session.id)
      if (options.reveal !== false) this.#showInPane(key)
      this.#ensureHistorySummary(session)
      return key
    } catch (error) {
      const candidates = refusalOf(error)
      if (candidates) {
        this.#patch({ seatRefusal: { agent: id, name, candidates, blocked: null, opened: anyOpened(candidates) } })
        return null
      }
      // The conversation opened and was closed again because handing its
      // brief over failed — worded here, never `describe(error)`'s host
      // sentence, which carries the seat it ran on. Read the same way every
      // other wire code is read on this side of the wire (`refusalOf` above):
      // `rejectionFor` (`lib/transport.ts`) puts the host's code on `.code`,
      // never `.wireCode`, which is the host-side check on the class itself.
      if ((error as { code?: unknown } | null)?.code === 'briefNotHandedOver') {
        this.resultNotice('error', `${name} was seated, and its brief could not be handed over, so the conversation was closed.`)
        return null
      }
      this.resultNotice('error', describe(error))
      return null
    }
  }

  /** Puts the refusal sheet away. */
  dismissSeatRefusal(): void {
    this.#patch({ seatRefusal: null })
  }

  /** Shows the file an Agent comes from in the file browser — the copy at `origin`, or the one in force. */
  async revealAgent(id: string, origin?: AgentOrigin): Promise<void> {
    try {
      const project = this.#rosterProject()
      await this.transport.request('agent/reveal', { id, ...(origin ? { origin } : {}), ...(project ? { project } : {}), ...this.#agentSelection(project) })
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /**
   * *Customize…*: copies an Agent to you or to the project, where the copy
   * comes first, and answers the copy. Throws the host's refusal, for the
   * dialog that asked to say.
   */
  async customizeAgent(id: string, from: AgentOrigin, to: 'user' | 'project', project: string | null | undefined = this.#rosterProject()): Promise<AgentEntry> {
    const copy = await this.transport.request('agent/copy', { id, from, to, ...(project ? { project } : {}), ...this.#agentSelection(project ?? undefined) })
    void this.loadAgents()
    return copy
  }

  /** *Remove…*: moves a user or project Agent's folder to the Trash. Throws the host's refusal. */
  async trashAgent(id: string, origin: 'user' | 'project'): Promise<void> {
    const project = this.#rosterProject()
    await this.transport.request('agent/remove', { id, origin, ...(project ? { project } : {}), ...this.#agentSelection(project) })
    void this.loadAgents()
  }

  /**
   * *Save as an Agent…*: writes a new Agent — to you, or to the open project —
   * whose first seat is the one given, and reads the roster again. Answers the
   * new entry, for its brief to be opened; throws the host's refusal for the
   * dialog to say.
   */
  async saveAsAgent(agent: {
    readonly name: string
    readonly description: string
    readonly ceiling: CeilingLevel
    readonly seat: FlowSeat
    readonly to: 'user' | 'project'
  }): Promise<AgentEntry> {
    const project = workspaceForActions(this.#snapshot)?.path
    const entry = await this.transport.request('agent/create', {
      name: agent.name,
      ...(agent.description ? { description: agent.description } : {}),
      ceiling: agent.ceiling,
      seat: agent.seat,
      to: agent.to,
      ...(project ? { project } : {}),
      ...this.#agentSelection(project),
    })
    void this.loadAgents()
    return entry
  }

  /** This machine's seats for its Agents — `seating.json` — as the host reads it. */
  async loadSeating(): Promise<void> {
    let seating: MachineSeating
    try {
      seating = await this.transport.request('agent/seating/read', {})
    } catch (error) {
      this.infoNotice('warning', describe(error))
      return
    }
    if (seating.revision < (this.#snapshot.seating?.revision ?? -1)) return
    this.#patch({ seating })
  }

  /**
   * Sets one Agent's seats on this machine, or clears them (`null`) so its own
   * list applies again. Throws the host's refusal — a file that cannot be read
   * is never written over — for the surface that asked to say why.
   *
   * Draws the host's own answer, never a locally-composed guess: a second
   * window editing the same Agent's seats may have landed in between, and the
   * last write standing is the host's to say, not this window's.
   *
   * Re-reads the plans itself, once this write answers, rather than waiting
   * on the `agent/changed` notice a real change pushes: a no-op set (clearing
   * an entry that was never there) pushes no notice at all, and even a real
   * change's notice is a round trip this window need not wait for when it
   * already knows the write happened.
   */
  async setSeating(
    id: string,
    seats: readonly FlowSeat[] | null,
    expected?: readonly FlowSeat[] | null,
  ): Promise<void> {
    const seating = await this.transport.request('agent/seating/set', {
      id,
      seats,
      ...(expected !== undefined ? { expected } : {}),
    })
    if (seating.revision >= (this.#snapshot.seating?.revision ?? -1)) {
      this.#patch({ seating })
    }
    void this.loadAgentPlans()
  }

  /**
   * Clears this Mac's seats for an Agent id — the *Also clear this Mac's
   * seats* checkbox on *Remove…*, called once the Agent itself is gone. A
   * failure here is a notice, not a reason to undo a Remove that already
   * succeeded.
   */
  async clearMachineSeats(id: string): Promise<void> {
    try {
      await this.setSeating(id, null)
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /** Agent reads in flight, by `seatAgentKey`, so one conversation drawn in three places asks once. */
  readonly #seatAgentReads = new Set<string>()

  /**
   * Reads the Agent a seated conversation was seated as, for the folder it
   * works in — once per folder and id, and again when the roster moves — so
   * its header, its row and its name card can say who it is and whether its
   * brief has moved on. A read that fails leaves nothing: the conversation is
   * drawn as a conversation rather than as a guess.
   */
  readSeatAgent(cwd: string, id: string): void {
    const key = seatAgentKey(cwd, id)
    if (this.#seatAgentReads.has(key)) return
    this.#seatAgentReads.add(key)
    this.transport
      .request('agent/read', { id, project: cwd, ...this.#agentSelection(cwd, false) })
      .then(
        (entry) => this.#patch({ seatAgents: new Map(this.#snapshot.seatAgents).set(key, entry) }),
        () => undefined,
      )
      .finally(() => this.#seatAgentReads.delete(key))
  }

  #worktreeReads = 0

  /**
   * The folders of every checkout of the repository `folder` is in, for reading only: nothing here is kept. Empty is a
   * folder the host lists none for; null is a question that failed.
   */
  async checkoutsOf(folder: string): Promise<readonly string[] | null> {
    const listed = await this.transport.request('worktree/list', { root: folder }).catch(() => null)
    return listed?.map(tree => tree.path) ?? null
  }

  async loadWorktrees(): Promise<void> {
    const read = ++this.#worktreeReads
    const workspace = this.#snapshot.workspace
    const expectedFolder = workspaceFolderAt(workspace)
    const root = expectedFolder?.path ?? workspace?.path
    if (!root) {
      this.#patch({ worktrees: [] })
      return
    }
    const worktrees = await this.transport.request('worktree/list', { root, ...(expectedFolder ? { expectedFolder } : {}) }).catch(() => []) ?? []
    const current = this.#snapshot.workspace
    // One asked later has the newer answer, whichever comes first.
    if (read === this.#worktreeReads && current?.path === workspace?.path && current?.realPath === workspace?.realPath && sameWorkspaceFolderIdentity(current?.folderIdentity, workspace?.folderIdentity)) {
      this.#patch({ worktrees })
    }
  }

  /** What stands between a worktree's work and the main checkout's branch. */
  async mergeState(path: string): Promise<WorktreeMergeState> {
    return this.transport.request('worktree/mergeState', { path })
  }

  /**
   * Merges a worktree's branch into the branch the main checkout is on
   * (`worktree/mergeBack`). A merge that would conflict changes nothing in
   * the main checkout and stops in the worktree instead; the outcome says
   * which. Refusals reject, in the host's own words, for the notice that
   * asked to show where the click was. `seen` is what that notice was read for:
   * the host merges that work, or none. `commit` is what the notice named: the
   * host commits those files, and no others, before it merges.
   */
  async mergeWorktreeBack(path: string, base: string, seen: WorktreeMergeSeen, commit?: { readonly files: readonly string[]; readonly message: string }): Promise<WorktreeMergeBack> {
    try {
      return await this.transport.request('worktree/mergeBack', { path, base, seen, ...(commit ? { commit } : {}) })
    } finally {
      await this.loadWorktrees()
    }
  }

  /** Aborts the merge that was shown — its `MERGE_HEAD`, and its branch when it had one — and no other. */
  async abortMerge(root: string, expected: { readonly mergeHead: string; readonly branch?: string | null; readonly attempt?: string | null }): Promise<string> {
    return (await this.transport.request('git/mergeAbort', {
      root,
      mergeHead: expected.mergeHead,
      ...(expected.branch ? { branch: expected.branch } : {}),
      ...(expected.attempt ? { attempt: expected.attempt } : {}),
    })).summary
  }


  /** The state each conversation's merge-back notice was dismissed at; new work shows it again. */
  #mergeBackDismissed = new Map<SessionKey, string>()
  /** What each conversation's merge-back notice last showed, so looking away and back never blanks it. */
  #mergeBackSeen = new Map<SessionKey, MergeBackSeen>()

  /** What the merge-back notice of `key` last showed, if anything. */
  mergeBackSeen(key: SessionKey): MergeBackSeen | null {
    return this.#mergeBackSeen.get(key) ?? null
  }

  /** Keeps what the merge-back notice of `key` shows now; null forgets it. */
  rememberMergeBack(key: SessionKey, seen: MergeBackSeen | null): void {
    if (seen) this.#mergeBackSeen.set(key, seen)
    else this.#mergeBackSeen.delete(key)
  }

  /**
   * Sends a message, and asks the host with it to merge `branch`, the worktree's, into `base` once that work is over.
   * The host makes it, whatever this window shows by then, and says how it went (`snapshot.merges`).
   */
  queueAndMerge(input: readonly UserContent[], key: SessionKey, merge: { readonly path: string; readonly base: string; readonly branch: string }): Promise<boolean> {
    return this.queue(input, key, undefined, undefined, undefined, undefined, undefined, merge)
  }

  /** "Don't merge": the one still to be made is called off. How that stands comes from the host, as everything about it does. */
  async callOffMerge(key: SessionKey): Promise<void> {
    const merge = this.#snapshot.merges.get(key)
    if (!merge) return
    try { await this.transport.request('worktree/mergeCallOff', { path: merge.path, ...address(key) }) }
    catch (error) { this.resultNotice('error', `The merge could not be called off. ${describe(error)}`) }
  }

  /** One that was called off, or that a restart stopped, is asked for again, for the work going on now. */
  async askMergeAgain(key: SessionKey): Promise<void> {
    const merge = this.#snapshot.merges.get(key)
    if (!merge) return
    try { await this.transport.request('worktree/mergeAskAgain', { path: merge.path, ...address(key) }) }
    catch (error) { this.resultNotice('error', `The merge could not be asked for again. ${describe(error)}`) }
  }

  /** The person has read how that merge went, or answered it otherwise. */
  answerMerge(key: SessionKey): void {
    const merge = this.#snapshot.merges.get(key)
    if (!merge || merge.phase === 'waiting' || merge.phase === 'merging') return
    this.#keepMerge(key, null)
    // One the host could not be told of comes back with the next connection, to be answered again.
    void this.transport.request('worktree/mergeAnswered', { path: merge.path, ...address(key) }).catch(() => {})
  }

  #keepMerge(key: SessionKey, merge: WorktreeMergeAsked | null): void {
    const merges = new Map(this.#snapshot.merges)
    if (merge) merges.set(key, merge)
    else if (!merges.delete(key)) return
    this.#patch({ merges })
  }

  dismissMergeBack(key: SessionKey, at: string): void {
    this.#mergeBackDismissed.set(key, at)
  }

  mergeBackDismissed(key: SessionKey, at: string): boolean {
    return this.#mergeBackDismissed.get(key) === at
  }

  /**
   * Where a new worktree of `root` would start now, with the same `base` and
   * `fromDefault` the draft will send — null when git cannot say.
   */
  async worktreeStartingPoint(root: string, options: { readonly base?: string; readonly fromDefault?: boolean } = {}): Promise<{ readonly name: string; readonly sha: string } | null> {
    // A host from before this question refuses it; the draft then says nothing rather than something wrong.
    const point = await this.transport.request('worktree/startingPoint', {
      root,
      ...(options.base ? { base: options.base } : {}),
      ...(options.fromDefault ? { fromDefault: true } : {}),
    }).catch(() => null)
    return point && typeof point.name === 'string' && typeof point.sha === 'string' ? point : null
  }

  /**
   * Removes a worktree against the inventory shown in the confirmation.
   */
  async removeWorktree(path: string, force: boolean, expect: string, partlyInGit?: string): Promise<boolean | 'changed' | { readonly refused: string }> {
    // Read before asking: once the folder is gone, the list read before it is
    // the one place that still says where the project's own checkout is.
    const main = this.#snapshot.worktrees.find((entry) => entry.isMain && !isPathInside(entry.path, path))?.path
      ?? this.#snapshot.workspace?.repo?.root ?? null
    try {
      const { branch } = await this.transport.request('worktree/remove', {
        path,
        expect,
        ...(force ? { force: true } : {}),
        ...(partlyInGit ? { partlyInGit } : {}),
      })
      this.withdrawNotice(worktreeNotice(path))
      this.withdrawNotice(worktreeReviewNotice(path))
      this.resultNotice('info', branch ? `Worktree removed. Branch ${branch} was kept.` : 'Worktree removed.')
      for (const [owner, tree] of [...this.#draftTrees]) if (isPathInside(tree.path, path)) this.#setDraftTree(owner, null)
      // Nothing may go on pointing at the folder that just went. A worktree
      // opened as the workspace falls back to the project's main checkout, as
      // bringing it home does, so the draft left behind starts there; the
      // removal toast and a draft saying "Starts in" the removed folder read
      // as two contradicting answers.
      const workspace = this.#snapshot.workspace
      if (main && workspace && isPathInside(workspace.path, path)) await this.openWorkspace(main, { preserveDraft: true })
      const place = this.#snapshot.draftPlace
      if ((place?.kind === 'existing' && isPathInside(place.path, path)) || (place?.kind === 'worktree' && isPathInside(place.root, path))) {
        this.#patch({ draftPlace: null })
      }
      const handoff = this.#snapshot.draftHandoff
      if (handoff?.cwd && isPathInside(handoff.cwd, path)) this.#patch({ draftHandoff: { ...handoff, cwd: main } })
      if (this.#parkedHandoff?.cwd && isPathInside(this.#parkedHandoff.cwd, path)) this.#parkedHandoff = { ...this.#parkedHandoff, cwd: main }
      // Panes living in the removed checkout point at a directory that no
      // longer exists; leaving them open invites edits into the void.
      for (const pane of panes(this.#snapshot.layout.root)) {
        const key = sessionOf(pane)
        const session = key ? this.#snapshot.sessions.get(key) : undefined
        if (session && isPathInside(session.cwd, path)) {
          this.closePane(pane.id)
        }
      }
      await this.loadWorktrees()
      return true
    } catch (error) {
      const said = describe(error), changed = (error as { code?: unknown } | null)?.code === 'worktreeChanged'
      this.resultNotice('warning', said, undefined, undefined, (changed ? worktreeReviewNotice : worktreeNotice)(path))
      return changed ? 'changed' : { refused: said }
    }
  }

  /**
   * Sets one of the session's declared options. The new option list arrives
   * as a `session/options` event and folds into the session, so nothing is
   * patched here — what the runtime believes is the only state worth showing.
   *
   * Quick picks can be answered out of order. One answered after a later pick
   * was taken says nothing of what the next conversation starts with.
   */
  async setOption(id: string, value: OptionValue, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key || !this.#snapshot.sessions.has(key)) {
      await this.#setDraftOption(id, value)
      return
    }
    const pick = ++this.#optionPicks, control = `${key}\0${id}`
    try {
      await this.transport.request('session/options/set', { ...address(key), optionId: id, value })
    } catch (error) {
      this.resultNotice('warning', `Couldn't change ${this.#agentPossessive(this.#snapshot.sessions.get(key)?.runtime ?? null)} option: ${describe(error)}`)
      return
    }
    if ((this.#optionTaken.get(control) ?? 0) > pick) return
    this.#optionTaken.set(control, pick)
    // The host took it: an Approvals choice is the project's from now on.
    const session = this.#snapshot.sessions.get(key)
    if (id === 'model' && typeof value === 'string' && session) this.#rememberConversationPick(key, session, id, value)
    if (id === HOST_APPROVALS_OPTION_ID && (value === 'ask' || value === 'allow') && session && hostApprovalsIn(session.options)) {
      const project = this.#sessionProject(session)
      if (project) this.#rememberApprovals(project, value)
    } else if (session) this.#rememberLevel(key, session, id, value)
  }

  /** Picks in running conversations, counted, and the newest one the host took of each control. */
  #optionPicks = 0
  readonly #optionTaken = new Map<string, number>()

  /** The saved project a conversation's choices are kept for (`approvalsProjectOf`), or null. */
  #sessionProject(session: Session): string | null {
    return sessionProjectOf(this.#snapshot, session)
  }

  /**
   * A permission level picked in a running conversation is where the
   * project's next conversation with the agent starts, when its adapter
   * vouches that it is no wider than the agent's own start
   * (`lib/carried-levels`). Any other level clears what was kept, so the next
   * one starts on the agent's default rather than an older pick. A Team's or
   * an Agent's seat keeps its choices to itself.
   */
  #rememberLevel(key: SessionKey, session: Session, id: string, value: OptionValue): void {
    const option = session.options?.find((one) => one.id === id)
    if (!option || option.category !== '_permissions' || option.type !== 'select') return
    if (session.settings?.agent) return
    if ([...this.#snapshot.teams.values()].some((team) => team.members.includes(key))) return
    const project = this.#sessionProject(session)
    if (!project) return
    const carriedLevels = withCarriedLevel(this.#snapshot.carriedLevels, session.runtime, project, option, id, value)
    if (carriedLevels === this.#snapshot.carriedLevels) return
    this.#patch({ carriedLevels })
    void this.#writePreference({ carriedLevels }, 'The permission level for this project')
  }

  /**
   * Keeps one project's Approvals choice. The host adds or removes that one
   * project in a single step and tells every window, so two windows choosing
   * at once never write over each other. Only saved projects are kept; the
   * host lets go of one when it is removed.
   */
  #rememberApprovals(project: string, value: HostApprovals): void {
    const allow = value === 'allow'
    if (this.#snapshot.approvalsAllowFolders.has(project) === allow && !this.#approvalsPending.has(project)) return
    const turn = ++this.#approvalsTurn, generation = this.#chatConnectionGeneration
    this.#approvalsPending.set(project, { allow, turn })
    this.#showApprovals()
    void (async () => {
      try {
        const answer = await this.transport.request('app/approvals/remember', { path: project, allow })
        // An answer from before a reconnect is the old host's; the new one's read stands.
        if (generation === this.#chatConnectionGeneration) this.#applyApprovals(answer)
      } catch (error) {
        this.resultNotice('warning', `Couldn't remember Approvals for this project: ${describe(error)}`)
      } finally {
        if (this.#approvalsPending.get(project)?.turn === turn) this.#approvalsPending.delete(project)
        this.#showApprovals()
      }
    })()
  }
  /** Choices this window made that the host has not answered yet, shown over what it holds. */
  readonly #approvalsPending = new Map<string, { readonly allow: boolean; readonly turn: number }>()
  #approvalsTurn = 0
  /** The newest host list this window has applied (`app/approvals/changed`). */
  #approvalsSeen: { readonly epoch: string; readonly revision: number; readonly folders: ReadonlySet<string> } | null = null
  /** The list as the preferences read found it, until the host says more. */
  #approvalsRead: ReadonlySet<string> | null = null

  /**
   * Takes a host list when it is newer than the one already applied, the way
   * chat roots are: within one connection only the host's own epoch counts,
   * and a disconnect forgets it, so the first answer from a restarted host
   * wins and nothing from the old one can follow it. False when malformed.
   */
  #applyApprovals(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) return false
    const { epoch, revision, folders } = value as { epoch?: unknown; revision?: unknown; folders?: unknown }
    if (typeof epoch !== 'string' || !epoch || !Number.isSafeInteger(revision) || (revision as number) < 0 ||
      !Array.isArray(folders) || !folders.every((one) => typeof one === 'string')) return false
    const seen = this.#approvalsSeen
    if (seen && (seen.epoch !== epoch || seen.revision >= (revision as number))) return true
    this.#approvalsSeen = { epoch, revision: revision as number, folders: new Set(folders as string[]) }
    this.#showApprovals()
    return true
  }

  /** What the host holds, with this window's unanswered choices on top. */
  #showApprovals(): void {
    const shown = new Set(this.#approvalsSeen?.folders ?? this.#approvalsRead ?? this.#snapshot.approvalsAllowFolders)
    for (const [path, { allow }] of this.#approvalsPending) {
      if (allow) shown.add(path)
      else shown.delete(path)
    }
    const current = this.#snapshot.approvalsAllowFolders
    if (shown.size === current.size && [...shown].every((one) => current.has(one))) return
    this.#patch({ approvalsAllowFolders: shown })
  }

  /**
   * A pick for the next session, before it exists. The runtime re-declares
   * the draft list with the pick applied — the same constraint model live
   * sessions use — and a refused pick reverts rather than half-applying.
   * Picks persist per runtime, so the next session starts like the last one.
   */
  async #setDraftOption(id: string, value: OptionValue): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    // Its message left with what stood here at Send, and this page becomes that chat: a pick now could reach neither.
    if (this.#snapshot.draftsStarting.has(draftIdOf(this.#snapshot))) { this.resultNotice('info', STARTING_PICK); return }
    // Approvals, where nothing saved for the agent names it, is the
    // project's choice rather than the agent's (`lib/folder-approvals`).
    if (id === HOST_APPROVALS_OPTION_ID && this.#snapshot.draftApprovals !== null && (value === 'ask' || value === 'allow')) {
      const control = hostApprovalsIn(this.#snapshot.draftOptions)
      const refusal = control ? refuseOptionValue({ ...control, currentValue: this.#snapshot.draftApprovals } as ConfigOption, value) : null
      if (refusal) { this.resultNotice('warning', refusal); return }
      const project = draftApprovalsProject(this.#snapshot)
      if (project) this.#rememberApprovals(project, value)
      else this.#patch({ draftApprovalsPick: value })
      return
    }
    await this.setNewSessionDefault(runtime, id, value)
  }

  #creationDefaults: Partial<Record<RuntimeId, Promise<Readonly<Record<string, OptionValue>>>>> = {}

  /** Capture validated start values without competing starts invalidating each other. */
  async #newSessionValues(runtime: RuntimeId, cwd: string | null, approvals: HostApprovals | null = null,
    carried: Readonly<Record<string, string>> | null = null, shown?: Readonly<Record<string, OptionValue>>, names?: readonly ConfigOption[]): Promise<Readonly<Record<string, OptionValue>>> {
    const starting = (options: readonly ConfigOption[], saved: Readonly<Record<string, OptionValue>>) => {
      const recommendations = draftRecommendations(options, saved)
      // What the composer showed for Approvals, where the agent offers the
      // host's control and nothing saved for the agent names it.
      // The levels the composer showed as carried, where the fresh options
      // still vouch for them and nothing saved for the agent names them.
      return withStartingApprovals({ ...Object.fromEntries(options.filter(option => option.id in recommendations)
        .map(option => [option.id, option.currentValue])), ...applicableLevels(carried ?? undefined, options, saved), ...saved }, options, saved, approvals)
    }
    // A first message brings its own values, so it neither waits for what is picked for other chats nor changes it.
    if (shown) return starting(...await this.#shownValues(runtime, cwd, shown, names))
    const previous = this.#creationDefaults[runtime] ?? Promise.resolve({})
    const validation = previous.catch(() => ({})).then(async () => {
      let revision: number
      do {
        while (this.#pendingDraftSetters[runtime]) await this.#pendingDraftSetters[runtime]
        const checking = this.newSessionDefaultsFor(runtime, cwd, { starting: true })
        revision = this.#draftRevisions[runtime]!
        await checking
        // A refresh or a user pick may supersede a pending validation.
        // Its cached answer is not permission to send the old defaults.
      } while (this.#draftRevisions[runtime] !== revision)
      return starting(this.#draftOptionsByRuntime[runtime] ?? [], this.#draftsByRuntime[runtime] ?? {})
    })
    this.#creationDefaults[runtime] = validation
    try { return await validation }
    finally { if (this.#creationDefaults[runtime] === validation) delete this.#creationDefaults[runtime] }
  }

  /** Asks the agent about exactly what the controls said at Send. Whatever it will not start with is said, never replaced. */
  async #shownValues(runtime: RuntimeId, cwd: string | null, shown: Readonly<Record<string, OptionValue>>,
    names: readonly ConfigOption[] = this.#draftOptionsByRuntime[runtime] ?? []): Promise<[readonly ConfigOption[], Readonly<Record<string, OptionValue>>]> {
    const options = await answered(this.newSessionDefaultsFor(runtime, cwd, { starting: true, values: shown }))
      .catch(async (error: unknown) => {
        if (error instanceof NoAnswer) throw new Error(`${NOT_SENT} ${error.message}`)
        // The agent answers without these settings, so it is they that it refuses: then the last ones it took, or its own.
        const answers = await answered(this.transport.request('runtime/sessionDefaults', { runtime, ...(cwd ? { cwd } : {}) })).then(() => true, () => false)
        if (!answers || Object.keys(shown).length === 0) throw error
        const last = this.#draftsByRuntime[runtime] ?? {}
        throw new SettingsRefused(describe(error), sameWireValue(last, shown) ? {} : last)
      })
    const lost = staleDefaults(shown, options, names)
    if (lost.length === 0) return [options, modelFirstValues(shown, options)]
    // The same picks still stand on the page, so its controls learn it too, and the next Send starts on what they say then.
    if (sameWireValue(this.#draftsByRuntime[runtime] ?? {}, shown)) {
      this.#nextDraftRevision(runtime)
      await this.#rememberDraftDefaults(runtime, shown, options)
    }
    // The others were judged against another model then, so only the model is said.
    const said = lost.filter((one) => one.category === 'model')
    throw new SettingsRefused([NOT_SENT, ...(said.length > 0 ? said : lost).map((one) =>
      ended(`Couldn't ${pickWords(one.label, one.value, one.valueLabel)}: ${pickRefusal(options, one.id, one.value)}`))].join(' '), kept(shown, options, names))
  }

  /**
   * The new-session picks saved for one agent — `draftValues` for the agent in
   * use, readable for the default when a draft's own pick (#2421) or a
   * hand-off has put another agent in use.
   */
  savedNewSessionDefaults(runtime: RuntimeId): Readonly<Record<string, OptionValue>> {
    return runtime === this.#snapshot.activeRuntime ? this.#snapshot.draftValues : this.#draftsByRuntime[runtime] ?? {}
  }

  /**
   * What a new session on this agent would start with, the stored picks
   * applied. The same question the composer asks for its pre-session
   * controls — Settings and the composer read one answer.
   */

  async newSessionDefaultsFor(runtime: RuntimeId, cwd: string | null | undefined = this.#snapshot.workspace?.path,
    { fresh = false, starting = false, values }: { readonly fresh?: boolean; readonly starting?: boolean
      /** Asked about instead of the saved picks: a first message's own. Nothing is remembered of the answer. */
      readonly values?: Readonly<Record<string, OptionValue>> } = {}): Promise<readonly ConfigOption[]> {
    // A read must not invalidate a user pick whose answer is still in flight.
    while (!values && this.#pendingDraftSetters[runtime]) await this.#pendingDraftSetters[runtime]
    const revision = values ? this.#draftRevisions[runtime] : this.#nextDraftRevision(runtime)
    const overtaken = (): boolean => !values && this.#draftRevisions[runtime] !== revision
    try {
      const asked = values ?? this.#draftsByRuntime[runtime] ?? {}
      const params = { runtime, ...(cwd ? { cwd } : {}) }
      // Retry discovery through the same resolver; an unread or rejected list
      // is never an accepted set of start values.
      let declared: readonly ConfigOption[]
      // `fresh` is a person's asking: the host starts an idle runtime for it, which an ordinary read may not.
      // The reads that follow find it running.
      const first = fresh ? { ...params, fresh } : params
      // Somebody starting a conversation is why an agent that waits for a sign-in is asked again, and once is enough.
      try { declared = await this.transport.request('runtime/sessionDefaults', starting ? { ...first, starting } : first) }
      catch { declared = await this.transport.request('runtime/sessionDefaults', first) }
      if (overtaken()) return this.#draftOptionsByRuntime[runtime] ?? []
      // Reasoning and other controls can depend on the selected model. Resolve
      // a valid saved model (or profile that chooses one) before judging its
      // dependent saved values against the agent's default declarations.
      const selectors = Object.fromEntries(Object.entries({ ...draftRecommendations(declared, asked), ...asked }).filter(([id]) =>
        declared.some((one) => one.id === id && (one.category === 'model' || one.category === '_profile'))))
      const invalidSelectors = new Set(staleDefaults(selectors, declared)
        .filter((one) => one.reason !== 'The runtime returned a different value.').map((one) => one.id))
      const validSelectors = Object.fromEntries(Object.entries(selectors).filter(([id]) => !invalidSelectors.has(id)))
      const fallbackSelectors = Object.fromEntries(Object.entries(draftRecommendations(declared,
        Object.fromEntries(Object.entries(asked).filter(([id]) => !invalidSelectors.has(id)))))
        .filter(([id]) => declared.some(one => one.id === id && (one.category === 'model' || one.category === '_profile'))))
      const selectorValues = modelFirstValues({ ...fallbackSelectors, ...validSelectors }, declared)
      if (Object.keys(selectorValues).length > 0 && Object.keys({ ...draftRecommendations(declared, asked), ...asked }).some((id) => !(id in selectors))) {
        declared = await this.transport.request('runtime/sessionDefaults', { ...params, values: selectorValues })
        if (overtaken()) return this.#draftOptionsByRuntime[runtime] ?? []
      }
      const invalid = new Set(staleDefaults(asked, declared, this.#draftOptionsByRuntime[runtime])
        .filter((one) => one.reason !== 'The runtime returned a different value.').map((one) => one.id))
      const saved = Object.fromEntries(Object.entries(asked).filter(([id]) => !invalid.has(id)))
      const applicable = modelFirstValues({ ...draftRecommendations(declared, saved), ...saved }, declared)
      let options = Object.keys(applicable).length > 0
        ? await this.transport.request('runtime/sessionDefaults', { ...params, values: applicable }) : declared
      // A model's recommendation can reveal its own effort. Read it from the
      // answer, without carrying the previous model's recommended effort.
      const resolved = modelFirstValues({ ...draftRecommendations(options, saved), ...saved }, options)
      if (JSON.stringify(resolved) !== JSON.stringify(applicable)) {
        options = await this.transport.request('runtime/sessionDefaults', { ...params, values: resolved })
      }
      if (overtaken()) return this.#draftOptionsByRuntime[runtime] ?? []
      const accepted = kept(saved, options, this.#draftOptionsByRuntime[runtime])
      for (const [id, value] of Object.entries(draftRecommendations(options, accepted))) {
        // An effort the agent will not take as recommended falls back to the value it holds now: the start
        // is still valid, and no setting the person could change would fix it (#2332).
        if (!(id in accepted) && findOption(options, id)?.currentValue !== value && findOption(options, id)?.category !== 'thought_level') {
          throw new Error(`The runtime did not accept its recommended ${findOption(options, id)?.label ?? id}. Choose a default in Settings and try again.`)
        }
      }
      if (values) return options
      this.#rememberStartingModel(runtime, cwd, options)
      await this.#rememberDraftDefaults(runtime, asked, options)
      return options
    } catch (error) {
      // The failure of a read that something newer took over is nobody's news, and empties no control.
      if (overtaken()) return this.#draftOptionsByRuntime[runtime] ?? []
      throw error
    }
  }

  /** Keeps the model an answer names for the window's project, so the next draft there can say it before the agent does. */
  #rememberStartingModel(runtime: RuntimeId, cwd: string | null | undefined, options: readonly ConfigOption[]): void {
    const model = startingModel(options)
    // An answer read for another folder than the draft's own says nothing about this one.
    if (!model || !cwd || cwd !== draftStartFolder(this.#snapshot)) return
    const project = draftApprovalsProject(this.#snapshot)
    if (!project) return
    const lastModels = withLastModel(this.#snapshot.lastModels, runtime, project, model)
    if (lastModels === this.#snapshot.lastModels) return
    this.#patch({ lastModels })
    void this.#writePreference({ lastModels }, 'The model this project starts on', false)
  }

  /** Recovery menus may show declarations even when applying recommendations fails.
   * This read never caches or accepts values for session creation.
   */
  async newSessionDefaultChoicesFor(runtime: RuntimeId): Promise<readonly ConfigOption[]> {
    const cwd = this.#snapshot.workspace?.path
    return this.transport.request('runtime/sessionDefaults', { runtime, ...(cwd ? { cwd } : {}) })
  }

  /** Keeps the rejected fact and the accepted start values as separate records. */
  async #rememberDraftDefaults(runtime: RuntimeId, asked: Readonly<Record<string, OptionValue>>, options: readonly ConfigOption[], replaced: readonly string[] = []): Promise<void> {
    const rejected = staleDefaults(asked, options, this.#draftOptionsByRuntime[runtime])
    const ids = new Set(rejected.map((one) => one.id))
    const previous = this.#snapshot.staleDraftDefaults[runtime] ?? []
    const stale = [...previous.filter((one) => !replaced.includes(one.id) && !ids.has(one.id)), ...rejected]
    const values = kept(asked, options, this.#draftOptionsByRuntime[runtime])
    const changed = JSON.stringify(this.#draftsByRuntime[runtime] ?? {}) !== JSON.stringify(values)
      || JSON.stringify(previous) !== JSON.stringify(stale)
    this.#draftsByRuntime[runtime] = values
    this.#draftOptionsByRuntime[runtime] = options
    const staleDraftDefaults = { ...this.#snapshot.staleDraftDefaults, [runtime]: stale }
    this.#patch({ staleDraftDefaults })
    this.#listDraft(runtime, options)
    if (changed) await this.#saveDraftDefaults()
  }

  /** Deletes a saved pick without changing the agent's current selection. */
  async clearNewSessionDefault(runtime: RuntimeId, id: string): Promise<readonly ConfigOption[]> {
    this.#nextDraftRevision(runtime)
    const picks = this.#draftPicks.get(runtime) ?? []
    const waiting = picks.some((one) => one.id === id)
    if (waiting) this.#endDraftPicks(runtime, picks.filter((one) => one.id === id))
    const { [id]: _removed, ...values } = this.#draftsByRuntime[runtime] ?? {}
    this.#draftsByRuntime[runtime] = values
    const staleDraftDefaults = { ...this.#snapshot.staleDraftDefaults,
      [runtime]: (this.#snapshot.staleDraftDefaults[runtime] ?? []).filter((one) => one.id !== id) }
    this.#patch({ staleDraftDefaults, ...(this.#snapshot.activeRuntime === runtime ? { draftValues: this.#pickedDraftValues(runtime) } : {}) })
    if (waiting) this.#showDraft(runtime)
    await this.#saveDraftDefaults()
    return this.newSessionDefaultsFor(runtime)
  }

  #pendingDraftSetters: Partial<Record<RuntimeId, Promise<readonly ConfigOption[]>>> = {}

  /**
   * A model the person picked in their own conversation is that agent's
   * last-used one, so the next new chat with the agent starts on it — the
   * same as a pick made in a draft (blind test round 15: a new chat went back
   * to the agent's own default). It is only recorded: the runtime already
   * took it for this conversation, and the next new chat checks its saved
   * picks against its own folder when it starts, so nothing is asked of the
   * active folder here and no notice is said over the conversation.
   *
   * A Team's or an Agent's seat runs what its seating chose, not the person's
   * habit, and an open new chat or a pick still being answered keeps the
   * choice the person made there.
   */
  #rememberConversationPick(key: SessionKey, session: Session, id: string, value: OptionValue): void {
    const runtime = session.runtime
    if (session.settings?.agent) return
    if ([...this.#snapshot.teams.values()].some((team) => team.members.includes(key))) return
    if (this.#pendingDraftSetters[runtime]) return
    const draftOpen = panes(this.#snapshot.layout.root).some((pane) => pane.view.kind === 'conversation' && pane.view.session === null)
    if (draftOpen && this.#snapshot.activeRuntime === runtime) return
    const current = this.#draftsByRuntime[runtime] ?? {}
    if (current[id] === value) return
    // An answer already on its way about the old picks no longer applies.
    this.#nextDraftRevision(runtime)
    const values = { ...current, [id]: value }
    this.#draftsByRuntime[runtime] = values
    const staleDraftDefaults = { ...this.#snapshot.staleDraftDefaults,
      [runtime]: (this.#snapshot.staleDraftDefaults[runtime] ?? []).filter((one) => one.id !== id) }
    this.#patch({ staleDraftDefaults, ...(this.#snapshot.activeRuntime === runtime ? { draftValues: values } : {}) })
    void this.#saveDraftDefaults()
  }

  /**
   * One default for one agent's next sessions, persisted host-side under the
   * same key the composer's picks use — there is exactly one set of picks per
   * agent, whichever surface wrote it. When the agent is the active one the
   * open draft follows immediately.
   */
  setNewSessionDefault(
    runtime: RuntimeId,
    id: string,
    value: OptionValue,
  ): Promise<readonly ConfigOption[]> {
    const picks = this.#draftPicks.get(runtime) ?? []
    if (picks.length === 0 && this.#snapshot.activeRuntime === runtime) this.#draftListed = this.#snapshot.draftOptions
    // A message on its way keeps the pick it was sent with; it no longer waits for an answer about this control.
    for (const one of picks) if (one.id === id && one.start) one.end()
    let end!: () => void
    const answeredPick = new Promise<void>((resolve) => { end = resolve })
    this.#draftPicks.set(runtime, [...picks, { id, value, words: this.#draftPickWords(runtime, id, value), answered: answeredPick, end }])
    // An answer asked for before this pick no longer applies.
    this.#nextDraftRevision(runtime)
    // The pick shows on its control at once. The runtime's answer can take
    // seconds — an agent that has only just started re-declares its whole
    // list — and a control that still named the old choice read as a click
    // that had not landed, so people clicked again.
    this.#showDraft(runtime)
    const pending = this.#settleDraftPicks(runtime).finally(() => {
      if (this.#pendingDraftSetters[runtime] === pending) delete this.#pendingDraftSetters[runtime]
    })
    this.#pendingDraftSetters[runtime] = pending
    return pending
  }

  /**
   * The picks no runtime has answered yet, oldest first, drawn over what it
   * last accepted. The newest of each control is the one shown; an older one
   * under it is what the control goes back to if that is refused.
   */
  readonly #draftPicks = new Map<RuntimeId, readonly DraftPick[]>()
  readonly #draftPickRuns = new Map<RuntimeId, number>()

  #endDraftPicks(runtime: RuntimeId, done: readonly DraftPick[]): void {
    const left = (this.#draftPicks.get(runtime) ?? []).filter((one) => !done.includes(one))
    if (left.length > 0) this.#draftPicks.set(runtime, left)
    else this.#draftPicks.delete(runtime)
    for (const one of done) one.end()
  }

  /**
   * Asks the runtime about every waiting pick in one question, the newest of
   * each control, at once: a pick never waits for the answer to an older one,
   * and an effort is judged against the model picked before it. When the
   * runtime refuses the question itself, they are asked one more at a time to
   * find which one it was.
   */
  async #settleDraftPicks(runtime: RuntimeId): Promise<readonly ConfigOption[]> {
    const run = (this.#draftPickRuns.get(runtime) ?? 0) + 1
    this.#draftPickRuns.set(runtime, run)
    const known = () => this.#draftOptionsByRuntime[runtime] ?? []
    const mine = () => this.#draftPickRuns.get(runtime) === run
    let first = Infinity
    for (;;) {
      const list = this.#draftPicks.get(runtime), waiting = list ?? []
      const held = this.#draftsByRuntime[runtime], base = held ?? {}
      const newest = waiting.filter((one, at) => !waiting.slice(at + 1).some((later) => later.id === one.id))
      // A message on its way is judged in the folder it was sent from, wherever the window is by now.
      const folder = () => { const start = newest.find((one) => one.start && !one.start.stopped)?.start
        return start ? start.page.place.workspace?.path : this.#snapshot.workspace?.path }
      const cwd = folder()
      // Another pick, defaults saved elsewhere or another folder came in under the question: it is asked again about those.
      const stands = () => mine() && this.#draftPicks.get(runtime) === list && this.#draftsByRuntime[runtime] === held && folder() === cwd
      const modelId = modelOf(known())?.id ?? 'model'
      const top = [...newest.filter((one) => one.id === modelId), ...newest.filter((one) => one.id !== modelId)]
      const tried = top.slice(0, first)
      const picked = Object.fromEntries(tried.map((one) => [one.id, one.value]))
      const from = base[modelId] ?? known().find((one) => one.id === modelId)?.currentValue
      const switched = modelId in picked && picked[modelId] !== from
      // What was chosen on this model before comes back with it.
      const own = switched ? this.#draftsByModel[runtime]?.[String(picked[modelId])] ?? {} : {}
      const asked = modelFirstValues({ ...base, ...own, ...picked }, known())
      const params = { runtime, ...(cwd ? { cwd } : {}) }
      let options: readonly ConfigOption[]
      try {
        options = await answered(this.transport.request('runtime/sessionDefaults', { ...params, values: asked }))
        if (stands() && tried.length > 0) {
          const recommended = draftRecommendations(options, asked)
          if (Object.keys(recommended).length > 0) {
            options = await answered(this.transport.request('runtime/sessionDefaults', {
              ...params, values: modelFirstValues({ ...recommended, ...asked }, options),
            }))
          }
        }
      } catch (error) {
        if (!mine() || tried.length === 0) return known()
        if (!stands()) continue
        // No answer is no answer for any of them: asking about each would only wait that many times longer.
        if (error instanceof NoAnswer) { this.#refuseDraftPicks(runtime, top.map((one) => [one, error.message]), waiting); return known() }
        if (tried.length > 1 && first === Infinity) { first = 1; continue }
        this.#refuseDraftPicks(runtime, [[tried.at(-1)!, describe(error)]])
        first = Infinity
        continue
      }
      if (!mine()) return known()
      if (!stands()) continue
      // What the runtime did with a pick is read off the list it answered
      // with, not assumed from the call returning.
      const values = kept(asked, options, known())
      const refused = options.length > 0 ? tried.filter((one) => !(one.id in values)) : []
      if (refused.length > 0) {
        // A refused model leaves the others to be judged against the one that stays.
        const model = refused.find((one) => one.id === modelId)
        this.#refuseDraftPicks(runtime, (model ? [model] : refused).map((one) => [one, pickRefusal(options, one.id, one.value)]))
        first = Infinity
        continue
      }
      if (tried.length < top.length) { first = tried.length + 1; continue }
      const setAside = switched && typeof from === 'string'
        ? Object.entries(base).filter(([id, value]) => id !== modelId && values[id] !== value) : []
      this.#keepForModel(runtime, switched ? String(picked[modelId]) : null, typeof from === 'string' ? from : null, Object.fromEntries(setAside))
      // A message that waits says it itself: what its button showed is not what it would start on.
      if (!newest.some((one) => one.start && !one.start.stopped)) {
        for (const [id, value] of Object.entries(asked)) {
          if (id in values || options.length === 0) continue
          this.resultNotice('info', this.#leftOut(id, value, options, known(), setAside.some(([one]) => one === id) ? from : undefined))
        }
      }
      this.#endDraftPicks(runtime, waiting)
      if (tried.length > 0) this.#rememberStartingModel(runtime, cwd, options)
      const saved = Object.fromEntries(Object.entries(asked).filter(([id]) => id in values || !setAside.some(([one]) => one === id)))
      await this.#rememberDraftDefaults(runtime, saved, options, [...Object.keys(picked), ...setAside.map(([id]) => id)])
      return options
    }
  }

  /**
   * A refused pick goes back to what was there before it, and one sentence
   * says so. A Send that waits for the pick says it instead, with what became
   * of the message (`#startDraft`).
   */
  #refuseDraftPicks(runtime: RuntimeId, refused: readonly (readonly [DraftPick, string])[], done: readonly DraftPick[] = refused.map(([pick]) => pick)): void {
    for (const [pick, reason] of refused) pick.refusal = `Couldn't ${pick.words}: ${reason}`
    this.#endDraftPicks(runtime, done)
    this.#showDraft(runtime)
    for (const [pick] of refused) if (!pick.start || pick.start.stopped) this.resultNotice('warning', pick.refusal!)
  }

  /** Settings the person chose on a model, set aside while the chosen model does not have them. */
  #draftsByModel: ModelDrafts = {}

  #keepForModel(runtime: RuntimeId, to: string | null, from: string | null, values: Readonly<Record<string, OptionValue>>): void {
    if (to === null) return
    const { [to]: _taken, ...others } = this.#draftsByModel[runtime] ?? {}
    const models = from !== null && Object.keys(values).length > 0 ? { ...others, [from]: { ...others[from], ...values } } : others
    this.#draftsByModel = { ...this.#draftsByModel, [runtime]: models }
  }

  /** What became of a saved setting that the list answered with does not have, and which model keeps it. */
  #leftOut(id: string, value: OptionValue, options: readonly ConfigOption[], before: readonly ConfigOption[], keeper: OptionValue | undefined): string {
    const option = findOption(options, id), earlier = findOption(before, id) ?? option
    const model = modelOf(options)
    const on = model ? valueName(model, model.currentValue) : 'The agent', label = earlier?.label ?? id
    const name = typeof value === 'boolean' ? `${label} ${value ? 'on' : 'off'}` : valueName(earlier, value)
    const said = option?.disabled ? ended(option.disabled) : !option ? `${on} has no ${label} setting.`
      : `${on} does not offer ${name}, so ${label} is ${typeof option.currentValue === 'boolean' ? option.currentValue ? 'on' : 'off' : `on ${valueName(option, option.currentValue)}`}.`
    return keeper === undefined ? said : `${said} ${valueName(modelOf(before), keeper)} keeps ${name}.`
  }

  /** What a pick asked for, in the words the person picked it by: a later list may no longer have them. */
  #draftPickWords(runtime: RuntimeId, id: string, value: OptionValue): string {
    const active = this.#snapshot.activeRuntime === runtime
    const option = findOption((active ? this.#snapshot.draftOptions : null) ?? [], id) ?? findOption(this.#draftOptionsByRuntime[runtime] ?? [], id)
    const label = option?.label ?? (id === 'model' ? 'Model' : id)
    const listed = valueName(option, value)
    return pickWords(label, value, listed !== value ? listed
      : (active ? this.#snapshot.models.find((one) => one.id === value)?.displayName : undefined) ?? listed)
  }

  /** The draft's list as the runtime last declared it, kept while a waiting pick is drawn over it. */
  #draftListed: readonly ConfigOption[] | null = null

  /** Puts a declared list on the draft's controls, when the draft is this runtime's. */
  #listDraft(runtime: RuntimeId, options: readonly ConfigOption[]): void {
    if (this.#snapshot.activeRuntime !== runtime) return
    this.#draftListed = options.length > 0 ? options : null
    this.#showDraft(runtime)
  }

  /** What the runtime accepted, with the picks still waiting for its answer on top. */
  #pickedDraftValues(runtime: RuntimeId): Readonly<Record<string, OptionValue>> {
    const accepted = this.#draftsByRuntime[runtime] ?? {}, picks = this.#draftPicks.get(runtime)
    return picks ? { ...accepted, ...Object.fromEntries(picks.map((one) => [one.id, one.value])) } : accepted
  }

  /** Draws the declared list and the waiting picks: the one place the draft's controls are drawn from. */
  #showDraft(runtime: RuntimeId): void {
    if (this.#snapshot.activeRuntime !== runtime) return
    const picks = this.#draftPicks.get(runtime), listed = this.#draftListed
    const draftOptions = picks && listed ? listed.map((option) => {
      const pick = [...picks].reverse().find((one) => one.id === option.id)
      return pick && refuseOptionValue(option, pick.value) === null ? { ...option, currentValue: pick.value } as ConfigOption : option
    }) : listed
    this.#patch({ draftOptions, draftValues: this.#pickedDraftValues(runtime) })
  }

  /**
   * Shows or hides one of an agent's models in the composer's picker.
   *
   * Nothing is told to the agent: the model stays available to anything that
   * names it, including a conversation already running on it and a preset
   * that picks it. This only decides what the list offers, which is the
   * difference between a picker and a catalogue.
   */
  setModelHidden(runtime: RuntimeId, modelId: string, hidden: boolean): void {
    const current = this.#snapshot.hiddenModels[runtime] ?? []
    const next = hidden
      ? current.includes(modelId)
        ? current
        : [...current, modelId]
      : current.filter((id) => id !== modelId)
    if (next === current) return
    const hiddenModels = { ...this.#snapshot.hiddenModels, [runtime]: next }
    this.#patch({ hiddenModels })
    void this.#writePreference({ hiddenModels }, 'The model picker')
  }

  /**
   * Shows or hides an agent's whole catalogue at once — the two ends of a
   * long list, so narrowing it to three models is "hide all, switch on the
   * three" rather than a hundred and one clicks.
   *
   * Hiding everything is allowed and is not a trap: the picker always keeps
   * the model the draft or session is actually on, so it is never empty, and
   * this page is where they come back from.
   */
  setAllModelsHidden(runtime: RuntimeId, hidden: boolean): void {
    const current = this.#snapshot.hiddenModels[runtime] ?? []
    const next = hidden ? this.#snapshot.models.map((model) => model.id) : []
    if (next.length === current.length && next.every((id) => current.includes(id))) return
    const hiddenModels = { ...this.#snapshot.hiddenModels, [runtime]: next }
    this.#patch({ hiddenModels })
    void this.#writePreference({ hiddenModels }, 'The model picker')
  }

  #draftRevisions: Record<string, number> = {}
  #nextDraftRevision(runtime: RuntimeId): number {
    return this.#draftRevisions[runtime] = (this.#draftRevisions[runtime] ?? 0) + 1
  }

  #draftWrite: Promise<unknown> = Promise.resolve()
  #saveDraftDefaults(): Promise<unknown> {
    // Only metadata for saved picks: enough to name a removed option after reload.
    const draftDefaultOptions = Object.fromEntries(Object.entries(this.#draftOptionsByRuntime).map(([runtime, options]) => [runtime,
      options.filter((one) => one.id in (this.#draftsByRuntime[runtime] ?? {})).map((one) => ({
        id: one.id, label: one.label, category: one.category, type: one.type, currentValue: one.currentValue,
        ...(one.type === 'select' ? { choices: one.choices.filter((choice) => choice.value === one.currentValue).map(({ value, label }) => ({ value, label })) } : {}),
      })),
    ]))
    const patch = { draftValues: { ...this.#draftsByRuntime }, draftModelValues: this.#draftsByModel, staleDraftDefaults: this.#snapshot.staleDraftDefaults, draftDefaultOptions }
    return this.#draftWrite = this.#draftWrite.then(() => this.#writePreference(patch, 'The draft options'))
  }

  #draftOptionsByRuntime: Record<string, readonly ConfigOption[]> = {}

  #draftsByRuntime: Record<string, Readonly<Record<string, OptionValue>>> = {}

  /** `person/notice` pushes that arrived before `loadPreferences` answered. */
  #pendingPersonNotices: PersonNotice[] = []

  /**
   * Applies a saved preset, one option at a time, stopping at the first
   * refusal so a preset that no longer fits the runtime fails visibly rather
   * than leaving the session half-changed.
   */
  async applyPreset(preset: AgentPreset, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key || !this.#snapshot.sessions.has(key)) {
      for (const [id, value] of Object.entries(preset.values)) {
        await this.#setDraftOption(id, value)
      }
      return
    }
    try {
      for (const [id, value] of Object.entries(preset.values)) {
        await this.transport.request('session/options/set', { ...address(key), optionId: id, value })
      }
    } catch (error) {
      this.resultNotice('warning', `${preset.name}: ${describe(error)}`)
    }
  }

  /**
   * Undo the last turns. Files stay — the runtime changes its own history,
   * not the working tree — so the caller has warned the user before this.
   */
  async rollback(turns: number, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.transport.request('session/rollback', { ...address(key), turns })
      this.resultNotice('info', turns === 1 ? 'Dropped the last turn.' : `Dropped the last ${turns} turns.`)
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /**
   * Puts back the files one turn changed. The host reverses that turn's diff
   * and refuses whole when a file was edited since, so there is nothing to
   * warn about beforehand — the refusal is the warning.
   *
   * One refusal has a second door, and the answer says so. A turn holding a
   * deletion the agent recorded no content for cannot be undone whole — an
   * empty file written where the real one was is the loss an undo exists to
   * prevent — and `unrecoverable` on the answer means the rest of that turn
   * still can be, with `skipUnrecoverable` (#237).
   */
  revertTurn(
    turnId: string,
    key = this.#snapshot.activeSessionKey,
    options: { readonly skipUnrecoverable?: boolean } = {},
  ): Promise<TurnUndo> {
    return this.#applyTurn(turnId, 'undo', key, options)
  }

  /**
   * Writes those files again after an undo — the same diff, forward. An undo
   * the user did not mean is otherwise unrecoverable: the agent's edits are
   * not in git, and nothing else on the machine remembers them.
   */
  redoTurn(turnId: string, key = this.#snapshot.activeSessionKey): Promise<TurnUndo> {
    return this.#applyTurn(turnId, 'redo', key)
  }

  async #applyTurn(
    turnId: string,
    direction: 'undo' | 'redo',
    key = this.#snapshot.activeSessionKey,
    options: { readonly skipUnrecoverable?: boolean } = {},
  ): Promise<TurnUndo> {
    if (!key) return { done: false, unrecoverable: false, partial: false }
    try {
      const { files, skipped } = await this.transport.request('session/revertTurn', {
        ...address(key),
        turnId,
        direction,
        ...(options.skipUnrecoverable ? { skipUnrecoverable: true } : {}),
      })
      const one = files.length === 1
      // What was left out is named. "Put 2 files back" on a turn that touched
      // three is a report with the interesting half missing, and this is a
      // partial success rather than a success — hence the warning.
      const without =
        skipped.length > 0
          ? ` ${skipped.join(', ')} ${skipped.length === 1 ? 'was' : 'were'} left alone: the runtime recorded nothing to put back there.`
          : ''
      this.resultNotice(
        skipped.length > 0 ? 'warning' : 'info',
        (direction === 'undo'
          ? one
            ? `Put ${files[0]} back.`
            : `Put ${files.length} files back.`
          : one
            ? `Wrote the turn's change to ${files[0]} again.`
            : `Wrote the turn's changes to ${files.length} files again.`) + without,
      )
      return { done: true, unrecoverable: false, partial: false }
    } catch (error) {
      this.resultNotice('error', describe(error))
      /* Read off the code the host put on the refusal, never off the sentence:
         the interface can only offer the way out if it can tell this failure
         from every other one, and English changes. */
      const data = (error as { data?: unknown }).data
      const reverted =
        data !== null && typeof data === 'object' && 'reverted' in data ? (data as { reverted?: unknown }).reverted : undefined
      return {
        done: false,
        unrecoverable: (error as { code?: unknown }).code === 'turnPartlyUnrecoverable',
        partial: Array.isArray(reverted) && reverted.length > 0,
      }
    }
  }

  async compact(key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.transport.request('session/compact', address(key))
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async setMemoryMode(enabled: boolean, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.transport.request('session/memory', { ...address(key), enabled })
      this.resultNotice('info', enabled ? 'Memory on for this conversation.' : 'Memory off for this conversation.')
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /**
   * Asks for a review of `key`'s changes. One that runs in a conversation of
   * its own comes back as that conversation, and is opened the way a fork
   * is: it takes the screen, and the conversation it was asked from waits in
   * the sidebar exactly as it was — one ← away.
   */
  async review(target: ReviewRequest, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      const side = await this.transport.request('session/review', { ...address(key), target })
      if (!side) return
      this.#setSession(side)
      this.#showInPane(sessionKey(side.runtime, side.id))
      this.#ensureHistorySummary(side)
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  // ------------------------------------------------------------ extensions

  async detectImports(): Promise<readonly import('@harnessdesk/protocol').ImportableConfig[]> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return []
    return this.transport
      .request('runtime/imports/detect', { runtime, ...(this.#snapshot.workspace?.path ? { cwd: this.#snapshot.workspace.path } : {}) })
      .catch(() => [])
  }

  async applyImports(items: readonly import('@harnessdesk/protocol').ImportableConfig[]): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    try {
      await this.transport.request('runtime/imports/apply', { runtime, items })
      this.resultNotice('info', 'Imported. Restart the runtime if changes do not appear.')
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** The selected runtime's plugin catalogue. A failed read rejects; it is not an empty catalogue. */
  async loadCatalog(): Promise<RuntimeCatalog> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return { plugins: [], marketplaces: [], loadErrors: [], featured: [] }
    return this.transport.request('runtime/catalog', { runtime, ...(this.#snapshot.workspace?.path ? { cwd: this.#snapshot.workspace.path } : {}) })
  }

  /** Searches the runtime's app/connector directory — thousands of entries, so paged. */
  async searchApps(query: string, cursor?: string | null): Promise<{ apps: readonly RuntimePlugin[]; nextCursor?: string | null }> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return { apps: [] }
    return this.transport
      .request('runtime/apps/search', { runtime, query, ...(cursor ? { cursor } : {}) })
      .catch(() => ({ apps: [] as readonly RuntimePlugin[] }))
  }

  /**
   * Adds a plugin from the runtime's catalogue, or takes it off disk.
   *
   * It was called `setRuntimePluginEnabled`, which is a different thing and
   * the more dangerous of the two: `false` uninstalls. There is no
   * enable/disable to be had here — `RuntimePlugin.enabled` is the runtime's
   * own report and none of the agents this app drives offers a verb to
   * change it — so the name that matched the behaviour was the one to keep.
   */
  async setRuntimePluginInstalled(
    marketplace: string,
    pluginName: string,
    id: string,
    installed: boolean,
  ): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    try {
      if (installed) await this.transport.request('runtime/plugin/install', { runtime, marketplace, pluginName })
      else await this.transport.request('runtime/plugin/uninstall', { runtime, pluginId: id })
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async loadMcpServers(): Promise<readonly McpServer[]> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return []
    return this.transport
      .request('runtime/mcp/list', { runtime, ...(this.#snapshot.workspace?.path ? { cwd: this.#snapshot.workspace.path } : {}) })
      .catch(() => [])
  }

  /** Starts the agent's own sign-in for one of its servers: the active agent's, or the one named. */
  async mcpLogin(name: string, runtime: RuntimeId | null = this.#snapshot.activeRuntime): Promise<void> {
    if (!runtime) return
    try {
      const { url } = await this.transport.request('runtime/mcp/login', { runtime, name })
      openExternal(url)
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async reloadMcp(): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    try {
      await this.transport.request('runtime/mcp/reload', { runtime })
      this.resultNotice('info', 'MCP configuration reloaded.')
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  async setRuntimeOption(id: string, value: OptionValue): Promise<void> {
    const runtime = this.#snapshot.activeRuntime
    if (!runtime) return
    try {
      await this.transport.request('runtime/options/set', { runtime, optionId: id, value })
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /**
   * A caller recovering the message can keep its failure beside that draft.
   * `turn` is the one the person saw: once it is over, the words are refused
   * rather than added to another.
   */
  async steer(
    input: readonly UserContent[],
    key = this.#snapshot.activeSessionKey,
    onFailure?: (message: string, refused: boolean) => void,
    turn?: TurnId,
  ): Promise<boolean> {
    if (!key) return false
    try {
      await this.#withTranscriptOwner(key, () => this.transport.request('turn/steer', { ...address(key), input, ...(turn === undefined ? {} : { turn }) }))
      return true
    } catch (error) {
      // Only a reply from the host confirms a refusal. A dropped connection
      // may have taken a successful reply with it.
      if (onFailure) onFailure(describe(error), typeof (error as { code?: unknown } | null)?.code === 'string')
      else this.resultNotice('error', describe(error))
      return false
    }
  }

  /**
   * Asks the agent to stop the turn. Says whether the request was accepted —
   * not whether the turn has ended — so a caller holding a Stopping state can
   * give Stop back at once when it was refused; the refusal itself is shown here.
   * `turn` is the one the person saw: once it is over nothing is stopped, and
   * the Stop given back is for whatever runs then.
   */
  async interrupt(key = this.#snapshot.activeSessionKey, turn?: TurnId): Promise<boolean> {
    if (!key) return false
    try {
      const late = await this.#withTranscriptOwner(key, () => this.transport.request('turn/interrupt', { ...address(key), ...(turn === undefined ? {} : { turn }) }))
      if (!late?.ended) return true
      this.resultNotice('info', 'That turn had already ended.')
      return false
    } catch (error) {
      this.resultNotice('warning', describe(error))
      return false
    }
  }

  // ---------------------------------------------------------------- the queue

  /** Keep refused draft content in the conversation-owned draft store. */
  addRecoverableDraft(
    key: SessionKey,
    draft: NewRecoverableDraft,
  ): void {
    this.drafts.addRecoverable(key, draft)
  }

  removeRecoverableDraft(key: SessionKey, id: number): void {
    this.drafts.removeRecoverable(key, id)
  }

  /** Restore one refusal and retain the displaced live draft as another entry. */
  restoreRecoverableDraft(
    key: SessionKey,
    id: number,
    destination?: Parameters<Drafts['restore']>[2],
  ): import('./drafts').Draft | null {
    return this.drafts.restore(key, id, destination)
  }

  /**
   * Holds a message until the running turn ends. The host decides whether it
   * actually waits: a conversation with nothing running sends at once, which
   * is why this is what the composer calls in both states.
   *
   * Returns false when the message did not get anywhere, so the composer can
   * put the draft back rather than losing what was typed — the whole reason
   * the queue exists.
   *
   * `sendAt` times it: the host holds it until then, even on an idle
   * conversation (Send later).
   *
   * `start` is the press of Send this first message belongs to (`pressStart`).
   * Without one, this call is the press.
   */
  async queue(input: readonly UserContent[], key = this.#snapshot.activeSessionKey, sendAt?: number, onRefusal?: QueueRefusal, onStartSaved?: () => void, onStarted?: (key: SessionKey) => void, pressed?: FirstStart | null, merge?: { readonly path: string; readonly base: string; readonly branch: string }): Promise<boolean> {
    let start: FirstStart | null = null
    if (!key) {
      start = pressed ?? this.pressStart()
      key = start && await this.#startDraft(start, input, sendAt, onStartSaved, onRefusal)
      if (!key) return false
      onStarted?.(key)
    }
    if (this.#snapshot.switchingConversations.has(key) || activeSegmentKey(this.#snapshot.conversationLineages, key) !== key) {
      this.#dropFirstSend(key)
      if (start) this.endStart(start)
      onRefusal?.('The conversation changed before the message could be sent.')
      return false
    }
    let sent = false
    // The first of several: the desk queues the others behind it, and shows them there.
    const mine = !start && sendAt === undefined && !this.#sending.has(key) ? { ...sentAs(input), after: new Set(this.#snapshot.sessions.get(key)?.turns.map(turn => String(turn.id))) } : null
    if (mine) {
      this.#sending.set(key, mine)
      // Opened by the first key typed, it can be waiting already, and says nothing more until that is over.
      if (this.#endsEarlier(key)) this.#patch({ waitingSends: new Map(this.#snapshot.waitingSends).set(key, mine) })
    }
    try {
      // From here the agent may have it. The desk writes that down first, so it is looked for in its conversation rather than sent again.
      const target = key
      const taken = await this.#withTranscriptOwner(target, () => {
        const first = start && sendAt === undefined && this.#snapshot.firstSends.get(target)
        if (first) this.#patch({ firstSends: new Map(this.#snapshot.firstSends).set(target, { ...first, stage: 'send' }) })
        return this.transport.request('turn/queue', { ...address(target), input, ...(sendAt === undefined ? {} : { sendAt }),
          ...(start?.record ? { start: start.record.id } : {}), ...(merge ? { merge } : {}) })
      })
      sent = true
      this.withdrawNotice(heldConversationNotice(key))
      this.withdrawNotice(refusedNotice(key))
      // In the queue it is drawn there.
      if (mine && taken?.sent === false) this.#dropWaitingSend(key)
      if (sendAt === undefined && taken?.sent !== false) sayOwnMessage([key])
      return true
    } catch (error) {
      this.#dropFirstSend(key)
      if (mine) this.#dropWaitingSend(key)
      const message = isRuntimeNotRegistered(error) ? RUNTIME_NOT_ADDED
        : (error as { unanswered?: unknown } | null)?.unanswered === true ? 'The connection to HarnessDesk was lost, and your message may have arrived. Look before you send it again.'
        : describe(error)
      const runtime = this.#snapshot.runtimes.find(entry => entry.id === splitSessionKey(key).runtime)
      const copy = isHeldElsewhere(error) && sendAt === undefined && runtime?.capabilities.fork !== false
        ? this.#continueInCopy(key, input) : undefined
      // Once a reply fails, offer the copy that carries the message in place of the reopen action.
      const subject = copy ? heldConversationNotice(key) : undefined
      if (subject) {
        this.#dropResultNotice(subject)
        // What offers to carry the message stays where it is: said again later, it would be without it.
        this.#noticeWatches.delete(subject)
      }
      if (onRefusal) onRefusal(message, copy)
      else if (copy) this.resultNotice('error', message, { label: 'Continue in a copy', run: copy }, undefined, subject)
      else this.#sayRefusedIn(key, message)
      return false
    } finally {
      if (mine) this.#sending.delete(key)
      if (start) this.endStart(start, sent)
    }
  }

  /** Messages on their way to a conversation that is there already: shown only where its agent has something to end first. */
  readonly #sending = new Map<SessionKey, FirstSend & { readonly after: ReadonlySet<string> }>()

  #endsEarlier(key: SessionKey, sessions = this.#snapshot.sessions): boolean {
    const status = sessions.get(key)?.status
    return status?.type === 'idle' && status.endingEarlier === true
  }

  #dropWaitingSend(key: SessionKey): void {
    if (!this.#snapshot.waitingSends.has(key)) return
    const waitingSends = new Map(this.#snapshot.waitingSends)
    waitingSends.delete(key)
    this.#patch({ waitingSends })
  }

  /** `rev` is the message as the person saw it (`QueuedMessage.rev`): one changed since stays, and it says so. */
  async unqueue(id: string, key = this.#snapshot.activeSessionKey, rev?: number): Promise<void> {
    if (!key) return
    try {
      await this.#withTranscriptOwner(key, () => this.transport.request('turn/queue/cancel', { ...address(key), id, ...(rev === undefined ? {} : { rev }) }))
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /** Replaces one queued message in place; the caller decides how to recover a refusal. */
  async updateQueued(id: string, input: readonly UserContent[], key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    await this.#withTranscriptOwner(key, () => this.transport.request('turn/queue/update', { ...address(key), id, input }))
  }

  async moveQueued(id: string, to: number, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.#withTranscriptOwner(key, () => this.transport.request('turn/queue/move', { ...address(key), id, to }))
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /**
   * Sends one waiting message now. Mid-turn the host adds it to the running
   * turn where the runtime can take that, and otherwise stops the turn for it.
   * `rev` as for `unqueue`: one changed since waits on.
   */
  async sendQueuedNow(id: string, key = this.#snapshot.activeSessionKey, rev?: number): Promise<void> {
    if (!key) return
    try {
      await this.#withTranscriptOwner(key, () => this.transport.request('turn/queue/now', { ...address(key), id, ...(rev === undefined ? {} : { rev }) }))
      sayOwnMessage([key])
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /** Sends the head of the queue now — how a paused queue is restarted. */
  async flushQueue(key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.#withTranscriptOwner(key, () => this.transport.request('turn/queue/flush', address(key)))
      sayOwnMessage([key])
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  async clearQueue(key = this.#snapshot.activeSessionKey, onlyUnconfirmed = false): Promise<void> {
    if (!key) return
    try {
      await this.#withTranscriptOwner(key, () => this.transport.request('turn/queue/clear', { ...address(key), ...(onlyUnconfirmed ? { onlyUnconfirmed } : {}) }))
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /**
   * Reads the agent's background tasks for one conversation.
   *
   * Called when a conversation is opened, because the list arrives unasked
   * only when it *changes* — a job that has been running since before this
   * window opened would otherwise be invisible until it ended.
   */
  async refreshTasks(key = this.#snapshot.activeSessionKey): Promise<'loaded' | 'unsupported' | 'failed'> {
    if (!key) return 'unsupported'
    const owner = address(key).runtime
    const runtime = this.#snapshot.runtimes.find(entry => entry.id === owner)
    // An agent that keeps no list of its own still has the desk's: the plugin jobs and servers the host runs for it.
    if (!runtime && this.#runtimeAbsent(owner)) return 'unsupported'
    try {
      // As with seat metadata, do not interrupt an already-running restore or
      // start one just to read the task list.
      const restoring = this.#releasedTranscripts.get(key)?.inFlight
      if (restoring) await restoring
      const tasks = await this.transport.request('tasks/list', address(key))
      const next = new Map(this.#snapshot.tasks)
      if (tasks.length === 0) next.delete(key)
      else next.set(key, orderTasks(tasks))
      this.#patch({ tasks: next })
      return 'loaded'
    } catch (error) {
      // Preserve the held list while letting an optional collection distinguish
      // a failed read from an authoritative empty result.
      return isRuntimeNotRegistered(error) ? 'unsupported' : 'failed'
    }
  }

  /** Ends one background task. The row redraws from the event that answers. */
  async stopTask(taskId: string, key = this.#snapshot.activeSessionKey): Promise<void> {
    await this.stopTasks([taskId], key)
  }

  /**
   * Stops several tasks at once — the composer's Stop when only background
   * work is left. Tasks that had already ended say so once between them,
   * not once each, and the list is re-read once.
   */
  async stopTasks(taskIds: readonly string[], key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key || taskIds.length === 0) return
    const results = await Promise.all(taskIds.map(async (taskId) => {
      try {
        const { stopped } = await this.transport.request('tasks/stop', { ...address(key), taskId })
        return stopped
      } catch (error) {
        this.resultNotice('warning', describe(error))
        return true
      }
    }))
    // A task the agent no longer knows about is one that ended on its own
    // between the list being drawn and the button being pressed. Say so,
    // and re-read rather than leaving a row that cannot be stopped again.
    const ended = results.filter((stopped) => !stopped).length
    if (ended > 0) {
      this.resultNotice('info', ended === 1 && taskIds.length === 1 ? 'That task had already finished.' : ended === taskIds.length ? 'Those tasks had already finished.' : 'Some of those tasks had already finished.')
      void this.refreshTasks(key)
    }
  }

  /** Drops the finished rows. Running work is untouched. */
  async clearTasks(key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.transport.request('tasks/clear', address(key))
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  async updateSettings(patch: Partial<SessionSettings>, key = this.#snapshot.activeSessionKey): Promise<void> {
    if (!key) return
    try {
      await this.#withTranscriptOwner(key, () => this.transport.request('session/settings', { ...address(key), patch }))
      const session = this.#snapshot.sessions.get(key)
      if (session?.settings) {
        this.#setSession({ ...session, settings: { ...session.settings, ...patch } })
      }
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  // A response can cross a withdrawal on the wire, after the optimistic
  // removal. Remember only its address, never the person's answer.
  readonly #expiredApprovals = new Set<string>()

  async respondToApproval(key: SessionKey, id: ApprovalId, decision: ApprovalDecision, reason?: string): Promise<ApprovalResponseResult> {
    const pending = this.#snapshot.approvals.find(
      (entry) => entry.key === key && entry.approval.id === id,
    )
    const token = JSON.stringify([key, id])
    const expired = () => {
      this.resultNotice('info', APPROVAL_EXPIRED)
      return { ok: false as const, message: APPROVAL_EXPIRED }
    }
    if (this.#expiredApprovals.has(token)) return expired()
    if (!pending) return { ok: true }
    const { runtime, id: sessionId } = splitSessionKey(key)
    const releaseTranscript = this.retainTranscript(runtime, sessionId)
    const question = pending.approval.type === 'userInput'
    const remove = () => {
      if (this.#snapshot.approvals.includes(pending)) {
        this.#patch({ approvals: this.#snapshot.approvals.filter(entry => entry !== pending) })
      }
    }
    // Keep the form while it submits. A refused answer may leave it pending.
    if (!question) remove()
    try {
      const receipt = await this.transport.request('approval/respond', {
        ...address(key),
        approvalId: id,
        decision,
        ...(reason === undefined ? {} : { reason }),
      })
      if (receipt?.outcome === 'expired') {
        if (!receipt.pending) remove()
        return expired()
      }
      remove()
      if (reason === undefined && this.#expiredApprovals.has(token)) return expired()
      return receipt?.outcome === 'reasonUnsent' ? { ok: true, unsentReason: true } : { ok: true }
    } catch (error) {
      if (this.#expiredApprovals.has(token)) return expired()
      const message = describe(error)
      this.resultNotice('error', message)
      // A newer request may have reused this id while the older one was
      // optimistically absent. Keep that live request in place rather than
      // restoring a duplicate with an older requestedAt.
      if (!question && !this.#snapshot.approvals.some((entry) => entry.key === key && entry.approval.id === id)) {
        this.#patch({ approvals: [...this.#snapshot.approvals, pending] })
      }
      return { ok: false, message }
    } finally {
      releaseTranscript()
    }
  }

  // --------------------------------------------------------------- workspaces

  /** Clear only the draft's place, retaining its text, attachments and hand-off. */
  clearDraftFolder(): void {
    this.#carryDraftToWorkspace(this.#draftForWorkspaceChoice(), null)
    this.#setNoDraftFolder()
  }

  #setNoDraftFolder(): void {
    this.#navigationEpoch += 1
    this.#flowGeneration += 1
    this.#folderCleared = true
    this.#preserveWorkspaceSource()
    this.#patch({ workspace: null, draftPlace: { kind: 'chats' }, worktrees: [] })
    void this.loadDraftOptions()
  }

  #chatsFolderAttempt = 0

  clearChatsFolderProblem(): void {
    this.#chatsFolderAttempt += 1
    if (this.#snapshot.chatsFolderProblem) this.#patch({ chatsFolderProblem: null })
  }

  async setChatsFolder(path: string | null): Promise<boolean> {
    const attempt = ++this.#chatsFolderAttempt
    this.#patch({ chatsFolderProblem: null })
    const generation = this.#chatConnectionGeneration
    try {
      const preferences = await this.transport.request('app/state/set', { patch: { chatsFolder: path } })
      this.#applyChatsPreferences(preferences, generation)
      if (attempt !== this.#chatsFolderAttempt) return false
      this.#patch({ chatsFolderProblem: null })
      return true
    } catch (error) {
      if (attempt === this.#chatsFolderAttempt) this.#patch({ chatsFolderProblem: describe(error) })
      return false
    }
  }

  async loadPreferences(): Promise<void> {
    const generation = this.#chatConnectionGeneration
    try {
      const asked = this.transport.request('app/state/get', {})
      // Said on every connection: another window asks the desk whether this one is there.
      const named = this.#announceWindow().catch(() => {})
      const preferences = await asked
      this.#applyChatsPreferences(preferences, generation)
      const loadedEditor = readEditorState(preferences['editorState'])
      const localEditor = this.#snapshot.editorState.filter(one => this.#editorChanged.has(one.subject) || this.#editorTouched.has(one.subject))
      const editorState = [
        ...localEditor.map(one => this.#editorChanged.has(one.subject) ? one
          : { subject: one.subject, state: loadedEditor.find(saved => saved.subject === one.subject)?.state ?? one.state }),
        ...loadedEditor.filter(one => !this.#editorChanged.has(one.subject) && !this.#editorTouched.has(one.subject)),
      ]
      this.#patch({ editorState, ...(!this.#windowModeChanged
        ? { windowMode: preferences['windowMode'] === 'editor' ? 'editor' : 'conversation' } : {}) })
      // Until this read and merge, local metadata has stayed in memory.
      // Now persist the complete projection, including restored peers.
      this.#editorPreferencesLoaded = true
      if (localEditor.length) void this.#writePreference({ editorState: persistEditorState(editorState) }, 'The open files')
      this.#infoPreferencesLoaded = true
      this.#pendingInfo.unshift(...readRuntimeNotices(preferences['runtimeNotices']).reverse().map(entry => ({ runtime: entry.runtime, event: entry.event })))
      // The runtime the user last selected comes back, provided it still
      // exists — a registry edit must not strand the shell on a ghost.
      const savedRuntime = preferences['activeRuntime']
      const restored = this.#snapshot.runtimes.find((runtime) => runtime.id === savedRuntime)
      // A runtime the person picked before is theirs: the first-launch pick never moves it.
      if (restored) this.#runtimePicked = true
      if (restored && (restored.id !== this.#snapshot.activeRuntime || restored.id !== this.#snapshot.defaultRuntime)) {
        this.#patch({ activeRuntime: restored.id, defaultRuntime: restored.id })
      }
      // With nothing saved, the agent the desk started on is the default until someone picks one.
      if (restored) this.#patch({ defaultRuntime: restored.id })
      else if (this.#snapshot.defaultRuntime == null && this.#snapshot.activeRuntime) this.#patch({ defaultRuntime: this.#snapshot.activeRuntime })
      const layouts = preferences['layouts']
      this.#layouts =
        typeof layouts === 'object' && layouts !== null && !Array.isArray(layouts)
          ? (layouts as Record<string, Workbench>)
          : {}
      this.#discardUnsavedStartupChat()
      if (this.#snapshot.workspace) this.#restoreLayout(this.#snapshot.workspace.path)
      this.#tidyLayouts()
      const savedOptions = preferences['draftDefaultOptions']
      if (typeof savedOptions === 'object' && savedOptions !== null && !Array.isArray(savedOptions)) {
        for (const [runtime, options] of Object.entries(savedOptions)) {
          if (!Array.isArray(options)) continue
          this.#draftOptionsByRuntime[runtime] = options.filter((one): one is ConfigOption => one
            && typeof one.id === 'string' && typeof one.label === 'string'
            && (one.category === undefined || typeof one.category === 'string')
            && (one.type === 'boolean' ? typeof one.currentValue === 'boolean'
              : one.type === 'select' && typeof one.currentValue === 'string' && Array.isArray(one.choices)
                && one.choices.every((choice: { value?: unknown; label?: unknown }) => choice && typeof choice.value === 'string' && typeof choice.label === 'string')))
        }
      }
      const staleSaved = preferences['staleDraftDefaults']
      if (typeof staleSaved === 'object' && staleSaved !== null && !Array.isArray(staleSaved)) {
        const staleDraftDefaults: Record<string, StaleDefault[]> = {}
        for (const [runtime, entries] of Object.entries(staleSaved)) {
          if (!Array.isArray(entries)) continue
          staleDraftDefaults[runtime] = entries.filter((one): one is StaleDefault =>
            one && typeof one.id === 'string' && typeof one.label === 'string'
            && typeof one.valueLabel === 'string' && typeof one.reason === 'string'
            && (typeof one.value === 'string' || typeof one.value === 'boolean')
            && (one.category === undefined || typeof one.category === 'string'))
        }
        this.#patch({ staleDraftDefaults })
      }
      const drafts = preferences['draftValues']
      if (typeof drafts === 'object' && drafts !== null && !Array.isArray(drafts)) {
        this.#draftsByRuntime = drafts as Record<string, Readonly<Record<string, OptionValue>>>
        const mine = this.#snapshot.activeRuntime
          ? this.#draftsByRuntime[this.#snapshot.activeRuntime]
          : undefined
        // Not asked here: that would start an idle agent at launch. The refresh that follows reads a running one.
        if (mine && Object.keys(mine).length > 0) this.#patch({ draftValues: mine })
      }
      const byModel = preferences['draftModelValues']
      if (typeof byModel === 'object' && byModel !== null && !Array.isArray(byModel)) this.#draftsByModel = byModel as ModelDrafts
      // The host's numbered list, read on every connect; a bare list only
      // from a host that sends none, and only until the host says more. A read
      // begun before a reconnect answers for the old host and is not taken.
      const allowFolders = preferences[HOST_APPROVALS_FOLDERS_PREFERENCE]
      const current = generation === this.#chatConnectionGeneration
      if (current && !this.#applyApprovals(preferences[HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE]) &&
        !Object.hasOwn(preferences, HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE) && Array.isArray(allowFolders) && this.#approvalsSeen === null) {
        this.#approvalsRead = new Set(allowFolders.filter((path): path is string => typeof path === 'string'))
        this.#showApprovals()
      }
      if ('carriedLevels' in preferences) this.#patch({ carriedLevels: readCarriedLevels(preferences['carriedLevels']) })
      if ('lastModels' in preferences) this.#patch({ lastModels: readLastModels(preferences['lastModels']) })
      const localFolders = preferences['localDraftFolders']
      if (Array.isArray(localFolders)) {
        this.#localDraftFolders = new Set(localFolders.filter((path): path is string => typeof path === 'string'))
        const open = this.#snapshot.workspace
        if (open && this.#snapshot.draftPlace === null && !this.#snapshot.draftHandoff?.cwd) this.#patch({ draftPlace: this.#rememberedPlace(open) })
      }
      // Only once it is settled which name is this window's is it known which records are.
      if ('draftWorktrees' in preferences) void named.then(() => this.#adoptDraftTrees(preferences['draftWorktrees']))
      const workedModels = preferences['completedModels']
      if (typeof workedModels === 'object' && workedModels !== null && !Array.isArray(workedModels)) {
        this.#completedModels = Object.fromEntries(Object.entries(workedModels).flatMap(([runtime, ids]) =>
          Array.isArray(ids) ? [[runtime, ids.filter((id): id is string => typeof id === 'string')]] : []))
      }
      const rawHidden = preferences['hiddenModels']
      if (typeof rawHidden === 'object' && rawHidden !== null && !Array.isArray(rawHidden)) {
        const hiddenModels: Record<string, readonly string[]> = {}
        for (const [runtime, ids] of Object.entries(rawHidden as Record<string, unknown>)) {
          if (Array.isArray(ids)) hiddenModels[runtime] = ids.filter((id): id is string => typeof id === 'string')
        }
        this.#patch({ hiddenModels })
      }
      const rawAccounts = preferences['accountPrefs']
      const accountPrefs: AccountPrefsMap =
        rawAccounts && typeof rawAccounts === 'object' && !Array.isArray(rawAccounts)
          ? (rawAccounts as AccountPrefsMap)
          : {}
      const rawList = preferences['listPrefs'] as Partial<AppSnapshot['listPrefs']> | undefined
      const pinsRevision = this.#sessionPinsRevision
      const hostPins = await this.transport.request('session/pins', {}).then(pins => pinsFromHost(pins) ?? this.#snapshot.listPrefs.pinnedSessions, () => this.#snapshot.listPrefs.pinnedSessions)
      const listPrefs: AppSnapshot['listPrefs'] = {
        // Compact unless the user has said otherwise: one line per
        // conversation is what both Codex and Claude Code open with.
        density: rawList?.densityPicked && rawList.density === 'comfortable' ? 'comfortable' : 'compact',
        ...(rawList?.densityPicked ? { densityPicked: true } : {}),
        // A filter naming a runtime that no longer exists would show an
        // empty list that looks like data loss; drop it instead.
        agent:
          rawList?.agent && this.#snapshot.runtimes.some((entry) => entry.id === rawList.agent)
            ? rawList.agent
            : null,
        sort: rawList?.sort === 'name' ? 'name' : 'recency',
        pinned: Array.isArray(rawList?.pinned)
          ? rawList.pinned.filter((entry): entry is string => typeof entry === 'string')
          : [],
        pinnedSessions: this.#sessionPinsRevision === pinsRevision ? hostPins : this.#snapshot.listPrefs.pinnedSessions,
        gitColumns: readColumnWidths(rawList?.gitColumns),
        collapsed: Array.isArray(rawList?.collapsed)
          ? rawList.collapsed.filter((entry): entry is string => typeof entry === 'string')
          : [],
        panelsCollapsed: Array.isArray(rawList?.panelsCollapsed)
          ? rawList.panelsCollapsed.filter((entry): entry is string => typeof entry === 'string')
          : [],
        panelsExpanded: Array.isArray(rawList?.panelsExpanded)
          ? rawList.panelsExpanded.filter((entry): entry is string => typeof entry === 'string')
          : [],
        expandedProjects: Array.isArray(rawList?.expandedProjects)
          ? rawList.expandedProjects.filter((entry): entry is string => typeof entry === 'string')
          : [],
        othersOpen: rawList?.othersOpen === true,
        forgottenFolders: Array.isArray(rawList?.forgottenFolders)
          ? rawList.forgottenFolders.filter((entry): entry is string => typeof entry === 'string')
          : [],
      }
      const rawPlanEdits = preferences['planEdits']
      const planEdits: Record<string, readonly PlanEdit[]> = {}
      if (rawPlanEdits && typeof rawPlanEdits === 'object' && !Array.isArray(rawPlanEdits)) {
        for (const [key, value] of Object.entries(rawPlanEdits as Record<string, unknown>)) {
          if (!Array.isArray(value)) continue
          const edits = value.filter(
            (entry): entry is PlanEdit =>
              typeof entry === 'object' &&
              entry !== null &&
              typeof (entry as PlanEdit).from === 'string' &&
              typeof (entry as PlanEdit).to === 'string',
          )
          if (edits.length > 0) planEdits[key] = edits
        }
      }
      const rawOff = preferences['usageOff']
      const usageOff = Array.isArray(rawOff)
        ? rawOff.filter((entry): entry is RuntimeId => typeof entry === 'string')
        : []
      const noticePolicy = readNoticePolicy(preferences['noticePolicy'])
      const inbox = readInbox(preferences['inbox'])
      const editorPrefs = readEditorPrefs(preferences['editorPrefs'])
      const rawBrowser = preferences['browserPrefs'] as Partial<AppSnapshot['browserPrefs']> | undefined
      const browserPrefs: AppSnapshot['browserPrefs'] = {
        persistSession: rawBrowser?.persistSession !== false,
        linksInPane: rawBrowser?.linksInPane !== false,
        placement:
          rawBrowser?.placement === 'window' || rawBrowser?.placement === 'system'
            ? rawBrowser.placement
            : 'pane',
        externalBinary: typeof rawBrowser?.externalBinary === 'string' ? rawBrowser.externalBinary : '',
        keepExternalProfile: rawBrowser?.keepExternalProfile !== false,
      }
      const profile = readProfile(preferences['profile'])
      const appIcon = readAppIcon(preferences)
      this.#appIconExplicit = Object.hasOwn(preferences, 'appIcon')
      const spendChartMode = preferences['spendChartMode'] === 'line' ? 'line' : 'bars'
      this.#patch({
        accountPrefs,
        accountPools: readAccountPools(preferences['accountPools']),
        carryOnPolicy: carryOnPolicyOf(preferences),
        hideAccountAddresses: preferences['hideAccountAddresses'] === true,
        profile,
        appIcon,
        customPresets: readCustomPresets(preferences['customPresets']),
        hiddenApps: readHiddenApps(preferences['hiddenApps']),
        planEdits,
        listPrefs,
        teamsPrefs: readTeamsPrefs(preferences['teamsPrefs']),
        editorPrefs,
        diffPrefs: readDiffPrefs(preferences['diffPrefs']),
        browserPrefs,
        spendChartMode,
        usageOff,
        noticePolicy,
        inbox,
        systemNotifications: readSystemNotifications(preferences['systemNotifications']),
        keepAgentsRunning: preferences[KEEP_AGENTS_RUNNING_PREFERENCE] === true,
        preferencesLoaded: true,
        ...(preferences['theme'] === 'light' ||
        preferences['theme'] === 'dark' ||
        preferences['theme'] === 'system'
          ? { theme: preferences['theme'] }
          : {}),
        ...(preferences['palette'] === 'harnessdesk' ||
        preferences['palette'] === 'editorial' ||
        preferences['palette'] === 'shadcn'
          ? { palette: preferences['palette'] }
          : {}),
        ...(preferences['accent'] === 'default' ||
        preferences['accent'] === 'violet' ||
        preferences['accent'] === 'green' ||
        preferences['accent'] === 'rose' ||
        preferences['accent'] === 'orange' ||
        preferences['accent'] === 'mono'
          ? { accent: preferences['accent'] }
          : {}),
        ...(preferences['corners'] === 'default' ||
        preferences['corners'] === 'square' ||
        preferences['corners'] === 'round'
          ? { corners: preferences['corners'] }
          : {}),
        ...(preferences['faces'] === 'square' || preferences['faces'] === 'round'
          ? { faces: preferences['faces'] }
          : {}),
        ...(preferences['look'] === 'desk' || preferences['look'] === 'studio'
          ? { look: preferences['look'] }
          : {}),
        ...(preferences['surface'] === 'cards' || preferences['surface'] === 'sheet'
          ? { surface: preferences['surface'] }
          : {}),
        ...(preferences['typography'] === 'system' || preferences['typography'] === 'default'
          ? { typography: preferences['typography'] }
          : {}),
        // A size chosen with ⌘= / ⌘- before preferences arrived is the newer answer.
        ...(!this.#textSizeChosen && isTextSize(preferences['textSize']) ? { textSize: preferences['textSize'] } : {}),
      })
      cacheTextSize(this.#snapshot.textSize)
      // Usage may have arrived first; the saved rule applies to it now.
      this.#startOnReadyRuntime()
      setDockIcon(isAvatarId(appIcon) ? appIcon : null)
    } catch {
      // Preferences are a convenience; their absence must not block startup —
      // including for the banners that wait on them, which would otherwise be
      // held off the screen for the life of a host that cannot answer.
      this.#patch({ preferencesLoaded: true })
    }
    this.#drainPendingPersonNotices()
    const pendingWork = this.#pendingInboxWork
    this.#pendingInboxWork = []
    for (const work of pendingWork) work()
    void this.#rewordKeptCarryOn()
    const info = this.#pendingInfo
    this.#pendingInfo = []
    for (const pending of info) this.#keepInfo(pending.event, pending.runtime)
  }

  /**
   * A message an Agent sent while preferences were still loading waited here
   * rather than being applied against the guesses the snapshot starts with —
   * the empty inbox and the unmuted policy a fresh store carries before its
   * first read comes back. Replaying each one now, once the real policy and
   * the real inbox are in the snapshot, is what keeps a notice that arrives
   * in that window from overwriting a saved inbox with itself alone, and
   * from reaching a composer or a card whose kind the person had muted.
   */
  #drainPendingPersonNotices(): void {
    const pending = this.#pendingPersonNotices
    if (pending.length === 0) return
    this.#pendingPersonNotices = []
    for (const notice of pending) this.#personNotice(notice)
  }

  async saveCustomPresets(presets: readonly AgentPreset[]): Promise<void> {
    this.#patch({ customPresets: presets })
    try {
      await this.transport.request('app/state/set', { patch: { customPresets: presets } })
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  readonly #workspaceGitReads = new Map<string, { next?: Promise<boolean> }>()
  #noticedMissingGit = false

  /** Refresh a menu's checkout without opening it or reordering recent folders. */
  refreshWorkspaceGit(root: string): Promise<boolean> {
    if (requiresWorkspaceOpen(this.#snapshot, root)) return Promise.resolve(false)
    const folder = projectActionFolder(this.#snapshot, root)
    const target = folder?.path ?? root
    const previous = this.#workspaceGitReads.get(target)
    const read: { next?: Promise<boolean> } = {}
    this.#workspaceGitReads.set(target, read)
    const pending = (async (): Promise<boolean> => {
      try {
        let missingGit = false
        const status = await this.transport.request('git/status', { root: target, ...(folder ? { expectedFolder: folder } : {}) }).catch(error => {
          if (!isGitNotInstalled(error)) throw error
          missingGit = true
          return null
        })
        // Older callers follow the newer result, even if it already finished
        // and left the map. A superseded read is not a failed first send.
        if (read.next) return read.next
        if (requiresWorkspaceOpen(this.#snapshot, root)) return false
        const current = this.#snapshot.workspace
        if (folder && current?.realPath === target && !sameWorkspaceFolderIdentity(current.folderIdentity, folder.identity)) return false
        const git = status ? { branch: status.branch, sha: status.headSha } : null
        const update = (entry: WorkspaceEntry): WorkspaceEntry =>
          (folder ? entry.realPath === target && sameWorkspaceFolderIdentity(entry.folderIdentity, folder.identity) : entry.path === root) ? { ...entry, git } : entry
        const facts = new Map(this.#snapshot.workspaceGitFacts).set(target, git)
        if (folder && workspaceFolderAt(this.#snapshot.workspace, root)?.path === target) facts.set(root, git)
        this.#patch({
          workspace: this.#snapshot.workspace ? update(this.#snapshot.workspace) : null,
          workspaces: this.#snapshot.workspaces.map(update),
          workspaceGitFacts: facts,
        })
        if (missingGit && current?.path === root && !this.#noticedMissingGit) {
          this.#noticedMissingGit = true
          this.resultNotice('info', 'Git is not installed, so conversations here run in the folder itself.')
        }
        return true
      } catch { return read.next ?? false /* Keep established facts when the latest read fails. */ }
      finally {
        if (this.#workspaceGitReads.get(target) === read) this.#workspaceGitReads.delete(target)
      }
    })()
    if (previous) previous.next = pending
    return pending
  }

  #folderCleared = false
  #recentRead = 0
  #layoutsTidied = false
  #workspacesRead = false

  /**
   * Once a start, when both lists are here: a layout is kept for a folder that is
   * still listed. Each conversation's own worktree saves one, and nothing took it
   * away with the worktree, so the file every pane change writes only grew.
   */
  #tidyLayouts(): void {
    if (this.#layoutsTidied || !this.#layouts || !this.#workspacesRead) return
    this.#layoutsTidied = true
    const listed = new Set(this.#snapshot.workspaces.map(one => one.path)).add(this.#snapshot.workspace?.path ?? '')
    const kept = Object.entries(this.#layouts).filter(([path]) => listed.has(path))
    if (kept.length !== Object.keys(this.#layouts).length) {
      this.#layouts = Object.fromEntries(kept)
      this.#persistLayouts()
    }
    void this.#closeArchivedBrowsers()
  }

  /**
   * The browsers of conversations that were archived with nothing here to see it:
   * on the phone, in the agent's own window, or by a version that left them open.
   * Their conversation is in no list, so nobody could find the page to close it.
   */
  async #closeArchivedBrowsers(): Promise<void> {
    const looking = new Set<SessionKey>()
    for (const workbench of [this.#snapshot.workbench, ...Object.values(this.#layouts ?? {}).map(raw => readWorkbench(raw))]) {
      for (const { mounted: { view } } of workbench ? mountedViewsIn(workbench) : []) {
        const owner = view.kind === 'browser' && view.profile ? browserProfileSession(view.profile) : null
        if (owner) looking.add(sessionKey(owner.runtime, owner.sessionId))
      }
    }
    let cursor: string | undefined
    try {
      while (looking.size) {
        const page = await this.transport.request('session/index', { archived: 'only', pageSize: 500, ...(cursor ? { cursor } : {}) })
        for (const row of page.data) {
          const key = sessionKey(row.runtime, row.id)
          if (looking.delete(key)) this.#closeSessionBrowser(key)
        }
        if (!page.nextCursor || page.nextCursor === cursor) return
        cursor = page.nextCursor
      }
    } catch { /* The next start asks again. */ }
  }
  #startupWorkspace: { path: string; navigation: number } | null = null

  #discardUnsavedStartupChat(): void {
    const automatic = this.#startupWorkspace
    const workspace = this.#snapshot.workspace
    if (automatic?.navigation === this.#navigationEpoch && workspace?.path === automatic.path
      && isChatFolder(workspace.path, this.#snapshot.chatsFolderRoots) && !readWorkbench(this.#layouts?.[workspace.path])) {
      this.#patch({ workspace: null, worktrees: [] })
    }
    this.#startupWorkspace = null
  }

  async loadWorkspaces(): Promise<void> {
    const read = ++this.#recentRead
    try {
      let folder = workspaceFolderAt(this.#snapshot.workspace)
      const [workspaces, initialAvailability] = await Promise.all([
        this.transport.request('workspace/recent', {}),
        folder ? this.transport.request('workspace/verifyFolder', { folder }).catch(() => null) : null,
      ])
      if (read !== this.#recentRead) return
      const current = this.#snapshot.workspace
      // The list carries fresh git facts for the folder at its head; the
      // open workspace takes them, or a branch switch would never show.
      const recent = workspaces[0]
      const fallback = !this.#folderCleared && recent && !recent.requiresOpen && (!isChatFolder(recent.path, this.#snapshot.chatsFolderRoots)
        || readWorkbench(this.#layouts?.[recent.path])) ? recent : null
      const workspace = recentWorkspace(current, workspaces) ?? fallback
      let available = initialAvailability
      if (!current && workspace && !folder) {
        // Only a fresh measurement can say whether the remembered identity is still here.
        folder = workspaceFolderAt(workspace)
        if (folder?.identity) {
          // Recents is ready even if navigation overtakes the slower folder check.
          this.#patch({ workspaces })
          const navigation = this.#navigationEpoch
          available = await this.transport.request('workspace/verifyFolder', { folder }).catch(() => null)
          if (read !== this.#recentRead || navigation !== this.#navigationEpoch || this.#snapshot.workspace !== current) return
        }
      }
      if (!current && workspace) this.#startupWorkspace = { path: workspace.path, navigation: this.#navigationEpoch }
      const changed = workspace?.path !== this.#snapshot.workspace?.path
      const checked = folder && workspace?.realPath === folder.path && sameWorkspaceFolderIdentity(workspace.folderIdentity, folder.identity) ? folder : undefined
      const unavailableWorkspaceFolder = checked && available === false ? checked.path
        : checked && available === null ? this.#snapshot.unavailableWorkspaceFolder : null
      const measured = checked?.identity && typeof available === 'boolean'
        ? measureSessionFolders(this.#snapshot, [{ cwd: checked.path, folderBinding: checked, folderGone: !available }], { verified: true })
        : {}
      this.#patch({ workspaces, workspace, unavailableWorkspaceFolder, ...measured })
      // Preferences and workspaces load in parallel at startup; whichever
      // lands second restores the layout, so neither can miss the other.
      if (changed && this.#layouts) {
        if (current?.realPath && workspace?.path === current.realPath) this.#keepWorkbench(this.#snapshot.workbench)
        else this.#restoreLayout(workspace?.path ?? null)
      }
      this.#workspacesRead = true
      this.#tidyLayouts()
      void this.loadWorktrees()
    } catch (error) {
      if (read === this.#recentRead) this.infoNotice('warning', describe(error))
    }
  }

  // -------------------------------------------------------------- branches

  async listBranches(root: string, expectedFolder?: WorkspaceFolderBinding, options: { readonly withBase?: boolean; /** Let a failed read reject instead of answering an empty list. */ readonly strict?: boolean } = {}): Promise<readonly { name: string; current: boolean; committedAt: number; aheadOfBase?: number | null }[]> {
    if (requiresWorkspaceOpen(this.#snapshot, root)) return []
    try {
      return await this.transport.request('git/branches', { root: expectedFolder?.path ?? root, ...(expectedFolder ? { expectedFolder } : {}), ...(options.withBase ? { withBase: true } : {}) })
    } catch (error) {
      if (options.strict) throw error
      this.infoNotice('error', describe(error))
      return []
    }
  }

  /**
   * Checks a branch out in a folder. The host refuses on a dirty tree and
   * says so; nothing is stashed on the user's behalf.
   */
  async checkoutBranch(root: string, branch: string, options: { readonly create?: boolean; /** Asks where the press was, instead of the notice, about commits it would leave on no branch. */ readonly onLeft?: (left: CommitsLeft, said: string) => void } = {}): Promise<boolean> {
    try {
      await this.transport.request('git/checkout', { root, branch, ...(options.create ? { create: true } : {}) })
      this.resultNotice('info', options.create ? `Created and switched to ${branch}.` : `Switched to ${branch}.`)
      await this.loadWorkspaces()
      return true
    } catch (error) {
      const left = options.onLeft ? commitsLeft(error) : null
      if (left) {
        options.onLeft?.(left, describe(error))
        return false
      }
      this.resultNotice('error', describe(error))
      return false
    }
  }

  /**
   * Switches workspace. The panes belong to a workspace, so the previous
   * layout is put away and this one's comes back.
   */
  async openWorkspace(path: string, { preserveDraft = false, keepPage, ...bound }: { readonly preserveDraft?: boolean; readonly keepPage?: PageDestination } & ProjectOpening = {}): Promise<boolean> {
    if (keepPage && this.#snapshot.workbench.navigation.current !== keepPage) return false
    return await this.#selectWorkspace(path, preserveDraft, bound, undefined, keepPage) !== null
  }

  /**
   * Opens a project on the host again without changing the page, as a terminal's explicit choice does: a form open
   * over another destination (a Flow's start in Flows) keeps what the person typed. The host's own scope goes back to
   * the page's workspace afterwards. The page's own project is opened as `openWorkspace` opens it. With
   * `expectedFolder`, only the folder a person was shown is opened, and not another put in its place since.
   */
  async reopenWorkspaceInPlace(path: string, expectedFolder?: WorkspaceFolderBinding, chosen?: true): Promise<boolean> {
    const press = chosen ? { chosen } : {}
    if (path === this.#snapshot.workspace?.path) return await this.#selectWorkspace(path, false, { expectedFolder, ...press }) !== null
    this.#workspaceOpensPending += 1
    this.#workspaceReconcileNeeded = true
    try {
      await this.transport.request('workspace/open', { path, ...(expectedFolder ? { expectedFolder } : {}), ...press })
      this.#folderOpened(path)
      return true
    } catch (error) {
      this.#sayOpenRefused(error, path)
      return false
    } finally {
      await this.#settleWorkspaceOpen()
    }
  }

  /** A refused open is about the folder that was asked for, not the one the window stands in. */
  #sayOpenRefused(error: unknown, path: string): void {
    const said = describe(error)
    this.resultNotice('error', said, undefined, undefined, folderRefusal(said) ? folderNotice(path) : undefined)
  }

  /** The navigation that installed the workspace, for actions continuing in its panes. */
  #selectWorkspace(path: string, preserveDraft = false, { staysOn, ...bound }: ProjectOpening = {}, contextPicker?: string, keepPage?: PageDestination): Promise<number | null> {
    const draft = preserveDraft ? this.#draftForWorkspaceChoice() : undefined
    const previous = this.#conversationWorkspaceSource?.navigation === this.#navigationEpoch
      ? this.#conversationWorkspaceSource : undefined
    // A folder that was refused left the page in the project before it, so its own saved panes are another conversation's.
    const front = focusedPane(this.#snapshot.layout).view
    const stays = staysOn && path !== this.#snapshot.workspace?.path && front.kind === 'conversation' && front.session === staysOn ? staysOn : undefined
    const navigation = ++this.#navigationEpoch
    return this.#openWorkspace(path, () => navigation === this.#navigationEpoch, stays, previous, undefined, { draft, ...bound, contextPicker, keepPage })
  }

  #draftForWorkspaceChoice(): WorkspaceDraft | undefined {
    const pane = panes(this.#snapshot.layout.root).find(one => one.view.kind === 'conversation' && one.view.session === null)
    return pane ? { pane, handoff: this.#snapshot.draftHandoff, id: draftIdOf(this.#snapshot, pane.id), key: newSessionDraftKey(this.#snapshot) } : undefined
  }

  #carryDraftToWorkspace(draft: WorkspaceDraft | undefined, workspace: WorkspaceEntry | null): void {
    if (!draft || draft.key !== newSessionDraftKey(this.#snapshot) || draft.handoff !== this.#snapshot.draftHandoff) return
    const pane = findPane(this.#snapshot.layout, draft.pane.id)
    if (pane?.view.kind !== 'conversation' || pane.view.session !== null || draft.id !== draftIdOf(this.#snapshot, pane.id)) return
    const to = newSessionDraftKey({ workspace, chatsFolderRoots: this.#snapshot.chatsFolderRoots })
    // The worktree made for these words goes where they go: there it is not the one, and Send sees it off.
    const tree = this.#draftTrees.get(draft.key)
    if (tree && to !== draft.key && this.drafts.live(draft.key)) {
      this.#setDraftTree(draft.key, null)
      this.#keepDraftTree(to, tree)
    }
    this.drafts.moveLive(draft.key, to)
  }

  #workspaceOpensPending = 0
  #workspaceReconcileNeeded = false

  #preserveWorkspaceSource(previous?: { path: string | null; workbench: Workbench }): void {
    if (previous?.path && previous.path === this.#snapshot.workspace?.path) {
      this.#layouts = { ...this.#layouts, [previous.path]: previous.workbench }
      this.#persistLayouts()
    }
    this.#conversationWorkspaceSource = null
  }

  /** All replies must settle before repairing the host's shell/plugin scope. */
  async #settleWorkspaceOpen(): Promise<void> {
    this.#workspaceOpensPending -= 1
    while (this.#workspaceOpensPending === 0 && this.#workspaceReconcileNeeded) {
      this.#workspaceReconcileNeeded = false
      const path = workspaceForActions(this.#snapshot)?.path
      if (!path) return
      this.#workspaceOpensPending += 1
      try {
        // This repairs host state only: the chosen pane and layout stay put.
        const expectedFolder = workspaceFolderAt(this.#snapshot.workspace, path)
        await this.transport.request('workspace/open', { path, ...(expectedFolder ? { expectedFolder, restore: true } : {}) })
      } catch (error) {
        if (workspaceForActions(this.#snapshot)?.path === path) this.#sayOpenRefused(error, path)
      } finally {
        this.#workspaceOpensPending -= 1
        if (workspaceForActions(this.#snapshot)?.path !== path) this.#workspaceReconcileNeeded = true
      }
    }
  }

  /** Apply the folder and requested conversation together, before restoring anything else. */
  async #openWorkspace(path: string, current: () => boolean, conversation?: SessionKey, previous?: { path: string | null; workbench: Workbench }, onError?: (error: unknown) => void, { preserveLayout = false, draft, expectedFolder, listed, chosen, atWork, added, contextPicker, keepPage }: ProjectOpening & { readonly preserveLayout?: boolean; readonly draft?: WorkspaceDraft; readonly contextPicker?: string; readonly keepPage?: PageDestination } = {}): Promise<number | null> {
    // Overlapping host mutations can finish in either order, even when their
    // renderer replies are discarded. Reassert the final choice once quiet.
    if (this.#workspaceOpensPending > 0) this.#workspaceReconcileNeeded = true
    this.#workspaceOpensPending += 1
    try {
      const workspace = await this.transport.request('workspace/open', { path, ...(expectedFolder ? { expectedFolder } : {}), ...(listed ? { listed } : {}), ...(chosen ? { chosen } : {}), ...(added ? { added } : {}) })
      if (workspace) this.#folderOpened(path, workspace.path, workspace.realPath)
      if (!current()) {
        this.#workspaceReconcileNeeded = true
        return null
      }
      if (!workspace) return null
      const verified = workspaceFolderAt(workspace)
      if (verified?.identity) {
        const changes = measureSessionFolders(this.#snapshot, [{ cwd: workspace.path, folderBinding: verified, folderGone: false }], { verified: true })
        if (changes.foldersGone || changes.boundFolderStates) this.#patch(changes)
      }
      const sameRoster = sameAgentsWorkspace(workspace, this.#snapshot.workspace)
      this.#flowGeneration += 1
      this.#folderCleared = false
      // An explicit folder open can abandon the loading conversation too.
      // Put back the source before changing the workspace in either path.
      this.#preserveWorkspaceSource(previous)
      if (conversation) {
        // The loading composer is selected immediately, but belongs to the
        // destination folder. Keep the source folder's saved work unchanged.
        this.#restoreLayout(workspace.path, { workspace, conversation })
      }
      else if (contextPicker) {
        this.#carryDraftToWorkspace(draft, workspace)
        if (!this.#parkedHandoff) this.#returnToDefault()
        this.#restoreLayout(workspace.path, { workspace, contextPicker }, draft)
        window.dispatchEvent(new CustomEvent('harnessdesk:compose', { detail: '' }))
      }
      else {
        // A promoted draft adopts its panes only when the destination has no
        // layout. Move its resources out of the source's saved layout then;
        // tools belonging to other conversations still belong to that folder.
        const saved = preserveLayout && Boolean(this.#layouts?.[workspace.path])
        const source = this.#snapshot.workspace?.path
        const subject = fixedSubject(this.#snapshot.workbench.main)
        if (preserveLayout && !saved && source && source !== workspace.path && subject?.startsWith('draft:')) {
          let retained = this.#layouts?.[source] ?? this.#snapshot.workbench
          const moved = new Set(Object.entries(this.#snapshot.workbench.toolOwners)
            .filter(([, owner]) => owner === subject).map(([id]) => id))
          for (const id of moved) retained = removeAtIn(retained, id)
          retained = forgetFrameSubject(retained, subject)
          retained = { ...retained, toolOwners: Object.fromEntries(Object.entries(retained.toolOwners).filter(([id]) => !moved.has(id))) }
          this.#layouts = { ...this.#layouts, [source]: retained }
          this.#persistLayouts()
          // The destination receives only the draft's resources. Other
          // subjects keep their panes and live terminal processes at source.
          let adopted = this.#snapshot.workbench
          for (const { mounted } of mountedViewsIn(adopted)) {
            if (!moved.has(mounted.id)) adopted = removeAtIn(adopted, mounted.id)
          }
          adopted = { ...adopted,
            toolOwners: Object.fromEntries(Object.entries(adopted.toolOwners).filter(([id]) => moved.has(id))),
            frameTools: Object.fromEntries(Object.entries(adopted.frameTools).filter(([owner]) => owner === subject)),
            frameSubjects: Object.fromEntries(Object.entries(adopted.frameSubjects).filter(([owner]) => owner === subject)),
          }
          this.#patch({ workbench: adopted, layout: adopted.main })
        }
        this.#carryDraftToWorkspace(draft, workspace)
        this.#patch({ workspace })
        // A destination with saved panes gets them back, with the draft in main.
        if ((!preserveLayout || saved) && (this.#layouts || draft || keepPage || atWork)) this.#restoreLayout(workspace.path, undefined, saved ? draft ?? this.#draftForWorkspaceChoice() : draft, atWork ? 'work' : keepPage)
      }
      const selected = this.#navigationEpoch
      await this.loadWorkspaces()
      if (selected === this.#navigationEpoch) {
        void this.loadDraftOptions()
        if (sameRoster && this.#agentsRequested) void this.loadAgents()
      }
      return selected
    } catch (error) {
      if (current()) {
        if (onError) onError(error)
        else this.#sayOpenRefused(error, path)
      } else this.#workspaceReconcileNeeded = true
      return null
    } finally {
      await this.#settleWorkspaceOpen()
    }
  }

  /**
   * Asks the app shell to open the folder browser.
   *
   * The store cannot mount a dialog, so this is an event the App listens for —
   * which keeps commands able to trigger UI without the store importing React.
   */
  /**
   * Renders another session as context.
   *
   * Reads the transcript rather than the summary line, because "what did we
   * decide over there" needs the decision, not the title. Trimmed hard: this is
   * background for a new question, not a replay.
   */
  async summariseSession(id: string, runtime: RuntimeId): Promise<string | null> {
    // Required for the same reason `openSession`'s is: summarising the wrong
    // agent's session of the same id would put another conversation's
    // decisions into this one's prompt, and nothing on screen would say so.
    try {
      const session = await this.#readOwnedTranscript(runtime, id as SessionId)
      const lines: string[] = []
      for (const turn of session.turns) {
        for (const item of turn.items) {
          if (item.type === 'userMessage') {
            const text = typedUserText(item.content)
            if (text.trim()) lines.push(`Asked: ${text.trim().slice(0, 400)}`)
          }
          if (item.type === 'assistantMessage' && item.phase !== 'commentary') {
            if (item.text.trim()) lines.push(`Answered: ${item.text.trim().slice(0, 800)}`)
          }
        }
      }
      if (lines.length === 0) return null
      const label = sessionLabel(session, 'another session')
      return wrapContext(`Session: ${label}`, lines.slice(-8).join('\n\n'))
    } catch (error) {
      this.resultNotice('warning', describe(error))
      return null
    }
  }

  requestFolderPicker(): void {
    window.dispatchEvent(new CustomEvent('harnessdesk:browse-folders'))
  }

  /**
   * The native folder dialog. Resolves true when a folder was opened, false
   * when the user cancelled; rejects when this build has no native dialog,
   * which is the caller's cue to fall back to the in-app picker.
   */
  async pickWorkspace({ preserveDraft = false, keepPage }: { readonly preserveDraft?: boolean; readonly keepPage?: PageDestination } = {}): Promise<boolean> {
    if (keepPage && this.#snapshot.workbench.navigation.current !== keepPage) return false
    const navigation = this.#navigationEpoch
    const draft = preserveDraft ? this.#draftForWorkspaceChoice() : undefined
    if (this.#workspaceOpensPending > 0) this.#workspaceReconcileNeeded = true
    this.#workspaceOpensPending += 1
    try {
      const workspace = await this.transport.request('workspace/pick', {})
      if (!workspace) return false
      if (keepPage && navigation !== this.#navigationEpoch) {
        this.#workspaceReconcileNeeded = true
        return false
      }
      this.#preserveWorkspaceSource(this.#conversationWorkspaceSource?.navigation === this.#navigationEpoch
        ? this.#conversationWorkspaceSource : undefined)
      this.#navigationEpoch += 1
      this.#carryDraftToWorkspace(draft, workspace)
      this.#patch({ workspace })
      if (this.#layouts || draft || keepPage) this.#restoreLayout(workspace.path, undefined, draft, keepPage)
      await this.loadWorkspaces()
      return true
    } finally {
      await this.#settleWorkspaceOpen()
    }
  }

  // ---------------------------------------------------------------- view-only

  /** Clicking the open tab closes the panel; clicking another switches to it. */
  /**
   * The control every "show me the changes" button presses.
   *
   * It still reads as a tab because that is what it looks like, but what it
   * does now is dock a view: the inspector goes to whichever area it is already
   * in, or to the right panel if it is nowhere. Pressing the one already on
   * screen puts its panel away, which is the toggle every one of these call
   * sites has always meant.
   */
  setDetailsTab(tab: AppSnapshot['detailsTab']): void {
    if (tab === null) {
      const subject = this.workSubject()
      if (subject && this.#snapshot.workbench.frameTools[subject]?.open) this.toggleWorkPanel()
      return
    }
    const next = admitFixedTool(this.#snapshot.workbench, { kind: tab }, true)
    if (next) this.#setWorkbench(next)
  }

  /**
   * Hide one turn's files card for this app run. This stays in memory: the
   * renderer's origin is ephemeral and a closed card is a view choice, not a
   * record.
   */
  closeTurnFiles(key: string, turnId: string): void {
    this.#patch({ closedTurnFiles: withClosedTurnFiles(this.#snapshot.closedTurnFiles, key, turnId) })
  }

  /** Opens a tab without the toggle behaviour, for callers that mean "show me". */
  openDetailsTab(tab: Exclude<AppSnapshot['detailsTab'], null>): void {
    this.showViewIn('right', { kind: tab })
  }

  /**
   * Opens Changes on one folder rather than the focused conversation's —
   * History's repository, which can be another checkout (#2442). Opens,
   * never toggles, and re-points a Changes already on screen.
   */
  openChangesFor(root: string): void {
    this.showViewIn('right', { kind: 'changes', root })
  }

  /**
   * Shows or hides the sidebar, however it is drawn: the column in a wide
   * window, the floating one in a narrow window. One verb, because every
   * caller — the button, ⌘B, the palette — means "the sidebar", not a width.
   */
  toggleSidebar(): void {
    const { workbench, narrowWindow } = this.#snapshot
    /* A panel given the whole window is hiding the sidebar, whatever its own
       state says. Asked for, it comes back and the panel keeps what is left
       — the content-area zoom — rather than the press flipping a flag nobody
       can see, which took two presses to undo. */
    if (workbench.zoom && !areaVisible(workbench, 'sidebar')) {
      this.#setWorkbench(zoomAreaIn(workbench, workbench.zoom.area, 'content'))
      this.#patch(narrowWindow ? { sidebarFloating: true } : { sidebarCollapsed: false })
      return
    }
    if (narrowWindow) this.#patch({ sidebarFloating: !this.#snapshot.sidebarFloating })
    else this.#patch({ sidebarCollapsed: !this.#snapshot.sidebarCollapsed })
  }

  /** Puts a floating sidebar away; nothing when none is open. */
  closeFloatingSidebar(): void {
    if (this.#snapshot.sidebarFloating) this.#patch({ sidebarFloating: false })
  }

  /**
   * The window's width changed. `#patch` derives `narrowWindow` from it and the
   * workbench, and puts a floating sidebar away whenever that line is crossed:
   * narrowing a window is not a request to cover the conversation, and
   * widening one gives back the column as it was left.
   */
  setWindowWidth(width: number): void { this.setWindowSize(width, this.#snapshot.windowHeight) }
  setWindowSize(width: number, height: number): void {
    const { windowWidth, windowHeight, workbench, adjacentSession } = this.#snapshot
    if (width === windowWidth && height === windowHeight) return
    const next = adjacentSession ? workbench : tuckTerminalOnResize(workbench, windowWidth, width)
    this.#patch({ windowWidth: width, windowHeight: height, ...(next !== workbench ? { workbench: next } : {}) })
    if (next !== workbench) this.#keepWorkbench(this.#snapshot.workbench)
  }
  /**
   * The window's width, known before the first frame. Learned after the first
   * paint instead, the window would draw a column and then fold it away in
   * front of the reader. A media query can no longer answer it alone — the
   * line moves with the docks — so the width itself is kept, once per frame.
   *
   * The window's width rather than the workbench's: the workbench is the whole
   * window in every place it is mounted, and `innerWidth` answers before there
   * is a box to measure.
   */
  #watchWindowWidth(): void {
    if (typeof window === 'undefined') return
    const width = window.innerWidth
    const narrowWindow = sidebarCannotHaveColumn(this.#snapshot.workbench, width)
    this.#snapshot = { ...this.#snapshot, windowWidth: width, windowHeight: window.innerHeight, narrowWindow }
    let frame: number | null = null
    window.addEventListener('resize', () => {
      if (frame !== null) return
      frame = window.requestAnimationFrame(() => {
        frame = null
        this.setWindowSize(window.innerWidth, window.innerHeight)
      })
    })
  }

  /**
   * Writes one preference through to the host, and says so when it does not land.
   *
   * Every setting here is applied locally first so the control does not
   * stutter under the hand that moved it — which means the window is briefly
   * showing a value the host has not accepted yet. The host's answer used to
   * be thrown away: a refused write, or a socket that dropped mid-write, left
   * the new value on screen and the old one in the file, and nothing said so
   * until a relaunch quietly put the old value back (#203). A person checking
   * their own name after a restart is the first to find out.
   *
   * One helper for all of them on purpose: handling this in one setter would
   * give the window two behaviours, and the setting that silently failed
   * would be whichever one nobody had got to yet. Answers `true` when the
   * host took it, so a caller with more to do can tell.
   */
  async #writePreference(patch: Record<string, unknown>, what: string, result = true): Promise<boolean> {
    try {
      await this.transport.request('app/state/set', { patch })
      return true
    } catch (error) {
      if (result) this.resultNotice('error', `${what} could not be saved, so the next launch will not have it. ${describe(error)}`)
      return false
    }
  }

  /** What a watched conversation does when its runtime cannot hold the requested ceiling. */
  async loadUnheldCeilings(): Promise<UnheldCeilings> {
    try {
      const preferences = await this.transport.request('app/state/get', {})
      const stored = preferences['unheldCeilings']
      const watched = typeof stored === 'object' && stored !== null
        ? (stored as { watched?: unknown }).watched
        : undefined
      return watched === 'refuse' ? 'refuse' : 'seat'
    } catch {
      return 'seat'
    }
  }

  /** Writes only the watched unheld-ceiling preference; the host merges the patch. */
  async saveUnheldCeilings(watched: UnheldCeilings): Promise<void> {
    await this.#writePreference(
      { unheldCeilings: { watched } },
      'What happens when a ceiling cannot be held',
    )
  }

  setTheme(theme: AppSnapshot['theme']): void {
    this.#patch({ theme })
    void this.#writePreference({ theme }, 'The theme')
  }

  setWindowMode(windowMode: WindowMode): void {
    this.#windowModeChanged = true
    this.#patch({ windowMode })
    void this.#writePreference({ windowMode }, 'The window mode')
  }

  #setEditorConversation(subject: string, state: EditorConversation): void {
    this.#editorChanged.add(subject)
    this.#saveEditorConversation(subject, state)
  }

  #saveEditorConversation(subject: string, state: EditorConversation): void {
    const editorState = updateEditorConversation(this.#snapshot.editorState, subject, state)
    this.#patch({ editorState })
    if (this.#editorPreferencesLoaded) void this.#writePreference({ editorState: persistEditorState(editorState) }, 'The open files')
  }

  touchEditorConversation(subject: string): void {
    // A mount can precede preference hydration. Recency alone must not replace
    // that conversation's saved tabs with an empty initial state.
    this.#editorTouched.add(subject)
    this.#saveEditorConversation(subject, editorConversation(this.#snapshot.editorState, subject))
  }

  openEditorFile(subject: string, path: string, options: OpenEditorTabOptions & { readonly document?: FileDocumentState | null } = {}): boolean {
    const retained = this.#snapshot.editorDocuments.get(subject)?.get(path)
    if (options.document && retained && !sameFileDocument(options.document, retained)) {
      this.notice('warning', 'This file has another unsaved draft in Editor mode. Both drafts are kept; open the editor draft before transferring this one.')
      return false
    }
    let state = editorConversation(this.#snapshot.editorState, subject)
    // A preview with a retained document is never replaced, even if a caller
    // captured the draft before mounting the editor shell.
    if (state.preview && this.#snapshot.editorDocuments.get(subject)?.has(state.preview)) state = keepEditorTab(state, state.preview)
    state = openEditorTab(state, path, options)
    this.#setEditorConversation(subject, state)
    if (options.document) this.setEditorLiveDocument(subject, path, options.document)
    return true
  }

  /** Entries already carry a loaded owner; revealing it must not resume an agent. */
  enterEditorFile(key: SessionKey, path: string, options: OpenEditorTabOptions & { readonly line?: number; readonly document?: FileDocumentState | null } = {}): boolean {
    const session = this.#snapshot.sessions.get(key)
    const absolute = session && filePathInRoot(path, session.cwd)
    if (!session || !absolute) return false
    const subject = `session:${key}`
    if (!this.openEditorFile(subject, absolute, { ...options, keep: true })) return false
    if (options.view) this.setEditorFileView(subject, absolute, options.view)
    if (options.line) {
      const editorLineTargets = new Map(this.#snapshot.editorLineTargets), files = new Map(editorLineTargets.get(subject))
      const previous = files.get(absolute)
      files.set(absolute, { line: options.line, request: (previous?.request ?? 0) + 1 } satisfies EditorLineTarget)
      editorLineTargets.set(subject, files); this.#patch({ editorLineTargets })
    }
    this.#showInPane(key)
    this.setWindowMode('editor')
    return true
  }

  clearEditorLineTarget(subject: string, path: string, request: number): void {
    const held = this.#snapshot.editorLineTargets.get(subject)
    if (held?.get(path)?.request !== request) return
    const editorLineTargets = new Map(this.#snapshot.editorLineTargets), files = new Map(held)
    files.delete(path)
    if (files.size) editorLineTargets.set(subject, files)
    else editorLineTargets.delete(subject)
    this.#patch({ editorLineTargets })
  }

  /**
   * A turn card's Review: the Changes tool beside the conversation, opened on
   * the files that turn edited wherever they are now — the turn's own patch,
   * the commits on the branch, or the uncommitted tree. It never changes the
   * window's mode, so the conversation stays where the person put it (blind
   * test round 3, G4: Review entered Editor mode, which moved the chat to the
   * other side and showed a committed edit as "Changed 0"). `paths` are
   * relative to the repository's top, as git names them; with `committed`
   * they are every file of the turn's commits, and open where those are listed:
   * `commits` finds them once they are merged, too.
   */
  reviewTurnChanges(key: SessionKey, paths: readonly string[], committed = false, commits?: readonly string[]): void {
    this.openDetailsTab('changes')
    requestChangesReveal(key, paths, committed, commits)
  }

  /**
   * The merge card's **See changes** and **Review first**: the Changes tool on
   * this conversation's own work, the commits or what is not committed. In a
   * Team it is the member whose card was pressed, whatever the tool showed.
   */
  reviewWork(key: SessionKey, part: WorkPart): void {
    this.openDetailsTab('changes')
    requestWorkReveal(key, part)
  }

  /** `line` is where the change starts: the view scrolls to it and marks it, so Review shows something even when the file is already in front. */
  reviewEditorFiles(key: SessionKey, path: string, line?: number): void {
    if (this.enterEditorFile(key, path, { view: 'changes', ...(line ? { line } : {}) })) this.setEditorExplorerFilter(`session:${key}`, 'changed')
  }

  popOutEditorFile(file: FileTransfer): boolean {
    if (!file.subject?.startsWith('session:')) return false
    const key = file.subject.slice('session:'.length) as SessionKey, session = this.#snapshot.sessions.get(key)
    if (!session || session.runtime !== file.runtime || (file.root !== null && session.cwd !== file.root)) return false
    return this.enterEditorFile(key, file.path, { view: file.view, document: file.document })
  }

  selectEditorFile(subject: string, path: string): void {
    const state = editorConversation(this.#snapshot.editorState, subject)
    if (state.tabs.some(tab => tab.path === path)) this.#setEditorConversation(subject, { ...state, active: path })
  }

  keepEditorFile(subject: string, path: string): void {
    const state = editorConversation(this.#snapshot.editorState, subject)
    const next = keepEditorTab(state, path)
    if (next !== state) this.#setEditorConversation(subject, next)
  }

  /** False means a ConfirmDialog is needed. The confirmed call passes discard=true. */
  closeEditorFile(subject: string, path: string, discard = false): boolean {
    if (!discard && this.#snapshot.editorDocuments.get(subject)?.has(path)) return false
    const state = editorConversation(this.#snapshot.editorState, subject)
    const next = closeEditorTab(state, path)
    if (next !== state) this.#setEditorConversation(subject, next)
    this.setEditorDocument(subject, path, null)
    this.setEditorLiveDocument(subject, path, null)
    return true
  }

  setEditorFileView(subject: string, path: string, view: FileViewMode): void {
    const state = editorConversation(this.#snapshot.editorState, subject)
    const next = setEditorTabView(state, path, view)
    if (next !== state) this.#setEditorConversation(subject, next)
  }

  setEditorExplorerFilter(subject: string, filter: ExplorerFilter): void {
    this.#setEditorConversation(subject, { ...editorConversation(this.#snapshot.editorState, subject), filter })
  }

  setEditorExpandedFolders(subject: string, expanded: readonly string[]): void {
    this.#setEditorConversation(subject, { ...editorConversation(this.#snapshot.editorState, subject), expanded: [...new Set(expanded)] })
  }

  /** Full shared snapshots propagate edits and a save's new clean base to every mounted surface. */
  setEditorLiveDocument(subject: string, path: string, document: FileLiveDocumentState | null): void {
    const previous = this.#snapshot.editorLiveDocuments.get(subject)?.get(path)
    if (sameFileDocument(previous, document)) return
    const editorLiveDocuments = new Map(this.#snapshot.editorLiveDocuments), live = new Map(editorLiveDocuments.get(subject))
    live.set(path, document); editorLiveDocuments.set(subject, live)
    const editorDocuments = new Map(this.#snapshot.editorDocuments), dirty = new Map(editorDocuments.get(subject))
    if (document && isDirtyDocument(document)) dirty.set(path, document)
    else dirty.delete(path)
    if (dirty.size) editorDocuments.set(subject, dirty)
    else editorDocuments.delete(subject)
    this.#patch({ editorLiveDocuments, editorDocuments })
    if (document && isDirtyDocument(document)) this.keepEditorFile(subject, path)
  }

  setEditorDocument(subject: string, path: string, document: FileDocumentState | null): void {
    const state = editorConversation(this.#snapshot.editorState, subject)
    if (document && !state.tabs.some(tab => tab.path === path)) return
    const editorDocuments = new Map(this.#snapshot.editorDocuments)
    const files = new Map(editorDocuments.get(subject))
    if (document) files.set(path, document)
    else files.delete(path)
    if (files.size) editorDocuments.set(subject, files)
    else editorDocuments.delete(subject)
    this.#patch({ editorDocuments })
    if (document) this.keepEditorFile(subject, path)
  }

  setPalette(palette: AppSnapshot['palette']): void {
    this.#patch({ palette })
    void this.#writePreference({ palette }, 'The palette')
  }

  setAccent(accent: AppSnapshot['accent']): void {
    this.#patch({ accent })
    void this.#writePreference({ accent }, 'The accent colour')
  }

  setFaces(faces: AppSnapshot['faces']): void {
    this.#patch({ faces })
    void this.#writePreference({ faces }, 'The shape of faces')
  }

  setCorners(corners: AppSnapshot['corners']): void {
    this.#patch({ corners })
    void this.#writePreference({ corners }, 'The corner style')
  }

  setLook(next: AppSnapshot['look']): void {
    this.#patch({ look: next })
    void this.#writePreference({ look: next }, 'The interface')
  }

  setSurface(surface: AppSnapshot['surface']): void {
    this.#patch({ surface })
    void this.#writePreference({ surface }, 'The surface')
  }

  setTypography(typography: AppSnapshot['typography']): void {
    this.#patch({ typography })
    void this.#writePreference({ typography }, 'The typography theme')
  }

  /** Set once the person picks a size, so a later preference load cannot undo it. */
  #textSizeChosen = false

  /** Settings › Appearance › Text size, and ⌘= / ⌘- / ⌘0. */
  setTextSize(textSize: TextSize): void {
    this.#textSizeChosen = true
    if (textSize === this.#snapshot.textSize) return
    this.#patch({ textSize })
    cacheTextSize(textSize)
    void this.#writePreference({ textSize }, 'The text size')
  }

  stepTextSize(direction: -1 | 0 | 1): void {
    this.setTextSize(stepTextSize(this.#snapshot.textSize, direction))
  }

  /** Choose application artwork independently; null is an explicit reset, never legacy fallback. */
  setAppIcon(icon: import('../lib/avatars').AvatarId | null): void {
    if (this.#appIconExplicit && this.#snapshot.appIcon === icon) return
    this.#appIconExplicit = true
    this.#patch({ appIcon: icon })
    try { setDockIcon(icon) } catch { /* Native Dock changes are best effort. */ }
    void this.#writePreference({ appIcon: icon }, 'App icon')
  }

  /**
   * Legacy profile fields. The product uses account identity and the independent app icon.
   *
   * Your name and face. `null` puts a field back to its default, so a patch
   * naming both as `null` is the page's "Reset".
   *
   * Applied locally first and written through, like every preference here.
   * The whole profile is sent rather than the field that changed, because the
   * host merges preferences one level deep: a name sent on its own would
   * become the whole stored profile, and the face would be forgotten.
   */
  setProfile(patch: ProfilePatch): void {
    const previous = this.#snapshot.profile
    const profile = applyProfile(this.#snapshot.profile, patch)
    if (sameProfile(profile, this.#snapshot.profile)) return
    this.#patch({ profile })
    if (!this.#appIconExplicit && previous.avatar !== profile.avatar) {
      this.#patch({ appIcon: profile.avatar ?? null })
      try {
        setDockIcon(isAvatarId(profile.avatar) ? profile.avatar : null)
      } catch {
        // A native Dock update is best effort; it must not block persistence.
      }
    }
    void this.#writePreference({ profile: storedProfile(profile) }, 'Your profile')
  }

  /**
   * Names or re-colours one account.
   *
   * Written through to the host so a nickname survives a restart, and applied
   * locally first so the field the user is typing into does not stutter. An
   * empty nickname removes the override rather than storing a blank, which is
   * what makes "clear the name" put the identity back.
   */
  setAccountPrefs(key: string, patch: AccountPrefs): void {
    const merged: AccountPrefs = { ...this.#snapshot.accountPrefs[key], ...patch }
    const cleaned: AccountPrefs = {
      ...(merged.nickname?.trim() ? { nickname: merged.nickname.trim() } : {}),
      ...(merged.tint ? { tint: merged.tint } : {}),
      ...(merged.pinLaneId?.trim() ? { pinLaneId: merged.pinLaneId.trim() } : {}),
    }
    const accountPrefs: Record<string, AccountPrefs> = { ...this.#snapshot.accountPrefs }
    if (cleaned.nickname === undefined && cleaned.tint === undefined && cleaned.pinLaneId === undefined) delete accountPrefs[key]
    else accountPrefs[key] = cleaned
    this.#patch({ accountPrefs })
    void this.#writePreference({ accountPrefs }, 'The account name')
  }

  /**
   * Changes one agent's account order or its rule for running out. Kept with
   * the other preferences, so the order survives a restart; an agent whose
   * pool says nothing is dropped rather than stored empty.
   */
  setAccountPool(agent: RuntimeId, patch: AccountPool): void {
    const merged: AccountPool = { ...this.#snapshot.accountPools[agent], ...patch }
    const accountPools = { ...this.#snapshot.accountPools }
    if ((merged.order?.length ?? 0) === 0 && merged.whenOut === undefined && merged.pace === undefined) delete accountPools[agent]
    else accountPools[agent] = merged
    this.#patch({ accountPools })
    void this.#writingCarryOnRules(() => this.#writePreference({ accountPools }, 'The account order'))
  }

  /** Account names only, everywhere an account is drawn. */
  setHideAccountAddresses(hide: boolean): void {
    this.#patch({ hideAccountAddresses: hide })
    void this.#writePreference({ hideAccountAddresses: hide }, 'Hide account addresses')
  }

  /**
   * A desk where nobody has picked a runtime yet starts its draft on one that
   * can run (#2333). The roster's first runtime is only the host's detection
   * order: on a first launch it was a runtime out of quota while a signed-in
   * one with room sat beside it, and the first screen read "Usage limit
   * reached". So until the person picks one (or a saved pick is restored),
   * each fresh reading of accounts or usage asks again, and a runtime that
   * cannot run gives way to the first that reads ready — never saved, and
   * never under a conversation on screen.
   */
  #startOnReadyRuntime(): void {
    if (this.#runtimePicked || !this.#snapshot.preferencesLoaded || this.#snapshot.activeSessionKey !== null) return
    if (this.#snapshot.draftRuntimeChoices.has(draftIdOf(this.#snapshot))) return
    // An agent picked for one draft is the person's choice for that chat: the
    // first-launch pick never replaces it (#2421).
    if (this.#snapshot.defaultRuntime != null && this.#snapshot.activeRuntime !== this.#snapshot.defaultRuntime) return
    const next = readyInsteadOf(this.#snapshot.activeRuntime, this.#snapshot.runtimes, this.#snapshot)
    if (next) void this.selectRuntime(next, { remember: false })
  }

  /** Shared diff choices, applied immediately and saved with the person's other preferences. */
  setDiffPrefs(patch: Partial<AppSnapshot['diffPrefs']>): void {
    const diffPrefs = { ...this.#snapshot.diffPrefs, ...patch }
    this.#patch({ diffPrefs })
    void this.#writePreference({ diffPrefs }, 'The diff settings')
  }

  /**
   * How the code editor draws itself. Applied locally first so a font-size
   * change lands on the mounted view in the same frame as the press, then
   * written through so it survives a restart.
   */
  setEditorPrefs(patch: Partial<AppSnapshot['editorPrefs']>): void {
    const editorPrefs = { ...this.#snapshot.editorPrefs, ...patch }
    this.#patch({ editorPrefs })
    void this.#writePreference({ editorPrefs }, 'The editor settings')
  }

  /**
   * Rewords one task of a conversation's plan.
   *
   * `from` is the label the *transcript* carries, never what the panel is
   * currently showing — editing an already-edited task replaces its edit
   * rather than stacking a second one keyed on a label nothing will match.
   *
   * The edit is the desk's, not the agent's: no runtime offers a way to set
   * its plan. What closes that gap is `planEditNote`, which rides into the
   * next message so the agent can adopt the wording — and the edit retires
   * itself the moment it does.
   */
  editPlanTask(
    from: string,
    to: string,
    at = 0,
    key = this.#snapshot.activeSessionKey,
  ): void {
    if (!key) return
    const edits = withPlanEdit(this.#snapshot.planEdits[key] ?? [], from, to.trim(), at)
    const planEdits = { ...this.#snapshot.planEdits }
    if (edits.length > 0) planEdits[key] = edits
    else delete planEdits[key]
    this.#patch({ planEdits })
    void this.#writePreference({ planEdits }, 'The reworded task')
  }

  /** Drops one conversation's reworded tasks, when the conversation goes. */
  forgetPlanEdits(key: SessionKey): void {
    if (!this.#snapshot.planEdits[key]) return
    const planEdits = { ...this.#snapshot.planEdits }
    delete planEdits[key]
    this.#patch({ planEdits })
    void this.#writePreference({ planEdits }, 'The reworded task')
  }

  /**
   * Drops the edits the agent has taken up, once its new plan is in. Called
   * where the plan is read for a message, because that is the moment both
   * halves are known — and leaving an adopted edit in place would let it
   * rewrite some later task that reused the old wording.
   */
  retirePlanEdits(todos: readonly Todo[], key = this.#snapshot.activeSessionKey): void {
    if (!key) return
    const held = this.#snapshot.planEdits[key]
    if (!held || held.length === 0) return
    const live = livePlanEdits(todos, held)
    if (live.length === held.length) return
    const planEdits = { ...this.#snapshot.planEdits }
    if (live.length > 0) planEdits[key] = live
    else delete planEdits[key]
    this.#patch({ planEdits })
    void this.#writePreference({ planEdits }, 'The reworded task')
  }

  setListPrefs(patch: Partial<AppSnapshot['listPrefs']>): void {
    const previousAgent = this.#snapshot.listPrefs.agent
    const listPrefs = { ...this.#snapshot.listPrefs, ...patch }
    this.#patch({ listPrefs })
    if (patch.agent !== undefined && patch.agent !== previousAgent) void this.loadHistory({ reset: true, reconcile: true })
    const { pinnedSessions: _pins, ...persisted } = listPrefs
    void this.#writePreference({ listPrefs: persisted }, 'The list settings')
  }

  /**
   * The Chrome-like browsers on this machine, for the setting that picks
   * one. Asked of the host each time the setting is shown rather than
   * cached: somebody installs Brave the week after they chose Chrome.
   */
  async listBrowsers(): Promise<readonly { name: string; path: string }[]> {
    try {
      return await this.transport.request('app/browsers', {})
    } catch {
      return []
    }
  }

  /**
   * Starts or stops keeping track of one agent.
   *
   * The host decides what a report exists for, so the screen is rebuilt from
   * its answer rather than from a local filter — that is what makes the switch
   * mean "stop asking" and not merely "stop showing".
   */
  setUsageTracked(runtime: RuntimeId, on: boolean): void {
    const rest = this.#snapshot.usageOff.filter((id) => id !== runtime)
    const usageOff = on ? rest : [...rest, runtime]
    this.#patch({ usageOff })
    void this.#writePreference({ usageOff }, 'Usage tracking').then((saved) => {
      if (saved) void this.loadUsage()
    })
  }

  /**
   * Puts one standing message away for as long as its lifetime says.
   *
   * The count it keeps is what earns the message its "stop showing this"
   * offer later, so this is called even for a dismissal that changes nothing
   * else — an offer already answered, say.
   */
  dismissStanding(identity: NoticeIdentity): void {
    this.#setNoticePolicy(afterDismiss(this.#snapshot.noticePolicy, identity, Date.now()))
  }

  /** Silences, or restores, one kind of message. The settings page and the × share this. */
  setNoticeMuted(kind: string, muted: boolean): void {
    this.#setNoticePolicy(withMuted(this.#snapshot.noticePolicy, kind, muted))
  }

  /**
   * Where one kind of message is shown, or `null` to stop showing it. The
   * Notifications page's one control per kind; moving a kind turns it back on.
   */
  setNoticeSurface(kind: string, surface: NoticeSurface | null): void {
    this.#setNoticePolicy(withSurface(this.#snapshot.noticePolicy, kind, surface))
  }

  /**
   * Records that a standing notice has been copied into the inbox, keyed on
   * the notice's own key rather than on whether it is still sitting there —
   * so clearing the inbox, or reading the message, never re-opens the door
   * while the occurrence it names is still the same one.
   */
  markNoticeKept(key: string): void {
    this.#setNoticePolicy(withKept(this.#snapshot.noticePolicy, key))
  }

  /**
   * Forgets that a key was kept, once the standing notice under it has moved
   * on to a different key or to none — see `withoutKept` for why a kind whose
   * key never changes between occurrences needs this rather than relying on
   * a fresh key to do it.
   */
  clearNoticeKept(key: string): void {
    this.#setNoticePolicy(withoutKept(this.#snapshot.noticePolicy, key))
  }

  /**
   * Keeps a message in the inbox. Whoever raises a message worth reading later
   * sends it here — a kind moved to "Inbox only", a Goal that finished while
   * nobody was watching. The same id replaces its earlier copy, unread again.
   */
  keep(entry: Omit<InboxEntry, 'read'>): void {
    this.#setInbox(keptInInbox(this.#snapshot.inbox, entry))
  }

  /** Marks one kept message read, or every one (`null`). */
  markInboxRead(id: string | null): void {
    this.#setInbox(markedRead(this.#snapshot.inbox, id))
  }

  clearInbox(): void {
    this.#setInbox([])
  }

  /**
   * An Agent wrote to the person. The person's setting decides where: a
   * decision it is waiting on stays on its own conversation's composer when
   * the setting allows it; anything else, or a setting of "Inbox only", is
   * kept; Off drops it. Every window receives the same push, and keeping is
   * idempotent by id, so two windows keep one copy.
   */
  #personNotice(notice: PersonNotice): void {
    // Preferences carry the real policy and the real inbox; a notice that
    // arrives before they answer waits rather than being judged against the
    // snapshot's starting guesses (see `#drainPendingPersonNotices`).
    if (!this.#snapshot.preferencesLoaded) {
      this.#pendingPersonNotices.push(notice)
      return
    }
    const surface = surfaceFor(this.#snapshot.noticePolicy, 'agent:message')
    if (surface === null) return
    const forInbox = {
      id: notice.id,
      kind: 'agent:message',
      tone: 'info' as const,
      title: notice.title,
      ...(notice.body ? { body: notice.body } : {}),
      at: notice.at,
      open: `session:${notice.from.runtime}:${notice.from.sessionId}`,
      from: notice.from,
      ...(notice.task ? { task: notice.task } : {}),
    }
    if (notice.where === 'composer' && surface === 'composer') {
      const others = this.#snapshot.agentNotices.filter((entry) => entry.id !== notice.id)
      this.#patch({ agentNotices: [...others, notice].slice(-AGENT_NOTICE_LIMIT) })
      // Kept too, under the same id, so a question asked of a conversation
      // nobody is watching is never lost to it — only ever put away twice
      // for the one thing it is.
      this.keep(forInbox)
      return
    }
    this.keep(forInbox)
  }

  /** Puts away a decision an Agent asked for on its composer, and marks its kept copy read. */
  dismissAgentNotice(id: string): void {
    this.#patch({ agentNotices: this.#snapshot.agentNotices.filter((entry) => entry.id !== id) })
    this.markInboxRead(id)
  }

  readonly #suggestedTaskCheckouts = new Map<string, string>()
  readonly #suggestedTasksStarting = new Set<string>()

  /** Starts an independent task on its sender's runtime, retaining a refused start's checkout for retry. */
  async startSuggestedTask(id: string): Promise<void> {
    const entry = this.#snapshot.inbox.find((message) => message.id === id)
    if (!entry?.task || this.#suggestedTasksStarting.has(id)) return
    const from = entry.from
    const sender = from
      ? (this.#snapshot.sessions.get(sessionKey(from.runtime, from.sessionId as SessionId)) ??
        this.#snapshot.history.find((summary) => summary.runtime === from.runtime && summary.id === from.sessionId))
      : undefined
    const source = sender?.cwd ? isChatFolder(sender.cwd, this.#snapshot.chatsFolderRoots) ? null : sender.cwd : this.#snapshot.workspace?.path
    const allocation = JSON.stringify([id, from?.runtime ?? this.#snapshot.activeRuntime, source, entry.task])
    const retained = this.#suggestedTaskCheckouts.get(allocation)
    this.#suggestedTasksStarting.add(id)
    try {
      const key = await this.newSession({
        isolated: !retained,
        ...(retained ? { cwd: retained } : source !== undefined ? { cwd: source } : {}),
        onCheckout: checkout => { this.#suggestedTaskCheckouts.set(allocation, checkout.path) },
        ...(from ? { runtime: from.runtime as RuntimeId } : {}),
      })
      if (!key) return
      this.#suggestedTaskCheckouts.delete(allocation)
      await this.send([{ type: 'text', text: entry.task }], key)
      this.markInboxRead(id)
    } finally { this.#suggestedTasksStarting.delete(id) }
  }

  #setInbox(inbox: readonly InboxEntry[]): void {
    const noticeBase = { inbox: this.#snapshot.inbox }
    this.#patch({ inbox })
    void this.#writeNoticePreference({ inbox }, noticeBase, 'The inbox')
  }

  /** Whether Quit lets running agents finish first; the shell reads the same key. */
  setKeepAgentsRunning(on: boolean): void {
    this.#patch({ keepAgentsRunning: on })
    void this.#writePreference({ [KEEP_AGENTS_RUNNING_PREFERENCE]: on }, 'Keep agents running after HarnessDesk quits')
  }

  /** One macOS notification switch — `enabled` is the master, the rest are kinds. */
  setSystemNotification(key: string, on: boolean): void {
    const systemNotifications = { ...this.#snapshot.systemNotifications, [key]: on }
    this.#patch({ systemNotifications })
    void this.#writePreference({ systemNotifications }, 'The notification settings')
  }

  #setNoticePolicy(noticePolicy: NoticePolicy): void {
    const noticeBase = { noticePolicy: this.#snapshot.noticePolicy }
    this.#patch({ noticePolicy })
    void this.#writeNoticePreference({ noticePolicy }, noticeBase, 'The message settings')
  }

  #noticeRevision = 0
  readonly #teamInbox = new TeamInbox((patch, base) => this.#writeNoticePreference(patch, base, 'The inbox'))

  #applyNoticePreferences(preferences: Readonly<Record<string, unknown>>, revision: number): void {
    if (!preferences || revision !== this.#noticeRevision) return
    this.#patch({ inbox: readInbox(preferences['inbox']), noticePolicy: readNoticePolicy(preferences['noticePolicy']) })
  }

  async #writeNoticePreference(patch: Record<string, unknown>, noticeBase: Record<string, unknown>, what: string): Promise<void> {
    const revision = ++this.#noticeRevision
    try {
      const preferences = await this.transport.request('app/state/set', { patch, noticeBase })
      this.#applyNoticePreferences(preferences, revision)
    } catch (error) {
      this.resultNotice('error', `${what} could not be saved, so the next launch will not have it. ${describe(error)}`)
    }
  }

  setBrowserPrefs(patch: Partial<AppSnapshot['browserPrefs']>): void {
    const browserPrefs = { ...this.#snapshot.browserPrefs, ...patch }
    this.#patch({ browserPrefs })
    void this.#writePreference({ browserPrefs }, 'The browser settings')
  }

  setSpendChartMode(spendChartMode: AppSnapshot['spendChartMode']): void {
    this.#patch({ spendChartMode })
    void this.#writePreference({ spendChartMode }, 'The spend chart view')
  }

  /**
   * Reports a background load's failure — unless the runtime is already
   * telling the user it is down, in which case the banner and the empty
   * state say it better than a toast full of transport jargon would.
   */
  #backgroundNotice(level: NoticeLevel, message: string, how: { readonly refresh?: boolean; readonly subject?: string } = {}): void {
    if (this.#snapshot.health && this.#snapshot.health.state !== 'ready') return
    if (how.refresh) {
      // A person asked again: the identical toast is replaced by a fresh one,
      // never swallowed by `notice`'s repeat window and never stacked.
      const others = this.#snapshot.notices.filter((entry) => entry.level !== level || entry.message !== message || entry.action)
      if (others.length !== this.#snapshot.notices.length) this.#patch({ notices: others })
      // The repeat window is kept apart from the list now (`#lastToast`), so
      // asking again has to clear it too, or the fresh toast is swallowed.
      if (this.#lastToast?.level === level && this.#lastToast.message === message) this.#lastToast = null
    }
    if (how.refresh) this.resultNotice(level, message, undefined, undefined, how.subject)
    else this.infoNotice(level, message, 'app:background', how.subject)
  }

  /**
   * The last toast shown, kept apart from `notices` for the repeat check
   * below to compare against.
   *
   * `Notices` turns every entry in `notices` into a toast and dismisses it in
   * the same effect, so by the time a second `notice()` call could compare
   * against "the last entry still in the list", that list is back to empty —
   * the repeat check below never had anything to find. A failure that fires
   * twice in a row used to show two persistent error toasts instead of one.
   */
  #lastToast: { readonly level: NoticeLevel; readonly message: string; readonly at: number; readonly subject?: string } | null = null

  /** Public controls report the outcome of their own action here. */
  notice(level: NoticeLevel, message: string, action?: NoticeAction): void {
    this.resultNotice(level, message, action)
  }

  resultNotice(level: NoticeLevel, message: string, action?: NoticeAction, place?: Notice['place'], subject?: string, stop?: NoticeAction, working = false, growing?: Notice['growing']): void {
    // The same failure often reaches us twice — once as the turn's error and
    // once as the runtime's error notification. One toast is information;
    // two identical toasts is a bug report about the toasts. A toast that
    // carries an action is exempt: archiving two conversations in a row must
    // leave two ways back, not one that undoes only the second.
    if (subject?.startsWith(FOLDER_SUBJECT)) {
      this.#leavesWithPage(subject)
      this.#listenForReturn()
    }
    const last = this.#lastToast
    const now = Date.now()
    if (!action && last && last.subject === subject && last.level === level && last.message === message && now - last.at < 5000) {
      return
    }
    // Only a plain toast sets the record the check above reads: an action
    // toast is already exempt from being suppressed by it, and letting one
    // set the record anyway would make a *later* plain toast with the same
    // words look like a repeat of an action toast it has nothing to do with.
    if (!action) this.#lastToast = { level, message, at: now, subject }
    const notice: Notice = {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      class: 'result',
      kind: 'action:result',
      contentKey: contentKeyFor('result', 'action:result', [level, message]),
      level,
      message,
      at: now,
      ...(action ? { action } : {}),
      ...(stop ? { stop } : {}),
      ...(place ? { place } : {}),
      ...(subject ? { subject } : {}),
      ...(working ? { working: true as const } : {}),
      ...(growing ? { growing } : {}),
    }
    if (subject) this.#saidSubjects.add(subject)
    this.#patch({ notices: [...this.#snapshot.notices.slice(-4), notice] })
  }

  /** A failure during startup or a background operation is kept quietly. */
  backgroundFailure(message: string): void {
    this.infoNotice('error', message)
  }

  #infoPreferencesLoaded = false
  #pendingInfo: { runtime?: RuntimeId; event: Extract<AgentEvent, { type: 'notice' }> }[] = []

  /** With `subject`, the row is one of what `withdrawNotice(subject)` takes back. */
  private infoNotice(level: NoticeLevel, message: string, kind = 'app:background', subject?: string): void {
    this.#keepInfo({ type: 'notice', class: 'info', kind, level, message, ...(subject ? { contentKey: contentKeyFor('info', kind, [subject, message]) } : {}) })
  }

  #keepInfo(event: Extract<AgentEvent, { type: 'notice' }>, runtime?: RuntimeId): void {
    if (!this.#infoPreferencesLoaded) {
      this.#pendingInfo.push({ event, ...(runtime ? { runtime } : {}) })
      return
    }
    const kind = event.kind ?? 'runtime:warning'
    const policy = this.#snapshot.noticePolicy
    const detail = event.detail
    const key = event.contentKey ?? (runtime ? runtimeNoticeKey(runtime, event) : contentKeyFor('info', kind, [event.level, event.message]))
    const old = this.#snapshot.inbox.find(entry => entry.id === key)
    // Cached policy can decide the optimistic paint, never the host's decision.
    const skipPaint = surfaceFor(policy, kind) === null || (!old && wasKept(policy, key)) ||
      (event.id && old?.lastEvent === event.id) ||
      (old && event.id && event.count !== undefined && event.at !== undefined && event.at <= old.at && event.count <= (old.count ?? 1))
    const name = this.#snapshot.runtimes.find(info => info.id === runtime)?.presentation.name ?? 'The runtime'
    const settings = detail?.settings ?? []
    const title = kind === 'runtime:config' && settings.length > 0
      ? `${name} ignored ${settings.length} ${settings.length === 1 ? 'setting' : 'settings'} in its config file`
      : runtime ? `${name}: ${detail?.summary ?? event.message}` : event.message
    const tone = event.level === 'error' ? 'danger' : event.level === 'warning' ? 'warning' : 'info'
    const inbox = repeatedInInbox(this.#snapshot.inbox, {
      id: key, contentKey: key, kind, title,
      ...(event.id ? { lastEvent: event.id } : {}),
      ...(event.count ? { count: event.count } : {}),
      tone,
      ...(detail?.details ? { body: detail.details } : {}),
      ...(kind === 'runtime:config' && settings.length > 0 ? { body: [detail?.summary ?? event.message, `${name} runs without these settings.`, detail?.details].filter(Boolean).join(' ') } : {}),
      ...(detail?.file ? { file: detail.file } : {}),
      ...(settings.length ? { settings } : {}),
      at: event.at ?? Date.now(),
    })
    const noticePolicy = withKept(policy, key)
    if (!skipPaint) this.#patch({ inbox, noticePolicy })
    // Send only this occurrence. Another window may already have read, cleared or muted it.
    const { read: _read, ...entry } = inbox[0]!
    const revision = ++this.#noticeRevision
    void this.transport.request('app/inbox/keepInfo', { entry: { ...entry, tone, contentKey: key, kind, count: event.count ?? entry.count ?? 1 } }).then(preferences => this.#applyNoticePreferences(preferences, revision)).catch(() => {})
  }

  /** The host saved this row itself; it is painted here, and said once since something of the person's was moved. */
  #keptByHost(entry: RuntimeInboxEntry): void {
    if (this.#snapshot.inbox.some(one => one.id === entry.id)) return
    this.#patch({ inbox: keptInInbox(this.#snapshot.inbox, entry), noticePolicy: withKept(this.#snapshot.noticePolicy, entry.contentKey) })
    this.resultNotice(entry.tone === 'danger' ? 'error' : entry.tone === 'warning' ? 'warning' : 'info',
      homeRelativeText([entry.title, entry.body].filter(Boolean).join(' '), this.#snapshot.home))
  }

  dismissNotice(id: string): void {
    this.#patch({ notices: this.#snapshot.notices.filter((entry) => entry.id !== id) })
  }

  readonly #noticeWithdrawals = new Set<(subject: string) => void>()

  /** Called with the subject of a notice that no longer holds, so a toast already shown can leave. */
  onNoticeWithdrawn(listener: (subject: string) => void): () => void {
    this.#noticeWithdrawals.add(listener)
    return () => { this.#noticeWithdrawals.delete(listener) }
  }

  /**
   * Takes back what was said about one subject: waiting, on screen, and its copy in the inbox. `left`: the person has
   * only gone from the page it was about, and it is still so, so the inbox keeps its copy.
   */
  withdrawNotice(subject: string, left = false): void {
    if (this.#lastToast?.subject === subject) this.#lastToast = null
    if (this.#snapshot.notices.some(entry => entry.subject === subject)) {
      this.#patch({ notices: this.#snapshot.notices.filter(entry => entry.subject !== subject) })
    }
    if (!left) {
      this.#noticeWatches.delete(subject)
      const { inbox, noticePolicy } = this.#snapshot
      const quiet = quietKeys(subject), about = (id: string): boolean => id === subject || id.startsWith(quiet)
      if (inbox.some(entry => about(entry.id))) this.#setInbox(inbox.filter(entry => !about(entry.id)))
      // A row cleared since is still remembered as told: forgotten, so that it is told if it happens again.
      for (const key of noticePolicy.kept) if (key.startsWith(quiet)) this.clearNoticeKept(key)
    }
    // A toaster told to take down an id it has not seen can swallow the toast said next under it.
    if (!this.#saidSubjects.delete(subject)) return
    for (const listener of this.#noticeWithdrawals) listener(subject)
  }

  /** Subjects a toast was said under in this window, until they are withdrawn. */
  readonly #saidSubjects = new Set<string>()

  /**
   * Notices something else can overtake, by subject, each asked after every change to the window: 'settled' takes all
   * of it back, 'left' takes the toast off a page it has nothing to do with.
   */
  readonly #noticeWatches = new Map<string, () => 'settled' | 'left' | null>()

  #checkNoticeWatches(): void {
    for (const [subject, watch] of this.#noticeWatches) {
      const end = watch()
      if (!end) continue
      this.#noticeWatches.delete(subject)
      this.withdrawNotice(subject, end === 'left')
    }
  }

  /**
   * Asked later: whether the person has gone to another page or another project than they are on now. With `about`,
   * also whether they have moved to another conversation and `about` (null: a draft) is not still on screen.
   */
  #goneElsewhere(about?: SessionKey | null): () => boolean {
    const kind = this.#snapshot.workbench.navigation.current.kind, project = this.#snapshot.workspace?.path
    const from = this.#snapshot.activeSessionKey
    return () => {
      const { workbench, workspace, activeSessionKey: now } = this.#snapshot
      if (workbench.navigation.current.kind !== kind || project !== undefined && workspace?.path !== project) return true
      return about !== undefined && now !== null && now !== from && !(about && sessionVisible(this.#snapshot, about))
    }
  }

  /** The toast of `subject` belongs to the page it is said on. */
  #leavesWithPage(subject: string, about?: SessionKey | null): void {
    const gone = this.#goneElsewhere(about)
    this.#noticeWatches.set(subject, () => gone() ? 'left' : null)
  }

  /** A folder refusal met doing something in a conversation is about its own folder: only doing it there settles it. */
  #sayRefusedIn(key: SessionKey, message: string): void {
    const subject = folderRefusal(message) ? refusedNotice(key) : undefined
    this.resultNotice('error', message, undefined, undefined, subject)
    if (subject) this.#leavesWithPage(subject, key)
  }

  /**
   * A toast with a button belongs to one page or conversation, and the Inbox keeps no copy of it: off there it steps
   * aside, and once `there` is so again, and `ready`, it is said again. Closing it or withdrawing its subject ends
   * that. `say` says it, with what its button is to hear when the toast is put away.
   */
  #keepsTo(subject: string, there: () => boolean, say: (onGone: () => void) => void, ready: () => boolean = () => true): void {
    let shown = true, times = 0
    const tell = (): void => {
      const time = ++times
      // The toaster reports one the app took down as it does one closed. Only the one now up was closed by the person.
      say(() => { if (shown && time === times && this.#noticeWatches.get(subject) === watch) this.#noticeWatches.delete(subject) })
    }
    const watch = (): null => {
      if (shown && !there()) {
        shown = false
        this.withdrawNotice(subject, true)
      } else if (!shown && there() && ready()) {
        // A tick later: a conversation is on screen a moment before it is being opened again.
        queueMicrotask(() => {
          if (shown || this.#noticeWatches.get(subject) !== watch || !there() || !ready()) return
          shown = true
          tell()
        })
      }
      return null
    }
    this.#noticeWatches.set(subject, watch)
    tell()
  }

  /** Nothing is left to say of a conversation that is gone. */
  #forgetConversationNotices(key: SessionKey): void {
    for (const subject of [heldConversationNotice(key), resumeNotice(key), refusedNotice(key), `unarchive:${key}`, `switch-agent:${key}`,
      `started:${key}`, `first-send:${key}`, `merge:${key}`]) this.withdrawNotice(subject)
  }

  /** Every folder refusal still said somewhere: on its page, waiting to be drawn, or in the inbox. */
  #folderSubjects(): readonly string[] {
    return [...new Set([...this.#noticeWatches.keys(), ...this.#snapshot.notices.flatMap(entry => entry.subject ?? []),
      ...this.#snapshot.inbox.map(entry => entry.id)])].filter(subject => subject.startsWith(FOLDER_SUBJECT))
  }

  /** One folder, by these names, is open or was just verified. A folder inside it, or around it, is another one. */
  #folderOpened(...names: readonly (string | undefined)[]): void {
    for (const subject of this.#folderSubjects()) {
      if (names.includes(subject.slice(FOLDER_SUBJECT.length))) this.withdrawNotice(subject)
    }
  }

  #listeningForReturn = false

  /** No push says that another window opened a folder, so it is asked when this one is come back to. */
  readonly #comeBack = (): void => {
    if (document.visibilityState !== 'hidden') void this.#checkFolderNotices()
  }

  #listenForReturn(): void {
    if (this.#listeningForReturn) return
    this.#listeningForReturn = true
    window.addEventListener('focus', this.#comeBack)
    document.addEventListener('visibilitychange', this.#comeBack)
  }

  async #checkFolderNotices(): Promise<void> {
    const held = this.#folderSubjects()
    if (held.length === 0) {
      this.#listeningForReturn = false
      window.removeEventListener('focus', this.#comeBack)
      document.removeEventListener('visibilitychange', this.#comeBack)
      return
    }
    const recent = await this.transport.request('workspace/recent', {}).catch(() => null)
    for (const subject of held) {
      const asked = subject.slice(FOLDER_SUBJECT.length)
      const folder = workspaceFolderAt(recent?.find(entry => entry.path === asked || entry.realPath === asked) ?? null)
      if (folder?.identity && await this.transport.request('workspace/verifyFolder', { folder }).catch(() => null) === true) {
        this.withdrawNotice(subject)
      }
    }
  }

  // ----------------------------------------------------------------- plugins

  /** Subjects warned about in this window: with warnings muted, the toast has no inbox copy to find it by. */
  readonly #pluginStartWarnings = new Set<string>()

  /** Until the whole list was read, a plugin that is not in it may only be unread. */
  #pluginsListed = false

  /** Says an installed plugin did not start. Withdrawn once it runs, is turned off or is uninstalled. */
  pluginStartWarning(pluginId: string, message: string): void {
    const subject = `${PLUGIN_START_SUBJECT}${pluginId}`
    this.#pluginStartWarnings.add(subject)
    this.resultNotice('warning', message, undefined, undefined, subject)
  }

  #withdrawSettledPluginStarts(plugins: AppSnapshot['plugins']): void {
    // The inbox is saved, so a copy can be from before this window opened.
    const kept = this.#snapshot.inbox.map(entry => entry.id).filter(id => id.startsWith(PLUGIN_START_SUBJECT))
    for (const subject of new Set([...this.#pluginStartWarnings, ...kept])) {
      const plugin = plugins.find(entry => `${PLUGIN_START_SUBJECT}${entry.identity.id}` === subject)
      if (plugin ? plugin.state.type !== 'active' && plugin.enabled !== false : !this.#pluginsListed) continue
      this.#pluginStartWarnings.delete(subject)
      this.withdrawNotice(subject)
    }
    if (!this.#pluginsListed) return
    // Older copies kept the full toast text in the id. Match that text, since the displayed title may be shortened.
    const { inbox } = this.#snapshot
    const remaining = inbox.filter(entry => {
      const name = LEGACY_PLUGIN_START_WARNING.exec(entry.id)?.[1]
      return !name || plugins.some(plugin => plugin.identity.name === name && plugin.state.type !== 'active')
    })
    if (remaining.length !== inbox.length) this.#setInbox(remaining)
  }

  async loadPlugins(): Promise<void> {
    try {
      const plugins = await this.transport.request('plugin/list', {})
      this.#pluginsListed = true
      this.#patch({ plugins })
    } catch {
      // A build with no extension kernel is a valid configuration.
    }
    try {
      this.#patch({ proposedApi: await this.transport.request('plugin/proposedApi/read', {}) ?? null })
    } catch {
      // An older host has no such switch; the row stays away.
    }
    await this.loadProjectPlugins()
    try {
      this.#patch({ pluginReload: await this.transport.request('plugin/reload/read', {}) ?? null })
    } catch {
      // An older host has no such switch; the row stays away.
    }
  }

  /** The open project's plugins, as the host stands them against what is installed. */
  async loadProjectPlugins(): Promise<void> {
    try {
      this.#patch({ projectPlugins: await this.transport.request('plugin/project/read', {}) ?? null })
    } catch {
      // An older host reads no project file; the section stays away.
      this.#patch({ projectPlugins: null })
    }
  }

  /** Writes an installed plugin's version range, build and source into the open project's file. */
  async pinPluginToProject(pluginId: string): Promise<void> {
    try {
      this.#patch({ projectPlugins: await this.transport.request('plugin/project/pin', { pluginId }) })
      this.resultNotice('info', 'Pinned in .harnessdesk/plugins.json.')
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** Reload from the command line: whether `harnessdesk plugin dev` may reload plugins on this desk. */
  async setPluginReload(allowed: boolean): Promise<void> {
    try {
      this.#patch({ pluginReload: await this.transport.request('plugin/reload/allow', { allowed }) })
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** Manifests the person closed the review of, by plugin: the same one is not put to them again. */
  readonly #reviewsClosed = new Map<string, string>()

  /** Closes the install dialog a changed manifest opened, whether it was installed or not. */
  closePluginReview(): void {
    const review = this.#snapshot.pluginReview
    if (!review) return
    this.#reviewsClosed.set(review.pluginId, review.manifestDigest)
    this.#patch({ pluginReview: null })
  }

  /** Allow proposed APIs: the host starts or stops the plugins that name them before it answers. */
  async setProposedApi(allowed: boolean): Promise<void> {
    try {
      this.#patch({ proposedApi: await this.transport.request('plugin/proposedApi/set', { allowed }) })
      await this.loadPlugins()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /**
   * Asks the sources of installed plugins whether they have something newer,
   * or of one plugin. Only when asked: Customize › Plugins asks when it opens
   * and on Check for updates; nothing asks on a timer.
   */
  async checkPluginUpdates(pluginId?: string): Promise<void> {
    try {
      const result = await this.transport.request('plugin/updates/check', pluginId !== undefined ? { pluginId } : {})
      const earlier = this.#snapshot.pluginUpdates
      // A check of one plugin replaces only that plugin's answer.
      this.#patch({
        pluginUpdates: pluginId === undefined || !earlier ? result : {
          checkedAt: result.checkedAt,
          updates: [...earlier.updates.filter(update => update.pluginId !== pluginId), ...result.updates],
        },
      })
    } catch (error) {
      // An older host has no update check; the rows simply offer none.
      if (pluginId !== undefined) this.resultNotice('error', describe(error))
    }
  }

  /** Puts back the copy a plugin's last update replaced. */
  async rollbackPlugin(pluginId: string): Promise<void> {
    const name = this.#snapshot.plugins.find(plugin => plugin.identity.id === pluginId)?.identity.name ?? pluginId
    try {
      await this.transport.request('plugin/rollback', { pluginId })
      await this.loadPlugins()
      const version = this.#snapshot.plugins.find(plugin => plugin.identity.id === pluginId)?.identity.version
      this.resultNotice('info', version ? `${name} is back at ${version}.` : `${name} is back to its earlier copy.`)
      await this.checkPluginUpdates(pluginId)
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** The plugin index, read again from its address when `refresh` is true. */
  async readPluginIndex(refresh = false): Promise<void> {
    try {
      this.#patch({ pluginIndex: await this.transport.request('plugin/index/read', refresh ? { refresh } : {}) })
    } catch {
      // An older host has no index; the setting stays away.
    }
  }

  /** Sets the plugin index's address, or clears it with null; the host reads it at once. Throws why an address is refused. */
  async setPluginIndex(url: string | null): Promise<void> {
    this.#patch({ pluginIndex: await this.transport.request('plugin/index/set', { url }) })
  }

  async setPluginEnabled(pluginId: string, enabled: boolean): Promise<void> {
    try {
      await this.transport.request('plugin/setEnabled', { pluginId, enabled })
      await this.loadPlugins()
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /** Hides a plugin's own screen from the sidebar, or shows it again; it stays in Customize › Plugins either way. */
  async setAppHidden(pluginId: string, hidden: boolean): Promise<void> {
    const rest = this.#snapshot.hiddenApps.filter(id => id !== pluginId)
    const hiddenApps = hidden ? [...rest, pluginId] : rest
    this.#patch({ hiddenApps })
    try {
      await this.transport.request('app/state/set', { patch: { hiddenApps } })
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /** Starts a plugin's process again: off and on, which also clears a crash the desk stopped restarting. */
  async restartPlugin(pluginId: string): Promise<void> {
    try {
      await this.transport.request('plugin/setEnabled', { pluginId, enabled: false })
      await this.transport.request('plugin/setEnabled', { pluginId, enabled: true })
    } catch (error) {
      this.resultNotice('error', describe(error))
    } finally {
      await this.loadPlugins()
    }
  }

  /** What a plugin's process wrote to stderr lately, and how it ended. */
  async readPluginLog(pluginId: string): Promise<readonly string[]> {
    return (await this.transport.request('plugin/log', { pluginId })).lines
  }

  /** Removes an installed plugin, and its stored secrets unless `keepSecrets`. `expectNoData`: the question named no saved data. */
  async uninstallPlugin(pluginId: string, options: { readonly keepSecrets?: boolean; readonly expectNoData?: boolean } = {}): Promise<void> {
    try {
      const done = await this.transport.request('plugin/uninstall', {
        pluginId, ...(options.keepSecrets ? { keepSecrets: true } : {}), ...(options.expectNoData ? { expectNoData: true } : {}),
      })
      await this.loadPlugins()
      // Hiding an app is a choice about this copy: one installed again starts shown.
      if (this.#snapshot.hiddenApps.includes(pluginId)) await this.setAppHidden(pluginId, false)
      // An older host answers null.
      if (done?.dataLeft) this.resultNotice('warning', `Plugin uninstalled, but the data it saved could not be deleted and is still there: ${done.dataLeft}`)
      else this.resultNotice('info', 'Plugin uninstalled.')
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async configurePlugin(
    pluginId: string,
    config: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    try {
      await this.transport.request('plugin/configure', { pluginId, config })
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
    // The host may have saved the settings before the plugin failed to apply them.
    await this.loadPlugins()
  }

  /**
   * Runs a plugin command. Returns false only when nothing claimed the name;
   * a command that ran and failed reports its own error here and reads as
   * handled, so the caller does not add a second, wronger message.
   */
  async runCommand(name: string, argument: string, owner?: string, onAsk?: (ask: PhoneCardAsk) => void): Promise<boolean> {
    try {
      const key = this.#snapshot.activeSessionKey
      const result = await this.transport.request('command/run', {
        name,
        argument,
        ...(key ? address(key) : {}),
        ...(owner ? { owner } : {}),
      })
      if (result.refusal) this.resultNotice('warning', result.refusal)
      if (result.ask && !this.#snapshot.commandWithdrawals.has(result.ask.ask) && key === this.#snapshot.activeSessionKey) {
        if (onAsk) onAsk(result.ask)
        else this.#patch({ commandQuestion: { ask: result.ask, label: `Run /${name}`, at: key } })
      }
      return result.handled
    } catch (error) {
      this.resultNotice('error', describe(error))
      return true
    }
  }

  async answerCommand(ask: string, yes: boolean): Promise<void> {
    if (this.#snapshot.commandQuestion?.ask.ask === ask) this.#patch({ commandQuestion: null })
    try {
      const result = await this.transport.request('command/answer', { ask, yes })
      if (!result.handled) this.resultNotice('warning', 'That command is no longer available.')
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  /**
   * Holds the question a plugin's own screen asks (`app.run`): the command is
   * `owner`'s and belongs to no conversation. Rejects with why it could not
   * be asked, which is the page's to hear.
   */
  async askScreenCommand(owner: string, name: string, argument: string): Promise<CommandAsk> {
    const { ask, refusal } = await this.transport.request('command/run', { name, argument, owner, screen: true })
    if (ask) return ask
    throw new Error(refusal ?? `Its plugin has no command called /${name}.`)
  }

  /** The person's answer to it. A yes that failed is said here too: they pressed Run, so they hear it from the desk. */
  async answerScreenCommand(ask: string, yes: boolean): Promise<void> {
    try {
      const { handled } = await this.transport.request('command/answer', { ask, yes })
      if (yes && !handled) throw new Error('That command is no longer available.')
    } catch (error) {
      if (yes) this.resultNotice('error', describe(error))
      throw error
    }
  }

  /** Takes back a screen's question nobody answered: its page went away, or the person did. */
  async withdrawScreenCommand(ask: string): Promise<void> {
    await this.transport.request('command/answer', { ask, yes: false, withdrawn: true })
  }

  dismissCommandQuestion(ask: string): void {
    if (this.#snapshot.commandQuestion?.ask.ask === ask) this.#patch({ commandQuestion: null })
  }

  // ------------------------------------------------------------ plugin jobs

  /** Reads the desk's plugin jobs, for the Jobs list's first paint. `jobs/changed` keeps it current after. */
  async refreshJobs(): Promise<void> {
    try {
      this.#patch({ pluginJobs: await this.transport.request('jobs/list', {}) })
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /**
   * Starts a job from a plugin's panel: `owner` is the panel's plugin. The
   * job belongs to the conversation in front, when there is one.
   */
  async startJob(owner: string, kind: string, input?: Readonly<Record<string, unknown>>): Promise<void> {
    try {
      const key = this.#snapshot.activeSessionKey
      const job = await this.transport.request('jobs/start', {
        owner,
        kind,
        ...(input ? { input } : {}),
        ...(key ? address(key) : {}),
      })
      this.resultNotice('info', `${job.title} started. It runs in the background.`)
    } catch (error) {
      this.resultNotice('error', describe(error))
    }
  }

  async stopJob(jobId: string): Promise<void> {
    try {
      const { stopped } = await this.transport.request('jobs/stop', { jobId })
      if (!stopped) {
        this.resultNotice('info', 'That job had already finished.')
        void this.refreshJobs()
      }
    } catch (error) {
      this.resultNotice('warning', describe(error))
    }
  }

  /** One job's log and the facts of what it made. */
  readJob(jobId: string): Promise<HostResult<'jobs/read'>> {
    return this.transport.request('jobs/read', { jobId })
  }

  /** A piece of an artifact a panel shows; `owner` is the panel's plugin. */
  readArtifact(owner: string, reference: string, offset: number, length: number): Promise<HostResult<'artifacts/read'>> {
    return this.transport.request('artifacts/read', { owner, reference, offset, length })
  }

  // ------------------------------------------------------------------ private

  #onExtensionEvent(event: ExtensionEvent): void {
    switch (event.type) {
      case 'plugin/added':
      case 'plugin/updated': {
        const others = this.#snapshot.plugins.filter(
          (entry) => entry.instanceId !== event.plugin.instanceId,
        )
        this.#patch({ plugins: [...others, event.plugin] })
        return
      }
      case 'plugin/removed':
        this.#patch({
          plugins: this.#snapshot.plugins.filter(
            (entry) => entry.instanceId !== event.instanceId,
          ),
          contributions: this.#snapshot.contributions.filter(
            (entry) => entry.owner !== event.instanceId,
          ),
        })
        return
      case 'contributions/changed': {
        // The kernel announces a whole revision at once, so the owner's previous
        // set is replaced rather than merged — a reloading plugin is never
        // half-rendered.
        const others = this.#snapshot.contributions.filter(
          (entry) => entry.owner !== event.owner,
        )
        this.#patch({ contributions: [...others, ...event.contributions] })
        return
      }
      case 'extension/log':
        if (event.level === 'error') this.infoNotice('error', event.message)
        return
      case 'plugin/review': {
        if (this.#reviewsClosed.get(event.pluginId) === event.manifestDigest) return
        const open = this.#snapshot.pluginReview
        if (open?.pluginId === event.pluginId && open.manifestDigest === event.manifestDigest) return
        this.#patch({ pluginReview: { pluginId: event.pluginId, name: event.name, source: event.source, manifestDigest: event.manifestDigest } })
        return
      }
    }
  }

  readonly #gitRecordListeners = new Set<() => void>()
  onGitRecordChange(listener: () => void): () => void { this.#gitRecordListeners.add(listener); return () => this.#gitRecordListeners.delete(listener) }
  #notifyPublication(event: AgentEvent): void {
    const published = event.type === 'item/completed' ? [event.item] : event.type === 'turn/completed' ? event.turn.items : []
    if (published.some(item => item.type === 'publication' && (item.reference.kind === 'branch' || item.reference.kind === 'pullRequest'))) for (const listener of this.#gitRecordListeners) listener()
  }
  /**
   * An answer came into a conversation this window shows. The desk is told so while somebody is here, and how long ago
   * they used the window: unless they wrote from a phone since, their phones get no alert about it.
   */
  #answerShown(at: string): void {
    const idleMs = personIdleMs()
    if (idleMs !== null) void this.transport.request('app/looking', { at, idleMs }).catch(() => { /* The alert goes out, as it would with nobody here. */ })
  }
  #onEvent(runtime: RuntimeId, event: AgentEvent): void {
    this.#noteTold(runtime, event)
    if (event.type === 'session/closed' || event.type === 'session/detached') this.#retainMovedFolderSession(sessionKey(runtime, event.sessionId), false)
    this.#notifyPublication(event)
    if (event.type === 'turn/completed' && sessionVisible(this.#snapshot, sessionKey(runtime, event.sessionId))) {
      this.#markedUnread.delete(String(sessionKey(runtime, event.sessionId)))
      void this.transport.request('session/opened', { runtime, sessionId: event.sessionId }).catch(error => this.resultNotice('error', describe(error)))
      this.#answerShown(`chat:${runtime}:${event.sessionId}`)
    }
    if (this.#snapshot.retries.size > 0 && !(event.type === 'error' && event.error.retrying)) this.#endRetry(runtime, event)
    if (event.type === 'approval/requested') {
      const key = sessionKey(runtime, event.approval.sessionId)
      if (this.#snapshot.approvals.some((entry) => entry.key === key && entry.approval.id === event.approval.id)) return
      this.#expiredApprovals.delete(JSON.stringify([key, event.approval.id]))
      this.#patch({ approvals: [...this.#snapshot.approvals, { key, approval: event.approval }] })
      // The approval dialog lives inside the conversation pane. If that pane
      // is hidden behind an expanded tool, an agent is now waiting on a
      // person who cannot see the question — the zoom ends, the reading does
      // not (the tool pane stays where it was).
      const layout = this.#snapshot.layout
      const shown = conversationPane(layout)
      if (layout.expanded !== null && shown && sessionOf(shown) === key) {
        this.#setLayout(collapseIn(layout))
      }
      return
    }
    if (event.type === 'approval/resolved') {
      const key = sessionKey(runtime, event.sessionId)
      if (event.resolution.outcome !== 'decided') {
        const token = JSON.stringify([key, event.approvalId])
        this.#expiredApprovals.add(token)
        if (this.#expiredApprovals.size > 2000) this.#expiredApprovals.delete(this.#expiredApprovals.values().next().value!)
        // Only a request the agent stopped waiting for says so in the Inbox: a
        // stop the person made, or an answer from another client, is not news.
        // Nor is one dropped beside a request they declined: its step says so.
        if (event.resolution.outcome === 'expired' && !event.resolution.besideDecline) {
          const pending = this.#snapshot.approvals.find(entry => entry.key === key && entry.approval.id === event.approvalId)?.approval
          const title = pending?.type === 'permission' && pending.networkAccess
            ? `Expired · Access ${networkDestination(pending.networkAccess)}` : pending && asksQuestion(pending) ? 'Question expired' : 'Approval expired'
          const name = labelInWindow(this.#snapshot, runtime, event.sessionId) ?? 'Conversation'
          const at = Date.now()
          this.#whenInboxReady(() => this.keep({
            id: `expired:${token}`, title, body: APPROVAL_EXPIRED, at, tone: 'warning',
            from: { runtime, sessionId: event.sessionId, name },
          }))
        }
      }
      this.#patch({
        approvals: this.#snapshot.approvals.filter(
          (entry) => !(entry.key === key && entry.approval.id === event.approvalId),
        ),
      })
      return
    }
    if (event.type === 'limits/updated') {
      this.#patch({ limits: event.limits })
      return
    }
    if (event.type === 'runtime/options') {
      if (event.runtime === this.#snapshot.activeRuntime) this.#patch({ runtimeOptions: event.options })
      return
    }
    if (event.type === 'account/loginCompleted') {
      const current = this.#snapshot.logins[event.runtime] ?? null
      if (event.loginId) {
        for (const early of this.#loginStarts.get(event.runtime) ?? []) {
          if (!early.has(event.loginId)) early.set(event.loginId, event)
        }
      }
      if (event.reason === 'wait-expired' && !event.success && current?.outcome.type === 'pending' && event.loginId === current.start.loginId) {
        this.#setLogin(event.runtime, null)
        this.resultNotice('info', 'Stopped waiting. The agent may still finish signing in.')
        return
      }
      const login = applyLoginCompleted(current, event)
      if (login !== current) this.#setLogin(event.runtime, login)
      // Signing in changes what the runtime can do — models, limits, history —
      // not just who it says you are, so the whole runtime view is re-read.
      if (event.success) {
        this.#noteSignedIn(event.runtime, true)
        this.#accountChanged(event.runtime)
      }
      return
    }
    if (event.type === 'account/loginAwaitsCode') {
      const current = this.#snapshot.logins[event.runtime] ?? null
      const login = applyLoginAwaitsCode(current, event)
      if (login !== current) this.#setLogin(event.runtime, login)
      return
    }
    if (event.type === 'account/changed') {
      this.#accountChanged(event.runtime, event.background)
      // A sign-in is exactly what moves a candidate from passed over to taken.
      if (this.#agentsRequested) void this.loadAgentPlans()
      return
    }
    if (event.type === 'catalog/changed') {
      this.#forgetStartModels(event.runtime)
      // Live sessions re-declare through `session/options`; the draft is ours
      // to re-ask for, keeping whatever the user had picked where it still fits.
      // The settings catalogue is re-read too: an agent that declares its
      // models and commands only once a session exists fills those pages
      // after they were first opened, and they must not stay empty.
      if (event.runtime === this.#snapshot.activeRuntime) {
        void this.loadDraftOptions()
        void this.loadCatalogue()
      }
      return
    }
    if (event.type === 'notice') {
      const surface = classifyNotice(event)
      if (surface === 'inbox') { this.#keepInfo(event, runtime); return }
      if (surface === 'toast') { this.resultNotice(event.level, event.message); return }
      // Conversation information folds below, through the shared transcript reducer.
    }
    if (event.type === 'error') {
      if (!event.sessionId) {
        this.#patch({ fatal: event.error })
        this.infoNotice('error', event.error.message)
      }
      // Credit and auth failures change what the whole app can do, so refresh
      // the runtime view rather than only showing a toast.
      if (!event.error.retrying && (event.error.code === 'credits' || event.error.code === 'auth')) {
        void this.refreshRuntime()
      }
      if (!event.error.retrying && event.error.code === 'auth') this.#noteSignedIn(runtime, false)
      if (!event.sessionId) return
      if (event.error.retrying) {
        this.#patch({ retries: new Map(this.#snapshot.retries).set(sessionKey(runtime, event.sessionId), event.error.retry ?? {}) })
        return
      }
    }
    // Native agents can announce their own title after their first answer.
    // In a linked conversation the index publishes the original entry's name.
    if (event.type === 'session/started' || event.type === 'session/title') {
      const key = sessionKey(runtime, event.type === 'session/started' ? event.session.id : event.sessionId)
      const first = this.#snapshot.conversationLineages.get(key)?.segments[0]
      const continuation = first && segmentKey(first) !== key
      if (event.type === 'session/started') {
        const prior = continuation ? this.#snapshot.sessions.get(key) : null
        this.#setSession(prior ? titledAs({ ...event.session, preview: prior.preview }, prior) : event.session)
        return
      }
      if (continuation) return
    }
    if (event.type === 'session/tasks') {
      const key = sessionKey(runtime, event.sessionId)
      const tasks = new Map(this.#snapshot.tasks)
      if (event.tasks.length === 0) tasks.delete(key)
      else tasks.set(key, orderTasks(event.tasks))
      this.#patch({ tasks })
      return
    }
    if (event.type === 'session/queue') {
      const key = sessionKey(runtime, event.sessionId)
      const queues = new Map(this.#snapshot.queues)
      if (event.queue.messages.length === 0 && !event.queue.unconfirmedSend) queues.delete(key)
      else queues.set(key, event.queue)
      this.#patch({ queues })
      return
    }

    const target = 'sessionId' in event ? event.sessionId : undefined
    if (!target) return
    // A conversation that closed or failed before its first turn shows that, not "Starting the session…".
    if (event.type === 'session/closed' || event.type === 'error') this.#dropFirstSend(sessionKey(runtime, target))
    // Taken by an agent that then went without a word: it is not on its way any more.
    if (event.type === 'session/closed' || event.type === 'session/detached' || event.type === 'error') this.#dropWaitingSend(sessionKey(runtime, target))
    // A later turn that answers overtakes “stopped before answering”; one not yet answered still says “started”.
    if (event.type === 'turn/completed' && event.turn.status === 'completed' && !this.#announcedStarts.has(sessionKey(runtime, target))) {
      this.withdrawNotice(`started:${sessionKey(runtime, target)}`)
    }
    if (this.#announcedStarts.size > 0) {
      const key = sessionKey(runtime, target)
      if ((event.type === 'error' && !event.error.retrying) || (event.type === 'turn/completed' && event.turn.status === 'failed')) this.#sayStartFailed(key)
      else if (event.type === 'turn/completed' || event.type === 'session/closed') this.#announcedStarts.delete(key)
    }
    const existing = this.#snapshot.sessions.get(sessionKey(runtime, target))
    if (!existing) {
      if (event.type === 'session/closed') this.#pendingConversationNotices.delete(runtime, target)
      else this.#pendingConversationNotices.keep(runtime, event)
      return
    }
    const next = reduceSession(existing, event)
    // A streamed piece already sits in the one item it belongs to, and the rest
    // of the body is what this window held. Merging the two again walked the
    // whole history for every piece, so a long conversation answered slowly.
    if (next !== existing) this.#setSession(next, event.type === 'item/delta' && existing.itemsLoaded && 'piece')
    if (event.type === 'turn/completed') this.#noteModelOutcome(runtime, next, event.turn)
    if (event.type === 'session/options' && Object.keys(this.#draftsByRuntime[runtime] ?? {}).length > 0) {
      void this.newSessionDefaultsFor(runtime).catch(error => this.#tellDraftOptionsFailure(runtime, error, 'live'))
    }
  }

  /**
   * The models each agent has finished a turn on, newest last, kept so a new
   * session never opens on a model that cannot be used. A model is saved as
   * the next session's default the moment it is picked, before anyone knows
   * it works. Only a failure that names the model itself (`modelUnavailable`,
   * never a bad key, a dropped connection or a spent quota) demotes it, and
   * only when it has never finished a turn: a pick that has worked is the
   * person's, and stays. The default then moves to the newest model that did
   * finish one and is still in the agent's catalogue, or goes back to the
   * agent's own.
   */
  #completedModels: Record<string, readonly string[]> = {}
  #noteModelOutcome(runtime: RuntimeId, session: Session, turn: Pick<Turn, 'status' | 'error' | 'model'>): void {
    const model = turn.model ?? sessionModel(session)
    if (!model) return
    const done = this.#completedModels[runtime] ?? []
    if (turn.status === 'completed') {
      if (done.at(-1) === model) return
      this.#completedModels = { ...this.#completedModels, [runtime]: [...done.filter((one) => one !== model), model].slice(-12) }
      const patch = { completedModels: this.#completedModels }
      this.#draftWrite = this.#draftWrite.then(() => this.#writePreference(patch, 'The models that worked', false))
      return
    }
    if (turn.status !== 'failed' || turn.error?.code !== 'modelUnavailable') return
    if (this.#draftsByRuntime[runtime]?.['model'] !== model || done.includes(model)) return
    const catalogue = this.#draftOptionsByRuntime[runtime]?.find((one) => one.id === 'model')
    const known = catalogue?.type === 'select' ? new Set(catalogue.choices.map((choice) => String(choice.value))) : null
    const worked = [...done].reverse().find((one) => one !== model && known?.has(one))
    if (worked) void this.setNewSessionDefault(runtime, 'model', worked)
    else void this.clearNewSessionDefault(runtime, 'model')
  }

  /** Whether another try is the way on after a refusal: true once somebody signed in or saved a key, false once that is undone. */
  #noteSignedIn(runtime: RuntimeId, signedIn: boolean): void {
    if (this.#snapshot.signedInSince.has(runtime) === signedIn) return
    const signedInSince = new Set(this.#snapshot.signedInSince)
    if (signedIn) signedInSince.add(runtime)
    else signedInSince.delete(runtime)
    this.#patch({ signedInSince })
  }

  /** A retry is over once its turn goes on or ends, whichever word of that comes first. */
  #endRetry(runtime: RuntimeId, event: AgentEvent): void {
    // What counts as the agent getting through is the rule the desk records a lost connection by.
    const goesOn = agentAnswered(event) || event.type === 'turn/started' || event.type === 'turn/completed' || event.type === 'error' ||
      event.type === 'session/closed' || event.type === 'session/detached' ||
      event.type === 'session/status' && event.status.type !== 'active'
    if (!goesOn) return
    const id = event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : undefined
    const key = id ? sessionKey(runtime, id) : null
    if (!key || !this.#snapshot.retries.has(key)) return
    const retries = new Map(this.#snapshot.retries)
    retries.delete(key)
    this.#patch({ retries })
  }

  /** Newer history reads supersede older replies, including a clear after search. */
  #historyRequestId = 0
  #historyPageRequestId = 0
  #historyQuery = ''
  #historyCursor: string | null = null
  #historyCapacity = 50
  #sessionPinsRevision = 0
  #historyLoaded = false
  #historyRetry: ReturnType<typeof setTimeout> | null = null
  #historyRetryDelay = ACCOUNT_RETRY_FIRST_MS
  #deskWorkedCheck: Promise<void> | null = null
  #deskWorkedRetry: ReturnType<typeof setTimeout> | null = null
  #deskWorkedRetryDelay = ACCOUNT_RETRY_FIRST_MS
  #historyRows: readonly SessionSummary[] = []
  #historyAgent: RuntimeId | null = null
  readonly #historyRemovedRuntimes = new Set<RuntimeId>()
  #historyPageFirstCursor: string | null | undefined = undefined
  #historyPageChanges: Map<SessionKey, SessionSummary | null> | null = null
  readonly #pendingHistoryQuiet = new Set<Map<SessionKey, number | null>>()
  #historyPageRemovedRuntimes: Set<RuntimeId> | null = null
  readonly #historyExcluded = new Set<SessionKey>()

  readonly #pendingConversationNotices = new PendingConversationNotices()

  /** What was told of a conversation while an answer about it was on its way. `turns`: true for one that started since. */
  readonly #toldMeanwhile = new Map<SessionKey, Set<{ readonly fields: Set<keyof Session>; readonly turns: Map<string, boolean> }>>()

  #noteTold(runtime: RuntimeId, event: AgentEvent): void {
    if (this.#toldMeanwhile.size === 0 || !('sessionId' in event) || !event.sessionId) return
    const field: keyof Session | null = event.type === 'session/status' || event.type === 'session/closed' || event.type === 'session/detached' || event.type === 'error' ? 'status'
      : event.type === 'usage/updated' ? 'usage' : event.type === 'session/title' ? 'title' : event.type === 'session/settings' ? 'settings'
      : event.type === 'session/options' ? 'options' : event.type === 'session/memory' ? 'memory' : event.type === 'session/goal' ? 'goal' : null
    const turn = 'turn' in event ? event.turn.id : 'turnId' in event ? event.turnId : null
    for (const told of this.#toldMeanwhile.get(sessionKey(runtime, event.sessionId)) ?? []) {
      if (field) told.fields.add(field)
      if (turn) told.turns.set(turn, event.type === 'turn/started' || told.turns.get(turn) === true)
    }
  }

  /**
   * Asks for a conversation that may go on before the answer lands: a message sent while it is still opening. The answer
   * can be older than what was told meanwhile, so that stays.
   */
  async #answerAbout<T extends Session>(key: SessionKey, ask: () => Promise<T>): Promise<T> {
    const told = { fields: new Set<keyof Session>(), turns: new Map<string, boolean>() }, asking = this.#toldMeanwhile.get(key) ?? new Set()
    this.#toldMeanwhile.set(key, asking.add(told))
    try {
      const answer = await ask(), held = this.#snapshot.sessions.get(key)
      if (!held || (told.fields.size === 0 && told.turns.size === 0)) return answer
      const kept = { ...answer, ...Object.fromEntries([...told.fields].filter(field => held[field] !== undefined).map(field => [field, held[field]])) }
      const next = told.fields.has('title') && held.title !== undefined ? titledAs(kept, held) : kept
      if (!answer.itemsLoaded) return next
      const ours = new Map(held.turns.filter(turn => told.turns.has(turn.id)).map(turn => [turn.id, turn]))
      const turns = answer.turns.map(turn => { const mine = ours.get(turn.id); return mine && turnHolds(mine, turn) ? mine : turn })
      return { ...next, turns: [...turns, ...[...ours.values()].filter(turn => told.turns.get(turn.id) && !answer.turns.some(other => other.id === turn.id))] }
    } finally {
      asking.delete(told)
      if (asking.size === 0) this.#toldMeanwhile.delete(key)
    }
  }

  /** `reconciled`: the body is already built on the held one, so it is put in place without the read merge. A `piece` of an item is no new copy. */
  #setSession(session: Session, reconciled: boolean | 'piece' = false): void {
    this.#transcriptChange++
    this.#transcriptAuthority.delete(sessionKey(session.runtime, session.id))
    this.#transcriptReceipts.delete(sessionKey(session.runtime, session.id))
    this.#transcriptTouches.set(sessionKey(session.runtime, session.id), ++this.#transcriptClock)
    session = this.#pendingConversationNotices.apply(session)
    const sessions = new Map(this.#snapshot.sessions)
    const key = sessionKey(session.runtime, session.id)
    const existing = sessions.get(key)
    if (session.folderBinding === undefined && existing?.folderBinding !== undefined &&
        (existing.cwd === session.cwd || existing.folderBinding?.path === session.cwd)) {
      session = { ...session, folderBinding: existing.folderBinding }
    }
    // A read is folded into what is on screen, never swapped for it: a resume
    // carries metadata but no transcript, and a read taken while a turn is
    // running knows less about that turn than this window does — it watched it
    // stream. Reopening a working conversation goes through here.
    const read = existing?.archived !== undefined && session.archived === undefined
      ? { ...session, archived: existing.archived }
      : session
    const next = existing && !reconciled ? mergeRead(existing, read) : read
    sessions.set(key, next)
    this.#patch({ sessions })
    if (reconciled !== 'piece' && next.itemsLoaded && next.turns !== existing?.turns) this.#settleMissing(key, next.turns, existing?.turns ?? [])
  }

  /**
   * Applies a change and derives the focused conversation from the layout.
   * The snapshot is replaced at once — `getSnapshot` is always current — but
   * subscribers are woken once per frame, which is what keeps three streaming
   * conversations from re-rendering the window hundreds of times a second.
   */
  #patch(patch: Partial<AppSnapshot>, options?: { preserveSessionMembership?: boolean }): void {
    const next = { ...this.#snapshot, ...patch }
    if (next.activeRuntime !== this.#snapshot.activeRuntime) {
      // Invalidate on departure, even if the next catalogue hasn't issued its route read yet.
      this.#routeRead++
      next.routes = []
      next.draftRouteId = null
    }
    // Every write of a runtime's health passes here, so this is where a start is seen.
    if (next.healthByRuntime !== this.#snapshot.healthByRuntime) {
      for (const [id, health] of Object.entries(next.healthByRuntime) as [RuntimeId, RuntimeHealth][]) {
        if ((health.state !== 'starting' && health.state !== 'ready') || this.#snapshot.healthByRuntime[id]?.state === health.state) continue
        const held = { ...next.accountsByRuntime }
        this.#holdFromBefore(held, id)
        next.accountsByRuntime = held
      }
    }
    if (patch.agents) {
      // Folder-specific seats survive a fresh roster only for the very same definition.
      next.agentPlans = next.agentsProject === this.#snapshot.agentsProject ? checkedAgentPlans(patch.agents, next.agentPlans) : new Map()
    }
    if (next.adjacentSession && (fixedSubject(next.workbench.main) !== next.adjacentSession.subject ||
      !sameDestination(this.#snapshot.workbench.navigation.current, next.workbench.navigation.current))) {
      this.#adjacentGeneration++
      this.#adjacentRelease?.()
      this.#adjacentRelease = null
      next.adjacentSession = null
    }
    const navigation = availableDestinationHistory(next.workbench.navigation, () => {
      const view = focusedPane(next.workbench.main).view
      return destinationOf(view.kind === 'conversation' || view.kind === 'room' ? view : { kind: 'conversation', session: null })
    }, next.leadAvailable)
    if (navigation !== next.workbench.navigation) next.workbench = { ...next.workbench, navigation }
    // A first message is pending only until its conversation shows it — a
    // turn holding the message, or one that has finished — or can no longer
    // show one: the conversation was closed or removed, it failed, or it ran
    // and went quiet again with nothing to show. Each of those has its own
    // word in the pane; "Starting the session…" never outlasts them.
    //
    // A turn the agent has only opened is not enough: it arrives before its
    // message does, and with nothing in it the pane fell back to the empty
    // welcome, so the message sent vanished while the turn ran and came back
    // only with the transcript (mara-47).
    if (patch.sessions && next.firstSends.size > 0) {
      const arrived = [...next.firstSends.keys()].filter(key => {
        const session = next.sessions.get(key)
        if (!session || session.status.type === 'error') return true
        if (session.turns.some(turn => !isNoticeTurn(turn)
          && (turn.status !== 'inProgress' || turn.items.some(item => item.type === 'userMessage')))) return true
        return session.status.type === 'idle' && this.#snapshot.sessions.get(key)?.status.type === 'active'
      })
      if (arrived.length > 0) {
        const firstSends = new Map(next.firstSends)
        for (const key of arrived) firstSends.delete(key)
        next.firstSends = firstSends
      }
    }
    if (patch.sessions && (this.#sending.size > 0 || next.waitingSends.size > 0)) {
      const waitingSends = new Map(next.waitingSends)
      for (const [key, mine] of this.#sending) if (this.#endsEarlier(key, next.sessions)) waitingSends.set(key, mine)
      for (const [key, { after }] of waitingSends) {
        const session = next.sessions.get(key)
        if (!session || session.status.type === 'error' || session.turns.some(turn => !after.has(String(turn.id)) && !isNoticeTurn(turn)
          && (turn.status !== 'inProgress' || turn.items.some(item => item.type === 'userMessage')))
          || session.status.type === 'idle' && this.#snapshot.sessions.get(key)?.status.type === 'active') waitingSends.delete(key)
      }
      if (waitingSends.size > 0 || next.waitingSends.size > 0) next.waitingSends = waitingSends
    }
    next.inbox = this.#teamInbox.reconcile(next, this.#snapshot)
    next.foldersGone = roomFoldersGone(next.foldersGone, this.#snapshot.teams, patch.teams)
    if (patch.windowMode !== undefined || patch.workbench !== undefined) {
      next.workbench = settleConversationTool(next.workbench, effectiveWindowMode(next.windowMode, next.workbench) === 'editor')
      next.detailsTab = visibleInspector(next.workbench)
    }
    // Whether the sidebar can have a column follows the window and the docks,
    // so it is settled here, where both change, rather than by each caller —
    // and again below if this method rewrites the workbench itself.
    const settleNarrow = (): void => {
      const narrowWindow = sidebarCannotHaveColumn(next.workbench, next.windowWidth)
      if (narrowWindow !== next.narrowWindow) {
        next.narrowWindow = narrowWindow
        next.sidebarFloating = false
      }
    }
    if (patch.windowWidth !== undefined || next.workbench !== this.#snapshot.workbench) settleNarrow()
    // The focused conversation: the focused pane's, or — when a tool pane has
    // focus — the conversation it belongs to, so the composer's commands and
    // the details column stay on the work the tool was opened for.
    // A docked conversation wins while it holds the focus: clicking into a
    // transcript on the right edge has to move the sidebar's highlight, the
    // window title and what ⌘K acts on, or the panel is a transcript you can
    // read and nothing else.
    const docked = next.workbench.focus ? viewAt(next.workbench, next.workbench.focus) : null
    const pane = focusedPane(next.layout)
    const activeSessionKey =
      (docked?.kind === 'conversation' ? docked.session : null) ??
      sessionOf(pane) ??
      (pane.view.kind === 'terminal' ? (pane.view.session ?? null) : null) ??
      panes(next.layout.root).map(sessionOf).find((key) => key !== null) ??
      null
    next.navCanBack = next.workbench.navigation.back.length > 0
    next.navCanForward = next.workbench.navigation.forward.length > 0
    if (next.sidebarFloating && patch.sidebarFloating === undefined
      && !sameDestination(this.#snapshot.workbench.navigation.current, next.workbench.navigation.current)) next.sidebarFloating = false
    /* Nor is it ever open and hidden at once: a panel given the whole window
       puts it away. Left open, it moved focus and came out from under `inert`
       while nothing was drawn, and the next ⌘B only closed it. */
    if (next.sidebarFloating && !areaVisible(next.workbench, 'sidebar')) next.sidebarFloating = false
    /* And a panel the sidebar was given the room for goes when the sidebar
       goes. Expanded, it is the only area drawn, and put away with the
       sidebar — the dim, ⌘B, the window narrowing — it left a window with
       nothing on it and no control, ⌘B the only way back, which a phone does
       not have. */
    const outlived = next.workbench.zoom?.area === 'sidebar' && sidebarPlacement(next) === 'away'
    if (outlived) {
      next.workbench = unzoomIn(next.workbench)
      next.detailsTab = visibleInspector(next.workbench)
      // The unzoom changes what the predicate reads: a zoom answered "no
      // right panel to fit" and the panel is now drawn beside the sidebar.
      settleNarrow()
    }
    next.activeSessionKey = activeSessionKey
    // A hand-off belongs to the draft it was handed to, and the draft is the
    // main area's conversation pane: once that shows a conversation — the
    // draft sent, or another one opened — it has served. Not whichever
    // conversation holds the focus: a docked one taking it is not the draft
    // being sent, and must not clear what the draft carries.
    const inFront = panes(next.layout.root).map(sessionOf).find((key) => key !== null) ?? null
    if (inFront && next.draftHandoff && !patch.draftHandoff) next.draftHandoff = null
    // So does the place it was to start in — it is now the session's fact,
    // and the header says it. A switch of workspace ends it too: a worktree
    // armed for one repository would be cut from a folder the window left.
    if (inFront && next.draftPlace && !patch.draftPlace) next.draftPlace = null
    const folderChanged = 'workspace' in patch && next.workspace?.path !== this.#snapshot.workspace?.path
    const agentsFolderChanged = 'workspace' in patch && !sameAgentsWorkspace(this.#snapshot.workspace, next.workspace)
    if (agentsFolderChanged && next.agents) next.agentsStale = true
    if (folderChanged && !('draftPlace' in patch)) {
      next.draftPlace = this.#rememberedPlace(next.workspace)
    }
    this.#followDraftTrees(next)
    // Only a saved project keeps a choice: one removed (here or in another
    // window) and added again starts asking.
    if (patch.workspaces && !('approvalsAllowFolders' in patch)) {
      const listed = new Set(next.workspaces.map((one) => one.path))
      if ([...next.approvalsAllowFolders].some((one) => !listed.has(one))) {
        next.approvalsAllowFolders = new Set([...next.approvalsAllowFolders].filter((one) => listed.has(one)))
      }
    }
    // A pick made for a draft with no project stays with the folder it was made in.
    if (folderChanged && !('draftApprovalsPick' in patch)) next.draftApprovalsPick = null
    next.draftApprovals = draftApprovalsOf(next)
    next.draftCarried = draftCarriedOf(next)
    next.activeSessionId =
      activeSessionKey && splitSessionKey(activeSessionKey).runtime === next.activeRuntime
        ? splitSessionKey(activeSessionKey).id
        : null
    const membershipUnchanged = options?.preserveSessionMembership && patch.sessions &&
      patch.sessions.size === this.#snapshot.sessions.size && [...patch.sessions.keys()].every(key => this.#snapshot.sessions.has(key))
    if (patch.sessions && !membershipUnchanged && this.#snapshot.layout === next.layout) {
      // A conversation that vanished from the host leaves its pane empty
      // rather than pointing at nothing.
      next.layout = prune(next.layout, (key) => next.sessions.has(key) || this.#snapshot.loadingSessions.has(key))
    }
    if (next.layout !== this.#snapshot.layout || next.workbench !== this.#snapshot.workbench || next.teams !== this.#snapshot.teams ||
        next.queues !== this.#snapshot.queues || next.tasks !== this.#snapshot.tasks || next.approvals !== this.#snapshot.approvals ||
        next.listPrefs !== this.#snapshot.listPrefs || next.loadingSessions !== this.#snapshot.loadingSessions ||
        next.draftHandoff !== this.#snapshot.draftHandoff || next.planEdits !== this.#snapshot.planEdits) this.#transcriptChange++
    this.#snapshot = next
    // Both a fresh list and a live update can settle an install.
    if (patch.plugins) this.#withdrawSettledPluginStarts(patch.plugins)
    // A requested roster follows every folder transition, including the native picker and No folder.
    if (agentsFolderChanged && this.#agentsRequested) void this.loadAgents()
    // Remembered like any change of layout, unless it came through
    // `#setWorkbench`, which remembers what this settles on itself.
    if (outlived && patch.workbench === undefined) this.#keepWorkbench(next.workbench)
    if (this.#staying.size > 0 || this.#leftUnopened.size > 0) this.#settleUnopened()
    if (this.#noticeWatches.size > 0) this.#checkNoticeWatches()
    this.#wake()
  }

  #notify = (): void => {
    for (const listener of this.#listeners) listener()
  }

  #wake = coalesce(this.#notify)
}

/** A new host's first capture supersedes cached state carried through the reconnect. */
const compareTeamCapture = (next?: TeamSnapshotOrder, current?: TeamSnapshotOrder): number | undefined =>
  !next ? undefined : next.epoch === current?.epoch ? next.sequence - current.sequence : 1

/** A full wire view from an older host can also be the echo of a read mark. */
const sameGoalExceptMarks = (current: GoalView, next: GoalView): boolean => {
  const { lastSeenAt: _seen, readyAt: _ready, ...currentView } = current
  const { lastSeenAt: _nextSeen, readyAt: _nextReady, ...nextView } = next
  return sameWireValue(currentView, nextView)
}

/** Wire objects are unordered, while arrays (including members and board rows) retain their order. */
const sameWireValue = (left: unknown, right: unknown): boolean => {
  if (left === right) return true
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length && left.every((item, index) => sameWireValue(item, right[index]))
  }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || Array.isArray(right)) return false
  const entries = Object.entries(left)
  const other = right as Record<string, unknown>
  return entries.length === Object.keys(other).length && entries.every(([key, value]) => Object.hasOwn(other, key) && sameWireValue(value, other[key]))
}

/** A seat belongs to the source file the host actually weighed. */
const checkedAgentPlans = (roster: readonly AgentEntry[], plans: ReadonlyMap<string, SeatPlan>): ReadonlyMap<string, SeatPlan> => {
  const checked = new Map<string, SeatPlan>()
  for (const entry of roster) {
    const plan = plans.get(entry.id)
    if (plan?.id === entry.id && matchesAgentDefinition(entry, plan.identity)) checked.set(entry.id, plan)
  }
  return checked.size === plans.size ? plans : checked
}

/** What a terminal pane is told about its process. */
export type TerminalNotification = Extract<
  WireNotification,
  { method: 'terminal/output' } | { method: 'terminal/exited' }
>

/** Agents apply entries in order; a model must precede its dependent picks. */
const modelFirstValues = (
  values: Readonly<Record<string, OptionValue>>,
  options: readonly ConfigOption[],
): Readonly<Record<string, OptionValue>> => {
  const models = new Set(options.filter((one) => one.category === 'model').map((one) => one.id))
  const entries = Object.entries(values)
  return Object.fromEntries([...entries.filter(([id]) => models.has(id)), ...entries.filter(([id]) => !models.has(id))])
}

/**
 * The picks that actually landed: the ones the runtime's fresh list agrees
 * with. Anything else was refused or has no control on the model now chosen,
 * and keeping it stored only re-sends it on the next question.
 *
 * A runtime that declared nothing is not a runtime that refused everything.
 * Several only describe their controls once a session exists, and answer this
 * question with an empty list; the picks still travel with `session/create`
 * and are honoured there. Silence is read as silence.
 */
const kept = (
  asked: Readonly<Record<string, OptionValue>>,
  options: readonly ConfigOption[],
  previous: readonly ConfigOption[] = [],
): Readonly<Record<string, OptionValue>> => {
  const rejected = new Set(staleDefaults(asked, options, previous).map((one) => one.id))
  return modelFirstValues(Object.fromEntries(Object.entries(asked).filter(([id]) => !rejected.has(id))), options)
}

/** The `(runtime, sessionId)` pair a session-scoped wire method takes. */
const address = (key: SessionKey): { runtime: RuntimeId; sessionId: SessionId } => {
  const { runtime, id } = splitSessionKey(key)
  return { runtime, sessionId: id }
}

/**
 * The host's pin list, in the window's key spelling. The host and paired phones
 * spell a pin `runtime:id`; the window compares `sessionKey` values. Runtime ids
 * carry no colon and session ids may, so only the first colon separates them.
 * Anything but a list is `null`, so the caller keeps the pins it has.
 */
const pinsFromHost = (pins: unknown): string[] | null => Array.isArray(pins)
  ? pins.filter((pin): pin is string => typeof pin === 'string').map(pin => {
    if (pin.includes('\u0000')) return pin
    const at = pin.indexOf(':')
    return at > 0 ? String(sessionKey(pin.slice(0, at), pin.slice(at + 1))) : pin
  })
  : null

export const heldConversationNotice = (key: SessionKey): string => `held:${key}`

/** The subject of a refusal to remove a worktree that says what to do first, by its folder. */
export const worktreeNotice = (path: string): string => `worktree:${path}`

/** The subject of asking for another review: it is about the dialog that shows the review, and goes with it. */
export const worktreeReviewNotice = (path: string): string => `worktree-review:${path}`

const resumeNotice = (key: SessionKey): string => `resume:${key}`
/** Something asked of a conversation that was refused over its folder. */
const refusedNotice = (key: SessionKey): string => `refused:${key}`
/** How the key of every message kept quietly under `subject` begins, whatever it says. */
const quietKeys = (subject: string): string => `${contentKeyFor('info', 'app:background', [subject]).slice(0, -1)},`

const FOLDER_SUBJECT = 'project-folder:'
const FOLDER_UNVERIFIED = 'The project folder could not be verified. Open the intended folder again.'
/** Only for a refusal of exactly `path`: one that names no folder of its own has no subject, and nothing settles it. */
const folderNotice = (path: string): string => `${FOLDER_SUBJECT}${path}`

type ContinueInCopy = (onSent?: () => void) => void
type QueueRefusal = (message: string, copy?: ContinueInCopy) => void

/**
 * A conversation that could not be opened because something else has it.
 *
 * The host names this failure on the wire precisely so the interface does not
 * have to recognise a sentence; see `rejectionFor`.
 */
const isHeldElsewhere = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: unknown }).code === 'sessionBusy'

/** A conversation its agent keeps in its archive, refused until it is taken out. */
const isArchivedByAgent = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: unknown }).code === 'sessionArchived'

/**
 * A conversation whose folder is no longer on the machine.
 *
 * Read off the code for the reason `isHeldElsewhere` is: the sentence is the
 * agent's and may be improved, and this is the one *gone* with somewhere to
 * go afterwards. Named on the wire by the adapter and kept across the host by
 * `session/resume`; before that this arrived as a plain error and could only
 * have been recognised by its English.
 */
const isFolderGone = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: unknown }).code === 'sessionFolderGone'

/**
 * What an undo or a redo came to.
 *
 * `unrecoverable` is the one refusal with a way out: the turn holds a deletion
 * the agent recorded no content for, and everything else in it could still be
 * put back if asked (#237). `partial` means the host changed at least one file
 * before refusing, so the card must stay available to finish or reverse it.
 */
export interface TurnUndo {
  readonly done: boolean
  readonly unrecoverable: boolean
  readonly partial: boolean
}

/** The subject of a warning that a plugin was installed but did not start, before the plugin's id. */
const PLUGIN_START_SUBJECT = 'plugin-start:'
const LEGACY_PLUGIN_START_WARNING = /^toast:warning:(.+?) (?:installed(?: for this project)?|updated(?: (?:to|from) .+?)?), but not started\. /s

/** The subject of a toast about one agent's new-session options (`#tellDraftOptionsFailure`). */
const DRAFT_OPTIONS_SUBJECT = 'draft-options:'
const draftOptionsSubject = (runtime: RuntimeId): string => `${DRAFT_OPTIONS_SUBJECT}${runtime}`

/** The transport's word for a request cut short because the agent under it was stopped: abandoned, not failed. */
const STOPPED_UNDER_IT = /^The agent was stopped\.?$/

const describe = (error: unknown): string => {
  const said = error instanceof Error ? error.message : String(error)
  // The wire validator speaks in field paths — "message.params.decision.type:
  // expected string, got undefined" — which is a developer's sentence about a
  // HarnessDesk bug, not something the person can act on. They get told it
  // plainly; the field path goes to the console for whoever can fix it.
  if (/^message\.(params|result|error)\b/.test(said)) {
    console.error(`HarnessDesk internal error: ${said}`)
    return 'HarnessDesk hit an internal error; details are in the log.'
  }
  // Codex refusing its own stored thread — a rollout saved by a newer build
  // ("unknown variant …"). The person needs the consequence, not the parser's
  // complaint; the raw sentence goes to the console for whoever debugs it.
  if (/failed to deserialize stored thread/i.test(said)) {
    console.error(`Codex could not load a stored thread: ${said}`)
    return 'Codex could not load this conversation — it was saved by a newer Codex version. What could be recovered is shown read-only; start a new session to continue the work.'
  }
  return said
}

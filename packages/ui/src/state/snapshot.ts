import { DEFAULT_DIFF_PREFS, type DiffPrefs } from '../editor'
import { DEFAULT_TEXT_SIZE, type TextSize } from '../lib/text-size'
import type { BrowserTileMount } from '../lib/browser-tiles'
import type { UserContent } from '@harnessdesk/protocol'
import type {
  DeskFeatureState,
  HarnessDeskAccountStatus,
  HistoryImportState,
  AccountStatus,
  CapabilityContribution,
  PluginInstance,
  ProjectPlugins,
  PluginReloadState,
  ProposedApiState,
  PluginIndexState,
  PluginUpdatesResult,
  AgentEntry,
  AgentError,
  BackgroundTask,
  TurnRetry,
  PluginJob,
  Approval,
  BoardEvidence,
  ConfigOption,
  ConversationLineage,
  EditorDocument,
  FailedStart,
  MachineSeating,
  ModelInfo,
  NoticeLevel,
  OptionValue,
  RateLimits,
  ScanProgress,
  UsageReport,
  RuntimeHealth,
  RuntimeId,
  RuntimeInfo,
  RunsUnseen,
  SeatCandidate,
  SeatFix,
  SeatPlan,
  Session,
  SessionQueue,
  SkillInfo,
  SessionId,
  TurnId,
  SessionKey,
  SessionSummary,
  TeamState,
  SeatActivity,
  FindingRunView,
  FlowExecution,
  FlowRun,
  GoalView,
  Lane,
  LanePreferences,
  TriggerAttention,
  TriggerPreferences,
  Worktree,
  WorktreeMergeAsked,
  WorkspaceEntry,
  FrontDoorPreview,
  StartContext,
} from '@harnessdesk/protocol'

import type { AccountPrefsMap } from '../lib/accounts'
import type { AccountPoolMap } from '../lib/account-pool'

import type { Profile } from '../lib/profile'

import { DEFAULT_EDITOR_PREFS, type WindowMode, type EditorState, type EditorDocuments, type EditorLiveDocuments, type EditorLineTargets } from '../editor'

import type { GitColumnWidths } from '../lib/git-columns'

import type { FindingsListState } from '../lib/findings'

import type { Carry } from '../lib/handoff'

import { emptyNoticePolicy, type NoticePolicy } from '../lib/notice-policy'
import type { InboxEntry } from '../lib/inbox'
import type { PersonNotice } from '@harnessdesk/protocol'
import { DEFAULT_CARRY_ON, type CarryOnIncidentView, type CarryOnPolicy } from '@harnessdesk/protocol'

import type { PlanEdit } from '../lib/plan-edits'

import type { ConnectionStatus } from '../lib/transport'

import { emptyLayout, panes, type Layout } from './layout'
import type { RecoverableDraft } from './drafts'

/** The install dialog a changed manifest asks for: which plugin, from which folder, and the manifest it now has. */
export interface PluginReview {
  readonly pluginId: string
  readonly name: string
  readonly source: string
  readonly manifestDigest: string
}

/**
 * An Agent that could not be seated, and why each seat it would take could
 * not be — what the refusal sheet draws. Store state, like `newWorktreeFor`,
 * because every door that starts an Agent can raise it and the door is
 * usually gone by the time it is read.
 */
export interface SeatRefusal {
  /** The Agent's id — where *Edit seats for this Mac* goes. */
  readonly agent: string
  readonly name: string
  readonly candidates: readonly SeatCandidate[]
  /**
   * Why it could not be weighed at all, worded from its own entry
   * (`blockedWords`, `lib/agents.ts`) — never the host's sentence, which
   * starts with an absolute path. Null otherwise.
   */
  readonly blocked: string | null
  /**
   * Whether a seat actually opened before this failed. A dry-run refusal
   * opens nothing, so this is always false there; a `seatRefused` from
   * `agent/seat` may have opened, tried and closed or kept several seats
   * first, so "Nothing was opened" would be false for it.
   */
  readonly opened: boolean
}

import { emptyWorkbench, type Workbench } from './workbench'

import type { LoginState } from './login'

import type { AgentPreset } from './presets'

/**
 * The renderer's state, as one immutable value.
 *
 * `AppSnapshot` is what every component reads and what `AppStore` replaces
 * whole on each change — the host is the source of truth and this is its
 * projection, plus the little the window keeps for itself (layout, drafts,
 * preferences). It lives apart from the store so the shape of the state can
 * be read without the four thousand lines that mutate it. The store
 * re-exports everything here, so importing from `./store` still works.
 */

/** One permission-policy rule: matched before any backend's own question renders. */
export interface PolicyRule {
  readonly id: string
  readonly name: string
  readonly match: { readonly type?: string; readonly pattern?: string }
  readonly action: 'approve' | 'deny'
}

/** One audit entry, as `audit/query` returns it. */
export interface AuditRow {
  readonly at: number
  readonly runtime: string
  readonly sessionId: string
  readonly cwd?: string
  readonly kind: string
  readonly status?: string
  readonly steps?: number
  readonly durationMs?: number
  readonly approvalType?: string
  readonly decision?: string
  readonly rule?: string
  /** library/write entries: what was done, to what, and where. */
  readonly op?: string
  readonly name?: string
  readonly path?: string
  readonly detail?: string
  readonly backupPath?: string
}

/**
 * One row of `credentials/list`. The value is never among the fields: the
 * broker returns references, and the renderer has only ever been able to
 * name a secret, not read one.
 */
export interface StoredCredential {
  readonly ref: string
  readonly name: string
  readonly createdAt: number
  /**
   * What this key belongs to. `endpoint` is a key the endpoint dialog stored,
   * the only kind Settings lists; `null` is one nothing here can name, and is
   * listed nowhere.
   *
   * The store holds several unrelated kinds and only the host can tell them
   * apart. An agent's key is cleared from that agent's sign-in page, through
   * `runtime/apiKey/clear`, which also reloads the runtime's secrets; a
   * gateway account's key is held by the account and goes when the account
   * does. Deleting either as a route's leftover takes a credential away from
   * something still using it.
   */
  readonly owner:
    | { readonly kind: 'agent' | 'gateway'; readonly of: string }
    | { readonly kind: 'endpoint' }
    | null
}

/** One row of `routes/list`, as the wire returns it. */
export interface RouteInfo {
  readonly id: string
  readonly name: string
  readonly endpoint: string
  readonly wireProtocol: string
  readonly credentialRef: string
  readonly model?: string
  readonly usable?: boolean
  readonly reason?: string
}

export interface Notice {
  readonly class?: import('@harnessdesk/protocol').NoticeClass
  readonly kind?: string
  readonly contentKey?: string
  readonly id: string
  readonly level: NoticeLevel
  readonly message: string
  readonly at: number
  /**
   * One thing to do about it, shown as a button on the toast.
   *
   * What makes archiving safe enough to do with one click: the row leaves the
   * list, the toast says so, and taking it back is right there for as long as
   * the toast is. Not a general affordance — a toast with two buttons is a
   * dialog that moves — and never the only way to undo something, because a
   * toast expires.
   */
  readonly action?: NoticeAction
  /** Ends what the message says still runs, beside the action: the one second button a toast may have. */
  readonly stop?: NoticeAction
  /** Where what it reports went: a sentence, then a link to that place, after the message. */
  readonly place?: { readonly text: string; readonly label: string; readonly run: () => void }
  /**
   * What the toast is about, when that is one thing: a second notice about the same thing replaces the toast on
   * screen rather than stacking beside it (archive, Undo, archive again leaves one toast, not two).
   */
  readonly subject?: string
  /** Under way: it stays on screen until a second notice about the same subject says how it ended. */
  readonly working?: true
  /** More words may follow in the same toast: its buttons hold their place as it grows, and `onGone` hears it put away. */
  readonly growing?: { readonly onGone: () => void }
}

/** An archived conversation that works, waits for an answer or has a message set for later. `stopping`: Stop was pressed in this window. */
export interface ArchivedRunning {
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  readonly title: string | null
  /** The desk's sentence about what runs. */
  readonly running: string
  readonly runs: RunsUnseen
  /** What there is to say of it besides its kind. */
  readonly detail?: string
  readonly stopping?: boolean
}

export interface NoticeAction {
  /** Hears the toast that carries it put away: closed or swiped by the person, or taken down by the app. */
  readonly onGone?: () => void
  /** A host-owned Undo window; hovering must not extend it. */
  readonly expiresAt?: number
  readonly label: string
  readonly run: () => void
}

/** An approval still waiting, with the conversation it belongs to. */
export interface PendingApproval {
  readonly key: SessionKey
  readonly approval: Approval
}

/** A conversation handed to the open draft: shown as a chip, resolved at send. */
export interface DraftHandoff {
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  readonly carry: Carry
  readonly agentName: string
  readonly title: string
  /**
   * The source conversation's working folder. Managed chats keep this as
   * provenance and start in a fresh chats directory. Other conversations
   * start there, not in whatever workspace happens to be selected — the
   * packet names the folder as ground truth, and an agent dropped into a
   * different one either wastes a trip finding it or, worse, answers about
   * the folder it is actually in.
   */
  readonly cwd: string | null
}

/**
 * Where the next conversation will run, while that is still a decision.
 *
 * `null` is the open folder as it is — the answer nine times in ten, and the
 * one a fresh draft starts from. The other choices are held on the draft and
 * become a fact about a session on its first message:
 *
 * - `worktree` is a checkout that does not exist yet. The host cuts it on
 *   send, so a draft abandoned with a worktree chosen leaves no branch and no
 *   folder behind — the bargain `newDraft` already keeps with the agent's
 *   history. `root` is the repository it comes off, named here rather than
 *   read from the workspace at send time, because the two can part. Once
 *   the host has cut it, the draft points at it as `existing`: an agent that
 *   fails to start leaves it so, and a draft abandoned after that leaves the
 *   worktree behind, listed with the others.
 * - `existing` is a checkout already on disk: one of HarnessDesk's own
 *   worktrees, or — from a worktree — the main checkout, which is a place
 *   to work and is never a `managed` one (#255).
 */
export type DraftPlace =
  /** An explicit No folder choice also overrides a carried hand-off's cwd. */
  | { readonly kind: 'chats' }
  | { readonly kind: 'test'; readonly root: string; readonly commit: string }
  /** `made`, on these two: it stands for the worktree already made for this draft (`lib/draft-worktree`), not for a choice of its own. */
  | { readonly kind: 'worktree'; readonly root: string; readonly name: string; readonly base?: string; readonly fromDefault?: boolean; readonly made?: true }
  | { readonly kind: 'existing'; readonly path: string; readonly branch: string | null; readonly made?: true }

export interface TeamFrameRequest {
  readonly serial: number
  readonly page: 'board' | 'run' | 'receipt'
  readonly runView?: 'timeline' | 'flow'
  /** A card waiting on the person's decision: the room opens its answer, not only the Team. */
  readonly decision?: number
}

export interface BrowserRunFailure {
  readonly terminalId?: string
  readonly exitCode?: number
  readonly sandbox?: true
  /** The relevant error or last line of output, with control characters removed. */
  readonly line: string
}

/** A first message as it was sent: the words, and what rode along that is not words. */
export interface FirstSend {
  readonly text: string
  readonly attached?: readonly UserContent[]
  /** Sent, while what goes with it is still being read: the words are in the composer until then. */
  readonly preparing?: true
  readonly stage?: 'git' | 'worktree' | 'agent' | 'workspace' | 'send'
}

export interface DraftStart extends FirstSend {
  readonly pressedAt?: number
  readonly pane?: string
  readonly project?: string
  readonly runtime?: RuntimeId
  readonly session?: SessionKey
}

/** Where a window's starting row hands over to the chat. */
export interface StartedDraftRow {
  readonly draft: number
  readonly pressedAt: number
  readonly updatedAt: number
}

export interface AppSnapshot {
  readonly commandWithdrawals: ReadonlySet<string>
  readonly commandQuestion: {
    readonly ask: import('@harnessdesk/protocol').PhoneCardAsk
    readonly label: string
    readonly at: SessionKey | null
  } | null
  /** Window-local secondary transcript; never a navigation subject. */
  readonly adjacentSession: { readonly key: SessionKey; readonly subject: string; readonly loading: boolean; readonly error: string | null } | null
  /** Startup capability proved by the host handshake; absent until then. */
  readonly features: DeskFeatureState | null
  readonly leadAvailable: boolean
  /** The desk was started with the phone link on; the Phone page and its command exist only then. */
  readonly phoneLink: boolean
  /**
   * Carry-on incidents of Team and Flow seats, by the seat's session key. The
   * Team's Work page asks the question (`SeatCarryOnNotices`).
   */
  readonly seatCarryOn: ReadonlyMap<string, CarryOnIncidentView>
  /** Seats' finished moves, by incident, until the person puts each notice away (`createSeatCarryOnState`). */
  readonly seatMoves: ReadonlyMap<string, import('./seat-carry-on').SeatMove>
  readonly teamFrameRequests: Readonly<Record<string, TeamFrameRequest>>
  /** Per-project state of local, opt-in commit-to-Seat capture. */
  readonly captureHealth: ReadonlyMap<string, import('@harnessdesk/protocol').CaptureHealth>
  /** Latest host revision accepted for each capture-health entry. */
  readonly provenanceRevision: ReadonlyMap<string, number>
  /**
   * This machine's consent revision for each project's `.harnessdesk/triggers.yml`,
   * keyed by project root — invalidation only, from `trigger/changed` and from
   * `trigger/list`'s own answer. `ProjectTriggers` re-reads when its project's
   * entry moves; the armed state and history it reads stay the host's, never
   * cached here.
   */
  readonly triggerRevisions: Readonly<Record<string, number>>
  /** This machine's trigger pause and daily cap, or null until Settings has read it once. */
  readonly triggerPreferences: TriggerPreferences | null
  /** Every named wait on unattended work this window has been told about, by its durable id. */
  readonly triggerAttention: Readonly<Record<string, TriggerAttention>>
  readonly status: ConnectionStatus
  readonly runtimes: readonly RuntimeInfo[]
  readonly activeRuntime: RuntimeId | null
  /**
   * The person's default agent, the one new sessions run as: the one saved as
   * the `activeRuntime` preference, which the next launch starts with. It is
   * `activeRuntime` except after a hand-off, which moves that one conversation
   * to another agent without choosing a new default, and while a draft was
   * switched for itself in its own composer, which is for that chat only
   * (#2421). Settings shows and edits this one; null or absent until the
   * roster is known — read it through `defaultRuntimeOf`.
   */
  readonly defaultRuntime?: RuntimeId | null
  readonly health: RuntimeHealth | null
  /**
   * Every runtime's health, not only the active one's. This is what lets a
   * picker draw a dead agent dead instead of letting it sit there looking
   * normal — the active-only `health` above answers a different question
   * (whether the composer in front of you would work).
   */
  readonly healthByRuntime: Readonly<Record<string, RuntimeHealth>>
  /** True while "Refresh models" is in flight, so the row can say so. */
  readonly catalogRefreshing: boolean
  /** A refresh the person pressed that only background work stood in the way of: whether to restart the agent all the same. */
  readonly refreshHeld: { readonly runtime: RuntimeId; readonly reason: string } | null
  readonly account: AccountStatus | null
  /**
   * How this host protects a secret at rest, in the host's own words. The
   * sign-in page prints it instead of promising a keychain: a standalone host
   * with no OS keystore has only file permissions, and saying so is the
   * difference between a claim and a fact.
   */
  readonly credentialProtection: string
  /**
   * The host's home directory, for `shortPath`.
   *
   * Home is a fact about the process, so it arrives at the handshake and sits
   * here. It used to be carried only on `Library.home` — where it belongs, as
   * the thing that report's `~/…` rows were resolved against, but which left
   * every screen with no reason to scan the library printing the machine's
   * username in full.
   */
  readonly home: string
  /** Where this desk keeps its state — see `host/hello`. Empty until the handshake. */
  readonly chatsFolder: string
  readonly chatsFolderProblem: string | null
  /** Host-created folders, each a root for that conversation's descendants. */
  readonly chatsFolderRoots: readonly string[]
  readonly stateDir: string
  /** Who each runtime is signed in as — the sign-in page and the Agents card read this. */
  readonly accountsByRuntime: Readonly<Partial<Record<RuntimeId, AccountStatus>>>
  /**
   * What you call each account, and the ring that tells two of one agent
   * apart. Keyed by `accountKey`; an account with nothing set here still has
   * a name and a colour, both derived — this only records the overrides.
   */
  readonly accountPrefs: AccountPrefsMap
  /**
   * The order each agent's accounts are used in, and what happens when the
   * one new sessions run as is out. Keyed by `agentKey`; see
   * `lib/account-pool.ts`.
   */
  readonly accountPools: AccountPoolMap
  /**
   * What the desk does when a conversation reaches a usage limit, and whether
   * it may continue with another agent. An agent's own `whenOut` overrides
   * the first; see `@harnessdesk/protocol`'s `carry-on.ts`.
   */
  readonly carryOnPolicy: CarryOnPolicy
  /**
   * The host's live carry-on incidents, by `sessionKey`: a conversation at
   * its limit while the desk decides, asks or waits. Loaded with
   * `carryOn/list` on every connect and kept by `carryOn/changed`.
   */
  readonly carryOnIncidents: ReadonlyMap<string, CarryOnIncidentView>
  /**
   * Account names only, wherever an account is drawn: the address waits for
   * a hover. For recording a screen or sharing one without anybody's email
   * in it — Settings › General.
   */
  readonly hideAccountAddresses: boolean
  /** The authenticated person, independent of agent credentials and application artwork. */
  readonly harnessDeskAccount: HarnessDeskAccountStatus | null
  /** Effective application artwork; unknown future values are retained without drawing them. */
  readonly appIcon: unknown
  /** Legacy local profile, retained losslessly for older clients and icon migration. */
  readonly profile: Profile
  /**
   * Sign-ins in flight, by runtime. Keyed rather than singular because the
   * sign-in page shows every agent at once, and a browser flow keeps running
   * while the user starts a second one somewhere else.
   */
  readonly logins: Readonly<Partial<Record<RuntimeId, LoginState>>>
  readonly limits: RateLimits | null
  readonly models: readonly ModelInfo[]
  /** Runtime-wide options — feature flags and the like — for the selected runtime. */
  readonly runtimeOptions: readonly ConfigOption[]
  /**
   * The options the *next* session would start with, so the composer has a
   * model picker before any session exists. Null when the runtime cannot say.
   */
  readonly draftOptions: readonly ConfigOption[] | null
  /** The runtimes whose draft controls are being read now: what a menu may call "Reading". */
  readonly draftsBeingRead: ReadonlySet<RuntimeId>
  /** The user's picks for the next session; sent as start options on create. */
  readonly draftValues: Readonly<Record<string, OptionValue>>
  /** Rejected saved picks, retained until the person clears or replaces them. */
  readonly staleDraftDefaults: Readonly<Record<string, readonly import('../lib/composer-slots').StaleDefault[]>>
  /**
   * The saved projects whose next conversation from the composer starts on
   * Allow without asking, where the agent offers the host's Approvals
   * control (`lib/folder-approvals`). Every other project starts on Ask me.
   */
  readonly approvalsAllowFolders: ReadonlySet<string>
  /** The Approvals pick of a draft with no project; this window's only, never written down. */
  readonly draftApprovalsPick: import('../lib/folder-approvals').HostApprovals | null
  /**
   * What the draft's Approvals control shows and the next conversation from
   * the composer starts on, or null when the draft's own options already say
   * it. Derived from the fields above on every change (`draftApprovalsOf`).
   */
  readonly draftApprovals: import('../lib/folder-approvals').HostApprovals | null
  /** Permission levels kept per agent and project from a conversation (`lib/carried-levels`). */
  readonly carriedLevels: import('../lib/carried-levels').CarriedLevels
  /** The model each agent last said a project's new conversation starts on (`lib/last-models`). */
  readonly lastModels: import('../lib/last-models').LastModels
  /** What each agent said it starts with when nobody chooses, by agent and folder; this window's only (`lib/agent-default`). */
  readonly startModels: import('../lib/agent-default').StartModels
  /** How often an agent's answers in `startModels` were forgotten, for an open menu or page to ask again. */
  readonly startModelsForgotten: Readonly<Record<string, number>>
  /**
   * The kept levels the draft's controls show and the next conversation from
   * the composer starts on, or null. Derived on every change (`draftCarriedOf`).
   */
  readonly draftCarried: Readonly<Record<string, string>> | null
  /**
   * Models kept out of the composer's picker, by agent. An account can offer
   * two hundred of them — Cursor's does — and a list that long is a scroll
   * hunt rather than a choice. Hiding is HarnessDesk's own preference and
   * never reaches the agent: a hidden model is still perfectly usable, and a
   * session already running on one keeps its row.
   */
  readonly hiddenModels: Readonly<Record<string, readonly string[]>>
  /** Machine-local Team read and Hide marks, bound to the last observed change. */
  readonly teamsPrefs: import('../lib/teams-list').TeamsPrefs
  /** Model routes usable (or greyed) for the selected runtime. */
  readonly routes: readonly RouteInfo[]
  /** The route the next session should run on; null is the backend's own provider. */
  readonly draftRouteId: string | null

  /** Every conversation the host told us about, keyed by `(runtime, id)`. */
  readonly conversationLineages: ReadonlyMap<SessionKey, ConversationLineage>
  /**
   * Chats shown as the host has them though part of what this window had is not in there. `words`: what was heard here
   * of it, or nothing. `after`: the last turn there was when the chat was opened.
   */
  readonly missingFromCopy: ReadonlyMap<SessionKey, { readonly words: string; readonly after: TurnId }>
  readonly switchingConversations: ReadonlySet<SessionKey>
  readonly sessions: ReadonlyMap<SessionKey, Session>
  /** Import progress read on demand and kept current by host notifications. */
  readonly historyImports: Readonly<Record<string, HistoryImportState | null>>
  readonly historyRevision: number
  /** Open imports await an authoritative desk-index row before appearing in the sidebar. */
  readonly previewSessions: ReadonlySet<SessionKey>
  /** Full, unfiltered conversation history used for stable project identity during search. */
  readonly historyIdentity: readonly SessionSummary[]
  readonly history: readonly SessionSummary[]
  readonly historyLoading: boolean
  /** The desk's index has answered once: until then an empty `history` means "not read yet", not "nothing here". */
  readonly historyLoaded: boolean
  /**
   * Whether any conversation on this desk, archived ones included, has
   * finished a turn: null until asked. The sidebar index leaves archived rows
   * out, so it alone cannot say a desk is new (#2346). Once true it stays true.
   */
  readonly deskWorked: boolean | null
  readonly historyCursor: string | null
  /** How many times the person had the list read on: at the start, for older conversations, for one agent's. Not a reread on reconnect. */
  readonly historyPages: number
  /**
   * Where everything is: the sidebar's stack, the split tree, the right and
   * bottom panels, and which area has been given the room. One model for every
   * place a feature can be shown — see `state/workbench.ts`.
   */
  readonly workbench: Workbench
  /**
   * The split tree, which is `workbench.main` and nothing else.
   *
   * Kept as its own field because most of the app asks about panes and not
   * about areas, and `snapshot.layout` is the shorter sentence. It is written
   * in exactly one place, beside the workbench it comes from, so the two cannot
   * drift — read it, never assign it.
   */
  readonly layout: Layout
  /**
   * The focused pane's conversation, derived from `layout` on every change so
   * components read one field. `activeSessionId` is its id within
   * `activeRuntime`, for the sidebar and for commands.
   */
  readonly activeSessionKey: SessionKey | null
  readonly activeSessionId: SessionId | null
  /** Conversations whose transcript is being fetched. */
  readonly loadingSessions: ReadonlySet<SessionKey>
  /**
   * What is waiting to be sent to each conversation, keyed like the sessions.
   * Host state, mirrored here: the composer reads it, it survives a reload,
   * and a conversation with nothing waiting has no entry.
   */
  readonly queues: ReadonlyMap<SessionKey, SessionQueue>
  /** The merges asked for ahead of a turn's end, as the host says each stands. One that stopped needs the person; one they called off does not. */
  readonly merges: ReadonlyMap<SessionKey, WorktreeMergeAsked>
  /** Drafts the host refused, kept by conversation and for this window's lifetime. */
  readonly recoverableDrafts: ReadonlyMap<SessionKey, readonly RecoverableDraft[]>
  readonly failedStarts: readonly FailedStart[]
  readonly archivedRunning: readonly ArchivedRunning[]
  readonly pendingFailedStarts: ReadonlyMap<string, 'local' | 'window'>
  /**
   * The retry a running turn is waiting on, by conversation: the newest one
   * alone, gone as soon as the turn goes on or ends. It is never part of the
   * transcript, so nothing of it is left to read back.
   */
  readonly retries: ReadonlyMap<SessionKey, TurnRetry>
  /**
   * Agents somebody signed in to, or saved a key for, since one last refused a
   * sign-in and with no sign-out after it. A turn that was refused can then be
   * tried again.
   */
  readonly signedInSince: ReadonlySet<RuntimeId>
  /**
   * What each conversation has running in the background, keyed like the
   * sessions. The runtime's own list, relayed by the host; a conversation
   * with nothing in either state has no entry, so a reader can ask and get
   * nothing rather than an empty array that has to be length-checked.
   */
  readonly tasks: ReadonlyMap<SessionKey, readonly BackgroundTask[]>
  /**
   * Every plugin job on the desk, running and queued ones first. Null until
   * the Jobs list first asks; `jobs/changed` keeps it current after that.
   */
  readonly flowCatalogEpoch: number
  readonly pendingConsent: readonly import('@harnessdesk/protocol').PendingConsentView[] | null
  readonly pluginJobs: readonly PluginJob[] | null

  readonly approvals: readonly PendingApproval[]
  readonly notices: readonly Notice[]
  /**
   * Folders an agent has refused to reopen a conversation in because they are
   * no longer there, each with the refusal in the agent's own words.
   *
   * Keyed on the **folder**, not on the conversation and not on the sentence,
   * because that is the shape of the fact: a deleted worktree takes every
   * conversation that ran in it, and a review room's three members in one
   * worktree are one piece of news three times over. One entry answers the
   * pane's note, the row's mark and the card's caution for all of them.
   *
   * A state, so it is drawn where it applies rather than announced: this is
   * not something that *happened*, it is how this conversation now is, and it
   * will be just as true at the next launch. Cleared the moment a conversation
   * in that folder reopens, which is the only evidence the folder is back.
   */
  readonly foldersGone: ReadonlyMap<string, string>
  /** Last observation for each captured directory, keyed by physical path and filesystem identity. */
  /** Conversations still usable on a host handle after their captured directory moved. */
  readonly retainedFolderSessions: ReadonlySet<SessionKey>
  /**
   * A blank browser tab whose Run ended before the server printed an address,
   * keyed by tab id: the exit code and the last line it printed, so the page
   * says what happened where the person pressed. Cleared by the next press.
   */
  readonly browserRunFailures: ReadonlyMap<string, BrowserRunFailure>
  readonly boundFolderStates: ReadonlyMap<string, ReadonlyMap<string, string | null>>
  /** Worktrees of the open workspace's repository, refreshed with git status. */
  readonly worktrees: readonly Worktree[]
  /** Conversations an Undo put back, until the list has opened what holds each one. */
  readonly broughtBack: readonly SessionKey[]
  /**
   * Each room's team surface — the board and the channel — keyed by the
   * **room's own id**, not by the workspace root. It was keyed by root while a
   * board belonged to a folder and being open in it was membership; a project
   * holds as many rooms as the work wants now, so the folder cannot identify
   * one. Pushed whole by the host on every change and replayed on connect, so
   * this map is only ever assigned, never merged.
   */
  readonly teams: ReadonlyMap<string, TeamState>
  /** Host fallback activity keyed by the Team and runtime:session identity. */
  readonly seatActivities: ReadonlyMap<string, SeatActivity>
  /** Durable Goals, keyed by Goal id; their embedded board is mirrored into `teams`. */
  readonly goals: ReadonlyMap<string, GoalView>
  /** Only a successful desk-wide list can establish that there are no Teams. */
  readonly goalList: { readonly status: 'loading' | 'ready' } | { readonly status: 'failed'; readonly error: string }
  readonly goalProblem: string | null
  /**
   * `finding/list`'s cache, keyed by Goal id. One filter's rows at a time —
   * changing the filter reloads rather than keeping three lists — because the
   * server pages the ledger it is actually showing, never all three at once.
   */
  readonly findings: ReadonlyMap<string, FindingsListState>
  /** Moves each time a Goal's findings may read differently, keyed by Goal id: what a surface with its own read of them follows. */
  readonly findingRevisions: ReadonlyMap<string, number>
  /** A run's findings, as a person reads and decides them (`finding/run`), keyed by run id. */
  readonly findingRuns: ReadonlyMap<string, FindingRunView>
  readonly goalMigrationPending: boolean
  /** Machine-wide defaults for new isolated lanes, plus every durable descriptor. */
  readonly lanePreferences: LanePreferences | null
  readonly lanes: readonly Lane[]
  /**
   * The flow runs each room has had, keyed by room.
   *
   * Beside the board rather than folded into it: a board is what the cards
   * *are* and a run is the policy that opened them, and a room with no flow —
   * which is every room that exists today — simply has no entry here.
   */
  readonly flowRuns: ReadonlyMap<string, readonly FlowRun[]>
  /**
   * Every v2 flow run this window has read or been pushed, keyed by its run
   * id — `flow/execution`'s answer and `flow/execution-changed`'s push kept
   * in the one place, so a run status surface reads whichever arrived last.
   */
  readonly flowExecutions: ReadonlyMap<string, FlowExecution>
  /** Failed Stop cleanup stays reachable even after its question or Team pane closes. */
  readonly flowStopProblems: ReadonlyMap<string, { readonly reason: string; readonly message: string }>
  /**
   * `/race`'s dialog, open on the task it was typed with — or null. Store
   * state because the command that opens it runs wherever the composer is,
   * not inside whatever screen happens to be mounted; `App.tsx` renders
   * `RaceStart` from this the same way it reads every other deep-linked
   * request. `draft` is the composer's text as the person typed it, given
   * back when the dialog is cancelled.
   */
  readonly raceStart: { readonly task: string; readonly draft?: string } | null
  /**
   * Each draft's first message while its conversation is being made — the
   * worktree cut, the agent started, the window moved to its folder — keyed
   * by the draft's id (`draftIds`). Shown in that draft's place so the send
   * reads as taken, and a second send from the same draft waits. Another
   * draft, in another pane or opened by "New session", takes its own.
   */
  readonly draftsStarting: ReadonlyMap<number, DraftStart>
  readonly startedDraftRows: ReadonlyMap<SessionKey, StartedDraftRow>
  /**
   * A draft's first message after its conversation exists and before that
   * message is on its transcript, by conversation. The agent can take
   * seconds to take its first prompt; the empty conversation shows the
   * message as sent meanwhile, never the welcome that reads as if it was lost.
   */
  readonly firstSends: ReadonlyMap<SessionKey, FirstSend>
  /**
   * A message to a conversation whose agent is still ending the session from
   * before its folder was replaced (`endingEarlier`), by conversation. That
   * takes up to a minute; the message is shown as sent meanwhile, until it is
   * on the transcript. `after` is the turns that were there when it was sent.
   */
  readonly waitingSends: ReadonlyMap<SessionKey, FirstSend & { readonly after: ReadonlySet<string> }>
  /**
   * Which draft each pane holds, by pane id. A pane gets a new id whenever a
   * fresh draft is shown in it — "New session", closing its conversation, a
   * folder switch — so a send still making an earlier draft's conversation
   * can tell it has been left, and does not take over the draft the person
   * is now typing in. A pane missing here holds draft 0.
   */
  readonly draftIds: ReadonlyMap<string, number>
  readonly draftRuntimeChoices: ReadonlyMap<number, 'person' | 'welcome'>
  readonly draftContextPicker: { readonly draftId: number; readonly id: string } | null
  /** What the desk observed on each room's cards, newest host read by stamp. */
  readonly boardEvidence: ReadonlyMap<string, BoardEvidence>
  /** Rooms whose first evidence read failed before any facts could be established. */
  readonly boardEvidenceFailed: ReadonlySet<string>
  /**
   * How often the host has said, since this window opened, that what it keeps of a turn's commits changed, by
   * `closedTurnFilesKey`: a card on screen reads again each time.
   */
  readonly answeredTurns: ReadonlyMap<string, number>
  /** Turn-files cards hidden for this app run, one `closedTurnFilesKey` each. */
  readonly closedTurnFiles: ReadonlySet<string>
  /**
   * The Agent roster for `agentsProject`: that project's own Agents, then this
   * machine's, then the ones that ship, one per id, each carrying what it
   * shadowed and anything wrong with its file. Null until a surface that lists
   * Agents asks, so a window that never shows one never reads a file for it.
   */
  readonly agents: readonly AgentEntry[] | null
  /** The latest roster read failed. Previously loaded entries keep their source folder. */
  readonly agentsProblem: string | null
  /** A folder switch or failed read made the retained definitions read-only until a successful refresh. */
  readonly agentsStale: boolean
  /** The folder the roster above was read for — the open workspace — or null for none. */
  readonly agentsProject: string | null
  /** Which seat each listed Agent would take here, by Agent id: one dry run of the whole roster. */
  readonly agentPlans: ReadonlyMap<string, SeatPlan>
  /**
   * The current dry run failed or could not verify a displayed definition.
   * Rows missing a plan can offer a retry after the read finishes.
   */
  readonly agentPlansFailed: boolean
  /** This machine's seats for its Agents, as the host read `seating.json` — null until a page asks. */
  readonly seating: MachineSeating | null
  /** The existing commit flow, raised before a repository's first worktree. */
  readonly commitFor: string | null
  /**
   * The repository a new worktree is being set up for, or null.
   *
   * Dialog state in the store, because three places raise this one dialog —
   * the sidebar's worktree menu, a project's context menu, and ⌘K — and the
   * row that raised it is usually gone by the time it is answered.
   */
  readonly newWorktreeFor: string | null
  /**
   * The worktree whose removal is being confirmed, when ⌘K asked: the pane's
   * own menu and the merge-back notice keep their dialog beside them.
   */
  readonly removeWorktreeFor: string | null
  /**
   * A settings page something asked for by name, until the shell opens it.
   * The composer's model menu ends in "Manage models", and the page it means
   * is two components away from the state that opens windows.
   */
  readonly settingsFor: string | null
  /** The thing inside that page to open — an Agent's id, a runtime's, `add` — until the shell opens it. */
  readonly settingsFocus: string | null
  /** The refusal sheet, while it is up. */
  readonly seatRefusal: SeatRefusal | null
  /**
   * A fix for a seat, asked for from somewhere deep — the refusal sheet, an
   * Agent's page, a name card — until the shell, which holds the sign-in, the
   * usage window and Settings, takes it where it is fixed.
   */
  readonly seatFix: { readonly fix: SeatFix; readonly agent: string } | null
  /**
   * The front door, open for one context and (when reusing one) one empty
   * Goal — `AppStore.openFrontDoor`. `preview` is the live dry run for the
   * shape and inputs last asked for; `AppStore.previewFrontDoor` bumps one
   * generation on every call and writes here only when its own reply is
   * still the newest one, so a reply that lands after a newer request
   * already started can never revive an old token here and enable Start.
   * Null when the front door is closed.
   */
  readonly frontDoor: {
    readonly context: StartContext
    readonly goal: { readonly id: string; readonly revision: number } | null
    readonly preview: FrontDoorPreview | null
    /**
     * The dry run's questions the person said yes to for this Team alone, by
     * `FlowProblem.confirm.id`: seats to treat as independent of the work they
     * review although a provider cannot be read. Every dry run of this front
     * door carries them, and the token carries them to the run. Choosing
     * another shape opens the door afresh, so it asks again; an edit of the
     * same shape keeps them, and the desk asks again where the question changed.
     */
    readonly independent?: readonly string[]
  } | null
  /**
   * The Agent each seated conversation was seated as, read for the folder it
   * works in, by `seatAgentKey(cwd, id)` — what its header, its row and its
   * name card say about it. Null when no Agent by that id is there any more.
   */
  readonly seatAgents: ReadonlyMap<string, AgentEntry | null>

  readonly workspaceGitFacts: ReadonlyMap<string, WorkspaceEntry['git']>
  readonly workspaces: readonly WorkspaceEntry[]
  readonly workspace: WorkspaceEntry | null
  /** The current physical directory when the host has verified that it disappeared or changed. */
  readonly unavailableWorkspaceFolder: string | null

  readonly skills: readonly SkillInfo[]
  /** User-defined agent presets, persisted in app state. */
  readonly customPresets: readonly AgentPreset[]
  readonly plugins: readonly PluginInstance[]
  /** Plugins whose own screen is hidden from the sidebar's Apps group; still in Customize › Plugins. */
  readonly hiddenApps: readonly string[]
  /** Allow proposed APIs (Customize › Plugins); null until the host has answered, or where it has no plugins. */
  readonly proposedApi: ProposedApiState | null
  /** The open project's `.harnessdesk/plugins.json`, as it stands on this desk; null with no project, or where the host reads none. */
  readonly projectPlugins: ProjectPlugins | null
  /** The last update check (Customize › Plugins); null until one has run. */
  readonly pluginUpdates: PluginUpdatesResult | null
  /** The plugin index as last read; null until read, or where the host has none. */
  readonly pluginIndex: PluginIndexState | null
  /** Reload from the command line (Customize › Plugins); null until the host has answered, or where it has no such switch. */
  readonly pluginReload: PluginReloadState | null
  /**
   * A save `harnessdesk plugin dev` sent whose manifest is not the agreed
   * one: the window shows the install dialog for its folder. Null when
   * nothing is waiting; one the person closed is not asked about again.
   */
  readonly pluginReview: PluginReview | null
  readonly contributions: readonly CapabilityContribution[]

  /**
   * What every metered account has left, across every agent. One entry per
   * account, ordered by the host; the screen sorts by urgency itself.
   */
  readonly usage: readonly UsageReport[]
  /**
   * The agents a usage read has finished for since this window connected: the host answers `usage/reports` and a full
   * `usage/refresh` only once every agent's read has settled (the host's `UsageService.asked`), so each agent the
   * window knew when it asked, and each the answer names, was asked. One of those with no reading is Not reporting;
   * one added since, or never answered for, is not yet called anything. Absent: every agent (a fixture's snapshot).
   */
  readonly usageAsked?: readonly RuntimeId[]
  /** Progress of the transcript scan behind the money figures. */
  readonly scan: ScanProgress | null
  /**
   * Bumped when a running scan's figures are worth asking for again: the
   * moment anything is counted, then at most every `SCAN_REFRESH_MS`. One
   * tick for the window, so two Dashboards never double the reads.
   */
  readonly scanRefresh: number

  /**
   * The inspector on screen, wherever it is docked — right panel, bottom
   * panel, or a pane of its own. Derived from the workbench, so a control that
   * lights up while Changes is open keeps working after Changes is dragged
   * somewhere else.
   */
  readonly detailsTab: 'changes' | 'trajectory' | 'agents' | 'activity' | 'tasks' | null
  /** Whether back/forward session navigation has anywhere to go. */
  readonly navCanBack: boolean
  readonly navCanForward: boolean
  /** The conversation handed to the open draft, if any. */
  readonly draftHandoff: DraftHandoff | null
  /**
   * The open draft's words came from a prompt link (`harnessdesk://new`).
   * The composer marks the draft while its text is still exactly `text`;
   * an edit or a send ends it. `context` is what else the link asked for,
   * as plain words — a pull request, a Flow — never acted on.
   */
  readonly promptLinkDraft: { readonly text: string; readonly context: string | null } | null
  /**
   * Where the draft will start — see `DraftPlace`. Cleared the moment a
   * conversation is in front, and when the workspace changes under it: a
   * worktree chosen for one repository is not a choice about the next.
   */
  readonly draftPlace: DraftPlace | null
  /** The sidebar's column is put away — a wide window's choice. See `sidebarPlacement`. */
  readonly sidebarCollapsed: boolean
  /** The window's width in CSS pixels, known before the first frame and once per resize frame. */
  readonly windowWidth: number
  /** Live CSS-pixel viewport height; passive shrink preserves PTY intent. */
  readonly windowHeight: number
  /**
   * The sidebar cannot have a column — a window under FRAME's 1000px fold
   * (see `sidebarCannotHaveColumn`). A fact derived only from the window,
   * kept here because `toggleSidebar` has to
   * know which of the two sidebar states it is flipping.
   */
  readonly narrowWindow: boolean
  /** While the sidebar has no column, it is open over the conversation. */
  readonly sidebarFloating: boolean
  readonly theme: 'light' | 'dark' | 'system'
  /**
   * Which token palette dresses the window. `harnessdesk` is the shipped
   * look, presented in Settings as "Blueprint"; `editorial` ("Editorial") is
   * the website's warm paper-and-clay system, carried into the app as a
   * second set of foundation values. The values are wire ids — the persisted
   * preference and the body attribute — and stay put when a display name
   * changes. Orthogonal to `theme`: each palette has a light and a dark face.
   */
  readonly palette: 'harnessdesk' | 'editorial' | 'shadcn'
  /**
   * The brand hue alone, over whichever palette is dressed — the second dial
   * of shadcn's own theme customizer, carried across the whole desk.
   * `default` means the palette's own accent stands (cobalt for Blueprint,
   * clay for Editorial, ink for Shadcn).
   */
  readonly accent: 'default' | 'violet' | 'green' | 'rose' | 'orange' | 'mono'
  /** The radius scale alone — the customizer's third dial. */
  readonly corners: 'default' | 'square' | 'round'
  /**
   * The shape of a face: an agent's mark or a person's picture, everywhere
   * one is drawn. Round is the default and the absence of the attribute;
   * an account's hollow ring is not a face and does not follow it.
   */
  readonly faces: 'square' | 'round'
  /**
   * Which of the two interfaces the app wears.
   *
   * Not a palette and not a density: it is how the interface *marks* things.
   * `desk` is the app's own — selection as a grey wash, cards as white sheets
   * with a hairline, one control height everywhere. `studio` is the
   * shadcn-dashboard idiom — selection filled with the brand, cards as a
   * tinted block with no line, and settings-like pages standing a step
   * taller. Both are entirely token values; see the STUDIO block in
   * design/foundation/tokens.css.
   */
  /*
   * Spelled `look`, not `interface`, and the reason is a language one:
   * `interface` is a future reserved word and this codebase is ES modules, so
   * `const { interface } = useSnapshot()` — the form every sibling dial is
   * read with — is a SyntaxError rather than a mistake anyone would spot.
   * The setting is still called Interface everywhere a person sees it, and
   * the body attribute is still `data-hd-interface`.
   */
  readonly look: 'desk' | 'studio'
  /**
   * How a page holds its groups. `cards` (the default) puts each group of
   * rows and each rail section in one card; `sheet` lays them flat on the
   * page with hairlines between. Entirely token values — see
   * design/foundation/tokens.sheet.css.
   */
  readonly surface: 'cards' | 'sheet'
  readonly typography: 'default' | 'system'
  /** How large the whole window draws, as a zoom factor (lib/text-size.ts). */
  readonly textSize: TextSize
  /**
   * Tasks the person reworded, by session key. The Tasks panel is a read of
   * the conversation, so an edit is the one thing in it the transcript does
   * not say — it is kept here, shown over the read, and told to the agent on
   * the next turn, which is what stops it becoming a second source of truth.
   * See `lib/plan-edits.ts`.
   */
  readonly planEdits: Readonly<Record<string, readonly PlanEdit[]>>
  /** How the session list draws itself; persisted like the theme. */
  readonly listPrefs: {
    readonly density: 'comfortable' | 'compact'
    /**
     * Whether the density above is the user's choice. The list opened
     * comfortable for its first months and wrote that into everyone's
     * preferences, so a stored 'comfortable' without this flag is the old
     * default rather than a decision, and compact wins.
     */
    readonly densityPicked?: boolean
    /** Show only this agent's sessions; null is everyone. */
    readonly agent: RuntimeId | null
    readonly sort: 'recency' | 'name'
    /** Project roots kept at the top of the list, in the order they were pinned. */
    readonly pinned: readonly string[]
    /** Session keys kept at the top of their group, in the order they were pinned. */
    /** Read-only projection of host session pins; never persisted with list preferences. */
    readonly pinnedSessions: readonly string[]
    /**
     * Column widths in the history table, in pixels, for the ones a person
     * has dragged. Absent keys keep the default — so a column nobody touched
     * still follows the graph's own idea of how wide it needs to be.
     */
    readonly gitColumns?: GitColumnWidths
    /**
     * Project roots folded shut. Persisted rather than held in the tree,
     * because a list you have arranged is arrangement work, and losing it to
     * a restart makes the arranging not worth doing.
     */
    readonly collapsed: readonly string[]
    /**
     * Sidebar panels folded shut, by panel id. Same reasoning as `collapsed`
     * above, one column lower: the Tasks panel is a long list a person may
     * want out of the way, and putting it away has to survive a restart or
     * they will simply stop doing it.
     */
    readonly panelsCollapsed: readonly string[]
    readonly panelsExpanded: readonly string[]
    /** Projects showing every conversation ("Show more"), until "Show less". Persisted for the same reason. */
    readonly expandedProjects?: readonly string[]
    /** Whether the "Other projects" fold is open. */
    readonly othersOpen: boolean
    /**
     * Folders that no longer exist, which the person has asked the list to
     * stop mentioning. A folder that is gone is never listed as a project;
     * the list says how many are gone in one quiet line, and this is the
     * ones that line no longer counts. Their conversations are untouched.
     */
    readonly forgottenFolders?: readonly string[]
  }
  /**
   * Agents the desk has been told not to keep track of.
   *
   * A switch, not a filter: the host stops asking these accounts anything, so
   * they cost nothing and appear nowhere usage is shown. What they already
   * spent stays in the ledger, because that is history, not a reading.
   */
  readonly usageOff: readonly RuntimeId[]
  /**
   * Which standing messages have been put away, and which kinds the user has
   * asked never to see again.
   *
   * Host state rather than `localStorage` because a mute is an answer, not a
   * rendering detail: it has to hold across windows, survive a cleared web
   * profile, and be readable by the settings page that offers the way back.
   */
  readonly noticePolicy: NoticePolicy
  /**
   * Messages kept until they are cleared (`lib/inbox.ts`), newest first — the
   * list behind the bell. Host preferences, for the reason `noticePolicy` is.
   */
  readonly inbox: readonly InboxEntry[]
  /**
   * Decisions Agents are waiting on, shown on the sending conversation's
   * composer until answered or put away. Live, not kept: the conversation
   * itself holds the question once the moment passes.
   */
  readonly agentNotices: readonly PersonNotice[]
  /**
   * The macOS notification switches — a master and one per kind, all
   * defaulting on. Host state for the same reason `noticePolicy` is, plus
   * one more: the desktop shell reads the same preference when it decides
   * whether to draw a notification at all.
   */
  readonly systemNotifications: Readonly<Record<string, boolean>>
  /**
   * "Keep agents running after HarnessDesk quits" (macOS). Host state, because
   * the desktop shell reads the same preference when the person quits.
   */
  readonly keepAgentsRunning: boolean
  /**
   * Whether the answers above have arrived from the host yet.
   *
   * Banners read it before they draw. A message the user has silenced must not
   * flash on the way to being hidden — that is the launch this whole mechanism
   * exists to stop, and half a second of it is still it.
   */
  readonly preferencesLoaded: boolean
  /**
   * How the code editor draws itself.
   *
   * Beside the theme rather than inside the file pane's own state because it
   * is a standing answer: a person who sets 14px and no line numbers means it
   * for every file they ever open, not for the one that happened to be in
   * front of them. `fontFamily` is empty for "follow the app's code face",
   * which is what keeps a palette change reaching the editor — a family
   * copied out of the token at pick time would freeze it.
   */
  readonly editorState: EditorState
  /** Stored preference; effectiveWindowMode applies it only to a conversation destination. */
  readonly windowMode: WindowMode
  readonly editorDocuments: EditorDocuments
  /** Shared full baselines, including clean saves; renderer-only. Null explicitly discards. */
  readonly editorLiveDocuments: EditorLiveDocuments
  readonly editorLineTargets: EditorLineTargets
  readonly diffPrefs: DiffPrefs
  readonly editorPrefs: {
    readonly fontFamily: string
    readonly fontSize: number
    readonly lineHeight: number
    readonly lineNumbers: boolean
    readonly wrap: boolean
    readonly minimap: boolean
    readonly tabSize: number
    readonly markdownView: 'preview' | 'source'
  }
  /**
   * The editor plane: files a plugin has asked to show, and the marks it put
   * on them.
   *
   * Host state, not this window's — it survives a reload and is the same in
   * two windows, which is why it arrives whole on every change rather than
   * being merged here. A window projects it: opening a pane for a document it
   * has not seen, and handing each pane the marks for its own path.
   */
  readonly editorPlane: readonly EditorDocument[]
  /**
   * How the browser pane behaves. Which pages are open belongs to a
   * workspace's layout; whether this app keeps cookies is a standing
   * answer, so it lives here beside the theme.
   */
  readonly browserPrefs: {
    /** Default-profile guests use a persistent partition when enabled; lane profiles are independently retained. */
    readonly persistSession: boolean
    /** A page's `target=_blank` opens a tab here rather than leaving for the OS browser. */
    readonly linksInPane: boolean
    /**
     * Where an agent's `browser_open` puts the page: this window's Browser
     * pane, a separate Chrome of HarnessDesk's own, or the machine's default
     * browser — which can be opened but never seen into or clicked.
     */
    readonly placement: 'pane' | 'window' | 'system'
    /** Which browser to start for `window`. Empty: the first one found. */
    readonly externalBinary: string
    /** Whether that browser's profile — its logins — survives a restart. */
    readonly keepExternalProfile: boolean
  }
  /** Live tile owners; never persisted with the workspace. */
  readonly browserTiles: ReadonlyMap<string, BrowserTileMount>
  /**
   * "What it cost"'s own Bars/Line toggle. A standing answer like
   * `editorPrefs`, not this window's state: a person who switches to Line
   * means it for the next time they open the Dashboard, not only for this
   * session, so it is written through the same host preference the
   * dashboard is silent about until `preferencesLoaded` says otherwise.
   */
  readonly spendChartMode: 'bars' | 'line'
  readonly fatal: AgentError | null
}

/**
 * One blank workbench, made once.
 *
 * `emptyLayout()` mints pane ids, so calling it per snapshot would give two
 * "empty" states different identities — which is exactly the thing a test that
 * compares against `emptySnapshot()` would then chase.
 */
const EMPTY_WORKBENCH = emptyWorkbench()

/**
 * Module-private on purpose. Its Maps and Sets are mutable, so a caller that
 * held it and forgot would be sharing state with every other holder. The one
 * way out is `emptySnapshot()`, which copies those fields fresh.
 */
/**
 * One closed turn-files card: its conversation and its turn. A JSON pair,
 * because a session key already carries a NUL separator of its own, so no
 * joining character is safe.
 */
export const closedTurnFilesKey = (session: string, turn: string): string => JSON.stringify([session, turn])

/** The closed set with one more card in it; the store and the preview both answer `closeTurnFiles` with this. */
export const withClosedTurnFiles = (closed: ReadonlySet<string>, session: string, turn: string): ReadonlySet<string> =>
  new Set(closed).add(closedTurnFilesKey(session, turn))

const EMPTY: AppSnapshot = {
  features: null,
  leadAvailable: false,
  phoneLink: false,
  seatCarryOn: new Map(),
  seatMoves: new Map(),
  teamFrameRequests: {},
  captureHealth: new Map(),
  provenanceRevision: new Map(),
  triggerRevisions: {},
  triggerPreferences: null,
  triggerAttention: {},
  status: 'connecting',
  runtimes: [],
  catalogRefreshing: false,
  refreshHeld: null,
  activeRuntime: null,
  defaultRuntime: null,
  health: null,
  healthByRuntime: {},
  account: null,
  credentialProtection: 'file permissions only',
  // No tilde until the host says what to shorten against; `shortPath` leaves
  // a path whole rather than guess, which is the right way round.
  home: '',
  stateDir: '',
  chatsFolder: '',
  chatsFolderRoots: [],
  chatsFolderProblem: null,
  accountsByRuntime: {},
  accountPrefs: {},
  accountPools: {},
  carryOnPolicy: DEFAULT_CARRY_ON,
  carryOnIncidents: new Map(),
  hideAccountAddresses: false,
  harnessDeskAccount: null,
  appIcon: null,
  profile: {},
  logins: {},
  limits: null,
  models: [],
  runtimeOptions: [],
  draftOptions: null,
  draftsBeingRead: new Set(),
  draftValues: {},
  staleDraftDefaults: {},
  approvalsAllowFolders: new Set(),
  draftApprovalsPick: null,
  draftApprovals: null,
  carriedLevels: {},
  lastModels: {},
  startModels: {},
  startModelsForgotten: {},
  draftCarried: null,
  teamsPrefs: { hidden: {} },
  hiddenModels: {},
  routes: [],
  draftRouteId: null,
  conversationLineages: new Map(),
  missingFromCopy: new Map(),
  switchingConversations: new Set(),
  sessions: new Map(),
  queues: new Map(),
  merges: new Map(),
  recoverableDrafts: new Map(),
  failedStarts: [],
  archivedRunning: [],
  pendingFailedStarts: new Map(),
  retries: new Map(),
  signedInSince: new Set(),
  tasks: new Map(),
  flowCatalogEpoch: 0,
  pendingConsent: null,
  pluginJobs: null,
  historyImports: {},
  historyRevision: 0,
  previewSessions: new Set(),
  historyIdentity: [],
  history: [],
  historyLoading: false,
  historyLoaded: false,
  deskWorked: null,
  historyCursor: null,
  historyPages: 0,
  usage: [],
  scan: null,
  scanRefresh: 0,
  workbench: EMPTY_WORKBENCH,
  layout: EMPTY_WORKBENCH.main,
  commandQuestion: null,
  commandWithdrawals: new Set(),
  activeSessionKey: null,
  adjacentSession: null,
  activeSessionId: null,
  loadingSessions: new Set(),
  approvals: [],
  notices: [],
  foldersGone: new Map(),
  boundFolderStates: new Map(),
  retainedFolderSessions: new Set(),
  browserRunFailures: new Map(),
  worktrees: [],
  broughtBack: [],
  teams: new Map(),
  seatActivities: new Map(),
  goals: new Map(),
  goalList: { status: 'loading' },
  goalProblem: null,
  findings: new Map(),
  findingRevisions: new Map(),
  findingRuns: new Map(),
  goalMigrationPending: false,
  lanePreferences: null,
  lanes: [],
  flowRuns: new Map(),
  flowExecutions: new Map(),
  flowStopProblems: new Map(),
  raceStart: null,
  draftsStarting: new Map(),
  startedDraftRows: new Map(),
  firstSends: new Map(),
  waitingSends: new Map(),
  draftIds: new Map(),
  draftRuntimeChoices: new Map(),
  draftContextPicker: null,
  boardEvidence: new Map(),
  boardEvidenceFailed: new Set(),
  answeredTurns: new Map(),
  closedTurnFiles: new Set(),
  agents: null,
  agentsProblem: null,
  agentsStale: false,
  agentsProject: null,
  agentPlans: new Map(),
  agentPlansFailed: false,
  seating: null,
  commitFor: null,
  newWorktreeFor: null,
  removeWorktreeFor: null,
  settingsFor: null,
  settingsFocus: null,
  seatRefusal: null,
  seatFix: null,
  frontDoor: null,
  seatAgents: new Map(),
  workspaceGitFacts: new Map(),
  workspaces: [],
  workspace: null,
  unavailableWorkspaceFolder: null,
  skills: [],
  customPresets: [],
  plugins: [],
  hiddenApps: [],
  proposedApi: null,
  projectPlugins: null,
  pluginUpdates: null,
  pluginIndex: null,
  pluginReload: null,
  pluginReview: null,
  contributions: [],
  detailsTab: null,
  navCanBack: false,
  navCanForward: false,
  draftHandoff: null,
  promptLinkDraft: null,
  draftPlace: null,
  sidebarCollapsed: false,
  windowWidth: typeof window === 'undefined' ? 1440 : window.innerWidth,
  windowHeight: typeof window === 'undefined' ? 900 : window.innerHeight,
  narrowWindow: false,
  sidebarFloating: false,
  theme: 'system',
  palette: 'harnessdesk',
  accent: 'default',
  corners: 'default',
  faces: 'round',
  look: 'desk',
  surface: 'cards',
  typography: 'default',
  textSize: DEFAULT_TEXT_SIZE,
  planEdits: {},
  listPrefs: { density: 'compact', agent: null, sort: 'recency', pinned: [], pinnedSessions: [], collapsed: [], panelsCollapsed: [], panelsExpanded: [], othersOpen: false },
  editorPrefs: DEFAULT_EDITOR_PREFS,
  diffPrefs: DEFAULT_DIFF_PREFS,
  windowMode: 'conversation',
  editorState: [],
  editorDocuments: new Map(),
  editorLiveDocuments: new Map(),
  editorLineTargets: new Map(),
  editorPlane: [],
  usageOff: [],
  noticePolicy: emptyNoticePolicy(),
  inbox: [],
  agentNotices: [],
  systemNotifications: {},
  keepAgentsRunning: false,
  preferencesLoaded: false,
  // Cookies kept and links staying in the pane are what a person expects of
  // a browser; both are one row away in the pane's own menu.
  browserTiles: new Map(),
  browserPrefs: {
    persistSession: true,
    linksInPane: true,
    placement: 'pane',
    externalBinary: '',
    keepExternalProfile: true,
  },
  spendChartMode: 'bars',
  fatal: null,
}

/**
 * The agent Settings calls the default and new sessions run as (#2421): the
 * saved one, or the one in use while nothing has set it apart (a fresh window,
 * a preview, a test).
 */
export const defaultRuntimeOf = (snapshot: Pick<AppSnapshot, 'defaultRuntime' | 'activeRuntime'>): RuntimeId | null =>
  snapshot.defaultRuntime ?? snapshot.activeRuntime

/** A blank snapshot, for tests that render a component against a made-up state. */
export const emptySnapshot = (): AppSnapshot => ({
  ...EMPTY,
  workspaceGitFacts: new Map(),
  editorState: [],
  editorDocuments: new Map(),
  editorLiveDocuments: new Map(),
  editorLineTargets: new Map(),
  teamFrameRequests: {},
  captureHealth: new Map(),
  provenanceRevision: new Map(),
  triggerRevisions: {},
  triggerAttention: {},
  conversationLineages: new Map(),
  missingFromCopy: new Map(),
  switchingConversations: new Set(),
  sessions: new Map(),
  queues: new Map(),
  merges: new Map(),
  recoverableDrafts: new Map(),
  failedStarts: [],
  archivedRunning: [],
  pendingFailedStarts: new Map(),
  retries: new Map(),
  signedInSince: new Set(),
  tasks: new Map(),
  pluginJobs: null,
  foldersGone: new Map(),
  boundFolderStates: new Map(),
  retainedFolderSessions: new Set(),
  browserRunFailures: new Map(),
  loadingSessions: new Set(),
  agentPlans: new Map(),
  agentPlansFailed: false,
  seating: null,
  seatAgents: new Map(),
  goals: new Map(),
  browserTiles: new Map(),
  seatActivities: new Map(),
  findings: new Map(),
  findingRevisions: new Map(),
  findingRuns: new Map(),
  carryOnIncidents: new Map(),
  seatCarryOn: new Map(),
  seatMoves: new Map(),
})

/** The draft a pane holds — the focused one when none is named. */
export function draftIdOf(snapshot: Pick<AppSnapshot, 'draftIds' | 'layout'>, paneId?: string): number {
  return snapshot.draftIds.get(paneId ?? snapshot.layout.focused) ?? 0
}

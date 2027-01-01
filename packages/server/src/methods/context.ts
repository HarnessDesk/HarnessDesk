import type { OpenAuthority } from '../open-coordinator.js'
import type { DispatchAdmission, EffectStarted } from '../dispatch-admission.js'
import type { HarnessDeskAccount } from '../harnessdesk-account.js'
import type { GitGateway } from '../git-gateway/index.js'
import type { Assistants } from '../assistants.js'
import type { McpStarts } from '../mcp-starts.js'
import type { BrowserAccessGate } from '../browser-access.js'
import type { ConfigOption, ConversationLoadouts } from '@harnessdesk/protocol'
import type { GatewaySupervisor } from '@harnessdesk/responses-gateway'
import type {
  AgentEntry,
  AgentRuntime,
  AgentSession,
  ApprovalDecision,
  AttachmentReview,
  CapabilityGrant,
  ContextSuggestion,
  ContributionId,
  CeilingLevel,
  ArchiveFilter,
  BackupFile,
  BackupReport,
  CarryFindingsInput,
  FindingDetailPage,
  FindingId,
  FindingPage,
  FindingRunView,
  FindingPublicationsView,
  FindingPublishAction,
  FindingView,
  FlowSeat,
  FlowPreviewSeat,
  GitStatus,
  GoalId,
  GoalView,
  GrantView,
  HostMethodName,
  HostParams,
  HostResult,
  Page,
  RepoInfo,
  ResolvedModelRoute,
  RuntimeFiles,
  RuntimeId,
  RuntimeInfo,
  ScopeQuery,
  SeatAttachmentsRecord,
  SeatId,
  SeatLeft,
  SeatRecord,
  SecretReload,
  Session,
  SessionAttachmentReceipt,
  SessionAttachments,
  SessionBusyError,
  SessionId,
  SessionSummary,
  WorkspaceFolderBinding,
  TurnId,
  UserContent,
  WireNotification,
} from '@harnessdesk/protocol'
import type { InventoryAgent } from '@harnessdesk/agent-inventory'

import type { MachineSeatingFile } from '../agent-seating-file.js'
import type { Agents } from '../agents.js'
import type { SeatHold } from '../ceilings/hold.js'
import type { SessionArchive } from '../archive.js'
import type { AuditLog } from '../audit.js'
import type { CatalogRefresher } from '../catalog-refresher.js'
import type { CredentialBroker } from '../credentials.js'
import type { EditorPlane } from '../editor-plane.js'
import type { EvidencePlane } from '../evidence/plane.js'
import type { ProvenancePlane } from '../provenance/plane.js'
import type { RunRecord } from '../run-record.js'
import type { ExtensionHost, HostOptions, ModelRouteRecord, OpenedSeat } from '../host.js'
import type { CorpusSpec, Ledger, RemoteEventsSource } from '../ledger/index.js'
import type { LibrarySources } from '../library-sources.js'
import type { McpConnectionTests } from '../mcp-test.js'
import type { LibraryUpdates } from '../library-updates.js'
import type { LibraryUsageReader } from '../library-usage.js'
import type { Logger } from '../log.js'
import type { SessionNames } from '../names.js'
import type { ProjectRoot } from '../project-repositories.js'
import type { SeatedAs, SessionRecord, SessionRegistry } from '../registry.js'
import type { StateStore } from '../state.js'
import type { AuthoringPlane } from '../authoring/plane.js'
import type { FlowPreviews, FlowStepValidation } from '../flow-preview.js'
import type { PluginFlows } from '../plugin-flows.js'
import type { FlowUpdates } from '../flow-update.js'
import type { Flows } from '../flows.js'
import type { GoalPlane } from '../goals/plane.js'
import type { Team } from '../team.js'
import type { Terminals } from '../terminals.js'
import type { TranscriptStore } from '../transcripts.js'
import type { UsageMeter } from '../usage/meter.js'
import type { UsageService } from '../usage/service.js'
import type { Worktrees } from '../worktree.js'
import type { InsightPlane } from '../insight/plane.js'
import type { IntakePlane } from '../intake/plane.js'
import type { AttachmentSubject, PreparedAttachments } from '../attachments/plane.js'
import type { AttachmentResolution, ResolvedAttachment } from '../attachments/catalog.js'

/**
 * What a wire method may reach.
 *
 * The host owns every runtime, every session and every secret; the methods
 * that answer the renderer are the only code that acts on all of them at
 * once. This interface is the seam between the two: the host builds one from
 * closures over its own state, and each `methods/*.ts` module is written
 * against it rather than against the host class. Two things follow. A method
 * can be exercised with a hand-built context and nothing else running — no
 * socket, no runtime, no state directory — and the list of what methods may
 * touch is one readable file rather than "whatever is private on `Host`".
 *
 * Grouped by what it is about, not by which file happens to implement it.
 * When a method needs something that is not here, add it here first, named
 * for what it does, and only then use it; a handler reaching around the seam
 * is a handler nobody can test alone.
 */
export interface HostContext {
  /** Revoke native input synchronously before an adapter is asked to stop or close. */
  readonly computerStop?: (runtime: RuntimeId, sessionId: SessionId) => void
  readonly computer?: {
    state(): Promise<import('@harnessdesk/protocol').ComputerState>
    configure(settings: import('@harnessdesk/protocol').ComputerSettings): Promise<import('@harnessdesk/protocol').ComputerState>
    requestPermissions(): Promise<import('@harnessdesk/protocol').ComputerState>
    openPermissionSettings(permission: import('@harnessdesk/protocol').ComputerPermission): Promise<void>
  }
  /** This computer's apps on a paired phone: the switch, the session and its flow; absent where no stream helper is wired in. */
  readonly screen?: Pick<import('../phone-screen.js').PhoneScreen, 'state' | 'windows' | 'apps' | 'icons' | 'start' | 'viewport' | 'input' | 'keyframe' | 'stats' | 'stop' | 'setEnabled'>
  readonly simulator?: Pick<import('@harnessdesk/protocol').IosCapability, 'diagnose' | 'devices' | 'boot'> & {
    defaultDevice(): string | null
    remove(device: import('@harnessdesk/protocol').SimDevice): Promise<void>
    /** A frame for the person's Simulator pane, from the same engine the agent's screenshots use. */
    showFrame(udid: string): Promise<import('@harnessdesk/protocol').IosFrame>
    /**
     * The person's own tap from the pane, through the engine's frame-id and geometry guards. A frame that no longer
     * matches the screen is answered with a fresh frame and no tap, never an error.
     */
    tapFrame(udid: string, x: number, y: number, frameId: string): Promise<{ readonly outcome: 'tapped' | 'stale'; readonly frame: import('@harnessdesk/protocol').IosFrame }>
  }

  /** The person is at a window or phone of this desk now. */
  readonly personHere: () => void
  /** The person is looking at this conversation in a window: an answer in it needs no alert on their phones. */
  readonly looked: (deep: 'lead' | `chat:${string}`, usedAt: number) => void
  readonly hostClock: () => { readonly hostNowMs: number; readonly clockEpoch: string }
  readonly gitGateway: GitGateway
  /** Runs a push the person makes in the app, so that no agent's command running meanwhile is told to have made it. */
  readonly personPushes: <T>(root: string, push: () => Promise<T>) => Promise<T>
  /** Renames a branch, unless a Team that is not wrapped has it on record. */
  readonly renameBranch: (root: string, from: string, to: string) => Promise<void>
  /** The commit a conversation started on, for the review that diffs from it. */
  readonly walkthroughs: import('../walkthrough.js').Walkthroughs
  readonly reviewBase: import('../review-base.js').ReviewBase
  /** What a conversation did since the person's last message, and its own commits. */
  readonly sinceMessage: import('../since-message.js').SinceMessage
  readonly options: HostOptions
  readonly registry: SessionRegistry
  readonly state: StateStore
  readonly logger: Logger
  /** The words written in a window and not sent. */
  readonly unsent: import('../unsent-messages.js').UnsentMessages
  /** Says once, in the Inbox, that the file of a saved first message cannot be read, and which it is. */
  firstMessageUnreadable(file: string): void
  readonly harnessDeskAccount: HarnessDeskAccount
  /**
   * The account's status as the window is sent it: each device the account links here with what this computer's own
   * device list holds it as, a phone or a browser. The account's list does not say, and a device this computer has no
   * record of gets no kind.
   */
  accountForWindow(status: import('@harnessdesk/protocol').HarnessDeskAccountStatus): Promise<import('@harnessdesk/protocol').HarnessDeskAccountStatus>
  readonly credentials: CredentialBroker
  readonly audit: AuditLog
  /** The assistants the person lets use this desk. The window answers and changes them; the client door admits against them. */
  readonly assistants: Pick<Assistants, 'state' | 'answer' | 'update' | 'remove' | 'show' | 'shown' | 'noWindow' | 'folderStands' | 'askingToAdd' | 'busyAsking'>
  /** The starts assistants have had today, and the most a day may have. */
  readonly mcpStarts: McpStarts
  /** Whether a paired phone may start a saved Flow, and today's count. The window sets it; the phone's door admits against it. */
  readonly phoneStarts: {
    view(): Promise<import('@harnessdesk/protocol').PhoneStartsView>
    set(revision: number, patch: { readonly mayStart?: boolean; readonly dailyStarts?: number }): Promise<import('@harnessdesk/protocol').PhoneStartsView>
  }
  /** Settings › Browser › Sites: the local default and the standing rules. */
  readonly browserSites: Pick<BrowserAccessGate, 'view' | 'change'>
  readonly loadouts: {
    observe(runtime: AgentRuntime, session: SessionId, cwd: string): void
    read(session: string, runtime?: RuntimeId): Promise<ConversationLoadouts>
    forget(runtime: RuntimeId, session: SessionId): Promise<void>
  }
  readonly transcripts: TranscriptStore
  readonly archive: SessionArchive
  /** Metadata only: the sidebar never consults an agent on this port. */
  readonly conversations: {
    handoffText(params: HostParams<'session/handoffText'>): HostResult<'session/handoffText'>
    read(params: HostParams<'session/conversation'>): HostResult<'session/conversation'>
    project<T extends Session>(session: T): T
    switchAgent(params: HostParams<'session/switchAgent'>): Promise<HostResult<'session/switchAgent'>>
    recover(params: HostParams<'session/switchRecovery'>): HostResult<'session/switchRecovery'>
    assertOptionChange(params: HostParams<'session/options/set'>, options: readonly ConfigOption[]): void
    /** Keeps an option change the conversation should come back to after a restart (its Approvals choice). */
    /** The change leaves for the agent now; `settled` ends with the agent's own answer, however late. */
    sendingOptionChange(params: HostParams<'session/options/set'>, settled: Promise<void>): void
    rememberOptionChange(params: HostParams<'session/options/set'>): void
  }
  readonly quietRuns: {
    keepWaiting(runtime: RuntimeId, id: SessionId, since: number): void
  }
  readonly briefs: Pick<import('../session-index.js').SessionIndex, 'beginBrief' | 'acceptBrief' | 'brief' | 'listBriefs' | 'readOnly' | 'isOwn' | 'rememberTaskStart' | 'taskStart'>
  readonly clientSignal?: AbortSignal
  /** Set while an assistant's request is answered: what it may still do, and the projects it may read. */
  readonly assistant?: import('../assistant-door.js').AssistantRequest
  /** Set while a phone or a browser archives, deletes or wraps: neither shows what went to the Trash, so a test report stays. */
  readonly untold?: true
  observe(listener: (event: WireNotification) => void): () => void
  /** A window is looking at this chat: what has come of its turns' commits since they ended (`turn-commits.ts`). */
  readonly lookForCommits: (runtime: RuntimeId, id: SessionId) => void
  readonly sessionIndex: Pick<import('../session-index.js').SessionIndex, 'simulatorStatus' | 'get' | 'knownIds' | 'everIn' | 'takeBackUnused' | 'removeSimulator' | 'turnReverted' | 'setTurnReverted' | 'turnWork' | 'folder' | 'folderSince' | 'copyFolderSince' | 'repo'> & {
    list(params: HostParams<'session/index'>): Page<SessionSummary>
    /** The listed conversations whose name matches, on any page of `list`, of every registered agent. */
    named(query: string, limit: number, includeTeamSeats?: boolean): { readonly data: readonly SessionSummary[]; readonly complete: boolean }
    /** Whether any retained own conversation, on any runtime ever registered, has finished a turn. */
    worked(): boolean
    /** The folder is a worktree the desk made for this conversation, and no other ever worked there. */
    worksAlone(runtime: RuntimeId, id: SessionId, path: string): boolean
    record(session: Session): void
    reopen(session: Session): void
    refreshMissingFolder(cwd: string, runtime: RuntimeId, id: SessionId): Promise<boolean | undefined>
    opened(runtime: RuntimeId, id: SessionId): void
    pins(): readonly string[]
    setPinned(runtime: RuntimeId, id: SessionId, pinned: boolean): void
    markUnread(runtime: RuntimeId, id: SessionId): void
    setTitle(runtime: RuntimeId, id: SessionId, title: string | null): void
    archived(runtime: RuntimeId, id: SessionId): boolean
    /** What a conversation is called in the list. */
    title(runtime: RuntimeId, id: SessionId): string | null
    /** Writes what still waits to be written of its row. */
    flush(runtime: RuntimeId, id: SessionId): void
    setArchived(runtime: RuntimeId, id: SessionId, archived: boolean): void
    /** What the agent's own archive says about a conversation already on the list. */
    confirmArchived(runtime: RuntimeId, id: SessionId, archived: boolean): void
    remove(runtime: RuntimeId, id: SessionId): void
    setRemoved(runtime: RuntimeId, id: SessionId, removed: boolean): { undoUntil: number | null }
    deleted(runtime: RuntimeId, id: SessionId): void
  }
  readonly history: {
    import(runtime: RuntimeId): void
    cancel(runtime: RuntimeId): void
    status(runtime: RuntimeId): HostResult<'history/status'>
    list(params: HostParams<'history/list'>): Promise<HostResult<'history/list'>>
    removeImported(runtime: RuntimeId): Promise<HostResult<'history/removeImported'>>
    clearCached(): Promise<HostResult<'history/clearCached'>>
  }
  readonly names: SessionNames
  /** The names chats got from their own agents, when the desk asked. */
  readonly chatNames: import('../chat-names.js').ChatNames
  /** The model and effort each conversation last ran a turn on, read back after a restart. */
  readonly lastPicks: import('../session-picks.js').SessionPicks
  readonly terminals: Terminals
  readonly servers: import('../servers.js').DevelopmentServers
  /** Plugin jobs and the artifacts they made: the desk's record, the Jobs list, a panel's starts and reads. */
  readonly jobs: import('../plugin-jobs.js').PluginJobs
  /** Asks to run servers outside the sandbox: `once` is for the start that asked, `always` for the conversation. */
  allowServersOutsideSandbox(caller: import('../servers.js').ServerCaller, command: string, signal: AbortSignal): Promise<'always' | 'once' | false>
  readonly storage: import('../storage.js').Storage
  readonly sessionWorktrees: import('../session-worktrees.js').SessionWorktrees
  /** What still runs in a worktree or for a conversation: turns, background tasks and terminals. */
  readonly stillRunning: import('../still-running.js').StillRunning
  readonly worktrees: Worktrees
  /** The merges back asked for ahead of a turn's end, which the host makes. */
  readonly mergesWhenDone: import('../merge-when-done.js').MergesWhenDone
  /** Which app windows are connected, or may come back. */
  readonly windows: import('../desk-windows.js').DeskWindows
  readonly team: Team
  /** The phone link's controls; refuses with `phone-link-unavailable` where the link is not running. */
  readonly features: Pick<import('../features.js').DeskFeatures, 'read' | 'set' | 'repair'>
  readonly phone: Omit<import('../phone-link.js').PhoneLinkControl, 'onChange' | 'screen' | 'signIns' | 'notes' | 'refresh'>
  /** Redacted, phone-sized projections of sessions, Teams and spend; what a paired phone may read of the desk's work. */
  readonly phoneWorkspace: Pick<import('../phone-workspace.js').PhoneWorkspace, 'sessionsList' | 'teamsList' | 'dashboardRead'>
  /** The phone's projected work, ordinary session controls and approval answers. */
  readonly phoneWork: Pick<import('../phone-work.js').PhoneWork, 'offeredProjects' | 'snapshot' | 'sessionsList' | 'sessionsSearch' | 'sessionOpened' | 'sessionSteer' | 'sessionUnread' | 'sessionTasks' | 'sessionTaskStop' | 'teamFindings' | 'teamFindingsDecide' | 'teamCheckPreview' | 'teamCheckRetry' | 'leadSteer' | 'sessionRename' | 'sessionArchive' | 'sessionPin' | 'sessionDelete' | 'teamStart' | 'teamFlows' | 'teamPreview' | 'teamReceipt' | 'teamRunRead' | 'teamChanges' | 'teamStop' | 'sessionStart' | 'agentModels' | 'sessionSend' | 'sessionSendOnce' | 'sessionContinueInCopy' | 'sessionOption' | 'sessionModel' | 'sessionQueue' | 'stop' | 'threadReadForPhone' | 'sessionChanges' | 'threadPhotos' | 'approvalDecide' | 'questionAnswer' | 'teamWrap'>
  /** Plugins' cards for the phone: the list, a card, a piece of its media, a press and an answer (`phone-cards.ts`). */
  readonly commands: Pick<import('@harnessdesk/cordis-host').CommandConsent, 'run' | 'answer'>
  readonly phoneCards: Pick<import('../phone-cards.js').PhoneCards, 'list' | 'read' | 'media' | 'press' | 'answer'>
  readonly phoneNotes: Pick<import('../phone-notes.js').PhoneNotes, 'notes' | 'mute'>
  /** This computer's agents, signed in from a paired phone through their own sign-in (`phone-signin.ts`). */
  readonly phoneSignIns: Pick<import('../phone-signin.js').PhoneSignIns, 'list' | 'start' | 'code' | 'cancel'>
  /** Person-owned controls, reachable from the window only. */
  readonly leadChatControl: {
    reset(): Promise<import('@harnessdesk/protocol').LeadChatControlList>
    list(): Promise<import('@harnessdesk/protocol').LeadChatControlList>
    takeOver(id: string): Promise<import('@harnessdesk/protocol').LeadChatControlList>
    handBack(id: string): Promise<import('@harnessdesk/protocol').LeadChatControlList>
  }
  readonly leadChats: Pick<import('../lead/chats.js').LeadChats, 'list' | 'read' | 'start' | 'send' | 'stop'>
  /** The Lead's work ledger; refuses with `lead-unavailable` while no Lead runs here. */
  readonly leadWork: Pick<import('../lead/work.js').LeadWorkLedger, 'board' | 'read' | 'note' | 'close' | 'setReminder' | 'cancelReminder' | 'clearReminder'> & {
    readonly check: (params: HostParams<'lead/work/check'>) => Promise<HostResult<'lead/work/check'>>
    readonly approve: (params: HostParams<'lead/work/approve'>) => Promise<HostResult<'lead/work/approve'>>
    readonly judge: (params: HostParams<'lead/work/judge'>) => Promise<HostResult<'lead/work/judge'>>
  }
  /**
   * The person is stopping chat `runtime:session` (from the window or a phone), so the work ledger says the stop was
   * theirs. Called right before the interrupt is sent; it returns at once and never throws, so a stop is never held up
   * by the ledger. The returned function takes the record back when the interrupt fails. Does nothing while no Lead runs.
   */
  personStopping(chat: string): () => void
  /**
   * A conversation's turn is about to be interrupted, from any door: its
   * browser questions are withdrawn and a browser handed to the person comes back as cancelled.
   * What was allowed for the turn lapses when the turn ends, not here, so a
   * failed interrupt leaves it in place. Never throws.
   */
  browserTurnStopped(runtime: string, sessionId: string): void
  /**
   * Conversations stuck at a usage limit: what is live, for a reconnecting window, and the person's answer to one.
   * `decide` refuses with `CarryOnStaleError` when the incident is no longer asking or the target is no longer offered.
   */
  readonly carryOn: {
    list(): readonly import('@harnessdesk/protocol').CarryOnIncidentView[]
    decide(input: import('@harnessdesk/protocol').CarryOnDecision): Promise<import('@harnessdesk/protocol').CarryOnIncidentView>
    historyChanged(runtime: string, sessionId: string): void
  }
  /** Seen marks, the away digest, the morning brief and the state of each ask; refuses while no Lead runs here. */
  readonly leadPresence: Pick<import('../lead/presence.js').LeadPresenceStore, 'read' | 'dismiss' | 'brief' | 'updateBrief'>
  /** Each project's table of modes for the steps installed plugins declare; a proposal changes no mode. */
  readonly pendingConsent: Pick<import('../consent/pending.js').PendingConsent, 'read' | 'answer'>
  readonly consent: Pick<import('../consent/policy.js').ConsentPolicy, 'view' | 'review' | 'checkReview' | 'set' | 'propose' | 'decline'>
  /** Autonomy modes, the three rule sections with their versions, and goal deadlines; refuses while no Lead runs here. */
  /** What runs the Lead. The desk's own window alone may change it. */
  readonly leadAgent: { view(): Promise<import('@harnessdesk/protocol').LeadAgentView>; choose(choice: import('@harnessdesk/protocol').LeadAgentChoose): Promise<import('@harnessdesk/protocol').LeadAgentView>
    setAway(agent: string, on: boolean): Promise<import('@harnessdesk/protocol').LeadAgentView> }
  readonly leadAutonomy: Pick<import('../lead/autonomy.js').LeadAutonomyStore, 'view' | 'set' | 'rules' | 'updateRules' | 'setDeadline' | 'proposeMode' | 'proposeRules' | 'decide'>
  leadWakesRead(): Promise<HostResult<'lead/wakes/read'>>
  leadUsageSummary(): Promise<HostResult<'lead/usage/summary'>>
  leadDeskSummary(params: HostParams<'lead/desk/summary'>): Promise<HostResult<'lead/desk/summary'>>
  leadThreadRead(): Promise<HostResult<'lead/thread/read'>>
  leadThreadSend(params: HostParams<'lead/thread/send'>): Promise<HostResult<'lead/thread/send'>>
  leadThreadWaiting(params: HostParams<'lead/thread/waiting'>): Promise<HostResult<'lead/thread/waiting'>>
  leadCardDecide(params: HostParams<'lead/card/decide'>): Promise<HostResult<'lead/card/decide'>>
  leadApprovalRevoke(params: HostParams<'lead/approval/revoke'>): Promise<HostResult<'lead/approval/revoke'>>
  leadActionPerform(params: HostParams<'lead/action/perform'>): Promise<HostResult<'lead/action/perform'>>
  mentionBudgetRead(): Promise<HostResult<'lead/mentionBudget/read'>>
  mentionBudgetConfigure(params: HostParams<'lead/mentionBudget/configure'>): Promise<HostResult<'lead/mentionBudget/configure'>>
  leadSettingsRead(): Promise<HostResult<'lead/settings/read'>>
  leadSettingsUpdate(params: HostParams<'lead/settings/update'>): Promise<HostResult<'lead/settings/update'>>
  leadStop(params: HostParams<'lead/stop'>): Promise<HostResult<'lead/stop'>>
  leadResume(params: HostParams<'lead/resume'>): Promise<HostResult<'lead/resume'>>
  leadSteer(params: HostParams<'lead/steer'>): Promise<HostResult<'lead/steer'>>
  leadRepeatControl(params: HostParams<'lead/repeat/control'>): Promise<HostResult<'lead/repeat/control'>>
  leadBudgetRaise(params: HostParams<'lead/budget/raise'>): Promise<HostResult<'lead/budget/raise'>>
  leadSpendLimitSet(params: HostParams<'lead/spendLimit/set'>): Promise<HostResult<'lead/spendLimit/set'>>
  leadScheduleRead(): Promise<HostResult<'lead/schedule/read'>>
  leadScheduleUpdate(params: HostParams<'lead/schedule/update'>): Promise<HostResult<'lead/schedule/update'>>
  leadMemoryRead(): Promise<HostResult<'lead/memory/read'>>
  leadMemoryUpdate(params: HostParams<'lead/memory/update'>): Promise<HostResult<'lead/memory/update'>>
  /** The Lead's memory as Settings and the phone show it: Core, Archive, To review and History. */
  leadMemoryView(): Promise<HostResult<'lead/memory/view'>>
  /** The person's edits, and Undo; the person's entries change only here. */
  leadMemoryChange(params: HostParams<'lead/memory/change'>): Promise<HostResult<'lead/memory/change'>>
  /** A proposal, scanned before it reaches the person's inbox. */
  leadMemoryPropose(params: HostParams<'lead/memory/propose'>): Promise<HostResult<'lead/memory/propose'>>
  leadMemorySearch(params: HostParams<'lead/memory/search'>): Promise<HostResult<'lead/memory/search'>>
  /** How full the Lead's conversation is, how much of it the provider read from its cache, and its checkpoints. */
  leadContextRead(): Promise<HostResult<'lead/context/read'>>
  /** The same, as one figure with no summary text: what the Lead reads about itself and a phone shows. */
  leadContextUse(): Promise<HostResult<'lead/context/use'>>
  /** The person's inbox, built from the Lead's window, the desk's needs-you work and the kept notices. */
  leadInbox(): Promise<HostResult<'lead/inbox/read'>>
  /** The person's "Summarise now": one compaction, refused while the Lead is answering. */
  leadContextCompact(): Promise<HostResult<'lead/context/compact'>>
  readonly leadStarts?: Pick<import('../lead/budgets.js').LeadBudgets, 'validateStart'>
  readonly flows: Flows
  readonly pluginFlows: PluginFlows
  readonly flowSteps: Pick<FlowStepValidation, 'preview' | 'validate'>
  /** Previews a flow, non-executing, and mints the one token `flow/start-goal` redeems. */
  readonly flowPreviews: FlowPreviews
  /** Previewed, journaled conversion of a legacy flow to the Agent format, or a customization into the project. */
  readonly flowUpdates: FlowUpdates
  /**
   * Authoring saves: an Agent, a flow or a project's triggers, previewed
   * whole and written in one journaled transaction on the queue flow updates
   * share. Narrowed to the verbs the wire has.
   */
  readonly authoring: Pick<
    AuthoringPlane,
    'read' | 'removeFlow' | 'patch' | 'preview' | 'apply' | 'pending' | 'resume' | 'discard' | 'renderShape' | 'triggerDraft' | 'renderTriggers' | 'rewriteAgent'
  >
  /** A front-door start's dry run: its context resolved on the host, its token strict and bound to that target. */
  readonly frontDoor: {
    preview(input: import('@harnessdesk/protocol').FrontDoorPreviewInput): Promise<import('@harnessdesk/protocol').FrontDoorPreview>
  }
  readonly goals: GoalPlane
  readonly lanes: import('../goals/lanes.js').LaneAllocator
  readonly laneSettings: {
    read(): import('@harnessdesk/protocol').LanePreferences
    set(value: import('@harnessdesk/protocol').LanePreferences): Promise<import('@harnessdesk/protocol').LanePreferences>
  }
  readonly laneEnvironment: {
    /** The lane's six values for a checkout, whatever runtime asks; pass them through `laneEnvironmentFor`. */
    forCheckout(cwd: string): Readonly<Record<string, string>> | undefined
    /** A durable Seat's lane values, already narrowed to what its runtime can take per session. */
    forSession(runtime: string, sessionId: string): Promise<Readonly<Record<string, string>> | undefined>
  }
  /**
   * The Agent roster: who can be seated, and what each one is for.
   *
   * Not `options.agents`, which is the ACP registry — the runtimes this desk
   * can start. An Agent is who does the work; a runtime is what it runs on.
   */
  readonly agents: Agents
  /** This machine's seats for its Agents: `seating.json`, which replaces an Agent's `prefer` here. */
  readonly seating: MachineSeatingFile
  /**
   * The evidence plane: every Seat this desk kept, what it observed, and the
   * project checks it runs once a person has seen them. Its own store, never
   * the usage ledger (`ledger()`).
   */
  readonly evidence: EvidencePlane
  /**
   * Phase 12's attachment freeze — optional so a build that has not wired it
   * yet keeps today's behavior exactly: `seatAgent` skips every attachment
   * step entirely when this is absent, the same as it does when an Agent
   * declares nothing. When present, `prepare` must be called before a
   * runtime session is created and `record` once (and only once) after it
   * answers back; neither is ever called for an Agent with no declarations.
   */
  readonly attachments?: {
    prepare(subject: AttachmentSubject): Promise<PreparedAttachments>
    preflight(subject: AttachmentSubject): Promise<NonNullable<FlowPreviewSeat['attachments']>>
    record(seat: SeatRecord, prepared: PreparedAttachments, receipt: SessionAttachmentReceipt): Promise<SeatAttachmentsRecord>
    /** Task 5's own two person-facing verbs on Task 1's trust store — a preview names exact bytes, an approval names exactly the token that preview minted. */
    readonly trust: {
      preview(subject: AttachmentSubject, entries: readonly ResolvedAttachment[], options?: { readonly runtimeName?: string; readonly expectedFolder?: WorkspaceFolderBinding }): Promise<AttachmentReview>
      approve(token: string, options?: { readonly acknowledgeHidden?: boolean }): Promise<void>
    }
    /** A Seat's frozen attachment history, by immutable Seat id — Task 3's own durable receipts, read back for the Agent page and the Library. */
    seatRecord(seat: SeatId): Promise<SeatAttachmentsRecord | null>
    /**
     * Task 1's catalog for one Agent, against this desk's own Library home —
     * the one read every attachment surface shares, so the Agent page, a
     * review and a Seat's preparation never resolve a name two ways.
     */
    declarations(entry: AgentEntry, root: string): Promise<AttachmentResolution>
    /**
     * Whether this conversation's Seat carries — or should carry — a filter
     * (a frozen one, one that was lost, or an Agent that now declares
     * attachments): such a conversation is reopened only through the host's
     * shared reopen (`sessions.live`), which applies it or refuses.
     */
    carriesFilter(runtime: RuntimeId, sessionId: SessionId): Promise<boolean>
    /** Why forking this conversation is refused — a fork would run with no filter — or null. */
    forkRefusal(runtime: RuntimeId, sessionId: SessionId): Promise<string | null>
  }
  /**
   * The findings ledger, read and decided by a person. Narrower than the
   * findings plane itself: a Seat's own scoped read and its raise/repair/
   * verdict tools stay behind the Team capability (`Team.attachFindings`),
   * never reachable through a wire method.
   */
  readonly pictures: import('../pictures.js').Pictures
  readonly findings: {
    play(input: HostParams<'finding/play'>): Promise<HostResult<'finding/play'>>
    list(input: { readonly goal: GoalId; readonly cursor?: string; readonly filter?: 'all' | 'open' | 'blocking' }): Promise<FindingPage>
    read(input: { readonly goal: GoalId; readonly finding: FindingId; readonly cursor?: string }): Promise<FindingDetailPage>
    carry(input: CarryFindingsInput): Promise<readonly FindingView[]>
    setPublication(goal: GoalId, revision: number, enabled: boolean): Promise<GoalView>
    run(input: { readonly goal: GoalId; readonly run: string }): Promise<FindingRunView>
    decide(input: HostParams<'finding/decide'>, options?: { readonly beforeWrite: () => void }): Promise<FindingRunView>
    /** A run's postings a person has to look at, and what a backfill would post now. */
    publications(input: { readonly goal: GoalId; readonly run: string }): Promise<FindingPublicationsView>
    /** Post again, skip or backfill, on a run of this Goal. */
    publish(input: { readonly goal: GoalId; readonly run: string; readonly action: FindingPublishAction }): Promise<FindingPublicationsView>
  }
  readonly provenance: Pick<ProvenancePlane, 'read' | 'status' | 'setCapture' | 'retry' | 'seat'>
  /** A project's run record: jobs, answers, publications and each turn's files, read-only. */
  readonly runRecord: Pick<RunRecord, 'read'>
  readonly editor: EditorPlane
  readonly gateways: GatewaySupervisor
  readonly catalogs: CatalogRefresher

  /** Built the first time something asks, so boot pays for neither. */
  usage(): UsageService
  ledger(): Ledger
  /**
   * What a person has set for one account's plan fee and key budget:
   * `~/.harnessdesk/plans.json`, folded into every `UsageReport` by the
   * `UsageService` overlay this context wires up (`planOverlay`) — never by
   * a handler here, so the merge rule (a vendor fee always wins) lives in
   * one place, `usage/plan-merge.ts`. `read` answers one account's own
   * stored entry and matching suggestion, keyed the same way `set` writes.
   */
  readonly plans: {
    read(params: import('@harnessdesk/protocol').PlanReadParams): Promise<import('@harnessdesk/protocol').PlanRead>
    set(input: import('@harnessdesk/protocol').PlanSetInput): Promise<import('@harnessdesk/protocol').PlanEntry>
    entryFor(runtime: RuntimeId, account: string): Promise<import('@harnessdesk/protocol').PlanEntry | null>
  }
  libraryUpdates(): LibraryUpdates
  librarySources(): LibrarySources
  libraryUsage(): LibraryUsageReader
  /** Test connection: starts one declared MCP server, or reaches its URL, once per click. */
  mcpConnectionTests(): McpConnectionTests
  /** Read-only Insight reports plus the explicitly reviewed local seating action. */
  readonly insight: Pick<InsightPlane, 'goal' | 'goals' | 'usage' | 'agent' | 'compare' | 'previewOrder' | 'applyOrder'>
  /**
   * Intake: a project's committed triggers as this machine stands on them,
   * and the person's own controls. The only way a handler reaches triggers;
   * every mutation here is a person's, and none is ever an Agent's tool.
   */
  readonly intake: Pick<IntakePlane, 'list' | 'preview' | 'arm' | 'disarm' | 'rebaseline' | 'preferences' | 'setPreferences' | 'history' | 'goal' | 'decisions' | 'reevaluate' | 'reviewUnconfirmedStop' | 'unconfirmedStops' | 'setMode' | 'triage' | 'triageStops' | 'triageTriggers'>

  /** The extension kernel, or a refusal that names the build. */
  extensions(): ExtensionHost
  /**
   * Runs a plugin's tool for an assistant, in the open project named or the one the window has open. The call belongs
   * to no conversation, so nothing in it can ask the person: a plugin that would ask refuses it instead.
   */
  runAssistantTool(tool: ContributionId, args: unknown, options: { readonly project?: string; readonly signal?: AbortSignal; readonly repository?: boolean; readonly stillAllowed?: () => void }): Promise<{
    readonly result: import('@harnessdesk/protocol').ToolResult; readonly project: string | null
  }>
  /** Allow proposed APIs (Customize › Plugins): whether plugins that name proposed APIs may run. */
  readonly proposedApi: Pick<import('../proposed-api.js').ProposedApiSwitch, 'read' | 'set'>
  /** Reload from the command line (Customize › Plugins): whether `plugin/reload` answers. */
  readonly pluginReload: Pick<import('../plugin-reload.js').PluginReloadSwitch, 'read' | 'set' | 'allowed'>
  suggestContext(id: ContributionId, query: string, scope: ScopeQuery): Promise<readonly ContextSuggestion[] | null>

  /** Fans a notification out to every connected client. */
  push(notification: WireNotification): void

  readonly runtimes: {
    /** The runtime a request names, or a refusal that quotes the id it named. */
    resolve(params: unknown): AgentRuntime
    get(id: string): AgentRuntime | undefined
    all(): readonly AgentRuntime[]
    ids(): Set<string>
    /** The runtime's own `info` overlaid with what the host knows about it. */
    infoOf(runtime: AgentRuntime): RuntimeInfo
    /** The captured registration behind this runtime, if it still owns the id. */
    installOwner(runtime: AgentRuntime): AgentRuntime | undefined
    /** Runtimes whose usage the person has not switched off. */
    metered(): readonly AgentRuntime[]
    /** The runtime's extension plane, or a refusal that names the runtime. */
    extensionsOf(params: unknown): NonNullable<AgentRuntime['extensions']>
    /** The runtime's filesystem view, or the host's own when it has none. */
    files(runtime: RuntimeId | undefined): RuntimeFiles
    /** Brand-deduped, for the library engine. */
    inventory(): Promise<InventoryAgent[]>
    register(runtime: AgentRuntime): void
    unregister(id: RuntimeId, removeRegistration?: () => Promise<void>): Promise<void>
    resources(): Promise<readonly import('@harnessdesk/protocol').RuntimeResources[]>
    recycle(runtime: AgentRuntime): Promise<boolean>
    prepareIntent(runtime: AgentRuntime): Promise<void>
    ensureStarted(runtime: AgentRuntime): Promise<void>
    warm(runtime: AgentRuntime): void
    /** Reads the PATH again, then asks again, in the background, the runtimes that had no program they could run. */
    lookAgain(): Promise<void>
    start(runtime: AgentRuntime): Promise<void>
    bindUsage(runtime: RuntimeId, binding: { meter?: UsageMeter; corpus?: CorpusSpec['kind']; root?: string; remote?: RemoteEventsSource; deskTurns?: boolean }): void
  }

  readonly sessions: {
    noteChatSender?(at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, sender: 'phone' | 'desktop'): void
    interrupt(runtime: RuntimeId, live: AgentSession): Promise<void>
    /** Takes back every approval and question a conversation still waits on. Its agent is told, and nobody waits for it. */
    withdrawQuestions(runtime: RuntimeId, id: SessionId, reason: string): Promise<void>
    archive(params: HostParams<'session/archive'>): Promise<HostResult<'session/archive'>>
    delete(params: HostParams<'session/delete'>): Promise<HostResult<'session/delete'>>
    terminalFolder(runtime: RuntimeId, id: SessionId, cwd: string, expected?: WorkspaceFolderBinding): Promise<WorkspaceFolderBinding>
    coordinatedResume<U>(runtime: AgentRuntime, id: SessionId, options: (check: () => void) => Promise<Partial<import('@harnessdesk/protocol').SessionOptions>>,
      complete: (live: AgentSession, authority: OpenAuthority) => Promise<U>): Promise<U>
    /** Refuse new work in a conversation retained by a wrapped Team. */
    assertDispatchable(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): void
    /** Hold new work against Wrap through reopening and runtime acceptance. */
    dispatch<T>(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, work: (live: AgentSession) => Promise<T>): Promise<T>
    /**
     * The live handle for a conversation, reopening it when the agent restarted underneath.
     * A reopen runs on the route a caller names, which is where the conversation runs, not a pick the person made.
     */
    live(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly route?: ResolvedModelRoute }): Promise<AgentSession>
    /** The host's record of a conversation, or a refusal. */
    record(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): SessionRecord
    prepareReopenTranscript(runtime: RuntimeId, id: SessionId): Promise<void>
    prepareEviction(params: HostParams<'session/prepare-eviction'>): Promise<HostResult<'session/prepare-eviction'>>
    cacheSnapshot(params: HostParams<'session/cache-snapshot'>): HostResult<'session/cache-snapshot'>
    conflictOwners(runtime: RuntimeId, id: SessionId): readonly string[]
    discardConflictOwners(owners: readonly string[]): void
    /** Establish a base only when the current full record exactly matches the saved row. */
    noteReconciled(record: SessionRecord, read: Session): void
    /**
     * A full read, enriched from the host's own transcript where the backend's is thin. An archived conversation goes
     * back on the list with it, unless `keepArchived`.
     */
    read(runtime: AgentRuntime, id: SessionId, options?: { readonly keepArchived?: boolean }): Promise<Session>
    /** Joins a live handle to the registry and announces it. */
    attach(runtime: AgentRuntime, id: SessionId, live: AgentSession): Session
    /**
     * Notes which of the extra folders in `request`, the options about to be handed an agent to create a conversation,
     * the host derived from its project's links (`project`), as against those a caller asked for. The creation is then
     * judged by what was read when they were derived, and the disk is not read a second time to tell the two apart:
     * a moment's silence from it would count the project's own folders against the conversation for good.
     */
    noteProjectRoots(request: object, project: readonly ProjectRoot[]): void
    withRepos(page: Page<SessionSummary>): Promise<Page<SessionSummary>>
    routeToHolders(runtime: AgentRuntime, page: Page<SessionSummary>): Page<SessionSummary>
    applyArchive(runtime: AgentRuntime, page: Page<SessionSummary>, filter: ArchiveFilter): Promise<Page<SessionSummary>>
    /** The busy refusal with its holder named, when the holder can be found. */
    busyElsewhere(runtime: AgentRuntime, id: SessionId, error: unknown): Promise<SessionBusyError>
    /** Why a conversation could not be reopened, in a sentence that names the agent. */
    cannotReopen(runtime: AgentRuntime, error: unknown): string
    /** Lets go of a conversation's handle once nothing is happening in it, keeping its picks for the reopen. */
    releaseQuiet(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): Promise<void>
    /** Notes, before it opens, whether a conversation is opened only to be read. */
    opening(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly reading: boolean }): void
    /** Closes a pane's current handle and lets later opens wait for its release. */
    closePane(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): Promise<void>
    /**
     * A pane closed while its conversation is working: true when the close is put off until the work ends, so the
     * turn is never cut off by a pane going away; false when there is nothing in flight and the caller closes now.
     */
    closePaneWhenQuiet(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): boolean
    /** Persist and unload a closed conversation's body, keeping its metadata and reopen state. */
    releaseBody(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): Promise<void>
  }

  /**
   * Conversations the desk opens for a seat rather than for a person at a
   * composer: a flow's roles, and an Agent.
   *
   * The same three verbs the flow engine's port is built from, so there is
   * one way to open a seat — one set of picks applied, one set of switches
   * nobody asked for turned off, one read-back of what is running — and what
   * a flow and an Agent are seated on cannot drift apart.
   */
  readonly seats: {
    applyPicks(live: AgentSession, seat: FlowSeat, kept?: ReadonlySet<string>): Promise<void>
    /**
     * Opens a conversation on the seat, in `cwd`, named `title`, puts it on
     * the seat's picks, and answers with what it is actually running, read
     * back once the picks are in. A pick the runtime declines is not an
     * error here: the caller compares, and decides. A failure leaves nothing
     * open: a conversation that opened and then failed is discarded first
     * (`discard`), the failure is thrown as it came, and what the discard
     * left is noted beside it (`leftOnFailure` in `agent-seating.ts`). A
     * runtime that answers with a conversation the desk already holds fails
     * it at once, noted `alreadyHeld`, with nothing done to that conversation.
     *
     * The conversation is held for the seating until it is kept
     * (`recordAgent`), retired, or discarded; only while it is held can it be
     * discarded.
     */
    open(
      seat: FlowSeat,
      where: {
        readonly cwd: string
        readonly project?: string
        readonly expectedFolder?: WorkspaceFolderBinding
        readonly title: string
        readonly environment?: Readonly<Record<string, string>>
        /** The role's frozen ceiling, applied before the runtime opens the conversation. */
        readonly ceiling?: CeilingLevel
        readonly runtimeServers?: readonly string[]
        /** Phase 12's frozen, isolated skill/server filter, prepared before this call — never computed from the session it opens. */
        readonly attachments?: SessionAttachments
        /** Plugin tools this conversation is not offered; absent, `ask_agent` is withheld (only a Flow seat whose role may ask is offered it). */
        readonly withheldTools?: readonly string[]
        /**
         * Limits narrow this Seat (the ones it is carried): its agent is told so as it opens, before there is a record of them to say
         * it, and answers none of its own requests (`SessionOptions.narrowed`). Absent, the open says nothing of it.
         */
        readonly narrowed?: true
      },
    ): Promise<OpenedSeat>
    /** Hands a seated conversation its standing order: one message, one turn. */
    order(runtime: string, sessionId: string, text: string): Promise<void>
    /** Set the runtime's controls and read them back before the standing order runs. */
    hold(runtime: string, sessionId: string, level: CeilingLevel): Promise<SeatHold>
    /**
     * Holds the limits a Seat is carried by the controls its runtime names for each dimension they narrow, and reads each back:
     * why one of them is only asked of the agent, or null when every one is held. The seating keeps a Seat only on null.
     */
    holdLimits(runtime: string, sessionId: string, grant: CapabilityGrant): Promise<string | null>
    /**
     * Why what `holdLimits` read back of a Seat can no longer be relied on, or null: asked once more just before the Seat is kept, since
     * a call its agent was slow to answer, or a hold that came after, may have changed what was read back. Null too for a Seat whose
     * limits were not held at all, which has nothing read back to lose.
     */
    limitsUnsettled(runtime: string, sessionId: string): string | null
    /**
     * Closes a conversation a seating opened and will not use, and lets the
     * host's handle on it go. Resolves once it is gone, so the next seat can
     * be opened without two ever being open at once.
     */
    retire(runtime: string, sessionId: string): Promise<void>
    /**
     * Takes a seat a seating opened and passed over out of the world: closed,
     * let go, deleted where its runtime keeps it, forgotten by the desk, and
     * dropped from every window. Answers what it was left as, or null when
     * nothing is left.
     *
     * Only ever the conversation the seating itself opened, untouched: one a
     * window read, reopened or wrote to while it was open, or one a turn
     * started on, is left as it is (`inUse`) — its handle not even closed when
     * somebody is already in it. One its runtime cannot or will not delete is
     * archived and keeps its name (`kept`, `undeleted`).
     */
    discard(runtime: string, sessionId: string): Promise<SeatLeft | null>
    /**
     * Records which Agent a conversation was seated as, the digest of the
     * brief it was handed and the permission it was told it holds, tells every
     * window, and answers the conversation as the host now holds it. Kept by
     * the host from then on, over whatever the runtime re-announces
     * (`SessionRecord.seatedAs`).
     */
    recordAgent(runtime: string, sessionId: string, seated: SeatedAs): Session
  }

  readonly ceilings: {
    answerHeld(runtime: string, sessionId: string, approvalId: string, decision: ApprovalDecision, delivering?: () => void): boolean
    settleHeld(runtime: string, sessionId: string): void
  }

  /** HarnessDesk's own grants: read a conversation's, let the person set a chat's, and carry one onto a fork, or a review's conversation of its own. */
  readonly grants: {
    view(at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): GrantView
    set(params: HostParams<'session/grant/set'>): Promise<GrantView>
    /**
     * Holds again, on the handle a conversation has now, the limits stored for it: for an open that does not go through the host's own
     * reopen, since what an earlier handle was set to proves nothing of the one that opens after it. Nothing for one with no limits stored.
     */
    hold(at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): Promise<void>
    /** `act` is what the new conversation is, so that a source that cannot be read says what to ask again: a fork unless said. */
    carry(from: { readonly runtime: string; readonly sessionId: string }, to: { readonly runtime: string; readonly sessionId: string }, act?: 'fork' | 'review'): void
    /**
     * Changes the folders a conversation works in, by `apply` on the handle it has: under the turn limits are held under on that
     * handle, so that a hold proves the folders the handle has when the change is done, and a change that comes while limits are being
     * held is judged when it has its turn, with them stored. Throws a sentence, and applies nothing, when the limits of the
     * conversation narrow it, or may, and `patch` moves its folders: limits name folders, and a hold proved them on the folders the
     * handle had, so a conversation moved to others is held to nothing that was proved. A patch that names the folders as they stand
     * moves none. Nothing is refused for a conversation whose limits narrow nothing.
     */
    changeFolders(at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, patch: Readonly<Record<string, unknown>>, apply: (live: AgentSession) => Promise<void>): Promise<void>
  }

  readonly questions: {
    /**
     * Hears a person's answer to a question whose turn is already over — an
     * unattended Seat's, stopped by its deadline — by handing it to the Seat
     * in a turn of its own and letting its run go on. False when the question
     * is not one of those, so the answer goes to the live turn as usual.
     * Throws a sentence, the question kept, when it is and cannot be heard now.
     */
    answerStopped(runtime: string, sessionId: string, approvalId: string, decision: ApprovalDecision, delivering?: () => void): Promise<boolean | 'expired'>
  }

  readonly queue: {
    /** Announces a conversation's queue as it now stands. */
    push(record: SessionRecord): void
    /** Sends the next queued message, if the conversation is idle and the queue is not held. */
    drain(record: SessionRecord): Promise<void>
    /** The person asked for the queue to go on: for the message at its head that is their own word, as Send now is. */
    ownResume(record: SessionRecord): void
    nextId(): string
    retiredPersonSeat(record: SessionRecord): string | null
    /** Notes the folder at the press of a person's message that now waits, for what is new since it. Never holds anything up. */
    noteQueued(record: SessionRecord, message: import('@harnessdesk/protocol').QueuedMessage): void
    /** The same for words that join the running turn; `settleNote` says whether they went. */
    noteJoining(record: SessionRecord, input: readonly UserContent[]): Promise<import('../since-message.js').TakenMark | undefined>
    settleNote(mark: import('../since-message.js').TakenMark | undefined, went: boolean): Promise<void>
    /** Replaces one queued message in place, refusing stale or currently delivering ids, and a change the disk does not take. */
    update(record: SessionRecord, id: string, input: readonly UserContent[]): void
    /** Takes back one waiting message, or all of them. Refused, with nothing taken back, where the disk does not take it. */
    takeBack(record: SessionRecord, id?: string): void
    /**
     * Whether the conversation can take a message right now: a turn is running,
     * or a direct send is still on its way to the agent. The second half is
     * what the session alone cannot say — `send` resolves on acceptance and
     * the turn's own `turn/started` arrives afterwards, so for that round trip
     * the session still reads idle.
     */
    busy(record: SessionRecord): boolean
    /**
     * Sends straight to the live conversation, counting it busy until the agent has answered. A caller already
     * inside `sessions.dispatch` passes the conversation it was handed as `held`: the send is that dispatch, and the
     * Wrap fence is not asked a second time.
     */
    sendNow(record: SessionRecord, input: readonly UserContent[], held?: AgentSession, effectStarted?: EffectStarted,
      admitLive?: DispatchAdmission<AgentSession>, personSeat?: string | null, older?: ReadonlySet<string>,
      /** The person sent it themselves, from a window or their own phone or browser: not the Lead, an assistant or a due time. */
      own?: boolean, sender?: 'phone' | 'desktop'): Promise<TurnId>
    /**
     * Sends one waiting message now. Idle, it goes first. Mid-turn it is added to the running turn when `steer`
     * says the runtime can take that; otherwise `stop` ends the turn and the message opens the next one.
     */
    sendQueuedNow(record: SessionRecord, id: string, how: { readonly steer: boolean; readonly stop: () => Promise<void>; readonly admitted?: () => void }): Promise<void>
    /**
     * Sends a refusal's reason as soon as the agent can take it: into the running turn when `steer` says the runtime can
     * take that, and then true; else first, at once on an idle conversation or when the running turn ends, however it
     * ends. What else a held queue holds stays held. Never stops anything.
     */
    goesNext(record: SessionRecord, id: string, how: { readonly steer: boolean }): Promise<boolean>
    /** A stop the person pressed: what waits is held at once, and a message marked to go next waits at the head. */
    stopHolds(record: SessionRecord): void
  }

  readonly accounts: {
    /** One more account of an agent; a gateway account carries its own endpoint and key. */
    add(
      runtime: RuntimeId,
      gateway?: HostParams<'runtime/account/add'>['gateway'],
      /** The person's own name for the account, when the agent cannot name it. */
      name?: string,
    ): Promise<{ runtime: RuntimeId; info: RuntimeInfo }>
    remove(runtime: RuntimeId): Promise<void>
    /** Gets a changed secret into the agent that needs it; says which way it went. */
    reloadSecrets(runtime: RuntimeId): Promise<SecretReload>
    /** Tells every client this runtime's sign-in state moved. */
    announce(runtime: RuntimeId): Promise<void>
    /**
     * The credentials gateway accounts hold, by reference.
     *
     * Narrower than the slot list on purpose: the one caller is
     * `credentials/list`, which needs to say that a key has an owner — and a
     * key whose owner nothing names reads as an orphan with a Remove beside
     * it, which is how this came to be asked.
     */
    gatewayCredentials(): readonly { readonly ref: string; readonly name: string }[]
  }

  readonly routes: {
    list(): readonly ModelRouteRecord[]
    usable(runtime: AgentRuntime, route: ModelRouteRecord): { usable: boolean; reason?: string }
    /** Exchanges a stored credential for a loopback gateway address. */
    resolve(runtime: AgentRuntime, routeId: string): Promise<ResolvedModelRoute>
  }

  readonly workspaces: {
    /** Open roots for a folder or repository. A caller that already resolved its target can retain the requested spelling. */
    openRoots(target?: string, scope?: 'repository', spelling?: string): Promise<string[]> | string[]
    /** Finds the recorded destination for a request using an opened folder's original alias. */
    openedAlias(path: string): { path: string; folder: WorkspaceFolderBinding } | undefined
    /**
     * Where a file may be read or written by path: the open roots and the roster's own folders (`#fileRoots`).
     * Asked of the disk without waiting on it here, and answered from what the roster looked like a moment ago.
     */
    fileRoots(mode: 'read' | 'write' | 'search', path: string, runtime?: RuntimeId): Promise<string[]>
    /** A confined repository root. Starting a conversation can wait longer for the folder it is opening. */
    confineGitRoot(root: string, startFolder?: string): Promise<string>
    /** The canonical project of an open linked checkout, confined for project preferences and provenance controls. */
    confineProjectRoot(root: string): Promise<string>
    /**
     * The top of the checkout a folder is in — a linked worktree's own — or
     * null outside git. `signal`, when given, kills the underlying `git`
     * process the moment it fires, rather than leaving it running for its own
     * full timeout after a caller has already stopped waiting on it
     * (`workspace/recent`'s bound, #948).
     */
    topLevel(path: string, signal?: AbortSignal): Promise<string | null>
    /**
     * `path`, with every symlink in it resolved — the same comparison key
     * `#openWorkspace` (host.ts) puts on `WorkspaceEntry.realPath` (#907), and
     * on the persisted `WorkspaceRecord` it stores (#943, `state.ts`) so a
     * non-git folder opened through an alias still has something to compare
     * its own sessions against once the open workspace it was opened with is
     * replaced by a remembered entry after a reload or relaunch. A workspace
     * action verifies the captured directory at use. Older recent entries
     * receive their last known physical spellings without resolving them again.
     */
    realPath(path: string): Promise<string>
    /** Measure the physical directory and its filesystem identity. */
    readFolder(path: string): Promise<WorkspaceFolderBinding>
    recordedFolder(path: string): Promise<WorkspaceFolderBinding | undefined>
    /**
     * Refuses a folder for a room, where it works and where its flows are read
     * from, unless it is in a folder or a repository opened here, links
     * resolved. A relative one is refused.
     */
    confineRoom(folder: string): Promise<void>
    /**
     * Captures shell authority only for the project explicitly selected by the person's Team start. `already` is a
     * project that has to be open as it is: looked at the same way, with nothing in the person's list changed.
     */
    admitTeamProject(folder: string, expected?: WorkspaceFolderBinding, already?: true): Promise<void>
    /** Opens a folder, which becomes one of the open roots. A relative path is refused. */
    /** With `listed`, only a folder that is a project now is opened, so one the person has just closed is not added back. */
    /** `chosen` is the person's own press in the window, which brings the folder's conversations along; `added` is them adding it as a project. */
    open(path: string, expected?: HostParams<'workspace/open'>['expectedFolder'], listed?: boolean, restore?: boolean, chosen?: boolean, added?: true): Promise<HostResult<'workspace/open'>>
    /**
     * A folder's git status, shelling out to `git` itself. `signal`, when
     * given, kills that process the moment it fires, rather than leaving it
     * running for its own full timeout after `workspace/recent` — this
     * method's only caller — has already stopped waiting on it (#948).
     */
    gitStatus(path: string, signal?: AbortSignal): Promise<GitStatus | null>
    repoOf(cwd: string): Promise<RepoInfo | null>
    boardRootOf(cwd: string): Promise<string | null>
    /** Drops the folder→board cache and re-points the Agent roster's watch; call when the set of workspaces changed. */
    forgetBoardRoots(): void
    /** Drop cached open roots after the set of linked repositories changed. */
    refreshRoots(): void
    /** Mints a short-lived ticket the preview route redeems for one file. */
    issuePreviewTicket(path: string, runtime: RuntimeId | undefined): string
  }

  readonly backup: {
    export(): Promise<BackupFile>
    import(raw: unknown): Promise<BackupReport>
    /** Available only on the window socket that owns this upload. */
    append?(params: HostParams<'backup/importChunk'>): string | null
  }

  diagnostics(): Promise<HostResult<'diagnostics/bundle'>>

  readonly settings: {
    /** Stored "Working together" preferences into the team engine. */
    applyTeam(): void
    /** Stored browser preferences into the extension host. */
    applyBrowser(): void
    /**
     * Why a plugin's settings may not be saved, in one sentence, or null.
     * Only the host's own readers of a plugin's settings refuse anything:
     * the Git plugin's Commit co-author, which the host writes into commits.
     */
    pluginConfigProblem(pluginId: string, config: Readonly<Record<string, unknown>>): string | null
  }
}

/**
 * One wire method's implementation. Params arrive already validated by the
 * wire layer against the same table the type reads from, so a handler is
 * typed exactly and casts nothing.
 */
export type MethodHandler<M extends HostMethodName> = (
  ctx: HostContext,
  params: HostParams<M>,
) => HostResult<M> | Promise<HostResult<M>>

/**
 * Every method the wire declares, each with exactly the handler its
 * declaration calls for. Assigning the assembled table to this type is what
 * makes a method declared in `wire.ts` but not handled here a compile error,
 * and a handler whose result disagrees with its declaration another.
 */
export type HostMethodTable = { readonly [M in HostMethodName]: MethodHandler<M> }

/**
 * The methods under one or more prefixes, less any named exception — what one
 * domain module must answer, exactly. A module that `satisfies` this fails to
 * compile the day a method is declared under its prefix and not handled, and
 * fails *in that file*, which is where the fix belongs; the assembled table in
 * `index.ts` is the second check, over the whole. Prefixes are matched as
 * written, so `'runtime/account/'` takes the two account verbs and leaves
 * `runtime/account` itself where it was.
 */
export type MethodsUnder<Prefix extends string, Except extends string = never> = {
  readonly [M in HostMethodName as M extends `${Prefix}${string}`
    ? M extends `${Except}${string}`
      ? never
      : M
    : never]: MethodHandler<M>
}

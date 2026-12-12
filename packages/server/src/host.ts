import { cutTurn } from './cut-turn.js'
import { LeadLifetime } from './lead/lifetime.js'
import type { ComputerControl } from './computer-control.js'
import type { ComputerApp, ComputerTier } from '@harnessdesk/protocol'
import type { ComputerInvocation } from '@harnessdesk/cordis-host'
import { DeskFeatures } from './features.js'
import { startPhoneLink, type RunningPhoneLink, type PhoneLinkOptions } from './phone-link.js'
import type { DispatchAdmission } from './dispatch-admission.js'
import { isDeepStrictEqual } from 'node:util'
import { localSessionCloseOrigin } from '@harnessdesk/protocol'
import { firstAsk, openingOfContent, leadMessageWords, isLeadMessageSource, leadDisplayName, leadMessageKey, splitContextContent, wrapContext, type LeadChatControlList, type LeadChatHolder } from '@harnessdesk/protocol'
import { canonicalTranscriptBody, LEAD_MEMORY_KIND_LABELS, PendingTranscript, type LeadMemoryView, type LeadWorkBoard } from '@harnessdesk/protocol'
import { DescriptorCache, PendingSessionOverlay, recoveryDescriptor } from './recovery-descriptor.js'
import { LeadChatControlStore, LeadChatHeldError } from './lead/chat-control.js'
import { leadOwnedTeams } from './lead/owned-teams.js'
import { decideLeadSecondLook, leadDoneStopId, leadSecondLookAuthorized, type LeadSecondLookInput } from './lead/second-look.js'
import { readChecks } from './evidence/checks-file.js'
import { LeadRepeats } from './lead/repeats.js'
import { HarnessDeskAccount } from './harnessdesk-account.js'
import { gitSteerContext } from './git-gateway/steer-context.js'
import { leadContextUse, redactGitCommand } from '@harnessdesk/protocol'
import { leadInbox, leadInboxWaiting } from './lead/inbox.js'
import { GitSteering, type SteerScope } from './git-gateway/steering.js'
import { parseGitCommand } from '@harnessdesk/protocol'
import { LeadAutomaticGoals } from './lead/automatic-goals.js'
import { LeadHandbacks } from './lead/handback.js'
import { GitGateway } from './git-gateway/index.js'
import { observedReviewTarget, reviewTargetDiagnostic } from './review-target-diagnostic.js'
import { LeadPrFollow, type LeadPrFollowOptions } from './lead/pr-follow.js'
import { leadPublicationPorts } from './lead/pr-publication.js'
import { LeadPersonActions } from './lead/person-actions.js'
import { LeadChatWatches } from './lead/chat-watches.js'
import { leadChatCandidates, readLeadChatLimits } from './lead/chat-candidates.js'
import type { RateLimits, WrapChoices } from '@harnessdesk/protocol'
import { LeadChats, LeadChatBusyError } from './lead/chats.js'
import { leadChatHandlesPort } from './lead/chat-handles.js'
import { LeadReminderTimer, LeadWorkLedger, settleLeadReminders, wakeForLeadWork } from './lead/work.js'
import { LeadAutonomyStore } from './lead/autonomy.js'
import { LeadSlots } from './lead/slots.js'
import { LeadPresenceStore, leadTurnContext, leadWaitingDecisions } from './lead/presence.js'
import { createLeadDigestObserver } from './lead/digest-observer.js'
import { teamLeadStage } from './work-stage.js'
import { loadLeadProjectPolicy } from './lead/project-policy.js'
import { LeadControls, leadRefusal } from './lead/controls.js'
import type { LeadContextStore } from './lead/context-store.js'
import { LeadMemoryStore } from './lead/memory.js'
import { LeadConversationCorpus, leadMemoryRank, type LeadMemoryDoc } from './lead/memory-search.js'
import { createLeadMemoryTidier, runLeadMemoryTidy } from './lead/memory-tidy.js'
import { phoneLinkOff } from './phone-link.js'
import { PhoneWorkspace } from './phone-workspace.js'
import { PhoneWork, deskPhoneProjectRoots, phoneSessionValues, phoneStartDefaults } from './phone-work.js'
import { folderName } from './phone-redact.js'
import { pacingPort } from './lead/pacing.js'
import { leadContainsSecret } from './lead/secrets.js'
import { answerLeadPersonGate, answerLeadResult, validateLeadResult } from './lead/person-decision.js'
import { LoadoutStore, LoadoutRecorder } from './loadouts.js'
import { readKeptTranscriptFile } from './kept-transcript.js'
import { Storage } from './storage.js'
import { SessionWorktrees } from './session-worktrees.js'
import { ReviewBase } from './review-base.js'
import { queueTurn, sendTurn } from './methods/turns.js'
import { archiveConversation, createConversation, unplacedHelper } from './methods/sessions.js'
import { readProcessTable, resourcesFromProcessTable } from './runtime-resources.js'
import { retainRuntimeNotice } from './runtime-notices.js'
import { AccountReads } from './account-reads.js'
import { resumeSeatSession } from './session-resume.js'
import { SeatActivities, deriveSeatActivity } from './seat-activity.js'
import { CLIENT_TIERS_GRANTED_BY_DEFAULT, type ClientTier, type SeatActivity, type LeadPresence } from '@harnessdesk/protocol'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants, realpathSync, statSync } from 'node:fs'
import { access, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { BrowserSettings } from '@harnessdesk/cordis-host'
import { GatewaySupervisor } from '@harnessdesk/responses-gateway'

import {
  brandForRuntime,
  browserProfileStorageName,
  sessionBrowserProfile,
  browserProfileSession,
  deskContextContent,
  approvalId as makeApprovalId,
  FLOW_BOARD_TOOL_NAMES,
  ceilingOfPermission,
  isNarrowed,
  meet,
  narrower,
  parseGrant,
  UNREADABLE_GRANT,
  holderOf,
  DEFAULT_LANE_PREFERENCES,
  lanePreferences,
  questionWaitMs,
  questionWaitOf,
  itemId,
  classifyNotice,
  runtimeNoticeKey,
  isFolderGone,
  folderGoneOf,
  SessionFolderGoneError,
  type CapabilityGrant,
  type CeilingControl,
  type CeilingLevel,
  type CeilingSetting,
  type GrantControl,
  type GrantSource,
  type GrantView,
  type Goal,
  type ApprovalDecision,
  type NoticeItem,
  type SeatCeiling,
  flowStepOf,
  isBusy,
  isNoticeTurn,
  isSessionBusy,
  isSessionGone,
  OptionRefusedError,
  refuseOptionValue,
  reopenRefusedByAgent,
  SessionGoneError,
  SessionContinuationAvailableError,
  SessionBusyError,
  RuntimeFileTooLargeError,
  WORKSPACE_BINARY_LIMIT_BYTES,
  sessionId as makeSessionId,
  sessionKey,
  splitSessionKey,
  type AgentEntry,
  type AgentEvent,
  type AgentRuntime,
  type ArchiveFilter,
  type AgentSession,
  type SessionSource,
  type ConfigOption,
  type SessionOptions,
  type OptionValue,
  type FlowSeat,
  type TurnId,
  type CapabilityRegistry,
  type ContextImage,
  type BackupFile,
  type BackupReport,
  type ExtensionEvent,
  type Page,
  type ListSessionsQuery,
  type HostMethodName,
  type HostParams,
  type HostResult,
  type RuntimeHealth,
  type RuntimeInfo,
  type RuntimeObservations,
  type RuntimeUpdate,
  type PluginSource,
  type RuntimeFiles,
  type RuntimeId,
  type Session,
  type SessionId,
  type SessionKey,
  type RepoInfo,
  type WorkspaceFolderBinding,
  type SessionSummary,
  type Intent,
  type TeamActor,
  type TeamState,
  type Turn,
  type UserContent,
  type Unsubscribe,
  type WireNotification,
  type ResolvedModelRoute,
  type Approval,
  type ApprovalResolution,
  type ContributionId,
  type ScopeQuery,
  type WorkspaceAdmission,
  type GoalSeatRequest,
  type GoalReceipt,
  type SecretReload,
  type SeatId,
  type SeatRecord,
  type SeatArchived,
  type SeatLeft,
  type PublicationItem,
  type SessionAttachments,
  type SessionAttachmentReceipt,
  type SeatAttachmentsRecord,
  type AttachmentSupport,
  runtimeId,
  sessionModel,
  supersededUsageNotices,
  trackedUsage,
  type LeadInbox, type LeadDeskSummary,
  type UsageReport,
} from '@harnessdesk/protocol'

import { packagedPath, type AgentDirectory } from './agent-registry.js'
import { exportAgentFolders, importAgentFolder } from './agent-files.js'
import { MachineSeatingFile, SEATING_FILE, parseSeating } from './agent-seating-file.js'
import { noteLeftOnFailure, runningOf, type SeatRunning } from './agent-seating.js'
import { AgentFileRoots } from './agent-file-roots.js'
import { AgentWatch } from './agent-watch.js'
import { Agents } from './agents.js'
import { FlowCatalog } from './flow-catalog.js'
import { LeadAdmission, leadPredecessorReadiness } from './lead/admission.js'
import { LeadBudgets } from './lead/budgets.js'
import { leadStopReachesRun, personStopOwnedRuns } from './lead/stop.js'
import { LeadService, type LeadServiceOptions } from './lead/service.js'
import { leadContractDigest, readLeadEvidence, LeadAssembly, LEAD_PRICES, readRememberedLeadProject, leadProjectOf, leadPreviewUnfit, leadSeatable } from './lead/assembly.js'
import { isManagedChatFolder } from './chats.js'
import { cleanupLeadClientDoors, createLeadClientAuthority, openLeadClientDoor } from './lead/client-authority.js'
import { LEAD_MESSAGES_DEFAULTS, LEAD_REVIEWED_RESULT, evaluateLeadAcceptance, leadPlanRuns, leadWorkerCompletions, leadResultSummary, leadBudgetProjection, canBeginLeadGoal, leadRequestFenced, leadWorkCards, leadClockLine, leadReviewedResultSource, leadReviewedResultSourceFor, leadRepairDetail, leadHandbackTerminal, leadRepairResultReady, type LeadJournal, type MessagesTransport, type LeadContextRecordInput } from '@harnessdesk/lead'
import { initialLeadMemoryCore, leadMemoryStatus, leadRulesHeld, leadSettingsStatus } from '@harnessdesk/lead'
import { LeadSupervisor, leadFailureCode, type LeadRuntime } from '@harnessdesk/lead/supervisor'
import { LeadPlanner, leadQuietAt, leadDueTask } from './lead/planner.js'
import type { FlowExecution, LeadProject } from '@harnessdesk/protocol'
import { ExecutionFiles, FlowExecutions, sourceDigest, type SeatReplacement } from './flow-execution.js'
import { FlowReview, PERSON_REVIEWER_ID } from './flow-evidence.js'
import { FlowPreviews } from './flow-preview.js'
import { seatDefaultLabel, seatOptionsProblem } from './seat-options.js'
import { sameCanonicalPath } from './path-identity.js'
import { FlowUpdates, TreeQueue } from './flow-update.js'
import { AuthoringPlane } from './authoring/plane.js'
import { factsKey, hostContextPort, previewStart, resolveContext, type ContextPort } from './authoring/start.js'
import { previewAgent } from './methods/agents.js'
import { PERSON, type TurnCause } from './ceilings/cause.js'
import { commitCoAuthorOf, DEFAULT_REVIEW_SIGNATURE } from '@harnessdesk/plugins'
import { GatedRegistry, CeilingGate, type Conversation, type HeldQuestion } from './ceilings/gate.js'
import { UNSETTLED, askedGrant, askedHold, currentSettings, firstUnheld, holdCeiling, holdGrant, restoreSettings, unsettledSince, type GaveUp, type GrantHold, type LateEnd, type Outstanding, type SeatHold } from './ceilings/hold.js'
import { unheldPolicy } from './ceilings/policy.js'
import type { CarriedGrant } from './conversation-segments.js'
import { LIMITS_HOLD_FOLDERS, LIMITS_HOLD_SETTING, SEAT_LIMITS_HOLD_FOLDERS, SEAT_LIMITS_HOLD_SETTING, judgeApproval, unaskedSentence, type ApprovalVerdict } from './grants/approvals.js'
import { withheldFor } from './grants/delegate.js'
import { MAX_GRANT_DEPTH, openedGrant, resolveGrant, type At, type GrantPort, type GrantResolution } from './grants/resolve.js'
import { grantedSession, grantedSettings, NO_WORK_FOLDER } from './grants/settings.js'
import type { InstallService } from './installs/service.js'
import { AuditLog, type ClientAuditEntry } from './audit.js'
import { McpStarts } from './mcp-starts.js'
import { CatalogRefresher } from './catalog-refresher.js'
import { isProgramFailure, RuntimeCache, type CachedRuntime } from './runtime-cache.js'
import {
  Ledger,
  defaultCorpora,
  DeskTranscriptTurnsSource,
  TURN_CAPABLE_KINDS,
  type CorpusSpec,
  type RemoteEventsSource,
} from './ledger/index.js'
import type { UsageMeter } from './usage/meter.js'
import { UsageService } from './usage/service.js'
import { PlanStore } from './usage/plan-store.js'
import { suggestionFor } from './usage/plan-prices.js'
import { planOverlay } from './usage/plan-merge.js'
import { CredentialBroker, plainCipher, type CredentialCipher } from './credentials.js'
import * as gitService from './git.js'
import * as gitOps from './git-ops.js'
import { mergeVerified, verifyMerge } from './git-actions.js'
import { canonicalDestination } from './git-worktree.js'
import { canonicalPath, pathWithin, withCanonicalPaths } from './path-identity.js'
import { extraRoots, openProjectLinks, projectRootsFor, projectRootsWith, readLinkedRepository, rememberedSpellings, requestedRoots, withoutGifts, type ProjectRoot } from './project-repositories.js'
import { dropFlowBase, fetchFlowBase } from './flow-base.js'
import { samePath, shellCheckoutIdentity, Worktrees, createDetached, hasRegisteredCheckout, managedWorktreePath, worktreeHomePath, openRepositoryRoot, remove as removeWorktree, removeCheckoutsLeftBehind, repositoryOf } from './worktree.js'
import { commitCardWork } from './card-commit.js'
import type { InventoryAgent } from '@harnessdesk/agent-inventory'
import { LibrarySources, type LibrarySourcesOptions } from './library-sources.js'
import { LibraryUpdates } from './library-updates.js'
import { LibraryUsageReader } from './library-usage.js'
import { McpConnectionTests } from './mcp-test.js'
import type { Logger } from './log.js'
import { SessionRegistry, judgedSettings, seatedSession, seatedSettings, type SessionRecord } from './registry.js'
import { RootsJudge } from './roots-judge.js'
import { savedWorkspaceBinding, savedWorkspaceFolder, StateStore, type ShellProjectIdentity } from './state.js'
import { captureShellProject, isShellProjectIdentity, shellProjectUnchanged } from './shell-project.js'
import { EditorPlane } from './editor-plane.js'
import { EvidencePlane } from './evidence/plane.js'
import { GhFindingForge, type GhApiRunner } from './findings/forge.js'
import { FindingsPlane } from './findings/plane.js'
import { gapOf, Publications, type FindingForgePort } from './findings/publication.js'
import { QuestionDeadline, type QuestionPort } from './findings/rounds.js'
import { ProvenancePlane } from './provenance/plane.js'
import { AttachmentsPlane, receiptFrom, type AttachmentSubject as PlaneAttachmentSubject, type ReopenedSeat } from './attachments/plane.js'
import { ATTACHMENT_TRUST_FILE, AttachmentTrust } from './attachments/trust.js'
import { resolveAttachmentDeclarations } from './attachments/catalog.js'
import { ghInCheckout, type GhInCheckout } from './evidence/forge.js'
import { checkoutMarkOf, projectOf, revisionOf, tipOf, upstreamTipOf } from './evidence/revision.js'
import { consultUsageOf, type SeatOpening } from './evidence/records.js'
import { incarnationOf, SEEN_FILE } from './evidence/seen.js'
import { Terminals } from './terminals.js'
import { SeatHeldCards } from './seat-held-cards.js'
import { SessionArchive } from './archive.js'
import { ForgePlane, type ForgePlaneOptions } from './forge.js'
import { publicationsIn, withPublications } from './publications.js'
import { CarryOnService, carryOnMayTake } from './carry-on/service.js'
import { carryOnKey } from './carry-on/incidents.js'
import { isSwitchPermission, switchPermissions, verifySwitchPermissions } from './switch-permissions.js'
import { seatApprovalsRefusal } from './ceilings/approvals.js'
import { buildCarryOnPacket, carryOnPacket } from './carry-on/handoff.js'
import { CONTINUE_SOURCE } from './carry-on/decide.js'
import {
  bindingLane as usageBindingLane,
  carryOnFor,
  carryOnPolicyOf,
  CARRY_ON_PREFERENCE,
  HOST_APPROVALS_LIMITS_REFUSAL,
  HOST_APPROVALS_OPTION_ID,
  isBlocked as usageBlocked,
  overageCovering as usageOverageCovering,
  paceRankOf,
  reachedLaneOf,
  whenOutForChoice,
  type CarryOnItem,
} from '@harnessdesk/protocol'
import { SessionNames } from './names.js'
import { SessionPicks, withApprovalsPick } from './session-picks.js'
import { redactorFor, redactLog } from './diagnostics.js'
import { waitFor } from './flow.js'
import { Flows, runCheck } from './flows.js'
import { CONSULT_CLEANUP_MS, CONSULT_CLOSED_REFUSAL, ConsultPlane, type OpenedConsult } from './consult.js'
import { dispatchAfter, Serial } from './goals/assignments.js'
import { goalMembers, memberProjection } from './goals/members.js'
import { goalViewForWire } from './goals/wire.js'
import { GoalPlane, SeatMovedError, type GoalPlanePort } from './goals/plane.js'
import { exportMemory, importMemory, type MemoryBackupPort } from './memory/backup.js'
import { availablePorts, laneOf, LaneAllocator, LaneStore } from './goals/lanes.js'
import {
  environmentForCheckout,
  environmentForSession,
  laneEnvironmentFor,
  laneStandingOrder,
} from './goals/lane-environment.js'
import { importMigrationSeats, migrateDesk } from './goals/migration.js'
import { documentOf, GoalStore, restoredLane, type GoalDocument } from './goals/store.js'
import type { GoalOperation } from './goals/operations.js'
import { acquireDeskWriter } from './goals/writer-lease.js'
import { carryCardWork } from './card-claims.js'
import { Team, type TeamPeer, type TeamSender, type TeamTurnFailure } from './team.js'
import { transcriptSessionFacts, TranscriptSaveRefusedError, TranscriptStore } from './transcripts.js'
import { conflictsWithRunningPrompt, reconcileProseReplay } from './reconcile-prose.js'
import { HistoryImport } from './history-import.js'
import { SESSION_REMOVE_UNDO_MS, SessionIndex } from './session-index.js'
import { SessionIndexRepos } from './session-index-repos.js'
import { InsightPlane } from './insight/plane.js'
import { IntakePlane, type IntakeTimers } from './intake/plane.js'
import { observerAssessor, type AssessCharge } from './intake/assess.js'
import type { MentionAssessor, WorkItemsPort } from './intake/mentions.js'
import { leadProviderTransport } from './lead/provider-transport.js'
import { NO_WAITS, actorWords, type HostWaits } from './intake/waits.js'
import type { UsageSample } from './ledger/insight.js'
import { InsightContexts } from './insight/context.js'
import { within } from './seat-reads.js'
import { expectedRecentFolderPath, recoverRecentWorkspaceFolder } from './workspace-recovery.js'
import { CONFINE_DEADLINE_MS, LocalFiles, WORKSPACE_FOLDER_TIMEOUT_MS, assertAbsolute, captureWorkspace, changedWorkspaceFolder, confine, directFolderPath, isMissingWorkspaceFileError, measureWorkspaceFolder, outsideEveryWorkspace, readWorkspaceFolder, rootHeld, sameWorkspaceFolder, verifyWorkspaceSelection, volumeSilent } from './workspace.js'
import { dispatch, TERMINAL_CHIP, type HostContext } from './methods/index.js'
import { startGoal } from './methods/flows.js'
import { seatAgent } from './methods/agents.js'
import { managedResumeAttempt } from './managed-resume-attempt.js'
import { OpenUnavailableError, type OpenAuthority } from './open-coordinator.js'
import { ownedResumePreparation } from './session-resume.js'

/** The values an effort control has carried; a legacy pick on a vanished control with one is not a model. */
const LEGACY_EFFORT_WORDS: ReadonlySet<string> = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])

/** Only the selected folder and its covering roots get the longer wait when starting a conversation. */
const folderReadDeadline = (root: string, startFolder?: string): number =>
  startFolder && pathWithin(root, startFolder) ? CONFINE_DEADLINE_MS : WORKSPACE_FOLDER_TIMEOUT_MS

/**
 * The host.
 *
 * Owns every runtime, holds authoritative session state, and answers the wire
 * protocol. It is also the trust boundary: credentials, process handles, and
 * filesystem access all stop here, and the renderer only ever sees the results.
 */

/**
 * The extension side of the host.
 *
 * Deliberately narrower than the kernel's own API: the host only needs to read
 * contributions and drive plugin lifecycle, and keeping the surface small is
 * what lets a different extension kernel back it.
 */
export interface ExtensionHost extends CapabilityRegistry {
  setEnabled(pluginId: string, enabled: boolean): Promise<void>
  reconfigure(pluginId: string, config: Readonly<Record<string, unknown>>): Promise<void>
  runCommand(name: string, argument: string, scope: { sessionId?: SessionId }): Promise<boolean>
  resolveOne(
    id: ContributionId,
    ref: string | undefined,
    scope: ScopeQuery,
  ): Promise<{ label: string; text: string; image?: ContextImage } | null>
  /** `admitted`: the checkouts a conversation in this folder is admitted to, as real paths, so a call there runs in it. */
  setWorkspace(state: { root: string | null; branch: string | null; admitted?: readonly string[] }): void
  /** Where an agent's `browser_open` puts the page. See `BrowserSettings`. */
  setBrowserSettings(settings: BrowserSettings): void
  setBrowserResolver?(resolve: (scope: ScopeQuery) => string | undefined): void
  setShellWorkspaceResolver(resolve: (scope: ScopeQuery) => Promise<WorkspaceAdmission | undefined>): void
  /** Reads a manifest for the consent dialog; imports nothing. */
  inspectPlugin(specifier: string): Promise<{
    id: string
    name: string
    description?: string
    version?: string
    source: PluginSource
    permissions: readonly string[]
    alreadyInstalled: boolean
    manifestDigest: string
  }>
  /** Installs what `inspectPlugin` showed, held to the digest it reported. */
  installPlugin(specifier: string, manifestDigest: string): Promise<string>
  uninstallPlugin(pluginId: string): Promise<void>
}

/**
 * A conversation opened on a seat, and what it is actually running.
 *
 * Both halves are read from the conversation after its picks were applied —
 * what the runtime reports, never the request: `running` for a caller that
 * must compare it with what it asked for, `label` for one that only has to say
 * it. A runtime's report is only as good as what its agent says. Over ACP a
 * pick the agent answered without a word about is reported at what was asked,
 * as the agent's claim (`AcpSession.setOption`). Codex says where every change
 * lands, and one it took without saying so is refused at the pick rather than
 * reported (`CodexSession.setOption`).
 */
export interface OpenedSeat {
  /** Host-admitted placement, independent of the requested session directory. */
  readonly checkout?: { readonly project: string; readonly cwd: string }
  readonly runtime: string
  readonly sessionId: string
  readonly running: SeatRunning
  /** How the desk describes it: "Cursor · Gemini 3.8 Flash · High · thinking". */
  readonly label: string
}

/**
 * A conversation a seating has opened and not yet kept or let go — what a
 * discard has to know to delete only what its seating opened and nobody else
 * touched (`Host#discardSeat`). Only ever a conversation the runtime opened
 * new: one it answered with an id the desk already held is refused before it
 * is held at all (`Host#openSeat`).
 *
 * Kept beside the registry, not on its record: a record is the conversation's,
 * and outlives the seating; this lives exactly as long as the seating's hold on
 * it.
 */
interface SeatInHand {
  /**
   * The handle the seating opened it on: the one a discard closes, when
   * nobody is in the conversation yet. A reopen since, which puts a
   * *different* handle on the record, counts as somebody being in it
   * (`#leaveAsItIs`) — so a discard that finds one closes nothing at all,
   * this handle included, rather than closing this one regardless of what
   * the record now holds.
   */
  readonly live: AgentSession
  /** A window asked something of it — read it, reopened it, wrote to it — while the seating held it. */
  reached: boolean
  /**
   * Past the point of no return: being deleted or archived. Nothing a window
   * asks may start on it now, because nothing that starts could be kept.
   */
  removing: boolean
}

/** One permission-policy rule, as stored in preferences. */
interface PolicyRule {
  readonly id: string
  readonly name: string
  readonly match: { readonly type?: string; readonly pattern?: string }
  readonly action: 'approve' | 'deny'
}

/** A stored model route: where to send traffic, and which credential pays for it. */
export interface ModelRouteRecord {
  readonly id: string
  readonly name: string
  readonly endpoint: string
  readonly wireProtocol: string
  readonly credentialRef: string
  readonly model?: string
}

/**
 * How long a runtime gets to start before the rest of the app stops waiting.
 *
 * Not a failure, and not a cancellation: `start()` is left running, and an
 * agent that comes up late still announces itself to a window that is by then
 * open to hear it. What this bounds is how long every other agent — and the
 * window itself — can be held shut by one of them.
 *
 * The case that made it necessary is not a slow agent but a silent one: a
 * command that exists and speaks a protocol we do not, so `initialize` is
 * never answered and the promise neither resolves nor rejects. A registry
 * pointing at the wrong binary is an ordinary mistake, and before this it
 * cost the whole app — no window, no error, nothing to read.
 */
export class PreviewFileTooLargeError extends Error {
  constructor(readonly size: number) {
    super(`Preview file exceeds the ${WORKSPACE_BINARY_LIMIT_BYTES}-byte limit.`)
    this.name = 'PreviewFileTooLargeError'
  }
}

const START_TIMEOUT_MS = 15_000
/**
 * The waits, in order, between the asks that follow a first ask whose program
 * was there and would not answer — a launcher that has not yet found its
 * `node`, a spawn the machine refused for a moment, a first run slow enough to
 * time out. The first ask is made as the desk opens and the desk does not wait
 * for any later one: they run in the background, from the moment the desk
 * starts, and a quit ends them. Together they span about 12 s, which outlasts
 * the login shell's own deadline (5 s) by a margin; the PATH it builds has its
 * own look (`retryProgramLookup`), so this is only for what a PATH does not explain.
 */
const RETRY_DELAYS_MS: readonly number[] = [250, 500, 1_000, 2_000, 3_000, 5_000]
type UnavailableReason = Extract<RuntimeHealth, { readonly state: 'unavailable' }>['reason']
const HELD_ALLOW = 'allow'
const HELD_REFUSE = 'refuse'

// Claude Code can ask for permission before calling an MCP tool. These are
// the named tools on the desk's own team server; their handlers still enforce
// caller attribution and the flow Seat's ceiling. Keep external person
// notifications out of this list, and never match another MCP server.
const FLOW_BOARD_TOOLS = new Set(FLOW_BOARD_TOOL_NAMES.map((tool) => `mcp__harnessdesk__${tool}`))
const HELD_WAIT_SEC = 45
/**
 * How long a send may count as busy without the agent having accepted it.
 * The mark exists to keep two messages typed in the same breath from both
 * going out; it must not let an agent that never answers hold every later
 * message behind it. After this long the mark comes off and the conversation
 * is judged by its session again, exactly as it was before the mark existed.
 */
const SEND_ACCEPT_DEADLINE_MS = 30_000
/** How long a desk wake waits for the memory store before it goes on without the memory status. */
const LEAD_WAKE_MEMORY_STATUS_MS = 2_000

/**
 * Where the built-in Agents ship: `agents/` at the root of this package, beside
 * `src` and `dist`.
 *
 * Found from this module the way the bridges and the tool bridge are found —
 * relative to the compiled file, then through `packagedPath` — so it is the same
 * directory in a checkout, a standalone host and the app. The unpacked twin
 * matters here for a reason of its own: an entry's `path` is shown to a person
 * and handed to other programs to open, and a path inside `app.asar` is one only
 * this process can read. The Agents that ship with the app live there, one
 * folder each. The app carries the folder because the desktop build copies
 * this whole package and unpacks every `node_modules` entry (`asarUnpack`);
 * `files` lists it too, so the manifest says what the package holds. A
 * directory that is not there is still an empty tier rather than a failure.
 *
 * `__setBuiltinAgentRootForTests` below replaces the computed path outright,
 * for exactly the test that has to prove the host watches wherever this
 * function points — with no explicit `builtinAgents` option to override that
 * resolution — against a folder of its own, never the checkout's real
 * `agents/`, which someone may be editing while the suite runs. There is no
 * environment variable for this: an env override a stale shell left set
 * would silently swap out the whole built-in tier of a real, packaged app,
 * and nothing here checks for one. Only a test that imports this module and
 * calls that function directly can ever see anything but the real path.
 */
let builtinAgentRootForTests: string | null = null

/**
 * Test-only: every `builtinAgentRoot()` call answers `path` until cleared
 * (`null`) or the process ends. `bootstrap.ts` never imports this, and there
 * is no way to reach it short of calling it from test code — see
 * `builtinAgentRoot`'s own comment for why that is deliberate.
 */
export const __setBuiltinAgentRootForTests = (path: string | null): void => {
  builtinAgentRootForTests = path
}

export const builtinAgentRoot = (): string =>
  builtinAgentRootForTests ?? packagedPath(fileURLToPath(new URL('../../agents', import.meta.url)))

/** Editable starter flows ship beside Agent starters and are never renderer-selected paths. */
export const builtinFlowRoot = (): string =>
  packagedPath(fileURLToPath(new URL('../../flows', import.meta.url)))

/**
 * Which vendor a session of `runtime` in `cwd` reaches, as its adapter
 * reports it: `providerAt` where the agent reads project configuration,
 * `info.provider` otherwise, and unknown for an account that pays through a
 * gateway, which can serve anyone's models. See `Host.#providerOf`.
 */
export const reportedProvider = async (runtime: AgentRuntime, cwd: string, throughGateway: boolean): Promise<string | null> =>
  throughGateway ? null : (runtime.providerAt ? await runtime.providerAt(cwd) : runtime.info.provider) ?? null

/**
 * The "Last terminal output" composer chip. Terminals are the host's own
 * workbench tool — they never became a plugin — so this contribution lives
 * here: `capability/list` appends it and `context/resolve` answers it from
 * `Terminals.lastOutput()`. See docs/extending.md.
 */
/** The timers an unattended Seat's question deadline is set and cleared on. */
export type QuestionTimers = Pick<QuestionPort, 'setTimer' | 'clearTimer'>

/** What a native directory dialog is asked: where it opens, and what the choice is called. */
export interface DirectoryPickOptions {
  readonly start?: string
  readonly title?: string
  readonly buttonLabel?: string
}

export interface HostOptions {
  readonly computer?: ComputerControl
  /** This computer's apps on a paired phone; the phone link attaches to it while Mobile is on. */
  readonly phoneScreen?: import('./phone-screen.js').PhoneScreen
  readonly simulator?: HostContext['simulator']
  /** Global logical UTF-8 budget for retained transcript recovery descriptors. */
  readonly transcriptDescriptorBudgetBytes?: number
  /** Inject the same gateway for isolated local-remote rigs. */
  readonly gitGateway?: GitGateway
  /** Launch default only; an explicit saved feature choice takes precedence. */
  readonly leadEnabled?: boolean
  readonly mobileEnabled?: boolean
  readonly phoneLink?: Omit<PhoneLinkOptions, 'home' | 'account'>
  /** Replaces the fixed provider destination for the Lead's model requests; tests script it, the app never sets it. */
  readonly leadMessagesTransport?: MessagesTransport
  /** The runtimes the Lead's child may run on, in order; the first to pass the capability probe is used.
   * Absent is this host's own runtime. The desktop app adds the Node it bundles for the Lead alone. */
  readonly leadRuntimes?: readonly LeadRuntime[]
  /** Public skill source transport and bounds; tests use temporary bare repositories. */
  readonly librarySources?: LibrarySourcesOptions
  /** How the forge plane reaches `gh`, and how long it trusts an answer. Tests substitute a forge. */
  readonly forge?: ForgePlaneOptions
  /**
   * The forge a closed round's findings are posted through. Constructor
   * injection for tests only — a scripted transport — and absent everywhere
   * else, where the desk's own `gh` adapter is composed.
   */
  readonly findingForge?: FindingForgePort
  /** The evidence plane's forge and clock. Tests answer as the forge would and control refresh time. */
  readonly evidence?: { readonly gh?: GhInCheckout; readonly now?: () => number }
  readonly logger: Logger
  /**
   * How stored credentials are protected at rest. The desktop shell passes a
   * safeStorage-backed cipher (OS keychain material); absent, storage is
   * plain bytes behind file permissions, and the UI says so.
   */
  readonly credentialCipher?: CredentialCipher
  /** Opens the host-validated account approval page in the system browser. */
  readonly accountOpenExternal?: (url: string) => Promise<void>
  /** HTTPS cloud origin; defaults to HARNESSDESK_CLOUD_URL or the production app. */
  readonly accountCloudUrl?: string
  /** Desktop system ComputerName; headless hosts use the hostname. */
  readonly deskName?: string
  /** Optional: HarnessDesk runs fine with no extension kernel at all. */
  readonly extensions?: ExtensionHost
  readonly state?: StateStore
  /** Bootstrap starts the shared tool socket only after this host owns the home. */
  readonly startToolGateway?: () => void
  /**
   * Opens a native directory picker. `start` is the folder it opens in, and `title` and
   * `buttonLabel` say what the choice is for (the dialog asks for a project folder otherwise).
   * Supplied by the desktop shell.
   */
  readonly pickDirectory?: (options?: DirectoryPickOptions) => Promise<string | null>
  /** Shows a folder in the OS file browser. Supplied by the desktop shell. */
  readonly revealPath?: (path: string) => Promise<void>
  /**
   * Moves a file or folder to the OS Trash, where it can be put back.
   * Supplied by the desktop shell; without it, removing an Agent says so.
   */
  readonly trashPath?: (path: string) => Promise<void>
  /**
   * Where the Agents that ship with the app are read from, watched and opened
   * for reading. The app never passes this: they are `builtinAgentRoot()`.
   * A test that counts `agent/changed` points it at a copy, because the real
   * folder is this checkout's `packages/server/agents`, which somebody may be
   * editing while the tests run — and to a host watching it, every edit there
   * is a notice to every window.
   */
  readonly builtinAgents?: string
  /** Test-only override for the flows which ship with the host. */
  readonly builtinFlows?: string
  readonly version?: string
  /**
   * Tells a runtime when a newer build of it is published. Optional: without
   * one, `RuntimeInfo.update` is never set and nothing else changes.
   */
  readonly updates?: { updateFor(info: RuntimeInfo): Promise<RuntimeUpdate | null> }
  /** Maximum retained preview payload bytes; full and live bodies are never evicted. */
  readonly cachedBodyCapBytes?: number
  /**
   * How often to re-ask runtimes what they offer — see `CatalogRefresher`.
   * Zero disables the timer; "Refresh models" still works.
   */
  readonly catalogRefreshMs?: number
  /**
   * How long one runtime may take to start before the rest of the app stops
   * waiting for it. See `START_TIMEOUT_MS`.
   */
  readonly startTimeoutMs?: number
  /**
   * The waits between the asks that follow a first ask whose program was there
   * and would not answer, in milliseconds; `[]` makes none. See `RETRY_DELAYS_MS`.
   */
  readonly retryDelaysMs?: readonly number[]
  /** How long a runtime can remain unused before its process is stopped. */
  readonly idleStopMs?: number
  /** How long a finished Seat stays quiet before its live handle is released. */
  readonly seatRestMs?: number
  /** How long a personal conversation stays quiet before its live handle is released. */
  readonly sessionRestMs?: number
  /**
   * How long a direct send counts the conversation as busy while the agent
   * has not yet accepted it. See `SEND_ACCEPT_DEADLINE_MS`.
   */
  readonly sendAcceptDeadlineMs?: number
  /**
   * How long each read a seating makes before it chooses may take — an
   * account, a model list, the usage. See `SEAT_READ_DEADLINE_MS`.
   */
  readonly seatReadDeadlineMs?: number
  /** How long a desk-tool action held for the person waits for an answer. */
  readonly heldWaitMs?: number
  /**
   * The timers an unattended Seat's question deadline runs on, for tests
   * only: a suite fires the deadline when it says rather than when this
   * machine's wait runs out. Absent everywhere else, where unref'd timers are used.
   */
  readonly questionTimers?: QuestionTimers
  /** The timers an `ask_agent` consult's timeout runs on, for tests only, as `questionTimers` is. */
  readonly consultTimers?: QuestionTimers
  /** How many retired consults stay refused by id, for tests only; `CONSULT_RETIRED_KEPT` everywhere else. */
  readonly consultsRetiredKept?: number
  /** How long a hold of limits waits on its agent, and a call from a helper not yet placed waits for its place, for tests only. */
  readonly holdWaitMs?: number
  /**
   * How to give an agent one more account. Supplied by the wiring, because
   * only the wiring knows that a second Codex means a second process over a
   * second credential home — the host stays free of any one backend's idea of
   * what an account is, exactly as the sign-in flows already are.
   */
  readonly accounts?: AccountFactory
  /**
   * The home folder the Library is scanned under when an Agent's `skills:`
   * and `mcp:` names are resolved — this person's own, unless a test points
   * it at a fixture so a suite never reads the machine it runs on.
   */
  readonly libraryHome?: string
  /**
   * The writable agent registry — how the interface adds and removes ACP
   * agents. Supplied by the wiring, which is the only place that knows how a
   * registry entry becomes a runtime; without one, `acp/register` says so.
   */
  readonly agents?: AgentDirectory
  /**
   * Every copy of an agent on this machine, and which one answers. Attached
   * to `RuntimeInfo.install` and asked again through `runtime/installs`.
   */
  readonly installs?: InstallService
  /**
   * Intake's reach outside the desk, for tests only: the forge `gh` a
   * trigger reads, the clocks it paces and budgets by, the timers its
   * watchers run on, and where a project's usage is read from. Absent
   * everywhere else, where the person's own `gh`, the wall and monotonic
   * clocks, unref'd timers and the ledger are used. Never a wire route.
   */
  readonly intake?: {
    readonly gh?: GhApiRunner
    readonly now?: () => number
    readonly monotonic?: () => number
    readonly timers?: IntakeTimers
    readonly usage?: (project: string, from: number, to: number) => Promise<{ readonly samples: readonly UsageSample[]; readonly complete: boolean }>
    /** Mention triggers' observer model, and the pull requests a Goal's work opened, scripted. */
    readonly mentions?: {
      readonly assess?: MentionAssessor | null
      readonly pullRequests?: (repository: string, goals: readonly string[], firings: readonly string[]) => Promise<readonly number[]>
      /** Where an accepted thread joins the work ledger, scripted; the Lead's own work ledger otherwise. */
      readonly workItems?: WorkItemsPort
    }
  }
}

/**
 * The wiring's answer to "another account, please".
 *
 * `add` returns a runtime that is not yet registered and not yet started; the
 * host does both, so that a factory cannot half-join a runtime to the session
 * registry. `remove` undoes whatever `add` created on disk.
 */
export interface AccountFactory {
  /** Whether one more account of this runtime is possible at all. */
  canAdd(info: RuntimeInfo): boolean
  /**
   * The primary and credential home. During setup only, allocation identifies
   * the unregistered runtime whose own pending slot may be inspected.
   */
  slotOf(info: RuntimeInfo, allocation?: AgentRuntime): {
    agent: RuntimeId
    home: string | null
    removable: boolean
    /** The person names an account whose credential cannot name it. */
    asksName?: true
    /** Each account keeps its own folder and conversations. */
    ownSessions?: true
    /** The agent can also run an account against the person’s own endpoint. */
    gateways?: true
    /** Unknown identity must be forgotten without touching its credential. */
    forgetUnknown?: true
    /** Present when this account pays through an endpoint of the user's own. */
    gateway?: { name: string; endpoint: string; credentialRef: string }
  } | null
  /**
   * One more account of an agent.
   *
   * `name` is the person's own name for the account, for an agent whose
   * account cannot be named from its credential; absent means "the wiring
   * knows a name, or the row is fine unnamed".
   */
  add(info: RuntimeInfo, gateway?: NewGatewayAccount, name?: string): Promise<AgentRuntime>
  /** Publish an allocation's ownership only after the host registers it. */
  commitAdd?(runtime: AgentRuntime): void
  /** Undo a failed allocation after setup or commit, without touching its competitor. */
  rollbackAdd?(runtime: AgentRuntime): Promise<void>
  remove(runtime: RuntimeId): Promise<void>
  /** Persist first; finish cleanup only after the exact owner has stopped. */
  prepareRemove?(runtime: AgentRuntime): (((purge: boolean, stopped: boolean) => void) & { rollback?: () => void }) | null
  /**
   * Who this account is signed in as, as a string the host only ever compares
   * with another of its own. Opaque on purpose: what makes two credentials the
   * same identity is the backend's question — one email can hold two
   * workspaces, and those are two accounts — so the wiring answers it and the
   * host acts on the answer. Null means the wiring cannot tell, which is never
   * treated as a match.
   */
  identityOf?(info: RuntimeInfo): string | null
  /** Stable registration order for same-agent account slots, oldest first. */
  identityOrder?(info: RuntimeInfo): number | null
  /** Whether this exact runtime still owns its persisted account slot. */
  ownsSlot?(runtime: AgentRuntime): boolean
  /**
   * Points a gateway account at the loopback address its traffic must use,
   * before it starts and again on every restart — the port is not stable
   * across either. The host resolves the credential and runs the gateway; the
   * factory owns whatever writing that takes, because only it knows the shape
   * of an account's home.
   */
  prepare?(runtime: RuntimeId, gateway: ResolvedModelRoute): Promise<void>
}

/** A gateway account as it arrives from the wire, before the key is brokered. */
export interface NewGatewayAccount {
  readonly name: string
  readonly endpoint: string
  readonly credentialRef: string
}

export type Broadcast = (notification: WireNotification) => void

/**
 * How many reopen refusals in a row, from an agent that is up and did not say
 * "gone", let a room member go. Two: one is a timeout or an overload that the
 * next delivery may well get past; a second in a row on the same conversation
 * is the pattern of a session that is not coming back, and every one of them
 * costs a person a refused post. See `Host#teamLive`.
 */
const REOPEN_REFUSALS_TO_LET_GO = 2
/** Retired consults still refused by id; beyond this many, the oldest is forgotten (`#retireConsults`). */
const CONSULT_RETIRED_KEPT = 1024
const IDLE_STOP_MS = 10 * 60_000
const SEAT_REST_MS = IDLE_STOP_MS
const LIVE_RUNTIME_METHODS = new Set<PropertyKey>([
  'createSession', 'resumeSession', 'forkSession', 'readSession', 'sourceOf', 'searchSessions', 'archiveSession',
  'deleteSession', 'setOption', 'setSkillEnabled', 'login', 'cancelLogin', 'submitLoginCode',
  'logout', 'refreshCatalog', 'checkInstallation', 'listHooks',
])
const CACHED_RUNTIME_READ_METHODS = new Set<PropertyKey>([
  'listModels', 'knownModels', 'listOptions', 'defaultSessionOptions', 'getAccount', 'getAccountForPolling',
  'getRateLimits', 'getAccountActivity',
])

/** Why a Goal takes no person decision on its findings now, or null while it is open. A snapshot read of the Goal store. */
const findingDecisionRefusal = (store: GoalStore, goal: string): string | null => {
  let document: ReturnType<GoalStore['read']>
  try {
    document = store.read(goal)
  } catch {
    return 'There is no such Team on this desk.'
  }
  if (document.restored) return 'This Team came from a backup. Its findings are history here; start a new Team to decide them.'
  if (document.goal.state === 'wrapped') return 'This Team is wrapped. Its findings are history here; carry them into an open Team to decide them.'
  if (document.goal.state !== 'open') return 'This Team is being wrapped, so nothing more is decided on it.'
  return null
}

export class Host {
  /** Desktop restores only a known conversation or a retained legacy lane profile. */
  browserProfileAllowed(profile: string): boolean {
    const owner = browserProfileSession(profile)
    if (owner) {
      try { return Object.is(this.#sessionBrowserProfile(owner.runtime, owner.sessionId), profile) }
      catch { return false }
    }
    return this.#lanes.list().some(lane => Object.is(lane.browserProfile, profile) && lane.state !== 'released')
  }

  /** Resolve only known session identities; a digest alone never authorizes a partition. */
  browserProfileForPartition(partition: string): string | undefined {
    if (!/^(?:persist:)?hd-session-[a-f0-9]{64}$/.test(partition) || partition.endsWith('\n')) return undefined
    const storageName = partition.replace(/^persist:/, '').slice('hd-'.length)
    let owner = this.#sessionIndex.browserProfileOwner(storageName)
    if (!owner) {
      const live = this.registry.all().find(record => Object.is(browserProfileStorageName(sessionBrowserProfile(record.runtime, record.session.id)), storageName))
      owner = live ? { runtime: live.runtime, id: live.session.id } : null
    }
    if (!owner) return undefined
    const profile = sessionBrowserProfile(owner.runtime, owner.id)
    return this.browserProfileAllowed(profile) ? profile : undefined
  }

  readonly #browserProfileChecks = new Map<string, { cwd: string; revision: number; until: number; profile: string }>()

  #sessionBrowserProfile(runtime: RuntimeId, id: SessionId): string | undefined {
    const session = this.registry.get(runtime, id)?.session ??
      (this.#sessionIndex.isRemoved(runtime, id) ? null : this.#sessionIndex.get(runtime, id))
    if (!session) return undefined
    const key = sessionKey(runtime, id), revision = this.#laneStore.revision, now = Date.now()
    const cached = this.#browserProfileChecks.get(key)
    if (cached && samePath(cached.cwd, session.cwd) && cached.revision === revision && cached.until > now) return cached.profile
    const profile = withCanonicalPaths(() => {
      const cwd = canonicalPath(session.cwd)
      const matches = this.#lanes.list().filter(lane => lane.cwd !== '' && samePath(canonicalPath(lane.cwd), cwd))
      if (matches.length > 1) throw new Error('This checkout has conflicting browser lanes.')
      if (matches[0]?.state === 'released') throw new Error('This lane was released. Open a new isolated Seat.')
      return sessionBrowserProfile(runtime, id)
    })
    // CDP sends repeatedly check the same owner. Lane writes invalidate at
    // once; a short lifetime also rechecks filesystem aliases without making
    // every command resolve every retained lane synchronously.
    if (this.#browserProfileChecks.size >= 512) this.#browserProfileChecks.delete(this.#browserProfileChecks.keys().next().value!)
    this.#browserProfileChecks.set(key, { cwd: session.cwd, revision, until: now + 1000, profile })
    return profile
  }

  readonly registry = new SessionRegistry()
  readonly #seatActivities = new SeatActivities({
    record: (runtime, session) => this.registry.get(runtimeId(runtime), makeSessionId(session)),
    send: (activity) => this.#push({ method: 'seat/activity', params: activity }),
  })
  readonly #runtimes = new Map<string, AgentRuntime>()
  /** Removed runtime handles whose first shutdown failed, retried on host quit. */
  readonly #failedRuntimeDisposals = new Set<AgentRuntime>()
  /** Managed removals already stopping when host shutdown begins. */
  readonly #removalDisposals = new Set<Promise<void>>()
  readonly #coldRuntimes = new Set<string>()
  readonly #runtimeSources = new Map<string, AgentRuntime>()
  readonly #runtimeCache: RuntimeCache
  readonly #observingRuntimes = new Map<string, Promise<void>>()
  readonly #modelsReadyAt = new Map<string, number>()
  /** Native metadata before registry rows are added, with the same lifecycle guard. */
  readonly #runtimeHistoryReaders = new WeakMap<AgentRuntime, (query?: ListSessionsQuery, startIfNeeded?: boolean) => Promise<Page<SessionSummary> | null>>()
  readonly #accountReads = new Map<string, AccountReads>()
  readonly #discoveringRuntimes = new Map<string, Promise<void>>()
  /** Only discovered, never started: a PATH re-ask must keep them idle. */
  readonly #discoveryOnlyRuntimes = new Set<string>()
  readonly #startingRuntimes = new Map<string, Promise<void>>()
  readonly #directRuntimeStarts = new Map<string, { startedAt: number; promise: Promise<void>; resolve: () => void; reject: (error: Error) => void }>()
  readonly #stoppingRuntimes = new Map<string, Promise<boolean>>()
  readonly #runtimeActivity = new Map<string, number>()
  readonly #runtimeReads = new Map<string, number>()
  readonly #sessionActivity = new Map<string, number>()
  readonly #idleSince = new Map<string, number>()
  readonly #conversationQuietSince = new Map<string, { since: number; changedAt: number }>()
  readonly #seatQuietSince = new Map<string, { since: number; changedAt: number }>()
  readonly #restingSessions = new Map<string, Promise<void>>()
  readonly #restingHandles = new Map<string, AgentSession>()
  readonly #admissionRests = new Map<string, { promise: Promise<void>; handle: AgentSession; authority: OpenAuthority }>()
  readonly #admissionStarts = new Map<string, { promise: Promise<void>; admission: object }>()
  readonly #seatHeldCards: SeatHeldCards
  #idleReaper: ReturnType<typeof setInterval> | null = null
  /** The asks still to come after a program that would not answer: see `#scheduleRetries`. */
  readonly #retryTimers: ReturnType<typeof setTimeout>[] = []
  readonly #subscriptions: Unsubscribe[] = []
  /** Kept apart from `#subscriptions` so one runtime can be dropped alone. */
  readonly #runtimeSubscriptions = new Map<string, Unsubscribe[]>()
  readonly #creatingTranscripts = new Map<RuntimeId, number>()
  /** Accounts a fold is in flight for; see `#foldDuplicateAccount`. */
  readonly #folding = new Set<string>()
  readonly #sessionFolding = new Map<string, Promise<void>>()
  /**
   * Conversations, by runtime and id, with a turn started since the host last
   * handled an idle status as a turn ending: the next idle is that turn's,
   * whatever it says of sub-agents. See `subagentsOnly` in `#foldEvent`.
   */
  readonly #turnSinceIdle = new Set<string>()
  /** Object identity is an irreversible computer-authority epoch, even if completion arrives late. */
  readonly #computerTurns = new Map<string, { readonly turnId: TurnId }>()
  readonly #broadcasters = new Set<Broadcast>()
  readonly #runtimeNoticeWrites = new Set<Promise<void>>()
  readonly #state: StateStore
  readonly #logger: Logger

  readonly #extensions: ExtensionHost | null
  readonly #worktrees: Worktrees
  readonly #laneStore: LaneStore
  readonly #lanes: LaneAllocator
  readonly #harnessDeskAccount: HarnessDeskAccount
  readonly #features: DeskFeatures
  #leadEnabled = false
  #leadClosing = false
  #leadLifetime: LeadLifetime | null = null
  readonly #leadStores: { idle(): Promise<void> }[] = []
  readonly #leadDisposers: (() => Promise<void> | void)[] = []
  #leadRestoring: Promise<void> = Promise.resolve()
  #mobileService: RunningPhoneLink | null = null
  #phoneUnsubscribe: (() => void) | null = null
  #leadService: LeadService | null = null
  #leadHasWorkerRules: (() => boolean) | null = null
  #leadAutoApproval: ((runtime: string, sessionId: string, approvalId: string) => Promise<boolean>) | null = null
  #leadCanRerunChecks: ((runId: string) => Promise<boolean>) | null = null
  #leadControls: LeadControls | null = null
  #leadChatControl: LeadChatControlStore | null = null
  #leadChatProject: LeadProject | null = null
  /** The running Lead's journal, read for its name; null while no Lead runs. */
  #leadJournal: LeadServiceOptions['journal'] | null = null
  #leadChatCancellation: ((id: string, count: number) => Promise<void>) | null = null
  #leadChatLimits = new Map<string, RateLimits>()
  #leadChats: LeadChats | null = null
  #leadChatsRestored = false
  #leadTick: (() => Promise<unknown>) | null = null
  #leadWork: LeadWorkLedger | null = null
  #leadPresence: LeadPresenceStore | null = null
  #leadPacing: ReturnType<typeof pacingPort> | null = null
  #leadAutonomy: LeadAutonomyStore | null = null
  #leadAutomatic: { readonly project: LeadProject; readonly owner: LeadAutomaticGoals } | null = null
  #leadRepeats: LeadRepeats | null = null
  #leadPlannerFiles: LeadPlanner | null = null
  /** The Lead's memory and the conversation search reads, opened on first use and kept for the host's life. */
  #leadMemoryOpen: Promise<LeadMemoryStore> | null = null
  #leadMemoryReady: LeadMemoryStore | null = null
  #leadMemoryConnect: ((store: LeadMemoryStore) => void) | null = null
  #leadCorpusOpen: Promise<LeadConversationCorpus> | null = null
  /** Set while the journal refuses the store's Core, so the memory view says the Lead is reading an older copy. */
  #leadMemoryFault: 'journal' | null = null
  #leadContextStore: LeadContextStore | null = null
  /** Memory writes started outside a request (a reply's proposal, the conversation copy, Core to the journal, a
   * tidy): disposal waits for them, so nothing writes into a home after the host has let it go. */
  readonly #leadMemoryWork = new Set<Promise<unknown>>()
  #phoneLink: import('./phone-link.js').PhoneLinkControl | null = null
  #phoneWorkspace: PhoneWorkspace | null = null
  #phoneWork: PhoneWork | null = null
  #leadAssembly: LeadAssembly | null = null
  #leadOwnsWorker: ((runtime: string, sessionId: string, includeClosed: boolean) => boolean) | null = null
  #leadListenersAvailable = true
  #leadReady = false
  readonly #credentials: CredentialBroker
  readonly #gateways: GatewaySupervisor
  readonly #audit: AuditLog
  /** Whether MCP clients may start work, and today's count (`client-starts.json`). */
  readonly #mcpStarts: McpStarts
  /** Sidebar metadata; the transcript store continues to own conversation bodies. */
  readonly #historyImport: HistoryImport
  #cacheEvictionTimer: ReturnType<typeof setTimeout> | undefined
  readonly #storage: Storage
  readonly #sessionWorktrees: SessionWorktrees
  readonly #sessionIndex: SessionIndex
  readonly #reviewBase: ReviewBase
  readonly #sessionIndexRepos: SessionIndexRepos
  #sessionIndexSeed: Promise<void> = Promise.resolve()
  readonly #sessionIndexAbort = new AbortController()
  readonly #indexPending = new Map<string, Session>()
  #removalSweep: ReturnType<typeof setTimeout> | undefined
  #removalSweepWork: Promise<void> | null = null
  readonly #indexTimers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #indexTeams = new Map<string, string>()
  /** Agent-reported composition lives beside the transcript, with its own retention. */
  readonly #loadoutStore: LoadoutStore
  readonly #loadouts: LoadoutRecorder
  /** The transcript as the host watched it, for reads the backend returns thin. */
  readonly #transcripts: TranscriptStore
  readonly #recoveryDescriptors: DescriptorCache
  readonly #descriptorOwners = new Map<string, WeakRef<SessionRecord>>()
  readonly #descriptorReleases = new Set<string>()
  readonly #pendingTranscriptOverlays = new Map<string, PendingSessionOverlay>()
  readonly #conflictingTranscripts = new Map<string, { runtime: RuntimeId; id: SessionId; owner: object; capture: PendingTranscript }>()
  readonly #pendingTranscriptBases = new Map<string, Session>()
  /** Conversations whose transcript the store confirmed gone; only that lets a recovered entry go (#2288). */
  readonly #forgottenTranscripts = new Set<string>()
  readonly #recoveredTranscriptBases = new Map<string, { base: import('./transcripts.js').DurableTranscriptBase; saving: Promise<void> | null; runtime: RuntimeId; id: SessionId }>()
  readonly #protectedReadBases = new WeakMap<Session, import('./transcripts.js').DurableTranscriptBase>()
  /** A client may have received a pending projection without changing writable facts. */
  readonly #servedHistoryPending = new WeakSet<SessionRecord>()
  readonly #transcriptSequences = new WeakMap<SessionRecord, number>()
  readonly #runtimeFolds = new Map<string, number>()
  readonly #durableTranscriptBases = new WeakMap<SessionRecord, import('./transcripts.js').DurableTranscriptBase>()
  readonly #unverifiedTranscriptBases = new WeakSet<SessionRecord>()
  readonly #importedTranscriptBases = new WeakSet<SessionRecord>()
  #libraryUpdates: LibraryUpdates | null = null
  #librarySources: LibrarySources | null = null
  #libraryUsage: LibraryUsageReader | null = null
  #mcpConnectionTests: McpConnectionTests | null = null
  /** The archive for runtimes with none of their own. See `SessionArchive`. */
  readonly #archive: SessionArchive
  readonly #names: SessionNames
  /** What each conversation's last turn ran on, so a restart reopens it there (#2349). */
  readonly #lastPicks: SessionPicks
  /**
   * The team plane: the shared board and inter-agent messages. Held here for
   * the reason the editor plane is — it is the host that owns every session,
   * so a claim can be a transaction and a message can be routed with one set
   * of guards. The extension host only needs something that answers the
   * verbs, and gets it through `teamPlane`.
   */
  readonly #team: Team
  /**
   * The forge plane: the seat a publication is signed as, and the record of
   * it in the transcript. Held here for the reason the team plane is. The
   * extension host only needs something that answers the three verbs, and
   * gets it through `forgePlane`.
   */
  readonly gitSteering: GitSteering
  readonly #gitGateway: GitGateway
  readonly #forge: ForgePlane
  /**
   * The flow engine. Holds the runs, opens the round a finished round earns,
   * and is the only thing on this plane that spends anything.
   */
  readonly #flows: Flows
  readonly #flowPreviews: FlowPreviews
  readonly #flowUpdates: FlowUpdates
  /** The one queue of configuration writes per tree: flow updates and authoring saves take it alike. */
  readonly #configQueue = new TreeQueue()
  readonly #authoring: AuthoringPlane
  /** Git and the forge as a front-door start reads them: argument vectors, bounded, in a confined project. */
  readonly #frontDoorContext: ContextPort
  /**
   * The Agent roster: this machine's under the state directory, the built-in
   * ones beside this package, and a project's own under whichever open folder a
   * request names. Read afresh on every ask — an Agent is a file somebody edits.
   */
  readonly #agents: Agents
  /**
   * This machine's seats for its Agents: `seating.json`, beside `agents/` in
   * the state directory. Replaces an Agent's `prefer` here, never merges with
   * it — precedence is a seating's own `seats`, then this, then `prefer`.
   *
   * Named apart from `#seating` (below), which is a different thing: the
   * conversations a seating has opened and not yet kept or let go.
   */
  readonly #machineSeating: MachineSeatingFile
  /**
   * The evidence plane: every Seat this desk kept and what it observed, one
   * append-only store per project under `evidence/` in the state directory.
   */
  readonly #evidence: EvidencePlane
  /**
   * Phase 12's local approval store: a person's own answer to "may this be
   * loaded", sealed with an HMAC key that lives beside it in the state
   * directory — host-owned, never a project tree or a transcript, and never
   * carried by a backup (see `AttachmentTrust`'s own doc comment).
   */
  readonly #attachmentTrust: AttachmentTrust
  /** Phase 12's frozen Seat attachments: prepare/open/read, and the live gateway server list each open Seat may reach. */
  readonly #attachments: AttachmentsPlane
  /**
   * Aborted when the desk quits: every MCP exchange the gateway has in
   * flight for a Seat is torn down with it (`attachments/transport.ts`
   * escalates to SIGKILL), rather than left running past the process that
   * started it.
   */
  readonly #attachmentAbort = new AbortController()
  /** Teardown a wiring registered with `onDispose` — the tool gateway's socket, most of all. */
  readonly #disposers: (() => Promise<void> | void)[] = []
  readonly #provenance: ProvenancePlane
  /** Startup stays off the interactive launch path, but quit still owns it. */
  #provenanceStart: Promise<void> = Promise.resolve()
  #provenanceGeneration = 0
  readonly #goalStore: GoalStore
  readonly #goalSerial = new Serial()
  readonly #goals: GoalPlane
  /** The findings ledger's one writer: every finding event is appended through it, one project at a time. */
  readonly #findings: FindingsPlane
  /** Host enforcement outlives the child; a missing journal refuses recovered dispatch. */
  readonly #leadBudgets = new LeadBudgets({
    available: () => !this.#features.read().problem && this.#features.read().lead && this.#leadReady && !this.#disposed,
    now: () => Date.now(),
    deadlinePassed: async id => await this.#leadAutonomy?.deadlineElapsed(id) ?? false,
    usage: (project, from, to, sessions) => this.#usageOf(project, from, to, sessions),
    seats: () => this.#evidence.seats.all(),
    delegation: seat => this.#delegationUncertainRuntimes.has(seat.session.runtime) ? 'unknown' : 'none',
    runs: () => this.#flows.leadRuns(),
    member: async project => { try { await this.#confineRoom(project.path); return true } catch { return false } },
    acceptance: async (run, journal) => {
      const evidence = await readLeadEvidence(journal, run.id, call => this.call(call.method, call.params), () => Date.now())
      return evaluateLeadAcceptance(journal.state.contract!, evidence, { now: Date.now(), freshnessMs: 60_000, revision: journal.state.seq })
    },
    canRerunChecks: (run, journal) => this.#leadJournal === journal ? this.#leadCanRerunChecks?.(run.id) ?? Promise.resolve(false) : Promise.resolve(false),
    interruptChecks: goal => this.#flows.interruptChecks(goal),
    stop: (run, reason, by) => this.#flows.stopRun(run, reason, by ?? 'desk'),
  })
  /** The closed-round publisher: one operation at a time, journaled in each run's own file. */
  readonly #publications: Publications
  /** Deadlines on questions unattended flow Seats ask. */
  readonly #questions: QuestionDeadline
  /** A stopped question's answer being delivered now, by conversation and question: a second press waits for the first. */
  readonly #lateAnswers = new Map<string, Promise<boolean>>()
  /** Stopped questions whose answer was delivered, so a repeat succeeds rather than failing (the last 200). */
  readonly #lateAnswered = new Set<string>()
  /** A stopped question being closed with its agent, and the answer its closing stands for: never a refusal. */
  readonly #settlingAnswers = new Map<string, ApprovalDecision>()
  /** Historical usage is lazy and read-only until an explicitly stamped order apply. */
  readonly #insight: InsightPlane
  /** Triggers: consent, monitoring, admission, budgets and named waits. See `intake/plane.ts`. */
  readonly #intake: IntakePlane
  readonly #turnInsight = new InsightContexts()
  #goalWriter: Awaited<ReturnType<typeof acquireDeskWriter>> | null = null
  #goalsReady = false
  #publishingTeamProjection = false
  /**
   * The roster, watched (`AgentWatch`). Made at start rather than in the
   * constructor, so a host that is built and never started watches nothing.
   */
  #agentWatch: AgentWatch | null = null
  /**
   * The roster's own folders as roots a file may be read or written under
   * (`#fileRoots`). Read off the thread and kept until the roster changes
   * (`#push` below), not listed again for every file request.
   */
  readonly #agentFileRoots = new AgentFileRoots({ roots: () => this.#agents.roots })
  /**
   * Bumped on every call to `#watchProjects`; a call applies its snapshot only
   * if it is still the latest by the time it has one, so a slower, older call
   * — `#openWorkspace` and `forgetBoardRoots` both fire it without waiting —
   * can never finish last and re-point the watch at a stale set of projects.
   */
  #watchGeneration = 0
  /**
   * Set at the top of `dispose()`, before anything in it can yield: a `start()`
   * still working through its own awaits reads this right before making the
   * roster's watch, so a quit that lands first leaves none to leak.
   */
  #disposed = false
  #shutdown: Promise<void> | undefined
  readonly #unsubscribeChatRoots: () => void
  readonly #unsubscribeApprovals: () => void
  #startCalled = false
  /** Which board a folder belongs to, cached; cleared when workspaces change. */
  readonly #boardRoots = new Map<string, string | null>()
  /** Judges which of a conversation's extra folders the host gave it (`#givenRoots`), and has the windows told when it has. */
  readonly #rootsJudge = new RootsJudge({
    registry: this.registry,
    given: (roots, cwd) => this.#givenRoots(roots, cwd),
    tell: record => {
      const settings = record.session.settings
      // With the grant the host holds laid over them: the registry's copy has none a person set, and may hold one an agent echoed.
      if (settings) this.#push({ method: 'event', params: { runtime: record.runtime, event: { type: 'session/settings', sessionId: record.session.id, settings: grantedSettings(settings, this.#grantViewOf(String(record.runtime), String(record.session.id))) } } })
    },
    stopped: () => this.#disposed,
    failed: error => this.#logger.warn('A conversation\'s extra folders could not be judged', { error: String(error) }),
  })
  /**
   * Which repository each folder belongs to, cached for the life of the host.
   * A folder does not change repository, so this is asked once per folder
   * however many conversations the history lists in it.
   */
  readonly #repos = new Map<string, Promise<RepoInfo | null>>()
  /**
   * Each remembered folder's git top level, for the roster's watch, cached the
   * way `#repos` is: an open asks git about the folder it adds, not again
   * about every folder already remembered, and a folder on a stalled volume
   * holds the watch up until its first answer only, not on every open.
   * Cleared where the board roots are, when a folder is forgotten.
   */
  readonly #topLevels = new Map<string, Promise<string | null>>()
  readonly #terminals = new Terminals((notification) => this.#push(notification))
  /**
   * The editor plane. Held here, and not in the extension host, because it is
   * the host that knows which roots are open and which clients are listening —
   * the extension host only needs something that answers the five verbs.
   */
  readonly #editor = new EditorPlane({
    files: () => this.#localFiles,
    roots: path => this.#openRoots(path),
    openedAlias: path => this.#openedAlias(path),
    push: (notification) => this.#push(notification),
  })
  /**
   * Update advisories found so far, each with the version it was measured
   * against, overlaid on each runtime's own `info` — but only beside that
   * version. See `#updateFor`.
   */
  readonly #updates = new Map<string, { readonly against: string | null; readonly update: RuntimeUpdate | null }>()
  /**
   * Runtimes whose advisory is being measured now, so a burst of reads measures
   * once. The runtime itself, not its id: one registered in its place is
   * another runtime, and its measurement is its own.
   */
  readonly #measuringUpdates = new WeakSet<AgentRuntime>()
  readonly #catalogs: CatalogRefresher
  /** Local sources bound to a runtime by the wiring; see `bindUsage`. */
  readonly #meters = new Map<RuntimeId, UsageMeter>()
  readonly #corpora: CorpusSpec[] = []
  readonly #remoteSources: RemoteEventsSource[] = []
  /** Runtimes with a real turn count behind them — see `ledger/desk-turns.ts`. */
  readonly #turnRuntimes = new Set<RuntimeId>()
  /** The subset of `#turnRuntimes` whose count comes from the desk's own transcript rather than the agent's own records — see `Ledger.turnsFor`'s `source`. */
  readonly #deskTurnRuntimes = new Set<RuntimeId>()
  #usage: UsageService | null = null
  #ledger: Ledger | null = null
  #plans: PlanStore | null = null
  /** Conversations stuck at a usage limit, carried on by the person's rule. Built in the constructor, restored in `start()`. */
  readonly #carryOn: CarryOnService
  /** Conversations whose turn may have ended on a limit, while carry-on decides whether it takes them (§9.3). */
  readonly #carryOnDeciding = new Set<string>()
  /** What the wire methods may reach; see `HostContext`. Built once the fields above exist. */
  readonly #clockEpoch = randomUUID()
  #teamSnapshotSequence = 0
  readonly #captureTeam = () => ({ epoch: this.#clockEpoch, sequence: ++this.#teamSnapshotSequence })
  readonly #context: HostContext

  /** Tells every client this runtime's sign-in state moved. */
  /**
   * Gets a changed secret into the agent that needs it. A runtime that holds
   * no host-side secret has nothing to do; one that does restarts, unless a
   * turn is running, and the answer is passed to the caller so the interface
   * can say which happened rather than a hopeful "saved".
   */
  async #reloadSecrets(runtime: RuntimeId): Promise<SecretReload> {
    const target = this.#runtimes.get(runtime)
    if (!target?.reloadSecrets) return 'unsupported'
    try {
      return await target.reloadSecrets()
    } catch (error) {
      this.#logger.warn('the agent could not be restarted for a changed secret', {
        runtime,
        error: error instanceof Error ? error.message : String(error),
      })
      return 'busy'
    }
  }

  async #announceAccount(runtime: RuntimeId): Promise<void> {
    this.#accountReads.get(runtime)?.invalidate()
    this.#push({ method: 'event', params: { runtime, event: { type: 'account/changed', runtime } } })
  }

  /** Host-side only: the shell reads names, never values, over the wire. */
  get credentials(): CredentialBroker {
    return this.#credentials
  }

  constructor(private readonly options: HostOptions) {
    this.#recoveryDescriptors = new DescriptorCache(options.transcriptDescriptorBudgetBytes ?? 8 * 1024 * 1024)
    // Settings › Mobile follows the switch, what is missing and the phone using the computer, as they change.
    const screen = options.phoneScreen
    screen?.onChange(() => void screen.state().then(state => { if (!this.#disposed) this.#push({ method: 'screen/changed', params: state }) }, () => {}))
    this.registry.onBodyChanged(record => {
      if (!this.#runtimeFolds.has(recordKey(record))) this.#invalidateTranscriptCache(record)
      this.#rootsJudge.judge(record)
    })
    this.registry.onDeleted(record => {
      this.#transcripts.unbindBase(record.session, record.bodyGeneration)
      this.#forgetRecoveredBody(record.runtime, record.session.id, true)
    })
    this.registry.onReconciled((record, previous) => this.#recordRegistryMutation(record, previous))
    this.registry.onDetached((record, previous) => this.#recordRegistryMutation(record, previous))
    this.#logger = options.logger.child('host')
    this.#state = options.state ?? new StateStore()
    this.#features = new DeskFeatures(join(this.#state.directory, 'features.json'),
      { lead: options.leadEnabled === true, mobile: options.mobileEnabled === true },
      (feature, enabled) => this.#setFeature(feature, enabled),
      state => {
        if (state.problem) { this.#leadReady = false; this.#leadLifetime?.seal() }
        this.#push({ method: 'app/features/changed', params: state })
        void this.#intake.followingChanged().catch(() => {})
      })
    this.#leadEnabled = !this.#features.read().problem && this.#features.read().lead
    this.#unsubscribeChatRoots = this.#state.onChatRootsChanged(snapshot => {
      this.#push({ method: 'chats/rootsChanged', params: snapshot })
    })
    this.#unsubscribeApprovals = this.#state.onApprovalsChanged(snapshot => {
      this.#push({ method: 'app/approvals/changed', params: snapshot })
    })
    this.#runtimeCache = new RuntimeCache(join(this.#state.directory, 'runtime-cache.json'), error => {
      this.#logger.warn('runtime observations could not be saved or read', { error: String(error) })
    })
    this.#goalStore = new GoalStore(this.#state.directory)
    this.#worktrees = new Worktrees(this.#state.directory)
    this.#laneStore = new LaneStore(this.#state.directory)
    this.#lanes = new LaneAllocator({
      list: () => this.#laneStore.list(),
      save: (lane) => this.#laneStore.save(lane),
      available: availablePorts,
      create: async (id, goal, base) => {
        const document = this.#goalStore.read(goal)
        /* A Goal pinned to a commit cuts every lane from that commit, never from whatever the project has checked out;
           a card handed one predecessor's finished work cuts its lane from that work's commit instead (#1053). */
        const from = base ?? document.goal.at
        const checkout = await this.#worktrees.create(document.goal.cwd, { name: `lane-${id}`, ...(from ? { base: from } : {}) })
        if (!checkout.branch) throw new Error('The lane checkout has no branch. Its reservation was kept.')
        return { cwd: checkout.path, branch: checkout.branch }
      },
      locate: async (lane) => {
        const document = this.#goalStore.read(lane.goal)
        const matches = (await this.#worktrees.list(document.goal.cwd)).filter((checkout) => checkout.branch === `harnessdesk/lane-${lane.id}`)
        if (matches.length !== 1 || !matches[0]?.branch) return null
        return { cwd: matches[0].path, branch: matches[0].branch }
      },
      active: (lane) => withCanonicalPaths(() => {
        const cwd = lane.cwd ? canonicalPath(lane.cwd) : null
        return this.#evidence.seats.all().some((seat) => !seat.closed && !seat.restored && (
          seat.id === lane.seat || seat.board === lane.goal && cwd !== null && samePath(canonicalPath(seat.checkout.cwd), cwd)
        ))
      }),
      busy: (lane) => withCanonicalPaths(() => {
        const cwd = lane.cwd ? canonicalPath(lane.cwd) : null
        return cwd !== null && this.registry.all().some((record) => isBusy(record.session) && samePath(canonicalPath(record.session.cwd), cwd))
      }),
    })
    this.#harnessDeskAccount = new HarnessDeskAccount({
      state: this.#state, cipher: options.credentialCipher, cloudUrl: options.accountCloudUrl, deskName: options.deskName,
      openExternal: options.accountOpenExternal,
      changed: (status) => {
        this.#push({ method: 'account/changed', params: { status } })
        if (this.#phoneLink) this.#push({ method: 'phone/changed', params: this.#phoneLink.state() })
      },
    })
    this.#credentials = new CredentialBroker(
      join(this.#state.directory, 'credentials.json'),
      options.credentialCipher ?? plainCipher,
    )
    // The same file is read by the desktop shell and by a standalone host,
    // which protect secrets differently. One cannot read the other's, and the
    // shell shows that agent as signed out — so say why, once, rather than
    // leaving a key that looks stored and behaves absent.
    this.#credentials.onUnreadable((name, wrote, reader) => {
      this.#logger.warn(
        'a stored secret cannot be read here and counts as absent; enter it again to re-store it',
        { secret: name, storedWith: wrote, readingWith: reader },
      )
    })
    this.#gateways = new GatewaySupervisor(this.#logger.child('gateway'))
    this.#loadoutStore = new LoadoutStore(join(this.#state.directory, 'loadouts'))
    this.#loadouts = new LoadoutRecorder(this.#loadoutStore, {
      home: options.libraryHome ?? homedir(),
      log: (message, error) => this.#logger.warn(message, { error: String(error) }),
    })
    this.#audit = new AuditLog(join(this.#state.directory, 'audit.ndjson'))
    this.#mcpStarts = new McpStarts(join(this.#state.directory, 'client-starts.json'))
    this.#transcripts = new TranscriptStore(join(this.#state.directory, 'transcripts'), (message, details) =>
      this.#logger.warn(message, details),
      () => this.#scheduleCacheEviction(),
      (runtime, id, generation, session, _revision, authorityEpoch, allowPartial) => {
        const record = this.registry.get(runtime, id)
        // Only facts actually written by TranscriptStore participate here.
        // A later handle-settings change is kept by the Host and must not
        // make an otherwise identical queued transcript permanently unowned.
        return record?.bodyGeneration === generation && (authorityEpoch === undefined || record.bodyAuthorityEpoch === authorityEpoch) &&
          !record.transcriptIncomplete && record.session.itemsLoaded && (allowPartial || !record.session.partialHistory) && session.itemsLoaded && (allowPartial || !session.partialHistory) &&
          isDeepStrictEqual(transcriptSessionFacts(record.session), transcriptSessionFacts(session))
      },
      (runtime, id, generation, base) => {
        const record = this.registry.get(runtime, id)
        if (record?.bodyGeneration === generation) this.#durableTranscriptBases.set(record, base)
      },
      (runtime, id) => {
        if (!this.registry.get(runtime, id)) return
        this.#push({ method: 'event', params: { runtime, event: { type: 'notice', class: 'conversation', level: 'warning', sessionId: id,
          message: 'New conversation activity could not be saved. It is being kept in memory.' } } })
      },
      (runtime, id, kind) => {
        const record = this.registry.get(runtime, id)
        if (record) {
          if (kind === 'import') this.#importedTranscriptBases.add(record)
          this.#invalidateTranscriptCache(record)
        }
      },
      (runtime, id) => {
        const record = this.registry.get(runtime, id)
        if (record) this.#clearSettledHistoryPending(record)
      },
    )
    this.#transcripts.hasRunningTurn = (runtime, id) => (this.registry.get(runtime, id)?.running.size ?? 0) > 0
    this.#transcripts.onForgotten((runtime, id) => {
      this.#forgottenTranscripts.add(`${runtime}\u0000${String(id)}`)
      this.#forgetRecoveredBody(runtime, id)
    })
    this.#sessionIndex = new SessionIndex(join(this.#state.directory, 'sessions.sqlite'), (change) => {
      const firstPage = this.#listSessionIndex({})
      if (change.resolveRepos !== false) this.#measureSessionFolders(firstPage.data)
      this.#push({ method: 'session/indexChanged', params: { pinnedSessions: this.#sessionIndex.pins(), upserted: change.upserted.filter(row => this.#runtimes.has(row.runtime)).map(row => this.#indexStatus(row)), removed: change.removed, firstPageCursor: firstPage.nextCursor ?? null } })
    })
    this.#sessionWorktrees = new SessionWorktrees(this.#sessionIndex, this.#state.directory, path =>
      this.registry.all().some(({ session, running }) => (isBusy(session) || running.size > 0) &&
        pathWithin(path, canonicalPath(session.cwd))),
      (runtime, id) => { const entry = this.registry.get(runtime, id); return !!entry && (entry.live !== null || entry.running.size > 0 || isBusy(entry.session)) },
      undefined,
      path => this.registry.all().some(({ session, live }) => live !== null &&
        pathWithin(path, canonicalPath(session.cwd))))
    this.#storage = new Storage(this.#sessionIndex, this.#state.directory, usage => this.#push({ method: 'storage/usageChanged', params: usage }))
    this.#reviewBase = new ReviewBase(this.#sessionIndex)
    this.#sessionIndexRepos = new SessionIndexRepos(this.#sessionIndex, { savedFolder: cwd => {
      const entry = this.#state.state.workspaces.find(workspace => samePath(workspace.path, cwd))
      return entry && savedWorkspaceBinding(entry)
    } })
    this.#archive = new SessionArchive(join(this.#state.directory, 'archive.json'))
    this.#historyImport = new HistoryImport({
      index: this.#sessionIndex, archive: this.#archive,
      resolve: runtime => this.#runtime({ runtime }),
      start: runtime => this.#ensureStarted(runtime),
      list: async (runtime, query) => (await this.#runtimeHistoryReaders.get(runtime)!(query))!,
      archiveGuard: runtime => {
        const revisions = new Map(this.#indexArchiveChanges)
        return id => {
          const key = String(sessionKey(runtime, id))
          return this.#indexArchiveChanges.get(key) === revisions.get(key)
        }
      },
      changed: (runtime, state) => this.#push({ method: 'history/importChanged', params: { runtime, ...state } }),
    })
    this.#evictCached()

    this.#seatHeldCards = new SeatHeldCards(join(this.#state.directory, 'seat-held-cards.json'))
    this.#names = new SessionNames(join(this.#state.directory, 'names.json'))
    this.#lastPicks = new SessionPicks(join(this.#state.directory, 'session-picks.json'))
    // Beside `agents.json` and everything else the desk keeps, so a test rig or
    // a HARNESSDESK_HOME that moves the state directory moves these with it.
    this.#agents = new Agents({
      user: join(this.#state.directory, 'agents'),
      builtin: options.builtinAgents ?? builtinAgentRoot(),
    })
    // Beside everything else the desk keeps on this machine, so a rig's
    // HARNESSDESK_HOME that moves the state directory moves these with it.
    this.#machineSeating = new MachineSeatingFile(join(this.#state.directory, SEATING_FILE), {
      log: (message, details) => this.#logger.warn(message, details),
    })
    this.#evidence = new EvidencePlane(
      {
        dir: join(this.#state.directory, 'evidence'),
        seenFile: join(this.#state.directory, SEEN_FILE),
        ...(options.evidence?.gh ? { gh: options.evidence.gh } : {}),
        ...(options.evidence?.now ? { now: options.evidence.now } : {}),
        cipher: options.credentialCipher ?? plainCipher,
      },
      {
        board: (room) => {
          try {
            return this.#goalState(room)
          } catch {
            return this.#team.hasRoom(room) ? this.#team.stateFor(room) : null
          }
        },
        cwdOf: (runtime, sessionId) => this.#sessionCwd(runtime, sessionId),
        push: (notification) => this.#push(notification),
        log: (message, details) => this.#logger.warn(message, details ?? {}),
        canMutateBoard: (goal) => {
          try {
            const document = this.#goalStore.read(goal)
            return document.goal.state === 'open' && document.operation === null
          } catch {
            return false
          }
        },
        /* The one place a new fact reaches the flow engine: every durable
           append, whoever wrote it, re-reads the guards of runs waiting on
           those Goals. Never a message. Read lazily: the engine is made
           after this plane, and nothing appends before both exist. */
        appended: (boards) => {
          if (this.#disposed) return
          for (const board of boards) {
            void this.#flows?.wakeEvidence(board).catch((error: unknown) =>
              this.#logger.warn('a flow could not re-read its evidence', { goal: board, error: error instanceof Error ? error.message : String(error) }))
          }
        },
      },
    )
    // A conversation seen for the first time wears the Agent its Seat record names.
    this.registry.restoreSeatedAs((runtime, id) => this.#evidence.seatedAs(runtime, id))
    // Phase 12's local approval store — beside `state.json` and sealed with
    // its own HMAC key, exactly the way `evidence/seen.ts`'s `commands-seen.key`
    // is: host-owned, owner-only permissions, never a project tree, and never
    // carried by a backup. A missing or corrupt key fails closed on its own
    // (`AttachmentTrust#permits`); this wiring adds nothing that could widen that.
    this.#attachmentTrust = new AttachmentTrust(join(this.#state.directory, ATTACHMENT_TRUST_FILE), {
      cipher: options.credentialCipher ?? plainCipher,
    })
    // Receipts, the frozen filter each Seat re-applies on a reopen, and the
    // staged copies of exactly what was approved — all machine state, none of
    // it in a project tree, and none of it carried by a backup except the
    // receipts, which come back as history only.
    this.#attachments = new AttachmentsPlane(
      join(this.#state.directory, 'attachments', 'seats'),
      {
        resolve: async (subject) => {
          const entry = await this.#agents.read(subject.agent, subject.project)
          if (!entry) return { declarations: [], resolved: [] }
          return this.#attachmentDeclarations(entry, subject.project)
        },
        permits: (subject, identity) => this.#attachmentTrust.permits(subject, identity),
        support: (subject) => this.#attachmentSupport(subject),
        suppressUnapproved: async (subject) => this.#attachmentSupport(subject).suppressUnapproved,
        // Words only, for a Seat whose seating fell back to a runtime its review was not for (#895).
        reviewedElsewhere: async (subject, identity) => {
          const [reviewed] = await this.#attachmentTrust.approvedOnOtherRuntimes(subject, identity)
          if (!reviewed) return null
          const nameOf = (id: string): string => this.#runtimes.get(id as RuntimeId)?.info.presentation.name ?? 'another agent'
          return { reviewed: nameOf(reviewed), seated: nameOf(subject.runtime) }
        },
      },
      {
        staging: join(this.#state.directory, 'attachments', 'staged'),
        frozen: join(this.#state.directory, 'attachments', 'frozen'),
      },
    )
    this.#gitGateway = options.gitGateway ?? new GitGateway({ directory: join(this.#state.directory, 'git-gateway'), stateDirectory: this.#state.directory, recordOutside: () => this.gitSteering.recordOutside,
      ...(this.options.forge?.gh ? { gh: (_cwd, args) => this.options.forge!.gh!(args) } : {}) })
    this.#forge = new ForgePlane(
      {
        gitGateway: this.#gitGateway,
        checkoutOf: async (scope) => {
          if (!scope.runtime || !scope.sessionId) return null
          await this.#shellWorkspace({ runtime: runtimeId(scope.runtime), sessionId: makeSessionId(scope.sessionId) })
          const cwd = this.registry.get(runtimeId(scope.runtime), makeSessionId(scope.sessionId))?.shellCheckout?.cwd
          const root = cwd ? await this.#boardRootOf(cwd) : null
          return cwd && root ? { cwd, root } : null
        },
        admitWrite: async (verb, scope, args) => {
          const names = { push: 'git_push', create: 'pr_create', update: 'pr_update', merge: 'pr_merge', review: 'pr_review', comment: 'pr_comment', record: '', attribute: '', repository: '', associatedPullRequest: '', reviewThreads: '', settleThread: 'pr_thread_settle' }
          const result = await this.#ceilingGate.admit({ tool: verb === 'comment' && (args as { subject?: string })?.subject === 'issue' ? 'issue_comment' : names[verb], needs: verb === 'merge' ? 'merge' : 'publish',
            scope: { runtime: runtimeId(scope.runtime!), sessionId: makeSessionId(scope.sessionId!), ...(scope.turnId ? { turnId: scope.turnId as TurnId } : {}) }, publishes: true })
          if (!result.admitted) throw new Error(result.refusal)
        },
        askPerson: (scope, question, signal) => this.#askHeld(scope.runtime!, scope.sessionId!, question, this.options.heldWaitMs ?? 10 * 60_000, signal),
        guardedMerge: (scope) => {
          if (!scope.runtime || !scope.sessionId) return false
          const kept = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
          if (!kept?.board) return false
          if (this.#retiredPersonFence(scope)) return false
          const board = this.#team.stateFor(kept.board)
          const cards = new Set([...board.intents.map(card => card.id), ...this.#flows.executionsFor(kept.board).flatMap(run => run.rounds.flatMap(round => round.cards))])
          return [...cards].some(id => {
            if (!this.#flows.isGuardedMergeStep(kept.board!, id)) return false
            const card = board.intents.find(one => one.id === id)
            const binding = this.#flows.bindingOf(kept.board!, id)?.session
            return (card?.claim?.runtime === scope.runtime && card?.claim?.sessionId === scope.sessionId) ||
              (binding?.runtime === scope.runtime && binding?.sessionId === scope.sessionId)
          })
        },
        retiredPersonFence: (scope) => this.#retiredPersonFence(scope),
        mergeGeneration: (scope) => {
          if (!scope.runtime || !scope.sessionId) return undefined
          const seat = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
          const project = seat && this.#evidence.seats.projectFor(seat.id)
          return seat?.board && project ? this.#evidence.store.generationFor(project, seat.board) : undefined
        },
        mergeFence: (scope, target) => {
          if (!scope.runtime || !scope.sessionId || !this.#holdsMerge(scope.runtime, scope.sessionId)) return null
          const kept = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
          if (!kept?.board || kept.closed || kept.restored) return null
          const cards = this.#team.stateFor(kept.board).intents.filter(card => card.state === 'claimed' &&
            card.claim?.runtime === scope.runtime && card.claim?.sessionId === scope.sessionId && this.#flows.isMergeStep(kept.board!, card.id, target))
          return cards.length === 1 ? JSON.stringify([kept.id, kept.board, cards[0]!.id]) : null
        },
        mergeAuthority: async (scope, target) => {
          if (!scope.runtime || !scope.sessionId || !this.#holdsMerge(scope.runtime, scope.sessionId)) return null
          const kept = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
          if (!kept?.board || kept.closed || kept.restored) return null
          const matching = this.#team.stateFor(kept.board).intents.filter(card => card.state === 'claimed' &&
            card.claim?.runtime === scope.runtime && card.claim?.sessionId === scope.sessionId &&
            this.#flows.isGuardedMergeStep(kept.board!, card.id))
          if (matching.length !== 1) return null
          const authority = await this.#flows.mergeAuthority(kept.board, matching[0]!.id, target)
          const stillKept = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
          const current = this.#team.stateFor(kept.board).intents.find(card => card.id === matching[0]!.id)
          return stillKept?.id === kept.id && !stillKept.closed && !stillKept.restored && current?.state === 'claimed' &&
            current.claim?.runtime === scope.runtime && current.claim?.sessionId === scope.sessionId &&
            this.#holdsMerge(scope.runtime, scope.sessionId) ? authority : null
        },
        mergeStep: (scope, target) => {
          if (!scope.runtime || !scope.sessionId || !this.#holdsMerge(scope.runtime, scope.sessionId)) return false
          const kept = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
          if (!kept?.board) return false
          return this.#team.stateFor(kept.board).intents.some(card => card.state === 'claimed' &&
            card.claim?.runtime === scope.runtime && card.claim?.sessionId === scope.sessionId &&
            this.#flows.isMergeStep(kept.board!, card.id, target))
        },
        agentOf: (runtime) => {
          const info = this.#runtimes.get(runtime)?.info
          return info ? { name: info.presentation.name, version: info.version ?? null } : null
        },
        optionsOf: (runtime, sessionId) => {
          const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
          if (!record) return null
          try {
            return record.live?.options() ?? record.session.options ?? []
          } catch {
            /* an adapter with nothing to declare signs with the agent's name alone */
            return record.session.options ?? []
          }
        },
        teamOf: (runtime, sessionId) => {
          const seat = this.#evidence.seats.latestKeptOf(runtime, sessionId)
          if (!seat?.board || seat.closed) return null
          const board = this.#team.stateFor(seat.board)
          const card = board.intents.find((one) => one.claim?.runtime === runtime && one.claim.sessionId === sessionId)
          const run = card ? this.#flows.executionsFor(seat.board).find((one) => one.rounds.some((round) => round.cards.includes(card.id))) : null
          const rounds = run ? this.#flows.findingRun(run.id)?.rounds ?? [] : []
          const round = card ? rounds.find((one) => one.cards.includes(card.id)) : null
          const index = round ? rounds.indexOf(round) : -1
          const reviewNumber = round?.reviews && index >= 0
            ? rounds.slice(0, index).filter((one) => one.reviews).length + 1
            : null
          return { role: seat.role, team: board.name || null, round: reviewNumber }
        },
        record: (runtime, sessionId, item) => this.#recordPublication(runtime, sessionId, item),
        toolsOffered: () =>
          this.options.extensions?.list('tool', {}).some((tool) => tool.name === 'pr_create') ?? false,
        embargoOf: (runtime, sessionId) => this.#findings?.embargoOf(runtime, sessionId) ?? null,
        // Read lazily: the intake plane is made after this one, and nothing posts before both exist.
        posted: (reference) => this.#intake.deskPosted(reference),
      },
      options.forge ?? {},
    )
    this.gitSteering = new GitSteering(this.#state.directory, this.#gitGateway, {
      preferences: () => this.#state.state.preferences,
      projectOf: async cwd => await this.#boardRootOf(cwd) ?? cwd,
      scope: (runtime, sessionId) => this.#gitSteerScope(runtime, sessionId),
      available: scope => !!scope.owner && this.registry.get(runtimeId(scope.runtime), makeSessionId(scope.sessionId))?.live === scope.owner && !this.#unfinalizedFor(scope.runtime, scope.sessionId),
      ask: (scope, question, signal) => this.#askHeld(scope.runtime, scope.sessionId, question, this.options.heldWaitMs ?? 10 * 60_000, signal),
      admit: async (scope, tool) => {
        const result = await this.#ceilingGate.admit({ tool, needs: tool === 'pr_merge' ? 'merge' : 'publish', publishes: true,
          scope: { runtime: runtimeId(scope.runtime), sessionId: makeSessionId(scope.sessionId), ...(scope.turn ? { turnId: scope.turn as TurnId } : {}) } })
        if (!result.admitted) throw new Error(result.refusal)
        const allowed = await this.#forge.publicationAllowed({ runtime: scope.runtime, sessionId: scope.sessionId })
        if (this.#unfinalizedFor(scope.runtime, scope.sessionId)) throw new OpenUnavailableError()
        if (!allowed.ok) throw new Error(allowed.reason)
      },
      invoke: async (scope, name, args) => {
        if (this.#unfinalizedFor(scope.runtime, scope.sessionId)) throw new OpenUnavailableError()
        const tools = this.#requireExtensions()
        const plugin = tools.plugins().find(entry => entry.identity.id === 'git' && entry.identity.source.kind === 'builtin')
        const tool = tools.list('tool', {}).find(entry => entry.name === name && entry.owner === plugin?.instanceId && entry.namespace === String(plugin.instanceId))
        if (!tool) return { ok: false, error: `No tool named ${name} is registered.` }
        return tools.invokeTool(tool.id, args, { runtime: runtimeId(scope.runtime), sessionId: makeSessionId(scope.sessionId), workspaceRoot: scope.cwd, ...(scope.turn ? { turnId: scope.turn as TurnId } : {}) })
      },
      say: (scope, text, banner) => {
        if (!banner) this.#say(scope.runtime, scope.sessionId, text, 'git:steering')
        if (banner) this.#onEvent(runtimeId(scope.runtime), { type: 'notice', class: 'conversation', kind: 'git:outside', sessionId: makeSessionId(scope.sessionId), level: 'warning', message: text })
      },
    })
    this.#team = new Team(join(this.#state.directory, 'team'), {
      capture: this.#captureTeam,
      committedBoard: room => this.#goalStore.standing(room) ? this.#currentGoalBoard(room) : null,
      userActor: () => this.#harnessDeskAccount.userActor(),
      peers: () => this.#teamPeers(),
      rootOf: (cwd) => this.#boardRootOf(cwd),
      // Through `#liveFor`, not the record's handle: a member whose agent
      // restarted underneath it has no handle until something uses it, and
      // the room's post is such a use. This used to throw "not attached" for
      // exactly the conversations the user's own composer reopens without a
      // word, which made a room's members vanish on every catalogue refresh.
      send: async (runtime, id, text, allowed, from) => {
        // Acceptance can precede turn/started: keep the lifecycle held until
        // the agent answers, just as a direct send's pending mark does.
        await this.#holdDispatch({ runtime, sessionId: makeSessionId(id) }, () => this.#withRuntimeActivity(this.#runtime({ runtime }), () => dispatchAfter(
          allowed ?? (() => ({ ok: true })),
          () => this.#teamLive(runtime, id),
          async (live) => {
            this.#assertDispatchable({ runtime, sessionId: makeSessionId(id) })
            const input: readonly UserContent[] = from ? [deskContextContent(text)] : [{ type: 'text', text }]
            if (from) await this.#startTurn(runtime, id, from, () => live.send(input))
            else await live.send(input)
          },
        ), id))
      },
      steer: async (runtime, id, text, allowed, from) => {
        await this.#holdDispatch({ runtime, sessionId: makeSessionId(id) }, () => dispatchAfter(
          allowed ?? (() => ({ ok: true })),
          () => this.#teamLive(runtime, id),
          async (live) => {
            this.#assertDispatchable({ runtime, sessionId: makeSessionId(id) })
            const input: readonly UserContent[] = from ? [deskContextContent(text)] : [{ type: 'text', text }]
            // A Team message: another agent's words, never the person's.
            await live.steer(input, { relayed: true })
            if (from) this.#markRunningTurn(runtime, id, this.#messageCause(from))
          },
        ))
      },
      goalMembers: (goal) => {
        if (!this.#goalStore.standing(goal)) return null
        const document = this.#goalStore.read(goal)
        return {
          seats: goalMembers(document, this.#evidence.seats.all()),
          legacy: document.legacy?.nicknames,
          sentence: document.goal.sentence,
          runtimeNames: Object.fromEntries([...this.#runtimes.entries()].map(([id, runtime]) =>
            [id, runtime.info.presentation.name])),
        }
      },
      memberStatus: (seat) => {
        const record = this.registry.get(seat.session.runtime as RuntimeId, makeSessionId(seat.session.sessionId))
        if (!record) return { exists: true, turn: null, stopped: null }
        const running = [...record.running]
        if (running.length > 1) {
          throw new Error('This member has more than one running turn; wait after one finishes.')
        }
        return {
          exists: true,
          turn: running[0] ? String(running[0]) : null,
          stopped: record.detached ? 'the agent stopped' : null,
        }
      },
      canDispatch: (goal) => this.#goals.canDispatch(goal),
      // A trigger's Goal is unattended: its members accept each other's messages unless one says otherwise.
      unattendedInbound: (room) => {
        try {
          return this.#goalStore.read(room).goal.origin.kind === 'trigger'
        } catch {
          return false
        }
      },
      canMutateBoard: (goal) => {
        try {
          const document = this.#goalStore.read(goal)
          if (!document.restored && document.goal.state === 'open' && document.operation !== null && this.#goals.isStuck(goal)) {
            /* The Goal's own board is the one a person working in it touches,
               and a stuck operation refuses every change to it: this change is
               where the set-aside is tried again, behind whatever holds the
               Goal queue — never awaited here (review P2-1 on #940). */
            this.#retryStuckGoals()
            return { ok: false as const, readOnly: false, reason: 'This Goal’s last assignment or release could not be set aside, and it is being set aside again now. Try this again in a moment.' }
          }
          return !document.restored && document.goal.state === 'open' && document.operation === null
            ? { ok: true as const }
            : { ok: false as const, readOnly: Boolean(document.restored || document.goal.state !== 'open' || document.operation?.kind === 'wrap'), reason: 'This Goal is closing or wrapped. Start another Goal for new work.' }
        } catch {
          // A legacy room has no Goal document and retains the Team engine's
          // standalone behaviour until migration gives it one.
          return { ok: true as const }
        }
      },
      changed: (state) => this.#push({ method: 'team/changed', params: { state } }),
      notifyPerson: (notice) => this.#push({ method: 'person/notice', params: { notice } }),
      // Built inside the Goal's queue, from the Team's copy as it is when the save runs.
      startOf: async (cwd) => {
        const physical = canonicalPath(cwd)
        const [revision, upstream, checkoutMark, identity] = await Promise.all([
          revisionOf(physical), upstreamTipOf(physical), checkoutMarkOf(physical), shellCheckoutIdentity(physical),
        ])
        return revision ? { head: revision.head, branch: revision.branch, upstream, dirtyPaths: revision.dirtyPaths, checkoutMark,
          checkoutRoot: identity?.checkoutRoot ?? physical } : null
      },
      cwdOf: (runtime, sessionId) => this.#sessionCwd(runtime, sessionId),
      // A refused save is put back before the Goal's queue runs anything else.
      mutate: (snapshot, refused) => this.#goalSerial.run(async () => {
        try {
          const state = snapshot()
          // Carried, whole, by a Goal-plane write that landed: nothing is left to save.
          if (state !== null) await this.#saveTeamProjection(state)
          /* A board write landed (this one, or the one that carried it), so
             whatever refused setting aside a stuck assignment or release may
             be gone: try it again, behind this task in the Goal queue. */
          this.#retryStuckGoals()
        } catch (error) {
          refused?.(error instanceof Error ? error : new Error(String(error)))
          throw error
        }
      }),
      removed: (room) => this.#push({ method: 'team/removed', params: { room } }),
      /* Membership moved, so whatever this host was counting about reaching
         that conversation no longer applies. See `TeamPort.membershipChanged`
         and `#teamRefusals`. */
      membershipChanged: (runtime, sessionId) => {
        this.#membershipChanged(runtime, sessionId)
      },
      audit: (entry) => this.#audit.append({ at: Date.now(), ...entry }),
      log: (message, details) => this.#logger.warn(message, details ?? {}),
      settled: (room, intent) => this.#evidence.settled(room, intent),
    })
    /**
     * Structured review, host-scoped: the caller's Seat resolves the Goal it
     * is on (the Seat book, never a caller-supplied id), and `Flows` resolves
     * the round/candidates from there. `this.#flows` is read lazily inside
     * these closures — they are only ever called well after the constructor
     * returns, once a Flows instance exists to read.
     */
    const review = new FlowReview({
      bindingFor: async (intent, scope) => {
        if (!scope.runtime || !scope.sessionId) return null
        const seat = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
        if (!seat || seat.closed || !seat.board) return null
        const bound = await this.#flows.reviewBindingFor(seat.board, intent, { runtime: scope.runtime, sessionId: scope.sessionId })
        if (!bound) return null
        return {
          goal: seat.board, seat: bound.seat as SeatId, answers: bound.answers, round: bound.round,
          subjects: bound.subjects, unsettled: bound.unsettled,
          ...(bound.refusal ? { refusal: bound.refusal } : {}),
        }
      },
      personBindingFor: async (run, card) => {
        const bound = await this.#flows.personReviewBinding(run, card)
        return bound ? { ...bound, seat: bound.seat as SeatId } : null
      },
      currentTarget: async (goal, target) => {
        try {
          const state = this.#goalState(goal)
          const root = await projectOf(state.cwd ?? state.root, state.root)
          const current = await this.#frontDoorContext.pullRequest(root, target.number)
          const observed = current && current.bound !== false ? observedReviewTarget({ repository: current.repository, number: target.number, head: current.head, baseRef: current.baseRef, baseTip: current.base }) : null
          if (!observed) return reviewTargetDiagnostic(target, undefined, 'pull request read')
          if (current?.state === 'open' && observed.repository === target.repository && observed.head === target.head && observed.baseRef === target.baseRef && observed.baseTip === target.baseTip) return true
          return `${current?.state !== 'open' ? `Pull request is ${current?.state ?? 'unavailable'}. ` : ''}${reviewTargetDiagnostic(target, observed)}`
        } catch { return reviewTargetDiagnostic(target, undefined, 'pull request read') }
      },
      facts: async (goal) => {
        const state = this.#goalState(goal)
        return this.#evidence.factsForGoal(goal, await projectOf(state.cwd ?? state.root, state.root))
      },
      append: async (goal, record) => {
        const state = this.#goalState(goal)
        const outcome = await this.#evidence.appendReview(await projectOf(state.cwd ?? state.root, state.root), record, () => {
          // Person decisions have no runtime Seat but still need their exact live card and round at admission.
          if (record.seat === null) {
            if (!record.card || record.round == null || record.fact.kind !== 'review' || record.fact.by !== PERSON_REVIEWER_ID ||
                !this.#flows.personReviewAdmitted(goal, record.card.id, record.round)) throw new Error('This person review is no longer open. Nothing was recorded.')
            return
          }
          const seat = this.#evidence.seats.byId(record.seat ?? '')
          const binding = seat && record.card ? this.#flows.findingBinding(goal, record.card.id, seat.session) : null
          if (!binding?.held || binding.seat !== record.seat) throw new Error('You do not hold this card, so no review can be recorded against it.')
        })
        if (outcome.outcome === 'added') this.#push({ method: 'finding/changed', params: { goal, revision: Date.now() } })
        return outcome
      },
      now: () => Date.now(),
    })
    this.#flows = new Flows(join(this.#state.directory, 'flows'), this.#team, {
      mergePersonAttempt: async (goal, revision, expectedBranch, prepare) => {
        const state = this.#goalState(goal)
        const root = await this.#confineGitRoot(state.cwd ?? state.root)
        return mergeVerified(root, revision, expectedBranch, prepare)
      },
      verifyPersonMerge: async (goal, revision, expectedBranch) => {
        const state = this.#goalState(goal)
        return verifyMerge(state.cwd ?? state.root, revision, expectedBranch)
      },
      /* Opened with the seat's picks, then *read back*: a runtime drops a
         pick it declines rather than failing, so a seat that believes it is
         running at an effort it is not is a seat with an unchecked claim on
         it. Whatever it is really running is what the record and the room
         say it is — a flow says it in the label, and carries on. */
      openLegacySeat: async (input) => {
        // A live Team room may have queued its initial projection just before
        // a legacy Flow starts. Promote behind that same writer, otherwise
        // both paths observe no Goal and race to create revision zero.
        await this.#goalSerial.run(() => this.#ensureGoalFromTeam(input.goal))
        return this.#goals.openLegacySeat(input)
      },
      releaseGoalSeat: (goal, seat) => this.#goals.release(goal, seat),
      order: (runtime, sessionId, text) => this.#orderSeat(runtime, sessionId, text),
      reseat: async (runtime, sessionId, seat) => {
        const live = await this.#teamLive(runtime as RuntimeId, sessionId)
        await this.#applySeatPicks(live, seat)
        return this.#labelOf(seat.runtime, live.options())
      },
      turnFailure: (runtime, sessionId) => {
        const record = this.registry.get(runtime as RuntimeId, makeSessionId(sessionId))
        const last = record?.session.turns[record.session.turns.length - 1]
        return last?.status === 'failed' ? (last.error?.message ?? 'the turn failed') : null
      },
      retire: (runtime, sessionId) => this.#retireSeat(runtime, sessionId),
      confine: (folder) => this.#confineRoom(folder),
      canMutateBoard: (goal) => {
        try {
          const document = this.#goalStore.read(goal)
          return !document.restored && document.goal.state === 'open' && document.operation === null
            ? { ok: true as const }
            : { ok: false as const, reason: 'This Goal is closing or wrapped. Start another Goal for new work.' }
        } catch {
          return { ok: true as const }
        }
      },
      run: (command, where) => this.#evidence.flowCheck(command, where, runCheck),
      changed: (room, runs) => this.#push({ method: 'flow/changed', params: { room, runs } }),
      log: (message, details) => this.#logger.warn(message, details ?? {}),
      recovery: {
        goal: (room) => {
          const exists = this.#goalStore.standing(room) !== undefined
          return { exists, writable: exists && this.#goals.canDispatch(room).ok, ...(exists ? { root: this.#goalStore.read(room).goal.root } : {}) }
        },
        seats: (room) => this.#evidence.seats.all().filter((seat) => seat.board === room),
      },
    }, new FlowCatalog({
      userRoot: join(this.#state.directory, 'flows'),
      builtinRoot: options.builtinFlows ?? builtinFlowRoot(),
      confine: (root) => this.#confineRoom(root),
    }), new FlowExecutions(new ExecutionFiles(join(this.#state.directory, 'flows-v2')), this.#team, {
      reviewTarget: async (goal, card, number, checkout) => {
        if (number) {
          try {
            const state = this.#goalState(goal)
            const root = await projectOf(state.cwd ?? state.root, state.root)
            const current = await this.#frontDoorContext.pullRequest(root, number)
            if (!current) return { why: `Pull request #${number} could not be read.` }
            if (!current.state || !current.url) return { why: `Pull request #${number} could not be read.` }
            await this.#evidence.observeReviewPullRequest(root, goal, card.id, { number, head: current.head, state: current.state, url: current.url }, checkout)
            if (current.state !== 'open') return { why: `Pull request #${number} is ${current.state}, so no open review candidate is available.` }
            return current.bound === false ? { at: current.head, number } : { at: current.head, number, reviewTarget: { repository: current.repository, number, head: current.head, baseRef: current.baseRef, baseTip: current.base } }
          } catch { return { why: `Pull request #${number} could not be read.` } }
        }
        const resolved = await this.#evidence.reviewTarget(goal, card, number, checkout)
        if ('why' in resolved) return resolved
        try {
          const state = this.#goalState(goal)
          const root = await projectOf(state.cwd ?? state.root, state.root)
          const current = await this.#frontDoorContext.pullRequest(root, resolved.number)
          if (!current || current.bound === false || current.head !== resolved.at) return resolved
          return { ...resolved, reviewTarget: { repository: current.repository, number: resolved.number, head: current.head, baseRef: current.baseRef, baseTip: current.base } }
        } catch { return resolved }
      },
      branchHeadOf: (cwd, branch) => tipOf(cwd, branch),
      hasReviewCommit: async (cwd, sha) => {
        try { await this.#frontDoorContext.git(cwd, ['cat-file', '-e', `${sha}^{commit}`]); return true } catch { return false }
      },
      fetchBase: async (root, base, run) => {
        await this.#confineRoom(root)
        return fetchFlowBase(root, base, run)
      },
      dropBase: async (root, run) => {
        await this.#confineRoom(root)
        await dropFlowBase(root, run)
      },
      providerOf: (runtime, cwd) => this.#providerOf(runtime, cwd),
      presentationOf: (runtime) => this.#runtimes.get(runtime)?.info.presentation.name ?? null,
      // `info.provider` is `undefined` only for a runtime with no provider
      // reader configured at all (see `AcpRuntime`'s three-valued field);
      // `null` still means "has one, could not rule an override out."
      canReadProvider: (runtime) => this.#runtimes.get(runtime)?.info.provider !== undefined,
      openSeat: async (input) => {
        const record = await this.#goals.seat(input)
        // A trigger Goal's Seat starts its meter here — once durable, never awaited inside the run's queue.
        this.#intake.seated(record, this.#delegationUncertainRuntimes.has(record.session.runtime) ? 'unknown' : 'none')
        return record
      },
      release: (goal, seat) => this.#goals.release(goal, seat as SeatId),
      canDispatch: (goal) => this.#goals.canDispatch(goal),
      createGoal: async (input) => {
        const { at, expectedFolder, ...goal } = input
        return (await this.#goals.create(goal, { at, expectedFolder })).goal
      },
      // A front-door run's empty Goal, reserved in the Goal queue against the revision its preview saw.
      reserveGoal: async (input) => { await this.#goals.reserveEmptyFlowGoal(input) },
      reserveContinuation: (input) => this.#goals.reserveFlowContinuation(input),
      // Let go of again by the run that holds it, when that run ended before its first round.
      releaseGoal: (input) => this.#goals.releaseFlowReservation(input),
      // A Goal this run made, or an existing one reserved for it: how an interrupted start is found rather than repeated.
      goalsOf: (run) => this.#goalStore.forRun(run),
      seatOf: (id) => this.#evidence.seats.byId(id as SeatId),
      seatsOn: (goal) => this.#evidence.seats.all().filter((seat) => seat.board === goal && seat.closed === null && !seat.restored),
      digestOf: async (goal, agent) => (await this.#agents.read(agent, this.#goalStore.read(goal).goal.root).catch(() => null))?.digest ?? null,
      goalSentence: (goal) => { try { return this.#goalStore.read(goal).goal.sentence } catch { return null } },
      order: (seat, text) => this.#orderSeat(seat.session.runtime, seat.session.sessionId, text),
      busy: (seat) => {
        const record = this.registry.get(seat.session.runtime as RuntimeId, makeSessionId(seat.session.sessionId))
        return record ? this.#queueBusy(record) : false
      },
      settleApprovals: async (seat, reason) => {
        const runtime = runtimeId(seat.session.runtime), id = makeSessionId(seat.session.sessionId)
        const record = this.registry.get(runtime, id)
        if (!record) return
        for (const approval of [...record.approvals.values()]) {
          // Revoke before asking the runtime: a delayed reply must neither
          // leave Allow usable nor hold up interruption of this or later Seats.
          this.#onEvent(runtime, {
            type: 'approval/resolved', sessionId: id, approvalId: approval.id,
            resolution: { outcome: 'abandoned', reason },
          })
          this.#abandonedApprovals.add(`${runtime}\u0000${id}\u0000${approval.id}`)
          if (this.#abandonedApprovals.size > 2000) this.#abandonedApprovals.delete(this.#abandonedApprovals.values().next().value!)
          const held = this.#heldAnswers.get(approvalKey(runtime, id, approval.id))
          if (held) {
            held.answer('refused')
          } else {
            void Promise.resolve().then(() => record.live?.respondToApproval(approval.id, { type: 'cancel' })).catch(() => {})
          }
        }
      },
      // A trigger's run interrupts each Seat it lets go, closed or not: no turn it started outlives it.
      interrupt: async (seat) => {
        this.options.computer?.engine.stop(JSON.stringify([String(seat.session.runtime), String(seat.session.sessionId)]))
        const record = this.registry.get(seat.session.runtime as RuntimeId, makeSessionId(seat.session.sessionId))
        if (record?.live && this.#queueBusy(record) &&
            this.#runtime({ runtime: seat.session.runtime }).info.capabilities.interrupt) await record.live.interrupt()
      },
      laneOf: (seat) => this.#lanes.forSeat(seat.id),
      holdLeadSeat: async (seat, level) => (await this.#holdSeat(seat.session.runtime, seat.session.sessionId, level)).ceiling.hold === 'held',
      reseat: async (seat) => {
        const live = await this.#teamLive(seat.session.runtime as RuntimeId, seat.session.sessionId)
        await this.#applySeatPicks(live, seat.seat)
        return this.#labelOf(seat.seat.runtime, live.options())
      },
      replaceSeat: (seat, target) => this.#replaceSeat(seat, target),
      // Carry-on's incidents are read from disk lazily: a restart's own resume waits for them, never for its queue.
      carryOnHolds: async (runtime, sessionId) => {
        if (this.#carryOnDeciding.has(carryOnKey(runtime, sessionId))) return true
        await this.#carryOn.loaded()
        return this.#carryOn.live(runtime, sessionId)
      },
      // Tells windows only: a run's own journal moved, not the Goal's board,
      // and a view read here could predate the board's own pending write.
      // Each run goes out whole, so a run status on screen never waits to be asked.
      changed: (goal, runs) => {
        for (const execution of runs) this.#push({ method: 'flow/execution-changed', params: { execution } })
        void this.#goals.refresh(goal, { install: false }).catch(() => {})
      },
      publicationChanged: (goal) => this.#push({ method: 'finding/changed', params: { goal, revision: Date.now() } }),
      log: (message, details) => this.#logger.warn(message, details ?? {}),
      headOf: async (cwd) => {
        const revision = await revisionOf(cwd)
        return revision
          ? { at: revision.head, branch: revision.branch, dirty: revision.dirty, dirtyFiles: revision.dirtyFiles, dirtyPaths: revision.dirtyPaths }
          : { at: null, dirty: false, dirtyFiles: null, dirtyPaths: null }
      },
      // The host commits a card's own work for its Seat, git hardened (`commit_work`, #1074).
      // The agent's native credit always; the desk's own line as Settings › Extensions › Git sets it.
      commitWork: (cwd, before, message, seat) => commitCardWork(
        cwd, before, message, this.#runtimes.get(seat.session.runtime)?.info.presentation.coAuthor ?? null, this.#commitCoAuthor(),
      ),
      runCheck: (command, where, card) => this.#evidence.runFlowCheck(command, where, card),
      assertCheckCleanup: (goal, card) => this.#evidence.assertFlowCheckCleanup(goal, card),
      // A fresh detached checkout for one `run_check`, git hardened, removed after (#1082).
      checkoutAt: async (cwd, at, options) => {
        const stateDir = this.#state.directory
        const path = await createDetached(cwd, { name: `${options?.retained ? 'flow-check' : 'check'}-${at.slice(0, 12)}`, at, stateDir, signal: options?.signal })
        return { cwd: path, remove: async () => { await removeWorktree(path, { force: true, stateDir }) } }
      },
    }, {
      /**
       * What every evidence guard reads: this Goal's own facts in append
       * order, each judged against git now, never the board's folded display
       * projection. The engine builds the subjects and judges them itself.
       */
      lead: this.#leadBudgets,
      facts: async (goal) => {
        const state = this.#goalState(goal)
        return this.#evidence.factsForGoal(goal, await projectOf(state.cwd ?? state.root, state.root))
      },
      /* A trigger's run: compiled from the same frozen closure its arm
         consented to, attached only to the Goal its firing made, and gated
         on every dispatch by its budget. Read lazily: the intake plane is
         made after this engine, and no trigger run starts before both exist. */
      triggered: {
        freeze: (root, definition) => this.#intake.freeze(root, definition),
        originOf: (goal) => {
          try {
            return this.#goalStore.read(goal).goal.origin
          } catch {
            return null
          }
        },
        gate: async (run) => this.#intake.gate(run),
      },
    }), review)
    this.#team.attachFlows(this.#flows)
    /*
     * Lock order. Five queues order the desk's writes; a holder may only ask
     * for a queue to its right, and never waits on one to its left:
     *
     *   publication  →  run  →  Team  →  Goal  →  project
     *
     * - publication (`Publications`, one desk-wide queue of forge operations):
     *   takes a run queue for each journal transition and the project queue
     *   for a ledger read or a post event, holding neither across a remote call.
     * - run (`FlowExecutions`' `SerialRun`, one per flow run): may seat or
     *   release a Seat and create a Goal (the Goal queue), write the board
     *   (Team), and run a finding command, gate, packet or publication decision
     *   (the project queue). Never the publication queue: a closed round's
     *   batch is decided in the run queue but sent from its own.
     * - Team (the board's write chain): a board save runs in the Goal queue.
     * - Goal (the host's `#goalSerial`): may read the ledger and append a
     *   carry (the project queue). Everything it reads of a run — its state,
     *   its overrides, what posting left unsettled — is a snapshot that takes
     *   no queue (`Publications.gaps`, `status`); a wrap waits for posting to
     *   settle (`settledFor`) before it takes this queue, never inside it.
     * - project (`FindingsPlane`'s queue, one per canonical project): the
     *   evidence store only. It asks for nothing.
     *
     * Intake adds two queues to the far left and two leaves beside project:
     *
     *   intake source  →  admission  →  publication  →  …
     *
     * - intake source (`IntakeMonitor`, one per project and source): reads the
     *   forge or the clock, offers each fact to admission, then commits its
     *   cursor. Nothing to its right ever waits on it; an arm's first
     *   observation takes it before, never inside, the consent queue.
     * - admission (`Admission`, one per desk): `intake.json`, the one journal
     *   of firings, Goal groups and round intents. Inside it an offer reads
     *   the arm again (consent, a leaf that takes no queue), claims an open
     *   Goal under the Goal queue (`GoalPlane.intakeClaim`, the lifecycle
     *   barrier a wrap also takes), journals, then applies each effect: a
     *   Goal (Goal), a fact (project), a held round (run → Team → Goal) and
     *   the release (run). A wrap takes the Goal queue for its barrier and
     *   never waits on admission: it refuses while a firing is landing.
     * - intake consent (`TriggerConsent`, one per desk): `triggers-machine.json`
     *   and its sealed key only. It asks for nothing; an arm observes the
     *   source before it takes this queue and re-reads what it binds inside it.
     * - intake cursors (`SourceCursors`, one per desk): `triggers-cursors.json`
     *   only, re-read inside its own queue on every commit. It asks for nothing.
     * - intake preferences and attention (`IntakePlane`, one each per desk):
     *   `triggers-preferences.json` and `triggers-attention.json`, leaves that
     *   ask for nothing. Waits are named from snapshots (the journal, runs,
     *   the board, approvals, postings) read outside every queue, then written
     *   through the outbox's own; a budget's meter, stop and settlement take
     *   admission's queue and are never awaited inside a run, Team or Goal
     *   queue — a Seat's opening, a turn and a wrap only queue them.
     * - a trigger's run posts each closed round as one review through the
     *   publication queue, exactly as phase 7 posts a finding: journaled in
     *   the run's queue, sent from the publication queue holding none.
     *
     * Phase 12's queues are leaves beside project, each taken only by the
     * Goal queue or by nothing at all, and each asking for nothing:
     *
     *   Goal  →  memory archive  (`CitationArchive`'s write chain)
     *   Goal  →  attachment receipts / trust  (`AttachmentReceipts`,
     *            `AttachmentTrust`'s write chains)
     *
     * A citation (`GoalPlane.cite`, and the pre-wrap capture) retains its
     * bytes in the archive while holding the Goal queue; the archive's
     * reference callback is a no-op, so it never waits on a Goal. A Seat's
     * attachments are prepared and recorded inside its seating, which may
     * already hold run → Goal. Neither reaches publication, a run, Team or the
     * findings ledger, and the MCP gateway's admission reads the blind-round
     * embargo as a snapshot (`embargoOf`), taking no queue.
     *
     * Configuration writes take one more leaf: the tree queue (`TreeQueue`,
     * one per canonical project or the desk's own folder), shared by flow
     * updates and authoring saves. A save holds it across its journal and
     * its confined writes and asks for nothing else; nothing that holds a
     * run, Team, Goal or Intake queue ever waits on it.
     *
     * A run seating a card holds run → Goal; a wrap preview holds Goal and
     * reads runs only as snapshots: no cycle. `findings-publication.test.ts`
     * and `goal-wrap.test.ts` hold both sides at once.
     */
    /* Read lazily, like the review wiring above: nothing here runs until a
       Seat calls a finding tool or a person carries findings, well after the
       constructor has made every plane it names. */
    this.#findings = new FindingsPlane({
      store: this.#evidence.store,
      seats: this.#evidence.seats,
      flows: {
        binding: (goal, card, caller) => this.#flows.findingBinding(goal, card, caller),
        candidate: (id, card, scope) => this.#flows.heldCandidate(id, card, scope),
        journal: (run, step) => this.#flows.withFindingJournal(run, step),
        pending: () => this.#flows.pendingFindings(),
        run: (run) => this.#flows.findingRun(run),
        subjects: (goal, round) => this.#flows.subjectsOf(goal, round),
        recordClose: (run, round, next) => this.#flows.recordRoundClose(run, round, next),
        blindRounds: (goal) => this.#flows.blindRounds(goal),
        embargoedRounds: (goal) => this.#flows.embargoedRounds(goal),
        facts: async (goal) => {
          const state = this.#goalState(goal)
          return this.#evidence.factsForGoal(goal, await projectOf(state.cwd ?? state.root, state.root))
        },
        seriesOfGoal: (goal) => this.#flows.seriesOfGoal(goal),
        overridesOfGoal: (goal) => this.#flows.overridesOfGoal(goal),
        authorizeExtraRound: (run, round, reason, count) => this.#flows.authorizeExtraRound(run, round, reason, count),
        recordExceptionDecision: (run, findings, admit) => this.#flows.recordExceptionDecision(run, findings, admit),
        recordOverride: (run, override) => this.#flows.recordOverride(run, override),
        stopRun: (run, reason) => this.#flows.stopRun(run, reason),
        recordDecisionStamp: (run, stamp, key) => this.#flows.recordDecisionStamp(run, stamp, key),
        decide: (run, step) => this.#flows.withDecision(run, step),
      },
      goals: { carry: (input, prepare) => this.#goals.carryFindings(input, prepare) },
      goalClosed: (goal) => findingDecisionRefusal(this.#goalStore, goal),
      projectOf: async (goal) => {
        const state = this.#goalState(goal)
        return projectOf(state.cwd ?? state.root, state.root)
      },
      headOf: async (cwd) => {
        const revision = await revisionOf(cwd)
        return revision ? { at: revision.head, dirty: revision.dirty } : { at: null, dirty: false }
      },
      now: () => Date.now(),
      changed: (goal) => {
        this.#evidence.announce(goal)
        this.#push({ method: 'finding/changed', params: { goal, revision: Date.now() } })
      },
      log: (message, details) => this.#logger.warn(message, details ?? {}),
    })
    this.#team.attachFindings(this.#findings)
    this.#publications = new Publications({
      localOnly: run => this.#flows.isLeadManaged(run),
      journal: (run, step) => this.#flows.withPublicationJournal(run, step),
      runs: () => this.#flows.publicationRuns(),
      run: (run) => {
        const snapshot = this.#flows.findingRun(run)
        return snapshot ? { goal: snapshot.goal, rounds: snapshot.rounds, pendingFindings: snapshot.pendingFindings } : null
      },
      entry: (key) => this.#flows.publicationEntry(key),
      snapshot: (run) => this.#flows.publicationOf(run),
      roundClosed: (run, round) => this.#flows.roundClosed(run, round),
      goal: (goal) => {
        try {
          const document = this.#goalStore.read(goal)
          return { open: document.goal.state === 'open', preference: document.goal.findingPublication }
        } catch {
          return null
        }
      },
      projectOf: async (goal) => {
        const state = this.#goalState(goal)
        return projectOf(state.cwd ?? state.root, state.root)
      },
      facts: async (goal) => {
        const state = this.#goalState(goal)
        return this.#evidence.factsForGoal(goal, await projectOf(state.cwd ?? state.root, state.root))
      },
      ledger: (project) => this.#findings.ledgerOf(project),
      seat: (id) => this.#evidence.seats.byId(id),
      template: () => this.#reviewSignature(),
      teamOf: (board) => { try { return this.#team.stateFor(board).name || null } catch { return null } },
      reviewRoundOf: (seat, round) => {
        if (!seat.board || round === null) return null
        const run = this.#flows.executionsFor(seat.board).find((one) => one.operations.some((op) => op.kind === 'seat' && op.seat === seat.id))
        const rounds = run ? this.#flows.findingRun(run.id)?.rounds ?? [] : []
        const index = rounds.findIndex((one) => one.n === round && one.reviews)
        return index < 0 ? null : rounds.slice(0, index).filter((one) => one.reviews).length + 1
      },
      appendPost: (input) => this.#findings.appendPost(input),
      forge: options.findingForge ?? new GhFindingForge(),
      // A trigger's run posts each closed round as one review; every other run, comment by comment.
      summary: (run) => this.#flows.executionOf(run)?.intake !== undefined,
      // Posting is dispatch too: a paused machine, or a cap below what is committed, sends nothing new for a trigger's Goal.
      beforeDispatch: (goal) => this.#intake.beforeDispatch(goal),
      now: () => Date.now(),
      log: (message, details) => this.#logger.warn(message, details ?? {}),
    })
    this.#findings.attachPublisher(this.#publications)
    this.#flows.onRunStopped((run) => this.#publications.cancel(run, 'The run was stopped before this was posted, so it stays on the desk.'))
    // Every round close of a run with findings bookkeeping is processed by the ledger's writer before the run goes on.
    this.#flows.onRoundClosed((run, round) => this.#findings.roundClosed(run, round))
    this.#flows.attachFindingsGate((run) => this.#findings.gate(run))
    this.#flows.attachReviewPackets((run, round, role, subjects) => this.#findings.packetFor(run, round, role, subjects))
    /* An unattended Seat's question — by trigger origin or frozen run choice — waits
       as long as this machine says (five minutes unless a person chose
       otherwise, or until they are back). Then its run stops for a person
       with the reason, and its turn is interrupted once — what it already
       said is kept. It is never answered on anyone's behalf; a person who
       answers it later is heard (`#answerStoppedQuestion`). A run a person
       started unattended waits the same way; an attended run has no such
       wait: its Seat's question waits for them. */
    this.#questions = new QuestionDeadline({
      // This machine's wait (Settings › Permissions), read as each question is asked.
      waitMs: () => questionWaitMs(questionWaitOf(this.#state.state.preferences)),
      setTimer: options.questionTimers?.setTimer ?? ((fire, ms) => { const timer = setTimeout(fire, ms); timer.unref?.(); return timer }),
      clearTimer: options.questionTimers?.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)),
      interrupt: async (key) => {
        const [runtime, sessionId] = splitQuestionKey(key)
        this.options.computer?.engine.stop(JSON.stringify([runtime, sessionId]))
        await this.registry.get(runtimeId(runtime), makeSessionId(sessionId))?.live?.interrupt()
      },
      stop: async (key, reason) => {
        const [runtime, sessionId] = splitQuestionKey(key)
        await this.#flows.stopForQuestion(runtime, sessionId, reason)
      },
    })
    const previewCheckout = async (root: string, lane: boolean): Promise<string> => lane
      ? await managedWorktreePath(root, this.#state.directory, 'lane-preview').catch(() => root)
      : root
    this.#flowPreviews = new FlowPreviews({
      confine: (root) => this.#confineRoom(root),
      // `root` here is already a confined, real project path — the same one
      // that becomes the started Goal's own — so this reads that project's
      // roster directly, without `agent/seat/dry`'s extra "or its repository
      // top" step for an optional, possibly-a-subfolder `project` param.
      agents: (root) => this.#agents.list(root),
      // `this.#context` is assigned once the whole constructor has run; every
      // wire call this preview port answers happens long after that.
      previewAgent: (entry, seats, grant, options) => previewAgent(this.#context, entry, seats, grant, options),
      preflightAttachments: async (root, entry, seat, ceiling) => this.#context.attachments!.preflight({
        project: root,
        incarnation: await incarnationOf(root),
        agent: entry.id,
        origin: entry.origin,
        agentDigest: entry.digest!,
        runtime: seat.runtime,
        build: this.#runtimes.get(runtimeId(seat.runtime))?.info.version ?? '',
        ceiling,
      }),
      seatDefaultLabel: async (seat, cwd) => {
        if (seat.model) return null
        const runtime = this.#runtimes.get(runtimeId(seat.runtime))
        if (!runtime?.defaultSessionOptions) return null
        await this.#context.runtimes.prepareIntent(runtime)
        return seatDefaultLabel(runtime, seat, cwd, this.options.seatReadDeadlineMs)
      },
      seatOptionsProblem: async (seat, cwd) => {
        // Independence can leave a later, untried candidate in the preview.
        // A bare Seat asks for no controls, so do not resolve its runtime just
        // to reach seatOptionsProblem's no-options return.
        if (!seat.effort && seat.thinking === undefined) return null
        const runtime = this.#runtimes.get(runtimeId(seat.runtime))
        if (!runtime) return { text: `${seat.runtime} is not available, so this Seat's options cannot be checked.`, availability: true }
        await this.#context.runtimes.prepareIntent(runtime)
        return seatOptionsProblem(runtime, seat, cwd, this.options.seatReadDeadlineMs)
      },
      providerOf: (runtime, cwd) => this.#providerOf(runtime, cwd),
      checkoutPath: previewCheckout,
      seatProjectProblem: (root, cwd, isolate) => this.#teamSeatProjectProblem(root, cwd, isolate),
      pluginToolsProblem: async (runtimeName, root, lane) => {
        const runtime = this.#runtimes.get(runtimeId(runtimeName))
        if (!runtime || !runtime.info.capabilities.pluginTools) return null
        const cwd = await previewCheckout(root, lane)
        if (await (runtime.pluginToolsAvailableAt?.(cwd) ?? Promise.resolve(true))) return null
        const problem = await runtime.pluginToolsProblemAt?.(cwd)
        if (problem) return problem
        return runtime.info.presentation.pluginToolsUnavailable ?? `${runtime.info.presentation.name} cannot use HarnessDesk's tools in this checkout, so it cannot claim a card`
      },
      perToolMcpApproval: (runtimeName) => this.#runtimes.get(runtimeId(runtimeName))?.info.capabilities.perToolMcpApproval === true,
      previewCheck: (run, card) => this.#flows.previewCheck(run, card),
      storedRun: async (run) => this.#flows.storedRun(run),
      continuation: async (run, root) => {
        const earlier = this.#flows.executionOf(run)
        if (!earlier?.goal) throw new Error('The earlier Run is no longer recorded. Start a new Team.')
        if (this.#flows.executionsFor(earlier.goal).some(next => next.continues === run)) throw new Error('A newer Run continues this one. Start work on that Run instead.')
        const board = this.#team.stateFor(earlier.goal)
        if (!sameCanonicalPath(board.root, root)) throw new Error('This Team belongs to another project.')
        const dispatch = this.#goals.canDispatch(earlier.goal)
        if (!dispatch.ok) throw new Error(dispatch.reason)
        return { team: earlier.goal, cwd: board.cwd ?? board.root }
      },
      // A front-door token's target, read again from git and the forge at Start: never the facts the preview saw.
      resolveTarget: async (context) => {
        await this.#confineRoom(context.root)
        return factsKey(await resolveContext(this.#frontDoorContext, context))
      },
      projectChecks: async (root) => (await this.#evidence.projectChecks(root)).checks.map((check) => check.run),
      now: () => Date.now(),
    })
    // The catalogue a trigger's closure resolves its flow through: the same layers and rules as a person's.
    const intakeCatalog = new FlowCatalog({
      userRoot: join(this.#state.directory, 'flows'),
      builtinRoot: options.builtinFlows ?? builtinFlowRoot(),
      confine: (root) => this.#confineRoom(root),
    })
    this.#flowUpdates = new FlowUpdates({
      stateDir: join(this.#state.directory, 'flow-updates'),
      catalogue: new FlowCatalog({
        userRoot: join(this.#state.directory, 'flows'),
        builtinRoot: options.builtinFlows ?? builtinFlowRoot(),
        confine: (root) => this.#confineRoom(root),
      }),
      queue: this.#configQueue,
    })
    // The same `gh` the evidence plane reads pull requests with, so a rig's fake forge answers both.
    const gh = options.evidence?.gh ?? ghInCheckout
    this.#frontDoorContext = hostContextPort((args, cwd) => gh(args, cwd), root => this.#gitGateway.pins.pinned(root), root => this.#gitGateway.proposedRepository(root))
    /* This person's Agents and flows are `agents/` and `flows/` in the state
       folder — the same roots the roster and the catalogue above read — so a
       save lands exactly where the next listing looks. */
    this.#authoring = new AuthoringPlane({
      home: this.#state.directory,
      journal: join(this.#state.directory, 'authoring'),
      builtinAgents: options.builtinAgents ?? builtinAgentRoot(),
      builtinFlows: options.builtinFlows ?? builtinFlowRoot(),
      confine: (root) => this.#confineRoom(root),
      agents: (root) => this.#agents.list(root),
      queue: this.#configQueue,
      // A save is told to every window directly; nothing waits for a file watch to notice it.
      changed: (change) => {
        if (change.agents) this.#push({ method: 'agent/changed', params: { project: change.scope === 'project' ? change.root : null } })
      },
    })
    const goalPort = {
      seats: {
        all: () => this.#evidence.seats.all(),
        byId: (id: SeatId) => this.#evidence.seats.byId(id),
      },
      confine: async (input, expectedFolder) => {
        const cwd = input.cwd ?? input.root
        if (expectedFolder) await readWorkspaceFolder(input.root, expectedFolder)
        await this.#confineRoom(cwd)
        const root = await this.#boardRootOf(cwd)
        if (!root) throw new Error(`${cwd} is outside every project opened here.`)
        // A Team can wait behind another Goal after its initial admission.
        if (expectedFolder) await readWorkspaceFolder(input.root, expectedFolder)
        return { root, cwd }
      },
      known: async (runtime: string, session: string) => {
        this.#assertChoosable({ runtime: runtimeId(runtime), sessionId: makeSessionId(session) })
        const agent = this.#runtimes.get(runtime)
        if (!agent) return null
        const id = makeSessionId(session)
        const record = this.registry.get(runtime as RuntimeId, id)
        const held = record?.live ? record.session : await this.#hostRead(agent, id).catch(() => null)
        if (!held) return null
        this.#assertChoosable({ runtime: runtimeId(runtime), sessionId: id })
        const project = await this.#boardRootOf(held.cwd)
        return project ? { project, busy: isBusy(held) } : null
      },
      sessionCwd: (session) => this.#sessionCwd(session.runtime, session.sessionId),
      claimable: (goal: string, card: number, session) => this.#goalClaimable(goal, card, session.runtime, session.sessionId),
      overlap: (goal: string, card: number, session) => this.#team.refuseOverlap(goal, this.#goalIntents(goal), card, session.runtime, session.sessionId),
      // A truly plain conversation (never kept as any Agent's Seat) has
      // nothing to adopt falsely — `opening` below hands it `agent: null`
      // either way, so it is not "loose" in the sense this check exists for.
      // Only a session that already claims an Agent identity, yet whose
      // *this-process* attachment loading was never recorded for it (a fresh
      // registry record after a restart, never reconnected through
      // `seatAgent`), is refused: its native load set is opaque and could
      // silently stand in for what that Agent's declarations would approve.
      attachmentsObserved: async (session): Promise<boolean> => {
        const previous = this.#evidence.seats.latestKeptOf(session.runtime, session.sessionId)
        if (!previous || previous.agent === null) return true
        return this.registry.attachmentSeatOf(session.runtime as RuntimeId, makeSessionId(session.sessionId)) !== null
      },
      opening: async (goal: string, session, id: SeatId): Promise<SeatOpening> => {
        this.#assertChoosable({ runtime: runtimeId(session.runtime), sessionId: makeSessionId(session.sessionId) })
        const previous = this.#evidence.seats.latestKeptOf(session.runtime, session.sessionId)
        const runtime = this.#runtimes.get(session.runtime)
        const held = this.registry.get(session.runtime as RuntimeId, makeSessionId(session.sessionId))
        const known = held?.live ? held.session :
          runtime ? await this.#hostRead(runtime, makeSessionId(session.sessionId)).catch(() => null) : null
        if (!known) throw new Error('Choose a conversation its runtime can still open.')
        const revision = await revisionOf(known.cwd)
        const document = this.#goalStore.read(goal)
        return {
          id,
          agent: previous?.agent ?? null,
          briefDigest: previous?.briefDigest ?? null,
          ...(previous?.runtimeServers !== undefined ? { runtimeServers: previous.runtimeServers } : {}),
          seat: previous?.seat ?? { runtime: session.runtime },
          seatLabel: previous?.seatLabel ?? session.runtime,
          passedOver: previous?.passedOver ?? [],
          standing: previous?.standing ?? { kind: 'unknown' },
          ceiling: previous?.ceiling ?? null,
          // The new line is the latest the desk kept for the conversation, so it is the one its limits are read from: a line that
          // did not carry them on would free a Seat of what it was opened with, as the adoption wrote it. They are carried as they
          // were written, one that cannot be read as well: it is the narrowest there is, and not none.
          ...(previous?.grant !== undefined ? { grant: previous.grant } : {}),
          checkout: {
            cwd: known.cwd,
            project: document.goal.root,
            branch: revision?.branch ?? null,
            head: revision?.head ?? null,
          },
          session,
          board: goal,
          role: null,
          openedAt: Date.now(),
        }
      },
      board: (goal, document) => this.#goalState(goal, document),
      capture: this.#captureTeam,
      presentBoard: board => this.#team.presentGoalBoard(board),
      installProjection: (id: string) => {
        if (!this.#publishingTeamProjection) {
          this.#team.installProjection(this.#currentGoalBoard(id), this.#goalStore.read(id).legacy?.roster, { final: this.#goalFinal(id) })
        }
      },
      evidence: (goal: string) => this.#evidence.board(goal),
      evidenceIds: (goal: string, project: string) => this.#evidence.factIdsOfGoal(goal, project),
      flow: (goal: string) => this.#flows.runsFor(goal).find((run) => run.state === 'running' || run.state === 'stalled'),
      busy: (session) => {
        const record = this.registry.get(session.runtime as RuntimeId, makeSessionId(session.sessionId))
        const key = String(sessionKey(session.runtime, session.sessionId))
        return this.#dispatching.has(key) || this.#draining.has(key) || (record ? this.#queueBusy(record) : false)
      },
      unreadAt: (sessions) => {
        const inbox = this.#state.state.preferences['inbox']
        if (!Array.isArray(inbox)) return 0
        return Math.max(0, ...inbox.flatMap((entry: unknown) => {
          if (typeof entry !== 'object' || entry === null) return []
          const { read, at, from } = entry as Record<string, unknown>
          if (read === true || typeof at !== 'number' || !Number.isFinite(at) || typeof from !== 'object' || from === null) return []
          const sender = from as Record<string, unknown>
          return sessions.some(session => session.runtime === sender['runtime'] && session.sessionId === sender['sessionId']) ? [at] : []
        }))
      },
      // A Seat whose usage-limit card waits for the person's answer waits on the person, like any card that
      // needs one (#2317): its Team reads "Needs you" until it is answered.
      waits: (session) => this.#carryOn?.asked(session.runtime, session.sessionId) ?? false,
      stranded: intent => this.#goalStranded(intent),
      held: board => board.channel.some((entry) => entry.kind === 'message' && entry.state === 'held'),
      settledFor: async (goal: string) => {
        await this.#evidence.settledFor(goal)
        // A wrap waits for its findings' posting to end: posted, skipped, or a gap a person records.
        await this.#publications.settleForWrap(goal)
      },
      answer: (seat: SeatRecord) => this.#goalAnswer(seat),
      revision: async (cwd: string) => {
        const revision = await revisionOf(cwd)
        return revision ? { head: revision.head, dirty: revision.dirty } : { head: null, dirty: null }
      },
      checkoutUnused: async (cwd: string) => {
        const changes = await this.#worktrees.changes(cwd)
        return changes.modified === 0 && changes.untracked === 0 && changes.ignoredCount === 0
      },
      changed: (view) => this.#push({ method: 'goal/changed', params: { view: goalViewForWire(view) } }),
      activity: (goal, previous, activity, sentence) => this.#push({
        method: 'goal/activity', params: { goal, previous, activity, sentence },
      }),
      ready: () => this.#goalsReady
        ? { ok: true as const }
        : { ok: false as const, reason: 'The Goal store is still starting. Wait for recovery to finish.' },
      seatAgent: async (input: GoalSeatRequest, goal, policy) => {
        const asked = {
          id: input.agent,
          ...(input.expected ? { expected: input.expected } : {}),
          cwd: goal.cwd,
          project: goal.root,
          ...(input.seats === undefined ? {} : { seats: input.seats }),
          ...(input.grant?.kind === 'permission' ? { permission: input.grant.permission } : {}),
        }
        return (await seatAgent(this.#context, asked, {
          board: goal.id,
          role: policy.role,
          ...(input.grant === undefined ? {} : { grant: input.grant }),
          ...(policy.unattended ? { unattended: true } : {}),
          ...(policy.requireHeld ? { requireHeld: true as const } : {}),
          ...(this.#flows?.offersAsk(goal.id, policy.role) ? { offersAsk: true as const } : {}),
        })).record
      },
      openLegacySeat: async (input, goal) => {
        const cwd = goal.cwd
        const opened = await this.#openSeat(input.spec, { cwd, project: goal.root, title: input.title, ceiling: ceilingOfPermission(input.permission) })
        try {
          const held = await this.#holdSeat(opened.runtime, opened.sessionId, ceilingOfPermission(input.permission))
          const record = await this.#evidence.seats.opened({
            agent: null,
            briefDigest: null,
            seat: input.spec,
            seatLabel: opened.label,
            passedOver: [],
            standing: { kind: 'permission', permission: input.permission },
            ceiling: held.ceiling,
            ...(opened.checkout ?? { cwd, project: goal.root }),
            session: { runtime: opened.runtime, sessionId: opened.sessionId },
            board: goal.id,
            role: input.role,
          })
          this.#seating.delete(sessionKey(opened.runtime, opened.sessionId))
          this.#observeLoadout(this.#runtime({ runtime: opened.runtime }), makeSessionId(opened.sessionId), cwd)
          await this.#team.joinRoom(goal.id, opened.runtime as RuntimeId, opened.sessionId, {
            title: input.title,
            agent: this.#runtime({ runtime: opened.runtime }).info.presentation.name,
            cwd,
            model: null,
            at: Date.now(),
          })
          this.#team.setRole(goal.id, opened.runtime, opened.sessionId, input.role)
          return record
        } catch (error) {
          await this.#retireSeat(opened.runtime, opened.sessionId)
          throw error
        }
      },
      importOpening: async (project: string, opening: SeatOpening) => {
        await this.#evidence.seats.importOpening(project, opening)
        this.#membershipChanged(opening.session.runtime as RuntimeId, opening.session.sessionId)
      },
      closeId: async (id: SeatId, reason: string) => {
        const record = await this.#evidence.seats.closeId(id, reason)
        await this.#attachments.revokeLive(id)
        this.#membershipChanged(record.session.runtime as RuntimeId, record.session.sessionId)
      },
      claim: async (goal: string, card: number, opening: SeatOpening) => {
        await this.#claimGoalCard(goal, card, opening)
      },
      moveClaim: (goal: string, card: number, from: SeatRecord, to: SeatRecord) => this.#moveGoalClaim(goal, card, from, to),
      releaseClaim: async (goal: string, seat: SeatId, until: string | null) => {
        await this.#releaseGoalCard(goal, seat, until)
      },
      trackRelease: (goal: string, seat: SeatId, release: (closed?: () => void) => Promise<void>) => {
        const member = this.#evidence.seats.byId(seat)
        return member ? this.#team.trackSeatRelease(goal, member, release) : release()
      },
      refuseMail: async (goal: string, seat: SeatId) => {
        const record = this.#evidence.seats.byId(seat)
        if (!record) return
        const doc = this.#goalStore.read(goal)
        await this.#team.refuseSeatMail(goal, record, doc.board.channel,
          channel => this.#goalStore.save({
            ...doc, board: { ...doc.board, channel },
            goal: { ...doc.goal, revision: doc.goal.revision + 1, updatedAt: Date.now() },
          }, doc.goal.revision))
      },
      retainLane: async (seat: SeatId) => {
        const lane = this.#lanes.forSeat(seat)
        if (lane) await this.#lanes.retain(lane.id)
      },
      /* A lane opened only so a reading Seat had the commit it was handed
         goes when that Seat does: its ports and browser profile are freed.
         Its folder stays, since the card's recorded stop is read against it.
         A port still in use leaves it retained, for a person to release. */
      releaseReadingLane: async (seat: SeatId) => {
        const lane = this.#lanes.forSeat(seat)
        if (!lane?.reading || lane.state === 'released') return
        try {
          await this.#lanes.release(lane.id)
        } catch (error) {
          this.#logger.warn('a reading lane could not be let go; it stays retained', { lane: lane.id, error: error instanceof Error ? error.message : String(error) })
          await this.#lanes.retain(lane.id)
        }
      },
      wake: (goal: string) => this.#team.nudgeRoom(goal),
      stopFlows: (goal: string) => this.#flows.stopGoal(goal),
      flowLive: (goal: string) => this.#flows.liveExecutionsFor(goal).length > 0,
      executions: (goal: string) => this.#flows.executionsFor(goal),
      cards: (goal: string) => this.#goalIntents(goal),
      holdBoard: (goal: string, reason: string) => this.#team.holdBoard(goal, reason),
      finish: (goal: string, operation: string) => this.#finishGoalOperation(goal, operation),
      finishWrap: (operation) => this.#finishGoalWrap(operation),
      intakeHeld: (goal: string) => this.#intake?.held(goal) ?? false,
      intakeReceipt: async (goal: string) => {
        const status = await this.#intake?.goal(goal)
        if (!status) return null
        return { trigger: status.trigger, source: status.source, label: status.label, stop: status.budget?.stop ?? null }
      },
      findings: async (goal: string) => {
        const { receipt, gaps } = await this.#findings.receiptWithGaps(goal)
        return {
          receipt,
          // What a person skipped is recorded as it is; what is still unsettled asks the person at the wrap.
          gaps: [...gaps, ...this.#publications.recordedGaps(goal)],
          publication: await this.#publications.gaps(goal),
        }
      },
    } satisfies GoalPlanePort
    this.#goals = new GoalPlane(this.#goalStore, goalPort, this.#goalSerial)
    this.#goals.attachFindings((records) => this.#findings.appendCarry(records))
    this.#goals.attachLanes(this.#lanes, () => this.#lanePreferences())
    this.#catalogs = new CatalogRefresher({
      ...(options.catalogRefreshMs !== undefined ? { intervalMs: options.catalogRefreshMs } : {}),
      log: (message, details) => this.#logger.warn(message, details),
      onChecked: (runtime, result) => {
        if (result.installation?.changed) {
          this.#logger.info('runtime build changed on disk', { runtime, ...result.installation })
        }
        const live = this.#runtimes.get(runtime)
        if (live) this.#push({ method: 'runtime/infoChanged', params: { runtime, info: this.#infoOf(live) } })
      },
    })
    this.#extensions = options.extensions ?? null
    this.#extensions?.setShellWorkspaceResolver((scope) => this.#shellWorkspace(scope))
    this.#extensions?.setBrowserResolver?.((scope) => {
      if (!scope.runtime || !scope.sessionId) return undefined
      const profile = this.#sessionBrowserProfile(scope.runtime, scope.sessionId)
      if (!profile) throw new Error('Browser tools need a known conversation.')
      return profile
    })
    if (this.#extensions) {
      this.#subscriptions.push(
        this.#extensions.subscribe((event) => this.#onExtensionEvent(event)),
      )
      // The defaults, so the kernel is never without a setting. What the
      // user actually stored is applied in `start()`, not here: `StateStore`
      // holds `{}` until `load()` has resolved, so every restore that ran in
      // this constructor was reading an empty object and quietly keeping the
      // defaults it was supposed to replace.
      this.#applyBrowserSettings()
    }
    this.#insight = new InsightPlane({
      ledger: () => this.#ledgerService,
      goals: this.#goals,
      seats: () => this.#evidence.seats.all(),
      consults: () => this.#evidence.seats.consults(),
      seating: this.#machineSeating,
    })
    this.#provenance = new ProvenancePlane({
      evidence: this.#evidence,
      stateDir: this.#state.directory,
      projects: () => [],
      push: (notice) => this.#push(notice),
      log: (message, details) => this.#logger.warn(message, details ?? {}),
    })
    this.#intake = new IntakePlane({
      home: this.#state.directory,
      lead: async operation => {
        if (!this.#features.read().lead || !this.#leadEnabled || !this.#leadReady) return { delivered: false, reason: 'Lead is disabled; this firing waits.' }
        if (!operation.payload) return { delivered: false, reason: 'The firing payload is unavailable; this firing waits.' }
        // Built once, on the first firing; a Lead already running is the one it is handed to.
        if (!this.#leadAutomatic) await this.#leadAssembly?.ensure(operation.project)
        const automatic = this.#leadAutomatic
        if (!automatic) return { delivered: false, reason: 'Lead is unavailable; this firing waits.' }
        const { fact, sentence, binding } = operation.payload
        return automatic.owner.offerTrigger({ project: operation.project, key: `trigger-${operation.key}`, sentence, fact, account: binding.account })
      },
      cipher: options.credentialCipher ?? plainCipher,
      confine: (root) => this.#confineGitRoot(root),
      flowSource: (root, id) => intakeCatalog.resolve(root, id),
      // A trigger's closure is read as its Goal will be seated: unattended.
      preview: (root, source, againRole) => this.#flowPreviews.freeze(root, source, { unattended: true, againRole }),
      // And what each Agent attaches, by content: an arm consents to the bytes a Seat would load.
      attachments: async (root, agent) => {
        const entry = await this.#agents.read(agent, root)
        if (!entry?.definition) return []
        return (await this.#attachmentDeclarations(entry, root)).resolved
          .map((one) => JSON.stringify([one.identity.kind, one.identity.name, one.identity.digest, one.identity.source]))
      },
      goals: {
        ensureTriggerGoal: (request) => this.#goals.ensureTriggerGoal(request),
        lifecycle: (goal) => this.#goals.lifecycle(goal),
        claim: (goal, claim) => this.#goals.intakeClaim(goal, claim),
        origin: (goal) => {
          try {
            return this.#goalStore.read(goal).goal.origin
          } catch {
            return null
          }
        },
      },
      flows: {
        startTriggered: (request) => this.#flows.startTriggered(request),
        againTriggered: (run, key, evidence) => this.#flows.againTriggered(run, key, evidence),
        resumeTriggered: (run) => this.#flows.resumeTriggered(run),
        supersedeTriggered: (run, why, next, key) => this.#flows.supersedeTriggered(run, why, next, key),
        runs: (goal) => this.#flows.executionsFor(goal),
        execution: (run) => this.#flows.executionOf(run),
        stopRun: async (run, why) => { await this.#flows.stopRun(run, why, 'desk') },
        holdTriggered: (run, why) => this.#flows.holdTriggered(run, why),
        setAsideTriggered: (run, why) => this.#flows.setAsideTriggered(run, why),
        protectedMentionStop: (run) => this.#flows.protectedMentionStop(run),
        freezeMentionRun: (run) => this.#flows.freezeMentionRun(run),
        markMentionRun: (target, why, stop, afterMark) => this.#flows.markMentionRun(target, why, stop, afterMark),
        interruptChecks: (goal) => this.#flows.interruptChecks(goal),
      },
      evidence: { observeTrigger: (firing, goal, fact) => this.#evidence.observeTrigger(firing, goal, fact) },
      seats: () => this.#evidence.seats.all(),
      consultWindows: () => this.#evidence.seats.consults().flatMap((consult) => {
        const caller = this.#evidence.seats.byId(consult.seat)
        return caller ? [{
          ...caller, id: `${caller.id}/ask/${consult.n}` as SeatRecord['id'], session: { runtime: consult.runtime, sessionId: consult.sessionId },
          openedAt: consult.openedAt, closed: consult.closedAt === null ? null : { at: consult.closedAt, why: 'answered' }, restored: null,
        }] : []
      }),
      goalWrapped: (goal) => this.#goalStore.standing(goal)?.state === 'wrapped',
      interrupt: (goal) => this.#interruptGoal(goal),
      lane: (goal) => this.#allowanceOf(goal),
      refreshLanes: (goals) => this.#refreshAllowances(goals),
      republish: (goal) => this.#publications.settleForWrap(goal),
      usage: options.intake?.usage ?? ((project, from, to) => this.#usageOf(project, from, to)),
      waits: (goal) => this.#triggerWaits(goal),
      push: (notification) => this.#push(notification),
      log: (message, details) => this.#logger.warn(message, details ?? {}),
      now: options.intake?.now ?? (() => Date.now()),
      monotonic: options.intake?.monotonic ?? (() => performance.now()),
      ...(options.intake?.gh ? { gh: options.intake.gh } : {}),
      ...(options.intake?.timers ? { timers: options.intake.timers } : {}),
      mentions: {
        // The Lead's observer model, with the Lead's own key: none while the Lead is off or has no key, so a request waits for the person.
        assess: options.intake?.mentions?.assess !== undefined ? options.intake.mentions.assess : observerAssessor({
          transport: this.options.leadMessagesTransport ?? leadProviderTransport,
          key: async () => this.#features.read().lead && this.#leadEnabled && this.#leadReady && (await this.#credentials.leadStatus('anthropic')).configured ? this.#credentials.resolveLead('anthropic') : null,
          model: LEAD_MESSAGES_DEFAULTS.observerModel,
          account: { reserve: (requestId, inputTokens, maxOutputTokens) => this.#holdLeadSpend(requestId, inputTokens, maxOutputTokens) },
        }),
        leadName: () => this.#leadJournal?.state.name ?? 'dex',
        pullRequests: options.intake?.mentions?.pullRequests ?? ((repository, goals, firings) => this.#mentionPullRequests(repository, goals, firings)),
        // An accepted thread is one item on the Lead's work ledger: the thread it came from and the work it opened. A plan
        // the Lead runs for the same thread joins that item by the thread's link, so the board shows them as one.
        workItems: options.intake?.mentions?.workItems ?? {
          attach: async (origin, links) => {
            const work = this.#leadWork
            if (!work || this.#disposed) return null
            const at = (number: number) => `${origin.repository}#${number}`
            return await work.attach({ kind: 'mention', ref: origin.comment ?? at(origin.thread.number),
              title: `${origin.thread.kind === 'pull-request' ? 'Pull request' : 'Issue'} ${at(origin.thread.number)}` },
            { issues: links.issues.map(at), prs: links.pulls.map(at), teams: [...links.goals] })
          },
        },
        activeLead: firings => {
          const state = this.#leadJournal?.state
          if (!state?.originKey) return null
          if (!firings.some(key => state.originKey === `trigger-${key}`)) return null
          return !['accepted', 'declined', 'stopped'].includes(state.phase)
        },
        freezeLeadStop: (firings, comment) => {
          const journal = this.#leadJournal, service = this.#leadService
          if (!journal || !service || this.#disposed) return null
          const state = journal.state, originKey = state.originKey, goalStartedSeq = state.goalStartedSeq, goal = state.budget?.logicalGoalId
          if (!originKey || !goal || !firings.some(key => originKey === `trigger-${key}`) || state.stopEffectsPending !== null ||
            state.budget?.stop || ['stopped', 'accepted', 'declined'].includes(state.phase)) return null
          const runTargets = state.runs.flatMap(run => {
            const frozen = this.#flows.freezeLeadRun(run.runId, goal, run.teamId, run.correlationId)
            return frozen ? [frozen] : []
          })
          const hold = service.holdMentionExit()
          if (!hold) return null
          const target = JSON.stringify([originKey, goalStartedSeq, goal])
          let receipted = false
          const currentGoal = () => {
            const current = journal.state
            return this.#leadJournal === journal && this.#leadService === service && !this.#disposed && service.managementAvailable &&
              current.originKey === originKey && current.goalStartedSeq === goalStartedSeq && current.budget?.logicalGoalId === goal &&
              current.phase === 'stopped' && current.mentionStopOneShot
          }
          return {
            target, runTargets,
            releaseUncommitted: () => hold.resolve('ordinary'),
            mark: async (receipt: () => Promise<void>) => {
              if (this.#leadJournal !== journal || this.#leadService !== service || this.#disposed) { hold.resolve('ordinary'); return false }
              let saved: boolean
              try { saved = await journal.stopMentionOnce({ kind: 'mention', comment }, { originKey, goalStartedSeq }) }
              catch (error) { hold.resolve('one-shot'); throw error }
              if (!saved) { hold.resolve('ordinary'); return false }
              hold.resolve('one-shot')
              await receipt()
              receipted = true
              return true
            },
            markRun: async (runTarget: string, why: string, stop: string, receipt: () => Promise<void>) => {
              if (!receipted || !runTargets.includes(runTarget)) throw new Error('The frozen Lead run is unavailable.')
              await this.#flows.markLeadRun(runTarget, why, stop, currentGoal, receipt)
            },
            requestStop: () => {
              if (!receipted || !currentGoal()) throw new Error('The frozen Lead goal changed.')
              hold.authorizeStop()
              hold.requestStop()
            },
          }
        },
        // A stop on the thread reaches the Lead's goal by the firing that opened it, never by a shared link.
        stopLead: (asked) => this.stopLeadForThread(asked),
      },
    })
    this.#carryOn = this.#buildCarryOn()
    this.#context = this.#buildContext()
  }

  /**
   * Holds one observer request against the Lead's spend limit, as a journaled
   * reserve on the Lead's own budget ledger, priced at the Lead's model — at
   * least what the smaller observer model costs, so the hold is an upper
   * bound. No ledger (no Lead goal open), or a limit that refuses it, is null:
   * nothing is sent, and the request waits for the person.
   */
  async #holdLeadSpend(requestId: string, inputTokens: number, maxOutputTokens: number): Promise<AssessCharge | null> {
    const journal = this.#leadJournal
    const price = LEAD_PRICES[LEAD_MESSAGES_DEFAULTS.model]
    if (!journal?.state.budget || !price) return null
    const now = (): number => Math.max(Date.now(), journal.state.budget?.now ?? 0)
    try {
      await journal.updateBudget({ version: 1, type: 'reserve', now: now(), requestId, inputTokens, maxOutputTokens, ...price })
    } catch {
      return null
    }
    return {
      settle: async (usage) => { await journal.updateBudget({ version: 1, type: 'settle', now: now(), requestId, ...usage }) },
      unknown: async () => {
        await journal.updateBudget({ version: 1, type: 'uncertain', now: now(), requestId })
        // Counted whole at once: an open uncertain hold would stop the Lead's own spending.
        await journal.updateBudget({ version: 1, type: 'write-off', now: now(), requestId })
      },
    }
  }

  /**
   * The pull requests a mention's work opened: those the git record says a
   * Seat on one of its Goals created, and the Lead's own when a firing of it
   * started the Lead's goal. Read only; a record that cannot be read is none.
   */
  async #mentionPullRequests(repository: string, goals: readonly string[], firings: readonly string[]): Promise<readonly number[]> {
    const found = new Set<number>()
    const boards = new Set(goals)
    const sessions = new Set(this.#evidence.seats.all().filter((seat) => seat.board !== null && boards.has(seat.board))
      .map((seat) => `${seat.session.runtime}/${seat.session.sessionId}`))
    if (sessions.size > 0) {
      const rows = await this.#gitGateway.record({ repository, limit: 500 }).catch(() => [])
      for (const row of rows) {
        if (row.op === 'pr.create' && row.outcome === 'ok' && row.number !== undefined && row.requester.kind === 'session' && sessions.has(row.requester.id)) found.add(row.number)
      }
    }
    const lead = this.#leadJournal?.state
    if (lead?.pr && lead.originKey && firings.some((firing) => lead.originKey === `trigger-${firing}`) &&
      lead.pr.repository.toLowerCase() === repository.toLowerCase()) found.add(lead.pr.number)
    return [...found]
  }

  /**
   * A comment asked the Lead to stop the work on a thread. When the Lead's
   * goal in hand is the one a firing of that thread opened, it is stopped the
   * way the person's Stop stops it — journaled, as a stop from that comment,
   * then the goal's own runs, then the model process — so its plan is ended
   * and no later step of it starts. Only the runs the goal owns are reached:
   * never a run a person started, and never another goal's. Says whether the
   * goal was stopped, and how many of its runs were still going.
   */
  async stopLeadForThread(asked: { readonly firings: readonly string[]; readonly comment: string }): Promise<{ readonly plan: boolean; readonly runs: number }> {
    const controls = this.#leadControls
    if (!controls || this.#disposed) return { plan: false, runs: 0 }
    let runs = 0
    let claimed = false
    try {
      const plan = await controls.stopAsked({ kind: 'mention', comment: asked.comment }, (state) => {
        if (!state.originKey || !asked.firings.some((firing) => state.originKey === `trigger-${firing}`)) return false
        const going = new Set(this.#flows.leadRuns().filter((run) => run.state === 'running' || run.state === 'stalled').map((run) => run.id))
        runs = state.runs.filter((run) => going.has(run.runId)).length
        claimed = true
        return true
      })
      return { plan, runs: plan ? runs : 0 }
    } catch {
      // The stop is journaled before its effects run, and the Lead retries those it could not finish; say what holds.
      this.#logger.warn('A stop asked from a comment did not finish in the Lead')
      const plan = claimed && this.#leadJournal?.state.phase === 'stopped'
      return { plan, runs: plan ? runs : 0 }
    }
  }

  /**
   * The stored "Working together" configuration, into the engine that
   * enforces it.
   *
   * Read from preferences, which survive the process, rather than from the
   * plugin instance, whose config does not: `kernel.reconfigure` sets it in
   * memory only. Applied here on boot and again on every change, so a board
   * set to hold inbound messages is still holding them tomorrow. A restart
   * that quietly downgrades a safety setting to `accept` is the kind of
   * failure nobody notices until it has already let something through.
   */
  #applyTeamSettings(): void {
    const stored = this.#storedPluginSettings('team')
    if (stored) this.#team.configure(stored as never)
  }

  /**
   * What was stored for one plugin, or null.
   *
   * Team's settings had a key of their own before every plugin's were kept,
   * so that key is still read for team — an install made before this keeps
   * the board rules it was left with.
   */
  /** The person's review signature template, as the Git plugin's stored settings hold it; the shipped one otherwise. */
  #reviewSignature(): string {
    const stored = this.#storedPluginSettings('git')?.['reviewSignature']
    return typeof stored === 'string' ? stored : DEFAULT_REVIEW_SIGNATURE
  }

  /**
   * The desk's co-author line for `commit_work`, as the Git plugin's stored
   * settings hold it: the shipped line when untouched, null when blanked. A
   * malformed stored value — only a hand-edited file can hold one, since
   * Settings refuses it — is never written; the shipped line stands in.
   */
  #commitCoAuthor(): string | null {
    const read = commitCoAuthorOf(this.#storedPluginSettings('git')?.['commitCoAuthor'])
    if (read.problem) this.#logger.warn('the Commit co-author setting is malformed, so the default line is used', { problem: read.problem })
    return read.line
  }

  /** What a plugin's settings may not be saved with, in one sentence, or null. */
  #pluginConfigProblem(id: string, config: Readonly<Record<string, unknown>>): string | null {
    return id === 'git' ? commitCoAuthorOf(config['commitCoAuthor']).problem : null
  }

  #storedPluginSettings(id: string): Record<string, unknown> | null {
    const preferences = this.#state.state.preferences
    const all = preferences['pluginSettings']
    const mine =
      all && typeof all === 'object' && !Array.isArray(all)
        ? (all as Record<string, unknown>)[id]
        : undefined
    const stored = mine ?? (id === 'team' ? preferences['teamSettings'] : undefined)
    return stored && typeof stored === 'object' && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : null
  }

  /**
   * Stored plugin settings, back into the plugins that are already loaded.
   *
   * The kernel keeps a plugin's configuration in memory only, so everything a
   * person set in Settings was gone at the next launch — the Workspace files
   * read limit among them, which meant a limit set to keep large files out of
   * the model's context was back at 64,000 bytes every morning (#258).
   * Preferences outlive the process, so they are the record and this puts it
   * back. A plugin that refuses its stored settings keeps the defaults rather
   * than taking the whole boot down with it.
   */
  async #applyPluginSettings(): Promise<void> {
    const extensions = this.#extensions
    if (!extensions) return
    for (const plugin of extensions.plugins()) {
      const stored = this.#storedPluginSettings(plugin.identity.id)
      if (!stored || Object.keys(stored).length === 0) continue
      try {
        await extensions.reconfigure(plugin.identity.id, stored)
      } catch (error) {
        this.#logger.warn('a plugin would not take its stored settings', {
          plugin: plugin.identity.id,
          error: String(error),
        })
      }
    }
  }

  hasRuntime(id: RuntimeId): boolean {
    return this.#runtimes.has(id)
  }

  /** Whether this exact runtime, rather than another with its id, was registered. */
  ownsRuntime(runtime: AgentRuntime): boolean {
    const registered = this.#runtimes.get(runtime.info.id)
    return registered !== undefined && (this.#runtimeSources.get(String(runtime.info.id)) === runtime || registered === runtime)
  }

  /**
   * Registers a runtime. Starting it is separate and allowed to fail: a machine
   * without Codex installed should still open the app and explain itself.
   * Replacing one requires awaiting unregister first, which owns its teardown.
   */
  register(runtime: AgentRuntime): void {
    const id = runtime.info.id
    if (this.#runtimes.has(id)) {
      throw new Error(`A runtime with id ${id} is already registered. Await unregister before registering it again.`)
    }
    runtime.setReopenFolderResolver?.(session => this.#sessionWorktrees.reopenFolder(id, session), async session => {
      if (this.#sessionIndex.isRemoved(id, session)) return undefined
      return this.#evidence.seats.latestOf(id, session)?.checkout.cwd ?? (await this.#transcripts.readSummary(id, session))?.cwd
    })
    this.options.installs?.register?.(String(id), runtime)
    // These async surfaces belong to the same process as the runtime verbs.
    // Keep their receiver (including private fields) and share its lifecycle.
    const surfaces = new WeakMap<object, object>()
    const accountReads = new AccountReads(id, this.#logger)
    this.#accountReads.set(id, accountReads)
    const listHistory = (query?: ListSessionsQuery, startIfNeeded = true) => this.#withRuntimeRead(runtime, async () => {
      await this.#waitForRuntimeStop(runtime)
      const starting = this.#startingRuntimes.get(String(id)) ?? this.#directRuntimeStarts.get(String(id))?.promise
      if (starting) await starting
      if (!startIfNeeded && (!['ready', 'idle'].includes(runtime.health().state) || runtime.health().state === 'idle' &&
        runtime.canReadWhileIdle?.({ method: 'listSessions', query }) === false)) return null
      if (runtime.health().state === 'idle' && runtime.canReadWhileIdle?.({
        method: 'listSessions', query,
      }) === false) await this.#ensureStarted(runtime)
      return runtime.listSessions(query)
    })
    const managed = new Proxy(runtime, {
      get: (target, key) => {
        const member = Reflect.get(target, key, target) as unknown
        if ((key === 'files' || key === 'processes' || key === 'extensions') && member && typeof member === 'object') {
          let surface = surfaces.get(member)
          if (!surface) {
            surface = new Proxy(member, {
              get: (plane, method) => {
                const operation = Reflect.get(plane, method, plane) as unknown
                if (typeof operation !== 'function') return operation
                return (...args: unknown[]) => this.#withRuntimeActivity(target, async () => {
                  await this.#ensureStarted(target)
                  return Reflect.apply(operation, plane, args)
                })
              },
            })
            surfaces.set(member, surface)
          }
          return surface
        }
        if (typeof member !== 'function') return member
        if (key === 'beginResumeAttempt') {
          return (session: SessionId, options: Partial<import('@harnessdesk/protocol').SessionOptions>, owner: object) => {
            // Settled once the runtime is up, which is when it reports what it takes, and before the attempt begins.
            let selected = options
            return managedResumeAttempt(
              (start, check) => this.#withRuntimeActivity(target, async () => {
                await this.#restingSessions.get(sessionKey(id, session))
                check()
                await this.#ensureStarted(target, check)
                check()
                // Folders the caller named are told apart from the project's own before the conversation opens, as the direct
                // path does, and from what the caller sent: what `#withProjectRoots` adds below is never taken for theirs.
                const askedRoots = options.workspaceRoots?.length ? await this.#askedRoots(options.workspaceRoots, options.cwd) : []
                check()
                selected = await this.#withProjectRoots(target, 'resumeSession', session, options) ?? options
                // Whether limits narrow the conversation is said at every reopen, true or false and whatever the caller or an earlier
                // reopen said: the agent stands as the desk says, from the first moment there is a handle, and works nothing out itself.
                selected = { ...selected, narrowed: this.#narrowedAtOpen(id, session), ...this.#writeListAtOpen(id, session) }
                check()
                const live = await start()
                if (askedRoots.length) this.#noteAskedFolders(id, live.id, askedRoots)
                this.#noteOpenedIn(id, live.id, selected.cwd)
                return live
              }, session),
              () => Reflect.apply(member, target, [session, selected, owner]) as import('@harnessdesk/protocol').RuntimeResumeAttempt,
            )
          }
        }
        if (key === 'listSessions') {
          return async (query?: ListSessionsQuery) => this.#withHostHistory(id, (await listHistory(query))!, query)
        }
        if (CACHED_RUNTIME_READ_METHODS.has(key) || key === 'listSkills' || key === 'listSkillProblems') {
          const isAccount = key === 'getAccount' || key === 'getAccountForPolling'
          const read = (...args: unknown[]) => this.#withRuntimeRead(target, async () => {
            await this.#waitForRuntimeStop(target)
            const starting = this.#startingRuntimes.get(String(target.info.id)) ?? this.#directRuntimeStarts.get(String(target.info.id))?.promise
            if (starting && !(this.#coldRuntimes.has(String(id)) && this.#hasObservation(id, key, args))) await starting
            // A fresh defaults read needs a live probe even when the ordinary folder read is cached.
            const freshDefaults = key === 'defaultSessionOptions' && (args[2] as { readonly fresh?: boolean } | undefined)?.fresh === true
            if (target.health().state === 'idle' &&
                (key === 'defaultSessionOptions' || key === 'listSkills' || key === 'listSkillProblems') &&
                (freshDefaults || target.canReadWhileIdle?.({ method: key, cwd: args[0] as string | undefined, ...(key === 'defaultSessionOptions' ? { values: args[1] as Readonly<Record<string, OptionValue>> | undefined } : {}) }) === false)) {
              await this.#ensureStarted(target)
            }
            const answer: unknown = await Reflect.apply(member, target, args)
            if (!isAccount && target.health().state === 'ready') this.#rememberObservation(target, key, answer, args)
            return answer
          })
          if (!isAccount) return read
          return async () => {
            const answer = await accountReads.read(() => read() as ReturnType<AgentRuntime['getAccount']>, key === 'getAccountForPolling')
            // Only the answer delivered after a handoff belongs in the next startup's cache.
            if (target.health().state === 'ready') this.#rememberObservation(target, 'getAccount', answer, [])
            return answer
          }
        }
        if (key === 'accountIdentitySnapshot') {
          return () => this.#withRuntimeRead(target, () => Reflect.apply(member, target, []) as Promise<{ key: string; generation: number } | null>)
        }
        if (LIVE_RUNTIME_METHODS.has(key)) {
          return (...args: unknown[]) => this.#withRuntimeActivity(target, async () => {
            if (key !== 'listHooks' && typeof args[0] === 'string') await this.#restingSessions.get(sessionKey(id, args[0]))
            await this.#ensureStarted(target)
            // A runtime can answer create/fork with an id the desk already holds.
            // Snapshot before its registration event, which also seeds genuinely new ids.
            const held = key === 'createSession' || key === 'forkSession'
              ? new Set(this.registry.all().filter(record => record.runtime === id).map(record => record.session.id))
              : null
            const options = (key === 'forkSession' ? args[1] : args[0]) as { cwd?: string } | undefined
            // A fork with no chosen folder inherits its parent's actual working directory.
            const inherited = key === 'forkSession' && !options?.cwd ? this.#sessionIndex.folder(id, makeSessionId(String(args[0])))?.binding : undefined
            if (inherited) args[1] = { ...options, cwd: (await readWorkspaceFolder(inherited.path, inherited)).path }
            const requestedCwd = held ? inherited?.path ?? options?.cwd ?? (key === 'forkSession'
              ? this.registry.get(id, makeSessionId(String(args[0])))?.session.cwd : undefined) : undefined
            const initialFolder = requestedCwd ? await readWorkspaceFolder(requestedCwd).catch(() => undefined) : undefined
            if (held) this.#creatingTranscripts.set(id, (this.#creatingTranscripts.get(id) ?? 0) + 1)
            try {
              const requested = () => (key === 'createSession' ? args[0] : key === 'resumeSession' || key === 'forkSession' ? args[1] : undefined) as Partial<SessionOptions> | undefined
              // Folders the caller asked for are told apart from the project's own before the session exists, so that nothing
              // waits between its creation and its being recorded as restricted. The project's own are those that were
              // derived for this creation, where they were: the disk is not read a second time to find them again.
              const asking = requested()
              const derived = asking ? this.#derivedRoots.get(asking) : undefined
              const askedRoots = asking?.workspaceRoots?.length ? await this.#askedRoots(asking.workspaceRoots, asking.cwd, derived) : []
              // A branch of a restricted conversation is restricted as it is: an agent may give it what its source held, which
              // the host cannot tell from what a caller asked for, and so fails closed.
              const branchOfRestricted = key === 'forkSession' && this.#sessionIndex.conversations.restricted({ runtime: id, sessionId: makeSessionId(String(args[0])) })
              // And a branch of one whose folders a caller asked for holds what its source held, which includes them, so its
              // folders are as much a caller's: what is said of them is what is said of its source's.
              const branchOfAsked = key === 'forkSession' && this.#sessionIndex.conversations.hasAskedFolders({ runtime: id, sessionId: makeSessionId(String(args[0])) })
              // A conversation read, opened again, or branched from another, is told the folders it holds as a new one is told its
              // project's repositories. That is after the caller's own folders were judged, so what is added here is never
              // taken for theirs.
              if (key === 'resumeSession' || key === 'forkSession') {
                const given = await this.#withProjectRoots(target, key, makeSessionId(String(args[0])), asking)
                if (given !== asking) args[1] = given
              }
              // A conversation opened again is told whether limits narrow it, as it is opened: true or false, whatever the caller or an
              // earlier open said, so that the agent stands as the desk says from the first moment there is a handle. A branch is told
              // once it has one (`#carryGrant`), since it has no name to be read by until its agent has made it.
              if (key === 'resumeSession') args[1] = { ...(args[1] as Partial<SessionOptions> | undefined), narrowed: this.#narrowedAtOpen(id, makeSessionId(String(args[0]))), ...this.#writeListAtOpen(id, makeSessionId(String(args[0]))) }
              // A conversation read is loaded to be read where its agent has no other way to, and a load names the folders its
              // conversation holds. So does the load a branch is made from: the source's own, not the branch's.
              if (key === 'readSession') {
                const given = await this.#withProjectRoots(target, 'readSession', makeSessionId(String(args[0])), args[1] as Partial<SessionOptions> | undefined)
                if (given !== args[1]) args[1] = given
              }
              if (key === 'forkSession') {
                const given = await this.#withProjectRoots(target, 'readSession', makeSessionId(String(args[0])), undefined)
                if (given) args[2] = given
              }
              const result = await Reflect.apply(member, target, args)
              const creation = requested()
              if (branchOfRestricted || (creation && (creation.route || creation.ephemeral || creation.requestedCeiling || creation.attachments || creation.runtimeServers ||
                  creation.environment))) {
                this.#sessionIndex.conversations.restrict(id, (result as AgentSession).id)
              }
              // A conversation opened again with a folder it was handed is opened in that folder, as far as the host knows.
              if (key === 'resumeSession') this.#noteOpenedIn(id, (result as AgentSession).id, asking?.cwd)
              if (askedRoots.length || branchOfAsked) {
                // A branch holds what its source held, so the folders a caller asked for the source are held for it too.
                const sourceFolders = key === 'forkSession' ? this.#askedFolders.get(sessionKey(id, makeSessionId(String(args[0])))) ?? [] : []
                this.#noteAskedFolders(id, (result as AgentSession).id, [...askedRoots, ...sourceFolders])
              }
              if (held) {
                const live = result as AgentSession
                if (!held.has(live.id)) {
                  // Registration here precedes the caller's Seat hold. The
                  // caller's explicit attach/keep starts its loadout observation.
                  const cwd = live.settings().cwd
                  const folder = initialFolder
                    ? await readWorkspaceFolder(cwd, initialFolder).catch(() => undefined)
                    : !requestedCwd && cwd ? await readWorkspaceFolder(cwd).catch(() => undefined) : undefined
                  if (folder && !(options && this.#consultRequests.has(options))) {
                    this.#sessionIndex.captureFolder(id, live.id, cwd, folder)
                    this.#sessionIndexRepos.read(folder.path)
                  }
                  const session = this.#attach(managed, live.id, live, false)
                  this.#noteCreatedTranscript(session)
                  this.#sessionIndex.promote(id, live.id)
                }
              }
              return result
            } finally {
              if (held) {
                const remaining = this.#creatingTranscripts.get(id)! - 1
                if (remaining) this.#creatingTranscripts.set(id, remaining)
                else this.#creatingTranscripts.delete(id)
              }
            }
          }, typeof args[0] === 'string' && key !== 'readSession' && key !== 'sourceOf' && key !== 'searchSessions' && key !== 'listHooks' ? args[0] : undefined)
        }
        return member.bind(target)
      },
    })
    this.#coldRuntimes.add(String(id))
    this.#runtimeSources.set(String(id), runtime)
    runtime.restoreObservations?.(this.#runtimeCache.get(String(id)))
    this.#runtimeHistoryReaders.set(managed, listHistory)
    this.#runtimes.set(id, managed)
    this.#catalogs.watch(managed)
    this.#runtimeSubscriptions.set(id, [
      runtime.subscribe((event) => { if (this.ownsRuntime(runtime)) this.#onEvent(id, event, runtime) }),
      runtime.onHealthChange((health) => { if (this.ownsRuntime(runtime)) this.#onHealthChange(id, health) }),
      ...(runtime.onResumeOwnerDied ? [runtime.onResumeOwnerDied((owner, released) => {
        if (!this.ownsRuntime(runtime)) return
        const expected = released && (!released.handle || this.#restingHandles.get(sessionKey(id, released.handle.id)) === released.handle)
        this.registry.coordinatedOwnerDied(id, owner, expected ? released.sessionId : undefined)
      })] : []),
      // A capability the agent only reveals by refusing it. Optional, so a
      // runtime whose description is settled at construction says nothing.
      ...(runtime.onInfoChange
        ? [
            runtime.onInfoChange(() => {
              this.#push({
                method: 'runtime/infoChanged',
                params: { runtime: id, info: this.#infoOf(runtime) },
              })
            }),
          ]
        : []),
    ])
  }

  /**
   * Drops a runtime registered earlier — an account that was removed.
   *
   * Its sessions are detached first: a pane still holding one would otherwise
   * keep sending turns to a runtime nothing can resolve.
   */
  async unregister(id: RuntimeId, onStopped?: () => void): Promise<void> {
    this.#historyImport.cancel(id)
    const runtime = this.#runtimes.get(id)
    if (!runtime) return
    this.options.installs?.forget?.(String(id))
    this.#invalidateDelegations(id)
    this.#settleHeld(id)
    this.registry.detachAll(id)
    this.#recordDetachedTranscripts(id)
    this.#terminals.detachAll(id)
    // Whatever was waiting on that agent's conversations can never arrive.
    this.#team.onRuntimeDetached(id, 'The agent was removed before the message was read.')
    for (const unsubscribe of this.#runtimeSubscriptions.get(id) ?? []) unsubscribe()
    this.#runtimeSubscriptions.delete(id)
    this.#catalogs.forget(id)
    this.#runtimes.delete(id)
    const forgottenHistory = this.#usageService.forgetHistory(id)
    this.#runtimeSources.delete(String(id))
    this.#discoveringRuntimes.delete(String(id))
    this.#discoveryOnlyRuntimes.delete(String(id))
    this.#coldRuntimes.delete(String(id))
    this.#modelsReadyAt.delete(String(id))
    this.#directRuntimeStarts.get(String(id))?.reject(new Error('The agent was removed.'))
    this.#directRuntimeStarts.delete(String(id))
    this.#accountReads.get(id)?.dispose()
    this.#accountReads.delete(id)
    this.#idleSince.delete(String(id))
    this.#updates.delete(id)
    this.#meters.delete(id)
    let stopping: Promise<void> | undefined
    try {
      stopping = runtime.dispose()
      if (onStopped) this.#removalDisposals.add(stopping)
      await stopping
      if (!this.#runtimes.has(id)) onStopped?.()
    } catch (error) {
      if (onStopped) this.#failedRuntimeDisposals.add(runtime)
      this.#logger.warn('a removed runtime did not shut down cleanly', { runtime: id, error: String(error) })
    } finally {
      if (stopping) this.#removalDisposals.delete(stopping)
    }
    await forgottenHistory
    if (!this.#runtimes.has(id)) this.#push({ method: 'runtime/removed', params: { runtime: id } })
  }

  /**
   * Tells the host where one agent's usage can be read from locally: a meter
   * for what it has left, a transcript corpus for what it cost. Both are
   * optional, and an agent with neither simply has less to show.
   *
   * `deskTurns` asks for the one fallback left when neither the corpus nor
   * anything else here can count a turn: the desk's own transcript
   * (`ledger/desk-turns.ts`). It is the caller's decision, made once here —
   * never both a turn-capable corpus and `deskTurns` for the same runtime, so
   * nothing downstream can double count a session both sides already know
   * about (see that file's own comment for why this is the whole rule).
   *
   * Called by the wiring, which is the only place that knows which agent is
   * which; nothing above the host ever names one.
   */
  bindUsage(
    runtime: RuntimeId,
    binding: {
      meter?: UsageMeter
      corpus?: CorpusSpec['kind']
      root?: string
      remote?: RemoteEventsSource
      deskTurns?: boolean
    },
  ): void {
    if (binding.meter) this.#meters.set(runtime, binding.meter)
    if (binding.corpus) {
      const [spec] = binding.root
        ? [{ runtime, kind: binding.corpus, root: binding.root }]
        : defaultCorpora([{ id: runtime, kind: binding.corpus }])
      if (spec) this.#corpora.push(spec)
      if (TURN_CAPABLE_KINDS.has(binding.corpus)) this.#turnRuntimes.add(runtime)
    }
    // Cursor's own transcript-free corpus: rows a network call fetches
    // rather than a file this machine already has. See `usage/cursor-events.ts`.
    if (binding.remote) this.#remoteSources.push(binding.remote)
    if (binding.deskTurns && !binding.corpus) {
      this.#remoteSources.push(new DeskTranscriptTurnsSource(runtime, this.#transcripts))
      this.#turnRuntimes.add(runtime)
      this.#deskTurnRuntimes.add(runtime)
    }
  }

  get #ledgerService(): Ledger {
    this.#ledger ??= new Ledger({
      stateDir: this.#state.directory,
      corpora: this.#corpora,
      remoteSources: this.#remoteSources,
      // The live sets themselves, never a copy: an agent bound after this
      // getter first builds the ledger (`bindUsage`, called any time an
      // agent is added, `methods/accounts.ts` and the adopt path alike) must
      // be turn-known immediately, not only after a restart (#1047 review).
      turnRuntimes: this.#turnRuntimes,
      deskTurnRuntimes: this.#deskTurnRuntimes,
      log: (message, details) => this.#logger.warn(message, details),
      onProgress: (progress) => {
        this.#push({ method: 'usage/scanProgress', params: { progress } })
        // The scan can land new spend and desk turns after the cards are on
        // screen. Restate those local ledger fields rather than re-asking.
        if (!progress.running && progress.finishedAt !== null) {
          void this.#usageService.settleLedger().catch(() => undefined)
        }
      },
    })
    return this.#ledger
  }

  /**
   * The agents this desk is asked to keep track of.
   *
   * Turning one off is not a filter over the answer — it is a decision not to
   * ask the question, so a switched-off agent costs no request, no token and
   * no file read. Read on every call, so the switch needs no restart.
   */
  #meteredRuntimes(): readonly AgentRuntime[] {
    const off = this.#state.state.preferences['usageOff']
    const ignored = new Set(Array.isArray(off) ? off.filter((id) => typeof id === 'string') : [])
    return [...this.#runtimes.values()].filter((runtime) => !ignored.has(runtime.info.id))
  }

  get #usageService(): UsageService {
    this.#usage ??= new UsageService({
      runtimes: () => this.#meteredRuntimes(),
      withRuntimeRead: (runtime, read) => this.#withRuntimeRead(runtime, read),
      // An out-of-date reading may wake a resting agent once to ask again; it is activity like any read that starts
      // the agent, so the quiet interval puts it back to rest afterwards. An agent removed, or with usage switched off,
      // since the read was scheduled is never started for it: the read goes ahead without waking anything.
      wakeRuntime: (runtime, read) => this.#meteredRuntimes().includes(runtime)
        ? this.#withRuntimeActivity(runtime, async () => {
          await this.#ensureStarted(runtime)
          return read()
        })
        : this.#withRuntimeRead(runtime, read),
      meters: this.#meters,
      historyPath: join(this.#state.directory, 'usage-last-observation.json'),
      historyAllowed: id => this.#meteredRuntimes().some(runtime => runtime.info.id === id),
      historyWarning: runtime => this.#push({ method: 'event', params: { runtime, event: { type: 'notice', class: 'result', level: 'warning',
        message: 'The saved earlier usage reading could not be cleared. It is hidden for now and may remain on this device.' } } }),
      spend: {
        spendFor: (runtime, days) => this.#ledgerService.spendFor(runtime, days),
        turnsFor: (runtime, sinceMs) => this.#ledgerService.turnsFor(runtime, sinceMs),
        requestsFor: (runtime, sinceMs) => this.#ledgerService.requestsFor(runtime, sinceMs),
        valueFor: (runtime, sinceMs) => this.#ledgerService.valueFor(runtime, sinceMs),
      },
      balances: {
        record: (runtime, account, at, remaining, unit, pruneAt) =>
          this.#ledgerService.recordBalance(runtime, account, at, remaining, unit, pruneAt),
        history: (runtime, account, since) => this.#ledgerService.balanceHistory(runtime, account, since),
      },
      onReport: (report) => this.#push({ method: 'usage/updated', params: { report } }),
      onRemoved: (runtime, account) => this.#push({ method: 'usage/removed', params: { runtime, account } }),
      log: (message, details) => this.#logger.warn(message, details),
      // Every report — cached, returned or pushed as `usage/updated` — folds
      // a stored plan fee/budget in right here, the one seam `UsageService`
      // funnels all three through. A `plans.json` that fails to read is
      // logged and the report passes through unmerged (BLOCKING 1, 2).
      overlay: planOverlay(this.#planStore, (message, details) => this.#logger.warn(message, details)),
    })
    return this.#usage
  }

  get #planStore(): PlanStore {
    this.#plans ??= new PlanStore(join(this.#state.directory, 'plans.json'))
    return this.#plans
  }

  /**
   * One account's own stored plan and its matching suggestion — never a
   * runtime's single cached report, which only ever remembers one account
   * (BLOCKING 3). A `plans.json` that fails to read comes back as `refusal`
   * (where and why) rather than rejecting the call, so the card can show it
   * instead of going blank (BLOCKING 2).
   */
  async #readPlan(params: import('@harnessdesk/protocol').PlanReadParams): Promise<import('@harnessdesk/protocol').PlanRead> {
    try {
      const entry = await this.#planStore.entryFor(params.runtime, params.account)
      const suggestion = suggestionFor(params.runtime, params.plan ?? null)
      return { entry, suggestion, refusal: null }
    } catch (error) {
      return { entry: null, suggestion: null, refusal: error instanceof Error ? error.message : String(error) }
    }
  }

  async start(): Promise<void> {
    if (this.#disposed) return
    this.#startCalled = true
    const writer = await acquireDeskWriter(this.#state.directory)
    if (this.#disposed) {
      await writer.release()
      return
    }
    this.#goalWriter = writer
    this.options.startToolGateway?.()
    if (this.#leadEnabled === true) await cleanupLeadClientDoors(this.#state.directory).catch(() => {
      this.#leadListenersAvailable = false
      this.#logger.warn('Lead listener cleanup is unavailable; ordinary desk startup continues')
    })
    await this.#state.load()
    if (this.#disposed) return
    // Capture before a window can replace listPrefs. Migrate rows already on
    // disk now, so subsequent pin edits cannot be undone by the second pass.
    const listPrefs = this.#state.state.preferences['listPrefs'] as Record<string, unknown> | undefined
    const legacyPins = listPrefs?.['pinnedSessions']
    let pendingPins: string[] = []
    let pinMigrationFailed = false
    let pinMigrationError: unknown
    try {
      pendingPins = this.#sessionIndex.migratePins(Array.isArray(legacyPins) ? legacyPins.filter((key): key is string => typeof key === 'string') : [], false)
    } catch (error) {
      // Keep the existing background-upgrade failure path: startup still works,
      // and the legacy preference is not cleared after a failed migration.
      pinMigrationFailed = true
      pinMigrationError = error
    }
    await this.#sweepRemoved(Date.now() - SESSION_REMOVE_UNDO_MS)
    if (this.#disposed) return
    this.#scheduleRemovalSweep()
    await this.#runtimeCache.load()
    for (const runtime of this.#runtimes.values()) runtime.restoreObservations?.(this.#runtimeCache.get(String(runtime.info.id)))
    await this.#seatHeldCards.load().catch((error: unknown) => {
      this.#logger.warn('the Seat held-card history could not be read; unknown work will not rest', {
        error: error instanceof Error ? error.message : String(error),
      })
    })
    const shellFolder = this.#state.state.workspaces[0]?.realPath ?? this.#state.state.workspaces[0]?.path
    // Restore the captured grant, never derive one from Git during startup.
    const shellIdentity = this.#state.state.workspaces[0]?.shellIdentity
    this.#shellProject = isShellProjectIdentity(shellIdentity) ? shellIdentity.project : shellFolder ?? null
    await this.#laneStore.load()
    // A carry-on claim that was mid-send is asked again, never resent; a wait for a reset re-arms.
    void this.#carryOn.restore().catch(() => { this.#logger.warn('Carry-on incidents could not be restored') })
    // Everything that restores a stored setting runs here, after the file has
    // been read, and never in the constructor. Until it did, a board left
    // holding inbound messages came back accepting them, and every plugin's
    // settings came back at their defaults (#258).
    this.#applyBrowserSettings()
    this.#applyTeamSettings()
    await this.#applyPluginSettings()
    await this.#evidence.recoverProcesses()
    await this.#evidence.load().catch((error: unknown) => {
      this.#logger.error('the Seat records this desk keeps could not be read', {
        error: error instanceof Error ? error.message : String(error),
      })
    })
    // A `run_check` checkout a crash left behind goes now: nothing of this launch can be using one yet (#1082).
    await removeCheckoutsLeftBehind(this.#state.directory).catch((error: unknown) => {
      this.#logger.warn('a run_check checkout left behind could not be removed', {
        error: error instanceof Error ? error.message : String(error),
      })
    })
    /* Staged copies no Seat and no approval references are collected once
       per launch, before any Seat can open on one (#895). Kept on any doubt:
       a copy left behind costs disk, one removed too eagerly costs a Seat. */
    await this.#attachmentTrust.digests()
      .then((approved) => (approved === null ? 0 : this.#attachments.collectStaged(approved)))
      .catch((error: unknown) => {
        this.#logger.warn('staged attachment copies could not be collected', { error: error instanceof Error ? error.message : String(error) })
      })
    await migrateDesk(
      this.#state.directory,
      (seats) => importMigrationSeats(seats, this.#evidence.seats),
    ).catch((error: unknown) => {
      this.#logger.error('the rooms could not be loaded', {
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })
    await this.#goalStore.load()
    await this.#team.loadCheckoutJournal()
    for (const id of this.#goalStore.ids()) this.#team.restoreCheckoutRetirements(id, this.#goalStore.checkoutRetirements(id))
    await this.#recoverGoalMail()
    this.#goalsReady = true
    await this.#goals.recover()
    for (const id of this.#goalStore.ids()) this.#refreshSeatActivities(id)
    /* Let through, unlike the runs below: rooms that cannot be read refuse
       the launch. Degraded, this desk would come up with no rooms, and the
       rest of it would believe that — `Flows.load` stops every running run
       whose room it cannot find, on disk — while nothing on screen could say
       otherwise, because the team hangs its problems on a room. The shell
       answers a start that rejects with "could not start" and the sentence
       `Team.load` wrote: the folder, the reason, and what to do. Recorded
       first, so a diagnostics bundle carries it too. */
    await this.#team.load({ journalLoaded: true }).catch((error: unknown) => {
      this.#logger.error('the rooms could not be loaded', {
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })
    for (const view of await this.#goals.list()) {
      this.#team.installProjection(this.#currentGoalBoard(view.goal.id), this.#goalStore.read(view.goal.id).legacy?.roster, { final: this.#goalFinal(view.goal.id) })
    }
    /* After the rooms, because a run reconciles against the board it left
       behind: a quit between the last card of a round finishing and the next
       round opening is a run that has to be asked, on this launch, whether
       its board moved on without it.

       And caught, not let through: a folder of runs that will not open costs
       flows, not the desk. Let through, it would cost every conversation and
       every room — the shell answers a start that rejects with "could not
       start" and quits — the way one silent runtime once held the whole app
       shut. The engine keeps the reason and refuses to start a flow with it,
       which is where somebody meets it; this line is the record. */
    await this.#flows.load().catch((error: unknown) => {
      this.#logger.error('the flow runs this desk keeps could not be read', {
        error: error instanceof Error ? error.message : String(error),
      })
    })
    if (this.#leadEnabled === true) await this.#leadBudgets.recover().catch((error: unknown) => {
      this.#logger.warn('Lead recovery cleanup remains pending', { error: error instanceof Error ? error.message : String(error) })
    })
    // After the runs: a finding command a stop left part-way is settled from
    // its run's own journal, before any Seat can ask for another.
    await this.#findings.recover()
    // Then posting: a send a stop interrupted is read back from the forge, never sent again.
    await this.#publications.recover().catch((error: unknown) => {
      this.#logger.warn('closed rounds could not be queued for posting again', { error: error instanceof Error ? error.message : String(error) })
    })
    // Then triggers, with dispatch held: every journaled firing finished to its
    // held round before any runtime is asked for anything, and before any run resumes.
    await this.#intake.load()
    // Both room and flow recovery can change a Goal's activity. Seed the
    // in-memory comparison point only after they have settled, so the first
    // later change can cross the notification boundary normally.
    await this.#goals.hydrateActivity()
    // Every already-saved Goal's citations, back into the memory plane this
    // launch just constructed fresh — otherwise a citation retained before
    // the last restart reads back as never retained at all (#886-adjacent:
    // found proving phase 12's own CDP walkthrough step, "a citation
    // resolves after the Goal that made it ends").
    await this.#goals.hydrateMemory()
    // Read before anything can be listed: `nameOf` answers synchronously, so
    // a room built before the file was read would show every conversation
    // wearing its agent's name and settle only on the next refresh.
    await this.#names.load()
    await this.#lastPicks.load()
    if (this.#disposed) return
    for (const state of this.#team.states()) this.#indexTeam(state)
    this.#sessionIndexSeed = this.#sessionIndex.seed(this.#state.directory, {
      signal: this.#sessionIndexAbort.signal,
      teamOf: (runtime, id) => this.#indexTeamOf(runtime, id),
      titleOf: (runtime, id) => this.#names.nameOf(runtime, id),
      archiveCapability: (runtime) => this.#runtimes.get(runtime)?.info.capabilities.archiveHistory,
    }).then(async () => {
      if (this.#disposed) return
      if (pinMigrationFailed) throw pinMigrationError
      this.#sessionIndex.migratePins(pendingPins)
      await this.#lastPicks.prune((runtime, id) => this.#sessionIndex.isDeleted(runtime, id)).catch(() => {})
      const currentListPrefs = this.#state.state.preferences['listPrefs'] as Record<string, unknown> | undefined
      if (currentListPrefs && Object.hasOwn(currentListPrefs, 'pinnedSessions')) {
        const { pinnedSessions: _legacy, ...remaining } = currentListPrefs
        await this.#state.setPreferences({ listPrefs: remaining })
      }
      for (const row of this.#sessionIndex.managedCandidates(this.#state.directory)) {
        if (this.#disposed) return
        await this.#sessionWorktrees.remember(row.runtime, row.id).catch(() => {})
      }
    }).catch((error: unknown) => this.#logger.warn('the sidebar index upgrade did not finish', { error: String(error) }))
    // Start capture after the stored names and rooms have recovered, so its
    // first project snapshot cannot describe a partially restored desk.
    this.#provenanceStart = this.#provenance.start().then(() => this.#captureProjects()).catch(() => {
      this.#logger.warn('provenance could not start')
    })
    /* From here on a file changed under any of the roster's roots is one
       notice to every window. Guarded on `#disposed`: everything above this
       point can yield, and a quit landing in one of those gaps must find no
       watch here to leak — `dispose()` cannot close what `start()` has not
       made yet, and does not run again once it has. */
    if (!this.#disposed) {
      this.#agentWatch = new AgentWatch({
        roots: [this.#agents.roots.user, this.#agents.roots.builtin],
        changed: (project) => this.#push({ method: 'agent/changed', params: { project } }),
        log: (message, details) => this.#logger.warn(message, details),
      })
      /* Not awaited: nothing below needs the watch pointed at open projects
         yet, and pointing it asks git once per remembered folder. Awaited
         here, a window's first listing on a stalled volume or a checkout with
         many linked worktrees would wait behind every one of those probes
         before any runtime could start. */
      // A desk restored without a window must also start observing its latest
      // direct project. Successful recovery repoints the watch to the saved identity.
      const latest = this.#state.state.workspaces[0]
      const restoreDirect = latest && typeof latest.path === 'string' &&
        samePath(directFolderPath(latest.path), expectedRecentFolderPath(latest))
        ? this.#recoverActionFolder() : undefined
      void Promise.all([this.#watchProjects(), restoreDirect]).catch((error: unknown) => {
        this.#logger.warn('could not point the roster watch at the open projects', {
          error: error instanceof Error ? error.message : String(error),
        })
      })
    }
    this.#scheduleRetries()
    const preferred = this.#state.state.preferences['activeRuntime']
    const defaultRuntime = (typeof preferred === 'string' ? this.#runtimes.get(preferred) : undefined) ?? this.#runtimes.values().next().value
    if (defaultRuntime) void this.#startOne(defaultRuntime)
    /* Every other agent waits to be asked, and an idle agent reads as ready.
       One whose program was missing, silent or too old last time is the
       exception: drawn idle, it read ready until somebody opened its page
       (#1774). Asked now, in the background, it reads as what it is. */
    for (const runtime of this.#runtimes.values()) {
      if (runtime === defaultRuntime) continue
      if (this.#runtimeCache.get(String(runtime.info.id)).wouldNotStart) void this.#startOne(runtime)
      // A fresh desk has nothing remembered. Discovery can already tell us
      // the program will not run, without launching an unused agent. Its
      // health event seeds the same cache as a failed start (#1778).
      else if (runtime.discoverProgram) {
        void this.#discoverProgram(runtime)
      }
    }
    /* Recovery sends enter the same live-operation start barrier as new work. */
    /* Held firings are released through their gates, and only then is any
       source read: a trigger's run never dispatches before its runtime is up. */
    /* In the documented order: held firings released through their gates
       first, then triggers' runs resume — a trigger's run never advances on a
       resume that overtook its firing's release, or on a budget nobody has
       read yet this launch. A run a person started has neither to wait for,
       so it resumes at once, beside them. Not awaited by start itself. */
    const resumeFailed = (error: unknown): void => {
      this.#logger.warn('flows could not resume', { error: error instanceof Error ? error.message : String(error) })
    }
    void this.#flows.resume('person').catch(resumeFailed)
    void (async () => {
      if (!this.#disposed) {
        await this.#intake.ready().catch((error: unknown) => {
          this.#logger.warn('triggers could not start watching', { error: error instanceof Error ? error.message : String(error) })
        })
      }
      await this.#flows.resume('triggered')
    })().catch(resumeFailed)
    if ((this.options.catalogRefreshMs ?? 1) > 0) this.#catalogs.start()
    this.#startIdleReaper()
    this.onDispose(() => this.#closeLead())
    await this.#features.initialize()
  }

  /**
   * Asks again every runtime whose program could not be found, or would not
   * answer, when it was first asked.
   *
   * The PATH the person's shell builds lands in the background, after the
   * runtimes were first asked (`installs/shell-path.ts`): an agent installed
   * somewhere only that PATH names reads as not installed in those first
   * moments, and one whose launcher needs a folder only that PATH names would
   * not answer. Nothing else would look again until the app restarted. This is
   * the look.
   *
   * What it asks is what a PATH could change, which is `notInstalled` and
   * `unreadable`; a program that was found and would not run for a reason of
   * its own, a program that was too old and one that crashed are not a PATH's
   * doing.
   *
   * It never holds one runtime up behind another: each is judged after its own
   * discovery and start, if either is in flight, and not before. Either may have
   * looked before the PATH landed and fail after it. The start wait ends at
   * the deadline every start has (`startTimeoutMs`), because a start can neither resolve nor
   * reject — an agent that speaks a protocol we do not never answers
   * `initialize` — and the look must not turn off with it.
   */
  async retryProgramLookup(): Promise<void> {
    await this.#askAgain(['notInstalled', 'unreadable'], 'the PATH changed after it was first asked')
  }

  #discoverProgram(runtime: AgentRuntime): Promise<void> {
    const id = String(runtime.info.id)
    const existing = this.#discoveringRuntimes.get(id)
    if (existing) return existing
    this.#discoveryOnlyRuntimes.add(id)
    const discovery = Promise.resolve().then(async () => {
      if (this.#disposed || this.#runtimes.get(id) !== runtime || !this.#discoveryOnlyRuntimes.has(id)) return
      await runtime.discoverProgram?.()
    }).catch((error: unknown) => {
      this.#logger.warn('runtime program discovery failed', { runtime: id, error: String(error) })
    }).finally(() => {
      if (this.#discoveringRuntimes.get(id) === discovery) this.#discoveringRuntimes.delete(id)
    })
    this.#discoveringRuntimes.set(id, discovery)
    return discovery
  }

  /**
   * The asks that follow a first ask whose program was there and would not
   * answer. Armed as the desk starts, so the window never waits on them: each
   * is a timer, `dispose()` clears what is left, and nothing here is awaited.
   *
   * Only `unreadable` is on the schedule. What a missing program waits for is a
   * PATH, which has its own look, and asking an agent that is not installed
   * again every few seconds would only make its row flicker.
   */
  #scheduleRetries(): void {
    if (this.#disposed) return
    let after = 0
    for (const wait of this.options.retryDelaysMs ?? RETRY_DELAYS_MS) {
      after += wait
      const timer = setTimeout(() => {
        void this.#askAgain(['unreadable'], 'it was there and would not answer').catch((error: unknown) => {
          this.#logger.warn('asking an agent again failed', { error: error instanceof Error ? error.message : String(error) })
        })
      }, after)
      timer.unref?.()
      this.#retryTimers.push(timer)
    }
  }

  async #askAgain(reasons: readonly UnavailableReason[], why: string): Promise<void> {
    await Promise.all([...this.#runtimes.values()].map(async (runtime) => {
      const id = String(runtime.info.id)
      // Discovery can still answer about the PATH before this look, just like a start.
      const discovery = this.#discoveringRuntimes.get(id)
      if (discovery) await discovery
      if (this.#disposed || this.#runtimes.get(id) !== runtime) return
      // A runtime replaced during the wait is skipped: the replacement starts with the new PATH anyway.
      // A start in flight is judged once it settles, and `#startOne` is the wait: its own start, up to its deadline.
      if (this.#startingRuntimes.has(id)) await this.#startOne(runtime)
      // Still going after the deadline: left alone. Asking joins it, so there is nothing to ask.
      if (this.#disposed || this.#startingRuntimes.has(id)) return
      const health = runtime.health()
      if (health.state !== 'unavailable' || !reasons.includes(health.reason)) return
      this.#logger.info('asking an agent again', { runtime: id, why })
      if (this.#discoveryOnlyRuntimes.has(id) && runtime.discoverProgram) await this.#discoverProgram(runtime)
      else await this.#startOne(runtime)
    }))
  }

  /**
   * Start one runtime, and give up *waiting* on it after a while.
   *
   * Giving up waiting is not giving up: the attempt runs on, so the only
   * thing the deadline changes is whether one agent can keep the app shut.
   */
  async #startOne(runtime: AgentRuntime, prepared = false): Promise<void> {
    const limit = this.options.startTimeoutMs ?? START_TIMEOUT_MS
    const attempt = this.#waitForRuntimeStop(runtime).then(() => {
      if (runtime.health().state === 'ready') return
      return this.#beginRuntimeStart(runtime, prepared)
    }).then(() => true, () => false)
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<'timeout'>((resolve) => {
      // Not unref'd: a runtime that never settles is the case this deadline is
      // for, and an unref'd timer cannot fire once that hung start is the only
      // work left. The `clearTimeout` below is what keeps a runtime that did
      // start from holding the process open.
      timer = setTimeout(() => resolve('timeout'), limit)
    })
    const outcome = await Promise.race([attempt, deadline])
    clearTimeout(timer)
    if (outcome === 'timeout') {
      this.#logger.warn('runtime is still starting; carrying on without it', {
        runtime: runtime.info.id,
        afterMs: limit,
      })
      return
    }
  }

  #beginRuntimeStart(runtime: AgentRuntime, prepared: boolean): Promise<void> {
    const id = String(runtime.info.id)
    this.#discoveryOnlyRuntimes.delete(id)
    const existing = this.#startingRuntimes.get(id) ?? this.#directRuntimeStarts.get(id)?.promise
    if (existing) return existing
    const attempt = Promise.resolve().then(async () => {
      if (this.#disposed) throw new Error('The desk is closing.')
      if (!prepared) await this.#prepareGateway(runtime)
      const startedAt = performance.now()
      await runtime.start()
      if (this.#disposed) return
      const readyAt = performance.now()
      this.#runtimeCache.update(id, { start: { readyMs: readyAt - startedAt, modelsMs: null } })
      this.#announceReady(runtime)
      void this.#observeRuntime(runtime, readyAt)
    }).catch((error: unknown) => {
      this.#logger.warn('runtime failed to start', { runtime: runtime.info.id, error: String(error) })
      throw error
    }).finally(() => {
      this.#coldRuntimes.delete(id)
      if (this.#startingRuntimes.get(id) === attempt) this.#startingRuntimes.delete(id)
    })
    this.#startingRuntimes.set(id, attempt)
    return attempt
  }

  #warmRuntime(runtime: AgentRuntime): void {
    if (this.#disposed || runtime.health().state === 'ready' || runtime.health().state === 'starting' || this.#startingRuntimes.has(String(runtime.info.id))) return
    const cost = this.#runtimeCache.get(String(runtime.info.id)).start
    if (cost && cost.modelsMs !== null && cost.readyMs + cost.modelsMs < 500) return
    void this.#ensureStarted(runtime).catch(() => {})
  }

  #hasObservation(id: string, method: PropertyKey, args: readonly unknown[]): boolean {
    const cache = this.#runtimeCache.get(id)
    if (method === 'listModels' || method === 'knownModels') return cache.models !== undefined
    if (method === 'getAccount' || method === 'getAccountForPolling') return cache.account !== undefined
    if (method === 'listOptions') return cache.options !== undefined
    if (method === 'defaultSessionOptions') return !args[0] && !args[1] && !(args[2] as { fresh?: boolean } | undefined)?.fresh && cache.sessionOptions !== undefined
    if (method === 'listSkills') return !args[0] && cache.commands !== undefined
    return false
  }

  #rememberObservation(runtime: AgentRuntime, method: PropertyKey, answer: unknown, args: readonly unknown[]): void {
    if (this.#disposed || this.#runtimeSources.get(String(runtime.info.id)) !== runtime) return
    const field = method === 'listModels' || method === 'knownModels' ? 'models'
      : method === 'getAccount' ? 'account' : method === 'listOptions' ? 'options'
      : method === 'defaultSessionOptions' && !args[0] && !args[1] ? 'sessionOptions'
      : method === 'listSkills' && !args[0] ? 'commands' : null
    if (field && answer !== null) this.#recordObservations(runtime, { [field]: answer } as RuntimeObservations)
  }

  #recordObservations(runtime: AgentRuntime, observations: RuntimeObservations): void {
    const id = String(runtime.info.id)
    if (this.#disposed || this.#runtimeSources.get(id) !== runtime) return
    const readyAt = this.#modelsReadyAt.get(id)
    const cost = this.#runtimeCache.get(id).start
    const measured = observations.models !== undefined && readyAt !== undefined && cost
    const patch: CachedRuntime = measured ? { ...observations, start: { ...cost, modelsMs: performance.now() - readyAt } } : observations
    if (measured) this.#modelsReadyAt.delete(id)
    this.#runtimeCache.update(id, patch)
  }

  #observeRuntime(runtime: AgentRuntime, readyAt?: number): Promise<void> {
    const id = String(runtime.info.id)
    if (readyAt !== undefined) this.#modelsReadyAt.set(id, readyAt)
    if (!runtime.observations) return Promise.resolve()
    runtime = this.#runtimeSources.get(id) ?? runtime
    const existing = this.#observingRuntimes.get(id)
    if (existing) return existing
    const observation = this.#withRuntimeRead(runtime, async () => {
      const models = await (runtime.knownModels ? runtime.knownModels() : runtime.listModels()).catch(() => null)
      if (this.#disposed || this.#runtimeSources.get(id) !== runtime || runtime.health().state !== 'ready') return
      if (models !== null) this.#recordObservations(runtime, { models })
      this.#recordObservations(runtime, runtime.observations!())
      this.#push({ method: 'event', params: { runtime: runtime.info.id, event: { type: 'catalog/changed', runtime: runtime.info.id } } })
      this.#push({ method: 'event', params: { runtime: runtime.info.id, event: { type: 'account/changed', runtime: runtime.info.id, background: true } } })
    }).catch(error => {
      this.#logger.debug('runtime observations did not answer', { runtime: id, error: String(error) })
    }).finally(() => {
      if (this.#observingRuntimes.get(id) === observation) this.#observingRuntimes.delete(id)
    })
    this.#observingRuntimes.set(id, observation)
    return observation
  }

  async #ensureStarted(runtime: AgentRuntime, check: () => void = () => {}): Promise<void> {
    if (this.#disposed) throw new Error('The desk is closing.')
    await this.#waitForRuntimeStop(runtime)
    check()
    if (runtime.health().state === 'ready') return
    await this.#beginRuntimeStart(runtime, false)
    check()
  }

  async #waitForRuntimeStop(runtime: AgentRuntime): Promise<void> {
    const stopping = this.#stoppingRuntimes.get(String(runtime.info.id))
    if (stopping) await stopping
  }

  /** Observation protects its in-flight read without becoming new work. */
  async #withRuntimeRead<T>(runtime: AgentRuntime, operation: () => Promise<T>): Promise<T> {
    const id = String(runtime.info.id)
    this.#runtimeReads.set(id, (this.#runtimeReads.get(id) ?? 0) + 1)
    try {
      return await operation()
    } finally {
      const reads = (this.#runtimeReads.get(id) ?? 1) - 1
      if (reads === 0) this.#runtimeReads.delete(id)
      else this.#runtimeReads.set(id, reads)
    }
  }

  async #withRuntimeActivity<T>(runtime: AgentRuntime, operation: () => Promise<T>, session?: string): Promise<T> {
    const id = String(runtime.info.id)
    this.#runtimeActivity.set(id, (this.#runtimeActivity.get(id) ?? 0) + 1)
    this.#idleSince.delete(id)
    const key = session === undefined ? null : sessionKey(id, session)
    if (key !== null) {
      this.#seatQuietSince.delete(key)
      this.#conversationQuietSince.delete(key)
      this.#sessionActivity.set(key, (this.#sessionActivity.get(key) ?? 0) + 1)
    }
    try {
      return await operation()
    } finally {
      if (key !== null) {
        const active = (this.#sessionActivity.get(key) ?? 1) - 1
        if (active === 0) this.#sessionActivity.delete(key)
        else this.#sessionActivity.set(key, active)
      }
      const active = (this.#runtimeActivity.get(id) ?? 1) - 1
      if (active === 0) {
        this.#runtimeActivity.delete(id)
        if (runtime.health().state === 'ready' && this.#runtimeIsIdle(runtime.info.id)) this.#idleSince.set(id, Date.now())
      } else this.#runtimeActivity.set(id, active)
    }
  }

  #startIdleReaper(): void {
    const delay = this.options.idleStopMs ?? IDLE_STOP_MS
    if (delay <= 0 || this.#idleReaper !== null) return
    const cadence = Math.max(10, Math.min(1_000, delay, this.options.seatRestMs ?? SEAT_REST_MS, this.options.sessionRestMs ?? SEAT_REST_MS))
    this.#idleReaper = setInterval(() => {
      for (const runtime of this.#runtimes.values()) void this.#reapIdleRuntime(runtime, delay)
    }, cadence)
    this.#idleReaper.unref?.()
  }

  #runtimeIsIdle(id: RuntimeId, includeReads = true): boolean {
    if ((this.#runtimeActivity.get(String(id)) ?? 0) > 0) return false
    if (includeReads && (this.#runtimeReads.get(String(id)) ?? 0) > 0) return false
    if (this.registry.all().some((record) => record.runtime === id && (
      record.live !== null || record.running.size > 0 || record.approvals.size > 0 ||
      record.tasks.some((task) => task.state === 'running')
    ))) return false
    if (this.registry.all().some((record) => record.runtime === id && record.queue.messages.length > 0)) return false
    return !this.#evidence.seats.all().some((seat) => seat.session.runtime === id && seat.closed === null && !seat.restored && !this.#seatIsResting(seat))
  }

  /** One rule for release and idle shutdown; a Seat that never held work stays live. */
  #seatIsResting(seat: SeatRecord): boolean {
    const key = sessionKey(seat.session.runtime, seat.session.sessionId)
    const runtime = this.#runtimes.get(seat.session.runtime)
    const record = this.registry.get(runtimeId(seat.session.runtime), makeSessionId(seat.session.sessionId))
    const delay = this.options.seatRestMs ?? SEAT_REST_MS
    let changedAt = seat.openedAt
    let quiet = delay > 0 && !seat.closed && !seat.restored && seat.board !== null &&
      runtime?.info.capabilities.resume === true && Boolean(runtime.stopForIdle) &&
      (this.#sessionActivity.get(key) ?? 0) === 0
    if (quiet && seat.board) {
      quiet = (!record || (record.running.size === 0 && record.approvals.size === 0 && record.queue.messages.length === 0 &&
        !record.tasks.some((task) => task.state === 'running') && !this.#queueBusy(record))) &&
        !this.#draining.has(key) && !this.#reattaching.has(key)
      try {
        const board = this.#team.stateFor(seat.board)
        const cards = this.#seatHeldCards.cardsFor(seat, board, (card) => this.#flows.bindingOf(seat.board!, card)?.session)
        // Abandoned is finished too, as the flow engine reads it: a stopped or superseded card holds no more work for this Seat.
        // But only for a conversation that took a prompt, the guard `#personalConversationQuiet` keeps: some agents
        // store nothing for a conversation never prompted, and a later open or send of it would fail as unlisted.
        // A conversation with no handle has nothing left to drop, and its turns are no longer loaded to read.
        const accepted = !record?.live || record.session.turns.some(turn => turn.status !== 'failed' && !isNoticeTurn(turn))
        quiet = quiet && cards.length > 0 && cards.every((card) => card.state === 'done' || (card.state === 'abandoned' && accepted))
        changedAt = Math.max(changedAt, ...cards.map((card) => card.updatedAt))
      } catch {
        quiet = false // An unreadable board is never permission to drop a handle.
      }
    }
    if (!quiet) {
      this.#seatQuietSince.delete(key)
      return false
    }
    const prior = this.#seatQuietSince.get(key)
    if (!prior || prior.changedAt !== changedAt) {
      this.#seatQuietSince.set(key, { since: Date.now(), changedAt })
      return false
    }
    return Date.now() - prior.since >= delay
  }

  async #restSeats(runtime: AgentRuntime): Promise<void> {
    if (this.#disposed || runtime.health().state !== 'ready') return
    for (const seat of this.#evidence.seats.all()) {
      if (seat.session.runtime !== runtime.info.id || !this.#seatIsResting(seat)) continue
      const key = sessionKey(seat.session.runtime, seat.session.sessionId)
      const record = this.registry.get(runtime.info.id, makeSessionId(seat.session.sessionId))
      if (!record?.live || this.#restingSessions.has(key)) continue
      const live = record.live
      try {
        await this.#trackHandleRelease(key, live, async () => {
          if (!this.#seatIsResting(seat) || record.live !== live) return
          await live.close()
          if (record.live === live) {
            record.live = null
            record.detached = false
            await this.#releaseSessionBody(record)
          }
        })
      } catch (error) {
        this.#seatQuietSince.delete(key)
        this.#logger.warn('a finished Seat could not release its conversation', { runtime: runtime.info.id, error: String(error) })
      }
    }
  }

  #withHostHistory(id: RuntimeId, page: Page<SessionSummary>, query?: ListSessionsQuery): Page<SessionSummary> {
    return withCanonicalPaths(() => {
      if (query?.cursor) return page
      const rows = new Map(page.data.map((row) => [String(row.id), row]))
      const cwd = query?.cwd ? canonicalPath(query.cwd) : null
      for (const record of this.registry.all()) {
        const session = record.session
        if (record.runtime !== id || rows.has(String(session.id)) || (cwd !== null && !samePath(cwd, canonicalPath(session.cwd)))) continue
        rows.set(String(session.id), {
          id: session.id,
          runtime: id,
          title: session.title,
          preview: session.preview,
          cwd: session.cwd,
          // A loaded handle can be resting; the host tracks turns separately from status events.
          status: record.live ? { type: record.running.size > 0 ? 'active' : 'idle' } : { type: 'notLoaded' },
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          git: session.git,
        })
      }
      return { ...page, data: [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt) }
    })
  }

  /**
   * Nothing is happening in a personal conversation, and the agent has taken a
   * prompt in it.
   *
   * The second half is not idleness. An agent that stores a conversation at
   * its first accepted message lists nothing for one that has none, so
   * releasing the handle of a conversation it took no prompt in drops the only
   * way back to it: the reopen is refused as unlisted, and so is every send
   * after it.
   *
   * Only a turn the agent took counts. A first prompt it rejected leaves a
   * failed turn and nothing stored, and a warning given while the conversation
   * opened is the host's own (`#leaveAsItIs` makes the same call). The host
   * cannot tell a prompt the agent rejected from one it took and then stopped
   * on, so a failed turn is counted as not taken, which only keeps the handle
   * until a later turn succeeds.
   */
  #personalConversationQuiet(record: SessionRecord): boolean {
    const key = recordKey(record)
    return Boolean(record.live) && record.session.turns.some(turn => turn.status !== 'failed' && !isNoticeTurn(turn)) &&
      record.running.size === 0 && record.approvals.size === 0 &&
      record.queue.messages.length === 0 && !record.tasks.some(task => task.state === 'running') &&
      (this.#sessionActivity.get(key) ?? 0) === 0 && !this.#queueBusy(record) &&
      !this.#draining.has(key) && !this.#reattaching.has(key)
  }

  async #restPersonalConversations(runtime: AgentRuntime): Promise<void> {
    const delay = this.options.sessionRestMs ?? SEAT_REST_MS
    if (this.#disposed || delay <= 0 || runtime.health().state !== 'ready' ||
      !runtime.info.capabilities.resume || !runtime.stopForIdle) return
    // An open Seat rests by its own rule (`#restSeats`). A closed one — released,
    // stopped with its run, or switched away from — is no Seat any more: its
    // conversation rests by the same rule as anyone's, or it would hold its
    // agent's process until the desk restarts (#2321).
    const seats = new Set<string>(this.#evidence.seats.all().filter(seat => seat.closed === null)
      .map(seat => sessionKey(seat.session.runtime, seat.session.sessionId)))
    for (const record of this.registry.all()) {
      if (record.runtime !== runtime.info.id) continue
      const key = recordKey(record)
      if (seats.has(key) || !this.#personalConversationQuiet(record)) {
        this.#conversationQuietSince.delete(key)
        continue
      }
      const changedAt = record.session.updatedAt
      const prior = this.#conversationQuietSince.get(key)
      if (!prior || prior.changedAt !== changedAt) {
        this.#conversationQuietSince.set(key, { since: Date.now(), changedAt })
        continue
      }
      if (Date.now() - prior.since < delay || this.#restingSessions.has(key)) continue
      await this.#releaseQuiet(record)
    }
  }

  /**
   * Lets go of a personal conversation's handle once nothing is happening in
   * it, and keeps the picks it holds so the reopen can put them back.
   *
   * The quiet sweep and archive both release through here. They once kept two
   * copies of what "quiet" means, and archive's had forgotten a send on its way,
   * a reopen in flight and the picks.
   *
   * The handle is dropped even when the agent fails the close: the adapter has
   * let go of its own by then, and one kept here is one nobody is releasing.
   */
  async #releaseQuiet(record: SessionRecord): Promise<void> {
    const key = recordKey(record)
    if (this.#restingSessions.has(key) || !this.#personalConversationQuiet(record)) return
    const live = record.live!
    try {
      await this.#trackHandleRelease(key, live, async () => {
        if (!this.#personalConversationQuiet(record) || record.live !== live) return
        this.#holdPicks(record, live)
        try {
          await live.close()
        } finally {
          if (record.live === live) {
            record.live = null
            record.detached = false
            await this.#releaseSessionBody(record)
          }
        }
      })
    } catch (error) {
      this.#conversationQuietSince.delete(key)
      this.#logger.warn('a quiet conversation could not release its handle', { runtime: record.runtime, error: String(error) })
    }
  }

  /** Publish the release before the handle yields so new sends and opens wait for it. */
  async #trackHandleRelease(key: string, live: AgentSession, close: () => Promise<void>): Promise<void> {
    const resting = Promise.resolve().then(close)
    this.#restingSessions.set(key, resting)
    this.#restingHandles.set(key, live)
    try { await resting } finally {
      if (this.#restingSessions.get(key) === resting) { this.#restingSessions.delete(key); this.#restingHandles.delete(key) }
    }
  }

  async #closePane(record: SessionRecord): Promise<void> {
    const key = recordKey(record), original = record.live
    const prior = this.#restingSessions.get(key)
    if (prior) await prior
    const live = record.live
    if (live && live !== original) return
    const releaseBody = async () => {
      // Closing its pane keeps the conversation's durable Team membership.
      record.live = null
      record.detached = false
      record.cacheClosed = true
      await this.#releaseSessionBody(record, true)
    }
    if (!live) return releaseBody()
    let saving: Promise<void> | undefined
    await this.#trackHandleRelease(key, live, async () => {
      if (this.#runtimes.get(record.runtime)?.info.capabilities.resume) this.#holdPicks(record, live)
      await live.close()
      // The peer is retired. A new open may proceed while the old body's guarded save settles.
      if (!record.live || record.live === live) saving = releaseBody()
    })
    await saving
  }

  /**
   * Keeps the picks made in a handle that is about to go, for the reopen to put
   * back. A quiet release and a pane the person closes both hold them here, so
   * what "the picks" means is written once.
   */
  #holdPicks(record: SessionRecord, live: AgentSession): void {
    record.restedOptions = Object.fromEntries(live.options().map(option => [option.id, option.currentValue]))
  }

  /**
   * Writes down what a turn started on: the model and the effort the person
   * saw in the composer, whether they picked them or the agent chose. It is
   * what a restart reopens the conversation on (#2349).
   */
  #rememberPicks(record: SessionRecord): void {
    const picks: Record<string, string> = {}
    const labels: Record<string, string> = {}
    const categories: Record<string, 'model' | 'thought_level'> = {}
    // The live handle is what the agent just ran on; the snapshot is only what
    // the renderer was last told, and can trail it.
    for (const option of record.live?.options() ?? record.session.options ?? []) {
      // The host's own Approvals choice comes back after a restart too; a
      // seat's reopen drops an Allow (`seatApprovalsRefusal`).
      if (option.id === HOST_APPROVALS_OPTION_ID && option.type === 'select') { picks[option.id] = String(option.currentValue); continue }
      if (option.type !== 'select' || (option.category !== 'model' && option.category !== 'thought_level' && option.id !== 'model')) continue
      picks[option.id] = option.currentValue
      categories[option.id] = option.id === 'model' || option.category === 'model' ? 'model' : 'thought_level'
      const label = option.choices.find(choice => choice.value === option.currentValue)?.label
      if (label) labels[option.id] = label
    }
    void this.#lastPicks.set(record.runtime, record.session.id, { picks, labels, categories }).catch(error =>
      this.#logger.warn('the picks a turn ran on could not be saved', { runtime: record.runtime, error: String(error) }))
  }

  /**
   * Writes down a conversation's Approvals choice the moment the person
   * changes it, so a restart reopens it on that choice even when no turn ran
   * after the change. Ask me is written too: turning Allow off is a choice.
   */
  #rememberApprovals(runtime: RuntimeId, id: SessionId): void {
    const option = this.registry.get(runtime, id)?.live?.options().find(one => one.id === HOST_APPROVALS_OPTION_ID)
    const value = option?.type === 'select' ? String(option.currentValue) : null
    void this.#lastPicks.set(runtime, id, withApprovalsPick(this.#lastPicks.of(runtime, id), value)).catch(error =>
      this.#logger.warn('the conversation’s Approvals choice could not be saved', { runtime, error: String(error) }))
  }

  async #reapIdleRuntime(runtime: AgentRuntime, delay: number): Promise<void> {
    await this.#restSeats(runtime)
    await this.#restPersonalConversations(runtime)
    const id = String(runtime.info.id)
    if (!runtime.stopForIdle || runtime.health().state !== 'ready' || !this.#runtimeIsIdle(runtime.info.id, false)) {
      this.#idleSince.delete(id)
      return
    }
    const since = this.#idleSince.get(id) ?? Date.now()
    this.#idleSince.set(id, since)
    // A poll spanning the deadline defers stop, but preserves the deadline.
    if ((this.#runtimeReads.get(id) ?? 0) > 0) return
    if (Date.now() - since < delay || this.#stoppingRuntimes.has(id)) return
    await this.#recycleRuntime(runtime).catch(() => false)
  }

  async #recycleRuntime(runtime: AgentRuntime): Promise<boolean> {
    const id = String(runtime.info.id)
    if (!runtime.stopForIdle || runtime.canStopForIdle?.() === false || runtime.health().state !== 'ready' || !this.#runtimeIsIdle(runtime.info.id) || this.#stoppingRuntimes.has(id)) return false
    // Publish the barrier before the process stop can yield. A live operation
    // arriving now waits for this reap, then shares the next start.
    const stopping = Promise.resolve().then(async () => {
      if (!this.#runtimeIsIdle(runtime.info.id) || runtime.health().state !== 'ready') return false
      return runtime.stopForIdle!()
    })
    this.#stoppingRuntimes.set(id, stopping)
    try {
      return await stopping
    } catch (error) {
      this.#logger.warn('an idle runtime did not stop cleanly', { runtime: runtime.info.id, error: String(error) })
      throw error
    } finally {
      if (this.#stoppingRuntimes.get(id) === stopping) this.#stoppingRuntimes.delete(id)
      this.#idleSince.delete(id)
    }
  }

  #announceReady(runtime: AgentRuntime): void {
    this.#logger.info('runtime ready', { runtime: runtime.info.id, version: runtime.info.version })
    void this.#checkForUpdate(this.#runtimes.get(runtime.info.id) ?? runtime)
    void this.#reconcileIndexArchive(runtime)
  }

  /** How many conversations have a turn running, which a quit would cut off. */
  workingConversations(): number {
    return this.registry.all().filter((record) => record.running.size > 0).length
  }

  dispose(): Promise<void> {
    if (this.#shutdown) return this.#shutdown
    this.#disposed = true
    this.#shutdown = this.#finishShutdown()
    return this.#shutdown
  }

  /**
   * A quit ends every turn still running, because the agents are this
   * process's children. Written down first, before any runtime is told, as
   * turns the quit cut: otherwise the stored copy still says "in progress" and
   * a later read, meeting a backend that replays the same turn with no end,
   * calls it finished — with the time the app stayed closed counted as work.
   */
  #cutRunningTurns(): void {
    const now = Date.now()
    // Events from the dying agents cannot undo this: `dispose()` has already
    // set `#disposed`, which the event intake checks first, and the runtime
    // subscriptions are removed before the transcripts flush.
    for (const record of this.registry.all()) {
      if (record.running.size === 0) continue
      // One record that will not cut must not stop the quit for the others.
      try {
        for (const id of [...record.running]) {
          const turn = record.session.turns.find((entry) => entry.id === id)
          if (turn) this.registry.apply(record.runtime, { type: 'turn/completed', sessionId: record.session.id, turn: cutTurn(turn, now) })
          record.running.delete(id)
        }
        if (!record.transcriptIncomplete && !this.#recoveredTranscriptBases.has(record.bodyGeneration)) {
          this.#transcripts.record(record.session, { now: true, insight: this.#turnInsight.forSession(record.runtime, record.session.id), generation: record.bodyGeneration, revision: record.bodyRevision, authorityEpoch: record.bodyAuthorityEpoch })
        }
        this.#recordSessionIndex(record.session, true)
      } catch (error) {
        this.#logger.warn('a turn cut by the quit could not be recorded', { error: String(error) })
      }
    }
  }

  async #finishShutdown(): Promise<void> {
    this.#cutRunningTurns()
    this.#computerTurns.clear()
    // A phone's session starts ending first, so its windows go back while the helper can still be asked; it is
    // awaited once every runtime has been told the quit has begun (nothing here may yield before that).
    const phoneScreenGone = this.options.phoneScreen?.dispose().catch(() => {})
    this.options.computer?.engine.dispose()
    const featuresClosed = this.#features.close()
    this.#leadLifetime?.seal()
    this.#mobileService?.service.seal()
    this.#retiredPersonTurns.clear()
    this.#seenTurnIds = new WeakMap()
    this.#unsubscribeChatRoots()
    this.#unsubscribeApprovals()
    this.#leadBudgets.stopMetering()
    // close() latches Lead dispatch synchronously, before ordinary teardown yields.
    const leadClosed = this.#leadService?.close().catch(() => { this.#logger.warn('Lead shutdown cleanup remains pending') })
    this.#discoveryOnlyRuntimes.clear()
    this.#sessionIndexAbort.abort()
    clearTimeout(this.#removalSweep)
    this.#historyImport.close()
    clearTimeout(this.#cacheEvictionTimer)
    for (const start of this.#directRuntimeStarts.values()) start.reject(new Error('The desk is closing.'))
    this.#directRuntimeStarts.clear()
    for (const reads of this.#accountReads.values()) reads.dispose()
    this.#accountReads.clear()
    this.#seatActivities.dispose()
    if (this.#idleReaper !== null) clearInterval(this.#idleReaper)
    this.#idleReaper = null
    for (const timer of this.#retryTimers.splice(0)) clearTimeout(timer)
    // No Seat reaches a server past this point: every live grant is revoked,
    // every exchange in flight is aborted, and the gateway's socket is closed.
    // (Synchronous: nothing here may yield before every runtime is told, below.)
    this.#harnessDeskAccount.close()
    this.#attachments.revokeAll()
    this.#attachmentAbort.abort()
    // A server a connection test started stops with the desk, its whole group.
    this.#mcpConnectionTests?.dispose()
    this.#catalogs.stop()
    this.#agentWatch?.dispose()
    // Cancels every v2 release still waiting on a Seat's turn to end: no
    // timer of this class's own outlives the process (#1027).
    this.#flows.dispose()
    // No carry-on retry or reset fallback fires into a closing desk.
    this.#carryOn.close()
    // No save preview survives the host: an apply from here on refuses, and one in flight finishes on its queue.
    this.#authoring.close()
    /* Triggers stop first: no new admission, no poll, no budget sweep and no
       meter read from here on; what is in flight is abandoned with its cursor
       kept, and awaited below before the runs and the Goals are flushed. */
    const intakeClosed = this.#intake.close().catch((error: unknown) => {
      this.#logger.warn('triggers did not close cleanly', { error: error instanceof Error ? error.message : String(error) })
    })
    /*
      Every runtime is told the quit has begun before anything below can yield.

      The runtimes refuse to spawn once disposed, and that refusal is only as
      early as the `dispose()` that arms it. Awaited in place, three lines down,
      it was not early enough: the teardown yields at the terminals, the
      transcripts and the gateways first, and a catalogue re-read parked
      mid-restart — or a crash-recovery restart on its own backoff — could wake
      in any of those gaps to a runtime that had not been disposed yet, pass
      both its gates, and put an agent, the CLI it drives and that CLI's MCP
      servers into a host that is halfway out. The later `dispose()` did still
      reap that family, so this was waste and a race rather than an orphan, but
      "dispose is terminal" is the property this whole change exists to give,
      and it was not true for the first three awaits of the quit.

      `map` runs every `dispose()` up to its first yield before any of them
      continues, so by the end of this statement every runtime has its flag
      set. The work carries on where it did; only the announcement moved.

      Each is caught on its own for two reasons. A rejection here would sit
      unhandled across the awaits below — fatal in this process — and a single
      `Promise.all` rejection used to abandon the rest of the quit: the clear
      and the team flush after it never ran.
    */
    const runtimesGone = Promise.all(
      [...this.#runtimes.values()].map((runtime) =>
        runtime.dispose().catch((error) => {
          this.#logger.warn('a runtime did not shut down cleanly', {
            runtime: runtime.info.id,
            error: String(error),
          })
        }),
      ),
    )
    const removedGone = Promise.all([...this.#removalDisposals].map(stopping => stopping.catch(() => {}))).then(async () => {
      const failed = [...this.#failedRuntimeDisposals]
      this.#failedRuntimeDisposals.clear()
      await Promise.all(failed.map(runtime => Promise.resolve().then(() => runtime.dispose()).catch(error => {
        this.#logger.warn('a removed runtime still did not shut down cleanly', { runtime: runtime.info.id, error: String(error) })
      })))
    })
    await phoneScreenGone
    // Every runtime is now fenced. Drain a pending feature transition before reading
    // its final Mobile owner: an already-admitted enable may still publish that owner.
    await featuresClosed
    await this.#mobileService?.close().catch(() => { this.#logger.warn('Mobile shutdown cleanup remains pending') })
    this.#mobileService = null
    await leadClosed
    for (const disposer of this.#disposers.splice(0)) {
      await Promise.resolve()
        .then(disposer)
        .catch((error: unknown) => this.#logger.warn('a teardown did not finish cleanly', { error: String(error) }))
    }
    for (const unsubscribe of this.#subscriptions) unsubscribe()
    this.#subscriptions.length = 0
    for (const list of this.#runtimeSubscriptions.values()) for (const off of list) off()
    this.#runtimeSubscriptions.clear()
    await this.#terminals.dispose()
    clearTimeout(this.#removalSweep)
    await this.#loadouts.close()
    let transcriptFailure: unknown
    await this.#carryOn.storageIdle()
    /* A read that met protected changes leaves its recovered body to be saved
       by the next reopen, release or event, and a conversation read once and
       never touched again reaches the quit with none of those. Every runtime
       subscription is gone by now, so no event changes a body from here on;
       save each quiet one while the transcript store is still open, before the
       flush that would otherwise refuse its protected write (#2280). */
    const recoveredFailure = await this.#saveQuietRecoveredTranscripts()
    try { await this.#transcripts.flush() } catch (error) { transcriptFailure = error }
    // A pick written as a turn began may still be queued; a headless exit right
    // after would end it half-written.
    await this.#lastPicks.settled()
    // One that failed (an Approvals change, say) is tried once more, so the
    // file does not keep an older choice the person had turned off.
    await this.#lastPicks.flush().catch(error => this.#logger.warn('the remembered picks could not be saved', { error: String(error) }))
    transcriptFailure ??= recoveredFailure
    await this.#removalSweepWork
    for (const session of this.#indexPending.values()) this.#recordSessionIndex(session, true)
    await this.#sessionIndexSeed
    // No page or readiness retry can start after the disposed flag above.
    // Drain existing authority reads before closing their index and repo queue.
    await Promise.all(this.#indexArchiveReads.values())
    await this.#sessionIndexRepos.close()
    await this.#storage.close()
    await this.#sessionWorktrees.settled()
    this.#sessionIndex.close()
    await this.#gateways.dispose()
    this.#usage?.dispose()
    await this.#usage?.flushHistory()
    this.#ledger?.close()
    await runtimesGone
    await removedGone
    await this.#runtimeCache.flush()
    await Promise.all(this.#runtimeNoticeWrites)
    transcriptFailure ??= await this.#recoveredSavesSettled()
    if (this.#pendingTranscriptOverlays.size || this.#recoveredTranscriptBases.size || this.#conflictingTranscripts.size) {
      transcriptFailure = new Error(`Conversation activity remains unsaved because its saved history is unavailable. ${this.#unsavedTranscriptSummary()}`, { cause: transcriptFailure })
    }
    try { await this.#transcripts.close() } catch (error) { transcriptFailure ??= error }
    this.#runtimes.clear()
    this.#discoveringRuntimes.clear()
    /* Every seat parked inside `await_work` is a tool call held open, and a
       held tool call across a quit is a turn that never ends. */
    this.#team.stopWaiting('the desk is closing')
    for (const held of [...this.#heldAnswers.values()]) held.answer('unanswered')
    this.#questions.close()
    await intakeClosed
    await this.#flows.flush()
    await this.#publications.idle()
    await this.#findings.close()
    await this.#team.flush()
    await this.#provenanceStart
    await this.#provenance.close().catch(() => {
      this.#logger.warn('provenance observations could not be saved')
    })
    await this.#evidence.close()
    await this.#goalStore.flush()
    await this.#goalWriter?.release()
    this.#goalWriter = null
    /* Last, because everything above it can still record. `append` is called
       from the event fan-out and returns before its write lands, so a quit
       that did not wait here was only the *request* to stop writing: the last
       approval of a session was still appending to `audit.ndjson` after
       `dispose()` had resolved. */
    await this.#audit.flush()
    if (transcriptFailure) throw transcriptFailure
  }

  #onLeadDispose(disposer: () => Promise<void> | void): void { this.#leadDisposers.push(disposer) }

  async #closeLead(): Promise<void> {
    this.#leadLifetime?.seal()
    await this.#leadRestoring.catch(() => {})
    await this.#leadAssembly?.idle()
    this.#leadClosing = true
    await this.#leadService?.close()
    await this.#leadLifetime?.drain()
    this.#leadControls?.close()
    await this.#leadControls?.idle()
    await this.#leadMemoryOpen?.catch(() => {})
    // Drain listeners and timers before releasing the journal lease. Failed cleanup remains retryable.
    while (this.#leadDisposers.length) {
      await this.#leadDisposers[0]!()
      this.#leadDisposers.shift()
    }
    // Disposers remove producers first. Stores may have queued writes from journal callbacks
    // or a refresh which began before the fence; the lease still belongs to them here.
    for (const store of this.#leadStores) await store.idle()
    this.#leadStores.length = 0
    await this.#leadAssembly?.close()
    this.#leadLifetime = null
    this.#leadAssembly = null
    this.#leadService = null
    this.#leadClosing = false
    this.#leadControls = null
    this.#leadChats = null
    this.#leadAutomatic = null
    this.#leadRepeats = null
    this.#leadTick = null
    this.#leadHasWorkerRules = null
    this.#leadAutoApproval = null
    this.#leadOwnsWorker = null
    this.#leadMemoryOpen = null
    this.#leadMemoryReady = null
  }

  async #stopFeatureOwnedRuns(): Promise<void> {
    // Corrupt preferences may have prevented journal assembly. The Flow's own binding still proves ownership.
    const results = await Promise.allSettled(this.#flows.leadRuns().map(async run => {
      this.#flows.interruptChecks(run.goal)
      await this.#flows.stopRun(run.id, 'lead-disabled', 'desk')
    }))
    if (results.some(result => result.status === 'rejected')) throw Error('Lead work still needs shutdown cleanup.')
  }

  async #setFeature(feature: 'lead' | 'mobile', enabled: boolean): Promise<void> {
    if (this.#disposed) throw new Error('The desk is closing.')
    if (feature === 'mobile') {
      // The account's phone list is polled only while Mobile is on: each poll reads the account database.
      // Off goes first, so a phone link that fails to close cannot leave the poll running.
      if (enabled) {
        this.#mobileService ??= await startPhoneLink(this, this.#logger,
          { ...this.options.phoneLink, name: () => this.#harnessDeskAccount.deskName(), home: this.#state.directory, account: this.phoneRelayAccount(), available: () => !this.#disposed && !this.#features.read().problem,
            threadVisible: (runtime, id) => this.#sessionIndex.isOwn(runtimeId(runtime), makeSessionId(id), true),
            approvalRisk: (runtime, id, approval) => this.#phoneWorkView().pushRisk(runtime, id, approval) })
        this.#harnessDeskAccount.watchPhones(true)
      // The phone is told why it is dropped, so it can say Mobile was turned off here instead of that the computer sleeps.
      } else { this.#harnessDeskAccount.watchPhones(false); await this.#mobileService?.close('mobile-off'); this.#mobileService = null }
      return
    }
    if (!enabled) {
      // Fence admissions before waiting for the in-flight restore or stop. Failure stays visible and retryable.
      this.#leadReady = false
      this.#leadLifetime?.seal()
      await this.#leadRestoring.catch(() => {})
      await this.#leadAssembly?.idle()
      if (!this.#leadClosing) await this.#leadService?.setEnabled(false)
      await this.#closeLead()
      this.#leadEnabled = false
      if (this.#features.read().problem) {
        await this.#stopFeatureOwnedRuns()
        await cleanupLeadClientDoors(this.#state.directory)
      }
      return
    }
    if (this.#leadEnabled && this.#leadReady) return
    if (this.#leadService || this.#leadAssembly) {
      if (!this.#leadClosing) await this.#leadService?.setEnabled(false)
      await this.#closeLead()
    }
    await cleanupLeadClientDoors(this.#state.directory)
    await this.#leadBudgets.recover()
    this.#leadListenersAvailable = true
    this.#leadEnabled = true
    this.#leadReady = true
    this.#leadLifetime = new LeadLifetime(() => !this.#features.read().problem && this.#features.read().lead && this.#leadReady && !this.#disposed)
    this.#leadAssembly = this.#assembleLead()
    try {
      this.#leadRestoring = this.#leadAssembly.restore()
      await this.#leadRestoring
    } catch (error) {
      this.#leadReady = false
      await this.#closeLead()
      this.#leadEnabled = false
      throw error
    }
  }

  /** One host-owned supervisor, enabled explicitly by the authenticated Lead
   * service owner in the next slice step. Construction itself never spawns. */
  createLeadService(options: Pick<LeadServiceOptions, 'journal' | 'project' | 'model' | 'seats' | 'prices' | 'resolveTool' | 'freezePlan' | 'readEvidence' | 'createSupervisor' | 'messagesTransport' | 'probeRuntime'> & { readonly recovery?: { readonly now: () => number; readonly schedule: (run: () => void, delay: number) => () => void }
    /** The stored conversation (the context engine); absent, each request is rebuilt from the thread's words. */
    readonly context?: LeadContextStore }): LeadService {
    if (this.#leadEnabled !== true) throw leadRefusal('lead-unavailable')
    if (this.#disposed) throw new Error('lead-host-closed')
    if (!this.#leadListenersAvailable) throw new Error('lead-listener-unavailable')
    if (!this.#leadReady) throw new Error('lead-host-starting')
    if (this.#leadService) throw new Error('lead-service-exists')
    const { journal, project } = options
    const lifetime = this.#leadLifetime ?? new LeadLifetime(() => !this.#features.read().problem && this.#features.read().lead && this.#leadReady && !this.#disposed)
    this.#leadLifetime = lifetime
    const leadAvailable = lifetime.available
    const chatControl = this.#chatControlStore()
    this.#leadChatControl = chatControl
    this.#leadChatProject = project
    this.#leadJournal = journal
    // The phone lists sessions from what the store holds in memory, so read the persisted record now: after a
    // restart, a chat the Lead still directs should never list as the person's until something else reads it.
    void chatControl.list(project.path).catch(() => {})
    const checkedControl = async <T>(root: string, work: () => Promise<T>): Promise<T> => {
      const failure = chatControl.failure
      try {
        const result = await work()
        if (failure && !chatControl.failure) this.#push({ method: 'lead/chats/controlChanged', params: chatControl.current(root) })
        return result
      }
      catch (error) {
        if (chatControl.failure) this.#push({ method: 'lead/chats/controlChanged', params: { ...chatControl.current(root), problem: chatControl.failure } })
        throw error
      }
    }
    // One timer for the soonest reminder, armed once the minute tick exists below; every ledger change re-arms it.
    let reminderTimer: LeadReminderTimer | null = null
    // The short names the Lead knows chats by, kept in its journal (`lead/chat-handles.ts`).
    const handles = leadChatHandlesPort({ journal, project: () => project.path, model: id => {
      const at = id.indexOf(':'), held = at > 0 ? this.registry.get(runtimeId(id.slice(0, at)), makeSessionId(id.slice(at + 1))) : undefined
      return held ? sessionModel(held.session) : null
    } })
    // The work ledger: one record per piece of work, its stages read from the same desk state the phone shows.
    const work = new LeadWorkLedger({ file: join(this.#state.directory, 'lead', 'work.json'), now: () => Date.now(),
      project: () => folderName(project.path),
      chat: id => this.#leadChats?.workState(id) ?? null,
      handle: id => handles.of(id),
      teams: async () => new Map((await this.#goals.list()).map(view => {
        const latest = this.#flows.executionSummaries({ team: view.goal.id, active: false })[0]
        const { stage, reason } = view.stage === undefined ? teamLeadStage(view, latest ? { state: latest.state } : null) : { stage: view.stage, reason: view.stageReason ?? 'idle' }
        return [view.goal.id as string, { stage, reason, done: view.goal.state === 'wrapped' }] as const
      })),
      pullRequests: () => {
        const pr = journal.state.pr
        return pr ? [{ ref: `${pr.repository}#${pr.number}`, state: pr.state, failing: pr.check?.state === 'failed' }] : []
      },
      replies: () => journal.state.messages.reduce((mark, message) => message.role === 'assistant' ? Math.max(mark, message.revision) : mark, 0),
      asked: () => journal.state.messages.reduce((mark, message) => message.role === 'user' && (message.source === undefined || message.source === 'person') ? Math.max(mark, message.revision) : mark, 0),
      approvedRetry: (item, attempt, question) => this.#leadPresence?.approvedRetry(item, attempt, question) ?? null,
      noted: text => this.#logger.warn(text),
      revision: () => journal.state.seq,
      publish: board => { this.#push({ method: 'lead/work/changed', params: board }); void reminderTimer?.arm() },
    })
    this.#leadWork = work
    this.#leadStores.push(work)
    this.#onLeadDispose(journal.validateRetryAsks((ask, id) => work.validateRetryAsk(ask, id)))
    this.#onLeadDispose(() => { if (this.#leadWork === work) this.#leadWork = null })
    // #2144: each reply the Lead writes says the reminders its turn's cards called owed, so they are marked said once,
    // on the board both surfaces read and in the cards of every later turn. The turn is the newest user message before
    // the reply (the person's, a wake's or a trigger's); a reminder that fired after it began waits for the next reply.
    // Only the Lead model's own reply counts: a notice the host writes meanwhile (a takeover, a refused repeat) told
    // the person nothing about the reminder.
    let repliedAt = journal.state.messages.reduce((mark, message) => message.role === 'assistant' ? Math.max(mark, message.revision) : mark, 0)
    this.#onLeadDispose(journal.onChange(() => {
      const messages = journal.state.messages
      for (const [index, message] of messages.entries()) {
        if (message.role !== 'assistant' || message.revision <= repliedAt) continue
        repliedAt = message.revision
        const turn = messages.slice(0, index).findLast(earlier => earlier.role === 'user')
        if (turn && journal.isModelReply(message.id)) void lifetime.run(() => work.saidInReply(turn.revision)).catch(() => { this.#logger.warn('The Lead work ledger could not mark a reminder said') })
      }
    }))
    // Presence: seen marks per device, the away digest, the morning brief and the state of each ask. Built from the
    // ledger and the journal; only the optional paragraph reaches the smaller model, and its cost is counted.
    const observe = createLeadDigestObserver({ prices: options.prices, transport: options.messagesTransport ?? leadProviderTransport,
      resolveKey: async () => (await this.#credentials.leadStatus('anthropic')).configured ? await this.#credentials.resolveLead('anthropic') : null })
    const presence = new LeadPresenceStore({ file: join(this.#state.directory, 'lead', 'presence.json'), now: () => Date.now(),
      spent: () => { const budget = journal.state.budget; if (!budget) return 0; const spend = leadBudgetProjection(budget, Date.now()); return spend.leadUsdMicros + spend.workerUsdMicros },
      board: () => work.board('all'), waiting: () => leadWaitingDecisions(journal.state), revision: () => journal.state.seq, messages: () => journal.state.messages,
      quiet: async () => leadQuietAt(await this.#leadPlanner().readSchedule(), new Date()), name: () => leadDisplayName(journal.state.name),
      // What else a digest tells, from the same records the Work list, the Inbox and Settings read.
      desk: () => this.#phoneWorkspaceView().deskSummary({ limit: 20 }),
      stoppedChat: id => {
        const at = id.indexOf(':')
        if (at <= 0) return false
        const runtime = runtimeId(id.slice(0, at)), session = makeSessionId(id.slice(at + 1))
        const held = this.registry.get(runtime, session)
        return held ? held.session.turns.at(-1)?.status === 'interrupted' : this.#transcripts.lastTurnStopped(runtime, session)
      },
      memory: async () => (await this.#leadMemory()).entries(),
      settings: async () => (await this.#leadAutonomy?.view())?.changes ?? [],
      observe: input => observe(input).catch(() => null), briefGate: async () => await this.#leadAutonomy?.gate('brief') ?? 'act',
      push: notice => this.#push({ method: 'lead/presence/changed', params: { notice } }),
      changed: () => this.#push({ method: 'lead/presence/changed', params: {} }) })
    this.#leadPresence = presence
    this.#leadStores.push(presence)
    // Autonomy: Off / Observe / Act per proactive kind, the person's rule sections and the goal deadline. Host-enforced.
    const autonomy = new LeadAutonomyStore({ file: join(this.#state.directory, 'lead', 'autonomy.json'), now: () => Date.now(), journal,
      goal: () => { const budget = journal.state.budget; return budget ? { id: budget.logicalGoalId, open: !['accepted', 'declined', 'stopped'].includes(journal.state.phase) } : null },
      report: text => journal.appendReply(text),
      changed: () => { this.#push({ method: 'lead/presence/changed', params: {} }); this.#push({ method: 'lead/autonomy/changed', params: {} }) },
      // Where a proposal card sits (under the Lead's next reply), and whether the person has written since a No.
      seq: () => journal.state.seq, personSeq: () => this.#leadPersonSeq(), receipt: text => this.#leadReceipt(text) })
    this.#leadAutonomy = autonomy
    this.#leadStores.push(autonomy)
    void autonomy.attach().catch(() => { this.#logger.warn('The Lead autonomy settings could not be read') })
    this.#onLeadDispose(() => { if (this.#leadAutonomy === autonomy) this.#leadAutonomy = null })
    // An ask's clock starts when the journal appends it, not when somebody first looks at the thread.
    this.#onLeadDispose(journal.onChange(() => { void lifetime.run(() => presence.observe()).catch(() => {}) }))
    this.#onLeadDispose(() => { if (this.#leadPresence === presence) this.#leadPresence = null })
    let workTimer: ReturnType<typeof setTimeout> | null = null
    const pokeWork = () => {
      work.stale()
      if (workTimer || this.#disposed || !this.#leadReady) return
      workTimer = setTimeout(() => { workTimer = null; void lifetime.run(() => work.refresh()).catch(() => { this.#logger.warn('The Lead work ledger could not refresh') }) }, 250)
      workTimer.unref?.()
    }
    this.#onLeadDispose(() => { if (workTimer) clearTimeout(workTimer) })
    // An approved plan is work too: its Teams and pull request join one item, made once per goal.
    let goalLinks = ''
    const syncGoal = () => {
      const state = journal.state, goal = state.budget?.logicalGoalId, contract = state.contract
      const teams = contract ? leadPlanRuns(state).map(run => run.teamId).filter((team): team is string => typeof team === 'string') : []
      if (!goal || !contract || !teams.length) return
      const prs = state.pr ? [`${state.pr.repository}#${state.pr.number}`] : []
      // A plan drafted for an issue or pull request names it, so it joins the item that thread is already on (a mention's).
      const thread = state.origin && (state.origin.source === 'issue' || state.origin.source === 'pull-request') && /^[^\s/#]+\/[^\s/#]+#[1-9][0-9]*$/.test(state.origin.subject)
        ? state.origin : null
      const issues = thread?.source === 'issue' ? [thread.subject] : []
      if (thread?.source === 'pull-request' && !prs.includes(thread.subject)) prs.push(thread.subject)
      const signature = JSON.stringify([goal, teams, prs, issues])
      if (signature === goalLinks) return
      goalLinks = signature
      const kind = state.origin?.source === 'schedule' ? 'repeat' as const : state.origin ? 'trigger' as const : 'person' as const
      void lifetime.run(() => work.attach({ kind, ref: `goal:${goal}`, title: contract.goal }, { teams, prs, issues })).then(pokeWork, () => { goalLinks = '' })
    }
    this.#onLeadDispose(journal.onChange(() => { syncGoal(); pokeWork() }))
    const WORK_EVENTS = new Set(['session/started', 'session/status', 'session/closed', 'turn/started', 'turn/completed', 'approval/requested', 'approval/resolved'])
    this.#onLeadDispose(this.addBroadcaster(notification => {
      if (notification.method === 'goal/changed' || notification.method === 'session/indexChanged' || notification.method === 'session/removed' ||
        (notification.method === 'event' && WORK_EVENTS.has(notification.params.event.type))) pokeWork()
    }))
    this.#leadChatCancellation = async (id, count) => { const handle = handles.of(id); await journal.appendReply(`Host notice: ${count} queued Lead message${count === 1 ? ' was' : 's were'} not delivered because the person took over chat ${handle ? `${handle} (${id})` : id}.`) }
    const pacing = pacingPort({
        startableAgents: () => this.#phoneWorkView().startableAgents().map(String),
        infoOf: id => { const known = this.#runtimes.get(runtimeId(id)); return known ? this.#infoOf(known) : undefined },
        defaultRuntime: () => {
          const preferred = this.#state.state.preferences['activeRuntime']
          return ((typeof preferred === 'string' ? this.#runtimes.get(runtimeId(preferred)) : undefined) ?? this.#runtimes.values().next().value)?.info.id ?? null
        },
        preferences: () => this.#state.state.preferences,
        usage: id => this.#usageService.cached(runtimeId(id)),
        now: Date.now })
    this.#leadPacing = pacing
    this.#leadChats = new LeadChats({ project, state: () => journal.state, slots: this.#leadSlots(journal), now: options.recovery?.now ?? Date.now, pacing,
      deadlinePassed: async () => { const goal = journal.state.budget?.logicalGoalId; return goal !== undefined && await this.#leadAutonomy?.deadlineElapsed(goal) === true },
      askHoldingChatStart: () => this.#leadPresence?.askHoldingChatStart() ?? null,
      managementAvailable: () => this.#leadService?.managementAvailable === true,
      queuedSends: () => this.registry.all().some(record => record.queue.messages.some(message => {
        const admission = this.registry.queuedAdmission(record, message.id)
        return message.state === 'queued' && admission !== undefined && this.#leadChatAdmissions.has(admission)
      })),
      noteDispatchNotStarted: id => journal.noteDispatchNotStarted(id),
      member: () => this.#leadBudgets.port.member(project),
      context: async call => {
        const desk = journal.state.policy
        if (!desk) throw new Error('lead-policy-unavailable')
        const projectPolicy = await loadLeadProjectPolicy(project.path, desk)
        return { ...(await options.resolveTool(call)).context, desk, projectPolicy, project }
      },
      index: this.#sessionIndex,
      cwd: async (runtime, id) => this.registry.get(runtime, id)?.session.cwd ?? this.#sessionIndex.get(runtime, id)?.cwd ?? null,
      live: (runtime, id) => {
        const held = this.registry.get(runtime, id)
        return { approvalWaiting: (held?.approvals.size ?? 0) > 0, failed: held?.session.status.type === 'error', queuePaused: held?.queue.status === 'paused' && held.queue.messages.length > 0, queued: (held?.queue.messages.length ?? 0) > 0, running: (held?.running.size ?? 0) > 0, waiting: (held?.approvals.size ?? 0) > 0 || held?.queue.status === 'paused' && held.queue.messages.length > 0,
          // A chat the host no longer holds, after a restart, keeps the stop its kept transcript ended on.
          stopped: held ? held.session.turns.at(-1)?.status === 'interrupted' : this.#transcripts.lastTurnStopped(runtime, id),
          // The latest turn, so the work ledger matches a stop to the turn it was for.
          ...(held?.session.turns.at(-1)?.id ? { turn: String(held.session.turns.at(-1)!.id) } : {}) }
      },
      work: this.#phoneWorkView(),
      control: {
        current: root => chatControl.current(root),
        assertDispatch: (project, id) => chatControl.assertDispatch(project, id),
        assertCanStart: project => checkedControl(project, () => chatControl.assertCanStart(project)),
        holder: (project, id) => checkedControl(project, () => chatControl.holder(project, id)),
        noteSent: async (project, id, key) => {
          await checkedControl(project, () => chatControl.noteSent(project, id, key))
          this.#push({ method: 'lead/chats/controlChanged', params: await chatControl.list(project) })
        },
      },
      recovery: {
        file: join(this.#state.directory, 'lead', 'incidents.json'),
        ...(options.recovery ? { schedule: options.recovery.schedule } : {}),
        problem: reason => this.#logger.warn(reason),
        busy: id => this.#leadChatBusy(id),
        candidates: exclude => leadChatCandidates(this.#phoneWorkView().startableAgents().flatMap(id => {
          const runtime = this.#runtimes.get(id); return runtime ? [runtime] : []
        }), exclude, this.#leadChatLimits),
        limits: async id => {
          const runtime = runtimeId(id.slice(0, id.indexOf(':')))
          const cached = this.#leadChatLimits.get(runtime), agent = this.#runtimes.get(runtime)
          return cached ?? (agent ? await readLeadChatLimits(agent) : null)
        },
        firstMessage: async id => {
          const at = id.indexOf(':'), runtime = runtimeId(id.slice(0, at)), sessionId = makeSessionId(id.slice(at + 1))
          const transcript = await this.#readTranscript(this.#runtime({ runtime }), sessionId, false)
          const first = transcript.turns.flatMap(turn => turn.items).find(item => item.type === 'userMessage')
          if (first?.type !== 'userMessage') return null
          const words = splitContextContent(first.content), block = words.injections.find(block => isLeadMessageSource(block.label))
          return block ? leadMessageWords(block.text) : words.text
        },
        retry: async (id, current, started) => {
          const call = { method: 'lead/chat/send', params: { id, text: 'Continue from where you stopped.' } } as const
          const admission = await (async () => {
            try { return { scope: await options.resolveTool(call), projectPolicy: await loadLeadProjectPolicy(project.path, journal.state.policy!) } }
            catch { return null } // Host lookup failed before any dispatch could start.
          })()
          if (!admission) return 'not-started' as const
          if (this.#leadChatBusy(id)) return 'busy' as const
          const { scope, projectPolicy } = admission
          const effectId = `chat-retry-${randomUUID()}`
          let busy = false
          const result = await journal.execute({ id: effectId, request: { ...call, project, runId: null, start: null },
            context: { ...scope.context, desk: journal.state.policy!, projectPolicy, project, now: (options.recovery?.now ?? Date.now)() } },
          async () => {
            try { return { value: await this.#leadChats!.send({ ...call.params, effectId, cause: 'automatic' }, current, started, () => { busy = true }), identity: null } }
            catch (error) { busy ||= error instanceof LeadChatBusyError; throw error }
          })
          // For this send, failed proves the host's dispatch-not-started receipt; uncertain never permits replay.
          if (result.decision.effect !== 'allow' || result.outcome === 'failed') return busy ? 'busy' as const : 'not-started' as const
          if (result.outcome !== 'succeeded') throw new Error('Lead chat retry could not be confirmed.')
        },
      },
      watches: new LeadChatWatches(join(this.#state.directory, 'lead', 'chats.json')),
      publish: params => { this.#push({ method: 'lead/chat/changed', params }); pokeWork() },
      handles,
      ledger: work,
    })
    this.#leadChatsRestored = false
    const leadChats = this.#leadChats
    const chatsRestored = leadChats.restore().catch(() => { this.#logger.warn('Lead incidents could not be restored') }).finally(() => { if (this.#leadChats === leadChats) this.#leadChatsRestored = true })
    this.#onLeadDispose(async () => { await chatsRestored; await leadChats.close() })
    let budgetOwner = this.registerLead(journal, project), budgetGoal = journal.state.budget!.logicalGoalId
    this.#onLeadDispose(() => { budgetOwner.close(); this.#leadChatControl = null; this.#leadChatProject = null; this.#leadJournal = null; this.#leadChatCancellation = null; this.#leadCanRerunChecks = null })
    this.#onLeadDispose(journal.onChange(() => {
      if (['stopped', 'accepted', 'declined'].includes(journal.state.phase)) this.#leadChats?.incidents?.cancel()
      const id = journal.state.budget!.logicalGoalId
      if (id !== budgetGoal) { this.#leadChats?.incidents?.cancel(); budgetOwner.close(); budgetOwner = this.registerLead(journal, project); budgetGoal = id }
    }))
    const stopOwned = async (reason: string) => {
      this.#clearLeadChatEffects()
      const stopReason = reason === 'lead-budget-stopped' || reason === 'lead-request-cancelled'
        ? journal.state.budget?.stop?.reason ?? reason : reason
      if (reason === 'lead-host-shutdown' && journal.state.handbacks.some(op => op.stage === 'prepared' || op.stage === 'running' || op.stage === 'awaiting-ci')) return
      const personRuns = journal.state.personStopAfterMention ? personStopOwnedRuns(journal.state, this.#flows.leadRuns()) : null
      const results = await Promise.allSettled(journal.state.runs.map(async run => {
        const flow = this.#flows.leadRuns().find(flow => flow.id === run.runId)
        if (!personRuns && !leadStopReachesRun(flow, stopReason)) return
        this.#flows.interruptChecks(run.teamId)
        await this.#flows.stopRun(run.runId, reason, personRuns ? 'person' : 'desk')
      }))
      if (results.some(result => result.status === 'rejected')) throw new Error('lead-owned-work-stop-pending')
    }
    let childLive = false
    let owned = new Set<string>()
    const withdraw = (runId: string) => {
      if (childLive) void this.#leadService!.ownershipWithdrawn(runId).catch(() => { this.#logger.warn('Lead ownership cleanup remains pending') })
    }
    const trackOwned = () => {
      if (!childLive) return
      const next = new Set(journal.state.runs.map(run => run.runId)), previous = owned
      owned = next
      for (const runId of previous) if (!next.has(runId)) withdraw(runId)
    }
    const detach = journal.onChange(trackOwned)
    this.#onLeadDispose(detach)
    const personActions = new LeadPersonActions(journal, this, this.#evidence, async value => { await this.#leadService!.assertPublic(value) })
    this.#leadCanRerunChecks = runId => personActions.canRerunChecks(runId)
    this.#leadHasWorkerRules = () => journal.state.workerApprovals.length > 0
    this.#leadAutoApproval = (runtime, sessionId, approvalId) => personActions.autoAnswer(runtime, sessionId, approvalId)
    const secondLooks = new Map<string, Promise<void>>()
    const secondLook = (runId: string): Promise<void> => {
      const pending = secondLooks.get(runId)
      if (pending) return pending
      const operation = (async () => {
        const state = journal.state, contract = state.contract, ledger = state.budget
        const run = this.#flows.leadRuns().find(one => one.id === runId)
        // Evidence reads below await, so authority is asked again before each effect.
        const authorized = () => !!contract && !!ledger && leadSecondLookAuthorized(journal.state, { contractDigest: contract.digest, logicalGoalId: ledger.logicalGoalId }, Date.now())
        if (!run || !contract || !ledger || run.lead?.logicalGoalId !== ledger.logicalGoalId || !authorized()) return
        const round = run.rounds.at(-1)
        if (!round || round.role !== 'implement') return
        const cards = this.#team.stateFor(run.goal).intents.filter(card => round.cards.includes(card.id))
        const blocked = cards.find(card => card.outcome === 'blocked' || card.state === 'blocked')
        const said = blocked ? [blocked.note, blocked.handoff].filter(Boolean).join(' ').slice(0, 1000) : 'Done'
        const stopId = `${round.n}:${run.end?.kind === 'unrouted' ? run.end.card : blocked?.id ?? 'done'}:${run.currentEndedAt ?? blocked?.updatedAt ?? run.updatedAt}`
        let observation: LeadSecondLookInput['observedBlocker']
        let blocker: LeadSecondLookInput['stop']['blocker']
        if (blocked) {
          const repository = contract.publicationRepository
          if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return
          const named = /blocked on\s+(?:(?:pull request|issue|pr)\s*)?#([1-9]\d*)\b/i.exec(said)
          const linked = /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(pull|issues)\/([1-9]\d*)\b/.exec(said)
          if ((!named && !linked) || linked && (linked[1] !== repository || named && Number(named[1]) !== Number(linked[3]))) return
          const number = Number(linked?.[3] ?? named?.[1])
          if (!Number.isSafeInteger(number) || [...said.matchAll(/#([1-9]\d*)\b/g)].some(match => Number(match[1]) !== number) ||
            [...said.matchAll(/https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(?:pull|issues)\/([1-9]\d*)\b/g)].some(match => match[1] !== repository || Number(match[2]) !== number)) return
          const gh = this.options.evidence?.gh ?? ghInCheckout
          const answer = await gh(['api', '--method', 'GET', `repos/${repository}/issues/${number}`], project.path)
          if (answer.exitCode !== 0) return
          const issue = JSON.parse(answer.stdout) as { number?: number; state?: string; closed_at?: string; pull_request?: unknown }
          if (issue.number !== number || !['open', 'closed'].includes(issue.state ?? '')) return
          if (issue.pull_request) {
            const pullAnswer = await gh(['api', '--method', 'GET', `repos/${repository}/pulls/${number}`], project.path)
            if (pullAnswer.exitCode !== 0) return
            const pull = JSON.parse(pullAnswer.stdout) as { number?: number; merged_at?: string | null }
            if (pull.number !== number) return
            blocker = { kind: 'pull-request', repository, number }
            observation = { ...blocker, state: pull.merged_at ? 'merged' : issue.state as 'open' | 'closed', observedAt: Date.now(),
              ...(pull.merged_at && Number.isSafeInteger(Date.parse(pull.merged_at)) ? { changedAt: Date.parse(pull.merged_at) } : {}) }
          } else {
            blocker = { kind: 'issue', repository, number }
            observation = { ...blocker, state: issue.state as 'open' | 'closed', observedAt: Date.now(),
              ...(issue.closed_at && Number.isSafeInteger(Date.parse(issue.closed_at)) ? { changedAt: Date.parse(issue.closed_at) } : {}) }
          }
        }
        const seats = this.#evidence.seats.all().filter(seat => seat.board === run.goal && !seat.closed)
        for (const seat of blocked ? [null] : seats) {
          const record = seat && this.registry.get(runtimeId(seat.session.runtime), makeSessionId(seat.session.sessionId))
          const session = record?.session
          const items = session?.turns.flatMap(turn => turn.items) ?? []
          const done = [...items].reverse().find(item => item.type === 'assistantMessage' && item.phase === 'final' && /^\s*(?:done|finished|complete)\b/i.test(item.text))
          if (!blocked && !done && !cards.some(card => card.state === 'done')) continue
          const edits = items.filter(item => item.type === 'fileChange' && item.status === 'completed')
          const lastEditAt = edits.length ? Math.max(...edits.map(item => item.completedAt ?? item.startedAt ?? 0)) : null
          const checks = !blocked && session ? await readChecks(session.cwd) : null
          const input: LeadSecondLookInput = { stop: { logicalGoalId: ledger.logicalGoalId, runId, stopId: blocked ? stopId : leadDoneStopId(round.n), kind: blocked ? 'blocked' : 'done', said,
            at: blocked?.updatedAt ?? Date.now(), ...(blocker ? { blocker } : {}) }, now: Date.now(), approved: authorized(),
            budget: leadBudgetProjection(journal.state.budget!, Date.now()), seen: journal.state.secondLooks.map(look => look.stopKey), runningWorker: !!record?.running.size,
            ...(observation ? { observedBlocker: observation } : {}),
            ...(checks && session ? { evidence: { complete: session.itemsLoaded && checks.problems.length === 0 && !checks.uncommitted && lastEditAt !== 0,
              lastEditAt, requiredChecks: checks.checks.map(check => ({ name: check.run, runs: items.flatMap(item => item.type === 'command' && item.command === check.run && item.status !== 'inProgress' && item.completedAt !== undefined ? [{ at: item.completedAt }] : []) })) } } : {}) }
          const decision = decideLeadSecondLook(input)
          if (!decision) continue
          if (!authorized()) return
          if (decision.action === 'restart') await this.#flows.restartLeadStopped(runId, decision.key)
          else {
            await journal.secondLookAttempt(runId, decision.key, Date.now())
            if (!authorized()) return
            await this.call('turn/steer', { runtime: runtimeId(seat!.session.runtime), sessionId: makeSessionId(seat!.session.sessionId),
              input: [{ type: 'text', text: `From the desk: ${decision.message}` }], relayed: true })
          }
          await journal.offerCard({ version: 1, id: decision.key, revision: 1, type: 'second-look', contractDigest: contract.digest,
            logicalGoalId: ledger.logicalGoalId, runId, stopKey: decision.key, said: decision.said, found: decision.found, did: decision.did })
          return
        }
      })().catch(() => { /* Missing proof or a refused effect leaves the ordinary stop visible. */ })
      secondLooks.set(runId, operation)
      void operation.finally(() => { if (secondLooks.get(runId) === operation) secondLooks.delete(runId) })
      return operation
    }
    let leadPresence: LeadPresence | null = null
    const { context: leadContext, ...serviceOptions } = options
    this.#leadContextStore = leadContext ?? null
    this.#onLeadDispose(() => { if (this.#leadContextStore === leadContext) this.#leadContextStore = null })
    this.#connectLeadMemory(journal, options)
    this.#leadService = new LeadService({ ...serviceOptions,
      available: leadAvailable,
      currentWorkerCompletions: notices => {
        const state = journal.state
        if (state.phase !== 'running' || state.recoveryBlocked || state.stopEffectsPending !== null || state.budget?.stop) return false
        const current = new Map<string, import('@harnessdesk/protocol').LeadWorkerCompletion>()
        const runs = this.#flows.leadRuns()
        for (const owned of leadPlanRuns(state)) {
          if (!notices.some(notice => notice.run === owned.runId)) continue
          const run = runs.find(run => run.id === owned.runId && run.goal === owned.teamId &&
            run.lead?.logicalGoalId === state.budget?.logicalGoalId && run.lead?.startId === owned.correlationId)
          if (!run || !this.#goalStore.standing(run.goal) || !this.#goals.canDispatch(run.goal).ok) continue
          for (const notice of leadWorkerCompletions(run, this.#currentGoalBoard(run.goal))) current.set(notice.id, notice)
        }
        return notices.every(notice => {
          const found = current.get(notice.id)
          return found?.run === notice.run && found.round === notice.round && found.card === notice.card
        })
      },
      ...(leadContext ? {
        recordContext: async (record: LeadContextRecordInput) => { await leadContext.record(record); this.#leadControls?.contextChanged() },
        readContext: (epoch: number, room: number) => leadContext.read(epoch, room),
        compactContext: async (trigger: 'due' | 'overflow') => await this.#leadControls?.compactForWake(trigger) ?? false,
      } : {}),
      readMemoryStatus: () => this.#leadMemoryStatusForWake(),
      onManagementStopped: reason => {
        if (reason === 'lead-host-shutdown') void this.#leadChats?.close()
        else if (reason === 'lead-disabled' || reason === 'lead-request-cancelled') this.#leadChats?.incidents?.cancel()
      },
      ...(this.options.leadRuntimes ? { runtimes: this.options.leadRuntimes } : {}),
      onRuntimeUnavailable: reason => this.#logger.warn('Lead runtime unavailable', { reason }),
      // A reply that carried protocol output the Lead could not read is logged by its code alone, never its words.
      createSupervisor: settings => {
        const warned = { ...settings, onWarning: (code: string) => this.#logger.warn('Lead reply was not shown whole', { code }) }
        return serviceOptions.createSupervisor ? serviceOptions.createSupervisor(warned) : new LeadSupervisor(warned)
      },
      onRequestRefused: refusal => this.#logger.warn('Lead request refused before sending', { ...refusal }),
      // One line for each request that failed any other way: how far it got, a reason code, and whether anything can have been spent.
      onRequestFailed: failure => this.#logger.warn('Lead request failed', { ...failure }),
      // Where the Lead's child failed and the failure's code: a stop, or one it caught and carried on from. Never content.
      onFailure: failure => this.#logger.warn(failure.stopped ? 'Lead child stopped' : 'Lead child failed and carried on', { stage: failure.stage, code: failure.code }),
      onRequestWithheld: report => this.#logger.warn('Lead request sent with parts withheld', { ...report }),
      onPresence: presence => { leadPresence = presence; void this.#leadControls?.workerApprovalsChanged().catch(() => {}) },
      // A `Remember:` line in a reply is read as the same proposal memory_propose makes: scanned, then to the inbox.
      onRemember: lines => {
        const after = journal.state.seq
        for (const line of lines) this.#leadMemoryTrack(this.#leadMemory().then(store => store.propose({ text: line, kind: 'preference' }, after, this.#leadPersonSeq())), 'Lead memory proposal was not saved')
      },
      readEvidence: async (runId, read) => { await secondLook(runId); return { ...await options.readEvidence(runId, read), personActions: (await personActions.read()).filter(action => action.runId === runId) } }, broker: this.#credentials,
      resolveTool: async call => {
        const scope = await options.resolveTool(call)
        // Derive readiness from host-owned runs and cards again for every journal
        // decision; the child's own readiness claim grants no authority.
        const state = journal.state, index = state.steps.findIndex(step => step.id === scope.stepId)
        const previous = state.steps[index - 1]
        const owned = previous && state.runs.find(run => run.correlationId === previous.attemptId)
        if (call.method !== 'flow/start-goal' || !owned) return { ...scope, predecessor: undefined }
        const { ready, terminal, reason } = leadPredecessorReadiness(state, scope.stepId!, this.#flows.leadRuns(), goal => this.#team.stateFor(goal).intents)
        return { ...scope, predecessor: { runId: owned.runId, ready, ...(terminal ? { terminal, reason } : {}) } }
      },
      register: () => ({ admission: budgetOwner.admission, close() {} }),
      childStarted: () => {
        const end = this.#leadBudgets.childStarted(journal)
        childLive = true; trackOwned()
        return () => { this.#clearLeadChatEffects(); childLive = false; owned.clear(); end() }
      },
      recover: () => { this.#clearLeadChatEffects(); return this.#leadBudgets.recover() },
      openDoor: async admission => openLeadClientDoor({ host: this, logger: this.#logger, home: this.#state.directory,
        hostVersion: this.options.version ?? '0.1.0', onWithdrawn: withdraw, authority: await createLeadClientAuthority({ host: this, project: project.path, owned: [], admission, readChatTarget: id => this.#leadChats!.canRead(id), awaitsPlan: () => leadRequestFenced(journal.state, Date.now()), memoryLines: () => this.#leadMemoryReady?.entries().map(entry => entry.text) ?? [] }) }),
      stopOwned,
    })
    const ownedWorker = (runtime: string, sessionId: string, includeClosed = false) => {
      const seat = this.#evidence.seats.all().find(seat => seat.session.runtime === runtime && seat.session.sessionId === sessionId && (includeClosed || !seat.closed))
      return seat && journal.state.runs.find(run => run.teamId === seat.board)
    }
    this.#leadOwnsWorker = (runtime, sessionId, includeClosed) => !!ownedWorker(runtime, sessionId, includeClosed)
    const decisionEvidence = (runId: string) => options.readEvidence(runId, call => {
      if (!['flow/execution', 'finding/run', 'finding/list', 'evidence/board', 'insight/goal', 'goal/read'].includes(call.method)) throw leadRefusal('lead-evidence-read-refused')
      return this.call(call.method, call.params)
    })
    const validateResult: LeadPrFollowOptions['validate'] =
      (card, decision, contract) => validateLeadResult({ journal, project, now: () => Date.now(), flows: this.#flows, team: this.#team, readEvidence: decisionEvidence }, card, decision, contract)
    const publication = leadPublicationPorts({ journal, gateway: this.#gitGateway, project, forge: this.#forge, seats: () => this.#evidence.seats.all(), evidence: decisionEvidence,
        signature: () => { const value = this.#storedPluginSettings('git')?.['signature']; return typeof value === 'string' ? value : undefined },
        publications: async source => {
          const record = this.registry.get(runtimeId(source.runtime), makeSessionId(source.sessionId))
          const session = record?.session ?? await this.#transcripts.recover(runtimeId(source.runtime), makeSessionId(source.sessionId))
          return session?.turns.flatMap(turn => turn.items.flatMap(item => item.type === 'publication' ? [item.reference] : [])) ?? []
        },
      })
    const follow = new LeadPrFollow({ journal, gateway: this.#gitGateway, now: () => Date.now(), validate: validateResult, answer: (card, decision, contract) => answerLeadResult({ journal, project, now: () => Date.now(), flows: this.#flows, team: this.#team, readEvidence: decisionEvidence }, card, decision, contract), ...publication })
    // A result card carries the budget, so it waits until every reserved Lead request has settled. A repair push carries
    // only the reviewed source, which the Lead's own request in flight does not change: refusing it there, between
    // pushOwned's two validations, parked the push as needs-you and the repair waited on a person for nothing.
    const repairResult = async (op: import('@harnessdesk/protocol').LeadHandback, use: 'card' | 'push' = 'card') => {
      if (this.#disposed) return null
      await this.#leadBudgets.meter(journal)
      const state = journal.state, contract = state.contract, run = this.#flows.leadRuns().find(run => run.id === op.runId)
      const last = run?.rounds.at(-1)
      if (!contract || !run || run.goal !== op.teamId || !last || (op.stage !== 'withdrawn' && last.n <= op.round) || last.role !== 'accept' ||
        last.state !== 'running' || !last.cards.length || !last.cards.every(id => this.#team.stateFor(op.teamId).intents.some(card => card.id === id && card.state === 'open'))) return null
      const evidence = await decisionEvidence(op.runId), budget = leadBudgetProjection(journal.state.budget!, Date.now())
      const result = evaluateLeadAcceptance(contract, evidence, { now: Date.now(), freshnessMs: 60_000, revision: journal.state.seq })
      if (result.status !== 'reviewed' || !leadHandbackTerminal(op) && evidence.revision === op.head || budget.spend !== 'known' || use === 'card' && budget.reservedUsdMicros) return null
      const old = journal.state.cards.find(card => card.id === `result-${contract.revision}`)
      const card = { version: 1 as const, id: `result-${contract.revision}`, revision: (old?.revision ?? 0) + 1, type: 'result' as const,
        contractDigest: contract.digest, outcome: 'reviewed' as const, summary: leadResultSummary('CI passed. Fresh checks and independent review are ready for your decision.', result.assertions), assertions: result.assertions, budget }
      const source = await publication.source(card, contract)
      if (leadHandbackTerminal(op) && source.head !== journal.state.pr?.head) return null
      return { source, card }
    }
    const repairs = new LeadHandbacks({ journal, now: () => Date.now(),
      gate: async op => {
        const run = this.#flows.leadRuns().find(run => run.id === op.runId)
        return !leadAvailable() || !run || run.goal !== op.teamId || run.lead?.logicalGoalId !== journal.state.budget?.logicalGoalId ||
          !await this.#leadBudgets.port.member(project) ? 'lead-project-withdrawn' : null
      },
      round: id => (this.#flows.leadRuns().find(run => run.id === id)?.rounds.length ?? 0) + 1,
      open: async op => {
        let detail = op.detail ?? 'Repair the observed pull request failure.'
        try {
          const result = evaluateLeadAcceptance(journal.state.contract!, await decisionEvidence(op.runId),
            { now: Date.now(), freshnessMs: 60_000, revision: journal.state.seq })
          detail += `\n\nAddress the observed pull request failure above and these failed local assertions.\n${leadRepairDetail(result)}`
        } catch (error) {
          this.#logger.warn('Lead repair acceptance evidence could not be read; keeping the repair', { run: op.runId, error: String(error) })
        }
        return (await this.#flows.prepareLeadRepair({ ...op, detail })).n
      },
      release: op => this.#flows.releaseLeadRepair(op),
      ciPassed: (op, head) => this.#evidence.observeLeadCi(project.path, op.teamId, `lead-ci-${head}`, head),
      reviewed: async op => (await repairResult(op, 'push'))?.source ?? null,
      push: (source, op) => follow.pushOwned(source, async () => {
        const fresh = await repairResult(op, 'push')
        if (!fresh || fresh.source.head !== source.head || journal.state.pr?.branchOwner === 'person') throw new Error('lead-repair-review-changed')
      }),
    })
    let repairRefresh: Promise<void> | null = null
    const refreshRepairsOnce = async (): Promise<void> => {
      if (!leadAvailable()) return
      await repairs.recover()
      const op = journal.state.handbacks.at(-1)
      if (!op || !leadHandbackTerminal(op) || !leadRepairResultReady(journal.state) || journal.state.handbackLimit ||
        ['accepted', 'declined', 'stopped', 'awaiting-plan'].includes(journal.state.phase) || journal.state.pr?.branchOwner === 'person') return
      const current = () => {
        const state = journal.state
        return state.handbacks.at(-1)?.key === op.key && leadRepairResultReady(state) && !state.handbackLimit &&
          !['accepted', 'declined', 'stopped', 'awaiting-plan'].includes(state.phase) && state.pr?.branchOwner !== 'person'
      }
      const result = await repairResult(op)
      // Evidence reads yield to observations and new admissions. Recheck both
      // here and on the writer queue so an older timer cannot resurrect a card.
      if (!current() || journal.state.cards.some(card => card.type === 'result' && !journal.state.decidedCards.includes(`${card.id}:${card.revision}`))) return
      if (!result) {
        if (op.stage !== 'completed' || op.publishedHead !== journal.state.pr?.head) await journal.setManagementPhase('waiting-for-user', 'lead-repair-unverified')
        return
      }
      try {
        await journal.offerCard(result.card, () => {
          if (!current() || result.source.head !== journal.state.pr?.head) throw new Error('lead-repair-superseded')
        })
      } catch (error) {
        if (error instanceof Error && error.message === 'lead-repair-superseded') return
        throw error
      }
      if (!current()) return
      await journal.setManagementPhase('waiting-for-user', 'lead-result-awaiting-person')
    }
    const refreshRepairs = async (): Promise<void> => {
      // A delivery can change the latest repair while an evidence read is out.
      // The stale-result guard drops that read; waiters share a fresh pass begun
      // after their request, without polls extending the active pass forever.
      if (repairRefresh) await repairRefresh
      return repairRefresh ??= refreshRepairsOnce().finally(() => { repairRefresh = null })
    }
    const repairTimer = setInterval(() => { void refreshRepairs().catch(() => {}) }, 1000)
    repairTimer.unref(); this.#onLeadDispose(async () => { clearInterval(repairTimer); await repairRefresh?.catch(() => {}) })
    const followWork = new Set<Promise<void>>()
    const trackFollow = (work: Promise<void>): Promise<void> => {
      followWork.add(work)
      void work.finally(() => followWork.delete(work)).catch(() => {})
      return work
    }
    const unfollow = this.#intake.followPullRequests({ watches: () => leadAvailable() ? follow.watches() : [], deliver: (_watch, batch) => trackFollow((async () => {
      if (!leadAvailable()) return
      for (const observation of batch.observations ?? []) { if (!leadAvailable()) return; await follow.observe(observation) }
      if (!leadAvailable()) return
      await follow.observeFacts(batch.facts)
      if (!leadAvailable()) return
      await repairs.observe(batch.facts)
      await refreshRepairs()
    })()) })
    this.#onLeadDispose(async () => { unfollow?.(); await Promise.allSettled([...followWork]) })
    this.#onLeadDispose(journal.onChange(() => { void this.#intake.followingChanged().catch(() => {}) }))
    // Recovery uses only journaled person authority and freshly verified worker/forge identity.
    void trackFollow(follow.reconcile().then(refreshRepairs)).catch(() => { this.#logger.warn('Lead publication needs attention') })
    // The store opened before the ledger and the reply screen existed: checkpoints name the open work and are shown
    // only once they pass the screen a reply does.
    if (leadContext) void leadContext.connect({
      ledgerIds: async () => (await work.board()).items.filter(card => card.group !== 'done').map(card => card.id),
      screen: async text => { await this.#leadService!.assertPublic(text) },
      // The desk as it stands when the checkpoint is written, so a summary never keeps a fact the ledger has moved past.
      deskNow: async () => [leadClockLine(Date.now()),
        leadWorkCards(this.#withLeadAsk(await work.board()), Date.now()) ?? '<work-ledger>\nNo open work, no reminders and nothing stopped in the last day.\n</work-ledger>'].join('\n'),
    }).catch(() => {})
    this.#leadControls = new LeadControls({ journal,
      readWorkContext: async turn => {
        const expiry = presence.takeExpiryNote(turn.proactive)
        // The person's own message under a goal whose time ran out is answered, and told so.
        // Soon after the person comes back, their turn carries the real away window and what moved in it (#2147).
        const away = turn.proactive ? undefined : await presence.awayNote().catch(() => undefined)
        const note = [expiry, turn.proactive ? undefined : this.#leadAutonomy?.deadlineNote(), away].filter(Boolean).join(' ') || undefined
        let cards: string | null = null
        try { await work.refresh().catch(() => {}); cards = leadWorkCards(this.#withLeadAsk(await work.board()), Date.now()) } catch (error) { if (!note || turn.proactive) throw error }
        return leadTurnContext(cards, note, turn.proactive)
      },
      readMemoryContext: () => this.#leadMemoryContext(),
      settingsShown: async at => { await this.#leadAutonomy?.markSettingsShown(at) },
      approveRepeat: async (id, contract, reactivate) => { await this.#leadPlanner().approveRepeat(`repeat-${id}`, contract, journal.state.budget!.logicalGoalId, Date.now(), reactivate) },
      freezeRepeat: async contract => ({ ...contract, digest: leadContractDigest(contract) }),
      validateRepeat: async contract => {
        if (leadContractDigest(contract) !== contract.digest) return 'The approved contract could not be verified'
        if (!await this.#leadBudgets.port.member(contract.project)) return 'The project is no longer admitted'
        if (contract.project.id !== project.id || !samePath(contract.project.path, project.path)) return 'The selected project changed'
        if (contract.policyRevision !== journal.state.policy?.revision) return 'The permissions changed'
        const approvedRepeat = contract.steps.some(step => step.sourceRevision !== LEAD_REVIEWED_RESULT.revision) &&
          (await this.#leadPlanner().readSchedule()).tasks.some(task => task.approved?.contractDigest === contract.digest &&
            task.approved.contract.digest === contract.digest && leadContractDigest(task.approved.contract) === contract.digest)
        for (const step of contract.steps) {
          if (step.flow !== 'lead-reviewed-result' || !leadReviewedResultSourceFor(step.sourceRevision) ||
            step.sourceRevision !== LEAD_REVIEWED_RESULT.revision && !approvedRepeat && (journal.state.contract?.digest !== contract.digest ||
              !journal.state.contract.steps.some(stored => JSON.stringify(stored) === JSON.stringify(step)))) return 'The Flow source changed'
          const preview = await this.#flowPreviews.preview(project.path, leadReviewedResultSourceFor(step.sourceRevision)!, step.variables, undefined, undefined, {
            seats: Object.fromEntries(step.assignments.map(assignment => [assignment.role, [assignment.seat]])), attended: step.attendance === 'attended', requireHeld: true }).catch(() => null)
          if (leadPreviewUnfit(preview)) return 'The agents can no longer hold the approved seats'
          const [writer, reviewer] = await Promise.all(['implement', 'review'].map(role => {
            const seat = step.assignments.find(one => one.role === role)?.seat
            return seat ? this.#providerOf(seat.runtime, project.path) : Promise.resolve(null)
          }))
          if (!writer || !reviewer || writer === reviewer) return 'An independent review is no longer available'
        }
        return null
      },
      automaticProject: async path => {
        const root = await this.#confineGitRoot(path)
        if (!samePath(root, resolve(path)) || !this.#leadAssembly) throw leadRefusal('lead-project-missing')
        await this.#leadAssembly.rememberProject(root)
        this.#leadChats?.incidents?.cancel()
        await this.#leadChats?.incidents?.idle()
        Object.assign(project, leadProjectOf(root))
        await this.#leadChats?.projectChanged()
      },
      readRequestInFlight: () => this.#leadService?.requestInFlight ?? false,
      onFailure: (stage, failure) => this.#logger.warn('Lead request failed', { stage, code: leadFailureCode(failure) }),
      readActiveTool: () => this.#leadService?.activeTool ?? null,
      readActiveStep: () => this.#leadService?.step ?? null,
      readRateLimit: () => this.#leadService?.rateLimit ?? null,
      readChatEffectQueued: () => this.#leadChats?.effectsQueued ?? false,
      service: this.#leadService, project, model: options.model ?? LEAD_MESSAGES_DEFAULTS.model,
      now: () => Date.now(), nextId: () => `lead-card-${randomUUID()}`, push: notification => this.#push(notification),
      publishResult: (card, decision, contract) => follow.accept(card, decision, contract),
      reclaimBranch: (card, decision) => follow.reclaim(card, decision),
      readPersonActions: () => personActions.read(),
      readPresence: () => leadPresence,
      ...(leadContext ? { context: leadContext } : {}),
      // The goal's latest run owns a board; a seat on it that is mid-turn takes the words without a restart.
      steerWorker: async text => {
        const board = journal.state.runs.at(-1)?.teamId
        if (!board) return false
        for (const seat of this.#evidence.seats.all().filter(seat => seat.board === board && !seat.closed)) {
          try {
            await this.call('turn/steer', { runtime: seat.session.runtime as RuntimeId, sessionId: makeSessionId(seat.session.sessionId), input: [{ type: 'text', text: `From the person, through the Lead: ${text}` }], relayed: true })
            return true
          } catch { /* Not in a turn, or gone: try the next seat. */ }
        }
        return false
      },
      performAction: input => personActions.perform(input),
      revokeApproval: input => personActions.revoke(input),
      decidePerson: (card, decision, contract) => answerLeadPersonGate({ journal, project, now: () => Date.now(), flows: this.#flows, team: this.#team,
        readEvidence: runId => options.readEvidence(runId, call => {
          if (!['flow/execution', 'finding/run', 'finding/list', 'evidence/board', 'insight/goal', 'goal/read'].includes(call.method)) throw leadRefusal('lead-evidence-read-refused')
          return this.call(call.method, call.params)
        }) }, card, decision, contract),
      decideResult: (card, decision, contract) => answerLeadResult({ journal, project, now: () => Date.now(), flows: this.#flows, team: this.#team, readEvidence: decisionEvidence }, card, decision, contract),
      stopRequest: () => this.#leadService!.stopGoal(),
      personStopRequest: (goalStartedSeq, stopSeq) => this.#leadService!.stopGoalForPerson(() => this.#leadJournal === journal &&
        journal.state.goalStartedSeq === goalStartedSeq && journal.state.phase === 'stopped' &&
        (stopSeq === null || journal.state.personStopProcessSeq === stopSeq)),
      meterSpend: () => this.#leadBudgets.meter(journal),
      stopEffects: () => stopOwned('lead-budget-stopped'),
    })
    const controls = this.#leadControls
    this.#onLeadDispose(async () => { controls.close(); await controls.idle() })
    const automatic = new LeadAutomaticGoals({ journal, send: async (input, origin, root, trigger) => { const result = await lifetime.run(() => controls.send(input, origin, root, trigger)); if (!result) throw leadRefusal('lead-unavailable'); return result },
      enabled: leadAvailable,
      quiet: async () => leadQuietAt(await this.#leadPlanner().readSchedule(), new Date()),
      gateMention: () => autonomy.gate('mention'),
    })
    this.#leadAutomatic = { project, owner: automatic }
    const repeats = new LeadRepeats({ planner: this.#leadPlanner(), journal, now: () => Date.now(),
      available: leadAvailable, start: (task, slot) => { if (!leadAvailable()) return Promise.reject(leadRefusal('lead-unavailable')); return controls.runScheduled(task, slot) }, gate: () => autonomy.gate('repeat') })
    this.#leadRepeats = repeats
    let lastSettled: string | null = null
    const settleRepeat = () => lifetime.run(async () => {
      const state = journal.state, budget = state.budget
      if (!budget || !['accepted', 'declined', 'stopped'].includes(state.phase)) return
      const spend = leadBudgetProjection(budget, Date.now())
      const signature = JSON.stringify([budget.logicalGoalId, state.phase, budget.revision, budget.requests.length, state.stopEffectsPending, spend.spend])
      if (lastSettled === signature) return
      lastSettled = signature
      let settled
      try { settled = await this.#leadPlanner().settleRun(budget.logicalGoalId, state.phase as 'accepted' | 'declined' | 'stopped',
        spend.spend === 'known' && !budget.requests.length && state.stopEffectsPending === null ? spend.leadUsdMicros + spend.workerUsdMicros : undefined, spend.roundsAdmitted) }
      catch (error) { if (lastSettled === signature) lastSettled = null; throw error }
      if (!settled.tasks.some(task => task.runs?.some(run => run.logicalGoalId === budget.logicalGoalId)) && lastSettled === signature) lastSettled = null
    })
    this.#onLeadDispose(journal.onChange(() => { void settleRepeat().catch(() => {}) }))
    // A reminder wakes the Lead as a desk wake, never as the person's message: a closed thread opens a goal first, as a
    // scheduled run does, and an open conversation takes the wake as a turn. One pass at a time, from the minute tick or
    // the reminder's own timer.
    const wakeOf = (due: { readonly id: string; readonly note: string; readonly for: 'person' | 'lead' }) => ({ reminder: due.id, text: due.note, person: due.for === 'person' })
    let reminding: Promise<unknown> = Promise.resolve()
    const remindWork = () => {
      const previous = reminding
      return reminding = lifetime.run(async () => {
        await previous.catch(() => {})
        if (!leadAvailable()) return
        return wakeForLeadWork(work, {
          available: leadAvailable,
          quiet: async () => leadQuietAt(await this.#leadPlanner().readSchedule(), new Date()),
          canBegin: () => canBeginLeadGoal(journal.state),
          offer: (key, text, _id, due) => controls.remind(key, text, wakeOf(due), true),
          remind: (key, text, due) => controls.remind(key, text, wakeOf(due)),
          gate: () => autonomy.gate('repeat'),
        })
      })
    }
    // A person's reminder counts as said only once the Lead's message is written; a silent wake is tried once more,
    // then marked missed. Checked as the journal moves and on the minute tick, one pass at a time.
    let settling: Promise<void> | null = null, settleAgain = false
    const settleWork = (): Promise<void> => {
      if (!leadAvailable()) return Promise.resolve()
      if (settling) { settleAgain = true; return settling }
      settling = lifetime.run(() => settleLeadReminders(work, {
        available: leadAvailable,
        outcome: key => controls.wakeOutcome(key) ?? 'pending',
        retry: (key, text, due) => leadAvailable() ? controls.remind(key, text, wakeOf(due)) : Promise.resolve(false),
      })).then(() => {}).catch(() => { this.#logger.warn('A Lead reminder\'s delivery could not be settled') }).finally(() => {
        settling = null
        if (settleAgain && leadAvailable()) { settleAgain = false; void settleWork() }
      })
      return settling
    }
    this.#onLeadDispose(journal.onChange(() => { void settleWork() }))
    // The minute timer's whole body, so a test can fire the same tick the timer does.
    const tick = (): Promise<unknown> => lifetime.run(async () => {
      for (const step of [settleRepeat, () => repeats.tick(), remindWork, settleWork,
        () => autonomy.checkDeadline(leadAvailable), () => presence.tick(leadAvailable)]) {
        if (!leadAvailable()) return
        try { await step() } catch { this.#logger.warn('An automatic Lead task could not finish') }
      }
      if (leadAvailable()) pokeWork()
    })
    this.#leadTick = tick
    const timer = setInterval(() => { void tick() }, 60_000)
    timer.unref?.()
    this.#onLeadDispose(() => clearInterval(timer))
    const due = new LeadReminderTimer({ next: () => work.nextDue(), now: () => Date.now(),
      fire: () => { if (!leadAvailable()) return; void remindWork().catch(() => { this.#logger.warn('A Lead work reminder could not wake the Lead') }).then(() => due.arm()) },
      setTimer: (run, ms) => { const one = setTimeout(run, ms); one.unref?.(); return () => clearTimeout(one) } })
    reminderTimer = due
    void due.arm()
    this.#onLeadDispose(() => { due.close(); if (reminderTimer === due) reminderTimer = null })
    return this.#leadService
  }

  /** Runtimes that answer now or start on demand, in registration order: what the Lead may seat and a phone may start on. */
  #readyRuntimes(): RuntimeId[] {
    return [...this.#runtimes.values()].filter(runtime => leadSeatable(runtime.health())).map(runtime => runtime.info.id)
  }

  /** The production assembly behind `HARNESSDESK_LEAD=1`: it builds the Lead from this host's own state on first use. */
  #assembleLead(): LeadAssembly {
    return new LeadAssembly({ home: this.#state.directory, now: () => Date.now(),
      workspace: async () => this.#state.state.workspaces.find(one => !isManagedChatFolder(this.#state, one.path))?.path ?? null,
      readySeats: () => this.#readyRuntimes().map(String),
      heldPreview: token => this.#flowPreviews.leadHeld(token),
      seatsHold: async (root, step) => {
        // A preview that cannot even be taken is a plan that cannot start: the same answer, never a broken Lead.
        const source = leadReviewedResultSourceFor(step.sourceRevision)
        const preview = source === null ? null : await this.#flowPreviews.preview(root, source, step.variables, undefined, undefined, {
          seats: Object.fromEntries(step.assignments.map(assignment => [assignment.role, [assignment.seat]])),
          attended: step.attendance === 'attended', requireHeld: true }).catch(() => null)
        const unfit = leadPreviewUnfit(preview)
        if (unfit) return unfit
        // The review must come from another provider than the implementer's, and an unreadable one proves nothing:
        // the run would start, then stall at review with nothing the Lead could ever accept.
        const [writer, reviewer] = await Promise.all(['implement', 'review'].map(role => {
          const seat = step.assignments.find(assignment => assignment.role === role)?.seat
          return seat ? this.#providerOf(seat.runtime, root) : Promise.resolve(null)
        }))
        return writer === null || reviewer === null || writer === reviewer ? 'lead-plan-not-independent' : null
      },
      create: async inputs => {
        const service = this.createLeadService({ ...inputs, ...(this.options.leadMessagesTransport ? { messagesTransport: this.options.leadMessagesTransport } : {}) })
        await service.setEnabled(true)
        await service.recoverInterrupted()
      } })
  }

  /** The journal position of the person's latest message to the Lead. A No they gave before it no longer keeps the
   * Lead from proposing the same words again: they said it again. */
  #leadPersonSeq(): number {
    const messages = this.#leadJournal?.state.messages ?? []
    for (let at = messages.length - 1; at >= 0; at--) {
      const message = messages[at]!
      if (message.role === 'user' && (message.source ?? 'person') === 'person') return message.revision
    }
    return 0
  }
  /** What each request tells the Lead about memory now: what became of its proposals, and what changed since the
   * Core its standing instructions hold. `settingsShownAt` is when the settings were read: once the Lead's reply to the
   * person is stored, the controls keep it, and a settings change before it is no longer marked as news (#2165). A
   * failed request, a wake or a proactive turn answers nobody, so nothing is kept for them. */
  async #leadMemoryContext(): Promise<{ readonly text: string; readonly settingsShownAt?: number } | null> {
    const journal = this.#leadJournal
    if (!journal) return null
    const memory = leadMemoryStatus((await this.#leadMemory()).status(), journal.state.memoryEpoch?.memory ?? initialLeadMemoryCore())
    // Its own settings and what became of its proposals to change them ride the same note: a settings file that cannot
    // be read leaves them out rather than the memory status.
    const autonomy = this.#leadAutonomy, shownAt = Date.now()
    const read = autonomy ? await Promise.all([autonomy.view(), autonomy.settingsShownAt()]).then(([view, since]) =>
      ({ settings: leadSettingsStatus(view, undefined, since, leadRulesHeld(journal.state), journal.state.memoryEpoch?.memory.format !== 2) }), () => null) : null
    return { text: read?.settings ? `${memory}\n${read.settings}` : memory, ...(read ? { settingsShownAt: shownAt } : {}) }
  }
  /** The status a desk wake carries: null when the memory store cannot be read, or takes longer than
   * `LEAD_WAKE_MEMORY_STATUS_MS` to open, so a corrupt file or a slow first open never stalls or stops a wake. */
  async #leadMemoryStatusForWake(): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), LEAD_WAKE_MEMORY_STATUS_MS); timer.unref?.() })
    try { return await Promise.race([this.#leadMemoryContext().then(note => note?.text ?? null, () => null), late]) }
    finally { clearTimeout(timer) }
  }
  /** The Lead's memory: Core, Archive, the inbox and their versions, beside the journal. Opened once; the first open
   * carries today's kept and offered lines across from the planner's file, which is left where it is. */
  #leadMemory(): Promise<LeadMemoryStore> {
    if (this.#leadEnabled !== true) return Promise.reject(leadRefusal('lead-unavailable'))
    return this.#leadMemoryOpen ??= LeadMemoryStore.open({ dir: join(this.#state.directory, 'lead'), legacy: () => this.#leadPlanner().readMemory(),
      // Forgotten is forgotten in search too: the conversation the desk kept loses the passages that said it.
      onForget: async texts => { const corpus = await this.#leadCorpus(); await (texts === 'all' ? corpus.clear() : corpus.forget(texts)) } }).then(store => {
      this.#leadStores.push(store)
      this.#leadMemoryReady = store
      this.#leadMemoryConnect?.(store)
      this.#onLeadDispose(store.onChange(revision => this.#push({ method: 'lead/memory/changed', params: { revision } })))
      return store
    }, error => { this.#leadMemoryOpen = null; throw error })
  }

  /**
   * One host notice in the Lead's thread for a change the person's own press made: a kept memory, an applied settings
   * proposal (#2176). Both surfaces draw it as a host notice. A thread that cannot take it leaves the change as it is.
   */
  async #leadReceipt(text: string, after?: number, proposal?: string): Promise<void> {
    const journal = this.#leadJournal
    if (!journal) return
    await journal.receipt(text.length > 600 ? `${text.slice(0, 599)}…` : text, after, proposal && /^[A-Za-z0-9._:-]{1,128}$/.test(proposal) ? proposal : undefined).catch(error => { this.#logger.warn(`lead receipt not written: ${(error as Error).message}`) })
  }

  /** The board with the Lead's open question on it, by the desk's ask states; the board as it is when none is open. */
  #withLeadAsk(board: LeadWorkBoard): LeadWorkBoard {
    const open = this.#leadPresence?.openAsk()
    if (!open) return board
    return { ...board, ask: { id: open.id, question: open.question, at: open.at, ...(open.expiresAt === undefined ? {} : { expiresAt: open.expiresAt }) } }
  }

  #leadMemoryShown(view: LeadMemoryView): LeadMemoryView { return this.#leadMemoryFault ? { ...view, fault: this.#leadMemoryFault } : view }

  #leadMemoryTrack(work: Promise<unknown>, failure: string): void {
    const tracked = work.catch(() => { if (!this.#disposed) this.#logger.warn(failure) }).finally(() => { this.#leadMemoryWork.delete(tracked) })
    this.#leadMemoryWork.add(tracked)
  }

  #leadCorpus(): Promise<LeadConversationCorpus> {
    return this.#leadCorpusOpen ??= LeadConversationCorpus.open(join(this.#state.directory, 'lead')).catch(error => { this.#leadCorpusOpen = null; throw error })
  }

  /**
   * The Lead reads Core through a journal record, so what it sees changes only when its epoch does: each change to the
   * store is journaled at once, and the loop takes it up at the next boundary. The conversation is copied for search as
   * the journal grows, and a tidy runs at most once a day, only while the Lead is idle and no goal is running.
   */
  #connectLeadMemory(journal: LeadJournal, options: { readonly prices: LeadServiceOptions['prices']; readonly messagesTransport?: LeadServiceOptions['messagesTransport'] }): void {
    let closed = false
    this.#onLeadDispose(async () => { closed = true; this.#leadMemoryConnect = null; await Promise.all([...this.#leadMemoryWork]) })
    const fault = (next: 'journal' | null, revision: number) => {
      if (this.#leadMemoryFault === next) return
      this.#leadMemoryFault = next
      this.#push({ method: 'lead/memory/changed', params: { revision } })
    }
    const publish = async (store: LeadMemoryStore) => {
      const current = journal.state.memory, core = store.core()
      if (closed) return
      if (current.format === 2 && JSON.stringify(current.entries) === JSON.stringify(core.entries)) return fault(null, store.revision)
      try {
        await journal.memoryCore({ revision: Math.max(core.revision, current.revision + 1), entries: core.entries })
        fault(null, store.revision)
      } catch (error) {
        // Never quietly: the Lead goes on reading the copy the journal last accepted, and the window says so.
        fault('journal', store.revision)
        throw error
      }
    }
    let connected: LeadMemoryStore | null = null, publication: Promise<void> = Promise.resolve()
    const connect = (store: LeadMemoryStore) => {
      if (closed || connected === store) return
      connected = store
      const queue = () => {
        const work = publication.then(() => publish(store))
        publication = work.catch(() => {})
        this.#leadMemoryTrack(work, 'Lead memory could not reach the journal')
      }
      this.#onLeadDispose(store.onChange(() => { if (!closed) queue() }))
      queue()
    }
    this.#leadMemoryConnect = connect
    this.#leadMemoryTrack(this.#leadMemory().then(connect), 'Lead memory could not be opened')
    // Messages carry no time of their own: each is dated when the desk first sees it, which is when it was sent for
    // every message after this desk started.
    const seen = new Map<string, number>()
    const copy = () => {
      if (closed) return
      const messages = journal.state.messages, now = Date.now()
      for (const message of messages) if (!seen.has(message.id)) seen.set(message.id, now)
      if (seen.size > messages.length + 1000) { const live = new Set(messages.map(message => message.id)); for (const id of seen.keys()) if (!live.has(id)) seen.delete(id) }
      this.#leadMemoryTrack(this.#leadCorpus().then(corpus => closed ? undefined : corpus.add(messages, id => seen.get(id))), 'The Lead conversation was not copied for search')
    }
    copy()
    this.#onLeadDispose(journal.onChange(copy))
    const tidier = createLeadMemoryTidier({ prices: options.prices, transport: options.messagesTransport ?? leadProviderTransport,
      resolveKey: async () => (await this.#credentials.leadStatus('anthropic')).configured ? await this.#credentials.resolveLead('anthropic') : null })
    const tidy = setInterval(() => {
      const phase = journal.state.phase
      if (closed || !this.#leadReady || !this.#features.read().lead || this.#leadService?.requestInFlight || phase === 'running' || phase === 'planning' || phase === 'following') return
      this.#leadMemoryTrack(this.#leadMemory().then(store => runLeadMemoryTidy(store, tidier)), 'Lead memory tidy did not run')
    }, 60 * 60 * 1000)
    tidy.unref?.()
    this.#onLeadDispose(() => clearInterval(tidy))
  }

  /** Search for the Lead: Archive, the conversation the desk kept, and the summaries that replaced parts of it. */
  async #leadMemorySearch(query: string, limit?: number) {
    const store = await this.#leadMemory()
    const corpus = await this.#leadCorpus().catch(() => null)
    const summaries: LeadMemoryDoc[] = (this.#leadContextStore?.facts().checkpoints ?? []).flatMap(checkpoint => checkpoint.text ? [{ id: checkpoint.id, text: checkpoint.text, at: checkpoint.at, kind: 'summary' as const }] : [])
    const docs: LeadMemoryDoc[] = [...store.archive().map(entry => ({ id: entry.id, text: entry.text, at: entry.createdAt, kind: 'memory' as const, by: entry.by })), ...corpus?.docs() ?? [], ...summaries]
    const results = leadMemoryRank(docs, query, limit)
    const used = results.filter(hit => hit.source.kind === 'memory').map(hit => hit.source.id)
    if (used.length) await store.touch(used).catch(() => {})
    return { results }
  }

  /** The timetable and kept lines live beside the journal and stay readable while no Lead goal is open. */
  #leadPlanner(): LeadPlanner {
    if (this.#leadEnabled !== true) throw leadRefusal('lead-unavailable')
    return this.#leadPlannerFiles ??= new LeadPlanner(this.#state.directory)
  }

  async #leadWindow(): Promise<LeadControls> {
    if (this.#leadEnabled !== true) throw leadRefusal('lead-unavailable')
    if (!this.#leadControls) await this.#leadAssembly?.ensure()
    if (!this.#leadControls) throw leadRefusal('lead-unavailable')
    return this.#leadControls
  }

  /** The supervisor registers before recovery and unregisters after exit.
   * No wire field can create this host owner. */
  registerLead(journal: LeadJournal, project: LeadProject): { admission: LeadAdmission; close: () => void } {
    if (this.#leadEnabled !== true) throw leadRefusal('lead-unavailable')
    const close = this.#leadBudgets.register(journal)
    return { admission: new LeadAdmission({ journal, project, budgets: this.#leadBudgets, previews: this.#flowPreviews,
      readIntents: goal => this.#team.stateFor(goal).intents,
      now: () => Date.now(), nextId: () => `lead-start-${randomUUID()}`, slots: this.#leadSlots(journal) }), close }
  }

  /** Live identity and membership for client scope checks. Evidence belongs to
   * explicit Goal reads, never the authorization/notification queue itself. */
  clientScopeViews() {
    const seats = this.#evidence.seats.all()
    return this.#goalStore.list().map(document => ({ goal: document.goal,
      board: { id: document.goal.id }, members: goalMembers(document, seats) }))
  }

  /** Answers are a live per-desk choice, never a connection's cached grant.
   * Only the boolean true, or the explicit scripted-desk switch, enables it.
   * Like run, a tier constrains verbs; socket ownership authenticates the user. */
  clientTiers(): readonly ClientTier[] {
    return this.#state.state.preferences['clientsMayAnswer'] === true || process.env['HARNESSDESK_CLIENTS_MAY_ANSWER'] === '1'
      ? [...CLIENT_TIERS_GRANTED_BY_DEFAULT, 'answer'] : CLIENT_TIERS_GRANTED_BY_DEFAULT
  }

  /** The client's name is stated attribution, not authority. The door's live
   * action tier is checked again here; wire params cannot spoof provenance. */
  async clientIntent(params: HostParams<'team/intent'>, client: string, surface?: 'mcp'): Promise<HostResult<'team/intent'>> {
    if (params.action !== 'done' && params.action !== 'abandon') throw Object.assign(new Error('This action is not on the client surface.'), { wireCode: 'notOnClientSurface' })
    if (params.action === 'done' && !this.clientTiers().includes('answer')) throw Object.assign(new Error('This desk has not granted client answers.'), { wireCode: 'tierNotGranted' })
    const before = this.#flows.executionsFor(params.room).find(run => run.rounds.some(round => round.cards.includes(params.id)))
    const round = before?.rounds.find(round => round.cards.includes(params.id))
    let routed!: () => void
    const routing = new Promise<void>(resolve => { routed = resolve })
    // Subscribe before mutating: a fast next round may open during the save.
    // A successor check may keep that run's queue busy; its durable card is
    // enough to name it without waiting for the command to finish.
    const detach = before && params.action === 'abandon' ? this.addBroadcaster(message => {
      if (message.method !== 'flow/execution-changed' || message.params.execution.id !== before.id) return
      const run = message.params.execution
      if (run.state !== 'running' || run.rounds.some(one => one.n > (round?.n ?? Infinity) && one.cards.length > 0)) routed()
    }) : () => {}
    try {
      await this.#team.intentAction(params.room, params.id, params.action, params.reason, params.outcome, params.context, client, undefined, undefined, surface)
      await this.#team.flush()
      if (params.action === 'done') return null
      if (before) await Promise.race([this.#flows.cardContinuation(before.id), routing])
      // Round metadata can be announced before its board save lands. Name
      // only a successor whose cards survived that save.
      await this.#team.flush()
      const after = before ? this.#flows.executionOf(before.id) : null
      const board = before ? this.#goalStore.read(params.room).board : this.#team.stateFor(params.room)
      const next = after?.rounds.find(one => one.n > (round?.n ?? Infinity) && one.cards.some(id => board.intents.some(card => card.id === id)))
      return { role: round?.role ?? null, nextRole: next?.role ?? null }
    } finally { detach() }
  }

  /**
   * A flow start that came through the client door, stamped with where it came
   * from. The origin is the host's: the door passes what the connection
   * stated, and no wire param can carry or change it.
   */
  clientFlowStart(params: HostParams<'flow/start-goal'>, client: string, via: 'cli' | 'mcp'): Promise<FlowExecution> {
    return startGoal(this.#context, params, { via, client })
  }

  /**
   * A flow start from an MCP client. Off until the person turns it on, then
   * counted against today's number; a start that fails is refunded. It never
   * raises a ceiling: only attended work, and only a Flow saved where the
   * catalogue finds it, so every grant a run from MCP holds is one the person
   * saved. Seat overrides carry no ceiling, so they cannot raise one.
   */
  async clientStart(params: HostParams<'flow/start-goal'>, client: string): Promise<FlowExecution> {
    const admission = await this.#mcpStarts.admit()
    if (!admission.ok) throw Object.assign(new Error(admission.detail), { wireCode: admission.code })
    try {
      if (params.attended === false) {
        throw Object.assign(new Error('An MCP client starts attended work only, so a ceiling a seat cannot hold asks you. Start unattended work in the app.'), { wireCode: 'mcpUnattended' })
      }
      // A front-door Goal is the window's to reuse, and Run again continues an
      // earlier Run in its Team and checkout: both are work on an existing Team.
      if (params.goal !== undefined || (params.continues !== undefined && params.continues !== null)) {
        throw Object.assign(new Error('An MCP client cannot start work on an existing Team.'), { wireCode: 'refused' })
      }
      if (!await this.#savedFlowSource(params.root, params.source)) {
        throw Object.assign(new Error('Start a Flow saved in this project; an MCP client cannot start an edited copy.'), { wireCode: 'mcpUnsavedFlow' })
      }
      return await this.clientFlowStart(params, client, 'mcp')
    } catch (error) {
      await this.#mcpStarts.refund(admission.ticket)
      throw error
    }
  }

  /** Whether this exact text is a Flow the project's catalogue holds, as `flow/source` would read it. */
  async #savedFlowSource(root: string, source: string): Promise<boolean> {
    const digest = sourceDigest(source)
    for (const entry of await this.#flows.catalog(root)) {
      let saved: string
      try { saved = await this.#flows.catalogSource(root, entry.id, entry.origin) }
      catch { continue }
      if (sourceDigest(saved) === digest) return true
    }
    return false
  }

  recordClientAudit(entry: Omit<ClientAuditEntry, 'at' | 'via'>): void {
    this.#audit.append({ at: Date.now(), via: 'client', ...entry })
  }

  addBroadcaster(broadcast: Broadcast): Unsubscribe {
    this.#broadcasters.add(broadcast)
    return () => this.#broadcasters.delete(broadcast)
  }

  /** The payload a freshly connected client needs before it can render. */
  syncPayload(): Extract<WireNotification, { method: 'sync' }> {
    return {
      method: 'sync',
      params: {
        // A consult is never shown, to a window that connects mid-ask included. Each conversation carries the grant the
        // host holds it to: the registry's copy has none a person set, and may hold one an agent echoed back.
        sessions: this.registry.snapshot()
          .filter((session) => !this.#consulting.has(sessionKey(session.runtime, session.id)))
          .map((session) => grantedSession(session, (at) => this.#grantViewOf(String(at.runtime), String(at.sessionId)))),
        // What each conversation has waiting. A reloading client must get this
        // back: a queue that vanished on ⌘R would be the very bug queueing
        // exists to fix.
        queues: this.registry.queues().filter((entry) => !this.#consulting.has(sessionKey(entry.runtime, entry.sessionId))),
        // And what each has running in the background. Same reason: a job
        // that outlives a turn certainly outlives a window reload, and a
        // panel that forgot it would be a panel that lost the job.
        tasks: this.registry.tasks().filter((entry) => !this.#consulting.has(sessionKey(entry.runtime, entry.sessionId))),
        runtimes: [...this.#runtimes.values()].map((runtime) => this.#infoOf(runtime)),
        // Health for every runtime, not only the one selected somewhere: a
        // client that only ever learned the active runtime's health drew
        // every other broken agent as if nothing were wrong with it.
        health: [...this.#runtimes.values()].map((runtime) => ({
          runtime: runtime.info.id,
          health: runtime.health(),
        })),
        plugins: this.#extensions?.plugins() ?? [],
        // Every contribution, not a chosen subset: `contributions/changed`
        // carries a plugin's whole set, so a filtered sync would make the count
        // jump the first time any plugin reloaded. The terminal chip is the
        // host's own and rides along even when no plugin host is attached.
        contributions: [
          ...(this.#extensions?.plugins().flatMap((plugin) => plugin.contributions) ?? []),
          TERMINAL_CHIP,
        ],
      },
    }
  }

  /**
   * The editor plane, for the extension host to hand to `ctx.editor`.
   *
   * Exposed rather than passed in because the plane needs the host's own
   * roots and broadcasters, and the extension host is constructed first — it
   * only needs something that answers the five verbs, and gets it here.
   */
  get editorPlane(): EditorPlane {
    return this.#editor
  }

  /**
   * The plane, replayed to a client that has just connected.
   *
   * Not folded into `syncPayload`: the plane is pushed on every change as its
   * own notification, and a client that receives the same shape on connect
   * and on change has one code path instead of two.
   */
  editorPlaneNotification(): WireNotification {
    return this.#editor.notification()
  }

  /**
   * Every workspace's team surface, replayed to a client that has just
   * connected — one notification per board, the shape every later change
   * arrives in, for the reason the editor plane replays this way.
   */
  teamNotifications(): WireNotification[] {
    return this.#team
      .states('committed')
      .map((state): WireNotification => ({ method: 'team/changed', params: { state } }))
  }

  /**
   * The team plane, for the extension host to hand to `ctx.team`. Exposed
   * rather than passed in for the reason the editor plane is: it needs the
   * host's own registry and broadcasters, and the extension host is
   * constructed first.
   */
  get teamPlane(): Team {
    return this.#team
  }

  /** Every current Seat, read directly from held records without the notification throttle. */
  seatActivities(): readonly SeatActivity[] {
    const seats = this.#evidence.seats.all()
    return this.#goalStore.list().flatMap((document) => {
      const cards = this.#goalIntents(document.goal.id)
      return goalMembers(document, seats).map((seat) => deriveSeatActivity(document.goal.id, seat, cards,
        this.registry.get(runtimeId(seat.session.runtime), makeSessionId(seat.session.sessionId))))
    })
  }

  #refreshSeatActivities(goal: string, cards?: readonly Intent[]): void {
    const document = this.#goalStore.standing(goal) ? this.#goalStore.read(goal) : null
    this.#seatActivities.team(goal, document ? goalMembers(document, this.#evidence.seats.all()) : [],
      document ? cards ?? this.#goalIntents(goal) : [])
  }

  /** Approvals still waiting, replayed so a reloaded client does not lose them. */
  pendingApprovalEvents(): WireNotification[] {
    return this.registry.all().flatMap((record) =>
      [...record.approvals.values()].map(
        (approval): WireNotification => ({
          method: 'event',
          params: { runtime: record.runtime, event: { type: 'approval/requested', approval } },
        }),
      ),
    )
  }

  // ------------------------------------------------------------------ methods

  async call<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>> {
    if (method === 'turn/interrupt' || method === 'session/close' || method === 'session/delete') {
      const target = params as { runtime: RuntimeId; sessionId: SessionId }
      const conversation = JSON.stringify([String(target.runtime), String(target.sessionId)])
      this.options.computer?.engine.stop(conversation)
    }
    if (method.startsWith('lead/')) {
      const features = this.#features.read()
      if (!features.problem && features.lead && this.#leadEnabled && this.#leadReady && !this.#disposed)
        return this.#leadLifetime!.track(() => this.#call(method, params))
      // These are desk views, independent of the optional Lead's owners. Their
      // passive handlers must remain usable by the bell and allowance surfaces.
      const passive = method === 'lead/usage/summary' || method === 'lead/desk/summary' || method === 'lead/inbox/read'
      // The existing disabled controls contract is an empty list, including
      // mutations that have nothing to control. Never reach a live store here.
      const emptyControl = (!this.#leadEnabled || this.#disposed) &&
        (method === 'lead/chats/control' || method === 'lead/chats/resetControl' || method === 'lead/chat/takeOver' || method === 'lead/chat/handBack')
      if (!passive && !emptyControl) throw leadRefusal('lead-unavailable')
      // Admission stays with this request across every await. A later enable
      // cannot lend its owners to a read that never joined their lifetime.
      if (passive) return this.#call(method, params, { ...this.#context,
        leadDeskSummary: params => this.#leadDeskSummary(params, false),
        leadInbox: () => this.#leadInboxRead(undefined, false),
      })
    }
    return this.#call(method, params)
  }

  async #call<M extends HostMethodName>(method: M, params: HostParams<M>, context = this.#context): Promise<HostResult<M>> {
    if (method === 'approval/respond') {
      const addressed = params as HostParams<'approval/respond'>
      if (this.#unfinalizedFor(addressed.runtime, addressed.sessionId)) {
        const decision = addressed.decision
        const approval = this.registry.get(addressed.runtime, addressed.sessionId)?.approvals.get(String(addressed.approvalId))
        const safe = decision.type === 'cancel' || decision.type === 'option' && approval && 'options' in approval &&
          approval.options.some(option => option.id === decision.optionId && option.intent === 'deny')
        if (!safe) throw Object.assign(new OpenUnavailableError(), { approvalNotDelivered: true })
        const live = this.registry.get(addressed.runtime, addressed.sessionId)?.live
        if (live) context = { ...context, sessions: { ...context.sessions, live: async query => {
          if (query.runtime !== addressed.runtime || query.sessionId !== addressed.sessionId ||
            this.registry.get(addressed.runtime, addressed.sessionId)?.live !== live ||
            this.registry.get(addressed.runtime, addressed.sessionId)?.approvals.get(String(addressed.approvalId)) !== approval) throw new OpenUnavailableError()
          return live
        } } }
      }
    }
    try { this.#noteReach(params) }
    catch (error) {
      if (method === 'approval/respond' && error instanceof Error) Object.assign(error, { approvalNotDelivered: true })
      throw error
    }
    // Validated by the wire layer against the same table the handler's type
    // reads from; see `methods/index.ts` for what the table guarantees.
    // Track the entire addressed operation, not only its nested reads: another
    // window must not receive a receipt while close/resume/send is settling.
    const address = params as { readonly runtime?: unknown; readonly sessionId?: unknown }
    if (method === 'session/resume' && typeof address?.runtime === 'string' && typeof address.sessionId === 'string') {
      const record = this.registry.get(runtimeId(address.runtime), makeSessionId(address.sessionId))
      if (record) record.cacheClosed = false
    }
    // The person's own message wins over any carry-on incident: it is the continuation they chose. Only the window's
    // and the phone's doors come through here; carry-on's own sends take the host's path and never count.
    if ((method === 'turn/send' || method === 'turn/queue' || method === 'turn/steer') && typeof address?.runtime === 'string' && typeof address.sessionId === 'string')
      void this.#carryOn.personSent(address.runtime, address.sessionId).catch(() => {})
    if (method === 'workspace/session/send') {
      const chat = (params as { readonly id?: unknown }).id, at = typeof chat === 'string' ? chat.indexOf(':') : -1
      if (typeof chat === 'string' && at > 0) void this.#carryOn.personSent(chat.slice(0, at), chat.slice(at + 1)).catch(() => {})
    }
    const changesSession = ['session/rollback', 'session/revertTurn', 'session/options/set', 'session/settings', 'session/grant/set', 'session/goal', 'session/memory', 'session/switchRecovery'].includes(method)
    const locksSwitch = changesSession || ['session/resume', 'session/close', 'session/remove', 'session/delete', 'session/archive'].includes(method)
    const owner = locksSwitch && typeof address?.runtime === 'string' && typeof address.sessionId === 'string'
      ? { runtime: runtimeId(address.runtime), sessionId: makeSessionId(address.sessionId) } : undefined
    const key = owner && String(sessionKey(owner.runtime, owner.sessionId))
    if (owner && key) {
      if (changesSession) this.#assertSegmentWritable(owner)
      if (this.#switching.has(key)) throw new Error('Wait for the agent switch to finish.')
      if (['session/delete', 'session/archive', 'session/remove'].includes(method) && this.#sessionIndex.conversations.contains(owner.runtime, owner.sessionId)) throw new Error('This session is part of a switched conversation. Its history is kept with that conversation.')
      this.#segmentChanges.set(key, (this.#segmentChanges.get(key) ?? 0) + 1)
    }
    const finish = method !== 'session/prepare-eviction' && method !== 'session/cache-snapshot' && typeof address?.runtime === 'string' && typeof address.sessionId === 'string'
      ? this.#beginTranscriptOperation(runtimeId(address.runtime), makeSessionId(address.sessionId)) : null
    // An approval answered through any door but the phone's own: the phone that had its card open sees where the answer
    // came from, rather than a card that just leaves. Taken before the answer goes, while the approval is still held.
    const answering = method === 'approval/respond' && this.#phoneWork
      ? this.registry.get((params as HostParams<'approval/respond'>).runtime, (params as HostParams<'approval/respond'>).sessionId)
        ?.approvals.get(String((params as HostParams<'approval/respond'>).approvalId)) : undefined
    try {
      const result = await dispatch(context, method, params)
      if (answering) {
        const answered = params as HostParams<'approval/respond'>
        // Bookkeeping for the phone after the answer went: a failure here never fails an answer that was given.
        try { this.#phoneWork?.answeredElsewhere(answered.runtime, answered.sessionId, answering) }
        catch (error) { this.#logger.warn('a phone could not be told an approval was answered', { error: error instanceof Error ? error.name : 'error' }) }
      }
      return result
    }
    finally {
      finish?.()
      if (key) {
        const count = this.#segmentChanges.get(key)! - 1
        if (count) this.#segmentChanges.set(key, count)
        else this.#segmentChanges.delete(key)
      }
    }
  }

  /**
   * A window asked something of one conversation. When a seating holds it, the
   * seating may no longer delete it (`#discardSeat`) — and once the seating is
   * past the point of no return, the ask is refused rather than let start on a
   * conversation that is going.
   *
   * Here, at the one door every window's request comes through, and before the
   * request does anything: a read, a reopen or a message still on its way when
   * a discard decides is one the discard has already heard of. Everything that
   * names a conversation counts — a person who opened it is about to use it,
   * and an empty conversation kept is a smaller mistake than a used one
   * deleted.
   */
  #noteReach(params: unknown): void {
    if (this.#seating.size === 0 || typeof params !== 'object' || params === null) return
    const { runtime, sessionId } = params as { readonly runtime?: unknown; readonly sessionId?: unknown }
    if (typeof runtime !== 'string' || typeof sessionId !== 'string') return
    const inHand = this.#seating.get(sessionKey(runtime, sessionId))
    if (!inHand) return
    if (inHand.removing) {
      throw new SessionGoneError(
        'This conversation was opened for a seat that was passed over, and it is being removed.',
      )
    }
    inHand.reached = true
  }


  // ------------------------------------------------------------------ private

  #lanePreferences() {
    return lanePreferences(Object.hasOwn(this.#state.state.preferences, 'lanes')
      ? this.#state.state.preferences['lanes']
      : DEFAULT_LANE_PREFERENCES)
  }

  /**
   * Which vendor a session of this runtime in `cwd` reaches, as its adapter
   * reports it (`RuntimeInfo.provider`, `AgentRuntime.providerAt`) — what a
   * flow step that must be independent of an earlier one is checked against.
   * Unknown for a runtime that does not say, and for an account slot that
   * runs through a gateway, which can serve anyone's models. Never inferred
   * from a runtime's id or name.
   */
  async #providerOf(runtime: string, cwd: string): Promise<string | null> {
    const agent = this.#runtimes.get(runtime)
    return agent ? reportedProvider(agent, cwd, Boolean(this.options.accounts?.slotOf(agent.info)?.gateway)) : null
  }

  /** A view may have waited on evidence while a newer document or Seat was installed. */
  #currentGoalBoard(id: string): TeamState {
    const document = this.#goalStore.read(id)
    return { ...this.#goalState(id, document), ...memberProjection(document, this.#evidence.seats.all()) }
  }

  #goalState(id: string, document = this.#goalStore.read(id)): TeamState {
    return {
      id,
      name: document.goal.sentence,
      updatedAt: document.goal.updatedAt,
      root: document.goal.root,
      ...(samePath(canonicalPath(document.goal.cwd), canonicalPath(document.goal.root)) ? {} : { cwd: document.goal.cwd }),
      members: [],
      intents: document.board.intents,
      channel: document.board.channel,
      messaging: document.board.messaging,
      nicknames: document.legacy?.nicknames ?? {},
      roles: {},
      plans: document.legacy?.plans ?? [],
      problem: this.#goalStore.problem,
    }
  }

  /** A room created by an older live caller becomes a Goal before a legacy flow seats into it. */
  async #ensureGoalFromTeam(id: string): Promise<void> {
    try {
      this.#goalStore.read(id)
      return
    } catch {
      // Continue only when the compatibility Team really owns this id.
    }
    if (!this.#team.hasRoom(id)) throw new Error('That Goal is not on this desk.')
    const state = this.#team.stateFor(id)
    const at = state.updatedAt || Date.now()
    await this.#goalStore.save({
      version: 1,
      goal: {
        id,
        root: state.root,
        cwd: state.cwd ?? state.root,
        sentence: state.name || 'Imported work',
        state: 'open',
        revision: 0,
        checkout: 'shared',
        dependsOn: [],
        origin: { kind: 'legacy', source: 'live-room' },
        createdAt: at,
        updatedAt: at,
        receipt: null,
      },
      board: {
        nextIntent: Math.max(1, ...state.intents.map((intent) => intent.id + 1)),
        messaging: state.messaging,
        intents: state.intents,
        channel: state.channel,
      },
      citations: [],
      receipt: null,
      operation: null,
    }, null)
  }

  /** The Team engine's copy of a board, saved into its Goal's document: the one writer of a Goal's cards and channel. */
  async #saveTeamProjection(state: TeamState): Promise<void> {
    const legacy = this.#team.legacyFor(state.id)
    const retiredWork = this.#team.checkoutRetirementsFor(state)
    let document: GoalDocument
    try {
      document = this.#goalStore.read(state.id)
    } catch {
      const at = state.updatedAt || Date.now()
      await this.#seatHeldCards.observe(this.#evidence.seats.all(), state, (card) => this.#flows.bindingOf(state.id, card)?.session)
      await this.#goalStore.save({
        ...(retiredWork.length ? { retiredWork } : {}),
        version: 1,
        goal: {
          id: state.id,
          root: state.root,
          cwd: state.cwd ?? state.root,
          sentence: state.name || 'Imported work',
          state: 'open',
          revision: 0,
          checkout: 'shared',
          dependsOn: [],
          origin: { kind: 'legacy', source: 'live-room' },
          createdAt: at,
          updatedAt: at,
          receipt: null,
        },
        board: {
          nextIntent: Math.max(1, ...state.intents.map((intent) => intent.id + 1)),
          messaging: state.messaging,
          intents: state.intents,
          channel: state.channel,
        },
        legacy: {
          source: 'live-room',
          plans: legacy.plans,
          nicknames: legacy.nicknames,
          roster: legacy.roster,
          sourceSha256: createHash('sha256').update(state.id).digest('hex'),
          seatLocations: {},
        },
        citations: [],
        receipt: null,
        operation: null,
      }, null)
      this.#team.restoreCheckoutRetirements(state.id, this.#goalStore.checkoutRetirements(state.id))
      await this.#refreshTeamProjection(state.id)
      return
    }
    if (document.restored || document.goal.state !== 'open' || document.operation) {
      throw new Error('This Goal is read-only or is finishing an operation. Start another Goal for new work.')
    }
    const at = state.updatedAt || Date.now()
    const intents = state.intents
    await this.#seatHeldCards.observe(this.#evidence.seats.all(), state, (card) => this.#flows.bindingOf(state.id, card)?.session)
    await this.#goalStore.save({
      ...document,
      ...(retiredWork.length ? { retiredWork } : {}),
      goal: {
        ...document.goal,
        sentence: state.name || document.goal.sentence,
        revision: document.goal.revision + 1,
        updatedAt: at,
      },
      board: {
        nextIntent: Math.max(1, document.board.nextIntent, ...intents.map((intent) => intent.id + 1)),
        messaging: state.messaging,
        intents,
        channel: state.channel,
      },
      ...(document.legacy ? {
        legacy: {
          ...document.legacy,
          plans: legacy.plans,
          nicknames: legacy.nicknames,
          roster: legacy.roster,
        },
      } : {}),
    }, document.goal.revision)
    this.#team.restoreCheckoutRetirements(state.id, this.#goalStore.checkoutRetirements(state.id))
    await this.#refreshTeamProjection(state.id)
  }

  async #refreshTeamProjection(goal: string): Promise<void> {
    this.#publishingTeamProjection = true
    try {
      await this.#goals.refresh(goal)
    } finally {
      this.#publishingTeamProjection = false
    }
  }

  async #recoverGoalMail(): Promise<void> {
    for (const document of this.#goalStore.list()) {
      if (document.restored || document.goal.state === 'wrapped') continue
      let changed = false
      const channel = document.board.channel.map((entry) => {
        if (entry.kind !== 'message' || entry.state !== 'queued') return entry
        changed = true
        return {
          ...entry,
          state: 'refused' as const,
          reason: 'The desk restarted before the message was delivered.',
        }
      })
      if (!changed) continue
      await this.#goalStore.save({
        ...document,
        board: { ...document.board, channel },
        goal: { ...document.goal, revision: document.goal.revision + 1 },
      }, document.goal.revision)
    }
  }

  /**
   * Whether a Team that is wrapped, or being wrapped, keeps this conversation.
   *
   * It is asked before every send, steer and delivery, so it is a lookup and never a scan of the desk's Goals: the
   * Goal store indexes the conversations its wrapped receipts name, the Seat book indexes a conversation's Seats, and
   * a Goal's standing is read in place. A Goal still mid-wrap has no receipt yet, so its Seats answer for it, and its
   * standing is read live — including the instant a wrap has begun and the receipt is not yet staged.
   */
  #keptByWrappedTeam(params: { runtime: RuntimeId; sessionId: SessionId }): boolean {
    if (this.#goalStore.keptBy(params.runtime, params.sessionId).length > 0) return true
    return this.#evidence.seats.of(params.runtime, params.sessionId).some(seat => {
      if (seat.restored || seat.board === null) return false
      const standing = this.#goals.lifecycle(seat.board)
      return standing === 'closing' || standing === 'wrapped'
    })
  }

  /** Closing membership never turns a wrapped conversation into a loose one. */
  #assertDispatchable(params: { runtime: RuntimeId; sessionId: SessionId }): void {
    this.#assertSegmentWritable(params)
    if (this.#sessionIndex.isRemoved(params.runtime, params.sessionId)) throw new Error('Open this conversation again before sending a message.')
    if (this.#keptByWrappedTeam(params)) throw new Error('This Team is wrapped')
  }

  /**
   * Choosing a conversation for a card is not sending to one, and the person choosing is in another Team: "This Team
   * is wrapped" would point at the Team they are in, so the refusal says whose conversation it is.
   */
  #assertChoosable(params: { runtime: RuntimeId; sessionId: SessionId }): void {
    if (this.#keptByWrappedTeam(params)) throw new Error('That conversation belongs to a wrapped Team.')
  }

  /** Runtime acceptance is work even before a turn/started event arrives. */
  readonly #dispatching = new Map<string, number>()

  async #dispatch<T>(params: { runtime: RuntimeId; sessionId: SessionId }, work: (live: AgentSession) => Promise<T>): Promise<T> {
    return this.#holdDispatch(params, async () => {
      const live = await this.#live(params)
      this.#assertDispatchable(params)
      return work(live)
    })
  }

  async #holdDispatch<T>(params: { runtime: RuntimeId; sessionId: SessionId }, work: () => Promise<T>): Promise<T> {
    this.#assertDispatchable(params)
    const key = String(sessionKey(params.runtime, params.sessionId))
    this.#dispatching.set(key, (this.#dispatching.get(key) ?? 0) + 1)
    try {
      const marker = this.#carryOnMarkerBarriers.get(key)
      if (marker) {
        const record = this.registry.get(params.runtime, params.sessionId), live = record?.live, authority = record?.bodyAuthorityEpoch
        await marker
        if (this.#disposed || !record || this.registry.get(params.runtime, params.sessionId) !== record || record.live !== live || record.bodyAuthorityEpoch !== authority) {
          throw new Error('The conversation changed before the message could be sent.')
        }
        this.#assertDispatchable(params)
      }
      return await work()
    } finally {
      const remaining = this.#dispatching.get(key)! - 1
      if (remaining) this.#dispatching.set(key, remaining)
      else {
        this.#dispatching.delete(key)
        if (!this.#disposed) void this.#carryOn.reachable(String(params.runtime), String(params.sessionId)).catch(() => {})
      }
    }
  }

  /** Whether a Goal's board can no longer change — wrapped, or brought by a backup — so its document is the last word. */
  #goalFinal(goal: string): boolean {
    try {
      const document = this.#goalStore.read(goal)
      return Boolean(document.restored) || document.goal.state !== 'open'
    } catch {
      return false
    }
  }

  /** The last project opened by the host, never a runtime-reported session directory. */
  #shellProject: string | null = null
  #shellCheckoutRoot: string | null = null

  /** A preview may inspect the selected folder; only Start persists its admission. */
  async #teamProjectIdentity(folder: string): Promise<ShellProjectIdentity> {
    await this.#confineRoom(folder)
    const real = await realpath(folder)
    if (!(await stat(real)).isDirectory()) throw new Error('Choose a project folder, then try again.')
    const selected = this.#state.state.workspaces.find(entry => samePath(entry.path, folder))
    if (selected && isShellProjectIdentity(selected.shellIdentity) &&
      (typeof selected.realPath !== 'string' || !samePath(selected.realPath, real) ||
        !await shellProjectUnchanged(selected.realPath, selected.shellIdentity))) {
      throw new Error('The project checkout changed. Open the project folder again, then try again.')
    }
    // An existing identity must still agree. Starting a Team never silently
    // replaces a captured boundary that changed since the person opened it.
    await this.#admitShellProject(real, real)
    // Another opened checkout may admit this repository, but its identity
    // cannot be saved as this folder's: the next Seat validates that pairing.
    return captureShellProject(real)
  }

  async #admitTeamProject(folder: string, expected?: WorkspaceFolderBinding): Promise<void> {
    if (expected) await readWorkspaceFolder(folder, expected)
    const shellIdentity = await this.#teamProjectIdentity(folder)
    const described = await captureWorkspace(folder, expected)
    await this.#state.touchWorkspace({ ...described, lastOpenedAt: Date.now(), shellIdentity })
    this.#boardRoots.clear()
    // The folder is a project the person has open now, and a link counts under one: as when a folder is opened.
    this.#rejudgeRoots()
    void this.#watchProjects()
  }

  async #teamSeatProjectProblem(root: string, cwd: string, isolate: boolean): Promise<string | null> {
    try {
      const identity = await this.#teamProjectIdentity(root)
      const real = await realpath(cwd)
      const checkout = await shellCheckoutIdentity(real)
      const checkoutRoot = checkout?.checkoutRoot ?? real
      if (checkout && (!identity.gitCommonDir || !samePath(checkout.gitCommonDir, identity.gitCommonDir))) {
        return 'The Team checkout belongs to another project. Open the project folder again, then preview again.'
      }
      if (!samePath(checkoutRoot, identity.checkoutRoot) &&
        !samePath(await this.#worktrees.shellRoot(identity.project, checkoutRoot, identity.gitCommonDir, identity.checkoutRoot), checkoutRoot)) {
        return 'The Team checkout is no longer available. Open the project folder again, then preview again.'
      }
      if (isolate) {
        if (!identity.gitCommonDir || !(await revisionOf(real))?.head) return 'Choose a Git project with an initial commit, then preview again.'
        // Follow the same main-checkout resolution as allocation, without
        // creating its container. The nearest existing parent must be usable.
        let parent = dirname(await managedWorktreePath(real, this.#state.directory, 'lane-preview'))
        for (;;) {
          const info = await stat(parent).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw error
          })
          if (info) {
            if (!info.isDirectory()) throw new Error('The checkout parent is not a folder')
            await access(parent, constants.W_OK | constants.X_OK)
            break
          }
          const above = dirname(parent)
          if (above === parent) throw new Error('No checkout parent is available')
          parent = above
        }
      }
      return null
    } catch {
      return 'The project cannot open its attempts here. Open the project folder again, then preview again.'
    }
  }

  /** Only person-opened or explicitly selected Team projects admit shell authority; session listings never do. */
  async #admitShellProject(project: string | null | undefined, checkout?: string, startFolder?: string): Promise<ShellProjectIdentity | undefined> {
    if (!project || !isAbsolute(project)) return undefined
    const real = await realpath(project).catch(() => undefined)
    if (!real) return undefined
    await this.#recoverActionFolder(real, startFolder)
    const wanted = await shellCheckoutIdentity(real)
    const preferred = checkout && isAbsolute(checkout) ? await realpath(checkout).catch(() => undefined) : undefined
    // Several person-opened checkouts can share a project. Prefer the captured
    // identity naming this placement; the candidate itself grants nothing.
    const matches = (identity: unknown) => preferred !== undefined && isShellProjectIdentity(identity) && samePath(identity.checkoutRoot, preferred)
    const entries = [...this.#state.state.workspaces].sort((a, b) =>
      Number(matches(b.shellIdentity)) - Number(matches(a.shellIdentity)))
    for (const entry of entries) {
      const identity = entry.shellIdentity
      const folder = savedWorkspaceBinding(entry)
      if (!isShellProjectIdentity(identity) || !folder) continue
      const opened = folder.path
      // Only stored roots or a checkout of the stored Git identity can be candidates.
      const named = samePath(real, identity.project) || samePath(real, opened) || samePath(real, identity.checkoutRoot)
      const related = wanted && identity.gitCommonDir !== null && samePath(wanted.gitCommonDir, identity.gitCommonDir)
      if (!named && !related) continue
      const observed = await measureWorkspaceFolder(opened, undefined, folderReadDeadline(opened, startFolder))
      if (observed.settled !== 'value' || !sameWorkspaceFolder(observed.value, folder) || !await shellProjectUnchanged(opened, identity)) {
        throw new Error('The project checkout changed or is no longer open. Open it again before running shell commands.')
      }
      // A redirected candidate cannot redefine the captured project either.
      if (!named && (!wanted || !samePath(real, wanted.checkoutRoot))) continue
      return identity
    }
    return undefined
  }

  async #shellWorkspace(scope: ScopeQuery): Promise<WorkspaceAdmission | undefined> {
    const record = scope.runtime && scope.sessionId ? this.registry.get(scope.runtime, scope.sessionId) : undefined
    // Durable records are candidates, re-admitted against person-opened projects on every invocation.
    const retained = record ? this.#evidence.seats.latestKeptOf(record.runtime, record.session.id) : null
    const kept = record && !record.shellCheckout ? retained : null
    let checkout = record?.shellCheckout ?? kept?.checkout
    let admitted: ShellProjectIdentity | undefined
    let ordinaryRoot: string | undefined
    // The ordinary conversation's own folder, as a real path: where a fallback to its project's main checkout runs.
    let ordinaryCwd: string | undefined
    // Runtime cwd is only a candidate for an ordinary conversation, never a replacement for Seat placement.
    if (record && !retained && !record.seatedAs && !this.#seating.has(sessionKey(record.runtime, record.session.id)) &&
      (!record.shellCheckout || record.shellCheckout.source === 'fallback') && isAbsolute(record.session.cwd)) {
      const realCwd = await realpath(record.session.cwd).catch(() => undefined)
      ordinaryCwd = realCwd
      const requested = realCwd ? await shellCheckoutIdentity(realCwd) : null
      if (realCwd && requested && !samePath(requested.gitDir, requested.gitCommonDir) &&
        (samePath(realCwd, requested.checkoutRoot) || realCwd.startsWith(`${requested.checkoutRoot}${sep}`))) {
        const openedCheckoutRoots = this.#state.state.workspaces.flatMap((entry) =>
          savedWorkspaceBinding(entry) && isShellProjectIdentity(entry.shellIdentity) ? [entry.shellIdentity.checkoutRoot] : [])
        const eligible = await this.#worktrees.shellCheckoutEligible(requested.checkoutRoot, requested.checkoutRoot, openedCheckoutRoots)
        const candidate = eligible ? await this.#admitShellProject(requested.checkoutRoot, requested.checkoutRoot) : undefined
        if (candidate && !samePath(requested.checkoutRoot, candidate.project) && samePath(requested.gitCommonDir, candidate.gitCommonDir ?? '')) {
          const root = await this.#worktrees.shellRoot(candidate.project, requested.checkoutRoot, candidate.gitCommonDir, candidate.checkoutRoot)
          if (samePath(root, requested.checkoutRoot)) {
            checkout = { project: candidate.project, cwd: root, source: 'own' }
            admitted = candidate
            ordinaryRoot = root
          }
        }
      }
    }
    admitted ??= await this.#admitShellProject(checkout?.project, checkout?.cwd)
    const identity = admitted ?? await this.#admitShellProject(this.#shellProject)
    if (!identity) {
      if (this.#shellProject) throw new Error('The project checkout changed or is no longer open. Open it again before running shell commands.')
      return undefined
    }
    // A foreign or stale project loses its cwd as well; it cannot authorize a lane of the fallback project.
    const project = identity.project
    const cwd = ordinaryRoot ?? await this.#worktrees.shellRoot(project, admitted ? checkout?.cwd : undefined, identity.gitCommonDir, identity.checkoutRoot)
    // A Seat owns its placement only while shellRoot can still return that admitted checkout.
    const placement = checkout && (kept ? await realpath(checkout.cwd).catch(() => undefined) : checkout.cwd)
    const source = admitted && checkout && placement && samePath(cwd, placement)
      ? ordinaryRoot ? 'own' : record?.shellCheckout?.source ?? (kept ? 'own' : 'fallback')
      : 'fallback'
    if (record) record.shellCheckout = { project, cwd, source }
    // A conversation working in the project's main checkout while the desk has a linked worktree open falls back to the
    // main checkout, which the open workspace also admits; without entering it, a call ran in the open worktree and read
    // that checkout's files instead of the conversation's own (a phone-started session's `hello` read as missing).
    // Both sides as real paths: the root may be spelt through a symlink (/tmp for /private/tmp) while the folder is not,
    // and a root that cannot be resolved is no fallback (the call then stays where it was).
    const realRoot = ordinaryCwd === undefined ? undefined : await realpath(cwd).catch(() => undefined)
    const inFallback = ordinaryCwd !== undefined && realRoot !== undefined &&
      (samePath(ordinaryCwd, realRoot) || ordinaryCwd.startsWith(`${realRoot}${sep}`))
    return { root: cwd, enterCheckout: (source === 'own' || inFallback) && !samePath(cwd, this.#shellCheckoutRoot ?? '') }
  }

  /** The folder a live session works in, straight off the registry; null when that session is not live. */
  #sessionCwd(runtime: string, sessionId: string): string | null {
    return this.registry.get(runtimeId(runtime), makeSessionId(sessionId))?.session.cwd ?? null
  }

  /** A Goal's cards as they stand: the Team's copy, the one writer, once it holds the board; the document until then. */
  #goalIntents(goal: string): readonly Intent[] {
    return this.#team.hasRoom(goal) ? this.#team.stateFor(goal).intents : this.#goalStore.read(goal).board.intents
  }

  #goalClaimable(goal: string, card: number, runtime: string, sessionId: string): boolean {
    return this.#claimableIn(this.#goalIntents(goal), goal, card, runtime, sessionId)
  }

  #claimableIn(intents: readonly Intent[], goal: string, card: number, runtime: string, sessionId: string, cwd?: string): boolean {
    /* A card a flow bound to one Seat is that Seat's alone; while the Seat is
       still opening, only that opening's own claim — the one GoalPlane.seat
       makes inside the same transaction — may take it. */
    const bound = this.#flows.bindingFor(goal, card)
    if (bound && !(bound.session ? bound.session.runtime === runtime && bound.session.sessionId === sessionId : bound.opening)) return false
    const intent = intents.find((one) => one.id === card)
    if (!intent || intent.state === 'done' || intent.state === 'abandoned' ||
      intent.state === 'claimed' && !(intent.claim?.runtime === runtime && intent.claim.sessionId === sessionId) ||
      intent.state === 'blocked' && intent.blockedBy === 'hand') return false
    const waits = intent.dependsOn.some((id) => {
      const dependency = intents.find((one) => one.id === id)
      return dependency !== undefined && dependency.state !== 'done'
    })
    if (waits) return false
    // A card whose paths overlap a live claim is not claimable, exactly as `claim` refuses it for an agent.
    if (this.#team.refuseOverlap(goal, intents, card, runtime, sessionId, cwd) !== null) return false
    return !intents.some((one) =>
      one.id !== card && one.state === 'claimed' && one.claim?.runtime === runtime && one.claim.sessionId === sessionId,
    )
  }

  #goalStranded(intent: Intent): boolean {
    if (intent.state !== 'claimed' || !intent.claim?.leaseUntil || Date.now() < intent.claim.leaseUntil) return false
    return this.registry.get(intent.claim.runtime, makeSessionId(intent.claim.sessionId)) === undefined
  }

  /**
   * A change the Goal plane makes to a Goal's cards — a claim, a release —
   * inside the Goal's queue it already holds. Made to the Team's copy, the one
   * writer of a Goal's board, and saved from it; only before the Team holds
   * the board (recovery at launch) is the document written directly, when
   * there is no second copy to keep up with. `patch` is checked against the
   * cards as they stand and may refuse by throwing, before anything moves.
   */
  async #goalPlaneWrite(goal: string, patch: (intents: readonly Intent[]) => readonly Intent[]): Promise<void> {
    /* While a wrap is staged, its releases are written alone, onto the
       document as the wrap read it: nothing the Team changed since rides along
       into a document whose receipt never saw it. A wrap only — an
       assignment or a release has no receipt, and its claim has to find the
       cards as the one writer holds them, including a card whose own save is
       still queued behind another. Patched onto the document instead, that
       card was missing, the claim was refused, and the assignment stayed
       staged, refusing every later save of the Goal. */
    const carriedPatch = (intents: readonly Intent[]) => {
      const owned = this.#team.ownedCheckouts(goal, intents)
      return carryCardWork(owned, patch(owned))
    }
    const staged = this.#goalStore.read(goal).operation?.kind === 'wrap'
    const save = staged
      ? async () => {
        const now = this.#goalStore.read(goal)
        const intents = carriedPatch(now.board.intents)
        if (intents !== now.board.intents) await this.#writeGoalBoard(goal, { ...this.#goalState(goal), intents: [...intents] })
      }
      /* Whole: a Team save this write carries is answered as done once it
         lands, so its name, messaging and plans have to land here too. */
      : (state: TeamState) => this.#writeGoalBoard(goal, state, { whole: true })
    if (!(await this.#team.goalPlaneWrite(goal, patch, save, { carry: !staged }))) {
      const document = this.#goalStore.read(goal)
      const intents = carriedPatch(document.board.intents)
      if (intents === document.board.intents) return
      await this.#writeGoalBoard(goal, { ...this.#goalState(goal), intents: [...intents] })
    }
    this.#retryStuckGoals()
  }

  /**
   * Queues a retry of every stuck set-aside behind whatever holds the Goal
   * queue. Never awaited: every caller is inside that queue, or answering a
   * verb that must not wait on it. Cheap when nothing is stuck.
   */
  #retryStuckGoals(): void {
    void this.#goals.retryStuck().catch((error: unknown) => {
      this.#logger.warn('goal set-aside retry failed', { error: error instanceof Error ? error.message : String(error) })
    })
  }

  /**
   * A Goal's cards and channel, written into its document from one copy of
   * the board. Refused once the Goal is wrapped or was brought by a backup;
   * allowed while one of the Goal plane's own operations — a release, the
   * wrap's own releases — is in progress, since that operation is what is
   * writing. `whole` writes the rest of the Team's copy with them — the name,
   * messaging, and a legacy room's plans, nicknames and roster — exactly as
   * `#saveTeamProjection` would.
   */
  async #writeGoalBoard(goal: string, state: TeamState, options: { readonly whole?: boolean } = {}): Promise<void> {
    const document = this.#goalStore.read(goal)
    if (document.restored || document.goal.state === 'wrapped') {
      throw new Error('This Goal is read-only. Start another Goal for new work.')
    }
    await this.#seatHeldCards.observe(this.#evidence.seats.all(), state, (card) => this.#flows.bindingOf(goal, card)?.session)
    const at = Date.now()
    const legacy = options.whole && document.legacy ? this.#team.legacyFor(goal) : null
    const retiredWork = this.#team.checkoutRetirementsFor(state)
    await this.#goalStore.save({
      ...document,
      ...(retiredWork.length ? { retiredWork } : {}),
      board: {
        ...document.board,
        nextIntent: Math.max(1, document.board.nextIntent, ...state.intents.map((intent) => intent.id + 1)),
        ...(options.whole ? { messaging: state.messaging } : {}),
        intents: state.intents,
        channel: state.channel,
      },
      goal: {
        ...document.goal,
        ...(options.whole ? { sentence: state.name || document.goal.sentence } : {}),
        revision: document.goal.revision + 1,
        updatedAt: at,
      },
      ...(legacy && document.legacy ? {
        legacy: { ...document.legacy, plans: legacy.plans, nicknames: legacy.nicknames, roster: legacy.roster },
      } : {}),
    }, document.goal.revision)
    this.#team.restoreCheckoutRetirements(goal, this.#goalStore.checkoutRetirements(goal))
  }

  async #claimGoalCard(goal: string, card: number, opening: SeatOpening): Promise<void> {
    const { runtime, sessionId } = opening.session
    /* Read fresh at the moment of claiming, same as `upstream` — a shared
       checkout may have moved since its Seat opened. This snapshot is what a
       finish later compares against (`IntentClaim.dirtyPaths`,
       `FlowExecutions.refuseDirty`) to tell a card's own leftover work apart
       from a checkout's pre-existing dirt; a failed read leaves it null,
       which is a finish's own signal to never refuse for dirt it cannot
       attribute (#1049). */
    const physical = canonicalPath(opening.checkout.cwd)
    const [upstream, dirtyPaths, checkoutMark, identity] = await Promise.all([
      upstreamTipOf(physical).catch(() => null),
      revisionOf(physical).then((revision) => revision?.dirtyPaths ?? null).catch(() => null),
      checkoutMarkOf(physical).catch(() => null),
      shellCheckoutIdentity(physical),
    ])
    await this.#goalPlaneWrite(goal, (intents) => {
      const current = intents.find((one) => one.id === card)
      if (!current) throw new Error('Choose an existing card.')
      if (current.state === 'claimed' && current.claim?.runtime === runtime && current.claim.sessionId === sessionId) return intents
      if (!this.#claimableIn(intents, goal, card, runtime, sessionId, physical)) {
        /* A file conflict says which paths, and which card holds them: the
           person reading the stalled run has to know what to untangle. */
        const overlap = this.#team.refuseOverlap(goal, intents, card, runtime, sessionId, physical)
        if (overlap) throw new Error(`Refused: ${overlap}`)
        throw new Error('This card cannot be assigned now. Resolve its dependency, role or file conflict first.')
      }
      const at = Date.now()
      return intents.map((intent) => intent.id === card ? {
        ...intent,
        state: 'claimed' as const,
        // Where the Seat's checkout stood as it took the card: the start of this card's work.
        claim: { runtime: runtime as RuntimeId, sessionId, at, cwd: identity?.checkoutRoot ?? physical, head: opening.checkout.head, upstream, dirtyPaths, checkoutMark },
        // A live claim measures to HEAD, not to wherever it last stopped.
        until: null,
        untilBranch: undefined,
        updatedAt: at,
        blockedBy: null,
        blockedReason: null,
      } : intent)
    })
  }

  /**
   * Carry-on (piece D): a card's claim passes from a Seat to its replacement.
   * Only the claim's holder changes; where the checkout stood when the card was
   * taken stays, because the replacement works in the same checkout.
   */
  async #moveGoalClaim(goal: string, card: number, from: SeatRecord, to: SeatRecord): Promise<void> {
    await this.#goalPlaneWrite(goal, (intents) => {
      const current = intents.find((one) => one.id === card)
      if (!current) throw new Error('Choose an existing card.')
      if (current.claim?.runtime === to.session.runtime && current.claim.sessionId === to.session.sessionId) return intents
      // A card its Seat had not claimed (it was finished, say) has no claim to move.
      if (current.state !== 'claimed' || current.claim?.runtime !== from.session.runtime || current.claim.sessionId !== from.session.sessionId) return intents
      const at = Date.now()
      return intents.map((intent) => intent.id === card && intent.claim ? {
        ...intent, claim: { ...intent.claim, runtime: to.session.runtime as RuntimeId, sessionId: to.session.sessionId }, updatedAt: at,
      } : intent)
    })
  }

  /**
   * Carry-on (piece D): a replacement Seat for one that reached a usage limit
   * (§9.2). A sibling account of the same agent reopens the same thread under
   * the new Seat; anything else is the same Agent seated again in the same
   * checkout, whose first work message is the handoff packet. Never a
   * mutation: the old Seat is closed with `limit` by the Goal plane once the
   * new one holds the lane and the claim.
   */
  async #replaceSeat(seat: SeatRecord, target: SeatReplacement): Promise<SeatRecord | { readonly refused: string }> {
    const opened: { record: SeatRecord | null } = { record: null }
    const level: CeilingLevel = seat.ceiling?.level ?? (seat.standing.kind === 'ceiling' ? seat.standing.level
      : seat.standing.kind === 'permission' ? ceilingOfPermission(seat.standing.permission) : 'read')
    try {
      const record = await this.#goals.replaceSeat(seat, target.card, async (where) => {
        opened.record = target.mode === 'sameThread'
          ? await this.#reopenSeatOn(seat, where.cwd, target, level)
          : await this.#seatAgainOn(seat, where, target, level)
        return opened.record
      })
      this.#membershipChanged(record.session.runtime as RuntimeId, record.session.sessionId)
      return record
    } catch (error) {
      // Past the move, the replacement holds the work: it stays, and the run finishes the move from where it went.
      if (opened.record && !(error instanceof SeatMovedError)) await this.#retireSeat(opened.record.session.runtime, opened.record.session.sessionId).catch(() => {})
      else if (opened.record) this.#membershipChanged(opened.record.session.runtime as RuntimeId, opened.record.session.sessionId)
      return { refused: error instanceof Error ? error.message : String(error) }
    }
  }

  /** The same thread, reopened by a sibling account: one live writer per thread, so the stuck account lets go first. */
  async #reopenSeatOn(seat: SeatRecord, cwd: string, target: SeatReplacement, level: CeilingLevel): Promise<SeatRecord> {
    const from = { runtime: runtimeId(seat.session.runtime), sessionId: makeSessionId(seat.session.sessionId) }
    // What an Agent's attachments were approved for is one runtime's load set: it does not carry to another account.
    // Read from the declarations the Seat actually froze, never from the record every Agent Seat writes: one that
    // declared nothing moves on the same thread. A filter lost, or an Agent that declares (or cannot be read), refuses.
    if (await this.#attachments.filters(seat.id) || await this.#attachments.lostFilter(seat.id) || (await this.#agentDeclaresAttachments(seat)) !== false) {
      throw new Error('Its attachments do not carry over to another account.')
    }
    await this.call('session/close', from).catch(() => undefined)
    await this.call('session/resume', { runtime: runtimeId(target.runtime), sessionId: from.sessionId, ...(target.model ? { options: { model: target.model } } : {}) })
    const held = await this.#holdSeat(target.runtime, seat.session.sessionId, level)
    const live = await this.#teamLive(runtimeId(target.runtime), seat.session.sessionId)
    // The limits it carries are the ones it was opened with, on this thread as on the one it leaves, and they are said as they were
    // written: ones that cannot be read are the narrowest there are, and not none. The handle it was reopened on opened from nothing
    // and was not told them (its line is not written yet, and nothing reads a line that is not), and a handle that is not told answers
    // its own requests, so it is told before the line is kept; one that cannot be told is closed, as everywhere (`#standNarrowed`).
    if (seat.grant !== undefined && isNarrowed(parseGrant(seat.grant) ?? UNREADABLE_GRANT)) {
      try { live.standNarrowed?.(true) } catch (error) {
        await this.#closeUnasked(runtimeId(target.runtime), makeSessionId(seat.session.sessionId), live, error, { why: 'tell', seat: true, say: true })
      }
    }
    const { model: _model, ...picks } = seat.seat
    return this.#evidence.seats.opened({
      agent: seat.agent, briefDigest: seat.briefDigest,
      ...(seat.runtimeServers !== undefined ? { runtimeServers: seat.runtimeServers } : {}),
      seat: { ...picks, runtime: target.runtime, ...(target.model ? { model: target.model } : {}) },
      seatLabel: this.#labelOf(target.runtime, live.options()),
      passedOver: [], standing: seat.standing, ceiling: held.ceiling,
      ...(seat.grant !== undefined ? { grant: seat.grant } : {}),
      cwd, ...(seat.checkout.project ? { project: seat.checkout.project } : {}),
      session: { runtime: target.runtime, sessionId: seat.session.sessionId },
      board: seat.board, role: seat.role,
    })
  }

  /** The same Agent, seated again on `target` in the same checkout, with the same ceiling and role. */
  async #seatAgainOn(seat: SeatRecord, where: Goal, target: SeatReplacement, level: CeilingLevel): Promise<SeatRecord> {
    if (!seat.agent) throw new Error('This seat was opened without an Agent, so it cannot be seated again elsewhere.')
    return (await seatAgent(this.#context, {
      id: seat.agent.id, cwd: where.cwd, project: where.root,
      seats: [{ runtime: target.runtime, ...(target.model ? { model: target.model } : {}) }],
    }, { board: where.id, role: target.role, grant: { kind: 'ceiling', level }, ...(seat.grant !== undefined ? { limits: seat.grant } : {}) })).record
  }

  /**
   * `until` is where the checkout stood, read by `GoalPlane.release` before
   * it ever closed this Seat (issue #1042 P1) — carried into this same patch
   * rather than a second write after the fact, which would have to queue
   * behind this one on the Goal queue its caller already holds (P2). Null on
   * a failed, timed-out or empty read: nothing is recorded, never a guess.
   */
  async #releaseGoalCard(goal: string, seat: SeatId, until: string | null): Promise<void> {
    const record = this.#evidence.seats.byId(seat)
    if (!record) return
    await this.#goalPlaneWrite(goal, (intents) => {
      const held = (intent: Intent) => intent.state === 'claimed' && intent.claim?.runtime === record.session.runtime &&
        intent.claim.sessionId === record.session.sessionId
      const first = intents.find(held)
      if (!first) return intents
      const stoppedCwd = first.claim?.cwd
      const at = Date.now()
      return intents.map(intent => {
        if (!held(intent)) return intent
        const blocked = intent.dependsOn.some(id => {
          const dependency = intents.find(one => one.id === id)
          return dependency !== undefined && dependency.state !== 'done'
        })
        // The departure captured one stop. Further cards can share it only in the same recorded checkout.
        const stoppedHere = intent === first || (stoppedCwd && intent.claim?.cwd && samePath(intent.claim.cwd, stoppedCwd))
        return {
          ...intent, state: blocked ? 'blocked' as const : 'open' as const, claim: null,
          ...(until && stoppedHere ? { until } : {}),
          blockedBy: blocked ? 'graph' as const : null, blockedReason: null, updatedAt: at,
        }
      })
    })
  }

  async #finishGoalOperation(goal: string, operation: string): Promise<void> {
    const document = this.#goalStore.read(goal)
    if (document.operation === null) return
    if (document.operation.id !== operation) throw new Error('Another Goal operation replaced this one. Finish recovery first.')
    await this.#goalStore.save({
      ...document,
      operation: null,
      goal: { ...document.goal, revision: document.goal.revision + 1, updatedAt: Date.now() },
    }, document.goal.revision)
  }

  async #goalAnswer(seat: SeatRecord): Promise<{
    readonly answer: GoalReceipt['answers'][number] | null
    readonly gaps: readonly string[]
  }> {
    const runtime = this.#runtimes.get(seat.session.runtime)
    if (!runtime) return { answer: null, gaps: [`${seat.seatLabel}'s transcript is unavailable.`] }
    let session: Session
    try {
      session = await this.#read(runtime, makeSessionId(seat.session.sessionId))
    } catch {
      return { answer: null, gaps: [`${seat.seatLabel}'s transcript is unavailable.`] }
    }
    const turn = session.turns.at(-1)
    const raw = turn?.items.filter((item) => item.type === 'assistantMessage')
      .map((item) => (item as { readonly text?: string }).text ?? '')
      .filter((text) => text.trim() !== '').at(-1) ?? ''
    const clipped = raw.length <= 16_000 ? raw : `${raw.slice(0, 7_990)}\n… answer truncated …\n${raw.slice(-7_989)}`
    const partial = turn !== undefined && turn.status !== 'completed'
    const gaps = [
      ...(raw ? [] : [`${seat.seatLabel} has no recorded answer.`]),
      ...(raw.length > 16_000 ? [`${seat.seatLabel}'s answer was truncated to 16000 characters.`] : []),
      ...(partial ? [`${seat.seatLabel}'s last answer was partial (${turn.status}).`] : []),
      ...(session.usage === null || session.usage === undefined
        ? [`${seat.seatLabel}'s spend was not recorded.`]
        : session.usage.total.outputExact === false
          ? [`${seat.seatLabel}'s output spend is a lower bound.`]
          : []),
    ]
    return {
      answer: {
        seat: seat.id,
        session: seat.session,
        turn: turn ? String(turn.id) : null,
        text: clipped,
        partial,
        stopReason: !turn || turn.status === 'completed' ? null : (turn.error?.message ?? turn.status),
      },
      gaps,
    }
  }

  async #archiveTeamMembers(team: string): Promise<{ archived: number; stayed: number }> {
    let archived = 0, stayed = 0
    const known = this.#sessionIndex.teamMembers(team)
    for (const row of known) {
      const record = this.registry.get(row.runtime, row.id)
      if (record && (record.running.size > 0 || isBusy(record.session) || record.queue.messages.length > 0)) { stayed++; continue }
      if (row.archived) { archived++; continue }
      try {
        await archiveConversation(this.#context, { runtime: row.runtime, sessionId: row.id, archived: true })
        archived++
      } catch { stayed++ }
    }
    return { archived, stayed }
  }

  async #finishGoalWrap(operation: Extract<GoalOperation, { kind: 'wrap' }>): Promise<void> {
    const document = this.#goalStore.read(operation.goal)
    if (document.operation === null && document.receipt?.id === operation.receipt.id) return
    if (document.operation?.kind !== 'wrap' || document.operation.id !== operation.id ||
        document.operation.receipt.id !== operation.receipt.id) {
      throw new Error('Another Goal operation replaced this wrap. Finish recovery first.')
    }
    const resolutions = new Map(operation.receipt.cards.map((card) => [card.id, card]))
    const at = operation.receipt.wrappedAt
    /* A card the receipt has no disposition for was added after the wrap read
       the board — which the board's wrap barrier now refuses, but an earlier
       build let through and left the Goal wrapping on every launch. It was
       never reviewed, so it is set aside, saying why, on the card and on the
       receipt; the person's own dispositions are left as they approved them. */
    const unreviewed = { resolution: 'dropped' as const, reason: 'Added while the Goal was wrapping, so it was never reviewed.' }
    const setAside = document.board.intents.filter((intent) => !resolutions.has(intent.id))
      .map((intent) => ({ id: intent.id, ...unreviewed }))
    const archiveResult = await this.#archiveTeamMembers(operation.goal)
    const archivedReceipt = { ...operation.receipt, conversations: archiveResult }
    const receipt: GoalReceipt = setAside.length === 0 ? archivedReceipt
      : { ...archivedReceipt, cards: [...operation.receipt.cards, ...setAside] }
    /*
     * Every card a receipt Seat held already lost its claim, and had its stop
     * recorded, before this ever ran (`GoalPlane#stageWrap` reads it, and
     * `Host#releaseGoalCard` records it in the same write that clears the
     * claim — issue #1042 P2). Nothing here still carries a claim to lose a
     * checkout for: a second read this late would find no session left to
     * ask for any of them, which is exactly why it no longer tries.
     */
    const board = {
      ...document.board,
      intents: document.board.intents.map((intent) => {
        const resolution = resolutions.get(intent.id) ?? unreviewed
        return {
          ...intent,
          state: resolution.resolution === 'finished' ? 'done' as const : 'abandoned' as const,
          claim: null,
          blockedBy: null,
          blockedReason: null,
          ...(resolution.reason?.trim() ? { note: resolution.reason.trim() } : {}),
          updatedAt: at,
        }
      }),
    }
    await this.#goalStore.save({
      ...document,
      board,
      receipt,
      operation: null,
      goal: {
        ...document.goal,
        state: 'wrapped',
        receipt: operation.receipt.id,
        revision: document.goal.revision + 1,
        updatedAt: at,
      },
    }, document.goal.revision)
    this.#team.closeGoalWaits(operation.goal)
    // A trigger Goal's reservation settles against its final spend — never awaited inside the Goal's queue.
    this.#intake.wrapped(operation.goal)
    try {
      this.#team.installProjection(this.#currentGoalBoard(operation.goal), this.#goalStore.read(operation.goal).legacy?.roster, { final: true })
      const view = await this.#goals.view(operation.goal)
      this.#push({ method: 'goal/changed', params: { view: goalViewForWire(view) } })
    } catch (error) {
      this.#logger.warn('a wrapped Goal could not be announced after its receipt was stored', {
        goal: operation.goal,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  /**
   * Interrupts every live turn on a Goal's open Seats — a budget stop, a
   * pause, a new head — keeping whatever each already said. A turn that
   * already ended is nothing to interrupt.
   */
  async #interruptGoal(goal: string): Promise<void> {
    const seats = this.#evidence.seats.all().filter((seat) => seat.board === goal && seat.closed === null && !seat.restored)
    const results = await Promise.allSettled(seats.map(async (seat) => {
      const record = this.registry.get(runtimeId(seat.session.runtime), makeSessionId(seat.session.sessionId))
      if (!record?.live || record.running.size === 0) return
      this.options.computer?.engine.stop(JSON.stringify([String(record.runtime), String(record.session.id)]))
      await record.live.interrupt().catch((error: unknown) => {
        this.#logger.warn('a trigger Seat’s turn could not be interrupted', { seat: seat.id, error: error instanceof Error ? error.message : String(error) })
        throw error
      })
    }))
    const errors = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'Some Goal turns could not be interrupted.')
  }

  /** The runtimes a Goal's open Seats spend from. */
  #spendingRuntimes(goal: string): readonly RuntimeId[] {
    return [...new Set(this.#evidence.seats.all()
      .filter((seat) => seat.board === goal && seat.closed === null && !seat.restored)
      .map((seat) => runtimeId(seat.session.runtime)))]
  }

  /**
   * Whether a Goal's Seats still have allowance, as the usage service last
   * read each of their runtimes: a limit reached is spent; no reading, a
   * stale one, or one that failed with nothing to show is unknown — which
   * refuses unattended dispatch rather than guessing.
   */
  #allowanceOf(goal: string): 'available' | 'spent' | 'unknown' {
    const now = Date.now()
    let unknown = false
    for (const runtime of this.#spendingRuntimes(goal)) {
      const report = this.#usageService.cached(runtime)
      if (!report) { unknown = true; continue }
      // A spent allowance that on-demand overage with room covers still takes a turn (#2319).
      if (report.reached !== null || report.lanes.some((lane) => lane.usedPercent >= 100 && usageOverageCovering(lane, report.lanes) === null)) return 'spent'
      if (now - report.fetchedAt > report.staleAfterMs) unknown = true
      else if (report.error && report.lanes.length === 0 && !report.credits) unknown = true
    }
    return unknown ? 'unknown' : 'available'
  }

  /** Reads the allowance of every runtime these Goals spend from again, where the last reading went stale. */
  async #refreshAllowances(goals: readonly string[]): Promise<void> {
    const runtimes = new Set(goals.flatMap((goal) => this.#spendingRuntimes(goal)))
    const now = Date.now()
    for (const runtime of runtimes) {
      const report = this.#usageService.cached(runtime)
      if (report && now - report.fetchedAt < report.staleAfterMs / 2) continue
      await this.#usageService.refresh(runtime).catch(() => undefined)
    }
  }

  /** Every usage sample the ledger holds for a project in a window, and whether it could read all of it. */
  async #usageOf(project: string, from: number, to: number, sessions?: readonly { readonly runtime: string; readonly sessionId: string }[]): Promise<{ readonly samples: readonly UsageSample[]; readonly complete: boolean }> {
    const detail = sessions ? await this.#ledgerService.readSessions({ root: project, from, to }, sessions) : await this.#ledgerService.readInsight({ root: project, from, to })
    return { samples: detail.samples, complete: detail.gaps.length === 0 }
  }

  /**
   * What the host holds on a trigger Goal for a person, read as a snapshot:
   * the Team's held messages, a Seat conversation's approvals and held desk
   * actions, its questions, the cards a flow addressed to a person, and the
   * postings a person has to look at.
   */
  #triggerWaits(goal: string): HostWaits {
    let board: TeamState
    try {
      board = this.#goalState(goal)
    } catch {
      return NO_WAITS
    }
    const actor = (one: TeamActor | null | undefined): string =>
      actorWords(one, (runtime, sessionId) => this.#conversationName(runtime, sessionId))
    const messages = board.channel.flatMap((entry) => entry.kind === 'message' && entry.state === 'held'
      ? [{ id: entry.id, from: actor(entry.from), to: entry.to ? (entry.to.nickname ?? entry.to.title) : 'everyone', reason: entry.reason ?? null }]
      : [])
    const seats = this.#evidence.seats.all().filter((seat) => seat.board === goal && seat.closed === null && !seat.restored)
    const approvals: { id: string; seat: string; what: string; held: boolean }[] = []
    const questions: { id: string; seat: string; what: string }[] = []
    for (const seat of seats) {
      const record = this.registry.get(runtimeId(seat.session.runtime), makeSessionId(seat.session.sessionId))
      if (!record) continue
      const who = seat.agent?.name ?? seat.seatLabel
      for (const approval of record.approvals.values()) {
        if (approval.type === 'userInput' || approval.type === 'elicitation') {
          const what = approval.type === 'userInput' ? approval.questions?.[0]?.question : (approval.message ?? approval.reason)
          questions.push({ id: String(approval.id), seat: who, what: String(what ?? 'A question is waiting in its conversation.') })
          continue
        }
        const what = approval.type === 'command' ? `run ${approval.command}` : approval.type === 'fileChange'
          ? `change ${approval.changes.length === 1 ? 'one file' : `${approval.changes.length} files`}`
          : approval.summary ?? 'an action is waiting'
        approvals.push({ id: String(approval.id), seat: who, what: String(what), held: String(approval.id).startsWith('held-') })
      }
    }
    const executions = this.#flows.executionsFor(goal)
    // An unanswered card only needs its person while the run that opened it
    // is still asking (`live`) — a settled or stopped run is asking nothing
    // more, so answering it would do nothing.
    const steps = board.intents.flatMap((intent) => {
      if (intent.state === 'done' || intent.state === 'abandoned') return []
      const step = flowStepOf(intent, undefined, executions)
      return step?.kind === 'person' && step.live ? [{ card: intent.id, title: intent.title }] : []
    })
    const postings: { key: string; reason: string }[] = []
    for (const run of executions.filter((one) => one.intake)) {
      for (const entry of Object.values(this.#flows.publicationOf(run.id)?.ops ?? {})) {
        if (entry.state === 'uncertain' || (entry.state === 'prepared' && entry.reason !== null) || entry.state === 'started') {
          if (entry.state === 'started' && entry.reason === null) continue
          postings.push({ key: entry.key, reason: gapOf(entry) })
        }
      }
    }
    return { messages, approvals, questions, questionWait: questionWaitOf(this.#state.state.preferences), steps, members: [], postings }
  }

  /**
   * The seam the wire methods are written against. Each member is a closure
   * over this host's own state, so a method module never sees the class —
   * only what it was given — and can be run against a hand-built context.
   */
  /** A seat's own recovery when its turn ends: its card handed back, and a release waiting on it answered. */
  #recoverSeat(runtime: RuntimeId, sessionId: string): void {
    void this.#flows.reArm(runtime, sessionId).catch((error: unknown) => {
      if (!this.#disposed) this.#logger.warn('a Seat could not be re-armed after its turn', { runtime, session: sessionId, error: String(error) })
    })
    // The same turn-ended signal answers a v2 release still waiting on this
    // Seat, rather than a poll of its own guessing when to ask again (#1027).
    this.#flows.retryRelease(runtime, sessionId)
  }

  /**
   * The carry-on service, wired to the host. Every name it reads is the
   * runtime's presentation and an account ordinal or the gateway's own name —
   * never an email; it acts through the same close, resume, create and send a
   * window uses, its sends on the host's path so they never count as the
   * person's.
   */
  /** Identities for live handles, so carry-on can tell the handle it opened from one somebody else attached. */
  readonly #carryOnHandles = new WeakMap<object, string>()
  #carryOnHandleCount = 0
  #carryOnHandle(live: object): string {
    let handle = this.#carryOnHandles.get(live)
    if (handle === undefined) { handle = `h${++this.#carryOnHandleCount}`; this.#carryOnHandles.set(live, handle) }
    return handle
  }

  /**
   * Carry-on's lease on a conversation: the handle it holds and how many opens the conversation had then. It stays
   * carry-on's only while both are unchanged — no other handle, and no other caller opened it since, even one an
   * adapter handed the very same handle.
   */
  #carryOnLease(runtime: RuntimeId, id: SessionId, live: object): string {
    return `${this.#carryOnHandle(live)}@${this.registry.opens(runtime, id).opened}`
  }

  #buildCarryOn(): CarryOnService {
    const preferences = () => this.#state.state.preferences
    const pools = () => {
      const value = preferences()['accountPools']
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, { readonly order?: unknown; readonly whenOut?: string } | undefined> : {}
    }
    const runtimeOf = (id: string) => this.#runtimes.get(runtimeId(id))
    const agentOf = (runtime: AgentRuntime) => String(this.#infoOf(runtime).slot?.agent ?? runtime.info.id)
    const key = (runtime: string, sessionId: string) => ({ runtime: runtimeId(runtime), sessionId: makeSessionId(sessionId) })
    const cannotStart = (runtime: AgentRuntime) => {
      const health = runtime.health()
      return health.state === 'unavailable' && (health.reason === 'notInstalled' || health.reason === 'versionTooOld' || health.reason === 'spawnFailed')
    }
    return new CarryOnService({
      file: join(this.#state.directory, 'carry-on', 'incidents.json'),
      problem: reason => this.#logger.warn(reason),
      capacityNotice: (runtime, sessionId, reason, kind) => this.#push({ method: 'person/notice', params: { notice: {
        id: randomUUID(), where: 'inbox', title: kind === 'capacity' ? 'Carry-on needs space' : 'Carry-on needs attention', body: reason,
        from: { runtime, sessionId, name: 'HarnessDesk' }, at: Date.now(),
      } } }),
      owner: async (runtime, sessionId) => {
        if (this.#evidence.seats.of(runtimeId(runtime), makeSessionId(sessionId)).some(seat => !seat.closed)) return 'seat'
        if (await this.#leadChats?.recovers(`${runtime}:${sessionId}`)) return 'lead'
        return 'chat'
      },
      policy: agent => {
        const policy = carryOnPolicyOf(preferences())
        return { ...carryOnFor(policy, pools()[agent]), otherAgents: policy.otherAgents }
      },
      describe: id => {
        const runtime = runtimeOf(id)
        if (!runtime) return null
        const info = this.#infoOf(runtime), agent = agentOf(runtime)
        const siblings = [...this.#runtimes.values()].filter(one => agentOf(one) === agent)
        const report = this.#usageService.cached(runtime.info.id)
        const account = info.slot?.gateway?.name ?? (siblings.length > 1 ? `account ${siblings.indexOf(runtime) + 1}` : undefined)
        return {
          id, agent, name: info.presentation.name, ...(account ? { account } : {}),
          sessionStore: runtime.sessionStore ?? null, ownSessions: info.slot?.ownSessions === true, gateway: info.slot?.gateway !== undefined,
          // A runtime not started yet is started by the resume or create that uses it; one that cannot start at all is
          // as good as signed out, and the meter's own refusal is the one sign-out signal the host holds without asking.
          signedIn: !cannotStart(runtime) && report?.error?.needsSignIn !== true,
          resume: info.capabilities.resume === true,
        }
      },
      runtimes: () => {
        const all = [...this.#runtimes.values()]
        // Within one agent, the person's own pool order; across agents, as the desk lists them.
        const rank = (runtime: AgentRuntime) => {
          const order = pools()[agentOf(runtime)]?.order
          const at = Array.isArray(order) ? order.indexOf(String(runtime.info.id)) : -1
          return at === -1 ? Number.MAX_SAFE_INTEGER : at
        }
        return all.map((runtime, at) => ({ runtime, at })).sort((a, b) =>
          agentOf(a.runtime) === agentOf(b.runtime) ? rank(a.runtime) - rank(b.runtime) || a.at - b.at : a.at - b.at)
          .map(({ runtime }) => String(runtime.info.id))
      },
      rank: id => { const report = this.#usageService.cached(runtimeId(id)); return paceRankOf(report ? [report] : [], Date.now()) },
      meter: async id => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 10_000); timer.unref() })
        try {
          const reports = await Promise.race([this.#usageService.refresh(runtimeId(id)), late])
          const report = reports?.[0]
          if (!report || report.error) return null
          const lane = reachedLaneOf(report) ?? usageBindingLane(report.lanes)
          return { reached: report.reached !== null, blocked: usageBlocked(report), resetsAt: lane?.resetsAt ?? null }
        } finally { clearTimeout(timer) }
      },
      models: id => this.call('runtime/models', { runtime: runtimeId(id) }),
      modelOf: (runtime, sessionId) => this.registry.get(runtimeId(runtime), makeSessionId(sessionId))?.session.settings?.model || undefined,
      titleOf: (runtime, sessionId) => {
        const at = key(runtime, sessionId)
        return this.registry.get(at.runtime, at.sessionId)?.session.title ?? this.#sessionIndex.get(at.runtime, at.sessionId)?.title ?? 'Conversation'
      },
      busy: (runtime, sessionId) => {
        const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
        return !!record && (record.running.size > 0 || this.#queueBusy(record))
      },
      close: async (runtime, sessionId, lease) => {
        if (lease !== undefined) {
          // Only on carry-on's own lease: the handle it attached, with no other open since and none under way.
          const at = key(runtime, sessionId)
          const live = this.registry.get(at.runtime, at.sessionId)?.live
          if (!live || this.registry.opens(at.runtime, at.sessionId).pending > 0 || this.#carryOnLease(at.runtime, at.sessionId, live) !== lease) return
        }
        await this.call('session/close', key(runtime, sessionId))
      },
      resume: async (runtime, sessionId, model) => {
        const at = key(runtime, sessionId)
        const before = this.registry.get(at.runtime, at.sessionId)
        // Already open there, or being opened: somebody else's handle, which carry-on must never close.
        const opens = this.registry.opens(at.runtime, at.sessionId)
        if (before?.live || opens.pending > 0) return null
        const attaches = before?.liveAttaches ?? 0
        await this.call('session/resume', { ...at, ...(model ? { options: { model } } : {}) })
        // Evidence of ownership, per call rather than per handle: exactly one open since the look before the await
        // (carry-on's own), none still under way, and exactly one attachment, the one live now. Anything more means
        // another opener came alongside — perhaps handed the very same handle — and then it is not carry-on's.
        const after = this.registry.get(at.runtime, at.sessionId)
        const now = this.registry.opens(at.runtime, at.sessionId)
        if (!after?.live || (before !== undefined && after !== before) || after.liveAttaches !== attaches + 1 ||
          now.opened !== opens.opened + 1 || now.pending > 0) return null
        return this.#carryOnLease(at.runtime, at.sessionId, after.live)
      },
      incarnation: (runtime, sessionId) => {
        const at = key(runtime, sessionId), record = this.registry.get(at.runtime, at.sessionId)
        return record?.live ? this.#carryOnLease(at.runtime, at.sessionId, record.live) : null
      },
      completedTurn: (runtime, sessionId, turnId, incarnation) => {
        const at = key(runtime, sessionId), record = this.registry.get(at.runtime, at.sessionId)
        if (!record?.live || this.#carryOnLease(at.runtime, at.sessionId, record.live) !== incarnation || !record.session.itemsLoaded ||
            record.session.partialHistory || record.transcriptIncomplete || this.#recoveredTranscriptBases.has(record.bodyGeneration) ||
            this.#transcripts.hasProtectedChanges(at.runtime, at.sessionId)) return { kind: 'unavailable' }
        const turns = record.session.turns.filter(turn => String(turn.id) === turnId)
        if (turns.length > 1) return { kind: 'unavailable' }
        const turn = turns[0]
        const seen = this.#seenTurnIds.get(record)
        if (!turn && (seen === null || seen?.has(turnId))) return { kind: 'unavailable' }
        return { kind: 'available', ...(turn && turn.status !== 'inProgress' ? { turn: { id: String(turn.id), status: turn.status, error: turn.error ?? null } } : {}) }
      },
      footprint: (runtime, sessionId) => {
        const at = key(runtime, sessionId)
        const record = this.registry.get(at.runtime, at.sessionId)
        if (!record?.live) return null
        // The lease, the turns it holds and what runs: a reattach, another open, a turn or a queued send all change it.
        return `${this.#carryOnLease(at.runtime, at.sessionId, record.live)}:${record.session.turns.length}:${record.running.size}:${this.#queueBusy(record) ? 1 : 0}`
      },
      // A packet and the continue are the host's own words: both go in as desk context, so the transcript never
        // shows them as something the person typed. The packet is already enveloped; the continue is wrapped here.
        // `stillOurs` rides the dispatch as its admission and is read once more at the effect boundary, after the
        // last await: a person who writes while the host is resolving the handle wins there too.
        send: async (runtime, sessionId, text, kind, stillOurs, admitted, seat, accepted, unconfirmed, removed) => {
          const at = key(runtime, sessionId)
          // Into a Flow's Seat, the run's own gate rides the same admission: its budget is read when the send goes
          // (a queued packet's when it drains), and its stop at the boundary itself (§9.4). A Seat's send with no gate
          // to pass — its run stalled or gone while the send was being made — is refused, never let through ungated.
          const gate = (): { readonly admit: () => Promise<void>; readonly assert: () => void } | null => {
            const run = this.#flows.carriedAdmission(runtime, sessionId, seat === true)
            if (!run && seat) throw new Error('This seat no longer belongs to a running run.')
            return run
          }
          gate()
          let dispatchedOn: string | null = null, started = false
          const admission = Object.assign(async () => { await gate()?.admit() }, {
            assertDispatch: () => { if (!stillOurs()) throw new Error('You sent a message first.'); gate()?.assert() },
            // Past the boundary: carry-on's marker goes in now, never for a send the person overtook. With the turns the
            // conversation already had, so carry-on watches the turn this send starts and nothing before it.
            dispatchStarted: () => {
              started = true
              const record = this.registry.get(at.runtime, at.sessionId)
              dispatchedOn = record?.live ? this.#carryOnLease(at.runtime, at.sessionId, record.live) : null
              admitted?.((record?.session.turns ?? []).map((turn) => String(turn.id)))
            },
            ...(unconfirmed ? { dispatchUnconfirmed: () => { unconfirmed(); return Promise.resolve() } } : {}),
            ...(removed ? { queueRemoved: () => { if (!started) removed() } } : {}),
            ...(accepted ? { dispatchAccepted: (turn: string, live: AgentSession) => {
              const current = this.registry.get(at.runtime, at.sessionId)
              if (dispatchedOn && current?.live === live && this.#carryOnLease(at.runtime, at.sessionId, live) === dispatchedOn) accepted(turn, dispatchedOn)
              else unconfirmed?.()
            }, retireUnconfirmed: true } : {}),
          })
          // The continue goes as desk context too, under its own label, so the transcript never draws it as the person's.
          const input = [deskContextContent(kind === 'packet' ? text : wrapContext(CONTINUE_SOURCE, text))]
          // A packet waits its turn behind whatever the conversation is doing: a replacement Seat is still reading
          // its brief. Under the same admission, so the person writing first still wins when it is drained.
          const record = this.registry.get(at.runtime, at.sessionId)
          if (kind === 'packet' && record && (record.running.size > 0 || this.#queueBusy(record))) await queueTurn(this.#context, { ...at, input }, undefined, admission)
          else await sendTurn(this.#context, { ...at, input }, admission)
        },
      create: async (runtime, from, model) => {
        const source = key(from.runtime, from.sessionId)
        // The new conversation starts in the stuck one's folder, worktree included, so its uncommitted work is there.
        const cwd = this.registry.get(source.runtime, source.sessionId)?.session.cwd ?? this.#sessionIndex.get(source.runtime, source.sessionId)?.cwd
        // The lease is taken the moment the creation attaches its handle, never from a later read: by the time the
        // creation returns, another opener may have put a handle of its own there.
        let handle: string | null = null
        const session = await createConversation(this.#context, { runtime: runtimeId(runtime), options: { ...(cwd ? { cwd } : {}), ...(model ? { model } : {}) } },
          undefined, live => {
            // A brand-new conversation has had no open but this creation, which counts none: the runtime may have
            // announced it before the create returned, and an opener that reached it then holds the handle too.
            const opens = this.registry.opens(runtimeId(runtime), live.id)
            handle = opens.opened === 0 && opens.pending === 0 ? this.#carryOnLease(runtimeId(runtime), live.id, live) : null
          })
        const title = this.registry.get(source.runtime, source.sessionId)?.session.title ?? this.#sessionIndex.get(source.runtime, source.sessionId)?.title
        if (title) await this.call('session/setTitle', { runtime: runtimeId(runtime), sessionId: session.id, title }).catch(() => undefined)
        return { sessionId: String(session.id), handle }
      },
      packet: async (from, meta) => {
        const at = key(from.runtime, from.sessionId)
        const transcript = await this.#readTranscript(this.#runtime({ runtime: at.runtime }), at.sessionId, false)
        return carryOnPacket(transcript.turns, { ...meta, title: transcript.title ?? 'Conversation' })
      },
      // A Team or Flow seat: the flow engine answers for its run, opens its replacement, and takes it back.
      seat: {
        of: (runtime, sessionId) => this.#flows.seatCarry(runtime, sessionId),
        refuse: (runtime, sessionId, target) => this.#flows.refuseSeatTarget(runtime, sessionId, target),
        replace: async (from, to) => {
          const opened = await this.#flows.replaceSeat(from.runtime, from.sessionId, to)
          return 'refused' in opened ? opened : { runtime: opened.session.runtime, sessionId: opened.session.sessionId }
        },
        recover: (runtime, sessionId) => { if (!this.#disposed) this.#recoverSeat(runtime as RuntimeId, sessionId) },
      },
      record: (runtime, sessionId, item, turnId) => this.#recordCarryOn(runtime, sessionId, item, turnId),
      publish: (at, incident) => {
        this.#push({ method: 'carryOn/changed', params: { incident, key: at } })
        // A Seat's card opening or being answered moves its Team in or out of waiting on the person (#2317).
        const goals = new Set(this.#evidence.seats.all()
          .filter((seat) => seat.session.runtime === at.runtime && seat.session.sessionId === at.sessionId)
          .map((seat) => seat.board))
        for (const goal of goals) if (goal !== null && this.#goalStore.standing(goal)) void this.#goals.refresh(goal, { install: false }).catch(() => {})
      },
      writeRule: async (scope, agent, choice) => {
        const current = preferences()
        const patch = scope === 'desk'
          ? { [CARRY_ON_PREFERENCE]: { ...carryOnPolicyOf(current), onLimit: choice } }
          : { accountPools: { ...pools(), [agent]: { ...pools()[agent], whenOut: whenOutForChoice(choice) } } }
        await this.call('app/state/set', { patch })
      },
    })
  }

  readonly #switching = new Map<string, { request: HostParams<'session/switchAgent'>; result: Promise<HostResult<'session/switchAgent'>> }>()
  readonly #segmentChanges = new Map<string, number>()

  #assertSegmentWritable(at: HostParams<'session/conversation'>): void {
    if (this.#switching.has(String(sessionKey(at.runtime, at.sessionId)))) throw new Error('Wait for the agent switch to finish.')
    this.#sessionIndex.conversations.assertActive(at)
  }

  async #switchAgent(request: HostParams<'session/switchAgent'>): Promise<HostResult<'session/switchAgent'>> {
    const key = String(sessionKey(request.runtime, request.sessionId))
    const running = this.#switching.get(key)
    if (running) {
      if (running.request.attemptId === request.attemptId && running.request.targetRuntime === request.targetRuntime) return running.result
      throw new Error('Another agent switch is already in progress for this chat.')
    }
    const segments = this.#sessionIndex.conversations
    const prior = segments.prior(request)
    if (prior) return prior
    segments.assertActive(request)
    if (request.runtime === request.targetRuntime) throw new Error('Choose a different agent.')
    const result = Promise.resolve().then(() => this.#openConversationSegment(request))
    this.#switching.set(key, { request, result })
    try { return await result } finally { this.#switching.delete(key) }
  }

  async #openConversationSegment(request: HostParams<'session/switchAgent'>): Promise<HostResult<'session/switchAgent'>> {
    const { runtime, sessionId, targetRuntime } = request
    const key = String(sessionKey(runtime, sessionId))
    const from = this.#runtime(request), to = this.#runtime({ runtime: targetRuntime })
    const source = this.registry.get(runtime, sessionId), live = source?.live
    if (!source || !live || !source.session.itemsLoaded || source.transcriptIncomplete || source.session.historyPending)
      throw new Error('Open this conversation and wait for its history to load before switching agents.')
    const cwd = live.settings().cwd
    const lastTurn = source.session.turns.at(-1)?.id
    const turnCount = source.session.turns.length
    // The folders beyond its own that the host itself gives a conversation here. Read once, before the first check, which
    // then sees the conversation as it is: whatever is added after this is not among them.
    const projectRoots = await this.#projectRoots(live.settings().workspaceRoots, cwd)
    const check = () => {
      if (this.#disposed || !this.ownsRuntime(from) || !this.ownsRuntime(to) || source !== this.registry.get(runtime, sessionId) || live !== source.live ||
          !samePath(live.settings().cwd, cwd) || source.session.turns.length !== turnCount || source.session.turns.at(-1)?.id !== lastTurn) throw new Error('The conversation changed while switching. Open it again.')
      if (this.#segmentChanges.has(key) || this.#dispatching.has(key) || this.#draining.has(key) || this.#queueBusy(source) ||
          (source.session.status.type !== 'idle' && source.session.status.type !== 'error') || (source.session.status.type === 'idle' && source.session.status.subagentsRunning) ||
          // An error event can land mid-turn while the process keeps going; `error` rests only once the last turn has ended.
          (source.session.status.type === 'error' && source.session.turns.at(-1)?.status === 'inProgress') || source.running.size || source.approvals.size ||
          source.queue.messages.length || source.tasks.some(task => task.state === 'running') || this.registry.opens(runtime, sessionId).pending)
        throw new Error('Wait for the conversation to become idle and finish any queued work before switching agents.')
      // A switch opens a new conversation under another agent, which keeps none of the limits this one is held to. Refused while any
      // are stored for it or above it, or while they cannot be read to the top, and the person is told where they are set.
      const limits = resolveGrant(this.#grantPort, { runtime: String(runtime), sessionId: String(sessionId) })
      if (limits.kind === 'pending' || limits.kind === 'grant' && limits.stored)
        throw new Error('Switching keeps no access limits yet. Clear the limits in Access, or start a new conversation.')
      if (!this.#sessionIndex.isOwn(runtime, sessionId) ||
          source.session.archived || source.session.deskCopy || this.#indexTeamOf(runtime, sessionId) || this.#evidence.seats.latestOf(runtime, sessionId) ||
          source.session.settings?.agent || source.session.settings?.ceiling || source.session.goal && source.session.goal.status !== 'complete' ||
          requestedRoots(live.settings().workspaceRoots, live.settings().cwd, projectRoots).length || this.#sessionIndex.conversations.restricted(request))
        throw new Error('Agent switching is available in an ordinary, unarchived chat with its own folder permissions.')
      if (this.#leadOwnsWorker?.(runtime, sessionId, false) || this.#leadChatProject && this.#leadChatControl?.current(this.#leadChatProject.path).chats.some(chat => chat.id === `${runtime}:${sessionId}` && chat.holder === 'lead'))
        throw new Error('The Lead currently manages this conversation.')
      if (this.#carryOnDeciding.has(carryOnKey(runtime, sessionId)) || this.#carryOn.live(runtime, sessionId))
        throw new Error('Resolve this conversation’s pending continuation before switching agents.')
    }
    check()
    await this.#carryOn.loaded()
    await this.#transcripts.flushSession(runtime, sessionId)
    if (this.#transcripts.hasProtectedChanges(runtime, sessionId)) throw new Error('Wait for the desk to finish saving this conversation before switching.')
    if (await this.#leadChats?.recovers(`${runtime}:${sessionId}`)) throw new Error('The Lead currently manages this conversation.')
    const folder = await this.#terminalFolder(runtime, sessionId, cwd)
    await readWorkspaceFolder(cwd, folder)
    if (pathWithin(canonicalPath(join(this.#state.directory, 'worktrees')), folder.path) || this.#sessionIndex.storageWorktrees().some(tree => pathWithin(tree.path, folder.path)))
      throw new Error('This chat uses a managed worktree. Keep it with the agent that owns the checkout.')
    await this.#ensureStarted(to)
    check()
    if (!to.info.capabilities.resume) throw new Error('This agent cannot reopen a chat after restarting. Choose an agent that can resume conversations.')
    const sameAgent = (this.#infoOf(from).slot?.agent ?? runtime) === (this.#infoOf(to).slot?.agent ?? targetRuntime)
    const [sourceDefaults, targetDefaults] = await Promise.all([
      sameAgent ? Promise.resolve([]) : from.defaultSessionOptions?.(cwd, {}, { fresh: true }) ?? Promise.resolve([]),
      to.defaultSessionOptions?.(cwd, {}, { fresh: true }) ?? Promise.resolve([]),
    ])
    const picks = switchPermissions(live.options(), sourceDefaults, targetDefaults, sameAgent)
    check()
    const store = this.#sessionIndex.conversations
    store.reconcile(request, source.session.turns)
    const packet = store.pending(request) ?? buildCarryOnPacket(source.session.turns, {
      fromName: from.info.presentation.name, title: source.session.title ?? 'Conversation', at: Date.now(), manualSwitch: true,
    })
    const known = this.#sessionIndex.knownIds(targetRuntime)
    for (const one of this.registry.all()) if (one.runtime === targetRuntime) known.add(one.session.id)
    try {
      const created = await createConversation(this.#context, { runtime: targetRuntime, expectedFolder: folder, options: { cwd: folder.path, options: picks } },
        () => { check(); store.reserve(request) }, live => store.allocated(request, live.id))
      check()
      const target = this.registry.get(targetRuntime, created.id)
      if (!target?.live || known.has(created.id) || target.session.turns.some(turn => !isNoticeTurn(turn)) || this.#queueBusy(target) || target.running.size || target.approvals.size ||
          target.queue.messages.length || this.#dispatching.has(recordKey(target))) throw new Error('The new agent did not return an unused idle chat.')
      await readWorkspaceFolder(target.live.settings().cwd, folder)
      // What the host itself gave the new agent: its extra folders may be only these, and are judged below as they are then.
      const targetProject = await this.#projectRoots(target.live.settings().workspaceRoots, target.live.settings().cwd)
      check()
      if (!target.live || target.session.turns.some(turn => !isNoticeTurn(turn)) || this.#queueBusy(target) || this.#dispatching.has(recordKey(target)))
        throw new Error('The new conversation changed before the switch finished.')
      if (requestedRoots(target.live.settings().workspaceRoots, target.live.settings().cwd, targetProject).length)
        throw new Error('The new agent opened extra workspace folders. The original chat remains active.')
      verifySwitchPermissions(target.live.options(), switchPermissions(live.options(), sourceDefaults, targetDefaults, sameAgent))
      // Its first message is judged against these folders and no others: they were shown to be the project's here.
      const roots = extraRoots(target.live.settings().workspaceRoots, target.live.settings().cwd)
      return store.link(request, created.id, packet, { folder, permissions: picks, ...(roots.length ? { roots } : {}) })
    } catch (error) { throw store.failure(request, error) }
  }

  #buildContext(): HostContext {
    return {
      options: this.options,
      computerStop: (runtime, id) => this.options.computer?.engine.stop(JSON.stringify([String(runtime), String(id)])),
      ...(this.options.computer ? { computer: this.options.computer } : {}),
      ...(this.options.phoneScreen ? { screen: this.options.phoneScreen } : {}),
      ...(this.options.simulator ? { simulator: this.options.simulator } : {}),
      hostClock: () => ({ hostNowMs: Date.now(), clockEpoch: this.#clockEpoch }),
      gitGateway: this.#gitGateway,
      registry: this.registry,
      state: this.#state,
      logger: this.#logger,
      credentials: this.#credentials,
      harnessDeskAccount: this.#harnessDeskAccount,
      audit: this.#audit,
      mcpStarts: this.#mcpStarts,
      transcripts: this.#transcripts,
      archive: this.#archive,
      conversations: {
        read: at => this.#sessionIndex.conversations.read(at),
        handoffText: at => this.#sessionIndex.conversations.handoffText(at),
        project: session => this.#conversationProjection(session),
        switchAgent: params => this.#switchAgent(params),
        recover: params => {
          const key = String(sessionKey(params.runtime, params.sessionId))
          const record = this.registry.get(params.runtime, params.sessionId)
          if (this.#switching.has(key) || this.#dispatching.has(key) || this.#sendingNow.has(key) || record &&
              (this.#queueBusy(record) || record.running.size || record.approvals.size || record.queue.messages.length))
            throw new Error('Wait for the conversation to become idle before resolving the switch.')
          return this.#sessionIndex.conversations.recover(params)
        },
        assertOptionChange: (params, options) => {
          const option = options.find(one => one.id === params.optionId)
          if (this.#sessionIndex.conversations.scope(params) && option &&
              (option.category === '_profile' || isSwitchPermission(option)))
            throw new Error('Send the first message after switching before changing permissions, mode, or profile. The handoff still uses the settings you confirmed.')
          // What the limits hold, on the handle the conversation has now, is theirs to hold: that is what holding is.
          const runtime = this.#runtime(params).info.id
          const held = this.#heldOn(String(runtime), String(params.sessionId)) ? this.#grantHeldOptions.get(String(sessionKey(runtime, params.sessionId))) : undefined
          if (held?.has(params.optionId)) throw new Error(this.#keepsItsLimits(runtime, params.sessionId) ? SEAT_LIMITS_HOLD_SETTING : LIMITS_HOLD_SETTING)
          if (params.optionId === HOST_APPROVALS_OPTION_ID && params.value === 'allow' && this.#storedNarrowed(runtime, params.sessionId)) throw new Error(HOST_APPROVALS_LIMITS_REFUSAL)
          const seatRefusal = seatApprovalsRefusal(params.optionId, params.value,
            this.#evidence.seats.latestOf(runtime, String(params.sessionId))?.standing)
          if (seatRefusal) throw new Error(seatRefusal)
        },
        rememberOptionChange: params => {
          const runtime = this.#runtime(params).info.id
          if (params.optionId === HOST_APPROVALS_OPTION_ID) this.#rememberApprovals(runtime, params.sessionId)
          // A permission that is changed may be one the hold read the limits back with: where the conversation stores limits and has
          // been held, they are held again on its handle, and every window is told how they are held now.
          const changed = this.registry.get(runtime, params.sessionId)?.live?.options().find(one => one.id === params.optionId)
          if (changed && isSwitchPermission(changed) && this.#heldOn(String(runtime), String(params.sessionId)) !== undefined) {
            void this.#reholdAfterChange(runtime, params.sessionId).catch((error: unknown) =>
              this.#logger.warn('the limits of a conversation could not be held again after a permission changed', { runtime: String(runtime), session: String(params.sessionId), error: describeError(error) }))
          }
        },
      },
      sessionIndex: {
        list: (params) => {
          const page = this.#listSessionIndex(params)
          if (params.archived === 'only') {
            for (const runtime of this.#runtimes.values()) {
              const last = this.#archiveViewRefresh.get(runtime.info.id) ?? 0
              if (Date.now() - last < 60_000) continue
              this.#archiveViewRefresh.set(runtime.info.id, Date.now())
              void this.#reconcileIndexArchive(runtime)
            }
          }
          this.#measureSessionFolders(page.data, true)
          return page
        },
        opened: (runtime, id) => this.#sessionIndex.opened(runtime, id),
        pins: () => this.#sessionIndex.pins(),
        setPinned: (runtime, id, pinned) => this.#sessionIndex.setPinned(runtime, id, pinned),
        record: (session) => this.#recordSessionIndex(session, true),
        refreshMissingFolder: async (cwd, runtime, id) => {
          const binding = this.#sessionIndex.folder(runtime, id)?.binding
          await Promise.all([this.#sessionIndexRepos.refreshMissing(cwd),
            ...(binding ? [this.#sessionIndexRepos.refreshMissing(binding.path, binding)] : [])])
          if (!binding) return undefined
          // A live handle can outlast its directory, including a cached positive index row.
          const observed = await measureWorkspaceFolder(binding.path)
          const gone = observed.settled === 'value' ? !sameWorkspaceFolder(observed.value, binding)
            : observed.settled === 'error' && isMissingWorkspaceFileError(observed.error) ? true : undefined
          if (gone !== undefined && this.#sessionIndex.get(runtime, id)?.folderGone !== gone) this.#sessionIndexRepos.read(binding.path, true)
          return gone
        },
        reopen: (session) => {
          if (!this.#sessionIndex.admitReopened(session.runtime, session.id)) return
          const restored = this.registry.restoreRemoved(session.runtime, session.id)
          this.#recordSessionIndex(session, true)
          const authority = restored ?? this.registry.get(session.runtime, session.id) ?? this.registry.upsert(session, null)
          if (!this.#durableTranscriptBases.has(authority) && !authority.session.partialHistory &&
              !this.#transcripts.hasProtectedChanges(session.runtime, session.id)) {
            // A successful explicit reopen after removal may have no retained
            // body. Only this admission owns that verified-missing transition.
            const base = this.#transcripts.observeBase(authority.session, true)
            if (base) {
              this.#durableTranscriptBases.set(authority, base)
              this.#transcripts.bindBase(authority.session, authority.bodyGeneration, base)
            }
          }
          if (!this.#recoveredTranscriptBases.has(authority.bodyGeneration)) this.#transcripts.record(session, { now: true, generation: authority.bodyGeneration, revision: authority.bodyRevision, authorityEpoch: authority.bodyAuthorityEpoch })
          this.#scheduleRemovalSweep()
          if (restored) this.#pushQueue(restored)
        },
        setTitle: (runtime, id, title) => {
          this.#flushSessionIndex(runtime, id)
          this.#sessionIndex.setTitle(runtime, id, title)
        },
        setArchived: (runtime, id, archived) => {
          this.#flushSessionIndex(runtime, id)
          this.#indexArchiveChanges.set(String(sessionKey(runtime, id)), (this.#indexArchiveChanges.get(String(sessionKey(runtime, id))) ?? 0) + 1)
          this.#sessionIndex.setArchived(runtime, id, archived)
        },
        setRemoved: (runtime, id, removed) => {
          this.#flushSessionIndex(runtime, id)
          const undoUntil = removed ? this.#sessionIndex.remove(runtime, id) : (this.#sessionIndex.undoRemove(runtime, id), null)
          if (undoUntil !== null) this.registry.holdRemoved(runtime, id, undoUntil)
          else {
            const restored = this.registry.restoreRemoved(runtime, id)
            if (restored) this.#pushQueue(restored)
          }
          this.#scheduleRemovalSweep()
          return { undoUntil }
        },
        deleted: (runtime, id) => {
          this.#cancelSessionIndex(runtime, id)
          // Read before the delete takes the edges they are found by. A helper is held to what it was left, which is not what it was
          // held to as a helper (its source was its parent), so every window that shows one is told, whether or not a row was written.
          const helpers = this.#sessionIndex.conversations.helpersOf(runtime, id)
          // Audited as a carry onto a copy is, once for each helper a row was written for: what it was left is not a thing a person set.
          for (const at of this.#sessionIndex.deleted(runtime, id, this.#leftToHelpers(runtime, id))) this.#auditCarried(at)
          for (const at of helpers) this.#pushGrantedSettings(at.runtime, at.sessionId)
        },
        remove: (runtime, id) => {
          this.#cancelSessionIndex(runtime, id)
          this.#sessionIndex.remove(runtime, id)
        },
      },
      history: {
        import: runtime => this.#historyImport.import(runtime),
        cancel: runtime => this.#historyImport.cancel(runtime),
        status: runtime => this.#historyImport.status(runtime),
        list: async params => {
          if (params.repoRoot !== undefined) {
            // A cold folder cannot match repo_root yet. Resolve the candidate
            // folders through the bounded pass before applying that filter.
            const folders = new Set<string>()
            let cursor: string | undefined
            do {
              const candidates = this.#sessionIndex.history({ ...params, repoRoot: undefined, cursor, pageSize: 500 })
              collectIndexFolderKeys(candidates.data, folders)
              cursor = candidates.nextCursor ?? undefined
            } while (cursor)
            for (const cwd of folders) this.#sessionIndexRepos.read(cwd, true)
            await this.#sessionIndexRepos.flush()
          }
          const page = this.#sessionIndex.history(params)
          this.#measureSessionFolders(page.data, true)
          return { ...page, data: page.data.map(row => ({ ...row, ...this.#indexStatus(row) })) }
        },
        removeImported: async runtime => {
          this.#historyImport.cancel(runtime)
          await this.#transcripts.flush()
          const removed = this.#sessionIndex.removeImported(runtime)
          this.#transcripts.forgetMemory(removed)
          for (const row of removed) this.#cancelSessionIndex(row.runtime, row.id)
          return { removed: removed.length }
        },
        clearCached: async () => {
          await this.#transcripts.flush()
          return this.#evictCached(0)
        },
      },
      names: this.#names,
      lastPicks: this.#lastPicks,
      terminals: this.#terminals,
      worktrees: this.#worktrees,
      sessionWorktrees: this.#sessionWorktrees,
      reviewBase: this.#reviewBase,
      storage: this.#storage,
      team: this.#team,
      flows: this.#flows,
      flowPreviews: this.#flowPreviews,
      // These closures deliberately repeat the service's availability guard.
      features: this.#features,
      phone: {
        state: () => this.#phoneLink?.state() ?? phoneLinkOff,
        pairing: () => this.#requirePhoneLink().pairing(),
        allow: (id, tiers) => this.#requirePhoneLink().allow(id, tiers),
        deny: id => this.#requirePhoneLink().deny(id),
        revoke: device => this.#requirePhoneLink().revoke(device),
        setTiers: (device, tiers) => this.#requirePhoneLink().setTiers(device, tiers),
        alerts: (device, report) => this.#requirePhoneLink().alerts(device, report),
      },
      phoneWorkspace: this.#phoneWorkspaceView(),
      phoneWork: this.#phoneWorkView(),
      leadWakesRead: async () => (await this.#leadWindow()).readWakes(),
      leadChatControl: {
        reset: () => this.#resetChatControl(),
        list: () => this.#chatControlList(),
        takeOver: id => this.#setChatHolder(id, 'person'),
        handBack: id => this.#setChatHolder(id, 'lead'),
      },
      leadChats: { list: params => this.leadChats.list(params), read: params => this.leadChats.read(params),
        start: params => this.leadChats.start(params), send: params => this.leadChats.send(params), stop: params => this.leadChats.stop(params) },
      leadAutonomy: { view: () => this.leadAutonomy.view(), set: set => this.leadAutonomy.set(set), rules: () => this.leadAutonomy.rules(),
        updateRules: update => this.leadAutonomy.updateRules(update), setDeadline: set => this.leadAutonomy.setDeadline(set),
        proposeMode: params => this.leadAutonomy.proposeMode(params), proposeRules: params => this.leadAutonomy.proposeRules(params), decide: params => this.leadAutonomy.decide(params) },
      leadPresence: { read: (device, options) => this.leadPresence.read(device, options), dismiss: (device, digest) => this.leadPresence.dismiss(device, digest),
        brief: () => this.leadPresence.brief(), updateBrief: update => this.leadPresence.updateBrief(update) },
      // A read of the board is current: a stop that landed a moment ago is on it, named, before the debounced refresh
      // would have run, so the wake that stop causes never reads the chat as still working (#2145).
      // The board carries the Lead's open question, by the desk's ask states, so a wake reads it as a person's turn does (#2173).
      leadWork: { board: async state => { const work = this.leadWork; await work.current().catch(() => {}); return this.#withLeadAsk(await work.board(state)) }, read: params => this.leadWork.read(params),
        note: async params => { const card = await this.leadWork.note(params); void this.leadWork.refresh(); return card },
        close: params => this.leadWork.close(params), setReminder: params => this.leadWork.setReminder(params),
        cancelReminder: params => this.leadWork.cancelReminder(params), clearReminder: params => this.leadWork.clearReminder(params) },
      personStopping: chat => { try { return this.#leadWork?.stopping(chat, 'person') ?? (() => {}) } catch { return () => {} } },
      carryOn: { list: () => this.#carryOn.list(), decide: decision => this.#carryOn.decide(decision),
        historyChanged: (runtime, sessionId) => this.#carryOn.historyChanged(runtime, sessionId) },
      // Cache only: an allowance question never starts a meter/API refresh or ledger scan.
      // The accounts the Dashboard lists, from the same cache: an allowance question never starts a refresh.
      leadUsageSummary: () => this.#phoneWorkspaceView().usageSummary(this.#trackedUsage(this.#cachedUsage())),
      // The waiting count rides the summary from the Inbox the bell and the phone show, the open question included, so
      // a count the Lead says matches the rows it lists (#2182).
      leadDeskSummary: params => this.#leadDeskSummary(params),
      leadThreadRead: async () => (await this.#leadWindow()).readThread(),
      // One inbox for the bell and the phone: the Lead's window, the desk's needs-you work, and the kept notices.
      leadInbox: () => this.#leadInboxRead(),
      leadThreadSend: async (params) => {
        // A text that answers the question just asked is checked against its expiry first, and its receipt names this device.
        const answered = await this.leadPresence.beforeSend(params.device, params.text, params.ask)
        try {
          const receipt = await (await this.#leadWindow()).send(params)
          if (answered) await answered(true, receipt.messageId).catch(() => {})
          return receipt
        } catch (error) {
          if (answered) await answered(false).catch(() => {})
          throw error
        }
      },
      leadApprovalRevoke: async params => (await this.#leadWindow()).revokeApproval(params),
      leadActionPerform: async params => (await this.#leadWindow()).perform(params),
      leadCardDecide: async (params) => (await this.#leadWindow()).decide(params),
      leadSettingsRead: async () => (await this.#leadWindow()).readSettings(),
      leadSettingsUpdate: async (params) => (await this.#leadWindow()).updateSettings(params),
      leadStop: async (params) => (await this.#leadWindow()).stop(params),
      leadResume: async (params) => (await this.#leadWindow()).resume(params),
      leadSteer: async (params) => (await this.#leadWindow()).steer(params),
      leadBudgetRaise: async params => (await this.#leadWindow()).raiseBudget(params),
      leadSpendLimitSet: async params => (await this.#leadWindow()).setSpendLimit(params),
      leadRepeatControl: async params => {
        await this.#leadWindow()
        if (params.action === 'run-now') { await this.#leadRepeats!.runNow(params.taskId); return this.#leadPlanner().readSchedule() }
        return this.#leadRepeats ? this.#leadRepeats.control(params.taskId, params.action) : this.#leadPlanner().control(params.taskId, params.action)
      },
      leadScheduleRead: async () => this.#leadPlanner().readSchedule(),
      leadScheduleUpdate: async params => this.#leadRepeats ? this.#leadRepeats.write(params.schedule) : this.#leadPlanner().writeSchedule(params.schedule),
      // The earlier read and update keep working, over the new store.
      leadMemoryRead: async () => (await this.#leadMemory()).legacy(),
      leadMemoryUpdate: async params => (await this.#leadMemory()).replaceLegacy(params.memory, this.#leadJournal?.state.seq ?? 0),
      leadMemoryView: async () => this.#leadMemoryShown((await this.#leadMemory()).view()),
      leadMemoryChange: async params => {
        // Keep says what it kept in the thread, in the words and kind it was kept with (#2176), and No says what was
        // not kept: an answered card is part of the record either way, where the card sat. The store names the entry
        // this Keep made, so two Keeps at once never both name the same one.
        let kept = undefined as { readonly kind: keyof typeof LEAD_MEMORY_KIND_LABELS; readonly text: string } | undefined
        const memory = await this.#leadMemory()
        // The proposal as it stood when answered: where its card sits in the thread, and the words a No declined.
        const proposed = params.action === 'keep' || params.action === 'dismiss' ? memory.view().inbox.find(candidate => candidate.id === params.id) : undefined
        const view = await memory.change(params, this.#leadJournal?.state.seq ?? 0, entry => { kept = entry })
        if (kept) await this.#leadReceipt(`Kept · ${LEAD_MEMORY_KIND_LABELS[kept.kind]}: ${kept.text}`, proposed?.afterSeq, proposed?.id)
        else if (params.action === 'dismiss' && proposed && !view.inbox.some(candidate => candidate.id === proposed.id))
          await this.#leadReceipt(`Not kept · ${LEAD_MEMORY_KIND_LABELS[proposed.kind]}: ${proposed.text}`, proposed.afterSeq, proposed.id)
        return this.#leadMemoryShown(view)
      },
      leadMemoryPropose: async params => (await this.#leadMemory()).propose(params, this.#leadJournal?.state.seq ?? 0, this.#leadPersonSeq()),
      leadMemorySearch: async params => this.#leadMemorySearch(params.query, params.limit),
      leadContextRead: async () => (await this.#leadWindow()).readContext(),
      leadContextUse: async () => leadContextUse(await (await this.#leadWindow()).readContext(), Date.now()),
      leadContextCompact: async () => (await this.#leadWindow()).compactContext(),
      leadStarts: this.#leadBudgets,
      flowUpdates: this.#flowUpdates,
      authoring: this.#authoring,
      frontDoor: {
        preview: (input) => previewStart({
          confine: (root) => this.#confineRoom(root),
          context: this.#frontDoorContext,
          previews: this.#flowPreviews,
          goal: (id) => this.#goals.view(id),
          canDispatch: (id) => this.#goals.canDispatch(id),
          reserved: (id) => {
            try {
              return this.#goalStore.read(id).flowReservation !== undefined
            } catch {
              return true
            }
          },
        }, input),
      },
      goals: this.#goals,
      lanes: this.#lanes,
      laneSettings: {
        read: () => this.#lanePreferences(),
        set: async (value) => {
          const checked = lanePreferences(value)
          await this.#state.setPreferences({ lanes: checked })
          return checked
        },
      },
      laneEnvironment: {
        forCheckout: (cwd) => environmentForCheckout(cwd, this.#lanes.list()),
        forSession: async (runtime, sessionId) => {
          const owner = this.#runtime({ runtime })
          const environment = environmentForSession(
            String(owner.info.id),
            sessionId,
            this.#lanes.list(),
            this.#evidence.seats.all(),
          )
          return laneEnvironmentFor(owner, environment)
        },
      },
      agents: this.#agents,
      seating: this.#machineSeating,
      evidence: this.#evidence,
      attachments: {
        prepare: (subject) => this.#attachments.prepare(subject),
        preflight: (subject) => this.#attachments.preflight(subject),
        record: (seat, prepared, receipt) => this.#attachments.record(seat, prepared, receipt),
        trust: {
          preview: (subject, entries, options) => this.#attachmentTrust.preview(subject, entries, options),
          approve: (token) => this.#attachmentTrust.approve(token),
        },
        seatRecord: (seat) => this.#attachments.read(seat),
        declarations: (entry, root) => this.#attachmentDeclarations(entry, root),
        carriesFilter: async (runtime, id) => {
          const seat = this.#evidence.seats.latestKeptOf(runtime, id)
          return seat !== null && (await this.#carriesFilter(seat, 'reopen'))
        },
        forkRefusal: (runtime, id) => this.#forkRefusal(runtime, id),
      },
      findings: {
        list: (input) => this.#findings.list(input),
        read: (input) => this.#findings.read(input),
        carry: (input) => this.#findings.carry(input),
        setPublication: async (goal, revision, enabled) => goalViewForWire(await this.#goals.update(goal, revision, { findingPublication: enabled })),
        run: (input) => this.#findings.runView(input.run),
        decide: (input) => this.#findings.decideRun(input),
        publications: (input) => this.#findings.publications(input),
        publish: (input) => this.#findings.publish(input),
      },
      provenance: {
        read: (root, shas) => this.#provenance.read(root, shas),
        status: (root) => this.#provenance.status(root),
        setCapture: (root, enabled) => this.#provenance.setCapture(root, enabled),
        retry: (root) => this.#provenance.retry(root),
        seat: (root, id) => this.#provenance.seat(root, id),
      },
      editor: this.#editor,
      gateways: this.#gateways,
      catalogs: this.#catalogs,
      usage: () => this.#usageService,
      ledger: () => this.#ledgerService,
      plans: {
        read: (params) => this.#readPlan(params),
        set: (input) => this.#planStore.set(input),
        entryFor: (runtime, account) => this.#planStore.entryFor(runtime, account),
      },
      insight: this.#insight,
      intake: this.#intake,
      libraryUpdates: () => this.#libraryUpdates ??= new LibraryUpdates(
        join(this.#state.directory, 'library'),
        this.#librarySources ??= new LibrarySources(join(this.#state.directory, 'library'), this.options.librarySources),
        this.options.libraryHome,
      ),
      librarySources: () => this.#librarySources ??= new LibrarySources(join(this.#state.directory, 'library'), this.options.librarySources),
      libraryUsage: () => {
        // Lazy: the reader is only built when the page first asks, and the
        // first read pays for the transcripts it walks. Every read after is
        // the cache plus whatever changed.
        this.#libraryUsage ??= new LibraryUsageReader(
          join(this.#state.directory, 'transcripts'),
          join(this.#state.directory, 'cache', 'library-usage.json'),
          { log: (message, details) => this.#logger.warn(message, details) },
        )
        return this.#libraryUsage
      },
      mcpConnectionTests: () => this.#mcpConnectionTests ??= new McpConnectionTests(this.options.libraryHome !== undefined ? { home: this.options.libraryHome } : {}),
      extensions: () => this.#requireExtensions(),
      push: (notification) => this.#push(notification),
      runtimes: {
        resolve: (params) => this.#runtime(params),
        get: (id) => this.#runtimes.get(id),
        all: () => [...this.#runtimes.values()],
        ids: () => new Set(this.#runtimes.keys()),
        infoOf: (runtime) => this.#infoOf(runtime),
        installOwner: (runtime) => this.ownsRuntime(runtime) ? this.#runtimeSources.get(String(runtime.info.id)) : undefined,
        metered: () => this.#meteredRuntimes(),
        extensionsOf: (params) => this.#extensionsOf(params),
        files: (runtime) => this.#files(runtime),
        inventory: () => this.#inventoryAgents(),
        register: (runtime) => this.register(runtime),
        unregister: (id) => this.unregister(id),
        resources: async () => {
          const table = await readProcessTable().catch(() => null)
          const observedAt = Date.now()
          return [...this.#runtimes.values()].map((runtime) => {
            const roots = runtime.resourceProcessIds?.()
            const cost = table !== null && roots !== undefined ? resourcesFromProcessTable(table, roots) : null
            const canRecycle = Boolean(runtime.stopForIdle) && runtime.canStopForIdle?.() !== false && runtime.health().state === 'ready' && this.#runtimeIsIdle(runtime.info.id) && !this.#stoppingRuntimes.has(String(runtime.info.id))
            return { runtime: runtime.info.id, observedAt, processes: cost?.processes ?? null, residentBytes: cost?.residentBytes ?? null,
              canRecycle, reason: canRecycle ? null : !runtime.stopForIdle ? 'This runtime cannot recycle while idle.' : runtime.health().state !== 'ready' ? 'This runtime is not running.' : 'Close its conversations and let its work finish before recycling.' }
          })
        },
        recycle: async runtime => {
          // A click during the default's background launch stops that launch's
          // process once it is up; it never starts an idle runtime to stop it.
          await this.#startingRuntimes.get(String(runtime.info.id))?.catch(() => {})
          return this.#recycleRuntime(runtime)
        },
        warm: (runtime) => this.#warmRuntime(runtime),
        ensureStarted: (runtime) => this.#ensureStarted(runtime),
        prepareIntent: async runtime => {
          if (this.#coldRuntimes.has(String(runtime.info.id)) || this.#startingRuntimes.has(String(runtime.info.id)) || this.#directRuntimeStarts.has(String(runtime.info.id))) await this.#startOne(runtime)
        },
        start: (runtime) => this.#startOne(runtime),
        bindUsage: (runtime, binding) => this.bindUsage(runtime, binding),
      },
      loadouts: {
        observe: (runtime, session, cwd) => this.#observeLoadout(runtime, session, cwd),
        read: async (session, selected) => {
          const id = makeSessionId(session)
          const candidates = new Set(await this.#loadoutStore.runtimes(id))
          for (const runtime of this.#runtimes.values()) {
            if (this.registry.get(runtime.info.id, id) || this.#sessionIndex.get(runtime.info.id, id)) candidates.add(runtime.info.id)
          }
          const matches = selected ? [...candidates].filter(id => id === selected) : [...candidates]
          if (matches.length === 0) throw Object.assign(new Error(`No conversation ${JSON.stringify(session)} is recorded.`), { wireCode: 'notFound' })
          if (matches.length > 1) throw Object.assign(new Error(`Conversation ${JSON.stringify(session)} is held by ${matches.sort().join(' and ')}; choose --runtime.`), { wireCode: 'ambiguous' })
          const runtime = matches[0]!
          const epochs = await this.#loadoutStore.history(runtime, id)
          return { session: id, runtime, seat: epochs.at(-1)?.seat ?? this.#evidence.seats.latestKeptOf(runtime, id)?.id ?? null, epochs }
        },
        forget: (runtime, session) => this.#loadouts.forget(runtime, session),
      },
      sessions: {
        archive: params => this.call('session/archive', params),
        delete: params => this.call('session/delete', params),
        terminalFolder: (runtime, id, cwd, expected) => this.#terminalFolder(runtime, id, cwd, expected),
        coordinatedResume: (runtime, id, options, complete) => this.#coordinatedReopen(runtime, id, options, complete),
        assertDispatchable: (params) => this.#assertDispatchable(params),
        dispatch: (params, work) => this.#dispatch(params, work),
        live: (params) => this.#live(params),
        record: (params) => this.#record(params),
        prepareReopenTranscript: (runtime, id) => this.#prepareReopenTranscript(runtime, id),
        prepareEviction: (params) => this.#prepareEviction(params),
        cacheSnapshot: (params) => this.#cacheSnapshot(params),
        conflictOwners: (runtime, id) => [...this.#conflictingTranscripts].flatMap(([key, conflict]) =>
          conflict.runtime === runtime && conflict.id === id ? [key] : []),
        discardConflictOwners: (owners) => { for (const key of owners) this.#conflictingTranscripts.delete(key) },
        noteReconciled: (record, read) => {
          if (record.transcriptIncomplete || record.session.partialHistory || this.#recoveredTranscriptBases.has(record.bodyGeneration)) return
          const observed = this.#transcripts.readBase(read)
          const base = observed && this.#transcripts.matchesBase(read, observed)
            ? observed : this.#transcripts.observeBase(record.session, false)
          if (base) {
            this.#durableTranscriptBases.set(record, base)
            this.#transcripts.bindBase(record.session, record.bodyGeneration, base)
            this.#importedTranscriptBases.delete(record)
          }
        },
        read: (runtime, id) => this.#read(runtime, id),
        releaseBody: async (params) => {
          const record = this.registry.get(params.runtime, makeSessionId(params.sessionId))
          if (record) await this.#releaseSessionBody(record, true)
        },
        attach: (runtime, id, live) => this.#attach(runtime, id, live),
        noteProjectRoots: (request, project) => { this.#derivedRoots.set(request, project) },
        withRepos: (page) => this.#withRepos(page),
        routeToHolders: (runtime, page) => this.#routeToHolders(runtime, page),
        applyArchive: (runtime, page, filter) => {
          if (runtime.info.capabilities.archiveHistory && filter === 'only') void this.#reconcileIndexArchive(runtime)
          return this.#applyArchive(runtime, page, filter)
        },
        busyElsewhere: (runtime, id, error) => this.#busyElsewhere(runtime, id, error),
        cannotReopen: (runtime, error) => this.#cannotReopen(runtime, error),
        releaseQuiet: async (params) => {
          const record = this.registry.get(params.runtime, makeSessionId(params.sessionId))
          if (record) await this.#releaseQuiet(record)
        },
        closePane: async (params) => {
          const record = this.registry.get(params.runtime, params.sessionId)
          if (record) await this.#closePane(record)
        },
      },
      seats: {
        open: (seat, where) => this.#openSeat(seat, where),
        order: (runtime, sessionId, text) => this.#orderSeat(runtime, sessionId, text, 'agentBrief'),
        hold: (runtime, sessionId, level) => this.#holdSeat(runtime, sessionId, level),
        holdLimits: (runtime, sessionId, grant) => this.#holdSeatLimits(runtime, sessionId, grant),
        limitsUnsettled: (runtime, sessionId) => this.#limitsUnsettled(runtime, sessionId),
        retire: (runtime, sessionId) => this.#retireSeat(runtime, sessionId),
        discard: (runtime, sessionId) => this.#discardSeat(runtime as RuntimeId, makeSessionId(sessionId)),
        recordAgent: (runtime, sessionId, seated) => {
          // Kept: the seating's hold ends, and the conversation is the Agent's (`#seating`).
          this.#seating.delete(sessionKey(runtime, sessionId))
          const record = this.registry.seatAs(runtime as RuntimeId, makeSessionId(sessionId), seated)
          this.#observeLoadout(this.#runtime({ runtime }), makeSessionId(sessionId), record.session.cwd)
          // Every window holding this conversation learns it, not only the one that asked, and learns the grant the host
          // holds it to now that it is seated: the registry's copy carries none of the host's.
          if (record.session.settings) {
            this.#push({
              method: 'event',
              params: {
                runtime: record.runtime,
                event: {
                  type: 'session/settings',
                  sessionId: record.session.id,
                  settings: grantedSettings(record.session.settings, this.#grantViewOf(String(record.runtime), String(record.session.id))),
                },
              },
            })
          }
          return record.session
        },
      },
      ceilings: {
        answerHeld: (runtime, sessionId, approvalId, decision, delivering) => this.#answerHeld(runtime, sessionId, approvalId, decision, delivering),
        settleHeld: (runtime, sessionId) => this.#settleHeld(runtime, sessionId),
      },
      grants: {
        view: (at) => this.#grantViewOf(String(at.runtime), String(at.sessionId)),
        set: (params) => this.#setGrant(params),
        hold: (at) => this.#holdStored(at.runtime, at.sessionId, true),
        carry: (from, to, act) => this.#carryGrant(from, to, act),
        changeFolders: (at, patch, apply) => this.#changeFolders(at, patch, apply),
      },
      questions: {
        answerStopped: (runtime, sessionId, approvalId, decision, delivering) => this.#answerStoppedQuestion(runtime, sessionId, approvalId, decision, delivering),
      },
      queue: {
        push: (record) => this.#pushQueue(record),
        update: (record, id, input) => {
          this.registry.updateQueued(record, id, input)
          this.#pushQueue(record)
        },
        drain: (record) => this.#drain(record),
        nextId: () => this.#nextQueuedId(),
        retiredPersonSeat: (record) => this.#retiredPersonSeat(record),
        busy: (record) => this.#queueBusy(record),
        sendNow: (record, input, held, effectStarted, admitLive, personSeat) => this.#sendNow(record, input, held, effectStarted, admitLive, personSeat),
        sendQueuedNow: (record, id, how) => this.#sendQueuedNow(record, id, how),
      },
      accounts: {
        add: (runtime, gateway, name) => this.#addAccount(runtime, gateway, name),
        remove: (runtime) => this.#removeAccount(runtime),
        reloadSecrets: (runtime) => this.#reloadSecrets(runtime),
        announce: (runtime) => this.#announceAccount(runtime),
        /* Asked of each registered runtime rather than of a slot list, because
           `AccountFactory` answers per runtime — `slotOf` is the only door to
           a slot's gateway, and every gateway account is a registered
           runtime. */
        gatewayCredentials: () =>
          [...this.#runtimes.values()].flatMap((runtime) => {
            const gateway = this.options.accounts?.slotOf(runtime.info)?.gateway
            return gateway ? [{ ref: gateway.credentialRef, name: gateway.name }] : []
          }),
      },
      routes: {
        list: () => this.#routes(),
        usable: (runtime, route) => this.#routeUsable(runtime, route),
        resolve: (runtime, routeId) => this.#resolveRoute(runtime, routeId),
      },
      workspaces: {
        openRoots: (path, scope, spelling) => scope === 'repository' && path ? this.#repositoryRoots(spelling ?? path, path) : this.#openRoots(path),
        openedAlias: path => this.#openedAlias(path),
        fileRoots: (mode, path, runtime) => this.#fileRoots(mode, path, runtime),
        confineGitRoot: (root, startFolder) => this.#confineGitRoot(root, startFolder),
        confineProjectRoot: (root) => this.#confineProjectRoot(root),
        topLevel: (path, signal) => gitOps.topLevel(path, signal),
        realPath: (path) => this.#realPath(path),
        readFolder: readWorkspaceFolder,
        recordedFolder: path => this.#recordedFolder(path),
        confineRoom: (folder) => this.#confineRoom(folder),
        admitTeamProject: (folder, expected) => this.#admitTeamProject(folder, expected),
        open: (path, expected) => this.#openWorkspace(path, expected),
        gitStatus: (path, signal) => gitService.status(path, signal),
        repoOf: (cwd) => this.#repoOf(cwd),
        boardRootOf: (cwd) => this.#boardRootOf(cwd),
        forgetBoardRoots: () => this.#refreshWorkspaceRoots(),
        refreshRoots: () => this.#refreshWorkspaceRoots(),
        issuePreviewTicket: (path, runtime) => {
          const ticket = randomBytes(24).toString('hex')
          this.#previewTickets.set(ticket, {
            path,
            ...(runtime ? { runtime } : {}),
            expiresAt: Date.now() + 30_000,
          })
          return ticket
        },
      },
      backup: {
        export: () => this.#backupExport(),
        import: (raw) => this.#backupImport(raw),
      },
      diagnostics: () => this.#diagnostics(),
      settings: {
        applyTeam: () => this.#applyTeamSettings(),
        pluginConfigProblem: (id, config) => this.#pluginConfigProblem(id, config),
        applyBrowser: () => this.#applyBrowserSettings(),
      },
    }
  }

  /**
   * Tells the extension host where an agent's pages should open.
   *
   * The renderer owns the preference and the plugins act on it, and they are
   * in different processes — so it is pushed on every write and once at
   * startup, rather than read on demand from a place the child cannot see.
   */
  #applyBrowserSettings(): void {
    const stored = this.#state.state.preferences['browserPrefs']
    const prefs = (stored ?? {}) as {
      placement?: unknown
      externalBinary?: unknown
      keepExternalProfile?: unknown
    }
    const placement =
      prefs.placement === 'window' || prefs.placement === 'system' ? prefs.placement : 'pane'
    this.#extensions?.setBrowserSettings({
      placement,
      ...(typeof prefs.externalBinary === 'string' && prefs.externalBinary.trim()
        ? { binary: prefs.externalBinary.trim() }
        : {}),
      keepProfile: prefs.keepExternalProfile !== false,
      // The agent's standing Chrome profile belongs to this desk, beside its
      // other state — not to whatever `~/.harnessdesk` happens to be.
      profileDir: join(this.#state.directory, 'browser-profile'),
    })
  }

  readonly #localFiles = new LocalFiles({
    log: (message, details) => this.#logger.warn(message, details),
    roots: (mode, path) => this.#fileRoots(mode, path),
    openedAlias: path => this.#openedAlias(path),
  })

  /**
   * The reader for a request: the runtime's own view when it declares one,
   * HarnessDesk's otherwise. Chosen by declaration, not by catching a failed
   * call, so a runtime that is merely slow is not silently swapped for a
   * different filesystem.
   */
  #files(runtime: RuntimeId | undefined): RuntimeFiles {
    const found = runtime ? this.#runtimes.get(runtime) : undefined
    return found?.files ?? this.#localFiles
  }

  /**
   * The repositories of its project the host would hand an agent working in `cwd` as extra folders. Asked only when
   * there is a folder beyond `cwd` to judge, so an ordinary conversation costs no disk; with none derived, every
   * folder beyond `cwd` is a caller's.
   */
  async #projectRoots(roots: readonly string[] | undefined, cwd: string): Promise<readonly ProjectRoot[]> {
    if (!extraRoots(roots, cwd).length) return []
    return projectRootsFor(this.#state, path => this.#realPath(path), cwd)
  }

  /**
   * What the host derived from its project's links for each conversation it is creating, by the options it hands the
   * agent to create it: the folders it gave beyond the working one, as they were read when it gave them. Written by the
   * creation that derived them and nothing else (`noteProjectRoots`), so nothing a caller sends can name one.
   */
  readonly #derivedRoots = new WeakMap<object, readonly ProjectRoot[]>()

  /**
   * The extra folders of a conversation that its caller asked for, as against those the host derived from its
   * project's links (`projectRoots`). Only the first can make a conversation unlike an ordinary one: the second are
   * recomputed for any agent the conversation is carried to. Nothing is known to be the host's unless it is shown now:
   * a folder the host cannot place is the caller's, and a repository unlinked since is no longer the project's. Where
   * the host has just derived them (`derived`), that is what is shown, and the disk is not read again.
   */
  async #askedRoots(roots: readonly string[] | undefined, cwd: string | undefined, derived?: readonly ProjectRoot[]): Promise<string[]> {
    if (!cwd) return [...(roots ?? [])]
    return requestedRoots(roots, cwd, derived ?? await this.#projectRoots(roots, cwd))
  }

  /**
   * The folders of a conversation, other than its working folder, that the host gave it from its project's links rather
   * than a caller asking for them: what `#askedRoots` leaves of the rest, so the host's own refusal to carry a
   * conversation to another agent (`#openConversationSegment`) and what it tells a window about the conversation are
   * one rule, asked as the links stand now.
   */
  async #givenRoots(roots: readonly string[], cwd: string): Promise<string[]> {
    // Held by the spelling a window reads them under: the working folder is the folder written as `cwd`, so another
    // spelling of it is listed here, where a window would otherwise count it as an extra folder.
    const held = new Set([cwd, ...await this.#askedRoots(roots, cwd)])
    return roots.filter(root => !held.has(root))
  }

  /**
   * The folders a caller named for a conversation, as the host was given them, by the conversation they were asked for
   * (`#noteAskedFolders`): what a grant's folders may lie within beyond the working folder and the project's own, and nothing
   * an agent says of itself. Held for this run of the host, which only ever leaves a grant refusing a folder it would have
   * taken: a caller that opens the conversation again with its folders names them again.
   */
  readonly #askedFolders = new Map<string, readonly string[]>()

  /**
   * Writes down that a caller named folders for a conversation, whichever way it was opened, and which. Such a conversation is
   * restricted, as it is for an option the host keeps for it; and what is said of its folders is no project's to say, which
   * is the mark of its own that `#toldRoots` reads: `restricted` is written for other reasons as well (a route, a ceiling,
   * attachments, runtime servers, an environment, an ephemeral run), and none of them says whose its folders are. Opening it
   * again or branching it adds to the folders held for it, and never takes one away.
   */
  #noteAskedFolders(runtime: RuntimeId, session: SessionId, folders: readonly string[]): void {
    this.#sessionIndex.conversations.restrict(runtime, session)
    this.#sessionIndex.conversations.noteAskedFolders(runtime, session)
    if (!folders.length) return
    const key = sessionKey(runtime, session)
    this.#askedFolders.set(key, [...new Set([...(this.#askedFolders.get(key) ?? []), ...folders])])
  }

  /**
   * The folder the host was handed when it opened a conversation again that its index holds no folder for. One the host
   * created or branched has it there (`session_folders`: the folder the host verified against what it asked for, which what
   * an agent says afterwards does not move), and an older one has none until the host first has use of it. Written once, from
   * what the caller of the reopen handed over, never from anything an agent said of itself, and held for this run of the
   * host: after a restart such a conversation refuses a folder it would have taken, until it is opened again with its folder.
   */
  readonly #openedIn = new Map<string, string>()

  #noteOpenedIn(runtime: RuntimeId, session: SessionId, cwd: string | undefined): void {
    const key = sessionKey(runtime, session)
    if (cwd && !this.#openedIn.has(key)) this.#openedIn.set(key, cwd)
  }

  /**
   * What `#askedFolders` and `#openedIn` hold of a conversation that was deleted or removed, let go with it: they belong to the
   * life it ended. Opened again under the same id, it is a new one, handed its own folders by whoever opens it, and the folder it
   * was first opened in, or a folder once asked for it, is neither the folder nor one of the folders it works in now. What is
   * let go only ever leaves a grant refusing a folder it would have taken, as a restart does, until it is opened again with its
   * folders; and it keeps these maps from growing with every conversation the desk has ever opened again.
   */
  #forgetFolders(runtime: RuntimeId, session: SessionId): void {
    const key = sessionKey(runtime, session)
    this.#askedFolders.delete(key)
    this.#openedIn.delete(key)
  }

  /**
   * The folders a conversation is given beyond its working one when it is read, opened again or branched, as the options
   * that carry them (`#toldRoots` for an agent that holds only the folders it is told, `#keptRoots` for one that keeps
   * what it was given).
   *
   * Asked only now that the runtime has started: one that is not up yet reports no capabilities. Folders the caller named
   * on this call are the list, as they came, and nothing is added to them.
   */
  async #withProjectRoots(runtime: AgentRuntime, key: 'readSession' | 'resumeSession' | 'forkSession', session: SessionId,
    options: Partial<SessionOptions> | undefined): Promise<Partial<SessionOptions> | undefined> {
    const { workspaceRoots, workspaceRootsOnlyTold } = runtime.info.capabilities
    if (!workspaceRoots || options?.workspaceRoots?.length) return options
    const id = runtime.info.id
    try {
      if (workspaceRootsOnlyTold === true) return await this.#toldRoots(id, key, session, options)
      // A thread is read without being opened, and has no folders to name there.
      return key === 'readSession' ? options : await this.#keptRoots(id, key, session, options)
    } catch (error) {
      this.#logger.warn('the repositories linked to a conversation\'s project could not be read; it was opened without them', { runtime: id, session: String(session), error: String(error) })
      return options
    }
  }

  /**
   * The complete list of folders an agent that holds only the folders it is told is handed when a conversation is read,
   * opened again or branched. It is the host's to say at every one of these, and it is always said: ACP says what a list
   * is, "When omitted or empty, no additional roots are activated. When non-empty, this is the complete resulting
   * additional-root list for the loaded session", and a fork is the same. A load that names none leaves the agent holding
   * none of what it held, so there is no leaving a conversation as it is, and `[]` is a list. The load behind a read
   * included: a window reads a conversation and then resumes it, and the resume that names the same list takes the read's
   * handle over, so that opening it is one load and the agent holds what it was told.
   *
   * What the list is:
   * - an ordinary conversation, and one that is restricted for a reason that says nothing of its folders (a route, a
   *   ceiling, attachments, runtime servers, an environment, an ephemeral run), the folders its project links as a creation
   *   reads them (`projectRootsWith`) with the folders it holds that a person kept, so that a repository unlinked since is
   *   taken back: it was given its project's links when it was created, and the project is the one to say them again;
   * - a Team's or a Seat's conversation, and one whose folders a caller asked for (`hasAskedFolders`, which `restricted` is
   *   not), what the host knows it holds, which is its record's word of what its agent was last told: the project says
   *   nothing of what a caller or a Team chose;
   * - where the project could not be read to the end, what could be read and all that the conversation held: nothing is
   *   taken for what the disk would not say.
   * Where the host holds no record of the conversation, because it has not held it since it started, it knows nothing of
   * what the agent was told. Nothing is persisted of that but whether a caller asked for folders, so a Team's, a Seat's
   * or such a conversation is handed its working folder alone: fewer folders than it may have held, never more, until
   * it is given others again. An ordinary one, and one restricted for another reason, is handed what its project links,
   * which is what it was given. Where whether a caller asked cannot be read, the open names no list at all, which an agent
   * that holds only what it is told reads as none: fewer, never more.
   * docs/decisions.md ("A conversation in a project carries its linked repositories") has the whole of it.
   */
  async #toldRoots(runtime: RuntimeId, key: 'readSession' | 'resumeSession' | 'forkSession', session: SessionId,
    options: Partial<SessionOptions> | undefined): Promise<Partial<SessionOptions> | undefined> {
    const known = this.registry.get(runtime, session)
    const cwd = options?.cwd ?? known?.session.cwd ?? this.#sessionIndex.get(runtime, session)?.cwd
    // The folder is what the agent lists a conversation under, which the adapter finds for itself: nothing is named here, and
    // the adapter names none of its own, so a conversation the host cannot place holds its working folder alone.
    if (!cwd) return options
    // What the conversation holds beyond the folder it is in, as its handle last said it: what the agent was last told.
    const held = extraRoots(known?.session.settings?.workspaceRoots, known?.session.cwd ?? cwd)
    const asked = this.#sessionIndex.conversations.hasAskedFolders({ runtime, sessionId: session })
    if (this.#indexTeamOf(runtime, session) || this.#evidence.seats.latestOf(runtime, session) || asked) {
      return { ...options, workspaceRoots: [...new Set([cwd, ...held])] }
    }
    const realPath = (path: string) => this.#realPath(path)
    // Asked together, so that the disk is waited for once.
    const [read, kept] = await Promise.all([
      projectRootsWith(this.#state, realPath, cwd, undefined),
      withoutGifts(this.#state, realPath, held, known?.rootsGiven),
    ])
    // Settled, the project says what it links now and the conversation keeps what a person did; a repository unlinked
    // since is no longer given. Unsettled, the folders it held stand, and what was read is added to them.
    return { ...options, workspaceRoots: [...new Set([...read.roots ?? [cwd], ...read.settled ? kept : held])] }
  }

  /**
   * The folders an agent that keeps what it was given (a thread) is handed when a conversation is opened again or
   * branched: the ones it came with and, where its project links repositories, the folders it works across, read as a
   * creation reads them (`projectRootsWith`), with the folders the agent holds that the host did not give. Where none is
   * linked now, an agent that keeps what it held is told what it holds less what the host gave it, which takes a
   * repository unlinked since away and leaves a folder the person added; where the project could not be read to the end,
   * nothing is taken. Where the host states no folders the agent is left as it is, which is what such an agent does with a
   * list it is not sent. A Team's, a Seat's, and an opened-again conversation whose folders a caller asked for
   * (`hasAskedFolders`, which `restricted` is not) are left as they are. One restricted for any other reason (a route, a
   * ceiling, attachments, runtime servers, an environment, an ephemeral run) says nothing of its folders and is ordinary for
   * them: it was given its project's links when it was created, so one linked since is given to it and one unlinked since is
   * taken back, and only what the host gave is, so a folder a person added stays.
   */
  async #keptRoots(runtime: RuntimeId, key: 'resumeSession' | 'forkSession', session: SessionId,
    options: Partial<SessionOptions> | undefined): Promise<Partial<SessionOptions> | undefined> {
    if (this.#indexTeamOf(runtime, session) || this.#evidence.seats.latestOf(runtime, session)) return options
    const asked = this.#sessionIndex.conversations.hasAskedFolders({ runtime, sessionId: session })
    if (asked && key === 'resumeSession') return options
    const known = this.registry.get(runtime, session)
    const cwd = options?.cwd ?? known?.session.cwd ?? this.#sessionIndex.get(runtime, session)?.cwd
    if (!cwd) return options
    const realPath = (path: string) => this.#realPath(path)
    // The folders the agent was last heard to hold beyond its own, which the host takes away only as far as it gave them.
    // Nothing is known of what a caller asked for, which is not the host's to take.
    const held = asked ? [] : extraRoots(known?.session.settings?.workspaceRoots, cwd)
    // Asked together, so that the disk is waited for once.
    const [read, kept] = await Promise.all([
      projectRootsWith(this.#state, realPath, cwd, undefined),
      withoutGifts(this.#state, realPath, held, known?.rootsGiven),
    ])
    if (read.roots) return { ...options, workspaceRoots: [...new Set([...read.roots, ...kept])] }
    // A project that could not be read to the end is not one with nothing in it, and nothing is taken for it.
    if (!read.settled) return options
    return kept.length < held.length ? { ...options, workspaceRoots: [cwd, ...kept] } : options
  }

  /**
   * Where the renderer may read: the workspaces the user opened and the
   * working directories of sessions it is looking at. Everything else is
   * refused before any reader is asked.
   *
   * Only those spelled absolutely. Every check that holds a path to these —
   * `confine`, `#confineGitRoot`, `openRepositoryRoot` — reads a relative one
   * against this process's working directory, which is no folder anybody
   * opened. The wire refuses one before it can become a root, but a
   * conversation's cwd is whatever its agent reports, and one read or reopened
   * from the agent's store carries the folder the agent wrote down; the
   * workspaces come back from the state file.
   */
  #folderRoots(fileRuntime?: RuntimeId) {
    const captured: WorkspaceFolderBinding[] = []
    const reported: { session: Session; folder: WorkspaceFolderBinding }[] = []
    // The entries of `captured` that are a project's linked repositories rather than a folder the person opened.
    const linked = new Set<WorkspaceFolderBinding>()
    const remembered: string[] = []
    for (const entry of this.#state.state.workspaces) {
      if (typeof entry?.path !== 'string') continue
      const folder = savedWorkspaceBinding(entry)
      if (folder) captured.push(folder)
      remembered.push(...rememberedSpellings(entry))
    }
    // A repository the person linked into a remembered project is part of that project, wherever it lives on disk.
    // Only a project the person opened can link: judged against the folders as they stood before any link joined
    // them, so a linked repository cannot vouch for links recorded under its own path. An agent is handed the same
    // links as its own by the same rule (`projectRootsFor`).
    for (const { path } of openProjectLinks(this.#state, remembered)) {
      const folder: WorkspaceFolderBinding = { path }
      captured.push(folder)
      linked.add(folder)
      remembered.push(path)
    }
    for (const session of this.registry.snapshot()) {
      if (this.#consulting.has(sessionKey(session.runtime, session.id))) continue
      const saved = this.#sessionIndex.folder(session.runtime, session.id)
      if (saved) { captured.push(saved.binding); continue }
      const { cwd } = session
      if (typeof cwd !== 'string' || !isAbsolute(cwd) || remembered.some(path => pathWithin(path, cwd))) continue
      // Restoring an agent's old conversation cannot turn an unbound alias into a selected project.
      const known = this.#sessionIndex.repo(cwd)
      const direct = directFolderPath(cwd)
      const systemAlias = !samePath(cwd, direct) && known?.folder && samePath(known.folder.path, direct)
      const indexed = this.#sessionIndex.get(session.runtime, session.id)
      if ((!systemAlias && indexed?.folderBinding === null) || (this.#openingOn(session.runtime) && !indexed)) continue
      if ((known?.exists === false && session.runtime !== fileRuntime) || (known?.availableProjectFolder && !samePath(known.availableProjectFolder, direct)) ||
          (known?.folder && !samePath(known.folder.path, direct))) continue
      reported.push({ session, folder: known?.folder ?? { path: direct } })
    }
    return { captured, reported, linked }
  }

  #refreshWorkspaceRoots(): void {
    this.#boardRoots.clear()
    this.#topLevels.clear()
    void this.#watchProjects()
    this.#rejudgeRoots()
  }

  /** Which repositories are a project's may have changed, and with them which folders a conversation was given from it. */
  #rejudgeRoots(): void {
    for (const record of this.registry.all()) this.#rootsJudge.judge(record, true)
  }

  /** A first local action can restore the latest direct folder before any window asks for its recents. */
  async #recoverActionFolder(target?: string, startFolder?: string): Promise<void> {
    const latest = this.#state.state.workspaces[0]
    if (!latest || latest.folderIdentity || typeof latest.path !== 'string' || !isAbsolute(latest.path)) return
    const path = savedWorkspaceFolder(latest) ?? latest.path
    if (target) {
      const expected = expectedRecentFolderPath(latest), requested = directFolderPath(target)
      if (!pathWithin(expected, requested) && !pathWithin(requested, expected) && !pathWithin(latest.path, target)) return
    }
    const deadline = folderReadDeadline(expectedRecentFolderPath(latest), startFolder)
    const checked = await measureWorkspaceFolder(path, undefined, deadline)
    if (checked.settled !== 'value') return
    await within(async () => {
      if (await recoverRecentWorkspaceFolder(this.#state, latest, checked.value)) this.#refreshWorkspaceRoots()
    }, deadline)
  }

  async #openRoots(target?: string, fileRuntime?: RuntimeId, startFolder?: string): Promise<string[]> {
    await this.#recoverActionFolder(target, startFolder)
    return this.#verifiedRoots(target, true, fileRuntime && this.#runtimes.get(fileRuntime)?.files ? fileRuntime : undefined, startFolder)
  }

  /** A repository check may inspect its candidate with Git. Resolve a remembered name against independent open roots first. */
  async #repositoryRoots(path: string, target = path): Promise<string[]> {
    assertAbsolute(path)
    const roots = await this.#openRoots()
    const matches = this.#state.state.workspaces.flatMap(entry => {
      const spellings = new Set([entry.path, savedWorkspaceFolder(entry)])
      return [...spellings]
        .filter((spelling): spelling is string => Boolean(spelling && isAbsolute(spelling) && pathWithin(spelling, path)))
        .map(spelling => ({ entry, spelling }))
    }).sort((a, b) => b.spelling.length - a.spelling.length)
    const closest = matches[0]
    if (!closest) return roots
    const remembered = matches.filter(match => samePath(match.spelling, closest.spelling)).map(match => match.entry)
    // A child link is not itself a saved project. Once its containing selection still agrees,
    // the ordinary repository check decides whether that link leads to another open checkout.
    const bindings = remembered.map(savedWorkspaceBinding)
    if (!samePath(closest.spelling, path) && bindings.some(Boolean)) {
      const parent = await measureWorkspaceFolder(closest.spelling)
      if (parent.settled === 'value' && bindings.some(folder => folder && sameWorkspaceFolder(parent.value, folder))) return roots
    }
    const real = await this.#realPath(target)
    if (remembered.some(entry => pathWithin(savedWorkspaceFolder(entry) ?? entry.path, real))) {
      if (roots.some(root => pathWithin(root, real))) return roots
      const signal = AbortSignal.timeout(WORKSPACE_FOLDER_TIMEOUT_MS)
      for (const root of roots) {
        if (await hasRegisteredCheckout(root, real, signal)) return roots
        if (signal.aborted) throw new Error('Git could not confirm which repository this folder belongs to. Try again.')
      }
    }
    throw changedWorkspaceFolder()
  }

  async #projectPath(path: string): Promise<string> {
    const real = await this.#realPath(path)
    if (!samePath(path, real)) {
      const saved = this.#state.state.workspaces.find(entry => samePath(entry.path, path))
      if (saved && !samePath(expectedRecentFolderPath(saved), real)) throw outsideEveryWorkspace(path)
    }
    return real
  }

  /** A path-only request needs an independently recorded identity for this particular directory. */
  async #recordedFolder(path: string): Promise<WorkspaceFolderBinding | undefined> {
    await this.#recoverActionFolder(path)
    let recorded: WorkspaceFolderBinding | undefined
    for (const folder of this.#folderRoots().captured) {
      if (!folder.identity || !samePath(folder.path, path)) continue
      if (recorded && recorded.identity !== folder.identity) return undefined
      recorded = folder
    }
    return recorded
  }

  /** Retain the first direct folder used by an older session, including after a later repository refresh. */
  #rememberReportedFolder(session: Session, observed: WorkspaceFolderBinding): boolean {
    const { runtime, id, cwd } = session
    const live = this.registry.get(runtime, id)
    if (!live || !samePath(live.session.cwd, cwd) || this.#sessionIndex.isRemoved(runtime, id)) return false
    const saved = this.#sessionIndex.folder(runtime, id)
    if (saved) return sameWorkspaceFolder(observed, saved.binding)
    const indexed = this.#sessionIndex.get(runtime, id)
    // A private consult may announce a new ID before the host learns which opening it belongs to.
    if (this.#consulting.has(sessionKey(runtime, id)) || (this.#openingOn(runtime) && !indexed)) return false
    if (indexed?.folderBinding === null && samePath(cwd, observed.path)) return false
    this.#sessionIndex.captureFolder(runtime, id, cwd, observed)
    return true
  }

  async #verifiedRoots(target?: string, rememberReported = false, fileRuntime?: RuntimeId, startFolder?: string): Promise<string[]> {
    const { captured, reported, linked } = this.#folderRoots(fileRuntime)
    const alias = target && this.#openedAlias(target)
    const candidate = (root: string) => !target || pathWithin(root, target) || Boolean(alias && samePath(root, alias.folder.path))
    const roots = new Set<string>()
    // A fresh runtime report can identify a directly named directory. A spelling that resolves elsewhere cannot.
    const folders = [...captured.map(folder => ({ folder, session: undefined })), ...reported]
    await Promise.all(folders.map(async ({ folder, session }) => {
      if (!candidate(folder.path) && !(session && target && pathWithin(session.cwd, target))) return
      // A broader open folder must not let a request walk a stalled nested volume again.
      if (target && rootHeld(folder.path)) throw volumeSilent(target)
      // A linked repository is open only while it is still the repository that was linked, at the spelling it was linked with.
      const measured = await measureWorkspaceFolder(session?.cwd ?? folder.path, linked.has(folder) ? readLinkedRepository : undefined, folderReadDeadline(folder.path, startFolder))
      if (measured.settled !== 'value') {
        // The named runtime can serve its own nonexistent local directory. No local action uses this grant.
        if (session && session.runtime === fileRuntime && !folder.identity && measured.settled === 'error' && isMissingWorkspaceFileError(measured.error)) {
          const physical = await confine(session.cwd, [session.cwd], { physical: true }).catch(() => undefined)
          if (physical && samePath(physical, folder.path)) roots.add(session.cwd)
        }
        return
      }
      if (!sameWorkspaceFolder(measured.value, folder)) return
      if (!session || !rememberReported || this.#rememberReportedFolder(session, measured.value)) roots.add(folder.path)
    }))
    return [...roots]
  }

  #openedAlias(path: string): { path: string; folder: WorkspaceFolderBinding } | undefined {
    let found: { path: string; folder: WorkspaceFolderBinding } | undefined
    const consider = (spelling: string, folder: WorkspaceFolderBinding) => {
      if (isAbsolute(spelling) && pathWithin(spelling, path) &&
          (!found || spelling.length > found.path.length)) found = { path: spelling, folder }
    }
    for (const entry of this.#state.state.workspaces) {
      const folder = entry && savedWorkspaceBinding(entry)
      if (folder) consider(entry.path, folder)
    }
    for (const session of this.registry.snapshot()) {
      const saved = this.#sessionIndex.folder(session.runtime, session.id)
      if (saved) consider(saved.cwd, saved.binding)
    }
    return found && !samePath(found.path, found.folder.path) ? found : undefined
  }

  /**
   * Where the renderer may read or write a file by path: the open roots, and
   * the roster's own folders — this machine's for both, because a person
   * edits their own Agents in the desk's editor; the built-in one for reading
   * only, because nobody edits what ships (*Customize…* copies it first).
   * An Agent folder or its source linked into these host-owned roots is
   * explicitly admitted, just as the roster reads it. Links in a project do
   * not extend its roots. The built-in roots never join the write list.
   *
   * Asked, not computed on the spot: the roster's folders are listed off the
   * thread and kept (`AgentFileRoots`), because this is asked for every file
   * request and a listing that waited on the disk here stopped them all.
   */
  async #fileRoots(mode: 'read' | 'write' | 'search', path: string, runtime?: RuntimeId): Promise<string[]> {
    const roots = await this.#openRoots(path, runtime)
    return mode === 'search' ? roots : [...roots, ...(await this.#agentFileRoots.list(mode))]
  }

  /**
   * Where a git RPC may point: inside an open root, like every other read —
   * or at the top level of the repository an open root sits in, because the
   * history pane keys itself by `git/status`'s answer and a workspace is
   * often a folder inside its repository. The top level is asked of git for
   * each open root rather than trusted from the wire, so this never widens
   * past repositories the user has actually opened part of.
   */
  async #confineGitRoot(root: string, startFolder?: string): Promise<string> {
    // Before anything resolves it. `realpath` reads a relative path against
    // this process's working directory, so `confine` below only ever saw an
    // absolute one and its own refusal could not fire: a relative root was
    // admitted whenever, read from wherever the app had been started, it led
    // into an open folder.
    assertAbsolute(root)
    // One deadline covers path resolution, top levels, and database membership.
    // Every child read shares its signal; a late answer can never admit a root.
    const signal = AbortSignal.timeout(20_000)
    let expired!: () => void
    const deadline = new Promise<never>((_, reject) => {
      expired = () => reject(new Error(gitOps.GIT_LOOKUP_RETRY))
      signal.addEventListener('abort', expired, { once: true })
    })
    try {
      return await Promise.race([this.#confineGitRootWithin(root, signal, startFolder), deadline])
    } finally {
      signal.removeEventListener('abort', expired)
    }
  }

  async #confineGitRootWithin(root: string, signal: AbortSignal, startFolder?: string): Promise<string> {
    // Real paths on both sides. `confine` collapses `..` but cannot see a
    // symlink, so `opened/elsewhere -> /other/repo` passed a lexical test and
    // `git -C` then dutifully followed it into a repository the user never
    // opened. Resolving the roots too keeps the legitimate case working: on
    // macOS a workspace is routinely reached through /tmp or /var.
    const real = await this.#projectPath(root)
    // A local checkout can answer without probing every other mounted project.
    const direct = await this.#openRoots(real, undefined, startFolder)
    const allOpen = async () => {
      const roots = await this.#openRoots(undefined, undefined, startFolder)
      return [...new Set(await Promise.all(roots.map(entry => this.#realPath(entry))))]
    }
    if (direct.length && await confine(real, direct).then(() => true, () => false)) {
      await this.#assertGitDatabaseOpen(real, direct, signal, { otherCheckouts: allOpen })
      signal.throwIfAborted()
      return real
    }
    const opened = await allOpen()
    signal.throwIfAborted()
    // The folder rule: `real` is inside an open root, or it is the top level of
    // the repository an open root sits in. Either admits it as a folder.
    let admitted = true
    let fallbackOpened: string[] | undefined
    try {
      await confine(real, opened)
    } catch (refusal) {
      admitted = false
      fallbackOpened = []
      for (const open of opened) {
        const top = await gitOps.checkedTopLevel(open, signal)
        signal.throwIfAborted()
        if (top !== null && (await this.#realPath(top)) === real) {
          admitted = true
          fallbackOpened.push(open)
        }
      }
      if (!admitted) throw refusal
    }
    // A folder is not a repository. `git -C` follows a `.git` *file* the way it
    // follows a symlink, and `realpath` cannot see file contents: a folder
    // `A/x` inside open `A` holding `gitdir: <B>/.git` passes the rule above,
    // and then every git verb runs against B — its refs, config and hooks — a
    // repository nobody opened. So the repository git actually resolves for
    // `real` is judged too, by where its database lives.
    await this.#assertGitDatabaseOpen(real, opened, signal, { fallbackOpened })
    signal.throwIfAborted()
    return real
  }

  /**
   * Refuses when git, run in an admitted folder, reaches a repository whose
   * database is neither inside what the user opened nor shared with an open
   * checkout — the gitfile (or symlink) escape.
   *
   * The database is the git common directory, the folder git reads and writes
   * whatever a pointer says. It counts as open when it sits inside `real` or an
   * open root — the ordinary layout, where `.git` is under the working tree —
   * or when it is the very database of an open checkout, which is how a linked
   * worktree, a submodule and a `--separate-git-dir` tree each keep their `.git`
   * outside their own folder yet remain legitimate. Git finding no repository
   * leaves nothing to escape into, so the folder admission stands. A top-level
   * fallback must instead share the database of a checkout that supplied it.
   */
  async #assertGitDatabaseOpen(
    real: string,
    opened: readonly string[],
    signal: AbortSignal,
    { fallbackOpened, otherCheckouts }: {
      fallbackOpened?: readonly string[]
      otherCheckouts?: () => Promise<readonly string[]>
    },
  ): Promise<void> {
    // Request-local: duplicates (including aliases and the requested root itself)
    // share a read, but the next request observes any changed repository layout.
    const databases = new Map<string, Promise<string | null>>()
    const databaseOf = (path: string): Promise<string | null> => {
      signal.throwIfAborted()
      let read = databases.get(path)
      if (!read) {
        read = gitOps.commonDir(path, signal)
        databases.set(path, read)
      }
      return read
    }
    const database = await databaseOf(real)
    if (fallbackOpened !== undefined) {
      // core.worktree can report a top level which resolves another database.
      // The requested folder's own .git cannot justify this fallback admission.
      if (database !== null) {
        for (const open of fallbackOpened) {
          if ((await databaseOf(open)) === database) return
        }
      }
      throw new Error(
        `${real} is the top level of an open checkout, but git there resolves to a different repository. ` +
          'Open its folder first to work in it.',
      )
    }
    if (database === null || isInside(database, real)) return
    const belongsTo = async (roots: readonly string[]): Promise<boolean> => {
      if (roots.some(open => isInside(database, open))) return true
      for (const open of roots) {
        if ((await databaseOf(open)) === database) return true
      }
      return false
    }
    if (await belongsTo(opened)) return
    if (otherCheckouts && await belongsTo(await otherCheckouts())) return
    throw new Error(
      `${real} is inside an open folder, but git there resolves to a repository (${database}) that is not open. ` +
        'Open that repository to work in it.',
    )
  }

  /**
   * Project preferences and provenance use Git's canonical project rather than a particular
   * checkout. A linked checkout is an open root, but its main checkout is not;
   * admit precisely that canonical project for these controls without
   * broadening ordinary Git RPC confinement.
   */
  async #confineProjectRoot(root: string): Promise<string> {
    assertAbsolute(root)
    try {
      const confined = await this.#confineGitRoot(root)
      return (await this.#repoOf(confined))?.root ?? (await this.#topLevelOf(confined)) ?? confined
    } catch (refusal) {
      const real = await this.#projectPath(root)
      const repositories = new Set<string>()
      for (const open of await this.#openRoots()) {
        const repository = await this.#repoOf(open)
        if (repository === null) continue
        const main = await this.#realPath(repository.root)
        if (main === real) return real
        repositories.add(main)
      }
      // A linked checkout of an open repository — the one the desk cuts for a
      // new conversation, read before any session reports it — belongs to that
      // project. The main checkout's own worktree list says so; git is never
      // run inside the candidate. An entry counts only when it is the candidate
      // itself or sits in the desk's managed folder for that repository.
      const signal = AbortSignal.timeout(WORKSPACE_FOLDER_TIMEOUT_MS)
      for (const main of repositories) {
        const container = await worktreeHomePath(main, this.#state.directory)
        if (await hasRegisteredCheckout(main, real, signal, container)) return main
      }
      throw refusal
    }
  }

  /**
   * Where a room may work: in a folder opened here or in a repository opened
   * here, by the folder rule above or by the repository rule the worktree
   * verbs answer to, whichever admits it. A room's folder is where its flows
   * are read from, and where they seat agents and cut worktrees.
   *
   * The room dialog asks for both kinds. It names the project of the folder
   * open (`projectRootOf`), which for a linked worktree is its main checkout:
   * outside every open folder while only the worktree is open, so the folder
   * rule refuses it although its repository is open. And a room can be made in
   * a folder in no repository, which the repository rule has nothing to say
   * about. Neither rule admits a folder the desk does not already let the
   * renderer branch in or check out, and both see through links.
   */
  async #confineRoom(folder: string): Promise<void> {
    assertAbsolute(folder)
    if (await this.#confineGitRoot(folder).then(() => true, () => false)) return
    const opened = await this.#repositoryRoots(folder)
    if ((await openRepositoryRoot(folder, opened).catch(() => null)) !== null) return
    // Where it leads, as the folder rule says it: a link in an open folder
    // otherwise reads as a folder inside it.
    throw new Error(
      `${await this.#realPath(folder)} is outside every folder and repository opened here. Open it first.`,
    )
  }

  /**
   * The path with its links resolved. One that is not there — yet, or any
   * more — is resolved through the deepest ancestor that is, the way a new
   * worktree's folder is. Left as it was spelled, it was compared against open
   * roots that had been resolved: a folder inside one reached through a link
   * (macOS keeps its temporary folders behind /var -> /private/var) was
   * refused as outside it, and one behind a link out of an open folder passed.
   */
  async #realPath(path: string): Promise<string> {
    try {
      return await realpath(path)
    } catch {
      return canonicalDestination(path)
    }
  }

  /**
   * Task 6's own backup sidecar port: the two otherwise-separate subsystems
   * `MemoryBackup` spans, `GoalPlane`'s own `MemoryPlane` and the top-level
   * `AttachmentsPlane`, behind the one small interface `memory/backup.ts`
   * actually needs. Never a trust file, a staging directory, a gateway token
   * or a server process — none of those are reachable through it.
   */
  #memoryBackupPort(): MemoryBackupPort {
    return {
      documents: () => this.#goals.memoryDocuments(),
      readObject: (key) => this.#goals.readMemoryObject(key),
      writeObject: (snapshot) => this.#goals.writeMemoryObject(snapshot),
      registerRestoredMemory: (goal, index) => this.#goals.registerRestoredMemory(goal, index),
      isRegistered: (citation, archive) => this.#goals.memoryRegistered(citation, archive),
      attachmentHistory: () => this.#attachments.attachmentHistory(),
      appendAttachment: (record) => this.#attachments.appendRestored(record),
    }
  }

  /**
   * The backup file: everything HarnessDesk keeps for itself. Credentials are
   * deliberately absent — they live in the OS keystore, would not decrypt on
   * another machine, and a restore is followed by signing in again.
   */
  async #backupExport(): Promise<BackupFile> {
    await this.#goalStore.flush()
    const limits = this.#limitsForBackup()
    const backup: BackupFile = {
      kind: 'harnessdesk-backup',
      version: 1,
      exportedAt: Date.now(),
      hostVersion: this.options.version ?? '0.1.0',
      agents: this.options.agents?.entries() ?? [],
      preferences: this.#state.state.preferences,
      transcripts: await this.#transcripts.exportAll(),
      ...(limits.length === 0 ? {} : { limits }),
      agentFolders: await exportAgentFolders(join(this.#state.directory, 'agents'), (message, details) =>
        this.#logger.warn(message, details),
      ),
      seating: await this.#machineSeating.raw(),
      evidence: await this.#evidence.backup(),
      provenance: await this.#provenance.backup(),
      goals: {
        version: 1,
        documents: this.#goalStore.list().map(({ retiredWork: _local, ...history }) => history),
        // Backup export has always been callable before Host.start() in the
        // diagnostics and migration tests. An unopened desk owns no live lane
        // authority yet, so its portable Goal history has no lanes to export.
        lanes: this.#laneStore.loaded ? this.#lanes.list() : [],
      },
      memory: await exportMemory(this.#memoryBackupPort()),
    }
    // Read the acknowledged snapshot last: other export stores may have awaited a live transition.
    const choices = this.#features.choices()
    return { ...backup, ...(choices === null ? {} : { features: { version: 1, choices } }) }
  }

  /**
   * Restores a backup additively, and counts only what was read back and
   * matched. Agents already present and transcripts the local store holds a
   * newer copy of are skipped — a restore adds what is missing, it never
   * rolls anything local backwards. A restored agent that this build can run
   * comes up immediately, the same way a registration from the interface
   * does.
   */
  async #backupImport(raw: unknown): Promise<BackupReport> {
    const file = raw as Partial<BackupFile>
    if (
      typeof file !== 'object' ||
      file === null ||
      file.kind !== 'harnessdesk-backup' ||
      file.version !== 1
    ) {
      throw new Error('That file is not a HarnessDesk backup.')
    }

    /* Validate the whole Goal payload before restoring any other part of the
       backup. A malformed document cannot arrive after preferences, Agents or
       transcripts have already changed this desk. */
    let goalDocuments: GoalDocument[] = []
    let goalLanes: ReturnType<typeof laneOf>[] = []
    if (file.goals !== undefined) {
      const payload = file.goals as { version?: unknown; documents?: unknown; lanes?: unknown }
      let bytes = 0
      try { bytes = Buffer.byteLength(JSON.stringify(payload)) } catch { throw new Error('The Goal backup cannot be read.') }
      if (payload.version !== 1 || !Array.isArray(payload.documents) || !Array.isArray(payload.lanes) ||
        payload.documents.length > 10_000 || payload.lanes.length > 10_000 || bytes > 64 * 1024 * 1024) {
        throw new Error('The Goal backup cannot be read.')
      }
      goalDocuments = payload.documents.map(documentOf)
      goalLanes = payload.lanes.map(laneOf)
      const ids = new Set<string>()
      for (const document of goalDocuments) {
        if (ids.has(document.goal.id)) throw new Error('The Goal backup names a Goal twice.')
        ids.add(document.goal.id)
      }
      const laneIds = new Set<string>()
      for (const lane of goalLanes) {
        if (laneIds.has(lane.id) || (!ids.has(lane.goal) && !this.#goalStore.standing(lane.goal))) {
          throw new Error('The Goal backup contains an invalid lane reference.')
        }
        laneIds.add(lane.id)
      }
    }

    // The list of access limits is read before anything is written too, and no desk holds more than this: one entry for each conversation
    // it keeps limits for. Anything that is not a list is no limits at all, and is left as that, as it always was.
    if (Array.isArray(file.limits)) {
      if (file.limits.length > 10_000) throw new Error('The limits in that backup are too many to restore, so nothing was restored.')
      let bytes = 0
      try { bytes = Buffer.byteLength(JSON.stringify(file.limits)) } catch { throw new Error('The limits in that backup cannot be read, so nothing was restored.') }
      if (bytes > 64 * 1024 * 1024) throw new Error('The limits in that backup are too large to restore, so nothing was restored.')
    }

    // Like Goal preflight, reject the entire sidecar before any mutation. An absent key
    // is not an explicit Off; older backups leave this desk's feature choices alone.
    let featureChoices: NonNullable<BackupFile['features']>['choices'] = {}
    if (file.features !== undefined) {
      const payload: unknown = file.features
      const record = (value: unknown): value is Record<string, unknown> =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
      if (!record(payload) || payload['version'] !== 1 || !record(payload['choices']) ||
        Object.keys(payload).some(key => key !== 'version' && key !== 'choices') ||
        Object.entries(payload['choices']).some(([key, value]) => (key !== 'lead' && key !== 'mobile') || typeof value !== 'boolean')) {
        throw new Error('The feature backup cannot be read.')
      }
      featureChoices = payload['choices']
    }
    for (const feature of ['lead', 'mobile'] as const) {
      const enabled = featureChoices[feature]
      if (enabled !== undefined) await this.#features.set(feature, enabled)
    }
    const acknowledged = this.#features.choices()
    const featurePreferences = Object.entries(featureChoices).filter(([feature, enabled]) =>
      acknowledged?.[feature as keyof typeof featureChoices] === enabled).length

    const agents = { restored: 0, skipped: 0 }
    const directory = this.options.agents
    const storedAgent = (id: string): boolean => directory?.entries().some(entry => entry['id'] === id) ?? false
    for (const entry of Array.isArray(file.agents) ? file.agents : []) {
      const id = (entry as Record<string, unknown>)['id']
      if (!directory || typeof id !== 'string' || this.#runtimes.has(id as RuntimeId) || storedAgent(id)) {
        agents.skipped += 1
        continue
      }
      try {
        const adopted = directory.adopt(entry as Record<string, unknown>)
        if (adopted) {
          if (adopted.usage) this.bindUsage(adopted.runtime.info.id, adopted.usage)
          this.register(adopted.runtime)
          this.#push({ method: 'runtime/added', params: { info: this.#infoOf(adopted.runtime) } })
          void this.#startOne(adopted.runtime)
        }
      } catch {
        this.#logger.warn('an agent from a backup could not be brought up')
      }
      // Adoption writes before it builds; registration can fail after that
      // too. Count the persisted row once, independently of runtime startup.
      if (storedAgent(id)) agents.restored += 1
      else agents.skipped += 1
    }

    let preferences = featurePreferences
    const patch =
      typeof file.preferences === 'object' && file.preferences !== null ? file.preferences : {}
    if (Object.keys(patch).length > 0) {
      await this.#state.setPreferences(patch)
      if ('browserPrefs' in patch) this.#applyBrowserSettings()
      const applied = this.#state.state.preferences
      preferences += Object.entries(patch).filter(
        ([key, value]) => JSON.stringify(applied[key]) === JSON.stringify(value),
      ).length
    }

    // The access limits come first, before a conversation is restored or anything lists or opens one: no conversation is ever here
    // without the limits it was held to. They do not wait on a transcript, which a conversation may not have.
    const limits = this.#restoreLimits(file.limits)

    const transcripts = { restored: 0, skipped: 0 }
    for (const entry of Array.isArray(file.transcripts) ? file.transcripts : []) {
      if (typeof entry?.runtime !== 'string' || typeof entry?.id !== 'string') {
        transcripts.skipped += 1
        continue
      }
      const outcome = await this.#transcripts.importOne(entry.runtime, entry.id, entry.data)
      if (outcome === 'restored') {
        transcripts.restored += 1
        const restored = await this.#transcripts.readSummary(runtimeId(entry.runtime), makeSessionId(entry.id))
        if (restored) {
          await this.#archive.load()
          const native = this.#runtimes.get(restored.runtime)?.info.capabilities.archiveHistory
          const title = this.#names.nameOf(restored.runtime, restored.id) ?? restored.title ?? null
          // A verified restore is an explicit metadata replacement, not a listing.
          this.#sessionIndex.setTitle(restored.runtime, restored.id, title)
          this.#sessionIndex.upsert({ ...restored, title }, {
            teamId: this.#indexTeamOf(restored.runtime, restored.id),
            ...(native !== false ? { archived: null } : { archived: this.#archive.has(restored.runtime, restored.id) }),
          })
          const authority = this.#runtimes.get(restored.runtime)
          if (authority) void this.#reconcileIndexArchive(authority)
        }
      }
      else transcripts.skipped += 1
    }

    const agentFolders = { restored: 0, skipped: 0 }
    for (const copy of Array.isArray(file.agentFolders) ? file.agentFolders : []) {
      try {
        const outcome = await importAgentFolder(join(this.#state.directory, 'agents'), copy)
        if (outcome.restored) {
          agentFolders.restored += 1
        } else {
          agentFolders.skipped += 1
          // `reason: null` is a plain collision with an Agent already here —
          // this machine's own, never a stranger's, so it stays quiet.
          if (outcome.reason !== null) {
            this.#logger.warn('an Agent folder from a backup was refused', {
              id: loggedId(backupCopyId(copy)),
              error: outcome.reason,
            })
          }
        }
      } catch (error) {
        agentFolders.skipped += 1
        this.#logger.warn('an Agent folder from a backup could not be restored', {
          id: loggedId(backupCopyId(copy)),
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const seating = { restored: 0, skipped: 0 }
    let seatingRevision: number | undefined
    if (typeof file.seating === 'object' && file.seating !== null) {
      const saved = parseSeating(JSON.stringify(file.seating))
      for (const entry of saved.entries) {
        try {
          // `onlyIfAbsent` decides "is this Agent's id already taken" inside
          // `set()`'s own write queue, against the file it is about to write —
          // not from a read taken before this loop started, which a window's
          // own `agent/seating/set` landing in the gap between that read and
          // this call could otherwise have made stale.
          const outcome = await this.#machineSeating.set(entry.id, entry.seats, { onlyIfAbsent: true })
          if (outcome.wrote) {
            seating.restored += 1
            seatingRevision = outcome.seating.revision
          } else seating.skipped += 1
        } catch (error) {
          seating.skipped += 1
          this.#logger.warn('a seating entry from a backup could not be restored', {
            id: entry.id,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
      seating.skipped += saved.problems.filter((one) => one.id !== null).length
    }
    if (agentFolders.restored > 0 || seating.restored > 0) {
      this.#push({
        method: 'agent/changed',
        params: { project: null, ...(seatingRevision === undefined ? {} : { revision: seatingRevision }) },
      })
    }
    // What the desk observed, and every Seat it kept: history, never over what this desk wrote.
    const evidence = await this.#evidence.restore(file.evidence)
    const provenance = await this.#provenance.restore(file.provenance)
    const goals = file.goals === undefined ? undefined : {
      restored: 0, duplicate: 0, conflict: 0,
      lanesRestored: 0, lanesDuplicate: 0, lanesConflict: 0,
    }
    if (goals) {
      const at = Date.now()
      for (const document of goalDocuments) {
        const outcome = await this.#goalStore.restore(document, at)
        goals[outcome] += 1
        if (outcome === 'restored') {
          this.#team.installProjection(this.#currentGoalBoard(document.goal.id), undefined, { final: true })
          const view = await this.#goals.view(document.goal.id)
          this.#push({ method: 'goal/changed', params: { view: goalViewForWire(view) } })
        }
      }
      for (const lane of goalLanes) {
        const imported = restoredLane(lane)
        const current = this.#laneStore.list().find((one) => one.id === imported.id)
        if (!current) {
          await this.#laneStore.save(imported)
          goals.lanesRestored += 1
        } else if (current.state === 'released' && current.seat === null && current.browserProfile === null &&
          JSON.stringify(current) === JSON.stringify(imported)) {
          goals.lanesDuplicate += 1
        } else goals.lanesConflict += 1
      }
    }
    const memory = await importMemory(this.#memoryBackupPort(), file.memory)
    this.#logger.info('backup restored', { agents, preferences, transcripts, agentFolders, seating, evidence, provenance, goals, memory, limits })
    return { agents, preferences, transcripts, agentFolders, seating, evidence, provenance, memory, ...(goals ? { goals } : {}) }
  }

  /**
   * The diagnostics bundle: what a bug report needs, assembled here so what
   * leaves the machine is decided in one reviewable place. Everything
   * string-shaped goes through one redactor (`diagnostics.ts`): the log tail,
   * and the health sentences, which are spawn errors and so love to quote
   * full command paths. Support needs the shape of the failure, not the
   * person's secrets or where they keep their work.
   */
  async #diagnostics(): Promise<{
    generatedAt: number
    hostVersion: string
    platform: string
    runtimes: { id: RuntimeId; name: string; version: string | null; health: RuntimeHealth }[]
    plugins: { id: string; version: string | null; state: string }[]
    log: string[]
  }> {
    const { captured } = this.#folderRoots()
    const redact = redactorFor({ home: homedir(), roots: [
      ...captured.map(folder => folder.path), ...this.#state.state.workspaces.map(entry => entry.path),
      ...this.registry.snapshot().map(session => session.cwd).filter(path => typeof path === 'string' && isAbsolute(path)),
    ] })
    const runtimes = [...this.#runtimes.values()].map((runtime) => {
      const health = runtime.health()
      return {
        id: runtime.info.id,
        name: runtime.info.name,
        version: runtime.info.version ?? null,
        health:
          health.state === 'unavailable'
            ? {
                ...health,
                message: redact(health.message),
                ...(health.remediation ? { remediation: redact(health.remediation) } : {}),
              }
            : health,
      }
    })
    const plugins = (this.#extensions?.plugins() ?? []).map((plugin) => ({
      id: plugin.identity.id,
      version: plugin.identity.version ?? null,
      state: String(plugin.state),
    }))
    let log: string[] = []
    const file = this.#logger.file
    if (file) {
      try {
        // The current file and, right after a rotation, the ones set aside before it.
        const raw = await this.#logger.history(500)
        log = redactLog(raw, redact)
      } catch {
        // A missing log is a fact worth shipping as-is.
      }
    }
    return {
      generatedAt: Date.now(),
      hostVersion: this.options.version ?? '0.1.0',
      platform: `${process.platform} ${process.arch} node/${process.versions.node}`,
      runtimes,
      plugins,
      log,
    }
  }

  readonly #previewTickets = new Map<
    string,
    { path: string; runtime?: RuntimeId; expiresAt: number }
  >()

  /**
   * Redeems a preview ticket: one read of one confined file, then the ticket
   * is gone. Serves `GET /preview-frame` — see `preview/ticket` on the wire
   * for why the launch token must never appear in a preview URL.
   */
  async redeemPreviewTicket(
    ticket: string,
  ): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const entry = this.#previewTickets.get(ticket)
    this.#previewTickets.delete(ticket)
    if (!entry || entry.expiresAt < Date.now()) return null
    const path = await confine(entry.path, await this.#fileRoots('read', entry.path, entry.runtime), { openedAlias: path => this.#openedAlias(path) })
    const files = this.#files(entry.runtime)
    const metadata = await files.stat(path)
    if (metadata.size !== undefined && metadata.size > WORKSPACE_BINARY_LIMIT_BYTES) {
      throw new PreviewFileTooLargeError(metadata.size)
    }
    let bytes: Uint8Array
    try {
      bytes = await files.read(path, WORKSPACE_BINARY_LIMIT_BYTES + 1)
    } catch (thrown) {
      if (thrown instanceof RuntimeFileTooLargeError) throw new PreviewFileTooLargeError(thrown.size)
      throw thrown
    }
    if (bytes.byteLength > WORKSPACE_BINARY_LIMIT_BYTES) throw new PreviewFileTooLargeError(bytes.byteLength)
    const extension = path.split('.').pop()?.toLowerCase()
    const contentType =
      extension === 'pdf'
        ? 'application/pdf'
        : extension === 'html' || extension === 'htm'
          ? 'text/html; charset=utf-8'
          : 'text/plain; charset=utf-8'
    return { bytes, contentType }
  }

  #routes(): readonly ModelRouteRecord[] {
    const raw = this.#state.state.preferences['modelRoutes']
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (entry): entry is ModelRouteRecord =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as ModelRouteRecord).id === 'string' &&
        typeof (entry as ModelRouteRecord).name === 'string' &&
        typeof (entry as ModelRouteRecord).endpoint === 'string' &&
        typeof (entry as ModelRouteRecord).wireProtocol === 'string' &&
        typeof (entry as ModelRouteRecord).credentialRef === 'string',
    )
  }

  /**
   * A route is offered greyed with a reason, never hidden. The check is
   * against what the backend says it can speak; the sentence is the useful
   * artefact.
   */
  #routeUsable(
    runtime: AgentRuntime,
    route: ModelRouteRecord,
  ): { usable: boolean; reason?: string } {
    const spoken = runtime.info.supportedWireProtocols ?? []
    if (spoken.length === 0) {
      return {
        usable: false,
        reason: `${runtime.info.presentation.name} does not support model routes.`,
      }
    }
    if (!spoken.includes(route.wireProtocol)) {
      return {
        usable: false,
        reason: `${runtime.info.presentation.name} speaks ${spoken.join(', ')}; this endpoint is ${route.wireProtocol}.`,
      }
    }
    return { usable: true }
  }

  /**
   * Brings up the gateway a gateway account runs on, and tells it where.
   *
   * A no-op for every ordinary account, which is most of them. Failure is
   * logged rather than thrown: one endpoint that cannot be reached should
   * leave that account explaining itself on its own row, not stop the app —
   * the same bargain `#startOne` makes for an agent that will not launch.
   */
  async #prepareGateway(runtime: AgentRuntime, acquired?: (release: () => Promise<void>) => void): Promise<void> {
    const slot = this.options.accounts?.slotOf(runtime.info, runtime)
    if (!slot?.gateway) return
    const { name, endpoint, credentialRef } = slot.gateway
    try {
      const acquisition = await this.#gateways.acquire(runtime.info.id, {
        upstream: endpoint,
        resolveKey: () => this.#credentials.resolve(credentialRef),
      })
      acquired?.(acquisition.release)
      const gateway = acquisition.gateway
      await this.options.accounts?.prepare?.(runtime.info.id, {
        id: runtime.info.id,
        name,
        endpoint: gateway.endpoint,
        wireProtocol: 'responses',
        token: gateway.token,
      })
    } catch (error) {
      this.#logger.warn('a gateway account could not be pointed at its endpoint', {
        runtime: runtime.info.id,
        error: String(error),
      })
    }
  }

  /** Exchanges a stored route for a running gateway. The only resolve() caller. */
  async #resolveRoute(runtime: AgentRuntime, routeId: string): Promise<ResolvedModelRoute> {
    const route = this.#routes().find((entry) => entry.id === routeId)
    if (!route) throw new Error('That model route no longer exists.')
    const check = this.#routeUsable(runtime, route)
    if (!check.usable) throw new Error(check.reason ?? 'This route cannot be used here.')
    const gateway = await this.#gateways.ensure(route.id, {
      upstream: route.endpoint,
      ...(route.model ? { model: route.model } : {}),
      resolveKey: () => this.#credentials.resolve(route.credentialRef),
    })
    return {
      id: route.id,
      name: route.name,
      endpoint: gateway.endpoint,
      wireProtocol: route.wireProtocol,
      token: gateway.token,
      ...(route.model ? { model: route.model } : {}),
    }
  }

  #extensionsOf(params: unknown): NonNullable<AgentRuntime['extensions']> {
    const runtime = this.#runtime(params)
    if (!runtime.extensions) {
      throw new Error(`${runtime.info.presentation.name} has no extension plane to manage.`)
    }
    return runtime.extensions
  }

  #requireExtensions(): ExtensionHost {
    if (!this.#extensions) {
      throw new Error('No extension kernel is running in this build.')
    }
    return this.#extensions
  }

  #onExtensionEvent(event: ExtensionEvent): void {
    this.#push({ method: 'extension', params: { event } })
    // The plugin has just appeared, carrying whatever config the kernel has
    // — which after a restart is nothing. Hand it what was stored, so the
    // settings page shows the rules in force rather than an empty form
    // beside a board that is holding messages. This covers a plugin that
    // arrives after boot; the ones loaded before `start()` — which is every
    // built-in — are caught by `#applyPluginSettings`.
    if (event.type === 'plugin/added') {
      const id = event.plugin.identity.id
      const stored = this.#storedPluginSettings(id)
      if (stored && Object.keys(stored).length > 0) {
        void this.#extensions?.reconfigure(id, stored).catch(() => undefined)
      }
    }
  }

  async #openWorkspace(path: string, expected?: HostParams<'workspace/open'>['expectedFolder']) {
    if (expected && !expected.identity) {
      const physical = expected.path
      const receipt = await this.#recordedFolder(physical)
      if (receipt) expected = receipt
      else if (this.#state.state.workspaces.some(entry => {
        const saved = savedWorkspaceFolder(entry)
        return samePath(entry.path, path) || samePath(entry.path, physical) ||
          (saved && (samePath(saved, path) || samePath(saved, physical)))
      })) throw changedWorkspaceFolder()
    }
    // Keep the chosen spelling for display and the physical directory for future actions.
    const described = await captureWorkspace(path, expected)
    const { realPath } = described
    const shellIdentity = await captureShellProject(realPath)
    const record = { ...described, lastOpenedAt: Date.now(), shellIdentity }
    await this.#state.touchWorkspace(record)
    // Here, not at one call site: `workspace/pick` opens a workspace too, and
    // only `workspace/open` was clearing this. A folder that resolved to no
    // board — or to a parent of the one just opened — must resolve again.
    this.#boardRoots.clear()
    this.#rejudgeRoots()
    // A fresh explicit open can bind the same spelling to a different folder.
    // Its Git facts must share the captured physical destination as well.
    const git = await gitService.status(realPath)
    // Plugins scope their filesystem access to the open workspace, so the
    // kernel has to learn about the change at the same moment the host does.
    this.#shellProject = shellIdentity.project
    this.#shellCheckoutRoot = shellIdentity.checkoutRoot
    // A conversation here uses the folder's checkout or its project's main checkout as a fallback. Both can
    // run in the folder as opened; #shellWorkspace distinguishes a Seat's own checkout from that fallback.
    this.#extensions?.setWorkspace({
      root: described.path, branch: git?.branch ?? null, admitted: [shellIdentity.checkoutRoot, shellIdentity.project],
    })
    // Fire-and-forget: opening a folder must not wait on re-pointing the
    // roster's watch, which walks every open project's ancestors afresh.
    void this.#watchProjects()
    return {
      ...record,
      name: described.name || basename(described.path),
      git: git ? { branch: git.branch, sha: git.headSha } : null,
      // Which project this folder is, so the session list can put a worktree
      // opened as a workspace under the project it is a checkout of.
      repo: await this.#repoOf(realPath),
      // The top of *this* checkout — a linked worktree's own, where `repo`
      // above deliberately names the main one instead. `#topLevelOf` is the
      // same cached read `#watchProjects` makes for this same folder, so a
      // surface comparing against this never disagrees with what a change
      // notification names.
      checkoutRoot: await this.#topLevelOf(realPath),
    }
  }

  /**
   * Points the roster's watch at every open project: each open folder and its
   * own git top level — a project keeps its Agents at the top of its
   * repository, and a person often opens a folder inside it. `confineGitRoot`
   * admits the top level as a project for `agent/list` on the open folder's
   * account, and for a linked worktree it is that worktree's own top. The
   * main checkout `#repoOf` answers with for a linked worktree is not added:
   * `confineGitRoot` does not admit it on the worktree's account, so no Agent
   * read reaches it through the worktree. The top level is asked once per
   * folder (`#topLevelOf`).
   *
   * Called without being waited on from two places that can race each other —
   * opening a folder, and forgetting one — so every call reads its own
   * snapshot of `this.#state.state.workspaces` and asks git about it in
   * parallel (`Promise.all`, the way `#withRepos` does), and only applies what
   * it found if no later call has started since: a generation bumped on
   * entry, checked again once the asking is done. An older call finishing
   * last from a slower git probe can then only ever lose to a newer one,
   * never re-add a folder the newer call had already let go of.
   */
  async #watchProjects(): Promise<void> {
    this.#captureProjects()
    const watch = this.#agentWatch
    if (!watch) return
    const generation = ++this.#watchGeneration
    const roots = new Set<string>()
    await Promise.all(
      this.#state.state.workspaces.map(async (entry) => {
        const folder = savedWorkspaceBinding(entry)
        if (!folder) return
        const observed = await measureWorkspaceFolder(folder.path)
        if (observed.settled !== 'value' || !sameWorkspaceFolder(observed.value, folder)) return
        roots.add(folder.path)
        const top = await this.#topLevelOf(folder.path)
        if (top) roots.add(top)
      }),
    )
    // Superseded while this was asking git: whatever it found is stale, and the call that made it stale already applied its own.
    if (generation !== this.#watchGeneration) return
    await watch.watchProjects([...roots])
  }

  /** A folder's git top level, asked of git once per folder until a folder is forgotten (`#topLevels`). */
  #topLevelOf(cwd: string): Promise<string | null> {
    const held = this.#topLevels.get(cwd)
    if (held) return held
    const asked = gitOps.topLevel(cwd).catch(() => null)
    this.#topLevels.set(cwd, asked)
    return asked
  }

  /** What the host knows about a runtime, by id — null for one it does not hold. */
  runtimeInfo(id: string): RuntimeInfo | null {
    const runtime = this.#runtimes.get(id)
    return runtime ? this.#infoOf(runtime) : null
  }

  /**
   * The forge plane, for the extension host to hand to `ctx.forge`. Exposed
   * for the reason the team plane is: the seat is read off the host's own
   * runtimes and records, and a publication lands in a transcript only the
   * host holds.
   */
  /**
   * What the desktop shell answered for one named wait on unattended work:
   * shown outside the app, or could not be. Recorded on the wait's own id;
   * never a wire route, and never claimed for the shell.
   */
  intakeNotified(id: string, status: 'delivered' | 'unavailable'): Promise<boolean> {
    return this.#intake.notified(id, status)
  }

  /** Announces every unresolved wait again by its own id: for a subscriber that joined after they were raised. */
  replayIntakeAttention(): void {
    this.#intake.replay()
  }

  /** The intake plane, for tests that drive its timers by hand and read its journal. */
  get intakePlane(): IntakePlane {
    return this.#intake
  }

  /** The flow engine, for tests that stop a run the way a person's Drop does. */
  get flowsPlane(): Flows {
    return this.#flows
  }

  get forgePlane(): ForgePlane {
    return this.#forge
  }

  /**
   * `ctx.agents`' engine: one read-only question from a Flow seat to another
   * agent, answered once in a hidden, ephemeral conversation the desk opens
   * and discards (`consult.ts`). Built on first use, like a plane a plugin
   * host reaches through its module setter.
   */
  get consultPlane(): ConsultPlane {
    this.#consult ??= new ConsultPlane({
      caller: (runtime, sessionId) => {
        const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
        if (!record) return null
        const checkout = this.#evidence.seats.latestKeptOf(runtime, sessionId)?.checkout ?? record.shellCheckout
        if (checkout) return { cwd: checkout.cwd, project: checkout.project }
        return record.session.cwd ? { cwd: record.session.cwd, project: null } : null
      },
      isConsult: (runtime, sessionId) => this.#consulting.has(sessionKey(runtimeId(runtime), makeSessionId(sessionId))),
      askingSeat: (runtime, sessionId) => this.#flows.askingSeat(runtime, sessionId),
      delegateOf: (runtime, sessionId) => this.#delegateOf(runtime, sessionId),
      seat: (id) => this.#evidence.seats.byId(id) ?? null,
      spendAsk: (run, seat, times) => this.#flows.spendAsk(run, seat, times),
      beforeDispatch: async (goal) => {
        const gate = await this.#intake.beforeDispatch(goal)
        return gate.ok ? { ok: true as const } : { ok: false as const, detail: gate.detail }
      },
      runtime: (id) => {
        const found = this.#runtimes.get(runtimeId(id))
        return found ? this.#infoOf(found) : null
      },
      open: async (agent, where, signal) => {
        const id = runtimeId(agent.runtime)
        this.#consultOpeningSeq += 1
        const opening = this.#consultOpeningSeq
        this.#consultOpenings.set(opening, id)
        // This opening holds back its runtime's announcements — its own, no
        // other runtime's — only until the ask's deadline and one cleanup
        // bound after it, never for as long as a stuck open takes: past that,
        // what it held is let through, whatever other openings started since,
        // and a consult that opens later may be seen until its discard removes it.
        let held = true
        let bound: unknown = null
        const release = (): void => {
          if (!held) return
          held = false
          this.#consultOpenings.delete(opening)
          this.#releaseConsultHeld(opening)
        }
        const expire = (): void => { bound = this.#consultSetTimer(release, CONSULT_CLEANUP_MS) }
        if (signal.aborted) expire()
        else signal.addEventListener('abort', expire, { once: true })
        try {
          const opened = await this.#openSeat(agent, {
            cwd: where.cwd, ...(where.project ? { project: where.project } : {}), title: 'Consult',
            ceiling: 'read', ephemeral: true, consult: true, withheldTools: ['ask_agent'],
          })
          // Opened after its hold was let go: its start may have reached a window, so its removal does too.
          if (!held) this.#consultsShown.add(sessionKey(runtimeId(opened.runtime), makeSessionId(opened.sessionId)))
          return { runtime: opened.runtime, sessionId: opened.sessionId, openedAt: Date.now() }
        } finally {
          signal.removeEventListener('abort', expire)
          if (bound !== null) this.#consultClearTimer(bound)
          release()
        }
      },
      holdRead: async (consult) => (await this.#holdSeat(consult.runtime, consult.sessionId, 'read')).ceiling.hold === 'held',
      ask: (consult, text, signal) => new Promise<Turn>((resolve, reject) => {
        const key = sessionKey(runtimeId(consult.runtime), makeSessionId(consult.sessionId))
        const stop = (): void => {
          this.#consultTurns.delete(key)
          signal.removeEventListener('abort', stop)
          // Best effort: the conversation is discarded next either way.
          this.options.computer?.engine.stop(JSON.stringify([String(consult.runtime), String(consult.sessionId)]))
          void this.#teamLive(runtimeId(consult.runtime), consult.sessionId).then((live) => live.interrupt()).catch(() => undefined)
          reject(signal.reason)
        }
        if (signal.aborted) { stop(); return }
        signal.addEventListener('abort', stop, { once: true })
        this.#consultTurns.set(key, (turn) => {
          this.#consultTurns.delete(key)
          signal.removeEventListener('abort', stop)
          resolve(turn)
        })
        // The ask's signal goes with the order: an ask withdrawn while the order waits sends nothing.
        this.#orderSeat(consult.runtime, consult.sessionId, text, undefined, signal).catch((error: unknown) => {
          if (!this.#consultTurns.has(key)) return
          this.#consultTurns.delete(key)
          signal.removeEventListener('abort', stop)
          reject(error)
        })
      }),
      discard: async (consult) => {
        const key = sessionKey(runtimeId(consult.runtime), makeSessionId(consult.sessionId))
        try {
          const left = await this.#discardSeat(runtimeId(consult.runtime), makeSessionId(consult.sessionId))
          return left ? left.kind : null
        } finally {
          this.#consultTurns.delete(key)
          this.#consulting.delete(key)
          this.#consultClosed(key)
          this.#consultsGone.add(key)
          if (this.#consultsGone.size > 256) this.#consultsGone.delete(this.#consultsGone.values().next().value!)
          this.#retireConsults()
        }
      },
      closed: (consult) => this.#consultClosed(sessionKey(runtimeId(consult.runtime), makeSessionId(consult.sessionId))),
      metered: (caller, consult) => this.#intake.consulted(caller, consult),
      meteredStart: (goal, meter, started) => this.#intake.consultStarted(goal, meter, started),
      usage: (consult, ended) => this.#consultUsage(consult, ended),
      meteredEnd: (goal, meter, ended, final) => this.#intake.consultEnded(goal, meter, ended, final),
      linkOpened: (seat, consult) => this.#evidence.seats.consultOpened({ seat, n: consult.n, runtime: consult.runtime, sessionId: consult.sessionId, openedAt: consult.openedAt }),
      linkClosed: (seat, consult, closedAt, usage) => this.#evidence.seats.consultClosed(
        { seat, n: consult.n, runtime: consult.runtime, sessionId: consult.sessionId, openedAt: consult.openedAt }, closedAt, consultUsageOf(usage),
      ),
      audit: (entry) => this.#audit.append({
        at: Date.now(), runtime: runtimeId(entry.runtime), sessionId: entry.sessionId, kind: 'consult',
        agent: entry.agent, outcome: entry.outcome, bytesIn: entry.bytesIn, bytesOut: entry.bytesOut, durationMs: entry.durationMs,
      }),
      log: (message, detail) => this.#logger.warn(message, { ...detail }),
      now: () => Date.now(),
      setTimer: (fire, ms) => this.#consultSetTimer(fire, ms),
      clearTimer: (timer) => this.#consultClearTimer(timer),
    })
    return this.#consult
  }

  #consultSetTimer(fire: () => void, ms: number): unknown {
    return this.options.consultTimers ? this.options.consultTimers.setTimer(fire, ms) : setTimeout(fire, ms).unref()
  }

  #consultClearTimer(timer: unknown): void {
    if (this.options.consultTimers) this.options.consultTimers.clearTimer(timer)
    else clearTimeout(timer as NodeJS.Timeout)
  }

  /**
   * What a consult spent, as its live conversation reports it, read before
   * it is discarded: an ephemeral conversation may leave nothing on disk.
   * The runtime's own dollar figure when it gives one; else its tokens at
   * the model's list price, an estimate; else a sample with no dollars,
   * which the meter reads as unknown. Null when it reported no usage at all.
   */
  #consultUsage(consult: OpenedConsult, ended: number): UsageSample | null {
    const record = this.registry.get(runtimeId(consult.runtime), makeSessionId(consult.sessionId))
    const usage = record?.session.usage
    if (!record || !usage) return null
    const id = `consult:${consult.runtime}:${consult.sessionId}`
    const total = usage.total
    const exact = (value: number): { readonly value: number; readonly quality: 'exact' } => ({ value: Math.max(0, value), quality: 'exact' })
    const cacheWrite = total.cacheWriteTokens
    const dollars = usage.cost && usage.cost.currency === 'USD' && Number.isFinite(usage.cost.amount) && usage.cost.amount >= 0 ? usage.cost.amount : null
    const sample: UsageSample = {
      key: id,
      source: { id, runtime: consult.runtime, kind: 'transcript', label: 'Consult', observedAt: ended, checkedAt: ended, stale: false, problem: null },
      runtime: consult.runtime, sessionId: consult.sessionId, turnId: null, requestId: null, project: null,
      model: record.session.settings?.model ?? null, from: consult.openedAt, to: ended, scope: 'session', includesChildren: null,
      input: exact(total.inputTokens - total.cachedInputTokens - (cacheWrite ?? 0)),
      output: exact(total.outputTokens),
      cacheRead: exact(total.cachedInputTokens),
      // A runtime that does not report cache writes is priced as writing none: an estimate either way.
      cacheWrite: cacheWrite === undefined ? { value: 0, quality: 'estimate' } : exact(cacheWrite),
      usd: dollars === null ? { value: null, quality: 'unknown' } : { value: dollars, quality: 'exact' },
      moneyBasis: dollars === null ? 'unknown' : 'vendorMetered',
    }
    return dollars === null ? this.#ledgerService.price(sample) : sample
  }

  /**
   * Plugin tools a conversation is not offered, by bare name: `ask_agent`
   * for everything but a live Flow seat whose role says `ask:` — a person's
   * own chat (Q5), a consult (depth 1), an unknown caller. The tool gateway's
   * list reads it per caller; the tool's call-time check is the lock that
   * holds whatever a list said. Only that seat's limits are read, as only
   * they can narrow whom it may ask: every other caller's list is the same
   * whatever they say, so a read of them that fails takes nobody else's down.
   */
  withheldTools(who?: { readonly runtime: string; readonly sessionId: string }): readonly string[] {
    if (!who) return ['ask_agent']
    if (this.#consulting.has(sessionKey(runtimeId(who.runtime), makeSessionId(who.sessionId)))) return ['ask_agent']
    const asking = this.#flows.askingSeat(who.runtime, who.sessionId)
    if (!asking?.ask) return ['ask_agent']
    return withheldFor([], this.#delegateOf(who.runtime, who.sessionId), asking.ask.seats.map((one) => one.runtime))
  }

  /**
   * Whom a conversation's limits let it ask, as the desk tools' gate reads them (`#gateGrantOf`), never the row alone: a
   * conversation whose limits cannot be read to the top (`pending`) delegates to nobody, as the gate refuses its tools until they
   * can be, and one with no limits at all leaves its role's list as it is. A grant can only narrow that list.
   */
  #delegateOf(runtime: string, sessionId: string): 'any' | readonly string[] {
    const limits = this.#gateGrantOf(runtime, sessionId)
    if (limits.kind === 'pending') return []
    return limits.kind === 'grant' ? limits.grant.delegate : 'any'
  }

  /** The gate every desk-tool call passes before it reaches its plugin. */
  get ceilingGate(): CeilingGate {
    return this.#ceilingGate
  }

  /**
   * Phase 12's local approval store. Exposed the same way `ceilingGate` is —
   * a real, host-owned service a caller outside `HostContext` (the tool
   * gateway's own wiring, a future approval wire method) reaches directly,
   * rather than a second copy of its logic.
   */
  get attachmentTrust(): AttachmentTrust {
    return this.#attachmentTrust
  }

  /** Phase 12's frozen Seat attachments, for the same reason `attachmentTrust` is exposed. */
  get attachmentsPlane(): AttachmentsPlane {
    return this.#attachments
  }

  /** Task 1's catalog for one Agent, over this desk's runtimes and Library home — the one resolution every attachment surface shares. */
  async #attachmentDeclarations(entry: AgentEntry, root: string): ReturnType<typeof resolveAttachmentDeclarations> {
    return resolveAttachmentDeclarations(entry, root, await this.#inventoryAgents(), this.options.libraryHome ?? homedir())
  }

  /** What this runtime build can do with a Seat's attachments — unsupported until it is actually measured. */
  #attachmentSupport(subject: PlaneAttachmentSubject): AttachmentSupport {
    const runtime = this.#runtimes.get(subject.runtime as RuntimeId)
    return (
      runtime?.info.attachments ?? {
        runtime: subject.runtime,
        build: subject.build,
        skills: 'unsupported',
        mcp: 'unsupported',
        suppressUnapproved: false,
        reason: `${runtime?.info.presentation.name ?? 'This agent'} has not been measured against phase 12’s attachment contract.`,
      }
    )
  }

  /** Aborted at quit: the gateway hands it to every MCP exchange it starts for a Seat. */
  get attachmentSignal(): AbortSignal {
    return this.#attachmentAbort.signal
  }

  /** Where every server a Seat reaches runs: host-owned, under machine state — see `AttachmentGatewayHost`. */
  get attachmentRunDirectory(): string {
    return join(this.#state.directory, 'attachments', 'run')
  }

  /** Registers teardown that must run when this desk quits — before anything it depends on is gone. */
  onDispose(disposer: () => Promise<void> | void): void {
    this.#disposers.push(disposer)
  }

  /**
   * A reopen of a conversation whose latest kept Seat froze attachments: the
   * frozen filter, revalidated for this runtime build (`AttachmentsPlane
   * .reapply`). `null` for a plain conversation, one seated before phase 12,
   * or a restored Seat — none of which has a filter to re-apply.
   */
  async #reopenAttachments(runtime: AgentRuntime, id: SessionId): Promise<ReopenedSeat | null> {
    const seat = this.#evidence.seats.latestKeptOf(runtime.info.id, id)
    if (!seat) return null
    const prepared = await this.#attachments.reapply(seat, { build: runtime.info.version ?? '' })
    if (prepared) return { seat, prepared }
    const refusal = await this.#unreadableFilter(seat)
    if (refusal) throw new Error(refusal)
    return null
  }

  /**
   * Why a Seat with no readable frozen filter may not be reopened or forked,
   * or null when it simply never carried one. That is the plain path — a Seat
   * that never declared anything — only when nothing says otherwise: a frozen
   * file there but unreadable, or receipts with no filter beside them, mean a
   * damaged record; no record at all while its Agent now declares skills or
   * servers means the conversation predates attachments. Either way it fails
   * closed rather than open on the agent's own defaults.
   */
  async #unreadableFilter(seat: SeatRecord): Promise<string | null> {
    if (await this.#attachments.lostFilter(seat.id)) {
      return 'This conversation’s record of its Agent’s approved attachments is missing or damaged, so it is not reopened or forked on the agent’s own defaults. Seat the Agent again to carry them.'
    }
    const declares = await this.#agentDeclaresAttachments(seat)
    // Only for a Seat still kept: a reopen or a fork would put it back to work on the agent's defaults (review P3-3 on #940).
    if (declares === 'unreadable' && seat.closed === null) {
      return 'This conversation was seated as an Agent whose file can no longer be read, and it kept no record of what that Agent approved — so it is not reopened or forked on the agent’s own defaults. Seat an Agent again.'
    }
    if (declares) {
      return 'This conversation was seated before Agents carried attachments, and its Agent now declares skills or servers this conversation never loaded — so it is not reopened or forked on the agent’s own defaults. Seat the Agent afresh to carry them.'
    }
    return null
  }

  /**
   * Whether the Agent a Seat was seated as declares any skill or server today
   * — or `'unreadable'` when it was seated as an Agent whose file is gone or
   * will not parse, so nobody can say (#895). Read as "it might": with no
   * frozen filter and no receipt, a crash right after the session opened
   * would otherwise let the reopen go ahead unfiltered.
   */
  async #agentDeclaresAttachments(seat: SeatRecord): Promise<boolean | 'unreadable'> {
    if (!seat.agent) return false
    const entry = await this.#agents.read(seat.agent.id, seat.checkout.project ?? undefined).catch(() => null)
    const definition = entry?.definition
    if (!definition) return 'unreadable'
    return definition.skills.length > 0 || definition.mcp.length > 0
  }

  /**
   * Reads what the reopened conversation actually loaded, appends it as the
   * Seat's next epoch. The caller records the Seat beside the session only
   * after admitting and upserting its registry entry. A
   * failure closes the reopened handle rather than leave it running on a
   * filter nobody could record.
   */
  async #finishReopen(runtime: AgentRuntime, live: AgentSession, reopened: ReopenedSeat, authority?: OpenAuthority, priorLive = false, openedAtStart?: number, ownsHandle?: (live: AgentSession) => boolean, withhold?: () => void): Promise<void> {
    const check = () => { if (authority && !authority.current()) throw new OpenUnavailableError() }
    try {
      const receipt = await receiptFrom(runtime, live.id, reopened.prepared.input.key, { reopen: reopened.prepared, seatKeys: this.#attachments.keysOf(reopened.seat.id) })
      check()
      await this.#attachments.record(reopened.seat, reopened.prepared, receipt, check)
      check()
    } catch (error) {
      check()
      const currentRecord = this.registry.get(runtime.info.id, live.id)
      if (authority && (priorLive || currentRecord?.live && currentRecord.live !== live || this.registry.opens(runtime.info.id, live.id).opened !== openedAtStart || ownsHandle?.(live) !== true || !authority.exclusive())) {
        withhold?.()
        const record = currentRecord
        if (!priorLive && record?.live === live) { record.live = null; record.detached = true }
        throw new Error(`This conversation's approved attachments could not be re-applied: ${error instanceof Error ? error.message : String(error)}`)
      }
      const failure = new Error(
        `This conversation's approved attachments could not be re-applied, so it was closed: ${error instanceof Error ? error.message : String(error)}`,
      )
      authority?.closeFailure(failure)
      await this.#letGo(runtime.info.id, live.id, live)
      throw failure
    }
  }

  /**
   * A read of a conversation whose Seat carries — or should carry — a filter,
   * when it is not live here: never a bare `readSession`, which over ACP is a
   * `session/load` with no filter, and an agent may start its ambient and
   * project servers the moment a session opens, turn or no turn.
   *
   * Served from the transcript this host kept (rule 3: the host keeps its
   * own). When it kept none, the conversation is opened the one way it may
   * be — on its frozen, revalidated filter, through the same reopen a resume
   * takes, refused exactly as that reopen refuses. `null` for a conversation
   * that is live here already (it opened on its filter), or whose Seat never
   * carried one: the ordinary read serves those.
   */
  async #scopedRead(runtime: AgentRuntime, id: SessionId, allowReopen = true, check: () => void = () => {}): Promise<Session | null> {
    check()
    if (this.registry.get(runtime.info.id, id)?.live) return null
    // Being reopened right now, on its filter: the reopen's own read of what
    // it just opened is an ordinary one (the runtime holds it live, filtered).
    if (this.#reattaching.has(`${runtime.info.id}\u0000${id}`)) return null
    const seat = this.#evidence.seats.latestKeptOf(runtime.info.id, id)
    if (!seat) return null
    const carries = await this.#carriesFilter(seat, 'read')
    check()
    if (!carries) return null
    const kept = await this.#transcripts.recover(runtime.info.id, id)
    check()
    // A phone read or reply preload must not reopen a filtered conversation just to recover its body.
    if (!allowReopen) {
      if (kept) return { ...kept, deskCopy: true }
      throw new Error('This conversation has no retained transcript. Open it on the desk to read it.')
    }
    const source = await this.#sourceState(runtime, id)
    check()
    if (kept && (!source || source.kind !== 'changed')) return { ...kept, ...(source ? { deskCopy: source.kind === 'gone' } : {}) }
    try {
      const live = await this.#liveFor(runtime.info.id, id)
      check()
      const raw = await runtime.readSession(live.id)
      check()
      const advancedWithoutUsage = await this.#gateReplayRead(runtime, raw, check)
      check()
      const replayed = this.registry.get(runtime.info.id, live.id)
      if (replayed?.transcriptIncomplete) return this.#pendingTranscriptView(replayed)
      this.#admitFirstReadBase(raw)
      const enriched = await this.#transcripts.enrichForRefresh(raw)
      check()
      this.#clearAdvancedReplayUsage(runtime.info.id, live.id, advancedWithoutUsage)
      if (source) return this.#cacheRead(enriched.session, source.source, enriched.base, check)
      const stable = this.#preserveReadRecency(enriched.session)
      this.#transcripts.rememberReadBase(stable, enriched.base)
      return stable
    } catch (error) {
      check()
      if (this.#transcripts.hasProtectedChanges(runtime.info.id, id)) throw error
      if (kept && source) return { ...kept, deskCopy: true }
      throw error
    }
  }

  /**
   * Whether a Seat carries — or should carry — a filter: a frozen one, a lost
   * one, or an Agent that now declares attachments. For a `reopen` of a Seat
   * still kept, an Agent file that can no longer be read counts too, so the
   * reopen goes the scoped way and is refused there (`#unreadableFilter`). A
   * `read` of an old conversation never counts it: reading it stays possible
   * (review P3-3 on #940).
   */
  async #carriesFilter(seat: SeatRecord, purpose: 'read' | 'reopen'): Promise<boolean> {
    if ((await this.#attachments.frozen(seat.id)) || (await this.#attachments.lostFilter(seat.id))) return true
    const declares = await this.#agentDeclaresAttachments(seat)
    return declares === true || (declares === 'unreadable' && purpose === 'reopen' && seat.closed === null)
  }

  /** A read for the host's own bookkeeping — the same rule as a client's: a filtered Seat's conversation is never opened unfiltered. */
  async #hostRead(runtime: AgentRuntime, id: SessionId): Promise<Session> {
    const finishRead = this.#beginHistoryRead(runtime.info.id, id)
    try { return (await this.#scopedRead(runtime, id)) ?? await runtime.readSession(id) }
    finally { finishRead() }
  }

  /** Why a fork of this conversation is refused, or null: a fork would run with no filter, and a fork is not the Seat. */
  async #forkRefusal(runtime: RuntimeId, id: SessionId): Promise<string | null> {
    const seat = this.#evidence.seats.latestKeptOf(runtime, id)
    if (!seat) return null
    if (await this.#attachments.frozen(seat.id)) {
      return 'This conversation carries an Agent’s approved attachments, and a fork of it would run without them. Seat the Agent again instead.'
    }
    // The same checks a reopen makes: a record that cannot be read back is
    // no licence to run a copy of the conversation unfiltered.
    return this.#unreadableFilter(seat)
  }

  readonly #ceilingGate = new CeilingGate({
    refused: (call, reason) => this.#forge.refuseTool(call.tool, call.args, { runtime: String(call.scope.runtime), sessionId: String(call.scope.sessionId) }, reason, call.startedAt),
    rootOf: (runtime, sessionId) => this.#rootOf(runtime, sessionId),
    ceilingOf: (runtime, sessionId) => this.#ceilingOf(runtime, sessionId),
    closedOf: (runtime, sessionId) => this.#unfinalizedFor(runtime, sessionId)
      ? 'This conversation is still completing its reopen.'
      : this.#closedConsultRefusal(runtime, sessionId),
    causeOf: (runtime, sessionId, turnId) => this.#causeOf(runtime, sessionId, turnId),
    nameOf: (runtime, sessionId) => this.#conversationName(runtime, sessionId),
    say: (runtime, sessionId, text) => void this.#say(runtime, sessionId, text),
    askPerson: (runtime, sessionId, question) => this.#askPerson(runtime, sessionId, question),
    embargoOf: (runtime, sessionId) => this.#findings?.embargoOf(runtime, sessionId) ?? null,
    grantOf: (runtime, sessionId) => this.#gateGrantOf(runtime, sessionId),
    whenPlaced: async (runtime, sessionId, timeoutMs) => {
      const deadline = Date.now() + (this.options.holdWaitMs ?? timeoutMs)
      for (;;) {
        if (this.#gateGrantOf(runtime, sessionId).kind !== 'pending') return true
        if (Date.now() >= deadline) return false
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
    },
    // Where the desk runs this conversation's tools: the one answer `#shellWorkspace` gives the kernel, so that a limit on folders is
    // judged where the tool is and not where the conversation was opened. That root is a real, full path (`shellRoot` reads it so),
    // and a desk with no project open has none. It does not catch: the desk failing to say is the gate's to read as none, and to refuse.
    // Asking has effects: `#shellWorkspace` recovers a placement and writes `shellCheckout` on the conversation's record, as it does
    // when a tool runs. The gate asks only where a limit on folders has to judge the call, and once each time it is judged.
    workspaceOf: async (runtime, sessionId) => {
      const admitted = await this.#shellWorkspace({ runtime: runtimeId(runtime), sessionId: makeSessionId(sessionId) })
      return (typeof admitted === 'string' ? admitted : admitted?.root) ?? null
    },
  })

  /** A reported child conversation to the conversation that delegated it. */
  readonly #delegatedBy = new Map<SessionKey, { readonly runtime: string; readonly sessionId: string }>()
  /** A bounded association was lost, so an otherwise unknown caller is unsafe. */
  readonly #delegationUncertainRuntimes = new Set<string>()

  /** The resolver's view of the host's stores: one store per kind, read on demand. */
  readonly #grantPort: GrantPort = {
    consult: (at) => this.#consultOf(at.runtime, at.sessionId) !== null || this.#hiddenConsult(sessionKey(runtimeId(at.runtime), makeSessionId(at.sessionId))),
    seat: (at) => this.#seatGrantOf(at.runtime, at.sessionId),
    flowSeat: (at) => {
      const seat = this.#flows.seatOf(at.runtime, at.sessionId)
      return seat ? ceilingOfPermission(seat.permission) : null
    },
    row: (at) => this.#sessionIndex.conversations.grant({ runtime: runtimeId(at.runtime), sessionId: makeSessionId(at.sessionId) }),
    // A persisted edge first. A registered conversation never takes the in-memory `#delegatedBy` here: that is today's
    // rule (`#rootOf` returns a registered child as its own root), kept so Seats with no stored grant are unchanged.
    parent: (at) => {
      const id = { runtime: runtimeId(at.runtime), sessionId: makeSessionId(at.sessionId) }
      const edge = this.#sessionIndex.conversations.parentOf(id.runtime, id.sessionId)
      if (edge) return { runtime: String(edge.runtime), sessionId: String(edge.sessionId) }
      if (this.registry.get(id.runtime, id.sessionId)) return null
      return this.#delegatedBy.get(sessionKey(id.runtime, id.sessionId)) ?? null
    },
    registered: (at) => this.registry.get(runtimeId(at.runtime), makeSessionId(at.sessionId)) !== undefined,
    narrowsAny: (runtime) =>
      this.#sessionIndex.conversations.grantedIn(runtimeId(runtime)).some((at) => !!this.registry.get(at.runtime, at.sessionId)?.live) ||
      this.registry.all().some((record) => String(record.session.runtime) === runtime && !!record.live &&
        isNarrowed(this.#seatGrantOf(runtime, String(record.session.id))?.grant ?? null)),
    // Unlike `narrowsAny`, whether or not the conversation that holds it is live: a chain cut short of its top may have one above.
    grantedIn: (runtime) => this.#sessionIndex.conversations.grantedIn(runtimeId(runtime)).length > 0 || this.#anySeatGrant(runtime),
    // Only where a grant is stored (nothing stored, nothing to wait for), and then only a live conversation: one that holds a stored
    // limit that narrows, or that the resolver cannot read to its top. A live conversation is read as any registered one is, so this never
    // asks the resolver about a caller nobody placed, and does not ask itself.
    mayLimitUnplaced: (runtime) =>
      this.#grantPort.grantedIn(runtime) &&
      (this.#grantPort.narrowsAny(runtime) ||
        this.registry.all().some((record) => String(record.session.runtime) === runtime && !!record.live &&
          resolveGrant(this.#grantPort, { runtime, sessionId: String(record.session.id) }).kind === 'pending')),
  }

  /**
   * What the Seat a conversation holds says of it, for the resolver: the registry's `SeatedAs` when the desk has the
   * conversation seated as an Agent, otherwise the latest Seat this desk kept for it on the ledger. A Seat no Agent
   * holds (a flow's runtime Seat) has no `SeatedAs`, and neither has one the registry does not hold, but its line can
   * still carry a grant, and that grant is read as written: an absent one is no limit, one that cannot be read (`null`
   * included) is the narrowest, never none. A Seat that carries a grant is read for it whether or not it names a ceiling.
   */
  #seatGrantOf(runtime: string, sessionId: string): { readonly grant: CapabilityGrant | null; readonly level: CeilingLevel } | null {
    const seated = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))?.seatedAs
    if (seated) {
      if (!seated.ceiling && seated.grant === undefined) return null
      return { grant: seated.grant ?? null, level: seated.ceiling?.level ?? 'read' }
    }
    const kept = this.#evidence.seats.latestKeptOf(runtime, sessionId)
    if (kept === null || kept.grant === undefined) return null
    return { grant: parseGrant(kept.grant) ?? UNREADABLE_GRANT, level: kept.ceiling?.level ?? 'read' }
  }

  /**
   * Whether the Seat of any conversation of this runtime carries a grant, as `#seatGrantOf` reads each: the conversations the
   * registry holds, live or not, and those the ledger has a Seat line for, which the desk may not hold at all. A Seat the desk
   * has let go (its line is closed: its conversation was deleted, or the seating that kept it ended) is history, and what it
   * carried is no grant stored here: it limits no conversation of anyone, so it does not make an unplaced one pending. That
   * conversation, if the desk still holds it, is held to the Seat's grant all the same (`#seatGrantOf` does not ask).
   * A Seat passed over leaves the registry with its conversation, and never had a line to read.
   */
  #anySeatGrant(runtime: string): boolean {
    const ids = new Set<string>()
    for (const record of this.registry.all()) if (String(record.session.runtime) === runtime) ids.add(String(record.session.id))
    for (const seat of this.#evidence.seats.all()) if (seat.session.runtime === runtime) ids.add(seat.session.sessionId)
    for (const id of ids) {
      if (this.#evidence.seats.latestKeptOf(runtime, id)?.closed) continue
      if (this.#seatGrantOf(runtime, id)?.grant) return true
    }
    return false
  }

  /** A runtime epoch cannot vouch for the children its predecessor reported. */
  #invalidateDelegations(runtime: RuntimeId): void {
    const id = String(runtime)
    for (const key of this.#delegatedBy.keys()) {
      if (String(splitSessionKey(key).runtime) === id) this.#delegatedBy.delete(key)
    }
    this.#delegationUncertainRuntimes.add(id)
  }

  readonly #messageTurns = new Map<string, TurnCause>()
  readonly #pendingCauses = new Map<string, TurnCause>()
  /** Explicit direct person turns accepted after a particular Seat closed. */
  readonly #retiredPersonTurns = new Map<string, { readonly seat: string; readonly owner: SessionRecord; readonly nonce: string; waitingForStart: boolean }>()
  /** Remember this Host's turn IDs even if conversation history is truncated. Null means too many to prove uniqueness. */
  #seenTurnIds = new WeakMap<SessionRecord, Set<string> | null>()

  #clearPersonTurnMarkers(runtime: string, sessionId: string): void {
    for (const [key, marker] of this.#retiredPersonTurns) {
      if (String(marker.owner.runtime) === runtime && String(marker.owner.session.id) === sessionId) this.#retiredPersonTurns.delete(key)
    }
  }

  #retiredPersonSeat(record: SessionRecord): string | null {
    if (this.#disposed || !record.live || this.registry.get(record.runtime, record.session.id) !== record) return null
    const seat = this.#evidence.seats.latestKeptOf(String(record.runtime), String(record.session.id))
    return seat?.board && seat.closed && !seat.restored ? seat.id : null
  }

  #retiredPersonFence(scope: { readonly runtime?: string; readonly sessionId?: string; readonly turnId?: string; readonly signal?: AbortSignal }): string | null {
    if (!scope.runtime || !scope.sessionId || !scope.turnId || scope.signal?.aborted) return null
    const record = this.registry.get(runtimeId(scope.runtime), makeSessionId(scope.sessionId))
    if (!record || ![...record.running].some(turn => String(turn) === scope.turnId)) return null
    const seat = this.#evidence.seats.latestKeptOf(scope.runtime, scope.sessionId)
    const key = this.#turnKey(scope.runtime, scope.sessionId, scope.turnId)
    const marker = this.#retiredPersonTurns.get(key)
    return !this.#disposed && seat?.board && seat.closed && !seat.restored && marker?.owner === record && marker.seat === seat.id ? JSON.stringify([key, seat.id, marker.nonce]) : null
  }

  #messageCause(from: TeamSender): TurnCause {
    const root = this.#rootOf(String(from.runtime), from.sessionId)
    const sender = root ?? { runtime: String(from.runtime), sessionId: from.sessionId }
    // The sender is held to what the gate holds a caller to (`#gateGrantOf`): a helper to its own limits and to the conversation that
    // started it, whichever is narrower. One whose root cannot be confirmed is held to nothing the desk can read.
    const held: GrantResolution = root === null ? { kind: 'pending' } : this.#gateGrantOf(String(from.runtime), from.sessionId)
    return {
      kind: 'message', from, ceiling: this.#messageCeilingOf(sender, held),
      // What the sender may change goes with the message, as what it may do already does. One that cannot be read to its top
      // may change nothing, as it is read everywhere else.
      grant: held.kind === 'grant' ? held.grant : held.kind === 'pending' ? UNREADABLE_GRANT : null,
    }
  }

  /**
   * The level a message carries from its sender: the one that holds the sender at the gate, which is the ceiling of the conversation
   * it is rooted in and the level of the grant it resolves to, the narrower of the two. A helper held to a row narrower than the
   * conversation that started it carries its own, not the conversation's. A sender that cannot be read to its top is taken to read, as
   * its grant is taken to change nothing. A level lowered here is only asked, as nothing proved it (`#levelHoldOf`).
   */
  #messageCeilingOf(root: At, held: GrantResolution): SeatCeiling | null {
    const ceiling = this.#ceilingOf(root.runtime, root.sessionId)
    const level: CeilingLevel | null = held.kind === 'pending' ? 'read'
      : held.kind === 'grant' && held.grant.level !== 'any' ? (ceiling ? narrower(ceiling.level, held.grant.level) : held.grant.level)
      : null
    return level === null || level === ceiling?.level ? ceiling : { level, hold: 'asked' }
  }

  #turnKey(runtime: string, sessionId: string, turnId: string): string {
    return JSON.stringify([runtime, sessionId, turnId])
  }

  #noteTurnCause(key: string, cause: TurnCause): void {
    this.#messageTurns.set(key, cause)
    if (this.#messageTurns.size > 2000) {
      const oldest = this.#messageTurns.keys().next().value
      if (oldest !== undefined) this.#messageTurns.delete(oldest)
    }
  }

  async #startTurn(runtime: RuntimeId, sessionId: string, from: TeamSender | null, send: () => Promise<TurnId>): Promise<void> {
    const key = String(sessionKey(runtime, makeSessionId(sessionId)))
    if (!from) {
      await send()
      return
    }
    const cause = this.#messageCause(from)
    this.#pendingCauses.set(key, cause)
    try {
      const turn = await send()
      this.#noteTurnCause(this.#turnKey(String(runtime), sessionId, String(turn)), cause)
    } finally {
      if (this.#pendingCauses.get(key) === cause) this.#pendingCauses.delete(key)
    }
  }

  #markRunningTurn(runtime: RuntimeId, sessionId: string, cause: TurnCause): void {
    const turn = [...(this.registry.get(runtime, makeSessionId(sessionId))?.running ?? [])].at(-1)
    if (turn !== undefined) this.#noteTurnCause(this.#turnKey(String(runtime), sessionId, String(turn)), cause)
  }

  #causeOf(runtime: string, sessionId: string, turnId?: string): TurnCause {
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    if (!record) return PERSON
    const running = [...record.running].map(String)
    const turn = turnId !== undefined && running.includes(turnId) ? turnId : running.at(-1)
    if (turn === undefined) return PERSON
    return this.#messageTurns.get(this.#turnKey(runtime, sessionId, turn)) ?? PERSON
  }

  readonly #heldAnswers = new Map<string, {
    runtime: string
    sessionId: string
    answer: (answer: 'allowed' | 'standing' | 'refused' | 'unanswered', resolution?: ApprovalResolution) => void
  }>()
  readonly #heldOptions = new Map<string, readonly string[]>()
  /** Recent Stop settlements: a delayed runtime reply cannot replace abandonment. */
  readonly #abandonedApprovals = new Set<string>()

  #conversationName(runtime: string, sessionId: string): string {
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    return (
      this.#team.nameOf(runtime, sessionId) ??
      record?.seatedAs?.name ??
      this.#names.nameOf(runtimeId(runtime), makeSessionId(sessionId)) ??
      record?.session.title ??
      this.#runtimes.get(runtimeId(runtime))?.info.presentation.name ??
      runtime
    )
  }

  /** Only an active host-owned conversation can lend authority to a computer tool. */
  computerInvocation(scope: ScopeQuery): ComputerInvocation | undefined {
    if (this.#disposed || scope.runtime === undefined || scope.sessionId === undefined) return undefined
    const record = this.registry.get(scope.runtime, scope.sessionId)
    if (!record?.live || record.running.size === 0) return undefined
    const turnLifetime = `${scope.runtime}\u0000${scope.sessionId}`
    const epoch = this.#computerTurns.get(turnLifetime)
    if (!epoch || !record.running.has(epoch.turnId) || scope.turnId !== undefined && epoch.turnId !== scope.turnId) return undefined
    const agentName = this.#runtimes.get(scope.runtime)?.info.presentation.name
    if (!agentName) return undefined
    const live = record.live
    return { conversationId: JSON.stringify([String(scope.runtime), String(scope.sessionId)]), agentName,
      isActive: () => !this.#disposed && record.live === live && record.running.has(epoch.turnId) && this.#computerTurns.get(turnLifetime) === epoch,
    }
  }

  async approveComputer(input: { conversationId: string; app: ComputerApp; tier: ComputerTier; signal?: AbortSignal }): Promise<'allowed' | 'denied' | 'unanswered'> {
    const [runtime, sessionId] = JSON.parse(input.conversationId) as [string, string]
    const scope = { runtime: runtimeId(runtime), sessionId: makeSessionId(sessionId) }
    if (!this.computerInvocation(scope)) return 'unanswered'
    const tier = input.tier === 'view' ? 'View only' : input.tier === 'click' ? 'Click only' : 'Full'
    const limits = input.tier === 'view' ? 'Use the browser tools for web pages. This grant allows viewing only.' : input.tier === 'click' ? 'Left clicks and scrolling only. Menu commands, dragging, typing, keys and modifier clicks are refused.' : 'This agent can see and operate this app on your Mac.'
    const answer = await this.#askHeld(runtime, sessionId, {
      gateway: true,
      summary: `Allow computer use of ${input.app.name}?`,
      reason: `${limits} Access lasts for this conversation.`,
      facts: [{ label: 'App', value: input.app.bundleId }, { label: 'Access', value: tier }],
      options: [{ id: HELD_ALLOW, label: 'Allow for this conversation', intent: 'approve' }, { id: HELD_REFUSE, label: 'Deny', intent: 'deny' }],
    }, undefined, input.signal)
    if (!this.computerInvocation(scope)) return 'unanswered'
    return answer === 'allowed' ? 'allowed' : answer === 'refused' ? 'denied' : 'unanswered'
  }

  async stopComputerUse(conversationId: string): Promise<void> {
    if (!this.options.computer?.engine.stopOwner(conversationId)) return
    // A phone holds the lease as `phone:<device>`: losing it ends the phone's session, and there is no turn to interrupt.
    if (conversationId.startsWith('phone:')) return
    const [runtime, sessionId] = JSON.parse(conversationId) as [string, string]
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    await record?.live?.interrupt().catch(() => {})
  }

  async #askPerson(runtime: string, sessionId: string, question: HeldQuestion): Promise<'allowed' | 'refused' | 'unanswered'> {
    // A turn record can outlive an eventless close. Only a live handle may
    // ask the person for a new tool approval.
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    if (!record?.live) return 'unanswered'
    const answer = await this.#askHeld(runtime, sessionId, question)
    return answer === 'standing' ? 'refused' : answer
  }

  async #askHeld(runtime: string, sessionId: string, question: HeldQuestion, gatewayWaitMs?: number, signal?: AbortSignal): Promise<'allowed' | 'standing' | 'refused' | 'unanswered'> {
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    if (!record || this.#disposed) return 'unanswered'
    if (signal?.aborted) return 'unanswered'
    const id = makeApprovalId(`held-${randomBytes(6).toString('hex')}`)
    const turnId = [...record.running].at(-1)
    const approval: Approval = {
      id,
      sessionId: record.session.id,
      ...(turnId !== undefined ? { turnId } : {}),
      requestedAt: Date.now(),
      type: 'permission',
      summary: question.summary,
      reason: question.reason,
      ...(question.facts ? { facts: question.facts } : {}),
      ...(question.gateway ? { gateway: true } : {}),
      options: question.options ?? [
        { id: HELD_ALLOW, label: 'Allow it once', intent: 'approve' },
        { id: HELD_REFUSE, label: 'Refuse', intent: 'deny' },
      ],
    }
    const key = approvalKey(runtime, sessionId, id)
    this.#heldOptions.set(key, approval.options.map(option => option.id))
    const requested: AgentEvent = { type: 'approval/requested', approval }
    this.#audit.record(record.runtime, requested, () => record.session.cwd)
    this.registry.apply(record.runtime, requested)
    this.#push({ method: 'event', params: { runtime: record.runtime, event: requested } })
    const waitMs = gatewayWaitMs ?? this.options.heldWaitMs ?? waitFor(String(record.runtime), HELD_WAIT_SEC) * 1000
    return new Promise<'allowed' | 'standing' | 'refused' | 'unanswered'>((resolve) => {
      const abort = () => answer('unanswered')
      const answer = (said: 'allowed' | 'standing' | 'refused' | 'unanswered', resolution?: ApprovalResolution): void => {
        if (!this.#heldAnswers.delete(key)) return
        this.#heldOptions.delete(key)
        signal?.removeEventListener('abort', abort)
        clearTimeout(timer)
        if (record.approvals.has(String(id))) this.#onEvent(record.runtime, {
          type: 'approval/resolved',
          sessionId: record.session.id,
          approvalId: id,
          resolution: resolution ?? (said === 'unanswered'
            ? { outcome: 'timedOut' }
            : { outcome: 'decided', decision: { type: 'option', optionId: said === 'allowed' ? HELD_ALLOW : said === 'standing' ? (approval.options.some(option => option.id === 'own') ? 'own' : 'standing') : HELD_REFUSE } }),
        })
        resolve(said)
      }
      const timer = setTimeout(() => answer('unanswered'), waitMs)
      this.#heldAnswers.set(key, { runtime, sessionId, answer })
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  }

  /**
   * A person's answer to a question its wait already stopped. The turn that
   * asked is over, and answering the agent's own request now would put the
   * answer into a turn nobody is in: the Seat hears it instead in a turn of
   * its own, handed over by its run (`Flows.answerQuestion`). Right before
   * that turn is sent, the old request is closed with its agent and the
   * question withdrawn — as answered, with the person's answer, never as a
   * refusal: a refusal would hold the Seat's messages to its teammates for
   * the whole turn that carries the answer. An answer no run is waiting for
   * any more is refused rather than sent into the turn that is over; the
   * same answer sent twice is delivered once and succeeds both times.
   * Anything else is not this path's: a live question, a permission, a
   * dismissal.
   */
  async #answerStoppedQuestion(runtime: string, sessionId: string, approvalId: string, decision: ApprovalDecision, onDelivering?: () => void): Promise<boolean> {
    if (decision.type !== 'answers') return false
    const once = approvalKey(runtime, sessionId, approvalId)
    const inFlight = this.#lateAnswers.get(once)
    if (inFlight) { onDelivering?.(); return inFlight }
    if (this.#lateAnswered.has(once)) return true
    if (!this.#questions.expired(questionKey(runtime, sessionId), approvalId)) return false
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    const approval = record?.approvals.get(approvalId)
    if (!record || approval?.type !== 'userInput') return false
    /* Its turn is still live — the answer landed between the run stopping and
       the turn being interrupted, or the interrupt never took: the answer
       goes into that turn, as it always could, and the run it stopped goes on.
       The claim is made now, before awaiting the run's serialized resume,
       which can sit behind the stop: made after it, the stop had already
       finished and its interrupt cut the turn the answer was going into (#998). */
    if (approval.turnId !== undefined && record.running.has(approval.turnId)) {
      this.#questions.answering(questionKey(runtime, sessionId), approvalId)
      try {
        await this.#flows.answeredInTurn(runtime, sessionId)
      } catch (error) {
        // The answer never reached the run: let the stop interrupt the turn
        // rather than leave it live on a question its run has stopped on.
        this.#questions.unclaim(questionKey(runtime, sessionId), approvalId)
        throw error
      }
      return false
    }
    const words = questionWords(approval, decision)
    if (words === null) throw new Error('Choose an answer before sending it.')
    const settle = async (): Promise<void> => {
      onDelivering?.()
      this.#settlingAnswers.set(once, decision)
      await record.live?.respondToApproval(approval.id, { type: 'cancel' }).catch((error: unknown) => {
        this.#logger.warn('a stopped question could not be closed with its agent', { runtime, sessionId, error: error instanceof Error ? error.message : String(error) })
      })
      // An agent that no longer held the request withdraws nothing: the desk's own copy is withdrawn here, and every window told.
      if (record.approvals.has(approvalId)) {
        this.#onEvent(record.runtime, {
          type: 'approval/resolved',
          sessionId: record.session.id,
          approvalId: approval.id,
          resolution: { outcome: 'decided', decision: { type: 'cancel' } },
        })
      }
      this.#settlingAnswers.delete(once)
    }
    const delivering = (async (): Promise<boolean> => {
      /* Fail closed: the turn that asked is over, so an answer handed to the
         agent's own request now would be heard by nobody. */
      if (!await this.#flows.answerQuestion(runtime, sessionId, words, settle)) {
        throw Object.assign(new Error('The turn that asked this was stopped, and its run is no longer waiting on the answer. Say it in that conversation instead, or dismiss the question.'), { approvalNotDelivered: true })
      }
      this.#lateAnswered.add(once)
      if (this.#lateAnswered.size > 200) this.#lateAnswered.delete(this.#lateAnswered.values().next().value!)
      return true
    })()
    this.#lateAnswers.set(once, delivering)
    try {
      return await delivering
    } finally {
      this.#lateAnswers.delete(once)
    }
  }

  #answerHeld(runtime: string, sessionId: string, approvalId: string, decision: ApprovalDecision, onDelivering?: () => void): boolean {
    const held = this.#heldAnswers.get(approvalKey(runtime, sessionId, approvalId))
    if (!held || !this.registry.hasApproval(runtimeId(runtime), makeSessionId(sessionId), makeApprovalId(approvalId))) return false
    if (decision.type === 'option' && !this.#heldOptions.get(approvalKey(runtime, sessionId, approvalId))?.includes(decision.optionId)) return false
    onDelivering?.()
    held.answer(decision.type === 'option' && decision.optionId === HELD_ALLOW ? 'allowed' : decision.type === 'option' && (decision.optionId === 'standing' || decision.optionId === 'own') ? 'standing' : 'refused')
    return true
  }

  #settleHeld(runtime: string, sessionId?: string): void {
    for (const held of this.#heldAnswers.values()) {
      if (held.runtime === runtime && (sessionId === undefined || held.sessionId === sessionId)) {
        held.answer('unanswered', { outcome: 'abandoned', reason: 'The conversation closed before anyone answered.' })
      }
    }
  }

  #noteDelegation(runtime: RuntimeId, event: AgentEvent): void {
    if (event.type !== 'item/started' && event.type !== 'item/completed') return
    if (event.item.type !== 'subagent') return
    const root = this.#rootOf(String(runtime), String(event.sessionId))
    if (root === null) this.#delegationUncertainRuntimes.add(String(runtime))
    // A consult's child is the consult's, registered or not, however deep: held as it is, apart from the bounded map below.
    const consult = this.#consultOf(String(runtime), String(event.sessionId))
    // A helper of a conversation with a stored grant keeps that grant across a restart: its edge is written down.
    const above = resolveGrant(this.#grantPort, { runtime: String(runtime), sessionId: String(event.sessionId) })
    const keepsEdge = above.kind === 'grant' && above.stored
    for (const member of event.item.members) {
      if (!member.sessionId || member.sessionId === String(event.sessionId)) continue
      if (consult !== null) this.#joinConsult(sessionKey(runtime, makeSessionId(member.sessionId)), consult)
      if (root !== null) this.#delegatedBy.set(sessionKey(runtime, makeSessionId(member.sessionId)), root)
      // The id is the agent's word, and the edge is written down for good and read before anything else. A conversation the
      // desk already holds under that id is its own, with a place nobody here gave it, so only a helper no conversation
      // holds is placed under its parent: the edge is for a conversation not yet announced.
      if (!this.registry.get(runtime, makeSessionId(member.sessionId))) {
        const helper = { runtime, sessionId: makeSessionId(member.sessionId) }
        const reporter = { runtime, sessionId: event.sessionId }
        const written = keepsEdge && this.#sessionIndex.conversations.noteParent(helper, reporter)
        // A helper's first place stands, so one that already has another is not moved: it is held to this conversation as well.
        if (!written) this.#holdToReporter(helper, reporter, above)
      }
      if (this.#delegatedBy.size > 2000) {
        const oldest = this.#delegatedBy.keys().next().value
        if (oldest !== undefined) {
          this.#delegatedBy.delete(oldest)
          this.#delegationUncertainRuntimes.add(String(splitSessionKey(oldest).runtime))
        }
      }
    }
  }

  /**
   * What a conversation that reports a helper holds it to when the helper is already placed under another conversation. A helper's
   * first place stands, whatever wrote it (an earlier report, a restore), so it is not moved: the helper is held to this conversation
   * as well, as a `carried` row of its own, met with the one it has and audited as a set is. A helper
   * held to a place alone could be held to more than the conversation that started it is, and a row can only narrow it. The limits
   * are what the conversation leaves a helper when it is deleted (`limitsLeftToHelpers`): the ones it stores, as it reads them, or
   * the narrowest there are when it cannot be read to its top; none when it stores nothing, and then nothing is written.
   *
   * A helper under no place is left as it is: it is held through what the desk remembers of who started it, and given its place
   * when the conversation that started it stores a limit. One already under this conversation is held to what it holds through
   * its place, and a row of its own would say it twice. What is owed is read first: a conversation that stores no limit leaves a
   * helper nothing, wherever the helper is placed, so the store is not asked.
   */
  #holdToReporter(helper: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, reporter: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, held: GrantResolution): void {
    const owed = limitsLeftToHelpers(held)
    if (owed === null) return
    const placed = this.#sessionIndex.conversations.parentOf(helper.runtime, helper.sessionId)
    if (placed === null || (placed.runtime === reporter.runtime && placed.sessionId === reporter.sessionId)) return
    this.#storeCarried(helper, owed)
  }

  #rootOf(runtime: string, sessionId: string): Conversation | null {
    let at: Conversation = { runtime, sessionId }
    const seen = new Set<string>()
    for (let depth = 0; depth < 8; depth += 1) {
      if (this.registry.get(runtimeId(at.runtime), makeSessionId(at.sessionId))) return at
      const key = sessionKey(runtimeId(at.runtime), makeSessionId(at.sessionId))
      if (seen.has(key)) return null
      seen.add(key)
      const parent = this.#delegatedBy.get(key)
      if (!parent) return this.#delegationUncertainRuntimes.has(runtime) ? null : at
      at = parent
    }
    return this.registry.get(runtimeId(at.runtime), makeSessionId(at.sessionId)) ? at : null
  }

  /**
   * The consult this conversation is, or descends from, by its session key:
   * the family the desk recorded as it delegated, or — for a child reported
   * before its parent was known as the consult's — the delegation chain.
   */
  #consultOf(runtime: string, sessionId: string): string | null {
    let key: string = sessionKey(runtimeId(runtime), makeSessionId(sessionId))
    for (let depth = 0; depth <= 8; depth += 1) {
      const consult = this.#consultFamily.get(key)
      if (consult !== undefined) return consult
      const parent = this.#delegatedBy.get(key as SessionKey)
      if (!parent) return null
      key = sessionKey(runtimeId(parent.runtime), makeSessionId(parent.sessionId))
    }
    return null
  }

  /** A new consult opened on this session key: an incarnation of its own, whatever an earlier consult on the same id left. */
  #beginConsult(key: string): string {
    this.#consultIncarnations += 1
    const incarnation = `${key}\u0000${this.#consultIncarnations}`
    this.#consultMembers.set(incarnation, { root: key, keys: new Set() })
    this.#joinConsult(key, incarnation)
    return incarnation
  }

  #joinConsult(key: string, incarnation: string): void {
    const was = this.#consultFamily.get(key)
    if (was === incarnation) return
    if (was !== undefined) this.#consultMembers.get(was)?.keys.delete(key)
    this.#consultFamily.set(key, incarnation)
    this.#consultMembers.get(incarnation)?.keys.add(key)
  }

  /**
   * A conversation the desk opens or registers anew on an id a closed
   * consult once had: it is not that consult, so it leaves the consult's
   * family rather than inheriting its refusal. A live consult's members are
   * never touched.
   */
  #leaveClosedConsult(key: string): void {
    const incarnation = this.#consultFamily.get(key)
    if (incarnation === undefined || !(this.#consultsClosed.has(incarnation) || this.#consultsRetired.has(incarnation))) return
    this.#consultFamily.delete(key)
    this.#consultMembers.get(incarnation)?.keys.delete(key)
  }

  /** The consult on this session key has ended: from now on nothing of it, or of its family, is admitted. */
  #consultClosed(key: string): void {
    const incarnation = this.#consultFamily.get(key)
    if (incarnation !== undefined && this.#consultMembers.get(incarnation)?.root === key) this.#consultsClosed.add(incarnation)
  }

  /**
   * Closed consults none of whose family is still a live conversation here
   * are retired: still refused, among the last `CONSULT_RETIRED_KEPT`. The
   * oldest beyond that is forgotten; a runtime on which it had a child the
   * desk never held is marked uncertain, as an evicted delegation is, so a
   * late call from that child is refused rather than read as a stranger's.
   * A live consult is never retired or forgotten.
   */
  #retireConsults(): void {
    for (const incarnation of this.#consultsClosed) {
      const family = this.#consultMembers.get(incarnation)
      if (!family) { this.#consultsClosed.delete(incarnation); continue }
      const live = [...family.keys].some((key) => {
        const { runtime, id } = splitSessionKey(key as SessionKey)
        return this.registry.get(runtime, id) !== undefined
      })
      if (live) continue
      this.#consultsClosed.delete(incarnation)
      this.#consultsRetired.add(incarnation)
    }
    while (this.#consultsRetired.size > (this.options.consultsRetiredKept ?? CONSULT_RETIRED_KEPT)) {
      const oldest = this.#consultsRetired.values().next().value!
      this.#consultsRetired.delete(oldest)
      const family = this.#consultMembers.get(oldest)
      this.#consultMembers.delete(oldest)
      for (const key of family?.keys ?? []) {
        if (this.#consultFamily.get(key) !== oldest) continue
        this.#consultFamily.delete(key)
        this.#consultsShown.delete(key)
        if (key !== family!.root) this.#delegationUncertainRuntimes.add(String(splitSessionKey(key as SessionKey).runtime))
      }
    }
  }

  /** Why a call from a consult that has closed, or from anything it handed work to, is refused; null otherwise. */
  #closedConsultRefusal(runtime: string, sessionId: string): string | null {
    const consult = this.#consultOf(runtime, sessionId)
    return consult !== null && (this.#consultsClosed.has(consult) || this.#consultsRetired.has(consult)) ? CONSULT_CLOSED_REFUSAL : null
  }

  /**
   * The Agent or live-flow ceiling governing this conversation. A consult is
   * held at read by the desk itself for its whole life, whatever its
   * adapter's settings say: it has no Agent and no Flow seat — and so is
   * every conversation it handed work to, registered or not, however deep,
   * since the gate asks the ceiling of whichever conversation it resolved as
   * the root.
   */
  #ceilingOf(runtime: string, sessionId: string): SeatCeiling | null {
    const at = { runtime, sessionId }
    const resolution = this.#heldBy(at)
    // `pending` says that what lies above may narrow what was read, not that nothing holds the conversation. A consult, a Seat
    // and a Flow seat keep what they were opened with, as they did before a grant could be stored, so that is what the gate is
    // told of them; any other conversation has no ceiling until what lies above is read. Reading `pending` as the narrowest is
    // not decided here.
    const held = resolution.kind === 'pending' ? this.#openedAndRow(at) : resolution.kind === 'grant' ? resolution : null
    if (held === null || held.grant.level === 'any') return null
    return { level: held.grant.level, hold: this.#levelHoldOf(runtime, sessionId, held.source, held.grant.level) }
  }

  /**
   * What a Seat, a Flow seat or a consult was opened with, met with the row stored for that conversation when there is one: its own
   * limits, whatever lies above it. Read when its chain cannot be read to its top, so that a row a person stored for it still
   * narrows what it was opened with, as it does when the chain can be read. The source stays the one it was opened with.
   */
  #openedAndRow(at: At): { readonly grant: CapabilityGrant; readonly source: GrantSource } | null {
    const opened = openedGrant(this.#grantPort, at)
    if (opened === null) return null
    const row = this.#grantPort.row(at)
    return { grant: row ? meet(opened.grant, row.grant) : opened.grant, source: opened.source }
  }

  /**
   * Whether the desk has no place for a caller: it is not a conversation the desk holds, nobody reported it as a helper, and it is not
   * known as a consult or a Seat, which keep what they were opened with. A place that is only written down (an edge a restored list
   * left, or a row stored under its name) says where it was once recorded, not who holds it now, and what lies above it may narrow it,
   * so such a caller is unplaced until its conversation reports it. Only where something could lie above it: what started a helper
   * is a conversation that is live, so it is only where a live conversation of the runtime holds a limit or cannot be read to its
   * top (`mayLimitUnplaced`). Where none does, the caller is read as the resolver reads any, by the place and the row it has, and a
   * helper of a conversation with no limit is held to none, as it was before a limit could be stored.
   */
  #unplaced(at: At): boolean {
    return !this.registry.get(runtimeId(at.runtime), makeSessionId(at.sessionId)) &&
      !this.#delegatedBy.has(sessionKey(runtimeId(at.runtime), makeSessionId(at.sessionId))) &&
      openedGrant(this.#grantPort, at) === null &&
      this.#grantPort.mayLimitUnplaced(at.runtime)
  }

  /** What a caller is held to as the desk can tell it: `pending` for one it has no place for, else what the resolver reads. */
  #heldBy(at: At): GrantResolution {
    return this.#unplaced(at) ? { kind: 'pending' } : resolveGrant(this.#grantPort, at)
  }

  /**
   * What the desk tools' gate holds a caller to: the grant it resolves to, met with the grant of the conversation it was
   * delegated from (`#rootOf`). A helper's place is an edge written down, and the edge may name a conversation that holds more
   * than the one that started the helper. So what the desk remembers of who started it is read as well, and the narrower of the
   * two stands; a helper is never held to more than the conversation it works for. Unplaced on either side is unplaced, as the
   * gate waits for either. A conversation that is its own root is held to its own, which nothing above it can widen.
   */
  #gateGrantOf(runtime: string, sessionId: string): GrantResolution {
    const own = this.#heldBy({ runtime, sessionId })
    const root = this.#rootOf(runtime, sessionId)
    if (root === null || (root.runtime === runtime && root.sessionId === sessionId)) return own
    const above = this.#heldBy(root)
    if (own.kind === 'pending' || above.kind === 'pending') return { kind: 'pending' }
    if (above.kind === 'none') return own
    if (own.kind === 'none') return above
    // Its limits are the narrower of the two; how they got there is the root's, whose limits they are.
    return { kind: 'grant', grant: meet(own.grant, above.grant), source: above.source, stored: own.stored || above.stored }
  }

  /**
   * Whether a person's limits narrow this conversation, so that nothing may answer for them: what a conversation is told when it
   * opens (an agent that answers its own requests stops doing so) and what turns Allow away. Read as the gate reads it
   * (`#gateGrantOf`), met with the conversation it works for, and only what was stored counts: a Seat or a consult keeps the
   * limits it was opened with, which no person stored, and is held to them by the gate as it always was. One whose limits cannot
   * be read to the top (`pending`) is held, never stood down: it may be narrowed by what lies above it.
   */
  #storedNarrowed(runtime: RuntimeId, id: SessionId): boolean {
    return this.#storedLimits(runtime, id) !== null
  }

  /**
   * The limits `#storedNarrowed` found, for what is told of them, and null where none narrow the conversation: a chain that cannot be
   * read to its top (`pending`) is returned as it is, and says nothing of what lies above it.
   */
  #storedLimits(runtime: RuntimeId, id: SessionId): GrantResolution | null {
    const limits = this.#gateGrantOf(String(runtime), String(id))
    return limits.kind === 'pending' || limits.kind === 'grant' && limits.stored && isNarrowed(limits.grant) ? limits : null
  }

  /**
   * The folders an open of a conversation tells its agent that it may change (`SessionOptions.grantWrite`): the write list of the
   * limits a person stored for it, as the gate reads them (`#storedLimits`); an empty list where those limits leave writes alone while
   * something else is narrowed, which says that no list narrows them and makes an agent forget the one it was last given; and nothing
   * where no limits are stored, where they cannot be read, or where the list they hold names no folder at all (writes nowhere, which
   * is no way of saying that none is limited). Such a conversation is held as narrowed (`#narrowedOrHeld`) and is told no list, so
   * what its agent reads back of it is asked and never held. It says this at every open that reopens a conversation, whatever the
   * caller sent, and an agent that is told nothing is left on the list it was last given only while the host says limits narrow it.
   */
  #writeListAtOpen(runtime: RuntimeId, id: SessionId): { readonly grantWrite?: readonly string[] } {
    try {
      const limits = this.#storedLimits(runtime, id)
      if (limits?.kind !== 'grant') return {}
      if (limits.grant.write === 'any') return { grantWrite: [] }
      return limits.grant.write.length ? { grantWrite: limits.grant.write } : {}
    } catch (error) {
      this.#logger.warn('the folders a conversation may change could not be read, so its agent was told none', { runtime: String(runtime), session: String(id), error: describeError(error) })
      return {}
    }
  }

  /**
   * What `#storedNarrowed` says, and narrowed where it cannot be read: a conversation whose limits cannot be read is never stood down,
   * and whatever asks must not fail for it after what a person asked for was stored.
   */
  #narrowedOrHeld(runtime: RuntimeId, id: SessionId): boolean {
    try {
      return this.#storedNarrowed(runtime, id)
    } catch (error) {
      this.#logger.warn('what limits a conversation could not be read, so it is held as narrowed', { runtime: String(runtime), session: String(id), error: describeError(error) })
      return true
    }
  }

  /**
   * What an open of a conversation hands its runtime to say whether limits narrow it (`SessionOptions.narrowed`), as it begins. A
   * handle the conversation has that is open is told it in this same tick, as the host tells one whenever what is stored changes:
   * an open reaches its runtime after awaits, in which a set may come between, so a runtime puts that word on a handle it opens from
   * nothing and leaves a live one standing on what it was last told. A request that comes while the open is under way is then the
   * person's, whichever writer stored the limits, and whether or not it told anybody.
   */
  #narrowedAtOpen(runtime: RuntimeId, id: SessionId): boolean {
    const live = this.registry.get(runtime, id)?.live
    return live ? this.#standNarrowed(runtime, id, live).narrowed : this.#narrowedOrHeld(runtime, id)
  }

  /**
   * Tells a handle whether limits a person stored narrow its conversation, as the host reads them now, and says what it told. An agent
   * that answers its own requests when it is on Allow stands as it is told, and works nothing out of its own: the host says it at every
   * open, and again whenever what is stored changes, so that a mark is never left that nothing stores, and a conversation that is
   * narrowed is never left unmarked (`#holdOpened`, `#standLiveNarrowed`). A lift is not a turn back to Allow: what it was on is gone.
   * A conversation that is narrowed and asking has that remembered where it was on Allow (a choice that is not written down yet would
   * land after the limits), or has Allow saved for it from before: the saved choice would otherwise bring Allow back by itself, at
   * the next start, once the limits are gone. Nothing is written for a conversation that has no Allow saved and was not on it, so
   * telling is not a write.
   *
   * A handle that cannot be told that limits narrow it may go on answering for the person, and is not left open: it is closed as one
   * whose agent will not go back to asking is (`#closeUnasked`). The close is started here and not waited on, and handed back as
   * `closing` for an open to fail with its reason: a caller that waits on it says so (`waited`), and is not also told in the
   * conversation, which a close nobody waits on is. A handle that cannot be told the limits are gone is left as it is, asking, which
   * is the safe way for it to be wrong. Nothing here awaits or throws: it runs inside the call that stored what it says, whose own
   * failure would otherwise unstore it, and one handle's failure leaves every other to be told.
   */
  #standNarrowed(runtime: RuntimeId, id: SessionId, live: AgentSession, authority?: OpenAuthority, waited = false): { readonly narrowed: boolean; readonly closing: Promise<never> | null } {
    const narrowed = this.#narrowedOrHeld(runtime, id)
    if (!live.standNarrowed) return { narrowed, closing: null }
    const approvals = () => live.options().find((option) => option.id === HOST_APPROVALS_OPTION_ID)?.currentValue
    let onAllow = false
    try {
      onAllow = approvals() === 'allow'
      live.standNarrowed(narrowed)
    } catch (error) {
      this.#logger.warn('a conversation could not be told whether its limits narrow it', { runtime: String(runtime), session: String(id), error: describeError(error) })
      if (!narrowed) return { narrowed, closing: null }
      const closing = this.#closeUnasked(runtime, id, live, error, { ...(authority ? { authority } : {}), why: 'tell', say: !waited })
      // Nothing waits on it here, and a failure of it is what an open waits on to fail with; never an unhandled one.
      void closing.catch(() => undefined)
      return { narrowed, closing }
    }
    try {
      const now = approvals()
      const ended = onAllow && now !== 'allow'
      const saved = now === 'ask' && this.#lastPicks.of(runtime, id)?.picks[HOST_APPROVALS_OPTION_ID] === 'allow'
      if (narrowed && (ended || saved)) this.#rememberApprovals(runtime, id)
    } catch (error) {
      this.#logger.warn('what a conversation was set to could not be remembered as asking', { runtime: String(runtime), session: String(id), error: describeError(error) })
    }
    return { narrowed, closing: null }
  }

  /**
   * Tells every conversation that is open what is stored for it now: what a set, a clear or a restore wrote may narrow or free more
   * than the conversation it was written for, since a conversation with no row of its own is held by the one it is recorded under. A
   * handle that cannot be told is not read for. Runs in the same tick as the write it follows, with nothing awaited between: one that
   * could not be told that limits narrow it is being closed (`#standNarrowed`), and the rest are told all the same.
   */
  #standLiveNarrowed(): void {
    for (const record of this.registry.all()) {
      if (record.live?.standNarrowed) this.#standNarrowed(record.runtime, record.session.id, record.live)
    }
  }

  /**
   * Whether the merge checks (`mergeFence`, `mergeAuthority`, `mergeStep`) may take this conversation for a merger: it is held at
   * `merge` by the grant it resolves to, and only by that. A chain that cannot be read to its top (`pending`) is not one: what
   * lies above may lower the level, and a merge cannot be taken back. `#ceilingOf` still answers a Seat, a Flow seat or a
   * consult with what it was opened with when its chain reads pending, which is for the gate's other levels, and is read
   * nowhere here.
   */
  #holdsMerge(runtime: string, sessionId: string): boolean {
    const resolution = resolveGrant(this.#grantPort, { runtime, sessionId })
    return resolution.kind === 'grant' && resolution.grant.level === 'merge'
  }

  /**
   * The last hold of each stored grant, by the handle it was read back on, with the grant it was run for. What one handle was set
   * to proves nothing of the one that replaces it, so an entry is found only through the handle that is live now, and the hold is
   * run again at every open (`#holdOpened`). Never persisted.
   */
  readonly #grantHolds = new WeakMap<AgentSession, { readonly grant: CapabilityGrant; readonly hold: GrantHold }>()

  /**
   * The settings a conversation's limits hold, by conversation: the options its runtime names for a dimension that was read back as
   * `held`, as proved on the handle it has now. A person's change of one of them is refused (`assertOptionChange`). A dimension that
   * was only asked, or that an unfinished call on the handle left unsettled, names none: nothing is kept from the person on a claim
   * nothing proved. It is kept and dropped with `#grantHolds` (`#keepHold`, `#dropHold`), and read only while the handle the
   * conversation has now has its hold kept there: what one handle was proved to hold says nothing of the one that replaces it.
   * Never persisted.
   */
  readonly #grantHeldOptions = new Map<string, ReadonlySet<string>>()

  /** Keeps what a hold proved of a handle, and the settings it proved held, for the conversation if it is the handle it has now. */
  #keepHold(runtime: RuntimeId, id: SessionId, live: AgentSession, grant: CapabilityGrant, hold: GrantHold): void {
    this.#grantHolds.set(live, { grant, hold })
    if (this.registry.get(runtime, id)?.live !== live) return
    const controls = this.#controlsFor(runtime, grant)
    this.#grantHeldOptions.set(String(sessionKey(runtime, id)), new Set<string>([
      ...(hold.level?.ceiling.hold === 'held' && controls.ceiling ? controls.ceiling.settings.map((setting) => setting.option) : []),
      ...(hold.write?.hold === 'held' && controls.write ? controls.write.settings.map((setting) => setting.option) : []),
    ]))
  }

  /**
   * Drops what was kept of a handle, and of the conversation's held settings with it. A handle that is gone has no say over the one
   * that replaced it: the settings are dropped only if `on` is the handle the conversation has now, or it has none.
   */
  #dropHold(runtime: RuntimeId, id: SessionId, on: AgentSession | null): void {
    if (on) this.#grantHolds.delete(on)
    const current = this.registry.get(runtime, id)?.live
    if (!on || !current || current === on) this.#grantHeldOptions.delete(String(sessionKey(runtime, id)))
  }

  /** The end of the last attempt queued on each live handle, by the handle: what `#holdingOn` makes the next wait for. Never persisted. */
  readonly #holding = new WeakMap<AgentSession, Promise<void>>()

  /**
   * What each handle's agent has not yet answered of the calls a hold, or a put-back, gave up on, by the handle: `calls` of them are
   * outstanding, and `epoch` counts those that have ended at last. A call that was given up on goes on, and an agent can apply a
   * write before it replies, so while one is outstanding nothing a hold reads back of that handle is known to be where it stays, and
   * neither is what a hold read that was running when one ended. A handle that is replaced starts clean: what its agent was not
   * asked of the new one says nothing of it. A call that is never answered is outstanding for as long as the handle is live, which
   * keeps every hold on it only asked. Never persisted.
   */
  readonly #abandoned = new WeakMap<AgentSession, { calls: number; epoch: number }>()

  #abandonedOn(on: AgentSession): { calls: number; epoch: number } {
    let state = this.#abandoned.get(on)
    if (!state) {
      state = { calls: 0, epoch: 0 }
      this.#abandoned.set(on, state)
    }
    return state
  }

  /**
   * Runs `attempt` once every attempt queued before it on `handle` has ended, however it ended: one that fails leaves the next its
   * turn. A hold sets the controls of a handle and reads them back, and what it read proves the handle only until another sets
   * them: two that overlapped would each be right when it read and wrong once the other had set, and whichever the runtime answered
   * last would be what is published, not the one asked last. So an attempt is whole before the next begins (the controls set, read
   * back, and what is proved of them kept and stored), and the last published is the last asked. A conversation with no handle
   * has no controls to share and takes no turn. An attempt that never ends holds up the ones behind it.
   */
  #holdingOn<T>(handle: AgentSession | null, attempt: () => Promise<T>): Promise<T> {
    if (!handle) return attempt()
    const turn = (this.#holding.get(handle) ?? Promise.resolve()).then(attempt)
    this.#holding.set(handle, turn.then(() => undefined, () => undefined))
    return turn
  }

  /** The hold of the handle a conversation has now, with the grant it was run for; none for a conversation that has no handle or was never held. */
  #heldOn(runtime: string, sessionId: string): { readonly grant: CapabilityGrant; readonly hold: GrantHold } | undefined {
    const live = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))?.live
    return live ? this.#grantHolds.get(live) : undefined
  }

  /**
   * How the level is held: a consult by the desk itself, a Seat only at the level its record proved, as that record says, and
   * a stored grant only at the level its runtime was read back at, on the handle it has now. `held` is the proof of one level:
   * a grant that lowers a Seat, and a conversation above it that does, leave a level nothing proved, which is only asked.
   * Anything else is asked.
   */
  #levelHoldOf(runtime: string, sessionId: string, source: GrantSource, level: CeilingLevel): 'held' | 'asked' {
    if (source === 'consult') return 'held'
    // What a hold proved was run for a conversation's own row, so it is claimed for that row, and for what it comes to be held by
    // instead (a Seat it became, a conversation above it) only as far as that says the same, which a Seat's record does.
    if (source === 'person' || source === 'carried') {
      const proved = this.#heldOn(runtime, sessionId)?.hold.level
      return proved?.ceiling.hold === 'held' && proved.ceiling.level === level ? 'held' : 'asked'
    }
    const proved = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))?.seatedAs?.ceiling
    return proved?.hold === 'held' && proved.level === level ? 'held' : 'asked'
  }

  /** What a person sees of a conversation's grant, and whether a window may offer to change it: only where `#setGrant` would take one. */
  #grantViewOf(runtime: string, sessionId: string): GrantView {
    const resolution = resolveGrant(this.#grantPort, { runtime, sessionId })
    if (resolution.kind === 'pending') return { grant: null, source: 'none', editable: false, pending: true, dims: {} }
    const found = this.#grantableRecord(runtimeId(runtime), makeSessionId(sessionId))
    const mine = resolution.kind === 'none' || resolution.source === 'person' || resolution.source === 'carried'
    // A person limits a conversation to folders it works in, so one the host has no folder for has nothing to offer, and the
    // window is told why. What is offered is read as `#workFolders` reads it: the folders the host gave it, never what its agent says.
    // Limits it already stores may be lifted whatever folders it has, since a clear names none: a conversation held to limits it has no
    // folder for, a helper that was left a deleted conversation's, is offered the clear and nothing to choose from.
    const works = typeof found === 'string' || !mine ? null : this.#workFoldersNow(found)
    const choosable = works !== null && works.length > 0
    const clearable = works !== null && resolution.kind === 'grant'
    const editable = choosable || clearable
    const choice = works === null ? {} : choosable ? { folders: works } : clearable ? { folders: [] } : { reason: NO_WORK_FOLDER }
    if (resolution.kind === 'none') return { grant: null, source: 'none', editable, ...choice, pending: false, dims: {} }
    // A dimension is claimed only for the limit it was proved for: what a conversation above lowers or narrows, below what was
    // held, was never set on this agent, and is only asked. A hold was run for a conversation's own row, so it is claimed for what
    // that row says and nothing else: not for a Seat's list that happens to be the same one, nor for what a conversation above says.
    const held = resolution.source === 'person' || resolution.source === 'carried' ? this.#heldOn(runtime, sessionId) : undefined
    const dims = {
      ...(held?.hold.level && held.hold.level.ceiling.level === resolution.grant.level
        ? { level: { hold: held.hold.level.ceiling.hold, how: held.hold.level.how, why: held.hold.level.why } }
        : {}),
      ...(held?.hold.write && sameFolders(held.grant.write, resolution.grant.write) ? { write: held.hold.write } : {}),
    }
    return { grant: resolution.grant, source: resolution.source, editable, ...choice, pending: false, dims }
  }

  /**
   * Whether a conversation keeps the limits it was opened with, so that nobody sets or changes them for it: a Seat (an Agent's, a
   * Flow's, or one the ledger keeps, whose grant the resolver reads in its place) and a consult. A person who meets one of its limits
   * is told that, and not where a conversation's limits are changed, which a Seat has no such place for.
   */
  #keepsItsLimits(runtime: RuntimeId, id: SessionId): boolean {
    return !!this.registry.get(runtime, id)?.seatedAs || this.#grantPort.seat({ runtime: String(runtime), sessionId: String(id) }) !== null ||
      this.#flows.seatOf(String(runtime), String(id)) !== null || this.#consultOf(String(runtime), String(id)) !== null
  }

  /**
   * A change of a conversation's folders, made under the turn a set of limits is held under. A set holds first and stores after, so a
   * patch judged before the set had its turn would find no limits stored and move the folders of a handle the hold was running on:
   * the hold would prove folders the handle no longer has. It is judged again when it has its turn, with the limits as stored by then
   * and the folders as the handle has them, and applied inside it, so that the next hold proves the handle as it is after. A
   * conversation that stores limits, and has no handle, is turned away without opening it. The handle is the one the conversation
   * has when the change has its turn: where it has another by then, the change is queued on that one instead (`MOVED`, as a set is).
   */
  async #changeFolders(at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, patch: Readonly<Record<string, unknown>>, apply: (live: AgentSession) => Promise<void>): Promise<void> {
    const { runtime, sessionId: id } = at
    const turnedAway = (live: AgentSession | null | undefined): void => {
      if (this.#storedNarrowed(runtime, id) && movesFolders(patch, live?.settings() ?? this.registry.get(runtime, id)?.session.settings)) {
        throw new Error(this.#keepsItsLimits(runtime, id) ? SEAT_LIMITS_HOLD_FOLDERS : LIMITS_HOLD_FOLDERS)
      }
    }
    // Before anything is opened for it: a conversation is not reopened only to be refused.
    turnedAway(this.registry.get(runtime, id)?.live)
    for (;;) {
      const live = await this.#liveFor(runtime, id)
      const done = await this.#holdingOn(live, async () => {
        if (this.registry.get(runtime, id)?.live !== live) return MOVED
        turnedAway(live)
        await apply(live)
        return undefined
      })
      if (done !== MOVED) return
    }
  }

  /**
   * The conversation a person may set a grant on, or the sentence that says why not. `#setGrant` refuses with it and
   * `#grantViewOf` reports `editable` from it, so a window is never offered a change the host turns away: a conversation
   * the desk does not hold has nothing to change, a Seat (an Agent's, a Flow's, or one the ledger keeps) and a consult
   * keep the limits they were opened with, and a retired segment of a switched conversation, or one being switched, takes
   * no setting at all.
   */
  #grantableRecord(runtime: RuntimeId, id: SessionId): SessionRecord | string {
    const record = this.registry.get(runtime, id)
    if (!record) return 'There is no such conversation on this desk.'
    // A Seat keeps the grant it was opened with, wherever the desk reads that from: the registry's `SeatedAs`, or the
    // ledger line of a Seat no Agent holds, whose grant the resolver reads in its place.
    if (this.#keepsItsLimits(runtime, id)) return 'A seat keeps the limits it was opened with.'
    try { this.#assertSegmentWritable({ runtime, sessionId: id }) } catch (error) { return error instanceof Error ? error.message : String(error) }
    return record
  }

  /**
   * The folders a conversation works in as real paths, as the host itself knows them: the folder it opened the conversation in
   * (the index's record of it, else the one it was handed when it opened it again: `#openedIn`), the repositories of its
   * project the host gave it (`rootsGiven`, judged against the project's links), and the folders a caller asked for when it
   * opened, opened again or branched it (`#askedFolders`). Not the working folder the registry holds, nor the folders the agent
   * says it works in (`settings.workspaceRoots`): an agent that announces itself again takes either where it likes, and can
   * announce the whole disk, so what it says of itself is no ground for a limit to be set within. A conversation the host has
   * no folder for, because it did not open it, has none, so a grant that names folders is refused for it. One that is not
   * there holds nothing, so it is left out rather than read as the spelling it was given.
   */
  async #workFolders(record: SessionRecord): Promise<string[]> {
    const real = await Promise.all(this.#workFolderNames(record).map(async (folder) => {
      if (!folder || !isAbsolute(folder)) return null
      try { return await realpath(folder) } catch { return null }
    }))
    return real.filter((folder): folder is string => folder !== null)
  }

  /** The folders `#workFolders` reads, as they were handed or recorded: the one it was opened in first, then those the host gave it and those asked for. */
  #workFolderNames(record: SessionRecord): ReadonlyArray<string | undefined> {
    const key = sessionKey(record.runtime, record.session.id)
    const opened = this.#sessionIndex.folder(record.runtime, record.session.id)?.binding.path ?? this.#openedIn.get(key)
    return [opened, ...record.rootsGiven, ...(this.#askedFolders.get(key) ?? [])]
  }

  /**
   * What `#workFolders` reads, at once and each folder once, for a view that is built where nothing can wait: the folders a person
   * may choose from. The same folders, read the same way (a link followed, a folder that is not there left out), so that each folder
   * this lists is one `#realGrant` finds among the folders the conversation works in.
   */
  #workFoldersNow(record: SessionRecord): string[] {
    const real = this.#workFolderNames(record).map((folder) => {
      if (!folder || !isAbsolute(folder)) return null
      try { return realpathSync.native(folder) } catch { return null }
    })
    return [...new Set(real.filter((folder): folder is string => folder !== null))]
  }

  /**
   * The grant with every folder it names as the real path it is: a link and a `..` are followed, so the list the host
   * stores is the one a later check compares real paths against. A folder named by a relative path, one that does not
   * exist and one that is a file are refused, and so is one outside the folders the conversation works in, compared as
   * real paths on both sides: a link that leads out of them is outside them, and a folder whose name merely begins with
   * theirs is not within them.
   */
  async #realGrant(grant: CapabilityGrant, record: SessionRecord): Promise<CapabilityGrant> {
    if (grant.write === 'any') return grant
    const works = await this.#workFolders(record)
    // A list that names a folder, for a conversation that works in none: nothing it names can be one of them, and "outside the
    // folders it works in" would say there are some. A list that names none needs none.
    if (works.length === 0 && grant.write.length > 0) throw new Error(NO_WORK_FOLDER)
    const real = await Promise.all(grant.write.map(async (path) => {
      // Before the disk is asked: `realpath` reads a relative path against the host's own working folder, which names a
      // folder nobody chose, and a different one wherever the host was started.
      if (!isAbsolute(path)) throw new Error(`Choose folders by their full path: ${path} is not one.`)
      let resolved: string
      try { resolved = await realpath(path) } catch { throw new Error(`Choose folders that exist: ${path} does not.`) }
      let folder: boolean
      try { folder = (await stat(resolved)).isDirectory() } catch { folder = false }
      if (!folder) throw new Error(`Choose folders that exist: ${path} is not a folder.`)
      if (!works.some((work) => pathWithin(work, resolved))) throw new Error(`Choose folders this conversation works in: ${path} is outside them.`)
      return resolved
    }))
    return parseGrant({ ...grant, write: real }) ?? UNREADABLE_GRANT
  }

  /**
   * A person's set of limits, one at a time on the handle the conversation has: a set that is asked while another is still being
   * held waits for it, a clear too, so that what is published is what was asked last (`#holdingOn`). The handle is the one the
   * conversation has when the set has its turn, not the one it had when it was asked: a set that waited on a handle that has gone is
   * queued again on the one that replaced it, behind what is being held there. A conversation that takes no grant is refused at
   * once, as it is again when the set has its turn.
   */
  async #setGrant(params: HostParams<'session/grant/set'>): Promise<GrantView> {
    const runtime = runtimeId(String(params.runtime))
    const id = makeSessionId(String(params.sessionId))
    for (;;) {
      const found = this.#grantableRecord(runtime, id)
      if (typeof found === 'string') throw new Error(found)
      const queued = found.live ?? null
      const done = await this.#holdingOn(queued, () => this.#setGrantNow(params, queued))
      if (done !== MOVED) return done
    }
  }

  /**
   * What `#setGrant` does once the set has its turn on `queued`, the handle it waited on: the conversation is found again, as it is
   * now. Where the conversation no longer has that handle, nothing is done and the set is to be queued again (`MOVED`): what is set
   * on a handle is set under that handle's turn only.
   */
  async #setGrantNow(params: HostParams<'session/grant/set'>, queued: AgentSession | null): Promise<GrantView | typeof MOVED> {
    const runtime = runtimeId(String(params.runtime))
    const id = makeSessionId(String(params.sessionId))
    const record = this.#grantableRecord(runtime, id)
    if (typeof record === 'string') throw new Error(record)
    if ((record.live ?? null) !== queued) return MOVED
    const at = { runtime, sessionId: id }
    const cwd = record.session.cwd ? { cwd: record.session.cwd } : {}
    const before = this.#sessionIndex.conversations.grant(at)
    if (params.grant === null || !isNarrowed(params.grant)) {
      if (before && this.#sessionIndex.conversations.clearGrant(at)) {
        this.#audit.append({ at: Date.now(), runtime, sessionId: String(id), ...cwd, kind: 'grant/cleared', detail: before.source })
      }
      // Nothing is stored to hold now. The controls stay as they were set, which is no claim, and nothing is said of them.
      this.#dropHold(runtime, id, record.live ?? null)
      // What was stored is gone, and an agent that was told it was narrowed is told it is not: by this conversation's handle, and by
      // every other that was held by what is gone. Nothing turns Allow back on, which is the person's to choose. One that is still
      // narrowed, by a conversation it is recorded under, is told so again. Said whether or not a row was cleared: what an agent
      // stands on is what the desk stores, whatever it was told before.
      this.#standLiveNarrowed()
    } else {
      const real = await this.#realGrant(params.grant, record)
      // The disk was read while the conversation went on: it may have become a Seat, or been switched, since it was found
      // to take a grant, and what is stored must be what `#grantableRecord` says of it now, not as it was. It may have a
      // new handle too, which is not the one this turn is on.
      const now = this.#grantableRecord(runtime, id)
      if (typeof now === 'string') throw new Error(now)
      if ((now.live ?? null) !== queued) return MOVED
      // What a set that is turned away must leave: the controls as they were, and what the host claimed of them.
      const live = now.live ?? null
      const settings = live ? currentSettings(live, this.#controlsFor(runtime, real)) : []
      const folders = live?.settings().workspaceRoots
      // Only now is the agent touched: the controls are set on the handle the conversation has, and read back. From here what an
      // earlier hold proved of that handle is not true of it, however this attempt ends; it is claimed again only on its own proof.
      this.#dropHold(runtime, id, live)
      try {
        const { hold } = await this.#holdGrant(runtime, id, real, live, false)
        // The runtime answered while the conversation went on, too: what was set on a conversation that has since become a Seat
        // is not claimed, and no grant is stored for it.
        const after = this.#grantableRecord(runtime, id)
        if (typeof after === 'string') throw new Error(after)
        const missing = firstUnheld(hold)
        if (missing && unheldPolicy(this.#state.state.preferences) === 'refuse') {
          throw new Error(`This agent cannot hold these limits here: ${missing.why}`)
        }
        if (live) this.#keepHold(runtime, id, live, real, hold)
        // A conversation that is limited asks. One left on Allow would answer its own requests before the host saw them, so nothing is
        // stored until it has been turned back: a conversation whose agent would not is not limited, and the person is told so, rather
        // than left with limits that nothing enforces.
        if (live) await this.#turnApprovalsBackToAsk(runtime, id, live)
        // The agent was asked again: the conversation may have become a Seat since, which takes no grant.
        const stillTakes = this.#grantableRecord(runtime, id)
        if (typeof stillTakes === 'string') throw new Error(stillTakes)
        this.#sessionIndex.conversations.setGrant(at, real, 'person')
        // The row is stored and nothing is awaited before this: an agent that answers its own requests is told, by the handle the
        // conversation has now, to stop, so that no request after this one is answered for the person. An Allow that landed
        // while the agent was being turned back to asking is ended here, which turning it back could not do. So is every other
        // conversation that is open and held by this one's limits, recorded under it and with no row of its own.
        this.#standLiveNarrowed()
      } catch (error) {
        // What is stored is what the host claims, as it is now: another writer may have changed the row while the agent answered.
        if (live) await this.#putBack(runtime, id, live, this.#sessionIndex.conversations.grant(at)?.grant ?? null, settings, folders && real.write !== 'any' ? { found: folders, told: real.write } : undefined)
        throw error
      }
      // The row is stored, and only now is the conversation written down as one a caller named folders for, as the folders told to its
      // agent are: a set that was turned away stored nothing, and a conversation nothing limits is left as it was, restricted by nothing.
      if (live && real.write !== 'any' && this.#controlsFor(runtime, real).write) this.#noteAskedFolders(runtime, id, real.write)
      this.#audit.append({ at: Date.now(), runtime, sessionId: String(id), ...cwd, kind: 'grant/set' })
    }
    this.#pushGrantedSettings(runtime, id)
    return this.#grantViewOf(String(runtime), String(id))
  }

  /**
   * A set that was turned away, or ended in a way that stored nothing, leaves the handle as it found it, inside the turn it held:
   * the options the attempt set are put back to the values they had, and nothing is claimed of them. Where a grant is stored, and the
   * conversation still takes one, it is then held again, on top of what was put back, and claimed as it is proved again: a
   * conversation that became a Seat meanwhile keeps the limits it was opened with, and is not held to what a person stored before
   * that. Windows are told what is claimed now either way. The folders the attempt told its agent are put back the same way, to the
   * ones it was found with (`folders`), where it still has the ones the attempt told: a person's change of them since is not undone.
   */
  async #putBack(runtime: RuntimeId, id: SessionId, live: AgentSession, stored: CapabilityGrant | null, settings: readonly CeilingSetting[], folders?: { readonly found: readonly string[]; readonly told: readonly string[] }): Promise<void> {
    // What the attempt kept of the handle is of limits that were never stored: it may not keep the person from a setting, and a
    // grant that is stored is held again below, on its own proof.
    this.#dropHold(runtime, id, live)
    try {
      const { gaveUp, lateEnd } = this.#abandonment(runtime, id, live)
      await restoreSettings(live, settings, this.options.holdWaitMs, lateEnd, gaveUp)
      const now = live.settings().workspaceRoots
      if (folders && !sameFolders(folders.found, folders.told) && now !== undefined && sameFolders(now, folders.told)) {
        await live.updateSettings({ workspaceRoots: [...folders.found] })
      }
      if (stored && typeof this.#grantableRecord(runtime, id) !== 'string') {
        const { hold } = await this.#holdGrant(runtime, id, stored, live)
        if (typeof this.#grantableRecord(runtime, id) === 'string') this.#dropHold(runtime, id, live)
        else this.#keepHold(runtime, id, live, stored, hold)
      }
    } catch (error) {
      this.#dropHold(runtime, id, live)
      this.#logger.warn('the controls of a conversation could not be put back after limits were turned away', { runtime: String(runtime), session: String(id), error: describeError(error) })
    }
    this.#pushGrantedSettings(runtime, id)
  }

  /**
   * What is done as an attempt on `on` gives up on its agent, and once the call it gave up on has ended at last. As it gives up, one
   * more call is outstanding on the handle. When it ends, a control it had asked its agent for has been taken, or turned away, after
   * a later hold may have read the handle back, so what is kept of the handle is no longer known to be true of it: the call is no
   * longer outstanding and the epoch moves on, which a hold that was running reads as an end it did not see; what is kept is dropped,
   * and every window is told that nothing is claimed of it, until a hold that began after proves the handle again.
   */
  #abandonment(runtime: RuntimeId, id: SessionId, on: AgentSession): { readonly gaveUp: GaveUp; readonly lateEnd: LateEnd } {
    const state = this.#abandonedOn(on)
    return {
      gaveUp: () => { state.calls += 1 },
      lateEnd: () => {
        state.calls -= 1
        state.epoch += 1
        this.#dropHold(runtime, id, on)
        this.#pushGrantedSettings(runtime, id)
      },
    }
  }

  /** The controls its runtime names for each dimension a grant narrows: what a hold sets on a handle, and a refused one puts back. */
  #controlsFor(runtime: RuntimeId, grant: CapabilityGrant): { readonly ceiling?: CeilingControl; readonly write?: GrantControl } {
    const found = this.#runtimes.get(runtime)
    const info = found ? this.#infoOf(found) : undefined
    return {
      ...(grant.level !== 'any' && info?.ceilings?.[grant.level] ? { ceiling: info.ceilings[grant.level] } : {}),
      ...(info?.grantControls?.write ? { write: info.grantControls.write } : {}),
    }
  }

  /**
   * Holds a grant on a handle by the controls its runtime names for each dimension the grant narrows, and reads each back: a
   * dimension is `held` only on that proof. A conversation with no handle has nothing to hold it on, so what the grant narrows is
   * only asked, and says so: it is never read back against a handle that is not there. The hold is not kept here: the caller keeps
   * it, or does not, once it knows the conversation still takes the grant.
   *
   * What it proved is `held` only if it can be relied on when it is kept: no call that was given up on is outstanding on the handle,
   * and none ended while this hold ran (an agent can apply a write before it replies, and a hold that read the handle back in
   * between read what that write then changed). Otherwise it is only asked, and says why (`UNSETTLED`). Every keep of a hold runs
   * through here and nothing awaits between this answer and the keep, so the one check covers a person's set, its put-back, the
   * limits stored for an open, and the limits a Seat is admitted on.
   *
   * `stored` is whether the grant is stored for the conversation already, or carried by a Seat. A person's set is held before it is
   * stored, and may yet be turned away: nothing is written down of the conversation's folders for it until it is (`#setGrantNow`).
   */
  async #holdGrant(runtime: RuntimeId, id: SessionId, grant: CapabilityGrant, on: AgentSession | null, stored = true): Promise<{ readonly hold: GrantHold; readonly on: AgentSession | null }> {
    if (!on) return { hold: askedGrant(grant, NO_AGENT_TO_HOLD_ON), on: null }
    const state = this.#abandonedOn(on)
    const since = state.epoch
    const { gaveUp, lateEnd } = this.#abandonment(runtime, id, on)
    const controls = this.#controlsFor(runtime, grant)
    // A write list is first of all told to the agent as the folders it works in, which is what its runtime reads back.
    if (grant.write !== 'any' && controls.write) await this.#tellFolders(runtime, id, on, grant.write, stored)
    const hold = await holdGrant(on, grant, controls, this.registry.get(runtime, id)?.session.cwd ?? '', this.options.holdWaitMs, lateEnd, gaveUp)
    return { hold: state.calls === 0 && state.epoch === since ? hold : askedHold(hold, UNSETTLED), on }
  }

  /**
   * Tells an agent a write list as the folders it works in, which is what a runtime that holds a list reads back, and, for a list
   * that is stored, writes the conversation down as one a caller named folders for (`#noteAskedFolders`): that is how a grant's
   * folders come to be ones it may have. A list that is not stored yet is a person's set, which writes it down once it is stored.
   * A handle that already reports exactly these folders is not told them again. Telling an agent that takes its folders with
   * its next turn puts them in the queue for that turn, and a hold that follows the turn would put them there again and read
   * nothing back, for as long as a list was set. What it reports is not what makes a list held, which is only what it reads back.
   * What is told is not undone here: a refused set puts it back (`#putBack`).
   */
  async #tellFolders(runtime: RuntimeId, id: SessionId, on: AgentSession, folders: readonly string[], stored: boolean): Promise<void> {
    if (stored) this.#noteAskedFolders(runtime, id, folders)
    // An agent that holds the folders the request that opens a conversation names, and no others, is told a list there
    // (`#writeListAtOpen`) and is set none: a list set on one that is open applies when it is next opened, and what it reads back until
    // then is only asked. Phase A does not reopen it for the person.
    if (this.#toldAtOpenOnly(runtime)) return
    const told = on.settings().workspaceRoots
    if (told !== undefined && sameFolders(told, folders)) return
    await on.updateSettings({ workspaceRoots: [...folders] })
  }

  /** Whether a runtime's agent holds exactly the folders an open names (`capabilities.workspaceRootsOnlyTold`), so that it is told them there and set none. */
  #toldAtOpenOnly(runtime: RuntimeId): boolean {
    const found = this.#runtimes.get(runtime)
    return found !== undefined && this.#infoOf(found).capabilities.workspaceRootsOnlyTold === true
  }

  /**
   * What a conversation that is deleted leaves each helper recorded under it: the limits it held, as the host reads them, its own
   * and everything above it, so that deleting it takes none from them (the stored edge to it goes, and with it the only thing that
   * held them). What it leaves is what `limitsLeftToHelpers` says: nothing for a conversation nothing stored a limit for, and the
   * narrowest limits there are for one whose chain cannot be read, as nothing will say more once it is gone.
   */
  #leftToHelpers(runtime: RuntimeId, id: SessionId): CarriedGrant[] {
    const helpers = this.#sessionIndex.conversations.helpersOf(runtime, id)
    if (helpers.length === 0) return []
    const grant = limitsLeftToHelpers(resolveGrant(this.#grantPort, { runtime: String(runtime), sessionId: String(id) }))
    return grant === null ? [] : helpers.map((at) => ({ at, grant }))
  }

  /**
   * Writes onto a fork the limits its source is held to, before `session/fork` hands it back and anything can send it a turn (and onto
   * a review's conversation of its own, which the agent has started a turn in already, as `session/review` hands it back): the
   * grant the source resolves to (what it was opened with, met with its own row and every conversation above it), as a `carried`
   * row the person may clear, and audited as a set is. A source held to no limit leaves the fork exactly as it was, with no row: one
   * that limits nothing is never written. A source whose chain cannot be read to its top refuses the fork, as what lies above may
   * narrow it and a copy would run wider than it should; but the agent has made the copy by then, and the host has registered it, so
   * it is left at the narrowest limits there are, as a `carried` row the person may clear: closed again, it opens as that, never as a
   * conversation held to nothing.
   *
   * What is written only ever narrows: the folders are only those that are still what they were (`#stillThere`), and a row the copy
   * already has is met with what is carried, never replaced by it (`meetGrant`). It is held on the handle the fork has, behind any
   * hold already running there, without waiting for the agent; the host's runtime has already registered a conversation it created,
   * so the handle is normally there. A fork with no handle yet is held when it is opened, as any conversation is. Its handle is told
   * that limits narrow it in this same tick, before anything is awaited (`#holdOpened`): a branch is narrowed by what is stored for
   * it and by nothing else, never by what its source stood on, and a source that stores nothing leaves it unmarked.
   */
  #carryGrant(from: At, to: At, act: 'fork' | 'review' = 'fork'): void {
    const target = { runtime: runtimeId(to.runtime), sessionId: makeSessionId(to.sessionId) }
    const resolution = resolveGrant(this.#grantPort, from)
    if (resolution.kind === 'pending') {
      this.#storeCarried(target, UNREADABLE_GRANT)
      throw new Error(unplacedHelper(act))
    }
    if (resolution.kind !== 'grant' || !isNarrowed(resolution.grant)) return
    this.#storeCarried(target, this.#stillThere(resolution.grant))
    // The request that made the branch holds it again behind this (`grants.hold`), and fails with the reason where it is closed: the
    // person is not told twice.
    void this.#holdStored(target.runtime, target.sessionId, true).catch((error) => {
      this.#logger.warn('the limits carried onto a fork could not be held on it', { runtime: String(target.runtime), session: String(target.sessionId), error: describeError(error) })
    })
  }

  /** Meets the limits into what the conversation already stores, as a `carried` row; audited as a set is when a row was written, and not when it was left as it was. */
  #storeCarried(target: { readonly runtime: RuntimeId; readonly sessionId: SessionId }, grant: CapabilityGrant): void {
    if (!this.#sessionIndex.conversations.meetGrant(target, grant, 'carried')) return
    this.#auditCarried(target)
  }

  /** The line a carried row is audited with: a set, said to be a carry, with the folder the conversation works in where the desk holds it. */
  #auditCarried(target: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): void {
    const cwd = this.registry.get(target.runtime, target.sessionId)?.session.cwd
    this.#audit.append({ at: Date.now(), runtime: target.runtime, sessionId: String(target.sessionId), ...(cwd ? { cwd } : {}), kind: 'grant/set', detail: 'carried' })
  }

  /**
   * What the desk stores of what its conversations are held to, as the list a backup carries: one entry for each conversation with
   * limits of its own or recorded under another. It is a list of its own and not part of the transcripts, because a conversation
   * limited before it said anything, or whose body the desk no longer keeps, has no transcript to carry them in, and a restore that
   * brought it back without them would bring it back held to nothing.
   */
  #limitsForBackup(): NonNullable<BackupFile['limits']> {
    return this.#sessionIndex.conversations.limits().map(({ at, grant, parent }) => ({
      runtime: String(at.runtime),
      id: String(at.sessionId),
      ...(grant ? { grant: { grant: grant.grant, source: grant.source } } : {}),
      ...(parent ? { parent: { runtime: String(parent.runtime), id: String(parent.sessionId) } } : {}),
    }))
  }

  /**
   * Puts back what a backup says its conversations were held to: first each one's limits, then the conversation each was recorded
   * under. It runs before any transcript is restored and does not wait on one, so a conversation that has none (it was limited before
   * it said anything, or the desk no longer kept its body) comes back limited all the same, and no conversation is ever listed or
   * opened here without the limits it was held to.
   *
   * What the file says is only a file, and what is read from it only ever adds limits. A grant that does not parse is the narrowest
   * there is, never none, and so is anything that is not a grant; one that limits nothing is not written. A folder is kept only if it
   * is still the real folder it was saved as (`#stillThere`): one that is gone, a file, a link, or a path through `..` (which leads to
   * a folder the person never gave) is dropped, and a list that empties is `[]`, never any. What is kept is met with the limits
   * already stored for the conversation (`meetGrant`), so a restore only ever narrows what the desk holds. Who set a limit is the
   * file's word, and is taken only for a conversation new to the desk: one it already holds is narrowed as `carried`.
   *
   * A place is written only where `#noteDelegation` would write one: for a helper no conversation holds, that no conversation the desk
   * holds has reported (a Seat's helper is held to its Seat by `#delegatedBy`, and a place written first would stand in front of it),
   * recorded under another conversation that is read to a stored limit (its own, or one above it, stored here already or written by
   * this restore; one that holds none, or cannot be read to its top, is no place to give), and never under itself. A place nobody here
   * would have written is the file's own, and it would stand first: a helper is never moved out from under it. A helper goes under its
   * parent after it, so what the parent is held to is whole by then, whatever order the file lists them in. What is written with a
   * place is what its parent is held to, met into the helper's own limits, so that it is held to no less than its parent is and keeps
   * it were the place ever gone.
   *
   * A conversation that is open when its limits are written or narrowed is held to them on the handle it has, and every window is told.
   * Its handle is told that limits narrow it in the tick they are written, and so is the handle of every conversation that is open
   * and recorded under what was written, with no row of its own. One entry that cannot be written does not stop the others: it is
   * said, counted, and left as it was.
   */
  #restoreLimits(raw: unknown): { readonly rows: number; readonly edges: number; readonly failed: number } {
    type Placed = { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    const record = (value: unknown): Record<string, unknown> | null =>
      typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
    /** A conversation as the file names it: two strings, or nothing. */
    const placedAs = (value: unknown): Placed | null => {
      const named = record(value)
      return named !== null && typeof named['runtime'] === 'string' && typeof named['id'] === 'string'
        ? { runtime: runtimeId(named['runtime']), sessionId: makeSessionId(named['id']) } : null
    }
    const keyOf = (at: Placed): SessionKey => sessionKey(at.runtime, at.sessionId)
    const conversations = this.#sessionIndex.conversations
    const now = Date.now()
    const entries = (Array.isArray(raw) ? raw : []).flatMap((one) => {
      const saved = record(one)
      const at = placedAs(saved)
      return saved !== null && at !== null ? [{ at, saved, above: placedAs(saved['parent']) }] : []
    })
    // The conversations whose limits were written or narrowed, each said once however many ways it was touched; and those that failed.
    const written = new Map<SessionKey, Placed>()
    const failed = new Set<SessionKey>()
    let edges = 0
    const fail = (at: Placed, error: unknown): void => {
      failed.add(keyOf(at))
      this.#logger.warn('limits from a backup could not be restored', { id: loggedId(String(at.sessionId)), error: describeError(error) })
    }

    for (const { at, saved } of entries) {
      if (saved['grant'] === undefined) continue
      try {
        const own = record(saved['grant'])
        const kept = this.#stillThere(own === null ? UNREADABLE_GRANT : parseGrant(own['grant']) ?? UNREADABLE_GRANT)
        // Who set a limit is taken from the file only for a conversation new to this desk; one the desk already holds, open or only
        // listed in its index, is narrowed as carried.
        const known = this.registry.get(at.runtime, at.sessionId) !== undefined || this.#sessionIndex.get(at.runtime, at.sessionId) !== null
        const source = own?.['source'] === 'person' && !known ? 'person' : 'carried'
        if (isNarrowed(kept) && conversations.meetGrant(at, kept, source, now)) written.set(keyOf(at), at)
      } catch (error) {
        fail(at, error)
      }
    }

    const places = entries.flatMap(({ at, above }) => (above === null ? [] : [{ at, above }]))
    const upward = new Map(places.map(({ at, above }) => [keyOf(at), keyOf(above)]))
    /** How far up the file's own places a conversation lies, no further than any chain is ever read to: a loop ends there too. */
    const hops = (at: Placed): number => {
      let key = keyOf(at)
      let count = 0
      for (let next = upward.get(key); next !== undefined && count <= MAX_GRANT_DEPTH; next = upward.get(key)) {
        key = next
        count += 1
      }
      return count
    }
    for (const { at, above } of places.map((place) => ({ ...place, hops: hops(place.at) })).sort((a, b) => a.hops - b.hops)) {
      const child = keyOf(at)
      // A conversation whose own limits could not be written is left as it was, whole.
      if (failed.has(child)) continue
      try {
        if (this.registry.get(at.runtime, at.sessionId) || this.#delegatedBy.has(child) || child === keyOf(above)) continue
        // What the parent is held to, read as everything else reads it, and the place `#noteDelegation` writes: under a conversation that
        // holds a stored limit, here or anywhere above it. One that holds none, or cannot be read to its top, is no place to give.
        const held = resolveGrant(this.#grantPort, { runtime: String(above.runtime), sessionId: String(above.sessionId) })
        if (held.kind !== 'grant' || !held.stored) continue
        const inherited = isNarrowed(held.grant) ? this.#stillThere(held.grant) : null
        const outcome = conversations.restoreEdge(at, above, inherited, now)
        if (outcome.edge) edges += 1
        if (outcome.row) written.set(child, at)
      } catch (error) {
        fail(at, error)
      }
    }

    // Audited as a person's set is, once for each row written or narrowed, and none for one left as it was.
    for (const at of written.values()) {
      const cwd = this.registry.get(at.runtime, at.sessionId)?.session.cwd
      this.#audit.append({ at: Date.now(), runtime: at.runtime, sessionId: String(at.sessionId), ...(cwd ? { cwd } : {}), kind: 'grant/set', detail: 'restored' })
      // A conversation that is open is held to what is stored for it now, on the handle it has, and every window is told as it is:
      // at once, and again once the agent has answered. One with no handle is held when it is opened, as any conversation is.
      this.#pushGrantedSettings(at.runtime, at.sessionId)
      void this.#holdRestored(at.runtime, at.sessionId).catch((error) => {
        this.#logger.warn('the limits restored onto a conversation could not be held on it', { runtime: String(at.runtime), session: loggedId(String(at.sessionId)), error: describeError(error) })
      })
    }
    // What was written, a row or a place, may narrow a conversation it was not written for: one that is open and is recorded under
    // what a restore limited. Each one that was written for is told above, in the tick it was stored; this tells the rest.
    this.#standLiveNarrowed()
    return { rows: written.size, edges, failed: failed.size }
  }

  /** Holds what is stored for a conversation on its handle, as an open does, and tells every window what is claimed of it once the agent has answered. */
  async #holdRestored(runtime: RuntimeId, id: SessionId): Promise<void> {
    try {
      await this.#holdStored(runtime, id)
    } finally {
      this.#pushGrantedSettings(runtime, id)
    }
  }

  /**
   * The grant with only the folders that are still the real folders they were stored as. One that is gone, is no longer a folder, or
   * leads somewhere else now (it is a link, or lies under one) is left out: kept as it was written it would name what is no longer
   * there, and followed to where it leads it would give a copy (or a restored conversation) a folder it was never given. A list only
   * ever shrinks, to none at all if it must, which is a conversation that may change nowhere, not one that may change anywhere.
   */
  #stillThere(grant: CapabilityGrant): CapabilityGrant {
    if (grant.write === 'any') return grant
    const kept = grant.write.filter((path) => {
      try { return samePath(realpathSync.native(path), path) && statSync(path).isDirectory() } catch { return false }
    })
    return kept.length === grant.write.length ? grant : parseGrant({ ...grant, write: kept }) ?? UNREADABLE_GRANT
  }

  /**
   * Tells the handle a conversation has just been opened on whether limits narrow it, and holds the limits it stores on it, as
   * `#setGrant` does when they are set: what an earlier handle was set to says nothing of this one, and neither does what it was
   * told. The telling is first of all, in the tick the open (or the write of a restore, or a fork's carry) reaches this. A
   * conversation with no limits stored for it, or above it, is left exactly as the agent opened it, and one that takes no grant
   * (a Seat, a consult, a retired segment) keeps the limits it was opened with.
   * A stored grant that can no longer be read is held at the narrowest there is, as everything else reads it. What cannot be
   * held is only asked, whatever the policy for a person setting one: the conversation is already open, and the gate reads the
   * limits themselves. One that is on Allow, and whose agent will not go back to asking, is not left running: it is closed, and
   * this fails (`#closeUnasked`). So is one that could not be told that limits narrow it (`#standNarrowed`).
   * Whatever asked for this is told by its failing, in the reason, where it `waited` for it (an open, a fork or a review that is
   * handed back only once it is held). Where nothing does (a restore, a permission a person changed), the person is told in the
   * conversation that it was closed.
   */
  async #holdOpened(runtime: RuntimeId, id: SessionId, live: AgentSession, authority?: OpenAuthority, waited = false): Promise<void> {
    // The handle is told what is stored for its conversation first of all, before anything is awaited and before it takes its turn
    // behind a hold that is running: a request that comes to a conversation that stores limits while it waits is the person's, and
    // nothing answers it for them. What an open handed its agent (`narrowed`) is only what was known then, and is said again here.
    const told = this.#standNarrowed(runtime, id, live, authority, waited)
    // A handle that could not be told that limits narrow it is being closed, and what opened it fails with the reason.
    if (told.closing) await told.closing
    // Nothing stored for it and nothing above it narrows it: nothing to hold, and so nothing to wait for.
    if (!this.#sessionIndex.conversations.grant({ runtime, sessionId: id }) && !told.narrowed) return
    await this.#holdingOn(live, () => this.#holdOpenedNow(runtime, id, live, authority, waited))
  }

  /**
   * What `#holdOpened` does once it has its turn on the handle: what is stored is read now, so a set that was held first is held again,
   * not undone. `authority` is the coordinated reopen this is part of, where there is one; `waited` is as for `#holdOpened`.
   */
  async #holdOpenedNow(runtime: RuntimeId, id: SessionId, live: AgentSession, authority?: OpenAuthority, waited = false): Promise<void> {
    if (typeof this.#grantableRecord(runtime, id) === 'string') return
    const stored = this.#sessionIndex.conversations.grant({ runtime, sessionId: id })
    // A conversation with no row of its own is held by the one it is recorded under; it is on no Allow either, but its controls are
    // not set for limits that are not its own: the gate holds it to them.
    if (!stored && !this.#narrowedOrHeld(runtime, id)) return
    if (stored) {
      try {
        const { hold } = await this.#holdGrant(runtime, id, stored.grant, live)
        // The conversation may have become a Seat while its runtime answered; what was set on it is then not claimed.
        if (typeof this.#grantableRecord(runtime, id) === 'string') return
        this.#keepHold(runtime, id, live, stored.grant, hold)
      } catch (error) {
        // An open does not fail for a hold that could not be run; nothing is claimed of it, which is what asked says.
        this.#dropHold(runtime, id, live)
        this.#logger.warn('the limits stored for a conversation could not be held on its new handle', { runtime: String(runtime), session: String(id), error: describeError(error) })
      }
    }
    // A conversation that stores limits asks, however its handle was opened: on what a fork was handed, or on an Allow remembered
    // from before. One whose agent will not go back to asking answers its own requests before the host sees them, so its limits say
    // nothing of them: it is not left running, and what opened it is refused.
    try {
      await this.#turnApprovalsBackToAsk(runtime, id, live)
    } catch (error) {
      await this.#closeUnasked(runtime, id, live, error, { ...(authority ? { authority } : {}), say: !waited })
    }
  }

  /** The handles whose closing the person has been told of in the conversation: once for a handle, however many things try to close it. */
  readonly #saidUnasked = new WeakSet<AgentSession>()

  /**
   * What is done with a conversation that stores limits on a handle that cannot be made to stand by them: one on Allow that would not
   * be turned back (`ask`), or one that could not be told to ask (`tell`). The handle is closed and let go, as a reopen does with one
   * it cannot finish (`#finishReopen`), and whatever wanted it fails with the reason, in the words for a conversation or for a Seat
   * (`seat`, where the caller knows it is one: a Seat is not always recorded yet). Whatever opens it again meets the same refusal until
   * its agent does as it is asked, or the person clears the limits. Where nothing waits on this to fail with the reason (`say`), the
   * person is told in the conversation: a handle that is let go with no word is a conversation that stopped for nothing.
   */
  async #closeUnasked(
    runtime: RuntimeId, id: SessionId, live: AgentSession, cause: unknown,
    how: { readonly authority?: OpenAuthority; readonly why?: 'ask' | 'tell'; readonly seat?: boolean; readonly say?: boolean } = {},
  ): Promise<never> {
    this.#logger.warn('a conversation with limits stored could not be set back to asking, and was closed', { runtime: String(runtime), session: String(id), error: describeError(cause) })
    const failure = new Error(unaskedSentence(how.why ?? 'ask', how.seat ?? this.#keepsItsLimits(runtime, id)))
    // The close revokes the open that is waiting on this handle: it is to fail with the reason, not with the retirement of the open.
    how.authority?.closeFailure(failure)
    if (how.say && !this.#saidUnasked.has(live)) {
      this.#saidUnasked.add(live)
      this.#push({ method: 'event', params: { runtime, event: { type: 'notice', class: 'conversation', level: 'warning', sessionId: id, message: failure.message } } })
    }
    await this.#letGo(runtime, id, live).catch((error: unknown) =>
      this.#logger.warn('a conversation that could not be set back to asking could not be let go', { runtime: String(runtime), session: String(id), error: describeError(error) }))
    throw failure
  }

  /**
   * Sets a conversation that is on Allow back to asking, and remembers asking, so that a reopen does not bring Allow back. An agent
   * that is on Allow answers its own requests before the host sees them, so nothing a conversation's limits say of a request could
   * reach it. A conversation that is already asking, or whose agent has no such control, is left as it is.
   */
  async #turnApprovalsBackToAsk(runtime: RuntimeId, id: SessionId, live: AgentSession): Promise<void> {
    const approvals = live.options().find((option) => option.id === HOST_APPROVALS_OPTION_ID)
    if (approvals?.currentValue !== 'allow') return
    await live.setOption(HOST_APPROVALS_OPTION_ID, 'ask')
    this.#rememberApprovals(runtime, id)
  }

  /**
   * What a person's change of a permission leaves of the limits a conversation stores: they are held again on its handle, as an open
   * holds them, and every window is told how they are held now.
   */
  async #reholdAfterChange(runtime: RuntimeId, id: SessionId): Promise<void> {
    const live = this.registry.get(runtime, id)?.live
    if (!live || !this.#sessionIndex.conversations.grant({ runtime, sessionId: id })) return
    await this.#holdOpened(runtime, id, live)
    this.#pushGrantedSettings(runtime, id)
    // Nothing is held again for a Seat: a hold is claimed only for the row it was made for (`#grantViewOf`), so a conversation that
    // became a Seat after one claims nothing of it, and what a Seat carries was held as it was seated, in `seatAgent`.
  }

  /**
   * Holds the limits stored for a conversation on the handle it has now, for an open the host did not do itself. A request that
   * `waited` for it fails with the reason where the handle is closed; for any other the person is told in the conversation.
   */
  async #holdStored(runtime: RuntimeId, id: SessionId, waited = false): Promise<void> {
    const live = this.registry.get(runtime, id)?.live
    if (live) await this.#holdOpened(runtime, id, live, undefined, waited)
  }

  /** Tells every window the conversation's settings again, with the grant as the host now holds it. */
  #pushGrantedSettings(runtime: RuntimeId, id: SessionId): void {
    const record = this.registry.get(runtime, id)
    if (!record?.live) return
    const settings = grantedSettings(
      record.session.settings ?? judgedSettings(seatedSettings(record.live.settings(), record.seatedAs ?? null), record.rootsJudged ?? null),
      this.#grantViewOf(String(runtime), String(id)),
    )
    this.#push({ method: 'event', params: { runtime, event: { type: 'session/settings', sessionId: id, settings } } })
  }

  /** Resolve the host-owned checkout and current turn for a steering caller. */
  async #gitSteerScope(runtime: string, sessionId: string): Promise<SteerScope | null> {
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    if (!record?.live) return null
    const owner = record.live
    await this.#shellWorkspace({ runtime: runtimeId(runtime), sessionId: makeSessionId(sessionId) })
    if (this.registry.get(runtimeId(runtime), makeSessionId(sessionId))?.live !== owner || this.#unfinalizedReopens.has(owner)) return null
    const cwd = record.shellCheckout?.cwd
    if (!cwd) return null
    return { runtime, sessionId, owner, cwd, root: record.shellCheckout!.project, turn: String([...record.running].at(-1) ?? record.session.turns.at(-1)?.id ?? ''), name: this.#runtimes.get(runtimeId(runtime))?.info.presentation.name ?? 'Agent' }
  }

  /** Put a desk decision in the conversation's running or latest turn. */
  #say(runtime: string, sessionId: string, text: string, kind?: string): boolean {
    const item: NoticeItem = { id: itemId(`desk-${randomBytes(6).toString('hex')}`), type: 'notice', text, ...(kind ? { kind } : {}) }
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    if (!record) return false
    const turnId = [...record.running].at(-1) ?? record.session.turns.at(-1)?.id
    if (turnId === undefined) return false
    this.#onEvent(record.runtime, { type: 'item/completed', sessionId: record.session.id, turnId, item })
    return true
  }

  /**
   * A publication, into the turn that is running — or, when the tool call
   * outlived its turn by a beat, the last one. The event goes through the
   * host's own door so the audit log, the registry, the transcript store and
   * every window all learn of it the way they learn of the agent's items.
   */
  #recordPublication(runtime: string, sessionId: string, item: PublicationItem): boolean {
    const record = this.registry.get(runtimeId(runtime), makeSessionId(sessionId))
    if (!record) return false
    const running = [...record.running].at(-1)
    const turnId = running ?? record.session.turns.at(-1)?.id
    if (turnId === undefined) return false
    this.#onEvent(record.runtime, { type: 'item/completed', sessionId: record.session.id, turnId, item })
    return true
  }

  /** Conflicting marker IDs are reported once while their protected entry remains pending. */
  readonly #carryOnMarkerConflicts = new Set<string>()
  /** Finite marker storage operations, fenced against new dispatches for the same conversation. */
  readonly #carryOnMarkerBarriers = new Map<string, Promise<void>>()

  /** A marker is acknowledged only after its exact turn and payload are read from durable storage. */
  async #recordCarryOn(runtime: string, sessionId: string, item: CarryOnItem, turn: string): Promise<boolean> {
    const at = { runtime: runtimeId(runtime), sessionId: makeSessionId(sessionId) }
    const record = this.registry.get(at.runtime, at.sessionId)
    const key = String(sessionKey(at.runtime, at.sessionId))
    if (!record || this.#queueBusy(record) || this.#dispatching.has(key) || this.#draining.has(key) || this.#carryOnMarkerBarriers.has(key)) return false
    let release!: () => void
    const barrier = new Promise<void>(resolve => { release = resolve })
    this.#carryOnMarkerBarriers.set(key, barrier)
    try { return await this.#recordCarryOnIdle(runtime, sessionId, item, turn) }
    finally { this.#carryOnMarkerBarriers.delete(key); release() }
  }

  async #recordCarryOnIdle(runtime: string, sessionId: string, item: CarryOnItem, turn: string): Promise<boolean> {
    const at = { runtime: runtimeId(runtime), sessionId: makeSessionId(sessionId) }
    const record = this.registry.get(at.runtime, at.sessionId)
    const safe = () => !!record && this.registry.get(at.runtime, at.sessionId) === record && record.session.itemsLoaded &&
      !record.session.partialHistory && !record.transcriptIncomplete && !this.#recoveredTranscriptBases.has(record.bodyGeneration) &&
      !this.#transcripts.hasProtectedChanges(at.runtime, at.sessionId)
    if (!record || !safe()) return false
    const found = record.session.turns.flatMap(one => one.items.filter(existing => existing.id === item.id).map(existing => ({ turn: String(one.id), existing })))
    const conflict = () => {
      const key = `${runtime}\0${sessionId}\0${item.id}`
      if (!this.#carryOnMarkerConflicts.has(key)) {
        this.#carryOnMarkerConflicts.add(key)
        if (this.#carryOnMarkerConflicts.size > 512) this.#carryOnMarkerConflicts.delete(this.#carryOnMarkerConflicts.values().next().value!)
        this.#push({ method: 'person/notice', params: { notice: {
          id: randomUUID(), where: 'inbox', title: 'A carry-on marker needs attention',
          body: 'The saved marker conflicts with another transcript item. It remains pending.',
          from: { runtime, sessionId, name: 'HarnessDesk' }, at: Date.now(),
        } } })
      }
    }
    if (found.some(one => one.turn !== turn || !isDeepStrictEqual(one.existing, item)) || found.length > 1) { conflict(); return false }
    if (!record.session.turns.some(one => String(one.id) === turn)) return false
    if (!found.length) this.#onEvent(record.runtime, { type: 'item/completed', sessionId: record.session.id, turnId: turn as TurnId, item })
    const generation = record.bodyGeneration, authority = record.bodyAuthorityEpoch, revision = record.bodyRevision
    try {
      await this.#transcripts.flushSession(at.runtime, at.sessionId)
      const durable = await this.#transcripts.recover(at.runtime, at.sessionId)
      if (!safe() || record.bodyGeneration !== generation || record.bodyAuthorityEpoch !== authority || record.bodyRevision !== revision) return false
      const copies = durable?.turns.flatMap(one => one.items.filter(existing => existing.id === item.id).map(existing => ({ turn: String(one.id), existing }))) ?? []
      if (copies.some(one => one.turn !== turn || !isDeepStrictEqual(one.existing, item)) || copies.length > 1) { conflict(); return false }
      return copies.length === 1 && copies[0]!.turn === turn && isDeepStrictEqual(copies[0]!.existing, item)
    } catch { return false }
  }

  /** The live handle a `(runtime, sessionId)` pair names, reconnecting if it must. */
  async #live(params: {
    readonly runtime: RuntimeId
    readonly sessionId: SessionId
    readonly route?: ResolvedModelRoute
  }): Promise<AgentSession> {
    return this.#liveFor(params.runtime, makeSessionId(params.sessionId), params.route)
  }

  /**
   * The live handle for a conversation, re-opening it when the agent restarted
   * underneath it.
   *
   * An ACP agent is restarted for ordinary reasons — a catalogue refresh when
   * the window comes back into focus, a stored key changing — and every open
   * conversation loses its handle when that happens (`detachAll`). Until this,
   * the next message was refused with "Resume it first", which named something
   * the interface does not offer: the conversation was on screen, with its
   * turns, and nothing would speak to it again.
   *
   * So the first call that needs the handle resumes the conversation itself.
   * Resuming is free of tokens — it replays what the agent already stored —
   * and the agents that cannot do it say so, which is the one case where the
   * refusal is real and has to name what is actually lost.
   *
   * A caller that names a route has the reopen run on it. One that arrives
   * while a reopen is already in flight shares that reopen, route and all.
   */
  #canAnswer(runtime: RuntimeId, id: SessionId, live: AgentSession): boolean {
    return this.registry.get(runtime, id)?.live === live && !this.#unfinalizedReopens.has(live)
  }

  #unfinalizedFor(runtime: string, id: string): boolean {
    const live = this.registry.get(runtimeId(runtime), makeSessionId(id))?.live
    const key = String(sessionKey(runtimeId(runtime), makeSessionId(id)))
    // Withholding a preserved owner clears record.live without stopping its
    // callers. Its exact-owner death subscription retires this quarantine;
    // losing the registry reference must not restore access to tools.
    return this.#withheldResumeEvents.has(key) ||
      (live ? this.#unfinalizedReopens.has(live) : this.#hostReopenWork.has(key))
  }

  /** Newly attached filtered handles remain unavailable until their receipt completes. */
  readonly #unfinalizedReopens = new WeakSet<AgentSession>()
  readonly #unfinalizedApprovals = new WeakMap<AgentSession, Set<string>>()

  async #liveFor(runtime: RuntimeId, id: SessionId, route?: ResolvedModelRoute): Promise<AgentSession> {
    const key = sessionKey(runtime, id)
    this.#seatQuietSince.delete(key)
    const agent = this.#runtime({ runtime })
    const held = this.registry.get(runtime, id)
    if (held?.live && !this.#restingSessions.has(key) && this.registry.opens(runtime, id).pending === 0) {
      if (this.#unfinalizedReopens.has(held.live)) throw new OpenUnavailableError()
      return held.live
    }
    if (agent.resumeOwner && agent.beginResumeAttempt) {
      const promise = this.#coordinatedReopen(agent, id, async check => {
        await this.#restingSessions.get(key)
        check()
        return route ? { route } : {}
      }, async live => live)
      if (!this.#reattaching.has(key)) {
        this.#reattaching.set(key, promise)
        void promise.finally(() => { if (this.#reattaching.get(key) === promise) this.#reattaching.delete(key) }).catch(() => {})
      }
      return promise
    }
    await this.#restingSessions.get(key)
    // Each caller that needs the conversation opened is an open of its own, the one that joins a reopen in flight
    // too: all of them are handed the one handle.
    const release = this.registry.opening(runtime, id)
    try {
      // Two calls arriving together — a send and the option write beside it —
      // must resume once between them, not once each.
      const already = this.#reattaching.get(key)
      if (already) {
        this.#reopenWaiters.set(key, (this.#reopenWaiters.get(key) ?? 0) + 1)
        try {
          return await already
        } finally {
          const left = (this.#reopenWaiters.get(key) ?? 1) - 1
          if (left > 0) this.#reopenWaiters.set(key, left)
          else this.#reopenWaiters.delete(key)
        }
      }
      const attempt = this.#reattach(this.#runtime({ runtime }), id, route)
      this.#reattaching.set(key, attempt)
      try {
        return await attempt
      } finally {
        this.#reattaching.delete(key)
      }
    } finally { release() }
  }

  /** Conversations being re-opened right now, so concurrent callers share one. */
  readonly #withheldResumeEvents = new Map<string, object>()
  readonly #reattaching = new Map<string, Promise<AgentSession>>()
  /** How many callers are waiting on a reopen already in flight, per conversation. */
  readonly #reopenWaiters = new Map<string, number>()
  readonly #transcriptOperations = new Map<string, number>()
  /** Nested and overlapping reads retain replay provenance until the last read settles. */
  readonly #historyReads = new Map<string, number>()

  /**
   * How many callers are waiting on a reopen of this conversation that is
   * already in flight — the observable sign that a second caller joined the
   * one reopen rather than starting another. For a test's gate and for
   * diagnostics; it decides nothing.
   */
  reopenWaiters(runtime: string, sessionId: string): number {
    return this.#reopenWaiters.get(`${runtime}\u0000${sessionId}`) ?? 0
  }

  /**
   * The team plane's handle for a member — reopened when the agent restarted
   * underneath it, and let go when reopening is never going to work.
   *
   * A detached member is listed on the rail because the next delivery can
   * remake its handle. When that is never going to happen, a member that is
   * listed but can never be reached is a roster that lies while every post to
   * it is refused — so the member is let go: `detached` is cleared, the
   * refusal stays on the post in the agent's words, and the next roster read
   * drops the row.
   *
   * "Never" is decided by what the agent said, not by the fact of a failure.
   * The agent's own answer that the conversation is gone (`SessionGoneError`,
   * which `#reattach` mints for a disowned id and an agent that cannot resume)
   * settles it at once. Anything else an agent that is up may say — a
   * timeout, an internal error, an overload — may pass, so it is counted,
   * and the member goes only once it has refused `REOPEN_REFUSALS_TO_LET_GO`
   * deliveries in a row; one that reopens in between starts the count again.
   * An agent that is merely down, or a conversation merely held open
   * elsewhere, is not counted at all: both come back, and the member with
   * them.
   */
  async #teamLive(runtime: RuntimeId, sessionId: string): Promise<AgentSession> {
    const id = makeSessionId(sessionId)
    const key = sessionKey(runtime, id)
    try {
      const live = await this.#liveFor(runtime, id)
      this.#teamRefusals.delete(key)
      return live
    } catch (error) {
      const record = this.registry.get(runtime, id)
      const agent = this.#runtimes.get(runtime)
      /* No record is the ordinary case now, not an odd one: after a relaunch
         a room's members are conversations nobody has opened yet, so the
         count has nowhere on a record to live. It is kept beside the registry
         for exactly those, and on the record when there is one — where a
         fresh attach and a runtime restart already clear it, which is the
         behaviour wanted. */
      if (agent?.health().state === 'ready' && !(error instanceof SessionContinuationAvailableError) && !isSessionBusy(error) && !isRuntimeDown(error)) {
        const gone = isSessionGone(error)
        const refusals =
          (record ? record.reopenRefusals : (this.#teamRefusals.get(key) ?? 0)) +
          (gone ? REOPEN_REFUSALS_TO_LET_GO : 1)
        if (record) record.reopenRefusals = refusals
        else this.#teamRefusals.set(key, refusals)
        if (refusals >= REOPEN_REFUSALS_TO_LET_GO) {
          if (record) {
            record.detached = false
            record.reopenRefusals = 0
          }
          this.#teamRefusals.delete(key)
          /* Off the boards, not merely off the peer list. A room draws its
             membership now, so a member the desk has given up on has to stop
             being a member — otherwise the rail lists, forever, a name every
             post to it is refused by. */
          this.#team.forget(
            runtime,
            sessionId,
            gone
              ? `is no longer in ${agent.info.presentation.name}'s history, so it has been taken out of this room.`
              : `could not be reopened — ${describeError(error)} — so it has been taken out of this room.`,
          )
          this.#logger.info('a room member could not be reopened and is no longer in the room', {
            runtime,
            session: sessionId,
            reason: describeError(error),
            settled: gone ? 'the agent said the conversation is gone' : `${refusals} refusals in a row`,
          })
        }
      }
      throw error
    }
  }

  /**
   * Reopen attempts the team plane has made on a member with no record here,
   * counted so it can be let go the same way one with a record is. Cleared
   * the moment a reopen succeeds. See `#teamLive`.
   */
  readonly #teamRefusals = new Map<string, number>()

  #membershipChanged(runtime: RuntimeId, sessionId: string): void {
    const id = makeSessionId(sessionId)
    this.#teamRefusals.delete(sessionKey(runtime, id))
    const record = this.registry.get(runtime, id)
    if (record) record.reopenRefusals = 0
    // Membership changes precede the queued projection save/notification.
    // Read the Team's current members so an immediate index read sees it too.
    const key = sessionKey(runtime, id)
    this.#indexTeams.delete(String(key))
    const team = this.#team.states().find(state => state.members.includes(key))
    if (team) this.#indexTeams.set(String(key), team.id)
    this.#sessionIndex.setTeam(runtime, id, this.#indexTeamOf(runtime, id))
  }

  /** Why a conversation would not come back, in the agent's name and its own words. */
  #cannotReopen(runtime: AgentRuntime, error: unknown): string {
    /* A refusal that already names the agent and says what is wrong is not
       improved by being introduced. The folder-gone one is exactly that — the
       adapter writes "Cursor cannot open this conversation: its folder no
       longer exists (…)" — and wrapping it produced the sentence twice in one
       line: "Cursor could not reopen this conversation: Cursor cannot open
       this conversation: …". Passed through whole instead, which is also what
       lets a pane print the refusal in the adapter's own words. */
    if (isFolderGone(error)) return describeError(error)
    // JSON-RPC's `message` is often a code word — "Invalid params", "Internal
    // error" — and the sentence a person can act on is the one the agent put
    // in `error.data`, which `AcpError` carries as `details`.
    const details = error instanceof Error ? (error as { details?: unknown })['details'] : null
    const said = typeof details === 'string' && details.trim() ? details.trim() : describeError(error)
    return `${runtime.info.presentation.name} could not reopen this conversation: ${said}`
  }

  /**
   * The refusal a busy conversation deserves, with the holder named.
   *
   * The adapter knows the conversation is held and can often name the
   * application holding it; what it cannot know is whether that application is
   * one of ours. This does — a peer account with a live handle is a name the
   * user chose — and prefers it, because "your Shane-OL account" is a place
   * they can go and "the ChatGPT app" is not something they would have
   * guessed from a lock file.
   *
   * Rethrown rather than reworded in place so the `sessionBusy` code survives:
   * it is what lets the interface offer a copy instead of a dead end.
   */
  async #busyElsewhere(
    runtime: AgentRuntime,
    id: SessionId,
    error: unknown,
  ): Promise<SessionBusyError> {
    const holder = this.#holderOf(this.#peersOf(runtime), id)
    if (holder) {
      const name = await this.#accountName(holder)
      return new SessionBusyError(
        `This conversation is already open in your ${name} account, which is the only one that can continue it.`,
        name,
      )
    }
    return error instanceof SessionBusyError
      ? error
      : new SessionBusyError(describeError(error), holderOf(error))
  }

  /**
   * What the user calls one of their accounts.
   *
   * Every account of one agent shares the agent's name — two Codex accounts
   * are both "Codex" — so the runtime name is no help in telling the person
   * which one to go to. The identity is, and only the account itself knows it.
   * Asked here rather than cached because this is the path of a failure the
   * user is already stopped by, and a name from a stale cache would send them
   * to the wrong window.
   *
   * On a leash for the same reason it is asked at all: the person is already
   * stopped, and the account being asked is by definition busy with a
   * conversation. An app-server that never answers must cost them a better
   * sentence, not the sentence.
   */
  async #accountName(runtime: RuntimeId): Promise<string> {
    const target = this.#runtimes.get(runtime)
    if (!target) return runtime
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const asked = target.getAccount()
      // Not unref'd: see `#startOne` — an unref'd timer cannot fire when the
      // hung call is the only work left, which is the case this is for.
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ACCOUNT_NAME_DEADLINE_MS)
      })
      const status = await Promise.race([asked, deadline])
      const label = status?.accounts[0]?.label?.trim()
      if (label) return label
    } catch {
      // An account that cannot answer still has a name on it.
    } finally {
      clearTimeout(timer)
    }
    return target.info.presentation.name
  }

  /**
   * Puts back the picks a conversation held when it was released.
   *
   * A held pick is a preference rather than an order. One the reopened
   * conversation has no place for (a control the agent now greys, or a value it
   * no longer offers) is dropped and logged, the way `createSession` drops a
   * stored pick it has no place for; it is not a reason the conversation cannot
   * be opened. A pick whose write fails for any other reason fails the reopen,
   * and the picks are spent either way, so one that fails once cannot fail
   * every reopen after it.
   */
  async #restoreRestedPicks(runtime: AgentRuntime, live: AgentSession, id: SessionId, check: () => void = () => {}, explicit: ReadonlySet<string> = new Set()): Promise<void> {
    const held = this.registry.forReopen(runtime.info.id, id)
    // Held in this process wins; after a restart nothing is held, and the
    // picks the last turn ran on are what the conversation comes back to.
    const remembered = held?.restedOptions ? null : this.#lastPicks.of(runtime.info.id, id)
    const stored: Record<string, unknown> | undefined = held?.restedOptions ?? remembered?.picks
    if (!stored) return
    // An entry written before categories were kept (#2570) can only have held a
    // model or a thought level, since those are the only picks ever saved. A
    // control the agent has since renamed or removed is told apart by its value:
    // an effort word, or a choice of a thought-level control it still has, is an
    // effort; anything else was the model. A control still present is read from
    // its own category, as before.
    // Approvals is never a model, whether or not the agent still has it.
    const legacyModel = (optionId: string): boolean => {
      if (!remembered || remembered.categories || optionId === HOST_APPROVALS_OPTION_ID || live.options().some(option => option.id === optionId)) return false
      const value = String(remembered.picks[optionId])
      return !LEGACY_EFFORT_WORDS.has(value.toLowerCase()) &&
        !live.options().some(option => option.type === 'select' && option.category === 'thought_level' && option.choices.some(choice => choice.value === value))
    }
    const isModel = (optionId: string): boolean => { const one = live.options().find(option => option.id === optionId); return optionId === 'model' || one?.category === 'model' || remembered?.categories?.[optionId] === 'model' || legacyModel(optionId) }
    // What this reopen named itself (its options, its route, a seat's or
    // role's configured model) was asked for just now, and wins over what a
    // turn once ran on. A model named for the reopen (`model` stands for it,
    // whatever the agent calls its control) passes over every model control,
    // so one declared under an id of its own cannot put the old model back.
    const overridden = (optionId: string): boolean => explicit.has(optionId) || (explicit.has('model') && isModel(optionId))
    const picks: Record<string, unknown> = remembered ? Object.fromEntries(Object.entries(stored).filter(([optionId]) => !overridden(optionId))) : stored
    let rewrite: { picks: Record<string, string>, labels: Record<string, string>, categories: Record<string, 'model' | 'thought_level'> } | null = null
    try {
      // The model first: what effort levels exist depends on it.
      const ordered = Object.entries(picks).sort(([a], [b]) => Number(isModel(b)) - Number(isModel(a)))
      const standing = this.#evidence.seats.latestOf(runtime.info.id, String(id))?.standing
      for (const [optionId, value] of ordered) {
        check()
        const option = live.options().find(one => one.id === optionId)
        if (option?.currentValue === value) continue
        const refusal = seatApprovalsRefusal(optionId, value as OptionValue, standing) ??
          (option ? refuseOptionValue(option, value as OptionValue) : 'The control is no longer available.')
        if (refusal) {
          this.#logger.info('a held pick has no place in the reopened conversation', {
            runtime: runtime.info.id, session: String(id), option: optionId, reason: refusal,
          })
          // A model the agent no longer offers is the one pick the person
          // would otherwise find out about from a different reply.
          if (remembered && isModel(optionId) && (!option || option.type === 'select')) {
            const current = option ?? live.options().find(one => one.id === 'model' || one.category === 'model')
            const now = current?.type === 'select'
              ? current.choices.find(choice => choice.value === current.currentValue)?.label ?? String(current.currentValue) : null
            // Said once per reopen, however many stale model controls the entry
            // holds, and written once: every removal lands in the same rewrite.
            if (!rewrite) {
              const was = remembered.labels[optionId] ?? String(value)
              this.#onEvent(runtime.info.id, { type: 'notice', class: 'conversation', kind: 'conversation:model-unavailable', sessionId: id, level: 'warning',
                message: `This conversation last ran on ${was}, which ${runtime.info.presentation.name} no longer offers. ${now ? `It is on ${now} now. Choose a model to change it.` : 'The agent now chooses its model.'}` })
              // A legacy entry is migrated as it is rewritten: what is kept is classified once.
              const categories: Record<string, 'model' | 'thought_level'> = { ...remembered.categories }
              if (!remembered.categories) for (const key of Object.keys(remembered.picks)) if (key !== HOST_APPROVALS_OPTION_ID) categories[key] = isModel(key) ? 'model' : 'thought_level'
              rewrite = { picks: { ...remembered.picks }, labels: { ...remembered.labels }, categories }
            }
            // Forget the stale control and remember its replacement, or clear
            // the entry when the agent no longer exposes a model.
            delete rewrite.picks[optionId]; delete rewrite.labels[optionId]; delete rewrite.categories[optionId]
            if (current?.type === 'select') {
              rewrite.picks[current.id] = String(current.currentValue)
              rewrite.labels[current.id] = now!
              rewrite.categories[current.id] = 'model'
            }
          }
          continue
        }
        try {
          await live.setOption(optionId, value as OptionValue)
        } catch (error) {
          // An agent that now declares a control under the host's Approvals id
          // refuses the remembered choice (the adapter never writes it there):
          // the pick is dropped, not a reason the conversation cannot reopen.
          if (optionId !== HOST_APPROVALS_OPTION_ID || !(error instanceof OptionRefusedError)) throw error
          this.#logger.info('a held pick has no place in the reopened conversation', {
            runtime: runtime.info.id, session: String(id), option: optionId, reason: error.message,
          })
        }
        check()
      }
    } finally {
      if (rewrite) void this.#lastPicks.set(runtime.info.id, id, rewrite)
        .catch(error => this.#logger.warn('the picks a turn ran on could not be saved', { runtime: runtime.info.id, error: String(error) }))
      try { check(); if (held?.restedOptions === picks) delete held.restedOptions } catch { /* A later opener still owns these picks. */ }
    }
  }

  async #prepareReopenTranscript(runtime: RuntimeId, id: SessionId, check: () => void = () => {}): Promise<void> {
    // Rehydrate an existing durable body before the runtime can synchronously
    // announce a replay. This gives that replay the current record and exact
    // observed base, so it cannot replace a richer, unbound startup snapshot.
    if (!this.registry.get(runtime, id) && !this.#sessionIndex.isRemoved(runtime, id)) {
      const kept = await this.#transcripts.recover(runtime, id)
      check()
      if (kept && !this.registry.get(runtime, id) && !this.#sessionIndex.isRemoved(runtime, id)) {
        const base = this.#transcripts.observeBase(kept, false)
        if (base) {
          const record = this.registry.upsert(kept, null)
          this.#durableTranscriptBases.set(record, base)
          this.#transcripts.bindBase(record.session, record.bodyGeneration, base)
          this.#transcripts.record(record.session, { generation: record.bodyGeneration, revision: record.bodyRevision, authorityEpoch: record.bodyAuthorityEpoch })
        }
      }
    }
  }

  /** Host work may outlive an adapter generation, including after owner death. */
  readonly #hostReopenWork = new Map<string, { callers: number; work: number; current: () => boolean; owner?: object; approvals: Map<string, Approval> }>()

  /** Questions raised during load belong to that exact pending adapter owner. */
  #pendingReopenApprovals(runtime: RuntimeId, id: SessionId, source?: AgentRuntime): Map<string, Approval> | undefined {
    const pending = this.#hostReopenWork.get(String(sessionKey(runtime, id)))
    const adapter = source ?? this.#runtimes.get(runtime)
    return pending?.owner && pending.current() && adapter?.resumeOwner?.(id) === pending.owner ? pending.approvals : undefined
  }

  #coordinatedReopen<U>(runtime: AgentRuntime, id: SessionId, optionsOf: (check: () => void) => Promise<Partial<import('@harnessdesk/protocol').SessionOptions>>,
    complete: (live: AgentSession, authority: OpenAuthority) => Promise<U>): Promise<U> {
    if (!runtime.resumeOwner || !runtime.beginResumeAttempt) return Promise.reject(new OpenUnavailableError())
    const hostKey = String(sessionKey(runtime.info.id, id))
    const observedOwner = runtime.resumeOwner(id)
    let held = this.#hostReopenWork.get(hostKey)
    if (held && !held.current()) return Promise.reject(new OpenUnavailableError())
    const live = this.registry.get(runtime.info.id, id)?.live
    if (live && this.#unfinalizedReopens.has(live) && !held) return Promise.reject(new OpenUnavailableError())
    if (!held) { held = { callers: 0, work: 0, current: () => true, approvals: new Map() }; this.#hostReopenWork.set(hostKey, held) }
    const fence = held
    const release = () => { if (!fence.callers && !fence.work && this.#hostReopenWork.get(hostKey) === fence) this.#hostReopenWork.delete(hostKey) }
    fence.callers++
    const open = () => this.registry.coordinatedAdmission(runtime.info.id, id, observedOwner, (authority, bindOwner, admission) => {
      fence.current = authority.current
      let owner: object | undefined
      const openedAtStart = this.registry.opens(runtime.info.id, id).opened
      let attempt: import('@harnessdesk/protocol').RuntimeResumeAttempt | undefined
      const ownsHandle = (live: AgentSession) => attempt?.ownsHandle?.(live) === true
      let withheld = false, died!: () => void
      const death = new Promise<void>(resolve => { died = resolve })
      const key = String(sessionKey(runtime.info.id, id))
      const unsubscribe = runtime.onResumeOwnerDied?.(dead => {
        if (dead !== owner) return
        fence.approvals.clear()
        if (this.#withheldResumeEvents.get(key) === owner) this.#withheldResumeEvents.delete(key)
        died()
      })
      const preparedAttempt = ownedResumePreparation<AgentSession, Partial<import('@harnessdesk/protocol').SessionOptions>, AgentSession>(
      async (start, check) => {
        const rest = this.#restingSessions.get(key), restHandle = this.#restingHandles.get(key)
        if (rest && restHandle) {
          const waiting = { promise: rest, handle: restHandle, authority }
          this.#admissionRests.set(key, waiting)
          try { await rest } finally { if (this.#admissionRests.get(key) === waiting) this.#admissionRests.delete(key) }
          check()
        }
        await this.#waitForRuntimeStop(runtime)
        check()
        const health = runtime.health()
        const runtimeKey = String(runtime.info.id)
        const mayStart = health.state === 'idle' || this.#coldRuntimes.has(runtimeKey) || this.#startingRuntimes.has(runtimeKey) || this.#directRuntimeStarts.has(runtimeKey)
        if (health.state !== 'ready' && mayStart) {
          const starting = this.#beginRuntimeStart(runtime, false)
          const waiting = { promise: starting, admission }
          this.#admissionStarts.set(key, waiting)
          try { await starting } finally { if (this.#admissionStarts.get(key) === waiting) this.#admissionStarts.delete(key) }
          check()
        }
        owner = runtime.resumeOwner!(id)
        bindOwner(owner)
        check()
        const options = await optionsOf(check)
        check()
        const existing = this.registry.get(runtime.info.id, id)?.live
        if (existing) {
          const live = await start(options)
          check()
          return this.#publishReattach(runtime, id, { live, reopened: null, priorLive: true }, authority, openedAtStart, ownsHandle, () => { withheld = true; this.#withheldResumeEvents.set(key, owner!) })
        }
        const prepared = await this.#prepareReattach(runtime, id, options.route, start, check, options, async (live, error, priorLive) => {
          const current = this.registry.get(runtime.info.id, id)?.live
          if (priorLive || current && current !== live || this.registry.opens(runtime.info.id, id).opened !== openedAtStart || !ownsHandle(live) || !authority.exclusive()) {
            withheld = true
            this.#withheldResumeEvents.set(key, owner!)
            if (!priorLive && current === live) { const record = this.registry.get(runtime.info.id, id); if (record) { record.live = null; record.detached = true } }
            return
          }
          authority.closeFailure(new Error(this.#cannotReopen(runtime, error)))
          await live.close().catch((closeError: unknown) => this.#logger.warn('a handle the reopen could not finish with did not close', {
            runtime: runtime.info.id, session: String(id), error: String(closeError),
          }))
        })
        check()
        return this.#publishReattach(runtime, id, prepared, authority, openedAtStart, ownsHandle, () => { withheld = true; this.#withheldResumeEvents.set(key, owner!) })
      },
      selected => {
        if (!owner) throw new OpenUnavailableError()
        fence.owner = owner
        attempt = runtime.beginResumeAttempt!(id, selected, owner)
        return attempt
      },
    )
      fence.work++
      return {
        result: preparedAttempt.result.finally(() => { if (!withheld) unsubscribe?.(); fence.work--; release() }),
        retire: async state => {
          fence.approvals.clear()
          fence.work++
          try {
            await preparedAttempt.retire(state)
            if (withheld) await death
            unsubscribe?.()
          } finally { fence.work--; release() }
        },
      }
    }, async (live, authority) => {
      fence.work++
      try { return await complete(live, authority) }
      finally { fence.work--; release() }
    })
    return this.#withRuntimeActivity(runtime, open, String(id)).finally(() => { fence.callers--; release() })
  }

  async #reattach(runtime: AgentRuntime, id: SessionId, route?: ResolvedModelRoute): Promise<AgentSession> {
    const prepared = await this.#prepareReattach(runtime, id, route)
    return this.#publishReattach(runtime, id, prepared)
  }

  /** Prepare the same frozen inputs and adapter handle before publishing the reopened conversation. */
  async #prepareReattach(runtime: AgentRuntime, id: SessionId, route?: ResolvedModelRoute,
    start?: (options: Partial<import('@harnessdesk/protocol').SessionOptions>) => Promise<AgentSession>,
    check: () => void = () => {}, options: Partial<import('@harnessdesk/protocol').SessionOptions> = {},
    cleanup?: (live: AgentSession, error: unknown, priorLive: boolean) => Promise<void>): Promise<{ live: AgentSession; reopened: ReopenedSeat | null; priorLive: boolean }> {
    const priorLive = !!this.registry.get(runtime.info.id, id)?.live
    check()
    if (this.#coldRuntimes.has(String(runtime.info.id)) || this.#startingRuntimes.has(String(runtime.info.id))) await this.#ensureStarted(runtime)
    check()
    const name = runtime.info.presentation.name
    const health = runtime.health()
    if (health.state !== 'ready' && health.state !== 'idle') {
      // Not a restart this can heal: the agent is not running at all, and
      // saying why beats offering to reopen something into nothing.
      throw new Error(
        `${name} is not running${health.state === 'unavailable' && health.message ? `: ${health.message}` : '.'}`,
      )
    }
    if (!runtime.info.capabilities.resume) {
      throw new SessionGoneError(
        `${name} cannot reopen a conversation after it restarts, so this one has ended. Start a new one — what you typed is still in the box.`,
      )
    }
    await this.#prepareReopenTranscript(runtime.info.id, id, check)
    check()
    let live: AgentSession | undefined
    // A Seat that froze attachments reopens on that same filter, revalidated
    // — never on the runtime's own defaults, which would load every ambient
    // skill and server its approval was there to keep out.
    const reopened = await this.#reopenAttachments(runtime, id)
    check()
    const restored = await this.#sessionWorktrees.prepare(runtime.info.id, id, check, options)
    check()
    try {
      const environment = await this.#context.laneEnvironment.forSession(String(runtime.info.id), String(id))
      check()
      const frozen = this.#evidence.seats.latestKeptOf(runtime.info.id, String(id))
      const standing = this.#evidence.seats.latestOf(runtime.info.id, String(id))?.standing
      const adapter = start ? new Proxy(runtime, { get(target, key) {
        if (key === 'resumeSession') return (_id: SessionId, selected: Partial<import('@harnessdesk/protocol').SessionOptions>) => start(selected)
        return Reflect.get(target, key, target)
      } }) : runtime
      live = await resumeSeatSession(adapter, id, {
        ...options,
        ...(restored.cwd ? { cwd: restored.cwd, knownCwd: restored.cwd } : {}),
        ...(route ? { route } : {}),
        ...(frozen?.runtimeServers !== undefined ? { runtimeServers: frozen.runtimeServers } : {}),
        ...(standing?.kind === 'ceiling' ? { requestedCeiling: standing.level } : {}),
        // Whether limits a person stored narrow it is said to the agent as it is opened, by the host's runtime (`register`): it answers
        // nothing on its own in a conversation they narrow.
        ...(environment ? { environment } : {}),
        ...(reopened ? { attachments: reopened.prepared.input } : {}),
      }, this.#evidence.seats.latestOf(runtime.info.id, String(id))?.checkout.cwd)
      check()
      await this.#restoreRestedPicks(runtime, live, id, check, new Set([
        ...Object.keys(options.options ?? {}),
        ...(options.model || options.route?.model ? ['model'] : []),
      ]))
      check()
    } catch (error) {
      // The adapter hands a handle it still holds to the next resume, picks and
      // all, so one this reopen resumed and could not finish with must not
      // outlive it: every later open would be handed the same stale handle.
      let current = true
      try { check() } catch { current = false }
      if (live && current && cleanup) await cleanup(live, error, priorLive)
      else if (live && current && !start) {
        await live.close().catch((closeError: unknown) => this.#logger.warn('a handle the reopen could not finish with did not close', {
          runtime: runtime.info.id, session: String(id), error: String(closeError),
        }))
      }
      if (!current || error instanceof OpenUnavailableError) throw new OpenUnavailableError()
      if (isSessionBusy(error)) throw await this.#busyElsewhere(runtime, id, error)
      // These typed failures name the runtime process, not the conversation.
      // Keep the code so #teamLive can distinguish a stopped agent from a
      // conversation that the running agent refused to reopen.
      if (isRuntimeDown(error) || error instanceof SessionContinuationAvailableError) throw error
      // The sentence is the same either way; what differs is whether asking
      // again could help. The adapter's own "gone", or the agent answering
      // that the id names nothing, settles it — and keeps its code, so a
      // caller can tell without reading English. Anything else is a reopen
      // that merely failed.
      const sentence = this.#cannotReopen(runtime, error)
      throw isFolderGone(error)
        ? new SessionFolderGoneError(sentence, folderGoneOf(error))
        : isSessionGone(error) || reopenRefusedByAgent(error)
          ? new SessionGoneError(sentence)
          : new Error(sentence)
    }
    return { live, reopened, priorLive }
  }

  /** Restore and publish the prepared handle using the host's normal transcript and attachment path. */
  async #publishReattach(runtime: AgentRuntime, id: SessionId, prepared: { live: AgentSession; reopened: ReopenedSeat | null; priorLive: boolean }, authority?: OpenAuthority, openedAtStart?: number, ownsHandle?: (live: AgentSession) => boolean, withhold?: () => void): Promise<AgentSession> {
    const check = () => { if (authority && !authority.current()) throw new OpenUnavailableError() }
    check()
    const { live, reopened, priorLive } = prepared
    const alreadyAttached = this.registry.get(runtime.info.id, id)?.live === live
    // The same fold `session/resume` does: the transcript from the read, the
    // settings and options from the handle, which is the only place they are.
    const transcript = await this.#read(runtime, live.id, check)
    check()
    const session: Session = { ...transcript, settings: live.settings(), options: live.options() }
    const removed = this.#sessionIndex.isRemoved(runtime.info.id, id)
    if (removed) {
      // Keep the record withheld through every part of the open that can
      // fail, then restore its queue before attaching the resumed handle.
      if (reopened) await this.#finishReopen(runtime, live, reopened, authority, priorLive, openedAtStart, ownsHandle, withhold)
      check()
      this.#context.sessionIndex.reopen(session)
    }
    check()
    const needsReceipt = !!reopened && !removed && !priorLive && !!authority
    if (needsReceipt) this.#unfinalizedReopens.add(live)
    authority?.published()
    const previousLive = this.registry.get(runtime.info.id, id)?.live
    if (previousLive && previousLive !== live) this.#unfinalizedApprovals.delete(previousLive)
    const record = this.registry.upsert(session, live)
    this.#context.sessions.noteReconciled(record, transcript)
    this.#recordSessionIndex(record.session, true)
    if (reopened && !removed) await this.#finishReopen(runtime, live, reopened, authority, priorLive, openedAtStart, ownsHandle, withhold)
    check()
    if (reopened) this.registry.recordAttachmentSeat(runtime.info.id, live.id, reopened.seat.id)
    if (needsReceipt) this.#unfinalizedReopens.delete(live)
    // The limits the conversation stores are held again on the handle it has now, before anything is said of it or asked of it:
    // what the handle it had before was set to proves nothing of this one.
    await this.#holdOpened(runtime.info.id, id, live, authority, true)
    check()
    // Loading can ask before upsert, including while a removed conversation is
    // still hidden. Neither policy nor a human may answer until finalization.
    const pending = this.#pendingReopenApprovals(runtime.info.id, id, runtime) ?? new Map<string, Approval>()
    for (const approvalId of this.#unfinalizedApprovals.get(live) ?? []) {
      const approval = record.approvals.get(approvalId)
      if (approval) pending.set(approvalId, approval)
    }
    this.#unfinalizedApprovals.delete(live)
    for (const [approvalId, approval] of pending) {
      check()
      if (this.registry.get(runtime.info.id, id)?.live !== live) break
      pending.delete(approvalId)
      this.#foldEvent(runtime.info.id, { type: 'approval/requested', approval })
    }
    if (!alreadyAttached) this.#loadoutHandles.delete(live)
    this.#observeLoadout(runtime, id, record.session.cwd)
    this.#logger.info('reopened a conversation whose agent had restarted', {
      runtime: runtime.info.id,
      session: String(id),
    })
    // A restarted agent re-declares what it offers, and the composer is
    // drawing the old process's answer until it is told.
    this.#push({
      method: 'event',
      params: {
        runtime: runtime.info.id,
        // As the registry now holds them, which is the handle's plus the Agent it was seated as, and the host's judgement
        // of its extra folders. The handle's own, where the registry holds none, is laid under the same two: what an
        // agent reports of either is not the host's to repeat.
        event: {
          type: 'session/settings',
          sessionId: id,
          settings: grantedSettings(
            record.session.settings ?? judgedSettings(seatedSettings(live.settings(), record.seatedAs), record.rootsJudged),
            this.#grantViewOf(String(runtime.info.id), String(id)),
          ),
        },
      },
    })
    this.#push({
      method: 'event',
      params: {
        runtime: runtime.info.id,
        event: { type: 'session/options', sessionId: id, options: live.options() },
      },
    })
    return record.live ?? live
  }

  /** A cheap stat of the previously named source needs no agent process or body read. */
  async #sourceState(runtime: AgentRuntime, id: SessionId) {
    if (!runtime.info.capabilities.sourceTranscript || !runtime.sourceOf) return null
    const saved = await this.#transcripts.source(runtime.info.id, id)
    if (saved) {
      try {
        const current = await stat(saved.path)
        const source = { path: saved.path, mtimeMs: current.mtimeMs, size: current.size }
        return { kind: source.mtimeMs === saved.mtimeMs && source.size === saved.size ? 'unchanged' as const : 'changed' as const, source }
      } catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          // Archive or a project move may relocate the same agent-owned record.
          try {
            const source = await runtime.sourceOf(id)
            return source ? { kind: 'changed' as const, source } : { kind: 'gone' as const, source: null }
          } catch { return { kind: 'changed' as const, source: null } }
        }
        // Permission and I/O errors are not evidence that a record is gone.
      }
    }
    try { return { kind: 'changed' as const, source: await runtime.sourceOf(id) } }
    catch { return { kind: 'changed' as const, source: null } }
  }

  /**
   * A session's transcript, for a client that is about to show it.
   *
   * A conversation this host is driving through a turn is better known here
   * than in the agent's own store: we watched every event of it, and the store
   * has not been told most of them yet. Asking the store then — which is what
   * every switch back to a working conversation does — used to answer with a
   * turn that had no items in it, or no turn at all. So while a turn is in
   * flight the held transcript *is* the read; the rest of the time the store is
   * asked, and what it says is folded in (`SessionRegistry.upsert`).
   */
  #beginHistoryRead(runtime: RuntimeId, id: SessionId): () => void {
    const key = String(sessionKey(runtime, id))
    this.#historyReads.set(key, (this.#historyReads.get(key) ?? 0) + 1)
    return () => {
      const remaining = this.#historyReads.get(key)! - 1
      if (remaining) this.#historyReads.set(key, remaining)
      else this.#historyReads.delete(key)
    }
  }

  readonly #deferredRegistryMutations = new Map<string, { record: SessionRecord; previous: Session }>()

  #beginTranscriptOperation(runtime: RuntimeId, id: SessionId): () => void {
    const key = String(sessionKey(runtime, id))
    this.#transcriptOperations.set(key, (this.#transcriptOperations.get(key) ?? 0) + 1)
    const record = this.registry.get(runtime, id)
    record?.invalidateBodyRevision()
    if (record) this.#invalidateTranscriptCache(record)
    return () => {
      const remaining = this.#transcriptOperations.get(key)! - 1
      if (remaining) this.#transcriptOperations.set(key, remaining)
      else this.#transcriptOperations.delete(key)
      if (record && this.registry.get(runtime, id) === record) {
        record.invalidateBodyRevision()
        this.#invalidateTranscriptCache(record)
      }
      if (!remaining) {
        const deferred = this.#deferredRegistryMutations.get(key)
        this.#deferredRegistryMutations.delete(key)
        if (deferred && this.registry.get(runtime, id) === deferred.record && deferred.previous.turns.some(turn =>
          turn.status === 'inProgress' && deferred.record.session.turns.some(next => next.id === turn.id && next.status !== 'inProgress'))) {
          this.#recordRegistryMutation(deferred.record, deferred.previous)
        }
      }
    }
  }

  async #read(runtime: AgentRuntime, id: SessionId, check: () => void = () => {}): Promise<Session> {
    check()
    const address = { runtime: runtime.info.id, sessionId: id }
    const active = this.#sessionIndex.conversations.read(address)?.segments.at(-1)
    if (active && (active.runtime !== address.runtime || active.sessionId !== id))
      return this.registry.get(address.runtime, id)?.session.itemsLoaded ? this.registry.get(address.runtime, id)!.session
        : this.#readTranscript(runtime, id, false, undefined, check)
    const finishRead = this.#beginTranscriptOperation(runtime.info.id, id)
    const finishHistoryRead = this.#beginHistoryRead(runtime.info.id, id)
    try {
      if (this.#sessionIndex.get(runtime.info.id, id)?.archived) await archiveConversation(this.#context, { runtime: runtime.info.id, sessionId: id, archived: false }, check)
      check()
      const restored = await this.#sessionWorktrees.prepare(runtime.info.id, id, check)
      check()
      const pending = this.registry.get(runtime.info.id, id)
      if (pending) this.#clearSettledHistoryPending(pending)
      let read: Session
      if (pending?.transcriptIncomplete && !this.#restorePendingTranscript(pending)) {
        read = await this.#pendingTranscriptView(pending)
      } else if (pending && this.#recoveredTranscriptBases.has(pending.bodyGeneration)) {
        this.#saveRecoveredTranscript(pending)
        await this.#recoveredTranscriptBases.get(pending.bodyGeneration)?.saving
        check()
        if (this.registry.get(runtime.info.id, id) !== pending) throw new Error('The conversation changed while its history was being recovered.')
        read = this.#recoveredTranscriptBases.has(pending.bodyGeneration) ? this.#historyPendingView(pending) : { ...pending.session }
      } else read = await this.#readTranscript(runtime, id, true, undefined, check)
      check()
      // Restoring an archived worktree can replace its directory and update the index.
      const indexed = this.#sessionIndex.get(runtime.info.id, id)
      const cwd = restored.cwd || indexed?.cwd || read.cwd
      const binding = indexed?.folderBinding
      const session = this.#preserveReadRecency({ ...read, cwd, ...(binding !== undefined ? { folderBinding: binding } : {}),
        ...(restored.warning ? { worktreeWarning: restored.warning } : {}) })
      if (read.historyPending) {
        return session
      }
      this.#transcripts.rememberReadBase(session, this.#transcripts.readBase(read))
      const protectedBase = this.#protectedReadBases.get(read)
      if (protectedBase) {
        return this.#holdProtectedRead(session, protectedBase)
      }
      this.#recordSessionIndex(session, true)
      // A closed source-less replay may contain new work without desk events.
      // Save its new version before release reuses the persisted timestamp.
      if (!this.#sessionIndex.isRemoved(runtime.info.id, id) && !this.#recoveredTranscriptBases.has(this.registry.get(runtime.info.id, id)?.bodyGeneration ?? '') && !runtime.info.capabilities.sourceTranscript &&
        (this.#sessionIndex.isImported(runtime.info.id, id) || !this.registry.get(runtime.info.id, id)?.live)) {
        const owner = this.#readBaseOwner(session)
        const result = await this.#transcripts.refresh(session, null, this.#transcripts.readBase(read), check)
        check()
        if (!result.saved) return this.#holdProtectedRead(session, result.base)
        else {
          const verified = result.base
          this.#transcripts.rememberReadBase(session, verified)
          this.#adoptReadBase(session, owner, verified)
        }
      }
      return session
    } finally {
      finishHistoryRead()
      finishRead()
    }
  }

  #preserveReadRecency(session: Session): Session {
    const key = String(sessionKey(session.runtime, session.id))
    const indexed = this.#indexPending.get(key) ?? this.#sessionIndex.get(session.runtime, session.id)
    // A held body owns its timing; index rows can be sparse lifecycle metadata.
    const held = this.registry.get(session.runtime, session.id)?.session
    const timing = held?.itemsLoaded ? held : indexed
    return timing ? { ...session, ...(held?.itemsLoaded ? { createdAt: held.createdAt } : {}), updatedAt: timing.updatedAt } : session
  }

  async #cacheRead(session: Session, source: SessionSource | null, base?: import('./transcripts.js').DurableTranscriptBase, check: () => void = () => {}): Promise<Session> {
    check()
    const stable = this.#preserveReadRecency(session)
    this.#recordSessionIndex(stable, true)
    // A successful explicit read admits a removed row only after returning to
    // session/read; do not write through its tombstone before that decision.
    if (this.#sessionIndex.isRemoved(stable.runtime, stable.id)) return stable
    const owner = this.#readBaseOwner(stable)
    const result = await this.#transcripts.refresh(stable, source, base, check)
    check()
    if (!result.saved) this.#protectedReadBases.set(stable, result.base)
    else {
      const verified = result.base
      this.#transcripts.rememberReadBase(stable, verified)
      this.#adoptReadBase(stable, owner, verified)
    }
    return stable
  }

  /** A successful full agent read may establish a verified-missing initial base. */
  #admitFirstReadBase(read: Session): void {
    const record = this.registry.get(read.runtime, read.id)
    if (!record || this.#sessionIndex.isRemoved(read.runtime, read.id) || this.#durableTranscriptBases.has(record) ||
        record.transcriptIncomplete || record.session.partialHistory || !record.session.itemsLoaded ||
        read.partialHistory || !read.itemsLoaded || !this.#transcripts.ownsUnboundWrite(record.session, record.bodyGeneration, record.bodyAuthorityEpoch)) return
    const base = this.#transcripts.observeBase(record.session, true)
    if (base?.kind !== 'missing') return
    this.#durableTranscriptBases.set(record, base)
    this.#transcripts.bindBase(record.session, record.bodyGeneration, base)
  }

  #readBaseOwner(session: Session): { record: SessionRecord; revision: number; epoch: number } | undefined {
    const record = this.registry.get(session.runtime, session.id)
    return record ? { record, revision: record.bodyRevision, epoch: record.bodyAuthorityEpoch } : undefined
  }

  #adoptReadBase(session: Session, owner: { record: SessionRecord; revision: number; epoch: number } | undefined, base: import('./transcripts.js').DurableTranscriptBase | undefined): void {
    if (!owner || !base || this.registry.get(session.runtime, session.id) !== owner.record ||
        owner.record.bodyRevision !== owner.revision || owner.record.bodyAuthorityEpoch !== owner.epoch ||
        !this.#transcripts.matchesBase(session, base)) return
    this.#durableTranscriptBases.set(owner.record, base)
    this.#transcripts.bindBase(owner.record.session, owner.record.bodyGeneration, base)
  }

  async #readTranscript(runtime: AgentRuntime, id: SessionId, allowReopen = true, admitCwd?: DispatchAdmission<string>, check: () => void = () => {}): Promise<Session> {
    check()
    const finishRead = this.#beginTranscriptOperation(runtime.info.id, id)
    const finishHistoryRead = this.#beginHistoryRead(runtime.info.id, id)
    try {
      const pending = this.registry.get(runtime.info.id, id)
      if (pending?.transcriptIncomplete && !this.#restorePendingTranscript(pending)) {
        if (admitCwd) throw Object.assign(new Error('The chat project location cannot be verified while its history is unsaved.'), { wireCode: 'historyUnavailable' })
        return this.#pendingTranscriptView(pending)
      }
      if (pending) this.#clearSettledHistoryPending(pending)
      try {
        const read = await this.#readTranscriptUntracked(runtime, id, allowReopen, admitCwd, check)
        this.#backfillOpening(read)
        return read
      } catch (error) {
        check()
        // Only a refused persistence operation permits this projection. Runtime,
        // scope and programming errors retain their original meaning.
        const record = this.registry.get(runtime.info.id, id)
        if (error instanceof TranscriptSaveRefusedError && admitCwd) throw Object.assign(
          new Error('The chat project location cannot be verified while its history is unsaved.', { cause: error }), { wireCode: 'historyUnavailable' })
        if (error instanceof TranscriptSaveRefusedError && !admitCwd && record &&
            this.#transcripts.hasProtectedChanges(runtime.info.id, id)) return this.#pendingTranscriptView(record)
        throw error
      }
    }
    finally { finishHistoryRead(); finishRead() }
  }

  /**
   * A row written before the index kept openings has neither a title nor an opening, and every list that reads it
   * calls it untitled. The first whole body read for it (the window opening it, a phone reading it) fills the opening
   * in; a row that has either is left as it is.
   */
  #backfillOpening(session: Session): void {
    if (!session.itemsLoaded || session.partialHistory) return
    const row = this.#sessionIndex.get(session.runtime, session.id)
    if (!row || row.title || row.preview) return
    const opening = (session.preview ?? firstAsk(session))?.slice(0, 120)
    if (opening) this.#sessionIndex.fillOpening(session.runtime, session.id, opening)
  }

  /** Check a silent read against the exact retained body before it can be saved. */
  async #gateReplayRead(runtime: AgentRuntime, raw: Session, check: () => void = () => {}): Promise<{ record: SessionRecord; revision: number; epoch: number } | undefined> {
    const held = this.registry.get(runtime.info.id, raw.id)
    if (!held || held.transcriptIncomplete || held.running.size > 0) return undefined
    const revision = held.bodyRevision, epoch = held.bodyAuthorityEpoch
    const descriptor = this.#recoveryDescriptors.get(held.bodyGeneration)
    const turns = held.session.itemsLoaded ? held.session.turns : descriptor
      ? descriptor.durableIdentity ? this.#transcripts.readRetainedTurnsAtBase(runtime.info.id, raw.id, descriptor.durableIdentity) : null
      : this.#transcripts.readRetainedTurns(runtime.info.id, raw.id)
    const verified = turns && (held.session.itemsLoaded || !descriptor || createHash('sha256').update(canonicalTranscriptBody(turns).canonical).digest('hex') === descriptor.identity)
    // A newer independently readable SQLite body can legitimately supersede
    // the old released descriptor (for example after a source refresh).
    const durable = !verified && descriptor ? await this.#transcripts.recover(runtime.info.id, raw.id).catch(() => null) : null
    check()
    if (this.registry.get(runtime.info.id, raw.id) !== held || held.bodyRevision !== revision || held.bodyAuthorityEpoch !== epoch) {
      throw Object.assign(new Error('Conversation history changed while it was being read.'), { wireCode: 'historyUnavailable' })
    }
    const basis = verified ? turns : durable?.itemsLoaded ? durable.turns : null
    const replay = basis ? reconcileProseReplay(raw, { turns: basis }) : null
    if (replay?.kind === 'ambiguous' || (!basis && !held.session.itemsLoaded && !!descriptor)) {
      // The ordinary event path owns hydration, conflict capture and fencing.
      this.#onEvent(runtime.info.id, { type: 'session/started', session: raw }, runtime)
    }
    return replay?.kind !== 'ambiguous' && replay?.advanced === true && !raw.usage ? { record: held, revision, epoch } : undefined
  }

  /** Clear only an unchanged owner's stale usage, after enrichment succeeds. */
  #clearAdvancedReplayUsage(runtime: RuntimeId, id: SessionId, proof: { record: SessionRecord; revision: number; epoch: number } | undefined): void {
    if (proof && this.registry.get(runtime, id) === proof.record && proof.record.bodyRevision === proof.revision &&
        proof.record.bodyAuthorityEpoch === proof.epoch && proof.record.session.usage) {
      proof.record.session = { ...proof.record.session, usage: null }
    }
  }

  async #readTranscriptUntracked(runtime: AgentRuntime, id: SessionId, allowReopen = true, admitCwd?: DispatchAdmission<string>, check: () => void = () => {}): Promise<Session> {
    check()
    const held = this.registry.get(runtime.info.id, id)
    if (held && this.#recoveredTranscriptBases.has(held.bodyGeneration)) {
      if (admitCwd) throw Object.assign(new Error('The chat project location cannot be verified while its history is unsaved.'), { wireCode: 'historyUnavailable' })
      return this.#historyPendingView(held)
    }
    if (held?.live && held.session.itemsLoaded && held.running.size > 0) {
      await admitCwd?.(held.live.settings().cwd)
      return held.session
    }
    // Reading the desk's own history needs no working agent process.
    const health = runtime.health()
    if (health.state === 'unavailable' && health.reason !== 'unknown' && !held?.live) {
      if (admitCwd) throw new Error('The chat project location cannot be verified while its agent is unavailable.')
      const kept = await this.#transcripts.recover(runtime.info.id, id) ??
        await readKeptTranscriptFile(join(this.#state.directory, 'transcripts'), runtime.info.id, id)
      if (kept) return { ...kept, deskCopy: true }
    }
    check()
    const scoped = await this.#scopedRead(runtime, id, allowReopen, check)
    check()
    if (scoped) {
      if (admitCwd) throw new Error('The chat project location cannot be verified from its retained transcript.')
      return scoped
    }
    const source = await this.#sourceState(runtime, id)
    check()
    if (!admitCwd && source && source.kind !== 'changed') {
      const cached = await this.#transcripts.recover(runtime.info.id, id)
      if (cached) return { ...held?.session, ...cached, deskCopy: source.kind === 'gone' }
    }
    try {
      await this.#prepareReopenTranscript(runtime.info.id, id, check)
      check()
      const raw = await runtime.readSession(id)
      check()
      const advancedWithoutUsage = await this.#gateReplayRead(runtime, raw, check)
      check()
      const replayed = this.registry.get(runtime.info.id, id)
      if (replayed?.transcriptIncomplete) {
        if (admitCwd) throw Object.assign(new Error('The chat project location cannot be verified while its history is unsaved.'), { wireCode: 'historyUnavailable' })
        return this.#pendingTranscriptView(replayed)
      }
      // The index owns the desk's display location, not proof of a runtime
      // transcript's scope. Check the body being returned before replacing cwd.
      await admitCwd?.(raw.cwd)
      check()
      this.#admitFirstReadBase(raw)
      const enriched = await this.#transcripts.enrichForRefresh(raw)
      check()
      // A silent read must not let the registry carry an older usage value
      // forward. Clear only that fact after enrichment, under the same owner
      // fence. Synthesizing a session event here would enqueue a body write
      // before refresh has obtained its durable base and protection path.
      this.#clearAdvancedReplayUsage(runtime.info.id, id, advancedWithoutUsage)
      const session = { ...enriched.session,
        ...(runtime.info.capabilities.sourceTranscript ? { deskCopy: false } : {}) }
      if (this.#sessionIndex.fillMissingMetadata(session)) this.#sessionIndexRepos.read(session.cwd)
      session.cwd = this.#sessionIndex.get(runtime.info.id, id)?.cwd || session.cwd
      // Read the fingerprint before replay, so a concurrent append always forces another refresh.
      if (source) return this.#cacheRead(session, source.source, enriched.base, check)
      else if (runtime.info.capabilities.sourceTranscript && runtime.sourceOf) {
        // Startup can negotiate this capability inside readSession. A stat
        // taken now could include an append the replay missed, so leave it
        // unstamped until a subsequent read captures metadata before replay.
        return this.#cacheRead(session, null, enriched.base, check)
      }
      const stable = this.#preserveReadRecency(session)
      this.#transcripts.rememberReadBase(stable, enriched.base)
      return stable
    } catch (error) {
      check()
      if (this.#transcripts.hasProtectedChanges(runtime.info.id, id)) throw error
      // A retained display copy cannot prove the current raw location, and a
      // scope refusal must never fall back to bytes from that same old index.
      if (admitCwd) throw error
      // A conversation this host started and is still holding open was
      // watched item by item; what the registry has *is* the transcript.
      // Codex 0.153.0 answers a `thread/read` with turns on a thread it is
      // holding live with "list_turns is not supported yet" — every switch
      // back to an idle conversation then raised that sentence as a notice
      // over a pane that already had every turn on it.
      if (held?.live && held.session.itemsLoaded) {
        this.#logger.warn(`session/read fell back to the held transcript for ${id}`, {
          runtime: runtime.info.id,
          error: error instanceof Error ? error.message : String(error),
        })
        // A copy, as every other path returns: the ordinary read hands back a
        // freshly mapped session, and returning the registry's own object
        // here would let a caller that edits what it was given edit the
        // record the host is holding.
        return { ...held.session, ...(source ? { deskCopy: true } : {}) }
      }
      // The backend cannot serve it — but the host may have watched it
      // happen. A read-only copy beats an unopenable conversation.
      const recovered = await this.#transcripts.recover(runtime.info.id, id) ??
        await readKeptTranscriptFile(join(this.#state.directory, 'transcripts'), runtime.info.id, id)
      if (!recovered) throw error
      this.#logger.warn(`session/read fell back to the stored transcript for ${id}`, {
        runtime: runtime.info.id,
        error: error instanceof Error ? error.message : String(error),
      })
      return { ...recovered, deskCopy: true }
    }
  }

  #record(params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }): SessionRecord {
    const record = this.registry.get(params.runtime, makeSessionId(params.sessionId))
    if (!record) throw new Error(`No conversation ${params.sessionId} is open.`)
    return record
  }

  #queuedCounter = 0
  #nextQueuedId(): string {
    this.#queuedCounter += 1
    return `q-${Date.now().toString(36)}-${this.#queuedCounter}`
  }

  /** The whole queue, to every window — the `session/options` convention. */
  #pushQueue(record: SessionRecord): void {
    this.#push({
      method: 'event',
      params: {
        runtime: record.runtime,
        event: { type: 'session/queue', sessionId: record.session.id, queue: record.queue },
      },
    })
  }

  /**
   * Conversations whose queue is being handed to a runtime right now.
   *
   * `send` resolves on acceptance, and the accepted turn's own `turn/started`
   * and `turn/completed` come back through `#onEvent` — so without this a
   * second drain could start before the first had a turn to wait for, and the
   * whole queue would go out at once.
   */
  readonly #draining = new Set<string>()

  /**
   * Conversations a direct send is on its way to. `send` resolves when the
   * agent accepts, and the turn's own `turn/started` comes back through
   * `#onEvent` — so for the length of that round trip the session still reads
   * idle, and a second message typed in the same breath would go straight out
   * too and be refused by the agent. Held beside `#draining`, and for the same
   * reason: it is this host's doing, not a fact about the conversation.
   *
   * Released when the sent turn's `turn/started` arrives in `#onEvent`, or when
   * `send` rejects, or when its deadline passes (#424).
   */
  readonly #sendingNow = new Map<string, symbol>()

  #queueBusy(record: SessionRecord): boolean {
    return isBusy(record.session) || this.#sendingNow.has(recordKey(record))
  }

  /**
   * `held` is the conversation a caller already holds through `#dispatch` — `turn/send` does — which has asked the
   * fence before and after reopening it and is counted as dispatching; sending through it is that same dispatch, not
   * a second one asking the same question again.
   */
  async #sendNow(record: SessionRecord, input: readonly UserContent[], held?: AgentSession, effectStarted?: () => void,
    admitLive?: DispatchAdmission<AgentSession>, personSeat: string | null = null): Promise<TurnId> {
    const key = recordKey(record)
    // The mark is owned: only the send that set it may take it off. A send
    // whose deadline passed, and whose agent then answered after a later send
    // had marked the same conversation, must not clear the later one's mark.
    const mark = Symbol('sending')
    this.#sendingNow.set(key, mark)
    this.#nameByOpening(record, input)
    let released = false
    const release = () => {
      if (released) return
      released = true
      clearTimeout(deadline)
      if (this.#sendingNow.get(key) === mark) this.#sendingNow.delete(key)
    }
    const deadline = setTimeout(release, this.options.sendAcceptDeadlineMs ?? SEND_ACCEPT_DEADLINE_MS)
    // A backstop, not work: once the agent has taken the message the mark comes
    // off with its `turn/started` and nothing clears this, so a referenced timer
    // would hold the whole process open until it fired.
    deadline.unref()
    let sendStarted = false
    try {
      const send = async (live: AgentSession) => {
        const scope = this.#sessionIndex.conversations.scope({ runtime: record.runtime, sessionId: record.session.id })
        if (scope) await readWorkspaceFolder(live.settings().cwd, scope.folder)
        if (admitLive) await admitLive(live)
        admitLive?.assertDispatch?.()
        // Before the agent can commit: the review of this conversation's work diffs from here.
        // The folder `session/reviewBase` reads from later: `record.session.cwd`, not the live handle's.
        await this.#reviewBase.remember(record.runtime, record.session.id, record.session.cwd, record).catch(() => {})
        const handoff = this.#beginSegmentSend(record, live, scope)
        effectStarted?.()
        admitLive?.dispatchStarted?.()
        sendStarted = true
        const turn = await this.#sendWithPersonMarker(record, live, input, personSeat, handoff)
        try { admitLive?.dispatchAccepted?.(String(turn), live) } catch { /* A receipt must never change send semantics. */ }
        return turn
      }
      return await (held ? send(held) : this.#dispatch({ runtime: record.runtime, sessionId: record.session.id }, send))
    } catch (error) {
      release()
      if (sendStarted) await admitLive?.dispatchUnconfirmed?.().catch(() => this.#logger.warn('Lead chat recovery could not settle an unconfirmed send'))
      throw error
    }
  }

  /**
   * A conversation is called by the person's first words from the moment they are sent. The agent's own echo of
   * them can be seconds away, and until it arrived every list, a paired phone's included, showed the conversation
   * with no name. Only a row with neither a title nor an opening is written, and only before the first message.
   */
  #nameByOpening(record: SessionRecord, input: readonly UserContent[]): void {
    if (record.session.title || record.session.preview || record.session.turns.some(turn => turn.items.some(item => item.type === 'userMessage'))) return
    const said = openingOfContent(input)
    // Cut as every list cuts a long name, so a row reads the same before the agent's echo and after it.
    if (said) this.#sessionIndex.fillOpening(record.runtime, record.session.id, said.length > 120 ? `${said.slice(0, 119).trimEnd()}…` : said)
  }

  /**
   * Sends the head of the queue, if there is one and nothing is in the way.
   *
   * One message, one turn: merging two of the user's messages into a single
   * turn would put words in their mouth, and each queued message was written
   * as its own instruction.
   */
  /** Mark only an explicitly admitted person message, for its exact owner and closed Seat. */
  #beginSegmentSend(record: SessionRecord, live: AgentSession, scope: import('./conversation-segments.js').HandoffScope | null): string | undefined {
    if (!scope) return
    const settings = live.settings()
    if (this.#indexTeamOf(record.runtime, record.session.id) || this.#evidence.seats.latestOf(record.runtime, record.session.id))
      throw new Error('The new session belongs to a Seat. The handoff requires an ordinary chat.')
    // The folders the switch showed to be the project's are the only ones the agent may hold beyond its own.
    const shown = Array.isArray(scope.roots) ? scope.roots.filter((root): root is string => typeof root === 'string') : []
    if (record.live !== live || !samePath(directFolderPath(settings.cwd), scope.folder.path) ||
        settings.workspaceRoots?.some(root => !samePath(directFolderPath(root), scope.folder.path) &&
          !shown.some(held => samePath(directFolderPath(held), directFolderPath(root)))))
      throw new Error('The new agent changed its working folder. Open the original project before sending.')
    verifySwitchPermissions(live.options(), scope.permissions, 'delivery')
    return this.#sessionIndex.conversations.beginSend({ runtime: record.runtime, sessionId: record.session.id }, record.session.turns)
  }

  async #sendWithPersonMarker(record: SessionRecord, live: AgentSession, input: readonly UserContent[], admittedSeat: string | null, packet?: string): Promise<TurnId> {
    const retiredId = admittedSeat && this.#retiredPersonSeat(record) === admittedSeat ? admittedSeat : null
    const seen = retiredId ? this.#seenTurnIds.get(record) : null
    const priorTurns = retiredId && seen !== null ? new Set([...(seen ?? []), ...record.session.turns.map(turn => String(turn.id))]) : null
    const at = { runtime: record.runtime, sessionId: record.session.id }
    const turn = await live.send(packet ? [deskContextContent(packet), ...input] : input)
    if (packet) this.#sessionIndex.conversations.acceptSend(at)
    const active = [...record.running].some(id => String(id) === String(turn))
    const completed = record.session.turns.some(one => String(one.id) === String(turn) && one.status !== 'inProgress')
    if (retiredId && this.#retiredPersonSeat(record) === retiredId && priorTurns && !priorTurns.has(String(turn)) && !completed) {
      this.#retiredPersonTurns.set(this.#turnKey(String(record.runtime), String(record.session.id), String(turn)), { seat: retiredId, owner: record, nonce: randomUUID(), waitingForStart: !active })
      if (this.#retiredPersonTurns.size > 2000) { const oldest = this.#retiredPersonTurns.keys().next().value; if (oldest !== undefined) this.#retiredPersonTurns.delete(oldest) }
    }
    return turn
  }

  /**
   * A waiting message the person asked to send now, on a runtime that cannot
   * take it into the running turn: the turn is being stopped for it. The stop
   * ends the turn as interrupted, which would hold the queue; this id says the
   * stop was the person making room, so that message goes instead.
   */
  readonly #sendAfterStop = new Map<string, string>()

  async #sendQueuedNow(record: SessionRecord, id: string, how: { readonly steer: boolean; readonly stop: () => Promise<void> }): Promise<void> {
    const waiting = record.queue.messages.find((message) => message.id === id)
    // Gone or already going: either way it is on its way or out of reach.
    if (!waiting || waiting.state === 'sending') return
    this.registry.moveQueued(record, id, 0)
    // A turn that is actually running, or a send on its way — not the status,
    // which trails a finished turn: steering then would reach no turn at all.
    const turnRunning = (): boolean => record.running.size > 0 || this.#sendingNow.has(recordKey(record))
    if (!turnRunning()) {
      // Nothing to wait for: this is a flush with this message at the head.
      this.registry.resumeQueue(record)
      this.#pushQueue(record)
      await this.#drain(record)
      return
    }
    // A message admitted for a held conversation waits for its admission at
    // delivery; it is never pushed past it into a running turn.
    if (how.steer && !this.registry.queuedAdmission(record, id)) {
      // Marked as going before the await, so a drain the turn's end starts
      // meanwhile finds the head taken and sends nothing twice.
      const sending = this.registry.markSending(record)
      if (!sending || sending.id !== id) return
      this.#pushQueue(record)
      try {
        // The person's own waiting message: steered as theirs, never as relayed.
        await this.#dispatch({ runtime: record.runtime, sessionId: record.session.id }, (live) => live.steer(sending.input))
      } catch (error) {
        record.queue = {
          ...record.queue,
          messages: record.queue.messages.map((message) => message.id === id ? { ...message, state: 'queued' } : message),
        }
        if (!turnRunning() && record.queue.messages.some((message) => message.id === id)) {
          // The turn ended while the steer was on its way: nothing to add to,
          // so the message goes as the next turn, as the person asked.
          this.registry.moveQueued(record, id, 0)
          this.registry.resumeQueue(record)
          this.#pushQueue(record)
          await this.#drain(record)
          return
        }
        this.#pushQueue(record)
        if (!this.#queueBusy(record)) void this.#drain(record)
        throw error
      }
      this.registry.cancelQueued(record, id)
      this.#pushQueue(record)
      if (!this.#queueBusy(record)) void this.#drain(record)
      return
    }
    const key = recordKey(record)
    this.#sendAfterStop.set(key, id)
    this.registry.resumeQueue(record)
    this.#pushQueue(record)
    try {
      await how.stop()
    } catch (error) {
      if (this.#sendAfterStop.get(key) === id) this.#sendAfterStop.delete(key)
      throw error
    }
  }

  async #drain(record: SessionRecord): Promise<void> {
    const key = recordKey(record)
    let cancelled = false
    if (this.#draining.has(key)) return
    if (record.queue.status === 'paused') return
    if (record.queue.messages.length === 0) return
    // The lock goes on before the first await, or two drains triggered in
    // the same breath — a flush and a turn ending, say — both pass the check
    // above while the first is still waiting for a live conversation, and
    // the same message goes out twice.
    this.#draining.add(key)
    try {
      // "Send this when it is back" is a promise, so the queue reopens the
      // conversation itself rather than waiting to be told the agent returned.
      let live = record.live
      if (!live) {
        try {
          this.#assertDispatchable({ runtime: record.runtime, sessionId: record.session.id })
          live = await this.#liveFor(record.runtime, record.session.id)
        } catch (error) {
          this.registry.pauseQueue(record, describeError(error))
          this.#pushQueue(record)
          return
        }
      }
      // Reopening awaited, so the world may have moved: read the queue again
      // under the lock before anything is marked as going. A fresh binding,
      // because the compiler otherwise carries the check from the top of the
      // function across the await.
      const queue: SessionRecord['queue'] = record.queue
      if (queue.status === 'paused') return
      const sending = this.registry.markSending(record)
      if (!sending) return
      this.#pushQueue(record)
      let sendStarted = false
      let sendingAdmission: DispatchAdmission<AgentSession> | undefined
      try {
        await this.#dispatch({ runtime: record.runtime, sessionId: record.session.id }, async current => {
          const admit = this.registry.queuedAdmission(record, sending.id)
          sendingAdmission = admit
          const scope = this.#sessionIndex.conversations.scope({ runtime: record.runtime, sessionId: record.session.id })
          if (scope) await readWorkspaceFolder(current.settings().cwd, scope.folder)
          if (admit) await admit(current)
          if (!record.queue.messages.some(message => message.id === sending.id)) { cancelled = true; return }
          admit?.assertDispatch?.()
          const handoff = this.#beginSegmentSend(record, current, scope)
          sendStarted = true
          admit?.dispatchStarted?.()
          const turn = await this.#sendWithPersonMarker(record, current, sending.input, this.registry.queuedPersonSeat(record, sending.id) ?? null, handoff)
          try { admit?.dispatchAccepted?.(String(turn), current) } catch { /* Receipt observation cannot change delivery. */ }
          return turn
        })
        this.registry.cancelQueued(record, sending.id)
        this.#pushQueue(record)
      } catch (error) {
        // An admission refusal cannot fail delivery of an already cancelled
        // item. Once send began, however, a missing id says nothing about effects.
        if (!sendStarted && !record.queue.messages.some(message => message.id === sending.id)) { cancelled = true; return }
        // A take-over cancels this admitted Lead instruction permanently. Its
        // surviving person tail must be free to drain, including after hand back.
        if (!sendStarted && error instanceof LeadChatHeldError) {
          this.registry.cancelQueued(record, sending.id)
          this.#pushQueue(record)
          cancelled = true
          await this.#noteLeadChatCancellation(`${record.runtime}:${record.session.id}`, 1)
          return
        }
        // Only the attempted admission was refused. A pause retains every
        // queued message and cannot itself retire their recovery receipts.
        if (!sendStarted) this.registry.queuedAdmission(record, sending.id)?.dispatchRefused?.()
        if (sendStarted) await sendingAdmission?.dispatchUnconfirmed?.().catch(() => this.#logger.warn('Lead chat recovery could not settle an unconfirmed send'))
        if (sendStarted && sendingAdmission?.retireUnconfirmed) {
          this.registry.cancelQueued(record, sending.id)
          this.#pushQueue(record)
          cancelled = true
          return
        }
        // Put it back exactly where it was and stop: the message is the thing
        // worth keeping, and a queue that kept firing into a broken agent would
        // burn the rest of it the same way.
        this.registry.moveQueued(record, sending.id, 0)
        record.queue = {
          ...record.queue,
          messages: record.queue.messages.map((message) =>
            message.id === sending.id ? { ...message, state: 'queued' } : message,
          ),
        }
        this.registry.pauseQueue(record, describeError(error))
        this.#pushQueue(record)
        this.#push({
          method: 'event',
          params: {
            runtime: record.runtime,
            event: {
              type: 'notice',
              sessionId: record.session.id,
              level: 'warning',
              message: sendStarted ? 'The queued message could not be confirmed. Check the conversation before retrying.' : `The queued message was not sent: ${describeError(error)}`,
            },
          },
        })
      }
    } finally {
      this.#draining.delete(key)
      if (!this.#disposed) void this.#carryOn.reachable(String(record.runtime), String(record.session.id)).catch(() => {})
      // Cancellation may have emptied the queue long enough for a person to
      // start a new turn. Its completion will drain any new tail in that case.
      if (cancelled && !this.#queueBusy(record)) void this.#drain(record)
    }
  }

  /**
   * Conversations a seating has opened and not yet kept or let go, by session
   * key: the only conversations `#discardSeat` will ever delete, and only while
   * nobody else has had a hand in them. Entered as each is opened
   * (`#openSeat`); left when the seat is kept (a flow's `seat`, `recordAgent`),
   * retired, or discarded.
   */
  readonly #seating = new Map<string, SeatInHand>()

  /**
   * Consult conversations `ask_agent` has open, by session key: hidden from
   * every window — never pushed, listed, indexed or named — for the one turn
   * each lives, and never offered `ask_agent` themselves (depth 1). Entered
   * the moment `createSession` answers; left after the consult is discarded.
   */
  readonly #consulting = new Set<string>()
  /**
   * Consults being opened, each with its runtime. A runtime can announce a
   * conversation before `createSession` answers with its id, so while one
   * opens, that runtime's `session/started` — and anything after it for the
   * same conversation — is held back from windows, then let go once every
   * opening it waited on has answered or reached its bound, dropping the
   * consults' own. An opening that starts later never extends what an
   * earlier one held. Like `#creatingTranscripts`.
   */
  readonly #consultOpenings = new Map<number, RuntimeId>()
  #consultOpeningSeq = 0
  /** What is held back, in arrival order, by the conversation it is about. */
  readonly #consultHeld: { readonly key: string; readonly notification: WireNotification }[] = []
  /** Each held-back conversation, to the openings it waits on: those under way on its runtime when its start arrived. */
  readonly #consultHeldKeys = new Map<string, Set<number>>()
  /** A consult can return an id before the Seat registers it as hidden. Its folder never enters the public index. */
  readonly #consultRequests = new WeakSet<object>()
  /** The one turn each consult is waiting for, by session key. */
  readonly #consultTurns = new Map<string, (turn: Turn) => void>()
  /** Consults discarded lately, newest last: a notice of theirs that arrives after the discard stays hidden too. */
  readonly #consultsGone = new Set<string>()
  /**
   * Every conversation that is a consult or was handed work by one — a
   * reported child, and its children — by session key, to its consult's
   * incarnation: the consult's session key and the count of consults this
   * desk opened, so an id a runtime hands out again is a new consult, not
   * the old one. The read ceiling holds for all of them for the consult's
   * whole life, and once it closes (`#consultsClosed`) every desk-tool call
   * from any of them is refused — independent of the bounded caches
   * (`#consultsGone`, `#delegatedBy`). A closed consult with no live family
   * retires (`#consultsRetired`), still refused, and only the oldest beyond
   * `CONSULT_RETIRED_KEPT` is forgotten (`#retireConsults`).
   */
  readonly #consultFamily = new Map<string, string>()
  readonly #consultMembers = new Map<string, { readonly root: string; readonly keys: Set<string> }>()
  readonly #consultsClosed = new Set<string>()
  readonly #consultsRetired = new Set<string>()
  #consultIncarnations = 0
  /** Consults that opened after their hold was let go, so a window may have heard them start: their removal is not hidden. */
  readonly #consultsShown = new Set<string>()
  #consult: ConsultPlane | null = null

  /**
   * Opens a conversation on a seat, puts it on the seat's picks, and answers
   * with what it is actually running — the one way the desk opens a
   * conversation for a seat, whether a flow's role or an Agent asked for it.
   *
   * What it answers is read back from the conversation once the picks are in —
   * the runtime's report, never the request: a runtime drops a pick it has no
   * place for rather than failing (see `#applySeatPicks`), and an agent can
   * settle one on the nearest thing it has and answer without an error. What
   * to do about a difference is the caller's. A flow says it in the seat's
   * label and carries on; an Agent passes the seat over rather than keep
   * something it did not ask for.
   *
   * It answers with an open seat or with nothing open. A conversation that
   * opened and then failed on the way to being handed back is discarded here
   * (`#discardSeat`), because nothing else knows it is there to close it —
   * and a caller that goes on to open the next seat must not be leaving one
   * behind. The failure goes on exactly as it was thrown, and what the discard
   * left of the conversation is noted beside it (`leftOnFailure`).
   *
   * The seating holds what it opened until its caller keeps it or lets it go
   * (`#seating`), so that a discard can tell the conversation it opened, and
   * nobody else touched, from one it must leave alone.
   *
   * What the desk already holds on the runtime is looked at before the
   * conversation is asked for, because a runtime that answers with one of those
   * ids has handed back somebody's conversation, not a new one — with its own
   * record, name, handle and row. The seat stops there, before anything is done
   * to it: it is not attached, which would put the seating's handle over
   * theirs; not named, which would rename their conversation after the Agent;
   * and not closed, because a close is said by the conversation's id, and the
   * runtime would hear it as theirs. The failure is noted `alreadyHeld`, so the
   * seating passes the candidate over as that; a flow's seat fails in its words.
   */
  async #openSeat(
    seat: FlowSeat,
    where: {
      readonly cwd: string
      readonly project?: string
      readonly expectedFolder?: WorkspaceFolderBinding
      readonly title: string
      readonly environment?: Readonly<Record<string, string>>
      readonly ceiling?: CeilingLevel
      readonly runtimeServers?: readonly string[]
      readonly attachments?: SessionAttachments
      /** Asks a runtime that can to keep no history of it (Codex); ignored by the rest. */
      readonly ephemeral?: boolean
      /** An `ask_agent` consult: hidden from every window from the moment it has an id, and never named. */
      readonly consult?: boolean
      /** Plugin tools not offered to this conversation; absent, `ask_agent` is withheld. */
      readonly withheldTools?: readonly string[]
      /** Limits narrow it (the ones a Seat is carried): its agent is told so as it opens, and answers none of its own requests. */
      readonly narrowed?: true
    },
  ): Promise<OpenedSeat> {
    const requestedCwd = await realpath(where.cwd).catch(() => '')
    const requested = await shellCheckoutIdentity(requestedCwd)
    const requestedRoot = requested?.checkoutRoot ?? requestedCwd
    const identity = await this.#admitShellProject(where.project ?? this.#shellProject, requestedRoot, where.expectedFolder?.path ?? requestedCwd)
    if (!identity) throw new Error('The Seat project is outside every project opened here. Open it first.')
    const project = identity.project
    const cwd = await this.#worktrees.shellRoot(project, requestedRoot, identity.gitCommonDir, identity.checkoutRoot)
    // A subfolder names its checkout, but live Git metadata cannot admit a
    // foreign repository or redirect a folder outside that checkout into it.
    if (!samePath(cwd, requestedRoot) ||
      requested && !samePath(requested.gitCommonDir, identity.gitCommonDir ?? '') ||
      !(samePath(cwd, requestedCwd) || requestedCwd.startsWith(`${cwd}${sep}`))) {
      throw new Error('The Seat checkout is not admitted for this project. Open that checkout first.')
    }
    const runtime = this.#runtime({ runtime: seat.runtime })
    await this.#ensureStarted(runtime)
    // The lane is found by its checkout, from the desk's own lane record; the
    // cwd is the confinement and every runtime takes it. The six values go to
    // a runtime that can take them per session, and are said in the standing
    // order either way (`laneEnvironmentFor`, `#orderSeat`).
    const lane = where.environment ?? environmentForCheckout(cwd, this.#lanes.list())
    const environment = laneEnvironmentFor(runtime, lane)
    if (lane && this.#extensions && !this.#extensions.setBrowserResolver) {
      throw new Error(
        'This extension host cannot isolate a lane browser. Choose a supported extension host or turn isolation off.',
      )
    }
    const held = new Set(
      this.registry
        .all()
        .filter((record) => record.runtime === runtime.info.id)
        .map((record) => String(record.session.id)),
    )
    let live: Awaited<ReturnType<typeof runtime.createSession>>
    try {
      if (where.runtimeServers !== undefined && !runtime.info.capabilities.nativeServerSelection) throw new Error(`${runtime.info.presentation.name} cannot select native servers independently for a conversation.`)
      const request: import('@harnessdesk/protocol').SessionOptions = {
        cwd,
        ...(where.ceiling ? { requestedCeiling: where.ceiling } : {}),
        ...(where.runtimeServers !== undefined ? { runtimeServers: where.runtimeServers } : {}),
        ...(environment ? { environment } : {}),
        ...(seat.model ? { model: seat.model } : {}),
        ...(where.attachments ? { attachments: where.attachments } : {}),
        ...(where.ephemeral ? { ephemeral: true } : {}),
        // A Seat that carries limits is told so as it is created. The desk records it as the Seat they belong to only once it is
        // kept, and a handle that is not told until then answers its own requests in the meantime.
        ...(where.narrowed ? { narrowed: true } : {}),
        withheldTools: where.withheldTools ?? ['ask_agent'],
        options: {
          ...(seat.effort ? { effort: seat.effort } : {}),
          ...(seat.thinking !== undefined ? { thinking: seat.thinking } : {}),
        },
      }
      await verifyWorkspaceSelection(where.expectedFolder, CONFINE_DEADLINE_MS)
      if (where.consult) this.#consultRequests.add(request)
      live = await runtime.createSession(request)
    } catch (error) {
      // Nothing opened, so nothing is left — said outright rather than left
      // unsaid, because an adapter that keeps one error object and throws it
      // again for the next seat would otherwise leave a stale note from
      // whatever an earlier seat's own discard left, read out here as this
      // seat's, though this seat never opened a conversation at all.
      noteLeftOnFailure(error, null)
      throw error
    }
    if (held.has(String(live.id))) {
      this.#logger.warn('a runtime answered a new seat with a conversation the desk already holds, so it was left as it is', {
        runtime: String(runtime.info.id),
        session: String(live.id),
      })
      const refused = new Error(
        `${runtime.info.presentation.name} answered with a conversation the desk already holds, not a new one`,
      )
      noteLeftOnFailure(refused, { kind: 'alreadyHeld' })
      throw refused
    }
    // An id a closed consult once had is not that consult any more.
    this.#leaveClosedConsult(sessionKey(runtime.info.id, live.id))
    if (where.consult) {
      const key = sessionKey(runtime.info.id, live.id)
      this.#consulting.add(key)
      this.#beginConsult(key)
    }
    this.#seating.set(sessionKey(runtime.info.id, live.id), { live, reached: false, removing: false })
    try {
      const session = this.#attach(runtime, live.id, live)
      const checkout = Object.freeze({ project, cwd })
      this.registry.get(runtime.info.id, live.id)!.shellCheckout = { ...checkout, source: 'own' }
      await live.setTitle(where.title).catch(() => {})
      // A consult is never named: a name is a row somewhere.
      if (!where.consult) {
        await this.#names.set(runtime.info.id, live.id, where.title)
        this.#sessionIndex.setTitle(runtime.info.id, live.id, where.title)
      }
      await this.#applySeatPicks(live, seat)
      const ran = live.options()
      return {
        checkout,
        runtime: String(runtime.info.id),
        sessionId: String(session.id),
        running: runningOf(ran, live.settings()),
        label: this.#labelOf(seat.runtime, ran),
      }
    } catch (error) {
      // Passed over part-way through opening, so discarded like any other seat
      // passed over — and what that left is noted on the failure, not dropped.
      const left = await this.#discardSeat(runtime.info.id, live.id).catch((failure: unknown) => {
        this.#logger.warn('a seat lost part-way through opening could not be discarded', {
          runtime: String(runtime.info.id),
          session: String(live.id),
          error: describeError(failure),
        })
        return null
      })
      noteLeftOnFailure(error, left)
      if (where.consult) {
        // Nothing of a consult that never opened reaches a window, not even what was held back while it opened.
        const key = sessionKey(runtime.info.id, live.id)
        for (let at = this.#consultHeld.length - 1; at >= 0; at -= 1) {
          if (this.#consultHeld[at]!.key === key) this.#consultHeld.splice(at, 1)
        }
        this.#consultHeldKeys.delete(key)
        this.#consulting.delete(key)
        this.#consultClosed(key)
        this.#retireConsults()
      }
      throw error
    }
  }

  /**
   * Hands a seated conversation its standing order: one message, and the
   * whole job is inside its turn.
   *
   * `recordAs: 'notice'` — this is host-authored text no person typed, so it
   * is not recorded as one. Without it, a fresh Agent seat's whole brief
   * showed as the first message bubble, in the person's own voice, and
   * `titleOf` read the conversation's title back off it.
   */
  async #holdSeat(runtime: string, sessionId: string, level: CeilingLevel): Promise<SeatHold> {
    const found = this.#runtimes.get(runtime as RuntimeId)
    const control = found ? this.#infoOf(found).ceilings?.[level] : undefined
    if (!control) return holdCeiling({ options: () => [], setOption: async () => undefined }, level, undefined)
    const live = await this.#teamLive(runtime as RuntimeId, sessionId)
    return holdCeiling(live, level, control)
  }

  /**
   * Holds the limits a Seat is carried on the handle it was opened on, as a person's set of them is held on a conversation's, and
   * says why one of them is only asked, or null when every one is held. Nothing is stored for the Seat: it keeps the limits it was
   * opened with, and the seating decides what to do with a refusal before it is given a brief.
   */
  async #holdSeatLimits(runtime: string, sessionId: string, grant: CapabilityGrant): Promise<string | null> {
    const live = await this.#teamLive(runtime as RuntimeId, sessionId)
    const { hold } = await this.#holdingOn(live, () => this.#holdGrant(runtime as RuntimeId, makeSessionId(sessionId), grant, live))
    const unheld = firstUnheld(hold)?.why ?? null
    // What stood on the handle as its limits were read back as held (`#holdGrant` proved nothing was outstanding): the seating asks
    // again just before it keeps the Seat (`#limitsUnsettled`). Limits that are only asked leave no record here, and a handle with
    // none reads as unsettled there: nothing is kept on a reading that was not made.
    if (unheld === null) this.#seatRead.set(live, { ...this.#abandonedOn(live) })
    else this.#seatRead.delete(live)
    return unheld
  }

  /** What each Seat's handle had outstanding when its limits were last read back as held, by the handle. Never persisted. */
  readonly #seatRead = new WeakMap<AgentSession, Outstanding>()

  /**
   * Why what `#holdSeatLimits` read back of a Seat's handle can no longer be relied on, or null: a call its agent was slow to answer
   * is outstanding now, or has ended since, and may have changed what it read. It fails closed: a Seat whose handle is gone, or whose
   * handle has no record of its limits read back as held (another handle stands now, or they were never read back), is unsettled
   * too, as there is nothing it was read back on to rely on. The seating asks only after a read back as held, so what is not here to
   * compare has been taken away since.
   */
  #limitsUnsettled(runtime: string, sessionId: string): string | null {
    const live = this.registry.get(runtime as RuntimeId, makeSessionId(sessionId))?.live
    const read = live ? this.#seatRead.get(live) : undefined
    return live && read ? unsettledSince(read, this.#abandonedOn(live)) : UNSETTLED
  }

  async #orderSeat(runtime: string, sessionId: string, text: string, noticeKind?: 'agentBrief', signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason
    const live = await this.#teamLive(runtime as RuntimeId, sessionId)
    const environment = environmentForCheckout(live.settings().cwd, this.#lanes.list())
    // Whether the values reached the agent's environment, the same rule that
    // decided it at the open: a runtime that took none is told to pass them itself.
    const handed = laneEnvironmentFor(this.#runtime({ runtime }), environment) !== undefined
    // Nothing is awaited from this look to the send: an order withdrawn while it waited is never sent.
    if (signal?.aborted) throw signal.reason
    await live.send(
      [{ type: 'text', text: laneStandingOrder(text, environment, handed) }],
      // Only the Agent seating entry point marks its standing brief. Flow
      // assignments and delivered answers share this send path, but stay plain.
      // The signal goes on into the send, which looks at it after its own waits.
      { recordAs: 'notice', ...(noticeKind ? { noticeKind } : {}), ...(signal ? { signal } : {}) },
    )
  }

  /** Closes a conversation a seating opened and will not use, and lets it go — the seating's hold with it. */
  async #retireSeat(runtime: string, sessionId: string): Promise<void> {
    const id = makeSessionId(sessionId)
    this.#seating.delete(sessionKey(runtime, id))
    await this.#letGo(runtime as RuntimeId, id, this.registry.get(runtime as RuntimeId, id)?.live)
  }

  /**
   * Takes a seat a seating opened and passed over out of the world: closed,
   * let go, removed where its runtime keeps it, forgotten by the desk, and
   * dropped from every window — unless it is not the seating's alone to take.
   * Answers what it was left as, or null when nothing is left.
   *
   * Only a conversation the seating itself opened, and nobody else touched, is
   * ever deleted. It is a row in every window from its `session/started`,
   * titled with the Agent's name, for as long as the seating holds it — across
   * the title, the name, every pick and the read-back — and a person can open
   * that row and write in it. So it is looked at (`#leaveAsItIs`) before its
   * handle is touched, and once more after the seating's own handle is let go
   * and before anything that cannot be undone. One somebody had a hand in is
   * left as it is — its record, its name and its row — and so is the handle
   * they were using: one they are already in when it is passed over is not
   * closed at all, because a closed handle stops hearing its conversation
   * (Codex's close unsubscribes from the thread), and a turn running on it
   * would read as running for good, with every message after it queued behind
   * it. Only one somebody reached for while it was closing is left closed, as a
   * retired seat is. Nothing is awaited between the second look and the delete
   * being on its way, and from then on a window's request for it is refused
   * (`#noteReach`), so nothing can start on it in between.
   *
   * What "removed" means is the runtime's. One that can delete is asked to:
   * Codex erases the thread from its own history, and the Claude Code and
   * Cursor bridges move whatever their agent wrote to the Trash — for a
   * conversation that never took a message, nothing but the bridge's own
   * bookkeeping. One that cannot has no way in to its own store from here, and
   * the desk cannot tell whether it recorded a conversation nobody spoke in;
   * so it is archived — in the runtime's own archive when it has one, the
   * desk's otherwise — and keeps its name, so that if it was recorded it stays
   * out of the list and explained. One that is asked and refuses gets the same.
   *
   * The record and every window's row go before any file is touched, and each
   * file after that is a best effort of its own (`#forgetSeat`): a file that
   * will not write neither brings the rows back nor ends a seating that is
   * about to try its next candidate.
   */
  async #discardSeat(runtime: RuntimeId, id: SessionId): Promise<SeatLeft | null> {
    const key = sessionKey(runtime, id)
    const inHand = this.#seating.get(key)
    // Only a seating's own conversation is discarded; anything else is a caller's mistake, and said so.
    if (!inHand) throw new Error(`No seating holds conversation ${String(id)}, so there is none of it to discard.`)
    try {
      // Before its handle is touched: somebody already in it keeps the handle they are in it on.
      const before = this.#leaveAsItIs(inHand, runtime, id)
      if (!before) await this.#letGo(runtime, id, inHand.live)
      // And again once it is let go, for anything that reached it while it was closing. From
      // this look to the delete on its way nothing is awaited, so nothing can start on it in between.
      const leave = before ?? this.#leaveAsItIs(inHand, runtime, id)
      if (leave) {
        // Read fresh off the record rather than assumed from `before`: a
        // reopen since this seat was opened puts a *different* handle on the
        // record, which is one of `#leaveAsItIs`'s own reasons to leave
        // things as they are — and when that is why, this seating's own
        // handle was never "kept open" by anything done here, it was simply
        // superseded, which is a different fact from either "kept open" or
        // "closed".
        const record = this.registry.get(runtime, id)
        const handle = record?.live === inHand.live ? 'kept open' : record?.live ? 'replaced' : 'closed'
        this.#logger.info('a seat passed over was left as it is, not deleted', {
          runtime: String(runtime),
          session: String(id),
          why: leave.kind,
          handle,
        })
        return leave
      }
      inHand.removing = true
      const owner = this.#runtimes.get(runtime)
      if (!owner) {
        this.#logger.warn('a seat passed over could not be deleted: its runtime was gone', {
          runtime: String(runtime),
          session: String(id),
        })
      }
      // The runtime first, because whether it deleted decides what the desk keeps.
      const asked = owner ? await this.#askToDelete(owner, id) : null
      // Then out of the host's records and every window, before any file is touched.
      this.registry.delete(runtime, id)
      this.#turnSinceIdle.delete(`${runtime}\u0000${String(id)}`)
      this.#push({ method: 'session/removed', params: { runtime, sessionId: id, deleted: asked === 'deleted' } })
      const left: SeatLeft | null = owner && asked ? await this.#leftAs(owner, id, asked) : { kind: 'unasked' }
      await this.#forgetSeat(runtime, id, left)
      return left
    } finally {
      this.#seating.delete(key)
    }
  }

  /**
   * Why a seat passed over must be left as it is, or null when it is the
   * seating's alone: opened by it — which `#openSeat` saw to — and touched by
   * nobody else.
   *
   * Touched is anything the desk can see: a window that asked anything of it
   * (`SeatInHand.reached`); a turn it watched start, or a message waiting for
   * it, on its record; a send, a queue or a reopen still on its way; a handle on
   * its record other than the one the seating opened. A turn that started some
   * other way than a window asking — a room's post, say — is on the record too.
   */
  #leaveAsItIs(inHand: SeatInHand, runtime: RuntimeId, id: SessionId): SeatLeft | null {
    const key = sessionKey(runtime, id)
    const record = this.registry.get(runtime, id)
    // A consult is hidden from every window, so nobody but the desk can have
    // reached it: its own question, turn and watch are not use. Only a handle
    // somebody else put on the record since keeps it.
    if (this.#consulting.has(key)) return record?.live && record.live !== inHand.live ? { kind: 'inUse' } : null
    // A warning given while opening the conversation is not use; only real turns count.
    const hasRealTurn = record?.session.turns.some((turn) => !isNoticeTurn(turn)) ?? false
    const touched =
      inHand.reached ||
      this.#sendingNow.has(key) ||
      this.#draining.has(key) ||
      this.#reattaching.has(key) ||
      (record !== undefined &&
        (hasRealTurn ||
          record.watched.size > 0 ||
          record.queue.messages.length > 0 ||
          (record.live !== null && record.live !== inHand.live)))
    return touched ? { kind: 'inUse' } : null
  }

  /**
   * Asks a passed-over seat's runtime to delete it where it keeps it: deleted;
   * `cannot`, for a runtime with no delete to ask; or refused, in its words.
   * What the desk does about one still there is its caller's (`#archiveSeat`).
   */
  async #askToDelete(owner: AgentRuntime, id: SessionId): Promise<'deleted' | 'cannot' | { readonly refused: string }> {
    if (owner.info.capabilities.deleteHistory !== 'trash') return 'cannot'
    try {
      await owner.deleteSession(id)
      return 'deleted'
    } catch (error) {
      this.#logger.warn('a seat passed over could not be deleted where its runtime keeps it, so it is archived instead', {
        runtime: String(owner.info.id),
        session: String(id),
        error: describeError(error),
      })
      return { refused: describeError(error) }
    }
  }

  /**
   * What a passed-over seat is left as, once its runtime has answered: nothing
   * when it deleted it; otherwise out of the list (`#archiveSeat`) and said to
   * be — `kept` by a runtime with no delete, `undeleted` by one that refused.
   */
  async #leftAs(
    owner: AgentRuntime,
    id: SessionId,
    asked: 'deleted' | 'cannot' | { readonly refused: string },
  ): Promise<SeatLeft | null> {
    if (asked === 'deleted') return null
    const archived = await this.#archiveSeat(owner, id)
    return asked === 'cannot' ? { kind: 'kept', archived } : { kind: 'undeleted', detail: asked.refused, archived }
  }

  /**
   * Puts a passed-over seat the desk could not delete out of the list, the way
   * `session/archive` does: in the runtime's own archive when it keeps one, the
   * desk's otherwise, never both. Answers where — or that it could not.
   */
  async #archiveSeat(owner: AgentRuntime, id: SessionId): Promise<SeatArchived> {
    try {
      if (owner.info.capabilities.archiveHistory) {
        await owner.archiveSession(id, true)
        return 'runtime'
      }
      await this.#archive.set(owner.info.id, id, true)
      return 'here'
    } catch (error) {
      this.#logger.warn('a seat passed over could not be archived', {
        runtime: String(owner.info.id),
        session: String(id),
        error: describeError(error),
      })
      return 'failed'
    }
  }

  /**
   * What the desk keeps about a passed-over seat, let go of once the seat is
   * out of the registry and every window: its transcript, always; its archive
   * mark and its name only once it is gone where its runtime keeps it — one
   * that may still be listed keeps both, so it stays hidden and explained. Each
   * is a best effort of its own, logged when it fails.
   */
  async #forgetSeat(runtime: RuntimeId, id: SessionId, left: SeatLeft | null): Promise<void> {
    const forgets: [string, () => Promise<void>][] = [['transcript', () => this.#transcripts.forget(runtime, id)]]
    if (left === null) {
      forgets.push(['archive mark', () => this.#archive.forget(runtime, id)], ['name', () => this.#names.forget(runtime, id)], ['last picks', () => this.#lastPicks.forget(runtime, id)])
    }
    for (const [what, forget] of forgets) {
      try {
        await forget()
      } catch (error) {
        this.#logger.warn('a seat passed over could not be forgotten everywhere', {
          runtime: String(runtime),
          session: String(id),
          what,
          error: describeError(error),
        })
      }
    }
  }

  /**
   * Closes one handle, and lets the host's record of it go as `session/close`
   * does: nothing it was waiting to be asked, and no live handle kept on it.
   *
   * A handle is not gone because it was closed. ACP releases its session
   * resources while retaining stored history. A record still holding a closed
   * handle is a conversation the desk would go on routing turns to, and a room
   * would go on counting. Only the handle that was closed is let go: one a
   * reopen put there in the meantime is somebody else's.
   */
  async #letGo(runtime: RuntimeId, id: SessionId, live: AgentSession | null | undefined): Promise<void> {
    await live?.close().catch(() => {})
    const record = this.registry.get(runtime, id)
    if (!record) return
    record.approvals.clear()
    if (live && record.live === live) {
      record.live = null
      record.detached = false
      await this.#releaseSessionBody(record)
    }
  }

  readonly #transcriptEpoch = randomUUID()

  /** A cache snapshot never reopens a runtime or changes the closed record. */
  #cacheSnapshot(params: HostParams<'session/cache-snapshot'>): HostResult<'session/cache-snapshot'> {
    const record = this.registry.get(params.runtime, params.sessionId)
    if (!record || record.session.partialHistory || record.transcriptIncomplete || this.#transcripts.hasGenerationConflict(params.runtime, params.sessionId) || this.#importedTranscriptBases.has(record) ||
        this.#pendingTranscriptOverlays.has(record.bodyGeneration) || this.#recoveredTranscriptBases.has(record.bodyGeneration) ||
        this.#transcriptOperations.has(recordKey(record))) return null
    let session: Session
    if (record.session.itemsLoaded) {
      // A complete current Host body can be read before its latest write is
      // durable, but an independently changed base makes it ambiguous.
      const base = this.#durableTranscriptBases.get(record)
      if (!base || !this.#transcripts.matchesBase(record.session, base)) return null
      session = structuredClone(record.session)
    } else {
      const descriptor = this.#recoveryDescriptors.get(record.bodyGeneration)
      if (!record.cacheClosed || !descriptor?.durableIdentity) return null
      const turns = this.#transcripts.readRetainedTurnsAtBase(record.runtime, record.session.id, descriptor.durableIdentity)
      if (!turns || createHash('sha256').update(canonicalTranscriptBody(turns).canonical).digest('hex') !== descriptor.identity) return null
      session = structuredClone({ ...record.session, turns, itemsLoaded: true })
    }
    const identity = createHash('sha256').update(canonicalTranscriptBody(session.turns).canonical).digest('hex')
    return { session, identity, watermark: { epoch: this.#transcriptEpoch, generation: record.bodyGeneration,
      revision: record.bodyRevision, sequence: this.#transcriptSequences.get(record) ?? 0 } }
  }

  /** A storage fact only; renderers must not unload without the recovery fence. */
  async #prepareEviction(params: HostParams<'session/prepare-eviction'>): Promise<HostResult<'session/prepare-eviction'>> {
    if (!/^[a-f0-9]{64}$/.test(params.identity)) return null
    const record = this.registry.get(params.runtime, params.sessionId)
    if (!record || !record.cacheClosed || record.transcriptIncomplete || this.#transcripts.hasGenerationConflict(params.runtime, params.sessionId) || this.#pendingTranscriptOverlays.has(record.bodyGeneration) || this.#recoveredTranscriptBases.has(record.bodyGeneration)) return null
    const key = recordKey(record)
    const quiet = () => record.cacheClosed && !record.live && !record.detached && record.running.size === 0 &&
      record.approvals.size === 0 && record.queue.messages.length === 0 &&
      !record.tasks.some(task => task.state === 'running') && !this.#queueBusy(record) &&
      !this.#reattaching.has(key) && !this.#reopenWaiters.has(key) && !this.#transcriptOperations.has(key) && !this.#draining.has(key) && !this.#dispatching.has(key)
    if (!quiet()) return null
    const held = record.session
    if (held.partialHistory) return null
    if (!held.itemsLoaded && this.#recoveryDescriptors.get(record.bodyGeneration)?.identity !== params.identity) return null
    const revision = record.bodyRevision
    const sequence = this.#transcriptSequences.get(record) ?? 0
    const ownerCurrent = () => this.registry.get(params.runtime, params.sessionId) === record &&
      record.session === held && record.bodyRevision === revision && quiet()
    const stillCurrent = () => ownerCurrent() && (this.#transcriptSequences.get(record) ?? 0) === sequence
    let session: Session, expectedBase: import('./transcripts.js').DurableTranscriptBase
    if (held.itemsLoaded) {
      const base = this.#durableTranscriptBases.get(record)
      if (!base || !this.#transcripts.matchesBase(held, base)) return null
      expectedBase = base
      session = held
    } else {
      const descriptor = this.#recoveryDescriptors.get(record.bodyGeneration)
      if (!descriptor?.durableIdentity) return null
      const turns = this.#transcripts.readRetainedTurnsAtBase(record.runtime, record.session.id, descriptor.durableIdentity)
      if (!turns) return null
      expectedBase = { kind: 'body', identity: descriptor.durableIdentity }
      session = { ...held, turns, itemsLoaded: true }
    }
    if (session.partialHistory || !stillCurrent()) return null
    const canonical = canonicalTranscriptBody(session.turns).canonical
    if (createHash('sha256').update(canonical).digest('hex') !== params.identity) return null
    if (!await this.#transcripts.persistExactBody(session, session, expectedBase) || !ownerCurrent() ||
        canonicalTranscriptBody(session.turns).canonical !== canonical || !this.#transcripts.matchesExactBody(session)) return null
    const verified = this.#transcripts.verifiedBase(session)
    if (!verified || verified.kind !== 'body' || (expectedBase.kind === 'body' && verified.identity !== expectedBase.identity)) return null
    if (expectedBase.kind === 'missing') {
      this.#durableTranscriptBases.set(record, verified)
      this.#transcripts.bindBase(session, record.bodyGeneration, verified)
    }
    if (!stillCurrent()) return null
    return { epoch: this.#transcriptEpoch, generation: record.bodyGeneration, revision, sequence, identity: params.identity }
  }

  /** Remove descriptors only when this Host no longer needs the released base. */
  #pruneRecoveryDescriptors(): void {
    for (const [generation, owner] of this.#descriptorOwners) {
      if (this.#descriptorReleases.has(generation)) continue
      const record = owner.deref()
      if (!record) {
        this.#recoveryDescriptors.remove(generation)
        this.#descriptorOwners.delete(generation)
        this.#pendingTranscriptOverlays.delete(generation)
        this.#pendingTranscriptBases.delete(generation)
        continue
      }
      const current = this.registry.get(record.runtime, record.session.id)
      const retainedForUndo = this.registry.forReopen(record.runtime, record.session.id)
      if (current !== record && retainedForUndo !== record) {
        this.#recoveryDescriptors.remove(generation)
        this.#descriptorOwners.delete(generation)
        this.#pendingTranscriptOverlays.delete(generation)
        this.#pendingTranscriptBases.delete(generation)
      }
    }
  }

  /** Closed bodies live in SQLite only after recovery facts are reserved. */
  async #releaseSessionBody(record: SessionRecord, ownsOperation = false): Promise<void> {
    this.#computerTurns.delete(`${record.runtime}\u0000${record.session.id}`)
    this.options.computer?.engine.close(JSON.stringify([String(record.runtime), String(record.session.id)]))
    const quiet = () => !record.live && !record.detached && record.running.size === 0 &&
      record.approvals.size === 0 && record.queue.messages.length === 0 &&
      !record.tasks.some(task => task.state === 'running') && !this.#queueBusy(record) &&
      !this.#reattaching.has(recordKey(record)) && !this.#reopenWaiters.has(recordKey(record)) &&
      !this.#dispatching.has(recordKey(record)) && !this.#draining.has(recordKey(record)) &&
      (this.#transcriptOperations.get(recordKey(record)) ?? 0) <= (ownsOperation ? 1 : 0)
    if (!quiet() || record.transcriptIncomplete || this.#transcripts.hasGenerationConflict(record.runtime, record.session.id) || !record.session.itemsLoaded || record.session.partialHistory || this.#pendingTranscriptOverlays.has(record.bodyGeneration)) return
    const recovered = this.#recoveredTranscriptBases.get(record.bodyGeneration)
    if (recovered) {
      this.#saveRecoveredTranscript(record)
      await recovered.saving
      if (this.#recoveredTranscriptBases.has(record.bodyGeneration) || !quiet()) return
    }
    const generation = record.bodyGeneration
    if (this.#descriptorReleases.has(generation)) return
    this.#descriptorReleases.add(generation)
    let reservation: symbol | null = null
    try {
      this.#pruneRecoveryDescriptors()
      const session = record.session, revision = record.bodyRevision
      const descriptor = recoveryDescriptor(session, '0'.repeat(64))
      reservation = this.#recoveryDescriptors.reserve(generation, descriptor)
      if (!reservation) return
      // A successful write alone is not a durability receipt. The verification
      // write refuses to replace a different stored body and reads it back from
      // an independent connection; pending writes keep this body protected.
      const base = this.#durableTranscriptBases.get(record) ?? this.#transcripts.observeBase(session, false)
      if (base && !this.#durableTranscriptBases.has(record)) {
        this.#durableTranscriptBases.set(record, base)
        this.#transcripts.bindBase(session, generation, base)
      }
      if (!base || !await this.#transcripts.releaseFromBase(session, generation, base, record.bodyAuthorityEpoch)) return
      // A read, late event, removal/undo or reopen overtaking the save owns the newer body.
      if (this.registry.get(record.runtime, session.id) === record && record.session === session &&
          createHash('sha256').update(canonicalTranscriptBody(session.turns).canonical).digest('hex') !== descriptor.identity) {
        this.#transcripts.record(session, { generation, authorityEpoch: record.bodyAuthorityEpoch, insight: this.#turnInsight.forSession(record.runtime, session.id) })
        return
      }
      const savedBase = this.#durableTranscriptBases.get(record)
      const verifiedBase = this.#transcripts.verifiedBase(session)
      if (!savedBase || savedBase.kind !== 'body' || !verifiedBase || verifiedBase.kind !== 'body' || verifiedBase.identity !== savedBase.identity) return
      if (this.registry.get(record.runtime, session.id) !== record || record.session !== session || record.bodyRevision !== revision || !quiet() ||
          createHash('sha256').update(canonicalTranscriptBody(session.turns).canonical).digest('hex') !== descriptor.identity ||
          !this.#transcripts.matchesExactBody(session)) return
      this.#recoveryDescriptors.cancel(reservation)
      reservation = this.#recoveryDescriptors.reserve(generation, { ...descriptor, durableIdentity: savedBase.identity })
      if (!reservation) return
      if (!this.#recoveryDescriptors.commit(reservation)) return
      reservation = null
      this.#descriptorOwners.set(generation, new WeakRef(record))
      this.#flushSessionIndex(record.runtime, session.id)
      record.session = { ...session, turns: [], itemsLoaded: false }
      this.#durableTranscriptBases.delete(record)
      this.#transcripts.unbindBase(session, generation)
      record.watched.clear()
      this.#turnInsight.forget(record.runtime, session.id)
    } finally {
      if (reservation) this.#recoveryDescriptors.cancel(reservation)
      this.#descriptorReleases.delete(generation)
    }
  }

  /**
   * Puts one conversation on the model, effort and switches a seat asked for.
   * What it is *actually* running afterwards is read back by the caller, from
   * the conversation — `#openSeat`, and a flow's re-arm.
   *
   * Read back rather than assumed, because a runtime drops a pick it declines
   * rather than failing — a seat that believes it is running at an effort it
   * is not is a seat with an unchecked claim on it, and a review signed with
   * that claim is a review that lies about who wrote it. A pick that fails is
   * logged and the rest still go on: whether that is fatal is the caller's.
   *
   * Applied at seating **and before every re-arm**. A bridge that restarts
   * holds no session state, so a conversation it reopens comes back on the
   * agent's own default: measured after a desk restart, a re-armed Gemini
   * seat billed as `default` — Cursor's Auto.
   *
   * A switch nobody asked for is turned *off*, not inherited. Picks persist
   * per agent on a desk, so the last seat's thinking switch is the next one's
   * default: twice the price of every round trip, under a line nobody wrote.
   */
  async #applySeatPicks(
    live: Awaited<ReturnType<AgentRuntime['createSession']>>,
    seat: { runtime: string; model?: string | null; effort?: string | null; thinking?: boolean },
  ): Promise<void> {
    for (const [id, value] of Object.entries({
      ...(seat.model ? { model: seat.model } : {}),
      ...(seat.effort ? { effort: seat.effort } : {}),
      ...(seat.thinking !== undefined ? { thinking: seat.thinking } : {}),
    })) {
      const option = live.options().find((one) => one.id === id)
      if (!option || String(option.currentValue) === String(value)) continue
      await live.setOption(id, value as never).catch((error: unknown) => {
        this.#logger.warn('a flow seat could not take a pick', {
          runtime: seat.runtime,
          option: id,
          value: String(value),
          error: describeError(error),
        })
      })
    }
    for (const option of live.options()) {
      if (option.id === 'thinking' && seat.thinking !== undefined) continue
      // A confirmation declares a switch that needs an explicit decision;
      // an inherited value is not the new seat's consent.
      if (option.type !== 'boolean' || !(option.confirm || ['thinking', 'fast'].includes(option.id))) continue
      if (option.disabled || option.currentValue !== true) continue
      await live.setOption(option.id, false).catch((error: unknown) => {
        this.#logger.warn('a flow seat inherited a switch it could not turn off', {
          runtime: seat.runtime,
          option: option.id,
          error: describeError(error),
        })
      })
    }
  }

  /**
   * What a seat is running, as the desk says it: the runtime, the model and
   * the effort by the labels the runtime gives them, and `thinking` when it
   * is on — from the controls as they stand, not as they were asked for.
   */
  #labelOf(runtime: string, ran: readonly ConfigOption[]): string {
    return [
      this.#runtimes.get(runtime)?.info.presentation.name ?? runtime,
      ...['model', 'effort'].map((id) => {
        const option = ran.find((one) => one.id === id)
        if (!option) return null
        const choice =
          option.type === 'select'
            ? option.choices.find((one) => String(one.value) === String(option.currentValue))
            : undefined
        return choice?.label ?? (option.currentValue == null ? null : String(option.currentValue))
      }),
      ran.find((one) => one.id === 'thinking')?.currentValue === true ? 'thinking' : null,
    ]
      .filter((one): one is string => Boolean(one))
      .join(' · ')
  }

  /** A Team owns its conversations after wrapping as well as while it runs. */
  #indexTeamOf(runtime: RuntimeId, id: SessionId): string | null {
    const held = this.#indexTeams.get(String(sessionKey(runtime, id)))
    if (held) return held
    const seat = this.#evidence?.seats.latestOf(runtime, id)
    return seat?.board ?? this.#goalStore.keptBy(runtime, id)[0] ?? null
  }

  #indexTeam(state: TeamState): void {
    const before = [...this.#indexTeams].filter(([, team]) => team === state.id).map(([key]) => key)
    const members = new Set((this.#team.membersOf(state.id) ?? state.members).map(String))
    for (const key of before) if (!members.has(key)) this.#indexTeams.delete(key)
    for (const key of members) this.#indexTeams.set(key, state.id)
    for (const key of new Set([...before, ...members])) {
      const { runtime, id } = splitSessionKey(key as import('@harnessdesk/protocol').SessionKey)
      this.#sessionIndex.setTeam(runtime, id, this.#indexTeamOf(runtime, id))
    }
  }

  #conversationProjection<T extends Session | SessionSummary>(native: T): T {
    const conversation = this.#sessionIndex.conversations.read({ runtime: native.runtime, sessionId: native.id })
    if (!conversation) {
      if (native.conversation === undefined) return native
      const { conversation: _lineage, ...clean } = native
      return clean as T
    }
    const root = conversation.segments[0]!
    const row = this.#sessionIndex.get(root.runtime, root.sessionId)
    return { ...native, ...(row ? { title: row.title, preview: row.preview } : {}), conversation }
  }

  #indexStatus(row: SessionSummary): SessionSummary {
    const record = this.registry.get(row.runtime, row.id)
    return { ...this.#conversationProjection(row), status: record?.live ? record.running.size > 0 ? { type: 'active' }
      : record.session.status.type === 'active' ? { type: 'idle' } : record.session.status : { type: 'notLoaded' } }
  }

  #listSessionIndex(params: import('@harnessdesk/protocol').HostParams<'session/index'>): Page<SessionSummary> {
    const runtimes = [...this.#runtimes.keys()].map(runtimeId).filter(id => params.runtimes === undefined || params.runtimes.includes(id))
    const page = this.#sessionIndex.list({ ...params, runtimes })
    return { ...page, data: page.data.map(row => this.#indexStatus(row)) }
  }

  readonly #archiveViewRefresh = new Map<RuntimeId, number>()
  readonly #indexArchiveReads = new Map<RuntimeId, Promise<void>>()
  readonly #indexArchiveChanges = new Map<string, number>()
  readonly #indexFolderBackfills = new Set<RuntimeId>()

  /** Native history confirms archives and repairs metadata, without adopting unrelated ids. */
  #reconcileIndexArchive(runtime: AgentRuntime): Promise<void> {
    if (this.#disposed || !['ready', 'idle'].includes(runtime.health().state)) return Promise.resolve()
    const existing = this.#indexArchiveReads.get(runtime.info.id)
    if (existing) return existing
    const read = Promise.resolve().then(async () => {
      await this.#sessionIndexSeed
      if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime) return
      if (!runtime.info.capabilities.archiveHistory) {
        await this.#archive.load()
        if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime) return
        for (const id of this.#sessionIndex.unresolvedArchive(runtime.info.id)) {
          this.#sessionIndex.confirmArchived(runtime.info.id, id, this.#archive.has(runtime.info.id, id))
        }
        if (!runtime.info.capabilities.listHistory || this.#indexFolderBackfills.has(runtime.info.id) || !this.#sessionIndex.hasMissingFolders(runtime.info.id)) return
        // One launch pass, at most 10,000 history rows. It observes ready agents
        // through their guarded native reader and never starts one for history.
        let cursor: string | undefined
        const seen = new Set<string>()
        for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
          if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime || !['ready', 'idle'].includes(runtime.health().state)) return
          const page = await this.#runtimeHistoryReaders.get(runtime)!({ pageSize: 500, ...(cursor ? { cursor } : {}) }, false)
          if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime) return
          // A guarded refusal is not an empty listing. Consume the launch pass
          // only after the agent actually answers its first page.
          if (page === null) return
          this.#indexFolderBackfills.add(runtime.info.id)
          for (const row of page.data.slice(0, 500)) {
            if (this.#sessionIndex.fillMissingMetadata({ ...row, runtime: runtime.info.id })) this.#sessionIndexRepos.read(row.cwd)
          }
          cursor = page.nextCursor ?? undefined
          if (!cursor || !this.#sessionIndex.hasMissingFolders(runtime.info.id)) return
          if (seen.has(cursor)) throw new Error('Folder listing repeated its cursor')
          seen.add(cursor)
        }
        return
      }
      const revisions = new Map(this.#indexArchiveChanges)
      for (const archived of ['only', 'exclude'] as const) {
        let cursor: string | undefined
        const seen = new Set<string>()
        const confirmed: SessionSummary[] = []
        do {
          if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime) return
          const page = (await this.#runtimeHistoryReaders.get(runtime)!({ archived, pageSize: 500, ...(cursor ? { cursor } : {}) }))!
          if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime) return
          confirmed.push(...page.data)
          cursor = page.nextCursor ?? undefined
          if (cursor && seen.has(cursor)) throw new Error('Archive listing repeated its cursor')
          if (cursor) seen.add(cursor)
        } while (cursor)
        if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime) return
        for (const row of confirmed) {
          if (this.#sessionIndex.fillMissingMetadata({ ...row, runtime: runtime.info.id })) this.#sessionIndexRepos.read(row.cwd)
          const key = String(sessionKey(runtime.info.id, row.id))
          if (this.#indexArchiveChanges.get(key) !== revisions.get(key)) continue
          this.#sessionIndex.confirmArchived(runtime.info.id, row.id, archived === 'only')
        }
      }
      // Some native listings omit their own ids. Only a per-thread answer
      // can resolve them; absence and failed reads prove nothing.
      const omitted = [...this.#sessionIndex.unresolvedArchive(runtime.info.id)]
      let next = 0
      await Promise.all(Array.from({ length: Math.min(3, omitted.length) }, async () => {
        while (next < omitted.length) {
          const id = omitted[next++]!
          if (this.#disposed || this.#runtimes.get(runtime.info.id) !== runtime) return
          const key = String(sessionKey(runtime.info.id, id))
          const finishRead = this.#beginHistoryRead(runtime.info.id, id)
          try {
            const read = await runtime.readSession(id)
            if (!this.#disposed && this.#runtimes.get(runtime.info.id) === runtime && this.#sessionIndex.fillMissingMetadata(read)) this.#sessionIndexRepos.read(read.cwd)
            if (!this.#disposed && this.#runtimes.get(runtime.info.id) === runtime &&
              this.#indexArchiveChanges.get(key) === revisions.get(key) && typeof read.archived === 'boolean') {
              this.#sessionIndex.confirmArchived(runtime.info.id, id, read.archived)
            }
          } catch { /* Retry unresolved rows on the next completed pass. */ }
          finally { finishRead() }
        }
      }))
      if (!this.#disposed && this.#runtimes.get(runtime.info.id) === runtime) this.#sessionIndex.clearArchiveError(runtime.info.id)
    }).catch((error: unknown) => {
      if (!this.#disposed) this.#sessionIndex.archiveError(runtime.info.id, String(error))
      this.#logger.warn('the sidebar archive authority could not be reconciled', { runtime: runtime.info.id, error: String(error) })
    }).finally(() => { if (this.#indexArchiveReads.get(runtime.info.id) === read) this.#indexArchiveReads.delete(runtime.info.id) })
    this.#indexArchiveReads.set(runtime.info.id, read)
    return read
  }

  #sweepRemoved(before: number): Promise<void> {
    if (!this.#startCalled || this.#disposed) return Promise.resolve()
    if (this.#removalSweepWork) return this.#removalSweepWork
    this.#removalSweepWork = (async () => {
      const records = this.#sessionIndex.expiredWorktrees(before)
      await this.#transcripts.sweepRemoved(before)
      for (const row of records) {
        if (this.#disposed) return
        if (!this.#sessionIndex.isRemoved(row.runtime, row.id)) continue
        this.#sessionIndex.forgetStartCommit(row.runtime, row.id)
        const warning = await this.#sessionWorktrees.cleanup(row.runtime, row.id)
        if (warning) this.#push({ method: 'session/worktreeKept', params: { runtime: row.runtime, sessionId: row.id, message: warning } })
      }
    })().finally(() => { this.#removalSweepWork = null })
    return this.#removalSweepWork
  }

  #scheduleRemovalSweep(): void {
    clearTimeout(this.#removalSweep)
    if (!this.#startCalled || this.#disposed) return
    const removals = this.#transcripts.removedBodies()
    const deadlines = [...removals.map(row => row.removed_at + SESSION_REMOVE_UNDO_MS), ...this.registry.removalDeadlines(), ...this.#sessionIndex.expiredWorktrees(Number.MAX_SAFE_INTEGER).map(row => {
      const dbRow = this.#sessionIndex.removalTime(row.runtime, row.id); return (dbRow ?? Date.now()) + SESSION_REMOVE_UNDO_MS
    })]
    if (deadlines.length === 0 || this.#disposed) return
    const due = Math.min(...deadlines)
    this.#removalSweep = setTimeout(() => {
      this.registry.sweepRemoved(Date.now())
      this.#pruneRecoveryDescriptors()
      void this.#sweepRemoved(Date.now() - SESSION_REMOVE_UNDO_MS).then(() => this.#scheduleRemovalSweep())
        .catch(error => this.#logger.warn('removed conversation bodies could not be swept', { error: String(error) }))
    }, Math.max(0, due - Date.now()))
    this.#removalSweep.unref()
  }

  #evictCached(cap = this.options.cachedBodyCapBytes ?? 500 * 1024 * 1024): { count: number; bytes: number } {
    // A cache eviction intentionally removes the durable base. Only that exact
    // transaction can retire its released descriptor; a missing or unreadable
    // body observed by a later read is not proof that the cache evicted it.
    const owners = new Map<string, { record: SessionRecord; revision: number; epoch: number }>()
    return this.#transcripts.evictCached(cap, (runtime, id) => {
      const record = this.registry.get(runtime, id)
      if (!record) return false
      const generation = record.bodyGeneration, key = recordKey(record)
      if (record.live || record.running.size > 0 || record.approvals.size > 0 ||
          record.queue.messages.length > 0 || record.tasks.some(task => task.state === 'running') || this.#queueBusy(record) ||
          record.transcriptIncomplete || this.#transcripts.hasOutstandingWrite(runtime, id) ||
          this.#descriptorReleases.has(generation) || this.#pendingTranscriptOverlays.has(generation) ||
          this.#recoveredTranscriptBases.has(generation) || this.#transcriptOperations.has(key) || this.#reattaching.has(key) ||
          this.#reopenWaiters.has(key) || this.#dispatching.has(key) || this.#draining.has(key)) return true
      owners.set(String(sessionKey(runtime, id)), { record, revision: record.bodyRevision, epoch: record.bodyAuthorityEpoch })
      return false
    }, (runtime, id) => {
      const owner = owners.get(String(sessionKey(runtime, id)))
      if (!owner || this.registry.get(runtime, id) !== owner.record || owner.record.bodyRevision !== owner.revision ||
          owner.record.bodyAuthorityEpoch !== owner.epoch || owner.record.session.itemsLoaded || owner.record.live ||
          owner.record.transcriptIncomplete) return
      const generation = owner.record.bodyGeneration
      this.#recoveryDescriptors.remove(generation)
      this.#descriptorOwners.delete(generation)
      this.#durableTranscriptBases.delete(owner.record)
      this.#transcripts.unbindBase(owner.record.session, generation)
    })
  }

  #scheduleCacheEviction(): void {
    if (this.#disposed || this.#cacheEvictionTimer) return
    this.#cacheEvictionTimer = setTimeout(() => {
      this.#cacheEvictionTimer = undefined
      try { this.#evictCached() }
      catch (error) { this.#logger.warn('cached bodies could not be evicted', { error: String(error) }) }
    }, 800)
    this.#cacheEvictionTimer.unref()
  }

  #cancelSessionIndex(runtime: RuntimeId, id: SessionId): void {
    const key = String(sessionKey(runtime, id))
    const timer = this.#indexTimers.get(key)
    if (timer) clearTimeout(timer)
    this.#indexTimers.delete(key)
    this.#indexPending.delete(key)
  }

  #flushSessionIndex(runtime: RuntimeId, id: SessionId): void {
    const pending = this.#indexPending.get(String(sessionKey(runtime, id)))
    if (pending) this.#recordSessionIndex(pending, true)
  }

  /** Registry-only body changes have no runtime event to schedule their write. */
  #recordRegistryMutation(record: SessionRecord, previous: Session): void {
    const key = recordKey(record), next = record.session
    if (this.#transcriptOperations.has(key)) {
      if (!this.#deferredRegistryMutations.has(key)) this.#deferredRegistryMutations.set(key, { record, previous })
      return
    }
    const persisted = (value: Session) => ({ turns: value.turns, cwd: value.cwd, title: value.title, preview: value.preview,
      usage: value.usage, createdAt: value.createdAt, updatedAt: value.updatedAt })
    if (this.#disposed || this.registry.get(record.runtime, next.id) !== record || this.#runtimeFolds.has(key) ||
        this.#transcriptOperations.has(key) || !this.#durableTranscriptBases.has(record) || record.transcriptIncomplete ||
        this.#recoveredTranscriptBases.has(record.bodyGeneration) || !next.itemsLoaded || next.partialHistory ||
        isDeepStrictEqual(persisted(previous), persisted(next))) return
    const insight = this.#turnInsight.forSession(record.runtime, next.id)
    // Do not invalidate a source fingerprint for a registry fold that exactly
    // reproduces the durable body and has no outstanding body or new insight.
    if (!insight.length && !this.#transcripts.hasOutstandingWrite(record.runtime, next.id)) {
      const observed = this.#transcripts.observeBase(next, false), base = this.#durableTranscriptBases.get(record)
      if (observed && base && isDeepStrictEqual(observed, base)) return
    }
    this.#transcripts.record(next, { now: true, insight,
      generation: record.bodyGeneration, revision: record.bodyRevision, authorityEpoch: record.bodyAuthorityEpoch })
  }

  /** Detachment can settle running turn statuses without emitting a session event. */
  #recordDetachedTranscripts(runtime: RuntimeId): void {
    for (const record of this.registry.all()) {
      if (record.runtime !== runtime || record.transcriptIncomplete || this.#recoveredTranscriptBases.has(record.bodyGeneration)) continue
      this.#transcripts.record(record.session, { now: true, insight: this.#turnInsight.forSession(runtime, record.session.id),
        generation: record.bodyGeneration, revision: record.bodyRevision, authorityEpoch: record.bodyAuthorityEpoch })
    }
  }

  /** Shares the transcript writer's settle window; completed turns land at once. */
  #recordSessionIndex(session: Session, now = false): void {
    const key = String(sessionKey(session.runtime, session.id))
    this.#cancelSessionIndex(session.runtime, session.id)
    // A consult is never a row. While one opens, its runtime's rows wait: the consult may not have its id yet.
    if (this.#consulting.has(key)) return
    if (this.#openingOn(session.runtime)) {
      if (!this.#disposed) now = false
      // No timer may requeue a write while quit drains this map. An opening
      // without a known row or an ordinary creation's folder may be the consult.
      else if (!this.#sessionIndex.get(session.runtime, session.id) && !this.#sessionIndex.folder(session.runtime, session.id)) return
    }
    if (!now) {
      this.#indexPending.set(key, session)
      const timer = setTimeout(() => this.#recordSessionIndex(session, true), 800)
      timer.unref()
      this.#indexTimers.set(key, timer)
      return
    }
    const named = this.#names.nameOf(session.runtime, session.id)
    // An agent names a conversation's opening only once it has stored a turn, and the copy held here is the one
    // from before that. So a conversation started on this desk had no opening in its row, and was named only from
    // the body in memory: once that body was released, every list that reads the row (a paired phone's, this
    // window's after a restart) called it untitled. The row keeps the opening the body shows, cut where the
    // agents cut theirs; a released body says nothing either way, so it leaves the row's opening as it is.
    const opening = session.preview ?? (session.itemsLoaded && !session.partialHistory
      ? firstAsk(session)?.slice(0, 120) || null
      : this.#sessionIndex.get(session.runtime, session.id)?.preview ?? null)
    this.#sessionIndex.upsert({
      id: session.id, runtime: session.runtime, cwd: session.cwd,
      title: named ?? session.title ?? null, preview: opening,
      createdAt: session.createdAt, updatedAt: session.updatedAt,
      status: session.status, git: session.git ?? null,
    }, { origin: 'imported', teamId: this.#indexTeamOf(session.runtime, session.id) })
    if (this.#startCalled && !this.#disposed) {
      void this.#sessionWorktrees.remember(session.runtime, session.id).catch(error => this.#logger.warn('conversation worktree inventory could not be read', { error: String(error) }))
    }
  }

  readonly #loadoutHandles = new WeakSet<AgentSession>()

  #noteCreatedTranscript(session: Session): void {
    const record = this.registry.get(session.runtime, session.id)
    if (!record || this.#durableTranscriptBases.has(record)) return
    const base = this.#transcripts.observeBase(record.session, true)
    if (base) {
      this.#durableTranscriptBases.set(record, base)
      this.#transcripts.bindBase(record.session, record.bodyGeneration, base)
    }
  }

  #observeLoadout(runtime: AgentRuntime, id: SessionId, cwd: string): void {
    // A Seat is registered before it is kept. Its single observation starts
    // when that hold ends, so even an immediate runtime reply carries its Seat id.
    if (this.#disposed || this.#seating.has(sessionKey(runtime.info.id, id))) return
    const live = this.registry.get(runtime.info.id, id)?.live
    if (!live || this.#loadoutHandles.has(live)) return
    this.#loadoutHandles.add(live)
    this.#loadouts.observe(runtime, id, cwd, () => this.#evidence.seats.latestKeptOf(runtime.info.id, id)?.id ?? null)
  }

  #attach(runtime: AgentRuntime, id: Session['id'], live: Awaited<ReturnType<AgentRuntime['createSession']>>, observe = true) {
    this.#sessionIndex.admitCreated(runtime.info.id, id)
    const existing = this.registry.get(runtime.info.id, id)
    if (existing) {
      if (existing.live !== live) {
        if (existing.live) this.#unfinalizedApprovals.delete(existing.live)
        this.#loadoutHandles.delete(live)
      }
      existing.live = live
      const folder = this.#sessionIndex.folder(runtime.info.id, id)
      if (folder) existing.session = { ...existing.session, folderBinding: folder.binding }
      this.#recordSessionIndex(existing.session, true)
      if (observe) this.#observeLoadout(runtime, id, existing.session.cwd)
      return existing.session
    }
    // `session/started` normally arrives first and seeds the registry; this is
    // the fallback if a runtime attaches without announcing.
    const folder = this.#sessionIndex.folder(runtime.info.id, id)
    const seeded: Session = {
      id,
      runtime: runtime.info.id,
      cwd: live.settings().cwd,
      ...(folder ? { folderBinding: folder.binding } : {}),
      status: { type: 'idle' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      settings: live.settings(),
      options: live.options(),
      turns: [],
      itemsLoaded: true,
    }
    const session = this.registry.upsert(seeded, live).session
    this.#recordSessionIndex(session, true)
    if (observe) this.#observeLoadout(runtime, id, session.cwd)
    return session
  }

  async #terminalFolder(runtime: RuntimeId, id: SessionId, requested: string, expected?: WorkspaceFolderBinding): Promise<WorkspaceFolderBinding> {
    const saved = this.#sessionIndex.folder(runtime, id)
    const record = this.registry.get(runtime, id)
    const raw = record?.live?.settings().cwd || record?.session.cwd || this.#sessionIndex.get(runtime, id)?.cwd
    if (saved) {
      if ((!samePath(requested, saved.cwd) && !samePath(requested, saved.binding.path)) ||
          (expected && (!samePath(expected.path, saved.binding.path) ||
            (expected.identity !== undefined && expected.identity !== saved.binding.identity)))) {
        throw new Error('The requested folder does not match this conversation.')
      }
      return saved.binding
    }
    // Older sessions may only have the runtime’s working directory. A spelling that
    // still resolves through a link cannot prove where that conversation began.
    if (!raw || !samePath(raw, requested)) throw new Error('This conversation’s original folder could not be verified.')
    const observed = await readWorkspaceFolder(raw)
    if (!samePath(raw, observed.path) || (expected && (!samePath(expected.path, observed.path) ||
      (expected.identity !== undefined && expected.identity !== observed.identity)))) {
      throw new Error('This conversation’s original folder could not be verified. Open the intended project folder for a terminal.')
    }
    this.#sessionIndex.captureFolder(runtime, id, raw, observed)
    return observed
  }

  #runtime(params: unknown): AgentRuntime {
    const id = (params as { runtime?: string }).runtime
    const runtime = id ? this.#runtimes.get(id) : undefined
    if (!runtime) throw new Error(`No runtime is registered with id ${JSON.stringify(id)}`)
    return runtime
  }

  /**
   * The roster the library reads and writes against: every runtime, not the
   * selected one — the whole point is the comparison between them. The
   * scanner takes `InventoryAgent`, not `AgentRuntime`; the narrowing here is
   * what lets it live in a package with no HarnessDesk in it. The brand
   * fallback is ours too: the guess belongs beside the runtimes it guesses
   * about.
   *
   * One entry per *agent*, never per account. Two accounts of one harness
   * share a home where only the credential is private (`accounts.ts` builds
   * exactly that), so their columns could not disagree — and a person asking
   * "does this skill reach Codex?" is not asking it once per sign-in. Prefer
   * the runtime that can be asked what it loaded; measured beats mapped,
   * whoever is signed in.
   */
  async #inventoryAgents(): Promise<InventoryAgent[]> {
    // Startup discovers idle programs in the background. Read the layout of
    // the selected program after that work, without starting an idle agent.
    await Promise.all([...this.#runtimes.values()].map(async runtime => {
      if (!('inventoryProfile' in runtime)) return
      const id = String(runtime.info.id)
      await this.#discoveringRuntimes.get(id)
      if (this.#runtimes.get(id) === runtime && this.#startingRuntimes.has(id)) await this.#startOne(runtime)
    }))
    const byBrand = new Map<string, InventoryAgent>()
    for (const runtime of this.#runtimes.values()) {
      const profile = runtime.inventoryProfile
      const brand = profile?.brand ??
        runtime.info.presentation.brand ??
        runtime.info.presentation.name.toLowerCase().replace(/\s+/g, '')
      const key = JSON.stringify([brand, profile?.home ?? null, Boolean(profile)])
      const kept = byBrand.get(key)
      if (kept && (kept.listSkills || !runtime.listSkills)) continue
      byBrand.set(key, {
        ...(profile ? { inventoryProfile: profile } : {}),
        id: runtime.info.id,
        brand,
        ...(runtime.listSkills ? { listSkills: runtime.listSkills.bind(runtime) } : {}),
        // The rejections too, where the runtime reports them: without this
        // the scanner cannot tell a definition an agent refuses from one it
        // has not re-read, and calls both "not loaded yet" for ever.
        ...(runtime.listSkillProblems
          ? { listSkillProblems: runtime.listSkillProblems.bind(runtime) }
          : {}),
      })
    }
    return [...byBrand.values()]
  }

  /** Keep the retained body and all pending observations until a replay is proven safe. */
  #quarantineTranscriptReplay(held: SessionRecord, runtime: RuntimeId): { runtime: RuntimeId; id: SessionId; owner: object; capture: PendingTranscript } {
    const key = `${held.bodyGeneration}\u0000${held.bodyAuthorityEpoch}`
    const owner = {}, capture = new PendingTranscript({ runtime: String(runtime), sessionId: String(held.session.id), owner })
    if (!capture.retainLocal(held.session, owner)) throw new Error('Cannot protect the current conversation body')
    for (const body of this.#transcripts.pendingBodies(runtime, held.session.id, held.bodyGeneration, held.bodyAuthorityEpoch)) {
      if (!capture.retainLocal(body, owner)) throw new Error('Cannot protect pending conversation activity')
    }
    const conflict = { runtime, id: held.session.id, owner, capture }
    this.#conflictingTranscripts.set(key, conflict)
    held.transcriptIncomplete = true
    this.#logger.warn('Conversation history pending', { reason: 'replay-conflict', runtime, sessionId: held.session.id })
    this.#transcripts.protectPending(runtime, held.session.id, held.bodyGeneration, held.bodyAuthorityEpoch)
    this.#invalidateTranscriptCache(held)
    return conflict
  }

  #onEvent(runtime: RuntimeId, event: AgentEvent, source?: AgentRuntime): void {
    // Lineage belongs to this desk. A native replay can supply only its own session.
    if (event.type === 'session/started' && event.session.conversation !== undefined) {
      const { conversation: _lineage, ...native } = event.session
      event = { ...event, session: native }
    }
    if (this.#disposed) return
    const id = event.type === 'session/started' ? event.session.id : event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : undefined
    if (source && id && event.type !== 'session/closed' && event.type !== 'session/detached' && this.#withheldResumeEvents.has(String(sessionKey(runtime, id)))) return
    const computerKey = id === undefined ? null : `${runtime}\u0000${id}`
    const priorComputerTurn = computerKey === null ? undefined : this.#computerTurns.get(computerKey)
    if (computerKey !== null) {
      if (event.type === 'turn/started') {
        if (priorComputerTurn && priorComputerTurn.turnId !== event.turn.id)
          this.options.computer?.engine.release(JSON.stringify([String(runtime), String(event.sessionId)]))
        if (priorComputerTurn?.turnId !== event.turn.id)
          this.options.computer?.engine.startTurn(JSON.stringify([String(runtime), String(event.sessionId)]))
        this.#computerTurns.set(computerKey, { turnId: event.turn.id })
      }
      else if (event.type === 'session/closed' || event.type === 'session/detached' || event.type === 'session/status' && event.status.type === 'idle' ||
        event.type === 'turn/completed' && priorComputerTurn?.turnId === event.turn.id) this.#computerTurns.delete(computerKey)
    }
    if (event.type === 'session/closed' || event.type === 'session/detached')
      this.options.computer?.engine.close(JSON.stringify([String(runtime), String(event.sessionId)]))
    else if (event.type === 'turn/completed' && (!priorComputerTurn || priorComputerTurn.turnId === event.turn.id) || event.type === 'session/status' && event.status.type === 'idle')
      this.options.computer?.engine.release(JSON.stringify([String(runtime), String(event.sessionId)]))
    if (id && event.type === 'approval/requested' && !this.registry.get(runtime, id)?.live) {
      const pending = this.#pendingReopenApprovals(runtime, id, source)
      if (pending) { pending.set(String(event.approval.id), event.approval); return }
    }
    if (event.type === 'approval/resolved') this.#pendingReopenApprovals(runtime, event.sessionId, source)?.delete(String(event.approvalId))
    if (id && (event.type === 'session/closed' || event.type === 'session/detached')) this.#pendingReopenApprovals(runtime, id, source)?.clear()
    if (id && this.#sessionIndex.isRemoved(runtime, id)) return
    const held = id ? this.registry.get(runtime, id) : undefined
    // Loading history can announce the adapter's open time. Only announcements
    // within a read are replay; activity announcements keep their own clock.
    if (event.type === 'session/started' && this.#historyReads.has(String(sessionKey(runtime, event.session.id)))) {
      event = { ...event, session: this.#preserveReadRecency(event.session) }
    }
    const initial = !held && source && this.ownsRuntime(source) && !this.#creatingTranscripts.has(runtime) && event.type === 'session/started' &&
      event.session.runtime === runtime && event.session.itemsLoaded && !event.session.partialHistory &&
      !this.#sessionIndex.isRemoved(runtime, event.session.id) && this.#transcripts.mayObserveInitialBase(event.session)
      ? this.#transcripts.observeBase(event.session, true) : undefined
    let ambiguousProse = false, replaceReplayTurns = false, clearReplayUsage = false
    if (held && event.type === 'session/started' && held.session.itemsLoaded && !held.transcriptIncomplete) {
      if (held.running.size > 0) ambiguousProse = conflictsWithRunningPrompt(event.session, held.session, held.running)
      else if (!this.#transcripts.pendingReplayConflict(event.session, held.bodyGeneration, held.bodyAuthorityEpoch, held.session)) {
        const candidate = reconcileProseReplay(event.session, held.session)
        ambiguousProse = candidate.kind === 'ambiguous'
        if (candidate.kind === 'reconciled') { event = { ...event, session: candidate.session }; replaceReplayTurns = candidate.replaceTurns === true; clearReplayUsage = candidate.advanced === true && !candidate.session.usage }
        else if (candidate.kind === 'ordinary' && candidate.advanced) clearReplayUsage = !event.session.usage
      }
    }
    if (held && event.type === 'session/started' && !ambiguousProse) {
      event = { ...event, session: this.#transcripts.replayWithPendingMetadata(event.session, held.bodyGeneration, held.bodyAuthorityEpoch) }
    }
    if (held) {
      const key = `${held.bodyGeneration}\u0000${held.bodyAuthorityEpoch}`
      let conflict = this.#conflictingTranscripts.get(key)
      // Only a full replay of this epoch's retained view can release
      // quarantine, after the original captured items are covered too.
      if (conflict && event.type === 'session/started' && event.session.itemsLoaded && !event.session.partialHistory &&
          held.session.itemsLoaded && isDeepStrictEqual(event.session.turns, held.session.turns) &&
          ![...this.#conflictingTranscripts.keys()].some(entry => entry !== key && entry.startsWith(`${held.bodyGeneration}\u0000`))) {
        held.transcriptIncomplete = false
        const { historyPending: _pending, ...complete } = held.session
        held.session = complete
        if (this.#transcripts.resumeAfterReplay(held.session, held.bodyGeneration, held.bodyAuthorityEpoch, conflict.capture)) {
          this.#conflictingTranscripts.delete(key)
          conflict = undefined
          this.#invalidateTranscriptCache(held)
        } else {
          held.transcriptIncomplete = true
        }
      }
      const hasOldConflict = [...this.#conflictingTranscripts.keys()].some(entry => entry.startsWith(`${held.bodyGeneration}\u0000`))
      if (!conflict && ((event.type === 'session/started' && !held.transcriptIncomplete &&
          (ambiguousProse || this.#transcripts.pendingReplayConflict(event.session, held.bodyGeneration, held.bodyAuthorityEpoch, held.session))) ||
          (held.transcriptIncomplete && hasOldConflict))) {
        conflict = this.#quarantineTranscriptReplay(held, runtime)
      }
      if (conflict) {
        if (event.type === 'session/started') conflict.capture.quarantine(event, conflict.owner)
        else conflict.capture.observeLocal(event, conflict.owner)
      }
      // The replay remains in capture, but cannot replace the faithful held
      // view. Later ordered activity continues to fold into that view.
      if (conflict && event.type === 'session/started') event = { ...event, session: { ...held.session, historyPending: true } }
    }
    if (held?.session.itemsLoaded && !held.session.partialHistory && !held.transcriptIncomplete &&
        !this.#durableTranscriptBases.has(held) && !this.#unverifiedTranscriptBases.has(held)) {
      const base = this.#transcripts.observeBase(held.session, false)
      if (base) {
        this.#durableTranscriptBases.set(held, base)
        this.#transcripts.bindBase(held.session, held.bodyGeneration, base)
      } else this.#unverifiedTranscriptBases.add(held)
    }
    if (held?.transcriptIncomplete) this.#restorePendingTranscript(held)
    let hydrated = false
    const wasUnloaded = !!held && !held.session.itemsLoaded
    if (held && !held.session.itemsLoaded && (event.type === 'session/started' || event.type.startsWith('turn/') || event.type.startsWith('item/') || event.type === 'notice' || event.type === 'error')) {
      const descriptor = this.#recoveryDescriptors.get(held.bodyGeneration)
      const turns = descriptor
        ? descriptor.durableIdentity ? this.#transcripts.readRetainedTurnsAtBase(runtime, id!, descriptor.durableIdentity) : null
        : this.#transcripts.readRetainedTurns(runtime, id!)
      if (turns && (!descriptor || createHash('sha256').update(canonicalTranscriptBody(turns).canonical).digest('hex') === descriptor.identity)) {
        held.session = { ...held.session, turns, itemsLoaded: true }; hydrated = !!descriptor
        if (descriptor) {
          const base = { kind: 'body' as const, identity: descriptor.durableIdentity! }
          this.#durableTranscriptBases.set(held, base)
          this.#transcripts.bindBase(held.session, held.bodyGeneration, base)
        }
      } else if (descriptor && !this.#pendingTranscriptOverlays.has(held.bodyGeneration)) {
        this.#pendingTranscriptBases.set(held.bodyGeneration, held.session)
        this.#pendingTranscriptOverlays.set(held.bodyGeneration, new PendingSessionOverlay(descriptor))
        held.transcriptIncomplete = true
        this.#logger.warn('Conversation history pending', { reason: 'missing-retained-base', runtime, sessionId: held.session.id })
        this.#invalidateTranscriptCache(held)
        this.#push({ method: 'event', params: { runtime, event: { type: 'notice', class: 'conversation', level: 'warning', sessionId: held.session.id,
          message: 'Saved conversation history is unavailable. New activity is being kept in memory.' } } })
      }
    }
    // A released body is only comparable after its exact base is hydrated.
    // Decide before registry.apply can fold the replay into that base.
    if (wasUnloaded && held?.session.itemsLoaded && !held.transcriptIncomplete && held.running.size === 0 && event.type === 'session/started') {
      const candidate = reconcileProseReplay(event.session, held.session)
      if (candidate.kind === 'reconciled') { event = { ...event, session: candidate.session }; replaceReplayTurns = candidate.replaceTurns === true; clearReplayUsage = candidate.advanced === true && !candidate.session.usage }
      else if (candidate.kind === 'ordinary' && candidate.advanced) clearReplayUsage = !event.session.usage
      else if (candidate.kind === 'ambiguous') {
        const conflict = this.#quarantineTranscriptReplay(held, runtime)
        conflict.capture.quarantine(event, conflict.owner)
        event = { ...event, session: { ...held.session, historyPending: true } }
      }
    }
    let replayOnlyBody = false
    if (held && !held.transcriptIncomplete && event.type === 'session/started') {
      const enriched = this.#transcripts.enrichReplay(event.session, held.session)
      // Restoring an unchanged body from a lossy replay adds no source work.
      // Recording it would invalidate the last reconciled source fingerprint.
      replayOnlyBody = !this.#transcripts.hasOutstandingWrite(runtime, held.session.id) &&
        enriched !== event.session && isDeepStrictEqual(transcriptSessionFacts(enriched), transcriptSessionFacts(held.session))
      event = { ...event, session: enriched }
    }
    // The exact prose proof covers both histories. When source segmentation
    // carries independent facts, merging turns by ID would duplicate moved
    // items; fold against that proven replacement instead.
    if ((replaceReplayTurns || clearReplayUsage) && held && !held.transcriptIncomplete && event.type === 'session/started') {
      held.session = { ...held.session, ...(replaceReplayTurns ? { turns: event.session.turns } : {}), ...(clearReplayUsage ? { usage: null } : {}) }
    }
    if (event.type === 'account/changed') {
      if (!event.pendingReadsCurrent) this.#accountReads.get(runtime)?.invalidate()
      // The first observation can be a runtime's startup state, not a change of account.
      if (this.#usage?.asked(runtime)) void this.#usage.forgetHistory(runtime)
    }
    if (event.type === 'catalog/changed' || event.type === 'runtime/options') {
      const owner = this.#runtimeSources.get(String(runtime))
      if (owner?.observations && owner.health().state === 'ready') this.#recordObservations(owner, owner.observations())
    }
    withCanonicalPaths(() => this.#foldEvent(runtime, event, initial?.kind === 'missing' ? initial : undefined, source, replayOnlyBody))
    if (hydrated && held?.session.itemsLoaded && !this.#pendingTranscriptOverlays.has(held.bodyGeneration)) {
      this.#recoveryDescriptors.remove(held.bodyGeneration)
      this.#descriptorOwners.delete(held.bodyGeneration)
    }
  }

  #invalidateTranscriptCache(record: SessionRecord): void {
    if (this.#disposed || this.registry.get(record.runtime, record.session.id) !== record) return
    const sequence = (this.#transcriptSequences.get(record) ?? 0) + 1
    this.#transcriptSequences.set(record, sequence)
    this.#push({ method: 'session/cache-invalidated', params: { runtime: record.runtime, sessionId: record.session.id,
      watermark: { epoch: this.#transcriptEpoch, generation: record.bodyGeneration, revision: record.bodyRevision, sequence } } })
  }

  #clearSettledHistoryPending(record: SessionRecord): void {
    const settled = () => !record.transcriptIncomplete && !this.#recoveredTranscriptBases.has(record.bodyGeneration) &&
      !this.#transcripts.hasProtectedChanges(record.runtime, record.session.id)
    const served = () => record.session.historyPending || this.#servedHistoryPending.has(record)
    if (!served() || !settled()) return
    const push = (session: Session) => {
      if (!session.itemsLoaded) return
      const { historyPending: _pending, ...complete } = session
      if (record.session.historyPending) {
        const { historyPending: _mark, ...unmarked } = record.session
        record.session = unmarked
      }
      this.#servedHistoryPending.delete(record)
      this.#push({ method: 'event', params: { runtime: record.runtime,
        event: { type: 'session/started', session: complete },
        transcriptFence: { epoch: this.#transcriptEpoch, generation: record.bodyGeneration, revision: record.bodyRevision } } })
    }
    if (record.session.itemsLoaded) { push(record.session); return }
    // A pending projection may have shown durable turns that the record no
    // longer holds. Clearing its mark must not replace that view with an empty body.
    const session = record.session, generation = record.bodyGeneration, revision = record.bodyRevision
    void this.#transcripts.recover(record.runtime, session.id).then(body => {
      if (!body || this.#disposed || this.registry.get(record.runtime, session.id) !== record ||
          record.session !== session || record.bodyGeneration !== generation || record.bodyRevision !== revision || !served() || !settled()) return
      push({ ...record.session, turns: body.turns, itemsLoaded: true })
    }).catch(() => { /* Keep the served mark so a later read can clear it. */ })
  }

  #historyPendingView(record: SessionRecord, session: Session = record.session): Session {
    this.#servedHistoryPending.add(record)
    return { ...session, historyPending: true }
  }

  /** Read-only projections never grant the missing base's write authority. */
  async #pendingTranscriptView(record: SessionRecord): Promise<Session> {
    if (record.session.itemsLoaded) return structuredClone(this.#historyPendingView(record))
    let kept: Session | null = null
    try { kept = await this.#transcripts.recover(record.runtime, record.session.id) }
    catch { /* Protected or unavailable storage still permits an independent memory view. */ }
    if (kept) {
      const overlay = this.#pendingTranscriptOverlays.get(record.bodyGeneration)
      const base = this.#pendingTranscriptBases.get(record.bodyGeneration)
      if (overlay && base) try {
        return this.#historyPendingView(record, overlay.materialize({ ...base, turns: kept.turns, itemsLoaded: true }))
      } catch { /* A different durable body is readable, but cannot receive this overlay. */ }
      return this.#historyPendingView(record, kept)
    }
    const available = this.#pendingTranscriptOverlays.get(record.bodyGeneration)?.available(record.session)
    if (available) return this.#historyPendingView(record, available)
    throw Object.assign(new Error('Conversation history is unavailable. Recent activity is being kept in memory.'), { wireCode: 'historyUnavailable' })
  }

  /** Reconstitute only from the exact durable base associated with this record. */
  #restorePendingTranscript(record: SessionRecord): boolean {
    const generation = record.bodyGeneration
    const overlay = this.#pendingTranscriptOverlays.get(generation)
    const base = this.#pendingTranscriptBases.get(generation)
    const descriptor = this.#recoveryDescriptors.get(generation)
    if (!overlay || !base || !descriptor || this.registry.get(record.runtime, record.session.id) !== record) return false
    if (!descriptor.durableIdentity) return false
    const turns = this.#transcripts.readRetainedTurnsAtBase(record.runtime, record.session.id, descriptor.durableIdentity)
    if (!turns || createHash('sha256').update(canonicalTranscriptBody(turns).canonical).digest('hex') !== descriptor.identity) return false
    let recovered: Session
    // What the host holds of the folders is laid over a body rebuilt from a stored base, as over one a runtime announced.
    try { recovered = seatedSession(overlay.materialize({ ...base, turns, itemsLoaded: true }), record.seatedAs, record.rootsJudged) }
    catch { return false }
    const { historyPending: _pending, ...complete } = recovered
    record.session = complete
    record.transcriptIncomplete = false
    this.#pendingTranscriptOverlays.delete(generation)
    this.#pendingTranscriptBases.delete(generation)
    this.#forgottenTranscripts.delete(`${record.runtime}\u0000${String(record.session.id)}`)
    this.#recoveredTranscriptBases.set(generation, { base: { kind: 'body', identity: descriptor.durableIdentity }, saving: null, runtime: record.runtime, id: record.session.id })
    this.#recoveryDescriptors.remove(generation)
    this.#descriptorOwners.delete(generation)
    this.#push({ method: 'event', params: { runtime: record.runtime, event: { type: 'session/started', session: recovered },
      transcriptFence: { epoch: this.#transcriptEpoch, generation, revision: record.bodyRevision } } })
    return true
  }

  #holdProtectedRead(session: Session, base: import('./transcripts.js').DurableTranscriptBase): Session {
    const record = this.registry.upsert(session, this.registry.get(session.runtime, session.id)?.live ?? null)
    if (!this.#recoveredTranscriptBases.has(record.bodyGeneration)) {
      this.#forgottenTranscripts.delete(`${record.runtime}\u0000${String(record.session.id)}`)
      this.#recoveredTranscriptBases.set(record.bodyGeneration, { base, saving: null, runtime: record.runtime, id: record.session.id })
    }
    return this.#historyPendingView(record, session)
  }

  /** Persist a reconstituted body against its independently verified old base. */
  #saveRecoveredTranscript(record: SessionRecord): void {
    const generation = record.bodyGeneration, state = this.#recoveredTranscriptBases.get(generation)
    if (!state || state.saving || record.transcriptIncomplete || this.registry.get(record.runtime, record.session.id) !== record) return
    const snapshot = structuredClone(record.session), revision = record.bodyRevision, authorityEpoch = record.bodyAuthorityEpoch
    state.saving = (async () => {
      const current = () => this.registry.get(record.runtime, snapshot.id) === record && record.bodyAuthorityEpoch === authorityEpoch &&
        this.#recoveredTranscriptBases.get(generation) === state && isDeepStrictEqual(record.session, snapshot)
      const saved = this.#transcripts.hasProtectedChanges(record.runtime, snapshot.id)
        ? await this.#transcripts.retryProtectedBody(snapshot, state.base, current)
        : await this.#transcripts.persistEvolvedBody(snapshot, state.base, this.#turnInsight.forSession(record.runtime, snapshot.id), current)
      if (this.#recoveredTranscriptBases.get(generation) !== state) return
      state.saving = null
      if (!saved) return
      const base = this.#transcripts.verifiedBase(snapshot)
      if (!base || base.kind !== 'body') return
      state.base = base
      this.#durableTranscriptBases.set(record, base)
      this.#transcripts.bindBase(snapshot, generation, base)
      if (this.registry.get(record.runtime, record.session.id) !== record) return
      if (record.running.size === 0 && record.bodyRevision === revision && isDeepStrictEqual(record.session, snapshot)) {
        this.#recoveredTranscriptBases.delete(generation)
        this.#clearSettledHistoryPending(record)
      }
      else if (record.running.size === 0) this.#saveRecoveredTranscript(record)
    })()
    // A save that started while its conversation was being deleted kept the delete's cleanup from dropping its
    // entry. Once it settles, either way, with no record left to reopen and no protected change, drop it (#2288).
    const settled = () => {
      if (this.#recoveredTranscriptBases.get(generation) === state) this.#forgetRecoveredBody(record.runtime, snapshot.id, false, generation)
    }
    state.saving.then(settled, settled)
  }

  /**
   * The quit's one last save of every quiet recovered body. A body with a turn,
   * a dispatch, a drain or a transcript operation still in flight is left as it
   * is: it is not settled, and the quit reports it rather than guess.
   */
  /**
   * A conversation deleted for good leaves no body to save, so its recovered
   * entry goes once three things hold: the store confirmed its transcript gone
   * (a failed forget never says so), no record is left to reopen (Undo still
   * holds a removed one), and no save of it is in flight. Each of the three
   * can come last — the registry's delete, the store's forget, or a save
   * settling — so each asks again (#2288). `deleting` is the registry's own
   * delete hook, called before the record leaves it; `only` a settled save's
   * own generation, whose promise may have rejected.
   */
  #forgetRecoveredBody(runtime: RuntimeId, id: SessionId, deleting = false, only?: string): void {
    if (!this.#forgottenTranscripts.has(`${runtime}\u0000${String(id)}`) || this.#transcripts.hasProtectedChanges(runtime, id)) return
    if (!deleting && this.registry.forReopen(runtime, id)) return
    for (const [generation, entry] of this.#recoveredTranscriptBases) {
      if (entry.runtime !== runtime || entry.id !== id) continue
      if (generation === only || !entry.saving) this.#recoveredTranscriptBases.delete(generation)
    }
  }

  async #saveQuietRecoveredTranscripts(): Promise<unknown> {
    for (const record of this.registry.all()) {
      const key = recordKey(record)
      if (!this.#recoveredTranscriptBases.has(record.bodyGeneration) || record.running.size > 0 ||
          this.#transcriptOperations.has(key) || this.#dispatching.has(key) || this.#draining.has(key)) continue
      this.#saveRecoveredTranscript(record)
    }
    return this.#recoveredSavesSettled()
  }

  /**
   * Await every recovered save, including one a finished save starts. Returns the
   * first save that threw; a write the store refused resolves and leaves its body
   * recovered, which the quit then reports.
   */
  async #recoveredSavesSettled(): Promise<unknown> {
    const awaited = new Set<Promise<void>>()
    let failure: unknown
    for (;;) {
      // A rejected save keeps its promise on the entry, so each is awaited once.
      const fresh = [...this.#recoveredTranscriptBases.values()].flatMap(entry => entry.saving && !awaited.has(entry.saving) ? [entry.saving] : [])
      if (!fresh.length) return failure
      for (const saving of fresh) awaited.add(saving)
      await Promise.all(fresh.map(saving => saving.catch((error: unknown) => { failure ??= error })))
    }
  }

  /** Counts per map and the conversations left, so an unsaved quit can be followed up. */
  #unsavedTranscriptSummary(): string {
    const byGeneration = new Map<string, string>()
    for (const [generation, owner] of this.#descriptorOwners) {
      const record = owner.deref()
      if (record) byGeneration.set(generation, `${record.runtime}/${record.session.id}`)
    }
    for (const record of this.registry.all()) byGeneration.set(record.bodyGeneration, `${record.runtime}/${record.session.id}`)
    const conversations = new Set<string>()
    for (const entry of this.#recoveredTranscriptBases.values()) conversations.add(`${entry.runtime}/${entry.id}`)
    for (const generation of this.#pendingTranscriptOverlays.keys()) {
      conversations.add(byGeneration.get(generation) ?? `unknown conversation ${generation}`)
    }
    for (const conflict of this.#conflictingTranscripts.values()) conversations.add(`${conflict.runtime}/${conflict.id}`)
    const listed = [...conversations], shown = listed.slice(0, 20)
    const more = listed.length > shown.length ? `, and ${listed.length - shown.length} more` : ''
    return `(recovered ${this.#recoveredTranscriptBases.size}, overlays ${this.#pendingTranscriptOverlays.size}, ` +
      `conflicts ${this.#conflictingTranscripts.size}: ${shown.join(', ')}${more})`
  }

  #foldEvent(runtime: RuntimeId, event: AgentEvent, initialBase?: import('./transcripts.js').DurableTranscriptBase, source?: AgentRuntime, replayOnlyBody = false): void {
    if (event.type === 'approval/requested' && this.#unfinalizedFor(runtime, event.approval.sessionId)) {
      const live = this.registry.get(runtime, event.approval.sessionId)?.live
      if (live) {
        const pending = this.#unfinalizedApprovals.get(live) ?? new Set<string>()
        pending.add(String(event.approval.id))
        this.#unfinalizedApprovals.set(live, pending)
        this.registry.apply(runtime, event)
      } else this.#pendingReopenApprovals(runtime, event.approval.sessionId, source)?.set(String(event.approval.id), event.approval)
      return
    }
    if (event.type === 'approval/requested') {
      this.#abandonedApprovals.delete(`${runtime}\u0000${event.approval.sessionId}\u0000${event.approval.id}`)
    } else if (event.type === 'approval/resolved' && this.#abandonedApprovals.has(`${runtime}\u0000${event.sessionId}\u0000${event.approvalId}`)) {
      return
    }
    if (event.type === 'notice') {
      event = { ...event, id: event.id ?? `notice-${randomBytes(8).toString('hex')}`, at: event.at ?? Date.now() }
      const rawCounts = this.#state.state.preferences['runtimeNoticeCounts']
      const counts = rawCounts && typeof rawCounts === 'object' && !Array.isArray(rawCounts) ? rawCounts as Record<string, unknown> : {}
      const runtimeNotices = retainRuntimeNotice(this.#state.state.preferences['runtimeNotices'], runtime, event, counts)
      const noticeId = event.id
      const key = runtimeNoticeKey(runtime, event)
      const retained = classifyNotice(event) === 'inbox' ? runtimeNotices.find(entry => entry.runtime === runtime && entry.event.id === noticeId && runtimeNoticeKey(runtime, entry.event) === key) : undefined
      if (retained) {
        event = retained.event
        const write = this.#state.setPreferences({ runtimeNotices, runtimeNoticeCounts: { ...counts, [runtimeNoticeKey(runtime, retained.event)]: retained.event.count } }).catch(error => this.#logger.warn('Runtime information could not be kept', { error }))
        this.#runtimeNoticeWrites.add(write)
        void write.then(() => this.#runtimeNoticeWrites.delete(write))
      }
    }
    /* A stopped question closed with its agent so its answer can be heard in
       a turn of its own: whatever the agent reports, it was answered, not
       refused — so no window shows it cancelled, and no denial holds the
       Seat's messages to its teammates in the turn that carries the answer. */
    if (event.type === 'approval/resolved') {
      const key = approvalKey(runtime, event.sessionId, event.approvalId)
      const answered = this.#settlingAnswers.get(key)
      if (answered) {
        this.#settlingAnswers.delete(key)
        event = { ...event, resolution: { outcome: 'decided', decision: answered } }
      }
    }
    // A runtime that keeps no name of its own — ACP's whole family — has the
    // user's name for a conversation in `SessionNames`, never in the runtime
    // itself; `#named` applies that same rule to a listed row. A live title
    // the agent announces after that must not undo the person's choice, so
    // it never reaches the registry or a window at all: dropped here, before
    // `registry.apply` would otherwise write it over the name that was kept.
    if (
      event.type === 'session/title' &&
      !this.#runtimes.get(runtime)?.info.capabilities.nameHistory &&
      this.#names.nameOf(runtime, event.sessionId) !== null
    ) {
      return
    }
    if (event.type === 'session/title') this.#sessionIndex.setTitle(runtime, event.sessionId, event.title)
    this.#noteDelegation(runtime, event)
    if (event.type === 'turn/started') {
      const owner = this.registry.get(runtime, event.sessionId)
      if (owner) {
        const turns = this.#seenTurnIds.has(owner) ? this.#seenTurnIds.get(owner)! : new Set<string>()
        if (turns) { turns.add(String(event.turn.id)); this.#seenTurnIds.set(owner, turns.size > 2000 ? null : turns) }
      }
      const personKey = this.#turnKey(String(runtime), String(event.sessionId), String(event.turn.id))
      const person = this.#retiredPersonTurns.get(personKey)
      if (person?.waitingForStart) person.waitingForStart = false
      else this.#retiredPersonTurns.delete(personKey)
      const key = String(sessionKey(runtime, event.sessionId))
      const pending = this.#pendingCauses.get(key)
      if (pending) {
        this.#noteTurnCause(this.#turnKey(String(runtime), String(event.sessionId), String(event.turn.id)), pending)
        this.#pendingCauses.delete(key)
      }
    }
    if (event.type === 'turn/completed') this.#retiredPersonTurns.delete(this.#turnKey(String(runtime), String(event.sessionId), String(event.turn.id)))
    if (event.type === 'session/closed' || event.type === 'session/detached') {
      const live = this.registry.get(runtime, event.sessionId)?.live
      if (live) this.#unfinalizedApprovals.delete(live)
      this.#clearPersonTurnMarkers(String(runtime), String(event.sessionId))
    }
    // The host's permission policy runs before the backend's own
    // question reaches a human. A matched approval never renders: it is
    // answered here, audited here, and reported as a notice.
    if (event.type === 'approval/requested') {
      if (this.#declineConsultApproval(runtime, event.approval)) return
      if (this.#answerFlowBoardTool(runtime, event.approval)) return
      const approval = event.approval
      if (approval.type === 'command' && approval.kind !== 'stdin' || approval.type === 'permission' && !String(approval.id).startsWith('held-')) {
        const write = parseGitCommand(approval.type === 'command' ? approval.command : approval.summary)
        const record = this.registry.get(runtime, approval.sessionId)
        const root = record?.shellCheckout?.project ?? record?.session.cwd
        if (write?.kind === 'unmappable' && root && this.gitSteering.steerFor(root) !== 'off') {
          event = { ...event, approval: { ...approval, reason: [approval.reason, redactGitCommand(write.reason)].filter(Boolean).join('\n') } }
        }
      }
      const verdict = this.#applyPolicy(runtime, event.approval)
      if (verdict) return
      // A question, not a yes/no: from a Seat nobody watches, it gets a deadline.
      if ((event.approval.type === 'userInput' || event.approval.type === 'elicitation') &&
        this.#flows.unattended(String(runtime), String(event.approval.sessionId))) {
        this.#questions.asked(questionKey(String(runtime), String(event.approval.sessionId)), String(event.approval.id))
      }
    }
    if (event.type === 'approval/resolved') {
      const live = this.registry.get(runtime, event.sessionId)?.live
      if (live) this.#unfinalizedApprovals.get(live)?.delete(String(event.approvalId))
      this.#questions.answered(questionKey(String(runtime), String(event.sessionId)), String(event.approvalId))
    }
    // A denial, noticed while the original approval is still in the
    // registry (`registry.apply` below deletes it). The team plane holds
    // the denied conversation's outbound messages for the rest of the turn
    // — an agent refused an action must not quietly ask a teammate.
    if (event.type === 'approval/resolved' && event.resolution.outcome === 'decided') {
      const decision = event.resolution.decision
      const approval = this.registry
        .get(runtime, event.sessionId)
        ?.approvals.get(String(event.approvalId))
      const denied =
        decision.type === 'cancel' ||
        (decision.type === 'option' &&
          approval !== undefined &&
          approval.type !== 'userInput' &&
          approval.type !== 'elicitation' &&
          approval.options.find((option) => option.id === decision.optionId)?.intent === 'deny')
      if (denied) this.#team.noteDenial(runtime, String(event.sessionId))
    }
    // One audit log, whichever agent. Recorded before fan-out so the
    // log holds what happened even if no window was open to see it.
    this.#audit.record(runtime, event, (sessionId) =>
      this.registry.get(runtime, makeSessionId(sessionId))?.session.cwd,
    )
    // What the host itself put in the turn, before the runtime's own account
    // of it replaces the list: a runtime that streamed less than it stored
    // hands back a longer list that has never heard of a publication, and
    // `reduceSession` rightly prefers the longer one. Put back where they
    // stood — and sent onward in the event the windows get, whose own
    // `reduceSession` would otherwise make the same replacement and lose
    // the row the host had just kept.
    const published =
      event.type === 'turn/completed'
        ? publicationsIn(
            this.registry.get(runtime, event.sessionId)?.session.turns.find((turn) => turn.id === event.turn.id)
              ?.items ?? [],
          )
        : []
    // The Team wait captures a running turn; settle it before detach clears
    // that turn from the registry's live status.
    if (event.type === 'session/closed' || event.type === 'session/detached') this.#settleHeld(runtime, event.sessionId)
    if (event.type === 'session/detached') {
      this.#team.onSessionDetached(runtime, String(event.sessionId), 'The conversation process stopped before the message was read.')
    }
    const eventSession = event.type === 'session/started' ? event.session.id : event.type === 'approval/requested' ? event.approval.sessionId :
      'sessionId' in event ? event.sessionId : undefined
    const priorRecord = eventSession ? this.registry.get(runtime, eventSession) : undefined
    // Read before the fold clears it: only a turn this host saw running moves the conversation's activity time.
    const ranHere = event.type === 'turn/completed' && priorRecord?.running.has(event.turn.id) === true
    // An idle status that differs from the idle before it only in
    // `subagentsRunning`, with no turn started since the last idle the host
    // handled as a turn ending, says a sub-agent started or stopped while the
    // conversation rested. It is not a turn ending: nothing below treats it as
    // one, or a child finishing would drain the queue, tell the Team its turn
    // ended and hand a flow seat its order again — a turn nobody asked for.
    // A turn seen only as `turn/started` and `turn/completed`, with no
    // `active` status between, leaves the idle before it standing; the turn
    // starting is what makes the idle after it that turn's. The mark is set
    // at the start, not the completion, because Codex can say idle before
    // `turn/completed` (a review turn, an interrupt): that idle ends the turn,
    // and a completion after it must not mark the next flag-only idle.
    const priorStatus = priorRecord?.session.status
    const turnKey = eventSession === undefined ? null : `${runtime}\u0000${String(eventSession)}`
    if (turnKey !== null && event.type === 'turn/started') this.#turnSinceIdle.add(turnKey)
    if (turnKey !== null && (event.type === 'session/closed' || event.type === 'session/detached')) this.#turnSinceIdle.delete(turnKey)
    const subagentsOnly = event.type === 'session/status' && event.status.type === 'idle' && priorStatus?.type === 'idle' &&
      (priorStatus.subagentsRunning === true) !== (event.status.subagentsRunning === true) &&
      (turnKey === null || !this.#turnSinceIdle.has(turnKey))
    if (turnKey !== null && event.type === 'session/status' && event.status.type === 'idle' && !subagentsOnly) this.#turnSinceIdle.delete(turnKey)
    const temporarilyWatched: TurnId[] = []
    if (priorRecord && event.type === 'session/started') {
      const pending = this.#transcripts.pendingTurnIds(runtime, priorRecord.session.id, priorRecord.bodyGeneration, priorRecord.bodyAuthorityEpoch)
      for (const turn of priorRecord.session.turns) if (pending.has(String(turn.id)) && !priorRecord.watched.has(turn.id)) {
        priorRecord.watched.add(turn.id)
        temporarilyWatched.push(turn.id)
      }
    }
    const overlay = priorRecord && this.#pendingTranscriptOverlays.get(priorRecord.bodyGeneration)
    if (overlay && priorRecord) overlay.applyHostEvent(event, [...priorRecord.watched], [...priorRecord.running], priorRecord.seatedAs)
    const foldKey = eventSession ? String(sessionKey(runtime, eventSession)) : null
    if (foldKey) this.#runtimeFolds.set(foldKey, (this.#runtimeFolds.get(foldKey) ?? 0) + 1)
    let record: SessionRecord | undefined
    const restKey = event.type === 'session/closed' ? String(sessionKey(runtime, event.sessionId)) : null
    const waitingRest = restKey ? this.#admissionRests.get(restKey) : undefined
    const expectedClose = !!(waitingRest && waitingRest.authority.current() && this.#restingSessions.get(restKey!) === waitingRest.promise && localSessionCloseOrigin(event) === waitingRest.handle)
    try { record = this.registry.apply(runtime, event, expectedClose) } finally {
      for (const id of temporarilyWatched) priorRecord?.watched.delete(id)
      if (foldKey) {
        const remaining = this.#runtimeFolds.get(foldKey)! - 1
        if (remaining) this.#runtimeFolds.set(foldKey, remaining)
        else this.#runtimeFolds.delete(foldKey)
      }
    }
    if (initialBase && source && this.ownsRuntime(source) && !priorRecord && record && event.type === 'session/started' &&
        record === this.registry.get(runtime, event.session.id) && this.#transcripts.mayObserveInitialBase(record.session) &&
        this.#transcripts.matchesBase(record.session, initialBase)) {
      this.#durableTranscriptBases.set(record, initialBase)
      this.#transcripts.bindBase(record.session, record.bodyGeneration, initialBase)
    }
    if (record?.transcriptIncomplete && record.session.itemsLoaded &&
        !this.#conflictingTranscripts.has(`${record.bodyGeneration}\u0000${record.bodyAuthorityEpoch}`)) record.session = { ...record.session, turns: [], itemsLoaded: false }
    if (event.type === 'item/completed' || event.type === 'turn/completed') {
      const items = event.type === 'item/completed' ? [event.item] : event.turn.items
      const turn = event.type === 'item/completed' ? event.turnId : event.turn.id
      for (const item of items) if (item.type === 'command' && item.exitCode === 0) {
        void this.#gitSteerScope(String(runtime), String(event.sessionId)).then(scope => {
          if (scope) return this.gitSteering.completed({ ...scope, turn: String(turn) }, item.command, 0, item.cwd)
        }).catch(error => this.#logger.warn('Outside git write could not be observed', { error: String(error) }))
      }
    }

    if (record && event.type === 'session/detached') this.#pushQueue(record)
    if (record && (event.type === 'turn/started' || event.type === 'turn/completed' || event.type === 'approval/requested' ||
      (event.type === 'session/tasks' && event.tasks.some((task) => task.state === 'running')))) {
      this.#seatQuietSince.delete(recordKey(record))
      this.#conversationQuietSince.delete(recordKey(record))
    }
    // A trigger Goal's Seat started or ended a turn: its meter reads usage with it.
    if ((event.type === 'turn/started' || event.type === 'turn/completed') && record) {
      const seated = this.#evidence.seats.all().find((candidate) => candidate.session.runtime === runtime &&
        candidate.session.sessionId === record.session.id && !candidate.closed && !candidate.restored)
      if (seated?.board) {
        this.#intake.turn(seated, event.type === 'turn/started' ? 'started' : 'ended')
        this.#leadBudgets.turn(seated, event.type === 'turn/started' ? 'started' : 'ended')
      }
    }
    if (event.type === 'turn/started' && record) {
      // The opened row already owns its Team facts. Promotion publishes it immediately;
      // ordinary metadata follows the settle window without another dispatch lookup.
      this.#sessionIndex.promote(runtime, record.session.id)
      this.#rememberPicks(record)
      this.#sendingNow.delete(recordKey(record))
      const seat = this.#evidence.seats.all().find((candidate) => candidate.session.runtime === runtime && candidate.session.sessionId === record.session.id && !candidate.closed && !candidate.restored)
      this.#turnInsight.start({ runtime, session: record.session.id, turn: String(event.turn.id), at: Date.now(), seat: seat?.id ?? null, before: record.session.usage ?? null })
    }
    let outgoing: AgentEvent = event
    /* Which Agent a conversation was seated as is the host's to say. A runtime
       re-announcing its settings, or its whole session, knows nothing of it —
       or echoes back what a renderer patched in — and a window folding that
       event would lose the record the host kept, or take one it never made.
       The same goes for which of its extra folders the host gave it, which
       only the host judges, and for the grant the host holds the conversation
       to, which an agent cannot set or drop and a window cannot patch in. So it
       goes out as the host holds it (`seatedSettings`, `judgedSettings`,
       `grantedSettings`, and `grantedSession` for a whole conversation). */
    if (event.type === 'session/settings') {
      const settings = grantedSettings(
        judgedSettings(seatedSettings(event.settings, record?.seatedAs ?? null), record?.rootsJudged ?? null),
        this.#grantViewOf(String(runtime), String(event.sessionId)),
      )
      if (settings !== event.settings) outgoing = { ...event, settings }
    }
    if (event.type === 'session/started') {
      // Registration carries the host fold, including notices heard before a
      // window connected. The adapter's summary has never seen those rows.
      // The grant on its settings is the host's to say here as well: the fold above is the registry's, which keeps
      // what the agent echoed, and an agent that announces a conversation could name any grant for it.
      const session = grantedSession(record?.session ?? seatedSession(event.session, null), (at) => this.#grantViewOf(String(at.runtime), String(at.sessionId)))
      if (session !== event.session) outgoing = { ...event, session }
    }
    if (record && event.type === 'turn/completed' && published.length > 0) {
      const kept = record.session.turns.find((turn) => turn.id === event.turn.id)
      const items = withPublications(kept?.items ?? [], published)
      record.session = {
        ...record.session,
        turns: record.session.turns.map((turn) => (turn.id === event.turn.id ? { ...turn, items } : turn)),
      }
      outgoing = { ...event, turn: { ...event.turn, items } }
    }
    // The runtime's own list, held so a reloading client gets it back. Kept
    // here and not folded into the session: the runtime owns it, and a second
    // registry would only give the two a way to disagree.
    if (record && event.type === 'session/tasks') record.tasks = event.tasks
    // What the host just folded in is what a read tomorrow will be missing.
    if (record && event.type !== 'approval/requested' && event.type !== 'approval/resolved') {
      if (event.type === 'turn/completed') this.#turnInsight.complete(runtime, record.session.id, String(event.turn.id), Date.now(), record.session.usage ?? null)
      if (!replayOnlyBody && !record.transcriptIncomplete && !this.#recoveredTranscriptBases.has(record.bodyGeneration)) this.#transcripts.record(record.session, { now: event.type === 'turn/completed', insight: this.#turnInsight.forSession(runtime, record.session.id), generation: record.bodyGeneration, revision: record.bodyRevision, authorityEpoch: record.bodyAuthorityEpoch,
        ...(!source && event.type === 'notice' && classifyNotice(event) === 'conversation' ? { hostNotice: event } : {}) })
      this.#recordSessionIndex(record.session, event.type === 'turn/completed' || event.type === 'session/started' || event.type === 'session/title')
      // last_completed_turn makes replayed completion observations inert.
      if (event.type === 'turn/completed') this.#sessionIndex.completed(runtime, record.session.id, Date.now(), String(event.turn.id))
      if (ranHere) this.#sessionIndex.ranUntil(runtime, record.session.id, Date.now())
    }
    // The numbers moved because a turn just spent some: re-read that agent
    // only, and only when someone could be looking. Cheaper and fresher than
    // any interval.
    if (event.type === 'turn/completed') {
      this.#loadouts.turnCompleted(runtime, event.sessionId)
      this.#usageService.invalidate(runtime)
      // A write list that was told to an agent that takes its folders with its next turn is read back once that turn has ended, when
      // the agent said outright that it waits (`GrantHold.queued`): what it says of why is not read for that.
      if (!this.#disposed && this.#heldOn(String(runtime), String(event.sessionId))?.hold.queued) {
        void this.#reholdAfterChange(runtime, event.sessionId).catch((error: unknown) =>
          this.#logger.warn('the limits of a conversation could not be held again after its turn ended', { runtime: String(runtime), session: String(event.sessionId), error: describeError(error) }))
      }
    }
    const bodyEvent = event.type === 'session/started' || event.type.startsWith('turn/') || event.type.startsWith('item/') || event.type === 'notice' || event.type === 'error'
    if (record?.transcriptIncomplete && bodyEvent) this.#invalidateTranscriptCache(record)
    else this.#push({ method: 'event', params: { runtime, event: outgoing, ...(record ? { transcriptFence: { epoch: this.#transcriptEpoch, generation: record.bodyGeneration, revision: record.bodyRevision } } : {}) } })
    if (record && !record.transcriptIncomplete && event.type !== 'item/delta') this.#saveRecoveredTranscript(record)
    // A sign-in that landed on an identity another account already holds did
    // not add an account. Checked after the event has gone out, so the screen
    // that started the flow sees it succeed — which it did — before the row it
    // made is taken away with a sentence saying why.
    if (event.type === 'account/loginCompleted' && event.success) {
      void this.#foldDuplicateAccount(runtime).catch((error: unknown) => {
        this.#logger.warn('a duplicate account could not be folded', { runtime, error: String(error) })
      })
    }
    // The turn the queue was waiting for has ended. A clean finish
    // sends the next message; anything else holds the queue and says why,
    // because delivering into a rate limit, a crash, or a turn the user just
    // stopped spends a turn on a guess about what they meant.
    // A stop the person made to send a waiting message is not a reason to hold
    // the queue: that message goes, at the head, as they asked.
    const madeRoomFor = event.type === 'turn/completed' && record ? this.#sendAfterStop.get(recordKey(record)) : undefined
    if (madeRoomFor !== undefined && record) this.#sendAfterStop.delete(recordKey(record))
    if (event.type === 'turn/completed' && record && record.queue.messages.length > 0) {
      const room = madeRoomFor !== undefined && record.queue.messages.some((message) => message.id === madeRoomFor && message.state === 'queued')
      if (event.turn.status === 'completed' || room) {
        if (room) {
          this.registry.moveQueued(record, madeRoomFor, 0)
          this.registry.resumeQueue(record)
          this.#pushQueue(record)
        }
        void this.#drain(record)
      } else {
        this.registry.pauseQueue(record, pauseReason(event.turn))
        this.#pushQueue(record)
      }
    }
    // Cancellation cleanup may still have seen the completed turn's active
    // status. Its trailing idle notification resumes the surviving queue, but
    // cannot deliver into a newer running turn or a send awaiting acceptance.
    if (event.type === 'session/status' && event.status.type === 'idle' && !subagentsOnly && record && !this.#queueBusy(record)) {
      void this.#drain(record)
    }
    // Messages other agents left for this conversation go after the user's
    // own queue — the team module re-checks busyness and the queue itself,
    // so the host only has to say "this conversation may have settled". Both
    // signals matter: at `turn/completed` the status is often still
    // `active` (the status event trails the turn), so the idle transition
    // is the nudge that actually lands most deliveries.
    if (
      event.type === 'turn/completed' ||
      (event.type === 'session/status' && event.status.type === 'idle' && !subagentsOnly)
    ) {
      // The turn's own last word goes with the signal: if this turn was
      // started by a teammate's message, the room shows that answer. It is
      // never sent back — see `'shown'` in the protocol.
      const answer =
        event.type === 'turn/completed'
          ? event.turn.items
              .filter((item) => item.type === 'assistantMessage')
              .map((item) => (item as { text?: string }).text ?? '')
              .filter((text) => text.trim() !== '')
              .pop()
          : undefined
      // And how it ended, when it ended badly. A room that was owed an answer
      // is told; without this the member simply goes quiet, which reads
      // exactly like one still thinking.
      const failure = event.type === 'turn/completed' ? failureOf(event.turn) : null
      void this.#team.onTurnEnded(
        runtime,
        String(event.sessionId),
        event.type === 'turn/completed'
          ? { turn: String(event.turn.id), ...(answer ? { answer } : {}), ...(failure ? { failure } : {}) }
          : undefined,
      )
      /* A seat of a running flow has exactly one turn, and it is meant to
         outlive the run. When one ends anyway — the model decided it was
         finished, a usage window ran out, a harness refused the next call —
         the flow stalls silently: cards stay open, nobody is waiting on them,
         and the only sign is a room that stopped moving. So the seat is
         handed its order again. Unfinished turns and self-block hand-backs
         have separate hourly allowances, so neither can re-arm forever. */
      // While a carry-on incident holds the conversation it is the one recovery: a re-arm would retry the same
      // exhausted account behind its back. A turn that may have ended on a limit waits for carry-on to say whether
      // it took it — the incident opens only after a meter read, and the idle signal that trails the turn must not
      // re-arm in that gap (§9.3).
      const waiting = this.#carryOnDeciding.has(carryOnKey(String(runtime), String(event.sessionId)))
      if (!waiting && !(event.type === 'turn/completed' && carryOnMayTake(event.turn)) && !this.#carryOn.live(String(runtime), String(event.sessionId))) {
        this.#recoverSeat(runtime, String(event.sessionId))
      }
    }
    // A turn that ended on a usage limit opens a carry-on incident; one that continued a move settles it.
    if (event.type === 'turn/completed' && !this.#disposed) {
      const at = { runtime: String(runtime), sessionId: String(event.sessionId) }
      const mayTake = carryOnMayTake(event.turn)
      const deciding = carryOnKey(at.runtime, at.sessionId)
      if (mayTake) this.#carryOnDeciding.add(deciding)
      void this.#carryOn.ended(at.runtime, at.sessionId, { id: String(event.turn.id), status: event.turn.status, error: event.turn.error ?? null })
        .catch((error: unknown) => { this.#logger.warn('a carry-on incident could not be handled', { error: error instanceof Error ? error.message : String(error) }); return false })
        .then((took) => {
          if (!mayTake) return
          this.#carryOnDeciding.delete(deciding)
          // Not a limit carry-on takes: the seat's own recovery runs, as it would have at the turn's end.
          if (!took && !this.#disposed && !this.#carryOn.live(at.runtime, at.sessionId)) this.#recoverSeat(runtime, at.sessionId)
        })
    }
    // A conversation that can take a transcript marker again gets the ones carry-on had to keep for it.
    if ((event.type === 'turn/started' || event.type === 'turn/completed' || event.type === 'session/started') && !this.#disposed) {
      void this.#carryOn.reachable(String(runtime), String(event.type === 'session/started' ? event.session.id : event.sessionId)).catch(() => {})
    }
    if (event.type === 'session/closed') {
      this.#team.onSessionClosed(runtime, String(event.sessionId))
    }
  }

  /**
   * The conversations the team plane can reach, described for it.
   *
   * Live ones, and the ones whose agent restarted underneath them: a member
   * detached by a catalogue refresh is still a member, still idle, and takes
   * the room's next post through `#liveFor` exactly as it takes the user's.
   * Reading only `live` here emptied every room the first time the window
   * came back into focus after launch. A conversation the user closed has no
   * handle either and is not detached, so it stays out.
   */
  #teamPeers(): TeamPeer[] {
    const out: TeamPeer[] = []
    for (const record of this.registry.all()) {
      if ((!record.live && !record.detached) || record.session.archived) continue
      const runtime = this.#runtimes.get(record.runtime)
      if (!runtime) continue
      out.push({
        runtime: record.runtime,
        sessionId: String(record.session.id),
        // The name the user gave it wins over the one the agent chose: for an
        // agent that cannot be told a name, ours is the only one there is.
        title: this.#names.nameOf(record.runtime, record.session.id) ?? record.session.title ?? null,
        cwd: record.session.cwd,
        agent: runtime.info.presentation.name,
        busy: isBusy(record.session),
        canSteer: runtime.info.capabilities.steer,
        queuedByUser: record.queue.messages.length,
        /* The room names a new member after what it runs, so three
           conversations on one agent and one account are told apart by the one
           thing that actually differs between them. */
        model: sessionModel(record.session),
        /* A conversation seated as an Agent is called that in a room. */
        ...(record.seatedAs ? { seatedAs: record.seatedAs.name } : {}),
        ceiling: this.#ceilingOf(String(record.runtime), String(record.session.id)),
        /* Everything the host holds a record for is open, by construction —
           that is what having a record means. The rooms mint the other kind
           themselves, for their members that nobody has opened this run. */
        here: true,
      })
    }
    return out
  }

  /**
   * The project a folder belongs to: the repository it is a checkout of, or —
   * for a folder in no repository at all — the open workspace that contains
   * it. Cached per folder; the cache clears when the workspace set changes,
   * because that is the only input to the second half that can change the
   * answer.
   *
   * The repository half is `repositoryOf`'s answer, and it has to be the same
   * string, not merely the same folder. A room is keyed by what this returns;
   * the session tree groups conversations by what `repositoryOf` returns. Two
   * spellings of one folder is not a near miss — it draws the project twice,
   * the room under one path and its own conversations under the other, and
   * `joinRoom` compares the two strings and refuses.
   *
   * So this asks that function rather than doing arithmetic of its own on
   * `--git-common-dir`, which parted company with it in two measurable ways.
   * A submodule's common dir is `<super>/.git/modules/<path>` and a
   * `--separate-git-dir` checkout's is wherever it was put; neither ends in
   * `/.git`, so both fell through the suffix test and were resolved as if
   * they were in no repository at all — landing on the open workspace, which
   * for a submodule is usually the superproject. And where the test did pass,
   * an open workspace *containing* the repository was still allowed to stand
   * in for it, keying a room by a parent folder none of its conversations
   * resolve to. Canonicalisation comes along for free: `repositoryOf` puts
   * every answer through `canonical()`, including the `worktree list`
   * fallback git does not canonicalise itself.
   */
  async #boardRootOf(cwd: string): Promise<string | null> {
    const cached = this.#boardRoots.get(cwd)
    if (cached !== undefined) return cached
    /*
     * Git first, and the open workspaces second — and the workspaces only
     * where git had nothing to say at all.
     *
     * This used to take `containing(cwd)` and only ask git when nothing
     * matched — which is right for a subfolder and wrong for the one case the
     * git call exists to serve. A linked worktree that the person has *opened*
     * is itself in `roots`, so it contained its own conversations and resolved
     * to itself: the room created under the main checkout could not be joined
     * by anything working in the worktree, because every peer came back with a
     * root the room did not have. The failure needed both halves — a real
     * worktree and it being open — so a resolver stubbed in a unit test could
     * never show it.
     *
     * `repositoryOf` folds every checkout of a repository onto the main one,
     * so it is the project. Asking first costs a `rev-parse` per distinct
     * folder, cached below, and makes the answer independent of which folders
     * somebody happens to have open.
     */
    /* Through `#repoOf`, not `repositoryOf` directly: it caches the promise
       per folder, so the session list's probe and this one are the same
       `rev-parse` rather than two. One question, one cache — which is the
       whole point here. `#boardRoots` still caches on top, because the
       workspace half below does depend on what is open and the git half does
       not, so clearing it re-runs only the part that can have changed. */
    const project = (await this.#repoOf(cwd))?.root ?? null
    if (project !== null) {
      this.#boardRoots.set(cwd, project)
      return project
    }
    /* No repository, so the open workspaces answer. Compare their canonical
       locations with the canonical Seat cwd, but return the person's saved
       spelling: rooms and the tree still use that spelling as their key.

       Longest match, not first match. `roots` is in most-recently-opened
       order, so `find` made membership depend on which workspace the person
       happened to open last: with `/repo` and `/repo/nested` both open, a
       conversation inside the nested checkout landed on whichever came
       first — putting its claims and its messages on an unrelated board.
       Trailing slashes are trimmed so `/repo` and `/repo/` are one root. */
    const roots = [
      ...new Set(this.#state.state.workspaces.map((entry) => entry.path.replace(/\/+$/, ''))),
    ]
    const target = canonicalPath(cwd).replace(/\/+$/, '')
    let found: string | null = null
    let longest = -1
    for (const root of roots) {
      const realRoot = canonicalPath(root).replace(/\/+$/, '')
      // Both paths are already canonical and trimmed; containment uses the same exact spelling.
      if (!Object.is(target, realRoot) && !target.startsWith(`${realRoot}/`)) continue
      if (realRoot.length > longest) {
        found = root
        longest = realRoot.length
      }
    }
    this.#boardRoots.set(cwd, found)
    return found
  }

  /**
   * What this conversation's limits say of an approval. The limits are read as the desk tools' gate reads them (`#gateGrantOf`): for a
   * helper, met with the conversation it works for; for a caller the desk has no place for, `pending` where a live conversation holds
   * a limit that may have started it (`#unplaced`), which is the person's, never a rule's, and what its row and place say where none does.
   */
  #judgedByLimits(runtime: RuntimeId, approval: Approval): ApprovalVerdict {
    return judgeApproval(approval, this.#gateGrantOf(String(runtime), String(approval.sessionId)), this.registry.get(runtime, approval.sessionId)?.session.cwd ?? null)
  }

  /**
   * Whether a goal's saved "yes" may not answer this request. The saved rule is a person's rule, made for the Seats of one goal, and it
   * is no more a way round a conversation's limits than any other rule is: what the limits leave to the person (`judgeApproval`: it
   * narrows the conversation, or it cannot be placed under one) is theirs to answer. A Seat held only to what it was opened with has no
   * such limit, and the saved rule answers it as it did before limits could be stored.
   */
  #savedRuleBarred(runtime: RuntimeId, approval: Approval): boolean {
    return this.#judgedByLimits(runtime, approval).kind !== 'rules'
  }

  /**
   * A consult conversation asked for something: it is declined at once and
   * never shown. A consult is read-only and nobody is watching it; anything
   * it wants beyond reading is refused, a question is cancelled.
   */
  #declineConsultApproval(runtime: RuntimeId, approval: Approval): boolean {
    if (!this.#consulting.has(sessionKey(runtime, approval.sessionId))) return false
    this.#declineAtOnce(runtime, approval, 'a consult’s approval could not be declined')
    return true
  }

  /**
   * Tells an agent no to a request nobody is to be asked, at once: the deny that is for this once where the agent offers one, any
   * deny where it offers no other, and a cancel where it offers none. The answer goes out a moment after the event that raised the
   * request has been handled, and one that cannot be given is only said (`warning`): the request is counted as answered by the
   * caller either way.
   */
  #declineAtOnce(runtime: RuntimeId, approval: Approval, warning: string): void {
    const live = this.registry.get(runtime, approval.sessionId)?.live ?? this.#seating.get(sessionKey(runtime, approval.sessionId))?.live
    const options = 'options' in approval && Array.isArray(approval.options) ? approval.options : []
    const deny = options.find((option) => option.intent === 'deny' && option.once !== false) ?? options.find((option) => option.intent === 'deny')
    const decision: ApprovalDecision = deny ? { type: 'option', optionId: deny.id } : { type: 'cancel' }
    void Promise.resolve()
      .then(() => live?.respondToApproval(approval.id, decision))
      .catch((error: unknown) => this.#logger.warn(warning, { runtime: String(runtime), error: describeError(error) }))
  }

  /**
   * A request that this conversation's limits do not allow is refused at once and never shown: the agent is told no, the refusal is said
   * in the conversation, and it is in the log as the decision of the limits, not of a rule. Like a rule that denies, it counts as a
   * denial for the relay guard: an agent refused here must not quietly ask a teammate to do it instead.
   */
  #declineForGrant(runtime: RuntimeId, approval: Approval, reason: string): boolean {
    this.#team.noteDenial(runtime, String(approval.sessionId))
    this.#declineAtOnce(runtime, approval, 'an approval outside a grant could not be declined')
    const cwd = this.registry.get(runtime, approval.sessionId)?.session.cwd
    this.#audit.append({
      at: Date.now(), runtime, sessionId: String(approval.sessionId), ...(cwd ? { cwd } : {}),
      kind: 'approval/autoDecided', approvalType: approval.type, decision: 'deny', rule: 'Access limits',
    })
    this.#push({ method: 'event', params: { runtime, event: { type: 'notice', sessionId: approval.sessionId, level: 'info', message: `Refused by this conversation's limits: ${reason}` } } })
    return true
  }

  /**
   * Applies the first matching policy rule; returns true when the approval
   * was consumed. Rules live in preferences as
   * `{ id, name, match: { type?, pattern? }, action: 'approve' | 'deny' }`
   * and match on the approval's type and its human-readable subject — the
   * command line, the change summary — the same text the dialog would show.
   */
  #applyPolicy(runtime: RuntimeId, approval: Approval): boolean {
    // Input typed into a running program is not the command that started
    // it. A rule written to allow `npm test` must not answer "y" to whatever
    // that test run is now asking, so stdin approvals always reach a person.
    if (approval.type === 'command' && approval.kind === 'stdin') return false
    const verdict = this.#judgedByLimits(runtime, approval)
    if (verdict.kind === 'decline') return this.#declineForGrant(runtime, approval, verdict.reason)
    const denyOnly = verdict.kind === 'person'
    if (approval.type === 'command' || approval.type === 'permission' && !String(approval.id).startsWith('held-')) {
      const command = approval.type === 'command' ? approval.command : approval.summary
      const record = this.registry.get(runtime, approval.sessionId)
      const write = this.gitSteering.parseCommand(command, approval.cwd ?? record?.session.cwd ?? process.cwd())
      const root = record?.shellCheckout?.project ?? record?.session.cwd
      const deny = approval.options.find(option => option.intent === 'deny' && option.once) ?? approval.options.find(option => option.intent === 'deny' && option.once !== false)
      if (write && write.kind !== 'unmappable' && root && deny && record?.live && this.gitSteering.steerFor(root) !== 'off') {
        const live = record.live
        let declined = false
        void Promise.resolve().then(async () => {
          const scope = await this.#gitSteerScope(String(runtime), String(approval.sessionId))
          const base = approval.cwd ?? record.session.cwd
          const cwd = base && this.gitSteering.commandCwd(command, base)
          if (!scope || !cwd || !await this.gitSteering.sameCheckout(scope.cwd, cwd)) throw new Error('Native git command is outside the conversation checkout.')
          if (!this.#canAnswer(runtime, approval.sessionId, live)) return
          await live.respondToApproval(approval.id, { type: 'option', optionId: deny.id })
          declined = true
          this.#say(String(runtime), String(approval.sessionId), `Steered ${redactGitCommand(command)} to HarnessDesk — ask the agent to use git_push`)
          if (scope && this.#canAnswer(runtime, approval.sessionId, live)) await this.gitSteering.steer(scope, command, write, false, undefined, cwd)
        }).catch(error => {
          this.#logger.warn('Git approval steering failed', { error: String(error) })
          if (declined) this.#say(String(runtime), String(approval.sessionId), 'Git steering could not finish; ask the agent to use git_push.')
          else if (this.#canAnswer(runtime, approval.sessionId, live)) {
            const event: AgentEvent = { type: 'approval/requested', approval }
            this.registry.apply(runtime, event)
            this.#audit.record(runtime, event, () => record.session.cwd)
            this.#push({ method: 'event', params: { runtime, event } })
          }
        })
        return true
      }
    }
    const raw = this.#state.state.preferences['permissionPolicy']
    const rules = Array.isArray(raw)
      ? raw.filter(
          (entry): entry is PolicyRule =>
            typeof entry === 'object' &&
            entry !== null &&
            typeof (entry as PolicyRule).id === 'string' &&
            typeof (entry as PolicyRule).name === 'string' &&
            typeof (entry as PolicyRule).match === 'object' &&
            (entry as PolicyRule).match !== null &&
            ((entry as PolicyRule).action === 'approve' || (entry as PolicyRule).action === 'deny'),
        )
      : []
    const subject =
      approval.type === 'command'
        ? approval.command
        : approval.type === 'fileChange'
          ? approval.changes.map((change) => change.path).join(' ')
          : approval.type === 'permission'
            ? approval.summary
            : ''
    for (const rule of rules) {
      if (rule.match.type && rule.match.type !== approval.type) continue
      if (rule.match.pattern) {
        let matched = false
        try {
          matched = new RegExp(rule.match.pattern).test(subject)
        } catch {
          continue // A broken pattern matches nothing rather than everything.
        }
        if (!matched) continue
      }
      // userInput and elicitation carry questions, not yes/no options — a
      // policy cannot answer a question, so those always reach the human.
      if (approval.type === 'userInput' || approval.type === 'elicitation') continue
      const wanted = rule.action === 'approve' ? 'approve' : 'deny'
      // A narrowed conversation's command, permission or change is the person's to allow: no rule allows it for them.
      if (denyOnly && wanted === 'approve') continue
      const option = approval.options.find((entry) => entry.intent === wanted)
      if (!option) continue // The backend offers no such answer; ask the human.
      const live = this.registry.get(runtime, approval.sessionId)?.live
      if (!live) return false
      // Armed here, not on `approval/resolved`. A policy denial answers the
      // agent directly and returns before `registry.apply` ever stores the
      // approval, so the lookup that recovers the deny option finds nothing
      // and the relay guard was never armed at all — an agent the *policy*
      // refused could turn straight round and ask a more permissive
      // teammate to do it. Safety rule 2 does not care who said no.
      if (wanted === 'deny') this.#team.noteDenial(runtime, String(approval.sessionId))
      // Both async rejections and synchronous throws from the runtime responder
      // are caught and safely degrade to surfacing human approval.
      void Promise.resolve()
        .then(() => this.#canAnswer(runtime, approval.sessionId, live) ? live.respondToApproval(approval.id, { type: 'option', optionId: option.id }) : undefined)
        .catch((error: unknown) => {
          if (!this.#canAnswer(runtime, approval.sessionId, live)) return
          this.#logger.warn('failed to auto-decide approval by policy, falling back to human approval', {
            runtime,
            approvalId: approval.id,
            error: error instanceof Error ? error.message : String(error),
          })
          const approvalEvent: AgentEvent = { type: 'approval/requested', approval }
          this.registry.apply(runtime, approvalEvent)
          this.#audit.record(runtime, approvalEvent, (sessionId) =>
            this.registry.get(runtime, makeSessionId(sessionId))?.session.cwd,
          )
          this.#push({
            method: 'event',
            params: {
              runtime,
              event: approvalEvent,
            },
          })
        })
      // The policy auto-decision is recorded synchronously so that client queries
      // immediately observe the decision rule matching the action. In the degraded
      // edge case where the agent session/transport rejects or throws, the catch
      // block logs a warning, falls back to surfacing approval/requested to the
      // client, and places the approval back in the registry.
      this.#audit.append({
        at: Date.now(),
        runtime,
        sessionId: String(approval.sessionId),
        ...(this.registry.get(runtime, approval.sessionId)?.session.cwd
          ? { cwd: this.registry.get(runtime, approval.sessionId)!.session.cwd }
          : {}),
        kind: 'approval/autoDecided',
        approvalType: approval.type,
        decision: rule.action,
        rule: rule.name,
      })
      this.#push({
        method: 'event',
        params: {
          runtime,
          event: {
            type: 'notice',
            sessionId: approval.sessionId,
            level: 'info',
            message: `${rule.action === 'approve' ? 'Approved' : 'Denied'} by your policy rule “${rule.name}”.`,
          },
        },
      })
      this.#logger.info('approval auto-decided by policy', {
        runtime,
        rule: rule.name,
        action: rule.action,
        type: approval.type,
      })
      return true
    }
    return false
  }

  /**
   * A flow cannot do its job if its own board tools stop for a person. The
   * tool server still checks attribution and the Seat's ceiling, so answer
   * only its explicitly named tools and only with the one-call approval.
   */
  #answerFlowBoardTool(runtime: RuntimeId, approval: Approval): boolean {
    if (approval.type !== 'permission' || approval.flowBoardTool?.server !== 'harnessdesk' || !FLOW_BOARD_TOOLS.has(approval.flowBoardTool.tool)) return false
    if (!this.#flows.governs(String(runtime), String(approval.sessionId))) return false
    const option = approval.options.find((entry) => entry.intent === 'approve')
    const record = this.registry.get(runtime, approval.sessionId)
    if (!option || !record?.live) return false
    const live = record.live

    void Promise.resolve()
      .then(async () => {
        if (!this.#canAnswer(runtime, approval.sessionId, live)) return
        await live.respondToApproval(approval.id, { type: 'option', optionId: option.id })
        this.#audit.append({
          at: Date.now(),
          runtime,
          sessionId: String(approval.sessionId),
          ...(record.session.cwd ? { cwd: record.session.cwd } : {}),
          kind: 'approval/autoDecided',
          approvalType: approval.type,
          decision: 'approve',
          rule: 'flow board tool',
        })
      })
      .catch((error: unknown) => {
        if (!this.#canAnswer(runtime, approval.sessionId, live)) return
        this.#logger.warn('failed to answer a flow board tool permission, falling back to human approval', {
          runtime,
          approvalId: approval.id,
          error: error instanceof Error ? error.message : String(error),
        })
        const approvalEvent: AgentEvent = { type: 'approval/requested', approval }
        this.registry.apply(runtime, approvalEvent)
        this.#audit.record(runtime, approvalEvent, (sessionId) =>
          this.registry.get(runtime, makeSessionId(sessionId))?.session.cwd,
        )
        this.#push({ method: 'event', params: { runtime, event: approvalEvent } })
      })
    return true
  }

  /** The runtime's own description, plus whatever the host has learned about it since. */
  /**
   * Makes one more account of an agent and brings it up.
   *
   * Started here rather than left to the caller: the runtime has to be running
   * before it can be signed into, and a slot that exists on disk but answers
   * nothing would look exactly like the bug this feature fixes.
   */
  async #addAccount(
    id: RuntimeId,
    gateway?: { readonly name: string; readonly endpoint: string; readonly apiKey: string },
    name?: string,
  ): Promise<{ runtime: RuntimeId; info: RuntimeInfo }> {
    const accounts = this.options.accounts
    const of = this.#runtime({ runtime: id })
    if (!accounts || !accounts.canAdd(of.info)) {
      throw new Error(`${of.info.presentation.name} cannot hold more than one account here.`)
    }
    // The key goes to the broker on the way past and is never held here: what
    // the slot records, and all anything else can ask for, is the reference.
    const spec = gateway
      ? {
          name: gateway.name,
          endpoint: gateway.endpoint,
          credentialRef: await this.#credentials.store(`${gateway.name} key`, gateway.apiKey, { kind: 'gateway' }),
        }
      : undefined
    let runtime: AgentRuntime | undefined
    let releaseGateway: (() => Promise<void>) | undefined
    try {
      const allocated = await accounts.add(of.info, spec, name)
      if (this.ownsRuntime(allocated)) throw new Error('The account factory returned an already registered runtime.')
      runtime = allocated
      if (this.hasRuntime(runtime.info.id)) throw new Error('The account factory returned an already registered runtime id.')
      // Before registration, so a turn cannot reach an unprepared gateway.
      await this.#prepareGateway(runtime, release => { releaseGateway = release })
      this.register(runtime)
      accounts.commitAdd?.(runtime)
    } catch (error) {
      if (runtime) {
        try {
          if (this.ownsRuntime(runtime)) await this.unregister(runtime.info.id)
        } catch (cleanupError) {
          this.#logger.warn('a failed account setup could not stop its runtime', { runtime: runtime.info.id, error: String(cleanupError) })
        }
        try {
          await releaseGateway?.()
        } catch (cleanupError) {
          this.#logger.warn('a failed account setup could not stop its gateway', { runtime: runtime.info.id, error: String(cleanupError) })
        }
        try { await accounts.rollbackAdd?.(runtime) } catch (cleanupError) {
          this.#logger.warn('a failed account allocation could not be removed', { runtime: runtime.info.id, error: String(cleanupError) })
        }
      }
      if (spec) {
        try { await this.#credentials.delete(spec.credentialRef) } catch (cleanupError) {
          this.#logger.warn('a failed account setup left its new key stored', { error: String(cleanupError) })
        }
      }
      throw error
    }
    const info = this.#infoOf(runtime)
    this.#push({ method: 'runtime/added', params: { info } })
    // Waited for, not left running behind the answer: the caller's very next
    // act is to sign this account in, and every part of that — which ways in
    // it offers, the login itself — is a question only a started agent can
    // answer. Codex refuses both while its app-server is coming up
    // ("Cannot call account/read: app-server is starting"), so answering
    // early made "Add another account" a button that produced a row and
    // nothing else: `runtime/account` failed, the interface saw an agent with
    // no way to sign in, and the sign-in it tried to start never began.
    //
    // Failing to start is still not a failed add — `#startOne` never rejects,
    // and gives up *waiting* after `START_TIMEOUT_MS` while the attempt runs
    // on. The row is already on screen either way, and its health says why it
    // is not ready. The gateway is already pointed, above.
    await this.#startOne(runtime, true)
    this.#logger.info('account added', { agent: id, runtime: runtime.info.id })
    return { runtime: runtime.info.id, info }
  }

  /**
   * Undoes an account that turned out to be one the user already had.
   *
   * The second sign-in works — the browser comes back, Codex writes the
   * credential, the row is live — and only then is it visible that both rows
   * are one person. Nothing downstream can cope with that: the two accounts
   * meter one quota, and their two app-servers hold one thread store, so the
   * conversation opened in one is refused in the other.
   *
   * The row that just signed in is the newest fact, so it is the one that
   * goes: the other is the account the user has already named, tinted, and
   * been running turns as. The exception is the agent's own account, which
   * cannot be removed at all — sign *that* back in as somebody a second
   * account already is and the duplicate is the second account, so it is the
   * one folded away instead.
   *
   * Nothing is signed out on the way — see `pruneDuplicates`. The credential
   * being dropped names the identity the surviving account is using, and
   * revoking it would sign the user out of the account they kept.
   */
  async #foldDuplicateAccount(id: RuntimeId): Promise<void> {
    const accounts = this.options.accounts
    const runtime = this.#runtimes.get(id)
    if (!accounts?.identityOf || !runtime) return
    // Two sign-ins completing together would otherwise both fold the same
    // account: the second finds it already unregistered, warns about a failure
    // that did not happen, and says the same sentence to the user twice.
    if (this.#folding.has(id)) return
    this.#folding.add(id)
    try {
      const identity = accounts.identityOf(runtime.info)
      if (identity === null) { await this.#foldSessionDuplicateAccount(runtime); return }
      const peers = this.#peerAccounts(runtime, identity)
      if (peers.length === 0) { await this.#foldSessionDuplicateAccount(runtime); return }
      const mine = accounts.slotOf(runtime.info)?.removable === true
      // Whichever row survives, the notice has to name it — so the agent's own
      // account is preferred over another slot, because that is the row the
      // user will still be looking at.
      const kept = mine
        ? (peers.find((peer) => accounts.slotOf(peer.info)?.removable !== true) ?? (peers[0] as AgentRuntime))
        : runtime
      const folded = (mine ? [runtime] : peers).filter(
        (peer) => peer !== kept && accounts.slotOf(peer.info)?.removable === true,
      )
      const dropped: RuntimeId[] = []
      for (const account of folded) {
        // Defence in depth, and deliberately not covered by a test: the
        // in-flight guard above stops a second fold of the same row, and
        // folding a row detaches it so it can report nothing further. What is
        // left is a removal arriving from somewhere else — Settings, say —
        // between this list being taken and this element being reached. Then
        // the row is already gone, which is work done rather than a failure,
        // and saying otherwise would put a phantom fold in the log.
        if (!this.#runtimes.has(account.info.id)) continue
        try {
          await this.unregister(account.info.id)
          await accounts.remove(account.info.id)
        } catch (error) {
          this.#logger.warn('a duplicate account could not be folded', {
            runtime: account.info.id,
            error: String(error),
          })
          continue
        }
        dropped.push(account.info.id)
        this.#logger.info('a duplicate account was folded into the one it copied', {
          runtime: account.info.id,
          into: kept.info.id,
        })
      }
      if (dropped.length === 0) return
      // One sentence per fold, not per row: two duplicates removed together
      // are one thing that happened, and saying it twice reads like two.
      const name = await this.#accountLabel(kept)
      const brand = kept.info.presentation.name
      this.#push({
        method: 'event',
        params: {
          runtime: kept.info.id,
          event: {
            type: 'notice',
            level: 'warning',
            // Where the choice actually is: the sign-in page used whichever
            // account the browser was already in, which is the whole reason
            // this happens at all. Saying "sign in as somebody else" without
            // saying where leaves the person to repeat it and get this same
            // sentence back.
            message: `You are already signed in to ${brand}${name === null ? '' : ` as ${name}`}, so the account just added was dropped. The sign-in page uses whichever account your browser is in — choose a different one there to add a second.`,
          },
        },
      })
    } finally {
      this.#folding.delete(id)
    }
  }

  /** Compare provider-issued person/workspace pairs only while both owners are ready. */
  async #foldSessionDuplicateAccount(runtime: AgentRuntime): Promise<void> {
    const accounts = this.options.accounts
    const mine = accounts?.slotOf(runtime.info)
    if (!accounts?.prepareRemove || !accounts.ownsSlot || !mine || mine.gateway || !runtime.accountIdentitySnapshot || !runtime.accountIdentityGeneration) return
    const agent = mine.agent
    const previous = this.#sessionFolding.get(agent)
    let release!: () => void
    const next = new Promise<void>(resolve => { release = resolve })
    this.#sessionFolding.set(agent, next)
    try {
      if (previous) await previous
      if (!this.ownsRuntime(runtime) || !accounts.slotOf(runtime.info)) return
      const identity = await runtime.accountIdentitySnapshot()
      if (!identity || !this.ownsRuntime(runtime) || runtime.accountIdentityGeneration() !== identity.generation) return
      const generation = identity.generation
      const peers = [...this.#runtimes.values()].filter(other => other !== runtime && accounts.slotOf(other.info)?.agent === agent)
      peers.sort((a, b) => {
        const aSlot = accounts.slotOf(a.info), bSlot = accounts.slotOf(b.info)
        const primary = Number(aSlot?.removable === true) - Number(bSlot?.removable === true)
        return primary || (accounts.identityOrder?.(a.info) ?? Number.MAX_SAFE_INTEGER) - (accounts.identityOrder?.(b.info) ?? Number.MAX_SAFE_INTEGER)
      })
      let keptForNotice: { runtime: AgentRuntime; owner: AgentRuntime; generation: number; home: string | null; removable: boolean } | null = null
      for (const peer of peers) {
        const peerSlot = accounts.slotOf(peer.info)
        if (!peerSlot || peerSlot.gateway || !peer.accountIdentitySnapshot || !peer.accountIdentityGeneration) continue
        const otherIdentity = await peer.accountIdentitySnapshot()
        const recheckedPeer = accounts.slotOf(peer.info)
        if (!recheckedPeer || !otherIdentity || peer.accountIdentityGeneration() !== otherIdentity.generation || otherIdentity.key !== identity.key) continue
        const peerGeneration = otherIdentity.generation
        const leftIdentity = accounts.identityOf?.(runtime.info) ?? null
        const rightIdentity = accounts.identityOf?.(peer.info) ?? null
        if (leftIdentity !== null && rightIdentity !== null && leftIdentity !== rightIdentity) continue
        const nowMine = accounts.slotOf(runtime.info), nowPeer = accounts.slotOf(peer.info)
        const mineOwner = this.#runtimeSources.get(String(runtime.info.id)), peerOwner = this.#runtimeSources.get(String(peer.info.id))
        if (!mineOwner || !peerOwner || !accounts.ownsSlot(mineOwner) || !accounts.ownsSlot(peerOwner) || !this.ownsRuntime(runtime) || !this.ownsRuntime(peer) ||
          runtime.accountIdentityGeneration() !== generation || peer.accountIdentityGeneration() !== peerGeneration ||
          !nowMine || !nowPeer || nowMine.agent !== agent || nowPeer.agent !== agent ||
          nowMine.home !== mine.home || nowPeer.home !== peerSlot.home || nowMine.removable !== mine.removable || nowPeer.removable !== peerSlot.removable || nowMine.gateway || nowPeer.gateway) break
        const mineOrder = accounts.identityOrder?.(runtime.info) ?? null
        const peerOrder = accounts.identityOrder?.(peer.info) ?? null
        if (mine.removable && peerSlot.removable && (mineOrder === null || peerOrder === null || mineOrder === peerOrder)) continue
        const keepMine = !mine.removable || (peerSlot.removable && mineOrder !== null && peerOrder !== null && mineOrder < peerOrder)
        const target = keepMine ? peer : runtime
        const keep = keepMine ? runtime : peer
        if (accounts.slotOf(target.info)?.removable !== true) continue
        const owner = this.#runtimeSources.get(String(target.info.id)) ?? target
        if (!this.ownsRuntime(owner)) break
        const finish = accounts.prepareRemove(owner)
        if (!finish) break
        let stopped = false
        try {
          await this.unregister(target.info.id, () => { stopped = true })
          finish(false, stopped)
        } catch (error) {
          if (this.ownsRuntime(target)) finish.rollback?.()
          else finish(false, false)
          throw error
        }
        if (!stopped || !this.ownsRuntime(keep)) break
        keptForNotice = { runtime: keep, owner: keep === runtime ? mineOwner : peerOwner,
          generation: keep === runtime ? generation : peerGeneration,
          home: keep === runtime ? mine.home : peerSlot.home, removable: keep === runtime ? mine.removable : peerSlot.removable }
        if (target === runtime) break
      }
      if (keptForNotice) {
        const kept = keptForNotice
        const stillKept = (): boolean => {
          const slot = accounts.slotOf(kept.runtime.info)
          return this.ownsRuntime(kept.runtime) && this.ownsRuntime(kept.owner) && accounts.ownsSlot?.(kept.owner) === true &&
            kept.runtime.accountIdentityGeneration?.() === kept.generation && slot !== null && slot.agent === agent &&
            slot.home === kept.home && slot.removable === kept.removable && !slot.gateway
        }
        if (!stillKept()) return
        const name = await this.#accountLabel(kept.runtime)
        if (!stillKept()) return
        this.#push({ method: 'event', params: { runtime: kept.runtime.info.id, event: {
          type: 'notice', level: 'warning', message: `A duplicate account was dropped because you are already signed in to ${kept.runtime.info.presentation.name}${name === null ? '' : ` as ${name}`}. The sign-in page uses whichever account your browser is in — choose a different one there to add a second.`,
        } } })
      }
    } finally {
      release()
      if (this.#sessionFolding.get(agent) === next) this.#sessionFolding.delete(agent)
    }
  }

  /** Every other account of the same agent signed in as the same identity. */
  #peerAccounts(runtime: AgentRuntime, identity: string): readonly AgentRuntime[] {
    const accounts = this.options.accounts
    if (!accounts?.identityOf) return []
    const agent = accounts.slotOf(runtime.info)?.agent
    if (agent === undefined) return []
    const peers: AgentRuntime[] = []
    for (const other of this.#runtimes.values()) {
      if (other.info.id === runtime.info.id) continue
      if (accounts.slotOf(other.info)?.agent !== agent) continue
      if (accounts.identityOf(other.info) === identity) peers.push(other)
    }
    return peers
  }

  /**
   * What to call an account on screen, or null when nothing can name it.
   *
   * Null rather than the agent's own name: a caller that falls back to that
   * gets "signed in to Codex as Codex", which reads like a bug. A sentence
   * with the identity left out is the honest shorter one.
   */
  async #accountLabel(runtime: AgentRuntime): Promise<string | null> {
    try {
      const status = await runtime.getAccount?.()
      const account = status?.accounts[0]
      return account?.email ?? account?.label ?? null
    } catch {
      return null
    }
  }

  async #removeAccount(id: RuntimeId): Promise<void> {
    const accounts = this.options.accounts
    const runtime = this.#runtime({ runtime: id })
    const slot = accounts?.slotOf(runtime.info) ?? null
    if (!accounts || !slot?.removable) {
      throw new Error(`${runtime.info.presentation.name} is this agent's original account and cannot be removed.`)
    }
    const identity = accounts.identityOf?.(runtime.info) ?? null
    const forgetOnly = slot.forgetUnknown === true && identity === null
    const source = this.#runtimeSources.get(String(id)) ?? runtime
    const finish = accounts.prepareRemove?.(source) ?? null
    if (slot.forgetUnknown && !finish) throw new Error('This account no longer has its registered owner.')
    // A gateway account has no vendor session to end — its credential is ours
    // to destroy. The gateway process goes first, so nothing is left holding
    // the key in memory once the reference it came from is gone.
    if (slot.gateway) {
      this.#gateways.stop(id)
      try {
        await this.#credentials.delete(slot.gateway.credentialRef)
      } catch (error) {
        this.#logger.warn('a gateway account was removed but its key remains', {
          runtime: id,
          error: String(error),
        })
      }
    } else {
      // Signing out first so the credential is revoked, not merely unlinked —
      // unless another account of this agent is signed in as the same person.
      // Then the credential is a copy, revoking it would take the account the
      // user is keeping down with it, and dropping the copy is the whole job.
      const twin = identity === null ? null : (this.#peerAccounts(runtime, identity)[0] ?? null)
      if (forgetOnly) {
        this.#logger.info('an account with unknown identity was forgotten without signing out', { runtime: id })
      } else if (twin) {
        this.#logger.info('a duplicate account was removed without signing out', {
          runtime: id,
          shares: twin.info.id,
        })
      } else {
        try {
          await runtime.logout?.()
        } catch (error) {
          if (finish) {
            if (this.ownsRuntime(source)) {
              try { finish.rollback?.() } catch (restoreError) {
                throw new Error(`Sign-out failed and the account row could not be restored: ${String(restoreError)}`, { cause: error })
              }
            } else finish(false, false)
            throw error
          }
          this.#logger.warn('an account was removed without signing out', { runtime: id, error: String(error) })
        }
      }
    }
    if (!this.ownsRuntime(source)) {
      finish?.(false, false)
      throw new Error('The account owner changed while it was being removed.')
    }
    let stopped = false
    await this.unregister(id, finish ? () => { stopped = true } : undefined)
    if (finish) finish(stopped && !forgetOnly, stopped)
    else await accounts.remove(id)
    if (finish && !stopped) throw new Error('The account was removed, but its runtime did not shut down cleanly; its credential home was kept.')
    this.#logger.info('account removed', { runtime: id, gateway: slot.gateway !== undefined })
  }

  /**
   * Stamps every row with the account that is actually holding it.
   *
   * Two accounts of one agent share a conversation store, and only one of them
   * lists it — the other declares `listHistory: false` so the shared history is
   * shown once rather than once per account. But listing is not holding: the
   * agent underneath allows one live writer per conversation, so a row this
   * account listed may be one the *other* account has open, and opening it
   * here would be refused by a sentence naming neither of them.
   *
   * The lister does not know who holds what — the accounts are separate
   * processes with separate stores of live handles. This host does, because it
   * runs both. So the row is re-addressed to whoever holds it, which turns a
   * refusal into the conversation opening where it already is.
   *
   * Nothing happens for the common case: one account, no peers, no rewrite.
   */
  /**
   * The repository a folder belongs to, asked of git once per folder.
   *
   * The promise itself is cached, not its result, so a page listing twenty
   * conversations in one folder starts one `rev-parse` rather than twenty.
   */
  /** Register canonical open checkouts without making the opening wait for capture. */
  #captureProjects(): void {
    if (this.#disposed) return
    const generation = ++this.#provenanceGeneration
    void this.#verifiedRoots().then(roots => Promise.all(roots.map(async root => {
      // A removed workspace is history, not a repository to keep polling.
      const exists = await stat(root).then(info => info.isDirectory(), () => false)
      if (!exists) return []
      const [checkout, repository] = await Promise.all([this.#topLevelOf(root), this.#repoOf(root)])
      return [checkout ?? root, ...(repository === null ? [] : [repository.root])]
    })))
      .then((projects) => {
        if (this.#disposed || generation !== this.#provenanceGeneration) return
        this.#provenance.setProjects(projects.flat())
      })
      .catch(() => this.#logger.warn('provenance projects could not be registered'))
  }

  #measureSessionFolders(rows: readonly SessionSummary[], refresh = false): void {
    for (const key of collectIndexFolderKeys(rows)) this.#sessionIndexRepos.read(key, refresh)
  }

  #repoOf(cwd: string): Promise<RepoInfo | null> {
    const cached = this.#sessionIndex.repo(cwd)
    if (cached) return Promise.resolve(cached.repo)
    const held = this.#repos.get(cwd)
    if (held) return held
    this.#sessionIndexRepos.read(cwd)
    const asked = this.#sessionIndexRepos.flush().then(() => this.#sessionIndex.repo(cwd)?.repo ?? null)
    this.#repos.set(cwd, asked)
    return asked
  }

  /**
   * Stamps every row with the repository its folder belongs to and whether
   * its folder is gone from disk.
   *
   * Grouping the session list needs this and the agents cannot supply it:
   * one of them reports a git remote and the rest report nothing, so a
   * conversation an ACP agent had in a worktree had no way to say which
   * project it was about and became a project of its own. The host is the one
   * party that can ask git, so it does — once per folder, cached.
   *
   * The existence check marks conversations whose folder was deleted before
   * anything clicks them (#294). Fresh on every listing — 40 folders in
   * parallel take ~0.24ms, so no cache is kept.
   */
  async #withRepos(page: Page<SessionSummary>): Promise<Page<SessionSummary>> {
    const folders = [...new Set(page.data.map((row) => row.cwd))]
    const [repos, existence] = await Promise.all([
      Promise.all(folders.map(async (cwd) => [cwd, await this.#repoOf(cwd)] as const)),
      Promise.all(folders.map(async (cwd) => [cwd, await isDirectory(cwd)] as const)),
    ])
    const repoMap = new Map(repos)
    const existsMap = new Map(existence)
    return {
      ...page,
      data: page.data.map((row) => {
        const repo = repoMap.get(row.cwd) ?? null
        const gone = !existsMap.get(row.cwd)
        const indexed = this.#sessionIndex.get(row.runtime, row.id)
        if (indexed && indexed.folderBinding !== undefined) {
          this.#measureSessionFolders([indexed])
          return { ...row, repo: indexed.repo, folderBinding: indexed.folderBinding, folderGone: indexed.folderGone ?? gone,
            ...(indexed.availableProjectFolder ? { availableProjectFolder: indexed.availableProjectFolder } : {}) }
        }
        return {
          ...row,
          repo,
          ...(gone ? { folderGone: true } : {}),
        }
      }),
    }
  }

  #routeToHolders(runtime: AgentRuntime, page: Page<SessionSummary>): Page<SessionSummary> {
    // A consult conversation is never listed: it is hidden for the one turn it lives.
    if (this.#consulting.size > 0) page = { ...page, data: page.data.filter((row) => !this.#consulting.has(sessionKey(row.runtime, row.id))) }
    const peers = this.#peersOf(runtime)
    if (peers.length === 0) return page
    return {
      ...page,
      data: page.data.map((row) => {
        const holder = this.#holderOf(peers, row.id)
        return holder && holder !== row.runtime ? { ...row, runtime: holder } : row
      }),
    }
  }

  /**
   * The other runtimes reading and writing the same conversations as this one.
   *
   * Identity is the store the runtime declares, never the account wiring: two
   * runtimes are peers because they are looking at the same files, which is a
   * fact about the agent and not about how the accounts were made.
   */
  #peersOf(runtime: AgentRuntime): readonly AgentRuntime[] {
    const store = runtime.sessionStore
    if (!store) return []
    return [...this.#runtimes.values()].filter(
      (peer) => peer.info.id !== runtime.info.id && peer.sessionStore === store,
    )
  }

  /** Which of `peers` has this conversation open right now, if any. */
  #holderOf(peers: readonly AgentRuntime[], id: SessionId): RuntimeId | null {
    for (const peer of peers) {
      if (this.registry.get(peer.info.id, id)?.live) return peer.info.id
    }
    return null
  }

  /**
   * The host's archive and its names laid over a runtime's listing.
   *
   * A runtime with an archive of its own answered the question already, and
   * this is a no-op for it. For the rest — every ACP agent — the runtime has
   * listed everything it knows, and the marks decide which half the caller
   * asked for. Rows that survive an `only` are stamped `archived`, because a
   * screen that shows an archive should not have to infer it from the fact
   * that it asked.
   */
  async #applyArchive(
    runtime: AgentRuntime,
    page: Page<SessionSummary>,
    filter: ArchiveFilter,
  ): Promise<Page<SessionSummary>> {
    await this.#names.load()
    if (runtime.info.capabilities.archiveHistory) {
      // Codex answers `only` with archived threads and says nothing about it;
      // the field is the interface's, so the host fills it in. The names still
      // apply: an agent can keep an archive and no name, and hanging one off
      // the other made a runtime with its own archive silently unnameable.
      const marked =
        filter === 'only' ? page.data.map((row) => ({ ...row, archived: true })) : page.data
      return { ...page, data: marked.map((row) => this.#named(runtime, row)) }
    }
    await this.#archive.load()
    const data: SessionSummary[] = []
    for (const row of page.data) {
      const archived = this.#archive.has(runtime.info.id, row.id)
      if (archived !== (filter === 'only')) continue
      data.push(archived ? { ...row, archived: true } : row)
    }
    return { ...page, data: data.map((row) => this.#named(runtime, row)) }
  }

  /**
   * A summary wearing the name the user gave it.
   *
   * Only for runtimes that keep no name of their own — `SessionNames` is never
   * written for one that does, so this never shadows an agent's own title.
   */
  #named(runtime: AgentRuntime, row: SessionSummary): SessionSummary {
    if (runtime.info.capabilities.nameHistory) return row
    const name = this.#names.nameOf(runtime.info.id, row.id)
    return name === null ? row : { ...row, title: name }
  }

  /**
   * The version a runtime is shown with: its own, or — for a direct agent
   * (no drives) whose self-reported version is missing or a placeholder —
   * the one the install service chose (#354). The update advisory is
   * measured against this same number, so the notice never argues with the
   * build line above it.
   */
  #versionOf(runtime: AgentRuntime): string | null | undefined {
    const info = runtime.info
    const placeholder =
      info.version === null ||
      info.version === undefined ||
      /^(?:0\.0\.0(?:-dev)?|dev|unknown)$/i.test(info.version.trim())
    if (info.drives || !placeholder) return info.version
    return this.options.installs?.last(String(info.id))?.chosen?.version ?? info.version
  }

  #infoOf(runtime: AgentRuntime): RuntimeInfo {
    const catalogCheckedAt = this.#catalogs.lastChecked(runtime.info.id)
    const accounts = this.options.accounts
    const slot = accounts?.slotOf(runtime.info) ?? null
    const install = this.options.installs?.last(String(runtime.info.id))
    const info = runtime.info
    const version = this.#versionOf(runtime)
    const update = this.#updateFor(runtime, version)

    return {
      ...info,
      ...(version !== info.version ? { version } : {}),
      ...(update ? { update } : {}),
      ...(catalogCheckedAt !== null ? { catalogCheckedAt } : {}),
      // What the install service last found for this agent: every copy on
      // the machine and the one that answers. Only for agents it knows.
      ...(install ? { install } : {}),
      // Registry-born runtimes are the interface's to remove; the flag is
      // attached here because the runtime has no idea where it came from.
      ...(this.options.agents?.owns(runtime.info.id) ? { origin: 'registry' as const } : {}),
      // The slot's `gateway` is rebuilt rather than spread: it carries a
      // `credentialRef`, and nothing off the wire has any business holding
      // one — `credentials/delete` takes exactly that.
      ...(slot
        ? {
            slot: {
              agent: slot.agent,
              home: slot.home,
              removable: slot.removable,
              ...(slot.forgetUnknown ? { forgetUnknown: true as const } : {}),
              canAdd: accounts?.canAdd(runtime.info) ?? false,
              ...(slot.asksName ? { asksName: true as const } : {}),
              ...(slot.ownSessions ? { ownSessions: true as const } : {}),
              ...(slot.gateways ? { gateways: true as const } : {}),
              ...(slot.gateway
                ? { gateway: { name: slot.gateway.name, endpoint: slot.gateway.endpoint } }
                : {}),
            },
          }
        : {}),
    }
  }

  /**
   * The advisory for the version a runtime is shown with, or null.
   *
   * Only ever one measured against that version. A runtime moves while the
   * app is open — "Refresh models" restarts an idle one onto a build it
   * finds on disk, and an app-server can come back up on a new binary — and
   * an advisory measured before the move is about a build that has gone: it
   * once put "Codex 0.155.0 is available" under "Codex 0.155.0". So a
   * version that has not been measured shows nothing, and is measured now;
   * `#checkForUpdate` tells open windows when the answer differs from what
   * they were shown.
   */
  #updateFor(runtime: AgentRuntime, version: string | null | undefined): RuntimeUpdate | null {
    if (!this.options.updates) return null
    const known = this.#updates.get(runtime.info.id)
    if (known?.against === (version ?? null)) return known.update
    void this.#checkForUpdate(runtime)
    return null
  }

  /**
   * Measures a runtime's advisory against the version it is shown with, and
   * tells connected clients when the answer changes what they were shown.
   * Runs after `start()` resolves and whenever that version moves, never on
   * a critical path: an offline machine must not wait on a registry to open
   * a window.
   */
  async #checkForUpdate(runtime: AgentRuntime): Promise<void> {
    const updates = this.options.updates
    const id = runtime.info.id
    if (!updates || this.#measuringUpdates.has(runtime)) return
    this.#measuringUpdates.add(runtime)
    try {
      // A runtime that moves while it is being measured is measured again, a
      // few times at most: the answer is only worth keeping for the build
      // it describes. One that is still moving after the last try keeps
      // nothing, so no notice can be about a build it has left; the version it
      // ended on is measured by the next read of its description, as any
      // version not yet measured is.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const against = this.#versionOf(runtime) ?? null
        const update = await updates.updateFor({ ...runtime.info, version: against })
        // Removed, or replaced under the same id, while the registry answered.
        if (this.#runtimes.get(id) !== runtime) return
        if ((this.#versionOf(runtime) ?? null) !== against) continue
        const before = this.#updates.get(id)
        this.#updates.set(id, { against, update })
        // What a window was shown for this version: the old answer only if it
        // was measured against it too — otherwise nothing, see `#updateFor`.
        const shown = before?.against === against ? before.update : null
        if (shown?.version !== update?.version) {
          this.#logger.info('runtime update available', { runtime: id, running: against, latest: update?.version ?? null })
          this.#push({ method: 'runtime/infoChanged', params: { runtime: id, info: this.#infoOf(runtime) } })
        }
        return
      }
    } catch (error) {
      this.#logger.debug('update check failed', { runtime: id, error: String(error) })
    } finally {
      this.#measuringUpdates.delete(runtime)
    }
  }

  #onHealthChange(runtime: RuntimeId, health: RuntimeHealth): void {
    const id = String(runtime)
    if (health.state === 'starting' || health.state === 'ready') this.#discoveryOnlyRuntimes.delete(id)
    if (health.state === 'unavailable' && isProgramFailure(health.reason)) this.#runtimeCache.update(id, { wouldNotStart: health.reason })
    // Also cleared when discovery recovers to idle: asking again found no
    // program failure, and next boot must not turn that recovery into a start.
    // A crash got far enough to run; `unknown` may just mean a stop.
    else if ((health.state === 'ready' || (health.state === 'idle' && this.#discoveryOnlyRuntimes.has(id)) ||
      (health.state === 'unavailable' && health.reason === 'crashed')) &&
      this.#runtimeCache.get(id).wouldNotStart) this.#runtimeCache.update(id, { wouldNotStart: undefined })
    const authority = this.#runtimes.get(runtime)
    if (health.state === 'ready' && authority && !authority.info.capabilities.archiveHistory && !this.#indexFolderBackfills.has(runtime)) {
      // A ready signal may arrive while the guarded idle read is settling.
      // Retry after it, without turning a background read into an agent start.
      void (this.#indexArchiveReads.get(runtime) ?? Promise.resolve()).then(() => this.#reconcileIndexArchive(authority))
    }
    // Background startup returns before readiness. Count its quiet time from
    // readiness too, rather than adding a whole interval after a delayed poll.
    if (health.state === 'ready' && this.#runtimeIsIdle(runtime, false)) {
      if (!this.#idleSince.has(id)) this.#idleSince.set(id, Date.now())
    } else this.#idleSince.delete(id)
    // Installation checks and explicit catalogue refresh can restart inside the
    // adapter. They pay the same measured cost as a host-owned start.
    if (health.state === 'starting' && !this.#startingRuntimes.has(id)) {
      if (!this.#directRuntimeStarts.has(id)) {
        let resolve!: () => void
        let reject!: (error: Error) => void
        const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no })
        // No caller need be waiting yet; a failed adapter start is still handled.
        void promise.catch(() => {})
        this.#directRuntimeStarts.set(id, { startedAt: performance.now(), promise, resolve, reject })
      }
    } else if (health.state !== 'starting') {
      const direct = this.#directRuntimeStarts.get(id)
      this.#directRuntimeStarts.delete(id)
      if (direct) this.#coldRuntimes.delete(id)
      if (health.state === 'ready') direct?.resolve()
      else direct?.reject(new Error(health.state === 'unavailable' ? health.message ?? 'The agent did not start.' : 'The agent stopped while starting.'))
      const owner = this.#runtimeSources.get(id)
      if (health.state === 'ready' && direct && owner) {
        const readyAt = performance.now()
        this.#runtimeCache.update(id, { start: { readyMs: readyAt - direct.startedAt, modelsMs: null } })
        void this.#observeRuntime(owner, readyAt)
      }
    }
    if (health.state !== 'ready' && health.state !== 'idle') {
      this.#invalidateDelegations(runtime)
      this.#settleHeld(runtime)
      const preserve = new Set<object>()
      if (health.state === 'starting') {
        const current = this.#startingRuntimes.get(id)
        for (const waiting of this.#admissionStarts.values()) if (current && waiting.promise === current) preserve.add(waiting.admission)
      }
      for (const record of this.registry.detachAll(runtime, undefined, preserve)) this.#pushQueue(record)
      this.#recordDetachedTranscripts(runtime)
      this.#terminals.detachAll(runtime)
      // Same reason as `unregister`: these sessions went down without a
      // `session/closed` each, and a message marked queued against a
      // conversation that no longer exists is a message dropped in silence.
      this.#team.onRuntimeDetached(runtime, 'The agent stopped before the message was read.')
    }
    this.#push({ method: 'runtime/healthChanged', params: { runtime, health } })
  }

  /** The readings already taken, one per runtime, without asking any agent: what the Dashboard last drew. */
  #cachedUsage(): readonly UsageReport[] {
    return [...this.#runtimes.values()].flatMap(runtime => {
      const report = this.#usageService.cached(runtime.info.id)
      return report ? [report] : []
    })
  }

  /**
   * The accounts every usage surface lists, from readings already taken: each reading of an agent the person tracks,
   * and one Not reporting entry for a tracked agent a read has finished for and nothing came back from; an agent no
   * read has finished for since this host started is not called Not reporting yet. The Dashboard and the Runtimes page
   * draw the same list from the same rule (`trackedUsage`), so the phone and the Lead never count a different set.
   */
  #trackedUsage(reports: readonly UsageReport[]): readonly UsageReport[] {
    const off = this.#state.state.preferences['usageOff']
    return trackedUsage([...this.#runtimes.values()].map(runtime => runtime.info), reports,
      Array.isArray(off) ? off.filter((id): id is RuntimeId => typeof id === 'string') : [], Date.now(), id => this.#usageService.asked(id))
  }

  async #leadDeskSummary(params: HostParams<'lead/desk/summary'>, includeLead = true): Promise<LeadDeskSummary> {
    const summary = await this.#phoneWorkspaceView().deskSummary(params)
    const inbox = await this.#leadInboxRead(summary, includeLead).catch(() => null)
    return inbox ? { ...summary, waiting: leadInboxWaiting(inbox) } : summary
  }

  /** One inbox for the bell, the phone and the Work list: the Lead's window, the desk's needs-you work, the kept notices. */
  async #leadInboxRead(summary?: LeadDeskSummary, includeLead = true): Promise<LeadInbox> {
    return leadInbox({
      window: includeLead && this.#leadEnabled && this.#leadReady && !this.#disposed && !this.#features.read().problem
        ? await this.#leadWindow().then(window => window.readThread()).catch(() => null) : null,
      desk: summary ?? await this.#phoneWorkspaceView().deskSummary({ limit: 20 }).catch(() => null),
      kept: this.#currentNotices(), now: Date.now(), askSeenAt: id => includeLead ? this.#leadPresence?.askSeenAt(id) : undefined,
      ask: includeLead ? this.#leadPresence?.openAsk() ?? null : null,
    })
  }

  /**
   * The kept notices less any allowance notice a newer read superseded (#2111): the bell and the phone read the same
   * list, and a notice about a window that has since reset or fallen back under its line no longer says what is so.
   */
  #currentNotices(): unknown {
    const kept = this.#state.state.preferences['inbox']
    if (!Array.isArray(kept)) return kept
    const rows = kept.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    const entries = rows.flatMap(row => typeof row['id'] === 'string' ? [{
      id: row['id'], kind: typeof row['kind'] === 'string' ? row['kind'] : undefined,
      contentKey: typeof row['contentKey'] === 'string' ? row['contentKey'] : undefined, at: typeof row['at'] === 'number' ? row['at'] : 0,
      title: typeof row['title'] === 'string' ? row['title'] : undefined,
    }] : [])
    const names = new Map([...this.#runtimes.values()].map(runtime => [runtime.info.id, runtime.info.presentation.name] as const))
    const gone = supersededUsageNotices(entries, this.#trackedUsage(this.#cachedUsage()), Date.now(), names)
    return gone.size === 0 ? kept : kept.filter(row => !(typeof row === 'object' && row !== null && gone.has((row as Record<string, unknown>)['id'] as string)))
  }

  /** The LAN phone link starts after the host does; the window learns of every change through `phone/changed`. */
  /** What a paired phone reads of the desk's work, built on first use from the planes it projects. */
  #phoneWorkspaceView(): PhoneWorkspace {
    return this.#phoneWorkspace ??= new PhoneWorkspace({
      now: () => Date.now(),
      sessions: {
        page: (options) => {
          const page = this.#sessionIndex.phoneList(options)
          this.#measureSessionFolders(page.rows.map(row => row.summary), true)
          return page
        },
        isOwn: (runtime, id) => this.#sessionIndex.isOwn(runtime, id),
        counts: () => this.#sessionIndex.phoneCounts(),
        touchedSince: (since) => this.#sessionIndex.touchedSince(since),
        coldStoppedSince: (since, live) => this.#sessionIndex.coldStoppedSince(since, live),
        costliestSince: (since, limit) => this.#sessionIndex.costliestSince(since, limit),
        lastRanAt: (runtime, id) => this.#sessionIndex.lastRanAt(runtime, id),
      },
      stopped: (runtime, id) => !this.registry.get(runtime, id) && this.#transcripts.lastTurnStopped(runtime, id),
      live: () => this.registry.all().flatMap((record) => {
        const id = record.session.id
        if (!this.#sessionIndex.isOwn(record.runtime, id)) return []
        const cost = record.session.usage?.cost
        return [{ runtime: record.runtime, id, failed: record.session.status.type === 'error', queuePaused: record.queue.status === 'paused' && record.queue.messages.length > 0, queued: record.queue.messages.length > 0,
          // A message the agent has been handed is work from that moment, not from its `turn/started`: a phone told
          // "Nothing running" in between is told something untrue.
          running: record.running.size > 0 || this.#sendingNow.has(recordKey(record)), waiting: record.approvals.size > 0,
          stopped: record.session.turns.at(-1)?.status === 'interrupted', updatedAt: record.session.updatedAt,
          cost: cost && cost.currency === 'USD' ? cost.amount : null,
          preview: record.session.preview || firstAsk(record.session) }]
      }),
      seatName: (runtime) => {
        const known = this.#runtimes.get(runtime)
        return known ? this.#infoOf(known).presentation.name : null
      },
      // The mark the desktop draws for this agent, decided by the same function (#2150).
      seatBrand: (runtime) => {
        const known = this.#runtimes.get(runtime)
        return known ? brandForRuntime(this.#infoOf(known)) : null
      },
      isLinked: (runtime, id) => this.#sessionIndex.conversations.contains(runtime, id),
      canDelete: runtime => this.#runtimes.get(runtime)?.info.capabilities.deleteHistory === 'trash',
      knowsStart: (runtime) => {
        const known = this.#runtimes.get(runtime)
        return known ? this.#infoOf(known).capabilities.startTimes === true : false
      },
      leadChats: () => {
        const journal = this.#leadJournal, project = this.#leadChatProject, store = this.#leadChatControl
        if (!journal || !project || !store) return null
        const ids = new Set(store.current(project.path).chats.filter(chat => chat.holder === 'lead').map(chat => chat.id))
        // A Team whose seat holds an approval the Lead puts to the person as its own card: the same seats and phases the
        // Lead's person actions read, so the phone lists that wait once, in the Lead's thread. Walked only when a Team
        // row asks; a session row reads the rest.
        const state = journal.state
        let relayed: Set<string> | undefined
        const relays = (): Set<string> => {
          const teams = new Set<string>()
          if (!state.contract || ['accepted', 'declined', 'stopped', 'following'].includes(state.phase)) return teams
          const runs = new Set(leadPlanRuns(state).map(run => run.teamId))
          for (const seat of this.#evidence.seats.all()) {
            const board = seat.board
            if (seat.closed || board === null || !runs.has(board)) continue
            const record = this.registry.get(runtimeId(seat.session.runtime), makeSessionId(seat.session.sessionId))
            if (record && record.approvals.size > 0) teams.add(board)
          }
          return teams
        }
        return { name: leadDisplayName(state.name), ids, retrying: new Set([...ids].filter(id => this.#leadChats?.incidents?.waiting(id))), teams: leadOwnedTeams(state),
          get relayed() { return relayed ??= relays() }, wrapsOnDesk: (team: string) => this.#publications.unsettled(team) }
      },
      teams: async () => (await this.#goals.list()).map((view) => {
        const latest = this.#flows.executionSummaries({ team: view.goal.id, active: false })[0]
        return {
          view,
          execution: latest ? { state: latest.state, role: latest.role } : null,
          costs: [...view.members, ...(view.pastMembers ?? [])].map((seat) => {
            const runtime = runtimeId(seat.session.runtime), id = makeSessionId(seat.session.sessionId)
            const live = this.registry.get(runtime, id)?.session.usage?.cost
            return live && live.currency === 'USD' ? live.amount : this.#sessionIndex.storedCost(runtime, id)
          }),
        }
      }),
      reports: async () => this.#trackedUsage(await this.#usageService.reports()),
      ledger: async (query) => {
        const ledger = this.#ledgerService
        // The same first-read rule `usage/ledger` follows: prices load when someone asks for money, and a machine
        // that never scanned starts its scan rather than answering an empty, wrong-looking report.
        await ledger.warm()
        if (ledger.progress.finishedAt === null && !ledger.progress.running) ledger.begin()
        return ledger.query(query)
      },
    })
  }

  #leadChatBusy(id: string): boolean {
    const at = id.indexOf(':'), held = this.registry.get(runtimeId(id.slice(0, at)), makeSessionId(id.slice(at + 1)))
    return !!held && (held.running.size > 0 || this.#queueBusy(held) || held.queue.messages.length > 0)
  }
  async leadChatActivities(): Promise<readonly import('./lead/chats.js').LeadChatActivity[]> {
    return this.#leadChats?.activities() ?? []
  }

  /** The Lead's work ledger; refuses while no Lead runs here. */
  get leadWork(): LeadWorkLedger {
    if (!this.#leadWork || this.#disposed) throw leadRefusal('lead-unavailable')
    return this.#leadWork
  }

  /** Presence for the window and the phones; refuses while no Lead runs here. */
  /**
   * The person's room: starts the Lead made on its own are counted (chats and Team runs that are still working) and
   * capped, and refused on an account near its window's end. The person's own starts are never counted or refused.
   */
  #leadSlots(_journal: LeadJournal): LeadSlots {
    return new LeadSlots({
      automaticLive: () => {
        const ids = this.#leadAutonomy?.automaticIdsNow() ?? new Set<string>()
        const runs = this.#leadBudgets.port.runs()
        const starting = this.#leadBudgets.preparedStartIds().filter(id => ids.has(id) && !runs.some(run => run.lead?.startId === id)).length
        return (this.#leadChats?.liveHeld(id => ids.has(id)) ?? 0) + starting +
          runs.filter(run => run.lead !== undefined && run.state === 'running' && ids.has(run.lead.startId)).length
      },
      ready: () => (this.#leadAutonomy?.loaded ?? false) && this.#leadChatsRestored,
      mark: async id => { await this.#leadAutonomy?.markAutomatic(id) },
      headroom: async runtime => await this.#leadPacing?.headroom(runtime) ?? null,
    })
  }

  /** Runs the Lead's minute tick now: due repeats, work reminders, goal deadlines and the morning brief, the same body the timer runs. */
  async leadTick(): Promise<void> { await this.#leadTick?.() }
  /** A trigger firing offered to the Lead, as the intake plane does it. */
  async leadOfferTrigger(input: Parameters<LeadAutomaticGoals['offerTrigger']>[0]): ReturnType<LeadAutomaticGoals['offerTrigger']> {
    const automatic = this.#leadAutomatic
    if (!automatic) return { delivered: false, reason: 'Lead is unavailable; this firing waits.' }
    return automatic.owner.offerTrigger(input)
  }

  get leadAutonomy(): LeadAutonomyStore {
    if (!this.#leadAutonomy || this.#disposed) throw leadRefusal('lead-unavailable')
    return this.#leadAutonomy
  }

  get leadPresence(): LeadPresenceStore {
    if (!this.#leadPresence || this.#disposed) throw leadRefusal('lead-unavailable')
    return this.#leadPresence
  }

  get leadChats(): Pick<LeadChats, 'list' | 'read' | 'start' | 'send' | 'stop' | 'idle'> {
    if (!this.#leadChats || this.#disposed) throw leadRefusal('lead-unavailable')
    return this.#leadChats
  }

  #leadChatAdmissions = new WeakSet<DispatchAdmission<AgentSession>>()

  #clearLeadChatEffects(): void {
    this.#leadChats?.clearEffects()
    this.#leadChatAdmissions = new WeakSet()
  }

  #scopedLiveAdmission(params: { runtime: RuntimeId; sessionId: SessionId }, admitCwd?: DispatchAdmission<string>): (DispatchAdmission<AgentSession>) | undefined {
    if (!admitCwd) return undefined
    const admission = Object.assign(async (live: AgentSession) => {
      const cwd = live.settings().cwd
      await admitCwd(cwd)
      // A changed handle/location during asynchronous scope checks must not
      // inherit the admission of the handle that was actually inspected.
      if (this.registry.get(params.runtime, params.sessionId)?.live !== live || !samePath(live.settings().cwd, cwd) ||
        !this.#sessionIndex.isOwn(params.runtime, params.sessionId)) throw new Error('The chat project scope changed before dispatch.')
    }, { assertDispatch: admitCwd.assertDispatch, dispatchStarted: admitCwd.dispatchStarted, dispatchAccepted: admitCwd.dispatchAccepted ? (turn: string, live: AgentSession) => admitCwd.dispatchAccepted?.(turn, live.settings().cwd) : undefined, retireUnconfirmed: admitCwd.retireUnconfirmed, dispatchUnconfirmed: admitCwd.dispatchUnconfirmed, queueRemoved: admitCwd.queueRemoved, dispatchRefused: admitCwd.dispatchRefused })
    this.#leadChatAdmissions.add(admission)
    return admission
  }

  #chatControlStore(): LeadChatControlStore {
    return this.#leadChatControl ??= new LeadChatControlStore(join(this.#state.directory, 'lead', 'chat-control.json'))
  }

  /** A passive read never builds the Lead or pins a new project. */
  async #chatControlList(): Promise<LeadChatControlList> {
    if (this.#leadEnabled !== true || this.#disposed) return { project: null, chats: [] }
    const project = this.#leadChatProject ?? await readRememberedLeadProject(this.#state.directory)
    if (!project) return { project: null, chats: [] }
    const store = this.#chatControlStore(), failure = store.failure
    try {
      const list = await store.list(project.path)
      if (failure && !store.failure) this.#push({ method: 'lead/chats/controlChanged', params: list })
      return list
    }
    catch (error) { return { ...store.current(project.path), problem: store.failure ?? { kind: 'unavailable', message: `Lead chat control cannot be read. Check the selected project folder and its access permissions, then try again. ${error instanceof Error ? error.message : String(error)}` } } }
  }

  async #resetChatControl(): Promise<LeadChatControlList> {
    if (this.#leadEnabled !== true || this.#disposed) return { project: null, chats: [] }
    await this.#chatControlStore().reset()
    const list = await this.#chatControlList()
    this.#push({ method: 'lead/chats/controlChanged', params: list })
    return list
  }

  /** Drop only waiting messages whose Lead envelope the host recorded. */
  #cancelLeadQueued(id: string, sent: readonly string[]): number {
    const at = id.indexOf(':')
    const record = this.registry.get(runtimeId(id.slice(0, at)), makeSessionId(id.slice(at + 1)))
    if (!record) return 0
    let cancelled = 0
    const keys = new Set(sent)
    for (const message of [...record.queue.messages]) {
      if (message.state === 'sending') continue
      const [block] = splitContextContent(message.input).injections
      if (block && isLeadMessageSource(block.label) && keys.has(leadMessageKey(id, wrapContext(block.label, block.text))))
        { this.registry.cancelQueued(record, message.id); cancelled++ }
    }
    this.#pushQueue(record)
    return cancelled
  }

  async #noteLeadChatCancellation(id: string, count: number): Promise<void> {
    try { await this.#leadChatCancellation?.(id, count) }
    catch (error) { this.#logger.warn('Lead chat cancellation notice could not be saved', { error: String(error) }) }
  }

  async #setChatHolder(id: string, holder: LeadChatHolder): Promise<LeadChatControlList> {
    if (this.#leadEnabled !== true || this.#disposed) return { project: null, chats: [] }
    // An active Lead already has its selected project. Install its fence before
    // yielding, even if a final path check is currently completing.
    const project = this.#leadChatProject ?? await readRememberedLeadProject(this.#state.directory)
    if (!project) return { project: null, chats: [] }
    const store = this.#chatControlStore()
    const at = id.indexOf(':'), runtime = runtimeId(id.slice(0, at)), session = makeSessionId(id.slice(at + 1))
    const chat = this.#sessionIndex.get(runtime, session)
    const listed = () => {
      const current = this.#sessionIndex.get(runtime, session)
      return !!chat && !!current && this.#sessionIndex.isOwn(runtime, session, true) && samePath(current.cwd, chat.cwd)
    }
    let cancelled = 0, fenced = false
    const fence = () => {
      store.hold(project.path, id)
      void this.#leadChats?.incidents?.stop(id).catch(() => {})
      cancelled = this.#cancelLeadQueued(id, store.current(project.path).chats.find(chat => chat.id === id)?.sent ?? [])
      fenced = true
    }
    // Preserve the synchronous fence for recorded chats and an already canonical cwd.
    if (holder === 'person' && (store.current(project.path).chats.some(chat => chat.id === id) || listed() && samePath(chat!.cwd, project.path))) fence()
    const [cwd, root] = listed() ? await Promise.all([realpath(chat!.cwd).catch(() => null), realpath(project.path).catch(() => null)]) : [null, null]
    const knownChat = listed() && cwd !== null && root !== null && samePath(cwd, root) && samePath(root, project.path)
    if (holder === 'person' && knownChat && !fenced) fence()
    try {
      if (!await store.setHolder(project.path, id, holder, knownChat)) throw new Error('That chat is not in this project’s chat list or Lead control record.')
      this.#push({ method: 'lead/chats/controlChanged', params: store.current(project.path) })
      if (cancelled) await this.#noteLeadChatCancellation(id, cancelled)
      const list = await store.list(project.path)
      this.#push({ method: 'lead/chats/controlChanged', params: list })
      return list
    } catch (error) {
      this.#push({ method: 'lead/chats/controlChanged', params: { ...store.current(project.path), ...(store.failure ? { problem: store.failure } : {}) } })
      throw error
    }
  }

  /**
   * Wraps, for the phone, a Team the current Lead goal started, once the person has accepted its result. The receipt is
   * written from the cards alone: each finished card is finished and each dropped one keeps its note. Anything that
   * would need the person's choice — a card still open, findings the pull request could not confirm — is refused and
   * stays on the desk, where the wrap dialog asks it.
   */
  async #wrapLeadTeam(team: string): Promise<void> {
    const journal = this.#leadJournal
    const owned = journal ? leadOwnedTeams(journal.state).get(team) : undefined
    if (!owned) throw new Error('Wrap this Team on the desk.')
    if (!owned.accepted) throw new Error('Accept the result before wrapping its Team.')
    const view = await this.#goals.view(team)
    if (view.goal.state !== 'open' || view.activity !== 'ready-to-wrap') throw new Error('This Team is not ready to wrap.')
    const cards: WrapChoices['cards'][number][] = []
    for (const card of view.board.intents) {
      if (card.state === 'done') cards.push({ id: card.id, resolution: 'finished', reason: null })
      else if (card.state === 'abandoned') cards.push({ id: card.id, resolution: 'dropped', reason: card.note?.trim() || 'Stopped before it finished.' })
      else throw new Error('A card on this Team is still open. Wrap it on the desk.')
    }
    const summary = view.board.intents.map(card => `#${card.id} · ${card.title} — ${card.state === 'done' ? 'Finished' : 'Dropped'}`).join('\n') || view.goal.sentence
    const choices: WrapChoices = { summary, cards }
    // A refusal the desk explains at length (findings a pull request could not confirm) is asked on the desk instead.
    const short = (error: unknown): never => {
      const message = error instanceof Error ? error.message : ''
      throw new Error(message && message.length <= 120 ? message : 'This Team needs a choice before it wraps. Wrap it on the desk.')
    }
    const preview = await this.#goals.preview(team, choices).catch(short)
    await this.#goals.wrap(team, preview.stamp, choices).catch(short)
  }

  /** The phone's snapshot, conversation and approval answers, built on first use over the same planes. */
  #phoneWorkView(): PhoneWork {
    // Phone snapshots have their own lifetime, but each Lead-backed projection
    // must join the current Lead owner before touching it and stay until done.
    const readLead = async <T>(read: () => Promise<T>): Promise<T | null> => await this.#leadLifetime?.run(read) ?? null
    return this.#phoneWork ??= new PhoneWork({
      workspace: this.#phoneWorkspaceView(),
      noticeRequest: pushId => this.#mobileService?.noticeRequest(pushId) ?? null,
      leadWork: () => readLead(async () => this.#leadWork ? await this.#leadWork.board() : null),
      leadInbox: () => readLead(async () => this.#leadWork ? await this.#leadInboxRead() : null),
      leadTeams: async () => (await this.#goals.list()).map(view => ({ goal: view.goal.id as string, room: view.board?.id ?? null })),
      leadAutonomy: () => readLead(async () => this.#leadAutonomy ? await this.#leadAutonomy.view() : null),
      leadMemory: () => readLead(async () => {
        if (!this.#leadWork) return null
        const view = (await this.#leadMemory()).view()
        return { revision: view.revision, inbox: view.inbox, core: view.core.length, archive: view.archive.length, auto: view.auto }
      }),
      wrapTeam: team => this.#wrapLeadTeam(team),
      cancelRecovery: async id => {
        const project = this.#leadChatProject
        if (project && this.#leadChatControl?.current(project.path).chats.some(chat => chat.id === id && chat.holder === 'lead'))
          return await this.#leadChats?.incidents?.stop(id) ?? false
        return false
      },
      chatControl: async (id, cwd) => {
        try {
          const list = await this.#chatControlList()
          if (list.problem) throw new Error(list.problem.message)
          if (!list.project || await realpath(cwd).catch(() => null) !== list.project) return undefined
          return list.chats.find(chat => chat.id === id)
        } catch (error) {
          this.#logger.warn('phone thread chat control could not be read', { error: String(error) })
          return undefined
        }
      },
      deskName: () => this.#phoneLink?.state().deskName ?? '',
      home: homedir(),
      seatName: (runtime) => {
        const known = this.#runtimes.get(runtime)
        return known ? this.#infoOf(known).presentation.name : null
      },
      // The mark the desktop draws for this agent, decided by the same function (#2150).
      seatBrand: (runtime) => {
        const known = this.#runtimes.get(runtime)
        return known ? brandForRuntime(this.#infoOf(known)) : null
      },
      isOwn: (runtime, id, includeArchived) => this.#sessionIndex.isOwn(runtime, id, includeArchived),
      summary: (runtime, id) => this.#sessionIndex.get(runtime, id),
      // Phone reads never admit a removed conversation or restore an archive, even if the desk changes it during I/O.
      read: async (runtime, id, admitCwd) => {
        const held = this.registry.get(runtime, id)
        const seat = this.#sessionIndex.get(runtime, id)?.archived ? this.#evidence.seats.latestKeptOf(runtime, id) : undefined
        const scopedArchive = !!seat && await this.#carriesFilter(seat, 'read')
        if (held) this.#clearSettledHistoryPending(held)
        const session = !admitCwd && held?.session.itemsLoaded && !scopedArchive
          ? held.transcriptIncomplete || this.#recoveredTranscriptBases.has(held.bodyGeneration) || this.#transcripts.hasProtectedChanges(runtime, id)
            ? await this.#pendingTranscriptView(held) : held.session
          : await this.#readTranscript(this.#runtime({ runtime }), id, false, admitCwd)
        if (!this.#sessionIndex.isOwn(runtime, id, true)) throw new Error('That is not a session this desk can show.')
        this.#backfillOpening(session)
        const protectedBase = this.#protectedReadBases.get(session)
        if (protectedBase) return this.#holdProtectedRead(session, protectedBase)
        return session
      },
      live: (runtime, id) => {
        const record = this.registry.get(runtime, id)
        const key = `${runtime}:${id}`, project = this.#leadChatProject
        const retrying = project && this.#leadChatControl?.current(project.path).chats.some(chat => chat.id === key && chat.holder === 'lead') && this.#leadChats?.incidents?.waiting(key)
        return { running: (record?.running.size ?? 0) > 0 || (record ? this.#sendingNow.has(recordKey(record)) : false) || !!retrying, pending: record ? [...record.approvals.values()] : [], cwd: record?.session.cwd ?? null, queued: record?.queue.messages.length ?? 0 }
      },
      respond: async (params) => { await this.call('approval/respond', params) },
      options: (runtime, id) => {
        const record = this.registry.get(runtime, id)
        return record ? record.live?.options() ?? record.session.options ?? null : null
      },
      liveOptions: async (runtime, id) => (await this.#live({ runtime, sessionId: id })).options(),
      // The same hold agent switching refuses on; `session/options/set` itself has no Lead rule.
      leadHolds: (runtime, id) => !!this.#leadOwnsWorker?.(runtime, id, false) || !!this.#leadChatProject &&
        !!this.#leadChatControl?.current(this.#leadChatProject.path).chats.some(chat => chat.id === `${runtime}:${id}` && chat.holder === 'lead'),
      setOption: async params => { await this.call('session/options/set', params) },
      defaultRuntime: () => {
        const preferred = this.#state.state.preferences['activeRuntime']
        return ((typeof preferred === 'string' ? this.#runtimes.get(preferred) : undefined) ?? this.#runtimes.values().next().value)?.info.id ?? null
      },
      readyRuntimes: () => this.#readyRuntimes(),
      projectRoots: () => deskPhoneProjectRoots(this.#state),
      projectName: root => folderName(this.#sessionIndex.repo(root)?.repo?.root ?? root),
      canDelete: runtime => this.#runtimes.get(runtime)?.info.capabilities.deleteHistory === 'trash',
      canInterrupt: runtime => this.#runtimes.get(runtime)?.info.capabilities.interrupt === true,
      models: async runtime => {
        await this.#ensureStarted(this.#runtime({ runtime }))
        return this.call('runtime/models', { runtime })
      },
      // What an earlier read left, else a running runtime's answer; never a start.
      knownModels: async runtime => {
        const known = this.#runtimes.get(runtime)
        if (!known) return null
        return this.#runtimeCache.get(String(runtime)).models ?? (known.health().state === 'ready' ? this.call('runtime/models', { runtime }) : null)
      },
      newSessionValues: async (runtime, cwd, choices, cautious) => {
        await this.#ensureStarted(this.#runtime({ runtime }))
        return phoneSessionValues(runtime, cwd, this.#state.state.preferences, params => this.call('runtime/sessionDefaults', params), choices, cautious)
      },
      startDefaults: async runtime => {
        await this.#ensureStarted(this.#runtime({ runtime }))
        return phoneStartDefaults(runtime, this.#state.state.preferences, params => this.call('runtime/sessionDefaults', params))
      },
      savedStartChoices: runtime => {
        const drafts = this.#state.state.preferences['draftValues']
        const saved = drafts && typeof drafts === 'object' && !Array.isArray(drafts) ? (drafts as Record<string, unknown>)[runtime] : undefined
        return JSON.stringify(saved ?? null) ?? ''
      },
      create: (params, effectStarted) => createConversation(this.#context, params, effectStarted),
      send: async (params, admitCwd, effectStarted) => {
        this.#noteReach(params)
        await sendTurn(this.#context, params, this.#scopedLiveAdmission(params, admitCwd), false, effectStarted)
      },
      queue: async (params, admit, effectStarted, admitCwd) => {
        if (!this.registry.get(params.runtime, params.sessionId)) {
          // A preload is not an explicit desk open: it must not undo a removal
          // or restore an archive while its transcript is being read.
          const session = await this.#readTranscript(this.#runtime(params), makeSessionId(params.sessionId), false, admitCwd)
          if (!this.#sessionIndex.isOwn(params.runtime, params.sessionId)) throw new Error('That is not a session this desk can show.')
          this.registry.upsert(session, this.registry.get(params.runtime, params.sessionId)?.live ?? null)
        }
        if (!this.#sessionIndex.isOwn(params.runtime, params.sessionId)) throw new Error('That is not a session this desk can show.')
        if (this.registry.get(params.runtime, params.sessionId)?.queue.status === 'paused') {
          throw new Error('Earlier replies are paused. Continue them on the desk before replying.')
        }
        await admit?.()
        if (!this.#sessionIndex.isOwn(params.runtime, params.sessionId)) throw new Error('That is not a session this desk can show.')
        if (this.registry.get(params.runtime, params.sessionId)?.queue.status === 'paused') throw new Error('Earlier replies are paused. Continue them on the desk before replying.')
        this.#noteReach(params)
        return queueTurn(this.#context, params, effectStarted, this.#scopedLiveAdmission(params, admitCwd))
      },
      interrupt: async (params, effectStarted, admitCwd) => {
        this.#noteReach(params)
        const live = await this.#live(params)
        const admission = this.#scopedLiveAdmission(params, admitCwd)
        await admission?.(live)
        admission?.assertDispatch?.()
        effectStarted?.()
        this.options.computer?.engine.stop(JSON.stringify([String(params.runtime), String(params.sessionId)]))
        await live.interrupt()
      },
      hasSecret: (text) => leadContainsSecret(text),
      now: () => Date.now(),
    })
  }

  /** The account, as the phone link uses it: relay credentials, pairing invites and unlinking. */
  phoneRelayAccount(): import('./phone-link.js').PhoneRelayAccount { return this.#harnessDeskAccount }

  attachPhoneLink(control: import('./phone-link.js').PhoneLinkControl): () => void {
    this.#phoneUnsubscribe?.()
    this.#phoneLink = control
    const unsubscribe = control.onChange(() => this.#push({ method: 'phone/changed', params: control.state() }))
    this.#phoneUnsubscribe = unsubscribe
    const detachScreen = this.options.phoneScreen?.attach(control.screen)
    return () => {
      unsubscribe()
      detachScreen?.()
      if (this.#phoneLink !== control) return
      this.#phoneLink = null
      this.#phoneUnsubscribe = null
      this.#push({ method: 'phone/changed', params: phoneLinkOff })
    }
  }

  #requirePhoneLink(): import('./phone-link.js').PhoneLinkControl {
    if (!this.#phoneLink || this.#features.read().problem) throw Object.assign(new Error('phone-link-unavailable'), { wireCode: 'phone-link-unavailable' })
    return this.#phoneLink
  }

  #push(notification: WireNotification, goalApprovalChecked = false): void {
    if (notification.method === 'session/removed') {
      this.#clearPersonTurnMarkers(String(notification.params.runtime), String(notification.params.sessionId))
      // A removal (with its Undo window), a deletion and a Seat deleted on its way out all say so here, so what the desk held of
      // the folders its caller handed the conversation goes with it.
      this.#forgetFolders(notification.params.runtime, notification.params.sessionId)
    }
    if (!goalApprovalChecked && this.#leadHasWorkerRules?.() && this.#leadAutoApproval && notification.method === 'event' && notification.params.event.type === 'approval/requested' && !String(notification.params.event.approval.id).startsWith('held-') &&
      this.#leadOwnsWorker?.(String(notification.params.runtime), String(notification.params.event.approval.sessionId), false) &&
      !this.#savedRuleBarred(notification.params.runtime, notification.params.event.approval)) {
      const { runtime, event } = notification.params
      void this.#leadAutoApproval(String(runtime), String(event.approval.sessionId), String(event.approval.id))
        .then(answered => { if (!answered && this.registry.hasApproval(runtime, event.approval.sessionId, event.approval.id)) this.#push(notification, true) })
        .catch(() => { this.#logger.warn('Goal approval could not be applied'); if (this.registry.hasApproval(runtime, event.approval.sessionId, event.approval.id)) this.#push(notification, true) })
      return
    }
    // This machine's roster changed — however: the watch noticed, or a method wrote it — so the
    // Agent folders linked into it may have too.
    if (notification.method === 'agent/changed' && notification.params.project === null) this.#agentFileRoots.invalidate()
    if (!this.#disposed && notification.method === 'team/changed') this.#indexTeam(notification.params.state)
    if (!this.#disposed && notification.method === 'session/removed' && !this.#sessionIndex.isRemoved(notification.params.runtime, notification.params.sessionId)) {
      this.#cancelSessionIndex(notification.params.runtime, notification.params.sessionId)
      this.#sessionIndex.remove(notification.params.runtime, notification.params.sessionId)
    }
    if (!this.#disposed) {
      if (notification.method === 'team/changed') this.#refreshSeatActivities(notification.params.state.id, notification.params.state.intents)
      else if (notification.method === 'goal/changed') this.#refreshSeatActivities(notification.params.view.goal.id)
      else if (notification.method === 'team/removed') this.#seatActivities.team(notification.params.room, [], [])
      else if (notification.method === 'runtime/healthChanged' || notification.method === 'runtime/removed') this.#seatActivities.runtime(String(notification.params.runtime))
      else if (notification.method === 'session/removed') this.#seatActivities.session(String(notification.params.runtime), String(notification.params.sessionId))
      else if (notification.method === 'event') {
        const { runtime, event } = notification.params
        const session = event.type === 'session/started' ? event.session.id :
          event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : null
        if (session) this.#seatActivities.session(String(runtime), String(session))
      }
    }
    if (!this.#disposed && notification.method === 'event') {
      const { runtime, event } = notification.params
      if (event.type === 'limits/updated') this.#leadChatLimits.set(String(runtime), event.limits)
      else if (event.type === 'account/changed') this.#leadChatLimits.delete(String(runtime))
    }
    if (!this.#disposed && this.#leadChats && notification.method === 'event') {
      const { runtime, event } = notification.params
      if (['turn/started', 'turn/completed', 'approval/requested', 'approval/resolved', 'session/status', 'session/queue', 'session/closed', 'session/detached'].includes(event.type)) {
        const id = event.type === 'approval/requested' ? event.approval.sessionId : 'sessionId' in event ? event.sessionId : null
        if (id) void this.#leadChats.changed(runtime, id, event.type === 'turn/completed' ? event.turn : undefined).catch(() => {})
        if (event.type === 'session/queue') void this.#leadControls?.workerApprovalsChanged().catch(() => { this.#logger.warn('Lead queue projection is unavailable') })
      }
    }
    // What a trigger Goal's waits are made of: named again once the current pass ends.
    if (!this.#disposed) this.#intake?.noticed(notification)
    if (!this.#disposed && notification.method === 'event' &&
      (notification.params.event.type === 'approval/requested' || notification.params.event.type === 'approval/resolved')) {
      const { runtime, event } = notification.params
      const sessionId = event.type === 'approval/requested' ? event.approval.sessionId : event.sessionId
      if (this.#leadOwnsWorker?.(String(runtime), String(sessionId), event.type === 'approval/resolved'))
        void this.#leadControls?.workerApprovalsChanged().catch(() => { this.#logger.warn('Lead worker approval projection is unavailable') })
    }
    if (!this.#disposed && notification.method === 'evidence/changed' && this.#team.hasRoom(notification.params.room)) {
      this.#provenance.evidenceChanged(this.#team.stateFor(notification.params.room).root)
      const room = notification.params.room
      if (this.#leadService && this.#flows.leadRuns().some(run => run.goal === room)) {
        this.#leadService.evidenceChanged()
        void this.#leadControls?.workerApprovalsChanged().catch(() => { this.#logger.warn('Lead evidence action projection is unavailable') })
      }
    }
    if (!this.#disposed && (notification.method === 'session/removed' ||
      (notification.method === 'event' && notification.params.event.type === 'session/started'))) {
      this.#captureProjects()
    }
    // A consult's one turn ended: the engine waiting on it hears first.
    if (notification.method === 'event' && notification.params.event.type === 'turn/completed') {
      const { runtime, event } = notification.params
      const waiting = this.#consultTurns.get(sessionKey(runtime, event.sessionId))
      // The turn as it completed, when it carries its own answer; else as the registry folded it from its items.
      const said = event.turn.items.some((item) => item.type === 'assistantMessage' && item.text.trim() !== '')
      if (waiting) waiting(said ? event.turn : this.registry.get(runtime, event.sessionId)?.session.turns.find((turn) => turn.id === event.turn.id) ?? event.turn)
    }
    // A run that stopped running withdraws the consults its seats have open.
    if (notification.method === 'flow/execution-changed' && notification.params.execution.state !== 'running') {
      this.#consult?.runEnded(notification.params.execution.id)
    }
    const shown = this.#forWindows(notification)
    if (shown) this.#broadcast(shown)
  }

  /**
   * What windows may hear of a notification while consults are open: nothing
   * of a consult conversation — no `session/started`, item, approval,
   * `session/removed` or index row — and, while one is being opened, its
   * runtime's announcements held back until its id is known (`#consultOpenings`).
   * One let go (`released`) is not held again by an opening that started since.
   */
  #forWindows(notification: WireNotification, released = false): WireNotification | null {
    if (this.#consulting.size === 0 && this.#consultsGone.size === 0 && this.#consultOpenings.size === 0 && this.#consultHeld.length === 0) return notification
    switch (notification.method) {
      case 'event': {
        const { runtime, event } = notification.params
        const id = event.type === 'session/started' ? event.session.id : event.type === 'approval/requested' ? event.approval.sessionId :
          'sessionId' in event ? event.sessionId : undefined
        if (id === undefined) return notification
        const key = sessionKey(runtime, id)
        if (this.#hiddenConsult(key)) return null
        if (!released && !this.#consultHeldKeys.has(key) && event.type === 'session/started' && this.#openingOn(runtime)) {
          this.#consultHeldKeys.set(key, new Set([...this.#consultOpenings].filter(([, on]) => on === runtime).map(([opening]) => opening)))
        }
        if (this.#consultHeldKeys.has(key)) {
          this.#consultHeld.push({ key, notification })
          return null
        }
        return notification
      }
      case 'session/removed':
      case 'session/cache-invalidated': {
        const key = sessionKey(notification.params.runtime, notification.params.sessionId)
        if (notification.method === 'session/removed' && this.#consultsShown.delete(key)) return notification
        if (this.#hiddenConsult(key)) return null
        // A conversation whose start is held back while a consult opens is held with it.
        if (this.#consultHeldKeys.has(key)) {
          this.#consultHeld.push({ key, notification })
          return null
        }
        return notification
      }
      case 'session/indexChanged': {
        const upserted = notification.params.upserted.filter((row) => !this.#hiddenConsult(sessionKey(row.runtime, row.id)))
        const removed = notification.params.removed.filter((row) => !this.#hiddenConsult(sessionKey(row.runtime, row.id)))
        if (upserted.length === notification.params.upserted.length && removed.length === notification.params.removed.length) return notification
        return { ...notification, params: { ...notification.params, upserted, removed } }
      }
      default:
        return notification
    }
  }

  /** A consult open now, or one discarded lately whose last notices may still be on their way. */
  #hiddenConsult(key: string): boolean {
    return this.#consulting.has(key) || this.#consultsGone.has(key)
  }

  /** Whether a consult is being opened on this runtime now. */
  #openingOn(runtime: RuntimeId): boolean {
    for (const on of this.#consultOpenings.values()) if (on === runtime) return true
    return false
  }

  /**
   * One opening answered or reached its bound: each conversation that waited
   * on it alone goes out, in the order it arrived, the consults' own dropped.
   * A conversation still waiting on another opening stays held.
   */
  #releaseConsultHeld(opening: number): void {
    const free = new Set<string>()
    for (const [key, waits] of this.#consultHeldKeys) {
      waits.delete(opening)
      if (waits.size === 0) free.add(key)
    }
    if (free.size === 0) return
    for (const key of free) this.#consultHeldKeys.delete(key)
    const out: WireNotification[] = []
    for (let at = 0; at < this.#consultHeld.length;) {
      const one = this.#consultHeld[at]!
      if (free.has(one.key)) { out.push(one.notification); this.#consultHeld.splice(at, 1) } else at += 1
    }
    for (const notification of out) {
      const shown = this.#forWindows(notification, true)
      if (shown) this.#broadcast(shown)
    }
  }

  #broadcast(notification: WireNotification): void {
    if (notification.method === 'event') {
      const { runtime, event } = notification.params
      const id = event.type === 'session/started' ? event.session.id : event.type === 'approval/requested' ? event.approval.sessionId :
        'sessionId' in event ? event.sessionId : undefined
      const record = id ? this.registry.get(runtime, id) : undefined
      if (record) {
        const sequence = (this.#transcriptSequences.get(record) ?? 0) + 1
        this.#transcriptSequences.set(record, sequence)
        notification = { ...notification, params: { ...notification.params,
          transcriptFence: { epoch: this.#transcriptEpoch, generation: record.bodyGeneration, revision: record.bodyRevision, sequence } } }
      }
    }
    for (const broadcast of this.#broadcasters) {
      try {
        broadcast(notification)
      } catch {
        // A broken socket must not stop the others from being served.
      }
    }
  }
}

/**
 * How long a busy conversation's refusal will wait to name the account holding
 * it. Short on purpose: the name is an improvement to a sentence the person
 * gets either way.
 */
const ACCOUNT_NAME_DEADLINE_MS = 2_000

/**
 * One conversation, as a key — the protocol's own `sessionKey`, which is what
 * the registry and the renderer use for the same pair, so the host has one
 * spelling of "this conversation" and the separator question is answered once.
 */
/** Whether one real, absolute path is the same as another or nested inside it. */
const isInside = (path: string, base: string): boolean => path === base || path.startsWith(base.endsWith(sep) ? base : base + sep)

/** What a hold says of limits set on a conversation that has no agent running: there is nothing to read them back from. */
const NO_AGENT_TO_HOLD_ON = 'This conversation has no agent running to hold them on.'

/** What a set of limits answers when the conversation no longer has the handle it waited on: it is to wait on the handle it has. */
const MOVED = Symbol('the conversation has another handle now')

/** Whether two write lists name the same folders: both unlimited, or each holding what the other holds. */
const sameFolders = (a: CapabilityGrant['write'], b: CapabilityGrant['write']): boolean =>
  a === 'any' || b === 'any' ? a === b : a.every((root) => b.includes(root)) && b.every((root) => a.includes(root))

/**
 * Whether a patch of a conversation's settings moves its folders, against the folders it has now. Naming the folders as they stand
 * moves none; naming others does, and so does anything that cannot be compared: a patch is any JSON a caller sends, and what is not
 * shown to be the same is not the same. The working folder is compared as the desk compares one folder with another (`samePath`), and
 * a list is compared as the set it is. Settings that cannot be read leave nothing to compare with, so what names a folder then moves
 * one.
 */
const movesFolders = (patch: Readonly<Record<string, unknown>>, now: { readonly cwd: string; readonly workspaceRoots?: readonly string[] | undefined } | undefined): boolean => {
  const names = (key: 'cwd' | 'workspaceRoots') => Object.hasOwn(patch, key)
  if (!names('cwd') && !names('workspaceRoots')) return false
  if (now === undefined) return true
  if (names('cwd') && !(typeof patch['cwd'] === 'string' && samePath(patch['cwd'], now.cwd))) return true
  if (!names('workspaceRoots')) return false
  const roots = patch['workspaceRoots']
  return !(Array.isArray(roots) && roots.every((root): root is string => typeof root === 'string') && now.workspaceRoots !== undefined && sameFolders(roots, now.workspaceRoots))
}

/**
 * The limits a conversation leaves a helper that is held to it, from what it resolved to, or null when it leaves none. A
 * conversation nothing stored a limit for leaves nothing, whatever it was opened with: a ceiling a Seat, a Flow seat or a consult
 * was opened with was never written down, and writing it down for its helpers would store a limit where nothing was. One that
 * cannot be read to its top leaves the narrowest limits there are, as that is how everything else reads what it cannot read. And
 * limits that narrow nothing are no limits to leave.
 */
const limitsLeftToHelpers = (held: GrantResolution): CapabilityGrant | null => {
  const grant = held.kind === 'pending' ? UNREADABLE_GRANT : held.kind === 'grant' && held.stored ? held.grant : null
  return grant !== null && isNarrowed(grant) ? grant : null
}

/** The SQLite joins use the stored spellings, including a native cwd and its captured physical path. */
const collectIndexFolderKeys = (rows: readonly SessionSummary[], keys = new Set<string>()): Set<string> => {
  for (const row of rows) {
    keys.add(row.cwd)
    if (row.folderBinding) keys.add(row.folderBinding.path)
  }
  return keys
}

const recordKey = (record: SessionRecord): string => sessionKey(record.runtime, record.session.id)

const isRuntimeDown = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  // A program that was found and would not run (`unreadable`, `spawnFailed`) is down, like one that is missing.
  return error.code === 'notRunning' || error.code === 'notInstalled' || error.code === 'unreadable' || error.code === 'spawnFailed'
}

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** A backup's own `id` field, whatever shape it turns out to be — never trusted to be the string it claims. */
const backupCopyId = (copy: unknown): unknown =>
  typeof copy === 'object' && copy !== null && 'id' in copy ? (copy as { id: unknown }).id : null

/** The most a logged id is ever allowed to cost, quotes and all. */
const LOGGED_ID_LIMIT = 140

/**
 * A backup's own id, safe to put in a log: quoted like any other logged
 * value, and capped — nothing here says a stranger's string is short,
 * printable, or even a string at all.
 *
 * The *raw* text is capped first, not the quoted text: a control character or
 * anything else JSON expands to several characters (a NUL becomes six
 * characters, U+0000 spelled out) is exactly why a cap taken before quoting
 * could smuggle a short raw string past it — but a cap taken by slicing the
 * already-quoted text at a raw character position can itself land inside one
 * of those six characters, leaving `\u00` with nothing after it, or between
 * the two UTF-16 halves of an astral character's surrogate pair, which
 * `JSON.stringify` leaves unescaped and so gives no mark of where it is safe
 * to cut. Both are avoided the same way: find the longest prefix of the raw
 * text, whole code points only, whose own quoted form still fits the cap
 * once the ellipsis this appends is counted — then quote only that prefix.
 * An escape or a surrogate pair is then always either whole or entirely
 * behind the cut, never half of either.
 */
const loggedId = (id: unknown): string => {
  const text = typeof id === 'string' ? id : String(id)
  const whole = JSON.stringify(text)
  if (whole.length <= LOGGED_ID_LIMIT) return whole
  // The prefix's own quoted form may cost this much: its closing quote is
  // about to be swapped for `…"`, one character longer, so one is held back
  // here to leave room for that swap.
  const budget = LOGGED_ID_LIMIT - 1
  let prefix = ''
  for (const codePoint of text) {
    const next = prefix + codePoint
    if (JSON.stringify(next).length > budget) break
    prefix = next
  }
  // The quoted prefix's own closing quote is dropped and put back after the
  // ellipsis, exactly as the un-truncated form's is by `JSON.stringify` itself.
  return `${JSON.stringify(prefix).slice(0, -1)}…"`
}

/**
 * Why a queue stopped, in the turn's own words where it has any. A person
 * reading this has to be able to tell "I pressed Stop" from "the agent fell
 * over", because the two want different next moves.
 */
const pauseReason = (turn: Turn): string => {
  if (turn.status === 'interrupted') return 'The turn was stopped.'
  return turn.error?.message ?? 'The turn did not finish.'
}

/**
 * How a turn ended, in the terms a room reports.
 *
 * A turn the runtime is about to retry has not stopped, and a turn that
 * answered before it failed has already said its piece — neither is news.
 * The classification is the adapters' own (`AgentError['code']`), so the
 * host never sniffs an error's text to decide what it was.
 */
const failureOf = (turn: Turn): TeamTurnFailure | null => {
  if (turn.status !== 'failed' && turn.status !== 'interrupted') return null
  if (turn.error?.retrying) return null
  const cause: TeamTurnFailure['cause'] =
    turn.error?.code === 'credits' || turn.error?.code === 'rateLimit'
      ? 'limit'
      : turn.error?.code === 'auth'
        ? 'auth'
        : 'stopped'
  return { cause, message: pauseReason(turn) }
}

/**
 * Whether a path is still a directory an agent could be started in.
 *
 * Kept identical in semantics to `isDirectory` in
 * `packages/adapter-acp/src/runtime.ts` so the listing-sourced fact and the
 * refusal-sourced fact cannot drift.
 */
export const isDirectory = async (path: string): Promise<boolean> => {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Worded from the runtime's own presentation, so the message is true for
 * whichever runtime was asked and never names one the host has not met.
 */

/** One conversation, as a question deadline keys it. */
const questionKey = (runtime: string, sessionId: string): string => `${runtime}\u0000${sessionId}`
const approvalKey = (runtime: string, sessionId: string, approvalId: string): string => JSON.stringify([runtime, sessionId, approvalId])

/**
 * A question and a person's answer to it, in words an agent can read: each
 * choice by the label the agent offered, anything typed as it was typed.
 * Null when nothing was chosen.
 */
export const questionWords = (
  approval: Extract<Approval, { type: 'userInput' }>,
  decision: Extract<ApprovalDecision, { type: 'answers' }>,
): { readonly question: string; readonly answer: string } | null => {
  const asked = approval.questions.map((one) => {
    const chosen = (decision.answers[one.id] ?? []).map((value) => value.trim()).filter(Boolean)
      .map((value) => one.options.find((option) => option.id === value)?.label ?? value)
    // A typed answer, after any chosen, only where the question took one.
    const typed = one.text ? decision.text?.[one.id]?.trim() : undefined
    return { question: one.question, answer: [...chosen, ...(typed ? [typed] : [])].join(', ') }
  })
  if (asked.every((one) => one.answer === '')) return null
  return {
    question: asked.map((one) => one.question).join('\n'),
    answer: asked.length === 1 ? asked[0]!.answer : asked.map((one) => `${one.question} ${one.answer || '(no answer)'}`).join('\n'),
  }
}
const splitQuestionKey = (key: string): [string, string] => {
  const at = key.indexOf('\u0000')
  return [key.slice(0, at), key.slice(at + 1)]
}

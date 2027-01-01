import type { WalkthroughAddress, WalkthroughView } from './walkthrough.js'
import type { ComputerState, ComputerSettings, ComputerPermission } from './computer.js'
import type { IosFrame, SimulatorState } from './ios.js'
import type { DeskFeatureState } from './features.js'
import type { ArtifactFacts, PluginJob, PluginJobStatus } from './plugin-jobs.js'
import type { ProjectPlugins } from './project-plugins.js'
import type { RunRecordQuery, RunRecordView } from './run-record.js'
import type { LeadStage } from './lead-stage.js'
import type { CarryOnDecision, CarryOnIncidentView, CarryOnKey } from './carry-on.js'
import type { ForgeGitEntry, ForgeRequester } from './forge.js'
import type {
  PhoneDashboard, PhoneLinkState, PhonePairing, PhoneRange, PhoneSessionsList, PhoneSessionState, PhoneTeamsList, PhoneTier,
  PhoneWorkItem, PhoneWorkSnapshot, PhoneSessionChanges, PhoneWorkThread,
} from './phone.js'
import type { LeadChatControlList, LeadRepeatControl, LeadBudgetRaise, LeadSpendLimitSet, LeadWakeLog, LeadActionInput, LeadCardDecision, LeadWindowProjection, LeadNameReceipt, LeadSettingsUpdate, LeadThreadSend, LeadSendReceipt, LeadWaitingChange, LeadChanged, LeadSchedule, LeadMemory, LeadContextFacts, LeadContextUse } from './lead.js'
import type { ConversationLoadouts } from './loadout.js'
import type { RuntimeInboxEntry } from './notices.js'
import type { SeatDoing, SeatActivityState } from './tool-activity.js'
import type { AssistantHelloAsk, AssistantMay, AssistantPermission, AssistantsState } from './assistants.js'
import type { ClientAgent, ClientAgentDetail, ClientProject, ClientRunChanges } from './client-agents.js'
import type { ClientPlugin, ClientPluginAnswer, ClientPluginDetail } from './client-plugins.js'
import type { ClientTier, ClientTopic, FlowExecutionSummary, McpStartsView } from './client-surface.js'
import type { AgentEntry, AgentEntrySelection, AgentOrigin, CeilingUpdate, MachineSeating, SeatPlan } from './agent.js'
import type { ApprovalDecision, ApprovalType } from './approval.js'
import type { CapabilityGrant, GrantView } from './grant.js'
import type {
  AgentFieldEdit,
  AuthoringDocument,
  AuthoringIssue,
  AuthoringPending,
  AuthoringSaveInput,
  AuthoringSavePreview,
  AuthoringSaveResult,
  AuthoringTarget,
  FrontDoorPreview,
  FrontDoorPreviewInput,
  PluginFlowSource,
  WritableAuthoringTarget,
} from './authoring.js'
import type {
  AgentAttachmentsView,
  AgentNotesView,
  AttachmentEditPreview,
  AttachmentReview,
  SeatAttachmentsRecord,
} from './attachments.js'
import type { CaptureHealth, ProjectProvenance, ProvenanceBackup, ProvenanceSeatDetail } from './provenance.js'
import type {
  CapabilityContribution,
  ContextImage,
  ContextSuggestion,
  ContributionKind,
  PluginApiOffer,
  PluginDescription,
  ExtensionEvent,
  PluginInstance,
  ProposedApiState,
  PluginReloadResult,
  PluginReloadState,
  PluginSource,
  ScopeQuery,
} from './capability.js'
import type { EditorDocument, EditorEvent } from './editor.js'
import type { PluginIndexState, PluginReplaces, PluginUninstalled, PluginUpdateReview, PluginUpdatesResult } from './plugin-updates.js'
import type { BoardEvidence, CeilingLevel, ProjectChecks, SeatId, SeatRecord, SessionPointer, Sha } from './evidence.js'
import type { GoalMemoryIndex, MemoryFile, MemoryResolution, MemorySnapshot } from './memory.js'
import type { FlowDryRun, FlowFile, FlowPermission, FlowRun, FlowSeat } from './flow.js'
import type {
  TriggerArmPreview, TriggerAttention, TriggerDefinition, TriggerGoalStatus, TriggerHistoryPage, TriggerPreferences,
  TriggerProjectView, TriggerSource, TriggerView,
} from './intake.js'
import type { InsightCompareQuery, InsightComparison, InsightGoalsReport, InsightOrderPreview, InsightOrderQuery, InsightQuery, InsightReport } from './insight.js'
import type {
  FlowCheckAttempts,
  FlowEntry,
  FlowExecution,
  FlowPolicy,
  FlowPreview,
  ReviewCandidate,
  FlowStartRequest,
  FlowUpdatePreview,
  FlowUpdateResult,
} from './flow-policy.js'
import type {
  GoalCitation, GoalCreateInput, GoalId, GoalReceipt, GoalSeatRequest, GoalView, Lane, WrapChoices, WrapPreview,
} from './goal.js'
import type {
  CarryFindingsInput,
  FindingDecisionAction,
  FindingDetailPage,
  FindingId,
  FindingPage,
  FindingRunView,
  FindingPublicationsView,
  FindingPublishAction,
  FindingView,
} from './findings.js'
import type {
  Library,
  LibraryDefinition,
  LibraryKind,
  LibraryIntent,
  LibraryOpResult,
  LibraryPlan,
  LibraryPlannedOp,
  LibraryUsage,
  McpTestResult,
  LibrarySourceResult,
  LibrarySkillUpdate,
} from './library.js'
import type { AgentEvent } from './events.js'
import type { BackgroundTask } from './tasks.js'
import type { ApprovalId, RuntimeId, SessionId } from './ids.js'
import type { UserContent } from './items.js'
import type { ConfigOption, OptionValue } from './options.js'
import type {
  AccountStatus,
  FileMetadata,
  WorkspaceReadFileResult,
  HookInfo,
  ListSessionsQuery,
  LoginStart,
  ImportableConfig,
  McpServer,
  ModelInfo,
  Page,
  ReviewRequest,
  RuntimeCatalog,
  RuntimePlugin,
  RuntimeHealth,
  RuntimeResources,
  RuntimeInfo,
  InstallationCheck,
  SecretReload,
  SessionDeletion,
  SkillInfo,
  TerminalSize,
  InstallInfo,
} from './runtime.js'
import type {
  ConversationLineage,
  RateLimits,
  RepoInfo,
  Session,
  SessionOptions,
  SessionQueue,
  SessionSettings,
  SessionSummary,
  WorktreeChat,
} from './session.js'
import type { Intent, PersonNotice, Plan, TeamInbound, TeamPeerInfo, TeamState } from './team.js'
import type { TriggerDecision, TriggerDecisionsPage, TriggerMode, TriggerUnconfirmedStop } from './intake.js'
import type { PhoneTriageList } from './phone.js'
import type {
  LedgerQuery,
  LedgerReport,
  PlanEntry,
  PlanRead,
  PlanReadParams,
  PlanSetInput,
  ScanProgress,
  UsageReport,
} from './usage.js'

/**
 * The browser ⇄ host protocol.
 *
 * JSON-RPC shaped, carried over a single WebSocket. Requests are client-initiated
 * only; the host pushes state exclusively as notifications, which keeps the
 * renderer free of any obligation to answer.
 */

export const PROTOCOL_VERSION = 1

// ------------------------------------------------------------------- requests

/** Persisted progress of one runtime's metadata-only history import. */
export interface HistoryImportState {
  readonly state: 'running' | 'done' | 'failed' | 'cancelled'
  readonly count: number
  readonly importedAt: number | null
  readonly lastScanAt: number
  readonly error?: string
}
export type HistorySummary = SessionSummary & { readonly hidden: boolean }

export interface FileMatch {
  readonly path: string
  readonly relativePath: string
  readonly score: number
  readonly kind?: 'file' | 'directory'
  /** Character positions in `relativePath` that matched, for highlighting. */
  readonly indices?: readonly number[]
}

/**
 * One conversation whose transcript contains the words searched for, from the
 * host's own store — which is why, unlike `session/search`, this covers every
 * agent the same way. `line` is the matching line, already trimmed and
 * clipped; `start`/`end` bound the match within it, for highlighting.
 */
export interface TranscriptHit {
  readonly summary: SessionSummary
  readonly line: string
  readonly start: number
  readonly end: number
  readonly source?: 'message' | 'tool'
}

/**
 * Everything HarnessDesk keeps for itself, as one restorable file: the agent
 * registry, the preferences, the host's transcripts, and the access limits its
 * conversations were held to. Deliberately not in it: credentials,
 * which live in the OS keystore and would not decrypt on another machine
 * anyway — a restore is followed by signing in again — and the agents' own
 * history, which belongs to each agent and never left it.
 */
export interface BackupFile {
  readonly kind: 'harnessdesk-backup'
  readonly version: 1
  readonly exportedAt: number
  readonly hostVersion: string
  readonly agents: readonly Readonly<Record<string, unknown>>[]
  readonly preferences: Readonly<Record<string, unknown>>
  /** Explicit acknowledged choices only; no launch defaults, transition intents or repair markers. */
  readonly features?: { readonly version: 1; readonly choices: { readonly lead?: boolean; readonly mobile?: boolean } }
  readonly transcripts: readonly {
    readonly runtime: string
    readonly id: string
    readonly data: unknown
  }[]
  /**
   * What the desk stores of what conversations are held to, as a list of its own: one entry for each conversation with limits of
   * its own or recorded under another. It is not part of `transcripts`, because a conversation limited before it said anything, or
   * whose body the desk no longer keeps, has no transcript and must still come back limited. Absent in a backup from before it
   * existed, and when the desk held none. Read as untrusted on restore: what cannot be read becomes the narrowest limits there are,
   * and what is read is only ever met with what the desk holds, never written over it.
   */
  readonly limits?: readonly {
    readonly runtime: string
    readonly id: string
    /** The limits the desk stored for this conversation, and whether the person set them or a fork carried them; absent when it holds none of its own. */
    readonly grant?: { readonly grant: unknown; readonly source: 'person' | 'carried' }
    /** The conversation this one was recorded under, which holds it to what that one is held to; absent when it is under none. */
    readonly parent?: { readonly runtime: string; readonly id: string }
  }[]
  /**
   * This machine's own Agents, as text files relative to each Agent folder.
   * `agents` above keeps its older meaning: entries in the runtime registry.
   * Absent in backups written before Agent folders travelled with them.
   */
  readonly agentFolders?: readonly {
    readonly id: string
    readonly files: readonly { readonly path: string; readonly text: string }[]
  }[]
  /** This machine's `seating.json`, or null when it was absent or could not be read. */
  readonly seating?: Readonly<Record<string, unknown>> | null
  /** Historical provenance only; never capture preferences or live cursors. */
  readonly provenance?: ProvenanceBackup
  /**
   * What the desk observed and every Seat it kept: each project's evidence
   * store, as the lines it holds. Never the commands this machine has approved —
   * those are this machine's alone, and no backup carries them. Absent in a
   * backup from before it existed.
   */
  readonly evidence?: readonly {
    readonly project: string
    readonly seats: readonly unknown[]
    readonly facts: readonly unknown[]
    /** Lines the exporting build could not read — a newer build's, or damaged — left out, and counted so the export says so. */
    readonly unreadable?: number
  }[]
  /** Complete Goal records and lane descriptors; the host validates these as untrusted input. */
  readonly goals?: {
    readonly version: 1
    readonly documents: readonly unknown[]
    readonly lanes: readonly Lane[]
  }
  /**
   * Retained citation snapshots, the Goal-side index that resolves them, and
   * every Seat's frozen attachment history — Task 2 and Task 3's own durable
   * state, never this machine's live gateway state, trust files or server
   * processes. Absent in a backup from before this feature existed.
   */
  readonly memory?: MemoryBackup
  /**
   * The names given to conversations whose agent keeps none (`names.json`).
   * Absent in a backup from before names travelled with it.
   */
  readonly names?: readonly { readonly runtime: string; readonly sessionId: string; readonly name: string }[]
  /**
   * The words somebody chose for a chat (`chat-names.json`), whoever keeps its name, so that a title which is these words is
   * still known for a name. They name nothing by themselves. Absent in a backup from before they travelled.
   */
  readonly chosenNames?: readonly { readonly runtime: string; readonly sessionId: string; readonly name: string }[]
  /**
   * The projects list: path, name and when each was last opened. Never the
   * folder identity or shell grant this machine measured; a restored project
   * lists its conversations and grants nothing until it is opened again.
   * Absent in a backup from before the projects list travelled with it.
   */
  readonly projects?: readonly { readonly path: string; readonly name: string; readonly lastOpenedAt: number }[]
  /**
   * What this desk keeps and could not put in the file, with the reason and what to do, in words a person reads:
   * a backup made while a file could not be read is not whole. Absent when nothing was left out. A restore says it again.
   */
  readonly missing?: readonly { readonly what: string; readonly why: string }[]
}

/**
 * Task 6's own backup sidecar: what retention keeps, portable. `objects` are
 * content-addressed exactly as `CitationArchive` files them; `indexes` are
 * one entry per Goal document that carries a `memory` field, keyed by that
 * Goal so import can fold each back into the Goal it belongs to rather than
 * guessing from the objects alone; `attachments` is every observation epoch
 * of every Seat this desk ever recorded; flattened, because
 * `SeatAttachmentsRecord` already names its own Seat and epoch.
 */
export interface MemoryBackup {
  readonly version: 1
  readonly objects: readonly { readonly key: string; readonly snapshot: MemorySnapshot }[]
  readonly indexes: readonly { readonly goal: GoalId; readonly memory: GoalMemoryIndex }[]
  readonly attachments: readonly SeatAttachmentsRecord[]
}

/**
 * What a memory restore actually did, counted after re-reading what was
 * written. `alreadyHere` is a duplicate — an object, index or attachment
 * epoch this desk already holds, byte for byte — never a reason for concern;
 * `refused` is a damaged digest, an over-limit entry or an orphan index link,
 * each counted rather than silently dropped; `failed` could not be written.
 */
export interface MemoryBackupReport {
  readonly restored: number
  readonly alreadyHere: number
  readonly refused: number
  readonly failed: number
}

/**
 * What a restore actually did, counted after re-reading what was written —
 * a number here is a verified write, not an attempted one. `skipped` is the
 * merge policy speaking: an agent already registered, or a transcript the
 * local store holds a newer copy of, is left alone.
 *
 * `agentFolders` and `seating` fold a second, different cause into the same
 * `skipped`: an entry refused outright — an id that is not safe to use, seats
 * that do not parse, a folder that named no files — rather than one merely
 * left alone because this machine already answers for it. Both counted the
 * same way because either way nothing was written, but only the refusal is a
 * fact worth a reason, and that reason is logged (`an Agent folder from a
 * backup was refused`, and likewise for a seating entry) rather than folded
 * into this count alone; a plain collision — this machine's own, never a
 * stranger's — stays quiet by design.
 */
export interface BackupReport {
  readonly agents: { readonly restored: number; readonly skipped: number }
  /** Ordinary preferences plus acknowledged feature choices that match after restoration. */
  readonly preferences: number
  readonly transcripts: { readonly restored: number; readonly skipped: number }
  readonly agentFolders: { readonly restored: number; readonly skipped: number }
  readonly seating: { readonly restored: number; readonly skipped: number }
  readonly provenance: {
    readonly restored: number
    readonly duplicate: number
    readonly refused: number
  }
  /**
   * Evidence and Seat records, counted by what became of each: `duplicate` was
   * already here; `refused` could not be read, or asked for what a backup may
   * not do here — close a Seat this desk kept, dress a conversation this desk
   * seated, stand for a project it does not belong to, or go past a limit;
   * `failed` could not be written.
   */
  readonly evidence: {
    readonly restored: number
    readonly duplicate: number
    readonly refused: number
    readonly failed: number
  }
  readonly goals?: {
    readonly restored: number
    readonly duplicate: number
    readonly conflict: number
    readonly lanesRestored: number
    readonly lanesDuplicate: number
    readonly lanesConflict: number
  }
  readonly memory?: MemoryBackupReport
  /** Conversation names added; `skipped` is a name already set here, or one that could not be read. */
  readonly names?: { readonly restored: number; readonly skipped: number }
  /** Projects added to the list; `skipped` is a project already listed, a path that is not absolute, or one past the list's cap. */
  readonly projects?: { readonly restored: number; readonly skipped: number }
  /** What the backup itself was made without (`BackupFile.missing`), as it says. Absent for a whole one. */
  readonly missing?: BackupFile['missing']
}

/**
 * One column of one file's state. A file with a change staged and another made
 * on top of it is two entries, one staged and one not, so each view finds it;
 * an unmerged file is one entry, `conflicted`, in the working tree (#31).
 */
export interface GitFileStatus {
  readonly path: string
  readonly status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted'
  readonly staged: boolean
  /**
   * A working-tree entry that is a submodule (a gitlink, mode 160000): its own repository, so a
   * "modified" one is dirty inside, which restoring it from here does not touch. Absent otherwise.
   */
  readonly submodule?: true
  /**
   * Where a file renamed in the index came from, relative to the repository's top. Set on the staged
   * entry and on the working-tree entry of the same path, so the default view can say it moved and
   * from where (#2455). Absent otherwise, and from an older host.
   */
  readonly origin?: string
}

/** An operation a commit concludes, rather than one a commit begins. */
export type GitConclusion = 'merge' | 'cherry-pick' | 'revert'

export interface GitStatus {
  /** Null before the first commit; absent only from an older host. */
  readonly headSha?: string | null
  readonly root: string
  /** Canonical directory admitted for this status request, which may be below root.
   * Maps the caller's folder spelling to Git paths without guessing aliases. */
  readonly resolvedRoot?: string
  readonly branch?: string | null
  readonly ahead: number
  readonly behind: number
  readonly files: readonly GitFileStatus[]
  /**
   * What a commit here would conclude, when one of those is underway; `null`
   * for an ordinary commit. It decides the *shape* that commit has to take
   * rather than decorating it — measured on git 2.50.1, `git commit --
   * <paths>` is refused outright while `MERGE_HEAD` or `CHERRY_PICK_HEAD`
   * exists — so a surface that offers a narrower commit needs to know.
   */
  readonly concluding?: GitConclusion | null
  /**
   * The commit a merge underway is bringing in (`MERGE_HEAD`); `null` with
   * no merge underway. With `branch`, it is the merge as it stopped, which
   * `git/mergeAbort` names — so a surface that finds a merge it did not
   * start can still offer to abort exactly that one. Absent from an older host.
   */
  readonly mergeHead?: string | null
  /** Which attempt at that merge this is (`GitStoppedMerge.attempt`); `null` with none underway. Absent from an older host. */
  readonly mergeAttempt?: string | null
}

/** One commit as the history table shows it. Times are epoch milliseconds. */
export interface GitLogCommit {
  readonly sha: string
  readonly parents: readonly string[]
  readonly subject: string
  readonly author: string
  readonly authorEmail: string
  readonly authoredAt: number
  readonly committedAt: number
  /** Decorations exactly as git words them: `HEAD -> main`, `origin/main`, `tag: v1.0`. */
  readonly refs: readonly string[]
}

export interface GitLogPage {
  readonly commits: readonly GitLogCommit[]
  /** History continues beyond this page's `skip + limit`. */
  readonly hasMore: boolean
}

/** Which commits the log walks: every ref, or just what HEAD can reach. */
export type GitLogScope = 'all' | 'head'

/** What a history search matches the query against. */
export type GitLogSearch = 'message' | 'author' | 'sha' | 'file'

export interface GitBranchRef {
  readonly name: string
  readonly sha: string
  readonly current: boolean
  readonly committedAt: number
  readonly upstream: string | null
  readonly ahead: number
  readonly behind: number
  /**
   * The upstream it tracks no longer exists: deleted on its remote and pruned
   * here — for-each-ref's `[gone]`. `ahead` and `behind` are 0 then, and say
   * nothing about it.
   */
  readonly gone: boolean
}

export interface GitRemoteRef {
  readonly remote: string
  /** The branch's name on that remote, without the remote prefix. */
  readonly name: string
  readonly sha: string
  readonly committedAt: number
}

export interface GitTagRef {
  readonly name: string
  /** The commit the tag points at — peeled, for an annotated tag. */
  readonly sha: string
  readonly at: number
}

export interface GitStashRef {
  /** The reflog name, `stash@{0}`, which is how git addresses it. */
  readonly ref: string
  readonly sha: string
  readonly message: string
  readonly at: number
}

/**
 * What a merge-like verb reports: done, or done-up-to-these-conflicts. The
 * conflicted paths are left in the working tree — the Changes surface shows
 * them, and a commit concludes the operation.
 */
export interface FlowBranchWork {
  readonly branch: string
  readonly revision: string
  readonly destination: string
  readonly base: string
}

/** A merge that is on its branch. */
export interface LandedMerge {
  readonly branch: string
  readonly commit: string
  /** Said beside the success: the person's own uncommitted changes did not go back, where they are kept, and how to get them. */
  readonly note?: string
}

export interface GitMergeOutcome {
  readonly summary: string
  readonly conflicts: readonly string[]
  /** The destination and commit observed by the completed merge itself. */
  readonly merged?: LandedMerge
  /**
   * A merge that stopped on its conflicts, as it stopped: the branch it was
   * made on and its `MERGE_HEAD`. An abort names it, so a stale button cannot
   * abort a newer merge. Absent for a revert, a cherry-pick or a stash apply.
   */
  readonly stopped?: GitStoppedMerge
}

/** One merge underway, told apart from any other: its branch and `MERGE_HEAD`, and which attempt it is. */
export interface GitStoppedMerge {
  readonly branch: string | null
  readonly mergeHead: string
  /**
   * Tells this attempt from an earlier one at the same merge — the same
   * commit into the same branch, aborted and started again — which branch
   * and `MERGE_HEAD` cannot (#2558). Opaque; `git/mergeAbort` compares it.
   * Absent from an older host, or when it could not be read.
   */
  readonly attempt?: string
}

/** How far `git/reset` unwinds: keep the work staged, keep it, or erase it. */
export type GitResetMode = 'soft' | 'mixed' | 'hard'

/**
 * One checkout of the repository, as the history pane's worktree surface
 * lists it. This is git's own view — every worktree the repository has,
 * whoever made it — where `Worktree` above is the session plane's narrower
 * one. `managed` is where the two meet: true for the disposable checkouts
 * HarnessDesk cuts for "new session in a worktree", so removing one can say
 * what it is about to take.
 */
export interface GitWorktree {
  readonly path: string
  /** The branch checked out here; null when detached or bare. */
  readonly branch: string | null
  readonly head: string | null
  readonly isMain: boolean
  /** The worktree the pane is reading the repository from. */
  readonly isCurrent: boolean
  readonly bare: boolean
  readonly detached: boolean
  /** Locked against pruning, with git's stated reason — empty when none was given. */
  readonly locked: { readonly reason: string } | null
  /** Git would drop this entry on a prune, and why — a deleted directory, usually. */
  readonly prunable: { readonly reason: string } | null
  readonly managed: boolean
  /**
   * Files with uncommitted changes, untracked included. Null when the
   * working tree could not be read at all — a prunable entry whose folder
   * is gone — which is not the same fact as a clean tree.
   */
  readonly dirty: number | null
  /**
   * An open workspace or conversation already stands on this checkout, compared
   * by real path on the host (a folder opened through `/tmp` is the one git
   * lists as `/private/tmp`). Only `git/worktrees` fills it. The pane reads it
   * to know which surviving checkout it may keep reading through.
   */
  readonly open?: boolean
}

/**
 * Everything removing a worktree would delete, and a digest of it.
 *
 * Ignored files are here because `git worktree remove` deletes them without
 * being forced: a checkout holding `.env.local` reads as clean from status
 * alone, and would be emptied without anyone being told. Directories are
 * collapsed — `node_modules/` is one line — which is both the readable
 * answer and the affordable one.
 *
 * `stateId` covers the whole inventory, not the shown slice. A removal
 * echoes it back, so work that appeared between the looking and the clicking
 * cannot be discarded on the strength of a count that is no longer true.
 */
export interface GitWorktreeInventory {
  /** Uncommitted changes, capped for the wire; `changeCount` is the truth. */
  readonly changes: readonly { readonly path: string; readonly status: string }[]
  /** Ignored files and folders, capped the same way. */
  readonly ignored: readonly string[]
  readonly changeCount: number
  readonly ignoredCount: number
  /** The commits only the worktree names, which go with it: each an id and its first line, at most twenty. Absent when there are none. */
  readonly commits?: readonly string[]
  /** How many those are, when `commits` does not name them all. */
  readonly commitCount?: number
  /** Why those could not be looked for, as the end of "because …". */
  readonly commitsUnread?: string
  /** Those in the repositories of its submodules that no branch has which was fetched, the first twenty by id, submodule and first line. */
  readonly submoduleCommits?: { readonly named: readonly string[]; readonly count: number }
  /** An initialized submodule or another repository was found inside, when discarding a kept worktree looked for one. */
  readonly holdsRepository?: boolean
  readonly stateId: string
  /** Why this checkout cannot be removed, even after confirming its files. */
  readonly removalBlocked?: string
  /** Files Git calls clean though it does not have all that is in them. The removal needs its `id` back. */
  readonly partlyInGit?: PartlyInGit
}

/** What a new worktree checks out: a fresh branch, an existing one, or a commit. */
export type GitWorktreeCheckout =
  | { readonly kind: 'new'; readonly branch: string; readonly base?: string }
  | { readonly kind: 'existing'; readonly branch: string }
  | { readonly kind: 'detach'; readonly at: string }

/** Every ref in the repository, for the history pane's rail. */
export interface GitRefsSummary {
  readonly headSha: string | null
  /** The branch HEAD is on; null when detached, or before the first commit. */
  readonly branch: string | null
  readonly branches: readonly GitBranchRef[]
  readonly remotes: readonly GitRemoteRef[]
  readonly tags: readonly GitTagRef[]
  readonly stashes: readonly GitStashRef[]
}

export interface GitCommitFile {
  readonly path: string
  /** Where a renamed file came from. */
  readonly oldPath?: string
  readonly status: GitFileStatus['status']
  /** Lines added and removed, or null for a binary file. */
  readonly added: number | null
  readonly removed: number | null
}

/** One commit opened: full message, both identities, and what it touched. */
export interface GitCommitDetail {
  readonly sha: string
  readonly parents: readonly string[]
  readonly author: string
  readonly authorEmail: string
  readonly authoredAt: number
  readonly committer: string
  readonly committedAt: number
  readonly refs: readonly string[]
  /** Subject and body, exactly as written. */
  readonly message: string
  readonly files: readonly GitCommitFile[]
}

/** One checkout of a repository. `managed` ones were created by HarnessDesk and may be removed by it. */
export interface Worktree {
  readonly path: string
  readonly branch: string | null
  readonly head: string | null
  readonly isMain: boolean
  readonly managed: boolean
  /** The conversation it was made for, archived or not. Absent when none is recorded. */
  readonly chat?: WorktreeChat
}

/** Storage reads never start an agent. Counts are logical bytes on disk. */
export interface StorageUsage {
  readonly database: { readonly bytes: number; readonly error?: string }
  /** The daily copies of the database, newest first. */
  readonly snapshots: { readonly count: number; readonly bytes: number; readonly files: readonly { readonly name: string; readonly bytes: number }[]; readonly error?: string }
  readonly cachedPreviews: { readonly count: number; readonly bytes: number }
  readonly worktrees: {
    readonly count: number
    readonly kept: number
    /** What the measured ones take together. `unmeasured` says how many are missing from it. */
    readonly bytes: number
    readonly unmeasured: number
    /** The missing ones are being measured; each one is told with `storage/usageChanged`. */
    readonly computing: boolean
    /** Each kept worktree whose size is known. */
    readonly sizes: readonly { readonly path: string; readonly bytes: number }[]
    readonly error?: string
  }
}
export interface StorageConversation { readonly runtime: RuntimeId; readonly sessionId: SessionId }
export interface StorageCandidate extends StorageConversation {
  readonly title: string | null
  readonly path: string
  readonly bytes: number
  readonly changes: WorktreeChanges
  readonly clean: boolean
}
export interface StorageCleanupPreview {
  readonly candidates: readonly StorageCandidate[]
  /** Those that cannot be offered, each with the reason in a sentence. A desk from before 0.8.0 names none. */
  readonly kept?: readonly (StorageConversation & { readonly title: string | null; readonly path: string; readonly reason: string })[]
  readonly cleanBytes: number
  readonly inventoryToken: string
}
/** A conversation that keeps a kept worktree in use. */
export interface KeptWorktreeUser {
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  readonly title: string | null
  readonly archived: boolean
  readonly runs?: RunsUnseen
}
/** A kept worktree, by a conversation it was kept for. One that several used is there for each. */
export interface StorageKeptWorktree extends StorageConversation {
  readonly title: string | null
  readonly path: string
}
export interface StorageCleanupResult {
  readonly removed: number
  readonly kept: number
  readonly freedBytes: number
  readonly refused: readonly { readonly path: string; readonly reason: string }[]
}
export interface StorageCleanupParams {
  readonly olderThanDays: 30 | 60 | 90
  readonly exclude: readonly StorageConversation[]
}

/** What a conversation nobody sees does: it works, it waits for the person's answer, or it has a message that goes out at `at`. */
export interface RunsUnseen { readonly kind: 'working' | 'waits' | 'later'; readonly at?: number }

/** What removing a worktree would lose. */
export interface WorktreeChanges {
  readonly modified: number
  readonly untracked: number
  /** Commits on the branch no upstream has. The branch is kept, so these are a note, not a loss. */
  readonly unpushedCommits: number
  readonly files: readonly string[]
  /**
   * What git ignores in the checkout — an `.env`, `node_modules/` — collapsed
   * per directory and capped for the wire; `ignoredCount` is the truth.
   *
   * Here because `git status` never counts these and both verbs that take the
   * folder delete them anyway: `git worktree remove` without `--force`, and
   * the `rm` that ends a bring-back. A checkout holding an `.env` reads as
   * clean, and that `.env` was never in git, so nothing anywhere can put it
   * back. The dialogs name these before anything moves.
   */
  readonly ignored: readonly string[]
  readonly ignoredCount: number
  /**
   * For the questions before a removal: which of `ignored` are packages or build output, where the host found nothing of
   * the person's own. It does not see everything: of `node_modules` it reads the top only. Absent when it could not
   * tell, and then nothing may be said to be made again.
   */
  readonly rebuildable?: readonly string[]
  /** How many of all `ignoredCount` those are. */
  readonly rebuildableCount?: number
  /** With `rebuildable`: files of the person's own it found inside folders of `ignored`, capped as that is. */
  readonly ownInside?: readonly string[]
  readonly ownInsideCount?: number
  /** For the questions before a removal: the commits that go with the folder, because no branch, tag or remote has them. Each is its short id and first line, at most twenty. */
  readonly commits?: readonly string[]
  /** How many those are, when `commits` does not name them all. */
  readonly commitCount?: number
  /** Why it cannot be told whether such commits go, as the end of "because …". */
  readonly commitsUnread?: string
  /** Those in the repositories of its submodules that no branch has which was fetched, the first twenty by id, submodule and first line. */
  readonly submoduleCommits?: { readonly named: readonly string[]; readonly count: number }
  /** For the questions before a removal: files Git calls clean though it does not have all that is in them. */
  readonly partlyInGit?: PartlyInGit
}

/**
 * Files Git has, but not all that is in them: a checkout would write them
 * another way (a filter that keeps a notebook's results out of the commits, a
 * rule for line ends). They cannot be committed or stashed, so a removal names
 * them and takes a yes of its own.
 */
export interface PartlyInGit {
  readonly files: readonly string[]
  /** Stands for these files as they are now. Sent back, it is the person's yes to losing that part of them, and of no other. */
  readonly id: string
}

/** The commit that a worktree on no branch is at. */
export interface WorktreeCommit {
  /** Its first ten letters. */
  readonly id: string
  /** The branch of the project that has it too, or the tag. Absent when none has. */
  readonly on?: string
  readonly tag?: true
}

/**
 * What becomes of a conversation's own worktree as the conversation is put away, as the host found it or did it.
 * `uncommitted`, `files` and `commits` are what would go with the folder; `nothingToLose` says it was read and had none.
 * With none of the four, it was not read.
 */
export interface WorktreeFate {
  /** `goes`: after Remove, once Undo has ended. `removed`: gone now. `unknown`: it could not be told. */
  readonly folder: 'stays' | 'goes' | 'removed' | 'unknown'
  /** The branch it is on; null when it is on none. */
  readonly branch: string | null
  /** Changes that are not committed. */
  readonly uncommitted?: true
  /** Files that are only there: Git does not keep them and nothing makes them again. */
  readonly files?: true
  /** Commits that no branch or tag has. */
  readonly commits?: true
  readonly nothingToLose?: true
  /** What keeps it besides what it holds: Settings › Archive, another conversation in it, or something that runs. */
  readonly why?: 'setting' | 'shared' | 'running'
  /** With `removed`: its branch was merged, and was deleted with it. */
  readonly branchDeleted?: true
  /** The folders with only a test report in them: once an archive, a delete or a wrap answers, they are in the Trash, also when the worktree stays; before that they go there with it. */
  readonly reports?: readonly string[]
}

export interface WorktreeAfterRemove extends WorktreeFate {
  /** The repository it was cut from: where its list of worktrees is. */
  readonly project: string
}

export interface SessionWorktreePreview {
  /** Present when it is on no branch. It cannot be discarded while nothing else has this commit. */
  readonly commit?: WorktreeCommit
  readonly changes: WorktreeChanges
  readonly stamp: string
  readonly holdsRepository: boolean
  /** Its folder is gone already. To discard it only takes it off the list. */
  readonly gone?: true
}

/**
 * Where a worktree's work stands against the branch the main checkout is
 * on, which is where merging it back takes it. Read by the conversation's
 * merge-back card each time a turn ends.
 */
export interface WorktreeMergeState {
  /**
   * The branch the work merges into: the one the worktree was cut from (the
   * "From" its draft showed) while it exists, otherwise the main checkout's
   * branch; null when neither names a branch.
   */
  readonly base: string | null
  /** The worktree's own branch; null when it is detached. */
  readonly branch: string | null
  /** The commit `branch` is at, and `base`'s: what all of this was read for (`WorktreeMergeSeen`). Null without one. */
  readonly tip: string | null
  readonly baseTip: string | null
  /** Commits on the worktree's branch that `base` does not have. */
  readonly ahead: number
  /** What the newest of those say in their first line, five at most. An agent can have written them. Absent with none. */
  readonly commits?: readonly string[]
  /** Commits on `base` that the worktree's branch does not have. */
  readonly behind: number
  /** Files git would report as changed or new in the worktree, conflicted ones included, a renamed one under both its names. */
  readonly uncommitted: readonly string[]
  /** A merge is underway in the worktree — `base` brought in — and a commit concludes it. */
  readonly merging: boolean
  /** That merge's `MERGE_HEAD`, which an abort names; null when none is underway. */
  readonly mergeHead: string | null
  /** Which attempt at that merge this is, which an abort names too (`GitStoppedMerge.attempt`). Null or absent when none is underway or it could not be read. */
  readonly mergeAttempt?: string | null
  /** The files that merge left in conflict; empty once they are all resolved. */
  readonly conflicts: readonly string[]
  /** What Git would say of the merge underway, for the commit that concludes it. Absent with none. */
  readonly mergeMessage?: string
  /**
   * What the person's own `git commit` would do here and the desk's commit does not: run the project's commit
   * hooks, sign. The desk runs nothing an agent could have written. Absent when that makes no difference.
   */
  readonly leavesOut?: readonly ('hooks' | 'signature')[]
  /**
   * The project's own Git hooks this work changes, where the project keeps them among its files: Git would run them,
   * as they are in this work, at the merge. The merge is refused until a person merges it themselves. Absent with none.
   */
  readonly changesHooks?: readonly string[]
  /**
   * Where the worktree's project was, when it is not there any more: moved, deleted, on a disk that is away.
   * Git can say nothing here then, so every other field is empty and nothing can be merged; the worktree's files are as they were.
   */
  readonly projectGone?: string
  /** The worktree's own folder is not there any more, and every other field is as empty. What was committed is on its branch. */
  readonly folderGone?: true
}

/**
 * What a merge-back notice was read for, sent with its press. Work that came from anywhere else since was shown to
 * nobody, so a worktree that is not at this any more is neither committed nor merged.
 */
export interface WorktreeMergeSeen {
  readonly branch: string
  readonly tip: string
  /** The merge underway that the commit would conclude; null with none. */
  readonly mergeHead: string | null
  /** Sent when the notice counted commits against `base`. */
  readonly baseTip?: string
}

/**
 * A branch a conversation's own worktree was cut on, read when no worktree
 * has it checked out any more: what archiving and removal leave behind.
 */
export interface SessionBranch {
  /** The branch's short name (`harnessdesk/…`). */
  readonly name: string
  /** The commit it points at, which a deletion must still find there. */
  readonly tip: string
  /** The main checkout's branch already has every commit on it. False when the main checkout is detached. */
  readonly merged: boolean
  /** The title of a conversation that worked on it, when one is recorded. */
  readonly conversation: string | null
}

export interface SessionBranches {
  /** The main checkout the list was read through. */
  readonly root: string
  /** The main checkout's branch, which `merged` is measured against; null when it is detached. */
  readonly base: string | null
  readonly branches: readonly SessionBranch[]
}

/**
 * What merging a worktree back did. `merged`: `base` in the main checkout
 * now has the work, as `commit`. `conflicts`: the two would not merge
 * cleanly, so the main checkout was left as it was and `base` was merged into
 * the worktree instead, where the conversation that made the work can resolve
 * it; the conflicted files are in the worktree, not the main checkout.
 */
export type WorktreeMergeBack =
  | {
      readonly kind: 'merged'
      readonly base: string
      readonly commit: string
      /** The main checkout. */
      readonly root: string
      /** Nothing was merged: `base` already had every commit. */
      readonly upToDate: boolean
      /** False when `base` is not the branch `root` has checked out, so pushing it from there is not offered. */
      readonly pushable?: boolean
      readonly summary: string
      /** As in `LandedMerge`. */
      readonly note?: string
    }
  | { readonly kind: 'conflicts'; readonly base: string; readonly conflicts: readonly string[]; readonly summary: string }

/**
 * A merge back that the person asked for ahead of the turn's end ("Let the agent resolve it"). The host keeps it and
 * makes it, whichever window is open and with none, once. `waiting`: the conversation still works. `merging`: it is
 * being made. `merged`: as `merged` says. `stopped`: nothing is merged, `reason` says why, and it waits for the person.
 * `off`: the person called it off, with anything they did in the conversation since; `reason` says what. Neither is
 * ever tried again by itself.
 */
export interface WorktreeMergeAsked {
  readonly path: string
  /** The branch it goes into, and the worktree's own, as the person was offered them. */
  readonly base: string
  readonly branch: string
  readonly phase: 'waiting' | 'merging' | 'merged' | 'stopped' | 'off'
  /** When it came to this phase (epoch ms). */
  readonly at: number
  readonly reason?: string
  /**
   * With `off`: the work it was asked for is not over, which is its turn and the messages waiting behind that. `on`: it can
   * be asked for again (`worktree/mergeAskAgain`). `stopped`: that turn was stopped, so it cannot. Absent: that
   * work is over, and a later turn has nothing to do with it.
   */
  readonly work?: 'on' | 'stopped'
  /** It is only not made because the desk closed while it waited, and no turn has begun since that the person went on with. */
  readonly restarted?: true
  readonly merged?: Extract<WorktreeMergeBack, { kind: 'merged' }>
}

/** The physical working directory captured when a folder was selected. Older records carry only its path. */
export interface WorkspaceFolderBinding {
  readonly path: string
  /** Opaque folder identity. Readers also accept the older device-prefixed form. */
  readonly identity?: string
}

/** The original selected folder can also authorize Agent definitions at its enclosing checkout. */
export interface WorkspaceSelection {
  readonly expectedFolder?: WorkspaceFolderBinding
}

export interface WorkspaceEntry {
  readonly path: string
  readonly name: string
  readonly lastOpenedAt: number
  /** `sha: null` is a repository before its first commit; absent means unread. */
  readonly git?: { readonly branch?: string | null; readonly sha?: string | null } | null
  /**
   * The repository the folder belongs to, when the host has read it. A
   * worktree opened as a workspace is still the project its main checkout
   * is, and the session list groups it there.
   */
  readonly repo?: RepoInfo | null
  /**
   * The top of the checkout this folder is in, when the host has read it —
   * a linked worktree's own top, unlike `repo.root`, which names the *main*
   * checkout on purpose (so the session list can group a worktree under the
   * project it is a checkout of). Null outside git. This is what a project
   * keeps its Agents at (`projectOf` in `methods/agents.ts`) and what the
   * roster's watch reports a change against, so a surface naming this
   * folder's project, or matching an `agent/changed` notice against it,
   * reads this rather than `repo.root`.
   */
  readonly checkoutRoot?: string | null
  /**
   * The exact physical folder when this workspace was opened, including a
   * package inside a Git checkout. A recent row can use it to revisit the
   * same folder after a symlink moves. `path` retains the spelling chosen
   * in the active workspace. Older records may lack this field.
   */
  readonly realPath?: string
  /** Host-observed directory identity for detecting another directory moved into the same path. */
  readonly folderIdentity?: string
  /** A historical folder whose directory identity is unknown needs an explicit open before project actions. */
  readonly requiresOpen?: true
  /** The person added it as a project, with Open Folder. Opening a chat or starting a Team saves its folder too, without this. */
  readonly added?: true
  /**
   * A worktree this desk made for a conversation, or a folder inside one. The entry is kept for the folder itself
   * (its identity, and a window left in it), and is never listed as a project. Worked out as it is answered, never
   * saved, so a list saved earlier says it too. A worktree the person made with git does not carry it.
   */
  readonly deskWorktree?: true
}

/**
 * Where a folder the desk knows of is now, as the disk answers (`workspace/locate`).
 *
 * `missing` is a folder the disk says is not there; `unreachable` is one this
 * account may not enter (another account's home folder, after a move to a new
 * Mac account). Neither is a Git answer, and neither is said as one. `message`
 * is the sentence to show; `found` is a folder that is plausibly the same one
 * now: the folder the desk recorded, moved to another known place, or a folder
 * at the same place under the current home. `changed` is a folder that is there
 * and is not the one that was opened (another disk, a copy put in its place):
 * nothing acts in it until the person opens it again, and `found` is what to
 * open. `unknown` is a disk that did not answer in time, which says nothing.
 */
export type FolderWhereabouts =
  | { readonly path: string; readonly state: 'present' | 'unknown' }
  | { readonly path: string; readonly state: 'missing' | 'unreachable'; readonly message: string; readonly found: string | null }
  | { readonly path: string; readonly state: 'changed'; readonly message: string; readonly found: string }

/**
 * One agent the host knows how to register without the user writing JSON.
 *
 * The catalogue is the host's: it knows which bridges shipped with this build
 * and which agent CLIs are on this machine. The renderer renders what it is
 * given — names and taglines included — so no runtime is ever named in UI
 * code, which is the same bargain `RuntimePresentation` makes.
 */
export interface AgentTemplateInfo {
  /** Names for the same installed program. The add page searches these and folds matching registry rows. */
  readonly catalogAliases?: readonly string[]
  /** The name a person knows this program by when it differs from `name` (see `RuntimePresentation.alias`). */
  readonly alias?: string
  /** Stable template key; also the runtime id a registration will get. */
  readonly key: string
  readonly name: string
  readonly brand?: string
  readonly tagline?: string
  /**
   * Whether registering this template right now would produce a working
   * agent. False comes with `reason` — a missing bridge, a CLI not on this
   * machine — because a greyed row with no sentence is a dead end.
   */
  readonly available: boolean
  readonly reason?: string
  /** Already in the registry, or the id is taken by a live runtime. */
  readonly registered: boolean
  /** The agent CLI this template drives, and whether it was found here. */
  readonly requires?: {
    readonly command: string
    readonly found: boolean
    /**
     * Whether this build carries a copy of it for this computer, which answers while none is found. Only this
     * makes "nothing to install" true: `available` says the bridge is here and does not insist on the program.
     */
    readonly carried?: boolean
    readonly installCommand?: string
    /** The copy that would answer, when one was found. */
    readonly version?: string | null
    readonly path?: string
    readonly channelLabel?: string
  }
}

/**
 * One agent from the public ACP registry, as this machine sees it.
 *
 * The registry is the protocol's own list of agents that speak ACP —
 * everything in it is addable in principle, so what the renderer needs from
 * the host is the part only the host knows: whether *this machine* can run
 * the entry, and how. `run` is the channel the host would use; `available`
 * folds in what that channel needs (a package runner on PATH, a build for
 * this platform), and false always comes with `reason`.
 */
export interface AcpRegistryAgentInfo {
  /** Presentation of the locally installed program, when it differs from the registry's. */
  readonly brand?: string
  readonly catalogAliases?: readonly string[]
  /** The name a person knows the installed program by when it differs from `name`. */
  readonly alias?: string
  /**
   * Which copy will run and why, when a program of the same vendor is also on
   * this machine and a person would expect it to be the one (`agy` beside
   * `agy_acp_server`). Said by the host; absent when there is nothing to say.
   */
  readonly runNote?: string
  /** The registry's own id; also the runtime id a registration will get. */
  readonly id: string
  readonly name: string
  readonly version: string
  readonly description?: string
  /** Where to read more — the entry's website, or its repository. */
  readonly website?: string
  readonly license?: string
  /**
   * How this machine would run it: a package runner fetches `npx`/`uvx`
   * entries on first start, `binary` means the host downloads the entry's
   * build for this platform when it is added.
   */
  readonly run: 'npx' | 'uvx' | 'binary'
  /**
   * For binary builds, how the download's integrity is checked against the
   * registry: `sha256` when the registry entry pins a digest, `none` when it
   * publishes none and the archive is downloaded unverified.
   */
  readonly integrity?: 'sha256' | 'none'
  readonly available: boolean
  readonly reason?: string
  /** Already in the agent registry, or the id is taken by a live runtime. */
  readonly registered: boolean
  /**
   * A copy of this agent already on the machine, when the host knows how to
   * look for one. Adding the entry then points at that copy and downloads
   * nothing; the registry's own build stays one click away as a fallback.
   */
  readonly installed?: {
    readonly path: string
    readonly version: string | null
    /** Completes "installed via …". */
    readonly channelLabel: string
  }
}

/** The registry as a whole: its agents, and how fresh the reading is. */
export interface AcpRegistryCatalogInfo {
  readonly agents: readonly AcpRegistryAgentInfo[]
  /** When the document was last fetched; null when it never has been. */
  readonly fetchedAt: number | null
  /** Why `agents` is empty, when it is for a reason worth telling. */
  readonly unavailable?: string
}

/**
 * What `acp/register` accepts: a known template, an entry from the public
 * ACP registry, or a command of the user's own.
 */
export interface AgentRegisterRequest {
  readonly template?: string
  /** An agent from the public ACP registry, by its registry id. */
  readonly registry?: { readonly id: string }
  readonly custom?: {
    readonly name: string
    readonly command: string
    readonly args?: readonly string[]
    readonly env?: Readonly<Record<string, string>>
    /** Derived from `name` when absent. */
    readonly id?: string
  }
}

/**
 * Every callable method with its params and result.
 *
 * Adding a method means adding one entry here; the client and server helpers are
 * both generic over this map, so a mismatch is a compile error rather than a
 * runtime 'unknown method'.
 */
/** The app account is independent of every agent account. Secrets never cross this wire. */
export interface HarnessDeskPhone {
  readonly deviceId: string
  readonly name: string
  readonly lastSeenAt: number | null
  /**
   * What this computer's own device list holds the device as, joined by its id on the host: the account's list says
   * of none which it is. Absent when this computer has no record of the device, which is then called a device and
   * never a phone.
   */
  readonly kind?: import('./phone.js').PhoneDeviceKind
}
export interface HarnessDeskAccountStatus {
  readonly status: 'signedOut' | 'pending' | 'signedIn'
  readonly account?: { readonly id?: string; readonly nickname?: string | null; readonly name: string | null; readonly email: string | null; readonly pictureUrl: string | null; readonly pictureDataUrl?: string }
  /** On signed-in status. Changes across sign-ins and host restarts. Older hosts omit it. */
  readonly signInGeneration?: string
  readonly desk: { readonly name: string; readonly reachable: boolean }
  /** `openFailed`: the desk could not open the page in a browser, so the page has to be opened another way (its link, on another device). */
  readonly pending?: { readonly userCode: string; readonly verifyUrl: string; readonly expiresAt: number; readonly openFailed?: boolean }
  readonly phones: readonly HarnessDeskPhone[]
  /** On `signedIn` only: the account service this desk talks to makes pairing codes for assistants. Absent, it did not say so, and nothing here offers one. */
  readonly assistants?: true
  readonly error?: string
  /**
   * On `signedOut` only: this desk still holds a sign-in it cannot use right now, in storage it could not open or with
   * an account it could not read yet. Absent, the desk holds none: it signed out, or the account signed it out.
   */
  readonly held?: true
  readonly recoverableStorage?: true
}

/** A Host incarnation, record generation, body revision and contiguous session notification cursor. */
export interface TranscriptWatermark {
  readonly epoch: string
  readonly generation: string
  readonly revision: number
  readonly sequence: number
}

export interface ProjectCommands {
  readonly setup: string | null
  readonly run: string | null
}

export interface ProjectCommandsRead extends ProjectCommands {
  /**
   * What the project's manifest and lockfile say a fresh worktree needs
   * (`pnpm install`, `npm ci`, …), offered while no setup is saved. Read,
   * never run. Absent once a setup is saved; null when nothing is clear.
   */
  readonly suggestedSetup?: string | null
  /**
   * What the project's manifest says runs it for looking at (`pnpm dev`,
   * `npm start`, …), offered while no run command is saved — the empty
   * Browser pane's one button. Read, never run until pressed. Absent once a
   * run command is saved; null when nothing is clear.
   */
  readonly suggestedRun?: string | null
  /**
   * The install this checkout has not had (`npm ci`, `pnpm install`, …):
   * present when its package.json declares dependencies, it has no
   * `node_modules`, and the manifests agree on the manager — the same
   * command and rules as `suggestedSetup`. The empty Browser pane then runs
   * it before the run command, on one press. Read, never run.
   */
  readonly installFirst?: string
}

/** A repository the person linked into a multi-repository project. `folder` is its name relative to the anchor, unique in the project. */
export interface ProjectRepository { readonly path: string; readonly folder: string }

/** A repository discovery saw under the anchor; `branch` is read from `.git/HEAD`, null when detached or unreadable. */
export interface FoundRepository { readonly path: string; readonly folder: string; readonly branch: string | null }

/** The repositories of one project folder, and whether the person has answered the first-open question. */
export interface ProjectRepositories {
  readonly anchor: string
  /** 'repository' when the anchor itself is a git repository; members are then always empty. */
  readonly kind: 'folder' | 'repository'
  readonly members: readonly ProjectRepository[]
  readonly found: readonly FoundRepository[]
  readonly decided: boolean
}

export type BriefMode = 'read' | 'write' | 'full'
export interface BriefRun {
  readonly run: string
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  readonly mode: BriefMode
  readonly commit?: string
}
export interface BriefRunSummary {
  readonly kind: 'brief'
  readonly id: string
  readonly team: null
  readonly flow: 'brief'
  readonly state: 'running' | 'settled' | 'stopped' | 'failed'
  readonly round: null
  readonly role: null
  readonly reason: null
  readonly startedAt: number
}

/** One open request of a task's turn, as whoever reads the task is told of it. Answering it stays the person's. */
export interface BriefRequest {
  /** The desk's own name for this one asking: handed back in `seen`, so that a wait does not end on it again. */
  readonly id: string
  readonly kind: ApprovalType
  /**
   * Only what the desk can vouch for, cut short: the program name of a single command, the paths of the files and how
   * many are not shown, the name of a tool server and its tool, or a question the agent asks itself with its choices.
   * Absent when the kind is all that is told. The person reads the details in the app.
   */
  readonly text?: string
}

export interface BriefResult extends BriefRun {
  readonly findings: readonly import('./findings.js').PlayFinding[]
  /** Null only for an observation of a turn still in progress. */
  readonly outcome: 'finished' | 'blocked' | 'asked' | 'failed' | 'timedOut' | 'stopped' | null
  /** What the turn is asking the person for while it has not ended. Absent when it asks for nothing. */
  readonly requests?: readonly BriefRequest[]
  readonly lastMessage: string | null
  readonly filesChanged: readonly string[]
  readonly servers: readonly NonNullable<BackgroundTask['server']>[]
  readonly usage?: NonNullable<Session['usage']>
  readonly error?: string
}

/**
 * Who is asking, on a phone method that needs it: the link fills both from the device it proved (`phoneDeviceRef`
 * and the paired device's own id), over anything the phone sent. Absent when the window calls the method.
 */
export interface PhoneCaller {
  readonly device?: import('./lead-presence.js').LeadDeviceRef
  readonly phone?: string
}

/**
 * What a Stop that did not come from the window answers. With neither `nothingStopped` nor `stillWorks`, what worked was
 * stopped and nothing goes on.
 */
export interface ChatStopResult {
  /** Replies wait in the queue. */
  readonly queued?: boolean
  /** There was nothing for this Stop to end: whoever asked must not say that it stopped something. */
  readonly nothingStopped?: true
  /** What still works and why, as sentences to show: a background command, a sub-agent its agent cannot stop or that has not stopped yet. */
  readonly stillWorks?: string
}

export interface HostMethods {
  'brief/start': {
    params: { readonly brief: string; readonly cwd?: string; readonly seat?: FlowSeat; readonly mode?: BriefMode
      readonly commit?: string; readonly title?: string; readonly continue?: string }
    result: BriefRun
  }
  'brief/list': { params: { readonly project?: string; readonly active?: boolean }; result: readonly BriefRunSummary[] }
  /** `nothingStopped` when the brief's turn was over and no sub-agent of its own was left to stop. */
  'brief/stop': { params: { readonly run: string }; result: BriefResult & { readonly nothingStopped?: true } }
  /** What changed in the brief's folder since it began, cut to a size a program can read. */
  'brief/changes': { params: { readonly run: string }; result: ClientRunChanges }
  /**
   * With `wait`, a request named in `seen` does not end the wait: it ends for one that is not, or when the turn
   * ends. The desk keeps nothing about who was told what, so one caller's `seen` hides nothing from another.
   */
  'brief/read': { params: { readonly run: string; readonly wait?: boolean; readonly timeoutMs?: number; readonly seen?: readonly string[] }; result: BriefResult }
  'account/status': { params: Record<string, never>; result: HarnessDeskAccountStatus }
  'account/signIn': { params: Record<string, never>; result: HarnessDeskAccountStatus }
  'account/recoverStorage': { params: Record<string, never>; result: HarnessDeskAccountStatus }
  'account/openSignIn': { params: Record<string, never>; result: HarnessDeskAccountStatus }
  'account/cancel': { params: Record<string, never>; result: HarnessDeskAccountStatus }
  'account/delete': { params: { readonly accountId?: string; readonly signInGeneration: string }; result: HarnessDeskAccountStatus }
  'account/signOut': { params: { readonly localOnly?: boolean }; result: HarnessDeskAccountStatus }
  'account/unlinkPhone': { params: { readonly deviceId: string }; result: HarnessDeskAccountStatus }
  'account/updateProfile': { params: { readonly nickname: string | null }; result: HarnessDeskAccountStatus }
  'account/renameDesk': { params: { readonly name: string }; result: HarnessDeskAccountStatus }
  'account/setReachable': { params: { readonly reachable: boolean }; result: HarnessDeskAccountStatus }


  'phone/state': { params: Record<string, never>; result: PhoneLinkState }
  /** Whether a paired phone may start a saved Flow here, and today's count. Window only: no phone method reaches it. */
  'phone/starts/get': { params: Record<string, never>; result: import('./phone.js').PhoneStartsView }
  /**
   * The switch in Settings › Mobile, and the number of starts a day. Refused with `phoneStartsStale` when `revision`
   * is not the current one: the one refusal a window answers by reading the settings again.
   */
  'phone/starts/set': {
    params: { readonly revision: number; readonly mayStart?: boolean; readonly dailyStarts?: number }
    result: import('./phone.js').PhoneStartsView
  }
  /** A new single-use pairing code, for a phone unless `kind` says otherwise. Making one retires every other live code, of any kind. */
  'phone/pairing': { params: { readonly kind?: import('./phone.js').PhoneDeviceKind }; result: PhonePairing }
  'phone/allow': { params: { readonly id: string; readonly tiers?: readonly PhoneTier[] }; result: PhoneLinkState }
  'phone/deny': { params: { readonly id: string }; result: PhoneLinkState }
  'phone/revoke': { params: { readonly device: string }; result: PhoneLinkState }
  /**
   * A paired phone removes itself: Disconnect on the phone. The phone link names the caller in `device`, and in
   * `phone` the paired id exactly as the desk holds it (`device.id` is that id made safe to show, which need not
   * match); whatever the phone sent in either is overwritten. A call without them (the window) is refused, since the
   * window has `phone/revoke`, and so is one that removes nothing. The desk closes the phone's link at once as it
   * does for any removed phone (4423), usually before this answer can arrive, and the phone takes either as done.
   */
  'phone/unpair': { params: { readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string }; result: Record<string, never> }
  // Whether this computer can notify the phone that asks while its app is closed, and why not. The link names the caller.
  'phone/alerts/read': { params: { readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string } & import('./phone.js').PhoneAlertsReport; result: import('./phone.js').PhoneAlerts }
  /**
   * The window only. `tiers` is a phone's or an assistant's whole list, which is how the person grants or takes back Use
   * apps (`screen`) on a phone. A browser is changed one thing at a time (`BrowserDeviceChange`); a list for one is refused.
   */
  'phone/device/update': { params: { readonly device: string } & ({ readonly tiers: readonly PhoneTier[] } | import('./phone.js').BrowserDeviceChange); result: PhoneLinkState }
  /** What a paired phone reads of the person's sessions: redacted rows, counts per state, newest first. */
  'phone/sessions/list': { params: { readonly state?: PhoneSessionState; readonly limit?: number; readonly cursor?: string }; result: PhoneSessionsList }
  /** What a paired phone reads of the Teams: stage, progress, workers and cost, no paths or transcripts. */
  'phone/teams/list': { params: { readonly limit?: number }; result: PhoneTeamsList }
  /** What a paired phone reads of spend and seats for a range. */
  'phone/dashboard/read': { params: { readonly range?: PhoneRange }; result: PhoneDashboard }
  // Phone cards (docs/phone-cards.md): a plugin's panels the phone app draws from data. `blockSet` is the newest set
  // the phone draws; the desk sends no block from a newer one.
  /** Every running plugin with a card for the phone, and its cards. */
  'phone/cards/list': { params: { readonly blockSet?: number }; result: import('./phone-cards.js').PhoneCardsList }
  /** One card, as the phone draws it. Refused with `cardGone` when the plugin no longer shows it. */
  'phone/cards/read': { params: { readonly plugin: string; readonly card: string; readonly blockSet?: number }; result: import('./phone-cards.js').PhoneCard }
  /** A piece of an artifact a media block on the card shows, at most `PHONE_CARD_MEDIA_PIECE_BYTES`. */
  'phone/cards/media': { params: { readonly plugin: string; readonly card: string; readonly artifact: string; readonly offset?: number; readonly length?: number }; result: import('./phone-cards.js').PhoneCardMedia }
  /** Presses a button on the card: runs its command, or answers with the question the desk asks first. */
  'phone/cards/press': { params: { readonly plugin: string; readonly card: string; readonly button: string }; result: import('./phone-cards.js').PhoneCardPress }
  /** The person's answer to that question. A yes runs the command; either is recorded. */
  'phone/cards/answer': { params: { readonly ask: string; readonly yes: boolean }; result: import('./phone-cards.js').PhoneCardAnswer }
  /**
   * The words a paired phone looks for inside the conversations it lists: the host's own transcript search, one line
   * for each conversation, redacted like a thread. Never a runtime's own history search, which reaches conversations
   * the phone does not list.
   */
  'phone/sessions/search': { params: import('./phone.js').PhoneSessionSearchParams; result: import('./phone.js').PhoneSessionSearchResult }
  /**
   * The notes plugins sent this phone (`ctx.notify`), newest first, and every plugin that may send one with whether this
   * phone muted it. The phone link names the calling phone (`phone`); a phone cannot read another's.
   */
  'phone/cards/notes': { params: { readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string }; result: import('./phone-cards.js').PhoneCardNotes }
  /** Mutes or unmutes one plugin's notes on the calling phone. Its asks are the desk's and still come. */
  'phone/cards/mute': { params: { readonly plugin: string; readonly muted: boolean; readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string }; result: { readonly muted: boolean } }
  // Signing this computer's agents in from a phone (docs/phone-sign-in.md). The link names the calling phone (`phone`),
  // and each call needs `signIn`, which no phone has until the person grants it at the desk.
  /** Every agent and whether it needs a sign-in. With `agent`, that one alone, started when that is what it takes to know. */
  'phone/signin/list': { params: { readonly agent?: string; readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string }; result: import('./phone-signin.js').PhoneSignInList }
  /** Starts the agent's own sign-in on this computer. Asked again while one is open, it answers with that one. */
  'phone/signin/start': { params: { readonly agent: string; readonly way: string; readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string }; result: import('./phone-signin.js').PhoneSignInAnswer }
  /** The code the vendor's page showed, handed to the agent's sign-in. A secret: never logged, kept or repeated. */
  'phone/signin/code': { params: { readonly id: string; readonly code: string; readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string }; result: import('./phone-signin.js').PhoneSignInAnswer }
  /** Ends a sign-in this phone started. One that is over already is answered as it ended. */
  'phone/signin/cancel': { params: { readonly id: string; readonly device?: import('./lead-presence.js').LeadDeviceRef; readonly phone?: string }; result: import('./phone-signin.js').PhoneSignInAnswer }
  /**
   * Everything a paired phone's Sessions, Teams and Dashboard tabs draw, in the shapes the phone decodes. Pushed whole
   * on the `workspace` topic when it changes. Not the window's `workspace/*` file methods: those are folders and files.
   */
  'workspace/read': { params: { refreshUsage?: boolean }; result: PhoneWorkSnapshot }
  /** Every ordinary desk session, in stable index pages, with active and archived cursors kept separate. */
  'workspace/sessions/list': {
    params: { readonly archived?: boolean; readonly cursor?: string; readonly limit?: number }
    result: { readonly items: readonly PhoneWorkItem[]; readonly nextCursor: string | null }
  }
  /**
   * Start with the desk's ordinary runtime and settings; a project is a displayed, admitted name. `permissions` sets
   * one or more of the permission controls `startDefaults.permissions` lists for the agent (option id to a listed
   * choice's value): the snapshot's for the default one, `workspace/agent/models`' for another. A high-risk choice is
   * never accepted from a phone, and from a browser none wider than the session would open on.
   */
  /**
   * `flow: 'plan'` and no `key`: an isolated Goal the person plans at the desk, as before. Any other `flow` is a saved
   * Flow's catalogue id, started as a Team run for the paired phone the link names: `key` must name that phone's live
   * `workspace/team/preview` of the same project, Flow and goal. The same key again answers the first result and
   * starts nothing. `device` and `phone` are the link's, over anything sent.
   */
  'workspace/team/start': {
    params: { readonly goal: string; readonly project: string; readonly flow: string; readonly key?: string } & PhoneCaller
    result: { readonly id: string; readonly run?: string; readonly problem?: string; readonly code?: import('./phone.js').PhoneStartRefusal }
  }
  /** The saved Flows a phone can start in one project. Read tier; nothing is weighed or spent. */
  'workspace/team/flows': { params: { readonly project: string } & PhoneCaller; result: import('./phone.js').PhoneFlowsResult }
  /** What starting this saved Flow would do. Run tier. The desk keeps the token, tied to the phone, the key and these inputs. */
  'workspace/team/preview': {
    params: { readonly project: string; readonly flow: string; readonly revision: string; readonly goal: string; readonly key: string } & PhoneCaller
    result: import('./phone.js').PhoneFlowPreviewResult
  }
  /** What became of a key this phone sent, for a start whose answer never arrived. */
  'workspace/team/receipt': { params: { readonly key: string } & PhoneCaller; result: import('./phone.js').PhoneStartReceipt }
  /**
   * A Team's latest Flow run as a phone reads it (`id` is the Team's): what it needs, its steps, and its checks and
   * reviews with the commit each was made of. Every state is derived by the host from what it recorded, and what may be
   * done to it is said for the paired device the link names. Read tier.
   * A paired browser is answered with less, cut by name: `BrowserTeamRun`.
   */
  'workspace/team/run/read': { params: { readonly id: string } & PhoneCaller; result: import('./phone.js').PhoneTeamRun }
  /** The writing seat's change against where it began, in the shape `workspace/session/changes` answers. Read tier. */
  'workspace/team/changes': { params: { readonly id: string }; result: PhoneSessionChanges }
  /**
   * Stops one Run of the Team, the one `run` names, for the paired phone the link names: never the Run the Team has
   * gone on to since. `not-running` when that Run has already ended. The same `key` again answers the same. Refused
   * when `run` is not a Run of that Team. Run tier.
   */
  'workspace/team/stop': { params: { readonly id: string; readonly run: string; readonly key: string } & PhoneCaller; result: { readonly state: 'stopped' | 'not-running' } }
  /**
   * With a `key`, a start and a message happen once for it: the same key again answers what the first came to. A
   * browser always sends one, since its link can drop with the answer on the way.
   */
  'workspace/session/start': { params: { readonly text: string; readonly images?: readonly string[]; readonly project?: string; readonly worktree?: boolean; readonly agent?: string; readonly model?: string; readonly effort?: 'low' | 'medium' | 'high' | 'extra'; readonly permissions?: Readonly<Record<string, string>>; readonly key?: string } & PhoneCaller; result: { readonly id: string; readonly problem?: string; readonly code?: import('./phone.js').PhoneActRefusal } }
  /**
   * What one agent of the snapshot's `agents` offers, asked when the person picks it: its models, and what a start on
   * it begins with, in `project` or with none. Run tier: the agent is started for it, as the window starts one that is
   * picked, once at a time, and never one that waits for a sign-in. While that takes longer than a moment the answer
   * is `loading`; the same ask again joins the read under way. No snapshot asks this.
   */
  'workspace/agent/models': { params: { readonly agent: string; readonly project?: string }; result: import('./phone.js').PhoneAgentModels }
  'workspace/session/opened': { params: { readonly id: string }; result: null }
  /** Forks a listed conversation and sends its first reply, once per paired device and key. */
  'workspace/session/continueInCopy': { params: { readonly id: string; readonly text: string; readonly images?: readonly string[]; readonly key: string } & PhoneCaller; result: { readonly id: string; readonly problem?: string; readonly code?: import('./phone.js').PhoneActRefusal } }
  'workspace/session/send': { params: { readonly id: string; readonly text: string; readonly images?: readonly string[]; readonly key?: string } & PhoneCaller; result: { readonly queued?: boolean } | import('./phone.js').PhoneActProblem }
  /**
   * Sets one of a session's permission controls, the ones its thread lists in `permissions` (option id to one listed
   * choice's value). Run tier. Only an option of the desk composer's Permissions slot, and never a choice marked
   * `risky`: a phone can make a session ask more, or ask differently, but anything that lets the agent do more without
   * asking is chosen at the desk. Goes through the desk's own `session/options/set`, so a Team seat's ceiling and a
   * switched conversation refuse it as they do on the desk. Answers `{}`; the new value arrives with the next thread read.
   */
  'workspace/session/option': { params: { readonly id: string; readonly optionId: string; readonly value: string }; result: Record<string, never> }
  /**
   * Changes a session's model, its effort, or both, to what its thread's `model` lists. Run tier; at least one of the
   * two is given. It holds from the next message, through the desk's own `session/options/set`, and both take or
   * neither does. A change of model never lets the agent do more without asking: what it loosened is put back, and
   * where that cannot be done the call is refused and the earlier model stands. The same pick again is a yes.
   */
  'workspace/session/model': { params: { readonly id: string; readonly model?: string; readonly effort?: 'low' | 'medium' | 'high' | 'extra' } & PhoneCaller; result: Record<string, never> }
  'workspace/session/rename': { params: { readonly id: string; readonly title: string }; result: HostMethods['session/setTitle']['result'] }
  'workspace/session/archive': { params: { readonly id: string; readonly archived: boolean }; result: HostMethods['session/archive']['result'] }
  'workspace/session/pin': { params: { readonly id: string; readonly pinned: boolean }; result: null }
  'workspace/session/delete': { params: { readonly id: string }; result: HostMethods['session/delete']['result'] }
  /**
   * Stops the turn that runs in a session, or the sub-agents still at work after it. `turn` is the one its thread named
   * (`PhoneWorkThread.turn` or `helpersOf`): when that turn is over by the time the desk would stop it, nothing is
   * stopped or held and the answer is `ended`, unless its own sub-agents still work and nothing newer has begun: then
   * they are stopped.
   */
  'workspace/stop': { params: { readonly id: string; readonly turn?: string }; result: ChatStopResult & { readonly ended?: true } }
  /**
   * The replies waiting in a session's queue, the ones its thread lists in `queue`: `continue` releases a held queue
   * (the head goes once nothing runs), `discard` with `reply` takes that one back, and without it throws all of them
   * away. Run tier, as a reply is; `capabilities.queue` says a desk takes it. Answers `{}`; the queue as it now stands
   * arrives with the next thread read. `rev` is the one the reply was listed with: when the reply was changed since,
   * the answer is `replyChanged` and it is neither sent nor removed.
   */
  'workspace/session/queue': { params: { readonly id: string; readonly action: 'continue' | 'discard' | 'now'; readonly reply?: string; readonly rev?: string } & PhoneCaller; result: Record<string, never> | import('./phone.js').PhoneActProblem }
  /**
   * A phone's later actions on what it is already shown (docs/phone-actions.md). `steer` adds the person's words to
   * the turn that is running, once per key, and never starts or stops one; with `turn` only to the one the thread
   * named, refused as `notRunning` when that one is over. `unread` is the opposite of `opened`.
   * `tasks` lists a session's background tasks by name, and `task/stop` stops the one that was listed.
   */
  'workspace/session/steer': { params: { readonly id: string; readonly text: string; readonly key: string; readonly turn?: string } & PhoneCaller; result: import('./phone.js').PhoneSteerResult }
  'workspace/session/unread': { params: { readonly id: string }; result: null }
  'workspace/session/tasks': { params: { readonly id: string }; result: import('./phone.js').PhoneTasksResult }
  'workspace/session/task/stop': { params: { readonly id: string; readonly task: string; readonly token: string }; result: import('./phone.js').PhoneTaskStopResult }
  /** A review's findings, to read. A check of the Team's Run again: a look at the exact command first, then the act under the same key. */
  'workspace/team/findings': { params: { readonly id: string }; result: import('./phone.js').PhoneFindingsResult }
  'workspace/team/findings/decide': {
    params: { readonly id: string; readonly stamp: string; readonly key: string; readonly back: readonly string[]; readonly dismiss: readonly string[] } & PhoneCaller
    result: import('./phone.js').PhoneFindingsDecision
  }
  'workspace/team/check/preview': { params: { readonly id: string; readonly check: string; readonly key: string } & PhoneCaller; result: import('./phone.js').PhoneCheckPreview }
  'workspace/team/check/retry': { params: { readonly id: string; readonly check: string; readonly key: string } & PhoneCaller; result: import('./phone.js').PhoneCheckRetryResult }
  /** One session's conversation for the phone: its words scrubbed, no command output, no lines of a change. */
  /** One session's change, read from its checkout rather than from what its agent reported. Read tier, as the thread is. */
  'workspace/session/changes': { params: { readonly id: string }; result: PhoneSessionChanges }
  'workspace/thread/photos': { params: { readonly id: string; readonly row: string }; result: { readonly images: readonly string[] } }
  'workspace/thread/read': { params: { readonly id: string; readonly questionOptions?: true }; result: PhoneWorkThread }
  /**
   * Answers one question card in its field order. An optional field may carry empty choices and no text.
   * For a card marked `canDecline`, `decline: true` with `answers: []` sends an explicit no-answer response.
   * The new state arrives on the `workspace` topic.
   */
  'workspace/question/answer': {
    params: { readonly session: string; readonly id: string; readonly answers: readonly { choices: readonly string[]; text?: string }[]; readonly decline?: true }
    result: Record<string, never>
  }
  /**
   * Answers one approval a session is waiting on. `scope: "session"` picks that approval's own session-scoped choice and
   * nothing wider, and only with `allow: true`. `notice` is the id of the push (`PushPlaintext.id`) whose notification
   * the person answered on: the desk then takes the answer only for the request that push was about, and an allow only
   * once and only while the request reads low risk. Answers `{}`; the new state arrives on the `workspace` topic.
   *
   * A phone's answer to one waiting approval. A deny may carry `reason`, which the desk sends after the refusal as the
   * person's next message (`declinedWithReason`); `capabilities.denyWithReason` says a desk takes one, and
   * `cancelWithReason` that it takes one where the request can only be turned down by cancelling the turn. `unsentReason`
   * means the refusal went but the reason did not, so the phone keeps the words for the person to send (#2702).
   * `expired` means the agent had stopped waiting: it was told nothing, so the request was neither allowed nor
   * declined. A reason that came with that answer went nowhere either, and `unsentReason` is there beside it.
   */
  'workspace/approval/decide': {
    params: { readonly id: string; readonly session: string; readonly allow: boolean; readonly scope?: 'once' | 'session'; readonly notice?: string; readonly reason?: string } & PhoneCaller
    result: { readonly unsentReason?: true; readonly expired?: true }
  }
  /**
   * Wraps one Team a Lead started, once the person has accepted its result and every card is finished or dropped.
   * The desk writes the receipt from the cards; anything that needs a choice is refused and stays on the desk.
   */
  'workspace/team/wrap': { params: { readonly team: string }; result: Record<string, never> }
  /** Cached account allowance without identities or vendor refreshes. */
  'lead/usage/summary': { params: Record<string, never>; result: import('./lead.js').LeadUsageSummary }
  /** Desk-wide titles and host states only; never grants cross-project transcript access. */
  'lead/desk/summary': {
    params: { readonly limit?: number }
    result: import('./lead.js').LeadDeskSummary
  }
  /** Ordinary sessions in the host-selected Lead project. Transcripts are untrusted observations. A chat's `handle` is
   * the short name the host gave it for the Lead (`web-opus-2`): unique on the desk, never moved, never given again. Every
   * `lead/chat/*` call takes it where it takes the id; the host turns it into the id before anything is decided.
   * `project` names one of the person's open projects; left out, it is the Lead's selected one. The host turns the name
   * into the project's folder the same way, and refuses a name no open project has. */
  'lead/chat/list': {
    params: { readonly cursor?: string; readonly limit?: number; readonly project?: string }
    result: { readonly items: readonly { readonly id: string; readonly handle?: string; readonly title: string; readonly state: 'running' | 'waiting' | 'idle'; readonly stage?: LeadStage; readonly updatedAt: number }[]; readonly nextCursor: string | null }
  }
  'lead/chat/read': { params: { readonly id: string }; result: PhoneWorkThread & { readonly handle?: string; readonly omittedSourceTurns: number; readonly omittedPhoneEntries: number; readonly truncated: boolean } }
  'lead/chat/start': { params: { readonly text: string; readonly commit?: string; readonly quote?: readonly string[]; readonly effectId?: string; readonly cause?: 'person' | 'automatic'; readonly agent?: string; readonly model?: string; readonly project?: string; readonly lines?: readonly import('./lead-proof.js').LeadProofAsk[]; readonly moveFrom?: string; readonly ledgerItem?: string }
    /** `project`, `agent` and `model` are the names the chat started under: `project` when it is not the selected one, the other two when one of them was asked for.
     * `unmatched` is which name fits nothing on this desk (`check`: a line names a check the project does not have): nothing started, and `problem` lists what there is. */
    result: { readonly id: string; readonly handle?: string; readonly problem?: string; readonly ledgerItem?: string; readonly account?: string; readonly project?: string; readonly agent?: string; readonly model?: string; readonly unmatched?: 'agent' | 'model' | 'check' } }
  'lead/chat/send': { params: { readonly id: string; readonly text: string; readonly effectId?: string; readonly cause?: 'person' | 'automatic'; readonly retryAt?: 'reset' }; result: { readonly queued?: boolean } }
  /** Window only. Which Lead-touched chats the person holds, and the keys of what the Lead sent. */
  'lead/chats/resetControl': { params: Record<string, never>; result: LeadChatControlList }
  'lead/chats/control': { params: Record<string, never>; result: LeadChatControlList }
  /** Window only. The person takes one chat back from the Lead; Lead sends to it are refused until handed back. */
  'lead/chat/takeOver': { params: { id: string }; result: LeadChatControlList }
  'lead/chat/handBack': { params: { id: string }; result: LeadChatControlList }

  'lead/chat/stop': { params: { readonly id: string; readonly effectId?: string }; result: ChatStopResult }
  'lead/wakes/read': { params: Record<string, never>; result: LeadWakeLog }
  'lead/thread/read': { params: Record<string, never>; result: LeadWindowProjection }
  'lead/thread/send': { params: LeadThreadSend; result: LeadSendReceipt }
  'lead/thread/waiting': { params: LeadWaitingChange; result: LeadWindowProjection }
  'lead/card/decide': { params: LeadCardDecision; result: LeadWindowProjection }
  'lead/approval/revoke': { params: { readonly id: string; readonly contractDigest: string }; result: LeadWindowProjection }
  'lead/action/perform': { params: LeadActionInput; result: LeadWindowProjection }
  'lead/mentionBudget/read': { params: Record<string, never>; result: MentionObserverBudgetView }
  'lead/mentionBudget/configure': { params: { dailyCapUsdMicros: number }; result: MentionObserverBudgetView }
  'lead/settings/read': { params: Record<string, never>; result: LeadWindowProjection }
  'lead/settings/update': { params: LeadSettingsUpdate; result: LeadWindowProjection | LeadNameReceipt }
  'lead/stop': { params: { readonly expectedRevision: number }; result: LeadWindowProjection }
  'lead/resume': { params: { readonly expectedRevision: number }; result: LeadWindowProjection }
  /** Say something to the goal's running worker mid-turn, without restarting it. */
  /** `key` and the caller are a phone's: the link fills the caller in, and one key sends the words once. The window sends neither. */
  'lead/steer': { params: { readonly text: string; readonly key?: string } & PhoneCaller; result: LeadWindowProjection }
  /** The Lead's own timetable: goals it opens when idle, and the hours it opens none. */
  'lead/repeat/control': { params: LeadRepeatControl; result: LeadSchedule }
  'lead/budget/raise': { params: LeadBudgetRaise; result: LeadWindowProjection }
  /** The person's standing money limit per goal, null for Off; it also applies to the goal in hand unless that has finished. */
  'lead/spendLimit/set': { params: LeadSpendLimitSet; result: LeadWindowProjection }
  'lead/schedule/read': { params: Record<string, never>; result: LeadSchedule }
  'lead/schedule/update': { params: { readonly schedule: LeadSchedule }; result: LeadSchedule }
  /** What the Lead keeps between goals, the person's lines and its own suggestions. */
  'lead/memory/read': { params: Record<string, never>; result: LeadMemory }
  'lead/memory/update': { params: { readonly memory: LeadMemory }; result: LeadMemory }
  /** How full the Lead's conversation is, its cache hit rate, and the summaries of its earlier parts. */
  'lead/context/read': { params: Record<string, never>; result: LeadContextFacts }
  /** Window only. Summarise the earlier conversation now, instead of when it fills; refused while the Lead is busy. */
  'lead/context/compact': { params: Record<string, never>; result: LeadContextFacts }
  /** How full the Lead's conversation is, as one figure: read by the Lead about itself and by a phone. */
  'lead/context/use': { params: Record<string, never>; result: LeadContextUse }
  'client/hello': {
    /**
     * `surface` is stated, like `client`: `mcp` says the caller serves an assistant, which the person allows on this
     * desk before anything is read. `ask` lets this hello bring that question up and wait for the answer.
     */
    params: { readonly client: { readonly name: string; readonly version: string }; readonly protocol: number; readonly pid?: number; readonly surface?: 'mcp'; readonly ask?: AssistantHelloAsk }
    result: {
      readonly protocolVersion: number
      readonly hostVersion: string
      readonly desk: { readonly home: string; readonly pid: number; readonly startedAt: number }
      readonly tiers: readonly ClientTier[]
      readonly methods: readonly string[]
      readonly runtimes: readonly { readonly id: RuntimeId; readonly name: string; readonly health: RuntimeHealth; readonly metered: boolean; readonly models?: readonly ModelInfo[] }[]
      /** For an assistant: what the person allowed it, and today's starts. */
      readonly assistant?: { readonly may: AssistantMay; readonly starts: { readonly remaining: number; readonly daily: number } }
    }
  }
  /** The agents on this desk as another program may see them: never an account's address. */
  'client/agents': { params: Record<string, never>; result: readonly ClientAgent[] }
  /** One agent, with the options new work starts with and which of them an assistant may change. */
  'client/agent': { params: { readonly runtime: RuntimeId; readonly cwd?: string }; result: ClientAgentDetail }
  /** What new work starts with. Refused whole when any part of it is the person's to choose. */
  'client/agent/set': { params: { readonly runtime: RuntimeId; readonly set: Readonly<Record<string, OptionValue>> }; result: ClientAgentDetail }
  'client/agent/signIn': { params: { readonly runtime: RuntimeId }; result: { readonly opened: true } }
  'client/projects': { params: Record<string, never>; result: readonly ClientProject[] }
  /**
   * Shows the open project a folder is in. For a folder in none, `project` is `null` and the person is asked whether to
   * add it, once; `note` says what follows, and never what else is known of the folder.
   */
  'client/project/show': { params: { readonly folder: string }; result: { readonly project: Pick<ClientProject, 'path' | 'name'> | null; readonly note?: string } }
  'client/plugins': { params: Record<string, never>; result: readonly ClientPlugin[] }
  /** One plugin, with its tools and which of them an assistant may use itself. */
  'client/plugin': { params: { readonly plugin: string }; result: ClientPluginDetail }
  /** Uses one tool of a plugin, in the named open project or the one the window has open. */
  'client/plugin/use': {
    params: { readonly plugin: string; readonly tool: string; readonly arguments: Readonly<Record<string, unknown>>; readonly project?: string }
    result: ClientPluginAnswer
  }
  'client/plugin/set': { params: { readonly plugin: string; readonly enabled: boolean }; result: ClientPluginDetail }
  /** Opens HarnessDesk's own install page with the source filled in. The person reads what the plugin asks for, and installs it or not. */
  'client/plugin/install': { params: { readonly source: string }; result: { readonly opened: true } }
  'client/subscribe': {
    params: { readonly topics: readonly ClientTopic[]; readonly scope?: { readonly team?: GoalId; readonly run?: string; readonly project?: string
      /** With `project` alone, and only on the Lead's own connection: the chats it follows in every project, not this one's. */
      readonly chats?: 'desk' } }
    result: { readonly baseline: number }
  }
  'flow/executions': {
    params: { readonly team?: GoalId; readonly project?: string; readonly active?: boolean }
    result: readonly FlowExecutionSummary[]
  }

  'provenance/commits': {
    params: { readonly root: string; readonly shas: readonly string[] }
    result: ProjectProvenance
  }
  'provenance/status': {
    params: { readonly root?: string }
    result: readonly CaptureHealth[]
  }
  'provenance/capture': {
    params: { readonly root: string; readonly enabled: boolean }
    result: CaptureHealth
  }
  'provenance/retry': {
    params: { readonly root: string }
    result: CaptureHealth
  }
  'provenance/seat': {
    params: { readonly root: string; readonly seat: string }
    result: ProvenanceSeatDetail
  }
  'lane/preferences': { params: Record<string, never>; result: import('./goal.js').LanePreferences }
  'lane/list': { params: Record<string, never>; result: readonly import('./goal.js').ListedLane[] }
  'lane/preferences/set': { params: import('./goal.js').LanePreferences; result: import('./goal.js').LanePreferences }
  'lane/release': { params: { lane: string }; result: import('./goal.js').Lane }
  'goal/list': { params: { root?: string }; result: readonly GoalView[] }
  'goal/read': { params: { goal: GoalId }; result: GoalView }
  /** Opening any Team page acknowledges its news. newsAt only requests a write; the host owns the stored seen time. */
  'goal/seen': { params: { goal: GoalId; newsAt?: number }; result: GoalView }
  'goal/create': { params: Omit<GoalCreateInput, 'origin'>; result: GoalView }
  /** The person's plain Team start admits only the project selected in the dialog. */
  'goal/start': { params: Pick<GoalCreateInput, 'root' | 'sentence' | 'checkout'> & { readonly expectedFolder?: WorkspaceFolderBinding }; result: GoalView }
  'goal/update': {
    params: { goal: GoalId; revision: number; sentence?: string; dependsOn?: readonly GoalId[] }
    result: GoalView
  }
  'goal/seat': { params: GoalSeatRequest; result: SeatRecord }
  'goal/assign': { params: { goal: GoalId; card: number; session: SessionPointer }; result: SeatRecord }
  'goal/release': { params: { goal: GoalId; seat: SeatId }; result: null }
  /** Ends the Seat's turn, then lets it go the way `goal/release` does. `goal/release` alone refuses a Seat inside a turn. */
  'goal/seat/stop': { params: { goal: GoalId; seat: SeatId }; result: null }
  'goal/preview': { params: { goal: GoalId; choices: WrapChoices }; result: WrapPreview }
  'goal/wrap': { params: { goal: GoalId; stamp: string; choices: WrapChoices }; result: GoalReceipt }
  'goal/receipt': { params: { goal: GoalId }; result: GoalReceipt | null }
  'goal/cite': { params: { goal: GoalId; citation: GoalCitation }; result: null }
  'goal/migration/ack': { params: Record<string, never>; result: null }
  /** Project memory files committed at one exact revision — never re-resolving HEAD per row. */
  'memory/list': { params: { root: string; at: Sha }; result: readonly MemoryFile[] }
  /**
   * Opens one citation's retained bytes. `citation` names its own project;
   * `root` is the caller's admitted project and must match it, so an archive
   * key or source path from another project can never be read through a
   * citation that only looks like it belongs to the one open here.
   */
  'memory/read': { params: { root: string; citation: GoalCitation }; result: MemoryResolution }

  /**
   * The findings ledger, read by a person. `finding/list`/`finding/read`
   * never expose a Seat's own read (`readForSeat` in the findings plane),
   * which is scoped through the extension protocol instead.
   */
  'finding/picture': { params: { id: string; reveal?: boolean }; result: { name: string; url: string } }
  'finding/conversation': { params: { runtime: RuntimeId; sessionId: SessionId }; result: readonly import('./findings.js').PlayFinding[] }
  'finding/play': { params: import('./findings.js').PlayDecision; result: import('./findings.js').PlayRun }
  'finding/list': {
    /** With `run`, "open" is what that run still leaves open, by the rule its steps count with (`{{findings.open}}`). */
    params: { readonly goal: GoalId; readonly cursor?: string; readonly filter?: 'all' | 'open' | 'blocking'; readonly run?: string }
    result: FindingPage
  }
  'finding/read': {
    params: { readonly goal: GoalId; readonly finding: FindingId; readonly cursor?: string }
    result: FindingDetailPage
  }
  'finding/carry': { params: CarryFindingsInput; result: readonly FindingView[] }
  'finding/publication': {
    params: { readonly goal: GoalId; readonly revision: number; readonly enabled: boolean }
    result: GoalView
  }
  'finding/run': { params: { readonly goal: GoalId; readonly run: string }; result: FindingRunView }
  'finding/decide': {
    params: {
      readonly goal: GoalId
      readonly run: string
      readonly round: number
      readonly stamp: string
      readonly action: FindingDecisionAction
      readonly reason: string
    }
    result: FindingRunView
  }
  /** A run's postings a person has to look at, and the rounds kept on the desk a backfill would post now. */
  'finding/publications': { params: { readonly goal: GoalId; readonly run: string }; result: FindingPublicationsView }
  /** Post again, skip, or backfill: every one journaled, and nothing sent before the pull request is read back. */
  'finding/publish': {
    params: { readonly goal: GoalId; readonly run: string; readonly action: FindingPublishAction }
    result: FindingPublicationsView
  }

  /**
   * Intake: what a project's committed triggers may open on this machine.
   * Every mutation is a person's — arming redeems the one-use token its own
   * preview answered, and the machine's pause and daily cap are compared on
   * the revision the window read. None of these is ever an Agent's tool, and
   * none carries an origin, a grant, a fact or a command.
   */
  'trigger/list': { params: { readonly root: string }; result: TriggerProjectView }
  'trigger/preview': { params: { readonly root: string; readonly id: string }; result: TriggerArmPreview }
  'trigger/arm': { params: { readonly root: string; readonly id: string; readonly token: string }; result: TriggerView }
  'trigger/disarm': { params: { readonly root: string; readonly id: string }; result: TriggerView }
  /**
   * A person resumes a trigger's source that stopped at a gap: it watches
   * from now, and what changed in the gap is skipped, never replayed.
   * Refused unless that source stopped at a gap.
   */
  'trigger/rebaseline': { params: { readonly root: string; readonly id: string }; result: TriggerView }
  'trigger/preferences': { params: Record<string, never>; result: TriggerPreferences }
  'trigger/preferences/set': {
    params: { readonly revision: number; readonly paused: boolean; readonly dailyUsd: number }
    result: TriggerPreferences
  }
  /** A trigger's firings, newest first, at most fifty a page. */
  'trigger/history': { params: { readonly root: string; readonly id: string; readonly cursor?: string }; result: TriggerHistoryPage }
  /** A trigger Goal's origin, budget and named waits; null for any other Goal. */
  'trigger/goal': { params: { readonly goal: GoalId }; result: TriggerGoalStatus | null }
  /** A mention trigger's triage decisions, newest first, its mode on this machine, and its threads of work. */
  'trigger/decisions': { params: { readonly root: string; readonly id: string }; result: TriggerDecisionsPage }
  /** Stored stop history for a project, independent of its current trigger definitions. */
  'trigger/stop-unconfirmed/list': { params: { readonly root: string }; result: Pick<TriggerProjectView, 'retainedStopTriggers' | 'stopHistoryFull'> }
  /** Judges one decision again, on the comment as the forge holds it now. */
  'trigger/decision/reevaluate': { params: { readonly root: string; readonly id: string; readonly decision: string }; result: TriggerDecision }
  /** Acknowledge an uncertain stop on this desktop without retrying or deleting its identity. */
  'trigger/stop-unconfirmed/review': { params: { readonly root: string; readonly id: string; readonly stop: string }; result: TriggerUnconfirmedStop }
  /** Switches an armed mention trigger between observing and acting, on this machine, until it is armed again. */
  'trigger/mode': { params: { readonly root: string; readonly id: string; readonly mode: TriggerMode }; result: TriggerDecisionsPage }

  /** Current Host wall time and an epoch stable for this Host lifetime. */
  'host/clock': { params: Record<string, never>; result: { readonly hostNowMs: number; readonly clockEpoch: string } }

  'host/hello': {
    params: { readonly clientVersion: string }
    result: {
      readonly protocolVersion: number
      readonly hostVersion: string
      /** Optional host capabilities; destinations remain absent until enabled. */
      readonly capabilities?: { readonly lead?: true; readonly phone?: true; readonly hostClock?: true }
      readonly runtimes: readonly RuntimeInfo[]
      /**
       * How this host protects a secret it is given, in words a person can
       * read: `macOS Keychain` in the desktop app, `file permissions only`
       * for a standalone host with no OS keystore behind it. The sign-in
       * page prints it rather than promising a keychain that may not be
       * there.
       */
      readonly credentialProtection: string
      /**
       * The host's home directory, so the renderer can write `~` where a path
       * would otherwise carry the machine's username.
       *
       * It arrives at the handshake because it is a fact about the process,
       * fixed for its whole life — the same class of thing as
       * `credentialProtection` above. It used to reach the window only on
       * `Library.home`, which meant a screen with no reason to scan the
       * library had no home to shorten against and printed
       * `/Users/<name>/…` in full.
       */
      readonly home: string
      /**
       * Where this desk keeps its state: `~/.harnessdesk` unless
       * `HARNESSDESK_HOME` put it elsewhere. The roster footnotes this
       * machine's Agents as `agents` in it, and an Agent's page footnotes
       * `seating.json` there — the folder actually read, never a guess.
       */
      readonly stateDir: string
      /** A successful non-empty room migration still needs acknowledgement. */
      readonly goalMigrationPending: boolean
    }
  }

  'runtime/resources': { params: Record<string, never>; result: readonly RuntimeResources[] }
  'runtime/recycle': { params: { readonly runtime: RuntimeId }; result: { readonly recycled: boolean } }
  'runtime/health': { params: { readonly runtime: RuntimeId }; result: RuntimeHealth }
  /**
   * Everything support needs and nothing they should not have: versions,
   * health, plugin state, and the recent log with secrets and home paths
   * scrubbed. The renderer offers it as a file to attach to a report.
   */
  'diagnostics/bundle': {
    params: Record<string, never>
    result: {
      readonly generatedAt: number
      readonly hostVersion: string
      readonly platform: string
      readonly runtimes: readonly {
        readonly id: RuntimeId
        readonly name: string
        readonly version: string | null
        readonly health: RuntimeHealth
      }[]
      readonly plugins: readonly {
        readonly id: string
        readonly version: string | null
        readonly state: string
      }[]
      /** Last log lines, redacted. */
      readonly log: readonly string[]
    }
  }
  /** Begin a costly or unmeasured start on intent, without waiting. */
  'runtime/warm': { params: { readonly runtime: RuntimeId }; result: null }
  /**
   * The person is back at the window, perhaps from a terminal where they
   * installed something. Reads the PATH again, and asks again the runtimes that
   * had no program they could run. Answers once the PATH is read, so what is on
   * this machine can be listed after it; the runtimes report by
   * `runtime/healthChanged`.
   */
  'runtime/lookAgain': { params: Record<string, never>; result: null }
  'runtime/models': { params: { readonly runtime: RuntimeId }; result: readonly ModelInfo[] }
  'runtime/account': { params: { readonly runtime: RuntimeId; readonly background?: boolean }; result: AccountStatus }
  'runtime/limits': { params: { readonly runtime: RuntimeId }; result: RateLimits | null }
  /**
   * Every metered account's standing, across every agent — the Usage screen's
   * one read. Cached host-side; `usage/refresh` is what forces a source to be
   * asked again.
   */
  'usage/reports': { params: Record<string, never>; result: readonly UsageReport[] }
  'usage/refresh': {
    params: { readonly runtime?: RuntimeId }
    result: readonly UsageReport[]
  }
  /** Token and cost history from the agents' own transcripts. */
  'usage/ledger': { params: LedgerQuery; result: LedgerReport }
  /** Starts a ledger scan if one is not already running; progress arrives as an event. */
  'usage/scan': { params: { readonly full?: boolean }; result: ScanProgress }
  /**
   * One account's own stored plan fee/budget, plus the one suggested public
   * price that matches its plan string, when known. Never applied on its
   * own — `usage/plan/set` is the only thing that writes one.
   */
  'usage/plan/read': { params: PlanReadParams; result: PlanRead }
  /**
   * Sets — or, given `null`, clears — one account's fee and/or budget.
   * `undefined` leaves a field as stored. The host accepts a budget on any
   * account; which accounts *offer* one — a key, a metered account, or one
   * that already has a budget stored — is a UI choice (`showBudget` in
   * `SettingsAgents.tsx`/`PlanCard.tsx`), not a rule enforced here.
   */
  'usage/plan/set': { params: PlanSetInput; result: PlanEntry }
  /**
   * Every carry-on incident still live — asked, waiting for a reset, or being
   * sent — for a window that connected late. Changes after that arrive as
   * `carryOn/changed`.
   */
  'carryOn/list': { params: Record<string, never>; result: { readonly incidents: readonly CarryOnIncidentView[] } }
  /**
   * The person's answer to an `asked` incident: switch (to `target`, or the
   * top candidate), wait for the reset, or stop. `always` writes the choice
   * as the rule at the incident's `alwaysScope`. Refused with `carryOnStale`
   * when the incident is no longer asking or the target is no longer a
   * candidate; nothing is done then.
   */
  'carryOn/decide': { params: CarryOnDecision; result: { readonly incident: CarryOnIncidentView } }
  /** Source-qualified historical usage. These reads never mutate a receipt, Goal, or source corpus. */
  'insight/goal': { params: { readonly goal: GoalId }; result: InsightReport }
  /**
   * Many Teams' `insight/goal` reports from one ledger read per project, for
   * a page that lists Teams; at most `INSIGHT_GOALS_LIMIT` per request.
   */
  'insight/goals': { params: { readonly goals: readonly GoalId[] }; result: InsightGoalsReport }
  'insight/usage': { params: InsightQuery; result: InsightReport }
  'insight/agent': { params: WorkspaceSelection & { readonly root?: string; readonly agent: string; readonly origin: AgentOrigin }; result: InsightReport }
  'insight/compare': { params: InsightCompareQuery; result: InsightComparison }
  'insight/order/preview': { params: WorkspaceSelection & InsightOrderQuery; result: InsightOrderPreview }
  'insight/order/apply': { params: { readonly stamp: string }; result: MachineSeating }
  'runtime/options': { params: { readonly runtime: RuntimeId }; result: readonly ConfigOption[] }
  /**
   * Re-asks a runtime what it offers, now — see `AgentRuntime.refreshCatalog`
   * — after first checking whether its binary changed. The new draft options
   * arrive through `catalog/changed`, not in this result.
   */
  'runtime/refreshCatalog': {
    params: {
      readonly runtime: RuntimeId
      /** Nobody pressed anything, as when a window comes back: only an agent in use is asked, and none is started. */
      readonly background?: boolean
      /** The person's answer to `anyway` in an earlier result: restart it though something runs in the background. */
      readonly anyway?: boolean
    }
    result: {
      readonly checkedAt: number
      readonly installation: InstallationCheck | null
      /**
       * Whether the runtime actually re-read. False is an ordinary answer,
       * not an error: an agent that refreshes by restarting declines while a
       * turn is in flight. The result used to carry only `checkedAt`, so a
       * caller could not tell a refresh from a polite refusal — and the
       * library's own "have it look again" reported the refusal as success.
       */
      readonly refreshed: boolean
      /** Why it did not, when it did not. A sentence to show a person. */
      readonly reason?: string
      /** Only background work stood in the way: ask the person, and send `anyway` if they say so. */
      readonly anyway?: true
    }
  }
  /**
   * What a new session in `cwd` would start with. `[]` when the runtime cannot
   * say — the composer then has no pre-session controls, which is the truthful
   * rendering of a backend that only declares options once a session exists.
   */
  'runtime/sessionDefaults': {
    params: {
      readonly runtime: RuntimeId
      readonly cwd?: string
      /**
       * Values the user has already picked for the next session. The runtime
       * re-declares the whole list with these applied — the same constraint
       * model live sessions use, so a choice that narrows another option
       * (a model narrowing its reasoning levels) narrows it here too.
       */
      readonly values?: Readonly<Record<string, OptionValue>>
      /**
       * Read the project's new-session defaults without the shared draft's
       * sticky picks (a Composer or Settings choice already applied). For a
       * display of what a session started with no picks would begin with.
       */
      readonly fresh?: boolean
      /**
       * Read for a conversation the person is starting now. An agent that
       * last said it needs a sign-in is asked again: they may have signed in
       * somewhere else since.
       */
      readonly starting?: boolean
    }
    result: readonly ConfigOption[]
  }
  'runtime/options/set': {
    params: { readonly runtime: RuntimeId; readonly optionId: string; readonly value: OptionValue }
    result: null
  }
  'runtime/skills': {
    params: { readonly runtime: RuntimeId; readonly cwd?: string }
    result: readonly SkillInfo[]
  }
  'runtime/skills/setEnabled': {
    params: {
      readonly runtime: RuntimeId
      readonly name: string
      readonly path?: string | null
      readonly enabled: boolean
    }
    result: null
  }
  /** Read one bounded file from a fetched skill before acknowledging its files. */
  /** Explicit ref-only check; never fetches objects or writes an installed skill. */
  'library/sources/check': {
    params: { readonly names?: readonly string[] }
    result: readonly LibrarySkillUpdate[]
  }

  'library/source/file': {
    params: { readonly sourcePath: string; readonly path: string }
    result: { readonly path: string; readonly bytes: number; readonly text: string | null; readonly truncated: boolean }
  }
  /** Fetch public repository skill bytes at one resolved commit into the host's cache. */
  'library/source/fetch': {
    params: { readonly url: string; readonly ref?: string; readonly path?: string }
    result: LibrarySourceResult
  }

  /**
   * The library: every skill and MCP server on this machine, and which agents
   * can see each one. Assembled per call rather than cached — it reads the
   * disk and asks each running runtime what it loaded, and both change under
   * the app without telling it.
   */
  'library/read': {
    params: { readonly cwd?: string }
    result: Library
  }
  /**
   * One entry's definition, read from one of its copies: the `SKILL.md` text
   * and the files beside it in the bundle. What makes the library a page
   * about skills rather than a page about paths — nothing else on this wire
   * can tell you what a skill actually says.
   *
   * Read-only, and confined host-side to the same roots the write path is
   * confined to. `path` arrives from the renderer, which read it out of a
   * `LibraryEntry.copies`, but it crossed a socket to get here and is
   * re-checked rather than trusted. Answers null when the path is outside
   * those roots or holds no definition.
   */
  'library/definition': {
    params: { readonly kind: LibraryKind; readonly name: string; readonly path: string; readonly cwd?: string }
    result: LibraryDefinition | null
  }
  /**
   * How often each skill actually fired, counted from the conversations this
   * desk stores. The first call walks every transcript and is slow in
   * proportion; every call after reads a cache and re-parses only what
   * changed on disk.
   */
  'library/usage': {
    params: Record<string, never>
    result: LibraryUsage
  }
  /**
   * The write path's first half: intents in, previewed operations out, and
   * nothing on disk touched. Every operation carries the exact content it
   * would write, a unified diff, and a digest of the target as the plan saw
   * it — the evidence a person confirms before anything is allowed to act.
   */
  'library/plan': {
    params: { readonly cwd?: string; readonly intents: readonly LibraryIntent[] }
    result: LibraryPlan
  }
  /**
   * The second half: the planned operations back verbatim, performed one by
   * one with a per-op result — one failure never aborts the rest. The host
   * re-checks every target (inside a known root, not read-only, unchanged
   * since the plan's digest) before writing, and every write lands in the
   * audit log.
   */
  'library/apply': {
    params: { readonly cwd?: string; readonly ops: readonly LibraryPlannedOp[] }
    result: readonly LibraryOpResult[]
  }
  /**
   * Start one declared MCP server, or reach its URL, and ask it
   * `initialize` and `tools/list`; then stop it. Only on a person's click.
   * The renderer names a declaration (`path` is a copy's file, re-checked
   * against the location table), never a command: the host reads the
   * command, variables, URL and headers from that file itself. A server
   * declared in a project's own file answers `confirm` until `confirmed`
   * carries the keyed digest of the target and every desk environment name
   * the person was shown. Reference values stay in the host.
   */
  'library/mcp/test': {
    params: { readonly name: string; readonly path: string; readonly cwd?: string; readonly confirmed?: string }
    result: McpTestResult
  }
  'runtime/hooks': {
    params: { readonly runtime: RuntimeId; readonly cwd?: string }
    result: readonly HookInfo[]
  }
  'session/goal': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly objective: string | null }
    result: null
  }
  /**
   * The commit a review of this conversation's work starts from: the one HEAD
   * pointed at when its first message went out (`recorded`), what the agent
   * reported (`agent`), or, for a conversation with neither, where its
   * worktree branched from the checkout it was cut from (`merge-base`). `sha`
   * is null, source `none`, only when the host can tell none of these.
   */
  'session/reviewBase': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: { readonly sha: string | null; readonly source: 'recorded' | 'agent' | 'merge-base' | 'none'
      /**
       * In a worktree of the desk's with a branch to merge into (`into`), where the two last met. From there to HEAD is
       * what the merge would bring: not what came in from that branch or is in it already, and with what other
       * conversations committed there. So it is for a merge, and `sha` for what this conversation did.
       */
      readonly met?: { readonly sha: string; readonly into: string } }
  }
  /**
   * What a review of a conversation can be narrowed to, as far as it is quick to
   * say: no file is read for it. `commits` were made in its folder since it
   * began, newest first, never what a merge, a pull or a rebase brought in;
   * `shared` says that others may have made some of them. `head` is the commit
   * the folder is on, and `rewritten` that the one the conversation began on is
   * not behind it any more, so nothing can be measured from there. `started`
   * says whether that beginning is known, and `marked` whether there is a
   * message `session/reviewSince` can measure from.
   */
  'session/reviewParts': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: {
      readonly head: string | null
      readonly started: boolean
      readonly marked: boolean
      readonly commits: readonly { readonly sha: string; readonly subject: string }[]
      readonly rewritten: boolean
      readonly shared: boolean
    }
  }
  /**
   * What is new since the person's last message, committed or not, which costs
   * what a status costs. `since` is null when nothing is, or no message was
   * marked; `mixed` when other work came in that cannot be told from it;
   * `unsure` when edits from before the message can be among it. `message` is
   * another value for another message: the moment it was sent. `merged` is what
   * was brought in since and is left out: the branch where its name is known, and
   * the merge commit where there is one.
   *
   * `after` is the message a page saw last. When others went since, `answers` has
   * what was new after each of them until the next (`until`), oldest first, for
   * the last few; `whole` is false where some files of that next moment were in
   * doubt, and those are in what came after it.
   */
  'session/reviewSince': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly after?: number }
    result: {
      readonly message: number | null
      readonly since: { readonly state: 'new'; readonly diff: string; readonly unsure: boolean } | { readonly state: 'mixed' } | null
      readonly merged: readonly { readonly sha: string | null; readonly name: string | null }[]
      readonly answers: readonly {
        readonly message: number
        readonly until: number
        readonly whole: boolean
        readonly since: { readonly state: 'new'; readonly diff: string; readonly unsure: boolean } | { readonly state: 'mixed' } | null
        readonly merged: readonly { readonly sha: string | null; readonly name: string | null }[]
      }[]
    }
  }
  /**
   * What is known of one commit against this conversation: made in its folder
   * since it began (`own`, merged by now or not), there before it began
   * (`before`), made elsewhere and brought in (`came-in`), or not on the branch
   * the folder is on (`gone`: replaced, or another branch's). Null when none of
   * these can be told.
   */
  'session/reviewCommit': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly sha: string }
    result: { readonly standing: 'own' | 'before' | 'came-in' | 'gone' | null }
  }
  /**
   * Starts one of the `signInMethods` the account status declared. The renderer
   * opens whatever comes back; completion arrives as an `account/loginCompleted`
   * event rather than a result, because the flow finishes in another application.
   */
  /**
   * The credential broker. Values travel exactly one way: in. `list` returns
   * references and names; nothing on this wire ever returns a stored value,
   * which is what keeps the renderer unable to read a secret even if it is
   * compromised. Resolution happens host-side, feeding the loopback gateway.
   */
  /**
   * The cross-agent audit log. One question it answers: what did the
   * agents do in this repository this week, whichever vendor made them.
   */
  'audit/query': {
    params: { readonly root?: string; readonly sinceDays?: number }
    result: readonly {
      readonly at: number
      readonly runtime: RuntimeId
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
      readonly backupPath?: string
      readonly detail?: string
    }[]
  }

  'credentials/list': {
    params: Record<string, never>
    result: readonly {
      readonly ref: string
      readonly name: string
      readonly createdAt: number
      /**
       * What this key belongs to. An agent's sign-in and a gateway account's
       * endpoint have doors of their own; `endpoint` is a key the endpoint
       * dialog stored, the only kind Settings lists and offers to remove.
       * `null` is a key nothing here can name — a kind of writer a newer host
       * recorded, or a gateway account's key whose account is gone — and is
       * listed nowhere.
       *
       * A mark rather than an absence. Settings used to list what nobody
       * claimed, and that was answered wrongly twice: an agent's key drew as
       * an orphan with a Remove beside it, and then so did a gateway
       * account's. A writer names itself when it stores a key now, so a new
       * one reads as nobody's rather than as an endpoint's.
       */
      readonly owner:
        | { readonly kind: 'agent' | 'gateway'; readonly of: string }
        | { readonly kind: 'endpoint' }
        | null
    }[]
  }
  'credentials/store': {
    params: { readonly name: string; readonly value: string }
    result: { readonly ref: string }
  }
  'credentials/delete': { params: { readonly ref: string }; result: null }
  /**
   * An agent that authenticates with a pasted secret. The value goes straight
   * to the broker and into the agent's environment at spawn; it is never
   * returned, never logged, and never reaches the renderer again.
   */
  /**
   * Store, replace, or remove the secret an `apiKey` sign-in method names.
   * The value goes to the credential broker and is never returned.
   *
   * `applied` is what the agent knows now: `restarted` means it is running
   * with the new value, `busy` that work prevented a restart, and `deferred`
   * that no restart was made while it was not ready. In the latter two cases
   * a later start can pick up the value. The shell says which, because "saved" alone
   * let a user store a key and watch the next turn fail for the lack of it.
   */
  'runtime/apiKey/store': {
    params: { readonly runtime: RuntimeId; readonly methodId: string; readonly value: string }
    /** `waits` comes with `busy`: what the change waits for and when it holds, as a sentence. */
    result: { readonly applied: SecretReload; readonly waits?: string }
  }
  'runtime/apiKey/clear': {
    params: { readonly runtime: RuntimeId; readonly methodId: string }
    result: { readonly applied: SecretReload; readonly waits?: string }
  }

  /**
   * Model routes: run a backend's conversations against another endpoint.
   * A route names a credential by reference; whether a backend can use it is
   * answered per runtime (`usable` with a reason when not), so the UI greys
   * rather than hides.
   */
  'routes/list': {
    params: { readonly runtime?: RuntimeId }
    result: readonly {
      readonly id: string
      readonly name: string
      readonly endpoint: string
      readonly wireProtocol: string
      readonly credentialRef: string
      readonly model?: string
      /** Present when a runtime was named: can that backend speak this route? */
      readonly usable?: boolean
      readonly reason?: string
    }[]
  }
  'routes/save': {
    params: {
      readonly id?: string
      readonly name: string
      readonly endpoint: string
      readonly wireProtocol: string
      readonly credentialRef: string
      readonly model?: string
    }
    result: { readonly id: string }
  }
  'routes/delete': { params: { readonly id: string }; result: null }

  'runtime/login': {
    params: { readonly runtime: RuntimeId; readonly method: string }
    result: LoginStart
  }
  'runtime/login/cancel': {
    params: { readonly runtime: RuntimeId; readonly loginId: string }
    result: null
  }
  /**
   * The code a sign-in asked to have pasted — see `AgentRuntime.submitLoginCode`.
   * A secret travelling one way, like a stored key: nothing on this wire ever
   * hands it back, and no answer or error repeats it. The outcome is the
   * flow's `account/loginCompleted`, as for every other way it ends.
   */
  'runtime/login/code': {
    params: { readonly runtime: RuntimeId; readonly loginId: string; readonly code: string }
    result: null
  }
  'runtime/logout': { params: { readonly runtime: RuntimeId }; result: null }
  /**
   * One more account of the same agent.
   *
   * Adding is separate from signing in because the two can fail differently:
   * this makes the credential home and registers the runtime that will own it,
   * and `runtime/login` on the id it returns is what puts an identity in it. A
   * slot nobody finished signing into is a visible empty row, which is a
   * better answer than a sign-in that silently replaced the last one.
   */
  'runtime/account/add': {
    params: {
      readonly runtime: RuntimeId
      /**
       * Makes the new account a **gateway account**: same agent, same models,
       * billed to this endpoint's key instead of the vendor plan the primary
       * signs into. `runtime/login` is then not needed and not offered — the
       * key *is* the sign-in, and it goes to the credential broker on the way
       * past, never to the agent's environment or its home.
       */
      readonly gateway?: {
        readonly name: string
        readonly endpoint: string
        readonly apiKey: string
      }
      /**
       * What to call the new account on screen.
       *
       * Used by an agent whose account cannot be named from its credential:
       * the desk reads that an Antigravity row is signed in to "a Google
       * account" and no more, so the person's own name for it is the only
       * thing that tells two of them apart. Ignored by an agent that can
       * answer for itself — Codex names its accounts from `auth.json`.
       */
      readonly name?: string
    }
    result: { readonly runtime: RuntimeId; readonly info: RuntimeInfo }
  }
  /** Signs the account out, stops it, and forgets its credential home. */
  'runtime/account/remove': { params: { readonly runtime: RuntimeId }; result: null }

  /** On-request metadata imports and retained preview bodies. */
  'history/import': { params: { readonly runtime: RuntimeId }; result: null }
  'history/cancel': { params: { readonly runtime: RuntimeId }; result: null }
  'history/status': { params: { readonly runtime: RuntimeId }; result: HistoryImportState | null }
  'history/removeImported': { params: { readonly runtime: RuntimeId }; result: { readonly removed: number } }
  'storage/usage': { params: Record<string, never>; result: StorageUsage }
  /** Every kept worktree `storage/usage` counts, also of a conversation that is gone or of an agent that is not on the desk now. */
  'storage/kept': { params: Record<string, never>; result: readonly StorageKeptWorktree[] }
  /** How many folders of worktrees that are gone still have files to delete. */
  'storage/deletionsWaiting': { params: Record<string, never>; result: number }
  'storage/cleanupPreview': { params: StorageCleanupParams; result: StorageCleanupPreview }
  'storage/cleanup': { params: StorageCleanupParams & { readonly includeDirty: boolean; readonly inventoryToken: string }; result: StorageCleanupResult }
  'history/clearCached': { params: Record<string, never>; result: { readonly count: number; readonly bytes: number } }
  'history/list': {
    params: { readonly runtimes?: readonly RuntimeId[]; readonly repoRoot?: string; readonly query?: string;
      readonly includeHidden?: boolean; readonly cursor?: string; readonly pageSize?: number }
    result: Page<HistorySummary>
  }
  /** The desk's sidebar metadata, without starting or consulting an agent. */
  'session/index': {
    params: { readonly cursor?: string; readonly pageSize?: number; readonly archived?: 'exclude' | 'only'; readonly runtimes?: readonly RuntimeId[]; readonly includeTeamSeats?: boolean }
    result: Page<SessionSummary>
  }
  /**
   * Whether any of the person's conversations has finished a turn on this
   * desk (#2553): every retained row, archived or not, whichever runtime it
   * was on — a runtime since unregistered included, which `session/index`
   * leaves out. The first-run welcome asks this, so a worked desk never
   * looks new.
   */
  'session/deskWorked': { params: Record<string, never>; result: boolean }
  'session/list': {
    params: { readonly runtime: RuntimeId } & ListSessionsQuery
    result: Page<SessionSummary>
  }
  'session/search': {
    params: { readonly runtime: RuntimeId; readonly query: string }
    result: Page<SessionSummary>
  }
  /**
   * Content search across every agent's stored transcripts at once — the
   * host's record of what it watched, not any runtime's own history search.
   * A session never opened in HarnessDesk has no transcript here and cannot
   * match, which is what the palette wants: a chat only its agent keeps is
   * found in Imported. `session/search` asks one runtime for those as well, and
   * only older windows still call it.
   */
  'transcripts/search': {
    params: { readonly query: string; readonly includeTools?: boolean }
    result: readonly TranscriptHit[]
  }
  /**
   * The same search, with a flag when the deadline or result limit leaves more to look through, and the
   * conversations whose name matches, however far down `session/index` they are. `named` lists what that
   * index would — nothing archived or removed, nor in a Team unless asked — an exact name first. A host
   * without it sends none.
   */
  'transcripts/searchPage': {
    params: HostMethods['transcripts/search']['params'] & {
      /** Match names alone and read no text, as the sidebar's filter does. */
      readonly namesOnly?: boolean
      /** Name a Team's conversations too, each with its `teamId`. An older host leaves them out. */
      readonly includeTeamSeats?: boolean
    }
    result: { readonly hits: readonly TranscriptHit[]; readonly named?: readonly SessionSummary[]; readonly complete: boolean }
  }
  /** The backup file, assembled host-side. See `BackupFile` for what is in it. */
  'backup/export': {
    params: Record<string, never>
    result: BackupFile
  }
  /**
   * Restores a backup additively: nothing local is deleted, existing agents
   * and newer transcripts are skipped, preferences take the file's values.
   * The report counts only writes that were read back and matched.
   */
  'backup/import': {
    params: { readonly backup: unknown }
    result: BackupReport
  }
  /** One ordered piece of a large backup. Only the last piece returns a restore report. */
  'backup/importChunk': {
    params: { readonly upload: string; readonly offset: number; readonly length: number; readonly text: string }
    result: BackupReport | null
  }
  'session/loadout': {
    params: { readonly session: string; readonly runtime?: RuntimeId }
    result: ConversationLoadouts
  }
  /** A verified storage fact, not permission for a renderer to unload without event fencing. */
  'session/prepare-eviction': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly identity: string }
    result: { readonly epoch: string; readonly generation: string; readonly revision: number; readonly sequence?: number; readonly identity: string } | null
  }
  /** Null means the Host cannot currently provide an authoritative fenced full body. */
  'session/cache-snapshot': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: { readonly session: Session; readonly watermark: TranscriptWatermark; readonly identity: string } | null
  }
  /** Resolve any native segment to its conversation. Ordinary single-session chats have no record. */
  'session/conversation': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: ConversationLineage | null
  }
  /** Fetch one immutable context body only when the person inspects its marker. */
  'session/handoffText': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: string | null
  }
  'session/switchAgent': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly targetRuntime: RuntimeId; readonly attemptId: string }
    result: ConversationLineage
  }
  /** Explicit recovery only. Neither decision creates a chat or resends a message. */
  'session/switchRecovery': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId } & (
      | { readonly action: 'releaseAllocation'; readonly attemptId: string }
      | { readonly action: 'skipHandoff' }
    )
    result: ConversationLineage | null
  }
  /**
   * A conversation's messages. Reading takes nothing out of the archive. With
   * `reopen`, a person went back to it: an archived one is listed again, with
   * the worktree its archive removed. `keptArchived` says it is still archived,
   * as one is whose worktree cannot come back; `worktreeWarning` then says why.
   */
  'session/read': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly reopen?: true }
    result: Session & { readonly keptArchived?: true }
  }
  /** With no cwd, the host creates a fresh directory inside its configured chats folder. */
  'session/create': {
    params: { readonly mode?: 'test'; readonly commit?: string; readonly runtime: RuntimeId; readonly options: Omit<SessionOptions, 'cwd'> & { readonly cwd?: string }; readonly expectedFolder?: WorkspaceFolderBinding; readonly start?: FirstMessageId }
    result: Session
  }
  /** Unsent first messages waiting for the person on the desk: none that is on its way for the first time. */
  'session/startRecovery/list': { params: Record<string, never>; result: readonly import('./failed-start.js').FailedStart[] }
  /**
   * Send was pressed in a new chat. From here the desk keeps the message, and counts it as work, for as long as the
   * asking window is connected or until it is handed over, saved or removed. It is shown to nobody meanwhile. The
   * requests made for it name it (`FirstMessageId`), and the desk notes what each of them made before it answers.
   */
  'session/startRecovery/begin': { params: import('./failed-start.js').FailedStart; result: null }
  /** The message did not start: it waits for the person, in every window. */
  'session/startRecovery/save': { params: import('./failed-start.js').FailedStart; result: null }
  'session/startRecovery/send': {
    params: { readonly id: string; readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: import('./failed-start.js').FailedStartDelivery
  }
  'session/startRecovery/remove': { params: { readonly id: string }; result: null }
  /** Asked before a window makes anything for a saved message, which is that window's while it is connected. */
  'session/startRecovery/claim': { params: { readonly id: string }; result: import('./failed-start.js').FailedStartClaim }
  /** Takes away what a stopped start made, and nothing that anybody else has used since: checked and removed in one go. */
  'session/startRecovery/takeBack': { params: import('./failed-start.js').StartMade; result: import('./failed-start.js').StartTakenBack }
  /**
   * `reading` says the conversation is opened to be read and nothing is asked
   * of its agent yet: a handle opened only for that is let go soon (`Host`'s
   * `readRestMs`), and the next thing that needs it opens it again. A resume
   * without it is somebody about to work there.
   */
  'session/resume': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly options?: Partial<SessionOptions>
      readonly reading?: true
    }
    result: Session & Pick<SessionSummary, 'folderGone'>
  }
  'session/fork': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly options?: Partial<SessionOptions>
    }
    result: Session
  }
  'session/opened': { params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }; result: null }
  'session/keepWaiting': { params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly quietSince: number }; result: null }
  /** Keeps a conversation's "New" mark until it is opened again: sets its open time just below its last finished turn. */
  'session/markUnread': { params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }; result: null }
  'session/pins': { params: Record<string, never>; result: readonly string[] }
  'session/pin': { params: { readonly runtime: RuntimeId; readonly sessionId: string; readonly pinned: boolean }; result: null }
  'session/archive': {
    /** `stop`: end what still runs for it, then do with its worktree what Archive does. It never archives: one that is out of the archive by then is only stopped. */
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly archived: boolean; readonly stop?: boolean }
    /**
     * Sentences for the notice. `warning`: why its worktree stays, or why it is not back. `went`: what went with its worktree. `running`: what
     * goes on unseen, which Stop ends, and `runs` what kind of thing that is. `aside`: where its folder stands, when it
     * could not be put back. `worktree`: what was done with its own worktree, absent when it had none or this did nothing
     * with it.
     */
    result: { readonly warning?: string; readonly went?: string; readonly running?: string; readonly runs?: RunsUnseen; readonly aside?: string; readonly worktree?: WorktreeFate } | null
  }
  /**
   * Archived conversations that still work, or whose background tasks or terminals still run something. Nothing else on
   * screen shows them. `title` is what the list calls it. `detail`: what there is to say of one besides its kind.
   */
  'session/archivedRunning': {
    params: Record<string, never>
    result: readonly { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly title: string | null; readonly running: string; readonly runs: RunsUnseen; readonly detail?: string }[]
  }
  /** Remove the desk's copy, or Undo during the body retention window. */
  'session/remove': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly removed: boolean }
    /** `worktree`: it has one of its own, and `session/worktreeAfterRemove` says what becomes of it. */
    result: { readonly undoUntil: number | null; readonly warning?: string; readonly worktree?: true }
  }
  /**
   * What Remove leaves of a removed conversation's worktree, looked at now, within a few seconds. Asked after Remove has
   * answered, so its Undo waits for nothing. Null when there is no worktree folder to speak of.
   */
  'session/worktreeAfterRemove': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: WorktreeAfterRemove | null
  }
  /**
   * What the desk can say of these worktrees without looking into them. `clean`: nothing was uncommitted when their last
   * turn ended. The rest is where each stands now, from its HEAD: `branched`, on a branch; `detached`, on none, which
   * archiving keeps; `tests`, a read-only Test checkout still at its commit, which archiving removes; `changed`, a Test
   * checkout that has left it, which archiving keeps. One that is in none of these four could not be read.
   */
  'session/worktreeFacts': {
    params: { readonly paths: readonly string[] }
    result: { readonly clean: readonly string[]; readonly branched: readonly string[]; readonly detached: readonly string[]; readonly tests: readonly string[]; readonly changed: readonly string[] }
  }
  'session/worktreePreview': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: SessionWorktreePreview
  }
  'session/keptWorktreeReview': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: {
      readonly modified: boolean
      /** What only this folder has, by name: at most twenty of `ownCount`. */
      readonly own: readonly string[]
      readonly ownCount: number
      /** The folders with only a test report in them. A discard moves them to the Trash. */
      readonly reports?: readonly string[]
      /** Why it cannot be told what the folder holds. */
      readonly unread?: string
      /** `unread`, because another disk is mounted in the folder. */
      readonly otherDisk?: true
      /** Where the folder stands instead, when it could not be put back at its own path. */
      readonly aside?: string
      /** Its folder is not there. `own` names what only Git's record of it has (commits, staged files, both also of a submodule); without any, its stamp takes it off the list. */
      readonly gone?: true
      readonly holdsRepository: boolean
      readonly detached: boolean
      /** With `detached`. */
      readonly commit?: WorktreeCommit
      /**
       * The conversations that keep it in use, by the name the list has for them. One on the lists can be opened; what
       * an `archived` one still runs can be stopped. `runs` is absent while one is only open on it.
       */
      readonly usedBy: readonly KeptWorktreeUser[]
      /** Nothing uses it but terminals that wait at their prompt. `goes`: closing them takes the folder away too, as Archive would. */
      readonly terminal?: { readonly goes: boolean }
      /** Present only when the folder is eligible for batch discard. It says what was seen, and holds until that has changed on the disk. */
      readonly stamp: string | null
    }
  }
  /** The kept worktrees that are in use right now, by the rule of the review. It reads no folder and waits for nothing. */
  'session/keptWorktreesInUse': {
    params: Record<string, never>
    result: readonly { readonly path: string; readonly usedBy: readonly KeptWorktreeUser[] }[]
  }
  /** The conversations' worktrees whose folder could not be put back at `path`, and where each stands. */
  'session/worktreesAside': {
    params: Record<string, never>
    result: readonly { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly title: string | null; readonly path: string; readonly folder: string }[]
  }
  /** Shows a conversation's worktree in the file browser, wherever its folder stands. */
  'session/revealWorktree': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: null
  }
  /** Discards one the batch may take, or takes one whose folder is gone off the list. One that is off it already is answered as done. */
  'session/discardIgnoredWorktree': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly stamp: string }
    result: null
  }
  /** Read the outcome after the connection dropped during a discard. */
  'session/discardWorktreeStatus': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly path: string }
    result: 'removed' | 'kept' | 'unknown'
  }
  /**
   * Puts back a conversation's own worktree that was removed while the
   * conversation stayed — History › Worktrees › Remove, or a merged
   * worktree's Remove — from the branch git kept, at the same path. Only on
   * the person's word: reading or reopening such a conversation does not
   * recreate it. Refused, in words, when the worktree is still there, when its
   * branch is gone or the main checkout has it, as after Bring it back, and
   * while the conversation is working.
   */
  'session/restoreWorktree': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: { readonly cwd: string }
  }
  'session/discardWorktree': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly stamp: string }
    result: { readonly discarded: boolean; readonly preview?: SessionWorktreePreview }
  }
  'session/delete': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: SessionDeletion
  }
  'session/close': {
    /** `keepWorking`: the person closed the pane; a turn in flight runs on and the conversation is let go once it ends. */
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly keepWorking?: boolean }
    result: null
  }
  'session/setTitle': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly title: string }
    result: null
  }
  'session/settings': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly patch: Partial<SessionSettings>
    }
    result: null
  }
  /**
   * Sets one option. The result is null on purpose: the new option list
   * arrives as a `session/options` event, so every connected client — not
   * only the one that asked — sees the same truth.
   */
  'session/options/set': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly optionId: string
      readonly value: OptionValue
    }
    result: null
  }
  /** The grant HarnessDesk holds this conversation to, as resolved now. Window only: not on any client door. */
  'session/grant': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: GrantView
  }
  /**
   * The person sets or clears a chat's grant. A Seat, a Flow seat and a consult keep the grant they were opened with
   * and are refused. `null`, or a grant that narrows nothing, clears it. Folders must exist and are stored as real paths.
   */
  'session/grant/set': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly grant: CapabilityGrant | null }
    result: GrantView
  }
  /** Drops the last N turns. Does not revert files — the caller warns of that. */
  'session/rollback': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly turns: number }
    result: null
  }
  /**
   * Where the turn's edits are committed and, on hosts that keep it, whether the desk undid them. It is worked out
   * once, when the turn and its background work have ended, and only read here; `session/turnCommitted` says when it
   * is ready. `sha` is the commit that proves it, null while none of them is in one, and for a turn that ended before
   * the desk kept this. `commits`, oldest first, is there whenever their files are the ones to list (`git/commit`
   * answers those); without it only a merge proves the edits, or the host is older, and the turn's own edits are.
   * `uncommitted` names the files the turn changed and left uncommitted, or partly: those its edit tool wrote, and
   * those a command of it names, never ignored files or files outside the repository. `before` names committed files
   * that already held changes when it began and were not this conversation's own work. Each is left out when there
   * is none to prove.
   */
  'session/turnCommit': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly turnId: string }
    result: {
      readonly sha: string | null
      readonly commits?: readonly string[]
      readonly uncommitted?: readonly string[]
      readonly before?: readonly string[]
      readonly reverted?: boolean
    }
  }
  /**
   * Puts back the files one turn changed — that turn's diff reversed, nothing
   * else — or, with `direction: 'redo'`, writes the same diff forward again
   * after an undo. Refuses, with nothing half-done, when a file was edited
   * since.
   */
  'session/revertTurn': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly turnId: string
      /** Default `'undo'`, which is what the method is named for. */
      readonly direction?: 'undo' | 'redo'
      /**
       * Put back everything the undo *can*, leaving out the deletions the
       * agent recorded no content for.
       *
       * Without it such a turn refuses whole, which is the right default: a
       * file restored as an empty one is the loss an undo exists to prevent.
       * But the refusal left the recoverable half — the updates, and the
       * deletions that were recorded — with no way to ask for it. This is
       * that second, explicit choice; the refusal names the files it would
       * leave out, and `skipped` names them again afterwards. Ignored on a
       * redo, which has nothing of the kind to skip.
       */
      readonly skipUnrecoverable?: boolean
    }
    result: {
      readonly files: readonly string[]
      /** Deletions deliberately left out, named. Empty unless `skipUnrecoverable` asked for it. */
      readonly skipped: readonly string[]
    }
  }
  'session/compact': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: null
  }
  'session/memory': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly enabled: boolean }
    result: null
  }
  'session/review': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly target: ReviewRequest }
    /** The conversation a detached review runs in, as `session/fork` answers one; null when it runs in this one. */
    result: Session | null
  }

  /** Text input may carry the desk's exact composed prefix beside its words. */
  'turn/send': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly input: readonly UserContent[]
    }
    result: { readonly turnId: string }
  }
  'turn/steer': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly input: readonly UserContent[]
      /**
       * The host's own callers set this when the words are not the person's:
       * relayed for someone else, or written by the desk. See
       * `AgentSession.steer`. A window never sets it.
       */
      readonly relayed?: boolean
      /** The turn the words are for. Refused as `notRunning` when it is over, and never added to another. */
      readonly turn?: string
    }
    result: null
  }
  /**
   * Stops the turn that runs, or the sub-agents still at work after it (`isStoppable`). `turn` is the one the person
   * saw: when it is over by the time the agent would be told, nothing is stopped or held, whatever runs now, and the
   * answer is `ended`, unless its own sub-agents still work and nothing newer has begun: then they are stopped.
   */
  'turn/interrupt': { params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly turn?: string }; result: null | { readonly ended: true } }

  /**
   * Holds a message until the running turn ends, then sends it.
   *
   * Queueing is the host's, because no backend has the concept and every one
   * of them refuses input mid-turn in its own way — one of them by throwing.
   * A session that is *not* busy sends immediately instead of queueing: a
   * queue waiting on a turn that will never start would never drain.
   *
   * The result says which happened, so the caller does not have to guess from
   * the events.
   *
   * `sendAt` (epoch ms, at most a week out) holds it until then even on an
   * idle conversation; from then it goes when the conversation can take it.
   *
   * `afterDeny` marks the reason for a refusal the person just gave
   * (`declinedWithReason`): it joins the running turn where the runtime can be
   * steered, and is then `sent` with no `queuedId`. Otherwise it goes ahead of
   * anything waiting, and past the hold a turn that the refusal itself ended
   * would put on the queue. It never ends the turn. A stop
   * the person presses afterwards still holds it. Not with `sendAt`.
   */
  'turn/queue': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly input: readonly UserContent[]
      readonly sendAt?: number
      /**
       * Merge the worktree at `path` from `branch` into `base` once this message and all that waits before it are done, and
       * what they left running. The host does it, once, and says how it went with `worktree/mergeAsked`. It is asked for
       * with the message, so that nothing the person does after this press can come before it.
       */
      readonly merge?: { readonly path: string; readonly base: string; readonly branch: string }
      readonly afterDeny?: true
      readonly start?: FirstMessageId
    }
    result: { readonly queuedId: string | null; readonly sent: boolean }
  }
  /**
   * Drops one waiting message. An id that has already gone is not an error. With `rev`, only the message as it was
   * shown: one that was changed since is refused as `replyChanged`, and stays.
   */
  'turn/queue/cancel': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly id: string; readonly rev?: number }
    result: null
  }
  /** Replaces one waiting message's content without changing its place in the queue. */
  'turn/queue/update': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly id: string
      readonly input: readonly UserContent[]
    }
    result: null
  }
  /** Moves one waiting message to `to`, a zero-based position, clamped. */
  'turn/queue/move': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly id: string
      readonly to: number
    }
    result: null
  }
  /**
   * Sends the head of the queue now — the way out of a paused queue, and the
   * way to skip the wait. Refuses while a turn is running, because that is
   * what `turn/steer` and `turn/interrupt` are for.
   */
  'turn/queue/flush': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: null
  }
  /**
   * Sends one waiting message now, whatever is running. Idle, it goes first.
   * Mid-turn, a runtime that can be steered takes it into the running turn;
   * one that cannot has its turn stopped, and the message opens the next.
   * While the queue is `delivering` it is refused (`QUEUE_DELIVERING`) and the message keeps its place.
   * An id that has already gone is not an error. `rev` as in `turn/queue/cancel`.
   */
  'turn/queue/now': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly id: string; readonly rev?: number }
    result: null
  }
  /** Throws the whole queue away, or dismisses an unconfirmed send when no reply is due, keeping later replies scheduled. */
  'turn/queue/clear': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly onlyUnconfirmed?: boolean }
    result: null
  }

  /**
   * What the agent has running in the background for this conversation.
   *
   * A read, not a subscription: the list arrives unasked as `session/tasks`
   * whenever it changes, and this is for the moment a pane is opened on a
   * conversation whose runtime has not had reason to say anything yet.
   * Empty for a runtime without the concept, which is most of them.
   */
  'tasks/list': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: readonly BackgroundTask[]
  }
  /**
   * Ends one background task. `stopped` is false when the runtime did not
   * know the id — which is what two windows racing on the same button looks
   * like, and is not an error.
   */
  'tasks/stop': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly taskId: string }
    result: { readonly stopped: boolean }
  }
  /**
   * Forgets the tasks that have finished. Running ones are untouched: this is
   * the panel's "Clear", not a kill switch, and a button that quietly ended
   * live work would be the worst kind of surprise.
   */
  'tasks/clear': {
    params: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    result: null
  }

  /**
   * Plugin jobs (`plugin-jobs.ts`): every job on the desk, running and queued
   * ones first. A read for the Jobs list's first paint; `jobs/changed` keeps
   * it current after that.
   */
  'jobs/list': {
    params: Record<string, never>
    result: readonly PluginJob[]
  }
  /**
   * Starts a job from a plugin's panel, as the person's. `owner` is the
   * panel's plugin; the kind must be one it defined. Answered at once, with
   * the job queued or running. With a conversation, the job is that
   * conversation's and runs in its checkout.
   */
  'jobs/start': {
    params: {
      readonly owner: string
      readonly kind: string
      readonly input?: Readonly<Record<string, unknown>>
      readonly runtime?: RuntimeId
      readonly sessionId?: SessionId
    }
    result: PluginJob
  }
  /** Stops a job. `stopped` is false when it had already ended. */
  'jobs/stop': {
    params: { readonly jobId: string }
    result: { readonly stopped: boolean }
  }
  /** One job: its record, the end of its log, and the facts of what it made. */
  'jobs/read': {
    params: { readonly jobId: string }
    result: PluginJobStatus
  }
  /**
   * A piece of an artifact's bytes, as base64, for a panel's `image` or
   * `video` block. `owner` is the panel's plugin: a block shows only what its
   * own plugin made. At most 8 MiB a read; a preview reads in steps.
   */
  'artifacts/read': {
    params: { readonly owner: string; readonly reference: string; readonly offset?: number; readonly length?: number }
    result: { readonly facts: ArtifactFacts; readonly offset: number; readonly data: string }
  }

  /**
   * A project's run record (`run-record.ts`), newest first: the jobs that
   * ended there, the answers to plugin steps, what was published from it, and
   * each turn's delivered and changed files. Read-only: nothing on the wire
   * rewrites or removes an entry. `root` is an open project or one of its
   * checkouts; every checkout of one repository reads the same record.
   */
  'runRecord/read': {
    params: { readonly root: string } & RunRecordQuery
    result: RunRecordView
  }

  'approval/respond': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly approvalId: ApprovalId
      readonly decision: ApprovalDecision
      readonly reason?: string
    }
    /** A stale answer was ignored. Its question may still be pending. A delivered answer returns null unless its reason could not be queued. */
    result: null | { readonly outcome: 'expired'; readonly pending?: true } | { readonly outcome: 'reasonUnsent' }
  }

  /**
   * The agents this build can register from the interface. Asked, not pushed:
   * availability depends on what is installed on the machine right now, and
   * the answer is only worth computing while the add-agent surface is open.
   */
  'acp/catalog': { params: Record<string, never>; result: readonly AgentTemplateInfo[] }
  /** The public ACP registry, read through the host's cache. */
  'acp/registry': { params: Record<string, never>; result: AcpRegistryCatalogInfo }
  /**
   * Registers an ACP agent — a known template, or a custom command — writes it
   * to the registry, and brings it up. The new row arrives as `runtime/added`
   * before this resolves; failing to *start* is the runtime's own health to
   * report, exactly as it is for an account that was just added.
   */
  'acp/register': {
    params: AgentRegisterRequest
    result: { readonly runtime: RuntimeId; readonly info: RuntimeInfo; readonly alreadyAdded?: true }
  }
  /**
   * Unregisters an agent that `acp/register` (or a hand-edited registry)
   * added. The agent's own software, configuration and history are untouched
   * — the registry points at a command, it does not manage software. Refused
   * for runtimes the registry does not own: Codex, and account slots.
   */
  'acp/remove': { params: { readonly runtime: RuntimeId }; result: null }
  /**
   * Every copy of the agent on this machine, looked for afresh, and which
   * one answers. The same answer rides on `RuntimeInfo.install`; this is the
   * way to ask again after installing or removing something.
   */
  'runtime/installs': { params: { readonly runtime: RuntimeId }; result: InstallInfo }
  /**
   * Pins one copy as the one that answers, or `null` to go back to the
   * newest-wins rule. Takes effect on the next start; a runtime with no turn
   * in flight is restarted onto it at once.
   */
  'runtime/installs/use': {
    params: { readonly runtime: RuntimeId; readonly path: string | null }
    result: InstallInfo
  }
  /**
   * Replaces a download the desk made with the registry's current build of
   * the same agent. Refused for anything the desk did not download — those
   * belong to the person's package manager, and the interface names the
   * command instead of offering a button.
   */
  'acp/update': {
    params: { readonly runtime: RuntimeId }
    result: { readonly runtime: RuntimeId; readonly info: RuntimeInfo }
  }

  'workspace/recent': { params: Record<string, never>; result: readonly WorkspaceEntry[] }
  /** Whether an opened physical directory still exists at its recorded location. Null if the disk has not answered. */
  'workspace/verifyFolder': { params: { readonly folder: WorkspaceFolderBinding }; result: boolean | null }
  /**
   * Whether each named folder is still there, and when it is not, the sentence that says so and a folder that is
   * plausibly the same one now. Reads only the disk: no Git runs, and nothing is opened or rewritten.
   */
  'workspace/locate': { params: { readonly paths: readonly string[] }; result: readonly FolderWhereabouts[] }
  'workspace/commands/read': { params: { readonly root: string }; result: ProjectCommandsRead }
  /** Saves the project's commands. A field left out keeps its saved value, so a caller saving one cannot undo a newer edit of the other. */
  'workspace/commands/set': { params: { readonly root: string; readonly run?: string | null; readonly setup?: string | null }; result: ProjectCommands }
  /**
   * The repositories inside a project folder, and the ones the person linked. `discover: false` is for a reader that
   * only counts the linked ones (the sidebar's heading): the host then walks no folder and answers `found: []`.
   */
  'workspace/repositories/read': { params: { readonly root: string; readonly discover?: boolean }; result: ProjectRepositories }
  /** Replace the linked repositories; an empty list records "Not now". */
  'workspace/repositories/set': { params: { readonly root: string; readonly paths: readonly string[] }; result: ProjectRepositories }
  /**
   * The native folder dialog, opened in the project folder `root`, to choose a repository to link. It answers where the
   * chosen folder really is, or null when the person cancelled, and opens nothing: unlike `workspace/pick` the folder
   * is not added to the opened workspaces, and the host's workspace and its plugins' scope stay where they were.
   */
  'workspace/repositories/pick': { params: { readonly root: string }; result: { readonly path: string } | null }
  /**
   * Opening a folder adds it as a project. With `listed`, a folder that is no longer open or has changed is refused.
   * With `restore`, a project removed since the host started returns its former entry without opening it. `added` is the
   * person adding it as a project, and not a chat or a page opening the folder it is in.
   */
  'workspace/open': { params: { readonly path: string; readonly expectedFolder?: WorkspaceFolderBinding; readonly listed?: true; readonly restore?: true
    /** The person chose this folder in the window: their word that it is the project. Every other door drops it. */
    readonly chosen?: true
    readonly added?: true }; result: WorkspaceEntry }
  'workspace/pick': { params: Record<string, never>; result: WorkspaceEntry | null }
  /** Removes a folder from the opened-workspaces list. The folder itself is untouched. */
  'workspace/forget': { params: { readonly path: string }; result: null }
  /**
   * Shows a folder in the OS file browser — Finder, on the Mac. Only folders
   * the user has opened qualify; the desktop shell supplies the hand-off and
   * a build without one says so.
   */
  'workspace/reveal': { params: { readonly path: string }; result: null }
  /**
   * File search, read and browse go through the selected runtime's own
   * filesystem view when it offers one (`runtime`), and HarnessDesk's local
   * reader otherwise. Either way the host confines reads and searches to the
   * workspaces the user has opened.
   */
  'workspace/files': {
    params: {
      readonly root: string
      readonly query: string
      readonly limit?: number
      readonly runtime?: RuntimeId
    }
    result: readonly FileMatch[]
  }
  'workspace/browse': {
    params:
      | { readonly mode?: 'directories'; readonly path?: string; readonly runtime?: RuntimeId }
      | { readonly mode: 'entries'; readonly root: string; readonly path?: string; readonly runtime?: RuntimeId }
    result: {
      readonly path: string
      readonly parent: string | null
      /** Kind is present only in the confined entries mode; folder pickers keep their shape. */
      readonly entries: readonly { readonly name: string; readonly path: string; readonly kind?: 'file' | 'directory' }[]
    }
  }
  'workspace/readFile': {
    params: {
      readonly path: string
      readonly maxBytes?: number
      readonly runtime?: RuntimeId
      /** `base64` for a binary image preview. Text otherwise. */
      readonly encoding?: 'utf8' | 'base64'
    }
    result: WorkspaceReadFileResult
  }
  /**
   * A single-use, short-lived ticket for `GET /preview-frame`. The preview
   * iframe cannot carry the launch token — a previewed document can read its
   * own URL, and the token opens the whole wire — so each render gets a
   * ticket that grants exactly one read of exactly one confined file.
   */
  'preview/ticket': {
    params: { readonly path: string; readonly runtime?: RuntimeId }
    result: { readonly ticket: string }
  }
  'workspace/stat': {
    params: { readonly path: string; readonly runtime?: RuntimeId }
    result: FileMetadata
  }
  /**
   * Writes a file only if it is still what the editor loaded: `expectedHash`
   * is compared with the file's current content first, and a mismatch is
   * refused with the current content so the editor can show the conflict
   * rather than overwrite someone's change.
   */
  'file/save': {
    params: {
      readonly path: string
      readonly content: string
      readonly expectedHash: string
      readonly runtime?: RuntimeId
    }
    result:
      | { readonly saved: true; readonly hash: string }
      | { readonly saved: false; readonly conflict: { readonly content: string; readonly hash: string } }
      | { readonly saved: false; readonly reason: 'binary' | 'tooLarge'; readonly size: number }
  }

  /**
   * What the person did in an editor, on its way to whichever plugin drains
   * it. The renderer is the only thing that can know — the plane is host-owned
   * and pushed down, so this is the one direction that has to come back up.
   *
   * A report is not a request for anything: the host buffers it and answers
   * immediately, because a window must never wait on a plugin to finish
   * reading before the next keystroke lands.
   */
  'editor/report': { params: { readonly event: EditorEvent }; result: null }

  // -- terminals: host-owned, sandboxed by the runtime, survive a renderer reload
  'terminal/open': {
    params: {
      readonly runtime: RuntimeId
      readonly cwd: string
      readonly expectedFolder?: WorkspaceFolderBinding
      readonly size: TerminalSize
      /** Run under this conversation's permissions. */
      readonly sessionId?: SessionId
      /** One-off shell text (host-selected shell), or explicit executable argv. Ends when it exits. */
      readonly command?: string | readonly string[]
      /** The desktop's Browser Run button runs this project command outside the sandbox. */
      readonly purpose?: 'browser-run'
    }
    /** `runtime` is who actually hosts the process — the requested runtime,
     *  or the one the host fell back to when the requested one runs nothing. */
    result: { readonly terminalId: string; readonly runtime: RuntimeId }
  }
  /** Re-joins a terminal after a reload: what it has printed so far, and whether it is still running. */
  'terminal/attach': {
    params: { readonly terminalId: string }
    result: {
      readonly scrollback: string
      readonly exitCode: number | null
      readonly size: TerminalSize
      readonly cwd: string
    }
  }
  'terminal/write': { params: { readonly terminalId: string; readonly data: string }; result: null }
  'terminal/resize': { params: { readonly terminalId: string; readonly size: TerminalSize }; result: null }
  'terminal/stop': { params: { readonly terminalId: string }; result: null }
  'terminal/close': { params: { readonly terminalId: string }; result: null }

  // -- worktrees: one checkout per conversation that asks for one
  /**
   * Every checkout of the repository `root` is in, refused for a repository
   * not opened here. A folder in no repository has none: an empty list.
   */
  /**
   * Whether a new chat can take the worktree made for its draft: still on the branch and commit it was made on, with no
   * chat ever in it, readable, and holding only packages, build output, or what it held when its setup ended
   * (`settled`). Nothing may be at work there but a terminal running `setup`, the setup command, which is taken with
   * what it has written so far. `stateId` stands for what it holds now, and is null where that cannot be said.
   */
  'worktree/draftState': {
    params: { readonly path: string; readonly branch: string; readonly head: string; readonly settled?: string; readonly setup?: string }
    result: { readonly takeable: boolean; readonly stateId: string | null }
  }
  /**
   * Removes a worktree made for a draft that has no use for it, with its branch, only when it holds nothing of its own.
   * Otherwise it stays, and `kept` is one sentence that says where and why.
   */
  'worktree/draftDrop': {
    params: { readonly path: string; readonly root: string; readonly branch: string; readonly head: string }
    result: { readonly kept: string | null }
  }
  'worktree/list': { params: { readonly root: string; readonly expectedFolder?: WorkspaceFolderBinding }; result: readonly Worktree[] }
  'worktree/create': {
    /** `base` wins; otherwise `fromDefault` uses the known default branch, or HEAD for a local repository without one. */
    params: { readonly root: string; readonly name: string; readonly base?: string; readonly fromDefault?: boolean; readonly expectedFolder?: WorkspaceFolderBinding; readonly start?: FirstMessageId }
    result: Worktree
  }
  /**
   * Where `worktree/create` with the same `base` and `fromDefault` would start
   * a worktree of `root` now — the ref's everyday name and its commit — so a
   * draft can say what it will contain before anything is made. Null outside
   * git or before the first commit. Held to repositories opened here.
   */
  'worktree/startingPoint': {
    params: { readonly root: string; readonly base?: string; readonly fromDefault?: boolean }
    result: { readonly name: string; readonly sha: string } | null
  }
  'worktree/changes': {
    params: { readonly path: string; readonly forRemoval?: boolean }
    /** `ignoredUnread`: not every folder Git ignores could be looked through for settings, keys and databases. Without `forRemoval` only. */
    result: WorktreeChanges & { readonly stateId?: string; readonly removalBlocked?: string; readonly branch?: string | null; readonly ignoredUnread?: true }
  }
  /**
   * Send the removal preview's stateId as `expect`. Any changed inventory
   * calls for a fresh review, including after a clean preview. `force`
   * authorizes discarding tracked and untracked changes, and `partlyInGit`
   * (the `id` the preview gave) losing what Git does not have of the files it
   * calls clean; with others there it is refused. Only for a worktree
   * HarnessDesk made, of a repository opened here. A detached commit must
   * remain reachable after removal.
   */
  'worktree/remove': {
    params: { readonly path: string; readonly force?: boolean; readonly expect?: string; readonly partlyInGit?: string }
    result: { readonly branch: string | null }
  }
  /**
   * The other direction: the worktree's branch is checked out in the main
   * checkout and the side checkout goes, with anything git ignores in it.
   * Only for a worktree HarnessDesk made, of a repository opened here,
   * and not while a conversation in it is working. Send the `stateId` of
   * `worktree/changes` (without `forRemoval`) as `expect`: it stands for the
   * `branch` in that answer, its commit and what git ignores there by name,
   * and any other, or none, calls for a fresh review. An answer without one
   * says that this could not be read. Refused — with the same list `worktree/remove` refuses on — while
   * anything there is uncommitted, or a file is only partly in Git and
   * `partlyInGit` is not the `id` that `worktree/changes` gave for it, and refused in git's own words when the
   * main tree will not take the switch; the worktree is then as it was, with
   * what git ignores there. Where something else has taken its place
   * meanwhile, the refusal says where the folder stands.
   *
   * `from` is the branch the main checkout was on, so the interface can say
   * what was left behind. `root` is the main checkout itself. `warning` is
   * what git reported after a switch it did make: a failing post-checkout
   * hook exits non-zero once the branch is already out. `stays` is set when the
   * worktree is still there after the switch, on no branch, and `warning` says why.
   */
  'worktree/bringHome': {
    params: { readonly path: string; readonly expect?: string; readonly partlyInGit?: string }
    result: { readonly branch: string; readonly from: string | null; readonly root: string; readonly warning?: string; readonly stays?: true }
  }
  /** Where the worktree's work stands against the branch it merges into. Only for a worktree HarnessDesk made. */
  'worktree/mergeState': { params: { readonly path: string }; result: WorktreeMergeState }
  /**
   * Merges the worktree's branch into the branch it was cut from (see
   * `WorktreeMergeState.base`). When that is the branch the main checkout is
   * on, the merge is made in the main checkout; when it is not, the branch
   * only fast-forwards, after the branch is merged into the worktree if it
   * moved on, and a branch another worktree has checked out is refused.
   * Only for a worktree HarnessDesk made, of a repository opened here, and
   * not while a conversation in it is working.
   * Refused while the worktree has uncommitted work (the same list
   * `worktree/remove` refuses with), while a merge is underway in either
   * checkout, and when the main checkout is detached. Git's own refusal —
   * the main checkout's own edits in the way — changes nothing.
   *
   * The merge is tried before it is made (`git merge-tree`, git 2.38 or
   * newer). When it would conflict the main checkout is left alone and the
   * main checkout's branch is merged into the worktree instead, leaving the
   * conflicts there: the worktree is where the agent that made the work runs,
   * and where `git/mergeAbort` puts things back.
   */
  /**
   * `base` is the branch the person was offered; a main checkout on another branch now is refused.
   *
   * With `commit`, the desk first commits the worktree's changes itself, on the worktree's branch, since an agent
   * held to its folder cannot: exactly `files`, which has to be every changed file there (`WorktreeMergeState.uncommitted`
   * as it was shown), under `message`. It may conclude a merge underway. No hook and no filter runs. When it cannot
   * commit, or what would refuse the merge is known before, nothing has changed; a merge refused after the commit says so,
   * and the commit stays on the worktree's branch.
   *
   * `seen` is what the notice was read for. Without it, or with the worktree somewhere else now, nothing is committed or
   * merged. The merge takes the commit it names, or the one this press made right on top of it.
   */
  'worktree/mergeBack': {
    params: { readonly path: string; readonly base?: string; readonly commit?: { readonly files: readonly string[]; readonly message: string }; readonly seen?: WorktreeMergeSeen }
    result: WorktreeMergeBack
  }
  /** "Don't merge": one that is still to be made is called off, whatever it waits for. One Git is making already is made. */
  'worktree/mergeCallOff': { params: { readonly path: string; readonly runtime: RuntimeId; readonly sessionId: SessionId }; result: null }
  /**
   * The person asks again for one that is `off` while its work is `on`: it waits as before, until that is over. One that waits already goes on waiting. Refused, and left as it was, where it could not be asked for ahead.
   */
  'worktree/mergeAskAgain': { params: { readonly path: string; readonly runtime: RuntimeId; readonly sessionId: SessionId }; result: null }
  /** The person has seen how that merge went, or answered it otherwise: it is forgotten. One being made is left alone. */
  'worktree/mergeAnswered': { params: { readonly path: string; readonly runtime: RuntimeId; readonly sessionId: SessionId }; result: null }
  /**
   * The branches conversations' own worktrees were cut on that no worktree
   * has checked out, in a repository opened here. A branch counts only when
   * a conversation's worktree record names it and it is under the
   * `harnessdesk/` prefix: a branch the person made is never listed.
   */
  'worktree/sessionBranches': { params: { readonly root: string }; result: SessionBranches }
  /**
   * Deletes listed session branches, each only if it still points at `tip`,
   * is still a session branch, and no worktree has it checked out. Without
   * `force` a branch the main checkout's branch does not already contain is
   * refused, as `git branch -d` refuses; `force` is the person's confirmed
   * `-D`. Each refusal is returned in words, never thrown, so the rest go.
   */
  'worktree/deleteSessionBranches': {
    params: { readonly root: string; readonly branches: readonly { readonly name: string; readonly tip: string }[]; readonly force?: boolean }
    result: { readonly deleted: readonly string[]; readonly refused: readonly { readonly branch: string; readonly reason: string }[] }
  }

  // -- the team: one board and one channel per workspace, host-owned.
  // Agents reach the same state through plugin tools; these methods are the
  // person's half. Every change is pushed whole as a `team/changed`
  // notification, so reads outside a fresh connection are rare.
  'team/state': { params: { readonly room: string }; result: TeamState }
  /** The user adds work to the board. Agents use the `add_intent` tool instead. */
  'team/add': {
    params: {
      readonly room: string
      readonly title: string
      readonly detail?: string
      readonly files?: readonly string[]
      readonly dependsOn?: readonly number[]
      /** The goal this belongs to, when it came from one. */
      readonly plan?: number
    }
    result: Intent
  }
  /**
   * The user's verbs over an intent: reopen it, abandon it, mark it done, stop
   * it, or take a claim away from an agent that stopped. The host is the
   * referee, so the person always outranks a claim.
   *
   * `block` is the newest and the one that needed a second field. Stopping
   * work was an agent-only verb — `release(blocked)`, which takes a reason —
   * so a person who knew a job should not be worked could only abandon it,
   * which says something different and permanent. The reason is not optional
   * in spirit: a card in Blocked that does not say what stopped it sends every
   * reader to the channel to find out. It is optional in the type only because
   * the wire cannot make a caller mean it.
   */
  'team/card-result': { params: { readonly room: string; readonly id: number }; result: string | null }
  'team/intent': {
    params: {
      readonly room: string
      readonly id: number
      readonly action: 'reopen' | 'abandon' | 'done' | 'release' | 'block'
      /** Why it is stopped. Read on `block`, ignored by the others. */
      readonly reason?: string
      /**
       * What the person answered, on a card a flow addressed to them.
       *
       * `who: person` is a step in a flow and not an absence: the round opens,
       * the card appears addressed to them, the loop waits, and this is the
       * word the next rule branches on. Read on `done`; the other verbs say
       * nothing about the merits.
       */
      readonly outcome?: string
      /**
       * What the person wants the next round to read — their own context
       * package, the same field an agent fills with `complete_claim`.
       *
       * `who: person` is a step and not an absence, so the step has to be
       * able to say something the work downstream will actually receive.
       * Without it a person's answer reached the next round as an outcome and
       * nothing else: a reviewer card the person settled contributed no
       * findings to the fix round that depended on it, while its two siblings
       * contributed theirs. Read on `done`.
       */
      readonly context?: string
    }
    /** The window keeps null; a client abandon reports the continuation it observed. */
    result: null | { readonly role: string | null; readonly nextRole: string | null }
  }
  /**
   * The user posts into the channel — to one conversation, or to everyone
   * live on the board when `to` is absent. A post from the user carries
   * authority an agent's message never does, and the envelope says so.
   */
  'team/post': {
    params: {
      readonly room: string
      readonly text: string
      readonly to?: { readonly runtime: RuntimeId; readonly sessionId: SessionId }
    }
    result: null
  }
  /**
   * One message to many members, each with its own values: the template's
   * `{{name}}` slots are filled per recipient by the host, every rendering
   * is delivered at once, and the board is committed once. A room of a
   * hundred handed a page each is one action here where it was a hundred
   * posts, a hundred board writes and a hundred rows in the channel.
   */
  'team/handout': {
    params: {
      readonly room: string
      readonly template: string
      readonly recipients: readonly {
        readonly runtime: RuntimeId
        readonly sessionId: SessionId
        readonly vars?: Readonly<Record<string, string>>
      }[]
    }
    result: {
      readonly batch: string
      readonly delivered: number
      readonly queued: number
      readonly refused: number
    }
  }
  /** Board-only mode: false stops agents messaging; claims and signals continue. */
  'team/messaging': { params: { readonly room: string; readonly enabled: boolean }; result: null }
  /** Releases one held message to its receiver now. */
  'team/deliver': { params: { readonly room: string; readonly entryId: string }; result: null }
  /**
   * The person asks for the review a Team without a Flow still owes: each
   * member that reviews and has not read the newest commit is given its card
   * for it, if it has none, and told. Refused when nothing waits to be read.
   */
  'team/ask-review': { params: { readonly room: string }; result: null }
  /**
   * The person tells whoever has not heard of the changes one card is to fix.
   * Refused when they all have.
   */
  'team/tell-fix': { params: { readonly room: string; readonly card: number }; result: null }
  /** Per-conversation inbound control: accept · hold · refuse. */
  'team/inbound': {
    params: {
      readonly runtime: RuntimeId
      readonly sessionId: SessionId
      readonly mode: TeamInbound
    }
    result: null
  }
  /**
   * Who a post can reach on this board, attested by the host. The renderer
   * must not guess this from folder prefixes: a worktree's conversation
   * belongs to the workspace its checkout hangs off, which only the host's
   * resolution knows.
   */
  /**
   * The rooms in one project. A project holds as many as the work wants, the
   * way it holds sessions, and each has a board of its own.
   */
  'team/rooms': { params: { readonly root: string }; result: readonly TeamState[] }
  'team/peers': { params: { readonly room: string }; result: readonly TeamPeerInfo[] }

  // -- flows: the referee's policy, declared up front. The board is still the
  // board; a flow is what addresses its cards and what opens the next round.
  /** The flows a project offers, from `.harnessdesk/flows`. One that will not parse is listed with its problem. */
  'flow/list': { params: { readonly root: string }; result: readonly FlowFile[] }
  /** One flow's text, exactly as it is on disk — what the author edits and what a dry run is taken of. */
  'flow/read': { params: { readonly root: string; readonly path: string }; result: string }
  /**
   * What this flow would do, spending nothing: every seat it would open with
   * the request cost, every check command verbatim, a trace of the loop
   * against outcomes the caller supplies, and everything wrong with it.
   *
   * Takes the *text* rather than a path so the dialog can check what is in the
   * box, not what was last saved.
   */
  'flow/dry': {
    params: {
      readonly root: string
      readonly source: string
      /** What each successive round of a role should be pretended to answer. */
      readonly answers?: Readonly<Record<string, readonly string[]>>
    }
    result: FlowDryRun
  }
  /**
   * Seats the flow and opens its seed round. The only call on this plane that
   * spends anything, and the only one a person can reach by pressing something.
   */
  'flow/start': {
    params: {
      readonly room: string
      readonly source: string
      readonly path?: string
      readonly vars?: Readonly<Record<string, string>>
    }
    result: FlowRun
  }
  /** Stops a run. The cards stay as the record; every seat is told to stand down. */
  'flow/stop': { params: { readonly run: string }; result: FlowRun }
  /** Every run this room has had, oldest first. */
  'flow/runs': { params: { readonly room: string }; result: readonly FlowRun[] }

  // -- flows v2: the layered catalogue, a non-executing dry run bound to a
  // one-start token, and the run it may start on a Goal. Legacy `flow/list`,
  // `flow/read`, `flow/dry`, `flow/start`, `flow/stop` and `flow/runs` above
  // keep their old contracts for old callers.
  /** Every flow the project's layers offer — project, then user, then built-in — each with what it shadows, never hidden. */
  'flow/catalog': { params: { readonly root: string }; result: readonly FlowEntry[] }
  /** One catalogue entry's text, from the layer named or the nearest winner. */
  'flow/source': { params: { readonly root: string; readonly id: string; readonly origin?: FlowEntry['origin'] }; result: string }
  /**
   * What this flow would do, spending nothing: every seat it would open, every
   * check command verbatim, every guard's requirements, and everything wrong
   * with it. `retry` binds the preview to a finished or interrupted check's exact saved
   * source and inputs instead of the text of a fresh edit.
   */
  'flow/preview': {
    params: {
      readonly pluginSource?: PluginFlowSource
      /** Run again binds consent to this Run's Team and retained checkout. */
      readonly continues?: string
      readonly seats?: Readonly<Record<string, readonly FlowSeat[]>>
      readonly attended?: boolean
      readonly root: string
      readonly source: string
      readonly vars?: Readonly<Record<string, string>>
      readonly retry?: { readonly run: string; readonly card: number }
      /**
       * Sent by a client with a person there to answer: the dry run then asks
       * once, as an error carrying `confirm`, when a role's independence cannot
       * be read. Lists the questions the person said yes to, by
       * `FlowProblem.confirm.id`; the token carries them to the run. Absent, nobody is asked and the step decides, as before.
       */
      readonly independent?: readonly string[]
    }
    result: FlowPreview
  }
  /** Starts a new Goal from a frozen, previewed flow. The only v2 call that spends anything. */
  'flow/start-goal': { params: FlowStartRequest & { readonly expectedFolder?: WorkspaceFolderBinding; readonly returnAfterCreate?: boolean }; result: FlowExecution }
  /** One run's current execution state. */
  'flow/execution': { params: { readonly run: string; readonly lookForPullRequest?: boolean }; result: FlowExecution }
  /** A finished Run's recorded revision still awaiting a local merge. */
  'flow/branch-work': { params: { readonly run: string }; result: FlowBranchWork | null }
  /** The person confirmed the revision and destination shown on the finished Run. */
  'flow/branch-work/merge': {
    params: FlowBranchWork & { readonly run: string }
    result: LandedMerge
  }
  /** The frozen outcomes and observed evidence that opened a person card. */
  'flow/person-card': {
    params: { readonly room: string; readonly card: number }
    result: {
      /** What the step asks, as its card holds it. Absent when the card has a title alone. */
      readonly detail?: string
      readonly outcomes: readonly string[]
      readonly open: boolean
      readonly reviewInApp: boolean
      /** The choices in the app, keyed by attempt card. Direct answers use the recommended attempt. */
      readonly attempts?: readonly { readonly card: number; readonly outcomes: readonly string[]; readonly recommended?: true }[]
      readonly pullRequests: readonly { readonly number: number; readonly url: string | null; readonly revision: string }[]
    } | null
  }
  /** Stops one run as the person. An already ended run is returned unchanged. */
  'flow/execution/stop': { params: { readonly run: string; readonly reason: string }; result: FlowExecution }
  /**
   * The exact source and variables this run was started with — never sent
   * unprompted (a run's execution state omits them), only read back for
   * `flow/preview`'s own `retry` equality check, which cannot otherwise be
   * satisfied by a renderer that did not itself start this run in this
   * session.
   */
  'flow/execution/source': { params: { readonly run: string }; result: { readonly source: string; readonly vars: Readonly<Record<string, string>> } }
  /** Starts a finished or interrupted check again after fresh consent; returns on launch. The preview token binds the run, card, attempt and current checkout revision. */
  'flow/check/retry': { params: { readonly run: string; readonly card: number; readonly token: string }; result: FlowExecution }
  /**
   * Every result the desk recorded for one check card, oldest first: what each
   * exited with and printed, the commit it ran at and the word the Flow reads
   * it as. A check run again keeps its earlier results as durable evidence, but
   * `evidence/board` returns only the latest and an operation is overwritten by
   * a retry, so this is the read of the rest. It reads: nothing runs and no
   * token is minted. A card that is not a check card of that run, and a run on
   * the old format, are refused.
   */
  'flow/check/attempts': { params: { readonly run: string; readonly card: number }; result: FlowCheckAttempts }
  /** Hands a stopped run's kept answer (`FlowExecution.keptAnswer`) to the same Seat again, and the run goes on; refused, the answer still kept, while it cannot be delivered. */
  'flow/answer/continue': { params: { readonly run: string }; result: FlowExecution }
  /** Observed predecessor subjects a person review card may choose from. */
  'flow/review/candidates': { params: { readonly run: string; readonly card: number }; result: readonly ReviewCandidate[] }
  /** Records a person's structured review and answers the same person card with its verdict.
   * `merge` performs the selected merge on the host before verifying and recording `merged`.
   */
  'flow/review/decide': { params: { readonly run: string; readonly card: number; readonly candidate: string; readonly verdict: string; readonly expectedBranch?: string; readonly merge?: boolean }; result: FlowExecution }
  /**
   * Sends a `review: true` person card back for another agent review, because the branch moved after the review that
   * approved it (`ReviewCandidate.unreviewed`). The card is set aside and a reviewer round opens on the moved head; it
   * counts against the run's round budget. Refused while nothing moved.
   */
  'flow/review/again': { params: { readonly run: string; readonly card: number; readonly feedback?: string }; result: FlowExecution }
  /** What updating this project flow to the Agent format would write, previewed before anything is touched. */
  'flow/update/preview': { params: { readonly root: string; readonly id: string }; result: FlowUpdatePreview }
  /** Applies a previously previewed update, exactly as shown. */
  'flow/update/apply': { params: { readonly root: string; readonly token: string }; result: FlowUpdateResult }
  /** What customizing a user or built-in flow into this project would write. */
  'flow/customize/preview': { params: { readonly root: string; readonly id: string }; result: FlowUpdatePreview }
  /** Applies a previously previewed customization. */
  'flow/customize/apply': { params: { readonly root: string; readonly id: string; readonly token: string }; result: FlowUpdateResult }

  // -- authoring: an Agent, a flow or a project's triggers, read and saved as
  // the files they are. Every save is previewed whole and written in one
  // journaled transaction; nothing here writes on selection or on a start.
  /** A file exactly as it is on disk, with what is in the way of using it. */
  'authoring/read': { params: WorkspaceSelection & { readonly target: AuthoringTarget }; result: AuthoringDocument }
  /** Moves one writable Flow file to the Trash, only at the digest the person confirmed. */
  'authoring/flow/remove': {
    params: { readonly target: Extract<WritableAuthoringTarget, { readonly kind: 'flow' }>; readonly expected: string }
    result: null
  }
  /** One field of an Agent, changed in place and previewed; the host encodes the value. */
  'authoring/agent/patch': {
    params: WorkspaceSelection & { readonly target: Extract<WritableAuthoringTarget, { readonly kind: 'agent' }>; readonly expected: string; readonly edit: AgentFieldEdit }
    result: AuthoringSavePreview
  }
  /** What saving this source (and any new Agents it names) would write, before anything is. */
  'authoring/save/preview': { params: WorkspaceSelection & AuthoringSaveInput; result: AuthoringSavePreview }
  /** Writes exactly what one preview showed. A token applied already answers its saved result again. */
  'authoring/save/apply': { params: { readonly token: string }; result: AuthoringSaveResult }
  /** Saves that began and did not finish, each with what is known to have landed. */
  'authoring/save/pending': { params: Record<string, never>; result: readonly AuthoringPending[] }
  /** A recorded, unfinished save, previewed again from what is on disk now, to be finished with `authoring/save/apply`. */
  'authoring/save/resume': { params: { readonly id: string }; result: AuthoringSavePreview }
  /** Drops the record of an unfinished save. Every file stays exactly as it is. */
  'authoring/save/discard': { params: { readonly id: string }; result: readonly AuthoringPending[] }
  /**
   * A front-door start's dry run: the context resolved by the host, the shape
   * compiled, every Seat required to hold its ceiling. Spends nothing; its
   * token is redeemed by `flow/start-goal`, bound to this target and Goal.
   */
  'authoring/start/preview': { params: FrontDoorPreviewInput; result: FrontDoorPreview }
  /**
   * A shape's exact, host-normalized YAML for one policy — the ordered editor
   * and its graph both render through this, so what a person sees is always
   * what `writeShape` would actually write. Validation and rendering only:
   * it grants no start or save authority, and writes nothing on its own.
   * `over` is the text being edited: its order, quoting and comments stay
   * wherever the policy still says the same thing.
   * Host steps carry bounded input templates. The host resolves references at dispatch.
   */
  'authoring/shape/render': { params: { readonly policy: FlowPolicy; readonly over?: string }; result: { readonly source: string; readonly issues: readonly AuthoringIssue[] } }
  /**
   * A brand-new trigger's phase-8 defaults, from its own parser over a
   * minimal trusted document — a schedule starts disarmed at 60 minutes.
   * Drafts only: nothing is written, and nothing here arms anything.
   */
  'authoring/triggers/draft': {
    params: { readonly id: string; readonly on: TriggerSource; readonly opens: TriggerDefinition['opens'] }
    result: TriggerDefinition
  }
  /**
   * Every trigger's exact, host-normalized YAML, `parseTriggers`-checked
   * before it is offered. A save away from disk, and — once committed — an
   * explicit Arm away from running; this call alone starts nothing.
   */
  'authoring/triggers/render': {
    params: { readonly definitions: readonly TriggerDefinition[] }
    result: { readonly source: string; readonly issues: readonly AuthoringIssue[] }
  }

  // -- agents: who does the work, as opposed to the runtime it runs on. Read
  // only: an Agent is a file, and writing one is editing that file.
  /**
   * Every Agent there is to seat, one per id: a project's own when `project`
   * names one, then this machine's, then those built in. What a winner beat is
   * listed on it rather than dropped, and an Agent whose file will not parse is
   * listed with its problems rather than hidden.
   *
   * `project` is held host-side to the folders opened here, or the top of the
   * repository one sits in. A directory of this machine's roster that exists
   * and cannot be read fails the call, with its path and reason. Nothing in a
   * project does: a project's Agent directory that leads out of the project,
   * or cannot be read, is one entry saying why, and names nothing beyond it.
   */
  'agent/list': {
    params: WorkspaceSelection & { readonly project?: string }
    result: readonly AgentEntry[]
  }
  /** One Agent by its directory name, chosen exactly as `agent/list` chooses; null when nobody defined it. */
  'agent/read': {
    params: WorkspaceSelection & { readonly id: string; readonly project?: string }
    result: AgentEntry | null
  }
  /**
   * Which seat each Agent would take here, and why not the others — opening
   * nothing. The reads a seating makes before it chooses, each held to the
   * same deadline; one read of the desk serves every Agent asked about. `ids`
   * absent is every Agent in force, in the roster's order; an id nobody
   * defined is answered with why, never dropped. Each result identifies the
   * roster entry that was weighed, including a broken entry, or carries
   * `identity: null` when the requested id was absent.
   *
   * "Opening nothing" is about conversations: none is opened for any Agent
   * named here, and none is named either. Learning an ACP agent's models for
   * the first time in this process is not a conversation, but it is not free:
   * it starts that agent's own hidden probe once, the same one a real seating
   * or the model picker would have started to answer the same question.
   */
  'agent/seat/dry': {
    params: WorkspaceSelection & {
      readonly ids?: readonly string[]
      readonly project?: string
      /** A person is starting a conversation and can wait for its selected folder to answer. */
      readonly intent?: 'start'
    }
    result: readonly SeatPlan[]
  }
  /**
   * Opens a conversation as an Agent: the first of its seats this machine can
   * offer, handed the Agent's brief once as its standing order — the brief as
   * written, then the rule of the permission the seat holds — and recorded in
   * its settings as that Agent, that brief and that permission (`agent`,
   * `briefDigest`, `permission`).
   *
   * The permission is the narrower of the Agent's ceiling and `permission`, the
   * grant, which is `read` when the call makes none: a grant never reaches past
   * the ceiling. It is an instruction, the one a flow seat of that permission is
   * handed, and nothing at the tool surface enforces it yet.
   *
   * Refuses, and never substitutes. A seat is read back once it is open — a
   * runtime drops a pick it declines rather than failing, and an agent may
   * settle one on the nearest thing it has — and one running a model, effort
   * or thinking other than the one asked for is closed and passed
   * over like any other candidate, the next one tried. Only when every
   * candidate has failed is the call refused: nothing is left open, and the
   * refusal is one list naming every candidate and why it failed, whether that
   * was found before opening or after. One seat is open at a time.
   *
   * The Agent is chosen exactly as `agent/read` chooses it, `project` held to
   * the same folders; an Agent whose file will not parse is refused with its
   * problem. `cwd` is where the conversation works, and must be absolute.
   */
  'agent/seat': {
    params: WorkspaceSelection & {
      readonly id: string
      readonly cwd: string
      readonly project?: string
      /** Catalogue selection that must still be in force before this seat opens. */
      readonly expected?: AgentEntrySelection
      /**
       * Overrides the Agent's own preference for this one seating. Empty is no
       * override; longer than `SEAT_PREFERENCE_LIMIT` is refused, as a `prefer`
       * list that long is.
       */
      readonly seats?: readonly FlowSeat[]
      /** What this seating grants, narrowed to the Agent's ceiling. `read` when absent. */
      readonly permission?: FlowPermission
    }
    result: Session
  }
  /**
   * This machine's seats for its Agents — `seating.json` in the state
   * directory — as read: every entry that reads, in the file's order, and
   * every one that does not, with where and why. Never committed.
   */
  'agent/seating/read': { params: Record<string, never>; result: MachineSeating }
  /**
   * Sets one Agent's seats on this machine, replacing its `prefer` here, or
   * clears them (`seats: null`) so its `prefer` applies again. Every other
   * entry is kept as written. `expected`, when present, is the entry the edit
   * was built from (`null` means there was no entry); a different current entry
   * refuses the edit rather than replacing it. Omitting it keeps last-write-wins
   * for non-editor callers. Refused while the file as a whole cannot be read,
   * so a hand-edit is never written over; an empty list is refused too — it is
   * not a way to clear. Every window is told once for each write
   * (`agent/changed`); a set that would change nothing writes nothing, and
   * tells nothing.
   */
  'agent/seating/set': {
    params: {
      readonly id: string
      readonly seats: readonly FlowSeat[] | null
      readonly expected?: readonly FlowSeat[] | null
    }
    result: MachineSeating
  }
  /**
   * Writes a new Agent — *Save as an Agent* — to this machine (`to: 'user'`)
   * or to a project, and answers its entry. `seat` is the seat the
   * conversation it is saved from is on: saved to this machine it is the
   * Agent's `prefer`; saved to a project, `prefer` names its runtime alone and
   * this machine's `seating.json` keeps the exact seat, because a committed
   * model name breaks the Agent on every other machine. The brief is a skeleton
   * to be written in the editor. An Agent by that name already there is a
   * refusal, never an overwrite.
   */
  'agent/create': {
    params: WorkspaceSelection & {
      readonly name: string
      readonly description?: string
      /** Written as `ceiling:`; `permission:` is read only for compatibility. */
      readonly ceiling: CeilingLevel
      readonly seat: FlowSeat
      readonly to: 'user' | 'project'
      readonly project?: string
    }
    result: AgentEntry
  }
  'agent/ceiling/preview': {
    params: WorkspaceSelection & {
      readonly id: string
      readonly origin: 'user' | 'project'
      readonly project?: string
      readonly level: CeilingLevel
    }
    result: CeilingUpdate
  }
  'agent/ceiling/write': {
    params: WorkspaceSelection & {
      readonly id: string
      readonly origin: 'user' | 'project'
      readonly project?: string
      readonly level: CeilingLevel
      readonly digest: string
    }
    result: AgentEntry
  }
  /**
   * Phase 12, Task 5: what an Agent declares (`skills:`/`mcp:`) and what
   * each measured runtime build can actually do with each kind, for the
   * Agent page. A front door — it never loads anything, and never accepts a
   * loaded state or a digest from the caller: everything here is read back
   * from the same catalog/trust machinery a real Seat opening consults.
   */
  'attachment/agent': {
    params: WorkspaceSelection & { readonly id: string; readonly origin: AgentOrigin; readonly project?: string }
    result: AgentAttachmentsView
  }
  /** Previews exactly the `skills:`/`mcp:` lines a write would change, touching nothing else. */
  'attachment/edit/preview': {
    params: WorkspaceSelection & {
      readonly id: string
      readonly origin: 'user' | 'project'
      readonly project?: string
      readonly skills: readonly string[]
      readonly mcp: readonly string[]
    }
    result: AttachmentEditPreview
  }
  /** Writes exactly the previewed edit, bound to the digest that preview showed. */
  'attachment/edit/write': {
    params: WorkspaceSelection & {
      readonly id: string
      readonly origin: 'user' | 'project'
      readonly project?: string
      readonly skills: readonly string[]
      readonly mcp: readonly string[]
      readonly digest: string
    }
    result: AgentEntry
  }
  /** Reads `NOTES.md` beside an Agent's file. A missing file is `text: null`, never created by reading it. */
  'attachment/notes': {
    params: WorkspaceSelection & { readonly id: string; readonly origin: AgentOrigin; readonly project?: string }
    result: AgentNotesView
  }
  /** Clears `NOTES.md` to empty — an explicit action bound to the exact digest shown. */
  'attachment/notes/clear': {
    params: WorkspaceSelection & { readonly id: string; readonly origin: 'user' | 'project'; readonly project?: string; readonly digest: string }
    result: AgentNotesView
  }
  /**
   * What a person is asked to approve before this Agent's declared content
   * may ever load for the named runtime: the exact bundle bytes, never a
   * promise to fetch them again later. `runtime` and every other fact in the
   * answer (ceiling, incarnation, build) are host-derived; a client cannot
   * supply them.
   *
   * `root` is required, unlike the `project?` an Agent's own file operations
   * take: trust is bound to the *repository this Seat will actually open in*
   * (`evidence/seen.ts`'s own incarnation, the same call `seatAgent` makes
   * with the Seat's real `cwd`), which for a `user`-origin Agent is never the
   * Agent's own folder — the two can be, and normally are, different
   * directories entirely. Reviewing without naming that root would bind
   * trust to the wrong incarnation, and a later Seat opened in the project
   * a person actually meant would find nothing approved.
   */
  'attachment/review': {
    /**
     * `runtime` is optional and best left out: without it the host reviews
     * for the runtime `agent/seat` would choose for this Agent by default,
     * so what a person approves is what the Seat will actually check.
     */
    params: WorkspaceSelection & { readonly id: string; readonly origin: AgentOrigin; readonly root: string; readonly runtime?: string }
    result: AttachmentReview
  }
  /**
   * Records a person's approval of exactly the reviewed token. A review that
   * showed any value only as set (`AttachmentReview.hidden`) is refused unless
   * `acknowledgeHidden` says the person knows what those values are.
   */
  'attachment/approve': { params: { readonly token: string; readonly acknowledgeHidden?: boolean }; result: null }
  /** A Seat's frozen attachment identities and load history, by immutable Seat id — never by an Agent's current name or file. */
  'attachment/seat': { params: { readonly seat: SeatId }; result: SeatAttachmentsRecord | null }
  /**
   * *Customize…*: copies the Agent found at `from` to this machine or to a
   * project, where the copy shadows it, and answers the copy's entry. Refused
   * where the copy would itself be shadowed by what it copies.
   */
  'agent/copy': {
    params: WorkspaceSelection & {
      readonly id: string
      readonly from: AgentOrigin
      readonly to: 'user' | 'project'
      readonly project?: string
    }
    result: AgentEntry
  }
  /** *Remove…*: moves a user or project Agent's folder to the Trash. Needs the desktop app; what ships cannot be removed. */
  'agent/remove': {
    params: WorkspaceSelection & { readonly id: string; readonly origin: 'user' | 'project'; readonly project?: string }
    result: null
  }
  /** Shows the file an Agent comes from in the OS file browser — the winner, or the copy at `origin`. Needs the desktop app. */
  'agent/reveal': {
    params: WorkspaceSelection & { readonly id: string; readonly origin?: AgentOrigin; readonly project?: string }
    result: null
  }

  /**
   * A conversation's Seat record: the latest Seat the desk kept it as, with how
   * it ended, or null when the desk never seated it. Read-only, as the record
   * is: it is written once, when the seat is kept, and closed once.
   */
  'evidence/seat': {
    params: { readonly runtime: string; readonly sessionId: string }
    result: SeatRecord | null
  }
  /**
   * A project's named checks — `.harnessdesk/checks.yml` at the top of its main
   * checkout, as committed at its `HEAD` — each command verbatim, with whether
   * this machine has approved it for this generation of the file, whether the
   * working copy differs from what is committed, and every problem with the
   * file, where it is. Reads; never runs anything. `project` is held to the
   * folders the person opened.
   */
  'evidence/checks': {
    params: { readonly project: string }
    result: ProjectChecks
  }
  /**
   * A room's evidence: for each card that carries any, the latest fact of each
   * kind the desk observed — each named check apart — and how it stands now
   * against its branch, with the Seat that produced it in words; the named
   * checks running for it; and the checks its project names. Read on demand;
   * every change after is pushed whole, as `evidence/changed`.
   */
  'evidence/board': {
    params: { readonly room: string }
    result: BoardEvidence
  }
  /**
   * Runs one of the room's project's named checks for a card, and answers once
   * it has started: what it observed arrives as the room's evidence.
   *
   * Security-critical. A command a repository names runs only after a person
   * has approved it, verbatim, on this machine, for this repository and this
   * generation of its checks file as committed; until then — and again
   * whenever the file changes in any way — nothing runs, and the call is
   * refused `checkUnseen` with the command and the file's generation as data
   * (`CheckUnseen`). The person's answer is the same call with `seen` and
   * `digest` set to exactly what they were shown, which runs only while the
   * file is still exactly that. It runs with the person's own authority.
   */
  'evidence/check/run': {
    params: {
      readonly room: string
      readonly card: number
      readonly name: string
      /** The answer: the command exactly as it was shown… */
      readonly seen?: string
      /** …and the checks file it was shown from (`CheckUnseen.digest`). */
      readonly digest?: string
    }
    result: { readonly started: true }
  }

  'git/record/list': {
    params: { readonly root: string; readonly branch?: string; readonly number?: number; readonly view?: 'all' | 'outside' | 'refused'; readonly limit?: number; readonly before?: string }
    result: { readonly repository: string | null; readonly entries: readonly ForgeGitEntry[]; readonly counts: { readonly all: number; readonly outside: number; readonly refused: number } }
  }
  'git/record/attribute': { params: { readonly root: string; readonly branch: string; readonly sha: string }; result: ForgeRequester | 'outside' }

  'git/status': { params: { readonly root: string; readonly expectedFolder?: WorkspaceFolderBinding }; result: GitStatus | null }
  /**
   * The message git has waiting for the commit that concludes a stopped
   * merge, cherry-pick or revert (`MERGE_MSG`), its comment lines taken out
   * as `git commit` would. Null when nothing is underway or none was written.
   */
  'git/concludingMessage': { params: { readonly root: string }; result: { readonly message: string | null } }
  /**
   * How long the conflict markers git writes into a file are: seven, or the
   * file's `conflict-marker-size` attribute. `path` is relative to the
   * repository's top, as `git/status` gives it.
   */
  'git/conflictMarkerSize': { params: { readonly root: string; readonly path: string }; result: { readonly size: number } }
  'git/branches': {
    /** `withBase` also counts the commits each branch has beyond the project's base (`aheadOfBase`; null when no base is named). */
    params: { readonly root: string; readonly expectedFolder?: WorkspaceFolderBinding; readonly withBase?: boolean }
    result: readonly { readonly name: string; readonly current: boolean; readonly committedAt: number; readonly aheadOfBase?: number | null }[]
  }
  /**
   * Checks a branch out (creating it when `create`); refuses on a dirty tree.
   * Also refuses, with the code `commitsLeft` and `{ count, at, leave }`, when
   * the checkout is on no branch and has commits no branch, tag or remote has.
   * `at` is the newest. Sent back, `leave` is the person's yes to leaving
   * exactly those: with others there, it is refused again.
   */
  'git/checkout': {
    params: { readonly root: string; readonly branch: string; readonly create?: boolean; readonly leave?: string }
    result: { readonly branch: string }
  }
  /** The host's current comparison and the originating conversation's saved explanation. */
  'walkthrough/read': { params: WalkthroughAddress; result: WalkthroughView }
  /** Sends an ordinary turn only if the comparison the person saw still matches. */
  'walkthrough/write': { params: WalkthroughAddress & { readonly change: string }; result: WalkthroughView }
  /** Cancels just this request while it still waits in the ordinary queue. */
  'walkthrough/cancel': { params: WalkthroughAddress & { readonly id: string }; result: WalkthroughView }

  'git/diff': {
    /** `uncommitted`: against the last commit, what is staged included, so a file is there once. */
    params: { readonly root: string; readonly path?: string; readonly staged?: boolean; readonly uncommitted?: boolean }
    result: { readonly diff: string }
  }
  /**
   * A page of history. Tolerant on purpose: a folder that is not a
   * repository, or a repository before its first commit, is an empty page
   * rather than an error — `git/refs` is where "not a repository" is stated.
   */
  'git/log': {
    params: {
      readonly root: string
      readonly scope?: GitLogScope
      readonly skip?: number
      readonly limit?: number
      readonly query?: string
      readonly search?: GitLogSearch
    }
    result: GitLogPage
  }
  /** Null when `root` is not inside a repository. */
  'git/refs': { params: { readonly root: string }; result: GitRefsSummary | null }
  'git/commit': {
    params: { readonly root: string; readonly sha: string }
    result: GitCommitDetail
  }
  /** One file's patch at one commit; a merge is shown against its first parent. */
  /** Bounded UTF-8 prose from a regular file at an immutable commit; null for missing, binary or oversized files. */
  'git/fileAtRevision': {
    params: { readonly root: string; readonly sha: string; readonly path: string }
    result: { readonly text: string; readonly bytes: number } | null
  }
  'git/commitDiff': {
    params: { readonly root: string; readonly sha: string; readonly path: string }
    result: { readonly diff: string }
  }
  /** Each of these commits with its whole patch, in the order asked: the commits a card's figures count. At most `COUNTED_COMMITS`. */
  'git/commitPatches': {
    /** `merges`: a merge is read too, against the branch it was made on; without it, it has no patch. */
    params: { readonly root: string; readonly shas: readonly string[]; readonly merges?: boolean }
    result: { readonly commits: readonly { readonly sha: string; readonly subject: string; readonly diff: string }[] }
  }
  /** Creates a branch at a commit; with `checkout`, switches to it (refusing on a dirty tree). */
  'git/createBranch': {
    params: {
      readonly root: string
      readonly name: string
      readonly at: string
      readonly checkout?: boolean
      /** With `checkout`, as in `git/checkout`. */
      readonly leave?: string
    }
    result: { readonly branch: string }
  }
  /**
   * Stages and commits: the named files exactly (untracked ones included,
   * a staged rename widened to carry its origin), or, without `paths`,
   * everything — which is the only shape that concludes a merge, a
   * cherry-pick or a revert. Naming paths during one of those refuses, as
   * does an explicitly empty list; neither widens quietly to everything.
   */
  'git/commitAll': {
    params: { readonly root: string; readonly message: string; readonly paths?: readonly string[] }
    /** `note` says where edits are that Git set aside for the merge and could not put back. */
    result: { readonly sha: string; readonly note?: string }
  }
  /** Stages the named files — a new file, an edit or a deletion — and nothing else. Paths are repository-relative. */
  'git/stage': { params: { readonly root: string; readonly paths: readonly string[] }; result: null }
  /** Takes the named files out of the index; their work stays in the tree. A staged rename comes back whole. */
  'git/unstage': { params: { readonly root: string; readonly paths: readonly string[] }; result: null }
  /**
   * Puts the named files' working tree back to what is staged. A change cannot
   * be recovered afterwards from the desk, except for a new file, which goes to
   * the Trash. A conflicted file and a folder are refused; a file with nothing
   * to discard is left alone.
   */
  'git/discard': {
    params: { readonly root: string; readonly paths: readonly string[] }
    result: { readonly restored: readonly string[]; readonly trashed: readonly string[] }
  }
  /**
   * Pulls the current branch from what it tracks. A conflicted merge stays
   * in the working tree with its files named; resolve and commit concludes
   * it — the same posture `git/merge` takes.
   */
  'git/pull': { params: { readonly root: string }; result: GitMergeOutcome }
  /** Pushes the current branch; a first push sets upstream on origin itself. */
  /** `branch` is the branch the person was offered to push; a checkout on another branch now is refused. */
  'git/push': { params: { readonly root: string; readonly branch?: string }; result: { readonly summary: string } }
  /** Fetches every remote, pruning remote-tracking refs their remote dropped. */
  'git/fetch': { params: { readonly root: string }; result: { readonly summary: string } }
  /** Merges a revision into the current branch; conflicts stay, named. */
  'git/merge': {
    params: { readonly root: string; readonly ref: string; readonly expectedBranch?: string }
    result: GitMergeOutcome
  }
  /**
   * Abandons a merge underway (`git merge --abort`). Names the merge it was
   * shown — its `MERGE_HEAD`, and its branch when it had one — and is refused
   * when none is underway or the one underway is another.
   */
  'git/mergeAbort': { params: { readonly root: string; readonly mergeHead: string; readonly branch?: string; readonly attempt?: string }; result: { readonly summary: string } }
  /** Rebases the current branch onto a revision; a conflict aborts it whole. */
  'git/rebase': {
    params: { readonly root: string; readonly onto: string }
    result: { readonly summary: string }
  }
  /** Checks a commit out detached; refuses on a dirty tree. `leave` as in `git/checkout`. */
  'git/checkoutCommit': { params: { readonly root: string; readonly sha: string; readonly leave?: string }; result: null }
  'git/renameBranch': {
    params: { readonly root: string; readonly from: string; readonly to: string }
    result: null
  }
  /** Deletes a branch; unmerged work refuses unless `force`, the current branch always. */
  'git/deleteBranch': {
    params: { readonly root: string; readonly name: string; readonly force?: boolean }
    result: null
  }
  /** A tag at a commit — annotated when it carries a message. */
  'git/createTag': {
    params: { readonly root: string; readonly name: string; readonly at: string; readonly message?: string }
    result: null
  }
  'git/deleteTag': { params: { readonly root: string; readonly name: string }; result: null }
  /**
   * Moves the current branch to a commit. `hard` erases uncommitted work;
   * the dialog that sends it says so in red and asks again. A hard reset that
   * would replace files Git does not track is refused with
   * `ignoredFilesInTheWay`: `data.files` names every one, and `data.seen` sent
   * back as `overwriteIgnored` is the person's yes to exactly those as they
   * were. One that is new or has changed asks again.
   */
  'git/reset': {
    params: { readonly root: string; readonly to: string; readonly mode: GitResetMode; readonly overwriteIgnored?: string }
    result: null
  }
  /** Reverts one commit (a merge against its first parent); conflicts stay, named. */
  'git/revert': { params: { readonly root: string; readonly sha: string }; result: GitMergeOutcome }
  /** Cherry-picks one commit onto the current branch; merge commits refuse. */
  'git/cherryPick': { params: { readonly root: string; readonly sha: string }; result: GitMergeOutcome }
  /** Sets the working tree aside, untracked files included. */
  'git/stashSave': { params: { readonly root: string; readonly message?: string }; result: null }
  /**
   * Applies a stash (`pop` drops it too); on conflict the entry is kept.
   * `sha` is the stash that was shown: its place in the list, `ref`, moves
   * whenever any worktree of the repository makes or drops one. Gone from the
   * list is a refusal. Without it the place alone counts, as from an older caller.
   */
  'git/stashApply': {
    params: { readonly root: string; readonly ref: string; readonly sha?: string; readonly pop?: boolean }
    result: GitMergeOutcome
  }
  /** Drops a stash for good; `sha` as in `git/stashApply`. */
  'git/stashDrop': { params: { readonly root: string; readonly ref: string; readonly sha?: string }; result: null }
  /** One commit as a mail-format patch, the text `git am` takes. */
  'git/patch': {
    params: { readonly root: string; readonly sha: string }
    result: { readonly patch: string }
  }
  /**
   * Whether `ancestor` is reachable from `descendant` (`merge-base
   * --is-ancestor`): what decides that a diff between them is work done since,
   * not another branch's difference after a checkout or a reset.
   */
  'git/isAncestor': {
    params: { readonly root: string; readonly ancestor: string; readonly descendant: string }
    result: { readonly ancestor: boolean }
  }
  /**
   * Compare two trees, optionally starting at their merge base when one exists. `without`, a commit, leaves out what
   * came in from there since `from`; refused where that cannot be told apart.
   */
  'git/diffRange': {
    params: { readonly root: string; readonly from: string; readonly to: string; readonly fromMergeBase?: boolean; readonly without?: string }
    result: { readonly diff: string }
  }
  /**
   * Where "open a pull request for this branch" goes on the branch's forge.
   * Null when the remote is not a forge whose compare page is well-known.
   */
  'git/pullRequestUrl': {
    params: { readonly root: string; readonly branch: string }
    result: { readonly url: string | null }
  }

  // -- worktrees, as a git client manages them
  //
  // The `worktree/*` methods above are the session plane's: HarnessDesk cuts
  // a disposable checkout for a conversation and only ever removes its own.
  // These are the repository's, listed and managed whoever made them — the
  // person is at the wheel here, so the refusals are git's plus one of ours:
  // the main checkout is never removable, and a new worktree is made beside
  // the repository rather than at any path the socket names.
  /** Every checkout of the repository, with what each one is holding. */
  'git/worktrees': { params: { readonly root: string }; result: readonly GitWorktree[] }
  /**
   * Adds a worktree at `path` — relative to the repository's parent, which
   * is also the only place one may land. Refuses a path that already exists.
   */
  'git/worktreeAdd': {
    params: {
      readonly root: string
      readonly path: string
      readonly checkout: GitWorktreeCheckout
    }
    result: { readonly path: string; readonly branch: string | null }
  }
  /** Everything removing this worktree would delete, with the digest to confirm against. */
  'git/worktreeInventory': {
    params: { readonly root: string; readonly path: string }
    result: GitWorktreeInventory
  }
  /**
   * Removes a worktree. Refuses the main checkout always, and one holding
   * uncommitted work unless `force` — the dialog names the files first. The
   * branch is kept either way. A detached commit must remain reachable after
   * removal.
   *
   * A worktree with anything to lose — uncommitted *or* ignored, since git
   * deletes both — must carry `expect`, the `stateId` of the inventory the
   * caller was shown. A stale one is refused rather than obeyed: `force` is
   * authority over work someone saw, not over whatever is there by the time
   * the call lands. `partlyInGit` is the same for that part of the inventory.
   */
  'git/worktreeRemove': {
    params: {
      readonly root: string
      readonly path: string
      readonly force?: boolean
      readonly expect?: string
      readonly partlyInGit?: string
    }
    result: { readonly branch: string | null }
  }
  /** Drops the administrative records of worktrees whose directories are gone. */
  'git/worktreePrune': {
    params: { readonly root: string }
    result: { readonly summary: string; readonly removed: readonly string[]; readonly warning?: string }
  }
  /** Locks a worktree against pruning, or unlocks it. */
  'git/worktreeLock': {
    params: {
      readonly root: string
      readonly path: string
      readonly locked: boolean
      readonly reason?: string
    }
    result: null
  }
  /** Moves a worktree's directory, keeping git's record of it correct. */
  'git/worktreeMove': {
    params: { readonly root: string; readonly from: string; readonly to: string }
    result: { readonly path: string }
  }

  // -- extension plane
  'plugin/list': { params: Record<string, never>; result: readonly PluginInstance[] }
  'plugin/setEnabled': {
    params: { readonly pluginId: string; readonly enabled: boolean }
    result: null
  }
  'plugin/configure': {
    params: { readonly pluginId: string; readonly config: Readonly<Record<string, unknown>> }
    result: null
  }
  /**
   * Reads a plugin's manifest without installing or importing anything.
   * `projectPlugin`: the Install was started from that plugin's row of the
   * open project's plugins, and the package is held to what the project
   * names for it, the plugin id first.
   */
  'plugin/inspect': {
    params: {
      readonly specifier: string
      readonly projectPlugin?: string
      /** Holds a git source to this full commit, even if its tag has moved. */
      readonly gitCommit?: string
    }
    result: {
      readonly id: string
      readonly name: string
      readonly description?: string
      readonly version?: string
      readonly source: PluginSource
      /** Plain-language lines describing what it is asking for. */
      readonly permissions: readonly string[]
      readonly alreadyInstalled: boolean
      /** The sha256 of the manifest shown; the install that follows passes it back. */
      readonly manifestDigest: string
      /** This review, by an id of its own; the install that answers it passes it back. */
      readonly review?: string
      /**
       * Why it will not be installed, in a sentence: a program or a system
       * this computer lacks, or — with `projectPlugin` — another plugin, or a
       * version or a build the project does not accept. The install is refused with the same words.
       */
      readonly refused?: string
      /** The digest of the whole package read (`PluginInstallRecord.digest`). */
      readonly packageDigest?: string
      /** When a plugin with this id is installed: only what this package changes in its grants. */
      readonly update?: PluginUpdateReview
      /** When a plugin with this id is installed and came from another place: it takes over what that one kept. */
      readonly replaces?: PluginReplaces
      /** The proposed APIs its manifest names; it starts only where they are allowed. */
      readonly proposedApi?: readonly string[]
      /** The steps it declares, and how each will start on this desk, the person's own kept choices counted in. */
      readonly steps?: readonly import('./plugin-actions.js').PluginReviewStep[]
      /** It declares steps in a list the host cannot read, so it has none and each is asked about, every time. */
      readonly stepsUnread?: true
      /** Labels of secrets kept from an earlier install of this id that this package would sign with again. */
      readonly keptSecrets?: readonly string[]
    }
  }
  /**
   * Installs what `plugin/inspect` showed. `manifestDigest` is the one it
   * reported: a package whose manifest has changed since is refused, so what
   * the person agreed to is what is installed.
   */
  'plugin/install': {
    params: {
      readonly specifier: string
      readonly manifestDigest: string
      readonly projectPlugin?: string
      /** The digest `plugin/inspect` reported for the package shown. */
      readonly packageDigest?: string
      /** The commit `plugin/inspect` reported in its git source. */
      readonly gitCommit?: string
      /**
       * The review the person answered. The install is refused when what that
       * one showed has changed: the place the package comes from, the
       * installed copy, or the plugins it calls or that call it. Without it
       * no new call between plugins is agreed to, and a copy from another
       * place is not replaced.
       */
      readonly review?: string
    }
    result: { readonly pluginId: string }
  }
  /**
   * The open project's `.harnessdesk/plugins.json`: each plugin it names, as
   * it stands on this desk, with the reason when it is not ready. Null with
   * no project open.
   */
  'plugin/project/read': { params: Record<string, never>; result: ProjectPlugins | null }
  /**
   * Pins an installed plugin in the open project's file: its version range,
   * build digest and source, the entry's settings kept. Answers the
   * project as it then stands.
   */
  'plugin/project/pin': { params: { readonly pluginId: string }; result: ProjectPlugins }
  /**
   * Removes an installed plugin, the data it saved, and its stored secrets unless `keepSecrets`. `expectNoData`: the
   * person was asked without a word about saved data, so it is refused, with the plugin left as it was, when there is some.
   */
  'plugin/uninstall': { params: { readonly pluginId: string; readonly keepSecrets?: boolean; readonly expectNoData?: boolean }; result: PluginUninstalled }
  /** Whether uninstalling a plugin deletes data it saved with the desk, in any project; null when it cannot be told. */
  'plugin/data/read': { params: { readonly pluginId: string }; result: { readonly kept: boolean | null } }
  /** What an installed plugin's process wrote to stderr lately, and how it ended: its app page's Show its log. */
  /** What this desk offers plugins: the plugin API version, the services of `ctx`, and the proposals with whether each runs here. */
  'plugin/api': { params: Record<string, never>; result: PluginApiOffer }
  /** One installed or built-in plugin by id, names and schemas only; null when the desk has none by that id. */
  'plugin/describe': { params: { readonly pluginId: string }; result: PluginDescription | null }
  'plugin/log': { params: { readonly pluginId: string }; result: { readonly lines: readonly string[] } }
  /** Whether plugins that name proposed APIs may run, and the switch that decides it in a released build. */
  'plugin/proposedApi/read': { params: Record<string, never>; result: ProposedApiState }
  /** Allow proposed APIs: plugins that name them start or stop at once. */
  'plugin/proposedApi/set': { params: { readonly allowed: boolean }; result: ProposedApiState }
  /**
   * Asks the source of each plugin installed from npm, git or the index
   * whether it has something newer, or of one plugin. Runs only when asked:
   * the window asks when Customize › Plugins opens and on Check for updates.
   * Installs nothing; an update goes through `plugin/inspect` and
   * `plugin/install` like any install.
   */
  'plugin/updates/check': { params: { readonly pluginId?: string }; result: PluginUpdatesResult }
  /**
   * Puts back the copy the plugin's last update replaced, with the manifest
   * the person agreed to for it, and keeps the newer copy in its place, so a
   * second rollback undoes the first.
   */
  'plugin/rollback': { params: { readonly pluginId: string }; result: null }
  /** The plugin index, read again from its address when `refresh` is true. */
  'plugin/index/read': { params: { readonly refresh?: boolean }; result: PluginIndexState }
  /** Sets the plugin index's address, `https://` or `file://`, or clears it with null; reads it at once. */
  'plugin/index/set': { params: { readonly url: string | null }; result: PluginIndexState }
  /**
   * The reload door, for `harnessdesk plugin dev`: loads the plugin installed
   * by path from `folder` again, from that folder, after a save that checked
   * clean. It never installs, never turns a plugin on and never changes what
   * one may do: a changed manifest loads nothing and asks the person in the
   * window. `fingerprint` is `folderFingerprint` of the folder as it was
   * checked; a folder that has changed since is not copied.
   */
  'plugin/reload': {
    params: { readonly folder: string; readonly fingerprint: string }
    result: PluginReloadResult
  }
  /** Whether the command line may reload plugins here, and the switch that decides it in a released build. */
  'plugin/reload/read': { params: Record<string, never>; result: PluginReloadState }
  /** Reload from the command line, on or off. */
  'plugin/reload/allow': { params: { readonly allowed: boolean }; result: PluginReloadState }

  // -- a plugin's secrets (window only). Values go in once and never come back.
  /** What each secret a plugin declares is: set or not, whose, and its role. Never a value. */
  'plugin/secrets/list': {
    params: { readonly pluginId: string }
    result: import('./plugin-secrets.js').PluginSecretsView
  }
  /** Stores or replaces one declared secret's value, encrypted on the host. Answers the list, without the value. */
  'plugin/secrets/set': {
    params: import('./plugin-secrets.js').PluginSecretWrite
    result: import('./plugin-secrets.js').PluginSecretsView
  }
  /** Forgets one secret's stored value. Absent is success. */
  'plugin/secrets/remove': {
    params: { readonly pluginId: string; readonly name: string }
    result: import('./plugin-secrets.js').PluginSecretsView
  }

  'capability/list': {
    params: { readonly kind: ContributionKind } & ScopeQuery
    result: readonly CapabilityContribution[]
  }
  'command/run': {
    params: {
      readonly name: string
      readonly argument: string
      readonly runtime?: RuntimeId
      readonly sessionId?: SessionId
      /** The plugin whose command it is, by instance id: a panel's button runs its own plugin's command and no other. */
      readonly owner?: string
      /** `owner`'s own screen asked (`app.run`): the command must be one it was granted, and the person is always asked. */
      readonly screen?: boolean
    }
    result: {
      readonly handled: boolean
      readonly ask?: import('./phone-cards.js').CommandAsk
      readonly refusal?: string
    }
  }
  /** Answers the desk's question about the exact command call it is holding. */
  'command/answer': {
    /** `withdrawn` says nobody answered, whatever `yes` says: what asked is gone. The record then says so, and not that the person refused. */
    params: { readonly ask: string; readonly yes: boolean; readonly withdrawn?: boolean }
    result: { readonly handled: boolean }
  }
  /** A context chip's text, produced by its plugin when the message is sent. */
  'context/resolve': {
    params: {
      readonly id: string
      readonly ref?: string
      readonly runtime?: RuntimeId
      /* Which conversation is asking. A provider that remembers anything
         remembers it per conversation, so a chip resolved without this is
         asking a question about nobody: `Last test run` looked up a session
         that had never run anything and refused the send. */
      readonly sessionId?: SessionId
      readonly workspaceRoot?: string
    }
    /** `image` when the provider took a picture — a screenshot chip. */
    result: { readonly label: string; readonly text: string; readonly image?: ContextImage }
  }
  /** A chip provider's references, before the person chooses what to attach. */
  'context/suggest': {
    params: {
      readonly id: string
      readonly query: string
      readonly runtime?: RuntimeId
      readonly sessionId?: SessionId
      readonly workspaceRoot?: string
    }
    result: readonly ContextSuggestion[]
  }

  // -- the backend's own extension plane, surfaced not replaced
  'runtime/catalog': {
    params: { readonly runtime: RuntimeId; readonly cwd?: string }
    result: RuntimeCatalog
  }
  'runtime/apps/search': {
    params: { readonly runtime: RuntimeId; readonly query: string; readonly cursor?: string | null }
    result: { readonly apps: readonly RuntimePlugin[]; readonly nextCursor?: string | null }
  }
  'runtime/plugin/install': {
    params: { readonly runtime: RuntimeId; readonly marketplace: string; readonly pluginName: string }
    result: null
  }
  'runtime/plugin/uninstall': {
    params: { readonly runtime: RuntimeId; readonly pluginId: string }
    result: null
  }
  'runtime/mcp/list': {
    params: { readonly runtime: RuntimeId; readonly cwd?: string }
    result: readonly McpServer[]
  }
  'runtime/mcp/login': {
    params: { readonly runtime: RuntimeId; readonly name: string }
    result: { readonly url: string }
  }
  'runtime/mcp/reload': { params: { readonly runtime: RuntimeId }; result: null }
  'runtime/imports/detect': {
    params: { readonly runtime: RuntimeId; readonly cwd?: string }
    result: readonly ImportableConfig[]
  }
  'runtime/imports/apply': {
    params: { readonly runtime: RuntimeId; readonly items: readonly ImportableConfig[] }
    result: null
  }

  'computer/state': { params: Record<string, never>; result: ComputerState }
  'computer/configure': { params: { settings: ComputerSettings }; result: ComputerState }
  'computer/requestPermissions': { params: Record<string, never>; result: ComputerState }
  'computer/openPermissionSettings': { params: { permission: ComputerPermission }; result: void }
  // This computer's apps on a paired phone (docs/phone-screen.md). The phone link adds `device`; the window's calls
  // carry none and reach only `screen/state`, `screen/settings/update` and Stop.
  'screen/state': { params: import('./screen.js').ScreenStateParams; result: import('./screen.js').ScreenState }
  'screen/windows': { params: import('./screen.js').ScreenWindowsParams; result: import('./screen.js').ScreenWindowList }
  'screen/apps': { params: import('./screen.js').ScreenAppsParams; result: { readonly apps: readonly import('./screen.js').ScreenApp[] } }
  'screen/icons': { params: import('./screen.js').ScreenIconsParams; result: import('./screen.js').ScreenIcons }
  'screen/start': { params: import('./screen.js').ScreenStartParams; result: import('./screen.js').ScreenStarted }
  'screen/viewport': { params: import('./screen.js').ScreenViewportParams; result: import('./screen.js').ScreenViewportResult }
  'screen/input': { params: import('./screen.js').ScreenInputParams; result: Record<string, never> }
  'screen/keyframe': { params: import('./screen.js').ScreenKeyframeParams; result: Record<string, never> }
  'screen/stats': { params: import('./screen.js').ScreenStatsParams; result: Record<string, never> }
  'screen/stop': { params: import('./screen.js').ScreenStopParams; result: { readonly restored: boolean } }
  'screen/settings/update': { params: { readonly enabled: boolean }; result: import('./screen.js').ScreenState }
  'simulator/state': { params: Record<string, never>; result: SimulatorState }
  'simulator/setDefault': { params: { udid: string | null }; result: string | null }
  'simulator/boot': { params: { udid: string }; result: void }
  'simulator/remove': { params: { udid: string }; result: void }
  'simulator/frame': { params: { udid: string }; result: IosFrame }
  'simulator/tap': { params: { udid: string; x: number; y: number; frameId: string }; result: { readonly outcome: 'tapped' | 'stale'; readonly frame: IosFrame } }
  'app/features/repair': { params: Record<string, never>; result: DeskFeatureState }
  'app/features/read': { params: Record<string, never>; result: DeskFeatureState }
  'app/features/set': { params: { feature: 'lead' | 'mobile'; enabled: boolean }; result: DeskFeatureState }
  'app/state/get': { params: Record<string, never>; result: Readonly<Record<string, unknown>> }
  /** Merge one quiet message with the host's current read, clear and mute memory. */
  'app/inbox/keepInfo': { params: { readonly entry: RuntimeInboxEntry }; result: Readonly<Record<string, unknown>> }
  'app/state/set': {
    params: { readonly patch: Readonly<Record<string, unknown>>; readonly noticeBase?: Readonly<Record<string, unknown>> }
    result: Readonly<Record<string, unknown>>
  }
  /** Window only. The words written in a message box and not sent, which the desk keeps over a quit. */
  'app/unsent/get': { params: Record<string, never>; result: readonly import('./unsent.js').UnsentMessage[] }
  /**
   * Window only. What one box holds now, or null once it was sent or cleared. `kept` is false for one too long to keep.
   * `over` are the prints (`unsentPrint`) of what the window knows the desk can hold there: first what it last
   * confirmed, '' for nothing, then what it was told since. `again` marks what nobody just wrote: told as the
   * window connects, or after a send or a change under Restore. It is refused, with `gone`, over words that `over`
   * does not name, since another window wrote those, and for the confirmed words in a box that was sent or cleared meanwhile.
   * A null clears only words that `over` names: others stay, with `gone`, and without `over` whatever is there stays.
   */
  'app/unsent/keep': { params: { readonly key: string; readonly draft: import('./unsent.js').UnsentMessage['draft'] | null; readonly again?: true; readonly over?: readonly string[] }; result: { readonly kept: boolean; readonly gone?: true } }
  /**
   * Window only. Remembers Allow without asking (`allow`) or Ask me for one
   * saved project's next conversations, read and changed on the host in one
   * step; every window is told through `app/approvals/changed`.
   */
  'app/approvals/remember': { params: { readonly path: string; readonly allow: boolean }; result: ApprovalsFoldersSnapshot }

  /**
   * Window only. The person is using this window. What the desk may start by itself while nobody is there reads it; no
   * record is kept of it.
   */
  'app/here': { params: Record<string, never>; result: Record<string, never> }

  /**
   * Window only. An answer just came in the conversation `at` (`lead`, or `chat:<runtime>:<session>`) while the window
   * shows it and somebody is at it, so their phones need no alert about it. `idleMs`: how long ago the window was last
   * used, which must be since they last wrote there from a phone. No record is kept of it.
   */
  'app/looking': { params: { readonly at: string; readonly idleMs: number }; result: Record<string, never> }

  /**
   * Window only. Which window speaks over this connection, and which load of its page (`page`), or, with `leaving`,
   * that it is closing or reloading. `taken` answers a second living page under one name, a duplicated tab's: it has to
   * take a name of its own. `gone` answers which of the windows in `ask` are known to be gone for good, so that what
   * they kept may be taken up: each to one asker. It is answered at once; ask again later for one not yet known.
   */
  'app/window': {
    params: { readonly window: string; readonly page: string; readonly leaving?: true; readonly ask?: readonly string[] }
    result: { readonly gone: readonly string[]; readonly taken?: true }
  }

  /**
   * The Chrome-like browsers installed on this machine, for the setting that
   * picks which one an agent's pages open in. Asked, not stored: somebody
   * installs Brave the week after they chose Chrome.
   */
  'app/browsers': { params: Record<string, never>; result: readonly InstalledBrowser[] }
  /** Window only. The assistants the person has answered, and the ones waiting for an answer; never on the client surface. */
  'assistants/state': { params: Record<string, never>; result: AssistantsState }
  /** Window only. The person's answer to one that is waiting. */
  'assistants/answer': { params: { readonly id: string; readonly allow: false } | { readonly id: string; readonly allow: true; readonly start: boolean; readonly settings: boolean }; result: AssistantsState }
  /** Window only. Changes what one may do. Without Read it may do nothing, so more is refused until Read is allowed. */
  'assistants/update': { params: { readonly id: string; readonly permission: AssistantPermission; readonly allowed: boolean }; result: AssistantsState }
  /** Window only. Forgets one: its connections end, and its next call asks as new. */
  'assistants/remove': { params: { readonly id: string }; result: AssistantsState }
  /** Window only. The page an assistant asked for has been opened, or a folder it asked about answered, so it is not shown again. */
  'assistants/pageOpened': { params: { readonly id: string }; result: AssistantsState }
  /** Window only. How many starts assistants may make a day, and today's count; never on the client surface. */
  'app/mcpStarts/get': { params: Record<string, never>; result: McpStartsView }
  /** Window only. Sets the daily number; a stale revision is refused. */
  'app/mcpStarts/set': {
    params: { readonly revision: number; readonly dailyStarts: number }
    result: McpStartsView
  }
  /** Window only. Which sites an agent's browser tools may use without asking, and which never. */
  'app/browserSites/get': { params: Record<string, never>; result: import('./browser-access.js').BrowserSitesView }
  /** Window only. Saved sign-ins return public metadata only. */
  'app/signIns/list': { params: Record<string, never>; result: import('./browser-access.js').SignInsView }
  'app/signIns/add': { params: import('./browser-access.js').NewSignIn; result: import('./browser-access.js').SignInsView }
  'app/signIns/replace': { params: { id: string; password: string }; result: import('./browser-access.js').SignInsView }
  'app/signIns/remove': { params: { id: string }; result: import('./browser-access.js').SignInsView }

  /** Window only. One change to Settings › Browser › Sites: the local default, or one rule added or removed. */
  'app/browserSites/set': { params: import('./browser-access.js').BrowserSitesChange; result: import('./browser-access.js').BrowserSitesView }
  /** What a paired phone reads of mention triage: every decision, newest first, read only. */
  'phone/triage/list': { params: { readonly limit?: number }; result: PhoneTriageList }

  /** The Lead's work ledger, grouped Needs you first. The window, the phone and the Lead read this one projection. */
  'lead/work/list': { params: { readonly state?: 'open' | 'all' }; result: import('./lead-work.js').LeadWorkBoard }
  /** One item with its origin and timeline. Titles, notes and facts are untrusted prose. */
  'lead/work/read': { params: { readonly id: string }; result: import('./lead-work.js').LeadWorkDetail }
  /** The Lead's only write: a note, what the item waits for, and when to remind it. Never a stage. */
  'lead/work/note': { params: import('./lead-work.js').LeadWorkNote; result: import('./lead-work.js').LeadWorkCard }
  /** The person's Done or Drop, from the window or the phone. */
  /**
   * Finds out whether a card's lines are done: runs the project checks a person approved, compares the changed files,
   * or asks another vendor's agent. Answers when it is known, or after a few seconds with the lines still `running`;
   * the board is pushed when they end. It never runs a command nobody approved on this machine.
   */
  'lead/work/check': { params: import('./lead-work.js').LeadWorkCheck; result: import('./lead-work.js').LeadWorkProved }
  /**
   * Security-critical, and a window's alone: the person's approval of the project check a line names, then its run.
   * Without `seen` and `digest`, or when the file changed since, it is refused `checkUnseen` with the command as data,
   * exactly as `evidence/check/run` is.
   */
  'lead/work/approve': { params: import('./lead-work.js').LeadWorkApprove; result: import('./lead-work.js').LeadWorkProved }
  /** The person's own word on a line: they checked it, or it is not needed. Never the Lead's to call. */
  'lead/work/judge': { params: import('./lead-work.js').LeadWorkJudge; result: import('./lead-work.js').LeadWorkCard }
  'lead/work/close': { params: import('./lead-work.js').LeadWorkClose; result: import('./lead-work.js').LeadWorkBoard }
  /** What waits on the person and the notices kept for them: the one inbox the desktop's bell and the phone list. */
  'lead/inbox/read': { params: Record<string, never>; result: import('./lead-inbox.js').LeadInbox }
  /** What changed while this device was away, and what became of each question: the same answer on every surface. */
  'lead/presence/read': { params: import('./lead-presence.js').LeadPresenceRead; result: import('./lead-presence.js').LeadPresenceView }
  /** This device has read its digest. It marks only this device's own copy. */
  'lead/presence/dismiss': { params: import('./lead-presence.js').LeadPresenceDismiss; result: import('./lead-presence.js').LeadPresenceView }
  /** The morning brief setting: whether it runs and at what time. Quiet hours come from the Lead's schedule. */
  'lead/brief/read': { params: Record<string, never>; result: import('./lead-presence.js').LeadBriefSettings }
  'lead/brief/update': { params: import('./lead-presence.js').LeadBriefUpdate; result: import('./lead-presence.js').LeadBriefSettings }
  /** Off, Observe or Act for each thing the Lead does unasked; Observe only records. Read on the phone too. */
  'lead/autonomy/read': { params: Record<string, never>; result: import('./lead-autonomy.js').LeadAutonomyView }
  'lead/autonomy/set': { params: import('./lead-autonomy.js').LeadAutonomySet; result: import('./lead-autonomy.js').LeadAutonomyView }
  /** What runs the Lead: a signed-in agent or the key. The person's choice, made at the desk; the running request stops first. */
  'lead/agent/read': { params: Record<string, never>; result: import('./lead-agent.js').LeadAgentView }
  'lead/agent/choose': { params: import('./lead-agent.js').LeadAgentChoose; result: import('./lead-agent.js').LeadAgentView }
  /** Whether one agent may work for the Lead while nobody is there. Off until the person switches it on. */
  'lead/agent/away': { params: import('./lead-agent.js').LeadAgentAwaySet; result: import('./lead-agent.js').LeadAgentView }
  /** The three sections the person writes, with versions; an edit reaches the model at its next epoch. */
  'lead/rules/read': { params: Record<string, never>; result: import('./lead-autonomy.js').LeadRulesView }
  'lead/rules/update': { params: import('./lead-autonomy.js').LeadRulesUpdate; result: import('./lead-autonomy.js').LeadRulesView }
  /** A goal's deadline, or none: the Lead reports at 80% of the time and starts no new round at 100%. */
  'lead/deadline/set': { params: import('./lead-autonomy.js').LeadDeadlineSet; result: import('./lead-autonomy.js').LeadAutonomyView }
  /** The Lead's memory: Core, Archive, the proposals waiting for the person and the versions Undo can restore. */
  'lead/memory/view': { params: Record<string, never>; result: import('./lead-memory.js').LeadMemoryView }
  /** The person's change, from Settings or a Keep chip. Every change is a version; Forget erases the text from them too. */
  'lead/memory/change': { params: import('./lead-memory.js').LeadMemoryChange; result: import('./lead-memory.js').LeadMemoryView }
  /** The Lead's proposal. The desk scans it before it reaches the inbox; it is never kept without the person unless they said so. */
  'lead/memory/propose': { params: import('./lead-memory.js').LeadMemoryProposal; result: import('./lead-memory.js').LeadMemoryProposalResult }
  /** The Lead's search over Archive and its own past conversation, summarised parts included. */
  'lead/memory/search': { params: import('./lead-memory.js').LeadMemorySearch; result: import('./lead-memory.js').LeadMemorySearchResult }
  /** The Lead sets a reminder the person asked for. The created entry is the only proof it is set; it is listed on the work board. */
  'lead/reminder/set': { params: import('./lead-work.js').LeadReminderSet; result: import('./lead-work.js').LeadReminder }
  /** Cancels a reminder that has not fired, from the Lead, the window or the phone. */
  'lead/reminder/cancel': { params: { readonly id: string }; result: import('./lead-work.js').LeadWorkBoard }
  /** The person clears a reminder that fired or was cancelled, from the window or the phone; never the Lead's (#2144). */
  'lead/reminder/clear': { params: { readonly id: string }; result: import('./lead-work.js').LeadWorkBoard }
  /** The Lead proposes a mode for one kind of unasked work. A card for the person; nothing changes until they Apply. */
  'lead/autonomy/propose': { params: import('./lead-autonomy.js').LeadAutonomyPropose; result: import('./lead-autonomy.js').LeadSettingsProposeResult }
  /** The Lead proposes words for a rule section. A card for the person; nothing changes until they Apply. */
  'lead/rules/propose': { params: import('./lead-autonomy.js').LeadRulesPropose; result: import('./lead-autonomy.js').LeadSettingsProposeResult }
  /** The person's Apply or No on a proposal card, from the window or a phone. Never on the Lead's door. */
  'lead/settings/decide': { params: import('./lead-autonomy.js').LeadSettingsDecide; result: import('./lead-autonomy.js').LeadAutonomyView }

  // A project's say over the steps its plugins declare (`plugin-actions.ts`). Read and set by the person; the Lead
  // proposes a mode and never sets one.
  /** The table for one project: every action an installed plugin declares, and the mode in force for it there. */
  'consent/policy/read': { params: import('./plugin-actions.js').ConsentPolicyRead; result: import('./plugin-actions.js').ConsentPolicyView }
  /** The person's mode for one row, or null to go back to the plugin's default. Act only where a lasting yes is allowed. */
  'consent/policy/set': { params: import('./plugin-actions.js').ConsentPolicySet; result: import('./plugin-actions.js').ConsentPolicyView }
  /** The Lead proposes a mode for one row. The row shows it; nothing changes until the person applies it. */
  'consent/policy/propose': { params: import('./plugin-actions.js').ConsentPolicyPropose; result: import('./plugin-actions.js').ConsentProposeResult }
  /** Host-owned Flow questions for the person. */
  'consent/pending/read': { params: { readonly run?: string }; result: readonly import('./plugin-actions.js').PendingConsentView[] }
  'consent/pending/answer': { params: import('./plugin-actions.js').PendingConsentAnswer; result: { readonly recorded: true } }
  /** The person's No to a proposed mode. */
  'consent/policy/decline': { params: import('./plugin-actions.js').ConsentPolicyDecline; result: import('./plugin-actions.js').ConsentPolicyView }
}

/** One browser HarnessDesk found, and can start with remote debugging. */
export interface InstalledBrowser {
  readonly name: string
  readonly path: string
}

export type HostMethodName = keyof HostMethods
export type HostParams<M extends HostMethodName> = HostMethods[M]['params']
export type HostResult<M extends HostMethodName> = HostMethods[M]['result']

// ------------------------------------------------------------------ envelopes

export interface WireRequest<M extends HostMethodName = HostMethodName> {
  readonly id: number
  readonly method: M
  readonly params: HostParams<M>
}

export interface WireError {
  readonly code: string
  readonly message: string
  readonly details?: string | null
  /**
   * What a failure with a way out carries for the interface to draw it, when
   * a sentence is not enough — a seating's refusal lists every candidate with
   * its reason and its fix. Read only by a caller that knows the code.
   */
  readonly data?: unknown
}

export type WireResponse =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: WireError }

/**
 * Host-pushed state. `event` carries the agent stream; `sync` is sent to a
 * freshly connected client so it can render without replaying from zero.
 */
export interface SeatActivity {
  readonly goal: GoalId
  /** Same runtime:sessionId identity as card.changed.seat. */
  readonly seat: string
  readonly role: string | null
  readonly card: number | null
  readonly state: SeatActivityState
  readonly doing: SeatDoing | null
  /** A time held by a record, never the host's observation time. */
  readonly since?: number
}

/**
 * The saved projects whose next conversation from the composer starts on
 * Allow without asking (`HOST_APPROVALS_FOLDERS_PREFERENCE`), ordered within
 * one StateStore lifetime so a window applies only a newer answer.
 */
export interface ApprovalsFoldersSnapshot {
  readonly epoch: string
  readonly revision: number
  readonly folders: readonly string[]
}

/** In-memory managed chat ownership, ordered within one StateStore lifetime. */
export interface ChatRootsSnapshot {
  readonly epoch: string
  readonly revision: number
  readonly roots: readonly string[]
}

/** The first message a request is made for (`session/startRecovery/begin` or `claim`). */
export type FirstMessageId = string

export type WireNotification =
  /** The agent allocated the chat for this first message, before it appears as a live session. */
  | { readonly method: 'session/startRecovery/linked'; readonly params: { readonly start: string; readonly runtime: RuntimeId; readonly sessionId: SessionId } }
  /** The window that was sending a first message has gone: the message waits for the person now. */
  | { readonly method: 'session/startRecovery/changed'; readonly params: Record<string, never> }
  | { readonly method: 'app/features/changed'; readonly params: DeskFeatureState }
  | { readonly method: 'chats/rootsChanged'; readonly params: ChatRootsSnapshot }
  | { readonly method: 'app/approvals/changed'; readonly params: ApprovalsFoldersSnapshot }
  /**
   * The host kept something in the Inbox itself: a damaged file it put aside, with where it is. The row is already in
   * the saved Inbox; this shows it in the windows that are open.
   */
  | { readonly method: 'app/inbox/kept'; readonly params: { readonly entry: RuntimeInboxEntry } }
  | {
      /** The window's current Lead chat holders, verification keys and control-read problem. */
      readonly method: 'lead/chats/controlChanged'
      readonly params: LeadChatControlList
    }
  | {
      /** A tracked ordinary chat changed state; transcript content stays behind read. */
      readonly method: 'lead/chat/changed'
      readonly params: { readonly id: string; readonly handle?: string; readonly project: string; readonly state: 'running' | 'waiting' | 'idle'; readonly stage?: LeadStage; readonly incident?: import('./lead.js').LeadChatIncidentObservation }
    }
  | { readonly method: 'account/changed'; readonly params: { readonly status: HarnessDeskAccountStatus } }
  | { readonly method: 'command/questionClosed'; readonly params: { readonly ask: string } }
  | { readonly method: 'phone/changed'; readonly params: PhoneLinkState }
  /** An assistant asked, was answered, changed or left. For the window only. */
  | { readonly method: 'assistants/changed'; readonly params: AssistantsState }
  /** What new work on an agent starts with changed away from the window. */
  | { readonly method: 'runtime/defaultsChanged'; readonly params: { readonly runtime: RuntimeId; readonly values: Readonly<Record<string, OptionValue>> } }
  /** The window's view of the phone screen: the switch, what is missing, and the phone using the computer now. */
  | { readonly method: 'screen/changed'; readonly params: import('./screen.js').ScreenState }
  | { readonly method: 'lead/changed'; readonly params: LeadChanged }
  | { method: 'storage/usageChanged'; params: StorageUsage }
  | { readonly method: 'seat/activity'; readonly params: SeatActivity }
  /** A turn of a Team's Seat began or ended: what its record now says it ran on. The record alone, so a turn costs no Team read. */
  | { readonly method: 'seat/ran'; readonly params: { readonly goal: GoalId; readonly seat: import('./evidence.js').SeatId; readonly ran: import('./seat-ran.js').SeatRan } }
  | { method: 'goal/changed'; params: { view: GoalView } }
  | { method: 'goal/activity'; params: { goal: GoalId; previous: import('./goal.js').GoalActivity; activity: import('./goal.js').GoalActivity; sentence: string } }
  /** Invalidation only, never a claim's body: reload the affected Goal's findings. */
  | { method: 'finding/changed'; params: { readonly goal: GoalId; readonly revision: number } }
  /** Invalidation only: a project's triggers, their arms or their history moved. Refetch after a reconnect. */
  | { method: 'trigger/changed'; params: { readonly project: string; readonly revision: number } }
  /** One named wait on unattended work, raised or resolved; its id is durable, so a replay never makes a second. */
  | { method: 'trigger/attention'; params: { readonly attention: TriggerAttention } }
  | {
      readonly method: 'provenance/changed'
      readonly params: {
        readonly project: string
        readonly revision: number
        readonly health: CaptureHealth
      }
    }
  | {
      /**
       * One agent event, tagged with the runtime that produced it. Events
       * name sessions by the runtime's own id, so the tag is what lets a
       * client keep two runtimes' conversations apart.
       */
      readonly method: 'event'
      readonly params: { readonly runtime: RuntimeId; readonly event: AgentEvent; readonly transcriptFence?: { readonly epoch: string; readonly generation: string; readonly revision: number; readonly sequence?: number } }
    }
  | {
      /** A sequenced Host-side change without a corresponding body event. */
      readonly method: 'session/cache-invalidated'
      readonly params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly watermark: TranscriptWatermark }
    }
  | {
      /** Extension-plane state, streamed the same way agent events are. */
      readonly method: 'extension'
      readonly params: { readonly event: ExtensionEvent }
    }
  | {
      readonly method: 'sync'
      readonly params: {
        readonly sessions: readonly Session[]
        /**
         * What each conversation has waiting, for the conversations that have
         * anything. The queue is host state a reloading client must get back:
         * losing it on ⌘R is the bug queueing exists to fix.
         */
        readonly queues: readonly {
          readonly runtime: RuntimeId
          readonly sessionId: SessionId
          readonly queue: SessionQueue
        }[]
        /**
         * What each conversation has running in the background. Host state
         * for the same reason the queues are: a reload must not lose sight of
         * a job that is still going, and the runtime has no reason to
         * re-announce a list that has not changed.
         */
        readonly tasks: readonly {
          readonly runtime: RuntimeId
          readonly sessionId: SessionId
          readonly tasks: readonly BackgroundTask[]
        }[]
        /** The merges asked for ahead of a turn's end, and how each stands: one can have been made while no window was open. */
        readonly merges?: readonly {
          readonly runtime: RuntimeId
          readonly sessionId: SessionId
          readonly merge: WorktreeMergeAsked
        }[]
        readonly runtimes: readonly RuntimeInfo[]
        /**
         * Every runtime's health, so a freshly connected client can draw the
         * broken ones broken without a request per agent. Kept current by
         * `runtime/healthChanged`; this is only the starting point.
         */
        readonly health?: readonly {
          readonly runtime: RuntimeId
          readonly health: RuntimeHealth
        }[]
        readonly plugins: readonly PluginInstance[]
        readonly contributions: readonly CapabilityContribution[]
      }
    }
  | {
      /**
       * A runtime's description changed after the client last read it — its
       * version was discovered late, or an update was found to be available.
       * Carries the whole `RuntimeInfo`, so the client replaces rather than
       * merges.
       */
      readonly method: 'runtime/infoChanged'
      readonly params: { readonly runtime: RuntimeId; readonly info: RuntimeInfo }
    }
  | {
      readonly method: 'runtime/healthChanged'
      readonly params: { readonly runtime: RuntimeId; readonly health: RuntimeHealth }
    }
  | { readonly method: 'consent/pending/changed'; readonly params: { readonly run: string } }
  | {
      /** The desk's plugin jobs changed: the whole list, as `jobs/list` answers it. */
      readonly method: 'jobs/changed'
      readonly params: { readonly jobs: readonly PluginJob[] }
    }
  | {
      /**
       * A runtime joined the set after the client synced — a second account of
       * an agent that already had one. The list arrives whole in `sync` and
       * `host/hello`, so without this a new account would stay invisible until
       * the window was reloaded.
       */
      readonly method: 'runtime/added'
      readonly params: { readonly info: RuntimeInfo }
    }
  | {
      readonly method: 'runtime/removed'
      readonly params: { readonly runtime: RuntimeId }
    }
  | {
      /**
       * A conversation the host no longer holds and no window should draw:
       * deleted, or opened for a seat and passed over. `deleted` is true only
       * when the runtime confirmed deletion; a pass-over may instead be
       * archived. Without this, a window kept the row the conversation's `session/started` gave it
       * until it was reloaded — and a reload brought it back from the host's
       * own record. A seat passed over that somebody used meanwhile is not
       * discarded, and sends none: it stays, as it is.
       */
      readonly method: 'session/removed'
      readonly params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly deleted: boolean }
    }
  | {
      readonly method: 'history/importChanged'
      readonly params: { readonly runtime: RuntimeId } & HistoryImportState
    }
  | {
      /** Metadata changes for the sidebar, including background upgrade/cache work. */
      readonly method: 'session/indexChanged'
      readonly params: {
        readonly upserted: readonly SessionSummary[]
        /** No row of the list. `archived` where the index still keeps one, as for a Team's member, and knows it. */
        readonly removed: readonly { readonly runtime: RuntimeId; readonly id: SessionId; readonly archived?: boolean }[]
        /** Ordered host-owned pins shared by every window and phone. */
        readonly pinnedSessions?: readonly string[]
        /** Continues the current first page while an upgrade fills an initially empty index. */
        readonly firstPageCursor?: string | null
      }
    }
  | {
      /** Live silence changed for a conversation, including one seated on a Team. */
      readonly method: 'session/quietChanged'
      readonly params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly quietSince: number | null }
    }
  | {
      /**
       * The roster changed under one of its roots, or this machine's seats for
       * it did: every listing and every dry run drawn from them is stale.
       * `project` names the project whose own Agents changed; null means this
       * machine's — its Agents or its seats — or the built-in ones, which
       * every listing shows.
       */
      readonly method: 'agent/changed'
      readonly params: {
        readonly project: string | null
        /** Present when this notice is for a seating write: the revision that write produced. */
        readonly revision?: number
      }
    }
  | {
      /** Base64 output from a terminal. Every client receives it; a pane shows its own. */
      readonly method: 'terminal/output'
      readonly params: { readonly terminalId: string; readonly stream: 'stdout' | 'stderr'; readonly data: string }
    }
  | {
      readonly method: 'terminal/exited'
      readonly params: { readonly terminalId: string; readonly exitCode: number }
    }
  | {
      /**
       * One account's usage was re-read. Sent per report rather than as a whole
       * list, so a slow source never delays a fast one.
       */
      readonly method: 'usage/updated'
      readonly params: { readonly report: UsageReport }
    }
  | {
      /** A previously reported account now has nothing to report. Provider errors retain the last reading instead. */
      readonly method: 'usage/removed'
      readonly params: { readonly runtime: RuntimeId; readonly account: string | null }
    }
  | { readonly method: 'usage/scanProgress'; readonly params: { readonly progress: ScanProgress } }
  | {
      /**
       * One conversation's carry-on incident changed state. Sent whole on
       * every change; `incident: null` means it is over and its card goes.
       * A reply can clear the card without acknowledging its inbox copy.
       */
      readonly method: 'carryOn/changed'
      readonly params: { readonly incident: CarryOnIncidentView | null; readonly key: CarryOnKey; readonly resolvedByReply?: true }
    }
  | {
      /**
       * The editor plane, whole.
       *
       * Sent complete rather than as a delta, for the reason the extension
       * host sends its snapshot complete: the plane is small, a client that
       * connected late must be able to render it without replaying, and a
       * merge of partial updates is a second implementation of the same
       * state that can drift from the first.
       */
      readonly method: 'editor/plane'
      readonly params: { readonly documents: readonly EditorDocument[] }
    }
  | {
      /**
       * One workspace's team surface, whole — the board and the channel —
       * sent complete for the reason the editor plane is, and replayed to a
       * client that has just connected for every workspace with a board.
       */
      readonly method: 'team/changed'
      readonly params: { readonly state: TeamState }
    }
  | {
      /**
       * A room that no longer exists. `team/changed` can only ever say what a
       * room *is*, so without this a deleted one stayed in the sidebar until
       * the next launch — present, openable, and backed by nothing.
       */
      readonly method: 'team/removed'
      readonly params: { readonly room: string }
    }
  | {
      /**
       * One room's flow runs, whole, for the reason the board is sent whole:
       * a round opening changes what every card beside it means, and a run's
       * record is read as one thing or not at all.
       */
      readonly method: 'flow/changed'
      readonly params: { readonly room: string; readonly runs: readonly FlowRun[] }
    }
  | {
      readonly method: 'flow/catalog/changed'
      readonly params: { readonly revision: number }
    }
  | {
      /** One v2 run's execution state, whole, for the same reason `flow/changed` sends its runs whole. */
      readonly method: 'flow/execution-changed'
      readonly params: { readonly execution: FlowExecution }
    }
  | {
      /**
       * One room's evidence, whole — sent when the desk records a fact for one
       * of its cards, and when a named check starts or ends — for the reason
       * the board is sent whole: a new fact can move a card to another column.
       */
      readonly method: 'evidence/changed'
      readonly params: { readonly room: string; readonly evidence: BoardEvidence }
    }
  | {
      /**
       * What was done with the conversation's worktree while nobody waited for an answer: a deferred Remove sweep kept it, or
       * removed it with its packages; it was put back, and a hook of the project failed after that.
       */
      readonly method: 'session/worktreeKept'
      readonly params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly message: string; readonly aside?: string }
    }
  /** Where a turn's work is in commits has been worked out: `session/turnCommit` answers it now. */
  | { readonly method: 'session/turnCommitted'; readonly params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly turnId: string } }
  /** A merge asked for ahead of a turn's end moved on; null once the person has answered it. */
  | { readonly method: 'worktree/mergeAsked'; readonly params: { readonly runtime: RuntimeId; readonly sessionId: SessionId; readonly merge: WorktreeMergeAsked | null } }
  | {
      /**
       * A message an Agent sent the person (`team/notify` from a plugin tool),
       * delivered to every window. Where it lands is the window's decision,
       * under the person's notice setting — the inbox, the sending
       * conversation's composer, or nowhere — never the host's.
       */
      readonly method: 'person/notice'
      readonly params: { readonly notice: PersonNotice }
    }
  | { readonly method: 'host/shutdown'; readonly params: { readonly reason: string } }
  /** The Lead's work board moved: a stage, a link, a note or a close. The whole board, which is small. */
  | { readonly method: 'lead/work/changed'; readonly params: import('./lead-work.js').LeadWorkBoard }
  /** What runs the Lead changed: the person's choice in some window, or an away switch. Windows read `lead/agent/read` again; a phone reads it on the settings. */
  | { readonly method: 'lead/agent/changed'; readonly params: Record<string, never> }
  /** A digest was made for the devices (the morning brief), or an ask's state moved. Clients read `lead/presence/read` again. */
  | { readonly method: 'lead/presence/changed'; readonly params: { readonly notice?: import('./lead-presence.js').LeadPushNotice } }
  /** The Lead's memory changed: an entry, a proposal or a version. Clients read `lead/memory/view` again. */
  | { readonly method: 'lead/memory/changed'; readonly params: { readonly revision: number } }
  /** The Lead's settings moved: a mode, a rule section, a deadline, or a proposal the Lead made or the person answered. Clients read `lead/autonomy/read` again. */
  | { readonly method: 'lead/autonomy/changed'; readonly params: Record<string, never> }

export type ClientToHost = WireRequest
export type HostToClient = WireResponse | WireNotification

export const isNotification = (message: HostToClient): message is WireNotification =>
  typeof (message as WireNotification).method === 'string'

export const isResponse = (message: HostToClient): message is WireResponse =>
  typeof (message as WireResponse).id === 'number' &&
  typeof (message as WireNotification).method !== 'string'

/** Independent daily funding for automatic mention assessments. */
export interface MentionObserverBudgetView {
  readonly dailyCapUsdMicros: number
  readonly enabled: boolean
  readonly day: string
  readonly spentUsdMicros: number
  readonly reservedUsdMicros: number
  readonly uncertainUsdMicros: number
  readonly remainingUsdMicros: number
  readonly problem?: string
}

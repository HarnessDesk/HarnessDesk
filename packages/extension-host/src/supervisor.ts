import { answerComputerCall } from './computer.js'
import { asAppJson, assertAppEventFits, isAppName, namesAppProposal, screenWithoutProposalSentence, type AppJson } from '@harnessdesk/cordis-host'
import { readAppInfo, servedAppRoot, type MemberApp } from './app-page.js'
import { computerCallTimeoutMs, currentComputerInvocation, withComputerInvocation, withComputerInputSignal, type ComputerInvocation } from '@harnessdesk/cordis-host'
import { FLOWS_PROPOSAL, PLUGIN_FLOW_LIMIT, isPluginFlowId, isPluginFlowSource } from '@harnessdesk/cordis-host'
import { ARTIFACTS_PROPOSAL, JOBS_PROPOSAL, assertCommandFolder, commandJobScope, keepsFolder, sameJobProject, type ArtifactPut, type JobRunRequest, type PluginWork } from '@harnessdesk/cordis-host'
import { manifestDigest, pinProjectPlugin, projectConfig, projectInstallRefusal, projectRefusal, requirementsRefusal, standProjectPlugins, type InstalledPluginFacts } from '@harnessdesk/cordis-host'
import {
  agreedCopy, assertNamesPlugin, boundPluginAnswer, CALLER_GONE_REFUSAL, callingPlugin, CALLS_AT_ONCE_REFUSAL, CALLS_IN_ALL_REFUSAL, cleanPluginCall, coversCopy, namesPluginCall, NO_PLUGIN_CALLS_REFUSAL, notNamedRefusal, OUTSIDE_TOOL_CALL_REFUSAL,
  PLUGINS_PROPOSAL, pluginCallNow, pluginSourceKey, resumePluginCall, rolledBack, runningToolCall, THIRD_PLUGIN_REFUSAL, withCallingPlugin, withToolCall,
  type AgreedCall, type ConsentBinding, type PluginCaller, type PluginCallNow, type PluginCallRequest, type PluginCallStatus, type PluginCopy, type RawPluginCall, type ToolCallLife,
} from '@harnessdesk/cordis-host'
import { describePluginCalls, parsePluginCallName, PLUGIN_CALL_LIMITS, shownPluginName, type CalledPluginFacts, type PluginGrantChange, type PluginReplaces, type PluginSource, type PluginUninstalled, type PluginUpdateReview } from '@harnessdesk/protocol'
import { clearPluginStore, copyOnDisk, pluginStoreHolds, readInstalledForReview, recordedSource, cleanNote, PermissionDenied, readRunRecord, RUN_RECORD_NO_PROJECT, RUN_RECORD_PROPOSAL, type PluginNotes } from '@harnessdesk/cordis-host'
import { parseRunRecordQuery, type ProjectPlugins } from '@harnessdesk/protocol'
import type { ArtifactKind, PluginJobStarter } from '@harnessdesk/protocol'
import type { ComputerCapability } from '@harnessdesk/protocol'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { answerIosCall } from './ios.js'
import { DEFAULT_PLUGIN_LIMITS, HEAP_FULL, Heartbeat, memorySize, onBeat, sharedResident, type PluginLimits, type ResidentReader } from './limits.js'
import { choosePluginSandbox, sandboxBuilt, sandboxed, type PluginSandbox, type PluginSandboxProber } from './sandbox.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

import {
  BrowserInvocations,
  ConsentRecord,
  consentPath,
  failureText,
  FolderMovedError,
  hookFailureReason,
  inspect as inspectPackage,
  installedFrom,
  stageReload,
  listInstalled,
  manifestActionsProblem,
  MAX_HOOK_TIMEOUT_MS,
  mergePermissions,
  pluginsRoot,
  proposalsRefusedSentence,
  readDeclaredScreen,
  readInstalledManifest,
  readInstallRecord,
  type ConsentEntry,
  withIosInputSignal, withIosScope, iosCallTimeoutMs,
  type IosCapability,
  admitToolWorkspace,
  canonicalScopeQuery,
  TOOL_CHECKOUT_CHANGED,
  admissionOf,
  admittedScope,
  NoPlace,
  toolWorkspaceFor,
  canonicalRoot,
  setEditorEngine,
  setForgeEngine,
  validateForgeArgs,
  type ForgePush, type ForgeCreate, type ForgeUpdate, type ForgeMerge, type ForgeReview, type ForgeComment, type ForgeRecordQuery, type ForgeAttribute, type ForgeVerb, type ForgeThreadsQuery, type ForgeThreadSettle, FORGE_READS,
  setTeamEngine,
  setAgentsEngine,
  type AgentsEngine,
  type AgentsScope,
  type BrowserEngine,
  type BrowserSettings,
  type EditorEngine,
  type ExtensionKernel,
  type PluginManifest,
  type ForgeEngine,
  type ForgeScope,
  type TeamEngine,
  type TeamScope,
  type HarnessPlugin,
  type KernelLogger,
  PluginCapabilityHost,
  capabilityWorkMs,
  escapingLink,
  readCapabilityRequest,
  type CapabilityRequest,
  type ProgramOutput,
  type CapabilityLease,
  placedBrowserEngine,
  handPageToSystem,
  pdfName,
  admitBrowserRequests,
  browserAccess,
  browserCdpAccess,
  browserFramedRequests,
  browserHistoryAddress,
  browserPageAddress,
  browserWholeAddress,
  browserSiteEvents,
  currentDocumentEvents,
  type BrowserAccessRequest,
  type BrowserIdentity,
  answerConsentRequest,
  cleanConsentSpend,
  CONSENT_WITHDRAWN,
  spendConsentToken,
  toolCallSignal,
  toolCallWaiting,
  cleanConsentRequest,
  consentLedger,
  decideConsent,
  toolConsentQuestion,
  takeUpstreamConsent,
  toolIsGated,
  upstreamFrom,
  type UpstreamConsent,
} from '@harnessdesk/cordis-host'
import {
  choosePluginRuntime,
  confinedArgs,
  confinedReads,
  hostPluginRuntime,
  real,
  runtimeEnvironment,
  type PluginRuntime,
  type PluginRuntimeChoice,
  type PluginRuntimeProber,
} from './confinement.js'
import {
  boundHookFailure,
  EXTENSION_PROTOCOL_VERSION,
  isChildMessage,
  type BrowserSettingsWire,
  type ChildToHostRequest,
  type ChildToHostMethods,
  type HostToChildResponse,
  type InspectedPlugin,
  type PluginHostMethodName,
  type PluginHostMethods,
  type PluginHostNotification,
  type PluginHostStats,
} from '@harnessdesk/extension-protocol'
import {
  contributionId,
  isForgeReference,
  pluginInstanceId,
  scopeApplies,
  type PluginInstanceId,
  type CapabilityContribution,
  type ContextImage,
  type ContextSuggestion,
  type ContributionId,
  type ContributionKind,
  type EditorEdit,
  type ExtensionEvent,
  type ForgeReference,
  type HookInvocation,
  type HookAsk,
  type HookCheck,
  type JsonSchema,
  type PluginAppInfo,
  type PluginIdentity,
  type PluginInstance,
  type PluginReloadResult,
  type PluginPermissions,
  type IosInvocationAuthority,
  type ScopeQuery,
  type WorkspaceAdmission,
  type CommandContribution,
  type ToolResult,
  type UiDecoration,
  readPluginActions,
  type PluginAction,
  gitSpecifier,
  isGitSpecifier,
  parseIndexSpecifier,
  type PluginIndexEntry,
  type PluginIndexState,
  type PluginInstallRecord,
  type PluginUpdatesResult,
} from '@harnessdesk/protocol'

/**
 * The parent's half of plugin process isolation.
 *
 * `PluginHostProcess` owns one child process speaking the extension protocol:
 * spawn, handshake, request/response with a deadline, crash detection, restart
 * with backoff, and a cached snapshot of the child's plugins and contributions
 * so the host's synchronous `list()` can be answered without IPC.
 *
 * `SupervisedExtensionHost` is what the rest of HarnessDesk sees: one
 * `ExtensionHost` combining the in-process kernel (trusted built-ins only —
 * they are this repository's own code) with the child (everything installed).
 * Nothing above this file knows there are two.
 */

const CHILD_ENTRY = fileURLToPath(new URL('./child.js', import.meta.url))

/** Where a request may wait before the child is declared wedged. */
const DEFAULT_INVOKE_TIMEOUT_MS = 30_000
/** Let the child report a skipped hook after its own deadline fires. */
const HOOK_REPLY_GRACE_MS = 1_000
/** Leaves time for each source's own deadline, including git's two-minute tag listing. */
const PLUGIN_UPDATES_TIMEOUT_MS = 150_000
/** How long a stopped job's code may run on before its process is ended with it. */
const DEFAULT_JOB_STOP_GRACE_MS = 10_000
/** Restart delays; after the last one the host stays down until asked again. */
const BACKOFF_MS = [250, 1000, 4000]
/** How long a page call stopped at its deadline may run on before its process is restarted. */
const DEFAULT_APP_CALL_GRACE_MS = 5_000
/** Restarts for page calls that would not stop a process may have in a window before it waits for the person. */
const DEFAULT_APP_CALL_RESTARTS = { count: 3, withinMs: 10 * 60_000 } as const
const IOS_NOT_GRANTED = 'This plugin has no simulator access: it was not granted when the plugin was installed, or its manifest has changed since.'

/** An invocation of the process, by the name its lease was handed under. */
interface Leased {
  readonly lease: CapabilityLease | undefined
  readonly hold: () => () => void
  readonly started?: { readonly scope: ScopeQuery; readonly by: PluginJobStarter }
  readonly job?: AbortSignal
  /** Set for a job: its id, and the artifacts being put under it. While its lease is here, one may be. */
  readonly jobId?: string
  readonly puts?: Set<Promise<unknown>>
  /**
   * Set for what runs in a call one plugin made to another: the call itself, which what the host asks a person for it
   * names both plugins by.
   */
  readonly behind?: PluginCallNow
  /**
   * Set with it: aborted once that call is over. Whatever is asked on the lease after that is refused (`#leased`), and
   * what it was doing is stopped, though the tool itself may not have ended yet.
   */
  readonly over?: AbortSignal
  /**
   * Set for an agent's tool call: the conversation `ctx.consent` asks in, when the call ends, and who to tell while
   * it waits on the person. One object per call, so it is also the call's identity: a token issued to it is spent
   * in it or not at all.
   */
  readonly call?: {
    readonly scope: ScopeQuery; readonly signal: () => AbortSignal; readonly waiting?: (open: boolean) => void
    /** The plugin the call is made for, when another plugin made it: named on every step it puts to the person. */
    readonly calledBy?: PluginCaller
  }
  /** The conversation and the project of a call that was put somewhere, also once it is over: where a job it starts belongs. */
  readonly of?: ScopeQuery
}

/** What the lease of a call one plugin made to another starts with. */
const PLUGIN_CALL_LEASE = 'plugin-call:'
/** What a job's starts with: one that is no longer held is a job's that ended, and what is left of its code starts no program. */
const JOB_LEASE = 'job:'
const UNKNOWN_CALL_REFUSAL = 'Refused: this names no call of this plugin.'

interface ForgeLease {
  readonly controller: AbortController
  readonly scope: ForgeScope
  readonly resume: ReturnType<typeof AsyncLocalStorage.snapshot>
  hold: () => () => void
  /** Ends what the host does for the invocation, as its answer is read: a request that arrived with the answer is too late. */
  ended?: () => void
}
interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
  readonly ended?: () => void
}

/**
 * A page call, followed past its answer: `lingering` once the page was
 * answered at the deadline while the handler ran on, and `settled` once the
 * handler has ended, whichever way. Called exactly once.
 */
export interface AppCallTrack {
  lingering: boolean
  readonly settled: () => void
}

/**
 * The one installed plugin a process runs, as the host knows it. Every field
 * comes from the host's own reading of the plugin's directory, never from the
 * process: identity and permissions a plugin reports about itself count for
 * nothing.
 */
export interface BoundPlugin {
  readonly id: string
  readonly directory: string
  readonly identity: PluginIdentity
  readonly permissions: PluginPermissions
  /** The steps that wait for a person, as the host read them from the agreed manifest. */
  readonly actions?: readonly PluginAction[]
  /** The proposed APIs its manifest names, given only where the host allows them. */
  readonly proposedApi?: readonly string[]
}

export interface PluginHostOptions {
  /**
   * The installed plugin this process runs. Absent for the installer process,
   * which inspects, installs and removes packages and never imports one.
   */
  readonly plugin?: BoundPlugin
  /** How long a single request may take. A wedged child is killed and restarted. */
  readonly invokeTimeoutMs?: number
  /** Time for the child to load and answer host/hello. Defaults to the ordinary request deadline. */
  readonly handshakeTimeoutMs?: number
  /** How long a stopped job's code may run on before the process is ended with it. Ten seconds unless set. */
  readonly jobStopGraceMs?: number
  /**
   * How long a page call stopped at its deadline may run on, told to stop,
   * before the process is restarted for it (not counted as a crash).
   */
  readonly appCallGraceMs?: number
  /**
   * How many of those restarts a process may have within the window; the
   * next one stops it until the person starts it again, as repeated
   * crashes do. Three in ten minutes when absent.
   */
  readonly appCallRestarts?: { readonly count: number; readonly withinMs: number }
  /** Scale request clocks in deadline tests; production uses one. */
  readonly requestTimeoutScale?: number
  readonly logger?: KernelLogger
  /** Extra environment for the child, e.g. HARNESSDESK_HOME in tests. */
  readonly env?: Readonly<Record<string, string>>
  readonly onEvent?: (event: ExtensionEvent) => void
  readonly onSnapshot?: () => void
  /**
   * Runs before every spawn, the first and each restart. Throwing keeps the
   * process down, and the message is what the plugin is listed as failing
   * with: a plugin whose manifest changed while it ran does not come back
   * under the permissions it gave itself.
   */
  readonly beforeStart?: () => Promise<void>
  /**
   * Told when `beforeStart` refused a start. The process drops the snapshot
   * it kept for the restart, since the plugin will not come back on its own,
   * and whoever shows its row and its tools has to hear that.
   */
  readonly onRefused?: () => void
  /**
   * Whether the plugin's manifest is still the one the person agreed to,
   * asked each time simulator authority is handed out. A manifest changed
   * while the plugin runs withdraws that authority at once, not only at the
   * next start. Any failure to answer reads as no, and a process built
   * without it is given no simulator access at all.
   */
  readonly stillConsented?: () => Promise<boolean>
  /** The parent's native Mac capability; a child has no desktop authority without this host-owned engine. */
  readonly computerEngine?: ComputerCapability
  /** The parent's simulator capability, shared through the child's granted invocation. */
  readonly iosEngine?: IosCapability
  /**
   * The parent's own browser page, when it has one — the desktop shell's
   * pane. A child `ctx.browser` is then served from here; without it, the
   * child starts its own Chrome.
   */
  readonly browserEngine?: BrowserEngine | null
  /**
   * The editor plane. Always the parent's, because the plane is host-owned:
   * a child has no window to fall back to, and no local editor to be.
   */
  readonly editorEngine?: EditorEngine | null
  /**
   * The team plane — the shared board and inter-agent messages. Host-owned
   * for the reason the editor plane is: a child has no session registry to
   * decide a claim against, and no routing guards of its own.
   */
  readonly teamEngine?: TeamEngine | null
  /**
   * The forge plane — the calling conversation's seat and the record of what
   * it published. Host-owned for the reason the team plane is: a child knows
   * no conversation, no model and no transcript.
   */
  readonly forgeEngine?: ForgeEngine | null
  /**
   * The agents plane — one read-only question to another agent. Host-owned
   * for the team plane's reason: a child knows no seat and no Flow.
   */
  readonly agentsEngine?: AgentsEngine | null
  /**
   * The runtime that holds the plugin's process to the Node permission
   * model, asked before each start (`confinement.ts`). Absent, or a choice
   * with no runtime, and the process runs as before — its own process, not
   * confined — and its stats say why. Never given to the installer.
   */
  readonly confinement?: () => Promise<PluginRuntimeChoice>
  /**
   * Whether a confined process on `runtime` also runs inside the operating
   * system's sandbox (`sandbox.ts`), asked before each confined start. Absent,
   * or not applied, and it runs confined without it; its stats say why.
   */
  readonly sandbox?: (runtime: PluginRuntime) => Promise<PluginSandbox>
  /** The host's record of jobs and artifacts (`ctx.jobs`, `ctx.artifacts`). Host-owned, as the planes above. */
  readonly pluginWork?: PluginWork | null
  /** What the plugin's `ctx.notify` becomes on the host. Host-owned, as the planes above. */
  readonly pluginNotes?: PluginNotes | null
  /** What the plugin's `ctx.plugins` asks. Host-owned, as the planes above. */
  readonly pluginCalls?: PluginCallsFor
  /**
   * The open project, as the host admits it for no conversation: what a job
   * started outside a person's or an agent's call (its page's, its own
   * background work) names, so that it runs there or not at all.
   */
  readonly openProject?: () => Promise<ScopeQuery | undefined>
  /**
   * The bound plugin's settings for the project at a folder (`ctx.config`),
   * answered by the host, which knows the installed copy; the folder is the
   * call's checkout, or the open project outside a call.
   */
  readonly projectConfig?: (root: string | undefined) => Promise<Readonly<Record<string, unknown>>>
  /**
   * Where the plugin's `ctx.app.post` events go: its open pages, counted.
   * Only a process bound to a plugin granted `app` reaches it.
   */
  readonly onAppPost?: (name: string, data: AppJson) => number
  /** What the process wrote to stderr, and how it ended, for the plugin's log. */
  readonly onLog?: (line: string) => void
  /**
   * How often a crashed process is started again, and the window in which a
   * crash counts toward that. Absent, the backoff ladder: three restarts, and
   * a crash after thirty healthy seconds starts the count again.
   */
  readonly restarts?: { readonly count: number; readonly withinMs: number }
  /** The process quit on its own: when, and how. */
  readonly onExit?: (exit: PluginExit) => void
  /**
   * What the plugin's process is held to: its memory, and whether it still
   * answers (`limits.ts`). Any field left out takes the default; null turns
   * the limits off. Never applied to the installer.
   */
  readonly limits?: Partial<PluginLimits> | null
  /**
   * Where memory readings come from. Absent: the operating system's, where
   * one is built. Null: none, and the process's own report is used.
   */
  readonly readResident?: ResidentReader | null
  /** How long a run must last to clear the backoff ladder; 30 s. For tests. */
  readonly healthyRunMs?: number
}

/**
 * How a plugin's process last quit on its own, or was stopped: for calls from
 * its page that would not stop, for its memory (`memory`) or for no longer
 * answering (`unresponsive`). A stop for a limit carries its sentence.
 */
export interface PluginExit {
  readonly at: number
  readonly code: number | null
  readonly signal: string | null
  readonly cause?: 'would-not-stop' | 'memory' | 'unresponsive'
  readonly reason?: string
}

/** How a plugin's process is held, as its stats report it. */
export type PluginConfinement =
  | { readonly confined: true; readonly runtime: string; readonly sandbox?: PluginSandbox }
  | { readonly confined: false; readonly reason: string }

/** A running plugin process's limits, as the host watches them (`PluginHostProcess`, "limits"). */
interface LimitWatch {
  readonly child: ChildProcess
  readonly limits: PluginLimits
  readonly heartbeat: Heartbeat
  readonly off: () => void
  readonly resident: AbortController
  /** The id of the question out, while one is. */
  question: number | null
  /** Readings in a row over the memory limit. */
  over: number
  /** The process's own last report of its memory, not yet counted; used where the system's cannot be read. */
  reported: number | null
  /** When the process last answered, or was working on something it was asked to do. */
  healthyAt: number
  reading: boolean
}

/** What one browser request from a plugin's process is held to: the call it came in, as the host opened it. */
interface BrowserLease {
  readonly identity: BrowserIdentity
  /** An agent's call: the person is asked about what it does. A command or a context read is not. */
  readonly asks: boolean
  /** The call another plugin made, when it is one. */
  readonly behind: PluginCallNow | null
  readonly signal: AbortSignal
  /** Throws once the call is over. */
  readonly assertLive: () => void
}

/** The tool call a plugin's call to another one is made in: its conversation and project, its life, and who it runs for. */
interface PluginCallOrigin extends ToolCallLife {
  /** One object for one tool call: what its calls to other plugins are counted by. */
  readonly call: object
  readonly scope: ScopeQuery
  /** Set when the calling tool itself runs for another plugin: it calls no third one. */
  readonly calledBy?: PluginCaller
  /** Makes the calling tool's own time limit wait; what it returns gives it back. Taken only while the other tool runs. */
  readonly hold?: () => () => void
}

/** The host's answers to one plugin's `ctx.plugins`. `origin` is null for a call made outside any of its tool calls. */
interface PluginCallsFor {
  call(request: RawPluginCall, origin: PluginCallOrigin | null): Promise<ToolResult>
  status(plugin: string): PluginCallStatus
}

/** One call of a plugin to another, for the desk's record. */
export interface PluginCallRecord {
  readonly caller: string
  readonly plugin: string
  readonly tool: string
  /** The calling conversation and project. */
  readonly scope: ScopeQuery
  /**
   * `refused`: the host did not make the call. `failed`: it was made, and the answer was no or an error. `stopped`: it
   * was made, and Stop or the end of the calling tool came before an answer, so how the tool ended is not known.
   */
  readonly outcome: 'answered' | 'failed' | 'refused' | 'stopped'
  /** Why the host did not make it. Never what the tool said. */
  readonly reason?: string
  readonly durationMs: number
}

/** What a call between plugins goes through: the same door an agent's call does, and the desk's record of it. */
export interface PluginCallGate {
  invoke(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult>
  record?(call: PluginCallRecord): void
}

/** How long a browser call's say may take before it is taken to be waiting on the person. */
const BROWSER_HOLD_AFTER_MS = 250

export class PluginHostProcess {
  readonly #computerInvocations = new Map<string,{owner:string;behind:PluginCallNow|null;invocation:ComputerInvocation;signal:AbortSignal;hold:()=>()=>void;abort:()=>void}>()
  readonly #iosInvocations = new Map<string, { scope: ScopeQuery; owner: string; behind: PluginCallNow | null; signal: AbortSignal; hold: () => () => void; abort: () => void }>()
  #child: ChildProcess | null = null
  #negotiated: ChildProcess | null = null
  #registrationGeneration = randomUUID()
  /**
   * The name the plugin's kernel gave it inside this process (`<id>#<n>`).
   * The host addresses the plugin by its own name everywhere; this one is
   * used only to hand the process a simulator token under the name its
   * `ctx.ios` looks it up by.
   */
  #reportedInstanceId: string | null = null
  #nextId = 0
  readonly #pending = new Map<number, Pending>()
  readonly #browserInvocations = new BrowserInvocations()
  /** How a browser request that waits on the person holds its call's deadline, by invocation. */
  readonly #browserHolds = new Map<string, () => () => void>()
  /**
   * The browser leases an agent's tool call holds, by invocation. Only these
   * are held to the person's say; a command the person runs and a context
   * read are not, as in the host's own process. Each is kept with the call
   * another plugin made it for, if one did.
   */
  readonly #agentBrowserLeases = new Map<string, PluginCallNow | null>()
  #plugins: readonly PluginInstance[] = []
  #restartMessage: string | undefined

  /** The previous process exited and the replacement has yet to report its plugin. */
  get restartMessage(): string | undefined { return this.#restartMessage }

  #contributions: readonly CapabilityContribution[] = []
  /**
   * Conversations with a scope-carrying request in flight to the child,
   * refcounted — the parent-issued identity a `team/*` request must ride.
   *
   * The child process is shared by every installed plugin, so nothing the
   * child *says* about who is calling can be trusted: a malicious plugin can
   * write raw protocol JSON with any scope it likes. What the parent does
   * know is which scopes it is currently invoking the child on behalf of,
   * and for which plugin. A team call whose scope is not among them — or
   * whose invocation belongs to no plugin granted `team` — is refused, so a
   * plugin can at worst act as a conversation while genuinely dispatched
   * for it, never as an arbitrary live session.
   */
  readonly #teamScopes = new Map<string, number>()
  /**
   * An agent's work in flight in this process: its tool calls, and the jobs
   * it started, for as long as each runs. While one runs, an editor write
   * from the process may be that agent's, and is refused (see `#editorRefusal`).
   */
  #agentCalls = 0
  /**
   * The plugin's own reach — files, network, programs, Android — served here
   * for its process, which has none of its own (see `#serveCapability`).
   * Null for the installer, which runs no plugin.
   */
  readonly #capabilities: PluginCapabilityHost | null
  /**
   * Invocations in flight into this process, by the lease each was handed.
   * `lease` undefined: the call's work is background work, only its deadline
   * is held (a page's call). `started` is what a job started on the lease
   * records: the call's own scope and who made it, as the host knows them.
   */
  readonly #capabilityLeases = new Map<string, Leased>()
  /**
   * Where the calls into this process were put, by the number the name of each one's lease ends with. What a call leaves
   * running goes on asking by that name, and works where the call did. A page's call was put nowhere: it is background work.
   * There are as many as there are conversations in places, not as there are calls.
   */
  readonly #begun: { readonly lease: CapabilityLease | undefined; readonly scope: ScopeQuery }[] = []
  readonly #begunAt = new Map<string, number>()

  /** A name for a call's lease, which says where the call was put for as long as this process is known. */
  #leaseName(kind: '' | typeof PLUGIN_CALL_LEASE | typeof JOB_LEASE, given: CapabilityLease | undefined, { runtime, sessionId, workspaceRoot }: ScopeQuery): string {
    // A job's own folder goes with the job.
    const { jobFolder: _folder, jobRunning: _running, ...lease } = given ?? { enterCheckout: false }
    const place = { lease: given && { ...lease, ended: true as const }, scope: { ...(runtime ? { runtime } : {}), ...(sessionId ? { sessionId } : {}), ...(workspaceRoot === undefined ? {} : { workspaceRoot }) } }
    const key = JSON.stringify(place), at = this.#begunAt.get(key) ?? this.#begun.push(place) - 1
    this.#begunAt.set(key, at)
    return `${kind}${randomUUID()}@${at}`
  }

  /**
   * What a request from the process asks on: the invocation it names, in flight or over, and undefined for one that names
   * none, which is background work the plugin began by itself. A name this host never gave is refused, never taken for
   * that, and so is one of a call made for another plugin whose own call is over.
   */
  #leased(raw: unknown): Leased | undefined {
    if (raw === undefined) return undefined
    const leased = typeof raw === 'string' ? this.#capabilityLeases.get(raw) : undefined
    if (leased?.over?.aborted || !leased && this.#callerGone(raw)) throw new Error(CALLER_GONE_REFUSAL)
    if (leased) return leased
    const begun = typeof raw === 'string' ? this.#begun[Number(/@(\d+)$/.exec(raw)?.[1])] : undefined
    if (!begun) throw new Error(UNKNOWN_CALL_REFUSAL)
    return { lease: begun.lease, hold: () => () => {}, ...(begun.lease ? { of: begun.scope } : {}), ...(String(raw).startsWith(JOB_LEASE) ? { job: AbortSignal.abort() } : {}) }
  }

  /**
   * Whether a request comes from a call another plugin made that is over. Its lease says so by its name, for as long as
   * the process runs: what that call left running never speaks for the call that came after it.
   */
  #callerGone(raw: unknown): boolean {
    if (typeof raw !== 'string' || !raw.startsWith(PLUGIN_CALL_LEASE)) return false
    const leased = this.#capabilityLeases.get(raw)
    return !leased || leased.over?.aborted === true
  }

  /** The open folder, as last told to the process: where a put outside any call is read from. */
  #openRoot: string | null = null
  /** The same folder by its real path: what a command, and the jobs it starts, are held to. */
  #openFolder: string | null = null

  /** True while the running process is held to the permission model. */
  get #confined(): boolean {
    return this.#confinement?.confined === true
  }

  /** How the running (or last) process is held; null for the installer and before a start. */
  get confinement(): PluginConfinement | null {
    return this.#confinement
  }
  /** Ends every program this process asked for, when the process goes. */
  #capabilityRuns = new AbortController()
  /** The folders this process's saved PDFs were written into, removed with it. */
  readonly #pdfFolders = new Set<string>()
  /** Whether the running process is under the permission model, and on what. */
  #confinement: PluginConfinement | null = null
  /**
   * Each workspace-scoped contribution's root as this host resolved it when
   * first seen, by the process's contribution id and the spelling it gave.
   */
  readonly #roots = new Map<string, string>()
  /** Resolutions the process has not been told yet. */
  #unresolved: Record<string, { from: string; to: string }> = {}
  readonly #forgeLifetimes = new Map<string, Set<ForgeLease>>()
  readonly #suggestionForgeLeases = new Map<string, ForgeLease>()
  #crashes = 0
  /** A process this host stopped itself, for a page call that would not stop: its exit is not a crash. */
  #restartedForAppCall: ChildProcess | null = null
  /** When this host restarted its process for page calls that would not stop, within the window. */
  #appCallRestarts: number[] = []
  /** Stopped for page calls that would not stop, until the person starts it again. */
  #stoppedForAppCalls = false
  #browser: BrowserSettingsWire | null = null
  #startedAt = 0
  #lastCrashAt = 0
  #wantInstalled = false
  /** The plugin's configuration, replayed into every restarted process. */
  #config: Readonly<Record<string, unknown>> | null = null
  /** The configuration included in the current process's load request. */
  #startingConfig: Readonly<Record<string, unknown>> | null = null
  #disposed = false
  #starting: Promise<void> | null = null
  /** Why the last start was refused before a process was spawned, if it was. */
  #problem: string | null = null
  #options: PluginHostOptions
  readonly #logger: KernelLogger

  constructor(options: PluginHostOptions = {}) {
    const scale = options.requestTimeoutScale ?? 1
    if (!Number.isFinite(scale) || scale <= 0 || scale > 1) throw new Error('Request timeout scale must be greater than zero and at most one.')
    this.#options = options
    this.#logger = options.logger ?? {}
    const plugin = options.plugin
    this.#capabilities = plugin
      ? new PluginCapabilityHost(plugin.id, plugin.permissions, () => ({
          env: pluginEnvironment(this.#options.env),
          signal: this.#capabilityRuns.signal,
        }), plugin.proposedApi)
      : null
  }

  /**
   * Points `ctx.editor` at a plane that exists.
   *
   * A setter rather than a constructor argument because the plane belongs to
   * the host, and the host is built *after* this — it needs the extension
   * surface at construction so a session started early is not born with an
   * empty tool set. Nothing is sent to the child: the engine is consulted per
   * request, so a child already running picks it up on its next call.
   */
  setEditorEngine(engine: EditorEngine | null): void {
    this.#options = { ...this.#options, editorEngine: engine }
  }

  /** Points `ctx.team` at a plane that exists — a setter for the reason the editor's is. */
  setTeamEngine(engine: TeamEngine | null): void {
    this.#options = { ...this.#options, teamEngine: engine }
  }

  /** The host's record of jobs and artifacts, answered for this process's plugin. A setter for the editor's reason. */
  setPluginWork(work: PluginWork | null): void {
    this.#options = { ...this.#options, pluginWork: work }
  }

  /** The host's notes, sent for this process's plugin. A setter for the editor's reason. */
  setPluginNotes(notes: PluginNotes | null): void {
    this.#options = { ...this.#options, pluginNotes: notes }
  }

  /**
   * The folder whose `.harnessdesk/plugins.json` a call is held to: the one
   * it runs in, as `ctx.fs` serves it. A call admitted to the open
   * workspace's checkout is in the workspace as it was opened (a subfolder,
   * a linked worktree); another checkout is itself; a call that names none
   * (a command, a hook, a call outside a lease) is in the open workspace. One without a folder is in no project.
   */
  projectRootFor(lease: CapabilityLease | undefined): string | undefined {
    if (lease?.noPlace !== undefined) return undefined
    return this.#capabilities ? this.#capabilities.readsUnder(lease) : lease?.root ?? this.#openRoot ?? undefined
  }

  /**
   * Runs a job in this process. The job's lease names its checkout, and its
   * deadline is held for the whole run: a job is minutes of work by design,
   * and the wedge check is still there for every other request. The signal
   * reaches the plugin as `job/cancel`; code still running when the grace
   * after it ends, or a process the cancel cannot reach, is ended with the
   * process, so a stopped job never holds its slot for good.
   */
  async runJob(request: JobRunRequest, signal: AbortSignal): Promise<unknown> {
    await this.ensure()
    // The handshake needs a live pipe before registrations are restored.
    // A queued job needs the completed start, including the new snapshot.
    if (this.#starting) await this.#starting
    if (this.#disposed || signal.aborted) throw new Error('Stopped before it started.')
    const current = this.#contributions.find(entry => entry.kind === 'job' && entry.name === request.kind)
    if (!this.alive || this.#restartMessage || !current || (request.registrationId !== undefined && current.id !== request.registrationId)) {
      throw new Error(`The plugin no longer defines the job "${request.kind}".`)
    }
    const lifetime: ForgeLease = { controller: new AbortController(), resume: AsyncLocalStorage.snapshot(), hold: () => () => {},
      scope: { ...request.scope, actor: request.startedBy === 'agent' ? 'agent' : 'human' } }
    let settled = false
    const puts = new Set<Promise<unknown>>()
    let capabilityLease: string | undefined
    if (this.#capabilities) {
      const root = request.scope.workspaceRoot
      const lease: CapabilityLease = { ...(root === undefined ? {} : { root }), ...(request.scope.noPlace === undefined ? {} : { noPlace: request.scope.noPlace }),
          enterCheckout: request.scope.enterCheckout === true, ...(keepsFolder(request) ? { folder: root ?? null } : {}), jobFolder: request.workDir, jobRunning: () => !settled }
      capabilityLease = this.#leaseName(JOB_LEASE, lease, request.scope)
      this.#capabilityLeases.set(capabilityLease, {
        lease,
        hold: () => lifetime.hold(),
        // A job this job starts is started by whoever started this one, as it
        // is in the host's own process: an agent's job stays an agent's.
        started: { scope: request.scope, by: request.startedBy },
        // The job's Stop, and its own end, end the programs it asked the host to run.
        job: AbortSignal.any([signal, lifetime.controller.signal]),
        jobId: request.jobId, puts,
      })
    }
    const endAuthority = (): void => {
      settled = true
      lifetime.controller.abort()
      if (capabilityLease) this.#capabilityLeases.delete(capabilityLease)
    }
    lifetime.ended = endAuthority
    const { plugin: _plugin, registrationId, ...rest } = request
    // An agent's job is that agent's work for as long as it runs, long after
    // the call that started it has returned.
    const agent = request.startedBy === 'agent'
    if (agent) this.#agentCalls += 1
    const pending = this.#dispatch('job/run', {
      ...rest, registrationId: contributionId(this.strip(registrationId ?? current.id)), ...(capabilityLease ? { capabilityLease } : {}),
    }, lifetime)
    const release = lifetime.hold()
    const child = this.#child
    let overdue: ReturnType<typeof setTimeout> | null = null
    const end = (why: string): void => {
      if (settled || !child || this.#child !== child) return
      this.#logger.warn?.('a stopped job did not end; ending its plugin’s process', { job: request.jobId, why })
      child.kill('SIGKILL')
    }
    const cancel = (): void => {
      void this.call('job/cancel', { jobId: request.jobId }).catch(() => end('the stop could not be delivered'))
      overdue = setTimeout(() => end('it ran on past the grace after its stop'), this.#options.jobStopGraceMs ?? DEFAULT_JOB_STOP_GRACE_MS)
      overdue.unref?.()
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const { value } = await pending
      return value
    } finally {
      // First, or a process started after a crash could still ask in this job's name while the rest is waited for.
      endAuthority()
      // What was being put as it answered, failed or crashed is the job's, and on its record before it reads as ended.
      // No more can come. A Stop does not wait for it: a file that never arrives would keep the job's place for good.
      if (puts.size > 0 && !signal.aborted) {
        await Promise.race([Promise.allSettled(puts), new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))])
      }
      if (agent) this.#agentCalls -= 1
      if (overdue) clearTimeout(overdue)
      signal.removeEventListener('abort', cancel)
      release()
    }
  }

  /**
   * A child's `jobs/*` or `artifacts/*`, for the process's own plugin: the
   * identity is the pipe's and the grants are the person's, never the
   * process's say. A put during an invocation holds its deadline while the
   * host copies the file in.
   */
  async #answerWork(method: string, raw: unknown): Promise<unknown> {
    const work = this.#options.pluginWork
    const bound = this.#options.plugin
    if (!work || !bound || !this.#capabilities) throw new Error('Jobs and artifacts need a running host.')
    const plugin = { id: bound.id, permissions: bound.permissions }
    const params = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
    // Only as far as the proposals the host gave this plugin: a job's own put
    // is part of `jobs`, any other put, list or open is `artifacts`.
    const jobsPut = method === 'artifacts/put' && typeof (params['spec'] as { job?: unknown } | undefined)?.job === 'string'
    this.#capabilities.assertProposal(method.startsWith('jobs/') || jobsPut ? JOBS_PROPOSAL : ARTIFACTS_PROPOSAL)
    const leased = this.#leased(params['lease'])
    const text = (key: string): string => {
      const value = params[key]
      if (typeof value !== 'string') throw new Error(`${method} needs ${key}.`)
      return value
    }
    const count = (key: string): number | undefined => {
      const value = params[key]
      if (value === undefined) return undefined
      if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${key} is a whole number of bytes.`)
      return value as number
    }
    // A wait is the host's work, not the plugin's: the call's deadline holds while it lasts.
    const waitMs = typeof params['waitMs'] === 'number' && Number.isFinite(params['waitMs']) && params['waitMs'] > 0 ? params['waitMs'] : undefined
    const waiting = async <T>(work: () => Promise<T>): Promise<T> => {
      const release = waitMs !== undefined ? leased?.hold() : undefined
      try { return await work() } finally { release?.() }
    }
    // The child says when a read or a stop is its agent's tool; only a lease an agent's call holds is believed, and
    // the conversation is the lease's.
    const agent = params['agent'] === true && leased?.started?.by === 'agent' ? leased.started.scope : undefined
    switch (method) {
      case 'jobs/start': {
        // A child may omit its lease. During Flow work only a separately
        // attributed call can start another job, including during Stop grace.
        if (leased?.started?.by === 'flow' || (!leased?.started && [...this.#capabilityLeases.values()].some(entry => entry.started?.by === 'flow'))) {
          throw new Error('Use declared Flow steps or start the job from a separate invocation.')
        }
        const kind = text('kind')
        const folder = leased?.lease?.folder, from = leased?.started?.scope ?? leased?.of
        const scope = !from ? await this.#options.openProject?.()
          : folder === undefined ? from : commandJobScope(from, folder, this.#openFolder)
        return waiting(() => work.startJob(plugin, {
          kind,
          ...(params['input'] !== undefined ? { input: params['input'] } : {}),
          ...(scope ? { scope } : {}),
          startedBy: leased?.started?.by ?? 'plugin',
          ...(waitMs !== undefined ? { waitMs } : {}),
        }))
      }
      case 'jobs/status':
        return waiting(() => work.jobStatus(plugin, text('jobId'), params['agent'] === true ? {
          ...(agent ? { reader: agent } : {}),
          ...(waitMs !== undefined ? { waitMs } : {}),
          ...(params['wholeLog'] === true ? { wholeLog: true } : {}),
        } : undefined))
      case 'jobs/list': return work.listJobs(plugin)
      case 'jobs/stop': return work.stopJob(plugin, text('jobId'), agent)
      case 'jobs/progress': {
        const progress = (params['progress'] ?? {}) as { fraction?: unknown; message?: unknown }
        await work.jobProgress(plugin, text('jobId'), {
          fraction: typeof progress.fraction === 'number' ? progress.fraction : null,
          ...(typeof progress.message === 'string' ? { message: progress.message } : {}),
        })
        return null
      }
      case 'jobs/log':
        await work.jobLog(plugin, text('jobId'), text('line'))
        return null
      case 'artifacts/put': {
        const spec = (params['spec'] ?? {}) as Record<string, unknown>
        const put: ArtifactPut = {
          name: String(spec['name'] ?? ''),
          ...(typeof spec['path'] === 'string' ? { path: spec['path'] } : {}),
          ...(typeof spec['bytes'] === 'string' ? { bytes: new Uint8Array(Buffer.from(spec['bytes'], 'base64')) } : {}),
          ...(typeof spec['kind'] === 'string' ? { kind: spec['kind'] as ArtifactKind } : {}),
          ...(typeof spec['mimeType'] === 'string' ? { mimeType: spec['mimeType'] } : {}),
          ...(typeof spec['build'] === 'string' ? { build: spec['build'] } : {}),
          ...(spec['retention'] !== undefined ? { retention: spec['retention'] as never } : {}),
          ...(typeof spec['job'] === 'string' ? { job: spec['job'] } : {}),
        }
        // Asked here as well as of the board, which hears a moment later that a job ended. The put itself may come from
        // outside the job: its handle works wherever the plugin calls it.
        const job = put.job === undefined ? undefined : [...this.#capabilityLeases.values()].find((entry) => entry.jobId === put.job)
        if (put.job !== undefined && !job) throw new Error('That job has ended; an artifact is put while its job runs.')
        const release = leased?.hold()
        const noPlace = leased?.lease?.noPlace
        const putting = work.putArtifact(plugin, put, leased?.lease ? leased.lease.root ?? leased.lease.folder ?? undefined : this.#openRoot ?? undefined,
          noPlace === undefined ? this.#capabilities.readsUnder(leased?.lease) : undefined, noPlace)
        job?.puts?.add(putting)
        try {
          return await putting
        } finally {
          job?.puts?.delete(putting)
          release?.()
        }
      }
      case 'artifacts/list':
        return work.listArtifacts(plugin, {
          ...(typeof params['kind'] === 'string' ? { kind: params['kind'] as ArtifactKind } : {}),
          ...(typeof params['job'] === 'string' ? { job: params['job'] } : {}),
        })
      case 'artifacts/open': {
        const offset = count('offset'), length = count('length')
        const bytes = await work.openArtifact(plugin, text('reference'), { ...(offset !== undefined ? { offset } : {}), ...(length !== undefined ? { length } : {}) })
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
      }
    }
    throw new Error(`The host has no method ${method}.`)
  }

  /** Points `ctx.forge` at a plane that exists — the team plane's reasoning, verbatim. */
  setForgeEngine(engine: ForgeEngine | null): void {
    this.#options = { ...this.#options, forgeEngine: engine }
  }

  /** Points `ctx.agents` at a plane that exists — the team plane's reasoning, verbatim. */
  setAgentsEngine(engine: AgentsEngine | null): void {
    this.#options = { ...this.#options, agentsEngine: engine }
  }

  /** The child's last-pushed truth; empty while it is down. */
  get plugins(): readonly PluginInstance[] {
    return this.#plugins
  }

  get contributions(): readonly CapabilityContribution[] {
    return this.#contributions
  }

  get alive(): boolean {
    return this.#child === this.#negotiated && this.#child?.pid !== undefined && this.#child.exitCode === null && this.#child.signalCode === null
  }

  /** Whether it crashed too often and is stopped until someone starts it again. */
  get failed(): boolean {
    return this.#crashes > this.#restartLimit || this.#stoppedForAppCalls
  }

  /** Why it is stopped until someone starts it again, in a sentence; null when it is not. */
  get failure(): string | null {
    const plugin = this.#options.plugin
    if (this.#stoppedForAppCalls) return `${plugin?.identity.name ?? 'Its plugin'} was stopped because calls from its page would not stop. Turn it off and on again to retry.`
    if (this.#crashes <= this.#restartLimit) return null
    if (this.#lastLimit) return `${this.#lastLimit} It happened again after it was restarted, so it waits for you. Turn it off and on again to retry.`
    return plugin
      ? `${plugin.identity.name} crashed repeatedly and has been stopped. Turn it off and on again to retry.`
      : 'The plugin installer crashed repeatedly and has been stopped. Restart HarnessDesk.'
  }

  get #restartLimit(): number {
    return this.#options.restarts?.count ?? BACKOFF_MS.length
  }

  /** The plugin this process runs, or null for the installer. */
  get bound(): BoundPlugin | null {
    return this.#options.plugin ?? null
  }

  /** Why the last start was refused before a process was spawned; null when it was not. */
  get problem(): string | null {
    return this.#problem
  }

  /**
   * The instance id the host gives this plugin. The process numbers its own
   * instances, and a plugin can write any number it likes into a frame, so
   * the id everyone else sees is the host's, and it stays the same across
   * restarts.
   */
  get instanceId(): PluginInstanceId | null {
    return this.#options.plugin ? installedInstanceId(this.#options.plugin.id) : null
  }

  /** Whether an instance id the process reported is its own plugin's. */
  #isOwn(instanceId: unknown): boolean {
    const bound = this.#options.plugin
    if (!bound || typeof instanceId !== 'string') return false
    const prefix = `${bound.id}#`
    return instanceId.startsWith(prefix) && /^[0-9]+$/.test(instanceId.slice(prefix.length))
  }

  /** The prefix every contribution id from this process carries. */
  get #prefix(): string {
    return this.#options.plugin ? `plugin:${this.#options.plugin.id}:${this.#registrationGeneration}:` : CHILD_ID_PREFIX
  }

  #namespaced(id: string | ContributionId): ContributionId {
    return `${this.#prefix}${String(id)}` as ContributionId
  }

  /** Whether a namespaced id belongs to this process. */
  owns(id: ContributionId): boolean {
    return String(id).startsWith(this.#prefix)
  }

  /** The id as the process knows it. */
  strip(id: ContributionId): string {
    return String(id).slice(this.#prefix.length)
  }

  /** Stores the configuration and sends it; a restarted process is sent it again. */
  async reconfigure(config: Readonly<Record<string, unknown>>): Promise<void> {
    const plugin = this.#options.plugin
    if (!plugin) throw new Error('The installer process runs no plugin to configure.')
    this.#config = config
    if (this.#wantInstalled && (this.#starting || !this.alive)) {
      await (this.#starting ?? this.ensure())
      if (this.#startingConfig === config || this.#config !== config) return
    }
    await this.call('plugin/reconfigure', { pluginId: plugin.id, config })
  }

  /** Brings the child up if it is not already. Concurrent callers share one start. */
  async ensure(): Promise<void> {
    if (this.#disposed) throw new Error('The plugin host has been disposed.')
    if (this.#starting) return this.#starting
    if (this.alive) return
    const failure = this.failure
    if (failure) throw new Error(failure)
    this.#starting ??= this.#start().finally(() => {
      this.#starting = null
    })
    await this.#starting
  }

  /** Loads the bound plugin with its settings, now and after every restart. */
  async loadInstalled(config = this.#config): Promise<void> {
    this.#config = config
    this.#wantInstalled = true
    if (this.#starting || !this.alive) await (this.#starting ?? this.ensure())
    else await this.#loadInstalled()
  }

  async #loadInstalled(starting = false): Promise<void> {
    const config = this.#config
    this.#startingConfig = config
    const params = config === null ? {} : { config }
    if (starting) await this.#dispatch('plugins/loadInstalled', params)
    else await this.call('plugins/loadInstalled', params)
  }

  async #start(): Promise<void> {
    if (this.#options.beforeStart) {
      try {
        await this.#options.beforeStart()
        this.#problem = null
      } catch (error) {
        this.#refuse(error)
        throw error
      }
    }
    const plugin = this.#options.plugin
    // Asked before the check below, because nothing may await between that
    // check and the spawn. The answer is cached per runtime, so only the
    // first start pays for the probe.
    const choice: PluginRuntimeChoice | null = plugin
      ? await (this.#options.confinement?.() ?? Promise.resolve({ runtime: null, reason: 'confinement is off' } as const)).catch(
          (error: unknown) => ({ runtime: null, reason: `the runtime could not be chosen (${error instanceof Error ? error.message : String(error)})` }) as const,
        )
      : null
    // The sandbox is asked here too, for the same reason; it applies only to
    // a confined process, whose reads it mirrors.
    const sandbox: PluginSandbox | null = plugin && choice?.runtime && this.#options.sandbox
      ? await this.#options.sandbox(choice.runtime).catch(
          (error: unknown) => ({ applied: false, reason: `the sandbox could not be checked (${error instanceof Error ? error.message : String(error)})` }) as const,
        )
      : null
    // A stop or uninstall that landed while the checks above were reading must
    // not be followed by a spawn: the plugin's code would load and run, and
    // its files may already be on their way out. Nothing awaits between here
    // and the spawn, so a later dispose() finds the child and ends it.
    if (this.#disposed) throw new Error('The plugin host has been disposed.')
    let command = process.execPath
    let args: readonly string[] = [CHILD_ENTRY]
    // A plugin's process starts from an allowlist, never the host's own
    // environment: a token the host was started with is not the plugin's.
    // The installer runs no plugin code and needs the package manager's
    // configuration, so it keeps the host's. ELECTRON_RUN_AS_NODE makes the
    // same spawn work when the parent is the Electron main process: the
    // child must be plain Node, never a second app.
    let env: NodeJS.ProcessEnv = plugin
      ? pluginProcessEnvironment(this.#options.env)
      : { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...this.#options.env }
    if (plugin && choice?.runtime) {
      // Read access to the child's own code and the plugin's directory, and
      // nothing else: no writes, network, programs, workers or addons.
      command = choice.runtime.binary
      args = confinedArgs(CHILD_ENTRY, plugin.directory)
      env = runtimeEnvironment(env, choice.runtime)
      const sandboxWas = this.#confinement?.confined ? this.#confinement.sandbox : undefined
      this.#confinement = { confined: true, runtime: `${choice.runtime.label} (Node ${choice.runtime.version})`, ...(sandbox ? { sandbox } : {}) }
      // Where there is a sandbox and it could not be applied, say so once; elsewhere the stats carry it.
      if (process.platform === 'darwin' && sandbox && !sandbox.applied && (sandboxWas === undefined || sandboxWas.applied)) {
        this.#logger.warn?.('plugin runs outside the sandbox', { plugin: plugin.id, reason: sandbox.reason })
      }
    } else if (plugin && choice) {
      const reason = choice.runtime === null ? choice.reason : 'no runtime'
      if (this.#confinement?.confined !== false) {
        this.#logger.warn?.('plugin runs unconfined', { plugin: plugin.id, reason })
      }
      this.#confinement = { confined: false, reason }
    }
    // The memory limit reaches the plugin's heap from the start (`limits.ts`).
    args = [...this.#heapArgs(), ...args]
    // The sandbox wraps the runtime, with the same reads the permission
    // model grants; it holds from the runtime's first instruction.
    if (plugin && choice?.runtime && sandbox?.applied) {
      const wrapped = sandboxed(choice.runtime.binary, args, confinedReads(CHILD_ENTRY, plugin.directory), plugin.directory)
      command = wrapped.command
      args = wrapped.args
    }
    const child = spawn(command, [...args], { stdio: ['pipe', 'pipe', 'pipe'], env })
    this.#child = child
    this.#registrationGeneration = randomUUID()
    this.#reportedInstanceId = null
    // A new process numbers its contributions afresh.
    this.#roots.clear()
    this.#unresolved = {}

    // A write that lands after the child is gone answers EPIPE on stdin; an
    // unheard `error` there is an uncaught exception in the host process.
    child.stdin?.on('error', (error) => this.#logger.warn?.('plugin host stdin', { error: error.message }))
    child.on('error', (error) => this.#logger.warn?.('plugin host process', { error: error.message }))
    const lines = createInterface({ input: child.stdout! })
    lines.on('line', (line) => {
      if (this.#child === child && !this.#disposed) this.#onLine(line)
    })
    const errors = createInterface({ input: child.stderr! })
    errors.on('line', (line) => {
      this.#logger.debug?.('plugin host', { line })
      this.#options.onLog?.(line)
      if (HEAP_FULL.test(line)) this.#heapFull = child
    })

    child.on('exit', (code, signal) => {
      if (this.#child !== child) return
      this.#child = null
      this.#negotiated = null
      this.#watchEnd()
      const limit = this.#limitOf(child)
      this.#lastLimit = limit?.reason ?? null
      if (this.#limitStop?.child === child) this.#limitStop = null
      if (this.#heapFull === child) this.#heapFull = null
      // A program the process started dies with it, as it did when the
      // process ran it itself.
      this.#capabilityRuns.abort()
      this.#capabilityRuns = new AbortController()
      // Every waiting caller learns immediately: a turn blocked on a tool
      // must fail now, not when a timeout eventually fires.
      const how = signal ? ` (${signal})` : code !== null ? ` (code ${code})` : ''
      const bound = this.#options.plugin
      const stopped = this.#restartedForAppCall === child
      this.#restartedForAppCall = null
      const reason = new Error(
        limit ? limit.reason
        : stopped
          ? `A call from ${bound?.identity.name ?? 'a plugin'}'s page would not stop, so its process was restarted.`
          : bound
          ? `${bound.identity.name} exited${how}. Its tools are unavailable until it restarts.`
          : `The plugin installer exited${how}.`,
      )
      // Retain the Settings row and hook protections through a restart. Neither
      // a Flow's source nor a job definition may outlive the process that sent it.
      this.#restartMessage = reason.message
      const previous = this.#contributions
      this.#contributions = previous.filter(entry => entry.kind !== 'flow' && entry.kind !== 'job')
      this.#plugins = this.#plugins.map(plugin => ({
        ...plugin, state: { type: 'loading', message: reason.message }, contributions: this.#contributions,
      }))
      if (previous.length !== this.#contributions.length) {
        for (const plugin of this.#plugins) {
          this.#options.onEvent?.({ type: 'contributions/changed', owner: plugin.instanceId,
            revision: plugin.revision, contributions: this.#contributions })
        }
      }
      for (const pending of this.#pending.values()) {
        if (pending.timer) clearTimeout(pending.timer)
        pending.reject(reason)
      }
      this.#pending.clear()
      if (this.#disposed) return
      if (stopped) {
        // Not a crash: the host stopped it, and starts it again at once. Its
        // pages keep their lines, as after any restart of the same start.
        // Past its allowance in the window it waits for the person instead,
        // as a plugin that keeps crashing does.
        const at = Date.now()
        const allowed = this.#options.appCallRestarts ?? DEFAULT_APP_CALL_RESTARTS
        this.#appCallRestarts = [...this.#appCallRestarts.filter((then) => at - then < allowed.withinMs), at]
        if (this.#appCallRestarts.length > allowed.count) {
          this.#stoppedForAppCalls = true
          const name = bound?.identity.name ?? 'Its plugin'
          const message = `${name} was stopped: calls from its page would not stop, ${this.#appCallRestarts.length} times in ${Math.round(allowed.withinMs / 60_000) || 1} minutes. It waits for you to restart it.`
          this.#logger.error?.('plugin host stopped for page calls that would not stop')
          this.#options.onLog?.(`${new Date(at).toISOString()} ${message}`)
          this.#options.onExit?.({ at, code, signal, cause: 'would-not-stop' })
          this.#options.onEvent?.({ type: 'extension/log', owner: this.instanceId ?? pluginInstanceId('plugin-host'), level: 'error', message })
          return
        }
        this.#options.onExit?.({ at, code, signal, cause: 'would-not-stop' })
        this.#logger.warn?.('plugin host restarted for a page call that would not stop')
        this.#options.onLog?.(`${new Date().toISOString()} ${reason.message}`)
        this.#options.onEvent?.({ type: 'extension/log', owner: this.instanceId ?? pluginInstanceId('plugin-host'), level: 'warn', message: reason.message })
        setTimeout(() => {
          if (!this.#disposed && !this.alive) {
            void this.ensure().catch((error: unknown) => this.#logger.error?.('plugin host restart failed', { error: String(error) }))
          }
        }, 0).unref?.()
        return
      }
      // A crash after a long healthy run is a fresh incident, not the next
      // rung of the backoff ladder, and nothing else clears the ladder: a
      // plugin's events do not, since loading it produces them. A process
      // stopped for silence was healthy only until it last answered or worked
      // (`limits.ts`). A counted window clears only with time.
      const restarts = this.#options.restarts
      const ranUntil = limit?.healthyUntil ?? Date.now()
      const lasted = ranUntil - this.#startedAt > (this.#options.healthyRunMs ?? 30_000)
      if (restarts ? Date.now() - this.#lastCrashAt > restarts.withinMs : lasted) this.#crashes = 0
      this.#lastCrashAt = Date.now()
      this.#crashes += 1
      this.#logger.warn?.('plugin host exited', { code, signal, crashes: this.#crashes })
      this.#options.onLog?.(`${new Date().toISOString()} ${reason.message}`)
      this.#options.onExit?.({ at: this.#lastCrashAt, code, signal, ...(limit ? { cause: limit.cause, reason: limit.reason } : {}) })
      this.#options.onEvent?.({
        type: 'extension/log',
        owner: this.instanceId ?? pluginInstanceId('plugin-host'),
        level: 'error',
        message: reason.message,
      })
      if (this.#crashes > this.#restartLimit) {
        this.#logger.error?.('plugin host crashed repeatedly; giving up')
        return
      }
      const delay = BACKOFF_MS[Math.min(this.#crashes - 1, BACKOFF_MS.length - 1)]
      setTimeout(() => {
        if (!this.#disposed && !this.alive) {
          void this.ensure().catch((error: unknown) =>
            this.#logger.error?.('plugin host restart failed', { error: String(error) }),
          )
        }
      }, delay).unref?.()
    })

    try {
      await once(child, 'spawn')
    } catch (error) {
      if (this.#child === child) {
        this.#child = null
        this.#refuse(error)
      }
      throw error
    }
    this.#startedAt = Date.now()
    try {
      const hello = await this.#dispatch('host/hello', {
        protocolVersion: EXTENSION_PROTOCOL_VERSION,
        ...(this.#options.requestTimeoutScale !== undefined ? { requestTimeoutScale: this.#options.requestTimeoutScale } : {}),
        inlineBrowser: Boolean(this.#options.browserEngine) || this.#confined,
        ...(this.#confined ? { confined: true } : {}),
        // A restarted child starts on the defaults, so where pages open goes
        // in the greeting rather than being sent once and forgotten.
        ...(this.#browser ? { browser: this.#browser } : {}),
        ...(this.#options.plugin
          ? {
              plugin: {
                id: this.#options.plugin.id,
                directory: this.#confined ? real(this.#options.plugin.directory) : this.#options.plugin.directory,
                permissions: this.#options.plugin.permissions,
                ...(this.#options.plugin.proposedApi?.length ? { proposedApi: true } : {}),
              },
            }
          : {}),
      }, undefined, undefined, this.#options.handshakeTimeoutMs)
      if (hello?.protocolVersion !== EXTENSION_PROTOCOL_VERSION) {
        throw new Error(`Expected extension protocol ${EXTENSION_PROTOCOL_VERSION}; the plugin host replied with ${hello?.protocolVersion ?? 'no version'}.`)
      }
      if (this.#child !== child || this.#disposed) throw new Error('The plugin host stopped during negotiation.')
      this.#negotiated = child
      this.#logger.info?.('plugin host ready', { pid: hello.pid, plugin: this.#options.plugin?.id })
      this.#watchStart(child)
      // Restore the plugin before releasing callers waiting for this start.
      if (this.#wantInstalled) await this.#loadInstalled(true)
    } catch (error) {
      if (this.#child === child) {
        this.#child = null
        this.#negotiated = null
        this.#watchEnd()
        child.kill('SIGKILL')
        const reason = error instanceof Error ? error : new Error(String(error))
        for (const pending of this.#pending.values()) {
          if (pending.timer) clearTimeout(pending.timer)
          pending.reject(reason)
        }
        this.#pending.clear()
      }
      this.#refuse(error)
      throw error
    }
  }

  /** A start that did not bring the plugin back: nothing it advertised stays, and the reason is shown. */
  #refuse(error: unknown): void {
    this.#problem = error instanceof Error ? error.message : String(error)
    // The snapshot was kept so a restart would not flicker; a refused
    // restart is not one, and tools it still advertised would fail.
    this.#plugins = []
    this.#contributions = []
    this.#options.onRefused?.()
  }

  #onLine(line: string): void {
    if (line.trim().length === 0) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      this.#logger.warn?.('unparseable line from plugin host', { line: line.slice(0, 200) })
      return
    }
    if (!isChildMessage(parsed)) return
    if (this.#negotiated !== this.#child && ('request' in parsed || 'notification' in parsed)) return
    if ('request' in parsed) {
      void this.#answer(parsed)
      return
    }
    if ('notification' in parsed) {
      try {
        this.#onNotification(parsed.notification)
      } catch (error) {
        // A frame the checks below did not foresee is still only that
        // process's mistake: dropped here, it cannot take the host down with it.
        this.#logger.warn?.('malformed notification from plugin host', { error: String(error) })
      }
      return
    }
    const pending = this.#pending.get(parsed.id)
    if (!pending) {
      this.#logger.debug?.('plugin host reply ignored with no pending request', { id: parsed.id })
      return
    }
    this.#pending.delete(parsed.id)
    if (pending.timer) clearTimeout(pending.timer)
    pending.ended?.()
    if ('error' in parsed) pending.reject(new Error(parsed.error.message))
    else pending.resolve(parsed.result)
  }

  /**
   * A contribution as the host keeps it: its id namespaced, and a workspace
   * scope's root resolved here. A confined process cannot resolve a path it
   * has no grant for, so the root it reports may be a spelling, not the
   * checkout; resolving it in the host is what a process that could would do.
   */
  #received<T extends CapabilityContribution>(entry: T): T {
    const scope = entry.scope
    if (scope.kind !== 'workspace') return { ...entry, id: this.#namespaced(entry.id) }
    // Resolved once per contribution and spelling, when first seen, so a
    // symlink retargeted later cannot move a scope already registered.
    const key = `${entry.id}\0${scope.root}`
    let root = this.#roots.get(key)
    if (root === undefined) {
      root = canonicalRoot(scope.root)
      this.#roots.set(key, root)
      if (root !== scope.root) this.#unresolved[entry.id] = { from: scope.root, to: root }
    }
    return { ...entry, id: this.#namespaced(entry.id), scope: { ...scope, root } }
  }

  /** Tells the process what the roots it could not resolve resolved to; see `scopes/resolved`. */
  #sendResolvedRoots(): void {
    const roots = this.#unresolved
    if (Object.keys(roots).length === 0) return
    this.#unresolved = {}
    void this.call('scopes/resolved', { roots }).catch((error: unknown) =>
      this.#logger.debug?.('plugin host did not take resolved roots', { error: String(error) }))
  }

  /** A notification from the process: a snapshot of its plugin, or an event about it. */
  #onNotification(notification: PluginHostNotification): void {
    if (notification.kind === 'snapshot') {
      // Child ids are namespaced at this boundary: both kernels number
      // their contributions c1, c2, … independently, and unprefixed child
      // ids shadow in-process ones — a live Codex run resolved a child
      // browser tool to c2 and executed the built-in Search tool that
      // owned c2 in the kernel. Ids must be unique across the merge.
      const { plugins, contributions } = this.#checked(notification.plugins, notification.contributions)
      this.#plugins = plugins.map((plugin) => ({
        ...plugin,
        contributions: plugin.contributions.map((entry) => this.#received(entry)),
      }))
      const previous = this.#contributions
      this.#contributions = contributions.map((entry) => this.#received(entry))
      // Forget the resolutions of contributions the process no longer has.
      const live = new Set(contributions.map((entry) => String(entry.id)))
      for (const key of this.#roots.keys()) if (!live.has(key.slice(0, key.indexOf('\0')))) this.#roots.delete(key)
      this.#sendResolvedRoots()
      if (this.#restartMessage && this.#plugins[0]) {
        this.#restartMessage = undefined
        this.#options.onEvent?.({ type: 'plugin/updated', plugin: this.#plugins[0] })
      }
      // A child event may precede the snapshot or never arrive. Readers of
      // list() must see the accepted generation when a Flow or job changes.
      const step = (entry: CapabilityContribution) => entry.kind === 'flow' || entry.kind === 'job' || entry.kind === 'hook' || entry.kind === 'tool' || entry.kind === 'command'
      if (!isDeepStrictEqual(previous.filter(step), this.#contributions.filter(step)) && this.instanceId) {
        this.#options.onEvent?.({ type: 'contributions/changed', owner: this.instanceId,
          revision: this.#plugins[0]?.revision ?? 0, contributions: this.#contributions })
      }
      this.#options.onSnapshot?.()
    } else {
      const event = this.#checkedEvent(notification.event)
      this.#sendResolvedRoots()
      if (event) this.#options.onEvent?.(event)
    }
  }

  /**
   * A snapshot, held to what the host knows about the plugin on this pipe.
   *
   * The process reports what its plugin registered; it does not get to say
   * which plugin it is or what that plugin may do. Only the bound plugin's
   * entry is kept, its identity and permissions are replaced with the host's
   * own, and a contribution its permissions do not allow is dropped.
   */
  #checked(
    plugins: readonly PluginInstance[],
    contributions: readonly CapabilityContribution[],
  ): { plugins: readonly PluginInstance[]; contributions: readonly CapabilityContribution[] } {
    const bound = this.#options.plugin
    const own = this.instanceId
    if (!bound || !own || !Array.isArray(plugins)) return { plugins: [], contributions: [] }
    // The frame is the process's, so its shape is too: anything that is not
    // a plugin entry is not one, rather than something to dereference.
    const reported = plugins.find((plugin) =>
      isRecord(plugin) && isRecord(plugin.identity) && plugin.identity.id === bound.id && this.#isOwn(plugin.instanceId))
    if (!reported) return { plugins: [], contributions: [] }
    this.#reportedInstanceId = String(reported.instanceId)
    const kept = this.#allowed(reported.instanceId, contributions)
    return {
      plugins: [{
        ...reported,
        instanceId: own,
        identity: bound.identity,
        permissions: bound.permissions,
        contributions: kept,
      }],
      contributions: kept,
    }
  }

  /** Whether the host gave this process's plugin the proposed API `name`. */
  #granted(name: string): boolean {
    try {
      this.#capabilities?.assertProposal(name)
      return this.#capabilities !== null
    } catch {
      return false
    }
  }

  /** The contributions `owner` may make, re-owned by the host's instance id. */
  #allowed(owner: PluginInstanceId, contributions: readonly CapabilityContribution[]): CapabilityContribution[] {
    const bound = this.#options.plugin
    const own = this.instanceId
    if (!bound || !own || !Array.isArray(contributions)) return []
    const kept: CapabilityContribution[] = []
    const names = new Set<string>()
    const ids = new Set<string>()
    // A Flow must never claim another contribution's id, even if it arrives first.
    for (const entry of contributions) {
      if (isRecord(entry) && entry.owner === owner && entry.kind !== 'flow' && typeof entry.id === 'string') ids.add(entry.id)
    }
    for (const entry of contributions as readonly CapabilityContribution[]) {
      if (!isRecord(entry) || entry.owner !== owner) continue
      if (entry.kind === 'flow') {
        if (names.size >= PLUGIN_FLOW_LIMIT || !this.#granted(FLOWS_PROPOSAL) ||
          !isPluginFlowId(entry.name) || names.has(entry.name) || !isPluginFlowSource(entry.source) ||
          typeof entry.id !== 'string' || !/^c[1-9][0-9]{0,15}$/.test(entry.id) || ids.has(entry.id) ||
          !Number.isSafeInteger(entry.revision) || entry.revision < 0 || entry.scope?.kind !== 'global') continue
        names.add(entry.name)
        ids.add(entry.id)
        kept.push({ kind: 'flow', id: entry.id, revision: entry.revision, owner: own,
          scope: { kind: 'global' }, name: entry.name, source: entry.source })
        continue
      }
      if (entry.kind === 'ui' && !bound.permissions.ui.contribute) continue
      if (entry.kind === 'job' && (!this.#granted(JOBS_PROPOSAL) ||
        (entry.flowAction !== undefined && !bound.actions?.some(action => action.id === entry.flowAction)))) continue
      kept.push(withoutPhone({ ...entry, owner: own }, bound.permissions.ui.phone === true))
    }
    return kept
  }

  /**
   * An event, held to the same rule as a snapshot: it may speak only about
   * this process's own plugin, and what it says is what the host knows.
   * Events go straight to Settings and the renderer, which key plugins and
   * contributions by instance id, so an unchecked one could rewrite or remove
   * another plugin's row.
   */
  #checkedEvent(event: ExtensionEvent): ExtensionEvent | null {
    const own = this.instanceId
    if (!own) return null
    switch (event?.type) {
      case 'plugin/added':
      case 'plugin/updated': {
        if (!isRecord(event.plugin)) return null
        const plugin = this.#checked([event.plugin], event.plugin.contributions).plugins[0]
        if (!plugin) return null
        return {
          type: event.type,
          plugin: { ...plugin, contributions: plugin.contributions.map((entry) => this.#received(entry)) },
        }
      }
      case 'plugin/removed':
        // Whether an installed plugin is there is the host's to say, like
        // whether it is on: only an uninstall removes its row. A process
        // reporting its own plugin gone would take the row, and the switch
        // that stops it, away while the process ran on.
        return null
      case 'contributions/changed':
        if (!this.#isOwn(event.owner) || !Array.isArray(event.contributions)) return null
        return {
          type: 'contributions/changed',
          owner: own,
          revision: event.revision,
          contributions: this.#allowed(event.owner, event.contributions).map((entry) => this.#received(entry)),
        }
      case 'extension/log':
        return { type: 'extension/log', owner: own, level: event.level, message: String(event.message) }
      default:
        return null
    }
  }

  /**
   * Who is asking is the pipe the request came in on, never a field in it.
   * Every place a request names a plugin is overwritten with this process's
   * own, so a request naming another plugin is simply a request from this one.
   */
  #attributed(request: ChildToHostRequest): ChildToHostRequest {
    const bound = this.#options.plugin
    if (!bound) return request
    const params = { ...(request.params as Record<string, unknown>) }
    if (request.method.startsWith('editor/')) params['pluginId'] = bound.id
    if (request.method.startsWith('team/') || request.method.startsWith('forge/') || request.method.startsWith('agents/')) {
      const instance = this.#plugins[0]?.instanceId
      delete params['lease']
      const { plugin: _claimed, ...scope } = (params['scope'] ?? {}) as Record<string, unknown>
      params['scope'] = instance === undefined ? scope : { ...scope, plugin: String(instance) }
    }
    return { ...request, params } as ChildToHostRequest
  }

  /**
   * A child's request, answered from the parent's own engines.
   *
   * Each family checks for its own engine, not one guard for both: a host
   * with a browser but no editor plane must answer `browser/*` and refuse
   * `editor/*`, and the single up-front check this method used to open with
   * would have refused every editor call on a host that simply had no pane.
   */
  async #answer(request: ChildToHostRequest): Promise<void> {
    const sourceChild = this.#child
    const { lease: ridden } = (request.params ?? {}) as { readonly lease?: unknown }
    request = this.#attributed(request)
    const reply = (message: HostToChildResponse): void => {
      if (this.#child !== sourceChild) return
      sourceChild?.stdin?.write(`${JSON.stringify(message)}\n`)
    }
    const refuse = (message: string): void => {
      reply({ response: request.request, error: { message } })
    }
    try {
      if (/^(?:agents|forge|team)\//.test(request.method) && this.#callerGone(ridden)) throw new Error(CALLER_GONE_REFUSAL)
      if (request.method === 'capability/call') {
        const result = await this.#serveCapability(request.params)
        reply({ response: request.request, result: result === undefined ? null : result })
        return
      }
      if (request.method === 'computer/call') {
        const child=this.#child
        const params=request.params as ChildToHostMethods['computer/call']['params']
        const lease=this.#computerInvocations.get(params?.invocation)
        const plugin=this.#plugins.find(p=>String(p.instanceId)===lease?.owner)
        if (!await this.#computerGranted() || this.#child!==child || !lease || lease.signal.aborted || this.#computerInvocations.get(params.invocation)!==lease || !plugin?.enabled || !plugin.permissions.computer || !this.#options.computerEngine) throw new Error('This computer request has no live invocation with a computer permission grant.')
        // The invocation's deadline waits while the person answers an approval
        // and the helper works, up to the call's own end-to-end bound; past it
        // the call is stopped and refused rather than left holding the computer.
        const timeoutMs=computerCallTimeoutMs(params.call)*(this.#options.requestTimeoutScale ?? 1)
        const release=lease.hold()
        let timer:ReturnType<typeof setTimeout>|undefined
        try {
          const expired=new Promise<never>((_,reject)=>{
            timer=setTimeout(()=>{reject(new Error('The computer operation exceeded its bounded work deadline.'));lease.abort()},timeoutMs)
            timer.unref?.()
          })
          const work=resumePluginCall(lease.behind,()=>withComputerInvocation(lease.invocation,()=>withComputerInputSignal(lease.signal,()=>answerComputerCall(this.#options.computerEngine!,params.call))))
          work.catch(()=>{})
          const result=await Promise.race([work,expired])
          if(lease.signal.aborted)throw new Error('Stopped by the person.')
          reply({response:request.request,result:result===undefined?null:result});return
        } finally {clearTimeout(timer);release()}
      }
      if (request.method === 'ios/call') {
        const child = this.#child
        const current = this.#iosState()
        if (!await this.#iosGranted() || !current()) throw new Error(IOS_NOT_GRANTED)
        const params = request.params as ChildToHostMethods['ios/call']['params']
        const lease = this.#iosInvocations.get(params?.invocation)
        const plugin = this.#plugins.find(p => String(p.instanceId) === lease?.owner)
        // The process holds one plugin, and its grant is the host's record of what was consented to.
        if (!plugin?.enabled || plugin.permissions.ios !== true || !lease || lease.signal.aborted || !this.#options.iosEngine) throw new Error('This simulator request has no live invocation with an iOS permission grant.')
        if (this.#child !== child || this.#iosInvocations.get(params.invocation) !== lease) throw new Error('This simulator invocation has ended.')
        const timeoutMs = iosCallTimeoutMs(params.call) * (this.#options.requestTimeoutScale ?? 1)
        const release = lease.hold()
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const expired = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error('The simulator operation exceeded its bounded work deadline.'))
              lease.abort()
            }, timeoutMs)
            timer.unref?.()
          })
          const result = await Promise.race([resumePluginCall(lease.behind, () => withIosInputSignal(lease.signal, () => withIosScope(lease.scope, () => answerIosCall(this.#options.iosEngine!, params.call)))), expired])
          reply({ response: request.request, result: result === undefined ? null : result }); return
        } finally { clearTimeout(timer); release() }
      }
      if (request.method.startsWith('jobs/') || request.method.startsWith('artifacts/')) {
        const result = await this.#answerWork(request.method, request.params)
        reply({ response: request.request, result: result === undefined ? null : result })
        return
      }
      if (request.method === 'notify/send') {
        // A note under the plugin's name. The pipe names the plugin; the grant and the proposal are the host's record,
        // never the process's say.
        const bound = this.#options.plugin
        const notes = this.#options.pluginNotes
        if (!bound || !this.#capabilities || this.#plugins[0]?.enabled === false) throw new Error('This plugin is not running.')
        this.#capabilities.assertProposal('notify')
        if (bound.permissions.ui?.phone !== true) throw new Error('This plugin was not granted notes on the phone (ui.phone).')
        if (!notes) throw new Error('This desk sends no notes to a phone.')
        const note = cleanNote(request.params)
        if ('refused' in note) throw new Error(note.refused)
        reply({ response: request.request, result: await notes(String(installedInstanceId(bound.id)), note) })
        return
      }
      if (request.method === 'plugins/call' || request.method === 'plugins/status') {
        reply({ response: request.request, result: await this.#servePluginCalls(request.method, request.params) })
        return
      }
      if (request.method === 'app/post') {
        // An event for the plugin's own pages. The pipe names the plugin;
        // nothing in the request can name another one's pages.
        const params = request.params as ChildToHostMethods['app/post']['params']
        if (this.#options.plugin?.permissions.app !== true || this.#plugins[0]?.enabled === false) {
          throw new Error('This plugin was not granted a screen of its own.')
        }
        // `ctx.app` is a proposed API: the parent believes only the list it started the plugin with.
        this.#capabilities?.assertProposal('app')
        if (!isAppName(params?.name)) throw new Error('An event for a screen needs a name.')
        // Refused to the plugin, never dropped on the way: an event its page could not be sent.
        const data = asAppJson(params.data)
        assertAppEventFits(params.name, data)
        const delivered = this.#options.onAppPost?.(params.name, data) ?? 0
        reply({ response: request.request, result: { delivered } })
        return
      }
      if (request.method.startsWith('editor/')) {
        const plane = this.#options.editorEngine
        if (!plane) {
          refuse('The host has no editor plane.')
          return
        }
        const refusal = this.#editorRefusal(request.method)
        if (refusal) {
          refuse(refusal)
          return
        }
        switch (request.method) {
          case 'editor/open': {
            const { path, pluginId } = request.params as { path: string; pluginId: string }
            await plane.open(path, pluginId)
            reply({ response: request.request, result: null })
            return
          }
          case 'editor/applyEdits': {
            const { path, edits, pluginId } = request.params as {
              path: string
              edits: readonly EditorEdit[]
              pluginId: string
            }
            reply({ response: request.request, result: await plane.applyEdits(path, edits, pluginId) })
            return
          }
          case 'editor/decorate': {
            const { path, decorations, pluginId } = request.params as {
              path: string
              decorations: readonly UiDecoration[]
              pluginId: string
            }
            await plane.decorate(path, decorations, pluginId)
            reply({ response: request.request, result: null })
            return
          }
          case 'editor/close': {
            const { path } = request.params as { path: string }
            await plane.close(path)
            reply({ response: request.request, result: null })
            return
          }
          case 'editor/events': {
            const { pluginId } = request.params as { pluginId: string }
            reply({ response: request.request, result: await plane.drain(pluginId) })
            return
          }
          default:
            refuse(`Unknown request ${String(request.method)}.`)
            return
        }
      }

      if (request.method.startsWith('forge/')) {
        const plane = this.#options.forgeEngine
        if (!plane) {
          refuse('The host has no forge plane.')
          return
        }
        const params = request.params as Record<string, unknown>
        // Every forge verb rides a live invocation the parent dispatched to
        // the plugin that speaks — the identity too. It names no
        // conversation, but the grant it needs is per plugin, and the arming
        // is the one thing the parent knows about which plugin is speaking:
        // without it, any plugin in the shared child could read the forge
        // login by writing the frame itself. See the team block below.
        const scope = (params['scope'] ?? {}) as ForgeScope & { readonly forgeLease?: unknown }
        const plugin = this.#plugins.find(entry => String(entry.instanceId) === scope.plugin)
        const grant = plugin?.permissions.forge
        const token = scope.forgeLease
        const suggestion = typeof token === 'string' ? this.#suggestionForgeLeases.get(token) : undefined
        if (token !== undefined && (!suggestion || !plugin?.enabled || !(grant === true || grant && (grant.publish || grant.write)) ||
            suggestion.scope.plugin !== scope.plugin || suggestion.scope.runtime !== scope.runtime ||
            suggestion.scope.sessionId !== scope.sessionId || suggestion.controller.signal.aborted)) {
          refuse('This forge call does not belong to a live suggestion.')
          return
        }
        if (!suggestion && !this.#armedFor(scope, 'forge')) {
          refuse(
            'Refused: this forge call does not ride a live invocation the host dispatched to this plugin for that conversation, so it cannot be attributed. Forge verbs work only while a tool call, context resolution, or command for that conversation — dispatched to this plugin, which must be granted `forge` — is in flight.',
          )
          return
        }
        const verb = request.method.slice(6) as ForgeVerb
        if (suggestion && !scope.sessionId && verb !== 'repository') {
          refuse('A draft suggestion can only look up its repository.')
          return
        }
        const key = teamScopeKey(scope.runtime!, scope.sessionId!, scope.plugin!)
        const live = this.#forgeLifetimes.get(key)
        // A legacy call has no token. The arming count includes suggestions,
        // even though only their own token can select their lifetime.
        const lease = suggestion ?? (this.#teamScopes.get(key) === 1 && live?.size === 1 ? live.values().next().value : undefined)
        if (!lease) { refuse('This forge call has no unambiguous live invocation.'); return }
        if (['push', 'create', 'update', 'merge', 'review', 'comment', 'record', 'attribute', 'repository', 'associatedPullRequest', 'reviewThreads', 'settleThread'].includes(verb)) {
          if (!FORGE_READS.includes(verb) && !(typeof grant === 'object' && grant.write === true)) {
            refuse('Permission denied: forge.write'); return
          }
          validateForgeArgs(verb, params['args'])
          // The parent stamps the actor, turn and lifetime; none is a child's claim.
          if (!FORGE_READS.includes(verb) && lease.scope.actor === 'context') {
            refuse('Context resolution cannot write to the forge.'); return
          }
          const trusted = { ...lease.scope, plugin: scope.plugin, signal: lease.controller.signal }
          const release = lease.hold()
          try {
            await lease.resume(async () => {
              const args = params['args']
              let result: unknown
              switch (verb) {
                case 'repository': result = await plane.repository(trusted); break
                case 'associatedPullRequest': result = await plane.associatedPullRequest(trusted); break
                case 'push': result = await plane.push(args as ForgePush, trusted); break
                case 'create': result = await plane.pullRequest.create(args as ForgeCreate, trusted); break
                case 'update': result = await plane.pullRequest.update(args as ForgeUpdate, trusted); break
                case 'merge': result = await plane.pullRequest.merge(args as ForgeMerge, trusted); break
                case 'review': result = await plane.review(args as ForgeReview, trusted); break
                case 'comment': result = await plane.comment(args as ForgeComment, trusted); break
                case 'record': result = await plane.record(args as ForgeRecordQuery, trusted); break
                case 'attribute': result = await plane.attribute(args as ForgeAttribute, trusted); break
                case 'reviewThreads': result = await plane.reviewThreads(args as ForgeThreadsQuery, trusted); break
                case 'settleThread': result = await plane.settleThread(args as ForgeThreadSettle, trusted); break
              }
              reply({ response: request.request, result })
            })
          } finally { release() }
          return
        }
        // The rest answer for the invocation the parent dispatched, too: its
        // actor and turn come from the host's lease, never from the frame.
        const leased: ForgeScope = { ...lease.scope, plugin: scope.plugin }
        switch (request.method) {
          case 'forge/identity': {
            reply({ response: request.request, result: await plane.identity(leased) })
            return
          }
          case 'forge/seat': {
            reply({ response: request.request, result: await plane.seat(leased) })
            return
          }
          case 'forge/publicationAllowed': {
            // Answered for the invocation the parent armed, never for a scope the child names.
            reply({ response: request.request, result: await plane.publicationAllowed(leased) })
            return
          }
          case 'forge/publish': {
            // The reference crosses from the child into every window's
            // transcript; a shape the renderer does not expect stops here.
            const reference = params['reference']
            if (!isForgeReference(reference)) {
              refuse(
                'Refused: the publication is not a forge reference — kind, repo, number, url and via are required, in their types.',
              )
              return
            }
            if (lease.scope.actor === 'context') { refuse('Context resolution cannot publish to the transcript.'); return }
            await plane.publish(reference, leased)
            reply({ response: request.request, result: null })
            return
          }
          default:
            refuse(`Unknown request ${String(request.method)}.`)
            return
        }
      }

      if (request.method === 'consent/request' || request.method === 'consent/use') {
        reply({ response: request.request, result: await this.#serveConsent(request.method, request.params) })
        return
      }

      if (request.method === 'config/get') {
        reply({ response: request.request, result: await this.#serveConfig(request.params) })
        return
      }

      if (request.method === 'runRecord/read') {
        reply({ response: request.request, result: await this.#serveRunRecord(request.params) })
        return
      }

      if (request.method === 'agents/ask') {
        const plane = this.#options.agentsEngine
        if (!plane) {
          refuse('The host has no agents plane.')
          return
        }
        const params = request.params as Record<string, unknown>
        const claimed = (params['scope'] ?? {}) as AgentsScope
        // The team plane's rule: a claim the parent is not standing behind —
        // no live invocation dispatched to this plugin, granted
        // `agents.invoke`, for that conversation — is refused, not believed.
        if (!this.#armedFor(claimed, 'agents')) {
          refuse(
            'Refused: this ask does not ride a live invocation the host dispatched to this plugin for that conversation. `ctx.agents` works only while a tool call for that conversation — dispatched to this plugin, which must be granted `agents.invoke` — is in flight.',
          )
          return
        }
        const scope: AgentsScope = {
          ...claimed,
          ...(claimed.invocation
            ? { signal: this.#browserInvocations.signal(claimed.invocation, claimed.plugin) }
            : {}),
        }
        reply({
          response: request.request,
          result: await plane.ask(
            {
              agent: String(params['agent'] ?? ''),
              question: String(params['question'] ?? ''),
              context: typeof params['context'] === 'string' ? params['context'] : null,
            },
            scope,
          ),
        })
        return
      }

      if (request.method.startsWith('team/')) {
        const plane = this.#options.teamEngine
        if (!plane) {
          refuse('The host has no team plane.')
          return
        }
        const params = request.params as Record<string, unknown>
        const claimed = (params['scope'] ?? {}) as TeamScope
        // The scope is the child's claim; the armed set is the parent's
        // knowledge. See `#teamScopes` — a claim the parent is not currently
        // standing behind is refused, not believed.
        //
        // The claim now includes *which plugin* is calling, and the parent
        // arms one key per plugin it actually dispatched to. Before this, the
        // key was the conversation alone: any enabled plugin holding the
        // `team` grant armed it for everything in the process, so a sibling
        // plugin with no grant at all could write a raw `team/*` request to
        // the shared stdout and be attributed to that conversation. The child
        // remains one trust domain — a plugin that lies about its identity is
        // still only reaching a window where the plugin it names is itself
        // mid-invocation — but the ambient, always-on grant is gone.
        if (!this.#armedFor(claimed, 'team')) {
          refuse(
            'Refused: this team call does not ride a live invocation the host dispatched to this plugin for that conversation, so it cannot be attributed. Team verbs work only while a tool call, context resolution, or command for that conversation — dispatched to this plugin, which must be granted `team` — is in flight.',
          )
          return
        }
        const scope: TeamScope = {
          ...claimed,
          ...(claimed.invocation
            ? { signal: this.#browserInvocations.signal(claimed.invocation, claimed.plugin) }
            : {}),
        }
        switch (request.method) {
          case 'team/board': {
            reply({ response: request.request, result: await plane.board(scope) })
            return
          }
          case 'team/addIntent': {
            const { title, detail, files, dependsOn } = params as unknown as {
              title: string
              detail?: string
              files?: readonly string[]
              dependsOn?: readonly number[]
            }
            reply({
              response: request.request,
              result: await plane.addIntent(
                {
                  title,
                  ...(detail !== undefined ? { detail } : {}),
                  ...(files !== undefined ? { files } : {}),
                  ...(dependsOn !== undefined ? { dependsOn } : {}),
                },
                scope,
              ),
            })
            return
          }
          case 'team/claim': {
            reply({
              response: request.request,
              result: await plane.claim(
                Number(params['intent']),
                scope,
                Array.isArray(params['files']) ? (params['files'] as readonly string[]) : undefined,
              ),
            })
            return
          }
          case 'team/claimNext': {
            reply({
              response: request.request,
              result: await plane.claimNext(
                scope,
                Array.isArray(params['files']) ? (params['files'] as readonly string[]) : undefined,
              ),
            })
            return
          }
          case 'team/awaitWork': {
            const { cycle, blockMs } = params as { cycle?: number; blockMs?: number }
            reply({
              response: request.request,
              result: await plane.awaitWork(scope, {
                ...(cycle !== undefined ? { cycle: Number(cycle) } : {}),
                ...(blockMs !== undefined ? { blockMs: Number(blockMs) } : {}),
              }),
            })
            return
          }
          case 'team/awaitMember': {
            const { member, cycle, blockMs } = params as { member: string; cycle?: number; blockMs?: number }
            reply({
              response: request.request,
              result: await plane.awaitMember(scope, {
                member: String(member ?? ''),
                ...(cycle !== undefined ? { cycle: Number(cycle) } : {}),
                ...(blockMs !== undefined ? { blockMs: Number(blockMs) } : {}),
              }),
            })
            return
          }
          case 'team/conflicts': {
            const paths = (params['paths'] ?? []) as readonly string[]
            reply({ response: request.request, result: await plane.conflicts(paths, scope) })
            return
          }
          case 'team/commitWork': {
            reply({
              response: request.request,
              result: await plane.commitWork(Number(params['intent']), String(params['message'] ?? ''), scope),
            })
            return
          }
          case 'team/runCheck': {
            const { name, commit } = params as { name?: unknown; commit?: unknown }
            reply({
              response: request.request,
              result: await plane.runCheck(Number(params['intent']), {
                ...(typeof name === 'string' ? { name } : {}),
                ...(typeof commit === 'string' ? { commit } : {}),
              }, scope),
            })
            return
          }
          case 'team/complete': {
            const { note, handoff, outcome, split } = params as {
              note?: string
              handoff?: string
              outcome?: string
              split?: readonly (readonly string[])[]
            }
            reply({
              response: request.request,
              result: await plane.complete(
                Number(params['intent']),
                {
                  ...(note !== undefined ? { note } : {}),
                  ...(handoff !== undefined ? { handoff } : {}),
                  ...(outcome !== undefined ? { outcome } : {}),
                  ...(split !== undefined ? { split } : {}),
                },
                scope,
              ),
            })
            return
          }
          case 'team/release': {
            const { reason, blocked, forPerson } = params as { reason?: string; blocked?: boolean; forPerson?: boolean }
            reply({
              response: request.request,
              result: await plane.release(
                Number(params['intent']),
                {
                  ...(reason !== undefined ? { reason } : {}),
                  ...(blocked !== undefined ? { blocked } : {}),
                  ...(forPerson !== undefined ? { forPerson } : {}),
                },
                scope,
              ),
            })
            return
          }
          case 'team/handoff': {
            reply({
              response: request.request,
              result: await plane.handoff(Number(params['intent']), scope),
            })
            return
          }
          case 'team/status': {
            reply({ response: request.request, result: await plane.status(scope) })
            return
          }
          case 'team/send': {
            const { to, text, wake } = params as { to: string; text: string; wake?: boolean }
            reply({
              response: request.request,
              result: await plane.send({ to, text, ...(wake !== undefined ? { wake } : {}) }, scope),
            })
            return
          }
          case 'team/notify': {
            const { where, title, body, task } = params as { where: string; title: string; body?: string; task?: string }
            reply({
              response: request.request,
              result: await plane.notify(
                {
                  where: where === 'composer' ? 'composer' : 'inbox',
                  title: String(title ?? ''),
                  ...(typeof body === 'string' ? { body } : {}),
                  ...(typeof task === 'string' ? { task } : {}),
                },
                scope,
              ),
            })
            return
          }
          case 'team/reviewCandidates': {
            reply({ response: request.request, result: await plane.reviewCandidates(Number(params['intent']), scope) })
            return
          }
          case 'team/recordReview': {
            const { intent, candidate, verdict, against } = params as {
              intent: number
              candidate: string
              verdict: string
              against?: readonly string[]
            }
            reply({
              response: request.request,
              result: await plane.recordReview(
                { intent: Number(intent), candidate: String(candidate), verdict: String(verdict), ...(against !== undefined ? { against } : {}) },
                scope,
              ),
            })
            return
          }
          /*
           * The findings ledger: the input is handed on exactly as the child
           * sent it, never spread into the scope, so a key it may not carry —
           * a Seat, a revision, an authority — reaches the host's validator
           * and is refused there, whole, before anything is written.
           */
          case 'team/raiseFinding': {
            reply({ response: request.request, result: await plane.raiseFinding(params['input'] as never, scope) })
            return
          }
          case 'team/repairFinding': {
            reply({ response: request.request, result: await plane.repairFinding(params['input'] as never, scope) })
            return
          }
          case 'team/decideFinding': {
            reply({ response: request.request, result: await plane.decideFinding(params['input'] as never, scope) })
            return
          }
          case 'team/listFindings': {
            reply({ response: request.request, result: await plane.listFindings(params['input'] as never, scope) })
            return
          }
          default:
            refuse(`Unknown request ${String(request.method)}.`)
            return
        }
      }

      const invocation = (request.params as { invocation?: unknown })?.invocation
      const identity = this.#browserInvocations.resolve(invocation)
      const owner = this.#browserInvocations.owner(invocation)
      const lease = this.#browserLease(identity)
      if (
        !this.#plugins.some(
          (plugin) =>
            String(plugin.instanceId) === owner &&
            plugin.enabled &&
            plugin.permissions.browser,
        )
      ) {
        throw new Error('This plugin no longer has a browser grant.')
      }
      // The person's say over a site, and the browser handed to them: asked
      // here, for the conversation this call's own lease names, with the
      // call's deadline held while the person decides.
      if (request.method === 'browser/access' || request.method === 'browser/takeover') {
        const gate = browserAccess()
        const release = this.#browserHolds.get(identity.invocation)?.()
        try {
          if (request.method === 'browser/access') {
            const { kind, url, method } = request.params as { kind?: unknown; url?: unknown; method?: unknown }
            // A download is asked about by the desk, when one starts: a process that asks has none.
            if (!['site', 'upload', 'devtools', 'browser'].includes(String(kind)) || typeof url !== 'string' || url.length > 16_384 ||
              (method !== undefined && (typeof method !== 'string' || method.length > 200))) {
              refuse('An access request names its kind and the address it acts on.')
              return
            }
            await this.#admitBrowser(lease, [{ kind: kind as 'site', url, ...(kind === 'browser' && method ? { method } : {}) }])
            reply({ response: request.request, result: null })
            return
          }
          const reason = (request.params as { reason?: unknown }).reason
          if (typeof reason !== 'string' || reason.length > 1_000) {
            refuse('A hand-off says why, in a sentence.')
            return
          }
          if (!gate) {
            refuse('This desk cannot hand the browser to the person.')
            return
          }
          reply({ response: request.request, result: await resumePluginCall(lease.behind, () => gate.handoff(reason, identity, lease.signal)) })
          return
        } finally {
          release?.()
        }
      }
      // A confined process can start no browser of its own, so every
      // placement it is set to is served here, by the same settings.
      const engine = this.#confined ? placedBrowserEngine(this.#options.browserEngine ?? null) : this.#options.browserEngine
      if (!engine) {
        refuse('The host has no browser of its own.')
        return
      }
      switch (request.method) {
        case 'browser/handoff': {
          if (!this.#confined) {
            refuse('Only a confined plugin process hands pages over.')
            return
          }
          const url = (request.params as { url?: unknown }).url
          if (typeof url !== 'string' || url.length > 16_384) {
            refuse('A hand-off needs the address of the page.')
            return
          }
          // Opening a page in the person's own browser is using its site.
          await this.#admitBrowser(lease, [{ kind: 'site', url }])
          await handPageToSystem(url)
          reply({ response: request.request, result: null })
          return
        }
        case 'browser/savePdf': {
          if (!this.#confined) {
            refuse('Only a confined plugin process has its PDFs written by the host.')
            return
          }
          const { data, name } = request.params as { data?: unknown; name?: unknown }
          if (typeof data !== 'string' || typeof name !== 'string') {
            refuse('A saved PDF needs its data and a name.')
            return
          }
          // A folder per PDF, named for this process as the in-process ones
          // are, so a desk that crashes leaves nothing the next one keeps;
          // removed when the plugin's process is disposed. The name is made
          // safe again here: the process's word for it is not.
          const folder = await mkdtemp(join(tmpdir(), `hd-pdf-${process.pid}-`))
          this.#pdfFolders.add(folder)
          const path = join(folder, `${pdfName(name)}.pdf`)
          await writeFile(path, Buffer.from(data, 'base64'))
          reply({ response: request.request, result: path })
          return
        }
        case 'browser/missing': {
          if (!this.#confined) {
            refuse('Only a confined plugin process has its uploads looked for by the host.')
            return
          }
          const paths = (request.params as { paths?: unknown }).paths
          if (!Array.isArray(paths) || paths.length > 256 || !paths.every((path) => typeof path === 'string')) {
            refuse('An upload names its files as a list of paths.')
            return
          }
          reply({ response: request.request, result: (paths as string[]).filter((path) => !existsSync(path)) })
          return
        }
        /*
         * An agent's page operations are held to the person's say here, by
         * what each one can do, whether or not the process asked first:
         * `browser/access` is the process being polite, and this is the
         * boundary. Starting and closing the browser reach no site, but are
         * not the agent's while the person has it.
         */
        case 'browser/ensure':
          await this.#admitBrowser(lease, [{ kind: 'site', url: 'about:blank' }])
          await engine.ensure(identity)
          reply({ response: request.request, result: null })
          return
        case 'browser/send': {
          const { method, params } = request.params as { method?: unknown; params?: unknown }
          if (typeof method !== 'string' || method.length > 200 || (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params)))) {
            refuse('A protocol call names its method, and its params as an object.')
            return
          }
          const sender = await engine.ensure(identity)
          const reaches = browserCdpAccess(method, params as Record<string, unknown> | undefined)
          await this.#admitBrowser(lease, async () => {
            const whole = reaches.kinds.every((kind) => kind === 'browser')
            // The whole browser's address only names it on the person's card.
            const url = reaches.url ??
              (reaches.historyEntry !== undefined ? await browserHistoryAddress(sender, reaches.historyEntry)
                : whole ? await browserWholeAddress(sender, params as Record<string, unknown> | undefined) : await browserPageAddress(sender))
            const own = reaches.kinds.map((kind) => ({ kind, url, ...(kind === 'browser' ? { method } : {}) }))
            // Code, files and document reads reach every frame the page
            // holds, so each site framed in it is asked about as well.
            return reaches.frames ? [...own, ...(await browserFramedRequests(sender, reaches.kinds, url))] : own
          })
          reply({ response: request.request, result: (await sender.send(method, params as Record<string, unknown> | undefined)) ?? null })
          return
        }
        case 'browser/events': {
          // What the page logged and fetched is read from its site.
          const sender = await engine.ensure(identity)
          await this.#admitBrowser(lease, async () => [{ kind: 'site', url: await browserPageAddress(sender) }])
          // An agent's call collects what using the site shows: the page's
          // console and its requests without their headers, never the rest —
          // until the person gives its conversation full access to the
          // browser, which is what reading the raw stream asks for.
          const drained = (await sender.drain?.()) ?? []
          lease.assertLive()
          const whole = !lease.asks || resumePluginCall(lease.behind, () => browserAccess()?.holdsBrowser?.(identity) ?? false)
          // The engine keeps what it collected across a navigation, so a
          // site-level read is cut to the document in front here, at the
          // boundary, rather than trusting the process to drop the rest.
          reply({ response: request.request, result: whole ? drained : currentDocumentEvents(browserSiteEvents(drained)) })
          return
        }
        case 'browser/close':
          await this.#admitBrowser(lease, [{ kind: 'site', url: 'about:blank' }])
          await engine.close(identity)
          reply({ response: request.request, result: null })
          return
        default:
          refuse(`Unknown request ${String(request.method)}.`)
      }
    } catch (error) {
      reply({ response: request.request, error: { message: error instanceof Error ? error.message : String(error) } })
    }
  }

  /**
   * What the browser request now being answered is held to, taken as it
   * arrives. The call it belongs to may end while the browser is made ready,
   * and nothing about that call can be looked up after.
   */
  #browserLease(identity: BrowserIdentity): BrowserLease {
    return {
      identity,
      asks: this.#agentBrowserLeases.has(identity.invocation),
      behind: this.#agentBrowserLeases.get(identity.invocation) ?? null,
      signal: this.#browserInvocations.signal(identity.invocation),
      assertLive: () => { this.#browserInvocations.resolve(identity.invocation) },
    }
  }

  /**
   * The person's say over what an agent's call in this process is about to
   * do in the browser, asked of the host's gate for the conversation the
   * lease names, with the call's deadline held while they decide. A lease no
   * agent holds (a command, a context read) is not asked about. With no gate
   * to ask, a call that belongs to a conversation is refused rather than let
   * through unasked. A call that ended meanwhile is refused too, whoever made
   * it: what follows would be done for nobody.
   */
  async #admitBrowser(
    lease: BrowserLease,
    requests: readonly BrowserAccessRequest[] | (() => Promise<readonly BrowserAccessRequest[]>),
  ): Promise<void> {
    lease.assertLive()
    if (lease.asks) await this.#askBrowser(lease, requests)
    lease.assertLive()
  }

  async #askBrowser(
    { identity, behind, signal, assertLive }: BrowserLease,
    requests: readonly BrowserAccessRequest[] | (() => Promise<readonly BrowserAccessRequest[]>),
  ): Promise<void> {
    const gate = browserAccess()
    if (!gate) {
      if (identity.caller) throw new Error('This desk cannot ask the person about the sites a plugin reaches, so the browser call was not run.')
      return
    }
    // Each is asked for the call while it runs: one that ended while the page
    // was read is refused here, and never asked about as anybody else's.
    const admit = (request: BrowserAccessRequest): Promise<void> => {
      assertLive()
      return resumePluginCall(behind, () => gate.admit(request, identity, signal))
    }
    // Requests read from the page are read again once answered: the page
    // can move to another site while the person is asked (`admitBrowserRequests`).
    const admitted = typeof requests === 'function'
      ? admitBrowserRequests(requests, async (request) => admit(request))
      : (async () => {
        for (const request of requests) await admit(request)
      })()
    // Most calls are answered already and settle at once; only one that is
    // still waiting a moment later is waiting on the person, and only that
    // one holds the call's deadline, so a busy plugin is still timed.
    let release: (() => void) | undefined
    const waiting = setTimeout(() => {
      release = this.#browserHolds.get(identity.invocation)?.()
    }, BROWSER_HOLD_AFTER_MS)
    try {
      await admitted
    } finally {
      clearTimeout(waiting)
      release?.()
    }
  }

  /**
   * A plugin's `ctx.fs`, `ctx.http`, `ctx.shell` or `ctx.android` call, run
   * here: the process runs under the Node permission model and has no disk,
   * network or programs of its own (docs/plugin-isolation.md).
   *
   * The call is checked against the permissions the person agreed to, which
   * the host holds; nothing the process says about itself widens them. The
   * lease names the invocation the call belongs to, and the call runs in the
   * checkout the host admitted for it, also when it comes after the answer.
   * One that names none is background work, and runs in the open workspace —
   * where background work in the host has always run. A name this process was
   * not handed is refused.
   */
  async #serveCapability(raw: unknown): Promise<unknown> {
    const capabilities = this.#capabilities
    if (!capabilities) throw new Error('The installer process runs no plugin.')
    const params = typeof raw === 'object' && raw !== null ? raw as { readonly lease?: unknown; readonly call?: unknown } : {}
    const leased = this.#leased(params.lease)
    const call = readCapabilityRequest(params.call)
    // While the host does the work, the invocation's deadline waits for it,
    // up to the call's own bound: a plugin is not timed out for waiting on
    // the host, and a call that outlives its bound gives the deadline back.
    const hold = leased?.hold()
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      hold?.()
    }
    const bound = setTimeout(release, capabilityWorkMs(call) * (this.#options.requestTimeoutScale ?? 1))
    bound.unref?.()
    try {
      return await resumePluginCall(leased?.behind, () => capabilities.serve(call, leased?.lease, leased?.job ?? leased?.over, this.#programOutput(call)))
    } finally {
      clearTimeout(bound)
      release()
    }
  }

  /**
   * Sends what a program writes to the process that asked for it, for as long
   * as that process runs. One started in its place never hears of it.
   */
  #programOutput(call: CapabilityRequest): ProgramOutput | undefined {
    if (call.kind !== 'programs' || call.output === undefined) return undefined
    const { output } = call
    const child = this.#child
    return async (text, stream) => {
      if (this.#child !== child) throw new Error('The plugin host is not running.')
      await this.#dispatch('program/output', { output, stream, text })
    }
  }

  /**
   * `ctx.config.get`, for the plugin this process runs: its settings for the
   * folder the leased call runs in (`projectRootFor`). The host reads the
   * project's file and holds the plugin to it; a refusal is an error
   * carrying the reason.
   */
  async #serveConfig(raw: unknown): Promise<Readonly<Record<string, unknown>>> {
    this.#capabilities?.assertProposal('config')
    if (!this.#options.plugin || !this.#options.projectConfig) throw new Error('Refused: this process answers no plugin\'s settings.')
    const params = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
    const leased = this.#leased(params['lease'])
    return this.#options.projectConfig(this.projectRootFor(leased?.lease))
  }

  /**
   * `ctx.runRecord` for this process's plugin: only with the `runRecord`
   * proposal and `workspace.read`, both read from what the person agreed to,
   * and only for the project the lease's call runs in, or the open one.
   */
  async #serveRunRecord(raw: unknown): Promise<unknown> {
    const plugin = this.#options.plugin
    if (!plugin || !this.#capabilities) throw new Error('The run record needs a running host.')
    this.#capabilities.assertProposal(RUN_RECORD_PROPOSAL)
    if (!plugin.permissions.workspace.read) throw new PermissionDenied('workspace.read', 'this plugin cannot read the workspace')
    const params = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
    const leased = this.#leased(params['lease'])
    if (leased?.lease?.noPlace !== undefined) throw new NoPlace(leased.lease.noPlace)
    const root = (leased?.lease ? leased.lease.root ?? leased.lease.folder : this.#openRoot) ?? null
    if (!root) throw new Error(RUN_RECORD_NO_PROJECT)
    return readRunRecord(parseRunRecordQuery(params['query'], 'query'), root)
  }

  /**
   * `ctx.consent` for the plugin this process runs. Asked only during one of
   * its tool calls, which the lease names: the host asks in that call's
   * conversation, holds the call's deadline while the person decides, and
   * keeps the token it issues, so `consent/use` is answered here too. A
   * request without a live tool call behind it is a no.
   *
   * `ctx.consent` is a proposed API, so a plugin whose manifest does not name
   * it is refused before anything is asked or spent.
   */
  async #serveConsent(method: 'consent/request' | 'consent/use', raw: unknown): Promise<unknown> {
    const plugin = this.#options.plugin
    this.#capabilities?.assertProposal('consent')
    const params = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
    const leased = this.#leased(params['lease'])
    const owner = plugin ? String(installedInstanceId(plugin.id)) : ''
    const current = (): boolean => this.alive && typeof params['lease'] === 'string' && this.#capabilityLeases.get(params['lease']) === leased
    if (method === 'consent/use') {
      // Good only for what it was asked about, in the call that asked, while that call is live.
      if (!plugin || !leased?.call || leased.call.signal().aborted) return false
      return spendConsentToken(params['token'], cleanConsentSpend(params), { instance: owner, scope: leased.call.scope, call: leased.call, ledger: consentLedger, signal: leased.call.signal(), current })
    }
    if (!plugin || !leased?.call) {
      return { answer: 'no', mode: 'ask', reason: 'Refused: `ctx.consent` asks only during one of this plugin’s own tool calls, for that call’s conversation.' }
    }
    const release = leased.hold()
    const { behind } = leased
    try {
      // This frame carries nothing of the call it belongs to: the plugin the call is made for is said again here.
      return await resumePluginCall(behind, () => answerConsentRequest(
        cleanConsentRequest(params),
        { plugin: plugin.id, pluginName: plugin.identity.name, actions: plugin.actions ?? [] },
        {
          instance: owner, scope: leased.call!.scope, call: leased.call!, ledger: consentLedger, signal: leased.call!.signal(), current,
          ...(leased.call!.waiting ? { waiting: leased.call!.waiting } : {}),
        },
      ))
    } finally {
      release()
    }
  }

  /**
   * `ctx.plugins` for the plugin this process runs. The caller is the plugin
   * on this pipe and the conversation is the leased call's; the request names
   * only the other plugin, its tool and the arguments. Nothing of it is read
   * before the call is counted, and the calling tool's own deadline waits only
   * while the other tool runs, which is held to its own.
   */
  async #servePluginCalls(method: 'plugins/call' | 'plugins/status', raw: unknown): Promise<unknown> {
    const plugin = this.#options.plugin, calls = this.#options.pluginCalls
    if (!plugin || !this.#capabilities || this.#plugins[0]?.enabled === false) throw new Error('This plugin is not running.')
    this.#capabilities.assertProposal(PLUGINS_PROPOSAL)
    const params = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
    if (method === 'plugins/status') {
      const named = String(params['plugin'])
      assertNamesPlugin(plugin.permissions, named)
      return calls?.status(named) ?? { installed: false, on: false }
    }
    if (!calls) return { ok: false, error: NO_PLUGIN_CALLS_REFUSAL }
    const leased = this.#leased(params['lease']), call = leased?.call
    if (!leased || !call) return calls.call(params, null)
    return calls.call(params, {
      call, scope: call.scope, signal: call.signal(), hold: leased.hold,
      ...(call.waiting ? { waiting: call.waiting } : {}),
      ...(call.calledBy ? { calledBy: call.calledBy } : {}),
    })
  }

  /**
   * The checkout an invocation's capability calls run in: the one the host
   * admitted for a tool call, a context read, or the call a hook is about, as
   * the kernel runs those in the host; the folder a command started in, for as
   * long as it runs; and none, with the reason, where the host has none for it.
   */
  #leaseFor(method: string, params: unknown): CapabilityLease {
    if (method === 'command/run') {
      const { folder, scope: { noPlace } } = params as PluginHostMethods['command/run']['params']
      return { enterCheckout: false, ...(noPlace === undefined ? { folder } : { noPlace }) }
    }
    const input = params as { readonly scope?: ScopeQuery; readonly query?: ScopeQuery; readonly invocation?: HookInvocation }
    // A hook works where the call it is about does.
    if (method !== 'tool/invoke' && !method.startsWith('context/') && !method.startsWith('hooks/')) return { enterCheckout: false }
    const scope = input.scope ?? input.query ?? input.invocation?.scope
    const root = scope?.workspaceRoot
    return { ...(root === undefined ? {} : { root }), ...(scope?.noPlace === undefined ? {} : { noPlace: scope.noPlace }), enterCheckout: scope?.enterCheckout === true }
  }

  /**
   * Why this process may not make an `editor/*` request, or null if it may.
   *
   * `ctx.editor` checks the same grants inside the process, but a plugin can
   * write the frame itself and skip `ctx.editor` entirely, so the host checks
   * them again against what it holds: the permissions the person agreed to,
   * never the process's own report. Opening or marking a file shows it, so it
   * takes `workspace.read`; changing one takes `workspace.write`; the plane
   * keeps the path inside the workspace. A write is refused while an agent's
   * tool call or job runs in this process too: the frame cannot say who
   * asked, and a write on an agent's behalf belongs to that agent's own
   * runtime and its own approval, which is the rule `ctx.editor` holds inside
   * the process.
   */
  #editorRefusal(method: string): string | null {
    const permissions = this.#options.plugin?.permissions
    if (!permissions) return 'This process holds no plugin that may use the editor.'
    if (!permissions.editor) return 'Refused: this plugin was not granted `editor`, so it cannot open or annotate files in the editor.'
    if ((method === 'editor/open' || method === 'editor/decorate') && !permissions.workspace.read) {
      return 'Refused: this plugin was not granted `workspace.read`, so it cannot show a file.'
    }
    if (method === 'editor/applyEdits') {
      if (!permissions.workspace.write) return 'Refused: this plugin was not granted `workspace.write`, so it cannot change a file.'
      if (this.#agentCalls > 0) {
        return 'Refused: an agent cannot write files through a plugin. Editing on an agent’s behalf belongs to that agent’s own runtime, where its own approval applies.'
      }
    }
    return null
  }

  /**
   * One request. If it overruns the deadline the child's event loop is wedged
   * — a plugin spinning — and the only recovery is on this side: kill it. The
   * exit handler fails everything else in flight and schedules the restart.
   */
  /**
   * A call from the plugin's own page, for its `ctx.app` handler. Refused
   * here, before the process hears it, when the plugin has no screen grant.
   *
   * `settled` is called once the handler has ended, which for a call
   * answered at its deadline is later than its answer: the page's place for
   * the call is held until then.
   */
  async callApp(method: string, params: AppJson, settled: () => void = () => {}): Promise<unknown> {
    let ended = false
    const track: AppCallTrack = { lingering: false, settled: () => { if (!ended) { ended = true; settled() } } }
    try {
      if (this.#options.plugin?.permissions.app !== true) throw new Error('This plugin was not granted a screen of its own.')
      if (!isAppName(method)) throw new Error('A screen called a method with no usable name.')
      return await this.call('app/call', { method, params }, { appTrack: track })
    } finally {
      if (!track.lingering) track.settled()
    }
  }

  async call<M extends PluginHostMethodName>(
    method: M,
    params: PluginHostMethods[M]['params'],
    options: { readonly appTrack?: AppCallTrack; readonly timeoutMs?: number; readonly registrationId?: ContributionId; readonly checkoutCurrent?: () => Promise<boolean> } = {},
  ): Promise<PluginHostMethods[M]['result']> {
    await this.ensure()
    const track = options.appTrack
    const suggestion = method === 'context/suggest'
      ? params as PluginHostMethods['context/suggest']['params'] : undefined
    const suggestionOwner = () => suggestion && this.#suggestionOwner(this.#namespaced(suggestion.id), suggestion.scope)
    const suggesting = suggestionOwner()
    if (suggestion && !suggesting) return null as PluginHostMethods[M]['result']
    const iosOwners = this.#capabilityOwnersFor(method, params, 'ios')
    const computerOwners=this.#capabilityOwnersFor(method,params,'computer')
    let computerInvocation:ComputerInvocation|undefined
    if(computerOwners.length)try{computerInvocation=currentComputerInvocation()}catch{/* No host invocation means no computer authority. */}
    const computerGranted=computerOwners.length>0 && computerInvocation!==undefined && await this.#computerGranted()
    const computerInvocations:Record<string,string>={}
    const computerController=new AbortController()
    const current = this.#iosState()
    // Withhold simulator authority without preventing the invocation itself.
    const iosGranted = iosOwners.length > 0 && await this.#iosGranted() && current()
    if (suggestion && !suggestionOwner()) return null as PluginHostMethods[M]['result']
    const computerCancel=()=>computerController.abort()
    computerInvocation?.signal?.addEventListener('abort',computerCancel,{once:true})
    if(computerInvocation?.signal?.aborted)computerController.abort()
    let browserInvocation: string | undefined
    const iosInvocations: Record<string, IosInvocationAuthority> = {}
    const iosController = new AbortController()
    let capabilityLease: string | undefined
    // The plugin a tool runs for, which the tool may ask for.
    const calledBy = method === 'tool/invoke' ? callingPlugin() : undefined
    // One plugin's call to another, and everything the desk runs in it: the tool, and any plugin's hook around it. What
    // the process asks for arrives with nothing of that call on it, so it is kept here: every question names both plugins
    // by it, and what the host does for this ends when that call does.
    const behind = pluginCallNow()
    const over = behind ? new AbortController() : undefined
    if (method === 'tool/invoke') {
      const input = params as PluginHostMethods['tool/invoke']['params']
      const namespaced = this.#namespaced(input.id)
      const owner = this.#plugins.find((plugin) =>
        plugin.contributions.some((entry) => entry.id === namespaced),
      )
      if (
        input.browser &&
        owner?.enabled &&
        owner.contributions.some(
          (entry) => entry.id === namespaced && scopeApplies(entry.scope, input.scope),
        )
      ) {
        // The conversation is the host's word, from the call's own scope: a
        // site the plugin's page reaches is asked about on its behalf.
        const caller = input.scope.runtime !== undefined && input.scope.sessionId !== undefined
          ? { runtime: String(input.scope.runtime), sessionId: String(input.scope.sessionId) }
          : undefined
        const identity = this.#browserInvocations.begin(input.browser.profile, String(owner.instanceId), caller)
        browserInvocation = identity.invocation
        this.#agentBrowserLeases.set(identity.invocation, behind)
        // The child is not told the caller: it asks the parent, which knows.
        params = { ...params, browser: { invocation: identity.invocation, profile: identity.profile } } as PluginHostMethods[M]['params']
      } else if (input.browser) {
        const { browser: _browser, ...plain } = params as PluginHostMethods['tool/invoke']['params']
        params = plain as PluginHostMethods[M]['params']
      }
    } else if (method === 'command/run' || method === 'context/resolve' || method === 'context/resolveOne' || method === 'context/suggest') {
      // A command or a context read places pages too. The process holds one
      // plugin, so the identity is that plugin's, for this call only.
      const input = params as { readonly browser?: { readonly profile: string } }
      const owner = this.#plugins.length === 1 ? this.#plugins[0] : undefined
      if (input.browser && owner?.enabled) {
        const identity = this.#browserInvocations.begin(input.browser.profile, String(owner.instanceId))
        browserInvocation = identity.invocation
        params = { ...params, browser: identity } as PluginHostMethods[M]['params']
      } else if (input.browser) {
        const { browser: _browser, ...plain } = params as { browser?: unknown }
        params = plain as PluginHostMethods[M]['params']
      }
    }
    if (['tool/invoke','command/run','context/resolve','context/resolveOne','context/suggest','hooks/run','hooks/runOne'].includes(method)) {
      for (const owner of iosOwners) {
        if (!iosGranted) {
          iosInvocations[this.#reportedInstanceId ?? String(owner.instanceId)] = { refused: IOS_NOT_GRANTED }
          continue
        }
        const token = randomUUID()
        iosInvocations[this.#reportedInstanceId ?? String(owner.instanceId)] = token
        const input = params as { scope?: ScopeQuery; query?: ScopeQuery; invocation?: HookInvocation }
        const scope = input.scope ?? input.query ?? input.invocation?.scope ?? {}
        this.#iosInvocations.set(token, { scope, owner: String(owner.instanceId), behind, signal: iosController.signal,
          hold: () => lifetime.hold(), abort: () => iosController.abort() })
      }
      if(computerGranted && computerInvocation)for(const owner of computerOwners){
        const token=randomUUID()
        computerInvocations[this.#reportedInstanceId??String(owner.instanceId)]=token
        this.#computerInvocations.set(token,{owner:String(owner.instanceId),behind,invocation:computerInvocation,signal:computerController.signal,hold:()=>lifetime.hold(),abort:()=>computerController.abort()})
      }
      const { iosInvocations: _untrusted, computerInvocations: _forgedComputer, capabilityLease: _forged, ...plain } = params as { iosInvocations?: unknown; computerInvocations?:unknown; capabilityLease?: unknown }
      params = { ...plain, iosInvocations, computerInvocations } as PluginHostMethods[M]['params']
      if (this.#capabilities) {
        // The agent's call itself, from the host: a question the plugin asks is withdrawn when it is gone, and its
        // caller told while it waits on the person.
        const callSignal = toolCallSignal(), callWaiting = toolCallWaiting()
        const input = params as { readonly scope?: ScopeQuery; readonly query?: ScopeQuery; readonly invocation?: HookInvocation }
        const callScope = input.scope, lease = this.#leaseFor(method, params), of = callScope ?? input.query ?? input.invocation?.scope ?? {}
        capabilityLease = this.#leaseName(behind ? PLUGIN_CALL_LEASE : '', lease, of)
        const by: PluginJobStarter | undefined = method === 'tool/invoke' ? 'agent' : method === 'command/run' ? 'person' : undefined
        this.#capabilityLeases.set(capabilityLease, {
          lease, of, hold: () => lifetime.hold(), ...(behind && over ? { behind, over: over.signal } : {}),
          ...(by && callScope ? { started: { scope: callScope, by } } : {}),
          ...(method === 'tool/invoke'
            ? { call: {
                scope: (params as PluginHostMethods['tool/invoke']['params']).scope,
                signal: () => callSignal ? AbortSignal.any([lifetime.controller.signal, callSignal]) : lifetime.controller.signal,
                ...(callWaiting ? { waiting: callWaiting } : {}),
                ...(calledBy ? { calledBy } : {}),
              } }
            : {}),
        })
        params = { ...params, capabilityLease } as PluginHostMethods[M]['params']
      }
    }
    let appCall: string | undefined
    if (method === 'app/call') {
      // A page's call is the plugin's own background work, whenever its page
      // makes it: its capability calls are served exactly as background work
      // is (the open workspace, no conversation, no device). Its lease only
      // lets the call's deadline wait while the host does work the plugin
      // asked for, as a tool call's does. Its name is the host's, so a call
      // past its deadline can be aborted in the process without stopping it.
      const { capabilityLease: _forged, call: _forgedCall, ...plain } = params as { capabilityLease?: unknown; call?: unknown }
      appCall = randomUUID()
      params = { ...plain, call: appCall } as PluginHostMethods[M]['params']
      if (this.#capabilities) {
        capabilityLease = this.#leaseName('', undefined, {})
        this.#capabilityLeases.set(capabilityLease, { lease: undefined, hold: () => lifetime.hold() })
        params = { ...params, capabilityLease } as PluginHostMethods[M]['params']
      }
    }
    if (method === 'workspace/set') {
      const state = params as PluginHostMethods['workspace/set']['params']
      this.#openRoot = state.root
      this.#openFolder = state.real ?? state.root
      this.#capabilities?.setWorkspace({ root: state.root, branch: state.branch, ...(state.real === undefined ? {} : { real: state.real }), ...(state.admitted ? { admitted: state.admitted } : {}) })
    }
    const armKeys = this.#armedScopesFor(method, params, suggesting)
    const controller = new AbortController()
    const inputScope = (params as { scope?: ScopeQuery; query?: ScopeQuery }).scope ?? (params as { query?: ScopeQuery }).query ?? {}
    const lifetime: ForgeLease = { controller, resume: AsyncLocalStorage.snapshot(), hold: () => () => {},
      scope: { ...inputScope, ...(suggesting ? { plugin: String(suggesting.instanceId) } : {}),
        actor: method === 'command/run' ? 'human' : method.startsWith('context/') ? 'context' : 'agent' } }
    const forgeLease = suggesting ? randomUUID() : undefined
    if (forgeLease) {
      this.#suggestionForgeLeases.set(forgeLease, lifetime)
      params = { ...params, forgeLease } as PluginHostMethods[M]['params']
    }
    if (browserInvocation) this.#browserHolds.set(browserInvocation, () => lifetime.hold())
    for (const key of suggesting ? [] : armKeys) {
      const lifetimes = this.#forgeLifetimes.get(key) ?? new Set<ForgeLease>()
      lifetimes.add(lifetime); this.#forgeLifetimes.set(key, lifetimes)
    }
    for (const key of armKeys) this.#teamScopes.set(key, (this.#teamScopes.get(key) ?? 0) + 1)
    let armed = true
    const disarm = (): void => {
      if (!armed) return
      armed = false
      for (const key of armKeys) {
        const lifetimes = this.#forgeLifetimes.get(key)
        lifetimes?.delete(lifetime)
        if (!lifetimes?.size) this.#forgeLifetimes.delete(key)
        const count = (this.#teamScopes.get(key) ?? 1) - 1
        if (count <= 0) this.#teamScopes.delete(key)
        else this.#teamScopes.set(key, count)
      }
    }
    // Everything the host does for this call: the devices, the browser, the team and publishing.
    const endAuthority = (): void => {
      over?.abort()
      computerController.abort()
      iosController.abort()
      if (browserInvocation) this.#browserInvocations.end(browserInvocation)
      controller.abort()
      disarm()
    }
    /** The same, and the names the process asks by, which stand for this call while it runs. */
    const endCall = (): void => {
      endAuthority()
      if (capabilityLease) this.#capabilityLeases.delete(capabilityLease)
      for (const token of Object.values(computerInvocations)) this.#computerInvocations.delete(token)
      for (const value of Object.values(iosInvocations)) if (typeof value === 'string') this.#iosInvocations.delete(value)
      if (browserInvocation) {
        this.#browserHolds.delete(browserInvocation)
        this.#agentBrowserLeases.delete(browserInvocation)
      }
      if (forgeLease) this.#suggestionForgeLeases.delete(forgeLease)
    }
    lifetime.ended = endCall
    // The process is not told: a tool cannot be stopped from here without its process. What it may still do is.
    const callerLife = behind?.over
    callerLife?.addEventListener('abort', endAuthority, { once: true })
    if (callerLife?.aborted) endAuthority()
    const agent = method === 'tool/invoke'
    if (agent) this.#agentCalls += 1
    try {
      if (options.checkoutCurrent && !await options.checkoutCurrent()) throw new Error(TOOL_CHECKOUT_CHANGED)
      if (options.registrationId && (toolCallSignal()?.aborted || !this.alive || this.#restartMessage
        || !this.owns(options.registrationId) || !this.#contributions.some(entry => entry.id === options.registrationId))) {
        throw new Error('That plugin registration is no longer available.')
      }
      return await this.#dispatch(method, params, lifetime, appCall ? { track: track ?? { lingering: false, settled: () => {} }, cancel: () => this.#cancelAppCall(appCall) } : undefined, options.timeoutMs)
    } finally {
      if (agent) this.#agentCalls -= 1
      computerInvocation?.signal?.removeEventListener('abort',computerCancel)
      callerLife?.removeEventListener('abort', endAuthority)
      endCall()
    }
  }

  #iosState(): () => boolean {
    const child = this.#child, snapshot = this.#plugins
    return () => this.#child === child && this.#plugins === snapshot
  }
  /**
   * Simulator authority for this process. It holds exactly one plugin, so the
   * grant is that plugin's own: the permissions the host read from the
   * manifest the person consented to, never what the process reports.
   */
  async #iosGranted(): Promise<boolean> {
    const consented = this.#options.stillConsented
    // No way to ask is no grant: a process built without the check never
    // reaches the simulator, rather than reaching it unchecked.
    if (this.#child === null || this.#options.plugin?.permissions?.ios !== true || !consented) return false
    try { return await consented() } catch { return false }
  }
  async #computerGranted():Promise<boolean>{
    if(this.#child===null || this.#options.plugin?.permissions?.computer!==true || !this.#options.stillConsented)return false
    try{return await this.#options.stillConsented()}catch{return false}
  }
  #capabilityOwnersFor(method: PluginHostMethodName, value: unknown, permission:'ios'|'computer'): readonly PluginInstance[] {
    const params = value as Record<string, unknown>
    const hook = params['invocation'] as HookInvocation | undefined
    const scope = (method === 'context/resolve' ? params['query'] : method === 'hooks/run' || method === 'hooks/runOne' ? hook?.scope : params['scope']) as ScopeQuery ?? {}
    return this.#plugins.filter(plugin => plugin.enabled && plugin.permissions[permission] && plugin.contributions.some(entry => {
      if (!scopeApplies(entry.scope, scope)) return false
      if (method === 'tool/invoke' || method === 'context/resolveOne' || method === 'context/suggest' || method === 'hooks/runOne') return entry.id === this.#namespaced(params['id'] as string)
      if (method === 'command/run') return entry.kind === 'command' && entry.name === params['name']
      if (method === 'context/resolve') return entry.kind === 'context' && !entry.chip
      return method === 'hooks/run' && entry.kind === 'hook' && entry.event === hook?.event && (!entry.match || typeof hook.toolName === 'string' && entry.match.includes(hook.toolName))
    }))
  }

  canSuggest(id: ContributionId, scope: ScopeQuery): boolean {
    return this.#suggestionOwner(id, scope) !== undefined
  }

  #suggestionOwner(id: string, scope: ScopeQuery): PluginInstance | undefined {
    return this.#plugins.find(plugin => plugin.enabled && plugin.contributions.some(entry =>
      entry.id === id && entry.kind === 'context' && entry.chip?.suggests === true && scopeApplies(entry.scope, scope)))
  }

  /**
   * The scopes this request arms for `team/*` calls — one per plugin the host
   * is actually dispatching to, and empty when the request carries no
   * conversation.
   *
   * A plugin is armed only if it both holds the `team` grant and is genuinely
   * being invoked: the contribution's owner for a tool call or a single
   * context resolution, the command's owner for `command/run`, and every
   * context provider for `context/resolve`, which really does run them all.
   * The previous version armed the conversation alone whenever *any* enabled
   * plugin held the grant, which handed the whole shared process a live
   * attribution for as long as that plugin existed.
   */
  #armedScopesFor(method: PluginHostMethodName, params: unknown, suggesting?: PluginInstance): readonly string[] {
    const record = params as Record<string, unknown>
    const scoped = (value: unknown): { runtime: string; sessionId: string } | null => {
      const query = value as ScopeQuery | undefined
      return query && typeof query.runtime === 'string' && typeof query.sessionId === 'string'
        ? { runtime: query.runtime, sessionId: String(query.sessionId) }
        : null
    }

    let scope: { runtime: string; sessionId: string } | null = null
    let owners: readonly string[] = []
    if (method === 'context/suggest') {
      scope = scoped(record['scope'])
      owners = suggesting ? [String(suggesting.instanceId)] : []
    } else if (method === 'tool/invoke' || method === 'context/resolveOne') {
      scope = scoped(record['scope'])
      const id = typeof record['id'] === 'string' ? record['id'] : null
      owners = this.#ownersOfContribution(id)
    } else if (method === 'context/resolve') {
      scope = scoped(record['query'])
      // Every context provider is asked, so every one of them is invoked.
      owners = this.#ownersWhere((entry) => entry.kind === 'context')
    } else if (method === 'command/run') {
      scope = scoped(record['scope'])
      const name = typeof record['name'] === 'string' ? record['name'] : null
      owners = this.#ownersWhere(
        (entry) => entry.kind === 'command' && entry.name === name,
      )
    } else {
      return []
    }
    if (!scope) return []
    return owners.map((plugin) => teamScopeKey(scope.runtime, scope.sessionId, plugin))
  }

  /** The team-granted plugin owning a contribution, by its stripped child id. */
  #ownersOfContribution(strippedId: string | null): readonly string[] {
    if (strippedId === null) return []
    const namespaced = this.#namespaced(strippedId)
    return this.#teamPlugins()
      .filter((plugin) => plugin.contributions.some((entry) => entry.id === namespaced))
      .map((plugin) => String(plugin.instanceId))
  }

  /** Team-granted plugins owning a contribution the predicate accepts. */
  #ownersWhere(predicate: (entry: { kind: string; name?: string }) => boolean): readonly string[] {
    return this.#teamPlugins()
      .filter((plugin) =>
        plugin.contributions.some((entry) => predicate(entry as { kind: string; name?: string })),
      )
      .map((plugin) => String(plugin.instanceId))
  }

  /**
   * Whether a child's claim to be a plugin mid-invocation for a conversation
   * is one the parent stands behind, *and* that plugin holds the grant for
   * the plane it is reaching. The arming says the plugin is running; the
   * grant says which plane it may touch. Both are checked, because the
   * arming is shared between the two planes — one live invocation arms a
   * plugin for whichever it is granted — and a forge-only plugin that could
   * write a `team/*` frame while armed would reach the board without the
   * grant the manifest never asked for.
   */
  #armedFor(scope: { readonly runtime?: unknown; readonly sessionId?: unknown; readonly plugin?: unknown; readonly invocation?: unknown }, plane: 'team' | 'forge' | 'agents'): boolean {
    if (typeof scope.runtime !== 'string' || typeof scope.sessionId !== 'string' || typeof scope.plugin !== 'string') {
      return false
    }
    if ((this.#teamScopes.get(teamScopeKey(scope.runtime, scope.sessionId, scope.plugin)) ?? 0) <= 0) return false
    const plugin = this.#plugins.find((entry) => String(entry.instanceId) === scope.plugin)
    if (plugin === undefined || !plugin.enabled) return false
    if (plane === 'agents' ? plugin.permissions.agents?.invoke !== true : (plane === 'team' ? plugin.permissions.team !== true : !(plugin.permissions.forge === true || typeof plugin.permissions.forge === 'object' && (plugin.permissions.forge.publish || plugin.permissions.forge.write)))) return false
    if (scope.invocation !== undefined) {
      try {
        this.#browserInvocations.resolve(scope.invocation, scope.plugin)
      } catch {
        return false
      }
    }
    return true
  }

  /** The plugins whose scoped engine calls — team, forge or agents — a live invocation arms. */
  #teamPlugins(): readonly PluginInstance[] {
    return this.#plugins.filter(
      (plugin) => plugin.enabled && (plugin.permissions.team || plugin.permissions.forge || plugin.permissions.agents?.invoke === true),
    )
  }

  /**
   * A page call past its deadline: its handler is told to stop, and the
   * process runs on. Its answer is not waited for: whether the handler
   * stops is what the call's grace decides (`#dispatch`).
   */
  #cancelAppCall(call: string): void {
    const child = this.#child
    if (!child?.stdin?.writable) return
    child.stdin.write(`${JSON.stringify({ id: ++this.#nextId, method: 'app/cancel', params: { call } })}\n`)
  }

  /** A page call told to stop ran on past its grace: the process is restarted, which is not a crash. */
  #restartForAppCall(child: ChildProcess): void {
    if (this.#child !== child || this.#restartedForAppCall === child) return
    this.#restartedForAppCall = child
    this.#logger.warn?.('a page call would not stop; restarting its plugin host')
    child.kill('SIGKILL')
  }

  async #dispatch<M extends PluginHostMethodName>(
    method: M,
    params: PluginHostMethods[M]['params'],
    lease?: ForgeLease,
    app?: { readonly track: AppCallTrack; readonly cancel: () => void },
    timeoutMs = this.#options.invokeTimeoutMs ?? DEFAULT_INVOKE_TIMEOUT_MS,
  ): Promise<PluginHostMethods[M]['result']> {
    // call() has ensured the child and checked authority; do not yield between
    // minting an invocation's capabilities and sending them to that same child.
    const child = this.#child
    if (!child?.stdin?.writable || (method !== 'host/hello' && this.#negotiated !== child)) throw new Error('The plugin host is not running.')
    const id = ++this.#nextId
    const hookParams = method === 'hooks/runOne' ? params as PluginHostMethods['hooks/runOne']['params'] : undefined
    let hookTimeoutMs: number | undefined
    if (hookParams) {
      const hookId = this.#namespaced(hookParams.id)
      const hook = this.#contributions.find((entry) => entry.id === hookId)
      const declared = hook?.kind === 'hook' && Number.isFinite(hook.timeoutMs) ? hook.timeoutMs : MAX_HOOK_TIMEOUT_MS
      hookTimeoutMs = Math.min(declared, MAX_HOOK_TIMEOUT_MS) + HOOK_REPLY_GRACE_MS
    }
    return new Promise((resolve, reject) => {
      const pending: Pending = { resolve: resolve as (value: unknown) => void, reject, timer: null, ended: () => lease?.ended?.() }
      const arm = () => {
        pending.timer = setTimeout(() => {
          this.#pending.delete(id)
          if (hookParams) {
            const { event } = hookParams.invocation
            const verdict: PluginHostMethods['hooks/runOne']['result'] = event === 'preToolUse'
              ? { decision: 'deny', reason: hookFailureReason(this.#options.plugin?.id ?? 'unknown', event) }
              : { decision: 'allow' }
            pending.resolve(verdict)
            return
          }
          if (app) {
            // A page's call may run long without the process being wedged:
            // the page is answered, the handler is told to stop, and the
            // process runs on. The call stays counted until the handler
            // ends; one that has not ended within its grace costs the
            // process a restart, which is not counted as a crash.
            reject(new Error(`Its plugin did not answer within ${Math.round(timeoutMs / 1000) || 1}s, so the call was stopped. Its plugin is still running.`))
            app.track.lingering = true
            const settle = () => app.track.settled()
            const linger: Pending = { resolve: settle, reject: settle, timer: null }
            linger.timer = setTimeout(() => {
              if (this.#pending.get(id) === linger) this.#restartForAppCall(child)
            }, this.#options.appCallGraceMs ?? DEFAULT_APP_CALL_GRACE_MS)
            linger.timer.unref?.()
            this.#pending.set(id, linger)
            app.cancel()
            return
          }
          reject(new Error(`The plugin host did not answer within ${Math.round(timeoutMs / 1000) || 1}s and was restarted. A plugin is monopolising it.`))
          this.#logger.warn?.('plugin host wedged; killing', { method })
          child.kill('SIGKILL')
        }, hookTimeoutMs ?? timeoutMs)
        pending.timer.unref?.()
      }
      let held = 0
      // A hook's reply deadline includes time spent waiting on host capabilities.
      if (lease && hookTimeoutMs === undefined) lease.hold = () => {
        held++
        if (pending.timer) clearTimeout(pending.timer)
        pending.timer = null
        return () => { if (--held === 0 && this.#pending.get(id) === pending) arm() }
      }
      arm()
      this.#pending.set(id, pending)
      child.stdin!.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  // ------------------------------------------------------------ limits
  //
  // Memory and the heartbeat, checked from this side on a beat shared by every
  // process (`limits.ts`). A process past either is killed here and restarted
  // on the crash ladder; its sentence is what its callers, its jobs and its
  // page are told.

  /** The limits this process is held to; null for the installer, and when they are off. */
  get #limits(): PluginLimits | null {
    if (!this.#options.plugin || this.#options.limits === null) return null
    return { ...DEFAULT_PLUGIN_LIMITS, ...this.#options.limits }
  }

  /** The running process's watch: its heartbeat, the question out, its readings. Null while none runs. */
  #watch: LimitWatch | null = null

  /** A process this host stopped for a limit, and why. */
  #limitStop: { readonly child: ChildProcess; readonly cause: 'memory' | 'unresponsive'; readonly reason: string; readonly healthyUntil?: number } | null = null

  /** A process that said, as it ended, that its JavaScript heap was full. */
  #heapFull: ChildProcess | null = null

  /** The sentence of the last stop for a limit, while the crash it counted as is the latest. */
  #lastLimit: string | null = null

  /** The flag that gives a plugin's JavaScript heap the memory limit; none for the installer. */
  #heapArgs(): readonly string[] {
    const limits = this.#limits
    return limits ? [`--max-old-space-size=${Math.max(16, Math.floor(limits.memoryBytes / 2 ** 20))}`] : []
  }

  /** Starts watching a process that has just come up. */
  #watchStart(child: ChildProcess): void {
    const limits = this.#limits
    if (!limits || this.#child !== child) return
    this.#watchEnd()
    const watch: LimitWatch = {
      child,
      limits,
      heartbeat: new Heartbeat(limits.heartbeatMs, limits.missedHeartbeats),
      off: onBeat(limits.heartbeatMs, () => this.#onBeat(watch)),
      resident: new AbortController(),
      question: null,
      over: 0,
      reported: null,
      healthyAt: Date.now(),
      reading: false,
    }
    this.#watch = watch
  }

  #watchEnd(): void {
    const watch = this.#watch
    this.#watch = null
    watch?.off()
    watch?.resident.abort()
  }

  #onBeat(watch: LimitWatch): void {
    if (this.#watch !== watch) return watch.off()
    if (this.#child !== watch.child) return this.#watchEnd()
    // A call in flight explains a busy process; the heartbeat's own question does not.
    const busy = [...this.#pending.keys()].some((id) => id !== watch.question)
    if (busy) watch.healthyAt = Date.now()
    const next = watch.heartbeat.beat({ mono: performance.now(), wall: Date.now() }, busy)
    if (next === 'stop') {
      const seconds = Math.max(1, Math.round((watch.limits.heartbeatMs * watch.limits.missedHeartbeats) / 1000))
      this.#stopForLimit(watch.child, 'unresponsive', `${this.#name} stopped answering for ${seconds} second${seconds === 1 ? '' : 's'} while it was doing nothing it had been asked to, so HarnessDesk stopped it.`, watch.healthyAt)
      return
    }
    if (next === 'ask') this.#ask(watch)
    void this.#readMemory(watch)
  }

  /** The heartbeat's question: the stats call, sent past the call deadline, which a silent process must not reach. */
  #ask(watch: LimitWatch): void {
    const stdin = watch.child.stdin
    if (!stdin?.writable) return
    const id = ++this.#nextId
    this.#pending.set(id, {
      resolve: (result) => {
        if (watch.question !== id) return
        watch.question = null
        watch.heartbeat.answered()
        watch.healthyAt = Date.now()
        const rss = (result as { rssBytes?: unknown } | null)?.rssBytes
        if (typeof rss === 'number' && Number.isFinite(rss)) watch.reported = rss
      },
      reject: () => {},
      timer: null,
    })
    watch.question = id
    watch.heartbeat.asked()
    stdin.write(`${JSON.stringify({ id, method: 'host/stats', params: {} })}\n`)
  }

  async #readMemory(watch: LimitWatch): Promise<void> {
    const pid = watch.child.pid
    if (watch.reading || pid === undefined) return
    watch.reading = true
    let bytes: number | undefined
    try {
      const given = this.#options.readResident
      bytes = given === undefined
        ? await sharedResident()?.(pid, watch.resident.signal)
        : given === null ? undefined : (await given([pid]).catch(() => new Map<number, number>())).get(pid)
    } finally {
      watch.reading = false
    }
    if (this.#watch !== watch) return
    // The process's own report only where the system's could not be read,
    // and each report counts once: a process that has not answered again has
    // given no new reading.
    const used = bytes ?? watch.reported
    if (bytes === undefined) watch.reported = null
    if (used === undefined || used === null) return
    if (used <= watch.limits.memoryBytes) {
      watch.over = 0
      return
    }
    watch.over += 1
    if (watch.over < watch.limits.overMemoryReadings) return
    this.#stopForLimit(watch.child, 'memory', `${this.#name} used ${memorySize(used)} of memory, more than its limit of ${memorySize(watch.limits.memoryBytes)}, so HarnessDesk stopped it.`)
  }

  /** Kills a process past a limit. Its exit is a crash, with this reason. */
  #stopForLimit(child: ChildProcess, cause: 'memory' | 'unresponsive', reason: string, healthyUntil?: number): void {
    if (this.#child !== child || this.#limitStop?.child === child) return
    this.#limitStop = { child, cause, reason, ...(healthyUntil !== undefined ? { healthyUntil } : {}) }
    this.#watchEnd()
    this.#logger.warn?.('plugin host stopped for a limit', { plugin: this.#options.plugin?.id, cause })
    child.kill('SIGKILL')
  }

  /** Why an ended process was stopped for a limit, if it was. */
  #limitOf(child: ChildProcess): { readonly cause: 'memory' | 'unresponsive'; readonly reason: string; readonly healthyUntil?: number } | null {
    if (this.#limitStop?.child === child) return this.#limitStop
    if (this.#heapFull === child) {
      const limits = this.#limits
      return { cause: 'memory', reason: `${this.#name} ran out of memory${limits ? ` at its limit of ${memorySize(limits.memoryBytes)}` : ''}, so it stopped.` }
    }
    return null
  }

  /** The plugin's name, as a sentence starts with it. */
  get #name(): string {
    return this.#options.plugin?.identity.name ?? 'The plugin'
  }

  /** Where pages open. Kept, so a child that restarts is told again. */
  setBrowserSettings(settings: BrowserSettingsWire): void {
    this.#browser = settings
    if (this.alive) void this.call('browser/settings', { settings }).catch(() => {})
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    this.#watchEnd()
    const folders = [...this.#pdfFolders]
    this.#pdfFolders.clear()
    await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })))
    const child = this.#child
    if (!child) return
    // Closing stdin asks politely; the deadline answers for plugins that will not.
    child.stdin?.end()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve()
      }, 2000)
      timer.unref?.()
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

// ---------------------------------------------------------------- composite

export interface SupervisedExtensionHostOptions {
  readonly logger?: KernelLogger
  readonly invokeTimeoutMs?: number
  /** See `PluginHostOptions.handshakeTimeoutMs`. */
  readonly handshakeTimeoutMs?: number
  /** See `PluginHostOptions`. */
  readonly jobStopGraceMs?: number
  /** See `PluginHostOptions.appCallGraceMs`. */
  readonly appCallGraceMs?: number
  /** See `PluginHostOptions.appCallRestarts`. */
  readonly appCallRestarts?: { readonly count: number; readonly withinMs: number }
  readonly requestTimeoutScale?: number
  readonly env?: Readonly<Record<string, string>>
  /** The parent's native Mac capability for child plugins' `ctx.computer`; see `PluginHostOptions`. */
  readonly computerEngine?: ComputerCapability
  /** The parent's simulator capability for child plugins' `ctx.ios`; see `PluginHostOptions`. */
  readonly iosEngine?: IosCapability
  /** The parent's own browser page for child plugins' `ctx.browser`; see `PluginHostOptions`. */
  readonly browserEngine?: BrowserEngine | null
  /** The editor plane for child plugins' `ctx.editor`; see `PluginHostOptions`. */
  readonly editorEngine?: EditorEngine | null
  /**
   * The team plane — the shared board and inter-agent messages. Host-owned
   * for the reason the editor plane is: a child has no session registry to
   * decide a claim against, and no routing guards of its own.
   */
  readonly teamEngine?: TeamEngine | null
  /**
   * The forge plane — the calling conversation's seat and the record of what
   * it published. Host-owned for the reason the team plane is: a child knows
   * no conversation, no model and no transcript.
   */
  readonly forgeEngine?: ForgeEngine | null
  /** The agents plane for child plugins' `ctx.agents`; see `PluginHostOptions`. */
  readonly agentsEngine?: AgentsEngine | null
  /**
   * The runtimes that may hold a plugin's process to the Node permission
   * model, in order of preference — the Lead's candidates on the desktop.
   * Absent: the runtime this host runs on. The first one whose probe refuses
   * the network, files outside its grants and starting programs is used.
   */
  readonly runtimes?: readonly PluginRuntime[]
  /** False runs every plugin unconfined. Tests that drive a plugin's own I/O turn it off. */
  readonly confine?: boolean
  /** What each installed plugin's process is held to; see `PluginHostOptions.limits`. */
  readonly limits?: Partial<PluginLimits> | null
  /** Where memory readings come from; see `PluginHostOptions.readResident`. */
  readonly readResident?: ResidentReader | null
  /** See `PluginHostOptions.healthyRunMs`. For tests. */
  readonly healthyRunMs?: number
  /** Replaces the probe, for tests. */
  readonly probeRuntime?: PluginRuntimeProber
  /**
   * False runs confined plugins without the operating system's sandbox. On by
   * default where there is one (macOS); see `sandbox.ts`.
   */
  readonly sandbox?: boolean
  /** Replaces the sandbox probe, for tests. */
  readonly probeSandbox?: PluginSandboxProber
  /**
   * Whether an installed plugin that names proposed APIs may start, asked at
   * each start. Absent, none may. The kernel holds built-ins to its own
   * option, which the host sets to the same answer.
   */
  readonly proposedApiAllowed?: () => boolean
}

/**
 * The one extension surface the host consumes.
 *
 * Trusted built-ins run in-proc — they are this repository's own code and
 * review gates them, not a proc boundary. Every installed plugin runs in a
 * proc of its own, and one more proc, the installer, inspects, installs
 * and removes packages without importing any. Routing is by contribution id:
 * each installed plugin's ids carry its own prefix, so callers never say which
 * proc they mean. docs/plugin-isolation.md is the design.
 *
 * Failure posture, deliberately asymmetric:
 * - a tool call into a plugin that is down fails with a clear error (the turn
 *   continues; the agent is told the tool is unavailable);
 * - a *hook* whose plugin is down denies (a security review that cannot run
 *   must not silently allow);
 * - context from a plugin that is down is simply absent (context is additive).
 */
export class SupervisedExtensionHost {
  readonly #kernel: ExtensionKernel
  readonly #installer: PluginHostProcess
  /** One entry per installed plugin, in install order, running or not. */
  readonly #members = new Map<string, Member>()
  #installedPluginConfig: (id: string) => Readonly<Record<string, unknown>> | null = () => null
  /** The lifecycle operation each plugin is in, so the next one waits for it. */
  readonly #lifecycle = new Map<string, Promise<void>>()
  readonly #listeners = new Set<(event: ExtensionEvent) => void>()
  readonly #logger: KernelLogger
  readonly #options: SupervisedExtensionHostOptions
  readonly #root: string
  readonly #consent: ConsentRecord
  #engines: { browser: BrowserEngine | null; editor: EditorEngine | null; team: TeamEngine | null; forge: ForgeEngine | null; agents: AgentsEngine | null }
  #browserSettings: BrowserSettingsWire | null = null
  #workspace: { root: string | null; branch: string | null; real?: string; admitted?: readonly string[] } = { root: null, branch: null }
  #browserResolver: (scope: ScopeQuery) => string | undefined = () => 'default'
  #disposed = false
  /** The runtime plugins are confined on, chosen once, at the first start that asks. */
  #runtimeChoice: Promise<PluginRuntimeChoice> | null = null
  /** Each plugin's open pages, by plugin id: where its `ctx.app.post` events go. */
  readonly #appPages = new Map<string, Set<AppLine>>()
  /** What each ticket `appPage` gave out binds a page's line to. */
  readonly #tickets = new WeakMap<AppPageTicket, { readonly member: Member; readonly generation: number }>()

  constructor(kernel: ExtensionKernel, options: SupervisedExtensionHostOptions = {}) {
    this.#kernel = kernel
    this.#options = options
    this.#logger = options.logger ?? {}
    this.#root = pluginsRoot({ ...process.env, ...options.env })
    this.#consent = new ConsentRecord(consentPath(this.#root))
    this.#engines = {
      browser: options.browserEngine ?? null,
      editor: options.editorEngine ?? null,
      team: options.teamEngine ?? null,
      forge: options.forgeEngine ?? null,
      agents: options.agentsEngine ?? null,
    }
    this.#installer = new PluginHostProcess({
      ...(options.logger ? { logger: options.logger } : {}),
      ...(options.invokeTimeoutMs ? { invokeTimeoutMs: options.invokeTimeoutMs } : {}),
      ...(options.handshakeTimeoutMs ? { handshakeTimeoutMs: options.handshakeTimeoutMs } : {}),
      ...(options.requestTimeoutScale !== undefined ? { requestTimeoutScale: options.requestTimeoutScale } : {}),
      ...(options.env ? { env: options.env } : {}),
      onEvent: (event) => this.#emit(event),
    })
    kernel.subscribe((event) => this.#emit(event))
    // A built-in's `ctx.plugins`, held to the same checks as an installed plugin's.
    kernel.setPluginCalls({
      call: (owner, request) => {
        const plugin = kernel.plugins().find((one) => String(one.instanceId) === owner)
        const running = runningToolCall(owner), calledBy = callingPlugin()
        if (!plugin) return Promise.resolve({ ok: false, error: OUTSIDE_TOOL_CALL_REFUSAL })
        return this.#callPlugin(
          { id: plugin.identity.id, name: plugin.identity.name, permissions: plugin.permissions }, request,
          running ? { ...running, ...(calledBy ? { calledBy } : {}) } : null,
        )
      },
      status: (_owner, plugin) => Promise.resolve(this.#callStatus(plugin)),
    })
    // The constructor option must reach *both* halves — every plugin proc
    // (through `#engines`) and the in-proc kernel's module state — exactly
    // as the setter does; an option accepted but half-honoured is a builtin
    // plugin whose `ctx.team` quietly points at nothing.
    if (options.teamEngine !== undefined) setTeamEngine(options.teamEngine)
    if (options.forgeEngine !== undefined) setForgeEngine(options.forgeEngine)
    if (options.agentsEngine !== undefined) setAgentsEngine(options.agentsEngine)
  }

  /** Where plugins' processes run confined, or why they do not. */
  #pluginRuntime(): Promise<PluginRuntimeChoice> {
    if (this.#options.confine === false) return Promise.resolve({ runtime: null, reason: 'confinement is off' })
    this.#runtimeChoice ??= this.#chooseRuntime(this.#options.runtimes ?? [hostPluginRuntime()])
    return this.#runtimeChoice
  }

  /**
   * The first candidate that confines; where there is a sandbox and that one
   * cannot run under it, the first later one that confines and can.
   */
  async #chooseRuntime(candidates: readonly PluginRuntime[]): Promise<PluginRuntimeChoice> {
    const probe = this.#options.probeRuntime ? [this.#options.probeRuntime] : []
    const first = await choosePluginRuntime(candidates, CHILD_ENTRY, ...probe)
    if (!first.runtime || this.#options.sandbox === false || !sandboxBuilt()) return first
    if ((await this.#pluginSandbox(first.runtime)).applied) return first
    for (const runtime of candidates.slice(candidates.indexOf(first.runtime) + 1)) {
      if ((await choosePluginRuntime([runtime], CHILD_ENTRY, ...probe)).runtime && (await this.#pluginSandbox(runtime)).applied) return { runtime }
    }
    return first
  }

  /** Whether a confined plugin's process on `runtime` runs in the operating system's sandbox, or why not. */
  #pluginSandbox(runtime: PluginRuntime): Promise<PluginSandbox> {
    if (this.#options.sandbox === false) return Promise.resolve({ applied: false, reason: 'the sandbox is off' })
    return choosePluginSandbox(runtime, CHILD_ENTRY, this.#options.probeSandbox ? { probe: this.#options.probeSandbox } : {})
  }

  /** Loads one of the repository's own plugins, in-proc. Not for third-party code. */
  async loadBuiltin(plugin: HarnessPlugin, unavailableReason?: string): Promise<void> {
    await this.#kernel.load(plugin, unavailableReason)
  }

  /**
   * Starts a proc for every installed plugin, in parallel. One plugin that
   * fails to start is listed with the reason and does not stop the others.
   * The settings lookup also serves plugins installed later in this desk.
   */
  async loadInstalledPlugins(configFor = this.#installedPluginConfig): Promise<void> {
    this.#installedPluginConfig = configFor
    const installed = await listInstalled(this.#root)
    const started: Promise<void>[] = []
    for (const entry of installed) {
      // A plugin is the directory it was installed into, never what its
      // manifest says now: the manifest is the plugin's to rewrite, and a
      // plugin that renamed itself would otherwise come back as a plugin
      // nobody agreed to, with no record to hold it to. #start then refuses
      // a manifest that names anything else.
      const id = basename(entry.directory)
      if (this.#members.has(id)) continue
      const member: Member = { id, directory: entry.directory, proc: null, enabled: true, problem: null, config: configFor(id), identity: null, configSchema: null, permissions: null, uninstalling: false, generation: 0, app: null, log: [], lastExit: null, actions: [] }
      this.#members.set(id, member)
      started.push(this.#start(member))
    }
    await Promise.all(started)
  }

  /**
   * Brings one installed plugin's proc up, or says why it is not.
   *
   * An installed plugin does not stand in for a built-in of the same id. This
   * happens for one reason, and it is a good one: a plugin that shipped as an
   * example, and was installed from there, later becomes part of the app.
   * Leaving both loaded hands an agent two `browser_open` tools that differ
   * only by a namespace it never sees. The installed copy is switched off and
   * the reason is logged — nothing is deleted, because uninstalling is the
   * user's to do and their copy may be one they have since edited.
   */
  async #start(member: Member): Promise<void> {
    if (this.#disposed || member.uninstalling) return
    // Each start is a generation. Whatever stops or restarts this plugin
    // while a start is under way moves the generation on, and the start that
    // finds itself overtaken gives up and disposes the process it made, so
    // two starts never leave two processes, and a plugin turned off mid-start
    // stays off.
    const generation = ++member.generation
    // Pages opened for an earlier start reach no later one.
    this.#retireLines(member.id)
    const current = (): boolean => !this.#disposed && !member.uninstalling && member.generation === generation
    await this.#detach(member)?.dispose()
    let proc: PluginHostProcess | null = null
    let screenRead = false
    try {
      const { package: pkg, bytes } = await readInstalledManifest(member.directory)
      if (!current()) return
      if (pkg.manifest.id !== member.id) {
        throw new Error(`The manifest in ${member.directory} names ${JSON.stringify(pkg.manifest.id)}, not ${JSON.stringify(member.id)}.`)
      }
      member.identity = {
        id: pkg.manifest.id,
        name: pkg.manifest.name,
        ...(pkg.manifest.description ? { description: pkg.manifest.description } : {}),
        ...(pkg.manifest.version ? { version: pkg.manifest.version } : {}),
        source: pkg.manifest.source ?? { kind: 'local', path: member.directory },
      }
      member.configSchema = pkg.manifest.configSchema ?? null
      // Until this start has checked the manifest, nothing here says which copy the grants are of.
      member.manifest = undefined
      member.offers = pkg.manifest.offers ?? []
      member.proposes = pkg.manifest.proposedApi ?? []
      const installed = await readInstallRecord(member.id, this.#root).catch(() => undefined)
      if (!current()) return
      member.installed = installed
      member.facts = installedFacts(pkg.manifest, bytes, installed?.digest)
      // Read whether or not the screen was agreed to: a refused plugin's row
      // says why it did not start. The page itself is served only under the grant.
      // A screen its plugin could not answer, without `ctx.app`, is no screen:
      // it is not listed and no page is served, and the host says so once.
      const unanswered = pkg.manifest.app !== undefined && !namesAppProposal(pkg.manifest.proposedApi)
      member.screenProblem = unanswered ? screenWithoutProposalSentence(pkg.manifest.name) : undefined
      if (member.screenProblem && !member.screenReported) {
        member.screenReported = true
        remember(member.log, `${new Date().toISOString()} ${member.screenProblem}`)
        this.#logger.warn?.('installed plugin manifest problem', { plugin: member.id, error: member.screenProblem })
      }
      member.app = unanswered ? null : await readAppInfo(member.directory, pkg.manifest.app)
      screenRead = true
      if (!current()) return
      if (this.#kernelPluginIds().has(member.id)) {
        member.enabled = false
        this.#logger.warn?.('an installed plugin shadows a built-in of the same id and was switched off', { plugin: member.id })
        return
      }
      if (!member.enabled) {
        // Read-only: a plugin that is off records nothing, but one whose
        // manifest is the agreed one shows what it may do once it is on.
        member.permissions = (await this.#consent.matches(member.id, bytes).catch(() => false))
          ? mergePermissions(pkg.manifest.permissions)
          : null
        member.actions = member.permissions ? this.#readActions(pkg.manifest) : []
        member.manifest = member.permissions ? manifestDigest(bytes) : undefined
        return
      }
      // Checked against the bytes the permissions below were parsed from.
      if ((await this.#consent.check(member.id, bytes)) === 'changed') {
        member.permissions = null
        throw new Error(MANIFEST_CHANGED)
      }
      member.permissions = mergePermissions(pkg.manifest.permissions)
      member.actions = this.#readActions(pkg.manifest)
      member.manifest = manifestDigest(bytes)
      // What it needs of this computer, looked up by the host: a program
      // missing from this PATH, or another system, and no process starts.
      const unmet = requirementsRefusal(member.identity.name, pkg.manifest.requires)
      if (unmet) throw new Error(unmet)
      // Proposed APIs: where the host does not allow them, no process starts,
      // and the reason is the plugin's failure.
      const proposedApi = pkg.manifest.proposedApi ?? []
      member.proposedApi = proposedApi
      member.proposalsAllowed = this.#proposalsAllowed()
      if (proposedApi.length && !member.proposalsAllowed) {
        throw new Error(proposalsRefusedSentence(member.identity.name, proposedApi))
      }
      if (!current()) return
      proc = new PluginHostProcess({
        plugin: {
          id: member.id,
          directory: member.directory,
          identity: member.identity,
          permissions: mergePermissions(pkg.manifest.permissions),
          actions: member.actions,
          ...(proposedApi.length ? { proposedApi } : {}),
        },
        ...(this.#options.logger ? { logger: this.#options.logger } : {}),
        ...(this.#options.invokeTimeoutMs ? { invokeTimeoutMs: this.#options.invokeTimeoutMs } : {}),
        ...(this.#options.handshakeTimeoutMs ? { handshakeTimeoutMs: this.#options.handshakeTimeoutMs } : {}),
        ...(this.#options.jobStopGraceMs !== undefined ? { jobStopGraceMs: this.#options.jobStopGraceMs } : {}),
        ...(this.#options.appCallGraceMs ? { appCallGraceMs: this.#options.appCallGraceMs } : {}),
        ...(this.#options.appCallRestarts ? { appCallRestarts: this.#options.appCallRestarts } : {}),
        ...(this.#options.requestTimeoutScale !== undefined ? { requestTimeoutScale: this.#options.requestTimeoutScale } : {}),
        ...(this.#options.env ? { env: this.#options.env } : {}),
        ...(this.#options.limits !== undefined ? { limits: this.#options.limits } : {}),
        ...(this.#options.readResident !== undefined ? { readResident: this.#options.readResident } : {}),
        ...(this.#options.healthyRunMs !== undefined ? { healthyRunMs: this.#options.healthyRunMs } : {}),
        ...(this.#options.computerEngine ? { computerEngine: this.#options.computerEngine } : {}),
        ...(this.#options.iosEngine ? { iosEngine: this.#options.iosEngine } : {}),
        ...(this.#engines.browser ? { browserEngine: this.#engines.browser } : {}),
        ...(this.#engines.editor ? { editorEngine: this.#engines.editor } : {}),
        ...(this.#engines.team ? { teamEngine: this.#engines.team } : {}),
        ...(this.#engines.forge ? { forgeEngine: this.#engines.forge } : {}),
        ...(this.#engines.agents ? { agentsEngine: this.#engines.agents } : {}),
        ...(this.#pluginWork ? { pluginWork: this.#pluginWork } : {}),
        ...(this.#pluginNotes ? { pluginNotes: this.#pluginNotes } : {}),
        pluginCalls: {
          call: (request, origin) => this.#callPlugin({ id: member.id, name: member.identity?.name ?? member.id, permissions: member.permissions }, request, origin),
          status: (plugin) => this.#callStatus(plugin),
        },
        openProject: async () => {
          const { workspaceRoot, noPlace } = await this.#shellScope({})
          if (noPlace !== undefined) throw new Error(noPlace)
          return workspaceRoot === undefined ? undefined : { workspaceRoot }
        },
        projectConfig: (root) => projectConfig(root, member.id, member.facts),
        onAppPost: (name, data) => this.#deliverToPages(member.id, name, data),
        onLog: (line) => remember(member.log, line),
        onExit: (exit) => {
          member.lastExit = exit
          // A stop for a limit stays on the plugin's page past the restart
          // that follows it, so the person can read why it happened.
          const limited = exit.cause === 'memory' || exit.cause === 'unresponsive'
          if (limited && proc && member.proc === proc) member.lastStop = { at: exit.at, cause: exit.cause as 'memory' | 'unresponsive', reason: exit.reason ?? '' }
          // Every exit invalidates provider bindings, even during automatic recovery.
          if (proc && member.proc === proc && current()) this.#emit({ type: 'plugin/updated', plugin: this.#describe(member) })
        },
        // A plugin with a screen of its own is restarted once by itself; a
        // second crash within five minutes waits for the person's Restart.
        ...(member.app ? { restarts: { count: 1, withinMs: 5 * 60_000 } } : {}),
        confinement: () => this.#pluginRuntime(),
        sandbox: (runtime) => this.#pluginSandbox(runtime),
        // Every restart is held to the record too, not only the first start:
        // a plugin that rewrites its manifest and exits must not come back
        // under the permissions it gave itself.
        beforeStart: async () => {
          const { package: pkg, bytes: now } = await readInstalledManifest(member.directory)
          // Before the record is consulted: a missing record is recorded as
          // agreed, and must not be for a manifest that renamed its plugin.
          if (pkg.manifest.id !== member.id) throw new Error(MANIFEST_CHANGED)
          if ((await this.#consent.check(member.id, now)) === 'changed') throw new Error(MANIFEST_CHANGED)
          // A program it needs may have gone since the last start.
          const unmetNow = requirementsRefusal(pkg.manifest.name, pkg.manifest.requires)
          if (unmetNow) throw new Error(unmetNow)
          // The installer refuses a link that leads outside the package, but
          // a copy installed before that check, or a link placed since, would
          // read through the directory grant. Checked again at every start.
          const link = await escapingLink(member.directory)
          if (link) {
            throw new Error(`${link} is a link that leads outside the plugin, so it was not started. Remove the link, or reinstall the plugin.`)
          }
          // A screen it declares has to be there to be shown: a plugin whose
          // page is gone is refused with that reason, not started with a blank one.
          if (pkg.manifest.app) {
            await servedAppRoot(member.directory, pkg.manifest.app.entry).catch((error: unknown) => {
              throw new Error(`${error instanceof Error ? error.message : String(error)} It was not started; reinstall the plugin.`)
            })
          }
        },
        stillConsented: async () => this.#consent.matches(member.id, (await readInstalledManifest(member.directory)).bytes),
        onRefused: () => {
          if (member.proc !== proc) return
          this.#emit({ type: 'contributions/changed', owner: installedInstanceId(member.id), revision: 0, contributions: [] })
          this.#emit({ type: 'plugin/updated', plugin: this.#describe(member) })
        },
        onEvent: (event) => {
          if (member.proc !== proc || !current()) return
          this.#emit(event.type === 'plugin/added' || event.type === 'plugin/updated'
            ? { type: event.type, plugin: this.#hostLifecycle(member, event.plugin) }
            : event)
        },
        onSnapshot: () => {
          // The proc (re)announced itself; replay what it cannot know.
          if (proc?.alive) {
            void proc.call('workspace/set', this.#workspace).catch(() => {})
          }
        },
      })
      if (this.#browserSettings) proc.setBrowserSettings(this.#browserSettings)
      member.proc = proc
      member.problem = null
      await proc.loadInstalled(member.config)
      if (!current()) {
        if (member.proc !== proc) await proc.dispose()
        return
      }
    } catch (error) {
      if (!current()) {
        if (proc && member.proc !== proc) await proc.dispose()
        return
      }
      member.problem = error instanceof Error ? error.message : String(error)
      remember(member.log, `${new Date().toISOString()} ${member.problem}`)
      await this.#detach(member)?.dispose()
      this.#logger.error?.('installed plugin failed to start', { plugin: member.id, error: member.problem })
      if (!screenRead) {
        // A manifest refused before its screen was read (one made for another
        // plugin API, say) still names the app it is, so its row and its page
        // say why it did not start rather than that nothing is installed.
        // Nothing of it is served: a page is only for a running plugin.
        const screen = await readDeclaredScreen(member.directory, member.id)
        if (!current()) return
        member.app = screen ? await readAppInfo(member.directory, screen.app) : null
        if (!current()) return
        if (screen && !member.identity) member.identity = { id: member.id, name: screen.name, source: { kind: 'local', path: member.directory } }
      }
    }
    this.#emit({ type: 'plugin/updated', plugin: this.#describe(member) })
  }

  /**
   * Stops a plugin's proc, and any start of it under way. Its contributions
   * are withdrawn at once: the renderer keys them by the plugin's instance
   * id, and a stopped plugin offers nothing.
   */
  async #stop(member: Member): Promise<void> {
    member.generation += 1
    member.lastStop = null
    this.#retireLines(member.id)
    await this.#detach(member)?.dispose()
  }

  /** Fence the old generation before disposal can yield to an answer or dispatch. */
  #detach(member: Member): PluginHostProcess | null {
    const proc = member.proc
    member.proc = null
    if (proc) this.#emit({ type: 'contributions/changed', owner: installedInstanceId(member.id), revision: 0, contributions: [] })
    return proc
  }

  /**
   * A plugin's report about itself, with the parts the host owns put back.
   *
   * Whether a plugin is on, and its configuration, are the host's: it starts
   * and stops the process and keeps the config. A plugin that reported itself
   * off, or unloaded, while its process ran would show a switch that no longer
   * matched what was running, and turning it "on" again would do nothing. So
   * those come from the member, and of the process's own states only loading,
   * waiting for a service, and a failure of its own are taken; anything else from a running process
   * is active.
   */
  #hostLifecycle(member: Member, reported: PluginInstance): PluginInstance {
    const state = reported.state
    const restarting = member.proc?.restartMessage
    return {
      ...reported,
      state: restarting ? { type: 'loading', message: restarting }
        : state?.type === 'failed' ? { type: 'failed', message: String(state.message) }
        : state?.type === 'loading' ? { type: 'loading' }
        : state?.type === 'pending' ? { type: 'pending', waitingFor: Array.isArray(state.waitingFor) ? state.waitingFor.map(String) : [] }
        : { type: 'active' },
      enabled: member.enabled,
      ...(member.config ? { config: member.config } : {}),
      // The host's reading of the agreed manifest and of where it came from, never the process's report.
      ...(member.identity ? { identity: member.identity } : {}),
      actions: member.actions,
      offers: member.offers ?? [],
      ...(member.app ? { app: appInfo(member) } : {}),
      ...(member.installed ? { installed: member.installed } : {}),
      ...(member.lastStop ? { lastStop: member.lastStop } : {}),
    }
  }

  /** What Settings shows for an installed plugin: its proc's report, or what the host knows when it has none. */
  #describe(member: Member): PluginInstance {
    const proc = member.proc
    const reported = proc?.plugins[0]
    const problem = proc?.problem
      ?? proc?.failure
      ?? (proc ? null : member.problem)
    if (reported && !problem) return this.#hostLifecycle(member, reported)
    return {
      instanceId: installedInstanceId(member.id),
      identity: member.identity ?? { id: member.id, name: member.id, source: { kind: 'local', path: member.directory } },
      state: problem ? { type: 'failed', message: problem } : { type: 'disposed' },
      revision: reported?.revision ?? 0,
      permissions: member.permissions ?? NO_PLUGIN_PERMISSIONS,
      injects: [],
      provides: [],
      contributions: [],
      enabled: member.enabled,
      ...(member.configSchema ? { configSchema: member.configSchema } : {}),
      ...(member.config ? { config: member.config } : {}),
      ...(member.actions.length ? { actions: member.actions } : {}),
      ...(member.offers?.length ? { offers: member.offers } : {}),
      ...(member.app ? { app: appInfo(member) } : {}),
      ...(member.installed ? { installed: member.installed } : {}),
      ...(member.lastStop ? { lastStop: member.lastStop } : {}),
    }
  }

  // ------------------------------------------------------------ app pages

  /**
   * Where a plugin's screen is served from, or why it is not.
   *
   * Asked by the desk at every load of the page, never remembered: a plugin
   * turned off, stopped, or whose manifest changed since it was agreed to
   * gets no page, and a link placed in its folder since it started is found
   * here rather than followed.
   */
  async appPage(pluginId: string): Promise<{ readonly ok: true; readonly root: string; readonly entry: string; readonly directory: string; readonly ticket: AppPageTicket } | { readonly ok: false; readonly reason: string }> {
    const found = await this.#shownPlugin(pluginId)
    if (!found.ok) return found
    const { member, generation, refused } = found
    try {
      const served = await servedAppRoot(member.directory, member.app!.entry)
      const after = refused()
      if (after !== null) return { ok: false, reason: after }
      const ticket: AppPageTicket = Object.freeze({ plugin: pluginId })
      this.#tickets.set(ticket, { member, generation })
      return { ok: true, ...served, ticket }
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * One of a plugin's own artifacts, for its page to show, or why it is not.
   *
   * Held to all a page is held to, and to what `ctx.artifacts.open` is: the
   * plugin named the proposal its artifacts come from, and the artifact is
   * its own. Another plugin's reads as no such artifact. So a page is shown
   * nothing its plugin's process could not already read and send to it.
   * Each piece is read under the same checks: a plugin turned off while its
   * page plays a video serves no more of it.
   */
  async appArtifact(pluginId: string, reference: string): Promise<AppArtifact | { readonly ok: false; readonly reason: string }> {
    const found = await this.#shownPlugin(pluginId)
    if (!found.ok) return found
    const { member, refused } = found
    const missing = { ok: false, reason: 'It has no such artifact.' } as const
    const work = this.#pluginWork
    if (!work || !member.proposedApi?.includes(ARTIFACTS_PROPOSAL)) return missing
    const plugin = { id: member.id, permissions: member.permissions ?? NO_PLUGIN_PERMISSIONS }
    const facts = (await work.listArtifacts(plugin)).find((one) => one.reference === reference)
    const after = refused()
    if (after !== null) return { ok: false, reason: after }
    if (!facts) return missing
    return {
      ok: true,
      mimeType: facts.mimeType,
      size: facts.size,
      read: async (offset, length) => {
        const stale = refused()
        if (stale !== null) throw new Error(stale)
        return work.openArtifact(plugin, reference, { offset, length })
      },
    }
  }

  /**
   * The plugin as it is now, when it may show its screen: installed, on,
   * running, and agreed to as its manifest reads. `refused` asks again later
   * and says why it no longer may; one stopped, changed or installed again
   * since is no longer the plugin found here.
   */
  async #shownPlugin(pluginId: string) {
    const member = this.#members.get(pluginId)
    const generation = member?.generation
    const now = (): string | null => {
      if (!member || this.#members.get(pluginId) !== member || member.uninstalling) return 'It has no screen of its own.'
      if (!member.app) return member.screenProblem ?? 'It has no screen of its own.'
      if (!member.enabled) return 'It is turned off.'
      if (member.permissions?.app !== true) return member.problem ?? 'Its screen was not agreed to.'
      if (!member.proc?.alive) return member.problem ?? 'It is not running.'
      return null
    }
    const refused = (): string | null => now()
      ?? (member!.generation !== generation ? 'Its plugin was stopped or changed while its page opened.' : null)
    const before = now()
    if (before !== null || !member || generation === undefined) return { ok: false, reason: before ?? 'It has no screen of its own.' } as const
    try {
      const { bytes } = await readInstalledManifest(member.directory)
      if (!(await this.#consent.matches(member.id, bytes))) return { ok: false, reason: MANIFEST_CHANGED } as const
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) } as const
    }
    const after = refused()
    if (after !== null) return { ok: false, reason: after } as const
    return { ok: true, member, generation, refused } as const
  }

  /**
   * One open page's line to its plugin. `pluginId` is the desk's, taken
   * from the web view the page lives in; the page never says it. Calls go to
   * that plugin's process alone, and its events come back through `onEvent`
   * (which says whether the page was sent the event) until `close`.
   *
   * The line is for the plugin as it was when the page opened: that install,
   * agreed to as it was, turned on, in that start of it. Each call is held
   * to that, and so is each event. Once the plugin is uninstalled,
   * installed again, changed, turned off or started afresh, the line is
   * closed instead, and `onClosed` says why; a page opened again gets a line
   * of its own. A process restarted after a crash is the same start, and its
   * pages keep their lines.
   *
   * `ticket`, from the `appPage` that served the page, binds the line to the
   * plugin as that found it; a plugin that is no longer that one is refused
   * here, with the reason, and no line is made. Without one, the line is for
   * the plugin as it is now.
   *
   * A call's `settled` is called once its handler has ended (`callApp`).
   */
  connectApp(
    pluginId: string,
    onEvent: (name: string, data: AppJson) => unknown,
    onClosed: (reason: string) => void = () => {},
    ticket?: AppPageTicket,
  ): { call(method: string, params: unknown, settled?: () => void): Promise<unknown>; close(): void } {
    const bound = ticket === undefined ? undefined : this.#tickets.get(ticket)
    if (ticket !== undefined && (!bound || ticket.plugin !== pluginId)) throw new Error('This page was not opened for this plugin.')
    const member = bound ? bound.member : this.#members.get(pluginId)
    // A declared screen its plugin cannot answer gets no line at all.
    if (member?.screenProblem && !member.app) throw new Error(member.screenProblem)
    const line: AppLine = { pluginId, member, generation: bound ? bound.generation : member?.generation ?? -1, onEvent, onClosed }
    if (bound) {
      const stale = this.#staleLine(line)
      if (stale) throw new Error(stale)
    }
    const pages = this.#appPages.get(pluginId) ?? new Set()
    this.#appPages.set(pluginId, pages)
    pages.add(line)
    return {
      call: async (method, params, settled = () => {}) => {
        let handed = false
        try {
          if (!pages.has(line)) throw new Error('This page is closed.')
          const stale = this.#staleLine(line)
          if (stale) {
            this.#closeLine(line, stale)
            throw new Error(stale)
          }
          const proc = line.member?.proc
          if (!proc?.alive) throw new Error(proc?.failure ?? 'Its plugin is not running.')
          const json = asAppJson(params)
          handed = true
          return await proc.callApp(method, json, settled)
        } finally {
          if (!handed) settled()
        }
      },
      close: () => this.#dropLine(line),
    }
  }

  /** Why a page's line no longer reaches the plugin it was opened for; null while it does. */
  #staleLine(line: AppLine): string | null {
    const member = line.member
    if (!member || this.#members.get(line.pluginId) !== member || member.uninstalling) return 'Its plugin was removed or installed again since the page opened.'
    if (!member.enabled) return 'Its plugin was turned off.'
    if (member.generation !== line.generation) return 'Its plugin was stopped or changed since the page opened.'
    if (!member.app) return member.screenProblem ?? 'It has no screen of its own.'
    if (member.permissions?.app !== true) return 'Its screen is not agreed to.'
    return null
  }

  #dropLine(line: AppLine): void {
    const pages = this.#appPages.get(line.pluginId)
    if (!pages?.delete(line)) return
    if (pages.size === 0) this.#appPages.delete(line.pluginId)
  }

  #closeLine(line: AppLine, reason: string): void {
    if (!this.#appPages.get(line.pluginId)?.has(line)) return
    this.#dropLine(line)
    try { line.onClosed(reason) } catch (error) { this.#logger.warn?.('a screen could not be closed', { plugin: line.pluginId, error: String(error) }) }
  }

  /** Closes the lines of a plugin's pages that no longer reach it: at once, rather than at their next call. */
  #retireLines(pluginId: string): void {
    for (const line of [...(this.#appPages.get(pluginId) ?? [])]) {
      const stale = this.#staleLine(line)
      if (stale) this.#closeLine(line, stale)
    }
  }

  /** What an installed plugin's process wrote to stderr lately, and how it ended. */
  pluginLog(pluginId: string): readonly string[] {
    return [...(this.#members.get(pluginId)?.log ?? [])]
  }

  /** Sends an event to a plugin's open pages; counts only the pages it was sent to. */
  #deliverToPages(pluginId: string, name: string, data: AppJson): number {
    let delivered = 0
    for (const line of [...(this.#appPages.get(pluginId) ?? [])]) {
      const stale = this.#staleLine(line)
      if (stale) {
        this.#closeLine(line, stale)
        continue
      }
      try {
        if (line.onEvent(name, data) !== false) delivered += 1
      } catch (error) {
        this.#logger.warn?.('a screen could not take an event', { plugin: pluginId, error: String(error) })
      }
    }
    return delivered
  }

  /** Each proc's figures, and their sum: the cost of a heavy plugin is visible and attributed. */
  async stats(): Promise<PluginHostStats> {
    const running = [...this.#members.values()].filter((member) => member.proc?.alive)
    const each = await Promise.all(running.map(async (member) => {
      try {
        const proc = member.proc!
        return { plugin: member.id, confinement: proc.confinement, ...(await proc.call('host/stats', {})) }
      } catch {
        return null
      }
    }))
    const processes = each.filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    const invocations: Record<string, number> = {}
    for (const entry of processes) {
      for (const [key, count] of Object.entries(entry.invocations)) invocations[key] = (invocations[key] ?? 0) + count
    }
    return {
      pid: processes[0]?.pid ?? 0,
      rssBytes: processes.reduce((sum, entry) => sum + entry.rssBytes, 0),
      activeHandles: processes.reduce((sum, entry) => sum + entry.activeHandles, 0),
      invocations,
      processes: processes.map(({ plugin, pid, rssBytes, activeHandles, confinement }) => ({
        plugin,
        pid,
        rssBytes,
        activeHandles,
        ...(confinement ? { confinement } : {}),
      })),
    }
  }

  // ---------------------------------------------------- CapabilityRegistry

  list<K extends ContributionKind>(
    kind: K,
    query?: ScopeQuery,
  ): readonly Extract<CapabilityContribution, { kind: K }>[] {
    if (query) query = canonicalScopeQuery(query)
    const applies = (contribution: CapabilityContribution): boolean =>
      contribution.kind === kind && (!query || scopeApplies(contribution.scope, query))
    return [
      ...this.#kernel.list(kind, query),
      ...(this.#installedContributions().filter(applies) as unknown as readonly Extract<
        CapabilityContribution,
        { kind: K }
      >[]),
    ]
  }

  plugins(): readonly PluginInstance[] {
    return [...this.#kernel.plugins(), ...[...this.#members.values()].map((member) => this.#describe(member))]
  }

  #shellWorkspaceResolver: (scope: ScopeQuery) => Promise<WorkspaceAdmission | undefined> = async (scope) => admissionOf(scope)

  setPictureEngine(engine: import('@harnessdesk/cordis-host').PictureEngine): void {
    this.#kernel.setPictureEngine(engine)
  }

  setServerEngine(engine: import('@harnessdesk/cordis-host').ServerEngine): void {
    this.#kernel.setServerEngine(engine)
  }

  // ------------------------------------------------------------ plugin jobs

  #pluginWork: PluginWork | null = null

  /** The host's record of jobs and artifacts, to every side: the kernel and each plugin's process. */
  setPluginWork(work: PluginWork | null): void {
    this.#pluginWork = work
    this.#kernel.setPluginWork(work)
    for (const proc of this.#processes()) proc.setPluginWork(work)
  }

  #pluginNotes: PluginNotes | null = null

  /** What `ctx.notify` becomes, to every side: the kernel and each plugin's process. */
  setPluginNotes(notes: PluginNotes | null): void {
    this.#pluginNotes = notes
    this.#kernel.setPluginNotes(notes)
    for (const proc of this.#processes()) proc.setPluginNotes(notes)
  }

  // ------------------------------------------------ calls between plugins

  #callGate: PluginCallGate | null = null
  /**
   * The context this host was made in, which belongs to no call. A call
   * between plugins starts from it, so nothing the calling tool was admitted
   * for (its gate's answer, its consent, its checkout) reaches the called one.
   */
  readonly #ofNoCall = AsyncLocalStorage.snapshot()

  /**
   * What calls between plugins go through: the server's gate, where an agent's
   * calls go, and the desk's record. With none set, every such call is refused.
   */
  setPluginCallGate(gate: PluginCallGate | null): void {
    this.#callGate = gate
  }

  /** The plugin with that id: a built-in before an installed copy that shadows it, as everywhere. */
  #pluginCalled(id: string): PluginInstance | undefined {
    return this.plugins().find((plugin) => plugin.identity.id === id)
  }

  #callStatus(id: string): PluginCallStatus {
    const plugin = this.#pluginCalled(id)
    return { installed: plugin !== undefined, on: plugin !== undefined && plugin.enabled && plugin.state.type === 'active' }
  }

  /**
   * The copy of the plugin with that id that is here now, or undefined when
   * there is none a yes could be bound to: it is not installed, was never
   * agreed to, or is being replaced, when its grants here are still another
   * copy's. One whose own record names another place than the yes for it does
   * is a copy from neither, which only a yes given since covers.
   */
  async #copyOf(id: string): Promise<PluginCopy | undefined> {
    if (this.#kernelPluginIds().has(id)) return { source: 'builtin' }
    const entry = await this.#consent.entry(id).catch(() => undefined)
    const member = this.#members.get(id)
    if (!member || !entry || member.manifest !== entry.manifest) return undefined
    const noted = await this.#notedPlace(id)
    // Installed before the record kept sources: the installer's own note, for a copy nothing has replaced since.
    const source = entry.source ?? noted
    if (source === undefined) return undefined
    return { source: noted === undefined || noted === source ? source : JSON.stringify([source, noted]), manifest: entry.manifest }
  }

  /** Where the copy of `id` that is here came from, by its own record. */
  async #notedPlace(id: string): Promise<string | undefined> {
    const member = this.#members.get(id)
    return member?.identity ? placeOf(member.identity.source, member.directory) : undefined
  }

  /**
   * Whether `entry`, the last yes to `id`, was for a copy from another place
   * than the one that is here, as an install that was cut short leaves it.
   */
  async #yesIsAnothers(id: string, entry: ConsentEntry | undefined): Promise<boolean> {
    const noted = await this.#notedPlace(id)
    return entry?.source !== undefined && noted !== undefined && noted !== entry.source
  }

  /** What the person agreed to about the plugin `caller` may call, by the record of the copy that is here. */
  async #agreedCall(caller: string, called: string): Promise<AgreedCall | undefined> {
    // Read once: which copy the yes is for and what it says are one answer.
    const entry = await this.#consent.entry(caller).catch(() => undefined)
    return entry?.calls && Object.hasOwn(entry.calls, called) && !await this.#yesIsAnothers(caller, entry) ? entry.calls[called] : undefined
  }

  /** Why `caller` may not call the copy of `called` that is here now; null when a yes covers it. */
  async #callRefusal(caller: PluginCaller, called: string, name: string): Promise<string | null> {
    const from = shownPluginName(caller.id, caller.name)
    const own = this.#kernelPluginIds().has(caller.id)
    const agreed = own ? agreedCopy({ source: 'builtin' }) : await this.#agreedCall(caller.id, called)
    // The other plugin was not here, or could not be shown, when this one was agreed to.
    if (!agreed) return `Refused: nobody has allowed ${from} to call ${name} yet. Install ${from} again to allow it.`
    const now = await this.#copyOf(called)
    if (coversCopy(agreed, now)) return null
    if (own) return `Refused: ${from} is part of HarnessDesk and calls only plugins that are.`
    if (!now) return `Not done: ${name} is not running.`
    return agreed.source === now.source
      ? `Refused: this version of ${name} is not one ${from} was allowed to call. Install ${from} again to allow it.`
      : `Refused: ${name} is not the plugin ${from} was allowed to call, or comes from another place than it did then. Install ${from} again to allow it.`
  }

  /**
   * One plugin's call to a tool of another. Everything is checked here, on
   * every call and for built-in and installed plugins alike: a process is
   * believed about nothing but the names and the arguments.
   */
  async #callPlugin(
    caller: PluginCaller & { readonly permissions: PluginPermissions | null },
    asked: RawPluginCall,
    origin: PluginCallOrigin | null,
  ): Promise<ToolResult> {
    const startedAt = Date.now()
    const made = origin ? this.#callsMade.get(origin.call) ?? { open: 0, all: 0 } : null
    if (origin && made) this.#callsMade.set(origin.call, made)
    // Counted before anything of it is read, so a call that is refused is not a free one, whatever it was refused for.
    const nth = made ? ++made.all : 0
    // A name is only ever repeated once it reads as one.
    const named = parsePluginCallName(`${String(asked.plugin)}/${String(asked.tool)}`)
    const done = (outcome: PluginCallRecord['outcome'], result: ToolResult): ToolResult => {
      const reason = outcome === 'refused' && !result.ok ? result.error : undefined
      const member = this.#members.get(caller.id)
      if (reason && member) remember(member.log, `${new Date().toISOString()} ctx.plugins.call${named ? ` ${named.plugin}/${named.tool}` : ''}: ${reason}`)
      // The record is the desk's, and no plugin's to fill: a call that names no tool, was made outside any tool call, or is
      // past what one may make, is in the plugin's own log alone. The first past the limit is kept, so the record shows it.
      if (!origin || !named || nth > PLUGIN_CALL_LIMITS.perToolCall + 1) return result
      try {
        this.#callGate?.record?.({
          caller: caller.id, plugin: named.plugin, tool: named.tool, scope: origin.scope, outcome,
          ...(reason ? { reason } : {}), durationMs: Date.now() - startedAt,
        })
      } catch (error) {
        this.#logger.warn?.('a call between plugins could not be recorded', { plugin: caller.id, error: String(error) })
      }
      return result
    }
    const refuse = (error: string): ToolResult => done('refused', { ok: false, error })

    if (nth > PLUGIN_CALL_LIMITS.perToolCall) return refuse(CALLS_IN_ALL_REFUSAL)
    const request = cleanPluginCall(asked)
    if ('refused' in request) return refuse(request.refused)
    if (!namesPluginCall(caller.permissions, request.plugin, request.tool)) return refuse(notNamedRefusal(request.plugin, request.tool))
    if (origin?.calledBy) return refuse(THIRD_PLUGIN_REFUSAL)
    if (!origin || !made || origin.signal?.aborted) return refuse(OUTSIDE_TOOL_CALL_REFUSAL)
    const gate = this.#callGate
    if (!gate) return refuse(NO_PLUGIN_CALLS_REFUSAL)
    if (made.open >= PLUGIN_CALL_LIMITS.atOnce) return refuse(CALLS_AT_ONCE_REFUSAL)
    made.open += 1
    try {
      return await this.#makeCall(caller, request, origin, gate, done)
    } finally {
      made.open -= 1
    }
  }

  /** What each tool call has asked of other plugins, for as long as it is around. */
  readonly #callsMade = new WeakMap<object, { open: number; all: number }>()

  async #makeCall(
    caller: PluginCaller, request: PluginCallRequest, origin: PluginCallOrigin, gate: PluginCallGate,
    done: (outcome: PluginCallRecord['outcome'], result: ToolResult) => ToolResult,
  ): Promise<ToolResult> {
    const refuse = (error: string): ToolResult => done('refused', { ok: false, error })
    const called = this.#pluginCalled(request.plugin)
    if (!called) return refuse(`Not done: the plugin ${request.plugin} is not installed.`)
    const name = shownPluginName(request.plugin, called.identity.name)
    // The yes was for a copy of that plugin the person was shown, when either of the two was installed.
    const refused = await this.#callRefusal(caller, request.plugin, name)
    if (refused) return refuse(refused)
    // The calling tool may have answered or been stopped while that was read: then the other one never starts.
    if (origin.signal?.aborted) return done('stopped', { ok: false, error: CONSENT_WITHDRAWN })
    if (!called.enabled) return refuse(`Not done: ${name} is turned off.`)
    if (called.state.type !== 'active') return refuse(`Not done: ${name} is not running.`)
    if (!called.offers?.includes(request.tool)) return refuse(`Refused: ${name} does not offer ${request.tool} to other plugins.`)
    const tool = this.list('tool', origin.scope).find((entry) => entry.owner === called.instanceId && entry.name === request.tool)
    if (!tool) return refuse(`Not done: ${name} has no tool called ${request.tool} here.`)

    const { signal, waiting } = origin
    let stop: (() => void) | undefined
    const stopped = new Promise<null>((resolve) => {
      stop = () => resolve(null)
      signal?.addEventListener('abort', stop, { once: true })
    })
    // Only a call that is made holds the calling tool's deadline: a refused one costs that tool its own time.
    const release = origin.hold?.()
    try {
      const result = await Promise.race([stopped, this.#ofNoCall(() =>
        withToolCall({ ...(signal ? { signal } : {}), ...(waiting ? { waiting } : {}) }, () =>
          withCallingPlugin({ id: caller.id, name: caller.name }, () => gate.invoke(tool.id, request.args, origin.scope),
            { called: { id: request.plugin, name: called.identity.name }, ...(signal ? { signal } : {}) })))])
      // What the host does for that tool ends with this call, and the tool is held to its own time limit; nobody waits here for it.
      if (result === null || (signal?.aborted && !result.ok)) return done('stopped', { ok: false, error: CONSENT_WITHDRAWN })
      return done(result.ok ? 'answered' : 'failed', boundPluginAnswer(request.tool, result))
    } catch (error) {
      return done(signal?.aborted ? 'stopped' : 'failed', { ok: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      release?.()
      if (stop) signal?.removeEventListener('abort', stop)
    }
  }

  // ------------------------------------------- what a call is agreed to with

  /**
   * What each review showed: the package and its bytes, the place it would
   * come from, and the calls and the installed copy. By the id the review carries, which an
   * install gives back and agrees to exactly that: if any of it is not as it
   * was shown, the install is refused and the package has to be read again.
   */
  readonly #reviews = new Map<string, { readonly package: string; readonly digest?: string; readonly place: string; readonly seen: string }>()

  /**
   * The plugins a review is about, as they are now: the copies of those this
   * one would call, of those here that would call it, and the installed one it
   * would replace. `seen` is all of it as one string, to compare. `place` is
   * where the package comes from, a link followed to where it leads now, and
   * `replaces` is what `#replacesAnother` says.
   */
  async #callsNow(inspected: InspectedPlugin): Promise<{ readonly place: string; readonly replaces: PluginReplaces | null; readonly called: ReadonlyMap<string, PluginCopy>; readonly callers: ReadonlyMap<string, PluginCopy>; readonly seen: string }> {
    const called = new Map<string, PluginCopy>()
    for (const value of inspected.calls ?? []) {
      const id = parsePluginCallName(value)?.plugin
      const copy = id === undefined || called.has(id) ? undefined : await this.#copyOf(id)
      if (id !== undefined && copy) called.set(id, copy)
    }
    const place = await placeOf(inspected.source)
    const callers = new Map<string, PluginCopy>()
    for (const member of [...this.#members.values()]) {
      // One whose yes is for another copy of it takes a new yes of its own first.
      if (this.#toolsOf(inspected, member).length === 0 || await this.#yesIsAnothers(member.id, await this.#consent.entry(member.id).catch(() => undefined))) continue
      const copy = await this.#copyOf(member.id)
      const agreed = await this.#agreedCall(member.id, inspected.id)
      if (copy && (!agreed || agreed.source === place)) callers.set(member.id, copy)
    }
    const byId = ([one]: readonly [string, unknown], [other]: readonly [string, unknown]): number => one < other ? -1 : 1
    // The installed copy by what is on disk, which is what an install replaces, whatever the record of yeses says of it.
    const directory = this.#members.get(inspected.id)?.directory
    const replaced = directory === undefined ? null : {
      source: pluginSourceKey(await recordedSource(directory)),
      from: await installedFrom(directory),
      manifest: await readInstalledManifest(directory).then(({ bytes }) => manifestDigest(bytes), () => null),
      package: (await readInstallRecord(inspected.id, this.#root)).digest,
    }
    const replaces = await this.#replacesAnother(inspected)
    return { place, replaces, called, callers, seen: JSON.stringify([[...called].sort(byId), [...callers].sort(byId), replaced, replaces]) }
  }

  /** The tools `inspected` offers that another plugin here names. */
  #toolsOf(inspected: InspectedPlugin, member: Member): string[] {
    if (member.id === inspected.id) return []
    return (member.permissions?.calls ?? []).flatMap((value) => {
      const call = parsePluginCallName(value)
      return call?.plugin === inspected.id && inspected.offers?.includes(call.tool) ? [call.tool] : []
    })
  }

  /** What the review says about a plugin another one would call. Null grants: it is here, and nobody agreed to its manifest. */
  #calledFacts(id: string): CalledPluginFacts | undefined {
    const plugin = this.#pluginCalled(id)
    if (!plugin) return undefined
    const member = this.#kernelPluginIds().has(id) ? undefined : this.#members.get(id)
    return { name: plugin.identity.name, offers: plugin.offers ?? [], permissions: member && !(member.permissions && member.manifest) ? null : plugin.permissions, proposedApi: member?.proposes ?? [] }
  }

  /** The review's lines for calls between plugins, which only this host can word: it knows the other plugins. Its id, and what it would replace. */
  async #reviewCalls(inspected: InspectedPlugin, update: PluginUpdateReview | undefined): Promise<Pick<InspectedPlugin, 'permissions' | 'update'> & { readonly review: string; readonly replaces?: PluginReplaces }> {
    // Read before a word is said: whatever changes after this is not what the review shows, and its install is refused.
    const now = await this.#callsNow(inspected)
    const current = await this.#copyOf(inspected.id)
    const calls = inspected.calls ?? []
    const words = (lines: readonly string[]): Map<string, string> =>
      new Map(lines.flatMap((line) => { const [plain] = describePluginCalls([line]), [full] = describePluginCalls([line], (id) => this.#calledFacts(id)); return plain && full ? [[plain, full] as const] : [] }))
    const worded = words([...calls, ...(this.#members.get(inspected.id)?.permissions?.calls ?? [])])
    const said = (line: string): string => worded.get(line) ?? line

    const changes: PluginGrantChange[] = (update?.changes ?? []).map((change) => change.area === 'permission' ? { ...change, line: said(change.line) } : change)
    for (const value of calls) {
      const id = parsePluginCallName(value)?.plugin, copy = id === undefined ? undefined : now.called.get(id)
      if (id === undefined || !copy) continue
      const [line] = describePluginCalls([value], (one) => this.#calledFacts(one))
      // The same words in the manifest, and another copy behind them than the one agreed to: that is asked again.
      if (line && !coversCopy(await this.#agreedCall(inspected.id, id), copy) && !changes.some((change) => change.line === line)) changes.push({ area: 'permission', change: 'added', line })
    }

    // The other way round: the plugins here that name a tool of this one.
    const offered = this.#pluginCalled(inspected.id)?.offers ?? []
    // Any change to a step that waits counts too: one that is gone is a step the tool now takes without asking.
    const widened = (update?.changes ?? []).some((change) => change.area === 'action' || (change.area !== 'requirement' && change.change !== 'removed')) || inspected.stepsUnread === true
    const lines: string[] = []
    for (const member of [...this.#members.values()]) {
      const agreed = await this.#agreedCall(member.id, inspected.id), covered = coversCopy(agreed, current)
      const name = shownPluginName(member.id, member.identity?.name ?? member.id)
      for (const tool of this.#toolsOf(inspected, member)) {
        const line = `Let ${name} use its ${tool} tool`
        if (!now.callers.has(member.id)) {
          // Said once, when this copy takes the place of the one it was agreed for.
          if (covered && agreed?.source !== now.place) changes.push({ area: 'permission', change: 'removed', line, note: `This comes from another place than the plugin ${name} was allowed to call. Install ${name} again to allow it` })
          continue
        }
        lines.push(line)
        if (!covered || !offered.includes(tool)) changes.push({ area: 'permission', change: 'added', line })
        else if (widened) changes.push({ area: 'permission', change: 'changed', line, note: 'This version changes what that tool can do' })
      }
    }
    const review = randomUUID()
    // Reviews nobody went on with are not kept for ever: the oldest goes first.
    for (const old of [...this.#reviews.keys()].slice(0, Math.max(0, this.#reviews.size - 63))) this.#reviews.delete(old)
    this.#reviews.set(review, { package: packageShown(inspected), ...(inspected.packageDigest !== undefined ? { digest: inspected.packageDigest } : {}), place: now.place, seen: now.seen })
    return { permissions: [...inspected.permissions.map(said), ...lines], ...(update ? { update: { ...update, changes } } : {}), review, ...(now.replaces ? { replaces: now.replaces } : {}) }
  }

  /**
   * What the person agreed to about calls in the review an install names, for
   * the record. Throws when what it showed has changed since: the place the
   * package comes from, the plugins it calls or that call it, or the installed
   * copy it takes the place of.
   */
  async #agreedCalls(inspected: InspectedPlugin, review: string | undefined): Promise<{ readonly bound: ConsentBinding & { readonly source: string }; readonly callers: ReadonlyMap<string, PluginCopy> }> {
    const name = shownPluginName(inspected.id, inspected.name), again = 'so nothing was installed. Read it again before installing.'
    if (review === undefined) {
      // A copy from another place is never replaced by one whose review is not known to have said so.
      if (await this.#replacesAnother(inspected)) throw new Error(`The installed copy of ${name} comes from another place, and this install does not say that you were shown that, ${again}`)
      // No review is named, so no new call is agreed to: the same manifest from the same place keeps what it was agreed to with.
      const source = await placeOf(inspected.source)
      const before = await this.#consent.entry(inspected.id).catch(() => undefined)
      const same = before?.manifest === inspected.manifestDigest && before.source === source
      return { bound: { source, ...(same && before.calls ? { calls: before.calls } : {}) }, callers: new Map() }
    }
    const shown = this.#reviews.get(review)
    if (shown?.package !== packageShown(inspected)) throw new Error(`HarnessDesk no longer has the review you answered, ${again}`)
    const now = await this.#callsNow(inspected)
    if (shown.place !== now.place) throw new Error(`The folder ${name} would be installed from is not the one you were shown, ${again}`)
    if (shown.seen !== now.seen) throw new Error(`The installed copy of ${name}, or another plugin that it calls or that calls it, changed after this was shown to you, ${again}`)
    return { bound: { source: now.place, calls: Object.fromEntries([...now.called].map(([id, copy]) => [id, agreedCopy(copy)])) }, callers: now.callers }
  }

  /** True when the plugin, running, defines the kind. */
  definesJob(plugin: string, kind: string): boolean {
    const member = this.#members.get(plugin)
    if (!member) return this.#kernel.definesJob(plugin, kind)
    return member.enabled && member.proc !== null && member.proc.alive &&
      member.proc.contributions.some((entry) => entry.kind === 'job' && entry.name === kind)
  }

  /** Runs a job where its plugin runs: in its own process when it is installed, here when it is built in. */
  async runJob(request: JobRunRequest, signal: AbortSignal): Promise<unknown> {
    const member = this.#members.get(request.plugin)
    if (!member) {
      if (keepsFolder(request)) await this.#commandFolderStands(request)
      return this.#kernel.runJob(request, signal)
    }
    const proc = member.proc
    if (!member.enabled || !proc) throw new Error('The plugin is not running.')
    const registrationId = request.registrationId ?? proc.contributions.find(entry => entry.kind === 'job' && entry.name === request.kind)?.id
    if (registrationId && !proc.owns(registrationId)) throw new Error(`The plugin no longer defines the job "${request.kind}".`)
    // A command's job is held to the folder the command ran in, which must still be the open one when its turn comes.
    if (keepsFolder(request)) {
      await this.#commandFolderStands(request)
      return proc.runJob({ ...request, ...(registrationId ? { registrationId } : {}) }, signal)
    }
    // Admitted here, as a tool call's scope is: the job's checkout is the one the host resolves, never a hint,
    // and it must still be the one the job was started in.
    const scope = await this.#shellScope(request.scope)
    sameJobProject(request.scope, scope)
    return proc.runJob({ ...request, scope, ...(registrationId ? { registrationId } : {}) }, signal)
  }

  /**
   * A command's job runs in the folder its command ran in, or not at all: the
   * host still admits the open project, as for any call, and that is still the
   * folder, by its real path.
   */
  async #commandFolderStands({ scope }: JobRunRequest): Promise<void> {
    const { noPlace } = await this.#shellScope(scope)
    if (noPlace !== undefined) throw new Error(noPlace)
    assertCommandFolder(scope.workspaceRoot ?? null, this.#openFolder)
  }

  /** The folder open now, by its real path: a link opened as the project can lead elsewhere later. */
  get #openFolder(): string | null {
    return this.#workspace.real ?? this.#workspace.root
  }

  /** Resolve in the parent: installed plugins never get a shell-root setter. */
  setShellWorkspaceResolver(resolve: (scope: ScopeQuery) => Promise<WorkspaceAdmission | undefined>): void {
    this.#shellWorkspaceResolver = resolve
    this.#kernel.setShellWorkspaceResolver(resolve)
  }

  async #shellScope(scope: ScopeQuery, verified?: WorkspaceAdmission): Promise<ScopeQuery> {
    return Object.freeze(admittedScope(scope, verified ?? await this.#shellWorkspaceResolver(scope)))
  }

  setBrowserResolver(resolve: (scope: ScopeQuery) => string | undefined): void {
    this.#browserResolver = resolve
    this.#kernel.setBrowserResolver(resolve)
  }

  async toolRefusal(id: ContributionId, scope: ScopeQuery): Promise<string | null> {
    const proc = this.#processFor(id)
    return proc ? this.#projectRefusalFor(proc, toolWorkspaceFor(scope)?.scope ?? await this.#shellScope(scope)) : null
  }

  async invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult> {
    if (this.#ownsInProcess(id)) return this.#kernel.invokeTool(id, args, scope)
    const proc = this.#processFor(id)
    if (!proc) return { ok: false, error: `No tool is registered with id ${String(id)}` }
    const checkout = toolWorkspaceFor(scope) ?? await admitToolWorkspace(scope, this.#shellWorkspaceResolver)
    scope = checkout.scope
    const refused = await this.#projectRefusalFor(proc, scope)
    if (refused) return { ok: false, error: refused }
    // A step that waits for a person is decided here, by the host, before the
    // plugin's process hears of it; the process runs it only with this say.
    const tool = proc.contributions.find((entry): entry is Extract<CapabilityContribution, { kind: 'tool' }> =>
      entry.kind === 'tool' && String(entry.id) === String(id))
    let consent: UpstreamConsent | undefined = tool && toolIsGated(tool) ? takeUpstreamConsent() ?? undefined : undefined
    if (tool && toolIsGated(tool) && !consent) {
      const member = [...this.#members.values()].find((candidate) => candidate.proc === proc)
      const signal = toolCallSignal(), waiting = toolCallWaiting()
      const question = toolConsentQuestion({
        plugin: member?.id ?? String(tool.owner),
        pluginName: member?.identity?.name ?? member?.id ?? String(tool.owner),
        actions: member?.actions ?? [],
        tool,
        args,
        scope,
        now: Date.now(),
        ...(signal ? { signal } : {}),
        ...(waiting ? { waiting } : {}),
      })
      if ('refused' in question) return { ok: false, error: question.refused }
      const answer = await decideConsent({ ...question, recheck: checkout.recheck })
      const decided = upstreamFrom(question, answer)
      if (!decided) return { ok: false, error: answer.reason ?? 'Refused.' }
      // A yes that came after its call was gone runs nothing: nobody is waiting for the step.
      if (signal?.aborted) return { ok: false, error: CONSENT_WITHDRAWN }
      consent = decided
    }
    const calledBy = callingPlugin()
    if (calledBy) {
      // A step may have waited on a person, and the plugin been replaced meanwhile: the copy that runs is one the yes covers.
      const own = [...this.#members.values()].find((candidate) => candidate.proc === proc)
      const gone = own ? await this.#callRefusal(calledBy, own.id, shownPluginName(own.id, own.identity?.name ?? own.id)) : CALLER_GONE_REFUSAL
      if (gone) return { ok: false, error: gone }
    }
    try {
      const profile = this.#browserResolver(scope)
      return await proc.call('tool/invoke', {
        id: proc.strip(id),
        args,
        scope,
        ...(profile ? { browser: { invocation: 'pending-parent-lease', profile } } : {}),
        ...(consent ? { consent } : {}),
        ...(calledBy ? { calledBy: calledBy.id } : {}),
      }, { registrationId: id, checkoutCurrent: checkout.recheck })
    } catch (error) {
      // The failure is the answer: the turn goes on, told plainly why.
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * Built-ins first, then every installed plugin's matching hooks, ordered by
   * priority across processes exactly as they are ordered within one, each run
   * in its own plugin's proc. A deny takes precedence over any ask.
   */
  async runHooks(invocation: HookInvocation): Promise<HookCheck> {
    const own = await this.#kernel.runHooks(invocation)
    if (own.decision === 'deny') return own
    const asks: HookAsk[] = own.decision === 'ask'
      ? [...(own.asks ?? (own.hook ? [{ hook: own.hook, reason: own.reason }] : []))] : []
    const query = invocation.scope ? canonicalScopeQuery(invocation.scope) : undefined
    const matching = [...this.#members.values()]
      .flatMap((member) => (member.enabled && member.proc ? member.proc.contributions : [])
        .filter((entry): entry is Extract<CapabilityContribution, { kind: 'hook' }> => entry.kind === 'hook')
        .filter((hook) => hook.event === invocation.event)
        .filter((hook) => !hook.match || (invocation.toolName !== undefined && hook.match.includes(invocation.toolName)))
        .filter((hook) => !query || scopeApplies(hook.scope, query))
        .map((hook) => ({ hook, member, proc: member.proc! })))
    // A stable sort: equal priorities keep install order, then registration order.
    matching.sort((a, b) => a.hook.priority - b.hook.priority)
    // Admitted here, as a tool call's scope is: the process works where it is told.
    if (matching.length > 0) invocation = { ...invocation, scope: toolWorkspaceFor(invocation.scope)?.scope ?? await this.#shellScope(invocation.scope ?? {}) }
    for (const { hook, member, proc } of matching) {
      try {
        const { failure, ...verdict } = await proc.call('hooks/runOne', { id: proc.strip(hook.id), invocation }, { registrationId: hook.id })
        if (typeof failure === 'string') {
          this.#logger.warn?.('plugin hook failed', {
            plugin: member.id, hook: hook.id, event: hook.event, error: boundHookFailure(failure),
          })
        }
        if (verdict.decision === 'deny') return { decision: 'deny', reason: verdict.reason }
        if (verdict.decision === 'ask') asks.push({ reason: verdict.reason, hook })
      } catch (error) {
        // Fail closed: a review that could not run must not read as approval.
        const message = 'plugin hook request failed'
        const details = { plugin: member.id, hook: hook.id, event: hook.event, error: failureText(error) }
        this.#logger.warn?.(message, details)
        remember(member.log, JSON.stringify({ level: 'warn', message, details }))
        return { decision: 'deny', reason: hookFailureReason(member.id, hook.event) }
      }
    }
    const [first] = asks
    return first ? { decision: 'ask', ...first, ...(asks.length > 1 ? { asks } : {}) } : { decision: 'allow' }
  }

  /** Every installed plugin that provides context is asked at once; the answers keep install order. */
  async resolveContext(query: ScopeQuery): Promise<readonly { label: string; text: string }[]> {
    const own = await this.#kernel.resolveContext(query)
    query = await this.#shellScope(query)
    const providers = [...this.#members.values()].filter((member) =>
      member.enabled && member.proc?.contributions.some((entry) => entry.kind === 'context'))
    const answers = await Promise.all(providers.map(async (member) => {
      try {
        const profile = this.#browserResolver(query)
        return await member.proc!.call('context/resolve', { query, ...(profile ? { browser: { invocation: 'pending-parent-lease', profile } } : {}) })
      } catch {
        return []
      }
    }))
    return [...own, ...answers.flat()]
  }

  async resolveOne(
    id: ContributionId,
    ref: string | undefined,
    scope: ScopeQuery,
  ): Promise<{ label: string; text: string; image?: ContextImage } | null> {
    if (this.#ownsInProcess(id)) return this.#kernel.resolveOne(id, ref, scope)
    const proc = this.#processFor(id)
    if (!proc) return null
    scope = await this.#shellScope(scope)
    const profile = this.#browserResolver(scope)
    return proc.call('context/resolveOne', {
      id: proc.strip(id), ...(ref === undefined ? {} : { ref }), scope,
      ...(profile ? { browser: { invocation: 'pending-parent-lease', profile } } : {}),
    })
  }

  async suggest(id: ContributionId, query: string, scope: ScopeQuery, verified?: WorkspaceAdmission): Promise<readonly ContextSuggestion[] | null> {
    if (this.#ownsInProcess(id)) return this.#kernel.suggest(id, query, scope, verified)
    const proc = this.#processFor(id)
    if (!proc) return null
    scope = await this.#shellScope(scope, verified)
    if (!proc.canSuggest(id, scope)) return null
    const profile = this.#browserResolver(scope)
    return await proc.call('context/suggest', {
      id: proc.strip(id), query, scope,
      ...(profile ? { browser: { invocation: 'pending-parent-lease', profile } } : {}),
    })
  }

  subscribe(listener: (event: ExtensionEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  // -------------------------------------------------------- ExtensionHost

  /** Turning an installed plugin off stops its proc; turning it on starts a fresh one. */
  async setEnabled(pluginId: string, enabled: boolean): Promise<void> {
    if (this.#kernelPluginIds().has(pluginId)) return this.#kernel.setEnabled(pluginId, enabled)
    const member = this.#members.get(pluginId)
    if (!member) return
    if (member.uninstalling) throw new Error(`${member.identity?.name ?? pluginId} is being uninstalled.`)
    return this.#serially(pluginId, () => this.#setEnabled(member, enabled))
  }

  /**
   * Asks again whether plugins that name proposed APIs may run: built-ins
   * through the kernel, and each installed plugin that is on and last started
   * under the other answer by starting it over, which either starts it or
   * lists it as refused. A plugin whose answer is unchanged, or that names
   * none, is not touched, so asking with nothing changed starts nothing over.
   */
  async reconsiderProposedApis(): Promise<void> {
    const changed = (member: Member): boolean =>
      member.enabled && !member.uninstalling && this.#members.get(member.id) === member &&
      Boolean(member.proposedApi?.length) && member.proposalsAllowed !== this.#proposalsAllowed()
    // A slow built-in disposal cannot delay withdrawal of an installed provider.
    await Promise.all([
      this.#kernel.reconsiderProposedApis(),
      ...[...this.#members.values()].filter(changed).map(member => this.#serially(member.id, async () => {
        if (changed(member)) await this.#start(member)
      })),
    ])
  }

  #proposalsAllowed(): boolean {
    return this.#options.proposedApiAllowed?.() ?? false
  }

  async #setEnabled(member: Member, enabled: boolean): Promise<void> {
    if (member.uninstalling || this.#members.get(member.id) !== member) {
      throw new Error(`${member.identity?.name ?? member.id} is being uninstalled.`)
    }
    if (!enabled) {
      member.enabled = false
      member.problem = null
      await this.#stop(member)
      this.#emit({ type: 'plugin/updated', plugin: this.#describe(member) })
      return
    }
    if (member.enabled && member.proc && !member.proc.failed && !member.proc.problem) return
    member.enabled = true
    await this.#start(member)
  }

  /** Kept by the host and replayed into every restart of that plugin's proc. */
  async reconfigure(pluginId: string, config: Readonly<Record<string, unknown>>): Promise<void> {
    if (this.#kernelPluginIds().has(pluginId)) return this.#kernel.reconfigure(pluginId, config)
    const member = this.#members.get(pluginId)
    if (!member) return
    member.config = config
    if (member.proc) await member.proc.reconfigure(config)
  }

  #commandMember(name: string, owner?: string) {
    return [...this.#members.values()].find(member => member.enabled && member.proc?.contributions.some(
      entry => entry.kind === 'command' && entry.name === name && (owner === undefined || String(entry.owner) === owner),
    ))
  }

  commandFor(name: string, scope: ScopeQuery, owner?: string): CommandContribution | undefined {
    const own = this.#kernel.list('command', scope).find(entry => entry.name === name && (owner === undefined || String(entry.owner) === owner))
    return own ?? this.#commandMember(name, owner)?.proc?.contributions.find(
      (entry): entry is CommandContribution => entry.kind === 'command' && entry.name === name && scopeApplies(entry.scope, canonicalScopeQuery(scope)),
    )
  }

  async runCommand(
    name: string,
    argument: string,
    scope: ScopeQuery,
    owner?: string,
    expected?: CommandContribution,
  ): Promise<boolean> {
    // Read before anything is awaited: the folder that is open as the command starts is the one a yes was given for. One given
    // in a conversation works in that conversation's own.
    const open = this.#openFolder
    if (!this.commandFor(name, scope, owner)) return false
    const { workspaceRoot, noPlace } = scope.sessionId === undefined ? {} as ScopeQuery : await this.#shellScope(scope)
    // One in a conversation without a folder runs too, and is told why there is none if it asks for it.
    if (noPlace !== undefined) scope = { ...scope, noPlace }
    const folder = noPlace === undefined ? workspaceRoot ?? open : null
    if (await this.#kernel.runCommand(name, argument, scope, owner, expected, folder)) return true
    const proc = this.#commandMember(name, owner)?.proc
    if (!proc) return false
    const command = proc.contributions.find(entry => entry.kind === 'command' && entry.name === name
      && scopeApplies(entry.scope, canonicalScopeQuery(scope)))
    if (!command || (expected && command.id !== expected.id)) return false
    const profile = this.#browserResolver(scope)
    try {
      const { handled } = await proc.call('command/run', {
        name, argument, scope, folder, registrationId: contributionId(proc.strip(command.id)),
        ...(profile ? { browser: { invocation: 'pending-parent-lease', profile } } : {}),
      }, { registrationId: command.id })
      return handled
    } catch (error) {
      if (!proc.alive || !proc.owns(command.id) || toolCallSignal()?.aborted) return false
      throw error
    }
  }

  /**
   * Where an agent's pages open. Every side is told: built-ins run here,
   * installed plugins run in their own processes, and none may disagree about
   * which browser they are driving.
   */
  setBrowserSettings(settings: BrowserSettings): void {
    this.#kernel.setBrowserSettings(settings)
    this.#browserSettings = {
      placement: settings.placement,
      ...(settings.binary === undefined ? {} : { binary: settings.binary }),
      ...(settings.keepProfile === undefined ? {} : { keepProfile: settings.keepProfile }),
      ...(settings.profileDir === undefined ? {} : { profileDir: settings.profileDir }),
    }
    for (const proc of this.#processes()) proc.setBrowserSettings(this.#browserSettings)
  }

  /**
   * The editor plane, to every side.
   *
   * Built-ins run in this proc and reach it through the module-level
   * engine; installed plugins reach it by forwarding. Told separately for the
   * same reason browser settings are: none may disagree about which plane
   * they are driving.
   */
  setEditorEngine(engine: EditorEngine | null): void {
    setEditorEngine(engine)
    this.#engines.editor = engine
    for (const proc of this.#processes()) proc.setEditorEngine(engine)
  }

  /** The team plane, to every side — the editor plane's reasoning, verbatim. */
  setTeamEngine(engine: TeamEngine | null): void {
    setTeamEngine(engine)
    this.#engines.team = engine
    for (const proc of this.#processes()) proc.setTeamEngine(engine)
  }

  /** The forge plane, to every side, for the same reason. */
  setForgeEngine(engine: ForgeEngine | null): void {
    setForgeEngine(engine)
    this.#engines.forge = engine
    for (const proc of this.#processes()) proc.setForgeEngine(engine)
  }

  /** The agents plane (`ctx.agents`), to every side, for the same reason. */
  setAgentsEngine(engine: AgentsEngine | null): void {
    setAgentsEngine(engine)
    this.#engines.agents = engine
    for (const proc of this.#processes()) proc.setAgentsEngine(engine)
  }

  setWorkspace(state: { root: string | null; branch: string | null; real?: string; admitted?: readonly string[] }): void {
    this.#workspace = state
    this.#kernel.setWorkspace(state)
    for (const proc of this.#processes()) {
      if (proc.alive) void proc.call('workspace/set', state).catch(() => {})
    }
  }

  /**
   * Read in the installer proc: nothing from the package is imported. That
   * proc runs no plugins, so whether one with this id is already installed,
   * and would be replaced, is the host's to answer from its own inventory.
   */
  async inspectPlugin(specifier: string, options: { readonly index?: string | null; readonly projectPlugin?: string; readonly gitCommit?: string } = {}): Promise<InspectedPlugin & { readonly review: string; readonly refused?: string; readonly replaces?: PluginReplaces }> {
    const read = await this.#inspectResolved(await this.#resolveIndexed(specifier, options.index), options.gitCommit)
    const { baselineDigest, update, calls: _calls, offers: _offers, ...inspected } = read
    // An update lists only what changes against the manifest agreed to. An
    // installed copy that is not that manifest is no baseline, so the dialog
    // shows every grant instead, as for a first install.
    const agreed = update !== undefined && baselineDigest !== undefined
      && (await this.#consent.entry(inspected.id).catch(() => undefined))?.manifest === baselineDigest
    const refused = await this.#installRefusal(inspected, options.projectPlugin)
    return {
      ...inspected,
      ...await this.#reviewCalls(read, agreed ? update : undefined),
      alreadyInstalled: await this.#inPlace(inspected.id),
      ...(refused ? { refused } : {}),
    }
  }

  /**
   * Where the installed copy of this id came from, when that is another place
   * than this package or was not recorded: what the installed one saved, and
   * the secrets stored for it, are kept by its id, so this one takes them over.
   */
  async #replacesAnother(inspected: InspectedPlugin): Promise<PluginReplaces | null> {
    const member = this.#members.get(inspected.id)
    const source = member && (await readInstalledForReview(inspected.id, this.#root))?.source
    if (!member || !source) return null
    if (pluginSourceKey(source) === pluginSourceKey(inspected.source)) {
      // One path, and maybe not one folder: a link can lead elsewhere than it did at the install.
      const real = await ledElsewhere(member.directory, inspected.source)
      return real === null ? null : { source: { kind: 'local', path: real } }
    }
    // A copy with no record of its source knows only the folder it is in.
    return source.kind === 'local' && source.path === member.directory ? {} : { source }
  }

  /** Whether a plugin is installed with its folder where it was put. One whose folder went is still listed, and is no copy. */
  async #inPlace(id: string): Promise<boolean> {
    const member = this.#members.get(id)
    return member !== undefined && await lstat(member.directory).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT')
  }

  /**
   * Whether a copy of this package, from this place, is on disk with none in
   * the installed one's place: an update that was cut short left it. What the
   * plugin kept is then still its own, where an uninstall would have taken
   * both the copy and the data (`uninstall` in the installer). `last` is the
   * record of the last yes: where that was for another place, the copy is one
   * that a package from there replaced, and what is kept is that one's.
   */
  async #cutShort({ id, source }: InspectedPlugin, last: ConsentEntry | undefined): Promise<boolean> {
    const copy = await copyOnDisk(id, this.#root)
    return copy !== null && last?.source === await placeOf(source) && pluginSourceKey(await recordedSource(copy)) === pluginSourceKey(source) && await ledElsewhere(copy, source) === null
  }

  /**
   * Why a package is not installed here, said before anything is copied:
   * what it needs of this computer, and — for an Install a project's row
   * started — whether it is that row's plugin, in the version range and the
   * pinned build the project names for it.
   */
  async #installRefusal(inspected: InspectedPlugin, projectPlugin: string | undefined): Promise<string | null> {
    const unmet = requirementsRefusal(inspected.name, inspected.requires)
    if (unmet) return `${unmet} Nothing was installed.`
    if (projectPlugin === undefined) return null
    const root = this.#workspace.root
    if (root === null) return 'No project is open, so there is nothing to install it for.'
    return projectInstallRefusal(root, projectPlugin, inspected)
  }

  /**
   * The installer copies the package into place; the host records the
   * manifest the person agreed to, then starts the plugin in a proc of its
   * own. An older version's proc is stopped first.
   *
   * `manifestDigest` is the digest `inspectPlugin` reported for the manifest
   * the person was shown. The install is refused unless the copy it makes
   * has exactly that manifest, and that digest, not the copy's, is what the
   * consent record keeps.
   *
   * `packageDigest` is the digest `inspectPlugin` reported for the whole
   * package shown, where it reported one. A git source is also held to the
   * commit shown, fetched by its SHA even if the tag moves. `review` is the
   * id of the review the person answered: without it no call to another
   * plugin is agreed to, and no copy from another place is replaced. With it
   * the package is held to the digest of the one shown there as well.
   * `stillShown` throws when what else the host said in that review has
   * changed. It is asked last, before anything stops.
   */
  async installPlugin(
    specifier: string,
    manifestDigest: string,
    options: { readonly index?: string | null; readonly projectPlugin?: string; readonly packageDigest?: string; readonly gitCommit?: string; readonly review?: string; readonly stillShown?: () => Promise<void> } = {},
  ): Promise<string> {
    // An older version of the same plugin stops before its files are
    // replaced: a process left running through the install could rewrite the
    // new manifest before the host records it. The id comes from inspecting
    // the package, which runs none of its code.
    const resolved = await this.#resolveIndexed(specifier, options.index)
    const gitCommit = options.gitCommit
    if (isGitSpecifier(resolved.specifier) && gitCommit === undefined) {
      throw new Error('Read this git source again before installing so the reviewed commit can be used.')
    }
    const reviewed = options.review === undefined ? undefined : this.#reviews.get(options.review)?.digest
    const shown = reviewed ?? options.packageDigest
    const changed = (what: string, id: string): Error => new Error(
      `The ${what} of ${id} changed after it was shown to you, so nothing was installed. Read it again before installing.`,
    )
    if (shown !== undefined && resolved.packageDigest !== undefined && shown !== resolved.packageDigest) {
      throw changed('package', resolved.id ?? specifier)
    }
    const inspected = await this.#inspectResolved(resolved, gitCommit)
    if (inspected.manifestDigest !== manifestDigest) throw changed('manifest', inspected.id)
    if ([reviewed, options.packageDigest].some((digest) => digest !== undefined && digest !== inspected.packageDigest)) throw changed('package', inspected.id)
    // Asked again here, not only when it was shown: the computer, or the project's file, may have changed since.
    const refused = await this.#installRefusal(inspected, options.projectPlugin)
    if (refused) throw new Error(refused)
    if (this.#members.get(inspected.id)?.uninstalling) {
      throw new Error(`${inspected.name} is being uninstalled; install it again once that is done.`)
    }
    const packageDigest = resolved.packageDigest ?? shown ?? (options.projectPlugin !== undefined ? inspected.packageDigest : undefined)
    return this.#serially(inspected.id, () => this.#install(inspected, resolved.specifier, {
      ...(packageDigest ? { packageDigest } : {}),
      ...(gitCommit !== undefined ? { gitCommit } : {}),
      ...(resolved.index ? { index: resolved.index } : {}),
    }, options))
  }

  async #install(
    inspected: InspectedPlugin, specifier: string,
    held: { readonly packageDigest?: string; readonly index?: string; readonly gitCommit?: string },
    { review, stillShown }: { readonly review?: string; readonly stillShown?: () => Promise<void> },
  ): Promise<string> {
    const { id, name, manifestDigest: shownManifest } = inspected
    const existing = this.#members.get(id)
    if (existing?.uninstalling) throw new Error(`${name} is being uninstalled; install it again once that is done.`)
    // In this plugin's turn, and before anything stops: a plugin replaced while this one waited counts as changed.
    const agreed = await this.#agreedCalls(inspected, review)
    await stillShown?.()
    if (existing) await this.#stop(existing)
    // The record is written before the copy replaces anything. A record that
    // cannot be written then leaves the installed version's files as they
    // were, and a copy that fails puts the earlier entry back, so the version
    // that was running still matches what the person agreed to for it.
    // The whole entry, so a failed install puts back the copy kept for rollback's digest as well.
    let previous: ConsentEntry | undefined
    const directory = join(this.#root, id)
    let replaced: string | null
    try {
      replaced = await folderMark(directory)
      previous = await this.#consent.entry(id)
      // A plugin that is not installed starts with nothing kept: what an uninstall left behind is another package's,
      // and so is what is there with the plugin's folder gone, though it is still listed or its yes still recorded.
      if (!await this.#inPlace(id) && !await this.#cutShort(inspected, previous)) await this.#clearStore(id)
      await this.#consent.record(id, shownManifest, agreed.bound)
    } catch (error) {
      if (existing?.enabled) await this.#start(existing)
      throw error
    }
    try {
      const installed = await this.#installer.call('plugin/install', { specifier, manifestDigest: shownManifest, source: inspected.source, ...held })
      if (installed.id !== id) throw new Error(`The package installed as ${JSON.stringify(installed.id)}, not ${JSON.stringify(id)}.`)
    } catch (error) {
      // What is on disk says whether it happened: the installer may have ended, or run out of time, in the clean-up after.
      const now = await folderMark(directory).catch(() => null)
      const done = now !== null && now !== replaced && await readInstalledManifest(directory).then(({ bytes }) => manifestDigest(bytes) === shownManifest, () => false)
      if (!done) {
        // The install did not happen, so the version that was running comes back.
        await this.#consent.put(id, previous).catch((restoreError: unknown) =>
          this.#logger.error?.('the plugin consent record could not be put back', { plugin: id, error: String(restoreError) }),
        )
        if (existing?.enabled) await this.#start(existing)
        throw error
      }
      this.#logger.warn?.('the installer did not finish cleaning up after an install', { plugin: id, error: String(error) })
    }
    if (review !== undefined) this.#reviews.delete(review)
    // The plugins the review named as calling this one: their yes covers this copy as well now.
    for (const [caller, copy] of agreed.callers) {
      await this.#consent.bindCall(caller, id, { source: agreed.bound.source, manifest: shownManifest }, copy).catch((error: unknown) =>
        this.#logger.error?.('a yes to call this plugin could not be recorded, so those calls stay refused', { plugin: id, caller, error: String(error) }),
      )
    }
    const member = this.#members.get(id) ?? { id, directory, proc: null, enabled: true, problem: null, config: this.#installedPluginConfig(id), identity: null, configSchema: null, permissions: null, uninstalling: false, generation: 0, app: null, log: [], lastExit: null, actions: [] }
    this.#members.set(id, member)
    if (member !== existing && existing) await this.#stop(existing)
    member.directory = directory
    member.enabled = true
    member.problem = null
    await this.#start(member)
    return id
  }

  /**
   * The open project's `.harnessdesk/plugins.json`, each plugin it names
   * stood against what is installed here; null with no project open.
   */
  async projectPlugins(): Promise<ProjectPlugins | null> {
    const root = this.#workspace.root
    if (root === null) return null
    return standProjectPlugins(root, (id) => this.#factsOf(id))
  }

  /**
   * Pins the installed copy of `pluginId` in the open project: its version
   * range, build digest and source, the entry's settings kept. Answers
   * the project as it then stands.
   */
  async pinToProject(pluginId: string): Promise<ProjectPlugins> {
    const root = this.#workspace.root
    if (root === null) throw new Error('No project is open to pin it in.')
    if (this.#kernelPluginIds().has(pluginId)) throw new Error('A built-in plugin is part of HarnessDesk; there is nothing to pin.')
    await this.#serially(pluginId, async () => {
      const member = this.#members.get(pluginId)
      if (!member) throw new Error(`${pluginId} is not installed.`)
      const { package: pkg, bytes } = await readInstalledManifest(member.directory)
      // Keep the manifest, consent and package record together through an update or rollback.
      if (pkg.manifest.id !== pluginId || !(await this.#consent.matches(pluginId, bytes))) throw new Error(MANIFEST_CHANGED)
      const installed = await readInstallRecord(pluginId, this.#root)
      await pinProjectPlugin(root, pluginId, {
        ...(pkg.manifest.version !== undefined ? { version: pkg.manifest.version } : {}),
        digest: manifestDigest(bytes),
        ...(installed.digest !== undefined ? { packageDigest: installed.digest } : {}),
        source: pkg.manifest.source ?? { kind: 'local', path: member.directory },
      })
    })
    return standProjectPlugins(root, (id) => this.#factsOf(id))
  }

  /** What a project is held against for `id`: a built-in, the copy that last started, or the copy on disk. */
  async #factsOf(id: string): Promise<InstalledPluginFacts | undefined> {
    const own = this.#kernel.plugins().find((plugin) => plugin.identity.id === id)
    if (own) return { builtin: true, ...(own.configSchema ? { configSchema: own.configSchema } : {}) }
    const member = this.#members.get(id)
    if (!member) return undefined
    if (member.facts) return member.facts
    try {
      const { package: pkg, bytes } = await readInstalledManifest(member.directory)
      const installed = await readInstallRecord(id, this.#root).catch(() => undefined)
      return installedFacts(pkg.manifest, bytes, installed?.digest)
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Why the project an admitted call runs in refuses the installed plugin a process runs, or null. */
  async #projectRefusalFor(proc: PluginHostProcess, scope: ScopeQuery): Promise<string | null> {
    const member = [...this.#members.values()].find((candidate) => candidate.proc === proc)
    if (!member) return null
    // The project's own file says what it refuses, and a call without a folder is in no project.
    if (scope.noPlace !== undefined) return null
    const lease = scope.workspaceRoot === undefined ? undefined : { root: scope.workspaceRoot, enterCheckout: scope.enterCheckout === true }
    return projectRefusal(proc.projectRootFor(lease), member.id, member.facts)
  }

  /**
   * The reload door, for `harnessdesk plugin dev`: loads the plugin the
   * person installed by path from `folder` again, from that folder.
   *
   * It reaches only a plugin whose recorded folder has the same real path as
   * `folder`, so a link cannot point it at another, and never one installed
   * from npm or built in. It never installs, never turns on a plugin that is
   * off and never changes what one may do: the folder's manifest has to be
   * the one the person agreed to, byte for byte, or nothing is loaded and the
   * window asks them with the install dialog (`plugin/review`).
   *
   * The new copy is made and checked while the old code runs on; only then
   * is the old process stopped, the copy moved in and a new one started. A
   * call under way when it stops fails as at any stop, and a job ends as at
   * any stop. A copy that is refused leaves the old code running. A copy
   * whose code does not start leaves the plugin stopped, with the reason on
   * its page, until a later save loads one that does: the old code is not
   * kept running behind a failure, which would hide it.
   */
  async reloadPlugin(folder: string, fingerprint: string): Promise<PluginReloadResult> {
    const notInstalled: PluginReloadResult = {
      outcome: 'notInstalled', plugin: null,
      message: 'No plugin on this desk was installed from this folder. Install it once from Customize › Plugins › Add plugin; saves reload it from then on.',
    }
    const real = await realpath(folder).catch(() => null)
    if (!real) return notInstalled
    const reached: Member[] = []
    const unproven: Member[] = []
    for (const member of this.#members.values()) {
      const from = await installedFrom(member.directory)
      if (!from) continue
      const match = await sourceMatch(from, real)
      if (match === 'same') reached.push(member)
      else if (match === 'unproven') unproven.push(member)
    }
    if (reached.length === 0 && unproven.length > 0) {
      return this.#reloadRefused(unproven[0]!, 'it was installed before HarnessDesk recorded which folder a plugin came from. Install it again from this folder once, in Customize › Plugins, and saves reload it from then on')
    }
    if (reached.length === 0) return notInstalled
    // Read as an install reads it, importing nothing.
    let inspected: Awaited<ReturnType<typeof inspectPackage>>
    try {
      inspected = await inspectPackage(real)
    } catch (error) {
      const member = reached[0]!
      return this.#reloadRefused(member, `its manifest could not be read: ${error instanceof Error ? error.message : String(error)}`)
    }
    const member = reached.find((one) => one.id === inspected.manifest.id) ?? reached[0]!
    if (member.uninstalling) return this.#reloadRefused(member, 'it is being uninstalled')
    return this.#serially(member.id, () => this.#reload(member, real, inspected.manifest.id, inspected.manifestDigest, fingerprint))
  }

  async #reload(member: Member, real: string, manifestId: string, digest: string, fingerprint: string): Promise<PluginReloadResult> {
    const name = member.identity?.name ?? member.id
    const plugin = { id: member.id, name }
    if (member.uninstalling || this.#members.get(member.id) !== member) return this.#reloadRefused(member, 'it is being uninstalled')
    if (this.#kernelPluginIds().has(member.id)) {
      return this.#reloadRefused(member, 'HarnessDesk now ships a plugin with the same id, so the installed copy stays off')
    }
    if (!member.enabled) {
      return { outcome: 'refused', plugin, message: `${name} is off, so nothing was loaded. Turn it on in Customize › Plugins to reload it.` }
    }
    // Read again in the queue: an install from another folder that went
    // ahead of this reload is the person's later word, and stands.
    const from = await installedFrom(member.directory)
    if (!from) return this.#reloadRefused(member, 'where it was installed from is no longer recorded')
    if (await sourceMatch(from, real) !== 'same') {
      return this.#reloadRefused(member, 'it was installed again from another folder while this save was read')
    }
    if (manifestId !== member.id || !(await this.#consent.agreedTo(member.id, digest).catch(() => false))) {
      this.#emit({ type: 'plugin/review', pluginId: member.id, name, source: real, manifestDigest: digest })
      return {
        outcome: 'review', plugin,
        message: `${name}: its manifest changed, so nothing was loaded. HarnessDesk is showing what it now asks for; the new code loads once you agree there.`,
      }
    }
    let staged
    try {
      staged = await stageReload(this.#root, member.id, { path: from.path, real }, digest, fingerprint)
    } catch (error) {
      if (error instanceof FolderMovedError) return { outcome: 'moved', plugin, message: error.message }
      return this.#reloadRefused(member, error instanceof Error ? error.message : String(error))
    }
    if (member.uninstalling || !member.enabled || this.#members.get(member.id) !== member) {
      await staged.discard()
      return this.#reloadRefused(member, 'it was turned off or uninstalled while it was copied')
    }
    // The old process stops before its files are replaced, as at an install:
    // one left running could rewrite the new copy before it starts.
    await this.#stop(member)
    try {
      await staged.commit()
    } catch (error) {
      await staged.discard()
      await this.#start(member)
      return this.#reloadRefused(member, `the new copy could not be moved in (${error instanceof Error ? error.message : String(error)}), so the copy that was running was started again`)
    }
    remember(member.log, `${new Date().toISOString()} Reloaded from ${real} by the command line.`)
    member.problem = null
    await this.#start(member)
    const now = this.#describe(member)
    if (now.state.type === 'failed') {
      return {
        outcome: 'failed', plugin,
        message: `${name}: the new code did not start. ${sentence(now.state.message)} It stays stopped, with this reason on its page, until a save loads code that starts.`,
      }
    }
    return { outcome: 'reloaded', plugin, message: `${name}: reloaded.` }
  }

  #reloadRefused(member: Member, why: string): PluginReloadResult {
    const name = member.identity?.name ?? member.id
    return { outcome: 'refused', plugin: { id: member.id, name }, message: `${name} was not reloaded: ${why}.` }
  }

  /**
   * Removes an installed plugin's copy from disk.
   *
   * The check is "is there a copy on disk", not "is this id also a built-in".
   * They come apart in exactly the case `#start` switches off: a plugin
   * installed from the examples before it shipped as part of the app leaves a
   * copy behind under the same id, and refusing to remove it because a
   * built-in now answers to that id left the only thing that resolves the
   * situation permanently disabled.
   */
  async uninstallPlugin(pluginId: string, options: { readonly expectNoData?: boolean } = {}): Promise<PluginUninstalled> {
    const member = this.#members.get(pluginId)
    if (!member) {
      throw new Error('Built-in plugins are part of HarnessDesk and cannot be uninstalled.')
    }
    if (member.uninstalling) throw new Error(`${member.identity?.name ?? pluginId} is already being uninstalled.`)
    // Marked at once, so a switch flipped or an install made from here on is
    // refused rather than queued behind the removal; one already under way
    // finishes first, and nothing it starts outlives what follows.
    member.uninstalling = true
    return this.#serially(pluginId, () => this.#uninstall(member, options.expectNoData === true))
  }

  /** `expectNoData`: the person was asked without a word about saved data, so there must be none. */
  async #uninstall(member: Member, expectNoData: boolean): Promise<PluginUninstalled> {
    const pluginId = member.id, enabled = member.enabled
    // Off first, so nothing restarts it while its files go.
    member.enabled = false
    await this.#stop(member)
    // Asked once it was told to stop. What a process that will not end still sends is its own, and goes with the rest.
    const kept = expectNoData ? await this.pluginDataKept(pluginId) : false
    if (kept !== false) {
      member.uninstalling = false
      member.enabled = enabled
      if (enabled) await this.#start(member)
      const name = shownPluginName(pluginId, member.identity?.name ?? pluginId)
      throw new Error(kept
        ? `${name} saved data in HarnessDesk after you were asked, so it was not uninstalled. Uninstall it again to delete that data too.`
        : `HarnessDesk can no longer tell whether ${name} saved data, so it was not uninstalled. Uninstall it again to delete any data too.`)
    }
    try {
      await this.#installer.call('plugin/uninstall', { pluginId })
    } catch (error) {
      // With no copy left in its place it is done, whatever the installer could not finish after that.
      if (await copyOnDisk(pluginId, this.#root).catch(() => pluginId) !== null) {
        member.uninstalling = false
        member.problem = `It could not be removed: ${error instanceof Error ? error.message : String(error)}`
        this.#emit({ type: 'plugin/updated', plugin: this.#describe(member) })
        throw error
      }
      this.#logger.warn?.('the installer did not finish cleaning up after an uninstall', { plugin: pluginId, error: String(error) })
    }
    // The files are gone, so the plugin is too, whatever happens to its
    // entry in the record. One left behind grants nothing new: a later install
    // of the same id writes its own before it copies anything.
    this.#members.delete(pluginId)
    this.#retireLines(pluginId)
    this.#emit({ type: 'plugin/removed', instanceId: installedInstanceId(pluginId) })
    await this.#consent.forget(pluginId).catch((error: unknown) =>
      this.#logger.error?.('the plugin consent record could not forget an uninstalled plugin', { plugin: pluginId, error: String(error) }),
    )
    // What it kept in `ctx.store` goes with it: a package installed later
    // under the same id may be another's. That install tries again when this
    // fails, and the person is told that it is still there.
    try {
      await this.#clearStore(pluginId)
      return {}
    } catch (error) {
      this.#logger.error?.('the data an uninstalled plugin kept could not be removed', { plugin: pluginId, error: String(error) })
      return { dataLeft: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * Whether uninstalling a plugin would delete data it kept, in any project;
   * null when that cannot be told. False for a copy a built-in of the same id
   * superseded: what is kept there is the built-in's now, and stays.
   */
  async pluginDataKept(pluginId: string): Promise<boolean | null> {
    return this.#builtinHas(pluginId) ? false : pluginStoreHolds(pluginId)
  }

  #builtinHas(pluginId: string): boolean {
    return this.#kernel.plugins().some((plugin) => plugin.identity.id === pluginId)
  }

  /** Forgets what an installed plugin kept. A built-in of the same id, which superseded it, keeps what it holds there now. */
  async #clearStore(pluginId: string): Promise<void> {
    if (!this.#builtinHas(pluginId)) await clearPluginStore(pluginId)
  }

  // ------------------------------------------------- updates, rollback and the index

  /** The plugin index as last read in this run. */
  #index: { url: string | null; entries: readonly PluginIndexEntry[]; problem?: string; readAt?: number } = { url: null, entries: [] }
  /** The read of the index under way, which a caller asking meanwhile shares rather than reading again. */
  #indexRead: { readonly url: string; readonly done: Promise<void> } | null = null

  /**
   * The plugin index at `url`, read again when `refresh` is true or when it
   * has not been read at that address in this run. Never on a timer: the
   * window asks when Customize › Plugins opens, on Check for updates and when
   * the person refreshes, and a read already under way answers every caller.
   * The installer process reads it, as it fetches packages.
   */
  async readPluginIndex(url: string | null, refresh = false): Promise<PluginIndexState> {
    if (url === null) {
      this.#indexRead = null
      this.#index = { url: null, entries: [] }
    } else if (this.#indexRead?.url === url) {
      await this.#indexRead.done
    } else if (refresh || this.#index.url !== url || this.#index.readAt === undefined) {
      const read: { readonly url: string; readonly done: Promise<void> } = { url, done: this.#fetchIndex(url, (): boolean => this.#indexRead === read) }
      this.#indexRead = read
      try {
        await read.done
      } finally {
        if (this.#indexRead === read) this.#indexRead = null
      }
    }
    const { problem, readAt } = this.#index
    return { url: this.#index.url, entries: this.#index.entries, ...(problem ? { problem } : {}), ...(readAt !== undefined ? { readAt } : {}) }
  }

  /** Reads the index at `url`, keeping what it read only while `current` says no other address replaced it meanwhile. */
  async #fetchIndex(url: string, current: () => boolean): Promise<void> {
    const readAt = Date.now()
    try {
      const { entries } = await this.#installer.call('plugin/index/fetch', { url })
      if (current()) this.#index = { url, entries, readAt }
    } catch (error) {
      if (current()) this.#index = { url, entries: [], problem: error instanceof Error ? error.message : String(error), readAt }
    }
  }

  /**
   * A specifier as the installer reads it. `index:<id>@<version>` names an
   * entry of the index at `index`: its npm package, or its git commit and
   * folder, held to the digest the index lists for it.
   */
  async #resolveIndexed(specifier: string, index: string | null | undefined): Promise<{
    readonly specifier: string
    readonly packageDigest?: string
    readonly index?: string
    readonly id?: string
  }> {
    const named = parseIndexSpecifier(specifier)
    if (!named) return { specifier }
    if (!index) throw new Error('No plugin index is set, so there is nothing to install from it.')
    const state = await this.readPluginIndex(index)
    if (state.problem) throw new Error(state.problem)
    const entry = state.entries.find((candidate) => candidate.id === named.id && candidate.version === named.version)
    if (!entry) throw new Error(`The plugin index does not list ${named.id} ${named.version}.`)
    if (entry.unavailable) throw new Error(entry.unavailable)
    const source = entry.source
    return {
      specifier: source.kind === 'npm'
        ? source.specifier
        : gitSpecifier({ url: source.url, ref: source.commit, ...(source.directory ? { directory: source.directory } : {}) }),
      packageDigest: entry.digest,
      index,
      id: entry.id,
    }
  }

  /** Inspects in the installer proc; a package from the index must be the plugin the index names. */
  async #inspectResolved(resolved: { readonly specifier: string; readonly packageDigest?: string; readonly id?: string }, gitCommit?: string): Promise<InspectedPlugin> {
    const inspected = await this.#installer.call('plugin/inspect', {
      specifier: resolved.specifier,
      ...(resolved.packageDigest ? { packageDigest: resolved.packageDigest } : {}),
      ...(gitCommit !== undefined ? { gitCommit } : {}),
    })
    if (resolved.id !== undefined && inspected.id !== resolved.id) {
      throw new Error(`The index lists this package as ${resolved.id}, but its manifest names ${inspected.id}, so nothing was installed.`)
    }
    return inspected
  }

  /**
   * Asks the source of each plugin installed from npm, git or the index for
   * something newer, or of one plugin. Installs nothing.
   */
  async checkPluginUpdates(options: { readonly pluginId?: string; readonly index: string | null }): Promise<PluginUpdatesResult> {
    const members = [...this.#members.values()].filter((member) =>
      !member.uninstalling &&
      (options.pluginId === undefined || member.id === options.pluginId) &&
      (member.identity?.source.kind === 'npm' || member.identity?.source.kind === 'git' || member.installed?.fromIndex === true))
    const fromIndex = options.index !== null && members.some((member) => member.installed?.fromIndex)
    // A check asks the index again, as it asks every other source.
    const index = fromIndex ? await this.readPluginIndex(options.index, true) : null
    const updates = members.length === 0 ? [] : await this.#installer.call('plugin/updates', {
      plugins: members.map((member) => member.id),
      index: index && !index.problem ? index.entries : null,
    }, { timeoutMs: PLUGIN_UPDATES_TIMEOUT_MS * (this.#options.requestTimeoutScale ?? 1) })
    return { checkedAt: Date.now(), updates }
  }

  /**
   * Puts back the copy a plugin's last update replaced. The consent record
   * is swapped first, as an install writes it before copying: the copy that
   * comes back is held to the manifest agreed to for it, and the copy it
   * replaces is kept, so a second rollback undoes the first.
   */
  async rollbackPlugin(pluginId: string): Promise<void> {
    const member = this.#members.get(pluginId)
    if (!member) throw new Error('Built-in plugins are part of HarnessDesk and have no earlier copy.')
    if (member.uninstalling) throw new Error(`${member.identity?.name ?? pluginId} is being uninstalled.`)
    return this.#serially(pluginId, () => this.#rollback(member))
  }

  async #rollback(member: Member): Promise<void> {
    const name = member.identity?.name ?? member.id
    const before = await this.#consent.entry(member.id)
    const earlier = rolledBack(before)
    if (!before?.previous || !earlier) throw new Error(`There is no earlier copy of ${name} to go back to.`)
    await this.#stop(member)
    try {
      await this.#consent.put(member.id, earlier)
      await this.#installer.call('plugin/rollback', { pluginId: member.id, expect: before.previous })
    } catch (error) {
      await this.#consent.put(member.id, before).catch((restoreError: unknown) =>
        this.#logger.error?.('the plugin consent record could not be put back', { plugin: member.id, error: String(restoreError) }),
      )
      await this.#start(member)
      throw error
    }
    member.problem = null
    await this.#start(member)
    this.#emit({ type: 'plugin/updated', plugin: this.#describe(member) })
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    await Promise.all([this.#installer.dispose(), ...[...this.#members.values()].map((member) => member.proc?.dispose())])
    await this.#kernel.dispose()
  }

  // ------------------------------------------------------------------ private

  /**
   * Installs, uninstalls and switches of one plugin, one at a time. Each of
   * them awaits the installer or a process, and one that read the member
   * before another's await and acted after it would undo what the other did:
   * an uninstall landing while an install copied files was followed by the
   * install starting the plugin it had just removed.
   */
  async #serially<T>(pluginId: string, work: () => Promise<T>): Promise<T> {
    // Claim the slot before notifying listeners. An idle plugin can stop synchronously.
    const previous = this.#lifecycle.get(pluginId)
    let release!: () => void
    const settled = new Promise<void>(resolve => { release = resolve })
    this.#lifecycle.set(pluginId, settled)
    try {
      if (previous) await previous
      return await work()
    } finally {
      release()
      if (this.#lifecycle.get(pluginId) === settled) this.#lifecycle.delete(pluginId)
    }
  }

  #processes(): PluginHostProcess[] {
    return [...this.#members.values()].flatMap((member) => (member.proc ? [member.proc] : []))
  }

  #installedContributions(): readonly CapabilityContribution[] {
    return [...this.#members.values()].flatMap((member) => (member.enabled && member.proc ? member.proc.contributions : []))
  }

  /** The proc that answers a namespaced id, by the prefix it carries. */
  /** A manifest's actions, read by the one rule; a list the host cannot read in full gives none. */
  #readActions(manifest: PluginManifest): readonly PluginAction[] {
    const read = readPluginActions(manifest.actions)
    const problem = manifestActionsProblem(manifest) ?? read.problem
    if (problem) this.#logger.warn?.('a plugin declares actions the host cannot read, so it has none', { plugin: manifest.id, problem })
    return read.actions
  }

  #processFor(id: ContributionId): PluginHostProcess | null {
    for (const member of this.#members.values()) {
      if (member.enabled && member.proc?.owns(id)) return member.proc
    }
    return null
  }

  #ownsInProcess(id: ContributionId): boolean {
    if (String(id).startsWith('plugin:')) return false
    return this.#kernel
      .plugins()
      .some((plugin) => plugin.contributions.some((entry) => entry.id === id))
  }

  #kernelPluginIds(): Set<string> {
    return new Set(this.#kernel.plugins().map((plugin) => plugin.identity.id))
  }

  #emit(event: ExtensionEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
}

/**
 * What `appPage` gives the desk for the page it served, to hand back to
 * `connectApp`: the page's line is then bound to the plugin as `appPage`
 * found it. Opaque: what it binds is kept here.
 */
export interface AppPageTicket {
  readonly plugin: string
}

/** One of a plugin's own artifacts, for its page to show: what it is, and its bytes, a piece at a time (`appArtifact`). */
export interface AppArtifact {
  readonly ok: true
  /** As the plugin put it: what may be served as is the desk's to decide. */
  readonly mimeType: string
  readonly size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

/** One open page's line to its plugin, bound to the plugin as it was when the page opened (`connectApp`). */
interface AppLine {
  readonly pluginId: string
  readonly member: Member | undefined
  readonly generation: number
  /** False when the page could not be sent the event. */
  readonly onEvent: (name: string, data: AppJson) => unknown
  readonly onClosed: (reason: string) => void
}

/** An installed plugin, as the host keeps it: its directory, and its proc when it has one. */
interface Member {
  readonly id: string
  directory: string
  proc: PluginHostProcess | null
  enabled: boolean
  /** Why it is not running, when it should be. */
  problem: string | null
  config: Readonly<Record<string, unknown>> | null
  identity: PluginIdentity | null
  /** The settings form its manifest declares, kept so a stopped plugin can still be configured. */
  configSchema: JsonSchema | null
  /**
   * What it may do, from the last manifest checked against the record, so a
   * stopped plugin still shows the access it gets back when it is turned on.
   * Null until a manifest has matched: one that did not was never agreed to.
   */
  permissions: PluginPermissions | null
  /** Set while it is being removed: nothing may start it again. */
  uninstalling: boolean
  /** Moves on with every start and stop; a start that finds it moved was overtaken. */
  generation: number
  /** The steps that wait for a person, from the agreed manifest; empty until one has matched. */
  actions: readonly PluginAction[]
  /** The digest of the manifest `permissions`, `actions` and `offers` are from, once it has matched the record. */
  manifest?: string | undefined
  /** Its tools other plugins may use, by the manifest on disk. Read by the host only beside grants that were agreed to. */
  offers?: readonly string[]
  /** The proposed APIs the same manifest names, started or not. */
  proposes?: readonly string[]
  /** The screen its installed manifest declares, agreed to or not; null when it has none. */
  app: MemberApp | null
  /** How its process last quit on its own; drawn only once the desk has stopped restarting it. */
  lastExit: PluginExit | null
  /** The last stop for a limit, kept past the restart until the plugin is turned off, updated or removed. */
  lastStop?: { readonly at: number; readonly cause: 'memory' | 'unresponsive'; readonly reason: string } | null
  /** Its process's recent stderr and exits, newest last, for Show its log. */
  log: string[]
  /** Why the screen its manifest declares is not shown: it does not name `ctx.app` in `proposedApi`. */
  screenProblem?: string | undefined
  /** Whether that was logged already: said once per install, not at every start. */
  screenReported?: boolean
  /** The proposed APIs its manifest named when it last started. */
  proposedApi?: readonly string[]
  /** Whether proposed APIs were allowed when it last started. */
  proposalsAllowed?: boolean
  /** What a project's `.harnessdesk/plugins.json` is held against: the copy it last started from. */
  facts?: InstalledPluginFacts
  /** What its install recorded: the package's digest and the copy kept for rollback. Read at every start. */
  installed?: PluginInstallRecord | undefined
}

/** What a project's file holds an installed copy to, read from its manifest and the bytes it was parsed from. */
const installedFacts = (manifest: PluginManifest, bytes: Uint8Array, packageDigest: string | undefined): InstalledPluginFacts => ({
  ...(manifest.version !== undefined ? { version: manifest.version } : {}),
  digest: manifestDigest(bytes),
  ...(packageDigest !== undefined ? { packageDigest } : {}),
  ...(manifest.configSchema ? { configSchema: manifest.configSchema } : {}),
})

/** Keeps the last lines of a plugin's log, each cut to a readable length. */
const LOG_LINES = 200

/** What the desk draws for a plugin's screen. */
const appInfo = (member: Member): PluginAppInfo => ({
  icon: member.app?.icon ?? null,
  ...(member.proc?.failed && member.lastExit ? { stopped: member.lastExit } : {}),
})

/**
 * Whether a plugin's recorded source is the folder whose real path is `real`.
 * A record with a real path is compared by it. One written before real paths
 * were recorded is the same folder only while its path leads nowhere else;
 * a path that leads to `real` through a link is `unproven`, and refused.
 */
const sourceMatch = async (from: { readonly path: string; readonly real: string | null }, real: string): Promise<'same' | 'unproven' | 'other'> => {
  if (from.real !== null) return from.real === real ? 'same' : 'other'
  const now = await realpath(from.path).catch(() => null)
  if (now !== real) return 'other'
  return now === from.path ? 'same' : 'unproven'
}

/**
 * The folder a copy was installed from, when the same path leads to another
 * one now; null when it does not, or when the copy kept no real path.
 */
const ledElsewhere = async (directory: string, source: PluginSource): Promise<string | null> => {
  if (source.kind !== 'local') return null
  const real = (await installedFrom(directory))?.real ?? null
  return real !== null && real !== await realpath(source.path).catch(() => null) ? real : null
}

/**
 * `pluginSourceKey` with a folder by its real path, so that a link leading
 * elsewhere is another place. For the copy in `directory`, the real path is
 * the one it was installed from.
 */
const placeOf = async (source: PluginSource, directory?: string): Promise<string> => {
  if (source.kind !== 'local') return pluginSourceKey(source)
  const installed = directory === undefined ? null : (await installedFrom(directory))?.real ?? null
  return pluginSourceKey({ kind: 'local', path: installed ?? await realpath(source.path).catch(() => source.path) })
}

/** What tells one folder from another in the same place; null with none there. One that cannot be looked at is no answer, and throws. */
const folderMark = (path: string): Promise<string | null> => lstat(path, { bigint: true }).then(({ dev, ino }) => `${dev}:${ino}`, (error: NodeJS.ErrnoException) => {
  if (error.code === 'ENOENT') return null
  throw error
})

/** The package a review is of, with its whole source: a lasting yes to a step holds for one npm specifier, tag or commit and not for another (`consentBinding`). */
const packageShown = ({ id, manifestDigest, source }: InspectedPlugin): string => JSON.stringify([id, manifestDigest, Object.entries(source).sort(([one], [other]) => one < other ? -1 : 1)])

/** Text that ends as a sentence does, so another can follow it. */
const sentence = (text: string): string => {
  const trimmed = text.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

const remember = (log: string[], line: string): void => {
  log.push(line.length > 500 ? `${line.slice(0, 500)}…` : line)
  if (log.length > LOG_LINES) log.splice(0, log.length - LOG_LINES)
}

const isRecord = (value: unknown): value is Record<string, unknown> & object =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A panel keeps its desk drawing without the phone grant; only the grant the person agreed to lets it list the phone. */
const withoutPhone = (entry: CapabilityContribution, phone: boolean): CapabilityContribution => {
  if (phone || entry.kind !== 'ui' || (entry.surfaces === undefined && entry.card === undefined)) return entry
  const { surfaces: _phone, card: _card, ...desk } = entry
  return desk
}

/** The instance id the host gives an installed plugin, the same in every process it runs in. */
export const installedInstanceId = (id: string): PluginInstanceId => pluginInstanceId(`${id}#installed`)

const MANIFEST_CHANGED =
  'Its manifest has changed since it was installed. Install it again to review what it asks for; it stays off until then.'

/** What a plugin with no agreed manifest is shown to hold: nothing. */
const NO_PLUGIN_PERMISSIONS: PluginPermissions = mergePermissions(undefined)

/**
 * The environment a plugin's `ctx.shell` programs run with, from scratch:
 * what finding a program and reaching the network from where the person is
 * needs — search path, home, proxy and the certificates it presents — and
 * locale and time. Never the host's tokens, and never `NODE_OPTIONS`.
 */
const SHELL_ENVIRONMENT = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ',
  'HARNESSDESK_HOME', 'HARNESSDESK_PLUGINS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR',
  'SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
] as const

/**
 * A plugin process's own environment: less again. Its files, network and
 * programs are served by the host (docs/plugin-isolation.md, layer 4), so it
 * keeps only where plugins live, locale, time and the temporary directory —
 * not the search path, home, proxy or certificates the shell's programs get.
 */
const PROCESS_ENVIRONMENT = [
  'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TZ',
  'HARNESSDESK_HOME', 'HARNESSDESK_PLUGINS', 'SystemRoot', 'windir',
] as const

const fromScratch = (
  names: readonly string[],
  extra: Readonly<Record<string, string>> | undefined,
): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {}
  for (const name of names) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  const { NODE_OPTIONS: _never, ...rest } = extra ?? {}
  // Last, so nothing passed in can make the process a second app.
  return { ...env, ...rest, ELECTRON_RUN_AS_NODE: '1' }
}

/** What a plugin's `ctx.shell` programs run with. */
export const pluginEnvironment = (extra: Readonly<Record<string, string>> | undefined): NodeJS.ProcessEnv =>
  fromScratch(SHELL_ENVIRONMENT, extra)

/** What a plugin's own process starts with. */
export const pluginProcessEnvironment = (extra: Readonly<Record<string, string>> | undefined): NodeJS.ProcessEnv =>
  fromScratch(PROCESS_ENVIRONMENT, extra)

/**
 * Unambiguous for any runtime/session/plugin triple, and plain ASCII in the
 * source. Each process runs one plugin now, so the plugin part is always that
 * process's own; it stays in the key so a lease can never be read as another
 * plugin's.
 */
const teamScopeKey = (runtime: string, sessionId: string, plugin: string): string =>
  JSON.stringify([runtime, sessionId, plugin])

/**
 * The installer's ids, which it never has: it loads no plugin. A plugin's own
 * process namespaces its ids `plugin:<id>:` instead (`PluginHostProcess.owns`),
 * so they can never collide with the in-process kernel's or another plugin's.
 */
const CHILD_ID_PREFIX = 'child:'


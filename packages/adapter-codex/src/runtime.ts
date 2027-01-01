import { createHash, randomUUID } from 'node:crypto'
import { copyToolArguments, ManagerError, type ManagerSession, type ManagerSessionOptions } from '@harnessdesk/protocol'
import type { RuntimeLoadout, RuntimeLoadoutPart } from '@harnessdesk/protocol'
import { realpathSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, isAbsolute, sep } from 'node:path'
import {
  CodexAppServer,
  CodexError,
  CodexRpcError,
  discoverCodex,
  requireCodex,
  compareVersions,
  type CodexAppServerOptions,
  type CodexInstallation,
  type CodexLogger,
  type CodexProtocol,
  type ConnectionState,
  type ServerRequestResponder,
} from '@harnessdesk/codex'
import {
  laneEnvironmentOf,
  isNativeServerName,
  agentClosedMessage,
  sessionId as makeSessionId,
  type AccountStatus,
  findOption,
  NO_CAPABILITIES,
  refuseOptionValue,
  SessionArchivedError,
  SessionBusyError,
  type CapabilityRegistry,
  type AgentEvent,
  type AgentItem,
  type AgentRuntime,
  type AccountActivity,
  type CatalogRefresh,
  type SkillProblem,
  type AgentSession,
  type ConfigOption,
  type HookInfo,
  type ListSessionsQuery,
  type IdleRuntimeRead,
  type LoginStart,
  type ModelInfo,
  type OptionValue,
  type Page,
  type RateLimits,
  type ResolvedModelRoute,
  type RuntimeHealth,
  type RuntimeId,
  type RuntimeInfo,
  type RuntimeObservations,
  type RuntimeResumeRelease,
  type InstallationCheck,
  type Session,
  type SessionId,
  type SessionStatus,
  refusedToOpen,
  type SessionOptions,
  type SessionSummary,
  type SkillInfo,
  type ToolResult,
  type Unsubscribe,
  type UserMessageItem,
} from '@harnessdesk/protocol'

import { codexAttachmentSupport } from './attachments.js'
import { automaticContext, contextPreamble, ToolProjection, toCodexToolResponse } from './capabilities.js'
import { CodexCatalog, catalogWarningIn } from './catalog.js'
import { CodexFiles } from './files.js'
import { CodexExtensions } from './extensions.js'
import { readHistory } from './history.js'
import { iconDataUri } from './icon-uri.js'
import { CodexProcesses } from './processes.js'
import {
  CODEX_PROFILE_OPTION_ID,
  listCodexProfiles,
  profileOption,
  type CodexProfile,
} from './profiles.js'
import { CodexTasks } from './tasks.js'
import { CODEX_NAME } from './name.js'
import { keyedService, ROUTE_PROVIDER } from './service.js'
import { loginParamsFor, mapAccount, mapLoginStart, signInMethods } from './mapping/account.js'
import { mapThrown } from './mapping/errors.js'
import { threadIdsOf } from './mapping/items.js'
import { mcpStatus } from './mapping/mcp.js'
import { keepObservedCap, mapNotification, mapRateLimits } from './mapping/notifications.js'
import { mapAccountActivity } from './mapping/account-usage.js'
import {
  BRIEF_MODES,
  CODEX_CEILINGS,
  CODEX_GRANT_CONTROLS,
  effortLabel,
  featureNameOf,
  overlayDraftValues,
  runtimeOptions,
  markCodexOptions,
  sessionOptions,
  settingsFromState,
  splitStartOptions,
  noteUnservedModel,
  stateFromConfig,
  stateFromStartResponse,
  type Catalog,
  type StartOptionParams,
  type ThreadState,
} from './mapping/options.js'
import { CODEX_RUNTIME_ID, mapSession, mapSummary } from './mapping/session.js'
import { isClosingRefusal, ThreadReleases } from './releases.js'
import { SandboxCheck } from './sandbox-check.js'
import { ReviewTurns } from './review-turns.js'
import { findRollout, salvageSession } from './salvage.js'
import { CodexSession } from './session.js'
import { ApprovalRouter } from './approvals.js'
import { holderOf, isBusyRefusal, sessionStoreOf } from './writer-lock.js'
import { codexEnvironmentConfig } from './lane-environment.js'
import { VENDOR_SURFACES_OFF } from './vendor-surfaces.js'
import { CodexManager, MANAGER_CONTROL } from './manager.js'
import { codexProvider, codexSetup, launchOverridesProvider } from './provider.js'

/**
 * `AgentRuntime` over `codex app-server`.
 *
 * Owns exactly one app-server process and every live session on it: one per
 * account, however many seats and conversations the account carries. What
 * differs between them travels with each thread (its folder, its model, its
 * sandbox and approval policy, its lane environment, its tools), never with
 * the process. Codex keeps its own thread store in `~/.codex`, so this class
 * deliberately does not shadow history — it reads through.
 */

export interface CodexRuntimeOptions {
  /**
   * What to register this instance as. Defaults to `codex`, which is the
   * user's own `~/.codex`. A second account of the same Codex is a second
   * instance over a credential home of its own, and it needs an id of its own
   * to be a separate row everywhere the interface lists agents.
   */
  readonly id?: RuntimeId
  /** Overrides the name shown for this instance; accounts want their own. */
  readonly name?: string
  /**
   * Set when this instance's `codexHome` shares its session store with another
   * — see the account slots in the server package, which mirror the agent's
   * real home in symlinks and keep only the credential apart. The threads are
   * then literally the same files, so this instance stops offering to list
   * them: one shared history listed once is the truth, and listing it per
   * account would show every Codex thread as many times as there are accounts.
   */
  readonly sharesHistory?: boolean
  /** A saved account observation is not proof that an extra slot remains signed in. */
  readonly unverifiedIdleAccount?: boolean
  readonly clientName?: string
  readonly clientVersion?: string
  readonly binaryPath?: string | null
  /** What discovery reads from the machine. Injected by tests; production passes nothing. */
  readonly discovery?: CodexAppServerOptions['discovery']
  readonly codexHome?: string | null
  /** Maximum app-server restarts before reporting a failed runtime. */
  readonly maxRestarts?: number
  readonly configOverrides?: readonly string[]
  readonly logger?: CodexLogger
  /** Extra environment for the Codex process. */
  readonly env?: Readonly<Record<string, string>>
  /** What of the host's environment Codex starts from; see `CodexAppServerOptions.baseEnv`. Unset: all of it. */
  readonly baseEnv?: () => Readonly<Record<string, string | undefined>>
  /**
   * Plugin contributions to project into Codex. Optional: the runtime works
   * unchanged without an extension kernel, which is what keeps the two planes
   * independent.
   */
  readonly capabilities?: CapabilityRegistry
  /**
   * The desk's standing instruction for the agent, read when a thread is
   * started, resumed or forked and handed to Codex as its developer
   * instructions — the layer Codex keeps for exactly this, beneath the
   * person's own words. Nothing is sent for an empty answer.
   */
  readonly instructions?: () => string
  /** Host-owned shell environment and caller association for this conversation. */
  readonly gitEnvironment?: (cwd: string, caller: string, path?: string) => Promise<Readonly<Record<string, string>> | undefined>
  readonly onGitSession?: (caller: string, sessionId: string) => void
  /**
   * How long a change to a thread's settings waits for Codex to say where it
   * landed (`thread/settings/updated`) once Codex has taken it, before the
   * change is refused as unconfirmed. Codex says so in the same breath as its
   * answer, so the default is generous: the limit ends a wait for a word that
   * is not coming, and is not a race with one that is. See
   * `CodexSession.setOption`.
   */
  readonly settleMs?: number
  /** How long a reopen that has to be a new session waits for Codex to close the one it still holds; see `openAfresh`. */
  readonly afreshMs?: number
}

/**
 * Notifications we never map, suppressed at the source so the process does not
 * spend time serialising traffic we would discard.
 */
const OPT_OUT_NOTIFICATIONS = [
  'thread/realtime/outputAudio/delta',
  'thread/realtime/transcript/delta',
  'rawResponseItem/completed',
]

/** How often, and for how long each time, a resume that Codex refused as closing is asked again. */
const CLOSING_ATTEMPTS = 6
const CLOSING_WAIT_MS = 2_000
/** Codex closes a thread nobody listens to after a minute; a reopen that needs it closed waits that long and a little more. */
const AFRESH_MS = 75_000

const CAPABILITIES = {
  sourceTranscript: true,
  sessionEnvironment: true,
  resume: true,
  fork: true,
  workspaceRoots: true,
  steer: true,
  interrupt: true,
  listHistory: true,
  searchHistory: true,
  imageInput: true,
  mcp: true,
  skills: true,
  plans: true,
  reasoning: true,
  optionNotes: true,
  metered: true,
  account: true,
  goals: true,
  undo: true,
  compaction: true,
  memory: true,
  review: true,
  archiveHistory: true,
  nameHistory: true,
  deleteHistory: 'erase',
  readableHistory: true,
  startTimes: true,
  extensionStore: true,
  hooks: true,
  pluginTools: true,
  backgroundTasks: true,
  perToolMcpApproval: false,
  // `developerInstructions` on every thread verb: Codex has had an
  // instruction layer of its own since before this desk existed.
  instructions: true,
} as const

/**
 * How the interface should talk about Codex.
 *
 * Everything a shell would otherwise hard-code — the sign-in command, where
 * history comes from, what skills are called — lives here, so the same shell
 * describes a different runtime accurately without knowing anything about it.
 */
const PRESENTATION = {
  // The installed CLI's observed trailer and its cited source are recorded in docs/decisions.md.
  coAuthor: { name: 'Codex', email: 'noreply@openai.com' },
  name: CODEX_NAME,
  brand: 'codex',
  tagline: "OpenAI's coding agent, running locally through the Codex CLI.",
  signIn: { command: 'codex login' },
  signOut: { command: 'codex logout' },
  configLocation: '~/.codex',
  skillsLabel: 'Skills',
  install: {
    command: 'brew install codex',
    url: 'https://github.com/openai/codex',
    package: '@openai/codex',
  },
} as const

/**
 * The install command that matches how *this* Codex got here, so the update
 * advisory names the package manager that can actually replace it: an npm
 * global install lives under `node_modules/@openai/codex` and Homebrew's under
 * `Cellar`. Anything else, and none at all, gets the usual one of the system:
 * Homebrew on a Mac, npm where a machine seldom has Homebrew.
 */
export const installCommandFor = (path: string | null | undefined, platform: NodeJS.Platform = process.platform): string => {
  const usual = platform === 'darwin' ? 'brew install codex' : 'npm i -g @openai/codex'
  if (!path) return usual
  let real = path
  try {
    real = realpathSync(path) // `/opt/homebrew/bin/codex` is npm's symlink as often as brew's binary
  } catch {
    // A path that no longer resolves is judged by its spelling.
  }
  if (/node_modules\/@openai\/codex\//.test(real)) return 'npm i -g @openai/codex'
  return /\/Cellar\//.test(real) ? 'brew install codex' : usual
}

type ResumeTrack = { abandoned: boolean; published: boolean; effect: boolean; refused?: boolean; handle?: AgentSession }
type ResumeOwner = { readonly token: object; readonly death: Promise<void>; readonly died: () => void; track?: ResumeTrack }

export class CodexRuntime implements AgentRuntime {
  readonly #server: CodexAppServer
  readonly #binaryPath: string | null
  readonly #discovery: CodexAppServerOptions['discovery']
  readonly #logger: CodexLogger | undefined
  readonly #approvals: ApprovalRouter
  readonly #catalog: CodexCatalog
  readonly #sandbox: SandboxCheck
  /** Codex's filesystem view; see `RuntimeFiles` for what it is and is not. */
  readonly files: CodexFiles
  /** Sandboxed processes over `command/exec`; see `RuntimeProcesses`. */
  readonly processes: CodexProcesses
  /** Codex's marketplaces, apps and MCP servers; see `RuntimeExtensions`. */
  readonly extensions: CodexExtensions
  /** The shell sessions a thread has left running; see `RuntimeTasks`. */
  readonly tasks: CodexTasks
  readonly #sessions = new Map<string, CodexSession>()
  readonly #resumeOwners = new Map<SessionId, ResumeOwner>()
  readonly #resumeOwnerListeners = new Set<(owner: object, release?: RuntimeResumeRelease) => void>()
  resumeOwner(id: SessionId): object {
    if (this.#disposed) throw new Error('The agent has stopped.')
    let owner = this.#resumeOwners.get(id)
    if (!owner) {
      let died!: () => void
      const death = new Promise<void>(resolve => { died = resolve })
      owner = { token: {}, death, died }; this.#resumeOwners.set(id, owner)
    }
    return owner.token
  }
  onResumeOwnerDied(listener: (owner: object, release?: RuntimeResumeRelease) => void): Unsubscribe {
    this.#resumeOwnerListeners.add(listener)
    return () => { this.#resumeOwnerListeners.delete(listener) }
  }
  beginResumeAttempt(id: SessionId, options: Partial<SessionOptions>, token: object): import('@harnessdesk/protocol').RuntimeResumeAttempt {
    const owner = this.#resumeOwners.get(id)
    if (!owner || owner.token !== token || owner.track?.abandoned) throw new Error('wrong or retired resume owner')
    const track: ResumeTrack = { abandoned: false, published: false, effect: false }; owner.track = track
    const result = this.#opened(() => this.#resumeSession(id, options, track))
    return {
      result,
      ownsHandle: handle => track.handle === handle && this.#resumeOwners.get(id) === owner && this.#sessions.get(id) === handle,
      retire: async state => {
        track.abandoned = true; track.published = state.published
        if (!track.effect) {
          if (owner.track === track) delete owner.track
          return
        }
        await Promise.race([result.then(() => {}, () => {}), owner.death])
        // Codex said no, so nothing of this attempt is left in its process: the next open may ask again.
        if (track.refused) {
          if (owner.track === track) delete owner.track
          return
        }
        await owner.death
      },
    }
  }
  #forgetResumeOwners(owners = [...this.#resumeOwners.entries()], idle = false): void {
    for (const [id, owner] of owners) {
      if (this.#resumeOwners.get(id) !== owner) continue
      this.#resumeOwners.delete(id)
      owner.died()
      for (const listener of this.#resumeOwnerListeners) listener(owner.token, idle ? { sessionId: id } : undefined)
    }
  }

  readonly #closingSessions = new Map<string, Promise<void>>()
  readonly #delegateSweeps = new Map<string, symbol>()
  /** Closed handles Codex has not yet closed the threads of; see `ThreadReleases`. */
  readonly #releases = new ThreadReleases()
  /** Conversations being started, resumed or forked right now; the process cannot rest under one. */
  #opening = 0
  /** Reloads and plugin installs can both replace the open threads’ tool servers. */
  #reloadingMcp: Promise<void> | null = null
  readonly #runtimeServers = new Map<string, readonly string[]>()
  readonly #environments = new Map<string, Readonly<Record<string, string>>>()
  /** Child thread id to the thread that spawned it. */
  readonly #parents = new Map<string, string>()
  /** A bounded thread association was lost, so an otherwise unknown child is unsafe. */
  #delegationUncertain = false
  /** Placed sub-agent threads with a turn running, by what Codex has said of them. */
  readonly #workingChildren = new Set<string>()
  readonly #toolCalls = new Set<{
    readonly thread: string
    readonly turn: string
    readonly root: string
    readonly id: string
    readonly requestId: CodexProtocol.ServerRequest['id']
    readonly controller: AbortController
    /** The app-server already ended this request, so sending a tool result is too late. */
    settled: boolean
  }>()
  /** The last status kind Codex gave each open conversation's own thread. */
  readonly #ownStatus = new Map<string, SessionStatus['type']>()
  /** Open conversations last said to be idle over sub-agents still working. */
  readonly #outlasting = new Set<string>()
  /**
   * Threads seen working before anything placed them: whether each was last
   * said to be running, held until its parent is known. Codex announces a
   * spawned agent with no `thread/started`; its parent's spawn item or a
   * `thread/read` places it.
   */
  readonly #unplaced = new Map<string, boolean>()
  /** A `thread/read` asking an unplaced thread's parent, one at a time per thread: its ticket. */
  readonly #parentReads = new Map<string, object>()
  /** Threads read and found to belong to no conversation here, so they are not read again. */
  readonly #unrelated = new Set<string>()
  /** Threads whose parent is known but not yet placed itself: child to parent. */
  readonly #orphans = new Map<string, string>()
  /** Codex's inline reviews, made to open and close their turns; see `ReviewTurns`. */
  readonly #reviewTurns = new ReviewTurns()
  readonly #eventListeners = new Set<(event: AgentEvent) => void>()
  readonly #healthListeners = new Set<(health: RuntimeHealth) => void>()
  #version: string | null = null
  #disposeServer: Unsubscribe[] = []
  #idleStopped = true
  #discoveredFailure: RuntimeHealth | null = null
  #lastAccount: AccountStatus | null = null
  #accountEpoch = 0
  #identityEpoch = 0
  #identityActionEpoch = 0
  #lastRateLimits: RateLimits | null = null
  #lastAccountActivity: AccountActivity | null = null
  #lastFeatures: CodexProtocol.v2.ExperimentalFeature[] = []
  readonly #lastDefaults = new Map<string, { readonly config: CodexProtocol.v2.Config; readonly catalog: Catalog }>()
  readonly #knownCwds = new Set<string>()
  readonly #lastListings = new Map<string, Page<SessionSummary>>()
  #listingEpoch = 0
  readonly #lastSkills = new Map<string, readonly SkillInfo[]>()
  readonly #lastSkillProblems = new Map<string, readonly SkillProblem[]>()

  readonly #capabilities: CapabilityRegistry | null
  readonly #instructions: (() => string) | null
  readonly #id: RuntimeId
  readonly #name: string
  readonly #sharesHistory: boolean
  readonly #unverifiedIdleAccount: boolean
  /** How long a thread's settings change waits for Codex's word on it; see `CodexSession.setOption`. */
  readonly #settleMs: number | undefined
  readonly #afreshMs: number
  /** Source paths observed on native reads, creates and resumes. */
  readonly #sourcePaths = new Map<SessionId, string>()
  /** Where this instance's Codex keeps its rollouts, for `salvageSession`. */
  readonly #codexHome: string | null
  /** Resolved once and refreshed on start; see `AgentRuntime.sessionStore`. */
  #sessionStore: string
  readonly #gitEnvironment: CodexRuntimeOptions['gitEnvironment']
  readonly #onGitSession: CodexRuntimeOptions['onGitSession']
  /** What a manager session's own app-server is started with: this account, as the shared one is. */
  readonly #managerServer: CodexAppServerOptions
  readonly #managers = new Set<CodexManager>()
  /** What Codex is started with, for reading which provider its sessions reach. */
  readonly #launch: { readonly env: Readonly<Record<string, string | undefined>>; readonly overrides: readonly string[] }
  /** Resolved on construction and refreshed on start, unknown until then; see `RuntimeInfo.provider`. */
  #provider: string | null = null
  #providerRead: Promise<void>
  /** Codex's configuration as last read with the account, for whose key a model service takes (`keyedService`). */
  #config: unknown = null

  constructor(options: CodexRuntimeOptions = {}) {
    this.#gitEnvironment = options.gitEnvironment
    this.#onGitSession = options.onGitSession
    this.#id = options.id ?? CODEX_RUNTIME_ID
    this.#name = options.name ?? 'Codex'
    this.#sharesHistory = options.sharesHistory ?? false
    this.#unverifiedIdleAccount = options.unverifiedIdleAccount ?? false
    this.#settleMs = options.settleMs
    this.#afreshMs = options.afreshMs ?? AFRESH_MS
    this.#codexHome = options.codexHome ?? null
    this.#sessionStore = sessionStoreOf(this.#codexHome)
    this.#launch = { env: { ...(options.baseEnv ? options.baseEnv() : process.env), ...options.env }, overrides: options.configOverrides ?? [] }
    this.#providerRead = this.#readProvider()
    this.#binaryPath = options.binaryPath ?? null
    this.#discovery = options.discovery
    this.#logger = options.logger
    this.#capabilities = options.capabilities ?? null
    this.#instructions = options.instructions ?? null
    const serverOptions: CodexAppServerOptions = {
      clientInfo: {
        name: options.clientName ?? 'harnessdesk',
        title: 'HarnessDesk',
        version: options.clientVersion ?? '0.1.0',
      },
      binaryPath: options.binaryPath ?? null,
      ...(options.discovery ? { discovery: options.discovery } : {}),
      codexHome: options.codexHome ?? null,
      ...(options.maxRestarts !== undefined ? { maxRestarts: options.maxRestarts } : {}),
      configOverrides: options.configOverrides ?? [],
      experimentalApi: true,
      optOutNotifications: OPT_OUT_NOTIFICATIONS,
      ...(options.env ? { env: options.env } : {}),
      ...(options.baseEnv ? { baseEnv: options.baseEnv } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    }
    this.#managerServer = serverOptions
    this.#server = new CodexAppServer(serverOptions)
    this.#catalog = new CodexCatalog(this.#server)
    this.#sandbox = new SandboxCheck(this.#server)
    this.files = new CodexFiles(this.#server)
    this.processes = new CodexProcesses(this.#server, (session) =>
      this.#sessions.get(session)?.permissionProfile(),
    )
    this.extensions = new CodexExtensions(this.#server, (action, apply) => this.#changeToolServers(action, apply))
    this.tasks = new CodexTasks(this.#server, (sessionId, tasks) =>
      this.#emit({ type: 'session/tasks', sessionId, tasks }),
    )
    this.#approvals = new ApprovalRouter((event) => this.#emit(event), this.#sandbox)

    this.#disposeServer.push(
      this.#server.onNotification((notification) => {
        if (notification.method === 'account/updated' || notification.method === 'account/login/completed') this.#identityEpoch++
        if (notification.method === 'account/login/completed') this.#identityActionEpoch++
        const params = notification.params as unknown as { threadId?: unknown; thread?: { id?: unknown } } | undefined
        const id = typeof params?.threadId === 'string' ? params.threadId : typeof params?.thread?.id === 'string' ? params.thread.id : undefined
        const retired = id ? this.#resumeOwners.get(makeSessionId(id))?.track : undefined
        if (retired?.abandoned && !retired.published) return
        if (notification.method === 'thread/closed') {
          for (const call of this.#toolCalls) {
            if (call.thread === id || call.root === id) {
              call.settled = true
              call.controller.abort()
            }
          }
        }
        if (notification.method === 'turn/started') this.#sandbox.ask()
        if (this.#releases.ends(notification)) return
        // A review's turn is told as any other turn is before anything reads
        // it; see `ReviewTurns`.
        for (const seen of this.#reviewTurns.see(notification)) {
          const stoppedCommands = seen.method === 'turn/completed' && seen.params.turn.status === 'interrupted'
            ? this.#sessions.get(seen.params.threadId)?.commandsAtInterrupt(seen.params.turn.id)
            : undefined
          this.#track(seen, stoppedCommands)
          const childrenMoved = this.#noteChildWork(seen)
          for (const event of mapNotification(seen, this.#id, id ? this.#serviceOf(id) : null)) {
            const ended = event.type === 'turn/completed' && stoppedCommands?.length
              ? { ...event, turn: { ...event.turn, interruptedItems: stoppedCommands } }
              : event
            this.#emit(this.#withSubagents(this.#deSpeak(this.#withObservedCap(ended))))
          }
          if (childrenMoved || (seen.method === 'turn/completed' && this.#sessions.has(seen.params.threadId))) this.#reconsiderSubagents()
        }
      }),
      this.#server.onServerRequest((request, responder) =>
        this.#onServerRequest(request, responder),
      ),
      this.#server.onStateChange((state) => this.#onStateChange(state)),
      // The one stderr line worth keeping: why the model list is the fallback.
      this.#server.onLog((line) => {
        const warning = catalogWarningIn(line)
        if (warning) this.#catalog.noteWarning(warning)
      }),
    )
  }

  get info(): RuntimeInfo {
    if (this.health().state !== 'ready' && this.#idleInfo) return this.#idleInfo
    return {
      id: this.#id,
      name: this.#name,
      version: this.#version,
      // Observations, not defaults: a Codex that has never come up has shown
      // it can do nothing, and claiming the full table for it is how a
      // machine without the binary came to advertise `interrupt` and
      // `pluginTools`. Once the app-server has answered, the claims are about
      // the software and survive its restarts.
      capabilities: !this.#everStarted
        ? NO_CAPABILITIES
        : this.#sharesHistory
          ? { ...CAPABILITIES, nativeServerSelection: this.#nativeServerSelection(), listHistory: false, searchHistory: false }
          : { ...CAPABILITIES, nativeServerSelection: this.#nativeServerSelection() },
      // `environments` and per-thread tool servers are what hold it, so it is claimed where the latter is.
      ...(this.#everStarted && this.#nativeServerSelection() ? { manager: MANAGER_CONTROL } : {}),
      ...(this.#everStarted ? { ceilings: CODEX_CEILINGS, grantControls: CODEX_GRANT_CONTROLS, briefModes: BRIEF_MODES } : {}),
      // Observations, not defaults, the same rule `capabilities` above
      // follows: nothing is claimed before the app-server has answered.
      ...(this.#everStarted ? { attachments: codexAttachmentSupport(this.#version ?? '') } : {}),
      presentation: {
        ...PRESENTATION,
        install: {
          ...PRESENTATION.install,
          command: installCommandFor(this.#server.installation?.path),
        },
      },
      provider: this.#provider,
      // Codex ≥0.135.0 refuses `wire_api = "chat"` outright (probed; see
      // script/probe/README.md), so Responses is the whole truth here.
      supportedWireProtocols: ['responses'],
    }
  }

  /**
   * `AgentRuntime.sessionStore`: the threads this instance can see and write.
   *
   * Every account of one Codex answers with the same string, because a slot's
   * home is the agent's home in symlinks — which is exactly the condition
   * under which one account can be holding a conversation another is listing.
   */
  get sessionStore(): string {
    return this.#sessionStore
  }

  /**
   * OpenAI's, from Codex's own configuration, or unknown when anything it is
   * started with could point it elsewhere — a `-c` override naming a
   * provider, a base URL, or a profile selection included, since a launch
   * override this reader cannot see the content of can pick a different
   * profile as easily as `config.toml`'s own `profile` key can. See
   * `codexProvider`.
   */
  async #resolveProvider(cwd?: string): Promise<string | null> {
    if (launchOverridesProvider(this.#launch.overrides)) return null
    return codexProvider(this.#codexHome, this.#launch.env, cwd)
  }

  #readProvider(): Promise<void> {
    return this.#resolveProvider().then((provider) => { this.#provider = provider }, () => { this.#provider = null })
  }

  /** The model service this thread is on, or the open conversation a sub-agent's thread belongs to, when it has a key of its own. */
  #serviceOf(threadId: string): string | null {
    const session = this.#sessions.get(threadId) ?? this.#sessions.get(this.#rootOf(threadId) ?? '')
    return this.#serviceNamed(session?.modelProvider, threadId)
  }

  /** `keyedService`, with the name of a service the desk routed a thread to: Codex's configuration does not hold that one. */
  #serviceNamed(provider: string | null | undefined, threadId: string): string | null {
    const service = keyedService(this.#config, provider)
    if (provider !== ROUTE_PROVIDER) return service
    return (this.#sessions.get(threadId) ?? this.#sessions.get(this.#rootOf(threadId) ?? ''))?.routeName ?? service
  }

  /** `AgentRuntime.providerAt`: a project's own `.codex/config.toml` can point its sessions elsewhere. */
  async providerAt(cwd: string): Promise<string | null> {
    await this.#providerRead
    return this.#provider === null ? null : this.#resolveProvider(cwd)
  }

  /** `AgentRuntime.setupAt`: the Codex the person chose to run, and what its configuration says of its provider. */
  async setupAt(cwd: string): Promise<string> {
    return JSON.stringify([this.#binaryPath, await codexSetup(this.#codexHome, this.#launch.env, this.#launch.overrides, cwd)])
  }

  async start(): Promise<void> {
    this.#identityEpoch++
    this.#identityActionEpoch++
    // Read beside the spawn, never ahead of it: a quit must find the start where it always did.
    this.#providerRead = this.#readProvider()
    await this.#spawnServer()
    await this.#providerRead
    this.#restored = null
    this.#idleInfo = null
    // The links a slot's home is made of are relaid on every start, and a home
    // that had never held a thread now has a `sessions` directory to resolve.
    this.#sessionStore = sessionStoreOf(this.#codexHome)
    this.#version = this.#server.installation?.version ?? null
    if (!this.#everStarted) {
      this.#everStarted = true
      // The capability table just went from nothing to everything; a window
      // drawn before the server answered is holding the nothing.
      for (const listener of this.#infoListeners) listener()
    }
  }

  /**
   * Set by `dispose()` before its first `await`, and never cleared, so a
   * start already parked on an await of its own reads it as soon as it wakes.
   * See `#spawnServer`.
   */
  #disposed = false

  /**
   * The only place an app-server is born, and the last gate before it is.
   *
   * The same door `AcpRuntime` closes, in the same words, because Codex has
   * the same two callers: a start, and `checkInstallation` moving onto a
   * build that appeared on disk. That second one asks the machine what is
   * installed first, and a quit arriving during that question finds a runtime
   * with nothing in flight — its stop returns at once — while the answer,
   * when it comes, starts an app-server and every MCP server Codex launches
   * behind it with nobody left to end them.
   *
   * The check is welded to the spawn for the reason spelled out on
   * `AcpRuntime.#spawnBridge`: a guard placed by hand a few lines above the
   * spawn is sized for the awaits that are there today.
   */
  async #spawnServer(): Promise<void> {
    if (this.#disposed) throw new Error(`${this.#name} has been shut down.`)
    await this.#server.start()
  }

  /** Whether the app-server has ever answered — what makes `CAPABILITIES` a claim with evidence. */
  #everStarted = false
  #lastModels: readonly ModelInfo[] | undefined
  #lastOptions: readonly ConfigOption[] | undefined
  #lastSessionOptions: readonly ConfigOption[] | undefined
  #restored: RuntimeObservations | null = null
  #idleInfo: RuntimeInfo | null = null

  historyAuthorityKnown(): boolean {
    return this.#everStarted || this.#restored?.info !== undefined
  }

  observations(): RuntimeObservations {
    const commands = this.#lastSkills.get('')
    return {
      ...(this.#lastModels ? { models: this.#lastModels } : {}),
      ...(this.#lastOptions ? { options: this.#lastOptions } : {}),
      ...(this.#lastSessionOptions ? { sessionOptions: this.#lastSessionOptions } : {}),
      ...(commands ? { commands } : {}),
      ...(this.#lastAccount ? { account: this.#lastAccount } : {}),
      info: { version: this.info.version, capabilities: this.info.capabilities },
    }
  }

  restoreObservations(observations: RuntimeObservations): void {
    if (this.health().state !== 'idle') return
    this.#restored = observations
    this.#idleInfo = { ...this.info, ...observations.info }
  }
  readonly #infoListeners = new Set<() => void>()

  onInfoChange(listener: () => void): Unsubscribe {
    this.#infoListeners.add(listener)
    return () => this.#infoListeners.delete(listener)
  }

  async dispose(): Promise<void> {
    this.#identityEpoch++
    this.#identityActionEpoch++
    this.#disposed = true
    this.#idleStopped = false
    for (const unsubscribe of this.#disposeServer) unsubscribe()
    this.#disposeServer = []
    this.#approvals.abandonAll('The Codex runtime is shutting down.')
    this.#sessions.clear()
    // An open that waits for a thread to be closed waits for nothing any more.
    this.#afresh.clear()
    this.#releases.clear()
    this.tasks.dispose()
    await Promise.all([this.#server.stop(), ...[...this.#managers].map(manager => manager.close())])
    this.#forgetResumeOwners()
  }

  /**
   * A process with nothing open rests: whatever Codex still holds for a thread
   * that was closed — loaded, with its tools — goes with the process, rather
   * than waiting out Codex's minute. The host's existing reaper owns when to
   * rest; no open handle may be discarded here. Its stop barrier also keeps
   * new opens behind these reads.
   */
  canStopForIdle(): boolean {
    return !(this.#disposed || this.#server.state.type !== 'ready' || this.#sessions.size > 0 || this.#opening > 0 || this.#reloadingMcp !== null || this.processes.busy || this.files.busy)
  }

  markOptions(options: readonly ConfigOption[]): readonly ConfigOption[] { return markCodexOptions(options) }

  async stopForIdle(): Promise<boolean> {
    if (!this.canStopForIdle()) return false
    // Keep the observations readable even if nobody opened their menus yet.
    // A failed snapshot leaves the process running, rather than inventing a
    // signed-out account or an empty catalogue when it rests.
    await Promise.all([
      this.listModels(), this.listOptions(), this.getAccount(),
      this.listSessions(), this.listSessions({ archived: 'only' }),
      this.defaultSessionOptions(), ...[...this.#knownCwds].map((cwd) => this.defaultSessionOptions(cwd)),
    ])
    if (!this.canStopForIdle()) return false
    this.#idleStopped = true
    this.#identityEpoch++
    this.#identityActionEpoch++
    const owners = [...this.#resumeOwners.entries()]
    await this.#server.stop()
    this.#forgetResumeOwners(owners, true)
    return true
  }

  resourceProcessIds(): readonly number[] {
    const pid = this.#server.processId
    return pid === null ? [] : [pid]
  }

  health(): RuntimeHealth {
    const state = this.#server.state
    switch (state.type) {
      case 'ready':
        return { state: 'ready' }
      case 'starting':
      case 'restarting':
        return { state: 'starting' }
      case 'stopped':
        if (this.#idleStopped) return this.#discoveredFailure ?? { state: 'idle' }
        return {
          state: 'unavailable',
          reason: 'unknown',
          message: 'The Codex runtime is not running.',
          remediation: 'Start HarnessDesk again, or check the diagnostics log.',
        }
      case 'failed':
        return healthFromError(state.error)
    }
  }

  onHealthChange(listener: (health: RuntimeHealth) => void): Unsubscribe {
    this.#healthListeners.add(listener)
    return () => this.#healthListeners.delete(listener)
  }

  async discoverProgram(): Promise<void> {
    const before = this.#server.state
    if (this.#disposed || before.type !== 'stopped' || !this.#idleStopped) return
    let failure: RuntimeHealth | null = null
    try {
      await requireCodex(this.#binaryPath, this.#discovery)
    } catch (error) {
      if (!(error instanceof CodexError)) throw error
      failure = healthFromError(error)
    }
    // A start or a quit while the version probe was running owns the answer.
    if (this.#disposed || this.#server.state !== before) return
    this.#discoveredFailure = failure
    for (const listener of this.#healthListeners) listener(this.health())
  }

  async canRunProgram(): Promise<boolean> {
    if (this.#disposed) return false
    return requireCodex(this.#binaryPath, this.#discovery).then(() => true, () => false)
  }

  subscribe(listener: (event: AgentEvent) => void): Unsubscribe {
    this.#eventListeners.add(listener)
    return () => this.#eventListeners.delete(listener)
  }

  // ------------------------------------------------------------- capabilities

  async listModels(): Promise<readonly ModelInfo[]> {
    if (this.health().state !== 'ready' && this.#restored?.models) return this.#restored.models
    if (this.#idleStopped && !this.#everStarted) throw new Error('Models are not known yet; start the runtime first.')
    const models = await this.#catalog.models()
    return this.#lastModels = models
      .filter((model) => !model.hidden)
      .map((model) => ({
        id: model.id,
        displayName: model.displayName,
        description: model.description,
        reasoningLevels: model.supportedReasoningEfforts.map((option) => ({
          id: option.reasoningEffort,
          label: effortLabel(option.reasoningEffort),
        })),
        supportsImages: model.inputModalities.includes('image'),
        supportsFast: model.serviceTiers.some(tier => tier.id === 'priority'),
        isDefault: model.isDefault,
      }))
  }

  /** Experimental features, as runtime-wide toggles. */
  async listOptions(): Promise<readonly ConfigOption[]> {
    if (this.health().state !== 'ready' && this.#restored?.options) return this.#restored.options
    if (this.#idleStopped && !this.#everStarted) throw new Error('Options are not known yet; start the runtime first.')
    return this.#lastOptions = runtimeOptions(await this.#listFeatures())
  }

  /**
   * Flips a feature. Codex can change only some features while running —
   * the rest need its configuration file — and says which in the error, so
   * that message is passed through rather than paraphrased.
   */
  async setOption(id: string, value: OptionValue): Promise<void> {
    const options = await this.listOptions()
    const option = findOption(options, id)
    const feature = featureNameOf(id)
    if (!option || !feature) throw new Error(`Codex has no runtime option named ${JSON.stringify(id)}.`)
    const refusal = refuseOptionValue(option, value)
    if (refusal) throw new Error(refusal)
    const response: CodexProtocol.v2.ExperimentalFeatureEnablementSetResponse = await this.#server.request(
      'experimentalFeature/enablement/set',
      { enablement: { [feature]: value as boolean } },
    )
    // The response lists what was actually changed. Codex 0.153.0 answers a
    // key it will not flip at runtime with an empty map and no error — the
    // toggle snapped back with nothing said until this read the answer.
    if (response.enablement[feature] !== value) {
      throw new Error(
        `Codex will not change ${feature} while running. Set features.${feature} in ~/.codex/config.toml and restart Codex.`,
      )
    }
    this.#emit({ type: 'runtime/options', runtime: this.#id, options: await this.listOptions() })
  }

  /**
   * The options a new thread would start with, read from the effective
   * configuration rather than a live thread. `config/read` resolves project
   * layers when given a cwd, so a repo that pins its own model shows that
   * model here — the same answer `thread/start` would give.
   */
  async defaultSessionOptions(
    cwd?: string,
    values?: Readonly<Record<string, OptionValue>>,
  ): Promise<readonly ConfigOption[]> {
    if (this.health().state !== 'ready' && this.#restored?.sessionOptions && !cwd && !values) return this.#restored.sessionOptions
    // Named no folder, the draft is read as the user's own, as the ACP
    // adapter's is. This process's working directory depends on how the app
    // was started — `/` from Finder, the checkout under `pnpm dev` — so a
    // project layer found there was a default nobody chose.
    const where = cwd ?? homedir()
    let snapshot = this.#lastDefaults.get(where)
    if (!this.#idleStopped) {
      const reading = this.#server.request('config/read', { cwd: where }).then(response => response.config)
      const [config, catalog] = await Promise.all([
        reading, this.#catalog.load(where, reading),
      ])
      snapshot = { config, catalog }
      this.#lastDefaults.set(where, snapshot)
    }
    if (!snapshot) throw new Error('Project defaults have not been read; start the runtime first.')
    const { config, catalog } = snapshot
    const profiles = await listCodexProfiles(this.#codexHome)
    const selected = profileSelection(values)
    const chosen = profiles.find((entry) => entry.id === selected)?.profile
    const effective = chosen?.model ? { ...config, model: chosen.model } : config
    let state = stateFromConfig(effective, catalog, where)
    const ordinary = withoutProfile(values)
    if (Object.keys(ordinary).length > 0) state = overlayDraftValues(state, ordinary, catalog)
    const options = [
      ...noteUnservedModel(sessionOptions(state, catalog), effective.model, catalog),
      profileOption(profiles, selected),
    ]
    if (!cwd && !values) this.#lastSessionOptions = options
    return options
  }

  async #listFeatures(): Promise<CodexProtocol.v2.ExperimentalFeature[]> {
    if (this.#idleStopped) return this.#lastFeatures
    const features: CodexProtocol.v2.ExperimentalFeature[] = []
    let cursor: string | null = null
    do {
      const page: CodexProtocol.v2.ExperimentalFeatureListResponse = await this.#server.request(
        'experimentalFeature/list',
        { cursor, limit: 200 },
      )
      features.push(...page.data)
      cursor = page.nextCursor
    } while (cursor)
    this.#lastFeatures = features
    return features
  }

  async getAccount(): Promise<AccountStatus> {
    const restoredAccount = this.health().state !== 'ready' ? this.#restored?.account : undefined
    if (restoredAccount) return {
      accounts: this.#unverifiedIdleAccount ? [] : restoredAccount.accounts,
      signInMethods: signInMethods(null).filter(method => restoredAccount.signInFlows?.includes(method.flow)),
      ...(this.#unverifiedIdleAccount ? { unchecked: true } : restoredAccount.signInNotRequired ? { signInNotRequired: true } : {}),
    }
    if (this.#idleStopped && this.#unverifiedIdleAccount && !this.#lastAccount) {
      return { accounts: [], signInMethods: [], unchecked: true }
    }
    if (this.#idleStopped && !this.#everStarted) throw new Error('Account status is not known yet; start the runtime first.')
    if (this.#idleStopped && this.#lastAccount) return this.#unverifiedIdleAccount
      ? { accounts: [], signInMethods: this.#lastAccount.signInMethods, unchecked: true }
      : this.#lastAccount
    const epoch = this.#accountEpoch
    const [response, forced] = await Promise.all([
      this.#server.request('account/read', {}),
      this.#forcedLoginMethod(),
    ])
    if (this.#unverifiedIdleAccount && epoch !== this.#accountEpoch) {
      return { accounts: [], signInMethods: signInMethods(forced), unchecked: true }
    }
    this.#lastAccount = response.account === null && response.requiresOpenaiAuth === false
      ? { accounts: [], signInMethods: [], signInNotRequired: true }
      : { accounts: mapAccount(response.account), signInMethods: signInMethods(forced) }
    return this.#lastAccount
  }

  accountIdentityGeneration(): number { return this.#identityEpoch }

  async accountIdentitySnapshot(): Promise<{ key: string; generation: number } | null> {
    if (this.#disposed || this.#server.state.type !== 'ready') return null
    const action = this.#identityActionEpoch
    const server = this.#server
    try {
      let generation = this.#identityEpoch
      let answer = await server.request('accountSession/list', { refreshWorkspaceMetadata: false }, { timeoutMs: 5_000 })
      const keyOf = (answer: CodexProtocol.v2.AccountSessionsResponse): string | null => {
        const id = answer.activeSessionId
        if (typeof id !== 'string' || !id.trim() || !Array.isArray(answer.sessions) || answer.sessions.some(session => !session || typeof session.sessionId !== 'string' || !session.sessionId.trim() || typeof session.isActive !== 'boolean')) return null
        const active = answer.sessions.filter(session => session.isActive === true)
        if (!id || active.length !== 1 || active[0]?.sessionId !== id || answer.sessions.filter(session => session.sessionId === id).length !== 1) return null
        const { userId, selectedWorkspaceAccountId: workspace } = active[0]
        if (typeof userId !== 'string' || typeof workspace !== 'string' || !userId.trim() || !workspace.trim() || userId !== userId.trim() || workspace !== workspace.trim() || userId.length > 4096 || workspace.length > 4096) return null
        const key = createHash('sha256').update(JSON.stringify(['codex-session-v1', userId, workspace])).digest('hex')
        return `codex-session-v1:${key}`
      }
      if (!keyOf(answer) || action !== this.#identityActionEpoch || server !== this.#server || this.#server.state.type !== 'ready') return null
      if (generation !== this.#identityEpoch) {
        generation = this.#identityEpoch
        answer = await server.request('accountSession/list', { refreshWorkspaceMetadata: false }, { timeoutMs: 5_000 })
        if (action !== this.#identityActionEpoch || server !== this.#server || generation !== this.#identityEpoch || this.#server.state.type !== 'ready') return null
      }
      const key = keyOf(answer)
      if (key === null) return null
      return { key, generation }
    } catch { return null }
  }

  /**
   * `forced_login_method` from the effective configuration, or null when it is
   * unset or unreadable. A config that cannot be read should not make the
   * account unreadable too; it only means no method is forbidden.
   */
  async #forcedLoginMethod(): Promise<CodexProtocol.ForcedLoginMethod | null> {
    try {
      const response = await this.#server.request('config/read', {})
      this.#config = response.config
      return response.config.forced_login_method ?? null
    } catch {
      return null
    }
  }

  /**
   * Starts a ChatGPT sign-in. Codex runs the OAuth callback server and the
   * device-code poll itself; what comes back is only what the interface must
   * show. Codex allows one login at a time and cancels the previous one when
   * another starts, which arrives as a failed `account/loginCompleted` for the
   * old id — the interface is expected to ignore ids it did not start.
   */
  async login(method: string, beforeStart?: () => void): Promise<LoginStart> {
    this.#identityEpoch++
    this.#identityActionEpoch++
    const params = loginParamsFor(method)
    if (!params) {
      throw new Error(`Sign-in method ${JSON.stringify(method)} cannot be started from the interface.`)
    }
    beforeStart?.()
    const response = await this.#server.request('account/login/start', params)
    return mapLoginStart(response)
  }

  /**
   * Abandons a sign-in. Codex answers `notFound` for a login it has already
   * superseded and a JSON-RPC error for an id it never issued; both mean the
   * same thing to the caller — nothing is in flight under that id — so
   * neither is surfaced. Nor is a server that is not up: a sign-in lives in
   * the server that started it, and ended with it.
   */
  async cancelLogin(loginId: string): Promise<void> {
    if (this.#server.state.type !== 'ready') return
    try {
      await this.#server.request('account/login/cancel', { loginId })
    } catch (error) {
      if (error instanceof CodexRpcError && /invalid login id/i.test(error.message)) return
      throw error
    }
  }

  async logout(): Promise<void> {
    this.#identityEpoch++
    this.#identityActionEpoch++
    await this.#server.request('account/logout', undefined)
    if (this.#unverifiedIdleAccount) {
      this.#accountEpoch++
      this.#lastAccount = null
    }
  }

  /**
   * Skills, flattened across the roots Codex scanned.
   *
   * Codex reports them per working directory; the UI wants one list, and a skill
   * available from two roots is still one skill.
   */
  async loadout(session: SessionId, cwd: string): Promise<RuntimeLoadout> {
    const missing = (part: string): RuntimeLoadoutPart => ({ reported: false, reason: `This agent does not report its ${part}.` })
    const read = async (call: () => Promise<RuntimeLoadoutPart>): Promise<RuntimeLoadoutPart> => {
      try { return await call() } catch (error) {
        return { reported: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
    // No idle/restored listSkills fallback: a loadout belongs to a live handle.
    if (this.health().state !== 'ready') throw new Error('The agent is not ready to report its loadout.')
    const [skills, mcp] = await Promise.all([
      this.info.capabilities.skills ? read(async () => ({ reported: true, more: 0,
        items: (await this.listSkills(cwd)).map(skill => ({ name: skill.name, group: null,
          origin: skill.scope ?? null, path: skill.path ?? null, tokens: null, count: null, enabled: skill.enabled })),
      })) : missing('skills'),
      this.info.capabilities.mcp ? read(async () => {
        const items = []
        let cursor: string | null = null, more = 0
        const cursors = new Set<string>()
        const deadline = Date.now() + 3000
        do {
          const remaining = deadline - Date.now()
          if (remaining <= 0) throw new Error('The agent did not finish reporting its MCP servers within 3 seconds.')
          // The control catalogue cannot describe a thread's frozen selection.
          const page: CodexProtocol.v2.ListMcpServerStatusResponse = await this.#server.request('mcpServerStatus/list', {
            threadId: session, detail: 'toolsAndAuthOnly', cursor, limit: 500,
          }, { timeoutMs: remaining })
          for (const server of page.data) {
            const status = mcpStatus(server)
            if (items.length < 500) items.push({ name: server.name, group: null, origin: null,
              path: null, tokens: null, count: Object.keys(server.tools).length, enabled: null,
              ...(status ? { status } : {}) })
            else more++
          }
          cursor = page.nextCursor
          if (cursor) {
            if (cursors.has(cursor)) throw new Error('The agent repeated an MCP server page cursor.')
            cursors.add(cursor)
          }
        } while (cursor)
        return { reported: true, items, more }
      }) : missing('MCP servers'),
    ])
    return { approximate: false, source: 'skills/list; mcpServerStatus/list', skills, mcp,
      memory: missing('memory files'), agents: missing('agents') }
  }

  async listSkills(cwd?: string): Promise<readonly SkillInfo[]> {
    if (!cwd && this.health().state !== 'ready' && this.#restored?.commands) return this.#restored.commands
    const key = cwd ?? ''
    if (this.#idleStopped) {
      const skills = this.#lastSkills.get(key)
      if (!skills) throw new Error('Skills have not been read for this folder; start the runtime first.')
      return skills
    }
    try {
      const response = await this.#server.request('skills/list', cwd ? { cwds: [cwd] } : {})
      const seen = new Map<string, SkillInfo>()
      for (const entry of response.data) {
        for (const skill of entry.skills) {
          if (seen.has(skill.name)) continue
          seen.set(skill.name, {
            name: skill.name,
            description: skill.description ?? '',
            enabled: skill.enabled !== false,
            path: skill.path ?? null,
            // The scope word (`user`/`repo`/`system`/`admin`), not the cwd it
            // was scanned from — a list of 100 rows all "scoped" to the same
            // folder said nothing.
            scope: skill.scope,
            ...(skill.interface?.displayName ? { displayName: skill.interface.displayName } : {}),
            shortDescription: skill.shortDescription ?? skill.interface?.shortDescription ?? null,
            // The installed skill's own icon file, inlined. `iconSmallUrl` is
            // remote and the renderer's CSP forbids remote images, so it is
            // not read — see the note in `extensions.ts`.
            iconUrl: iconDataUri(skill.interface?.iconSmall),
            brandColor: skill.interface?.brandColor ?? null,
          })
        }
      }
      const result = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
      this.#lastSkills.set(key, result)
      return result
    } catch (error) {
      // Not swallowed into an empty list: "none" is Codex's answer to give,
      // and this reply is treated as the agent's own report — the library's
      // reach column lets it outrank the disk, so a broken server returning
      // [] here would paint every skill on disk as unreachable for Codex.
      // Callers that only render skills already treat a throw as "no list".
      throw error instanceof Error ? error : new Error(String(error))
    }
  }

  /**
   * `AgentRuntime.listSkillProblems`: the definitions Codex read and refused.
   *
   * `skills/list` answers with an `errors` array beside the skills — one
   * entry per file, naming the file and the reason. This adapter used to
   * drop it, and dropping it is what left the library unable to tell a
   * definition an agent will never load from one it has not re-read yet.
   *
   * Never throws: a problem list is an extra, and a caller that cannot get
   * one is exactly as informed as it was before the method existed. The
   * *skills* list is the one whose silence would be a lie, and it still
   * throws for that reason.
   */
  async listSkillProblems(cwd?: string): Promise<readonly SkillProblem[]> {
    const key = cwd ?? ''
    if (this.#idleStopped) return this.#lastSkillProblems.get(key) ?? []
    try {
      const response = await this.#server.request('skills/list', cwd ? { cwds: [cwd] } : {})
      const seen = new Map<string, SkillProblem>()
      for (const entry of response.data) {
        for (const problem of entry.errors ?? []) {
          if (!problem.path || seen.has(problem.path)) continue
          seen.set(problem.path, { path: problem.path, message: problem.message })
        }
      }
      const result = [...seen.values()]
      this.#lastSkillProblems.set(key, result)
      return result
    } catch {
      return []
    }
  }

  /** Enables or disables a skill; Codex writes it into config and re-scans. */
  async setSkillEnabled(
    skill: { readonly path?: string | null; readonly name: string },
    enabled: boolean,
  ): Promise<void> {
    await this.#server.request('skills/config/write', {
      ...(skill.path ? { path: skill.path } : { name: skill.name }),
      enabled,
    })
  }

  /** Configured hooks with their trust state, flattened across the scanned roots. */
  async listHooks(cwd?: string): Promise<readonly HookInfo[]> {
    // A failed read must reach the caller's retry state; only a successful
    // hooks/list answer can establish that no hooks are configured.
    const response = await this.#server.request('hooks/list', cwd ? { cwds: [cwd] } : {})
    const seen = new Map<string, HookInfo>()
    for (const entry of response.data) {
      for (const hook of entry.hooks) {
        if (seen.has(hook.key)) continue
        seen.set(hook.key, {
          id: hook.key,
          event: hook.eventName,
          source: hook.source,
          trust: hook.trustStatus,
          enabled: hook.enabled,
          managed: hook.isManaged,
        })
      }
    }
    return [...seen.values()]
  }

  /** A rolling limits update keeps the credit cap the last reading saw; see `keepObservedCap`. */
  #withObservedCap(event: AgentEvent): AgentEvent {
    if (event.type !== 'limits/updated') return event
    const limits = keepObservedCap(this.#lastRateLimits, event.limits)
    this.#lastRateLimits = limits
    return limits === event.limits ? event : { ...event, limits }
  }

  async getRateLimits(): Promise<RateLimits | null> {
    if (this.#idleStopped) return this.#lastRateLimits
    try {
      const response = await this.#server.request('account/rateLimits/read', undefined)
      const snapshot = (response as unknown as { rateLimits?: CodexProtocol.v2.RateLimitSnapshot })
        .rateLimits
      const limits = snapshot ? mapRateLimits(snapshot) : null
      this.#lastRateLimits = limits
      return limits
    } catch {
      // Rate limits are advisory; a provider that does not meter should not
      // make the whole settings pane fail to load.
      return null
    }
  }

  /** Codex's account-wide activity, across machines; advisory and unavailable on older servers. */
  async getAccountActivity(): Promise<AccountActivity | null> {
    if (this.#idleStopped) return this.#lastAccountActivity
    try {
      const response = await this.#server.request('account/usage/read', {})
      const activity = mapAccountActivity(response)
      this.#lastAccountActivity = activity
      return activity
    } catch {
      // This account-wide endpoint is advisory; older servers and signed-out
      // accounts may not provide it, and must not affect the usage report.
      return null
    }
  }

  // ------------------------------------------------------------------ history

  /**
   * The stored threads, with the ones open here laid over them.
   *
   * Codex lists a thread once it has something stored about it, which is not
   * true of a thread that is *working* on its first turn: `thread/start`
   * writes nothing, so a conversation someone is watching run was missing
   * from the list — no row, no place in the "Working" band — until its turn
   * ended. A live session knows its own name, its opening ask and whether a
   * turn is running, so it answers for itself and the stored row (once there
   * is one) is the fallback rather than the only source.
   *
   * Only on the first page: later pages are Codex's alone, or a live row
   * would repeat itself down the list.
   */
  /**
   * The block labels this adapter writes itself, which no conversation is
   * named by. Read from the registry on every call rather than kept, because
   * a plugin can be enabled or disabled while the runtime is up.
   *
   * One predicate for every producer of a preview here — the list, the
   * search, `readSession` and the `session/started` event. Two of them had it
   * and two did not, which is a conversation that answers to one name in the
   * sidebar and another the moment it is opened (review of #231, round 3).
   *
   * Once per invocation, never once per row. The registry cannot change while
   * a synchronous `map` runs, so a page of forty conversations needs one walk
   * of it, not forty (#274).
   */
  #automatic(): (label: string) => boolean {
    return automaticContext(this.#capabilities)
  }

  #invalidateHistory(): void {
    this.#listingEpoch += 1
    this.#lastListings.clear()
  }

  #listingKey(query: ListSessionsQuery = {}): string {
    return JSON.stringify([query.archived === 'only', query.cursor ?? null, query.pageSize ?? 40])
  }

  canReadWhileIdle(read: IdleRuntimeRead): boolean {
    switch (read.method) {
      case 'listSessions': return this.#lastListings.has(this.#listingKey(read.query))
      case 'defaultSessionOptions': return (!read.cwd && !read.values && this.#restored?.sessionOptions !== undefined) || this.#lastDefaults.has(read.cwd ?? homedir())
      case 'listSkills': return (!read.cwd && this.#restored?.commands !== undefined) || this.#lastSkills.has(read.cwd ?? '')
      case 'listSkillProblems': return this.#lastSkillProblems.has(read.cwd ?? '')
    }
  }

  async listSessions(query: ListSessionsQuery = {}): Promise<Page<SessionSummary>> {
    const onlyArchived = query.archived === 'only'
    const key = this.#listingKey(query)
    const inFolder = (page: Page<SessionSummary>): Page<SessionSummary> => query.cwd
      ? { ...page, data: page.data.filter((summary) => summary.cwd === query.cwd) }
      : page
    if (this.#idleStopped) {
      const page = this.#lastListings.get(key)
      if (!page) throw new Error('This history page has not been read; start the runtime first.')
      return inFolder(page)
    }
    const epoch = this.#listingEpoch, asked = ++this.#listingsAsked
    const response = await this.#server.request('thread/list', {
      cursor: query.cursor ?? null,
      limit: query.pageSize ?? 40,
      // Codex reads this as a side, not as an inclusion: true returns the
      // archived threads and nothing else, which is what `only` means.
      archived: onlyArchived,
    })
    const skip = this.#automatic()
    const stored = response.data.map((thread) => mapSummary(thread, this.#id, skip))
    // Archived in Codex's own window while it is open here: the ordinary list stops showing it too.
    // Taken out again there, it comes back. What was archived from here answers to `archiveSession` alone.
    if (epoch === this.#listingEpoch) for (const { id } of stored) {
      if (!onlyArchived) {
        // Only a list asked for since then knows better: an older one can still be on its way.
        if (asked > (this.#archivedElsewhere.get(id) ?? Infinity)) { this.#archivedElsewhere.delete(id); this.#archived.delete(id) }
      } else if (this.#sessions.has(id) && !this.#archived.has(id)) { this.#archived.add(id); this.#archivedElsewhere.set(id, asked) }
    }
    const live =
      query.cursor
        ? []
        : [...this.#sessions.values()]
            .map((session) => session.summary())
            // A thread open here belongs on whichever side it was archived
            // to, the same as a stored one: out of the ordinary list once it
            // is archived, and into the archive's.
            .filter((summary) => this.#archived.has(summary.id) === onlyArchived)
    const data = [
      ...live,
      ...stored.filter((row) => !live.some((summary) => summary.id === row.id)),
    ]
    const result = { data: data.sort((a, b) => b.updatedAt - a.updatedAt), nextCursor: response.nextCursor }
    if (epoch === this.#listingEpoch) this.#lastListings.set(key, result)
    return inFolder(result)
  }

  async searchSessions(query: string): Promise<Page<SessionSummary>> {
    const response = await this.#server.request('thread/search', { searchTerm: query })
    const skip = this.#automatic()
    return {
      data: response.data.map((result) => mapSummary(result.thread, this.#id, skip)),
      nextCursor: response.nextCursor,
    }
  }

  async sourceOf(id: SessionId) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) return null
    const metadata = async (path: string) => {
      try { const facts = await stat(path); return { path, mtimeMs: facts.mtimeMs, size: facts.size } }
      catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
        throw error
      }
    }
    const known = this.#sourcePaths.get(id)
    if (known) { const source = await metadata(known); if (source) return source }
    const path = await findRollout(this.#codexHome, id, true)
    if (!path) return null
    this.#sourcePaths.set(id, path)
    return metadata(path)
  }

  /**
   * Reads a full transcript without making the session live.
   *
   * The thread first, without its turns, for how it keeps its history; then
   * its history, read the way that says (`readHistory`). Reading it whole in
   * one call is what Codex deprecated for a paginated thread — every thread
   * it has started since 0.151.0 — and each one opened here raised the
   * deprecation as a toast.
   */
  async readSession(id: SessionId): Promise<Session> {
    let thread: CodexProtocol.v2.Thread
    try {
      const { thread: head } = await this.#server.request('thread/read', { threadId: id })
      if (head.path) this.#sourcePaths.set(id, head.path)
      thread = { ...head, turns: await readHistory(this.#server, head) }
    } catch (error) {
      // Codex refuses a whole thread over one item it cannot deserialize — a
      // rollout saved by a newer build. The file itself still reads line by
      // line; a recovered transcript beats an unopenable conversation.
      const recovered = await salvageSession(this.#codexHome, this.#id, id)
      if (recovered) {
        this.#logger?.warn?.(`codex thread/read failed for ${id}; salvaged from the rollout`, {
          error: error instanceof Error ? error.message : String(error),
        })
        return recovered
      }
      throw error
    }
    const home = this.#codexHome ?? join(homedir(), '.codex')
    const inside = (folder: string) => {
      if (!thread.path) return false
      const path = relative(join(home, folder), thread.path)
      return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
    }
    const archived = inside('archived_sessions') ? true : inside('sessions') ? false : undefined
    return { ...(archived === undefined ? {} : { archived }), ...mapSession(thread, {
      runtime: this.#id,
      skip: this.#automatic(),
      service: (provider) => this.#serviceNamed(provider, thread.id),
      // Whole by construction when paged. A turn read whole says for itself,
      // and no Codex measured has answered one short.
      itemsLoaded: thread.turns.every((turn) => turn.itemsView === 'full'),
      // Codex answers `thread/read` with no token figures whatsoever, so the
      // last ones it reported are carried across from the live session — the
      // read path `AcpSession` already has. A thread this process never
      // opened has none, and the ring stays off until its next turn.
      usage: this.#sessions.get(id)?.usage ?? null,
    }) }
  }

  async archiveSession(id: SessionId, archived: boolean): Promise<void> {
    if (archived) await this.#server.request('thread/archive', { threadId: id })
    else await this.#server.request('thread/unarchive', { threadId: id })
    // A thread archived while it is still open here would otherwise keep the
    // row `listSessions` lays over Codex's page: Codex stops listing it, and
    // the live overlay would put it straight back.
    if (archived) this.#archived.add(id)
    else this.#archived.delete(id)
    this.#archivedElsewhere.delete(id)
    this.#invalidateHistory()
  }

  async deleteSession(id: SessionId): Promise<void> {
    const live = this.#sessions.get(id)
    if (live) {
      await live.close().catch(() => {})
      this.#sessions.delete(id)
    }
    this.tasks.forget(id)
    this.#approvals.abandonSession(id, 'The conversation was deleted.')
    await this.#server.request('thread/delete', { threadId: id })
    this.#archived.delete(id)
    this.#archivedElsewhere.delete(id)
    this.#invalidateHistory()
  }

  /** Threads archived while open here, so the overlay below leaves them out. */
  readonly #archived = new Set<string>()
  /** Those of them that Codex's archived list told of, not `archiveSession`, and which of the lists asked for it was. */
  readonly #archivedElsewhere = new Map<string, number>()
  #listingsAsked = 0

  // ------------------------------------------------------------ live sessions

  /** On an app-server of its own, so it neither keeps the shared one awake nor waits for it. */
  async openManager(options: ManagerSessionOptions): Promise<ManagerSession> {
    if (this.#disposed) throw new ManagerError('failed', 'The agent has stopped.')
    if (!this.info.manager) throw new ManagerError('not-held', 'This version of the agent cannot be held to managing only.')
    const manager = await CodexManager.open(this.#managerServer, options, async () => (await this.#server.request('account/read', {})).account)
    this.#managers.add(manager)
    manager.onEnd(() => this.#managers.delete(manager))
    if (this.#disposed) { await manager.close(); throw new ManagerError('failed', 'The agent has stopped.') }
    return manager
  }

  /**
   * Both read the sign-in in Codex's own folder, so they part only over what the conversations' process is given beside
   * it, a token or a key by variable, or over another provider. Codex takes `OPENAI_API_KEY` only where nobody signed in
   * with ChatGPT, and says itself which of the two it is on. On a key it is not the person's sign-in but their money.
   */
  async managerSharesAccount({ id, cwd }: { readonly id: SessionId; readonly cwd: string | null }): Promise<boolean> {
    if (this.#sessions.get(String(id))?.modelProvider !== 'openai') return false
    const given = Object.entries(this.#launch.env).filter(([name, value]) => value?.trim() && /^(?:OPENAI|CODEX)_/.test(name) && /KEY|TOKEN|SECRET|AUTH/.test(name)).map(([name]) => name)
    if (given.some(name => name !== 'OPENAI_API_KEY')) return false
    try {
      await this.#providerRead
      if (this.#provider !== 'openai' || await this.#resolveProvider(cwd ?? undefined) !== 'openai') return false
      const { account } = await this.#server.request('account/read', {})
      return account?.type === 'chatgpt'
    } catch { return false }
  }

  createSession(options: SessionOptions, created?: (id: SessionId) => void): Promise<AgentSession> {
    return this.#opened(() => this.#createSession(options, created))
  }

  async #createSession(options: SessionOptions, created?: (id: SessionId) => void): Promise<AgentSession> {
    const projection = new ToolProjection()
    const dynamicTools = this.#projectTools(projection, { workspaceRoot: options.cwd }, options.withheldTools)
    const { start, after } = await this.#startParamsFor(options)
    // Only a thread on the provider the catalogue describes can be told its model.
    // A model that came only from the chosen profile is not a person's pick: it
    // is held to the same check as the configured one, as the picker holds it.
    const picked = options.model || options.options?.['model']
    const fromProfile = !picked && start.model && profileSelection(options.options) ? start.model : undefined
    if ((!start.model || fromProfile) && !start.modelProvider && !start.config?.['model_provider']) {
      const served = await this.#servedModelFor(options.cwd, fromProfile)
      if (served) start.model = served
    }
    const gitCaller = await this.#steerStart(options.cwd, start)
    const response = await this.#server.request('thread/start', {
      cwd: options.cwd,
      ...(dynamicTools.length > 0 ? { dynamicTools } : {}),
      ...(options.workspaceRoots ? { runtimeWorkspaceRoots: [...options.workspaceRoots] } : {}),
      ...(options.ephemeral ? { ephemeral: true } : {}),
      ...this.#developerInstructions(),
      ...start,
    }).catch((error: unknown) => { throw refusedToOpen(error) })
    const session = await this.#register(response.thread, stateFromStartResponse(response), projection, {
      created: true,
      onCreated: created,
      route: options.route ?? null,
      environment: options.environment,
      runtimeServers: options.runtimeServers,
    })
    if (gitCaller) this.#onGitSession?.(gitCaller, String(session.id))
    return this.#applyAfterStart(session, after)
  }

  /**
   * A new thread set up like `like`, for work that has to leave `like` as it
   * is — the review on a side thread (`CodexSession.review`).
   *
   * Started as a new conversation is: this desk's plugin tools and standing
   * instruction, and registered here, so its turns, approvals and settings
   * reach the interface like any other thread's. It is set up with what Codex
   * last said of `like`, and with `like`'s route when it has one; both speak
   * in `config`, the sandbox its details and the route its provider. A
   * sandbox the start could not say follows as a settings update, and so do
   * mode and effort, each only where the new thread does not already have it
   * — judged just before it is sent, because a mode brings an effort with it,
   * so an effort that matched at the start may not once the mode has moved.
   * One Codex refuses closes the thread and says why, as a new
   * conversation's would.
   */
  async #startBeside(like: CodexSession): Promise<CodexSession> {
    const { start, route, sandbox, after, environment } = like.startLike()
    const projection = new ToolProjection()
    const dynamicTools = this.#projectTools(projection, { workspaceRoot: start.cwd })
    const routed = route ? routeParams(route) : null
    const native = this.#runtimeServers.get(like.id)
    const selection = await this.#startParamsFor({ cwd: start.cwd, ...(native !== undefined ? { runtimeServers: native } : {}) })
    const beside = { config: environment
      ? codexEnvironmentConfig({ ...start.config, ...routed?.config, ...selection.start.config }, environment)
      : { ...start.config, ...routed?.config, ...selection.start.config } }
    const gitCaller = await this.#steerStart(start.cwd, beside)
    const response = await this.#server.request('thread/start', {
      ...start,
      ...(routed ? { modelProvider: routed.modelProvider } : {}),
      ...(Object.keys(beside.config).length > 0 ? beside : {}),
      ...(dynamicTools.length > 0 ? { dynamicTools } : {}),
      ...this.#developerInstructions(),
    })
    const session = await this.#register(response.thread, stateFromStartResponse(response), projection, {
      created: true,
      route,
      environment,
      runtimeServers: native,
    })
    if (gitCaller) this.#onGitSession?.(gitCaller, String(session.id))
    try {
      if (sandbox) await session.setSandbox(sandbox)
      for (const [id, value] of after) {
        if (findOption(session.options(), id)?.currentValue === value) continue
        await session.setOption(id, value)
      }
    } catch (error) {
      await session.close()
      throw error
    }
    return session
  }

  /** Conversations whose next open must not join the thread Codex may still have loaded; a new process has none. */
  readonly #afresh = new Set<string>()

  openAfresh(id: SessionId): void {
    if (this.#server.state.type === 'ready') this.#afresh.add(id)
  }

  /**
   * Waits until Codex no longer has the thread loaded. An unsubscribe says whether it does, and `thread/closed` when it
   * stops; one that is still loaded at the end is refused rather than joined, with every yes it was given.
   */
  async #closedForGood(id: SessionId, check: () => void): Promise<void> {
    const until = Date.now() + this.#afreshMs
    let said = false
    try {
      while (this.#afresh.has(id)) {
        await this.#sessions.get(id)?.close()
        if (await this.#unsubscribe(id) === 'notLoaded') return
        check()
        const left = until - Date.now()
        if (left <= 0) throw new Error('its earlier session has not ended yet. Try again in a minute, or restart HarnessDesk.')
        // Codex takes up to its minute: whoever has a message waiting is told what for.
        if (!said) { said = true; this.#emit({ type: 'session/status', sessionId: id, status: { type: 'idle', endingEarlier: true } }) }
        // Without an answer nothing says the close will be announced, so it is asked again soon.
        const closed = this.#releases.closed(id)
        await new Promise<void>((resolve) => {
          const later = setTimeout(resolve, closed ? left : Math.min(left, CLOSING_WAIT_MS))
          void closed?.then(() => { clearTimeout(later); resolve() })
        })
        check()
      }
    } finally {
      if (said) this.#emit({ type: 'session/status', sessionId: id, status: { type: 'idle' } })
    }
  }

  resumeSession(id: SessionId, options: Partial<SessionOptions> = {}): Promise<AgentSession> {
    return this.#opened(() => this.#resumeSession(id, options))
  }

  async #resumeSession(id: SessionId, options: Partial<SessionOptions>, track?: ResumeTrack): Promise<AgentSession> {
    const check = () => { if (track?.abandoned || !track && this.#resumeOwners.get(id)?.track?.abandoned) throw new Error('The reopen was given up.') }
    check()
    await this.#closingSessions.get(id)
    check()
    const frozenServers = this.#runtimeServers.get(id)
    if (frozenServers !== undefined) {
      if (options.runtimeServers !== undefined && JSON.stringify(options.runtimeServers) !== JSON.stringify(frozenServers)) throw new Error('A conversation cannot change its native server selection.')
      options = { ...options, runtimeServers: frozenServers }
    }
    if (options.runtimeServers !== undefined && this.#sessions.has(id) && frozenServers === undefined) throw new Error('An already-open conversation cannot acquire a native server selection.')
    const held = this.#environments.get(id)
    if (
      held &&
      options.environment &&
      JSON.stringify(held) !== JSON.stringify(laneEnvironmentOf(options.environment))
    ) {
      throw new Error('A live session cannot change its lane environment.')
    }
    if (options.environment && this.#sessions.has(id) && !held) {
      throw new Error('An already-open session cannot acquire a lane environment.')
    }
    if (held && !options.environment) options = { ...options, environment: held }
    await this.#closedForGood(id, check)
    check()
    const existing = this.#sessions.get(id)
    if (existing) return existing
    options = await this.#nativeSelectionFolder(id, options)
    check()
    const { start, after } = await this.#startParamsFor(options)
    check()
    const gitCaller = await this.#steerStart(options.cwd, start)
    check()
    let response: CodexProtocol.v2.ThreadResumeResponse
    try {
      if (track) track.effect = true
      response = await this.#resumeThread({
        threadId: id,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        // The extra folders a reopen is given are sent as a first open sends them, not left to whatever the thread had.
        ...(options.workspaceRoots ? { runtimeWorkspaceRoots: [...options.workspaceRoots] } : {}),
        ...this.#developerInstructions(),
        ...start,
        // The caller reads the transcript itself (`readSession`), and asked
        // for here a paginated thread's turns draw a deprecationNotice.
        excludeTurns: true,
      })
    } catch (error) {
      if (track && error instanceof CodexRpcError) track.refused = true
      // Codex's own words: "session <id> is archived. Run `codex unarchive <id>` to unarchive it first."
      if (error instanceof CodexRpcError && /\bis archived\b/.test(error.message)) {
        throw new SessionArchivedError(`This conversation is archived in ${this.#name}. Unarchive it to continue it.`)
      }
      throw (await this.#busyOr(error, id)) ?? error
    }
    check()
    // Subscribed again: a thread that was waiting out its minute stays loaded.
    this.#releases.cancel(id)
    this.#afresh.delete(id)
    // An older close no longer owns this root's descendants, even while registering.
    this.#delegateSweeps.delete(id)
    // `dynamicTools` is only accepted on thread/start, so a resumed thread keeps
    // whatever tool set it was created with, which the desk did not keep. What
    // the desk has as the thread opens here is the line a plugin installed
    // while it is open is measured from (`unofferedTools`).
    const state = stateFromStartResponse(response)
    const offered = new ToolProjection()
    this.#projectTools(offered, { workspaceRoot: state.cwd })
    const session = await this.#register(response.thread, state, offered, {
      route: options.route ?? null,
      environment: options.environment,
      runtimeServers: options.runtimeServers,
      ...(track ? { resumeTrack: track } : {}),
    })
    check()
    if (gitCaller) this.#onGitSession?.(gitCaller, String(session.id))
    if (response.thread.status.type === 'active') {
      try { await session.recoverActiveTurn(); check() }
      catch (error) { if (!track?.abandoned) await session.close(); throw error }
    }
    return this.#applyAfterStart(session, after, check, () => !!track?.abandoned)
  }

  /** The desk's standing instruction as a thread verb's field, or nothing when there is none. */
  #developerInstructions(): { developerInstructions?: string } {
    const text = this.#instructions?.().trim() ?? ''
    return text === '' ? {} : { developerInstructions: text }
  }

  /**
   * Codex's "already has an active writer", turned into something a person can
   * act on — or `null` when the refusal was about something else.
   *
   * Only one process may write a thread, and every Codex on the machine shares
   * one home, so the holder is as likely to be the desktop app or a terminal
   * as it is to be another account here. The host names the accounts it runs
   * itself; this names anything else it can find. See `writer-lock.ts`.
   */
  async #busyOr(error: unknown, id: SessionId): Promise<SessionBusyError | null> {
    if (!isBusyRefusal(error)) return null
    const holder = await holderOf(this.#codexHome, id)
    this.#logger?.info?.('codex refused a thread another writer holds', {
      runtime: this.#id,
      session: String(id),
      ...(holder ? { holder } : {}),
    })
    return new SessionBusyError(
      `This conversation is open in ${holder ?? `another ${this.#name}`}, which is the only one that can continue it.`,
      holder,
    )
  }

  /**
   * Forks a thread, arriving with the history it copied: the fork is shown
   * from the turns its `session/started` carries, and nothing reads it again.
   * Those turns are read the way the fork keeps them (`readHistory`), not
   * taken from `thread/fork` itself — asked for there, a paginated source's
   * are answered with a deprecationNotice.
   */
  forkSession(id: SessionId, options: Partial<SessionOptions> = {}): Promise<AgentSession> {
    return this.#opened(() => this.#forkSession(id, options))
  }

  async #forkSession(id: SessionId, options: Partial<SessionOptions>): Promise<AgentSession> {
    const runtimeServers = options.runtimeServers ?? this.#runtimeServers.get(id)
    if (runtimeServers !== undefined) options = { ...options, runtimeServers }
    const environment = options.environment ?? this.#environments.get(id)
    if (environment) options = { ...options, environment }
    options = await this.#nativeSelectionFolder(id, options)
    const { start, after } = await this.#startParamsFor(options)
    const gitCaller = await this.#steerStart(options.cwd, start)
    const response = await this.#server.request('thread/fork', {
      threadId: id,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      // A branch is a new thread: it is sent the extra folders it is asked for, as a first open is.
      ...(options.workspaceRoots ? { runtimeWorkspaceRoots: [...options.workspaceRoots] } : {}),
      ...this.#developerInstructions(),
      ...start,
      excludeTurns: true,
    })
    const history = await this.#forkedHistory(response.thread)
    // A branch keeps the tools its thread had, as a resumed thread does.
    const state = stateFromStartResponse(response)
    const offered = new ToolProjection()
    this.#projectTools(offered, { workspaceRoot: state.cwd })
    const session = await this.#register(
      { ...response.thread, turns: history ?? [] },
      state,
      offered,
      { route: options.route ?? null, environment: options.environment, runtimeServers: options.runtimeServers },
    )
    if (gitCaller) this.#onGitSession?.(gitCaller, String(session.id))
    if (history === null) this.#emit({
      type: 'notice', class: 'conversation', kind: 'conversation:fork', sessionId: session.id,
      level: 'warning', message: 'The branch was made, but its history could not be read. Choose it in the sidebar to load it.',
    })
    return this.#applyAfterStart(session, after)
  }

  /**
   * The turns a fork was made with. The fork exists whether or not they can
   * be read, so one that cannot is opened without them, which its
   * `session/started` already calls unloaded. Nothing reads a fork again on
   * its own, and an empty pane reads as a new conversation, so the person is
   * told what loads it: choosing it in the sidebar, which reads it
   * (`openSession`), even while it is the conversation on screen.
   */
  async #forkedHistory(fork: CodexProtocol.v2.Thread): Promise<CodexProtocol.v2.Turn[] | null> {
    try {
      return await readHistory(this.#server, fork)
    } catch (error) {
      this.#logger?.warn?.(`codex could not read the history of fork ${fork.id}`, {
        error: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  }

  /** Project configuration must be read in the source thread's folder on reopening. */
  async #nativeSelectionFolder(id: SessionId, options: Partial<SessionOptions>): Promise<Partial<SessionOptions>> {
    if (options.runtimeServers === undefined && !this.#gitEnvironment || options.cwd) return options
    const { thread } = await this.#server.request('thread/read', { threadId: id, includeTurns: false })
    return { ...options, cwd: thread.cwd }
  }

  /** A fresh caller token for the shell of each opened conversation. */
  async #steerStart(cwd: string | undefined, start: { config?: NonNullable<CodexProtocol.v2.ThreadStartParams['config']> }): Promise<string | undefined> {
    if (!cwd || !this.#gitEnvironment) return undefined
    const caller = randomUUID(), environment = await this.#gitEnvironment(cwd, caller, this.#launch.env['PATH'])
    if (!environment) return undefined
    const held = start.config?.['shell_environment_policy.set']
    start.config = { ...start.config, 'shell_environment_policy.set': { ...(held && typeof held === 'object' && !Array.isArray(held) ? held : {}), ...environment } }
    return caller
  }

  /**
   * The model a new thread must be told when it names none, or null when
   * Codex's own choice already is the one shown. A configuration can name a
   * model this Codex does not serve; the draft then shows the catalogue's
   * default (`stateFromConfig`), and a thread left to the configuration would
   * run the model the draft did not show, which the account refuses. Naming
   * the shown model keeps what runs equal to what was offered.
   */
  async #servedModelFor(cwd: string | undefined, profileModel?: string): Promise<string | null> {
    if (this.#idleStopped) return null
    try {
      const where = cwd ?? homedir()
      const [{ config }, catalog] = await Promise.all([
        this.#server.request('config/read', { cwd: where }), this.#catalog.load(where),
      ])
      const effective = profileModel ? { ...config, model: profileModel } : config
      const configured = effective.model
      if (!configured || catalog.models.some((entry) => entry.id === configured)) return null
      // Another provider's model is not in the catalogue by design.
      const provider = effective.model_provider
      if (provider && provider !== 'openai') return null
      // Unset or openai can still be redirected (a base URL in the launch
      // environment or any config layer): then the catalogue may not describe
      // the endpoint either. Only a provably OpenAI one is told its model.
      if ((await this.#resolveProvider(cwd)) !== 'openai') return null
      return stateFromConfig(effective, catalog, where).model || null
    } catch {
      return null
    }
  }

  /** Resolves the one start-only option into bounded thread config overrides. */
  async #startParamsFor(options: Partial<SessionOptions>): Promise<ReturnType<typeof startParamsFor>> {
    const selected = profileSelection(options.options)
    let profile: CodexProfile | null = null
    if (selected) {
      const entry = (await listCodexProfiles(this.#codexHome)).find((candidate) => candidate.id === selected)
      if (!entry?.profile) {
        throw new Error(entry?.error ?? `${selected}.config.toml is not an available profile.`)
      }
      profile = entry.profile
    }
    const params = startParamsFor(
      { ...options, ...(options.options ? { options: withoutProfile(options.options) } : {}) },
      profile,
    )
    if (options.runtimeServers !== undefined) {
      if (!this.#nativeServerSelection()) throw new Error('This build cannot select native servers independently for a conversation.')
      const selected = options.runtimeServers
      if (selected.length > 64 || new Set(selected).size !== selected.length) throw new Error('Choose at most 64 distinct native server names.')
      if (!selected.every(isNativeServerName)) throw new Error('Native server names use 1–128 ASCII letters, digits, underscores, colons, @, slashes, dots or hyphens.')
      const { config } = await this.#server.request('config/read', options.cwd ? { cwd: options.cwd } : {})
      const servers = config['mcp_servers']
      if (servers !== undefined && servers !== null && (typeof servers !== 'object' || Array.isArray(servers))) throw new Error('The runtime did not report its native server configuration.')
      const names = Object.keys(servers ?? {})
      for (const name of selected) if (!names.includes(name)) throw new Error(`No native server named ${name} is configured here. Restore the server or start a new Seat.`)
      const narrowed = Object.fromEntries(Object.entries(servers ?? {}).map(([name, spec]) => {
        if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('The runtime did not report a native server definition.')
        return [name, withoutConfigNulls({ ...spec, ...(!selected.includes(name) ? { enabled: false } : {}) })]
      }))
      // A whole table preserves literal names, including dots. Dotted override
      // keys split names, and quotes become literal characters in this API.
      params.start.config = { ...params.start.config, mcp_servers: narrowed }
    }
    return params
  }

  #nativeServerSelection(): boolean {
    const installation = this.#server.installation
    return installation !== null && compareVersions(installation.semver, [0, 160, 0]) >= 0
  }

  /**
   * Options the thread verbs cannot take directly are applied as settings
   * updates straight after. If one is refused the session is closed and the
   * error surfaces: a session that silently ignored part of what it was asked
   * for would be worse than none.
   */
  async #applyAfterStart(
    session: CodexSession,
    after: readonly (readonly [string, OptionValue])[],
    check: () => void = () => {},
    abandoned: () => boolean = () => false,
  ): Promise<CodexSession> {
    try {
      for (const [id, value] of after) { check(); await session.setOption(id, value); check() }
    } catch (error) {
      if (!abandoned()) await session.close()
      throw error
    }
    return session
  }

  #projectTools(
    projection: ToolProjection,
    scope: { workspaceRoot?: string },
    withheld: readonly string[] = [],
  ): CodexProtocol.v2.DynamicToolSpec[] {
    const registry = this.#capabilities
    if (!registry) return []
    return projection.build(registry, { ...scope, runtime: this.#id }, withheld)
  }

  async #register(
    thread: CodexProtocol.v2.Thread,
    state: ThreadState,
    projection: ToolProjection,
    opened: {
      /** Started here rather than resumed or forked — see `CodexSessionDeps.created`. */
      readonly created?: boolean
      readonly onCreated?: ((id: SessionId) => void) | undefined
      /** The model route it was opened on, which a thread set up like it needs again. */
      readonly route?: ResolvedModelRoute | null
      readonly environment?: Readonly<Record<string, string>> | undefined
      readonly runtimeServers?: readonly string[] | undefined
      readonly resumeTrack?: ResumeTrack
    } = {},
  ): Promise<CodexSession> {
    if (opened.resumeTrack?.abandoned) throw new Error('The reopen was given up.')
    if (thread.path) this.#sourcePaths.set(makeSessionId(thread.id), thread.path)
    const created = opened.created ?? false
    // Whatever was heard of this thread before it was opened here is over.
    this.#reviewTurns.forget(thread.id)
    let catalog: Catalog
    try { catalog = await this.#catalog.load(state.cwd) }
    catch (error) { if (!opened.resumeTrack?.abandoned) await this.#letGo(thread.id); throw error }
    if (opened.resumeTrack?.abandoned) throw new Error('The reopen was given up.')
    if (this.#server.state.type !== 'ready') {
      throw new CodexError('notRunning', 'The runtime stopped while the conversation was opening.')
    }
    if (this.#disposed) { await this.#letGo(thread.id); throw new Error(`${this.#name} has been shut down.`) }
    const session = new CodexSession({
      runtime: this.#id,
      server: this.#server,
      approvals: this.#approvals,
      thread,
      state,
      catalog,
      projection,
      created,
      route: opened.route ?? null,
      environment: opened.environment,
      startBeside: (like) => this.#opened(() => this.#startBeside(like)),
      interruptible: (threadId, turnId) => this.#reviewTurns.interruptible(threadId, turnId),
      stopDescendants: (threadId) => this.#stopDescendants(threadId),
      subagentsRunning: (threadId) => this.#subagentsRunning(threadId),
      outlasting: (threadId) => [...this.tasks.running(threadId), ...(this.#subagentsRunning(threadId) ? ['a sub-agent'] : [])],
      startSettled: () => this.#reconsiderSubagents(),
      ...(this.#settleMs !== undefined ? { settleMs: this.#settleMs } : {}),
      ...(this.#capabilities ? { capabilities: this.#capabilities } : {}),
      onReleasing: (id) => this.#releasing(id),
      onReleased: (id, status) => {
        this.#released(id, status)
        if (status !== undefined) void (this.#closingSessions.get(id) ?? Promise.resolve()).then(() => this.#letGoOfDelegates(id), () => {})
      },
      onClosed: (id, closing) => {
        if (this.#sessions.get(id) !== session) return
        this.#closingSessions.set(id, closing)
        const forgetClosing = () => {
          if (this.#closingSessions.get(id) === closing) this.#closingSessions.delete(id)
        }
        void closing.then(() => {
          forgetClosing()
          if (this.#sessions.get(id) !== session) return
          this.#forgetDelegates(id)
          this.#approvals.abandonSession(makeSessionId(id), 'The conversation was closed.')
          this.#sessions.delete(id)
          this.#ownStatus.delete(id)
          this.#outlasting.delete(id)
          this.#reviewTurns.forget(id)
          this.tasks.forget(id)
        }, forgetClosing)
      },
      emit: (event) => { if (!opened.resumeTrack?.abandoned || opened.resumeTrack.published) this.#emit(event) },
    })
    if (opened.resumeTrack?.abandoned) throw new Error('The reopen was given up.')
    if (opened.runtimeServers !== undefined) this.#runtimeServers.set(thread.id, [...opened.runtimeServers])
    if (opened.environment) this.#environments.set(thread.id, laneEnvironmentOf(opened.environment))
    if (opened.resumeTrack) opened.resumeTrack.handle = session
    this.#sessions.set(thread.id, session)
    this.#ownStatus.delete(thread.id)
    this.#outlasting.delete(thread.id)
    this.#knownCwds.add(state.cwd)
    opened.onCreated?.(session.id)
    this.#emit({
      type: 'session/started',
      session: mapSession(thread, {
        runtime: this.#id,
        skip: this.#automatic(),
        service: (provider) => keyedService(this.#config, provider),
        settings: settingsFromState(state),
        options: session.options(),
        // A thread we just started has no history to load, so its transcript
        // is complete from the first item — which is what lets the host save
        // it. Marked unloaded, a conversation's first sitting was never
        // written down, and the commands in it are the ones `thread/read`
        // does not keep.
        itemsLoaded: created,
      }),
    })
    return session
  }

  /**
   * Signing in or out changes which models and profiles exist, so every live
   * session is handed the refetched catalogue and re-declares its options.
   */
  async #refreshCatalog(): Promise<void> {
    this.#catalog.invalidate()
    for (const session of this.#sessions.values()) {
      try {
        session.noteCatalog(await this.#catalog.load(session.settings().cwd))
      } catch {
        // A session whose catalogue cannot be reloaded keeps the old one; the
        // next change will try again.
      }
    }
    this.#emit({ type: 'catalog/changed', runtime: this.#id })
  }

  /** `AgentRuntime.refreshCatalog`: the same re-read a sign-in triggers, on request. */
  async refreshCatalog(): Promise<CatalogRefresh> {
    // A dead app-server cannot be re-asked anything, and saying so is the
    // difference between a button that did nothing and a button that
    // explained itself.
    if (this.#server.state.type !== 'ready') {
      return { refreshed: false, reason: 'The Codex app-server is not running.' }
    }
    await this.#refreshCatalog()
    return { refreshed: true }
  }

  /**
   * `AgentRuntime.checkInstallation`: runs discovery again and, when it lands
   * on a different build than the one running and nothing is at work
   * (`#busy`), stops the app-server and starts it on the new one. Live sessions
   * are dropped as on any restart — Codex keeps the threads, and the host
   * resumes them — which is why work in flight makes this wait for the next call.
   */
  async checkInstallation(): Promise<InstallationCheck> {
    const running = this.#server.installation
    if (!running || this.#server.state.type !== 'ready') return { changed: false }
    let found: CodexInstallation | null
    try {
      found = await discoverCodex(this.#binaryPath)
    } catch {
      return { changed: false }
    }
    if (!found || (found.path === running.path && found.version === running.version)) {
      return { changed: false }
    }
    const report = { changed: true as const, from: running.version, to: found.version }
    if (this.#busy()) return { ...report, restarted: false }
    this.#logger?.info?.('codex changed on disk; restarting onto it', {
      from: running.version,
      to: found.version,
      path: found.path,
    })
    const owners = [...this.#resumeOwners.entries()]
    await this.#server.stop()
    this.#forgetResumeOwners(owners)
    // `stop` reports `stopped`, which the state hook treats as any other
    // exit: sessions, watches and the catalogue are dropped there.
    await this.#spawnServer()
    this.#emit({ type: 'catalog/changed', runtime: this.#id })
    return { ...report, restarted: true }
  }

  /**
   * True while stopping the app-server would cut something off: a turn in
   * flight or being started, what outlasted one, a question that waits, a
   * conversation being opened, or a program in the integrated terminal.
   */
  #busy(): boolean {
    if (this.#opening > 0 || this.#approvals.size > 0 || this.tasks.busy || this.processes.busy) return true
    return [...this.#sessions.values()].some((session) => session.activeTurnId !== null || session.starting > 0 || session.outlasting().length > 0)
  }

  /** The live session handle, if this runtime currently owns one. */
  session(id: SessionId): AgentSession | undefined {
    return this.#sessions.get(id)
  }

  // ------------------------------------------------------------------ private

  /**
   * Per-session bookkeeping that the pure notification mapper cannot do:
   * which turn is live (needed by steer and interrupt), and which diffs belong
   * to which file-change item (needed when an approval for it arrives later).
   */
  #track(notification: CodexProtocol.ServerNotification, stoppedCommands?: readonly string[]): void {
    switch (notification.method) {
      case 'thread/started': {
        const { id, parentThreadId } = notification.params.thread
        if (parentThreadId && parentThreadId !== id) {
          const root = this.#rootOf(parentThreadId)
          if (root === null) this.#delegationUncertain = true
          else this.#adopt(id, root)
        }
        return
      }
      case 'thread/settings/updated':
        this.#sessions
          .get(notification.params.threadId)
          ?.noteSettings(notification.params.threadSettings)
        return
      case 'thread/name/updated':
        this.#sessions
          .get(notification.params.threadId)
          ?.noteName(notification.params.threadName ?? null)
        return
      case 'thread/tokenUsage/updated':
        // The mapper turns this into a `usage/updated` event, which is enough
        // for a pane that is already open and nothing at all for one re-opened
        // later: `thread/read` reports no tokens, so the session is the only
        // place the last figures can be found again.
        this.#sessions
          .get(notification.params.threadId)
          ?.noteUsage(notification.params.tokenUsage)
        return
      case 'account/updated':
        this.#lastRateLimits = null
        this.#lastAccountActivity = null
        void this.#refreshCatalog()
        return
      case 'fs/changed':
        this.files.dispatch(notification.params)
        return
      case 'command/exec/outputDelta':
        this.processes.dispatch(notification.params)
        return
      case 'turn/started':
        this.#sessions.get(notification.params.threadId)?.noteTurnStarted(notification.params.turn.id)
        this.tasks.noteTurnStarted(notification.params.threadId, notification.params.turn.id)
        return
      case 'turn/completed':
        for (const call of this.#toolCalls) {
          if (call.thread === notification.params.threadId && call.turn === notification.params.turn.id) call.controller.abort()
        }
        this.#sessions.get(notification.params.threadId)?.noteTurnEnded(notification.params.turn.id)
        this.tasks.noteTurnEnded(notification.params.threadId, stoppedCommands)
        // A stopped turn's open permission requests close with it, before the turn's own end is told; its questions stay.
        this.#approvals.endTurn(notification.params.threadId, notification.params.turn.id)
        return
      case 'serverRequest/resolved':
        this.#approvals.settledByServer(notification.params.requestId)
        for (const call of this.#toolCalls) {
          if (call.thread === notification.params.threadId && call.requestId === notification.params.requestId) {
            call.settled = true
            call.controller.abort()
          }
        }
        return
      case 'item/commandExecution/terminalInteraction':
        this.tasks.noteTerminalInput(notification.params)
        return
      case 'item/started':
      case 'item/completed': {
        const item = notification.params.item
        if (notification.method === 'item/completed' && item.type === 'dynamicToolCall') {
          for (const call of this.#toolCalls) {
            if (call.thread === notification.params.threadId && call.turn === notification.params.turnId && call.id === item.id) {
              call.settled = true
              call.controller.abort()
            }
          }
        }
        if (item.type === 'userMessage') {
          this.#sessions.get(notification.params.threadId)?.noteUserInput(item.id,
            item.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'))
        }
        if (item.type === 'fileChange') {
          this.#sessions
            .get(notification.params.threadId)
            ?.recordFileChanges(item.id, item.changes)
        }
        if (item.type === 'commandExecution') {
          const session = this.#sessions.get(notification.params.threadId)
          session?.recordCommand(item.id, { command: item.command, cwd: item.cwd })
          // What Stop ends with the turn: a command it started that Codex still runs.
          session?.noteCommandItem(item.id, notification.params.turnId, item.processId ?? null,
            notification.method === 'item/started' && item.status === 'inProgress')
        }
        // How Codex links a spawned agent to its parent: the parent's own
        // spawn item names the new thread. Only a parent already placed here
        // places its children.
        // Codex 0.160 announces it with a `subAgentActivity` item instead.
        const spawned = item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent'
          ? threadIdsOf(item.receiverThreadIds)
          : item.type === 'subAgentActivity' && item.kind === 'started' ? threadIdsOf(item.agentThreadId) : []
        if (spawned.length > 0 && this.#placed(notification.params.threadId)) {
          const root = this.#rootOf(notification.params.threadId)
          if (root !== null) {
            for (const child of spawned) {
              if (child !== notification.params.threadId) this.#adopt(child, root)
            }
          }
        }
        this.tasks.noteItem(
          notification.params.threadId,
          item,
          notification.method === 'item/completed',
          notification.params.turnId,
        )
        return
      }
      case 'item/fileChange/patchUpdated':
        this.#sessions
          .get(notification.params.threadId)
          ?.recordFileChanges(notification.params.itemId, notification.params.changes)
        return
      default:
        return
    }
  }

  /**
   * Turns the opening item of a standing order back into a `notice`, the way
   * one already is for a `/model` echo (`NoticeItem`) — the turn is real, and
   * Codex still reports its opening as `userMessage` on the wire, but that
   * text is an Agent's brief, not a person's, so it must not read or title as
   * one (`CodexSession.send`, `recordAs: 'notice'`).
   */
  #deSpeak(event: AgentEvent): AgentEvent {
    if (event.type !== 'item/started' && event.type !== 'item/completed') return event
    if (event.item.type !== 'userMessage') return event
    const session = this.#sessions.get(event.sessionId)
    if (!session) return event
    const recorded = session.recordedUserInput(event.item, event.type === 'item/completed')
    const opening = session.silentOpening(event.turnId, event.item.id)
    return { ...event, item: opening ? noticeFromUserMessage(event.item, opening.kind) : recorded }
  }

  /** Counts a conversation being opened, so the process is not rested under it. */
  async #opened<T>(open: () => Promise<T>): Promise<T> {
    this.#opening++
    try {
      // A thread opened after a tool change begins must see the updated
      // configuration. That the change failed is for whoever asked for it to
      // hear; it is no reason for a conversation waiting behind it not to open.
      await this.#reloadingMcp?.catch(() => {})
      return await open()
    } finally {
      this.#opening--
    }
  }

  #changeToolServers(action: 'Reload' | 'Install', apply: () => Promise<void>): Promise<void> {
    if (this.#opening > 0) return Promise.reject(new Error(`${action} is held while a conversation opens. Try ${action} again after it opens.`))
    const count = [...this.#sessions.keys()].filter(id => this.#runtimeServers.has(id)).length
    if (count > 0) {
      const conversations = count === 1 ? 'conversation' : 'conversations'
      const close = count === 1 ? 'that conversation' : 'those conversations'
      return Promise.reject(new Error(`${action} is held by ${count} ${conversations} with selected tool servers. Close ${close}, then try ${action} again.`))
    }
    // Serialize tool changes and hold new opens until all admitted changes
    // finish; an install must not be mistaken for an already-running Reload.
    const changing = (this.#reloadingMcp ?? Promise.resolve()).catch(() => {}).then(apply).finally(() => {
      if (this.#reloadingMcp === changing) this.#reloadingMcp = null
    })
    this.#reloadingMcp = changing
    return changing
  }

  /**
   * Codex is about to be asked to let go of a thread, and from then on it owes
   * the thread a close. That is written down before the question goes out, not
   * after the answer comes in: a close Codex makes at once is said straight
   * after its answer, and a notice read in the same chunk is heard before the
   * code waiting on the answer has run.
   */
  #releasing(id: string): void {
    if (!this.#disposed) this.#releases.expect(id)
  }

  /** Codex answered the unsubscribe, or never did: unless nothing was loaded, the thread now waits out Codex's minute. */
  #released(id: string, status: CodexProtocol.v2.ThreadUnsubscribeStatus | undefined): void {
    if (status === undefined || status === 'notLoaded' || this.#disposed) this.#releases.cancel(id)
  }

  /** Asks Codex to stop the events of a thread this runtime holds no handle on; its answer, or nothing when it gave none. */
  async #unsubscribe(id: string): Promise<CodexProtocol.v2.ThreadUnsubscribeStatus | undefined> {
    this.#releasing(id)
    let status: CodexProtocol.v2.ThreadUnsubscribeStatus | undefined
    try {
      status = (await this.#server.request('thread/unsubscribe', { threadId: id }, { timeoutMs: 2_000 })).status
    } catch {
      // A process that is gone has nothing left to give back; a thread it did
      // not answer for stays with it until it rests.
    }
    this.#released(id, status)
    return status
  }

  /**
   * The loaded threads descended from `root`, found by the parent each names.
   *
   * Codex does not say which loaded threads a conversation's sub-agents are,
   * so every loaded thread `among` admits is read for its parent and the tree
   * is grown from `root` through those links; a thread `among` refuses is
   * neither returned nor walked through. Each read is bounded to two seconds
   * and one that fails leaves its thread out. Null once `abandoned` says so.
   */
  async #loadedDescendants(root: string, among: (id: string) => boolean, abandoned: () => boolean): Promise<string[] | null> {
    const loaded: string[] = []
    for (let cursor: string | null = null, page = 0; page < 10; page++) {
      if (abandoned()) return null
      const response: CodexProtocol.v2.ThreadLoadedListResponse = await this.#server.request(
        'thread/loaded/list', { cursor }, { timeoutMs: 2_000 })
      loaded.push(...response.data)
      if (!(cursor = response.nextCursor)) break
    }
    if (abandoned()) return null
    const candidates = loaded.filter((id) => id !== root && among(id))
    if (candidates.length === 0) return []
    const parents = new Map<string, string | null>()
    await Promise.all(candidates.map(async (id) => {
      try {
        parents.set(id, (await this.#server.request('thread/read', { threadId: id, includeTurns: false }, { timeoutMs: 2_000 })).thread.parentThreadId)
      } catch {
        // Closed since the listing, or not readable: not part of the tree.
      }
    }))
    if (abandoned()) return null
    const descendants = new Set([root])
    for (let grew = true; grew;) {
      grew = false
      for (const [id, parent] of parents) {
        if (parent !== null && descendants.has(parent) && !descendants.has(id)) { descendants.add(id); grew = true }
      }
    }
    descendants.delete(root)
    return [...descendants]
  }

  /**
   * Stop stops the whole tree: every in-progress turn of a loaded thread
   * below `root` is interrupted, children and grandchildren alike.
   *
   * Codex's `turn/interrupt` aborts the one thread it names
   * (`Session::interrupt_task` → `abort_all_tasks`, 0.167.1), and a spawned
   * agent is a thread with turns of its own, so a stopped root would otherwise
   * leave its sub-agents working. A descendant that is also open here as a
   * conversation of its own is still part of this tree and is stopped too,
   * through its own handle so a second stop reuses the first; its own
   * descendants are walked through it. Nothing is unsubscribed — the
   * conversation stays open. Every descendant's background terminals are
   * cleaned too, finished turn or not: an interrupt does not end them. Each
   * read, stop and clean is bounded to two seconds and a failure is ignored,
   * as when a closed seat's delegates are given back.
   */
  async #stopDescendants(root: string): Promise<void> {
    for (const call of this.#toolCalls) {
      if (call.root === root && call.thread !== root) call.controller.abort()
    }
    try {
      const descendants = await this.#loadedDescendants(root, (id) => !this.#releases.closed(id), () => this.#disposed)
      if (!descendants) return
      await Promise.all(descendants.map(async (id) => {
        try {
          const held = this.#sessions.get(id)
          if (held) {
            if (held.activeTurnId !== null) await held.interruptTurn()
          } else {
            const turns = await this.#server.request('thread/turns/list',
              { threadId: id, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' }, { timeoutMs: 2_000 })
            const active = turns.data.find(turn => turn.status === 'inProgress')
            if (active) await this.#server.request('turn/interrupt', { threadId: id, turnId: active.id }, { timeoutMs: 2_000 })
          }
        } catch {
          // Ended, closed or unreadable since the listing; an unanswered stop
          // must not hold up the others.
        }
        try {
          // An interrupt leaves a thread's background terminals running, so a
          // sub-agent's `sleep` or dev server would outlive the Stop. Its
          // shells end with it; the root's own stay, for the Tasks panel.
          await this.#server.request('thread/backgroundTerminals/clean', { threadId: id }, { timeoutMs: 2_000 })
        } catch {
          // A thread that is gone, or a clean refused or unanswered in time.
        }
      }))
    } catch {
      // A process that is gone has no turns left to stop.
    }
  }

  /**
   * Gives back the threads a closed conversation's sub-agents left loaded.
   *
   * Codex subscribes the parent's connection to each sub-agent thread it
   * spawns, without announcing it, so none is ever unsubscribed and idle: each
   * keeps its tool helpers until the process ends, long after its root has
   * closed (measured on 0.160.0). A process of its own per conversation ended
   * them with it; one process per account lets go of them one by one. They are
   * found among the loaded threads by their parent, and a thread a session here
   * holds, or that belongs to another conversation, is left alone.
   */
  async #letGoOfDelegates(root: string): Promise<void> {
    const sweep = Symbol()
    this.#delegateSweeps.set(root, sweep)
    const abandoned = () => this.#sessions.has(root) || this.#delegateSweeps.get(root) !== sweep
    try {
      const descendants = await this.#loadedDescendants(root,
        (id) => !this.#sessions.has(id) && !this.#releases.closed(id), abandoned)
      if (!descendants) return
      await Promise.all(descendants.map(async (id) => {
        const held = () => abandoned() || this.#sessions.has(id) || this.#releases.closed(id)
        if (held()) return
        try {
          const turns = await this.#server.request('thread/turns/list',
            { threadId: id, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' }, { timeoutMs: 2_000 })
          if (held()) return
          const active = turns.data.find(turn => turn.status === 'inProgress')
          if (active) await this.#server.request('turn/interrupt', { threadId: id, turnId: active.id }, { timeoutMs: 2_000 })
        } catch {
          // It may have ended or become unreadable since the snapshot. Release
          // remains best-effort; an unanswered stop must not block the sweep.
        }
        if (held()) return
        await this.#unsubscribe(id)
      }))
    } catch {
      // A process that is gone has nothing left to give back.
    } finally {
      if (this.#delegateSweeps.get(root) === sweep) this.#delegateSweeps.delete(root)
    }
  }

  /** Gives back a thread that was started but never became a session here. */
  async #letGo(id: string): Promise<void> {
    await this.#unsubscribe(id)
  }

  /**
   * `thread/resume`, which Codex refuses with a hint to ask again while it is
   * closing that very thread. The close ends with `thread/closed`, which this
   * runtime has been waiting for since it closed its handle, so the next ask
   * waits for it — and for a minute's worth of nothing when it was not the
   * one that closed it.
   */
  async #resumeThread(params: CodexProtocol.v2.ThreadResumeParams): Promise<CodexProtocol.v2.ThreadResumeResponse> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.#server.request('thread/resume', params)
      } catch (error) {
        if (attempt >= CLOSING_ATTEMPTS || !isClosingRefusal(error)) throw error
        await new Promise<void>((resolve) => {
          const later = setTimeout(resolve, CLOSING_WAIT_MS)
          later.unref()
          void this.#releases.closed(params.threadId)?.then(() => { clearTimeout(later); resolve() })
        })
      }
    }
  }

  /** A conversation closed here must hear each delegated registration afresh when it is opened again. */
  #forgetDelegates(root: string): void {
    for (const [child, parent] of this.#parents) {
      if (parent !== root) continue
      this.#parents.delete(child)
      this.#workingChildren.delete(child)
      this.#reviewTurns.forget(child)
      this.tasks.forget(child)
      this.#approvals.abandonSession(makeSessionId(child), 'The conversation was closed.')
    }
    this.#delegationUncertain = true
  }

  /**
   * Keeps `#workingChildren`: which placed sub-agent threads have a turn
   * running. Codex subscribes the parent's connection to every thread it
   * spawns, so a child's turns and status reach this process like a root's;
   * a thread placed under a conversation (`#parents`) is counted, and one not
   * yet placed is kept until it is (`#notePlaceless`). True when the set
   * changed.
   */
  #noteChildWork(notification: CodexProtocol.ServerNotification): boolean {
    const working = (threadId: string, running: boolean): boolean => {
      if (!this.#parents.has(threadId)) {
        this.#notePlaceless(threadId, running)
        return false
      }
      if (running === this.#workingChildren.has(threadId)) return false
      if (running) this.#workingChildren.add(threadId)
      else this.#workingChildren.delete(threadId)
      return true
    }
    switch (notification.method) {
      case 'turn/started': return working(notification.params.threadId, true)
      case 'turn/completed': return working(notification.params.threadId, false)
      case 'thread/status/changed': return working(notification.params.threadId, notification.params.status.type === 'active')
      case 'thread/closed': return working(notification.params.threadId, false)
      default: return false
    }
  }

  /** A thread this runtime has placed: an open conversation, or a child of one. */
  #placed(threadId: string): boolean {
    return this.#sessions.has(threadId) || this.#parents.has(threadId)
  }

  /**
   * Places `child` under the open conversation `root`, and with it every
   * thread already known to hang from `child`. What the child was last seen
   * doing before it was placed counts from now. Bounded: past 2000 the oldest
   * link goes, with what it was doing, and an unknown thread is no longer
   * taken for a root of its own (`#delegationUncertain`).
   */
  #adopt(child: string, root: string): void {
    if (child === root || this.#sessions.has(child)) return
    this.#parents.set(child, root)
    this.#unrelated.delete(child)
    let moved = false
    const seen = this.#unplaced.get(child)
    if (seen !== undefined) {
      this.#unplaced.delete(child)
      if (seen) { this.#workingChildren.add(child); moved = true }
    }
    if (this.#parents.size > 2000) {
      const oldest = this.#parents.keys().next().value
      if (oldest !== undefined) {
        this.#parents.delete(oldest)
        if (this.#workingChildren.delete(oldest)) moved = true
        this.#delegationUncertain = true
      }
    }
    for (const [orphan, parent] of [...this.#orphans]) {
      if (parent !== child) continue
      this.#orphans.delete(orphan)
      this.#adopt(orphan, root)
    }
    if (moved) this.#reconsiderSubagents()
  }

  /**
   * A thread nothing has placed was seen starting or ending work. Codex's
   * spawned agents arrive this way: their status and turns reach this
   * connection with no `thread/started`, and the parent's spawn item may come
   * after them or not at all. What it is doing is kept, and once it starts
   * work its parent is asked with one `thread/read` — the read Stop's own
   * sweep makes — so it can be counted.
   */
  #notePlaceless(threadId: string, running: boolean): void {
    if (this.#sessions.has(threadId) || this.#unrelated.has(threadId) || this.#releases.closed(threadId)) return
    if (!running && !this.#unplaced.has(threadId)) return
    this.#unplaced.set(threadId, running)
    if (this.#unplaced.size > 2000) {
      const oldest = this.#unplaced.keys().next().value
      if (oldest !== undefined && oldest !== threadId) this.#unplaced.delete(oldest)
    }
    if (!running || this.#parentReads.has(threadId) || this.#orphans.has(threadId)) return
    const read = {}
    this.#parentReads.set(threadId, read)
    void (async () => {
      let parent: string | null = null
      let answered = true
      try {
        parent = (await this.#server.request('thread/read', { threadId, includeTurns: false }, { timeoutMs: 2_000 })).thread.parentThreadId
      } catch {
        answered = false
      }
      if (this.#parentReads.get(threadId) !== read) return
      this.#parentReads.delete(threadId)
      if (this.#parents.has(threadId) || this.#sessions.has(threadId)) return
      // A read that failed or timed out says nothing of the thread — a child
      // not yet materialised fails it. What it was seen doing is kept, for a
      // spawn item to place, or its next start of work to read again.
      if (!answered) return
      // Only an answer naming no parent makes it a thread of its own.
      if (parent === null || parent === threadId) {
        this.#unplaced.delete(threadId)
        this.#unrelated.add(threadId)
        if (this.#unrelated.size > 2000) {
          const oldest = this.#unrelated.values().next().value
          if (oldest !== undefined) this.#unrelated.delete(oldest)
        }
        return
      }
      if (this.#placed(parent)) {
        const root = this.#rootOf(parent)
        if (root !== null) this.#adopt(threadId, root)
        return
      }
      // A grandchild heard of before its parent: placed when the parent is.
      this.#orphans.set(threadId, parent)
      if (this.#orphans.size > 2000) {
        const oldest = this.#orphans.keys().next().value
        if (oldest !== undefined) this.#orphans.delete(oldest)
      }
    })()
  }

  /** Whether a sub-agent below this open conversation, at any depth, has a turn running. */
  #subagentsRunning(root: string): boolean {
    for (const child of this.#workingChildren) {
      let at: string | undefined = child
      for (let depth = 0; depth < 8 && at !== undefined; depth += 1) {
        at = this.#parents.get(at)
        if (at === root) return true
      }
    }
    return false
  }

  /**
   * An open conversation's own status, said with whether its sub-agents still
   * work. Codex's status is the thread's own: idle once its turn ends, however
   * many children it left running. The window offers Stop by this flag.
   */
  #withSubagents(event: AgentEvent): AgentEvent {
    if (event.type !== 'session/status' || !this.#sessions.has(event.sessionId)) return event
    this.#ownStatus.set(event.sessionId, event.status.type)
    if (event.status.type !== 'idle' || !this.#subagentsRunning(event.sessionId)) {
      this.#outlasting.delete(event.sessionId)
      return event
    }
    this.#outlasting.add(event.sessionId)
    return { ...event, status: { type: 'idle', subagentsRunning: true } }
  }

  /**
   * Says it again for every open conversation whose turn is over and whose
   * answer changed: a sub-agent started or ended while it rested, or its own
   * turn just ended over children still working. Only a conversation Codex
   * last called idle (or has not described) rests: one it called active has a
   * turn coming that `turn/started` has not yet named, and one it called
   * errored or not loaded is left as Codex said — an error drops the flag on
   * purpose, since what the window must show then is the failure. Nor does
   * one rest while a send is still starting its turn: it is said again once
   * the start settles (`startSettled`), or by the turn's own statuses.
   */
  #reconsiderSubagents(): void {
    for (const [id, session] of this.#sessions) {
      const own = this.#ownStatus.get(id)
      const resting = session.activeTurnId === null && session.starting === 0 && (own === undefined || own === 'idle')
      if (!resting) continue
      const outlasting = this.#subagentsRunning(id)
      if (outlasting === this.#outlasting.has(id)) continue
      if (outlasting) this.#outlasting.add(id)
      else this.#outlasting.delete(id)
      this.#emit({ type: 'session/status', sessionId: makeSessionId(id), status: outlasting ? { type: 'idle', subagentsRunning: true } : { type: 'idle' } })
    }
  }

  /** Walk an announced child thread to the conversation the desk opened. */
  #rootOf(threadId: string): string | null {
    let at = threadId
    const seen = new Set<string>()
    for (let depth = 0; depth < 8; depth += 1) {
      if (this.#sessions.has(at)) return at
      if (seen.has(at)) return null
      seen.add(at)
      const parent = this.#parents.get(at)
      if (parent === undefined) return this.#delegationUncertain ? null : at
      at = parent
    }
    return this.#sessions.has(at) ? at : null
  }

  #onServerRequest(
    request: CodexProtocol.ServerRequest,
    responder: ServerRequestResponder,
  ): void {
    const params = request.params as unknown as { threadId?: unknown } | undefined
    const id = typeof params?.threadId === 'string' ? makeSessionId(params.threadId) : undefined
    const retired = id ? this.#resumeOwners.get(id)?.track : undefined
    if (retired?.abandoned && !retired.published) { responder.fail(-32000, 'The reopen was given up.'); return }
    if (request.method === 'item/tool/call') {
      void this.#invokePluginTool(request.id, request.params, responder)
      return
    }

    const handled = this.#approvals.handle(
      request,
      responder,
      (threadId, itemId) => this.#sessions.get(threadId)?.pendingFileChanges(itemId),
      (threadId, itemId) => this.#sessions.get(threadId)?.commandOf(itemId),
    )
    if (!handled) {
      // Refusing is safer than silence: an unanswered request stalls the turn
      // with no way for the user to tell why.
      responder.fail(-32601, `HarnessDesk does not handle ${request.method}`)
    }
  }

  /**
   * Runs a plugin tool on Codex's behalf.
   *
   * Hooks and the permission engine run first, so a plugin tool is governed by
   * the same policy as anything else the agent does — the extension plane does
   * not become a way around approvals.
   */
  async #invokePluginTool(
    requestId: CodexProtocol.ServerRequest['id'],
    params: CodexProtocol.v2.DynamicToolCallParams,
    responder: ServerRequestResponder,
  ): Promise<void> {
    const registry = this.#capabilities
    const root = this.#rootOf(params.threadId)
    const label = `${params.namespace ?? ''}/${params.tool}`

    if (root === null) {
      responder.respond(toCodexToolResponse({
        ok: false, error: 'Delegated tool call refused: its root conversation could not be confirmed.',
      }, params.supportedResultFormat))
      return
    }
    const call = { thread: params.threadId, turn: params.turnId, root, id: params.callId, requestId, controller: new AbortController(), settled: false }
    const respond = (result: ToolResult) => {
      if (!call.settled) responder.respond(toCodexToolResponse(result, params.supportedResultFormat))
    }
    const session = this.#sessions.get(root)

    if (!registry) {
      respond({ ok: false, error: `HarnessDesk has no tool named ${label}.` })
      return
    }

    const delegated = root !== params.threadId && registry.invokeDelegatedTool
    const turn = delegated ? session?.activeTurnId : params.turnId
    const scope = {
      sessionId: makeSessionId(root),
      ...(turn ? { turnId: turnIdOf(turn) } : {}),
      runtime: this.#id,
      ...(session ? { workspaceRoot: session.settings().cwd } : {}),
    }

    // Resolved by name against the registry as it is NOW — contribution ids
    // are reissued when a plugin reloads, and a pinned id can silently name a
    // different tool. Codex was told the tool set at thread/start; a tool
    // that has since vanished gets a plain explanation instead of the
    // registry's opaque "no such id".
    const contribution = ToolProjection.resolveLive(registry, scope, params)
    if (!contribution) {
      respond({
        ok: false,
        error: `${label} is not available any more — its plugin was reloaded or removed after this session started. Start a new session to pick up the current tool set.`,
      })
      return
    }

    this.#toolCalls.add(call)
    try {
      const args = registry.handlesToolHooks ? params.arguments : copyToolArguments(params.arguments)
      // The desk registry checks hooks on dispatch. A standalone registry may still supply raw tools.
      if (!registry.handlesToolHooks) {
        const verdict = await registry.runHooks({ event: 'preToolUse', toolName: params.tool, arguments: copyToolArguments(args), scope })
        if (verdict.decision !== 'allow') {
          const error = verdict.decision === 'deny' ? verdict.reason : `The person did not allow ${params.tool}.`
          respond({ ok: false, error })
          return
        }
      }
      const signal = call.controller.signal
      if (signal.aborted) return respond({ ok: false, error: 'The tool call ended before it could run.' })
      const result = delegated
        ? await delegated.call(registry, contribution, args, scope, signal)
        : await (registry.invokeToolWithSignal?.(contribution, args, scope, signal) ?? registry.invokeTool(contribution, args, scope))
      if (!registry.handlesToolHooks) {
        void registry.runHooks({ event: 'postToolUse', toolName: params.tool, arguments: copyToolArguments(args), result, scope }).catch(() => {})
      }
      respond(result)
    } catch (error) {
      respond({ ok: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      this.#toolCalls.delete(call)
    }
  }

  #onStateChange(state: ConnectionState): void {
    this.#identityEpoch++
    this.#identityActionEpoch++
    // `restarting` is emitted only by app-server's exit handler after the exact child exited.
    // `stopped` alone is not proof: stop() reports it before awaiting process exit.
    const died = state.type === 'restarting' || state.type === 'failed' && state.error.code === 'crashed'
    if (died) this.#forgetResumeOwners()
    const resting = state.type === 'stopped' && this.#idleStopped
    if (state.type !== 'stopped') {
      this.#idleStopped = false
      this.#discoveredFailure = null
    }
    if (state.type === 'ready') this.#version = state.installation.version
    if (state.type === 'ready') this.#sandbox.ask()
    else this.#sandbox.forget()
    if (state.type !== 'ready') {
      // A restarted app-server has no memory of live threads or watches. Drop
      // the handles so the host resumes rather than sending turns into a dead
      // session, and so a watcher is not left waiting for changes that will
      // never arrive — and say so of each, so the host reattaches every seat
      // the same way it does after the desk itself restarts. The catalogue
      // goes too: the new process asks its vendor afresh, and may be answered
      // differently — or be a different binary.
      const lost = [...this.#sessions.keys()]
      this.#sessions.clear()
      this.#afresh.clear()
      this.#releases.clear()
      this.#delegateSweeps.clear()
      // A child id can be reused by the next app-server. Its parent came from
      // the old process, so it is not evidence that this epoch delegated it.
      this.#parents.clear()
      this.#delegationUncertain = true
      this.#workingChildren.clear()
      for (const call of this.#toolCalls) {
        call.settled = true
        call.controller.abort()
      }
      this.#toolCalls.clear()
      this.#ownStatus.clear()
      this.#outlasting.clear()
      this.#unplaced.clear()
      this.#parentReads.clear()
      this.#unrelated.clear()
      this.#orphans.clear()
      this.#reviewTurns.clear()
      this.tasks.dispose()
      this.#approvals.abandonAll('The Codex runtime restarted.')
      const ended = died ? { ended: { message: agentClosedMessage(this.info.presentation.name), at: Date.now() } } : {}
      if (!this.#disposed) for (const id of lost) this.#emit({ type: 'session/detached', sessionId: makeSessionId(id), ...ended })
      if (!resting) {
        this.#catalog.invalidate()
        this.#catalog.forgetWarning()
        this.#lastDefaults.clear()
        this.#knownCwds.clear()
        this.#invalidateHistory()
        this.#lastSkills.clear()
        this.#lastSkillProblems.clear()
      }
      this.files.abandon()
      this.processes.abandon()
    }
    if (state.type === 'failed') {
      this.#emit({ type: 'error', error: mapThrown(state.error) })
    }
    const health = this.health()
    for (const listener of this.#healthListeners) listener(health)
  }

  #emit(event: AgentEvent): void {
    if (event.type === 'session/started' || event.type === 'session/closed' ||
        event.type === 'session/title' || event.type === 'session/status' ||
        event.type === 'session/settings' || event.type === 'turn/started' || event.type === 'turn/completed') {
      this.#invalidateHistory()
    }
    for (const listener of this.#eventListeners) listener(event)
  }
}

/** A silent order's opening item, told as `notice` instead of `userMessage` — see `CodexRuntime.#deSpeak`. */
const noticeFromUserMessage = (item: UserMessageItem, kind?: 'agentBrief'): AgentItem => ({
  id: item.id,
  type: 'notice',
  ...(kind ? { kind } : {}),
  text: item.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
  ...(item.startedAt !== undefined ? { startedAt: item.startedAt } : {}),
  ...(item.completedAt !== undefined ? { completedAt: item.completedAt } : {}),
  ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}),
})

const healthFromError = (error: CodexError): RuntimeHealth => {
  switch (error.code) {
    case 'notInstalled':
      return {
        state: 'unavailable',
        reason: 'notInstalled',
        message: 'Codex is not installed on this machine.',
        remediation: 'Install it with `brew install codex` or `npm i -g @openai/codex`.',
      }
    case 'versionTooOld':
      return {
        state: 'unavailable',
        reason: 'versionTooOld',
        message: error.message,
        remediation: 'Upgrade with `brew upgrade codex` or `npm i -g @openai/codex@latest`.',
      }
    case 'unreadable':
      // Found, and would not answer: the message names the copy and what it
      // did. Not `notInstalled` — the install hint would send the person to
      // install what is already there. The host asks again, so what is worth
      // doing meanwhile is to see the same words for oneself.
      return {
        state: 'unavailable',
        reason: 'unreadable',
        message: error.message,
        remediation: 'Run `codex --version` in a terminal to see why, then choose Codex again.',
      }
    case 'initializeTimeout':
      return {
        state: 'unavailable',
        reason: 'crashed',
        message: error.message,
        remediation: 'Select Codex again to retry startup.',
      }
    case 'crashed':
      return {
        state: 'unavailable',
        reason: 'crashed',
        message: error.message,
        remediation: 'Check the diagnostics log, then restart HarnessDesk.',
      }
    case 'spawnFailed':
      return { state: 'unavailable', reason: 'spawnFailed', message: error.message }
    default:
      return { state: 'unavailable', reason: 'unknown', message: error.message }
  }
}

const turnIdOf = (value: string) => value as unknown as import('@harnessdesk/protocol').TurnId

/**
 * `SessionOptions.model` and `options.model` say the same thing; the explicit
 * option wins when both are given, because it is the newer, deliberate form.
 */
/** The provider name injected routes appear under. Exists in no config file. */

type ConfigValue = Exclude<NonNullable<CodexProtocol.v2.ThreadStartParams['config']>[string], undefined>

/** Readback expands absent options to null; TOML overrides cannot encode null. */
const withoutConfigNulls = (value: ConfigValue): ConfigValue => {
  if (Array.isArray(value)) return value.filter(one => one !== null).map(withoutConfigNulls)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, ConfigValue] => entry[1] != null).map(([key, one]) => [key, withoutConfigNulls(one)]))
}

const startParamsFor = (
  options: Partial<SessionOptions>,
  profile: CodexProfile | null = null,
): {
  start: StartOptionParams & {
    modelProvider?: string
    config?: NonNullable<CodexProtocol.v2.ThreadStartParams['config']>
  }
  after: readonly (readonly [string, OptionValue])[]
} => {
  const { start, after } = splitStartOptions(options.options ?? {})
  const route = options.route
  const routed = route ? routeParams(route) : null
  // The vendor's own browser and computer-use plugins go last, so no profile
  // or route can turn them back on for a thread opened here.
  const config = { ...profile?.config, ...routed?.config, ...VENDOR_SURFACES_OFF }
  return {
    start: {
      ...(profile?.model ? { model: profile.model } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...start,
      ...(routed ? { modelProvider: routed.modelProvider, ...(route?.model ? { model: route.model } : {}) } : {}),
      config: options.environment ? codexEnvironmentConfig(config, options.environment) : config,
    },
    after,
  }
}

const profileSelection = (values: Readonly<Record<string, OptionValue>> | undefined): string => {
  const selected = values?.[CODEX_PROFILE_OPTION_ID]
  if (selected === undefined || selected === '') return ''
  if (typeof selected !== 'string') throw new Error('Profile takes one of its listed values.')
  return selected
}

const withoutProfile = (
  values: Readonly<Record<string, OptionValue>> | undefined,
): Readonly<Record<string, OptionValue>> => {
  if (!values || !(CODEX_PROFILE_OPTION_ID in values)) return values ?? {}
  const { [CODEX_PROFILE_OPTION_ID]: _profile, ...ordinary } = values
  return ordinary
}

/**
 * A model route as thread-verb fields: a provider defined only for this
 * thread, via thread/start's dotted config overrides — the user's own
 * config.toml is never written (probed working:
 * script/probe/appserver-inject.mjs). The gateway token rides the base URL,
 * so the provider needs no env_key and nothing lands in this process's
 * environment.
 */
const routeParams = (
  route: ResolvedModelRoute,
): { modelProvider: string; config: Record<string, string | number> } => ({
  modelProvider: ROUTE_PROVIDER,
  config: {
    [`model_providers.${ROUTE_PROVIDER}.name`]: route.name,
    [`model_providers.${ROUTE_PROVIDER}.base_url`]: route.endpoint,
    [`model_providers.${ROUTE_PROVIDER}.wire_api`]: route.wireProtocol,
    [`model_providers.${ROUTE_PROVIDER}.request_max_retries`]: 1,
    [`model_providers.${ROUTE_PROVIDER}.stream_max_retries`]: 1,
  },
})

export { makeSessionId }

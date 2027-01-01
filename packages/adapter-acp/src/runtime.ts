import { KEPT_PROBE_MS, readKeptProbes, writeKeptProbes, type KeptProbe } from './kept-probes.js'
import { ResumeEventFence } from './resume-event-fence.js'
import { markAcpOptions, recommendAcpOptions } from './recommendations.js'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  networkDestination,
  NOT_RUN_BESIDE_DECLINE,
  shellResultExitCode,
  toolCallVerb,
  type NetworkAccess,
  type ToolCallItem,
  approvalId,
  itemId,
  runtimeId,
  sessionId as makeSessionId,
  sessionModel,
  turnId,
  MAX_IMAGE_BYTES,
  type Account,
  type AccountStatus,
  type AuthMethod,
  type LoginStart,
  type AgentError,
  type AgentEvent,
  type AgentItem,
  type AgentRuntime,
  type CatalogRefresh,
  type IdleRuntimeRead,
  type AgentSession,
  type Approval,
  type ApprovalDecision,
  type ApprovalId,
  type ConfigOption,
  type GrantControl,
  type OptionConfirm,
  type BackgroundTask,
  type ContextBreakdown,
  type ContextSegment,
  type ItemId,
  type ItemStatus,
  type OptionCategory,
  type ListSessionsQuery,
  type ModelInfo,
  type OptionValue,
  type Page,
  type RateLimits,
  type RuntimeHealth,
  type SecretReload,
  type RuntimeInfo,
  type RuntimeLoadout,
  type RuntimeObservations,
  type RuntimeResumeRelease,
  type CeilingLevel,
  NO_CAPABILITIES,
  NoModelsAvailableError,
  refusedToOpen,
  asSignInRefusal,
  noModelsAvailableMessage,
  signedOutMessage,
  REJECTED_KEY_MESSAGE,
  DESK_TOOL_CEILINGS,
  type InstallationCheck,
  ManagerError,
  withoutKeys,
  type ManagerSession,
  type ManagerSessionOptions,
  type Session,
  type SessionId,
  type SessionReopenFolder,
  type SessionGoal,
  type SessionAttachments,
  type SessionAttachmentReceipt,
  type SessionOptions,
  type SessionSettings,
  type SessionDeletion,
  type SessionStatus,
  type SessionSummary,
  type SessionUsage,
  type SkillInfo,
  type TokenUsage,
  type Turn,
  type TurnId,
  type Unsubscribe,
  type UserContent,
  type UserMessageItem,
  type WriteRootsReadback,
  type PeelOptions,
  findOption,
  hostApprovalsOption,
  HOST_APPROVALS_CEILING_REFUSAL,
  HOST_APPROVALS_LIMITS_REFUSAL,
  HOST_APPROVALS_OPTION_ID,
  type HostApprovals,
  peelUserContent,
  refuseOptionValue,
  OptionRefusedError,
  SessionFolderGoneError,
  SessionGoneError,
  SessionContinuationAvailableError,
  openingOf,
  laneEnvironmentOf,
  withoutCompaction,
  wrapContext,
  recordDeskInput,
  openingOfContent,
  namingOpeningOf,
  AGENT_WORD_NOTICE,
} from '@harnessdesk/protocol'
import {
  AcpConnection,
  AcpError,
  type AcpAvailableCommand,
  type AcpConfigOption,
  type AcpContentBlock,
  type AcpInitializeResult,
  type AcpUpdateMeta,
  type AcpNewSessionResult,
  type AcpElicitationRequest,
  type AcpElicitationResponse,
  type AcpPermissionOutcome,
  type AcpPermissionRequest,
  type AcpModel,
  type AcpModelState,
  type AcpSessionModeState,
  type AcpToolCallUpdate,
  type AcpSessionRow,
  type AcpPromptMeta,
  type AcpPromptResponse,
  type AcpSessionUpdate,
  type AcpStopReason,
  type AcpUsage,
  ACP_TASKS_CAPABILITY,
  ACP_USAGE_CAPABILITY,
  ACP_MANAGER_CAPABILITY,
  ACP_USAGE_READ,
  ACP_TASKS_NOTIFICATION,
  type AcpTasksChanged,
  ACP_SESSION_SOURCE,
  ACP_SESSION_SOURCE_CAPABILITY,
  ACP_SESSION_LOADOUT,
  ACP_SESSION_LOADOUT_CAPABILITY,
  ACP_SESSION_DELETE,
  ACP_SESSION_DELETE_CAPABILITY,
  ACP_SESSION_WRITER_STOPPED,
  ACP_INSTRUCTIONS_CAPABILITY,
  ACP_ATTACHMENT_RECEIPT,
  type AcpAttachmentCapability,
  type AcpSessionDeleted,
  ACP_AUTHENTICATE,
  ACP_DELEGATION_NOTIFICATION,
  ACP_LOGOUT,
  type AcpDelegation,
  type AcpDelegationChanged,
  type AcpDelegationUsage,
  ACP_OWN_TURN_CAPABILITY,
  ACP_OWN_TURN_NOTIFICATION,
  ACP_RETRY_NOTIFICATION,
  ACP_MODEL_NOTIFICATION,
  type AcpOwnTurnChanged,
  type AcpTurnRetrying,
  type AcpTurnModel,
} from '@harnessdesk/transport-acp'

import { CliAccount, cliSignInMethods, type AcpAccountCommands, type AcpCommandSpec } from './account.js'
import { attachmentsMeta, decodeAttachmentCapability, toAttachmentSupport, validateAttachmentReceipt } from './attachments.js'
import { elicitationResponse, elicitedQuestions } from './elicitation.js'
import { classifyAcpError, isAlreadyClosed, isAuthRefusal, isNoModelsRefusal, gaveUpOf,
  isRejectedApiKey, refusedUnifiedLoad, limitRefusalWords, isBillingRefusal, modelRefusalDetails, refusedLimit, statedLimitReset } from './errors.js'
import { AcpExtensions } from './extensions.js'
import { executableEnvironment, resolveExecutable, versionAtLeast, type AcpExecutableSpec, type ResolvedExecutable } from './executable.js'
import { acknowledgeEnvironment, environmentMeta, environmentSupported } from './lane-environment.js'
import { AcpManager, MANAGER_CONTROL, type ManagerHandlers } from './manager.js'
import { CliMcp, type AcpMcpCommands } from './mcp.js'
import { decodeLoadout, loadoutItem, loadoutPart } from './loadout.js'
import { AcpTasks } from './tasks.js'
import { usageLimits } from './usage.js'
import { commandFolder, foldToolNotice, COMMAND_SHOWN_CHARS, EDIT_KIND, permissionBeside, permissionChanges, permissionCommand, permissionEditPaths, permissionInput, permissionInputFacts, permissionInputOmitted, permissionKind, permissionSwitchesMode, permissionWider, projectToolItem, rememberPermissionInput, saysWider, type PermissionInput, type ToolItemState } from './tool-items.js'
import { whichOnPath } from './which.js'
import { ACP_STEER, ACP_GOAL, supportsSteering, supportsGoals, goalUpdate } from './session-controls.js'

/**
 * `AgentRuntime` over the Agent Client Protocol.
 *
 * One configured agent — Claude Code, Gemini CLI, any of the ~40 — is one
 * instance of this class with its own id, command and presentation. The
 * mapping holds to the protocol's own rule from both sides: ACP's session
 * modes and config options land on `ConfigOption` unchanged in shape, which
 * is the test that `ConfigOption` was designed against a protocol rather than
 * against Codex.
 *
 * Two ACP capabilities are declined on purpose: `fs` and `terminal`.
 * The backend owns execution. A conforming agent therefore never asks this
 * client to read a file or run a command on its behalf.
 */

/**
 * A secret an agent needs in its environment — a provider API key, most
 * often. Declared in the registry so the shell can offer a field for it and
 * the broker can keep it; the value is never part of the registry itself.
 */
export interface AcpSecretSpec {
  /** The environment variable the agent reads, e.g. `DEEPSEEK_API_KEY`. */
  readonly env: string
  /** What to call the field: "DeepSeek API key". */
  readonly label: string
  /** Where the user gets one. */
  readonly helpUrl?: string
  /** Shown under the field. */
  readonly description?: string
  /**
   * The other places this agent looks for the value, in its own precedence
   * order — DeepSeek Harness reads `~/.dsh/.credentials.yaml` (what its own
   * Models page writes) and two `.env` files besides its environment.
   *
   * Where the environment falls in that order can depend on the agent's
   * version (`AcpSecretSource.outranksEnvFrom`).
   *
   * HarnessDesk reads these to answer one question only: *does the agent
   * already have a key*. Without that it says "not signed in" about an agent
   * that runs perfectly, and offers a field for a key that is already there.
   * The value is never read into the interface, never logged, and never
   * written here — HarnessDesk owns exactly one copy, in its own broker.
   */
  readonly alsoAt?: readonly AcpSecretSource[]
  /**
   * The ACP auth method this key answers, when the agent declares one that
   * reads it from the environment — Antigravity's `gemini-api-key`. The key
   * field stands in for that method, so the method is not offered as a
   * button of its own: pressed without the key in the agent's environment it
   * can only fail (#1760). Once a key is stored the agent is told to use it,
   * by calling `authenticate` with this id after the restart that hands the
   * key over — the agent keeps whichever method it was last told.
   */
  readonly acpMethod?: string
  /**
   * The agent has another way in, so no key is not the same as signed out —
   * Gemini CLI's Google sign-in, Antigravity's, Cline's own. Absent, the key
   * is the agent's only way in (DeepSeek), and its absence is the answer.
   */
  readonly optional?: boolean
}

/** One file an agent reads a secret from, and what to call it. */
export interface AcpSecretSource {
  /** Absolute, or `~`-relative to the user's home. */
  readonly path: string
  /** `yaml`: `KEY: value`. `dotenv`: `KEY=value`. */
  readonly format: 'yaml' | 'dotenv'
  /** How to name it to a person, e.g. "DeepSeek Harness's own store". */
  readonly label: string
  /**
   * From this agent version on, the agent reads this source *before* the
   * environment it starts with — and so before any key HarnessDesk hands it.
   * Absent, or on an older version, it is read after the environment.
   * Measured, not assumed: DeepSeek Harness's `acp` profile took its launch
   * environment ahead of `.credentials.yaml` through 0.2.1-alpha.2 and the
   * stored file ahead of it from 0.2.1-alpha.3 (the sitting is in
   * `docs/decisions.md`).
   */
  readonly outranksEnvFrom?: string
}

/** What the host decided about starting this agent: run this, or do not, and why. */
export type AcpLaunchDecision =
  | {
      readonly command: string
      readonly args: readonly string[]
      readonly cwd?: string
      readonly env?: Readonly<Record<string, string>>
      /** A native unified build answers for both its presentation and its selected CLI's auth. */
      readonly unified?: { readonly account: AcpAccountCommands; readonly secrets: readonly AcpSecretSpec[] }
      /** A bridge selection resolved in the same scan as its launch decision. */
      readonly executable?: ResolvedExecutable
      /** The version of what will run, when the host read one. */
      readonly version: string | null
    }
  | {
      readonly blocked: {
        readonly reason: 'notInstalled' | 'versionTooOld' | 'unknown'
        readonly message: string
        readonly remediation?: string
      }
    }

/**
 * Where an agent that puts no usage on the wire keeps its own count, read
 * around a turn. See `AcpAgentConfig.usageRecord`.
 */
export interface AcpUsageRecord {
  /** How far the session's record has got, taken before a turn; null where it cannot be read. */
  mark(sessionId: string): number | null
  /** What the record gained after `mark`, in ACP's usage shape; null where it gained nothing readable. */
  since(sessionId: string, mark: number): AcpUsage | null
}

export interface AcpAgentConfig {
  /** Stable runtime id, e.g. `claude-code`. Shown nowhere; keyed everywhere. */
  readonly id: string
  readonly name: string
  /** Native Git co-author declared by the known-agent table, when one is cited or observed. */
  readonly coAuthor?: { readonly name: string; readonly email: string } | null
  /** Whose mark to show — a lobe-icons key, e.g. `claudecode`. See `RuntimePresentation.brand`. */
  readonly brand?: string
  readonly command: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  /** Host environment without the initial registry release's variables, when a managed launch supplies its own. */
  readonly launchBaseEnv?: Readonly<Record<string, string>>
  /**
   * What of the host's environment the agent process starts from, read at
   * every spawn; `env` and the agent's secrets go on top. Supplied by the
   * host, not the registry. Unset: all of `process.env`.
   */
  readonly baseEnv?: () => Readonly<Record<string, string | undefined>>
  /** Keep a no-close peer shared; its retained state is reaped after the last handle closes. */
  readonly sharedSessionProcess?: boolean
  /**
   * Where to start the process. A bridge that must run from its own checkout
   * — a repo-adjacent agent, a workspace runner — needs this; without it the
   * agent inherits HarnessDesk's directory, which is rarely what it wants.
   */
  readonly cwd?: string
  /**
   * Secrets the agent needs in its environment. HarnessDesk offers a field
   * for each, keeps the value in the credential broker, and injects it when
   * the process starts — so a key never sits in `agents.json`.
   */
  readonly secrets?: readonly AcpSecretSpec[]
  /**
   * ACP auth methods the agent declares that the desk cannot drive, each with
   * the step to take instead — Antigravity's Agent Platform needs a project
   * and location in the agent's own environment or settings, which no button
   * here can supply. Such a method is offered as an `external` way in with
   * this sentence, rather than as a press that can only be refused (#1760).
   */
  readonly authMethodNotes?: Readonly<Record<string, string>>
  /** Fallback descriptions for driveable methods; the agent’s own description wins. */
  readonly authMethodDescriptions?: Readonly<Record<string, string>>
  /** Reads a stored secret at spawn time. Supplied by the host, not the registry. */
  readonly resolveSecret?: (env: string) => string | undefined
  readonly tagline?: string
  /** See `RuntimeInfo.unattended`. */
  readonly unattended?: 'never'
  /** This agent asks for each MCP tool and the host cannot answer on its behalf. */
  readonly perToolMcpApproval?: { readonly permanentApprovalSetting: string }
  /** Tools whose calls describe children without ACP's delegation extension. */
  readonly delegationTools?: Readonly<Record<'spawn' | 'send' | 'wait' | 'cancel', readonly string[]>>
  /**
   * The agent's `session/cancel` ends the prompt but not the subagents the
   * prompt started: they run on, and when they finish the agent goes back to
   * work the person had stopped. Only closing the session ends them. A stop then also closes the session, once the prompt
   * has settled, and reopens it in place behind the same handle, so the
   * person sees one stopped turn and a conversation that carries on.
   * Measured on DeepSeek Harness 0.2.2-rc.2 (`docs/decisions.md`).
   */
  readonly cancelLeavesSubagents?: boolean
  /**
   * The agent's replay is its whole record, in order, so a history that ends
   * on a step with no result and nothing after it is a turn that was cut off
   * (the app quit, or the process died). Off by default: an agent whose
   * replay is lossy or reordered can end on a pending step that finished,
   * and calling that a cut-off would be a false claim.
   */
  readonly replayShowsCutOff?: boolean
  /**
   * How long a stop under `cancelLeavesSubagents` waits for the cancelled
   * prompt to settle, and then for the close and reopen to finish, before it
   * gives up on each. The defaults suit a real agent; tests shorten them.
   */
  readonly stopReopenTimings?: { readonly settleMs?: number; readonly reopenMs?: number }
  /**
   * How a turn the agent starts by itself is told from the last words of the
   * turn before, and when it is over, for an agent that says neither
   * (`ACP_OWN_TURN_CAPABILITY`). See `OWN_TURN_TAIL_MS` and the two beside it.
   */
  readonly ownTurnTimings?: { readonly tailMs?: number; readonly stoppedTailMs?: number; readonly quietMs?: number }
  /** How to install the agent, for the first-run screen. */
  readonly installCommand?: string
  /**
   * The npm package the agent is published as, when it is. Lets the host say
   * when a newer one exists — see `RuntimeInfo.update`.
   */
  readonly package?: string
  /**
   * When `command` is a bridge that can be pointed at the real agent CLI:
   * which CLI, and which environment variable the bridge reads its path
   * from. See `executable.ts`.
   */
  readonly executable?: AcpExecutableSpec
  /** The bridge needs the CLI named by `executable`; it has no embedded fallback. */
  readonly cliRequired?: boolean
  /**
   * Decides what is spawned, when the host knows more than the row does:
   * which of several installed copies of the agent should answer, whether
   * a service it needs is running, whether its own configuration passes
   * its own validation. Called before every start and again by
   * `checkInstallation`. `null` means "run the row as written"; a launch
   * replaces the command; a block is the reason the agent will not start,
   * reported as health rather than tried.
   */
  readonly resolveLaunch?: (occasion: 'start' | 'recheck') => Promise<AcpLaunchDecision | null>
  /**
   * Finds the CLI a bridge should drive, in place of a plain PATH lookup —
   * the host's discovery picks the newest copy, or the pinned one. Absent,
   * `executable` is resolved on PATH as before.
   */
  readonly resolveExecutable?: (spec: AcpExecutableSpec) => Promise<ResolvedExecutable | null>
  /**
   * Who the agent is signed in as, from the agent's own files, for an agent
   * with no status command to ask. ACP has no account query, and a session
   * that opened proves only *that* the agent is signed in; this names the
   * account the agent itself wrote down, or returns null when its record
   * names nobody and "Signed in" is all that can be said. Supplied by the
   * host, which knows where each agent keeps that record — never by the
   * registry.
   */
  readonly resolveIdentity?: () => Account | null | Promise<Account | null>
  /** Account reads may name a provider from partial evidence. Logout requires a complete record. */
  readonly resolveIdentityStatus?: (purpose?: 'account' | 'logout', background?: boolean) => IdentityStatusRead
  /** The identity record is also the sign-in status: null means signed out. */
  readonly identityIsStatus?: boolean
  /**
   * Which vendor's models the agent's sessions reach, from the agent's own
   * configuration, for a session in `cwd` when one is named — or null when
   * anything the person set could point it elsewhere. Supplied by the host,
   * which knows where each agent keeps that configuration; absent, the
   * provider is unknown, whatever the agent is called. See
   * `RuntimeInfo.provider`.
   */
  readonly resolveProvider?: (cwd?: string) => Promise<string | null>
  /** How the agent is set up, as far as it says where its models come from. Supplied by the host; see `AgentRuntime.setupAt`. */
  readonly resolveSetup?: (cwd: string) => Promise<string>
  /**
   * Whether the agent's own sign-in is all a session in `cwd` can be running on: no key, helper or token anywhere in its
   * configuration that would take its place. Supplied by the host; absent, nobody can say. See
   * `AgentRuntime.managerSharesAccount`.
   */
  readonly signInOnly?: (cwd: string | null) => Promise<boolean>
  /**
   * Where an agent that puts no usage on the wire writes it down.
   * Antigravity's server counts every model call in its own conversation
   * store and sends none of it over ACP. Asked when a turn opens, for a mark
   * of where the record stands, and when the turn closes, for what it gained
   * since — so the turn's usage is the agent's own count, read and never
   * estimated. Consulted only when the agent's answer carried no usage of
   * its own. Supplied by the host, which knows where the agent keeps its
   * store; never by the registry.
   */
  readonly usageRecord?: AcpUsageRecord
  /**
   * How to ask the agent's own CLI who is signed in, and how to sign in and
   * out. ACP cannot answer any of that; the CLI can. See `account.ts`.
   */
  readonly account?: AcpAccountCommands
  /** Account verbs depend on the installed CLI generation. Resolve before performing an account action. */
  readonly accountDependsOnLaunch?: boolean
  /**
   * How to list the agent's MCP servers. ACP carries no extension plane; the
   * CLI behind the agent does. When present, `runtime/mcp/list` returns the
   * servers rather than an empty array. See `mcp.ts`.
   */
  readonly mcp?: AcpMcpCommands
  /**
   * An MCP server carrying HarnessDesk's plugin tools, handed to the agent
   * in `session/new`. This is how a plugin's capability reaches ACP agents —
   * the same tools Codex gets as dynamic tools.
   */
  readonly toolServer?: {
    readonly name: string
    readonly command: string
    readonly args: readonly string[]
    readonly env?: Readonly<Record<string, string>>
    /**
     * Told which session each spawned bridge belongs to. The bridge is
     * spawned by the *agent*, per session, from the config it got in
     * `session/new` — so the only name that crosses all three processes is
     * a token minted here and put in that bridge's environment. Whoever
     * builds the runtime binds the token to the exact handle; the host
     * grants it scope only if that handle is installed in its registry.
     */
    readonly onSession?: (token: string, sessionId: string, handle: AgentSession) => void
    /** The peer closed the bridge for this handle. */
    readonly onRetire?: (handle: AgentSession) => void
    /**
     * Told the token before the open is sent, when the session has no id
     * yet. The agent spawns the bridge while the open is in flight and the
     * bridge asks the gateway for its instructions at its own handshake, so
     * whoever answers that question needs to know whose token it is first.
     */
    readonly onOpen?: (token: string) => void
  }
  /** Folder-specific policy the agent applies before starting a configured MCP server. */
  readonly pluginToolsAvailableAt?: (cwd: string) => boolean | Promise<boolean>
  readonly pluginToolsProblemAt?: (cwd: string) => string | null | Promise<string | null>
  /** Runtime-authored guidance shown if that folder policy withholds the desk tools. */
  readonly pluginToolsUnavailable?: string
  /**
   * True only when `command` is a bridge HarnessDesk ships. Then, and only
   * then, a permission request's `_meta.harnessdesk.flowBoardTool` is the
   * bridge's own proof of which MCP server asked; from any other peer it is
   * the agent's say-so and is ignored.
   */
  readonly trustsBridgeProvenance?: boolean
  /**
   * The desk's standing instruction for the agent, read when a session is
   * opened and put in `session/new`'s and `session/load`'s `_meta` under
   * `harnessdesk.instructions`. A bridge that declared the capability in its
   * handshake folds it into the agent's own instruction layer; every other
   * agent ignores the key, and hears the sentence only through the tool
   * server's own `instructions`, if it accepted one.
   */
  readonly instructions?: () => string
  /** Host-owned PATH steering, minted with the same caller as the tool bridge. */
  readonly onGitSession?: (caller: string, sessionId: string) => void
  readonly gitEnvironment?: (cwd: string, caller: string, path?: string) => Promise<Readonly<Record<string, string>> | undefined>
  /** Host-owned identities of option-only sessions, retained across desk recreation. */
  readonly probeSessionsFile?: string
  /** How long after a turn ends the agent is asked once more for a name it had not given yet. */
  readonly titleRetryMs?: number
  readonly logger?: {
    debug?(message: string, details?: unknown): void
    info?(message: string, details?: unknown): void
    warn?(message: string, details?: unknown): void
  }
}

const PROTOCOL_VERSION = 1

/** How long after a turn the agent is asked once more for a name it had not given. */
const TITLE_RETRY_MS = 3_000
/** How long a stop waits for the cancelled prompt to settle before closing the session regardless. */
const CANCEL_SETTLE_MS = 5_000
/**
 * What an agent sends in this long after a prompt's turn ended is that turn's
 * tail, unless it goes on past it: a last chunk that crossed the reply on the
 * wire is not the agent going back to work.
 */
const OWN_TURN_TAIL_MS = 2_000
/** The same after a stop, which an agent may take longer to hear. */
const OWN_TURN_STOPPED_TAIL_MS = 10_000
/**
 * How long an agent that never says when its own turn ends has to be quiet,
 * with nothing running and nothing asked, before the turn is over.
 */
const OWN_TURN_QUIET_MS = 15_000
/**
 * How long a request with no turn open waits for the agent to say it started
 * one. An agent can ask on a quicker road than the one its updates take, so
 * the request for a step of its own turn can come before the turn does.
 */
const OWN_TURN_ASK_MS = 500
/** How much of a tail is kept in case it turns out to be a turn. */
const OWN_TURN_HELD_MAX = 500
/** The updates that are an agent working, rather than saying something about the conversation. */
const OWN_TURN_UPDATES = new Set(['agent_message_chunk', 'agent_thought_chunk', 'tool_call'])
/** How long a stop's close and reopen may take before the conversation is given up as a dead agent's. */
const REOPEN_DEADLINE_MS = 15_000
/**
 * How long an agent's "no models" refusal stands before it is no longer claimed: an account can gain a model at any
 * time, and a surface that refuses up front on the claim (the phone's Start) must not refuse forever on an old one.
 * Past it the next open or model read asks the agent again.
 */
export const NO_MODELS_FRESH_MS = 60_000
/** Probes that cannot be closed and opened again, left open in the agent's shared process: each may hold helpers of its own. */
const HELD_PROBES_MAX = 4
/** A check that takes longer lets the next one in its folder go on, on another probe. */
const CHECK_TURN_MS = 10_000
/** A catalogue read that fails after this long is one a person waited for. */
const SLOW_REFUSAL_MS = 1_000
/** An agent drops what stood beside a declined request at once. One it drops later than this ran out by itself. */
const BESIDE_DECLINE_MS = 10_000

/** What a stop's reopen is opening on, so a reopen given up on can end it. */
interface ReopenTrack {
  connection?: AcpConnection
  abandoned?: boolean
  effectStarted?: boolean
  /** The agent answered the open with an error, so none of it is still under way. */
  refused?: boolean
  owner?: object
  id?: SessionId
  replay?: AcpSession
  published?: boolean
  isCurrent?: () => boolean
}
type ResumeOwner = { readonly token: object; readonly death: Promise<void>; readonly died: () => void; track?: ReopenTrack }

/**
 * What a start that arrives after the host has finished with the agent says.
 * One sentence for both refusals below, so they cannot drift apart.
 */
const shutDown = (name: string): Error => new Error(`${name} has been shut down.`)

/** ACP's stdio MCP server shape; env rides as {name, value} pairs. */
/**
 * Not every ACP agent accepts an MCP server. `@harnessdesk/dsh-acp` before
 * 0.6.0 refused a non-empty `mcpServers` outright ("Invalid params:
 * mcpServers is not supported"), OpenClaw refuses with "ACP bridge mode does
 * not support per-session MCP servers", and an agent that cannot host our
 * tool bridge should still open sessions — it simply does not get
 * HarnessDesk's plugin tools. The refusal is learned from the agent's own
 * answer and remembered until a different build of the agent answers.
 */
const REFUSES_TOOL_SERVER = /mcp[\s_-]?servers?\b/i

const mcpServersOf = (config: AcpAgentConfig, caller: string): readonly object[] =>
  config.toolServer
    ? [
        {
          name: config.toolServer.name,
          command: config.toolServer.command,
          args: [...config.toolServer.args],
          env: [
            ...Object.entries(config.toolServer.env ?? {}).map(([name, value]) => ({ name, value })),
            // The correlation token: the agent spawns this bridge for the
            // session it is opening, so the env is the one channel that ties
            // the bridge's tool calls back to that session.
            { name: 'HD_TOOLS_CALLER', value: caller },
          ],
        },
      ]
    : []

/**
 * The text an agent attached to a permission request, flattened.
 *
 * ACP's `ToolCallUpdate.content` is a list of blocks; a permission request
 * uses it for the explanation. Only text is read — a diff or an image block
 * on an approval is a rendering job this surface does not have.
 */
/**
 * What to call a tool call.
 *
 * ACP's `title` is meant to be the agent's own words about its own call, and
 * usually is — Cursor sends `Read README.md`, `Edit game.html`. For an MCP
 * tool it sends the literal word `Mcp`, for every one of them: twenty browser
 * calls, nine board calls and a file read all arrive under one nameless label.
 * The transcript then cannot say what an agent did, only that it did
 * something — and the browser pane, which recognises a browser call by its
 * name, reports *Idle* while that agent has both hands on the page.
 *
 * The call's own input carries the answer, and the adapter already keeps it:
 * `toolName` is the tool as its server registered it, `name` the same thing
 * namespaced. Used only where the title says nothing, because a real title is
 * the agent's own sentence and always wins.
 */
const GENERIC_TITLES = new Set(['mcp', 'tool', 'other', 'execute'])

const namedByItsInput = (raw: unknown): string | null => {
  if (raw === null || typeof raw !== 'object') return null
  const input = raw as { readonly toolName?: unknown; readonly name?: unknown }
  for (const candidate of [input.toolName, input.name]) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
  }
  return null
}

/**
 * ACP's `kind` as the verb a title can be missing.
 *
 * DeepSeek Harness's bridge titles a read with the path alone — `README.md`,
 * kind `read` — so the row named a file with the generic tool glyph and
 * printed the argument again beneath it. Only a title that is nothing but the
 * call's own path or pattern gets the verb: a title that says anything more
 * is the agent's own sentence and is kept as it is.
 */
const KIND_VERBS: Readonly<Record<string, string>> = {
  read: 'Read',
  edit: 'Edit',
  delete: 'Delete',
  move: 'Move',
  search: 'Search',
}
const OBJECT_KEYS = ['file_path', 'filePath', 'path', 'target_file', 'notebook_path', 'pattern', 'query']

const withKindVerb = (title: string, kind: string | undefined, raw: unknown): string => {
  const verb = kind ? KIND_VERBS[kind] : undefined
  if (!verb || raw === null || typeof raw !== 'object') return title
  const input = raw as Record<string, unknown>
  const isItsObject = OBJECT_KEYS.some((key) => typeof input[key] === 'string' && (input[key] as string).trim() === title)
  return isItsObject ? `${verb} ${title}` : title
}

export const toolNameOf = (
  update: { readonly title?: string; readonly kind?: string; readonly rawInput?: unknown },
  /**
   * What this call is already called, when one announcement has been seen.
   *
   * A call arrives more than once — announced, updated, completed — and the
   * later notices often carry the same generic title and nothing else. Without
   * this the merge copied that title verbatim and put `Mcp` back over a
   * `browser_open` that had already been worked out, so the *completed* row
   * lost the name. That is the row a person reads afterwards, and the one the
   * browser pane reads to say who is driving it.
   */
  already?: string,
): string => {
  const title = update.title?.trim()
  // The agent's own sentence wins whenever it actually says something —
  // with its verb put back when the title is only the call's own object.
  if (title && !GENERIC_TITLES.has(title.toLowerCase())) {
    // A later notice repeating the bare title without its input cannot show
    // the title is only the object again; the verb already put back stays.
    const kept = already?.trim()
    if (kept && Object.values(KIND_VERBS).some((verb) => kept === `${verb} ${title}`)) return kept
    return withKindVerb(title, update.kind, update.rawInput)
  }
  const named = namedByItsInput(update.rawInput)
  if (named) return named
  // Nothing better here: keep what was already resolved rather than letting a
  // second generic title undo the first one.
  const kept = already?.trim()
  if (kept && !GENERIC_TITLES.has(kept.toLowerCase())) return kept
  return title ?? kept ?? update.kind ?? 'tool'
}

export const permissionReason = (toolCall: AcpToolCallUpdate): string | null => {
  const blocks = Array.isArray(toolCall.content) ? toolCall.content : []
  const text = blocks
    .map((block) => {
      if (typeof block !== 'object' || block === null) return ''
      if (block['type'] === 'text' && typeof block['text'] === 'string') return block['text']
      const inner = block['content']
      if (
        block['type'] === 'content' &&
        typeof inner === 'object' &&
        inner !== null &&
        (inner as { type?: unknown }).type === 'text' &&
        typeof (inner as { text?: unknown }).text === 'string'
      ) {
        return (inner as { text: string }).text
      }
      return ''
    })
    .filter((part) => part.trim() !== '')
    .join('\n')
    .trim()
  return text === '' ? null : text
}

/** The text blocks of a tool's content, as result parts; anything else is skipped. */
export const textsInToolContent = (
  content: unknown,
): readonly { readonly type: 'text'; readonly text: string }[] => {
  if (!Array.isArray(content)) return []
  return content.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || entry.type !== 'content') return []
    const block = entry.content as { type?: string; text?: unknown } | null | undefined
    return block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0
      ? [{ type: 'text' as const, text: block.text }]
      : []
  })
}

/**
 * Extract image parts from tool content blocks.
 *
 * A picture in the tool's content — a screenshot, a Read of a PNG — becomes
 * an image part the transcript can draw. Any null, primitive or malformed blocks
 * are safely skipped.
 */
export const imagesInToolContent = (
  content: unknown,
): readonly { readonly type: 'image'; readonly url: string; readonly mimeType: string }[] => {
  if (!Array.isArray(content)) return []
  return content.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return []
    if (entry.type !== 'content') return []
    const block = entry.content as { type?: string; data?: string; mimeType?: string } | null | undefined
    if (typeof block !== 'object' || block === null) return []
    return block.type === 'image' && typeof block.data === 'string' && block.data.length > 0
      ? [
          {
            type: 'image' as const,
            url: `data:${block.mimeType || 'image/png'};base64,${block.data}`,
            mimeType: block.mimeType || 'image/png',
          },
        ]
      : []
  })
}

/**
 * Whether a path is still a directory an agent could be started in.
 *
 * Kept identical in semantics to `isDirectory` in `packages/server/src/host.ts`
 * so the refusal-sourced fact and the listing-sourced fact cannot drift.
 */
export const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Mode and model decide which other options exist, so they apply first. */
const rankOptionId = (id: string): number => (id === 'mode' ? 0 : id === 'model' ? 1 : 2)

/** An agent's confirmation copy, with its optional link normalised away when absent. */
const acpConfirm = (confirm: {
  readonly title: string
  readonly body: string
  readonly action: string
  readonly learnMore?: string | null
}): OptionConfirm => ({
  title: confirm.title,
  body: confirm.body,
  action: confirm.action,
  ...(confirm.learnMore ? { learnMore: confirm.learnMore } : {}),
})

/** A level id as shown: the bridge's label, else the id the agent used. */
const levelOf = (level: { readonly id: string; readonly label?: string | null }): {
  readonly id: string
  readonly label: string
} => ({ id: level.id, label: level.label?.trim() || (level.id === 'xhigh' ? 'Extra high' : level.id) })

/** The reasoning levels a bridge named on the model itself, if it named any. */
const levelsOfModel = (
  model: AcpModel,
): readonly { readonly id: string; readonly label: string }[] | null => {
  const levels = model._meta?.harnessdesk?.effortLevels
  return levels ? levels.map(levelOf) : null
}

/**
 * The reasoning levels declared on this model's own choice in a `model`
 * select control — the fallback for an agent that names its models only
 * through `configOptions`, never `session/new`'s `models`. Matched by id: a
 * choice's `_meta` speaks for that choice alone, never for a sibling that
 * said nothing (#1023 — a session with levels on `large` and none on `small`
 * must not hand `small` a copy of `large`'s).
 */
const levelsOfModelOption = (
  option: AcpConfigOption,
  modelId: string,
): readonly { readonly id: string; readonly label: string }[] | null => {
  if (option.id !== 'model' || option.type !== 'select' || !Array.isArray(option.options)) return null
  const choice = option.options.find((candidate) => candidate.value === modelId)
  const levels = (choice?._meta?.['harnessdesk'] as { effortLevels?: unknown } | undefined)?.effortLevels
  return Array.isArray(levels) ? levels.map(levelOf) : null
}

/**
 * The reasoning levels a session's own options describe — the fallback for an
 * agent that declares one effort control for whatever model is current. The
 * choice that means "leave it to the agent" is not a level and is dropped:
 * a catalogue lists what a model can do, not what a session was set to.
 */
const levelsOfOptions = (
  options: readonly AcpConfigOption[],
): readonly { readonly id: string; readonly label: string }[] => {
  const effort = options.find((option) => option.category === 'thought_level' && option.type === 'select')
  return (effort?.options ?? [])
    .filter((choice) => choice.value !== 'default')
    .map((choice) => levelOf({ id: choice.value, label: choice.value === 'xhigh' ? 'Extra high' : choice.name }))
}

/**
 * The declared file sources an agent reads before its environment, and the
 * ones it reads after, each in the order the registry lists them — at the
 * version that will run.
 *
 * A version that is not known keeps the order this has always had (every
 * file after the environment), because a gate that opens on a guess would
 * name a file the agent may not be reading.
 */
export const secretReadOrder = (
  secret: Pick<AcpSecretSpec, 'alsoAt'>,
  version?: string | null,
): { readonly before: readonly AcpSecretSource[]; readonly after: readonly AcpSecretSource[] } => {
  const before: AcpSecretSource[] = []
  const after: AcpSecretSource[] = []
  for (const source of secret.alsoAt ?? []) {
    const first = source.outranksEnvFrom !== undefined && versionAtLeast(version, source.outranksEnvFrom)
    if (first) before.push(source)
    else after.push(source)
  }
  return { before, after }
}

/**
 * Whether a declared secret is available to the agent, and from where — never
 * what it is.
 *
 * The order is the agent's own, at the version that will run it
 * (`secretReadOrder`): HarnessDesk's broker feeds the process environment,
 * which most agents read first, and the declared files are consulted in the
 * order the registry lists them — except a file the agent is known to read
 * ahead of its environment, which wins over the broker's key too. Reporting
 * the source is the point: "not signed in" about an agent that has a key in
 * its own store is false, and so is "key stored" when the interface's copy is
 * the one being ignored.
 */
export const whereSecretLives = (
  secret: AcpSecretSpec,
  resolve?: (env: string) => string | undefined,
  /** The agent's own configured environment, which a path may name a variable from. */
  agentEnv?: Readonly<Record<string, string>>,
  /** The version that will run, when the host read one. */
  version?: string | null,
): {
  readonly kind: 'apiKey' | 'externalKey'
  readonly detail: string
  readonly storedCopy?: true
  readonly outranksHandedKey?: true
} | null => {
  const { before, after } = secretReadOrder(secret, version)
  for (const source of before) {
    if (!readsKey(source, secret.env, agentEnv)) continue
    // A key found on this side is read ahead of the one HarnessDesk hands over,
    // held or not (`outranksHandedKey`). The interface's own copy, when there is
    // one, is still in the broker and still the one the person can replace or
    // remove; `storedCopy` is how a surface knows to keep offering that.
    return {
      kind: 'externalKey',
      detail: source.label,
      outranksHandedKey: true,
      ...(typeof resolve?.(secret.env) === 'string' ? { storedCopy: true as const } : {}),
    }
  }
  if (typeof resolve?.(secret.env) === 'string') return { kind: 'apiKey', detail: 'API key' }
  const inherited = agentEnv?.[secret.env] ?? process.env[secret.env]
  if (typeof inherited === 'string' && inherited !== '') {
    return { kind: 'externalKey', detail: `the ${secret.env} in HarnessDesk's environment` }
  }
  for (const source of after) {
    if (readsKey(source, secret.env, agentEnv)) return { kind: 'externalKey', detail: source.label }
  }
  return null
}

/**
 * Where a declared secret source resolves to on disk — the one place `~` and
 * `${NAME:-fallback}` are expanded, so a path this reads and a path this
 * reports finding are never two different files.
 *
 * `${NAME:-fallback}` at the start of a path is the agent's own home
 * variable — DSH keeps its store under `$DSH_HOME` when that is set — read
 * from the agent's configured environment, then from the one it inherits.
 * `~` is always the machine's own home directory, never a row's own `HOME`
 * override: this mirrors what the agent's own process would resolve `~` to,
 * since it is the agent's own file this reads, not a sandboxed copy of it.
 */
export const secretSourcePath = (source: AcpSecretSource, agentEnv?: Readonly<Record<string, string | undefined>>): string => {
  const expanded = source.path.replace(/^\$\{([A-Z_][A-Z0-9_]*):-([^}]*)\}/, (_whole, name: string, fallback: string) => {
    const set = agentEnv?.[name] ?? process.env[name]
    return set !== undefined && set !== '' ? set : fallback
  })
  return expanded.startsWith('~') ? join(homedir(), expanded.slice(1)) : expanded
}

/**
 * A key's value out of one of an agent's declared file sources, or `null`
 * when the file is absent or does not name the key. The one reader for this
 * shape — `readsKey` below (presence only) and every meter that needs the
 * value itself (DeepSeek Harness's balance meter, `usage/deepseek.ts`) call
 * this rather than keeping a second copy that can disagree with it on what
 * a path or a value even is.
 */
export const readKeyValue = (
  source: AcpSecretSource,
  key: string,
  agentEnv?: Readonly<Record<string, string | undefined>>,
): string | null => {
  const path = secretSourcePath(source, agentEnv)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  // YAML is matched in both styles the store is written in: a block mapping
  // per line, and the one-line flow mapping DSH's own writer produces
  // (`{ DEEPSEEK_API_KEY: sk-… }`). A key only found at the start of a line
  // would miss the file the vendor actually writes.
  const found =
    source.format === 'yaml'
      ? new RegExp(`(?:^|[{,])\\s*${key}\\s*:\\s*([^,}\\n]*)`, 'm').exec(text)
      : new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*)$`, 'm').exec(text)
  if (!found) return null
  const value = found[1]!.trim().replace(/^['"]|['"]$/g, '').trim()
  return value.length > 0 && !value.startsWith('#') ? value : null
}

/** True when the file names this key with a non-empty value. Reads no value out. */
const readsKey = (source: AcpSecretSource, key: string, agentEnv?: Readonly<Record<string, string | undefined>>): boolean =>
  readKeyValue(source, key, agentEnv) !== null

/**
 * A select's choices as one flat list.
 *
 * ACP lets an agent group a select's choices — `{ group, name, options }` in
 * place of `{ value, name }` — and DeepSeek Harness's own server does, one
 * group per provider. Everything downstream reads a choice as a value and a
 * name, so a group read as a choice was a nameless value labelled with the
 * provider, and the model inside it could not be picked. Read once, where the
 * options arrive, so nothing further in has to know groups exist.
 */
export const flatConfigOptions = (
  options: readonly AcpConfigOption[] | null | undefined,
): readonly AcpConfigOption[] =>
  (options ?? []).map((option) => {
    const choices = option.options as readonly unknown[] | undefined
    if (!Array.isArray(choices) || !choices.some(isChoiceGroup)) return option
    return {
      ...option,
      options: choices.flatMap((choice) =>
        isChoiceGroup(choice) ? choice.options : [choice as NonNullable<AcpConfigOption['options']>[number]],
      ),
    }
  })

/** An agent's own word that this choice stands for another in the same list; anything else is not an alias. */
const aliasOf = (
  choice: { readonly value: string; readonly _meta?: { readonly [key: string]: unknown } | null },
  all: readonly { readonly value: string }[],
): { aliasOf?: string } => {
  const target = (choice._meta?.['harnessdesk'] as { aliasOf?: unknown } | undefined)?.aliasOf
  return typeof target === 'string' && target !== choice.value && all.some((one) => one.value === target) ? { aliasOf: target } : {}
}

const isChoiceGroup = (
  choice: unknown,
): choice is { readonly group: string; readonly options: NonNullable<AcpConfigOption['options']> } =>
  typeof choice === 'object' &&
  choice !== null &&
  typeof (choice as { group?: unknown }).group === 'string' &&
  Array.isArray((choice as { options?: unknown }).options)

/**
 * ACP's four categories are the capability surface's four; an agent's own
 * (`_something`, by ACP convention) passes through for the interface to
 * treat as `other`. Anything else is `other` outright.
 */
const acpCategory = (id: string, category: string | null | undefined): OptionCategory => {
  if (id === 'auto_approve') return '_permissions'
  if (category === 'mode' || category === 'model' || category === 'thought_level' || category === 'other') {
    return category
  }
  return category?.startsWith('_') ? (category as `_${string}`) : 'other'
}

export class AcpRuntime implements AgentRuntime {
  readonly #config: AcpAgentConfig
  #reopenFolder?: (id: SessionId) => SessionReopenFolder | undefined

  #recordedCwd?: (id: SessionId) => Promise<string | undefined>
  #deskCwd?: (id: SessionId) => string | undefined

  setReopenFolderResolver(resolve: (id: SessionId) => SessionReopenFolder | undefined, recordedCwd?: (id: SessionId) => Promise<string | undefined>,
    deskCwd?: (id: SessionId) => string | undefined): void {
    this.#reopenFolder = resolve
    this.#recordedCwd = recordedCwd
    this.#deskCwd = deskCwd
  }

  #searchListing: { readonly rows: readonly AcpSessionRow[]; readonly expiresAt: number } | null = null
  #searchListingGeneration = 0
  /**
   * Read on construction and again on each start; see `RuntimeInfo.provider`.
   * Three values, not two: `undefined` when this agent has no provider
   * reader configured at all (`known-agents.ts` names none for it, or the
   * row matched none), `null` when it has one and that reader could not
   * rule out an override, and a vendor id when it could. The independence
   * guard treats the first two identically — neither is ever taken for
   * independent — but a stall naming why can tell "nothing to fix" from
   * "fix that agent's own configuration" apart.
   */
  #provider: string | null | undefined = undefined
  #providerRead: Promise<void> = Promise.resolve()
  /** Set when the agent answered that it cannot take an MCP tool server. */
  #toolServerRefused = false
  /**
   * A stored key changed since the agent last started, so the next handshake
   * tells it to use the key — see `AcpSecretSpec.acpMethod`.
   */
  #keyAuthPending = false
  /** The initial key switch belongs only to the control process that began it. */
  #startupKeyAuth: { readonly process: number; readonly settled: Promise<void> } | null = null
  /**
   * The keys in the environment the running agent was spawned with. What
   * `resolveSecret` says now may be newer than what the process got — a key
   * stored while it was starting — and the agent can only be told to use a
   * key it actually has.
   */
  #handedKeys: ReadonlySet<string> = new Set()
  /** The agent accepted being told to use a stored key, and nothing has told it otherwise since. */
  #keyTold = false
  // Local admission order resolves competing successful operations. It is
  // not a claim about when a provider applied concurrent requests.
  #modeOperationClock = 0
  #acceptedModeOperation = 0
  #controlProcessGeneration = 0
  /** The version of the agent that refused the tool server; a different one is asked again. */
  #refusedBy: string | null | undefined = undefined
  /** The agent's bridge declared that it carries the desk's standing instruction. */
  #briefs = false

  readonly #connection: AcpConnection
  readonly #sessions = new Map<SessionId, AcpSession>()
  readonly #openedBridgeTokens = new WeakMap<object, string>()
  readonly #bridgeHandles = new WeakSet<AcpSession>()
  readonly #environments = new Map<SessionId, Readonly<Record<string, string>>>()
  readonly #resuming = new Map<SessionId, Promise<AgentSession>>()
  readonly #resumeEventFence = new ResumeEventFence()
  readonly #resumeOwners = new Map<SessionId, ResumeOwner>()
  readonly #resumeOwnerListeners = new Set<(owner: object, release?: RuntimeResumeRelease) => void>()
  #forgetResumeOwners(connection?: AcpConnection, owners = [...this.#resumeOwners.entries()], released?: AgentSession | 'idle'): void {
    for (const [id, owner] of owners) {
      if (this.#resumeOwners.get(id) !== owner || connection && owner.track?.connection !== connection) continue
      // An open the agent refused has ended, with the agent's own reason, and left nothing that a death would have to end. What
      // stops after it, the process made for it or the shared one now at rest, must not reach the host before that reason.
      if (owner.track?.refused) continue
      this.#resumeOwners.delete(id)
      this.#resumeEventFence.forget(id, owner.token)
      owner.died()
      // Closing the last handle on a shared process also retires its siblings' owners.
      const release = released === 'idle' ? { sessionId: id }
        : released ? { sessionId: id, handle: released } : undefined
      for (const listener of this.#resumeOwnerListeners) listener(owner.token, release)
    }
  }
  #trackOwnedReplay(track?: ReopenTrack): void {
    if (!track?.owner || !track.id || !track.connection || !track.replay || track.published) return
    this.#resumeEventFence.track(track.id, track.owner, track.connection, track.replay)
    if (track.abandoned) this.#resumeEventFence.retire(track.id, track.owner)
  }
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
    const track: ReopenTrack = { owner: token, id }
    owner.track = track
    this.#cancelReadRest(id)
    const result = this.#resumeSession(id, options, track, true)
    return { result, ownsHandle: handle => this.#resumeOwners.get(id) === owner && owner.track === track && track.replay === handle && this.#sessions.get(id) === handle, retire: async state => {
      track.abandoned = true
      track.published = state.published
      if (state.published) this.#resumeEventFence.forget(id, token)
      else this.#trackOwnedReplay(track)
      await result.catch(() => {})
      // An open the agent refused left nothing to retire. What it still says of the replay stays fenced (`ResumeEventFence`).
      if (!track.effectStarted || track.refused) {
        if (owner.track === track) owner.track = undefined
        return
      }
      // The shared peer can keep sending same-ID updates after its response. Only its actual death proves retirement.
      await owner.death
    } }
  }

  /**
   * The folder each conversation opened here was opened in, as the agent
   * accepted it in `session/new`. For an agent that keeps no listing — Gemini
   * CLI — this is the only word it ever gives on where a conversation works,
   * so it outlives the agent's restarts, which drop every live session and
   * leave the host to reopen them on their next use. Only conversations handed
   * out are kept, in a folder named in full: each is one the host holds open
   * already, so reopening it there opens nothing new. It goes with the
   * conversation, when the agent deletes it, and with this runtime.
   */
  readonly #openedIn = new Map<SessionId, string>()
  /** Loads owned only by readSession; an explicit resume takes ownership. */
  readonly #transientReads = new Set<SessionId>()
  readonly #reads = new Map<SessionId, Promise<Session>>()
  readonly #listeners = new Set<(event: AgentEvent) => void>()
  readonly #healthListeners = new Set<(health: RuntimeHealth) => void>()
  readonly #infoListeners = new Set<() => void>()
  #health: RuntimeHealth = { state: 'idle' }
  #discoveredFailure: RuntimeHealth | null = null
  #initialized: AcpInitializeResult | null = null
  /** The agent CLI behind the bridge, once looked for; null when not found or not declared. */
  #executable: ResolvedExecutable | null = null
  /** What the host last decided to run, when it decides at all. */
  #launch: AcpLaunchDecision | null = null
  readonly #cliAccount: CliAccount
  #discoveredLaunch: AcpLaunchDecision | null | undefined
  #transportChanged = false
  #readyRecheck?: { health: RuntimeHealth; result: Promise<AcpLaunchDecision | null | undefined> }

  // A running peer keeps its handshake. A different transport on disk cannot
  // serve that peer's account commands or launch the next turn on its behalf.
  #recheckLaunch(): Promise<AcpLaunchDecision | null | undefined> {
    const health = this.#health
    if (health.state !== 'ready') return Promise.resolve(this.#config.resolveLaunch?.('recheck'))
    if (this.#readyRecheck?.health === health) return this.#readyRecheck.result
    const result = boundedProgramLookup(Promise.resolve().then(() => this.#config.resolveLaunch?.('recheck'))).then(decision => {
      if (this.#disposed || this.#health !== health) return undefined
      if (decision && 'command' in decision) {
        const changed = this.isUnifiedGrok !== Boolean(decision.unified)
        if (changed !== this.#transportChanged) {
          this.#transportChanged = changed
          this.#lastAccount = null
          for (const listener of this.#infoListeners) listener()
          this.emit({ type: 'account/changed', runtime: runtimeId(this.#config.id) })
        }
      }
      return decision
    }).finally(() => {
      if (this.#readyRecheck?.result === result) this.#readyRecheck = undefined
    })
    this.#readyRecheck = { health, result }
    return result
  }

  assertTransportCurrent(): void {
    if (this.#transportChanged) throw new Error(TRANSPORT_RESTART)
  }

  get #selectedLaunch() {
    const chosen = this.#discoveredLaunch === undefined ? this.#launch : this.#discoveredLaunch
    return chosen && 'command' in chosen ? chosen : null
  }
  /** Whether this conversation stands under a seat's ceiling, at any level, or under a narrowed grant. */
  standsUnderCeiling(id: SessionId): boolean {
    return this.#standingCeilings.has(id) || this.#sessionCeilings.has(id) || this.#narrowedSessions.has(id)
  }

  /** Whether this conversation stands under a seat's ceiling, at any level, and so is a seat's. */
  standsUnderSeat(id: SessionId): boolean {
    return this.#standingCeilings.has(id) || this.#sessionCeilings.has(id)
  }

  /** Whether limits a person stored narrow this conversation, as the host last said. */
  standsNarrowed(id: SessionId): boolean {
    return this.#narrowedSessions.has(id)
  }

  /**
   * Host-only: says whether limits a person stored narrow this conversation. Marked, nothing is answered for it here; not, what the
   * host says is what it stands on, and no mark an earlier open or handle put there is. Whether this changed what it stood on.
   */
  narrowSession(id: SessionId, narrowed: boolean): boolean {
    const was = this.#narrowedSessions.has(id)
    if (narrowed) this.#narrowedSessions.add(id)
    else this.#narrowedSessions.delete(id)
    return was !== narrowed
  }

  get isUnifiedGrok(): boolean {
    return this.#selectedLaunch?.unified !== undefined || (
      this.#discoveredLaunch === undefined && !this.#launch && this.#restored?.launchedVersion?.endsWith(' [unified]') === true
    )
  }
  get inventoryProfile(): { readonly brand: 'grok'; readonly home?: string } | undefined {
    if (!this.isUnifiedGrok) return undefined
    const env = this.#programEnvironment(this.#selectedLaunch)
    const home = env['GROK_HOME'] ?? process.env['GROK_HOME']
    if (home && isAbsolute(home)) return { brand: 'grok', home }
    const seatHome = env['HOME']
    return { brand: 'grok', ...(seatHome && isAbsolute(seatHome) ? { home: join(seatHome, '.grok') } : {}) }
  }
  get #accountConfig(): AcpAccountCommands | undefined {
    if (this.#config.accountDependsOnLaunch && !this.#selectedLaunch) return undefined
    return this.#selectedLaunch?.unified?.account ?? this.#config.account
  }
  get #account(): CliAccount | null { return this.#accountConfig ? this.#cliAccount : null }
  get #secrets(): readonly AcpSecretSpec[] { return this.#selectedLaunch?.unified?.secrets ?? this.#config.secrets ?? [] }
  get #name(): string {
    return this.isUnifiedGrok && ['Cursor', 'Cursor Agent'].includes(this.#config.name) ? 'Grok Build' : this.#config.name
  }

  /** A cached handshake or account from the other CLI generation describes a different agent. */
  #forgetReplacedPeer(next: AcpLaunchDecision | null | undefined): void {
    if (!next || !('command' in next) || this.isUnifiedGrok === Boolean(next.unified)) return
    this.#idleInfo = null
    this.#restored = null
    this.#lastAccount = null
    this.#signIn = { state: 'unknown' }
    this.#refused = false
    this.#initialized = null
    this.#historyCache = null
    this.#catalogKnown = false
    this.#catalogRefusedAt = null
    this.#catalog = []
    this.#commandsKnown = false
    this.#commands = []
    this.#probeOptions = null
    this.#folderOptions.clear()
    this.#folderDefaultModels.clear()
  }


  /** Sign-ins started over ACP that nobody has cancelled; see `#authenticateOverAcp`. */
  readonly #acpLogins = new Set<string>()
  readonly #acpLoginTimers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #cliLoginGenerations = new Map<string, AuthWorld>()
  readonly extensions: AcpExtensions | undefined
  /**
   * Set once the agent has shown it speaks the background-task extension —
   * either by declaring it at `initialize`, or by pushing a list, which is
   * the stronger evidence of the two.
   */
  #tasks: AcpTasks | null = null
  /** Decoded once from `initialize`'s `_meta.harnessdesk.attachments`; `null` until shaken, and forever if the peer never declared it. */
  #attachmentCapability: AcpAttachmentCapability | null = null
  /** Read ceiling enforcement is claimed only after an ACP peer advertises the bridge contract. */
  #readCeiling = false
  #canManage = false
  readonly #managers = new Set<AcpManager>()
  /** A write list is guarded, and read back, only by a peer that advertises the bridge contract for it at `initialize`. */
  #writeRootsGuard = false
  /**
   * The folders each conversation was last told it may change, which an open that names none is sent again: what a person stored
   * outlives a handle, and a reopen that left the list out would leave the agent holding none. An open that says no limits narrow
   * the conversation, or that says no list narrows its writes (an empty one), takes it away (`#writeRootsAtOpen`). Held for this run
   * only, as the handles are.
   */
  readonly #grantWrites = new Map<SessionId, readonly string[]>()
  readonly #sessionCeilings = new Map<SessionId, CeilingLevel>()
  readonly #testCheckouts = new Set<SessionId>()
  /**
   * Every conversation opened under a seat's ceiling, at any level. Only a
   * read ceiling is enforced in here (`#sessionCeilings`); an edit, publish
   * or merge seat is held as asked, so the person answering each card is the
   * whole of its enforcement, and nothing here may answer for them.
   */
  readonly #standingCeilings = new Set<SessionId>()
  /**
   * Every conversation that stands under a narrowed HarnessDesk grant, which nothing here may answer for either: its requests
   * reach the host, which holds them to the limits. Whatever the host last said of it (`narrowed` at an open, `standNarrowed` on a
   * live one) and never anything worked out here: an open that says nothing leaves it as it is (a read, or the load of a
   * conversation to be branched, says nothing), one that says it is not narrowed takes it away, and a branch is told like any
   * conversation, never given its source's.
   */
  readonly #narrowedSessions = new Set<SessionId>()
  /** Handles opened with the peer's native guard, distinct from a requested ceiling. */
  readonly #readGuardedSessions = new WeakSet<AcpSession>()
  /**
   * What each live session was actually prepared with, kept for
   * `attachmentReceipt` — which the protocol asks by session id alone — to
   * know both the exact key to ask the peer for and the exact set of names
   * a receipt may claim as loaded. Never re-derived from the current Agent:
   * decision "reapply the same approved input on recreate, resume and fork"
   * means this is the frozen record, not a fresh read.
   */
  readonly #attachmentInputs = new Map<SessionId, SessionAttachments>()
  /**
   * Set the moment `dispose()` begins, and never cleared.
   *
   * The host disposes a runtime on its way out — `Host.dispose()` at quit,
   * `unregister` when an account is removed — and after that nothing is
   * coming back to reap what it spawns. That matters because a start can be
   * *in flight* when dispose lands: the catalogue refresher restarts an idle
   * agent through `#restartIfIdle`, and between that stop and the spawn
   * `start()` yields twice, once to ask the host what to run and once to find
   * the CLI on disk. Land the quit in that gap and there is nothing for the
   * transport to notice — the old family was reaped before the gap opened, so
   * the shutdown returns at once — and the woken start puts a bridge, the
   * vendor CLI behind it and that CLI's own MCP servers into a process table
   * nobody will look at again. Exactly the family
   * `transport-acp/test/lifetime.test.ts` exists to prevent, reached by a
   * door on this side of it.
   *
   * `AcpConnection` cannot answer this and should not try. Its rule is one
   * generation at a time, which a start arriving with nothing in flight
   * satisfies honestly; that there will be no *next* caller is the host's
   * knowledge, and this is where the host keeps it.
   */
  #disposed = false

  constructor(config: AcpAgentConfig) {
    this.#config = config
    if (config.identityIsStatus) this.getAccountForPolling = () => this.#accountStatus(true)
    if (config.probeSessionsFile) {
      try {
        for (const line of readFileSync(config.probeSessionsFile, 'utf8').split('\n').filter(Boolean)) {
          const id: unknown = JSON.parse(line)
          if (typeof id !== 'string') throw new Error('Invalid option probe identity.')
          this.#storedProbeIds.add(makeSessionId(id))
        }
        for (const [id, kept] of readKeptProbes(config.probeSessionsFile)) if (this.#storedProbeIds.has(id)) this.#keptProbes.set(id, kept)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    this.#providerRead = this.#refreshProvider()
    this.#cliAccount = new CliAccount(
      () => this.#accountCommands(),
      runtimeId(config.id),
      (event) => this.#accountEvent(event),
      (message, details) => config.logger?.debug?.(message, details),
      undefined,
      config.baseEnv,
    )
    this.extensions = config.mcp
      ? new AcpExtensions(new CliMcp(config.mcp, (msg, details) => config.logger?.debug?.(msg, details), config.baseEnv))
      : undefined
    this.#connection = this.#makeConnection()
  }

  /**
   * `own`: a connection that serves something else than conversations, and answers for itself. It is started without any
   * key, the desk's stored ones included, and what its process writes is not logged: it may hold an account or the conversation.
   * The bridge starts the agent itself with less still (`managerEnvironment`).
   */
  #makeConnection(worker = false, own?: ManagerHandlers): AcpConnection {
    const config = this.#config
    const connection = new AcpConnection({
      command: config.command,
      args: config.args ?? [],
      ...(own ? { baseEnv: () => withoutKeys(config.baseEnv?.() ?? process.env) } : config.baseEnv ? { baseEnv: config.baseEnv } : {}),
      ...(config.cwd ? { cwd: config.cwd } : {}),
      // Secrets are read at spawn, not at registration: a key stored after
      // the app started must reach the next process without a restart.
      env: () => {
        const keys = own ? {} : Object.fromEntries(
          this.#secrets
            .map((secret) => [secret.env, config.resolveSecret?.(secret.env)])
            .filter((pair): pair is [string, string] => typeof pair[1] === 'string'),
        )
        if (!worker) {
          this.#handedKeys = new Set(Object.keys(keys))
          // A fresh process may start in a different auth mode after a desktop restart.
          if (this.#secrets.some(secret => secret.acpMethod && this.#handedKeys.has(secret.env))) this.#keyAuthPending = true
        }
        const env = {
          ...this.#programEnvironment(this.#launch, keys),
          ...(!this.isUnifiedGrok && config.executable ? executableEnvironment(config.executable, this.#executable) : undefined),
        }
        return own ? withoutKeys(env) : env
      },
      onNotification: (method, params) => this.#onNotification(connection, method, params),
      onRequest: (method, params) => this.#onAgentRequest(connection, method, params),
      onStderr: (line) => own ? undefined : config.logger?.debug?.('agent stderr', { agent: config.id, line }),
      /* Not `onStderr`: that is the agent's own output and the host files it
         at `debug`, which a default run drops on the floor. This is the host
         saying a shutdown did not finish, and it is the only reason the kill
         ceiling is a ceiling rather than a number somebody picked. */
      onShutdownIncomplete: (detail) =>
        config.logger?.warn?.('agent shutdown incomplete', { agent: config.id, detail }),
      onExit: (code) => worker ? this.#workerExited(connection, code) : this.#onExit(code),
      ...own,
    })
    return connection
  }

  /** The environment a resolved launch inherits from this runtime's registration. */
  get launchBaseEnv(): AcpAgentConfig['env'] {
    return this.#config.launchBaseEnv ?? this.#config.env
  }

  #programEnvironment(decision: AcpLaunchDecision | null | undefined, secrets?: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
    const launch = decision && 'command' in decision ? decision : null
    const base = launch ? this.launchBaseEnv : this.#config.env
    const env = { ...base, ...launch?.env, ...secrets }
    if (launch?.unified) {
      delete env['CURSOR_ACP_COMMAND']
      delete env['ELECTRON_RUN_AS_NODE']
    }
    return env
  }

  readonly #workers = new Set<AcpConnection>()
  readonly #sessionConnections = new Map<SessionId, AcpConnection>()
  // Releasing a handle doesn't confirm writer exit. Keep the writer's
  // connection until its process has exited or its delete has succeeded.
  readonly #trashOwners = new Map<AcpConnection, Set<SessionId>>()
  readonly #deleting = new Set<SessionId>()
  readonly #pendingForks = new Map<AcpConnection, number>()
  readonly #closing = new Map<SessionId, Promise<void>>()
  /** Kept probes being opened again: taken, though no session stands for them yet. */
  readonly #reopening = new Set<SessionId>()
  #sharedReleasePending = false
  #idleStopping: Promise<void> | null = null
  readonly #readRest = new Map<SessionId, ReturnType<typeof setTimeout>>()

  #cancelReadRest(id: SessionId): void {
    clearTimeout(this.#readRest.get(id))
    this.#readRest.delete(id)
  }

  #restReadLater(session: AcpSession): void {
    this.#cancelReadRest(session.id)
    // Closed, it could not be opened again: a few stay until the process rests.
    if (this.#keptProbes.has(session.id) && !this.#canReopenProbes &&
      this.connectionFor(session.id) === this.#connection && this.#heldProbes <= HELD_PROBES_MAX) return
    const timer = setTimeout(() => {
      this.#readRest.delete(session.id)
      const id = session.id
      const probe = this.#isProbe(id)
      void session.close()
        .then(() => probe ? this.#eraseProbe(id) : undefined, (error) => {
          this.#keptProbes.delete(id)
          this.#config.logger?.warn?.('a read handle could not close', {
            agent: this.#config.id, error: describeAcp(error),
          })
        })
    }, 5_000)
    timer.unref()
    this.#readRest.set(session.id, timer)
  }

  /**
   * A probe that has been closed no longer needs to exist. An agent that
   * declared `ACP_SESSION_DELETE` is asked to remove it from its own history,
   * so it never shows up there as an untitled conversation; any other agent
   * keeps it, and the next draft probe takes it up again (`#spareProbe`)
   * rather than opening one more.
   */
  async #eraseProbe(id: SessionId): Promise<void> {
    if (!this.#canDelete || !this.#storedProbeIds.has(id) || this.#sessions.has(id)) return
    try {
      await this.#deleteStoredSession(id)
      this.#retireProbe(id)
    } catch (error) {
      this.#config.logger?.warn?.('the agent would not delete a probe session', {
        agent: this.#config.id, error: describeAcp(error),
      })
    }
  }

  async #restSharedIfUnused(released?: AgentSession): Promise<void> {
    if (this.#sharedReleasePending && await this.stopForIdle(released)) this.#sharedReleasePending = false
  }

  #workerExited(connection: AcpConnection, _code: number | null): void {
    for (const [id, owned] of this.#sessionConnections) {
      if (owned !== connection) continue
      const session = this.#sessions.get(id)
      if (session) {
        this.#retireBridge(session)
        session.agentDied()
      }
      this.#sessions.delete(id)
      this.#tasks?.forget(id)
      this.#sessionConnections.delete(id)
      if (this.#probe?.id === id) { this.#probe = null; this.#probeId = null }
      if (!this.#isProbe(id)) this.emit({ type: 'session/detached', sessionId: id })
    }
    // Keep the connection until its process group has been reaped.
    void this.#stopWorker(connection).catch(error => this.#config.logger?.warn?.('a worker could not stop', { agent: this.#config.id, error: describeAcp(error) }))
  }

  readonly #releasingWorkers = new WeakMap<AcpConnection, AgentSession>()

  async #stopConnection(connection: AcpConnection): Promise<void> {
    await connection.stop()
    if (await connection.shutdownComplete() && !connection.alive) this.#trashOwners.delete(connection)
  }

  /** Retire only the owners held by this exact dedicated worker after it stops. */
  async #stopWorker(connection: AcpConnection, released?: AgentSession): Promise<void> {
    const owners = [...this.#resumeOwners.entries()].filter(([, owner]) => owner.track?.connection === connection)
    // The worker exit callback and the requested close can join the same stop.
    if (released) this.#releasingWorkers.set(connection, released)
    try {
      await this.#stopConnection(connection)
      this.#workers.delete(connection)
      this.#forgetResumeOwners(connection, owners, this.#releasingWorkers.get(connection))
    } finally {
      if (released) this.#releasingWorkers.delete(connection)
    }
  }

  #stoppingConnections: Promise<void> | null = null

  async #stopConnections(): Promise<void> {
    // The next process is given the secret as it is now.
    this.#forgetSecretLook()
    for (const id of this.#readRest.keys()) this.#cancelReadRest(id)
    for (const timer of this.#acpLoginTimers.values()) clearTimeout(timer)
    this.#acpLoginTimers.clear()
    this.#stoppingConnections ??= (async () => {
      this.#controlProcessGeneration++
      for (const session of this.#sessions.values()) this.#retireBridge(session)
      await Promise.all([this.#connection, ...this.#workers].map(connection => this.#stopConnection(connection)))
      this.#workers.clear()
      this.#sessionConnections.clear()
    })()
    const stopping = this.#stoppingConnections
    try { await stopping } finally {
      if (this.#stoppingConnections === stopping) this.#stoppingConnections = null
    }
  }

  /** In a process of its own: resting, restarting or ending the one the person's conversations are in leaves it alone. */
  async openManager(options: ManagerSessionOptions): Promise<ManagerSession> {
    if (this.#disposed) throw new ManagerError('failed', 'The agent has stopped.')
    if (!this.info.manager) throw new ManagerError('not-held', 'This version of the agent cannot be held to managing only.')
    const manager = new AcpManager(options, handlers => {
      const connection = this.#makeConnection(true, handlers)
      if (this.#launch && !('blocked' in this.#launch)) connection.withCommand(this.#launch.command, this.#launch.args, this.#launch.cwd)
      return connection
    })
    this.#managers.add(manager)
    manager.onEnd(() => this.#managers.delete(manager))
    await manager.open(connection => this.#initializeConnection(connection))
    return manager
  }

  /** A key kept at the desk goes to the conversations and never to a manager session, so one that is kept answers no. */
  async managerSharesAccount({ cwd }: { readonly id: SessionId; readonly cwd: string | null }): Promise<boolean> {
    if (this.#handedKeys.size > 0 || this.#secrets.some(secret => typeof this.#config.resolveSecret?.(secret.env) === 'string')) return false
    try { return await this.#config.signInOnly?.(cwd) === true } catch { return false }
  }

  connectionFor(id: SessionId): AcpConnection {
    return this.#sessionConnections.get(id) ?? this.#connection
  }

  #bindSessionConnection(id: SessionId, connection: AcpConnection): void {
    this.#sessionConnections.set(id, connection)
    if (this.#canDelete !== 'trash') return
    const sessions = this.#trashOwners.get(connection) ?? new Set<SessionId>()
    sessions.add(id)
    this.#trashOwners.set(connection, sessions)
  }

  /** Whether this agent's bridge says it can tell that its model has asked for nothing yet. */
  get tellsFirstTool(): boolean {
    return (this.#initialized?._meta?.['harnessdesk'] as Record<string, unknown> | undefined)?.[ACP_FIRST_TOOL_CAPABILITY] === true
  }

  get info(): RuntimeInfo {
    if (this.#health.state !== 'ready' && this.#idleInfo) return this.#idleInfo
    const tagline = this.#transportChanged ? TRANSPORT_RESTART
      : this.isUnifiedGrok ? 'Grok Build over native ACP.' : this.#config.tagline
    const selfVersion = this.#initialized?.agentInfo?.version ?? null
    const effectiveVersion =
      (!this.#config.executable || this.isUnifiedGrok) && (selfVersion === null || /^(?:0\.0\.0(?:-dev)?|dev|unknown)$/i.test(selfVersion.trim()))
        ? this.launchedVersion ?? selfVersion
        : selfVersion

    return {
      id: runtimeId(this.#config.id),
      name: this.#name,
      // The bridge's own version, as it introduced itself; the CLI it drives
      // is reported separately, because that is the one that decides which
      // models exist. When a direct CLI agent reports no version or a placeholder,
      // fall back to the probed CLI version launched by the host (#354).
      version: effectiveVersion,
      drives: !this.isUnifiedGrok && this.#config.executable
        ? this.#executable
          ? { command: this.#config.executable.command, version: this.#executable.version }
          : null
        : null,
      capabilities: this.#capabilities(),
      ...(this.#readCeiling
        ? { ceilings: { read: { settings: [], how: 'PreToolUse blocks every write-class tool, unknown MCP server, and shell command outside the read-only allowlist.' } } }
        : {}),
      ...(this.#canManage ? { manager: MANAGER_CONTROL } : {}),
      ...(this.#writeRootsGuard ? { grantControls: { write: ACP_GRANT_CONTROLS.write } } : {}),
      // Phase 12's stronger session contract — a sibling of `capabilities`,
      // never folded into it, and absent (not `unsupported`) until this
      // runtime has actually shaken hands: "what a runtime may claim before
      // it has observed anything" is nothing.
      ...(this.#initialized
        ? { attachments: toAttachmentSupport(this.#attachmentCapability, this.#config.id, effectiveVersion ?? '', this.#name) }
        : {}),
      ...(this.#config.unattended ? { unattended: this.#config.unattended } : {}),
      provider: this.#provider,
      ...(this.#noModelsAt !== null && Date.now() - this.#noModelsAt < NO_MODELS_FRESH_MS ? { modelsUnavailable: noModelsAvailableMessage(this.#name) } : {}),
      presentation: {
        name: this.#name,
        ...(this.#name !== this.#config.name ? { alias: this.#config.name === 'Cursor Agent' ? 'Cursor' : this.#config.name } : {}),
        coAuthor: this.#config.coAuthor ?? null,
        ...(this.#config.perToolMcpApproval
          ? { boardToolApproval: { ...this.#config.perToolMcpApproval, sessionOptionLabel: 'Allow for this session', onceOptionLabel: 'Allow once' } }
          : {}),
        ...(this.#config.pluginToolsUnavailable ? { pluginToolsUnavailable: this.#config.pluginToolsUnavailable } : {}),
        // What an ACP agent declares are commands; some of them are skills
        // and some are `/compact`. The page says both rather than filing
        // half the list under the wrong word.
        skillsLabel: 'Skills & commands',
        ...(this.isUnifiedGrok ? { brand: 'cursor' } : this.#config.brand ? { brand: this.#config.brand } : {}),
        ...(tagline ? { tagline } : {}),
        ...(this.#config.installCommand || this.#config.package
          ? {
              install: {
                ...(this.#config.installCommand ? { command: this.#config.installCommand } : {}),
                ...(this.#config.package ? { package: this.#config.package } : {}),
              },
            }
          : {}),
      },
    }
  }

  /**
   * What this runtime can claim right now — observations, never defaults.
   *
   * Before the handshake nothing has been observed, and an agent that cannot
   * start can do nothing, so nearly everything is false. The one exception
   * is `account`, which is answered by the agent's own CLI or by the
   * credential broker and is therefore true or false independent of whether
   * the agent's process ever came up. Everything else arrives with its
   * evidence: the handshake for the protocol-level claims, the agent's
   * declarations for the rest.
   */
  #capabilities(): RuntimeInfo['capabilities'] {
    const shaken = this.#initialized !== null
    const declared = this.#initialized?.agentCapabilities?.sessionCapabilities?.additionalDirectories
    const takesFolders = typeof declared === 'object' && declared !== null
    return {
      ...NO_CAPABILITIES,
      metered: (this.#initialized?._meta?.['harnessdesk'] as Record<string, unknown> | undefined)?.[ACP_USAGE_CAPABILITY] === true,
      perToolMcpApproval: Boolean(this.#config.perToolMcpApproval),
      sessionEnvironment: environmentSupported(this.#initialized?._meta),
      // ACP declares how to authenticate but never whether you already are
      // — so claiming an account from authMethods alone painted "not signed
      // in" over agents that were. The surface exists when the registry
      // names CLI commands that can answer truthfully, or names a secret,
      // which the credential broker can always answer about — or once the
      // agent's own answers have shown the state, a session that opened or
      // one it refused for want of a sign-in.
      account:
        this.#account !== null || this.#config.identityIsStatus === true || this.#secrets.length > 0 || this.#signIn.state !== 'unknown',
      ...(shaken
        ? {
            resume:
              (this.#initialized?.agentCapabilities?.loadSession ?? false) ||
              Boolean(this.#initialized?.agentCapabilities?.sessionCapabilities?.resume),
            fork: Boolean(this.#initialized?.agentCapabilities?.sessionCapabilities?.fork),
            // Extra folders ride on the open request, and only an agent that
            // declared the capability is sent them. An object is a yes; a bare
            // `true` or a `null` is not, so the host never attests roots the
            // agent was not told about.
            workspaceRoots: takesFolders,
            // An ACP agent is given its extra folders by the list an open carries and by nothing else, and it takes the list
            // as the whole of them: the folders it works across are the ones it was last told.
            workspaceRootsOnlyTold: takesFolders,
            steer: supportsSteering(this.#initialized?._meta),
            goals: supportsGoals(this.#initialized?._meta),
            // Protocol-level: `session/cancel`, plan entries and thought
            // chunks are ACP's own vocabulary, claimable once this agent has
            // shown it speaks ACP at all — and not a moment before, which is
            // how an agent that never launched came to claim all three.
            interrupt: true,
            plans: true,
            reasoning: true,
            listHistory: Boolean(this.#initialized?.agentCapabilities?.sessionCapabilities?.list),
            searchHistory: Boolean(this.#initialized?.agentCapabilities?.sessionCapabilities?.list),
            imageInput: this.#initialized?.agentCapabilities?.promptCapabilities?.image ?? false,
            // The agent's own commands are its skills — Claude Code declares
            // its 51, Cursor its own — and they arrive per session, so this
            // is true once one has been heard rather than promised in advance.
            skills: this.#commands.length > 0,
            // A bridge that knows where its agent writes can delete a stored
            // conversation, and says so in the handshake. Nothing else can.
            deleteHistory: this.#canDelete,
            ...(this.#readableHistory === undefined ? {} : { readableHistory: this.#readableHistory }),
            // Only an agent that says its replay is its whole record, in order.
            ...(this.#completeReplay ? { completeReplay: true } : {}),
            sourceTranscript: (this.#initialized?._meta?.['harnessdesk'] as Record<string, unknown> | undefined)?.[ACP_SESSION_SOURCE_CAPABILITY] === true,
            // Offered in configuration, and not yet refused by the agent —
            // the refusal is observed on the first real or probe session,
            // which `start` opens eagerly for exactly this reason.
            pluginTools: Boolean(this.#config.toolServer) && !this.#toolServerRefused,
            backgroundTasks: this.#tasks !== null,
            // Notes ride on the agent's own option declarations; an agent
            // that states none shows none.
            optionNotes: true,
            instructions: this.#briefs,
          }
        : {}),
    }
    // ACP has no archive method and no archived flag on a listed session, so
    // `archiveHistory` stays false always: the host keeps the mark instead —
    // see `SessionArchive` — which is why archiving still works for every
    // agent behind this adapter.
  }

  /** `undefined` when this agent has no reader configured at all; never a caught error's fault, which reads as unknown instead. */
  async #readProvider(cwd?: string): Promise<string | null | undefined> {
    if (!this.#config.resolveProvider) return undefined
    try {
      return await this.#config.resolveProvider(cwd)
    } catch {
      return null
    }
  }

  #refreshProvider(): Promise<void> {
    return this.#readProvider().then((provider) => { this.#provider = provider })
  }

  /** `AgentRuntime.providerAt`: an agent that reads a project's own settings can be pointed elsewhere there. */
  async providerAt(cwd: string): Promise<string | null | undefined> {
    await this.#providerRead
    return this.#provider === null || this.#provider === undefined ? this.#provider : this.#readProvider(cwd)
  }

  /** `AgentRuntime.setupAt`, as the host reads it. */
  async setupAt(cwd: string): Promise<string> {
    return await this.#config.resolveSetup?.(cwd) ?? ''
  }

  async #initializeConnection(connection: AcpConnection): Promise<AcpInitializeResult> {
    this.assertTransportCurrent()
    const result = await connection.request<AcpInitializeResult>('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        // Declined, deliberately and forever. See the class comment.
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        // Claude Agent ACP 0.77 exposes native subagents and background
        // work only when the client opts into their standard lifecycle
        // updates. HarnessDesk translates those updates at the adapter
        // boundary; keeping the capability here also lets other ACP agents
        // use the same standard surface.
        subagents: {},
        // Form elicitation is how an ACP agent asks the person a question:
        // OpenCode's question tool and Claude Code's AskUserQuestion both go
        // out as `elicitation/create` when the client says it can show a
        // form, and are otherwise answered by the agent itself or disabled.
        // URL mode, which sends the person to a page, is not offered.
        elicitation: { form: {} },
        _meta: {
          'subagent-transcript': true,
          jetbrains: { air: { version: 1, capabilities: ['asyncTasks'] } },
        },
      },
    })
    if (result?.protocolVersion !== PROTOCOL_VERSION) {
      await connection.stop()
      throw new AcpError(`HarnessDesk requires ACP protocol version ${PROTOCOL_VERSION}. Check that the configured command starts ${this.#name} in ACP mode.`)
    }
    return result
  }

  async start(): Promise<void> {
    await this.#idleStopping
    // A new process refreshes the observations cached for an idle runtime.
    this.#probeOptions = null
    this.#probeOptionsAt = null
    this.#folderOptions.clear()
    this.#folderDefaultModels.clear()
    this.#checkProbes.clear()
    this.#catalogKnown = false
    this.#catalogRefusedAt = null
    this.#catalogDefault = null
    // A new process is asked again: its first open says whether the account has models now.
    this.#noteNoModels(false)
    this.#commandsKnown = false
    this.#draftValues = {}
    // Read beside the start, never ahead of it; `providerAt` waits for it.
    this.#providerRead = this.#refreshProvider()
    // A start that never begins. Not the guard that holds the invariant —
    // that one is welded to the spawn in `#spawnBridge` — but the two lines
    // below each shell out to a subprocess of their own, the host's launch
    // decision and the CLI's `--version`, and a shutdown is no time to start
    // either. Refusing here also leaves a disposed runtime's health as it
    // was, rather than reporting a runtime that is gone as `starting`.
    if (this.#disposed) throw shutDown(this.#name)
    const signedOut = this.awaitsSignIn()
    this.#setHealth({ state: 'starting' })
    // A fresh process is a fresh question: what the last one showed about
    // its sign-in may be the very thing that changed between the two. The
    // question is whoever started it to ask, though: a probe beside their own
    // sign-in or message would put a second sign-in page in front of them.
    this.#startedSignedOut = signedOut
    this.#signIn = { state: 'unknown' }
    if (!(await this.#decideLaunch())) {
      throw new Error(`${this.#name} will not start: ${(this.#health as { message?: string }).message ?? 'blocked'}`)
    }
    await this.#pointAtExecutable()
    // Waits, when a previous generation is still being seen out: the bridge
    // and everything it spawned share this runtime's workspace, and two of
    // them in it at once is two agents editing the same files.
    if (!(await this.#spawnBridge())) {
      /* A stop overtook this start while it waited — a quit, or a restart the
         user asked for twice. Nothing was spawned, so the handshake below
         would fail with "the agent is not running", and the catch that
         follows would read that as an agent that is not installed and tell
         the person to reinstall a CLI sitting on their disk, working. The
         difference between "did not start" and "is not there" is the whole of
         what this branch exists to keep. */
      const message = `${this.#name} was stopped while it was starting.`
      this.#setHealth({ state: 'unavailable', reason: 'unknown', message })
      throw new Error(message)
    }
    try {
      this.#initialized = await this.#initializeConnection(this.#connection)
      // So may whether it takes the tool server. A refusal is the answer of
      // the build that gave it: an agent upgraded since and restarted without
      // the app kept getting none, and every board call its seats made
      // arrived with no caller token and was refused as unattributed. A build
      // that already said no is not asked again on every restart — except an
      // agent that reports no version at all, which this launch's `undefined`
      // can never be told apart from the refusing one's own `undefined` by
      // comparison alone. Read that as "might have changed" rather than "the
      // same build again": it is asked once more on this fresh launch, rather
      // than never again until the app itself restarts.
      if (this.#toolServerRefused && (this.#initialized.agentInfo?.version === undefined || this.#initialized.agentInfo?.version !== this.#refusedBy)) {
        this.#toolServerRefused = false
      }
      const declared = (this.#initialized._meta as { harnessdesk?: Record<string, unknown> } | undefined)
        ?.harnessdesk
      this.#readCeiling = declared?.['readCeiling'] === true
      this.#writeRootsGuard = declared?.['writeRoots'] === true
      // Taken only from a bridge the desk ships: what it says it holds is what the person is told is held.
      this.#canManage = this.trustsBridgeProvenance && declared?.[ACP_MANAGER_CAPABILITY] === true
      if (declared?.[ACP_TASKS_CAPABILITY] === true) this.#adoptTasks()
      this.#readableHistory = typeof declared?.['readableHistory'] === 'boolean' ? declared['readableHistory'] : undefined
      this.#completeReplay = declared?.['completeReplay'] === true
      this.#saysOwnTurns = declared?.[ACP_OWN_TURN_CAPABILITY] === true
      const deletion = declared?.[ACP_SESSION_DELETE_CAPABILITY]
      this.#canDelete = deletion === 'trash' || deletion === 'erase' ? deletion : false
      this.#briefs = declared?.[ACP_INSTRUCTIONS_CAPABILITY] === true
      this.#attachmentCapability = decodeAttachmentCapability(this.#initialized)
      this.#restored = null
      this.#idleInfo = null
      // Publish the barrier before ready: a health listener may open a real
      // conversation immediately, while the peer has not applied its key yet.
      const process = this.#controlProcessGeneration
      const settled = Promise.resolve().then(() => {
        if (this.#disposed || process !== this.#controlProcessGeneration) return
        return this.#authenticateWithStoredKey()
      })
      this.#startupKeyAuth = { process, settled }
      this.#setHealth({ state: 'ready' })
      // The handshake is what turned the capability claims on, and a window
      // may already be drawn from the all-false version.
      for (const listener of this.#infoListeners) listener()
      // `pluginTools` above is still a declaration; the agent's answer is the
      // observation. The probe is free until prompted, and opening it now is
      // what turns "offered" into "accepted" or "refused" within moments of
      // start instead of at the first conversation.
      // A key handed over at this start is only used once the agent is told
      // to — before the probe opens, so the probe is the first session the key
      // signs.
      void settled.then(() => {
        if (!this.#disposed && process === this.#controlProcessGeneration) return this.#observeToolReach()
      }, error => {
        this.#config.logger?.warn?.('the initial key authentication could not complete', { agent: this.#config.id, error: describeAcp(error) })
      })
    } catch (error) {
      const cleanExit = error instanceof AcpError && error.exitCode === 0
      const message = cleanExit
        ? `${this.#name} exited cleanly before completing the ACP handshake. Check its command and configuration.`
        : `${this.#name} did not answer the ACP handshake: ${describeAcp(error)}`
      this.#setHealth(
        cleanExit
          ? {
              state: 'unavailable',
              reason: 'crashed',
              message,
              remediation: "Verify the agent's profile or configuration, then select it again.",
            }
          // The command that was actually spawned — the host's launch choice
          // when it made one — names a missing runner, but only when it is
          // really not there: a runner that ran and failed (a package it could
          // not fetch, an agent that crashed) is not missing, and the generic
          // failure says so. The clean exit above has its own remediation.
          : this.#spawnedFailure(message, error),
      )
      throw error
    }
  }

  /**
   * The only place a bridge is born, and the last gate before it is.
   *
   * The check is welded to the spawn rather than left a few lines above it
   * because everything above *is* a few lines above it: `start()` awaits the
   * launch decision and then the CLI lookup, and a third await added there
   * later would silently widen a window a hand-placed guard had been sized
   * for — which is how this door opened in the first place. Here there is no
   * window to widen. The two statements are one function, and nothing can be
   * put between them without editing this and reading why not to.
   *
   * A caller that reaches this after dispose is not misbehaving; it started
   * before the quit did. It is told rather than quietly returning, because
   * the caller is `#restartIfIdle`, and a silent refusal there becomes
   * `restarted: true` — a re-read reported to whoever asked for one, and the
   * agent's whole catalogue thrown away for it.
   *
   * Two guards stand here and they answer different halves. This one is the
   * host's: nothing is in flight and nobody is coming back, so no generation
   * may be born at all. The `false` that `#connection.start()` can return is
   * the transport's: a stop overtook a start that was waiting for the last
   * family to be reaped. Neither can answer the other's question — with
   * nothing in flight the transport has no stop to notice, and a runtime that
   * is merely restarting has not been disposed.
   */
  async #spawnBridge(): Promise<boolean> {
    await this.#stoppingConnections
    if (this.#disposed) {
      /* And it says so in the health, because its sibling does. `start()` set
         `starting` on the way in, and the other refusal that can land here —
         the `false` of a start #68 abandoned, three lines below the call —
         leaves `unavailable` behind it. A throw that left `starting` standing
         would make two guards an arm's length apart disagree about what a
         runtime that did not start looks like. Nothing reads it on the quit
         path, which is why this is tidiness rather than a fix; two reviewers
         found the inconsistency independently, which is why it is worth the
         three lines. */
      const refusal = shutDown(this.#name)
      this.#setHealth({ state: 'unavailable', reason: 'unknown', message: refusal.message })
      throw refusal
    }
    return this.#connection.start()
  }

  /**
   * Observes whether the tool server actually reaches this agent, by opening
   * the draft probe the first session would open anyway. A refusal is
   * learned in `#openWithTools`, remembered, and announced; an acceptance is
   * the probe opening at all. Failure to open a probe says nothing about
   * tools and is only logged.
   */
  async #observeToolReach(): Promise<void> {
    if (!this.#config.toolServer || this.#toolServerRefused || this.#waitsForSignIn) return
    try {
      await this.#useProbe(undefined, async () => {})
    } catch (error) {
      this.#config.logger?.debug?.('the agent would not open a probe session', {
        agent: this.#config.id,
        error: describeAcp(error),
      })
    }
  }

  /**
   * Finds the agent CLI the registry says the bridge should drive, and puts
   * its path where the bridge looks. Done before every start, so a CLI
   * installed or upgraded since the last one is picked up on restart.
   */
  async #pointAtExecutable(): Promise<void> {
    const spec = this.#config.executable
    if (this.isUnifiedGrok || !spec) { this.#executable = null; return }
    this.#executable = this.#selectedLaunch?.executable ?? await this.#resolveExecutable(spec)
    if (this.#executable) {
      this.#config.logger?.info?.('driving the installed agent CLI', {
        agent: this.#config.id,
        path: this.#executable.path,
        version: this.#executable.version,
      })
    } else {
      this.#config.logger?.warn?.('agent CLI not found; the bridge will use its embedded copy', {
        agent: this.#config.id,
        command: spec.command,
      })
    }
  }

  /**
   * The row's account commands as this row runs them (#1761). They ran with
   * the desk's own environment and the bare name the agent table gives, so a
   * row whose environment moves the agent's home — `CLAUDE_CONFIG_DIR`,
   * `GROK_HOME` — asked, signed in and signed out the default account, and a
   * row whose start chose a particular install asked whichever copy came
   * first on PATH. Each now takes the environment the agent is started with,
   * under the command's own, and a command that names the agent's CLI runs
   * the copy this start chose. Before a start has chosen one, the name is
   * run as written, as it always was. Stored keys stay out: only the agent's
   * own process is handed them, at spawn.
   */
  #accountCommands(launch = this.#selectedLaunch): AcpAccountCommands {
    const account = launch?.unified?.account ?? (this.#config.accountDependsOnLaunch && !launch ? undefined : this.#config.account) ?? {}
    const env = this.#programEnvironment(launch)
    const place = <T extends AcpCommandSpec>(spec: T): T => ({
      ...spec,
      command: this.#chosenCopyOf(spec.command, launch),
      env: { ...env, ...spec.env },
    })
    return {
      ...(account.status ? { status: place(account.status) } : {}),
      ...(account.statusFallback ? { statusFallback: place(account.statusFallback) } : {}),
      ...(account.login ? { login: place(account.login) } : {}),
      ...(account.logout ? { logout: place(account.logout) } : {}),
    }
  }

  /** The path this start chose for `command` when it names the agent's own CLI, else `command`. */
  #chosenCopyOf(command: string, launch: Extract<AcpLaunchDecision, { command: string }> | null): string {
    const name = cliName(command)
    // Matched on the chosen copy's own name, never the row's: a row run by a
    // launcher (`npx …`) would otherwise have every `npx` command swapped
    // for the agent itself.
    if (launch && name === cliName(launch.command)) return launch.command
    const executable = this.#config.executable
    const driven = launch?.executable ?? this.#executable
    if (executable && driven && !launch?.unified && name === cliName(executable.command)) return driven.path
    return command
  }

  #resolveExecutable(spec: AcpExecutableSpec): Promise<ResolvedExecutable | null> {
    return this.#config.resolveExecutable ? this.#config.resolveExecutable(spec) : resolveExecutable(spec)
  }

  /**
   * Asks the host what to run, and applies the answer: a launch replaces
   * the row's command for the next start; a block becomes this runtime's
   * health, with the host's own words, and the start is not attempted —
   * spawning an agent whose Gateway is down or whose config its own
   * validator refuses would only produce a less readable failure a moment
   * later. Returns whether starting may go ahead.
   */
  async #decideLaunch(): Promise<boolean> {
    if (!this.#config.resolveLaunch) return true
    let decision: AcpLaunchDecision | null
    try {
      decision = await this.#config.resolveLaunch('start')
    } catch (error) {
      this.#config.logger?.warn?.('the launch decision failed; running the row as written', {
        agent: this.#config.id,
        error: String(error),
      })
      decision = this.#config.accountDependsOnLaunch
        ? { blocked: { reason: 'unknown', message: 'The installed agent CLI could not be identified.' } } : null
    }
    this.#forgetReplacedPeer(decision)
    this.#discoveredLaunch = undefined
    this.#transportChanged = false
    this.#launch = decision
    if (decision && 'blocked' in decision) {
      this.#setHealth({
        state: 'unavailable',
        reason: decision.blocked.reason,
        message: decision.blocked.message,
        ...(decision.blocked.remediation ? { remediation: decision.blocked.remediation } : {}),
      })
      return false
    }
    const launch = decision ?? this.#config
    this.#connection.withCommand(launch.command, launch.args ?? [], launch.cwd)
    if (decision) {
      this.#config.logger?.info?.('running the chosen install', {
        agent: this.#config.id,
        command: decision.command,
        version: decision.version,
      })
    }
    return true
  }

  /** The version of what is running, as the host read it — for a direct agent, the CLI's own. */
  get launchedVersion(): string | null {
    if (this.#discoveredLaunch !== undefined || this.#launch) {
      const chosen = this.#selectedLaunch
      return chosen?.executable?.version ?? chosen?.version ?? null
    }
    // Not launched in this process yet: the last process's version, so a read
    // taken before the agent starts is judged as the one after it will be.
    return this.#restored?.launchedVersion ?? null
  }

  async dispose(): Promise<void> {
    // Before the first `await`, so a `start()` already parked on one of its
    // own reads it the moment it wakes. Every caller sets it synchronously
    // just by calling — `Host.dispose()`'s whole `Promise.all` included,
    // because `map` runs each `dispose()` up to its first yield before any of
    // them gets to continue.
    this.#disposed = true
    for (const id of [...this.#titleRetries.keys()]) this.#dropTitleRetry(id)
    if (this.#noModelsExpiry) clearTimeout(this.#noModelsExpiry)
    this.#noModelsExpiry = null
    await Promise.all([this.#stopConnections(), ...[...this.#managers].map(manager => manager.close())])
    this.#forgetResumeOwners()
    this.#sessions.clear()
    this.#invalidateSearchListing()
    this.#resuming.clear()
    this.#openedIn.clear()
    this.#probe = null
    this.#probeId = null
    this.#optionProbeIds.clear()
    this.#opening = null
  }

  markOptions(options: readonly ConfigOption[]): readonly ConfigOption[] { return markAcpOptions(options) }

  /** Stop only the helper process; the host keeps the session and catalogue records. */
  async stopForIdle(released?: AgentSession): Promise<boolean> {
    if (this.#health.state !== 'ready' || this.#acpLogins.size > 0 || this.#opening !== null || this.#optionReads > 0 || this.#sessionOpens > 0 || this.#resuming.size > 0 || this.#closing.size > 0) return false
    const live = [...this.#sessions.values()].filter((session) => !this.#isProbe(session.id) && !this.#transientReads.has(session.id))
    if (live.length > 0 || live.some((session) => session.busy)) return false
    if (this.#probe) this.#probeOptionsAt = this.#probe.settings().cwd
    this.#probeOptions = this.#probe?.options() ?? this.#probeOptions
    this.#idleInfo = this.#transportChanged ? null : this.info
    // Publish both the state and the entire cleanup barrier before yielding.
    // Host callers then join start(), which waits for this stop to finish.
    const owners = [...this.#resumeOwners.entries()]
    const stopping = Promise.resolve().then(async () => {
      await Promise.all([...this.#sessions.values()].map(session => this.#putAway(session)))
      await this.#stopConnections()
      this.#forgetResumeOwners(undefined, owners, released ?? 'idle')
      for (const session of this.#sessions.values()) session.released()
      this.#sessions.clear()
      this.#transientReads.clear()
      this.#resuming.clear()
      this.#probe = null
      this.#probeId = null
      this.#optionProbeIds.clear()
    })
    this.#idleStopping = stopping
    this.#setHealth({ state: 'idle' })
    try { await stopping } finally {
      if (this.#idleStopping === stopping) this.#idleStopping = null
    }
    return true
  }

  /**
   * `AgentRuntime.refreshCatalog`, the ACP way. The protocol declares models
   * and modes in `session/new` and has no "list them again"; the only clean
   * re-ask is a fresh process. So: when nothing but the probe is open, the
   * agent is stopped and started, which also re-resolves the CLI it drives;
   * with a session open, nothing happens and the next `session/new` declares
   * whatever the agent knows then.
   */
  async refreshCatalog(request?: { readonly background?: boolean; readonly anyway?: boolean }): Promise<CatalogRefresh> {
    if (!request?.background) this.forgetNewSessionDefaults()
    if (this.#health.state === 'ready' && this.#config.accountDependsOnLaunch) {
      await this.#recheckLaunch()
      if (this.#transportChanged) return { refreshed: false, reason: TRANSPORT_RESTART }
    }
    const done = await this.#restartIfIdle('refresh', !request?.background && request?.anyway === true)
    if (!done.restarted) return { refreshed: false, ...(done.reason ? { reason: done.reason } : {}), ...(done.anyway ? { anyway: true } : {}) }
    this.emit({ type: 'catalog/changed', runtime: runtimeId(this.#config.id) })
    return { refreshed: true }
  }

  /**
   * Re-asks the host what to run. A different command or version than the
   * one running is a change, moved onto when idle; a block for an agent
   * that is currently running is not — the process is up and answering,
   * and the next start will report the block if it still holds.
   */
  async #checkLaunch(): Promise<InstallationCheck | null> {
    if (!this.#config.resolveLaunch) return null
    let decision: AcpLaunchDecision | null | undefined
    try {
      decision = await this.#recheckLaunch()
      if (decision === undefined) return null
    } catch {
      return null
    }
    const before = this.#launch
    const runnable = decision && !('blocked' in decision) ? decision : null
    const was = before && !('blocked' in before) ? before : null
    const same = isDeepStrictEqual(runnable, was)
    if (same || (decision && 'blocked' in decision)) return null
    const report = { changed: true as const, from: was?.version ?? null, to: runnable?.version ?? null }
    if (this.#transportChanged) return { ...report, restarted: false }
    const { restarted } = await this.#restartIfIdle('a different install of the agent should answer')
    if (restarted) this.emit({ type: 'catalog/changed', runtime: runtimeId(this.#config.id) })
    return { ...report, restarted }
  }

  /**
   * `AgentRuntime.checkInstallation`: is the CLI behind the bridge still the
   * one that was found at start? A different path or version is reported,
   * and moved onto when idle. Without `executable` there is nothing to
   * compare, and `refreshCatalog` covers the rest.
   */
  async checkInstallation(): Promise<InstallationCheck> {
    if (this.#health.state !== 'ready') return { changed: false }
    const launchCheck = await this.#checkLaunch()
    if (launchCheck) return launchCheck
    const spec = this.#config.executable
    if (!spec || this.#selectedLaunch?.unified || this.#selectedLaunch?.executable) return { changed: false }
    const found = await this.#resolveExecutable(spec)
    const before = this.#executable
    const same =
      (found === null && before === null) ||
      (found !== null && before !== null && found.path === before.path && found.version === before.version)
    if (same) return { changed: false }
    const report = { changed: true as const, from: before?.version ?? null, to: found?.version ?? null }
    const { restarted } = await this.#restartIfIdle('the agent CLI changed on disk')
    if (restarted) this.emit({ type: 'catalog/changed', runtime: runtimeId(this.#config.id) })
    return { ...report, restarted }
  }

  /**
   * Stops and starts the agent when that loses nothing, and says why when it
   * will not.
   *
   * Idle means nothing at work (`#whatRuns`), not no session open — a window
   * nearly always has a conversation open, and a rule that waited for none
   * would never fire. Open sessions are dropped on the restart and resumed by the
   * host through `session/load` on their next use, so this is only allowed
   * for an agent that keeps its sessions; one that does not would lose the
   * conversation, and waits until nothing but the probe is open.
   */
  async #restartIfIdle(why: string, anyway = false): Promise<{ restarted: boolean; reason?: string; anyway?: true }> {
    // Every refusal carries the sentence that explains it. The boolean alone
    // was enough while the only caller was a background timer; the moment a
    // person presses a button that ends here, "no" without "because" is a
    // control that appears to do nothing.
    //
    // A crashed agent is the one "not running" this can fix. Its own health
    // says "select the runtime again to restart it", a selection runs exactly
    // this, and until now the answer was "It is not running" — the sentence
    // that made the advice unfollowable. The process is gone, so there is no
    // turn to wait for and nothing open worth keeping: every session it held
    // was told its agent died when it exited. Any other not-ready state — a
    // start in progress, a launch the host blocked, a stop that overtook a
    // start — is left to the path that put it there.
    // Explicit refresh is also recovery from a peer that never answered a
    // probe. Stop will reject those requests; automatic restarts still wait.
    // The real-session guards below must pass before any helper is stopped.
    if (this.#acpLogins.size > 0) return { restarted: false, reason: 'A sign-in is in progress.' }
    if (this.#sessionOpens > 0 || this.#closing.size > 0) return { restarted: false, reason: 'A conversation is opening or closing.' }
    if (this.#optionReads > 0 && why !== 'refresh') return { restarted: false, reason: 'Session options are being read.' }
    const crashed = this.#health.state === 'unavailable' && this.#health.reason === 'crashed'
    if (this.#health.state !== 'ready' && !crashed) {
      return { restarted: false, reason: 'It is not running.' }
    }
    const live = crashed
      ? []
      : [...this.#sessions.values()].filter((session) => !this.#isProbe(session.id))
    const holds = this.#whatRuns(live, anyway)
    if (holds) {
      const reason = holds.until ? `${holds.what}; it will re-read once ${holds.until}.` : `${holds.what}.`
      this.#config.logger?.debug?.('agent restart deferred; its work goes on', { agent: this.#config.id, why, holds: reason })
      return { restarted: false, reason, ...(holds.outlasts && this.info.capabilities.resume ? { anyway: true } : {}) }
    }
    if (live.length > 0 && !this.info.capabilities.resume) {
      this.#config.logger?.debug?.('agent restart deferred; it keeps no sessions and some are open', {
        agent: this.#config.id,
        why,
        open: live.length,
      })
      return {
        restarted: false,
        reason:
          'It keeps no conversations of its own, so restarting it would lose the ones that are open.',
      }
    }
    this.#config.logger?.info?.('restarting agent', { agent: this.#config.id, why })
    const owners = [...this.#resumeOwners.entries()]
    await this.#stopConnections()
    this.#forgetResumeOwners(undefined, owners)
    this.#sessions.clear()
    this.#probe = null
    this.#probeId = null
    this.#optionProbeIds.clear()
    this.#opening = null
    // The catalogue was the old process's answer; the new one re-declares it
    // on its first session, default and all — commands included, since an
    // upgraded CLI is exactly how a new skill appears.
    this.#catalogDefault = null
    this.#commands = []
    this.#commandsKnown = false
    await this.start()
    return { restarted: true }
  }

  /**
   * What a restart would cut off, as words a person reads, or null when it
   * would lose nothing: a turn in flight, a background task or a sub-agent
   * that outlasted its turn (`outlasts`, which a person may give up: `anyway`),
   * or a question that waits for its answer. Every restart the desk makes of
   * its own accord asks this one test.
   */
  #whatRuns(live: readonly AcpSession[], anyway = false): Held | null {
    const busy = live.filter((session) => session.busy).length
    if (busy > 0) {
      return busy === 1
        ? { what: 'A turn is in flight', until: 'that finishes' }
        : { what: `${busy} turns are in flight`, until: 'they finish' }
    }
    const [first, ...more] = anyway ? [] : live.flatMap((session) => session.outlasting())
    if (first !== undefined) {
      const others = more.length === 0 ? '' : more.length === 1 ? ' and one more' : ` and ${more.length} more`
      return { what: `${this.#name} still runs “${first.length > 60 ? `${first.slice(0, 59)}…` : first}”${others}`, until: more.length === 0 ? 'that finishes' : 'they finish', outlasts: true }
    }
    if (live.some((session) => session.waitsForAnswer)) return { what: `${this.#name} waits for your answer`, until: 'it has one' }
    return live.some((session) => session.reopening) ? { what: 'A conversation is opening or closing' } : null
  }

  /** What a changed secret waits for: the same work, and whatever is only on its way. */
  #secretHeld(): Held | null {
    return this.#whatRuns([...this.#sessions.values()].filter((session) => !this.#isProbe(session.id))) ??
      (this.#optionReads > 0 || this.#sessionOpens > 0 || this.#closing.size > 0 ? { what: 'A conversation is opening or closing' } : null)
  }

  secretWaitsFor(then: string): string | null {
    const held = this.#secretHeld()
    if (!held) return null
    const until = held.until?.replace('that finishes', 'that ends or is stopped').replace('they finish', 'they end or are stopped')
    return `${held.what}; ${then} once ${until ?? 'that is done'}.`
  }

  #secretLook: ReturnType<typeof setInterval> | null = null

  /**
   * A changed secret is taken up by itself when the last work ends: with a
   * dead old key every turn fails, and the half-hourly question is far off. It
   * wants two quiet looks in a row, because an agent goes back to work to
   * answer the report of what has just ended.
   */
  #takeSecretWhenQuiet(): void {
    if (this.#secretLook || this.#disposed) return
    let quiet = false
    this.#secretLook = setInterval(() => {
      const before = quiet
      quiet = this.#secretHeld() === null
      if (!before || !quiet) return
      this.#forgetSecretLook()
      void this.reloadSecrets().then((applied) => {
        if (applied === 'restarted') this.emit({ type: 'account/changed', runtime: runtimeId(this.#config.id) })
      }).catch((error) => this.#config.logger?.warn?.('the agent could not be restarted for a changed secret', { agent: this.#config.id, error: describeAcp(error) }))
    }, SECRET_LOOK_MS)
    this.#secretLook.unref?.()
  }

  #forgetSecretLook(): void {
    if (this.#secretLook) clearInterval(this.#secretLook)
    this.#secretLook = null
  }

  /** The background tasks the agent last said still run in this conversation, by name. */
  runningTasks(id: SessionId): readonly string[] {
    return this.#tasks?.running(id) ?? []
  }

  /**
   * A declared secret changed. The agent read its environment when it
   * started, so the only way the new value reaches it is a new process.
   *
   * Unlike a catalogue refresh this restarts even when sessions are open and
   * the agent cannot resume them: an agent missing its key fails every turn,
   * so a conversation kept alive against it is worth nothing. A turn actually
   * in flight, or work that outlasted one, is still never killed: the change
   * waits for it (`#takeSecretWhenQuiet`), and the host says for what.
   */
  async reloadSecrets(): Promise<SecretReload> {
    if (this.#secrets.length === 0) return 'unsupported'
    // Whatever happens below, the next handshake is the one that hands the
    // changed key over, so that is when the agent is told to use it.
    if (this.#secrets.some((secret) => secret.acpMethod)) this.#keyAuthPending = true
    // Nor does what it said without the key stand, whenever that is.
    this.#forgetRefusal()
    if (this.#health.state !== 'ready' || this.#transportChanged) return 'deferred'
    const holds = this.#secretHeld()
    if (holds) {
      this.#config.logger?.info?.('secret changed but its work goes on; it applies once that is over', {
        agent: this.#config.id,
        holds: holds.what,
      })
      this.#takeSecretWhenQuiet()
      return 'busy'
    }
    this.#config.logger?.info?.('restarting agent', { agent: this.#config.id, why: 'a secret changed' })
    const owners = [...this.#resumeOwners.entries()]
    await this.#stopConnections()
    this.#forgetResumeOwners(undefined, owners)
    this.#sessions.clear()
    this.#probe = null
    this.#probeId = null
    this.#optionProbeIds.clear()
    this.#opening = null
    this.#catalogDefault = null
    this.#commands = []
    this.#commandsKnown = false
    await this.start()
    return 'restarted'
  }

  resourceProcessIds(): readonly number[] {
    return [this.#connection, ...this.#workers].flatMap(connection =>
      connection.processId === null ? [] : [connection.processId])
  }

  health(): RuntimeHealth {
    return this.#discoveredFailure ?? this.#health
  }

  /**
   * What stands between this runtime and its program, or null when nothing
   * does, and the launch that was decided on the way.
   *
   * 'recheck' runs the host's install scan: a --version probe per copy found,
   * and possibly a registry version lookup. It skips start-only preflight
   * checks and changes nothing about what the connection will spawn. A caller
   * bounds it (`boundedProgramLookup`), a required CLI's resolver included.
   */
  async #lookForProgram(): Promise<{ readonly failure: RuntimeHealth | null; readonly launch: AcpLaunchDecision | null | undefined }> {
    const launch = await this.#config.resolveLaunch?.('recheck')
    if (launch && 'blocked' in launch) return { failure: { state: 'unavailable', ...launch.blocked }, launch }
    const command = launch?.command ?? this.#config.command
    const env = { ...process.env, ...this.#programEnvironment(launch) }
    // ACP has no general version command. The shared PATH walk checks
    // file type and executability without launching an ACP session.
    if (!whichOnPath(command, { env })) {
      return {
        failure: this.#missingProgramFailure(command, `${this.#name}'s program could not be found or executed: ${command}.`),
        launch,
      }
    }
    const spec = this.#config.executable
    if (this.#config.cliRequired && spec && !launch?.unified && !launch?.executable && !(await this.#resolveExecutable(spec))) {
      // The resolver answers null for a copy below the version floor as
      // well as for an absent one, so the message may not claim which:
      // "missing" alone reads an installed-but-too-old CLI as absent.
      return { failure: this.#programFailure(`${this.#name}'s required CLI is missing or not a usable version: ${spec.command}.`), launch }
    }
    return { failure: null, launch }
  }

  async canRunProgram(): Promise<boolean> {
    if (this.#disposed) return false
    return boundedProgramLookup(this.#lookForProgram()).then(({ failure }) => failure === null, () => false)
  }

  async discoverProgram(): Promise<void> {
    const before = this.#health
    const ready = before.state === 'ready' && this.#config.accountDependsOnLaunch
    if (this.#disposed || (!ready && before.state !== 'idle')) return
    let failure: RuntimeHealth | null = null
    let settled = false
    let discoveredLaunch: AcpLaunchDecision | null | undefined
    try {
      if (ready) { await this.#recheckLaunch(); return }
      const looked = await boundedProgramLookup(this.#lookForProgram())
      failure = looked.failure
      discoveredLaunch = looked.launch
      settled = true
    } catch (error) {
      // An inconclusive scan says nothing about whether the program exists.
      this.#config.logger?.warn?.('runtime program discovery did not complete', {
        agent: this.#config.id, error: describeAcp(error),
      })
    }
    // An unfinished scan keeps whatever an earlier discovery found, and a
    // start or quit while the lookup was running owns the newer answer.
    if (!settled || this.#disposed || this.#health !== before) return
    if (this.#config.accountDependsOnLaunch) {
      this.#forgetReplacedPeer(discoveredLaunch)
      this.#discoveredLaunch = discoveredLaunch
      this.#transportChanged = false
      for (const listener of this.#infoListeners) listener()
    }
    this.#discoveredFailure = failure
    for (const listener of this.#healthListeners) listener(this.health())
  }

  onHealthChange(listener: (health: RuntimeHealth) => void): Unsubscribe {
    this.#healthListeners.add(listener)
    return () => this.#healthListeners.delete(listener)
  }

  onInfoChange(listener: () => void): Unsubscribe {
    this.#infoListeners.add(listener)
    return () => this.#infoListeners.delete(listener)
  }

  subscribe(listener: (event: AgentEvent) => void): Unsubscribe {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /**
   * The catalogue view of the agent's models. ACP declares models per
   * session, never as a list of its own, so the answer is whatever the
   * agent last declared — learned from the draft probe, which costs nothing
   * until it is prompted. Opening it here is what fills the settings
   * catalogue for an agent nobody has talked to yet.
   *
   * The picker's answer: a catalogue the agent never managed to declare is
   * drawn as nothing, not as an error. `knownModels` is how a caller that must
   * tell the two apart asks.
   */
  async listModels(): Promise<readonly ModelInfo[]> {
    return (await this.knownModels()) ?? []
  }

  /**
   * The models, or null while the agent has never declared them — every
   * conversation it was asked to open failed, the draft probe included. One
   * that opened a conversation and named no model has answered: it offers
   * none, and that is an empty list.
   */
  async knownModels(): Promise<readonly ModelInfo[] | null> {
    if (this.#health.state !== 'ready' && this.#restored?.models) return this.#restored.models
    // One just waited for in vain is not waited for again: a seat check asks every agent, twice a form. One that
    // refuses at once costs nothing to ask, and is asked every time.
    if (!this.#catalogKnown && this.#health.state === 'ready' && !this.#waitsForSignIn) {
      if (this.#catalogRefusedAt === null) await this.#probeCatalog()
      else if (Date.now() - this.#catalogRefusedAt >= NO_MODELS_FRESH_MS) {
        // Asked again behind the answer: `catalog/changed` says when it has one.
        this.#catalogRefusedAt = Date.now()
        void this.#probeCatalog()
      }
    }
    this.#catalogRead = true
    return this.#catalogKnown ? this.#catalog : null
  }

  async #probeCatalog(): Promise<void> {
    const asked = Date.now()
    try {
      await this.#useProbe(undefined, async () => {})
    } catch (error) {
      if (Date.now() - asked >= SLOW_REFUSAL_MS) this.#catalogRefusedAt = Date.now()
      this.#config.logger?.debug?.('the agent would not open a probe session', {
        agent: this.#config.id,
        error: describeAcp(error),
      })
    }
  }

  /**
   * The agent's commands as skills: what it offers, with what it says each
   * one is for. ACP declares them per session, so the draft probe is opened
   * for the same reason the catalogue opens it, and nothing here can be
   * turned off — an agent's commands are configured in the agent.
   */
  async listSkills(cwd?: string): Promise<readonly SkillInfo[]> {
    if (this.#health.state !== 'ready' && this.#restored?.commands) return this.#restored.commands
    // An answer of "none" belongs only to an agent that was actually asked.
    // An agent that cannot start, or will not open the probe, must *throw*:
    // callers that treat this as the agent's own report (the library's
    // reach column does, and `reported` outranks the disk there) would
    // otherwise read a dead process as "loaded nothing", and every skill on
    // disk would show as unreachable for it.
    // A read never wakes an idle agent: with nothing known yet, the idle
    // case throws below ("has not said what it loaded"), which callers read
    // as unknown, never as "none".
    if (!this.#commandsKnown && this.#health.state !== 'ready') {
      throw new Error(
        this.#health.state === 'starting'
          ? 'The agent is still starting and has not said what it loaded.'
          : this.#health.state === 'idle'
            ? 'The agent is idle and has not said what it loaded.'
            : this.#health.message,
      )
    }
    if (!this.#commandsKnown && this.#health.state === 'ready') {
      try {
        await this.#useProbe(cwd, async () => { await this.#firstCommands() })
        // They are declared just *after* the session exists, as an update.
        // A moment is given for the first one; anything later arrives as
        // `catalog/changed`, and the window re-reads then.
      } catch (error) {
        this.#config.logger?.debug?.('the agent would not open a probe session', {
          agent: this.#config.id,
          error: describeAcp(error),
        })
        // Nothing was ever reported and the one chance to ask just failed:
        // "no skills" would be this adapter's claim, not the agent's.
        throw error instanceof Error ? error : new Error(describeAcp(error))
      }
    }
    return this.#commands
      .map(
        (command): SkillInfo => ({
          name: command.name,
          description: command.description?.trim() ?? '',
          enabled: true,
          toggleable: false,
        }),
      )
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Remembers what the agent declared it can be asked to run. */
  learnCommands(commands: readonly AcpAvailableCommand[]): void {
    this.#commandsKnown = true
    const same =
      commands.length === this.#commands.length &&
      commands.every((command, index) => command.name === this.#commands[index]?.name)
    this.#commands = commands
    for (const wake of this.#commandsWaiting.splice(0)) wake()
    if (!same) this.emit({ type: 'catalog/changed', runtime: runtimeId(this.#config.id) })
  }

  /**
   * Adopts what a session declared as the runtime's catalogue: the models,
   * and for each the reasoning levels it supports.
   *
   * Levels come from the model itself when the bridge says so — HarnessDesk's
   * own bridges put per-model levels in `_meta`, because Claude Code's Haiku
   * has none while its Opus has five — and otherwise from the session's own
   * `thought_level` option, which is the best a conforming agent offers.
   * Only an untouched home probe can declare the runtime's default. A project
   * session, a requested model or a resumed draft says what that session runs,
   * not what the runtime's own configuration would choose for a new one.
   */
  #learnCatalog(result: AcpNewSessionResult, observesDefault = false): void {
    // A conversation opened, so the agent has said what it offers — nothing included.
    this.#catalogKnown = true
    this.#catalogRefusedAt = null
    this.#noteNoModels(false)
    const configOptions = flatConfigOptions(result.configOptions)
    const modelOption = configOptions.find((option) => option.id === 'model' && option.type === 'select')
    const choices = modelOption?.options?.map((option) => ({
      modelId: option.value,
      name: option.name,
      ...(option.description ? { description: option.description } : {}),
      ...(option._meta ? { _meta: option._meta as AcpModel['_meta'] } : {}),
    }))
    // Some agents list effort variants as legacy models, but accept only a
    // family and a separate effort in the session's actual selector.
    const legacy = result.models?.availableModels ?? []
    const families = choices?.some(choice =>
      legacy.some(model => model.modelId.startsWith(choice.modelId + '-')) &&
      !legacy.some(model => model.modelId === choice.modelId))
    const models = (this.isUnifiedGrok || families) && choices ? choices : result.models?.availableModels ?? choices ?? []
    if (models.length === 0) return
    const shared = levelsOfOptions(configOptions)
    // The declared config control is authoritative, as it is in options()
    // and setOption(). A peer may still carry a different v1 currentModelId.
    // An empty control says unknown; the legacy value cannot fill that gap.
    const currentModelId = modelOption ? modelIn(configOptions) : result.models?.currentModelId ?? null
    if (observesDefault && this.#catalogDefault === null) this.#catalogDefault = currentModelId
    const isDefault = (modelId: string): boolean => modelId === this.#catalogDefault
    const catalog = models.map((model): ModelInfo => {
      const own = levelsOfModel(model) ?? levelsOfModelOption(modelOption ?? ({} as AcpConfigOption), model.modelId)
      const declared = modelOption?.options?.find(option => option.value === model.modelId)
      return {
        id: model.modelId,
        displayName: model.name,
        ...(declared ? aliasOf(declared, modelOption?.options ?? []) : {}),
        ...(model.description ? { description: model.description } : {}),
        reasoningLevels: own ?? shared,
        // `own` is null exactly when this model's levels came from the
        // session-wide fallback, not the model's own declaration — the one
        // case a caller must not refuse a candidate's effort against (#1013).
        ...(own === null ? { reasoningLevelsShared: true } : {}),
        supportsImages: this.info.capabilities.imageInput,
        ...(model._meta?.harnessdesk?.thinking
          ? { thinking: model._meta.harnessdesk.thinking }
          : {}),
        ...(isDefault(model.modelId) ? { isDefault: true } : {}),
      }
    })
    if (JSON.stringify(catalog) === JSON.stringify(this.#catalog)) return
    this.#catalog = catalog
    // Learning it before anyone asked is not news: `listModels` opens the
    // probe before it answers, so its first answer is already complete. A
    // declaration that differs from one already handed out is news — an
    // agent that could not list its models at first ask fills the window
    // when the next session succeeds, rather than leaving it empty.
    if (this.#catalogRead) this.emit({ type: 'catalog/changed', runtime: runtimeId(this.#config.id) })
  }

  /** One sign-in method per declared secret; the id names the variable. */
  #keyMethods(): AuthMethod[] {
    return this.#secrets.map((secret) => ({
      id: `apiKey:${secret.env}`,
      label: secret.label,
      flow: 'apiKey' as const,
      keyLabel: secret.label,
      ...(secret.helpUrl ? { helpUrl: secret.helpUrl } : {}),
      ...(secret.description ? { description: secret.description } : {}),
    }))
  }

  readonly getAccountForPolling?: () => Promise<AccountStatus>

  getAccount(): Promise<AccountStatus> { return this.#accountStatus(false) }

  async #accountStatus(background: boolean): Promise<AccountStatus> {
    if (this.#transportChanged) return { accounts: [], signInMethods: [], unchecked: true }
    const request = ++this.#accountRead
    const world = this.#authGeneration
    // A stored key is an account: it is what "signed in" means for an agent
    // that authenticates with one, and the label never carries the value.
    const keyAccounts: Account[] = this.#secrets.flatMap((secret) => {
      const where = whereSecretLives(secret, this.#config.resolveSecret, this.#programEnvironment(this.#selectedLaunch), this.launchedVersion)
      return where
        ? [{
            kind: where.kind,
            label: secret.label,
            planType: where.detail,
            ...(where.storedCopy ? { storedCopy: true } : {}),
            ...(where.outranksHandedKey ? { outranksHandedKey: true } : {}),
          }]
        : []
    })
    // Reconcile an external sign-in before choosing the account to publish.
    const canLift = this.#config.identityIsStatus && keyAccounts.length === 0 && this.#signingOut === 0 &&
      this.#signIn.state === 'required' && this.#signIn.signedOut
    if (canLift) await this.#liftSignOut(background)
    if (this.#transportChanged) return { accounts: [], signInMethods: [], unchecked: true }
    let seen = this.#signIn
    const refusal = this.#refusalGeneration
    const status = await this.#readAccount(keyAccounts, background, () => {
      // This probe confirmed the sign-in itself. Keep its answer unless
      // another observation supersedes it, including during notification.
      seen = { state: 'observed' }
      this.#noteSignIn(seen, undefined, 'account-read')
    })
    if (this.#transportChanged || !status || !this.#currentAuthWorld(world) || this.#signIn !== seen || this.#refusalGeneration !== refusal) return this.#accountStatus(background)
    if (request < this.#publishedAccountRead && this.#lastAccount) return this.#lastAccount
    this.#publishedAccountRead = request
    return this.#lastAccount = status
  }

  async #readAccount(keyAccounts: Account[], background: boolean, confirmSignIn: () => void): Promise<AccountStatus | null> {
    const methods = (cli: readonly AuthMethod[], observed: readonly AuthMethod[]): readonly AuthMethod[] =>
      this.isUnifiedGrok ? [...this.#declaredMethods(), ...cli, ...this.#keyMethods()] : [...cli, ...this.#keyMethods(), ...observed]
    const saved = this.#lastAccount ?? this.#restored?.account
    // Key presence and precedence are local reads, even while the agent is
    // idle. Refresh them before returning observations from an older cache;
    // only the agent-owned identities still need their saved answer.
    // A provider record is current even before the first session. A saved
    // refusal still outranks it until the runtime observes another sign-in.
    const recordAnswers = this.#config.identityIsStatus && (this.#signIn.state !== 'unknown' || !saved?.refusal)
    if (this.#health.state !== 'ready' && saved && !recordAnswers && !(this.#signIn.state === 'required' && this.#signIn.signedOut)) {
      const { unchecked: _was, lastKnown: _then, ...rest } = saved
      const accounts = [...saved.accounts.filter(account => account.kind !== 'apiKey' && account.kind !== 'externalKey'), ...keyAccounts]
      const observed = await this.#observedAccount(keyAccounts.length > 0, background)
      return {
        ...rest,
        accounts,
        signInMethods: methods(cliSignInMethods(this.#accountConfig?.login), observed.signInMethods),
        // The saved answer stands where it was one: a status command's, or a
        // refusal. An empty one without either is what an agent nobody had
        // asked yet left behind — written before the flag existed, too.
        ...(accounts.length === 0 && observed.unchecked && !saved.refusal && (saved.unchecked || !this.#accountConfig?.status)
          ? { unchecked: true }
          : {}),
      }
    }
    if (this.#account && (this.#health.state === 'ready' || (this.#health.state === 'idle' && this.#selectedLaunch?.unified))) {
      const authGeneration = this.#authGeneration
      const beforeStatus = this.#signIn
      const refusalGeneration = this.#refusalGeneration
      // Publish a newer session refusal before asking the CLI again. Its
      // credential file may still describe the sign-in the session rejected.
      const pendingSignOut = beforeStatus.state === 'required' && beforeStatus.signedOut && this.#signingOut > 0
      const freshRefusal = this.#accountConfig?.status && beforeStatus.state === 'required' && (pendingSignOut || this.#statusObservation !== refusalGeneration)
      const status = freshRefusal
        ? { accounts: [], signInMethods: cliSignInMethods(this.#accountConfig?.login) }
        : await this.#account.status()
      if (!this.#currentAuthWorld(authGeneration)) return null
      if (!pendingSignOut) this.#statusObservation = refusalGeneration
      // A command that could not say leaves the refusal standing.
      if (!freshRefusal && !status.unasked && this.#accountConfig?.status && (!this.isUnifiedGrok || status.accounts.length > 0) && this.#refusalGeneration === refusalGeneration && this.#signIn === beforeStatus && beforeStatus.state === 'required') {
        confirmSignIn()
      }
      // An interactive-only CLI has no safe status probe. In that case the
      // ACP session observation is the sign-in proof, while the CLI commands
      // remain the source of the driveable sign-in/sign-out methods.
      const observed = this.#accountConfig?.status && this.#signIn.state !== 'required'
        ? { accounts: [], signInMethods: [] }
        : await this.#observedAccount(keyAccounts.length > 0, background)
      const accounts = observed.refusal ? [] : [...status.accounts, ...keyAccounts, ...observed.accounts]
      return {
        accounts,
        signInMethods: methods(status.signInMethods, observed.signInMethods),
        ...(observed.refusal ? { refusal: observed.refusal } : {}),
        ...(accounts.length === 0 && (observed.unchecked || status.unchecked) ? { unchecked: true } : {}),
        ...(accounts.length === 0 && (freshRefusal || status.unasked) ? { unasked: true } : {}),
        ...(accounts.length > 0 && observed.lastKnown ? { lastKnown: true } : {}),
      }
    }
    const observed = await this.#observedAccount(keyAccounts.length > 0, background)
    const accounts = [...keyAccounts, ...observed.accounts]
    return {
      accounts,
      signInMethods: methods(cliSignInMethods(this.#accountConfig?.login), observed.signInMethods),
      ...(observed.refusal ? { refusal: observed.refusal } : {}),
      ...(accounts.length === 0 && observed.unchecked ? { unchecked: true } : {}),
      ...(accounts.length > 0 && observed.lastKnown ? { lastKnown: true } : {}),
    }
  }

  /**
   * Tells the agent to use a key it was just handed, once per change: an
   * agent that reads its key from the environment only once it is told to
   * (`AcpSecretSpec.acpMethod`) otherwise keeps signing in the way it last
   * did, and a key stored from the Sign in card would change nothing. A
   * refusal is the agent's to give and is logged; the next session says
   * whether it signed in.
   *
   * Told to, the agent keeps signing in with that key until it is told
   * otherwise, so a key taken away leaves it pointed at nothing: the desk
   * says it needs signing in again rather than calling it unchecked. It does
   * not sign it back in the old way itself — that way may be a browser.
   */
  async #authenticateWithStoredKey(): Promise<void> {
    if (!this.#keyAuthPending) return
    const declared = new Set((this.#initialized?.authMethods ?? []).map((method) => method.id))
    const told = this.#secrets.filter((one) => one.acpMethod !== undefined && declared.has(one.acpMethod))
    const secret = told.find((one) => this.#handedKeys.has(one.env))
    if (!secret?.acpMethod) {
      // A key stored after this process was spawned waits for the next one.
      if (told.some((one) => typeof this.#config.resolveSecret?.(one.env) === 'string')) return
      this.#keyAuthPending = false
      if (this.#keyTold && told.length > 0) this.#observeAuth(this.#authGeneration, { state: 'required', message: KEY_REMOVED }, 'refusal')
      this.#observeAuthMode(this.#authGeneration, { mode: 'other', ordinal: ++this.#modeOperationClock })
      return
    }
    this.#keyAuthPending = false
    const world = this.#authGeneration
    const receipt: AuthModeReceipt = { mode: 'key', ordinal: ++this.#modeOperationClock, process: this.#controlProcessGeneration }
    try {
      await this.#connection.request(ACP_AUTHENTICATE, { methodId: secret.acpMethod })
      if (receipt.process !== this.#controlProcessGeneration || !this.#authWorldReachable(world)) return
      if (!this.#observeAuthMode(world, receipt)) return
      this.emit({ type: 'account/changed', runtime: runtimeId(this.#config.id) })
    } catch (error) {
      // Refused, so it signs in however it did before — nothing to undo later.
      this.#config.logger?.warn?.('the agent would not switch to the stored key', {
        agent: this.#config.id,
        error: describeAcp(error),
      })
    }
  }

  /**
   * The ways in the agent declared, as the desk can offer them: a method a
   * stored key stands for is left to the key field, and a method that needs
   * what no button here can give is a step to take, in the desk's sentence.
   */
  #declaredMethods(): AuthMethod[] {
    const byKey = new Set(this.#secrets.flatMap((secret) => (secret.acpMethod ? [secret.acpMethod] : [])))
    const notes = this.#config.authMethodNotes ?? {}
    return (this.#initialized?.authMethods ?? [])
      .filter((method) => !byKey.has(method.id))
      .map((method) => {
        const note = notes[method.id]
        return note
          ? { id: `${ACP_METHOD}${method.id}`, label: method.name, flow: 'external' as const, description: note }
          : {
              id: `${ACP_METHOD}${method.id}`,
              label: method.name,
              flow: 'browser' as const,
              ...((method.description || this.#config.authMethodDescriptions?.[method.id])
                ? { description: method.description || this.#config.authMethodDescriptions?.[method.id] } : {}),
            }
      })
  }

  async #resolveAccountAction(): Promise<AcpAccountCommands> {
    const health = this.#health
    if (health.state === 'starting') throw new Error('The agent is still starting.')
    const decision = await this.#recheckLaunch()
    if (this.#health !== health) throw new Error('The agent changed during the account check. Try again.')
    if (this.#health.state === 'idle' || this.#health.state === 'unavailable') {
      this.#forgetReplacedPeer(decision)
      this.#discoveredLaunch = decision
      this.#transportChanged = false
    }
    this.assertTransportCurrent()
    if (this.#disposed) throw shutDown(this.#name)
    if (!decision || 'blocked' in decision) throw new Error(decision?.blocked.message ?? 'The installed agent CLI could not be identified.')
    return this.#accountCommands(decision)
  }

  loginRequiresStart(method: string): boolean { return method.startsWith(ACP_METHOD) }

  async login(method: string, beforeStart?: () => void): Promise<LoginStart> {
    const commands = this.#config.accountDependsOnLaunch ? await this.#resolveAccountAction() : this.#accountCommands()
    if (this.isUnifiedGrok && method.startsWith(ACP_METHOD) && !this.#declaredMethods().some(one => one.id === method)) {
      throw new Error('The agent has not advertised this sign-in method.')
    }
    if (method.startsWith(ACP_METHOD)) {
      beforeStart?.()
      return this.#authenticateOverAcp(method.slice(ACP_METHOD.length))
    }
    if (!commands.login) throw new Error(`${this.#name} declares no sign-in command.`)
    const generation = this.#authGeneration
    let started: string | undefined
    // After the lookup above, and the command is spawned in this same turn.
    beforeStart?.()
    try {
      return await this.#cliAccount.login((id) => { started = id; this.#cliLoginGenerations.set(id, generation) }, commands.login)
    } catch (error) {
      if (started) this.#cliLoginGenerations.delete(started)
      throw error
    }
  }

  /**
   * ACP's own sign-in, for one of the methods the agent declared.
   *
   * `authenticate` is a request that does not answer until the agent has
   * signed in — Antigravity's server opens Google in the browser itself,
   * from inside the call — so the flow is *started* here and settled by the
   * reply, which is exactly the shape `login()` already has for a CLI whose
   * browser flow ends in an exit. What it cannot give is a URL: the agent
   * opened the page, and never says which. The hand-back carries none, and
   * the shell shows "waiting for you in the browser" without a link.
   *
   * The request cannot be recalled once sent, so a cancel drops the desk's
   * claim on the flow rather than stopping the agent — and if the agent
   * signs in anyway, the account still changed and the desk is told to look
   * again. `CliAccount` treats a cancelled-then-successful flow the same way.
   */
  async #authenticateOverAcp(methodId: string): Promise<LoginStart> {
    const authGeneration = this.#authGeneration
    const receipt: AuthModeReceipt = { mode: 'other', ordinal: ++this.#modeOperationClock, process: this.#controlProcessGeneration }
    const loginId = randomUUID()
    this.#acpLogins.add(loginId)
    const runtime = runtimeId(this.#config.id)
    const timer = setTimeout(() => {
      if (!this.#takeAcpLogin(loginId)) return
      this.emit({ type: 'account/loginCompleted', runtime, loginId, success: false, reason: 'wait-expired' })
    }, 5 * 60_000)
    timer.unref()
    this.#acpLoginTimers.set(loginId, timer)
    void this.#connection.request(ACP_AUTHENTICATE, { methodId }).then(
      () => {
        const mine = this.#takeAcpLogin(loginId)
        if (receipt.process !== this.#controlProcessGeneration) return
        this.#observeAuthMode(authGeneration, receipt)
        // Before the events, so whoever reads the identity on `account/changed`
        // reads it signed in — the same ordering `#accountEvent` keeps.
        this.#observeAuth(authGeneration, { state: 'observed' }, 'login', receipt.process)
        if (mine) this.emit({ type: 'account/loginCompleted', runtime, loginId, success: true })
        this.emit({ type: 'account/changed', runtime })
      },
      (error: unknown) => {
        if (!this.#takeAcpLogin(loginId)) return
        this.emit({
          type: 'account/loginCompleted',
          runtime,
          loginId,
          success: false,
          error: firstSentence(describeAcp(error)),
        })
      },
    )
    return { type: 'browser', loginId }
  }

  #takeAcpLogin(loginId: string): boolean {
    const timer = this.#acpLoginTimers.get(loginId)
    if (timer) clearTimeout(timer)
    this.#acpLoginTimers.delete(loginId)
    return this.#acpLogins.delete(loginId)
  }

  async cancelLogin(loginId: string): Promise<void> {
    if (this.#takeAcpLogin(loginId)) {
      this.emit({
        type: 'account/loginCompleted',
        runtime: runtimeId(this.#config.id),
        loginId,
        success: false,
        error: 'Sign-in was cancelled.',
      })
      return
    }
    await this.#cliAccount.cancel(loginId)
  }

  /**
   * The code a sign-in command asked to have pasted. ACP's own `authenticate`
   * takes no input once sent, so only a flow the account commands started can
   * take one — and only when its login spec declared the prompt.
   */
  async submitLoginCode(loginId: string, code: string, beforeSubmit?: () => void): Promise<void> {
    if (this.#acpLogins.has(loginId) || !this.#account) throw new Error('This sign-in does not take a pasted code.')
    beforeSubmit?.()
    await this.#account.submitCode(loginId, code)
  }

  /**
   * Whether the agent answers ACP's own `logout`, which it says by putting
   * an `auth.logout` key in its capabilities. The one sign-out this adapter
   * can do without a CLI, and for Antigravity the only one there is: its
   * server is a download of its own, the `agy` CLI beside it is a different
   * program, and `agy --print /logout` is refused by print mode — clearing
   * credentials is exactly the effect print mode will not let outlive a run
   * (#749).
   *
   * `{}` is the only yes. ACP v1 makes an omitted capability and a `null`
   * one mean the same thing — the agent does not support `logout` — and says
   * a client **MUST NOT** call it in either case. This read was `!==
   * undefined`, which let a `null` through and sent the forbidden request;
   * the agent answered "Method not found", which is the desk breaking the
   * protocol and then reporting the agent's complaint about it. Found in
   * review of this PR, with a control that declares `logout: null`.
   */
  #logsOutOverAcp(): boolean {
    const declared = this.#initialized?.agentCapabilities?.auth?.logout
    return declared !== undefined && declared !== null
  }

  async logout(): Promise<void> {
    const commands = this.#config.accountDependsOnLaunch ? await this.#resolveAccountAction() : this.#accountCommands()
    // The CLI first where the registry named one: it is the explicit
    // instruction, and it works with the agent stopped. ACP's own is the
    // fallback for an agent whose CLI cannot be asked.
    const overAcp = !commands.logout && this.#logsOutOverAcp()
    if (!overAcp && !this.#account) throw new Error(`${this.#name} declares no sign-out command.`)
    const modeOrdinal = ++this.#modeOperationClock
    const process = overAcp ? this.#controlProcessGeneration : undefined
    const before = this.#signIn
    const beforeAuthGeneration = canonicalAuthWorld(this.#authGeneration)
    // Each logout fences older work with its own identity. Failure joins its
    // world to the preceding one without reusing an identity for a later logout.
    const signedOutAuthGeneration: AuthWorld = { previous: beforeAuthGeneration, pending: true }
    this.#authGeneration = signedOutAuthGeneration
    const beforeAccount = this.#lastAccount
    const beforeSignedOutIdentity = this.#signedOutIdentity
    const baseline = this.#config.identityIsStatus ? this.#identityStatus() : null
    this.#signedOutIdentity = baseline
    const beforeGeneration = this.#refusalGeneration
    const beforeObservation = this.#statusObservation
    // Make the state transition visible to the account/changed event emitted
    // by CliAccount when its command succeeds. It is a refusal like any
    // other, newer than whatever the CLI last said, so it advances the
    // generation: the first read after it must not ask the CLI, whose
    // credential file may still name the account just signed out. Restore
    // all of it if the command itself fails, since the provider may still be
    // signed in.
    const signedOut: SignInObservation = { state: 'required', message: 'Signed out.', signedOut: true }
    this.#signIn = signedOut
    const beforeRefused = this.#refused
    this.#refused = !this.#config.identityIsStatus
    this.#rememberRecordIdentity(null, signedOut.message)
    const signedOutGeneration = ++this.#refusalGeneration
    const rollback: LogoutRollback = { before, beforeAccount, beforeSignedOutIdentity, beforeGeneration, beforeObservation }
    this.#logoutRollbacks.add(rollback)
    this.#signingOut++
    try {
      if (baseline instanceof Promise) await baseline
      this.assertTransportCurrent()
      if (overAcp) {
        await this.#connection.request(ACP_LOGOUT, {})
        if (process !== this.#controlProcessGeneration) throw new Error('The agent connection retired during sign-out.')
        // CliAccount announces its own; this path has nobody else to do it.
        this.emit({ type: 'account/changed', runtime: runtimeId(this.#config.id) })
      } else {
        await this.#cliAccount.logout(commands.logout)
      }
      this.#applyAuthMode({ mode: 'other', ordinal: modeOrdinal, process })
      // Receipts completed inside this successful barrier must not become
      // current merely because the barrier is no longer pending. A newer
      // independent logout keeps its own receipts; failed newer worlds may
      // already have been aliased to this one and must be discarded too.
      for (const world of this.#deferredAuthObservations.keys()) {
        if (canonicalAuthWorld(world) === signedOutAuthGeneration) this.#deferredAuthObservations.delete(world)
      }
    } catch (error) {
      // Only what this sign-out wrote is taken back: an answer that landed
      // while the command ran is newer than the rollback and stands.
      signedOutAuthGeneration.parent = canonicalAuthWorld(beforeAuthGeneration)
      // A later pending logout may have saved our temporary sign-out as its
      // prior state. If we failed, it must roll back past us too.
      for (const later of this.#logoutRollbacks) {
        if (later.before !== signedOut) continue
        later.before = rollback.before
        later.beforeAccount = rollback.beforeAccount
        later.beforeSignedOutIdentity = rollback.beforeSignedOutIdentity
        if (later.beforeGeneration === signedOutGeneration) {
          later.beforeGeneration = rollback.beforeGeneration
          later.beforeObservation = rollback.beforeObservation
        }
      }
      if (this.#signIn === signedOut) {
        this.#signIn = rollback.before
        this.#refused = beforeRefused
        this.#signedOutIdentity = rollback.beforeSignedOutIdentity
        this.#lastAccount = rollback.beforeAccount
      }
      if (this.#refusalGeneration === signedOutGeneration) {
        this.#refusalGeneration = rollback.beforeGeneration
        this.#statusObservation = rollback.beforeObservation
      }
      throw error
    } finally {
      signedOutAuthGeneration.pending = false
      signedOutAuthGeneration.previous = undefined
      this.#logoutRollbacks.delete(rollback)
      this.#signingOut--
      this.#settleAuthObservations()
    }
  }

  async getRateLimits(options?: { readonly refresh?: boolean }): Promise<RateLimits | null> {
    if (!this.info.capabilities.metered || this.#health.state !== 'ready') return null
    // Usage must never create a draft. Only the agent can provide a noninteractive read.
    try {
      return usageLimits(await this.#connection.request(ACP_USAGE_READ, { refresh: options?.refresh === true }, 12_000))
    } catch {
      throw new Error('Could not refresh usage from the running agent.')
    }
  }

  async listSessions(query?: ListSessionsQuery): Promise<Page<SessionSummary>> {
    // Every page is in the one answer below, so this listing hands out no
    // cursor, and one it is given is some other listing's. The page after the
    // whole list is empty; answering with the first again repeated it.
    if (query?.cursor) return { data: [], nextCursor: null }
    if (this.#health.state === 'idle') return this.#historyCache ?? { data: [], nextCursor: null }
    const live = [...this.#sessions.values()]
      .filter((session) => !this.#isProbe(session.id) && !this.#transientReads.has(session.id))
      .map((session) => session.summary())
    if (!this.#initialized?.agentCapabilities?.sessionCapabilities?.list) {
      return { data: live, nextCursor: null }
    }
    // The agent keeps its own store (Claude Code writes ~/.claude/projects);
    // reading through it is what lets a conversation outlive both this
    // process and the agent's — the same rule the Codex adapter follows.
    //
    // All of it, every page, where the Codex adapter hands its cursor on. ACP
    // keeps no archive, so the host takes archived rows out of each answer
    // itself, and the interface reads one answer in most places: the archive,
    // and every agent in the sidebar but the one it pages. Answered a page at
    // a time, a conversation archived past the first page would be in neither.
    try {
      // The workspace travels with the question when the caller has one: an
      // agent that keys its store by folder — Cursor hashes the path — can
      // only answer for a folder it has been given.
      const rows = await this.#listedRows(query?.cwd)
      this.#invalidateSearchListing()
      // The agent names its own conversations — Claude Code writes a title
      // into the transcript as the turn runs — and that name is what its own
      // window shows. A session open here has no title of its own, so it
      // takes the agent's rather than falling back to the first thing the
      // user typed: one conversation, one name, in both windows.
      for (const row of rows) {
        const title = titleOf(row)
        if (title) this.#titles.set(makeSessionId(row.sessionId), title)
        // The ask a conversation opened with, for the same reason: a session
        // loaded here has no turns of its own to take one from — the agent
        // keeps the transcript — and a row with neither name nor ask reads
        // as "Untitled session" while the agent knows exactly what it is.
        // By the rule every producer's preview follows (review of #231).
        const preview = openingOf(row.preview ?? '').slice(0, 120)
        if (preview) this.#previews.set(makeSessionId(row.sessionId), preview)
      }
      const named = live.map((summary) => {
        const title = summary.title ?? this.#titles.get(summary.id) ?? null
        const preview = summary.preview ?? this.#previews.get(summary.id) ?? null
        return title === summary.title && preview === summary.preview
          ? summary
          : { ...summary, title, preview }
      })
      const stored = rows
        .filter((row) => !this.#isProbe(makeSessionId(row.sessionId)) &&
          (!this.#sessions.has(makeSessionId(row.sessionId)) || this.#transientReads.has(makeSessionId(row.sessionId))))
        .map(
          (row): SessionSummary => ({
            id: makeSessionId(row.sessionId),
            runtime: this.info.id,
            title: titleOf(row),
            // What the conversation opened with, for the rows an agent
            // leaves unnamed — the same split a live session has, where the
            // title is the agent's name and the preview is the ask.
            preview: openingOf(row.preview ?? '').slice(0, 120) || null,
            cwd: row.cwd,
            status: { type: 'notLoaded' },
            createdAt: row.updatedAt ? Date.parse(row.updatedAt) : 0,
            updatedAt: row.updatedAt ? Date.parse(row.updatedAt) : 0,
            git: null,
          }),
        )
      const page = { data: [...named, ...stored].sort((a, b) => b.updatedAt - a.updatedAt), nextCursor: null }
      this.#historyCache = page
      return page
    } catch (error) {
      // A listing that cannot be read to its end is a failure, not a shorter
      // list. Answered with what was read, or with the live sessions alone, it
      // was taken for the whole one: the sidebar replaced the list it had with
      // it, and the archive counted the agent as having answered.
      throw new Error(`${this.#name} could not list its conversations (${describeAcp(error)}).`)
    }
  }

  /**
   * Asks the agent, once a turn has ended, for the name it gave a session it
   * did not announce one for. An agent may name a conversation after the turn
   * and say nothing of it — `session_info_update` is optional — so the only
   * place the name exists is the agent's own listing. The row is looked for
   * under the session's own folder first (a worktree is not the project
   * root), then in the whole listing. A name already learned is left alone,
   * and so is whatever a person called the conversation: the host decides
   * that when it sees `session/title`.
   */
  async refreshTitle(session: AcpSession, retry = true): Promise<void> {
    const id = session.id
    if (this.#isProbe(id) || this.#transientReads.has(id) || this.#sessions.get(id) !== session) return
    if (this.#titleEmitted.has(id) || this.#health.state !== 'ready') return
    if (!this.#initialized?.agentCapabilities?.sessionCapabilities?.list) return
    // At most once a conversation, plus its one retry: an agent that never
    // names it, or names it with a placeholder, is not asked again every turn.
    if (retry) {
      if (this.#titleAsked.has(id)) return
      this.#titleAsked.add(id)
    }
    let found: string | null = null
    try {
      const cwd = this.#openedIn.get(id) ?? session.settings().cwd
      let listed = false
      for (const where of cwd ? [cwd, undefined] : [undefined]) {
        for await (const page of this.#listPages(where)) {
          const row = page.find((entry) => entry.sessionId === String(id))
          if (row) { listed = true; found = titleOf(row); break }
        }
        // A row that is there with no usable name is the answer; only a row
        // that is missing is looked for beyond the session's own folder.
        if (listed) break
      }
    } catch (error) {
      this.#config.logger?.debug?.('a title could not be read after the turn', { session: String(id), error: describeAcp(error) })
      // A listing that failed may succeed on the one retry. Even a failed
      // retry must reach the readiness check below to release its asked mark
      // if the process exited, so a reopened conversation can ask again.
    }
    // The listing took time: the conversation may have been closed or the
    // runtime stopped, and neither is given a name.
    if (this.#health.state !== 'ready') {
      this.#titleAsked.delete(id)
      return
    }
    if (this.#disposed || this.#sessions.get(id) !== session) return
    if (found && !this.#titleEmitted.has(id)) {
      this.noteTitle(id, found)
      this.emit({ type: 'session/title', sessionId: id, title: found })
      return
    }
    if (found || !retry) return
    this.#dropTitleRetry(id)
    const timer = setTimeout(() => {
      this.#titleRetries.delete(id)
      void this.refreshTitle(session, false)
    }, this.#config.titleRetryMs ?? TITLE_RETRY_MS)
    timer.unref()
    this.#titleRetries.set(id, timer)
  }

  /** Conversations already asked for their name, and the retries waiting. */
  readonly #titleAsked = new Set<SessionId>()
  /** History reads cache names without announcing them to the live host. */
  readonly #titleEmitted = new Set<SessionId>()
  readonly #titleRetries = new Map<SessionId, ReturnType<typeof setTimeout>>()

  #dropTitleRetry(id: SessionId): void {
    clearTimeout(this.#titleRetries.get(id))
    this.#titleRetries.delete(id)
  }

  /** The agent's own name for a session, as of the last listing. */
  titleOf(id: SessionId): string | null {
    return this.#titles.get(id) ?? null
  }

  /**
   * Learns a title the agent announced live, through `session_info_update`
   * rather than a `session/list` row — the same table `titleOf` reads, kept
   * current between listings so a `summary()` taken right after reflects it.
   */
  noteTitle(id: SessionId, title: string): void {
    this.#titleEmitted.add(id)
    this.#titles.set(id, title)
    this.#invalidateSearchListing()
  }

  /** The ask each session opened with, as of the last listing. */
  previewOf(id: SessionId): string | null {
    return this.#previews.get(id) ?? null
  }

  /** What the agent last called each session it knows about. */
  readonly #titles = new Map<SessionId, string>()
  readonly #previews = new Map<SessionId, string>()

  async searchSessions(query: string): Promise<Page<SessionSummary>> {
    const needle = query.toLowerCase()
    const rows = await this.#searchableRows()
    const matches = new Map<SessionId, SessionSummary>()
    for (const row of rows) {
      const id = makeSessionId(row.sessionId)
      if (this.#isProbe(id)) continue
      const title = titleOf(row)
      const preview = openingOf(row.preview ?? '').slice(0, 120) || null
      if (title) this.#titles.set(id, title)
      if (preview) this.#previews.set(id, preview)
      if (!(title ?? '').toLowerCase().includes(needle) && !(preview ?? '').toLowerCase().includes(needle)) continue
      matches.set(id, {
        id,
        runtime: this.info.id,
        title,
        preview,
        cwd: row.cwd,
        status: { type: 'notLoaded' },
        createdAt: row.updatedAt ? Date.parse(row.updatedAt) : 0,
        updatedAt: row.updatedAt ? Date.parse(row.updatedAt) : 0,
        git: null,
      })
    }
    // A live summary wins over the listed form for a duplicate id, while
    // retaining metadata learned from the agent's latest listing.
    for (const session of this.#sessions.values()) {
      if (this.#isProbe(session.id) || this.#transientReads.has(session.id)) continue
      const summary = session.summary()
      const title = summary.title ?? this.#titles.get(session.id) ?? null
      const preview = summary.preview ?? this.#previews.get(session.id) ?? null
      if (!(title ?? '').toLowerCase().includes(needle) && !(preview ?? '').toLowerCase().includes(needle)) continue
      matches.set(session.id, { ...summary, title, preview })
    }
    return {
      data: [...matches.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      nextCursor: null,
    }
  }

  async loadout(id: SessionId, cwd: string): Promise<RuntimeLoadout> {
    const declared = this.#initialized?._meta?.['harnessdesk'] as Record<string, unknown> | undefined
    if (declared?.[ACP_SESSION_LOADOUT_CAPABILITY] === true) {
      return decodeLoadout(await this.connectionFor(id).request<unknown>(ACP_SESSION_LOADOUT, { sessionId: String(id) }, 10_000))
    }
    return {
      approximate: false, source: 'available commands',
      skills: this.#commandsKnown
        ? loadoutPart((await this.listSkills(cwd)).map(one => loadoutItem(one.name)))
        : { reported: false, reason: 'This agent has not listed its commands yet.', notReady: true },
      mcp: { reported: false, reason: 'This agent does not report its servers.' },
      memory: { reported: false, reason: 'This agent does not report its memory files.' },
      agents: { reported: false, reason: 'This agent does not report its agents.' },
    }
  }

  async sourceOf(id: SessionId) {
    if (!this.info.capabilities.sourceTranscript) return null
    const response = await this.#connection.request<{ source?: { path?: unknown; mtimeMs?: unknown; size?: unknown } | null }>(ACP_SESSION_SOURCE, { sessionId: String(id) })
    const source = response.source
    if (source == null) return null
    if (typeof source.path !== 'string' || !isAbsolute(source.path) || typeof source.mtimeMs !== 'number' ||
        !Number.isFinite(source.mtimeMs) || typeof source.size !== 'number' || !Number.isSafeInteger(source.size) || source.size < 0) {
      throw new Error('The agent returned invalid conversation source metadata.')
    }
    return { path: source.path, mtimeMs: source.mtimeMs, size: source.size }
  }

  async readSession(id: SessionId, options: Pick<SessionOptions, 'workspaceRoots'> = {}): Promise<Session> {
    const reading = this.#reads.get(id)
    if (reading) return reading
    const resuming = this.#resuming.get(id)
    if (resuming) return (await resuming as AcpSession).snapshot()
    const live = this.#sessions.get(id)
    if (live && !this.#isProbe(id)) {
      if (this.#transientReads.has(id)) this.#restReadLater(live)
      return live.snapshot()
    }
    // ACP has no read-only fetch; loading replays without prompting. A read
    // owns its temporary handle until an explicit resume takes ownership.
    // The load is a load like any other: it names the folders the conversation holds, or the agent holds none of them.
    this.#transientReads.add(id)
    const read = (async () => {
      try {
        const loaded = await this.#resumeSession(id, options)
        return (loaded as AcpSession).snapshot()
      } finally {
        if (this.#transientReads.has(id)) {
          const loaded = this.#sessions.get(id)
          if (loaded) this.#restReadLater(loaded)
          else this.#transientReads.delete(id)
        }
      }
    })()
    this.#reads.set(id, read)
    try { return await read } finally {
      if (this.#reads.get(id) === read) this.#reads.delete(id)
    }
  }

  get replayShowsCutOff(): boolean {
    return this.#config.replayShowsCutOff === true
  }

  /** Whether the agent vouches that a full load replays its whole record (`RuntimeCapabilities.completeReplay`). */
  get completeReplay(): boolean {
    return this.#completeReplay
  }

  get cancelLeavesSubagents(): boolean {
    return this.#config.cancelLeavesSubagents === true
  }

  get delegationTools(): AcpAgentConfig['delegationTools'] {
    return this.#config.delegationTools
  }

  get cancelSettleMs(): number {
    return this.#config.stopReopenTimings?.settleMs ?? CANCEL_SETTLE_MS
  }

  /**
   * Ends whatever a cancel left running in this conversation and keeps the
   * conversation: the session is closed — or, when it has a process of its
   * own, that process is stopped — and opened again in place, on the same
   * handle, the way a resume would open it. See `cancelLeavesSubagents`.
   *
   * A reopen that fails, or does not finish in time, is reported as a dead
   * agent's conversation is: the handle is detached, and the next message
   * opens the conversation afresh.
   */
  async reopenAfterCancel(session: AcpSession): Promise<boolean> {
    const id = session.id
    const verb = this.#reopenVerb(session)
    // Nothing to reopen it with, or no way to end it short of the process
    // other conversations share: the cancel is all a stop can do.
    if (verb === null) return false
    const connection = this.connectionFor(id)
    const shared = this.#sharesConnection(id, connection)
    const isCurrent = () => !this.#disposed && this.#sessions.get(id) === session && !this.#closing.has(id)
    const opening: ReopenTrack = { isCurrent }
    const work = (async () => {
      if (shared) {
        await connection.request('session/close', { sessionId: id }, 3_000)
      } else {
        this.#sessionConnections.delete(id)
        await this.#stopWorker(connection)
      }
      if (opening.abandoned || !isCurrent()) throw new Error('The reopen was given up.')
      session.closeFinished()
      this.#retireBridge(session)
      const environment = this.#environments.get(id)
      const ceiling = this.#readCeiling && this.#readGuardedSessions.has(session) ? 'read' : undefined
      // And the folders it may change: the same conversation is told the list this handle was, which an agent that was not told
      // them again would not hold, its guard being the session that was just ended.
      const meta = openMeta(ceiling, this.#writeRootsGuard ? session.writeRootsTold : null, this.#testCheckouts.has(id))
      const folder = this.#reopenFolder?.(id)
      const held = session.settings()
      const cwd = folder?.path ?? held.cwd
      return await this.#openWithTools<AcpNewSessionResult>(verb, {
        sessionId: id,
        cwd,
        // The same conversation keeps the extra folders it was opened with: this handle goes on reporting them, so the
        // reopen names them again, as the complete list a load takes, since an agent holds none an open does not name.
        ...this.#additionalDirectories(cwd, held.workspaceRoots?.filter((root) => root !== held.cwd)),
        ...(environment
          ? { _meta: environmentMeta(meta, environment, this.info.capabilities.sessionEnvironment) }
          : Object.keys(meta).length > 0 ? { _meta: meta } : {}),
      }, this.#attachmentInputs.get(id), false, opening, folder)
    })()
    const deadlineMs = this.#config.stopReopenTimings?.reopenMs ?? REOPEN_DEADLINE_MS
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`it did not finish within ${deadlineMs / 1000} seconds`)), deadlineMs)
    })
    try {
      const opened = await Promise.race([work, deadline])
      // Released or shut down while it reopened: what it opened is nobody's.
      if (!isCurrent()) {
        this.#discardReopened(id, opening.connection ?? connection, session)
        return false
      }
      session.reopened(opened)
      this.#publishBridge(opened, session)
      return true
    } catch (error) {
      // Given up on: a process it was starting is ended now, and an open
      // that answers later is closed again rather than left behind.
      opening.abandoned = true
      if (opening.connection && opening.connection !== this.#connection && this.#workers.has(opening.connection)) {
        if (this.#sessionConnections.get(id) === opening.connection) this.#sessionConnections.delete(id)
        void this.#stopWorker(opening.connection).catch(error => this.#config.logger?.warn?.('a worker could not stop', { agent: this.#config.id, error: describeAcp(error) }))
      }
      void work.then(() => this.#discardReopened(id, opening.connection ?? connection, session), () => {})
      const message = `${this.#name} could not reopen this conversation after it was stopped: ${describeAcp(error)}`
      this.#config.logger?.warn?.('the agent could not reopen a stopped session', { agent: this.#config.id, error: describeAcp(error) })
      if (this.#disposed || this.#sessions.get(id) !== session) return false
      this.#retireBridge(session)
      session.blockOpening(message)
      session.agentDied()
      this.#sessions.delete(id)
      this.#tasks?.forget(id)
      if (this.#sessionConnections.get(id) === connection) this.#sessionConnections.delete(id)
      this.emit({ type: 'error', sessionId: id, error: { message, code: 'runtimeUnavailable' } })
      this.emit({ type: 'session/detached', sessionId: id })
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Whether a stop can end what this conversation's cancel leaves running:
   * the verb it would reopen it with, or null where it cannot — no load or
   * resume, a process other conversations share with no `session/close`, or
   * a conversation already closing or gone. Asked before a sub-agent is said
   * to outlast the turn, so the window never offers a Stop that cannot reach it.
   */
  #reopenVerb(session: AcpSession): 'session/load' | 'session/resume' | null {
    const id = session.id
    if (this.#disposed || this.#sessions.get(id) !== session || this.#closing.has(id)) return null
    const capabilities = this.#initialized?.agentCapabilities
    const verb = capabilities?.loadSession ? 'session/load' : capabilities?.sessionCapabilities?.resume ? 'session/resume' : null
    if (!verb) return null
    if (this.#sharesConnection(id, this.connectionFor(id)) && !capabilities?.sessionCapabilities?.close) return null
    return verb
  }

  /** Whether Stop can reach sub-agents this conversation's turn left running: see `#reopenVerb`. */
  canStopOutlasting(session: AcpSession): boolean {
    return this.cancelLeavesSubagents && this.#reopenVerb(session) !== null
  }

  /** The sub-agents of this conversation its agent can end one by one: see `AcpTasks.helpers`. */
  stoppableHelpers(id: SessionId): readonly BackgroundTask[] {
    return this.#tasks?.helpers(id) ?? []
  }

  /**
   * Ends them. One that ended by itself meanwhile is as good as stopped; one that still works is named, and so is one
   * whose agent has not answered after as long as a cancelled turn is given to settle.
   */
  async stopHelpers(id: SessionId): Promise<void> {
    const helpers = this.stoppableHelpers(id)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), this.cancelSettleMs) })
    const stopped = await Promise.all(helpers.map((helper) => Promise.race([this.#tasks?.stop(id, helper.id), late])))
    clearTimeout(timer)
    const still = new Set(this.stoppableHelpers(id).map((helper) => helper.id))
    const left = helpers.find((helper, index) => !stopped[index] && still.has(helper.id))
    if (left) throw new Error(`${this.#name} could not stop “${left.label}”.`)
  }

  #sharesConnection(id: SessionId, connection: AcpConnection): boolean {
    return connection === this.#connection || this.#pendingForks.has(connection) ||
      [...this.#sessionConnections].some(([other, owner]) => other !== id && owner === connection)
  }

  /** A reopen that landed for nobody: end what it opened, unless a newer handle holds the conversation now. */
  #discardReopened(id: SessionId, connection: AcpConnection, session: AcpSession): void {
    const holder = this.#sessions.get(id)
    if (holder && holder !== session) return
    if (this.#sharesConnection(id, connection)) {
      if (this.#initialized?.agentCapabilities?.sessionCapabilities?.close) {
        void connection.request('session/close', { sessionId: id }, 3_000).catch(() => {})
      }
      return
    }
    if (this.#sessionConnections.get(id) === connection) this.#sessionConnections.delete(id)
    void this.#stopWorker(connection).catch(error => this.#config.logger?.warn?.('a worker could not stop', { agent: this.#config.id, error: describeAcp(error) }))
  }

  /** Release only this handle; the agent owns the stored conversation. */
  async releaseSession(session: AcpSession): Promise<void> {
    if (this.#sessions.get(session.id) !== session) return
    const pending = this.#closing.get(session.id)
    if (pending) return pending
    const closing = Promise.resolve().then(async () => {
      this.#retireBridge(session)
      this.#cancelReadRest(session.id)
      if (this.#titleRetries.has(session.id)) this.#titleAsked.delete(session.id)
      this.#dropTitleRetry(session.id)
      const connection = this.connectionFor(session.id)
      if (this.#probePicks.get(session.id)?.length) await this.#putAway(session)
      try {
        const hasSiblings = [...this.#sessionConnections].some(([id, sibling]) => id !== session.id && sibling === connection)
        if (connection === this.#connection || hasSiblings || this.#pendingForks.has(connection)) {
          if (this.#initialized?.agentCapabilities?.sessionCapabilities?.close) {
            await connection.request('session/close', { sessionId: session.id }, 3_000)
          } else {
            // The peer has no release verb. Cancel only this conversation;
            // keep working siblings on their shared process until all handles rest.
            session.cancelOnly()
            if (connection === this.#connection && !this.#isProbe(session.id) && !this.#transientReads.has(session.id)) this.#sharedReleasePending = true
          }
        } else {
          await this.#stopWorker(connection, session)
        }
      } catch (error) {
        // A session the agent no longer has is closed, which is what was asked.
        if (!isAlreadyClosed(error)) {
          this.#config.logger?.warn?.('the agent refused to close a session', {
            agent: this.#config.id, error: describeAcp(error),
          })
        }
      }
      if (this.#sessions.get(session.id) !== session) return
      this.#sessions.delete(session.id)
      this.#transientReads.delete(session.id)
      session.released()
      this.#sessionConnections.delete(session.id)
      // Two siblings can close concurrently, each initially seeing the other.
      // The last released mapping also owns reaping their shared worker.
      if (connection !== this.#connection && !this.#pendingForks.has(connection) && ![...this.#sessionConnections.values()].includes(connection)) {
        await this.#stopWorker(connection, session)
      }
      this.#tasks?.forget(session.id)
      if (this.#tasks && !this.#isProbe(session.id)) {
        this.emit({ type: 'session/tasks', sessionId: session.id, tasks: [] })
      }
      this.#attachmentInputs.delete(session.id)
      if (this.#probe === session) {
        this.#probe = null
        this.#probeId = null
      }
    })
    this.#closing.set(session.id, closing)
    try { await closing } finally {
      if (this.#closing.get(session.id) === closing) this.#closing.delete(session.id)
      await this.#restSharedIfUnused(session)
    }
  }

  /**
   * Never reached: `capabilities.archiveHistory` is false, so the host keeps
   * the mark rather than asking. Left as a guard, not as a feature.
   */
  async archiveSession(_id: SessionId, _archived: boolean): Promise<void> {
    throw new Error(`${this.#name} keeps no archive of its own.`)
  }

  /**
   * Removes the conversation from the agent's own store, through the bridge
   * that knows where that is. See `ACP_SESSION_DELETE`.
   *
   * A session live in this process is dropped first — the bridge is about to
   * delete the transcript underneath it, and a handle to a conversation that
   * no longer exists would answer the next prompt by re-creating it.
   */
  async deleteSession(id: SessionId): Promise<SessionDeletion> {
    if (!this.#canDelete) {
      throw new Error(`${this.#name} cannot delete a stored conversation.`)
    }
    if (this.#deleting.has(id)) throw new Error('This conversation is already being moved to the Trash.')
    this.#deleting.add(id)
    let result: AcpSessionDeleted
    try {
      const live = this.#sessions.get(id)
      if (live) {
        await live.close()
        this.#sessions.delete(id)
      }
      result = await this.#deleteStoredSession(id)
    } finally {
      this.#deleting.delete(id)
    }
    this.#tasks?.forget(id)
    this.#dropTitleRetry(id)
    this.#titleAsked.delete(id)
    this.#titleEmitted.delete(id)
    this.#titles.delete(id)
    this.#previews.delete(id)
    this.#openedIn.delete(id)
    this.#invalidateSearchListing()
    const disposition = result?.disposition ?? 'removed'
    const removed = result?.removed?.length ?? 0
    this.#config.logger?.debug?.('session deleted', { session: String(id), removed, disposition })
    return { disposition, removed }
  }

  async #deleteStoredSession(id: SessionId): Promise<AcpSessionDeleted> {
    const params = { sessionId: String(id) }
    if (this.#canDelete !== 'trash') return this.#connection.request(ACP_SESSION_DELETE, params)
    const owners = [...this.#trashOwners].filter(([, sessions]) => sessions.has(id)).map(([connection]) => connection)
    const reachable = owners.filter(connection => connection.alive)
    const reaped = await Promise.all(owners.map(connection => connection.shutdownComplete()))
    const stillStopping = 'The conversation is still stopping. Try deleting it again.'
    if (reaped.includes(false)) throw new Error(stillStopping)
    const owner = reachable.pop() ?? this.#connection
    // A reopen can put the conversation on another bridge while the earlier
    // bridge still has a live fork. Every earlier writer must answer too.
    await Promise.all(reachable.map(async connection => {
      const closed = await connection.request<{ _meta?: Record<string, unknown> }>('session/close', {
        ...params, _meta: { [ACP_SESSION_WRITER_STOPPED]: true },
      }, 10_000)
      if (closed?._meta?.[ACP_SESSION_WRITER_STOPPED] !== true) throw new Error(stillStopping)
    }))
    if (!await owner.shutdownComplete()) throw new Error(stillStopping)
    const result = await owner.request<AcpSessionDeleted>(ACP_SESSION_DELETE, params)
    for (const [connection, sessions] of this.#trashOwners) {
      sessions.delete(id)
      if (sessions.size === 0) this.#trashOwners.delete(connection)
    }
    return result
  }

  /** Whether the agent declared `ACP_SESSION_DELETE` in the handshake. */
  #canDelete: false | 'trash' | 'erase' = false
  #readableHistory: boolean | undefined
  /** Whether the agent declared that a full load replays its whole record (`RuntimeCapabilities.completeReplay`). */
  #completeReplay = false
  /** Whether the agent says when a turn it started itself begins and ends (`ACP_OWN_TURN_CAPABILITY`). */
  #saysOwnTurns = false
  get saysOwnTurns(): boolean { return this.#saysOwnTurns }
  get ownTurnTimings(): { readonly tailMs: number; readonly stoppedTailMs: number; readonly quietMs: number } {
    const set = this.#config.ownTurnTimings
    return { tailMs: set?.tailMs ?? OWN_TURN_TAIL_MS, stoppedTailMs: set?.stoppedTailMs ?? OWN_TURN_STOPPED_TAIL_MS, quietMs: set?.quietMs ?? OWN_TURN_QUIET_MS }
  }

  /**
   * What a new session would offer, before one exists — the protocol's
   * `defaultSessionOptions`. ACP only declares modes, models and config
   * options in `session/new`'s response, so the first call opens a probe
   * session — never registered, never shown, and free: an ACP session costs
   * nothing until it is prompted — and caches what it declared. Without
   * this, the composer has no model picker until after the first message,
   * which is exactly when picking the small model mattered.
   */
  async defaultSessionOptions(
    cwd?: string,
    values?: Readonly<Record<string, OptionValue>>,
    request?: { readonly fresh?: boolean; readonly starting?: boolean },
  ): Promise<readonly ConfigOption[]> {
    if (request?.starting) this.#startsAsked++
    try {
      return await (request?.fresh ? this.#freshSessionOptions(cwd, values) : this.#sessionOptions(cwd, values))
    } finally { if (request?.starting) this.#startsAsked-- }
  }

  #recommendOptions(options: readonly ConfigOption[], cwd?: string): readonly ConfigOption[] {
    return recommendAcpOptions(options, this.#folderDefaultModels.get(cwd ?? homedir()) ?? null)
  }

  #rememberDefaultModel(cwd: string, probe: AcpSession): string | null {
    const model = findOption(probe.options(), 'model')?.currentValue
    const own = typeof model === 'string' && model.trim() ? model : null
    this.#folderDefaultModels.set(cwd, own)
    return own
  }

  /**
   * What a new conversation in `cwd` would offer with only `values` picked; the shared draft is left as it is. An agent
   * that deletes a probe is given one for the question. Any other would keep each for good, so its folder's own is asked.
   */
  async #freshSessionOptions(cwd?: string, values?: Readonly<Record<string, OptionValue>>): Promise<readonly ConfigOption[]> {
    this.#refuseWhileSignedOut()
    if (this.#health.state === 'idle') throw new Error(`${this.#name}'s session options cannot be read while idle.`)
    if (this.#keepsProbes) return this.#checkedSessionOptions(cwd ?? homedir(), values)
    this.#optionReads++
    let probe: AcpSession | undefined
    try {
      const where = cwd ?? homedir()
      // Match the initial metadata used by createSession: some bridges
      // can only apply a dimension while spawning the agent.
      const opened = await this.#openWithTools<AcpNewSessionResult>('session/new', {
        cwd: where,
        ...(Object.keys(forTheAgent(values)).length > 0 ? { _meta: { harnessdesk: { options: forTheAgent(values) } } } : {}),
      }, undefined, true)
      probe = AcpSession.probe(this, opened, where)
      // Its own, kept here: another reading of the folder may answer before this one does.
      const own = values?.['model'] === undefined ? this.#rememberDefaultModel(where, probe) : this.#folderDefaultModels.get(where) ?? null
      this.#rememberProbe(probe.id)
      this.#sessions.set(probe.id, probe)
      return recommendAcpOptions(await this.#draftOptions(probe, values), own)
    } finally {
      try { if (probe) this.#restReadLater(probe) } finally {
        this.#optionReads--
        await this.#restSharedIfUnused()
      }
    }
  }

  /** The same question put to the folder's kept probe, one at a time. */
  async #checkedSessionOptions(where: string, values?: Readonly<Record<string, OptionValue>>): Promise<readonly ConfigOption[]> {
    this.#optionReads++
    const before = this.#checkTurns.get(where) ?? Promise.resolve()
    const work = before.then(async () => {
      const probe = await this.#openCheckProbe(where)
      try {
        return recommendAcpOptions(await this.#draftOptions(probe, values), this.#folderDefaultModels.get(where) ?? null)
      } finally { this.#restReadLater(probe) }
    })
    const turn = before.then(() => settledWithin(work, CHECK_TURN_MS)).then(answered => {
      if (!answered) this.#checkProbes.delete(where)
      if (this.#checkTurns.get(where) === turn) this.#checkTurns.delete(where)
    })
    this.#checkTurns.set(where, turn)
    try { return await work } finally {
      this.#optionReads--
      await this.#restSharedIfUnused()
    }
  }

  /** The folder's probe with nothing picked on it, as a new conversation there starts. */
  async #openCheckProbe(where: string): Promise<AcpSession> {
    const open = this.#checkProbes.get(where)
    if (open) {
      this.#cancelReadRest(open.id)
      await this.#closing.get(open.id)
      const kept = this.#keptProbes.get(open.id)
      if (this.#sessions.get(open.id) === open && kept && this.#keptStands(kept) && await this.#clearPicks(open, kept)) {
        this.#folderDefaultModels.set(where, kept.model)
        return open
      }
    }
    const { probe } = await this.#openKeptProbe(where)
    this.#sessions.set(probe.id, probe)
    if (this.#keptProbes.has(probe.id)) this.#checkProbes.set(where, probe)
    return probe
  }

  /**
   * A probe in `where` that says what a new conversation there starts with: a kept one, opened again and put back to
   * what it was first given, or else a new one. `opened` is what the agent declared; `isNew` is false for a kept one.
   */
  async #openKeptProbe(where: string): Promise<{ readonly probe: AcpSession; readonly opened: AcpNewSessionResult; readonly isNew: boolean }> {
    const spare = this.#spareProbe(where)
    if (spare) {
      const kept = this.#keptProbes.get(spare)!
      // The draft and a check can look for one at the same moment, and each needs a conversation of its own.
      this.#reopening.add(spare)
      const opened = await this.#reopenSpareProbe(spare, where).finally(() => this.#reopening.delete(spare))
      if (opened) {
        const probe = AcpSession.probe(this, opened, where)
        this.#sessions.set(probe.id, probe)
        this.#optionProbeIds.add(probe.id)
        if (await this.#clearPicks(probe, kept)) {
          this.#folderDefaultModels.set(where, kept.model)
          return { probe, opened, isNew: false }
        }
        this.#restReadLater(probe)
      }
    }
    const opened = await this.#openWithTools<AcpNewSessionResult>('session/new', { cwd: where }, undefined, true)
    const probe = AcpSession.probe(this, opened, where)
    const model = this.#rememberDefaultModel(where, probe)
    this.#declaredByProbe.set(probe.id, opened)
    this.#rememberProbe(probe.id, { cwd: where, at: Date.now(), build: this.#build, model, values: Object.fromEntries(
      probe.options().filter(option => !option.disabled).map(option => [option.id, option.currentValue])) })
    return { probe, opened, isNew: true }
  }

  /** Puts a kept probe back to what it was first given. False when that cannot be done, and it is not used again. */
  async #clearPicks(probe: AcpSession, kept: KeptProbe): Promise<boolean> {
    const asGiven = (): boolean => Object.entries(kept.values).every(([id, value]) => findOption(probe.options(), id)?.currentValue === value)
    try {
      await this.#takePicksBack(probe)
      if (asGiven()) return true
      // Its process ended before its picks were taken back. A control still there that it was not given came with them.
      await this.#draftOptions(probe, kept.values)
      this.#probePicks.delete(probe.id)
      if (asGiven() && probe.options().filter(option => !option.disabled).length === Object.keys(kept.values).length) return true
      throw new Error('It no longer starts as it did.')
    } catch (error) {
      this.#dropKept(probe.id, error)
      return false
    }
  }

  /**
   * Takes back what was picked on a kept probe, newest first. Setting each control to its first value would not do: a
   * control that a pick has shown can be reached only while that pick stands, and keeps its own value out of sight.
   */
  async #takePicksBack(probe: AcpSession): Promise<void> {
    const picks = this.#probePicks.get(probe.id) ?? []
    for (let pick = picks.at(-1); pick; pick = picks.at(-1)) {
      if (findOption(probe.options(), pick.id)?.currentValue !== pick.was) await probe.setOption(pick.id, pick.was)
      probe.withdrawControls(pick.shown)
      picks.pop()
    }
  }

  /** Before a kept probe is closed, so that it is opened again as it was first given. */
  async #putAway(probe: AcpSession): Promise<void> {
    if (!this.#probePicks.get(probe.id)?.length) return
    const work = this.#takePicksBack(probe)
    work.catch(error => this.#dropKept(probe.id, error))
    if (!await settledWithin(work, 3_000)) this.#dropKept(probe.id, new Error('It did not answer.'))
  }

  #dropKept(id: SessionId, error: unknown): void {
    this.#config.logger?.debug?.('a kept probe could not be put back', { agent: this.#config.id, error: describeAcp(error) })
    this.#probePicks.delete(id)
    this.#keptProbes.delete(id)
  }

  async #sessionOptions(cwd?: string, values?: Readonly<Record<string, OptionValue>>): Promise<readonly ConfigOption[]> {
    const where = cwd ?? homedir()
    // Another folder's answer is not this folder's: an agent reads its own
    // configuration per folder, and a project can start it on another model.
    const elsewhere = (at: string | null): boolean => at !== null && at !== where
    // The host caches one unscoped answer, so restored defaults are the home
    // folder's: a project read probes its own folder instead.
    const restored = where === homedir() ? this.#restored?.sessionOptions : undefined
    const idle = this.#health.state === 'idle'
    const cached = restored ?? this.#folderOptions.get(where) ?? (elsewhere(this.#probeOptionsAt) ? undefined : this.#probeOptions ?? undefined)
    if (idle && !cached && cwd !== undefined && (this.#probeOptions !== null || this.#restored?.sessionOptions)) {
      throw new Error(`${this.#name}'s session options for this folder cannot be read while idle.`)
    }
    if (!cached) this.#refuseWhileSignedOut()
    if (idle || this.#health.state !== 'ready' && restored) {
      let options = [...(cached ?? [])]
      const entries = Object.entries(values ?? {}).sort(([a], [b]) => rankOptionId(a) - rankOptionId(b))
      for (const [id, value] of entries) {
        const option = findOption(options, id)
        const refusal = option ? refuseOptionValue(option, value) : `no option named ${JSON.stringify(id)}`
        if (!refusal) {
          // `refuseOptionValue` has checked the value against this option's
          // declared type; retain that validated pairing for TypeScript.
          options = options.map((entry) => entry.id === id
            ? { ...entry, currentValue: value } as ConfigOption
            : entry)
          continue
        }
        if (rankOptionId(id) < 2) {
          throw new OptionRefusedError(
            option ? refusal : `${this.#name} has no session option named ${JSON.stringify(id)}.`,
            id,
            value,
            !option,
          )
        }
      }
      return this.#recommendOptions(options, cwd)
    }
    // The shared draft, open, opening or cached, belongs to another folder:
    // read this one on a probe of its own, and leave the draft where it is.
    // Its sticky picks are that folder's, so only the picks asked for here
    // are applied (#2323).
    if (elsewhere(this.#probe?.settings().cwd ?? (this.#opening ? this.#openingAt : this.#probeOptionsAt))) {
      const asked = Object.keys(values ?? {}).length > 0
      const known = asked ? undefined : this.#folderOptions.get(where)
      if (known) return this.#recommendOptions(known, cwd)
      // A draft still opening elsewhere settles first, as a reader sharing it
      // would have waited: the runtime is not left mid-open when this answers.
      if (this.#opening) await this.#opening.catch(() => {})
      const read = await this.#freshSessionOptions(cwd, values)
      if (!asked) this.#folderOptions.set(where, read)
      return this.#recommendOptions(read, cwd)
    }
    if (!values || Object.keys(values).length === 0) {
      if (this.#probeOptions && !this.#opening && !this.#probe) return this.#recommendOptions(this.#probeOptions, cwd)
    }
    return this.#useProbe(cwd, async (probe) => {
      this.#probeOptions = await this.#draftOptions(probe, { ...this.#draftValues, ...values })
      this.#draftValues = Object.fromEntries(this.#probeOptions
        .filter(option => !option.disabled)
        .map(option => [option.id, option.currentValue]))
      return this.#recommendOptions(this.#probeOptions, cwd)
    })
  }

  async #draftOptions(probe: AcpSession, values?: Readonly<Record<string, OptionValue>>): Promise<readonly ConfigOption[]> {
    // Draft picks are applied to the probe for real: session/set_* is free of
    // token spend, and only the agent knows which options a pick reveals —
    // choosing a model family may declare that family's effort and thinking
    // controls, which a local overlay could never know about. Model and mode
    // go first, because they decide what else exists.
    const entries = Object.entries(values ?? {}).sort(
      ([a], [b]) => rankOptionId(a) - rankOptionId(b),
    )
    for (const [id, value] of entries) {
      const option = findOption(probe.options(), id)
      // Which picks may fail the call is the difference between identity and
      // dimension. A mode or a model that the agent will not take is the
      // caller's question answered wrongly — say so. A dimension is a
      // standing preference that the model just chosen may have no use for:
      // Cursor's Gemini families cannot think, so a stored `thinking: true`
      // arrives here undeclared or refused every time that model is picked.
      // Throwing on it used to take the model change down with it, which is
      // how choosing a model became impossible. It is dropped instead, and
      // the caller reads what actually landed off the returned list.
      const refusal = option ? refuseOptionValue(option, value) : `no option named ${JSON.stringify(id)}`
      if (!refusal) {
        if (option && option.currentValue !== value) {
          const had = new Set(probe.controlIds()), was = option.currentValue
          await probe.setOption(id, value)
          if (this.#keptProbes.has(probe.id)) {
            const picks = this.#probePicks.get(probe.id) ?? []
            picks.push({ id, was, shown: probe.controlIds().filter(one => !had.has(one)) })
            this.#probePicks.set(probe.id, picks)
          }
        }
        continue
      }
      if (rankOptionId(id) < 2) {
        throw new OptionRefusedError(
          option ? refusal : `${this.#name} has no session option named ${JSON.stringify(id)}.`,
          id,
          value,
          !option,
        )
      }
      this.#config.logger?.debug?.('draft pick dropped', { option: id, reason: refusal })
    }
    return probe.options()
  }

  /**
   * Catalogue readers and nearby picks share one silent draft session.
   * A short quiet interval reaps it; declarations remain cached.
   */
  async #useProbe<T>(cwd: string | undefined, read: (probe: AcpSession) => Promise<T>): Promise<T> {
    while (this.#probe && this.#closing.has(this.#probe.id)) await this.#closing.get(this.#probe.id)
    if (this.#probe) this.#cancelReadRest(this.#probe.id)
    this.#optionReads++
    try { return await read(await this.#openProbe(cwd)) } finally {
      this.#optionReads--
      if (this.#optionReads === 0 && this.#probe) this.#restReadLater(this.#probe)
      await this.#restSharedIfUnused()
    }
  }

  async #openProbe(cwd?: string): Promise<AcpSession> {
    if (this.#probe) return this.#probe
    // The *opening* is what is shared, not just the opened session. Two
    // callers on the same tick — the composer asking what a draft would
    // start with, Settings asking the same question — both find `#probe`
    // null and both open one. Only the last is remembered as the probe; the
    // others stay registered, unprompted and unnameable, and the agent lists
    // them forever as "Untitled session".
    if (!this.#opening) this.#openingAt = cwd ?? homedir()
    this.#opening ??= this.#startProbe(cwd)
    try {
      return await this.#opening
    } catch (error) {
      // A failed open is not a cached answer: the next caller may succeed.
      this.#opening = null
      throw error
    } finally {
      // The probe is retained separately; this promise represents only work
      // still opening it, so an idle stop can distinguish the two.
      this.#opening = null
    }
  }

  async #startProbe(cwd?: string): Promise<AcpSession> {
    // Named no folder, the draft is opened in the user's own. ACP opens no
    // session without one, and this process's working directory is no answer:
    // it is `/` when the app is started from Finder and the checkout under
    // `pnpm dev`, so what a draft offered depended on how the app was launched. The
    // home folder is the same however it was, and holds the agent's own
    // settings, which are what a conversation has before a folder is chosen.
    const where = cwd ?? homedir()
    this.#refuseWhileSignedOut()
    // Retry closed probes left by a transient deletion failure, including ids
    // restored from disk. Deletion is idempotent; live handles are excluded.
    if (this.#canDelete) {
      for (const id of this.#storedProbeIds) await this.#eraseProbe(id)
    }
    // Without deletion or a spare, nothing is awaited: an extra turn of the event
    // loop here would let a conversation opened on the same tick overtake the probe.
    // A kept probe says what its stored session runs, so what a new one would
    // start with is taken from the day it was new (`KeptProbe`).
    const { probe, opened, isNew } = await this.#openKeptProbe(where)
    // Registered so the agent's follow-up notifications (an agent may
    // re-declare its options after set_model) reach it — but silent, and
    // hidden from every listing.
    this.#sessions.set(probe.id, probe)
    this.#probe = probe
    this.#probeId = probe.id
    this.#probeOptions = probe.options()
    this.#probeOptionsAt = where
    if (!isNew && where === homedir()) this.#catalogDefault ??= this.#folderDefaultModels.get(where) ?? null
    this.#learnCatalog(opened, where === homedir() && isNew)
    return probe
  }

  /**
   * The draft probe a quiet interval closed, opened again instead of
   * opening another. An agent that keeps its conversations lists every
   * session it was ever given, so a probe per interval was a new "Untitled
   * session" in its own history each time; one identity, reused, is one row.
   * Only an agent that can reopen a stored session takes part, and one that
   * has forgotten the id simply gets a new session.
   */
  #spareProbe(cwd: string): SessionId | null {
    const capabilities = this.#initialized?.agentCapabilities
    if (!this.#keepsProbes || !capabilities?.loadSession && !capabilities?.sessionCapabilities?.resume) return null
    // Only under the folder it was opened in: the agent keeps that with the session.
    return [...this.#keptProbes].reverse().find(([id, kept]) =>
      kept.cwd === cwd && this.#keptStands(kept) && !this.#sessions.has(id) && !this.#closing.has(id) && !this.#reopening.has(id))?.[0] ?? null
  }

  /** Whether what a kept probe was first given is still what a new conversation starts with, as far as anyone can tell. */
  #keptStands(kept: KeptProbe): boolean {
    return kept.build === this.#build && kept.at >= this.#readAgainSince && Date.now() - kept.at < KEPT_PROBE_MS
  }

  /** A probe cannot be thrown away: the agent stores it and offers no way to delete it, or cannot even close it. */
  get #keepsProbes(): boolean {
    return !this.#canDelete && (this.info.capabilities.resume || this.info.capabilities.listHistory ||
      !this.#initialized?.agentCapabilities?.sessionCapabilities?.close)
  }

  /** Kept probes open in the agent's shared process now. */
  get #heldProbes(): number {
    return [...this.#sessions.keys()].filter(id => this.#keptProbes.has(id) && this.connectionFor(id) === this.#connection).length
  }

  /** A probe this process closed can be opened in it again. Without a close the process still has it, and may refuse. */
  get #canReopenProbes(): boolean {
    const capabilities = this.#initialized?.agentCapabilities
    return Boolean(capabilities?.sessionCapabilities?.close && (capabilities.loadSession || capabilities.sessionCapabilities.resume))
  }

  get #build(): string | null {
    return this.#initialized?.agentInfo?.version ?? null
  }

  forgetNewSessionDefaults(): void {
    this.#readAgainSince = Date.now()
    this.#forgetRefusal()
  }

  async #reopenSpareProbe(spare: SessionId, cwd: string): Promise<AcpNewSessionResult | null> {
    const verb = this.#initialized?.agentCapabilities?.loadSession ? 'session/load' : 'session/resume'
    try {
      const reopened = await this.#openWithTools<AcpNewSessionResult>(verb, { sessionId: String(spare), cwd }, undefined, true)
      // A resume may answer with less than a new session does; what the probe declared when it opened stands where it says nothing.
      return { ...this.#declaredByProbe.get(spare), ...reopened, sessionId: String(spare) }
    } catch (error) {
      this.#config.logger?.debug?.('a spare probe could not be reopened', { error: describeAcp(error) })
      // A spare the agent no longer knows is not kept for ever.
      this.#sessionConnections.delete(spare)
      this.#retireProbe(spare)
      return null
    }
  }

  #probe: AcpSession | null = null
  #probeId: SessionId | null = null
  /** Option probes in this helper generation, including agents with no stored history. */
  readonly #optionProbeIds = new Set<SessionId>()
  /**
   * Probes an agent without deletion keeps for good, so each is opened again instead of opening one more: one for a
   * folder, and a second where the draft and a check ask at the same moment. Kept over restarts of the desk too.
   */
  readonly #keptProbes = new Map<SessionId, KeptProbe>()
  /** What was picked on a kept probe and not yet taken back, newest last: the value before, and the controls it showed. */
  readonly #probePicks = new Map<SessionId, { readonly id: string; readonly was: OptionValue; readonly shown: readonly string[] }[]>()
  /** Kept probes a check has open now, by folder. The draft's own is `#probe`. */
  readonly #checkProbes = new Map<string, AcpSession>()
  /** Checks of one folder take turns on its probe. */
  readonly #checkTurns = new Map<string, Promise<unknown>>()
  /** Nothing read before this moment says what a new conversation would start with. */
  #readAgainSince = 0
  readonly #declaredByProbe = new Map<SessionId, AcpNewSessionResult>()
  /** Only agents that keep conversations can leave a probe in durable history. */
  readonly #storedProbeIds = new Set<SessionId>()
  #rememberProbe(id: SessionId, kept?: KeptProbe): void {
    this.#optionProbeIds.add(id)
    if (kept && this.#keepsProbes) {
      for (const [old, one] of this.#keptProbes) if (one.cwd === kept.cwd && !this.#keptStands(one)) this.#keptProbes.delete(old)
      this.#keptProbes.set(id, kept)
    }
    if (!this.info.capabilities.resume && !this.info.capabilities.listHistory) return
    if (this.#keptProbes.has(id)) this.#writeKeptProbes()
    if (this.#storedProbeIds.has(id)) return
    this.#storedProbeIds.add(id)
    const file = this.#config.probeSessionsFile
    if (file) {
      mkdirSync(dirname(file), { recursive: true })
      // Append before applying picks: a refused read still created a draft.
      // JSON lines also preserve opaque ids containing whitespace or newlines.
      appendFileSync(file, `${JSON.stringify(String(id))}\n`, { mode: 0o600 })
    }
  }
  #retireProbe(id: SessionId): void {
    this.#optionProbeIds.delete(id)
    if (this.#keptProbes.delete(id)) this.#writeKeptProbes()
    this.#declaredByProbe.delete(id)
    this.#probePicks.delete(id)
    if (this.#probeId === id) {
      this.#probe = null
      this.#probeId = null
    }
    if (this.#storedProbeIds.delete(id) && this.#config.probeSessionsFile) {
      writeFileSync(this.#config.probeSessionsFile,
        [...this.#storedProbeIds].map((one) => `${JSON.stringify(String(one))}\n`).join(''), { mode: 0o600 })
    }
  }
  /** The desk works without this record; it only asks an agent for a new probe it did not need. */
  #writeKeptProbes(): void {
    if (!this.#config.probeSessionsFile) return
    try { writeKeptProbes(this.#config.probeSessionsFile, this.#keptProbes) } catch (error) {
      this.#config.logger?.debug?.('the kept probes could not be written', { agent: this.#config.id, error: String(error) })
    }
  }
  #optionReads = 0
  #isProbe(id: SessionId): boolean {
    return this.#optionProbeIds.has(id) || this.#storedProbeIds.has(id)
  }
  /** The probe being opened right now, so concurrent askers share one. */
  #opening: Promise<AcpSession> | null = null
  /** The folder `#opening` is opening in. */
  #openingAt: string | null = null
  /** Last options from the draft probe; a picker can keep working while stopped. */
  #probeOptions: readonly ConfigOption[] | null = null
  /**
   * The folder `#probeOptions` were declared in. An agent reads its own
   * configuration per folder, so a project's new-session defaults can name
   * another model than the home folder's do (#2323).
   */
  #probeOptionsAt: string | null = null
  /** Defaults read on a one-off probe in a folder other than the shared draft's, by folder. */
  #folderOptions = new Map<string, readonly ConfigOption[]>()
  /** Untouched session defaults, separate from the shared draft's changing picks. */
  readonly #folderDefaultModels = new Map<string, string | null>()
  #draftValues: Readonly<Record<string, OptionValue>> = {}
  #idleInfo: RuntimeInfo | null = null
  #restored: RuntimeObservations | null = null
  #lastAccount: AccountStatus | null = null
  #accountRead = 0
  #publishedAccountRead = 0
  /** Invalidates observations begun before a desk sign-out. */
  #authGeneration: AuthWorld = {}
  #authObservationClock = 0
  #acceptedAuthObservation = 0
  #deferredAuthObservations = new Map<AuthWorld, AuthReceipts>()

  #currentAuthWorld(world: AuthWorld | undefined): boolean {
    return world !== undefined && canonicalAuthWorld(world) === canonicalAuthWorld(this.#authGeneration)
  }

  // Only pending logout barriers can still disappear. A settled successful
  // logout has no previous link, so observations behind it are discarded.
  #authWorldReachable(world: AuthWorld): boolean {
    const target = canonicalAuthWorld(world)
    let current = canonicalAuthWorld(this.#authGeneration)
    for (;;) {
      if (current === target) return true
      if (!current.pending || !current.previous) return false
      current = canonicalAuthWorld(current.previous)
    }
  }

  #observeAuth(world: AuthWorld | undefined, observation: SignInObservation, kind: AuthReceipt['kind'], process?: number): void {
    if (!world) return
    const receipt: AuthReceipt = { observation, kind, sequence: ++this.#authObservationClock, process }
    if (this.#currentAuthWorld(world) && !canonicalAuthWorld(world).pending) this.#applyAuthObservation(receipt, kind === 'cli')
    else if (this.#authWorldReachable(world)) {
      const canonical = canonicalAuthWorld(world)
      const receipts = this.#deferredAuthObservations.get(canonical) ?? {}
      receipts[kind === 'open' ? 'open' : process === undefined ? 'strong' : 'strongAcp'] = receipt
      this.#deferredAuthObservations.set(canonical, receipts)
    }
  }

  #applyAuthObservation(receipt: AuthReceipt, silent = false): void {
    if ((receipt.process !== undefined && receipt.process !== this.#controlProcessGeneration) || receipt.sequence <= this.#acceptedAuthObservation) return
    // An open alone cannot lift a signed-out identity record, even when the
    // reply was held behind a logout that subsequently failed.
    if (receipt.kind === 'open' && this.#config.identityIsStatus && this.#signIn.state === 'required' && this.#signIn.signedOut) return
    // The desk's own question, refused after the desk's own sign-out, tells nothing the sign-out did not. The agent is
    // left alone from here (`awaitsSignIn`), while the sentence stays and the agent's record can still lift it.
    if (receipt.kind === 'probe' && this.#signIn.state === 'required' && this.#signIn.signedOut) {
      this.#acceptedAuthObservation = receipt.sequence
      if (this.#refused) return
      this.#refused = true
      // Announced, so that the desk keeps the refusal across a restart.
      this.emit({ type: 'account/changed', runtime: runtimeId(this.#config.id) })
      return
    }
    this.#noteSignIn(receipt.observation, receipt.sequence, silent ? 'silent' : undefined)
  }

  // Admission and deferred settlement both require the same live control
  // process. Accepted history survives a reload; a reply only held by a
  // pending logout does not become history after that process retires.
  #observeAuthMode(world: AuthWorld, receipt: AuthModeReceipt): boolean {
    if ((receipt.process !== undefined && receipt.process !== this.#controlProcessGeneration) || receipt.ordinal <= this.#acceptedModeOperation) return false
    if (this.#currentAuthWorld(world) && !canonicalAuthWorld(world).pending) {
      this.#applyAuthMode(receipt)
      return true
    }
    if (!this.#authWorldReachable(world)) return false
    const canonical = canonicalAuthWorld(world)
    const group = this.#deferredAuthObservations.get(canonical) ?? {}
    const key = receipt.process === undefined ? 'hostMode' : 'mode'
    if (group[key] && receipt.ordinal <= group[key]!.ordinal) return false
    group[key] = receipt
    this.#deferredAuthObservations.set(canonical, group)
    return true
  }

  #applyAuthMode(receipt: AuthModeReceipt): void {
    if ((receipt.process !== undefined && receipt.process !== this.#controlProcessGeneration) || receipt.ordinal <= this.#acceptedModeOperation) return
    this.#acceptedModeOperation = receipt.ordinal
    this.#keyTold = receipt.mode === 'key'
  }

  #settleAuthObservations(): void {
    let latestMode: AuthModeReceipt | undefined
    let latest: AuthReceipt | undefined
    const pending = new Map<AuthWorld, AuthReceipts>()
    for (const [world, receipts] of this.#deferredAuthObservations) {
      for (const mode of [receipts.mode, receipts.hostMode]) {
        if (!mode || mode.ordinal <= this.#acceptedModeOperation || (mode.process !== undefined && mode.process !== this.#controlProcessGeneration)) continue
        if (this.#currentAuthWorld(world) && !canonicalAuthWorld(world).pending) {
          if (!latestMode || mode.ordinal > latestMode.ordinal) latestMode = mode
        } else if (this.#authWorldReachable(world)) {
          const canonical = canonicalAuthWorld(world)
          const group = pending.get(canonical) ?? {}
          const key = mode.process === undefined ? 'hostMode' : 'mode'
          if (!group[key] || mode.ordinal > group[key]!.ordinal) group[key] = mode
          pending.set(canonical, group)
        }
      }
      for (const receipt of [receipts.open, receipts.strong, receipts.strongAcp]) {
        if (!receipt || (receipt.process !== undefined && receipt.process !== this.#controlProcessGeneration) || receipt.sequence <= this.#acceptedAuthObservation) continue
        if (this.#currentAuthWorld(world) && !canonicalAuthWorld(world).pending) {
          const blockedOpen = receipt.kind === 'open' && this.#config.identityIsStatus && this.#signIn.state === 'required' && this.#signIn.signedOut
          if (!blockedOpen && (!latest || receipt.sequence > latest.sequence)) latest = receipt
        } else if (this.#authWorldReachable(world)) {
          const canonical = canonicalAuthWorld(world)
          const group = pending.get(canonical) ?? {}
          const key = receipt.kind === 'open' ? 'open' : receipt.process === undefined ? 'strong' : 'strongAcp'
          if (!group[key] || receipt.sequence > group[key]!.sequence) group[key] = receipt
          pending.set(canonical, group)
        }
      }
    }
    this.#deferredAuthObservations = pending
    if (latest) this.#applyAuthObservation(latest)
    if (latestMode) this.#applyAuthMode(latestMode)
  }

  // ACP has neither an archive nor a naming verb, even before negotiation.
  historyAuthorityKnown(): boolean { return true }

  observations(): RuntimeObservations {
    // The host keeps one unscoped answer for new-session defaults; another
    // folder's would be handed out for home.
    const options = (this.#probe?.settings().cwd ?? this.#probeOptionsAt ?? homedir()) === homedir()
      ? this.#probe?.options() ?? this.#probeOptions
      : null
    return {
      ...(this.#catalogKnown ? { models: this.#catalog } : {}),
      ...(options ? { sessionOptions: options } : {}),
      ...(this.#commandsKnown ? { commands: this.#commands.map(command => ({ name: command.name, description: command.description?.trim() ?? '', enabled: true, toggleable: false })) } : {}),
      ...(this.#lastAccount ? { account: this.#lastAccount } : {}),
      ...(this.launchedVersion ? { launchedVersion: this.launchedVersion } : {}),
      info: { version: this.info.version, capabilities: this.info.capabilities },
      signInRefused: this.#refused,
    }
  }

  /**
   * New-session defaults are answerable while idle only for the folder a
   * cached answer was read in: restored ones are the home folder's, and the
   * last probe's are its own folder's. Any other folder starts the agent and
   * probes there.
   */
  canReadWhileIdle(read: IdleRuntimeRead): boolean {
    if (read.method !== 'defaultSessionOptions') return true
    const where = read.cwd ?? homedir()
    if (this.#folderOptions.has(where)) return true
    if (this.#probeOptions !== null) return (this.#probeOptionsAt ?? homedir()) === where
    return this.#restored?.sessionOptions === undefined || where === homedir()
  }

  restoreObservations(observations: RuntimeObservations): void {
    if (this.#health.state !== 'idle') return
    this.#restored = observations
    this.#refused = observations.signInRefused === true
    this.#idleInfo = { ...this.info, ...observations.info }
  }
  /** The process that runs now was started while the agent's last answer was that it needs a sign-in. */
  #startedSignedOut = false

  /**
   * Whether the agent's last answer about a sign-in was a refusal: the one thing kept across a restart of the desk. An
   * empty account is no refusal, since some agents open conversations with nobody signed in.
   */
  #refused = false

  /** How many reads now under way are for a conversation somebody is starting. */
  #startsAsked = 0

  /** Started for a sign-in or a message of the person's own, which has not been answered yet: nothing is asked beside it. */
  get #waitsForSignIn(): boolean {
    return this.#startedSignedOut && this.#signIn.state === 'unknown'
  }

  /**
   * `AgentRuntime.awaitsSignIn`. A refusal kept from before the desk restarted counts too, except where a command can say
   * who is signed in: that one is asked instead, and shows nobody a page.
   */
  awaitsSignIn(): boolean {
    // Where a record says who is signed in, the desk's own sign-out is no refusal: the agent may open conversations still,
    // until it has refused one.
    if (this.#signIn.state === 'required') return this.#refused || !(this.#signIn.signedOut && this.#config.identityIsStatus)
    if (this.#signIn.state === 'observed' || this.#health.state === 'ready' || this.#health.state === 'starting' || this.#accountConfig?.status) return false
    return this.#refused
  }

  /** A read nobody signed in for is answered with what the agent said last, not asked again. */
  #refuseWhileSignedOut(): void {
    if (this.#startsAsked > 0 || !this.awaitsSignIn()) return
    const said = this.#signIn.state === 'required' ? this.#signIn.message : (this.#lastAccount ?? this.#restored?.account)?.refusal
    throw asSignInRefusal(new AcpError(said ?? `${this.#name} needs you to sign in.`))
  }

  /** The person asked again, or gave it a key: what it refused before is asked anew. */
  #forgetRefusal(): void {
    this.#refused = false
    if (this.#signIn.state === 'required') this.#signIn = { state: 'unknown' }
    if (this.#lastAccount?.refusal === undefined) return
    const { refusal: _said, ...account } = this.#lastAccount
    this.#lastAccount = account
  }

  /** What the agent's answers showed about its sign-in; see `SignInObservation`. */
  #signIn: SignInObservation = { state: 'unknown' }
  #logoutRollbacks = new Set<LogoutRollback>()
  /** Sign-outs whose command is still running: until it ends, the agent's record still names who is being signed out. */
  #signingOut = 0
  /** Identity at sign-out; null is proven absent, undefined means the read failed. */
  #signedOutIdentity: IdentityStatusRead = null
  /** Every refusal counts, even when its unchanged message needs no notification. */
  #refusalGeneration = 0
  #statusObservation = -1
  /** Last complete history answer; sidebar reads must not wake an idle helper. */
  #historyCache: Page<SessionSummary> | null = null
  /** The agent's models as last declared, for the settings catalogue. */
  #catalog: readonly ModelInfo[] = []
  /**
   * Whether the agent has declared its models at all, which an empty
   * `#catalog` cannot say: it is empty both before anything was learned and
   * after an agent answered that it offers none. Kept, like `#catalog`, across
   * a restart — the old process's answer is still the last one given.
   */
  #catalogKnown = false
  /** When a conversation opened only to read the catalogue last failed slowly: for `NO_MODELS_FRESH_MS` it is not opened again. */
  #catalogRefusedAt: number | null = null
  /** The model the agent chose for itself, before any draft pick moved it. */
  #catalogDefault: string | null = null
  /**
   * Whether the last conversation the agent was asked to open — a draft probe
   * or a real one — was refused because it has no models to offer
   * (`isNoModelsRefusal`), and when. Read out as `RuntimeInfo.modelsUnavailable`
   * for `NO_MODELS_FRESH_MS`; cleared by the next open that succeeds and by a
   * new process.
   */
  #noModelsAt: number | null = null
  #noModelsExpiry: ReturnType<typeof setTimeout> | null = null
  /** Whether the catalogue has been handed out, which is what makes a later change news. */
  #catalogRead = false
  /** The commands the agent last declared — its skills, in ACP's vocabulary. */
  #commands: readonly AcpAvailableCommand[] = []
  #commandsKnown = false
  readonly #commandsWaiting: (() => void)[] = []

  /** Resolves on the first declaration, or after a moment if none comes. */
  async #firstCommands(ms = 1_000): Promise<void> {
    if (this.#commands.length > 0) return
    await new Promise<void>((resolve) => {
      // Never unref'd: this timer is the promise's only guaranteed resolver,
      // and an awaited promise whose sole resolver does not hold the event
      // loop is a promise the loop can abandon — which Node 22 does, taking
      // the whole caller down as "still pending but the loop has resolved".
      // Bounded at a second, it can only ever delay an exit, not prevent one.
      const timer = setTimeout(resolve, ms)
      this.#commandsWaiting.push(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  /**
   * The open's `_meta` with the desk's standing instruction added under the
   * `harnessdesk` key, when there is one — beside whatever else the caller
   * put there, never in place of it. Sent whether or not the bridge declared
   * it can use it: `_meta` is the slot an agent may ignore.
   */
  #briefed(params: Record<string, unknown>): { _meta?: Record<string, unknown> } {
    const text = this.#config.instructions?.().trim() ?? ''
    if (text === '') return {}
    const meta = (params['_meta'] ?? {}) as Record<string, unknown>
    const ours = (meta['harnessdesk'] ?? {}) as Record<string, unknown>
    return { _meta: { ...meta, harnessdesk: { ...ours, [ACP_INSTRUCTIONS_CAPABILITY]: text } } }
  }

  /**
   * `session/new` or `session/load`, with the tool bridge offered unless this
   * agent has already refused it. A refusal is not a failure: retry once
   * without the bridge, remember, and log why the plugin tools are absent.
   */
  #sessionOpens = 0

  async #openWithTools<T extends object>(
    method: 'session/new' | 'session/load' | 'session/resume' | 'session/fork',
    params: Record<string, unknown>,
    attachments?: SessionAttachments,
    probe = false,
    track?: ReopenTrack,
    folder?: SessionReopenFolder,
  ): Promise<T> {
    const authGeneration = this.#authGeneration
    // An agent that takes folders is told its list at every open, the helper's own included: it holds none an open does not
    // name (`#additionalDirectories`), and a probe is a session that holds none.
    if (this.info.capabilities.workspaceRoots && params.additionalDirectories === undefined) params = { ...params, additionalDirectories: [] }
    if (!probe) this.#sessionOpens++
    try {
      // The startup tool probe is scheduled after the switch; other probes
      // keep their existing path and cannot wait on themselves here.
      const startup = !probe ? this.#startupKeyAuth : null
      if (startup) {
        await startup.settled
        if (this.#disposed || startup.process !== this.#controlProcessGeneration) {
          throw new Error('The agent stopped or restarted before the conversation could open.')
        }
      }
      return await this.#openSessionWithTools<T>(method, params, attachments, authGeneration, track, folder, probe)
    } finally {
      if (!probe) this.#sessionOpens--
    }
  }

  async #openSessionWithTools<T extends object>(
    method: 'session/new' | 'session/load' | 'session/resume' | 'session/fork',
    params: Record<string, unknown>,
    attachments?: SessionAttachments,
    authGeneration = this.#authGeneration,
    track?: ReopenTrack,
    folder?: SessionReopenFolder,
    probe = false,
  ): Promise<T> {
    // A probe nobody is starting a conversation for is the desk's own question.
    const refusalKind = probe && this.#startsAsked === 0 ? 'probe' : 'refusal'
    const existingId = typeof params['sessionId'] === 'string' ? makeSessionId(params['sessionId']) : undefined
    const canOpen = () => !track?.abandoned && (track?.isCurrent?.() ?? true) && (!existingId || !this.#deleting.has(existingId))
    if (!canOpen()) throw new Error('The reopen was given up.')
    const caller = randomUUID()
    const steeringCaller = randomUUID()
    // A fork refers to live state in its source's process. It inherits that
    // process environment; another worker need not know the source id.
    const forking = method === 'session/fork'
    // A probe is never prompted, so it runs no git, and the agent already running answers it: a process of its own would
    // be one more start of the agent for each question. Only a few that cannot be closed are left with that process.
    const alone = !this.#initialized?.agentCapabilities?.sessionCapabilities?.close && !this.#config.sharedSessionProcess &&
      !(probe && this.#keepsProbes && this.#heldProbes < HELD_PROBES_MAX)
    const steering = !forking && !probe && typeof params['cwd'] === 'string' ? await this.#config.gitEnvironment?.(params['cwd'], steeringCaller, this.#programEnvironment(this.#launch)['PATH']) : undefined
    if (!canOpen()) throw new Error('The reopen was given up.')
    this.assertTransportCurrent()
    let connection = forking ? this.connectionFor(makeSessionId(params['sessionId'] as string)) : this.#connection
    let ownsWorker = false
    if (!forking && (steering || alone)) {
      ownsWorker = true
      if (this.#disposed) throw shutDown(this.#name)
      connection = this.#makeConnection(true)
      if (track) track.connection = connection
      if (this.#launch && !('blocked' in this.#launch)) {
        connection.withCommand(this.#launch.command, this.#launch.args, this.#launch.cwd)
      }
      if (steering) connection.withEnv(steering)
      this.#workers.add(connection)
      try {
        if (!(await connection.start()) || this.#disposed) throw shutDown(this.#name)
        if (!canOpen()) throw new Error('The reopen was given up.')
        await this.#initializeConnection(connection)
        if (!canOpen()) throw new Error('The reopen was given up.')
      } catch (error) {
        await this.#stopWorker(connection)
        throw error
      }
    }
    if (track) { track.connection = connection; this.#trackOwnedReplay(track) }
    if (!forking && existingId) this.#bindSessionConnection(existingId, connection)
    let opened = false
    const servers = this.#toolServerRefused ? [] : mcpServersOf(this.#config, caller)
    // The token's runtime is known now; its session only once the open answers.
    if (steering || servers.length > 0) this.#config.toolServer?.onOpen?.(caller)
    // Stage the bridge on this response. A successful caller publishes it
    // only after validating the open and knowing the exact session handle.
    const claim = (result: T, acceptedTools = true): T => {
      if (!canOpen()) {
        if (track?.owner) throw new Error('The reopen was given up.')
        // A late stop/reopen answer is only for disposing the connection
        // or closing the session it left behind on a shared connection.
        return result
      }
      const sessionId = (result as { sessionId?: unknown }).sessionId ?? params['sessionId']
      if (steering && typeof sessionId === 'string') this.#config.onGitSession?.(steeringCaller, sessionId)
      if (typeof sessionId === 'string') this.#bindSessionConnection(makeSessionId(sessionId), connection)
      opened = true
      if (acceptedTools && servers.length > 0) {
        this.#openedBridgeTokens.set(result, caller)
      }
      return this.#opened(result, authGeneration)
    }
    // The prepared attachment input rides beside `#briefed`'s instruction,
    // under the very same `_meta.harnessdesk` key each merges into in turn —
    // applied last, so it can see (and never clobber) what `#briefed` put there.
    const extend = (p: Record<string, unknown>): Record<string, unknown> => {
      const briefed = { ...p, ...this.#briefed(p) }
      return { ...briefed, ...attachmentsMeta(briefed, attachments) }
    }
    const request = async (mcpServers: typeof servers): Promise<T> => {
      // A worker can take time to initialize, and a peer may ask us to retry without tools.
      if (folder) await folder.verify()
      if (!canOpen()) throw new Error('The reopen was given up.')
      this.assertTransportCurrent()
      if (track) { track.effectStarted = true; track.refused = false }
      try {
        return await connection.request<T>(method, extend({ ...params, mcpServers }))
      } catch (error) {
        // Only the agent's own reply carries a code; a timeout or a lost connection says nothing about the open.
        if (track && error instanceof AcpError && error.code !== undefined) track.refused = true
        if (method === 'session/new' && error instanceof AcpError && error.code === -32601) {
          throw refusedToOpen(new AcpError(`${this.#name} is missing the ACP session/new method. Select an ACP agent version that can open conversations.`, error.code))
        }
        // An empty or unready model catalogue is the account's state, said in product words with a code a
        // surface can act on; the agent's own "Internal error" is read, never shown.
        if (method === 'session/new' && isNoModelsRefusal(error)) {
          this.#config.logger?.info?.('the agent has no models available', { agent: this.#config.id, error: describeAcp(error) })
          this.#noteNoModels(true)
          throw refusedToOpen(new NoModelsAvailableError(this.#name))
        }
        throw method === 'session/new' ? refusedToOpen(error) : error
      }
    }
    // The peer can persist a fork before answering; its worker must outlive
    // the source handle until claim registers the new branch (or open fails).
    if (forking) this.#pendingForks.set(connection, (this.#pendingForks.get(connection) ?? 0) + 1)
    try {
      if (!canOpen()) throw new Error('The reopen was given up.')
      const result = await request(servers)
      if (method === 'session/new') this.#noteNoModels(false)
      return claim(result)
    } catch (error) {
      // A retired open no longer owns capability or authentication observations,
      // and must not start the fallback request.
      if (!canOpen()) throw new Error('The reopen was given up.')
      const message = describeAcp(error)
      // The tool-server refusal is answered first, by a retry without the
      // server; only a failure that is not that refusal is read for what
      // it says about the sign-in, so neither classification can hide the
      // other.
      if (servers.length === 0 || !REFUSES_TOOL_SERVER.test(message)) {
        throw this.#sayAuth(error, authGeneration, refusalKind)
      }
      // Two opens can race into the same refusal — the eager probe and the
      // first real session — and the flag flips once, so the announcement
      // happens once: a second "info changed" for the same fact is noise.
      if (!this.#toolServerRefused) {
        this.#toolServerRefused = true
        this.#refusedBy = this.#initialized?.agentInfo?.version
        this.#config.logger?.info?.('agent does not accept an MCP tool server; HarnessDesk plugin tools are unavailable to it', {
          agent: this.#config.id,
          reason: message,
        })
        // `pluginTools` was true until this moment, and the window has been
        // saying so. Say otherwise now, or the badge stays wrong until some
        // unrelated refresh happens to correct it.
        for (const listener of this.#infoListeners) listener()
      }
      try {
        if (!canOpen()) throw new Error('The reopen was given up.')
        const result = await request([])
        if (method === 'session/new') this.#noteNoModels(false)
        return claim(result, false)
      } catch (again) {
        if (!canOpen()) throw new Error('The reopen was given up.')
        throw this.#sayAuth(again, authGeneration, refusalKind)
      }
    } finally {
      if (forking) {
        const remaining = this.#pendingForks.get(connection)! - 1
        if (remaining > 0) this.#pendingForks.set(connection, remaining)
        else this.#pendingForks.delete(connection)
        if (connection !== this.#connection && remaining === 0 && ![...this.#sessionConnections.values()].includes(connection)) {
          await this.#stopWorker(connection)
        }
      }
      if (!opened && ownsWorker) {
        if (!forking && existingId && this.#sessionConnections.get(existingId) === connection) {
          this.#sessionConnections.delete(existingId)
        }
        // A worker whose folder failed verification never owned the session.
        // Stopping it must not retire the caller or replace its folder refusal.
        if (track?.connection === connection && !track.effectStarted) {
          delete track.connection
          if (track.id && track.owner) this.#resumeEventFence.forget(track.id, track.owner)
        }
        await this.#stopWorker(connection)
      }
    }
  }

  /** Notes whether the agent has models to open a conversation on, telling the window when that changes. */
  #noteNoModels(none: boolean): void {
    if (this.#noModelsExpiry) clearTimeout(this.#noModelsExpiry)
    this.#noModelsExpiry = null
    const was = this.#noModelsAt !== null
    this.#noModelsAt = none ? Date.now() : null
    if (none) {
      // The claim ages out on its own: the window hears when it stops, as it heard when it started.
      this.#noModelsExpiry = setTimeout(() => {
        this.#noModelsExpiry = null
        this.#noModelsAt = null
        for (const listener of this.#infoListeners) listener()
      }, NO_MODELS_FRESH_MS)
      this.#noModelsExpiry.unref?.()
    }
    if (was === none) return
    for (const listener of this.#infoListeners) listener()
  }

  /** Record a session open when it can establish sign-in. */
  #opened<T>(result: T, authGeneration: AuthWorld): T {
    // A probe or session may open without authenticating (including in a
    // fresh helper). When the agent's record is the status, opening alone
    // cannot undo our sign-out while that record still names the old account.
    // A changed record or an explicit successful login can lift it instead.
    this.#observeAuth(authGeneration, { state: 'observed' }, 'open')
    return result
  }

  /** A failed open, noted and marked when it was for want of a sign-in; any other comes back as it was. */
  #sayAuth(error: unknown, authGeneration: AuthWorld, kind: 'probe' | 'refusal'): unknown {
    if (!isAuthRefusal(error)) return error
    this.#observeAuth(authGeneration, { state: 'required', message: describeAcp(error) }, kind)
    return asSignInRefusal(error as Error)
  }

  /** An open or prompt the agent refused for want of a sign-in, noted; false for any other failure. */
  refusedForSignIn(error: unknown): boolean {
    if (!isAuthRefusal(error)) return false
    this.#noteSignIn({ state: 'required', message: describeAcp(error) })
    return true
  }

  #noteSignIn(next: SignInObservation, sequence = ++this.#authObservationClock, notification?: 'silent' | 'account-read'): void {
    this.#acceptedAuthObservation = sequence
    if (next.state === 'required') this.#refusalGeneration++
    const before = this.#signIn
    if (before.state === next.state && (next.state !== 'required' || before.state !== 'required' || before.message === next.message)) return
    this.#signIn = next
    this.#refused = next.state === 'required'
    if (next.state === 'required') this.#rememberRecordIdentity(null, firstSentence(next.message))
    // `account` was false until the first observation, and a window may
    // already be drawn from that; and whoever holds the account surface
    // open should hear that the answer changed.
    if (notification !== 'silent') {
      if (before.state === 'unknown') for (const listener of this.#infoListeners) listener()
      this.emit({
        type: 'account/changed', runtime: runtimeId(this.#config.id),
        ...(notification === 'account-read' ? { pendingReadsCurrent: true } : {}),
      })
    }
  }

  /**
   * The desk's own sign-out gives way to the agent's record. Where the record
   * is the status (`identityIsStatus`), the sign-in the agent offers outside
   * the desk shows nowhere but there, and nothing else would say so until a
   * session opened. Only once the sign-out command has ended and the record
   * has changed from the account going out, and never a refusal, which is
   * the agent's own and outranks the record.
   */
  async #liftSignOut(background: boolean): Promise<void> {
    const seen = this.#signIn
    const baseline = this.#signedOutIdentity
    const world = this.#authGeneration
    const [identity, old] = await Promise.all([this.#identityStatus('logout', background), baseline])
    if (this.#signIn !== seen || !this.#currentAuthWorld(world) || this.#signedOutIdentity !== baseline || this.#signingOut > 0) return
    if (identity === undefined) return
    if (identity === null) {
      this.#signedOutIdentity = null
      return
    }
    if (old === undefined) return
    if (old && old.kind === identity.kind && (old.recordKey ?? old.email ?? old.label) === (identity.recordKey ?? identity.email ?? identity.label)) return
    this.#signedOutIdentity = null
    this.#rememberRecordIdentity(accountFromRecord(identity))
    this.#noteSignIn({ state: 'observed' })
  }

  /** A sign-in boundary changes the fallback before its listeners can read an indeterminate record. */
  #rememberRecordIdentity(identity: Account | null, refusal?: string): void {
    if (!this.#config.identityIsStatus) return
    this.#lastAccount = {
      accounts: identity ? [identity] : [],
      signInMethods: this.#lastAccount?.signInMethods ?? [],
      ...(refusal ? { refusal } : {}),
    }
  }

  /** Keep an interactive CLI's observation in step with its account events. */
  #accountEvent(event: AgentEvent): void {
    const generation = event.type === 'account/loginCompleted' && event.loginId ? this.#cliLoginGenerations.get(event.loginId) : undefined
    if (event.type === 'account/loginCompleted' && event.loginId) this.#cliLoginGenerations.delete(event.loginId)
    if (event.type === 'account/loginCompleted' && event.success) {
      // CliAccount emits account/changed immediately after this completion;
      // update first so the listener reads the new identity on that event.
      this.#observeAuth(generation, { state: 'observed' }, 'cli')
    }
    this.emit(event)
  }

  /**
   * The account surface for an agent the desk cannot ask, from what it saw.
   * A stored key already explains a session that opened, so beside one the
   * observation adds nothing; without one it is the only evidence there is.
   * The observation says *that* the agent is signed in, and the agent's own
   * record says who as — read through `resolveIdentity` where the host knows
   * where the agent writes it, "Signed in" where it does not. Only after a
   * session opened: a record on disk is what the agent will try, not proof
   * that it still works, and a refusal outranks it.
   * A refusal is answered with the agent's declared methods, and they are
   * `browser` flows because the desk does now drive ACP's `authenticate`:
   * declaring a method in `initialize` is the agent saying "call
   * `authenticate` with this id", so an offer to press it is the agent's own
   * offer rather than the desk's guess. They were `external` — a sentence
   * and nothing to press — which for Antigravity left no way in at all, its
   * CLI being a different program (#749).
   */
  async #observedAccount(hasKey: boolean, background: boolean): Promise<AccountStatus> {
    const seen = this.#signIn
    if (seen.state !== 'required' && this.#config.identityIsStatus && !hasKey) {
      const record = await this.#identityStatus('account', background)
      // A temporarily unreadable file cannot erase a previously verified
      // provider. A successful read of an empty record can.
      const identity = record === undefined
        ? (this.#lastAccount ?? this.#restored?.account)?.accounts.find(account => account.kind !== 'apiKey' && account.kind !== 'externalKey')
        : record
      if (identity) return { accounts: [accountFromRecord(identity)], signInMethods: [], ...(record === undefined ? { lastKnown: true } : {}) }
      const declared = this.#declaredMethods()
      // This record answers signed out, even after a session opened. No
      // declared ACP method means the sign-in happens outside the desk,
      // rather than that the agent runs without an account.
      return {
        accounts: [],
        ...(record === undefined ? { unchecked: true } : {}),
        signInMethods: declared.length > 0 ? declared : [{
          id: 'external', label: 'Sign in outside HarnessDesk', flow: 'external',
          description: "Sign in using the agent's own application or command line.",
        }],
      }
    }
    if (seen.state === 'observed') {
      // A session may open before a required key is checked on the first prompt.
      if (hasKey || this.#secrets.some(secret => !secret.optional)) return { accounts: [], signInMethods: [] }
      return {
        accounts: [(await this.#identity()) ?? { kind: 'agent', label: 'Signed in', anonymous: true }],
        signInMethods: [],
      }
    }
    if (seen.state === 'required') {
      const said = firstSentence(seen.message)
      return {
        accounts: [],
        signInMethods: this.#declaredMethods(),
        ...(said ? { refusal: said } : {}),
      }
    }
    // Not asked yet. A stored key already answers; so does the absence of
    // one for an agent whose only way in is that key.
    const secrets = this.#secrets
    if (hasKey || secrets.some((secret) => !secret.optional)) return { accounts: [], signInMethods: [] }
    const declared = this.#declaredMethods()
    // An agent that has answered the handshake, declared no way in and takes
    // no key has nothing to check: the empty answer is the agent's own.
    if (this.#initialized !== null && declared.length === 0 && secrets.length === 0 && !this.#account) {
      return { accounts: [], signInMethods: [] }
    }
    // Otherwise the agent has a way in the desk cannot see from here, and
    // only a session will say whether it is signed in — so it is "not checked
    // yet", never "needs no account" (#1759). The record on disk still waits
    // for that session: it is what the agent will try, not proof it works.
    return { accounts: [], signInMethods: declared, unchecked: true }
  }

  /**
   * Who the agent's own record says it is signed in as, or null. A reader
   * that throws is a record the desk could not read, which says nothing
   * about the sign-in — so it is logged, and the observation stands.
   */
  async #identity(): Promise<Account | null> {
    try {
      return (await this.#config.resolveIdentity?.()) ?? null
    } catch (error) {
      this.#config.logger?.warn?.('could not read who the agent is signed in as', {
        agent: this.#config.id,
        error: String(error),
      })
      return null
    }
  }

  /** Unlike a display identity, an unreadable status cannot prove absence. */
  #identityStatus(purpose: 'account' | 'logout' = 'logout', background = false): IdentityStatusRead {
    const unreadable = (error: unknown): undefined => {
      this.#config.logger?.warn?.('could not read who the agent is signed in as', {
        agent: this.#config.id, error: String(error),
      })
      return undefined
    }
    try {
      const value = this.#config.resolveIdentityStatus
        ? this.#config.resolveIdentityStatus(purpose, background)
        : this.#config.resolveIdentity?.()
      return value instanceof Promise ? value.catch(unreadable) : value
    } catch (error) {
      return unreadable(error)
    }
  }

  pluginToolsAvailableAt(cwd: string): Promise<boolean> {
    return Promise.resolve(this.#config.pluginToolsAvailableAt?.(cwd) ?? true)
  }

  pluginToolsProblemAt(cwd: string): Promise<string | null> {
    return Promise.resolve(this.#config.pluginToolsProblemAt?.(cwd) ?? null)
  }

  #publishBridge(opened: AcpNewSessionResult, handle: AcpSession): void {
    const token = this.#openedBridgeTokens.get(opened)
    this.#openedBridgeTokens.delete(opened)
    if (token && this.#sessions.get(handle.id) === handle) {
      this.#bridgeHandles.add(handle)
      this.#config.toolServer?.onSession?.(token, String(handle.id), handle)
    }
  }

  #retireBridge(handle: AcpSession): void {
    if (this.#bridgeHandles.delete(handle)) this.#config.toolServer?.onRetire?.(handle)
  }

  /**
   * The extra folders an open hands an agent that said it accepts them (`sessionCapabilities.additionalDirectories`): the
   * complete list, which is `[]` where there are none, and never an omitted field.
   *
   * ACP says what a list is. Of `session/load` and `session/resume`: "When omitted or empty, no additional roots are
   * activated. When non-empty, this is the complete resulting additional-root list for the loaded session. It MAY differ
   * from any previously used or reported list as long as the request `cwd` matches the session's `cwd`." `session/fork`
   * says the same, and `session/new` names the new session's. An open that names no list therefore leaves the agent
   * holding none, whatever the conversation held before it, and the list an open names replaces what the last one did. So
   * the list is the caller's to state at every open of a conversation, a read of it included, and what is sent here is
   * only ever what the caller stated: the complete list, or `[]` for none.
   *
   * cwd is the session's own folder and never repeats; a root named twice is sent once. An agent that did not declare the
   * capability is sent nothing, whatever the caller held, so what a session reports is only ever what the agent was
   * actually told.
   */
  #additionalDirectories(cwd: string, roots: readonly string[] | undefined): { additionalDirectories?: string[] } {
    if (!this.info.capabilities.workspaceRoots) return {}
    return { additionalDirectories: [...new Set((roots ?? []).filter((root) => root !== cwd))] }
  }

  /**
   * The folders an open tells its agent the conversation may change, for an agent that guards them, and none for one that does
   * not: nothing is sent to an agent that never said it would hold them. A list the host names is the one sent. The host says it
   * at every open that reopens a conversation: naming the list limits a person stored, saying no limits narrow it, or saying
   * that none narrows its writes while something else does, which is an empty list. Either of the last two takes the list away,
   * and no list is sent. An open that says nothing of it (the load behind a read, a stop's reopen) is sent the list the
   * conversation was last opened with, which only ever narrows what the agent may do, so it is never dropped for want of being said.
   */
  #writeRootsAtOpen(id: SessionId | null, options: Partial<SessionOptions>): readonly string[] | null {
    if (!this.#writeRootsGuard) return null
    if (options.grantWrite !== undefined) return options.grantWrite.length ? [...options.grantWrite] : null
    if (options.narrowed === false || id === null) return null
    return this.#grantWrites.get(id) ?? null
  }

  /** Writes down what an open that has happened told its agent, as what a later open that names none is sent. */
  #rememberWriteRoots(id: SessionId, told: readonly string[] | null, options: Partial<SessionOptions>): void {
    if (told) this.#grantWrites.set(id, told)
    else if (options.narrowed === false || options.grantWrite !== undefined) this.#grantWrites.delete(id)
  }

  async createSession(options: SessionOptions, created?: (id: SessionId) => void): Promise<AgentSession> {
    this.#sessionOpens++
    try { return await this.#createSession(options, created) } finally {
      this.#sessionOpens--
      await this.#restSharedIfUnused()
    }
  }

  async #createSession(options: SessionOptions, created?: (id: SessionId) => void): Promise<AgentSession> {
    /* `SessionOptions` is `Partial<SessionSettings> & …`, so `model` is legal
       to write — and it used to be read by nobody here, which made "start this
       conversation on that model" a request that was accepted and dropped. It
       cost a live run: three conversations asked for three models all came up
       on the first one's, and the room named them after the agent because that
       is what `settings()` had to fall back on.
       It folds into the option the runtime actually declares, and does not
       override an explicit `options.model` — a caller who wrote both meant the
       specific one. An id the runtime does not offer is still refused by
       `setOption`, which is the behaviour to keep: a preset that silently
       half-applies is worse than one that fails. */
    const initial: Record<string, OptionValue> = {
      ...(options.model !== undefined ? { model: options.model } : {}),
      ...(options.options ?? {}),
    }
    const heldCeiling = options.requestedCeiling && this.#readCeiling && options.requestedCeiling === 'read' ? 'read' : undefined
    const writeRoots = this.#writeRootsAtOpen(null, options)
    // The host's own approvals control is answered here, never by the agent.
    const forAgent = forTheAgent(initial)
    const sessionMeta = Object.keys(forAgent).length > 0 || heldCeiling || writeRoots
      ? { harnessdesk: { ...(Object.keys(forAgent).length > 0 ? { options: forAgent } : {}), ...(heldCeiling ? { ceiling: heldCeiling, ...(options.testCheckout ? { testCheckout: true } : {}) } : {}), ...(writeRoots ? { writeRoots: [...writeRoots] } : {}) } }
      : {}
    const extra = this.#additionalDirectories(options.cwd, options.workspaceRoots)
    const result = await this.#openWithTools<AcpNewSessionResult>('session/new', {
      cwd: options.cwd,
      ...extra,
      // The initial values ride along in ACP's extension slot too: a bridge
      // that can only apply a control when it spawns the agent (Claude
      // Code's `--effort`) reads them here; every other agent ignores the
      // key, and the `setOption` calls below apply the values the usual way.
      ...(options.environment
        ? {
            _meta: environmentMeta(
              sessionMeta,
              options.environment,
              this.info.capabilities.sessionEnvironment,
            ),
          }
        : Object.keys(forAgent).length > 0 || heldCeiling || writeRoots
          ? { _meta: sessionMeta }
          : {}),
    }, options.attachments)
    // The session reports the roots the agent was told, and only those.
    const session = new AcpSession(this, result, options.cwd, undefined, heldFolders(options.cwd, extra))
    // And holds the folders it may change as its agent echoed them, which are read back and nothing else.
    session.holdWriteRoots(writeRoots, result._meta)
    this.#rememberWriteRoots(session.id, writeRoots, options)
    // A new real open owns its identity, even if an earlier helper used it
    // for an option probe. Retire the durable mark before exposing the handle.
    this.#retireProbe(session.id)
    this.#sessions.set(session.id, session)
    this.#invalidateSearchListing()
    if (options.requestedCeiling === 'read') this.#sessionCeilings.set(session.id, 'read')
    if (heldCeiling && options.testCheckout) this.#testCheckouts.add(session.id)
    else this.#testCheckouts.delete(session.id)
    if (options.requestedCeiling) this.#standingCeilings.add(session.id)
    if (options.narrowed !== undefined) this.narrowSession(session.id, options.narrowed)
    if (heldCeiling) this.#readGuardedSessions.add(session)
    if (options.attachments) this.#attachmentInputs.set(session.id, options.attachments)
    this.#learnCatalog(result)
    // Initial option values ride the same path a user change would — mode
    // and model first, because they decide which other options exist.
    const ordered = Object.entries(initial).sort(([a], [b]) => rankOptionId(a) - rankOptionId(b))
    try {
      if (options.environment) {
        acknowledgeEnvironment(result._meta, options.environment)
        this.#environments.set(session.id, laneEnvironmentOf(options.environment))
      }
      for (const [id, value] of ordered) {
        /*
         * Inapplicable is not the same as wrong, and only one of them should
         * cost the caller a session.
         *
         * These values arrive from the picks stored against the *agent*, so a
         * dimension among them is a standing preference rather than an
         * argument to this call: `thinking` when the chosen family cannot
         * think, a wider window when it has only one. The option is
         * absent or greyed, the preference simply has no place here, and the
         * next family that can honour it still will. Dropping it is what the
         * draft probe has always done; this path never learned the same
         * lesson, and the asymmetry was a hole with no way out of it from
         * inside the app — one stored pick the current family had no place
         * for and *every* new session on that agent threw, for the life of
         * the process, with the only way back being to change the setting on
         * a session you could no longer open.
         *
         * Narrow on purpose: only an option the session *declares and greys*
         * is dropped. A value the option does not offer is a typo or a stale
         * preset and still fails the call; so does an id the agent has no
         * option for at all, which the conformance suite requires and which is
         * the difference between a preference going spare and a bug. A mode or
         * a model the agent will not take fails for the same reason — those
         * are the caller's question answered wrongly.
         */
        if (rankOptionId(id) >= 2 && findOption(session.options(), id)?.disabled) {
          this.#config.logger?.debug?.('initial pick has no place in this session', {
            option: id,
            reason: findOption(session.options(), id)?.disabled,
          })
          continue
        }
        // A saved Allow has no place on a seat's conversation, nor on an
        // agent that holds its own permission control: dropped, never sent.
        if (id === HOST_APPROVALS_OPTION_ID) {
          const held = session.holdsHostApprovals() ? findOption(session.options(), id) : undefined
          const refusal = held ? refuseOptionValue(held, value) : 'the agent holds its own permission control'
          if (refusal) {
            this.#config.logger?.debug?.('initial pick has no place in this session', { option: id, reason: refusal })
            continue
          }
        }
        await session.setOption(id, value)
      }
    } catch (error) {
      // A session that could not be given what it was asked for is not a
      // session anyone asked for. Left registered, it sat in the list as an
      // "Untitled session" with no turns, for the life of the process — the
      // Codex adapter has always closed it; this one kept it.
      this.#environments.delete(session.id)
      await session.close().catch(() => {})
      throw error
    }
    if (isAbsolute(options.cwd)) this.#openedIn.set(session.id, options.cwd)
    created?.(session.id)
    this.#publishBridge(result, session)
    this.emit({ type: 'session/started', session: session.snapshot() })
    return session
  }

  async resumeSession(id: SessionId, options: Partial<SessionOptions> = {}): Promise<AgentSession> {
    this.#cancelReadRest(id)
    return this.#resumeSession(id, options, undefined, true)
  }

  async #resumeSession(id: SessionId, options: Partial<SessionOptions> = {}, track?: ReopenTrack, takePreview = false): Promise<AcpSession> {
    const check = () => { if (track?.abandoned || !track && this.#resumeOwners.get(id)?.track?.abandoned) throw new Error('The reopen was given up.') }
    check()
    await this.#closing.get(id)
    check()
    const saved = this.#environments.get(id)
    const environment = options.environment ? laneEnvironmentOf(options.environment) : saved
    const requestedCeiling = options.requestedCeiling ?? this.#sessionCeilings.get(id)
    if (requestedCeiling === 'read') this.#sessionCeilings.set(id, 'read')
    if (requestedCeiling === 'read' && options.testCheckout) this.#testCheckouts.add(id)
    if (requestedCeiling) this.#standingCeilings.add(id)
    // Told at an open that starts from nothing, as the host holds the conversation then, and whatever an earlier open said is not
    // what this one stands on: an open that says it is narrowed marks it, one that says it is not takes the mark away, and one
    // that says nothing leaves it. A handle that is live is told by the host, as limits change and as every open reaches it
    // (`standNarrowed`), and what an open says was worked out before this got round to it: a set that came between would be
    // undone by it. So a live handle stands on what it was last told, and an open leaves it.
    if (options.narrowed !== undefined && !this.#sessions.get(id)) this.narrowSession(id, options.narrowed)
    const heldCeiling: CeilingLevel | undefined = this.#readCeiling && requestedCeiling === 'read' ? 'read' : undefined
    if (saved && environment && JSON.stringify(saved) !== JSON.stringify(environment)) {
      throw new Error('A live session cannot change its lane environment.')
    }
    if (environment) environmentMeta({}, environment, this.info.capabilities.sessionEnvironment)
    // The draft probe is a session the agent counts, and no conversation.
    // Handed out by its id it was held as one, and its folder opened with it;
    // a turn sent to it would vanish into a session that never speaks.
    if (this.#isProbe(id)) throw new SessionGoneError(`${this.#name} has no conversation ${id}.`)
    const inFlight = this.#resuming.get(id)
    if (inFlight) {
      await inFlight
      check()
      return this.#resumeSession(id, options, track, takePreview)
    }
    const live = this.#sessions.get(id)
    // The handle a read loaded, which an explicit open takes over just below.
    const readLoaded = takePreview && live !== undefined && this.#transientReads.has(id)
    if (takePreview && this.#transientReads.has(id)) {
      if (live) {
        // A silent history read can have loaded this handle before the person
        // opened it for work. Keep a refused preview under its usual idle lease.
        try {
          const folder = this.#reopenFolder?.(id)
          if (folder) await folder.verify()
          check()
        } catch (error) {
          if (this.#sessions.get(id) === live && this.#transientReads.has(id)) this.#restReadLater(live)
          throw error
        }
        if (this.#sessions.get(id) !== live || this.#closing.has(id)) return this.#resumeSession(id, options, track, takePreview)
      }
      this.#cancelReadRest(id)
      this.#transientReads.delete(id)
    }
    // An open handle can acquire host refusal immediately; a native guard
    // has to be supplied at open. Never return a busy unguarded handle.
    const unguarded = live !== undefined && heldCeiling === 'read' && !this.#readGuardedSessions.has(live)
    if (unguarded && live.busy) {
      throw new Error('This conversation cannot acquire a read ceiling while its turn is running. Try again when the turn finishes.')
    }
    // Live, but opened with no filter at all — a read loads a conversation
    // (ACP has no other way to read one) and a read has no filter to give.
    // Handed back as it is, the Seat would run on the agent's own defaults.
    // So that one, and only while idle, is let go and loaded again with the
    // filter. A session already on a filter is the Seat's, whatever key a
    // second reopen carries; and a running turn is never cancelled by one.
    const unfiltered = live !== undefined && options.attachments !== undefined && !this.#attachmentInputs.has(id) && !live.busy
    // The handle a read loaded was told the folders it holds, and an agent holds the folders its latest open of the
    // conversation named and no others. An open that names the same ones takes the handle over, so that a window's read and
    // the resume that follows it are the one load. One that names others cannot: the handle is let go, while idle, and the
    // conversation is loaded again with the list it names, which replaces the read's. An agent that does not take folders was
    // told none, and has nothing to differ about.
    const differs = live !== undefined && readLoaded && this.info.capabilities.workspaceRoots === true && !live.busy &&
      !sameFolders(told(live), this.#additionalDirectories(live.settings().cwd, options.workspaceRoots).additionalDirectories ?? [])
    // The same is true of the folders it may change: the handle a read loaded was told the list the conversation was last opened
    // with, if any, and an open that names another cannot take it over, or the person's list would be the one it is not held to.
    const writeRoots = this.#writeRootsAtOpen(id, options)
    const guardDiffers = live !== undefined && readLoaded && !live.busy && !sameFolders(live.writeRootsTold ?? [], writeRoots ?? [])
    if (live && !unfiltered && !differs && !guardDiffers && !unguarded) {
      if (environment && !saved) throw new Error('An already-open session cannot acquire a lane environment.')
      return live
    }
    // Replacing a live handle to acquire its guard preserves its frozen filter.
    const attachments = unguarded ? this.#attachmentInputs.get(id) ?? options.attachments : options.attachments
    if (live) {
      if (track) track.effectStarted = true
      await live.close()
      check()
    }

    const run = (async () => {
      const capabilities = this.#initialized?.agentCapabilities
      if (!capabilities?.loadSession && !capabilities?.sessionCapabilities?.resume) {
        throw new SessionGoneError(
          `${this.#name} cannot resume ${id}: the agent keeps no session store.`,
        )
      }
      // The load replays the whole conversation as session/update notifications
      // before its response returns, so the session must exist — in replay mode,
      // folding updates into history turns without emitting live events — from
      // the moment the request is sent.
      //
      // A recorded local folder supplies the physical cwd for a read or a resume.
      // A Seat can also have a host-recorded checkout before the agent lists it.
      // Older conversations keep the agent's listing or its original session/new cwd.
      const folder = this.#reopenFolder?.(id)
      // When someone names a different folder, keep the agent's own refusal for a
      // stale listing. Only a confirmed host checkout can change that location.
      const differentRequest = folder && options.cwd && options.cwd !== folder.historyCwd && options.cwd !== folder.path
      const source = options.knownCwd ?? (folder && !differentRequest ? folder.path : await this.#cwdOf(id))
      const differentSource = folder && source !== folder.path && source !== folder.historyCwd
      check()
      // A stored session names the folder it ran in, and loading it starts the
      // agent there. Once that folder is deleted the spawn fails deep inside the
      // agent and comes back as a bare "Internal error" that names nothing —
      // so it is checked here, while the folder's name is still in hand.
      if ((!folder || differentSource) && !isDirectory(source)) {
        // Named on the wire as well as in the sentence: this is the one refusal
        // with somewhere to go afterwards, and the interface offers that by the
        // code rather than by recognising the words. See `SessionFolderGoneError`.
        throw new SessionFolderGoneError(
          `${this.#name} cannot open this conversation: its folder no longer exists (${source}).`,
          source,
        )
      }
      if (differentSource) throw new Error('The folder listed for this conversation differs from its saved folder.')
      if (folder) await folder.verify()
      check()
      const cwd = folder?.path ?? source
      // The roots are the caller's to name on every open, and are sent whole: nothing is read back from the agent, and a
      // load or resume that names none tells it to hold none, which the session then reports (`#additionalDirectories`).
      const extra = this.#additionalDirectories(cwd, options.workspaceRoots)
      const session = AcpSession.forReplay(this, id, cwd, folder?.historyCwd, heldFolders(cwd, extra))
      this.#sessions.set(id, session)
      if (track) { track.replay = session; this.#trackOwnedReplay(track) }
      // An agent that keeps its conversations but cannot replay one offers
      // `session/resume` alone — DeepSeek Harness's own server does. It
      // restores the context and replays nothing; the session says so
      // (`partialHistory`), and the host keeps the turns it holds from before
      // ahead of the ones the agent reports from here on.
      const verb = capabilities.loadSession ? 'session/load' : 'session/resume'
      const opening = track ?? {}
      try {
        const meta = openMeta(heldCeiling && this.#readCeiling ? heldCeiling : undefined, writeRoots, this.#testCheckouts.has(id))
        const loaded = await this.#openWithTools<AcpNewSessionResult>(verb, {
          sessionId: id,
          cwd,
          ...extra,
          ...(environment
            ? { _meta: environmentMeta(meta, environment, this.info.capabilities.sessionEnvironment) }
            : Object.keys(meta).length > 0 ? { _meta: meta } : {}),
        }, attachments, false, opening, folder)
        check()
        // Reapplied, never re-resolved: the caller (the host) is the one that
        // decides whether a resume repeats a Seat's frozen input, exactly as
        // it decided at create. This only remembers what it was handed.
        if (attachments) this.#attachmentInputs.set(id, attachments)
        if (heldCeiling) this.#readGuardedSessions.add(session)
        if (environment) {
          acknowledgeEnvironment(loaded._meta, environment)
          this.#environments.set(id, environment)
        }
        session.holdWriteRoots(writeRoots, loaded._meta)
        this.#rememberWriteRoots(id, writeRoots, options)
        session.finishReplay(loaded, verb === 'session/load')
        this.#publishBridge(loaded, session)
        return session
      } catch (error) {
        if (track?.abandoned) {
          // The attempt is quarantined until its owning connection dies. Never close by shared session id.
          if (this.#sessions.get(id) === session) this.#sessions.delete(id)
          throw error
        }
        this.#environments.delete(id)
        if (opening.effectStarted) await session.close().catch(() => {})
        if (this.#sessions.get(id) === session) this.#sessions.delete(id)
        this.#sessionConnections.delete(id)
        // The unified peer can reject old identities with an opaque RPC error.
        // A failure before the load, including the worker handshake, is separate.
        if (this.isUnifiedGrok && verb === 'session/load' && opening.effectStarted && refusedUnifiedLoad(error)) {
          throw new SessionContinuationAvailableError(describeAcp(error))
        }
        throw error
      }
    })()

    this.#resuming.set(id, run)
    try {
      return await run
    } finally {
      if (this.#resuming.get(id) === run) this.#resuming.delete(id)
      await this.#restSharedIfUnused()
    }
  }

  /**
   * Where a stored session worked, as the agent's own listing records it —
   * every page of it — or, for an agent that keeps no listing, as it accepted
   * it when this process opened the conversation. Nowhere else.
   *
   * ACP's load takes the folder from the client, and the agent runs the
   * conversation in whatever it is handed. This used to hand over this
   * process's working directory whenever the listing had no row for the id:
   * the checkout under `pnpm dev`, `/` from Finder. The conversation was then
   * held here with that as its folder, and a conversation's folder is an open
   * root, so every repository under it could be read and branched. A folder
   * the agent does not vouch for is a refusal instead, one that names the
   * conversation. Claude Code's listing leaves out a conversation its own store
   * has no folder for. Gemini CLI keeps no listing at all, so only what it
   * accepted in `session/new` here says where one works (`#openedIn`). Unified
   * agents can omit pre-migration chats; only the original recorded folder may
   * stand in for a missing row.
   *
   * The listing says that the conversation is there. Where the desk has a folder
   * for one of its own, that is where it works: a record can name another place,
   * as one copied from another account's home does, and opening is not a move.
   */
  async #cwdOf(id: SessionId): Promise<string> {
    const name = this.#name
    if (!this.#initialized?.agentCapabilities?.sessionCapabilities?.list) {
      // No listing to ask, so the folder it accepted when this process opened
      // the conversation, or none. See `#openedIn`.
      const opened = this.#openedIn.get(id)
      if (opened !== undefined) return opened
      return this.#unlistedCwd(id,
        `${name} keeps no list of its conversations, and conversation ${id} has not been opened since HarnessDesk started, so the folder it worked in is not known.`,
      )
    }
    let row: AcpSessionRow | undefined
    try {
      for await (const page of this.#listPages()) {
        row = page.find((entry) => entry.sessionId === String(id))
        if (row) break
      }
    } catch (error) {
      // Not gone: a listing that failed this time may not fail the next.
      throw new Error(
        `${name} could not list its conversations (${describeAcp(error)}), so the folder conversation ${id} worked in is not known.`,
      )
    }
    if (!row) {
      return this.#unlistedCwd(id, `${name} does not list conversation ${id}, so the folder it worked in is not known.`)
    }
    // ACP says it is absolute. One that is not would be read — by the folder
    // check in `resumeSession` and by the agent's own load — against the
    // working directory both have, which is this process's.
    if (typeof row.cwd === 'string' && isAbsolute(row.cwd)) return this.#deskCwd?.(id) ?? row.cwd
    throw new SessionGoneError(
      `${name} lists conversation ${id} as working in ${JSON.stringify(row.cwd ?? '')}, which is not an absolute path.`,
    )
  }

  async #unlistedCwd(id: SessionId, message: string): Promise<string> {
    if (!this.isUnifiedGrok || !this.#initialized?.agentCapabilities?.loadSession) throw new SessionGoneError(message)
    const recorded = await this.#recordedCwd?.(id) ?? this.#openedIn.get(id)
    if (recorded && isAbsolute(recorded)) return recorded
    throw new SessionContinuationAvailableError(message)
  }

  /**
   * The agent's `session/list`, a page at a time, until it names no next one.
   *
   * ACP pages the listing with an opaque cursor. A walk that cannot reach the
   * last page throws, because what it read by then is not the list: a page
   * that fails, a cursor handed back twice, which would be asked for forever,
   * and a fresh one named on every page past `LISTING_PAGE_LIMIT`, which no
   * repeat would ever end. The reason is a clause each caller puts in a
   * sentence of its own.
   */
  async *#listPages(cwd?: string): AsyncGenerator<readonly AcpSessionRow[]> {
    const asked = new Set<string>()
    let cursor: string | null = null
    for (let pages = 0; ; pages += 1) {
      if (pages === LISTING_PAGE_LIMIT) {
        throw new Error(`it named a next page ${LISTING_PAGE_LIMIT} times without an end`)
      }
      const page: AcpSessionPage = await this.#connection.request<AcpSessionPage>('session/list', {
        ...(cwd ? { cwd } : {}),
        ...(cursor === null ? {} : { cursor }),
      })
      yield page.sessions ?? []
      cursor = typeof page.nextCursor === 'string' && page.nextCursor !== '' ? page.nextCursor : null
      if (cursor === null) return
      if (asked.has(cursor)) throw new Error('it named the same next page twice')
      asked.add(cursor)
    }
  }

  /**
   * Every row of every page, each once: a listing that moved while it was
   * read can put a row on two pages. A walk that cannot reach the last page
   * throws; see `#listPages`.
   */
  async #listedRows(cwd?: string, rowLimit = Number.POSITIVE_INFINITY): Promise<AcpSessionRow[]> {
    const rows = new Map<string, AcpSessionRow>()
    for await (const page of this.#listPages(cwd)) {
      for (const row of page) {
        if (rows.has(row.sessionId)) continue
        rows.set(row.sessionId, row)
        // Page<T> has no truncation field. Search stops at a deliberately
        // high row bound rather than inventing wire metadata for partial hits.
        if (rows.size >= rowLimit) return [...rows.values()]
      }
    }
    return [...rows.values()]
  }

  async #searchableRows(): Promise<readonly AcpSessionRow[]> {
    const cached = this.#searchListing
    if (cached && cached.expiresAt > Date.now()) return cached.rows
    const generation = this.#searchListingGeneration
    const rows = await this.#listedRows()
    if (generation === this.#searchListingGeneration) {
      this.#searchListing = { rows, expiresAt: Date.now() + SEARCH_LISTING_CACHE_MS }
    }
    return rows
  }

  #invalidateSearchListing(): void {
    this.#searchListingGeneration += 1
    this.#searchListing = null
  }

  async forkSession(id: SessionId, options: Partial<SessionOptions> = {}, held: Pick<SessionOptions, 'workspaceRoots'> = {}): Promise<AgentSession> {
    if (!this.info.capabilities.fork) throw new Error(`${this.#name} does not support forking a session.`)
    // Loaded to be branched, the source is a conversation like any other: it is told the folders it holds (`held`), which
    // are its own and not the branch's, since a branch may be made in another folder.
    const source = await this.#resumeSession(id, held)
    if (source.busy) throw new Error('Wait for the running turn to finish before forking this conversation.')
    const history = source.snapshot()
    const cwd = options.cwd ?? history.cwd
    const environment = options.environment ?? this.#environments.get(id)
    const requestedCeiling = options.requestedCeiling ?? this.#sessionCeilings.get(id)
    // A read source cannot produce an unguarded branch.
    const readRequested = requestedCeiling === 'read' || this.#sessionCeilings.get(id) === 'read'
    const heldRead = this.#readCeiling && readRequested
    const meta = heldRead ? { harnessdesk: { ceiling: 'read' } } : {}
    const sourceAttachments = this.#attachmentInputs.get(id)
    // The filter is inherited, its staging directory is not: closing either
    // conversation must never remove files the other query still reads.
    const attachments = options.attachments ?? (sourceAttachments ? { ...sourceAttachments, key: randomUUID() } : undefined)
    // A branch is a new conversation: it is told the complete list it is asked for, as a new one is, and none the source held
    // but by that list. ACP says the same of a fork as of a load: "When omitted or empty, no additional roots are activated".
    const extra = this.#additionalDirectories(cwd, options.workspaceRoots)
    const opened = await this.#openWithTools<AcpNewSessionResult>('session/fork', {
      sessionId: id, cwd,
      ...extra,
      _meta: environment ? environmentMeta(meta, environment, this.info.capabilities.sessionEnvironment) : meta,
    }, attachments)
    // The peer has created a durable branch. From here on return it, even if
    // its display history or requested settings cannot be reproduced exactly.
    const changed = source.busy || source.snapshot().turns.length !== history.turns.length
    const session = AcpSession.fromFork(this, opened, cwd, history, !changed, heldFolders(cwd, extra))
    this.#sessions.set(session.id, session)
    this.#openedIn.set(session.id, cwd)
    if (readRequested) this.#sessionCeilings.set(session.id, 'read')
    // A branch of a seat's conversation is still the seat's. A branch of a narrowed one is narrowed only if it is told so: it is a
    // conversation of its own, whose limits are what is stored for it (the host carries its source's onto it and says so), and
    // nothing here works that out from what the source stood on.
    if (requestedCeiling || this.standsUnderSeat(id)) this.#standingCeilings.add(session.id)
    if (options.narrowed !== undefined) this.narrowSession(session.id, options.narrowed)
    if (heldRead) this.#readGuardedSessions.add(session)
    if (attachments) this.#attachmentInputs.set(session.id, attachments)
    const warnings: string[] = []
    if (changed) warnings.push('The source conversation changed while forking. The branch was created, but its displayed history is incomplete because the fork point is unknown.')
    if (environment) {
      this.#environments.set(session.id, laneEnvironmentOf(environment))
      try {
        acknowledgeEnvironment(opened._meta, environment)
      } catch (error) {
        // Keep the branch visible without permitting work in an unconfirmed
        // lane. A later reopen must pass the usual environment handshake.
        session.blockOpening(describeAcp(error))
        warnings.push(describeAcp(error))
      }
    }
    for (const [key, value] of Object.entries({ ...(options.model ? { model: options.model } : {}), ...options.options }).sort(([a], [b]) => rankOptionId(a) - rankOptionId(b))) {
      try { await session.setOption(key, value) } catch (error) {
        warnings.push(`The branch was created, but setting ${key} to ${String(value)} failed: ${describeAcp(error)}`)
      }
    }
    this.#learnCatalog(opened)
    this.#invalidateSearchListing()
    const snapshot = session.snapshot()
    if (snapshot.status.type !== 'error') this.#publishBridge(opened, session)
    this.emit({ type: 'session/started', session: snapshot })
    for (const message of warnings) this.emit({ type: 'notice', class: 'conversation', kind: 'conversation:fork', sessionId: session.id, level: 'warning', message })
    return session
  }

  /**
   * Asks the peer what it actually loaded for this session, over the
   * `_harnessdesk/attachment_receipt` extension — never accepted from a
   * client-supplied receipt, and validated strictly before anything trusts
   * it: bounds, exact key match, and every claimed name inside the set this
   * session was actually prepared with. A peer that never declared the
   * extension is asked anyway (a stale declaration is not this function's
   * problem to guess at) and its answer is judged by the same validation as
   * one that did — an unrequested or malformed reply earns nothing either way.
   */
  async attachmentReceipt(session: SessionId): Promise<SessionAttachmentReceipt> {
    const intended = this.#attachmentInputs.get(session)
    if (!intended) throw new Error(`${session} was never given attachments to load.`)
    const raw = await this.connectionFor(session).request<unknown>(ACP_ATTACHMENT_RECEIPT, { sessionId: String(session), key: intended.key })
    const validated = validateAttachmentReceipt(raw, intended)
    if (!validated) throw new Error(`${this.#name} answered an attachment receipt this desk will not trust.`)
    return validated
  }

  // ------------------------------------------------------------------ internal

  get connection(): AcpConnection {
    return this.#connection
  }

  /** Whether this peer is a bridge HarnessDesk ships; see `AcpAgentConfig.trustsBridgeProvenance`. */
  get trustsBridgeProvenance(): boolean {
    return this.#config.trustsBridgeProvenance === true
  }

  get agentName(): string {
    return this.#name
  }

  /** Where this agent keeps its own count of usage, when it puts none on the wire. */
  get usageRecord(): AcpUsageRecord | undefined {
    return this.#config.usageRecord
  }

  emit(event: AgentEvent): void {
    // Another account may open a conversation the last one could not, and listeners read the models on this event.
    if (event.type === 'account/changed') this.#catalogRefusedAt = null
    for (const listener of this.#listeners) listener(event)
  }

  #setHealth(health: RuntimeHealth): void {
    this.#discoveredFailure = null
    this.#health = health
    for (const listener of this.#healthListeners) listener(health)
  }

  #programFailure(message: string): Extract<RuntimeHealth, { state: 'unavailable' }> {
    return {
      state: 'unavailable',
      reason: 'notInstalled',
      message,
      ...(this.#config.installCommand
        ? { remediation: `Install it with \`${this.#config.installCommand}\`.` }
        : {}),
    }
  }

  /**
   * The start path's failure. A command that is on PATH was there and would not start, which is never
   * `notInstalled`, and installing it is not the advice; one that is not is missing, and the answer names its
   * runner when it has one.
   *
   * A program that is there can still need one that is not: `#!/usr/bin/env node`, on the short PATH an app opened
   * from Finder has until the shell's lands. `env` and every shell exit 127 for that, so it is `unreadable`, which the
   * host asks about again; any other failure is the program's own and `spawnFailed`, which it does not.
   */
  #spawnedFailure(message: string, error: unknown): RuntimeHealth {
    const launch = this.#launch && !('blocked' in this.#launch) ? this.#launch : null
    const command = launch?.command ?? this.#config.command
    const env = { ...process.env, ...this.#programEnvironment(launch) }
    if (!whichOnPath(command, { env })) return this.#missingProgramFailure(command, message)
    // Not "select it again": that restarts one that crashed, not one that never came up. The next open always asks.
    // A bridge runs on the app's own program, which is not a command a person can run to see why.
    const run = command === process.execPath ? null : /\s/.test(command) ? `"${command}"` : command
    // One that needs a missing program is asked again when the person comes back from that terminal; the other is not.
    const look = (what: string, then: string): string => run
      ? `Run \`${run}\` in a terminal to see ${what}, then ${then}.`
      : 'Restart HarnessDesk to try again.'
    return error instanceof AcpError && error.exitCode === COMMAND_NOT_FOUND
      ? {
          state: 'unavailable',
          reason: 'unreadable',
          message: `${this.#name} is installed, but a program it needs to start was not found (exit code ${COMMAND_NOT_FOUND}).`,
          remediation: look('which one', 'return here'),
        }
      : { state: 'unavailable', reason: 'spawnFailed', message, remediation: look('why', 'restart HarnessDesk') }
  }

  /**
   * The failure for a program that could not be found or executed. A
   * package-runner row runs the agent's package through a runner that fetches
   * the package itself on first start, so when the runner is what is missing,
   * the agent's install command would install something nothing can run. Name
   * the runner and what provides it instead. The names live in the
   * `PACKAGE_RUNNERS` table, not in the message string, so a runner joins by
   * data rather than by editing a sentence (rule 8 — adapter text may name
   * programs). Discovery and the start path both answer through here, so a
   * row reads the same failure however its absence was found.
   */
  #missingProgramFailure(command: string, message: string): RuntimeHealth {
    const runner = cliName(command)
    const provider = Object.hasOwn(PACKAGE_RUNNERS, runner) ? PACKAGE_RUNNERS[runner] : undefined
    if (!provider) return this.#programFailure(message)
    return {
      state: 'unavailable',
      reason: 'notInstalled',
      message: `${this.#name} needs ${command} (${provider}), which could not be found or executed.`,
      remediation: `Install ${provider}, which provides ${command}.`,
    }
  }

  #onExit(code: number | null): void {
    void this.#stopConnections().then(() => this.#forgetResumeOwners())
    this.#setHealth({
      state: 'unavailable',
      reason: 'crashed',
      message: `${this.#name} exited${code !== null ? ` with code ${code}` : ''}.`,
      remediation: 'Select the runtime again to restart it.',
    })
    for (const session of this.#sessions.values()) {
      session.agentDied()
      this.#tasks?.forget(session.id)
    }
    // Every handle was the ended program's. Kept, it would be handed back for a conversation the next one never opened.
    this.#sessions.clear()
    this.#optionProbeIds.clear()
    this.#probe = null
    this.#probeId = null
  }

  /** The agent's own long-running work, for agents that report it. */
  get tasks(): AcpTasks | undefined {
    return this.#tasks ?? undefined
  }

  /**
   * Installs the extension client on first evidence the agent speaks it.
   * Lazily, so an agent that never mentions background tasks never grows a
   * `tasks` member and reports the capability as false — which is the honest
   * answer for most ACP agents, and keeps the panel off screens that would
   * only ever show it empty.
   */
  #adoptTasks(): AcpTasks {
    this.#tasks ??= new AcpTasks((id) => this.connectionFor(id), (sessionId, tasks) =>
      this.emit({ type: 'session/tasks', sessionId, tasks }),
    )
    return this.#tasks
  }

  #onNotification(connection: AcpConnection, method: string, params: unknown): void {
    const id = params && typeof params === 'object' && 'sessionId' in params ? (params as { sessionId?: unknown }).sessionId : undefined
    if (typeof id === 'string' && this.#resumeEventFence.suppress(id, connection, this.#sessions.get(makeSessionId(id)))) return
    if (method === ACP_TASKS_NOTIFICATION) {
      const changed = params as AcpTasksChanged
      if (typeof changed?.sessionId !== 'string' || !Array.isArray(changed.tasks)) return
      // An agent that pushes a list without having declared the capability is
      // taken at its word — a list that arrived is better evidence than a
      // flag that did not — and the runtime says so, so a window drawn before
      // the first task redraws with the panel.
      const first = this.#tasks === null
      this.#adoptTasks().accept(changed.sessionId, changed.tasks)
      this.#sessions.get(makeSessionId(changed.sessionId))?.tasksChanged()
      if (first) for (const listener of this.#infoListeners) listener()
      return
    }
    if (method === ACP_DELEGATION_NOTIFICATION) {
      const changed = params as AcpDelegationChanged
      if (typeof changed?.sessionId !== 'string' || !Array.isArray(changed.delegations)) return
      this.#sessions
        .get(makeSessionId(changed.sessionId))
        ?.acceptDelegations(changed.delegations, changed.delegated ?? null)
      return
    }
    if (method === ACP_OWN_TURN_NOTIFICATION) {
      const changed = params as AcpOwnTurnChanged
      if (typeof changed?.sessionId !== 'string') return
      this.#sessions.get(makeSessionId(changed.sessionId))?.ownTurnChanged(changed)
      return
    }
    if (method === ACP_RETRY_NOTIFICATION) {
      const told = params as AcpTurnRetrying
      if (typeof told?.sessionId === 'string') this.#sessions.get(makeSessionId(told.sessionId))?.retrying(told)
      return
    }
    if (method === ACP_MODEL_NOTIFICATION) {
      const told = params as AcpTurnModel
      if (typeof told?.sessionId === 'string') this.#sessions.get(makeSessionId(told.sessionId))?.modelMoved(told)
      return
    }
    if (method !== 'session/update') return
    const { sessionId, update } = params as { sessionId: string; update: AcpSessionUpdate }
    // Commands belong to the agent, not to one conversation, and the first
    // declaration can land before `session/new`'s reply has been read — so
    // it is taken here, where no session has to exist yet.
    if (update.sessionUpdate === 'available_commands_update') {
      this.learnCommands(update.availableCommands)
      return
    }
    this.#sessions.get(makeSessionId(sessionId))?.applyUpdate(update)
  }

  /**
   * Whether a permission request from a read seat is already inside the
   * ceiling, so asking the person adds nothing.
   *
   * Two claims are trusted, and both only from a bridge HarnessDesk ships
   * (`trustsBridgeProvenance`, set by the host for its own bridge configs,
   * never by the peer): a desk read tool named by the bridge's provenance, and
   * the bridge's own record that its read-ceiling guard admitted this exact
   * call (`readGuardAdmitted`, added from the bridge's record of the one
   * pending call and stripped from anything a request arrives with). The
   * latter also needs the peer to have declared the native guard. A kind the
   * agent claims for itself never earns this, and a question is the person's.
   */
  #admittedByReadCeiling(request: AcpPermissionRequest): boolean {
    if (questionOf(request)) return false
    const tool = this.trustsBridgeProvenance ? flowBoardToolOf(request) : null
    if (tool) return READ_PERMISSION_TOOLS.has(tool.tool)
    if (!this.#readCeiling || !this.trustsBridgeProvenance) return false
    const marker = request._meta?.['harnessdesk'] as { readGuardAdmitted?: unknown } | undefined
    return marker?.readGuardAdmitted === true
  }

  async #onAgentRequest(connection: AcpConnection, method: string, params: unknown): Promise<unknown> {
    const id = params && typeof params === 'object' && 'sessionId' in params ? (params as { sessionId?: unknown }).sessionId : undefined
    if (typeof id === 'string' && this.#resumeEventFence.suppress(id, connection, this.#sessions.get(makeSessionId(id)))) throw new AcpError('The reopen was given up.')
    if (method === 'session/request_permission') {
      const request = params as AcpPermissionRequest
      const session = this.#sessions.get(makeSessionId(request.sessionId))
      if (!session) throw new AcpError(`no session ${request.sessionId}`)
      const opening = session.ownTurnOpening()
      if (opening) {
        await opening
        if (this.#sessions.get(session.id) !== session) throw new AcpError(`no session ${request.sessionId}`)
      }
      if (this.#sessionCeilings.get(session.id) === 'read' && !this.#readCeiling) {
        // A held peer already checked this call with its native pre-tool
        // guard. Its compact permission requests need not carry a kind.
        // Asked peers have no such guard, so their requests are checked here.
        const tool = this.trustsBridgeProvenance ? flowBoardToolOf(request) : null
        const kind = request.toolCall.kind
        const read = questionOf(request)
          ? !WRITE_PERMISSION_KINDS.has(kind ?? '')
          : tool
            ? READ_PERMISSION_TOOLS.has(tool.tool)
            : kind === 'read' || kind === 'search' || kind === 'think'
        // Execution, mode changes and unknown calls cannot be granted by the
        // person or an automatic approval policy on behalf of a read Seat.
        if (!read) {
          session.applyUpdate({
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: `${request.toolCall.title ?? request.toolCall.toolCallId} was refused by the Read only ceiling.` },
            _meta: { harnessdesk: { notice: true } },
          })
          const reject = request.options.find(option => option.kind === 'reject_once')
            ?? request.options.find(option => option.kind === 'reject_always')
          return { outcome: reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' } }
        }
      }
      // A seat's grant is the approval. A call the seat's ceiling already
      // admits is answered here instead of being put to the person once per
      // read. Only an option that allows once is taken, never an always-allow.
      // Not where limits a person stored narrow the conversation: nothing answers for them, a seat's ceiling included, so what
      // the ceiling admits is put to the host like every other request (the refusal above stays: it asks no one).
      if (this.#sessionCeilings.get(session.id) === 'read' && !this.standsNarrowed(session.id) && this.#admittedByReadCeiling(request)) {
        const allow = request.options.find(option => option.kind === 'allow_once')
        if (allow) return { outcome: { outcome: 'selected', optionId: allow.optionId } }
      }
      // The person's standing answer, for an agent with no permission control
      // of its own (`hostApprovalsOption`). Never under a ceiling of any
      // level: a read seat's requests keep the path above, and an edit,
      // publish or merge seat is held as asked, so its card is the only thing
      // between the agent and a push or a merge.
      if (!this.standsUnderCeiling(session.id)) {
        const allow = session.allowedWithoutAsking(request)
        if (allow) return { outcome: { outcome: 'selected', optionId: allow } }
      }
      return session.requestPermission(request)
    }
    if (method === 'elicitation/create') {
      // A question is a read: a Read only ceiling has nothing to refuse here.
      const request = (params ?? {}) as AcpElicitationRequest
      if (typeof request.sessionId !== 'string' && (typeof request.requestId === 'string' || typeof request.requestId === 'number')) {
        /* A request-scoped form: asked while the agent was signing in or
           being set up, outside any conversation. A question is answered on
           its conversation's card, and there is none to put this one on, so
           it is declined (the person was not asked, and the agent is told
           no answer was given rather than left waiting) and the Inbox says
           so, so the person knows why whatever asked went on without them. */
        this.emit({
          type: 'notice', class: 'info', kind: 'runtime:question', level: 'warning',
          message: `${this.agentName} asked a question outside any conversation, while it was starting or being set up. Questions can only be answered in a conversation, so it was told there was no answer.`,
        })
        return { action: 'decline' }
      }
      const session = typeof request.sessionId === 'string' ? this.#sessions.get(makeSessionId(request.sessionId)) : undefined
      if (!session) return { action: 'cancel' }
      await session.ownTurnOpening()
      return this.#sessions.get(session.id) === session ? session.requestElicitation(request) : { action: 'cancel' }
    }
    // fs/* and terminal/* land here if an agent ignores the declined
    // capabilities. Refusing loudly is the boundary working, not an error in it.
    throw new AcpError(
      `This client does not serve ${method}; execution belongs to the agent.`,
    )
  }
}

// -------------------------------------------------------------------- session

const READ_PERMISSION_TOOLS = new Set(
  Object.values(DESK_TOOL_CEILINGS).flatMap(tools => Object.entries(tools))
    .filter(([, ceiling]) => ceiling === 'read')
    .map(([name]) => `mcp__harnessdesk__${name}`),
)

const WRITE_PERMISSION_KINDS = new Set(['edit', 'delete', 'move', 'execute', 'switch_mode'])

const NO_TOKENS: TokenUsage = {
  totalTokens: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningOutputTokens: 0,
}

/**
 * ACP reports uncached input, cache reads, and cache writes as separate
 * counters. HarnessDesk's turn model keeps the full input total in
 * `inputTokens`, so reconstruct it here while preserving the cache split.
 */
const tokenUsageOf = (usage: AcpUsage, inputTokensAreUncached = false): TokenUsage => {
  const cachedRead = usage.cachedReadTokens ?? 0
  const cachedWrite = usage.cachedWriteTokens ?? 0
  const splitInput = inputTokensAreUncached || usage.inputTokens < cachedRead + cachedWrite
  return {
  totalTokens: usage.totalTokens,
  // Most ACP peers report `inputTokens` as the full input already. Claude's
  // official bridge reports uncached input separately from cache reads/writes;
  // only that shape needs reconstruction. The strict inequality keeps older
  // peers and local usage records from double-counting their cache share.
  inputTokens: splitInput ? usage.inputTokens + cachedRead + cachedWrite : usage.inputTokens,
  cachedInputTokens: splitInput ? cachedRead : Math.min(usage.inputTokens, cachedRead),
  // The miss half, kept rather than dropped. It arrived here from the first
  // day ACP had a usage shape and went nowhere, which left the turn tail
  // dividing hits by input and calling the quotient cache health — a figure
  // that reads a cold turn and a small turn as the same thing. Absent stays
  // absent: an agent that does not report writes must not be shown a zero.
  ...(typeof usage.cachedWriteTokens === 'number'
    ? { cacheWriteTokens: splitInput ? cachedWrite : Math.min(usage.inputTokens, cachedWrite) }
    : {}),
  outputTokens: usage.outputTokens,
  reasoningOutputTokens: usage.thoughtTokens ?? 0,
  }
}

/**
 * A turn's tokens from the `_meta.quota` an agent answers a prompt with, in
 * ACP's own usage shape. Gemini CLI reports its usage there and nowhere else
 * — 0.59 sends no `usage` field and no `usage_update` — so until this was read
 * its sessions had no ring at all. Read by shape, not by agent: whoever sends
 * the same block is understood the same way.
 *
 * Both counts are sums over every model call the turn made, which is what
 * ACP's `usage` means too. There is no cache or thinking split in the block,
 * so none is claimed — the cache chip stays silent — and nothing in it says
 * how big the window is, so the ring is the dashed one. A turn answered
 * without a model call (a slash command the agent handles itself) reports
 * zeros, and is recorded as exactly that.
 */
const quotaUsageOf = (meta: AcpPromptMeta | null | undefined): AcpUsage | null => {
  const count = meta?.quota?.token_count
  const input = count?.input_tokens
  const output = count?.output_tokens
  if (!isTokenCount(input) || !isTokenCount(output)) return null
  return { totalTokens: input + output, inputTokens: input, outputTokens: output }
}

const isTokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

/**
 * A delegation's counts in the protocol's shape.
 *
 * Not routed through `tokenUsageOf`: ACP's own usage shape has no slot for
 * exactness, so composing the two silently produced an ordinary exact
 * `TokenUsage` and threw the floor away — a child whose output was still the
 * `message_start` placeholder then read as having produced one token rather
 * than at least one.
 *
 * Every field of the extension's usage is optional — an agent is allowed to
 * know less than the full shape — and a missing count is nothing, never a
 * guess.
 */
const delegationTokensOf = (usage: AcpDelegationUsage): TokenUsage => {
  const inputTokens = usage.inputTokens ?? 0
  const outputTokens = usage.outputTokens ?? 0
  return {
    totalTokens: usage.totalTokens ?? inputTokens + outputTokens,
    inputTokens,
    cachedInputTokens: Math.min(inputTokens, usage.cachedReadTokens ?? 0),
    ...(typeof usage.cachedWriteTokens === 'number'
      ? { cacheWriteTokens: Math.min(inputTokens, usage.cachedWriteTokens) }
      : {}),
    outputTokens,
    // Only the false case travels: absent means exact, and writing `true`
    // everywhere would make an ordinary reading look like a claim.
    ...(usage.outputExact === false ? { outputExact: false } : {}),
    reasoningOutputTokens: 0,
  }
}

const DELEGATION_STATUS: Readonly<Record<string, ItemStatus>> = {
  running: 'inProgress',
  completed: 'completed',
  failed: 'failed',
  stopped: 'failed',
}

/**
 * One delegation as a transcript row.
 *
 * `previous` is whatever already stood at this id — normally the tool call
 * that spawned it, occasionally an earlier version of this same row. Its
 * `startedAt` is kept, because the call is when the delegation began and the
 * push is merely when we heard about it.
 *
 * The child is a member of the call, keyed by its own session where the agent
 * named one and by the delegation's id where it did not. Claude Code runs a
 * sub-agent inside the parent's process, so there is no session to link into
 * and the row must not offer one; the extension leaves the door open for an
 * agent whose children are real conversations.
 */
const subagentItemOf = (
  id: ItemId,
  delegation: AcpDelegation,
  previous: AgentItem | null,
  observedAt?: number,
): Extract<AgentItem, { type: 'subagent' }> => {
  // What actually answered, falling back to what was asked for. A child may
  // fall back to another model, and a helper model may run inside it.
  const model = delegation.models?.[0] ?? delegation.requestedModel ?? null
  // Only worth a badge when the two disagree — "asked for opus, ran on
  // haiku" is a fact; repeating the model beside itself is furniture.
  const asked =
    delegation.requestedModel && delegation.requestedModel !== model
      ? `asked for ${delegation.requestedModel}`
      : null
  const usage = delegation.usage ? delegationTokensOf(delegation.usage) : null
  const startedAt = previous?.startedAt ?? delegation.startedAt ?? observedAt
  return {
    id,
    type: 'subagent',
    action: 'spawn',
    status: DELEGATION_STATUS[delegation.state ?? 'running'] ?? 'inProgress',
    ...(delegation.prompt ? { prompt: delegation.prompt } : {}),
    ...(model ? { model } : {}),
    members: [
      {
        sessionId: delegation.sessionId ?? delegation.id,
        nickname: delegation.label ?? delegation.id,
        role: asked,
        state: delegation.state ?? null,
        ...(model ? { model } : {}),
        ...(usage ? { usage } : {}),
        // Openable only where the agent named a conversation of its own.
        openable: typeof delegation.sessionId === 'string' && delegation.sessionId.length > 0,
      },
    ],
    ...(usage ? { usage } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(delegation.endedAt !== undefined ? { completedAt: delegation.endedAt } : {}),
  }
}

/**
 * The context composition an agent attached to a `usage_update`, narrowed to
 * what the protocol declares.
 *
 * Read defensively rather than trusted: `_meta` is by definition the slot
 * where anyone may put anything, so a segment without a positive token count
 * or a label is dropped, and a payload with nothing left is no breakdown at
 * all. Nothing here is derived — a runtime that reports two segments gets two
 * segments, and the missing third is the runtime's statement, not a gap to
 * fill in.
 */
const contextBreakdownOf = (meta: AcpUpdateMeta | null | undefined): ContextBreakdown | null => {
  const source = meta?.harnessdesk?.contextBreakdown
  if (!source) return null
  const segments: ContextSegment[] = []
  for (const segment of source.segments ?? []) {
    const tokens = segment.tokens
    const id = segment.id
    if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) continue
    if (typeof id !== 'string' || id.length === 0) continue
    segments.push({
      id,
      label: typeof segment.label === 'string' && segment.label.length > 0 ? segment.label : id,
      tokens,
      ...(typeof segment.count === 'number' && Number.isFinite(segment.count)
        ? { count: segment.count }
        : {}),
    })
  }
  if (segments.length === 0) return null
  return {
    segments,
    // Absent means approximate. An agent that has not thought about the
    // question has not earned the claim that its numbers are exact.
    approximate: source.approximate !== false,
    source: typeof source.source === 'string' && source.source.length > 0 ? source.source : 'the agent',
  }
}

const describeAcp = (error: unknown): string => {
  if (isRejectedApiKey(error)) return REJECTED_KEY_MESSAGE
  if (error instanceof AcpError && error.details) {
    return `${error.message}: ${error.details}`
  }
  return error instanceof Error ? error.message : String(error)
}

// A failed logout aliases its world to the world before it. Pending work may
// retain old nodes, so find iteratively and compress paths as they are read.
type AuthWorld = { parent?: AuthWorld; previous?: AuthWorld | undefined; pending?: boolean }

type AuthReceipt = { observation: SignInObservation; kind: 'login' | 'cli' | 'open' | 'probe' | 'refusal'; sequence: number; process?: number | undefined }
type AuthModeReceipt = { mode: 'key' | 'other'; ordinal: number; process?: number | undefined }
type AuthReceipts = { open?: AuthReceipt; strong?: AuthReceipt; strongAcp?: AuthReceipt; mode?: AuthModeReceipt; hostMode?: AuthModeReceipt }

/** The record's complete identity can differ even when its user-facing label is unchanged. */
export interface AcpAccountRecord extends Account {
  readonly recordKey?: string
}

type IdentityStatusRead = AcpAccountRecord | null | undefined | Promise<AcpAccountRecord | null | undefined>

function accountFromRecord({ recordKey: _key, ...account }: AcpAccountRecord): Account {
  return account
}

type LogoutRollback = {
  before: SignInObservation
  beforeAccount: AccountStatus | null
  beforeSignedOutIdentity: IdentityStatusRead
  beforeGeneration: number
  beforeObservation: number
}

function canonicalAuthWorld(world: AuthWorld): AuthWorld {
  let root = world
  while (root.parent) root = root.parent
  while (world.parent) {
    const next = world.parent
    world.parent = root
    world = next
  }
  return root
}

/**
 * What the agent's own answers have said about its sign-in. ACP has no
 * account query, so this is never asked; it is observed. A session that
 * opened is an agent that is signed in, whoever it is signed in as; a
 * `session/new` refused for want of authentication is an agent that is not,
 * in its own words. Until either has happened the answer is "unknown", which
 * the account surface keeps apart from "signed out" — the two used to be one
 * empty list, and the desk read it as the second.
 */
type SignInObservation =
  | { readonly state: 'unknown' }
  | { readonly state: 'observed' }
  /**
   * `signedOut` marks the desk's own sign-out, which is nothing the agent
   * said: a person can sign in again where the desk cannot see, so what the
   * agent's own record names afterwards may undo it. A refusal is the
   * agent's answer and carries no such mark.
   */
  | { readonly state: 'required'; readonly message: string; readonly signedOut?: true }

async function boundedProgramLookup<T>(lookup: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([lookup, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Program lookup timed out after 10 seconds.')), 10_000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

/** What a restart would cut off, in words, and when that is over; `outlasts` is work a person may give up. */
interface Held { readonly what: string; readonly until?: string; readonly outlasts?: true }
/** How often a changed secret that had to wait looks whether it still has to. */
const SECRET_LOOK_MS = 5_000
const TRANSPORT_RESTART = 'The installed agent now uses a different transport. Restart the runtime to use it. Close its conversations, then choose Recycle under Process resources.'
/**
 * What a sign-in method id gets so the desk can tell an ACP method from a
 * CLI's or a stored key's. `#observedAccount` mints them and `login()` reads
 * them back; the agent's own id is whatever follows.
 */
const ACP_METHOD = 'acp:'
/** A command's name without its folder or a Windows launcher's extension, as the host's `commandName` reads it: `/opt/bin/claude` and `claude.cmd` are both `claude`. */
const cliName = (command: string): string =>
  basename(command.replaceAll('\\', '/')).replace(/\.(?:exe|cmd|bat|com)$/i, '').toLowerCase()

/**
 * The package runners a registry-written row may name, and the install that
 * provides each. A runner fetches the agent's package on first start, so
 * when the runner itself is not found, the way forward is the provider's
 * install, not the agent's.
 */
const PACKAGE_RUNNERS: Readonly<Record<string, string>> = {
  npx: 'Node.js',
  uvx: 'uv',
}
/** What `env` and every shell exit with when the program they were asked to run is not on the PATH. */
const COMMAND_NOT_FOUND = 127
/** Said when the key an agent was told to use is taken away (`#authenticateWithStoredKey`). */
const KEY_REMOVED = 'Its key was removed. Sign in again, or store a key.'


/** The first sentence of what an agent said, for a line a person reads. */
export const firstSentence = (text: string): string => {
  const first = text.split('\n').map((part) => part.trim()).find((part) => part.length > 0) ?? ''
  // An agent's `error.data` that is neither a string nor `{details}` nor
  // `{message}` arrives as JSON after a colon — Qwen Code refuses with
  // `…authenticate first.: {"authMethods":[…]}`. The record is for a program,
  // and the sentence before it is the part a person reads. Only a record's
  // own opening is cut — `{"`, `[{`, `["` — so a reason an agent writes in
  // brackets, `[Errno 13] Permission denied`, is kept: it is the clue.
  const line = first.replace(/\s*:\s*(?:\{"|\[\{|\[").*$/, '').trim()
  const cut = line.search(/[.!?](\s|$)/)
  return (cut === -1 ? line : line.slice(0, cut + 1)).slice(0, 200)
}

/** One page of `session/list`. No `nextCursor` is the last page. */
interface AcpSessionPage {
  readonly sessions?: readonly AcpSessionRow[]
  readonly nextCursor?: string | null
}

/**
 * How many pages of `session/list` are read before the listing is given up.
 * Every agent measured answers in one page (Antigravity with 665 rows), so a
 * thousand is room for any paging to come and a bound on an agent that names
 * a fresh next page forever.
 */
const LISTING_PAGE_LIMIT = 1000
/** Reuses a recent listing across adjacent keystrokes; session changes invalidate it immediately. */
const SEARCH_LISTING_CACHE_MS = 1500

/**
 * A title that is only the conversation's own id — `Session <id>` — names
 * nothing, whichever agent wrote it: Antigravity stamps one on every unnamed
 * conversation in its store. Recognised by shape, never by which agent is
 * running (rule 8). The id it embeds is not always `row.sessionId` in full:
 * measured on the real, signed-in binary, a session known here as
 * `a5b55539-b2f3-415b-8dc0-6546bb707217` came back titled `Session
 * a5b55539` — only the first UUID segment. So the whole id matches, and so
 * does its first segment when that segment is a full UUID one (eight hex
 * characters); a shorter prefix (`Session 1`) is somebody's name.
 */
const isIdPlaceholder = (title: string, sessionId: string): boolean => {
  const named = /^Session (\S+)$/.exec(title)?.[1]?.toLowerCase()
  if (!named) return false
  const id = sessionId.toLowerCase()
  const head = id.split('-')[0] ?? ''
  return named === id || (named === head && /^[0-9a-f]{8}$/.test(head))
}

/**
 * What an agent calls a conversation, if that says anything.
 *
 * Not its own id, and not a summary it wrote of its own compacted history —
 * an agent whose name for an unnamed conversation is the beginning of the
 * transcript hands over `<summary> ## 1. Primary Request and Intent …` after a
 * compaction. Whichever agent it is, that is the agent talking to itself; the
 * row falls back to what the person asked.
 */
const titleOf = (row: AcpSessionRow): string | null => {
  const title = withoutCompaction(row.title?.trim() ?? '').trim()
  return title !== '' && !isIdPlaceholder(title, row.sessionId) ? title : null
}

const textOf = (block: AcpContentBlock): string => (block.type === 'text' ? block.text : '')

/**
 * Arguments that say nothing yet. A call announced before its input is known
 * arrives as `null` or `{}`; either way the later announcement's input is
 * the one worth keeping, and anything already substantive is not overwritten.
 */
const emptyArgs = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0)

/**
 * A raw tool output with its image bytes elided. The picture itself travels
 * as an image part beside this copy; keeping the base64 here too would ship
 * and store every screenshot twice.
 */
const withoutImageBytes = (raw: unknown): unknown =>
  Array.isArray(raw)
    ? raw.map((entry) => {
        const block = entry as { type?: unknown; data?: unknown; source?: unknown }
        if (block && typeof block === 'object' && block.type === 'image') {
          return { type: 'image', data: '(shown below)' }
        }
        return entry
      })
    : raw

/**
 * A replayed prompt block as the user content it was. An image comes back as
 * the bytes we sent, re-wrapped as the data URL the transcript renders; a
 * resource link is the file mention it stood for.
 */
/**
 * What an ACP agent's own CLI wraps around a prompt before sending it.
 *
 * Claude Code injects reminders and slash-command output into the message it
 * stores as the user's turn, and its desktop app pins a note to a screenshot
 * the person drew on before sending it; `claude-acp` already knows these
 * tags, but only to keep a session from being *named* after one. They are the
 * same species as Codex's ambient block: real context the model received, no
 * part of what anyone typed. The list is here rather than in `claude-acp`
 * because this is where an ACP transcript becomes items, and the layering
 * rule keeps adapters from importing each other.
 */
const ACP_ENVELOPE: PeelOptions = {
  tags: {
    'system-reminder': 'System reminder',
    'local-command-caveat': 'Slash command',
    'local-command-stdout': 'Command output',
    'local-command-stderr': 'Command output',
    'command-name': 'Slash command',
    'command-message': 'Slash command',
    'command-args': 'Slash command',
    // What the desktop app says about a picture the person drew on: the
    // sentence is about the image in the same message, so it folds beside it
    // rather than reading as something anyone typed.
    'preview-annotation-context': 'Annotated screenshot',
  },
}

/**
 * Add a replayed content block to the user message it belongs to, with the
 * agent's own scaffolding peeled off and kept beside the words.
 *
 * Per block, because that is how they arrive: the comment at the call site
 * records that a composed prompt replays as one chunk per part, so a wrapper
 * is a whole block rather than something spanning two.
 */
const withUserContent = (item: UserMessageItem, block: AcpContentBlock): UserMessageItem => {
  // Re-peel the accumulated blocks as one message. A desk wrapper may be its
  // own ACP content block, with the person's sentence arriving afterwards.
  const { content, context } = peelUserContent([...item.content, userContentOf(block)], ACP_ENVELOPE)
  const kept = [...item.context ?? [], ...context]
  return {
    ...item,
    content,
    ...(kept.length > 0 ? { context: kept } : {}),
  }
}

const IMAGE_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
}

/** The text of a `send`'s input, for a `NoticeItem`'s one `text` field — a standing order is always plain text. */
const plainTextOf = (input: readonly UserContent[]): string =>
  input.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')

const readLocalImageBlock = (
  targetPathOrUri: string,
  preferredName?: string,
): AcpContentBlock => {
  let resolvedPath = targetPathOrUri
  let uri = targetPathOrUri
  if (targetPathOrUri.startsWith('file://')) {
    try {
      resolvedPath = fileURLToPath(targetPathOrUri)
    } catch {
      resolvedPath = targetPathOrUri.replace(/^file:\/\//, '')
    }
  } else {
    uri = `file://${targetPathOrUri}`
  }

  const fileName = preferredName || resolvedPath.split('/').pop() || 'image'

  try {
    const ext = extname(resolvedPath).toLowerCase()
    const mimeType = IMAGE_MIME[ext]
    if (mimeType) {
      const stat = statSync(resolvedPath)
      if (stat.size <= MAX_IMAGE_BYTES) {
        const data = readFileSync(resolvedPath).toString('base64')
        return { type: 'image', data, mimeType }
      }
    }
  } catch {
    // missing, inaccessible, or non-file falls back to resource_link below
  }

  return { type: 'resource_link', uri, name: fileName }
}

const userContentOf = (block: AcpContentBlock): UserContent => {
  switch (block.type) {
    case 'image':
      return { type: 'image', url: `data:${block.mimeType || 'image/png'};base64,${block.data}` }
    case 'resource_link': {
      const path = block.uri.replace(/^file:\/\//, '')
      return { type: 'mention', name: block.name || path.split('/').pop() || path, path }
    }
    default:
      return { type: 'text', text: textOf(block) }
  }
}

/**
 * The sentence a chunk carries when the agent has marked it as its own
 * housekeeping rather than as speech — the echo of a slash command it ran,
 * a background task reporting back, a turn the person stopped.
 *
 * `_meta` is ACP's extension slot, and `harnessdesk.notice` is the key our
 * bridges set. An agent that says nothing there is taken at its word: what it
 * replays as a user message is read as one.
 */
/**
 * A decision on a permission request, as ACP's outcome. A question's answer
 * is an option too: the card answers with the chosen option ids per
 * question, and the one question a request carries has its answers, which
 * are options the agent offered. Several — a multi-select — travel as one id
 * joined with `+`, because ACP's outcome carries one; our Claude bridge
 * splits it again. (Codex's and Cursor's reviews of #50.) No decision — the
 * agent exited, the conversation closed — is a cancel.
 */
const permissionOutcome = (decision: ApprovalDecision | null): AcpPermissionOutcome => {
  if (decision?.type === 'option') return { outcome: 'selected', optionId: decision.optionId }
  const chosen = decision?.type === 'answers' ? (Object.values(decision.answers)[0] ?? []).filter(Boolean) : []
  return chosen.length > 0 ? { outcome: 'selected', optionId: chosen.join('+') } : { outcome: 'cancelled' }
}

/**
 * The question a permission request is really asking, when our Claude bridge
 * says so — in `_meta.harnessdesk.question`, or, for a transport that drops
 * `_meta`, as the tool call's own input: one `questions` entry with a
 * question and options. Anything else is a permission.
 */
const questionOf = (
  request: AcpPermissionRequest,
): { question: string; header: string; multiSelect: boolean; options: readonly { label?: string; description?: string }[] } | null => {
  const marker = (request._meta?.['harnessdesk'] as { question?: unknown } | undefined)?.question
  const rawInput = request.toolCall.rawInput as { questions?: unknown } | undefined
  const fromInput = Array.isArray(rawInput?.questions) ? rawInput.questions[0] : undefined
  const candidate = (typeof marker === 'object' && marker !== null ? marker : fromInput) as
    | { question?: unknown; header?: unknown; options?: unknown }
    | undefined
  if (!candidate || typeof candidate.question !== 'string' || !Array.isArray(candidate.options)) return null
  return {
    question: candidate.question,
    header: typeof candidate.header === 'string' ? candidate.header : '',
    multiSelect: (candidate as { multiSelect?: unknown }).multiSelect === true,
    options: candidate.options.map((option) => ({
      ...(typeof (option as { label?: unknown })?.label === 'string' ? { label: (option as { label: string }).label } : {}),
      ...(typeof (option as { description?: unknown })?.description === 'string'
        ? { description: (option as { description: string }).description }
        : {}),
    })),
  }
}

/** Picks as the agent may hear them: the host's own approvals control never leaves the host. */
const forTheAgent = (values: Readonly<Record<string, OptionValue>> | undefined): Record<string, OptionValue> => {
  const { [HOST_APPROVALS_OPTION_ID]: _hostHeld, ...rest } = values ?? {}
  return rest
}

/**
 * Mode ids an agent uses for a permission posture of its own — one that lets
 * it act without asking. A mode list says nothing about what a mode allows,
 * so these are the wire ids agents are known to send, and only the id is read
 * here. The risk a mode is marked with (high for one that skips every prompt,
 * elevated for Auto) is put on the list afterwards, in `recommendations.ts`,
 * and takes no part in this check. A mode list that offers one of these means
 * the agent holds its own control, and two never sit in one slot.
 */
const PERMISSION_MODE_IDS = new Set(['bypassPermissions', 'acceptEdits', 'dontAsk', 'yolo', 'autoEdit', 'auto_edit', 'auto-edit', 'autoApprove', 'auto_approve', 'full-access', 'full_access'])

/**
 * Mode ids in which the agent only reads and plans. A request made in one of
 * them can be the agent asking to leave it, whatever kind it carries, so it is
 * always the person's.
 */
const PLANNING_MODE_IDS = new Set(['plan', 'ask', 'architect', 'read-only', 'readonly', 'read_only'])

/** Whether the agent declares a permission control of its own: a `_permissions` option, or a permission mode. */
const agentHoldsPermissions = (options: readonly AcpConfigOption[], modes: AcpSessionModeState | null): boolean =>
  options.some((option) => acpCategory(option.id, option.category) === '_permissions' ||
    (acpCategory(option.id, option.category) === 'mode' && (option.options ?? []).some((choice) => PERMISSION_MODE_IDS.has(String(choice.value))))) ||
  (modes?.availableModes ?? []).some((mode) => PERMISSION_MODE_IDS.has(mode.id))

/** Whether the agent is planning: a request then may be its ask to stop, whatever kind it carries. */
const planning = (options: readonly ConfigOption[]): boolean =>
  options.some((option) => option.type === 'select' && (
    option.collaboration ? option.currentValue === option.collaboration.planValue
      : option.category === 'mode' && PLANNING_MODE_IDS.has(String(option.currentValue))))

/**
 * How a permission card names one of the agent's choices.
 *
 * ACP types every choice by its kind, and that kind is what the card acts on.
 * An agent that names a choice after its kind — "allow once", "reject once",
 * lower case — has said nothing the kind does not, and the card reads it in
 * the words every other runtime's card uses. A name that says more (a scope,
 * a server, a library to choose) is the agent's own and is kept, set in
 * sentence case.
 */
const PLAIN_CHOICES: Readonly<Record<string, string>> = {
  allow_once: 'Allow',
  allow_always: 'Always allow',
  reject_once: 'Deny',
  reject_always: 'Always deny',
}
const GENERIC_CHOICE = /^(?:(?:allow|approve|accept|reject|deny|decline)(?: once| always)?|always (?:allow|approve|accept|reject|deny|decline))$/i

export const permissionChoiceLabel = (option: { readonly name: string; readonly kind: string; readonly optionId: string }): string => {
  const name = option.name.trim()
  const plain = PLAIN_CHOICES[option.kind]
  if (plain && (GENERIC_CHOICE.test(name) || !name)) return plain
  return name ? `${name.charAt(0).toUpperCase()}${name.slice(1)}` : option.optionId
}

/**
 * A refusal that promises to take words. ACP has no field for them and no kind that says so — the option id is the
 * plain `reject-once` — so the agent's own name for the choice is the only place it is said.
 */
export const refusalWantsReason = (option: { readonly name: string; readonly kind: string }): boolean =>
  (option.kind === 'reject_once' || option.kind === 'reject_always') && /\btell\b.*\b(?:differently|instead|why)\b/i.test(option.name)

// A host in some other tool's input says nothing about the authority it needs.
// Reject ambiguous destinations and extra inputs rather than hiding them.
const sandboxSite = ({ title, kind, rawInput }: AcpToolCallUpdate): NetworkAccess | null => {
  if (title !== 'SandboxNetworkAccess' && kind !== 'SandboxNetworkAccess') return null
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return null
  const input = rawInput as Record<string, unknown>
  if (Object.keys(input).some(key => !['host', 'port', 'protocol'].includes(key))) return null
  const { host, port, protocol } = input
  if (typeof host !== 'string' || !host || host.length > 253 ||
      (!isIP(host) && !host.replace(/\.$/, '').split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) return null
  if (protocol !== undefined && (typeof protocol !== 'string' || !/^[a-z][a-z0-9+.-]*:?$/i.test(protocol))) return null
  if (port === undefined) return { host }
  const number = typeof port === 'string' && /^\d+$/.test(port) ? Number(port) : port
  return typeof number === 'number' && Number.isInteger(number) && number > 0 && number <= 65535 ? { host, port: number } : null
}

/**
 * A skill's shell command, as the bridge's PreSkillShellCommand hook claims
 * it. Trusted only from a bridge HarnessDesk ships, which strips the same
 * claim from every request it relays; the title never confers it.
 */
const skillShellOf = (request: AcpPermissionRequest): { readonly skill: string; readonly command: string } | null => {
  const marker = request._meta?.['harnessdesk'] as { skillShell?: unknown } | undefined
  const value = marker?.skillShell
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const shaped = value as { skill?: unknown; command?: unknown }
  return typeof shaped.skill === 'string' && shaped.skill.trim() && typeof shaped.command === 'string' && shaped.command.trim()
    ? { skill: shaped.skill.trim(), command: shaped.command }
    : null
}

/** Reads only the bridge's structured claim; titles and raw tool text never confer provenance. */
const flowBoardToolOf = (request: AcpPermissionRequest): { readonly server: 'harnessdesk'; readonly tool: string } | null => {
  const marker = request._meta?.['harnessdesk'] as { flowBoardTool?: unknown } | undefined
  const value = marker?.flowBoardTool
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const shaped = value as { server?: unknown; tool?: unknown }
  return shaped.server === 'harnessdesk' && typeof shaped.tool === 'string' && shaped.tool.startsWith('mcp__harnessdesk__')
    ? { server: 'harnessdesk', tool: shaped.tool }
    : null
}

const noticeOf = (update: Extract<AcpSessionUpdate, { sessionUpdate: 'user_message_chunk' }>): Pick<Extract<AgentItem, { type: 'notice' }>, 'text' | 'kind'> | null => {
  const marker = update._meta?.['harnessdesk']
  if (typeof marker !== 'object' || marker === null) return null
  if ((marker as { notice?: unknown }).notice !== true) return null
  const text = textOf(update.content).trim()
  // One kind may be named from outside: any other belongs to what the desk itself says.
  const kind = (marker as { kind?: unknown }).kind === AGENT_WORD_NOTICE ? AGENT_WORD_NOTICE : undefined
  return text.length > 0 ? { text, ...(kind ? { kind } : {}) } : null
}

/** How long a pick waits for the agent's own word on it (`#ownWord`). */
const OWN_WORD_MS = 500

/** Whether `work` settled, either way, before `ms` had passed. */
const settledWithin = async (work: Promise<unknown>, ms: number): Promise<boolean> => {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work.then(() => true, () => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), ms); timer.unref() }),
    ])
  } finally { clearTimeout(timer) }
}

/** Whether a replayed notice is what a turn the agent started itself opened with. */
const opensOwnTurn = (update: Extract<AcpSessionUpdate, { sessionUpdate: 'user_message_chunk' }>): boolean =>
  (update._meta?.['harnessdesk'] as { ownTurn?: unknown } | null | undefined)?.ownTurn === true

/** The rows a turn the agent started itself opens with, under the ids a replay of the same turn gives them. */
const ownTurnNotice = (id: TurnId, index: number, text: string): Extract<AgentItem, { type: 'notice' }> =>
  ({ id: itemId(index === 0 ? `${id}-notice` : `${id}-n${index}`), type: 'notice', text })

/**
 * The controls an answer names, laid over the ones held: each it names takes
 * the answer's value, and each it leaves out is kept where it was.
 *
 * ACP calls the answer to `session/set_config_option` the full set of
 * controls, and an agent that keeps to that loses nothing here. One that does
 * not is real: claude-acp answers a change to a control it keeps itself with
 * those controls alone, and read as the full set, that answer would take the
 * model and effort controls off the conversation. The cost runs the other
 * way, and is the smaller one: a control an agent really withdrew with such a
 * change stays drawn until it next announces its controls, which is taken
 * whole.
 */
const overlaid = (
  held: readonly AcpConfigOption[],
  answered: readonly AcpConfigOption[],
): readonly AcpConfigOption[] => {
  const named = new Map(answered.map((option) => [option.id, option]))
  return [
    ...held.map((option) => named.get(option.id) ?? option),
    ...answered.filter((option) => !held.some((one) => one.id === option.id)),
  ]
}

/**
 * What a conversation reports holding: its working folder first, then the folders its agent was told of. An agent that
 * was told of none, including one that was told to hold none, is not said to hold any.
 */
const heldFolders = (cwd: string, sent: { readonly additionalDirectories?: readonly string[] }): string[] | undefined =>
  sent.additionalDirectories?.length ? [cwd, ...sent.additionalDirectories] : undefined

/** The extra folders a handle was told when it was opened: what it reports holding beyond its own folder, which is first. */
const told = (session: AcpSession): string[] => (session.settings().workspaceRoots ?? []).slice(1)

/** Whether two lists name the same folders, in whatever order: what an agent holds is the set it was told. */
const sameFolders = (a: readonly string[], b: readonly string[]): boolean =>
  a.every((folder) => b.includes(folder)) && b.every((folder) => a.includes(folder))

/**
 * How an agent that guards the folders a conversation may change holds a write list: told in the open that makes the conversation,
 * and read back from the reply. Nothing is set on it, so there is no setting to put back. These are shown to a person, so none of
 * them names the agent.
 */
const ACP_GRANT_CONTROLS = {
  write: {
    settings: [],
    // What the Bash-ask probe measured (`script/probe/claude-bash-ask.mjs`, Claude Code 2.1.334, 2026-12-11): in nine of ten cases the
    // guard's ask for a command reached the person, whatever the mode, rule or hook that was set. Not measured: plan mode (the model ran
    // no command there, so the guard was never called), a helper's own commands (that row counted the main thread's calls as well, and
    // helpers are off under a list in any case), and any other version of the agent. `docs/decisions.md` has the ten cases.
    how: 'A guard before each tool blocks file edits outside these folders; commands ask you',
    includesCwd: true,
    folderOff: 'Turning this off stops edits in this folder for this agent.',
  },
} as const satisfies { readonly write: GrantControl }

/** What a person reads of a list nothing confirmed: it is asked, and it takes hold when the conversation is next opened. */
const WRITE_ROOTS_UNCONFIRMED = 'The agent did not confirm the folders it was given; they apply when the conversation is next opened.'

/** What an open carries in `_meta.harnessdesk` besides its environment: the ceiling its agent holds and the folders it may change. */
const openMeta = (ceiling: CeilingLevel | undefined, writeRoots: readonly string[] | null, testCheckout?: boolean): Record<string, unknown> =>
  ceiling || writeRoots
    ? { harnessdesk: { ...(ceiling ? { ceiling, ...(testCheckout ? { testCheckout: true } : {}) } : {}), ...(writeRoots ? { writeRoots: [...writeRoots] } : {}) } }
    : {}

/** What an open's reply says its agent holds of the folders it was told it may change, whatever that is. */
const echoedWriteRoots = (meta: unknown): unknown => {
  const harnessdesk = typeof meta === 'object' && meta !== null ? (meta as { harnessdesk?: unknown }).harnessdesk : undefined
  return typeof harnessdesk === 'object' && harnessdesk !== null ? (harnessdesk as { writeRoots?: unknown }).writeRoots : undefined
}

/** A list of folder names, or null for anything else. */
const stringList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((one): one is string => typeof one === 'string') ? value : null

/** The model a `model` control holds, when there is one holding a model id. */
const modelIn = (options: readonly AcpConfigOption[]): string | null => {
  const control = options.find((option) => option.id === 'model')
  return typeof control?.currentValue === 'string' && control.currentValue.trim() ? control.currentValue : null
}

/** The bridge's answer to "has the model asked for a tool yet", and where it says it can give one. */
const ACP_FIRST_TOOL = '_harnessdesk/before_first_tool'
const ACP_FIRST_TOOL_CAPABILITY = 'firstTool'
/** The bridge is a local process answering from memory: longer than this is no answer. */
const FIRST_TOOL_WAIT_MS = 2000

class AcpSession implements AgentSession {
  readonly id: SessionId
  readonly runtime
  readonly #host: AcpRuntime
  readonly #cwd: string
  /**
   * `[cwd, ...additionalDirectories]` as the agent was told them at the open,
   * or undefined when it was told none. ACP has no read-back for them, so this
   * is what was sent, never what the agent did with it.
   */
  readonly #workspaceRoots: readonly string[] | undefined
  #declaredModes: AcpSessionModeState | null = null
  #models: AcpModelState | null
  #declaredOptions: readonly AcpConfigOption[] = []
  /*
   * Every change to what the agent declares passes here, so the moment it
   * declares a permission control of its own the host's standing answer is
   * dropped. Withdrawn again later, the control comes back asking: an Allow
   * the person set before is never revived by the agent's own churn.
   */
  get #modes(): AcpSessionModeState | null { return this.#declaredModes }
  set #modes(next: AcpSessionModeState | null) {
    this.#declaredModes = next
    if (agentHoldsPermissions(this.#declaredOptions, next)) this.#approvals = 'ask'
  }
  get #configOptions(): readonly AcpConfigOption[] { return this.#declaredOptions }
  set #configOptions(next: readonly AcpConfigOption[]) {
    this.#declaredOptions = next
    if (agentHoldsPermissions(next, this.#declaredModes)) this.#approvals = 'ask'
  }
  /**
   * The person's standing answer to this agent's permission requests, held
   * here because the agent declares no control for it (`hostApprovalsOption`).
   * It starts at asking on every open, reopen after a restart and fork: only
   * the person, or a pick they saved, moves it.
   */
  #approvals: HostApprovals = 'ask'
  /**
   * How many times the agent has re-declared its controls on its own
   * (`config_option_update`), its model (`current_model_update`) and its mode (`current_mode_update`). A setter
   * compares before and after its call: whatever the agent announced while the
   * call was open is its word on where the pick landed, and is kept over the
   * value that was asked for (`setOption`).
   */
  readonly #announced = { options: 0, model: 0, mode: 0 }
  /**
   * Picks the agent took with an answer and nothing else. Some agents say where a pick landed only after that answer,
   * so the word on one may arrive while the call for the next is open and read as the word on that.
   */
  readonly #unsaid = { model: 0, mode: 0 }
  readonly #listening = new Set<() => void>()
  #turns: Turn[] = []
  #currentTurn: MutableTurn | null = null
  #turnCompletion: Promise<void> | null = null
  /** When the last turn that ran here ended, and whether a stop ended it; null before one has. */
  #ended: { readonly at: number; readonly stopped: boolean } | null = null
  /** What arrived in the tail of the last turn, in case the agent goes on past it (`#ownTurnFor`). */
  #held: { readonly at: number; readonly update: AcpSessionUpdate }[] = []
  /**
   * The delegations the agent's last list called running, or whose declared
   * spawn tools started them. Keep the source in this one collection: lists
   * replace their own entries, while tool-derived entries survive only a
   * cancelled root prompt and are cleared after any Stop attempt.
   */
  #runningDelegations: ReadonlyMap<string, 'tool' | 'list'> = new Map()
  /** Delegations a stop's close ended; a later list naming one running is a replay, not work. */
  readonly #endedByClose = new Set<string>()
  /** Whether the conversation was last said to be idle over running delegations. */
  #saidOutlasting = false
  #goal: SessionGoal | null = null
  #forkedFrom: SessionId | null = null
  #openingProblem: string | null = null
  /** What the agent has said about tokens, if anything. Null until it does. */
  #usage: SessionUsage | null = null
  /**
   * Set once a turn went by that nobody could account for.
   *
   * The chain cannot be read off the total alone, which is why this is a flag
   * rather than an inference: an empty total is the *start* of the chain, so an
   * unknown first turn would leave the next known one opening a fresh exact
   * count over a hole. Never cleared — a gap is permanent.
   */
  #writeChainBroken = false

  /** True while a turn is in flight. */
  get busy(): boolean {
    return this.#currentTurn !== null && !this.#replaying
  }

  /** A question is open, inside a turn or after it: ended, the agent would never hear the answer. */
  get waitsForAnswer(): boolean {
    return this.#pendingPermissions.size > 0
  }

  /** A stop still closes this conversation and opens it again. */
  get reopening(): boolean {
    return this.#reopening !== null
  }

  /** The agent's lists, whole at each push: its background tasks, and the sub-agents they last called running. */
  outlasting(): readonly string[] {
    const children = [...this.#runningDelegations.keys()]
    if (children.length === 0) return this.#host.runningTasks(this.id)
    const names = new Map(this.#turns.flatMap((turn) => turn.items)
      .flatMap((item) => (item.type === 'subagent' ? [[String(item.id), item.members[0]?.nickname] as const] : [])))
    return [...this.#host.runningTasks(this.id), ...children.map((id) => names.get(id) ?? 'a sub-agent')]
  }
  #counter = 0
  /** What answers each open approval: the person's decision, or `null` when nobody can answer any more. */
  readonly #pendingPermissions = new Map<
    ApprovalId,
    (decision: ApprovalDecision | null) => void
  >()
  /** The open approvals that are forms (`elicitation/create`), which a stop answers with a cancel at once. */
  readonly #pendingForms = new Set<ApprovalId>()
  /** The original call can ask twice, first for a command and then for a site. */
  readonly #permissionCalls = new Map<ApprovalId, { approval: Approval; toolCallId?: string; besideDeclineAt?: number }>()
  /** Tool calls the agent dropped, unanswered, as the person declined the request beside them. */
  readonly #droppedCalls = new Set<string>()
  /**
   * Tool calls the person refused. An agent answers a refusal with a failed tool call, the same as one that ran and
   * broke, and the turn then said "edited 1 file · 1 failed" for a file nobody wrote: a failure here is a decline.
   */
  readonly #refusedCalls = new Set<string>()

  #replaying = false
  /** A stop's close and reopen, while it runs; a send waits for it. */
  #reopening: Promise<boolean> | null = null
  /**
   * Where a stop's close and reopen stand: `closing` until the close has
   * ended, `opening` until the reopen answers. See `applyUpdate`.
   */
  #reopenPhase: 'closing' | 'opening' | null = null

  constructor(host: AcpRuntime, opened: AcpNewSessionResult, cwd: string, private readonly historyCwd = cwd, workspaceRoots?: readonly string[]) {
    this.#host = host
    this.id = makeSessionId(opened.sessionId)
    this.runtime = host.info.id
    this.#cwd = cwd
    this.#workspaceRoots = workspaceRoots
    this.#modes = opened.modes ?? null
    this.#models = opened.models ?? null
    this.#configOptions = flatConfigOptions(opened.configOptions)
  }

  /**
   * A session being loaded from the agent's store. Until `finishReplay`, the
   * updates that arrive are history being re-read, not work being done:
   * they fold into turns silently, and nothing is emitted to the window.
   */
  static forReplay(host: AcpRuntime, id: SessionId, cwd: string, historyCwd?: string, workspaceRoots?: readonly string[]): AcpSession {
    const session = new AcpSession(host, { sessionId: String(id) }, cwd, historyCwd, workspaceRoots)
    session.#replaying = true
    return session
  }

  static fromFork(host: AcpRuntime, opened: AcpNewSessionResult, cwd: string, source: Session, historyReliable = true, workspaceRoots?: readonly string[]): AcpSession {
    const session = new AcpSession(host, opened, cwd, undefined, workspaceRoots)
    session.#turns = historyReliable ? [...source.turns] : []
    session.#turnPrefix = `turn-f${randomUUID()}-`
    session.#partialHistory = !historyReliable || (source.partialHistory ?? false)
    session.#forkedFrom = source.id
    return session
  }

  blockOpening(message: string): void {
    this.#openingProblem = message
  }

  /** The same conversation, opened again after a stop: adopt what the open declared, quietly. */
  reopened(opened: AcpNewSessionResult): void {
    this.#modes = opened.modes ?? this.#modes
    this.#models = opened.models ?? this.#models
    this.#configOptions = opened.configOptions ? flatConfigOptions(opened.configOptions) : this.#configOptions
    // It was told the folders it held before, and says which it holds now: what it says of them is read back, never what it said.
    this.#writeRootsEchoed = echoedWriteRoots(opened._meta)
  }

  /** The folders the open that made this handle told its agent it may change, which are what it is read back against; null where it told none. */
  #writeRootsTold: readonly string[] | null = null
  /** What that open's reply said of them: believed only if it is exactly the list the agent was told. */
  #writeRootsEchoed: unknown = undefined

  get writeRootsTold(): readonly string[] | null {
    return this.#writeRootsTold
  }

  /** Records what an open told its agent of the folders it may change, and what its reply said it holds. */
  holdWriteRoots(told: readonly string[] | null, meta: unknown): void {
    this.#writeRootsTold = told
    this.#writeRootsEchoed = echoedWriteRoots(meta)
  }

  /**
   * The folders this conversation may change, as its agent holds them: those it was told when it was opened, and only if it says it
   * holds exactly those. An agent that said nothing, or said other folders, more or fewer, or did not say a list, is asked, and says
   * so in words a person reads. Its guard keeps no temporary folder, and starts no helper that could change what it may not: the
   * agent that stands the guard turns the tools that start one off.
   */
  async writeRoots(): Promise<WriteRootsReadback> {
    const told = this.#writeRootsTold
    const echoed = stringList(this.#writeRootsEchoed)
    return told !== null && echoed !== null && sameFolders(told, echoed)
      ? { roots: [...told], temporary: false, helpers: 'none', why: null }
      : { roots: [], temporary: false, helpers: 'none', why: WRITE_ROOTS_UNCONFIRMED }
  }

  /** The draft-options probe: a real session that never says anything. */
  static probe(host: AcpRuntime, opened: AcpNewSessionResult, cwd: string): AcpSession {
    const session = new AcpSession(host, opened, cwd)
    session.#replaying = true // never finished: the probe stays silent for life
    return session
  }

  /** The agent's own controls held now, by its names for them. */
  controlIds(): readonly string[] {
    return this.#configOptions.map(option => option.id)
  }

  /** Controls a pick had shown, once it is taken back: `overlaid` holds on to one an answer leaves out. */
  withdrawControls(ids: readonly string[]): void {
    if (ids.length > 0) this.#configOptions = this.#configOptions.filter(option => !ids.includes(option.id))
  }

  /**
   * Whether this session's turns begin at a reopen that replayed nothing.
   * Its turn ids then carry a mark of that reopen: numbering restarts with
   * the process, and a `turn-1` here would claim the desk's own `turn-1`
   * from before it.
   */
  #partialHistory = false
  /** A load replayed nothing: the first turn begun here makes the read partial (`finishReplay`). */
  #partialAtNextTurn = false
  #turnPrefix = 'turn-'
  #reservedTurnIds = new Set<TurnId>()

  reserveTurnIds(ids: readonly TurnId[]): void {
    this.#reservedTurnIds = new Set(ids)
  }

  finishReplay(loaded: AcpNewSessionResult, replayed = true): void {
    if (!replayed) {
      this.#partialHistory = true
      this.#turnPrefix = `turn-r${Date.now().toString(36)}-`
    } else if (this.#turns.length === 0 && this.#currentTurn === null && !this.#host.completeReplay) {
      // A load that brought nothing back, from an agent that does not vouch
      // its loads replay the whole record: one whose transcript cannot be read
      // back declares `loadSession` and opens the conversation empty. Numbered
      // from one, its next turn took the desk's own first turn — the reply ran
      // under the earlier prompt, replaced the earlier answer, and the new
      // prompt was never kept. What follows is numbered apart. The read stays
      // a plain empty one, which the desk fills from what it holds, until a
      // turn begins here: from then it begins at this reopen.
      this.#turnPrefix = `turn-r${Date.now().toString(36)}-`
      this.#partialAtNextTurn = true
    }
    // Close the trailing history turn, then adopt whatever the load declared.
    const open = this.#currentTurn
    if (open) {
      // A history that ends on a step with no result, with nothing after it, is
      // a turn cut off — by the app quitting or the process dying — not one
      // that finished: said so in one line, with the step no longer pending.
      // Only where the agent vouches that its replay is faithful. Decided
      // before the children are closed below, which would read a running
      // subagent as completed.
      const isStep = (item: AgentItem): item is Extract<AgentItem, { type: 'toolCall' | 'command' | 'subagent' }> =>
        item.type === 'toolCall' || item.type === 'command' || item.type === 'subagent'
      const last = open.items[open.items.length - 1]
      const cutOff = this.#host.replayShowsCutOff && last !== undefined && isStep(last) && last.status === 'inProgress'
      const pending = new Set<string>(cutOff ? open.items.filter(isStep).filter((item) => item.status === 'inProgress').map((item) => item.id) : [])
      // History keeps no stop reason, so replayed children read as completed.
      this.#finishToolDelegations(open, 'end_turn')
      this.#currentTurn = null
      const items = cutOff
        ? open.items.map((item): AgentItem => isStep(item) && pending.has(item.id) ? { ...item, status: 'failed' } : item)
        : [...open.items]
      this.#turns.push(cutOff
        ? {
            id: open.id,
            items,
            status: 'failed',
            error: { message: CUT_OFF_MESSAGE, code: 'interrupted' },
            interruptedItems: [...pending],
            startedAt: open.startedAt,
          }
        : {
            id: open.id,
            items,
            status: 'completed',
            startedAt: open.startedAt,
          })
    }
    // History says what ran then, not what runs now: the live session's next
    // list says that (one that arrived before this point was dropped with
    // the replay, and the next list or turn end corrects it). A child the
    // history left running is closed with an end nobody can name, still
    // inside the replay so only the snapshot below carries it; the next list
    // reopens it if it does still run.
    this.#strandDelegations()
    this.#replaying = false
    this.#runningDelegations = new Map()
    this.#saidOutlasting = false
    this.#modes = loaded.modes ?? this.#modes
    this.#models = loaded.models ?? this.#models
    this.#configOptions = loaded.configOptions ? flatConfigOptions(loaded.configOptions) : this.#configOptions
    this.#host.emit({ type: 'session/started', session: this.snapshot() })
  }

  settings(): SessionSettings {
    const declaredModel = this.#configOptions.find((option) => option.id === 'model')
    const model = declaredModel ? modelIn(this.#configOptions) : this.#models?.currentModelId
    return {
      cwd: this.#cwd,
      model: model ?? '',
      ...(this.#workspaceRoots?.length ? { workspaceRoots: [...this.#workspaceRoots] } : {}),
    }
  }

  /**
   * Both directions: modes become the `mode` select, and ACP's own config
   * options land unchanged — a select stays a select, while ACP's native
   * boolean and the older toggle spelling become HarnessDesk booleans. No
   * translation table, which is the point.
   */
  options(): readonly ConfigOption[] {
    const options: ConfigOption[] = []
    const declared = new Set(this.#configOptions.map((option) => option.id))
    if (this.#models && this.#models.availableModels.length > 0 && !declared.has('model')) {
      options.push({
        type: 'select',
        id: 'model',
        category: 'model',
        label: 'Model',
        currentValue: this.#models.currentModelId,
        choices: this.#models.availableModels.map((model) => ({
          value: model.modelId,
          label: model.name,
          ...(model.description ? { description: model.description } : {}),
        })),
      })
    }
    if (this.#modes && this.#modes.availableModes.length > 0 && !declared.has('mode')) {
      options.push({
        type: 'select',
        id: 'mode',
        category: 'mode',
        label: 'Mode',
        currentValue: this.#modes.currentModeId,
        choices: this.#modes.availableModes.map((mode) => ({
          value: mode.id,
          label: mode.name,
          ...(mode.description ? { description: mode.description } : {}),
        })),
      })
    }
    for (const wireOption of this.#configOptions) {
      // Saved Seats address the desk's effort control; the peer names its wire id.
      const option = this.#host.isUnifiedGrok && wireOption.id === 'reasoning_effort' && !declared.has('effort')
        ? { ...wireOption, id: 'effort', category: 'thought_level' } : wireOption
      // The agent says where its control belongs; an unfamiliar or absent
      // category lands under "More", which is what `other` means.
      const category = acpCategory(option.id, option.category)
      const metadata = option._meta?.['harnessdesk'] as { modelStatus?: unknown; recommendedValue?: unknown; notes?: unknown; collaboration?: { planValue?: unknown; actValue?: unknown }; carefulOrder?: unknown; risks?: unknown } | undefined
      // A peer's own ranking of its permission values (`SelectOption.carefulOrder`) and the risk of each, both
      // read only for values the option lists.
      const listed = new Set((option.options ?? []).flatMap(choice => 'value' in choice ? [String(choice.value)] : []))
      const carefulOrder = Array.isArray(metadata?.carefulOrder) && metadata.carefulOrder.every(value => typeof value === 'string' && listed.has(value))
        && new Set(metadata.carefulOrder).size === metadata.carefulOrder.length && metadata.carefulOrder.length > 0
        ? metadata.carefulOrder as string[] : undefined
      const risks = typeof metadata?.risks === 'object' && metadata.risks !== null ? metadata.risks as Record<string, unknown> : {}
      const riskOf = (value: string): { risk: 'high' | 'elevated' } | Record<string, never> =>
        risks[value] === 'high' || risks[value] === 'elevated' ? { risk: risks[value] } : {}
      const modelStatus = metadata?.modelStatus
      const recommendation = metadata?.recommendedValue
      const split = metadata?.collaboration
      const collaboration = typeof split?.planValue === 'string' && typeof split.actValue === 'string'
        && option.options?.some(choice => choice.value === split.planValue)
        && option.options.some(choice => choice.value === split.actValue)
        ? { planValue: split.planValue, actValue: split.actValue } : undefined
      // Read-only facts the agent states about its own option (`optionNotes`).
      const notes = Array.isArray(metadata?.notes)
        ? metadata.notes.filter((note): note is string => typeof note === 'string' && note.length > 0) : []
      const report = {
        ...(typeof modelStatus === 'string' && modelStatus ? { modelStatus } : {}),
        ...(notes.length > 0 ? { notes } : {}),
        ...(typeof recommendation === 'string' || typeof recommendation === 'boolean' ? { recommendedValue: recommendation } : {}),
      }
      if (option.type === 'toggle' || option.type === 'boolean') {
        options.push({
          type: 'boolean',
          id: option.id,
          category,
          ...report,
          label: option.name,
          ...(option.description ? { description: option.description } : {}),
          ...(option.disabled ? { disabled: option.disabled } : {}),
          ...(option.confirm ? { confirm: acpConfirm(option.confirm) } : {}),
          currentValue: option.currentValue === true,
        })
      } else {
        options.push({
          type: 'select',
          id: option.id,
          category,
          ...report,
          label: option.name,
          ...(option.description ? { description: option.description } : {}),
          ...(option.disabled ? { disabled: option.disabled } : {}),
          ...(option.confirm ? { confirm: acpConfirm(option.confirm) } : {}),
          ...(collaboration ? { collaboration } : {}),
          ...(carefulOrder ? { carefulOrder } : {}),
          currentValue: String(option.currentValue),
          choices: (option.options ?? []).map((choice) => ({
            value: choice.value,
            label: choice.value === 'xhigh' ? 'Extra high' : choice.name,
            ...(choice.description ? { description: choice.description } : {}),
            ...riskOf(choice.value),
            ...(choice.disabled ? { disabled: choice.disabled } : {}),
            ...aliasOf(choice, option.options ?? []),
            ...(choice._meta ? { _meta: choice._meta } : {}),
          })),
        })
      }
    }
    // An agent that declares nothing about permissions still asks over
    // `session/request_permission`; the host answers those, so the host's
    // own control stands in the Permissions slot. One the agent declares,
    // here or after any later change, takes the slot back.
    // A seat's conversation shows the control asking, with Allow greyed, and so does one held to limits a person stored: in the
    // seat's words where it is a seat, which stands under its ceiling first, and in the limits' words where it is not.
    if (this.#hostHoldsApprovals(options)) {
      options.push(this.#host.standsUnderCeiling(this.id)
        ? hostApprovalsOption('ask', this.#host.standsNarrowed(this.id) && !this.#host.standsUnderSeat(this.id) ? HOST_APPROVALS_LIMITS_REFUSAL : HOST_APPROVALS_CEILING_REFUSAL)
        : hostApprovalsOption(this.#approvals))
    }
    return options
  }

  markedOptions(): readonly ConfigOption[] { return markAcpOptions(this.options()) }

  /** Whether the agent left permissions to the host: it declares no control of its own for them. */
  #hostHoldsApprovals(declared: readonly ConfigOption[]): boolean {
    return !agentHoldsPermissions(this.#configOptions, this.#modes) &&
      !declared.some((option) => option.category === '_permissions' || option.id === HOST_APPROVALS_OPTION_ID)
  }

  /** Whether the Approvals control on this conversation is the host's own, not one the agent declared. */
  holdsHostApprovals(): boolean {
    return this.#approvalsHeld()
  }

  /**
   * Says whether the limits a person put on this conversation narrow it now, as the host holds it. Narrowed, nothing answers for
   * them here, so every request reaches the host, which holds it to those limits; what it was set to before is not what it stands on
   * now. Not, it stands as a conversation nothing limits: Allow is open to choose again, and is not on, since what it was turned
   * back to when the limits came is what it stays at. The window is told as it is for any change of the control, and not when
   * nothing changed.
   */
  standNarrowed(narrowed: boolean): void {
    const changed = this.#host.narrowSession(this.id, narrowed)
    const turnedBack = narrowed && this.#approvals !== 'ask'
    if (turnedBack) this.#approvals = 'ask'
    if (changed || turnedBack) this.#emit({ type: 'session/options', sessionId: this.id, options: this.options() })
  }

  /** Whether the host's approvals control is on this conversation right now. */
  #approvalsHeld(): boolean {
    return !this.#configOptions.some((entry) => entry.id === HOST_APPROVALS_OPTION_ID) &&
      this.options().some((option) => option.id === HOST_APPROVALS_OPTION_ID)
  }

  /**
   * The allow-once choice to answer a request with, when the person chose
   * not to be asked; null when the request goes to the person.
   *
   * Only an allow-once choice is ever taken, so the agent remembers nothing
   * past this one call — an always-allow can outlive the session, and on some
   * agents the conversation. A request is the person's when it is a question
   * (our bridge's shape, or any request offering more than one way to say
   * yes, which is a choice and not a permission), when it asks to switch
   * mode or arrives while the agent is planning (leaving a plan is a review,
   * not an access, and an agent may not type it `switch_mode`), when the
   * conversation stands under a seat's ceiling, or when the control is not
   * the host's to hold any more.
   */
  allowedWithoutAsking(request: AcpPermissionRequest): string | null {
    if (this.#approvals !== 'allow' || this.#reopenPhase || this.#host.standsUnderCeiling(this.id) || !this.#approvalsHeld()) return null
    if (questionOf(request) || request.toolCall.kind === 'switch_mode' || planning(this.options())) return null
    const once = request.options.filter((option) => option.kind === 'allow_once')
    return once.length === 1 ? once[0]!.optionId : null
  }

  /**
   * Asks the agent to move one control, and then holds what the agent says it
   * moved to — which is not always what was asked for.
   *
   * An agent may settle a pick somewhere else and answer the call without an
   * error. Cursor's bridge does it by design: a pick changes what is *wanted*,
   * and the session runs the nearest variant the family has, so thinking asked
   * of a variant without it runs without it. The bridge says so in a
   * `config_option_update` sent before its answer, and answers with nothing.
   * Writing the value asked for over that announcement, as this once did,
   * left the session reporting a variant it was not running — and every reader
   * above it repeated the claim as a fact: a seat's read-back, a flow's label,
   * the picker.
   *
   * So what a control holds once the call is answered is what the answer
   * names; failing that, what the agent announced while the call was open; and
   * only where the agent said nothing about it at all, the value asked for.
   * That last is the agent's claim, made by accepting the call without a word,
   * and not a reading of anything — an agent that settles a pick elsewhere and
   * never says so cannot be told from one that took it.
   */
  async setOption(id: string, value: OptionValue): Promise<void> {
    const option = findOption(this.options(), id)
    if (!option) {
      throw new OptionRefusedError(`${this.#host.agentName} has no session option named ${JSON.stringify(id)}.`, id, value, true)
    }
    const refusal = refuseOptionValue(option, value)
    if (refusal) throw new OptionRefusedError(refusal, id, value, false)
    // The host's own control never reaches the agent: it is answered here.
    // An agent that declares a control under the host's id is refused, never
    // written to, so a remembered Allow cannot land on a control of its own.
    if (id === HOST_APPROVALS_OPTION_ID) {
      if (!this.#approvalsHeld()) throw new OptionRefusedError('The agent holds its own permission control.', id, value, false)
      this.#approvals = value === 'allow' ? 'allow' : 'ask'
      this.#emit({ type: 'session/options', sessionId: this.id, options: this.options() })
      return
    }
    // A config option takes precedence over ACP's v1 modes when both expose
    // the same id. `options()` already follows that rule; route the write
    // through the same source the composer displayed.
    const declared = this.#configOptions.find((entry) => entry.id === id) ??
      (this.#host.isUnifiedGrok && id === 'effort' ? this.#configOptions.find(entry => entry.id === 'reasoning_effort') : undefined)
    const configId = declared?.id ?? id
    if (id === 'mode' && this.#modes && !declared) {
      const before = this.#announced.mode, unsaid = this.#unsaid.mode
      await this.#host.connectionFor(this.id).request('session/set_mode', {
        sessionId: this.id,
        modeId: value,
      })
      if (this.#announced.mode === before) {
        this.#modes = { ...this.#modes, currentModeId: value as string }
        this.#unsaid.mode++
      } else if (unsaid) await this.#ownWord(() => this.#modes?.currentModeId === value)
    } else if (id === 'model') {
      // Picking the model a session already runs is a no-op worth skipping:
      // Claude Code records every model change as a `/model` command in its
      // own transcript, and that echo is read back on the next open.
      const modelOption = this.#configOptions.find((entry) => entry.id === 'model')
      const currentModel = modelOption ? modelIn(this.#configOptions) : this.#models?.currentModelId
      if (currentModel === value) return
      const before = { ...this.#announced }, unsaid = this.#unsaid.model
      const response = await this.#host.connectionFor(this.id).request<{
        configOptions?: readonly AcpConfigOption[] | null
        models?: AcpModelState | null
      } | null>(modelOption ? 'session/set_config_option' : 'session/set_model',
        modelOption
          ? { sessionId: this.id, configId: 'model', value }
          : { sessionId: this.id, modelId: value },
      )
      /* One model, which an agent may keep twice: as its model list, and as a
         `model` control beside it. What it says on either channel is its word
         on both, so a channel it said nothing on takes the model it said on
         the other — never the value asked for, which it once took even when
         the agent had announced the model settled elsewhere, leaving the
         control a seat reads back holding the request. The value asked for
         stands only where the agent said nothing about the model at all, and
         that is its claim, as for every other control. */
      const optionsSaid = response?.configOptions != null || this.#announced.options !== before.options
      const listSaid = response?.models != null || this.#announced.model !== before.model
      if (!optionsSaid && !listSaid) this.#unsaid.model++
      else if (unsaid && !optionsSaid && response?.models == null) await this.#ownWord(() => this.#models?.currentModelId === value)
      const announced =
        (this.#announced.options !== before.options ? modelIn(this.#configOptions) : null) ??
        (this.#announced.model !== before.model ? (this.#models?.currentModelId ?? null) : null)
      // A model decides which controls exist, so an answer listing them is the list.
      if (response?.configOptions) this.#configOptions = flatConfigOptions(response.configOptions)
      if (response?.models) this.#models = response.models
      const settled =
        modelIn(flatConfigOptions(response?.configOptions)) ?? response?.models?.currentModelId ?? announced ?? (value as string)
      if (!optionsSaid) {
        this.#configOptions = this.#configOptions.map((entry) =>
          entry.id === 'model' ? { ...entry, currentValue: settled } : entry,
        )
      }
      if (!listSaid && this.#models) this.#models = { ...this.#models, currentModelId: settled }
      this.#emit({ type: 'session/settings', sessionId: this.id, settings: this.settings() })
    } else {
      const before = this.#announced.options
      const response = await this.#host.connectionFor(this.id).request<{
        configOptions?: readonly AcpConfigOption[] | null
      } | null>('session/set_config_option', {
        sessionId: this.id,
        // ACP's field is `configId` (SessionConfigId); the SDK's validator
        // rejects anything else with "Invalid params". Boolean options also
        // carry their ACP-native type so the official SDK accepts the value.
        configId,
        ...(declared?.type === 'boolean' ? { type: 'boolean' as const } : {}),
        value,
      })
      const answered = response?.configOptions ? flatConfigOptions(response.configOptions) : null
      if (answered) this.#configOptions = overlaid(this.#configOptions, answered)
      const said = this.#announced.options !== before || (answered?.some((entry) => entry.id === configId) ?? false)
      if (!said) {
        this.#configOptions = this.#configOptions.map((entry) =>
          entry.id === configId ? { ...entry, currentValue: value as string | boolean } : entry,
        )
      }
    }
    this.#emit({ type: 'session/options', sessionId: this.id, options: this.options() })
  }

  /**
   * Gives the agent a moment to say where this pick landed, when what it said during the call was another value and an
   * earlier pick had gone without a word. What it said last is kept either way: never the value asked for over its word.
   */
  async #ownWord(landed: () => boolean): Promise<void> {
    if (landed()) return
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); this.#listening.delete(heard); resolve() }
      const heard = (): void => { if (landed()) done() }
      const timer = setTimeout(done, OWN_WORD_MS)
      this.#listening.add(heard)
    })
  }

  /**
   * One prompt at a time.
   *
   * ACP's `session/update` carries a session id and nothing else — there is no
   * field tying a chunk to the prompt that caused it — so with two prompts in
   * flight on one session nothing can say which turn a chunk belongs to. The
   * single `#currentTurn` slot is that fact written down, and a second `send`
   * used to overwrite it: the first turn was stranded `inProgress` for ever
   * (`#finishTurn` bails on the id mismatch) and *both* answers folded into
   * the newest turn's one message item, spliced end to end with no separator.
   * That is what put an agent's reply in a room twice, reading
   * "…alerting on.Idempotent on the…" — one answer's tail against the other's
   * head, with the word boundary as the only sign of a seam.
   *
   * Refused rather than held: waiting for a turn to end is the host's message
   * queue one layer up, which already single-flights a send and knows what the
   * person meant by typing two things. A second queue down here could only
   * disagree with it. `busy` is false while a loaded session's history is
   * being replayed, which is a turn re-read rather than one in flight.
   */
  async send(input: readonly UserContent[], opts?: { readonly recordAs?: 'user' | 'notice'; readonly noticeKind?: 'agentBrief'; readonly signal?: AbortSignal }): Promise<TurnId> {
    return this.#send(input, opts)
  }

  async #send(input: readonly UserContent[], opts?: { readonly recordAs?: 'user' | 'notice'; readonly noticeKind?: 'agentBrief'; readonly signal?: AbortSignal }, control?: { method: string; params: Record<string, unknown> }, promptMeta?: Record<string, unknown>): Promise<TurnId> {
    // A stop still closing and reopening the session: the prompt goes to the reopened one.
    if (this.#reopening) await this.#reopening
    // Nothing is awaited from here to the prompt going out: a send withdrawn before it starts sends nothing.
    if (opts?.signal?.aborted) throw opts.signal.reason
    this.#host.assertTransportCurrent()
    if (this.#openingProblem) throw new Error(this.#openingProblem)
    // A turn the agent opened itself while this message was on its way: the
    // message goes into it, as a steer would, rather than being refused for a
    // turn nobody could see coming.
    if (this.busy && this.#currentTurn?.own && !control) return this.#joinOwnTurn(this.#currentTurn, input, opts?.recordAs ?? 'user', promptMeta)
    if (this.busy) {
      throw new Error(
        `${this.#host.agentName} is still working on the last message; wait for the turn to end, or interrupt it.`,
      )
    }
    const id = this.#mintTurnId()
    // A standing order is real input — the model reads it whole — but not a
    // person's words, so it is not recorded as the person's turn. Same fact
    // `NoticeItem` already carries for a `/model` echo: housekeeping, not speech.
    const userItem: AgentItem =
      opts?.recordAs === 'notice'
        ? {
            id: itemId(`${id}-user`), type: 'notice', text: plainTextOf(input),
            ...(opts.noticeKind ? { kind: opts.noticeKind } : {}),
            startedAt: Date.now(),
          }
        : (() => {
            const { content, context } = peelUserContent(recordDeskInput(input), ACP_ENVELOPE)
            return {
              id: itemId(`${id}-user`),
              type: 'userMessage',
              content,
              ...(context.length > 0 ? { context } : {}),
              startedAt: Date.now(),
            }
          })()
    const turn: MutableTurn = { id, model: sessionModel({ settings: this.settings() }), items: [userItem], startedAt: Date.now() }
    this.#currentTurn = turn
    this.#host.emit({
      type: 'turn/started',
      sessionId: this.id,
      turn: { id, items: [...turn.items], status: 'inProgress', startedAt: turn.startedAt },
    })
    this.#host.emit({ type: 'session/status', sessionId: this.id, status: { type: 'active' } })

    this.#drive(turn, input, control, promptMeta)
    return id
  }

  /** The id of the next live turn: never one the desk already holds for another. */
  #mintTurnId(): TurnId {
    let id = turnId(`${this.#turnPrefix}${++this.#counter}`)
    if (this.#reservedTurnIds.has(id)) {
      this.#turnPrefix = `turn-r${randomUUID()}-`
      id = turnId(`${this.#turnPrefix}${this.#counter}`)
    }
    if (this.#partialAtNextTurn) {
      this.#partialAtNextTurn = false
      this.#partialHistory = true
    }
    return id
  }

  /** Sends the prompt that `turn` is for: from here the prompt's own answer ends the turn. */
  #drive(turn: MutableTurn, input: readonly UserContent[], control?: { method: string; params: Record<string, unknown> }, promptMeta?: Record<string, unknown>): void {
    this.#held = []
    const prompt = this.#prompt(input)

    // Where the agent's own usage record stands before the turn, for an agent
    // that counts there rather than on the wire: what it gains from here on
    // is this turn's.
    const mark = this.#markRecord()

    // ACP's prompt resolves when the *turn* ends; the send contract resolves
    // on acceptance. Fire, return, and settle the turn when the agent does —
    // including when it dies, which must fail the turn, never strand it.
    this.#turnCompletion = this.#host.connectionFor(this.id)
      .request<AcpPromptResponse>(control?.method ?? 'session/prompt', control?.params ?? { sessionId: this.id, prompt, ...(promptMeta ? { _meta: promptMeta } : {}) }, undefined, () => { turn.answered = true })
      .then(async (response) => {
        // A structured goal control may start its own prompt if the original
        // prompt ended while that request was in flight. Keep its updates in
        // the tracked turn until every accepted control has settled.
        while (turn.controls?.size) await Promise.allSettled([...turn.controls])
        // The turn's tokens land before the turn does, so the finished turn's
        // tail already has them to show. ACP's own field first; an agent that
        // counts in the extension slot instead is read from there, and one
        // that says nothing at all, from its own record if it keeps one.
        const usage = response.usage ?? quotaUsageOf(response._meta) ?? this.#recordedSince(mark)
        if (usage) this.#recordTurnUsage(usage, response._meta?.harnessdesk?.inputTokensAreUncached === true)
        // A turn nobody could account for is not the one before it: its figures
        // are unknown, so the last turn shows none rather than the previous
        // turn's under this one's name. For every runtime, not only the ones
        // that keep a record of their own — an agent that reports usage on some
        // turns and not others is the commoner shape, and it was the one left
        // showing turn one's tokens and cache chip under turn two (#159).
        else this.#forgetLastTurn()
        // Goal control replies omit the inner prompt's stop reason. Preserve
        // a cancellation the host requested instead of reading {} as success.
        this.#finishTurn(turn, (control || turn.goalControlled) && turn.interruptRequested ? 'cancelled' : response.stopReason)
      })
      .catch((error: unknown) => {
        this.#refuseTurn(turn, error)
        if (control) throw error
      })
    // A control's result is internal turn bookkeeping, not setter acceptance.
    // Keep its rejection observable to races, with an attached handler always.
    void this.#turnCompletion.catch(() => {})
  }

  // ---------------------------------------------- turns the agent starts itself

  /**
   * The agent says a turn it started itself began or ended. One that begins
   * while a prompt's turn is open is that turn going on (the agent holds a
   * prompt open for work it started), so it opens nothing, and its end closes
   * nothing either.
   */
  ownTurnChanged(changed: AcpOwnTurnChanged): void {
    if (this.#replaying || this.#reopenPhase !== null) return
    const turn = this.#currentTurn
    // The prompt was answered and its turn is about to close: this one is next.
    if (turn?.answered && (changed.state === 'started' || this.#next.length > 0)) { this.#next.push({ own: changed }); return }
    if (changed.state === 'started') {
      if (!turn) this.#openOwnTurn(true, Array.isArray(changed.notices) ? changed.notices.filter((text): text is string => typeof text === 'string' && text.trim() !== '') : [])
      return
    }
    if (changed.state !== 'ended' || !turn?.own) return
    if (changed.usage) this.#recordTurnUsage(changed.usage, changed.inputTokensAreUncached === true)
    else this.#forgetLastTurn()
    if (turn.interruptRequested) this.#finishTurn(turn, 'cancelled')
    else if (typeof changed.error?.message === 'string') this.#refuseTurn(turn, new AcpError(changed.error.message, undefined, undefined, undefined, changed.error.data))
    else this.#finishTurn(turn, changed.stopReason)
  }

  /** The agent went on with the running turn on another model (`ACP_MODEL_NOTIFICATION`). */
  modelMoved({ model, takenBack, effortless }: AcpTurnModel): void {
    if (this.#replaying || !this.#currentTurn || typeof model !== 'string' || !model) return
    this.#host.emit({
      type: 'turn/model', sessionId: this.id, turnId: this.#currentTurn.id, model,
      ...(takenBack === true ? { takenBack: true as const } : {}), ...(effortless === true ? { effortless: true as const } : {}),
    })
  }

  /** The agent is sending a failed request again by itself: said while it lasts, and only of a turn that is running. */
  retrying({ attempt, of }: AcpTurnRetrying): void {
    if (this.#replaying || !this.#currentTurn) return
    const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0
    this.#host.emit({
      type: 'error',
      sessionId: this.id,
      error: { message: 'Trying again', code: 'unknown', retrying: true, retry: { ...(count(attempt) ? { attempt } : {}), ...(count(of) ? { of } : {}) } },
    })
  }

  /** What came after the answer to a prompt whose turn has not closed yet, once the agent said it started a turn. */
  #next: ({ readonly own: AcpOwnTurnChanged } | { readonly update: AcpSessionUpdate })[] = []
  #takeNext(): void {
    for (const next of this.#next.splice(0)) {
      if ('own' in next) this.ownTurnChanged(next.own)
      else this.applyUpdate(next.update)
    }
  }

  /**
   * Opens a turn nobody's message asked for: a background command the agent
   * was waiting on ended, and it went back to work. It is a turn like any
   * other from here, so Stop, approvals, the queue and what is told when it
   * ends all work as they do for one the person started.
   */
  #openOwnTurn(announced: boolean, notices: readonly string[]): MutableTurn {
    const id = this.#mintTurnId()
    let settle = (): void => {}
    this.#turnCompletion = new Promise<void>((resolve) => { settle = resolve })
    const turn: MutableTurn = {
      id,
      model: sessionModel({ settings: this.settings() }),
      items: notices.map((text, index) => ownTurnNotice(id, index, text)),
      startedAt: Date.now(),
      own: { announced, settle },
    }
    this.#currentTurn = turn
    this.#host.emit({
      type: 'turn/started',
      sessionId: this.id,
      turn: { id, items: [...turn.items], status: 'inProgress', startedAt: turn.startedAt },
    })
    this.#host.emit({ type: 'session/status', sessionId: this.id, status: { type: 'active' } })
    const held = this.#held
    this.#held = []
    for (const { update } of held) this.applyUpdate(update)
    for (const done of [...this.#awaitingOwnTurn]) done()
    this.#awaitQuiet(turn)
    return turn
  }

  /**
   * The turn an update belongs to when no turn is open: a new one, if this is
   * the agent working on its own, and none if it is a late word of the last.
   *
   * An agent that says when its own turns begin is taken at its word, so
   * without that word nothing opens one. For the others: an update that names
   * a step or a message of a turn that ended is that turn's; so is whatever
   * comes in the short tail after a turn ends, unless the agent goes on past
   * it, in which case what was held is the start of the new turn and is put
   * back in front of it.
   */
  #ownTurnFor(update: AcpSessionUpdate): MutableTurn | null {
    const ended = this.#ended
    // How a held step goes on is held with it: put back without its end, it would run for ever and keep the turn open.
    if (update.sessionUpdate === 'tool_call_update' && this.#held.some((held) => held.update.sessionUpdate === 'tool_call' && held.update.toolCallId === update.toolCallId)) {
      const ends = update.status === 'completed' || update.status === 'failed'
      if (ends || this.#held.length < OWN_TURN_HELD_MAX) this.#held.push({ at: Date.now(), update })
      return null
    }
    if (this.#replaying || this.#host.saysOwnTurns || !ended || !OWN_TURN_UPDATES.has(update.sessionUpdate)) return null
    if (update.sessionUpdate === 'tool_call') {
      if (this.#turns.some((turn) => turn.items.some((item) => item.id === update.toolCallId))) return null
    } else if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk') {
      if (typeof update.messageId === 'string' && update.messageId === this.#lastMessageId) return null
      if (textOf(update.content).trim() === '' && this.#held.length === 0) return null
    }
    const now = Date.now()
    const { tailMs, stoppedTailMs, quietMs } = this.#host.ownTurnTimings
    // A word held long before this one was a tail after all.
    if (this.#held.length > 0 && now - this.#held.at(-1)!.at > quietMs) this.#held = []
    if (now - ended.at < (ended.stopped ? stoppedTailMs : tailMs)) {
      if (this.#held.length < OWN_TURN_HELD_MAX) this.#held.push({ at: now, update })
      return null
    }
    return this.#openOwnTurn(false, [])
  }

  readonly #awaitingOwnTurn = new Set<() => void>()
  /**
   * For a request with no turn open, from an agent that says when its own
   * begin: settles once one does, or after a short wait. A request that is
   * no turn's (a background child's) is then put as it came.
   */
  ownTurnOpening(): Promise<void> | null {
    if (this.#replaying || this.#reopenPhase !== null || !this.#host.saysOwnTurns) return null
    if (this.#currentTurn ? this.#next.length === 0 : !this.#ended) return null
    return new Promise((resolve) => {
      const done = (): void => { clearTimeout(timer); this.#awaitingOwnTurn.delete(done); resolve() }
      const timer = setTimeout(done, OWN_TURN_ASK_MS)
      this.#awaitingOwnTurn.add(done)
    })
  }

  /** An agent that asks for something long after its turn ended, and never says when its own begin, is working again. */
  #ownTurnForAsk(): void {
    if (this.#currentTurn || this.#replaying || this.#host.saysOwnTurns || !this.#ended) return
    const { tailMs, stoppedTailMs } = this.#host.ownTurnTimings
    if (Date.now() - this.#ended.at >= (this.#ended.stopped ? stoppedTailMs : tailMs)) this.#openOwnTurn(false, [])
  }

  /** The message id of the last text the last turn wrote, by which a late chunk of it is known. */
  #lastMessageId: string | null = null

  /** Ends a turn the agent never announced once it has been quiet with nothing running and nothing asked. */
  #awaitQuiet(turn: MutableTurn): void {
    if (!turn.own || turn.own.announced || this.#currentTurn !== turn) return
    clearTimeout(turn.own.timer)
    turn.own.timer = setTimeout(() => {
      if (this.#currentTurn !== turn || !turn.own) return
      const working = this.#pendingPermissions.size > 0 ||
        turn.items.some((item) => 'status' in item && item.status === 'inProgress')
      if (working) { this.#awaitQuiet(turn); return }
      this.#forgetLastTurn()
      this.#finishTurn(turn, 'end_turn')
    }, this.#host.ownTurnTimings.quietMs)
    turn.own.timer.unref?.()
  }

  /**
   * A message for a turn the agent started itself. There is no prompt of ours
   * for a steer to reach, so the words go as one, at once, and it joins the
   * work: the turn stays the one on screen, and from here it ends when that
   * prompt is answered.
   */
  #joinOwnTurn(turn: MutableTurn, input: readonly UserContent[], recordAs: 'user' | 'notice', promptMeta?: Record<string, unknown>): TurnId {
    const settle = turn.own?.settle
    clearTimeout(turn.own?.timer)
    delete turn.own
    this.#recordJoined(turn, input, recordAs)
    this.#drive(turn, input, undefined, promptMeta)
    void this.#turnCompletion?.then(settle, settle)
    return turn.id
  }

  /** Ends a turn the agent refused or broke off, in the host's words where it has some. */
  #refuseTurn(turn: MutableTurn, error: unknown): void {
    this.#host.refusedForSignIn(error)
    const code = classifyAcpError(error)
    // A limit or a refused sign-in is said in the host's words; the agent's own (often a provider's JSON) is read, never shown.
    const noModels = code === 'modelUnavailable' && isNoModelsRefusal(error)
    const gaveUp = gaveUpOf(error, code, this.#host.agentName)
    const message = code === 'credits' || code === 'rateLimit' ? limitRefusalWords(this.#host.agentName, code, error)
      : code === 'auth' ? isRejectedApiKey(error) ? REJECTED_KEY_MESSAGE : signedOutMessage(this.#host.agentName)
      : gaveUp ? gaveUp.message
      : noModels ? noModelsAvailableMessage(this.#host.agentName)
      : code === 'modelUnavailable' ? 'This model is not available to your account.' : describeAcp(error)
    const resetsAt = statedLimitReset(error, code)
    const billing = isBillingRefusal(code, error), limit = refusedLimit(error, code)
    this.#failTurn(turn, message, code, {
      ...(resetsAt !== undefined && !billing ? { resetsAt } : {}),
      ...(billing ? { billing: true } : {}),
      ...(limit ? { limit } : {}),
      ...(code === 'modelUnavailable' && !noModels ? { providerReason: modelRefusalDetails(error) } : {}),
      ...(gaveUp?.reason ? { providerReason: gaveUp.reason } : {}),
    })
  }

  #prompt(input: readonly UserContent[]): AcpContentBlock[] {
    return input.flatMap((content): AcpContentBlock[] => {
      if (content.type === 'text') return [{ type: 'text', text: content.text }]
      if (content.type === 'image') {
        if (content.url.startsWith('data:')) {
          const [meta, data] = content.url.split(',', 2)
          return data
            ? [{ type: 'image', data, mimeType: meta?.replace(/^data:|;base64$/g, '') ?? 'image/png' }]
            : []
        }
        if (content.url.startsWith('file://')) {
          return [readLocalImageBlock(content.url, content.name)]
        }
        return [{
          type: 'resource_link',
          uri: content.url,
          name: content.name || content.url.split('/').pop()?.split('?')[0] || 'image',
        }]
      }
      if (content.type === 'localImage') {
        return [readLocalImageBlock(content.path)]
      }
      if (content.type === 'mention' || content.type === 'skill') {
        return [{ type: 'resource_link', uri: `file://${content.path}`, name: content.name }]
      }
      return []
    })
  }

  async steer(input: readonly UserContent[], opts?: { readonly relayed?: boolean; readonly joinOnly?: boolean }): Promise<void> {
    return this.#steer(input, 'user', opts?.relayed === true, opts?.joinOnly === true)
  }

  /** Asked of the process this conversation runs in. No answer, or none it can give, is false. */
  async beforeFirstTool(caller: string): Promise<boolean> {
    if (!this.#host.tellsFirstTool) return false
    try {
      const answer = await this.#host.connectionFor(this.id).request<{ beforeFirstTool?: unknown }>(ACP_FIRST_TOOL, { caller }, FIRST_TOOL_WAIT_MS)
      return answer.beforeFirstTool === true
    } catch {
      return false
    }
  }

  /**
   * `relayed` rides on the steering request's `_meta.steering.synthetic`:
   * words no person typed into this conversation. An agent that tells the
   * two apart marks them so; one that does not ignores the key.
   */
  async #steer(input: readonly UserContent[], recordAs: 'user' | 'notice', relayed = false, joinOnly = false): Promise<void> {
    if (!this.#host.info.capabilities.steer) throw new Error(`${this.#host.agentName} cannot steer a running turn; interrupt it instead.`)
    const turn = this.#currentTurn
    if (!turn || !this.busy) throw new Error('There is no running turn to steer.')
    // The same mark a steer falls back to below, for the same reason.
    if (turn.own) { this.#joinOwnTurn(turn, input, recordAs, relayed ? { harnessdesk: { synthetic: true } } : undefined); return }
    const completion = this.#turnCompletion
    const response = await this.#host.connectionFor(this.id).request<{ outcome: string }>(ACP_STEER, {
      sessionId: this.id, prompt: this.#prompt(input), _meta: { steering: { idleBehavior: 'promptRequired', ...(relayed ? { synthetic: true } : {}) } },
    })
    if (response.outcome === 'promptRequired') {
      await completion?.catch(() => {})
      if (joinOnly) throw new Error('The turn ended before it could take the message.')
      // The turn ended first, so the words open a turn of their own. Relayed
      // words stay relayed there: the prompt carries the same mark, as
      // `_meta.harnessdesk.synthetic`, and an agent that tells the two apart
      // never reads them as the person's.
      await this.#send(input, { recordAs }, undefined, relayed ? { harnessdesk: { synthetic: true } } : undefined)
      return
    }
    if (response.outcome !== 'injected') throw new Error('The agent did not confirm steering the running turn.')
    this.#recordJoined(turn, input, recordAs)
  }

  /** Writes words that went into a running turn where they went in. */
  #recordJoined(turn: MutableTurn, input: readonly UserContent[], recordAs: 'user' | 'notice'): void {
    const { content, context } = peelUserContent(recordDeskInput(input), ACP_ENVELOPE)
    const item: AgentItem = recordAs === 'notice'
      ? { id: itemId(`${turn.id}-steer-${randomUUID()}`), type: 'notice', text: plainTextOf(input), startedAt: Date.now() }
      : { id: itemId(`${turn.id}-steer-${randomUUID()}`), type: 'userMessage', content, ...(context.length ? { context } : {}), startedAt: Date.now() }
    turn.items.push(item)
    // The original prompt may have settled before the steering reply arrived.
    this.#turns = this.#turns.map(finished => finished.id === turn.id ? { ...finished, items: [...turn.items] } : finished)
    this.#emit({ type: 'item/completed', sessionId: this.id, turnId: turn.id, item })
  }

  async setGoal(objective: string | null): Promise<void> {
    if (!this.#host.info.capabilities.goals) throw new Error('This agent does not support goals.')
    if (objective !== null && !objective.trim()) throw new Error('A goal needs an objective.')
    const params = objective === null ? { sessionId: this.id, action: 'clear' } : { sessionId: this.id, action: 'set', objective }
    const turn = this.#currentTurn
    if (turn && this.busy) {
      // Goals and steering are independent negotiated extensions. Preserve
      // the structured action/objective on every path, including literal
      // objectives that happen to look like a peer's command syntax.
      const control = this.#host.connectionFor(this.id).request(ACP_GOAL, params)
      turn.goalControlled = true
      turn.controls ??= new Set()
      turn.controls.add(control)
      try { await control } finally { turn.controls.delete(control) }
    } else {
      await this.#send([{ type: 'text', text: objective === null ? 'Goal cleared' : `Goal set: ${objective}` }], { recordAs: 'notice' }, { method: ACP_GOAL, params })
    }
  }

  async interrupt(): Promise<void> {
    // A second stop while the first still closes and reopens: that one is the answer.
    if (this.#reopening) { await this.#reopening; return }
    const turn = this.busy ? this.#currentTurn : null
    // The turn is over and its sub-agents are not: there is no prompt to
    // cancel, and only the close ends them on an agent whose cancel leaves
    // them. Where the close cannot run after all, the cancel is sent and the
    // agent's next list says what still runs.
    if (!turn && this.#runningDelegations.size > 0 && this.#host.cancelLeavesSubagents) {
      if (!await this.#reopenAfterCancel(null)) this.cancelOnly()
      return
    }
    // Sub-agents the agent keeps as tasks have a stop of their own. After the
    // turn it is all there is to send, and it says whether they ended.
    const helpers = this.#host.stoppableHelpers(this.id).length > 0
    if (!turn && helpers) {
      await this.#host.stopHelpers(this.id)
      this.#cancelForms()
      this.#closePermissionAsks(null)
      return
    }
    this.cancelOnly()
    if (turn && this.#host.cancelLeavesSubagents) await this.#reopenAfterCancel(turn)
    // Beside a turn one that goes on all the same is no failed Stop, since the
    // turn was stopped: it keeps the conversation at work, and Stop with it.
    else if (helpers) await this.#host.stopHelpers(this.id).catch(() => {})
  }

  /** The agent's list of tasks changed, and with it perhaps what outlasts the turn. */
  tasksChanged(): void {
    if (!this.#replaying && this.#reopenPhase === null) this.#sayOutlasting()
  }

  /** The cancel, and nothing after it. */
  cancelOnly(): void {
    const active = this.busy ? this.#currentTurn : null
    if (active && !active.interruptRequested) {
      active.interruptRequested = true
      for (const item of active.items) {
        const shell = item.type === 'command' || (item.type === 'toolCall' &&
          (active.tools?.get(item.id)?.kind === 'execute' || toolCallVerb(item) === 'command'))
        if (shell && item.status === 'inProgress') (active.stoppedSteps ??= new Set()).add(item.id)
      }
    }
    this.#host.connectionFor(this.id).notify('session/cancel', { sessionId: this.id })
    this.#cancelForms()
    this.#closePermissionAsks(null)
    // No prompt will answer for a turn the agent started itself. One it
    // announced is ended by its own word, or after the wait a prompt's stop
    // gets; one it did not ends here, and what still trickles in is its tail.
    const turn = this.busy ? this.#currentTurn : null
    if (!turn?.own) return
    if (!turn.own.announced) { this.#finishTurn(turn, 'cancelled'); return }
    clearTimeout(turn.own.timer)
    turn.own.timer = setTimeout(() => this.#finishTurn(turn, 'cancelled'), this.#host.cancelSettleMs)
    turn.own.timer.unref?.()
  }

  /** A stopped question can still be answered on the desk. A finished operation cannot. `failed`: its own step did, not the turn. */
  #closePermissionAsks(turn: MutableTurn | null, toolCallId?: string, failed = false): void {
    for (const [id, ask] of this.#permissionCalls) {
      if (turn && ask.approval.turnId !== turn.id) continue
      if (toolCallId !== undefined && ask.toolCallId !== toolCallId) continue
      const stopped = !turn || turn.interruptRequested
      if (stopped && ask.approval.type === 'userInput') continue
      this.#permissionCalls.delete(id)
      this.#pendingForms.delete(id)
      const resolve = this.#pendingPermissions.get(id)
      this.#pendingPermissions.delete(id)
      resolve?.(null)
      const besideDecline = !stopped && failed && ask.besideDeclineAt !== undefined && Date.now() - ask.besideDeclineAt < BESIDE_DECLINE_MS
      if (besideDecline && ask.toolCallId) this.#droppedCalls.add(ask.toolCallId)
      this.#host.emit({
        type: 'approval/resolved',
        sessionId: this.id,
        approvalId: id,
        resolution: stopped ? { outcome: 'abandoned', reason: 'The turn was stopped before it was answered.' } : { outcome: 'expired', ...(besideDecline ? { besideDecline } : {}) },
      })
    }
  }

  /**
   * A stop answers every open form with a cancel, on every way it is sent:
   * an agent that waits on `elicitation/create` before it ends its prompt
   * would otherwise hold the stopped turn open on a question nobody is asked
   * any more. The card itself stays the desk's, as every stopped turn's
   * question does, so a late answer to an unattended Seat's question is still
   * heard in a turn of its own; whatever the person does with it then only
   * closes it, since the agent has already been told.
   */
  #cancelForms(): void {
    for (const id of this.#pendingForms) {
      const resolve = this.#pendingPermissions.get(id)
      if (!resolve) continue
      this.#pendingPermissions.set(id, () => {})
      resolve(null)
    }
    this.#pendingForms.clear()
  }

  /**
   * What the cancel left running is ended by closing the session, once the
   * prompt has settled, and the session is opened again in its place. See
   * `AcpAgentConfig.cancelLeavesSubagents`.
   */
  async #reopenAfterCancel(turn: MutableTurn | null): Promise<boolean> {
    const settled = this.#turnCompletion
    const reopening = (async (): Promise<boolean> => {
      // A prompt the agent never settles is ended by the close all the same.
      // With no turn (sub-agents outlasting it) there is nothing to wait for.
      let timer: NodeJS.Timeout | undefined
      if (turn) await Promise.race([
        settled?.catch(() => {}),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, this.#host.cancelSettleMs) }),
      ])
      clearTimeout(timer)
      // From here the closing session speaks for nobody: its last words are
      // dropped, a question it asks is refused, and a prompt it never settled
      // is the stopped turn — ended here, before the close could fail it.
      this.#reopenPhase = 'closing'
      this.#abandonPermissions('The conversation was stopped.')
      if (turn && this.#currentTurn === turn) this.#finishTurn(turn, 'cancelled')
      let reopened = false
      try {
        reopened = await this.#host.reopenAfterCancel(this)
      } finally {
        this.#reopenPhase = null
        // Only a close that ran ended the children: those it ended are not
        // taken as running again from a list the reopened session replays,
        // and a stop that could not close leaves the agent's own list to say.
        if (reopened) {
          for (const id of this.#runningDelegations.keys()) this.#endedByClose.add(id)
          this.#runningDelegations = new Map()
          // A child whose end the closing session did not say has nobody left to say it.
          this.#strandDelegations()
        } else {
          // Tool calls cannot tell us whether a failed Stop left children
          // alive. Do not keep offering an idle Stop that cannot reach them;
          // list-derived children still follow the agent's next list.
          this.#clearToolDelegations()
        }
        this.#sayOutlasting()
      }
      return reopened
    })()
    this.#reopening = reopening
    try { return await reopening } finally {
      if (this.#reopening === reopening) this.#reopening = null
    }
  }

  /** The stop's close has ended: from here the reopen is speaking. */
  closeFinished(): void {
    if (this.#reopenPhase === 'closing') this.#reopenPhase = 'opening'
  }

  async respondToApproval(id: ApprovalId, decision: ApprovalDecision, by?: { readonly person?: boolean }): Promise<void> {
    const resolve = this.#pendingPermissions.get(id)
    if (!resolve) return
    this.#pendingPermissions.delete(id)
    this.#pendingForms.delete(id)
    const asked = this.#permissionCalls.get(id)
    this.#permissionCalls.delete(id)
    // Asked again and answered otherwise, a call is no longer one that was refused.
    if (asked?.toolCallId) this.#refusedCalls.delete(asked.toolCallId)
    if (asked?.toolCallId && asked.approval.type === 'permission' && decision.type === 'option' &&
        asked.approval.options.some(option => option.id === decision.optionId && option.intent === 'deny')) {
      this.#refusedCalls.add(asked.toolCallId)
      if (this.#currentTurn) this.#currentTurn.declined = true
      // What is said of the ones beside it is that the person declined, so only for theirs.
      if (by?.person) for (const beside of this.#permissionCalls.values()) if (beside.approval.turnId === asked.approval.turnId) beside.besideDeclineAt = Date.now()
    }
    resolve(decision)
    // The agent has its answer to act on: how long it has been quiet counts from here.
    if (this.#currentTurn) this.#awaitQuiet(this.#currentTurn)
    this.#host.emit({
      type: 'approval/resolved',
      sessionId: this.id,
      approvalId: id,
      resolution: { outcome: 'decided', decision },
    })
  }

  async updateSettings(): Promise<void> {
    throw new Error(`${this.#host.agentName} has no mutable settings beyond its options.`)
  }

  async setTitle(): Promise<void> {
    throw new Error(`${this.#host.agentName} does not support naming a session.`)
  }

  async close(): Promise<void> {
    // A stop's reopen finishes first, or the session it opens would outlive this close.
    if (this.#reopening) await this.#reopening
    // Release the peer's live state, never its durable history.
    await this.#host.releaseSession(this)
  }

  // ------------------------------------------------------------------ internal

  summary(): SessionSummary {
    // The first message that says anything, as every other producer of a name
    // reads it: a message of a picture alone, or an agent's own summary of the
    // history it compacted, names nothing, and the person's first real words
    // come after it.
    const opening = this.#turns
      .flatMap((turn) => turn.items)
      .map((item) =>
        item.type === 'userMessage'
          ? // Named from the whole message, before the cut: a block cut short has no label to read (#186).
            (namingOpeningOf(item.content) || (openingOfContent(item.content) ? '' : openingOf((item.context ?? []).map(block => wrapContext(block.label, block.text)).join('\n')))).slice(0, 120)
          : '',
      )
      .find((line) => line !== '')
    return {
      id: this.id,
      runtime: this.runtime,
      // Whatever the agent has called this conversation, if it has been
      // heard saying so; `listSessions` is where that is learned.
      title: this.#host.titleOf(this.id),
      preview:
        opening ??
        // Loaded, not replayed: the agent's own record of how this
        // conversation opened stands in for turns this process never saw.
        this.#host.previewOf(this.id),
      cwd: this.historyCwd,
      status: this.#openingProblem ? { type: 'error' as const, message: this.#openingProblem } : this.#currentTurn ? { type: 'active' as const } : { type: 'idle' as const },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      git: null,
    }
  }

  snapshot(): Session {
    return {
      ...this.summary(),
      turns: [
        ...this.#turns,
        ...(this.#currentTurn
          ? [
              {
                id: this.#currentTurn.id,
                items: [...this.#currentTurn.items],
                status: 'inProgress' as const,
                startedAt: this.#currentTurn.startedAt,
              },
            ]
          : []),
      ],
      itemsLoaded: true,
      ...(this.#partialHistory ? { partialHistory: true } : {}),
      forkedFrom: this.#forkedFrom,
      goal: this.#goal,
      settings: this.settings(),
      options: this.options(),
      usage: this.#usage,
    }
  }

  applyUpdate(update: AcpSessionUpdate): void {
    // A stop's close: the closed session's last words are not the
    // conversation's. Its reopen: a load's replay is already held here, while
    // what the open says of the session's mode, model and options is kept.
    if (this.#reopenPhase === 'closing') return
    if (this.#reopenPhase === 'opening' && !REOPEN_SETTINGS_UPDATES.has(update.sessionUpdate)) return
    if (this.#next.length > 0 && this.#currentTurn?.answered) { this.#next.push({ update }); return }
    if (this.#replaying && update.sessionUpdate === 'user_message_chunk') {
      // Housekeeping the agent has owned up to is never speech, so it neither
      // joins the message beside it nor speaks for the person. It still opens
      // a turn: what follows a background task's report is the agent's answer
      // to it, and a turn is where that answer hangs.
      // A replayed line is the desk's own report of its work, which has no kind.
      const notice = noticeOf(update)?.text
      // A prompt with several content blocks — a context chip, a hand-off
      // packet, then the instruction — is replayed as several consecutive
      // chunks. Until the agent has said anything they are one message, not
      // one turn each: split, every block but the last would read as a turn
      // the agent left unanswered.
      const open = this.#currentTurn
      // Several reports the agent went back to work for together open one
      // turn, as they did when it ran.
      if (notice && open && open.opensWithReports && opensOwnTurn(update) && open.items.every((item) => item.type === 'notice')) {
        open.items.push(ownTurnNotice(open.id, open.items.length, notice))
        return
      }
      if (!notice && open && open.items.every((item) => item.type === 'userMessage')) {
        const first = open.items[0]
        if (first && first.type === 'userMessage') {
          open.items[0] = withUserContent(first, update.content)
          return
        }
      }
      // Each stored user message opens the next history turn.
      if (open) {
        // History keeps no stop reason, so replayed children read as completed.
        this.#finishToolDelegations(open, 'end_turn')
        this.#currentTurn = null
        this.#turns.push({
          id: open.id,
          items: [...open.items],
          status: 'completed',
          startedAt: open.startedAt,
        })
      }
      const id = turnId(`${this.#turnPrefix}${++this.#counter}`)
      this.#currentTurn = {
        id,
        items: [
          notice
            ? { id: itemId(`${id}-notice`), type: 'notice', text: notice }
            : withUserContent(
                { id: itemId(`${id}-user`), type: 'userMessage', content: [] },
                update.content,
              ),
        ],
        // Always inside the `this.#replaying` guard above -- see MutableTurn's own comment.
        startedAt: null,
        ...(notice && opensOwnTurn(update) ? { opensWithReports: true } : {}),
      }
      return
    }
    const turn = this.#currentTurn ?? this.#ownTurnFor(update)
    if (turn?.own) this.#awaitQuiet(turn)
    if (turn && !this.#replaying && (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
        (update.status === 'completed' || update.status === 'failed')) {
      this.#closePermissionAsks(turn, update.toolCallId, update.status === 'failed')
    }
    // What the agent wrote there is for its model ("cancelled", "try again"): the step says why it never ran.
    if (update.sessionUpdate === 'tool_call_update' && this.#droppedCalls.has(update.toolCallId)) {
      update = { ...update, rawOutput: undefined, content: [{ type: 'content', content: { type: 'text', text: NOT_RUN_BESIDE_DECLINE } }] }
    }
    // The agent went on: a request it drops from here is not dropped for the decline.
    if (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'tool_call') {
      for (const ask of this.#permissionCalls.values()) delete ask.besideDeclineAt
    }
    switch (update.sessionUpdate) {
      case 'user_message_chunk': {
        // Live, a user-role chunk is never the person — the person's words
        // are the prompt the client sent. It is the agent's own housekeeping
        // owned up to as a notice: a child's report relayed into the
        // conversation, the runtime saying a child settled. Read as a notice
        // on the turn, so what the agent answered next is seen to have been
        // answered to something. Unmarked chunks are dropped as before.
        if (!turn) return
        const notice = noticeOf(update)
        if (!notice) return
        const item: AgentItem = { id: itemId(`${turn.id}-n${turn.items.length}`), type: 'notice', ...notice, startedAt: Date.now() }
        turn.items.push(item)
        this.#emit({ type: 'item/started', sessionId: this.id, turnId: turn.id, item })
        this.#emit({ type: 'item/completed', sessionId: this.id, turnId: turn.id, item })
        return
      }
      case 'agent_message_chunk': {
        if (!turn) return
        const item = this.#appendText(turn, 'assistantMessage', textOf(update.content), update.messageId)
        this.#emit({
          type: 'item/delta',
          sessionId: this.id,
          turnId: turn.id,
          itemId: item.id,
          delta: { kind: 'assistantText', text: textOf(update.content) },
        })
        return
      }
      case 'agent_thought_chunk': {
        if (!turn) return
        const item = this.#appendText(turn, 'reasoning', textOf(update.content), update.messageId)
        this.#emit({
          type: 'item/delta',
          sessionId: this.id,
          turnId: turn.id,
          itemId: item.id,
          delta: { kind: 'reasoningText', index: 0, text: textOf(update.content) },
        })
        return
      }
      case 'tool_call': {
        if (!turn) return
        const id = itemId(update.toolCallId)
        const index = turn.items.findIndex((item) => item.id === id)
        // One call is announced more than once — the permission flow says a
        // tool is coming, the stream says it again with the real input — and
        // a second row for the same id shows one call twice, the copy the
        // completion never finds stuck "running" forever. One id, one row:
        // later announcements fill in what the first did not know.
        const previous = turn.tools?.get(update.toolCallId)?.call
        // A later announcement must not put the generic label back over a
        // name the first one worked out.
        const named = toolNameOf(update, previous?.tool)
        const call: Extract<AgentItem, { type: 'toolCall' }> = previous
          ? {
              ...previous,
              tool: named,
              ...(update.status === 'completed' || update.status === 'failed' ? { status: update.status } : {}),
              ...(update.rawInput !== undefined && emptyArgs(previous.args) ? { args: update.rawInput } : {}),
            }
          : {
              id,
              type: 'toolCall',
              tool: named,
              source: { kind: 'builtin' },
              status: update.status === 'completed' ? 'completed' : update.status === 'failed' ? 'failed' : 'inProgress',
              args: update.rawInput ?? null,
              ...this.#observedItemStart(),
            }
        const item = this.#projectTool(turn, update, call, turn.items[index])
        if (index !== -1) turn.items[index] = item
        else turn.items.push(item)
        this.#emit({ type: 'item/started', sessionId: this.id, turnId: turn.id, item })
        if (item.status !== 'inProgress') {
          this.#emit({ type: 'item/completed', sessionId: this.id, turnId: turn.id, item })
        }
        return
      }
      case 'tool_call_update': {
        if (!turn) return
        const index = turn.items.findIndex((item) => item.id === update.toolCallId)
        // An update can outrun its announcement, or be the only notice a
        // call ever gets. A row appearing late beats a result thrown away.
        const previous: Extract<AgentItem, { type: 'toolCall' }> =
          turn.tools?.get(update.toolCallId)?.call ?? {
            id: itemId(update.toolCallId),
            type: 'toolCall',
            tool: toolNameOf(update),
            source: { kind: 'builtin' },
            status: 'inProgress',
            args: null,
            ...this.#observedItemStart(),
          }
        const status =
          update.status === undefined ? previous.status :
            update.status === 'completed' ? 'completed'
              : update.status === 'failed' ? (this.#refusedCalls.has(update.toolCallId) || this.#droppedCalls.has(update.toolCallId) ? 'declined' : 'failed') : 'inProgress'
        // A call that fails once the person has pressed Stop was cut by the
        // stop, not refused or broken: its "failure" is the agent's own note
        // that the call was cancelled, written for the model ("the user
        // doesn't want to proceed…"). The step is recorded as stopped
        // (`interruptedItems` on the turn) and that note is not kept as its
        // output (#2370). A call the person refused stays declined.
        const cutByStop = update.status === 'failed' && status === 'failed' && turn.interruptRequested === true &&
          !this.#replaying && shellResultExitCode(update.rawOutput) !== 0 &&
          (previous.status === 'inProgress' || turn.stoppedSteps?.has(previous.id) === true)
        if (cutByStop) (turn.stoppedSteps ??= new Set()).add(previous.id)
        // An agent that reports output only as text blocks in `content` —
        // DeepSeek Harness's own server sends no rawOutput at all — has that
        // text kept as the result, and a picture among those blocks — a
        // screenshot, a Read of a PNG — becomes an image part the transcript
        // can draw, the raw copy keeping everything else but not the same
        // megabytes twice. Where rawOutput exists on the *same* update it
        // stays the record and neither is read from `content` again — but a
        // *later* update carrying only text, only images, or both, with no
        // rawOutput of its own, must not replace a structured result an
        // earlier update on the same call already recorded (#961 review):
        // once `previous.result` holds a `json` part, an update after it with
        // nothing of its own to add to that record is read as nothing new
        // about the result, never as a reason to overwrite the structured one
        // with a plainer echo of it — for an image exactly as for text.
        const previousHasJson = previous.result?.some((part) => part.type === 'json') ?? false
        const carriesNothingNew = update.rawOutput === undefined && previousHasJson
        const texts = carriesNothingNew ? [] : textsInToolContent(update.content)
        const images = carriesNothingNew ? [] : imagesInToolContent(update.content)
        const call: Extract<AgentItem, { type: 'toolCall' }> = {
          ...previous,
          status,
          // Some agents (Claude Code among them) only name the tool and hand
          // over its input on the update; keep the late details rather than
          // dropping them — but never let a generic title on the way past
          // rename a call that has already been identified.
          tool: toolNameOf(update, previous.tool),
          ...(update.rawInput !== undefined && emptyArgs(previous.args)
            ? { args: update.rawInput }
            : {}),
          ...(!cutByStop && (update.rawOutput !== undefined || images.length > 0 || texts.length > 0)
            ? {
                result: [
                  ...texts,
                  ...(update.rawOutput !== undefined
                    ? [
                        {
                          type: 'json' as const,
                          value: images.length > 0 ? withoutImageBytes(update.rawOutput) : update.rawOutput,
                        },
                      ]
                    : []),
                  ...images,
                ],
              }
            : {}),
          ...(status !== 'inProgress' && !this.#replaying ? { completedAt: Date.now() } : {}),
        }
        const next = this.#projectTool(turn, update, call, turn.items[index])
        if (index === -1) {
          turn.items.push(next)
          this.#emit({ type: 'item/started', sessionId: this.id, turnId: turn.id, item: next })
        } else {
          turn.items[index] = next
          if (next.status === 'inProgress') {
            this.#emit({ type: 'item/started', sessionId: this.id, turnId: turn.id, item: next })
          }
        }
        if (next.status !== 'inProgress') {
          this.#emit({ type: 'item/completed', sessionId: this.id, turnId: turn.id, item: next })
        }
        return
      }
      case 'plan': {
        if (!turn) return
        // Schema-light, so an entry is trusted only once it looks like one:
        // words to show and a status this client knows how to draw. Anything
        // else is an agent's own bookkeeping, not a step for a person to read.
        const steps = update.entries
          .filter(
            (entry) =>
              typeof entry.content === 'string' &&
              entry.content.trim() !== '' &&
              (entry.status === 'pending' || entry.status === 'in_progress' || entry.status === 'completed'),
          )
          .map((entry) => ({
            step: entry.content,
            status: entry.status === 'in_progress' ? ('inProgress' as const) : entry.status,
            // The agent's own word for how urgent this step is, kept as it
            // was said — "high", "P0", whatever its own vocabulary is — never
            // guessed at when it left the field out.
            ...(typeof entry.priority === 'string' && entry.priority.trim() !== ''
              ? { priority: entry.priority.trim() }
              : {}),
          }))
        this.#emit({ type: 'turn/plan', sessionId: this.id, turnId: turn.id, steps })
        return
      }
      case 'session_info_update': {
        if (this.#host.info.capabilities.goals) {
          const goal = goalUpdate(update._meta)
          if (goal !== undefined) {
            this.#goal = goal
            this.#emit({ type: 'session/goal', sessionId: this.id, goal })
          }
        }
        // The empty and whitespace-only title an agent might send between
        // naming turns is not a name to show — `titleOf` already treats
        // "nothing said yet" as no title, and a live update should not read
        // as the agent clearing a name it never gave.
        const title = update.title?.trim() ?? ''
        if (title === '') return
        this.#host.noteTitle(this.id, title)
        // Whether this actually reaches a person's screen — never displacing
        // a name they gave the conversation themselves — is the host's call,
        // the same place `session/setTitle` keeps that rule for ACP (`#named`
        // in `packages/server/src/host.ts`).
        this.#emit({ type: 'session/title', sessionId: this.id, title })
        return
      }
      case 'current_model_update': {
        if (this.#models) {
          this.#models = { ...this.#models, currentModelId: update.currentModelId }
          this.#announced.model += 1
          this.#unsaid.model = Math.max(0, this.#unsaid.model - 1)
          for (const heard of this.#listening) heard()
          this.#emit({ type: 'session/settings', sessionId: this.id, settings: this.settings() })
          this.#emit({ type: 'session/options', sessionId: this.id, options: this.options() })
        }
        return
      }
      case 'current_mode_update': {
        if (this.#modes) {
          this.#modes = { ...this.#modes, currentModeId: update.currentModeId }
          this.#announced.mode += 1
          this.#unsaid.mode = Math.max(0, this.#unsaid.mode - 1)
          for (const heard of this.#listening) heard()
          this.#emit({ type: 'session/options', sessionId: this.id, options: this.options() })
        }
        return
      }
      case 'config_option_update': {
        this.#configOptions = flatConfigOptions(update.configOptions)
        this.#announced.options += 1
        this.#emit({ type: 'session/options', sessionId: this.id, options: this.options() })
        return
      }
      case 'usage_update': {
        // Context fill is the agent's to compute — it knows what it sends the
        // model. Here it is kept as said; the renderer divides.
        const breakdown = contextBreakdownOf(update._meta)
        this.#usage = {
          total: this.#usage?.total ?? NO_TOKENS,
          last: this.#usage?.last ?? NO_TOKENS,
          contextUsed: update.used,
          contextWindow: update.size,
          cost: update.cost ?? this.#usage?.cost ?? null,
          // A fill without a composition does not erase the last one: the
          // meter that reports the two moves them on different events. The
          // delegated share is the same bargain, and for the same reason —
          // it arrives on the extension channel, on its own schedule, and a
          // usage update that rebuilt the record without it wiped it every
          // turn.
          delegated: this.#usage?.delegated ?? null,
          breakdown: breakdown ?? this.#usage?.breakdown ?? null,
        }
        this.#emit({ type: 'usage/updated', sessionId: this.id, usage: this.#usage })
        return
      }
      default:
        return
    }
  }

  /** The time a stored item was replayed cannot date the original activity. */
  #observedItemStart(): Pick<AgentItem, 'startedAt'> {
    return this.#replaying ? {} : { startedAt: Date.now() }
  }

  #projectTool(turn: MutableTurn, update: AcpToolCallUpdate, call: ToolCallItem, prior: AgentItem | undefined): ToolItemState['item'] {
    turn.tools ??= new Map()
    const state = projectToolItem(call, update, turn.tools.get(update.toolCallId), this.#cwd)
    turn.tools.set(update.toolCallId, state)
    // A notice is newer than any request on the call before it.
    const remembered = turn.permissionInputs?.get(update.toolCallId)
    if (remembered) {
      const folded = foldToolNotice(remembered, update)
      if (folded) turn.permissionInputs!.set(update.toolCallId, folded)
      else turn.permissionInputs!.delete(update.toolCallId)
    }
    // Later status-only updates must not put a wire name or raw fields back
    // over the site row. A command with its own output keeps its own row.
    if (prior?.type === 'toolCall' && prior.networkAccess && (prior.status !== 'inProgress' || call.status === 'inProgress')) return prior
    const networkAccess = this.#host.trustsBridgeProvenance && state.item.type === 'toolCall'
      ? sandboxSite({ ...update, title: state.title, kind: state.kind, rawInput: state.call.args }) : null
    if (networkAccess) return { ...call, tool: `Access ${networkDestination(networkAccess)}`, args: null, networkAccess }
    const tools = this.#host.delegationTools
    if (!tools) return state.item
    const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args)
      ? call.args as Record<string, unknown> : {}
    const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined
    if (tools.spawn.includes(call.tool)) {
      const result = call.result?.map(part => part.type === 'text' ? part.text : part.type === 'json' && typeof part.value === 'string' ? part.value : '').join('\n') ?? ''
      const name = text(args['name']) ?? /\bstarted subagent\s+[`"']?([^\s`"']+)/i.exec(result)?.[1]?.replace(/[.,;:!]+$/, '') ?? call.id
      const prompt = text(args['prompt'])
      const item = subagentItemOf(call.id, {
        id: name,
        label: text(args['description']) ?? text(args['name']) ?? name,
        ...(prompt ? { prompt } : {}),
        state: call.status === 'failed' ? 'failed' : 'running',
        ...(call.status === 'failed' && call.completedAt !== undefined ? { endedAt: call.completedAt } : {}),
      }, call)
      turn.tools.set(update.toolCallId, { ...state, item })
      if (!this.#replaying && this.#reopenPhase === null) {
        // The call returns at once; the root prompt waits for the tree. Use
        // the same running collection as lists, keyed by the spawn call.
        const running = new Map(this.#runningDelegations)
        if (item.status === 'inProgress') {
          if (!running.has(call.id)) running.set(call.id, 'tool')
        } else if (running.get(call.id) === 'tool') running.delete(call.id)
        this.#runningDelegations = running
      }
      return item
    }
    if ([...tools.send, ...tools.wait, ...tools.cancel].includes(call.tool)) {
      const name = text(args['agent']) ?? text(args['name'])
      if (name) {
        // Each interaction keeps its own progress, failure and approval
        // target. Naming a known child never suppresses the call's row.
        const item = { ...call, tool: `${call.tool}: ${name}` }
        turn.tools.set(update.toolCallId, { ...state, item })
        return item
      }
    }
    return state.item
  }

  /** Tool-return status is not child status: only the root settling ends it. */
  /**
   * A call the person refused, left open by its agent as the turn ends: it never ran. Left as it is, its edit counts as
   * one the turn made, right under the line that says it was declined.
   */
  #closeRefused(turn: MutableTurn): void {
    for (const [id, state] of turn.tools ?? []) {
      if (state.item.status !== 'inProgress' || !this.#refusedCalls.has(id)) continue
      const item: typeof state.item = { ...state.item, status: 'declined' }
      const at = turn.items.findIndex(one => one.id === id)
      if (at === -1) continue
      turn.items[at] = item
      turn.tools?.set(id, { ...state, item })
      this.#emit({ type: 'item/completed', sessionId: this.id, turnId: turn.id, item })
    }
  }

  #finishToolDelegations(turn: MutableTurn, reason: string): void {
    for (const [id, state] of turn.tools ?? []) {
      if (state.item.type !== 'subagent' || state.item.status !== 'inProgress') continue
      const previous = state.item
      const item: typeof previous = {
        ...previous,
        status: reason === 'end_turn' ? 'completed' : 'failed',
        members: previous.members.map(member => ({ ...member, state: reason === 'end_turn' ? 'completed' : reason === 'cancelled' ? 'stopped' : 'failed' })),
        ...(!this.#replaying ? { completedAt: Date.now() } : {}),
      }
      const at = turn.items.findIndex(one => one.id === id)
      if (at === -1) continue
      turn.items[at] = item
      turn.tools?.set(id, { ...state, item })
      this.#emit({ type: 'item/completed', sessionId: this.id, turnId: turn.id, item })
    }
    // Only cancellation is known to leave tool-derived children alive. After
    // any other ending (a limit, a refusal, an error) the tool calls cannot say
    // whether children survived, so Stop is withdrawn rather than offered for
    // ever over children it may not reach.
    // A later non-cancelled turn also clears children of a prior cancellation.
    if (reason !== 'cancelled') this.#clearToolDelegations()
  }

  #clearToolDelegations(): void {
    this.#runningDelegations = new Map([...this.#runningDelegations].filter(([, source]) => source !== 'tool'))
  }

  /**
   * The delegation list an agent pushed: what this session handed off.
   *
   * The agent that spawned a child also called a tool to do it, so the row
   * for that call is already in the turn under the same id. It is **upgraded
   * in place** rather than joined by a second row — `SubagentItem`'s own
   * comment is the rule here: a delegation has its own transcript, its own
   * model and its own lifetime, and rendering it as one more tool row loses
   * all three. One id, one row, the way `tool_call_update` already works.
   *
   * **A delegation belongs to the turn that started it, not to whichever turn
   * happens to be open.** The list is pushed whole whenever anything in it
   * moves, so a child of turn 1 that is still running reappears in every push
   * made during turn 2. Targeting the open turn put a second row there and
   * left the first stuck at its old state. So each delegation is matched to
   * the turn that already carries its id, wherever that is, and only one the
   * session has never seen falls back to the turn in flight.
   */
  acceptDelegations(
    delegations: readonly AcpDelegation[],
    delegated: AcpDelegationUsage | null,
  ): void {
    const open = this.#currentTurn
    // A closed turn's items are `readonly` and were already handed out with
    // `turn/completed`, so each one touched is copied once here and the whole
    // turn replaced at the end, rather than written through a cast.
    const edited = new Map<number, AgentItem[]>()
    const itemsAt = (turn: number): AgentItem[] => {
      if (turn === OPEN_TURN) return open?.items ?? []
      const already = edited.get(turn)
      if (already) return already
      const copy = [...(this.#turns[turn]?.items ?? [])]
      edited.set(turn, copy)
      return copy
    }
    // Newest first: a repeated id is far likelier to be the turn in flight or
    // the one just before it than the first turn of a long conversation.
    const ownerOf = (id: ItemId): { turn: number; at: number } | null => {
      if (open) {
        const at = open.items.findIndex((item) => item.id === id)
        if (at !== -1) return { turn: OPEN_TURN, at }
      }
      for (let turn = this.#turns.length - 1; turn >= 0; turn -= 1) {
        const at = (edited.get(turn) ?? this.#turns[turn]?.items ?? []).findIndex((item) => item.id === id)
        if (at !== -1) return { turn, at }
      }
      return null
    }
    // Where a delegation nothing has seen before goes: the turn in flight, or
    // the one that just closed when a final push lands after it.
    const fallback: { turn: number; at: number } | null = open
      ? { turn: OPEN_TURN, at: -1 }
      : this.#turns.length > 0
        ? { turn: this.#turns.length - 1, at: -1 }
        : null

    for (const delegation of delegations) {
      if (typeof delegation?.id !== 'string' || delegation.id.length === 0) continue
      const id = itemId(delegation.id)
      const owner = ownerOf(id) ?? fallback
      if (!owner) continue
      const turnId = owner.turn === OPEN_TURN ? open?.id : this.#turns[owner.turn]?.id
      if (turnId === undefined) continue
      const items = itemsAt(owner.turn)
      const item = subagentItemOf(id, delegation, owner.at === -1 ? null : (items[owner.at] ?? null), this.#observedItemStart().startedAt)
      if (owner.at === -1) items.push(item)
      else items[owner.at] = item
      this.#emit({
        type: item.status === 'inProgress' ? 'item/started' : 'item/completed',
        sessionId: this.id,
        turnId,
        item,
      })
    }
    for (const [turn, items] of edited) {
      const previous = this.#turns[turn]
      if (previous) this.#turns[turn] = { ...previous, items }
    }
    // What runs now is said by a list the live session pushes, never by one
    // replayed from history while the session loads, nor by one that arrives
    // while a stop closes and reopens it (the dying session's last word or the
    // reopened one's replay) — those still end the rows they name, above.
    // A child a stop's close ended stays ended, whatever a later list replays
    // of it; a delegation the agent starts afterwards is new work and counts.
    // A live list that lands before `finishReplay` is dropped with the
    // replayed ones, by design: the agent's next list, or the next turn's
    // end, says what runs.
    if (!this.#replaying && this.#reopenPhase === null) {
      const running = new Map([...this.#runningDelegations].filter(([, source]) => source === 'tool'))
      for (const delegation of delegations) {
        if (typeof delegation?.id === 'string' && delegation.id.length > 0 && !this.#endedByClose.has(delegation.id) &&
          (DELEGATION_STATUS[delegation.state ?? 'running'] ?? 'inProgress') === 'inProgress') running.set(delegation.id, 'list')
      }
      this.#runningDelegations = running
      this.#sayOutlasting()
    }
    // A share of the session's total and never an addition to it — the
    // runtimes that attribute child spend have already folded it into their
    // own counts. Carried so the window can split a figure it must not
    // re-sum.
    const share = delegated ? delegationTokensOf(delegated) : null
    if (share) {
      this.#usage = { ...(this.#usage ?? { total: NO_TOKENS, last: NO_TOKENS }), delegated: share }
      this.#emit({ type: 'usage/updated', sessionId: this.id, usage: this.#usage })
    }
  }

  /** How far the agent's own usage record has got; null where it keeps none the desk can read. */
  #markRecord(): number | null {
    try {
      return this.#host.usageRecord?.mark(this.id) ?? null
    } catch {
      return null
    }
  }

  /** What the agent's own record gained since `mark`: the turn just closed, as the agent counted it. */
  #recordedSince(mark: number | null): AcpUsage | null {
    if (mark === null) return null
    try {
      return this.#host.usageRecord?.since(this.id, mark) ?? null
    } catch {
      return null
    }
  }

  /** The last turn's figures withdrawn: this turn's are unknown, and the ones before it are not its. */
  #forgetLastTurn(): void {
    // Ahead of the early return: a *first* turn nobody could account for
    // leaves no figures to withdraw and still breaks the write chain.
    this.#writeChainBroken = true
    if (!this.#usage) return
    this.#usage = { ...this.#usage, last: NO_TOKENS }
    this.#emit({ type: 'usage/updated', sessionId: this.id, usage: this.#usage })
  }

  /** A finished turn's tokens: they become `last`, and join the running total. */
  #recordTurnUsage(usage: AcpUsage, inputTokensAreUncached = false): void {
    const turn = tokenUsageOf(usage, inputTokensAreUncached)
    const previous = this.#usage?.total ?? NO_TOKENS
    // The running total carries a write count only while the chain of turns
    // behind it is unbroken. An empty total is the start of the chain, not a
    // gap in it; a total that has tokens but no write count is a gap, and a
    // gap is permanent. A turn that reported *nothing* is a gap the total
    // cannot show at all — it never got here to leave a mark — which is what
    // `#writeChainBroken` remembers on its behalf.
    const priorKnown =
      !this.#writeChainBroken && (previous.cacheWriteTokens !== undefined || previous.totalTokens === 0)
    const cacheWriteTotal =
      priorKnown && turn.cacheWriteTokens !== undefined
        ? (previous.cacheWriteTokens ?? 0) + turn.cacheWriteTokens
        : null
    this.#usage = {
      ...(this.#usage ?? {}),
      total: {
        totalTokens: previous.totalTokens + turn.totalTokens,
        inputTokens: previous.inputTokens + turn.inputTokens,
        cachedInputTokens: previous.cachedInputTokens + turn.cachedInputTokens,
        // A sum is only knowable when **every** turn in it was. One turn that
        // reported nothing makes the total unknown from then on, and it never
        // comes back: an earlier `?? 0` turned a silent turn into a zero, so a
        // session that reported 50 writes once and then went quiet claimed an
        // exact 50 for the whole conversation.
        ...(cacheWriteTotal === null ? {} : { cacheWriteTokens: cacheWriteTotal }),
        outputTokens: previous.outputTokens + turn.outputTokens,
        reasoningOutputTokens: previous.reasoningOutputTokens + turn.reasoningOutputTokens,
      },
      last: turn,
    }
    this.#emit({ type: 'usage/updated', sessionId: this.id, usage: this.#usage })
  }

  /**
   * Closes every finished turn's row of a child still said to be running,
   * once nothing is left that could say how it ended: the agent exited, this
   * handle was released, a stop closed the session, or history was replayed
   * into a fresh one. A
   * background child's row is the agent's live record of it and outlives its
   * turn; with the agent's word gone, a row left open would read as working
   * for ever. `notFound` is an end nobody can name; with the agent's exit the
   * child stopped.
   */
  #strandDelegations(end: 'notFound' | 'stopped' = 'notFound'): void {
    this.#turns = this.#turns.map((turn) => {
      if (!turn.items.some((item) => item.type === 'subagent' && item.status === 'inProgress')) return turn
      const items = turn.items.map((item): AgentItem => {
        if (item.type !== 'subagent' || item.status !== 'inProgress') return item
        const closed: AgentItem = {
          ...item,
          status: 'completed',
          members: item.members.map((member) => (member.state === 'running' || !member.state ? { ...member, state: end } : member)),
        }
        this.#emit({ type: 'item/completed', sessionId: this.id, turnId: turn.id, item: closed })
        return closed
      })
      return { ...turn, items }
    })
  }

  /** Emits unless this session is replaying stored history. */
  #emit(event: Parameters<AcpRuntime['emit']>[0]): void {
    if (!this.#replaying) this.#host.emit(event)
  }

  requestPermission(request: AcpPermissionRequest): Promise<{ outcome: AcpPermissionOutcome }> {
    // A session a stop is closing and reopening has nobody to ask for.
    if (this.#reopenPhase) return Promise.resolve({ outcome: { outcome: 'cancelled' } })
    this.#ownTurnForAsk()
    const id = approvalId(`acp-${request.toolCall.toolCallId}-${randomUUID()}`)
    // What an earlier request on this call said, before this one is added to
    // it: a request can come before any tool notice, and a later one on the
    // same call may leave its input out.
    const earlier = this.#currentTurn?.permissionInputs?.get(request.toolCall.toolCallId)
    if (this.#currentTurn) {
      this.#currentTurn.permissionInputs ??= new Map()
      this.#currentTurn.permissionInputs.set(request.toolCall.toolCallId,
        rememberPermissionInput(earlier, request.toolCall, this.#currentTurn.tools?.get(request.toolCall.toolCallId)))
    }
    // A question is not a permission. Our Claude bridge carries Claude Code's
    // `AskUserQuestion` as a permission request whose options are the
    // answers, with the question beside them; drawn as a permission it would
    // ask "Grant additional access?" over a list of libraries. Read as a
    // question it becomes the same card Codex's questions already get.
    const asked = questionOf(request)
    if (asked) {
      const approval: Approval = {
        id,
        sessionId: this.id,
        ...(this.#currentTurn ? { turnId: this.#currentTurn.id } : {}),
        itemId: itemId(request.toolCall.toolCallId),
        requestedAt: Date.now(),
        type: 'userInput',
        tool: 'AskUserQuestion',
        questions: [
          {
            id: 'q',
            question: asked.question,
            ...(asked.header ? { header: asked.header } : {}),
            multiSelect: asked.multiSelect,
            options: request.options
              .filter((option) => option.kind === 'allow_once' || option.kind === 'allow_always')
              .map((option) => {
                // The description belongs to the choice with this label, not
                // to whichever choice sits at the same index after the
                // reject option was filtered out. (Cursor's review of #50.)
                const described = asked.options.find((one) => one.label === option.name)
                return {
                  id: option.optionId,
          once: option.kind === 'reject_once' || option.kind === 'allow_once',
                  label: option.name,
                  ...(described?.description ? { description: described.description } : {}),
                }
              }),
          },
        ],
      }
      return new Promise((resolve) => {
        this.#permissionCalls.set(id, { approval, toolCallId: request.toolCall.toolCallId })
        this.#pendingPermissions.set(id, (decision) => resolve({ outcome: permissionOutcome(decision) }))
        this.#host.emit({ type: 'approval/requested', approval })
      })
    }
    const flowBoardTool = this.#host.trustsBridgeProvenance ? flowBoardToolOf(request) : null
    const skillShell = this.#host.trustsBridgeProvenance ? skillShellOf(request) : null
    const pendingTool = this.#currentTurn?.tools?.get(request.toolCall.toolCallId)
    const networkAccess = this.#host.trustsBridgeProvenance && !flowBoardTool && !skillShell ? sandboxSite(request.toolCall) : null
    const destination = networkAccess && networkDestination(networkAccess)
    const files = flowBoardTool || skillShell || networkAccess ? []
      : permissionEditPaths(request.toolCall, pendingTool, this.#cwd)
    // A plain shell command is one thing to run, not a wider sandbox: the
    // card is titled as such, and shows the line as the agent sent it. It
    // carries no facts, so a Lead still reads it as a whole request, and
    // policy still reads the summary.
    const bare = !networkAccess && !flowBoardTool && !skillShell && !files.length
    const runs = bare ? permissionCommand(request.toolCall, pendingTool, earlier) : null, command = runs?.line && !runs.wider ? runs : null
    const rawCwd = (request.toolCall.rawInput as { cwd?: unknown } | undefined)?.cwd
    const cwd = runs ? commandFolder(runs.input, this.#cwd) : typeof rawCwd === 'string' ? rawCwd : this.#cwd
    // Leaving plan mode with the plan the agent wrote is a review of that
    // plan, not a grant of access (#2383): the card is titled as such.
    const plan = bare && !command && permissionSwitchesMode(request.toolCall, pendingTool)
    const given = permissionInput(request.toolCall, pendingTool, earlier)
    const inputFacts = bare && !command && !plan ? permissionInputFacts(request.toolCall.title ?? undefined, given, permissionKind(request.toolCall, pendingTool, earlier)) : []
    // A run that asks for more keeps its sentence. The command is named under it where the sentence does not say it, and so is
    // what it is given beside its command: what it asks for, and where it runs.
    const title = request.toolCall.title?.trim() ?? ''
    const beside = runs?.wider && !inputFacts.length
      ? [...permissionBeside(request.toolCall, pendingTool, earlier, [], this.#cwd).filter(({ label, value }) => label === 'Command' && title !== value && !title.includes(`\`${value}\``)), ...permissionWider(runs.input)]
      : inputFacts
    // A command it does not carry, or an edit, a deletion or a move of no file it names: there is nothing on the card to say yes to.
    // Nor is there all of it where the agent wrote that it left a part out, or where a run asks for more and does not say so, or not where.
    const reason = permissionReason(request.toolCall)
    const unsaid = runs && !runs.line ? 'command' : bare && !runs && EDIT_KIND.test(permissionKind(request.toolCall, pendingTool, earlier) ?? '') ||
      (bare || files.length > 0) && (permissionInputOmitted(title, reason, given, files.length > 0) || runs?.wider && (cwd === undefined || !saysWider([title, reason ?? '', ...beside.flatMap(({ label, value, full = value }) => [label, full])]))) && 'input'
    const turn = this.#currentTurn
    const toolCallId = request.toolCall.toolCallId
    // Keep the command and its eventual output when the site shares its id.
    const rowId = networkAccess && (earlier?.kind === 'execute' || pendingTool && (pendingTool.kind === 'execute' || pendingTool.item.type !== 'toolCall'))
      ? itemId(`site-${id}`) : itemId(toolCallId)
    const approval: Approval = {
      id,
      sessionId: this.id,
      ...(turn ? { turnId: turn.id } : {}),
      itemId: rowId,
      requestedAt: Date.now(),
      type: 'permission',
      ...(networkAccess && destination ? { networkAccess, network: [destination] } : {}),
      summary: destination ? `Allow access to ${destination}?` : skillShell
        ? `Run a command for the skill \u201c${skillShell.skill}\u201d?`
        : request.toolCall.title ?? 'The agent asks permission to continue.',
      ...(flowBoardTool ? { flowBoardTool } : {}),
      // A skill's shell line, asked by the bridge's own hook before the skill
      // reaches the model: which skill, and the exact command it would run.
      ...(skillShell ? { facts: [{ label: 'Skill', value: skillShell.skill }, { label: 'Command', value: skillShell.command }] } : {}),
      ...(files.length ? { facts: [...files.map((value, index) => ({ label: files.length === 1 ? 'File' : `File ${index + 1}`, value })), ...permissionBeside(request.toolCall, pendingTool, earlier, files, this.#cwd)], changes: permissionChanges(request.toolCall, pendingTool, this.#cwd, files) } : {}),
      ...(beside.length ? { facts: beside } : {}),
      ...(unsaid ? { unsaid } : {}),
      ...(command ? { asks: 'command' as const, ...(command.line.length <= COMMAND_SHOWN_CHARS ? { command: command.line } : { commandTooLong: true as const }) } : plan ? { asks: 'plan' as const } : {}),
      // Why the agent is asking, when the agent said. ACP carries that on the
      // request's own tool call, and reading only the title threw it away:
      // DeepSeek Harness sends "escalate sandbox to danger-full-access: the
      // user asked me to write outside the workspace" and the dialog showed
      // `write`. A decision needs the sentence, not the verb.
      ...(!networkAccess && permissionReason(request.toolCall) ? { reason: permissionReason(request.toolCall) } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      options: request.options.map((option) => {
        const geminiGrant = this.#host.info.capabilities.perToolMcpApproval && option.kind === 'allow_always'
          ? ({
              proceed_always_server: { grant: 'session-server', description: 'Allows every tool from this server for this session.' },
              proceed_always_tool: { grant: 'session-tool', description: 'Allows this tool for the rest of this session.' },
              proceed_always_and_save: { grant: 'permanent', description: 'Saves approval for this tool in future sessions.' },
            } as const)[option.optionId as 'proceed_always_server' | 'proceed_always_tool' | 'proceed_always_and_save']
          : undefined
        return {
          id: option.optionId,
          once: option.kind === 'reject_once' || option.kind === 'allow_once',
          label: permissionChoiceLabel(option),
          ...(refusalWantsReason(option) ? { wantsReason: true as const } : {}),
          ...(geminiGrant ? { description: geminiGrant.description, grant: geminiGrant.grant } : {}),
          intent:
            option.kind === 'allow_once'
              ? ('approve' as const)
              : option.kind === 'allow_always'
                ? ('approveAlways' as const)
                : ('deny' as const),
        }
      }),
    }
    const siteRow = (status: ItemStatus) => {
      if (!networkAccess || !turn || turn !== this.#currentTurn) return
      const item: ToolCallItem = { id: rowId, type: 'toolCall', tool: `Access ${destination}`, networkAccess,
        source: { kind: 'builtin' }, status, args: null, startedAt: approval.requestedAt }
      const index = turn.items.findIndex(entry => entry.id === rowId)
      if (index === -1) turn.items.push(item)
      else turn.items[index] = item
      this.#emit({ type: status === 'inProgress' ? 'item/started' : 'item/completed', sessionId: this.id, turnId: turn.id, item })
    }
    siteRow('inProgress')
    this.#permissionCalls.set(id, { approval, toolCallId })
    return new Promise((resolve) => {
      this.#pendingPermissions.set(id, (decision) => {
        const choice = decision?.type === 'option' && approval.options.find(option => option.id === decision.optionId)
        // A request the person's Stop withdrew was cut by it, like the
        // command it belongs to: the site row is recorded as stopped.
        if (!decision && networkAccess && turn && turn === this.#currentTurn && turn.interruptRequested === true) {
          (turn.stoppedSteps ??= new Set()).add(rowId)
        }
        siteRow(!decision ? 'failed' : choice && (choice.intent === 'approve' || choice.intent === 'approveAlways') ? 'completed' : 'declined')
        resolve({ outcome: permissionOutcome(decision) })
      })
      this.#host.emit({ type: 'approval/requested', approval })
    })
  }

  /**
   * `elicitation/create`: the agent asks the person, and the card asks for
   * it. A form the card cannot draw is cancelled at once, with a line in the
   * transcript saying so: nobody was shown it, so nobody declined it, and
   * the agent must not wait for an answer.
   */
  requestElicitation(request: AcpElicitationRequest): Promise<AcpElicitationResponse> {
    if (this.#reopenPhase) return Promise.resolve({ action: 'cancel' })
    this.#ownTurnForAsk()
    const questions = elicitedQuestions(request)
    if (!questions) {
      const message = `${this.#host.agentName} asked for something this app cannot show, so the question was withdrawn.`
      if (!this.#currentTurn) {
        this.#host.emit({ type: 'notice', sessionId: this.id, class: 'info', kind: 'runtime:question', level: 'warning', message })
        return Promise.resolve({ action: 'cancel' })
      }
      this.applyUpdate({
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: message },
        _meta: { harnessdesk: { notice: true } },
      })
      return Promise.resolve({ action: 'cancel' })
    }
    const id = approvalId(`acp-ask-${request.toolCallId ?? 'form'}-${Date.now().toString(36)}-${++this.#counter}`)
    const approval: Approval = {
      id,
      sessionId: this.id,
      ...(this.#currentTurn ? { turnId: this.#currentTurn.id } : {}),
      ...(typeof request.toolCallId === 'string' ? { itemId: itemId(request.toolCallId) } : {}),
      requestedAt: Date.now(),
      type: 'userInput',
      tool: 'question',
      canDecline: true,
      questions: questions.map((question) => ({
        id: question.key,
        question: question.question,
        ...(question.header ? { header: question.header } : {}),
        multiSelect: question.multiSelect,
        options: question.options.map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.description ? { description: option.description } : {}),
        })),
        ...(question.text ? { text: true as const } : {}),
        ...(!question.required ? { optional: true as const } : {}),
      })),
    }
    return new Promise((resolve) => {
      // Anything but answers is a cancel. The host sends a cancel for the
      // card's dismissal (Esc on the agent's own question does the same),
      // for a stop or an interrupt, for a question answered in words
      // instead, and for an unattended Seat's question past its wait; in
      // each the agent must stop asking, not read "skipped" and go on.
      this.#pendingPermissions.set(id, (decision) => resolve(
        decision?.type === 'answers' ? elicitationResponse(questions, decision.answers, decision.text) : { action: 'cancel' },
      ))
      this.#permissionCalls.set(id, { approval, toolCallId: request.toolCallId })
      this.#pendingForms.add(id)
      this.#host.emit({ type: 'approval/requested', approval })
    })
  }

  agentDied(): void {
    this.#next = []
    // Its children went with it, or are no longer this handle's to stop.
    this.#runningDelegations = new Map()
    this.#strandDelegations('stopped')
    const turn = this.#currentTurn
    if (turn) this.#failTurn(turn, `${this.#host.agentName} exited mid-turn.`, 'runtimeUnavailable')
    this.#abandonPermissions('The agent exited.')
  }

  released(): void {
    this.#next = []
    this.#runningDelegations = new Map()
    this.#strandDelegations()
    const turn = this.#currentTurn
    if (turn && !this.#replaying) this.#finishTurn(turn, 'cancelled')
    this.#abandonPermissions('The conversation closed.')
  }

  #abandonPermissions(reason: string): void {
    for (const [id, resolve] of this.#pendingPermissions) {
      resolve(null)
      this.#host.emit({
        type: 'approval/resolved',
        sessionId: this.id,
        approvalId: id,
        resolution: { outcome: 'abandoned', reason },
      })
    }
    this.#pendingPermissions.clear()
    this.#pendingForms.clear()
    this.#permissionCalls.clear()
  }

  /**
   * A chunk continues the item before it when that item is the same kind of
   * text and, where the agent names its messages, the same message. An agent
   * that answers twice in one prompt — DeepSeek Harness says it is waiting
   * on a subagent, then answers again when the subagent reports — sends two
   * messages back to back with nothing between them but their ids; read
   * without the ids they were one item, "…waiting.Here is…", spliced with no
   * separator.
   */
  #appendText(
    turn: MutableTurn,
    type: 'assistantMessage' | 'reasoning',
    text: string,
    messageId?: string | null,
  ): AgentItem {
    const last = turn.items[turn.items.length - 1]
    const named = typeof messageId === 'string' && messageId.length > 0 ? messageId : null
    const sameMessage = named === null || turn.textMessage === undefined || turn.textMessage.itemId !== last?.id || turn.textMessage.messageId === named
    if (last && last.type === type && sameMessage) {
      if (named !== null) turn.textMessage = { itemId: last.id, messageId: named }
      const updated: AgentItem =
        type === 'assistantMessage'
          ? { ...(last as Extract<AgentItem, { type: 'assistantMessage' }>), text: (last as Extract<AgentItem, { type: 'assistantMessage' }>).text + text }
          : {
              ...(last as Extract<AgentItem, { type: 'reasoning' }>),
              content: [((last as Extract<AgentItem, { type: 'reasoning' }>).content[0] ?? '') + text],
            }
      turn.items[turn.items.length - 1] = updated
      return updated
    }
    const timing = this.#observedItemStart()
    const item: AgentItem =
      type === 'assistantMessage'
        ? { id: itemId(`${turn.id}-a${turn.items.length}`), type, text, ...timing }
        : { id: itemId(`${turn.id}-r${turn.items.length}`), type, summary: [], content: [text], ...timing }
    turn.items.push(item)
    turn.textMessage = named === null ? undefined : { itemId: item.id, messageId: named }
    // The started item goes out empty: the chunk that created it follows as
    // the first delta, and sending the text both ways doubles it on screen.
    const bare: AgentItem =
      type === 'assistantMessage'
        ? { ...(item as Extract<AgentItem, { type: 'assistantMessage' }>), text: '' }
        : { ...(item as Extract<AgentItem, { type: 'reasoning' }>), content: [] }
    // Through the replay guard like every other item event. A replayed answer
    // announced here reached the host as fresh, empty activity over the
    // finished reply it had saved under the same id: an idle conversation read
    // back with every reply blank and its history "still being saved" (#2044).
    this.#emit({ type: 'item/started', sessionId: this.id, turnId: turn.id, item: bare })
    return item
  }

  #finishTurn(turn: MutableTurn, stopReason?: AcpStopReason | string | null): void {
    if (this.#currentTurn?.id !== turn.id) return
    // Its open permission requests close before its end is told.
    this.#closePermissionAsks(turn)
    const completedAt = Date.now()
    const reason = typeof stopReason === 'string' ? stopReason : stopReason == null ? 'end_turn' : String(stopReason)
    this.#closeRefused(turn)
    this.#finishToolDelegations(turn, reason)
    // A decline is sent to the agent as its own refusal option, never as a
    // cancel; an agent that answers one by ending the whole turn did so
    // itself, and the line under the turn says so rather than "Stopped", which
    // reads as the person's Stop (blind test K28).
    const endedOnDecline = reason === 'cancelled' && turn.declined === true && !turn.interruptRequested
    const status =
      endedOnDecline ? 'failed' : reason === 'cancelled' ? 'interrupted' : reason === 'end_turn' ? 'completed' : 'failed'
    const finished: Turn = {
      id: turn.id,
      items: [...turn.items],
      status,
      ...(turn.model ? { model: turn.model } : {}),
      ...(endedOnDecline
        ? { error: { message: `${this.#host.agentName} ended its turn when a request was declined. Send a message to continue.`, code: 'interrupted' as const } }
        : status === 'failed'
        ? { error: { message: `The agent stopped: ${reason.replace(/_/g, ' ')}.` } }
        : {}),
      // The steps the person's Stop cut: stopped, not failed (#2370).
      ...(status === 'interrupted' && turn.stoppedSteps?.size ? { interruptedItems: [...turn.stoppedSteps] } : {}),
      startedAt: turn.startedAt,
      completedAt,
      // Never actually null here -- `#finishTurn` only ever closes a live
      // turn (`send`'s own `Date.now()`), replay never reaches it -- but the
      // type is shared with a replayed turn's, so the arithmetic still has
      // to allow for it.
      durationMs: turn.startedAt === null ? null : completedAt - turn.startedAt,
    }
    this.#closeTurn(turn, finished)
    // An agent may name the conversation after the turn without saying so.
    if (!this.#replaying) void this.#host.refreshTitle(this)
    this.#takeNext()
  }

  /** Idle, and whether counted sub-agents still running outlast the turn. */
  #idleStatus(): SessionStatus {
    this.#saidOutlasting = this.#outlasts()
    return this.#saidOutlasting ? { type: 'idle', subagentsRunning: true } : { type: 'idle' }
  }

  /**
   * Whether sub-agents outlast the turn in a way Stop can end: one is counted
   * running, and a close and reopen can run here, or the agent keeps it as a
   * task it can stop. ACP leaves a cancel with no prompt to cancel undefined,
   * so for any other agent the flag is never raised — Stop is not offered
   * where it would do nothing known.
   */
  #outlasts(): boolean {
    return (this.#runningDelegations.size > 0 && this.#host.canStopOutlasting(this)) || this.#host.stoppableHelpers(this.id).length > 0
  }

  /** Says the idle status again when what outlasts the turn changed while no turn ran. */
  #sayOutlasting(): void {
    if (this.#currentTurn !== null) return
    if (this.#saidOutlasting === this.#outlasts()) return
    this.#emit({ type: 'session/status', sessionId: this.id, status: this.#idleStatus() })
  }

  #failTurn(turn: MutableTurn, message: string, code: AgentError['code'], context?: Pick<NonNullable<Turn['error']>, 'providerReason' | 'resetsAt' | 'billing' | 'limit'>): void {
    if (this.#currentTurn?.id !== turn.id) return
    this.#closePermissionAsks(turn)
    const completedAt = Date.now()
    this.#closeRefused(turn)
    this.#finishToolDelegations(turn, 'failed')
    const finished: Turn = {
      id: turn.id,
      items: [...turn.items],
      status: 'failed',
      ...(turn.model ? { model: turn.model } : {}),
      // The code goes on the turn as well as the event: the turn is what the
      // transcript keeps, and what it reads to offer the one fix that helps.
      error: { message, code, ...context },
      startedAt: turn.startedAt,
      completedAt,
      durationMs: turn.startedAt === null ? null : completedAt - turn.startedAt,
    }
    this.#closeTurn(turn, finished)
    this.#host.emit({
      type: 'error',
      sessionId: this.id,
      error: { message, code },
    })
    this.#takeNext()
  }

  /** The turn is over: nothing is running, and what comes next is a new turn or this one's tail. */
  #closeTurn(turn: MutableTurn, finished: Turn): void {
    this.#currentTurn = null
    this.#turns.push(finished)
    this.#ended = { at: Date.now(), stopped: finished.status === 'interrupted' }
    this.#held = []
    this.#lastMessageId = turn.textMessage?.messageId ?? null
    clearTimeout(turn.own?.timer)
    turn.own?.settle()
    this.#host.emit({ type: 'turn/completed', sessionId: this.id, turn: finished })
    this.#host.emit({ type: 'session/status', sessionId: this.id, status: this.#idleStatus() })
  }
}

/** What a replayed turn that ends mid-step says: it was cut off, and a message carries on. */
const CUT_OFF_MESSAGE = 'Stopped before it finished. Send a message to continue.'

/** `acceptDelegations`' stand-in index for the turn in flight. */
const OPEN_TURN = -1

/** What a stop's reopen may say that is kept: the session's settings, never its content. */
const REOPEN_SETTINGS_UPDATES = new Set(['current_mode_update', 'current_model_update', 'config_option_update'])

interface MutableTurn {
  readonly id: TurnId
  readonly model?: string | null
  /** What each permission request said about its call (`rememberPermissionInput`); never a transcript row. */
  permissionInputs?: Map<string, PermissionInput>
  interruptRequested?: boolean
  /** The person declined one of this turn's requests (a refusal the agent was sent, never a stop). */
  declined?: true
  /** Commands running at Stop and other steps that reported cancellation (`interruptedItems`). */
  stoppedSteps?: Set<string>
  /**
   * Set while the turn is the agent's own doing and no prompt of ours will
   * end it: whether the agent announced it and so will say when it ends,
   * what waits for that, and the timer that ends it otherwise.
   */
  own?: { readonly announced: boolean; readonly settle: () => void; timer?: NodeJS.Timeout }
  /** The agent answered the prompt; the turn closes as soon as that is taken in. */
  answered?: boolean
  /** Replay only: opened by the report the agent went back to work for. */
  opensWithReports?: true
  goalControlled?: boolean
  controls?: Set<Promise<unknown>>
  items: AgentItem[]
  tools?: Map<string, ToolItemState>
  /** The message id the agent gave the text item last written, when it gave one (`#appendText`). */
  textMessage?: { readonly itemId: ItemId; readonly messageId: string }
  /**
   * `null` only for a turn opened while replaying stored history
   * (`#replaying`): the desk already knows when it really started, and
   * stamping `Date.now()` here would re-date it to the moment of replay
   * every time the session is reopened -- and double-count it, since desk
   * turn counting buckets by day (#1047 review). A live turn (`send`) is
   * always a real timestamp.
   */
  readonly startedAt: number | null
}

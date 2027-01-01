import type { RuntimeItemStatus, RuntimeLoadout } from './loadout.js'
import type { ApprovalDecision } from './approval.js'
import type { AttachmentSupport, SessionAttachmentReceipt } from './attachments.js'
import type { AgentEvent } from './events.js'
import type { AccountActivity } from './usage.js'
import type { CeilingLevel } from './evidence.js'
import type { ApprovalId, RuntimeId, SessionId, TurnId } from './ids.js'
import type { UserContent } from './items.js'
import type { ConfigOption, OptionValue } from './options.js'
import type { ManagerControl, ManagerSession, ManagerSessionOptions } from './manager.js'
import type { BackgroundTask } from './tasks.js'
import type { FileMatch } from './wire.js'
import type {
  RateLimits,
  Session,
  SessionOptions,
  SessionSettings,
  SessionSummary,
} from './session.js'

/**
 * The contract every backend implements. Adding a runtime means implementing
 * this and nothing else — the host, the wire protocol, and the UI are already
 * written against it.
 */

/**
 * A model the runtime can run, for display in the catalogue. Choosing one is
 * done through the session's `model` option, which is where the runtime says
 * what is selectable *right now*; this is the descriptive view.
 */
export interface ModelInfo {
  readonly id: string
  readonly displayName: string
  /** The concrete model an explicitly declared alias currently resolves to. */
  readonly aliasOf?: string
  readonly description?: string
  /** The runtime's own names for its reasoning levels, if the model has any. */
  readonly reasoningLevels: readonly { readonly id: string; readonly label: string }[]
  /**
   * True when `reasoningLevels` is not this model's own declaration but a
   * session-wide fallback the adapter read for whatever model a probe
   * happened to have open — a generic ACP agent that declares one effort
   * control for the current session, not one per model. That list is real,
   * but it is only known to be true of the model the probe was actually on;
   * copied onto every other model in the same catalogue read, it can as
   * easily be wrong as right. Absent (or false) means these levels came from
   * the model's own entry and can be trusted to refuse a candidate that names
   * one it does not have — set, a caller must treat them as unknown for that
   * purpose, the same as an empty list, never as proof a level is missing
   * (#1013).
   */
  readonly reasoningLevelsShared?: boolean
  /** Whether the runtime declares a fast service tier for this model. */
  readonly supportsFast?: boolean
  readonly supportsImages: boolean
  /**
   * Whether the model reasons before it answers, when that is a property of
   * the model rather than a level of effort.
   *
   * `optional` means there is a switch: Cursor's Claude families ship a
   * thinking and a non-thinking variant of each effort. `always` means it
   * thinks and cannot be told not to. Absent means the model has no such
   * control — which is not the same as "does not think", only that nothing
   * about it is ours to set.
   */
  readonly thinking?: 'optional' | 'always'
  readonly isDefault?: boolean
  readonly hidden?: boolean
}

/**
 * One identity the runtime is signed in as.
 *
 * A list of these replaces a single nullable email because runtimes model
 * identity in more than one way at once — Codex alone distinguishes an API
 * key, a ChatGPT subscription carrying an email and a plan, and an AWS Bedrock
 * identity carrying neither — and a runtime with no account at all is the
 * empty list rather than a third enum value.
 */
export interface Account {
  /**
   * The runtime's own name for this kind of identity. Opaque to the shell,
   * which uses it only as a stable key; `label` is what gets rendered.
   */
  readonly kind: string
  /** What to show for this identity — an email, "API key", a workspace name. */
  readonly label: string
  readonly email?: string | null
  /** Subscription tier, where the runtime has the concept. */
  readonly planType?: string | null
  /**
   * Adapter-authored name for `planType` ("Business Pro Lite" for
   * `self_serve_business_prolite`). `planType` stays the source's raw id.
   */
  readonly planLabel?: string | null
  /**
   * The runtime saw that it is signed in but cannot say as whom — an ACP
   * agent whose session opened, with no status command to name the person.
   * `label` is then a state ("Signed in") rather than an identity, and a
   * surface that names accounts uses the agent's own name instead.
   */
  readonly anonymous?: boolean
  /**
   * A key account only: the runtime reads this key from somewhere that comes
   * before HarnessDesk's own, and HarnessDesk also keeps a copy that it is not
   * using. The surface that offers to replace or remove the stored key needs
   * this, because the account's kind says where the key being used lives, not
   * whether there is a copy to manage. Always set together with
   * `outranksHandedKey`.
   */
  readonly storedCopy?: boolean
  /**
   * A key account only: the runtime reads this key before the one HarnessDesk
   * hands it when it starts, so a key saved through HarnessDesk is used only
   * once this one is gone — whether or not one is saved yet. A surface that
   * invites a key to be pasted needs this to say so; it is a different fact
   * from `storedCopy`, which is whether there is a saved key to manage.
   */
  readonly outranksHandedKey?: boolean
}

/**
 * A way of signing in that the runtime can drive on the interface's behalf.
 *
 * Declared by the runtime rather than assumed by the shell: a managed Codex
 * configuration can force one method, a local model has none, and an ACP agent
 * names its own. `flow` says what the shell will have to render once the
 * method is started, and nothing else.
 */
export interface AuthMethod {
  readonly id: string
  readonly label: string
  readonly description?: string
  /**
   * `browser`: starting it returns a URL to open, and the runtime finishes the
   * flow on its own. `deviceCode`: it returns a URL plus a one-time code to
   * show. `external`: the runtime cannot drive it from here; `description`
   * says what to do instead. `apiKey`: the agent authenticates with a secret
   * the user pastes — the shell collects it, the credential broker keeps it,
   * and the value never reaches the renderer again.
   */
  readonly flow: 'browser' | 'deviceCode' | 'external' | 'apiKey'
  /**
   * `browser` only: the page can be opened on another device than the one the
   * agent runs on, and the sign-in still finishes — the command waits on its
   * vendor, or takes a code the page shows. Absent when the page hands its
   * result to an address on the agent's own machine, and when nobody has
   * established which it is. A `deviceCode` flow is always this.
   */
  readonly anyDevice?: boolean
  /** `apiKey` only: where the user gets one. */
  readonly helpUrl?: string
  /** `apiKey` only: what the field is called, e.g. "DeepSeek API key". */
  readonly keyLabel?: string
}

/** Reads whose observed answers can be retained across an idle stop. */
export type IdleRuntimeRead =
  | { readonly method: 'listSessions'; readonly query?: ListSessionsQuery }
  | { readonly method: 'defaultSessionOptions' | 'listSkills' | 'listSkillProblems'; readonly cwd?: string; readonly values?: Readonly<Record<string, OptionValue>> }

export interface AccountStatus {
  readonly accounts: readonly Account[]
  /** How to sign in from here. Empty when the runtime has nothing it can drive. */
  readonly signInMethods: readonly AuthMethod[]
  /** The provider explicitly needs no sign-in. An empty method list alone can mean a missing key. */
  readonly signInNotRequired?: boolean
  /**
   * What the agent said when it refused to work signed out, as one sentence.
   * It is said once for the whole account, not once per method: every way in
   * answers the same refusal, and appending it to each method's description
   * printed the same sentence under every one of them.
   */
  readonly refusal?: string
  /**
   * True while the current account has not been verified: nobody is listed
   * because nothing has shown either way now, not because nobody is signed in.
   * A previous process's observation may no longer apply. An ACP
   * agent says whether it is signed in only when a session opens (or is
   * refused), so until then an empty list is "not checked", and a surface
   * that read it as "needs no account" or "not signed in" was wrong both
   * ways (#1759). `signInMethods` may still carry the ways in the agent
   * declared; they are its offer, not a verdict.
   */
  readonly unchecked?: boolean
  /**
   * True when nobody is listed and the agent did not say so itself. Either a
   * conversation was refused for want of a sign-in and the agent has not been
   * asked since, or the command that says who is signed in failed or said
   * neither. Its own record may still name an account; the next read asks it.
   * For anything that would replace a sign-in, this is no proof that there is
   * none.
   */
  readonly unasked?: boolean
  /**
   * True when `accounts` is the last answer, because what says who is signed
   * in could not be read just now, or has not been read since the agent last
   * started. It is right to show, and no proof that the same account is still
   * signed in.
   */
  readonly lastKnown?: boolean
}

/**
 * What to review. The kinds are the ones a code agent has in common — the
 * working tree, a branch, a commit, or free-form instructions — so the shape
 * is shared rather than Codex's.
 *
 * `delivery` is where the review runs: `inline` in the conversation it was
 * asked from, `detached` in a new conversation of its own, which the one it
 * was asked from never hears about. Those are the desk's words, not a wire
 * value to pass on: Codex has a `"detached"` delivery of its own, deprecated
 * in 0.155.0, and the Codex adapter never sends it.
 */
export type ReviewRequest =
  | { readonly type: 'uncommitted'; readonly delivery?: 'inline' | 'detached' }
  | { readonly type: 'baseBranch'; readonly branch: string; readonly delivery?: 'inline' | 'detached' }
  | { readonly type: 'commit'; readonly sha: string; readonly delivery?: 'inline' | 'detached' }
  | { readonly type: 'custom'; readonly instructions: string; readonly delivery?: 'inline' | 'detached' }

/** What starting a sign-in produced, and therefore what the shell has to show. */
export type LoginStart =
  | {
      readonly type: 'browser'
      readonly loginId: string
      /**
       * The page to open, where the runtime has one to hand over — a CLI
       * that printed its link, Codex's own flow.
       *
       * Absent when the *agent* opened the browser: ACP's `authenticate`
       * takes a method id and returns nothing at all, and Antigravity's
       * server calls `webbrowser.open` on its own auth URL inside that call
       * (#749). The flow is under way either way, and the only thing left is
       * its completion; a shell with no URL says so instead of offering a
       * link it has not got.
       */
      readonly url?: string
      /**
       * The sign-in command has asked for a code to be pasted into it: a
       * browser page that cannot hand the result back on its own shows the
       * code instead, and the command waits on its input for it. Set when the
       * ask came before the flow was handed out; one that comes later arrives
       * as `account/loginAwaitsCode`, and so does a second ask after the
       * command refused a code. Either way the code goes back through
       * `submitLoginCode`.
       */
      readonly pasteCode?: boolean
    }
  | {
      readonly type: 'deviceCode'
      readonly loginId: string
      readonly url: string
      readonly code: string
    }

/** What a runtime can do, so the UI can hide controls rather than fail calls. */
export interface RuntimeCapabilities {
  readonly sessionEnvironment: boolean
  readonly resume: boolean
  readonly fork: boolean
  /** Accepts extra folders the agent may read and write beyond its working folder (`SessionSettings.workspaceRoots`). */
  readonly workspaceRoots?: boolean
  /**
   * Of `workspaceRoots`: a load or resume without the list activates none. The agent holds exactly the folders the latest
   * open of a conversation named, and no others, whatever the conversation held before it: ACP says of `session/load` and
   * `session/resume` that "When omitted or empty, no additional roots are activated. When non-empty, this is the complete
   * resulting additional-root list for the loaded session", and of `session/fork` the same. So every open of a
   * conversation, a read of it included (`AgentRuntime.readSession`), carries the complete list, which is `[]` for none,
   * and the host always supplies it (`Host#withProjectRoots`). Unset, an open that names no list leaves the agent with the
   * folders it holds, as a thread does the ones a person added in its settings, and the host takes back only what it heard
   * the agent hold.
   */
  readonly workspaceRootsOnlyTold?: boolean
  readonly steer: boolean
  readonly interrupt: boolean
  readonly listHistory: boolean
  /** Can name the file behind a conversation through `sourceOf`. */
  readonly sourceTranscript?: boolean
  readonly searchHistory: boolean
  readonly imageInput: boolean
  readonly mcp: boolean
  /** Can suppress native configured servers independently for each conversation. */
  readonly nativeServerSelection?: boolean
  readonly skills: boolean
  readonly plans: boolean
  readonly reasoning: boolean
  /** Reports read-only facts alongside its declared session options. */
  readonly optionNotes?: boolean
  /** Reports quota or credit balance. Runtimes on a local model do not. */
  readonly metered: boolean
  /** Has an account to sign in to at all. */
  readonly account: boolean
  /** Supports a standing objective per session. */
  readonly goals: boolean
  /** Can drop the last N turns from a conversation — `AgentSession.rollback`. */
  readonly undo: boolean
  /** Can compact a conversation on demand — `AgentSession.compact`. */
  readonly compaction: boolean
  /** Has a per-conversation memory that can be turned on and off — `AgentSession.setMemoryMode`. */
  readonly memory: boolean
  /** Can review a set of changes on a side thread — `AgentSession.review`. */
  readonly review: boolean
  /**
   * The runtime keeps an archive of its own, and `archiveSession` reaches it.
   *
   * False is the common answer: ACP has no archive method, so Claude Code and
   * Cursor have nowhere to put one. It does not mean the user cannot archive
   * — the host keeps the mark for those runtimes and applies it to their
   * listings — only that the agent's own window will not agree, which is the
   * truth and the reason the flag exists.
   */
  readonly archiveHistory: boolean
  /**
   * The runtime keeps the conversation's name, and `setTitle` reaches it.
   *
   * False is the common answer, and for the same reason as the archive: ACP's
   * session surface has no way to name anything, so Claude Code, Cursor and
   * every other agent behind the bridge had nowhere to put a name and
   * renaming one failed outright. It does not mean the user cannot name a
   * conversation — the host keeps the name for those runtimes and serves it
   * everywhere a title is read — only that the agent's own window will go on
   * calling it whatever it called it, which is the truth and the reason the
   * flag exists.
   */
  readonly nameHistory: boolean
  /** Native deletion's declared destination; Delete everywhere admits only Trash. */
  readonly deleteHistory: false | 'trash' | 'erase'
  /** False when the agent's durable history cannot serve a readable body. */
  readonly readableHistory?: boolean
  /**
   * A full read of a conversation replays every person message the agent
   * recorded, in order, from the agent's own durable record. Where the desk
   * has a whole copy of the chat, that copy stays the body as it is, and what
   * such a record goes on with is added behind it; where it has none, the
   * record is the body. Narrower than `readableHistory`: a readable record can
   * still be replayed lossily, and an agent that only reads back part of its
   * record must leave this out. Nothing is added while a turn runs.
   */
  readonly completeReplay?: boolean
  /**
   * A conversation's `createdAt` is when it began, as the agent recorded it. Left out where the agent lists only
   * its last activity and `createdAt` stands in for a start nobody measured, so nothing presents it as one.
   */
  readonly startTimes?: boolean
  /** Surfaces a plugin catalogue — `RuntimeExtensions.catalog`. */
  readonly extensionStore: boolean
  /** Exposes configured hooks — `AgentRuntime.listHooks`. */
  readonly hooks: boolean
  /** HarnessDesk's plugin tools reach this runtime's sessions. */
  readonly pluginTools: boolean
  /**
   * A standing instruction the desk hands the agent reaches it through the
   * agent's own instruction layer — Codex's developer instructions, a
   * bridge's system-prompt append — and never through the conversation. An
   * agent without this hears it only through the tool server it accepts, or
   * not at all; the desk never puts the sentence in the person's message.
   */
  readonly instructions: boolean
  /**
   * The runtime keeps a registry of work that outlives a turn, and will
   * answer for it. See `RuntimeTasks`.
   *
   * False is the honest answer for most agents rather than a gap: an agent
   * whose commands all end with the turn has no background tasks to show, and
   * an empty panel would suggest it lost some.
   */
  readonly backgroundTasks: boolean
  /** MCP permissions are asked one tool at a time, and the host cannot answer them. */
  readonly perToolMcpApproval: boolean
}

/**
 * What a runtime may claim before it has observed anything: nothing.
 *
 * Capabilities are observations, not defaults. An adapter that has not
 * completed a handshake with its agent has observed nothing, and an agent
 * that cannot start can do nothing — so this is the honest starting point,
 * with each true arriving only once the runtime has seen the evidence for
 * it. Spread it and override the facts that genuinely hold without a live
 * process (an account answered by a CLI, say).
 */
export const NO_CAPABILITIES: RuntimeCapabilities = {
  sessionEnvironment: false,
  resume: false,
  fork: false,
  steer: false,
  interrupt: false,
  listHistory: false,
  searchHistory: false,
  imageInput: false,
  mcp: false,
  skills: false,
  plans: false,
  reasoning: false,
  metered: false,
  account: false,
  goals: false,
  undo: false,
  compaction: false,
  memory: false,
  review: false,
  archiveHistory: false,
  nameHistory: false,
  deleteHistory: false,
  extensionStore: false,
  hooks: false,
  pluginTools: false,
  instructions: false,
  backgroundTasks: false,
  perToolMcpApproval: false,
}

/**
 * The runtime's own words for the few things a shell has to say *about* it.
 *
 * Without this, the interface ends up asserting things only one runtime makes
 * true — "run `codex login`", "sessions from the VS Code extension appear here",
 * "out of credits" — and every one of those becomes a lie the moment a second
 * runtime is selected. A runtime that wants to be described accurately describes
 * itself; the shell renders what it is given and invents nothing.
 */
export interface RuntimePresentation {
  /** Native commit credit supplied by the adapter; absent or null adds no runtime trailer. */
  readonly coAuthor?: { readonly name: string; readonly email: string } | null
  /** What to call it in the interface. */
  readonly name: string
  /**
   * The name its user knows the same program by, when that is not `name` — a
   * vendor's rebrand leaves people looking for the old name. Shown beside the
   * name and searched, never a second runtime.
   */
  readonly alias?: string
  /** The runtime's own explanation when it will withhold the desk's tool server in a folder. */
  readonly pluginToolsUnavailable?: string
  /** Adapter-authored wording for MCP tool approvals that the host cannot attribute. */
  readonly boardToolApproval?: {
    readonly permanentApprovalSetting: string
    /** The label for the one tool-scoped session grant (`grant: 'session-tool'`). */
    readonly sessionOptionLabel?: string
    /** The label for the plain approve choice, which agents word differently ("Allow"). */
    readonly onceOptionLabel?: string
  }
  /**
   * Whose mark to draw beside the name: a lobe-icons key such as `codex`,
   * `claudecode`, `cursor`, `geminicli`, `githubcopilot`. Optional — the
   * interface infers the common ones from the name — but a runtime that knows
   * what it is should say so rather than be guessed at.
   */
  readonly brand?: string
  /** One line on what it is, for the runtime picker. */
  readonly tagline?: string
  /** How a person signs in and out, when there is an account. */
  readonly signIn?: { readonly command?: string; readonly url?: string }
  readonly signOut?: { readonly command?: string }
  /** Where the runtime keeps its own configuration, e.g. `~/.codex`. */
  readonly configLocation?: string
  /** What this runtime calls reusable instruction bundles, if it has them. */
  readonly skillsLabel?: string
  /**
   * How to install it, shown when it is missing. `package` is its npm name,
   * when it is published there, so the host can tell when a newer one exists
   * — see `RuntimeInfo.update`.
   */
  readonly install?: { readonly command?: string; readonly url?: string; readonly package?: string }
}

/**
 * A newer build of the runtime than the one running, when the host can tell.
 *
 * Advisory only: nothing is blocked and nothing is installed. It exists so
 * that a model list which has stopped growing — an agent too old to read its
 * own vendor's catalogue — is explained next to the list, rather than left as
 * a mystery the user has to take to a terminal.
 */
export interface RuntimeUpdate {
  readonly version: string
  /** What to run to get it, when the runtime's presentation knows. */
  readonly command?: string
  readonly url?: string
}

/**
 * The road a copy of an agent took onto this machine, read off its path.
 * `harnessdesk` is the desk's own download; everything else is the person's,
 * which the desk names an update command for and never runs itself.
 */
export type InstallChannel =
  | 'harnessdesk'
  | 'homebrew'
  | 'npm-global'
  | 'bun'
  | 'uv-tool'
  | 'pipx'
  | 'cargo'
  | 'app-bundle'
  | 'installer'
  | 'path'

/**
 * Where one copy stands: `chosen` runs, `pinned` runs because the person
 * said so, `older` is a fine copy outranked by a newer one, `too-old`
 * cannot do the job, `unreadable` never answered for its version.
 */
export type InstallStanding = 'chosen' | 'pinned' | 'older' | 'too-old' | 'unreadable'

/** One copy of the agent found on this machine. */
export interface InstallCopy {
  readonly path: string
  readonly version: string | null
  readonly channel: InstallChannel
  /** The channel as a word, completing "installed via …". */
  readonly channelLabel: string
  readonly standing: InstallStanding
  /** True for the desk's own download, which the desk may replace. */
  readonly managed: boolean
  /** What to run to update this copy, when its road has a verb; null for the desk's own. */
  readonly updateCommand: string | null
}

/**
 * Every copy of an agent on this machine and which one answers — attached
 * by the host for runtimes whose agent it knows how to look for. The rule
 * is Codex's: the newest copy that is new enough runs, unless one is
 * pinned; the row's own command (a registry download, a package runner) is
 * the fallback when nothing installed qualifies.
 */
export interface InstallInfo {
  readonly copies: readonly InstallCopy[]
  /** The installed copy that answers; null when the fallback does. */
  readonly chosen: InstallCopy | null
  readonly policy: 'newest' | 'pinned'
  /** What the row itself runs when no installed copy is chosen. */
  readonly fallback: {
    readonly command: string
    readonly version: string | null
    /** True when the fallback is a download the desk made and can replace. */
    readonly managed: boolean
    /** True when the fallback is the copy the agent's bridge carries, which ships with HarnessDesk. */
    readonly bundled?: boolean
  } | null
  /** The oldest version that can do the job, and why, when there is a floor. */
  readonly minVersion?: string
  readonly minVersionReason?: string
  /** A newer build the desk itself can install, for a managed fallback. */
  readonly registryUpdate?: { readonly version: string } | null
  /**
   * Where the agent keeps its own world, and the variable that moves it. `movedTo` is that variable's value when the
   * row sets it, and absent when the home is the default: `env` names what *can* move it, not that it was moved.
   */
  readonly home?: { readonly path: string; readonly env?: string; readonly movedTo?: string; readonly note?: string }
  /** How a person signs in, when the desk cannot drive it: the terminal command, and why. */
  readonly signIn?: { readonly terminal?: string; readonly note: string }
  /** The one-line install for a machine with no copy at all. */
  readonly installCommand?: string
  readonly checkedAt: number
}

export interface CeilingSetting {
  readonly option: string
  readonly value: OptionValue
}

export interface CeilingControl {
  readonly settings: readonly CeilingSetting[]
  readonly how: string
}

/**
 * How a runtime holds a narrowed write list: the settings it takes, read back like a ceiling's, then the folders it
 * reports through `AgentSession.writeRoots`. `folderOff` is the consequence of turning one folder off, in the person's
 * words, for the Access fold; the adapter writes it, so the UI never names a runtime.
 */
export interface GrantControl {
  readonly settings: readonly CeilingSetting[]
  readonly how: string
  /** The list must contain the conversation's own folder. */
  readonly includesCwd: boolean
  readonly folderOff: string
}

/** What a runtime reports of the folders a conversation may change. `why` set: it cannot say, and the list is asked. */
export interface WriteRootsReadback {
  readonly roots: readonly string[]
  /** It also writes its temporary folders. */
  readonly temporary: boolean
  /** Whether helpers it starts keep these folders: `kept` only when proven; `unknown` makes the list asked. */
  readonly helpers: 'none' | 'kept' | 'unknown'
  readonly why: string | null
  /**
   * The folders it was told wait for the agent's next turn, and what it reports of them is not what they will be: the list is asked,
   * whatever `why` says, and the host reads again once a turn has ended. Said only while they wait; absent otherwise.
   */
  readonly queued?: boolean
}

export interface RuntimeInfo {
  readonly id: RuntimeId
  readonly name: string
  /** Version of the underlying agent binary, once discovered. */
  readonly version?: string | null
  /** Attached by the host when a newer version is published. See `RuntimeUpdate`. */
  readonly update?: RuntimeUpdate | null
  /**
   * When the host last re-asked this runtime what it offers (models, modes,
   * levels) — see `AgentRuntime.refreshCatalog`. Attached by the host; null
   * until the first refresh after start.
   */
  readonly catalogCheckedAt?: number | null
  /**
   * Set while the agent's last attempt to open a conversation was refused
   * because it has no models to offer this account (`NoModelsAvailableError`):
   * the sentence to show, naming the agent by `presentation.name`. A surface
   * refuses a new conversation up front with it instead of a bare model
   * picker. Cleared as soon as a conversation opens again or the agent
   * restarts, and no longer claimed a minute after the refusal (the account
   * may have gained a model; the next open asks again); absent otherwise.
   */
  readonly modelsUnavailable?: string
  /**
   * Set when the runtime is a bridge driving a separate agent CLI — an ACP
   * shim that wraps Claude Code, say. `version` above is then the bridge's,
   * and this is the agent's, which is the one that decides what models
   * exist. Null when the bridge is running its own embedded copy.
   */
  readonly drives?: { readonly command: string; readonly version: string | null } | null
  /**
   * Every copy of the agent on this machine and which one answers. Attached
   * by the host, which is the only layer that knows where to look; absent
   * for a runtime whose agent the host has no table for.
   */
  readonly install?: InstallInfo | null
  readonly capabilities: RuntimeCapabilities
  /** Explicit workspace approval policy and unattended access for a single conversation. */
  readonly briefModes?: Readonly<Partial<Record<'write' | 'full', CeilingControl>>>
  readonly ceilings?: Readonly<Partial<Record<CeilingLevel, CeilingControl>>>
  /** How this runtime holds a narrowed grant, per dimension; absent means it holds none and every list is asked. */
  readonly grantControls?: { readonly write?: GrantControl }
  /** How this runtime holds a manager session (`AgentRuntime.openManager`); absent means it cannot hold one. */
  readonly manager?: ManagerControl
  /**
   * `never`: the desk does not offer this agent for work it starts by itself while nobody is there. Absent: the person
   * may switch that on for it, and until they do it is off.
   */
  readonly unattended?: 'never'
  readonly presentation: RuntimePresentation
  /**
   * Phase 12's stronger session contract: whether this runtime build can
   * negotiate a scoped, per-Seat skill/server filter and prove what it
   * loaded — never to be confused with the broad, always-on
   * `RuntimeCapabilities.skills`/`.mcp` above. Absent (not merely `false`)
   * for a runtime that has not been measured against this contract; decision
   * 16 is explicit that the older capabilities never stand in for it.
   */
  readonly attachments?: AttachmentSupport
  /**
   * Which vendor's models this runtime's sessions reach, as its adapter
   * resolved it from the agent's own configuration. Null when the adapter
   * has a reader but cannot tell — and always null when anything the person
   * configured (an environment variable, a settings file, a gateway) could
   * point the agent at another provider or base URL: a runtime built by one
   * vendor can be calling another's models. Undefined (and absent, which
   * reads the same) when this runtime has no provider reader at all. A step
   * that must be independent of another refuses either the same way — an
   * unknown provider is never assumed independent — but the two are worth
   * telling apart when a person is told why a step will not seat: one names
   * something to fix, the other does not. Never a guess from the runtime's
   * name.
   */
  readonly provider?: string | null
  /**
   * `registry` when this runtime exists because the user's agent registry
   * names it — which is what makes it removable from the interface. Attached
   * by the host; absent for built-in discovery (Codex) and account slots,
   * which have removal stories of their own.
   */
  readonly origin?: 'registry'
  /**
   * The wire protocols this backend can speak to a model endpoint, e.g.
   * `['responses']`. What decides whether a model route can be offered: a
   * route whose protocol the backend cannot speak is shown greyed with the
   * reason, never hidden. Empty or absent means routes are not applicable.
   */
  readonly supportedWireProtocols?: readonly string[]
  /**
   * Which agent this runtime is *one account of*, when the machine holds more
   * than one. Attached by the host, never declared by the runtime: an agent
   * that keeps a single credential — Codex keeps one `auth.json` — is given
   * several accounts by running it several times over separate credential
   * homes, and only the wiring knows it did that.
   *
   * Absent for an agent with one account, which is every agent until someone
   * adds a second.
   */
  readonly slot?: {
    /** The primary runtime's id; every account of one agent shares it. */
    readonly agent: RuntimeId
    /** Where this account's credential lives, for the settings page to name. */
    readonly home: string | null
    /** False for the agent's original account, which owns the real home. */
    readonly removable: boolean
    /** Removing this slot can leave credentials with the agent or system. */
    readonly forgetUnknown?: true
    /** Whether the host can make one more account of this agent. */
    readonly canAdd: boolean
    /** The credential cannot name this account, so the person names it when adding it. */
    readonly asksName?: true
    /** This account keeps its own folder and conversations, separate from its peers. */
    readonly ownSessions?: true
    /** The agent can also run an account against the person’s own endpoint. */
    readonly gateways?: true
    /**
     * Set when this account reaches the model through an endpoint of the
     * user's own — an API key or a gateway — rather than the vendor plan the
     * primary signs into. The agent and its models are unchanged; only who
     * pays is. Absent on a plan account, which is the common case.
     *
     * The credential is not here and never travels: what the renderer gets is
     * the name the user gave it and where it points.
     */
    readonly gateway?: {
      readonly name: string
      readonly endpoint: string
    }
  }
}

/** Bounded native identifiers, independent of the Library's catalogue names. */
export const isNativeServerName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_:@/.-]{1,128}$/.test(value)

export interface RuntimeResources {
  readonly runtime: RuntimeId
  readonly observedAt: number
  readonly processes: number | null
  readonly residentBytes: number | null
  readonly canRecycle: boolean
  readonly reason: string | null
}

/**
 * Whether the runtime can be used right now, and if not, what the user should
 * do about it. The UI renders this directly on the first-run screen.
 */
export type RuntimeHealth =
  | { readonly state: 'ready' }
  | { readonly state: 'idle' }
  | { readonly state: 'starting' }
  | {
      readonly state: 'unavailable'
      /**
       * `notInstalled` says there is no copy of the program on this machine.
       * `unreadable` says there is one and it would not answer — it failed to
       * run, or did not answer in time — in a way a later ask may change, so
       * the host asks again: when the PATH changes and, for the first seconds,
       * on a schedule. A copy that is there is never `notInstalled`.
       * `spawnFailed` says discovery or launch found a program that could
       * not start; unlike `unknown` (also used for a stop), it is remembered.
       * It also covers wrapped non-spawn start errors ("Could not start …",
       * "Restart failed"); the worst case is one background start at the next
       * desk open, which clears on ready.
       */
      readonly reason: 'notInstalled' | 'unreadable' | 'versionTooOld' | 'spawnFailed' | 'crashed' | 'unknown'
      readonly message: string
      readonly remediation?: string
    }

/**
 * A definition an agent read and would not load, in the agent's own words.
 *
 * The distinction this exists for: from disk, a bundle whose `SKILL.md` an
 * agent *rejects* and one it has simply not re-read yet are the same bundle.
 * The library could not tell them apart and called both "not loaded yet",
 * which is right about the second and permanently wrong about the first —
 * restarting the agent repeats the rejection for ever.
 *
 * Measured on Codex 0.149.0 (2026-09-06): `skills/list` answers with an
 * `errors` array beside the skills, one entry per file it refused, naming the
 * file and the reason — "missing YAML frontmatter delimited by ---", "missing
 * field `description`". The agent already knows; nothing here has to guess.
 *
 * `path` is the agent's own spelling, which is the definition file rather
 * than the bundle directory — the same difference `LibraryReach.reportedPath`
 * documents.
 */
export interface SkillProblem {
  readonly path: string
  readonly message: string
}

/** A reusable instruction bundle the runtime exposes to the agent. */
export interface SkillInfo {
  readonly name: string
  readonly description: string
  readonly enabled: boolean
  readonly path?: string | null
  /**
   * Where it came from. Runtimes that distinguish report one of `user`
   * (the person's own), `repo` (the open project's), `system` (shipped with
   * the runtime) or `admin` (managed); anything else is shown as-is.
   */
  readonly scope?: string
  /**
   * Whether this client may turn it off. Absent means yes. False is for a
   * runtime that can only *say* what it has — an ACP agent declares its
   * commands and offers no way to disable one — so the interface shows the
   * list without a switch that would always fail.
   */
  readonly toggleable?: boolean
  /** The name as a sentence — "Add Admin Task" for `add-admin-task`. */
  readonly displayName?: string
  /** A one-line summary for lists; `description` keeps the full text. */
  readonly shortDescription?: string | null
  /**
   * An icon the runtime supplied, as a `data:` URI. Never a remote URL: the
   * renderer is single-origin and its CSP allows `img-src 'self' data: blob:`,
   * so an adapter inlines the installed skill's own icon file or sends null.
   */
  readonly iconUrl?: string | null
  /** The skill's own accent, for a tile when there is no icon. */
  readonly brandColor?: string | null
}

/**
 * A hook the runtime runs around the agent's work, shown so a user can see
 * what is wired in and whether the runtime trusts it. Read-only here — hooks
 * are configured on disk, and editing them is the runtime's job.
 */
export interface HookInfo {
  readonly id: string
  readonly event: string
  readonly source: string
  /** The runtime's own trust verdict — trusted, untrusted, managed, or modified. */
  readonly trust: string
  readonly enabled: boolean
  /** True when a managed policy installed it; such a hook cannot be turned off locally. */
  readonly managed: boolean
}

export interface Page<T> {
  readonly data: readonly T[]
  readonly nextCursor?: string | null
}

export interface ListSessionsQuery {
  readonly cursor?: string | null
  readonly pageSize?: number
  /** Restrict to sessions rooted at this directory. */
  readonly cwd?: string
  /**
   * Which side of the archive to answer with. Two values rather than a
   * boolean because no backend offers a third: Codex's `thread/list` takes
   * `archived`, where true returns *only* archived threads, and the host's
   * own archive — the one every agent that keeps none is given — can filter
   * either way but has no use for a mixed list. A screen showing the archive
   * asks for `only`; everything else takes the default.
   */
  readonly archived?: ArchiveFilter
}

/** `exclude` is the default everywhere: the archive is somewhere you go. */
export type ArchiveFilter = 'exclude' | 'only'

/**
 * What a delete actually did, for the interface to report afterwards.
 *
 * The difference matters to the person who clicked. `trash` means the
 * conversation is sitting in the OS trash and can be dragged back out;
 * `removed` means it is gone. Saying "moved to the Trash" about an erasure
 * would be the worst kind of reassuring.
 */
export interface SessionDeletion {
  readonly warning?: string
  /** The desk's sentence about what went with its worktree besides the files Git has. */
  readonly went?: string
  /** The test reports from its worktree that are in the Trash. */
  readonly reports?: readonly string[]
  readonly disposition: 'trash' | 'removed'
  /** How many files or folders moved, when the runtime counted them. */
  readonly removed?: number
}

export type Unsubscribe = () => void

export interface FileEntry {
  readonly name: string
  readonly kind: 'file' | 'directory' | 'other'
}

export interface FileMetadata {
  readonly kind: 'file' | 'directory' | 'other'
  readonly isSymlink: boolean
  readonly modifiedAt: number | null
  readonly size?: number
}

/** A file read is tagged so a missing path cannot be mistaken for unreadable
 * bytes (or for text that happened to decode with replacement characters). */
export type WorkspaceReadFileResult =
  | { readonly kind: 'text'; readonly content: string; readonly truncated: boolean; readonly hash: string }
  | { readonly kind: 'binary'; readonly size: number; readonly hash?: string; readonly content?: string }
  | { readonly kind: 'tooLarge'; readonly size: number }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unreadable'; readonly message: string }

export const WORKSPACE_TEXT_LIMIT_BYTES = 2 * 1024 * 1024
export const WORKSPACE_BINARY_LIMIT_BYTES = 10 * 1024 * 1024

/** The runtime can identify that a bounded read exceeded its requested limit. */
export class RuntimeFileTooLargeError extends Error {
  readonly kind = 'tooLarge' as const

  constructor(readonly size: number) {
    super(`File exceeds the requested read limit (${size} bytes).`)
    this.name = 'RuntimeFileTooLargeError'
  }
}

/**
 * Files as the runtime sees them.
 *
 * Offered by a runtime that has its own view of the filesystem — Codex's
 * `fs/*` and `fuzzyFileSearch` — so that what the person browses and what the
 * agent reads are the same thing, and so `@` mentions rank the way the
 * runtime's other clients rank them. A runtime without one gets HarnessDesk's
 * local reader instead, chosen by this member's absence rather than by a
 * failed call.
 *
 * This is a view, not a sandbox. Codex's `fs/*` reads and writes anywhere the
 * process can (observed on 0.135.0: `/etc/hosts` under a read-only thread),
 * so confinement to the open workspace is the host's job, whichever reader
 * serves the call.
 */
export interface RuntimeFiles {
  /** Ranked by the runtime's own matcher. An empty query may return nothing. */
  search(roots: readonly string[], query: string, limit: number): Promise<readonly FileMatch[]>
  /** Every file read is explicitly bounded; readers must refuse if they cannot honor the cap. */
  read(path: string, maxBytes: number): Promise<Uint8Array>
  /** Absent for a runtime whose view is read-only. */
  write?(path: string, data: Uint8Array): Promise<void>
  list(path: string): Promise<readonly FileEntry[]>
  stat(path: string): Promise<FileMetadata>
  /**
   * Reports changes under `path`. Codex's watch is not recursive: a change in
   * a subdirectory is not reported, so a caller showing a tree watches each
   * directory it shows.
   */
  watch(path: string, listener: (changedPaths: readonly string[]) => void): Promise<Unsubscribe>
}

export interface TerminalSize {
  readonly rows: number
  readonly cols: number
}

/** A process the runtime is running on the interface's behalf, inside its sandbox. */
export interface RuntimeProcess {
  write(data: Uint8Array): Promise<void>
  /** Only meaningful for a process spawned with a PTY. */
  resize(size: TerminalSize): Promise<void>
  kill(): Promise<void>
  onOutput(listener: (stream: 'stdout' | 'stderr', data: Uint8Array) => void): Unsubscribe
  /** Fires once. `exitCode` is -1 when the runtime could not say. */
  onExit(listener: (exitCode: number) => void): Unsubscribe
}

/**
 * Commands run by the runtime, in its sandbox, for the person rather than
 * for the agent — the integrated terminal and one-off palette actions.
 *
 * The point is the sandbox: a terminal HarnessDesk spawned itself would run
 * outside whatever the agent is confined to, and a person typing `rm -rf` in
 * it would be doing what the agent cannot. With `session`, the process runs
 * under that conversation's permissions; without, under the runtime's
 * defaults. Codex's `process/spawn` is deliberately not used here — it is
 * documented, and was observed, to run without a sandbox.
 */
/**
 * Work the *agent* started that outlives the turn — see `BackgroundTask`.
 *
 * The mirror image of `RuntimeProcesses`: there, the person asks and the
 * runtime runs it; here, the agent asked, the runtime is already running it,
 * and this is the window onto what it has going. The runtime owns the
 * processes either way — HarnessDesk asks, it never spawns.
 *
 * Offered only by a runtime with a real registry behind it. An adapter that
 * would have to infer the list from its own transcript should leave this out:
 * a task's whole point is that it outlives the turn its row sits in, so a
 * reconstruction is wrong exactly when it matters.
 */
export interface RuntimeTasks {
  /**
   * Everything the runtime knows about for this conversation, running and
   * finished, in no particular order — `orderTasks` decides that.
   */
  list(session: SessionId): Promise<readonly BackgroundTask[]>
  /**
   * Ends one. `false` when the runtime does not know the id, or would not —
   * an already-finished task is `false`, not an error, because two windows
   * can press the same button.
   */
  stop(session: SessionId, taskId: string): Promise<boolean>
  /**
   * Lets the runtime forget the tasks that have finished. Optional: a runtime
   * whose list is the *live* set has nothing to forget, and the host drops its
   * own memory of them either way.
   */
  clear?(session: SessionId): Promise<void>
}

export interface RuntimeProcesses {
  /** Whether the profile used by spawn for this session prevents listening on a port. */
  blocksListening?(session: SessionId): Promise<boolean>
  spawn(options: {
    readonly cwd: string
    readonly command: readonly string[]
    readonly tty: boolean
    readonly size?: TerminalSize
    readonly session?: SessionId
    /**
     * Run outside any sandbox (full access), not under the session's profile
     * nor the runtime's configured default. Only after the person allowed it.
     */
    readonly outsideSandbox?: boolean
    /**
     * Variables set on top of the environment the runtime would give the
     * process anyway. A terminal names the emulator that draws it here
     * (`TERM`), because the runtime's own environment comes from a desktop
     * app with no terminal of its own and carries none.
     */
    readonly env?: Readonly<Record<string, string>>
  }): Promise<RuntimeProcess>
}

/**
 * A plugin in a backend's own catalogue, flattened for a store view: what to
 * show (name, description, category, logo, screenshots, reviews), where it
 * came from (marketplace), and what can be done with it (install, enable).
 * Codex's `plugin/list` and `app/list` both normalise onto this.
 */
export interface RuntimePlugin {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly category?: string
  readonly developer?: string
  /**
   * The listing's logo, as a `data:` URI. Never a remote URL — see the note on
   * `SkillInfo.iconUrl`. In practice only installed entries carry one, because
   * a catalogue's logo lives on the catalogue's own host.
   */
  readonly logoUrl?: string | null
  /** The listing's accent colour, for a tile when there is no logo. */
  readonly brandColor?: string | null
  readonly screenshotUrls?: readonly string[]
  readonly keywords?: readonly string[]
  /** The marketplace it belongs to, for install and for grouping. */
  readonly marketplace?: string
  readonly installed: boolean
  /**
   * Whether the runtime will actually run it.
   *
   * Not the other half of a switch — nothing here can set it. Codex reports
   * an installed plugin as disabled when an administrator, the account's
   * plan, or a missing dependency has taken it away, and a row that drew
   * only `installed` said "Installed" over a plugin that would never run.
   */
  readonly enabled: boolean
  /** Why it is off, in the runtime's own words, when it says. */
  readonly disabledReason?: string | null
  /** True for an app-store listing that is authenticated/linked rather than installed on disk. */
  readonly external?: boolean
  /** Where to go to install or link it, when that happens outside HarnessDesk. */
  readonly installUrl?: string | null
}

export interface RuntimeCatalog {
  readonly plugins: readonly RuntimePlugin[]
  readonly marketplaces: readonly string[]
  /** A marketplace that failed to load, so a silently broken one is a message, not a gap. */
  readonly loadErrors: readonly { readonly source: string; readonly message: string }[]
  readonly featured: readonly string[]
}

export type McpAuth = 'none' | 'oauth' | 'token' | 'needsLogin'

/** One MCP server the backend has configured, and what it is offering right now. */
export interface McpServer {
  readonly name: string
  readonly tools: readonly string[]
  readonly resources: number
  readonly auth: McpAuth
  /** Absent when the backend cannot report the connection state. */
  readonly status?: RuntimeItemStatus
}

/**
 * A backend's own extension plane, surfaced rather than replaced. HarnessDesk
 * runs no registry of its own here: it renders what the backend reports and
 * drives the backend's install, enable, and MCP-login flows. Optional, and
 * gated by `RuntimeCapabilities.extensions` / `.mcp` — a backend without one
 * simply has no store or servers view.
 */
/**
 * A configuration the runtime found from another agent that it can import —
 * skills, MCP servers, sessions, and so on from Claude Code or elsewhere. The
 * `token` is opaque: the shell shows `label` and passes the token back to
 * import, without knowing what is inside.
 */
export interface ImportableConfig {
  readonly kind: string
  readonly label: string
  readonly token: unknown
}

export interface RuntimeExtensions {
  catalog(cwd?: string): Promise<RuntimeCatalog>
  /** What could be imported from other agents on this machine. Empty when nothing, or unsupported. */
  detectImports(cwd?: string): Promise<readonly ImportableConfig[]>
  /** Imports the chosen configurations. */
  importConfigs(items: readonly ImportableConfig[]): Promise<void>
  /**
   * Searches the backend's app/connector directory, which is far larger than
   * the plugin catalogue — thousands of entries on Codex — so it is queried,
   * not listed. An empty query returns the first page.
   */
  searchApps(query: string, cursor?: string | null): Promise<{ readonly apps: readonly RuntimePlugin[]; readonly nextCursor?: string | null }>
  install(marketplace: string, pluginName: string): Promise<void>
  uninstall(pluginId: string): Promise<void>
  mcpServers(cwd?: string): Promise<readonly McpServer[]>
  /** Starts a server's OAuth flow; the URL is opened in the browser. */
  mcpLogin(name: string): Promise<string>
  /** Re-reads MCP configuration from disk. */
  reloadMcp(): Promise<void>
}

/**
 * What `AgentRuntime.checkInstallation` found: the same build as before, or a
 * different one — and whether the runtime moved onto it. It moves only when
 * idle; a runtime with a turn in flight reports the change and waits to be
 * asked again.
 */
export type InstallationCheck =
  | { readonly changed: false }
  | {
      readonly changed: true
      readonly from: string | null
      readonly to: string | null
      readonly restarted: boolean
    }

/**
 * What a catalogue refresh actually did.
 *
 * `reason` is a sentence for a person, not a code: the two ways a refresh
 * declines are "a turn is in flight" and "this agent keeps no sessions and
 * some are open", and both are things somebody can wait out or act on. It is
 * absent when the refresh happened.
 */
export interface CatalogRefresh {
  readonly refreshed: boolean
  readonly reason?: string
  /** Only work that outlasted its turn stood in the way. A person may have it done all the same (`anyway`), which ends that work. */
  readonly anyway?: true
}

/** What telling a runtime its secret changed actually achieved. */
export type SecretReload = 'restarted' | 'busy' | 'deferred' | 'unsupported'

/** Host-owned display observations; absent fields mean not known yet. No credentials. */
export interface RuntimeObservations {
  readonly models?: readonly ModelInfo[]
  readonly options?: readonly ConfigOption[]
  readonly sessionOptions?: readonly ConfigOption[]
  readonly commands?: readonly SkillInfo[]
  readonly account?: AccountStatus & {
    /** Observed permitted flow kinds, without descriptors or login payloads. Absent means unknown. */
    readonly signInFlows?: readonly AuthMethod['flow'][]
  }
  readonly info?: Pick<RuntimeInfo, 'version' | 'capabilities'>
  /** The agent's last answer about a sign-in was a refusal; see `AgentRuntime.awaitsSignIn`. */
  readonly signInRefused?: boolean
  /**
   * The version of the agent process the host last launched. Read before the
   * agent has started again, so a page that depends on how this build behaves
   * judges as it will once the agent is up.
   */
  readonly launchedVersion?: string
}

export interface SessionSource {
  readonly path: string
  readonly mtimeMs: number
  readonly size: number
}

/** Local-only provenance for a close event emitted directly by this handle. */
const localCloseOrigins = new WeakMap<object, AgentSession>()
export const localSessionClose = <T extends AgentEvent>(event: T, handle: AgentSession): T => {
  localCloseOrigins.set(event, handle)
  return event
}
export const localSessionCloseOrigin = (event: AgentEvent): AgentSession | undefined => localCloseOrigins.get(event)

/** A process that finished a deliberate idle or handle release for this conversation. */
export interface RuntimeResumeRelease {
  readonly sessionId: SessionId
  /** The handle that initiated the release. A shared process can also retire owners for other sessions. */
  readonly handle?: AgentSession
}

/** Internal ownership of one resume attempt; never sent over the renderer wire. */
export interface RuntimeResumeAttempt {
  readonly result: Promise<AgentSession>
  /** True only when this exact attempt newly owns this delivery and may close it. */
  readonly ownsHandle?: (handle: AgentSession) => boolean
  /** Resolve only once this exact attempt cannot affect a future open; preserve a published/shared handle. */
  readonly retire: (state: { readonly published: boolean }) => Promise<void>
}

/** A locally captured conversation folder. Verify it again before a provider opens a process there. */
export interface SessionReopenFolder {
  /** The working directory as first recorded in this conversation's history. */
  readonly historyCwd: string
  readonly path: string
  verify(): Promise<void>
}

/** Filesystem layout of the selected CLI when it differs from its display brand. */
export interface RuntimeInventoryProfile {
  readonly brand: string
  /** Absolute vendor data directory, when overridden by the launch environment. */
  readonly home?: string
}

export interface AgentRuntime {
  readonly inventoryProfile?: RuntimeInventoryProfile | undefined
  /** Restore last live observations before starting a process. */
  restoreObservations?(observations: RuntimeObservations): void
  /** Answers already learned; taking this snapshot never opens a probe. */
  observations?(): RuntimeObservations
  readonly info: RuntimeInfo
  /**
   * Whether archiveHistory and nameHistory already identify their authority.
   * False means an unstarted adapter has not learned them yet; start it before
   * choosing local storage. Absent means those declarations are settled.
   */
  historyAuthorityKnown?(): boolean

  /**
   * Where this runtime's conversations are stored, when the store is one it
   * can be sharing with another runtime. Two runtimes answering with the same
   * string are looking at the same conversations, and a session id means the
   * same thing to both.
   *
   * Two accounts of one agent share a store — a Codex account slot's home is
   * the agent's own home in symlinks — and the agent underneath usually
   * permits exactly one live writer per conversation. So the host has to know
   * that a conversation listed by one account may already be *held* by
   * another: resuming it again would be refused, and the refusal would name
   * neither account.
   *
   * Absent when the runtime's conversations are its own, which is every agent
   * until someone adds a second account.
   */
  readonly sessionStore?: string | null

  /**
   * `info.provider` for a session working in `cwd`, for an agent that also
   * reads configuration kept in the project itself — which can point that
   * folder's sessions somewhere else. Absent: `info.provider` holds for
   * every folder. The project's files arrived with a clone, so they are read
   * bounded, without blocking and refusing links; anything that cannot be
   * read that way is unknown.
   */
  providerAt?(cwd: string): Promise<string | null | undefined>

  /**
   * How the agent is set up for a session working in `cwd`, as far as it says where its models come from: its command,
   * its provider and its service address. The desk only compares it with an earlier reading, to know whether what a
   * person said of this agent was about the one there is now, so it holds nothing secret, and no model. Absent or
   * empty: nothing to read.
   */
  setupAt?(cwd: string): Promise<string>

  /** Whether the runtime will start the desk's tool server for a session in this folder. */
  pluginToolsAvailableAt?(cwd: string): Promise<boolean>
  /** A folder-specific explanation when desk tools are withheld, when the runtime can distinguish causes. */
  pluginToolsProblemAt?(cwd: string): Promise<string | null>

  /**
   * A conversation's options, read while no handle of it is open, with the risk of a permission choice marked where the
   * agent left it out and the adapter knows it: what `AgentSession.markedOptions` says of an open one. For the desk's own
   * decisions about a conversation it only read. Absent: the options say it all.
   */
  markOptions?(options: readonly ConfigOption[]): readonly ConfigOption[]

  /** Bring the runtime up. Safe to call more than once. */
  start(): Promise<void>
  /** Stop an idle helper process while preserving the runtime's learned state. */
  stopForIdle?(): Promise<boolean>
  /** Passive adapter guard for held terminals, watches or startup. */
  canStopForIdle?(): boolean
  /** Live owned process roots, for passive host resource observations. */
  resourceProcessIds?(): readonly number[]
  /**
   * Whether a cached read has an observed answer while idle. False asks the
   * host to restart through its existing start barrier before making the read.
   * Absent: the runtime's ordinary read handles its idle state itself.
   */
  canReadWhileIdle?(read: IdleRuntimeRead): boolean
  dispose(): Promise<void>
  /**
   * Re-asks the agent what it offers — models, modes, reasoning levels —
   * without a restart, and re-declares options for the draft and every live
   * session, ending with a `catalog/changed` event. The list a picker shows
   * is only ever the agent's last answer; this is how that answer stays
   * current while the app is open, for a vendor that adds models server-side
   * between one start and the next. Optional: a runtime that can only
   * declare once per process restarts itself here when idle, or leaves the
   * method out.
   *
   * **Answering is not doing.** A runtime that refreshes by restarting can
   * only do it when nothing is in flight, and one whose process is not up
   * cannot do it at all — so this returns what actually happened rather than
   * resolving either way. It used to resolve `void`, every caller read that
   * as success, and the library's "have it look again" button reported a
   * re-read that never occurred: the same cached list came back, the skill
   * stayed unread, and nothing on screen said why.
   */
  refreshCatalog?(request?: {
    /** Nobody asked for this one: what is still good may be kept rather than asked for anew. */
    readonly background?: boolean
    /** The person was told what still runs in the background and has it done all the same. Never a turn, never without that answer. */
    readonly anyway?: boolean
  }): Promise<CatalogRefresh>
  /** A person asked again what is on offer: what was kept about new conversations is not used at the next start. */
  forgetNewSessionDefaults?(): void
  /**
   * The agent's last answer was that it needs a sign-in. Until the person signs in, asks again or sends it something,
   * the host neither starts it nor asks it anything: some agents open their sign-in page each time.
   */
  awaitsSignIn?(): boolean
  /**
   * Definitions this agent read and refused, with its reason for each.
   *
   * Optional, and separate from `listSkills` because these have no skill to
   * attach to — the whole point is that the agent produced no entry. A
   * runtime that does not report rejections leaves the method out, and a
   * caller then knows only that the agent did not name the skill, which is
   * where the library was before this existed.
   */
  listSkillProblems?(cwd?: string): Promise<readonly SkillProblem[]>
  /**
   * Looks for a different build of the agent than the one running — the
   * user upgraded it while HarnessDesk was open — and, when no turn is in
   * flight and nothing outlasts one, restarts onto it. Optional. The host calls it on the same
   * schedule as `refreshCatalog`, before it.
   */
  checkInstallation?(): Promise<InstallationCheck>
  /**
   * Discover whether the program can run without starting an agent session
   * or persistent process. A failure is reported through health/onHealthChange
   * like a failed start; success leaves an idle runtime idle. The host asks
   * unused runtimes in the background at startup. A result overtaken by a
   * start or disposal must not replace newer health. An implementation must
   * settle within its own probe timeout (the native adapter's probes use 10 s).
   */
  discoverProgram?(): Promise<void>
  /**
   * Whether the program could be run now, for a runtime that has already said
   * it could not. A look and nothing more: it starts nothing, and `health()`
   * and its listeners do not hear of it. The host asks each time the person
   * comes back to the window, so what changes nothing must also show nothing.
   * It settles within the same bound as `discoverProgram`.
   */
  canRunProgram?(): Promise<boolean>
  /**
   * A secret this runtime declared was stored, replaced, or removed.
   *
   * An agent reads its environment when it starts, so the new value reaches
   * the *next* process and never the running one — which is why storing a key
   * and then sending a turn used to fail with the agent still saying it has
   * none. Implement this to get the value in: restart, and say what happened.
   *
   * `busy` when a turn is in flight, or something outlasts one — work is never
   * killed for this; the host tells the user when the key applies, and the
   * runtime takes it up by itself once nothing is at work.
   */
  reloadSecrets?(): Promise<SecretReload>
  /** After `busy`: what the changed secret waits for, and that `then` happens after it, as one sentence. Null when nothing does. */
  secretWaitsFor?(then: string): string | null
  health(): RuntimeHealth
  /** Fires whenever `health()` would return something new. */
  onHealthChange(listener: (health: RuntimeHealth) => void): Unsubscribe

  /**
   * Fires when `info` would describe the runtime differently — a capability
   * learned rather than declared.
   *
   * Optional, because most of `info` is fixed the moment a runtime is
   * constructed. What is not fixed is anything the *agent* gets a say in: an
   * ACP agent only reveals whether it will take our tool server by refusing
   * it, and it refuses on the first session, long after the window has drawn
   * a badge saying the tools reach it. A runtime that can learn something
   * about itself implements this; the host re-broadcasts `info` when it does.
   */
  onInfoChange?(listener: () => void): Unsubscribe

  /**
   * Every event from every session this runtime owns. The host demultiplexes by
   * session id; adapters do not need to track subscribers.
   */
  subscribe(listener: (event: AgentEvent) => void): Unsubscribe

  /** The runtime's own filesystem view, when it has one. See `RuntimeFiles`. */
  readonly files?: RuntimeFiles
  /** Sandboxed processes for the person, when the runtime offers them. See `RuntimeProcesses`. */
  readonly processes?: RuntimeProcesses
  /** The agent's own long-running work, when the runtime keeps a registry. See `RuntimeTasks`. */
  readonly tasks?: RuntimeTasks
  /** The backend's own plugin catalogue and MCP servers. See `RuntimeExtensions`. */
  readonly extensions?: RuntimeExtensions

  listModels(): Promise<readonly ModelInfo[]>
  /**
   * The models, or **null when this runtime has never learned them** — for a
   * caller that must not take "could not say" for "offers none", as seating an
   * Agent must not: "does not offer" sends a person to change a spec that was
   * right.
   *
   * Only for a runtime whose `listModels` answers an unread catalogue as empty
   * rather than failing, because a picker would rather draw nothing than an
   * error — the ACP adapter's, whose agents declare models only when a
   * conversation opens. Empty here is an answer: the agent opened one and named
   * no model. A runtime without this has no such difference to hide, and its
   * `listModels` failing is its "could not say".
   */
  knownModels?(): Promise<readonly ModelInfo[] | null>
  /**
   * Runtime-wide controls — feature flags, anything that is not per
   * conversation. Optional: most runtimes have none, and saying so by not
   * implementing it beats an empty list that looks like a failed call.
   */
  listOptions?(): Promise<readonly ConfigOption[]>
  setOption?(id: string, value: OptionValue): Promise<void>
  /**
   * The options a session started in `cwd` would begin with — the same list
   * `AgentSession.options()` would declare, before any session exists. This is
   * what lets a composer show a model picker for the *next* conversation: the
   * choices come from here, the user's picks travel as `SessionOptions.options`
   * when the session is created. Optional; a runtime without it simply has no
   * pre-session controls.
   * `fresh` reads from new-session defaults without inheriting or changing a
   * retained composer draft. Stateful adapters use a separate silent probe;
   * stateless adapters already satisfy this and may ignore the request.
   * `starting` reads for a conversation somebody is starting now, so an agent
   * that waits for a sign-in is asked again (`awaitsSignIn`).
   */
  defaultSessionOptions?(
    cwd?: string,
    values?: Readonly<Record<string, OptionValue>>,
    request?: { readonly fresh?: boolean; readonly starting?: boolean },
  ): Promise<readonly ConfigOption[]>
  getAccount(): Promise<AccountStatus>
  /** A passive read may reuse a recent account observation when refreshing the live source is costly. */
  getAccountForPolling?(): Promise<AccountStatus>
  /** Internal, ephemeral account identity. Never starts an idle runtime. */
  accountIdentitySnapshot?(): Promise<{ readonly key: string; readonly generation: number } | null>
  /** Changes whenever an identity snapshot can no longer be trusted. */
  accountIdentityGeneration?(): number
  /**
   * Starts one of the methods `getAccount` declared. The outcome arrives as an
   * `account/loginCompleted` event, never as the return value: a browser flow
   * finishes in another application, and polling for it is what this avoids.
   *
   * `beforeStart` is given by a caller whose right to ask can end meanwhile. An
   * implementation calls it once, after everything it waits for and with nothing
   * between it and the sign-in reaching the agent; when it throws, nothing is
   * started and the error is the answer.
   */
  login?(method: string, beforeStart?: () => void): Promise<LoginStart>
  /** A method delivered to the running agent requires the host to wake it first. */
  loginRequiresStart?(method: string): boolean
  /** Abandons a sign-in in progress. Unknown ids are not an error. */
  cancelLogin?(loginId: string): Promise<void>
  /**
   * Hands a sign-in the code it asked to have pasted (`pasteCode` on its
   * start, or `account/loginAwaitsCode`). Resolves once the code is
   * delivered, not once it is accepted: that is the flow's
   * `account/loginCompleted`. The code is a secret — an implementation never
   * logs, keeps or repeats it, and no error it throws contains it.
   * `beforeSubmit` is `login`'s `beforeStart` for the code: called once, right
   * before the flow is given it, and when it throws the flow is not.
   */
  submitLoginCode?(loginId: string, code: string, beforeSubmit?: () => void): Promise<void>
  logout?(): Promise<void>
  /**
   * The account's quota windows. `refresh` is the desk asking for a current reading because the one it holds is out of
   * date: an agent that answers only from an open conversation may open its silent draft to answer (never a model
   * turn). Without it, a read uses only what is already open.
   */
  getRateLimits(options?: { readonly refresh?: boolean }): Promise<RateLimits | null>
  /** Account-wide usage across machines; unavailable runtimes omit this advisory source. */
  getAccountActivity?(): Promise<AccountActivity | null>

  listSessions(query?: ListSessionsQuery): Promise<Page<SessionSummary>>
  searchSessions(query: string): Promise<Page<SessionSummary>>
  /** For runtimes that reopen a conversation to read it, including history previews. */
  setReopenFolderResolver?(
    resolve: (id: SessionId) => SessionReopenFolder | undefined,
    /** A pre-binding conversation's checkout, from the Seat or the durable transcript. */
    recordedCwd?: (id: SessionId) => Promise<string | undefined>,
    /** The folder the desk has for a conversation of its own that has no binding. It goes before the one the agent lists. */
    deskCwd?: (id: SessionId) => string | undefined,
  ): void
  /**
   * Load a transcript without making the session live. Where the runtime loads the conversation to read it, and what it
   * loads holds only the folders it is told (`capabilities.workspaceRootsOnlyTold`), `options.workspaceRoots` is the
   * complete list that load carries: a load that names none leaves the agent with none, so a read that is then opened has
   * to be told them by the read itself. The host supplies it; a runtime that reads without loading ignores it.
   */
  readSession(id: SessionId, options?: Pick<SessionOptions, 'workspaceRoots'>): Promise<Session>
  /** Metadata only; null when no source can be named. Never reads the body. */
  sourceOf?(id: SessionId): Promise<SessionSource | null>
  /**
   * Move a conversation into or out of the runtime's own archive.
   *
   * Only called when `capabilities.archiveHistory` says there is one; a
   * runtime that declares none may throw, and the host keeps the mark
   * instead.
   */
  archiveSession(id: SessionId, archived: boolean): Promise<void>
  /**
   * Remove a stored conversation where the agent keeps it.
   *
   * Only called when `capabilities.deleteHistory` says it can be done. The
   * host clears what *it* holds about the session — its transcript, its
   * archive mark — whether or not the runtime had anything to remove.
   *
   * The declared disposition is known before invoking this method. A
   * runtime that moved files to the Trash should report `trash`; an erasing
   * runtime reports `removed`. The host's Delete everywhere verb admits only
   * a declared Trash operation and falls back to that declaration when this
   * method returns no receipt.
   */
  deleteSession(id: SessionId): Promise<SessionDeletion | void>

  /** A fresh observation for this live conversation; never a restored catalogue. */
  loadout?(session: SessionId, cwd: string): Promise<RuntimeLoadout>

  /** Reusable instruction bundles. Empty for runtimes without the concept. */
  listSkills?(cwd?: string): Promise<readonly SkillInfo[]>
  /** Turns a skill on or off, where the runtime lets a client. Identified by path, or name. */
  setSkillEnabled?(skill: { readonly path?: string | null; readonly name: string }, enabled: boolean): Promise<void>
  /** The runtime's configured hooks, with their trust state. Read-only. */
  listHooks?(cwd?: string): Promise<readonly HookInfo[]>

  /**
   * Open a conversation that can only talk and call the tools it is handed; see `ManagerSession`. Declared by
   * `info.manager`. It is never listed, stored or resumed: the desk keeps the conversation and opens a new session
   * when it needs one. Rejects with a `ManagerError`.
   */
  openManager?(options: ManagerSessionOptions): Promise<ManagerSession>
  /**
   * Whether what is said in a manager session goes out by the very account this open conversation uses. A manager
   * session runs on the agent's own sign-in and nothing else, while a conversation may be running on a key, a helper or
   * a token that takes its place. True only when nothing the person or the project configured could put the two on
   * different accounts; false whenever that is not certain. Absent: nobody can say.
   */
  managerSharesAccount?(conversation: { readonly id: SessionId; readonly cwd: string | null }): Promise<boolean>

  /** Identifies the new chat before its first session/started event, when the caller is tracking a first message. */
  createSession(options: SessionOptions, created?: (id: SessionId) => void): Promise<AgentSession>
  /** Bring an existing session back into memory so it can take turns again. */
  resumeSession(id: SessionId, options?: Partial<SessionOptions>): Promise<AgentSession>
  /**
   * What this conversation's agent was told to allow from then on has ended: the next open has to be a new session of
   * it, or be refused, and never one the agent still holds from before. An open that has to wait for that says so
   * (`endingEarlier` in the status). For an agent whose close does not end a session at once; one whose close does needs
   * none of this.
   */
  openAfresh?(id: SessionId): void
  /** Exact per-session owner generation for an attempt. Must not be reused after the owning generation dies. */
  resumeOwner?(id: SessionId): object
  /** Start an attempt under that same owner only after the host has installed its coordinator. */
  beginResumeAttempt?(id: SessionId, options: Partial<SessionOptions>, owner: object): RuntimeResumeAttempt
  /** Report confirmed owner death and, for a deliberate release, its exact initiating handle. */
  onResumeOwnerDied?(listener: (owner: object, release?: RuntimeResumeRelease) => void): Unsubscribe
  /**
   * A branch of a conversation. `options.workspaceRoots` is the complete list the branch is told. Where the source has to
   * be loaded to be branched, `source.workspaceRoots` is the complete list that load carries (`readSession`): the source
   * holds its own folders, which are not the branch's when the branch is made elsewhere.
   */
  forkSession(id: SessionId, options?: Partial<SessionOptions>, source?: Pick<SessionOptions, 'workspaceRoots'>): Promise<AgentSession>

  /**
   * What this session actually loaded, in answer to the `attachments` this
   * session (or its most recent recreate/resume/fork) was given — read back
   * from the runtime itself, never assumed from what was requested.
   *
   * Optional, and its absence is exactly what `info.attachments` being unset
   * already says: a runtime with no measured native contract implements
   * neither. Only ever called for a session that was actually opened with a
   * non-null `SessionOptions.attachments`; the host never asks a plain
   * conversation to account for attachments it was never given.
   */
  attachmentReceipt?(session: SessionId): Promise<SessionAttachmentReceipt>
}

export interface AgentSession {
  readonly id: SessionId
  readonly runtime: RuntimeId
  settings(): SessionSettings
  /**
   * True only when `caller` is what the process answering was itself handed, and its model has asked
   * for no tool since that program started, so nothing the model did can have run the caller's command.
   * A caller left from an earlier process is false, and so is an agent that cannot say.
   */
  beforeFirstTool?(caller: string): Promise<boolean>
  /** Reserve history identities retained by the host but possibly omitted by a replay. */
  reserveTurnIds?(ids: readonly TurnId[]): void
  /**
   * The plugin tools the desk has now that this conversation's agent was
   * never offered, by the names the agent would know them by.
   *
   * Only a runtime that fixes an agent's tool list when its conversation
   * opens implements this. One whose agent hears of a change mid-conversation
   * (MCP's `tools/list_changed`) leaves it out: nothing is missing there.
   * After a plugin change the host asks every open conversation, and puts a
   * note in each one that names a tool it has not been told about yet — the
   * new tools arrive in the next conversation, not this one. A tool taken
   * away is not missing: a call to it is answered with why it failed.
   */
  unofferedTools?(): readonly string[]

  /**
   * `options()` with the risk of a permission choice marked where the agent left it out and the adapter knows it, as
   * `defaultSessionOptions` marks it. For the desk's own decisions; the window goes on drawing `options()`. Absent:
   * `options()` says it all.
   */
  markedOptions?(): readonly ConfigOption[]

  /**
   * Start a turn. Resolves once the runtime has accepted the input.
   *
   * `recordAs: 'notice'` is for text no person typed — an Agent's standing
   * order, handed over once as the seat opens (`agentOrder`). The runtime
   * still runs it as a real turn and the model still reads every word; only
   * how *this* session remembers its own opening line changes, from a
   * person's words to the runtime's own housekeeping. That is the same
   * distinction `NoticeItem` already draws for a `/model` echo replayed off
   * disk — "reaches the transcript because the agent records it as one", not
   * because anyone said it — so a fresh seat's title and transcript are not
   * drawn from a brief nobody typed. `noticeKind: 'agentBrief'` marks that
   * standing order for a folded Markdown disclosure in the transcript.
   * Omitted, or `'user'`, is the default and changes nothing.
   *
   * `signal` withdraws the send: an adapter looks at it after every wait of
   * its own, last thing before the turn is written to the agent, and sends
   * nothing once it is aborted — rejecting with its reason. A turn the agent
   * already accepted when it aborts is interrupted.
   */
  send(input: readonly UserContent[], opts?: { readonly recordAs?: 'user' | 'notice'; readonly noticeKind?: 'agentBrief'; readonly signal?: AbortSignal }): Promise<TurnId>
  /**
   * Add to the turn already in flight without interrupting it.
   *
   * `relayed: true` says no person typed these words into this conversation:
   * another agent's message, the Lead passing something on, or text the desk
   * wrote itself. A runtime whose agent tells the two apart (Claude Code
   * reads a mid-turn message as the person's own unless it is marked
   * synthetic) passes it on; one that cannot ignores it. Omitted is the
   * person's own text.
   *
   * `joinOnly: true` says these words may only join the turn in flight. If it
   * ended first, the call rejects once the turn is over and starts nothing:
   * the caller still holds the words, and a Stop pressed meanwhile holds them.
   */
  steer(input: readonly UserContent[], opts?: { readonly relayed?: boolean; readonly joinOnly?: boolean }): Promise<void>
  interrupt(): Promise<void>
  /**
   * What goes on in the agent for this conversation though none of its turns runs, each by the name a person knows it
   * by: background tasks and sub-agents. Empty, or left out, when nothing is known to.
   *
   * It runs in the agent's process and ends with it, so the host does not let this handle go while there is any, and
   * an adapter does not restart its agent of its own accord. It is that process's own word: once the process is gone,
   * so is all of this.
   */
  outlasting?(): readonly string[]

  /** `person`: the person answered it, and not the desk by itself for a rule or a limit. */
  respondToApproval(id: ApprovalId, decision: ApprovalDecision, by?: { readonly person?: boolean }): Promise<void>

  /** Sets or clears the session's standing objective. */
  setGoal?(objective: string | null): Promise<void>
  /**
   * Drops the last `turns` turns from the conversation. The backend's own
   * history changes; **files on disk do not** — undoing a turn that wrote a
   * file leaves the file. The caller is expected to say so.
   */
  rollback?(turns: number): Promise<void>
  /** Compacts the conversation now, rather than waiting for the backend to. */
  compact?(): Promise<void>
  /** Turns this conversation's memory on or off, where the backend has one. */
  setMemoryMode?(enabled: boolean): Promise<void>
  /**
   * Reviews a set of changes. `inline` runs it in this conversation; `detached`
   * in a new conversation set up like this one — its folder, model and
   * permissions — which this one never hears about. Resolves with that new
   * conversation, so the shell can open it, or with null when the review runs
   * here. What can be reviewed is the backend's to define; the shell passes a
   * target through unread.
   */
  review?(target: ReviewRequest): Promise<AgentSession | null>
  updateSettings(patch: Partial<SessionSettings>): Promise<void>
  /**
   * The runtime's controls for this session, as of now. Changes arrive as a
   * `session/options` event carrying the whole list, because one change can
   * alter what the others offer.
   */
  options(): readonly ConfigOption[]
  /** Rejects a value the option does not offer; the host checks first, this is the backstop. */
  setOption(id: string, value: OptionValue): Promise<void>
  /** The folders this conversation may change, as the runtime reports them now; absent when it reports none. */
  writeRoots?(): Promise<WriteRootsReadback>
  /**
   * Tells the handle whether the limits a person stored narrow this conversation now. `true`: from now on the adapter answers
   * nothing on its own, and what it was set to before is not what it stands on. `false`: the limits are gone, and it stands as a
   * conversation nothing limits, but is not turned back to what it was: whatever it was turned to when it was narrowed stays,
   * so that Allow is the person's to choose again and never comes back by itself. Said by the host whenever what it stores for
   * the conversation changes, never worked out by an adapter from what it was told before.
   */
  standNarrowed?(narrowed: boolean): void
  setTitle(title: string): Promise<void>

  /** Detach from the live session. The transcript stays on disk. */
  close(): Promise<void>
}

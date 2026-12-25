import type { ComputerCapability } from '@harnessdesk/protocol'
import type { IosCapability, IosInvocationAuthority } from '@harnessdesk/protocol'
import type { ForgeAssociatedPullRequest, ForgePush, ForgeCreate, ForgeUpdate, ForgeMerge, ForgeReview, ForgeComment, ForgeRecordQuery, ForgeAttribute, ForgeRequester, ForgeGitEntry, ForgeWriteResult, ForgeThreadsQuery, ForgeReviewThreads, ForgeThreadSettle, ForgeThreadSettled } from '@harnessdesk/protocol'
import type { ArtifactFacts, ArtifactKind, ArtifactRetention, PluginJob, PluginJobProgress, PluginJobStarter, PluginJobStatus } from '@harnessdesk/protocol'
import type { RunRecordQuery, RunRecordView } from '@harnessdesk/protocol'
import type {
  CapabilityContribution,
  ContributionId,
  ContextSuggestion,
  DecideFindingInput,
  PluginPermissions,
  EditorEdit,
  EditorEvent,
  EvidenceRecord,
  ExtensionEvent,
  FindingReadInput,
  FindingSeatRow,
  PersonNoticeInput,
  FindingView,
  HookInvocation,
  HookVerdict,
  PluginInstance,
  PluginSource,
  PluginIndexEntry,
  PluginUpdate,
  PluginUpdateReview,
  RaiseFindingInput,
  RepairFindingInput,
  ReviewCandidate,
  ReviewInput,
  ScopeQuery,
  ToolResult,
  UiDecoration,
  ForgeReference,
} from '@harnessdesk/protocol'

/**
 * The contract between HarnessDesk and its plugin host process.
 *
 * Third-party plugin code never runs in the process that holds the window,
 * the wire server, or a credential. It runs in a child process that speaks
 * exactly this protocol over NDJSON on stdio — one JSON object per line,
 * JSON-RPC shaped. This file is the whole surface: if a capability is not
 * expressible here, the plugin host does not have it.
 *
 * Versioned so a host and a child from different builds refuse each other
 * loudly at `host/hello` instead of misbehaving quietly later.
 *
 * Design notes, for review:
 * - The child pushes a full `snapshot` after every change instead of the
 *   parent querying, because `CapabilityRegistry.list()` is synchronous in
 *   the host: the parent answers from its cache, and a stale one-frame view
 *   of *contributions* is harmless where a blocking IPC read would not be.
 * - `tool/invoke` carries a deadline in the parent, not here: a child whose
 *   event loop is wedged cannot honour a timeout, so enforcement has to live
 *   on the healthy side of the boundary.
 * - There is deliberately no message for reading credentials, opening
 *   windows, or reaching the wire server. Absence is the security boundary.
 */

// 3 adds the editor plane's `editor/*` child requests. A new child against an
// old host would get "Unknown request" from calls it has every reason to
// expect to work, which is exactly the quiet misbehaviour this number exists
// to turn into a refusal at `host/hello`.
// 4 adds the team plane's `team/*` child requests — the shared board and
// inter-agent messages.
// 5 adds the forge plane's `forge/*` child requests — the calling
// conversation's seat, the desk's forge identity, and the record of a
// publication.
// 6 adds the team plane's two review requests — `team/reviewCandidates` and
// `team/recordReview` — the structured judgment a flow's evidence guard
// reads, never a message or a claim's own outcome.
// 7 adds the findings ledger's four requests — `team/raiseFinding`,
// `team/repairFinding`, `team/decideFinding` and `team/listFindings` — each
// `{ scope, input }`, the input refused whole by the host if it names a Seat,
// a revision or an authority.
// 8 adds `forge/publicationAllowed` — `{ scope }`, answered `{ ok: true }` or
// `{ ok: false, reason }` — the embargo every forge mutation asks before it
// writes, on the same trusted invocation as the other forge verbs.
// 9 adds `team/notify` — `{ scope, where, title, body?, task? }` — a message
// from the calling conversation's Agent to the person, delivered by the host
// to the inbox or that conversation's composer under the person's setting.
// 10 adds the host-executed forge write verbs and Git record reads.
// 12 adds the invocation-bound associated pull request read.
// 13 adds host-owned, invocation-bound simulator capability requests.
// 14 allows a non-secret per-owner refusal marker instead of an iOS bearer.
// 15 carries the injected request-clock scale used by deadline tests.
// 16 binds each plugin host process to exactly one installed plugin, runs
//    hooks one at a time so the parent can order them across processes, and
//    holds an install to the digest of the manifest the person was shown.
// 17 serves a plugin's `ctx.fs`, `ctx.http`, `ctx.shell` and `ctx.android`
//    from the parent, each call carrying the lease of the invocation it
//    belongs to: the plugin's own process is held to no disk, network or
//    program of its own. A confined process says so in `host/hello` and
//    asks the parent for every browser placement, and for `browser/handoff`.
// 18 adds `agents/ask` — `{ scope, agent, question, context }` — one
//    read-only question to another agent, answered once (`ctx.agents`).
// 19 adds `computer/call` — `{ invocation, call }` — and the parent-minted
//    `computerInvocations` an invocation carries, which name the calls a
//    plugin granted `computer` may make for that invocation only.
// 20 adds `browser/access` — `{ invocation, kind, url }`, where kind
//    `browser` is the whole browser — and `browser/takeover` —
//    `{ invocation, reason }`: the person's say over the site an agent's call
//    acts on, and the browser handed to the person. The parent answers both
//    for the conversation its own lease names, and holds an agent's
//    `browser/ensure`, `browser/send`, `browser/events`, `browser/close` and
//    `browser/handoff` to the same say itself, so any of them may wait on
//    the person.
// 21 adds a plugin's own screen: `app/call` — `{ call, method, params }`,
//    the page's call, answered by the bound plugin's `ctx.app` handler;
//    `app/cancel` — `{ call }`, which aborts that handler once the page has
//    stopped waiting — and, from the child, `app/post` — `{ name, data }`,
//    an event for the plugin's open pages, answered `{ delivered }`. They
//    carry JSON only and are refused to a process whose plugin was not
//    granted `app`.
// 22 adds plugin jobs and artifacts: the parent's `job/run` and `job/cancel`
//    (a job's code runs in its plugin's process, under a lease whose
//    deadline waits for the job, and stops on its signal), and the child's
//    `jobs/*` and `artifacts/*`, answered from the host's record for the
//    process's own plugin; a start or a put names its lease, and the parent
//    takes the conversation, the checkout and who started it from there.
// 23 adds `consent` to `tool/invoke` — the parent's decision on a step that
//    waits for a person, which the child's kernel needs before it runs the
//    tool — and `consent/request` — `{ lease, action, details?, deadline? }` —
//    and `consent/use` — `{ lease, token, action, details? }`, which spends
//    a token only on the action and details it was asked about — for
//    `ctx.consent`. The parent decides and keeps the tokens; the child only
//    carries them. Both are refused for a plugin whose manifest does not name
//    the `consent` proposal.
// 24 adds the `secrets` capability call — `{ method: 'describe' | 'read',
//    name }` — and `auth: { secret, scopes? }` on an
//    `http` call's init: the parent signs that request with the plugin's
//    declared secret, and the child never holds the value. Both belong to
//    the `secrets` proposed API, and the parent serves them only to a
//    process whose plugin it gave that proposal.
// 25 lets an agent's job tools wait and keep their place: `jobs/start` takes
//    `waitMs`, and `jobs/status` takes `lease`, `agent`, `waitMs` and
//    `wholeLog` and may answer `logSinceLastRead`; `jobs/stop` takes `lease`
//    and `agent`. `agent` says the call is an agent's tool; the parent believes
//    it only for a lease an agent's call holds, and takes the reading
//    conversation from that lease, never from the child.
// 27 adds, from the child, `notify/send` — `{ title, card? }`, a note for the
//    person's phone under the plugin's name, answered `{ status }`: `sent`,
//    or `folded` into the hour's summary. The parent sends it for the
//    process's own plugin only, and refuses it to a plugin whose manifest
//    does not name the `notify` proposal or that was not granted `ui.phone`.
// 29 adds `config/get` — `{ lease? }` — a plugin's settings for the project
//    its call runs in (`ctx.config`), answered by the parent from the
//    project's `.harnessdesk/plugins.json`: the parent knows the installed
//    copy and the call's checkout, and the child is told neither. Refused for
//    a plugin whose manifest does not name the `config` proposal.
//    `InspectedPlugin` carries the manifest's `requires`.
// 30 lets a hook reply carry `failure`, and an unanswered `preToolUse` hook denies.
// 31 adds `runRecord/read` — `{ lease?, query? }` — for `ctx.runRecord`: one
//    page of the project's run record. The parent refuses it for a plugin
//    whose manifest does not name the `runRecord` proposal or that was not
//    granted `workspace.read`, and reads the project the lease's call runs
//    in, or the open one, never a folder the child names.
// 32 adds install and update to the installer: `plugin/inspect` takes
//    `packageDigest` and `gitCommit` and answers the package's own digest, the proposed APIs
//    and secrets it names and, for a plugin already installed, what it
//    changes; `plugin/install` takes `packageDigest`, `gitCommit` and `index`; and
//    `plugin/rollback` — `{ pluginId, expect }`, the kept copy's agreed
//    manifest digest —, `plugin/updates` — `{ plugins, index }` — and
//    `plugin/index/fetch` — `{ url }` — are new. A git source is fetched
//    there, as npm is.
// 33 adds Flow contributions to snapshots and contribution events. The parent
//    checks the flows proposal, ownership, ids and source bounds on receipt.
// 34 carries each job kind's flowAction. A peer that drops it would turn a
//    guarded Flow job into a job that runs without a decision.
// 35 binds job/run to the specific registration admitted by the parent.
// 36 carries the admitted contribution registration in command/run.
// 37 adds the `store` capability call — `{ method: 'get' | 'set' | 'delete' |
//    'keys', key?, json?, prefix? }` — for `ctx.store`, and on `fs`:
//    `encoding` and `folders` on a write, `readBytes` and `mkdir`. The parent
//    serves them only to a process whose plugin it gave the `store` or the
//    `files` proposal, takes the plugin from the pipe and the project and the
//    job's own folder from the lease, and is told none of them by the child.
// 38 adds the `binary` capability call: an http call whose body may be base64
//    (`encoding`), with `maxBytes` for the answer, whose bytes come back as
//    base64. Served only to a process whose plugin has the `binary` proposal.
// 39 adds the `programs` capability call — a shell call with `env`, and with
//    `output` when the plugin wants what the program writes as it comes — and
//    `program/output`, which carries it: one piece at a time, each answered
//    before the next, all of them before the call's own answer. Served only to
//    a process whose plugin has the `programs` proposal.
// 40 adds, from the child, `plugins/call` — `{ lease?, plugin, tool, args }`, a
//    tool of another plugin, answered with that tool's result — and
//    `plugins/status` — `{ plugin }`, answered `{ installed, on }`. The parent
//    takes the caller from the pipe and the conversation from the lease, and
//    checks both manifests, the source agreed to and the gate itself. From the
//    parent, `tool/invoke` names the plugin a call is made for, `calledBy`;
//    `InspectedPlugin` carries the manifest's `calls` and `offers`. Also from
//    the parent, `command/run` names the folder the command keeps, `folder`.
export const EXTENSION_PROTOCOL_VERSION = 40

const MAX_HOOK_FAILURE_LENGTH = 2_000

/** Hook exception details are diagnostics carried on a hook reply. */
export const boundHookFailure = (detail: string): string =>
  detail.length > MAX_HOOK_FAILURE_LENGTH ? `${detail.slice(0, MAX_HOOK_FAILURE_LENGTH - 1)}…` : detail

/** What `plugin/inspect` reports, for the consent dialog; nothing is imported. */
export interface InspectedPlugin {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly version?: string
  readonly source: PluginSource
  readonly permissions: readonly string[]
  readonly alreadyInstalled: boolean
  /** The sha256 of the manifest bytes shown; `plugin/install` is held to it. */
  readonly manifestDigest: string
  /** What it needs of the computer, as its manifest says; the parent checks it. */
  readonly requires?: import('@harnessdesk/protocol').PluginRequirements
  /** The digest of the whole package read. */
  readonly packageDigest?: string
  /** For a plugin already installed: only what this package changes in its grants. */
  readonly update?: PluginUpdateReview
  /**
   * The sha256 of the installed manifest `update` compares with. The parent
   * keeps `update` only while that is the manifest agreed to, and never
   * passes this on.
   */
  readonly baselineDigest?: string
  /** The proposed APIs its manifest names. */
  readonly proposedApi?: readonly string[]
  /** The steps its manifest declares, as the host reads them; or that it declares some in a list the host cannot read. */
  readonly actions?: readonly import('@harnessdesk/protocol').PluginAction[]
  readonly stepsUnread?: true
  /** The secrets its manifest declares: name, label and kind, never a value. */
  readonly secrets?: readonly { readonly name: string; readonly label: string; readonly kind: string }[]
  /** Tools of other plugins its manifest asks to use, and its own that others may use. For the parent, never passed on. */
  readonly calls?: readonly string[]
  readonly offers?: readonly string[]
}

/** Resource accounting the child reports about itself. */
export interface PluginHostStats {
  readonly pid: number
  readonly rssBytes: number
  readonly activeHandles: number
  /** Tool invocations served per plugin instance since the child started. */
  readonly invocations: Readonly<Record<string, number>>
  /**
   * Each installed plugin's own process, when the figures above are a sum
   * across them. A process answering for itself leaves this out.
   */
  readonly processes?: readonly {
    readonly plugin: string
    readonly pid: number
    readonly rssBytes: number
    readonly activeHandles: number
    /**
     * Whether the process runs under the Node permission model, and on which
     * runtime; or why it does not (no runtime refused what the probe tried).
     * A confined one says whether it also runs inside the operating system's
     * sandbox, or why not.
     */
    readonly confinement?:
      | { readonly confined: true; readonly runtime: string; readonly sandbox?: { readonly applied: true } | { readonly applied: false; readonly reason: string } }
      | { readonly confined: false; readonly reason: string }
  }[]
}

/**
 * Requests the parent may send. Adding a method means adding one entry here;
 * both ends are generic over this map, so drift is a compile error.
 */
/**
 * The browser settings, as they cross the process boundary. Kept structural
 * rather than imported from `cordis-host` so the protocol package stays a
 * description of the wire and depends on nothing.
 */
export interface BrowserSettingsWire {
  readonly placement: 'pane' | 'window' | 'system'
  readonly binary?: string | undefined
  readonly keepProfile?: boolean
  /** Where a kept profile lives — inside the host's state directory. */
  readonly profileDir?: string | undefined
}

/**
 * The parent's decision on one call to a tool that waits for a person, as it
 * crosses to the child: structurally `UpstreamConsent` in `cordis-host`.
 */
export interface ConsentWire {
  readonly answer: 'yes' | 'observe'
  readonly mode: import('@harnessdesk/protocol').ConsentMode
  readonly action: string | null
  readonly sentence: string
  readonly details: readonly import('@harnessdesk/protocol').ConsentDetail[]
}

export interface PluginHostMethods {
  /** First message, both directions. A version mismatch is a refusal, not a warning. */
  'host/hello': {
    params: {
      readonly protocolVersion: number
      readonly requestTimeoutScale?: number
      /**
       * True when the parent has a browser page of its own to drive — the
       * desktop shell's pane. The child's `ctx.browser` then forwards to it
       * through `ChildToHostRequest`s instead of starting Chrome.
       */
      readonly inlineBrowser?: boolean
      /**
       * True when this process runs under the Node permission model and so
       * cannot start Chrome or hand a URL to the OS: every placement is then
       * served by the parent, and a hand-off to the default browser is asked
       * for with `browser/handoff`. Implies `inlineBrowser`.
       */
      readonly confined?: boolean
      /** Where pages open, as the user has set it. See `browser/settings`. */
      readonly browser?: BrowserSettingsWire
      /**
       * The one installed plugin this process runs. Absent only for the
       * installer process, which inspects, installs and removes packages and
       * never imports plugin code. A process is bound once, by its parent; the
       * plugin never names itself. `permissions` are the ones the host holds
       * the plugin to; the process applies them rather than re-reading the
       * manifest, which may have changed since the host checked it.
       */
      readonly plugin?: {
        readonly id: string
        readonly directory: string
        readonly permissions?: PluginPermissions
        /**
         * True when the host lets the plugin use the proposed APIs its
         * manifest names. Absent, the process refuses a plugin that names any.
         */
        readonly proposedApi?: boolean
      }
    }
    result: { readonly protocolVersion: number; readonly pid: number }
  }
  /**
   * The user changed where pages should open. Sent on every change, and
   * again with `host/hello` after a restart — a fresh child that had not
   * been told would quietly open pages somewhere the user did not choose.
   */
  'browser/settings': { params: { readonly settings: BrowserSettingsWire }; result: null }
  /**
   * Loads the plugin this process was bound to in `host/hello` with its saved
   * config, if any. A failure is the answer, so the parent can say why the
   * plugin is not running.
   */
  'plugins/loadInstalled': { params: { readonly config?: Readonly<Record<string, unknown>> }; result: null }
  /** `packageDigest`: the package must have this digest, or nothing is shown (an install from the index). */
  'plugin/inspect': { params: { readonly specifier: string; readonly packageDigest?: string; readonly gitCommit?: string }; result: InspectedPlugin }
  /**
   * `packageDigest` holds the copy to that digest; `index` is the address of
   * the index it came from, recorded so its update check reads that index.
   * The copy it replaces is kept for `plugin/rollback`.
   */
  'plugin/install': {
    params: { readonly specifier: string; readonly manifestDigest: string; readonly packageDigest?: string; readonly gitCommit?: string; readonly index?: string; readonly source?: PluginSource }
    result: { readonly id: string }
  }
  /** Swaps the installed copy and the one its last update replaced; answers the manifest digest of the copy now installed. */
  'plugin/rollback': { params: { readonly pluginId: string; readonly expect: string }; result: { readonly manifestDigest: string } }
  /** Asks each plugin's source for something newer; `index` is the index's entries, when one is set. */
  'plugin/updates': {
    params: { readonly plugins: readonly string[]; readonly index: readonly PluginIndexEntry[] | null }
    result: readonly PluginUpdate[]
  }
  /** Reads a plugin index from its address. */
  'plugin/index/fetch': { params: { readonly url: string }; result: { readonly entries: readonly PluginIndexEntry[] } }
  'plugin/uninstall': { params: { readonly pluginId: string }; result: null }
  'plugin/setEnabled': {
    params: { readonly pluginId: string; readonly enabled: boolean }
    result: null
  }
  'plugin/reconfigure': {
    params: { readonly pluginId: string; readonly config: Readonly<Record<string, unknown>> }
    result: null
  }
  'command/run': {
    params: { readonly computerInvocations?: Readonly<Record<string,string>>; readonly iosInvocations?: Readonly<Record<string, IosInvocationAuthority>>; readonly capabilityLease?: string; readonly name: string; readonly argument: string; readonly registrationId: ContributionId; readonly scope: ScopeQuery; /** The folder the command runs in for as long as it runs, by its real path; null when none is open. */ readonly folder: string | null; readonly browser?: { readonly invocation: string; readonly profile: string } }
    result: { readonly handled: boolean }
  }
  'tool/invoke': {
    params: {
      readonly computerInvocations?: Readonly<Record<string,string>>; readonly iosInvocations?: Readonly<Record<string, IosInvocationAuthority>>
      readonly capabilityLease?: string
      readonly id: string
      readonly args: unknown
      readonly scope: ScopeQuery
      readonly browser?: { readonly invocation: string; readonly profile: string }
      /** The parent's yes or dry run for a tool that waits for a person. Absent, such a tool is refused. */
      readonly consent?: ConsentWire
      /** The id of the plugin this call is made for, when another plugin made it. */
      readonly calledBy?: string
    }
    result: ToolResult
  }
  'hooks/run': { params: { readonly computerInvocations?: Readonly<Record<string,string>>; readonly iosInvocations?: Readonly<Record<string, IosInvocationAuthority>>; readonly capabilityLease?: string; readonly invocation: HookInvocation }; result: HookVerdict }
  /**
   * One hook, by its id in this process. The parent orders every installed
   * plugin's hooks by priority and asks each process for one verdict at a
   * time, so the first `deny` or `ask` decides across plugins as it does
   * within one.
   */
  'hooks/runOne': { params: { readonly computerInvocations?: Readonly<Record<string,string>>; readonly iosInvocations?: Readonly<Record<string, IosInvocationAuthority>>; readonly capabilityLease?: string; readonly id: string; readonly invocation: HookInvocation }; result: HookVerdict & { readonly failure?: string } }
  'context/resolve': {
    params: { readonly computerInvocations?: Readonly<Record<string,string>>; readonly iosInvocations?: Readonly<Record<string, IosInvocationAuthority>>; readonly capabilityLease?: string; readonly query: ScopeQuery; readonly browser?: { readonly invocation: string; readonly profile: string } }
    result: readonly { readonly label: string; readonly text: string }[]
  }
  /** One provider, because the user attached its chip. */
  'context/resolveOne': {
    params: { readonly computerInvocations?: Readonly<Record<string,string>>; readonly iosInvocations?: Readonly<Record<string, IosInvocationAuthority>>; readonly capabilityLease?: string; readonly id: string; readonly ref?: string; readonly scope: ScopeQuery; readonly browser?: { readonly invocation: string; readonly profile: string } }
    result: { readonly label: string; readonly text: string } | null
  }
  'context/suggest': {
    params: { readonly computerInvocations?: Readonly<Record<string, string>>; readonly iosInvocations?: Readonly<Record<string, IosInvocationAuthority>>; readonly capabilityLease?: string; readonly forgeLease?: string; readonly id: string; readonly query: string; readonly scope: ScopeQuery; readonly browser?: { readonly invocation: string; readonly profile: string } }
    result: readonly ContextSuggestion[] | null
  }
  /**
   * A call from the plugin's own page, answered by its `ctx.app` handler
   * (`cordis-host/app.ts`). `call` is the host's name for it, so `app/cancel`
   * can abort the handler once the page has stopped waiting.
   */
  'app/call': { params: { readonly capabilityLease?: string; readonly call?: string; readonly method: string; readonly params: unknown }; result: unknown }
  /** Aborts an `app/call`'s handler, by the host's name for it; the process runs on. */
  'app/cancel': { params: { readonly call: string }; result: null }
  /** What a program started by a `programs` call wrote, while it runs. `output` is the name the call gave. */
  'program/output': { params: { readonly output: string; readonly stream: 'stdout' | 'stderr'; readonly text: string }; result: null }
  'workspace/set': {
    /** `real`: the open folder's real path. `admitted`: its checkouts as real paths. Both as in the kernel's `WorkspaceState`. */
    params: { readonly root: string | null; readonly branch: string | null; readonly real?: string; readonly admitted?: readonly string[] }
    result: null
  }
  /**
   * What workspace roots the plugin registered resolved to, by contribution
   * id, as the parent resolved them when it first saw each. A confined
   * process cannot resolve a path it has no grant for, so it keeps the
   * spelling it was given until it is told.
   */
  'scopes/resolved': {
    params: { readonly roots: Readonly<Record<string, { readonly from: string; readonly to: string }>> }
    result: null
  }
  'host/stats': { params: Record<string, never>; result: PluginHostStats }
  /**
   * Runs a job of a kind this process's plugin defined, for a job the host
   * started. Answered when the job's code returns, however long that is.
   */
  'job/run': {
    params: {
      readonly capabilityLease?: string
      readonly kind: string
      readonly registrationId: ContributionId
      readonly jobId: string
      readonly input: unknown
      readonly scope: ScopeQuery
      readonly workDir: string
      readonly startedBy: PluginJobStarter
    }
    result: { readonly value?: unknown }
  }
  /** Aborts a running job's signal. A job this process is not running is ignored. */
  'job/cancel': { params: { readonly jobId: string }; result: null }
}

export type PluginHostMethodName = keyof PluginHostMethods

/**
 * Notifications the child pushes. `snapshot` is the complete truth about
 * plugins and contributions and replaces the previous one wholesale.
 */
export type PluginHostNotification =
  | {
      readonly kind: 'snapshot'
      readonly plugins: readonly PluginInstance[]
      readonly contributions: readonly CapabilityContribution[]
    }
  | { readonly kind: 'event'; readonly event: ExtensionEvent }

// -------------------------------------------------------------------- wire

export interface HostToChildRequest {
  readonly id: number
  readonly method: PluginHostMethodName
  readonly params: unknown
}

/** One DevTools event, carried whole so the child derives its own views. */
export interface CdpEventWire {
  readonly method: string
  readonly params: Record<string, unknown>
}

/**
 * What the child may ask the parent for: the parent's browser page, when it
 * has one, spoken to in DevTools Protocol — so a browser tool running in the
 * isolated host drives the pane in the window rather than a Chrome of its own.
 *
 * `browser/events` is a **pull**, and deliberately so. CDP pushes console and
 * network events, and the obvious design is a reverse notification lane. That
 * would mean a second direction on the wire, a buffer at each end, and a
 * child that pays for events no plugin ever reads. Draining on demand keeps
 * one direction and one buffer, and a turn that never asks costs nothing.
 */
export type ComputerCall = { [M in keyof ComputerCapability]: { readonly method: M; readonly args: Parameters<ComputerCapability[M]> } }[keyof ComputerCapability]
export type IosCall = { [M in keyof IosCapability]: { readonly method: M; readonly args: Parameters<IosCapability[M]> } }[keyof IosCapability]
/**
 * A plugin's own reach — files, the network, programs, Android devices — as
 * the parent serves it. The child forwards each call with the lease of the
 * invocation it runs in; the parent checks the call against the grants the
 * person agreed to and runs it in that invocation's checkout. A lease the
 * parent did not mint, or one whose invocation has ended, is background
 * work, served in the open workspace as background work always was.
 */
export type CapabilityCall =
  | { readonly kind: 'fs'; readonly method: 'read' | 'list' | 'exists'; readonly path?: string }
  /** `encoding` is there for bytes, sent as base64; `folders` makes the missing ones above the file. Both, with the next two, are the `files` proposal's. */
  | { readonly kind: 'fs'; readonly method: 'write'; readonly path: string; readonly content: string; readonly encoding?: 'base64'; readonly folders?: boolean }
  | { readonly kind: 'fs'; readonly method: 'readBytes'; readonly path: string; readonly range?: { readonly offset?: number; readonly length?: number } }
  | { readonly kind: 'fs'; readonly method: 'mkdir'; readonly path: string }
  | { readonly kind: 'http'; readonly url: string; readonly init?: CapabilityHttpInit }
  /** `ctx.binary.fetch`: `encoding` says the body is bytes, as base64; the answer's `bytes` always are. */
  | { readonly kind: 'binary'; readonly url: string; readonly init?: CapabilityHttpInit & { readonly encoding?: 'base64'; readonly maxBytes?: number } }
  | { readonly kind: 'shell'; readonly command: string; readonly args?: readonly string[]; readonly options?: { readonly cwd?: string; readonly timeoutMs?: number } }
  /** `ctx.programs`: `output` is this process's own name for the call, sent back with each `program/output`. */
  | { readonly kind: 'programs'; readonly command: string; readonly args?: readonly string[]; readonly options?: { readonly cwd?: string; readonly timeoutMs?: number; readonly env?: Readonly<Record<string, string>> }; readonly output?: string }
  | { readonly kind: 'android'; readonly method: string; readonly args: readonly unknown[] }
  /** `ctx.secrets`: whether a declared secret is set, or (with the raw-read grant) its value. */
  | { readonly kind: 'secrets'; readonly method: 'describe' | 'read'; readonly name: string }
  /** `ctx.store`: one key of the plugin's own store, in the project of the lease's checkout. `json` is the value's text. */
  | { readonly kind: 'store'; readonly method: 'get' | 'delete'; readonly key: string }
  | { readonly kind: 'store'; readonly method: 'set'; readonly key: string; readonly json: string }
  | { readonly kind: 'store'; readonly method: 'keys'; readonly prefix?: string }

export interface CapabilityHttpInit {
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
  readonly timeoutMs?: number
  /** Sign with a declared secret; the parent builds the header and makes the request. */
  readonly auth?: { readonly secret: string; readonly scopes?: readonly string[] }
}

/** An artifact put over the pipe: bytes travel as base64. */
export interface ArtifactPutWire {
  readonly name: string
  readonly path?: string
  readonly bytes?: string
  readonly kind?: ArtifactKind
  readonly mimeType?: string
  readonly build?: string
  readonly retention?: ArtifactRetention
  readonly job?: string
}

export interface ChildToHostMethods {
  'capability/call': { params: { readonly lease?: string; readonly call: CapabilityCall }; result: unknown }
  /**
   * Plugin jobs and artifacts, for this process's own plugin. A start and a
   * put name the lease of the call they belong to, if any: the parent takes
   * the conversation, the checkout and the starter from it.
   */
  'jobs/start': { params: { readonly lease?: string; readonly kind: string; readonly input?: unknown; readonly waitMs?: number }; result: PluginJob }
  /**
   * `agent` marks an agent's read, made by its `job_status`: the parent reads
   * the log from that conversation's place in it, the conversation being the
   * one the lease's call came from.
   */
  'jobs/status': {
    params: { readonly lease?: string; readonly jobId: string; readonly agent?: boolean; readonly waitMs?: number; readonly wholeLog?: boolean }
    result: PluginJobStatus & { readonly logSinceLastRead?: boolean }
  }
  'jobs/list': { params: Record<string, never>; result: readonly PluginJob[] }
  'jobs/stop': { params: { readonly lease?: string; readonly jobId: string; readonly agent?: boolean }; result: boolean }
  'jobs/progress': { params: { readonly jobId: string; readonly progress: PluginJobProgress }; result: null }
  'jobs/log': { params: { readonly jobId: string; readonly line: string }; result: null }
  'artifacts/put': { params: { readonly lease?: string; readonly spec: ArtifactPutWire }; result: ArtifactFacts }
  'artifacts/list': { params: { readonly kind?: ArtifactKind; readonly job?: string }; result: readonly ArtifactFacts[] }
  /** Base64 of the bytes asked for. */
  'artifacts/open': { params: { readonly reference: string; readonly offset?: number; readonly length?: number }; result: string }
  'computer/call': { params: { readonly invocation: string; readonly call: ComputerCall }; result: unknown }
  'ios/call': { params: { readonly invocation: string; readonly call: IosCall }; result: unknown }
  'browser/ensure': { params: { readonly invocation: string }; result: null }
  'browser/send': {
    params: {
      readonly invocation: string
      readonly method: string
      readonly params?: Record<string, unknown>
    }
    result: unknown
  }
  /** Everything the page has said since the last drain; the reading empties it. */
  'browser/events': { params: { readonly invocation: string }; result: readonly CdpEventWire[] }
  'browser/close': { params: { readonly invocation: string }; result: null }
  /** A confined process's `browser_open` under the `system` placement: a web address only. */
  'browser/handoff': { params: { readonly invocation: string; readonly url: string }; result: null }
  /** A confined process's saved PDF (base64): the parent writes it, in a folder that lives as long as the process. */
  'browser/savePdf': { params: { readonly invocation: string; readonly data: string; readonly name: string }; result: string }
  /** A confined process's upload: the files among these the parent finds no file at. */
  'browser/missing': { params: { readonly invocation: string; readonly paths: readonly string[] }; result: readonly string[] }
  /**
   * Before an agent's call acts on a site: the parent asks the person, for
   * the conversation its own lease names, and answers null or refuses. A
   * download is not among the kinds: the parent asks when one starts.
   */
  'browser/access': {
    params: {
      readonly invocation: string
      readonly kind: 'site' | 'upload' | 'devtools' | 'browser'
      readonly url: string
      /** For `browser`: the protocol method the call sends, named on the person's card. */
      readonly method?: string
    }
    result: null
  }
  /** The browser handed to the person until they return it: what the agent is told, or a refusal. */
  'browser/takeover': { params: { readonly invocation: string; readonly reason: string }; result: string }

  /**
   * The editor plane — the same four shapes as the browser above, for the
   * same reason: the thing being driven is in another process.
   *
   * The asymmetry worth knowing is that these do not reach a window. The
   * host owns the plane and pushes it to whatever windows exist, so `open`
   * on a headless host is not an error and not a no-op: it records a
   * document that a window opening later will render. A plugin therefore
   * never has to ask whether anybody is looking, which is the question it
   * has no way to answer.
   *
   * `pluginId` rides on `open` and `decorate` so the interface can attribute
   * a mark to whoever made it. The child fills it in from the calling
   * plugin's own context — it is not a plugin's to choose.
   */
  'editor/open': { params: { readonly path: string; readonly pluginId: string }; result: null }
  /** Writes. Refused unless the plugin also holds `workspace.write`. */
  'editor/applyEdits': {
    params: { readonly path: string; readonly edits: readonly EditorEdit[]; readonly pluginId: string }
    result: { readonly hash: string }
  }
  'editor/decorate': {
    params: {
      readonly path: string
      readonly decorations: readonly UiDecoration[]
      readonly pluginId: string
    }
    result: null
  }
  'editor/close': { params: { readonly path: string }; result: null }
  /** An event for the plugin's open pages; `delivered` is how many it reached. */
  'app/post': { params: { readonly name: string; readonly data: unknown }; result: { readonly delivered: number } }
  /** A tool of another plugin (`ctx.plugins.call`), in the tool call the lease names. Waits as long as that tool does. */
  'plugins/call': { params: { readonly lease?: string; readonly plugin: string; readonly tool: string; readonly args: unknown }; result: ToolResult }
  /** Whether a plugin this one names in `permissions.calls` is installed and on. */
  'plugins/status': { params: { readonly plugin: string }; result: { readonly installed: boolean; readonly on: boolean } }
  /** A note for the person's phone, under the plugin's name (`ctx.notify`); `folded` when the hour's three are spent. */
  'notify/send': { params: { readonly title: string; readonly card?: string }; result: { readonly status: 'sent' | 'folded' } }
  /**
   * Everything the person has done since *this plugin* last drained — per
   * caller, unlike `browser/events`, so two plugins watching the editor do
   * not starve each other. The reasoning is on `EditorEngine.drain`.
   */
  'editor/events': { params: { readonly pluginId: string }; result: readonly EditorEvent[] }

  /**
   * The team plane — the shared board and inter-agent messages, host-owned
   * for the reason the editor plane is: claiming has to be a transaction in
   * the one process that owns every session, and message routing has to
   * apply one set of guards whichever vendor's agent is calling.
   *
   * `scope` is which conversation is calling, carried from the tool
   * invocation — Codex's dynamic-tool path and the MCP bridge's correlation
   * token both fill it in. The host refuses an unscoped write rather than
   * guessing: an unattributed claim is worse than none.
   *
   * Results are prose for the calling model, composed host-side so the
   * board reads identically to every agent. Expected outcomes — a claim
   * someone else got first, a conflict — come back as sentences; only
   * transport and programming errors throw.
   */
  'forge/push': { params: { readonly scope: ForgeCallScope; readonly args: ForgePush }; result: ForgeWriteResult }
  'forge/create': { params: { readonly scope: ForgeCallScope; readonly args: ForgeCreate }; result: ForgeWriteResult }
  'forge/update': { params: { readonly scope: ForgeCallScope; readonly args: ForgeUpdate }; result: ForgeWriteResult }
  'forge/merge': { params: { readonly scope: ForgeCallScope; readonly args: ForgeMerge }; result: ForgeWriteResult }
  'forge/review': { params: { readonly scope: ForgeCallScope; readonly args: ForgeReview }; result: ForgeWriteResult }
  'forge/comment': { params: { readonly scope: ForgeCallScope; readonly args: ForgeComment }; result: ForgeWriteResult }
  'forge/associatedPullRequest': { params: { readonly scope: ForgeCallScope; readonly args: Record<string, never> }; result: ForgeAssociatedPullRequest }
  'forge/repository': { params: { readonly scope: ForgeCallScope; readonly args: Record<string, never> }; result: string | null }
  'forge/record': { params: { readonly scope: ForgeCallScope; readonly args: ForgeRecordQuery }; result: readonly ForgeGitEntry[] }
  'forge/attribute': { params: { readonly scope: ForgeCallScope; readonly args: ForgeAttribute }; result: ForgeRequester | 'outside' }
  'forge/reviewThreads': { params: { readonly scope: ForgeCallScope; readonly args: ForgeThreadsQuery }; result: ForgeReviewThreads }
  'forge/settleThread': { params: { readonly scope: ForgeCallScope; readonly args: ForgeThreadSettle }; result: ForgeThreadSettled }
  'forge/seat': { params: { readonly scope: ForgeCallScope }; result: ForgeSeatInfo | null }
  'forge/identity': { params: { readonly scope: ForgeCallScope }; result: ForgeIdentityInfo }
  'forge/publish': {
    params: { readonly scope: ForgeCallScope; readonly reference: ForgeReference }
    result: null
  }
  'forge/publicationAllowed': {
    params: { readonly scope: ForgeCallScope }
    result: { readonly ok: true } | { readonly ok: false; readonly reason: string }
  }
  /**
   * `ctx.agents` — one read-only question to another agent. Host-owned for
   * the team plane's reason: only the host knows the calling seat, its Flow's
   * `ask` and what it has spent. The answer is the asked agent's, untrusted.
   */
  'agents/ask': {
    params: { readonly scope: TeamCallScope; readonly agent: string; readonly question: string; readonly context: string | null }
    result: { readonly text: string; readonly agentName: string; readonly truncated: boolean }
  }
  /**
   * `ctx.consent.request` — the person's say on a declared step, by the
   * project's policy. Answered for the tool call the lease names, by the
   * parent, which keeps the token it issues. May wait on the person until the
   * step's deadline.
   */
  'consent/request': {
    params: {
      readonly lease?: string
      readonly action: string
      readonly details?: Readonly<Record<string, string | number | boolean>>
      readonly deadline?: number | string
    }
    result: {
      readonly answer: 'yes' | 'no' | 'observe'
      readonly mode: import('@harnessdesk/protocol').ConsentMode
      readonly token?: string
      readonly reason?: string
    }
  }
  /**
   * `ctx.consent.use` — spends a token the parent issued to this plugin, naming the action and details it was asked
   * about. True once, for that step, during the call the token was asked for.
   */
  'consent/use': {
    params: {
      readonly lease?: string
      readonly token: string
      readonly action: string
      readonly details?: Readonly<Record<string, string | number | boolean>>
    }
    result: boolean
  }
  /**
   * `ctx.config.get` — the plugin's settings for the project the call the
   * lease names runs in (the open project, with no lease), held to its
   * schema with defaults filled in. Answered by the parent; a project that
   * refuses the plugin is an error carrying the reason.
   */
  'config/get': {
    params: { readonly lease?: string }
    result: Readonly<Record<string, unknown>>
  }
  'runRecord/read': { params: { readonly lease?: string; readonly query?: RunRecordQuery }; result: RunRecordView }
  'team/board': { params: { readonly scope: TeamCallScope }; result: string }
  'team/addIntent': {
    params: {
      readonly scope: TeamCallScope
      readonly title: string
      readonly detail?: string
      readonly files?: readonly string[]
      readonly dependsOn?: readonly number[]
    }
    result: string
  }
  'team/claim': {
    params: {
      readonly scope: TeamCallScope
      readonly intent: number
      /** The paths this claim will touch, added to whatever the intent owned. */
      readonly files?: readonly string[]
    }
    result: string
  }
  /** The next open, unblocked, unconflicted card, whichever it is, taken atomically. */
  'team/claimNext': {
    params: {
      readonly scope: TeamCallScope
      readonly files?: readonly string[]
    }
    result: string
  }
  /** Blocks until this conversation's board has a card it can take. */
  'team/awaitWork': {
    params: {
      readonly scope: TeamCallScope
      readonly cycle?: number
      readonly blockMs?: number
    }
    result: string
  }
  /** Blocks on the member turn captured when the call begins; it never sends. */
  'team/awaitMember': {
    params: {
      readonly scope: TeamCallScope
      readonly member: string
      readonly cycle?: number
      readonly blockMs?: number
    }
    result: string
  }
  'team/conflicts': {
    params: { readonly scope: TeamCallScope; readonly paths: readonly string[] }
    result: string
  }
  'team/commitWork': {
    params: { readonly scope: TeamCallScope; readonly intent: number; readonly message: string }
    result: string
  }
  'team/runCheck': {
    params: { readonly scope: TeamCallScope; readonly intent: number; readonly name?: string; readonly commit?: string }
    result: string
  }
  'team/complete': {
    params: {
      readonly scope: TeamCallScope
      readonly intent: number
      readonly note?: string
      readonly handoff?: string
      /** The one word a rule branches on. */
      readonly outcome?: string
      /** One list of path patterns per card of a later round, in card order. */
      readonly split?: readonly (readonly string[])[]
    }
    result: string
  }
  'team/release': {
    params: {
      readonly scope: TeamCallScope
      readonly intent: number
      readonly reason?: string
      readonly blocked?: boolean
      readonly forPerson?: boolean
    }
    result: string
  }
  'team/handoff': { params: { readonly scope: TeamCallScope; readonly intent: number }; result: string }
  'team/status': { params: { readonly scope: TeamCallScope }; result: string }
  'team/send': {
    params: {
      readonly scope: TeamCallScope
      readonly to: string
      readonly text: string
      readonly wake?: boolean
    }
    result: string
  }
  /**
   * Observed predecessor subjects this conversation's own claimed card may
   * judge. Structured data, not prose — the plugin words it for the calling
   * model — and empty rather than an error when the card holds no such
   * binding.
   */
  'team/reviewCandidates': {
    params: { readonly scope: TeamCallScope; readonly intent: number }
    result: readonly ReviewCandidate[]
  }
  /**
   * Records one structured verdict against an observed candidate this
   * process minted. A refusal is a transport error — there is no evidence
   * record to hand back for a call the host would not honour.
   */
  'team/recordReview': {
    params: { readonly scope: TeamCallScope } & ReviewInput
    result: EvidenceRecord
  }
  /** A finding raised against a candidate this conversation's card was offered. A refusal is a transport error. */
  'team/raiseFinding': { params: { readonly scope: TeamCallScope; readonly input: RaiseFindingInput }; result: FindingView }
  /** A repair claimed at this conversation's committed head. */
  'team/repairFinding': { params: { readonly scope: TeamCallScope; readonly input: RepairFindingInput }; result: FindingView }
  /** The raising Agent's verdict on its own finding, from a later review card. */
  'team/decideFinding': { params: { readonly scope: TeamCallScope; readonly input: DecideFindingInput }; result: FindingView }
  /** This conversation's Goal's findings, bounded, for the card it holds. */
  'team/listFindings': { params: { readonly scope: TeamCallScope; readonly input: FindingReadInput }; result: readonly FindingSeatRow[] }
  'team/notify': { params: { readonly scope: TeamCallScope } & PersonNoticeInput; result: string }
}

/**
 * Which conversation a team call is on behalf of. Both halves optional
 * because a tool can be invoked unscoped — the host is the one that decides
 * what an unscoped call may still do (today: nothing).
 */
export interface TeamCallScope {
  readonly runtime?: string
  readonly sessionId?: string
  readonly plugin?: string
  readonly invocation?: string
}

interface ForgeCallScope extends TeamCallScope {
  /** Parent-issued for one suggestion invocation. */
  readonly forgeLease?: string
}

/** The forge plane's answers, as they cross the child boundary. */
export interface ForgeSeatInfo {
  readonly role: string | null
  readonly round: number | null
  readonly team: string | null
  readonly agent: string
  readonly version: string | null
  readonly model: string | null
  readonly effort: string | null
  readonly thinking: boolean
  readonly label: string
}

export interface ForgeIdentityInfo {
  readonly via: 'gh' | 'app'
  readonly login: string | null
  readonly available: boolean
  readonly reason: string | null
}

export type ChildToHostMethodName = keyof ChildToHostMethods

export interface ChildToHostRequest {
  /** Its own id space; never confused with a reply to a parent request. */
  readonly request: number
  readonly method: ChildToHostMethodName
  readonly params: unknown
}

export type HostToChildResponse =
  | { readonly response: number; readonly result: unknown }
  | { readonly response: number; readonly error: { readonly message: string } }

export type ChildToHostMessage =
  | { readonly id: number; readonly result: unknown }
  | { readonly id: number; readonly error: { readonly message: string } }
  | { readonly notification: PluginHostNotification }
  | ChildToHostRequest

/** True when a parsed line is structurally a message from the child. */
export const isChildMessage = (value: unknown): value is ChildToHostMessage => {
  if (typeof value !== 'object' || value === null) return false
  const message = value as Record<string, unknown>
  if (typeof message['id'] === 'number') {
    return 'result' in message || typeof message['error'] === 'object'
  }
  if (typeof message['request'] === 'number') return typeof message['method'] === 'string'
  return typeof message['notification'] === 'object' && message['notification'] !== null
}

/** True when a parsed line is the parent answering a child's request. */
export const isHostResponse = (value: unknown): value is HostToChildResponse => {
  if (typeof value !== 'object' || value === null) return false
  const message = value as Record<string, unknown>
  return typeof message['response'] === 'number' && ('result' in message || typeof message['error'] === 'object')
}

/** True when a parsed line is structurally a request from the parent. */
export const isHostRequest = (value: unknown): value is HostToChildRequest => {
  if (typeof value !== 'object' || value === null) return false
  const message = value as Record<string, unknown>
  return typeof message['id'] === 'number' && typeof message['method'] === 'string'
}

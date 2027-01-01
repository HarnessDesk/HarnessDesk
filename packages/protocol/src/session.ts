import type { SeatCandidate } from './agent.js'
import type { SessionAttachments } from './attachments.js'
import type { CeilingLevel, SeatCeiling } from './evidence.js'
import type { FlowPermission } from './flow.js'
import type { GrantView } from './grant.js'
import type { RuntimeId, SessionId, TurnId } from './ids.js'
import type { SpentLimit } from './limit-refusal.js'
import type { AgentItem, UserContent } from './items.js'
import type { ConfigOption, OptionValue } from './options.js'
import type { WorkspaceFolderBinding } from './wire.js'
import type { UsageBilling, UsageCredits, UsageLane, UsageSource } from './usage.js'

/**
 * Session, turn, and settings — the container model around items.
 */

export interface ConversationHandoff {
  readonly state: 'ready' | 'unconfirmed' | 'sent' | 'skipped' | 'dismissed'
  /** Unicode code points in the context body, excluding its transport envelope. */
  readonly characters: number
  /** Recent dialogue excerpts surviving the packet budget. Older packets have no recorded count. */
  readonly recentTurns?: number
}

/** A native session participating in one desktop conversation, oldest first. */
export interface ConversationSegment {
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  /** The switch that created this segment. The original segment predates the first switch. */
  readonly attemptId?: string
  readonly handoff?: ConversationHandoff
}

export interface ConversationLineage {
  readonly conversationId: string
  readonly segments: readonly ConversationSegment[]
}

/**
 * The few facts about a session that every runtime has and the interface
 * needs by name: where it runs and what it runs on.
 *
 * Everything a user *controls* — approvals, sandboxing, reasoning effort, a
 * service tier, a collaboration mode — is a `ConfigOption` the runtime
 * declares, not a field here. Those used to be fields, and each one was a
 * Codex concept the rest of the stack had to know about.
 */
export interface SessionSettings {
  readonly cwd: string
  /** Extra roots the agent may read or write beyond `cwd`. */
  readonly workspaceRoots?: readonly string[]
  /**
   * Of `workspaceRoots`, the folders other than `cwd` that the host itself gave this conversation — the repositories
   * linked into its project — as against those a caller asked for. A conversation holding only the first can be carried
   * to another agent, which is given them again; one holding any of the second cannot.
   *
   * Judged by the host alone, for exactly the folders it judged: it is laid back over whatever a runtime announces and
   * taken off a conversation it has not judged, so a reader can trust it when it is there. Absent means the host has not
   * said, which a reader takes as none of them being its own. A patch or an option that names it changes nothing.
   */
  readonly projectRoots?: readonly string[]
  /** What the session is currently on, for display. Changed through the `model` option. */
  readonly model: string
  readonly modelProvider?: string
  /**
   * The Agent this conversation was seated as, when it was seated as one.
   *
   * Written by the host and by nothing else: it is laid back over whatever a
   * runtime re-announces, and taken off a conversation the host never seated,
   * so a reader can trust it when it is there. A patch that names it changes
   * nothing.
   */
  readonly agent?: string
  /**
   * Content hash of the brief it was handed, captured at seating. Named for the
   * digest it is: `brief` alone would read as the prose, and the prose goes to
   * the standing order, not here. It is the `AgentEntry.digest` of the file the
   * Agent was read from, so a front-matter change is a different brief too.
   *
   * A project Agent is versioned by git; a user-level one is versioned by
   * nothing. The hash is what makes "at the version of its brief" answerable
   * either way, and it is the same reason a flow run freezes its flow. Held
   * like `agent`, by the host alone.
   */
  readonly briefDigest?: string
  /** The ceiling this conversation runs under and whether its runtime holds it. */
  readonly ceiling?: SeatCeiling
  /** How the runtime holds it, or why its declared control did not take. */
  readonly ceilingNote?: string
  /** The host's grant for this conversation, as it resolved it; host-written, laid over every re-announcement. */
  readonly grant?: GrantView
  /** Legacy readback for permission-based Agent files; derived by the host from the authoritative ceiling. */
  readonly permission?: FlowPermission
  /**
   * What the seat runs, as the desk said it when the seat was kept — read
   * back from the conversation, never the request: "Claude · Opus 5 · High".
   * Held like `agent`, by the host alone.
   */
  readonly seatLabel?: string
  /**
   * Every candidate the seating passed over before it kept this one, each
   * with its reason and its fix, as a surface shows them. Held like `agent`.
   */
  readonly passedOver?: readonly SeatCandidate[]
}

/** Options accepted when opening a session. All are advisory; runtimes may clamp. */
/**
 * A model endpoint resolved by the host for one conversation. The credential
 * has already been exchanged for a loopback gateway: `endpoint` points at the
 * gateway and `token` authorises exactly this conversation's backend against
 * it. The provider's real key never appears here — the renderer, the wire and
 * the backend's environment only ever see the gateway token.
 */
export interface ResolvedModelRoute {
  readonly id: string
  readonly name: string
  /** The loopback gateway URL the backend should call. */
  readonly endpoint: string
  /** The wire protocol the endpoint speaks, e.g. `responses`. */
  readonly wireProtocol: string
  /** Bearer token for the gateway; useless anywhere else. */
  readonly token: string
  /** Model id to request from the endpoint, when the route pins one. */
  readonly model?: string
}

export type SessionOptions = Partial<SessionSettings> & {
  readonly cwd: string
  /** Host-only ceiling request applied before a seat opens; never accepted from wire input. */
  readonly requestedCeiling?: CeilingLevel
  /** Host-only. Let a read guard pass app runs to the normal permission checks. */
  readonly testCheckout?: boolean
  /**
   * Host-only, and said at every open and reopen the host makes of a conversation: whether limits a person stored narrow it. `true`
   * means an adapter answers nothing on its own (no allow-without-asking, no read auto-allow), `false` that nothing narrows it,
   * which takes away a mark an earlier open put on it: what an adapter holds is only what the host last said, and a branch is told,
   * not given its source's. It is what a handle that starts from nothing is opened on. A handle that is live is not changed by it:
   * what an open says was worked out before the open got to the adapter, and the host tells a live handle itself
   * (`AgentSession.standNarrowed`), as limits change and as every open reaches it. An open that says nothing (a read, or the load
   * of a conversation to be branched) changes no mark. Refused from a client like `withheldTools`.
   */
  readonly narrowed?: boolean
  /**
   * Host-only: the write list an adapter that guards folders is told; never accepted from wire input. An empty list is the host
   * saying that no list narrows the conversation's writes, which makes the adapter forget the one it was last given; leaving it out
   * says nothing, and the adapter keeps that one for as long as `narrowed` is not `false`.
   */
  readonly grantWrite?: readonly string[]
  /** Host-only native server narrowing, frozen by the Seat. */
  readonly runtimeServers?: readonly string[]
  readonly environment?: Readonly<Record<string, string>>
  /**
   * Run this conversation against another model endpoint. Resolved by the
   * host from its route catalogue; adapters inject it per conversation and
   * never write it into the user's own configuration.
   */
  readonly route?: ResolvedModelRoute
  /** Do not persist this session to the runtime's history. */
  readonly ephemeral?: boolean
  /**
   * Initial values for the runtime's options, by option id. A runtime refuses
   * ids it does not declare rather than ignoring them: a preset that silently
   * half-applies is worse than one that fails.
   */
  readonly options?: Readonly<Record<string, OptionValue>>
  /**
   * Phase 12's frozen, isolated skill/server filter for this Seat — host-only,
   * exactly like `route` above: the host computes it from trust and ceiling
   * before a session exists, and it is never accepted from a public
   * session-creation payload. `null` (the default, via `undefined`) is a
   * plain conversation with no Agent attachments; do not set it to `null`
   * explicitly to mean "native defaults" — omit the field instead, the same
   * way a plain seat omits `route`.
   */
  readonly attachments?: SessionAttachments
  /**
   * The folder a reopened conversation ran in, as the host's own durable
   * record knows it — a flow Seat's checkout, which the agent's own listing
   * may not answer for yet. Host-only, like `attachments`: refused on the
   * wire and stripped by the handlers, because a folder a caller names is
   * exactly the open-root risk an adapter's listing-only rule exists to
   * refuse. `cwd` on a resume is never read in its place.
   */
  readonly knownCwd?: string
  /**
   * Plugin tools, by bare name, this conversation is not shown — `ask_agent`
   * for anything but a Flow seat whose role may ask. Host-only, like
   * `knownCwd`: refused on the wire. A runtime that lists tools per
   * conversation drops them; the tool's own call-time refusal is the lock
   * that holds either way.
   */
  readonly withheldTools?: readonly string[]
}

/**
 * A message the user wrote while the agent was busy, waiting for its turn.
 *
 * The queue is the host's, not the runtime's: no backend has the concept, and
 * a queue in the renderer would die on a reload and could not fire for a
 * window that is not open. See `SessionQueue`.
 */
export interface QueuedMessage {
  /** Set by the host for a reply from the person. */
  readonly person?: true
  /** Composed request that must wait for its own turn. */
  readonly fixed?: true
  /** Host-minted and unique within the session; the only handle the UI has on it. */
  readonly id: string
  readonly input: readonly UserContent[]
  readonly queuedAt: number
  /** `sending` while the host is handing it to the runtime, so the row can say so. */
  readonly state: 'queued' | 'sending'
  /**
   * When the person asked for it to go (epoch ms): never before then, and at
   * then only once the conversation can take it. Absent, it goes in turn as
   * usual. A timed message holds only itself; untimed ones behind it go past.
   */
  readonly sendAt?: number
  /** Why it waits for the person: the agent refused the message it was behind. Null once the person has let it go. */
  readonly held?: string | null
  /** How often what it says, carries or waits for was changed since it was written; absent, never. Set by the host. */
  readonly rev?: number
}

/** A waiting message with something of it changed: another revision, so a press on the one shown before is not for it. */
export const revisedQueued = (message: QueuedMessage): QueuedMessage => ({ ...message, rev: (message.rev ?? 0) + 1 })

/** How far ahead a message can be timed: a week. */
export const SEND_LATER_MAX_MS = 7 * 24 * 60 * 60_000
/** A time picked a moment ago, on a clock a little behind the host's, is still now. */
export const SEND_LATER_SLACK_MS = 5_000

/** Why `sendAt` cannot be accepted at `now`, or null when it can. */
export const sendAtProblem = (sendAt: number, now: number): string | null => {
  if (!Number.isFinite(sendAt)) return 'The time to send at is not a time.'
  if (sendAt < now - SEND_LATER_SLACK_MS) return 'That time has already passed. Pick a later one.'
  if (sendAt > now + SEND_LATER_MAX_MS) return 'A message can be scheduled at most 7 days ahead.'
  return null
}

/** Whether a waiting message may go at `now`: untimed ones always, timed ones from their time on. */
export const isDueQueued = (message: { readonly sendAt?: number | undefined }, now: number): boolean =>
  message.sendAt === undefined || message.sendAt <= now

/**
 * What is waiting to be said next, and whether it will be.
 *
 * `paused` is the state after a turn that did not finish cleanly — the user
 * pressed Stop, or the backend failed. Delivering into that would spend a turn
 * on a guess, so the queue stops and says why, and the user resumes it.
 */
export type QueueStatus = 'waiting' | 'paused'

export interface SessionQueue {
  readonly messages: readonly QueuedMessage[]
  readonly status: QueueStatus
  /** Why it paused, in words a person can read. Null while waiting. */
  readonly reason?: string | null
  /** A queued Lead message left without a receipt. This pause can outlast the last waiting reply. */
  readonly unconfirmedSend?: true
  /**
   * A message is on its way to the agent and has no turn another could join or follow yet, so no waiting one can be
   * sent ahead (`QUEUE_DELIVERING`). It lasts while the agent starts, however long that takes. The host says it where
   * it hands the queue out; it is never kept.
   */
  readonly delivering?: true
  /** Paused only by its replies' own holds (`queueAt`): read from them each time, never kept. */
  readonly byReplies?: true
}

/** The queue as it stands at `now`: also paused, with the agent's reason, while every reply that is due is held. */
export const queueAt = (queue: SessionQueue, now: number): SessionQueue => {
  if (queue.status === 'paused' || !queue.messages.some(message => message.held)) return queue
  const due = queue.messages.filter(message => isDueQueued(message, now))
  return due[0]?.held && due.every(message => message.held) ? { ...queue, status: 'paused', reason: due[0].held, byReplies: true } : queue
}

/** Why Send now is not offered, or does nothing, while a queue is `delivering`. */
export const QUEUE_DELIVERING = 'A message is still on its way to the agent.'

/** The same while a review runs, on an agent Send now would add the message to: a review takes no words. */
export const QUEUE_REVIEWING = 'A review is running, and takes no message until it ends.'

/** An empty queue — what every session starts with, and returns to. */
export const emptyQueue = (): SessionQueue => ({ messages: [], status: 'waiting', reason: null })

const AUTOMATIC_MODEL = /^(?:auto|automatic|default)$/i

export const isAutomaticModel = (model: string | null | undefined): boolean =>
  model != null && AUTOMATIC_MODEL.test(model.trim())

export const cleanModel = (model: string | null | undefined): string | null => {
  if (!model) return null
  const trimmed = model.trim()
  return AUTOMATIC_MODEL.test(trimmed) ? null : trimmed
}

/**
 * Resolves the model currently running in a session.
 *
 * Reads the `model` ConfigOption first (where options exist), falling back to
 * `settings.model`. The automatic choice (`auto`, `default`) is not a model
 * and returns `null`.
 */
export const sessionModel = (session: {
  readonly options?: readonly ConfigOption[]
  readonly settings?: SessionSettings
}): string | null => {
  const option = session.options?.find((entry) => entry.id === 'model')
  if (option && option.type === 'select') {
    const value = cleanModel(String(option.currentValue ?? ''))
    if (value) return value
  }
  return cleanModel(session.settings?.model)
}

export type SessionStatus =
  /** Known to exist but not loaded into memory — the usual state for history rows. */
  | { readonly type: 'notLoaded' }
  | {
      readonly type: 'idle'
      /**
       * Sub-agents this conversation started are still working although its
       * own turn has ended, so Stop still has something to stop. Said by the
       * adapter from what it observes of the children (Codex's child threads,
       * an ACP agent's delegation list); absent means none is known to run.
       */
      readonly subagentsRunning?: boolean
      /**
       * It is being opened again after its folder was replaced, and its agent has not ended the session from before:
       * until it has, a message waits, since what that session was told to allow must not carry on. Absent otherwise.
       */
      readonly endingEarlier?: boolean
    }
  | { readonly type: 'active' }
  | { readonly type: 'error'; readonly message?: string }

export interface GitInfo {
  readonly sha?: string
  readonly branch?: string
  readonly originUrl?: string
}

/**
 * The repository a folder belongs to, as the host reads it from git.
 *
 * Two checkouts of one repository are one project. `root` is the main
 * checkout every worktree of it hangs off — the folder git calls the common
 * dir's parent — so a conversation cut into a worktree, or started in a
 * subfolder, still says which project it is about. `worktree` is true only
 * for a linked checkout, which is the distinction the interface marks: a
 * subfolder of the main tree is the same working copy, a worktree is not.
 *
 * Read here rather than taken from the agent because only one of them
 * reports git at all. Grouping on a remote left every conversation an ACP
 * agent had in a worktree as a project of its own.
 */
export interface RepoInfo {
  /** The main checkout: absolute, canonical. */
  readonly root: string
  /** The folder is a linked worktree rather than the main checkout. */
  readonly worktree: boolean
  /**
   * Which repository this is, when it has an `origin` remote: `host/owner/name`
   * (`repoKey`), lower case, with no credentials in it. Absent when the
   * repository has no remote.
   *
   * Two full clones of one repository are two folders and two roots, and
   * nothing in either folder says they belong together except this: the list
   * files them under one project by it. It is an identity, not a URL — a
   * remote may carry a token, and the interface never needs the address, only
   * to know that two folders are the same repository.
   */
  readonly origin?: string
}

export interface TokenUsage {
  readonly totalTokens: number
  readonly inputTokens: number
  /** The part of `inputTokens` that was served from cache — a cache *hit*. */
  readonly cachedInputTokens: number
  /**
   * The part of `inputTokens` written *into* cache — a cache *miss*, billed at
   * a premium over ordinary input.
   *
   * Optional, and deliberately not defaulted to zero. A hit count on its own
   * cannot be read as cache health: a turn that re-cached 100K tokens and a
   * turn whose input was simply small both have no hits. Absent means "this
   * runtime does not report misses", which is a different fact from "there
   * were none", and `lib/cache-health.ts` keeps them apart.
   */
  readonly cacheWriteTokens?: number
  readonly outputTokens: number
  /**
   * False when `outputTokens` is a floor rather than a total.
   *
   * A runtime that reports usage while a response is still streaming has a
   * real input count and a placeholder output count — Claude Code's
   * `message_start` says 1. A top-level turn gets the true figure back when
   * it ends; a delegated child never does, because the correction is per
   * turn and does not attribute. Absent means exact, which is the ordinary
   * case; `false` is a claim the interface has to soften ("≥ 1"), never one
   * it may round away.
   */
  readonly outputExact?: boolean
  readonly reasoningOutputTokens: number
}

/** What a session has spent, and how much of the model's context it fills. */
export interface SessionUsage {
  /** Every token the session has consumed, across all turns. */
  readonly total: TokenUsage
  /** The most recent turn's tokens. */
  readonly last: TokenUsage
  /**
   * Tokens in the model's context right now, as the runtime reports them.
   * Each runtime has its own arithmetic for this (Codex drops prior
   * reasoning, Claude counts the latest call's input); it is done in the
   * adapter so that the renderer only ever divides `contextUsed` by
   * `contextWindow`. Null when the runtime does not say.
   */
  readonly contextUsed?: number | null
  /** The model's context window in tokens. Null when the runtime does not say. */
  readonly contextWindow?: number | null
  /** Cumulative cost of the session, for runtimes that price it. */
  readonly cost?: SessionCost | null
  /**
   * Of `total`, the part spent by agents this session delegated to.
   *
   * A share of `total`, never an addition to it: the runtimes that report
   * sub-agent spend already fold it into the session's own counts (Codex
   * 0.151 counts nested usage toward the root goal's budget; Claude Code's
   * `modelUsage` is cumulative over the process, helper models included).
   * Carrying it separately lets the window *split* a total it must not
   * re-sum. Absent for every runtime that cannot attribute it.
   */
  readonly delegated?: TokenUsage | null
  /**
   * What the context is made of, for the runtimes that can say. Null for
   * every other one — see `ContextBreakdown` for why this is not derived.
   */
  readonly breakdown?: ContextBreakdown | null
}

/**
 * The composition of a session's context: how the tokens in the window are
 * divided between the parts the agent assembled the prompt from.
 *
 * Only the process that *builds* the request can answer this. The model
 * returns aggregates; the wire carries a total. So this is reported, never
 * computed — a client that counted characters and divided would produce a
 * number for every agent, and the number would be wrong exactly where it
 * matters. An agent that does not report a composition has none, and the
 * interface says so instead of inventing one.
 */
export interface ContextBreakdown {
  /** Named parts, in the order the runtime sent them. */
  readonly segments: readonly ContextSegment[]
  /**
   * True when any segment was priced by an estimator rather than by the
   * provider. Load-bearing: an approximate breakdown sits beside an exact
   * `contextUsed` in a different unit of truth, so the two do not reconcile
   * and the interface must not draw the segments as slices of the ring or
   * complete them with a "free space" remainder.
   */
  readonly approximate: boolean
  /** Who priced it, so the interface can name the source rather than guess. */
  readonly source: string
}

export interface ContextSegment {
  /** Stable across runtimes where the meaning matches; free-form otherwise. */
  readonly id: string
  readonly label: string
  readonly tokens: number
  /** How many things the segment is — tool schemas, memory files. Exact. */
  readonly count?: number | null
}

export interface SessionCost {
  readonly amount: number
  /** ISO 4217: "USD". */
  readonly currency: string
}

/** One rolling usage allowance — a plan's 5-hour or weekly window. */
export interface UsageWindow {
  /** Named from the window length: "5-hour", "Weekly". */
  readonly label: string
  /** 0–100. */
  readonly usedPercent: number
  readonly windowMinutes: number | null
  /** Epoch milliseconds when the window refills, when the backend says. */
  readonly resetsAt: number | null
  /** A cap on spend past the plan's windows, not a window of its own: `UsageLane.beyondPlan`. */
  readonly beyondPlan?: boolean
}

/**
 * Remaining quota, as reported by the runtime's backend. Absent for runtimes
 * that do not meter usage.
 *
 * Three separate facts travel here and they must not be conflated: the plan's
 * rolling usage `windows` (what the vendor's own app shows as "usage
 * remaining"), the prepaid `credits` balance (`hasCredits` is simply false
 * for a plan user who never bought any — it says nothing about whether turns
 * will run), and `reached`, the one signal that a limit has actually been
 * hit and turns will fail.
 */
export interface RateLimits {
  /** Source observation time and lifetime when an adapter reuses a reading. */
  readonly fetchedAt?: number
  readonly staleAfterMs?: number
  /** Identity of the effective credential, when a session-specific provider differs from the global login. */
  readonly account?: string | null
  /** Adapter-to-host billing identity. Keep it out of client responses and persisted usage reports. */
  readonly accountIdentity?: string
  /** The effective credential has no plan quota; a meter from a different sign-in must not fill it in. */
  readonly planLimitsUnavailable?: boolean
  readonly credits?: UsageCredits
  readonly hasCredits?: boolean
  readonly unlimited?: boolean
  readonly balance?: number | null
  readonly planType?: string | null
  /** Adapter-authored plan presentation; `planType` remains the source's raw identifier. */
  readonly planLabel?: string | null
  readonly windows?: readonly UsageWindow[]
  /**
   * The same allowances with everything a `UsageWindow` cannot carry — the
   * scope a lane is narrowed to, the source's own severity, and whether a
   * figure was reported at all. Additive: `windows` stays authoritative for
   * every reader that only knows about it.
   */
  readonly lanes?: readonly UsageLane[]
  /** How these numbers were obtained, for a surface that shows their provenance. */
  readonly source?: UsageSource
  /** Set when a limit has actually been hit, naming which one. */
  readonly reached?: string | null
  /** See `UsageBilling`; carried through to `UsageReport.billing` by the usage service. */
  readonly billing?: UsageBilling
}

/**
 * A standing objective for a session, with its own budget.
 *
 * Distinct from a turn: a goal outlives the turns that work toward it, which is
 * what makes a budget meaningful.
 */
export interface SessionGoal {
  readonly objective: string
  readonly status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete'
  readonly tokenBudget?: number | null
  readonly tokensUsed: number
  readonly timeUsedSeconds: number
}

export type TurnStatus = 'inProgress' | 'completed' | 'interrupted' | 'failed'

export interface TurnError {
  readonly message: string
  /** Provider reason for an unavailable model, shown on request. */
  readonly providerReason?: string
  readonly code?: string
  readonly retrying?: boolean
  /**
   * When a usage limit resets, as the failure's own words stated it (epoch ms),
   * read by the adapter with `statedResetOf` for a `credits` or `rateLimit`
   * failure. Absent when nothing believable was said; the meter is still read.
   */
  readonly resetsAt?: number
  /**
   * A `credits` failure about the account's billing or balance, by the
   * adapter's reading of the refusal: credit to add, never a reset to wait for.
   */
  readonly billing?: true
  /** What ran out, for a usage limit the refusal says more of than that. */
  readonly limit?: SpentLimit
}

export type PlanStepStatus = 'pending' | 'inProgress' | 'completed'

export interface PlanStep {
  readonly step: string
  readonly status: PlanStepStatus
  /** ACP's own word for the step's urgency (`"high"`, `"medium"`, …), shown as the agent spelled it — never normalized, since agents do not agree on a scale. */
  readonly priority?: string | null
}

/**
 * One stretch of a turn without a connection, by the desk's clock (epoch ms).
 * With neither end it is still out.
 */
export interface ConnectionGap {
  readonly wentAt: number
  /** When it came back. */
  readonly backAt?: number
  /** When the turn ended without it; the turn's status and error say how. */
  readonly endedAt?: number
}

export interface Turn {
  readonly id: TurnId
  /** The model selected when the turn began, when known. */
  readonly model?: string
  readonly items: readonly AgentItem[]
  readonly status: TurnStatus
  readonly error?: TurnError | null
  /**
   * Steps that were running when Stop was pressed or replay was cut off.
   * A final result can still show that a step finished successfully.
   * Use `stepWasStopped` to read the outcome.
   */
  readonly interruptedItems?: readonly string[]
  /** Of those, the commands that never started: they were still waiting for approval when the app quit. */
  readonly unstartedItems?: readonly string[]
  readonly startedAt?: number | null
  readonly completedAt?: number | null
  readonly durationMs?: number | null
  /**
   * When this turn was without a connection, as the desk heard it. Absent on a
   * turn where it never was, and on turns from before the desk kept this.
   * `startedAt`, `completedAt` and `durationMs` still count these stretches;
   * `turnElapsedMs` leaves them out.
   */
  readonly connectionGaps?: readonly ConnectionGap[]
  /** Aggregated unified diff across every file the turn touched. */
  readonly diff?: string | null
  readonly plan?: readonly PlanStep[]
}

export interface TestCommit {
  readonly hash: string
  readonly subject: string
}

/**
 * A conversation. `turns` may be empty for history rows that have not been
 * loaded — check `itemsLoaded` before treating an empty transcript as genuinely empty.
 */
export interface Session {
  /** Last observed agent activity, present only while the host marks the turn quiet. */
  readonly quietSince?: number
  /** Host-resolved once at creation, independent of subsequent Git status. */
  readonly testCommit?: TestCommit
  /** On a host read, the current segments of a switched conversation. */
  readonly conversation?: ConversationLineage
  readonly id: SessionId
  readonly runtime: RuntimeId
  readonly title?: string | null
  /**
   * Somebody gave the chat this title: the person, or whoever named it where names are kept apart from messages. The host
   * says it, as a long title that begins with the first message's line reads like that message again (`sessionLabel`).
   */
  readonly named?: true
  /** First line of the opening user message, for list rendering. */
  readonly preview?: string | null
  readonly cwd: string
  /** Physical working directory the host captured when this conversation was created. */
  readonly folderBinding?: WorkspaceFolderBinding | null
  /** As `SessionSummary.folderSince`. */
  readonly folderSince?: number
  readonly status: SessionStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly settings?: SessionSettings
  /** The runtime's controls for this session, with their current values. */
  readonly options?: readonly ConfigOption[]
  /**
   * What the conversation was last set to, in the words the person saw, laid on by the host while the runtime has not
   * said its `options`. What the desk kept, not what the agent is on: once there are options, they are the word.
   */
  readonly lastOn?: { readonly model?: string; readonly effort?: string; readonly permission?: string }
  /** Whether this conversation's memory is on, for runtimes that have one. */
  readonly memory?: boolean
  readonly git?: GitInfo | null
  readonly usage?: SessionUsage | null
  readonly goal?: SessionGoal | null
  readonly turns: readonly Turn[]
  /** Why the conversation is not in its own worktree, in a sentence for the person. */
  readonly worktreeWarning?: string
  /** Served from the desk because the agent’s own record is unavailable. */
  readonly deskCopy?: boolean
  /** The original cannot reopen; a fresh chat can carry this retained body. */
  readonly continueFromCopy?: boolean
  /** A faithful retained view while recent activity has not been safely saved. */
  readonly historyPending?: boolean
  readonly itemsLoaded: boolean
  /**
   * The turns begin at a reopen that brought no history back — an agent that
   * resumes a conversation without replaying it. The read is silent about
   * every turn before its first one, not saying there were none, so the
   * turns the desk already holds from before are kept ahead of it.
   */
  readonly partialHistory?: boolean
  /** Set when this session was forked from another. */
  readonly forkedFrom?: SessionId | null
  /** Filled in by the host from its index as a conversation goes out, true or false; absent where the index does not know. */
  readonly archived?: boolean
}

/** A managed checkout retained independently of the conversation's body. */
export interface SessionWorktree {
  readonly path: string
  readonly branch: string | null
  readonly state: 'present' | 'removed' | 'kept'
  /**
   * Its folder is gone and so is the branch it was on, so there is nothing to
   * make it from again. Absent while that has not been looked at, and from a
   * host that does not say.
   */
  readonly branchGone?: true
  /** Known to hold nothing more to merge: committed, and in the branch it was made from. Absent also while that is not known. */
  readonly done?: true
  /** The conversation it was made for, when that is another one: this one came to it later. */
  readonly madeFor?: WorktreeChat
}

/** Whose a worktree is, in what names it: a worktree's own folder and branch may be named by an id. */
export interface WorktreeChat {
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  readonly title: string | null
  readonly preview: string | null
  /** When it started; once it was deleted, when it was last used, or null where not even that is left. */
  readonly createdAt: number | null
}

/** The lightweight row shown in the sidebar; never carries a transcript. */
export interface SessionSummary {
  /** Recorded Team ownership when the index is asked to include Team seats. */
  readonly teamId?: string
  readonly simulator?: { readonly managed: boolean; readonly name: string; readonly udid: string; readonly count: number }
  readonly fromPhone?: true
  /** Host-owned routing for a chat that has switched agents. */
  readonly conversation?: ConversationLineage
  readonly lastOpenedAt?: number
  readonly lastCompletedAt?: number
  readonly quietSince?: number
  /** Host-owned pin shared with paired devices. */
  readonly pinned?: boolean
  readonly worktree?: SessionWorktree
  readonly id: SessionId
  readonly runtime: RuntimeId
  readonly title?: string | null
  /** As `Session.named`. */
  readonly named?: true
  readonly preview?: string | null
  readonly cwd: string
  /** Physical working directory captured at creation. Null marks an older alias whose destination is unproven. */
  readonly folderBinding?: WorkspaceFolderBinding | null
  /** The project index read is still waiting for this row's first folder measurement. */
  readonly folderPending?: true
  readonly status: SessionStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly git?: GitInfo | null
  /** The repository this session's folder belongs to; null outside one. */
  readonly repo?: RepoInfo | null
  readonly archived?: boolean
  /** Whether the folder this session ran in no longer exists on disk. */
  readonly folderGone?: boolean
  /**
   * A folder stands at the saved path and it is another one than the conversation ran in: never counted as gone. True
   * where opening it brings the conversation along, false where the conversation stays with the folder that was there.
   */
  readonly folderReplaced?: boolean
  /** When the folder now at the saved path was opened for this conversation: what a turn did before then, it did in another. */
  readonly folderSince?: number
  /** The physical directory an explicitly opened alias referred to, verified on disk by the host. */
  readonly availableProjectFolder?: string
}

/** Whether a turn ran in the folder that was at a conversation's path before the one that is there now. */
export const fromEarlierFolder = (since: number | undefined, turn: { readonly startedAt?: number | null; readonly completedAt?: number | null }): boolean =>
  since !== undefined && (turn.completedAt ?? turn.startedAt ?? 0) <= since

import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

import {
  type Approval,
  type ApprovalDecision,
  type CeilingLevel,
  AGENT_MESSAGE_NOTICE,
  agentMessageCeilingNotice,
  agentMessageSource,
  cleanModel,
  PERSON_ADDITIONS_LABEL,
  sessionKey,
  splitSessionKey,
  TEAM_MESSAGE_CHARS,
  wrapContext,
  type DecideFindingInput,
  type EvidenceRecord,
  type FindingReadInput,
  type FindingSeatRow,
  type FindingView,
  type Intent,
  type IntentClaim,
  type Plan,
  type RaiseFindingInput,
  type RepairFindingInput,
  type IntentState,
  type ReviewCandidate,
  type ReviewInput,
  type RuntimeId,
  type SeatRecord,
  type SeatCeiling,
  type SessionKey,
  REVIEW_ANSWERS,
  roomUserIdentity,
  type CardCommit,
  type CardHandOn,
  type CardMember,
  type TeamActor,
  type TeamEntry,
  type TeamInbound,
  type TeamMessage,
  type TeamPeerInfo,
  type TeamReviewStanding,
  type TeamNotice,
  type TeamNoticeCause,
  type TeamSignalKind,
  type TeamSnapshotOrder,
  type TeamState,
  type PersonNotice,
  type PersonNoticeInput,
} from '@harnessdesk/protocol'

import { shownOutcome } from '@harnessdesk/client/views'

import { blockedByCaller, carryCardWork, changedClaims, checkoutRetirements, checkoutWorkKey, isNewClaim, retainedWorkExpired, RETAINED_WORK_MS, validCheckoutRetirements, type CheckoutRetirements } from './card-claims.js'
import { compareClaimCheckouts } from './claim-checkouts.js'
import { errnoOf, NOTHING_YET } from './errno.js'
import { pathsAddedSince } from './evidence/revision.js'
import { MemberWaits, type MemberStatus } from './goals/member-waits.js'
import { memberNames } from './goals/members.js'
import { canonicalPath, folderGoneAt, sameCanonicalPath, withCanonicalPaths } from './path-identity.js'
import { commandTitle, scrub } from './phone-redact.js'
import {
  fixCard, fixedSince, fixWords, membersOfAsk, REVIEW_FINISH, REVIEW_ROUNDS, reviewCard, reviewCardFor, reviewWords, sameMember, unanswered, workOf,
} from './team-asks.js'

/**
 * The team plane: one board and one channel per workspace, host-owned.
 *
 * The board is shared work — intents, claims, file ownership, context
 * packages — and claiming is a transaction here, in the one process that
 * owns every session, never a lock file agents race over. The channel is
 * the messages: routed here so one set of guards applies whichever vendor's
 * agent is sending, and recorded here so the user can always read the
 * traffic and always stop it.
 *
 * Everything an agent does arrives through `TeamEngine` verbs carrying the
 * scope its tool call carried; everything the person does arrives through
 * the `team/*` wire methods. Both mutate the same state, and every mutation
 * is pushed whole to every window.
 *
 * The vocabulary is swarm-protocol's — intent, claim, signal, context
 * package — per docs/multi-agent.md §2b: an agent briefed for that server
 * should work here unmodified.
 *
 * Delivery discipline, learned from review rather than luck: a channel row
 * says `delivered` only after the runtime accepted the text; a failed send
 * is `refused` with the error and does not poison the loop guards, so a
 * retry after a transient failure is allowed; a queued or held row is never
 * trimmed away and never lost silently — a restart, a closed session, or a
 * policy change turns it into a state with a reason instead.
 */

// -------------------------------------------------------------------- guards

/**
 * The loop-safety constants. A desk where two agents talk to each other
 * forever while spending the user's tokens is the failure mode this feature
 * is designed against first; every one of these is a lesson Claude Code's
 * cross-session messaging already learned.
 */
const MESSAGE_CHAR_LIMIT = TEAM_MESSAGE_CHARS
/** Sends allowed per sender→receiver pair inside the window. */
const RATE_LIMIT = 4
const RATE_WINDOW_MS = 60_000
/** An identical text repeated inside this window is a loop, not a message. */
const REPEAT_WINDOW_MS = 10 * 60_000
/** Messages waiting on one receiver's turn to end. */
const PENDING_LIMIT = 8
/**
 * Channel entries kept per room, at least. The oldest *settled* rows fall
 * off; a queued or held message is a pending delivery, and trimming one
 * would destroy a message the user was told is waiting.
 *
 * At least, because a fixed two hundred was sized for a room of three. A
 * room of 138, each member handed its page, wrote 138 posts, 138 claims,
 * 138 completions and 138 replies inside four minutes — and the channel had
 * forgotten every assignment before the first answers came back. The floor
 * stays; a bigger room keeps a few rows per member on top of it.
 */
const CHANNEL_LIMIT = 200
const CHANNEL_PER_MEMBER = 6
/** And no more than this, whatever the room's size: a board file is rewritten on every change. */
const CHANNEL_CEILING = 5000
/** Intents kept per board, at least; beyond it the oldest done/abandoned rows fall off. */
const INTENT_LIMIT = 200
const INTENTS_PER_MEMBER = 4
const INTENT_CEILING = 2000
/**
 * How long app launch will wait for stored roots to be re-resolved. The
 * resolver shells out to git, and this is on the path `Host.start()` awaits;
 * whatever has not answered in this long keeps its recorded root and is
 * migrated at the next launch, which is safe because the pass is idempotent.
 * Sized at what the room resolver used to cap a single `rev-parse` at, so
 * launch never spends more on this than one probe already cost.
 */
const MIGRATION_BUDGET_MS = 4000

/**
 * How many rows a room keeps: a floor for a small room, a few per member
 * for a big one, and a ceiling so the size of the file rewritten on every
 * change has a bound. In the open so the formula can be pinned directly.
 */
export const roomCap = (members: number, floor: number, perMember: number, ceiling: number): number =>
  Math.min(ceiling, Math.max(floor, members * perMember))

// --------------------------------------------------------------------- state

/** What one workspace's file holds. Mutable working copy; `TeamState` is its projection. */
interface Board {
  /** Stable, and the key everything reaches this room by. */
  readonly id: string
  /** What a person calls it. Chosen when the room is made. */
  name: string
  /** When this room last changed, for recency ordering in the workspace tree. */
  updatedAt: number
  /**
   * The conversations in this room, keyed `runtime\u0000sessionId`.
   *
   * Explicit, because a project can hold several rooms and each has its own
   * board: two rooms sharing one would referee each other's claims, and a
   * member of one would read the other's channel. A room reaches its own
   * members and nothing else. A conversation in no room has no board — it is
   * a solo session, which is most of them.
   */
  members: SessionKey[]
  readonly root: string
  nextIntent: number
  nextPlan: number
  plans: Plan[]
  messaging: boolean
  intents: Intent[]
  channel: TeamEntry[]
  /** Where this room was created, for opening seats when different from project root. */
  cwd?: string
  /** What each member is called here, keyed by `runtime\u0000sessionId`. */
  nicknames: Record<string, string>
  /**
   * What role each member holds here, keyed the same way.
   *
   * Empty on every room without a flow, which is every room that exists
   * today: a member with no role can claim anything a card with no role
   * offers, and that is the whole of the old behaviour.
   */
  roles: Record<string, string>
  /**
   * What the room knows about each member, keyed the same way.
   *
   * Membership is persisted; the conversations themselves are not this
   * module's to keep. So the room writes down the little it needs to *draw* a
   * member — its name, its agent, its folder, its model — and refreshes that
   * every time it sees the live conversation.
   *
   * Without it a relaunched desk had a list of keys and nothing to render:
   * the board still knew three conversations were in the room and could not
   * say which three, so the rail said "Nobody here yet" over a channel full
   * of what they had said. This is what makes a member survive the quit —
   * and it works with every agent down, which no lookup does.
   */
  roster: Record<string, RememberedMember>
}

/**
 * A member as the board remembers it, for when the conversation is not open.
 *
 * Deliberately only what the roster draws and what addressing needs. It is a
 * *photograph*, always outranked by the live conversation when there is one:
 * a title changed elsewhere is right again the moment the member is opened.
 */
export interface RememberedMember {
  readonly title: string | null
  /** The agent's presentation name — `Codex`, `Claude Code`. */
  readonly agent: string
  readonly cwd: string
  readonly model?: string | null
  /**
   * When these facts were last *written*, not when the member was last seen.
   *
   * `#remember` returns early when nothing has changed — a roster read
   * happens on every glance at a room, and dirtying the board file each time
   * would be a write per glance — so a member opened every day for a week
   * with the same title and model keeps the timestamp of the first sighting.
   * That is the honest reading of the field, and the only one it can support
   * without paying for a write nobody asked for.
   */
  readonly at: number
}

interface StoredBoard {
  readonly retiredWork?: CheckoutRetirements
  readonly version: 1
  /** Absent on a board written before a project could hold more than one. */
  readonly id?: string
  readonly name?: string
  /** Absent on boards written before rooms were ordered by activity. */
  readonly updatedAt?: number
  readonly root?: string
  readonly members?: readonly string[]
  readonly nextIntent: number
  /** Absent on a board written before goals had a name; read as none. */
  readonly nextPlan?: number
  readonly plans?: readonly Plan[]
  readonly messaging: boolean
  readonly intents: readonly Intent[]
  readonly channel: readonly TeamEntry[]
  /** Where this room was created, for opening seats when different from project root. */
  readonly cwd?: string
  /** Absent on a board written before rooms had names; rebuilt on sight. */
  readonly nicknames?: Readonly<Record<string, string>>
  /** Absent on a board written before roles existed; read as nobody holding one. */
  readonly roles?: Readonly<Record<string, string>>
  /**
   * Absent on a board written before a member had to survive the quit. Such a
   * board's members are drawn as soon as each is seen once — which is what
   * opening the room already does.
   */
  readonly roster?: Readonly<Record<string, RememberedMember>>
}

/** One live conversation, as the host describes it to this module. */
export interface TeamPeer {
  readonly runtime: RuntimeId
  readonly sessionId: string
  readonly title: string | null
  readonly cwd: string
  /** The agent's presentation name — `Codex`, `Claude Code` — for attribution. */
  readonly agent: string
  readonly busy: boolean
  readonly canSteer: boolean
  /** Messages the *user* has queued; theirs always outrank an agent's. */
  readonly queuedByUser: number
  /** What it is running. The room's default nickname is derived from this. */
  readonly model?: string | null
  /**
   * The Agent this conversation was seated as, by name. A room calls such a
   * member that — the name it is addressed by, in the channel and on the rail
   * — rather than after the model it runs.
   */
  readonly seatedAs?: string | null
  /**
   * Whether the desk has this conversation open right now.
   *
   * Every peer the *host* hands over is here by construction — the host knows
   * about a conversation because it is holding one. The rooms synthesise the
   * other kind: a member of theirs that nobody has opened this run, drawn from
   * what the board remembers about it. See `Board.roster`.
   */
  readonly here: boolean
  readonly ceiling?: SeatCeiling | null
}

export interface TeamSender {
  readonly runtime: RuntimeId
  readonly sessionId: string
  readonly name: string
}

/**
 * What this module needs from the host, and nothing more. Sending is the
 * host's because the live handles are; everything else — the board, the
 * routing decision, the guards — is decided here and merely executed there.
 */
export interface TeamPort {
  capture?(): TeamSnapshotOrder
  /** A Goal's committed board and membership, for reads and notifications sent to clients. */
  committedBoard?(room: string): TeamState | null
  /** Synchronous identity from the host, never supplied by a room caller. */
  userActor?(): Extract<TeamActor, { kind: 'user' }>

  /** Live conversations, whichever workspace. Reachability is liveness. */
  peers(): readonly TeamPeer[]
  /** The workspace a session's folder belongs to; null when none is open. */
  rootOf(cwd: string): Promise<string | null>
  /** Starts a turn on an idle conversation with this text. */
  send(
    runtime: RuntimeId,
    sessionId: string,
    text: string,
    allowed?: () => { ok: true } | { ok: false; reason: string },
    from?: TeamSender | null,
  ): Promise<void>
  /** Injects into a running turn — only where the runtime can. */
  steer(
    runtime: RuntimeId,
    sessionId: string,
    text: string,
    allowed?: () => { ok: true } | { ok: false; reason: string },
    from?: TeamSender | null,
  ): Promise<void>
  /**
   * Whether this room is a Goal a trigger opened (phase 8). Nobody watches
   * it, so a member with no inbound setting of its own accepts messages from
   * the room's other members rather than holding them for a person who is
   * not there. Only inside that room, only while its messaging is on — a
   * board-only flow stays board-only — and never over a conversation's own
   * explicit setting.
   */
  unattendedInbound?(room: string): boolean
  /** Current kept Seats and imported labels for a durable Goal. */
  goalMembers?(goal: string): {
    readonly seats: readonly SeatRecord[]
    readonly legacy?: Readonly<Record<string, string>>
    readonly sentence?: string
    readonly runtimeNames?: Readonly<Record<string, string>>
  } | null
  /** Whether this Seat is there to review, from what its Agent's file says it leaves behind. Absent, nobody is. */
  reviews?(seat: SeatRecord): Promise<boolean>
  /** The commits made in a checkout from `base` to `head`, newest first, by its own record; null when it keeps none. */
  commitsMade?(cwd: string, base: string | null, head: string): Promise<readonly { readonly commit: string; readonly at: number }[] | null>
  /** Whether a turn of this conversation ran at that moment; null when the desk cannot say. */
  workedAt?(member: CardMember, at: number): boolean | null
  /** The live turn state for one of those Seats. */
  memberStatus?(seat: SeatRecord): MemberStatus
  /**
   * Where a checkout stands now, for a claim to remember where its card's
   * work began: its commit, and the remote's copy of its branch; null
   * outside a repository. Absent, claims record neither.
   */
  startOf?(cwd: string): Promise<{
    readonly head: string | null
    readonly branch?: string | null
    readonly upstream: string | null
    readonly checkoutMark?: string | null
    readonly checkoutRoot?: string
    /** Paths already dirty in this checkout the moment a claim reads it — `IntentClaim.dirtyPaths`'s source. Null when that read failed. */
    readonly dirtyPaths?: readonly string[] | null
    /** Those of `dirtyPaths` with no file by that name any more, which `pathsAddedSince` reads an unstaged rename by. */
    readonly gonePaths?: readonly string[] | null
  } | null>
  /** Whether `commit` is `head` or lies under it, as Git in that checkout has them. */
  contains?(cwd: string, commit: string, head: string): Promise<boolean>
  /**
   * The folder a session works in now, read straight off the registry rather
   * than through any board: where a card's claim just ended looks for its
   * checkout by the claim's own runtime and session, not by who is asking.
   * Null when that session is not live, or the host keeps none.
   */
  cwdOf?(runtime: RuntimeId, sessionId: string): string | null
  /** Rechecked after a live handle is prepared and immediately before delivery. */
  canDispatch?(goal: string): { ok: true } | { ok: false; reason: string }
  /** Refuses every board mutation once a durable Goal starts wrapping. */
  canMutateBoard?(goal: string): { ok: true } | { ok: false; reason: string; readOnly?: boolean }
  /** One workspace's whole surface, to every window. */
  changed(state: TeamState): void
  /**
   * Goal-backed desks persist the board payload before announcing it. The
   * payload is `snapshot()`, called once the save actually runs — inside
   * whatever queue the host keeps for the Goal — so it is the board as it is
   * then, never as it was when the save was asked for. `null` means there is
   * nothing left to write: a Goal-plane write already carried this save,
   * whole, and it landed.
   */
  mutate?(snapshot: () => TeamState | null, refused?: (error: Error) => void): Promise<void>
  /** A room that no longer exists, so a window can stop drawing it. */
  removed(room: string): void
  /**
   * A conversation joined or left a room.
   *
   * The host counts consecutive failed reopens per member and lets one go
   * after two in a row — a count that only means anything *within* one
   * membership. Nothing reset it when membership moved, so a transient
   * failure, a leave, a rejoin and one more transient failure read as "two
   * refusals in a row" and evicted a member whose two failures belonged to
   * two different stays. Told rather than inferred: reachability bookkeeping
   * is the host's, and this is the engine saying when it stops applying.
   */
  membershipChanged(runtime: RuntimeId, sessionId: string): void
  /** A row in the cross-agent audit log. */
  audit(entry: {
    runtime: RuntimeId
    sessionId: string
    cwd?: string
    kind: 'team/message' | 'team/intent' | 'person/notice'
    decision?: string
  }): void
  log?(message: string, details?: Readonly<Record<string, unknown>>): void
  /**
   * Delivers a message an Agent sent the person to every window, where the
   * person's own notice setting decides whether it lands on that
   * conversation's composer, in the inbox, or nowhere.
   */
  notifyPerson?(notice: PersonNotice): void
  /**
   * A card was finished, by its holder or by the person — told with the card
   * as it stood a moment before, so its holder is still on it. The evidence
   * plane looks at the branch it was finished on. Called after the board is
   * written, never awaited: a finish is never held up by what it observes.
   */
  settled?(room: string, intent: Intent): void
}

/**
 * What a running flow needs from the board, and all it may ask of it.
 *
 * The flow engine is a separate service on purpose: the board is one writer
 * over one file per room, and a second thing mutating cards would be a second
 * writer. So the board *asks* — may this card answer that? — and *tells* —
 * this card finished — and every card a rule opens comes back through
 * `addIntentForFlow`, down the same path a person's card takes.
 *
 * Absent on a desk with no flows, which is the ordinary case: the hook is
 * null and nothing on this plane behaves differently from the day before.
 */
export interface TeamFlows {
  /** Person-card identity from the run's frozen policy; independent of its answer state. */
  personCard?(room: string, intent: Intent): { readonly live: boolean; readonly outcomes: readonly string[] } | null

  /**
   * Why this card may not answer that — or null, which is the answer for
   * every card that belongs to no run. Synchronous, because it decides
   * whether a completion is written at all.
   */
  refuseOutcome(room: string, intent: Intent, outcome: string | null, source?: 'agent'): string | null
  verifyOutcome?(room: string, intent: Intent, outcome: string | null): Promise<string | null> | undefined
  /** A card finished. The engine may open the next round. */
  completed(room: string, intent: Intent): void
  /**
   * Why this seat should stop waiting and end its turn, in a sentence — or
   * null while its run is still going. The one thing that may end a standing
   * order's turn, so it is the flow engine's to say and nobody else's.
   */
  standDown(room: string, runtime: string, sessionId: string): string | null
  /** Whether a Flow has ever run on this board. Its own steps say who works next, so the desk asks nobody there. */
  hasRun?(room: string): boolean
  /** The room was deleted: stop any flow runs in it and release their seats. */
  deleteRoom?(room: string): void
  /**
   * The one conversation a flow bound this card to, or null for a card no
   * run bound — which keeps every older rule, roles included. A bound card
   * whose Seat has not opened yet answers `{ session: null }`: nobody may
   * take it until its own Seat does. Enforced here, where claims are
   * refereed, never in the words of an order.
   */
  bindingOf?(room: string, intent: number): { readonly session: { readonly runtime: string; readonly sessionId: string } | null } | null
  /** Why this board's messaging may not be switched on now — a run started board-only — or null. */
  messagingLocked?(room: string): string | null
  /** Observed predecessor subjects this caller's claimed card may judge; empty when it holds no such card. */
  reviewCandidates?(intent: number, scope: TeamCallScope): Promise<readonly ReviewCandidate[]>
  /** Records a structured review for this caller's claimed card. Throws the refusal; never returns one. */
  recordReview?(input: ReviewInput, scope: TeamCallScope): Promise<EvidenceRecord>
  /** Why this card cannot complete yet — its role declares `produces: review` and none is recorded — or null. */
  refuseCompletion?(room: string, intent: Intent, caller: TeamCallScope): Promise<string | null>
  /** Why this card cannot complete yet — its role's grant can commit and its checkout is still dirty — or null. */
  refuseDirty?(room: string, intent: Intent): Promise<string | null>
  /** `commit_work`: the host commits this card's own work for its Seat — the answer, or null when no flow run bound the card. */
  commitWork?(room: string, intent: Intent, message: string): Promise<string | null>
  /** `run_check`: the host runs one of this card's flow's declared checks in its checkout — the answer, or null when no flow run bound the card. */
  runCheck?(room: string, intent: Intent, name: string | null, commit: string | null): Promise<string | null>
  /**
   * The review rounds on this board still open and blind: several reviewers
   * judging at once, none of whom may read another's card, context or
   * messages until the round closes. Empty for every board without one.
   */
  blindRounds?(room: string): readonly { readonly cards: readonly number[]; readonly holders: readonly { readonly card: number; readonly runtime: string; readonly sessionId: string }[] }[]
  /** Whether a flow run opened this card for a person's step, so what it left is the person's own words. */
  personStep?(room: string, intent: Intent): boolean
}

/**
 * The findings ledger, as the board's verbs reach it: the host's
 * `FindingsPlane`. Absent on a desk with no ledger, where every finding verb
 * refuses. The plane resolves the caller's Seat, card and candidate itself;
 * the board only checks that the caller is a live conversation first, as it
 * does for every verb.
 */
export interface TeamFindings {
  raise(input: unknown, scope: TeamCallScope): Promise<FindingView>
  repair(input: unknown, scope: TeamCallScope): Promise<FindingView>
  decide(input: unknown, scope: TeamCallScope): Promise<FindingView>
  readForSeat(input: unknown, scope: TeamCallScope): Promise<readonly FindingSeatRow[]>
}

/**
 * How a member's turn ended, when it ended without answering.
 *
 * The host classifies — it owns the turn vocabulary and the adapters' error
 * codes — and the room only has to know what to tell people.
 */
export interface TeamTurnFailure {
  readonly cause: TeamNoticeCause
  readonly message: string
}

/** Which conversation an engine verb is on behalf of. */
export interface TeamCallScope {
  readonly runtime?: string
  readonly sessionId?: string
  readonly invocation?: string
  readonly signal?: AbortSignal
}

/**
 * A seat parked inside `await_work` until its board has something for it.
 *
 * Held in memory only: a wait is a tool call in flight, and a process that
 * restarts has no tool call to answer. The seat's order tells it to call
 * again, which is what a restart leaves it doing.
 */
/** One Goal board save not yet settled, and what rides in it. */
interface QueuedSave {
  /** What to put back, newest last, should the save fail. */
  readonly undo: (() => void)[]
  /** Acquisitions are acknowledged individually: a carry can omit one while saving the rest. */
  readonly claims: Map<string, { receipt: CheckoutClaim; undo: CardUndo }>
  rosterOnly: boolean
  settled: boolean
  readonly outcome: Promise<Error | null>
  readonly resolve: (error: Error | null) => void
}

/** A release can write its checkout revision until another claim of this card succeeds. */
interface PendingStop {
  readonly card: number
  superseded: boolean
  readonly writes: Set<Promise<boolean>>
}

/** What one member is told of a finished card. */
interface OwedWords {
  readonly to: CardMember
  readonly text: string
  readonly errand: Errand
}

interface CheckoutClaim {
  room: string
  cwd: string
  keys: Set<string>
  at: number
  saved: Promise<Error | null>
  resolve: (error: Error | null) => void
}

interface CardUndo {
  (): void
  restore(board: Board): void
  readonly changed: readonly Intent[]
  mark(): void
  saving(saved: Promise<void | Error | null> | undefined): void
}

interface Waiter {
  readonly key: string
  readonly board: string
  readonly cardSaves: Set<Promise<Error | null>>
  /**
   * Which cycle this call was, so the wake can name the next one.
   *
   * Every other answer ends "call await_work again with cycle: N", and the
   * wake path said "with the next cycle number" — sending the seat back to a
   * counter it would have to keep itself, which is the exact fragility the
   * number exists to remove.
   */
  readonly cycle: number
  readonly resolve: (answer: string | null) => void
}

/**
 * How long one `await_work` blocks when the caller does not say.
 *
 * Short of every vendor tool timeout that has been measured — Cursor's MCP
 * client gives up at sixty seconds — because this is the value a seat that
 * *forgot* its instruction gets, and the failure to design for is a block
 * nobody can hold rather than one that is shorter than asked. A seat cut off
 * mid-wait sees an error where it expected an answer; a seat answered
 * "nothing yet" simply calls again.
 *
 * A flow's own `wait` is clamped per runtime before it reaches the order
 * (`waitFor` in flow.ts), so this is the floor under a mistake and not the
 * number a seated agent normally uses.
 */
const DEFAULT_WAIT_MS = 50_000
/** And a ceiling, so a flow cannot park a tool call for an afternoon. */
const WAIT_CEILING_MS = 900_000

/** A message waiting for its receiver's turn to end. */
interface PendingDelivery {
  /** The channel entry to update when it lands. */
  readonly entryId: string
  readonly roots: readonly string[]
  readonly envelope: string
  readonly receiver: { readonly runtime: RuntimeId; readonly sessionId: string }
  /**
   * The user posted or released it. Their words carry authority an agent's
   * never do, so board-only mode and inbound policy sweeps leave these alone.
   */
  readonly byUser?: boolean
  readonly from?: TeamSender | null
  /** Set on a message the desk sends about a card: what the turn it starts was for. */
  readonly errand?: Errand
}

/**
 * What a member's running turn was started for, when the desk started it about
 * a card. `round` is what ends a chain of such turns: new work committed in one
 * is that much further along.
 * Null on the person's own press, which starts a chain and is part of none.
 */
interface Errand {
  /** The card it is about, and the reviews whose changes it brings. */
  readonly about?: TeamMessage['about']
  readonly round: number | null
  /** True once the turn would be spent on nothing: the card was taken, given away or finished meanwhile. */
  readonly moot?: () => boolean
  /** Called when the message has arrived. */
  readonly heard?: () => void
}

const senderOfActor = (actor: TeamActor): TeamSender | null =>
  actor.kind === 'agent'
    ? { runtime: actor.runtime, sessionId: actor.sessionId, name: actor.nickname ?? actor.title }
    : null

// The separator is NUL, spelled as an escape so this file stays text to Git
// and every diff tool; neither half of the key can contain it.
/**
 * How long a claim is believed without hearing from its holder.
 *
 * Long, deliberately. The cost of stranding a claim early is an agent losing
 * work it was in the middle of; the cost of stranding it late is a person
 * waiting a while before they can take it back. Only one of those destroys
 * anything, so the number is set where a long turn — a marathon Codex run, a
 * model thinking for twenty minutes — comfortably fits inside it.
 */
const LEASE_MS = 45 * 60 * 1000

/**
 * How long the host waits for a stopped card's checkout to answer with its
 * HEAD before giving up and recording nothing. A few git calls, not a whole
 * turn: bounded well under a round's own patience, so a checkout a stop
 * cannot reach never hangs the round that is waiting on it (issue #1035).
 */
export const STOP_HEAD_TIMEOUT_MS = 10_000

const keyOf = (runtime: string, sessionId: string): SessionKey => sessionKey(runtime, sessionId)

/** The queue itself is process-local. Recover its receipts without replaying them. */
export function recoverTeamMail(entry: TeamEntry): TeamEntry {
  if (entry.kind !== 'message' || entry.state !== 'queued') return entry
  // An older queued row has no evidence of whether its send had started.
  const unconfirmed = entry.deliveryStarted !== false
  return {
    ...entry,
    state: 'refused',
    deliveryStarted: unconfirmed,
    reason: unconfirmed
      ? 'Delivery was not confirmed. Check the receiving conversation before sending again.'
      : 'The desk restarted before the message was delivered.',
  }
}

function mailForDepartingSeat(message: TeamMessage, { runtime, sessionId }: SeatRecord['session']): boolean {
  return (message.to?.runtime === runtime && message.to.sessionId === sessionId) ||
    (message.state === 'held' && message.from.kind === 'agent' && message.from.runtime === runtime && message.from.sessionId === sessionId)
}

/** A card across boards, as `#cardSaves` keys it. */
const cardSaveKey = (room: string, id: number): string => `${room}\u0000${id}`

/**
 * The family a model belongs to, as a person would say it.
 *
 * Deliberately a short list rather than a clever parse: model ids are a
 * vendor's私 business and change shape without warning, and a heuristic that
 * guesses wrong produces a *name*, which is the one kind of output that has to
 * be right. An id nobody here recognises falls back to the agent's own name,
 * where the number suffix still keeps two of them apart.
 */
const MODEL_FAMILIES: readonly (readonly [RegExp, string])[] = [
  [/\bopus\b/i, 'Opus'],
  [/\bsonnet\b/i, 'Sonnet'],
  [/\bhaiku\b/i, 'Haiku'],
  [/\bcodex\b/i, 'Codex'],
  [/\bgemini\b/i, 'Gemini'],
  [/\bgrok\b/i, 'Grok'],
  [/\bcomposer\b/i, 'Composer'],
  [/\bdeepseek\b/i, 'DeepSeek'],
  [/\bgpt\b/i, 'GPT'],
]

const shortModelName = (model: string | null | undefined): string | null => {
  if (!model) return null
  for (const [pattern, name] of MODEL_FAMILIES) if (pattern.test(model)) return name
  return null
}

/**
 * `{{name}}` slots filled from `vars`. A slot with no value is left as it was
 * written: a member reading "Take card {{card}}" knows at once that the
 * hand-out was wrong, where an empty gap would read as a typo in the words.
 */
export const renderTemplate = (template: string, vars: Readonly<Record<string, string>>): string =>
  template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
  )

/**
 * One spelling per area of the tree.
 *
 * Ownership is compared as text, so two spellings of one path are two
 * different regions and the guard simply steps aside: `src/../README.md` and
 * `README.md` could be claimed at the same time by different conversations.
 * Everything is therefore reduced to a workspace-relative, forward-slashed,
 * dot-free form before it is stored or compared.
 *
 * A pattern that escapes the workspace — absolute, or climbing above the root
 * — is not normalised into something harmless; it is rejected, because a
 * claim on `/etc` or `../../other-repo` is not a claim this board can referee
 * and pretending otherwise would be the same silence in a new place.
 */
export const normalisePattern = (pattern: string): string | null => {
  const raw = pattern.trim().replace(/\\/g, '/')
  if (raw === '') return null
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) return null
  const out: string[] = []
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      // Above the root is out of the board's jurisdiction; inside it, the
      // segment simply cancels the one before.
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.length === 0 ? null : out.join('/')
}

interface PatternLead {
  raw: string
  lead: string
  isGlob: boolean
}

/**
 * The fixed lead of a path pattern — everything before the first glob
 * character. Two claims conflict when either lead contains the other, which
 * is deliberately coarser than real glob intersection: the board's job is to
 * stop two agents editing one area, and a rule an agent can predict beats a
 * clever one it cannot.
 */
const leadOf = (pattern: string): PatternLead => {
  const norm = pattern.replace(/^\.\//, '')
  const glob = norm.search(/[*?[]/)
  if (glob === -1) {
    const lead = norm.replace(/\/+$/, '')
    return { raw: lead, lead, isGlob: false }
  }
  const raw = norm.slice(0, glob)
  const lead = raw.replace(/\/+$/, '')
  return { raw, lead, isGlob: true }
}

/*
 * Compared case-folded. On a case-insensitive volume — the default on macOS
 * and Windows — `src/UI` and `src/ui` are one folder, and reading them as two
 * would let two claims own it at once. Folding can only ever find more
 * overlap, never less, which is the safe side for a rule that keeps agents
 * apart.
 */
export const overlaps = (a: string, b: string): boolean => {
  const first = leadOf(a.toLowerCase())
  const second = leadOf(b.toLowerCase())
  if (first.lead === '' || second.lead === '') return true
  if (first.lead === second.lead) return true
  if (first.lead.startsWith(`${second.lead}/`) || second.lead.startsWith(`${first.lead}/`)) return true
  if (first.isGlob && second.lead.startsWith(first.raw)) return true
  if (second.isGlob && first.lead.startsWith(second.raw)) return true
  return false
}

/** The most lists a split may name, and the most paths in one list: a round is at most 32 cards. */
const SPLIT_LIMIT = 32

/**
 * A split of files as an agent agreed it — one list of path patterns per card
 * of a later round — made canonical, or the sentence saying why the board
 * could not hold anyone to it. Every list must name a path inside the
 * workspace, and no two lists may overlap: two cards whose paths overlap
 * could never both be claimed, so a split that overlaps splits nothing.
 */
export const readSplit = (split: readonly (readonly string[])[]): { readonly lists: readonly (readonly string[])[] } | { readonly refused: string } => {
  if (!Array.isArray(split) || split.length === 0) return { refused: 'the split names no lists of paths' }
  if (split.length > SPLIT_LIMIT) return { refused: `the split names ${split.length} lists, and a round has at most ${SPLIT_LIMIT} cards` }
  const lists: string[][] = []
  for (const [index, list] of split.entries()) {
    const raw = Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string' && one.trim() !== '') : []
    if (raw.length === 0) return { refused: `list ${index + 1} of the split names no paths` }
    if (raw.length > SPLIT_LIMIT || raw.some((one) => one.length > 500)) return { refused: `list ${index + 1} of the split is too long` }
    const outside = raw.filter((one) => normalisePattern(one) === null)
    if (outside.length > 0) return { refused: `${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside this workspace` }
    lists.push([...new Set(raw.map((one) => normalisePattern(one)!))])
  }
  for (let first = 0; first < lists.length; first += 1) {
    for (let second = first + 1; second < lists.length; second += 1) {
      if (lists[first]!.some((a) => lists[second]!.some((b) => overlaps(a, b)))) {
        return { refused: `list ${first + 1} (${lists[first]!.join(', ')}) and list ${second + 1} (${lists[second]!.join(', ')}) overlap, so those two cards could never both be claimed` }
      }
    }
  }
  return { lists }
}

/**
 * How long ago, as a phrase that already reads as a time — never a bare number.
 *
 * The callers used to append " ago" themselves, which turned the under-a-minute
 * case into "just now ago". Owning the whole phrase here is what keeps the two
 * spellings from drifting apart again.
 */
const ago = (since: number): string => {
  const m = Math.max(0, Math.round((Date.now() - since) / 60_000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''} ago`
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * The sentence a refused, unattributable call gets. Written once: refusing
 * is the rule §25.3 exists for — an unattributed claim or message is worse
 * than none.
 */
/**
 * Two refusals, because there are two causes and they need different actions.
 *
 * They used to share one sentence, and the sentence gave the advice that fits
 * only one of them. A live run cost an hour to that: an agent whose calls carry
 * no caller token tried twice, was told both times to "try again from a normal
 * turn", and trying again from a normal turn is exactly what had just failed.
 * Nothing on screen said the door was locked; the only way to find out was for
 * an agent to walk into it.
 *
 * `UNATTRIBUTED` is permanent for that runtime and the fix is not the agent's.
 * `NOT_LIVE` is transient and the agent can fix it by taking a turn.
 */
const UNATTRIBUTED =
  'This call carries no caller token, so the board cannot tell which conversation is asking — and it records who asked for everything it stores. This will not change by retrying: it is how this agent is connected, not what you did. The desk shows it on the member row, with what would fix it.'

const NOT_LIVE =
  'This conversation is not attached to its agent, so it is not on the board yet. It joins when it takes a turn.'

/** How much a message to the person may say, and how often one conversation may send one. */
const PERSON_NOTICE_TITLE = 120
const PERSON_NOTICE_BODY = 600
const PERSON_NOTICE_TASK = 2000
const PERSON_NOTICE_LIMIT = 5
const PERSON_NOTICE_WINDOW_MS = 10 * 60_000

/** The last segment of a path — a room's name when nobody gave it one. */
const folderOf = (root: string): string =>
  root.split('/').filter((one) => one !== '').pop() ?? 'Room'

/** Best available activity time for a board written before `updatedAt` existed. */
const lastStoredActivity = (raw: StoredBoard): number => {
  if (raw.updatedAt !== undefined) return raw.updatedAt
  return Math.max(
    0,
    ...(raw.intents ?? []).map((intent) => intent.updatedAt ?? intent.createdAt ?? 0),
    ...(raw.channel ?? []).map((entry) => entry.at ?? 0),
    ...(raw.plans ?? []).flatMap((plan) => [plan.createdAt ?? 0, plan.wrappedAt ?? 0]),
    ...Object.values(raw.roster ?? {}).map((member) => member.at ?? 0),
  )
}

/**
 * Whether one folder strictly contains another. Trailing slashes are trimmed
 * so `/repo` and `/repo/` are one folder, and the separator is required so
 * `/repo` does not enclose `/repo-fork`.
 */
const encloses = (outer: string, inner: string): boolean => {
  const above = outer.replace(/\/+$/, '')
  const below = inner.replace(/\/+$/, '')
  return above !== below && below.startsWith(`${above}/`)
}

const NOT_ON_TEAM =
  'This conversation is not on a Team. Continue without the board, or ask to join a Team.'

/**
 * What the person can change about how a team works.
 *
 * Every one of these is a switch on a behaviour that a live run showed was
 * not obviously right for everybody — not a knob for its own sake. The
 * defaults are the behaviour as it shipped, except `answersInRoom`, which is
 * on because a room where the answers are invisible reads as a room where
 * nobody answered.
 */
export interface TeamSettings {
  /**
   * Show a woken conversation's answer in the channel. Never sends it: see
   * `'shown'` in the protocol for why the room is a mirror and not a wire.
   */
  readonly answersInRoom: boolean
  /**
   * Write a refused row when board-only stops a message. Without it the
   * sender is told it was muted and the user sees nothing at all, which is
   * the one place this surface implies something about the traffic.
   */
  readonly recordMutedAttempts: boolean
  /** How a conversation treats inbound messages until told otherwise. */
  readonly inboundDefault: TeamInbound
  /** Sends allowed per sender→receiver pair per minute. */
  readonly rateLimit: number
  /** The longest message one agent may send another. */
  readonly messageChars: number
}

export const DEFAULT_TEAM_SETTINGS: TeamSettings = {
  answersInRoom: true,
  recordMutedAttempts: true,
  inboundDefault: 'accept',
  rateLimit: RATE_LIMIT,
  messageChars: MESSAGE_CHAR_LIMIT,
}

/** A checkout as a card names it, without saying where it is. */
const checkoutName = (path: string): string => createHash('sha256').update(canonicalPath(path)).digest('hex').slice(0, 16)

/**
 * A card's commit with what its claim left uncommitted, which a review of the
 * commit does not read. `before` is what earlier stops left, one mark a
 * checkout: each stands until its checkout is found with nothing uncommitted at
 * all, so that another checkout, or letting the card go and taking it again,
 * does not lose it. `unread` where the leftovers cannot be told: Git did not answer, or the
 * claim kept no list to hold them against. A port that says nothing of the
 * checkout says nothing here.
 */
const stoppedWith = (committed: CardCommit, before: CardCommit['left'], atClaim: readonly string[] | null | undefined,
  read: { readonly dirtyPaths?: readonly string[] | null; readonly gonePaths?: readonly string[] | null; readonly checkoutRoot?: string },
  cwd: string): CardCommit => {
  const here = checkoutName(read.checkoutRoot ?? cwd)
  const dirty = read.dirtyPaths
  const nothing = dirty?.length === 0
  const found: NonNullable<CardCommit['left']>[number] | undefined = dirty === null || (!!dirty?.length && !atClaim) ? { in: here, unread: true }
    : dirty && atClaim && pathsAddedSince(dirty, atClaim, read.gonePaths).length > 0 ? { in: here } : undefined
  const kept = (before ?? []).filter((mark) => !(nothing && mark.in === here))
  // One mark for this checkout: leftovers that were seen are not forgotten for ones that could not be read.
  const mine = kept.find((mark) => mark.in === here)
  const left = found ? [...kept.filter((mark) => mark.in !== here), mine && !mine.unread ? mine : found] : kept
  const { left: _left, clean: _clean, ...commit } = committed
  return { ...commit, ...(left.length > 0 ? { left } : {}), ...(nothing ? { clean: here } : {}) }
}

/**
 * A card list as a renderer may see it: every claim's `dirtyPaths` gone.
 *
 * `IntentClaim.dirtyPaths` exists only so `FlowExecutions.refuseDirty` can
 * diff a checkout's dirt now against a shared checkout's dirt at claim time —
 * a shared checkout's own file names (a `.env`, anything else `git status`
 * would name), never anything a person opening a board has a use for. This
 * is the one seam between what a claim stores (kept, so it survives a
 * restart) and what leaves the host: `Team`'s own projection (`#stateOf`)
 * and `GoalPlane.view`'s board both run their card list through this before
 * either becomes a wire result.
 */
export const cardsForWire = (intents: readonly Intent[]): readonly Intent[] =>
  intents.map((intent) => {
    const { previousClaim: _previousClaim, finishedBeside: _finishedBeside, handOn: _handOn, began: _began, holders: _holders, ...publicIntent } = intent
    if (!intent.claim) return publicIntent
    const { dirtyPaths: _dirtyPaths, cwd: _cwd, checkoutMark: _checkoutMark, ...claim } = intent.claim
    return { ...publicIntent, claim }
  })

export const personAdditionWords = (intent: Intent): string | null =>
  intent.personAdditions ? `${PERSON_ADDITIONS_LABEL}\n${intent.personAdditions}` : null

/**
 * What a member asked, when the person's answer to it was no: the words a
 * Team's record keeps (`Team.recordDeclined`). Null for anything that is not
 * a refusal — an approval, a question answered, a turn cancelled — which
 * leaves its own trace elsewhere. A command is named by its program and job
 * only, never its arguments, where a secret would be.
 */
export const declinedRequest = (approval: Approval | undefined, decision: ApprovalDecision): string | null => {
  if (!approval || decision.type !== 'option' || !('options' in approval)) return null
  if (approval.options.find((option) => option.id === decision.optionId)?.intent !== 'deny') return null
  if (approval.type === 'command') return approval.kind === 'stdin' ? 'to type into a running command' : `to run ${commandTitle(approval.command)}`
  if (approval.type === 'fileChange') return `to change ${approval.changes.length === 1 ? '1 file' : `${approval.changes.length} files`}`
  return scrub(approval.summary, 200) || null
}

export class Team {
  #userActor(): Extract<TeamActor, { kind: 'user' }> {
    return { kind: 'user', ...roomUserIdentity(this.#port.userActor?.()) }
  }

  readonly #dir: string
  readonly #port: TeamPort
  #settings: TeamSettings = DEFAULT_TEAM_SETTINGS
  /** Resolved once per recorded root; null remembers a root that is gone or unchanged. */
  #realRoots = new Map<string, string | null>()
  /** The flow engine, when the host has one. Null on every desk running no flows. */
  #flows: TeamFlows | null = null
  #findings: TeamFindings | null = null
  /**
   * Who is owed an answer: a receiver whose current turn was started by a
   * delivery, and the conversation that asked. Cleared when the turn ends,
   * whether or not there was anything to show.
   */
  readonly #owed = new Map<string, { asker: TeamActor; roots: readonly string[] }>()
  readonly #boards = new Map<string, Board>()
  /** Stop captures started but not yet landed, by room: `awaitStops` drains these before a round continues. */
  readonly #stopping = new Map<string, Map<Promise<void>, PendingStop>>()
  /** Per-conversation inbound control; sparse — absent means accept. */
  #inbound = new Map<string, TeamInbound>()
  readonly #pending = new Map<string, PendingDelivery[]>()
  /** An admitted send can receive its durable disposition from a Seat release before its ordinary board write runs. */
  readonly #sendingMail = new Map<string, {
    pending: TeamMessage
    follow: (release: Promise<Error | null>, disposition: TeamMessage) => void
  }>()
  /** Stopped recipients whose queued mail has been cleared and is being recorded as refused. */
  readonly #mailRefusals = new Map<string, Promise<Error | null>>()
  /** Send timestamps per sender→receiver pair, for the rate limit. */
  readonly #recent = new Map<string, number[]>()
  /** Last text per pair, for repeat suppression. */
  readonly #lastText = new Map<string, { text: string; at: number }>()
  /** Receivers with a delivery in flight — the second nudge for one turn end waits its turn. */
  readonly #draining = new Set<string>()
  /** What each member's running turn was started for, when the desk started it. See `Errand`. */
  readonly #errands = new Map<string, Errand>()
  /** Messages about finished cards, one at a time for each receiver. */
  readonly #telling = new Map<string, Promise<void>>()
  /** Whether each Seat is there to review. A Seat's Agent never changes, so it is read once. */
  readonly #reviewers = new Map<string, Promise<boolean>>()
  /** Held entries being released right now; a second click is refused, not doubled. */
  readonly #releasing = new Set<string>()
  /**
   * Conversations denied an approval in their current turn. Their outbound
   * messages are held for the user until the turn ends: an agent denied an
   * action must not quietly ask a more permissive peer to do it —
   * docs/multi-agent.md safety rule 2, at the grain the host can enforce.
   */
  readonly #deniedInTurn = new Set<string>()
  readonly #deletedMembers = new Map<string, string>()
  #waiters = new Set<Waiter>()
  readonly #memberWaits = new Map<string, MemberWaits>()
  readonly #departingSeats = new Map<string, Map<string, { seat: SeatRecord; saved: Promise<Error | null> }>>()
  readonly #waitingInvocations = new Set<string>()
  #writes: Promise<void> = Promise.resolve()
  /** A competing claim can land before the former board saves its discarded baseline. */
  #discardedWork = new Map<string, number>()
  /** A contender's snapshot can carry these retirements only while it contains the matching claim. */
  readonly #claimRetirements = new Map<string, CheckoutClaim>()
  readonly #localRetirements = new Map<string, CheckoutRetirements>()
  /** Live checkout holders a refused Team or Goal write could restore. */
  readonly #pendingHolders = new Set<{ room: string; id: number; cwd: string }>()
  /** Immutable copies that differ only by retirement of retained checkout ownership share a version. */
  readonly #retainedVersions = new WeakMap<Intent, symbol>()
  /*
   * A Goal board's save that has not begun yet, by board. A Goal board has one
   * writer — this engine's copy — and its save is built when it runs, from
   * the board as it is then, so every change made before it begins joins it:
   * a burst is one write, and nothing is ever saved older than it is shown.
   */
  readonly #queuedSave = new Map<string, QueuedSave>()
  /** A pending card change, until its save lands or its card and channel signals are restored. */
  readonly #cardSaves = new Map<string, { board: Board; before: Intent; saved: Promise<Error | null>; recheckTrim?: boolean }>()
  /** Keep earlier activity available for rollback until a card's new signals are accepted. */
  readonly #provisionalSignals = new WeakSet<TeamEntry>()
  /** Boards held against every change, by board, with why: see `holdBoard`. */
  readonly #holds = new Map<string, string>()
  /** Latest content per file; a burst of mutations becomes one write. */
  readonly #queuedContent = new Map<string, string | null>()
  readonly #queuedFiles = new Set<string>()
  /**
   * The last persistence failure, in a sentence — surfaced on every board's
   * state until a write succeeds again. `null` is the healthy state.
   */
  #problem: string | null = null
  #entryCounter = 0
  /** What launch will spend re-resolving stored roots. See `#migrateRoots`. */
  readonly #migrationBudgetMs: number

  /**
   * `migrationBudgetMs` is what launch will spend re-resolving stored roots;
   * it exists as an option so a test can prove the deadline without sitting
   * through it, the way `Host` already takes its start and refresh deadlines.
   */
  constructor(dir: string, port: TeamPort, options: { migrationBudgetMs?: number } = {}) {
    this.#dir = dir
    this.#port = port
    this.#migrationBudgetMs = options.migrationBudgetMs ?? MIGRATION_BUDGET_MS
  }

  /**
   * The plugin's configuration, applied whole. Partial and malformed values
   * fall back to the default rather than to nothing: a settings page that can
   * put the engine in a state with no rate limit is a settings page that can
   * spend the user's tokens.
   */
  /**
   * Hands the board the flow engine, once, at start-up.
   *
   * Not a constructor argument because the two are mutually referential —
   * the engine opens cards through this board — and the cycle is easier to
   * read broken here than threaded through both constructors.
   */
  /** The findings ledger's writer. Replaced, never doubled: a restart attaches the new one. */
  attachFindings(findings: TeamFindings | null): void {
    this.#findings = findings
  }

  attachFlows(flows: TeamFlows): void {
    this.#flows = flows
  }

  configure(next: Partial<TeamSettings>): void {
    const inboundBefore = this.#settings.inboundDefault
    this.#settings = {
      answersInRoom: next.answersInRoom ?? DEFAULT_TEAM_SETTINGS.answersInRoom,
      recordMutedAttempts:
        next.recordMutedAttempts ?? DEFAULT_TEAM_SETTINGS.recordMutedAttempts,
      inboundDefault:
        next.inboundDefault === 'hold' || next.inboundDefault === 'refuse'
          ? next.inboundDefault
          : 'accept',
      rateLimit:
        typeof next.rateLimit === 'number' && next.rateLimit >= 1 && next.rateLimit <= 60
          ? Math.floor(next.rateLimit)
          : DEFAULT_TEAM_SETTINGS.rateLimit,
      messageChars:
        typeof next.messageChars === 'number' &&
        next.messageChars >= 200 &&
        next.messageChars <= 200_000
          ? Math.floor(next.messageChars)
          : DEFAULT_TEAM_SETTINGS.messageChars,
    }
    // The default is the mode of every member without one of its own.
    if (this.#settings.inboundDefault !== inboundBefore) this.#pushStates(null)
  }

  /** What the engine is currently set to — the settings page reads this. */
  settings(): TeamSettings {
    return this.#settings
  }

  /** Waits out the write chain — a disposer's courtesy, and the tests'. */
  async flush(): Promise<void> {
    await this.#writes
  }

  /** Recovery can replay staged assignments before it installs any working boards. */
  async loadCheckoutJournal(): Promise<void> {
    const discardedFile = join(this.#dir, 'discarded-work')
    try {
      const discarded: unknown = JSON.parse(await readFile(discardedFile, 'utf8'))
      if (!validCheckoutRetirements(discarded)) throw new Error('Invalid discarded ownership records')
      for (const [key, at] of discarded) this.#discardedWork.set(key, at)
    } catch (error) {
      if (!NOTHING_YET.has(errnoOf(error))) {
        throw new Error(`The discarded ownership records could not be read (${discardedFile}): ${errorText(error)}. Fix that file before opening the desk again.`, { cause: error })
      }
    }
  }

  /**
   * Reads every persisted board, so a fresh window can be handed them all.
   *
   * A folder that will not open is raised, never read as a desk with no rooms.
   * Nothing on such a desk could say otherwise — the team hangs its problems
   * on a room — and the rest of the desk would act on it: the flow engine
   * stops every running run whose room it cannot find, on disk. The host
   * lets this refuse the launch; see `Host.start`.
   */
  async load({ journalLoaded = false } = {}): Promise<void> {
    if (!journalLoaded) await this.loadCheckoutJournal()
    let names: string[]
    try {
      names = await readdir(this.#dir)
    } catch (error) {
      if (NOTHING_YET.has(errnoOf(error))) return
      throw new Error(
        `The rooms this desk keeps could not be read — ${errorText(error)}. Opening without them would stop every flow running in one, so HarnessDesk will not. Fix that folder, or move it aside to start with no rooms, then open HarnessDesk again.`,
        { cause: error },
      )
    }
    /* Every board's root as the file recorded it, keyed by id, for the
       migration pass below. Collected rather than resolved inline: the read
       loop stays pure file I/O, and the git the resolver runs happens once,
       concurrently and on a clock, rather than once per board in series. */
    const recordedRoots = new Map<string, string>()
    for (const name of names) {
      if (!name.endsWith('.json') || name === 'inbound.json') continue
      try {
        const raw = JSON.parse(await readFile(join(this.#dir, name), 'utf8')) as StoredBoard
        /* A file written when a project had exactly one board is named after
           the folder; one written since is named after the room. Either way it
           becomes a room — the old ones keep the folder's name and take as
           members everyone the board had already met, which is what
           `nicknames` records. Nothing is lost and nothing has to be
           reassigned by hand. */
        const stored = decodeURIComponent(name.slice(0, -'.json'.length))
        const recorded = raw.root ?? stored
        const id = raw.id ?? stored
        if (raw.retiredWork !== undefined) {
          if (!validCheckoutRetirements(raw.retiredWork)) throw new Error('Invalid discarded ownership records')
          this.restoreCheckoutRetirements(id, raw.retiredWork)
        }
        recordedRoots.set(id, recorded)
        this.#boards.set(id, {
          id,
          /* Named after the folder as it was *recorded*, not as the
             resolver spells it today. A room from that era has no name of its
             own — the folder is the name the person saw — and moving the root
             must not quietly rename their room. */
          name: raw.name ?? folderOf(recorded),
          updatedAt: lastStoredActivity(raw),
          members: [...(raw.members ?? Object.keys(raw.nicknames ?? {}))] as SessionKey[],
          root: recorded,
          ...(raw.cwd && raw.cwd !== recorded ? { cwd: raw.cwd } : {}),
          nextIntent: raw.nextIntent,
          nextPlan: raw.nextPlan ?? 1,
          plans: [...(raw.plans ?? [])],
          messaging: raw.messaging,
          nicknames: { ...(raw.nicknames ?? {}) },
          roles: { ...(raw.roles ?? {}) },
          roster: { ...(raw.roster ?? {}) },
          intents: (raw.intents ?? []).map((intent: Intent) => ({
            ...intent,
            files: Array.isArray(intent.files) ? intent.files : [],
            dependsOn: Array.isArray(intent.dependsOn) ? intent.dependsOn : [],
          })),
          channel: raw.channel.map(recoverTeamMail),
        })
      } catch (error) {
        // An unreadable board must not read as an empty one that the next
        // mutation quietly overwrites. Set it aside under a name that says
        // what happened, and say so on the surface.
        const aside = `${name}.unreadable-${Date.now()}`
        try {
          await rename(join(this.#dir, name), join(this.#dir, aside))
        } catch {
          // If even the rename fails the original is still on disk.
        }
        this.#problem = `A stored board could not be read (${errorText(error)}). The file was set aside as ${aside}; the board starts empty.`
      }
    }
    await this.#migrateRoots(recordedRoots)
    const inbound = join(this.#dir, 'inbound.json')
    try {
      const raw = JSON.parse(await readFile(inbound, 'utf8')) as Record<string, TeamInbound>
      this.#inbound = new Map(Object.entries(raw))
    } catch (error) {
      // No file is no conversation with a mode of its own: each takes the default.
      if (NOTHING_YET.has(errnoOf(error))) return
      /* Anything else is raised, a parse failure included. The file is written
         whole from memory (`#persistInbound`), so reading it as absent would
         put every conversation set to refuse or hold on the default at once,
         and the next change anybody made would write that over what was
         stored. The path is named here because a read's own message does not
         carry one. */
      throw new Error(
        `The inbound settings in ${inbound} could not be read — ${errorText(error)}. Opening without them would put every conversation on the default for messages from other agents, and the next change would overwrite them. Fix that file, or move it aside to start from the default, then open HarnessDesk again.`,
        { cause: error },
      )
    }
  }

  /**
   * Puts every stored root back through the resolver that keys rooms today,
   * and writes back the ones that moved.
   *
   * `root` is the string that decides which project a room is drawn in and
   * which conversations may join it — `roomsFor` filters on it and `joinRoom`
   * compares it against what the host resolves for the joining conversation's
   * folder. So a change to how the host resolves a folder is a change to what
   * that string has to be, and boards written under the old rule would
   * otherwise be left keyed by a path the resolver no longer produces: a
   * submodule or `--separate-git-dir` checkout that used to resolve to
   * whatever workspace was open. A room in a folder of its own, drawn beside
   * its own conversations and refusing them.
   *
   * Concurrently and on a clock, because this is on the path `Host.start()`
   * awaits and the resolver shells out to git. Serially, a desk with rooms in
   * five projects paid five probes before its window could open, and one repo
   * on a disconnected volume would have held the whole app on git's own
   * 30-second timeout. Neither is a thing a person should ever wait for: the
   * budget below is what launch will spend, and whatever has not answered by
   * then keeps its recorded root and is migrated at the next launch instead.
   * That is safe precisely because the pass is idempotent — a root already
   * corrected resolves to itself.
   */
  async #migrateRoots(recorded: ReadonlyMap<string, string>): Promise<void> {
    if (recorded.size === 0) return
    let expired = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<void>((resolve) => {
      // Deliberately not `unref`'d: an unref'd timer cannot fire once the
      // promise it races is the only work left, which is exactly when the
      // deadline is needed. `clearTimeout` below is what keeps it from
      // holding the process open.
      timer = setTimeout(() => {
        expired = true
        resolve()
      }, this.#migrationBudgetMs)
    })
    const work = Promise.all(
      [...recorded].map(async ([id, was]) => {
        const now = await this.#reroot(was)
        if (expired || now === was) return
        const board = this.#boards.get(id)
        // Only if nothing has touched it in the meantime: a late answer must
        // never overwrite a root the running app has since decided on.
        if (!board || board.root !== was) return
        /* `Board.root` is readonly on purpose — a room's project is fixed for
           the life of the board, and this migration is the one exception, so
           it alone writes the field, through a cast no other call site has.
           Onto the board already held, never a copy swapped in: a verb holds
           its board across its own awaits — `post` across a send — and one
           that finished on a copy nobody reads any more lost what it wrote,
           as `installProjection` once did. */
        ;(board as { root: string }).root = now
        /* Written back through `#commit` like every other change — the same
           serialised write chain, and the same push, which is a no-op with no
           window connected — so the correction is made once rather than on
           every launch, and the file says what the room in memory says. */
        this.#commit(board)
      }),
    ).catch(() => undefined)
    try {
      await Promise.race([work, deadline])
    } finally {
      expired = true
      clearTimeout(timer)
    }
  }

  /**
   * One stored root, re-resolved — or kept, which is the answer more often
   * than not.
   *
   * A root the resolver has nothing to say about — the folder has since been
   * deleted, which is true of every scratch room a demo ever made — is kept
   * exactly as recorded, and so is one whose resolution throws. A room never
   * loses the only note of where it was.
   *
   * And it is never moved *up*. A board keyed by a folder that contains its
   * project is the one case the recorded root cannot settle: it names the
   * parent, nothing on disk says which repository underneath it the room was
   * for, and members are session keys rather than folders. Resolving that
   * parent is worse than useless — if the parent is itself inside some other
   * repository (a `git init` over `~/code`, a dotfiles repo above the
   * checkouts) the resolver answers with *that*, and the board would be
   * silently re-keyed to a project it has no relationship to, with the
   * recorded root overwritten. Measured, not supposed: a folder `outer/work`
   * holding a repository `outer/work/repo` resolves to `outer`. Since the
   * correct answer for such a board is always *below* the recorded root and
   * the resolver can only ever answer at or above it, an answer that encloses
   * what was recorded is by construction not the room's project, and the
   * board stays where it was found.
   */
  async #reroot(recorded: string): Promise<string> {
    let resolved: string | null
    try {
      resolved = await this.#port.rootOf(recorded)
    } catch {
      return recorded
    }
    if (resolved === null || encloses(resolved, recorded)) return recorded
    return resolved
  }

  /**
   * Every room, for the connect-time replay.
   *
   * This used to skip a board with nothing on it, which was right when a board
   * appeared by itself for any folder somebody opened — replaying those would
   * have been a list of empty surfaces nobody made. A room is made and named
   * by a person now, so *existing* is the whole of what it has to prove. With
   * the filter still here, a room created and not yet used was on disk and in
   * `roomsFor`, and simply vanished from the tree at the next launch.
   */
  states(source: 'working' | 'committed' = 'working'): TeamState[] {
    return withCanonicalPaths(() => [...this.#boards.values()].map((board) => this.#wireStateOf(board, source)))
  }

  hasRoom(id: string): boolean {
    return this.#boards.has(id)
  }

  /** Compatibility rooms also keep conversations without a Goal Seat in the session index. */
  membersOf(room: string): readonly SessionKey[] | undefined {
    return this.#boards.get(room)?.members
  }

  /** Only the Team owns live roles, display names, plans and inbound policy.
   * The supplied Goal board carries the durable cards and channel, even while a save is pending. */
  presentGoalBoard(committed: TeamState): TeamState {
    const live = this.#boards.get(committed.id)
    if (!live) return committed
    const roles = Object.fromEntries(committed.members.flatMap(key => {
      const role = committed.roles?.[key] ?? live.roles[key]
      return role === undefined ? [] : [[key, role]]
    }))
    return this.#withPaths({
      ...committed, roles, nicknames: { ...live.nicknames }, plans: [...live.plans],
      inbound: Object.fromEntries(committed.members.map(key => [key, this.#inbound.get(key) ?? this.#settings.inboundDefault])),
      problem: this.#problem ?? committed.problem,
    })
  }

  stateFor(id: string, source: 'working' | 'committed' = 'working'): TeamState {
    const board = this.#boards.get(id)
    return board
      ? this.#wireStateOf(board, source)
      : {
          id,
          name: '',
          updatedAt: 0,
          root: '',
          members: [],
          intents: [],
          channel: [],
          messaging: true,
          problem: this.#problem,
        }
  }

  /**
   * A card's own dirty-paths snapshot, straight off the stored claim, or what
   * a finished card kept of it (`Intent.finishedBeside`) — never through
   * `stateFor`, which strips it (`cardsForWire`) before a board becomes a
   * wire result. Its callers diff a checkout's dirt now against dirt at claim
   * time: a finish, a commit, a review and a recorded repair. `undefined` for a claim
   * written before this existed, exactly as `stateFor` would have answered
   * for the same card before this method existed.
   */
  dirtyPathsOf(room: string, card: number): readonly string[] | null | undefined {
    const found = this.#boards.get(room)?.intents.find((intent) => intent.id === card)
    return found?.claim ? found.claim.dirtyPaths : found?.finishedBeside
  }

  /** The same, also for a card its agent has let go of unfinished. Only for what is said of it. */
  dirtyPathsBefore(room: string, card: number): readonly string[] | null | undefined {
    return this.dirtyPathsOf(room, card) ?? this.#boards.get(room)?.intents.find((intent) => intent.id === card)?.previousClaim?.dirtyPaths
  }

  /** Whether an agent has ever held this card: also after it let go, and after another card's claim took over the checkout it held. */
  everClaimed(room: string, card: number): boolean {
    const found = this.#boards.get(room)?.intents.find((intent) => intent.id === card)
    return !!found && (!!found.claim || found.previousClaim !== undefined)
  }

  /** Historical display data copied into a Goal document; never a membership source. */
  legacyFor(id: string): {
    plans: readonly Plan[]
    nicknames: Readonly<Record<string, string>>
    roles: Readonly<Record<string, string>>
    roster: Readonly<Record<string, RememberedMember>>
  } {
    const board = this.#boardById(id)
    return {
      plans: [...board.plans],
      nicknames: { ...board.nicknames },
      roles: { ...board.roles },
      roster: { ...board.roster },
    }
  }

  /**
   * Install the host's durable Goal projection without writing a second
   * membership source.
   *
   * A Goal board this engine already holds is this engine's to write: its
   * cards and its channel stay this engine's copy, which is never behind the
   * document — the document is only ever written from it, and a save still on
   * its way is newer than what the document says. Everything else about the
   * Goal is the document's. Once the Goal is `final` — wrapped, or brought by
   * a backup — nothing will write the board again, and the document's cards
   * are the last word.
   */
  installProjection(
    state: TeamState,
    remembered?: Readonly<Record<string, RememberedMember>>,
    options: { readonly final?: boolean } = {},
  ): void {
    const previous = this.#boards.get(state.id)
    if (options.final) {
      for (const stop of this.#stopping.get(state.id)?.values() ?? []) stop.superseded = true
    }
    if (previous && this.#port.mutate && !options.final) {
      state = { ...state, intents: previous.intents, channel: previous.channel }
    }
    /* A Seat's role is the document's word; a Seat opened without one (every
       Goal Seat a legacy flow seats) says nothing, and a role this engine gave
       such a member (`setRole`) stays — a read-back used to wipe it, and the
       legacy flow's role-matched cards then had nobody to go to. Only for
       members still here, and never onto a board that is final. */
    const members = new Set<string>(state.members)
    const kept = previous && !options.final
      ? Object.fromEntries(Object.entries(previous.roles).filter(([key]) => members.has(key)))
      : {}
    const next: Board = {
      id: state.id,
      name: state.name,
      updatedAt: state.updatedAt,
      members: [...state.members],
      root: state.root,
      ...(state.cwd && state.cwd !== state.root ? { cwd: state.cwd } : {}),
      nextIntent: Math.max(1, ...state.intents.map((intent) => intent.id + 1)),
      nextPlan: Math.max(1, ...(state.plans ?? []).map((plan) => plan.id + 1)),
      plans: [...(state.plans ?? [])],
      messaging: state.messaging,
      nicknames: { ...(state.nicknames ?? previous?.nicknames ?? {}) },
      roles: { ...kept, ...(state.roles ?? {}) },
      roster: { ...(remembered ?? previous?.roster ?? {}) },
      intents: [...state.intents],
      channel: [...state.channel],
    }
    if (!previous) {
      this.#boards.set(state.id, next)
      return
    }
    /* Onto the board already held, never a new one in its place. A verb holds
       its board across its own awaits — `complete` waits on its flow's review
       check between reading the card and writing it — and a Goal read back
       in that gap (a Seat opening on the same Goal refreshes it) used to swap
       a fresh object into `#boards`. The verb then finished on the copy
       nobody reads: the agent was told "Completed", the save wrote the fresh
       copy with the card still claimed, and the run waited on it for good. */
    if (next.cwd === undefined) delete previous.cwd
    Object.assign(previous, next)
  }

  inboundFor(runtime: string, sessionId: string): TeamInbound {
    return this.#inbound.get(keyOf(runtime, sessionId)) ?? this.#settings.inboundDefault
  }

  /**
   * Who a post can reach on this board, for the room's roster and its
   * recipient picker. The renderer must not guess this from folder prefixes —
   * a worktree's conversation belongs to the workspace its checkout hangs off,
   * which only the host's resolution knows.
   *
   * Every member, whether or not the desk has it open: `here` says which is
   * which, and the surface draws the difference. See `#membersOf`.
   */
  async peersFor(id: string): Promise<TeamPeerInfo[]> {
    const board = this.#board(id)
    if (!board) return []
    const peers = this.#membersOf(board, this.#port.peers())
    const info = peers.map((peer) => ({
      runtime: peer.runtime,
      sessionId: peer.sessionId,
      title: peer.title,
      agent: peer.agent,
      busy: peer.busy,
      nickname: this.#nameOn(board, peer),
      model: cleanModel(peer.model),
      /* Evidence from *this* run, so a member nobody has opened yet has none
         either way — which is why the surface only draws the doubt for a
         member that is here. */
      usedBoard: this.#used.has(keyOf(peer.runtime, peer.sessionId)),
      here: peer.here,
      /* The board's default until this conversation was given one of its
         own, which is what `inboundFor` resolves — so the roster reports the
         mode that will actually be applied rather than only the override. */
      inbound: this.inboundFor(peer.runtime, peer.sessionId),
    }))
    this.#saveRoster(board)
    return info
  }

  // ---------------------------------------------------------- the user's half

  /** The user adds work. `by` on the signal says so. */
  addIntentAsUser(
    id: string,
    args: {
      title: string
      detail?: string
      files?: readonly string[]
      dependsOn?: readonly number[]
      plan?: number
    },
  ): Intent {
    const board = this.#mutableBoardById(id)
    /* Refused rather than filtered, the same way the agent's `add_intent` is.
       `#addIntent` drops a path the board cannot own, which is right for what
       it stores and wrong as an answer: the long form closed on a card owning
       one of the three paths that were typed into it, and said nothing about
       the other two. A person cannot tell a path that was rejected from one
       that was accepted and did nothing. */
    const outside = (args.files ?? []).filter(
      (file) => file.trim() !== '' && normalisePattern(file) === null,
    )
    if (outside.length > 0) {
      throw new Error(
        `${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside this workspace. The board can only own paths inside the project it is for. Nothing was added.`,
      )
    }
    return this.#addIntent(board, args, this.#userActor())
  }

  /**
   * A goal, and the work it becomes. The person's verb, always.
   *
   * Naming a goal and creating its work are separate steps, deliberately: a
   * plan that made jobs in the same breath as being named would be a control
   * that spends before anybody has read what it is about to do. The goal exists
   * first, and the jobs are added to it, so there is a moment in between where
   * a person can look.
   */
  planWork(id: string, goal: string): Plan {
    const board = this.#mutableBoardById(id)
    const text = goal.trim()
    if (text === '') throw new Error('A goal needs saying. Nothing was started.')
    const plan: Plan = { id: board.nextPlan, goal: text, state: 'running', createdAt: Date.now() }
    board.nextPlan += 1
    board.plans = [...board.plans, plan]
    this.#commit(board)
    return plan
  }

  /**
   * Put a finished goal away.
   *
   * Refused while anything on it is still live, and the refusal names what — a
   * "wrap up" that quietly abandoned three claimed jobs would be the most
   * expensive button in the app. Wrapping keeps the jobs: they are the record
   * of what happened, and the board simply stops leading with them.
   */
  wrapPlan(room: string, id: number): string {
    const board = this.#mutableBoardById(room)
    const plan = board.plans.find((entry) => entry.id === id)
    if (!plan) return `There is no goal #${id} on this board.`
    if (plan.state === 'wrapped') return `“${plan.goal}” is already wrapped up.`
    const live = board.intents.filter(
      (intent) => intent.plan === id && intent.state !== 'done' && intent.state !== 'abandoned',
    )
    if (live.length > 0) {
      return `Refused: ${live.length} ${live.length === 1 ? 'job is' : 'jobs are'} still live on “${plan.goal}” — ${live
        .map((intent) => `#${intent.id}`)
        .join(', ')}. Finish or abandon them first.`
    }
    const kept = board.intents.filter((intent) => intent.plan === id).length
    board.plans = board.plans.map((entry) =>
      entry.id === id ? { ...entry, state: 'wrapped' as const, wrappedAt: Date.now() } : entry,
    )
    this.#commit(board)
    return `Wrapped up “${plan.goal}”. Its ${kept} ${kept === 1 ? 'job stays' : 'jobs stay'} on the board as the record.`
  }

  /**
   * The person's verbs over an intent. The host is the referee, so these
   * always win: a claim is taken away by `release` whether or not the agent
   * holding it would agree.
   */
  async intentAction(
    room: string,
    id: number,
    action: 'reopen' | 'abandon' | 'done' | 'release' | 'block',
    reason?: string,
    /**
     * What the person answered, on a card a flow addressed to them.
     *
     * `who: person` is a step, not an absence: the round opens, the card
     * appears addressed to them, the loop waits, and their completion carries
     * the outcome the next rule branches on. Read on `done`; ignored by the
     * other verbs, which say nothing about the merits.
     */
    outcome?: string,
    /** Context for the round that depends on this. An automatic completion can clear its prior context. */
    context?: string | null,
    /** The window or the named client that needs the outcome of this write. */
    caller?: string | { readonly surface: 'window' },
    /** Automatic work carries the Flow's origin, never a person supplied field. */
    origin?: Extract<TeamActor, { kind: 'flow' | 'trigger' }>,
    /** Window Lead decisions recheck their live gate after pending answer saves. */
    verifyPersonDecision?: () => void,
    /** Where a client said it was answering from, for the channel line: an MCP client, or the command line. */
    clientSurface?: 'mcp',
  ): Promise<void> {
    const client = typeof caller === 'string' ? caller : undefined
    const by: TeamActor = origin ?? this.#userActor()
    // A retry or a different action on this card must see the outcome of
    // the previous write before inspecting its claim, state or answer.
    const writing = () => this.#actionSave(room, id, action === 'done')
    for (let saving = writing(); saving; saving = writing()) await saving
    verifyPersonDecision?.()
    const board = this.#mutableBoardById(room)
    const intent = board.intents.find((entry) => entry.id === id)
    if (!intent) throw Object.assign(new Error(`There is no card #${id} on this board.`), { wireCode: 'cardMissing' })
    if (intent.hostStep && !origin) throw Object.assign(new Error('Only the host may change this Flow card.'), { wireCode: 'refused' })
    const requestedHandoff = context === null ? null : context?.trim() || undefined
    /* The same answer to a card already answered that way is a retry (a
       person's pick answered once, a second press), not news: nothing is
       signalled or handed to its flow twice. A changed person answer and
       every client repeat go through the first-answer guard below; ordinary
       manual agent-card handoff updates retain their existing behavior. */
    if (
      client === undefined && action === 'done' && intent.state === 'done' && intent.outcome === (outcome?.trim() || null) &&
      (requestedHandoff === undefined || requestedHandoff === intent.handoff)
    ) return
    const person = this.#flows?.personCard?.(board.id, intent) ?? null
    // Setting a question aside answers it, and an assistant never answers for the person.
    if (clientSurface === 'mcp' && person !== null) {
      throw Object.assign(new Error('This card is the person’s to answer. Ask them to answer it in HarnessDesk.'), { wireCode: 'refused' })
    }
    // Decide and mutate before the first await: every window and socket shares
    // this referee. A loser cannot replace the winner's context or signal.
    if ((action === 'done' || action === 'abandon') && (client !== undefined || person !== null) &&
        (intent.state === 'done' || intent.state === 'abandoned')) {
      throw Object.assign(new Error('This card was already answered.'), { wireCode: 'alreadyAnswered' })
    }
    if (client !== undefined && action === 'done' && (!person || !person.live)) {
      throw Object.assign(new Error('Only a live card addressed to a person may be answered by a client.'), { wireCode: 'refused' })
    }
    if (client !== undefined && action === 'done' && !person!.outcomes.includes(outcome?.trim() ?? '')) {
      throw Object.assign(new Error('This outcome is not an answer the person role declares.'), { wireCode: 'refused' })
    }
    if (action === 'done') {
      const verify = this.#flows?.verifyOutcome?.(board.id, intent, outcome?.trim() || null)
      if (verify) {
        const refusal = await verify
        const current = this.#mutableBoardById(room)
        if (current !== board || !current.intents.includes(intent) || writing()) {
          throw Object.assign(new Error('This card changed while its answer was being checked. Open it again.'), { wireCode: 'refused' })
        }
        if (refusal) throw Object.assign(new Error(refusal), { wireCode: 'refused' })
      }
    }
    const affected = action === 'done' ? board.intents.filter(one => one.id === id || one.state === 'blocked').map(one => one.id) : [id]
    const undo = this.#undoFor(board, affected)
    const save = async (): Promise<boolean> => {
      undo.mark()
      const failure = await this.#saveCard(board, intent, undo)
      if (failure && caller !== undefined) throw Object.assign(new Error(`The card could not be saved: ${failure.message}`), { wireCode: 'refused' })
      return !failure
    }
    if (action === 'block') {
      /* `blockedBy: 'hand'`, the same as an agent's `release(blocked)`: a
         completed dependency must never silently restart work somebody
         deliberately stopped. The claim goes with it — an agent cannot be left
         holding a job it has been told not to do — which is why this is a
         referee's verb and not a note on the card. */
      const said = reason?.trim() || null
      this.#patchIntent(board, id, {
        state: 'blocked',
        claim: null,
        blockedReason: said,
        blockedBy: 'hand',
        blockedByAgent: null,
      })
      this.#signal(board, by, 'blocked', intent, said ?? 'stopped by you')
    } else if (action === 'release') {
      this.#patchIntent(board, id, { state: 'open', claim: null, blockedReason: null, blockedBy: null, blockedByAgent: null })
      this.#signal(board, by, 'released', intent, 'released by you')
    } else if (action === 'abandon') {
      /* The block goes with the work, as it does on release and reopen below.
         Left standing, a card read done — or abandoned — and blocked at once,
         and the board draws `blockedReason` ahead of the card's own note, so
         the Done column showed why the work had once been stopped instead of
         how it finished. */
      this.#patchIntent(board, id, { state: 'abandoned', claim: null, blockedReason: null, blockedBy: null, blockedByAgent: null, ...(reason?.trim() ? { note: reason.trim() } : {}) })
      this.#signal(board, by, 'abandoned', intent, reason?.trim() || null)
      if (!await save()) return
      // The flow waits for the checkout revision recorded by this card's save.
      await this.awaitStops(board.id)
      // Its flow hears of it once it is saved, and not at all when it is not.
      this.#flows?.completed(board.id, {
        ...intent,
        state: 'abandoned',
        claim: null,
        blockedReason: null,
        blockedBy: null,
        blockedByAgent: null,
      })
      return
    } else if (action === 'done') {
      const said = outcome?.trim() || null
      const refusal = this.#flows?.refuseOutcome(board.id, intent, said) ?? null
      if (refusal) throw Object.assign(new Error(refusal), client !== undefined ? { wireCode: 'refused' } : {})
      // Marking an agent's card done by hand preserves the context it left.
      const handoff = requestedHandoff === undefined ? intent.handoff : requestedHandoff
      this.#patchIntent(board, id, {
        state: 'done',
        claim: null,
        blockedReason: null,
        blockedBy: null,
        blockedByAgent: null,
        outcome: said,
        handoff,
      })
      // Where the person's `merged` answer merged nothing, the chat says approved, as every other surface does.
      const told = said === null ? null : shownOutcome({ state: 'done', outcome: said, handoff }, person !== null)
      this.#signal(board, by, 'completed', intent, origin ? `check answered ${said}` : client !== undefined ? `answered from ${clientSurface === 'mcp' ? 'an MCP client' : 'the command line'} (${client}): ${told}` : said ? `you answered ${told}` : 'marked done by you')
      this.#unblock(board, by)
      if (!await save()) return
      // The flow waits for the checkout revision recorded by this card's save.
      await this.awaitStops(board.id)
      // Its flow hears of it once it is saved, and not at all when it is not.
      this.#port.settled?.(board.id, { ...intent, state: 'done', outcome: said, handoff })
      this.#flows?.completed(board.id, {
        ...intent,
        state: 'done',
        outcome: said,
        handoff,
      })
      return
    } else {
      this.#patchIntent(board, id, { state: 'open', claim: null, blockedReason: null, blockedBy: null, blockedByAgent: null })
      this.#signal(board, by, 'reopened', intent, null)
    }
    await save()
  }

  /**
   * Board-only mode. Turning messaging off also stops what is already in the
   * air: agents' queued messages become `held` — visible, releasable, going
   * nowhere on their own. The user's own pending posts are untouched; the
   * switch exists to stop agents, not the person.
   */
  setMessaging(id: string, enabled: boolean): void {
    const locked = enabled ? this.#flows?.messagingLocked?.(id) ?? null : null
    if (locked) throw new Error(locked)
    const board = this.#mutableBoardById(id)
    board.messaging = enabled
    if (!enabled) {
      this.#sweepPending(
        (pending) => !pending.byUser && pending.roots.includes(board.id),
        { state: 'held', reason: 'Board-only was turned on before this was delivered. Release it from here, or leave it.' },
      )
    }
    this.#commit(board)
  }

  /**
   * Per-conversation inbound control. A change applies to what is already
   * queued for that conversation too — `refuse` refuses it, `hold` holds it
   * — because "stop messages to this conversation" that lets three earlier
   * ones through was not what the person meant. The user's own posts are
   * exempt for the reason on `PendingDelivery.byUser`.
   */
  setInbound(runtime: string, sessionId: string, mode: TeamInbound): void {
    // Stored whatever it is, `accept` included. Deleting the entry made
    // `accept` mean "inherit", which is invisible until the default is not
    // `accept`: with the board set to hold, choosing accept for one
    // conversation did exactly nothing. Absence is the only way to say
    // inherit, and choosing a mode always says that mode.
    this.#inbound.set(keyOf(runtime, sessionId), mode)
    if (mode !== 'accept') {
      this.#sweepPending(
        (pending) =>
          !pending.byUser &&
          pending.receiver.runtime === runtime &&
          pending.receiver.sessionId === sessionId,
        mode === 'refuse'
          ? { state: 'refused', reason: 'The conversation now refuses inter-agent messages.' }
          : { state: 'held', reason: 'The conversation now holds inter-agent messages; release it from here.' },
      )
    }
    this.#persistInbound()
    /* The member's room draws the mode, so the room is told. Nothing was
       pushed before, and a second view of the room kept drawing the old mode
       until something unrelated made it ask again. */
    const key = keyOf(runtime, sessionId)
    for (const board of this.#boards.values()) {
      if (board.members.includes(key)) this.#notify(this.#stateOf(board))
    }
  }

  /**
   * The user posts into the channel. Their words go as themselves — no
   * envelope, no quarantine — because it *is* the user speaking, with the
   * authority an agent's message never has. Each recipient is its own
   * attempt: a runtime that refuses the text gets a `refused` row with the
   * error, and the rest of a broadcast still goes out.
   */
  async post(
    id: string,
    text: string,
    to?: { runtime: RuntimeId; sessionId: string },
  ): Promise<void> {
    const body = text.trim()
    if (body === '') return
    const board = this.#mutableBoardById(id)
    const author = this.#userActor()
    if (body.length > this.#settings.messageChars) {
      this.#message(board, {
        from: author,
        to: null,
        text: `${body.slice(0, 200)}…`,
        state: 'refused',
        reason: `The post is ${body.length} characters; the limit is ${this.#settings.messageChars}.`,
      })
      this.#commit(board)
      return
    }
    const onBoard = this.#membersOf(board, this.#port.peers())
    const targets = to
      ? onBoard.filter((peer) => peer.runtime === to.runtime && peer.sessionId === to.sessionId)
      : onBoard
    if (targets.length === 0) {
      this.#message(board, {
        from: author,
        to: null,
        text: body,
        state: 'refused',
        /* Membership, because membership is what a post is addressed to now:
           a member the desk does not have open is still reached, by reopening
           it. "Nothing is live on this board" was the sentence every room gave
           for the whole of the first post after a relaunch, and it named a
           condition the user could do nothing about and that was not true. */
        reason: to
          ? 'That conversation is not in this room.'
          : 'This room has no members yet. Add one from the roster.',
      })
      this.#commit(board)
      return
    }
    for (const peer of targets) await this.#postTo(board, author, peer, body)
    this.#commit(board)
  }

  /** The person's words to one member. The caller saves the board. Answers why they did not go, or null. */
  async #postTo(board: Board, author: TeamActor, peer: TeamPeer, body: string, errand?: Errand): Promise<string | null> {
    const address = this.#addressee(board, peer)
    if (peer.busy) {
      const entry = this.#message(board, {
        from: author,
        to: address,
        text: body,
        state: 'queued',
      })
      this.#enqueue(peer, entry.id, [board.id], body, true, null, errand)
      return null
    }
    try {
      await this.#sendOn(peer, errand, () => this.#port.send(peer.runtime, peer.sessionId, body, undefined, null))
      this.#message(board, { from: author, to: address, text: body, state: 'delivered' })
      errand?.heard?.()
      this.#owe(peer, author, [board.id])
      return null
    } catch (error) {
      this.#message(board, {
        from: author,
        to: address,
        text: body,
        state: 'refused',
        reason: `Sending failed: ${errorText(error)}`,
      })
      return errorText(error)
    }
  }

  #addressee(board: Board, peer: TeamPeer): NonNullable<TeamMessage['to']> {
    return { runtime: peer.runtime, sessionId: peer.sessionId, title: peer.title ?? peer.agent, nickname: this.#nameOn(board, peer) }
  }

  /** Sends, with what the turn is for noted before it can start, and forgotten when it never does. */
  async #sendOn(peer: Pick<TeamPeer, 'runtime' | 'sessionId'>, errand: Errand | undefined, send: () => Promise<void>): Promise<void> {
    const key = keyOf(peer.runtime, peer.sessionId)
    const before = this.#errands.get(key)
    if (errand) this.#errands.set(key, errand)
    else this.#errands.delete(key)
    try {
      await send()
    } catch (error) {
      if (before) this.#errands.set(key, before)
      else this.#errands.delete(key)
      throw error
    }
  }

  /**
   * The user hands out one message to many members, each with its own values.
   *
   * `template` holds `{{name}}` slots; each recipient's `vars` fill them, and
   * a slot nobody filled is left standing so the mistake is visible rather
   * than silent. Every rendering is its own delivery — its own row, its own
   * state, the same rules as `post` — but the sends go out together, the
   * board is committed once, and every row carries the batch so the channel
   * can draw the action as one. A room of 138 handed a page each was 138
   * posts, 138 board writes and 138 rows before this existed.
   */
  async handout(
    id: string,
    template: string,
    recipients: readonly {
      readonly runtime: RuntimeId
      readonly sessionId: string
      readonly vars?: Readonly<Record<string, string>>
    }[],
  ): Promise<{ batch: string; delivered: number; queued: number; refused: number }> {
    const board = this.#mutableBoardById(id)
    const author = this.#userActor()
    const batch = { id: this.#entryId(), size: recipients.length, template }
    const tally = { batch: batch.id, delivered: 0, queued: 0, refused: 0 }
    if (recipients.length === 0 || template.trim() === '') return tally
    const onBoard = this.#membersOf(board, this.#port.peers())

    type Row = {
      readonly to: NonNullable<TeamMessage['to']>
      readonly text: string
      readonly state: TeamMessage['state']
      readonly reason?: string | null
      readonly peer?: TeamPeer
    }
    const rendered = recipients.map((one) => renderTemplate(template, one.vars ?? {}))
    const rows: Row[] = []

    const attempt = async (index: number): Promise<void> => {
      const recipient = recipients[index]!
      const body = rendered[index]!.trim()
      const peer = onBoard.find(
        (candidate) => candidate.runtime === recipient.runtime && candidate.sessionId === recipient.sessionId,
      )
      const address = peer
        ? { runtime: peer.runtime, sessionId: peer.sessionId, title: peer.title ?? peer.agent, nickname: this.#nameOn(board, peer) }
        : { runtime: recipient.runtime, sessionId: recipient.sessionId, title: recipient.sessionId }
      if (!peer) {
        rows[index] = { to: address, text: body, state: 'refused', reason: 'That conversation is not running on this board.' }
        return
      }
      if (body === '') {
        rows[index] = { to: address, text: body, state: 'refused', reason: 'The message rendered empty for this member.' }
        return
      }
      if (body.length > this.#settings.messageChars) {
        rows[index] = {
          to: address,
          text: `${body.slice(0, 200)}…`,
          state: 'refused',
          reason: `The message is ${body.length} characters for this member; the limit is ${this.#settings.messageChars}.`,
        }
        return
      }
      if (peer.busy) {
        rows[index] = { to: address, text: body, state: 'queued', peer }
        return
      }
      try {
        await this.#port.send(peer.runtime, peer.sessionId, body, undefined, null)
        rows[index] = { to: address, text: body, state: 'delivered', peer }
      } catch (error) {
        rows[index] = { to: address, text: body, state: 'refused', reason: `Sending failed: ${errorText(error)}` }
      }
    }
    // A few at a time: a send resolves on acceptance, but each one may have
    // to reopen a conversation first, and a hundred reopenings at once is
    // the burst the bridge's own gate exists to prevent.
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < recipients.length) {
        const index = next
        next += 1
        await attempt(index)
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, recipients.length) }, () => worker()))

    // Rows in the order the hand-out named them, whatever order the sends
    // settled in, so the batch reads as one list and not as a race.
    for (const row of rows) {
      const entry = this.#message(board, { from: author, to: row.to, text: row.text, state: row.state, reason: row.reason ?? null, batch })
      if (row.state === 'delivered' && row.peer) {
        this.#owe(row.peer, author, [board.id])
        tally.delivered += 1
      } else if (row.state === 'queued' && row.peer) {
        this.#enqueue(row.peer, entry.id, [board.id], row.text, true, null)
        tally.queued += 1
      } else {
        tally.refused += 1
      }
    }
    this.#commit(board)
    return tally
  }

  /**
   * Releases one held message to its receiver now. In-flight releases are
   * tracked by entry id, so two windows — or one double-click — cannot send
   * the same envelope twice; and the entry is patched on *every* board that
   * holds a copy, so nothing is left `held` somewhere it can be released
   * again.
   *
   * Board-only locks this too, not only the switch that turns messaging back
   * on: a flow that runs board-only is information isolation between its
   * cards, and a person releasing what an earlier hold caught — an inbound
   * hold, an approval denial, whatever the reason — would otherwise be the
   * one manual door still open while every other agent delivery is closed.
   */
  async deliverHeld(id: string, entryId: string): Promise<void> {
    if (this.#releasing.has(entryId)) {
      throw new Error('That message is already being released.')
    }
    const locked = this.#flows?.messagingLocked?.(id)
    if (locked) throw new Error(locked)
    const board = this.#mutableBoardById(id)
    const entry = board.channel.find(
      (candidate): candidate is TeamMessage =>
        candidate.id === entryId && candidate.kind === 'message',
    )
    if (!entry || entry.state !== 'held' || !entry.to || !entry.envelope) {
      throw new Error('That message is not waiting to be released.')
    }
    const roots = this.#rootsHolding(entryId)
    this.#releasing.add(entryId)
    try {
      /* The room's own members, not whatever is open: a message held
         overnight is released the next morning against a desk that has
         reopened nothing, and refusing it there would have thrown away the
         one message the user had deliberately kept. Sending reopens the
         conversation, exactly as a fresh post to that member does. */
      const peer = this.#membersOf(board, this.#port.peers()).find(
        (p) => p.runtime === entry.to?.runtime && p.sessionId === entry.to?.sessionId,
      )
      if (!peer) {
        this.#updateEntry(roots, entryId, {
          state: 'refused',
          reason: 'That conversation is no longer in this room.',
        })
        return
      }
      /* A message about a card may have waited longer than the card did. Whose it is now, and whether anything is left to
         do, are asked as it goes, and once more if it has to wait for a turn. */
      const errand = entry.about ? this.#errandAbout(board, peer, entry.about) : undefined
      if (errand?.moot?.()) {
        this.#updateEntry(roots, entryId, { state: 'refused', reason: `Not sent: card #${entry.about!.card} was taken or finished since, so nothing is left for this member there.` })
        return
      }
      const sender = senderOfActor(entry.from)
      if (peer.busy) {
        this.#updateEntry(roots, entryId, { state: 'queued', reason: null })
        // Released by the user, so the pending row carries their authority:
        // a later policy sweep must not re-hold what they explicitly freed.
        this.#enqueue(peer, entryId, roots, entry.envelope, true, sender, errand)
        return
      }
      try {
        const sender = entry.from.kind === 'agent'
          ? { runtime: entry.from.runtime, sessionId: entry.from.sessionId, name: entry.from.nickname ?? entry.from.title }
          : null
        await this.#sendOn(peer, errand, () => this.#port.send(
          peer.runtime,
          peer.sessionId,
          entry.envelope!,
          sender ? () => errand?.moot?.() ? { ok: false, reason: 'its card was taken or finished meanwhile' } : this.#deliveryAllowed(board, sender, peer) : undefined,
          sender,
        ))
        this.#updateEntry(roots, entryId, { state: 'delivered', reason: null })
        errand?.heard?.()
      } catch (error) {
        this.#updateEntry(roots, entryId, {
          state: 'refused',
          reason: `Sending failed: ${errorText(error)}`,
        })
      }
    } finally {
      this.#releasing.delete(entryId)
    }
  }

  // --------------------------------------------------------- the agents' half

  async board(scope: TeamCallScope): Promise<string> {
    const caller = this.#caller(scope)
    const board = await this.#boardOf(caller)
    // Reading the board is the holder being heard from, which is all a lease
    // asks for. Renewing on use rather than on a heartbeat means the signal is
    // the work itself.
    if (this.#renew(board, caller)) this.#commit(board)
    return this.#renderBoard(board, caller)
  }

  async addIntent(
    args: {
      title: string
      detail?: string
      files?: readonly string[]
      dependsOn?: readonly number[]
    },
    scope: TeamCallScope,
  ): Promise<string> {
    const caller = this.#caller(scope)
    const board = await this.#boardOf(caller)
    this.#assertMutable(board)
    /* A card is read by every member at once, so a reviewer of an open blind
       round adding one would hand its sibling what it found before the round
       closes. Refused, as a message is: its findings go to the finding tools. */
    if (this.#inBlindRound(board, caller.runtime, caller.sessionId)) {
      this.#port.audit({ runtime: caller.runtime, sessionId: caller.sessionId, cwd: caller.cwd, kind: 'team/intent', decision: 'refused-blind-round' })
      return 'Refused: your review round is still open and blind, so you cannot add work to the board until it closes. Record what you found with the finding tools. Nothing was added.'
    }
    const title = (args.title ?? '').trim()
    if (title === '') return 'An intent needs a title. Nothing was added.'
    for (const dep of args.dependsOn ?? []) {
      if (!board.intents.some((intent) => intent.id === dep)) {
        return `There is no card #${dep} to depend on. Nothing was added.\n\n${this.#renderBoard(board, caller)}`
      }
    }
    const outside = (args.files ?? []).filter(
      (file) => file.trim() !== '' && normalisePattern(file) === null,
    )
    if (outside.length > 0) {
      return `Refused: ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside this workspace. The board can only own paths inside the project it is for. Nothing was added.`
    }
    const intent = this.#addIntent(board, { ...args, title }, this.#actorOf(board, caller))
    this.#port.audit({
      runtime: caller.runtime,
      sessionId: caller.sessionId,
      cwd: caller.cwd,
      kind: 'team/intent',
      decision: 'added',
    })
    return `Added intent #${intent.id} — ${intent.title}.\n\n${this.#renderBoard(board, caller)}`
  }

  /**
   * Atomic: the check and the claim happen in one synchronous pass over
   * host-owned state, so "refused if someone got there first" is a fact
   * rather than a hope.
   */
  /**
   * Take an open intent, and say what it will touch.
   *
   * `files` is the claimant's own declaration, merged into whatever the intent
   * already owned. It exists because the paths are usually not known when the
   * work is *written down* — a person adding "fix the refill bug" from the
   * board's own input has no field for them, and an agent only learns which
   * files it needs after reading. Without somewhere to put that discovery, the
   * ownership half of the guarantee simply never engaged: every claim in a
   * real run owned nothing, and the board could only promise one-claim-per-job.
   */
  /**
   * The next open card, whichever it is — the lowest-numbered one that is
   * unblocked, not waiting on unfinished work, and not overlapping a live
   * claim — taken atomically.
   *
   * This is how a room drains a board with more cards than members: every
   * member takes one, finishes it, takes the next, until nothing is left.
   * Asking each member to list the board and pick was a herd — a hundred
   * members reading a hundred cards and all claiming the first one, then
   * all retrying on the second. Here the pick and the claim are one call,
   * and a card another member took a moment ago is simply skipped.
   */
  /**
   * Waits, for free, until there is a card this member can take.
   *
   * This is what lets a seat live inside **one turn** for as long as the desk
   * is up. On a request-billed plan a turn costs the same whether it lasts a
   * second or a day, and a *second* message is a second request — so a seat is
   * handed one standing order and loops inside it: wait, claim, do, finish,
   * wait. A hundred cards for the price of the seating.
   *
   * The wait costs nothing because it is not a poll. The board is in this
   * process, so a waiter is woken by the write that made its card claimable,
   * with no file read, no round trip and no tokens spent between calls. What
   * it costs the *seat* is one tool call, which is why the answer is one line:
   * a seat sees this line thousands of times and every character of it is
   * context it will be carrying for the rest of its life.
   *
   * `cycle` is in the answer rather than the question because of a measured
   * failure: a vendor harness stops accepting the *same* blocked call after
   * enough repeats, and two seats ended their turns saying exactly that. The
   * answer hands back the number to pass next time, so no two calls are
   * alike and the model never has to remember one.
   */
  async awaitWork(
    scope: TeamCallScope,
    options: { blockMs?: number; cycle?: number } = {},
  ): Promise<string> {
    const cancelled = 'stand down — the calling turn ended'
    if (scope.signal?.aborted) return cancelled
    const caller = this.#caller(scope)
    const board = this.#roomOf(caller.runtime, caller.sessionId)
    if (!board) {
      const deletedReason = this.#deletedMembers.get(keyOf(caller.runtime, caller.sessionId))
      if (deletedReason) return `stand down — ${deletedReason}`
      throw new Error(NOT_ON_TEAM)
    }
    const cycle = Number.isFinite(options.cycle) ? Math.max(0, Math.trunc(options.cycle as number)) : 0
    const next = `Call await_work again with cycle: ${cycle + 1}.`
    const key = keyOf(caller.runtime, caller.sessionId)
    const done = this.#flows?.standDown(board.id, caller.runtime, caller.sessionId) ?? null
    if (done) return `stand down — ${done}`
    const cardSaves = new Set<Promise<Error | null>>()
    const ready = (): Intent | null => this.#workFor(board, caller, cardSaves)
    const describe = (intent: Intent): string => {
      const action =
        intent.state === 'claimed'
          ? 'You are already holding this; finish it with complete_claim.'
          : 'Claim it with claim_next.'
      const addition = personAdditionWords(intent)
      return `work: #${intent.id} ${intent.title}. ${action} ${next}${addition ? `\n\n${addition}` : ''}${this.#heldWords(board, intent, caller)}`
    }
    const now = ready()
    if (now) return describe(now)

    const blockMs = Math.min(
      WAIT_CEILING_MS,
      Math.max(1000, Math.trunc(options.blockMs ?? DEFAULT_WAIT_MS)),
    )
    const answer = await new Promise<string | null>((resolve) => {
      const waiter: Waiter = { key, board: board.id, cycle, cardSaves, resolve: value => {
        if (!this.#waiters.delete(waiter)) return
        clearTimeout(timer)
        scope.signal?.removeEventListener('abort', abort)
        resolve(value)
      } }
      const abort = () => waiter.resolve(cancelled)
      const timer = setTimeout(() => waiter.resolve(null), blockMs)
      this.#waiters.add(waiter)
      scope.signal?.addEventListener('abort', abort, { once: true })
    })
    if (answer !== null) return answer
    /* Re-asked rather than remembered: the board may have changed while the
       timer was settling, and a seat told "nothing yet" about a card that is
       sitting there would wait out another whole cycle for nothing. */
    const late = ready()
    if (late) return describe(late)
    const ended = this.#flows?.standDown(board.id, caller.runtime, caller.sessionId) ?? null
    if (ended) return `stand down — ${ended}`
    return `nothing yet. ${next}`
  }

  /**
   * Recheck waiters on this board and any waiter whose own card was blocked
   * by this exact save in a shared checkout.
   */
  #wake(board: Board, saved?: Promise<Error | null>): void {
    if (this.#waiters.size === 0) return
    for (const waiter of [...this.#waiters]) {
      if (waiter.board !== board.id && (!saved || !waiter.cardSaves.has(saved))) continue
      const room = this.#boards.get(waiter.board)
      if (!room) continue
      const { runtime, id } = splitSessionKey(waiter.key as SessionKey)
      const sessionId = String(id)
      const peer = this.#membersOf(room, this.#port.peers()).find(
        (one) => one.runtime === runtime && one.sessionId === sessionId,
      )
      if (!peer) continue
      const standDown = this.#flows?.standDown(room.id, runtime, sessionId) ?? null
      waiter.cardSaves.clear()
      const found = standDown ? null : this.#workFor(room, peer, waiter.cardSaves)
      if (!standDown && !found) continue
      const action =
        found?.state === 'claimed'
          ? 'You are already holding this; finish it with complete_claim.'
          : 'Claim it with claim_next.'
      waiter.resolve(
        standDown
          ? `stand down — ${standDown}`
          : `work: #${found!.id} ${found!.title}. ${action} Call await_work again with cycle: ${waiter.cycle + 1}.${this.#heldWords(room, found!, peer)}`,
      )
    }
  }

  /**
   * Is there a card on this board that this member could take right now?
   *
   * The same rule `claim_next` and `await_work` apply, asked by the flow
   * engine before it spends a turn waking a seat: a seat whose role has
   * nothing open will wake, find nothing, and end its turn again, and doing
   * that on a budget is a budget spent on nothing.
   */
  hasWorkFor(room: string, runtime: string, sessionId: string): boolean {
    const board = this.#board(room)
    if (!board) return false
    const peer = this.#membersOf(board, this.#port.peers()).find(
      (one) => one.runtime === runtime && one.sessionId === sessionId,
    )
    if (!peer) return false
    /* Work in hand counts. A seat whose turn dies *while holding a card* has
       the most urgent work there is, and the card is `claimed` rather than
       `open` — so looking only for open cards left exactly that seat asleep,
       with the round stalled behind a claim nobody was working. Measured: a
       reviewer ended its turn mid-review and the run sat there until the
       lease ran out, three quarters of an hour later. */
    return this.#workFor(board, peer) !== null
  }

  #workFor(board: Board, peer: TeamPeer, cardSaves?: Set<Promise<Error | null>>): Intent | null {
    const held = board.intents.filter(intent =>
      intent.state === 'claimed' && intent.claim?.runtime === peer.runtime && intent.claim.sessionId === peer.sessionId &&
      !this.#cardSaves.has(cardSaveKey(board.id, intent.id)),
    ).sort((a, b) => a.id - b.id)[0]
    return held ?? this.#nextOpenCard(board, peer, cardSaves)
  }

  /**
   * Asks every waiter on this board again.
   *
   * A card becoming claimable always goes through `#commit`, so waking from
   * the write covers it. This is for the one thing that changes what a waiter
   * should hear *without* changing the board: a flow run ending. Without it a
   * seat waits out its whole block on a flow that is over.
   */
  nudgeRoom(id: string): void {
    const board = this.#board(id)
    if (board) this.#wake(board)
  }

  /** The roster can lose the Seat before its mail is settled. A failed receipt stays addressable until retry. */
  async trackSeatRelease(room: string, seat: SeatRecord, release: (closed: () => void) => Promise<void>): Promise<void> {
    const id = String(seat.id)
    let departures = this.#departingSeats.get(room)
    if (!departures) this.#departingSeats.set(room, departures = new Map())
    const closed = () => this.#memberWaits.get(room)?.gone(id, saved)
    const saved: Promise<Error | null> = Promise.resolve().then(() => release(closed))
      .then(() => null, (error: unknown) => error instanceof Error ? error : new Error(String(error)))
    departures.set(id, { seat, saved })
    const failure = await saved
    const stillPresent = this.#goalMembership(room)?.seats.some(member => member.id === seat.id)
    if (failure && !stillPresent) closed()
    if ((!failure || stillPresent) && departures.get(id)?.saved === saved) {
      departures.delete(id)
      if (!departures.size && this.#departingSeats.get(room) === departures) this.#departingSeats.delete(room)
    }
    if (failure) throw failure
  }

  /** Refuse a departing Seat’s mail inside its release or wrap, including cold recovery before rooms load. */
  async refuseSeatMail(
    room: string, seat: Pick<SeatRecord, 'id' | 'session'>, committed: readonly TeamEntry[],
    save: (channel: readonly TeamEntry[]) => Promise<void>,
  ): Promise<void> {
    const { runtime, sessionId } = seat.session
    const key = keyOf(runtime, sessionId)
    const queued = new Set((this.#pending.get(key) ?? [])
      .filter(pending => !pending.byUser && pending.roots.includes(room)).map(pending => pending.entryId))
    const board = this.#boards.get(room)
    const refuse = (entry: TeamMessage): TeamMessage => {
      // A person's own posts and hand-released mail keep their delivery authority.
      const queuedForSeat = entry.state === 'queued' && queued.has(entry.id)
      if (!queuedForSeat && !(entry.state === 'held' && mailForDepartingSeat(entry, seat.session))) return entry
      return { ...entry, state: 'refused', deliveryStarted: undefined, reason: 'The Seat was released before the message was read.' }
    }
    // A send admitted during staging can be queued behind this very operation. Carry its receipt here.
    const release = this.#departingSeats.get(room)?.get(String(seat.id))?.saved
    const include = (entry: TeamEntry): TeamMessage | undefined => {
      if (entry.kind !== 'message') return
      const admission = this.#sendingMail.get(entry.id)
      const next = refuse(entry)
      // A concurrent detach or delivery may already have settled the working row behind this release.
      const settled = entry.state === 'refused' || entry.state === 'delivered'
      if (next === entry && !(settled && admission && mailForDepartingSeat(admission.pending, seat.session))) return
      if (release) admission?.follow(release, next)
      return next
    }
    const working = new Map(board?.channel.map(entry => [entry.id, entry]))
    const channel = committed.map(entry => {
      const current = working.get(entry.id) ?? entry
      working.delete(entry.id)
      const next = include(current)
      if (next) return entry.kind === 'message' && next.state === entry.state && next.reason === entry.reason ? entry : next
      // A person may already have released a held row, or its receiver may already have read it.
      if (entry.kind === 'message' && current.kind === 'message' && current.state !== entry.state && refuse(entry) !== entry) return current
      return entry
    })
    for (const entry of working.values()) {
      const next = include(entry)
      if (next) channel.push(next)
    }
    if (channel.length !== committed.length || channel.some((entry, i) => entry !== committed[i])) {
      const members = board?.members.length ?? this.#goalMembership(room)?.seats.length ?? 0
      await save(this.#retainedChannel(channel, members))
    }
    // A queued Team write will build its snapshot later. Apply only matching rows to the current projection.
    if (board) {
      const applied = board.channel.map(entry => entry.kind === 'message' ? refuse(entry) : entry)
      if (applied.some((entry, i) => entry !== board.channel[i])) {
        board.channel = applied
        this.#notify(this.#stateOf(board))
      }
    }
    const pending = this.#pending.get(key)
    if (pending && queued.size > 0) {
      const keep = pending.filter(item => !queued.has(item.entryId))
      if (keep.length) this.#pending.set(key, keep)
      else this.#pending.delete(key)
    }
  }

  /**
   * Lets every waiting seat go, with a reason. The desk is closing, or the
   * room is; either way a tool call held open across it is a turn that never
   * ends.
   */
  stopWaiting(reason: string): void {
    for (const waiter of [...this.#waiters]) {
      waiter.resolve(`stand down — ${reason}`)
    }
    for (const waits of this.#memberWaits.values()) waits.close(reason)
    this.#memberWaits.clear()
    this.#departingSeats.clear()
    this.#waitingInvocations.clear()
  }

  /** A wrapping Goal settles only its own member waits. */
  closeGoalWaits(goal: string, reason = 'the Goal wrapped'): void {
    this.#memberWaits.get(goal)?.close(reason)
    this.#memberWaits.delete(goal)
    this.#departingSeats.delete(goal)
  }

  /** Waits for the turn that is running now; it never starts or messages one. */
  async awaitMember(
    scope: TeamCallScope,
    options: { readonly member: string; readonly cycle?: number; readonly blockMs?: number },
  ): Promise<string> {
    const caller = this.#caller(scope)
    const board = this.#roomOf(caller.runtime, caller.sessionId)
    if (!board) return 'gone; cycle: 1'
    const membership = this.#goalMembership(board.id)
    if (!membership || !this.#port.memberStatus) return 'gone; cycle: 1'
    const callerSeat = membership.seats.find((seat) =>
      seat.session.runtime === caller.runtime && seat.session.sessionId === caller.sessionId,
    )
    if (!callerSeat) return `gone; cycle: ${(options.cycle ?? 0) + 1}`
    const seats = this.#addressableSeats(board.id, membership.seats)
    // Keep the original roster’s numbered names while the departure is outstanding. A Seat id always wins exactly.
    const names = memberNames(seats, membership.legacy)
    const needle = options.member.trim().toLowerCase()
    const byId = seats.find(seat => String(seat.id).toLowerCase() === needle)
    const exact = seats.filter(seat => names.get(String(seat.id))?.toLowerCase() === needle)
    const matches = byId ? [byId] : exact.length > 0 ? exact : seats.filter(seat =>
      names.get(String(seat.id))?.toLowerCase().includes(needle),
    )
    if (matches.length > 1) {
      throw new Error(`“${options.member}” matches ${matches.length} members: ${matches.map((seat) => names.get(String(seat.id))).join(', ')}. Name one exactly.`)
    }
    const target = matches[0]
    const waits = this.#waitsFor(board.id)
    if (!target) {
      return waits.wait(String(callerSeat.id), '__missing__', options.cycle, options.blockMs, scope.signal)
    }
    const departure = !membership.seats.some(member => member.id === target.id) ? this.#departingSeats.get(board.id)?.get(String(target.id)) : undefined
    const ready = departure ? undefined : this.#port.canDispatch?.(board.id)
    if (ready && !ready.ok) throw new Error(ready.reason)
    if (scope.invocation && this.#waitingInvocations.has(scope.invocation)) {
      throw new Error('This invocation is already waiting for a member')
    }
    // Immediate answers do not consume the per-invocation pending slot.
    const status = departure ? { exists: false, turn: null, stopped: null } : this.#port.memberStatus(target)
    const targetKey = keyOf(target.session.runtime, target.session.sessionId)
    const refusingMail = () => this.#mailRefusals.get(targetKey)
    const wait = () => waits.wait(String(callerSeat.id), String(target.id), options.cycle, options.blockMs, scope.signal, refusingMail, departure?.saved)
    const finished = status.turn === null || !status.exists
    const saving = Boolean(departure || ((!status.exists || status.stopped !== null) && refusingMail()))
    if (scope.signal?.aborted || (finished && (!saving || !scope.invocation))) return wait()
    if (!scope.invocation) throw new Error('This member wait is not attached to a live host invocation.')
    this.#waitingInvocations.add(scope.invocation)
    try {
      return await wait()
    } finally {
      this.#waitingInvocations.delete(scope.invocation)
    }
  }

  /**
   * A card a rule opened, addressed to the role the rule named.
   *
   * Attributed to whoever's authority started the run: a person's, because
   * they read the dry run, they pressed the thing, and every card it opens is
   * theirs in exactly the way a card they typed is — or a trigger's, because
   * nobody read anything or pressed anything, and a card unattended admission
   * opened is not a card the person added. Either way it goes down the same
   * path as a card typed by hand, so there is one writer over a board and one
   * set of rules about what may be on it.
   */
  addIntentForFlow(
    room: string,
    args: {
      title: string
      detail?: string
      personAdditions?: string
      files?: readonly string[]
      dependsOn?: readonly number[]
      role: string
      /**
       * The host's key for this card (run, round, slot). A card already
       * carrying it is returned rather than added again, and one carrying it
       * with different content is refused: a replay never forks a round.
       */
      hostStep?: Intent['hostStep']
      dispatch?: string
    },
    by: TeamActor,
  ): Intent {
    const board = this.#mutableBoardById(room)
    if (args.dispatch) {
      const found = board.intents.find((intent) => intent.dispatch === args.dispatch)
      if (found) {
        const same = found.hostStep === args.hostStep && found.title === args.title.trim() && (found.detail ?? null) === (args.detail?.trim() || null)
          && found.personAdditions === args.personAdditions
          && (found.role ?? null) === (args.role.trim() || null)
          && JSON.stringify([...found.dependsOn].sort((a, b) => a - b)) === JSON.stringify([...new Set(args.dependsOn ?? [])].filter((dep) => board.intents.some((intent) => intent.id === dep)).sort((a, b) => a - b))
        if (!same) throw new Error(`Card #${found.id} was already opened for this step with different content, so nothing was added.`)
        return found
      }
    }
    return this.#addIntent(board, args, by.kind === 'user' ? this.#userActor() : by, args.personAdditions)
  }

  /** The host's current candidate refusal, visible in its flow card's instructions. */
  async reviewAvailability(room: string, id: number, why: string | null): Promise<void> {
    const key = cardSaveKey(room, id)
    for (let pending = this.#cardSaves.get(key); pending; pending = this.#cardSaves.get(key)) await pending.saved
    const board = this.#mutableBoardById(room)
    const card = board.intents.find((one) => one.id === id)
    const prefix = 'Review candidates unavailable: '
    if (!card?.dispatch || card.state === 'done') return
    const original = card.detail?.startsWith(prefix) ? '' : (card.detail ?? '').split(`\n\n${prefix}`)[0]!
    const detail = (why ? [original, `${prefix}${why}`].filter(Boolean).join('\n\n') : original) || null
    if ((card.detail ?? null) === detail) return
    const undo = this.#undoFor(board, [id])
    this.#patchIntent(board, id, { detail })
    undo.mark()
    await this.#saveCard(board, card, undo)
  }

  claimNext(scope: TeamCallScope, files?: readonly string[]): Promise<string> {
    return this.#takeCard(null, scope, files)
  }

  #nextOpenCard(board: Board, caller: TeamPeer, cardSaves?: Set<Promise<Error | null>>): Intent | null {
    const sameCheckout = compareClaimCheckouts()
    const settled = (id: number): boolean => {
      const pending = this.#claimSave(board, caller, id, [], sameCheckout)
      if (pending) cardSaves?.add(pending)
      return !pending
    }
    const ready = (intent: Intent): boolean =>
      intent.state === 'open' &&
      !intent.claim &&
      /* A card addressed to a role is not "the next card" for anybody else.
         Skipped rather than refused: `claim_next` is a member asking what it
         can do, and a reviewer being handed the fixer's card is the routing
         failure roles exist to end. */
      this.#misaddressed(board, intent, caller) === null &&
      (Array.isArray(intent.dependsOn) ? intent.dependsOn : []).every((dep) => {
        const found = board.intents.find((entry) => entry.id === dep)
        return found === undefined || found.state === 'done'
      }) &&
      this.#conflictsWith(board, intent.files, caller, sameCheckout).length === 0 && settled(intent.id)
    return board.intents.filter(ready).sort((a, b) => a.id - b.id)[0] ?? null
  }

  #nextCard(board: Board, caller: TeamPeer): number | string {
    if (this.#inBlindRound(board, caller.runtime, caller.sessionId)) {
      return 'Refused: your review round is still open and blind, so you cannot take other work until it closes. Finish your review card.'
    }
    const candidate = this.#nextOpenCard(board, caller)
    if (candidate) return candidate.id
    // Why not, counted the way the asker needs it: what is already theirs,
    // what others hold, what waits, what overlaps — so a member can decide
    // between finishing its own cards and asking somebody.
    const mine = board.intents.filter(
      (intent) =>
        intent.state === 'claimed' &&
        intent.claim?.runtime === caller.runtime &&
        intent.claim.sessionId === caller.sessionId,
    ).length
    const others = board.intents.filter((intent) => intent.state === 'claimed').length - mine
    const waiting = board.intents.filter((intent) => intent.state === 'blocked').length
    const overlapping = board.intents.filter((intent) => intent.state === 'open').length
    const parts: string[] = []
    if (overlapping > 0) parts.push(`${overlapping} open ${overlapping === 1 ? 'card overlaps' : 'cards overlap'} files someone holds`)
    if (mine > 0) parts.push(`${mine} ${mine === 1 ? 'is' : 'are'} yours already`)
    if (others > 0) parts.push(`${others} ${others === 1 ? 'is' : 'are'} held by others`)
    if (waiting > 0) parts.push(`${waiting} ${waiting === 1 ? 'waits' : 'wait'} on other work or ${waiting === 1 ? 'is' : 'are'} blocked`)
    const why = parts.length > 0 ? `${parts.join('; ')}.` : 'The board is empty.'
    return `Nothing to take right now. ${why} ${this.#renderBoard(board, caller)}`
  }

  claim(intentId: number, scope: TeamCallScope, files?: readonly string[]): Promise<string> {
    return this.#takeCard(intentId, scope, files)
  }

  async #takeCard(requested: number | null, scope: TeamCallScope, files?: readonly string[]): Promise<string> {
    let caller = this.#caller(scope)
    const board = this.#boardOf(caller)
    for (;;) {
      caller = this.#caller(scope)
      if (this.#boardOf(caller) !== board) return 'Refused: you left this room before the claim could be made.'
      const pending = this.#claimSave(board, caller, requested, files)
      if (pending) { await pending; continue }
      if (requested === null) {
        const candidate = this.#nextCard(board, caller)
        if (typeof candidate === 'string') return candidate
      }
      const start = (await this.#port.startOf?.(caller.cwd).catch(() => null)) ?? null
      const current = this.#caller(scope)
      if (this.#boardOf(current) !== board) return 'Refused: you left this room before the claim could be made.'
      if (current.cwd !== caller.cwd || this.#claimSave(board, current, requested, files)) continue
      // Reading the checkout gave another caller time to release or take
      // any card. Choose from the board again and claim before yielding.
      const id = requested ?? this.#nextCard(board, current)
      return typeof id === 'string' ? id : this.#claimCard(board, current, id, files, start)
    }
  }

  async #claimCard(board: Board, caller: TeamPeer, intentId: number, files: readonly string[] | undefined,
    start: Awaited<ReturnType<NonNullable<TeamPort['startOf']>>>): Promise<string> {
    this.#assertMutable(board)
    const intent = board.intents.find((entry) => entry.id === intentId)
    if (!intent) return `There is no card #${intentId}. ${this.#renderBoard(board, caller)}`
    /* A reviewer of an open blind round keeps to its own card: any other card
       it took would carry its note, context or reason to every member before
       the round closes. Its own card is already its. */
    if (this.#inBlindRound(board, caller.runtime, caller.sessionId) &&
      !(intent.claim?.runtime === caller.runtime && intent.claim.sessionId === caller.sessionId)) {
      return 'Refused: your review round is still open and blind, so you cannot take other work until it closes. Finish your review card.'
    }

    /* Canonical before anything compares them, exactly as `add_intent` does.
       Trimming alone let `src/../README.md` and `README.md` claim the same
       file without either conflicting: two spellings of one path, and the
       one-agent-per-file guarantee is only as good as the comparison behind
       it. Absolute paths and ones that escape the project are refused rather
       than dropped — a path the board cannot own is not a path it should
       pretend to. */
    const outside = (files ?? []).filter(
      (file) => file.trim() !== '' && normalisePattern(file) === null,
    )
    if (outside.length > 0) {
      return `Refused: ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside this workspace. The board can only own paths inside the project it is for. Nothing was claimed.`
    }
    const declared = [
      ...new Set(
        (files ?? [])
          .map((file) => normalisePattern(file))
          .filter((file): file is string => file !== null),
      ),
    ]

    /* Addressed work, before anything else is decided about it. A card with
       no role reaches this and passes, which is every card on every board
       that has no flow. */
    if (intent.hostStep) return 'Refused: only the host may claim this Flow card.'
    const misaddressed = this.#misaddressed(board, intent, caller)
    if (misaddressed) return misaddressed
    if (intent.ask?.kind === 'review' && declared.length > 0) {
      return `Refused: #${intentId} is a review, and a review owns no files. Claim it without \`files\`.`
    }

    // A new claim can retire a released sibling in this same board snapshot.
    const handedOver = intent.ask?.kind === 'fix' ? board.intents.filter((card) => card.ask?.unheard && intent.dependsOn.includes(card.id)) : []
    const affected = board.intents.filter(card => card.id === intentId || card.previousClaim || handedOver.includes(card))
    const undo = this.#undoFor(board, affected.map(card => card.id))
    if (intent.state === 'claimed' && intent.claim) {
      if (
        intent.claim.runtime === caller.runtime &&
        intent.claim.sessionId === caller.sessionId
      ) {
        /* Adding paths to work already in hand, which is the ordinary case:
           a claim's own answer tells an agent that owns nothing to "claim
           again with `files`", and that retry landed here and returned
           without reading them. The advice and the behaviour disagreed, and
           the advice was right. */
        const added = declared.filter((one) => !intent.files.includes(one))
        if (added.length === 0) {
          this.#renew(board, caller)
          this.#commit(board)
          return `You already hold #${intentId}.${this.#ownership(intent)}`
        }
        const taken = this.#conflictsWith(board, added, caller)
        if (taken.length > 0) {
          this.#signal(board, this.#actorOf(board, caller), 'conflict', intent, taken.join('; '))
          this.#commit(board)
          return `Refused: you hold #${intentId}, but ${taken.join('; ')}. The job is still yours; those paths are not.`
        }
        const widened = [...intent.files, ...added]
        this.#patchIntent(board, intentId, { files: widened })
        this.#renew(board, caller)
        this.#signal(board, this.#actorOf(board, caller), 'claimed', intent, widened.join(', '))
        undo.mark()
        const failure = await this.#saveCard(board, intent, undo)
        if (failure) return `Refused: #${intentId} could not save the additional paths — ${failure.message}.`
        return `You already hold #${intentId}, and now own ${added.join(', ')} as well.${this.#ownership({ ...intent, files: widened })}`
      }
      /* A stranded claim is taken over rather than refused. Its holder's lease
         ran out and it is not attached to anything — a crash, a closed laptop,
         an exhausted quota. Refusing here is what turns one crash into work
         nobody can ever pick up again. The signal says a takeover happened, so
         it is on the record rather than looking like an ordinary claim. */
      if (!this.#stranded(intent)) {
        return `Refused: #${intentId} is already claimed by ${this.#holderName(board, intent)} (${ago(intent.claim.at)}).`
      }
      this.#signal(
        board,
        this.#actorOf(board, caller),
        'released',
        intent,
        `taken over from ${this.#holderName(board, intent)}, whose claim ran out`,
      )
    }
    if (intent.state === 'done' || intent.state === 'abandoned') {
      return `Refused: #${intentId} is ${intent.state}.`
    }
    if (intent.state === 'blocked' && intent.blockedBy === 'hand' && !blockedByCaller(intent, caller)) {
      return `Refused: #${intentId} was deliberately blocked${intent.blockedReason ? ` — ${intent.blockedReason}` : ''}. Only the user, or whoever blocked it, reopens it.`
    }
    const deps = Array.isArray(intent.dependsOn) ? intent.dependsOn : []
    const waiting = deps.filter((dep) => {
      // A dependency that is no longer on the board was settled and trimmed;
      // it must not read as forever-unfinished.
      const found = board.intents.find((entry) => entry.id === dep)
      return found !== undefined && found.state !== 'done'
    })
    if (waiting.length > 0) {
      return `Refused: #${intentId} depends on ${waiting.map((dep) => `#${dep}`).join(', ')}, not done yet. Claim something unblocked, or ask the holder.`
    }
    /* Whatever the job already owned, plus whatever the claimant now says it
       will touch — both canonical, so a path discovered at claim time is
       refereed exactly like one written down in advance. */
    const owned = [...new Set([...intent.files, ...declared])]
    const conflict = this.#conflictsWith(board, owned, caller)
    if (conflict.length > 0) {
      this.#signal(board, this.#actorOf(board, caller), 'conflict', intent, conflict.join('; '))
      this.#commit(board)
      return `Refused: the files of #${intentId} overlap a live claim — ${conflict.join('; ')}. Work elsewhere, or message the holder.`
    }
    this.#patchIntent(board, intentId, {
      state: 'claimed',
      files: owned,
      // A live claim measures to HEAD, not to wherever it last stopped.
      until: null,
      untilBranch: undefined,
      claim: {
        runtime: caller.runtime,
        sessionId: caller.sessionId,
        cwd: start?.checkoutRoot ?? canonicalPath(caller.cwd),
        at: Date.now(),
        leaseUntil: Date.now() + LEASE_MS,
        ...(start ? { head: start.head, upstream: start.upstream, dirtyPaths: start.dirtyPaths ?? null,
          ...(start.checkoutMark !== undefined ? { checkoutMark: start.checkoutMark } : {}) } : {}),
      },
      blockedReason: null,
      blockedBy: null,
      blockedByAgent: null,
    })
    // The claim's own answer brings what these reviews found, so nobody has to be told of it.
    for (const card of handedOver) this.#patchIntent(board, card.id, { ask: { ...card.ask!, unheard: undefined } })
    this.#signal(board, this.#actorOf(board, caller), 'claimed', intent, owned.join(', ') || null)
    undo.mark()
    const acquisition = board.intents.find(card => card.id === intentId)!
    const key = checkoutWorkKey(board.id, intentId, acquisition.claim)
    const receipt = this.#claimRetirements.get(key)
    const saved = this.#saveCard(board, intent, undo)
    if (receipt) this.#queuedSave.get(board.id)?.claims.set(key, { receipt, undo })
    const failure = (await saved) ?? await receipt?.saved
    if (failure) return `Refused: #${intentId} could not be claimed — ${failure.message}`
    this.#port.audit({
      runtime: caller.runtime,
      sessionId: caller.sessionId,
      cwd: caller.cwd,
      kind: 'team/intent',
      decision: 'claimed',
    })
    const ownership = this.#ownership({ ...intent, files: owned })
    /* What the work this depends on left behind, handed over at the moment the
       job is taken — which is the moment it is needed and the only moment the
       agent is certainly listening.
       It used to be available and not delivered: `get_context` existed, and an
       agent had to know to call it. Correctness that depends on remembering a
       tool name is correctness that will be got wrong, and the failure is
       silent — work built against a contract nobody read. */
    const words = this.#handedDownWords(board, intent, caller)
    const carried = words ? `\n\n${words}` : ''
    const preserved = board.intents.find((one) => one.id === intentId)?.claim?.resumed
      ? ' Your preserved work predates this claim and remains this card’s to commit.' : ''
    const detail = [intent.detail, personAdditionWords(intent)].filter(Boolean).join('\n\n')
    return `Claimed #${intentId} — ${intent.title}.${ownership}${preserved}${detail ? `\n\n${detail}` : ''}${carried}`
  }

  /**
   * What the finished cards `card` depends on left, in the words a claim hands over, for `reader`; null when they left
   * nothing it may read. A Flow claims a Seat's card for it, so the claim's own answer never reaches that Seat: its
   * order and `await_work` carry these words too (sam-58: a person's revision request never reached the proposer it
   * sent the plan back to, who said no feedback was reachable).
   */
  handedDownWords(room: string, card: number, reader: { readonly runtime: string; readonly sessionId: string }): string | null {
    const board = this.#boards.get(room)
    const intent = board?.intents.find((one) => one.id === card)
    return board && intent ? this.#handedDownWords(board, intent, reader) : null
  }

  /**
   * A card already claimed for its holder, as a Flow claims a Seat's, is never claimed again, so `await_work` hands
   * over what a claim would have: nothing for a card still to be claimed, whose claim says it.
   */
  #heldWords(board: Board, intent: Intent, holder: { readonly runtime: string; readonly sessionId: string }): string {
    if (intent.state !== 'claimed' || intent.claim?.runtime !== holder.runtime || intent.claim.sessionId !== holder.sessionId) return ''
    const words = this.#handedDownWords(board, intent, holder)
    return words ? `\n\n${words}` : ''
  }

  #handedDown(board: Board, intent: Intent, reader: { readonly runtime: string; readonly sessionId: string }): Intent[] {
    // What a card of an open blind round left is not the reader's to read yet (`#embargoed`).
    const hidden = this.#embargoed(board, reader)
    return (Array.isArray(intent.dependsOn) ? intent.dependsOn : [])
      .map((id) => board.intents.find((entry) => entry.id === id))
      .filter((entry): entry is Intent => Boolean(entry?.handoff) && !hidden.has(entry!.id))
  }

  /**
   * A person's words are marked as theirs, ahead of the rest, with what they were answering one step back, so a plan
   * sent back for revision is revised from itself and from the request together.
   */
  #handedDownWords(board: Board, intent: Intent, reader: { readonly runtime: string; readonly sessionId: string }): string | null {
    const person = (one: Intent): boolean => this.#flows?.personStep?.(board.id, one) === true
    const theirs: string[] = []
    const left: string[] = []
    for (const one of this.#handedDown(board, intent, reader)) {
      if (!person(one)) {
        left.push(`#${one.id} — ${one.title}\n${one.handoff as string}`)
        continue
      }
      const asked = one.outcome === 'revise' ? 'The person’s revision request' : `The person’s answer${one.outcome ? ` (${one.outcome})` : ''}`
      theirs.push(`${asked} on #${one.id} — ${one.title}, in their own words. Act on every point of it:\n\n${one.handoff as string}`)
      for (const answered of this.#handedDown(board, one, reader)) {
        if (!person(answered)) theirs.push(`What the person was answering, #${answered.id} — ${answered.title}:\n\n${answered.handoff as string}`)
      }
    }
    const words = [...theirs, ...(left.length > 0 ? [`What the work this depends on left for you:\n\n${left.join('\n\n')}`] : [])]
    return words.length > 0 ? words.join('\n\n') : null
  }

  async conflicts(paths: readonly string[], scope: TeamCallScope): Promise<string> {
    let caller = this.#caller(scope)
    const board = this.#boardOf(caller)
    // The same canonical form the claim was stored in: an answer of "clear
    // to work there" about a spelling nobody owns is worse than no answer.
    const cleaned = [
      ...new Set(
        paths.map((path) => normalisePattern(path)).filter((path): path is string => path !== null),
      ),
    ]
    const rejected = paths.filter((path) => normalisePattern(path) === null && path.trim() !== '')
    if (cleaned.length === 0) {
      return rejected.length > 0
        ? `No paths this board can referee were given: ${rejected.join(', ')} ${rejected.length === 1 ? 'is' : 'are'} outside the workspace.`
        : 'No paths were given, so there is nothing to check.'
    }
    for (let pending = this.#claimSave(board, caller, undefined, cleaned); pending; pending = this.#claimSave(board, caller, undefined, cleaned)) {
      await pending
      caller = this.#caller(scope)
      if (this.#boardOf(caller) !== board) return 'Refused: you left this room before its files could be checked.'
    }
    const hits = this.#conflictsWith(board, cleaned, caller)
    if (hits.length === 0) return `No live claim overlaps ${cleaned.join(', ')}. Clear to work there.`
    return `Conflicts: ${hits.join('; ')}. Do not edit those paths — message the holder, or claim different work.`
  }

  /**
   * Observed predecessor subjects this conversation's own claimed card may
   * judge. Structured data, never prose: the plugin tool words it for the
   * calling model, and nothing here parses an answer back out of text.
   */
  async reviewCandidates(intent: number, scope: TeamCallScope): Promise<readonly ReviewCandidate[]> {
    this.#notForAsk(intent, scope)
    return (await this.#flows?.reviewCandidates?.(intent, scope)) ?? []
  }

  /**
   * Records one structured verdict against an observed candidate. Throws the
   * refusal rather than returning a sentence — there is no evidence record to
   * hand back when the call is refused, and a caller that only wants the
   * board's own words wraps this at the tool boundary.
   */
  async recordReview(input: ReviewInput, scope: TeamCallScope): Promise<EvidenceRecord> {
    this.#notForAsk(input.intent, scope)
    if (!this.#flows?.recordReview) throw new Error('This board has no flow to record a review against.')
    return this.#flows.recordReview(input, scope)
  }

  /**
   * A finding raised, a repair claimed, a verdict given, or the Goal's
   * findings read — structured, never prose, each refused with its reason by
   * the findings plane. The caller must be a live conversation; which Seat,
   * card and revision it speaks for is the plane's to resolve.
   */
  async raiseFinding(input: RaiseFindingInput, scope: TeamCallScope): Promise<FindingView> {
    this.#caller(scope)
    this.#notForAsk(input.intent, scope)
    return this.#findingsPlane().raise(input, scope)
  }

  async repairFinding(input: RepairFindingInput, scope: TeamCallScope): Promise<FindingView> {
    this.#caller(scope)
    this.#notForAsk(input.intent, scope)
    return this.#findingsPlane().repair(input, scope)
  }

  async decideFinding(input: DecideFindingInput, scope: TeamCallScope): Promise<FindingView> {
    this.#caller(scope)
    this.#notForAsk(input.intent, scope)
    return this.#findingsPlane().decide(input, scope)
  }

  async listFindings(input: FindingReadInput, scope: TeamCallScope): Promise<readonly FindingSeatRow[]> {
    this.#caller(scope)
    this.#notForAsk(input.intent, scope)
    return this.#findingsPlane().readForSeat(input, scope)
  }

  /**
   * The review and finding tools keep a Flow's rounds, which a Team without a
   * Flow has none of. Said with what to do instead, since "you do not hold
   * this card" is untrue of a member that does, and leaves its review nowhere.
   */
  #notForAsk(id: number, scope: TeamCallScope): void {
    if (!scope.runtime || !scope.sessionId) return
    const ask = this.#roomOf(scope.runtime, scope.sessionId)?.intents.find((one) => one.id === id)?.ask
    if (!ask) return
    throw new Error(ask.kind === 'review'
      ? `Card #${id} is a review on a Team without a Flow, where this tool keeps nothing. Read commit ${ask.commit}. ${REVIEW_FINISH}`
      : `Card #${id} fixes what a review found on a Team without a Flow, where this tool keeps nothing. Commit the fix and finish the card with complete_claim.`)
  }

  #findingsPlane(): TeamFindings {
    if (!this.#findings) throw new Error('This desk keeps no findings ledger.')
    return this.#findings
  }

  /**
   * `commit_work` (#1074): the host commits the caller's card's own work in
   * its Seat's checkout, so an agent whose sandbox keeps `.git` read-only
   * never has to be given it. Only the card's holder may ask, and only for a
   * card a flow run bound — which decides whether its Seat may commit at all
   * and what counts as its own work (`FlowExecutions.commitWork`).
   */
  async commitWork(intentId: number, message: string, scope: TeamCallScope): Promise<string> {
    const caller = this.#caller(scope)
    const board = await this.#boardOf(caller)
    const intent = board.intents.find((entry) => entry.id === intentId)
    if (!intent) return `There is no card #${intentId}.`
    if (
      intent.state !== 'claimed' ||
      !intent.claim ||
      intent.claim.runtime !== caller.runtime ||
      intent.claim.sessionId !== caller.sessionId
    ) {
      return `Refused: you do not hold #${intentId}, so you cannot commit for it.`
    }
    const answer = (await this.#flows?.commitWork?.(board.id, intent, message)) ?? null
    /* A seat whose environment also refuses `git commit` had nowhere to go from here: it ended its turn holding the
       card, which then read as worked on with nothing waiting on anyone (12-12). The way out the person sees is the
       one release_claim already offers. */
    return answer ?? `Refused: #${intentId} is not a flow card, so commit_work has nothing to commit for it; commit with git. If your environment refuses that too, call release_claim with blocked: true and forPerson: true, saying what the person needs to do, so the card waits for them instead of reading as worked on.`
  }

  /**
   * `run_check` (#1082): the host returns a predecessor check's result for
   * the handed commit when available. Otherwise it runs the named, declared
   * check in a checkout of its own and answers with the result and output. A Seat's own
   * sandbox may refuse what a check needs — a child process's listening
   * socket — and the host's does not. Only the card's holder may ask, only a
   * Seat that cannot write, and only for a card a flow run bound
   * (`FlowExecutions.runCheckFor`, which says why each limit is there).
   */
  async runCheck(intentId: number, args: { readonly name?: string; readonly commit?: string }, scope: TeamCallScope): Promise<string> {
    const { name, commit } = args
    const caller = this.#caller(scope)
    const board = await this.#boardOf(caller)
    const intent = board.intents.find((entry) => entry.id === intentId)
    if (!intent) return `There is no card #${intentId}.`
    if (
      intent.state !== 'claimed' ||
      !intent.claim ||
      intent.claim.runtime !== caller.runtime ||
      intent.claim.sessionId !== caller.sessionId
    ) {
      return `Refused: you do not hold #${intentId}, so you cannot run a check for it.`
    }
    const answer = (await this.#flows?.runCheck?.(board.id, intent, name?.trim() ? name.trim() : null, commit?.trim() ? commit.trim() : null)) ?? null
    return answer ?? `Refused: #${intentId} is not a flow card, so it has no declared checks to run.`
  }

  async complete(
    intentId: number,
    args: { note?: string; handoff?: string; outcome?: string; split?: readonly (readonly string[])[] },
    scope: TeamCallScope,
  ): Promise<string> {
    const caller = this.#caller(scope)
    const board = this.#boardOf(caller)
    const writing = () => this.#actionSave(board.id, intentId, true)
    for (let pending = writing(); pending; pending = writing()) await pending
    if (this.#boardOf(this.#caller(scope)) !== board) return 'Refused: you left this room before the card could be completed.'
    this.#assertMutable(board)
    /* The card as it stands, held by this caller — or why not. Asked twice:
       here, and again after the review check below, which awaits facts and
       git and so gives the Goal plane time to release or reassign the card. */
    /* `since` is the claim the first look found: the second one asks for that
       very claim, not just the same holder — a card let go and taken again by
       the same conversation in between is a different claim. */
    const held = (since?: number): { intent: Intent } | { refused: string } => {
      const intent = board.intents.find((entry) => entry.id === intentId)
      if (!intent) return { refused: `There is no card #${intentId}.` }
      if (intent.hostStep) return { refused: 'Refused: only the host may complete this Flow card.' }
      if (
        intent.state !== 'claimed' ||
        !intent.claim ||
        intent.claim.runtime !== caller.runtime ||
        intent.claim.sessionId !== caller.sessionId
      ) {
        return { refused: `Refused: you do not hold #${intentId}, so you cannot complete it. Claim it first, or leave it to ${this.#holderName(board, intent)}.` }
      }
      if (since !== undefined && intent.claim.at !== since) {
        return { refused: `Refused: #${intentId} was let go and claimed again while this completion was being checked, so it is not finished. Call complete_claim again if the work is done.` }
      }
      return { intent }
    }
    const first = held()
    if ('refused' in first) return first.refused
    /* What the card answered, checked against what its role may say before
       anything is written. An outcome a role never declared is a rule that
       will silently never fire, so it is refused here with the vocabulary
       spelled out rather than stored and puzzled over later. */
    const outcome = args.outcome?.trim() || null
    const refusal = this.#flows?.refuseOutcome(board.id, first.intent, outcome, 'agent') ?? null
    if (refusal) return refusal
    if (first.intent.ask?.kind === 'review') {
      if (!REVIEW_ANSWERS.some((one) => one === outcome)) return `Refused: #${intentId} is a review, so it is finished with outcome ${REVIEW_ANSWERS.join(' or ')}.`
      if (outcome === 'approve' && first.intent.ask.writers.some((one) => sameMember(one, caller))) return `Refused: #${intentId} reviews your own commit, so you cannot approve it.`
      if (outcome === 'request-changes' && !args.handoff?.trim()) return `Refused: #${intentId} asks for changes and does not say which. Put what you found in context: it is what the writer reads.`
    }
    /* A split is checked as it is recorded, so the agent that agreed it hears
       what is wrong while it can still fix it — not the round it was for. */
    const split = args.split === undefined ? null : readSplit(args.split)
    if (split && 'refused' in split) return `Refused: #${intentId} is not finished, because ${split.refused}. Finish it again with a split whose lists name paths inside the project and do not overlap.`
    /* A role that declares `produces: review` cannot finish by claim alone:
       `complete_claim` is never allowed to stand in for the structured
       judgment a merge step's evidence guard actually reads. */
    const missingReview = (await this.#flows?.refuseCompletion?.(board.id, first.intent, caller)) ?? null
    if (missingReview) return missingReview
    /* A role whose grant can commit finishing with its checkout still dirty
       leaves work outside every branch and outside the evidence ledger, and
       nothing else catches it (#1049). A person's own hand finish goes
       through `intentAction`, never here, so this never refuses them. */
    const dirty = (await this.#flows?.refuseDirty?.(board.id, first.intent)) ?? null
    if (dirty) return dirty
    for (let pending = writing(); pending; pending = writing()) await pending
    if (this.#boardOf(this.#caller(scope)) !== board) return 'Refused: you left this room before the card could be completed.'
    this.#assertMutable(board)
    const still = held(first.intent.claim!.at)
    if ('refused' in still) return still.refused
    const intent = still.intent
    /* A Goal board's completion is reported once it is saved, never before:
       an agent told "Completed" on a write that never landed would stop,
       and the card would sit claimed with nobody on it. A save that fails
       puts the card, and whatever it unblocked, back as they were before any
       later save is built, and says so — the agent can finish it again. */
    const undo = this.#undoFor(board, board.intents.filter((one) => one.id === intentId || one.state === 'blocked').map((one) => one.id))
    this.#patchIntent(board, intentId, {
      state: 'done',
      workerCompletion: randomUUID(),
      claim: null,
      note: args.note?.trim() || null,
      handoff: args.handoff?.trim() || null,
      outcome,
      ...(split ? { split: split.lists } : {}),
      ...(intent.ask ? { ask: { ...intent.ask, doneBy: { runtime: caller.runtime, sessionId: caller.sessionId } } } : {}),
      // Saved with the completion itself, so a desk that closes before it is handed on still knows that it was not.
      ...(this.#goalMembership(board.id) && !this.#flows?.hasRun?.(board.id) ? { handOn: this.#owedBy(caller, intent) } : {}),
    })
    this.#signal(board, this.#actorOf(board, caller), 'completed', intent, args.note?.trim() || null)
    const opened = this.#unblock(board, this.#actorOf(board, caller))
    undo.mark()
    const unsaved = await this.#saveCard(board, intent, undo)
    if (unsaved) {
      return `Refused: #${intentId} could not be saved, so it is not finished — ${unsaved.message}. Call complete_claim again once the board can be saved.`
    }
    this.#port.audit({
      runtime: caller.runtime,
      sessionId: caller.sessionId,
      cwd: caller.cwd,
      kind: 'team/intent',
      decision: 'completed',
    })
    /* After the board is written, never before: a rule that opens the next
       round adds cards through this same engine, and a run advanced against a
       board that had not yet recorded the completion would read its own round
       as unfinished. Also after this card's own stop is recorded — the
       round must not open the next card on a diff that has not
       yet learned where this one stopped. */
    await this.awaitStops(board.id)
    this.#port.settled?.(board.id, { ...intent, state: 'done', outcome })
    this.#flows?.completed(board.id, { ...intent, state: 'done', outcome })
    const unblocked =
      opened.length > 0
        ? ` That unblocked ${opened.map((id) => `#${id}`).join(', ')}.`
        : ''
    const handoff = args.handoff
      ? ' Your context package is on the board for whoever works what depended on this.'
      : (Array.isArray(intent.dependsOn) ? intent.dependsOn : []).length === 0 &&
        board.intents.some((entry) => (Array.isArray(entry.dependsOn) ? entry.dependsOn : []).includes(intentId))
        ? ' Consider leaving a context package (`complete_claim` with `context`) next time — something depended on this.'
        : ''
    const next = await this.#handOn(board, intentId).catch((error: unknown) => {
      // The card is finished and saved whatever happens here; the page still says what was not read.
      this.#port.log?.('a finished card could not be handed on', { room: board.id, card: intentId, error: errorText(error) })
      return ''
    })
    return `Completed #${intentId} — ${intent.title}.${unblocked}${handoff}${next}`
  }

  // ------------------------------------------- a Team without a Flow hands on

  #owedBy(by: TeamPeer, card: Intent): CardHandOn {
    const { claim } = card
    return {
      by: { runtime: by.runtime, sessionId: by.sessionId },
      round: this.#errands.get(keyOf(by.runtime, by.sessionId))?.round ?? null,
      ...(claim?.head !== undefined ? { from: { head: claim.head, cwd: claim.cwd ?? by.cwd, claimedAt: claim.at, doneAt: Date.now() } } : {}),
    }
  }

  /**
   * A member finished a card: whoever on the Team it concerns hears of it, and
   * nobody else. Only on a Goal no Flow ran on; a Flow's own rules say who
   * works next. It wakes on a finished card and nothing else, never on an
   * answer (`#owe`), and it ends: a commit asks each member that reviews, at
   * most `REVIEW_ROUNDS` times for one piece of work, and an approval wakes
   * nobody.
   *
   * That the cards are still to be opened is saved with the completion
   * (`Intent.handOn`), and they are saved in its place in one write. A desk
   * that closed in between opens them at its next start (`openOwed`), which
   * sends nothing: a turn is started by a card being finished or by the
   * person, never by the desk being started. The page says who has not heard.
   */
  async #handOn(board: Board, id: number, opening = false): Promise<string> {
    const owed = board.intents.find((one) => one.id === id)?.handOn
    if (!owed || this.#flows?.hasRun?.(board.id)) return ''
    const reviewers = await this.#reviewersOn(board)
    // Everything from here to the save is one step: read afresh, and nothing else gets between.
    const card = board.intents.find((one) => one.id === id)
    if (card?.state !== 'done' || card.handOn !== owed) return ''
    const words: OwedWords[] = []
    const said = card.ask?.kind === 'review' ? this.#sendBack(board, card, words) : this.#handWork(board, card, owed, reviewers, words)
    this.#patchIntent(board, id, { handOn: undefined })
    if (await this.#commit(board)) return ''
    const by = this.#memberOr(board, owed.by)
    if (!opening) for (const { to, text, errand } of words) this.#tell(board, by, to, text, errand)
    return said
  }

  /** A finished piece of work: its commit to those that review. */
  #handWork(board: Board, card: Intent, owed: CardHandOn, reviewers: readonly TeamPeer[], words: OwedWords[]): string {
    const { committed } = card
    const round = Math.max((card.ask?.round ?? 0) + 1, (owed.round ?? 0) + 1)
    const said: string[] = []
    if (committed && sameMember(committed.by, owed.by) && round <= REVIEW_ROUNDS) {
      for (const peer of reviewers) {
        if ([committed.by, ...committed.or ?? []].some((one) => sameMember(one, peer)) || reviewCardFor(board.intents, committed.commit, peer)) continue
        const review = this.#openReview(board, card, peer, round, this.#actorOf(board, this.#memberOr(board, owed.by)))
        words.push({ to: peer, text: reviewWords(review), errand: this.#errandAbout(board, peer, { card: review.id }) })
        said.push(` Card #${review.id} asks ${this.#nameOn(board, peer)} to review commit ${committed.commit}; you need not tell it.`)
      }
    }
    return said.join('')
  }

  /**
   * A review that asks for changes puts a card for them in its writer's hands,
   * while there is a round left. One that comes after the commit was fixed
   * starts nothing and wakes nobody for that fix: it goes on with whatever is
   * still open for the same work, a fix or this reviewer's next review.
   */
  #sendBack(board: Board, review: Intent, words: OwedWords[]): string {
    const ask = review.ask!
    if (review.outcome !== 'request-changes') return ''
    const cards = board.intents
    const read = cards.find((one) => one.id === ask.card)
    const work = cards.find((one) => one.id === (read ? workOf(read) : ask.card)) ?? review
    const live = (one: Intent): boolean => one.state !== 'done' && one.state !== 'abandoned'
    const late = fixedSince(cards, ask.commit)
    // Two reviewers send back one piece of work, not two.
    let fix = cards.findLast((one) => one.ask?.kind === 'fix' && live(one) && (one.ask.commit === ask.commit || (late && one.ask.card === work.id)))
    if (fix) this.#patchIntent(board, fix.id, { dependsOn: [...new Set([...fix.dependsOn, ...unanswered(cards, [review.id, ...review.dependsOn])])] })
    else if (late) {
      const next = cards.findLast((one) => one.ask?.kind === 'review' && live(one) && one.ask.round > ask.round && one.ask.for.some((member) => ask.for.some((mine) => sameMember(member, mine))) &&
        workOf(cards.find((card) => card.id === one.ask!.card) ?? one) === work.id)
      if (!next) return ' That commit has been fixed since, so nobody is woken for it. What you found stays on this card for the person.'
      this.#patchIntent(board, next.id, { dependsOn: [...new Set([...next.dependsOn, review.id])] })
      return ` That commit has been fixed since, so nobody is woken for it. Card #${next.id} asks for a review of ${next.ask!.commit}: see there whether what you found still stands, and say it again if it does.`
    }
    const members = this.#membersOf(board, this.#port.peers())
    const writers = ask.writers.filter((one) => members.some((peer) => sameMember(peer, one)))
    if (!fix) {
      if (writers.length === 0) return ' The member that made the commit has left the Team, so what you found waits for the person.'
      if (ask.round >= REVIEW_ROUNDS) return ` That was review ${ask.round} of this work, the last the desk asks for by itself. The person decides what happens now.`
      const { doneBy, ...asked } = ask
      const fixAsk = { ...asked, kind: 'fix' as const, card: work.id, for: writers }
      fix = this.#addIntent(board, { ...fixCard(work, fixAsk), files: read?.files ?? [], dependsOn: unanswered(cards, [review.id, ...review.dependsOn]), ask: fixAsk },
        this.#actorOf(board, this.#memberOr(board, doneBy ?? ask.for[0]!)))
    }
    const to = membersOfAsk(fix).filter((one) => members.some((peer) => sameMember(peer, one)))
    this.#patchIntent(board, review.id, { ask: { ...ask, unheard: { fix: fix.id, members: to.map(({ runtime, sessionId }) => ({ runtime, sessionId })) } } })
    for (const one of to) words.push({ to: one, text: fixWords([review], fix), errand: this.#errandAbout(board, one, { card: fix.id, reviews: [review.id] }) })
    return ` Card #${fix.id} gives it to ${to.map((one) => this.#nameOn(board, this.#memberOr(board, one))).join(' and ')}.`
  }

  #openReview(board: Board, card: Intent, reviewer: TeamPeer, round: number, by: TeamActor): Intent {
    const { commit, branch, by: writer, or } = card.committed!
    const before = board.intents.filter((one) => one.ask?.kind === 'review' && one.ask.for.some((member) => sameMember(member, reviewer)) &&
      workOf(board.intents.find((read) => read.id === one.ask!.card) ?? one) === workOf(card)).map((one) => one.id)
    return this.#addIntent(board, {
      ...reviewCard(board.intents, card, round),
      // What it found and nobody has answered comes back to it with the newer commit.
      dependsOn: unanswered(board.intents, before),
      ask: { kind: 'review', card: card.id, commit, branch, round, writers: [writer, ...or ?? []], for: [{ runtime: reviewer.runtime, sessionId: reviewer.sessionId }] },
    }, by)
  }

  /** A member as the board knows it, or enough of one to name it by once it has left. */
  #memberOr(board: Board, member: CardMember): TeamPeer {
    return this.#membersOf(board, this.#port.peers()).find((one) => sameMember(one, member)) ??
      { runtime: member.runtime, sessionId: member.sessionId, title: null, cwd: board.root, agent: board.nicknames[keyOf(member.runtime, member.sessionId)] ?? 'A member that left', busy: false, canSteer: false, queuedByUser: 0, here: false }
  }

  /** What a member may do, from its conversation, or from its Seat while nobody has opened it. */
  #levelOf(board: Board, member: CardMember): CeilingLevel | null {
    const peer = this.#port.peers().find((one) => sameMember(one, member))
    return peer?.ceiling?.level ?? this.#seatForSession(board.id, member.runtime, member.sessionId)?.ceiling?.level ?? null
  }

  /**
   * What a message about a card is for, read from the Board each time it is
   * asked: a review while it is open and this member's, a fix while it is this
   * member's and it has not heard of these changes.
   */
  #errandAbout(board: Board, to: CardMember, about: NonNullable<TeamMessage['about']>): Errand {
    const now = (id: number): Intent | undefined => this.#boards.get(board.id)?.intents.find((one) => one.id === id)
    const { card, reviews } = about
    if (!reviews) {
      return { about, round: now(card)?.ask?.round ?? null, moot: () => { const one = now(card); return one?.state !== 'open' || !one.ask?.for.some((member) => sameMember(member, to)) } }
    }
    const unheard = (id: number): boolean => this.#unheardOf(this.#boards.get(board.id)?.intents ?? [], now(id)).some((one) => sameMember(one, to))
    return {
      about,
      round: now(card)?.ask?.round ?? null,
      moot: () => !reviews.some(unheard),
      heard: () => {
        const current = this.#boards.get(board.id)
        if (!current || this.#port.canMutateBoard?.(board.id).ok === false) return
        for (const id of reviews.filter(unheard)) {
          const ask = now(id)!.ask!
          const members = ask.unheard!.members.filter((one) => !sameMember(one, to))
          this.#patchIntent(current, id, { ask: { ...ask, unheard: members.length > 0 ? { ...ask.unheard!, members } : undefined } })
        }
        void this.#commit(current, false)
      },
    }
  }

  /** Who has still to hear what a review found: not once the fix is made, set aside, or somebody else's. */
  #unheardOf(cards: readonly Intent[], review: Intent | undefined): readonly CardMember[] {
    const unheard = review?.ask?.unheard
    const fix = unheard && cards.find((one) => one.id === unheard.fix)
    if (!fix || fix.state === 'done' || fix.state === 'abandoned') return []
    return unheard.members.filter((one) => membersOfAsk(fix).some((member) => sameMember(member, one)))
  }

  /** After a start: opens the cards a finished one asks for, where the last desk closed before it did. Nobody is told. */
  async openOwed(): Promise<void> {
    for (const board of [...this.#boards.values()]) {
      if (!this.#goalMembership(board.id) || this.#flows?.hasRun?.(board.id) || this.#port.canMutateBoard?.(board.id).ok === false) continue
      for (const card of board.intents.filter((one) => one.state === 'done' && one.handOn)) {
        await this.#readLateCommit(board, card)
        await this.#handOn(board, card.id, true)
      }
    }
  }

  /** The commit of a card whose desk closed before it had looked: the newest made there by the time the card was finished. */
  async #readLateCommit(board: Board, card: Intent): Promise<void> {
    const from = card.handOn?.from
    if (!from || card.until != null || !this.#port.startOf) return
    const read = await this.#port.startOf(from.cwd).catch(() => null)
    if (!read?.head) return
    const made = await this.#port.commitsMade?.(from.cwd, from.head, read.head).catch(() => null)
    // What was committed there since is not this card's. Without a record of when, only the place it stands is known.
    const head = made ? made.find((one) => one.at <= from.doneAt + 999)?.commit : read.head
    if (!head) return
    const holder = { ...card.handOn!.by, cwd: from.cwd, head: from.head, at: from.claimedAt }
    const found = await this.#committedBy(board, card.id, holder, head, read.branch ?? null)
    if (!found.committed) return
    // The checkout was not read as the card finished, so what is uncommitted there now cannot be told from its work.
    const unread = read.dirtyPaths === null || !!read.dirtyPaths?.length
    this.#patchIntent(board, card.id, { committed: { ...found.committed, ...(unread ? { left: [{ in: checkoutName(read.checkoutRoot ?? from.cwd), unread: true }] } : {}) } })
  }

  /** The members of this Team that are there to review. */
  async #reviewersOn(board: Board): Promise<TeamPeer[]> {
    const seats = this.#goalMembership(board.id)?.seats ?? []
    const judged = await Promise.all(seats.map(async (seat) => {
      const id = String(seat.id)
      let known = this.#reviewers.get(id)
      if (!known) {
        known = (this.#port.reviews?.(seat) ?? Promise.resolve(false)).catch(() => {
          // Not read is not known: asked again next time.
          this.#reviewers.delete(id)
          return false
        })
        this.#reviewers.set(id, known)
      }
      return await known ? keyOf(seat.session.runtime, seat.session.sessionId) : null
    }))
    return this.#membersOf(board, this.#port.peers()).filter((peer) => judged.includes(keyOf(peer.runtime, peer.sessionId)))
  }

  /**
   * A member's finished card, told to one other member under the rules its own
   * message would meet: board-only, a member that holds or refuses messages, a
   * sender denied an approval this turn. In the background, one at a time for
   * each receiver, so the member that finished waits for nobody's reopening.
   */
  #tell(board: Board, by: TeamPeer, to: CardMember, text: string, errand: Errand): void {
    const key = keyOf(to.runtime, to.sessionId)
    const told = (this.#telling.get(key) ?? Promise.resolve())
      .then(() => this.#tellNow(board, by, to, text, errand))
      .catch((error: unknown) => this.#port.log?.('a member could not be told of a finished card', { room: board.id, error: errorText(error) }))
      .then(() => {
        if (this.#telling.get(key) === told) this.#telling.delete(key)
        // Saved here, once nothing is on its way any more: whether it went or not, the page can say who has not heard.
        if (this.#boards.get(board.id) === board && this.#port.canMutateBoard?.(board.id).ok !== false) void this.#commit(board, false)
      })
    this.#telling.set(key, told)
  }

  async #tellNow(board: Board, by: TeamPeer, to: CardMember, text: string, errand: Errand): Promise<void> {
    const receiver = (): TeamPeer | undefined => this.#membersOf(board, this.#port.peers()).find((one) => sameMember(one, to))
    const peer = receiver()
    // A sender that has left sends nothing; its card stands, and the page says it was not read.
    if (!board.messaging || errand.moot?.() || !peer || !this.#membersOf(board, this.#port.peers()).some((one) => sameMember(one, by))) return
    const ceiling = this.#levelOf(board, by)
    const asked = ceiling ? agentMessageCeilingNotice(ceiling) : null
    const envelope = wrapContext(this.#messageSource(board, by), `${text}\n\n${AGENT_MESSAGE_NOTICE}${asked ? ` ${asked}` : ''}`)
    const from: TeamSender = { runtime: by.runtime, sessionId: by.sessionId, name: this.#nameOn(board, by) }
    const record = (state: TeamMessage['state'], reason: string | null = null): TeamMessage => {
      const entry = this.#message(board, { from: this.#actorOf(board, by), to: this.#addressee(board, peer), text, state, reason, envelope, ...(errand.about ? { about: errand.about } : {}) })
      this.#port.audit({ runtime: by.runtime, sessionId: by.sessionId, cwd: by.cwd, kind: 'team/message', decision: `card-${state}` })
      return entry
    }
    const queue = (): void => {
      if ((this.#pending.get(keyOf(peer.runtime, peer.sessionId))?.length ?? 0) >= PENDING_LIMIT) {
        record('refused', `${PENDING_LIMIT} messages are already waiting on that conversation.`)
        return
      }
      this.#enqueue(peer, record('queued').id, [board.id], envelope, false, from, errand)
    }
    const inbound = this.#inbound.get(keyOf(peer.runtime, peer.sessionId)) ??
      (this.#port.unattendedInbound?.(board.id) ? 'accept' : this.#settings.inboundDefault)
    const denied = this.#deniedInTurn.has(keyOf(by.runtime, by.sessionId))
    if (denied || inbound !== 'accept') {
      if (denied) record('held', 'Held automatically: the sender was denied an approval this turn. Release it if relaying is fine.')
      else if (inbound === 'refuse') record('refused', 'That conversation refuses inter-agent messages.')
      else record('held', 'The user releases held messages from the Team panel.')
    } else if (peer.busy || peer.queuedByUser > 0) queue()
    else {
      try {
        await this.#sendOn(peer, errand, () => this.#port.send(peer.runtime, peer.sessionId, envelope,
          () => errand.moot?.() ? { ok: false, reason: 'The card was taken meanwhile.' } : this.#deliveryAllowed(board, by, peer), from))
        record('delivered')
        errand.heard?.()
        this.#owe(peer, this.#actorOf(board, by), [board.id])
      } catch (error) {
        if (errand.moot?.()) return
        // Another turn began while this one was on its way: it is told when that ends.
        if (receiver()?.busy) queue()
        else record('refused', `Sending failed: ${errorText(error)}`)
      }
    }
  }

  /**
   * What each reviewer of a Team without a Flow has not read: its open card, or
   * the newest commit of each writer when it was never given one, as when it
   * joined later. A card the person set aside or marked done counts as read.
   */
  async #unread(board: Board, cards: readonly Intent[]): Promise<{ readonly peer: TeamPeer; readonly card: Intent; readonly review: Intent | null }[]> {
    if (!this.#goalMembership(board.id)) return []
    const work = new Map<string, Intent>()
    for (const card of cards) {
      if (card.state !== 'done' || !card.committed || card.ask?.kind === 'review') continue
      const line = JSON.stringify([card.committed.by.runtime, card.committed.by.sessionId, card.committed.branch])
      if ((work.get(line)?.committed?.at ?? -1) < card.committed.at) work.set(line, card)
    }
    if ((work.size === 0 && !cards.some((one) => one.ask)) || this.#flows?.hasRun?.(board.id)) return []
    const reviewers = await this.#reviewersOn(board)
    // An open review is whoever has it now, who need not be the member it was opened for, nor one that reviews by its Agent.
    const members = this.#membersOf(board, this.#port.peers())
    const given = cards.flatMap((review) => {
      if (review.ask?.kind !== 'review' || review.state === 'done' || review.state === 'abandoned') return []
      const peer = members.find((one) => membersOfAsk(review).some((member) => sameMember(member, one)))
      return peer ? [{ peer, review, card: cards.find((one) => one.id === review.ask!.card) ?? review }] : []
    })
    return [...given, ...reviewers.flatMap((peer) => {
      return [...work.values()].filter((card) => ![card.committed!.by, ...card.committed!.or ?? []].some((one) => sameMember(one, peer)) &&
        !reviewCardFor(cards, card.committed!.commit, peer)).map((card) => ({ peer, review: null, card }))
    })]
  }

  /** Whether this member is on this review now, or hears of it when its turn ends. */
  #onReview(peer: TeamPeer, review: Intent | null): boolean {
    if (!review) return false
    const key = keyOf(peer.runtime, peer.sessionId)
    return (peer.busy && review.state === 'claimed') || this.#onItsWay(peer, (about) => about.card === review.id && !about.reviews) ||
      (peer.busy && this.#errands.get(key)?.about?.card === review.id)
  }

  /** Whether a message about this is being sent to a member, or goes when its turn ends. */
  #onItsWay(member: CardMember, which: (about: NonNullable<TeamMessage['about']>) => boolean): boolean {
    const key = keyOf(member.runtime, member.sessionId)
    return this.#telling.has(key) || (this.#pending.get(key)?.some((one) => one.errand?.about !== undefined && which(one.errand.about)) ?? false)
  }

  /** One fix whose changes somebody has not heard of, with nothing on its way to tell them: each such member once, and the reviews it is about. */
  #unheard(cards: readonly Intent[], card?: number): { readonly fix: Intent; readonly members: readonly { readonly to: CardMember; readonly reviews: readonly Intent[] }[] } | null {
    const rows = cards.flatMap((review) => this.#unheardOf(cards, review)
      .filter((to) => !this.#onItsWay(to, (about) => about.reviews?.includes(review.id) ?? false))
      .map((to) => ({ review, to })))
    const id = card ?? rows[0]?.review.ask?.unheard?.fix
    const members = new Map<string, { readonly to: CardMember; readonly reviews: Intent[] }>()
    for (const { review, to } of rows.filter((one) => one.review.ask?.unheard?.fix === id)) {
      const key = keyOf(to.runtime, to.sessionId)
      members.set(key, { to, reviews: [...members.get(key)?.reviews ?? [], review] })
    }
    const fix = cards.find((one) => one.id === id)
    return fix && members.size > 0 ? { fix, members: [...members.values()] } : null
  }

  /** Where the review of this Team's commits stands, for its page. Null when none is owed. */
  async reviewStanding(room: string, cards: readonly Intent[] = this.#board(room)?.intents ?? []): Promise<TeamReviewStanding | null> {
    const board = this.#board(room)
    if (!board) return null
    const unread = await this.#unread(board, cards)
    const first = unread.find((one) => !this.#onReview(one.peer, one.review))
    const unheard = first || this.#flows?.hasRun?.(room) ? null : this.#unheard(cards)
    if (unheard) {
      return { state: 'unheard', card: unheard.fix.id, by: unheard.members.map(({ to }) => this.#nameOn(board, this.#memberOr(board, to))).join(' and ') }
    }
    if (first ?? unread[0]) {
      const { peer, card } = (first ?? unread[0])!
      return { state: first ? 'waiting' : 'reading', card: card.id, by: this.#nameOn(board, peer) }
    }
    if (!cards.some((one) => one.ask) || this.#flows?.hasRun?.(room)) return null
    const last = new Map<string, Intent>()
    for (const card of cards) {
      const reader = card.ask?.kind === 'review' && card.state === 'done' ? card.ask.for[0] : undefined
      if (reader) last.set(keyOf(reader.runtime, reader.sessionId), card)
    }
    for (const card of last.values()) {
      const peer = this.#membersOf(board, this.#port.peers()).find((one) => membersOfAsk(card).some((member) => sameMember(member, one)))
      // A fix still open is work under way; one the person set aside is their answer; a newer commit has a review of its own.
      if (peer && card.outcome === 'request-changes' && !fixedSince(cards, card.ask!.commit) &&
        !cards.some((one) => one.ask?.kind === 'fix' && one.dependsOn.includes(card.id) && one.state !== 'done')) {
        return { state: 'sent-back', card: card.id, by: this.#nameOn(board, peer) }
      }
    }
    return null
  }

  /** The person's press: every reviewer that has not read the newest commit is given its card and asked, in their name. */
  async askReview(room: string): Promise<void> {
    const board = this.#mutableBoardById(room)
    const unread = await this.#unread(board, board.intents)
    if (unread.length === 0) throw new Error('There is nothing waiting for a review on this Team.')
    this.#assertMutable(board)
    const author = this.#userActor()
    const failed: string[] = []
    const asked = new Set<string>()
    for (const { peer, card, review: given } of unread) {
      if (this.#onReview(peer, given)) continue
      // The person's word starts the count again.
      const review = given ?? this.#openReview(board, card, peer, 1, author)
      const key = keyOf(peer.runtime, peer.sessionId)
      const now = this.#memberOr(board, peer)
      // Its turn has begun with the first of these, so the next waits for that turn. One that was not reached is tried afresh.
      const why = await this.#postTo(board, author, asked.has(key) ? { ...now, busy: true } : now, reviewWords(review, review.state === 'claimed'), { about: { card: review.id }, round: null, moot: () => {
        const one = this.#boards.get(room)?.intents.find((card) => card.id === review.id)
        return !one || one.state === 'done' || one.state === 'abandoned' || !membersOfAsk(one).some((member) => sameMember(member, peer))
      } })
      if (why) failed.push(`${this.#nameOn(board, peer)} could not be asked: ${why}`)
      else asked.add(key)
    }
    await this.#commit(board)
    if (failed.length > 0) throw new Error(failed.join(' '))
  }

  /** The person's other press: those that have not heard of the changes this card is to fix are told, each once, in their name. */
  async tellFix(room: string, card: number): Promise<void> {
    const board = this.#mutableBoardById(room)
    const unheard = this.#unheard(board.intents, card)
    if (!unheard) throw new Error(`Everybody has heard of card #${card}, or it is finished.`)
    this.#assertMutable(board)
    const failed: string[] = []
    for (const { to, reviews } of unheard.members) {
      const peer = this.#memberOr(board, to)
      const errand = this.#errandAbout(board, to, { card, reviews: reviews.map((one) => one.id) })
      const why = await this.#postTo(board, this.#userActor(), peer, fixWords(reviews, unheard.fix), { ...errand, round: null })
      if (why) failed.push(`${this.#nameOn(board, peer)} could not be told: ${why}`)
    }
    await this.#commit(board)
    if (failed.length > 0) throw new Error(failed.join(' '))
  }

  async release(
    intentId: number,
    args: { reason?: string; blocked?: boolean; forPerson?: boolean },
    scope: TeamCallScope,
  ): Promise<string> {
    const caller = this.#caller(scope)
    const board = this.#boardOf(caller)
    const key = cardSaveKey(board.id, intentId)
    for (let pending = this.#cardSaves.get(key); pending; pending = this.#cardSaves.get(key)) await pending.saved
    if (this.#boardOf(this.#caller(scope)) !== board) return 'Refused: you left this room before the release could be made.'
    this.#assertMutable(board)
    const intent = board.intents.find((entry) => entry.id === intentId)
    if (intent?.hostStep) return 'Refused: only the host may release this Flow card.'
    if (!intent) return `There is no card #${intentId}.`
    if (
      intent.state !== 'claimed' ||
      !intent.claim ||
      intent.claim.runtime !== caller.runtime ||
      intent.claim.sessionId !== caller.sessionId
    ) {
      return `Refused: you do not hold #${intentId}.`
    }
    const reason = args.reason?.trim() || null
    const undo = this.#undoFor(board, [intentId])
    if (args.blocked) {
      this.#patchIntent(board, intentId, {
        state: 'blocked',
        claim: null,
        blockedReason: reason,
        // Blocked by a decision, not by the dependency graph: a completed
        // dependency must not silently put this back in play.
        blockedBy: 'hand',
        blockedByAgent: { runtime: caller.runtime, sessionId: caller.sessionId, ...(args.forPerson ? { forPerson: true } : {}) },
      })
      this.#signal(board, this.#actorOf(board, caller), 'blocked', intent, reason)
    } else {
      this.#patchIntent(board, intentId, { state: 'open', claim: null, blockedBy: null })
      this.#signal(board, this.#actorOf(board, caller), 'released', intent, reason)
    }
    undo.mark()
    const failure = await this.#saveCard(board, intent, undo)
    if (failure) return `Refused: #${intentId} could not be saved, so it was not released — ${failure.message}. Call release_claim again once the board can be saved.`
    this.#port.audit({
      runtime: caller.runtime,
      sessionId: caller.sessionId,
      cwd: caller.cwd,
      kind: 'team/intent',
      decision: args.blocked ? 'blocked' : 'released',
    })
    return args.blocked && args.forPerson
      ? `Released #${intentId} as waiting for a person. Its files are free again; it stays blocked until they answer.`
      : `Released #${intentId}. Its files are free again.`
  }

  async handoff(intentId: number, scope: TeamCallScope): Promise<string> {
    const caller = this.#caller(scope)
    const board = await this.#boardOf(caller)
    const intent = board.intents.find((entry) => entry.id === intentId)
    if (!intent) return `There is no card #${intentId}.`
    if (this.#embargoed(board, caller).has(intentId)) {
      return `Refused: #${intentId} belongs to a review round that is still open. What its reviewer left is released when the round closes.`
    }
    if (intent.handoff) {
      return `Context package for #${intentId} — ${intent.title}:\n\n${intent.handoff}`
    }
    if (intent.note) {
      return `#${intentId} left no context package, only a note: ${intent.note}`
    }
    return `#${intentId} has no context package${intent.state === 'done' ? ' — it finished without leaving one' : ' yet; it is not done'}.`
  }

  async status(scope: TeamCallScope): Promise<string> {
    const caller = this.#caller(scope)
    /* The caller's room, and only that: this list is what an agent reads to
       learn who it may address, and it may address its own members. A caller
       in no room is told so rather than shown the folder. */
    const board = this.#roomOf(caller.runtime, caller.sessionId)
    if (!board) return NOT_ON_TEAM
    const peers = this.#membersOf(board, this.#port.peers())
    const lines: string[] = []
    for (const peer of peers) {
      const you = peer.runtime === caller.runtime && peer.sessionId === caller.sessionId
      const claims = board.intents
        .filter(
          (intent) =>
            intent.state === 'claimed' &&
            intent.claim?.runtime === peer.runtime &&
            intent.claim.sessionId === peer.sessionId,
        )
        .map((intent) => `#${intent.id} ${intent.title}`)
      lines.push(
        // Named the way the room names it, because this list is what an agent
        // reads to learn who it can address. Rendering the conversation title
        // instead gave two untitled Cursor members the same "(untitled) —
        // Cursor" row, so the roster offered no unique recipient at all — in
        // exactly the multi-member room the nicknames exist for — while
        // `agent_message` was already resolving those nicknames happily.
        /* `not open` rather than `idle`: both are reachable — a message
           reopens a conversation the desk is not holding — but they are not
           the same fact, and an agent deciding who to hand something to
           deserves to know which of its peers is warm. */
        `- ${this.#nameOn(board, peer)}${you ? ' (you)' : ''} · ${peer.here ? (peer.busy ? 'working' : 'idle') : 'not open'}${claims.length > 0 ? ` · holds ${claims.join(', ')}` : ''}`,
      )
    }
    const team =
      lines.length > 0
        ? `On this board:\n${lines.join('\n')}`
        : 'Nobody else is in this room.'
    const counts = board ? ` ${this.#counts(board)}.` : ' The board is empty.'
    if (board) this.#saveRoster(board)
    // A Seat that reads its board before its order arrives learns what the Team is for here, not only its card titles.
    const named = board.name?.trim() ? `Team: ${board.name.trim()}\n` : ''
    return `${named}${team}\n${counts} Address a message by its room name with agent_message; list work with list_intents.`
  }

  /**
   * A message from the calling conversation's Agent to the person — news for
   * the inbox, or a decision it is waiting on for its own composer.
   *
   * Not a room verb: an Agent alone in a conversation has as much reason to
   * say "done, and here is what I found" as one on a board. Bounded, because
   * a desk of Agents that can each interrupt the person is a desk nobody can
   * read: short words, a few messages in ten minutes per conversation, and
   * the person's setting has the last word on where, and whether, it shows.
   */
  async notify(input: PersonNoticeInput, scope: TeamCallScope): Promise<string> {
    const caller = this.#caller(scope)
    const audit = (decision: string): void =>
      this.#port.audit({ runtime: caller.runtime, sessionId: caller.sessionId, cwd: caller.cwd, kind: 'person/notice', decision })
    const title = (input.title ?? '').trim().slice(0, PERSON_NOTICE_TITLE)
    if (title === '') {
      audit('refused-empty')
      return 'Refused: the message has no title.'
    }
    const key = keyOf(caller.runtime, caller.sessionId)
    const now = Date.now()
    // Every call is a natural point to drop what the window has fully cleared
    // — a conversation that sends once and is never seen again would
    // otherwise leave its entry in this map, forever, for the life of the
    // host. Swept here rather than on a timer, since the map is only ever
    // read at a call like this one.
    for (const [otherKey, timestamps] of this.#personNotices) {
      const kept = timestamps.filter((at) => now - at < PERSON_NOTICE_WINDOW_MS)
      if (kept.length === 0) this.#personNotices.delete(otherKey)
      else if (kept.length !== timestamps.length) this.#personNotices.set(otherKey, kept)
    }
    const recent = this.#personNotices.get(key) ?? []
    if (recent.length >= PERSON_NOTICE_LIMIT) {
      audit('refused-rate')
      return `Refused: this conversation has already told the person ${PERSON_NOTICE_LIMIT} things in the last ten minutes. Put the rest in your reply, or send one message that sums it up later.`
    }
    this.#personNotices.set(key, [...recent, now])
    const where = input.where === 'composer' ? 'composer' : 'inbox'
    const body = input.body?.trim().slice(0, PERSON_NOTICE_BODY)
    const task = input.task?.trim().slice(0, PERSON_NOTICE_TASK)
    this.#port.notifyPerson?.({
      // `now` alone collides when the same conversation calls twice inside
      // one millisecond — two genuinely different messages would then share
      // one id, and whichever the inbox or the composer keeps by id would
      // silently drop the other.
      id: `${key}:${now}:${(this.#noticeSeq += 1)}`,
      from: { runtime: caller.runtime, sessionId: caller.sessionId, name: caller.seatedAs ?? caller.title ?? caller.agent },
      where,
      title,
      ...(body ? { body } : {}),
      ...(task ? { task } : {}),
      at: now,
    })
    audit(`sent-${where}`)
    return where === 'composer'
      ? 'Sent. It shows on this conversation\'s composer until the person answers or puts it away — unless their settings keep such messages in the inbox or turn them off.'
      : 'Sent. It waits in the person\'s inbox until they read it — unless their settings turn such messages off.'
  }

  async send(
    args: { to: string; text: string; wake?: boolean },
    scope: TeamCallScope,
  ): Promise<string> {
    const caller = this.#caller(scope)
    /* Its own room's board. A message is addressed within a room, so a sender
       in none has nobody to address — and one in a room can reach that room's
       members and no others, which is what having several rooms in a project
       has to mean. */
    const board = this.#roomOf(caller.runtime, caller.sessionId)
    if (!board) return NOT_ON_TEAM
    this.#assertMutable(board)
    // Declared before the first refusal, not after the last guard. Six paths
    // used to return above the point where this was created — board-only,
    // empty, oversized, unknown recipient, repeat, rate limit — so the
    // attempts most worth having a record of were the ones with none, and
    // the promise that every agent message reaches the audit was true only
    // of the messages that succeeded.
    const audit = (decision: string): void => {
      this.#port.audit({
        runtime: caller.runtime,
        sessionId: caller.sessionId,
        cwd: caller.cwd,
        kind: 'team/message',
        decision,
      })
    }
    const recorded = async (answer: string, unsaved = answer, pending?: TeamMessage): Promise<string> => {
      const write = this.#commit(board)
      if (pending && write) return this.#pendingMailReceipt(board, pending, write, answer, unsaved)
      const failure = await write
      // Delivery and the room's record are separate facts. A receiver that
      // already got the message must not be sent it a second time.
      return failure ? `${unsaved} The room could not save the message record: ${failure.message}` : answer
    }
    if (!board.messaging) {
      // The sender learns it was muted either way. Whether the *user* learns
      // it is the setting: without a row, the one thing this surface implies
      // rather than shows is that nobody tried to talk.
      audit('refused-board-only')
      const answer = 'Refused: this board is in board-only mode — claims and signals, no messages. The user can turn messaging on in Chat’s Send to menu.'
      if (this.#settings.recordMutedAttempts) {
        const attempted = (args.text ?? '').trim()
        if (attempted !== '') {
          this.#message(board, {
            from: this.#actorOf(board, caller),
            to: null,
            text: attempted.slice(0, this.#settings.messageChars),
            state: 'refused',
            reason: 'board-only is on, so this was not sent. Claims and signals continue.',
          })
          return recorded(answer)
        }
      }
      return answer
    }
    const text = (args.text ?? '').trim()
    if (text === '') {
      audit('refused-empty')
      return 'Refused: the message is empty.'
    }
    // A blind review round is blind in the channel too: nothing out of it, and nothing into it, until it closes.
    if (this.#inBlindRound(board, caller.runtime, caller.sessionId)) {
      audit('refused-blind-round')
      return 'Refused: your review round is still open and blind, so you cannot message anyone until it closes. Record what you found with the finding tools.'
    }
    if (text.length > this.#settings.messageChars) {
      audit('refused-too-long')
      return `Refused: the message is ${text.length} characters; the limit is ${this.#settings.messageChars}. Put long material on the board as a context package instead.`
    }

    // Routing stays inside the sender's board. Reaching another project's
    // conversation by name would bypass that board's own messaging switch
    // and inbound policy, and a failed guess must not read back the global
    // roster — what is reachable is exactly what shares this board.
    const resolved = await this.#resolve(args.to, caller, board)
    if ('refusal' in resolved) {
      this.#message(board, {
        from: this.#actorOf(board, caller),
        to: null,
        text,
        state: 'refused',
        reason: resolved.refusal,
      })
      audit('refused-unknown-recipient')
      return recorded(`Refused: ${resolved.refusal}`)
    }
    const peer = resolved.peer
    if (this.#inBlindRound(board, peer.runtime, peer.sessionId)) {
      this.#message(board, {
        from: this.#actorOf(board, caller),
        to: null,
        text,
        state: 'refused',
        reason: 'the recipient is reviewing in a blind round that is still open',
      })
      audit('refused-blind-round')
      return recorded(`Refused: ${args.to} is reviewing in a blind round that is still open. Messages reach it once the round closes.`)
    }
    const address = {
      runtime: peer.runtime,
      sessionId: peer.sessionId,
      title: peer.title ?? peer.agent,
      nickname: this.#nameOn(board, peer),
    }

    // The loop guards, in the order that names the real problem first. Their
    // state is recorded only when a message is *accepted* — a transient
    // failure must not read back "you already sent exactly this" about a
    // text that never arrived.
    const pair = `${keyOf(caller.runtime, caller.sessionId)} ${keyOf(peer.runtime, peer.sessionId)}`
    const now = Date.now()
    const last = this.#lastText.get(pair)
    if (last && last.text === text && now - last.at < REPEAT_WINDOW_MS) {
      audit('refused-repeat')
      return 'Refused: you already sent exactly this message to that conversation. It was accepted once; repeating it is a loop, not emphasis.'
    }
    const recent = (this.#recent.get(pair) ?? []).filter((at) => now - at < RATE_WINDOW_MS)
    if (recent.length >= this.#settings.rateLimit) {
      audit('refused-rate-limit')
      return `Refused: rate limit — ${this.#settings.rateLimit} messages to one conversation per minute. Put shared state on the board instead of chatting.`
    }
    const accept = (): void => {
      this.#recent.set(pair, [...recent, now])
      this.#lastText.set(pair, { text, at: now })
    }

    const ceiling = caller.ceiling?.level ?? null
    const asked = ceiling ? agentMessageCeilingNotice(ceiling) : null
    const envelope = wrapContext(
      this.#messageSource(board, caller),
      `${text}\n\n${AGENT_MESSAGE_NOTICE}${asked ? ` ${asked}` : ''}`,
    )
    const from: TeamSender = { runtime: caller.runtime, sessionId: caller.sessionId, name: this.#nameOn(board, caller) }
    const record = (state: TeamMessage['state'], reason: string | null = null): TeamMessage => {
      return this.#message(board, {
        from: this.#actorOf(board, caller),
        to: address,
        text,
        state,
        reason,
        envelope,
      })
    }

    // Safety rule 2, at the grain the host can see: a sender denied an
    // approval this turn does not get a direct line to a peer that might
    // not be. The message is held for the user, with the reason on it.
    if (this.#deniedInTurn.has(keyOf(caller.runtime, caller.sessionId))) {
      accept()
      audit('held-after-denial')
      const entry = record('held', 'Held automatically: the sender was denied an approval this turn. Release it if relaying is fine.')
      return recorded('Held: you were denied an approval this turn, so this message waits for the user to release it. Permission does not travel through a teammate.', 'Held in memory after the approval was denied.', entry)
    }

    const inbound = this.#inbound.get(keyOf(peer.runtime, peer.sessionId)) ??
      (this.#port.unattendedInbound?.(board.id) ? 'accept' : this.#settings.inboundDefault)
    if (inbound === 'refuse') {
      audit('refused-inbound')
      record('refused', 'That conversation refuses inter-agent messages.')
      return recorded('Refused: that conversation refuses inter-agent messages. Leave what matters on the board.')
    }
    if (inbound === 'hold') {
      accept()
      audit('held')
      const entry = record('held', 'The user releases held messages from the Team panel.')
      return recorded('Held: that conversation holds inter-agent messages for the user to release. It is visible in their Team panel now.', 'Held in memory for the user to release.', entry)
    }

    // A message written in a turn the desk started belongs to the same chain, so passing work on by hand does not restart it.
    const chain = this.#errands.get(keyOf(caller.runtime, caller.sessionId))?.round ?? null
    const onward: Errand | undefined = chain === null ? undefined : { round: chain }
    if (!peer.busy) {
      try {
        await this.#sendOn(peer, onward, () => this.#port.send(
          peer.runtime,
          peer.sessionId,
          envelope,
          () => this.#deliveryAllowed(board, caller, peer),
          from,
        ))
      } catch (error) {
        audit('send-failed')
        record('refused', `Sending failed: ${errorText(error)}`)
        return recorded(`Refused: sending failed — ${errorText(error)}. The guards were not charged; you may retry.`)
      }
      accept()
      audit('delivered')
      record('delivered', null)
      this.#owe(peer, this.#actorOf(board, caller), [board.id])
      /* Answered in the name it was addressed by, and in the conversation's
         own name when it has one. Saying "Delivered to “Cursor”" to an agent
         that wrote `to: 'Gemini'` reads as having reached somebody else, and
         in a room of three Cursor members the sentence could not say which.
         Naming it *only* by the room name would lose the other half, which is
         the half a titled conversation is known by. */
      const room = this.#nameOn(board, peer)
      const also = peer.title && peer.title !== room ? ` (“${peer.title}”)` : ''
      return recorded(`Delivered to ${room}${also}. It starts their next turn.`)
    }

    if (args.wake && peer.canSteer) {
      try {
        await this.#port.steer(
          peer.runtime,
          peer.sessionId,
          envelope,
          () => this.#deliveryAllowed(board, caller, peer),
          from,
        )
      } catch (error) {
        audit('steer-failed')
        record('refused', `Steering failed: ${errorText(error)}`)
        return recorded(`Refused: steering failed — ${errorText(error)}. The guards were not charged; you may retry.`)
      }
      accept()
      audit('steered')
      record('delivered', 'steered into the running turn')
      return recorded(`Delivered into “${peer.title ?? peer.agent}”'s running turn.`)
    }

    const waiting = this.#pending.get(keyOf(peer.runtime, peer.sessionId)) ?? []
    if (waiting.length >= PENDING_LIMIT) {
      audit('refused-backlog')
      record('refused', `${PENDING_LIMIT} messages are already waiting on that conversation.`)
      return recorded(`Refused: ${PENDING_LIMIT} messages are already waiting on that conversation. The board is the place for state; messages are for surprises.`)
    }
    accept()
    audit('queued')
    const entry = record('queued', null)
    this.#enqueue(peer, entry.id, [board.id], envelope, false, from, onward)
    const why = args.wake
      ? `${peer.agent} cannot take input mid-turn, so it is queued instead`
      : 'it is queued'
    return recorded(`Queued: “${peer.title ?? peer.agent}” is mid-turn, so ${why} — read when the turn ends.`, 'Queued for delivery in memory.', entry)
  }

  /** A held or queued send answers from the write that actually recorded its disposition. */
  async #pendingMailReceipt(
    board: Board, pending: TeamMessage, write: Promise<Error | null>, answer: string, unsaved: string,
  ): Promise<string> {
    let adopted: Promise<Error | null> | undefined
    let disposition: TeamMessage | undefined
    const refusal = new Promise<Error | null>(resolve => {
      this.#sendingMail.set(pending.id, { pending, follow(release, result) {
        if (adopted) return
        adopted = release
        disposition = result
        resolve(release)
      } })
    })
    try {
      const failure = await Promise.race([write, refusal])
      // An earlier claim write may have carried this send before the same operation reached its mail.
      const departure = [...this.#departingSeats.get(board.id)?.values() ?? []].find(({ seat }) => mailForDepartingSeat(pending, seat.session))
      const releaseError = await (adopted ?? departure?.saved)
      const saved = this.#port.committedBoard?.(board.id)?.channel.find(row => row.id === pending.id)
      // A settled row can age out of a full channel in the very write that acknowledged it.
      const actual = saved?.kind === 'message' ? saved : !releaseError ? disposition : undefined
      if (actual?.state === 'refused') return `Refused: ${actual.reason ?? 'The message was not delivered.'}`
      if (actual?.state === 'delivered') return `Delivered to ${pending.to?.nickname ?? 'the conversation'}.`
      if (releaseError && (adopted || !this.#goalMembership(board.id)?.seats.some(member => member.id === departure?.seat.id))) {
        return `Refused: the Seat was released, but the room could not save the message refusal: ${releaseError.message}`
      }
      if (actual) {
        if (actual.state === pending.state) return answer
        return actual.state === 'held'
          ? `Held: ${actual.reason ?? 'The message is waiting for the user to release it.'}`
          : `Queued for ${pending.to?.nickname ?? 'the conversation'}.`
      }
      return failure ? `${unsaved} The room could not save the message record: ${failure.message}` : answer
    } finally {
      this.#sendingMail.delete(pending.id)
    }
  }

  /**
   * Notes that a conversation's next turn is an answer to someone.
   *
   * The room shows that answer when the turn ends; it is never sent back.
   * Sending it would wake the asker, whose reply would wake the receiver, and
   * two agents talking to each other forever on the user's tokens is the
   * failure this feature is designed against before any other.
   */
  #owe(peer: TeamPeer, asker: TeamActor, roots: readonly string[]): void {
    /* Recorded even when answers in the room are switched off. The debt is a
       fact about the room — this member was asked something and has not
       answered yet — and it is what lets the room say so when the turn dies
       instead. Only the *answer* is a preference; a member disappearing is
       not, and gating the debt here made the notice impossible to write for
       exactly the people who had turned the chatter down. */
    this.#owed.set(keyOf(peer.runtime, peer.sessionId), { asker, roots })
  }

  /**
   * Puts a woken conversation's answer in the room, addressed to whoever
   * asked, and marked `shown` — it is in the channel and in nobody's context.
   * One answer per delivery: the debt is cleared whether or not the turn
   * produced anything worth showing, so a later turn the user started does
   * not get posted as though it were a reply.
   */
  #show(
    runtime: RuntimeId,
    sessionId: string,
    answer: string | undefined,
    failure?: TeamTurnFailure,
  ): void {
    const key = keyOf(runtime, sessionId)
    const owed = this.#owed.get(key)
    if (!owed) return
    // Cleared on the turn that ended, answer or none: a turn that said
    // nothing has still answered, and the debt must not roll forward onto
    // whatever the user asks next.
    this.#owed.delete(key)
    const text = (answer ?? '').trim()
    const peer = this.#port.peers().find((p) => p.runtime === runtime && p.sessionId === sessionId)

    /*
     * A turn that died still has to be reported.
     *
     * This is the case the room used to lose entirely: the member was asked,
     * it worked, its usage window ran out, and the debt above was written off
     * without a word. Two of three reviews would appear and the third would
     * simply never exist — no row, no reason, nothing to distinguish "still
     * reading" from "stopped forty minutes ago". A notice is written before
     * the answer path, and outside the `answersInRoom` gate, because it is
     * not an answer: it is the room losing a member.
     */
    if (failure && text === '') {
      for (const root of owed.roots) {
        const board = this.#boards.get(root)
        if (!board) continue
        this.#notice(board, {
          about: peer
            ? this.#actorOf(board, peer)
            : { kind: 'agent', runtime, sessionId, title: '' },
          cause: failure.cause,
          text: failure.message,
        })
        this.#commit(board)
      }
      return
    }
    if (text === '' || !this.#settings.answersInRoom) return
    for (const root of owed.roots) {
      const board = this.#boards.get(root)
      if (!board) continue
      /* Built through `#actorOf` like every other entry, so the answer carries
         the room name too. It used to build its own actor from the peer's
         title, which is empty for an ACP conversation — so a room of three
         Cursor members showed three answers all attributed to "Cursor", the
         exact reading the nickname exists to prevent. A peer that has since
         gone still gets a row: the fallback keeps the shape rather than the
         name. */
      this.#message(board, {
        from: peer
          ? this.#actorOf(board, peer)
          : { kind: 'agent', runtime, sessionId, title: '' },
        to:
          owed.asker.kind === 'agent'
            ? {
                runtime: owed.asker.runtime,
                sessionId: owed.asker.sessionId,
                title: owed.asker.title,
                ...(owed.asker.nickname ? { nickname: owed.asker.nickname } : {}),
              }
            : null,
        text: text.slice(0, this.#settings.messageChars),
        state: 'shown',
        reason: null,
      })
      this.#commit(board)
    }
  }

  /** Who sent the message a delivery just landed — the one owed the answer. */
  #askerOf(roots: readonly string[], entryId: string): TeamActor | null {
    for (const root of roots) {
      const board = this.#boards.get(root)
      const entry = board?.channel.find((one) => one.id === entryId)
      if (entry && entry.kind === 'message') return entry.from
    }
    return null
  }

  // ------------------------------------------------------------- host signals

  /**
   * The host thinks a conversation's turn just ended — and says so twice for
   * one turn, because `turn/completed` and the trailing idle status both
   * nudge. Deliveries are single-flighted per receiver: one nudge drains,
   * a concurrent one leaves, and at most one message goes out per call —
   * the next waits for the turn *this* delivery starts to end.
   */
  async onTurnEnded(
    runtime: RuntimeId,
    sessionId: string,
    /**
     * Present only on `turn/completed`, which is the signal that actually
     * knows what the turn said. The trailing idle nudge passes nothing and
     * must not be mistaken for a turn that answered with silence.
     */
    completed?: { readonly turn?: string; readonly answer?: string; readonly failure?: TeamTurnFailure },
  ): Promise<void> {
    const key = keyOf(runtime, sessionId)
    if (completed?.turn) {
      for (const board of this.#boards.values()) {
        const seat = this.#seatForSession(board.id, runtime, sessionId)
        if (seat) this.#memberWaits.get(board.id)?.ended(
          String(seat.id),
          completed.turn,
          completed.failure?.message ?? null,
        )
        if (seat) this.#memberWaits.get(board.id)?.cancel(String(seat.id))
      }
    }
    /* A turn ending is the strongest evidence there is that a conversation is
       alive, so it renews whatever that conversation holds — including through
       a long turn that touched the board only at the start. */
    const holder = this.#port
      .peers()
      .find((peer) => peer.runtime === runtime && peer.sessionId === sessionId)
    if (holder) {
      for (const board of this.#boards.values()) {
        if (this.#renew(board, holder)) this.#commit(board)
      }
    }
    if (completed) {
      this.#show(runtime, sessionId, completed.answer, completed.failure)
      this.#errands.delete(key)
      // A review left unread by this turn is waiting again, and the Team's page has to be told: nothing else changed.
      for (const board of this.#boards.values()) {
        if (board.intents.some((one) => one.ask?.kind === 'review' && (one.state === 'open' || one.state === 'claimed') &&
          membersOfAsk(one).some((member) => member.runtime === runtime && member.sessionId === sessionId))) void this.#commit(board, false)
      }
    }
    // The turn is over; its denials no longer gate the sender's mail.
    this.#deniedInTurn.delete(key)
    await this.#drainMail(runtime, sessionId, key)
  }

  async #drainMail(runtime: RuntimeId, sessionId: string, key: SessionKey): Promise<void> {
    if (this.#draining.has(key)) return
    // Before anything is taken off the queue: a row from a room this
    // conversation is no longer in must never be sent.
    this.#dropCrossRoom(key)
    const waiting = this.#pending.get(key)
    if (!waiting || waiting.length === 0) return
    this.#draining.add(key)
    try {
      // Re-read liveness *inside* the flight: the state that made the nudge
      // fire is not necessarily the state now.
      const receiver = () => this.#port.peers().find((p) => p.runtime === runtime && p.sessionId === sessionId)
      const initial = receiver()
      if (!initial || initial.busy || initial.queuedByUser > 0) return
      const next = waiting[0]
      if (!next) return
      /* The card was taken while this waited, so a turn for it would be spent on nothing. The row goes with it: the
         channel already says who took the card. */
      if (next.errand?.moot?.()) {
        waiting.shift()
        if (waiting.length === 0) this.#pending.delete(key)
        this.#withdraw(next)
        if (waiting.length > 0) queueMicrotask(() => { void this.#drainMail(runtime, sessionId, key) })
        return
      }
      // A send can reach the agent before its receipt comes back. Save that
      // possibility first, leaving the pending entry cancellable during the write.
      const writes = this.#updateEntry(next.roots, next.entryId, { deliveryStarted: true }, true)
      const failure = (await Promise.all(writes)).find(error => error !== null)
      const current = this.#pending.get(key)
      if (current?.[0] !== next) {
        // The head was settled during the write. Pick up any surviving mail.
        if (current?.length) queueMicrotask(() => { void this.#drainMail(runtime, sessionId, key) })
        return
      }
      const peer = receiver()
      if (writes.length && !failure && peer && (peer.busy || peer.queuedByUser > 0)) {
        this.#updateEntry(next.roots, next.entryId, { deliveryStarted: false })
        return
      }
      current.shift()
      if (current.length === 0) this.#pending.delete(key)
      if (failure || !writes.length || !peer) {
        this.#updateEntry(next.roots, next.entryId, {
          state: 'refused',
          reason: failure || !writes.length
            ? 'The desk could not save the delivery attempt. The message was not sent.'
            : 'The conversation closed before the message was read.',
        })
        return
      }
      try {
        const original = this.#askerOf(next.roots, next.entryId)
        const board = next.roots.map((root) => this.#boards.get(root)).find(Boolean)
        await this.#sendOn(peer, next.errand, () => this.#port.send(
          runtime,
          sessionId,
          next.envelope,
          original?.kind === 'agent' && board
            ? () => this.#deliveryAllowed(board, original, peer)
            : undefined,
          next.from ?? null,
        ))
        this.#updateEntry(next.roots, next.entryId, { state: 'delivered', reason: null })
        next.errand?.heard?.()
        const asker = this.#askerOf(next.roots, next.entryId)
        if (asker) this.#owe(peer, asker, next.roots)
      } catch (error) {
        this.#updateEntry(next.roots, next.entryId, {
          state: 'refused',
          reason: `Sending failed: ${errorText(error)}`,
        })
      }
    } finally {
      this.#draining.delete(key)
    }
  }

  /** A conversation went away; what waited on it is refused, never dropped. */
  onSessionClosed(runtime: RuntimeId, sessionId: string): void {
    const key = keyOf(runtime, sessionId)
    this.#settle(key, 'The conversation closed before the message was read.')
    // Whatever it proved, it proved about a process that is gone. The same id
    // reattached to a fresh agent has proved nothing yet — see `#used`.
    this.#used.delete(key)
    this.#deletedMembers.delete(key)
    for (const board of this.#boards.values()) {
      const seat = this.#seatForSession(board.id, runtime, sessionId)
      if (seat) this.#memberWaits.get(board.id)?.gone(String(seat.id))
    }
  }

  /** A single conversation process went away while its runtime stayed up. */
  onSessionDetached(runtime: RuntimeId, sessionId: string, reason: string): void {
    const key = keyOf(runtime, sessionId)
    this.#settle(key, reason)
    this.#used.delete(key)
    this.#deletedMembers.delete(key)
    for (const board of this.#boards.values()) {
      const seat = this.#seatForSession(board.id, runtime, sessionId)
      const status = seat && this.#port.memberStatus?.(seat)
      if (seat && status?.turn) this.#memberWaits.get(board.id)?.ended(String(seat.id), status.turn, reason)
    }
  }

  /**
   * A whole runtime went away — its process died, its health failed, its
   * account was removed. Every conversation it was carrying loses its mail.
   *
   * `session/closed` is not enough on its own: `registry.detachAll` takes
   * sessions down without one, so a queued message sat marked `queued`
   * forever, which is precisely the silent non-delivery this surface exists
   * to prevent — and it contradicted the documented restart behaviour, which
   * promises that what could not be delivered is refused with a reason.
   */
  onRuntimeDetached(runtime: RuntimeId, reason?: string): void {
    const prefix = `${runtime}\u0000`
    for (const key of [...this.#pending.keys()]) {
      if (!key.startsWith(prefix)) continue
      this.#settle(key, reason ?? 'The agent stopped before the message was read.')
    }
    for (const key of [...this.#owed.keys()]) {
      if (key.startsWith(prefix)) this.#owed.delete(key)
    }
    /* And the evidence that its conversations could reach the board. The whole
       point of witnessing rather than trusting the runtime's advertisement is
       that the answer belongs to a *process*; carrying it across a restart is
       the stale evidence this was built to avoid, one level up. */
    for (const key of [...this.#used]) {
      if (key.startsWith(prefix)) this.#used.delete(key)
    }
    for (const key of [...this.#deletedMembers.keys()]) {
      if (key.startsWith(prefix)) this.#deletedMembers.delete(key)
    }
    for (const board of this.#boards.values()) {
      for (const seat of this.#goalMembership(board.id)?.seats ?? []) {
        if (seat.session.runtime !== runtime) continue
        const status = this.#port.memberStatus?.(seat)
        if (status?.turn) this.#memberWaits.get(board.id)?.ended(
          String(seat.id),
          status.turn,
          reason ?? 'the agent stopped',
        )
      }
    }
  }

  /**
   * Refuses whatever is waiting on one conversation from a room it has left.
   *
   * `#pending` is keyed by the receiver and each row remembers only which
   * board to write the outcome to, so nothing in the delivery path asked
   * whether the receiver was *still there*: a message queued for a busy member
   * who then moved rooms was delivered on its next turn, carrying an envelope
   * out of a board it was no longer on. Called both when membership moves —
   * so the sender learns at once rather than whenever the receiver next
   * finishes something — and again inside the drain, which is the guarantee,
   * because any future path that changes membership passes through neither
   * `joinRoom` nor `leaveRoom` for free.
   *
   * The user's own posts are exempt: their authority does not come from
   * membership, and a message a person released by hand is theirs to place.
   */
  #dropCrossRoom(key: string): void {
    this.#refusePending(
      key,
      (pending) =>
        pending.roots.some((id) => {
          const board = this.#boards.get(id)
          return board !== undefined && !board.members.includes(key as SessionKey)
        }),
      'They left the room before the message was read.',
    )
  }

  /**
   * Refuses the pending rows for one receiver that a predicate picks out.
   *
   * Kept general because the two callers differ only in *which* rows, and the
   * one that did not go through here got it wrong: deleting a room called
   * `#settle`, which is receiver-wide, so a message the user had queued in a
   * different room was refused by a delete that had nothing to do with it and
   * never reached the agent it was written for.
   *
   * The user's own posts and hand-released messages are exempt throughout:
   * their authority does not come from membership, so neither a move nor a
   * delete unwrites them.
   */
  #refusePending(
    key: string,
    doomed: (pending: PendingDelivery) => boolean,
    reason: string,
  ): void {
    const waiting = this.#pending.get(key)
    if (!waiting || waiting.length === 0) return
    const kept: PendingDelivery[] = []
    for (const pending of waiting) {
      if (pending.byUser || !doomed(pending)) {
        kept.push(pending)
        continue
      }
      this.#updateEntry(pending.roots, pending.entryId, { state: 'refused', reason })
    }
    if (kept.length === waiting.length) return
    if (kept.length === 0) this.#pending.delete(key)
    else this.#pending.set(key, kept)
  }

  /** Refuses everything waiting on one conversation, with the reason why. */
  #settle(key: string, reason: string): void {
    this.#deniedInTurn.delete(key)
    this.#errands.delete(key)
    this.#owed.delete(key)
    const waiting = this.#pending.get(key)
    if (!waiting) return
    this.#pending.delete(key)
    const writes = new Set<Promise<Error | null>>()
    for (const pending of waiting) {
      for (const save of this.#updateEntry(pending.roots, pending.entryId, { state: 'refused', reason })) writes.add(save)
    }
    if (writes.size) {
      const prior = this.#mailRefusals.get(key)
      if (prior) writes.add(prior)
      const saved = Promise.all(writes).then(results => results.find(error => error !== null) ?? null)
      this.#mailRefusals.set(key, saved)
      void saved.then(() => {
        if (this.#mailRefusals.get(key) === saved) this.#mailRefusals.delete(key)
      })
    }
  }

  /**
   * The user denied this conversation an approval, mid-turn. Until that turn
   * ends its outbound messages are held — see the rule at `#deniedInTurn`.
   */
  noteDenial(runtime: RuntimeId, sessionId: string): void {
    this.#deniedInTurn.add(keyOf(runtime, sessionId))
  }

  // ------------------------------------------------------------------ innards

  /**
   * The raw projection: every claim's `dirtyPaths` intact. This is what a
   * save carries — `#commit` and `goalPlaneWrite` both build the document a
   * Goal persists from this, and a restart must read the same snapshot back
   * (#1049) — so it must never run through `cardsForWire`. A caller handing
   * this to a renderer strips it itself: `stateFor`, `states`, `roomsFor`
   * do, and `#notify` does for every `team/changed` push.
   */
  #stateOf(board: Board): TeamState {
    return {
      ...(this.#port.capture ? { captured: this.#port.capture() } : {}),
      id: board.id,
      name: board.name,
      updatedAt: board.updatedAt,
      members: [...board.members],
      root: board.root,
      ...(board.cwd && board.cwd !== board.root ? { cwd: board.cwd } : {}),
      intents: [...board.intents],
      channel: [...this.#retainedChannel(board.channel, board.members.length)],
      messaging: board.messaging,
      nicknames: { ...board.nicknames },
      roles: { ...board.roles },
      // What `inboundFor` resolves, for each member of this room.
      inbound: Object.fromEntries(
        board.members.map((key) => [key, this.#inbound.get(key) ?? this.#settings.inboundDefault]),
      ),
      plans: [...board.plans],
      problem: this.#problem,
    }
  }

  /** `#stateOf`, wire-safe: every claim's `dirtyPaths` gone (`cardsForWire`). */
  #wireStateOf(board: Board, source: 'working' | 'committed' = 'committed'): TeamState {
    this.#expireWork(board)
    if (source === 'committed') {
      const saved = this.#committedWireState(board.id)
      if (saved) return saved
    }
    return this.#wireState(this.#stateOf(board))
  }

  #committedWireState(room: string): TeamState | null {
    const saved = this.#port.committedBoard?.(room)
    if (!saved) return null
    const captured = this.#port.capture?.()
    return { ...this.presentGoalBoard(saved), ...(captured ? { captured } : {}), intents: cardsForWire(saved.intents) }
  }

  #wireState(state: TeamState): TeamState {
    return { ...this.#withPaths(state), intents: cardsForWire(state.intents) }
  }

  #withPaths(state: TeamState): TeamState {
    const folderGone = folderGoneAt(state.root)
    const realRoot = folderGone ? undefined : this.#realRootOf(state.root)
    return {
      ...state,
      folderGone,
      ...(realRoot ? { realRoot } : {}),
    }
  }

  #realRootOf(root: string): string | undefined {
    if (!this.#realRoots.has(root)) {
      try {
        const resolved = realpathSync.native(root)
        this.#realRoots.set(root, resolved === root ? null : resolved)
      } catch {
        this.#realRoots.set(root, null)
      }
    }
    return this.#realRoots.get(root) ?? undefined
  }

  /**
   * Every `team/changed` push goes through here, never `this.#port.changed`
   * directly: the state a save just built (`#commit`, `goalPlaneWrite`) is
   * the raw projection, kept whole so the document on disk matches what a
   * restart reads back, and this is the one seam where that same object is
   * made wire-safe before a renderer ever sees it.
   */
  #notify(state: TeamState): void {
    this.#port.changed(this.#committedWireState(state.id) ?? this.#wireState(state))
  }

  /** A room by its id, or nothing. Rooms are made on purpose, never on sight. */
  #board(id: string): Board | undefined {
    return this.#boards.get(id)
  }

  /** The same, for the many call sites that cannot proceed without one. */
  #boardById(id: string): Board {
    const board = this.#boards.get(id)
    if (!board) throw new Error(`There is no room ${id}.`)
    return board
  }

  /**
   * A Goal board is writable only while its durable document says so.
   *
   * This check is synchronous on purpose. The Goal store is the authority,
   * and checking it before touching this projection prevents a rejected
   * persistence write from leaving memory ahead of disk. Legacy standalone
   * boards have no Goal guard and keep their original behaviour.
   */
  #assertMutable(board: Board): void {
    const held = this.#holds.get(board.id)
    if (held) throw new Error(held)
    const allowed = this.#port.canMutateBoard?.(board.id)
    if (allowed && !allowed.ok) throw new Error(allowed.reason)
  }

  #canSaveRoster(board: Board): boolean {
    return !this.#holds.has(board.id) && this.#port.canMutateBoard?.(board.id).ok !== false
  }

  /** A roster read remembers names on writable Teams without counting as activity. */
  #saveRoster(board: Board): void {
    if (this.#canSaveRoster(board)) this.#commit(board, false, undefined, false, true)
  }

  /**
   * Refuses every change to a Goal's board, with `reason`, until the answer
   * is called: the barrier a wrap puts up before it reads the board, so that
   * nothing is added to it between that read and the receipt it writes. In
   * memory only — a wrap interrupted by a restart is finished from its staged
   * receipt, which settles any card it never saw.
   */
  holdBoard(goal: string, reason: string): () => void {
    this.#holds.set(goal, reason)
    let released = false
    return () => {
      if (released) return
      released = true
      if (this.#holds.get(goal) === reason) this.#holds.delete(goal)
    }
  }

  #mutableBoardById(id: string): Board {
    const board = this.#boardById(id)
    this.#assertMutable(board)
    return board
  }

  /**
   * Start a room in a project.
   *
   * A project can hold as many as the work wants, the way it holds sessions,
   * and each gets a board of its own: its own task list, its own members, its
   * own channel. Nothing is created implicitly — a room exists because
   * somebody made one and gave it a name.
   *
   * The root is canonicalised through the host's resolver, the same one
   * `joinRoom` asks. A linked worktree is a real folder with a path of its
   * own, and a room keyed by that path was invisible in a tree that groups a
   * worktree under its project *and* unjoinable, because every conversation
   * in it resolved to a root the room did not have. Identity is decided here,
   * so every caller gets the guarantee rather than each remembering to ask.
   */
  async createRoom(root: string, name: string): Promise<Board> {
    const called = name.trim() || folderOf(root)
    /* A folder in no workspace keeps its own path: the host knows nothing
       about it, and refusing would make a room unmakeable rather than
       correctly keyed. */
    const project = (await this.#port.rootOf(root)) ?? root
    if (root !== project) {
      this.#port.log?.('a room was created with a path differing from its project root', {
        root,
        project,
        name: called,
      })
    }
    const board: Board = {
      id: `room-${Date.now().toString(36)}-${(this.#nextRoom += 1).toString(36)}`,
      name: called,
      updatedAt: Date.now(),
      members: [],
      root: project,
      ...(root !== project ? { cwd: root } : {}),
      nextIntent: 1,
      nextPlan: 1,
      plans: [],
      messaging: true,
      intents: [],
      channel: [],
      nicknames: {},
      roles: {},
      roster: {},
    }
    this.#boards.set(board.id, board)
    this.#commit(board)
    return board
  }

  #nextRoom = 0

  /** The rooms in one project, newest activity first. */
  roomsFor(root: string): readonly TeamState[] {
    return withCanonicalPaths(() => [...this.#boards.values()]
      .filter((board) => sameCanonicalPath(board.root, root))
      .map((board) => this.#wireStateOf(board))
      .sort((a, b) => b.updatedAt - a.updatedAt))
  }

  /**
   * Puts a conversation in a room. It leaves whichever room it was in.
   *
   * Rooms subdivide a project; they never span one. So the two boundaries
   * compose — a room reaches only its members, and its members are only ever
   * conversations from its own project — and this is where the second one is
   * enforced. A membership written down and then filtered out later is worse
   * than a refusal: the rail draws it, and nothing it promises works.
   *
   * The check goes through the host's own resolver rather than comparing
   * paths, because a linked git worktree lives outside the checkout it
   * belongs to and still shares its board.
   */
  async joinRoom(
    id: string,
    runtime: RuntimeId,
    sessionId: string,
    /**
     * What the joining conversation is, when the caller already knows — the
     * host does, because it had to read the conversation to let the join
     * through at all. Written straight into the board's roster so a member
     * added from a stored conversation can be *drawn* immediately, rather
     * than appearing as a key nobody can name until it is next opened.
     */
    card?: RememberedMember,
  ): Promise<void> {
    const board = this.#mutableBoardById(id)
    const key = keyOf(runtime, sessionId)
    this.#deletedMembers.delete(key)
    const live = this.#port
      .peers()
      .find((one) => one.runtime === runtime && one.sessionId === sessionId)
    /* The folder the joining conversation works in, whichever way we know it:
       the live peer when the desk holds one, the caller's card when it does
       not. Checked here rather than trusted from the caller — `team/room/join`
       does its own check with a better sentence, and this one is what makes
       the *method* safe rather than the one caller that happens to be careful.
       A room that accepts a conversation from another project hands it a board
       belonging to work it has never done. */
    const from = live?.cwd ?? card?.cwd ?? null
    if (from !== null) {
      const root = await this.#port.rootOf(from)
      if (root === null || !sameCanonicalPath(root, board.root)) {
        throw new Error(
          `That conversation is working in ${from}, which is outside ${board.root}. A room only holds conversations from its own project.`,
        )
      }
    }
    for (const other of this.#boards.values()) {
      if (other.id === id || !other.members.includes(key)) continue
      this.#assertMutable(other)
      other.members = other.members.filter((one) => one !== key)
      delete other.roster[String(key)]
      this.#commit(other)
    }
    if (card) board.roster[String(key)] = { ...card, model: cleanModel(card.model) }
    else if (live) this.#remember(board, key, live)
    if (!board.members.includes(key)) {
      board.members = [...board.members, key]
    }
    this.#commit(board)
    this.#dropCrossRoom(key)
    // A fresh stay deserves fresh tries; see `TeamPort.membershipChanged`.
    this.#port.membershipChanged(runtime, sessionId)
  }

  /**
   * The person said no to something a member asked, written into every room
   * the member is in. The card that asked leaves once it is answered, and the
   * Team went from "Needs you" back to "Running" with nothing in its record
   * to say a request had been turned down. `request` is what was asked, in
   * the host's words. A room that refuses changes (a wrap's barrier) keeps
   * its record as it is: the answer still reached the agent.
   */
  recordDeclined(runtime: RuntimeId, sessionId: string, request: string): void {
    const key = keyOf(runtime, sessionId)
    for (const board of this.#boards.values()) {
      if (!board.members.includes(key)) continue
      try { this.#assertMutable(board) } catch { continue }
      const remembered = board.roster[String(key)]
      const peer = this.#port.peers().find((one) => one.runtime === runtime && one.sessionId === sessionId)
      this.#notice(board, {
        about: peer ? this.#actorOf(board, peer) : {
          kind: 'agent',
          runtime,
          sessionId,
          title: remembered?.title ?? '',
          ...(board.nicknames[String(key)] ? { nickname: board.nicknames[String(key)]! } : {}),
        },
        cause: 'declined',
        text: request.startsWith('to ') ? `asked ${request}` : `asked “${request}”`,
      })
      this.#commit(board)
    }
  }

  /**
   * A member nothing can reach any more, taken out of every room it is in.
   *
   * The one thing that ends a membership without a person ending it, and it
   * is deliberately not a policy this module decides. Reaching a conversation
   * is the host's — it owns the handles and the agents' error codes — so the
   * host says *when*, having heard the agent's own answer that the id names
   * nothing, or having been refused twice running by an agent that is up.
   * Anything softer than that leaves the member where it is: an agent that is
   * down, or busy, or slow comes back, and so does its conversation.
   *
   * Membership has to be able to end this way now that it is what the roster
   * draws. A room used to hide the unreachable by only ever listing open
   * conversations — which is the same reason every room came back empty after
   * a relaunch — and drawing membership honestly means saying when a member
   * has stopped existing rather than leaving a row nobody can address. The
   * channel is told, because a room that quietly loses a member is a room you
   * cannot trust to have kept the others.
   *
   * `said` is the host's sentence about why, in the agent's own words.
   */
  forget(runtime: RuntimeId, sessionId: string, said: string): void {
    const key = keyOf(runtime, sessionId)
    this.#deletedMembers.delete(key)
    /* Whatever was waiting on this member is not going to be read, and a row
       left saying `queued` is a promise the room can no longer keep — it
       would sit there until a restart rewrote it, which is the one thing
       `load` exists to stop being the only correction. Settled first, while
       the membership those rows were queued under is still on the board.
       `onSessionClosed` has always done this for a conversation that closed;
       a member that can never be reopened is the same event arriving by a
       different route. */
    this.#settle(key, said)
    for (const board of this.#boards.values()) {
      if (!board.members.includes(key)) continue
      const remembered = board.roster[String(key)]
      board.members = board.members.filter((one) => one !== key)
      delete board.roster[String(key)]
      delete board.roles[String(key)]
      /* `nicknames` is deliberately left alone, the way it is when somebody
         leaves: the channel's own rows already name this member, and one that
         somehow comes back keeps the word people were using for it. */
      this.#notice(board, {
        about: {
          kind: 'agent',
          runtime,
          sessionId,
          title: remembered?.title ?? '',
          ...(board.nicknames[String(key)] ? { nickname: board.nicknames[String(key)]! } : {}),
        },
        cause: 'gone',
        text: said,
      })
      this.#commit(board)
    }
    /* And anything queued under a *different* room's membership, for the same
       reason `leaveRoom` does it: the rows are keyed by receiver, and this
       receiver is now in no room at all. */
    this.#dropCrossRoom(key)
  }

  /** Takes a conversation out of a room, leaving it on its own. */
  leaveRoom(id: string, runtime: RuntimeId, sessionId: string): void {
    const board = this.#mutableBoardById(id)
    const key = keyOf(runtime, sessionId)
    this.#deletedMembers.delete(key)
    if (!board.members.includes(key)) return
    board.members = board.members.filter((one) => one !== key)
    /* The photograph goes with the membership: it exists so the room can draw
       a member it cannot see, and this is no longer a member. The *nickname*
       stays, as it always has, so a conversation that comes back keeps the
       word the channel already used for it. */
    delete board.roster[String(key)]
    /* The role does *not* stay. A nickname is what a member is called and
       survives it leaving; a role is a permission to claim, and a member that
       is no longer here must not be able to claim work addressed to the seat
       it used to hold. */
    delete board.roles[String(key)]
    this.#commit(board)
    this.#dropCrossRoom(key)
    this.#port.membershipChanged(runtime, sessionId)
  }

  renameRoom(id: string, name: string): void {
    const board = this.#mutableBoardById(id)
    const called = name.trim()
    if (called === '' || called === board.name) return
    board.name = called
    this.#commit(board)
  }

  /**
   * Puts a room away for good, and says what went with it.
   *
   * Never refused. The person is the referee everywhere else on this plane —
   * `intentAction` takes a claim away whether or not the agent holding it
   * would agree — and a room somebody wants gone is not the one place to
   * start overruling them. What the verb owes them instead is the truth
   * *before* they press: the counts come back so a dialog can name the work,
   * the members and the messages that are about to stop existing, and the
   * surface can say it in a sentence rather than making somebody guess.
   *
   * The conversations themselves are untouched. They stop being members and
   * carry on exactly as they were — a room is a place to work together, not
   * a container that owns what is in it, and deleting one must not reach into
   * an agent's own history.
   */
  async deleteRoom(
    id: string,
  ): Promise<{ name: string; intents: number; members: number; messages: number }> {
    const board = this.#mutableBoardById(id)
    const gone = {
      name: board.name,
      intents: board.intents.length,
      members: board.members.length,
      messages: board.channel.filter((entry) => entry.kind === 'message').length,
    }
    /* Whatever was waiting on a member of this room, *from this room*, is
       refused rather than delivered into a board that no longer exists — the
       same rule as leaving, arrived at the other way round.
       From this room and no other: `#settle` is receiver-wide, and using it
       here meant deleting one room refused a message queued in a different
       one, which the receiver then never got. */
    for (const member of board.members) {
      this.#refusePending(
        member,
        (pending) => pending.roots.includes(id),
        'The room was deleted before the message was read.',
      )
    }
    this.#boards.delete(id)
    /* Awaited, because a delete that reports success while its unlink is still
       queued can be acknowledged, empty the interface, and hand the room back
       from its own file at the next launch — and the writer has nowhere to
       report that, since the board it would hang `problem` on has just gone.
       A file that will not go means the room is still there, so it goes back
       in memory too: what a person was told and what is on disk must not
       disagree about whether a room exists. */
    const failed = await this.#erase(join(this.#dir, `${encodeURIComponent(id)}.json`))
    if (failed) {
      this.#boards.set(id, board)
      this.#commit(board)
      throw new Error(
        `“${board.name}” could not be deleted: ${failed.message}. It is still here, and nothing was lost.`,
      )
    }
    this.#port.removed(id)
    this.#flows?.deleteRoom?.(id)
    for (const member of board.members) {
      const { runtime, id: sessId } = splitSessionKey(member as SessionKey)
      const standDown = this.#flows?.standDown(id, runtime, String(sessId)) ?? 'the room was deleted'
      this.#deletedMembers.set(member, standDown)
    }
    for (const waiter of [...this.#waiters]) {
      if (waiter.board === id) {
        const reason = this.#deletedMembers.get(waiter.key) ?? 'the room was deleted'
        waiter.resolve(`stand down — ${reason}`)
      }
    }
    return gone
  }

  /** What a conversation's room calls it, when it is an open member. */
  nameOf(runtime: string, sessionId: string): string | null {
    const board = this.#roomOf(runtime, sessionId)
    const peer = this.#port.peers().find((one) => one.runtime === runtime && one.sessionId === sessionId)
    return board && peer ? this.#nameOn(board, peer) : null
  }

  /** The room a conversation is in, if it is in one. */
  #roomOf(runtime: string, sessionId: string): Board | undefined {
    const key = keyOf(runtime, sessionId)
    return [...this.#boards.values()].find((board) => board.members.includes(key))
  }

  #caller(scope: TeamCallScope): TeamPeer {
    if (!scope.runtime || !scope.sessionId) throw new Error(UNATTRIBUTED)
    const peer = this.#port
      .peers()
      .find((p) => p.runtime === scope.runtime && p.sessionId === scope.sessionId)
    if (!peer) throw new Error(NOT_LIVE)
    /* Every team verb comes through here, so this is where reaching the board
       is *observed* rather than declared. The rail used to say a member could
       take jobs whenever its runtime advertised plugin tools — and a real run
       had a member that advertised them, described them accurately when asked,
       and could not invoke one. The chip built for exactly that member never
       fired, because a capability is a claim and this is evidence. */
    this.#used.add(keyOf(peer.runtime, peer.sessionId))
    return peer
  }

  #goalMembership(goal: string): ReturnType<NonNullable<TeamPort['goalMembers']>> | null {
    return this.#port.goalMembers?.(goal) ?? null
  }

  /** Preserve the advertised names of every remaining Seat while a departed name still has an outstanding receipt. */
  #addressableSeats(room: string, members: readonly SeatRecord[]): readonly SeatRecord[] {
    const departures = this.#departingSeats.get(room)
    if (!departures) return members
    const closed = [...departures.values()].map(row => row.seat).filter(seat => !members.some(member => member.id === seat.id))
    return [...members, ...closed]
  }

  #seatForSession(goal: string, runtime: string, sessionId: string): SeatRecord | null {
    return this.#goalMembership(goal)?.seats.find((seat) =>
      seat.session.runtime === runtime && seat.session.sessionId === sessionId,
    ) ?? null
  }

  #waitsFor(goal: string): MemberWaits {
    let waits = this.#memberWaits.get(goal)
    if (waits) return waits
    waits = new MemberWaits((member) => {
      const seat = this.#goalMembership(goal)?.seats.find((candidate) => String(candidate.id) === member)
      if (!seat || !this.#port.memberStatus) return { exists: false, turn: null, stopped: null }
      return this.#port.memberStatus(seat)
    })
    this.#memberWaits.set(goal, waits)
    return waits
  }

  #deliveryAllowed(
    board: Board,
    sender: { runtime: string; sessionId: string },
    receiver: { runtime: string; sessionId: string },
  ): { ok: true } | { ok: false; reason: string } {
    const membership = this.#goalMembership(board.id)
    if (!membership) return { ok: true }
    const holds = (one: { runtime: string; sessionId: string }): boolean => membership.seats.some((seat) =>
      seat.session.runtime === one.runtime && seat.session.sessionId === one.sessionId,
    )
    if (!holds(sender) || !holds(receiver)) {
      return { ok: false, reason: 'The sender or receiver no longer holds a Seat in this Goal.' }
    }
    return this.#port.canDispatch?.(board.id) ?? { ok: true }
  }

  #messageSource(board: Board, caller: TeamPeer): string {
    const membership = this.#goalMembership(board.id)
    const seat = membership?.seats.find((candidate) =>
      candidate.session.runtime === caller.runtime && candidate.session.sessionId === caller.sessionId,
    )
    if (!seat) return agentMessageSource(caller.agent, caller.title, caller.ceiling?.level ?? null)
    const standing = seat.standing.kind === 'permission'
      ? `permission ${seat.standing.permission}`
      : seat.standing.kind === 'ceiling'
        ? `standing ceiling ${seat.standing.level}`
        : 'standing not recorded'
    const ceiling = seat.ceiling
      ? `ceiling ${seat.ceiling.level} (${seat.ceiling.hold})`
      : 'ceiling not recorded'
    const details = [seat.seatLabel, standing, ceiling, membership?.sentence ? `Goal: ${membership.sentence}` : null]
      .filter((part): part is string => part !== null)
      .join('; ')
    return agentMessageSource(seat.agent?.name ?? this.#nameOn(board, caller), details, caller.ceiling?.level ?? null)
  }

  /** Members observed calling a team verb, this run. Never persisted: a name
   *  written down last week is no evidence about the process running now. */
  readonly #used = new Set<string>()
  /** When each conversation last told the person something, for the rate limit. */
  readonly #personNotices = new Map<string, number[]>()

  /** Breaks a tie between two `notify()` calls the same conversation makes inside one millisecond. */
  #noticeSeq = 0

  /**
   * The board this caller reads, which is its room's and no other.
   *
   * It used to be the folder's: any conversation open in a project shared one
   * board with every other, which made "a room" something you fell into rather
   * than something you joined. A project holds several rooms now, so
   * membership is the only thing that can answer this — and a conversation in
   * none has no board, which is the ordinary case for a session working alone.
   */
  #boardOf(caller: TeamPeer): Board {
    const board = this.#roomOf(caller.runtime, caller.sessionId)
    if (!board) throw new Error(NOT_ON_TEAM)
    return board
  }

  /**
   * The conversations in this room, in the order it lists them.
   *
   * Membership, not the folder they happen to be open in, and not what the
   * desk happens to be holding this minute. A room reaches its own members
   * and nothing else — which is the whole reason a project can hold more than
   * one of them — and a member is in it until a person takes it out or its
   * agent says the conversation is gone.
   *
   * So a member with no live conversation is not dropped, it is drawn from
   * what the board remembers and marked `here: false`. This used to return
   * only the live ones, which read correctly for as long as one process
   * lived: quit the desk and every room came back empty, because a relaunched
   * host holds no conversation until somebody opens one. The board still had
   * its members, the sidebar still drew them under the room, and the room's
   * own rail said "Nobody here yet" over a channel full of what they had
   * said. Nothing had happened to them. The desk had restarted.
   *
   * The same reasoning was already applied one size down — a member whose
   * *agent* restarted stays listed and is reopened by the next delivery
   * (`SessionRecord.detached`) — and the rule it set is the rule here: ask
   * whether a person closed this, not whether there is a handle.
   *
   * Seeing a member live is also when the board writes down what it will need
   * to draw that member after the next quit, which is why this is the one
   * place membership is resolved.
   */
  #membersOf(board: Board, peers: readonly TeamPeer[]): TeamPeer[] {
    const live = new Map(peers.map((peer) => [keyOf(peer.runtime, peer.sessionId), peer]))
    const out: TeamPeer[] = []
    for (const key of board.members) {
      const peer = live.get(key)
      if (peer) {
        this.#remember(board, key, peer)
        out.push(peer)
        continue
      }
      const away = this.#awayPeer(board, key)
      if (away) out.push(away)
    }
    return out
  }

  /**
   * A member the desk does not have open, as a peer.
   *
   * Everything a delivery needs is the key, which the board has; everything
   * the roster *draws* is the photograph. A member with neither — a key
   * written down before the board remembered anything about its members — is
   * left out rather than drawn as a blank row: there is genuinely nothing to
   * say about it until it is seen once, and opening the conversation is what
   * says it.
   */
  #awayPeer(board: Board, key: SessionKey): TeamPeer | null {
    const remembered = board.roster[String(key)]
    const { runtime, id } = splitSessionKey(key)
    if (!remembered) {
      const membership = this.#goalMembership(board.id)
      const seat = membership?.seats.find((candidate) =>
        candidate.session.runtime === runtime && candidate.session.sessionId === String(id),
      )
      if (!seat) return null
      return {
        runtime,
        sessionId: String(id),
        title: null,
        cwd: seat.checkout.cwd,
        agent: seat.agent?.name ?? membership?.runtimeNames?.[runtime] ?? runtime,
        busy: false,
        canSteer: false,
        queuedByUser: 0,
        // What it last ran on, never what was asked for: unsaid where the desk kept none of its turns.
        ...(seat.ran?.on.at(-1)?.model ? { model: cleanModel(seat.ran.on.at(-1)!.model) } : {}),
        seatedAs: seat.agent?.name ?? null,
        here: false,
      }
    }
    return {
      runtime,
      sessionId: String(id),
      title: remembered.title,
      cwd: remembered.cwd,
      agent: remembered.agent,
      // Not open is not working, and it can take no injection: both of these
      // are facts about a live turn, and there is no turn.
      busy: false,
      canSteer: false,
      queuedByUser: 0,
      ...(remembered.model !== undefined ? { model: cleanModel(remembered.model) } : {}),
      here: false,
    }
  }

  /** Writes down what the board will need to draw this member after a quit. */
  #remember(board: Board, key: SessionKey, peer: TeamPeer): void {
    const held = board.roster[String(key)]
    const model = cleanModel(peer.model)
    if (
      held &&
      held.title === peer.title &&
      held.agent === peer.agent &&
      held.cwd === peer.cwd &&
      (cleanModel(held.model) ?? null) === model
    ) {
      return
    }
    board.roster[String(key)] = {
      title: peer.title,
      agent: peer.agent,
      cwd: peer.cwd,
      model,
      at: Date.now(),
    }
    /* Committed by the caller. Every path that resolves members either
       commits already — `peersFor` does, for the nicknames it mints on the
       same read — or is a delivery, which commits the row it writes. */
  }

  /**
   * A claim is stranded when its lease has run out *and* nobody is holding it.
   *
   * Both halves are needed. The lease alone would strand a member that is
   * simply thinking for a long time; being absent alone would strand every
   * claim the moment a laptop sleeps, and take it back from an agent that is
   * about to return. Computed on read rather than swept by a timer: a lease is
   * a fact about the clock, so asking is always right and a timer would have to
   * survive restarts, disposal and a machine that was asleep.
   */
  #stranded(intent: Intent): boolean {
    const claim = intent.claim
    if (intent.state !== 'claimed' || !claim?.leaseUntil) return false
    if (Date.now() < claim.leaseUntil) return false
    return !this.#port
      .peers()
      .some((peer) => peer.runtime === claim.runtime && peer.sessionId === claim.sessionId)
  }

  /**
   * The holder was heard from, so its claims keep running.
   *
   * Called from every board verb and from the end of every turn — anything
   * that proves the conversation is alive. Renewing on *use* rather than on a
   * heartbeat means the signal is the work itself, and an agent that has gone
   * quiet for the whole lease genuinely has.
   */
  /**
   * Push this caller's leases out, and say whether any moved.
   *
   * The caller commits. `#patchIntent` only edits the board in memory — the
   * write and the `team/changed` push are `#commit`'s — so a renewal that
   * stopped here was a renewal that did not survive a restart: reload the same
   * directory and `leaseUntil` was back at the value the claim was made with.
   * A restart after that original deadline, while the holder happened to be
   * unattached, then let a second agent take over work that had been renewed
   * seconds earlier, and both would own the same paths. Returning the answer
   * rather than committing here keeps the double-write off the one call site
   * that already commits.
   */
  #renew(board: Board, caller: TeamPeer): boolean {
    const until = Date.now() + LEASE_MS
    let moved = false
    for (const intent of board.intents) {
      if (
        intent.state === 'claimed' && !this.#cardSaves.has(cardSaveKey(board.id, intent.id)) &&
        intent.claim?.runtime === caller.runtime &&
        intent.claim.sessionId === caller.sessionId
      ) {
        this.#patchIntent(board, intent.id, { claim: { ...intent.claim, leaseUntil: until } })
        moved = true
      }
    }
    return moved
  }

  #actorOf(board: Board, caller: TeamPeer): TeamActor {
    return {
      kind: 'agent',
      runtime: caller.runtime,
      sessionId: caller.sessionId,
      title: caller.title ?? caller.agent,
      nickname: this.#nameOn(board, caller),
    }
  }

  /**
   * Who is holding this, in the name the room uses.
   *
   * This predated nicknames and named the holder by agent and conversation
   * title — `Codex — “(untitled)”` for anyone whose conversation has not been
   * titled yet, which is every conversation for its first minutes. A refusal
   * is read by the agent that was turned away and, through the channel, by the
   * person watching; both of them know that holder as GPT, because that is
   * what the card, the rail, and every signal call it. Naming one member three
   * different ways in three places is how one member starts to look like three.
   */
  /**
   * What a claim owns, in one sentence — or that it owns nothing.
   *
   * Owning nothing is said out loud. A claim with no paths still stops a
   * second agent taking the *job*, but it stops nobody editing the same file,
   * and an agent told only "Claimed #1" has no reason to know the difference —
   * so it never declares any and the gap never closes. Said in one place
   * because a claim can now be widened after the fact, and two spellings of
   * this would drift.
   */
  /**
   * What role a member holds in a room, or nothing.
   *
   * Nothing is the ordinary answer: a room without a flow gives nobody a
   * role, and a member with no role is refereed exactly as it was before
   * roles existed.
   */
  roleOf(room: string, runtime: string, sessionId: string): string | null {
    const board = this.#board(room)
    return board?.roles[keyOf(runtime, sessionId)] ?? null
  }

  /**
   * Gives a member its role in a room, or takes it away with `null`.
   *
   * The flow runner calls this as it seats; it is here because the board is
   * where a member is named and where the claim is refereed, and a role kept
   * anywhere else would be a second source of truth for the one question
   * `claim_next` has to answer.
   */
  setRole(room: string, runtime: string, sessionId: string, role: string | null): void {
    const board = this.#mutableBoardById(room)
    const key = keyOf(runtime, sessionId)
    if (role === null) {
      if (!(key in board.roles)) return
      delete board.roles[key]
    } else {
      if (board.roles[key] === role) return
      board.roles[key] = role
    }
    this.#commit(board)
  }

  /**
   * Why this caller may not take a card somebody addressed to a role — or
   * null, which is the answer for every card that carries no role.
   *
   * The refusal names the role and who holds it, because the failure it
   * replaces was silent: with no assignee, `claim_next` handed a reviewer the
   * fix card and a fixer its own pull request, and the only workaround was to
   * put them in separate rooms, which then made the loop impossible to close.
   */
  #misaddressed(board: Board, intent: Intent, caller: TeamPeer): string | null {
    /* A card a flow bound to one Seat goes to that Seat and nobody else — not
       a sibling holding the same role, not a member with no role at all. */
    const bound = this.#flows?.bindingOf?.(board.id, intent.id) ?? null
    if (bound) {
      if (bound.session?.runtime === caller.runtime && bound.session.sessionId === caller.sessionId) return null
      return bound.session
        ? `Refused: #${intent.id} belongs to another Seat of this flow. Take the card you were given.`
        : `Refused: #${intent.id} is waiting for the Seat this flow is opening for it.`
    }
    /* A card the desk opened for one member is that member's while it is on the Team. Once it has left, anyone may take
       it but the member whose work a review would read. */
    if (intent.ask) {
      const { for: whose, writers, kind } = intent.ask
      if (whose.some((one) => sameMember(one, caller))) return null
      const holders = this.#membersOf(board, this.#port.peers()).filter((one) => whose.some((member) => sameMember(member, one)))
      if (holders.length > 0) return `Refused: #${intent.id} is for ${holders.map((one) => this.#nameOn(board, one)).join(' or ')}. Take other work.`
      if (kind === 'review' && writers.some((one) => sameMember(one, caller))) return `Refused: #${intent.id} reviews your own commit, so somebody else has to take it.`
      return null
    }
    const wanted = intent.role
    if (!wanted) return null
    const key = keyOf(caller.runtime, caller.sessionId)
    if (board.roles[key] === wanted) {
      /* One addressed card at a time. A round is N sibling cards and N seats,
         and nothing in the board's own rules stopped the first reviewer to
         ask taking all three — it would have claimed one, been offered the
         next, and the other two seats would have waited on a round one of
         them had already swallowed. Scoped to addressed work on purpose: a
         member holding several ordinary cards is how a board has always
         worked, and every board without a flow is untouched. */
      const held = board.intents.find(
        (entry) =>
          entry.state === 'claimed' &&
          entry.role &&
          entry.id !== intent.id &&
          entry.claim?.runtime === caller.runtime &&
          entry.claim.sessionId === caller.sessionId,
      )
      if (held) {
        return `Refused: you are already holding #${held.id} — ${held.title}. Finish or release it before taking another; the rest of this round is for the other seats.`
      }
      return null
    }
    /* Named the way the room names them — through the same lazy naming the
       rail and every signal use, so the refusal says "Codex holds that role"
       rather than nothing at all for the first minutes of a conversation's
       life, which is exactly when a seat is most likely to ask. */
    const live = this.#membersOf(board, this.#port.peers())
    const holders = board.members
      .filter((member) => board.roles[member] === wanted)
      .map((member) => {
        const { runtime, id } = splitSessionKey(member)
        const peer = live.find((one) => one.runtime === runtime && one.sessionId === String(id))
        return peer ? this.#nameOn(board, peer) : board.nicknames[member]
      })
      .filter((name): name is string => Boolean(name))
    const held = board.roles[key]
    const who =
      holders.length > 0
        ? ` ${holders.join(', ')} ${holders.length === 1 ? 'holds' : 'hold'} that role`
        : ' Nobody on this board holds that role, so it is waiting for whoever does'
    return `Refused: #${intent.id} is addressed to ${wanted}, and you are ${held ? `the ${held}` : 'not holding a role here'}.${who}.`
  }

  #ownership({ files, ask }: Pick<Intent, 'files' | 'ask'>): string {
    // A review changes nothing, so it is not told to go and claim paths.
    if (ask?.kind === 'review') return ''
    return files.length > 0
      ? ` You own ${files.join(', ')} until you complete or release it; nobody else in this checkout can claim work that overlaps them.`
      : ' It owns no files yet, so nothing stops another conversation editing the same ones — claim again with `files` once you know which you will touch.'
  }

  #holderName(board: Board, intent: Intent): string {
    if (!intent.claim) return 'nobody'
    const peer = this.#port
      .peers()
      .find(
        (p) => p.runtime === intent.claim?.runtime && p.sessionId === intent.claim.sessionId,
      )
    return peer ? this.#nameOn(board, peer) : 'a conversation that is not running'
  }

  /**
   * Why an opening Seat may not be given this card: its files overlap a live
   * claim someone else holds. One sentence naming the paths and the card that
   * holds them, or null. The host's own claim for a Seat asks this over the
   * cards as they stand in its write, exactly as `claim` asks for an agent —
   * without it two sibling cards owning the same paths were both seated.
   */
  refuseOverlap(room: string, intents: readonly Intent[], card: number, runtime: string, sessionId: string, cwd?: string | null): string | null {
    const intent = intents.find((one) => one.id === card)
    if (!intent) return null
    const board = this.#boards.get(room)
    const checkout = cwd ?? this.#port.peers().find((one) => one.runtime === runtime && one.sessionId === sessionId)?.cwd
    const hits = this.#overlapping(board ?? null, intents, intent.files, { runtime, sessionId, cwd: checkout })
    return hits.length > 0
      ? `the files of card #${card} overlap a live claim — ${hits.join('; ')}. Two cards whose paths overlap in one checkout are never worked at once.`
      : null
  }

  /** Live claims whose files overlap these paths, excluding the caller's own. */
  #conflictsWith(board: Board, paths: readonly string[], caller: TeamPeer, sameCheckout = compareClaimCheckouts()): string[] {
    return this.#overlapping(board, board.intents, paths, caller, sameCheckout)
  }

  /** Ownership can still roll back until its card save settles. */
  #claimSave(board: Board, caller: TeamPeer, id: number | null | undefined, paths: readonly string[] = [],
    sameCheckout = compareClaimCheckouts()): Promise<Error | null> | undefined {
    if (id !== undefined && caller.cwd) for (const pending of this.#claimRetirements.values()) {
      if (pending.keys.size && sameCheckout(caller.cwd, pending.cwd)) return pending.saved
    }
    if (!this.#cardSaves.size) return
    const target = board.intents.find(card => card.id === id)
    const files = [...(target?.files ?? []), ...paths.map(normalisePattern).filter((path): path is string => path !== null)]
    for (const pending of this.#cardSaves.values()) {
      const current = pending.board.intents.find(card => card.id === pending.before.id)
      if (pending.board === board && (id === null || id === pending.before.id || target?.dependsOn?.includes(pending.before.id) ||
        this.#overlapping(board, current ? [pending.before, current] : [pending.before], files, caller, sameCheckout).length)) return pending.saved
      // Taking different work in the same checkout can discard the old
      // holder's retained work, even across rooms with disjoint file lists.
      if (id !== undefined && [pending.before, current].some(card =>
        card?.previousClaim?.cwd && sameCheckout(card.previousClaim.cwd, caller.cwd))) return pending.saved
    }
    return undefined
  }

  /** Completion can open a dependent only after writes to it and its prerequisites settle. */
  #actionSave(room: string, id: number, completing: boolean): Promise<Error | null> | undefined {
    const own = this.#cardSaves.get(cardSaveKey(room, id))
    if (own || !completing || !this.#cardSaves.size) return own?.saved
    for (const card of this.#boards.get(room)?.intents ?? []) {
      const changing = this.#cardSaves.get(cardSaveKey(room, card.id))
      const dependent = [card, changing?.before].find((candidate): candidate is Intent =>
        candidate?.state === 'blocked' && candidate.blockedBy !== 'hand' && candidate.dependsOn?.includes(id))
      if (!dependent) continue
      if (changing) return changing.saved
      for (const prerequisite of dependent.dependsOn) {
        const pending = this.#cardSaves.get(cardSaveKey(room, prerequisite))
        if (pending) return pending.saved
      }
    }
    return undefined
  }

  #overlapping(
    board: Board | null,
    intents: readonly Intent[],
    paths: readonly string[],
    caller: { readonly runtime: string; readonly sessionId: string; readonly cwd?: string | null },
    sameCheckout = compareClaimCheckouts(),
  ): string[] {
    const hits: string[] = []
    const cleanPaths = Array.isArray(paths) ? paths : []
    if (cleanPaths.length === 0) return hits
    for (const intent of intents) {
      if (intent.state !== 'claimed' || !intent.claim) continue
      if (intent.claim.runtime === caller.runtime && intent.claim.sessionId === caller.sessionId) {
        continue
      }
      /* A stranded claim owns nothing. Its holder's lease ran out and it is not
         attached to anything, so the paths are free — and if they were not, a
         takeover would pass the state check and then be refused by the files
         the very claim it is taking over still held, which is how this was
         found. A claim that can be taken over has already stopped owning
         things; the two rules have to agree. */
      if (this.#stranded(intent)) continue
      const ownedFiles = Array.isArray(intent.files) ? intent.files : []
      if (ownedFiles.length === 0) continue
      const overlap = ownedFiles.some((owned) => cleanPaths.some((path) => overlaps(owned, path)))
      if (overlap) {
        // Assignment preflight receives wire-safe cards. Read only the cwd
        // from the host's claim, and only for the same card and claim owner.
        const stored = board?.intents.find(one => one.id === intent.id)?.claim
        const cwd = intent.claim.cwd ?? (stored?.runtime === intent.claim.runtime && stored?.sessionId === intent.claim.sessionId ? stored.cwd : undefined)
        if (caller.cwd && cwd && sameCheckout(caller.cwd, cwd) === false) continue
        hits.push(`${ownedFiles.join(', ')} is held by #${intent.id}${board ? ` (${this.#holderName(board, intent)})` : ''}`)
      }
    }
    return hits
  }

  #addIntent(
    board: Board,
    args: {
      title: string
      detail?: string
      files?: readonly string[]
      dependsOn?: readonly number[]
      plan?: number
      /** Who the card is for. Only a flow sets this; everything else adds open work. */
      role?: string
      /** The host's dispatch key, for a card a flow opened. */
      hostStep?: Intent['hostStep']
      dispatch?: string
      /** Who on a Team without a Flow the desk opened it for, and why. */
      ask?: Intent['ask']
    },
    by: TeamActor,
    personAdditions?: string,
  ): Intent {
    this.#assertMutable(board)
    const dependsOn = [...new Set(args.dependsOn ?? [])].filter((dep) =>
      board.intents.some((intent) => intent.id === dep),
    )
    const blocked = dependsOn.some(
      (dep) => board.intents.find((intent) => intent.id === dep)?.state !== 'done',
    )
    const intent: Intent = {
      id: board.nextIntent,
      title: args.title.trim(),
      detail: args.detail?.trim() || null,
      ...(personAdditions ? { personAdditions } : {}),
      state: blocked ? 'blocked' : 'open',
      // Canonical on the way in: what is stored is what every later
      // comparison sees, so no claim can be dodged by spelling.
      files: [
        ...new Set(
          (args.files ?? [])
            .map((file) => normalisePattern(file))
            .filter((file): file is string => file !== null),
        ),
      ],
      dependsOn,
      /* Only a goal that exists: a job pointing at a plan nobody made would
         group under a heading the board cannot draw, and disappear. */
      plan: board.plans.some((entry) => entry.id === args.plan) ? (args.plan as number) : null,
      /* Null rather than absent, so a card added without one is explicitly
         open to anybody rather than merely missing a field. */
      role: args.role?.trim() || null,
      ...(args.dispatch ? { dispatch: args.dispatch } : {}),
      ...(args.hostStep ? { hostStep: args.hostStep } : {}),
      ...(args.ask ? { ask: args.ask } : {}),
      outcome: null,
      claim: null,
      blockedReason: null,
      blockedBy: blocked ? 'graph' : null,
      handoff: null,
      note: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    board.nextIntent += 1
    board.intents.push(intent)
    this.#trimIntents(board)
    this.#signal(board, by, 'added', intent, intent.files.join(', ') || null)
    this.#commit(board)
    return intent
  }

  /** Another card claiming this checkout ends any released card's exclusive ownership. */
  #carryWork(board: Board, changed: readonly Intent[], prior: readonly Intent[] = board.intents): Intent[] {
    const sameCheckout = compareClaimCheckouts()
    const before = this.ownedCheckouts(board.id, prior)
    const confirmed = (room: string, card: Intent) => !this.#claimRetirements.has(checkoutWorkKey(room, card.id, card.claim))
    const next = carryCardWork(before, changed, sameCheckout, card => confirmed(board.id, card)).map((card, index) => {
      const input = changed[index]!
      // For unclaimed cards carryCardWork can also retire the baseline while
      // processing a different card. Preserve the version of its input only.
      return input.previousClaim && card.previousClaim === null && !input.claim && !card.claim
        ? this.#retireOwnership(input, card) : card
    })
    const claimed = changedClaims(prior, next)
    if (claimed.length === 0 && !next.some((card) => card.previousClaim)) return next
    const overlaps = (card: Intent, owner: Board): boolean => Boolean(card.previousClaim?.cwd && claimed.some((one) =>
      (owner !== board || one.id !== card.id) && one.claim?.cwd && sameCheckout(one.claim.cwd, card.previousClaim!.cwd!),
    ))
    // A pending completion or abandonment can hide the very checkout its refusal would restore.
    const pending = claimed.length ? [...this.#cardSaves.values()].filter(change => {
      if (!overlaps(change.before, change.board)) return false
      const allowed = this.#port.canMutateBoard?.(change.board.id)
      return allowed?.ok !== false || !allowed.readOnly
    }) : []
    const targets = new Map<string, string>()
    const remember = (owner: Board, card: Intent): void => {
      if (card.previousClaim?.cwd && !retainedWorkExpired(card.previousClaim)) {
        targets.set(this.#workKey(owner.id, card), card.previousClaim.cwd)
      }
    }
    for (const change of pending) remember(change.board, change.before)
    for (const card of prior) if (overlaps(card, board)) remember(board, card)
    for (const other of this.#boards.values()) {
      if (other === board) continue
      const superseded = claimed.length ? other.intents.filter(card => overlaps(card, other)) : []
      if (this.#holds.has(other.id) && (superseded.length || pending.some(change => change.board === other))) this.#assertMutable(other)
      const allowed = this.#port.canMutateBoard?.(other.id)
      if (allowed?.ok === false && allowed.readOnly) continue
      for (const card of superseded) remember(other, card)
      for (const [index, card] of next.entries()) {
        if (card.previousClaim?.cwd && other.intents.some(one => one.claim?.cwd &&
          confirmed(other.id, one) && sameCheckout(one.claim.cwd, card.previousClaim!.cwd!))) {
          next[index] = this.#retireOwnership(card)
        }
      }
    }
    const pendingHolders = [...this.#pendingHolders]
    for (const [index, card] of next.entries()) {
      const cwd = card.previousClaim?.cwd
      if (cwd && pendingHolders.some(holder =>
        (holder.room !== board.id || holder.id !== card.id) && sameCheckout(holder.cwd, cwd))) next[index] = this.#retireOwnership(card)
    }
    // The old holder keeps ownership until the contender actually saves. Other
    // claimants wait for that decision; the winning snapshot itself records it.
    for (const card of claimed) {
      const cwd = card.claim?.cwd
      if (!cwd) continue
      const keys = new Set([...targets].filter(([, path]) => sameCheckout(path, cwd)).map(([key]) => key))
      let resolve!: (error: Error | null) => void
      const saved = new Promise<Error | null>(done => { resolve = done })
      this.#claimRetirements.set(checkoutWorkKey(board.id, card.id, card.claim), { room: board.id, cwd, keys, at: Date.now(), saved, resolve })
    }
    // A release can be staged while another board's first claim is waiting for disk.
    // Its new baseline survives a refusal and joins that contender's retirement if accepted.
    for (const card of next) {
      const cwd = card.previousClaim?.cwd
      if (!cwd) continue
      const key = this.#workKey(board.id, card)
      for (const [winner, pending] of this.#claimRetirements) {
        if (winner !== key && sameCheckout(cwd, pending.cwd)) pending.keys.add(key)
      }
    }
    return next
  }

  #retireOwnership(card: Intent, retired: Intent = { ...card, previousClaim: null }): Intent {
    const version = this.#retainedVersions.get(card) ?? Symbol()
    this.#retainedVersions.set(card, version)
    this.#retainedVersions.set(retired, version)
    return retired
  }

  #workKey(board: string, card: Intent): string {
    return checkoutWorkKey(board, card.id, card.previousClaim)
  }

  /** Startup can recover a staged claim before the Team's working board is installed. */
  ownedCheckouts(room: string, cards: readonly Intent[]): readonly Intent[] {
    if (!this.#discardedWork.size) return cards
    const discarded = (card: Intent) => card.previousClaim && this.#discardedWork.has(this.#workKey(room, card))
    return cards.some(discarded) ? cards.map(card => discarded(card) ? this.#retireOwnership(card) : card) : cards
  }

  /** A legacy board or Goal can carry a winning receipt before the old board has saved its cleanup. */
  restoreCheckoutRetirements(room: string, receipts: CheckoutRetirements): void {
    if (!receipts.length) return
    const current = checkoutRetirements(this.#localRetirements.get(room) ?? [], receipts)
    this.#localRetirements.set(room, current)
    for (const [key, at] of current) this.#discardedWork.set(key, at)
  }

  /** Only contenders actually included in this board write can retire work. */
  #contenders(state: Pick<TeamState, 'id' | 'intents'>) {
    if (!this.#claimRetirements.size) return []
    return state.intents.flatMap(card => {
      if (!card.claim) return []
      const key = checkoutWorkKey(state.id, card.id, card.claim)
      const contender = this.#claimRetirements.get(key)
      return contender ? [{ key, contender }] : []
    })
  }

  checkoutRetirementsFor(state: TeamState): CheckoutRetirements {
    const added = this.#contenders(state).flatMap(({ contender }) => [...contender.keys].map(key => [key, contender.at] as const))
    return checkoutRetirements(this.#localRetirements.get(state.id) ?? [], added)
  }

  #settleCheckout(state: TeamState, error: Error | null): void {
    const contenders = this.#contenders(state)
    if (!contenders.length) return
    const retired = new Set<string>()
    if (!error) {
      this.restoreCheckoutRetirements(state.id, this.checkoutRetirementsFor(state))
      for (const { contender } of contenders) for (const key of contender.keys) retired.add(key)
      if (retired.size) {
        // Old desks read this mirror. The winner already carries the authoritative receipt.
        try { this.#discardWork([...retired]) } catch (problem) {
          this.#port.log?.('The winning board kept its checkout retirement; its journal copy could not be written.', { error: errorText(problem) })
        }
      }
    }
    for (const { key, contender } of contenders) this.#finishClaim(key, contender, error)
    if (!retired.size) return
    for (const board of this.#boards.values()) {
      if (this.#holds.has(board.id) || this.#port.canMutateBoard?.(board.id).ok === false) continue
      let changed = false
      board.intents = board.intents.map(card => {
        if (!card.previousClaim || !retired.has(this.#workKey(board.id, card))) return card
        changed = true
        return this.#retireOwnership(card)
      })
      if (changed) this.#commit(board, false)
    }
  }

  #supersededClaim(): Error {
    return new Error('the board changed before this claim could be saved.')
  }

  #finishClaim(key: string, contender: CheckoutClaim, error: Error | null): void {
    this.#claimRetirements.delete(key)
    contender.resolve(error)
    const board = this.#boards.get(contender.room)
    if (board) this.#wake(board, contender.saved)
  }

  /** A routine read retires expired ownership, while held and final boards stay untouched. */
  #expireWork(board: Board): void {
    if (!board.intents.some((card) => card.previousClaim && retainedWorkExpired(card.previousClaim)) ||
      this.#holds.has(board.id) || this.#port.canMutateBoard?.(board.id).ok === false) return
    board.intents = board.intents.map((card) => card.previousClaim && retainedWorkExpired(card.previousClaim)
      ? this.#retireOwnership(card) : card)
    this.#commit(board, false)
  }

  #discardWork(keys: readonly string[]): void {
    const now = Date.now()
    const next = new Map([...this.#discardedWork].filter(([, at]) => now - at < RETAINED_WORK_MS))
    for (const key of keys) next.set(key, now)
    // Keep the existing journal format for boards written by a previous version.
    mkdirSync(this.#dir, { recursive: true })
    const file = join(this.#dir, 'discarded-work')
    writeFileSync(`${file}.tmp`, JSON.stringify([...next]), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
    this.#discardedWork = next
  }

  #patchIntent(board: Board, id: number, patch: Partial<Intent>): void {
    this.#assertMutable(board)
    board.intents = this.#carryWork(board, board.intents.map((intent) =>
      intent.id === id ? {
        ...intent,
        ...(patch.state && intent.workerCompletion ? { workerCompletion: undefined } : {}),
        ...patch,
        updatedAt: Date.now(),
      } : intent,
    ))
  }

  /** A stop must never replace a card that a pending save may still have to restore. */
  #protectStops(room: string, before: ReadonlyMap<number, Intent>, after: ReadonlyMap<number, Intent>,
    saved: Promise<void | Error | null> | undefined): void {
    const pending = this.#stopping.get(room)
    if (!pending) return
    for (const stop of pending.values()) {
      const previous = before.get(stop.card), current = after.get(stop.card)
      if (!previous || !current || previous === current || stop.superseded) continue
      const reclaimed = isNewClaim(current, previous)
      // A Goal can carry the board save while displacing this particular reclaim.
      // Only that acquisition’s receipt can supersede the previous release.
      const receipt = reclaimed ? this.#claimRetirements.get(checkoutWorkKey(room, current.id, current.claim)) : undefined
      const accepted = (receipt?.saved ?? saved)?.then(error => error == null, () => false)
      if (!accepted) {
        if (reclaimed) stop.superseded = true
        continue
      }
      stop.writes.add(accepted)
      void accepted.then(ok => {
        if (ok && reclaimed) stop.superseded = true
        stop.writes.delete(accepted)
      })
    }
  }

  /**
   * The one place a card's claim going from held to nothing, on a board this
   * engine holds directly, is ever asked to record where its checkout stood
   * when a saved card releases its claim. A Goal Seat's own release
   * clears a claim through `goalPlaneWrite` instead, which already holds the
   * Goal's own queue to make its write and cannot call back into this
   * without deadlocking it (review round 2 on #1042); that path reads and
   * records its own stop before it ever reaches here (`Host#releaseGoalCard`).
   * A Goal wrap writes its document directly, without this engine either, and
   * reads its cards' stops the same way before it saves (`Host#finishGoalWrap`).
   *
   * Reads the checkout's HEAD once, bounded by `STOP_HEAD_TIMEOUT_MS` so a
   * checkout that cannot answer never hangs the round waiting on this card. A
   * failed or timed-out read, or a session no longer live, records nothing —
   * never a guess — and the card is left exactly as whatever last observed it
   * showed (`EvidencePlane#lookAround`). Written back through this same
   * engine's own board, so it lands beside the card in the one store that
   * already persists it — a Goal's document, through the Team projection, or
   * a legacy room's own file — and only while this release is current.
   * Once a new claim succeeds, even if it has already
   * finished, its own checkout supplies the next revision.
   *
   * Tracked per room so `awaitStops` can wait for it before a round
   * continues past the moment this card stopped.
   */
  #captureStop(room: string, id: number, claim: IntentClaim, saved: Promise<Error | null> | undefined): Promise<void> {
    const cwd = this.#port.cwdOf?.(claim.runtime, claim.sessionId) ?? null
    if (!cwd || !this.#port.startOf) return Promise.resolve()
    const stop: PendingStop = { card: id, superseded: false, writes: new Set() }
    const work = (async () => {
      const timedOut = Symbol('stop-capture-timeout')
      let timer: ReturnType<typeof setTimeout>
      const timeout = new Promise<typeof timedOut>((resolve) => {
        timer = setTimeout(() => resolve(timedOut), STOP_HEAD_TIMEOUT_MS)
      })
      const read = await Promise.race([this.#port.startOf!(cwd).catch(() => null), timeout])
      clearTimeout(timer!)
      if (read === timedOut || !read?.head) return
      // Read HEAD at the moment the claim ends. Only this release's own
      // successful save may attach that revision, even after a later retry.
      if (saved && await saved) return
      const owner = this.#boards.get(room)
      const credited = owner ? await this.#committedBy(owner, id, { ...claim, cwd }, read.head, read.branch ?? null) : {}
      const warning = claim.checkoutMark === undefined ? null
        : claim.checkoutMark === null || read.checkoutMark == null
          ? 'Branch history unavailable; review the final revision.'
          : claim.checkoutMark !== read.checkoutMark
            ? 'Work may span branches; review the final revision.'
            : null
      let priorRevision: Intent['until']
      for (let attempt = 0; attempt < 2; attempt++) {
        // Let each edit of this card commit or roll back before touching its evidence.
        while (!stop.superseded) {
          if (stop.writes.size) {
            await Promise.all(stop.writes)
            continue
          }
          const allowed = this.#port.canMutateBoard?.(room)
          if (allowed?.ok !== false) break
          if (allowed.readOnly !== false || !this.#port.mutate) return
          // A Seat release can already have displaced a reclaim while its journal
          // still owns the Goal writer. Keep this revision until that operation settles.
          // Check inside the queue so an operation left stuck cannot cause a retry loop.
          let writable = false
          await this.#port.mutate(() => {
            writable = this.#port.canMutateBoard?.(room).ok === true
            return null
          })
          if (!writable) return
        }
        const board = this.#boards.get(room)
        const now = board?.intents.find((entry) => entry.id === id)
        if (stop.superseded || !board || !now || now.claim !== null || this.#holds.has(room)) return
        if (attempt > 0 && now.until !== priorRevision) return
        priorRevision = now.until
        const undo = this.#undoFor(board, [id])
        const committed = credited.committed ?? now.committed
        const stopped = committed && stoppedWith(committed, now.committed?.left, claim.dirtyPaths, read, cwd)
        this.#patchIntent(board, id, { until: read.head,
          ...(read.branch !== undefined ? { untilBranch: read.branch } : {}),
          ...(stopped ? { committed: stopped } : {}),
          ...(warning ? { note: [warning, now.note].filter(Boolean).join(' ') } : {}),
        })
        undo.mark()
        const writing = this.#commit(board, attempt === 0, undo)
        const batch = this.#queuedSave.get(room)
        // An edit can join the queued evidence save after this call. If that
        // batch is refused, persist the restored board once with its accepted revision.
        if (!await writing || !batch?.undo.some(other => other !== undo)) return
      }
    })()
    let pending = this.#stopping.get(room)
    if (!pending) {
      pending = new Map()
      this.#stopping.set(room, pending)
    }
    pending.set(work, stop)
    void work.finally(() => {
      pending!.delete(work)
      if (pending!.size === 0) this.#stopping.delete(room)
    }).catch(() => undefined)
    return work.catch((error: unknown) => {
      this.#port.log?.('a card’s stop could not be recorded', {
        room,
        card: id,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  /**
   * The commit a card is read by as its claim ends. For a card's only claim that
   * is what the claim committed (`#ownCommit`). A card that had another claim is
   * read from where its first one began, with every holder a writer, whatever can
   * be shown of what each made: so an amend, a rebase or a switch of branch
   * between two holders cannot leave work unread or let one approve it. Only
   * where that start cannot be reached from the commit is it said
   * (`CardCommit.apart`).
   */
  async #committedBy(board: Board, id: number, claim: Pick<IntentClaim, 'runtime' | 'sessionId' | 'cwd' | 'head' | 'at'>, head: string, branch: string | null): Promise<Pick<Intent, 'committed'>> {
    const card = board.intents.find((one) => one.id === id)
    const holder: CardMember = { runtime: claim.runtime, sessionId: claim.sessionId }
    const { cwd } = claim
    if (!card || !cwd || claim.head === undefined || card.ask?.kind === 'review' || this.#levelOf(board, holder) === 'read') return {}
    const own = (await this.#ownCommit(board, id, claim, head, branch)).committed
    const { began, committed: prior } = card
    if (!began || (began.at === claim.at && sameMember(began, holder))) return own ? { committed: own } : {}
    // One that made nothing finishes what is on the card: the commit it already says, or the newest since it began.
    const commit = own?.commit ?? (prior && await this.#contains(cwd, prior.commit, head) ? prior.commit
      : await this.#newestSince(board, id, cwd, began.head, head))
    if (!commit) return {}
    const reached = began.head !== undefined && (began.head === null || await this.#contains(cwd, began.head, commit))
    const base = reached ? began.head! : own ? own.base : claim.head
    /* The range can reach back past what this claim saw made: other finished
       cards' commits, and another member's unfinished ones. Whoever made or may
       have made any of it is a writer too, or it would review its own commit. */
    const range = await this.#port.commitsMade?.(cwd, base, commit).catch(() => null) ?? null
    const inside = new Set(range?.map((one) => one.commit))
    const within = board.intents.flatMap((one) => one.id !== id && one.state === 'done' && one.committed && one.committed.commit !== commit &&
      inside.has(one.committed.commit) ? [one.committed] : [])
    const here = this.#mayHaveMade(board, holder, cwd)
    const others = here.others.filter((one) => range ? range.some((each) => here.could(one, each.at)) : one.busy || here.claims(one).length > 0)
    const or = [...card.holders ?? [], ...own?.or ?? [], ...within.flatMap((one) => [one.by, ...one.or ?? []]), ...others]
      .filter((one, index, all) => !sameMember(one, holder) && all.findIndex((other) => sameMember(other, one)) === index)
      .map(({ runtime, sessionId }) => ({ runtime, sessionId }))
    // What came after those cards' commits is read with this one.
    const over = within.map((one) => one.commit)
    // Nothing is newer than what the card already says: it stays as it was written, and when.
    const writers = prior ? [prior.by, ...prior.or ?? []] : []
    if (!own && prior?.commit === commit && prior.base === base && !!prior.apart === !reached &&
      writers.length === or.length + 1 && [holder, ...or].every((one) => writers.some((other) => sameMember(other, one)))) return {}
    return {
      committed: {
        commit, base, branch: own?.branch ?? branch, by: holder, at: own?.at ?? Date.now(),
        ...(or.length > 0 ? { or } : {}), ...(reached ? {} : { apart: true as const }), ...(over.length > 0 ? { over } : {}),
      },
    }
  }

  /** The members besides the holder that can commit in its checkout, and whether one's turn may have run at a moment. */
  #mayHaveMade(board: Board, holder: CardMember, cwd: string): {
    readonly others: readonly TeamPeer[]
    readonly claims: (one: CardMember) => readonly IntentClaim[]
    readonly could: (one: CardMember, when: number) => boolean
  } {
    const same = compareClaimCheckouts()
    const others = this.#membersOf(board, this.#port.peers()).filter((one) => !sameMember(one, holder) && this.#levelOf(board, one) !== 'read' && same(one.cwd, cwd) === true)
    const claims = (one: CardMember): readonly IntentClaim[] => board.intents.flatMap((other) => other.claim && sameMember(other.claim, one) && other.ask?.kind !== 'review' ? [other.claim] : [])
    const could = (one: CardMember, when: number): boolean => this.#port.workedAt?.(one, when) ?? (sameMember(one, holder) || claims(one).some((held) => held.at <= when))
    return { others, claims, could }
  }

  /** Whether `commit` lies under `head`, or is it. A port that cannot say leaves it taken as so. */
  async #contains(cwd: string, commit: string, head: string): Promise<boolean> {
    return commit === head || (await this.#port.contains?.(cwd, commit, head).catch(() => false) ?? true)
  }

  /** The newest commit made in this checkout since a card began that no other finished card answers for. */
  async #newestSince(board: Board, id: number, cwd: string, from: string | null | undefined, head: string): Promise<string | null> {
    if (from === undefined || from === head) return null
    const since = async (base: string | null, to: string) => await this.#port.commitsMade?.(cwd, base, to).catch(() => null) ?? null
    const made = await since(from, head)
    if (!made) return head
    const answered = new Set<string>()
    for (const other of board.intents) {
      if (other.id === id || other.state !== 'done' || !other.committed || !made.some((one) => one.commit === other.committed!.commit)) continue
      for (const one of await since(other.committed.base, other.committed.commit) ?? [other.committed]) answered.add(one.commit)
    }
    return made.find((one) => !answered.has(one.commit))?.commit ?? null
  }

  /**
   * What this claim committed, or nothing.
   *
   * The checkout's own record says which commits were made in it and when; the
   * desk says whose turn was running then. A commit made while the holder's
   * was not is somebody else's. What another finished card answers for is
   * taken out, by its range and not by where HEAD stands, so a member that
   * finishes last still has its own change read. Where the turns of two
   * members ran, or their commits lie between each other's, the desk cannot
   * tell them apart and says so (`CardCommit.or`): one range, from the earlier
   * start. So is it where there is no such record, among those holding work
   * there. A pull makes no commit. Work begun in an earlier claim of the same
   * member counts from there.
   */
  async #ownCommit(board: Board, id: number, claim: Pick<IntentClaim, 'runtime' | 'sessionId' | 'cwd' | 'head' | 'at'>, head: string, branch: string | null): Promise<Pick<Intent, 'committed'>> {
    const card = board.intents.find((one) => one.id === id)
    const holder: CardMember = { runtime: claim.runtime, sessionId: claim.sessionId }
    const { cwd } = claim
    // A review and a member that may only read make no commit, wherever HEAD went meanwhile.
    if (!card || !cwd || claim.head === undefined || card.ask?.kind === 'review' || this.#levelOf(board, holder) === 'read') return {}
    const before = card.committed && sameMember(card.committed.by, holder) ? card.committed : null
    if (head === claim.head || before?.commit === head) return {}
    const start = before ? before.base : claim.head
    const since = async (base: string | null, to = head) => await this.#port.commitsMade?.(cwd, base, to).catch(() => null) ?? null

    const { others, claims, could } = this.#mayHaveMade(board, holder, cwd)
    const elsewhere = board.intents.filter((one) => one.id !== id && one.state === 'done' && one.committed).map((one) => one.committed!)
    const credit = (commit: string, base: string | null, or: readonly TeamPeer[]): Pick<Intent, 'committed'> => ({
      committed: { commit, base, branch, by: holder, ...(or.length > 0 ? { or: or.map(({ runtime, sessionId }) => ({ runtime, sessionId })) } : {}), at: Date.now() },
    })

    const made = await since(start)
    if (!made) {
      if (elsewhere.some((one) => one.commit === head)) return {}
      const or = others.filter((one) => one.busy || claims(one).length > 0)
      const first = or.flatMap(claims).filter((one) => one.head !== undefined && one.at < claim.at).sort((one, two) => one.at - two.at)[0]
      return credit(head, first?.head !== undefined ? first.head : start, or)
    }
    const answered = new Set<string>()
    for (const other of elsewhere) {
      if (made.some((one) => one.commit === other.commit)) for (const one of await since(other.base, other.commit) ?? [other]) answered.add(one.commit)
    }
    const mine = made.filter((one) => !answered.has(one.commit) && could(holder, one.at))
    if (mine.length === 0 || mine[0]!.commit === before?.commit) return {}
    const { commit } = mine[0]!
    /** Everything unanswered from this commit back to `oldest`, and who else may have made any of it. */
    const within = (list: typeof made, oldest: string) => {
      const part = list.slice(list.findIndex((one) => one.commit === commit), list.findIndex((one) => one.commit === oldest) + 1).filter((one) => !answered.has(one.commit))
      return others.filter((one) => part.some((each) => could(one, each.at)))
    }
    const under = (list: typeof made, oldest: string, base: string | null): string | null => list[list.findIndex((one) => one.commit === oldest) + 1]?.commit ?? base
    const oldest = mine.at(-1)!.commit
    const or = within(made, oldest)
    if (or.length === 0) return credit(commit, under(made, oldest, start), [])
    // Not to be told apart: the range begins where the first of them began, less what is answered for already.
    let whole = { list: made, base: start }
    for (const held of or.flatMap(claims)) {
      const list = held.head === undefined ? null : await since(held.head)
      if (list && list.length > whole.list.length) {
        whole = { list, base: held.head! }
        for (const other of elsewhere) if (list.some((one) => one.commit === other.commit)) for (const one of await since(other.base, other.commit) ?? [other]) answered.add(one.commit)
      }
    }
    const earliest = whole.list.findLast((one) => !answered.has(one.commit))!.commit
    return credit(commit, under(whole.list, earliest, whole.base), within(whole.list, earliest))
  }

  /**
   * Waits for every stop capture this room's cards have started but not yet
   * landed. Called before a round continues past a card stopping — before
   * `flows.completed`, so the round never opens its next card on a diff that
   * has not yet learned where the one before it stopped.
   */
  async awaitStops(room: string): Promise<void> {
    await Promise.all(this.#stopping.get(room)?.keys() ?? [])
  }

  /** Whether where a card of this room stopped is still being read and recorded. */
  stopping(room: string): boolean {
    return this.#stopping.has(room)
  }

  /**
   * How to put these cards back as they are now, should the change about to
   * be made to them not be saved: each only while it is still the copy that
   * change made — a card anything else has written since is left as it is.
   */
  #undoFor(board: Board, ids: readonly number[]): CardUndo {
    const before = new Map(board.intents.filter((one) => ids.includes(one.id)).map((one) => [one.id, one]))
    const changed: Intent[] = []
    const earlier = new Set(board.channel.map((entry) => entry.id))
    let after: Map<number, Intent> | null = null
    // The channel lines the change wrote — its "completed", the "unblocked" it caused — go with it.
    let said: ReadonlySet<string> = new Set()
    let signals: TeamEntry[] = []
    const settleSignals = (): void => {
      if (!signals.length) return
      for (const entry of signals) this.#provisionalSignals.delete(entry)
      signals = []
      this.#trim(board)
    }
    const restore = (now: Board): void => {
      if (!after) return
      now.intents = now.intents.map(one => {
        const marked = after!.get(one.id), original = before.get(one.id)
        if (!marked || !original) return one
        if (marked !== one) {
          const version = this.#retainedVersions.get(marked)
          if (!version || this.#retainedVersions.get(one) !== version) return one
        }
        const retained = original.previousClaim
        if (!retained) return original
        // Restore the disposition, respecting expiry and any intervening checkout owner.
        const retired = marked !== one && retained === marked.previousClaim
        return retired || this.#discardedWork.has(this.#workKey(board.id, original))
          ? this.#retireOwnership(original) : original
      })
      if (said.size > 0) now.channel = now.channel.filter((entry) => !said.has(entry.id))
    }
    const undo = (): void => {
      const now = this.#boards.get(board.id)
      if (now) restore(now)
      settleSignals()
    }
    // Called once the change is made: what it made is what undo recognises.
    return Object.assign(undo, {
      changed, restore,
      mark: () => {
        after = new Map(board.intents.filter((one) => ids.includes(one.id)).map((one) => [one.id, one]))
        for (const [id, original] of before) if (after.get(id) !== original) changed.push(original)
        const added = board.channel.filter(entry => !earlier.has(entry.id))
        said = new Set(added.map(entry => entry.id))
        if (this.#port.mutate) {
          signals = added.filter(entry => entry.kind === 'signal')
          for (const entry of signals) this.#provisionalSignals.add(entry)
        }
      },
      saving: (saved: Promise<void | Error | null> | undefined) => {
        if (after) this.#protectStops(board.id, before, after, saved)
        // Until storage answers, both the working holder and the holder rollback
        // could restore count when another card decides whether its checkout was exclusive.
        if (saved && after) {
          for (const original of changed) {
            const claim = original.claim
            if (!claim?.cwd || after.get(original.id)?.claim === claim ||
              this.#claimRetirements.has(checkoutWorkKey(board.id, original.id, claim))) continue
            const holder = { room: board.id, id: original.id, cwd: claim.cwd }
            this.#pendingHolders.add(holder)
            const settled = () => { this.#pendingHolders.delete(holder) }
            void saved.then(settled, settled)
          }
        }
        if (signals.length && saved) void saved.then(error => { if (error == null) settleSignals() }, () => {})
      },
    })
  }

  /**
   * Blocked intents whose dependencies are now all done become open, with a
   * signal each. Only graph blocks: an intent somebody *decided* to stop
   * (`blockedBy: 'hand'`) stays stopped — something other than the graph is
   * wrong, and only a person or the blocker knows when it is not.
   */
  #unblock(board: Board, by: TeamActor): number[] {
    const opened: number[] = []
    for (const intent of board.intents) {
      if (intent.state !== 'blocked') continue
      if (intent.blockedBy === 'hand') continue
      const deps = Array.isArray(intent.dependsOn) ? intent.dependsOn : []
      const ready = deps.every((dep) => {
        const found = board.intents.find((entry) => entry.id === dep)
        // Trimmed dependencies were settled; absence is not "unfinished".
        return found === undefined || found.state === 'done'
      })
      if (ready && deps.length > 0) {
        this.#patchIntent(board, intent.id, { state: 'open', blockedReason: null, blockedBy: null })
        this.#signal(board, by, 'unblocked', intent, null)
        opened.push(intent.id)
      }
    }
    return opened
  }

  #entryId(): string {
    this.#entryCounter += 1
    return `t-${Date.now().toString(36)}-${this.#entryCounter}`
  }

  #signal(
    board: Board,
    by: TeamActor,
    signal: TeamSignalKind,
    intent: Intent,
    detail: string | null,
  ): void {
    this.#assertMutable(board)
    board.channel.push({
      id: this.#entryId(),
      at: Date.now(),
      kind: 'signal',
      by,
      signal,
      intent: intent.id,
      title: intent.title,
      detail,
    })
  }

  #message(
    board: Board,
    args: {
      from: TeamActor
      to: TeamMessage['to']
      text: string
      state: TeamMessage['state']
      reason?: string | null
      envelope?: string | null
      batch?: TeamMessage['batch']
      about?: TeamMessage['about']
    },
  ): TeamMessage {
    this.#assertMutable(board)
    const entry: TeamMessage = {
      id: this.#entryId(),
      at: Date.now(),
      kind: 'message',
      from: args.from,
      to: args.to ?? null,
      text: args.text,
      state: args.state,
      ...(args.state === 'queued' ? { deliveryStarted: false } : {}),
      reason: args.reason ?? null,
      envelope: args.envelope ?? null,
      ...(args.batch ? { batch: args.batch } : {}),
      ...(args.about ? { about: args.about } : {}),
    }
    board.channel.push(entry)
    this.#trim(board)
    return entry
  }

  /** A row about a member, rather than from one. */
  #notice(
    board: Board,
    args: { about: TeamActor; cause: TeamNoticeCause; text: string; answering?: string | null },
  ): TeamNotice {
    const entry: TeamNotice = {
      id: this.#entryId(),
      at: Date.now(),
      kind: 'notice',
      about: args.about,
      cause: args.cause,
      text: args.text.trim().slice(0, this.#settings.messageChars) || 'The turn ended without an answer.',
      answering: args.answering ?? null,
    }
    board.channel.push(entry)
    this.#trim(board)
    return entry
  }

  /** Drops the oldest rows over the limit — but never a pending delivery. */
  #trim(board: Board): void {
    board.channel = this.#retainedChannel(board.channel, board.members.length, this.#provisionalSignals)
  }

  /** Snapshots use the normal cap. Only the working copy keeps older rows a refusal may restore. */
  #retainedChannel(channel: TeamEntry[], members: number, provisional?: WeakSet<TeamEntry>): TeamEntry[] {
    let over = channel.length - roomCap(members, CHANNEL_LIMIT, CHANNEL_PER_MEMBER, CHANNEL_CEILING)
    if (over <= 0) return channel
    if (provisional) for (const entry of channel) if (provisional.has(entry)) over--
    if (over <= 0) return channel
    return channel.filter((entry) => {
      if (over <= 0) return true
      const pinned =
        entry.kind === 'message' && (entry.state === 'queued' || entry.state === 'held')
      if (pinned || provisional?.has(entry)) return true
      over -= 1
      return false
    })
  }

  /** Drops the oldest settled intents over the limit; live work is never dropped. */
  #trimIntents(board: Board): boolean {
    let over = board.intents.length - roomCap(board.members.length, INTENT_LIMIT, INTENTS_PER_MEMBER, INTENT_CEILING)
    if (over <= 0) return false
    const count = board.intents.length
    board.intents = board.intents.filter((intent) => {
      if (over <= 0) return true
      if (intent.state !== 'done' && intent.state !== 'abandoned') return true
      const pending = this.#cardSaves.get(cardSaveKey(board.id, intent.id))
      if (pending) {
        pending.recheckTrim = true
        return true
      }
      over -= 1
      return false
    })
    return board.intents.length < count
  }

  #enqueue(
    peer: TeamPeer,
    entryId: string,
    roots: readonly string[],
    envelope: string,
    byUser = false,
    from: TeamSender | null = null,
    errand?: Errand,
  ): void {
    const key = keyOf(peer.runtime, peer.sessionId)
    const waiting = this.#pending.get(key) ?? []
    waiting.push({
      entryId,
      roots,
      envelope,
      receiver: { runtime: peer.runtime, sessionId: peer.sessionId },
      ...(byUser ? { byUser } : {}),
      ...(from ? { from } : {}),
      ...(errand ? { errand } : {}),
    })
    this.#pending.set(key, waiting)
  }

  /** Takes back a row for a message that never went and is no longer wanted. */
  #withdraw({ roots, entryId }: PendingDelivery): void {
    for (const root of roots) {
      const board = this.#boards.get(root)
      if (!board?.channel.some((entry) => entry.id === entryId)) continue
      board.channel = board.channel.filter((entry) => entry.id !== entryId)
      this.#commit(board)
    }
  }

  /**
   * Takes matching pending deliveries out of the queue and patches their
   * channel rows — the shape of every policy change that applies to what is
   * already in the air.
   */
  #sweepPending(
    matches: (pending: PendingDelivery) => boolean,
    patch: { state: TeamMessage['state']; reason: string },
  ): void {
    for (const [key, waiting] of this.#pending) {
      const keep: PendingDelivery[] = []
      for (const pending of waiting) {
        if (!matches(pending)) {
          keep.push(pending)
          continue
        }
        this.#updateEntry(pending.roots, pending.entryId, patch)
      }
      if (keep.length === 0) this.#pending.delete(key)
      else if (keep.length !== waiting.length) this.#pending.set(key, keep)
    }
  }

  #updateEntry(roots: readonly string[], entryId: string, patch: Partial<TeamMessage>, durable = false): Promise<Error | null>[] {
    const writes: Promise<Error | null>[] = []
    for (const root of roots) {
      const board = this.#boards.get(root)
      if (!board?.channel.some(entry => entry.kind === 'message' && entry.id === entryId)) continue
      const delivery = patch.state === undefined ? {} : { deliveryStarted: patch.state === 'queued' ? false : undefined }
      board.channel = board.channel.map((entry) =>
        entry.id === entryId && entry.kind === 'message' ? { ...entry, ...delivery, ...patch } : entry,
      )
      const saved = this.#commit(board, true, undefined, durable)
      if (saved) writes.push(saved)
    }
    return writes
  }

  /** Every board holding a copy of this entry — old cross-workspace rows included. */
  #rootsHolding(entryId: string): string[] {
    const roots: string[] = []
    for (const board of this.#boards.values()) {
      if (board.channel.some((entry) => entry.id === entryId)) roots.push(board.id)
    }
    return roots
  }

  /**
   * Resolves a name to one live conversation *on this board*, or explains
   * exactly why not.
   *
   * The conversation's title first; failing that, the *agent's* name —
   * because an ACP conversation is born untitled (the title is the agent's
   * to give, and many never do), and "message the Cursor conversation" is
   * how a person or a model actually says it when there is only one.
   * Ambiguity is refused with the candidates, never guessed at — and the
   * candidates, like the roster on a miss, only ever name this board's own
   * conversations.
   */
  async #resolve(
    to: string,
    caller: TeamPeer,
    board: Board,
  ): Promise<{ peer: TeamPeer } | { refusal: string }> {
    const needle = (to ?? '').trim().toLowerCase()
    if (needle === '') return { refusal: 'no conversation was named. Say who it is for.' }
    const onBoard = this.#membersOf(board, this.#port.peers())
    const peers = onBoard.filter(
      (peer) => !(peer.runtime === caller.runtime && peer.sessionId === caller.sessionId),
    )
    // The nickname first: it is the only name guaranteed to exist and to be
    // unique on this board, which is what makes a room of identical
    // conversations addressable at all. Title and agent stay as they were, so
    // an agent that learned to say “API migration” keeps working.
    const named = peers.filter((peer) => this.#nameOn(board, peer).toLowerCase() === needle)
    const titled =
      named.length > 0 ? named : peers.filter((peer) => (peer.title ?? '').toLowerCase() === needle)
    const byAgent =
      titled.length > 0
        ? titled
        : peers.filter((peer) => peer.agent.toLowerCase() === needle)
    const loose =
      byAgent.length > 0
        ? byAgent
        : peers.filter(
            (peer) =>
              (peer.title ?? '').toLowerCase().includes(needle) ||
              peer.agent.toLowerCase().includes(needle),
          )
    if (loose.length === 1 && loose[0]) return { peer: loose[0] }
    if (loose.length > 1) {
      return {
        refusal: `“${to}” matches ${loose.length} conversations: ${loose
          .map((peer) => this.#addressOf(board, peer))
          .join(', ')}. Name one exactly.`,
      }
    }
    const roster =
      peers.length > 0
        ? ` In this room: ${peers.map((peer) => this.#addressOf(board, peer)).join(', ')}.`
        : ' Nothing else is live on this board.'
    return {
      refusal: `no conversation in this room is named “${to}”.${roster} A message reaches this room's members and nobody else.`,
    }
  }

  /** How a peer is addressed, said the way the roster prints it. */
  #addressOf(board: Board, peer: TeamPeer): string {
    const nickname = this.#nameOn(board, peer)
    return peer.title ? `${nickname} (“${peer.title}”)` : `${nickname} (${peer.agent})`
  }

  /**
   * What a member is called on its board — assigned once and then kept.
   *
   * Derived from the model rather than randomised, because this is the string
   * an agent has to type back to reach a peer: `Opus`, `Gemini`, `Codex`. A
   * random tag would be unique and unusable, which is the wrong half of the
   * problem to solve. Ties get a number, so a second Opus is `Opus 2` and the
   * first one's name never changes under it — a name that moves is not a name.
   */
  #nameOn(board: Board, peer: TeamPeer): string {
    const key = keyOf(peer.runtime, peer.sessionId)
    const membership = this.#goalMembership(board.id)
    if (membership) {
      const seat = membership.seats.find((candidate) =>
        candidate.session.runtime === peer.runtime && candidate.session.sessionId === peer.sessionId,
      )
      const name = seat ? memberNames(this.#addressableSeats(board.id, membership.seats), membership.legacy).get(String(seat.id)) : undefined
      if (name) return name
    }
    /* Names are unique among the members of *this room*, not among every
       conversation that ever passed through it and not among everything
       running anywhere.

       Both halves have been wrong in production. Deduping on liveness alone
       held a name on a board its holder had walked off — a GPT that moved
       rooms left the next GPT in the old one answering to "GPT 2" while being
       its only GPT. Deduping on membership *and* liveness numbered a
       relaunched room's agents upward forever — "Gemini 2", "Gemini 3",
       "Gemini 4", each the only Gemini present — because a board carried
       members whose conversations were long gone and nothing ever took them
       off it. What ended that is not the liveness test but the ghost: a
       member that cannot be reopened is dropped from the board now, and one
       that is merely not open is drawn on the rail like anybody else. So the
       members are the roster, and the roster is what a name is unique in.

       `nicknames` is deliberately not pruned when somebody leaves — a member
       that comes back keeps the name it had — and the channel keeps its own
       copy at write time, so an old row still reads correctly whatever
       happens to the map afterwards. */
    const live = this.#namesHeldOn(board, key)
    const held = board.nicknames[key]
    /* A member that comes back keeps the name it had — unless somebody living
       took it while it was away, in which case it is renamed rather than
       allowed to collide. Two members answering to one name is the exact state
       the nickname exists to end, and addressing depends on it. */
    if (held && !live.has(held)) return held
    const base = peer.seatedAs ?? shortModelName(peer.model) ?? peer.agent
    let name = base
    for (let n = 2; live.has(name); n += 1) name = `${base} ${n}`
    board.nicknames[key] = name
    return name
  }

  /**
   * The names spoken for on a board: held by a member of it.
   *
   * One rule, two callers — `#nameOn` picking a name and `rename` refusing
   * one. They disagreed before, and a disagreement here is two members
   * answering to the same word.
   *
   * Membership is the whole test. It used to also require the conversation to
   * be *running*, which was the only way to keep a room from numbering its
   * agents upward forever while a board carried members that no longer
   * existed. Members are drawn whether or not they are open now, and one that
   * cannot be reopened is dropped from the board rather than kept as a ghost
   * — so the list this walks is the list on screen, and a name held by a
   * member somebody can see is a name the next member must not be given.
   * Requiring liveness here would hand a relaunched room's new Opus the name
   * the Opus above it is already answering to.
   */
  #namesHeldOn(board: Board, except?: string): Map<string, string> {
    const taken = new Map<string, string>()
    for (const member of board.members) {
      if (member === except) continue
      const name = board.nicknames[member]
      if (name) taken.set(name, name)
    }
    return taken
  }

  /** Rename a member. Refused rather than silently deduped: two members
      answering to one name is exactly the state the nickname exists to end. */
  rename(id: string, runtime: string, sessionId: string, to: string): string {
    const board = this.#mutableBoardById(id)
    const name = to.trim()
    if (name === '') return 'A member needs a name. Nothing was changed.'
    const key = keyOf(runtime as RuntimeId, sessionId)
    /* Only what a running member of this room actually answers to. Scanning
       the whole `nicknames` map refused a name whose last holder had left the
       room or stopped running — a word nobody would answer to, reserved
       forever by a row kept for return-name stability. */
    for (const held of this.#namesHeldOn(board, key).keys()) {
      if (held.toLowerCase() === name.toLowerCase()) {
        return `Refused: “${name}” is already taken in this room.`
      }
    }
    board.nicknames[key] = name
    this.#commit(board)
    return `Renamed to ${name}.`
  }

  #counts(board: Board): string {
    const count = (state: IntentState): number =>
      board.intents.filter((intent) => intent.state === state).length
    const parts: string[] = []
    for (const state of ['open', 'claimed', 'blocked', 'done'] as const) {
      const n = count(state)
      if (n > 0) parts.push(`${n} ${state}`)
    }
    return parts.length > 0 ? `The board has ${parts.join(' · ')}` : 'The board is empty'
  }

  /**
   * The cards on this board whose words a caller may not read yet: every card
   * of an open blind review round but the caller's own. What a reviewer
   * wrote — its note, its context package — is released to the others only
   * when the round closes; a person's own view of the board is never this.
   */
  #embargoed(board: Board, caller: { readonly runtime: string; readonly sessionId: string }): ReadonlySet<number> {
    const hidden = new Set<number>()
    for (const round of this.#flows?.blindRounds?.(board.id) ?? []) {
      for (const card of round.cards) {
        const holder = round.holders.find((one) => one.card === card)
        if (holder?.runtime !== caller.runtime || holder.sessionId !== caller.sessionId) hidden.add(card)
      }
    }
    return hidden
  }

  /** Whether a conversation holds a card of an open blind review round on this board. */
  #inBlindRound(board: Board, runtime: string, sessionId: string): boolean {
    return (this.#flows?.blindRounds?.(board.id) ?? []).some((round) =>
      round.holders.some((one) => one.runtime === runtime && one.sessionId === sessionId))
  }

  #renderBoard(board: Board, viewer?: { readonly runtime: string; readonly sessionId: string }): string {
    if (board.intents.length === 0) {
      return 'The board is empty. Add work with add_intent — a title, the files it will own, and what it depends on.'
    }
    const hidden = viewer ? this.#embargoed(board, viewer) : new Set<number>()
    const lines = board.intents.map((intent) => {
      if (hidden.has(intent.id)) {
        const state = intent.state === 'claimed' ? 'under review' : intent.state
        return `#${intent.id} ${state} — ${intent.title} (its review is released when the round closes)`
      }
      const status =
        intent.state === 'claimed' && intent.claim
          ? `claimed by ${this.#holderName(board, intent)} (${ago(intent.claim.at)})`
          : intent.state === 'blocked'
            ? `blocked${(Array.isArray(intent.dependsOn) ? intent.dependsOn : []).length > 0 ? ` (waiting on ${(Array.isArray(intent.dependsOn) ? intent.dependsOn : []).map((dep) => `#${dep}`).join(', ')})` : ''}${intent.blockedReason ? ` — ${intent.blockedReason}` : ''}`
            : intent.state
      const files = intent.files.length > 0 ? `\n    files: ${intent.files.join(', ')}` : ''
      const note = intent.state === 'done' && intent.note ? ` — ${intent.note}` : ''
      const handoff =
        intent.state === 'done' && intent.handoff
          ? `\n    context package available — get_context(${intent.id})`
          : ''
      const instructions = [intent.detail, personAdditionWords(intent)].filter(Boolean).join('\n\n')
      const detail = instructions && intent.state !== 'done' ? `\n    ${instructions}` : ''
      return `#${intent.id} ${status} — ${intent.title}${note}${detail}${files}${handoff}`
    })
    // The same first line status gives: a Seat that only lists the board inside its brief's turn still reads what the Team is for.
    const named = board.name?.trim() ? `Team: ${board.name.trim()}\n` : ''
    return `${named}${this.#counts(board)}.\n\n${lines.join('\n')}`
  }

  /**
   * Saves a board and tells every window. On a Goal board the answer is the
   * outcome of the save this change rides in — null once it is durable, or
   * why it is not — for a verb that must not report success on a write that
   * never landed. `undo` puts the change back should that save fail, before
   * any later save is built, so nothing refused is ever written afterwards.
   */
  #commit(
    board: Board, touchActivity = true, undo?: () => void, durable = false, rosterOnly = false,
  ): Promise<Error | null> | undefined {
    if (touchActivity) board.updatedAt = Date.now()
    this.#trim(board)
    const state = this.#stateOf(board)
    if (this.#port.mutate) {
      const queued = this.#queuedSave.get(board.id)
      if (queued) {
        if (undo) queued.undo.push(undo)
        if (!rosterOnly) queued.rosterOnly = false
        return queued.outcome
      }
      let resolve!: (error: Error | null) => void
      const entry: QueuedSave = {
        undo: undo ? [undo] : [],
        claims: new Map(),
        rosterOnly,
        settled: false,
        outcome: new Promise<Error | null>((done) => { resolve = done }),
        resolve: (error) => resolve(error),
      }
      this.#queuedSave.set(board.id, entry)
      let saved: TeamState | null = null
      let skippedRoster = false
      const begin = (): TeamState | null => {
        // From here on a change joins the next save, not this one.
        if (this.#queuedSave.get(board.id) === entry) this.#queuedSave.delete(board.id)
        /* A Goal-plane write carried this save before it began, wrote every
           field of it and answered it: there is nothing of its own left, and
           a run of it now could only fail where nobody is listening. */
        if (entry.settled) return null
        // A wrap can finish while a roster save waits for the Goal queue.
        if (entry.rosterOnly && !this.#canSaveRoster(board)) {
          skippedRoster = true
          this.#settleSave(entry, null)
          return null
        }
        saved = this.#stateOf(this.#boards.get(board.id) ?? board)
        return saved
      }
      // A refusal is put back inside the Goal's queue, before its next task can read the board.
      const refused = (error: Error): void => {
        if (this.#queuedSave.get(board.id) === entry) this.#queuedSave.delete(board.id)
        if (!this.#settleSave(entry, error)) return
        this.#settleCheckout(saved ?? state, error)
        this.#problem = error.message
        this.#notify(this.#stateOf(this.#boards.get(board.id) ?? board))
      }
      this.#writes = this.#writes
        .then(() => this.#port.mutate!(begin, refused))
        .then(
          () => {
            if (skippedRoster) return
            if (this.#queuedSave.get(board.id) === entry) this.#queuedSave.delete(board.id)
            if (saved) this.#settleCheckout(saved, null)
            this.#settleSave(entry, null)
            this.#problem = null
            const now = this.#boards.get(board.id) ?? board
            this.#notify(saved ?? this.#stateOf(now))
            this.#wake(now)
          },
          (error: unknown) => refused(error instanceof Error ? error : new Error(String(error))),
        )
      return entry.outcome
    }
    this.#notify(state)
    /* Every card that becomes claimable becomes claimable here. Waking from
       the commit is what makes a wait free: nobody polls, and a seat is in
       its claim within a tick of the write that opened its card. */
    this.#wake(board)
    const stored: StoredBoard = {
      version: 1,
      id: board.id,
      name: board.name,
      updatedAt: board.updatedAt,
      root: board.root,
      members: board.members,
      nextIntent: board.nextIntent,
      nextPlan: board.nextPlan,
      plans: board.plans,
      nicknames: board.nicknames,
      roles: board.roles,
      roster: board.roster,
      ...(board.cwd && board.cwd !== board.root ? { cwd: board.cwd } : {}),
      messaging: board.messaging,
      intents: board.intents,
      channel: board.channel,
    }
    /* Named for the room, not the folder. A project holds several now, and
       filing them all under the folder meant the second one written erased
       the first. The old files are still read: their name is the folder, and
       `load` takes it as the room's id. */
    const file = join(this.#dir, `${encodeURIComponent(board.id)}.json`)
    const retirements = this.checkoutRetirementsFor(state)
    const written = this.#write(board.id, file, JSON.stringify(retirements.length ? { ...stored, retiredWork: retirements } : stored))
    if (this.#contenders(state).length) return written.then(error => {
      if (error) undo?.()
      this.#settleCheckout(state, error)
      return error
    })
    if (durable) return written
  }

  /** Runs `then` once a save is durable — at once on a board with no Goal behind it — and never after one that failed. */
  #afterSaved(saved: Promise<Error | null> | undefined, then: () => void): void {
    if (!saved) {
      then()
      return
    }
    void saved.then((error) => { if (!error) then() })
  }

  /** Queue the card change and measure the checkout if it released a claim. */
  #saveCard(board: Board, previous: Intent, undo: CardUndo): Promise<Error | null> | undefined {
    const saved = this.#commit(board, true, undo)
    undo.saving(saved)
    if (previous.claim && board.intents.find(card => card.id === previous.id)?.claim === null) {
      void this.#captureStop(board.id, previous.id, previous.claim, saved)
    }
    if (!saved) return
    const changes = undo.changed.map(before => ({ key: cardSaveKey(board.id, before.id), before }))
    const tracked: Promise<Error | null> = saved.then((error) => {
      let cleared = false, recheckTrim = false
      for (const { key } of changes) {
        const pending = this.#cardSaves.get(key)
        if (pending?.saved === tracked) {
          this.#cardSaves.delete(key)
          cleared = true
          if (pending.recheckTrim) recheckTrim = true
        }
      }
      if (recheckTrim && this.#boards.get(board.id) === board && !this.#holds.has(board.id) &&
        this.#port.canMutateBoard?.(board.id).ok !== false && this.#trimIntents(board)) this.#commit(board, false)
      if (cleared) this.#wake(board, tracked)
      return error
    })
    for (const { key, before } of changes) this.#cardSaves.set(key, { board, before, saved: tracked })
    return tracked
  }

  /**
   * Settles one Goal board save, once: a failure puts back what rode in it,
   * newest first, before anything is built from the board again. False when
   * it was already settled — carried by a save the Goal plane made.
   */
  #settleSave(entry: QueuedSave, error: Error | null): boolean {
    if (entry.settled) return false
    entry.settled = true
    if (error) for (const undo of [...entry.undo].reverse()) undo()
    // Included claims already received their durable decision. A successful board write
    // that left an acquisition out must refuse that claimant and release its checkout waiters.
    for (const [key, { receipt }] of entry.claims) {
      if (this.#claimRetirements.get(key) === receipt) this.#finishClaim(key, receipt, error ?? this.#supersededClaim())
    }
    entry.resolve(error)
    return true
  }

  /**
   * The Goal plane's own claim or release of a Goal's cards, made to this
   * engine's one copy of the board and saved by `save`, which the caller
   * makes inside the Goal's queue it already holds. The board as it stands —
   * this engine's own changes not yet saved included — is what is saved, so
   * a change of the Goal plane's and one of this engine's to the same card
   * are one sequence, never two copies. Should the save fail, the Goal
   * plane's change is put back and the refusal thrown. A board this engine
   * does not hold yet (recovery, before the rooms are read) is answered
   * false, and the caller writes the document itself: there is no second
   * copy to keep up with.
   */
  async goalPlaneWrite(
    goal: string,
    patch: (intents: readonly Intent[]) => readonly Intent[],
    save: (state: TeamState) => Promise<void>,
    options: { readonly carry?: boolean } = {},
  ): Promise<boolean> {
    const board = this.#boards.get(goal)
    if (!board || !this.#port.mutate) return false
    const before = new Map(board.intents.map((one) => [one.id, one]))
    const queued = this.#queuedSave.get(goal)
    let proposed = patch(board.intents)
    const removed = queued?.claims.size ? [...queued.claims].filter(([key, { receipt }]) =>
      this.#claimRetirements.get(key) === receipt &&
      !proposed.some(card => card.claim && checkoutWorkKey(goal, card.id, card.claim) === key)) : []
    const projected = { ...board }
    if (removed.length) {
      // The carrying write never owned these claims. Undo only their cards and activity before
      // applying the Goal's change, leaving every other participant in the same save intact.
      for (const [, { undo }] of removed.toReversed()) undo.restore(projected)
      proposed = patch(projected.intents)
    }
    const next = this.#carryWork(board, proposed, projected.intents)
    const ids = next.filter((one) => before.get(one.id) !== one).map((one) => one.id)
    // Nothing moved: nothing to save, and nothing of this engine's rides along.
    if (ids.length === 0 && next.length === board.intents.length) return true
    const undo = this.#undoFor(board, ids)
    board.intents = next
    board.nextIntent = Math.max(board.nextIntent, ...next.map((one) => one.id + 1))
    board.updatedAt = Date.now()
    undo.mark()
    /* A save of this engine's not yet begun is carried by this one: what rides
       in it is in this snapshot, so `save` has to write all of it — the name,
       messaging and plans as well as the cards and the channel — because the
       carried save is answered as done the moment `save` lands, and its own
       run is skipped (`begin` answers null). Not while the Goal plane is in the middle of
       an operation of its own (`carry: false`) — a wrap, say, whose receipt
       was read from the board before those changes — when the caller saves
       its own change alone and this engine's wait their turn. */
    const carried = options.carry === false ? undefined : queued
    if (carried) this.#queuedSave.delete(goal)
    const removedSignals = new Set(removed.length ? board.channel.filter(entry => !projected.channel.includes(entry)) : [])
    const state = this.#stateOf(removedSignals.size ? { ...board, channel: projected.channel } : board)
    const ownClaims = changedClaims([...before.values()], next)
    try {
      const saving = save(state)
      undo.saving(saving)
      await saving
    } catch (error) {
      undo()
      this.#settleCheckout({ ...state, intents: ownClaims }, error instanceof Error ? error : new Error(String(error)))
      if (carried && !carried.settled && !this.#queuedSave.has(goal)) this.#queuedSave.set(goal, carried)
      this.#notify(this.#stateOf(this.#boards.get(goal) ?? board))
      throw error
    }
    if (removedSignals.size) board.channel = board.channel.filter(entry => !removedSignals.has(entry))
    if (!carried) for (const [key, { receipt }] of removed) this.#finishClaim(key, receipt, this.#supersededClaim())
    this.#settleCheckout(options.carry === false ? { ...state, intents: ownClaims } : state, null)
    if (carried) this.#settleSave(carried, null)
    this.#problem = null
    /* Whatever claim this write just cleared to nothing — a Goal Seat's own
       release, chief among them — records where its checkout stood the same
       way `#patchIntent` does (issue #1035), but not from here: the caller
       above already holds the Goal's own queue to make this write (`save`
       runs inside it), and `#captureStop` ends in a save of its own. Calling
       it from here would queue that save behind this very write on the same
       queue, and this write is what the queue is waiting to finish first —
       a deadlock the moment a checkout ever actually answered (review round
       2 on #1042). The caller records `until` itself, in the same patch this
       write already carries, before it ever reaches this queue. */
    const now = this.#boards.get(goal) ?? board
    this.#notify(this.#stateOf(now))
    this.#wake(now)
    return true
  }

  /**
   * Removes a board's file, through the same chain its writes go down.
   *
   * On its own queue a delete could land before a write already in flight,
   * and the room would be back on disk at the next launch having been deleted
   * in the interface — the kind of thing that looks like a ghost and is a
   * race. Queuing `null` as the content is how the writer is told to unlink
   * rather than write, so ordering is preserved by construction.
   */
  #erase(file: string): Promise<Error | null> {
    return this.#write(null, file, null)
  }

  #persistInbound(): void {
    this.#write(null, join(this.#dir, 'inbound.json'), JSON.stringify(Object.fromEntries(this.#inbound)))
  }

  /**
   * Serialised, coalesced, write-then-rename. A crash mid-write cannot
   * truncate a board; a burst of mutations becomes one write; and a failure
   * is *kept* — `problem` on every board's state until a write succeeds —
   * because mutations that report success while nothing reaches disk are a
   * board that forgets an acknowledged claim at the next restart.
   */
  /**
   * Queues one file's content, or `null` to unlink it, and answers when that
   * operation has actually happened.
   *
   * The returned promise is what a caller needs to *report* an outcome rather
   * than assume one, and only the delete uses it: a write is reported through
   * `problem` on the board's own state, which a deleted board no longer has.
   * It resolves to the error rather than rejecting, because every existing
   * caller ignores it and an unhandled rejection is not the failure mode this
   * is for.
   */
  #write(root: string | null, file: string, content: string | null): Promise<Error | null> {
    this.#queuedContent.set(file, content)
    let settle: (outcome: Error | null) => void = () => {}
    const done = new Promise<Error | null>((resolve) => {
      settle = resolve
    })
    if (this.#queuedFiles.has(file)) {
      /* Coalesced into the operation already queued, which is the one that
         will decide this file's fate. */
      const pending = this.#coalesced.get(file) ?? []
      this.#coalesced.set(file, [...pending, settle])
      return done
    }
    this.#queuedFiles.add(file)
    this.#writes = this.#writes.then(async () => {
      /* The moment this pass stops accepting coalesced callers is the moment
         it takes the ones it has — here, together, with nothing between.

         They used to be drained at the *end* of the pass, from a list the
         whole file shared, and a caller could join that list after this pass
         had already started writing: `#queuedFiles` no longer named the file,
         so the next write opened a new pass, and a write after *that*
         coalesced into the new pass while sitting in the old list. The old
         pass then settled it — told a caller its write was done while its
         content was still waiting for the next pass, and told it *success*
         even when that next pass went on to fail. Passes never overlapped on
         disk; `#writes` is one chain. What was wrong was who each pass
         reported to. #35. */
      this.#queuedFiles.delete(file)
      const waiters = this.#coalesced.get(file) ?? []
      this.#coalesced.delete(file)
      const finish = (outcome: Error | null): void => {
        settle(outcome)
        for (const waiting of waiters) waiting(outcome)
      }
      const latest = this.#queuedContent.get(file)
      this.#queuedContent.delete(file)
      if (latest === undefined) {
        finish(null)
        return
      }
      try {
        // `null` is a delete: see `#erase`. A missing file is the outcome
        // asked for, so its absence is not a failure.
        if (latest === null) {
          await rm(file, { force: true })
          if (this.#problem !== null) {
            this.#problem = null
            this.#pushStates(root)
          }
          finish(null)
          return
        }
        await mkdir(this.#dir, { recursive: true })
        const temp = `${file}.tmp`
        await writeFile(temp, latest)
        await rename(temp, file)
        if (this.#problem !== null) {
          this.#problem = null
          this.#pushStates(root)
        }
        finish(null)
      } catch (error) {
        this.#problem = `The board could not be saved: ${errorText(error)}. What is on screen is ahead of what is on disk.`
        this.#pushStates(root)
        finish(error instanceof Error ? error : new Error(errorText(error)))
      }
    })
    return done
  }

  /** Callers waiting on a file whose operation was coalesced into another. */
  readonly #coalesced = new Map<string, ((outcome: Error | null) => void)[]>()

  /** Re-pushes state so a `problem` change reaches every window. */
  #pushStates(root: string | null): void {
    const boards = root !== null ? [this.#boards.get(root)].filter(Boolean) : [...this.#boards.values()]
    for (const board of boards) {
      if (board) this.#notify(this.#stateOf(board))
    }
  }
}

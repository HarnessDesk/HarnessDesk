import type { AgentEntrySelection } from './agent.js'
import type { LeadStage } from './lead-stage.js'
import type { SeatRan } from './seat-ran.js'
import type { CeilingLevel, EvidenceRecord, SeatId, SeatRecord, Sha } from './evidence.js'
import type { FindingReceipt } from './findings.js'
import type { FlowPermission, FlowSeat } from './flow.js'
import type { TriggerBudgetState, TriggerSource } from './intake.js'
import type { Intent, TeamEntry, TeamSnapshotOrder, TeamState } from './team.js'

export type GoalId = string
export type GoalState = 'open' | 'wrapping' | 'wrapped'
export type GoalActivity = 'working' | 'needs-you' | 'ready-to-wrap'

export type GoalOrigin =
  | { kind: 'person' }
  | { kind: 'legacy'; source: string }
  | { kind: 'flow'; run: string }
  | { kind: 'trigger'; trigger: string; event: string }

/** A Seat's name, captured once into a receipt rather than looked up later. */
export interface GoalReceiptMember {
  readonly seat: SeatId
  readonly agent: string | null
  readonly seatLabel: string
  readonly name?: string
  /** The model it last ran on; null where it named none. On a receipt without `ran`, what was asked for, which is not read. */
  readonly model?: string | null
  /** What it ran on and how long it worked, frozen at wrap; absent where the desk kept nothing of its turns. */
  readonly ran?: SeatRan
  /** Role when wrapped; absent on older receipts. */
  readonly role?: string | null
  /** Retained conversation; absent on receipts written before this field existed. */
  readonly session?: SeatRecord['session']
}

/**
 * One `GoalReceipt['evidence']` id, and the Seat (if any) that produced it.
 *
 * `seatLabel` is captured directly from that Seat's own record, rather than
 * left to a `members` lookup by `seat`: a restored Seat — history a backup
 * brought, never one this Goal held — can still produce evidence for it, and
 * `GoalReceipt['members']` excludes a restored Seat the same way `seats`
 * does. Without its own copy here, that evidence would have nowhere left to
 * learn a name from once the receipt is read back. Null when the Seat could
 * not be resolved, or the entry predates this field.
 */
export interface GoalReceiptEvidenceSeat {
  readonly id: string
  readonly seat: SeatId | null
  readonly seatLabel?: string | null
}

/** A finishable effort. Its Seats, rather than this document, say who belongs. */
export interface Goal {
  readonly id: GoalId
  readonly root: string
  readonly cwd: string
  readonly sentence: string
  readonly state: GoalState
  readonly revision: number
  readonly checkout: 'shared' | 'isolated'
  readonly dependsOn: readonly GoalId[]
  readonly origin: GoalOrigin
  readonly createdAt: number
  readonly updatedAt: number
  readonly receipt: string | null
  /**
   * Whether a closed review round's findings are posted to this Goal's bound
   * pull request. Absent means the default: on for a bound pull request,
   * local-only without one. A person's preference, never a Seat's.
   */
  readonly findingPublication?: boolean
  /**
   * The commit every Seat of this Goal works at, each in a checkout of its
   * own cut from it: set by the host alone, for a front-door review of a
   * branch, a pull request or a diff. Absent, Seats work where the Goal does.
   */
  readonly at?: Sha
}

export interface GoalCitation {
  readonly goal: GoalId
  readonly receipt: string
  readonly project: string
  readonly path: string
  readonly at: Sha
}

/** One kind of thing a wrap leaves in the project, and why: one line of the receipt. */
export interface GoalKept {
  readonly what: 'branch' | 'worktree'
  readonly names: readonly string[]
  /** The Seats whose lanes these are. Absent where none is known, and on receipts from before it was recorded. */
  readonly seats?: readonly SeatId[]
  /** The desk's own words for the reason, the same for one and for many. */
  readonly why: string
  /** What the person can do about it, in one sentence. Absent where there is nothing to do. */
  readonly todo?: string
}

export interface GoalReceipt {
  /** Wrap archives idle member conversations; working or refused members stay. */
  readonly conversations?: { readonly archived: number; readonly stayed: number; /** The test reports the Trash took from their worktrees. */ readonly reports?: readonly string[] }
  /** Run choices frozen at wrap; absent on receipts made before these were recorded. */
  readonly runs?: readonly { readonly run: string; readonly attended: boolean; readonly overrides?: Readonly<Record<string, readonly FlowSeat[]>> }[]
  readonly version: 1
  readonly id: string
  readonly goal: GoalId
  readonly sentence: string
  readonly wrappedAt: number
  readonly summary: string
  readonly cards: readonly {
    id: number
    /** Host board context frozen at wrap; absent on older receipts. */
    title?: string
    seat?: SeatId
    /** A dropped attempt the Run's recorded comparison did not keep. Older receipts omit this fact. */
    notKept?: true
    resolution: 'finished' | 'dropped'
    reason: string | null
  }[]
  readonly seats: readonly SeatId[]
  /**
   * Who held each Seat named in `seats` and `answers`, in the receipt's own
   * words — an Agent's name where it had one, and always what it ran. A live
   * lookup cannot stand in for this: `GoalView.members` answers `[]` the
   * moment a Goal wraps, and a receipt is read later, by someone who was
   * never there to look anything up elsewhere. Optional because a receipt
   * wrapped before this field existed has none; a reader falls back to the
   * bare Seat id it always showed.
   */
  readonly members?: readonly GoalReceiptMember[]
  readonly evidence: readonly string[]
  /**
   * Which Seat produced each entry of `evidence`, by id — null when the desk
   * observed it unattended. Optional for the same reason `members` is.
   */
  readonly evidenceSeats?: readonly GoalReceiptEvidenceSeat[]
  readonly answers: readonly {
    seat: SeatId
    session: SeatRecord['session']
    turn: string | null
    text: string
    partial: boolean
    stopReason: string | null
  }[]
  readonly lanes: readonly {
    lane: string
    cwd: string
    dirty: boolean | null
    retained: true
  }[]
  /**
   * What the Team's lanes leave in the project. A preview says what will stay, and
   * the finished receipt what did. Empty: nothing stays. Absent: the version that
   * wrapped it did not look, and `lanes` is all it recorded.
   */
  readonly kept?: readonly GoalKept[]
  readonly revisions: readonly {
    cwd: string
    head: Sha | null
    dirty: boolean | null
  }[]
  readonly citations: readonly GoalCitation[]
  readonly gaps: readonly string[]
  /** The findings this Goal owned when it wrapped, frozen. Absent: the version that wrapped it did not record them. */
  readonly findings?: FindingReceipt
  /**
   * Where this Goal came from, frozen at wrap: which trigger, its source, the
   * host's own label ("from PR #12"), and why unattended work on it stopped —
   * `null` when it never stopped, `undefined` if it wrapped before Intake
   * observed anything on it. Absent entirely for an ordinary Goal, or a
   * receipt wrapped before this field existed.
   */
  readonly intake?: {
    readonly trigger: string
    readonly source: TriggerSource
    readonly label: string
    readonly stop: TriggerBudgetState['stop']
  }
}

/** The mutable board payload contains neither members nor a second Plan API. */
export interface GoalBoard {
  readonly nextIntent: number
  readonly messaging: boolean
  readonly intents: readonly Intent[]
  readonly channel: readonly TeamEntry[]
}

/**
 * Where the review of a Team's committed work stands, on a Team without a
 * Flow whose members include one that reviews. `waiting`: it has not read the
 * commit and nothing is under way. `reading`: it is reading, or was asked and
 * hears when its turn ends. `unheard`: it asked for changes, and whoever is to
 * make them has not been told. `sent-back`: its last word asked for changes, and
 * no fix is open for them.
 */
export interface TeamReviewStanding {
  readonly state: 'waiting' | 'reading' | 'unheard' | 'sent-back'
  /** The card to open: the work that waits to be read, the fix nobody was told of, or the review that asks for changes. */
  readonly card: number
  /** The reviewing member by its name on the Team, or those who have not heard. */
  readonly by: string
}

export interface GoalView {
  /** Capture of this Goal's document and seat registry. Its live board carries its own capture. */
  readonly captured?: TeamSnapshotOrder
  /** Host attention stage; absent on older desks. */
  readonly stage?: LeadStage
  readonly stageReason?: string
  /** Host-owned read mark; absent on older desks means never opened. */
  readonly lastSeenAt?: number
  /** When this Team became ready to wrap; reading it never advances this time. */
  readonly readyAt?: number
  /** Done cards whose board placement still says nothing checked. */
  readonly uncheckedDone?: number
  /** Absent when no review is owed, and on older desks. */
  readonly review?: TeamReviewStanding
  /**
   * Finished cards a Team's review approved, and by whom, and, as `since`, those
   * an approval does not cover: the work moved on, or some of it was not read.
   * `sentBack` counts those a review refused with nobody on the changes. Absent
   * when there is none of these, and on older desks.
   */
  readonly reviewed?: { readonly approved: number; readonly by: readonly string[]; readonly since: number; readonly sentBack?: number }
  readonly goal: Goal
  readonly activity: GoalActivity | null
  readonly waitingOn: readonly { id: GoalId; sentence: string }[]
  readonly members: readonly SeatRecord[]
  /** Closed Seats kept for reading; never live membership or dispatch targets. */
  readonly pastMembers?: readonly SeatRecord[]
  /** The Host verified that this closed Seat has a release to finish through goal/release. */
  readonly retryRelease?: { readonly seat: SeatId; readonly label: string }
  readonly board: TeamState
  readonly receipt: GoalReceipt | null
  readonly problem: string | null
  /**
   * The front-door run this existing empty Goal was reserved for, while the
   * reservation holds: how a window finds that run's pane after a reload,
   * since the Goal's own origin still names the person who made it.
   */
  readonly reservation?: { readonly run: string }
}

export interface GoalCreateInput {
  root: string
  cwd?: string
  sentence: string
  checkout?: 'shared' | 'isolated'
  dependsOn?: readonly GoalId[]
  origin?: GoalOrigin
}

export type SeatGrant =
  | { kind: 'permission'; permission: FlowPermission }
  | { kind: 'ceiling'; level: CeilingLevel }

export interface GoalSeatRequest {
  goal: GoalId
  agent: string
  /** Present when a person chose a specific definition in the project roster. */
  expected?: AgentEntrySelection
  seats?: readonly FlowSeat[]
  grant?: SeatGrant
  card?: number
  isolate?: boolean
  /**
   * Host-only: this Seat must hold its ceiling, read back, before it is kept.
   * It only ever narrows seating; no wire request carries it.
   */
  requireHeld?: true
}

export interface WrapChoices {
  summary: string
  cards: readonly Pick<GoalReceipt['cards'][number], 'id' | 'resolution' | 'reason'>[]
  /**
   * The person's disposition of findings posting could not confirm on the
   * pull request: `record` wraps with each one written into the receipt as
   * a gap. Required when there is any; absent otherwise.
   */
  publicationGaps?: 'record'
}

export interface WrapPreview {
  stamp: string
  receipt: Omit<GoalReceipt, 'id' | 'wrappedAt'>
  /** How many of the lanes' branches go with the wrap. Absent: the desk did not look. */
  branchesGo?: number
  /** The folders with only a test report in them that go to the Trash with the lanes' worktrees. */
  reportsGo?: readonly string[]
}

export const membersOf = (goal: Goal, seats: readonly SeatRecord[]): SeatRecord[] =>
  goal.state === 'wrapped'
    ? []
    : seats.filter((seat) => seat.board === goal.id && seat.closed === null && !seat.restored)

/** Validate the proposed graph without changing the caller's array or any Goal. */
export function checkedDependencies(
  goal: Pick<Goal, 'id' | 'root'>,
  ids: readonly string[],
  all: readonly Goal[],
): string[] {
  if (new Set(ids).size !== ids.length || ids.length > 128) {
    throw new Error('Choose each dependency once, up to 128 Goals.')
  }
  const byId = new Map(all.map((one) => [one.id, one]))
  const visited = new Set<string>()
  const visiting = new Set<string>([goal.id])
  const visit = (id: string): void => {
    if (visiting.has(id)) {
      throw new Error('These Goals would wait on each other. Remove the circular dependency.')
    }
    if (visited.has(id)) return
    const target = byId.get(id)
    if (!target || target.root !== goal.root) {
      throw new Error('Choose an existing Goal in this project.')
    }
    visiting.add(id)
    target.dependsOn.forEach(visit)
    visiting.delete(id)
    visited.add(id)
  }
  ids.forEach(visit)
  return [...ids]
}

/** Evidence placement supplies needsYou and busy; a done note supplies neither. */
export function activityOf(
  goal: Goal,
  input: {
    needsYou: boolean
    busy: boolean
    liveFlow: boolean
    cards: readonly { state: string }[]
    dependencies: readonly Goal[]
  },
): GoalActivity | null {
  if (goal.state === 'wrapped') return null
  if (input.needsYou) return 'needs-you'
  const waiting = goal.dependsOn.some(
    (id) => input.dependencies.find((one) => one.id === id)?.state !== 'wrapped',
  )
  const settled = input.cards.length > 0 && input.cards.every(
    (card) => card.state === 'done' || card.state === 'abandoned',
  )
  return goal.state === 'open' && !input.busy && !input.liveFlow && !waiting && settled
    ? 'ready-to-wrap'
    : 'working'
}

/** Attribution includes closed Seats. It never spreads an unscoped fact across Goals. */
export function factsOfGoal(
  goal: string,
  seats: readonly SeatRecord[],
  facts: readonly EvidenceRecord[],
): EvidenceRecord[] {
  const ids = new Set(seats.filter((seat) => seat.board === goal).map((seat) => seat.id))
  return facts.filter((fact) => fact.card?.board === goal || (fact.seat != null && ids.has(fact.seat)) || fact.intake?.goal === goal)
}

export interface LanePreferences {
  readonly start: number
  readonly width: number
  readonly browserProfile: boolean
}

export interface Lane {
  readonly id: string
  readonly goal: string
  readonly seat: string | null
  readonly cwd: string
  readonly branch: string
  readonly ports: { readonly start: number; readonly end: number }
  readonly browserProfile: string | null
  readonly state: 'reserved' | 'active' | 'retained' | 'released'
  readonly createdAt: number
  /**
   * A lane no flow file asked for, opened only so a Seat that reads is given
   * the commit it was handed (#1053): let go when that Seat closes, rather
   * than held until a person releases it.
   */
  readonly reading?: true
  /** Released with its Team wrapped: its conversation still opens, without ports. */
  readonly freed?: true
}

/**
 * What keeps a lane's ports from going: an open Seat, a turn, something else running in its folder, a chat there that
 * was given them, a listener on a port, or a port that could not be asked about in time.
 */
export type LaneUse = 'seat' | 'busy' | 'running' | 'chat' | 'listening' | 'unanswered'

/** A lane as it is listed, with what uses one that would otherwise have gone free. Never stored. */
export interface ListedLane extends Lane { readonly use?: LaneUse }

export const DEFAULT_LANE_PREFERENCES: LanePreferences = { start: 30000, width: 20, browserProfile: true }

export function lanePreferences(value: unknown): LanePreferences {
  const bad = (): never => { throw new Error('Use a starting port from 1024 to 65535 and a width from 1 to 1000 that fits below 65536.') }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return bad()
  const raw = value as Record<string, unknown>
  if (Object.keys(raw).length !== 3 || typeof raw.start !== 'number' || !Number.isSafeInteger(raw.start) ||
      typeof raw.width !== 'number' || !Number.isSafeInteger(raw.width) || raw.start < 1024 || raw.start > 65535 ||
      raw.width < 1 || raw.width > 1000 || raw.start + raw.width - 1 > 65535 || typeof raw.browserProfile !== 'boolean') return bad()
  return { start: raw.start, width: raw.width, browserProfile: raw.browserProfile }
}

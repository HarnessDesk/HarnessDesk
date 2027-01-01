import { teamLeadStage } from '../work-stage.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import {
  activityOf, cardReview, cardsLeftBehind, checkoutWait, pullRequestWait, checkedDependencies, endedOnPersonAnswer, flowStepOf, evidenceForCard, placeCard, runOfCard, sessionKey,
  type BoardEvidence, type CarryFindingsInput, type EvidenceRecord, type FindingReceipt, type FlowExecution, type FlowPermission, type FlowRun, type FlowSeat,
  type Goal, type GoalCitation, type GoalCreateInput, type GoalMemoryIndex, type GoalOrigin, type GoalReceiptEvidenceSeat, type GoalReceipt, type GoalSeatRequest, type GoalView, type SeatStarts,
  type Intent, type Placement, type SeatId, type SeatRecord, type SessionPointer, type TeamReviewStanding, type TeamSnapshotOrder, type TeamState,
  type WorkspaceFolderBinding, type WrapChoices, type WrapPreview,
} from '@harnessdesk/protocol'

import type { SeatOpening } from '../evidence/records.js'
import { memoryPath } from '../memory/git.js'
import { withCanonicalPaths } from '../path-identity.js'
import { MemoryPlane, type GoalMemoryPort } from '../memory/plane.js'
import { STOP_HEAD_TIMEOUT_MS } from '../team.js'
import { Assignments, Serial } from './assignments.js'
import type { LaneAllocator } from './lanes.js'
import { clearLanes, lookAtLanes, mergedInto, type LanesLook, type LeftoversPort } from './leftovers.js'
import { goalMembers, memberNames, memberProjection, strandedRelease, teamNewsSessions } from './members.js'
import { recoverOperation, releaseSeat, reserveEmpty, type CarryPort, type GoalOperation, type GoalOperationPort, type WrapLeft } from './operations.js'
import { GoalStore, type GoalDocument } from './store.js'
import { citationBlob, previewWrap, Wraps, type WrapInput } from './wrap.js'
import { comparisonResults, currentGoalRun, runStopper } from '@harnessdesk/client/views'

/**
 * What `GoalPlane` needs from memory beyond the citation/resolution pair
 * every other consumer sees (`GoalMemoryPort`): the same live-registration
 * bookkeeping `MemoryPlane` already keeps for `resolve`, reused here so a
 * citation-created dependency edge can be checked synchronously — no
 * `canDispatch` caller in this codebase can be made to await one more I/O
 * round trip just to learn whether a Goal may be dispatched.
 */
export interface GoalMemorySupport extends GoalMemoryPort {
  register(index: GoalMemoryIndex, restored?: boolean): void
  isKnownRestored(citation: GoalCitation): boolean
  /** Task 6's own backup export: the exact retained bytes under one content-addressed key, never a citation-shaped lookup. */
  readRaw(key: string): Promise<string | null>
  /** Task 6's own backup import: refiles an already-captured snapshot verbatim, keyed by its own content hash. */
  writeSnapshot(snapshot: import('@harnessdesk/protocol').MemorySnapshot): Promise<string>
  /** Task 6's own backup import: whether this exact tuple is already registered under this exact archive key. */
  isRegistered(citation: GoalCitation, archive: string): boolean
}

/** Whether a cited path is a project memory file — the only kind a citation retains. */
const isMemoryPath = (path: string): boolean => {
  try {
    memoryPath(path)
    return true
  } catch {
    return false
  }
}

export interface GoalPlanePort extends GoalOperationPort {
  seats: {
    all(): readonly SeatRecord[]
    byId(id: SeatId): SeatRecord | null
  }
  confine(input: GoalCreateInput, expectedFolder?: WorkspaceFolderBinding): Promise<{ root: string; cwd: string }>
  known(runtime: string, session: string): Promise<{ project: string; busy: boolean } | null>
  /**
   * The live cwd of a session's checkout, straight off the registry rather
   * than the folder its Seat opened in — a live session's checkout can move.
   * Null once that session is no longer live, or the host keeps none. Read
   * before a release closes its Seat (issue #1042 P1).
   */
  sessionCwd?(session: SessionPointer): string | null
  claimable(goal: string, card: number, session: SessionPointer): boolean
  /** Why this card is not claimable when its files overlap a live claim, naming the paths and the card holding them. */
  overlap?(goal: string, card: number, session: SessionPointer): string | null
  /**
   * Passed straight through to `Assignments` (see its own doc comment):
   * whether this live conversation's attachment loading was actually
   * observed here, for a session that claims an Agent identity. Optional so
   * a host not wired for phase 12 keeps today's behavior — `GoalPlane` never
   * invents a stricter default than the port it was given asks for.
   */
  attachmentsObserved?(session: SessionPointer): Promise<boolean>
  opening(goal: string, session: SessionPointer, id: SeatId): Promise<SeatOpening>
  board(goal: string, document: GoalDocument): TeamState
  capture?(): TeamSnapshotOrder
  /** Add Team presentation and session policies to the committed cards and channel. */
  presentBoard?(board: TeamState): TeamState
  installProjection?(goal: string): void
  evidence(goal: string): Promise<BoardEvidence>
  boardReader?(): (goal: string) => Promise<BoardEvidence>
  /** Every fact attributable to this Goal, by id — and the Seat that produced each, for `GoalReceipt['evidenceSeats']`. */
  evidenceIds(goal: string, project: string): Promise<readonly GoalReceiptEvidenceSeat[]>
  flow(goal: string): FlowRun | undefined
  busy(session: SessionPointer): boolean
  /** Newest unread Seat notice retained in the desk preferences. */
  unreadAt?(sessions: readonly SessionPointer[]): number
  waits(session: SessionPointer): boolean
  stranded(intent: Intent): boolean
  held(board: TeamState): boolean
  settledFor(goal: string): Promise<void>
  answer(seat: SeatRecord): Promise<{
    readonly answer: GoalReceipt['answers'][number] | null
    readonly gaps: readonly string[]
  }>
  revision(cwd: string): Promise<{ readonly head: string | null; readonly dirty: boolean | null }>
  /** True only when a checkout has no tracked, untracked or ignored work; an unreadable inventory is unknown. */
  checkoutUnused?(cwd: string): Promise<boolean>
  /**
   * A Goal's view moved. `install: false` when the caller only wants windows
   * told — a flow run's own state changed and the Goal store did not — so a
   * view read before the board's own pending write lands is never installed
   * over the newer board the desk holds in memory.
   */
  changed(view: GoalView, options?: { readonly install: boolean }): void
  activity(goal: string, previous: NonNullable<GoalView['activity']>, activity: NonNullable<GoalView['activity']>, sentence: string): void
  ready(): { ok: true } | { ok: false; reason: string }
  /** Stops every flow run dispatching on this Goal, inside each run's own queue, before a wrap is taken. */
  stopFlows?(goal: string): Promise<void>
  /** Whether a run on this Goal (not only an old room's run) is still running or stalled. */
  flowLive?(goal: string): boolean
  /** The runs on this Goal, as the flow engine keeps them: which of its cards are a person's steps. */
  executions?(goal: string): readonly FlowExecution[]
  /** The Goal's cards as they stand — the board's one writer's copy — which a wrap reviews. Absent, the document's. */
  cards?(goal: string): readonly Intent[]
  /** What a wrap needs to let go of its lanes' branches. Absent: it looks at none, and says so by saying nothing. */
  leftovers?: LeftoversPort
  /** Refuses every change to the Goal's board, with `reason`, until the answer is called. */
  holdBoard?(goal: string, reason: string): () => void
  /** The findings this Goal owns, as a wrap would freeze them, and what the receipt cannot vouch for. Absent: none recorded. */
  findings?(goal: string): Promise<{
    readonly receipt: FindingReceipt
    readonly gaps: readonly string[]
    /** Publications of this Goal's findings still unsettled after posting was worked to its end: a person records them. */
    readonly publication?: readonly string[]
  }>
  /**
   * Seats an Agent on a Goal. `policy.unattended` is chosen here, from the
   * Goal's own persisted origin — never from the request: a Goal a trigger
   * opened seats under the unattended ceiling policy.
   */
  seatAgent(input: GoalSeatRequest, goal: Goal, policy: { readonly unattended: boolean; readonly requireHeld?: true; readonly role: string | null; readonly starts?: SeatStarts }): Promise<SeatRecord>
  /**
   * Carry-on (piece D): a card's claim passes from a Seat to its replacement
   * in the same checkout, keeping the claim's own snapshot. Not a new claim:
   * the flow still binds the card to the Seat being replaced while this runs.
   */
  moveClaim?(goal: string, card: number, from: SeatRecord, to: SeatRecord): Promise<void>
  /** Whether a trigger firing is being recorded into this Goal now: a wrap waits for it to land. Absent, never. */
  /** A trigger firing still landing on this Goal: true, or the sentence that says why it waits and what clears it. */
  intakeHeld?(goal: string): boolean | string
  /** This Goal's frozen trigger-origin projection for its receipt, read fresh at wrap time. Absent or null: not a trigger Goal. */
  intakeReceipt?(goal: string): Promise<NonNullable<GoalReceipt['intake']> | null>
  /** Where the review of these cards' commits stands on a Team without a Flow. Absent or null: none is owed. */
  review?(goal: string, cards: readonly Intent[]): Promise<TeamReviewStanding | null>
  openLegacySeat(input: {
    goal: string
    spec: FlowSeat
    permission: FlowPermission
    role: string
    isolate: boolean
    title: string
    lane?: string
  }, goal: Goal): Promise<SeatRecord>
}

/** Why a Goal's board takes no change while it wraps. */
export const WRAPPING = 'This Goal is wrapping, so its board takes no new work. Start another Goal for it.'

/** Why a wrap waits: a trigger firing is being recorded into this Goal. */
export const INTAKE_LANDING = 'A trigger is adding new work to this Goal. Review the wrap again once it has landed.'

/** What `ensureTriggerGoal` is handed: the firing's key, the Goal id it reserved, and the exact Goal to make. */
export interface TriggerGoalRequest {
  readonly key: string
  readonly id: string
  readonly input: GoalCreateInput & { readonly origin: Extract<GoalOrigin, { kind: 'trigger' }> }
}

/** A Goal id a trigger reserves: the same shape `create` mints. */
export const TRIGGER_GOAL_ID = /^goal-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * `release` refused because the Seat is inside a turn right now — typed so a
 * caller that wants to wait it out (a v2 release still watching for the
 * turn-ended signal, #1027) can tell this apart from every other reason
 * `release` refuses, none of which lift on their own.
 */
/** A replacement whose lane and card already passed to `record`, but whose old Seat could not then be closed. */
export class SeatMovedError extends Error {
  constructor(readonly record: SeatRecord, cause: unknown) {
    super(`The seat moved, but the old one could not be closed: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = 'SeatMovedError'
  }
}

export class SeatBusyRefusal extends Error {
  constructor() {
    super("Stop this Seat's current turn before releasing it")
    this.name = 'SeatBusyRefusal'
  }
}

interface GoalListSnapshot {
  all: Promise<readonly GoalView[]> | undefined
  open: boolean
}

/** The finished cards a Team's review speaks for, as the page says them. A card a later fix replaced is told with the fix. */
const reviewedWords = (members: readonly SeatRecord[], seats: readonly SeatRecord[], placements: readonly Placement[]): Pick<GoalView, 'reviewed'> => {
  const own = placements.flatMap((one) => one.review && one.review.fix === undefined ? [{ column: one.column, review: one.review }] : [])
  const approved = own.filter((one) => one.review.state === 'approved' && one.column === 'ready')
  const since = own.filter((one) => one.column === 'needs' && ['moved', 'left', 'unread', 'apart', 'unknown', 'gap'].includes(one.review.state)).length
  // Read and refused, with no fix under way: neither unchecked nor partly reviewed, so it is counted as what it is.
  const sentBack = own.filter((one) => one.column === 'needs' && one.review.state === 'changes').length
  if (approved.length === 0 && since === 0 && sentBack === 0) return {}
  // A member by its name on the Team; one whose Seat was released since, by the Agent that Seat was.
  const names = memberNames(members)
  const by = [...new Set(approved.flatMap((one) => one.review.by.map((member) => {
    const of = (list: readonly SeatRecord[]) => list.findLast((each) => each.session.runtime === member.runtime && each.session.sessionId === member.sessionId)
    const present = of(members), past = present ? undefined : of(seats)
    return (present && names.get(String(present.id))) ?? (past ? past.agent?.name ?? past.seatLabel : 'A member that left')
  })))]
  return { reviewed: { approved: approved.length, by, since, ...(sentBack > 0 ? { sentBack } : {}) } }
}

/** Goals coordinate transactions; Team owns card and channel rules. */
export class GoalPlane {
  readonly #assignments: Assignments
  readonly #wraps: Wraps
  /** The receipts of the wraps under way that a phone asked for. */
  readonly #untold = new Set<string>()
  readonly #listSnapshot = new AsyncLocalStorage<GoalListSnapshot>()
  #lanes: LaneAllocator | null = null
  #lanePreferences: (() => import('@harnessdesk/protocol').LanePreferences) | null = null
  readonly #activity = new Map<string, NonNullable<GoalView['activity']>>()
  readonly #recoveryProblems = new Map<string, string>()
  /**
   * Assignments and releases that could not finish and could not be set
   * aside either, by Goal: still staged, so the Goal refuses new work. Each is
   * tried again on the next successful board write (`retryStuck`), not only
   * at the next launch.
   */
  readonly #stuck = new Map<string, { readonly operation: Exclude<GoalOperation, { kind: 'wrap' | 'carry' }>; readonly error: unknown }>()
  /** How a carry's events reach the findings ledger: its one writer's append. */
  #appendCarry: ((records: readonly EvidenceRecord[]) => Promise<void>) | null = null
  /** Goals a wrap has begun on, decided under this plane's queue: no trigger firing joins one. */
  readonly #closing = new Set<string>()

  private readonly memory: GoalMemorySupport

  constructor(
    readonly store: GoalStore,
    private readonly port: GoalPlanePort,
    readonly serial = new Serial(),
    private readonly now: () => number = Date.now,
    memory?: GoalMemorySupport,
  ) {
    this.memory = memory ?? new MemoryPlane(join(store.directory, 'memory-archive'), {
      receiptOf: (goal) => {
        try {
          return this.store.read(goal).receipt
        } catch {
          return null
        }
      },
      seats: { byId: (id) => this.port.seats.byId(id) },
    }, now)
    this.#assignments = new Assignments({
      goal: (id) => { this.#dispatch(id); return this.store.read(id).goal },
      seats: () => port.seats.all(),
      known: (runtime, session) => port.known(runtime, session),
      claimable: (goal, card, session) => port.claimable(goal, card, session),
      ...(port.overlap ? { overlap: (goal: string, card: number, session: SessionPointer) => port.overlap!(goal, card, session) } : {}),
      commit: (goal, card, session) => this.#assign(goal, card, session),
      ...(port.attachmentsObserved ? { attachmentsObserved: (session: SessionPointer) => port.attachmentsObserved!(session) } : {}),
    }, serial)
    this.#wraps = new Wraps<LanesLook | null, WrapLeft | undefined>({
      hold: (goal) => this.port.holdBoard?.(goal, WRAPPING) ?? (() => {}),
      look: (goal) => this.#lookAtLanes(goal, 'press'),
      read: (goal) => this.#wrapInput(goal),
      stage: (goal, receipt, stamp, look) => this.#stageWrap(goal, receipt, stamp, look ?? null),
      closeSeats: (goal, ids) => this.#closeWrapSeats(goal, ids),
      clear: async (goal, receipt) => this.port.clearWrap?.(this.#wrapping(goal, receipt)),
      finish: (goal, receipt, left) => this.port.finishWrap(this.#wrapping(goal, receipt), left),
    }, serial)
  }

  attachLanes(lanes: LaneAllocator, preferences: () => import('@harnessdesk/protocol').LanePreferences): void {
    if (this.#lanes && this.#lanes !== lanes) throw new Error('This Goal plane already has its lane allocator.')
    this.#lanes = lanes
    this.#lanePreferences = preferences
  }

  /** The findings ledger's writer, for a carry's events. Set once. */
  attachFindings(append: (records: readonly EvidenceRecord[]) => Promise<void>): void {
    if (this.#appendCarry && this.#appendCarry !== append) throw new Error('This Goal plane already has its findings ledger.')
    this.#appendCarry = append
  }

  #carryPort(): CarryPort | null {
    const append = this.#appendCarry
    return append ? { append, finish: (operation) => this.#finishCarry(operation) } : null
  }

  laneFor(seat: SeatId): import('@harnessdesk/protocol').Lane | null {
    if (!this.#lanes) throw new Error('Read the lane registry before opening a Goal Seat.')
    return this.#lanes.forSeat(seat)
  }

  /** The Work rows, usage and Lead projections of one phone refresh share the same Team views. */
  async withListSnapshot<T>(build: () => Promise<T>): Promise<T> {
    const scope: GoalListSnapshot = { all: undefined, open: true }
    try {
      return await this.#listSnapshot.run(scope, build)
    } finally {
      scope.open = false
      scope.all = undefined
    }
  }

  list(root?: string): Promise<readonly GoalView[]> {
    const scope = this.#listSnapshot.getStore()
    if (root === undefined && scope?.open) return scope.all ??= this.#readList()
    return this.#readList(root)
  }

  #readList(root?: string): Promise<readonly GoalView[]> {
    const evidence = this.port.boardReader?.()
    return withCanonicalPaths(() => Promise.all(this.store.list().filter((one) => root === undefined || one.goal.root === root)
      .map((one) => this.view(one.goal.id, evidence)))).then((views) => views.map((view) => this.#ranNow(view)))
  }

  /**
   * A view's Seats as their records have them as it is answered. A turn can
   * begin or end while the evidence is read, and the window that was told of it
   * must not be told the older record after.
   */
  #ranNow(view: GoalView): GoalView {
    const now = (seat: SeatRecord): SeatRecord => {
      const ran = this.port.seats.byId(seat.id)?.ran
      return ran ? { ...seat, ran } : seat
    }
    return { ...view, members: view.members.map(now), ...(view.pastMembers ? { pastMembers: view.pastMembers.map(now) } : {}) }
  }

  /**
   * Capture the committed Goal, its seats and presentation before evidence can wait.
   * Placements and the returned board share that capture. Claims keep their
   * raw dirty paths here, and the wire projection strips them for clients.
   */
  async view(id: string, evidenceOf = (goal: string) => this.port.evidence(goal)): Promise<GoalView> {
    const captured = this.port.capture?.()
    const document = this.store.read(id)
    const seats = this.port.seats.all()
    const members = goalMembers(document, seats)
    const operation = document.operation
    const retrySeat = !document.restored && document.goal.state === 'open' && operation?.kind === 'release' &&
      this.#stuck.get(id)?.operation.id === operation.id
      ? seats.find(seat => seat.id === operation.seat && seat.board === id && seat.closed && !seat.restored)
      : strandedRelease(document, seats)
    const committed = { ...this.port.board(id, document), ...memberProjection(document, seats), ...(captured ? { captured } : {}) }
    const board = this.port.presentBoard?.(committed) ?? committed
    let evidence: BoardEvidence | null = null
    let problem = this.#recoveryProblems.get(id) ?? this.store.problem
    try {
      evidence = await evidenceOf(id)
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error)
    }
    const run = this.port.flow(id)
    const executions = this.port.executions?.(id) ?? []
    // The reservation names a fresh start on this Team; earlier endings remain
    // history. Follow the same default Run as the room's header.
    const current = currentGoalRun(executions, document.goal.origin, document.flowReservation?.run)
    const currentSeats = new Set(current?.rounds.flatMap(round => round.seats) ?? [])
    // An ending the desk chose (a cap, a stall, a stop for unconfirmed spend) leaves the Team to its person;
    // without one the Team read as working on a run nothing was running.
    // A person's own answer that no rule follows is their decision, already made (endedOnPersonAnswer).
    const endingNeedsYou = (current?.end?.kind === 'unrouted' && !endedOnPersonAnswer(current)) || current?.end?.kind === 'budget' || current?.end?.kind === 'stalled' ||
      (current?.state === 'stopped' && current.end?.kind === 'stopped' && current.end.by === 'desk')
    const steps = board.intents.map((intent) => flowStepOf(intent, run, executions))
    // A card a newer Run left behind is history: it does not keep the Team from finishing.
    const leftBehind = cardsLeftBehind(executions)
    const review = document.restored || document.goal.state !== 'open' ? null : (await this.port.review?.(id, board.intents)) ?? null
    const placements = board.intents.map((intent, index) => {
      const step = steps[index] ?? null
      return placeCard({
        intent,
        evidence: evidenceForCard(intent, board.intents, evidence, run, executions),
        flowStep: step,
        stranded: this.port.stranded(intent),
        holderWaits: intent.claim ? this.port.waits(intent.claim) : false,
        forPerson: step?.kind === 'person',
        live: step?.live ?? false,
        runStopped: step?.stopped ?? false,
        review: cardReview(intent, board.intents, board.members, evidence),
      })
    })
    const dependencies = document.goal.dependsOn.flatMap((id) => this.store.standing(id) ? [this.store.read(id).goal] : [])
    const asked = this.port.held(board) || members.some((seat) => this.port.waits(seat.session))
    // What a review left open is said on the card and the page, as an unchecked card is; neither calls the person.
    const needs = board.intents.filter((_, index) => placements[index]!.column === 'needs' && placements[index]!.why !== 'nothing checked' && !placements[index]!.review)
    const personNeedsYou = asked || needs.length > 0
    const busy = problem !== null || members.some((seat) => this.port.busy(seat.session)) ||
      // A review card nobody has taken is work still open (below), never work under way.
      placements.some((one) => one.column === 'review' && !one.review) ||
      (evidence?.cards.some((card) => card.running.length > 0 && !leftBehind.has(card.card)) ?? false)
    const liveFlow = run?.state === 'running' || run?.state === 'stalled' || (this.port.flowLive?.(id) ?? false)
    const activity = document.restored ? null : activityOf(document.goal, {
      needsYou: endingNeedsYou || personNeedsYou || Boolean(checkoutWait(current) ?? pullRequestWait(current)),
      busy,
      liveFlow,
      cards: [
        // Nobody is left to take a card the desk opened for a member that has gone, so it holds nothing up.
        ...board.intents.filter((intent) => !leftBehind.has(intent.id) &&
          !(intent.ask && intent.state === 'open' && !intent.ask.for.some((one) => board.members.includes(sessionKey(one.runtime, one.sessionId))))),
        // A commit its reviewer has not read is work still open, whether or not it has a card for it yet.
        ...(review && review.state !== 'sent-back' ? [{ state: 'open' }] : []),
      ],
      dependencies,
    })
    // A reservation may name a successor that has no execution yet. Its
    // predecessor's ending still feeds legacy activity, but is not this start.
    const stageRun = document.flowReservation ? executions.find(run => run.id === document.flowReservation!.run) ?? null : current ?? null
    // The person stopped this Run, so what its finished cards still lack asks nothing of them, and neither does wrapping. Somebody who asks does.
    const stoppedByPerson = stageRun?.state === 'stopped' && runStopper(stageRun.end)?.who === 'person' && !asked &&
      needs.every((card) => card.state === 'done' && runOfCard(card, executions)?.id === stageRun.id)
    const stageActivity = activity !== null && (stoppedByPerson || (document.flowReservation && !stageRun && !personNeedsYou)) ? 'working' : activity
    // "Working" is also what activityOf says for any open Team that is not ready to wrap; with no Seat busy and no run
    // live, the phone and the Lead read it as running and drew a spinner over a Team whose every Seat was idle.
    const { stage, reason: stageReason } = teamLeadStage({ goal: document.goal, activity: stageActivity,
      ...(document.flowReservation ? { reservation: { run: document.flowReservation.run } } : {}) }, stageRun,
      stageActivity === 'working' && !busy && !liveFlow && !document.flowReservation)
    return this.#ranNow({
      ...(captured ? { captured } : {}), stage, stageReason, goal: document.goal,
      lastSeenAt: document.lastSeenAt ?? 0,
      readyAt: document.readyAt ?? Math.max(document.goal.updatedAt, ...board.intents.map(card => card.updatedAt)),
      uncheckedDone: placements.filter((one, index) => board.intents[index]?.state === 'done' && one.column === 'needs' && one.why === 'nothing checked').length,
      ...(review ? { review } : {}),
      ...reviewedWords(members, seats.filter((seat) => seat.board === id && !seat.restored), placements),
      activity,
      ...(retrySeat ? { retryRelease: { seat: retrySeat.id, label: retrySeat.seatLabel } } : {}),
      waitingOn: document.goal.dependsOn.flatMap((dependency) => {
        const found = dependencies.find((one) => one.id === dependency)
        return found?.state === 'wrapped' ? [] : [{ id: dependency, sentence: found?.sentence ?? 'A missing Goal' }]
      }),
      members, pastMembers: seats.filter(seat => seat.board === id && seat.closed !== null && !seat.restored && currentSeats.has(seat.id)), board, receipt: document.receipt,
      problem: document.restored ? 'This Goal came from a backup. Start a new Goal to continue its work.' : problem,
      ...(document.flowReservation ? { reservation: { run: document.flowReservation.run } } : {}),
    })
  }

  async seen(id: string, newsAt = 0): Promise<GoalView> {
    return this.serial.run(async () => {
      const document = this.store.read(id)
      const view = await this.view(id)
      if (document.goal.state === 'wrapped' || document.restored) return view
      const latest = Math.max(view.activity === 'ready-to-wrap' ? view.readyAt ?? 0 : 0,
        ...(this.port.executions?.(id) ?? []).map(run => run.state !== 'running' && run.state !== 'stalled' ? run.endedAt ?? 0 : 0),
        this.port.unreadAt?.(teamNewsSessions(view)) ?? 0)
      // Inbox persistence can trail the renderer's acknowledgement. Its hint only
      // decides whether to write, never the stored time (even for a future hint).
      if (document.lastSeenAt !== undefined && Math.max(latest, newsAt) <= document.lastSeenAt) return view
      await this.store.mark(id, { lastSeenAt: Math.max(this.now(), latest, document.lastSeenAt ?? 0) })
      const seen = await this.view(id)
      this.port.changed(seen, { install: false })
      return seen
    })
  }

  async refresh(id: string, options: { readonly install: boolean } = { install: true }): Promise<void> {
    if (options.install) this.port.installProjection?.(id)
    let view = await this.view(id)
    const previous = this.#activity.get(id)
    if (view.activity === 'ready-to-wrap' && (this.store.read(id).readyAt === undefined || (previous !== undefined && previous !== 'ready-to-wrap'))) {
      await this.store.mark(id, { readyAt: previous === undefined ? view.readyAt ?? this.now() : this.now() })
      view = await this.view(id)
    }
    if (view.activity === null) this.#activity.delete(id)
    else this.#activity.set(id, view.activity)
    this.port.changed(view, options)
    if (previous !== undefined && view.activity !== null && previous !== view.activity) {
      this.port.activity(id, previous, view.activity, view.goal.sentence)
    }
  }

  /**
   * Restores the comparison point for activity notifications after a host
   * restart. This deliberately publishes nothing: the first notification on a
   * new launch must describe a change that happened after the baseline, not
   * the state that was merely read back from disk.
   */
  async hydrateActivity(): Promise<void> {
    for (const document of this.store.list()) {
      const view = await this.view(document.goal.id)
      if (view.activity === 'ready-to-wrap' && document.readyAt === undefined) await this.store.mark(document.goal.id, { readyAt: view.readyAt ?? this.now() })
      if (view.activity === null) this.#activity.delete(document.goal.id)
      else this.#activity.set(document.goal.id, view.activity)
    }
  }

  /**
   * Folds every already-saved Goal document's citation index back into the
   * memory plane after a restart. `MemoryPlane.resolve` answers only from
   * the in-memory registry `register` builds — it never scans the archive
   * folder itself — so without this, a citation made and wrapped in one
   * process would read back "The original source was not retained" in the
   * very next one, even though nothing about it was actually lost. A
   * document's own `restored` marker (backup-imported history, never this
   * desk's own prior run) is what `register` is told: a Goal this desk
   * wrote and is simply reloading is not "restored" just because the
   * process that wrote it has since exited.
   */
  async hydrateMemory(): Promise<void> {
    for (const document of this.store.list()) {
      if (document.memory) this.memory.register(document.memory, document.restored !== undefined)
    }
  }

  /**
   * `pin` is the host's alone — a front-door review's resolved commit, never
   * a wire field: every Seat of a pinned Goal is given a checkout of its own
   * cut from exactly that commit, whatever the project has checked out.
   * `stillAllowed` throws once whoever asked may no longer make it: the store
   * asks it right before it writes.
   */
  async create(input: GoalCreateInput, pin: { readonly at?: string; readonly expectedFolder?: WorkspaceFolderBinding; readonly stillAllowed?: () => void } = {}): Promise<GoalView> {
    return this.serial.run(async () => {
      const ready = this.port.ready()
      if (!ready.ok) throw new Error(ready.reason)
      const sentence = input.sentence.trim()
      if (!sentence || sentence.length > 2000) throw new Error('Write a Goal in 1 to 2000 characters.')
      if (pin.at !== undefined && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pin.at)) throw new Error('A Goal is pinned to one complete commit id.')
      const { root, cwd } = await this.port.confine(input, pin.expectedFolder)
      const at = this.now()
      const goal: Goal = {
        id: `goal-${randomUUID()}`, root, cwd, sentence,
        state: 'open', revision: 0, checkout: input.checkout ?? 'shared',
        dependsOn: [], origin: input.origin ?? { kind: 'person' },
        createdAt: at, updatedAt: at, receipt: null,
        ...(pin.at !== undefined ? { at: pin.at } : {}),
      }
      const dependsOn = checkedDependencies(goal, input.dependsOn ?? [], this.store.list().map((one) => one.goal))
      await this.store.save({
        version: 1, goal: { ...goal, dependsOn },
        board: { nextIntent: 1, messaging: true, intents: [], channel: [] },
        citations: [], receipt: null, operation: null,
      }, null, pin.stillAllowed)
      return this.#publish(goal.id)
    })
  }

  /**
   * A trigger's Goal, under the id its firing reserved: made once, and found
   * again by every retry of the same firing. Host-only — no wire method
   * reaches it. A Goal already under that id is answered only when it is
   * exactly this firing's (trigger origin, same trigger and firing key, same
   * project and sentence); anything else refuses rather than adopting
   * another Goal. `create` still mints ids for people and flows.
   */
  ensureTriggerGoal(request: TriggerGoalRequest): Promise<GoalView> {
    return this.serial.run(async () => {
      const ready = this.port.ready()
      if (!ready.ok) throw new Error(ready.reason)
      const { input } = request
      if (!TRIGGER_GOAL_ID.test(request.id)) throw new Error('A trigger’s Goal id is not one the desk reserves.')
      if (input.origin.kind !== 'trigger' || input.origin.event !== request.key || !input.origin.trigger) {
        throw new Error('A trigger’s Goal must name the trigger and the firing that opened it.')
      }
      const sentence = input.sentence.trim()
      if (!sentence || sentence.length > 2000) throw new Error('Write a Goal in 1 to 2000 characters.')
      const existing = this.store.standing(request.id) ? this.store.read(request.id) : null
      if (existing) {
        const origin = existing.goal.origin
        const { root } = await this.port.confine(input)
        if (existing.restored || origin.kind !== 'trigger' || origin.trigger !== input.origin.trigger ||
          origin.event !== request.key || existing.goal.root !== root || existing.goal.sentence !== sentence) {
          throw new Error('Another Goal already holds this trigger’s reserved id. Nothing was adopted.')
        }
        return this.view(request.id)
      }
      const { root, cwd } = await this.port.confine(input)
      const at = this.now()
      await this.store.save({
        version: 1,
        goal: {
          id: request.id, root, cwd, sentence, state: 'open', revision: 0, checkout: input.checkout ?? 'shared',
          dependsOn: [], origin: { kind: 'trigger', trigger: input.origin.trigger, event: request.key },
          createdAt: at, updatedAt: at, receipt: null,
        },
        board: { nextIntent: 1, messaging: true, intents: [], channel: [] },
        citations: [], receipt: null, operation: null,
      }, null)
      return this.#publish(request.id)
    })
  }

  /**
   * The lifecycle barrier a trigger firing and a wrap share, taken under this
   * plane's queue: whether this open Goal takes a firing now. When it does,
   * `claim` runs before the queue is let go — the caller marks the Goal as
   * receiving work, which a wrap then waits on — so a wrap and a firing
   * decide in one order and never both. A Goal a wrap has begun on, a
   * restored one, or one no longer open takes nothing: the firing opens a new
   * generation instead.
   */
  intakeClaim(id: string, claim: () => void): Promise<boolean> {
    return this.serial.run(async () => {
      let document: GoalDocument
      try {
        document = this.store.read(id)
      } catch {
        return false
      }
      if (document.restored || document.goal.state !== 'open' || document.operation?.kind === 'wrap' || this.#closing.has(id)) return false
      claim()
      return true
    })
  }

  /**
   * How a Goal stands for intake: open, closing (a wrap has begun), wrapped, or not on this desk. Read in place, never
   * from a copy of the document: the host asks this before every send to a conversation a Goal once held.
   */
  lifecycle(id: string): 'open' | 'closing' | 'wrapped' | 'missing' {
    const standing = this.store.standing(id)
    if (!standing) return 'missing'
    if (standing.restored || standing.state === 'wrapped') return 'wrapped'
    if (standing.state === 'wrapping' || this.#closing.has(id)) return 'closing'
    return 'open'
  }

  /** Whether seating on this Goal is unattended: read from the Goal's own persisted origin, never from a request. */
  unattended(id: string): boolean {
    return this.store.read(id).goal.origin.kind === 'trigger'
  }

  update(id: string, revision: number, patch: { sentence?: string; dependsOn?: readonly string[]; findingPublication?: boolean }): Promise<GoalView> {
    return this.serial.run(async () => {
      const document = this.store.read(id)
      this.#editable(document)
      if (document.goal.revision !== revision) throw new Error('This Goal changed. Read it again before saving.')
      if (patch.dependsOn !== undefined && goalMembers(document, this.port.seats.all()).some((seat) => this.port.busy(seat.session))) {
        throw new Error('Wait for this Goal’s turns to finish before changing its dependencies.')
      }
      const sentence = patch.sentence?.trim() ?? document.goal.sentence
      if (!sentence || sentence.length > 2000) throw new Error('Write a Goal in 1 to 2000 characters.')
      const dependsOn = checkedDependencies(document.goal, patch.dependsOn ?? document.goal.dependsOn,
        this.store.list().map((one) => one.goal))
      if (patch.findingPublication !== undefined && typeof patch.findingPublication !== 'boolean') {
        throw new Error('Say whether findings are posted to this Goal’s pull request.')
      }
      await this.store.save({ ...document, goal: {
        ...document.goal, sentence, dependsOn, revision: revision + 1, updatedAt: this.now(),
        ...(patch.findingPublication !== undefined ? { findingPublication: patch.findingPublication } : {}),
      } }, revision)
      return this.#publish(id)
    })
  }

  dependenciesReady(id: string): boolean {
    const document = this.store.read(id)
    return document.goal.dependsOn.every((dependency) => {
      if (this.store.standing(dependency)?.state === 'wrapped') return true
      // Missing, or not yet wrapped: an ordinary dependency stays blocked.
      // Only the one edge a citation itself created — and only while its
      // retention is genuinely, locally verified, never merely restored —
      // may still count as satisfied. Checked synchronously and entirely
      // from what `cite` already recorded: no caller here can be made to
      // await an archive read just to learn whether a Goal may dispatch.
      const source = document.memory?.satisfiedCitationSources.find((one) => one.goal === dependency)
      if (!source) return false
      const citation = document.memory?.citations.find(
        (one) => one.citation.goal === dependency && one.citation.receipt === source.receipt,
      )?.citation
      return citation !== undefined && !this.memory.isKnownRestored(citation)
    })
  }

  canDispatch(id: string): { ok: true } | { ok: false; reason: string } {
    const ready = this.port.ready()
    if (!ready.ok) return ready
    if (this.store.problem) return { ok: false, reason: this.store.problem }
    const document = this.store.read(id)
    if (document.restored) return { ok: false, reason: 'This Goal came from a backup. Start a new Goal to continue its work.' }
    if (document.goal.state !== 'open') return { ok: false, reason: 'This Goal is closing or wrapped. Start another Goal for new work.' }
    if (document.operation) return { ok: false, reason: 'This Goal has an unfinished operation. Finish recovery before starting work.' }
    if (!this.dependenciesReady(id)) return { ok: false, reason: 'This Goal is waiting for its dependencies to wrap.' }
    return { ok: true }
  }

  assign(goal: string, card: number, session: SessionPointer): Promise<SeatRecord> {
    return this.#assignments.assign(goal, card, session)
  }

  async #assign(goal: string, card: number, session: SessionPointer): Promise<SeatRecord> {
    const document = this.store.read(goal)
    const opening = await this.port.opening(goal, session, randomUUID())
    const close = this.port.seats.all().filter((seat) => !seat.closed && !seat.restored && seat.board === null &&
      seat.session.runtime === session.runtime && seat.session.sessionId === session.sessionId).map((seat) => seat.id)
    const operation = { kind: 'assignment', id: randomUUID(), goal, card, opening, close } as const
    await this.#stage(document, operation)
    await this.#complete(operation)
    const kept = this.port.seats.byId(opening.id)
    if (!kept) throw new Error('The assigned Seat could not be read back. Finish recovery before starting work.')
    await this.refresh(goal)
    return kept
  }

  release(goal: string, id: SeatId): Promise<void> {
    return this.serial.run(async () => {
      const document = this.store.read(goal)
      const record = this.port.seats.byId(id)
      const pending = document.operation
      if (record?.closed && record.board === goal && !record.restored && pending?.kind === 'release' && pending.seat === id) {
        this.#editable(document, pending.id)
        await this.#complete(pending)
        await this.refresh(goal)
        return
      }
      this.#editable(document)
      if (!record || record.board !== goal || record.restored) throw new Error('That Seat is not kept on this Goal.')
      if (record.closed && !strandedRelease(document, this.port.seats.all(), id)) return
      if (!record.closed && this.port.busy(record.session)) throw new SeatBusyRefusal()
      /* Read before `#complete` ever closes this Seat: once it does, its
         session may no longer be live, and there is nothing left to ask
         (review round 2 on #1042). Bounded the same way every other stop
         capture is, so a stuck checkout still lets this release through. */
      const until = record.closed ? null : await this.#readStop(record.session)
      const operation = { kind: 'release', id: randomUUID(), goal, seat: id, reason: 'released', until } as const
      await this.#stage(document, operation)
      await this.#complete(operation)
      await this.refresh(goal)
    })
  }

  /**
   * Where a Seat's checkout stands right now, for a release to carry into
   * the same write that clears its claim (`Host#releaseGoalCard`), rather
   * than a second write after the fact — the write that write's own caller
   * is already waiting on, on the very queue a second write would have to
   * queue behind (issue #1042 P1/P2). A failed, timed-out or empty read
   * answers null, never a guess.
   */
  async #readStop(session: SessionPointer): Promise<string | null> {
    const cwd = this.port.sessionCwd?.(session) ?? null
    if (!cwd) return null
    const timedOut = Symbol('release-stop-timeout')
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<typeof timedOut>((resolve) => {
      timer = setTimeout(() => resolve(timedOut), STOP_HEAD_TIMEOUT_MS)
    })
    const read = await Promise.race([this.port.revision(cwd).catch(() => null), timeout])
    clearTimeout(timer!)
    return read !== timedOut && read?.head ? read.head : null
  }

  async preview(goal: string, choices: WrapChoices): Promise<WrapPreview> {
    await this.port.settledFor(goal)
    const ready = await this.serial.run(async () => previewWrap(await this.#wrapInput(goal), structuredClone(choices)))
    /* Beside the stamp, never in it: a branch that moved is looked at again
       when it would go, and must not refuse the wrap of a finished Team. And
       beside the queue, where no other Team waits for Git to be read. */
    const look = await this.#lookAtLanes(goal, 'review')
    return look ? { ...ready, receipt: { ...ready.receipt, kept: look.kept }, branchesGo: look.branches.length, ...(look.reports ? { reportsGo: look.reports } : {}) } : ready
  }

  async #lookAtLanes(goal: string, when: 'review' | 'press'): Promise<LanesLook | null> {
    if (!this.port.leftovers) return null
    const document = this.store.read(goal), { cwd } = document.goal
    const lanes = this.#lanesOf(goal)
    const runs = this.port.executions?.(goal) ?? [], cards = this.port.cards?.(goal) ?? document.board.intents
    return lookAtLanes(cwd, lanes, repository => mergedInto(repository, lanes, runs, cards), this.port.leftovers, when)
  }

  /** Every lane made for this Goal, one whose ports were let go too: its worktree and branch are still there. */
  #lanesOf(goal: string): readonly import('@harnessdesk/protocol').Lane[] {
    return (this.#lanes?.list() ?? []).filter((lane) => lane.goal === goal)
  }

  /** Once a wrap has archived its members: lets their lanes' branches go, and answers what stays. Undefined when it did not look. */
  async clearLanes(operation: Extract<GoalOperation, { kind: 'wrap' }>): Promise<GoalReceipt['kept']> {
    if (!this.port.leftovers || !operation.lanes) return undefined
    return clearLanes(this.store.read(operation.goal).goal.cwd, this.#lanesOf(operation.goal), operation.lanes, operation.untold ? { ...this.port.leftovers, trash: false } : this.port.leftovers)
  }

  async wrap(goal: string, stamp: string, choices: WrapChoices, untold = false): Promise<GoalReceipt> {
    await this.port.settledFor(goal)
    /*
     * Validate before touching anything a refusal must leave alone. A stamp
     * from `preview` can only ever have been taken while flow dispatch read
     * as not live — `previewWrap` itself refuses otherwise — so checking as
     * if it were already stopped is exactly what redoing the same preview
     * would show once it is: every other input still has to match untouched.
     * A wrap stale for any other reason — the sentence changed, a card
     * moved — is refused right here, and this run was never stopped for it.
     */
    const approved = structuredClone(choices)
    const input = await this.#wrapInput(goal)
    const ready = previewWrap({ ...input, flow: false }, approved)
    if (ready.stamp !== stamp) throw new Error('This Goal changed while you reviewed its receipt. Review it again.')
    // Citations retained first: it takes this plane's queue itself, so never inside the barrier below.
    await this.#resolveCitationsBeforeWrap(goal)
    /* The lifecycle barrier a trigger firing shares: decided under this
       plane's queue, so a firing either landed first (and this wrap waits for
       it) or finds the Goal closing and opens a new generation — never both. */
    await this.serial.run(async () => {
      const landing = this.port.intakeHeld?.(goal)
      if (landing) throw new Error(typeof landing === 'string' ? landing : INTAKE_LANDING)
      /* Checked again here, under the barrier, before anything is stopped:
         the check above and the citations' I/O leave a window in which a
         firing may have landed and revived this Goal's run. A run live now
         that was not then — or any other change — refuses the wrap with the
         run untouched, never stopped for a wrap that cannot commit. */
      const now = await this.#wrapInput(goal)
      if ((now.flow && !input.flow) || previewWrap({ ...now, flow: false }, approved).stamp !== stamp) {
        throw new Error('This Goal changed while you reviewed its receipt. Review it again.')
      }
      this.#closing.add(goal)
    })
    const id = randomUUID()
    if (untold) this.#untold.add(id)
    try {
      // Only now, with the wrap otherwise certain to proceed: the barrier — no
      // round opens and no Seat is sent work once wrapping has begun.
      await this.port.stopFlows?.(goal)
      return await this.#wraps.commit(goal, stamp, choices, id, this.now())
    } finally {
      this.#untold.delete(id)
      this.#closing.delete(goal)
    }
  }

  /**
   * Best-effort retention for any citation on this Goal that was never
   * captured — a document from before this phase shipped, most of all. The
   * citation itself is never rewritten, only `memory` gains an entry for it;
   * a source no longer available is left exactly as unresolved as it already
   * was; a wrapped receipt this pass could not enrich still freezes whatever
   * `document.citations` already says, honestly.
   */
  async #resolveCitationsBeforeWrap(goal: string): Promise<void> {
    const document = this.store.read(goal)
    if (document.restored || document.goal.state !== 'open') return
    const known = new Set((document.memory?.citations ?? []).map((one) => JSON.stringify(one.citation)))
    // Only memory files are ever retained; any other cited document stays phase 5's.
    const missing = document.citations.filter((one) => isMemoryPath(one.path) && !known.has(JSON.stringify(one)))
    if (missing.length === 0) return
    const captured: { citation: GoalCitation; archive: string }[] = []
    for (const citation of missing) {
      try {
        captured.push({ citation, archive: await this.memory.capture(citation) })
      } catch {
        // Best-effort: a source that can no longer be captured stays unresolved rather than blocking the wrap.
      }
    }
    if (captured.length === 0) return
    await this.serial.run(async () => {
      const current = this.store.read(goal)
      if (current.restored || current.goal.state !== 'open') return
      const knownNow = new Set((current.memory?.citations ?? []).map((one) => JSON.stringify(one.citation)))
      const fresh = captured.filter((one) => !knownNow.has(JSON.stringify(one.citation)))
      if (fresh.length === 0) return
      const memory: GoalMemoryIndex = {
        citations: [...(current.memory?.citations ?? []), ...fresh],
        satisfiedCitationSources: current.memory?.satisfiedCitationSources ?? [],
      }
      await this.store.save({ ...current, memory, goal: { ...current.goal, revision: current.goal.revision + 1, updatedAt: this.now() } }, current.goal.revision)
      this.memory.register(memory)
    })
  }

  async receipt(goal: string): Promise<GoalReceipt | null> {
    return this.store.read(goal).receipt
  }

  /**
   * Opens a citation this Goal (or one it references) already made — Task 6's
   * own front door onto Task 2's retention. Delegates straight to the memory
   * plane's own resolution, which is what actually reads the retained
   * snapshot and reports source/revision availability; this method exists so
   * `methods/memory.ts` never needs a second reference to that private plane.
   */
  resolveMemory(citation: GoalCitation): Promise<import('@harnessdesk/protocol').MemoryResolution> {
    return this.memory.resolve(citation)
  }

  /**
   * Task 6's own backup export: every loaded Goal document's own `memory`
   * field, exactly as the store already holds it — never a live re-read
   * through the registry, and never a scan of the archive folder.
   */
  memoryDocuments(): readonly { readonly goal: string; readonly memory: GoalMemoryIndex }[] {
    return this.store.list().flatMap((document) => (document.memory ? [{ goal: document.goal.id, memory: document.memory }] : []))
  }

  /** Backup export's read-through onto one retained object, by its own content-addressed key. */
  readMemoryObject(key: string): Promise<string | null> {
    return this.memory.readRaw(key)
  }

  /** Backup import's write-through for one already-captured snapshot, refiled under its own content hash. */
  writeMemoryObject(snapshot: import('@harnessdesk/protocol').MemorySnapshot): Promise<string> {
    return this.memory.writeSnapshot(snapshot)
  }

  /**
   * Folds an imported index into the live registry, marked restored — never
   * rewrites the Goal document itself, which is why this makes a citation
   * resolvable immediately after a backup import rather than only after the
   * next restart's `hydrateMemory` sweep. `false` when no such Goal exists
   * locally to attach it to; the caller counts that as refused.
   */
  registerRestoredMemory(goal: string, index: GoalMemoryIndex): boolean {
    if (!this.store.standing(goal)) return false
    this.memory.register(index, true)
    return true
  }

  /** Backup import's own duplicate check: whether this exact tuple is already registered under this exact archive key. */
  memoryRegistered(citation: GoalCitation, archive: string): boolean {
    return this.memory.isRegistered(citation, archive)
  }

  cite(goal: string, citation: GoalCitation): Promise<void> {
    return this.serial.run(async () => {
      let target = this.store.read(goal)
      this.#editable(target)
      const source = this.store.read(citation.goal)
      if (source.goal.root !== target.goal.root || citation.project !== target.goal.root) {
        throw new Error('Citations must come from a wrapped Goal in this project.')
      }
      if (source.goal.state !== 'wrapped' || source.receipt?.id !== citation.receipt) {
        throw new Error('Choose an existing wrapped receipt.')
      }
      // Retention precedes the Goal mutation: bytes, receipt and Seat context
      // land durably in the archive before anything here ever references
      // them, so a failure past this point leaves at most an unreferenced
      // archive object — never a citation pointing at nothing. This await is
      // also this method's one race window: another change can land on
      // `goal` while it is pending, which the re-read and re-check right
      // after it exist to catch.
      //
      // Only a project memory file (`.harnessdesk/memory/<slug>.md`) is
      // retained — phase 12's decision 1. Any other committed document is
      // cited exactly as phase 5 cited it: checked at its revision, never
      // retained, so its edge waits on its source like any other.
      const archive = isMemoryPath(citation.path)
        ? await this.memory.capture(citation)
        : (await citationBlob(target.goal.root, citation.path, citation.at), null)
      target = this.store.read(goal)
      this.#editable(target)
      const currentSource = this.store.read(citation.goal)
      if (currentSource.goal.state !== 'wrapped' || currentSource.receipt?.id !== citation.receipt ||
          currentSource.goal.root !== target.goal.root) throw new Error('Choose an existing wrapped receipt.')
      const exact = JSON.stringify(citation)
      if (target.citations.some((one) => JSON.stringify(one) === exact)) return
      const dependsOn = checkedDependencies(target.goal,
        target.goal.dependsOn.includes(citation.goal) ? target.goal.dependsOn : [...target.goal.dependsOn, citation.goal],
        this.store.list().map((one) => one.goal))
      const memory: GoalMemoryIndex | undefined = archive === null
        ? target.memory
        : {
            citations: [...(target.memory?.citations ?? []), { citation: structuredClone(citation), archive }],
            satisfiedCitationSources: [
              ...(target.memory?.satisfiedCitationSources ?? []).filter((one) => one.goal !== citation.goal),
              { goal: citation.goal, receipt: citation.receipt },
            ],
          }
      await this.store.save({
        ...target,
        citations: [...target.citations, structuredClone(citation)],
        ...(memory ? { memory } : {}),
        goal: { ...target.goal, dependsOn, revision: target.goal.revision + 1, updatedAt: this.now() },
      }, target.goal.revision)
      // Registered only now, after the durable Goal mutation committed: a
      // failed compare-and-swap above must never make this citation look
      // resolvable when no Goal document actually references it.
      if (archive !== null && memory) this.memory.register(memory)
    })
  }

  /**
   * A person carries unresolved findings from a wrapped receipt into this
   * open Goal. Inside this plane's queue: the target is checked against the
   * revision the person saw, the source against the receipt they chose, the
   * project against both, and the new dependency against the graph; then
   * `prepare` — the findings ledger's writer, under its own queue — builds
   * the carry events; then the dependency and the events are journaled as one
   * operation before either is applied, and applied once each.
   */
  carryFindings(
    input: CarryFindingsInput,
    prepare: (target: GoalDocument, source: GoalDocument) => Promise<readonly EvidenceRecord[]>,
  ): Promise<void> {
    return this.serial.run(async () => {
      const target = this.store.read(input.goal)
      this.#editable(target)
      if (target.goal.revision !== input.revision) throw new Error('This Goal changed. Read it again before carrying findings into it.')
      let source: GoalDocument
      try {
        source = this.store.read(input.source)
      } catch {
        throw new Error('Choose an existing wrapped receipt.')
      }
      if (source.goal.id === target.goal.id) throw new Error('A Goal cannot carry findings into itself.')
      if (source.restored) throw new Error('That receipt came from a backup, so its findings are history. Ask for a new review instead.')
      if (source.goal.root !== target.goal.root) throw new Error('Findings can only be carried within one project.')
      if (source.goal.state !== 'wrapped' || source.receipt?.id !== input.receipt) throw new Error('Choose an existing wrapped receipt.')
      const dependsOn = checkedDependencies(target.goal,
        target.goal.dependsOn.includes(source.goal.id) ? target.goal.dependsOn : [...target.goal.dependsOn, source.goal.id],
        this.store.list().map((one) => one.goal))
      const records = await prepare(target, source)
      const operation: Extract<GoalOperation, { kind: 'carry' }> = {
        kind: 'carry', id: randomUUID(), goal: target.goal.id, source: source.goal.id, receipt: input.receipt,
        dependsOn, records: structuredClone(records),
      }
      await this.#stage(target, operation)
      await recoverOperation(operation, this.port, this.#carryPort())
      await this.refresh(target.goal.id)
    })
  }

  async #finishCarry(operation: Extract<GoalOperation, { kind: 'carry' }>): Promise<void> {
    const document = this.store.read(operation.goal)
    if (document.operation === null) return
    if (document.operation.id !== operation.id) throw new Error('Another Goal operation replaced this carry. Finish recovery first.')
    await this.store.save({
      ...document,
      operation: null,
      goal: { ...document.goal, dependsOn: operation.dependsOn, revision: document.goal.revision + 1, updatedAt: this.now() },
    }, document.goal.revision)
  }

  /**
   * `base`, host-only like `requireHeld`: the commit this Seat's own lane is
   * cut from, because its card is handed exactly that predecessor's work
   * (#1053). A base always isolates: the project's own checkout is never
   * moved to it.
   */
  seat(input: GoalSeatRequest & { readonly role?: string; readonly base?: string; readonly reading?: true; readonly unattended?: true; readonly starts?: SeatStarts }): Promise<SeatRecord> {
    return this.serial.run(async () => {
      this.#dispatch(input.goal)
      const goal = this.store.read(input.goal).goal
      // These host-only choices come from the trigger origin or the run’s frozen policy; wire seating cannot supply them.
      const policy = { role: input.role ?? null, unattended: goal.origin.kind === 'trigger' || input.unattended === true, ...(input.requireHeld === true ? { requireHeld: true as const } : {}), ...(input.starts ? { starts: input.starts } : {}) }
      // A Goal pinned to a commit seats nobody in the project's own checkout: each Seat gets its own, cut from that commit.
      const isolate = input.base !== undefined || goal.at !== undefined || (input.isolate ?? goal.checkout === 'isolated')
      const record = await this.#withLane(goal, isolate, (where) => this.port.seatAgent(input, where, policy), {
        ...(input.base !== undefined ? { base: input.base } : {}), ...(input.base !== undefined && input.reading ? { reading: true as const } : {}),
      })
      if (input.card !== undefined) {
        try {
          await this.port.claim(input.goal, input.card, record)
        } catch (error) {
          await this.port.closeId(record.id, 'released')
          throw error
        }
      }
      await this.refresh(input.goal)
      return record
    })
  }

  /**
   * A replacement for a Seat that reached a usage limit (carry-on, §9.2), in
   * this plane's queue like any seating: opened by `open` in the old Seat's own
   * checkout, then the lane and the card's claim pass to it, and only then is
   * the old Seat closed, with `limit`. A failure on the way closes the new Seat
   * and leaves the old one as it was.
   */
  replaceSeat(old: SeatRecord, card: number | null, open: (where: Goal) => Promise<SeatRecord>): Promise<SeatRecord> {
    return this.serial.run(async () => {
      if (!old.board) throw new Error('This seat is not on a Team.')
      if (old.closed) throw new Error('This seat was already let go.')
      this.#dispatch(old.board)
      const goal = this.store.read(old.board).goal
      const record = await open({ ...goal, cwd: old.checkout.cwd })
      const lane = this.#lanes?.forSeat(String(old.id)) ?? null
      let moved = false
      try {
        if (record.board !== old.board || record.checkout.cwd !== old.checkout.cwd) throw new Error('The replacement did not open in its seat’s checkout.')
        if (lane) { await this.#lanes!.rebind(lane.id, String(old.id), String(record.id)); moved = true }
        if (card !== null) {
          if (!this.port.moveClaim) throw new Error('This desk cannot move a card to another seat.')
          await this.port.moveClaim(old.board, card, old, record)
        }
      } catch (error) {
        if (moved && lane) await this.#lanes!.rebind(lane.id, String(record.id), String(old.id)).catch(() => {})
        await this.port.closeId(record.id, 'released').catch(() => {})
        throw error
      }
      try {
        await this.port.closeId(old.id, 'limit')
      } catch (error) {
        // The lane and the card already belong to the replacement: it stays open, and the caller is told the move
        // went through even though the old Seat could not be closed.
        await this.refresh(old.board).catch(() => {})
        throw new SeatMovedError(record, error)
      }
      await this.refresh(old.board)
      return record
    })
  }

  /**
   * An existing empty Goal, reserved for one front-door run inside this
   * plane's queue — the one card and Seat changes take — against the
   * revision the preview saw. The project is checked again here. The
   * reservation and the revision it advances are one document write; two
   * starts on one revision cannot both win, and a lost answer retried by the
   * same run is answered as done.
   */
  async reserveEmptyFlowGoal(input: { goal: string; revision: number; run: string; operation: string; root: string }): Promise<GoalView> {
    await reserveEmpty({
      serial: (operation) => this.serial.run(operation),
      read: async () => {
        const document = this.store.read(input.goal)
        if (document.goal.root !== input.root) throw new Error('This Goal belongs to another project. Start the shape from that project.')
        const dispatch = this.canDispatch(input.goal)
        return {
          revision: document.goal.revision,
          open: !document.restored && document.goal.state === 'open',
          ready: dispatch.ok && document.operation === null,
          // The board's one writer's copy and the stored one: a card in either is work.
          cards: Math.max((this.port.cards?.(input.goal) ?? []).length, document.board.intents.length),
          seats: this.port.seats.all().filter((seat) => seat.board === input.goal && !seat.closed && !seat.restored).length,
          reservation: document.flowReservation ?? null,
        }
      },
      commit: async ({ run, operation, revision }) => {
        const document = this.store.read(input.goal)
        await this.store.save({
          ...document,
          flowReservation: { run, operation },
          goal: { ...document.goal, revision: revision + 1, updatedAt: this.now() },
        }, revision)
      },
    }, { run: input.run, operation: input.operation, revision: input.revision })
    return this.#publish(input.goal)
  }

  /** A continuation keeps the board and Seats, but owns a new, journaled start. */
  async reserveFlowContinuation(input: { readonly goal: string; readonly run: string; readonly root: string; readonly previous: readonly string[] }): Promise<void> {
    await this.serial.run(async () => {
      const document = this.store.read(input.goal)
      if (document.goal.root !== input.root) throw new Error('This Team belongs to another project.')
      const ready = this.canDispatch(input.goal)
      if (!ready.ok) throw new Error(ready.reason)
      if (document.restored || document.goal.state !== 'open' || document.operation !== null) throw new Error('This Team is no longer open for another Run.')
      const reservation = document.flowReservation
      if (reservation?.run === input.run && reservation.operation === 'start') return
      if (reservation && !input.previous.includes(reservation.run)) throw new Error('Another start already reserved this Team.')
      await this.store.save({ ...document, flowReservation: { run: input.run, operation: 'start' },
        goal: { ...document.goal, revision: document.goal.revision + 1, updatedAt: this.now() } }, document.goal.revision)
    })
    await this.#publish(input.goal)
  }

  /**
   * Lets go of a front-door reservation, in the same queue that made it:
   * only the run and operation that hold it can, and the Goal's revision
   * advances with it, so a preview taken while it was reserved is stale.
   * Anyone else's release, or one already done, changes nothing.
   */
  async releaseFlowReservation(input: { readonly goal: string; readonly run: string; readonly operation: string }): Promise<void> {
    const released = await this.serial.run(async () => {
      const document = this.store.read(input.goal)
      const held = document.flowReservation
      if (held?.run !== input.run || held.operation !== input.operation) return false
      const { flowReservation: _released, ...rest } = document
      await this.store.save({ ...rest, goal: { ...document.goal, revision: document.goal.revision + 1, updatedAt: this.now() } }, document.goal.revision)
      return true
    })
    if (!released) return
    await this.#publish(input.goal)
  }

  openLegacySeat(input: Parameters<GoalPlanePort['openLegacySeat']>[0]): Promise<SeatRecord> {
    return this.serial.run(async () => {
      this.#dispatch(input.goal)
      const goal = this.store.read(input.goal).goal
      const record = await this.#withLane(goal, input.isolate, (where) => this.port.openLegacySeat(input, where))
      await this.refresh(input.goal)
      return record
    })
  }

  async recover(): Promise<void> {
    await this.serial.run(async () => {
      for (const document of this.store.list()) {
        if (document.restored || !document.operation) continue
        try {
          await recoverOperation(document.operation, this.port, this.#carryPort())
          this.#recoveryProblems.delete(document.goal.id)
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error)
          if (document.operation.kind === 'carry') {
            this.#recoveryProblems.set(document.goal.id, `Carrying findings could not finish: ${reason}. Restart to retry recovery.`)
            continue
          }
          if (document.operation.kind === 'wrap') {
            this.#recoveryProblems.set(document.goal.id, `Wrapping could not finish: ${reason}. Restart to retry recovery.`)
            continue
          }
          await this.#failedOperation(document.operation, error, true)
        }
      }
      // Nothing is let go here: the host sweeps once the waiting messages are back.
      if (this.#lanes) await this.#lanes.recover(this.port.seats.all())
    })
  }

  /** A durable close cannot be rolled back, even if a later release step failed. */
  #closedRelease(operation: GoalOperation): boolean {
    if (operation.kind !== 'release') return false
    const seat = this.port.seats.byId(operation.seat)
    return Boolean(seat?.closed && !seat.restored && seat.board === operation.goal)
  }

  async #failedOperation(operation: Exclude<GoalOperation, { kind: 'wrap' | 'carry' }>, error: unknown, reportAside: boolean): Promise<void> {
    const reason = (error instanceof Error ? error.message : String(error)).trimEnd()
    const detail = /[.!?…]$/.test(reason) ? reason : `${reason}.`
    const outcome = this.#closedRelease(operation)
      ? { settled: false, sentence: `Releasing the Seat could not finish: ${detail} Retry the release to finish.` }
      : await this.#setAside(operation, error)
    if (outcome.settled) this.#stuck.delete(operation.goal)
    else this.#stuck.set(operation.goal, { operation, error })
    if (!outcome.settled || reportAside) this.#recoveryProblems.set(operation.goal, outcome.sentence)
  }

  /** Run the staged effects. A failed release after closure keeps the original Seat and checkout stop for replay. */
  async #complete(operation: Exclude<GoalOperation, { kind: 'wrap' | 'carry' }>): Promise<void> {
    // This retry already owns the queue. Its own partial writes must not enqueue another attempt.
    this.#stuck.delete(operation.goal)
    try {
      await recoverOperation(operation, this.port)
    } catch (error) {
      await this.#failedOperation(operation, error, false)
      await this.refresh(operation.goal).catch(() => {})
      throw error
    }
    this.#recoveryProblems.delete(operation.goal)
  }

  /**
   * Tries again to set aside every operation that could not be set aside,
   * inside the Goal queue: called once a board write has landed, which is the
   * sign that what refused the set-aside may be gone. One that is set aside
   * now lets its Goal take work again, and its Goal says what happened; one
   * the document no longer holds (a launch finished it) is forgotten; one
   * still refused stays, and says why. Cheap when nothing is stuck.
   */
  /** Whether this Goal holds an operation that could not be set aside, and is waiting on `retryStuck`. */
  isStuck(goal: string): boolean {
    return this.#stuck.has(goal)
  }

  retryStuck(): Promise<void> {
    if (this.#stuck.size === 0) return Promise.resolve()
    /* One retry at a time, queued or running. Setting aside writes the board
       itself (releasing a claim), and that write asks for a retry: without
       this, a set-aside that keeps failing past its release would queue the
       next attempt from inside the last, for ever. */
    if (this.#retrying) return this.#retrying
    const retry = this.serial.run(async () => {
      for (const [goal, { operation, error }] of [...this.#stuck]) {
        let staged: GoalOperation | null
        try {
          const document = this.store.read(goal)
          staged = document.restored ? null : document.operation
        } catch {
          staged = null
        }
        if (staged?.id !== operation.id) {
          this.#stuck.delete(goal)
          continue
        }
        if (this.#closedRelease(operation)) {
          try { await this.#complete(operation) } catch { continue }
        } else {
          await this.#failedOperation(operation, error, true)
        }
        await this.refresh(goal).catch(() => {})
      }
    }).finally(() => { if (this.#retrying === retry) this.#retrying = null })
    this.#retrying = retry
    return retry
  }

  #retrying: Promise<void> | null = null

  /**
   * Sets aside an assignment or a release that could not finish, and answers
   * the sentence the Goal shows for it. An assignment is undone: the Seat it
   * opened is closed and any claim it took released, so the card can be
   * assigned again. A release is closed out as far as it got. Should even
   * that fail, the operation stays (`settled: false`), the Goal refuses new
   * work saying so, and the next launch tries again — the desk still starts.
   */
  async #setAside(operation: Exclude<GoalOperation, { kind: 'wrap' | 'carry' }>, error: unknown): Promise<{ settled: boolean; sentence: string }> {
    const reason = error instanceof Error ? error.message : String(error)
    const what = operation.kind === 'assignment'
      ? `Assigning ${operation.card === null ? 'a Seat' : `card ${operation.card}`}`
      : 'Releasing a Seat'
    try {
      if (operation.kind === 'assignment') {
        const seat = this.port.seats.byId(operation.opening.id)
        if (seat && !seat.closed && !seat.restored) await this.port.closeId(seat.id, 'released')
        if (seat) await this.port.releaseClaim(operation.goal, seat.id, null)
      }
      await this.port.finish(operation.goal, operation.id)
    } catch (error) {
      return {
        settled: false,
        sentence: `${what} could not finish: ${reason}. Setting it aside failed too (${error instanceof Error ? error.message : String(error)}). It is tried again the next time a board changes, and at the next launch.`,
      }
    }
    return {
      settled: true,
      sentence: operation.kind === 'assignment'
        ? `${what} could not finish: ${reason}. The Seat it opened was closed; assign the card again.`
        : `${what} could not finish: ${reason}. It was set aside; release the Seat again if it is still kept.`,
    }
  }

  async #wrapInput(id: string): Promise<WrapInput> {
    const document = this.store.read(id)
    const evidence = await this.port.evidence(id)
    if (evidence.unreadable) throw new Error(`This Goal's evidence cannot be read: ${evidence.unreadable}`)
    const cards = this.port.cards?.(id) ?? document.board.intents
    const runs = this.port.executions?.(id)
    const current = currentGoalRun(runs ?? [], document.goal.origin, document.flowReservation?.run)
    const notKept = current?.rounds.some(round => round.cards.length > 1) ? comparisonResults(current, cards, evidence).notKept : null
    const seats = this.port.seats.all()
      .filter((seat) => seat.board === id && !seat.restored)
      .sort((left, right) => left.openedAt - right.openedAt || String(left.id).localeCompare(String(right.id)))
    const names = memberNames(seats)
    const nicknames = this.port.board(id, document).nicknames
    const answersRead = await Promise.all(seats.map((seat) => this.port.answer(seat)))
    const lanes = (this.#lanes?.list() ?? []).filter((lane) => lane.goal === id && lane.state !== 'released')
    const folders = [...new Set([document.goal.cwd, ...seats.map((seat) => seat.checkout.cwd), ...lanes.map((lane) => lane.cwd)].filter(Boolean))].sort()
    const revisions = await Promise.all(folders.map(async (cwd) => ({ cwd, ...await this.port.revision(cwd) })))
    const revisionByCwd = new Map(revisions.map((revision) => [revision.cwd, revision]))
    const evidenceRefs = [...await this.port.evidenceIds(id, document.goal.root)]
      .sort((left, right) => left.id.localeCompare(right.id))
    const findings = this.port.findings ? await this.port.findings(id) : null
    const intake = this.port.intakeReceipt ? await this.port.intakeReceipt(id) : null
    const gaps = [
      ...answersRead.flatMap((read) => read.gaps),
      ...(findings?.gaps ?? []),
      ...(findings?.publication ?? []),
      ...(evidenceRefs.length === 0 ? ['No evidence was recorded for this Goal.'] : []),
      ...revisions.filter((revision) => revision.head === null || revision.dirty === null)
        .map((revision) => `Revision state was unavailable for ${revision.cwd}.`),
    ]
    return structuredClone({
      goal: document.goal,
      cards: cards.map((card) => {
        // Completion clears the claim. Read the latest disposition boundary,
        // including a release/reopen or a person's completion: walking past
        // one would credit an earlier holder for work they did not finish.
        const signal = [...document.board.channel].reverse().find((entry) => entry.kind === 'signal' && entry.intent === card.id &&
          ['claimed', 'released', 'reopened', 'completed', 'abandoned'].includes(entry.signal))
        const holder = card.claim ?? (signal?.kind === 'signal' &&
          (signal.signal === 'completed' || signal.signal === 'abandoned') && signal.by.kind === 'agent' ? signal.by : null)
        const at = card.claim?.at ?? signal?.at
        const matches = holder && at !== undefined ? seats.filter((seat) => seat.session.runtime === holder.runtime &&
          seat.session.sessionId === holder.sessionId && seat.openedAt <= at && (seat.closed === null || seat.closed.at >= at)) : []
        return { id: card.id, state: card.state, title: card.title, ...(matches.length === 1 ? { seat: matches[0]!.id } : {}),
          ...(notKept?.has(card.id) ? { notKept: true as const } : {}) }
      }),
      dependencies: this.store.list().map((one) => ({ id: one.goal.id, state: one.goal.state })),
      busy: goalMembers(document, this.port.seats.all()).some((seat) => this.port.busy(seat.session)) ||
        evidence.cards.some((card) => card.running.length > 0),
      flow: ['running', 'stalled'].includes(this.port.flow(id)?.state ?? '') || (this.port.flowLive?.(id) ?? false),
      pending: document.board.channel.some((entry) => entry.kind === 'message' && ['queued', 'held'].includes(entry.state)) ||
        goalMembers(document, this.port.seats.all()).some((seat) => this.port.waits(seat.session)),
      seats: seats.map((seat) => seat.id),
      // Named here, once, while the Seat is still full — not derived later
      // from `GoalView.members`, which answers `[]` the moment this Goal
      // wraps (see `membersOf`). A receipt read after that has nowhere else
      // to learn a Seat's name from.
      members: seats.map((seat) => {
        const name = nicknames?.[sessionKey(seat.session.runtime, seat.session.sessionId)] ?? names.get(seat.id)
        // What ran, never what was asked for (`seat.seat`); a turn still running is left to the look that wraps.
        const ran = seat.ran ? { on: seat.ran.on, workedMs: seat.ran.workedMs } : null
        return { seat: seat.id, agent: seat.agent?.name.trim() || null, seatLabel: seat.seatLabel,
          ...(name ? { name } : {}), model: ran?.on.at(-1)?.model ?? null, ...(ran ? { ran } : {}), ...(seat.role ? { role: seat.role } : {}), session: seat.session }
      }),
      evidence: evidenceRefs.map((ref) => ref.id),
      evidenceSeats: evidenceRefs,
      answers: answersRead.flatMap((read) => read.answer ? [read.answer] : []),
      lanes: lanes.map((lane) => ({
        lane: lane.id,
        cwd: lane.cwd,
        dirty: revisionByCwd.get(lane.cwd)?.dirty ?? null,
        retained: true as const,
      })).sort((left, right) => left.lane.localeCompare(right.lane)),
      citations: [...document.citations].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
      gaps: [...new Set(gaps)].sort(),
      revisions,
      ...(runs ? { runs: runs.map(run => ({ run: run.id, attended: run.attended ?? !run.intake, ...(run.overrides ? { overrides: run.overrides } : {}) })) } : {}),
      ...(findings ? { findings: findings.receipt } : {}),
      ...(findings?.publication && findings.publication.length > 0 ? { publication: [...findings.publication].sort() } : {}),
      ...(intake ? { intake } : {}),
    } satisfies WrapInput)
  }

  async #stageWrap(goal: string, receipt: GoalReceipt, stamp: string, look: LanesLook | null): Promise<void> {
    const document = this.store.read(goal)
    this.#editable(document)
    const landing = this.port.intakeHeld?.(goal)
    if (landing) throw new Error(typeof landing === 'string' ? landing : INTAKE_LANDING)
    /* Read every receipt Seat's stop now, before any of them ever closes
       below (`#closeWrapSeats`) — once a Seat closes, there may be no live
       session left to ask (issue #1042 P2). Persisted on the operation
       itself, so a crash replay carries the exact reads made here, the way
       `release`'s own `until` already does, rather than trying — and likely
       failing — to read a checkout again long after this process, or the
       one that held it, may be gone. */
    const stops = await this.#readWrapStops(receipt.seats)
    const operation = { kind: 'wrap', id: randomUUID(), goal, stamp, receipt, stops,
      ...(look ? { lanes: { into: look.into, branches: look.branches, others: look.others } } : {}), ...(this.#untold.has(receipt.id!) ? { untold: true as const } : {}) } as const
    await this.store.save({
      ...document,
      operation,
      goal: { ...document.goal, state: 'wrapping', revision: document.goal.revision + 1, updatedAt: this.now() },
    }, document.goal.revision)
  }

  /** Every receipt Seat's checkout stop, read once, by Seat id — see `#stageWrap`. A Seat this plane no longer knows gives nothing. */
  async #readWrapStops(seats: readonly SeatId[]): Promise<Readonly<Record<string, string | null>>> {
    const entries = await Promise.all(seats.map(async (id): Promise<readonly [string, string | null]> => {
      const seat = this.port.seats.byId(id)
      return [id, seat ? await this.#readStop(seat.session) : null]
    }))
    return Object.fromEntries(entries)
  }

  async #closeWrapSeats(goal: string, ids: readonly string[]): Promise<void> {
    const document = this.store.read(goal)
    const stops = document.operation?.kind === 'wrap' ? document.operation.stops : undefined
    for (const id of ids) {
      const seat = this.port.seats.byId(id)
      if (!seat || seat.board !== goal || seat.restored) throw new Error('A reviewed Seat no longer belongs to this Goal. Finish recovery before wrapping again.')
      // What `#stageWrap` already read, before this Seat or any other closed.
      await releaseSeat(this.port, goal, id, 'wrapped', stops?.[id] ?? null, Boolean(seat.closed))
      await this.port.retainLane(id)
    }
  }

  /** The wrap this Goal is in, which has to be this receipt's. */
  #wrapping(goal: string, receipt: GoalReceipt): Extract<GoalOperation, { kind: 'wrap' }> {
    const { operation } = this.store.read(goal)
    if (operation?.kind !== 'wrap' || operation.receipt.id !== receipt.id) {
      throw new Error('Another Goal operation replaced this wrap. Finish recovery first.')
    }
    return operation
  }

  async #withLane(goal: Goal, isolate: boolean, open: (where: Goal) => Promise<SeatRecord>, cut: { readonly base?: string; readonly reading?: true } = {}): Promise<SeatRecord> {
    if (!isolate) return open(goal)
    if (!this.#lanes || !this.#lanePreferences) throw new Error('Read the lane settings before seating this Goal.')
    // What a wrapped Team no longer uses gives its block back before the next one is chosen.
    const lane = await this.#lanes.allocateAfterReap(goal.id, randomUUID(), this.#lanePreferences(), cut)
    const before = await this.port.revision(lane.cwd).catch(() => null)
    try {
      const seat = await open({ ...goal, cwd: lane.cwd })
      if (seat.board !== goal.id || seat.checkout.cwd !== lane.cwd) throw new Error('The recorded Seat did not use its allocated checkout. Finish recovery before dispatching work.')
      await this.#lanes.bind(lane.id, seat.id)
      return seat
    } catch (error) {
      const after = await this.port.revision(lane.cwd).catch(() => null)
      let released = false
      if (before?.head && before.dirty === false && after?.head === before.head && after.dirty === false &&
        await this.port.checkoutUnused?.(lane.cwd).catch(() => false)) {
        // Release refuses a surviving Seat, turn or server. Unknown or changed
        // work is retained, including a clean commit made during opening.
        released = await this.#lanes.release(lane.id).then(() => true, () => false)
      }
      if (!released) await this.#lanes.retain(lane.id)
      throw new Error(`${error instanceof Error ? error.message : String(error)} ${released ? 'The unused checkout’s ports were released.' : 'Its checkout and ports were kept for review.'}`)
    }
  }

  async #stage(document: GoalDocument, operation: NonNullable<GoalDocument['operation']>): Promise<void> {
    await this.store.save({ ...document, operation, goal: {
      ...document.goal, revision: document.goal.revision + 1, updatedAt: this.now(),
    } }, document.goal.revision)
  }

  #editable(document: GoalDocument, resuming?: string): void {
    const ready = this.port.ready()
    if (!ready.ok) throw new Error(ready.reason)
    if (document.restored || document.goal.state !== 'open' || (document.operation && document.operation.id !== resuming)) {
      throw new Error('This Team is read-only or is finishing an operation. Start another Team for new work.')
    }
  }

  #dispatch(id: string): void {
    const ready = this.canDispatch(id)
    if (!ready.ok) throw new Error(ready.reason)
  }

  async #publish(id: string): Promise<GoalView> {
    this.port.installProjection?.(id)
    const view = await this.view(id)
    if (view.activity === null) this.#activity.delete(view.goal.id)
    else this.#activity.set(view.goal.id, view.activity)
    this.port.changed(view)
    return view
  }
}

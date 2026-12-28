import type { FlowExecution, SeatRecord, TriggerBudgetState, TriggerDefinition, TriggerStopReason } from '@harnessdesk/protocol'
import { DEFAULT_TRIGGER_DAILY_USD } from '@harnessdesk/protocol'

import { seatWindowOf } from '../insight/attribution.js'
import type { UsageSample } from '../ledger/insight.js'
import { usdMicros } from './definition.js'
import type { PlanStanding } from '../usage/plan-standing.js'
import { attributeSample, boundSpend, goalSpend, meterInTurn, meterSample, meterTotal, meterTurn, openMeter, planConfirmed, settleConsult, type SessionMeter } from './spend.js'
import type { IntakeBudget, IntakeOperation, IntakeSnapshot } from './store.js'

export { CONSULT_USAGE_UNKNOWN } from './spend.js'

/**
 * What unattended work may spend, and where it stops.
 *
 * - **One budget per Goal generation.** Made with the firing that opened the
 *   Goal and never with a later one: a force-push buys no new time, money or
 *   rounds. Its deadline is start plus the trigger's hours; its rounds and
 *   progress limits are the narrower of the trigger's and the flow's, frozen
 *   into the run (`effectiveBudget`) and counted by the findings plane.
 * - **Money is observed, not charged.** Spend is each Seat's attributed,
 *   source-qualified cost (`spend.ts`); unknown spend refuses further
 *   unattended dispatch, even with rounds and hours left, and never reads as
 *   zero. A Seat its own plan pays for is the one exception: with the plan's
 *   window read and not used up, a missing dollar figure stops nothing, and
 *   the allowance, rounds, hours and progress bound it (`boundSpend`). With
 *   neither the window nor a figure known, it stops. A turn in flight may
 *   spend past a limit before its meter reports and its interruption lands —
 *   the stop is on the observed figure.
 * - **A daily cap on reservations.** Opening a Goal reserves its whole USD
 *   budget against today's UTC cap, in the same save as its firing; the
 *   reservation is carried past midnight and released only when the Goal's
 *   final, completely attributed spend settles — unknown keeps it, unless the
 *   Seats it is unknown for were paid by their plans throughout. The day is
 *   read from the journal's forward-only clock, so a clock rolled back never
 *   picks an earlier day.
 * - **Stopping keeps the work.** A reached limit is recorded first — which
 *   refuses every later dispatch — then active work is interrupted, then the
 *   run stops with the reason. Nothing is merged, wrapped, deleted or
 *   discarded, and the answer so far is kept.
 *
 * Every write goes through admission's queue (`Admission.transact`); the
 * dispatch gate only reads the journal, so a run queue asking it never waits
 * on admission.
 */

export interface BudgetCheck {
  now: number; deadline: number; closedRounds: number; roundLimit: number
  idleRounds: number; idleLimit: number; spentMicros: number | null; limitMicros: number
  lane: 'available' | 'spent' | 'unknown'; paused: boolean
}

/** A pause holds work — never a recorded stop — and resuming continues it: the sentence says exactly that. */
export const PAUSED_STOP = 'Every trigger is paused. Resume triggers to continue.'
/** The daily cap lowered below what is committed holds work the same way; raising it continues it. */
export const CAP_HOLD = 'Today’s trigger spend cap is lower than what is already committed, so this Goal waits. Raising the cap continues it.'

/**
 * What the dispatch gate answers: a refusal that lifts on its own (`transient`) holds work; any other stops it.
 * A `pending` one only reports that an earlier hold's cleanup has not finished: it is no gate of its own,
 * and the watch finishes that hold under the reason it was started for rather than holding again.
 */
export type BudgetVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly transient?: true; readonly pending?: true }

/** The fail-closed decision: the first bound that stops the next dispatch, or null. Unknown spend stops too. */
export function budgetRefusal(input: BudgetCheck): string | null {
  if (input.paused) return PAUSED_STOP
  if (input.now >= input.deadline) return 'Timed out: this Goal reached its time budget.'
  if (input.closedRounds >= input.roundLimit) return 'Out of budget: this Goal reached its round limit.'
  if (input.idleRounds >= input.idleLimit) return 'Out of budget: no new evidence in the allowed rounds.'
  if (input.lane === 'spent') return 'Out of budget: this plan has no allowance left.'
  if (input.lane === 'unknown' || input.spentMicros === null) return 'Spend is unknown. Check usage before continuing this Goal.'
  if (input.spentMicros >= input.limitMicros) return 'Out of budget: this Goal reached its spend limit.'
  return null
}

/** What a person needs to know beside "Spend is unknown", when the Seat is one a plan pays for. */
const PLAN_WHY: Readonly<Partial<Record<PlanStanding, string>>> = {
  unread: 'This Seat is billed by its plan, and what is left of the plan could not be read.',
  past: 'This Seat’s plan is used up, so its work is billed on top of the plan.',
}

const PAST_PLAN_WHY = 'Some of its work was not paid by its plan.'

/** Which of the stop reasons a refusal is. */
export const stopReasonOf = (refusal: string): TriggerStopReason =>
  refusal.startsWith('Timed out') ? 'timed out' : refusal.startsWith('Out of budget') ? 'out of budget' : 'needs a person'

/** A UTC day, `YYYY-MM-DD`: no timezone or daylight rule ever moves it. */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export const DEFAULT_DAILY_MICROS = usdMicros(DEFAULT_TRIGGER_DAILY_USD)

const dollars = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`

/** What every trigger on this machine holds against today's cap: settled spend today and every reservation still outstanding. */
export const committedToday = (snapshot: IntakeSnapshot, day: string): number =>
  (snapshot.days[day] ?? 0) + Object.values(snapshot.budgets).reduce((sum, one) => sum + (one.settled ? 0 : one.reservedMicros), 0)

/**
 * A new Goal's reservation, decided inside the firing's own save: its whole
 * USD budget, against today's cap. A cap of zero admits no paid Goal.
 */
export function reserveDaily(
  snapshot: IntakeSnapshot, operation: IntakeOperation, definition: TriggerDefinition, now: number, capMicros: number,
): { readonly snapshot: IntakeSnapshot } | { readonly refused: string } {
  const clock = Math.max(snapshot.clock, now)
  const day = utcDay(clock)
  const need = usdMicros(definition.budget.usd)
  if (capMicros <= 0) return { refused: 'Today’s trigger spend cap is $0, so no trigger opens paid work. Raise it in Settings; this is not replayed.' }
  const committed = committedToday(snapshot, day)
  if (committed + need > capMicros) {
    return {
      refused: `Opening this would reserve ${dollars(need)} with ${dollars(committed)} already committed today, past the ${dollars(capMicros)} daily cap, so it did not fire. This is not replayed.`,
    }
  }
  const budget: IntakeBudget = {
    trigger: definition.id, project: operation.project, startedAt: clock, deadline: clock + Math.round(definition.budget.hours * 3_600_000),
    usdMicros: need, rounds: definition.budget.rounds, withoutProgress: definition.budget.withoutProgress,
    reservedMicros: need, day, settled: false, meters: {}, stop: null,
  }
  return { snapshot: { ...snapshot, clock, budgets: { ...snapshot.budgets, [operation.goal]: budget } } }
}

/**
 * A Goal's final spend, replacing its reservation in the settling day's
 * bucket — only when that spend is known and complete. Unknown keeps the
 * whole reservation held, however long.
 */
export function settleDaily(snapshot: IntakeSnapshot, goal: string, finalMicros: number | null, now: number): IntakeSnapshot | null {
  const budget = snapshot.budgets[goal]
  if (!budget || budget.settled || finalMicros === null || !Number.isSafeInteger(finalMicros) || finalMicros < 0) return null
  const clock = Math.max(snapshot.clock, now)
  const day = utcDay(clock)
  return {
    ...snapshot, clock,
    days: { ...snapshot.days, [day]: (snapshot.days[day] ?? 0) + finalMicros },
    budgets: { ...snapshot.budgets, [goal]: { ...budget, reservedMicros: 0, settled: true } },
  }
}

export interface TriggerBudgetPort {
  /** Machine pause (`trigger/preferences`). */
  paused(): boolean
  /** The daily cap in micros; a person's preference, never a trigger's. */
  capMicros(): number
  /** Whether the plan the Goal's Seats spend from has allowance left, as the usage service last read it; unknown refuses. */
  lane(goal: string): 'available' | 'spent' | 'unknown'
  /** Whether this Seat's own plan pays for its work now, as the usage service last read it. */
  plan(runtime: string, seat: Pick<SessionMeter, 'seat' | 'sessionId'>): PlanStanding
  /** When that was read, or null with nothing read or the last read failed. */
  planReadAt(runtime: string): number | null
  /** The trigger run on a Goal, for its round and progress counters. */
  run(goal: string): FlowExecution | null
  now(): number
}

/**
 * A trigger Goal's budget: the dispatch gate, the meters, the stop and the
 * settlement, over the admission journal.
 */
export class TriggerBudgets {
  readonly #read: () => IntakeSnapshot
  readonly #transact: <T>(change: (snapshot: IntakeSnapshot) => { readonly next: IntakeSnapshot | null; readonly value: T }) => Promise<T>
  readonly #port: TriggerBudgetPort

  constructor(
    read: () => IntakeSnapshot,
    transact: <T>(change: (snapshot: IntakeSnapshot) => { readonly next: IntakeSnapshot | null; readonly value: T }) => Promise<T>,
    port: TriggerBudgetPort,
  ) {
    this.#read = read
    this.#transact = transact
    this.#port = port
  }

  /** The reservation admission makes with a new Goal. */
  reserve(snapshot: IntakeSnapshot, operation: IntakeOperation, definition: TriggerDefinition): { readonly snapshot: IntakeSnapshot } | { readonly refused: string } {
    return reserveDaily(snapshot, operation, definition, this.#port.now(), this.#port.capMicros())
  }

  /**
   * The gate every dispatch of a trigger's run passes, read from the journal
   * alone (no queue): a recorded stop, a pause, time, rounds, progress,
   * allowance, unknown or spent money, and a cap lowered below what is
   * already committed — each refuses, with the sentence the run stops on.
   */
  check(run: FlowExecution): BudgetVerdict {
    let snapshot: IntakeSnapshot
    try {
      snapshot = this.#read()
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
    const budget = snapshot.budgets[run.goal]
    if (!budget) return { ok: false, reason: 'This Goal has no recorded trigger budget, so nothing more runs unattended.' }
    if (budget.stop) return { ok: false, reason: budget.stop.detail }
    const now = Math.max(this.#port.now(), snapshot.clock)
    const spend = this.#bound(budget, now)
    const findings = run.findings
    const refused = budgetRefusal({
      now, deadline: budget.deadline,
      closedRounds: findings?.closedRounds.length ?? 0, roundLimit: Math.min(budget.rounds, findings?.budget.rounds ?? budget.rounds),
      idleRounds: findings?.idleRounds ?? 0, idleLimit: Math.min(budget.withoutProgress, findings?.budget.withoutProgress ?? budget.withoutProgress),
      spentMicros: spend.spentMicros, limitMicros: budget.usdMicros, lane: this.#port.lane(run.goal), paused: this.#port.paused(),
    })
    // A pause lifts on its own: it holds work, and a resume continues it — never a stop a resume would have to undo.
    if (refused === PAUSED_STOP) return { ok: false, reason: refused, transient: true }
    if (refused?.startsWith('Spend is unknown')) {
      const planWhy = PLAN_WHY[spend.plan] ?? (spend.pastPlan && spend.plan === 'covered' ? PAST_PLAN_WHY : undefined)
      const why = spend.runtime === null ? 'What is left of the allowance could not be read.' : [spend.why, planWhy].filter(Boolean).join(' ')
      return { ok: false, reason: why ? `${refused} ${why}` : refused }
    }
    if (refused) return { ok: false, reason: refused }
    if (committedToday(snapshot, utcDay(now)) > this.#port.capMicros()) return { ok: false, reason: CAP_HOLD, transient: true }
    const pendingHold = this.#holdReason(budget, run)
    if (pendingHold) return { ok: false, reason: 'This Goal waits while its interrupted work is cleaned up.', transient: true, pending: true }
    return { ok: true }
  }

  /**
   * The spend the dollar limit is held against: a Seat its plan pays for counts for what it reported. One that worked
   * past its plan spent money nobody has a figure for, and the plan refilling since does not say how much.
   */
  #bound(budget: IntakeBudget, now: number): ReturnType<typeof boundSpend> & { readonly plan: PlanStanding } {
    let plan: PlanStanding = 'none'
    const spend = boundSpend(Object.values(budget.meters), now, (meter) => {
      plan = this.#port.plan(meter.runtime, meter)
      return !meter.pastPlan && plan === 'covered'
    })
    return { ...spend, plan }
  }

  /**
   * The runtimes whose spend on these Goals has no figure now: what the gate
   * lets on only while their plan pays for it, so that plan has to be read
   * again even once their Seats have closed.
   */
  unreported(goals: readonly string[]): readonly string[] {
    const now = this.#port.now()
    try {
      const { budgets } = this.#read()
      return [...new Set(goals.flatMap((goal) => Object.values(budgets[goal]?.meters ?? {}))
        .filter((meter) => meterTotal(meter, now).micros === null).map((meter) => meter.runtime))]
    } catch {
      return []
    }
  }

  /** The gate by Goal, for a dispatch outside a run's own queue (a publication, a check started elsewhere). */
  async beforeDispatch(goal: string): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: TriggerStopReason; readonly detail: string }> {
    const run = this.#port.run(goal)
    if (!run) return { ok: false, reason: 'needs a person', detail: 'This Goal has no trigger run to dispatch.' }
    const verdict = this.check(run)
    return verdict.ok ? verdict : { ok: false, reason: stopReasonOf(verdict.reason), detail: verdict.reason }
  }

  /**
   * A trigger run seated a Seat: its meter starts here, at zero only for a
   * session the desk opened for it. The host calls this once the Seat is
   * durable, without waiting on it from inside a run's queue: it takes
   * admission's queue, which is to the run queue's left.
   */
  seated(goal: string, meter: Parameters<typeof openMeter>[0]): Promise<void> {
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget || budget.meters[meter.seat]) return { next: null, value: undefined }
      return { next: { ...snapshot, budgets: { ...snapshot.budgets, [goal]: { ...budget, meters: { ...budget.meters, [meter.seat]: openMeter(meter) } } } }, value: undefined }
    })
  }

  /** A turn started or ended on one of a Goal's Seats, as the host saw it. */
  turn(goal: string, seat: string, turn: { readonly started?: number; readonly ended?: number }): Promise<void> {
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      const meter = budget?.meters[seat]
      if (!budget || !meter) return { next: null, value: undefined }
      return { next: { ...snapshot, budgets: { ...snapshot.budgets, [goal]: { ...budget, meters: { ...budget.meters, [seat]: meterTurn(meter, turn) } } } }, value: undefined }
    })
  }

  /**
   * One usage sample, attributed to exactly one of the desk's Seats (the
   * host's Seat book) or to none, and folded into that Seat's meter on the
   * trigger Goal it is kept on. A Seat with no meter yet — its opening not
   * yet recorded — gets one that vouches for nothing cumulative: it was not
   * seen starting at zero. Answers the Goal it counted for, or null.
   */
  observe(sample: UsageSample, seats: readonly SeatRecord[]): Promise<string | null> {
    const id = attributeSample(sample, seats.map(seatWindowOf))
    const seat = id === null ? null : seats.find((one) => one.id === id) ?? null
    const goal = seat?.board ?? null
    if (seat === null || goal === null) return Promise.resolve(null)
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget) return { next: null, value: null }
      const meter = budget.meters[seat.id] ?? openMeter({
        seat: seat.id, runtime: seat.session.runtime, sessionId: seat.session.sessionId, project: seat.checkout.project,
        openedAt: seat.openedAt, fresh: false, delegation: 'unknown',
      })
      const next = meterSample(meter, sample)
      if (next === budget.meters[seat.id]) return { next: null, value: goal }
      const clock = Math.max(snapshot.clock, this.#port.now())
      return { next: { ...snapshot, clock, budgets: { ...snapshot.budgets, [goal]: { ...budget, meters: { ...budget.meters, [seat.id]: next } } } }, value: goal }
    })
  }

  /**
   * One read of a Goal's usage, folded in one save with the turn it was read
   * for: every sample attributed to exactly one of the Goal's Seats, then —
   * when the read covered everything — each Seat the desk can vouch for is
   * witnessed as read at `read.at`, then the turn's start or end is
   * recorded. A turn's end is only ever recorded with the read made after
   * it, so a finished turn is metered in the same save that says it ended;
   * a read with gaps witnesses nothing, and the turn then reads as not yet
   * metered — unknown, never zero.
   *
   * A Seat is witnessed only when the desk has read it before, or it is a
   * session the desk opened at zero: an older session found with nothing
   * says nothing about what it spent.
   *
   * `settle` closes consults' meters in the same save, after the turn's end
   * is on them, each with its final reading (`settleConsult`): reconciled
   * with what the corpus counted, never added to it; with none, unknown —
   * a figure read part-way through a turn is not its whole; and a question
   * never sent is a known zero.
   */
  read(
    goal: string, samples: readonly UsageSample[], seats: readonly SeatRecord[],
    read: { readonly at: number; readonly complete: boolean },
    turn?: { readonly seat: string; readonly started?: number; readonly ended?: number },
    settle: readonly { readonly seat: string; readonly final: UsageSample | null | 'unsent' }[] = [],
  ): Promise<void> {
    const windows = seats.map(seatWindowOf)
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget) return { next: null, value: undefined }
      const meters: Record<string, SessionMeter> = { ...budget.meters }
      for (const sample of samples) {
        const id = attributeSample(sample, windows)
        const seat = id === null ? null : seats.find((one) => one.id === id) ?? null
        if (!seat || seat.board !== goal) continue
        const meter = meters[seat.id] ?? openMeter({
          seat: seat.id, runtime: seat.session.runtime, sessionId: seat.session.sessionId, project: seat.checkout.project,
          openedAt: seat.openedAt, fresh: false, delegation: 'unknown',
        })
        meters[seat.id] = meterSample(meter, sample)
      }
      if (turn && meters[turn.seat]) meters[turn.seat] = meterTurn(meters[turn.seat]!, turn)
      for (const one of settle) {
        const settling = meters[one.seat]
        if (settling) meters[one.seat] = settleConsult(settling, one.final)
      }
      if (read.complete) {
        for (const [id, meter] of Object.entries(meters)) {
          if (meter.unknown !== null || !(meter.observedAt !== null || meter.fresh)) continue
          meters[id] = { ...meter, observedAt: Math.max(meter.observedAt ?? 0, read.at) }
        }
      }
      // The reading at hand as a turn ends can be older than the turn, so its last turn is held against the first one
      // made after it. Once that shows the plan paying, a plan other work used up later says nothing of this Seat.
      for (const [id, meter] of Object.entries(meters)) {
        const readAt = this.#port.planReadAt(meter.runtime)
        if (meter.pastPlan || meter.turnStartedAt === null && meter.turnEndedAt === null || readAt === null || planConfirmed(meter)) continue
        const standing = this.#port.plan(meter.runtime, meter)
        if (standing === 'past' || standing === 'none') meters[id] = { ...meter, pastPlan: true }
        else if (standing === 'covered' && !meterInTurn(meter) && readAt >= (meter.turnEndedAt ?? 0)) meters[id] = { ...meter, planOkAt: readAt }
      }
      if (JSON.stringify(meters) === JSON.stringify(budget.meters)) return { next: null, value: undefined }
      const clock = Math.max(snapshot.clock, this.#port.now())
      return { next: { ...snapshot, clock, budgets: { ...snapshot.budgets, [goal]: { ...budget, meters } } }, value: undefined }
    })
  }

  /** Records a stop — the first one stands — which refuses every later dispatch. */
  stop(goal: string, reason: TriggerStopReason, detail: string): Promise<boolean> {
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget || budget.stop) return { next: null, value: false }
      const at = Math.max(snapshot.clock, this.#port.now())
      return { next: { ...snapshot, clock: at, budgets: { ...snapshot.budgets, [goal]: { ...budget, stop: { reason, detail, at }, stopCompleted: false, hold: null } } }, value: true }
    })
  }

  /** Recorded stops whose cleanup still needs to finish, even after settlement or a restart. */
  pendingStops(): readonly { readonly goal: string; readonly detail: string }[] {
    return this.watchState().stops
  }

  completeStop(goal: string): Promise<void> {
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget?.stop || budget.stopCompleted) return { next: null, value: undefined }
      return { next: { ...snapshot, budgets: { ...snapshot.budgets, [goal]: { ...budget, stopCompleted: true } } }, value: undefined }
    })
  }

  /** A saved dispatch hold alone cannot show that its turns were interrupted, including on older journals. */
  #holdReason(budget: IntakeBudget, run: FlowExecution | null): string | null {
    if (budget.stop) return null
    if (budget.hold?.completed === false) return budget.hold.reason
    if (budget.settled || run?.state !== 'running') return null
    const reason = this.#port.paused() ? PAUSED_STOP : run.intake?.heldFor ?? null
    const completed = budget.hold?.completed && budget.hold.reason === reason && run.intake?.heldFor === reason &&
      (budget.hold.generation ?? 0) === (run.intake?.holdGeneration ?? 0)
    return reason && !completed ? reason : null
  }

  /** Pending interruptions, including a paused run whose first cleanup write has not landed yet. */
  pendingHolds(): readonly { readonly goal: string; readonly reason: string }[] {
    return this.watchState().holds
  }

  /** One journal snapshot for the watch's live budgets and both kinds of pending cleanup. */
  watchState(): {
    readonly live: readonly string[]
    readonly stops: readonly { readonly goal: string; readonly detail: string }[]
    readonly holds: readonly { readonly goal: string; readonly reason: string }[]
  } {
    const live: string[] = []
    const stops: { goal: string; detail: string }[] = []
    const holds: { goal: string; reason: string }[] = []
    const state = { live, stops, holds }
    let snapshot: IntakeSnapshot
    try { snapshot = this.#read() } catch { return state }
    for (const [goal, budget] of Object.entries(snapshot.budgets)) {
      if (budget.stop) {
        if (budget.stopCompleted === false) stops.push({ goal, detail: budget.stop.detail })
        continue
      }
      if (!budget.settled) live.push(goal)
      if (budget.hold?.completed === false) {
        holds.push({ goal, reason: budget.hold.reason })
        continue
      }
      if (budget.settled) continue
      let run: FlowExecution | null = null
      try { run = this.#port.run(goal) } catch { continue }
      const reason = this.#holdReason(budget, run)
      if (reason) holds.push({ goal, reason })
    }
    return state
  }

  /** Save the pending effect before holding the run or interrupting its turns. */
  hold(goal: string, reason: string, alreadyHeld = false): Promise<boolean> {
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget || budget.stop) return { next: null, value: false }
      const generation = this.#port.run(goal)?.intake?.holdGeneration ?? 0
      if (alreadyHeld && budget.hold?.completed && budget.hold.reason === reason && (budget.hold.generation ?? 0) === generation) return { next: null, value: false }
      if (budget.hold?.reason === reason && !budget.hold.completed) return { next: null, value: true }
      return { next: { ...snapshot, budgets: { ...snapshot.budgets, [goal]: { ...budget, hold: { reason, completed: false } } } }, value: true }
    })
  }

  completeHold(goal: string, reason: string, generation: number): Promise<void> {
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget || budget.stop || !budget.hold || budget.hold.reason !== reason || budget.hold.completed) return { next: null, value: undefined }
      if ((this.#port.run(goal)?.intake?.holdGeneration ?? 0) !== generation) throw new Error('The hold changed while its interruption was completing.')
      return { next: { ...snapshot, budgets: { ...snapshot.budgets, [goal]: { ...budget, hold: { reason, completed: true, generation } } } }, value: undefined }
    })
  }

  /**
   * The Goal's final spend settles its reservation: only a known, complete
   * figure does, or — where the only figures missing are of Seats their plan
   * paid for — what was reported, since the plan's work costs no dollars
   * against the cap. Its plan has to have been read since its last turn. A Goal that worked past a used-up plan, or that stopped
   * because its spend was unknown, was not covered throughout, whatever its
   * plan reads now: it keeps its reservation until a figure comes.
   */
  settle(goal: string): Promise<boolean> {
    return this.#transact((snapshot) => {
      const budget = snapshot.budgets[goal]
      if (!budget) return { next: null, value: false }
      const now = Math.max(snapshot.clock, this.#port.now())
      const meters = Object.values(budget.meters)
      const throughout = budget.stop?.reason !== 'needs a person' && meters.every((meter) => !meter.pastPlan &&
        (planConfirmed(meter) || (this.#port.planReadAt(meter.runtime) ?? -1) >= (meter.turnEndedAt ?? 0) || meterTotal(meter, now).micros !== null))
      const final = goalSpend(meters, now).spentMicros ?? (throughout ? this.#bound(budget, now).spentMicros : null)
      const next = settleDaily(snapshot, goal, final, now)
      return { next, value: next !== null }
    })
  }

  /** Moves the journal's forward-only clock: a clock read backwards changes nothing. */
  witness(now: number): Promise<void> {
    return this.#transact((snapshot) => ({ next: now > snapshot.clock ? { ...snapshot, clock: now } : null, value: undefined }))
  }

  /** How a Goal's budget stands, for a surface. */
  state(goal: string): TriggerBudgetState | null {
    const snapshot = this.#read()
    const budget = snapshot.budgets[goal]
    if (!budget) return null
    const run = this.#port.run(goal)
    const now = Math.max(this.#port.now(), snapshot.clock)
    const spend = goalSpend(Object.values(budget.meters), now)
    return {
      goal, startedAt: budget.startedAt, deadline: budget.deadline,
      budget: { usd: budget.usdMicros / 1_000_000, rounds: budget.rounds, hours: (budget.deadline - budget.startedAt) / 3_600_000, withoutProgress: budget.withoutProgress },
      spentMicros: spend.spentMicros, reservedMicros: budget.reservedMicros, provenance: spend.provenance,
      ...(spend.spentMicros === null && this.#bound(budget, now).spentMicros !== null ? { planBilled: true as const } : {}),
      closedRounds: run?.findings?.closedRounds ?? [], idleRounds: run?.findings?.idleRounds ?? 0, stop: budget.stop,
    }
  }

  /** Every Goal whose budget may still dispatch: unsettled and not stopped. */
  live(): readonly string[] {
    try {
      return Object.entries(this.#read().budgets).filter(([, budget]) => !budget.settled && budget.stop === null).map(([goal]) => goal)
    } catch {
      return []
    }
  }

  /**
   * Every Goal whose reservation is still held — stopped or not: still read,
   * so a reading that repairs its spend (a consult's final one) can settle
   * it, though a stop made meanwhile stands. A Goal leaves this list only by
   * settling.
   */
  unsettled(): readonly string[] {
    try {
      return Object.entries(this.#read().budgets).filter(([, budget]) => !budget.settled).map(([goal]) => goal)
    } catch {
      return []
    }
  }
}

/** A failed sweep as one line: the sweep gathers what went wrong into an `AggregateError`, whose own message names none of it. */
function failureOf(error: unknown): string {
  const one = (value: unknown): string => value instanceof Error ? value.message : String(value)
  return error instanceof AggregateError ? `${one(error)} (${error.errors.map(one).join('; ')})` : one(error)
}

export interface BudgetWatchPort {
  /** Interrupts every active turn and check on the Goal, keeping what each already produced. */
  interrupt(goal: string): Promise<void>
  /**
   * Stops the Goal's trigger run with the reason: its cards, answers and
   * findings are kept, nothing is merged or wrapped, and every Seat it lets
   * go is interrupted as it goes.
   */
  stopRun(goal: string, reason: string): Promise<void>
  /**
   * Holds the Goal's trigger run for a gate that lifts on its own — a pause,
   * the cap: its turns and checks interrupted, nothing recorded as a stop,
   * released through admission's recovery once the gate allows it again.
   * Returns the run's hold generation observed before interrupting its turns.
   */
  hold(goal: string, reason: string): Promise<number>
  /** Cleanup completed: its owner can retire a timer that only existed to retry it. */
  swept?(): void | Promise<void>
  /** Where a sweep the timer ran, and that failed, is said: the next one retries it, so nobody else would know. */
  log?(message: string, details?: Readonly<Record<string, unknown>>): void
  readonly timers?: { every(fn: () => void, ms: number): unknown; clear(handle: unknown): void }
}

/**
 * Watches every live budget at least once a second. A Goal past its time,
 * rounds, progress or money — or whose spend became unknown — is stopped:
 * recorded first, so no queue dispatches anything more; then its run stops
 * with the reason, letting go of and interrupting every Seat as it goes —
 * after the stop, so an interrupted turn's end finds nothing to re-arm; then
 * whatever else on the Goal still runs is interrupted. A pause or a cap
 * below what is committed only holds the work: no stop is recorded, and a
 * resume or a raised cap releases it (review #898).
 */
export class BudgetWatch {
  readonly #budgets: TriggerBudgets
  readonly #runs: (goal: string) => FlowExecution | null
  readonly #port: BudgetWatchPort
  #timer: unknown = null
  #ticking: Promise<void> | null = null
  /** The failure the timer's last sweep logged, so a cleanup that keeps failing is said once, not every second. */
  #failure: string | null = null

  constructor(budgets: TriggerBudgets, runs: (goal: string) => FlowExecution | null, port: BudgetWatchPort) {
    this.#budgets = budgets
    this.#runs = runs
    this.#port = port
  }

  start(): void {
    if (this.#timer !== null || !this.#port.timers) return
    this.#timer = this.#port.timers.every(() => { void this.#beat() }, 1000)
  }

  /** The timer's sweep. A failed one is retried by the next, so it only needs saying when it is a different failure. */
  async #beat(): Promise<void> {
    try {
      await this.tick()
      this.#failure = null
    } catch (error) {
      const failure = failureOf(error)
      if (failure === this.#failure) return
      this.#failure = failure
      this.#port.log?.('budget cleanup will be retried', { error: failure })
    }
  }

  close(): void {
    if (this.#timer !== null) this.#port.timers?.clear(this.#timer)
    this.#timer = null
  }

  /** One sweep; a sweep already running is joined, never doubled. */
  tick(): Promise<void> {
    this.#ticking ??= this.#sweep().finally(() => { this.#ticking = null })
    return this.#ticking
  }

  async #sweep(): Promise<void> {
    const pending = this.#budgets.watchState()
    const stops = new Map(pending.stops.map((one) => [one.goal, one.detail]))
    const holds = new Map(pending.holds.map((one) => [one.goal, one.reason]))
    let completedCleanup = false
    const errors: unknown[] = []
    for (const goal of pending.live) {
      try {
        const run = this.#runs(goal)
        // Only a run that is going can dispatch: one that settled, stopped or stalled waits on a person already.
        if (!run || run.state !== 'running') continue
        const verdict = this.#budgets.check(run)
        if (verdict.ok) continue
        // Only the wait on an earlier hold's unfinished cleanup: that hold is already in `holds` under its own reason, and finishes there.
        if (verdict.pending) continue
        if (verdict.transient) {
          if (await this.#budgets.hold(goal, verdict.reason, run.intake?.heldFor === verdict.reason)) holds.set(goal, verdict.reason)
          continue
        }
        if (!await this.#budgets.stop(goal, stopReasonOf(verdict.reason), verdict.reason)) continue
        stops.set(goal, verdict.reason)
      } catch (error) { errors.push(error) }
    }
    for (const [goal, reason] of stops) {
      // Keep the ordering on success, but an unsuccessful run save must never prevent interruption.
      let stopped = false
      let interrupted = false
      try { await this.#port.stopRun(goal, reason); stopped = true } catch (error) { errors.push(error) }
      try { await this.#port.interrupt(goal); interrupted = true } catch (error) { errors.push(error) }
      if (stopped && interrupted) {
        try { await this.#budgets.completeStop(goal); completedCleanup = true } catch (error) { errors.push(error) }
      }
    }
    for (const [goal, reason] of holds) {
      if (stops.has(goal)) continue
      try {
        if (!await this.#budgets.hold(goal, reason)) continue
        const generation = await this.#port.hold(goal, reason)
        await this.#budgets.completeHold(goal, reason, generation)
        completedCleanup = true
      } catch (error) { errors.push(error) }
    }
    if (completedCleanup) await this.#port.swept?.()
    if (errors.length) throw new AggregateError(errors, 'Budget cleanup failed; pending work will be retried.')
  }
}

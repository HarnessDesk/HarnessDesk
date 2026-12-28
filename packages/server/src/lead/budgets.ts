import { createHash } from 'node:crypto'
import { decideLeadPermission, leadBudgetProjection, leadBudgetRoundHeld, leadBudgetWorkHeld, leadRequestFenced, leadWorkerDispatchBlockedByOpenPr, leadReviewedResultSourceFor, type LeadJournal, type LeadAcceptanceResult } from '@harnessdesk/lead'
import { LEAD_LIMITS, leadNoSpendLimit, type LeadBudgetEvent, type LeadProject, type SeatRecord } from '@harnessdesk/protocol'
import { attributeSample, goalSpend, meterSample, meterTurn, openMeter } from '../intake/spend.js'
import { seatWindowOf } from '../insight/attribution.js'
import type { UsageSample } from '../ledger/insight.js'
import { leadRoundId, type FlowLeadBinding, type FlowLeadGuard, type StoredFlowExecution } from '../flow-execution.js'
import { leadStepContractDigest } from './admission.js'
import { leadStopReachesRun, personStopOwnedRuns } from './stop.js'

export interface LeadBudgetPort {
  /** Desk lifetime admission, independent of journal authority. */
  available?(): boolean
  /** The named sessions' recorded usage in the project: a meter reads its own Seats, never the whole machine. */
  usage?(project: string, from: number, to: number, sessions: readonly { readonly runtime: string; readonly sessionId: string }[]): Promise<{ readonly samples: readonly UsageSample[]; readonly complete: boolean }>
  seats?(): readonly SeatRecord[]
  delegation?(seat: SeatRecord): 'none' | 'unknown'
  /** Returns a cancellation function; tests advance the host scheduler explicitly. */
  schedule?(callback: () => void, delayMs: number): () => void
  acceptance?(run: StoredFlowExecution, journal: LeadJournal): Promise<LeadAcceptanceResult>
  canRerunChecks?(run: StoredFlowExecution, journal: LeadJournal): Promise<boolean>
  now(): number
  /** Whether the goal's deadline has passed: no new round starts for it, as for a spending cap. */
  deadlinePassed?(logicalGoalId: string): boolean | Promise<boolean>
  /** Whether the agents of a Team may work now: somebody is there, or the person switched them on for when nobody is. Left out: always. */
  mayWork?(teamId: string): Promise<boolean>
  runs(): readonly StoredFlowExecution[]
  /** Re-check the canonical project is still admitted, before every effect. */
  member(project: LeadProject): Promise<boolean>
  interruptChecks(goal: string): void
  stop(run: string, reason: string, by?: 'desk' | 'person'): Promise<unknown>
}
/** The host keeps this owner when the child disconnects. A saved Lead run with
 * no registered journal is refused, including during host recovery. */
/** How many times one metering pass reads again because a Seat's turn started or ended while the read was out. */
const REMETER_ATTEMPTS = 3

export class LeadBudgets implements FlowLeadGuard {
  readonly #journals = new Map<string, LeadJournal>()
  readonly #detach = new Map<string, () => void>()
  readonly #cleaning = new Map<string, Promise<void>>()
  readonly #metering = new Map<string, Promise<void>>()
  readonly #turns = new Map<string, { started?: number; ended?: number }>()
  readonly #observing = new Map<string, Promise<void>>()
  readonly #retries = new Map<string, () => void>()
  readonly #backoff = new Map<string, number>()
  readonly #freshening = new Map<string, () => void>()
  readonly #pending = new Map<string, { journal: LeadJournal; stepId: string; params: unknown; project: LeadProject }>()
  readonly #children = new Map<LeadJournal, () => void>()
  #recovering = false
  #meteringStopped = false
  constructor(readonly port: LeadBudgetPort) {}
  /** Shutdown removes usage sources before every asynchronous observer exits.
   * Freeze readings first; a new host reconstructs them before admission. */
  stopMetering(): void {
    this.#meteringStopped = true
    for (const cancel of this.#freshening.values()) cancel()
    this.#freshening.clear()
  }
  register(journal: LeadJournal): () => void {
    const id = journal.state.budget?.logicalGoalId
    if (!id || this.#journals.has(id)) throw new Error('lead-budget-owner')
    this.#journals.set(id, journal)
    this.#detach.set(id, journal.onChange(() => this.#changed(id, journal)))
    this.#changed(id, journal)
    return () => {
      if (this.#journals.get(id) !== journal) return
      this.#children.get(journal)?.()
      this.#detach.get(id)?.(); this.#detach.delete(id); this.#journals.delete(id)
      this.#clearRetry(id)
      this.#freshening.get(id)?.(); this.#freshening.delete(id)
      for (const [start, pending] of this.#pending) if (pending.journal === journal) this.#pending.delete(start)
    }
  }
  /** The supervisor holds this latch from child start until fully observed exit. */
  childStarted(journal: LeadJournal): () => void {
    const id = journal.state.budget?.logicalGoalId
    if (!id || this.#journals.get(id) !== journal) throw new Error('lead-budget-owner')
    if (this.#recovering) throw new Error('lead-recovery-live')
    if (this.#children.has(journal)) throw new Error('lead-child-live')
    const ended = () => { if (this.#children.get(journal) === ended) this.#children.delete(journal) }
    this.#children.set(journal, ended)
    return ended
  }
  #changed(id: string, journal: LeadJournal): void {
    this.#freshen(id, journal)
    const state = journal.state
    const uncertain = state.budget?.requests.some(request => request.uncertain)
    if ((!uncertain && state.stopEffectsPending === null) || this.#observing.has(id)) return
    const task = Promise.resolve().then(async () => {
      // A Messages reservation already bounds its unknown bill. Charge that
      // bound in full; unreadable worker usage still stops dispatch under a spending limit.
      for (const request of journal.state.budget?.requests ?? []) if (request.uncertain)
        await journal.updateBudget({ version: 1, type: 'write-off', now: this.port.now(), requestId: request.reservation.requestId })
      if (journal.state.stopEffectsPending !== null) await this.cleanup(id)
    })
    this.#observing.set(id, task)
    void task.finally(() => this.#observing.delete(id)).catch(() => {})
  }
  /** The journal already charged this start's first round. Revalidate its
   * allowance without charging it twice or treating its own placeholder as lost. */
  startBudget(journal: LeadJournal, startId: string) {
    const budget = journal.state.budget!
    const ledger = { ...budget, rounds: budget.rounds.filter(round => round.startId !== startId || round.executionId !== null) }
    const now = this.port.now()
    return { budget: leadBudgetProjection(ledger, now), budgetWorkHeld: leadBudgetWorkHeld(ledger, now) }
  }
  prepared(startId: string): boolean { return this.#pending.has(startId) }
  /** Starts that are prepared but have not become a run yet. */
  preparedStartIds(): readonly string[] { return [...this.#pending.keys()] }
  prepare(startId: string, journal: LeadJournal, stepId: string, params: unknown, project: LeadProject): void {
    if (this.#journals.get(journal.state.budget!.logicalGoalId) !== journal || this.#pending.has(startId)) throw new Error('lead-budget-owner')
    this.#pending.set(startId, { journal, stepId, params: structuredClone(params), project: structuredClone(project) })
  }
  async prepareSecondLook(run: StoredFlowExecution, key: string, round: number): Promise<void> {
    const journal = this.#journal(run), contract = journal.state.contract
    if (!contract || !await this.port.member(contract.project)) throw new Error('lead-second-look-not-approved')
    await this.#untilStopped(journal, this.meter(journal))
    const state = journal.state, consent = state.consent, budget = state.budget!, roundId = leadRoundId(run.id, round)
    const owned = state.runs.some(owned => owned.runId === run.id && owned.teamId === run.goal && owned.correlationId === run.lead!.startId)
    const previous = state.secondLooks.find(look => look.stopKey === key)
    // A restart leaves the Lead waiting for the person. A round it claimed before that is under way and finishes; a new one waits.
    const phased = state.phase === 'running' || previous !== undefined && state.phase === 'waiting-for-user'
    if (!owned || state.contract?.digest !== contract.digest || !consent || consent.contractDigest !== contract.digest ||
      consent.contractRevision !== contract.revision || consent.policyRevision !== state.policy?.revision || consent.expiresAt <= this.port.now() ||
      consent.renewalCardRevision !== undefined || !phased || state.recoveryBlocked || budget.stop ||
      state.stopEffectsPending !== null || leadWorkerDispatchBlockedByOpenPr(state, run.id)) throw new Error('lead-second-look-not-approved')
    if (previous) {
      // Recovery may finish an opening round, never spend a second round.
      if (previous.runId !== run.id || !budget.rounds.some(item => item.executionId === run.id && item.roundId === roundId) ||
        !run.rounds.some(item => item.n === round && item.cause === `cause:lead:${key}` && item.state === 'opening'))
        throw new Error('lead-second-look-already-attempted')
      return
    }
    if (round !== run.rounds.length + 1) throw new Error('lead-second-look-round-changed')
    // The journal admits this round itself, so the goal's time is looked at here as `round` does for every other one.
    if (await this.#outOfTime(journal)) throw new Error('lead-round-refused')
    // The journal atomically claims the stop and admits one round from the
    // existing ledger and spending limit. Flow marks the run active next; its existing
    // dispatch gate then meters cumulative usage afresh before any new work.
    if (!await this.mayReopen(run)) throw new Error('lead-second-look-away')
    await journal.reopenSecondLook(run.id, key, roundId, this.port.now())
  }
  /** Whether a second look may open its round: asked before the claim, and by Flow right before it changes the run. */
  async mayReopen(run: StoredFlowExecution): Promise<boolean> { return await this.port.mayWork?.(run.goal) !== false }
  /**
   * Claims a second look that only writes to the worker. It opens no round, so nothing after this looks at the goal's
   * time: it is looked at before the claim, and again after, because the claim waits its turn to be written.
   */
  async claimSecondLook(journal: LeadJournal, runId: string, key: string): Promise<void> {
    const inTime = async () => {
      if (await this.port.deadlinePassed?.(journal.state.budget!.logicalGoalId)) throw new Error('lead-second-look-not-approved')
    }
    await inTime()
    await journal.secondLookAttempt(runId, key, this.port.now())
    await inTime()
  }
  acceptance(run: StoredFlowExecution): Promise<LeadAcceptanceResult | null> {
    return this.port.acceptance?.(run, this.#journal(run)) ?? Promise.resolve(null)
  }
  canRerunChecks(run: StoredFlowExecution): Promise<boolean> {
    return this.port.canRerunChecks?.(run, this.#journal(run)) ?? Promise.resolve(false)
  }
  async prepareRepair(run: StoredFlowExecution, key: string, round: number): Promise<void> {
    const journal = this.#journal(run), state = journal.state, op = state.handbacks.at(-1)
    await this.#untilStopped(journal, this.meter(journal))
    if (!op || op.key !== key || op.round !== round || op.runId !== run.id || op.teamId !== run.goal || op.stage !== 'prepared' || !state.follow[op.kind] ||
      state.pr?.state !== 'open' || state.pr.branchOwner === 'person' || state.handbackLimit || state.recoveryBlocked ||
      !state.consent || state.consent.expiresAt <= this.port.now() || state.consent.renewalCardRevision !== undefined || state.phase !== 'running' ||
      !await this.port.member(state.contract!.project) || leadBudgetWorkHeld(journal.state.budget, this.port.now()) || journal.state.budget?.stop)
      throw new Error('lead-repair-not-approved')
  }
  async validateStart(binding: FlowLeadBinding): Promise<void> {
    const pending = this.#pending.get(binding.startId), journal = this.#journals.get(binding.logicalGoalId)
    if (!journal || pending?.journal !== journal) throw new Error('lead-start-not-approved')
    const state = journal.state, contract = state.contract, step = contract?.steps.find(item => item.id === binding.stepId)
    const admitted = state.steps.find(item => item.id === step?.id), attempt = admitted?.attemptId ? state.attempts.get(admitted.attemptId) : null
    if (!contract || contract.digest !== binding.contractDigest || !step || admitted?.state !== 'admitted' ||
      !attempt || attempt.correlationId !== binding.startId || attempt.phase !== 'started' || !attempt.dispatched || attempt.method !== 'flow/start-goal' ||
      state.runs.some(run => run.correlationId === binding.startId) ||
      state.recoveryBlocked || leadWorkerDispatchBlockedByOpenPr(state) || leadRequestFenced(state, this.port.now()) || ['stopped', 'accepted', 'declined', 'waiting-for-user', 'awaiting-plan'].includes(state.phase) ||
      !await this.port.member(contract.project)) throw new Error('lead-start-not-approved')
    const current = journal.state
    const decision = decideLeadPermission({ method: 'flow/start-goal', params: pending.params, project: pending.project, runId: null, start: step },
      { desk: current.policy!, projectPolicy: null, project: pending.project, approved: current.contract && current.consent ?
        { contract: current.contract, consent: current.consent, runIds: current.runs.map(run => run.runId), teamIds: current.teams } : null,
      ...(current.budget ? this.startBudget(journal, binding.startId) : { budget: null }), now: this.port.now(), policyInterpretation: 'idle' })
    if (decision.effect !== 'allow') throw new Error('lead-start-not-approved')
  }
  #journal(run: StoredFlowExecution): LeadJournal {
    const journal = run.lead && this.#journals.get(run.lead.logicalGoalId)
    const step = journal?.state.steps.find(step => step.id === run.lead?.stepId && step.attemptId === run.lead.startId)
    const sourceRevision = journal?.state.contract?.steps.find(item => item.id === step?.id)?.sourceRevision
    if (!journal || !sourceRevision || run.source !== leadReviewedResultSourceFor(sourceRevision) || !run.requireHeld || !step ||
      leadStepContractDigest(step, run) !== run.lead!.contractDigest) throw new Error('lead-guard-unavailable')
    return journal
  }
  async bind(run: StoredFlowExecution): Promise<void> {
    const journal = this.#journal(run), lead = run.lead!
    if (!await this.port.member(journal.state.contract!.project)) throw new Error('lead-project-withdrawn')
    const state = journal.state
    const priorPlan = state.runs.some(owned => !state.steps.some(step => step.attemptId === owned.correlationId))
    if (state.budget!.goalId !== null && state.budget!.goalId !== run.goal && state.contract!.steps.length <= 1 && !priorPlan) throw new Error('lead-start-not-approved')
    const pending = this.#pending.get(lead.startId)
    const owned = state.runs.find(item => item.correlationId === lead.startId || item.runId === run.id)
    if (owned ? owned.runId !== run.id || owned.teamId !== run.goal || owned.correlationId !== lead.startId
      : !pending || pending.journal !== journal || pending.stepId !== lead.stepId) throw new Error('lead-start-not-approved')
    await journal.updateBudget({ version: 1, type: 'bind', now: this.port.now(), startId: lead.startId,
      goalId: run.goal, executionId: run.id, firstRoundId: leadRoundId(run.id, 1) })
    this.#pending.delete(lead.startId)
  }
  async gate(run: StoredFlowExecution): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
    if (this.port.available?.() === false) return { ok: false, reason: 'lead-unavailable' }
    if (this.#meteringStopped) return { ok: false, reason: 'lead-host-shutdown' }
    try {
      const journal = this.#journal(run), state = journal.state
      if (!state.runs.some(item => item.runId === run.id && item.teamId === run.goal) || !state.budget!.executionIds.includes(run.id)) throw new Error('lead-run-unowned')
      if (!await this.port.member(state.contract!.project)) throw new Error('lead-project-withdrawn')
      await this.#untilStopped(journal, this.#refresh(run, journal))
      // Read again after membership awaits: a latch may have landed meanwhile.
      const current = journal.state, budget = current.budget!
      if (budget.stop || leadWorkerDispatchBlockedByOpenPr(current, run.id) || ['stopped', 'accepted', 'declined'].includes(current.phase) || current.recoveryBlocked) throw new Error('lead-budget-stopped')
      // A request from an issue or pull request dispatches nothing while its plan waits for the person — a renewal
      // offered after its consent ran out included, on a reopened journal too — nor once that consent has run out.
      if (leadRequestFenced(current, this.port.now())) throw new Error('lead-plan-not-approved')
      if (current.pr?.state === 'open' && (!current.consent || current.consent.expiresAt <= this.port.now() || current.phase !== 'running' || current.consent.renewalCardRevision !== undefined)) throw new Error('lead-repair-consent')
      // Only a spending limit needs the workers' cost. A brand-new execution has no worker turn to meter; once work
      // exists, missing or stale attribution stops it rather than inferring zero. Without a limit the cost holds
      // nothing: an overflow or an incomplete ledger is already a stop, and a start that is not settled is refused
      // where the next one is admitted.
      const worked = this.port.runs().some(one => one.lead?.logicalGoalId === run.lead!.logicalGoalId && one.operations.some(op => op.kind === 'turn' && op.state === 'finished'))
      if (worked && !leadNoSpendLimit(budget.caps.usdMicros) && leadBudgetWorkHeld(budget, this.port.now())) {
        await journal.updateBudget({ version: 1, type: 'stop', now: this.port.now(), reason: 'unknown-spend' })
        throw new Error('lead-budget-unknown')
      }
      if (this.port.available?.() === false) return { ok: false, reason: 'lead-unavailable' }
      return { ok: true }
    } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : 'lead-dispatch-refused' } }
  }
  /** A Lead request needs a current reading: a finished run is metered again rather than left to go stale.
   * It takes the journal itself, because the request comes before the child that registers it. */
  async meter(journal: LeadJournal): Promise<void> {
    if (this.#meteringStopped) return
    const id = journal.state.budget?.logicalGoalId
    const runs = id ? this.port.runs().filter(one => one.lead?.logicalGoalId === id) : []
    // An explicit request also refreshes settled-run bindings. Do this here,
    // outside any card-decision journal queue and without crash recovery of a
    // live child. A missing or still-running execution proves nothing.
    for (const run of runs) {
      const owned = journal.state.runs.find(owned => owned.runId === run.id && owned.teamId === run.goal && owned.correlationId === run.lead?.startId)
      const attempt = owned && journal.state.attempts.get(owned.correlationId)
      if (['settled', 'stopped'].includes(run.state) && attempt?.outcome === 'succeeded' && !attempt.resolutionPending && !attempt.contested)
        await journal.observeSettledRun(run.id, leadRoundId(run.id, 1))
    }
    const run = runs[0]
    if (!run) return
    // A reading already out is dated from its start: one asked for now must begin now.
    const active = this.#metering.get(id!)
    if (active) await active.catch(() => {})
    return this.#refresh(run, journal)
  }
  /** Waits for a reading no longer than the goal runs. These waits hold the run's queue, and a stop's cleanup is behind
   * them in it. The reading goes on by itself, and the caller, which looks at the stop next, refuses. */
  async #untilStopped(journal: LeadJournal, reading: Promise<void>): Promise<void> {
    let detach = (): void => {}
    const stopped = new Promise<void>(resolve => {
      const look = (): void => { if (journal.state.budget?.stop || ['stopped', 'accepted', 'declined'].includes(journal.state.phase)) resolve() }
      detach = journal.onChange(look)
      look()
    })
    try { await Promise.race([reading, stopped]) } finally { detach() }
  }
  /** Rebuild meters from the host-created Seats' full usage windows. The
   * durable aggregate only moves upwards; a restart needs no guessed baseline. */
  #refresh(run: StoredFlowExecution, journal: LeadJournal): Promise<void> {
    if (this.#meteringStopped || !this.port.usage || !this.port.seats || journal.state.budget!.stop) return Promise.resolve()
    const id = run.lead!.logicalGoalId, active = this.#metering.get(id)
    if (active) return active
    const task = (async () => {
      // A turn that ends while the usage read is out was not covered by that read: read again, a few times at most.
      for (let attempt = 1; attempt <= REMETER_ATTEMPTS; attempt++) if (!await this.#meter(id, journal, attempt === REMETER_ATTEMPTS)) return
    })()
    this.#metering.set(id, task)
    void task.finally(() => this.#metering.delete(id)).catch(() => {})
    return task
  }
  /** One read and one observation. True when a Seat's turn or a run of the goal started after the read's moment, or a turn ended: it is not covered, so nothing is written and the caller reads again. */
  async #meter(id: string, journal: LeadJournal, last: boolean): Promise<boolean> {
    // The journal moves on to the thread's next goal, which this goal's cost must never be charged to.
    const current = () => journal.state.budget?.logicalGoalId === id
    if (!current()) return false
    const runs = this.port.runs().filter(one => one.lead?.logicalGoalId === id)
    const ids = new Set(runs.flatMap(one => one.rounds.flatMap(round => round.seats)))
    const seats = this.port.seats!().filter(seat => ids.has(String(seat.id)))
    if (ids.size === 0) return false
    const now = Math.max(this.port.now(), journal.state.budget!.now)
    let read: { readonly samples: readonly UsageSample[]; readonly complete: boolean }
    try { read = await this.port.usage!(journal.state.contract!.project.path, seats.length ? Math.min(...seats.map(seat => seat.openedAt)) : now, now,
      seats.map(seat => ({ runtime: String(seat.session.runtime), sessionId: String(seat.session.sessionId) }))) }
    catch { read = { samples: [], complete: false } }
    if (this.#meteringStopped || !current()) return false
    const raced = seats.some(seat => { const turn = this.#turns.get(seat.id); return (turn?.started ?? 0) > now || (turn?.ended ?? 0) > now })
    // The goal's next run can start while the read is out too. The list above does not have it yet.
    const begun = journal.state.budget!.executionIds.some(execution => !runs.some(one => one.id === execution))
    if ((raced || begun) && !last) return true
    const windows = seats.map(seatWindowOf)
    let complete = read.complete && seats.length === ids.size && journal.state.budget!.executionIds.every(execution => runs.some(one => one.id === execution))
    const meters = seats.map(seat => {
      let meter = openMeter({ seat: seat.id, runtime: seat.session.runtime, sessionId: seat.session.sessionId,
        project: seat.checkout.project, openedAt: seat.openedAt, fresh: true, delegation: this.port.delegation?.(seat) ?? 'unknown' })
      const assigned = read.samples.filter(sample => attributeSample(sample, windows) === seat.id)
      for (const sample of assigned) meter = meterSample(meter, sample)
      if (read.samples.some(sample => sample.runtime === seat.session.runtime && sample.sessionId === seat.session.sessionId && attributeSample(sample, windows) === null)) complete = false
      if (read.complete) meter = { ...meter, observedAt: Math.max(meter.observedAt ?? 0, now) }
      return meterTurn(meter, this.#turns.get(seat.id) ?? {})
    })
    const total = goalSpend(meters, now).spentMicros
    complete &&= total !== null && Number.isSafeInteger(total) && total <= LEAD_LIMITS.maxUsdMicros
    const budget = journal.state.budget!
    const source = createHash('sha256').update(JSON.stringify(read.samples.map(sample => sample.key).sort())).digest('hex')
    await journal.updateBudget({ version: 1, type: 'observe', now, at: now, revision: budget.revision + 1,
      source: 'worker-samples', sourceIds: [source], goalId: budget.goalId!, executionIds: budget.executionIds,
      quality: complete ? 'known' : 'unknown', usdMicros: total === null ? null : Math.min(LEAD_LIMITS.maxUsdMicros, total) }, undefined, id)
    // Under a limit, unknown spend stops work that can still spend. Once every run has ended, the Lead's own refusal to spend is enough.
    // The runs are read again here: one may have ended while the usage read was out.
    const live = this.port.runs().some(one => one.lead?.logicalGoalId === id && (one.state === 'running' || one.state === 'stalled'))
    const ledger = journal.state.budget!
    if (!complete && live && !ledger.stop && !leadNoSpendLimit(ledger.caps.usdMicros)) await journal.updateBudget({ version: 1, type: 'stop', now, reason: 'unknown-spend' }, undefined, id)
    return false
  }
  /** Usage monitoring belongs to the host and survives the child's exit. */
  turn(seat: SeatRecord, change: 'started' | 'ended'): void {
    const run = this.port.runs().find(one => one.goal === seat.board && one.rounds.some(round => round.seats.includes(seat.id)))
    if (!run?.lead) return
    const at = this.port.now(), previous = this.#turns.get(seat.id) ?? {}
    this.#turns.set(seat.id, { ...previous, ...(change === 'started' ? { started: at } : { ended: at }) })
    const goal = run.lead.logicalGoalId, journal = this.#journals.get(goal)
    if (journal) void this.#refresh(run, journal).catch(async () => {
      // #meter handles missing usage. Other failures, such as a ledger write failing, still stop the goal.
      if (!journal.state.budget!.stop) await journal.updateBudget({ version: 1, type: 'stop', now: at, reason: 'unknown-spend' }, undefined, goal)
    }).catch(() => {})
  }
  /** Whether the goal's time has run out, which stops it like a spent allowance. */
  async #outOfTime(journal: LeadJournal): Promise<boolean> {
    if (!await this.port.deadlinePassed?.(journal.state.budget!.logicalGoalId)) return false
    if (!journal.state.budget!.stop) await journal.updateBudget({ version: 1, type: 'stop', now: this.port.now(), reason: 'deadline' })
    return true
  }
  async round(run: StoredFlowExecution, roundId: string): Promise<void> {
    const journal = this.#journal(run)
    if (journal.state.budget!.rounds.some(item => item.executionId === run.id && item.roundId === roundId)) return
    if (await this.#outOfTime(journal)) throw new Error('lead-round-refused')
    try { await journal.updateBudget({ version: 1, type: 'round', now: this.port.now(), executionId: run.id, roundId }) }
    catch {
      const ledger = journal.state.budget!, now = this.port.now(), view = leadBudgetProjection(ledger, now)
      const reason = view.stop ? null : view.roundsAdmitted >= view.caps.rounds ? 'rounds'
        : view.leadUsdMicros + view.workerUsdMicros >= view.caps.usdMicros ? 'budget'
        : leadBudgetRoundHeld(ledger, now) ? 'unknown-spend' : null
      // An outstanding Messages reservation and a terminal execution refuse this
      // round without converting temporary headroom or closed work into a cap.
      if (reason) await journal.updateBudget({ version: 1, type: 'stop', now: this.port.now(), reason })
      throw new Error('lead-round-refused')
    }
  }
  async update(logicalGoalId: string, event: LeadBudgetEvent): Promise<void> {
    const journal = this.#journals.get(logicalGoalId)
    if (!journal) throw new Error('lead-budget-owner')
    await journal.updateBudget(event)
    if (journal.state.stopEffectsPending !== null) await this.cleanup(logicalGoalId)
  }
  cleanup(logicalGoalId: string): Promise<void> {
    const active = this.#cleaning.get(logicalGoalId)
    if (active) return active
    const journal = this.#journals.get(logicalGoalId)
    if (!journal) return Promise.reject(new Error('lead-budget-owner'))
    const task = journal.runStopEffects(async () => {
      const runs = this.port.runs().filter(run => run.lead?.logicalGoalId === logicalGoalId)
      if (journal.state.runs.some(owned => !runs.some(run => run.id === owned.runId && run.goal === owned.teamId)))
        throw new Error('lead-stop-runs-unavailable')
      const person = journal.state.personStopAfterMention
      const reached = person ? personStopOwnedRuns(journal.state, runs) : runs.filter(run => leadStopReachesRun(run, journal.state.budget!.stop!.reason))
      for (const run of reached) this.port.interruptChecks(run.goal)
      // Stop owns Seat interruption, release, approval cancellation and unsent
      // publication cleanup. Retrying an ended run finishes that same cleanup.
      const results = await Promise.allSettled(reached.map(run => this.port.stop(run.id, 'Lead budget stopped.', person ? 'person' : 'desk')))
      if (results.some(result => result.status === 'rejected')) throw new Error('lead-stop-cleanup-failed')
    })
    this.#cleaning.set(logicalGoalId, task)
    void task.then(() => {
      this.#cleaning.delete(logicalGoalId)
      if (this.#journals.get(logicalGoalId) === journal) this.#clearRetry(logicalGoalId)
    }, () => {
      this.#cleaning.delete(logicalGoalId)
      if (this.#journals.get(logicalGoalId) === journal && journal.state.stopEffectsPending !== null) this.#retry(logicalGoalId, journal)
    })
    return task
  }
  /** Refresh quiet workers' usage for reporting and for decisions under an active spending limit. */
  #freshen(id: string, journal: LeadJournal): void {
    this.#freshening.get(id)?.(); this.#freshening.delete(id)
    const state = journal.state, budget = state.budget
    if (this.#meteringStopped || !budget || budget.stop || !state.runs.length || ['stopped', 'accepted', 'declined', 'following'].includes(state.phase)) return
    const observed = budget.observation?.at
    const delay = observed === undefined ? budget.freshnessMs / 4 : Math.max(0, observed + budget.freshnessMs * 3 / 4 - this.port.now())
    const schedule = this.port.schedule ?? ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms); timer.unref()
      return () => clearTimeout(timer)
    })
    this.#freshening.set(id, schedule(() => {
      this.#freshening.delete(id)
      if (this.#journals.get(id) === journal) void this.meter(journal).catch(() => {})
    }, delay))
  }
  #clearRetry(id: string): void {
    this.#retries.get(id)?.(); this.#retries.delete(id); this.#backoff.delete(id)
  }
  #retry(id: string, journal: LeadJournal): void {
    if (this.#retries.has(id)) return
    const delay = Math.min((this.#backoff.get(id) ?? 50) * 2, 5000)
    this.#backoff.set(id, delay)
    const schedule = this.port.schedule ?? ((callback: () => void, ms: number) => {
      const timer = setTimeout(callback, ms); timer.unref()
      return () => clearTimeout(timer)
    })
    const cancel = schedule(() => {
      this.#retries.delete(id)
      if (this.#journals.get(id) === journal && journal.state.stopEffectsPending !== null) void this.cleanup(id).catch(() => {})
    }, delay)
    this.#retries.set(id, cancel)
  }
  async recover(): Promise<void> {
    if (this.#children.size) throw new Error('lead-child-live')
    if (this.#recovering) throw new Error('lead-recovery-live')
    this.#recovering = true
    try {
      const errors: unknown[] = []
      for (const [id, journal] of this.#journals) {
        try {
          if (journal.state.contract && !await this.port.member(journal.state.contract.project)) {
            await journal.updateBudget({ version: 1, type: 'stop', now: this.port.now(), reason: 'unknown-spend' })
          }
          await journal.recover(async attempt => this.port.runs().filter(run => run.lead?.logicalGoalId === id && run.lead.startId === attempt.correlationId).map(run => ({
            correlationId: attempt.correlationId, runId: run.id, teamId: run.goal, firstRoundId: leadRoundId(run.id, 1), terminal: !['running', 'stalled'].includes(run.state),
          })))
          if (journal.state.stopEffectsPending !== null) await this.cleanup(id)
        } catch (error) { errors.push(error) }
      }
      if (errors.length) throw new AggregateError(errors, 'lead-recovery-failed')
    } finally { this.#recovering = false }
  }
  async idle(): Promise<void> { while (this.#cleaning.size || this.#observing.size || this.#metering.size) await Promise.allSettled([...this.#cleaning.values(), ...this.#observing.values(), ...this.#metering.values()]) }
}

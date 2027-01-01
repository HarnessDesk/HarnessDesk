import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_TRIGGER_BUDGET, type AgentEntry, type Evidence, type EvidenceRecord, type EvidenceView, type FlowExecution, type GoalOrigin, type Lane, type RuntimeId, type SeatRecord, type TeamState, type TriggerDefinition } from '@harnessdesk/protocol'

import type { FlowHostSteps } from '../../src/flow-host-steps.js'
import { FlowReview, type ReviewAppendOutcome, type ReviewSubjectPort } from '../../src/flow-evidence.js'
import { ExecutionFiles, FlowExecutions, sourceDigest, type FlowExecutionPort, type StoredFlowExecution } from '../../src/flow-execution.js'
import { compileFlowPolicy, parseFlowPolicy } from '../../src/flow-policy.js'
import { Flows, type FlowPort } from '../../src/flows.js'
import { Serial } from '../../src/goals/assignments.js'
import { SeatBusyRefusal } from '../../src/goals/plane.js'
import { Team, type TeamPeer, type TeamPort } from '../../src/team.js'

/**
 * Runs on Goals against a real board and a fake Goal plane.
 *
 * The fake opens a "conversation" per Seat, records its Seat, and claims the
 * card it was opened for the way the host's own assignment does: on the
 * host's authority, only while the run says that card's Seat is opening.
 * Nothing here spends; every step is recorded in `events`, in order.
 */

export const validateFixtureProvider: FlowHostSteps['validate'] = async (_project, pins, role) => {
  const pin = pins?.[role.id]
  if (!pin) throw new Error('Missing fixture provider.')
  return pin
}

export class Crash extends Error {
  constructor(where: string) { super(`simulated crash ${where}`) }
}

/** Saves that can fail once, or die for good the way a process does. */
export class FaultyFiles extends ExecutionFiles {
  saves = 0
  failOnce: ((run: StoredFlowExecution) => boolean) | null = null
  dieWhen: ((run: StoredFlowExecution) => boolean) | null = null
  dead = false
  override async save(run: StoredFlowExecution): Promise<void> {
    if (this.dead) throw new Crash('(the desk is gone)')
    if (this.dieWhen?.(run)) {
      this.dead = true
      throw new Crash('at a save')
    }
    if (this.failOnce?.(run)) {
      this.failOnce = null
      throw new Error('the journal write failed')
    }
    this.saves += 1
    await super.save(run)
  }
}

export const agent = (id: string, answers: readonly string[], runtime = 'alpha', digest = `${id}-digest`): AgentEntry => ({
  id,
  origin: 'project',
  path: `.harnessdesk/agents/${id}/AGENT.md`,
  digest,
  shadows: [],
  problems: [],
  definition: {
    id, name: id, ceiling: 'edit', ceilingFrom: 'ceiling', answers: [...answers], produces: [], skills: [], mcp: [],
    prefer: [{ runtime }], brief: `${id} brief`,
  },
})

export interface GoalRig {
  readonly team: Team
  readonly flows: Flows
  readonly executions: FlowExecutions
  readonly files: FaultyFiles
  readonly dir: string
  readonly peers: TeamPeer[]
  readonly events: string[]
  readonly seats: Map<string, SeatRecord>
  readonly lanes: Map<string, Lane>
  readonly digests: Map<string, string>
  readonly providers: Map<string, string>
  /** `RuntimeInfo.presentation.name` a stall names for a runtime id; unset reads as none, so the stall falls back to a plain phrase. */
  readonly presentations: Map<string, string>
  /** Runtimes with a provider reader configured at all; unset reads as false, the same conservative default `Host` uses. */
  readonly readableProviders: Set<string>
  readonly goals: Map<string, string>
  /**
   * What `headOf` answers for a checkout's `cwd`, keyed by that path; unset
   * cwds read as no repository, and no dirt. `dirtyPaths` names the exact
   * paths `git status` would show; a test that only says `dirty: true` gets
   * one unspecified path (`dirtyOf`). This same read is what a claim's own
   * snapshot (`IntentClaim.dirtyPaths`) is taken from, at the moment a card
   * is claimed — so setting `heads` before a claim is what a test uses to
   * shape that snapshot, and setting it again afterward is new dirt since.
   */
  readonly heads: Map<string, { readonly at: string | null; readonly dirty: boolean; readonly dirtyFiles?: number | null; readonly dirtyPaths?: readonly string[] | null; readonly trackedDirty?: boolean }>
  /** Checkouts whose `headOf` throws instead of answering — a git read that failed outright. */
  readonly headOfFails: Set<string>
  /** Every `commit_work` the engine asked the host to make, in order; each answers a fixed commit. */
  readonly commits: { readonly cwd: string; readonly before: readonly string[]; readonly message: string }[]
  /** Paths answered by the fake commit, including a large commit's summary. */
  commitPaths: string[]
  /** Every message the engine's own `port.log` was called with, in order. */
  readonly logs: string[]
  /** What `runCheck` answers for a command, keyed by its exact text; unset commands "pass" (exit 0). */
  /** Every checkout `checkoutAt` cut for a `run_check`, in order. */
  readonly checkouts: string[]
  readonly checkOutcomes: Map<string, { readonly exit: number | null; readonly timedOut: boolean; readonly tail: string; readonly cut?: true }>
  /** When true, every check's evidence append reports as failed (`problem` set, `evidence` null). */
  checkEvidenceFails: boolean
  /** Checks run until their signal aborts, as a long command a pause or a stop kills; told when one starts. */
  checksRunUntilStopped: (() => void) | null
  /** Hold individual check completions to exercise concurrent sibling retries. */
  waitCheck: ((cwd: string) => Promise<void>) | null
  /**
   * The next Goal a run asks for cannot be made: `before` anything was created; `after` it was, with the call still
   * failing; `unpublished`, kept by the store with no board behind it yet; or `unknown`, where the store cannot tell
   * whether it was saved until the desk starts again.
   */
  goalFails: 'before' | 'after' | 'unpublished' | 'unknown' | null
  /** Runs whose Goal the store cannot answer for. */
  readonly goalsUnknown: Set<string>
  /** Checkouts whose check evidence append fails, one check at a time: how one card of a fan-out is left uncertain. */
  readonly failEvidenceIn: Set<string>
  /** Every check's own `cwd`, in call order — how a fan-out's distinct checkouts are told apart. */
  readonly checkCwds: string[]
  /** Every check's own `flowContext`, in call order, undefined where none was sent. */
  readonly checkContexts: (string | undefined)[]
  /**
   * A minimal, real evidence store, wired into the run's own evidence guards
   * and into `review`, below — so a rule's `when.evidence` and a scripted
   * `record_review` are the real `evidenceGuard`/`FlowReview` logic, not a
   * second, test-only imitation of it. Every check step's own result is
   * appended here automatically; a scripted review is the test's own to add,
   * through `review.record(...)`.
   */
  readonly facts: Map<string, EvidenceRecord[]>
  /** Fact ids to report stale (`moved`) instead of fresh — the "the branch moved on" scenario. */
  readonly staleFacts: Set<string>
  /** The real guard/review logic, over `facts` above. */
  readonly review: FlowReview
  /**
   * The Goal queue, as the host's: every Seat opening and release takes it,
   * exactly as `GoalPlane.seat`/`release` do, so a test that holds it sees
   * what a run seating a card really waits on.
   */
  readonly goalSerial: Serial
  /** Told when a run asks for a Seat, before the opening waits for the Goal queue. */
  seatAsked: (() => void) | null
  /** Whether each opening asked for a held-only Seat, in order (phase 10). */
  readonly strictAsks: boolean[]
  /** What each opening was told a Seat that names no model starts on. */
  readonly startsAsked: unknown[]
  /** False, a held-only opening is refused the way seating refuses a Seat that cannot hold (phase 10). */
  holdsCeilings: boolean
  /** An existing empty Goal's reservation, as the Goal plane decides it; throw to refuse (phase 10). */
  reserve: ((input: { goal: string; revision: number; run: string; operation: string; root: string }) => Promise<void>) | null
  /** Asked of each opening before it happens; throw to refuse it. */
  beforeOpen: ((n: number, agent: string) => void) | null
  /** Asked after the conversation exists but before its card is claimed. */
  beforeClaim: ((n: number) => void) | null
  /** The runtime an opening actually lands on, when it is not the one asked for. */
  opensAs: ((asked: string) => string) | null
  /** Refuse every order after this many. */
  failOrder: boolean
  failOrderTimes: number
  /** Seats inside a turn now — their brief's, say — which an order would be refused by. */
  busySeats: Set<string>
  /** The last turn of a Seat's conversation, by Seat id, as the host reads it; a Seat with none here has none known. */
  lastTurns: Map<string, string>
  /**
   * Seats whose very next `release` call is refused as busy exactly once,
   * however `busySeats` reads at that moment — the race a Seat's own busy
   * check cannot always catch: a turn that starts between that check and the
   * call to `release` itself (#1027).
   */
  readonly raceReleaseOnce: Set<string>
  /**
   * A turn an interrupt asks to stop ends a moment later, as a real agent's
   * does, and a release refuses a Seat still inside its turn — as the host's
   * Goal plane refuses it.
   */
  turnsEndLater: boolean
  /** How much later a turn ends once interrupted, when `turnsEndLater` is set. */
  turnEndDelayMs: number
  /** Called once an order is accepted — where a test says a turn has started. */
  onOrder: ((seat: SeatRecord) => string | void) | null
  /** Called as a Seat is put back on its picks — where a test says a person started a turn meanwhile. */
  onReseat: ((seat: SeatRecord) => void) | null
  /** Whether a Seat’s agent is up, as the desk reads it, and whether its last turn was cut off by its program going away. */
  agentIs: 'up' | 'down' | 'stopped'
  turnCutOff: boolean
  /** Called with every board the Team commits, synchronously, before the step that committed it goes on. */
  onBoardChanged: ((state: TeamState) => void) | null
  /** Every accepted order's text, by Seat id, in order. */
  readonly orderTexts: Map<string, string[]>
  /** Each Goal's sentence as it was created, as the host's Goal store keeps it. */
  readonly sentences: Map<string, string>
  /** The lane a Seat gets when it asked for isolation. */
  laneFor: (n: number, seat: SeatRecord) => Lane | null
  dispatch: { ok: true } | { ok: false; reason: string }
  /** What a re-armed Seat comes back on, when not what it was opened on. */
  comesBackAs: string | null
  compile(source: string, agents: readonly AgentEntry[]): ReturnType<typeof compileFlowPolicy>
  start(source: string, agents: readonly AgentEntry[]): ReturnType<Flows['startGoal']>
  /**
   * Phase 8: a trigger's run on a Goal the rig makes with a trigger origin,
   * through the real `startTriggered` — held until `flows.resumeTriggered`.
   * The closure is frozen from `source` and `agents` exactly as a trigger's
   * arm would freeze it; `changed` makes the re-read closure differ.
   */
  startTriggered(source: string, agents: readonly AgentEntry[], options?: { readonly again?: string; readonly changed?: boolean; readonly key?: string; readonly budget?: TriggerDefinition['budget'] }): Promise<FlowExecution>
  /**
   * The dispatch gate a trigger's run passes; null lets it go. A `transient` refusal (a pause, the cap) holds rather than stops;
   * a `pending` one only reports that an earlier hold's cleanup is unfinished, and holds nothing again.
   */
  triggerGate: ((run: FlowExecution) => string | { readonly reason: string; readonly transient: true; readonly pending?: true } | null) | null
  /** Each trigger Goal's persisted origin, as the Goal store would answer it. */
  readonly origins: Map<string, GoalOrigin>
  /** A fresh engine over the same folder, board and Goal plane: a restart. */
  restart(): Promise<{ flows: Flows; executions: FlowExecutions; files: FaultyFiles }>
  board(goal: string): TeamState
  sessionOf(seat: string): { runtime: string; sessionId: string }
  kill(seat: string): void
  /** Set, the host refuses every replacement Seat (carry-on) with this sentence. */
  refuseReplace: string | null
  /** Set, the host moves the lane and the card to the replacement, then fails to close the old Seat with this sentence. */
  closeFails: string | null
  /** Whether carry-on holds a conversation (an incident asking or waiting): recovery leaves its card alone. */
  carryOnHolds: ((runtime: string, sessionId: string) => boolean) | null
}

export const goalRig = async (
  t: { after(fn: () => Promise<void>): void },
  options: { readonly executionOptions?: object; readonly mutate?: TeamPort['mutate']; readonly releaseStallMs?: number; readonly publicationChanged?: (goal: string) => void; readonly reviewTarget?: FlowExecutionPort['reviewTarget']; readonly hasReviewCommit?: FlowExecutionPort['hasReviewCommit']; readonly fetchBase?: FlowExecutionPort['fetchBase']; readonly checkoutAt?: FlowExecutionPort['checkoutAt']; readonly dropBase?: (root: string, run: string) => Promise<void>; readonly settleApprovals?: FlowExecutionPort['settleApprovals']; readonly lookForPullRequest?: FlowExecutionPort['lookForPullRequest'] } = {},
): Promise<GoalRig> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-flow-goal-'))
  const peers: TeamPeer[] = []
  const boardHook: { fn: ((state: TeamState) => void) | null } = { fn: null }
  const teamPort: TeamPort = {
    ...(options.mutate ? { mutate: options.mutate } : {}),
    peers: () => peers,
    rootOf: async (cwd) => (cwd.startsWith('/repo') ? '/repo' : null),
    send: async () => {},
    steer: async () => {},
    changed: (state) => boardHook.fn?.(state),
    removed: () => {},
    membershipChanged: () => {},
    audit: () => {},
  }
  const team = new Team(join(dir, 'team'), teamPort)
  const rig = {
    team, dir, peers, events: [] as string[], seats: new Map<string, SeatRecord>(), lanes: new Map<string, Lane>(),
    digests: new Map<string, string>(), providers: new Map<string, string>(), presentations: new Map<string, string>(),
    readableProviders: new Set<string>(), goals: new Map<string, string>(),
    heads: new Map<string, { at: string | null; dirty: boolean; dirtyFiles?: number | null; dirtyPaths?: readonly string[] | null; trackedDirty?: boolean }>(),
    headOfFails: new Set<string>(),
    commits: [] as { cwd: string; before: readonly string[]; message: string }[],
    commitPaths: ['notes.md'],
    logs: [] as string[],
    checkouts: [] as string[],
    checkOutcomes: new Map<string, { exit: number | null; timedOut: boolean; tail: string; cut?: true }>(),
    checkEvidenceFails: false,
    checksRunUntilStopped: null,
    waitCheck: null,
    goalFails: null,
    goalsUnknown: new Set<string>(),
    failEvidenceIn: new Set<string>(),
    checkCwds: [] as string[],
    checkContexts: [] as (string | undefined)[],
    facts: new Map<string, EvidenceRecord[]>(),
    staleFacts: new Set<string>(),
    goalSerial: new Serial(), seatAsked: null, strictAsks: [] as boolean[], startsAsked: [] as unknown[], holdsCeilings: true, reserve: null,
    refuseReplace: null, closeFails: null, carryOnHolds: null, beforeOpen: null, beforeClaim: null, opensAs: null, failOrder: false, failOrderTimes: 0, turnsEndLater: false, turnEndDelayMs: 120, comesBackAs: null, busySeats: new Set<string>(), lastTurns: new Map<string, string>(), raceReleaseOnce: new Set<string>(), onOrder: null, onReseat: null, agentIs: 'up', turnCutOff: false,
    orderTexts: new Map<string, string[]>(),
    sentences: new Map<string, string>(),
    origins: new Map<string, GoalOrigin>(),
    triggerGate: null,
    get onBoardChanged() { return boardHook.fn },
    set onBoardChanged(fn: ((state: TeamState) => void) | null) { boardHook.fn = fn },
    dispatch: { ok: true } as GoalRig['dispatch'],
    laneFor: (n: number, seat: SeatRecord): Lane => ({
      id: `lane-${n}`, goal: seat.board!, seat: String(seat.id), cwd: seat.checkout.cwd, branch: `harnessdesk/lane-${n}`,
      ports: { start: 30000 + n * 20, end: 30019 + n * 20 }, browserProfile: `profile-${n}`, state: 'active', createdAt: 1,
    }),
  } as unknown as GoalRig & { executions: FlowExecutions; flows: Flows; files: FaultyFiles }
  let opened = 0
  let factSeq = 0
  const viewsFor = (goal: string): EvidenceView[] =>
    (rig.facts.get(goal) ?? []).map((record) => ({
      record,
      freshness: rig.staleFacts.has(record.id) ? { state: 'moved' as const } : { state: 'fresh' as const },
      by: null,
    }))
  const pushFact = (goal: string, fact: Evidence, extra: Partial<EvidenceRecord> = {}): EvidenceRecord => {
    factSeq += 1
    const record: EvidenceRecord = { id: `fact-${factSeq}`, fact, observedAt: Date.now(), ...extra }
    rig.facts.set(goal, [...(rig.facts.get(goal) ?? []), record])
    return record
  }
  /**
   * A checkout's dirty paths, as `git status` would answer it: `rig.heads`'s
   * own `dirtyPaths` when a test named them, else one unspecified path when
   * it only said `dirty: true` — a test that cares which paths counts them
   * by name instead. Read at claim time (the snapshot `IntentClaim` keeps)
   * and at `headOf` (a finish's live read) alike, so both agree with
   * whatever one `rig.heads` entry says a checkout holds right now.
   */
  const dirtyOf = (cwd: string): readonly string[] => {
    const found = rig.heads.get(cwd)
    return found?.dirtyPaths ?? (found?.dirty ? ['(unspecified)'] : [])
  }
  /* Inside the Goal queue, as `GoalPlane.seat` and `GoalPlane.release` run: the host's own order. */
  const openSeat = async (input: Parameters<FlowExecutionPort['openSeat']>[0]): Promise<SeatRecord> => {
    rig.strictAsks.push(input.requireHeld === true)
    rig.startsAsked.push(input.starts)
    if (input.requireHeld === true && !rig.holdsCeilings) throw new Error('This seat cannot hold the previewed ceiling. Choose a seat that can.')
    opened += 1
    const n = opened
    rig.beforeOpen?.(n, input.agent)
    const asked = input.seats?.[0]?.runtime ?? 'alpha'
    const runtime = rig.opensAs?.(asked) ?? asked
    const sessionId = `s${n}`
    const cwd = input.isolate ? `/repo/.lanes/${n}` : '/repo'
    const record: SeatRecord = {
      id: `seat-${n}` as SeatRecord['id'], agent: { id: input.agent, name: input.agent, origin: 'project' },
      briefDigest: rig.digests.get(input.agent) ?? `${input.agent}-digest`, seat: { runtime }, seatLabel: runtime, passedOver: [],
      standing: { kind: 'ceiling', level: input.grant?.kind === 'ceiling' ? input.grant.level : 'read' }, ceiling: null,
      checkout: { cwd, project: '/repo', branch: null, head: null }, session: { runtime, sessionId },
      board: input.goal, role: null, openedAt: n, closed: null,
    }
    peers.push({ runtime: runtime as RuntimeId, sessionId, title: null, cwd, agent: runtime, busy: true, canSteer: false, queuedByUser: 0, model: runtime, here: true })
    await team.joinRoom(input.goal, runtime as RuntimeId, sessionId)
    rig.seats.set(String(record.id), record)
    if (input.isolate) {
      const lane = rig.laneFor(n, record)
      if (lane) rig.lanes.set(String(record.id), lane)
    }
    rig.events.push(`open:${record.id}`)
    rig.beforeClaim?.(n)
    if (input.card !== undefined) {
      // The host's own claim, on its authority: allowed only while this card's Seat is opening.
      const bound = rig.flows.bindingFor(input.goal, input.card)
      if (bound && !bound.opening) throw new Error('This card cannot be assigned now.')
      const state = team.stateFor(input.goal)
      const overlap = team.refuseOverlap(input.goal, state.intents, input.card, runtime, sessionId)
      if (overlap) throw new Error(`Refused: ${overlap}`)
      /* `stateFor` is the wire-safe board, every claim's snapshot stripped;
         installed back as it is, it erased the snapshot of every card claimed
         before this one — a card a second Seat opened after then read as
         never snapshotted. The real host's claim writes the Goal document,
         which keeps them (#1074 review). */
      team.installProjection({
        ...state,
        intents: state.intents.map((card) => {
          if (card.id === input.card) {
            return { ...card, state: 'claimed', claim: { runtime: runtime as RuntimeId, sessionId, at: Date.now(), cwd, dirtyPaths: dirtyOf(cwd), head: rig.heads.get(cwd)?.at ?? null } }
          }
          const kept = team.dirtyPathsOf(input.goal, card.id)
          if (kept === undefined) return card
          return card.claim ? { ...card, claim: { ...card.claim, dirtyPaths: kept } } : { ...card, finishedBeside: kept ?? [] }
        }),
      })
    }
    return record
  }
  const release = async (_goal: string, id: string): Promise<void> => {
    if (rig.raceReleaseOnce.has(id)) {
      rig.raceReleaseOnce.delete(id)
      rig.events.push(`refused:${id}`)
      throw new SeatBusyRefusal()
    }
    if (rig.turnsEndLater && rig.busySeats.has(id)) {
      rig.events.push(`refused:${id}`)
      throw new SeatBusyRefusal()
    }
    rig.events.push(`release:${id}`)
    const record = rig.seats.get(id)
    if (record) rig.seats.set(id, { ...record, closed: { at: Date.now(), why: 'released' } })
  }
  const port: FlowExecutionPort = {
    ...(options.reviewTarget ? { reviewTarget: options.reviewTarget, hasReviewCommit: options.hasReviewCommit ?? (async () => true) } : {}),
    ...(options.fetchBase ? { fetchBase: options.fetchBase } : {}),
    ...(options.dropBase ? { dropBase: options.dropBase } : {}),
    providerOf: async (runtime) => rig.providers.get(runtime) ?? null,
    presentationOf: (runtime) => rig.presentations.get(runtime) ?? null,
    canReadProvider: (runtime) => rig.readableProviders.has(runtime),
    canDispatch: () => rig.dispatch,
    createGoal: async (input) => {
      const fails = rig.goalFails
      rig.goalFails = null
      if (fails === 'before') throw new Error('The Goal could not be made: the project folder moved.')
      // As the Goals store asks it: right before the Goal is written.
      input.stillAllowed?.()
      if (fails === 'unknown' && input.origin?.kind === 'flow') { rig.goalsUnknown.add(input.origin.run); throw new Error('The Goal could not be made: its folder could not be flushed.') }
      if (fails === 'unpublished' && input.origin?.kind === 'flow') { rig.goals.set('goal-with-no-board', input.origin.run); throw new Error('The Goal could not be made: its list was not saved.') }
      const room = await team.createRoom('/repo', input.sentence)
      if (input.origin?.kind === 'flow') rig.goals.set(room.id, input.origin.run)
      if (fails === 'after') throw new Error('The Goal could not be made: its record was not saved.')
      rig.events.push(`goal:${input.sentence}`)
      rig.sentences.set(room.id, input.sentence)
      return { id: room.id }
    },
    reserveGoal: async (input) => {
      if (!rig.reserve) throw new Error('This rig reserves no Goal.')
      await rig.reserve(input)
      rig.events.push(`reserve:${input.goal}:${input.run}`)
      // Found again by `goalsOf`, the way the host's store answers for a reservation.
      rig.goals.set(input.goal, input.run)
    },
    reserveContinuation: async (input) => {
      if (team.stateFor(input.goal).root !== input.root) throw new Error('This Team belongs to another project.')
      rig.goals.set(input.goal, input.run)
    },
    releaseGoal: async (input) => {
      if (rig.goals.get(input.goal) !== input.run) return
      rig.events.push(`unreserve:${input.goal}:${input.run}`)
      rig.goals.delete(input.goal)
    },
    goalsOf: (run) => {
      if (rig.goalsUnknown.has(run)) throw new Error('This desk could not tell whether the Goal of that run was saved.')
      return [...rig.goals.entries()].filter(([, owner]) => owner === run).map(([goal]) => goal)
    },
    seatOf: (id) => rig.seats.get(id) ?? null,
    seatsOn: (goal) => [...rig.seats.values()].filter((seat) => seat.board === goal && seat.closed === null),
    digestOf: async (_goal, id) => rig.digests.get(id) ?? `${id}-digest`,
    goalSentence: (goal) => rig.sentences.get(goal) ?? null,
    openSeat: async (input) => {
      rig.seatAsked?.()
      return rig.goalSerial.run(() => openSeat(input))
    },
    release: (goal, id) => rig.goalSerial.run(() => release(goal, id)),
    order: async (seat, text) => {
      if (rig.failOrder) throw new Error('the agent is not running')
      if (rig.failOrderTimes > 0) { rig.failOrderTimes -= 1; throw new Error('the agent is not running') }
      if (rig.busySeats.has(String(seat.id))) throw new Error('still working on the last message')
      rig.events.push(`order:${seat.id}`)
      rig.orderTexts.set(String(seat.id), [...(rig.orderTexts.get(String(seat.id)) ?? []), text])
      return rig.onOrder?.(seat)
    },
    busy: (seat) => rig.busySeats.has(String(seat.id)),
    lastTurn: (seat) => rig.lastTurns.get(String(seat.id)) ?? null,
    agentState: () => rig.agentIs,
    turnCutOff: () => rig.turnCutOff,
    ...(options.settleApprovals ? { settleApprovals: options.settleApprovals } : {}),
    ...(options.lookForPullRequest ? { lookForPullRequest: options.lookForPullRequest } : {}),
    interrupt: async (seat) => {
      rig.events.push(`interrupt:${seat.id}`)
      if (rig.turnsEndLater) setTimeout(() => rig.busySeats.delete(String(seat.id)), rig.turnEndDelayMs)
      else rig.busySeats.delete(String(seat.id))
    },
    laneOf: (seat) => rig.lanes.get(String(seat.id)) ?? null,
    holdLeadSeat: async () => rig.holdsCeilings,
    reseat: async (seat) => { rig.onReseat?.(seat); return rig.comesBackAs ?? seat.seatLabel },
    /* Carry-on's replacement, as the host's Goal plane makes it: in the Goal
       queue, same checkout, the card's claim moved, the old Seat closed `limit`. */
    replaceSeat: (seat, target) => rig.goalSerial.run(async () => {
      if (rig.refuseReplace) return { refused: rig.refuseReplace }
      opened += 1
      const n = opened
      const sessionId = target.mode === 'sameThread' ? seat.session.sessionId : `s${n}`
      const record: SeatRecord = {
        ...seat, id: `seat-${n}` as SeatRecord['id'], seat: { runtime: target.runtime }, seatLabel: target.runtime,
        session: { runtime: target.runtime, sessionId }, openedAt: n, closed: null,
      }
      peers.push({ runtime: target.runtime as RuntimeId, sessionId, title: null, cwd: seat.checkout.cwd, agent: target.runtime, busy: true, canSteer: false, queuedByUser: 0, model: target.runtime, here: true })
      await team.joinRoom(seat.board!, target.runtime as RuntimeId, sessionId)
      rig.seats.set(String(record.id), record)
      const lane = rig.lanes.get(String(seat.id))
      if (lane) { rig.lanes.delete(String(seat.id)); rig.lanes.set(String(record.id), { ...lane, seat: String(record.id) }) }
      if (target.card !== null) {
        const state = team.stateFor(seat.board!)
        team.installProjection({ ...state, intents: state.intents.map((card) => card.id === target.card && card.claim
          ? { ...card, claim: { ...card.claim, runtime: target.runtime as RuntimeId, sessionId } } : card) })
      }
      if (rig.closeFails) { rig.events.push(`replace-unclosed:${seat.id}->${record.id}`); return { refused: rig.closeFails } }
      rig.seats.set(String(seat.id), { ...seat, closed: { at: Date.now(), why: 'limit' } })
      rig.events.push(`replace:${seat.id}->${record.id}:${target.mode}`)
      return record
    }),
    carryOnHolds: async (runtime, sessionId) => rig.carryOnHolds?.(runtime, sessionId) ?? false,
    changed: () => {},
    publicationChanged: (goal: string) => options.publicationChanged?.(goal),
    log: (message) => rig.logs.push(message),
    headOf: async (cwd) => {
      if (rig.headOfFails.has(cwd)) throw new Error('simulated git failure')
      const found = rig.heads.get(cwd) ?? { at: null, dirty: false }
      const dirtyPaths = dirtyOf(cwd)
      return { ...found, dirtyFiles: dirtyPaths.length, dirtyPaths }
    },
    commitWork: async (cwd, before, message) => {
      rig.commits.push({ cwd, before, message })
      return { commit: 'c'.repeat(40), paths: rig.commitPaths }
    },
    // A `run_check` checkout: a folder named for the commit, whose head is that commit, gone once removed.
    checkoutAt: options.checkoutAt ?? (async (cwd, at) => {
      const path = `${cwd}/.check/${at.slice(0, 8)}-${rig.checkouts.length}`
      rig.checkouts.push(path)
      rig.heads.set(path, { at, dirty: false })
      rig.events.push(`checkout:${at}`)
      return { cwd: path, remove: async () => { rig.heads.delete(path); rig.events.push(`checkout-removed:${at}`) } }
    }),
    runCheck: async (command, where, card) => {
      rig.events.push(`check:${command}`)
      where.onStarted?.()
      if (rig.checksRunUntilStopped) {
        const started = rig.checksRunUntilStopped
        const stopped = new Promise<void>((resolve) => where.signal?.addEventListener('abort', () => resolve(), { once: true }))
        started()
        await stopped
        rig.events.push(`check-stopped:${command}`)
        return { result: { exit: null, timedOut: false, tail: 'stopped' }, evidence: null, problem: null }
      }
      rig.checkCwds.push(where.cwd)
      rig.checkContexts.push(where.flowContext)
      await rig.waitCheck?.(where.cwd)
      const outcome = rig.checkOutcomes.get(command) ?? { exit: 0, timedOut: false, tail: '' }
      const fails = rig.checkEvidenceFails || rig.failEvidenceIn.delete(where.cwd)
      if (!fails) {
        const head = rig.heads.get(where.cwd) ?? { at: null, dirty: false }
        if (head.at) {
          pushFact(
            card.goal,
            {
              kind: 'check', name: card.name, run: command, exit: outcome.exit, timedOut: outcome.timedOut, at: head.at,
              ...(card.advisory ? { counted: false, advisory: true as const } : {}), dirty: head.dirty, tail: outcome.tail,
            },
            { card: { board: card.goal, id: card.card }, round: card.round },
          )
        }
      }
      return { result: outcome, evidence: fails ? null : 'fact-check', problem: fails ? 'evidence could not be saved' : null }
    },
  }
  const goalOfIntent = (intent: number): string | null => {
    for (const goal of rig.goals.keys()) {
      if (team.stateFor(goal).intents.some((one) => one.id === intent)) return goal
    }
    return null
  }
  const reviewPort: ReviewSubjectPort = {
    currentTarget: async (_goal, target) => {
      if (!options.reviewTarget) return false
      const current = await options.reviewTarget(_goal, { title: '' } as never, target.number)
      return 'reviewTarget' in current && JSON.stringify(current.reviewTarget) === JSON.stringify(target)
    },
    bindingFor: async (intent, scope) => {
      if (!scope.runtime || !scope.sessionId) return null
      const goal = goalOfIntent(intent)
      if (!goal) return null
      const bound = await rig.flows.reviewBindingFor(goal, intent, { runtime: scope.runtime, sessionId: scope.sessionId })
      if (!bound) return null
      return { goal, seat: bound.seat as SeatRecord['id'], answers: bound.answers, round: bound.round, subjects: bound.subjects, unsettled: bound.unsettled,
        ...(bound.refusal ? { refusal: bound.refusal } : {}),
      }
    },
    personBindingFor: async (run, card) => {
      const bound = await rig.flows.personReviewBinding(run, card)
      return bound ? { ...bound, seat: bound.seat as SeatRecord['id'] } : null
    },
    facts: async (goal) => viewsFor(goal),
    // The same compare-and-merge `FakePort` in flow-review.test.ts proves against a bare port: an
    // identical repeat is a no-op, a different verdict for the same (round,card,seat,at) conflicts.
    append: async (goal, record): Promise<ReviewAppendOutcome> => {
      const list = rig.facts.get(goal) ?? []
      const existing = list.filter((one) =>
        one.fact.kind === 'review' && record.fact.kind === 'review' &&
        one.fact.by === record.fact.by && one.fact.at === record.fact.at &&
        one.card?.id === record.card?.id && one.round === record.round)
      const matching = existing.find((one) => one.fact.kind === 'review' && record.fact.kind === 'review' && one.fact.verdict === record.fact.verdict)
      if (matching) return { outcome: 'duplicate', record: matching }
      if (existing.length > 0) return { outcome: 'conflict' }
      rig.facts.set(goal, [...list, record])
      return { outcome: 'added', record }
    },
    now: () => Date.now(),
  }
  const review = new FlowReview(reviewPort)
  const legacy: FlowPort = {
    openLegacySeat: async () => { throw new Error('no old flows here') },
    releaseGoalSeat: async () => {},
    order: async () => {},
    reseat: async () => '',
    retire: async () => {},
    confine: async () => {},
    run: async () => ({ status: 0 }),
    changed: () => {},
    log: () => {},
    recovery: { goal: () => ({ exists: true, writable: true }), seats: () => [] },
  }
  const engines: Flows[] = []
  const build = () => {
    const files = new FaultyFiles(join(dir, 'flows-v2'))
    const executions: FlowExecutions = new FlowExecutions(files, team, port, {
      ...options.executionOptions,
      ...(options.releaseStallMs !== undefined ? { releaseStallMs: options.releaseStallMs } : {}),
      facts: async (goal) => viewsFor(goal),
      triggered: {
        freeze: async () => {
          const frozen = triggerSource
          if (!frozen) throw new Error('No trigger closure was staged.')
          const compiled = rig.compile(frozen.source, frozen.agents)
          return {
            source: frozen.source, digest: sourceDigest(`${frozen.source}${frozen.changed ? '#changed' : ''}`), bindings: [], problems: [], availability: [],
            preview: { token: null, compiled, seats: [], commands: [], guards: [], messaging: 'board-only', problems: [] },
          }
        },
        originOf: (goal) => rig.origins.get(goal) ?? null,
        gate: async (run) => {
          const verdict = rig.triggerGate?.(run) ?? null
          if (verdict === null) return { ok: true as const }
          return typeof verdict === 'string'
            ? { ok: false as const, reason: verdict }
            : { ok: false as const, reason: verdict.reason, transient: true as const, ...(verdict.pending ? { pending: true as const } : {}) }
        },
      },
    })
    const flows = new Flows(join(dir, 'flows'), team, legacy, undefined, executions, review)
    team.attachFlows(flows)
    engines.push(flows)
    return { files, executions, flows }
  }
  Object.assign(rig, build(), { review })
  rig.compile = (source, agents) => {
    const parsed = parseFlowPolicy(source)
    if (!parsed.document) throw new Error(JSON.stringify(parsed.problems))
    const compiled = compileFlowPolicy(parsed.document, agents)
    if (parsed.document.format !== 'agents') return compiled
    const hosts = parsed.document.flow.roles.filter(role => role.kind === 'job' || role.kind === 'consent')
    if (!hosts.length) return compiled
    const providers = Object.fromEntries(hosts.map(role => [role.id, {
      plugin: role.kind === 'job' ? role.job.plugin : role.consent.plugin,
      version: '1', digest: sourceDigest(role.id), sourceDigest: sourceDigest(source),
    }]))
    return { ...compiled, providers }
  }
  rig.start = (source, agents) => rig.flows.startGoal({
    root: '/repo', sentence: 'Finish the change', source, sourcePath: null, compiled: rig.compile(source, agents),
    authorization: { sourceDigest: sourceDigest(source), commandDigest: sourceDigest(''), approvedAt: 1 },
  })
  let triggerSource: { source: string; agents: readonly AgentEntry[]; changed: boolean } | null = null
  let triggered = 0
  rig.startTriggered = async (source, agents, options = {}) => {
    triggered += 1
    const key = options.key ?? triggered.toString(16).padStart(64, '0')
    const room = await team.createRoom('/repo', `Pull request #${triggered}, from trigger review`)
    rig.origins.set(room.id, { kind: 'trigger', trigger: 'review', event: key })
    const definition: TriggerDefinition = {
      id: 'review', on: { kind: 'pull-request', events: ['opened', 'pushed'] }, opens: { flow: 'review-pr' }, goal: ['pr'],
      again: options.again ? { role: options.again, title: 'Continue this work', detail: null } : null,
      dedupe: ['pr', 'head', 'event'], concurrency: 1, forks: 'never', budget: options.budget ?? DEFAULT_TRIGGER_BUDGET,
    }
    triggerSource = { source, agents, changed: false }
    const digest = sourceDigest(source)
    triggerSource = { source, agents, changed: options.changed ?? false }
    return rig.flows.startTriggered({
      key, id: `flow-trigger-${triggered.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`, goal: room.id, root: '/repo',
      closureDigest: digest, definition,
      fact: {
        source: 'pull-request', project: '/repo', repository: 'acme/widgets', subject: String(triggered), event: key, action: 'opened',
        at: 1, head: 'a'.repeat(40), fork: false, title: '', body: '', url: null, trigger: null,
      },
      evidence: [],
    })
  }
  rig.restart = async () => {
    await rig.flows.flush().catch(() => {})
    const next = build()
    Object.assign(rig, next)
    await next.flows.load()
    return next
  }
  rig.board = (goal) => team.stateFor(goal)
  rig.sessionOf = (seat) => rig.seats.get(seat)!.session
  rig.kill = (seat) => {
    const session = rig.sessionOf(seat)
    const peer = peers.find((one) => one.runtime === session.runtime && one.sessionId === session.sessionId)
    if (peer) Object.assign(peer, { busy: false })
  }
  t.after(async () => {
    // A release left pending owns a timer that runs for the whole stall bound
    // (a minute), and a test process cannot exit while it does. The host
    // disposes before it flushes, so the rig does too — every engine it built,
    // since a restart leaves the one it replaced with its timers still set.
    for (const built of engines) built.dispose()
    await rig.flows.flush().catch(() => {})
    await team.flush()
    // A provider lost at the very end is stopped without the test waiting for
    // it, so its last record can land while the folder is being removed.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return rig
}

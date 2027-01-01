/**
 * Portable Overview contract (also the contract for the later client selector):
 * SeatState = 'needs-you' | 'unread' | 'working' | 'idle'.
 * SeatRow = { seat, name, role, card: { id, title } | null, round, state, done,
 *             reason, doing, since, durationMs, cost: { unit: 'money' | 'turns', value, estimated } | null,
 *             moved?: true when a replacement took this seat's card }.
 * NeedsYouItem = { kind: 'card' | 'question' | 'approval', seat, card, summary, since,
 *                  approval?: the open request's id, on a question or an approval }.
 * RunStrip = { run, state: 'running' | 'settled' | 'stopped' | 'stalled', round,
 *              role, startedAt: number | null, reviewRounds: { used, of } | null, total: { money, turns } }.
 * teamOverview(TeamOverviewInput) -> { run: RunStrip | null, needsYou: NeedsYouItem[], seats: SeatRow[] }.
 * doingLine(DoingLine | null, string | null, epochMilliseconds) -> DoingLine { line, at }.
 * Nullable facts stay null. All timestamps are epoch milliseconds. No store,
 * clock, component, DOM or mutable cache is read here. Names are supplied from
 * the seat's nickname or RuntimeInfo.presentation. Unread marks belong to the
 * window. The caller still supplies the run's start time.
 * InsightMetric.basis carries rate provenance; quality/coverage qualify it.
 * Channel signals retain hand-block and completion ownership after claims clear.
 * Historical seat money uses supplied runtime capabilities; unknown metering
 * stays unknown. Run turns use the Team total, money only eligible seat rows.
 * Text remains plain data; consumers render agent text through sanitize.ts.
 */
import {
  seatWorkedMs,
  automaticRoundsClosed,
  checkoutWait,
  currentTurn,
  doingSentence,
  inFlightItem,
  seatDoing,
  isBusy,
  within,
  type Approval,
  type ApprovalId,
  type CheckoutWaitSurface,
  type FlowExecution,
  type FindingRunView,
  type InsightMetric,
  type InsightReport,
  type Intent,
  type RuntimeCapabilities,
  type SeatRecord,
  type SeatActivity,
  type SeatDoing,
  type Session,
  type SessionKey,
  type TeamSignal,
  sessionKey,
  type FlowUnreviewed,
  type Turn,
} from '@harnessdesk/protocol'
import { QUEUE_PAUSED } from './seat-holds.js'
import { recordedRoundLimit } from './review-round.js'
import { pendingFlowCards, runNeedsAttention, waitingForEvidence, waitingForFindings } from './run-attention.js'

export type SeatState = 'needs-you' | 'unread' | 'working' | 'idle'

export interface SeatRow {
  seat: string
  name: string
  role: string | null
  card: { id: number; title: string } | null
  round: number | null
  state: SeatState
  done: boolean
  reason: string | null
  doing: string | null
  since: number | null
  /** The running turn's time without a connection: the Seat's clock leaves it out. */
  connectionGaps?: Turn['connectionGaps']
  /** What the Seat's record says it ran on and worked; absent where the desk kept none of its turns. */
  ran?: SeatRecord['ran']
  /** The time the Seat worked, from its record, while no turn of it runs; unknown stays null. */
  durationMs?: number | null
  cost: { unit: 'money' | 'turns'; value: number; estimated: boolean } | null
  /**
   * A replacement took this seat's card after it stopped (carry-on closes the
   * old seat with `limit`): it is finished here, and its conversation stays readable.
   */
  moved?: true
}

export interface NeedsYouItem {
  kind: 'card' | 'question' | 'approval'
  seat: string | null
  card: number | null
  summary: string
  since: number
  /** A person's step whose change moved past its review (`FlowRoundState.unreviewed`). */
  olderReview?: FlowUnreviewed
  /** The open request a question or an approval is, so an answer reaches that one and not another asked in the same instant. Absent on a card. */
  approval?: ApprovalId
  /** The conversation that owns the request; approval ids are only unique within that conversation. */
  sessionKey?: SessionKey
}

export interface RunStrip {
  /** Publication is shown only after this Run has been read, never inferred from execution. */
  findingRun?: FindingRunView | null
  publicationOn?: boolean
  needsYou?: boolean
  waitingEvidence?: boolean
  waitingFindings?: boolean
  checkoutAttention?: NonNullable<ReturnType<typeof checkoutWait>>
  run: string
  state: 'running' | 'settled' | 'stopped' | 'stalled'
  round: number | null
  role: string | null
  startedAt: number | null
  reviewRounds: { used: number; of: number } | null
  total: { money: number | null; turns: number | null }
}

/** One seat's already-held facts, grouped by its full runtime/session identity. */
export interface TeamOverviewSeat {
  readonly record: Pick<SeatRecord, 'id' | 'session' | 'role' | 'openedAt' | 'ran'> & { readonly closed?: SeatRecord['closed']; readonly checkout?: Pick<SeatRecord['checkout'], 'cwd'> }
  readonly name: string
  readonly runtime: { readonly capabilities: Pick<RuntimeCapabilities, 'metered'> } | null
  readonly session: Session | null
  readonly activity?: SeatActivity | null
  readonly unreadSince: number | null
  /** A paused delivery queue needs the person in this Seat’s conversation. */
  readonly paused?: boolean
  /**
   * The seat stopped and the desk asks the person where its work goes next
   * (an asked carry-on incident): why, in the words the window shows, and since when.
   */
  readonly stuck?: { readonly reason: string; readonly since: number } | null
  readonly approvals: readonly Approval[]
}

export interface TeamOverviewInput {
  pendingConsent?: readonly import('./run-attention.js').LiveFlowConsent[] | null
  readonly team: string
  readonly seats: readonly TeamOverviewSeat[]
  readonly cards: readonly Intent[]
  /** Cards of a Run a newer Run continues: readable, and nobody's work any more. */
  readonly leftBehind?: ReadonlySet<number>
  readonly run: { readonly execution: FlowExecution; readonly startedAt: number | null } | null
  readonly findingRun?: FindingRunView | null
  readonly publicationOn?: boolean
  readonly checkoutWaitSurface?: CheckoutWaitSurface
  readonly report: InsightReport | null
  /** Held channel signals in append order, including card lifecycle transitions. */
  readonly signals?: readonly TeamSignal[]
  /** Runtime facts, including historical Seats no longer in the window's roster. */
  readonly runtimeCapabilities?: ReadonlyMap<string, Pick<RuntimeCapabilities, 'metered'>>
  readonly toolSentences?: ReadonlyMap<string, string>
}

export interface DoingLine {
  readonly line: string | null
  /** When the displayed line changed, rather than when it was last read. */
  readonly at: number
}

export function doingLine(previous: DoingLine | null, next: string | null, now: number): DoingLine {
  if (previous && (previous.line === next || now - previous.at < 2500)) return previous
  return { line: next, at: now }
}

const observed = (metric: InsightMetric): number | null =>
  metric.coverage !== 'none' && metric.quality !== 'unknown' ? metric.value : null

const hasRate = (metric: InsightMetric): boolean =>
  metric.basis === 'listPrice' || metric.basis === 'vendorMetered' || metric.basis === 'mixed'

const estimated = (metric: InsightMetric): boolean =>
  metric.quality === 'estimate' || metric.quality === 'floor' || metric.coverage === 'partial' ||
  metric.basis === 'listPrice' || metric.basis === 'mixed'

const moneyOf = (metric: InsightMetric, metered: boolean | undefined): number | null =>
  metered === true && hasRate(metric) ? observed(metric) : null

/** Recorded usage belongs to a Seat even when its receipt kept no conversation to open. */
export const teamSeatCost = (input: Pick<TeamOverviewInput, 'team' | 'report'>, seat: string, metered: boolean | undefined): SeatRow['cost'] => {
  const amounts = input.report?.breakdowns.find((one) => one.dimension === 'seat')?.rows.find(
    (row) => row.seat === seat && row.goal === input.team,
  )?.amounts
  if (!amounts) return null
  const money = moneyOf(amounts.usd, metered)
  if (money !== null) {
    return { unit: 'money', value: money, estimated: estimated(amounts.usd) }
  }
  const turns = observed(amounts.turns)
  return turns === null ? null : { unit: 'turns', value: turns, estimated: estimated(amounts.turns) }
}

/** A file inside the seat's own folder is named from that folder: the start of the path is the same on every line. */
const fromFolder = (doing: SeatDoing, folder: string | null): SeatDoing => {
  if (!folder || doing.kind !== 'tool' || !doing.target || !within(doing.target, folder)) return doing
  const target = doing.target.slice(folder.replace(/\/+$/, '').length).replace(/^\/+/, '')
  return target ? { ...doing, target } : doing
}

/** Summarise the action with the shared structured derivation and wording. */
const doingWords = (doing: SeatDoing, folder: string | null, sentences: ReadonlyMap<string, string>): string =>
  doingSentence(fromFolder(doing, folder), sentences)

const approvalWords = (request: Approval): string => {
  switch (request.type) {
    case 'userInput': return request.questions.map((one) => one.question).join(' · ') || 'Answer a question'
    case 'elicitation': return request.message
    case 'permission': return request.summary
    case 'command': return 'Approve a command'
    case 'fileChange': return 'Approve file changes'
  }
}

/** The same Team-scoped usage applies whether or not it has a Run. */
export function teamTotals(input: TeamOverviewInput): RunStrip['total'] {
  const totals = input.report?.goal === input.team ? input.report.totals : null
  let money: number | null = null
  if (totals) {
    // Only one partition contributes. Report totals can include list prices
    // for subscription accounts, which are turns in the Overview.
    for (const row of input.report?.breakdowns.find((one) => one.dimension === 'seat')?.rows ?? []) {
      if (row.goal !== input.team || row.seat === null) continue
      const seat = input.seats.find((one) => one.record.id === row.seat)
      const runtime = row.session?.runtime ?? seat?.record.session.runtime ??
        input.report?.seats.find((one) => one.id === row.seat)?.session.runtime
      const capabilities = seat?.runtime?.capabilities ?? (runtime ? input.runtimeCapabilities?.get(runtime) : undefined)
      const value = moneyOf(row.amounts.usd, capabilities?.metered)
      if (value !== null) money = (money ?? 0) + value
    }
  }
  return { money, turns: totals ? observed(totals.turns) : null }
}

/** What says whose a card is: the seats, the board's signals in the order written, and the Run's own journal of openings. */
export interface CardOwnerFacts<Seat> {
  readonly seats: readonly Seat[]
  readonly signals?: readonly TeamSignal[] | undefined
  readonly operations?: FlowExecution['operations'] | undefined
}

/** The seat a card is with, while it is claimed and after its claim is cleared. */
export function cardOwner<Seat extends { readonly record: Pick<SeatRecord, 'id' | 'session'> }>(card: Intent, facts: CardOwnerFacts<Seat>): Seat | undefined {
  if (card.claim) return facts.seats.find((seat) =>
    seat.record.session.runtime === card.claim?.runtime && seat.record.session.sessionId === card.claim?.sessionId)
  if (card.state === 'done') {
    // Completion clears the claim, including on manual cards and earlier
    // Runs whose seat/card journal is not the current Run's. Metadata writes
    // and refused claims do not supersede the completing actor.
    const signal = [...(facts.signals ?? [])].reverse().find((one) =>
      one.intent === card.id && one.signal !== 'conflict')
    if (signal && signal.signal !== 'completed') return undefined
    const actor = signal?.by
    if (actor?.kind === 'agent') return facts.seats.find((seat) =>
      seat.record.session.runtime === actor.runtime && seat.record.session.sessionId === actor.sessionId)
  }
  if (card.state === 'blocked' && card.blockedBy === 'hand') {
    // Stop capture and other metadata writes advance updatedAt without
    // changing the block. Only a later lifecycle transition supersedes it;
    // a refused claim's conflict signal does not change card ownership.
    const signal = [...(facts.signals ?? [])].reverse().find((one) =>
      one.intent === card.id && one.signal !== 'conflict')
    if (signal && signal.signal !== 'blocked') return undefined
    const actor = signal?.by
    if (actor?.kind === 'agent') return facts.seats.find((seat) =>
      seat.record.session.runtime === actor.runtime && seat.record.session.sessionId === actor.sessionId)
  }
  // Blocking clears the claim. The run's explicit seat/card journal retains
  // attribution; round.seats is not zipped to cards (recovery can reorder it).
  const opening = [...(facts.operations ?? [])].reverse().find((operation) => operation.kind === 'seat' && operation.card === card.id && operation.seat !== null)
  return opening ? facts.seats.find((seat) => seat.record.id === opening.seat) : undefined
}

/** The seats whose current card was blocked by hand with a reason: each waits for the person, with no request open. */
export function seatsBlockedByHand<Seat extends { readonly record: Pick<SeatRecord, 'id' | 'session'> }>(cards: readonly Intent[], facts: CardOwnerFacts<Seat>): ReadonlySet<string> {
  const active = cards.filter((card) => card.state !== 'done' && card.state !== 'abandoned').sort((a, b) => a.id - b.id)
  return new Set(facts.seats.flatMap(({ record }) => {
    const card = active.find((one) => cardOwner(one, facts)?.record.id === record.id)
    return card?.state === 'blocked' && card.blockedBy === 'hand' && card.blockedReason?.trim() ? [String(record.id)] : []
  }))
}

/** What holds up the seat an open card is with, by the card: a seat whose work is in holds nothing up. `holds` is by seat. */
export function heldCards<Seat extends { readonly record: Pick<SeatRecord, 'id' | 'session'> }>(cards: readonly Intent[], facts: CardOwnerFacts<Seat>, holds: ReadonlyMap<string, string>): ReadonlyMap<number, string> {
  return new Map(cards.flatMap((card): [number, string][] => {
    if (!holds.size || card.state === 'done' || card.state === 'abandoned') return []
    const why = holds.get(String(cardOwner(card, facts)?.record.id))
    return why ? [[card.id, why]] : []
  }))
}

export function teamOverview(input: TeamOverviewInput): { run: RunStrip | null; needsYou: NeedsYouItem[]; seats: SeatRow[] } {
  const execution = input.run?.execution.goal === input.team ? input.run.execution : null
  const rounds = execution?.rounds ?? []
  const activeCards = input.cards.filter((card) => card.state !== 'done' && card.state !== 'abandoned' && !input.leftBehind?.has(card.id)).sort((a, b) => a.id - b.id)
  const ownerOf = (card: Intent): TeamOverviewSeat | undefined => cardOwner(card, { seats: input.seats, signals: input.signals, operations: execution?.operations })
  const pending = execution ? pendingFlowCards(execution, input.pendingConsent) : new Set<number>()
  const personRoles = new Set(execution?.document.flow.roles.filter((role) => role.kind === 'person').map((role) => role.id) ?? [])
  const personCards = activeCards.filter((card) => (execution?.state === 'running' || execution?.state === 'stalled') &&
    card.role && personRoles.has(card.role) && rounds.some((round) =>
      round.state !== 'closed' && round.role === card.role && round.cards.includes(card.id)) &&
    (card.state === 'open' || card.state === 'claimed' || (card.blockedBy === 'hand' && Boolean(card.blockedReason?.trim()))))
  const decisions = [...personCards, ...activeCards.filter(card => pending.has(card.id))]
  const needsYou: NeedsYouItem[] = decisions.map((card) => {
    // A person's step whose change moved past its review says so wherever it asks for them.
    const older = rounds.findLast((round) => round.state !== 'closed' && round.cards.includes(card.id))?.unreviewed
    return { kind: 'card', seat: ownerOf(card)?.record.id ?? null, card: card.id, summary: card.title, since: card.updatedAt,
      ...(older ? { olderReview: older } : {}) }
  })
  const sentences = input.toolSentences ?? new Map<string, string>()
  const seats: SeatRow[] = input.seats.map((seat) => {
    const card = activeCards.find((one) => ownerOf(one)?.record.id === seat.record.id) ?? null
    const session = seat.session?.runtime === seat.record.session.runtime && seat.session.id === seat.record.session.sessionId ? seat.session : null
    const activity = session ? null : seat.activity
    const turn = session ? currentTurn(session) : undefined
    const waits: NeedsYouItem[] = seat.approvals.filter((request) => request.sessionId === seat.record.session.sessionId).map((request) => ({
      kind: request.type === 'userInput' || request.type === 'elicitation' ? 'question' : 'approval',
      seat: seat.record.id, card: card?.id ?? null, summary: approvalWords(request), since: request.requestedAt,
      approval: request.id, sessionKey: sessionKey(seat.record.session.runtime, seat.record.session.sessionId),
    }))
    needsYou.push(...waits)
    waits.push(...needsYou.filter((one) => one.kind === 'card' && one.seat === seat.record.id))
    waits.sort((a, b) => a.since - b.since)
    const waiting = waits[0]
    const blocked = card?.state === 'blocked' && card.blockedBy === 'hand' && card.blockedReason?.trim() ? card : null
    const busy = session ? isBusy(session) : activity?.state === 'working'
    const moved = seat.record.closed?.why === 'limit'
    const stuck = moved ? null : seat.stuck ?? null
    const held = input.cards.filter(one => ownerOf(one)?.record.id === seat.record.id)
    // Its cards answered, and either its Run ended or the turn still going is the one that answered the last of
    // them: the turn's last words are not work, so the seat does not say Working while the board, the Run and
    // Chat already say its card is done (UX round 12-15: the roster lagged the board by many seconds, per seat).
    // A turn that began after its last answer is new work, a person's message say, and still says Working.
    const lastAnswer = Math.max(...held.map(one => one.updatedAt))
    const turnStart = session ? turn?.startedAt : activity?.since
    const answered = !card && held.length > 0 && held.every(one => one.state === 'done') && (
      execution !== null && execution.state !== 'running' || typeof turnStart === 'number' && turnStart <= lastAnswer)
    const state: SeatState = moved ? 'idle' : waiting || blocked || seat.paused || stuck ? 'needs-you'
      : seat.unreadSince !== null ? 'unread'
        : (busy && !answered) || (card?.state === 'claimed' && !execution?.intake?.heldFor) ? 'working' : 'idle'
    const round = [...rounds].reverse().find((one) => card ? one.cards.includes(card.id) : one.seats.includes(seat.record.id))
    const dependencies = card?.blockedBy === 'graph' ? card.dependsOn.filter((id) => {
      const dependency = input.cards.find((one) => one.id === id)
      // The board treats trimmed rows as settled, but dropping a dependency
      // does not finish it (Team#unblock uses exactly this rule).
      return dependency !== undefined && dependency.state !== 'done'
    }) : []
    const latest = session ? inFlightItem(session) : undefined
    const folder = session?.cwd ?? seat.record.checkout?.cwd ?? null
    const done = moved || (state === 'idle' && held.length > 0 && held.every(one => one.state === 'done'))
    // The record's, never the loaded conversation's: the same with the chat open, put down or gone.
    const ran = seat.record.ran
    const durationMs = ran?.runningSince === undefined ? seatWorkedMs(ran, 0) : null
    const gaps = turn?.status === 'inProgress' ? turn.connectionGaps : undefined

    return {
      done, durationMs, ...(ran ? { ran } : {}), ...(moved ? { moved: true as const } : {}), ...(gaps ? { connectionGaps: gaps } : {}),
      seat: seat.record.id, name: seat.name, role: card?.role ?? round?.role ?? seat.record.role,
      card: card ? { id: card.id, title: card.title + (dependencies.length ? ` · after ${dependencies.map((id) => `#${id}`).join(', ')}` : '') } : null,
      round: round?.n ?? null, state, reason: blocked?.blockedReason ?? waiting?.summary ?? (seat.paused ? QUEUE_PAUSED : stuck?.reason ?? null),
      doing: latest ? doingWords(seatDoing(latest), folder, sentences) : activity?.doing?.kind === 'tool' ? doingWords(activity.doing, folder, sentences) : null,
      since: state === 'needs-you' ? waiting?.since ?? blocked?.updatedAt ?? stuck?.since ?? null
        : state === 'unread' ? seat.unreadSince
          : state === 'working' ? busy ? turn?.startedAt ?? activity?.since ?? card?.claim?.at ?? null : card?.claim?.at ?? null
            : card?.state === 'blocked' ? card.updatedAt : turn?.completedAt ?? seat.record.openedAt,
      cost: teamSeatCost(input, seat.record.id, (seat.runtime?.capabilities ?? input.runtimeCapabilities?.get(seat.record.session.runtime))?.metered),
    }
  })
  const precedence: Readonly<Record<SeatState, number>> = { 'needs-you': 0, unread: 1, working: 2, idle: 3 }
  seats.sort((a, b) => precedence[a.state] - precedence[b.state] || (a.card?.id ?? Infinity) - (b.card?.id ?? Infinity))
  needsYou.sort((a, b) => a.since - b.since || (a.card ?? Infinity) - (b.card ?? Infinity))
  const lastRound = rounds.at(-1)
  const total = teamTotals(input)
  const findingRun = input.findingRun?.run === execution?.id && input.findingRun?.goal === input.team ? input.findingRun : null
  const reviewNeedsYou = findingRun && (findingRun.publication === 'partial' || findingRun.publication === 'uncertain'
    || (findingRun.publication === 'local' && findingRun.boundPr !== null && input.publicationOn !== false
      && findingRun.rounds.some(round => round.state !== 'none')))
  const checkout = checkoutWait(execution, input.checkoutWaitSurface)
  const run: RunStrip | null = execution && input.run ? {
    run: execution.id, state: execution.state, round: lastRound?.n ?? null, role: lastRound?.role ?? null,
    startedAt: input.run.startedAt,
    waitingEvidence: waitingForEvidence(execution),
    waitingFindings: waitingForFindings(execution),
    ...(checkout ? { checkoutAttention: checkout } : {}),
    needsYou: pending.size > 0 || runNeedsAttention(execution, Boolean(reviewNeedsYou)),
    ...(findingRun ? { findingRun, publicationOn: input.publicationOn !== false } : {}),
    reviewRounds: execution.findings ? {
      used: automaticRoundsClosed(execution.findings.closedRounds, execution.rounds),
      of: recordedRoundLimit(execution)!,
    } : null,
    total,
  } : null
  return { run, needsYou, seats }
}

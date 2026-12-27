import type { BoardEvidence, CardEvidence, EvidenceView } from './evidence.js'
import type { FlowRole, FlowRun } from './flow.js'
import type { FlowExecution, FlowPolicyRole } from './flow-policy.js'
import type { Intent } from './team.js'

import { isPersonReviewStep } from './flow-policy.js'
import { checkPassed, ciVerdict, isCurrent } from './evidence-status.js'

export type FactColumn = 'todo' | 'working' | 'needs' | 'review' | 'ready' | 'done' | 'aside'

export const FACT_COLUMNS: readonly { readonly id: FactColumn; readonly title: string }[] = [
  { id: 'todo', title: 'To do' },
  { id: 'working', title: 'Working' },
  { id: 'needs', title: 'Needs you' },
  { id: 'review', title: 'In review' },
  { id: 'ready', title: 'Ready' },
  { id: 'done', title: 'Done' },
  { id: 'aside', title: 'Set aside' },
]

export interface Placement {
  readonly column: FactColumn
  readonly why: string | null
}

export interface PlaceInput {
  readonly intent: Intent
  readonly evidence: CardEvidence | undefined
  readonly stranded: boolean
  readonly holderWaits: boolean
  readonly forPerson: boolean
  /**
   * The run that addressed this card to its person is still asking
   * (`FlowStep.live`) — `running` or `stalled`, never `settled` or
   * `stopped`. An unanswered card (`open` or `claimed`) is only the
   * person's own step while this holds; a finished (`done`) card keeps its
   * role whatever this is, since nothing further can undo an answer already
   * given.
   */
  readonly live: boolean
  /**
   * The run that opened this card has stopped for its person
   * (`FlowStep.stopped`): nothing moves the card on until they act, so it is
   * theirs — drawn in Needs you, as the Goal's own header already reads it.
   */
  readonly runStopped: boolean
  readonly flowStep?: FlowStep | null
}

export const flowRoleOf = (intent: Intent, run: FlowRun | undefined): FlowRole | null => {
  if (!intent.role || !run) return null
  if (!run.rounds.some((round) => round.intents.includes(intent.id))) return null
  return run.flow.roles.find((one) => one.id === intent.role) ?? null
}

/** What a card is to the flow that opened it: whose step, and the words that step may answer. */
export interface FlowStep {
  readonly kind: FlowPolicyRole['kind']
  readonly outcomes: readonly string[]
  /** Whether the run that opened it is stopped for a person (`stalled`), rather than running. */
  readonly stopped: boolean
  /**
   * Whether the run that opened this card is still asking anything of
   * anyone — `running` or `stalled` — as opposed to `settled` or `stopped`
   * for good. See `PlaceInput.live`.
   */
  readonly live: boolean
  /** Present only when this person's answer is also required to write a review fact. */
  readonly review?: true
  /** Outcome that requires a fresh observation of an unchanged attempt. */
  readonly unchanged?: string
  /** The run whose review candidates or check retry this card may choose. */
  readonly run?: string
  /** A completed agent/check obligation; its facts remain readable history. */
  readonly fulfilled?: true
  /** The Run reached its ending, so an answered card is finished work. */
  readonly finished?: true
  /**
   * The outcome this card answered is the one no rule of its ended Run
   * routes: the Run stopped on it for its person, so the card is theirs to
   * decide, not Ready. Holds the word it answered.
   */
  readonly unrouted?: string
  /** A newer Run continues the one that opened this card: it is history, and asks for nothing. */
  readonly continued?: true
}

/** Whether a newer Run took over from this one: its cards stay readable, and nothing waits on them any more. */
const continuedBy = (execution: Pick<FlowExecution, 'id'>, executions: readonly Pick<FlowExecution, 'continues'>[]): boolean =>
  executions.some((other) => Boolean(other.continues) && other.continues === execution.id)

/**
 * The cards of every Run that a newer Run continues. They ask for nothing and keep nothing working. One that the newer
 * Run took over is that Run's own card, not history.
 */
export const cardsLeftBehind = (executions: readonly Pick<FlowExecution, 'id' | 'continues' | 'rounds'>[]): ReadonlySet<number> => {
  const cardsOf = (runs: typeof executions) => runs.flatMap((one) => one.rounds.flatMap((round) => round.cards))
  const kept = new Set(cardsOf(executions.filter((one) => !continuedBy(one, executions))))
  return new Set(cardsOf(executions.filter((one) => continuedBy(one, executions))).filter((card) => !kept.has(card)))
}

/** A Team's cards without the unfinished ones an earlier Run left behind: what there is to do, and what was done. */
export const cardsInPlay = <C extends Pick<Intent, 'id' | 'state'>>(cards: readonly C[], executions: Parameters<typeof cardsLeftBehind>[0]): readonly C[] => {
  const left = cardsLeftBehind(executions)
  return left.size === 0 ? cards : cards.filter((card) => card.state === 'done' || !left.has(card.id))
}

/** The Run whose step a card is: the one that goes on, where a newer Run took the card over from the one it continues. */
export const runOfCard = (intent: Pick<Intent, 'id' | 'role'>, executions: readonly FlowExecution[]): FlowExecution | undefined => {
  const runs = executions.filter((one) => one.rounds.some((round) => round.role === intent.role && round.cards.includes(intent.id)))
  return runs.find((one) => !continuedBy(one, executions)) ?? runs[0]
}

/**
 * The person's own answer is what ended this Run: no rule follows the word
 * they gave on a person's step ("disagree" on a plan). That is a decision
 * already made — the Run stopped where they stopped it — not a question still
 * waiting on them, so neither the card, the Team nor the Run reads it as
 * Needs you. An agent's answer no rule routes is still the person's to decide.
 */
export const endedOnPersonAnswer = (execution: Pick<FlowExecution, 'end' | 'rounds' | 'document'>): boolean => {
  const end = execution.end
  // A record read back from an older desk may carry no document; it says nothing about who answered.
  if (end?.kind !== 'unrouted' || execution.document?.format !== 'agents') return false
  const role = execution.rounds.find((round) => round.cards.includes(end.card))?.role
  return execution.document.flow.roles.some((one) => one.id === role && one.kind === 'person')
}

/**
 * The step a flow addressed this card to — an old-format run on a room, or a
 * run on a Goal — only when one of that run's own rounds opened it. A
 * person's step is answered with its declared words; a card no run opened is
 * none. The board and the Goal's own activity both read this, so a card that
 * needs its person is drawn and counted the same way.
 *
 * A round's card keeps its role for as long as the Goal does, whatever the
 * run that opened it is doing now: `running`, `stalled`, `settled` or
 * `stopped` are all read the same way here, and `kind`/`outcomes`/`stopped`
 * never depend on which. A flow settling is the ordinary way one ends, and
 * settling must not erase which of its cards was the person's own decision
 * — otherwise the very card that just finished it falls back to being read
 * as an unchecked diff (`placeCard`'s `settled` evidence path, which has no
 * fact for "a person answered this") and lands back in Needs you for good
 * (#1022).
 *
 * `live` is the other half: a card nobody has answered yet (`open` or
 * `claimed`) is only the person's *open* step while the run that opened it
 * is still asking — `running` or `stalled`. Once it `settled` or `stopped`,
 * nothing is asking any more, so an unanswered card is no longer theirs to
 * answer and answering it would do nothing; a `done` card is unaffected,
 * since it already carries the answer it was given.
 *
 * A Run that a newer Run continues asks for nothing either, though it stays
 * `stalled` for good: the newer one has its own cards for the same work.
 */
export const flowStepOf = (
  intent: Intent,
  run: FlowRun | undefined,
  executions: readonly FlowExecution[],
): FlowStep | null => {
  const legacy = flowRoleOf(intent, run)
  if (legacy) {
    return {
      kind: legacy.kind,
      outcomes: legacy.outcomes,
      stopped: run?.state === 'stalled',
      live: run?.state === 'running' || run?.state === 'stalled',
    }
  }
  if (!intent.role) return null
  const execution = runOfCard(intent, executions.filter((one) => one.document.format === 'agents'))
  if (execution?.document.format === 'agents') {
    const role = execution.document.flow.roles.find((one) => one.id === intent.role)
    if (!role) return null
    const continued = continuedBy(execution, executions)
    return {
      kind: role.kind,
      outcomes: role.kind === 'person' ? role.outcomes : [],
      stopped: !continued && execution.state === 'stalled',
      ...(continued ? { continued: true as const } : {}),
      ...(role.kind === 'check' ? { run: execution.id } : {}),
      live: !continued && (execution.state === 'running' || execution.state === 'stalled'),
      ...(intent.state === 'done' && role.kind !== 'person' ? { fulfilled: true as const } : {}),
      ...(intent.state === 'done' && execution.state === 'settled' && (!execution.end || execution.end.kind === 'complete' || endedOnPersonAnswer(execution))
        ? { finished: true as const } : {}),
      // Only while that Run is the Goal's latest: a Run again answers it.
      ...(execution.state !== 'running' && execution.end?.kind === 'unrouted' && execution.end.card === intent.id && !endedOnPersonAnswer(execution) &&
        !executions.some((other) => other.goal === execution.goal && other.id !== execution.id && (other.startedAt ?? 0) > (execution.startedAt ?? 0))
        ? { unrouted: execution.end.outcome } : {}),
      ...(role.kind === 'person' && role.unchanged ? { unchanged: role.unchanged, run: execution.id } : {}),
      ...(role.kind === 'person' && isPersonReviewStep(execution.document.flow, role.id)
        ? { review: true as const, run: execution.id }
        : {}),
    }
  }
  return null
}

const subjectOf = (view: EvidenceView): string | null => {
  const fact = view.record.fact
  switch (fact.kind) {
    case 'check':
      return fact.name
    case 'ci':
      return 'CI'
    case 'pr':
      return `PR #${fact.number}`
    default:
      return null
  }
}

const notCurrent = (view: EvidenceView): string | null => {
  const subject = subjectOf(view)
  if (subject === null || isCurrent(view.freshness)) return null
  return view.freshness.state === 'unknown' ? `${subject} unknown` : `${subject} out of date`
}

/** Check facts follow a recorded dependency only at the writer's exact revision and checkout. */
export const evidenceForCard = (intent: Intent, intents: readonly Intent[], evidence: BoardEvidence | null | undefined,
  run: FlowRun | undefined, executions: readonly FlowExecution[]): CardEvidence | undefined => {
  const own = evidence?.cards.find(one => one.card === intent.id)
  const diff = own?.facts.find(one => one.record.fact.kind === 'diff')?.record
  if (!diff || diff.fact.kind !== 'diff' || !diff.checkout) return own
  const { to } = diff.fact
  const checkout = diff.checkout
  const facts = [...(own?.facts ?? [])]
  const retries = new Map<EvidenceView, CardEvidence['running'][number]>()
  for (const check of intents) {
    if (!check.dependsOn.includes(intent.id) || flowStepOf(check, run, executions)?.kind !== 'check') continue
    const source = evidence?.cards.find(one => one.card === check.id)
    for (const view of source?.facts ?? []) {
      const record = view.record
      if (record.fact.kind !== 'check' || record.restored || record.fact.advisory || record.fact.at !== diff.fact.to ||
        record.checkout?.cwd !== diff.checkout.cwd || record.checkout.branch !== diff.checkout.branch) continue
      const name = record.fact.name
      const retry = source?.running.find(one => one.name === name && one.target && one.target.at === to &&
        one.target.cwd === checkout.cwd && one.target.branch === checkout.branch)
      if (retry) retries.set(view, retry)
      const previous = facts.findIndex(one => one.record.fact.kind === 'check' && one.record.fact.name === name)
      if (previous < 0) facts.push(view)
      else if (facts[previous]!.record.observedAt < record.observedAt) facts[previous] = view
    }
  }
  const running = [...(own?.running ?? [])]
  for (const fact of facts) {
    const retry = retries.get(fact)
    if (retry && !running.some(one => one.name === retry.name)) running.push(retry)
  }
  return { card: intent.id, facts, running }
}

const settled = (evidence: CardEvidence | undefined, step?: FlowStep | null): Placement => {
  const facts = evidence?.facts ?? []
  const current = facts.filter((view) => isCurrent(view.freshness))
  for (const view of current) {
    const fact = view.record.fact
    if (fact.kind === 'check' && !checkPassed(fact)) return { column: 'needs', why: `${fact.name} failed` }
    if (fact.kind === 'ci' && ciVerdict(fact.checks) === 'failed') return { column: 'needs', why: 'CI failed' }
    if (fact.kind === 'ci' && ciVerdict(fact.checks) === 'cancelled') return { column: 'needs', why: 'CI cancelled' }
    if (fact.kind === 'pr' && fact.state === 'closed') return { column: 'needs', why: `PR #${fact.number} closed` }
  }
  for (const view of current) {
    const fact = view.record.fact
    if (fact.kind === 'pr' && fact.state === 'merged') return { column: 'ready', why: null }
    if (fact.kind === 'check' && checkPassed(fact)) return { column: 'ready', why: null }
    if (fact.kind === 'ci' && ciVerdict(fact.checks) === 'passed') return { column: 'ready', why: null }
  }
  const running = evidence?.running[0]
  if (running) return { column: 'review', why: `${running.name} running` }
  for (const view of current) {
    const fact = view.record.fact
    if (fact.kind === 'ci' && ciVerdict(fact.checks) === 'running') return { column: 'review', why: 'CI running' }
    if (!step?.fulfilled && fact.kind === 'pr' && fact.state === 'open') return { column: 'review', why: `PR #${fact.number} open` }
  }
  if (step?.fulfilled) return { column: 'ready', why: null }
  for (const view of facts) {
    const why = notCurrent(view)
    if (why !== null) return { column: 'needs', why }
  }
  return { column: 'needs', why: 'nothing checked' }
}

export const placeCard = ({ intent, evidence, stranded, holderWaits, forPerson, live, runStopped, flowStep }: PlaceInput): Placement => {
  if (flowStep?.finished && intent.state === 'done') return { column: 'done', why: null }
  // The newer Run answers for this work: what finished here stays Ready, and nothing else asks for anything.
  if (flowStep?.continued && intent.state !== 'abandoned') {
    const ready = intent.state === 'done' && (forPerson || settled(evidence, flowStep).column === 'ready')
    return ready ? { column: 'ready', why: null } : { column: 'aside', why: 'left by an earlier Run' }
  }
  switch (intent.state) {
    case 'abandoned':
      return { column: 'aside', why: null }
    case 'blocked':
      return intent.blockedBy === 'hand' ? { column: 'needs', why: 'stopped' } : { column: 'todo', why: null }
    case 'open':
      // Unanswered: it is the person's step only while the run that opened
      // it is still live. A settled or stopped run is asking nothing more.
      if (forPerson && live) return { column: 'needs', why: 'needs your answer' }
      // Flow check cards stay open while the host runs their automatic check.
      // The running evidence makes this work already in progress, not To do.
      if (flowStep?.kind === 'check' && evidence?.running.length) return { column: 'working', why: null }
      return runStopped ? { column: 'needs', why: 'run stopped' } : { column: 'todo', why: null }
    case 'claimed':
      // Also unanswered: same `live` requirement, though nothing here reads
      // `forPerson` directly — a claimed card falls through to the same
      // stranded/holderWaits/runStopped reading whether or not it is a
      // person's step.
      if (stranded) return { column: 'needs', why: null }
      if (holderWaits) return { column: 'needs', why: 'waiting on you' }
      if (runStopped) return { column: 'needs', why: 'run stopped' }
      return { column: 'working', why: null }
    case 'done':
      /*
       * A flow's person step is answered with its own outcome, never with
       * evidence — a reviewer's "approve" has no check or PR to point at, and
       * `settled` reading that as "nothing checked" would put a finished
       * card back in Needs you, exactly where its still-unfinished siblings
       * belong. `forPerson` is the same signal `open` and `claimed` read,
       * but unlike them this does not also require `live`: a `done` card's
       * state is the last word on it whatever the run that opened it is
       * doing now — running, stalled, settled or gone (#1022) — which is why
       * this checks it before, and instead of, `settled`.
       */
      // The card its Run stopped on: nothing follows its answer until the person decides (one story with the Run).
      if (flowStep?.unrouted !== undefined) return { column: 'needs', why: `answered ${flowStep.unrouted}; no step follows` }
      if (forPerson) return { column: 'ready', why: null }
      return settled(evidence, flowStep)
  }
}

import { hostOutcomeWords, pendingFlowCards, shownOutcome, type LiveFlowConsent } from '@harnessdesk/client/views'
import { sentBackCard, stepsWaitingAgain, type FlowExecution, type Intent, type Session, type SessionKey } from '@harnessdesk/protocol'
import type { FlowModel, FlowOverlay, FlowRuleRun, FlowStepRun, FlowStepState } from './flow-view'
export type { FlowOverlay, FlowRuleRun, FlowStepRun, FlowStepState } from './flow-view'
import { currentRunEnd, runCardTiming, type RunTimelineRow } from './run-timeline'

/** The part of flow/check/attempts the drawing reads. Only recorded results can be counted. */
export interface OverlayCheckHistory {
  readonly attempts: readonly { readonly id: string; readonly at: number }[]
  readonly complete: boolean
}
export interface FlowOverlayInput {
  readonly execution: Pick<FlowExecution, 'rounds' | 'operations' | 'state' | 'steps' | 'currentEndedAt' | 'intake' | 'document'> & Partial<Pick<FlowExecution, 'id'>>
  readonly continued?: boolean
  /** One round as the record has it: what a later send-back did to its step is not said of it. */
  readonly record?: boolean
  readonly pendingConsent?: readonly LiveFlowConsent[] | null
  readonly sessions?: ReadonlyMap<SessionKey, Session>
  readonly model: FlowModel
  readonly cards: readonly Intent[]
  readonly attempts?: ReadonlyMap<number, OverlayCheckHistory>
  readonly waitingSeats?: ReadonlySet<string>
}

/** The Run's recorded journey, never a prediction from the current answers. */
export const flowOverlay = ({ execution, continued, record, model, cards, attempts, sessions, pendingConsent, waitingSeats }: FlowOverlayInput): FlowOverlay => {
  const pending = pendingFlowCards(execution, pendingConsent)
  const ended = continued || execution.state === 'settled' || execution.state === 'stopped'
  const rounds = [...execution.rounds].sort((a, b) => a.n - b.n)
  const byCard = new Map(cards.map(card => [card.id, card]))
  const again = continued || record ? new Set<string>() : stepsWaitingAgain(execution, cards)
  const checkOperations = execution.operations.filter(one => one.kind === 'check')
  const hasActiveCard = (id: number): boolean => {
    const card = byCard.get(id)
    return card !== undefined && card.state !== 'done' && card.state !== 'abandoned'
  }
  const steps = new Map<string, FlowStepRun>()
  for (const step of model.steps) {
    const visits = rounds.filter(round => round.role === step.id)
    const latest = visits.at(-1)
    const retry = step.kind === 'check' ? [...visits].reverse().find(round => checkOperations.some(one => one.state === 'started'
      && one.card !== null && round.cards.includes(one.card) && hasActiveCard(one.card))) : undefined
    // Sent back, and not opened again: it stands as a step the Run has not reached. A check being run again is at work.
    if (again.has(step.id) && !retry) {
      steps.set(step.id, { state: 'future', runs: 0, durationMs: null, since: null, line: null, seats: [] })
      continue
    }
    if (step.kind === 'job' || step.kind === 'consent') {
      const events = execution.steps?.filter(event => latest?.cards.includes(event.card) && event.role === step.id)
      const terminal = events?.reverse().find(event => event.phase === 'terminal')
      steps.set(step.id, { seats: [], runs: visits.length, durationMs: null, since: null,
        state: !latest ? 'future' : terminal ? (terminal.output.outcome === 'yes' || terminal.output.outcome === 'succeeded' ? 'done' : 'stopped')
          : ended ? 'stopped' : latest.cards.some(id => pending.has(id)) ? 'waiting' : execution.state === 'stalled' ? 'blocked' : 'working',
        line: terminal ? hostOutcomeWords(terminal.output) : null })
      continue
    }
    const current = retry ?? latest
    const held = current?.cards.map(id => byCard.get(id)) ?? []
    const answered = held.length > 0 && held.every(card => card?.state === 'done' || card?.state === 'abandoned')
    // A stop gives up the cards nobody answered: that step was cut short, not done.
    const givenUp = execution.state === 'stopped' && held.length > 0 && held.every(card => card?.state === 'abandoned')
    const timingOf = (card: Intent) => runCardTiming(execution, card, step.kind === 'check'
      ? checkOperations.some(one => one.card === card.id && one.state === 'started') && hasActiveCard(card.id)
      : card.state === 'claimed', card.claim?.at ?? card.createdAt, sessions, step.kind === 'agent')
    const timing = held.flatMap(card => card ? [timingOf(card)] : [])
    const stopped = timing.some(one => one.stoppedWork)
    const stopping = timing.some(one => one.status === 'Stopping')
    const paused = timing.some(one => one.status === 'Paused') && !timing.some(one => one.working)
    // Stop closes rounds without finishing their cards. A person can also
    // answer before the host advances or finishes waiting for evidence.
    const unfinished = current !== undefined && (stopped || timing.some(one => one.working) || (ended ? !answered : current.state !== 'closed' && !answered))
    const personWaiting = step.kind === 'person' && held.some(card => card && (card.state === 'open' || card.state === 'claimed'
      || (card.blockedBy === 'hand' && Boolean(card.blockedReason?.trim()))))
    const approvalWaiting = step.kind === 'agent' && current?.state === 'running'
      && (execution.state === 'running' || execution.state === 'stalled')
      && current.seats.some(seat => waitingSeats?.has(seat) === true)
    const state: FlowStepState = !latest ? 'future' : stopped ? stopping ? 'stopping' : 'stopped' : ended ? unfinished || givenUp ? 'stopped' : 'done'
      : current?.state === 'waiting-evidence' ? 'blocked' : !unfinished ? 'done'
      : approvalWaiting ? 'waiting' : paused ? 'paused' : step.kind === 'person' ? personWaiting ? 'waiting' : 'blocked'
      : execution.state === 'stalled' ? 'blocked' : 'working'
    const durations = visits.filter(round => round !== retry && (round.state === 'closed' || round === current && (answered || stopped || ended && unfinished))).map(round => {
      const held = round.cards.map(id => byCard.get(id))
      const unconfirmed = step.kind === 'check' && checkOperations.some(one => (one.state === 'started' || one.state === 'uncertain')
        && one.card !== null && round.cards.includes(one.card))
      if (unconfirmed) return null
      const ends = held.flatMap(card => card ? [timingOf(card).until] : [])
      // An open, unfinished step has no claim; its recorded Run ending still bounds its lifetime.
      const until = ends.length && ends.every(one => one !== null) ? Math.max(...ends as number[])
        : round === current && unfinished ? currentRunEnd(execution) : null
      return held.length && held.every(Boolean) && until !== null
        ? Math.max(0, until - Math.min(...held.map(card => timingOf(card!).since!))) : null
    })
    const liveCards = unfinished ? current!.cards.map(id => byCard.get(id)) : []
    // A closed card's creation time is not the start of its later retry. The
    // overwritten operation keeps no retry timestamp, so that time is unknown.
    const since = ended || stopped || state === 'paused' || retry?.state === 'closed' ? null : liveCards.length && liveCards.every(Boolean) ? Math.min(...liveCards.map(card => timingOf(card!).since!)) : null
    const answers = latest?.cards.flatMap(id => {
      const card = byCard.get(id)
      // In the record, the round that sent the work back says so: its card was set aside, with no outcome.
      const answer = card && (record && step.kind === 'person' && sentBackCard(card) ? card.note : shownOutcome(card, step.kind === 'person'))
      return answer ? [answer] : []
    }) ?? []
    let runs: number | null = visits.length
    if (step.kind === 'check' && visits.length) {
      runs = 0
      for (const round of visits) {
        for (const id of round.cards) {
          const history = attempts?.get(id)
          if (!history?.complete) { runs = null; break }
          runs += history.attempts.length
        }
        if (runs === null) break
      }
      if (!visits.every(round => round.cards.length > 0)) runs = null
    }
    steps.set(step.id, {
      state, runs, since,
      durationMs: visits.length === 0 || durations.some(one => one === null) || (unfinished && since === null && (retry !== undefined || !(ended || stopped)))
        ? null : durations.reduce<number>((sum, one) => sum + (one ?? 0), 0),
      line: state === 'waiting' ? step.line : answered && answers.length ? [...new Set(answers)].join(' · ') : null,
      seats: current?.seats ?? [],
      ...(step.kind === 'person' && !ended && !record && current?.state !== 'closed' && current?.unreviewed
        && (state === 'waiting' || state === 'blocked') ? { olderReview: current.unreviewed } : {}),
      ...(step.kind === 'agent' && held.length > 1 ? { answers: { done: held.filter(card => card?.state === 'done' || card?.state === 'abandoned').length, total: held.length } } : {}),
    })
  }
  const rules = new Map<string, FlowRuleRun>(model.rules.map(rule => [rule.id, { count: 0, current: false }]))
  for (const round of rounds) {
    const previous = rounds.find(one => one.n === round.n - 1)
    if (!previous) continue
    // Compare the complete host key. Role and rule ids can themselves contain colons.
    const rule = model.rules.find(rule => rule.on === previous.role && rule.to === round.role && round.cause === `after:${previous.n}:${rule.id}`)
    if (!rule) continue // Seed, intake or an externally opened round has no recorded rule.
    const prior = rules.get(rule.id)!
    const state = steps.get(round.role)?.state
    rules.set(rule.id, { count: prior.count + 1, current: round === rounds.at(-1) && (state === 'working' || state === 'waiting') })
  }
  return { steps, rules }
}

export const stepForRow = (execution: Pick<FlowExecution, 'rounds'>, rows: readonly RunTimelineRow[], id: string | null): string | null => {
  const row = rows.find(row => row.id === id)
  return execution.rounds.find(round => round.n === row?.round)?.role ?? null
}
export const rowsForStep = (execution: Pick<FlowExecution, 'rounds'>, rows: readonly RunTimelineRow[], step: string | null): readonly string[] => {
  const rounds = new Set(execution.rounds.filter(round => round.role === step).map(round => round.n))
  return rows.filter(row => row.round !== null && rounds.has(row.round)).map(row => row.id)
}

/** A step stays selected as its cards arrive. A newer bare round leaves the last recorded card in view. */
export const shownRow = (execution: FlowExecution, rows: readonly RunTimelineRow[], selectedRow: string | null): RunTimelineRow | undefined => {
  const exact = rows.find(row => row.id === selectedRow)
  if (exact || !selectedRow?.startsWith('step:')) return exact
  const step = selectedRow.slice(5)
  if (!execution.document.flow.roles.some(role => role.id === step)) return
  const rounds = execution.rounds.filter(round => round.role === step).sort((a, b) => b.n - a.n)
  for (const round of rounds) {
    const recorded = rows.find(row => row.round === round.n && ['card', 'check', 'person', 'job', 'consent'].includes(row.kind))
    if (recorded) return recorded
  }
}

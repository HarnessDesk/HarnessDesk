import type { FlowExecution, LeadWorkerCompletion, TeamState } from '@harnessdesk/protocol'

/** Only current worker-finished cards of this run qualify. A reopened card or a hand finish issues no notice. */
export const leadWorkerCompletions = (run: Pick<FlowExecution, 'goal' | 'id' | 'rounds' | 'state'>, board: TeamState): LeadWorkerCompletion[] => {
  if (run.goal !== board.id || (run.state !== 'running' && run.state !== 'settled')) return []
  const cards = new Map(board.intents.map(card => [card.id, card]))
  return run.rounds.flatMap(round => (round.cards ?? []).flatMap(id => {
    const card = cards.get(id)
    return card?.state === 'done' && card.workerCompletion
      ? [{ id: card.workerCompletion, run: run.id, round: round.n, card: id }] : []
  }))
}

/** Later rounds are causally downstream of earlier rounds. Keep only the current round's last notice per slot. */
export const leadCompletionSeen = (claimed: readonly LeadWorkerCompletion[], notice: LeadWorkerCompletion): boolean =>
  claimed.some(one => one.run === notice.run && (one.round > notice.round ||
    one.round === notice.round && one.card === notice.card && one.id === notice.id))

export const claimLeadCompletions = (claimed: readonly LeadWorkerCompletion[], notices: readonly LeadWorkerCompletion[]): LeadWorkerCompletion[] => {
  let next = [...claimed]
  for (const notice of notices) {
    if (leadCompletionSeen(next, notice)) throw new Error('lead-worker-completion-stale')
    next = next.filter(one => one.run !== notice.run || one.round === notice.round && one.card !== notice.card)
    next.push(notice)
  }
  return next
}

import { checkoutWait, pullRequestWait, endedOnPersonAnswer, isFindingsWait, type FlowExecution } from '@harnessdesk/protocol'

/** A retained wait stops needing attention once this Run ends or resumes routing. */
export const waitingForEvidence = (execution: FlowExecution): boolean =>
  execution.state === 'running' && execution.rounds.some(round => round.state === 'waiting-evidence')

/** Only the host's findings waits ask a person or reviewer to act. */
export const waitingForFindings = (execution: FlowExecution): boolean =>
  waitingForEvidence(execution) && isFindingsWait(execution.reason)

/** Overview and Timeline report the same execution and publication attention. */
export const runNeedsAttention = (execution: FlowExecution, publicationNeedsYou: boolean): boolean =>
  publicationNeedsYou || Boolean(checkoutWait(execution) ?? pullRequestWait(execution)) || waitingForFindings(execution) || execution.state === 'stalled' ||
  (execution.end?.kind === 'unrouted' && !endedOnPersonAnswer(execution)) || execution.end?.kind === 'budget'

export type LiveFlowConsent = Pick<import('@harnessdesk/protocol').PendingConsentView, 'id' | 'run' | 'role' | 'card'>

/** A saved question identifies the operation. Only a current host read can say it still needs an answer. */
export const pendingFlowCards = (execution: Pick<FlowExecution, 'state' | 'rounds' | 'steps'> & Partial<Pick<FlowExecution, 'id'>>,
  pending?: readonly LiveFlowConsent[] | null): ReadonlySet<number> => {
  const cards = new Set<number>()
  if (!execution.id || execution.state !== 'running' || !pending?.length || !execution.steps?.length) return cards
  const ended = new Set(execution.steps.filter(event => event.phase === 'terminal').map(event => event.operation))
  for (const row of pending) {
    if (row.run !== execution.id || !execution.rounds.some(round =>
      round.state !== 'closed' && round.role === row.role && round.cards.includes(row.card))) continue
    if (execution.steps.some(event => event.phase === 'started' && event.kind === 'consent' && event.run === row.run &&
      event.card === row.card && event.role === row.role && event.consentId === row.id && !ended.has(event.operation))) cards.add(row.card)
  }
  return cards
}

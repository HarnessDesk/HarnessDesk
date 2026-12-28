import type { BoardEvidence, FlowExecution, Intent } from '@harnessdesk/protocol'

import { comparisonMergeOf } from './answer-words.js'
export { comparisonMergeOf, encodeComparisonMerge, type ComparisonMergeReceipt } from './answer-words.js'

import { runTimeline } from './run-timeline.js'

/** Comparison outcomes from recorded picks and the person's completed merge, shared by the wrap form and receipt. */
export const comparisonResults = (execution: FlowExecution | null, cards: readonly Intent[], evidence?: BoardEvidence) => {
  const rows = execution ? runTimeline({ execution, cards, evidence }).rows : []
  const attempts = rows.filter(row => row.kind === 'card' && row.attempt !== null)
  const merged = new Set<number>()
  const notKept = new Set(attempts.flatMap(row => row.keep === 'not-kept' && row.card !== null ? [row.card] : []))
  const receipt = execution ? comparisonMergeOf(execution.id, cards.filter(intent =>
    rows.some(row => row.kind === 'person' && row.card === intent.id))) : null
  const mergedAttempt = receipt ? attempts.find(row => row.card === receipt.card) : null
  const approved = receipt?.already ? mergedAttempt?.card ?? null : null
  // The person's verified merge settles this comparison, even after a different referee pick.
  if (mergedAttempt) for (const attempt of attempts.filter(row => row.round === mergedAttempt.round)) {
    if (attempt.card === null) continue
    if (attempt.card === mergedAttempt.card) {
      if (approved === null) merged.add(attempt.card)
      notKept.delete(attempt.card)
    }
    else notKept.add(attempt.card)
  }
  return { rows, attempts, merged, approved, notKept }
}

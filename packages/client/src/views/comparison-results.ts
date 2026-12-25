import type { BoardEvidence, FlowExecution, Intent } from '@harnessdesk/protocol'

import { runTimeline } from './run-timeline.js'

/** Kept in the existing person step's handoff after Git reports a conflict-free merge. */
export interface ComparisonMergeReceipt {
  readonly version: 1
  readonly run: string
  readonly card: number
  readonly revision: string
  readonly commit: string
  readonly branch: string
  readonly at: number
  /** The change was made on this branch, so the answer approved it there and merged nothing. */
  readonly already?: true
}
export const encodeComparisonMerge = (receipt: ComparisonMergeReceipt): string => JSON.stringify({ comparisonMerge: receipt })
export const comparisonMergeOf = (run: string, cards: readonly Pick<Intent, 'state' | 'outcome' | 'handoff'>[]): ComparisonMergeReceipt | null => {
  for (const card of [...cards].reverse()) {
    if (card.state !== 'done' || card.outcome !== 'merged' || !card.handoff) continue
    try {
      const value: unknown = JSON.parse(card.handoff)
      if (!value || typeof value !== 'object' || !('comparisonMerge' in value)) continue
      const receipt = value.comparisonMerge
      if (!receipt || typeof receipt !== 'object') continue
      const one = receipt as Partial<ComparisonMergeReceipt>
      if (one.version === 1 && one.run === run && Number.isSafeInteger(one.card) && one.card! > 0 &&
        typeof one.revision === 'string' && /^[a-f0-9]{40,64}$/.test(one.revision) &&
        typeof one.commit === 'string' && /^[a-f0-9]{40,64}$/.test(one.commit) &&
        typeof one.branch === 'string' && one.branch.length > 0 && typeof one.at === 'number' && Number.isFinite(one.at) && one.at >= 0) return one as ComparisonMergeReceipt
    } catch { /* An ordinary handoff is prose, and carries no receipt. */ }
  }
  return null
}

/** Comparison outcomes from recorded picks and the person's completed merge, shared by the wrap form and receipt. */
export const comparisonResults = (execution: FlowExecution | null, cards: readonly Intent[], evidence?: BoardEvidence) => {
  const rows = execution ? runTimeline({ execution, cards, evidence }).rows : []
  const attempts = rows.filter(row => row.kind === 'card' && row.attempt !== null)
  // By the answer recorded, not the word shown for it: a change approved where it already was is kept all the same.
  const answeredMerged = new Set(cards.filter(card => card.outcome === 'merged').map(card => card.id))
  const merged = new Set(rows.filter(row => row.kind === 'person' && row.card !== null && answeredMerged.has(row.card))
    .flatMap(row => row.pick?.attempts.filter(attempt => attempt.keep === 'kept').map(attempt => attempt.card) ?? []))
  const notKept = new Set(attempts.flatMap(row => row.keep === 'not-kept' && row.card !== null ? [row.card] : []))
  const receipt = execution ? comparisonMergeOf(execution.id, cards.filter(intent =>
    rows.some(row => row.kind === 'person' && row.card === intent.id))) : null
  const mergedAttempt = receipt ? attempts.find(row => row.card === receipt.card) : null
  // The person's verified merge settles this comparison, even after a different referee pick.
  if (mergedAttempt) for (const attempt of attempts.filter(row => row.round === mergedAttempt.round)) {
    if (attempt.card === null) continue
    merged.delete(attempt.card)
    if (attempt.card === mergedAttempt.card) { merged.add(attempt.card); notKept.delete(attempt.card) }
    else notKept.add(attempt.card)
  }
  return { rows, attempts, merged, notKept }
}

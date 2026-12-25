import type { Intent } from '@harnessdesk/protocol'

/**
 * Whether a person's `merged` answer merged nothing: the Team worked on the branch the change belongs on, so it was
 * there already. The desk writes that in the answer's receipt when it checks the branch.
 */
export const approvedInPlace = (card: Partial<Pick<Intent, 'state' | 'outcome' | 'handoff'>> | null | undefined): boolean => {
  if (card?.state !== 'done' || card.outcome !== 'merged' || !card.handoff) return false
  try {
    const value = JSON.parse(card.handoff) as { comparisonMerge?: { already?: unknown } } | null
    return value?.comparisonMerge?.already === true
  } catch { return false /* An ordinary handoff is prose, and carries no receipt. */ }
}

/**
 * The outcome to show for a card. The one recorded stays `merged`, which is what a Flow routes on; where nothing was
 * merged a person is told `approved`, which is the answer they gave.
 */
export const shownOutcome = (card: Pick<Intent, 'state' | 'outcome' | 'handoff'>): string | null =>
  approvedInPlace(card) ? 'approved' : card.outcome ?? null

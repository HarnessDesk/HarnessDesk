import type { Intent } from '@harnessdesk/protocol'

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
  /** The desk's sentence about the person's own uncommitted changes, when the merge landed and they did not go back. */
  readonly note?: string
}
export const encodeComparisonMerge = (receipt: ComparisonMergeReceipt): string => JSON.stringify({ comparisonMerge: receipt })
const mergeReceipt = (card: Partial<Pick<Intent, 'state' | 'outcome' | 'handoff'>>): ComparisonMergeReceipt | null => {
  if (card.state !== 'done' || card.outcome !== 'merged' || !card.handoff) return null
  try {
    const value: unknown = JSON.parse(card.handoff)
    if (!value || typeof value !== 'object' || !('comparisonMerge' in value)) return null
    const receipt = value.comparisonMerge
    if (!receipt || typeof receipt !== 'object') return null
    const one = receipt as Partial<ComparisonMergeReceipt>
    if (one.version === 1 && typeof one.run === 'string' && Number.isSafeInteger(one.card) && one.card! > 0 &&
      typeof one.revision === 'string' && /^[a-f0-9]{40,64}$/.test(one.revision) &&
      typeof one.commit === 'string' && /^[a-f0-9]{40,64}$/.test(one.commit) &&
      typeof one.branch === 'string' && one.branch.length > 0 && typeof one.at === 'number' && Number.isFinite(one.at) && one.at >= 0 &&
      (one.note === undefined || typeof one.note === 'string')) return one as ComparisonMergeReceipt
  } catch { /* An ordinary handoff is prose, and carries no receipt. */ }
  return null
}

export const comparisonMergeOf = (run: string, cards: readonly Pick<Intent, 'state' | 'outcome' | 'handoff'>[]): ComparisonMergeReceipt | null =>
  [...cards].reverse().map(mergeReceipt).find(receipt => receipt?.run === run) ?? null

/**
 * Whether a person's `merged` answer merged nothing: the Team worked on the branch the change belongs on, so it was
 * there already. The desk writes that in the answer's receipt when it checks the branch.
 */
export const approvedInPlace = (card: Partial<Pick<Intent, 'state' | 'outcome' | 'handoff'>> | null | undefined): boolean => {
  return card != null && mergeReceipt(card)?.already === true
}

/**
 * The outcome to show for a card. The one recorded stays `merged`, which is what a Flow routes on; where nothing was
 * merged a person is told `approved`, which is the answer they gave.
 */
export const shownOutcome = (card: Partial<Pick<Intent, 'state' | 'outcome' | 'handoff'>>, byPerson: boolean): string | null => {
  if (!byPerson || card.outcome !== 'merged') return card.outcome ?? null
  const receipt = mergeReceipt(card)
  return receipt && !receipt.already ? 'merged' : 'approved'
}

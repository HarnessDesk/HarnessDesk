import type { FindingPage, FindingView } from '@harnessdesk/protocol'

/** A word from an Agent's file — its id, a verdict — as a person reads it: `request-changes` → "Request changes". */
export const wordOf = (word: string): string => {
  const spaced = word.replace(/[-_]+/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

/**
 * `FindingView.blocking` is initial eligibility — the row's own claim, not
 * whether the ledger currently admits it. A `finding/list` row carries the
 * live answer as `activeBlocking` (a carried finding starts outside the
 * admitted set until its own first round closes, though `blocking` still
 * reads true); this reads that when present, so a row never disagrees with
 * the same page's own totals. Elsewhere — `finding/read`, a frozen receipt —
 * an accepted selection may instead explain why an attempt was not kept;
 * other rows carry the raw claim.
 */
export const blockingWords = (view: FindingView): 'Blocking' | 'Advisory' | 'Not published' =>
  view.inactiveReason ? 'Not published' : ((view.activeBlocking ?? view.blocking) ? 'Blocking' : 'Advisory')

/** One finding's word in a list: whether it holds the work up while it is open, and how it ended once it is not. */
export const findingWord = (view: FindingView): string =>
  view.problem === null && view.lifecycle.state === 'open' ? blockingWords(view) : lifecycleWords(view)

/** What a first page of a run's open findings leaves out, and where the rest are. */
export const moreLeft = (page: FindingPage): string =>
  `${page.totals ? `${page.totals.open - page.rows.length} more are` : 'More are'} in this Team’s Findings.`

/**
 * The word a row's state carries. A repair is a claim until a reviewer (or a
 * person) confirms it — never "Verified" — and a damaged history is never
 * shown as if it were clean, whatever its recorded state says.
 */
export const lifecycleWords = (view: FindingView): string => {
  if (view.problem !== null) return 'Unreadable'
  const { state, confirmed } = view.lifecycle
  if (state === 'open') return 'Open'
  if (state === 'withdrawn') return confirmed ? 'Withdrawn' : 'Withdrawal claimed · awaiting review'
  return confirmed ? 'Repair accepted by reviewer' : 'Repair claimed · awaiting review'
}


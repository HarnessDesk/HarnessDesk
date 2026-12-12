import type { ApprovalOption } from '@harnessdesk/protocol'

/**
 * Where the two approving answers sit relative to each other.
 *
 * The rest of the app puts the proceeding action rightmost, nearest the thumb.
 * Here that is the plain yes: `approveAlways` says yes *and* stops asking, so
 * it changes what happens the next time too, and an answer with a tail should
 * not get the easiest target on the row. The shortcut numbers are
 * `approvalShortcuts`'s, which this does not decide.
 */
const approvingLast = (a: ApprovalOption, b: ApprovalOption): number =>
  (a.intent === 'approve' ? 1 : 0) - (b.intent === 'approve' ? 1 : 0)

/** The order a permission card draws an agent's choices: its refusals first, then its approvals, the plain yes last. */
export const approvalChoiceOrder = (options: readonly ApprovalOption[]): ApprovalOption[] => [
  ...options.filter((option) => option.intent === 'deny' || option.intent === 'cancel'),
  ...options
    .filter((option) => option.intent === 'approve' || option.intent === 'approveAlways' || option.intent === 'alternative')
    .sort(approvingLast),
]

/** The rank an answer's number key follows: the same meaning on the same key, whichever agent asks. */
const SHORTCUT_RANK: Record<ApprovalOption['intent'], number> = { approve: 0, alternative: 1, approveAlways: 2, deny: 3, cancel: 4 }

/**
 * The number key for each of an agent's answers. Numbered in the agent's own
 * order, one runtime put "Allow" on 1 and another put "Yes, and don't ask
 * again for bash commands" there: the same key, learned on one card, granted
 * a standing permission on the next (blind test, 2026-12-11). Now 1 is always
 * the plain yes, then other ways forward, then the yes that stops asking,
 * then refusals; within one kind, the agent's order.
 */
export const approvalShortcuts = (options: readonly ApprovalOption[]): Map<ApprovalOption, number> =>
  new Map(options
    .map((option, index) => ({ option, index }))
    .sort((a, b) => SHORTCUT_RANK[a.option.intent] - SHORTCUT_RANK[b.option.intent] || a.index - b.index)
    .map(({ option }, at) => [option, at + 1]))

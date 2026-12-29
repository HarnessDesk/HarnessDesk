import type { ApprovalOption } from '@harnessdesk/protocol'

/**
 * Where the two approving answers sit relative to each other.
 *
 * The rest of the app puts the proceeding action rightmost, nearest the thumb.
 * Here that is the plain yes: `approveAlways` says yes *and* stops asking, so
 * it changes what happens the next time too, and an answer with a tail should
 * not get the easiest target on the row. The shortcut numbers follow the
 * order drawn here, so 1 is always the leftmost choice (#2388).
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

/** What tells an answer that lasts from one for this request alone. */
type Lasting = Pick<ApprovalOption, 'id' | 'once'> & { readonly intent: string; readonly grant?: string | undefined }

const lasts = (option: Lasting): boolean =>
  option.once === false || option.grant !== undefined || option.intent === 'approveAlways' || option.intent === 'alternative'

/**
 * The digit each answer of a card has, in the order they are drawn. An answer
 * that lasts has none: a digit can belong to a sentence, and there a wrong one
 * would answer the requests after this one too. Nor has one that changes how
 * the work is done.
 */
export const answerKeys = (drawn: readonly Lasting[]): ReadonlyMap<string, number> =>
  new Map(drawn.filter(option => !lasts(option)).map((option, index) => [option.id, index + 1]))

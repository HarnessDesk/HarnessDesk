import type { ApprovalOption } from '@harnessdesk/protocol'

/**
 * Where the two approving answers sit relative to each other.
 *
 * The rest of the app puts the proceeding action rightmost, nearest the thumb.
 * Here that is the plain yes: `approveAlways` says yes *and* stops asking, so
 * it changes what happens the next time too, and an answer with a tail should
 * not get the easiest target on the row.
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

/** The digit of the plain no, and of yes this once: the same on every card that asks for one. */
export const NO_KEY = 1
export const YES_KEY = 2
export const DECLINE_REASON_LABEL = 'Decline with a reason…'

/** Name the plain answers by what they do, including when the card leaves their keys unused. */
export const approvalAnswerLabel = (label: string, answerNumber: number | undefined): string => {
  if (answerNumber === NO_KEY && /^(?:no|deny|reject|decline|don['’]t (?:allow|run it))$/i.test(label.trim())) return 'Decline'
  if (answerNumber === YES_KEY && /^(?:yes|allow|approve|accept)$/i.test(label.trim())) return 'Allow once'
  return label
}

type Answer = Pick<ApprovalOption, 'id' | 'once' | 'wantsReason' | 'lasts'> & { readonly intent: string; readonly grant?: string | undefined }

/**
 * The digit each answer of a card has. One digit has one meaning wherever it is
 * pressed: 1 is the plain no, with which the work goes on, and 2 is yes, this
 * once. Where a card has no such answer, its digit does nothing.
 *
 * Nothing else has one. A digit can belong to a sentence, and an answer that
 * lasts would then answer the requests after this one too; one that ends the
 * turn, or changes how the work is done, is not what 1 and 2 mean.
 */
export const answerKeys = (options: readonly Answer[]): ReadonlyMap<string, number> => {
  const once = options.filter(option => option.once !== false && option.grant === undefined && option.lasts === undefined)
  const no = once.find(option => option.intent === 'deny' && !option.wantsReason) ?? once.find(option => option.intent === 'deny')
  // The last one drawn is the filled button (`approvalChoiceOrder`).
  const yes = once.filter(option => option.intent === 'approve').at(-1)
  return new Map([...(no ? [[no.id, NO_KEY] as const] : []), ...(yes ? [[yes.id, YES_KEY] as const] : [])])
}

import { HOST_APPROVALS_CEILING_REFUSAL, HOST_APPROVALS_OPTION_ID, type OptionValue, type StandingOrder } from '@harnessdesk/protocol'

/**
 * Why a seat's conversation may not be set to allow without asking, or null
 * when the change is not that.
 *
 * A seat held as asked — an edit, publish or merge ceiling whose runtime has
 * no control to hold it with — is enforced by nothing but the person
 * answering its cards, so the host's standing answer would be the seat
 * granting itself a push or a merge. The adapter greys the choice and never
 * answers under a ceiling; the host refuses it too, from a window and from a
 * pick rested before a reopen, for any seat whatever its order.
 */
export const seatApprovalsRefusal = (optionId: string, value: OptionValue, standing: StandingOrder | undefined): string | null =>
  optionId === HOST_APPROVALS_OPTION_ID && value === 'allow' && standing !== undefined ? HOST_APPROVALS_CEILING_REFUSAL : null

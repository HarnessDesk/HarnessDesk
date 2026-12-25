import { mergeBranchFor, type FlowExecution, type GitRefsSummary, type LandedRevision, type SeatRecord } from '@harnessdesk/protocol'
import { shortSha } from './git-refs'
import { stepName } from './flow-model'

/**
 * Where a person's merge answer merges: the branch checked out in the Team's
 * folder — unless the attempt itself sits on that branch, which is the Team
 * working on a branch of its own in the project's checkout. Merging there
 * would change nothing, so the answer offers the project's base branch
 * instead, which moves forward to the attempt without touching the checkout.
 * Null when there is no such branch to offer.
 *
 * When the Team worked on the base branch itself, that branch is the
 * destination and the attempt is already on it: `already`.
 */
export interface MergeDestination {
  readonly branch: string
  /** Checked out in the Team's folder, where the merge is made; otherwise only moved forward. */
  readonly checkedOut: boolean
  /** The attempt was made on this branch, so there is nothing to merge. */
  readonly already?: true
}

export const personMergeDestination = (refs: GitRefsSummary, attemptBranch: string | null | undefined): MergeDestination | null => {
  const branch = mergeBranchFor(refs.branch, refs.branches.map(one => one.name), attemptBranch)
  return branch === null ? null : { branch, checkedOut: branch === refs.branch, ...(branch === attemptBranch ? { already: true as const } : {}) }
}

/**
 * The commit a Run's work on `branch` began from: what to compare a change
 * with when that branch is where it lands. It is the commit checked out when
 * the Run's first agent was seated, which its Seat's record keeps and nothing
 * later rewrites. The recorded changes cannot say it: a card taken up again
 * starts a new one, and a commit nobody recorded breaks the chain between
 * them, so work the person is about to approve would go unseen. Null when a
 * first Seat's record is missing or restored, or it opened on another branch.
 */
export const changeStart = (run: Pick<FlowExecution, 'document' | 'rounds'>, seats: readonly Pick<SeatRecord, 'id' | 'checkout' | 'restored'>[], branch: string | null): string | null => {
  const roles = run.document.format === 'agents' ? run.document.flow.roles : []
  const round = run.rounds.find((one) => roles.find((role) => role.id === one.role)?.kind === 'agent')
  const opened = round?.seats.map((id) => seats.find((seat) => String(seat.id) === id && !seat.restored)) ?? []
  // The round lists its Seats as they opened, a replacement after the one it replaced: that order, never a clock that may be set back.
  const first = opened.every((seat) => seat !== undefined) ? opened[0] : undefined
  return first && branch !== null && first.checkout.branch === branch ? first.checkout.head : null
}

/**
 * A person's answer in words that say what choosing it does. The outcome a
 * Flow names is past tense ("merged") because it is what gets recorded; the
 * choice in front of a person is the act, and whether Git changes with it.
 */
export const personAnswerWords = (outcome: string, merge: { readonly attempt: string | null; readonly destination: MergeDestination | null; readonly landed?: LandedRevision } | null): { readonly title: string; readonly desc?: string } => {
  // Part of the change is on that branch whatever is answered (#2932): merging adds the rest, and dropping takes nothing back.
  const landed = merge?.landed
  const stays = landed ? `Revision ${shortSha(landed.at)} stays on ${landed.branch}` : null
  if (outcome === 'merged' && merge?.destination?.already) {
    return { title: 'Approve', desc: `Already on ${merge.destination.branch}, where the Team worked. Nothing is merged.` }
  }
  if (outcome === 'dropped' && merge?.destination?.already) {
    return { title: 'Drop it', desc: `Records dropped. ${stays ?? `The change stays on ${merge.destination.branch}`}.` }
  }
  if (outcome === 'merged' && merge) {
    const what = merge.attempt ?? 'the picked attempt'
    if (landed?.whole) return { title: 'Approve and merge', desc: `${what[0]!.toUpperCase()}${what.slice(1)} is already on ${landed.branch}. Records merged.` }
    return {
      title: 'Approve and merge',
      desc: merge.destination ? `Merges ${landed && !landed.apart ? 'the rest of ' : ''}${what} into ${merge.destination.branch}, then records merged.` : 'Records merged once the attempt is on the branch it merges into.',
    }
  }
  if (outcome === 'accepted') return { title: 'Accept' }
  if (outcome === 'dropped' && stays) {
    return { title: 'Drop it', desc: landed?.whole ? `Records dropped. ${stays}.` : `Records dropped. ${stays}; ${landed?.apart ? 'the attempt is not merged, and its branch' : 'the rest is not merged, and the attempt’s branch'} is left as it is.` }
  }
  if (outcome === 'dropped') return { title: 'Drop it', desc: 'Records dropped. Nothing is merged, and the attempt’s branch is left as it is.' }
  if (outcome === 'request-changes') return { title: 'Request changes' }
  // A plan sent back is a decision with a next step, not a refusal: the proposer drafts it again from the feedback.
  if (outcome === 'revise') return { title: 'Ask for a revised plan' }
  if (outcome === 'agreed') return { title: 'Agree' }
  if (outcome === 'disagree') return { title: 'Disagree' }
  if (outcome === 'approve') return { title: 'Approve' }
  return { title: stepName(outcome) }
}

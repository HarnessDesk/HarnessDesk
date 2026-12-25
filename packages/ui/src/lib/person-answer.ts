import { mergeBranchFor, type Evidence, type GitRefsSummary } from '@harnessdesk/protocol'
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
 * The commit a recorded chain of changes ending at `at` began from: what to
 * compare a change with when its own branch is where it lands. A repair is
 * recorded from the commit before it, so the chain is walked to its start.
 * Null when no change ending there was recorded.
 */
export const changeStart = (facts: readonly Evidence[], at: string): string | null => {
  const seen = new Set([at])
  let start: string | null = null
  for (let now = at; ;) {
    const step = facts.find((one) => one.kind === 'diff' && one.to === now && !seen.has(one.from))
    if (step?.kind !== 'diff') return start
    start = now = step.from
    seen.add(now)
  }
}

/**
 * A person's answer in words that say what choosing it does. The outcome a
 * Flow names is past tense ("merged") because it is what gets recorded; the
 * choice in front of a person is the act, and whether Git changes with it.
 */
export const personAnswerWords = (outcome: string, merge: { readonly attempt: string | null; readonly destination: MergeDestination | null } | null): { readonly title: string; readonly desc?: string } => {
  if (outcome === 'merged' && merge?.destination?.already) {
    return { title: 'Approve', desc: `Already on ${merge.destination.branch}, where the Team worked. Records merged.` }
  }
  if (outcome === 'dropped' && merge?.destination?.already) {
    return { title: 'Drop it', desc: `Records dropped. The change stays on ${merge.destination.branch}.` }
  }
  if (outcome === 'merged' && merge) {
    const what = merge.attempt ?? 'the picked attempt'
    return {
      title: 'Approve and merge',
      desc: merge.destination ? `Merges ${what} into ${merge.destination.branch}, then records merged.` : 'Records merged once the attempt is on the branch it merges into.',
    }
  }
  if (outcome === 'accepted') return { title: 'Accept' }
  if (outcome === 'dropped') return { title: 'Drop it', desc: 'Records dropped. Nothing is merged, and the attempt’s branch is left as it is.' }
  if (outcome === 'request-changes') return { title: 'Request changes' }
  // A plan sent back is a decision with a next step, not a refusal: the proposer drafts it again from the feedback.
  if (outcome === 'revise') return { title: 'Ask for a revised plan' }
  if (outcome === 'agreed') return { title: 'Agree' }
  if (outcome === 'disagree') return { title: 'Disagree' }
  if (outcome === 'approve') return { title: 'Approve' }
  return { title: stepName(outcome) }
}

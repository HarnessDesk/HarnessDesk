import type { GitRefsSummary } from '@harnessdesk/protocol'

/**
 * Where a person's merge answer merges: the branch checked out in the Team's
 * folder — unless the attempt itself sits on that branch, which is the Team
 * working on a branch of its own in the project's checkout. Merging there
 * would change nothing, so the answer offers the project's base branch
 * instead, which moves forward to the attempt without touching the checkout.
 * Null when there is no such branch to offer.
 */
export interface MergeDestination {
  readonly branch: string
  /** Checked out in the Team's folder, where the merge is made; otherwise only moved forward. */
  readonly checkedOut: boolean
}

const BASE_NAMES = ['main', 'master', 'trunk', 'development', 'develop'] as const

export const personMergeDestination = (refs: GitRefsSummary, attemptBranch: string | null | undefined): MergeDestination | null => {
  if (refs.branch && refs.branch !== attemptBranch) return { branch: refs.branch, checkedOut: true }
  const local = new Set(refs.branches.map(branch => branch.name))
  const base = BASE_NAMES.find(name => local.has(name) && name !== attemptBranch && name !== refs.branch)
  return base ? { branch: base, checkedOut: false } : null
}

/**
 * A person's answer in words that say what choosing it does. The outcome a
 * Flow names is past tense ("merged") because it is what gets recorded; the
 * choice in front of a person is the act, and whether Git changes with it.
 */
export const personAnswerWords = (outcome: string, merge: { readonly attempt: string | null; readonly destination: MergeDestination | null } | null): { readonly title: string; readonly desc?: string } => {
  if (outcome === 'merged' && merge) {
    const what = merge.attempt ?? 'the picked attempt'
    return {
      title: 'Approve and merge',
      desc: merge.destination ? `Merges ${what} into ${merge.destination.branch}, then records merged.` : 'Records merged once the attempt is on the branch it merges into.',
    }
  }
  if (outcome === 'dropped') return { title: 'Drop it', desc: 'Records dropped. Nothing is merged, and the attempt’s branch is left as it is.' }
  if (outcome === 'request-changes') return { title: 'Request changes' }
  // A plan sent back is a decision with a next step, not a refusal: the proposer drafts it again from the feedback.
  if (outcome === 'revise') return { title: 'Ask for a revised plan' }
  if (outcome === 'agreed') return { title: 'Agree' }
  if (outcome === 'disagree') return { title: 'Disagree' }
  if (outcome === 'approve') return { title: 'Approve' }
  return { title: outcome }
}

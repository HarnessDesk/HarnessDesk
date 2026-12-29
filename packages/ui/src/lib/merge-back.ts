import type { WorktreeMergeBack, WorktreeMergeState } from '@harnessdesk/protocol'

/**
 * What the merge-back notice over a worktree conversation says, read from
 * the host's `worktree/mergeState` and the last merge's outcome. Pure, so the
 * notice, its tests and the preview rig all draw from one place.
 *
 * Four questions, each with its answers recommended first:
 * - work not committed yet: have the agent commit it, then merge;
 * - commits ready: said as a fact with a Merge button, not asked — nobody
 *   asked to merge, so the notice offers the step rather than poses it;
 * - a merge stopped on conflicts in the worktree: the agent resolves them,
 *   the person does, or the merge is aborted;
 * - merged: done, push, or remove the worktree.
 */

export type MergeBackChoiceId = 'commit' | 'review' | 'later' | 'merge' | 'bring' | 'agent' | 'self' | 'abort' | 'push' | 'remove' | 'done'

export interface MergeBackView {
  readonly kind: 'uncommitted' | 'ready' | 'conflicts' | 'merged' | 'pending'
  readonly tone: 'neutral' | 'warning' | 'success'
  readonly message: string
  readonly detail?: string
  readonly choices: readonly { readonly id: MergeBackChoiceId; readonly label: string; readonly primary?: boolean; readonly title?: string; readonly opens?: boolean }[]
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/** A few file names, then how many more: a card names, it does not list. */
export const someFiles = (files: readonly string[], shown = 2): string => {
  const names = files.slice(0, shown).map((file) => file.split('/').at(-1) ?? file)
  const rest = files.length - names.length
  return rest > 0 ? `${names.join(', ')} and ${rest} more` : names.join(', ')
}

/**
 * The notice for this state, or null when there is nothing to ask: the work
 * is already in the base, or there is no base to merge into.
 */
export const mergeBackView = (state: WorktreeMergeState, merged?: Extract<WorktreeMergeBack, { kind: 'merged' }> | null): MergeBackView | null => {
  if (merged) {
    return {
      kind: 'merged',
      tone: 'success',
      message: merged.upToDate ? `${merged.base} already has this work.` : `Merged into ${merged.base}.`,
      detail: merged.upToDate ? undefined : `As ${merged.commit.slice(0, 7)}, not pushed${merged.note ? `. ${merged.note}` : ''}`,
      // Done is the filled one: a push sends the work out, and nobody has asked to send it.
      choices: [
        { id: 'done', label: 'Done', primary: true },
        ...(merged.upToDate || merged.pushable === false ? [] : [{ id: 'push' as const, label: `Push ${merged.base}` }]),
        { id: 'remove', label: 'Remove the worktree…', opens: true },
      ],
    }
  }
  const base = state.base
  if (!base || !state.branch || base === state.branch) return null
  const reuse = 'To use this worktree in a new conversation, choose it under Continue earlier work in the Work in menu.'
  if (state.merging && state.conflicts.length > 0) {
    return {
      kind: 'conflicts',
      tone: 'warning',
      // One file is named in the sentence; more are counted there and named after it.
      message: state.conflicts.length === 1
        ? `The merge into ${base} stopped: ${someFiles(state.conflicts)} conflicts.`
        : `The merge into ${base} stopped: ${state.conflicts.length} files conflict.`,
      ...(state.conflicts.length > 1 ? { detail: someFiles(state.conflicts) } : {}),
      choices: [
        { id: 'agent', label: 'Let the agent resolve it', primary: true },
        { id: 'self', label: 'Resolve myself', opens: true },
        { id: 'abort', label: 'Abort merge' },
      ],
    }
  }
  if (state.uncommitted.length > 0 || state.merging) {
    // A merge whose conflicts are resolved but not yet committed is the same
    // question — commit, then merge — with a way back out of the merge.
    return {
      kind: 'uncommitted',
      tone: 'neutral',
      message: `This work is not in ${base} yet.`,
      detail: state.merging
        ? `Conflicts resolved, ${state.uncommitted.length > 0 ? `${plural(state.uncommitted.length, 'file')} ` : ''}not committed`
        : `${plural(state.uncommitted.length, 'file')} not committed.`,
      choices: [
        { id: 'commit', label: `Commit and merge to ${base}`, primary: true, title: `Ask the agent to write the commit, then merge into ${base} when its turn ends` },
        { id: 'review', label: 'Review first', opens: true, title: 'Open the Changes panel to read every uncommitted file before anything is committed' },
        state.merging ? { id: 'abort', label: 'Abort merge' } : { id: 'later', label: 'Not now' },
      ],
    }
  }
  if (state.ahead === 0) return null
  return {
    kind: 'ready',
    tone: 'neutral',
    // A fact with its action, not a question: nobody asked to merge yet.
    message: `${plural(state.ahead, 'commit')} ${state.ahead === 1 ? 'is' : 'are'} not in ${base} yet.`,
    detail: state.behind > 0
      ? `${base} has ${plural(state.behind, 'new commit')} since this branch started. ${reuse}`
      : reuse,
    choices: [
      { id: 'merge', label: `Merge into ${base}`, primary: true, title: `Brings ${state.branch} into ${base}, so new sessions in this project start with this work` },
      ...(state.behind > 0 ? [{ id: 'bring' as const, label: `Bring ${base} in first` }] : []),
      { id: 'later', label: 'Not now' },
    ],
  }
}

/**
 * What a conversation's merge-back notice last showed: the worktree it read,
 * that read, a merge it reported and the reason the last step failed. Kept by
 * the store so the notice comes back as it was when the person returns to the
 * conversation, rather than blank until the next read lands.
 */
export interface MergeBackSeen {
  readonly path: string
  readonly state: WorktreeMergeState
  readonly merged: Extract<WorktreeMergeBack, { kind: 'merged' }> | null
  readonly error: string | null
}

/** The merge itself, under way: the offer from before it would read as if it had not been taken. */
export const mergeBackMergingView = (base: string): MergeBackView => ({
  kind: 'pending', tone: 'neutral', message: `Merging into ${base}…`, choices: [],
})

/**
 * The one thing the notice says while an answer it handed the agent is under
 * way — the commit, or the conflicts — and the merge armed behind it. The read
 * from before that turn is out of date by then, so its offer is not shown
 * again beside a commit already made (M21).
 */
export const mergeBackPendingView = (base: string, outlasting = false): MergeBackView => ({
  kind: 'pending',
  tone: 'neutral',
  // The turn may be over with something it started still running; the merge waits for that too.
  message: outlasting ? `Merging into ${base} when the running work ends.` : `Merging into ${base} when this turn ends.`,
  choices: [],
})

/** The state a dismissal is held against: new work shows the notice again. */
export const mergeBackMark = (state: WorktreeMergeState): string =>
  [state.branch, state.ahead, state.uncommitted.join('\0'), state.merging, state.conflicts.join('\0')].join('|')

/** What the agent is asked when the person hands it the commit. */
export const commitPrompt = (base: string): string =>
  `Commit the work in this worktree, with a message that says what changed and why. Do not push. It is merged into ${base} when this turn ends.`

/** What the agent is asked when the person hands it the conflicts. */
export const resolvePrompt = (base: string, conflicts: readonly string[]): string =>
  `Merging ${base} into this worktree stopped on conflicts in ${conflicts.join(', ')}. ` +
  'Resolve each conflict so both sides keep what they were for, run the checks that cover those files, then commit to conclude the merge. ' +
  `Do not abort the merge and do not push. The result is merged into ${base} when this turn ends.`

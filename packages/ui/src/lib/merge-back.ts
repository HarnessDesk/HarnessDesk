import type { WorktreeMergeAsked, WorktreeMergeBack, WorktreeMergeSeen, WorktreeMergeState } from '@harnessdesk/protocol'

import { sanitizeText } from './sanitize'

/**
 * What the merge-back notice over a worktree conversation says, read from
 * the host's `worktree/mergeState` and the last merge's outcome. Pure, so the
 * notice, its tests and the preview rig all draw from one place.
 *
 * Six questions, each with its answers recommended first:
 * - the worktree is on another branch than the one the notice was last read
 *   for: look again, before anything of that branch can be merged;
 * - work not committed yet: commit the files named here, then merge. The desk
 *   commits, since an agent held to its folder cannot (B19), so every file is
 *   named and the message is there to read and change;
 * - commits ready: said as a fact with a Merge button, not asked — nobody
 *   asked to merge, so the notice offers the step rather than poses it;
 * - work that changes the hooks Git runs at the merge: to be read first, and
 *   never merged by one press;
 * - a merge stopped on conflicts in the worktree: the agent resolves them,
 *   the person does, or the merge is aborted;
 * - merged: done, push, or remove the worktree.
 *
 * No merge is offered that cannot be read first (`MergeBackSight`): while the
 * commits are being read the button waits, and where they cannot be read the
 * notice says so and has none.
 */

export type MergeBackChoiceId = 'look' | 'see' | 'history' | 'commit' | 'review' | 'later' | 'merge' | 'bring' | 'agent' | 'self' | 'abort' | 'push' | 'remove' | 'done' | 'show' | 'archive' | 'calloff' | 'again'

export interface MergeBackView {
  readonly kind: 'moved' | 'uncommitted' | 'ready' | 'hooks' | 'conflicts' | 'merged' | 'pending' | 'called-off' | 'stopped' | 'project-gone' | 'folder-gone' | 'unread'
  readonly tone: 'neutral' | 'warning' | 'success'
  readonly message: string
  readonly detail?: string
  /** Every file the first answer commits. */
  readonly files?: readonly string[]
  /** The commit's message as proposed; the person may change it. */
  readonly commitMessage?: string
  readonly choices: readonly { readonly id: MergeBackChoiceId; readonly label: string; readonly primary?: boolean; readonly title?: string; readonly opens?: boolean; readonly disabled?: boolean }[]
}

/**
 * Whether the person can open what a merge would take before it is taken: its
 * commits are `shown` in Changes, still being `reading`, or cannot be read
 * (`commits`); or the worktree itself did not answer (`folder`).
 */
export type MergeBackSight = 'shown' | 'reading' | 'commits' | 'folder'

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/** A few file names, then how many more: a card names, it does not list. */
export const someFiles = (files: readonly string[], shown = 2): string => {
  const names = files.slice(0, shown).map((file) => file.split('/').at(-1) ?? file)
  const rest = files.length - names.length
  return rest > 0 ? `${names.join(', ')} and ${rest} more` : names.join(', ')
}

/** The most files the card can name. More are not read there, so they are committed where they can be: in Changes. */
export const FILES_NAMED = 100

/** The commit's subject from what the conversation is called, or from the files when it has no name yet. */
export const commitSubject = (name: string, files: readonly string[]): string => {
  const said = name.replace(/\s+/g, ' ').trim()
  return said ? oneLine(said) : `Change ${someFiles(files)}`
}

/** One line of a commit's length, cut between words. */
const oneLine = (said: string): string => {
  if (said.length <= 72) return said
  const cut = said.slice(0, 72), space = cut.lastIndexOf(' ')
  return `${(space > 36 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/u, '')}…`
}

/** What the desk's commit does not do and the person's own would, or null when that is nothing. */
const leftOut = ({ leavesOut = [] }: WorktreeMergeState): string | null => {
  const hooks = leavesOut.includes('hooks'), signature = leavesOut.includes('signature')
  if (!hooks && !signature) return null
  return hooks && signature ? 'Commit hooks do not run, and the commit is not signed.' : hooks ? 'Commit hooks do not run.' : 'The commit is not signed.'
}

/** Which commits those are: named where they are not of the branch the conversation was given, since nobody here saw them made. */
const namedCommits = ({ ahead, commits = [] }: WorktreeMergeState): string => {
  if (commits.length === 0) return ''
  const rest = ahead - commits.length
  return `: ${commits.map((subject) => `“${oneLine(sanitizeText(subject))}”`).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`
}

/** The branches a notice goes by: the one the conversation was given, and the one the person last read it for. */
export interface MergeBackBranches {
  readonly own: string | null
  readonly read: string | null
}

/**
 * The notice for this state, or null when there is nothing to ask: the work
 * is already in the base, or there is no base to merge into. `name` is what
 * the conversation is called, `path` where its worktree is. On another branch
 * than the one it was last read for, it first says so (`branches`). Without its
 * project there is nothing to merge into, and that is what it says instead.
 * `sight` is whether its commits can be opened; it says nothing of work with none.
 */
export const mergeBackView = (state: WorktreeMergeState, merged?: Extract<WorktreeMergeBack, { kind: 'merged' }> | null, name = '', path = '', { own, read }: MergeBackBranches = { own: null, read: null }, sight: MergeBackSight = 'shown'): MergeBackView | null => {
  if (state.projectGone) {
    return {
      kind: 'project-gone',
      tone: 'warning',
      message: "This project's folder is gone.",
      detail: `This chat's files are still in ${path}. To merge them, put the project back at ${state.projectGone}.`,
      choices: [
        { id: 'show', label: 'Show files', primary: true, opens: true },
        { id: 'archive', label: 'Archive' },
        { id: 'later', label: 'Not now' },
      ],
    }
  }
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
  // One line: what helps is on the note that takes the message box's place once the agent has been asked.
  if (state.folderGone) return { kind: 'folder-gone', tone: 'neutral', message: "This chat's folder is gone, so its changes cannot be shown or merged here.", choices: [{ id: 'later', label: 'Not now' }] }
  const base = state.base
  if (!base || !state.branch || base === state.branch) return null
  const reuse = 'To use this worktree in a new conversation, choose it under Continue earlier work in the Work in menu.'
  const pending = state.uncommitted.length > 0 || state.merging
  const elsewhere = own !== null && state.branch !== own || read !== null && state.branch !== read
  const on = elsewhere ? ` on ${state.branch}` : '', named = elsewhere ? namedCommits(state) : ''
  const count = `${state.uncommitted.length > 0 ? `${plural(state.uncommitted.length, 'file')} ` : ''}not committed${state.ahead === 0 ? on : ''}`
  // The press merges the whole branch, so what is committed there already is said as well.
  const along = state.ahead > 0 ? `, and ${plural(state.ahead, 'commit')}${on} ${state.ahead === 1 ? 'goes' : 'go'} in with ${state.uncommitted.length > 1 ? 'them' : 'it'}${named}` : ''
  const waiting = `${plural(state.ahead, 'commit')}${on} ${state.ahead === 1 ? 'is' : 'are'} not in ${base} yet`
  // What it last said may be of a folder that is not there any more: nothing of it can be opened, so nothing is offered.
  if (sight === 'folder' && (pending || state.ahead > 0)) {
    return {
      kind: 'unread',
      tone: 'warning',
      message: "This chat's folder could not be read, so its changes cannot be merged here.",
      detail: `It was at ${path}. The merge is offered again once the changes can be shown.`,
      choices: [{ id: 'later', label: 'Not now' }],
    }
  }
  // Its commits were made for something else, and the person read the notice for another branch: they look before they press.
  if (read !== null && state.branch !== read && (pending || state.ahead > 0)) {
    return {
      kind: 'moved',
      tone: 'warning',
      message: `This worktree is on ${state.branch} now, not ${read}.`,
      detail: pending ? `${count}${along}.` : `${waiting}${named}.`,
      choices: [
        { id: 'look', label: 'Look again', primary: true },
        { id: 'later', label: 'Not now' },
      ],
    }
  }
  const unread = state.ahead > 0 && sight === 'commits'
  // Nobody presses for commits that are not there to open yet. It is a moment, so the button keeps its place.
  const wait = state.ahead > 0 && sight === 'reading' ? { disabled: true, title: 'Reading the changes first' } : {}
  if (state.merging && state.conflicts.length > 0) {
    return {
      kind: 'conflicts',
      tone: 'warning',
      // One file is named in the sentence; more are counted there and named after it.
      message: state.conflicts.length === 1
        ? `The merge into ${base} stopped: ${someFiles(state.conflicts)} conflicts.`
        : `The merge into ${base} stopped: ${state.conflicts.length} files conflict.`,
      // Handing it to the agent asks for the merge as well, and that is of the commits on this branch too.
      ...(state.conflicts.length > 1 || unread ? { detail: [...(state.conflicts.length > 1 ? [someFiles(state.conflicts)] : []),
        ...(unread ? [`What this branch changes could not be read, so its merge into ${base} cannot be asked for ahead.`] : [])].join('. ') } : {}),
      choices: [
        ...(unread ? [] : [{ id: 'agent' as const, label: 'Let the agent resolve it', primary: true, ...wait }]),
        { id: 'self', label: 'Resolve myself', opens: true, ...(unread ? { primary: true } : {}) },
        { id: 'abort', label: 'Abort merge' },
      ],
    }
  }
  if (state.changesHooks?.length && (pending || state.ahead > 0)) {
    return {
      kind: 'hooks',
      tone: 'warning',
      message: `This work changes the project's Git hooks (${someFiles(state.changesHooks)}), which run at the merge. Review it first.`,
      detail: `Then ${pending ? 'commit it and ' : ''}merge ${state.branch} into ${base} yourself.`,
      choices: [
        { id: 'review', label: 'Review first', primary: true, opens: true, title: 'Open the Changes panel to read the hooks before Git runs them' },
        state.merging ? { id: 'abort', label: 'Abort merge' } : { id: 'later', label: 'Not now' },
      ],
    }
  }
  if (unread) {
    return {
      kind: 'unread',
      tone: 'warning',
      message: `${waiting}.`,
      detail: `What ${state.ahead === 1 ? 'it changes' : 'they change'} could not be read, so no merge is offered here. History lists the commits one by one.`,
      choices: [
        { id: 'history', label: 'Open History', primary: true, opens: true },
        state.merging ? { id: 'abort', label: 'Abort merge' } : { id: 'later', label: 'Not now' },
      ],
    }
  }
  if (pending) {
    // A merge whose conflicts are resolved but not yet committed is the same
    // question — commit, then merge — with a way back out of the merge.
    const files = state.uncommitted, listed = files.length <= FILES_NAMED, without = leftOut(state)
    return {
      kind: 'uncommitted',
      tone: 'neutral',
      message: `This work is not in ${base} yet.`,
      detail: `${state.merging ? `Conflicts resolved, ${count}` : count}${listed ? along : ', too many to name here'}.${listed && without ? ` ${without}` : ''}`,
      ...(listed ? { files, commitMessage: state.mergeMessage?.split('\n')[0] || commitSubject(name, files) } : {}),
      choices: [
        ...(listed ? [{ id: 'commit' as const, label: `Commit and merge to ${base}`, primary: true, ...wait }] : []),
        { id: 'review', label: 'Review first', opens: true, ...(listed ? {} : { primary: true }), title: 'Open the Changes panel to read every uncommitted file before anything is committed' },
        state.merging ? { id: 'abort', label: 'Abort merge' } : { id: 'later', label: 'Not now' },
      ],
    }
  }
  if (state.ahead === 0) return null
  return {
    kind: 'ready',
    tone: 'neutral',
    // A fact with its action, not a question: nobody asked to merge yet.
    message: `${waiting}.`,
    detail: `${named ? `${named.slice(2)}. ` : ''}${state.behind > 0 ? `${base} has ${plural(state.behind, 'new commit')} since this branch started. ` : ''}${reuse}`,
    choices: [
      { id: 'merge', label: `Merge into ${base}`, primary: true, title: `Brings ${state.branch} into ${base}, so new sessions in this project start with this work`, ...wait },
      { id: 'see', label: 'See changes', opens: true, title: 'Open everything this merge would bring, in Changes' },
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
  /** The branch the person looked at it again for, once the worktree had gone to another one. */
  readonly read: string | null
}

/** The merge itself, under way: the offer from before it would read as if it had not been taken. */
export const mergeBackMergingView = (base: string): MergeBackView => ({
  kind: 'pending', tone: 'neutral', message: `Merging into ${base}…`, choices: [],
})

/**
 * The one thing the notice says while an answer it handed the agent is under
 * way — the conflicts — and the merge the host makes behind it. The read
 * from before that turn is out of date by then, so its offer is not shown
 * again beside a commit already made (M21).
 */
export const mergeBackPendingView = (base: string, outlasting = false): MergeBackView => ({
  kind: 'pending',
  tone: 'neutral',
  // The turn may be over with something it started still running; the merge waits for that too.
  message: outlasting ? `Merging into ${base} when the running work ends.` : `Merging into ${base} when this turn ends.`,
  // The way back out, for as long as it waits.
  choices: [{ id: 'calloff', label: "Don't merge" }],
})

/**
 * Where the waiting line stood: the merge asked for will not be made, and why. While its work is `on` it can be asked for
 * again, but not once that was stopped. With its work over this stands only until the worktree has answered.
 */
export const mergeBackCalledOffView = (asked: WorktreeMergeAsked): MergeBackView => ({
  kind: 'called-off',
  // What the person did is no trouble. What stopped by itself needs them.
  tone: asked.phase === 'off' ? 'neutral' : 'warning',
  message: sanitizeText(asked.reason ?? `Not merged into ${asked.base}.`),
  choices: asked.work === 'on' ? [{ id: 'again', label: 'Merge when this turn ends', primary: true }] : [],
})

/**
 * A merge the host could not make, or that the person called off, where what the worktree holds now asks nothing by itself (`mergeBackView` is null):
 * the work is in the base by now, or there is nothing to merge from or into. It still waits to be read, so it is said
 * and can be put away. `state` is null when the worktree could not be read.
 */
export const mergeBackStoppedView = (asked: WorktreeMergeAsked, state: WorktreeMergeState | null): MergeBackView => {
  if (state?.base && state.branch && state.base !== state.branch && state.ahead === 0) {
    return { kind: 'merged', tone: 'success', message: `${state.base} already has this work.`, choices: [{ id: 'done', label: 'Done', primary: true }] }
  }
  return { kind: 'stopped', tone: 'warning', message: sanitizeText(asked.reason ?? `Not merged into ${asked.base}.`), choices: [{ id: 'later', label: 'Not now' }] }
}

/**
 * What a press on the notice goes with: the work it was read for, so nothing that came since goes in unseen. With
 * commits to merge the notice says how many the base does not have, and asks again when the base has moved.
 */
export const mergeBackShown = (state: WorktreeMergeState): WorktreeMergeSeen => ({
  branch: state.branch ?? '', tip: state.tip ?? '', mergeHead: state.mergeHead, ...(state.ahead > 0 && state.baseTip ? { baseTip: state.baseTip } : {}),
})

/** The state a dismissal is held against: new work shows the notice again. */
export const mergeBackMark = (state: WorktreeMergeState): string =>
  [state.branch, state.ahead, state.uncommitted.join('\0'), state.merging, state.conflicts.join('\0'), ...(state.projectGone ? [state.projectGone] : []), ...(state.folderGone ? ['gone'] : [])].join('|')

/** What the agent was asked for the commit before the desk made it itself. Sent no more; conversations from then have it (`app-actions.ts`). */
export const commitPrompt = (base: string): string =>
  `Commit the work in this worktree, with a message that says what changed and why. Do not push. It is merged into ${base} when this turn ends.`

/** What the agent is asked when the person hands it the conflicts. */
export const resolvePrompt = (base: string, conflicts: readonly string[]): string =>
  `Merging ${base} into this worktree stopped on conflicts in ${conflicts.join(', ')}. ` +
  'Resolve each conflict so both sides keep what they were for, run the checks that cover those files, then commit to conclude the merge. ' +
  `Do not abort the merge and do not push. The result is merged into ${base} when this turn ends.`

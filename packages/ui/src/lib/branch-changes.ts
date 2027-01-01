import { useEffect, useState } from 'react'

import { splitSessionKey, type GitFileStatus, type SessionKey } from '@harnessdesk/protocol'

import { splitByFile, type FileDiff } from '../editor'
import { useSnapshot, useStore } from '../state/context'
import type { AppStore } from '../state/store'

/**
 * What a conversation has committed on its branch: the difference between the
 * commit its work started from and HEAD now.
 *
 * Changes used to read only the working tree, so an agent that committed its
 * own edit — which agents in a worktree routinely do — left Changes saying
 * "No changes yet", the Explorer "Changed 0" and Review nothing at all, while
 * the merge card beside them offered to merge the commit (blind test round 3,
 * G4). The start is the host's `session/reviewBase`: HEAD when the
 * conversation's first message went out, what the agent reported, or where its
 * worktree branched from the checkout it was cut from. The same start the
 * independent review uses, so the two never disagree about what "this
 * conversation's work" is.
 *
 * In a worktree the desk can merge there is a second question: what would the
 * merge bring? That is measured from where the branch and the one it goes to
 * last met (`met`), and is the whole branch, whoever made it. For the one chat
 * of a worktree the two are the same, and are listed once. Where another chat
 * committed there before this one began, they are kept apart: its commits are
 * not this conversation's, and the merge takes them all the same.
 */
export interface BranchChanges {
  /** The commit these are measured from. */
  readonly base: string
  /** The commit the conversation started on, when one is known. */
  readonly start: string | null
  /** HEAD when it was read. */
  readonly head: string
  /** Each file's part of `git diff base head`, paths relative to the repository's top. */
  readonly files: readonly FileDiff[]
  /** What a merge into `into` would bring, from where the two last met. Its `files` are these very ones when all of it is this conversation's. */
  readonly merge?: { readonly into: string; readonly base: string; readonly files: readonly FileDiff[] }
}

/** A read that could not be made: the start or the diff failed, so nothing can be said either way. */
export interface BranchChangesFailed {
  readonly failed: true
}

/**
 * What the hook below answers: undefined while the first read is out, null when
 * nothing was committed since the start (or no start can be told, or HEAD is
 * not after it), the changes, or a failure that must not read as "nothing".
 */
export type BranchRead = BranchChanges | BranchChangesFailed | null | undefined

/** What to call the section, in one place: true in a worktree and in a shared folder alike. */
export const COMMITTED_TITLE = 'Committed since this conversation started'
/** The line shown in place of the section when the read failed. */
export const COMMITTED_FAILED = 'Could not read the committed changes.'

export const branchFailed = (read: BranchRead): read is BranchChangesFailed => !!read && 'failed' in read
/** The merge these are for, where there is one. */
export const mergeOf = (read: BranchRead): BranchChanges['merge'] => read && !('failed' in read) ? read.merge : undefined
/** All that a merge would bring is this conversation's own, so there is one list and not two. */
const allItsOwn = (read: BranchRead): boolean => mergeOf(read) !== undefined && mergeOf(read)!.files === branchFiles(read)
/** What a merge would bring, where that is more than this conversation's own. */
export const wholeBranch = (read: BranchRead): readonly FileDiff[] => allItsOwn(read) ? [] : mergeOf(read)?.files ?? []
export const notMergedTitle = (into: string): string => `Not in ${into} yet`
/** What the section of this conversation's commits is called for this read. */
export const committedTitle = (read: BranchRead): string => allItsOwn(read) ? notMergedTitle(mergeOf(read)!.into) : COMMITTED_TITLE
/** What a view with nothing in it says. Where work can be merged that is also how it looks once it all is. */
export const noChangesTitle = (read: BranchRead): string => allItsOwn(read) ? `No changes that ${mergeOf(read)!.into} does not have` : 'No changes yet'
/** The committed files of a read, none for every other answer. */
export const branchFiles = (read: BranchRead): readonly FileDiff[] => read && !('failed' in read) ? read.files : []

const COMMIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

/**
 * One read per store and per (conversation, folder), and only the latest:
 * views that ask while it is out share it, one that asks later reads the patch
 * again only when the start moved, and a new HEAD replaces the entry instead of
 * adding one.
 */
interface Read { readonly at: string; readonly read: Promise<BranchChanges | null>; /** Its answer, once there is one. */ last: BranchChanges | null | undefined }
const reads = new WeakMap<object, Map<string, Read>>()

/** The status word git's own header gives a file, in the vocabulary `git/status` uses. */
export const committedStatus = (diff: string): GitFileStatus['status'] =>
  /^new file mode /m.test(diff) ? 'added'
    : /^deleted file mode /m.test(diff) ? 'deleted'
      : /^rename from /m.test(diff) ? 'renamed'
        : 'modified'

/**
 * What `key` has committed in `root` up to `head`; null when no start can be
 * told, or `head` is not after it. Throws when it cannot be read. `before` is
 * the last answer for the same `head`: its patches are good while what they are
 * measured from is where it was. `plain` leaves the merge out of it: the
 * conversation's commits since it started, merged by now or not.
 */
export const readCommitted = async (store: AppStore, key: SessionKey, root: string, head: string, before: BranchChanges | null = null, plain = false): Promise<BranchChanges | null> => {
  const { runtime, id: sessionId } = splitSessionKey(key)
  const { sha, met } = await store.transport.request('session/reviewBase', { runtime, sessionId })
  const start = sha && COMMIT_ID.test(sha) ? sha : null
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
  const isBefore = async (ancestor: string, descendant: string): Promise<boolean> =>
    (await store.transport.request('git/isAncestor', { root, ancestor, descendant })).ancestor
  const from = async (base: string, extra: { readonly without?: string } = {}): Promise<readonly FileDiff[]> =>
    splitByFile((await store.transport.request('git/diffRange', { root, from: base, to: head, ...extra })).diff).filter(file => file.path)
  if (plain || !met || !COMMIT_ID.test(met.sha)) {
    if (!start || same(start, head)) return null
    if (before && !before.merge && before.base === start) return before
    return await isBefore(start, head) ? { base: start, start, head, files: await from(start) } : null
  }
  if (before?.merge?.base === met.sha && before.merge.into === met.into && before.start === start) return before
  const merge = { into: met.into, base: met.sha, files: same(met.sha, head) ? [] : await from(met.sha) }
  const all: BranchChanges = { base: met.sha, start, head, files: merge.files, merge }
  // Before the meeting place there is nobody's work but this conversation's to tell apart: the rest is merged, or came from there.
  if (merge.files.length === 0 || !start || same(start, met.sha) || await isBefore(start, met.sha) || !await isBefore(start, head)) return all
  // Another conversation's commits lie before this one's start. What it did since is told without what came in meanwhile;
  // where that cannot be told, none is claimed for it, and the whole branch is there to open.
  const own = same(start, head) ? [] : await from(start, { without: met.sha }).catch(() => [])
  return JSON.stringify(own) === JSON.stringify(merge.files) ? all : { ...all, base: start, files: own }
}

/**
 * `key` names the conversation, `root` the folder it works in, and `head` the
 * commit its checkout is on (`GitStatus.headSha`), which the caller has
 * already read; nothing is asked until all three are known.
 *
 * The start is only trusted while HEAD is after it. In a folder the
 * conversation shares, the person can check out another branch or reset, and
 * a two-dot diff from the start would then show that branch's difference as
 * this conversation's work; `git/isAncestor` keeps it out.
 *
 * The branch the work goes to moves without HEAD moving, a merge first of all.
 * So the start is asked for again when the worktrees are listed again, as after
 * a merge made here, and when `refresh` moves, for one made anywhere else.
 */
export const useBranchChanges = (key: SessionKey | null, root: string | null, head: string | null | undefined, requireCurrentHead = false, refresh = '', plain = false): BranchRead => {
  const store = useStore(), { worktrees } = useSnapshot()
  const [found, setFound] = useState<{ readonly scope: string; readonly id: string; readonly value: BranchChanges | BranchChangesFailed | null } | null>(null)
  const id = key && root && head && COMMIT_ID.test(head) ? JSON.stringify([key, root, head, plain]) : null
  // A new HEAD in the same folder keeps what is shown until its read lands, so a commit does not blink the section away.
  const scope = JSON.stringify([key, root, plain])
  useEffect(() => {
    if (!id || !key || !root || !head) return
    let live = true
    const cache = reads.get(store) ?? new Map<string, Read>()
    reads.set(store, cache)
    const held = cache.get(scope)?.at === id ? cache.get(scope) : undefined
    const last = held?.last
    const entry: Read = held && last === undefined ? held : { at: id, last: undefined,
      // One that had an answer keeps it over a look that got none.
      read: readCommitted(store, key, root, head, last, plain).catch((error: unknown) => { if (last !== undefined) return last; throw error }) }
    cache.set(scope, entry)
    entry.read.then(
      value => { entry.last = value; if (live) setFound({ scope, id, value }) },
      () => {
        if (cache.get(scope) === entry) cache.delete(scope)
        if (live) setFound({ scope, id, value: { failed: true } })
      },
    )
    return () => { live = false }
  }, [store, id, scope, key, root, head, worktrees, refresh, plain])
  if (!id) return null
  if (found?.scope === scope && (!requireCurrentHead || found.id === id)) return found.value
  return undefined
}

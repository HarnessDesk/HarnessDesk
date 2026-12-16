import { useEffect, useState } from 'react'

import { splitSessionKey, type GitFileStatus, type SessionKey } from '@harnessdesk/protocol'

import { splitByFile, type FileDiff } from '../editor'
import { useStore } from '../state/context'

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
 */
export interface BranchChanges {
  /** The commit the work started from. */
  readonly base: string
  /** HEAD when it was read. */
  readonly head: string
  /** Each file's part of `git diff base head`, paths relative to the repository's top. */
  readonly files: readonly FileDiff[]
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
/** The committed files of a read, none for every other answer. */
export const branchFiles = (read: BranchRead): readonly FileDiff[] => read && !('failed' in read) ? read.files : []

const COMMIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

/**
 * One read per store and per (conversation, folder), and only the latest:
 * a poll that finds HEAD where it was asks nothing, and a new HEAD replaces
 * the entry instead of adding one.
 */
const reads = new WeakMap<object, Map<string, { readonly at: string; readonly read: Promise<BranchChanges | null> }>>()

/** The status word git's own header gives a file, in the vocabulary `git/status` uses. */
export const committedStatus = (diff: string): GitFileStatus['status'] =>
  /^new file mode /m.test(diff) ? 'added'
    : /^deleted file mode /m.test(diff) ? 'deleted'
      : /^rename from /m.test(diff) ? 'renamed'
        : 'modified'

/**
 * `key` names the conversation, `root` the folder it works in, and `head` the
 * commit its checkout is on (`GitStatus.headSha`), which the caller has
 * already read; nothing is asked until all three are known.
 *
 * The start is only trusted while HEAD is after it. In a folder the
 * conversation shares, the person can check out another branch or reset, and
 * a two-dot diff from the start would then show that branch's difference as
 * this conversation's work; `git/isAncestor` keeps it out.
 */
export const useBranchChanges = (key: SessionKey | null, root: string | null, head: string | null | undefined, requireCurrentHead = false): BranchRead => {
  const store = useStore()
  const [found, setFound] = useState<{ readonly scope: string; readonly id: string; readonly value: BranchChanges | BranchChangesFailed | null } | null>(null)
  const id = key && root && head && COMMIT_ID.test(head) ? JSON.stringify([key, root, head]) : null
  // A new HEAD in the same folder keeps what is shown until its read lands, so a commit does not blink the section away.
  const scope = JSON.stringify([key, root])
  useEffect(() => {
    if (!id || !key || !root || !head) return
    let live = true
    const fresh = async (): Promise<BranchChanges | null> => {
      const { runtime, id: sessionId } = splitSessionKey(key)
      const { sha: base } = await store.transport.request('session/reviewBase', { runtime, sessionId })
      if (!base || !COMMIT_ID.test(base) || base.toLowerCase() === head.toLowerCase()) return null
      const { ancestor } = await store.transport.request('git/isAncestor', { root, ancestor: base, descendant: head })
      if (!ancestor) return null
      const { diff } = await store.transport.request('git/diffRange', { root, from: base, to: head })
      const files = splitByFile(diff).filter(file => file.path)
      return files.length > 0 ? { base, head, files } : null
    }
    const cache = reads.get(store) ?? new Map<string, { readonly at: string; readonly read: Promise<BranchChanges | null> }>()
    reads.set(store, cache)
    const held = cache.get(scope)
    const read = held?.at === id ? held.read : fresh()
    if (held?.at !== id) cache.set(scope, { at: id, read })
    read.then(
      value => { if (live) setFound({ scope, id, value }) },
      () => {
        if (cache.get(scope)?.read === read) cache.delete(scope)
        if (live) setFound({ scope, id, value: { failed: true } })
      },
    )
    return () => { live = false }
  }, [store, id, scope, key, root, head])
  if (!id) return null
  if (found?.scope === scope && (!requireCurrentHead || found.id === id)) return found.value
  return undefined
}

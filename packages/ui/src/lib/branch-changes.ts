import { useEffect, useState } from 'react'

import { splitSessionKey, type GitFileStatus, type SessionKey } from '@harnessdesk/protocol'

import { splitByFile, type FileDiff } from '../editor/diff'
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

const COMMIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

/** One read per (root, base, head) and per store: a poll that finds HEAD where it was asks nothing. */
const reads = new WeakMap<object, Map<string, Promise<string>>>()

/** The status word git's own header gives a file, in the vocabulary `git/status` uses. */
export const committedStatus = (diff: string): GitFileStatus['status'] =>
  /^new file mode /m.test(diff) ? 'added'
    : /^deleted file mode /m.test(diff) ? 'deleted'
      : /^rename from /m.test(diff) ? 'renamed'
        : 'modified'

/**
 * `key` names the conversation, `root` the folder it works in, and `head` the
 * commit its checkout is on (`GitStatus.headSha`), which the caller has
 * already read; nothing is asked until all three are known. Null when there is
 * nothing committed since the start, or no start can be told; undefined while
 * the first read for this conversation and folder is out.
 */
export const useBranchChanges = (key: SessionKey | null, root: string | null, head: string | null | undefined): BranchChanges | null | undefined => {
  const store = useStore()
  const [found, setFound] = useState<{ readonly scope: string; readonly value: BranchChanges | null } | null>(null)
  const id = key && root && head && COMMIT_ID.test(head) ? JSON.stringify([key, root, head]) : null
  // A new HEAD in the same folder keeps what is shown until its read lands, so a commit does not blink the section away.
  const scope = JSON.stringify([key, root])
  useEffect(() => {
    if (!id || !key || !root || !head) return
    let live = true
    const read = async (): Promise<BranchChanges | null> => {
      const { runtime, id: sessionId } = splitSessionKey(key)
      const { sha: base } = await store.transport.request('session/reviewBase', { runtime, sessionId })
      if (!base || !COMMIT_ID.test(base) || base.toLowerCase() === head.toLowerCase()) return null
      const cache = reads.get(store) ?? new Map<string, Promise<string>>()
      reads.set(store, cache)
      const at = JSON.stringify([root, base, head])
      const diff = cache.get(at) ?? store.transport.request('git/diffRange', { root, from: base, to: head }).then(result => result.diff)
      cache.set(at, diff)
      const text = await diff.catch((error: unknown) => { cache.delete(at); throw error })
      const files = splitByFile(text).filter(file => file.path)
      return files.length > 0 ? { base, head, files } : null
    }
    void read().then(value => { if (live) setFound({ scope, value }) }, () => { if (live) setFound({ scope, value: null }) })
    return () => { live = false }
  }, [store, id, scope, key, root, head])
  return !id ? null : found?.scope === scope ? found.value : undefined
}

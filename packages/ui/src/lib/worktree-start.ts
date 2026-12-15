import { useEffect, useState } from 'react'

import { canIsolateDraft } from './draft-isolation'
import { useSnapshot, useStore } from '../state/context'

/**
 * Where a draft's new worktree will start, said before it is made.
 *
 * A worktree is cut from the project's own repository, never from the
 * checkout the window happens to have open: asked from a conversation in a
 * feature worktree, the new one starts on the project's default branch. The
 * draft used to name the open worktree as its source, so a person expected
 * the feature's commits in it and found only the starting files
 * (M22). The host answers with the same rule it cuts by, so the ref and
 * commit shown are the ones the worktree gets.
 */
export interface WorktreeStart {
  /** The project's main checkout, the folder the worktree comes off. */
  readonly source: string
  /** The ref by its everyday name (`main`, `origin/main`), and its commit; undefined until git answers, null when it cannot. */
  readonly from: { readonly name: string; readonly sha: string } | null | undefined
}

/** The short form of a commit id, as git prints it. */
export const shortSha = (sha: string): string => sha.slice(0, 7)

/** `main · a1b2c3d`: the starting point in one line. */
export const startWords = (from: { readonly name: string; readonly sha: string }): string =>
  `${from.name} · ${shortSha(from.sha)}`

/**
 * The planned worktree's start for the draft in front, or null when the draft
 * is not going to cut one (a folder chosen, a hand-off carried, a session).
 */
export const useWorktreeStart = (drafting: boolean): WorktreeStart | null => {
  const store = useStore()
  const snapshot = useSnapshot()
  const place = snapshot.draftPlace
  const armed = drafting && place?.kind === 'worktree' ? place : null
  const automatic = drafting && place === null && !snapshot.draftHandoff?.cwd && canIsolateDraft(snapshot.workspace)
  const root = armed?.root ?? (automatic ? snapshot.workspace?.path ?? null : null)
  const base = armed?.base
  const fromDefault = armed ? Boolean(armed.fromDefault) : automatic
  const source = (root ? snapshot.worktrees.find((entry) => entry.isMain)?.path : undefined)
    ?? snapshot.workspace?.repo?.root ?? root
  // Asked again when the open folder's commit moves: a fetch or a commit on
  // the default branch moves where the next worktree starts.
  const freshness = snapshot.workspace?.git?.sha ?? null
  const [read, setRead] = useState<{ key: string; from: WorktreeStart['from'] } | null>(null)
  const key = root ? `${root}\n${base ?? ''}\n${fromDefault ? 1 : 0}\n${freshness ?? ''}` : null
  useEffect(() => {
    if (!root || key === null) return
    let current = true
    void store.worktreeStartingPoint(root, { ...(base ? { base } : {}), ...(fromDefault ? { fromDefault: true } : {}) })
      .then((from) => { if (current) setRead({ key, from: from ?? null }) })
    return () => { current = false }
  }, [store, root, base, fromDefault, key])
  if (!root || !source) return null
  return { source, from: read?.key === key ? read.from : undefined }
}

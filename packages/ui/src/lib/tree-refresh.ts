import { useEffect, useRef, useState } from 'react'

import { editOf, type GitStatus, type Turn } from '@harnessdesk/protocol'

import { useSnapshotSelector, useStore } from '../state/context'
import { isGitNotInstalled } from './git-view'

/**
 * Following the working tree for a screen that shows it (#2338).
 *
 * The host does not watch the tree — it watches agent rosters and git
 * metadata, and a recursive watch over a worktree with dependencies in it is
 * the expensive kind. An edit in the person's own editor ends with the window
 * coming back, which `useTreeRefresh` catches at once; a git command in the
 * app's own terminal happens with the window already in front, which its
 * interval catches. The interval runs only while the window is visible and
 * focused, so a hidden or background window reads nothing.
 */
export const TREE_POLL_MS = 10_000

/**
 * Every this many polls the diff is read even when the status is unchanged:
 * a formatter or `sed` in the app's own terminal rewriting a file that was
 * already modified changes the diff and not the status, and nothing else would
 * notice while the window stays in front.
 */
export const TREE_DIFF_EVERY = 3

export interface TreeRefresh {
  /** Moves on every reason to look again, the interval included. */
  readonly tick: number
  /** Moves only when the window came back: an edit outside the app is likeliest then. */
  readonly back: number
  /** Moves on every `TREE_DIFF_EVERY`th poll: time to read the diff whatever the status says. */
  readonly sweep: number
}

export const useTreeRefresh = (active: boolean, interval = TREE_POLL_MS): TreeRefresh => {
  const [state, setState] = useState<TreeRefresh>({ tick: 0, back: 0, sweep: 0 })
  const polls = useRef(0)
  useEffect(() => {
    if (!active) return
    const back = (): void => {
      if (document.visibilityState === 'visible') setState(before => ({ ...before, tick: before.tick + 1, back: before.back + 1 }))
    }
    const quiet = (): void => {
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return
      polls.current += 1
      const sweep = polls.current % TREE_DIFF_EVERY === 0
      setState(before => ({ ...before, tick: before.tick + 1, sweep: before.sweep + (sweep ? 1 : 0) }))
    }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    const timer = window.setInterval(quiet, interval)
    return () => {
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
      window.clearInterval(timer)
    }
  }, [active, interval])
  return state
}

/**
 * How many of a turn's edits have landed: a fileChange item, or an agent's
 * Write/Edit tool call, that is no longer running. A reason to read the tree
 * again in the middle of a turn — the agent has just written a file, and a
 * Changes view open beside it should not wait for the turn to end, or for the
 * person to do something else, to show it (blind test round 19, G4).
 */
export const landedEdits = (turn: Turn | undefined): number => {
  if (!turn) return 0
  let count = 0
  for (const item of turn.items) {
    const edit = item.type === 'fileChange' || editOf(item) !== null
    if (edit && 'status' in item && item.status !== 'inProgress') count += 1
  }
  return count
}

/** The earlier read when the new one says the same thing, so a quiet tree redraws nothing. */
export const keepIfSame = <T,>(before: T, next: T): T => JSON.stringify(before) === JSON.stringify(next) ? before : next

/** Which comparison is read: the unstaged changes, the staged ones, or both against the last commit. */
export type TreeView = boolean | 'uncommitted'

export interface WorkingTree {
  /** `undefined` until asked, `null` when it is not a repository or the first read failed. */
  readonly git: GitStatus | null | undefined
  readonly gitNotInstalled: boolean
  /** A newer status read is needed before the cached file list can be acted on. */
  readonly statusPending: boolean
  readonly treeDiff: string
  /** Which view `treeDiff` was read for. */
  readonly diffStaged: TreeView
  readonly diffState: 'reading' | 'read' | 'unavailable'
  /**
   * Moves at each moment the diff is read again however the status looks:
   * the window coming back, and every `TREE_DIFF_EVERY`th poll. A reader of
   * one file's diff from the other view keys on it, since `treeDiff` cannot
   * tell it that file changed.
   */
  readonly sweep: string
}

/**
 * The status and whole-tree diff of a root, read when `trigger` moves (a turn
 * ended, the view changed) and whenever the tree may have changed outside a
 * turn. Status is read first on every look; the diff follows only when the
 * status changed, when the window just came back, or on every
 * `TREE_DIFF_EVERY`th poll, because an edit to a file that was already
 * modified changes the diff and not the status. A failed status check can
 * keep the last answer for that trigger. A new turn or visit needs a new
 * answer. `polling` is off while a turn runs: its end already re-reads.
 */
export const useWorkingTree = (
  root: string | null,
  staged: TreeView,
  enabled: boolean,
  trigger: unknown,
  polling = true,
): WorkingTree => {
  const store = useStore()
  const { tick, back, sweep } = useTreeRefresh(enabled && root !== null && polling)
  // Read again after every merge, commit and removal the desk makes. The committed half of Changes follows it too
  // (`useBranchChanges`), so the two never disagree about where a file is.
  const worktrees = useSnapshotSelector(snapshot => snapshot.worktrees)
  const [statusRead, setStatusRead] = useState<{ root: string; key: string; back: number; status: GitStatus | null; gitNotInstalled?: boolean } | null>(null)
  const [diff, setDiff] = useState<{ root: string; staged: TreeView; text: string | null; pending: boolean } | null>(null)
  const last = useRef<{ root: string; status: GitStatus | null; force: string } | null>(null)
  const statusKey = JSON.stringify([root, trigger])
  const force = JSON.stringify([statusKey, staged, back, sweep])

  useEffect(() => {
    if (!enabled) {
      if (last.current) last.current = { ...last.current, force: '' }
      setStatusRead(before => before ? { ...before, key: '' } : before)
      return
    }
    if (!root) { last.current = null; setStatusRead(null); setDiff(null); return }
    let cancelled = false
    const run = async (): Promise<void> => {
      let status: GitStatus | null
      try {
        status = await store.transport.request('git/status', { root })
      } catch (error) {
        if (!cancelled) {
          const gitNotInstalled = isGitNotInstalled(error)
          setStatusRead(before => keepIfSame(before, { root, key: statusKey, back, gitNotInstalled,
            status: !gitNotInstalled && before?.key === statusKey ? before.status : null }))
          if (gitNotInstalled) { last.current = null; setDiff(null) }
          else setDiff(before => before?.pending ? { ...before, text: null, pending: false } : before)
        }
        return
      }
      if (cancelled) return
      const known = last.current?.root === root ? last.current : null
      const kept = known ? keepIfSame(known.status, status) : status
      setStatusRead(before => keepIfSame(before, { root, key: statusKey, back, status: kept }))
      if (known && kept === known.status && known.force === force) return
      last.current = { root, status: kept, force: '' }
      setDiff(before => keepIfSame(before, {
        root, staged, pending: true, text: before?.root === root && before.staged === staged ? before.text : null,
      }))
      try {
        const result = await store.transport.request('git/diff', { root, ...(staged === 'uncommitted' ? { uncommitted: true } : staged ? { staged: true } : {}) })
        if (cancelled) return
        const next = { root, staged, text: result.diff, pending: false }
        setDiff(before => keepIfSame(before, next))
        last.current = { root, status: kept, force }
      } catch {
        if (cancelled) return
        setDiff({ root, staged, text: null, pending: false })
      }
    }
    void run()
    return () => { cancelled = true }
    // `tick` and `worktrees` are reasons to look again; `force` decides whether the diff follows.
  }, [enabled, root, staged, store, tick, worktrees, force, statusKey, back])

  const currentDiff = diff?.root === root ? diff : null
  const statusPending = root !== null && (statusRead?.key !== statusKey || statusRead.back !== back)
  const git = root === null ? null : statusRead?.root === root ? statusRead.status : undefined
  const diffState = currentDiff?.staged !== staged || currentDiff.pending ? 'reading'
    : currentDiff.text === null ? 'unavailable' : 'read'
  return { git, gitNotInstalled: statusRead?.root === root && statusRead.gitNotInstalled === true,
    treeDiff: currentDiff?.text ?? '', diffStaged: currentDiff?.staged ?? staged,
    diffState, statusPending, sweep: `${back}:${sweep}` }
}

/** True once a read has been out long enough to say so: an answer that lands at once never flashes a word. */
export const useSlowRead = (pending: boolean, after = 200): boolean => {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!pending) { setSlow(false); return }
    const timer = setTimeout(() => setSlow(true), after)
    return () => clearTimeout(timer)
  }, [pending, after])
  return pending && slow
}

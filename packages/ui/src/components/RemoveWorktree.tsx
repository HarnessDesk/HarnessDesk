import { useEffect, useState } from 'react'

import type { HostResult, Worktree } from '@harnessdesk/protocol'
import { isBusy } from '@harnessdesk/protocol'

import { ConfirmDialog, MiddleTruncate, Text } from '../design'
import { isPathInside } from '../lib/paths'
import { usePlaceName } from '../lib/session-branches'
import { useSnapshot, useStore } from '../state/context'
import { worktreeReviewNotice } from '../state/store'
import { BranchIcon } from './Icons'
import { IgnoredEntries, LostCommits, LOSES_THAT_PART, losesCommits, PartlyInGitFiles, UncommittedFiles, WorktreeProblem, describeUncommitted } from './WorktreeAlerts'

/**
 * Removing a worktree.
 *
 * The host refuses to remove one with uncommitted work unless told to force,
 * and this dialog is the only place that ever sends force: it fetches what
 * would be lost, lists every file, and makes discarding them a separate,
 * red, explicitly-labelled step. A clean worktree goes without ceremony.
 * The branch is never deleted — the host keeps it, and the dialog says so.
 *
 * The surface, the Escape key, the focus return and where the buttons go are
 * all `ConfirmDialog`'s problem now; what is left here is the only part that
 * is about worktrees.
 *
 * Nor does it draw anything of its own any more. Its sentences are the
 * dialog body's, and the files it would discard are the design system's
 * warning `Alert` — the one the bring-back dialog shows for the same fact.
 *
 * It also names what git ignores. `git worktree remove` deletes those without
 * being forced and `git status` counts none of them, so this dialog said
 * "only the checkout goes" over a folder holding an `.env` that was never in
 * git and could not be got back (#209).
 *
 * And the files Git calls clean without having all that is in them. The host
 * refuses to take those without a yes that names them, so the verb says it.
 *
 * And the commits that only Git's record of the worktree has, such as the
 * changes a stopped rebase set aside. Forced, they went without a word.
 */

/** The dialog body's paragraph rhythm, for the alerts set among its paragraphs. */
const RHYTHM = 'mb-3 last:mb-0'

export const RemoveWorktree = ({
  worktree,
  onClose,
}: {
  worktree: Worktree
  onClose: () => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const name = usePlaceName()(worktree)
  const [preview, setPreview] = useState<{ path: string; changes: HostResult<'worktree/changes'> & { stateId: string } } | null>(null)
  const [review, setReview] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const changes = preview?.path === worktree.path ? preview.changes : null
  // Asking for another review is about this dialog: once it is gone, by any way, there is nothing to review. A refusal
  // that says what to do first stays, since closing this is how one goes and does it.
  useEffect(() => () => store.withdrawNotice?.(worktreeReviewNotice(worktree.path)), [store, worktree.path])
  const blocked = changes?.removalBlocked

  useEffect(() => {
    let cancelled = false
    setError(null)
    void store.transport
      .request('worktree/changes', { path: worktree.path, forRemoval: true })
      .then((result) => {
        if (!result.stateId) throw new Error("Couldn't verify what this worktree holds.")
        if (!cancelled) setPreview({ path: worktree.path, changes: { ...result, stateId: result.stateId } })
      })
      .catch((thrown: unknown) => {
        if (!cancelled) setError(thrown instanceof Error ? thrown.message : String(thrown))
      })
    return () => {
      cancelled = true
    }
  }, [store, worktree.path, review])

  const dirty = changes !== null && changes.modified + changes.untracked > 0
  const partly = changes?.partlyInGit
  const commits = losesCommits(changes)
  // A conversation mid-turn in the worktree would lose whatever it writes after
  // the folder goes, so the removal waits for the turn to end.
  const working = [...snapshot.sessions.values()].some(
    (session) => isPathInside(session.cwd, worktree.path) && isBusy(session),
  )

  const remove = async (): Promise<void> => {
    if (!changes || blocked || busy || working) return
    setBusy(true)
    setError(null)
    try {
      const removed = await store.removeWorktree(worktree.path, dirty || commits, changes.stateId, ...(partly ? [partly.id] : []))
      if (removed === true) onClose()
      else if (removed === 'changed') {
        setPreview(null)
        setReview(value => value + 1)
      } else if (typeof removed === 'object') setError(removed.refused)
    } finally {
      setBusy(false)
    }
  }
  const discardLabel = 'Discard changes and remove'

  return (
    <ConfirmDialog
      title="Remove worktree"
      icon={<BranchIcon size={15} />}
      confirmLabel={dirty ? discardLabel : partly ? `Remove ${LOSES_THAT_PART}` : 'Remove worktree'}
      reserveConfirmLabel={discardLabel}
      reserveHeight
      tone="destructive"
      busyLabel={dirty ? 'Discarding…' : 'Removing…'}
      busy={busy}
      pending={changes === null || working || Boolean(blocked)}
      focusCancel={review > 0}
      onConfirm={() => void remove()}
      onCancel={onClose}
    >
      {/* The folder is the subject, so it stands on its own line above the
          sentence about it, rather than opening that sentence. A folder and a
          branch are names, so they are set in the interface's face, not the
          code face (docs/design.md); a long path gives way in its middle, so
          the worktree's own name at the end stays whole. The two lines are one
          paragraph, so the name sits on its sentence and the paragraphs after
          it keep the body's rhythm. */}
      <p>
        <Text as="span" role="subject">
          {name ? <span title={worktree.path}>{name}</span> : <MiddleTruncate>{worktree.path}</MiddleTruncate>}
        </Text>
        <br />
        {blocked ?? 'The folder goes, with anything git ignores in it.'}
        {!blocked && worktree.branch && ` Its branch, ${worktree.branch}, is kept either way.`}
      </p>

      {error && <WorktreeProblem className={RHYTHM}>{error}</WorktreeProblem>}

      {changes === null && !error && <p>Checking for unsaved work…</p>}

      {!blocked && working && (
        <p>
          A conversation in this worktree is still working. Remove it once its turn ends: the
          folder goes, and anything the turn writes after that goes with it.
        </p>
      )}

      {!blocked && changes !== null && !dirty && (!partly || (worktree.branch && changes.unpushedCommits > 0)) && (
        <p>
          {!partly && 'Nothing uncommitted.'}
          {worktree.branch && changes.unpushedCommits > 0 &&
            ` ${changes.unpushedCommits} commit${changes.unpushedCommits === 1 ? '' : 's'} on the branch ${
              changes.unpushedCommits === 1 ? 'has' : 'have'
            } not been pushed; the branch keeps ${changes.unpushedCommits === 1 ? 'it' : 'them'}.`}
        </p>
      )}

      {!blocked && changes && <PartlyInGitFiles className={RHYTHM} changes={changes} />}

      {!blocked && changes && <LostCommits className={RHYTHM} changes={changes} />}

      {!blocked && changes && <IgnoredEntries className={RHYTHM} changes={changes} />}

      {!blocked && dirty && changes && (
        <UncommittedFiles
          className={RHYTHM}
          changes={changes}
          title={`This would discard ${describeUncommitted(changes)}`}
        >
          Commit or stash them in the worktree first if you want to keep them. There is no undo
          for discarding.
        </UncommittedFiles>
      )}
    </ConfirmDialog>
  )
}

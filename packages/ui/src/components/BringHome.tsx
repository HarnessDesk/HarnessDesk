import { useEffect, useState } from 'react'

import { isBusy, type HostResult, type Worktree, type WorktreeChanges } from '@harnessdesk/protocol'

import { ConfirmDialog } from '../design'
import { isPathInside } from '../lib/paths'
import { useRuntime, useSnapshot, useStore } from '../state/context'
import { worktreeReviewNotice } from '../state/store'
import { HomeIcon } from './Icons'
import { IgnoredEntries, LOSES_THAT_PART, PartlyInGitFiles, UncommittedFiles, WorktreeProblem, describeUncommitted } from './WorktreeAlerts'

/**
 * Bringing a worktree's work back to the main checkout.
 *
 * Codex offers this, and it is the half of worktrees that was missing here:
 * a checkout cut for parallel work is a detour, and once the work is worth
 * keeping the person wants it in the folder they actually work in. The host
 * does it as a checkout, not a merge (`worktree/bringHome` says why), and
 * this dialog's job is to say — before anything moves — exactly what will:
 * which branch the main checkout leaves and which it takes, that the folder
 * goes and the branch stays, and what becomes of this conversation.
 *
 * Uncommitted work is the one thing that stops it, because the worktree has
 * to be removed before its branch can be checked out anywhere else. So the
 * tree is read first, and while there is work in it the move is not offered
 * at all: the dialog names the files and offers the one step that unblocks
 * it — asking the agent that made them to commit them, in this conversation,
 * where the message can be read before it goes. A file Git calls clean without
 * having all that is in it cannot be committed, so it is named, and the verb is
 * the yes to losing that part; the host holds it to the files named here.
 *
 * It draws with nothing of its own. The dialog body already sets and spaces
 * its sentences; the three things here that are not sentences — the files git
 * has not got, what git ignores, and a refusal — are the design system's
 * `Alert`, shared with the removal dialog through `WorktreeAlerts`.
 *
 * What git ignores is *named* rather than alluded to. This dialog used to say
 * the folder goes "with anything git ignores there, such as an .env file or
 * node_modules", which is a warning about a category; a person can only act on
 * the actual list, because it is the only thing that tells them whether there
 * is an `.env` here at all (#209).
 */

const COMMIT_ASK =
  'Commit the work in this worktree with a clear message, so it can be brought back to the main checkout. ' +
  'Nothing may be left uncommitted, so if something should not be committed, tell me what it is and ask before ' +
  'deleting it. Then tell me the commit hash.'

/** The dialog body's paragraph rhythm, for the alerts set among its paragraphs. */
const RHYTHM = 'mb-3 last:mb-0'

export const BringHome = ({ worktree, onClose }: { worktree: Worktree; onClose: () => void }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const runtime = useRuntime()
  const [changes, setChanges] = useState<HostResult<'worktree/changes'> | null>(null)
  const [unread, setUnread] = useState<string | null>(null)
  const [mainChanges, setMainChanges] = useState<WorktreeChanges | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(0)
  const main = snapshot.worktrees.find((entry) => entry.isMain)
  const folder = main?.path.split('/').filter(Boolean).at(-1) ?? 'the main checkout'
  const mainPath = main?.path ?? null
  // As it was just read: the list may be older, and the press carries this one.
  const branch = changes?.branch ?? worktree.branch

  useEffect(() => {
    let cancelled = false
    void store.transport
      .request('worktree/changes', { path: worktree.path })
      .then((result) => {
        if (!cancelled) setChanges(result)
      })
      .catch((thrown: unknown) => {
        if (!cancelled) setUnread(thrown instanceof Error ? thrown.message : String(thrown))
      })
    return () => {
      cancelled = true
    }
  }, [store, worktree.path, review])

  // Asking for another look is about this question: once the dialog is gone, by any way, there is nothing to review.
  useEffect(() => () => store.withdrawNotice?.(worktreeReviewNotice(worktree.path)), [store, worktree.path])

  // The main checkout's own uncommitted work comes along: `git checkout`
  // carries edits the two branches do not disagree about. Read so the dialog
  // can say so; a read that fails says nothing rather than something wrong.
  useEffect(() => {
    if (!mainPath) return
    let cancelled = false
    void store.transport
      .request('worktree/changes', { path: mainPath })
      .then((result) => {
        if (!cancelled) setMainChanges(result)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [store, mainPath])

  const dirty = changes !== null && changes.modified + changes.untracked > 0
  // Without the id nobody can hold the press to what is said here, so there is nothing to press but another look.
  const again = unread !== null || (changes !== null && !dirty && !changes.stateId)
  const partly = dirty || again ? undefined : changes?.partlyInGit
  const carried = mainChanges === null ? 0 : mainChanges.modified + mainChanges.untracked
  // A conversation mid-turn in the worktree would lose whatever it writes after
  // the folder goes, so the move waits for the turn to end.
  const working = [...snapshot.sessions.values()].some(
    (session) => isPathInside(session.cwd, worktree.path) && isBusy(session),
  )

  const look = (): void => {
    setChanges(null)
    setUnread(null)
    setReview((value) => value + 1)
  }

  const confirm = async (): Promise<void> => {
    if (again) return look()
    if (dirty) {
      // Into this conversation's composer, not sent: the person reads what
      // the agent is being asked to do before it does it.
      onClose()
      window.dispatchEvent(new CustomEvent('harnessdesk:compose', { detail: COMMIT_ASK }))
      return
    }
    setBusy(true)
    setRefused(null)
    const problem = await store.bringWorktreeHome(worktree.path, partly?.id, changes?.stateId)
    setBusy(false)
    if (problem === 'changed') look()
    else if (problem) setRefused(problem)
    else onClose()
  }

  return (
    <ConfirmDialog
      title="Bring it back to the main checkout"
      icon={<HomeIcon size={16} />}
      tone={partly ? 'destructive' : 'default'}
      confirmLabel={again ? 'Look again' : dirty ? `Ask ${runtime.presentation.name} to commit them` : partly ? `Bring it back ${LOSES_THAT_PART}` : 'Bring it back'}
      cancelLabel="Keep it there"
      busyLabel="Bringing it back…"
      busy={busy}
      pending={(changes === null && !again) || working}
      focusCancel={review > 0}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      <p>
        {folder} switches
        {main?.branch && (
          <>
            {' '}
            from {main.branch}
          </>
        )}{' '}
        to {branch}, with every commit made here. The
        worktree's folder is removed, and with it anything git ignores there; the branch is not.
      </p>

      {partly && changes && <PartlyInGitFiles className={RHYTHM} changes={changes} />}

      {changes && <IgnoredEntries className={RHYTHM} changes={changes} unread={changes.ignoredUnread} />}

      {mainChanges && carried > 0 && (
        <p>
          {folder} has {describeUncommitted(mainChanges)} not committed. Git carries{' '}
          {carried === 1 ? 'it' : 'them'} onto {branch}, or refuses the
          switch if {carried === 1 ? 'it clashes' : 'they clash'} with it.
        </p>
      )}

      {working && (
        <p>
          A conversation in this worktree is still working. Bring it back once its turn ends: the
          folder goes, and anything the turn writes after that goes with it.
        </p>
      )}

      {again && <WorktreeProblem className={RHYTHM}>{unread ?? 'HarnessDesk could not read all that goes with this worktree, so it stays where it is.'}</WorktreeProblem>}
      {changes === null && !unread && <p>Checking for uncommitted work…</p>}

      {changes !== null && !dirty && !again && (
        <p>
          This conversation cannot move with its folder, so a new one opens in {folder} carrying
          what happened here.
        </p>
      )}

      {dirty && changes && (
        <UncommittedFiles
          className={RHYTHM}
          changes={changes}
          title={`${describeUncommitted(changes)} not committed`}
        >
          The worktree's folder has to go for its branch to be checked out anywhere else, and
          uncommitted work would go with it. Commit it first.
        </UncommittedFiles>
      )}

      {refused && (
        <WorktreeProblem live className={RHYTHM}>
          {refused}
        </WorktreeProblem>
      )}
    </ConfirmDialog>
  )
}

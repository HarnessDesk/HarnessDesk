import { useState } from 'react'

import { ActionError, CodeText, DecisionNotice, type DecisionChoice } from '../design'

export type WorktreeGoneChoice = 'recreate' | 'copy' | 'archive'

const CHOICES: readonly DecisionChoice[] = [
  { id: 'recreate', label: 'Recreate worktree', primary: true },
  { id: 'copy', label: 'Open a copy in another folder', opens: true },
  { id: 'archive', label: 'Archive' },
]

/**
 * The card alone, for the preview rig and the tests.
 *
 * What a conversation says when its own worktree was removed but the branch
 * it worked on is still there (#2443). Where `FolderGone` can only offer a
 * copy elsewhere, this one can put the folder back: the branch keeps every
 * commit, so recreating the worktree from it is carrying on, not starting
 * over. With the branch gone too (`branchGone`) there is nothing to put back,
 * and Recreate is not offered. It sits where the composer would be, like every composer notice, and
 * fills in `DecisionNotice` with nothing of its own to draw.
 */
export const WorktreeGoneCard = ({
  branch,
  branchGone = false,
  busy = false,
  error = null,
  onChoose,
}: {
  readonly branch: string
  readonly branchGone?: boolean
  readonly busy?: boolean
  readonly error?: string | null
  readonly onChoose: (choice: WorktreeGoneChoice) => void
}) => (
  <DecisionNotice
    message="This conversation's worktree was removed."
    detail={<>Its branch <CodeText>{branch}</CodeText> {branchGone ? 'is gone too.' : 'still has every commit.'}</>}
    choices={branchGone ? CHOICES.filter(choice => choice.id !== 'recreate') : CHOICES}
    busy={busy}
    onChoose={(id) => onChoose(id as WorktreeGoneChoice)}
  >
    {error ? <ActionError>{error}</ActionError> : null}
  </DecisionNotice>
)

/** The card wired to the conversation: Recreate, a copy elsewhere, or Archive. */
export const WorktreeGone = ({
  branch,
  branchGone = false,
  onRecreate,
  onCopy,
  onArchive,
}: {
  readonly branch: string
  readonly branchGone?: boolean
  /** Resolves to the host's refusal in words, or null once the worktree is back. */
  readonly onRecreate: () => Promise<string | null>
  readonly onCopy: () => void
  readonly onArchive: () => void
}) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const choose = (choice: WorktreeGoneChoice): void => {
    if (choice === 'copy') return onCopy()
    if (choice === 'archive') return onArchive()
    setBusy(true)
    setError(null)
    void onRecreate().then((refused) => {
      setError(refused)
      setBusy(false)
    })
  }
  return <WorktreeGoneCard branch={branch} branchGone={branchGone} busy={busy} error={error} onChoose={choose} />
}

import { useCallback, useEffect, useState } from 'react'

import type { SessionBranch, SessionBranches } from '@harnessdesk/protocol'

import { ActionError, Button, Chip, CodeText, ConfirmDialog, Dialog, EmptyState, Note, Row, Rows } from '../design'
import { useStore } from '../state/context'
import { BranchIcon } from './Icons'

const said = (thrown: unknown): string => thrown instanceof Error ? thrown.message : String(thrown)

/** What a deletion refused, as one line per branch. */
const refusals = (refused: readonly { readonly branch: string; readonly reason: string }[]): string | null =>
  refused.length === 0 ? null : refused.map(row => row.reason).join(' ')

/**
 * The rows, without the dialog around them: the preview rig draws them from
 * placeholder data, and the tests drive them.
 *
 * A merged branch is one the main checkout's branch already has every commit
 * of, so deleting it loses nothing and asks nothing, with `git branch -d`'s
 * care. An unmerged branch holds work nothing else has; each one asks on its
 * own, and the answer is the confirmed `-D`.
 */
export const SessionBranchList = ({
  list,
  busy,
  onDeleteMerged,
  onDeleteOne,
}: {
  readonly list: SessionBranches
  readonly busy: boolean
  readonly onDeleteMerged: (branches: readonly SessionBranch[]) => void
  /** An unmerged branch, once the person has confirmed losing its commits. */
  readonly onDeleteOne: (branch: SessionBranch) => void
}) => {
  const [confirming, setConfirming] = useState<SessionBranch | null>(null)
  if (list.branches.length === 0) {
    return (
      <Rows>
        <EmptyState variant="row" icon={<BranchIcon size={15} />} title="No branches left behind"
          description="Every branch a conversation worked on still has its worktree, or is already gone." />
      </Rows>
    )
  }
  return (
    <>
      <Note>
        Branches conversations worked on whose worktrees are gone.{' '}
        {list.base ? <>Merged means <CodeText>{list.base}</CodeText> already has every commit on it.</> : 'The main checkout is not on a branch, so none counts as merged.'}
      </Note>
      <Rows aria-label="Session branches">
        {list.branches.map(branch => (
          <Row
            key={branch.name}
            kind="record"
            mark={<BranchIcon size={16} />}
            title={<span title={branch.conversation ? `From “${branch.conversation}”` : undefined}>{branch.name}</span>}
            titleChip={branch.merged ? <Chip tone="success">merged</Chip> : <Chip tone="neutral">not merged</Chip>}
            control={branch.merged
              ? <Button variant="secondary" size="sm" disabled={busy} onClick={() => onDeleteMerged([branch])}>Delete</Button>
              : <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirming(branch)}>Delete…</Button>}
          />
        ))}
      </Rows>
      {confirming && (
        <ConfirmDialog
          title="Delete an unmerged branch?"
          confirmLabel="Delete branch"
          tone="destructive"
          busy={busy}
          busyLabel="Deleting…"
          onCancel={() => setConfirming(null)}
          onConfirm={() => { onDeleteOne(confirming); setConfirming(null) }}
        >
          <CodeText>{confirming.name}</CodeText> has commits {list.base ? <CodeText>{list.base}</CodeText> : 'the main checkout'} does not have. They go with it.
        </ConfirmDialog>
      )}
    </>
  )
}

/** Every merged branch at once — the bulk half of the list, in the dialog's footer. Nothing when none is merged. */
export const DeleteMerged = ({ list, busy, onDelete }: {
  readonly list: SessionBranches | null
  readonly busy: boolean
  readonly onDelete: (branches: readonly SessionBranch[]) => void
}) => {
  const merged = list?.branches.filter(branch => branch.merged) ?? []
  if (merged.length === 0) return null
  return (
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => onDelete(merged)}>
      {merged.length === 1 ? 'Delete merged' : `Delete ${merged.length} merged`}
    </Button>
  )
}

/**
 * Session branches: the branches conversations' own worktrees were cut on,
 * once no worktree has them out — what archiving and Remove leave behind, so
 * that a conversation can be put back. Reached from History › Worktrees.
 * Only branches a conversation's worktree record names are listed; a branch
 * the person made is never one of them, and the host holds to that too.
 */
export const SessionBranchesDialog = ({ root, onDone }: { readonly root: string; readonly onDone: () => void }) => {
  const store = useStore()
  const [list, setList] = useState<SessionBranches | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try { setList(await store.transport.request('worktree/sessionBranches', { root })) }
    catch (thrown) { setError(said(thrown)) }
  }, [root, store])
  useEffect(() => { void load() }, [load])

  const remove = async (branches: readonly SessionBranch[], force: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await store.transport.request('worktree/deleteSessionBranches', {
        root, branches: branches.map(({ name, tip }) => ({ name, tip })), ...(force ? { force: true } : {}),
      })
      setError(refusals(result.refused))
    } catch (thrown) { setError(said(thrown)) }
    finally {
      await load()
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Session branches"
      icon={<BranchIcon size={16} />}
      size="lg"
      onClose={onDone}
      footer={<Button variant="default" onClick={onDone}>Done</Button>}
      footerAside={<DeleteMerged list={list} busy={busy} onDelete={branches => void remove(branches, false)} />}
    >
      {error && <ActionError>{error}</ActionError>}
      {list === null
        ? !error && <Note>Reading the repository…</Note>
        : <SessionBranchList list={list} busy={busy}
            onDeleteMerged={branches => void remove(branches, false)}
            onDeleteOne={branch => void remove([branch], true)} />}
    </Dialog>
  )
}

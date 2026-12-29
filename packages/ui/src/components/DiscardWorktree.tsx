import { useEffect, useState } from 'react'
import type { HostResult, SessionSummary } from '@harnessdesk/protocol'
import { staysOn } from '../lib/worktree-commit'
import { useStore } from '../state/context'
import { Button, ConfirmDialog, FormStack, MiddleTruncate, Note, Text } from '../design'
import { IgnoredEntries, LostCommits, PartlyInGitFiles, UncommittedFiles, describeUncommitted } from './WorktreeAlerts'

const said = (thrown: unknown): string => thrown instanceof Error ? thrown.message : String(thrown)

export const DiscardWorktree = ({ summary, onClose }: { summary: Pick<SessionSummary, 'runtime' | 'id' | 'worktree'>; onClose: () => void }) => {
  const store = useStore()
  const [preview, setPreview] = useState<HostResult<'session/worktreePreview'> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    void store.transport.request('session/worktreePreview', { runtime: summary.runtime, sessionId: summary.id })
      .then(value => { if (!cancelled) setPreview(value) })
      .catch(thrown => { if (!cancelled) setError(said(thrown)) })
    return () => { cancelled = true }
  }, [store, summary])
  const discard = async () => {
    if (!preview) return
    setBusy(true)
    try {
      const result = await store.transport.request('session/discardWorktree', { runtime: summary.runtime, sessionId: summary.id, stamp: preview.stamp })
      if (result.discarded) onClose()
      else { setPreview(result.preview ?? null); setError('The worktree changed. Review this list and confirm again.') }
    } catch (thrown) { setError(said(thrown)); setPreview(null) }
    finally { setBusy(false) }
  }
  const changes = preview?.changes, commit = preview?.commit, lost = commit && !commit.on
  return <ConfirmDialog title="Discard worktree?" confirmLabel={preview?.gone ? 'Clear' : 'Discard worktree'} busyLabel={preview?.gone ? 'Clearing…' : 'Discarding…'}
    tone={preview?.gone ? 'default' : 'destructive'} busy={busy} pending={!preview || !!lost} onConfirm={() => void discard()} onCancel={onClose}>
    <p><Text as="span" role="subject"><MiddleTruncate>{summary.worktree?.path ?? ''}</MiddleTruncate></Text><br />
      {preview?.gone ? `Its folder is gone already. This takes the worktree off the list. ${commit ? staysOn(commit) : 'The branch is kept.'}`
        : <>The folder and its uncommitted and ignored content go. {!preview || lost ? '' : commit ? `${staysOn(commit)} ` : 'The branch is kept. '}There is no undo.</>}</p>
    {error && <Note tone="bad">{error}</Note>}
    {error && !preview && <Button variant="outline" size="sm" onClick={() => {
      setError(null)
      void store.transport.request('session/worktreePreview', { runtime: summary.runtime, sessionId: summary.id })
        .then(setPreview).catch(thrown => setError(said(thrown)))
    }}>Review again</Button>}
    {!changes && !error && <p>Checking for unsaved work…</p>}
    {lost && <Note tone="warn">No branch or tag has its commit {commit.id}. Put a branch on it first to discard the worktree.</Note>}
    {preview?.holdsRepository && <Note tone="warn">This folder holds another repository. Discarding it can delete that repository and its local commits.</Note>}
    {changes && <FormStack>
      {changes.modified + changes.untracked > 0 && <UncommittedFiles changes={changes}
        title={`This would discard ${describeUncommitted(changes)}`}>Commit or stash them first to keep them.</UncommittedFiles>}
      <PartlyInGitFiles changes={changes} />
      <LostCommits changes={changes} />
      <IgnoredEntries changes={changes} />
    </FormStack>}
  </ConfirmDialog>
}

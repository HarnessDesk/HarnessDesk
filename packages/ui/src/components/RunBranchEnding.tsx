import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FlowBranchWork, LandedMerge } from '@harnessdesk/protocol'

import { ActionError, Banner, Button, ConfirmDialog, DiffRangeDialog } from '../design'
import { shortSha } from '../lib/git-refs'
import { sanitizeText } from '../lib/sanitize'
import { useTreeRefresh } from '../lib/tree-refresh'
import { useStore } from '../state/context'

/** The Git part of a finished Team's ending, alongside its Run actions. */
export const RunBranchEnding = ({ run, root, actions, fallback }: {
  run: string
  root: string
  actions: ReactNode
  fallback: ReactNode
}) => {
  const store = useStore()
  const [work, setWork] = useState<FlowBranchWork | null>(null)
  const [question, setQuestion] = useState<{ kind: 'merge' | 'diff'; work: FlowBranchWork } | null>(null)
  const [landed, setLanded] = useState<LandedMerge | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const merging = useRef(false)
  const { tick } = useTreeRefresh(work !== null && question === null)

  useEffect(() => {
    if (question || landed || !store.transport) return
    let current = true
    void store.transport.request('flow/branch-work', { run }).then(
      next => { if (current) setWork(next) },
      () => { if (current) setWork(null) },
    )
    return () => { current = false }
  }, [store, run, question, landed, tick])

  const merge = async (approved: FlowBranchWork): Promise<void> => {
    if (merging.current) return
    merging.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await store.transport.request('flow/branch-work/merge', { run, ...approved })
      setLanded(result)
      setWork(null)
      setQuestion(null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The merge could not be verified.')
    } finally {
      merging.current = false
      setBusy(false)
    }
  }

  if (landed) return <Banner measure="container" actions={actions}>The Team’s revision is on {sanitizeText(landed.branch)}.{landed.note && ` ${sanitizeText(landed.note)}`}</Banner>
  if (!work) return fallback
  return <>
    <Banner measure="container" actions={<>
      <Button size="sm" onClick={() => { setError(null); setQuestion({ kind: 'merge', work }) }}>Merge into {sanitizeText(work.destination)}…</Button>
      <Button size="sm" variant="outline" onClick={() => setQuestion({ kind: 'diff', work })}>Show diff</Button>
      {actions}
    </>}>
      The Team’s committed work is still on {sanitizeText(work.branch)}.
    </Banner>
    {question?.kind === 'diff' && <DiffRangeDialog root={root} from={question.work.base} to={question.work.revision} onDone={() => setQuestion(null)} />}
    {question?.kind === 'merge' && <ConfirmDialog title={`Merge into ${sanitizeText(question.work.destination)}`} confirmLabel="Merge"
      cancelLabel="Cancel" busy={busy} busyLabel="Merging…" onConfirm={() => void merge(question.work)} onCancel={() => setQuestion(null)}>
      <p>Merge revision {shortSha(question.work.revision)} from {sanitizeText(question.work.branch)} into {sanitizeText(question.work.destination)}.</p>
      {error && <ActionError action={{ label: 'Open Changes', onSelect: () => {
        setQuestion(null)
        store.openChangesFor(root)
      } }}>{sanitizeText(error)}</ActionError>}
    </ConfirmDialog>}
  </>
}

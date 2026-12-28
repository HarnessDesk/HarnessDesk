import { useEffect, useMemo, useRef, useState } from 'react'
import type { HostResult, SessionSummary } from '@harnessdesk/protocol'
import { Button, Chip, ConfirmDialog, InlineParts, Note, NoteList, Row, Rows, RowValue, Section } from '../design'
import { sessionLabel } from '../lib/sessions'
import { sanitizeText } from '../lib/sanitize'
import { storageSize } from '../lib/storage-size'
import { useSnapshot, useStore } from '../state/context'

type Review = HostResult<'session/keptWorktreeReview'>
type Candidate = { summary: SessionSummary; path: string; stamp: string; bytes: number }
type Problem = { candidate: Candidate; reason: string; outcome: 'checking' | 'kept' | 'unconfirmed' | 'not-sent' }
type BatchResult = { discarded: number; total: number; problems: readonly Problem[] }
const labelOf = (summary: SessionSummary) => sessionLabel(summary.title, summary.preview)
const pointerOf = (summary: SessionSummary) => ({ runtime: summary.runtime, sessionId: summary.id })
const countOf = (count: number) => `${count} ${count === 1 ? 'worktree' : 'worktrees'}`
const totalOf = (rows: readonly Candidate[]) => storageSize(rows.reduce((sum, row) => sum + row.bytes, 0))

export const ArchiveKeptWorktrees = ({ sessions, active, onReview, onDiscarded }: {
  sessions: readonly SessionSummary[]
  active: boolean
  onReview: (summary: SessionSummary) => void
  onDiscarded: (paths: ReadonlySet<string>) => void
}) => {
  const store = useStore()
  const { status: connection } = useSnapshot()
  const kept = useMemo(() => {
    const folders = new Map<string, SessionSummary>()
    for (const row of sessions) if (row.worktree?.state === 'kept' && !folders.has(row.worktree.path)) {
      folders.set(row.worktree.path, row)
    }
    return [...folders].map(([path, summary]) => ({ path, summary }))
  }, [sessions])
  const [reviews, setReviews] = useState<{ kept: typeof kept; byPath: ReadonlyMap<string, Review | null> }>()
  const [confirmed, setConfirmed] = useState<readonly Candidate[] | null>(null)
  const [result, setResult] = useState<BatchResult | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const running = useRef(false)

  useEffect(() => {
    if (!active || running.current || !kept.length) return
    const readLifetime = new AbortController()
    let next = 0
    const byPath = new Map<string, Review | null>()
    setReviews({ kept, byPath: new Map() })
    const read = async () => {
      while (!readLifetime.signal.aborted && next < kept.length) {
        const { path, summary } = kept[next++]!
        const signal = AbortSignal.any([readLifetime.signal, AbortSignal.timeout(30_000)])
        const review = await store.transport.request('session/keptWorktreeReview', pointerOf(summary), { signal }).catch(() => null)
        if (readLifetime.signal.aborted) return
        byPath.set(path, review)
        setReviews({ kept, byPath: new Map(byPath) })
      }
    }
    void read()
    void read()
    return () => readLifetime.abort()
  }, [active, kept, store])

  useEffect(() => {
    if (!active && !running.current) setConfirmed(null)
  }, [active])

  useEffect(() => {
    if (connection !== 'open' || !result?.problems.some(problem => problem.outcome === 'checking')) return
    const lifetime = new AbortController()
    const reconcile = async () => {
      const removed = new Set<string>()
      const problems: Problem[] = []
      for (const problem of result.problems) {
        if (problem.outcome !== 'checking') { problems.push(problem); continue }
        const { candidate } = problem
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)])
        const state = await store.transport.request('session/discardWorktreeStatus',
          { ...pointerOf(candidate.summary), path: candidate.path }, { signal }).catch(() => 'unknown' as const)
        if (lifetime.signal.aborted || store.getSnapshot().status !== 'open') return
        if (state === 'removed') removed.add(candidate.path)
        else problems.push({ ...problem, outcome: state === 'kept' ? 'kept' : 'unconfirmed' })
      }
      setResult({ ...result, discarded: result.discarded + removed.size, problems })
      if (removed.size) onDiscarded(removed)
    }
    void reconcile()
    return () => lifetime.abort()
  }, [connection, onDiscarded, result, store])

  const byPath = reviews?.kept === kept ? reviews.byPath : undefined
  const candidates = kept.flatMap(({ path, summary }) => {
    const review = byPath?.get(path)
    return review?.stamp && review.bytes !== null ? [{ path, summary, stamp: review.stamp, bytes: review.bytes }] : []
  })
  const discard = async () => {
    if (!confirmed || running.current) return
    running.current = true
    setProgress(0)
    setResult(null)
    const removed = new Set<string>()
    const problems: Problem[] = []
    for (const candidate of confirmed) {
      if (store.getSnapshot().status !== 'open') {
        problems.push({ candidate, outcome: 'not-sent', reason: 'The desk is disconnected.' })
      } else {
        try {
          await store.transport.request('session/discardIgnoredWorktree', { ...pointerOf(candidate.summary), stamp: candidate.stamp })
          removed.add(candidate.path)
        } catch (error) {
          problems.push({ candidate, outcome: (error as { unanswered?: boolean } | null)?.unanswered === true ? 'checking' : 'unconfirmed',
            reason: sanitizeText(error instanceof Error ? error.message : String(error)) })
        }
      }
      setProgress(removed.size + problems.length)
    }
    running.current = false
    setProgress(null)
    setConfirmed(null)
    setResult({ discarded: removed.size, total: confirmed.length, problems })
    onDiscarded(removed)
  }

  if (!kept.length && !result && !confirmed) return null
  return (
    <Section title="Kept worktrees" action={kept.length > 0 &&
      <Button variant="outline" size="sm"
        disabled={!candidates.length || progress !== null || result?.problems.some(problem => problem.outcome === 'checking')}
        onClick={() => setConfirmed(candidates)}>
        {candidates.length ? `Discard ${candidates.length} · ${totalOf(candidates)}…` : 'Discard'}
      </Button>}>
      {result && <Note tone={result.problems.length ? 'warn' : undefined} role="status">
        {result.problems.length ? `${result.discarded} of ${countOf(result.total)} discarded` : `${countOf(result.discarded)} discarded`}
        {result.problems.length > 0 && <NoteList>
          {result.problems.map(({ candidate, reason, outcome }) => <li key={candidate.path} title={reason}>
            {labelOf(candidate.summary)} · {outcome === 'checking' ? 'Checking discard' : outcome === 'kept' ? 'Kept'
              : outcome === 'not-sent' ? 'Not sent' : reason.startsWith('The worktree changed') ? 'Worktree changed' : 'Discard unconfirmed'}
          </li>)}
        </NoteList>}
      </Note>}
      <Rows>
        {kept.map(({ path, summary }) => {
          const review = byPath?.get(path)
          const status = review === undefined ? 'Checking…' : review === null ? 'Unavailable'
            : review.modified ? 'Uncommitted changes' : review.detached ? 'Detached'
            : review.ignored && !review.holdsRepository ? 'Only ignored files' : null
          const chips = (status || review?.inUse || review?.holdsRepository) && <InlineParts>
            {status && <Chip size="sm" tone={review?.modified || review?.detached ? 'warning' : 'neutral'}>{status}</Chip>}
            {review?.holdsRepository && <Chip size="sm" tone="warning">Holds another repository</Chip>}
            {review?.inUse && <Chip size="sm" tone="neutral">In use</Chip>}
          </InlineParts>
          return <Row key={path} kind="record" title={labelOf(summary)} tooltip={path}
            titleChip={chips} control={<>
              <RowValue numeric>{review?.bytes != null ? storageSize(review.bytes)
                : <span title={review === undefined ? 'Measuring size' : 'Size unavailable'}>—</span>}</RowValue>
              <Button variant="outline" size="sm" aria-label={`Review ${labelOf(summary)} worktree`}
                disabled={progress !== null || review?.inUse} onClick={() => onReview(summary)}>Review</Button>
            </>} />
        })}
      </Rows>
      {active && confirmed && <ConfirmDialog title={`Discard ${countOf(confirmed.length)}?`}
        tone="destructive" confirmLabel={`Discard ${confirmed.length}`} busy={progress !== null} busyLabel="Discarding…"
        onCancel={() => setConfirmed(null)} onConfirm={() => void discard()}>
        <p>The folders take about {totalOf(confirmed)}. Their branches are kept.</p>
        {progress !== null && <p role="status">{progress} of {confirmed.length} checked</p>}
      </ConfirmDialog>}
    </Section>
  )
}

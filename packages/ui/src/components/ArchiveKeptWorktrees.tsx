import { useEffect, useMemo, useRef, useState } from 'react'
import type { HostResult, SessionSummary } from '@harnessdesk/protocol'
import { Button, Chip, ConfirmDialog, InlineParts, Note, NoteList, Row, Rows, RowValue, Section } from '../design'
import { sessionLabel } from '../lib/sessions'
import { storageSize } from '../lib/storage-size'
import { useSnapshot, useStore } from '../state/context'
import { countOf, discardKept, pointerOf, saidOf, setDiscardBatch, showDiscardBatch, useDiscardBatch, type DiscardProblem, type KeptWorktree } from '../state/kept-worktrees'

type Review = HostResult<'session/keptWorktreeReview'>
const labelOf = (summary: SessionSummary) => sessionLabel(summary.title, summary.preview)
const totalOf = (rows: readonly KeptWorktree[]) => storageSize(rows.reduce((sum, row) => sum + row.bytes, 0))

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
  const [confirmed, setConfirmed] = useState<readonly KeptWorktree[] | null>(null)
  const batch = useDiscardBatch(store)
  const running = batch?.running === true
  const result = running ? null : batch
  // What the batch still holds. Reading one of these again would only race its removal.
  const held = useMemo(() => new Set(running ? batch.worktrees.map(one => one.path) : []), [running, batch?.worktrees])
  const known = useRef<ReadonlyMap<string, Review | null>>(new Map())

  useEffect(() => active ? showDiscardBatch(store) : undefined, [active, store])

  useEffect(() => {
    if (!active || !kept.length) return
    const readLifetime = new AbortController()
    let next = 0
    // A folder that goes changes the list. The others were just read, so they wait for the end of the batch.
    const byPath = new Map<string, Review | null>(running ? known.current : [])
    const unread = kept.filter(({ path }) => !byPath.has(path) && !held.has(path))
    const say = () => { known.current = new Map(byPath); setReviews({ kept, byPath: known.current }) }
    say()
    const read = async () => {
      while (!readLifetime.signal.aborted && next < unread.length) {
        const { path, summary } = unread[next++]!
        const signal = AbortSignal.any([readLifetime.signal, AbortSignal.timeout(30_000)])
        const review = await store.transport.request('session/keptWorktreeReview', pointerOf(summary), { signal }).catch(() => null)
        if (readLifetime.signal.aborted) return
        byPath.set(path, review)
        say()
      }
    }
    void read()
    void read()
    return () => readLifetime.abort()
  }, [active, kept, store, running, held])

  useEffect(() => {
    if (!active) setConfirmed(null)
  }, [active])

  const discarded = batch?.discarded
  useEffect(() => { if (discarded?.size) onDiscarded(discarded) }, [discarded, onDiscarded])

  useEffect(() => {
    if (connection !== 'open' || !result?.problems.some(problem => problem.outcome === 'checking')) return
    const lifetime = new AbortController()
    const reconcile = async () => {
      const removed = new Set<string>()
      const problems: DiscardProblem[] = []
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
      setDiscardBatch(store, { ...result, discarded: removed.size ? new Set([...result.discarded, ...removed]) : result.discarded, problems })
    }
    void reconcile()
    return () => lifetime.abort()
  }, [connection, result, store])

  const byPath = reviews?.kept === kept ? reviews.byPath : undefined
  const candidates = kept.flatMap(({ path, summary }) => {
    const review = byPath?.get(path)
    return review?.stamp && review.bytes !== null ? [{ path, summary, stamp: review.stamp, bytes: review.bytes }] : []
  })
  const done = batch ? batch.discarded.size + batch.problems.length : 0

  if (!kept.length && !batch && !confirmed) return null
  return (
    <Section title="Kept worktrees" action={(running || kept.length > 0) &&
      <Button variant="outline" size="sm"
        disabled={!candidates.length || running || result?.problems.some(problem => problem.outcome === 'checking')}
        onClick={() => setConfirmed(candidates)}>
        {running ? `Discarding ${Math.min(done + 1, batch.worktrees.length)} of ${batch.worktrees.length}…`
          : candidates.length ? `Discard ${candidates.length} · ${totalOf(candidates)}…` : 'Discard'}
      </Button>}>
      {result && <Note tone={result.problems.length ? 'warn' : undefined} role="status">
        {saidOf(result)}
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
                disabled={held.has(path) || review?.inUse} onClick={() => onReview(summary)}>Review</Button>
            </>} />
        })}
      </Rows>
      {active && confirmed && <ConfirmDialog title={`Discard ${countOf(confirmed.length)}?`}
        tone="destructive" confirmLabel={`Discard ${confirmed.length}`}
        onCancel={() => setConfirmed(null)} onConfirm={() => { setConfirmed(null); void discardKept(store, confirmed) }}>
        <p>The folders take about {totalOf(confirmed)}. Their branches are kept.</p>
      </ConfirmDialog>}
    </Section>
  )
}

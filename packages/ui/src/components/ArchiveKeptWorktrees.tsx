import { useEffect, useMemo, useRef, useState } from 'react'
import type { HostResult, SessionSummary, StorageUsage } from '@harnessdesk/protocol'
import { Button, Chip, ConfirmDialog, InlineParts, Note, NoteList, Row, Rows, RowValue, Section } from '../design'
import { sessionLabel } from '../lib/sessions'
import { storageSize } from '../lib/storage-size'
import { useSnapshot, useStore } from '../state/context'
import { countOf, discardKept, pointerOf, saidOf, setDiscardBatch, showDiscardBatch, stopDiscarding, useDiscardBatch, type DiscardProblem, type KeptWorktree } from '../state/kept-worktrees'

type Review = HostResult<'session/keptWorktreeReview'>
const labelOf = (summary: SessionSummary) => sessionLabel(summary.title, summary.preview)
/** What is only in the folder, as short as a chip: two names and how many more. */
const ownOf = ({ own, ownCount }: Review) => `${own.slice(0, 2).join(', ')}${ownCount > 2 ? ` +${ownCount - 2}` : ''}`
/** What they take together, as far as it is known. */
const totalOf = (rows: readonly KeptWorktree[]): { readonly size: string; readonly all: boolean } | null => {
  const known = rows.flatMap(row => row.bytes === null ? [] : [row.bytes])
  return known.length ? { size: storageSize(known.reduce((sum, bytes) => sum + bytes, 0)), all: known.length === rows.length } : null
}
const amountOf = (rows: readonly KeptWorktree[]): string => { const total = totalOf(rows); return total ? ` · ${total.all ? '' : 'at least '}${total.size}` : '' }
const sizeOf = (rows: readonly KeptWorktree[]): string => { const total = totalOf(rows); return total ? `, ${total.all ? 'about' : 'at least'} ${total.size}` : '' }
type Kept = readonly { readonly path: string; readonly summary: SessionSummary; readonly label: string }[]
const namesOf = (kept: Kept): string => JSON.stringify(kept.map(({ path, label, summary }) => [path, label, summary.runtime, summary.id]))

export const ArchiveKeptWorktrees = ({ sessions, active, arrive, onReview, onDiscarded }: {
  sessions: readonly SessionSummary[]
  active: boolean
  /** Somebody asked for this list: bring it into view. */
  arrive: boolean
  onReview: (summary: SessionSummary) => void
  onDiscarded: (paths: ReadonlySet<string>) => void
}) => {
  const store = useStore()
  const { status: connection } = useSnapshot()
  const last = useRef<Kept>([])
  const kept = useMemo((): Kept => {
    // A writer and its reader share one folder, and it is discarded for both.
    const folders = new Map<string, SessionSummary[]>()
    for (const row of sessions) if (row.worktree?.state === 'kept') folders.set(row.worktree.path, [...folders.get(row.worktree.path) ?? [], row])
    const next = [...folders].map(([path, rows]) => ({ path, summary: rows[0]!, label: rows.map(labelOf).join(', ') }))
    // The archive is read again on every change of the index. The same folders are not looked into again for that.
    return last.current = namesOf(next) === namesOf(last.current) ? last.current : next
  }, [sessions])
  const [byPath, setReviews] = useState<ReadonlyMap<string, Review | null>>(new Map())
  const [usage, setUsage] = useState<StorageUsage['worktrees'] | null>(null)
  const sizes = useMemo(() => new Map(usage?.sizes.map(({ path, bytes }) => [path, bytes])), [usage])
  /** Moves when the window comes back: the person may have changed a folder elsewhere. */
  const [back, setBack] = useState(0)
  const [confirmed, setConfirmed] = useState<readonly KeptWorktree[] | null>(null)
  const batch = useDiscardBatch(store)
  const running = batch?.running === true
  const result = running ? null : batch
  // What the batch still holds. Reading one of these again would only race its removal.
  const held = useMemo(() => new Set(running ? batch.worktrees.map(one => one.path) : []), [running, batch?.worktrees])
  const known = useRef<ReadonlyMap<string, Review | null>>(new Map())

  useEffect(() => active ? showDiscardBatch(store) : undefined, [active, store])

  const any = kept.length > 0
  useEffect(() => {
    if (!active || !any) return
    let live = true, told = false
    const off = store.subscribeStorageUsage(usage => { told = true; setUsage(usage.worktrees) })
    void store.transport.request('storage/usage', {}).then(usage => { if (live && !told) setUsage(usage.worktrees) }).catch(() => {})
    const focus = (): void => setBack(was => was + 1)
    window.addEventListener('focus', focus)
    return () => { live = false; off(); window.removeEventListener('focus', focus) }
  }, [active, any, store])

  const here = useRef<HTMLElement>(null), arrived = useRef(false)
  useEffect(() => {
    if (!active || !arrive) { arrived.current = false; return }
    if (arrived.current || !here.current) return
    arrived.current = true
    here.current.scrollIntoView({ block: 'start' })
  }, [active, arrive, any])

  useEffect(() => {
    if (!active || !kept.length) return
    const readLifetime = new AbortController()
    let next = 0
    // A folder that goes changes the list. The others were just read, so they wait for the end of the batch.
    // What was read before stays on screen until it is read again.
    const paths = new Set(kept.map(({ path }) => path))
    const byPath = new Map([...known.current].filter(([path]) => paths.has(path)))
    const unread = kept.filter(({ path }) => !(running && byPath.has(path)) && !held.has(path))
    const say = () => { known.current = new Map(byPath); setReviews(known.current) }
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
  }, [active, kept, store, running, held, back])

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

  const candidates = kept.flatMap(({ path, summary, label }) => {
    const review = byPath.get(path)
    return review?.stamp ? [{ path, summary, label, stamp: review.stamp, bytes: sizes.get(path) ?? null }] : []
  })
  const done = batch ? batch.discarded.size + batch.problems.length : 0

  if (!kept.length && !batch && !confirmed) return null
  return (
    <Section ref={here} title="Kept worktrees" action={running ? <InlineParts>
      <RowValue numeric><span role="status">Discarding {Math.min(done + 1, batch.worktrees.length)} of {batch.worktrees.length}…</span></RowValue>
      <Button variant="outline" size="sm" disabled={batch.stopped} title="The folder in hand is finished first" onClick={() => stopDiscarding(store)}>{batch.stopped ? 'Stopping…' : 'Stop'}</Button>
    </InlineParts> : kept.length > 0 &&
      <Button variant="outline" size="sm"
        disabled={!candidates.length || result?.problems.some(problem => problem.outcome === 'checking')}
        onClick={() => setConfirmed(candidates)}>
        {candidates.length ? `Discard ${candidates.length}${amountOf(candidates)}…` : 'Discard'}
      </Button>}>
      {result && <Note tone={result.problems.length ? 'warn' : undefined} role="status">
        {saidOf(result)}
        {result.problems.length > 0 && <NoteList>
          {result.problems.map(({ candidate, reason, outcome }) => <li key={candidate.path} title={outcome === 'refused' ? candidate.path : reason}>
            {candidate.label} · {outcome === 'refused' ? reason : outcome === 'checking' ? 'Checking discard' : outcome === 'kept' ? 'Kept'
              : outcome === 'not-sent' ? 'Not sent' : 'Discard unconfirmed'}
          </li>)}
        </NoteList>}
      </Note>}
      <Rows>
        {kept.map(({ path, label, summary }) => {
          const review = byPath.get(path), bytes = sizes.get(path)
          const status = review === undefined ? 'Checking…' : review === null ? 'Unavailable'
            : review.unread ? review.unread[0]!.toUpperCase() + review.unread.slice(1) : (review.modified ? 'Uncommitted changes' : review.detached ? 'Detached' : null)
          const chips = (status || review?.ownCount || review?.inUse || review?.holdsRepository) && <InlineParts>
            {status && <Chip size="sm" tone={review ? 'warning' : 'neutral'}>{status}</Chip>}
            {!!review?.ownCount && <Chip size="sm" tone="warning" title={`Only here: ${review.own.join(', ')}${review.ownCount > review.own.length ? ` and ${review.ownCount - review.own.length} more` : ''}`}>{ownOf(review)}</Chip>}
            {review?.holdsRepository && <Chip size="sm" tone="warning">Holds another repository</Chip>}
            {review?.inUse && <Chip size="sm" tone="neutral">In use</Chip>}
          </InlineParts>
          return <Row key={path} kind="record" title={label} tooltip={path}
            titleChip={chips} control={<>
              <RowValue numeric>{bytes !== undefined ? storageSize(bytes)
                : <span title={!usage || usage.computing ? 'Measuring size' : 'Size unavailable'}>—</span>}</RowValue>
              <Button variant="outline" size="sm" aria-label={`Review ${label} worktree`}
                disabled={held.has(path) || review?.inUse} onClick={() => onReview(summary)}>Review</Button>
            </>} />
        })}
      </Rows>
      {active && confirmed && <ConfirmDialog title={`Discard ${countOf(confirmed.length)}?`}
        tone="destructive" confirmLabel={`Discard ${confirmed.length}`}
        onCancel={() => setConfirmed(null)} onConfirm={() => { setConfirmed(null); void discardKept(store, confirmed) }}>
        <p>They hold only packages and build output{sizeOf(confirmed)}. Their branches are kept.</p>
      </ConfirmDialog>}
    </Section>
  )
}

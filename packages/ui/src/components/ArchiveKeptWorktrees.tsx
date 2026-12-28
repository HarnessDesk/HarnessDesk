import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HostResult, SessionSummary, StorageUsage } from '@harnessdesk/protocol'
import { Button, Chip, ConfirmDialog, InlineParts, Note, NoteList, Row, Rows, RowValue, Section } from '../design'
import { countOf } from '../lib/archived'
import { sessionLabel } from '../lib/sessions'
import { storageSize } from '../lib/storage-size'
import { useSnapshot, useStore } from '../state/context'
import { AT_ONCE, discardKept, pointerOf, saidOf, setDiscardBatch, showDiscardBatch, stopDiscarding, useDiscardBatch, type DiscardProblem, type KeptWorktree } from '../state/kept-worktrees'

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
type Kept = readonly { readonly path: string; readonly summary: SessionSummary; readonly label: string; readonly steps: string }[]
/** What tells that its conversations have gone on since: a turn began or ended. */
const stepsOf = (rows: readonly SessionSummary[]): string => JSON.stringify(rows.map(({ status, updatedAt, lastCompletedAt }) => [status.type, updatedAt, lastCompletedAt]))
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
  const last = useRef<Kept>([]), steps = useRef<ReadonlyMap<string, string>>(new Map())
  const kept = useMemo((): Kept => {
    // A writer and its reader share one folder, and it is discarded for both.
    const folders = new Map<string, SessionSummary[]>()
    for (const row of sessions) if (row.worktree?.state === 'kept') folders.set(row.worktree.path, [...folders.get(row.worktree.path) ?? [], row])
    const next = [...folders].map(([path, rows]) => ({ path, summary: rows[0]!, label: rows.map(labelOf).join(', '), steps: stepsOf(rows) }))
    // The archive is read again on every change of the index. The same folders are not looked into again for that.
    steps.current = new Map(next.map(({ path, steps }) => [path, steps]))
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

  const here = useRef<HTMLElement>(null), action = useRef<HTMLButtonElement>(null), ended = useRef<HTMLParagraphElement>(null), arrived = useRef(false)
  useEffect(() => {
    if (!active || !arrive) { arrived.current = false; return }
    if (arrived.current || !here.current) return
    arrived.current = true
    here.current.scrollIntoView({ block: 'start' })
    // The keyboard comes along, or the next Tab would start at the top of the window.
    action.current?.focus({ preventScroll: true })
  }, [active, arrive, any])

  // The button stays the same one from Discard to Stop and back, and keeps the focus. Once nothing is left to discard
  // it is gone, and the focus goes to what is said in its place, unless the person is somewhere else by then.
  const pressed = useRef(false)
  useEffect(() => {
    if (running || !pressed.current) return
    pressed.current = false
    if (document.activeElement === document.body) (action.current ?? ended.current)?.focus({ preventScroll: true })
  }, [running])

  /** What each row's conversations had done when its folder was read. */
  const readAt = useRef(new Map<string, string>())
  const lookInto = useCallback(async ({ path, summary }: Kept[number], lifetime: AbortSignal): Promise<Review | null | undefined> => {
    readAt.current.set(path, steps.current.get(path) ?? '')
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)])
    const review = await store.transport.request('session/keptWorktreeReview', pointerOf(summary), { signal }).catch(() => null)
    return lifetime.aborted ? undefined : review
  }, [store])

  useEffect(() => {
    if (!active || !kept.length) return
    const readLifetime = new AbortController()
    let next = 0
    // A folder that goes changes the list. The others were just read, so they wait for the end of the batch.
    // What was read before stays on screen until it is read again.
    const paths = new Set(kept.map(({ path }) => path))
    const byPath = new Map([...known.current].filter(([path]) => paths.has(path)))
    const unread = kept.filter(({ path }) => !(running && byPath.has(path)) && !held.has(path))
    known.current = byPath
    setReviews(byPath)
    const read = async () => {
      while (!readLifetime.signal.aborted && next < unread.length) {
        const row = unread[next++]!, review = await lookInto(row, readLifetime.signal)
        if (review === undefined) return
        known.current = new Map(known.current).set(row.path, review)
        setReviews(known.current)
      }
    }
    for (let at = 0; at < AT_ONCE; at++) void read()
    return () => readLifetime.abort()
  }, [active, kept, lookInto, running, held, back])

  // A turn that ends changes what its folder holds, and lets go of one in use. Only those are looked into again.
  useEffect(() => {
    if (!active) return
    const lifetime = new AbortController(), open = new Set<string>()
    for (const row of kept) {
      const review = known.current.get(row.path)
      if (review === undefined || held.has(row.path) || !review?.inUse && readAt.current.get(row.path) === steps.current.get(row.path)) continue
      open.add(row.path)
      void lookInto(row, lifetime.signal).then(review => {
        if (review === undefined) return
        open.delete(row.path)
        known.current = new Map(known.current).set(row.path, review)
        setReviews(known.current)
      })
    }
    // Cut off by the next change, it is due again.
    return () => { lifetime.abort(); for (const path of open) readAt.current.delete(path) }
  }, [sessions]) // eslint-disable-line react-hooks/exhaustive-deps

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
  // One look at all of them, then one question: a number that grows under the pointer is not one to press.
  const looked = kept.filter(({ path }) => byPath.has(path)).length, looking = looked < kept.length
  const done = batch ? batch.discarded.size + batch.problems.length : 0

  if (!kept.length && !batch && !confirmed) return null
  return (
    <Section ref={here} title="Kept worktrees" action={(running || kept.length > 0) && <InlineParts>
      {running && <RowValue numeric><span role="status">Discarding {Math.min(done + 1, batch.worktrees.length)} of {batch.worktrees.length}…</span></RowValue>}
      <Button ref={action} variant="outline" size="sm" focusableWhenDisabled
        disabled={running ? batch.stopped : looking || !candidates.length || result?.problems.some(problem => problem.outcome === 'checking')}
        title={running ? 'The folders in hand are finished first' : undefined}
        onClick={() => running ? stopDiscarding(store) : setConfirmed(candidates)}>
        {running ? batch.stopped ? 'Stopping…' : 'Stop' : looking ? `Checking ${looked} of ${kept.length}…`
          : candidates.length ? `Discard ${candidates.length}${amountOf(candidates)}…` : 'Discard'}
      </Button>
    </InlineParts>}>
      {result && <Note ref={ended} tabIndex={-1} tone={result.problems.length ? 'warn' : undefined} role="status">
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
            : review.aside ? 'Could not be put back' : review.unread ? review.unread[0]!.toUpperCase() + review.unread.slice(1) : (review.modified ? 'Uncommitted changes' : review.detached ? 'Detached' : null)
          const chips = (status || review?.ownCount || review?.inUse || review?.holdsRepository) && <InlineParts>
            {status && <Chip size="sm" tone={review ? 'warning' : 'neutral'} title={review?.aside && review.unread}>{status}</Chip>}
            {!!review?.ownCount && <Chip size="sm" tone="warning" title={`Only here: ${review.own.join(', ')}${review.ownCount > review.own.length ? ` and ${review.ownCount - review.own.length} more` : ''}`}>{ownOf(review)}</Chip>}
            {review?.holdsRepository && <Chip size="sm" tone="warning">Holds another repository</Chip>}
            {review?.inUse && <Chip size="sm" tone="neutral">In use</Chip>}
          </InlineParts>
          return <Row key={path} kind="record" layout="record" title={label} tooltip={review?.aside ?? path}
            titleChip={chips} control={<>
              <RowValue numeric>{bytes !== undefined ? storageSize(bytes)
                : <span title={!usage || usage.computing ? 'Measuring size' : 'Size unavailable'}>—</span>}</RowValue>
              {review?.aside ? <Button variant="outline" size="sm" aria-label={`Open the folder of ${label}`} onClick={() => void store.revealWorktree(summary.runtime, summary.id)}>Open folder</Button>
                : <Button variant="outline" size="sm" aria-label={`Review ${label} worktree`}
                  disabled={held.has(path) || review?.inUse} onClick={() => onReview(summary)}>Review</Button>}
            </>} />
        })}
      </Rows>
      {active && confirmed && <ConfirmDialog title={`Discard ${countOf(confirmed.length)}?`}
        tone="destructive" confirmLabel={`Discard ${confirmed.length}`}
        onCancel={() => setConfirmed(null)} onConfirm={() => { pressed.current = true; setConfirmed(null); void discardKept(store, confirmed) }}>
        <p>They hold only packages and build output{sizeOf(confirmed)}. Their branches are kept.</p>
      </ConfirmDialog>}
    </Section>
  )
}

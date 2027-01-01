import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HostResult, StorageUsage } from '@harnessdesk/protocol'
import { Button, Chip, ConfirmDialog, InlineName, InlineParts, Note, NoteList, Row, Rows, RowValue, Section } from '../design'
import { countOf } from '../lib/archived'
import { runsSaid } from '../lib/runs-unseen'
import { sanitizeText } from '../lib/sanitize'
import { sessionLabel } from '../lib/sessions'
import { storageSize } from '../lib/storage-size'
import { stayOn, staysOn } from '../lib/worktree-commit'
import { useSnapshot, useStore } from '../state/context'
import { worktreeNotice } from '../state/store'
import { AT_ONCE, discardKept, keptInUse, pointerOf, saidOf, setDiscardBatch, showDiscardBatch, stopDiscarding, useDiscardBatch, type DiscardProblem, type KeptFor, type KeptWorktree } from '../state/kept-worktrees'

type Review = HostResult<'session/keptWorktreeReview'>
type InUse = HostResult<'session/keptWorktreesInUse'>
const labelOf = (summary: KeptFor) => sessionLabel(summary)
const titleOf = ({ title }: { readonly title: string | null }) => sessionLabel({ title })
/** How long one check may hold the button that waits for all of them. */
const PATIENCE_MS = 5_000
const FIRST = 2
/** How often the desk is asked which of them are in use. It knows without looking into a folder. */
const IN_USE_MS = 2_000
/** What Clear waits for: a commit of the project can be kept by a branch, and the rest is only named. */
const clearWaits = ({ own, commit }: Review): string => {
  const only = [...commit && !commit.on ? [`commit ${commit.id}`] : [], ...own]
  return only.every(name => /^commit \S+$/.test(name)) ? `Put a branch on ${only.join(', ')} first` : `Only Git’s record of it has ${only.join(', ')}`
}
/** Why one stays, in the words of a count: `5 with an .env`. */
const usedFor = (runs: Review['usedBy'][number]['runs']): string => !runs ? 'in use' : runs.kind === 'waits' ? 'waiting for your answer' : runs.kind === 'later' ? 'with a message set for later' : 'still running'
const staysFor = (review: Review | null): string => !review ? 'that could not be read' : review.usedBy.length ? usedFor(review.usedBy[0]!.runs)
  : review.gone ? 'with its folder gone'
  : review.terminal?.goes ? 'with an open terminal'
  : review.aside ? 'that could not be put back' : review.otherDisk ? 'with another disk in it' : review.own.some(path => /(?:^|\/)\.env[^/]*$/i.test(path)) ? 'with an .env'
  : review.modified ? 'with uncommitted work' : review.ownCount ? review.own.every(name => name.startsWith('commit ')) ? 'with commits on no branch' : 'with files only there'
  : review.holdsRepository ? 'with another repository' : review.commit && !review.commit.on ? 'on no branch' : review.terminal ? 'with an open terminal' : 'that could not be read'
/** The reasons with their numbers, the most common first. Each row says its own, so three are enough here. */
const reasonsOf = (reviews: readonly (Review | null)[]): string => {
  if (reviews.length === 1) return `1 stays: ${staysFor(reviews[0]!)}`
  const counts = new Map<string, number>()
  for (const why of reviews.map(staysFor)) counts.set(why, (counts.get(why) ?? 0) + 1)
  const sorted = [...counts].sort((a, b) => b[1] - a[1]), others = sorted.slice(3).reduce((sum, [, count]) => sum + count, 0)
  return `${reviews.length} stay: ${[...sorted.slice(0, 3).map(([why, count]) => `${count} ${why}`), ...(others ? [`${others} for other reasons`] : [])].join(', ')}`
}
const whyOf = ({ outcome, reason }: DiscardProblem): string => outcome === 'refused' ? reason : outcome === 'checking' ? 'Checking discard' : outcome === 'kept' ? 'Kept'
  : outcome === 'not-sent' ? 'Not sent' : 'Discard unconfirmed'
/** A reason that many have is said once, with their names. */
const byReason = (problems: readonly DiscardProblem[]): readonly (readonly [string, readonly DiscardProblem[]])[] => {
  const groups = new Map<string, DiscardProblem[]>()
  for (const problem of problems) groups.set(whyOf(problem), [...groups.get(whyOf(problem)) ?? [], problem])
  return [...groups]
}
/** What they take together, as far as it is known. */
const totalOf = (rows: readonly KeptWorktree[]): { readonly size: string; readonly all: boolean } | null => {
  const known = rows.flatMap(row => row.bytes === null ? [] : [row.bytes])
  return known.length ? { size: storageSize(known.reduce((sum, bytes) => sum + bytes, 0)), all: known.length === rows.length } : null
}
const amountOf = (rows: readonly KeptWorktree[]): string => { const total = totalOf(rows); return total ? ` · ${total.all ? '' : 'at least '}${total.size}` : '' }
const sizeOf = (rows: readonly KeptWorktree[]): string => { const total = totalOf(rows); return total ? `, ${total.all ? 'about' : 'at least'} ${total.size}` : '' }
type Kept = readonly { readonly path: string; readonly summary: KeptFor; readonly label: string; readonly steps: string }[]
/** What tells that its conversations have gone on since: a turn began or ended. */
const stepsOf = (rows: readonly KeptFor[]): string => JSON.stringify(rows.map(({ status, updatedAt, lastCompletedAt }) => [status?.type, updatedAt, lastCompletedAt]))
const namesOf = (kept: Kept): string => JSON.stringify(kept.map(({ path, label, summary }) => [path, label, summary.runtime, summary.id]))

export const ArchiveKeptWorktrees = ({ sessions, active, arrive, onReview, onDiscarded }: {
  sessions: readonly KeptFor[]
  active: boolean
  /** Somebody asked for this list: bring it into view. */
  arrive: boolean
  onReview: (summary: KeptFor) => void
  onDiscarded: (paths: ReadonlySet<string>) => void
}) => {
  const store = useStore()
  const { status: connection } = useSnapshot()
  const last = useRef<Kept>([]), steps = useRef<ReadonlyMap<string, string>>(new Map())
  const kept = useMemo((): Kept => {
    // A writer and its reader share one folder, and it is discarded for both.
    const folders = new Map<string, KeptFor[]>()
    for (const row of sessions) if (row.worktree?.state === 'kept') folders.set(row.worktree.path, [...folders.get(row.worktree.path) ?? [], row])
    const next = [...folders].map(([path, rows]) => ({ path, summary: rows[0]!, label: rows.map(labelOf).join(', '), steps: stepsOf(rows) }))
    // The archive is read again on every change of the index. The same folders are not looked into again for that.
    steps.current = new Map(next.map(({ path, steps }) => [path, steps]))
    return last.current = namesOf(next) === namesOf(last.current) ? last.current : next
  }, [sessions])
  const [reviews, setReviews] = useState<ReadonlyMap<string, Review | null>>(new Map())
  const [inUse, setInUse] = useState<InUse>([])
  /** What each folder holds as it was read, and who uses it as it is now. */
  const byPath = useMemo((): ReadonlyMap<string, Review | null> => {
    const users = new Map(inUse.map(({ path, usedBy }) => [path, usedBy]))
    return new Map([...reviews].map(([path, review]) => [path, review && !review.terminal && !review.aside && users.has(path) ? { ...review, usedBy: users.get(path)!, stamp: null } : review]))
  }, [reviews, inUse])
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

  // A new chat, a terminal or a Team in one of these folders changes nothing in the archive, so the desk is asked.
  const askInUse = useCallback((): void => {
    void keptInUse(store).then(rows => setInUse(was => JSON.stringify(was) === JSON.stringify(rows) ? was : rows)).catch(() => {})
  }, [store])
  useEffect(() => {
    if (!active || !any || running) return
    askInUse()
    const every = setInterval(askInUse, IN_USE_MS)
    return () => clearInterval(every)
  }, [active, any, running, sessions, askInUse])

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

  /** The ones whose check has gone on for too long to wait for. It goes on, and its answer still counts. */
  const [slow, setSlow] = useState<ReadonlySet<string>>(new Set())
  /** What each row's conversations had done when its folder was read. */
  const readAt = useRef(new Map<string, string>())
  const lookInto = useCallback(async ({ path, summary }: Kept[number], lifetime: AbortSignal): Promise<Review | null | undefined> => {
    readAt.current.set(path, steps.current.get(path) ?? '')
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30_000)])
    const patience = setTimeout(() => setSlow(was => new Set(was).add(path)), PATIENCE_MS)
    const review = await store.transport.request('session/keptWorktreeReview', pointerOf(summary), { signal }).catch(() => null)
    clearTimeout(patience)
    setSlow(was => was.has(path) ? new Set([...was].filter(one => one !== path)) : was)
    return lifetime.aborted ? undefined : review
  }, [store])
  /** The same, with the answer on its row. Whether there was one. */
  const look = useCallback(async (row: Kept[number], lifetime: AbortSignal): Promise<boolean> => {
    const review = await lookInto(row, lifetime)
    if (review === undefined) return false
    known.current = new Map(known.current).set(row.path, review)
    setReviews(known.current)
    return true
  }, [lookInto])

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
    let started = 0
    const start = (upTo: number): void => { for (; started < upTo; started++) void read() }
    const read = async () => {
      while (!readLifetime.signal.aborted && next < unread.length) {
        // One that hangs does not keep the next from being looked into.
        await Promise.race([look(unread[next++]!, readLifetime.signal), new Promise(resolve => setTimeout(resolve, PATIENCE_MS))])
        start(AT_ONCE)
      }
    }
    // Two first: six share the disk and the processors, and the first answer would come as late as the sixth.
    start(FIRST)
    const others = setTimeout(() => start(AT_ONCE), 1_000)
    return () => { clearTimeout(others); readLifetime.abort() }
  }, [active, kept, look, running, held, back])

  // A turn that ends changes what its folder holds, and lets go of one in use. Only those are looked into again.
  useEffect(() => {
    if (!active) return
    const lifetime = new AbortController(), open = new Set<string>()
    for (const row of kept) {
      const review = known.current.get(row.path)
      if (review === undefined || held.has(row.path) || !review?.usedBy.length && readAt.current.get(row.path) === steps.current.get(row.path)) continue
      open.add(row.path)
      void look(row, lifetime.signal).then(told => { if (told) open.delete(row.path) })
    }
    // Cut off by the next change, it is due again.
    return () => { lifetime.abort(); for (const path of open) readAt.current.delete(path) }
  }, [sessions]) // eslint-disable-line react-hooks/exhaustive-deps

  // One that came into use is read again, and so is one that was let go: something may have been left in it.
  useEffect(() => {
    if (!active) return
    const lifetime = new AbortController(), users = new Set(inUse.map(({ path }) => path))
    for (const row of kept) {
      const review = known.current.get(row.path)
      if (review && !held.has(row.path) && (users.has(row.path) ? review.stamp : review.usedBy.length || review.terminal)) void look(row, lifetime.signal)
    }
    return () => lifetime.abort()
  }, [inUse]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) setConfirmed(null)
  }, [active])

  // An open question loses what may not go any more. It never grows: that would be another question.
  useEffect(() => {
    const may = new Set(kept.filter(({ path }) => byPath.get(path)?.stamp).map(({ path }) => path))
    setConfirmed(was => {
      const left = was?.filter(({ path }) => may.has(path))
      return !left || left.length === was!.length ? was : left.length ? left : null
    })
  }, [byPath, kept])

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
    return review?.stamp && !review.gone ? [{ path, summary, label, stamp: review.stamp, bytes: sizes.get(path) ?? null, ...(review.commit ? { commit: review.commit } : {}), ...(review.reports ? { reports: review.reports } : {}) }] : []
  })
  const reports = [...new Set(confirmed?.flatMap(one => one.reports ?? []))]
  // One look at all of them, then one question: a number that grows under the pointer is not one to press.
  const looked = kept.filter(({ path }) => byPath.has(path)).length
  const late = kept.filter(({ path }) => !byPath.has(path) && slow.has(path)), looking = looked + late.length < kept.length
  /** Looked into, and not for the batch. */
  const staying = kept.filter(({ path }) => byPath.has(path) && (!byPath.get(path)?.stamp || byPath.get(path)?.gone))
  const [onlyStaying, setOnlyStaying] = useState(false)
  const filtered = onlyStaying && staying.length > 0
  const lateSaid = late.length === 1 ? `“${late[0]!.label}” is still being checked` : late.length ? `${late.length} are still being checked` : ''
  const staySaid = [staying.length > 0 && reasonsOf(staying.map(({ path }) => byPath.get(path) ?? null)), staying.length > 0 && late.length === 1 ? '1 is still being checked' : lateSaid].filter(Boolean).join('. ')

  /** Stop was pressed on their row, and the desk has not answered yet. */
  const [ending, setEnding] = useState<ReadonlySet<string>>(new Set())
  const stopUse = async (row: Kept[number], user: Parameters<typeof store.stopArchived>[0], terminal = false): Promise<void> => {
    setEnding(was => new Set(was).add(row.path))
    await store.stopArchived(user, terminal)
    // Whatever it left, the row says what is true now.
    await look(row, AbortSignal.timeout(30_000))
    setEnding(was => new Set([...was].filter(one => one !== row.path)))
  }
  /** Rows whose Clear was refused: what that said is settled once the row goes, by any way. */
  const refused = useRef(new Set<string>())
  useEffect(() => {
    for (const path of refused.current) {
      if (kept.some(row => row.path === path)) continue
      refused.current.delete(path)
      store.withdrawNotice?.(worktreeNotice(path))
    }
  }, [kept, store])
  /** One whose folder is gone: there is nothing to ask about, so a press takes it off the list. */
  const clear = async (row: Kept[number], { stamp, commit }: Review): Promise<void> => {
    if (!stamp) return
    setEnding(was => new Set(was).add(row.path))
    try {
      await store.transport.request('session/discardIgnoredWorktree', { ...pointerOf(row.summary), stamp })
      onDiscarded(new Set([row.path]))
      store.withdrawNotice?.(worktreeNotice(row.path))
      const branch = row.summary.worktree?.branch
      store.resultNotice('info', `Cleared the worktree of “${row.label}”. ${commit ? staysOn(commit) : `Its branch ${branch ? `${branch} ` : ''}is kept.`}`)
    } catch (error) {
      refused.current.add(row.path)
      store.resultNotice('warning', sanitizeText(error instanceof Error ? error.message : String(error)), undefined, undefined, worktreeNotice(row.path))
      await look(row, AbortSignal.timeout(30_000))
    }
    setEnding(was => new Set([...was].filter(one => one !== row.path)))
  }
  const done = batch ? batch.discarded.size + batch.problems.length : 0

  if (!kept.length && !batch && !confirmed) return null
  return (
    <Section ref={here} title="Kept worktrees" action={(running || kept.length > 0) && <InlineParts>
      {!running && staySaid && (staying.length > 0 && staying.length < kept.length
        ? <Button variant="outline" size="sm" aria-pressed={filtered} title={filtered ? 'Show all of them' : 'Show only the ones that stay'} onClick={() => setOnlyStaying(!filtered)}>{staySaid}</Button>
        : <RowValue>{staySaid}</RowValue>)}
      {running && <RowValue numeric><span role="status">Discarding {Math.min(done + 1, batch.worktrees.length)} of {batch.worktrees.length}…</span></RowValue>}
      {(running || looking || candidates.length > 0) && <Button ref={action} variant="outline" size="sm" focusableWhenDisabled
        disabled={running ? batch.stopped : looking || result?.problems.some(problem => problem.outcome === 'checking')}
        title={running ? 'The folders in hand are finished first' : undefined}
        onClick={() => { if (running) stopDiscarding(store); else { askInUse(); setConfirmed(candidates) } }}>
        {running ? batch.stopped ? 'Stopping…' : 'Stop' : looking ? `Checking ${looked} of ${kept.length}…`
          : `Discard ${candidates.length}${amountOf(candidates)}…`}
      </Button>}
    </InlineParts>}>
      {result && <Note ref={ended} tabIndex={-1} tone={result.problems.length ? 'warn' : undefined} role="status">
        {saidOf(result)}
        {result.problems.length > 0 && <NoteList>
          {byReason(result.problems).map(([why, problems]) => <li key={why} title={problems.map(({ candidate, outcome, reason }) => outcome === 'refused' ? candidate.path : reason).join('\n')}>
            {problems.map(({ candidate }) => candidate.label).join(', ')} · {why}
          </li>)}
        </NoteList>}
      </Note>}
      <Rows>
        {(filtered ? staying : kept).map(row => {
          const { path, label, summary } = row, review = byPath.get(path), bytes = sizes.get(path), user = review?.usedBy[0]
          const mine = user?.sessionId === summary.id && user.runtime === summary.runtime
          const status = review === undefined ? 'Checking…' : review === null ? 'Unavailable'
            : review.aside ? 'Could not be put back' : review.gone ? `Folder is gone${review.commit && !review.commit.on ? `, and commit ${review.commit.id} is on no branch` : ''}` : review.unread ? review.unread[0]!.toUpperCase() + review.unread.slice(1) : (review.modified ? 'Uncommitted changes' : review.commit && !review.commit.on ? `Commit ${review.commit.id} is on no branch` : null)
          const said = user?.runs && runsSaid(user.runs), others = review && review.usedBy.length > 1 ? `+${review.usedBy.length - 1}` : '', closes = user ? undefined : review?.terminal
          const chips = (status || review?.ownCount || user || closes || review?.holdsRepository) && <InlineParts>
            {status && <Chip size="sm" tone={review ? 'warning' : 'neutral'} title={review?.aside && review.unread}>{status}</Chip>}
            {!!review?.ownCount && <Chip size="sm" tone="warning" title={`Only here: ${review.own.join(', ')}${review.ownCount > review.own.length ? ` and ${review.ownCount - review.own.length} more` : ''}`}>
              <InlineName trail={review.ownCount > 2 && <span>+{review.ownCount - 2}</span>}>{review.own.slice(0, 2).join(', ')}</InlineName></Chip>}
            {review?.holdsRepository && <Chip size="sm" tone="warning">Holds another repository</Chip>}
            {user && <Chip size="sm" tone={user.runs?.kind === 'waits' ? 'warning' : 'neutral'}>{mine ? said ?? 'In use'
              : <InlineName trail={(said || others) && <span>{[said && `· ${said}`, others].filter(Boolean).join(' ')}</span>}>{said ? `“${titleOf(user)}”` : `In use by “${titleOf(user)}”`}</InlineName>}</Chip>}
            {closes && <Chip size="sm" tone="neutral">Terminal open</Chip>}
          </InlineParts>
          return <Row key={path} kind="record" layout="record" title={label} tooltip={review?.aside ?? path}
            titleChip={chips} control={<>
              {!review?.gone && <RowValue numeric>{bytes !== undefined ? storageSize(bytes)
                : <span title={!usage || usage.computing ? 'Measuring size' : 'Size unavailable'}>—</span>}</RowValue>}
              {review?.aside ? <Button variant="outline" size="sm" aria-label={`Open the folder of ${label}`} onClick={() => void store.revealWorktree(summary.runtime, summary.id)}>Open folder</Button>
                : user ? <>
                  <Button variant="outline" size="sm" aria-label={`Open ${titleOf(user)}`} onClick={() => void store.openSession(user.sessionId, { runtime: user.runtime })}>Open</Button>
                  {user.archived && <Button variant="outline" size="sm" aria-label={`Stop ${titleOf(user)}`} focusableWhenDisabled disabled={ending.has(path)}
                    onClick={() => void stopUse(row, user)}>{ending.has(path) ? 'Stopping…' : 'Stop'}</Button>}
                </>
                : closes ? <Button variant="outline" size="sm" focusableWhenDisabled disabled={ending.has(path)}
                  onClick={() => void stopUse(row, { ...pointerOf(summary), title: labelOf(summary) }, true)}>{ending.has(path) ? 'Closing…' : closes.goes ? 'Close terminal and discard' : 'Close terminal'}</Button>
                : review?.gone ? <Button variant="outline" size="sm" aria-label={`Clear ${label} worktree`} focusableWhenDisabled disabled={!review.stamp || ending.has(path)}
                  title={review.stamp ? review.commit ? staysOn(review.commit) : 'Its branch is kept.' : clearWaits(review)}
                  onClick={() => void clear(row, review)}>Clear</Button>
                : review !== undefined && <Button variant="outline" size="sm" aria-label={`Review ${label} worktree`}
                  disabled={held.has(path)} onClick={() => onReview(summary)}>Review</Button>}
            </>} />
        })}
      </Rows>
      {active && confirmed && <ConfirmDialog title={`Discard ${countOf(confirmed.length)}?`}
        tone="destructive" confirmLabel={`Discard ${confirmed.length}`}
        onCancel={() => setConfirmed(null)} onConfirm={() => { pressed.current = true; setConfirmed(null); void discardKept(store, confirmed) }}>
        <p>{confirmed.length === 1 ? 'It holds' : 'They hold'} only {reports.length ? `packages, build output and test reports (${reports.join(', ')})` : 'packages and build output'}{sizeOf(confirmed)}. {reports.length > 0 && 'The test reports go to the Trash. '}{confirmed.length > 1 ? stayOn(confirmed.map(({ commit }) => commit)) : confirmed[0]!.commit ? staysOn(confirmed[0]!.commit) : 'Its branch is kept.'}{lateSaid && ` ${lateSaid}, so ${late.length === 1 ? 'it is' : 'they are'} left out.`}</p>
      </ConfirmDialog>}
    </Section>
  )
}

import { useCallback, useSyncExternalStore } from 'react'
import type { SessionSummary, WorktreeCommit } from '@harnessdesk/protocol'
import { countOf, reportsOf } from '../lib/archived'
import { sanitizeText } from '../lib/sanitize'
import type { AppStore } from './store'

/** A conversation a worktree was kept for. Of one that is gone, or of an agent that is not on the desk, only this is known. */
export type KeptFor = Pick<SessionSummary, 'runtime' | 'id' | 'title' | 'named' | 'preview' | 'worktree'> & Partial<Pick<SessionSummary, 'status' | 'updatedAt' | 'lastCompletedAt'>>
/** A kept worktree as its review read it. The stamp is what the desk checks again before it removes one. */
export type KeptWorktree = { readonly summary: KeptFor; /** Every conversation it was kept for. */ readonly label: string; readonly path: string; readonly stamp: string; /** Null until it is measured. */ readonly bytes: number | null; /** It is on no branch, and this is where its commit stays. */ readonly commit?: WorktreeCommit; /** Its test reports, which go to the Trash. */ readonly reports?: readonly string[] }
/** `refused`: the desk answered, and the folder stays for the reason it gave. */
export type DiscardProblem = { readonly candidate: KeptWorktree; readonly reason: string; readonly outcome: 'checking' | 'refused' | 'kept' | 'unconfirmed' | 'not-sent' }
/**
 * Kept worktrees discarded together. A folder of installed packages takes many
 * seconds to remove and a batch takes minutes, so the batch belongs to the
 * window and not to the page or dialog that started it: the person can go on.
 */
export type DiscardBatch = {
  readonly worktrees: readonly KeptWorktree[]
  readonly discarded: ReadonlySet<string>
  readonly problems: readonly DiscardProblem[]
  readonly running: boolean
  /** The person pressed Stop: those in hand are finished, the rest are left as they are. */
  readonly stopped: boolean
}

export const saidOf = ({ worktrees, discarded, stopped }: DiscardBatch): string => {
  const reports = worktrees.reduce((count, one) => count + (discarded.has(one.path) ? one.reports?.length ?? 0 : 0), 0)
  return `${stopped ? 'Stopped. ' : ''}${discarded.size < worktrees.length ? `${discarded.size} of ${countOf(worktrees.length)} discarded` : `${countOf(discarded.size)} discarded`}${
    reports ? `, ${reportsOf(reports)} in the Trash` : ''}`
}
export const pointerOf = (summary: Pick<SessionSummary, 'runtime' | 'id'>) => ({ runtime: summary.runtime, sessionId: summary.id })

type Held = { batch: DiscardBatch | null; readonly readers: Set<() => void>; pages: number }
const held = new WeakMap<AppStore, Held>()
const heldBy = (store: AppStore): Held => {
  let one = held.get(store)
  if (!one) held.set(store, one = { batch: null, readers: new Set(), pages: 0 })
  return one
}

export const setDiscardBatch = (store: AppStore, batch: DiscardBatch | null): void => {
  const one = heldBy(store)
  one.batch = batch
  one.readers.forEach(read => read())
}

export const useDiscardBatch = (store: AppStore): DiscardBatch | null => useSyncExternalStore(
  useCallback(read => {
    const { readers } = heldBy(store)
    readers.add(read)
    return () => { readers.delete(read) }
  }, [store]),
  () => heldBy(store).batch,
)

/** A page that shows the batch is open. What had ended by the time it closes has been read. */
export const showDiscardBatch = (store: AppStore): (() => void) => {
  const one = heldBy(store)
  one.pages++
  return () => {
    one.pages--
    if (one.batch && !one.batch.running) setDiscardBatch(store, null)
  }
}

/** Ends the batch after the folders in hand. */
export const stopDiscarding = (store: AppStore): void => {
  const { batch } = heldBy(store)
  if (batch?.running && !batch.stopped) setDiscardBatch(store, { ...batch, stopped: true })
}

/** The kept worktrees that are in use right now, as far as the desk knows. */
export const keptInUse = (store: AppStore) => store.transport.request('session/keptWorktreesInUse', {}, { signal: AbortSignal.timeout(5_000) })

/** Asked for at the same time. The desk decides how many of them it works on, by its processors. */
export const AT_ONCE = 6

export const discardKept = async (store: AppStore, worktrees: readonly KeptWorktree[]): Promise<void> => {
  const one = heldBy(store)
  if (one.batch?.running) return
  let batch: DiscardBatch = { worktrees, discarded: new Set(), problems: [], running: true, stopped: false }
  const put = (more: Partial<DiscardBatch>): void => setDiscardBatch(store, batch = { ...batch, stopped: one.batch?.stopped === true, ...more })
  const problem = (candidate: KeptWorktree, outcome: DiscardProblem['outcome'], reason: string): void =>
    put({ problems: [...batch.problems, { candidate, outcome, reason }] })
  put({ stopped: false })
  // One that came into use since the question is not for this batch. The list says by whom.
  const inUse = new Set(store.getSnapshot().status === 'open' ? (await keptInUse(store).catch(() => [])).map(({ path }) => path) : [])
  const free = worktrees.filter(({ path }) => !inUse.has(path))
  if (!free.length) return setDiscardBatch(store, null)
  put({ worktrees: free })
  /** Not read in time. Each is asked for once more at the end, and only what fails then is a problem. */
  const late: KeptWorktree[] = []
  const work = async (waiting: KeptWorktree[], again = false): Promise<void> => {
    const candidate = one.batch?.stopped ? undefined : waiting.shift()
    if (!candidate) return
    if (store.getSnapshot().status !== 'open') problem(candidate, 'not-sent', 'The desk is disconnected.')
    else try {
      await store.transport.request('session/discardIgnoredWorktree', { ...pointerOf(candidate.summary), stamp: candidate.stamp })
      put({ discarded: new Set([...batch.discarded, candidate.path]) })
    } catch (error) {
      if (!again && (error as { code?: unknown } | null)?.code === 'worktreeLate') late.push(candidate)
      else problem(candidate, (error as { unanswered?: boolean } | null)?.unanswered === true ? 'checking' : 'refused',
        sanitizeText(error instanceof Error ? error.message : String(error)))
    }
    return work(waiting, again)
  }
  const all = (waiting: KeptWorktree[], again?: boolean): Promise<unknown> => Promise.all(Array.from({ length: AT_ONCE }, () => work(waiting, again)))
  await all([...free])
  if (late.length) {
    // The desk still deletes the files of those that went. Without that beside it, a look has the disk to itself.
    while (!one.batch?.stopped && await store.transport.request('storage/deletionsWaiting', {}).catch(() => 0)) await new Promise(resolve => setTimeout(resolve, 1_000))
    await all(late, true)
  }
  put({ running: false })
  if (one.pages) return
  // The desk may have finished one whose answer never came. The Archive page asks again; a notice can only say so.
  const unsure = batch.problems.filter(({ outcome }) => outcome === 'checking').length
  store.notice(batch.problems.length ? 'warning' : 'info',
    `${saidOf(batch)}.${unsure ? ` The answer for ${unsure === 1 ? 'one' : unsure} did not arrive. Settings › Archive checks again.` : ''}`)
}

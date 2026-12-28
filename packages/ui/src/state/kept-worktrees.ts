import { useCallback, useSyncExternalStore } from 'react'
import type { SessionSummary } from '@harnessdesk/protocol'
import { sanitizeText } from '../lib/sanitize'
import type { AppStore } from './store'

/** A kept worktree as its review read it. The stamp is what the desk checks again before it removes one. */
export type KeptWorktree = { readonly summary: SessionSummary; readonly path: string; readonly stamp: string; readonly bytes: number }
export type DiscardProblem = { readonly candidate: KeptWorktree; readonly reason: string; readonly outcome: 'checking' | 'kept' | 'unconfirmed' | 'not-sent' }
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
}

export const countOf = (count: number): string => `${count} ${count === 1 ? 'worktree' : 'worktrees'}`
export const saidOf = ({ worktrees, discarded, problems }: DiscardBatch): string =>
  problems.length ? `${discarded.size} of ${countOf(worktrees.length)} discarded` : `${countOf(discarded.size)} discarded`
export const pointerOf = (summary: SessionSummary) => ({ runtime: summary.runtime, sessionId: summary.id })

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

export const discardKept = async (store: AppStore, worktrees: readonly KeptWorktree[]): Promise<void> => {
  const one = heldBy(store)
  if (one.batch?.running) return
  let batch: DiscardBatch = { worktrees, discarded: new Set(), problems: [], running: true }
  const put = (more: Partial<DiscardBatch>): void => setDiscardBatch(store, batch = { ...batch, ...more })
  const problem = (candidate: KeptWorktree, outcome: DiscardProblem['outcome'], reason: string): void =>
    put({ problems: [...batch.problems, { candidate, outcome, reason }] })
  put({})
  for (const candidate of worktrees) {
    if (store.getSnapshot().status !== 'open') { problem(candidate, 'not-sent', 'The desk is disconnected.'); continue }
    try {
      await store.transport.request('session/discardIgnoredWorktree', { ...pointerOf(candidate.summary), stamp: candidate.stamp })
      put({ discarded: new Set([...batch.discarded, candidate.path]) })
    } catch (error) {
      problem(candidate, (error as { unanswered?: boolean } | null)?.unanswered === true ? 'checking' : 'unconfirmed',
        sanitizeText(error instanceof Error ? error.message : String(error)))
    }
  }
  put({ running: false })
  if (one.pages) return
  // The desk may have finished one whose answer never came. The Archive page asks again; a notice can only say so.
  const unsure = batch.problems.filter(({ outcome }) => outcome === 'checking').length
  store.notice(batch.problems.length ? 'warning' : 'info',
    `${saidOf(batch)}.${unsure ? ` The answer for ${unsure === 1 ? 'one' : unsure} did not arrive. Settings › Archive checks again.` : ''}`)
}

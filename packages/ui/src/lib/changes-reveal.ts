import { useSyncExternalStore } from 'react'

import type { SessionKey } from '@harnessdesk/protocol'

/**
 * A turn's Review, handed to the Changes tool: which conversation, and the
 * files that turn edited (relative to the repository's top, as git names
 * them), so Changes can open the first one wherever it now is — this turn's
 * patch, the commits on the branch, or the uncommitted tree.
 *
 * Held here rather than sent as an event because Review usually opens the
 * tool too, and a tool that mounts after the event was sent would never hear
 * it. `sequence` tells one press from the next, so pressing Review again on
 * the same card lands again.
 */
export interface ChangesReveal {
  readonly key: SessionKey
  readonly paths: readonly string[]
  readonly sequence: number
}

let current: ChangesReveal | null = null
/** The last press a Changes view acted on: a view mounted later must not land there again. */
let taken = 0
const listeners = new Set<() => void>()
const notify = (): void => { for (const listener of listeners) listener() }

export const requestChangesReveal = (key: SessionKey, paths: readonly string[]): void => {
  current = { key, paths, sequence: (current?.sequence ?? 0) + 1 }
  notify()
}

/** Called by the view that acted on a press, once. */
export const takeChangesReveal = (reveal: ChangesReveal): void => {
  if (reveal.sequence <= taken) return
  taken = reveal.sequence
  notify()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The latest Review for this conversation not yet acted on, or null. */
export const useChangesReveal = (key: SessionKey | null | undefined): ChangesReveal | null =>
  useSyncExternalStore(subscribe, () => (key && current?.key === key && current.sequence > taken ? current : null), () => null)

import { useEffect, useRef } from 'react'
import type { RuntimeId } from '@harnessdesk/protocol'

import { useSnapshot, useStore } from '../state/context'
import { startKey } from './agent-default'

/**
 * Asks the agent what it starts with in a folder, unless that is known: the
 * read can wake an idle agent (#2524), so a menu or a page opened again asks
 * nothing. The answer arrives in the snapshot (`startModels`).
 *
 * An answer forgotten while the menu or page is open is asked for again, but
 * only once for that opening: an agent whose catalogue changes on every read
 * would otherwise be asked for ever.
 */
export const useAskAgentStart = (runtime: RuntimeId | undefined, folder: string | undefined, active = true): void => {
  const store = useStore()
  const forgotten = useSnapshot().startModelsForgotten?.[runtime ?? ''] ?? 0
  const opening = useRef<{ readonly key: string; readonly forgotten: number; readonly again: boolean } | null>(null)
  useEffect(() => {
    if (!active || !runtime) { opening.current = null; return }
    const key = startKey(runtime, folder)
    const before = opening.current?.key === key ? opening.current : null
    if (before && (before.again || before.forgotten === forgotten)) return
    opening.current = { key, forgotten, again: before !== null }
    const { startModels, healthByRuntime } = store.getSnapshot()
    if (key in (startModels ?? {}) || healthByRuntime?.[runtime]?.state === 'unavailable') return
    void store.startModelFor?.(runtime, folder)
  }, [store, runtime, folder, active, forgotten])
}

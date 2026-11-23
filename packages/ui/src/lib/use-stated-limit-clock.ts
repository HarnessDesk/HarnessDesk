import { useEffect, useReducer } from 'react'

import type { AppSnapshot } from '../state/snapshot'
import { statedLimitUntil } from './readiness'

/** Re-render each mounted readiness surface when its next stated limit expires. */
export const useStatedLimitClock = (view: Pick<AppSnapshot, 'runtimes' | 'sessions' | 'usage'>): number => {
  const [tick, advance] = useReducer((value: number) => value + 1, 0)
  const now = Date.now()
  let next: number | null = null
  for (const runtime of view.runtimes) {
    const until = statedLimitUntil(view.sessions, runtime.id, view.usage, now)
    if (until !== null && (next === null || until < next)) next = until
  }
  useEffect(() => {
    if (next === null) return
    // A long reset may exceed the browser's timer range. Recheck and schedule the rest when that timer fires.
    const timer = window.setTimeout(advance, Math.min(2_147_483_647, Math.max(0, next - Date.now())))
    return () => window.clearTimeout(timer)
  }, [next, tick])
  return now
}

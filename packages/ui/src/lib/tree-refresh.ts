import { useEffect, useState } from 'react'

/**
 * A counter that moves whenever the working tree may have changed under a
 * screen that shows it: the window came back, the page became visible, or the
 * window is in front and a quiet interval passed. A screen puts it in the
 * dependencies of the read it already makes, so nothing here reads anything.
 *
 * The host does not watch the tree — it watches agent rosters and git
 * metadata, and a recursive watch over a worktree with dependencies in it is
 * the expensive kind. An edit in the person's own editor ends with the window
 * coming back, which this catches at once; a git command in the app's own
 * terminal happens with the window already in front, which the interval
 * catches. The interval runs only while the window is visible and focused, so
 * a hidden or background window reads nothing.
 */
export const TREE_POLL_MS = 10_000

export const useTreeRefresh = (active: boolean, interval = TREE_POLL_MS): number => {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!active) return
    const bump = (): void => setTick(value => value + 1)
    const back = (): void => { if (document.visibilityState === 'visible') bump() }
    const quiet = (): void => { if (document.visibilityState === 'visible' && document.hasFocus()) bump() }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    const timer = window.setInterval(quiet, interval)
    return () => {
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
      window.clearInterval(timer)
    }
  }, [active, interval])
  return tick
}

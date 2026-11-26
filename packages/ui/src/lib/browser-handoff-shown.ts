import { useEffect, useSyncExternalStore } from 'react'

/**
 * Which hand-offs are on screen in a Browser pane right now, by approval id.
 *
 * A hand-off is answered beside the page the person is to use — but only
 * where that page is: the in-app pane for that conversation, mounted and
 * visible. Everywhere else (the person's own browser, a separate window, a
 * closed or hidden pane, another conversation's pane, the phone) the
 * question is an ordinary approval card with the same two answers, so it can
 * always be answered. The pane says here that it is showing one; the card
 * stands aside only while it does.
 */
const shown = new Map<string, number>()
const listeners = new Set<() => void>()

const notify = (): void => {
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Marks a hand-off as on screen until the returned function is called. */
export const showBrowserHandoff = (id: string): (() => void) => {
  shown.set(id, (shown.get(id) ?? 0) + 1)
  notify()
  let done = false
  return () => {
    if (done) return
    done = true
    const count = (shown.get(id) ?? 1) - 1
    if (count <= 0) shown.delete(id)
    else shown.set(id, count)
    notify()
  }
}

/** Whether some Browser pane is showing this hand-off now. */
export const browserHandoffShown = (id: string): boolean => shown.has(id)

/** The pane's half: marks `id` shown for as long as `visible` holds. */
export const useShowBrowserHandoff = (id: string | null, visible: boolean): void => {
  useEffect(() => (id !== null && visible ? showBrowserHandoff(id) : undefined), [id, visible])
}

/**
 * The card's half: every hand-off some pane is showing, as a fresh set on
 * each change, so a list filtered by it recomputes.
 */
export const useBrowserHandoffsShown = (): ReadonlySet<string> =>
  useSyncExternalStore(subscribe, snapshot, snapshot)

let current: ReadonlySet<string> = new Set()
let currentFor = -1
let version = 0
listeners.add(() => {
  version++
})
const snapshot = (): ReadonlySet<string> => {
  if (currentFor !== version) {
    current = new Set(shown.keys())
    currentFor = version
  }
  return current
}

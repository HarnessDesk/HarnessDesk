import { useLayoutEffect } from 'react'

/**
 * Which projects stay in sight after what brought them there has ended.
 *
 * A project comes up because something in it waits for the person, or because
 * they had it open. Were it to fold at once, it would go under their eyes when
 * they answer, come and go with every request, and take the project they came
 * from away when they step into another. So the project they left, and each one
 * that came up since, stay until they change project again.
 *
 * Kept per window (its store), because the list and the keys that walk it both
 * ask. Read in render, and written only once the list was drawn.
 */
interface Kept { readonly current: string | null; readonly stay: ReadonlySet<string> }

const NONE: ReadonlySet<string> = new Set()
const windows = new WeakMap<object, Kept>()

/** The projects that stay while `current` is open. `changed` says the person has just come to it. */
export const stayingProjects = (store: object, current: string | null): { readonly stay: ReadonlySet<string>; readonly changed: boolean } => {
  const kept = windows.get(store)
  if (!kept) return { stay: NONE, changed: false }
  if (kept.current === current) return { stay: kept.stay, changed: false }
  return { stay: kept.current === null ? NONE : new Set([kept.current]), changed: true }
}

/** Keeps what the list has drawn: `cameUp` are the projects in sight because something in them waits. */
export const useKeepStaying = (store: object, current: string | null, stay: ReadonlySet<string>, cameUp: readonly string[]): void => {
  useLayoutEffect(() => { windows.set(store, { current, stay: cameUp.every(root => stay.has(root)) ? stay : new Set([...stay, ...cameUp]) }) })
}

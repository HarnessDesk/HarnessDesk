import { createContext, useInsertionEffect, useLayoutEffect, useMemo, useRef } from 'react'

/**
 * What the parts of a list ask of the layout, asked together.
 *
 * A part that measures itself as it mounts makes the browser lay the page out,
 * and the next part's text then undoes that: a list of sixteen was laid out
 * sixteen times. Under a list that collects, the question waits until every
 * part of the same commit is in the document. It is still answered before the
 * frame is painted, so what depends on it is there from the first one.
 */
export interface LayoutReads { ask(read: () => void): void }
export const LayoutReadsContext = createContext<LayoutReads>({ ask: read => read() })

export const useLayoutReads = (): LayoutReads => {
  const collected = useRef<(() => void)[] | null>(null)
  // Before any layout effect of this commit, the parts' own among them; the list's layout effect is the last.
  useInsertionEffect(() => { collected.current = [] })
  useLayoutEffect(() => {
    const reads = collected.current
    collected.current = null
    for (const read of reads ?? []) read()
  })
  return useMemo(() => ({ ask: read => { if (collected.current) collected.current.push(read); else read() } }), [])
}

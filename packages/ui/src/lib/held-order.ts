import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from 'react'

/**
 * Rows that hold still under the pointer.
 *
 * The sidebar lists conversations newest first, so a conversation that
 * starts elsewhere, or one that moves because its agent did something, pushes
 * the others down — and a person reaching for a row clicked the one that slid
 * into its place (blind test round 17). While the pointer rests over the list
 * those passive re-sorts wait: a row that was there keeps its place, and a row
 * that is new waits at the end of its list. A list that shows only some of its
 * rows keeps showing the same ones.
 *
 * Only passive re-sorts wait. Anything the person does — a click (opening,
 * creating, pinning, renaming, deleting, from a row or its menu), a drag, a
 * key, focus leaving the list, the window losing focus — lets the real order
 * through at once, and so does the open conversation changing, so a session
 * just made or chosen is never parked at the end. Moving the pointer again
 * holds what is then shown.
 *
 * `previous` is each row's place as last shown with nothing held; null when
 * nothing is held. The sort is stable, so new rows keep their own order.
 */
export const heldOrder = <T,>(rows: readonly T[], keyOf: (row: T) => string, previous: ReadonlyMap<string, number> | null): T[] => {
  if (!previous) return [...rows]
  const place = (row: T): number => previous.get(keyOf(row)) ?? Number.POSITIVE_INFINITY
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const left = place(a.row)
      const right = place(b.row)
      if (left !== right) return left < right ? -1 : 1
      return a.index - b.index
    })
    .map(({ row }) => row)
}

/**
 * The hold for one list. `order` arranges a sorted list of rows: as held while
 * the hold is on, as given otherwise. `handlers` go on the list's element.
 * `intent` names what the person changed outside the list's own events (the
 * open conversation, the pins); when it changes, the hold lets go.
 *
 * Places are read from what was last committed with nothing held — recorded
 * in a layout effect, never written during render — and copied into state
 * when the hold starts, so a render only ever reads state.
 */
export const useHeldOrder = (intent: string) => {
  const [hold, setHold] = useState<{ readonly places: ReadonlyMap<string, number>; readonly folded: ReadonlySet<string>; readonly intent: string } | null>(null)
  // A hold taken before the person changed something is already let go: read
  // here, so the render that shows the change never shows it parked.
  const kept = hold !== null && hold.intent === intent ? hold : null
  const held = kept?.places ?? null
  const shown = useRef<{ readonly places: ReadonlyMap<string, number>; readonly folded: ReadonlySet<string> }>({ places: new Map(), folded: new Set() })
  // This render's own record of what it showed, and what it left out: fresh every render.
  const drawn = new Map<string, number>(), leftOut = new Set<string>()
  const order = <T,>(scope: string, rows: readonly T[], keyOf: (row: T) => string): T[] => {
    const key = (row: T) => `${scope}\u0000${keyOf(row)}`
    if (held) return heldOrder(rows, key, held)
    rows.forEach((row, index) => drawn.set(key(row), index))
    return [...rows]
  }
  /** Which of a list's rows show. While held, a row that was there answers as it did then; `shows` answers for a new one. */
  const fold = <T,>(scope: string, rows: readonly T[], keyOf: (row: T) => string, shows: (row: T) => boolean): T[] => rows.filter((row) => {
    const key = `${scope}\u0000${keyOf(row)}`
    if (kept?.places.has(key)) return !kept.folded.has(key)
    const show = shows(row)
    if (!show) leftOut.add(key)
    return show
  })
  useLayoutEffect(() => { if (!held) shown.current = { places: drawn, folded: leftOut } })
  const take = useCallback(() => setHold((current) => current !== null && current.intent === intent ? current : { ...shown.current, intent }), [intent])
  const release = useCallback(() => setHold(null), [])
  useEffect(() => {
    if (!held) return
    window.addEventListener('blur', release)
    return () => window.removeEventListener('blur', release)
  }, [held, release])
  const handlers = {
    onPointerEnter: take,
    onPointerMove: take,
    onPointerLeave: release,
    onPointerCancel: release,
    onDragStartCapture: release,
    onClickCapture: release,
    onKeyDownCapture: release,
    onBlurCapture: (event: FocusEvent<HTMLElement>) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) release()
    },
  }
  return { held: held !== null, order, fold, handlers, release }
}

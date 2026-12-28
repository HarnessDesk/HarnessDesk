import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from 'react'

/**
 * Rows that hold still under the pointer.
 *
 * The sidebar lists conversations newest first, so a conversation that
 * starts elsewhere, or one that moves because its agent did something, pushes
 * the others down — and a person reaching for a row clicked the one that slid
 * into its place (blind test round 17). While the pointer rests over the list
 * those passive re-sorts wait: a row that was there keeps its place, and a row
 * that is new is not drawn yet, since even at the end of its list it pushes the
 * lists below it down. A list that shows only some of its rows keeps showing
 * the same ones.
 *
 * Only passive re-sorts wait. Anything the person does — a click (opening,
 * creating, pinning, renaming, deleting, from a row or its menu), a drag, a
 * key, focus leaving the list, the window losing focus — lets the real order
 * through at once, and so does the open conversation changing, so a session
 * just made or chosen is never held back. Moving the pointer again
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

/** What was on screen when the hold began: each row's place, by its list and by its own name, and the rows left out. */
interface Shown {
  readonly places: ReadonlyMap<string, number>
  readonly lists: ReadonlySet<string>
  readonly rows: ReadonlySet<string>
  readonly folded: ReadonlySet<string>
}

/**
 * The hold for one list. `order` arranges a sorted list of rows: as held while
 * the hold is on, as given otherwise. While held, a new row waits; one that
 * only moved here from another list comes at the end, and a list that was not
 * there shows whole. `handlers` go on the list's element. `intent` names what
 * the person changed outside the list's own events (the open conversation, the
 * pins, a search); when it changes, the hold lets go. `answering` says the rows
 * are the answer to a search, where none may wait.
 *
 * Places are read from what was last committed with nothing held — recorded
 * in a layout effect, never written during render — and copied into state
 * when the hold starts, so a render only ever reads state.
 */
export const useHeldOrder = (intent: string, answering = false) => {
  const [hold, setHold] = useState<Shown & { readonly intent: string } | null>(null)
  // A hold taken before the person changed something is already let go: read
  // here, so the render that shows the change never shows it parked.
  const kept = hold !== null && hold.intent === intent ? hold : null
  const shown = useRef<Shown>({ places: new Map(), lists: new Set(), rows: new Set(), folded: new Set() })
  // This render's own record of what it showed, and what it left out: fresh every render.
  const drawn = new Map<string, number>(), lists = new Set<string>(), names = new Set<string>(), leftOut = new Set<string>()
  const order = <T,>(scope: string, rows: readonly T[], keyOf: (row: T) => string): readonly T[] => {
    const key = (row: T) => `${scope}\u0000${keyOf(row)}`
    if (kept) return heldOrder(answering || !kept.lists.has(scope) ? rows : rows.filter((row) => kept.places.has(key(row)) || kept.rows.has(keyOf(row))), key, kept.places)
    rows.forEach((row, index) => { drawn.set(key(row), index); lists.add(scope); names.add(keyOf(row)) })
    return rows
  }
  /** Which of a list's rows show. While held, a row that was there answers as it did then; `shows` answers for a new one. */
  const fold = <T,>(scope: string, rows: readonly T[], keyOf: (row: T) => string, shows: (row: T) => boolean): T[] => rows.filter((row) => {
    const key = `${scope}\u0000${keyOf(row)}`
    if (kept?.places.has(key)) return !kept.folded.has(key)
    const show = shows(row)
    if (!show) leftOut.add(key)
    return show
  })
  const held = kept !== null
  useLayoutEffect(() => { if (!held) shown.current = { places: drawn, lists, rows: names, folded: leftOut } })
  const take = useCallback(() => setHold((current) => current !== null && current.intent === intent ? current : { ...shown.current, intent }), [intent])
  const release = useCallback(() => setHold(null), [])
  // Let go is let go: what the person changed may be changed back.
  useEffect(() => { if (hold && !held) setHold(null) }, [held, hold])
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
  return { held, order, fold, handlers, release }
}

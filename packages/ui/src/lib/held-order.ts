import { useCallback, useRef, useState } from 'react'

/**
 * Rows that hold still under the pointer.
 *
 * The sidebar lists conversations newest first, so a conversation that
 * starts, or one that moves, pushes the others down — and a person reaching
 * for a row clicked the one that slid into its place (blind test round 17).
 * While the pointer is over the list its rows keep the order they had when it
 * arrived: a row that was there keeps its place, and a row that is new waits
 * at the end of its list. When the pointer leaves, the list takes its usual
 * order again.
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
 * The hold for one list: pointer handlers for its element, and `order`,
 * which arranges a sorted list of rows — keeping their places while held and
 * remembering them while not.
 */
export const useHeldOrder = () => {
  const [held, setHeld] = useState(false)
  const places = useRef(new Map<string, number>())
  const order = useCallback(<T,>(scope: string, rows: readonly T[], keyOf: (row: T) => string): T[] => {
    const key = (row: T) => `${scope}\u0000${keyOf(row)}`
    if (!held) {
      rows.forEach((row, index) => places.current.set(key(row), index))
      return [...rows]
    }
    return heldOrder(rows, key, places.current)
  }, [held])
  const onPointerEnter = useCallback(() => setHeld(true), [])
  const onPointerLeave = useCallback(() => setHeld(false), [])
  return { held, order, onPointerEnter, onPointerLeave }
}

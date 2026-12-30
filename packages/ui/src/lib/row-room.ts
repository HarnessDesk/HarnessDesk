import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { FRAME } from '../design'

/** One list that shows some of its rows: how many more it could show, and how many it already does past its own few. */
export interface FoldedList {
  readonly id: string
  readonly hidden: number
  readonly extra: number
}

/**
 * Shares out the room of `spare` rows, topmost list first, or takes rows back
 * from the last one first when it is negative. A list with one row left over
 * shows it where "Show more" stood, so its last row costs nothing.
 */
export const shareRows = (lists: readonly FoldedList[], spare: number): ReadonlyMap<string, number> => {
  const extra = new Map(lists.map((list) => [list.id, list.extra]))
  if (spare > 0) for (const { id, hidden } of lists) {
    const taken = Math.min(spare, Math.max(0, hidden - 1))
    extra.set(id, extra.get(id)! + taken)
    spare -= taken
  }
  else for (const { id } of [...lists].reverse()) {
    const given = Math.min(-spare, extra.get(id)!)
    extra.set(id, extra.get(id)! - given)
    spare += given
  }
  return extra
}

/**
 * How many rows each folded list shows past its own few, so that the column is
 * full before anything is hidden.
 *
 * Rows are given while there is room and taken back only when the column itself
 * gets shorter, or when another list comes up on its own (`came`, the names of
 * those that have, told apart by NUL: one can come as another goes): opening one
 * list must not shuffle another. While the pointer
 * holds the list nothing is given or taken, for the same reason its order
 * stands still. Where nothing can be measured, every list keeps its own few.
 */
export const useRowRoom = (tree: RefObject<HTMLElement | null>, held: boolean, came: string) => {
  const [extra, setExtra] = useState<ReadonlyMap<string, number>>(() => new Map())
  const lists = useRef<readonly FoldedList[]>([])
  /** The height the rows given so far were given for. */
  const fitted = useRef(0)
  /** The lists that had come up when the column was last measured. */
  const seen = useRef('')
  const measure = useCallback(() => {
    if (!lists.current.some((list) => list.hidden > 1 || list.extra > 0)) return
    const body = tree.current?.closest<HTMLElement>('[data-region="sidebar-content"]')
    const last = body?.lastElementChild
    if (!body || !last || body.clientHeight === 0) return
    const height = body.clientHeight
    const used = last.getBoundingClientRect().bottom - body.getBoundingClientRect().top + body.scrollTop
    const free = height - used - (Number.parseFloat(getComputedStyle(body).paddingBottom) || 0)
    const pitch = FRAME.rail.rowPitch
    const before = seen.current.split('\0'), joined = came !== '' && came.split('\0').some((name) => !before.includes(name))
    seen.current = came
    let rows = 0
    if (free >= 0) {
      fitted.current = height
      rows = Math.floor(free / pitch)
    } else if (joined) {
      // What came up has to be seen, so the rows given go back to it, once.
      rows = -Math.ceil(-free / pitch)
    } else if (height < fitted.current) {
      const lost = fitted.current - height
      // Only what the shorter column lost: rows below that were already out of sight were opened by the person.
      rows = -free <= lost ? -Math.ceil(-free / pitch) : -Math.floor(lost / pitch)
      fitted.current += rows * pitch
    }
    if (rows === 0) return
    const next = shareRows(lists.current, rows)
    setExtra((current) => lists.current.every(({ id }) => (current.get(id) ?? 0) === next.get(id)) ? current : new Map([...current, ...next]))
  }, [came, tree])
  useLayoutEffect(() => { if (!held) measure() })
  useEffect(() => {
    const body = tree.current?.closest<HTMLElement>('[data-region="sidebar-content"]')
    if (held || !body || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [held, measure, tree])
  return { extra, lists }
}

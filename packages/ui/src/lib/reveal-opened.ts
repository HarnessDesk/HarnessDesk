import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react'

/** What a person does in the column that says where they want the list to be. */
const TAKES_OVER = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const

/**
 * Brings a conversation's row into view when that conversation is opened, once.
 *
 * Opening is the only cause. A row drawn again, a list sorted anew, a chat that
 * starts or ends and a project folded and unfolded all leave the list where the
 * person put it — which is why this belongs to the list, not to a row: a long
 * list draws only the rows near its window, so a row is drawn many times over.
 *
 * The row may not be drawn when the conversation opens (its project has to
 * unfold, or the history has not listed it yet), so the opening stays due until
 * the row is there, or until the person uses the column first.
 *
 * Returns the key still due, so a windowed list can draw that row.
 */
export const useRevealOpened = (tree: RefObject<HTMLElement | null>, opened: string | null): string | null => {
  const [state, setState] = useState({ opened, due: opened !== null })
  if (state.opened !== opened) setState({ opened, due: opened !== null })
  const due = state.opened === opened && state.due ? opened : null
  const settle = useCallback(() => setState(current => current.due ? { ...current, due: false } : current), [])

  useLayoutEffect(() => {
    if (due === null || !tree.current) return
    // Compared, not selected: a session key holds a NUL, which a CSS selector cannot.
    const row = [...tree.current.querySelectorAll<HTMLElement>('[data-session-key], [data-seat-session], [data-starting-row]')]
      .find(one => (one.dataset.sessionKey ?? one.dataset.seatSession ?? one.dataset.startingRow) === due)
    const button = row?.querySelector('[data-slot="sidebar-menu-button"]')
    if (!button) return
    button.scrollIntoView?.({ block: 'nearest' })
    // A windowed list reads where it now stands before it draws again.
    tree.current.closest('[data-region="sidebar-content"]')?.dispatchEvent(new Event('scroll'))
    settle()
  })

  useEffect(() => {
    const column = tree.current?.closest('[data-region="sidebar-content"]') ?? tree.current
    if (due === null || !column) return
    for (const type of TAKES_OVER) column.addEventListener(type, settle, { capture: true, passive: true })
    return () => { for (const type of TAKES_OVER) column.removeEventListener(type, settle, { capture: true }) }
  }, [due, settle, tree])

  return due
}

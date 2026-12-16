import { useEffect, type RefObject } from 'react'

/** A field a person types into: its keys are text, never an answer. */
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

/**
 * Approval keys are scoped to the visible surface and never consume typing or
 * a spent key. A number typed into the card's own field (a typed answer) is
 * part of that answer, in either placement. Escape dismisses from anywhere in
 * the card, in either placement, an empty field included; a field with words in it
 * takes the first Escape itself (it prevents the key) and only gives up focus.
 *
 * `fromAnywhere` says whether a key pressed outside the card counts. A docked
 * card never takes one; an overlay takes one only while its pane holds the
 * keyboard. A key pressed inside the card is always the card's, whatever pane
 * last had focus (#2382).
 */
export const useApprovalKeys = (scope: RefObject<HTMLElement | null>, enabled: boolean, docked: boolean,
  actions: readonly { readonly shortcut?: number; readonly onSelect: () => void; readonly disabled?: boolean }[],
  deny: (() => void) | undefined, typedThrough: RefObject<number>, fromAnywhere = !docked) => {
  useEffect(() => {
    if (!enabled) return
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || scope.current?.closest('[inert]')) return
      /* A docked card's keys are its own, so only from inside it. A field inside
         it still hands Escape to the card (the keys below leave every other key
         to the field), as the overlay does. */
      const inside = event.target instanceof Node && Boolean(scope.current?.contains(event.target))
      if ((docked || !fromAnywhere) && !inside) return
      if (docked && Date.now() < typedThrough.current) return
      if (event.key === 'Escape' && deny) { event.preventDefault(); deny(); return }
      if (event.target instanceof Element && event.target.closest(TYPING)) return
      const action = actions.find(action => String(action.shortcut) === event.key && !action.disabled)
      if (action) { event.preventDefault(); action.onSelect() }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [scope, enabled, docked, actions, deny, typedThrough, fromAnywhere])
}

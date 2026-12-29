import { useEffect, type RefObject } from 'react'

import { TYPING, backToWords, hasStood, mayAnswer, types } from '../design'

/**
 * The keys of an approval, one policy for every card and either placement.
 *
 * A digit answers only while the card has stood there for a moment and nobody
 * is writing. Anything else that types is the sentence a person was in, so it
 * goes back to the box they were writing in, and nothing of it is lost
 * (`design/ui/typed-words.ts`). A number typed into the card's own field (a
 * typed answer, a reason) is part of that. Escape dismisses from anywhere in
 * the card, an empty field included; a field with words in it takes the first
 * Escape itself (it prevents the key) and only gives up focus.
 *
 * Enter and the space bar press the button that has the focus, and an answer
 * waits its moment for them too: one card takes the place of another with the
 * focus still on its button.
 *
 * `fromAnywhere` says whether a key pressed outside the card counts. A docked
 * card never takes one; an overlay takes one only while its pane holds the
 * keyboard. A key pressed inside the card is always the card's, whatever pane
 * last had focus (#2382).
 */
export const useApprovalKeys = (scope: RefObject<HTMLElement | null>, enabled: boolean,
  actions: readonly { readonly shortcut?: number; readonly onSelect: () => void; readonly disabled?: boolean }[],
  deny: (() => void) | undefined, fromAnywhere: boolean) => {
  useEffect(() => {
    if (!enabled) return
    const keydown = (event: KeyboardEvent) => {
      const card = scope.current
      if (!card || event.defaultPrevented || card.closest('[inert]')) return
      const at = event.target instanceof Element ? event.target : null
      const inside = at !== null && card.contains(at)
      if (!inside && !fromAnywhere) return
      if (event.key === 'Escape') {
        if (!deny || event.repeat || event.metaKey || event.ctrlKey || event.altKey || !mayAnswer(event)) return
        event.preventDefault()
        deny()
        return
      }
      if (at?.closest(TYPING)) return
      if (event.key === 'Enter' || event.key === ' ') {
        const answer = inside && at.closest('[data-answer], button[data-variant="choice"]')
        if (answer && (event.repeat || !hasStood(card, event))) event.preventDefault()
        if (answer || event.key === 'Enter') return
      }
      // A key held down since before the card came keeps arriving; only a fresh press is an answer, or a word.
      if (!types(event) || event.repeat) return
      const action = event.ctrlKey || event.altKey ? undefined : actions.find(action => String(action.shortcut) === event.key)
      if (action && mayAnswer(event) && hasStood(card, event)) {
        if (action.disabled) return
        event.preventDefault()
        action.onSelect()
        return
      }
      // A list or a menu elsewhere in the window has its own use for a letter.
      if (inside || at === null || at === document.body || at === document.documentElement) backToWords(card, event)
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [scope, enabled, actions, deny, fromAnywhere])
}

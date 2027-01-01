import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

import { YES_KEY } from '../lib/approval-order'
import { TYPING, backToWords, composes, goesOn, hasStood, holdDigit, mayAnswer, startsWithDigit, takeBack, types } from '../design'

/**
 * The keys of an approval, one policy for every card.
 *
 * A digit answers only while the card has stood there for a moment and nobody
 * is writing. Anything else that types is the sentence a person was in, so it
 * goes back to the box they were writing in, and nothing of it is lost
 * (`design/ui/typed-words.ts`). A number typed into the card's own field (a
 * typed answer, a reason) is part of that.
 *
 * Escape is no answer. Everywhere else it puts something aside, so here it must
 * not refuse for good, nor end the turn.
 *
 * Enter and the space bar press the button that has the focus, and an answer
 * waits its moment for them too: one card takes the place of another with the
 * focus still on its button.
 *
 * `fromAnywhere` says whether a key counts that is pressed while nothing has
 * the focus. Only the conversation card in the pane holding the keyboard takes
 * one (#2382). A key pressed inside the card is always the
 * card's, and one on anything else in the window never is: a button in a dialog
 * over the card, or another request's card.
 */
export const useApprovalKeys = (scope: RefObject<HTMLElement | null>, enabled: boolean,
  actions: readonly { readonly shortcut?: number; readonly onSelect: () => void; readonly disabled?: boolean }[],
  fromAnywhere: boolean) => {
  const latest = useRef(actions)
  useLayoutEffect(() => { latest.current = actions })
  useEffect(() => {
    if (!enabled) return
    const keydown = (event: KeyboardEvent) => {
      const card = scope.current
      if (!card || event.defaultPrevented || card.closest('[inert], [aria-hidden="true"]')) return
      const at = event.target instanceof Element ? event.target : null
      const inside = at !== null && card.contains(at)
      const nowhere = at === null || at === document.body || at === document.documentElement
      if (!inside && !(fromAnywhere && nowhere)) return
      if (at?.closest(TYPING)) return
      if (event.key === 'Enter' || event.key === ' ') {
        const answer = inside && at.closest('[data-answer], button[data-variant="choice"]')
        if (answer && (event.repeat || composes(event) || !hasStood(card, event))) event.preventDefault()
        if (answer || event.key === 'Enter') return
      }
      if (event.key === 'Backspace' && !event.metaKey && !event.ctrlKey && !event.altKey && takeBack(card)) event.preventDefault()
      // A key held down since before the card came keeps arriving; only a fresh press is an answer, or a word.
      if (!types(event) || event.repeat) return
      const shortcut = Number(event.key)
      // Nothing is allowed by key that has not been in view (`approval-room.ts`).
      const action = shortcut === YES_KEY && card.hasAttribute('data-unseen') ? undefined : actions.find(action => action.shortcut === shortcut)
      // A message that is begun goes on, whatever it goes on with: its box can be out of sight under Review.
      if (!startsWithDigit(event) || goesOn(card, inside)) { backToWords(card, event); return }
      // By the time it answers, the card must still say what it said when the key came.
      holdDigit(card, event, action && !action.disabled && mayAnswer(event) && hasStood(card, event) ? () => {
        const now = latest.current.find(action => action.shortcut === shortcut)
        if (scope.current === card && !card.closest('[inert], [aria-hidden="true"]') && hasStood(card, event) && !now?.disabled) now?.onSelect()
      } : undefined)
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [scope, enabled, actions, fromAnywhere])
}

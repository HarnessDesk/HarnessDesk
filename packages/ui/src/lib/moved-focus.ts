/**
 * The keyboard goes along with a control that moves between the window's bar
 * and the page as the window is made narrower or wider. It is another element
 * there, so without this the focus fell to the document and the next Tab began
 * at the top of the window.
 *
 * Both places of a part carry the same `data-moves`. The one with the keyboard
 * is found again by its name; a view goes to the button that stands for all of
 * them, and back to the view that is on; what went into More is left to More.
 */
const SETTLES_MS = 150
const CONTROLS = 'button, input, select, textarea, a[href], [tabindex="0"]'
const nameOf = (node: Element): string => (node.getAttribute('aria-label') ?? node.getAttribute('placeholder') ?? node.textContent ?? '').trim()
const words = (node: Element | null): node is HTMLInputElement => node instanceof HTMLInputElement && node.type !== 'checkbox' && node.type !== 'radio'

/** Call it before the parts move; what it gives back puts the keyboard where they are now. */
export const holdMovedFocus = (row: HTMLElement): (() => void) | null => {
  const page = row.ownerDocument, held = page.activeElement
  const kind = held?.closest<HTMLElement>('[data-moves]')?.dataset.moves
  if (!held || !kind) return null
  const name = nameOf(held), caret = words(held) ? [held.selectionStart, held.selectionEnd] as const : null
  const go = (): void => {
    const now = page.activeElement
    // Still where it was, or the person is somewhere else by now.
    if (now && now !== page.body && !now.closest('[hidden]')) return
    const there = [...page.querySelectorAll<HTMLElement>(`[data-moves="${kind}"]`)].filter(part => !part.closest('[hidden], [inert]'))
      .flatMap(part => [...part.querySelectorAll<HTMLElement>(CONTROLS)])
    const to = there.find(one => nameOf(one) === name) ?? (kind === 'views' ? there.find(one => one.getAttribute('aria-selected') === 'true') ?? there[0] : undefined)
      ?? row.querySelector<HTMLElement>('[data-topbar="more"] button')
    to?.focus({ preventScroll: true })
    if (caret && words(to ?? null)) (to as HTMLInputElement).setSelectionRange(...caret)
  }
  // A page may change its own view for the new width a step later (a board to a list), and the control with it.
  return () => { go(); setTimeout(go, SETTLES_MS) }
}

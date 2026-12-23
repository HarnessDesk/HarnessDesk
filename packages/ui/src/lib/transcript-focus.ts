// Match the app's focus ring. Chromium can leave :focus-visible on a
// keyboard-focused button when the user clicks that very same button.
export const transcriptKeyboardFocus = (root: HTMLElement | null): Element | null => {
  if (!root || root.ownerDocument.documentElement.dataset['focusInput'] === 'pointer') return null
  const focused = root.ownerDocument.activeElement
  return focused && focused !== root && root.contains(focused) && focused.matches(':focus-visible') ? focused : null
}

export const focusOutset = (element: Element): number => {
  const style = getComputedStyle(element)
  return Math.max(0, (parseFloat(style.outlineWidth) || 0) + (parseFloat(style.outlineOffset) || 0))
}

// Rewrapping earlier text can move the current action out of view even
// when following is off. Leave a reader who scrolled away where they are.
export const keepFocusVisible = (focused: Element): ((target: HTMLElement) => void) | undefined => {
  const scroller = focused.closest<HTMLElement>('[data-live-transcript]')
  if (!scroller) return undefined
  const view = scroller.getBoundingClientRect()
  const before = focused.getBoundingClientRect()
  if (before.bottom <= view.top || before.top >= view.bottom) return undefined
  return target => {
    if (target !== scroller.ownerDocument.activeElement || !scroller.contains(target)) return
    const box = target.getBoundingClientRect()
    const edge = scroller.getBoundingClientRect()
    const ring = focusOutset(target)
    const above = edge.top - box.top + ring
    const below = box.bottom - edge.bottom + ring
    if (above > 0 && box.top - edge.top < before.top - view.top) scroller.scrollTop -= Math.ceil(above)
    else if (below > 0 && box.bottom - edge.bottom > before.bottom - view.bottom) scroller.scrollTop += Math.ceil(below)
  }
}

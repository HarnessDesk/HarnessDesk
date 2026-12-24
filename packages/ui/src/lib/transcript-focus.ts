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

export const visibleInTranscript = (box: DOMRect, view: DOMRect, columns?: DOMRect): boolean =>
  box.bottom > view.top && box.top < view.bottom &&
  (!columns || (box.right > columns.left && box.left < columns.right))

// Rewrapping earlier text can move the current action out of view even
// when following is off. Leave a reader who scrolled away where they are.
export const keepFocusVisible = (focused: Element): ((target: HTMLElement) => void) | undefined => {
  const scroller = focused.closest<HTMLElement>('[data-live-transcript]')
  if (!scroller) return undefined
  const view = scroller.getBoundingClientRect()
  const before = focused.getBoundingClientRect()
  const horizontal = '[data-table-scroll], pre[data-scroll-affordance]'
  const previous = focused.closest<HTMLElement>(horizontal)
  const columns = previous?.getBoundingClientRect()
  const left = previous?.scrollLeft
  const visible = visibleInTranscript(before, view, columns)
  return target => {
    if (target !== scroller.ownerDocument.activeElement || !scroller.contains(target)) return
    // Rewrapping a list can replace the table or code scroller itself.
    const current = target.closest<HTMLElement>(horizontal)
    if (current && current !== previous && left !== undefined) current.scrollLeft = left
    if (!visible) return
    const box = target.getBoundingClientRect()
    const edge = scroller.getBoundingClientRect()
    const ring = focusOutset(target)
    if (current && current !== target && columns) {
      const bounds = current.getBoundingClientRect()
      const start = bounds.left - box.left + ring
      const end = box.right - bounds.right + ring
      if (box.width + 2 * ring > bounds.width) current.scrollLeft += (box.left - bounds.left) - (before.left - columns.left)
      else if (start > 0 && box.left - bounds.left < before.left - columns.left) current.scrollLeft -= Math.ceil(start)
      else if (end > 0 && box.right - bounds.right > before.right - columns.right) current.scrollLeft += Math.ceil(end)
    }
    const above = edge.top - box.top + ring
    const below = box.bottom - edge.bottom + ring
    // A long snippet cannot fit. Keep the same lines on screen instead of
    // scrolling all the way to its last line when the list above it grows.
    if (box.height + 2 * ring > edge.height) scroller.scrollTop += (box.top - edge.top) - (before.top - view.top)
    else if (above > 0 && box.top - edge.top < before.top - view.top) scroller.scrollTop -= Math.ceil(above)
    else if (below > 0 && box.bottom - edge.bottom > before.bottom - view.bottom) scroller.scrollTop += Math.ceil(below)
  }
}

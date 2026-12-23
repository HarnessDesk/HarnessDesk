// Match the app's focus ring. Chromium can leave :focus-visible on a
// keyboard-focused button when the user clicks that very same button.
export const transcriptKeyboardFocus = (root: HTMLElement | null): Element | null => {
  if (!root || root.ownerDocument.documentElement.dataset['focusInput'] === 'pointer') return null
  const focused = root.ownerDocument.activeElement
  return focused && focused !== root && root.contains(focused) && focused.matches(':focus-visible') ? focused : null
}

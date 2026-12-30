/** Somebody is at this window: it is in front and has the keyboard. */
export const atWindow = (): boolean => document.visibilityState === 'visible' && document.hasFocus()

/**
 * Calls `back` when the person comes back to this window: it was given the
 * keyboard again, or came out from behind another one. What they did meanwhile,
 * in a terminal or an editor, is where the machine may have changed. One return
 * can say so twice, so what `back` starts has to stand being started twice.
 */
export const onWindowReturn = (back: () => void): (() => void) => {
  const seen = (): void => {
    if (document.visibilityState === 'visible') back()
  }
  window.addEventListener('focus', seen)
  document.addEventListener('visibilitychange', seen)
  return () => {
    window.removeEventListener('focus', seen)
    document.removeEventListener('visibilitychange', seen)
  }
}

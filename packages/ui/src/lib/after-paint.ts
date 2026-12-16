/**
 * Runs `fn` once, after the next frame has been painted, or as soon as the
 * window is found hidden, since a hidden window paints no frames at all.
 *
 * A browser command waits for the renderer to commit its retained tab.
 * A hidden window (the app hidden, minimised, or covered) may never run
 * `requestAnimationFrame`, so the command proceeds on the timer there.
 *
 * The check is a timer rather than a `visibilitychange` listener because the
 * window may already be hidden when it is asked, and a store that coalesces
 * its renders on a timer while hidden needs that moment to commit the tab update.
 */
export const afterPaint = (fn: () => void, pollMs = 100): void => {
  let done = false
  const run = (): void => {
    if (done) return
    done = true
    fn()
  }
  requestAnimationFrame(() => requestAnimationFrame(run))
  const check = (): void => {
    if (done) return
    if (document.visibilityState === 'hidden') run()
    else setTimeout(check, pollMs)
  }
  setTimeout(check, pollMs)
}

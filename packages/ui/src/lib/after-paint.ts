/**
 * Runs `fn` once, after the next frame has been painted, or as soon as the
 * window is found hidden, since a hidden window paints no frames at all.
 *
 * An agent's browser command waits for its tab to be the one on screen,
 * because a `<webview>` nobody is looking at stops rasterising and its
 * screenshots come back blank. Two frames are the proof that the switch was
 * painted. But a hidden window (the app hidden, minimised, or covered) never
 * runs `requestAnimationFrame`, so waiting for frames there waits for ever:
 * every browser tool an agent called while the person was in another app
 * failed with "did not become visible in time", and the agent went looking
 * for a browser of its own. The tab is still brought forward; the command
 * then acts on it unpainted, which reading, clicking and scripting a page do
 * not need.
 *
 * The check is a timer rather than a `visibilitychange` listener because the
 * window may already be hidden when it is asked, and a store that coalesces
 * its renders on a timer while hidden needs that moment to commit the switch.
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

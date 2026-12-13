/** Let the shell dispose its host and detached runtimes before it exits. */
export const attachQuitSignals = (app, signals = process, { onSignal = () => {}, held = () => false } = {}) => {
  let quitting = false
  // A held quit (waiting on the person's answer, or ignored while agents
  // finish) is not a quit under way; any other is, including one disposal
  // has already taken over with preventDefault().
  app.on('before-quit', () => { if (!held()) quitting = true })
  const quit = () => {
    // A launcher may forward a signal the app has already received. A second
    // app.quit() must not overtake the asynchronous before-quit disposal.
    if (quitting) return
    quitting = true
    onSignal()
    app.quit()
  }
  signals.on('SIGTERM', quit)
  signals.on('SIGINT', quit)
  return {
    /**
     * The quit did not go ahead after all: it left the agents finishing in the
     * background (Keep agents running), so a later signal must quit again.
     */
    rearm: () => { quitting = false },
  }
}

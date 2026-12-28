/**
 * "Keep agents running after HarnessDesk quits" (macOS).
 *
 * The host lives in this process, so the agents it started live and die with
 * it. With the preference on, Quit while work is under way closes the
 * windows, hides the Dock icon and leaves the menu bar item showing what is
 * still running; the process quits for real once nothing is. With it off, or
 * with nothing running, Quit is what it always was.
 *
 * A forced quit skips all of this: "Quit Now" in the menu bar, an update
 * being installed, SIGTERM or SIGINT, and the system shutting down or logging
 * out. Nothing here keeps a Mac awake: a sleeping Mac runs nothing.
 */

/** The app-state key the Settings switch writes (`packages/ui/src/state/store.ts`). */
export const KEEP_AGENTS_RUNNING_PREFERENCE = 'keepAgentsRunning'

/** Whether this shell offers the behaviour at all, and whether the person turned it on. */
export const keepsAgentsRunning = (preferences, platform) =>
  platform === 'darwin' && preferences?.[KEEP_AGENTS_RUNNING_PREFERENCE] === true

/**
 * What a Quit does: `quit` disposes the host and exits, `finish` closes the
 * windows and waits for the work under way.
 */
export const quitPlan = ({ keepRunning, working, forced }) =>
  forced || !keepRunning || !(working > 0) ? 'quit' : 'finish'

/**
 * The windows a quit that finishes in the background closes: the app's own,
 * never one `keeps` claims. A computer-control indicator is one: closing it
 * takes control away and stops the agent using the computer
 * (`computer-control.mjs`), which is work this quit promised to let finish.
 * It leaves the screen when its lease ends.
 */
export const windowsToClose = (windows, keeps) =>
  windows.filter(window => !window.isDestroyed() && !keeps(window))

/** What the menu bar item says while the app finishes in the background. */
export const finishingSummary = (working) => {
  const agents = working === 1 ? '1 agent' : `${working} agents`
  return {
    title: String(working),
    status: `Finishing ${agents}…`,
    tooltip: `HarnessDesk is finishing ${agents} and quits when they are done.`,
    notification: {
      title: `HarnessDesk is finishing ${agents}`,
      body: 'It quits when they are done. Open HarnessDesk to keep working, or choose Quit Now in the menu bar.',
    },
  }
}

/** The menu bar item's menu while finishing: what runs, the way back, and the way out. */
export const finishingMenuTemplate = (working, { open, quitNow }) => [
  { label: finishingSummary(working).status, enabled: false },
  { type: 'separator' },
  { label: 'Open HarnessDesk', click: open },
  { label: 'Quit Now (stops the agents)', click: quitNow },
]

/**
 * Watches the host after a Quit and calls `quit` once nothing is under way.
 *
 * `working` is the host's count; one that throws is read as nothing left to
 * finish, because a host that cannot answer cannot finish anything either.
 * `onCount` hears each change, for the menu bar item.
 */
export const createFinisher = ({ working, quit, onCount, every = 2_000, timers = globalThis }) => {
  let timer = null
  let last = null
  const stop = () => {
    if (timer === null) return
    timers.clearInterval(timer)
    timer = null
  }
  const tick = () => {
    if (timer === null) return
    let count
    try { count = working() } catch { count = 0 }
    if (!(count > 0)) {
      stop()
      quit()
      return
    }
    if (count !== last) {
      last = count
      onCount?.(count)
    }
  }
  return {
    get active() { return timer !== null },
    start() {
      if (timer !== null) return
      last = null
      timer = timers.setInterval(tick, every)
      tick()
    },
    cancel: stop,
  }
}

/**
 * The `before-quit` decision, kept out of `main.mjs` so it can be tested.
 *
 * `decide` answers `quit` or `finish`; `enterBackground` hides the app and
 * starts the finisher. Native quit events wait for `dispose` to settle.
 * Only a Quit from an app-owned control can ask to abandon a stalled step.
 */
export const createQuitController = ({
  hasHost, decide, enterBackground, dispose, quit, askToAbandon,
  now = () => performance.now(), timers = globalThis, log = () => {}, logAbandoned = () => {},
}) => {
  let state = 'open'
  let forced = false
  let activeStep
  let question = null
  const dismissQuestion = () => {
    const pending = question
    question = null
    pending?.abort()
  }
  const exit = () => {
    state = 'exiting'
    quit()
  }
  const close = async () => {
    state = 'closing'
    try {
      await dispose(name => {
        activeStep = { name, startedAt: now() }
        dismissQuestion()
      })
    } catch (error) { log('shutdown failed', error) }
    if (state !== 'closing') return
    dismissQuestion()
    exit()
  }
  const quitFromUser = async () => {
    if (state !== 'closing') {
      if (state !== 'abandoning') quit()
      return
    }
    const step = activeStep
    if (question || !step || now() - step.startedAt <= 30_000) return
    const prompt = new AbortController()
    question = prompt
    let confirmed = false
    try { confirmed = await askToAbandon(prompt.signal) } catch (error) { log('the stalled shutdown question failed', error) }
    if (question !== prompt) return
    question = null
    if (!confirmed) return

    state = 'abandoning'
    let timeout
    try {
      await Promise.race([
        Promise.resolve().then(() => logAbandoned(step.name)),
        new Promise(resolve => { timeout = timers.setTimeout(resolve, 1_000) }),
      ])
    } catch (error) { log('the interrupted shutdown could not be recorded', error) }
    finally { timers.clearTimeout(timeout); exit() }
  }
  const run = async () => {
    if (forced || !hasHost()) return close()
    state = 'deciding'
    let plan = 'quit'
    try { plan = await decide() } catch (error) {
      log('could not decide whether to keep agents running; quitting', error)
    }
    if (plan === 'finish' && !forced && hasHost()) {
      state = 'finishing'
      enterBackground()
      return
    }
    return close()
  }
  const holdQuit = (event) => {
    if (state === 'exiting') return
    event.preventDefault()
    if (state === 'deciding' || state === 'closing' || state === 'abandoning') return
    if (state === 'finishing' && !forced) return
    void run().catch(error => log('quitting failed', error))
  }
  return {
    get state() { return state },
    /**
     * A quit now would be ignored: the agents are finishing in the background
     * and only a forced quit stops them. Such a quit is not under way, so a
     * signal after it must still quit (`attachQuitSignals`' `held`).
     */
    get ignoring() { return state === 'finishing' && !forced },
    /** The next quit, or the one being decided, stops the agents. */
    force() { forced = true },
    quitFromUser,
    beforeQuit: holdQuit,
    /** If the windows are already gone, finish disposal before allowing exit. */
    willQuit(event) {
      forced = true
      holdQuit(event)
    },
    /** A window came back while finishing: the app is open again. */
    reopen() {
      if (state !== 'finishing') return false
      state = 'open'
      return true
    },
    /** The finisher saw nothing left under way. */
    finished() {
      if (state !== 'finishing') return Promise.resolve()
      return close()
    },
  }
}

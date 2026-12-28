/**
 * Quitting kills the agents the app runs, so a quit over running work asks
 * first. These are the two decisions, kept pure so they can be tested without
 * a window: whether to ask, and what to say.
 */

/** Set to skip the question, for the scripts that quit the app and have no one to answer. */
export const QUIT_WITHOUT_ASKING = 'HARNESSDESK_QUIT_WITHOUT_ASKING'

/**
 * Whether this quit should ask. Not when nothing is working, not when the
 * question was already answered, a signal asked to quit (nobody is there to
 * answer one), or an update install is under way (the person already chose
 * Install and restart), and not when the environment says to quit without asking.
 */
export const shouldConfirmQuit = ({ working, answered = false, fromSignal = false, installing = false, env = {} }) =>
  Number.isInteger(working) && working > 0 && !answered && !fromSignal && !installing && !(env[QUIT_WITHOUT_ASKING] ?? '').trim().replace(/^0$/, '')

/** The message box for a quit over `working` conversations; button 0 quits, button 1 stays. */
export const quitPrompt = (working) => ({
  type: 'warning',
  buttons: ['Quit', 'Cancel'],
  defaultId: 1,
  cancelId: 1,
  message: working === 1 ? 'A conversation is still working.' : `${working} conversations are still working.`,
  detail: working === 1
    ? 'Quitting stops it. You can continue it when HarnessDesk opens again, but a message still being sent may be lost.'
    : 'Quitting stops them. You can continue them when HarnessDesk opens again, but a message still being sent may be lost.',
})

/** Whether the pressed button was Quit. */
export const quitChosen = (response) => response === 0

/** The native question for an explicit Quit over a stalled shutdown step. */
export const confirmStalledQuit = async (ask, signal) => quitChosen(await ask({
  type: 'warning',
  buttons: ['Quit Anyway', 'Keep Waiting'],
  defaultId: 1,
  cancelId: 1,
  message: 'HarnessDesk is still saving. Quit anyway?',
  detail: 'Unsaved work will be lost.',
  signal,
}))

/**
 * The question as a before-quit listener. Register it ahead of the disposal
 * listener and the signal listener: it holds the quit while the question is
 * open, and says so through `asking()`, so the signal listener can tell a quit
 * the person is deciding on from one that is going ahead — without guessing
 * from `defaultPrevented`, which disposal sets on every normal quit.
 *
 * `starting` counts the new chats a window is still starting. A quit that lets
 * the agents finish closes that window all the same, so it asks about those.
 */
export const attachQuitConfirmation = (app, { working, starting = () => 0, env = {}, ask, installing = () => false, finishesInBackground = async () => false }) => {
  let answered = false, fromSignal = false, asking = false
  app.on('before-quit', (event) => {
    if (!shouldConfirmQuit({ working: working(), answered, fromSignal, installing: installing(), env })) return
    event.preventDefault()
    if (asking) return
    asking = true
    const quit = () => {
      answered = true
      app.quit()
    }
    // A quit that leaves the agents finishing in the menu bar stops only the
    // chats a window is starting; one whose plan cannot be read stops them all.
    void Promise.resolve().then(finishesInBackground).catch(() => false).then(async (background) => {
      // A signal (or a skip) that came while the plan was read already decided this quit.
      if (fromSignal || answered) {
        asking = false
        return
      }
      const count = background ? starting() : working()
      if (count === 0) {
        asking = false
        return quit()
      }
      const response = await ask(quitPrompt(count))
      asking = false
      if (quitChosen(response)) quit()
    }).catch(() => { asking = false })
  })
  return {
    /** The question is open: this quit is held, not under way. */
    asking: () => asking,
    /** A signal asked to quit; nobody is there to answer. */
    signalled: () => { fromSignal = true },
    /** The quit is not the person's to decide (the last window closed where that quits). */
    skip: () => { answered = true },
    /** The app is open again after a quit that let the agents finish: the next quit asks again. */
    reset: () => { answered = false },
  }
}

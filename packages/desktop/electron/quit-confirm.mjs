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
 * answer one), or an update install has asked for its restart (the person
 * already chose it), and not when the environment says to quit without asking.
 */
export const shouldConfirmQuit = ({ working, answered = false, fromSignal = false, installing = false, env = {} }) =>
  Number.isInteger(working) && working > 0 && !answered && !fromSignal && !installing && !(env[QUIT_WITHOUT_ASKING] ?? '').trim().replace(/^0$/, '')

/**
 * The message box for a quit over `working` conversations; button 0 quits, button 1 stays. Replies that wait, behind a
 * turn or for a time the person set, are kept, so it names only one on its way to the agent. `starting` of them are new
 * chats whose first message has not left yet. Where the desk has `kept` it, that message waits in the Inbox. `left` is the
 * background work that cannot be continued as a turn can (`Host.workLeftRunning`): named, and all there is to ask about
 * when no other chat works.
 */
export const quitPrompt = (all, starting = 0, kept = true, left = null) => {
  const working = all - (left?.chats ?? 0)
  if (left && working <= 0) {
    return {
      type: 'warning', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `${left.work} ${left.several ? 'are' : 'is'} still running.`,
      detail: `${left.several ? 'They stop' : 'It stops'} when HarnessDesk quits.`,
    }
  }
  const one = working === 1, only = starting > 0 && starting >= working, stops = `Quitting stops ${one ? 'it' : 'them'}`
  return {
    type: 'warning',
    buttons: ['Quit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: only ? one ? 'A new chat is still starting.' : `${working} new chats are still starting.`
      : one ? 'A conversation is still working.' : `${working} conversations are still working.`,
    detail: (!only ? `${stops}. You can continue ${one ? 'it' : 'them'} when HarnessDesk opens again, but a message still being sent may be lost.${
        starting > 0 && kept ? ` The first message of ${starting === 1 ? 'a new chat' : 'the new chats'} will be in the Inbox.` : ''}`
      : kept ? `${stops}. ${one ? 'Its message' : 'Their messages'} will be in the Inbox when HarnessDesk opens again.`
        : `${stops}, and ${one ? 'its message' : 'their messages'} may be lost.`) +
      (left ? ` ${left.work} will not go on.` : ''),
  }
}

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
 * `starting` counts the new chats a window is still starting, `startsKept` says
 * whether the desk has saved their messages, `left` which background work ends for good. A quit that lets
 * the agents finish closes that window all the same, so it asks about those.
 *
 * `onStay` hears of every quit that is not an install's own, and again when the
 * person says no to it: an update still waiting to restart must stay where it is.
 * `askToRestart` puts the same question before an install restarts the app.
 */
export const attachQuitConfirmation = (app, { working, starting = () => 0, left = () => null, startsKept = () => true, env = {}, ask, installing = () => false, finishesInBackground = async () => false, onStay = () => {} }) => {
  let answered = false, fromSignal = false, asking = false
  app.on('before-quit', (event) => {
    const forInstall = installing()
    if (!forInstall) onStay()
    if (!shouldConfirmQuit({ working: working(), answered, fromSignal, installing: forInstall, env })) return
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
      const starts = starting(), count = background ? starts : working()
      if (count === 0) {
        asking = false
        return quit()
      }
      const response = await ask(quitPrompt(count, starts, startsKept(), background ? null : left()))
      asking = false
      if (quitChosen(response)) quit()
      else onStay()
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
    /**
     * Before an install restarts the app: the question Quit asks over chats at work, with the button named for what
     * it does. That restart stops them with "Keep agents running" on too, so the setting is not consulted.
     * True at once when there is nothing to ask, false while a question already stands, else the answer to come.
     */
    askToRestart: () => {
      if (asking) return false
      const count = working()
      if (!shouldConfirmQuit({ working: count, env })) return true
      // Held like a quit's question, so a quit meanwhile waits for this answer and a signal does not.
      asking = true
      return Promise.resolve()
        .then(() => ask({ ...quitPrompt(count, starting(), startsKept(), left()), buttons: ['Restart to Update', 'Cancel'] }))
        .then(quitChosen)
        .finally(() => { asking = false })
    },
  }
}

/**
 * What deserves a macOS notification, decided away from Electron.
 *
 * The host pushes every wire notification through here; this module answers
 * with either nothing or a finished { title, body } — main.mjs only draws.
 * Kept free of Electron imports so `node --test` can exercise every rule.
 *
 * The rules, in one place:
 * - Nothing while the window is focused. A notification about the screen you
 *   are looking at is noise, and the app already shows everything in-pane.
 * - Four kinds, individually silenceable from Settings › Notifications:
 *   a finished turn, a failed turn, an approval, and "needs you" — the agent
 *   asking a question only a person can answer.
 * - A merge asked for ahead of a turn's end is told as finished work once it is
 *   made, and as something that needs the person when it stopped.
 * - An interrupted turn is never announced: the user did that themselves.
 */

import { INTAKE_NOTIFICATION_KINDS } from './intake-notifications.mjs'

/** The kinds, with what the settings page should call them. */
export const SYSTEM_NOTIFICATION_KINDS = [
  {
    kind: 'turns',
    title: 'Finished turns',
    detail: 'An agent completed a turn, or a merge you asked for was made, while you were somewhere else.',
  },
  {
    kind: 'failures',
    title: 'Failures',
    detail: 'A turn ended badly — the error comes with it.',
  },
  {
    kind: 'approvals',
    title: 'Approvals',
    detail: 'An agent wants to run a command, edit files, or widen its sandbox.',
  },
  {
    kind: 'needsYou',
    title: 'Needs you',
    detail: 'An agent asked a question only you can answer, or a merge you asked for stopped.',
  },
  {
    kind: 'goalNeedsYou',
    title: 'Goals that need you',
    detail: 'A Goal changed to work that needs your decision.',
  },
  {
    kind: 'goalReadyToWrap',
    title: 'Goals ready to wrap',
    detail: 'A Goal settled and is ready for its receipt.',
  },
  // Unattended work a trigger started: decided in `intake-notifications.mjs`.
  ...INTAKE_NOTIFICATION_KINDS,
]

/**
 * The cheap pre-check: whether this wire notification could ever become an
 * OS notification. The broadcaster fires for every push the host makes —
 * streaming deltas most of all — and the shell asks for preferences before
 * calling `decide`; this lets it skip that round-trip for the overwhelming
 * majority that could never notify. Lives here, beside `decide`, so the two
 * lists of interesting events cannot drift apart unnoticed — and `decide`
 * still enforces every rule itself, so a caller that forgets this check is
 * merely slower, never wrong.
 */
export const relevant = (notification) => {
  if (notification?.method === 'goal/activity') return true
  if (notification?.method === 'worktree/mergeAsked') return ['merged', 'stopped'].includes(notification.params?.merge?.phase)
  if (!notification || notification.method !== 'event') return false
  const type = notification.params?.event?.type
  return type === 'turn/completed' || type === 'approval/requested'
}

const LIMIT = 140

const trim = (text) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > LIMIT ? `${line.slice(0, LIMIT - 1)}…` : line
}

/** Whether one kind is on: everything defaults on, and the master wins. */
const wants = (prefs, kind) => {
  if (!prefs || typeof prefs !== 'object') return true
  if (prefs.enabled === false) return false
  return prefs[kind] !== false
}

/**
 * One wire notification in, one OS notification or null out.
 *
 * `context.agentName(runtime)` and `context.sessionTitle(runtime, sessionId)`
 * are lookups the caller owns — the host knows both; this module never holds
 * state of its own, which is what keeps every rule testable with two lines.
 */
export const decide = (notification, context) => {
  if (context.focused) return null
  if (notification?.method === 'goal/activity') {
    const { goal, previous, activity, sentence } = notification.params ?? {}
    if (!goal || !activity || previous === activity) return null
    if (activity === 'needs-you' && wants(context.prefs, 'goalNeedsYou')) {
      return { kind: 'goalNeedsYou', goal, title: 'A Goal needs you', body: trim(sentence) }
    }
    if (activity === 'ready-to-wrap' && wants(context.prefs, 'goalReadyToWrap')) {
      return { kind: 'goalReadyToWrap', goal, title: 'A Goal is ready to wrap', body: trim(sentence) }
    }
    return null
  }
  if (notification?.method === 'worktree/mergeAsked') {
    const { runtime, sessionId, merge } = notification.params ?? {}
    if (!runtime || !sessionId) return null
    const title = context.sessionTitle?.(runtime, sessionId) ?? null
    if (merge?.phase === 'merged' && wants(context.prefs, 'turns')) {
      return { kind: 'turns', runtime, sessionId, title: trim(`Merged into ${merge.base}`), body: trim(title ?? 'The work you asked to have merged is in.') }
    }
    if (merge?.phase === 'stopped' && wants(context.prefs, 'needsYou')) {
      return { kind: 'needsYou', runtime, sessionId, title: 'A merge needs you', body: trim(merge.reason ?? title ?? 'It could not be made.') }
    }
    return null
  }
  if (!notification || notification.method !== 'event') return null
  const { runtime, event } = notification.params ?? {}
  if (!runtime || !event) return null
  const prefs = context.prefs
  const agent = context.agentName?.(runtime) ?? runtime

  if (event.type === 'turn/completed') {
    const status = event.turn?.status
    const sessionId = event.sessionId
    const title = context.sessionTitle?.(runtime, sessionId) ?? null
    if (status === 'completed' && wants(prefs, 'turns')) {
      return {
        kind: 'turns',
        runtime,
        sessionId,
        title: `${agent} finished`,
        body: trim(title ?? 'The turn is done.'),
      }
    }
    if (status === 'failed' && wants(prefs, 'failures')) {
      return {
        kind: 'failures',
        runtime,
        sessionId,
        title: `${agent} hit a problem`,
        body: trim(event.turn?.error?.message ?? title ?? 'The turn did not finish.'),
      }
    }
    // Interrupted is the user's own doing; announcing it would be an echo.
    return null
  }

  if (event.type === 'approval/requested') {
    const approval = event.approval ?? {}
    const sessionId = approval.sessionId
    const type = approval.type
    if (type === 'userInput' || type === 'elicitation') {
      if (!wants(prefs, 'needsYou')) return null
      const question =
        type === 'userInput'
          ? approval.questions?.[0]?.question
          : (approval.message ?? approval.reason)
      return {
        kind: 'needsYou',
        runtime,
        sessionId,
        title: `${agent} needs you`,
        body: trim(question ?? 'A question is waiting in the conversation.'),
      }
    }
    if (!wants(prefs, 'approvals')) return null
    const body =
      type === 'command'
        ? approval.command
        : type === 'fileChange'
          ? `Wants to change ${approval.changes?.length === 1 ? 'one file' : `${approval.changes?.length ?? 'some'} files`}.`
          : (approval.summary ?? 'An approval is waiting.')
    return {
      kind: 'approvals',
      runtime,
      sessionId,
      title: `${agent} is asking`,
      body: trim(body),
    }
  }

  return null
}

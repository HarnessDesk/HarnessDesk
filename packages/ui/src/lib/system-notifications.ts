/**
 * The macOS notification kinds, as the settings page names them.
 *
 * The desktop shell's decider (`packages/desktop/electron/notifications.mjs`,
 * with Intake's two kinds folded in from `intake-notifications.mjs`) keeps
 * the same ids and the same defaults-on reading; its test pins the id set,
 * and so does this file's, so the two lists cannot drift apart silently.
 * Everything defaults on: a notification the user never asked to silence
 * should arrive.
 */

export interface SystemNotificationKind {
  readonly kind: string
  readonly title: string
  readonly detail: string
}

export const SYSTEM_NOTIFICATION_KINDS: readonly SystemNotificationKind[] = [
  {
    kind: 'turns',
    title: 'Finished turns',
    detail: 'A runtime finished, or a merge you asked for was made, while you were elsewhere.',
  },
  {
    kind: 'failures',
    title: 'Failures',
    detail: 'A turn ended with an error.',
  },
  {
    kind: 'approvals',
    title: 'Approvals',
    detail: 'A runtime wants to run a command, edit files, or widen its sandbox.',
  },
  {
    kind: 'needsYou',
    title: 'Needs you',
    detail: 'A runtime asked you a question, or a merge you asked for stopped.',
  },
  {
    kind: 'goalNeedsYou',
    title: 'Goals that need you',
    detail: 'A Goal changed to work that needs your decision.',
  },
  {
    kind: 'goalReadyToWrap',
    title: 'Goals ready to wrap',
    detail: 'A Goal is ready for its receipt. This also controls Team completion alerts on your phone.',
  },
  {
    kind: 'triggerAttention',
    title: 'Unattended work that needs you',
    detail: 'A Goal a trigger opened is waiting on you, or stopped.',
  },
  {
    kind: 'triggerSkipped',
    title: 'A trigger was skipped',
    detail: 'Out of budget, over its limit, a fork, or no longer armed.',
  },
]

/** The stored switches, defensively read. Unknown shapes are an empty record. */
export const readSystemNotifications = (raw: unknown): Readonly<Record<string, boolean>> => {
  if (typeof raw !== 'object' || raw === null) return {}
  const out: Record<string, boolean> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'boolean') out[key] = value
  }
  return out
}

/** Whether one switch is on: everything defaults on, and the master wins. */
export const systemNotificationOn = (
  prefs: Readonly<Record<string, boolean>>,
  key: string,
): boolean => {
  if (prefs['enabled'] === false) return false
  return prefs[key] !== false
}

/**
 * Whether a background job's end may wake the agent that started it.
 *
 * When a job an agent started ends, the desk puts a notice into that
 * conversation. In a running turn the notice simply goes in; in an idle
 * conversation it may also open one turn, so the agent carries on from it.
 * Off, the notice still goes in and nothing is woken. A machine setting:
 * nothing a plugin, a job or a message carries can turn it on.
 */
export const JOB_WAKE_PREFERENCE = 'wakeOnJobEnd'

/** The stored preference, read: on unless it was turned off. */
export const jobWakeOf = (preferences: Readonly<Record<string, unknown>>): boolean =>
  preferences[JOB_WAKE_PREFERENCE] !== false

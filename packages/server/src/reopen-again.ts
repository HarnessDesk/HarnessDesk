import { isSessionBusy, isSessionGone, SessionContinuationAvailableError } from '@harnessdesk/protocol'

/** An agent whose program is not up, or went away while it was asked. */
export class AgentDownError extends Error {
  readonly code = 'notRunning'
  constructor(message: string) { super(message); this.name = 'AgentDownError' }
}

/** Whether an agent refused because its program is not up: one that is missing, was found and would not run, or ended while it was asked, too. */
export const isRuntimeDown = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  return error.code === 'notRunning' || error.code === 'crashed' || error.code === 'notInstalled' || error.code === 'unreadable' || error.code === 'spawnFailed'
}

/** The wait before each new try at opening a Seat's conversation once its turn has ended (#2919). */
export const REOPEN_WAITS_MS: readonly number[] = [2_000, 10_000, 30_000]

/**
 * How long to wait before asking again for a conversation that would not
 * open, `tries` of which were already waited for; null when asking again will
 * not help, or has been done enough.
 *
 * An agent that is stopped, or a conversation held open somewhere, comes back:
 * it gets every wait. One the agent no longer has gets none. Anything else may
 * be a slow moment and gets one, because the desk takes a member out of its
 * Team at the second such refusal in a row (`REOPEN_REFUSALS_TO_LET_GO`).
 */
export const reopenAgainAfter = (error: unknown, tries: number, waits: readonly number[] = REOPEN_WAITS_MS): number | null => {
  if (isSessionGone(error) || error instanceof SessionContinuationAvailableError) return null
  const allowed = isRuntimeDown(error) || isSessionBusy(error) ? waits.length : 1
  return tries < allowed ? waits[tries] ?? null : null
}

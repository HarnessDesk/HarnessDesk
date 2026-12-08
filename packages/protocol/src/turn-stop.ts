import type { Turn } from './session.js'

/** The line under a turn a person stopped. The next message, or the desk's Continue, carries on. */
export const STOPPED_TURN_LINE = 'Stopped. Send a message to continue.'

/** How to carry on is said once, under the latest turn; an earlier stopped turn was carried on already. */
const CARRY_ON = /\s*Send a message to continue\.?$/

/**
 * What a stopped turn says under it, read from the host's own record of how
 * it ended, so every surface that draws a transcript — the desk and the phone
 * — marks it the same way. A person's stop leaves the turn `interrupted`; a
 * quit or a dead process leaves it failed with the `interrupted` code and a
 * message naming why. Null for a turn that was not stopped. Only the latest
 * turn says how to carry on; an earlier one says only that it stopped.
 */
export const stoppedTurnLine = (turn: Pick<Turn, 'status' | 'error'>, latest = true): string | null => {
  const line = turn.status === 'interrupted' ? STOPPED_TURN_LINE
    : turn.status === 'failed' && turn.error?.code === 'interrupted' ? turn.error.message
      : null
  if (line === null || latest) return line
  return line.replace(CARRY_ON, '') || 'Stopped.'
}

import { QUIT_CUT_MESSAGE, turnWasStopped, type Turn } from '@harnessdesk/protocol'

export { cutTurn, QUIT_CUT_MESSAGE } from '@harnessdesk/protocol'

/** What a turn the host saw begin and never end says: the app was killed, or the computer went down. */
export const CLOSED_CUT_MESSAGE = 'HarnessDesk closed unexpectedly. Send a message to continue.'

/** Why a reply that waited behind that turn is held when the app opens again. */
export const QUIT_HELD = 'Stopped when HarnessDesk quit.'

/**
 * Whether the Lead reads a turn as stopped: somebody stopped it, or its agent or the app went away under it, so it
 * finished nothing to check. A quit is not one. Nobody stopped the work, and a stop drops the answer the person gave
 * before it about trying again.
 */
export const endedUnfinished = (turn: Pick<Turn, 'status' | 'error'> | undefined): boolean =>
  turn !== undefined && turnWasStopped(turn) && turn.error?.message !== QUIT_CUT_MESSAGE

/** A turn the host recorded as cut off, rather than one that finished or failed. */
export const isCutOff = (turn: Turn): boolean => turn.status === 'failed' && turn.error?.code === 'interrupted'

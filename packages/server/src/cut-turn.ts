import type { Turn } from '@harnessdesk/protocol'

export { cutTurn, QUIT_CUT_MESSAGE } from '@harnessdesk/protocol'

/** What a turn the host saw begin and never end says: the app was killed, or the computer went down. */
export const CLOSED_CUT_MESSAGE = 'HarnessDesk closed unexpectedly. Send a message to continue.'

/** Why a reply that waited behind that turn is held when the app opens again. */
export const QUIT_HELD = 'Stopped when HarnessDesk quit.'

/** A turn the host recorded as cut off, rather than one that finished or failed. */
export const isCutOff = (turn: Turn): boolean => turn.status === 'failed' && turn.error?.code === 'interrupted'

import { limitReachedText, type CarryOnIncidentView } from '@harnessdesk/protocol'

/** What holds up a seat that waits for the person with no request open, as its row in the window and a phone both say it. */
export const QUEUE_PAUSED = 'Queued work is paused'

/** A seat whose agent this desk does not have. */
export const RUNTIME_NOT_ADDED = 'This agent is not added to HarnessDesk.'

/**
 * What happened, in a sentence that names who: a usage limit, or a refusal
 * over the account's billing, which is credit to add rather than a reset to
 * wait for (blind tests sam-26, kenji-18).
 */
export const carryOnCauseText = (incident: Pick<CarryOnIncidentView, 'cause' | 'limit'>, who: string): string =>
  incident.cause === 'billing' ? `${who} was refused for its account’s billing or balance` : limitReachedText(who, incident.limit)

/** What an asked incident says first: what stopped the conversation, or, once the limit has reset, that it can go on. */
export const carryOnAskedText = (incident: Pick<CarryOnIncidentView, 'cause' | 'choices' | 'limit'>, who: string): string =>
  incident.choices.continue ? `${who}’s usage limit has reset` : carryOnCauseText(incident, who)

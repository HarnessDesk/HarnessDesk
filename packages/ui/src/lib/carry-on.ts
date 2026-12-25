import type { CarryOnIncidentView, CarryOnSide, CarryOnTarget, CarryOnTargetState } from '@harnessdesk/protocol'

import { formatReset } from './limits'

/**
 * The words a carry-on incident is said in, shared by the card over the
 * composer and the kept copy in the inbox, so the two never disagree.
 *
 * Every name is the one the host put in the view — the agent's presentation
 * name and the account's nickname or ordinal — never a runtime id or an
 * email (AGENTS.md rule 8).
 */

/** "Agent · work", or the agent alone when it has one account. */
export const carryOnName = (side: Pick<CarryOnSide, 'name' | 'account'>): string =>
  side.account ? `${side.name} · ${side.account}` : side.name

/** What the first answer says it will do: go on with another agent, in a conversation of its own. */
export const carryOnSwitchLabel = (target: CarryOnTarget): string => `Continue in ${carryOnName(target)}`

/**
 * Whether a candidate can take the work now. A signed-out account cannot,
 * and neither can one with no room (tier 3): the card leaves both out
 * rather than offer somewhere the answer would only be refused.
 */
export const carryOnCanTake = (target: CarryOnTarget): boolean => target.state !== 'signedOut' && target.tier < 3

/**
 * The words of the card's "other" link, naming what its menu holds: other
 * accounts of the same agent, other agents, or both.
 */
export const carryOnOthersLabel = (others: readonly Pick<CarryOnTarget, 'sameAgent'>[]): string => {
  const accounts = others.some(other => other.sameAgent)
  const agents = others.some(other => !other.sameAgent)
  return accounts && agents ? 'Choose another…' : agents ? 'Other agent…' : 'Other account…'
}

/** The heading a candidate is listed under when the menu holds both kinds. */
export const carryOnOthersGroup = (target: Pick<CarryOnTarget, 'sameAgent'>): string =>
  target.sameAgent ? 'Accounts' : 'Agents'

/** Why another account of the same agent is not a pick for "Always do this". */
export const CARRY_ON_ONCE = 'You pick an account each time'

/** The one chip a candidate that is not simply available wears. */
export const CARRY_ON_TARGET_CHIP: Readonly<Record<CarryOnTargetState, string>> = {
  nearlyOut: 'Nearly out',
  apiKey: 'API key',
  signedOut: 'Signed out',
}

/** The varying fact beside the card's sentence: when the account comes back, or came back. */
export const carryOnResetLine = (incident: Pick<CarryOnIncidentView, 'resetsAt' | 'choices'>, now = Date.now()): string =>
  incident.resetsAt === undefined ? 'No reset time known' : `${incident.choices.continue ? 'Reset' : 'Resets'} at ${formatReset(incident.resetsAt, now)}`

/**
 * What happened, in a sentence that names who: a usage limit, or a refusal
 * over the account's billing, which is credit to add rather than a reset to
 * wait for (blind tests sam-26, kenji-18).
 */
export const carryOnCauseText = (incident: Pick<CarryOnIncidentView, 'cause'>, who: string): string =>
  incident.cause === 'billing' ? `${who} was refused for its account’s billing or balance` : `${who} reached its usage limit`

/** What an asked incident says first: what stopped the conversation, or, once the limit has reset, that it can go on. */
export const carryOnAskedText = (incident: Pick<CarryOnIncidentView, 'cause' | 'choices'>, who: string): string =>
  incident.choices.continue ? `${who}’s usage limit has reset` : carryOnCauseText(incident, who)

/**
 * A failed turn the agent refused over the account's billing or balance, as its record says: the adapter's own flag,
 * or, on a turn recorded before that flag existed, the adapter's own billing words at the head of its message.
 */
export const turnRefusedForBilling = (error: { readonly code?: string; readonly message?: string; readonly billing?: true } | null | undefined): boolean =>
  error?.code === 'credits' && (error.billing === true || / was refused for billing\b/.test(error.message ?? ''))

/** What an older desk wrote under a person's Stop; it read as though they had turned a prompt down. */
export const CARRY_ON_STOPPED_BEFORE = 'stopped at your answer'
/** What a Stop says now. */
export const CARRY_ON_STOPPED_NOTE = 'You stopped it'

/**
 * A kept copy of a carry-on notice in today's words, re-read from its record: a billing refusal kept as a usage
 * limit before billing had words of its own says billing, and an older Stop's note says the person stopped it.
 */
export const keptCarryOnWords = (entry: { readonly title: string; readonly body?: string }, billing: boolean): { readonly title: string; readonly body?: string } => ({
  title: billing ? entry.title.replace(' reached its usage limit', ' was refused for its account’s billing or balance') : entry.title,
  ...(entry.body !== undefined ? { body: entry.body === CARRY_ON_STOPPED_BEFORE ? CARRY_ON_STOPPED_NOTE : entry.body } : {}),
})

/** What the person can do about a billing refusal, said where a usage limit says when it resets. */
export const CARRY_ON_BILLING_LINE = 'Add credit to that account, or carry on with another account or agent'

/**
 * The id an incident's inbox copy is kept under, one for each question: what to do about a limit, whether to go on after
 * its reset, and the same again each time a conversation that went on runs out.
 */
export const carryOnKept = (one: Pick<CarryOnIncidentView, 'incidentId' | 'question' | 'choices' | 'state'>): string =>
  `carry-on:${one.incidentId}${one.question ? `:${one.question}` : ''}:${one.choices.continue ? 'back' : one.state}`

/**
 * The kept copy of one state of an incident, or nothing for a state that is
 * not news (`deciding`, `sending`, `cleared`): the card and the transcript's
 * marker are where those show.
 */
export const carryOnInboxTitle = (incident: CarryOnIncidentView, now = Date.now()): string | null => {
  const what = carryOnCauseText(incident, carryOnName(incident.from))
  switch (incident.state) {
    case 'asked':
      return incident.choices.continue ? `${carryOnAskedText(incident, carryOnName(incident.from))}. Continue when you’re ready.` : `${what}. Choose how to carry on.`
    case 'moved':
      return incident.to ? `${what}. Continued on ${carryOnName(incident.to)}.` : `${what}. Continued elsewhere.`
    case 'waiting-reset':
      return incident.resetsAt === undefined
        ? `${what}. Waiting for it to reset.`
        : `${what}. Waiting for it to reset at ${formatReset(incident.resetsAt, now)}.`
    case 'stopped':
      return `${what}. The conversation stopped.`
    default:
      return null
  }
}

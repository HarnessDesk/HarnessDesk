import type { RuntimeId, SessionId } from './ids.js'
import { limitReachedText, type SpentLimit } from './limit-refusal.js'
import type { CarryOnCause, CarryOnItem, CarryOnMode, CarryOnPhase, CarryOnSide } from './items.js'

/**
 * Carrying a conversation on past a usage limit.
 *
 * When a turn fails because its account is out, the desk can hand the
 * conversation to another agent, wait for the reset, or stop — asking first,
 * or by a rule the person set — or move it to another account of the same
 * agent, which only the person does, on the card, each time. This module is the vocabulary host and renderer share: the rule and
 * its per-agent override, the incident the host keeps while it decides, and
 * the decision the person sends back.
 *
 * A machine setting, like the question wait: nothing a repository or a
 * message carries can change it.
 */
export const CARRY_ON_PREFERENCE = 'carryOn'

/**
 * - `ask` shows a card over the composer and waits for an answer.
 * - `handoff` continues with another agent that has room and may work now, then says so; with none it asks.
 * - `wait` retries once just after a known reset; with none known it stops.
 * - `stop` leaves the conversation stopped, and still says so.
 *
 * None of them takes another account of the same agent: that is the person's pick, for one conversation.
 */
export const CARRY_ON_CHOICES = ['ask', 'handoff', 'wait', 'stop'] as const
export type CarryOnChoice = (typeof CARRY_ON_CHOICES)[number]

export interface CarryOnPolicy {
  /** The desk-wide rule. An agent's own `whenOut` overrides it. */
  readonly onLimit: CarryOnChoice
  /** Whether a conversation may leave its agent for another one, in a new conversation. */
  readonly otherAgents: boolean
}

export const DEFAULT_CARRY_ON: CarryOnPolicy = { onLimit: 'ask', otherAgents: true }

/** The stored preference, read: an absent, malformed or unknown field is its default. */
export const carryOnPolicyOf = (preferences: Readonly<Record<string, unknown>> | undefined): CarryOnPolicy => {
  const stored = preferences?.[CARRY_ON_PREFERENCE]
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return DEFAULT_CARRY_ON
  const { onLimit, otherAgents } = stored as { onLimit?: unknown; otherAgents?: unknown }
  return {
    onLimit: (CARRY_ON_CHOICES as readonly unknown[]).includes(onLimit) ? (onLimit as CarryOnChoice) : DEFAULT_CARRY_ON.onLimit,
    otherAgents: typeof otherAgents === 'boolean' ? otherAgents : DEFAULT_CARRY_ON.otherAgents,
  }
}

/** Where a rule was read from — and so where "Always do this" writes. */
export type CarryOnScope = 'desk' | 'agent'

/**
 * The rule that applies to one agent: its own (`accountPools[agent].whenOut`, in the desk rule's words) when it set
 * one, the desk's otherwise. An unknown stored value is read as absent. A rule that continues with another agent asks
 * while the person keeps conversations inside their agent (`otherAgents` off).
 */
export const carryOnFor = (
  policy: CarryOnPolicy,
  pool: { readonly whenOut?: string } | undefined,
): { readonly choice: CarryOnChoice; readonly from: CarryOnScope } => {
  const own = (CARRY_ON_CHOICES as readonly unknown[]).includes(pool?.whenOut) ? pool!.whenOut as CarryOnChoice : null
  const choice = own ?? policy.onLimit
  return { choice: choice === 'handoff' && !policy.otherAgents ? 'ask' : choice, from: own ? 'agent' : 'desk' }
}

// ------------------------------------------------------------------ incidents

/**
 * Who a stuck conversation belongs to, which decides where its question shows:
 * an ordinary chat gets the card over its composer, a Team or Flow seat its
 * Team's notice, and a Lead chat the Lead's inbox — never the composer card.
 */
export const CARRY_ON_OWNERS = ['chat', 'seat', 'lead'] as const
export type CarryOnOwner = (typeof CARRY_ON_OWNERS)[number]

/**
 * - `deciding`: claimed, nothing sent yet.
 * - `asked`: waiting for the person's answer.
 * - `waiting-reset`: the reset is waited for. What happens then is the person's: it goes on by itself when they said so
 *   on this card, are there, or let the agent work while they are away; otherwise it is `asked` again.
 * - `sending`: the continuing turn is being sent; a restart here never resends.
 * - `moved`: continued on another account or agent.
 * - `stopped`: left stopped, by choice or because nothing had room.
 * - `cleared`: over — the retry ran, or the person used the conversation.
 */
export const CARRY_ON_STATES = ['deciding', 'asked', 'waiting-reset', 'sending', 'moved', 'stopped', 'cleared'] as const
export type CarryOnState = (typeof CARRY_ON_STATES)[number]

/**
 * Where a candidate stands, when it is not simply available: offered on the
 * card only, never taken automatically.
 */
export const CARRY_ON_TARGET_STATES = ['nearlyOut', 'apiKey', 'signedOut'] as const
export type CarryOnTargetState = (typeof CARRY_ON_TARGET_STATES)[number]

/** One place the conversation could go on. Names come from the runtime's presentation, never an email. */
export interface CarryOnTarget {
  readonly runtime: RuntimeId
  /** The agent's display name. */
  readonly name: string
  /** The account's nickname or ordinal ("account 2"). */
  readonly account?: string
  /** The model it would continue on. */
  readonly model?: string
  readonly mode: CarryOnMode
  /** The pacing tier: 0 room with a known reset, 1 room with the reset unknown, 2 nearly spent, 3 out. */
  readonly tier: 0 | 1 | 2 | 3
  readonly state?: CarryOnTargetState
  /** Another account of an agent that already ran out here: picked by hand each time, never the first answer and never a rule. */
  readonly sameAgent?: true
}

/** A conversation, named across the whole app. */
export interface CarryOnKey {
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
}

/** One incident, as the renderer sees it: no email and no paths. */
export interface CarryOnIncidentView {
  readonly incidentId: string
  /** Which question of this incident it is: one that went on and reached a limit again asks anew. Absent for the first. */
  readonly question?: number
  readonly runtime: RuntimeId
  readonly sessionId: SessionId
  readonly owner: CarryOnOwner
  readonly state: CarryOnState
  readonly cause: CarryOnCause
  /** What ran out, where the refusal said. */
  readonly limit?: SpentLimit
  /** The turn that was refused; absent from a desk that does not say. */
  readonly turnId?: string
  readonly from: CarryOnSide
  /** Where it went, once `moved`. */
  readonly to?: CarryOnSide
  readonly mode?: CarryOnMode
  /** The conversation it continued in, after a handoff. */
  readonly link?: CarryOnKey
  /** When the stuck account's limit resets, when known. */
  readonly resetsAt?: number
  /** When the reset is acted on, while `waiting-reset`. */
  readonly nextAt?: number
  readonly openedAt: number
  readonly choices: {
    /** What the first answer takes: the best other agent, when one has room. */
    readonly target?: CarryOnTarget
    /** Whether "Wait until reset" is possible — a reset time is known. */
    readonly wait: boolean
    /** The reset has come and nothing was sent: the conversation goes on where it is when the person says so. */
    readonly continue?: true
  }
  /**
   * The rest, for the card's list: other agents first, then the other accounts of the same agent; nearly spent,
   * API-key and signed-out ones included.
   */
  readonly others: readonly CarryOnTarget[]
  /** The level "Always do this" writes to. */
  readonly alwaysScope: CarryOnScope
  /** One plain sentence when something needs saying, such as "may already have been sent". */
  readonly note?: string
}

/**
 * The answers an `asked` incident takes; `ask` is not one. `switch` moves it to `target`. `wait` is a yes to going on at that reset, whoever is there
 * then; `continue` is the same yes once the reset has come, and is never a rule.
 */
export const CARRY_ON_DECISIONS = ['continue', 'switch', 'wait', 'stop'] as const
export type CarryOnDecisionChoice = (typeof CARRY_ON_DECISIONS)[number]

/** The person's answer to an `asked` incident. */
export interface CarryOnDecision {
  readonly incidentId: string
  /** The `question` the card showed. An answer to an earlier one is refused: it was about another limit. */
  readonly question?: number
  readonly choice: CarryOnDecisionChoice
  /** A runtime from the card's candidates; absent takes the top one. The host checks it, not the validator. */
  readonly target?: RuntimeId
  /**
   * Write the choice as the rule at `alwaysScope`: a switch to another agent becomes `handoff`. One to another account
   * of the same agent is for this conversation only, and the host saves nothing for it.
   */
  readonly always: boolean
}

// --------------------------------------------------------------------- marker

/**
 * What the transcript marker says, in words the desktop and the phone share.
 *
 * - `headline`: what happened, naming both sides — agent, account and model.
 * - `detail`: why (the cause, naming the agent and account that ran out) and when its
 *   limit resets, when known; a note the host recorded follows it.
 * - `why`: the cause, where the headline stands alone and a surface with room for no more keeps it for a hover.
 * - `link`: the words of the link to the other conversation of a handoff.
 */
export interface CarryOnMarkerText {
  readonly headline: string
  readonly detail?: string
  readonly why?: string
  readonly link?: string
}

/** The fields of a marker its words are made from; the item itself fits. */
export type CarryOnMarkerInput = Pick<CarryOnItem, 'phase' | 'cause' | 'limit' | 'from' | 'to' | 'resetsAt' | 'link' | 'note'>

/** Formats a reset time the way the surface says times, such as "3:40 PM" or "Fri 3:40 PM". */
export type CarryOnTimeFormat = (at: number) => string

/**
 * An account label is a nickname or an ordinal. Anything shaped like an email
 * address is never shown, even if a record carried one by mistake.
 */
const accountLabel = (account: string | undefined): string | undefined => {
  const label = account?.trim()
  return label && !label.includes('@') ? label : undefined
}

/**
 * A model as a person reads it. Some agents name a model by a list — the
 * provider, then the model — which reached the transcript as its JSON
 * (`["provider","model-name"]`); the last name in it is the model's. An agent's
 * bare "default" names none, so it is left out.
 */
export const carryOnModelText = (model: string | undefined): string | undefined => {
  const text = model?.trim()
  if (!text || /^default(?:\s*\([^)]*\))?$/i.test(text)) return undefined
  if (!text.startsWith('[')) return text
  try {
    const names = JSON.parse(text) as unknown
    if (Array.isArray(names)) return names.filter((name): name is string => typeof name === 'string' && name.trim() !== '').at(-1)?.trim()
  } catch { /* not a list after all */ }
  return text
}

/** One side, as "Agent · account · model", with what is unknown left out. */
export const carryOnSideText = (side: CarryOnSide, options: { readonly model?: boolean } = {}): string =>
  [side.name, accountLabel(side.account), options.model === false ? undefined : carryOnModelText(side.model)].filter(Boolean).join(' · ')

/**
 * Who ran out, named as the headline names a side: "Agent · account", or the
 * agent alone. A bare label such as "work" would read as a sentence about work.
 */
const subjectOf = (side: CarryOnSide): string => carryOnSideText(side, { model: false })

const CAUSE: Readonly<Record<CarryOnCause, (who: string, limit?: SpentLimit) => string>> = {
  credits: (who, limit) => limitReachedText(who, limit),
  // Refused with a 429 and still a limit: the card said so, and so does this.
  rateLimit: (who, limit) => limitReachedText(who, limit),
  blocked: (who) => `${who} has no usage left`,
  billing: (who) => `${who} was refused for billing`,
}

/** The cause in a sentence, and the reset time when one is known. */
const causeAndReset = (item: CarryOnMarkerInput, time: CarryOnTimeFormat, reset = true): string =>
  [CAUSE[item.cause](subjectOf(item.from), item.limit), reset && item.resetsAt !== undefined ? `resets ${time(item.resetsAt)}` : undefined]
    .filter(Boolean)
    .join(' · ')

/**
 * A note the host recorded, as a sentence: the service writes some as phrases
 * ("no reset time known"), which open with a capital here. Only the note —
 * a name keeps the case its presentation gives it.
 */
const noteText = (note: string | undefined): string | undefined => {
  const text = note?.trim()
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}` : undefined
}

const sentence = (...parts: (string | undefined)[]): string | undefined => {
  const shown = parts.map((part) => part?.trim()).filter((part): part is string => !!part)
  return shown.length === 0 ? undefined : shown.map((part) => (/[.!?]$/.test(part) ? part : `${part}.`)).join(' ')
}

/** The `from` side, with its model dropped when it is the model the conversation went on with. */
const fromText = (item: CarryOnMarkerInput): string =>
  carryOnSideText(item.from, { model: !item.to?.model || item.to.model !== item.from.model })

/** Why the conversation stopped, when the host did not say. */
const EXHAUSTED_NOTE = 'No other account or agent has room'

/**
 * The marker's words for each phase. Names come from the record, which the
 * host fills from the runtime's presentation and the account's label — never
 * a runtime id and never an email.
 */
export const CARRY_ON_MARKER: Readonly<Record<CarryOnPhase, (item: CarryOnMarkerInput, time: CarryOnTimeFormat) => CarryOnMarkerText>> = {
  switched: (item, time) => ({
    headline: item.to ? `Switched from ${fromText(item)} to ${carryOnSideText(item.to)}` : `Switched from ${fromText(item)}`,
    ...optional('detail', sentence(causeAndReset(item, time), noteText(item.note))),
  }),
  left: (item, time) => ({
    headline: item.to ? `Continued in a new conversation with ${carryOnSideText(item.to)}` : 'Continued in a new conversation',
    // One line is enough in the conversation that was left: the other one says why.
    ...optional('detail', sentence(noteText(item.note))),
    ...optional('why', sentence(causeAndReset(item, time))),
    ...(item.link ? { link: 'Open' } : {}),
  }),
  arrived: (item, time) => ({
    headline: item.to ? `Continued from ${fromText(item)} on ${carryOnSideText(item.to)}` : `Continued from ${fromText(item)}`,
    ...optional('detail', sentence(causeAndReset(item, time), noteText(item.note))),
    ...(item.link ? { link: 'Earlier history' } : {}),
  }),
  waiting: (item, time) => ({
    headline: item.resetsAt !== undefined
      ? `Waiting for ${carryOnSideText(item.from)} to reset at ${time(item.resetsAt)}`
      : `Waiting for ${carryOnSideText(item.from)} to reset`,
    ...optional('detail', sentence(causeAndReset(item, time, false), noteText(item.note))),
  }),
  resumed: (item) => ({
    headline: `Resumed on ${carryOnSideText(item.from)} after its reset`,
    ...optional('detail', sentence(noteText(item.note))),
  }),
  // A stop can leave the conversation open elsewhere too (the move found it in
  // use there): the note says where, and the link opens it.
  stopped: (item, time) => ({
    headline: `Stopped on ${carryOnSideText(item.from)}`,
    ...optional('detail', sentence(causeAndReset(item, time), noteText(item.note))),
    ...(item.link ? { link: 'Open' } : {}),
  }),
  exhausted: (item, time) => ({
    headline: `Stopped on ${carryOnSideText(item.from)}`,
    ...optional('detail', sentence(causeAndReset(item, time), noteText(item.note ?? EXHAUSTED_NOTE))),
  }),
}

/**
 * Whether a marker says the turn it is in ended at a limit. The others open the turn that went on: that turn can be
 * refused too, for a reason of its own.
 */
export const carryOnEndsTurn = (phase: CarryOnPhase): boolean =>
  phase === 'left' || phase === 'waiting' || phase === 'stopped' || phase === 'exhausted'

/** The marker's words for one item. */
export const carryOnMarker = (item: CarryOnMarkerInput, time: CarryOnTimeFormat): CarryOnMarkerText =>
  CARRY_ON_MARKER[item.phase](item, time)

/** The marker as one plain line, for a surface with no room for a divider (the phone). */
export const carryOnMarkerLine = (item: CarryOnMarkerInput, time: CarryOnTimeFormat): string => {
  const text = carryOnMarker(item, time)
  return sentence(text.headline, text.why, text.detail) ?? text.headline
}

function optional<K extends string>(key: K, value: string | undefined): { [P in K]?: string } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: string }
}

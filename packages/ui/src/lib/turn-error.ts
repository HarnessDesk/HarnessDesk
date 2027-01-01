import {
  carryOnEndsTurn, isWindowReset, limitSentence, readLimitRefusal, statedResetOf, tooManyRequestsMessage,
  type CarryOnIncidentView, type RuntimeInfo, type SeatFix, type SpentLimit, type Turn, type TurnError, type UserContent,
} from '@harnessdesk/protocol'

import { fixWords } from './agents'
import { formatReset } from './limits'

/**
 * A failure's own words read as a limit, or as they came: for a place that has only the message, such as a row's
 * failed mark, and for turns recorded before the adapters said it themselves.
 */
export const limitWords = (message: string, agent: string): string => {
  const read = readLimitRefusal(message)
  return !read ? message : read.throttle ? tooManyRequestsMessage(agent) : limitSentence(agent, read.limit)
}

/** What a failed turn ran out of, as its record says, or its words do. */
export const spentLimitIn = (error: TurnError): SpentLimit | undefined => {
  if (error.limit) return error.limit
  const read = readLimitRefusal(error.message)
  return read && !read.throttle ? read.limit : undefined
}

/**
 * Whether a turn refused with a 429 was refused at a usage limit, by the rule the host asks its question by: the card
 * about this turn, wherever it is asked, or the marker that ended the turn there; a limit the refusal names; or a reset
 * further off than a throttle lasts. A marker that opens a turn is about the one before it. Otherwise there were only
 * too many requests at once.
 */
export const limitStands = (turn: Turn, incident?: CarryOnIncidentView, now = Date.now()): boolean =>
  asksAbout(incident, turn) || turn.items.some(item => item.type === 'carryOn' && carryOnEndsTurn(item.phase)) ||
  turn.error?.limit !== undefined || isWindowReset(turn.error?.resetsAt, turn.completedAt ?? now)

/** Whether an incident is about this turn. A desk that does not name the turn is read by when the incident opened. */
export const asksAbout = (incident: CarryOnIncidentView | undefined, turn: Turn): boolean =>
  incident !== undefined && (incident.turnId !== undefined ? incident.turnId === String(turn.id) : incident.openedAt >= (turn.completedAt ?? 0))

export const reportedUsageLimit = (error: TurnError): 'credits' | 'rateLimit' | undefined => {
  if (error.code === 'credits' || error.code === 'rateLimit') return error.billing ? undefined : error.code
  return (error.code === undefined || error.code === 'unknown') && spentLimitIn(error) ? 'credits' : undefined
}

/**
 * The one thing that helps after a failed turn, chosen from what kind of
 * failure it was (`AgentError['code']`, which the adapter fills in).
 *
 * Every remedy is a door that already exists: the sign-in, the usage window
 * and the runtime's page in Settings are the same `SeatFix` routes the
 * refusal sheet uses (`app/seat-fixes.ts`), worded by `fixWords` from the
 * runtime's own presentation; another try queues the turn's own prompt again,
 * as the answer row's retry queues its message. Each is gated on what the
 * runtime can do, never on which runtime it is.
 *
 * Offered nothing: a turn being retried already, an interrupted turn (the
 * person stopped it), a sandbox refusal (the answer is in the approval policy,
 * not here), and a turn with no code at all — an agent that only said it
 * stopped, for a reason no remedy here is known to fix.
 */
export type TurnErrorAction =
  | { readonly kind: 'fix'; readonly fix: SeatFix; readonly label: string }
  | { readonly kind: 'retry'; readonly label: string }
  | { readonly kind: 'chooseModel'; readonly label: string }

export const turnErrorAction = (
  error: TurnError,
  runtime: RuntimeInfo | undefined,
  /** Whether this turn's prompt can be queued again: the last turn, in a conversation that can still run. */
  canRetry: boolean,
  canChooseModel = false,
  /** Whether somebody signed in to this agent since it refused: another try is then the way on. */
  signedIn = false,
  /** Too many requests at once rather than a spent limit: another try is all it needs. */
  throttled = false,
): TurnErrorAction | null => {
  if (error.retrying) return null
  const fix = (made: SeatFix, info: RuntimeInfo): TurnErrorAction =>
    ({ kind: 'fix', fix: made, label: fixWords(made, info.presentation.name) })
  switch (error.code) {
    case 'auth':
      if (signedIn) return canRetry ? { kind: 'retry', label: 'Try again' } : null
      // The line beside it already names the agent.
      return runtime?.capabilities.account ? { kind: 'fix', fix: { kind: 'signIn', runtime: runtime.id }, label: 'Sign in' } : null
    case 'credits':
    case 'rateLimit':
      if (throttled) return canRetry ? { kind: 'retry', label: 'Try again' } : null
      // One model's window is spent: the way on is beside it, in the same conversation.
      if (error.limit?.model && canChooseModel) return { kind: 'chooseModel', label: 'Choose another model' }
      return runtime?.capabilities.metered ? fix({ kind: 'usage', runtime: runtime.id }, runtime) : null
    case 'versionGate':
    case 'runtimeUnavailable':
      return runtime ? fix({ kind: 'runtime', runtime: runtime.id }, runtime) : null
    case 'modelUnavailable':
      return canChooseModel ? { kind: 'chooseModel', label: 'Choose another model' } : null
    case 'network':
    case 'protocol':
    case 'unknown':
      return canRetry ? { kind: 'retry', label: 'Try again' } : null
    default:
      return null
  }
}

/**
 * When a turn's usage limit resets, said after the turn's own sentence: the
 * reset the adapter read from the refusal (`TurnError.resetsAt`), for a limit
 * only, and only while it is still ahead. A runtime with no meter has no other
 * place that says it (#2317). A turn recorded before its adapter read it is read here, from when it ended.
 */
export const turnErrorResetLine = (error: TurnError, endedAt?: number | null, now = Date.now()): string | null => {
  if (error.code !== 'credits' && error.code !== 'rateLimit') return null
  const resetsAt = error.resetsAt ?? (endedAt == null ? undefined : statedResetOf(error.message, endedAt))
  return resetsAt !== undefined && resetsAt > now ? `It resets at ${formatReset(resetsAt, now)}.` : null
}

/**
 * What the person sent in a turn, to send again. Desk provenance stays with
 * the message it described: a second try is the person's own, sent now.
 */
export const promptOf = (turn: Turn): readonly UserContent[] => {
  const sent = turn.items.find(item => item.type === 'userMessage')
  if (!sent || sent.type !== 'userMessage') return []
  return sent.content.map(part => {
    if (part.type !== 'text' || part.deskContext === undefined) return part
    const { deskContext: _deskContext, ...rest } = part
    return rest
  })
}

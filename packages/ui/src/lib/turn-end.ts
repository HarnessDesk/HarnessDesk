import {
  REJECTED_KEY_MESSAGE, connectionWaitWords, limitSentence, readLimitRefusal, sessionKey, signedOutMessage, stoppedTurnLine, tooManyRequestsMessage, turnElapsedMs,
  type Session, type Turn, type TurnError,
} from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { instant } from './clock'
import { formatDuration } from './duration'
import { said } from './item-words'
import { clockFormat } from './limits'
import { homeRelativeText } from './paths'
import { sanitizeText } from './sanitize'
import { sessionUnavailable } from './session-unavailable'
import { isRecordConversation } from './team-record'
import { asksAbout, limitStands, promptOf, reportedUsageLimit, spentLimitIn, turnErrorAction, turnErrorResetLine, type TurnErrorAction } from './turn-error'

/**
 * What the end of a turn says (`components/TurnTail.tsx`): that it was
 * stopped, why it failed and the one thing that helps, and when it ended. A
 * find in the conversation reads it from here too.
 */
export interface TurnEnd {
  /** It ended well and showed nothing at all. */
  readonly silent: boolean
  readonly stopped: string | null
  /** The way on from a stop, on the last turn only. */
  readonly goesOn: boolean
  readonly failure: {
    readonly text: string
    readonly calm: boolean
    readonly details: string | null
    /** What the button beside it says, and does. */
    readonly remedy: { readonly label: string; readonly does: TurnErrorAction } | null
  } | null
  readonly when: string | null
}

export const SILENT = 'The runtime finished this turn without any output.', CONTINUE = 'Continue', PROVIDER_DETAILS = 'Provider details'

export interface TurnEndFacts {
  readonly desk: AppSnapshot
  readonly session: Session
  readonly canChooseModel: boolean
}

export const turnEnd = (turn: Turn, { desk, session, canChooseModel }: TurnEndFacts): TurnEnd => {
  const key = sessionKey(session.runtime, session.id)
  const latest = session.turns[session.turns.length - 1]?.id === turn.id
  // A turn that completed with nothing the reader can see — no message, no
  // work — must say so. Silence here looks like a broken app; it once hid a
  // bridge that acknowledged prompts without ever answering them.
  const silent = turn.status === 'completed' && !turn.items.some((item) => item.type !== 'userMessage')
  // A turn that was stopped, not one that went wrong: the person's Stop, a
  // quit or a dead process ended it. It says so in a neutral tone and offers
  // no retry — the Continue beside it, or the next message, is the way on.
  // The words come from the host's record of the turn, as the phone's do.
  const stopped = stoppedTurnLine(turn, latest)
  const canGoOn = latest && !isRecordConversation(desk.goals.values(), key) && sessionUnavailable(desk, session) === null
  const stamp = instant(turn.completedAt ?? turn.startedAt)
  const failure = turn.status === 'failed' ? turn.error : undefined
  return {
    silent,
    stopped,
    goesOn: stopped !== null && canGoOn,
    failure: failure && stopped === null ? failureOf(turn, failure, { desk, session, canChooseModel }, { key, latest, canGoOn }) : null,
    when: stamp === null ? null : clockFormat('time', new Date(stamp)),
  }
}

const failureOf = (
  turn: Turn, reported: TurnError, { desk, session, canChooseModel }: TurnEndFacts,
  { key, latest, canGoOn }: { readonly key: ReturnType<typeof sessionKey>; readonly latest: boolean; readonly canGoOn: boolean },
): TurnEnd['failure'] => {
  // Gone on in another conversation: the marker under the turn says so and links to it, and that is all there is to say.
  if (turn.items.some(item => item.type === 'carryOn' && item.phase === 'left')) return null
  const limit = reportedUsageLimit(reported)
  const failure = limit && reported.code !== limit ? { ...reported, code: limit } : reported
  // The question about this turn, over its composer or on its Team's Work: this line and the card say one thing.
  const open = latest && limit ? desk.carryOnIncidents.get(key) : undefined
  const incident = asksAbout(open, turn) ? open : undefined
  // The card over the composer already shows the limit.
  if (incident?.owner === 'chat' && incident.state === 'asked' && incident.cause !== 'billing') return null
  // The provider asked for a pause, and nothing says the account is out: over in moments, and no limit to wait for.
  const throttled = limit === 'rateLimit' && !limitStands(turn, incident)
  const runtime = desk.runtimes.find(entry => entry.id === session.runtime)
  const agentName = runtime?.presentation.name ?? 'The agent'
  const throttleLine = tooManyRequestsMessage(agentName)
  const providerMessage = reported.message.trim()
  // The provider's words are kept only when they say something the desk does not.
  const genericLimit = limit && (!providerMessage || providerMessage === limit || providerMessage === throttleLine ||
    readLimitRefusal(providerMessage) !== null || limit === 'rateLimit' && !throttled)
  // A try that failed the same way as the try before it says so, rather than
  // drawing a second identical alert that reads like the first one again.
  // Being signed out is a state, not something that happened twice.
  const before = session.turns[session.turns.findIndex(one => one.id === turn.id) - 1]
  const sameAsBefore = failure.code !== 'auth' && before?.status === 'failed' && before.error?.message === failure.message &&
    (failure.code !== 'modelUnavailable' || before.model === turn.model && before.error?.providerReason === failure.providerReason) &&
    JSON.stringify(promptOf(before)) === JSON.stringify(promptOf(turn))
  const resetLine = !throttled && !turn.items.some(item => item.type === 'carryOn' && item.phase === 'waiting' && item.resetsAt !== undefined)
    ? turnErrorResetLine(failure, turn.completedAt) : null
  // Another try is the turn's own prompt queued again — only for the last
  // turn, which is the one a second try would follow, and only where the
  // conversation can still take a message (the answer row's retry refuses
  // the same two cases).
  const action = turnErrorAction(failure, runtime, canGoOn && promptOf(turn).length > 0, latest && canChooseModel, desk.signedInSince.has(session.runtime), throttled)
  return {
    text: (genericLimit ? throttled ? throttleLine : limitSentence(agentName, incident?.limit ?? spentLimitIn(failure))
      : failure.code === 'auth' && failure.message !== REJECTED_KEY_MESSAGE ? signedOutMessage(agentName)
        : failure.code === 'modelUnavailable' ? 'This model is not available to your account.' : homeRelativeText(failure.message, desk.home)) +
      (sameAsBefore ? ' The same failure as the try before.' : '') +
      (resetLine ? ` ${resetLine}` : '') +
      (failure.retrying ? ' Retrying…' : ''),
    calm: Boolean(limit),
    details: (failure.code === 'modelUnavailable' || failure.code === 'network') && failure.providerReason
      ? sanitizeText(homeRelativeText(failure.providerReason, desk.home)) : null,
    remedy: action && { label: action.label, does: action },
  }
}

/**
 * How long a turn worked, as its head says it, and beside that how long it waited for the network. They stand over the
 * time of day. The turn is over, so no clock is read.
 */
export const turnTimeFigures = (turn: Turn): string[] => {
  const worked = turn.durationMs && turn.connectionGaps ? turnElapsedMs(turn, 0) : turn.durationMs
  return said(worked ? formatDuration(worked) : null, connectionWaitWords(turn, 0, formatDuration))
}

/** The figures over the time of day are a tooltip's, and a find reads no tooltip. */
export const turnEndWords = ({ silent, stopped, goesOn, failure, when }: TurnEnd): string[] => said(
  silent && SILENT, stopped, goesOn && CONTINUE,
  failure?.text, failure?.details && PROVIDER_DETAILS, failure?.details, failure?.remedy?.label, when,
)

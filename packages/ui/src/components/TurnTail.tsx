import { formatDuration } from '../lib/duration'
import { useMemo, useState } from 'react'

import { continueStoppedTurnContent, isDueQueued, sessionKey, stoppedTurnLine, type Session, type Turn } from '@harnessdesk/protocol'

import { cacheHealthOf } from '../lib/cache-health'
import { instant } from '../lib/clock'
import { formatTokens } from '../lib/context-usage'
import { clockFormat } from '../lib/limits'
import { delegatedIn } from '../lib/turn-summary'
import { isUsageWindowRefusal, promptOf, reportedUsageLimit, turnErrorAction, turnErrorResetLine } from '../lib/turn-error'
import { homeRelativeText } from '../lib/paths'
import { sanitizeText } from '../lib/sanitize'
import { sessionUnavailable } from '../lib/session-unavailable'
import { isRecordConversation } from '../lib/team-record'
import { useSnapshot, useStore } from '../state/context'
import { ActionError, Alert, AlertContent, AlertDescription, Text, Tooltip, TooltipContent, TooltipTrigger } from '../design'
import { AlertIcon } from './Icons'
import { MessageActions } from './MessageActions'
import styles from './Conversation.module.css'

/**
 * The line under a finished turn.
 *
 * Actions and the clock stay in the transcript. The figures wait on the
 * clock's tooltip: every one comes from the runtime, and anything the runtime
 * did not report is absent rather than guessed at.
 */

/** Items that represent work, as opposed to the prose describing it. */
const STEP_TYPES = new Set(['command', 'fileChange', 'toolCall', 'webSearch'])

export const TurnTail = ({
  turn,
  session,
  answer = '',
  onChooseModel,
}: {
  turn: Turn
  session: Session
  /** The turn's answer, for the copy / rate / retry row. */
  answer?: string
  onChooseModel?: () => void
}) => {
  const parts = useMemo(() => {
    // Each part is one fact on the clock's hover line.
    const out: { text: string; title?: string }[] = []

    const steps = turn.items.filter((item) => STEP_TYPES.has(item.type)).length
    if (steps > 0) out.push({ text: `${steps} step${steps === 1 ? '' : 's'}` })

    if (turn.durationMs) out.push({ text: formatDuration(turn.durationMs) })

    // Usage is reported per session, so only the final turn can claim it as its
    // own. Attributing a running total to every turn would be a lie.
    const isLast = session.turns[session.turns.length - 1]?.id === turn.id
    const usage = isLast ? session.usage : null
    if (usage) {
      const last = usage.last
      if (last.inputTokens > 0 || last.outputTokens > 0) {
        out.push({ text: `${formatTokens(last.inputTokens)} in · ${formatTokens(last.outputTokens)} out` })
      }
      if (last.reasoningOutputTokens > 0) {
        out.push({ text: `${formatTokens(last.reasoningOutputTokens)} thinking` })
      }
      // Cache health, not a hit ratio: an agent that reports writes gets a
      // verdict, one that reports only reads gets the share it can vouch for
      // and a hover line saying why that is all. See `lib/cache-health.ts`.
      const cache = cacheHealthOf(last)
      if (cache) out.push({ text: cache.label, title: cache.title })
    }

    // What *this turn* handed off, summed from its own delegation rows.
    //
    // Read off the turn rather than from `usage.delegated`, which is
    // cumulative over the session and shares its scope with `usage.total`.
    // Pairing that figure with `usage.last` said a turn had delegated work
    // that an earlier turn did — and, once a session is long enough, that it
    // delegated more tokens than the turn spent.
    const handed = delegatedIn(turn)
    if (handed) {
      out.push({
        text: `${handed.exact ? '' : '≥'}${formatTokens(handed.tokens)} delegated`,
        title: handed.exact
          ? 'Spent by sub-agents this turn handed work to. Part of the totals above, not extra to them.'
          : 'Spent by sub-agents this turn handed work to, and at least this much: one of them was still streaming when its last count was taken. Part of the totals above, not extra to them.',
      })
    }

    return out
  }, [turn, session])

  // A turn that completed with nothing the reader can see — no message, no
  // work — must say so. Silence here looks like a broken app; it once hid a
  // bridge that acknowledged prompts without ever answering them.
  const visible = turn.items.some((item) => item.type !== 'userMessage')
  const silent = turn.status === 'completed' && !visible

  const store = useStore()
  const snapshot = useSnapshot()
  const reportedFailure = turn.status === 'failed' ? turn.error : undefined
  const limit = reportedFailure && reportedUsageLimit(reportedFailure)
  const runtime = snapshot.runtimes.find(entry => entry.id === session.runtime)
  const failure = useMemo(() => reportedFailure && limit && reportedFailure.code !== limit
    ? { ...reportedFailure, code: limit }
    : reportedFailure, [limit, reportedFailure])
  const providerMessage = reportedFailure?.message.trim()
  const genericLimit = limit && (!providerMessage || providerMessage === limit ||
    isUsageWindowRefusal(providerMessage.replace(/^internal error:\s*/i, '')))
  // A turn that was stopped, not one that went wrong: the person's Stop, a
  // quit or a dead process ended it. It says so in a neutral tone and offers
  // no retry — the Continue beside it, or the next message, is the way on.
  // The words come from the host's record of the turn, as the phone's do.
  const latest = session.turns[session.turns.length - 1]?.id === turn.id
  const stoppedLine = stoppedTurnLine(turn, latest)
  const stopped = stoppedLine !== null
  const handedOn = turn.items.find(item => item.type === 'carryOn' && item.phase === 'left')
  const continuation = handedOn?.type === 'carryOn' ? handedOn : null
  const continuationLink = continuation?.link
  // Another try is the turn's own prompt queued again — only for the last
  // turn, which is the one a second try would follow, and only where the
  // conversation can still take a message (the answer row's retry refuses
  // the same two cases).
  // Another try says it is under way until the conversation has taken it:
  // the click is answered at once, and a second click cannot queue it twice.
  const [retrying, setRetrying] = useState(false)
  const remedy = useMemo(() => {
    if (continuation) return continuationLink ? { label: 'Open continuation', onSelect: () => void store.openSession(continuationLink.sessionId, { runtime: continuationLink.runtime }) } : null
    if (!failure || stopped) return null
    const key = sessionKey(session.runtime, session.id)
    const prompt = promptOf(turn)
    const last = session.turns[session.turns.length - 1]?.id === turn.id
    const canRetry = last && prompt.length > 0 &&
      !isRecordConversation(snapshot.goals.values(), key) && sessionUnavailable(snapshot, session) === null
    const action = turnErrorAction(failure, runtime, canRetry, last && !!onChooseModel)
    if (!action) return null
    if (action.kind === 'fix') return { label: action.label, onSelect: () => store.askSeatFix(action.fix) }
    if (action.kind === 'chooseModel') return onChooseModel ? { label: action.label, onSelect: onChooseModel } : null
    return {
      label: retrying ? 'Trying again…' : action.label,
      disabled: retrying,
      onSelect: () => {
        setRetrying(true)
        void Promise.resolve(store.queue(prompt, key)).finally(() => setRetrying(false))
      },
    }
  }, [continuation, continuationLink, failure, stopped, turn, session, snapshot, store, runtime, retrying, onChooseModel])
  // A try that failed the same way as the try before it says so, rather than
  // drawing a second identical alert that reads like the first one again.
  const sameAsBefore = useMemo(() => {
    if (!failure || stopped) return false
    const index = session.turns.findIndex(one => one.id === turn.id)
    const before = index > 0 ? session.turns[index - 1] : undefined
    return before?.status === 'failed' && before.error?.message === failure.message &&
      (failure.code !== 'modelUnavailable' || before.model === turn.model && before.error?.providerReason === failure.providerReason) &&
      JSON.stringify(promptOf(before)) === JSON.stringify(promptOf(turn))
  }, [failure, stopped, session.turns, turn])

  // A stopped turn offers the way on it already names: the conversation sent
  // on, as the next message would. Only the last turn has a way on, and only
  // where the conversation can still take a message. What it sends says the
  // reply was cut off and quotes where it ended — a bare "Continue" read as a
  // new request, and an agent that had lost the cut-off reply started over.
  // That request rides in a context block, so the bubble reads "Continue".
  // With messages held, they are the way on: Continue lets them go, in order.
  // One of its own would only wait behind them, and nothing would start.
  const carryOn = useMemo(() => {
    if (!stopped) return null
    const key = sessionKey(session.runtime, session.id)
    const last = session.turns[session.turns.length - 1]?.id === turn.id
    if (!last || isRecordConversation(snapshot.goals.values(), key) || sessionUnavailable(snapshot, session) !== null) return null
    const queue = snapshot.queues.get(key)
    return () => {
      const now = Date.now()
      const held = queue?.messages.some((message) => (queue.status === 'paused' || Boolean(message.held)) && isDueQueued(message, now))
      void (held ? store.flushQueue(key) : store.queue(continueStoppedTurnContent(answer), key))
    }
  }, [stopped, turn, session, snapshot, store, answer])

  const incident = latest && limit ? snapshot.carryOnIncidents.get(sessionKey(session.runtime, session.id)) : undefined
  const decisionShowsLimit = !continuation && incident?.owner === 'chat' && incident.state === 'asked' &&
    incident.cause !== 'billing' && incident.openedAt >= (turn.completedAt ?? 0)
  const resetLine = failure && !continuation && !stopped && !decisionShowsLimit &&
    !turn.items.some(item => item.type === 'carryOn' && item.phase === 'waiting' && item.resetsAt !== undefined)
    ? turnErrorResetLine(failure) : null
  const actions = answer.trim().length > 0 && turn.status === 'completed'
  const stamp = instant(turn.completedAt ?? turn.startedAt)
  const when = stamp === null
    ? null
    : clockFormat('time', new Date(stamp))
  const figures = parts.map((part) => part.text).join(' · ')
  const details = parts.flatMap((part) => part.title ? [part.title] : [])
  if (!silent && !actions && when === null && !failure && !stopped) return null

  return (
    <>
      {/* Drawn as a failure, but announced politely: nothing the person did
          was refused, and the turn is over, so there is nothing to interrupt. */}
      {silent && (
        <Alert tone="danger" role="status" className={styles.turnError}>
          <AlertIcon />
          <AlertContent>
            <AlertDescription>The runtime finished this turn without any output.</AlertDescription>
          </AlertContent>
        </Alert>
      )}
      {/* A failed turn says why, in the transcript, where the reader is —
          not only as a toast that has already faded by the time they look. */}
      {stopped && (
        <ActionError tone="neutral" className={styles.turnError} data-turn-stopped
          {...(carryOn ? { action: { label: 'Continue', onSelect: carryOn } } : {})}>
          {stoppedLine}
        </ActionError>
      )}
      {failure && !stopped && !decisionShowsLimit && (
        <ActionError tone={limit || continuation ? 'neutral' : 'danger'} className={styles.turnError} {...(remedy ? { action: remedy } : {})}
          {...(failure.code === 'modelUnavailable' && failure.providerReason ? {
            details: { label: 'Provider details', content: sanitizeText(homeRelativeText(failure.providerReason, snapshot.home)) },
          } : {})}>
          {genericLimit ? `${runtime?.presentation.name ?? 'The agent'} reached ${limit === 'credits' ? 'its usage limit' : 'a rate limit'}.`
            : failure.code === 'modelUnavailable' ? 'This model is not available to your account.' : homeRelativeText(failure.message, snapshot.home)}
          {continuation ? (continuation.to ? ` Continued with ${sanitizeText(continuation.to.name)}.` : ' Continued in another conversation.') : sameAsBefore ? ' The same failure as the try before.' : ''}
          {resetLine ? ` ${resetLine}` : ''}
          {failure.retrying && !continuation ? ' Retrying…' : ''}
        </ActionError>
      )}
      {(actions || when !== null) && (
        <Text as="div" role="meta" numeric className={styles.turnTail} data-turn-tail>
          {actions && <MessageActions text={answer} />}
          <span className={styles.turnTailSpacer} />
          {when !== null && figures.length > 0 ? (
            <Tooltip>
              <TooltipTrigger
                render={<span className={styles.turnTailTime} tabIndex={0} data-testid="turn-time" />}
              >
                {when}
              </TooltipTrigger>
              <TooltipContent>
                {figures}
                {details.map((detail, index) => (
                  <span key={`${index}-${detail}`}>
                    <br />
                    {detail}
                  </span>
                ))}
              </TooltipContent>
            </Tooltip>
          ) : when !== null ? (
            <span className={styles.turnTailTime} data-testid="turn-time">{when}</span>
          ) : null}
        </Text>
      )}
    </>
  )
}

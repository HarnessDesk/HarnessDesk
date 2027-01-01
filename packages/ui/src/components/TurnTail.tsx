import { useContext, useMemo, useState } from 'react'

import { continueStoppedTurnContent, isDueQueued, sessionKey, type Session, type Turn } from '@harnessdesk/protocol'

import { cacheHealthOf } from '../lib/cache-health'
import { formatTokens } from '../lib/context-usage'
import { delegatedIn } from '../lib/turn-summary'
import { CONTINUE, PROVIDER_DETAILS, SILENT, turnEnd, turnTimeFigures } from '../lib/turn-end'
import { promptOf } from '../lib/turn-error'
import { FindQueryContext, textMatches } from '../lib/transcript-find'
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

    out.push(...turnTimeFigures(turn).map((text) => ({ text })))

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

  const store = useStore()
  const snapshot = useSnapshot()
  const end = turnEnd(turn, { desk: snapshot, session, canChooseModel: onChooseModel !== undefined })
  const { silent, stopped, failure, when } = end
  const query = useContext(FindQueryContext)
  const key = sessionKey(session.runtime, session.id)
  // Another try says it is under way until the conversation has taken it:
  // the click is answered at once, and a second click cannot queue it twice.
  const [retrying, setRetrying] = useState(false)
  const remedy = ((): { label: string; disabled?: boolean; onSelect: () => void } | null => {
    if (!failure?.remedy) return null
    const { label, does } = failure.remedy
    if (does.kind === 'fix') return { label, onSelect: () => store.askSeatFix(does.fix) }
    if (does.kind === 'chooseModel') return onChooseModel ? { label, onSelect: onChooseModel } : null
    return {
      label: retrying ? 'Trying again…' : label,
      disabled: retrying,
      onSelect: () => {
        setRetrying(true)
        void Promise.resolve(store.queue(promptOf(turn), key)).finally(() => setRetrying(false))
      },
    }
  })()

  // A stopped turn offers the way on it already names: the conversation sent
  // on, as the next message would. Only the last turn has a way on, and only
  // where the conversation can still take a message. What it sends says the
  // reply was cut off and quotes where it ended — a bare "Continue" read as a
  // new request, and an agent that had lost the cut-off reply started over.
  // That request rides in a context block, so the bubble reads "Continue".
  // With messages held, they are the way on: Continue lets them go, in order.
  // One of its own would only wait behind them, and nothing would start.
  const carryOn = end.goesOn ? () => {
    const queue = snapshot.queues.get(key)
    const now = Date.now()
    const held = queue?.messages.some((message) => (queue.status === 'paused' || Boolean(message.held)) && isDueQueued(message, now))
    void (held ? store.flushQueue(key) : store.queue(continueStoppedTurnContent(answer), key))
  } : null

  const actions = answer.trim().length > 0 && turn.status === 'completed'
  const figures = parts.map((part) => part.text).join(' · ')
  const details = parts.flatMap((part) => part.title ? [part.title] : [])
  if (!silent && !actions && when === null && !failure && stopped === null) return null

  return (
    <>
      {/* Drawn as a failure, but announced politely: nothing the person did
          was refused, and the turn is over, so there is nothing to interrupt. */}
      {silent && (
        <Alert tone="danger" role="status" className={styles.turnError}>
          <AlertIcon />
          <AlertContent>
            <AlertDescription>{SILENT}</AlertDescription>
          </AlertContent>
        </Alert>
      )}
      {/* A failed turn says why, in the transcript, where the reader is —
          not only as a toast that has already faded by the time they look. */}
      {stopped !== null && (
        <ActionError tone="neutral" className={styles.turnError} data-turn-stopped
          {...(carryOn ? { action: { label: CONTINUE, onSelect: carryOn } } : {})}>
          {stopped}
        </ActionError>
      )}
      {failure && (
        <ActionError tone={failure.calm ? 'neutral' : 'danger'} className={styles.turnError} {...(remedy ? { action: remedy } : {})}
          {...(failure.details ? { details: { label: PROVIDER_DETAILS, content: failure.details, revealed: textMatches(failure.details, query) } } : {})}>
          {failure.text}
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

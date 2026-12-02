import { useRef, useState } from 'react'
import type { GoalView } from '@harnessdesk/protocol'

import { Banner, BannerAction, Note, RowButton, Rows } from '../design'
import { goalActions } from '../lib/goals'
import { runReasonWords } from '../lib/run-reason'
import { sanitizeText } from '../lib/sanitize'
import { isRecord } from '../lib/team-record'
import { useStore } from '../state/context'

type ReleaseTarget = NonNullable<GoalView['retryRelease']>

const GoalNotice = ({ view, reason }: { view: GoalView; reason: string | null }) => {
  const store = useStore()
  const writing = useRef<ReleaseTarget | null>(null)
  const [attempt, setAttempt] = useState<{ target: ReleaseTarget; error: string | null } | null>(null)
  // releaseGoal refreshes the Team before rejecting, but its subscribers
  // can still show the in-flight view until the next frame. Keep the same
  // focused button only if that refresh confirmed the same Seat can retry.
  const refreshed = attempt?.error && !view.retryRelease ? store.getSnapshot().goals.get(view.goal.id) : null
  const confirmed = refreshed?.goal.state === 'open' ? refreshed.retryRelease : null
  const reported = view.retryRelease ?? (confirmed && confirmed.seat === attempt?.target.seat ? confirmed : null)
  // During our own retry, a fresh read can omit the action until the host knows the outcome.
  const pending = attempt?.error === null ? attempt.target : null
  const target = view.goal.state === 'open' ? reported ?? pending : null
  if (!target) {
    return reason ? <Note inset={isRecord(view) ? 'pane-title' : undefined} tone={view.problem ? 'bad' : undefined}>{runReasonWords(reason)}</Note> : null
  }

  const retry = async () => {
    if (!reported || writing.current?.seat === reported.seat) return
    writing.current = reported
    setAttempt({ target: reported, error: null })
    let failure: string | null = null
    try {
      await store.releaseGoal(view.goal.id, reported.seat)
    } catch (err) {
      failure = err instanceof Error && err.message ? err.message : 'The release could not finish.'
    }
    if (writing.current === reported) {
      writing.current = null
      setAttempt(failure ? { target: reported, error: failure } : null)
    }
  }
  const busy = target.seat === pending?.seat
  const message = (target.seat === attempt?.target.seat ? attempt.error : null) ?? reason
  return <Banner key={target.seat} tone="danger" role="status" title={`Seat closed · ${sanitizeText(target.label)}`}
    actions={<BannerAction aria-disabled={busy} onClick={() => void retry()}>{busy ? 'Retrying…' : 'Retry release'}</BannerAction>}>
    {message && sanitizeText(runReasonWords(message))}
  </Banner>
}

/**
 * A Goal's body: what it is waiting on, and why it cannot be wrapped.
 *
 * The title, its state chip and the Wrap action used to live here too, in a
 * `subject heading` stacked over the room's own header — two rows naming the same
 * Goal, one of them running its full folder across two lines. Both moved into
 * that single row (`TeamRoomPane`'s own bar, the one every Goal or room page
 * now has), which is where the design already put a conversation's title,
 * status and actions; a Goal's is no different a fact.
 *
 * A trigger Goal's own origin, budget and its "Needs you" waits lived here
 * too, in `GoalIntake` — repeating the header's own origin chip, and a card
 * where a pending approval belongs on the composer instead. Both moved: the
 * origin's full detail is the header chip's own hover card now, the budget
 * is the composer's own meter, and a pending approval takes the composer's
 * slot directly, live, rather than a sentence read from a poll.
 */
export const GoalHeader = ({ view, coveredProblem }: { readonly view: GoalView; readonly coveredProblem?: string | null }) => {
  const store = useStore()
  const action = goalActions(view.goal)
  const reason = (view.problem === coveredProblem ? null : view.problem) ?? (view.goal.state === 'wrapped' ? null : action.reason)

  return (
    <>
      {view.waitingOn.length > 0 ? (
        <Rows aria-label="Dependencies">
          {view.waitingOn.map((dependency) => (
            <RowButton
              key={dependency.id}
              title={dependency.sentence}
              desc="This Team is waiting for it."
              chevron
              onClick={() => store.openGoal(dependency.id)}
            />
          ))}
        </Rows>
      ) : null}
      {/* A record's notice follows the pane name's ink column: the bar inset,
          its small icon tile, and the gap beside it. Keep the sentence whole
          at narrow widths rather than clipping it against the pane edge. */}
      <GoalNotice key={view.goal.id} view={view} reason={reason} />
    </>
  )
}

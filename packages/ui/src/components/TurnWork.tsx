import {
  Button,
  DisclosureChevron,
  Separator,
  Text,
  TurnWorkBody,
  TurnWorkHeader,
  TurnWorkHeaderLabel,
  TurnWorkLive,
} from '../design'
import { useEffect, useRef, useState } from 'react'

import { currentTurn, type AgentItem, type Turn } from '@harnessdesk/protocol'

import { useSnapshot, useSessionKey, useStore } from '../state/context'
import { activeSegmentKey } from '../state/conversation'
import { waitsForApproval } from '../lib/approval-wait'
import { groupItems, isSilentReasoning } from '../lib/group-items'
import { planOf, turnPlan } from '../lib/todos'
import { useFindReveal } from '../lib/transcript-find'
import { useSettledHold } from '../lib/fold-hold'
import { useWriting } from '../lib/use-writing'
import { elapsedSince } from '../lib/clock'
import { quietDuration } from '../lib/quiet-runs'
import { describeTurnWork, formatElapsed, liveActivity, liveActivitySince, stripsCommand } from '../lib/turn-view'
import { ItemView, PlanSteps, StepNameScope, StoppedStepsScope, StripNamedScope } from './Items'
import { StepGroup } from './StepGroup'
import { BrowserStretch } from './BrowserStretch'
import { SubagentCard } from './SubagentFlow'
import styles from './TurnWork.module.css'

/**
 * The work a turn did, under one line that says how long it took.
 *
 * While the agent runs: "Working for 12s", ticking, with the narration and
 * steps below and the current step as a faint line that shimmers. When it
 * finishes, one of two postures, decided by what the steps are:
 *
 * - **Templated steps fold.** A Codex turn's steps are "Ran a command" and
 *   "Read files" — labels the app derived, carrying nothing a count does not.
 *   It folds to "Worked for 1m 14s · read 6 files, ran 2 commands ›" and
 *   keeps the answer visible.
 * - **A few described steps stand.** A Claude Code turn's shell calls each
 *   carry the sentence the agent wrote for them — "Find every caller of
 *   take" — and in a short turn those sentences *are* the record. One to
 *   `STANDING_SENTENCES` of them stay in the flow, one line each; the fold
 *   is still there to close by hand, and closed it reads the sentences back
 *   as its receipt rather than a tally.
 * - **Many described steps fold.** A build-and-debug turn writes twelve to
 *   thirty of them — "Run the tests", "Check the cart module", "Run the
 *   tests again" — and standing, they are a column between the question and
 *   the answer that a reader scrolls past rather than reads. Such a turn
 *   folds like a templated one, to the count of what it did ("ran 12
 *   commands, edited 4 files"); every sentence is one click away, drawn
 *   exactly as the standing posture draws it.
 *
 * Folding by information is the whole rule: a templated label carries
 * nothing a count does not, and past a few, neither does a list of
 * sentences. Opening or closing is remembered for as long as the transcript
 * is mounted; a fresh read starts in the posture the steps earn.
 *
 * A failed step is the exception: a finished turn with one stands open, on a
 * fresh read as much as when it ends under someone watching, and so does the
 * step group that holds it (`StepGroup`). A turn that summarises a failure
 * folded that failure away on return while the same turn, watched, kept it
 * (blind test, 2026-12-15). Each failed row still keeps its output behind
 * one more click, so a long failure cannot take over the transcript, and the
 * fold's own chevron still closes it.
 */

/** A clock that only ticks while something is running. */
const useNow = (running: boolean): number => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  return now
}

/** Past this, a step has run long enough that a person wonders whether it moved. */
const STEP_CLOCK_AFTER_MS = 10_000

/** One step's identity: the item it is and what the line says about it. */
const activityKey = (turn: Turn, activity: string | null): string | null => {
  if (!activity) return null
  const last = turn.items[turn.items.length - 1]
  return `${turn.items.length}:${last?.id ?? ''}:${last && 'status' in last ? last.status : ''}:${activity}`
}

/**
 * How long the current step has been the current step, once that is long
 * enough to ask about. The turn's own clock answers "how long has this
 * taken"; this one answers "is it still on the same thing", which is the
 * question a silent minute of thinking raises. Undefined, not "0s", below
 * the threshold, so a quick step never wears a second number.
 *
 * The step's own start, when its items carry one that can be believed
 * (`elapsedSince`, which every clock here goes through), so a conversation
 * opened on a command five minutes in says five minutes rather than starting
 * over; otherwise the moment this view first saw the step.
 */
const useStepClock = (key: string | null, now: number, began: number | undefined): string | undefined => {
  const [since, setSince] = useState<{ readonly key: string; readonly at: number } | null>(null)
  const believed = elapsedSince(began, now)
  const ran = key === null ? null : believed ?? (since?.key === key ? now - since.at : null)
  useEffect(() => {
    if (key === null) setSince(null)
    else if (since?.key !== key) setSince({ key, at: Date.now() })
  }, [key, since?.key])
  if (ran === null) return undefined
  return ran >= STEP_CLOCK_AFTER_MS ? `· ${formatElapsed(ran)}` : undefined
}

export const TurnWork = ({
  turn,
  work,
  root,
  streamingItemId,
  commandStrip = false,
}: {
  turn: Turn
  work: readonly AgentItem[]
  root: string
  /** The item currently streaming text, if any, so its caret shows. */
  streamingItemId?: string | null
  /**
   * The conversation's command strip (`JobsBar`) is on screen below this
   * turn, listing each command running in it. The live line then leaves such
   * a command to the strip instead of saying it twice.
   */
  commandStrip?: boolean
}) => {
  const snapshot = useSnapshot()
  const store = useStore()
  const key = useSessionKey()
  const waiting = waitsForApproval(snapshot.approvals, key, work, turn.id)
  const running = turn.status === 'inProgress'
  const now = useNow(running)
  const active = running && key ? activeSegmentKey(snapshot.conversationLineages, key) : null
  const session = active ? snapshot.sessions.get(active) : undefined
  const quietSince = !waiting && active === key && session && currentTurn(session)?.id === turn.id
    ? session.quietSince
    : undefined
  const [choice, setChoice] = useState<boolean | null>(null)
  const line = describeTurnWork(turn, work, now)

  /*
   * ACP's own `plan` update, preferred over a plan tool call's arguments —
   * `lib/todos.ts`'s `turnPlan` is the same function the Tasks panel reads,
   * so the two can never show a different plan for the same turn.
   *
   * Drawn here only when nothing else in this turn already draws it: an
   * agent whose `TodoWrite` (or equivalent) call is *also* mirrored as an
   * ACP plan update already gets that checklist from the described step
   * below, and a second copy from `turn.plan` would say the same list twice.
   *
   * `planOf(item.args) !== null` is the one reading of "this call wrote to
   * the plan" — the same one `Items.tsx`'s own sentence for a plan tool
   * call uses — so the two can never disagree about a call that cleared the
   * plan (`{todos: []}`) or wrote it under a key the other would have missed.
   */
  const plan = turnPlan(turn)
  const planShownByAToolCall = work.some((item) => item.type === 'toolCall' && planOf(item.args) !== null)
  const inlinePlan = plan && plan.length > 0 && !planShownByAToolCall ? plan : null
  // A find in the conversation opens the fold that holds its match.
  const revealed = useFindReveal(work)
  // A turn ending folds its work, as decided — but not out from under someone
  // who scrolled back to read it: that fold took the output they were reading
  // and moved everything below it (blind test, 2026-12-15).
  const box = useRef<HTMLElement>(null)
  // So does a failure the person watched happen: a failed search above a
  // long-running server folded into "· 1 failed" the moment the turn ended
  // (blind test, 2026-12-15), the same fold the step group already holds.
  const { held, bodyRef } = useSettledHold(box, running, { auto: choice === null, keep: line.failed > 0 })
  const open = revealed || (choice ?? (running || held || line.failed > 0 || line.stands || inlinePlan !== null))

  // Text arriving this second wears its own caret; anything else, with no
  // step in progress, is the agent thinking between steps — including a
  // pause after a message it has finished.
  const writing = useWriting(running ? turn.items[turn.items.length - 1] : undefined)
  // The strip's own rule (`stripsCommand`): a running command of this turn
  // that no background task has taken over.
  const tasks = key ? snapshot.tasks.get(key) : undefined
  const shownElsewhere = commandStrip ? (item: AgentItem) => stripsCommand(item, tasks) : undefined
  const activity = running ? waiting ? 'Waiting for approval' : liveActivity(work, { writing, ...(shownElsewhere ? { shownElsewhere } : {}) }) : null
  // A hook, so before the early return below: hooks run in the same order
  // on every render.
  // From the whole turn, not the fold: an answer streamed after the last step
  // is outside `work`, and a pause after it began when it ended, not when
  // that step did.
  const stepFor = useStepClock(running && !waiting ? activityKey(turn, activity) : null, now, liveActivitySince(turn.items))

  // A turn with nothing else to show still has something to show when it is
  // the plan itself — an ACP agent may send only that, with no tool call in
  // the same turn to fold or describe.
  if (work.length === 0 && !running && !inlinePlan) return null

  // The live line already says "Thinking"; the quiet line under it would say
  // it twice. Once the turn ends the record keeps the thought.
  const shown =
    running && work.length > 0 && isSilentReasoning(work[work.length - 1] as AgentItem)
      ? work.slice(0, -1)
      : work

  return (
    <section
      ref={box}
      className={styles.work}
      data-testid="turn-work"
      {...(running ? { 'data-running': '' } : {})}
      {...(line.trouble ? { 'data-trouble': '' } : {})}
      {...(line.informative ? { 'data-described': '' } : {})}
    >
      <TurnWorkHeader
        trouble={line.trouble}
        type="button"
        variant="row" size="row" className={`${styles.head} gap-1.5`}
        aria-expanded={open}
        onClick={() => setChoice(!open)}
        title={open ? 'Fold the work away' : 'Show what the runtime did'}
      >
        <TurnWorkHeaderLabel middleTruncate={line.declinedTarget !== undefined} title={waiting ? undefined : line.headTitle} state={line.trouble ? 'trouble' : running && !waiting ? 'running' : 'done'}>{waiting ? 'Work paused' : line.head}</TurnWorkHeaderLabel>
        {/* The receipt stands in for the rows, so it shows when they do not:
            open, the rows say it themselves, and a line repeating them above
            is the same story told twice. */}
        {!open && line.receipt.length > 0 && <Text role="muted" ink="muted" className={styles.headReceipt}>· {line.receipt}</Text>}
        {!open && line.declined > 0 && (
          <Text role="muted" tone={line.trouble ? 'warning' : 'neutral'} className={styles.declinedReceipt}>· {line.declined} declined</Text>
        )}
        {!open && line.failed > 0 && (
          <Text role="muted" tone={line.trouble ? 'danger' : 'neutral'} className={styles.failedReceipt}>· {line.failed} failed</Text>
        )}
        <DisclosureChevron open={open} tone={line.trouble ? 'warning' : 'neutral'} />
        <Separator render={<span />} className={styles.rule} />
      </TurnWorkHeader>
      {open && (
        <TurnWorkBody ref={bodyRef} reveal={choice === true} className={styles.body} data-register="light">
          {inlinePlan && <PlanSteps todos={inlinePlan} surface="turn" />}
          <StoppedStepsScope turn={turn}>
          <StripNamedScope named={running ? shownElsewhere : undefined}>
          <StepNameScope items={shown} root={root}>
            {groupItems(shown).map((node) =>
              node.kind === 'group' ? (
                <StepGroup key={node.id} items={node.items} running={node.running} root={root} register="light" />
              ) : node.kind === 'browser' ? (
                <BrowserStretch key={node.id} items={node.items} running={node.running} root={root} register="light" />
              ) : node.kind === 'agents' ? (
                <SubagentCard key={node.id} items={node.items} />
              ) : (
                <ItemView
                  key={node.item.id}
                  item={node.item}
                  root={root}
                  streaming={writing && streamingItemId === node.item.id}
                  turnInProgress={turn.status === 'inProgress'}
                  register="light"
                />
              ),
            )}
            {/* The live line: what is happening this second, in the register of
                a status rather than a record — faint, and moving. */}
            {running && activity && <TurnWorkLive settled={waiting} trail={stepFor}>{activity}</TurnWorkLive>}
          </StepNameScope>
          </StripNamedScope>
          </StoppedStepsScope>
        </TurnWorkBody>
      )}
      {!open && running && activity && <TurnWorkLive settled={waiting} trail={stepFor}>{activity}</TurnWorkLive>}
      {active && quietSince !== undefined && <TurnWorkLive settled data-slot="conversation-quiet" role="group" aria-live="off" aria-label="Quiet conversation">
        <span>{quietDuration(quietSince, now)}</span>
        <Button type="button" variant="ghost" size="xs" onClick={() => void store.interrupt(active, turn.id)}>Stop</Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => store.keepWaiting(active, quietSince)}>Keep waiting</Button>
      </TurnWorkLive>}
    </section>
  )
}

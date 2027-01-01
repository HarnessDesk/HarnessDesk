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
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'

import { currentTurn, type AgentItem, type Turn } from '@harnessdesk/protocol'

import { useActiveSession, useSnapshot, useSessionKey, useStore } from '../state/context'
import { activeSegmentKey } from '../state/conversation'
import { waitsForApproval } from '../lib/approval-wait'
import { groupItems, isSilentReasoning } from '../lib/group-items'
import { stoppedSteps, useFindHolds, useItemScope } from '../lib/item-scope'
import { pathLabels } from '../lib/item-words'
import { DOT, WORK_PAUSED, liveLine, receiptParts, turnWorkShape, workWords } from '../lib/turn-words'
import { useSettledHold } from '../lib/fold-hold'
import { useWriting } from '../lib/use-writing'
import { elapsedSince } from '../lib/clock'
import { quietDuration } from '../lib/quiet-runs'
import { formatElapsed, liveActivitySince, stripsCommand } from '../lib/turn-view'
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

/** The turn whose work the reader had unfolded when they went to a file from it: it is unfolded when they are back. */
export const OpenedWork = createContext<string | undefined>(undefined)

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
  const openedIn = useContext(OpenedWork)
  const [choice, setChoice] = useState<boolean | null>(openedIn === turn.id ? true : null)
  // It stands there as it stood, and does not glide open under the line the reader comes back to.
  const [back, setBack] = useState(openedIn === turn.id)
  const { line, plan, drawn, standsOpen } = turnWorkShape(turn, work, now)
  const receipt = receiptParts(line)

  // The live line already says "Thinking"; the quiet line under it would say
  // it twice. Once the turn ends the record keeps the thought.
  const shown = useMemo(() =>
    running && work.length > 0 && isSilentReasoning(work[work.length - 1] as AgentItem)
      ? work.slice(0, -1)
      : work, [running, work])
  // A find in the conversation opens the fold that holds its match.
  const scope = useItemScope(root)
  const chat = useActiveSession()
  const revealed = useFindHolds(
    () => workWords(plan, shown, { ...scope, desk: snapshot, labels: pathLabels(shown, root), stopped: stoppedSteps(turn) }, chat), [turn, root, scope])
  // A turn ending folds its work, as decided — but not out from under someone
  // who scrolled back to read it: that fold took the output they were reading
  // and moved everything below it (blind test, 2026-12-15).
  const box = useRef<HTMLElement>(null)
  // So does a failure the person watched happen: a failed search above a
  // long-running server folded into "· 1 failed" the moment the turn ended
  // (blind test, 2026-12-15), the same fold the step group already holds.
  const { held, bodyRef } = useSettledHold(box, running, { auto: choice === null, keep: line.failed > 0 })
  const open = revealed || (choice ?? (running || held || standsOpen))

  // Text arriving this second wears its own caret; anything else, with no
  // step in progress, is the agent thinking between steps — including a
  // pause after a message it has finished.
  const writing = useWriting(running ? turn.items[turn.items.length - 1] : undefined)
  // The strip's own rule (`stripsCommand`): a running command of this turn
  // that no background task has taken over.
  const tasks = key ? snapshot.tasks.get(key) : undefined
  const shownElsewhere = commandStrip ? (item: AgentItem) => stripsCommand(item, tasks) : undefined
  const retry = running && !waiting && key ? snapshot.retries.get(active ?? key) : undefined
  // While a request waits nothing goes on: the step it is for says so, and the request itself.
  const activity = liveLine(turn, work, { waiting, writing, ...(retry ? { retry } : {}), ...(shownElsewhere ? { shownElsewhere } : {}) })
  // A hook, so before the early return below: hooks run in the same order
  // on every render.
  // From the whole turn, not the fold: an answer streamed after the last step
  // is outside `work`, and a pause after it began when it ended, not when
  // that step did.
  const stepFor = useStepClock(running && !waiting && !retry ? activityKey(turn, activity) : null, now, liveActivitySince(turn.items))

  if (!drawn) return null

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
        onClick={() => { setChoice(!open); setBack(false) }}
        title={open ? 'Fold the work away' : 'Show what the runtime did'}
      >
        <TurnWorkHeaderLabel middleTruncate={line.declinedTarget !== undefined} title={waiting ? undefined : line.headTitle} state={line.trouble ? 'trouble' : running && !waiting ? 'running' : 'done'}>{waiting ? WORK_PAUSED : line.head}</TurnWorkHeaderLabel>
        {/* The receipt stands in for the rows, so it shows when they do not:
            open, the rows say it themselves, and a line repeating them above
            is the same story told twice. */}
        {!open && receipt.receipt && <Text role="muted" ink="muted" className={styles.headReceipt}>{DOT}{receipt.receipt}</Text>}
        {!open && receipt.declined && (
          <Text role="muted" tone={line.trouble ? 'warning' : 'neutral'} className={styles.declinedReceipt}>{DOT}{receipt.declined}</Text>
        )}
        {!open && receipt.failed && (
          <Text role="muted" tone={line.trouble ? 'danger' : 'neutral'} className={styles.failedReceipt}>{DOT}{receipt.failed}</Text>
        )}
        <DisclosureChevron open={open} tone={line.trouble ? 'warning' : 'neutral'} />
        <Separator render={<span />} className={styles.rule} />
      </TurnWorkHeader>
      {open && (
        <TurnWorkBody ref={bodyRef} reveal={choice === true && !back} className={styles.body} data-register="light">
          {plan && <PlanSteps todos={plan} surface="turn" />}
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
            {running && activity && <TurnWorkLive trail={stepFor}>{activity}</TurnWorkLive>}
          </StepNameScope>
          </StripNamedScope>
          </StoppedStepsScope>
        </TurnWorkBody>
      )}
      {!open && running && activity && <TurnWorkLive trail={stepFor}>{activity}</TurnWorkLive>}
      {active && quietSince !== undefined && <TurnWorkLive settled data-slot="conversation-quiet" role="group" aria-live="off" aria-label="Quiet conversation">
        <span>{quietDuration(quietSince, now)}</span>
        <Button type="button" variant="ghost" size="xs" onClick={() => void store.interrupt(active, turn.id)}>Stop</Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => store.keepWaiting(active, quietSince)}>Keep waiting</Button>
      </TurnWorkLive>}
    </section>
  )
}

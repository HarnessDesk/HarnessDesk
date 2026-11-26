import {
  DisclosureChevron,
  Separator,
  Text,
  TurnWorkBody,
  TurnWorkHeader,
  TurnWorkHeaderLabel,
  TurnWorkLive,
} from '../design'
import { useEffect, useState } from 'react'

import type { AgentItem, Turn } from '@harnessdesk/protocol'

import { useSnapshot, useSessionKey } from '../state/context'
import { waitsForApproval } from '../lib/approval-wait'
import { groupItems, isSilentReasoning } from '../lib/group-items'
import { planOf, turnPlan } from '../lib/todos'
import { useFindReveal } from '../lib/transcript-find'
import { describeTurnWork, formatElapsed, liveActivity, liveActivitySince } from '../lib/turn-view'
import { ItemView, PlanSteps, StepNameScope } from './Items'
import { StepGroup } from './StepGroup'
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
 *   It folds to "Worked for 1m 14s · read 6 files, ran 2 commands ›" so what
 *   stays on screen is the answer, the way Codex's own app folds it.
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
 * Trouble does not change that posture: its count stays visible in the receipt,
 * and each failed row keeps its output behind one more click so a long failure
 * cannot take over the transcript.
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

/**
 * How long a message may sit still before the pause reads as thinking rather
 * than writing. Tokens arrive many times a second; a message that has not
 * grown for this long is finished, whether or not the runtime said so.
 */
const WRITING_QUIET_MS = 3_000

/**
 * Whether the turn's last item is a message still being written. A message
 * the runtime marked complete is not; one that stopped growing a few seconds
 * ago is not either — ACP agents never say a message ended, so a long think
 * after a finished sentence would otherwise read as more writing to come.
 */
const useWriting = (last: AgentItem | undefined, now: number): boolean => {
  const message = last?.type === 'assistantMessage' ? last : undefined
  const mark = message ? `${message.id}:${message.text.length}` : null
  const [grew, setGrew] = useState<{ readonly mark: string; readonly at: number } | null>(null)
  useEffect(() => {
    if (mark !== null && grew?.mark !== mark) setGrew({ mark, at: Date.now() })
  }, [mark, grew?.mark])
  if (!message || message.completedAt !== undefined) return false
  return grew?.mark !== mark || now - grew.at < WRITING_QUIET_MS
}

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
 * The step's own start, when its items carry one, so a conversation opened
 * on a command five minutes in says five minutes rather than starting over;
 * otherwise the moment this view first saw the step.
 */
const useStepClock = (key: string | null, now: number, began: number | undefined): string | undefined => {
  const [since, setSince] = useState<{ readonly key: string; readonly at: number } | null>(null)
  const at = key === null ? null : began !== undefined ? Math.min(began, now) : since?.key === key ? since.at : null
  useEffect(() => {
    if (key === null) setSince(null)
    else if (since?.key !== key) setSince({ key, at: Date.now() })
  }, [key, since?.key])
  if (at === null) return undefined
  const ran = now - at
  return ran >= STEP_CLOCK_AFTER_MS ? `· ${formatElapsed(ran)}` : undefined
}

export const TurnWork = ({
  turn,
  work,
  root,
  streamingItemId,
}: {
  turn: Turn
  work: readonly AgentItem[]
  root: string
  /** The item currently streaming text, if any, so its caret shows. */
  streamingItemId?: string | null
}) => {
  const snapshot = useSnapshot()
  const key = useSessionKey()
  const waiting = waitsForApproval(snapshot.approvals, key, work, turn.id)
  const running = turn.status === 'inProgress'
  const now = useNow(running)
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
  const open = revealed || (choice ?? (running || line.stands || inlinePlan !== null))

  // Text arriving this second wears its own caret; anything else, with no
  // step in progress, is the agent thinking between steps — including a
  // pause after a message it has finished.
  const writing = useWriting(running ? turn.items[turn.items.length - 1] : undefined, now)
  const activity = running ? waiting ? 'Waiting for approval' : liveActivity(work, { writing }) : null
  // A hook, so before the early return below: hooks run in the same order
  // on every render.
  const stepFor = useStepClock(running && !waiting ? activityKey(turn, activity) : null, now, liveActivitySince(work))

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
        <TurnWorkHeaderLabel state={line.trouble ? 'trouble' : running && !waiting ? 'running' : 'done'}>{waiting ? 'Work paused' : line.head}</TurnWorkHeaderLabel>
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
        <TurnWorkBody reveal={choice === true} className={styles.body} data-register="light">
          {inlinePlan && <PlanSteps todos={inlinePlan} />}
          <StepNameScope items={shown} root={root}>
            {groupItems(shown).map((node) =>
              node.kind === 'group' ? (
                <StepGroup key={node.id} items={node.items} running={node.running} root={root} register="light" />
              ) : node.kind === 'agents' ? (
                <SubagentCard key={node.id} items={node.items} />
              ) : (
                <ItemView
                  key={node.item.id}
                  item={node.item}
                  root={root}
                  streaming={writing && streamingItemId === node.item.id}
                  register="light"
                />
              ),
            )}
            {/* The live line: what is happening this second, in the register of
                a status rather than a record — faint, and moving. */}
            {running && activity && <TurnWorkLive trail={stepFor}>{activity}</TurnWorkLive>}
          </StepNameScope>
        </TurnWorkBody>
      )}
      {!open && running && activity && <TurnWorkLive trail={stepFor}>{activity}</TurnWorkLive>}
    </section>
  )
}

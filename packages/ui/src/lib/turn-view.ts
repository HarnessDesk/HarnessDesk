import { unwrapGitCommand } from '@harnessdesk/protocol'
import type { AgentItem, FileChange, ItemStatus, Turn } from '@harnessdesk/protocol'

import { elapsedSince, instant } from './clock'
import { countFileChange } from '../editor'
import { readToolResult } from './tool-result'
import { planOf } from './todos'
import { GROUP_THRESHOLD, describedTitle, editedPathOf, isDeclined, isDescribed, isPlanCall, isSilentReasoning, toolCallVerb } from './group-items'

/**
 * A turn, as the transcript lays it out: the prompt, the work, the answer.
 *
 * Agents narrate while they work and then answer; rendered as one flat list
 * the answer is the last thing in a column of steps. Codex's desktop app
 * folds the work under "Worked for 1m 14s" and leaves the answer standing,
 * which is the shape a person reading back actually wants. This is the split
 * — pure, so it can be tested without a DOM.
 *
 * And the fold's one line (`describeTurnWork`), which also decides whether a
 * finished turn's work reads back standing or folded. It folds by
 * information: steps the app could only template fold to a count, and so
 * does a turn of more than a few steps the agent described in its own words,
 * because past a few a list of sentences stops being read. One to a few
 * sentences stand, because there the sentences are the record.
 */

export interface TurnView {
  /** What the person sent: the user message(s) that opened the turn, under a carry-on marker that opens it. */
  readonly prompt: readonly AgentItem[]
  /** Narration, reasoning and steps, in order. Empty for a plain answer. */
  readonly work: readonly AgentItem[]
  /** The assistant's final-phase messages, in order. */
  readonly answer: readonly AgentItem[]
  /** Errors and other things that belong after the answer. */
  readonly trailing: readonly AgentItem[]
  /**
   * What closes the turn, below its failure line: a carry-on marker recorded
   * into the turn that hit the limit (see `closesTurn`).
   */
  readonly closing: readonly AgentItem[]
  /** Every file change the turn reported, in order. */
  readonly changes: readonly FileChange[]
}

const isAnswer = (item: AgentItem): boolean =>
  item.type === 'assistantMessage' && item.phase !== 'commentary'

const failedResult = (value: unknown): boolean => {
  const reading = readToolResult(value)
  return (reading.kind === 'command' && typeof reading.exitCode === 'number' && reading.exitCode !== 0) || ((reading.kind === 'output' || reading.kind === 'blocks') && reading.error)
}

/** The status a reader sees after a step has supplied its final result. */
export const effectiveItemStatus = (item: AgentItem): ItemStatus | undefined => {
  if (!('status' in item)) return undefined
  if (item.status !== 'completed') return item.status
  if (item.type === 'toolCall' && item.error) return 'failed'
  // A result that says so itself: a command record that exited non-zero, or
  // an output flagged as an error. Read the way the transcript draws it, so
  // an "Exit code 1" line never sits under a success mark.
  if (item.type === 'toolCall' && item.result?.some((part) => part.type === 'json' && failedResult(part.value))) return 'failed'
  if (item.type === 'command' && typeof item.exitCode === 'number' && item.exitCode !== 0) return 'failed'
  return item.status
}

/**
 * What opens a turn: the person's message, or a notice standing in for one —
 * the command echo or background-task report the turn actually began with.
 * A notice belongs beside the prompt rather than inside the work fold, where
 * a turn that is nothing but a notice would fold away to nothing.
 *
 * And a review's start: Codex opens a review turn with it, ahead of the
 * review's own request, and counted as work it took the request into the
 * fold with it — the turn then opened on "Worked" with no ask above it.
 */
const opensTurn = (item: AgentItem): boolean =>
  item.type === 'userMessage' || item.type === 'notice' || (item.type === 'review' && item.phase === 'entered')

/**
 * A carry-on marker is hoisted out of the run of the turn it was recorded
 * into, so it always stands between the turn that stopped and the one that
 * carried on. Where it goes follows what it says, because the host records
 * each phase into a known turn:
 *
 * - `switched`, `resumed` and `arrived` are recorded into the turn that
 *   continues — on the new account, after the reset, or as the first turn of
 *   the conversation a handoff made — so they open it, above its prompt.
 * - `left`, `waiting`, `stopped` and `exhausted` are recorded into the turn
 *   that hit the limit, with nothing running after it, so they close it,
 *   below its failure line.
 *
 * Read by phase rather than by the turn's status: a continuing turn can fail
 * at a limit of its own, and its `switched` still belongs on top.
 */
const closesTurn = (item: Extract<AgentItem, { type: 'carryOn' }>): boolean =>
  item.phase === 'left' || item.phase === 'waiting' || item.phase === 'stopped' || item.phase === 'exhausted'

export const splitTurn = (turn: Turn): TurnView => {
  const prompt: AgentItem[] = []
  const work: AgentItem[] = []
  const answer: AgentItem[] = []
  const trailing: AgentItem[] = []
  const closing: AgentItem[] = []
  const opening: AgentItem[] = []
  const changes: FileChange[] = []
  // The answer is the run of final-phase messages the turn ends on — not
  // every final-phase message in it. An agent that narrates between tool
  // calls without marking the narration as commentary (Claude Code does not)
  // would otherwise have all its prose pooled below the fold and all its
  // steps pooled inside it, the two halves of the same story torn apart.
  // Errors and empty reasoning may sit among the closing messages without
  // ending the run.
  let boundary = turn.items.length
  for (let index = turn.items.length - 1; index >= 0; index -= 1) {
    const item = turn.items[index] as AgentItem
    if (item.type === 'error' || item.type === 'publication' || item.type === 'carryOn' || (item.type === 'notice' && item.kind) || isSilentReasoning(item)) continue
    if (!isAnswer(item)) break
    boundary = index
  }
  turn.items.forEach((item, index) => {
    if (item.type === 'carryOn') {
      ;(closesTurn(item) ? closing : opening).push(item)
      return
    }
    if (item.type === 'publication' || item.type === 'notice' && item.kind) {
      trailing.push(item)
      return
    }
    if (opensTurn(item) && work.length === 0 && answer.length === 0) {
      prompt.push(item)
      return
    }
    if (item.type === 'fileChange') changes.push(...item.changes)
    if (index >= boundary && isAnswer(item)) {
      answer.push(item)
      return
    }
    if (item.type === 'error') {
      trailing.push(item)
      return
    }
    work.push(item)
  })
  return { prompt: [...opening, ...prompt], work, answer, trailing, closing, changes }
}

/**
 * Whether the boundary above a turn already carries a carry-on marker's rule:
 * the turn opens with one, or the turn before it closed with one. The marker
 * is then the only rule there; a turn separator beside it would stack two.
 */
export const carryOnAtBoundary = (previous: Turn | undefined, turn: Turn): boolean =>
  turn.items.some((item) => item.type === 'carryOn' && !closesTurn(item)) ||
  (previous?.items.some((item) => item.type === 'carryOn' && closesTurn(item)) ?? false)

/** The per-file totals of a turn, one row per path, last change wins the kind. */
export interface FileTotal {
  readonly path: string
  readonly kind: FileChange['kind']['type']
  readonly added: number
  readonly removed: number
}

export const totalsByFile = (changes: readonly FileChange[]): FileTotal[] => {
  const byPath = new Map<string, FileTotal & { readonly first: FileChange['kind']['type'] }>()
  for (const change of changes) {
    /* By the rule the file view draws with (`countFileChange`), so these
       totals and the badge on the change itself agree. This counted an added
       or deleted file's non-empty lines, so a blank line in one was drawn
       and not counted (review, round 2). */
    const { added, removed } = countFileChange(change)
    const previous = byPath.get(change.path)
    byPath.set(change.path, {
      path: change.path,
      kind: change.kind.type,
      first: previous?.first ?? change.kind.type,
      added: (previous?.added ?? 0) + added,
      removed: (previous?.removed ?? 0) + removed,
    })
  }
  // A scratch file made and removed in the same turn left nothing behind.
  return [...byPath.values()]
    .filter((file) => !(file.first === 'add' && file.kind === 'delete'))
    .map(({ first: _first, ...file }) => file)
}

/** What the agent is doing right now, for the live line under "Working for". */
export const liveActivity = (work: readonly AgentItem[]): string | null => {
  for (let index = work.length - 1; index >= 0; index -= 1) {
    const item = work[index] as AgentItem
    if ('status' in item && item.status === 'inProgress') return activityLabel(item)
  }
  const last = work[work.length - 1]
  if (!last) return null
  if (last.type === 'reasoning') return isSilentReasoning(last) ? 'Thinking' : (last.summary[0] ?? 'Thinking')
  return null
}

export const activityLabel = (item: AgentItem): string => {
  switch (item.type) {
    case 'command': {
      const first = item.actions[0]
      if (first?.type === 'read') return `Reading ${first.name}`
      if (first?.type === 'search') return first.query ? `Searching for ${first.query}` : 'Searching'
      if (first?.type === 'listFiles') return 'Listing files'
      return `Running ${unwrapGitCommand(item.command).slice(0, 80)}`
    }
    case 'toolCall':
      return item.tool
    case 'fileChange':
      return item.changes.length === 1 ? `Editing ${item.changes[0]?.path.split('/').pop() ?? 'a file'}` : `Editing ${item.changes.length} files`
    case 'webSearch':
      return `Searching the web for ${item.query}`
    case 'subagent':
      return 'Running a sub-agent'
    case 'reasoning':
      return isSilentReasoning(item) ? 'Thinking' : (item.summary[0] ?? 'Thinking')
    default:
      return 'Working'
  }
}

/** "39s", "1m 14s", "13m 42s", "1h 3m". */
export const formatElapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

/**
 * How long a turn has taken, or took: measured by the runtime when it says.
 *
 * A runtime that stamps a turn with something that is not a wall-clock instant
 * — a fixture's `1`, a timestamp still in seconds — gets no duration at all.
 * "Working…" is true; "Working for 496541h 26m" is the epoch showing through.
 */
export const elapsedOf = (turn: Turn, now: number): number | null => {
  if (turn.status === 'inProgress') return elapsedSince(turn.startedAt, now)
  // A completed turn under a second is a replay stamped with load time, or
  // a duration the runtime never kept; "Worked for 0s" over two minutes of
  // work is the stamp showing, so the line drops the time instead.
  const kept = typeof turn.durationMs === 'number' ? turn.durationMs : null
  const measured = kept ?? elapsedSince(turn.startedAt, instant(turn.completedAt) ?? now)
  return measured !== null && measured >= 1000 ? measured : null
}

/** The one line that stands in for a folded turn. */
export interface TurnWorkLine {
  /** "Working for 18s" · "Worked for 25s" · "Stopped after 12s". */
  readonly head: string
  /**
   * What it amounted to. For a turn that stands, the agent's own sentences —
   * "Read the limiter · Find every caller of take" — then a count of the
   * steps it did not describe: "read 2 files". For a turn that folds, the
   * count of everything, described steps included: "ran 12 commands, edited
   * 4 files". Empty when there is nothing to say.
   */
  readonly receipt: string
  /** Something went wrong: the head keeps its warning posture while folded. */
  readonly trouble: boolean
  /** Failed steps, kept separate so the receipt can use danger ink. */
  readonly failed: number
  /** Declined steps, kept separate because refusal is not failure. */
  readonly declined: number
  /** The work carries at least one step the agent described in its own words. */
  readonly informative: boolean
  /**
   * The finished turn reads back standing rather than folded: it has a few
   * described steps and no more (`STANDING_SENTENCES`), and those sentences
   * are its record. A turn of templated steps folds to its count, and so does
   * a turn of more sentences than that — past a few, a list of sentences is
   * scrolled past rather than read, and the count says it in one line.
   * Always false while the turn runs: the live posture is the component's.
   */
  readonly stands: boolean
}

/**
 * How many described steps a finished turn may have and still stand open.
 *
 * The transcript's own small number (`GROUP_THRESHOLD`), read one step
 * later: three templated labels already say less than a count of them, but
 * three sentences are still read at a glance, as one short paragraph. A
 * fourth makes it a list, and a list of "Run the tests", "Check the cart
 * module", "Run the tests again" between a question and its answer is what a
 * reader scrolls past. Reusing the number keeps the rule one the transcript
 * already has rather than a second constant to tune.
 */
export const STANDING_SENTENCES = GROUP_THRESHOLD

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

/**
 * What the turn amounted to, counted off the items.
 *
 * Codex folds a two-minute turn into "Worked for 2m 04s" and throws away what
 * it did — which is the half a person scrolling back is looking for. The count
 * costs nothing to keep and rides on the same line.
 *
 * A shell command is only "a command" when it was not really a read or a
 * search: `sed -n 1,80p file` classified as a read is six reads, not six
 * commands, and saying "ran 6 commands" would misdescribe a read-only pass.
 *
 * An ACP agent sends every step as a `toolCall`, so counting by item type
 * alone said "called 47 tools" for a Claude Code turn whose own body — which
 * asks `toolCallVerb` — said "ran 44 commands, read 3 files". The header and
 * the thing it heads now read the same items the same way.
 *
 * A plan-shaped tool call in `work` is folded into "updated the plan" by the
 * loop below, once, however many times the agent rewrote its list.
 * `planWithNoToolCall` covers the other shape: a turn's own ACP `plan`
 * update with no such call anywhere — it is not a tool call, so there is
 * nothing here for the loop to find — and without it the fold's receipt
 * said nothing happened in a turn that only ever set its plan.
 */
const tally = (work: readonly AgentItem[], planWithNoToolCall: boolean): string[] => {
  const paths = new Set<string>()
  let ran = 0
  let read = 0
  let searched = 0
  let tools = 0
  let planned = false

  for (const item of work) {
    /* A step still running is not yet a thing the turn did. `runsOf` in
       `turn-summary.ts` has always skipped one; counting it here made an
       interrupted turn read "ran 1 command" over a summary row that had
       vanished entirely, because that side had nothing left to report. */
    if ('status' in item && item.status === 'inProgress') continue
    /* Nor is a step the person declined: it never started, so "ran 7
       commands" over six that ran and one refused overstates the turn. The
       refusal has its own count beside the receipt. A failed step did start
       — the command ran and exited non-zero, the edit was attempted — so it
       stays in "ran" and is said again as "1 failed". */
    if (isDeclined(item)) continue
    switch (item.type) {
      case 'fileChange':
        for (const change of item.changes) paths.add(change.path)
        break
      case 'command': {
        const action = item.actions[0]?.type
        if (action === 'read') read += 1
        else if (action === 'search') searched += 1
        else ran += 1
        break
      }
      case 'webSearch':
        searched += 1
        break
      case 'toolCall':
        // A call that writes the turn's task list is the plan changing, not
        // a tool the reader needs counted: however often an agent rewrites
        // its list, the receipt says so once. Read by `planOf` — the same
        // reading the Tasks panel uses, so a list under some other key is a
        // tool, and a cleared list is still the plan changing — and only
        // when the write went through.
        if (planOf(item.args) !== null) {
          if (effectiveItemStatus(item) !== 'failed') planned = true
          break
        }
        // ACP flattens every step to a tool call; the arguments still say
        // what it was, and "ran 3 commands, read 2 files" is the receipt
        // where "called 5 tools" is a shrug.
        switch (toolCallVerb(item)) {
          case 'command':
            ran += 1
            break
          case 'read':
            read += 1
            break
          case 'search':
            searched += 1
            break
          case 'fileChange':
            {
              // Counted as a path, like a native file change, so two edits of
              // one file are one file.
              const path = editedPathOf(item)
              if (path !== null) paths.add(path)
            }
            break
          default:
            tools += 1
        }
        break
      default:
        break
    }
  }

  const parts: string[] = []
  if (paths.size > 0) parts.push(`edited ${plural(paths.size, 'file')}`)
  if (ran > 0) parts.push(`ran ${plural(ran, 'command')}`)
  if (read > 0) parts.push(`read ${plural(read, 'file')}`)
  if (searched > 0) parts.push(`searched ${plural(searched, 'time')}`)
  if (tools > 0) parts.push(`called ${plural(tools, 'tool')}`)
  // Either the loop above found a plan-shaped call to fold in, or
  // `describeTurnWork` found none but the turn has a plan of its own —
  // never both at once, since finding one here is exactly what makes the
  // other false, but said once regardless of which one it was.
  if (planned || planWithNoToolCall) parts.push('updated the plan')
  return parts
}

/** Steps that ended badly, in the words the header uses for them. */
const troubles = (work: readonly AgentItem[]): { readonly failed: number; readonly declined: number } => {
  let failed = 0
  let declined = 0
  /* `summariseTurn` calls a completed command with a non-zero exit a failure
     and puts it in the row's own count; this read only `status`, so the fold
     line above it stayed untinted and folded a turn whose tests had just gone
     red. The two now agree on what went wrong. */
  for (const item of work) {
    const status = effectiveItemStatus(item)
    if (status === 'declined') declined += 1
    else if (status === 'failed') failed += 1
  }
  return { failed, declined }
}

/**
 * The header of a turn's work: how long, what it amounted to, whether it hurt.
 *
 * Trouble is the reason this is not merely cosmetic. A turn that was blocked,
 * declined or interrupted folds away exactly like a clean one unless something
 * says otherwise, and a UI that hides a blocked command behind "Worked for 4s"
 * is quiet rather than reliable. The receipt keeps declined and failed counts
 * distinct so the closed fold can state both without opening thousands of
 * pixels of output.
 */
export const describeTurnWork = (
  turn: Turn,
  work: readonly AgentItem[],
  now: number,
): TurnWorkLine => {
  const elapsed = elapsedOf(turn, now)
  const running = turn.status === 'inProgress'
  const took = elapsed !== null ? formatElapsed(elapsed) : null

  const head = running
    ? took !== null
      ? `Working for ${took}`
      : 'Working…'
    : turn.status === 'interrupted'
      ? took !== null
        ? `Stopped after ${took}`
        : 'Stopped'
      : took !== null
        ? `Worked for ${took}`
        : 'Worked'

  const hurt = troubles(work)
  const trouble = !running && turn.status !== 'completed' && (hurt.failed > 0 || hurt.declined > 0 || turn.status === 'failed')
  const said = work.map(describedTitle).filter((title): title is string => title !== null)
  const informative = said.length > 0

  // While it runs the live line already says what is happening; a count that
  // changes every second under it is noise, not information.
  if (running) return { head, receipt: '', trouble: false, failed: 0, declined: 0, informative, stands: false }

  // A few sentences stand, and are their own receipt; more than a few fold,
  // and the count of everything is. A plan write is not a step of the work
  // even when the agent titled it — the list it wrote is drawn as a list,
  // and three sentences beside it are still three — so it does not count
  // toward the limit. Trouble does not hold a long turn open either: a
  // failed or interrupted turn folds the same way, its warning ink and its
  // failed and declined counts on the folded line.
  const steps = work.filter((item) => isDescribed(item) && !isPlanCall(item)).length
  const stands = informative && steps <= STANDING_SENTENCES
  // Checked against the whole turn, not what is counted: a plan tool call is
  // already described and filtered out of a standing turn's count, and
  // asking that remainder would have found no tool call there either way
  // and said the plan twice.
  const planWithNoToolCall = (turn.plan?.length ?? 0) > 0 && !work.some(isPlanCall)
  // Standing: the sentences first, as the agent wrote them, then the count of
  // what it did not describe — what a person scrolling back is looking for,
  // on the one line that stands for the turn when it is closed by hand.
  // Folded: every step counted by what it did, the sentences one click away
  // in the rows. Twelve sentences joined on one line would be the busy list
  // again, cut off at the window's edge.
  const counted = tally(stands ? work.filter((item) => !isDescribed(item)) : work, planWithNoToolCall)
  const parts = [...(stands ? [said.join(' · ')] : []), ...(counted.length > 0 ? [counted.join(', ')] : [])]
  // An interrupted turn is asked one question above all others, and the items
  // answer it: nothing was written, or these files were.
  if (turn.status === 'interrupted' && parts.length === 0) {
    return { head, receipt: 'nothing was written', trouble, informative, stands, ...hurt }
  }
  return { head, receipt: parts.join(' · '), trouble, informative, stands, ...hurt }
}

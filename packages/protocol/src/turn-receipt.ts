import type { AgentItem, ItemStatus } from './items.js'
import type { Turn } from './session.js'
import { readToolResult, shellResultExitCode } from './tool-result.js'
import { unwrapGitCommand } from './git-steer.js'
import { planOf } from './plan.js'
import { editedPathOf, toolCallVerb } from './tool-activity.js'

/**
 * What a turn did, counted once for every surface that says it: the desktop's fold line ("Worked for 11s · ran 1
 * command, read 2 files") and the phone's, which the host builds from the same items with these same functions, so
 * the two never disagree about one turn (round-three usability test: the phone said 5s and three reads where the
 * desktop said 11s, one command and two reads).
 */

/*
 * Instants, only when they can be believed.
 *
 * Every time on screen is a number another program chose: Codex stamps turns
 * in seconds, ACP agents in milliseconds, a fixture in whatever was handy.
 * Take one on faith and a live turn reads "Working for 496541h 26m" — the
 * subtraction was right and the input was the number 1. So a stamp is used
 * only where it could be a wall-clock reading; anything older than the app
 * itself is a sentinel or a seconds-for-milliseconds slip, and the honest
 * rendering of that is nothing at all rather than a wrong number.
 */

/** Nothing HarnessDesk has to show happened before this. */
const EARLIEST = Date.UTC(2024, 0, 1)

/**
 * A stamp a moment ahead of the reader's clock is skew between the runtime's
 * process and this one, and reads as zero; one years ahead is a unit error.
 */
const SKEW = 60_000

/** The instant, or null when the number cannot be one. */
export const believableInstant = (at: number | null | undefined): number | null =>
  typeof at === 'number' && Number.isFinite(at) && at >= EARLIEST ? at : null

/** How long since an instant, or null when the stamp cannot be believed. */
export const elapsedSinceStamp = (at: number | null | undefined, now: number): number | null => {
  const from = believableInstant(at)
  if (from === null) return null
  const span = now - from
  return span < -SKEW ? null : Math.max(0, span)
}

const failedResult = (value: unknown): boolean => {
  const reading = readToolResult(value)
  return (reading.kind === 'command' && typeof reading.exitCode === 'number' && reading.exitCode !== 0) || ((reading.kind === 'output' || reading.kind === 'blocks') && reading.error)
}

/** How the host begins its answer to a browser call the person turned down, once or by a standing rule. */
export const BROWSER_DECLINED = { now: 'The person did not allow ', always: 'The person does not allow ' } as const

/**
 * A browser call the person turned down. The host refuses it with an error, so an agent reports the step as failed;
 * the words are the host's own, and only they can say that nothing broke.
 */
const declinedByPerson = (item: AgentItem): boolean => {
  if (item.type !== 'toolCall' || !/(?:^|[^a-z])browser_[a-z]/.test(item.tool)) return false
  const said = [item.error, ...(item.result ?? []).flatMap((part) => {
    if (part.type === 'text') return [part.text]
    if (part.type !== 'json') return []
    if (typeof part.value === 'string') return [part.value]
    const reading = readToolResult(part.value)
    return reading.kind === 'output' ? [reading.text]
      : reading.kind === 'blocks' ? reading.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []) : []
  })]
  return said.some((text) => {
    const words = text?.trimStart().replace(/^Error: /, '')
    return words !== undefined && (words.startsWith(BROWSER_DECLINED.now) || words.startsWith(BROWSER_DECLINED.always))
  })
}

/** A simple search uses exit 1 to report an empty result. */
export const emptySearchResult = (commandLine: string, exitCode: number | null | undefined): boolean => {
  if (exitCode !== 1) return false
  const command = unwrapGitCommand(commandLine).trim()
  // Ignore shell punctuation inside quoted arguments, such as a pattern with a pipe.
  const unquoted = command.replace(/\\[^\r\n]|'[^']*'|"[^"$`\\]*(?:\\.[^"$`\\]*)*"/g, 'word')
  return /^(?:[^\s'";&|<>$`()]+\/)?(?:rg|grep)(?:\s|$)/.test(command)
    && !/[;&|<>$`()'"\r\n]/.test(unquoted)
}

export const searchFoundNothing = (item: AgentItem): boolean => {
  if (!('status' in item) || (item.status !== 'completed' && item.status !== 'failed')) return false
  if (item.type === 'command') return !item.startedInBackground && emptySearchResult(item.command, item.exitCode)
  if (item.type !== 'toolCall' || item.error || item.result?.length !== 1 || item.result[0]?.type !== 'json') return false
  const reading = readToolResult(item.result[0].value)
  return reading.kind === 'command' && emptySearchResult(reading.command, reading.exitCode)
}

/** The status a reader sees after a step has supplied its final result. */
export const effectiveItemStatus = (item: AgentItem): ItemStatus | undefined => {
  if (searchFoundNothing(item)) return 'completed'
  const status = reportedStatus(item)
  return status === 'failed' && declinedByPerson(item) ? 'declined' : status
}

const commandExitCode = (item: AgentItem): number | undefined => {
  if (item.type === 'command') return item.exitCode ?? undefined
  if (item.type === 'toolCall') {
    for (const part of item.result ?? []) {
      if (part.type !== 'json') continue
      const code = shellResultExitCode(part.value)
      if (code !== undefined) return code
    }
  }
}

const reportedStatus = (item: AgentItem): ItemStatus | undefined => {
  if (!('status' in item)) return undefined
  if (item.status !== 'completed') return item.status
  if (item.type === 'toolCall' && item.error) return 'failed'
  // A result that says so itself: a command record that exited non-zero, or
  // an output flagged as an error. Read the way the transcript draws it, so
  // an "Exit code 1" line never sits under a success mark.
  if (item.type === 'command' || (item.type === 'toolCall' && toolCallVerb(item) === 'command')) {
    const code = commandExitCode(item)
    if (code !== undefined && code !== 0) return 'failed'
  }
  if (item.type === 'toolCall' && item.result?.some((part) => part.type === 'json' && failedResult(part.value))) return 'failed'
  return item.status
}

/** A turn the person stopped, or one cut off when the app quit: the desk and the phone read a stop the same way. */
export const turnWasStopped = (turn: Pick<Turn, 'status' | 'error'>): boolean =>
  turn.status === 'interrupted' || (turn.status === 'failed' && turn.error?.code === 'interrupted')

/**
 * A step a stop cut off before it landed: still marked in flight in a stopped
 * turn (Stop declines a pending write's approval), with no completion time. A
 * step with `completedAt` landed, whatever status a runtime left on it, so a
 * file on disk is never said not to have been written.
 */
export const cutOffByStop = (item: AgentItem, turn: Turn): boolean =>
  'status' in item && item.status === 'inProgress' && item.completedAt === undefined && turnWasStopped(turn)

/** A successful result can still arrive for work that was running when Stop was pressed. */
export const stepWasStopped = (item: AgentItem, turn: Turn): boolean => {
  if (!turnWasStopped(turn)) return false
  if (turn.interruptedItems?.includes(item.id)) {
    const code = commandExitCode(item)
    return code === undefined ? effectiveItemStatus(item) !== 'completed' : code !== 0
  }
  return (item.type === 'command' && typeof item.exitCode !== 'number' ||
    item.type === 'toolCall' && toolCallVerb(item) === 'command') && cutOffByStop(item, turn)
}

/** "39s", "1m 14s", "13m 42s", "1h 3m": how long a turn worked. */
export const formatWorkDuration = (ms: number): string => {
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
export const turnTimeMs = (turn: Pick<Turn, 'status' | 'startedAt' | 'completedAt' | 'durationMs'>, now: number): number | null => {
  if (turn.status === 'inProgress') return elapsedSinceStamp(turn.startedAt, now)
  // A completed turn under a second is a replay stamped with load time, or
  // a duration the runtime never kept; "Worked for 0s" over two minutes of
  // work is the stamp showing, so the line drops the time instead.
  const kept = typeof turn.durationMs === 'number' ? turn.durationMs : null
  const measured = kept ?? elapsedSinceStamp(turn.startedAt, believableInstant(turn.completedAt) ?? now)
  return measured !== null && measured >= 1000 ? measured : null
}

/**
 * The stretches of a turn without a connection, from the desk's record. One
 * still open lasts until now while the turn runs; on a turn that is over it
 * ends where the turn did, and counts for nothing where nothing says when.
 */
export const offlineSpans = (turn: Pick<Turn, 'status' | 'completedAt' | 'connectionGaps'>, now: number): readonly { readonly from: number; readonly to: number }[] =>
  (turn.connectionGaps ?? []).flatMap(gap => {
    const to = gap.backAt ?? gap.endedAt ?? (turn.status === 'inProgress' ? now : believableInstant(turn.completedAt))
    return to !== null && to > gap.wentAt ? [{ from: gap.wentAt, to }] : []
  })

/** How long a turn was without a connection: 0 where there is no record. */
export const turnOfflineMs = (turn: Pick<Turn, 'status' | 'completedAt' | 'connectionGaps'>, now: number): number =>
  offlineSpans(turn, now).reduce((sum, span) => sum + span.to - span.from, 0)

/**
 * How long a turn worked, or has worked so far: its time (`turnTimeMs`) less
 * the time it had no connection. Every surface that says "Worked for" reads it
 * here, so the desk and the phone say one figure.
 */
export const turnElapsedMs = (turn: Pick<Turn, 'status' | 'startedAt' | 'completedAt' | 'durationMs' | 'connectionGaps'>, now: number): number | null => {
  const time = turnTimeMs(turn, now)
  if (time === null) return null
  const offline = turnOfflineMs(turn, now)
  if (offline === 0) return time
  const worked = Math.max(0, time - offline)
  return turn.status === 'inProgress' || worked >= 1000 ? worked : null
}

/** A wait shorter than this is left out of the time worked and not remarked on. */
export const WAIT_WORTH_SAYING_MS = 10_000

/**
 * "4m 0s without a connection", said beside the time worked; null when there was no wait worth saying. A line that
 * words its other times another way passes its own `format`.
 */
export const connectionWaitWords = (
  turn: Pick<Turn, 'status' | 'completedAt' | 'connectionGaps'>, now: number, format: (ms: number) => string = formatWorkDuration,
): string | null => {
  const offline = turnOfflineMs(turn, now)
  return offline >= WAIT_WORTH_SAYING_MS ? `${format(offline)} without a connection` : null
}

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
export const turnWorkCounts = (work: readonly AgentItem[], planWithNoToolCall: boolean): string[] => {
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
    if (effectiveItemStatus(item) === 'declined') continue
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

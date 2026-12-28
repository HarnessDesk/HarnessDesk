import { isFinishedTask, type BackgroundTask, type PluginJob, type PluginJobProgress, type PluginJobState, type Session, type Turn } from '@harnessdesk/protocol'

import { elapsedSince } from './clock'
import { sanitizeText } from './sanitize'

/**
 * How the background-task panel reads a list. Pure, so the awkward cases —
 * a task with no start time, one that ended before it started, a summary
 * that is the whole of a command — are tested without a DOM.
 */

export interface TaskSplit {
  readonly running: readonly BackgroundTask[]
  readonly finished: readonly BackgroundTask[]
}

export const splitTasks = (tasks: readonly BackgroundTask[]): TaskSplit => ({
  running: tasks.filter((task) => !isFinishedTask(task)),
  finished: tasks.filter(isFinishedTask),
})

interface PrintedOutput { readonly byItem: ReadonlyMap<string, string>; readonly byProcess: ReadonlyMap<string, string> }

// A transcript is replaced, never edited, so one read of it serves every card that asks, once a second or not.
const printed = new WeakMap<Session, PrintedOutput>()

const printedIn = (session: Session): PrintedOutput => {
  const held = printed.get(session)
  if (held) return held
  const byItem = new Map<string, string>(), byProcess = new Map<string, string>()
  for (const turn of session.turns) for (const item of turn.items) {
    if (item.type !== 'command' || !item.output) continue
    byItem.set(item.id, item.output)
    if (item.processId) byProcess.set(item.processId, item.output)
  }
  const read = { byItem, byProcess }
  printed.set(session, read)
  return read
}

/**
 * A command the registry carries no output for, with what its transcript row
 * printed: a reopened conversation still has the startup lines its recovered
 * task lost. Every card that opens a task's log reads it through here.
 */
export const withTranscriptOutput = (task: BackgroundTask, session: Session | null | undefined): BackgroundTask => {
  if (!session || task.kind !== 'command' || task.output !== undefined) return task
  const { byItem, byProcess } = printedIn(session)
  // A recovered task may only have its process handle. Never match by
  // command text: multiple tasks can start the same command.
  const output = task.itemId ? byItem.get(task.itemId) : byProcess.get(task.id)
  return output ? { ...task, output } : task
}

const failedWithinCompletedTurn = (task: BackgroundTask, turns: readonly Turn[]): boolean => {
  const { itemId, startedAt, endedAt } = task
  if (task.kind !== 'command' || task.server || task.job || endedAt === undefined) return false
  return turns.some(turn => {
    if (turn.status !== 'completed' || turn.completedAt == null || !(endedAt <= turn.completedAt)) return false
    if (itemId !== undefined) return turn.items.some(item => item.type === 'command' && item.id === itemId)
    // Some runtimes only give the task's times. Both ends must fit the same turn.
    return startedAt !== undefined && turn.startedAt != null && turn.startedAt <= startedAt && startedAt <= endedAt
  })
}

export const backgroundFailureLabel = (tasks: readonly BackgroundTask[], turns: readonly Turn[] = []): string | null => {
  const count = tasks.filter(task => task.state === 'failed' && !failedWithinCompletedTurn(task, turns)).length
  return count === 0 ? null : count === 1 ? 'Background task failed' : `${count} background tasks failed`
}

/**
 * The panel's count line: "1 running · 2 finished". Only the halves that are
 * non-zero, so an idle panel does not read "0 running" about nothing.
 */
export const tasksCount = (split: TaskSplit): string => {
  const parts: string[] = []
  if (split.running.length > 0) parts.push(`${split.running.length} running`)
  if (split.finished.length > 0) parts.push(`${split.finished.length} finished`)
  return parts.join(' · ')
}

/**
 * What the header chip says. A running count while anything is live, the
 * plain count once nothing is: the spinner beside it says which.
 */
export const tasksChipLabel = (split: TaskSplit): string => {
  const total = split.running.length + split.finished.length
  if (total === 0) return ''
  if (split.running.length > 0) {
    return `${split.running.length} running in the background`
  }
  return `${total} background task${total === 1 ? '' : 's'}`
}

/**
 * A plugin job's state, as a word. A job has six where a task has four: one
 * waiting for its turn is not running yet, and one the desk's restart cut
 * short did not fail and was not stopped by anyone.
 */
export const jobStateWord = (state: PluginJobState): string => {
  switch (state) {
    case 'queued':
      return 'Waiting'
    case 'running':
      return 'Running'
    case 'succeeded':
      return 'Done'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Stopped'
    case 'interrupted':
      return 'Interrupted'
  }
}

/** How far along, in words: "40% · Encoding", or the message alone when the plugin cannot say how far. */
export const jobProgressText = (progress: PluginJobProgress | undefined): string => {
  if (!progress) return ''
  const percent = progress.fraction === null ? '' : `${Math.round(progress.fraction * 100)}%`
  return [percent, progress.message ?? ''].filter(Boolean).join(' · ')
}

/** The state, as a word a person would use. */
export const taskStateWord = (task: BackgroundTask): string => {
  if (task.job) return jobStateWord(task.job.state)
  switch (task.state) {
    case 'running':
      return 'Running'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Failed'
    case 'stopped':
      return 'Stopped'
  }
}

/**
 * The kind, as a noun and never as a wire name. Claude Code's panel says
 * "Bash"; this app's rule is that a tool's wire name appears only where a
 * rule is written against it, so a shell is a shell.
 */
export const taskKindWord = (task: BackgroundTask): string => {
  if (task.server) return 'Server'
  if (task.job) return 'Job'
  switch (task.kind) {
    case 'command':
      return 'Shell'
    case 'agent':
      return 'Agent'
    default:
      return 'Task'
  }
}

/**
 * A duration, in the shortest form that is still exact enough to watch:
 * seconds under a minute, minutes and seconds under an hour, hours and
 * minutes above. Empty when the runtime never said when the task started,
 * because "0s" would be a claim about a task that has been running for a day.
 */
export const formatSpan = (ms: number | null): string => {
  if (ms === null) return ''
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/**
 * How long a task has been going, or how long it took.
 *
 * A finished task is measured to its own end rather than to now, which is the
 * difference between "took four minutes" and a number that keeps climbing
 * after the work stopped.
 */
export const taskElapsed = (task: BackgroundTask, now: number): string => {
  const end = isFinishedTask(task) ? (task.endedAt ?? null) : now
  if (end === null) return ''
  return formatSpan(elapsedSince(task.startedAt, end))
}

/** The largest unit of a duration, "14h" for "14h 45m": enough for a glance down a column, with the whole on hover. */
export const shortElapsed = (elapsed: string): string => elapsed.split(' ')[0] ?? elapsed

/** What the second line says, when there is one worth saying. */
export const taskDetail = (task: BackgroundTask): string | null => {
  const detail = task.command ?? task.summary ?? null
  if (!detail) return null
  // A label that is already the command needs no echo of it underneath.
  return detail.trim() === task.label.trim() ? null : detail
}

/** Everything known about a task, for the row's tooltip. */
export const taskTooltip = (task: BackgroundTask): string =>
  [
    task.label,
    task.command,
    task.cwd,
    task.summary && task.summary !== task.label ? task.summary : null,
    task.osPid ? `pid ${task.osPid}` : null,
    typeof task.cpuPercent === 'number' ? `${task.cpuPercent.toFixed(0)}% cpu` : null,
    typeof task.rssKb === 'number' ? `${Math.round(task.rssKb / 1024)} MB` : null,
    typeof task.exitCode === 'number' ? `exit ${task.exitCode}` : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n')

/** News, not a record: it failed, or was stopped, and nobody asked a server to stop. */
export const needsAttention = (task: BackgroundTask): boolean =>
  task.state === 'failed' || (task.state === 'stopped' && !task.server)

/**
 * What a "1 failed" summary is about, for its hover: each task that failed or
 * was stopped, by name, with how it ended where the runtime said. A count
 * alone sent a person hunting for the task it meant (blind test round 26).
 */
export const attentionTitle = (tasks: readonly BackgroundTask[]): string =>
  tasks
    .filter(needsAttention)
    .map((task) => {
      const how = task.state === 'stopped' ? 'stopped'
        : typeof task.exitCode === 'number' ? `failed, exit ${task.exitCode}` : 'failed'
      return `${task.label} — ${how}`
    })
    .join('\n')

/** How far along, as a figure, or nothing when the plugin cannot say. */
export const jobPercent = (progress: PluginJobProgress | undefined): string =>
  progress && progress.fraction !== null ? `${Math.round(progress.fraction * 100)}%` : ''

/**
 * The line a job's row earns under its name: what it is doing while it runs,
 * the names of the files it made once it is done. Both are short and the
 * plugin's own, so the line truncates as a name does.
 */
export const jobSub = (job: NonNullable<BackgroundTask['job']>, done: boolean): string | undefined => {
  if (!done) return job.progress?.message ? sanitizeText(job.progress.message) : undefined
  const made = job.artifacts?.map((artifact) => sanitizeText(artifact.name)) ?? []
  return made.length > 0 ? `Made ${made.join(', ')}` : undefined
}

/** Why a job ended, when that was not success: a sentence, so it wraps and is read whole. */
export const jobReason = (job: Pick<PluginJob, 'state'>, done: boolean, summary: string | undefined): string | undefined =>
  done && job.state !== 'succeeded' && summary ? sanitizeText(summary) : undefined

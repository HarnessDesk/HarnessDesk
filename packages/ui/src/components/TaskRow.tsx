import { useEffect, useState, type ReactNode } from 'react'
import { isFinishedTask, type BackgroundTask } from '@harnessdesk/protocol'

import { Button, CodeBlock, SectionBody, Spinner, Text, ToolRow } from '../design'
import { sanitizeText } from '../lib/sanitize'
import { jobPercent, jobReason, jobSub, shortElapsed, taskElapsed, taskKindWord, taskStateWord, taskTooltip } from '../lib/tasks'
import { AlertIcon, CheckIcon, StopIcon } from './Icons'

/** The mark that says how a task is going: turning, done, or news. */
export const TaskMark = ({ task }: { task: BackgroundTask }) => {
  if (!isFinishedTask(task)) return <Spinner size="sm" tone="success" aria-hidden />
  // Done is the row's own quiet ink; the row's mark slot owns it.
  if (task.state === 'completed') return <CheckIcon size={13} />
  if (task.server && task.state === 'stopped') return <StopIcon size={13} />
  // Amber, not red: a task that failed or was stopped is news, not an error
  // in the app.
  return (
    <Text role="meta" tone="warning">
      <AlertIcon size={13} />
    </Text>
  )
}

/** The one Stop a task row draws, in every list of tasks: a quiet square on the row's trailing edge. */
export const StopTask = ({ name, title = 'Stop this task', onStop }: { name: string; title?: string; onStop: () => void }) => (
  <Button variant="quiet" size="icon-xs" aria-label={`Stop ${name}`} title={title} onClick={onStop}>
    <StopIcon />
  </Button>
)

/** A server's words are the project's and a job's are its plugin's: both are read as text and nothing else. */
export const shownTask = (task: BackgroundTask): BackgroundTask =>
  task.server ? { ...task, label: sanitizeText(task.server.name), command: sanitizeText(task.command ?? ''), output: sanitizeText(task.output ?? '') }
    : task.job ? { ...task, label: sanitizeText(task.label), ...(task.output !== undefined ? { output: sanitizeText(task.output) } : {}) }
      : task

/** Whether there is anything to put in the plate: a command, output, or output still to come. */
export const taskHasLog = (task: BackgroundTask): boolean => {
  const done = isFinishedTask(task)
  return Boolean(task.command) || task.output !== undefined || (!done && !task.job) || (!done && task.job?.state === 'running')
}

/** A line about a log rather than in it, such as that only its end is shown. */
export const TaskLogNote = ({ children }: { readonly children: ReactNode }) => <Text as="div" role="meta">{children}</Text>

// A log file can arrive after completion. Allow the usual retry window even
// when the agent never sends a final update.
const PendingCommandOutput = () => {
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), 16_000)
    return () => window.clearTimeout(timer)
  }, [])
  return expired ? 'Its output was never found.' : 'Fetching what it printed…'
}

/** What a task ran and what it printed: the plate the transcript draws for a command. */
export const TaskLog = ({ task }: { task: BackgroundTask }) => {
  const done = isFinishedTask(task)
  const noOutput = task.output === undefined || (task.job && task.output === '')
  return (
    <CodeBlock
      {...(task.command ? { command: task.command, copyLabel: `Copy the command for ${task.label}` } : {})}
      {...(!noOutput ? { output: task.output || '(no output)' } : {})}
    >
      {noOutput && (
        /* Three things "no output" can mean, and the plate says which:
           still running, with no output received; over, and the runtime is still
           fetching what it printed; over, and the runtime looked and the
           file was never there. The middle one used to read like the
           last, which left a person unable to tell a race from a loss. */
        <Text role="meta">
          {task.job ? (done ? 'Nothing was logged.' : 'Nothing logged yet.')
            : !done ? 'No output received from the task yet.'
            : task.outputMissing || (task.kind === 'command' && (task.itemId || task.exitCode != null))
              ? 'Its output was never found.'
              : task.kind === 'command' ? <PendingCommandOutput key={task.id} />
              : 'Fetching what it printed…'}
        </Text>
      )}
      {task.outputTruncated && <TaskLogNote>Showing the end of a longer log.</TaskLogNote>}
    </CodeBlock>
  )
}

/**
 * One task or server in a rail card: its mark, its name, how long, Stop, and
 * the log behind the row. The card is a column of things to glance at, so the
 * log waits until it is asked for; the full time and state are on hover.
 */
export const TaskRow = ({ task: given, now, name: called, detail, onStop, reserveStop = false }: {
  task: BackgroundTask
  now: number
  /** What to call it, when that is not the task's own label: a server's command. */
  name?: string
  /** The row's second line: a server's address. */
  detail?: ReactNode
  onStop?: (() => void) | undefined
  /** Another row of this list has a Stop, so this one keeps its place and the times stay in a column. */
  reserveStop?: boolean
}) => {
  const task = shownTask(given), name = called ?? task.label
  const done = isFinishedTask(task), elapsed = taskElapsed(task, now)
  // The square is also the Stop action on a running server. Name the
  // stopped state in the reading column and keep the duration on hover.
  const stoppedServer = task.server && task.state === 'stopped'
  const state = taskStateWord(task)
  const percent = task.job && !done ? jobPercent(task.job.progress) : ''
  const made = task.job ? jobSub(task.job, done) : undefined
  const reason = task.job ? jobReason(task.job, done, task.summary) : undefined
  const canStop = onStop && task.stoppable && !done
  return (
    <ToolRow
      data-slot="task-row"
      data-state={task.state}
      mark={<><TaskMark task={task} />{!stoppedServer && <span className="sr-only">{state}</span>}</>}
      name={name}
      title={[taskTooltip(task), [taskKindWord(task), state, elapsed].filter(Boolean).join(' · ')].join('\n')}
      quiet={done}
      reading={stoppedServer ? state : percent || shortElapsed(elapsed) || undefined}
      action={canStop ? <StopTask name={name} onStop={onStop} /> : undefined}
      reserveAction={reserveStop}
      detail={detail ?? (made || reason ? <>
        {made && <Text as="div" role="meta" truncate title={made}>{made}</Text>}
        {reason && <Text as="div" role="meta" ink="secondary">{reason}</Text>}
      </> : undefined)}
      foldLabel={`Log for ${name}`}
    >
      {taskHasLog(task) || (task.job && done) ? <SectionBody spacing="inline"><TaskLog task={task} /></SectionBody> : null}
    </ToolRow>
  )
}

import { ToolBodyControls, ToolProse } from '../design'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { isFinishedTask, type BackgroundTask } from '@harnessdesk/protocol'

import { namedServerUrl } from '../lib/conversation-servers'
import { sanitizeText } from '../lib/sanitize'
import { ActionError, Button, Chip, CodeBlock, EmptyState, SectionBody, Spinner, Text, ToolSection } from '../design'
import { attentionTitle, jobPercent, jobReason, jobSub, splitTasks, taskElapsed, taskKindWord, tasksCount, taskStateWord, taskTooltip } from '../lib/tasks'
import { useActiveSession, useRuntime, useSessionKey, useSnapshot, useStore } from '../state/context'
import { ServerAddress } from './ConversationServers'
import { AlertIcon, BackgroundIcon, CheckIcon, StopIcon } from './Icons'
import { PanelBody, PanelFrame, PanelRow } from './Panel'

/**
 * What the agent has running in the background — as a panel.
 *
 * A background task outlives the turn whose row started it; by the time it
 * matters, that row has scrolled away. So it is kept beside the conversation
 * rather than inside it — Claude Code and Codex both reached that conclusion
 * and both keep a registry there. The first build of this put the registry
 * in a strip above the composer, where it could say a label, a clock and a
 * stop button and nothing more, and then spent a whole design note making
 * that strip distinguishable from the two beside it. What it could never
 * show was the one thing a person opens it for: what the task printed.
 *
 * A panel has the room. Each task is a card: the sentence the agent named it
 * with, the kind and the state in words, a clock, a stop while it runs — and
 * then the command under a prompt mark and the output beneath, scrollable,
 * staying there after the turn. The conversation's rail keeps its own tasks;
 * older Background tasks routes retain the standalone panel.
 *
 * The host's registry decides which tasks exist and what state they are in.
 * A linked transcript item can supply startup output the registry did not carry.
 */

const EMPTY: readonly BackgroundTask[] = []

/** The column a list of task cards stands in; the Jobs card on Activity uses the same one. */
export const TaskStack = ({ children }: { readonly children: ReactNode }) => <div className="flex flex-col gap-3">{children}</div>

/** One task's card: its row, then what it printed. */
export const TaskFrame = ({ slot, state, children }: { readonly slot: string; readonly state: string; readonly children: ReactNode }) => (
  <article data-slot={slot} data-state={state} className="flex flex-col gap-1">{children}</article>
)

/** A line about a log rather than in it, such as that only its end is shown. */
export const TaskLogNote = ({ children }: { readonly children: ReactNode }) => <Text role="meta" className="mt-2 block">{children}</Text>

/**
 * `jobs={false}` leaves plugin jobs out, for a view that lists them already:
 * Activity has the desk's Jobs card above the conversations' tasks.
 */
export const BackgroundTasksView = ({ card = false, jobs = true }: { card?: boolean; jobs?: boolean }) => {
  const store = useStore()
  const key = useSessionKey()
  const session = useActiveSession()
  const active = useRuntime()
  const snapshot = useSnapshot()
  // The conversation's own agent, not the composer's pick: the panel is about
  // what *this* conversation runs, and the two can differ while a new session
  // is being drafted for another agent.
  const runtime = snapshot.runtimes.find((entry) => entry.id === session?.runtime) ?? active
  const heldTasks = key ? (snapshot.tasks.get(key) ?? EMPTY) : EMPTY
  const registeredTasks = useMemo(() => jobs ? heldTasks : heldTasks.filter((task) => !task.job), [heldTasks, jobs])
  const tasks = useMemo(() => {
    if (!session || !registeredTasks.some(task => task.kind === 'command' && task.output === undefined)) return registeredTasks
    const byItem = new Map<string, string>()
    const byProcess = new Map<string, string>()
    for (const turn of session.turns) for (const item of turn.items) {
      if (item.type !== 'command' || !item.output) continue
      byItem.set(item.id, item.output)
      if (item.processId) byProcess.set(item.processId, item.output)
    }
    return registeredTasks.map(task => {
      if (task.kind !== 'command' || task.output !== undefined) return task
      // A recovered task may only have its process handle. Never match by
      // command text: multiple tasks can start the same command.
      const output = task.itemId ? byItem.get(task.itemId) : byProcess.get(task.id)
      return output ? { ...task, output } : task
    })
  }, [registeredTasks, session])
  const [now, setNow] = useState(() => Date.now())
  const [read, setRead] = useState<{ key: typeof key; state: 'reading' | 'loaded' | 'unsupported' | 'failed' }>({ key, state: 'reading' })
  const [readAgain, setReadAgain] = useState(0)

  const split = useMemo(() => splitTasks(tasks), [tasks])
  const { running, finished } = split
  const failed = finished.filter(task => task.state === 'failed').length
  const stopped = finished.filter(task => task.state === 'stopped' && !task.server).length
  const attention = failed > 0 || stopped > 0
  const summary = attention ? [failed ? `${failed} failed` : null, stopped ? `${stopped} stopped` : null, running.length ? `${running.length} running` : null].filter(Boolean).join(' · ') : tasksCount(split)

  // Opening the panel is the moment the held list is most likely to be out
  // of date: a job running since before this window opened has had no reason
  // to be announced, because nothing about it has changed. An agent that keeps
  // no list of its own is read too: the desk keeps its plugin jobs, and a
  // restarted desk has no other way to put them back here.
  useEffect(() => {
    let held = true
    if (!key) {
      setRead({ key, state: 'unsupported' })
      return
    }
    setRead({ key, state: 'reading' })
    void Promise.resolve(store.refreshTasks(key)).then(result => {
      if (held) setRead({ key, state: result ?? 'failed' })
    }, () => { if (held) setRead({ key, state: 'failed' }) })
    return () => { held = false }
  }, [key, store, readAgain])

  // Only tick while something is actually running — the reason an idle app
  // has no timer at all.
  useEffect(() => {
    if (running.length === 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running.length])

  const agent = runtime.presentation.name

  const clear = finished.length > 0 ? (
    <Button variant="ghost" size="xs"
      title="Forget the finished tasks. Anything still running keeps running."
      onClick={() => void store.clearTasks(key ?? undefined)}>
      Clear
    </Button>
  ) : null
  const body = <>
    {tasks.length === 0 ? (
      !session ? (
            <EmptyState
              tight
              icon={<BackgroundIcon />}
              title="No conversation"
              description="Open a conversation to see what its runtime is running in the background."
            />
      ) : !runtime.capabilities.backgroundTasks ? (
            // An agent without the concept, said plainly: an empty list would
            // suggest the work was lost, and it was never kept.
            <EmptyState
              tight
              icon={<BackgroundIcon />}
              title="Nothing to list"
              description={`${agent} keeps no list of work that outlives a turn.`}
            />
      ) : (
            <EmptyState
              tight
              icon={<BackgroundIcon />}
              title="Nothing in the background"
              description={`When ${agent} starts work that keeps going after a turn — a watcher, a long test run — it is listed here with its output.`}
            />
      )
    ) : (
          <TaskStack key={key}>
            {[...running, ...finished].map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                now={now}
                card={card}
                onStop={!isFinishedTask(task) ? () => void store.stopTask(task.id, key ?? undefined) : undefined}
              />
            ))}
          </TaskStack>
    )}
  </>
  const readState = !key || !runtime.capabilities.backgroundTasks ? 'unsupported' : read.key === key ? read.state : 'reading'
  if (card && tasks.length === 0 && (readState === 'loaded' || readState === 'unsupported')) return null
  // A state line has no edge of its own: in the card it stands on the card's row edge.
  const cardBody = tasks.length > 0 ? body : readState === 'reading' ? <ToolProse variant="note">Reading background tasks…</ToolProse>
    : <SectionBody spacing="inline"><ActionError>Background tasks could not be read. <Button variant="link" size="inline-link" onClick={() => setReadAgain(value => value + 1)}>Try again</Button></ActionError></SectionBody>
  return card ? <ToolSection label="Background tasks" fold defaultOpen={running.length > 0 || tasks.length === 0 || attention} value={tasks.length > 0 ? attention ? <Chip tone="warning" title={attentionTitle(finished)}>{summary}</Chip> : summary : readState === 'reading' ? 'Reading…' : 'Read failed'} action={clear}>{cardBody}</ToolSection>
    : <PanelFrame testId="background-tasks-panel"><ToolBodyControls>
      <Text role="meta" truncate className="min-w-0 flex-1">{tasks.length > 0 ? tasksCount(split) : 'Background tasks'}</Text>{clear}
    </ToolBodyControls><PanelBody>{body}</PanelBody></PanelFrame>
}

/** The mark that says how a task is going: turning, done, or news. */
const StateMark = ({ task }: { task: BackgroundTask }) => {
  if (!isFinishedTask(task)) return <Spinner size="sm" tone="success" aria-hidden />
  // Done is the row's own quiet ink; the inspector row's mark slot owns it.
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

/**
 * One task: what it was called, how it is going, what it ran, what it said.
 *
 * The inspector's row, then the command plate the transcript draws for a
 * command and what it printed — the same object in the same two parts it has
 * in a turn, so a task that outlived its turn reads as that turn's command.
 *
 * The plate draws only when there is something to put in it — a command, or
 * output — so a task the runtime knows only by name is a row and nothing
 * else, rather than a row over an empty box. What is known about output that
 * has not arrived is said in the plate, a step quieter than output.
 */
const TaskCard = ({
  task,
  now,
  onStop,
  card = false,
}: {
  task: BackgroundTask
  now: number
  onStop?: () => void
  /** In a Details card, the plate takes the card's row edge, as its rows do. */
  card?: boolean
}) => {
  const key = useSessionKey()
  // Once requested, keep the control even if the finished job never wrote a log.
  const [logOpen, setLogOpen] = useState<boolean | null>(null)
  const url = namedServerUrl(task)
  if (task.server) task = { ...task, label: sanitizeText(task.server.name), command: sanitizeText(task.command ?? ''), output: sanitizeText(task.output ?? '') }
  // A plugin's job: every word in it is the plugin's, and is read as such.
  if (task.job) task = { ...task, label: sanitizeText(task.label), ...(task.output !== undefined ? { output: sanitizeText(task.output) } : {}) }
  const elapsed = taskElapsed(task, now)
  const done = isFinishedTask(task)
  const meta = [taskKindWord(task), taskStateWord(task), task.job && !done ? jobPercent(task.job.progress) : '', elapsed].filter(Boolean).join(' · ')
  const hasBlock = Boolean(task.command) || task.output !== undefined || (!done && !task.job) || (!done && task.job?.state === 'running')
  const showLog = task.job && (hasBlock || logOpen !== null)
  const canStop = onStop && task.stoppable
  const noOutput = task.output === undefined || (task.job && task.output === '')

  const plate = (task.job ? logOpen === true : hasBlock) ? (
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
            : task.outputMissing
              ? 'Its output was never found.'
              : 'Fetching what it printed…'}
        </Text>
      )}
      {task.outputTruncated && <TaskLogNote>Showing the end of a longer log.</TaskLogNote>}
    </CodeBlock>
  ) : null

  return (
    <TaskFrame slot="task-card" state={task.state}>
      <PanelRow
        mark={<StateMark task={task} />}
        wrapTitle
        title={<Text role="row" title={task.server ? task.command : task.label} {...(done ? { ink: 'secondary' as const } : {})}>{task.label}</Text>}
        chip={task.server ? <Text role="meta" numeric>{meta}</Text> : undefined}
        sub={url && key ? <ServerAddress owner={key} url={url} /> : task.job ? jobSub(task.job, done) : undefined}
        {...(task.job ? { ask: jobReason(task.job, done, task.summary), askLines: 'all' as const } : {})}
        meta={task.server ? undefined : meta}
        tooltip={task.server ? task.command : taskTooltip(task)}
        trail={showLog || canStop ? <>
          {showLog && <Button variant="ghost" size="xs" aria-label={`Log for ${task.label}`} aria-expanded={logOpen === true}
            title={logOpen ? 'Hide the job log' : 'Show the job log'} onClick={() => setLogOpen(open => !open)}>Log</Button>}
          {canStop && (
            <Button
              variant="destructive"
              size="xs"
              aria-label={`Stop ${task.label}`}
              title="Stop this task"
              onClick={onStop}
            >
              <StopIcon size={11} />
            </Button>
          )}
        </> : undefined}
      />
      {plate && (card ? <SectionBody spacing="inline">{plate}</SectionBody> : plate)}
    </TaskFrame>
  )
}

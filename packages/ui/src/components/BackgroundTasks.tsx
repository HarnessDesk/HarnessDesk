import { ToolBodyControls, ToolProse } from '../design'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { isFinishedTask, type BackgroundTask } from '@harnessdesk/protocol'

import { conversationServers, namedServerUrl } from '../lib/conversation-servers'
import { ActionError, Button, Chip, EmptyState, SectionBody, Text, ToolRow, ToolSection } from '../design'
import { attentionTitle, jobPercent, jobReason, jobSub, needsAttention, splitTasks, taskElapsed, taskKindWord, tasksCount, taskStateWord, taskTooltip } from '../lib/tasks'
import { useActiveSession, useRuntime, useSessionKey, useSnapshot, useStore } from '../state/context'
import { ServerAddress } from './ConversationServers'
import { BackgroundIcon, CheckIcon } from './Icons'
import { PanelBody, PanelFrame, PanelRow } from './Panel'
import { shownTask, StopTask, taskHasLog, TaskLog, TaskMark, TaskRow } from './TaskRow'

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

/**
 * `jobs={false}` leaves plugin jobs out, for a view that lists them already:
 * Activity has the desk's Jobs card above the conversations' tasks. In the same
 * way `servers={false}` leaves out what the rail's Servers card lists, so one
 * running server is never two rows of the same rail.
 */
export const BackgroundTasksView = ({ card = false, jobs = true, servers = true }: { card?: boolean; jobs?: boolean; servers?: boolean }) => {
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
  const keepsTasks = runtime.capabilities.backgroundTasks === true
  const registeredTasks = useMemo(() => {
    const kept = jobs ? heldTasks : heldTasks.filter((task) => !task.job)
    if (servers) return kept
    // Asked the way the Servers card asks: what it does not list stays here.
    const listed = new Set(conversationServers(kept.filter((task) => keepsTasks || task.server)).map(({ task }) => task.id))
    return kept.filter((task) => !listed.has(task.id))
  }, [heldTasks, jobs, servers, keepsTasks])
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
  const stopped = finished.filter(needsAttention).length - failed
  const attention = failed > 0 || stopped > 0
  const news = [failed ? `${failed} failed` : null, stopped ? `${stopped} stopped` : null].filter(Boolean).join(' · ')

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
    ) : card ? <TaskRows key={key} running={running} finished={finished} now={now} onStop={(task) => void store.stopTask(task.id, key ?? undefined)} /> : (
          <TaskStack key={key}>
            {[...running, ...finished].map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                now={now}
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
  return card ? <ToolSection label="Background tasks" fold defaultOpen={running.length > 0 || tasks.length === 0 || attention} value={tasks.length > 0 ? attention ? <Chip tone="warning" title={attentionTitle(finished)}>{news}</Chip> : tasks.length : readState === 'reading' ? 'Reading…' : 'Read failed'}
    {...(tasks.length > 0 && !attention ? { valueTitle: tasksCount(split) } : {})} action={clear}>{cardBody}</ToolSection>
    : <PanelFrame testId="background-tasks-panel"><ToolBodyControls>
      <Text role="meta" truncate className="min-w-0 flex-1">{tasks.length > 0 ? tasksCount(split) : 'Background tasks'}</Text>{clear}
    </ToolBodyControls><PanelBody>{body}</PanelBody></PanelFrame>
}

/** Fewer finished tasks than this are their own rows; a fold for one would hide a row behind a row. */
const FOLD_FINISHED_FROM = 2

/**
 * The rail card's rows: what runs, then what went wrong, then the rest behind
 * one line. A long conversation finishes dozens of tasks, and none of them is
 * worth a row each beside the one still running; a failure is, so it is never
 * counted away.
 */
const TaskRows = ({ running, finished, now, onStop }: {
  running: readonly BackgroundTask[]
  finished: readonly BackgroundTask[]
  now: number
  onStop: (task: BackgroundTask) => void
}) => {
  const key = useSessionKey()
  const news = finished.filter(needsAttention), over = finished.filter((task) => !needsAttention(task))
  const reserveStop = running.some((task) => task.stoppable)
  const row = (task: BackgroundTask) => {
    const url = namedServerUrl(task)
    return <TaskRow key={task.id} task={task} now={now} reserveStop={reserveStop} onStop={() => onStop(task)}
      detail={url && key ? <ServerAddress owner={key} url={url} short /> : undefined} />
  }
  return <>
    {running.map(row)}
    {news.map(row)}
    {over.length < FOLD_FINISHED_FROM ? over.map(row)
      : <ToolRow mark={<CheckIcon size={13} />} name={`${over.length} finished`} quiet foldLabel={`${over.length} finished tasks`} reserveAction={reserveStop} nest>{over.map(row)}</ToolRow>}
  </>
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
  task: given,
  now,
  onStop,
}: {
  task: BackgroundTask
  now: number
  onStop?: () => void
}) => {
  const key = useSessionKey()
  // Once requested, keep the control even if the finished job never wrote a log.
  const [logOpen, setLogOpen] = useState<boolean | null>(null)
  const url = namedServerUrl(given), task = shownTask(given)
  const elapsed = taskElapsed(task, now)
  const done = isFinishedTask(task)
  const meta = [taskKindWord(task), taskStateWord(task), task.job && !done ? jobPercent(task.job.progress) : '', elapsed].filter(Boolean).join(' · ')
  const hasBlock = taskHasLog(task)
  const showLog = task.job && (hasBlock || logOpen !== null)
  const canStop = onStop && task.stoppable

  const plate = (task.job ? logOpen === true : hasBlock) ? <TaskLog task={task} /> : null

  return (
    <TaskFrame slot="task-card" state={task.state}>
      <PanelRow
        mark={<TaskMark task={task} />}
        wrapTitle
        title={<Text role="row" title={task.server ? task.command : task.label} {...(done ? { ink: 'secondary' as const } : {})}>{task.label}</Text>}
        sub={url && key ? <ServerAddress owner={key} url={url} /> : task.job ? jobSub(task.job, done) : undefined}
        {...(task.job ? { ask: jobReason(task.job, done, task.summary), askLines: 'all' as const } : {})}
        meta={meta}
        tooltip={task.server ? task.command : taskTooltip(task)}
        trail={showLog || canStop ? <>
          {showLog && <Button variant="ghost" size="xs" aria-label={`Log for ${task.label}`} aria-expanded={logOpen === true}
            title={logOpen ? 'Hide the job log' : 'Show the job log'} onClick={() => setLogOpen(open => !open)}>Log</Button>}
          {canStop && (
            <StopTask name={task.label} onStop={onStop} />
          )}
        </> : undefined}
      />
      {plate}
    </TaskFrame>
  )
}

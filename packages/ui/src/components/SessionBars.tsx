import { Button, ChangeStats, Chip, ChipLook, CodeText, ComposerStrip, FileState, StripRow, StripRows, Popover, MenuNote, Spinner, Text, type Tone } from '../design'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'

import { allItems, currentTurn, unwrapGitCommand, type FileChangeItem, type Session } from '@harnessdesk/protocol'

import { taskElapsed } from '../lib/tasks'
import { elapsedSince } from '../lib/clock'
import { namedServerUrl } from '../lib/conversation-servers'
import { sanitizeText } from '../lib/sanitize'
import { stripsCommand, totalsByFile, type FileTotal } from '../lib/turn-view'
import { useActiveSession, useSessionKey, useSnapshot, useStore } from '../state/context'
import { ServerAddress } from './ConversationServers'
import { CrossIcon, DiffIcon, GoalIcon } from './Icons'
import styles from './SessionBars.module.css'

/**
 * The ambient state around a conversation: the standing goal, work still
 * running, and what the last turn produced. Context pressure is the ring in
 * the composer (`ContextUsage`).
 *
 * All of it is derived from the session rather than tracked separately, so it
 * cannot drift from the transcript it describes.
 */

const STATUS_LABEL: Record<string, string> = {
  active: 'in progress',
  paused: 'paused',
  blocked: 'blocked',
  usageLimited: 'usage limit',
  budgetLimited: 'budget spent',
  complete: 'done',
}

const GOAL_TONE: Record<string, Tone> = {
  active: 'brand',
  paused: 'neutral',
  blocked: 'danger',
  usageLimited: 'danger',
  budgetLimited: 'danger',
  complete: 'success',
}

export const GoalBudgetDetail = createContext(false)

export const GoalBar = () => {
  const compactBudget = useContext(GoalBudgetDetail)
  const store = useStore()
  const session = useActiveSession()
  const goal = session?.goal
  if (!goal) return null

  const budget =
    goal.tokenBudget && goal.tokenBudget > 0
      ? `${Math.round((goal.tokensUsed / goal.tokenBudget) * 100)}% of budget`
      : `${goal.tokensUsed.toLocaleString()} tokens`

  const state = <ChipLook.Provider value="quiet"><Chip tone={compactBudget && goal.status === 'active' ? 'neutral' : GOAL_TONE[goal.status] ?? 'neutral'}>
    {STATUS_LABEL[goal.status] ?? goal.status}
  </Chip></ChipLook.Provider>
  return <ComposerStrip data-slot="conversation-goal" mark={<Text role="meta" tone="brand" className="flex"><GoalIcon size={14} /></Text>} name={goal.objective}>
    {compactBudget
      ? <Popover title="Goal budget" drop="up" align="right" label={state}>{() => <MenuNote>{budget}</MenuNote>}</Popover>
      : <><Text role="muted" ink="muted" numeric>{budget}</Text>{state}</>}
    <Button
      type="button"
      variant="muted" size="icon-xs"
      aria-label="Clear goal"
      title="Clear this goal"
      onClick={() => void store.setGoal(null)}
    >
      <CrossIcon />
    </Button>
  </ComposerStrip>
}

const elapsed = (since: number | undefined, now: number): string => {
  const span = elapsedSince(since, now)
  if (span === null) return ''
  const seconds = Math.round(span / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/**
 * Commands still running in the live turn.
 *
 * Derived from in-flight command items rather than tracked, so it cannot
 * disagree with the transcript it describes. This is *not* the background-task
 * panel and deliberately overlaps with none of it: these commands belong to
 * the turn and are gone when it ends, where a background task is precisely the
 * work that is not. A command that has become a background task — the runtime
 * says so by pointing a task at its item — is left to that panel, which can
 * stop it and knows when it really ended.
 *
 * One line over the box, like everything that stands there: how many run, the
 * first of them and for how long. Several open under it on a press.
 */
export const JobsBar = () => {
  const store = useStore()
  const session = useActiveSession()
  const key = useSessionKey()
  const snapshot = useSnapshot()
  const [now, setNow] = useState(() => Date.now())
  /** The chat whose lines the person opened: another chat's rest. */
  const [openIn, setOpenIn] = useState<string | null>(null)
  const open = openIn !== null && openIn === key

  const turnLive = Boolean(session && currentTurn(session)?.status === 'inProgress')
  /* After the turn, what it left running. Stop in the composer still answers
     for this work, and with nothing here a turn that had finished read as one
     still going: "is it done or not?" was a newcomer's first question. Only
     while no turn runs, so this never doubles the turn's own narration. */
  const lingering = useMemo(() => turnLive || !key
    ? []
    : (snapshot.tasks.get(key) ?? []).filter((task) => task.state === 'running'), [key, snapshot.tasks, turnLive])

  const tasks = key ? snapshot.tasks.get(key) : undefined
  const running = useMemo(() => {
    const turn = session ? currentTurn(session) : undefined
    if (!turn || turn.status !== 'inProgress') return []
    return turn.items.filter(
      (item): item is Extract<typeof item, { type: 'command' }> => stripsCommand(item, tasks),
    )
  }, [tasks, session])

  // One that waits for the person does not run: its step in the chat and its request say so.
  // A command is held by whichever question names its item. An ACP agent asks
  // through a generic permission request that points at its tool call, so
  // only a command-shaped request can fall back to matching the command text.
  const waiting = running.filter(item => snapshot.approvals.some(({ key: owner, approval }) => owner === key
    && !(approval.type === 'command' && approval.kind === 'stdin')
    && (approval.itemId ? approval.itemId === item.id : approval.type === 'command' && approval.command === item.command)))
  const executing = running.filter(item => !waiting.includes(item))

  // Only tick while something is actually running.
  useEffect(() => {
    if (executing.length === 0 && lingering.length === 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [executing.length, lingering.length])

  const fold = (count: number, what: string) => count > 1
    ? { open, show: `Show the ${count} ${what}`, hide: `Hide the ${what}`, onToggle: () => setOpenIn(open ? null : key) } : undefined

  if (running.length === 0 && lingering.length > 0 && key) {
    const said = lingering.map((task) => {
      const label = sanitizeText(task.server?.name ?? task.command ?? task.label), url = task.server && namedServerUrl(task)
      return {
        id: task.id, label, server: Boolean(task.server),
        words: url ? <ServerAddress owner={key} url={url} short /> : undefined,
        time: <Text role="muted" ink="muted" numeric>{taskElapsed(task, now)}</Text>,
        stop: task.stoppable && <Button variant="ghost" size="xs" aria-label={`Stop ${label}`} onClick={() => { void store.stopTask(task.id, key) }}>Stop</Button>,
      }
    })
    const [first] = said, several = said.length > 1
    // The turn is over and this is not: one word says so, and the spinner beside it.
    return <ComposerStrip data-slot="conversation-jobs" title={`The turn has finished. ${several ? 'These are' : 'This is'} still running.`} mark={<Spinner size="sm" aria-hidden />}
      name={several ? `${said.length} still running` : first!.server ? first!.label : 'Still running'}
      words={several ? said.map(one => one.label).join(', ') : first!.server ? first!.words ?? '' : first!.label}
      fold={fold(said.length, 'running tasks')}
      rows={<StripRows label="Still running">{said.map(one => <StripRow key={one.id} name={one.label} words={one.words}>{one.time}{one.stop}</StripRow>)}</StripRows>}>
      {!several && <>{first!.time}{first!.stop}</>}
    </ComposerStrip>
  }

  if (executing.length === 0) return null

  const [first] = executing
  return <ComposerStrip data-slot="conversation-jobs" mark={<Spinner size="sm" aria-hidden />}
    name={`${executing.length} running`} words={unwrapGitCommand(first!.command)}
    fold={fold(executing.length, 'running commands')}
    rows={<StripRows label="Running in this turn">{executing.map(item => <StripRow key={item.id} name={<CodeText>{unwrapGitCommand(item.command)}</CodeText>} title={unwrapGitCommand(item.command)}>
      <Text role="muted" ink="muted" numeric>{elapsed(item.startedAt, now)}</Text>
    </StripRow>)}</StripRows>}>
    <Text role="muted" ink="muted" numeric>{elapsed(first!.startedAt, now)}</Text>
  </ComposerStrip>
}

/**
 * Files the session produced: every file-change item's changes, totalled per
 * file by the turn card's own rule (`totalsByFile`). Each change is counted as
 * the file view draws it, an added file's content all added lines and a `++`
 * inside a hunk a line like any other (#155); and a scratch file made and
 * removed in the session is left out, as the turn card leaves it out (review
 * of #236, round 1).
 */
export const deliverablesOf = (session: Session | null): FileTotal[] =>
  session
    ? totalsByFile(
        allItems(session).flatMap((item) => (item.type === 'fileChange' ? (item as FileChangeItem).changes : [])),
      )
    : []

/** `deliverablesOf`, kept while the session is the same one. */
export const useDeliverables = (session: Session | null) => useMemo(() => deliverablesOf(session), [session])

export const Deliverables = () => {
  const store = useStore()
  const snapshot = useSnapshot()
  const session = useActiveSession()
  const files = useDeliverables(session)

  if (files.length === 0) return null

  const root = session?.cwd
  const relative = (path: string): string => {
    if (!root) return path
    const prefix = root.endsWith('/') ? root : `${root}/`
    return path.startsWith(prefix) ? path.slice(prefix.length) : path
  }

  return (
    <Text as="div" role="meta" className={styles.deliverables}>
      <DiffIcon size={12} />
      {files.length} file{files.length === 1 ? '' : 's'} changed
      {files.slice(0, 8).map((file) => (
        <Button
          key={file.path}
          type="button"
          variant="row" size="row" className={styles.deliverable}
          title={file.path}
          onClick={() => {
            if (snapshot.detailsTab !== 'changes') store.setDetailsTab('changes')
          }}
        >
          <FileState state={file.kind === 'add' ? 'added' : file.kind === 'delete' ? 'deleted' : 'modified'} />
          {relative(file.path).split('/').pop()}
          <ChangeStats added={file.added} removed={file.removed} />
        </Button>
      ))}
      {files.length > 8 && <span>and {files.length - 8} more</span>}
    </Text>
  )
}

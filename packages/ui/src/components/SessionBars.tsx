import { Alert, Button, ChangeStats, Chip, CodeText, FileState, InlineParts, PaneColumn, PanelRow, Popover, MenuNote, Spinner, Text, type Tone } from '../design'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'

import { allItems, currentTurn, unwrapGitCommand, type FileChangeItem, type Session } from '@harnessdesk/protocol'

import { taskElapsed } from '../lib/tasks'
import { elapsedSince } from '../lib/clock'
import { namedServerUrl } from '../lib/conversation-servers'
import { sanitizeText } from '../lib/sanitize'
import { stripsCommand, totalsByFile, type FileTotal } from '../lib/turn-view'
import { useActiveSession, useSessionKey, useSnapshot, useStore } from '../state/context'
import { ServerAddress } from './ConversationServers'
import { CrossIcon, DiffIcon, GoalIcon, TerminalIcon } from './Icons'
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

  const state = <Chip tone={compactBudget && goal.status === 'active' ? 'neutral' : GOAL_TONE[goal.status] ?? 'neutral'}>
    {STATUS_LABEL[goal.status] ?? goal.status}
  </Chip>
  return (
    <Alert tone="neutral" className={styles.goal}>
      <InlineParts className="w-full">
        <Text role="meta" tone="brand" className="flex">
          <GoalIcon size={14} />
        </Text>
        <Text role="row" className={styles.goalText} title={goal.objective}>
          {goal.objective}
        </Text>
        {compactBudget
          ? <Popover title="Goal budget" drop="up" align="right" label={state}>{() => <MenuNote>{budget}</MenuNote>}</Popover>
          : <><Text role="meta" numeric className={styles.goalBudget}>{budget}</Text>{state}</>}
        <InlineParts className={styles.goalClear}><Button
          type="button"
          variant="ghost" size="icon-xs" edge="end" edgeGlyph={11}
          aria-label="Clear goal"
          title="Clear this goal"
          onClick={() => void store.setGoal(null)}
        >
          <CrossIcon size={11} />
        </Button></InlineParts>
      </InlineParts>
    </Alert>
  )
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
 * That distinction has to be visible, not just true. The two panels below it
 * are cards with a headline and controls, because their contents are yours to
 * act on and outlast the turn; this is bare text with neither, because it is
 * narration of the turn happening right now and will be gone without you
 * touching it. Its own headline says which of the three it is.
 */
export const JobsBar = () => {
  const store = useStore()
  const session = useActiveSession()
  const key = useSessionKey()
  const snapshot = useSnapshot()
  const [now, setNow] = useState(() => Date.now())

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

  if (running.length === 0 && lingering.length > 0 && key) {
    return (
      <PaneColumn inset="jobs" className={styles.jobs}>
        <Text as="div" role="meta">Turn finished · {lingering.length === 1 ? 'this is' : 'these are'} still running</Text>
        {lingering.map((task) => {
          const label = sanitizeText(task.server?.name ?? task.command ?? task.label)
          const stop = task.stoppable && <Button variant={task.server ? "destructive" : "ghost"} size="xs" aria-label={`Stop ${label}`} onClick={() => { void store.stopTask(task.id, key) }}>Stop</Button>
          const duration = <Text role="meta" numeric className={styles.jobElapsed}>{taskElapsed(task, now)}</Text>
          if (task.server) {
            const url = namedServerUrl(task)
            return <PanelRow
              key={task.id}
              mark={<TerminalIcon size={12} />}
              title={<Text role="row" truncate>{label}</Text>}
              tooltip={sanitizeText(task.command ?? label)}
              ask={url && <ServerAddress owner={key} url={url} />}
              askLines="all"
              chip={duration}
              trail={stop}
            />
          }
          return (
            <div key={task.id} className={styles.job}>
              <Text role="meta" className={styles.jobIcon}><TerminalIcon size={12} /></Text>
              <Text role="meta" className={styles.jobCommand} title={label}><CodeText>{label}</CodeText></Text>
              {duration}
              {stop}
            </div>
          )
        })}
      </PaneColumn>
    )
  }

  if (running.length === 0) return null

  return (
    // `PaneColumn`'s own inset, one of the four screens that shared this
    // shape with no owner before it — this strip's own value nested inside
    // the transcript's already-inset bars.
    <PaneColumn inset="jobs" className={styles.jobs}>
      {waiting.length > 0 && <Text as="div" role="meta">{waiting.length} {waiting.length === 1 ? 'command' : 'commands'} waiting for approval in this turn</Text>}
      {executing.length > 0 && <Text as="div" role="meta">{executing.length} {executing.length === 1 ? 'command' : 'commands'} running in this turn</Text>}
      {running.map((item) => (
        <div key={item.id} className={styles.job}>
          {!waiting.includes(item) && <Spinner size="sm" tone="brand" aria-hidden />}
          <Text role="meta" className={styles.jobIcon}><TerminalIcon size={12} /></Text>
          <Text role="meta" className={styles.jobCommand} title={unwrapGitCommand(item.command)}>
            <CodeText>{unwrapGitCommand(item.command)}</CodeText>
          </Text>
          <Text role="meta" numeric className={styles.jobElapsed}>{waiting.includes(item) ? 'Waiting for approval' : elapsed(item.startedAt, now)}</Text>
        </div>
      ))}
    </PaneColumn>
  )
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

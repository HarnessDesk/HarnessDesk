import { useEffect, useState } from 'react'
import { splitSessionKey, type SessionKey } from '@harnessdesk/protocol'
import { usePane, useSnapshot, useStore, PaneProvider } from '../state/context'
import { FixedPanelBody, NativeSelect, SummaryList, SummaryItem, Text, ToolBody, ToolBodyControls, ToolBodySections, ToolSection, ToolProse, ToolFooterSuppressed, Tabs, TabsList, TabsTrigger } from '../design'
import { ChangesView, TrajectoryCard } from './Details'
import { BackgroundTasksView } from './BackgroundTasks'
import { PluginJobsView } from './PluginJobs'
import { GitPane } from './GitPane'
import { MountProvider, useMount } from '../panels/mount'
import { changesRoot } from '../state/layout'
import { countChanges, DiffFilesView, DiffView, splitByFile, type FileDiff } from '../editor'
import { shortSha } from '../lib/evidence'
import { teamSeats, hasConversation } from '../lib/team-seats'
import { goalRunOf } from '../lib/goal-run'
import { takeTaskChange, useChangesReveal, useTaskChange, type TaskChange } from '../lib/changes-reveal'
import { firstCheckout, recordedTeamRange, separateCheckouts, teamChangesUnavailable, teamCheckouts } from '../lib/team-changes'
import { sanitizeText } from '../lib/sanitize'

/** The range a Flow recorded for its Team, read whole. */
const TeamChanges = ({ range: { root, branch, from, to } }: { range: NonNullable<ReturnType<typeof recordedTeamRange>> }) => {
  const store = useStore()
  const key = JSON.stringify([root, from, to])
  const [range, setRange] = useState<{ key: string; diff: string | null; problem: string | null } | null>(null)
  useEffect(() => {
    let live = true
    void store.readWorkDiff(root, from, to).then(
      value => { if (live) setRange({ key, diff: value.diff, problem: null }) },
      () => { if (live) setRange({ key, diff: null, problem: 'The Team branch diff could not be read.' }) },
    )
    return () => { live = false }
  }, [store, key, root, from, to])
  const shown = range?.key === key ? range : null
  return <ToolBody><ToolSection label="Changes" hideHeading>
    {shown?.problem ? <ToolProse>{shown.problem}</ToolProse>
      : shown?.diff == null ? <ToolProse variant="note">Reading the branch diff…</ToolProse>
      : <><SummaryList surface="panel"><SummaryItem label="Branch" kind="path">{sanitizeText(branch)}</SummaryItem>
          <SummaryItem label="From" kind="path">{sanitizeText(from)}</SummaryItem>
          <SummaryItem label="To" kind="path">{sanitizeText(to)}</SummaryItem></SummaryList>
        <DiffView diff={shown.diff} /></>}
  </ToolSection></ToolBody>
}

type TaskPatch = { readonly name: string | null; readonly files: readonly FileDiff[] }

/**
 * One task's commits: the ones its card's figures count, each under its own
 * name. A record from before those were kept has only the range they lie in,
 * where a merge can have brought others, and then the figures are said beside it.
 */
const TaskChanges = ({ change }: { change: TaskChange }) => {
  const store = useStore()
  const [read, setRead] = useState<{ of: TaskChange; patches: readonly TaskPatch[] | null } | null>(null)
  useEffect(() => {
    let live = true
    const { folders, commits, from, to } = change
    const readIn = async (root: string): Promise<readonly TaskPatch[]> => commits
      ? (await store.transport.request('git/commitPatches', { root, shas: commits })).commits
        .map(one => ({ name: `${shortSha(one.sha)} ${sanitizeText(one.subject)}`, files: splitByFile(one.diff).filter(file => file.path) }))
      : [{ name: null, files: splitByFile((await store.readWorkDiff(root, from, to)).diff).filter(file => file.path) }]
    void (async () => {
      // A checkout that is gone leaves its commits in the project's repository.
      for (const root of folders) {
        const patches = await readIn(root).catch(() => null)
        if (patches) return patches
      }
      return null
    })().then(patches => { if (live) setRead({ of: change, patches }) })
    return () => { live = false }
  }, [store, change])
  const shown = read?.of === change ? read : null
  if (!shown?.patches) return <ToolBody><ToolSection label="Changes" hideHeading>{shown
    ? <ToolProse>This task’s commits could not be read.</ToolProse>
    : <ToolProse variant="note">Reading this task’s commits…</ToolProse>}</ToolSection></ToolBody>
  const { counted } = change
  // Fewer lines can be the card's own commits touching one twice, and more a file moved on the way, so neither proves another's.
  const lines = shown.patches.flatMap(one => one.files.map(file => countChanges(file.diff)))
  const same = shown.patches.flatMap(one => one.files).length === counted.files &&
    lines.reduce((sum, one) => sum + one.added, 0) === counted.added && lines.reduce((sum, one) => sum + one.removed, 0) === counted.removed
  return <ToolBody><ToolBodySections>
    <ToolSection label="Changes" hideHeading>
      <SummaryList surface="panel">
        <SummaryItem label="Task">{sanitizeText(change.title)}</SummaryItem>
        {change.branch && <SummaryItem label="Branch" kind="path">{sanitizeText(change.branch)}</SummaryItem>}
        {!change.commits && <><SummaryItem label="From" kind="path">{sanitizeText(change.from)}</SummaryItem>
          <SummaryItem label="To" kind="path">{sanitizeText(change.to)}</SummaryItem></>}
      </SummaryList>
      {!change.commits && !same && <ToolProse>{`Other commits may be among them: the card counts +${counted.added} −${counted.removed} in ${counted.files} ${counted.files === 1 ? 'file' : 'files'}.`}</ToolProse>}
      {shown.patches.filter(one => one.name === null).map(one => <DiffFilesView key="range" files={one.files} />)}
    </ToolSection>
    {shown.patches.flatMap((one, at) => one.name === null ? [] : [<ToolSection key={at} label={one.name} wrapLabel><DiffFilesView files={one.files} /></ToolSection>])}
  </ToolBodySections></ToolBody>
}

/**
 * Puts a member's conversation in this window when it is not there yet: its
 * changes are read from its own folder, and without it Changes would fall back
 * to the project's. It is opened to be read, as a Team opens a member's column:
 * nothing comes up over the Team.
 */
const useMemberConversation = (key: SessionKey | null): 'ready' | 'reading' | 'failed' => {
  const store = useStore(), snapshot = useSnapshot()
  const here = key !== null && snapshot.sessions.has(key), online = snapshot.status === 'open'
  const [failed, setFailed] = useState<SessionKey | null>(null)
  useEffect(() => {
    if (!key || here || !online) return
    let live = true
    setFailed(null)
    const { runtime, id } = splitSessionKey(key)
    void store.openSession(id, { runtime, reveal: false, shown: true, browsing: true }).catch(() => false)
      .then(() => { if (live && !store.getSnapshot().sessions.has(key)) setFailed(key) })
    return () => { live = false }
  }, [store, key, here, online])
  return key === null || here ? 'ready' : failed === key ? 'failed' : 'reading'
}

export const WorkChangesView = () => {
  const pane = usePane(), mount = useMount(), snapshot = useSnapshot()
  const [view, setView] = useState('changes')
  const [turnReveal, setTurnReveal] = useState(0)
  const [picked, setPicked] = useState<{ room: string; key: SessionKey } | null>(null)
  const [task, setTask] = useState<TaskChange | null>(null)
  const key = pane?.sessionKey
  // History can pin its own folder. Otherwise a Team owns review requests
  // from any of its conversations, even the tiles that are not focused.
  const pinned = changesRoot(mount?.view)
  const roomView = pinned === undefined && pane?.view.kind === 'room' ? pane.view : null
  const room = roomView?.room ?? null
  const at = roomView?.chatMember ?? null
  const goal = room ? snapshot.goals.get(room) : undefined
  const seats = room ? new Set(teamSeats(goal, snapshot.teams.get(room), goalRunOf(room, goal, snapshot.flowExecutions))
    .filter(hasConversation).map(seat => seat.key)) : undefined
  /* A Flow's recorded range is the Team's Changes, and a member's own is beside it once its Review asked for it.
     Without one the Changes are a member's: the one the person looks at, and on the Team's own pages the one chosen. */
  const range = room ? recordedTeamRange(snapshot, room) : null
  // Another page is another thing looked at: what was chosen or opened on the one before gives way to it, and is not
  // waiting there on the way back.
  const page = JSON.stringify([room, at])
  const [seenPage, setSeenPage] = useState(page)
  if (page !== seenPage) {
    setSeenPage(page)
    if (!range) setPicked(null)
    setTask(null)
    if (view === 'task') setView('changes')
  }
  // A turn's Review lands on Changes even when this tool was left on History.
  const review = useChangesReveal(room ? null : key, seats)
  useEffect(() => {
    if (!review) return
    setView('changes')
    if (room) setPicked({ room, key: review.key })
  }, [review, room])
  const asked = useTaskChange(room)
  useEffect(() => {
    if (!asked) return
    takeTaskChange(asked)
    setTask(asked)
    setView('task')
  }, [asked])
  const checkouts = room && !range ? teamCheckouts(snapshot, room) : []
  const choice = review?.key ?? (picked?.room === room && picked && seats?.has(picked.key) ? picked.key : null)
  const looked = at && checkouts.some(one => one.key === at) ? at : null
  const seat = !room ? null : range ? choice : choice ?? looked ?? firstCheckout(snapshot, room, checkouts)?.key ?? null
  const member = useMemberConversation(seat)
  useEffect(() => {
    // An existing tool may still be showing History or a filtered file list.
    // A newly opened tool already starts on the unfiltered Changes view.
    const reveal = (event: Event) => {
      if (!key || (event as CustomEvent<SessionKey>).detail !== key) return
      setView('changes')
      setTurnReveal(sequence => sequence + 1)
    }
    window.addEventListener('harnessdesk:latest-turn-changes', reveal)
    return () => window.removeEventListener('harnessdesk:latest-turn-changes', reveal)
  }, [key])
  const root = pinned ?? (room ? (range ? null : checkouts.find(one => one.key === seat)?.folder) ?? goal?.goal.root ?? null
    : (pane?.sessionKey ? snapshot.sessions.get(pane.sessionKey)?.cwd : null) ?? snapshot.workspace?.path ?? null)
  const changes = <ToolBody><ToolBodySections><ToolSection label="Changes" hideHeading><ChangesView turnReveal={turnReveal} /></ToolSection></ToolBodySections></ToolBody>
  const taskShown = task && task.room === room ? task : null
  const shownView = review ? 'changes' : (view === 'team' && !(seat && range)) || (view === 'task' && !taskShown) ? 'changes' : view
  return <FixedPanelBody>
    <ToolBodyControls><Tabs value={shownView} onValueChange={value => setView(value ?? 'changes')}><TabsList aria-label="Changes view">
      <TabsTrigger value="changes">{seat && range ? 'Seat changes' : 'Changes'}</TabsTrigger>
      {seat && range && <TabsTrigger value="team">Team changes</TabsTrigger>}
      {taskShown && <TabsTrigger value="task" title={taskShown.title}>{`Task #${taskShown.task}`}</TabsTrigger>}
      <TabsTrigger value="history" disabled={!root}>History</TabsTrigger>
    </TabsList></Tabs>
    {room && seat && shownView !== 'task' && separateCheckouts(checkouts) && <NativeSelect controlSize="compact" aria-label="Whose changes" value={seat}
      onChange={event => setPicked({ room, key: event.target.value as SessionKey })}>
      {checkouts.map(one => <option key={one.key} value={one.key}>{sanitizeText(one.branch ? `${one.name} · ${one.branch}` : one.name)}</option>)}
    </NativeSelect>}
    </ToolBodyControls>
    {shownView === 'history' && root ? <MountProvider scope={{ area: mount?.area ?? 'right', id: mount?.id ?? pane?.paneId ?? 'changes-history', view: { kind: 'git', root }, fixed: true }}><GitPane owner={seat} /></MountProvider>
      : shownView === 'task' && taskShown ? <TaskChanges change={taskShown} />
      : seat && shownView === 'changes' ? member !== 'ready'
        ? <ToolBody><ToolSection label="Changes" hideHeading>{member === 'failed'
          ? <ToolProse>This member’s conversation could not be opened, so its changes cannot be shown.</ToolProse>
          : <ToolProse variant="note">Opening this member’s conversation…</ToolProse>}</ToolSection></ToolBody>
        : <PaneProvider key={seat} scope={{ ...pane, paneId: `${pane?.paneId ?? 'team-room'}:${seat}`, view: { kind: 'conversation', session: seat }, sessionKey: seat }}>{changes}</PaneProvider>
      : range ? <TeamChanges range={range} />
      : room ? <ToolBody><ToolSection label="Changes" hideHeading><ToolProse>{teamChangesUnavailable(snapshot, room)}.</ToolProse></ToolSection></ToolBody> : changes}
  </FixedPanelBody>
}
export const WorkActivityView = () => {
  const pane = usePane(), snapshot = useSnapshot()
  const room = pane?.view.kind === 'room' ? pane.view.room : null
  const keys: readonly SessionKey[] = room
    ? teamSeats(snapshot.goals.get(room), snapshot.teams.get(room), goalRunOf(room, snapshot.goals.get(room), snapshot.flowExecutions))
      .filter(hasConversation).map(one => one.key)
    : pane?.sessionKey ? [pane.sessionKey] : []
  // Plugin jobs are on the Jobs card above; a conversation whose only tasks are jobs has no card of its own here.
  const runningKeys = [...snapshot.tasks].filter(([, tasks]) => tasks.some(task => task.state === 'running' && !task.job)).map(([key]) => key)
  const taskKeys = [...new Set([...runningKeys, ...keys.filter(key => snapshot.tasks.get(key)?.some(task => !task.job))])]
  return <ToolBody><ToolBodySections><ToolFooterSuppressed>
    <PluginJobsView />
    {taskKeys.map(key => <PaneProvider key={key} scope={{ ...pane, paneId: pane?.paneId ?? '', view: { kind: 'conversation', session: key }, sessionKey: key }}>
      <BackgroundTasksView card jobs={false} />
    </PaneProvider>)}
    {keys.map(key => <PaneProvider key={key} scope={{ ...pane, paneId: pane?.paneId ?? '', view: { kind: 'conversation', session: key }, sessionKey: key }}>
      <TrajectoryCard />
    </PaneProvider>)}
  </ToolFooterSuppressed></ToolBodySections></ToolBody>
}

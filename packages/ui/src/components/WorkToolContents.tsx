import { useEffect, useState } from 'react'
import type { SessionKey } from '@harnessdesk/protocol'
import { usePane, useSnapshot, useStore, PaneProvider } from '../state/context'
import { FixedPanelBody, SummaryList, SummaryItem, Text, ToolBody, ToolBodyControls, ToolBodySections, ToolSection, ToolProse, ToolFooterSuppressed, Tabs, TabsList, TabsTrigger } from '../design'
import { ChangesView, TrajectoryCard } from './Details'
import { BackgroundTasksView } from './BackgroundTasks'
import { PluginJobsView } from './PluginJobs'
import { GitPane } from './GitPane'
import { MountProvider, useMount } from '../panels/mount'
import { changesRoot } from '../state/layout'
import { DiffView } from '../editor'
import { teamSeats, hasConversation } from '../lib/team-seats'
import { goalRunOf } from '../lib/goal-run'
import { useChangesReveal } from '../lib/changes-reveal'
import { sanitizeText } from '../lib/sanitize'

const TeamChanges = ({ room }: { room: string }) => {
  const store = useStore(), snapshot = useSnapshot()
  const goal = snapshot.goals.get(room), execution = goalRunOf(room, goal, snapshot.flowExecutions)
  const root = goal?.goal.root ?? null, from = execution?.target?.base ?? null, to = execution?.target?.head ?? null
  const branch = snapshot.worktrees.find(one => one.path === root)?.branch
    ?? (snapshot.workspace?.path === root ? snapshot.workspace.git?.branch : null)
  const key = root && branch && from && to ? JSON.stringify([root, from, to]) : null
  const [range, setRange] = useState<{ key: string; diff: string | null; problem: string | null } | null>(null)
  useEffect(() => {
    if (!key || !root || !from || !to) return
    let live = true
    void store.readWorkDiff(root, from, to).then(
      value => { if (live) setRange({ key, diff: value.diff, problem: null }) },
      () => { if (live) setRange({ key, diff: null, problem: 'The Team branch diff could not be read.' }) },
    )
    return () => { live = false }
  }, [store, key, root, from, to])
  const shown = range?.key === key ? range : null
  return <ToolBody><ToolSection label="Changes" hideHeading>
    {!key ? <ToolProse>The Team branch and base are not recorded yet.</ToolProse>
      : shown?.problem ? <ToolProse>{shown.problem}</ToolProse>
      : shown?.diff == null ? <ToolProse variant="note">Reading the branch diff…</ToolProse>
      : <><SummaryList surface="panel"><SummaryItem label="Branch" kind="path">{sanitizeText(branch ?? '')}</SummaryItem>
          <SummaryItem label="From" kind="path">{sanitizeText(from ?? '')}</SummaryItem>
          <SummaryItem label="To" kind="path">{sanitizeText(to ?? '')}</SummaryItem></SummaryList>
        <DiffView diff={shown.diff} /></>}
  </ToolSection></ToolBody>
}
export const WorkChangesView = () => {
  const pane = usePane(), mount = useMount(), snapshot = useSnapshot()
  const [view, setView] = useState('changes')
  const [turnReveal, setTurnReveal] = useState(0)
  const [seatReview, setSeatReview] = useState<{ room: string; key: SessionKey } | null>(null)
  const key = pane?.sessionKey
  // History can pin its own folder. Otherwise a Team owns review requests
  // from any of its conversations, even the tiles that are not focused.
  const pinned = changesRoot(mount?.view)
  const room = pinned === undefined && pane?.view.kind === 'room' ? pane.view.room : null
  const goal = room ? snapshot.goals.get(room) : undefined
  const seats = room ? new Set(teamSeats(goal, snapshot.teams.get(room), goalRunOf(room, goal, snapshot.flowExecutions))
    .filter(hasConversation).map(seat => seat.key)) : undefined
  // A turn's Review lands on Changes even when this tool was left on History.
  const review = useChangesReveal(room ? null : key, seats)
  useEffect(() => {
    if (!review) return
    setView('changes')
    if (room) setSeatReview({ room, key: review.key })
  }, [review, room])
  const seat = room && review ? review.key : seatReview?.room === room && seats?.has(seatReview.key) ? seatReview.key : null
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
  const root = pinned ?? (room ? snapshot.goals.get(room)?.goal.root ?? null
    : (pane?.sessionKey ? snapshot.sessions.get(pane.sessionKey)?.cwd : null) ?? snapshot.workspace?.path ?? null)
  const changes = <ToolBody><ToolBodySections><ToolSection label="Changes" hideHeading><ChangesView turnReveal={turnReveal} /></ToolSection></ToolBodySections></ToolBody>
  const shownView = review ? 'changes' : view === 'team' && !seat ? 'changes' : view
  return <FixedPanelBody>
    <ToolBodyControls><Tabs value={shownView} onValueChange={value => setView(value ?? 'changes')}><TabsList aria-label="Changes view">
      <TabsTrigger value="changes">{seat ? 'Seat changes' : 'Changes'}</TabsTrigger>
      {seat && <TabsTrigger value="team">Team changes</TabsTrigger>}
      <TabsTrigger value="history" disabled={!root}>History</TabsTrigger>
    </TabsList></Tabs></ToolBodyControls>
    {shownView === 'history' && root ? <MountProvider scope={{ area: mount?.area ?? 'right', id: mount?.id ?? pane?.paneId ?? 'changes-history', view: { kind: 'git', root }, fixed: true }}><GitPane /></MountProvider>
      : seat && shownView === 'changes' ? <PaneProvider key={seat} scope={{ ...pane, paneId: `${pane?.paneId ?? 'team-room'}:${seat}`, view: { kind: 'conversation', session: seat }, sessionKey: seat }}>{changes}</PaneProvider>
      : room ? <TeamChanges room={room} /> : changes}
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

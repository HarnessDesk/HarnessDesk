import { teamChangesUnavailable } from '../lib/team-changes'
import { overviewAttention } from '../lib/overview-attention'
import { teamNeedsSeat } from '../lib/teams-list'
import { readinessOfRuntime } from '../lib/readiness'
import { strandedCards } from '../lib/stranded'
import { stepDoor } from '../lib/needs-you'
import { teamRunStory } from '../lib/run-story'
import { Banner, InfoCard, NativeSelect, SubjectActionsMenu } from '../design'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useId, type ReactNode, type RefObject } from 'react'

import {
  cardsLeftBehind,
  checkoutWait,
  continuedBy,
  endedOnPersonAnswer,
  flowStepOf,
  currentTurn,
  isBusy,
  sessionKey,
  splitSessionKey,
  type FlowExecution,
  type Intent,
  type ModelInfo,
  type InsightReport,
  type TeamActor,
  type TeamEntry,
  type TeamInbound,
  type RuntimeId,
  type SessionId,
  type SessionKey,
  type TeamPeerInfo,
  type TriggerBudgetState,
  type TriggerGoalStatus,
} from '@harnessdesk/protocol'

import { raceRoleId } from '../lib/flows'
import { runtimeTint } from '../lib/accounts'
import type { Tint } from '../design'
import { brandForRuntime } from '../lib/brands'
import { elapsedSince } from '../lib/clock'
import { goalRunOf, namedGoalRun } from '../lib/goal-run'
import { teamSeats, hasConversation, compactTeamSeatName, teamSeatModelChoice, recordedSeatModel } from '../lib/team-seats'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { teamOverviewOf } from '@harnessdesk/client/views'
import { clientSnapshot } from '../lib/client-snapshot'
import { runReasonWords } from '../lib/run-reason'
import { runStateWord } from '../lib/run-state'
import { runSeatCosts } from '../lib/run-cost'
import { TeamOverview } from './TeamOverview'
import { SeatCarryOnNotices, stuckOf } from './SeatCarryOnNotices'
import { RUNTIME_NOT_ADDED } from '../lib/session-unavailable'
import { useShell } from '../panels/views'
import { TeamRunView } from './TeamRunView'
import { TeamRuns, teamTriggerLabel, useTeamTrigger } from './TeamRuns'
import { StopRunFailure } from './StopRunDialog'
import { StopSeatDialog } from './StopSeatDialog'
import { useTeamActions } from './TeamActions'
import { useCheckAttempts } from '../state/check-attempts'
import { runTimelineOf } from '@harnessdesk/client/views'
import { runPullRequest } from '../lib/run-timeline'
import { shortSha } from '../lib/evidence'
import { goalName } from '../lib/goals'
import { openExternal } from '../lib/desktop'
import { canPlace, forgetMissing, fromStored, MAX_TILES, placeTile, removeTile, wouldReplace as modelWouldReplace, type SideBySideState } from '../lib/side-by-side'
import { budgetMeterWords, formatMeterUsd, intakeStopWords, openTriggerWaits, originHoverWords, originSubject } from '../lib/intake'
import { runOrigin } from '../lib/run-origin'
import { stepName } from '../lib/flow-model'
import { PaneProvider, useDrafts, usePane, useSnapshot, useStore } from '../state/context'
import { teamDraftKey } from '../state/drafts'
import { useNeedsYouAnswers } from '../state/needs-you'
import type { AppSnapshot } from '../state/snapshot'
import { sidebarPlacement } from '../state/workbench'
import { useMount } from '../panels/mount'
import { useTopBar, useTopBarView, useWorkDetails, WorkViewControlsOutlet } from '../panels/top-bar'
import { TEAM_FRAME_PAGES, type TeamFramePage } from '../state/layout'
import { TeamRunFacts } from './TeamRunFacts'
import { RunFlowFile } from './RunFlow'
import { teamSeatCost } from '../lib/team-overview'
import { seatCeilingWords } from '../lib/agents'
import type { RunTimelineInput } from '../lib/run-timeline'
import { WorkTools } from '../panels/WorkTools'
import { BrandMark } from './BrandIcons'
import {
  AgentIcon,
  CommentIcon,
  ClockIcon,
  SideBySideIcon,
  CrossIcon,
  ExpandIcon,
  IssueIcon,
  MessageOffIcon,
  MoreIcon,
  PlusIcon,
  PullRequestIcon,
  ShieldOffIcon,
  ArrowLeftIcon,
} from './Icons'
import { AddMember } from './AddMember'
import { MemberHoverCard, type SeatFaceIdentity, type MemberCardFacts } from './AgentCards'
import { Approvals } from './Approvals'
import { HeldConversation } from './HeldConversation'
import { StopTurn } from './StopTurn'
import { SideBySide, sideBySideTileEntry } from './SideBySide'
import { ComparisonVerdict } from './ComparisonVerdict'
import { ComparisonActions } from './ComparisonActions'
import { ComparisonSummary, ChangeStats, Row, Rows } from '../design'
import { comparisonMergeOf, type ComparisonMergeReceipt } from '../lib/comparison-merge'
import { sanitizeText } from '../lib/sanitize'
import { PersonStepDialog } from './PersonStepDialog'
import { comparisonVerdictOf } from '../lib/comparison-verdict'
import { ChannelStream, channelSignalBatches, readChannel } from './Channel'
import { EMPTY_ROOM_DRAFT, RoomComposer, type RoomComposerDraft, type RoomComposerDraftState, type RoomComposerHandle } from './RoomComposer'
import { TeamBoardPane } from './TeamBoardPane'
import { RoomMessagesHeld } from './RoomMessaging'
import { formatDuration } from '../lib/duration'
import { FindingDecision } from './FindingDecision'
import { GoalFindings } from './GoalFindings'
import { GoalHeader } from './GoalHeader'
import { GoalReceipt } from './GoalReceipt'
import { GoalReceiptCost } from './GoalReceiptCost'
import { FindingCarry } from './FindingCarry'
import { FindingDetail } from './FindingDetail'
import { FlowRunStatus } from './FlowRunStatus'
import { RetryCheck } from './RetryCheck'
import { WindowControls } from './WindowControls'
import {
  ListRow, ListRows, SeatList, StateMark,
  ToolBody,
  ToolBodyControls,
  ToolSection,
  ToolProse,
  PanelFilter,
  type SeatListRow,
  type TopBarTab,
  ActionError,
  Page, Tabs, TabsList, TabsTrigger, Tooltip, TooltipTrigger, TooltipContent,
  Bar,
  Button,
  Chip,
  ComposerDock,
  Dot,
  EmptyState,
  FaultBoundary,
  MemberName,
  Menu,
  MenuItem,
  MenuToggle,
  PageStack,
  PaneColumn, PaneTabsRow,
  PaneSurface,
  Popover,
  ProgressMark,
  Text,
  ToolPaneNotice,
  TurnWorkLive,
  type Tone,
} from '../design'
import styles from './TeamRoomPane.module.css'

/**
 * The empty board, as one object.
 *
 * A workspace with no board has no `TeamState`, and `?? []` there mints a new
 * array on every render — which is invisible until something *memoises* on it.
 * `readChannel` did: fresh entries meant fresh rows, fresh rows re-ran the
 * effect that follows the floor, and that effect set a new `behind` object,
 * which rendered again. A room opened on a project with no board span at 100%
 * of a core doing nothing.
 *
 * So the empty case is a constant, and identity means what identity is
 * supposed to mean.
 */
const NO_ENTRIES: readonly TeamEntry[] = []
const NO_INTENTS: readonly Intent[] = []

/** Nothing missed, as one object, for the same reason. */
const isFramePage = (value: string): value is TeamFramePage => TEAM_FRAME_PAGES.some(one => one === value)

// Keep rich Markdown, name cards and overflow observers bounded even in a long-running Team.
const CHANNEL_WINDOW = 80
const CHANNEL_STEP = CHANNEL_WINDOW / 2
const AT_THE_FLOOR = { rows: 0, onlyMessages: true } as const

/**
 * A Team has one content column. Section tabs choose the page; the bar's
 * Chat View shows Seat conversations side by side. Membership controls
 * live in persistent Details, alongside the unchanged sidebar's Seats.
 */

/** Team destinations share the compact body strip below the title and tools. */
const TeamViewTab = ({tab, title, waiting = false}:{tab:TopBarTab; title?: string; waiting?: boolean}) => {
  const reason=useId()
  const trigger=<TabsTrigger value={tab.value} data-team-page={tab.value} count={tab.count} disabled={Boolean(tab.disabled)}
    title={tab.disabled || title} aria-describedby={tab.disabled ? reason : undefined}
    className={tab.disabled ? 'aria-disabled:pointer-events-auto' : undefined} onClick={()=>{if(!tab.disabled)tab.run()}}>{waiting && <Dot tone="warning" pulse aria-hidden />}{tab.label}</TabsTrigger>
  return tab.disabled ? <><Tooltip><TooltipTrigger render={trigger}/><TooltipContent>{tab.label} — {tab.disabled}</TooltipContent></Tooltip><span id={reason} className="sr-only">{tab.disabled}</span></> : trigger
}

export const TeamRoomPane = ({
  room,
  onChooseProject = () => undefined,
  onSignIn = () => undefined,
  onOpenUsage = () => undefined,
  onOpenRuntimes = () => undefined,
}: {
  room: string
  /* The shell's four actions, threaded from `Panes` so the conversation
     embedded below is the same conversation everywhere else — including the
     controls that leave it. Defaulted so a mock or a preview can mount the
     room without inventing a shell. */
  onChooseProject?: () => void
  onSignIn?: (runtime?: RuntimeId) => void
  onOpenUsage?: (runtime: RuntimeId) => void
  onOpenRuntimes?: () => void
}) => {
  const store = useStore()
  const { openAddRuntime, openRuntimes } = useShell()
  const snapshot = useSnapshot()
  const mainOwner = usePane()?.paneId ?? ''
  const chatComposer = useRef<RoomComposerHandle>(null)
  const [addressedSeat, setAddressedSeat] = useState<SessionKey | null>(null)
  const goal = snapshot.goals.get(room)
  const record = isRecord(goal)
  const actions = useTeamActions(room, { onRunStarted: next => { setChosenRun(next.id); show('run') } })
  const { wrapDisabled, setWrapping, setStoppingRun, setAgain } = actions
  /**
   * The run this Goal names for itself — its reservation, else the flow that
   * opened it — asked for below when this window has not cached it yet; and
   * the run the header reads, by the one rule the Findings pane reads too
   * (`lib/goal-run.ts`): reserved, then going on now, then the opener. A
   * Goal's id is reused across incarnations, so an older stopped run merely
   * sharing it never stands in for a run this Goal names and has not loaded.
   */
  const run = namedGoalRun(goal)
  const flowExecution = useMemo(
    () => goalRunOf(room, goal, snapshot.flowExecutions),
    [snapshot.flowExecutions, room, goal],
  )
  // A reopened room whose run predates this window's own pushes has nothing
  // cached yet: read it once, the same pull `flow/execution-changed` is the
  // push half of.
  useEffect(() => {
    if (!run || snapshot.flowExecutions.has(run)) return
    void store.readFlowExecution(run).catch(() => {})
  }, [snapshot.flowExecutions, run, store])
  /**
   * A trigger Goal's own status — its origin, and its live budget — read
   * once per Goal and polled while it is open, since both change under a
   * running trigger: a poll's spend, a round closing, a clock ticking down.
   * The origin chip and the composer's own meter both read this; neither
   * asks Intake a second time.
   */
  const triggerKind = goal?.goal.origin.kind === 'trigger'
  const triggerControl = useTeamTrigger(goal?.goal.root ?? '', goal?.goal.origin.kind === 'trigger' ? goal.goal.origin.trigger : null)
  const goalId = goal?.goal.id ?? null
  const [triggerStatus, setTriggerStatus] = useState<TriggerGoalStatus | null>(null)
  /**
   * The live half of the refresh below: `trigger/attention` pushes every wait
   * this window is told about into `snapshot.triggerAttention` the moment it
   * opens or clears, so a signal of this Goal's own entries — not the whole
   * map, which moves for every Goal's waits — re-asks right away rather than
   * leaving a new or cleared wait to wait out the slow poll below it.
   */
  const attentionSignal = useMemo(
    () =>
      Object.values(snapshot.triggerAttention)
        .filter((one) => one.goal === goalId)
        .map((one) => `${one.id}:${one.resolvedAt ?? ''}`)
        .sort()
        .join('|'),
    [snapshot.triggerAttention, goalId],
  )
  useEffect(() => {
    if (!goalId || !triggerKind) { setTriggerStatus(null); return }
    let live = true
    const read = (): void => {
      store.triggerGoal(goalId).then(
        (status) => { if (live) setTriggerStatus(status) },
        () => { if (live) setTriggerStatus(null) },
      )
    }
    read()
    // A budget's spend and its clock move on their own, between board
    // mutations that would otherwise be the only thing that re-asks. Once a
    // minute is enough to keep the composer's meter honest without asking
    // the host on every render of a ticking second hand — the wait itself
    // does not wait on this: `attentionSignal` above re-runs this effect,
    // and so this same `read`, the moment a wait opens or clears.
    const timer = window.setInterval(read, 60_000)
    return () => { live = false; window.clearInterval(timer) }
    // Keyed on the Goal's own id, not the `GoalView` object: that object is a
    // fresh reference on every board mutation — a chat post, a claim signal,
    // anything — and refetching this on every one of them asked the host the
    // same question dozens of times a minute for a status that changes rarely.
  }, [store, goalId, triggerKind, attentionSignal])
  const originStatus = triggerStatus && triggerStatus.goal === goalId ? triggerStatus : null
  const mount = useMount()
  /**
   * The roster, and the room it belongs to.
   *
   * Keyed by the room because this pane survives being pointed at a different
   * one: the same instance is reused, so a roster kept from the last one is
   * read under the new one's name. That was invisible while a failed request
   * emptied the roster and became visible the moment failure started
   * *preserving* it — Room B, whose fetch failed, wearing Room A's agents, its
   * working count and its recipient menu.
   *
   * `null` — never asked, or asked about somewhere else — is not the same as
   * an empty answer, and only an empty answer may be drawn as one.
   */
  /* `roster` is already the derived member list further down; this is the raw
     answer it is derived from. */
  const [fetched, setFetched] = useState<{
    readonly room: string
    readonly peers: readonly TeamPeerInfo[]
  } | null>(null)
  /* Two facts on the roster also travel with the room's state, and so reach
     every view of the room the moment they change: what a member is called
     here, and what it does with a message. Read from the push, a name or a
     mode set in another pane, window or client is drawn here too. The roster
     alone is a pull, and kept the old one until something unrelated made it
     ask again. */
  const pushed = snapshot.teams.get(room)
  const peers = useMemo(() => {
    if (!fetched || fetched.room !== room) return null
    return fetched.peers.map((one) => {
      const key = sessionKey(one.runtime, one.sessionId as SessionId)
      const nickname = pushed?.nicknames?.[key] ?? one.nickname
      const inbound = pushed?.inbound?.[key] ?? one.inbound
      return nickname === one.nickname && inbound === one.inbound ? one : { ...one, nickname, inbound }
    })
  }, [fetched, room, pushed?.nicknames, pushed?.inbound])
  const [grid, setGrid] = useState<SideBySideState>(() => fromStored(
    mount?.view.kind === 'room' ? mount.view.sideBySide : undefined,
    mount?.view.kind === 'room' ? mount.view.watching : undefined,
  ))
  // The words and audience belong to the room, through Chat, grid and expand.
  // They are kept with every other draft too, so they are there again after this pane was drawn anew or the window reloaded.
  const { drafts: kept, adopted } = useDrafts()
  const before = useMemo((): RoomComposerDraft => {
    const live = kept.live(teamDraftKey(room))
    return live ? { text: live.text, to: live.to ?? [], ...(live.names ? { names: live.names } : {}) } : EMPTY_ROOM_DRAFT
  }, [kept, room, adopted])
  const [drafts, setDrafts] = useState<Readonly<Record<string, RoomComposerDraft>>>({})
  useEffect(() => {
    const draft = drafts[room]
    if (draft) kept.setLive(teamDraftKey(room), { text: draft.text, attachments: [], to: draft.to, ...(draft.names ? { names: draft.names } : {}) })
  }, [kept, room, drafts])
  const changeDraft = useCallback<RoomComposerDraftState['onChange']>((next) => {
    setDrafts((current) => ({
      ...current,
      [room]: typeof next === 'function' ? next(current[room] ?? before) : next,
    }))
  }, [room, before])
  const roomDraft: RoomComposerDraftState = { value: drafts[room] ?? before, onChange: changeDraft }
  const [composerTroubles, setComposerTroubles] = useState<Readonly<Record<string, string | null>>>({})
  const composerTrouble = composerTroubles[room] ?? null
  const setComposerTrouble = useCallback((message: string | null) => {
    setComposerTroubles(current => ({ ...current, [room]: message }))
  }, [room])
  // Work is the default; explicit saved destinations, including Receipt and Chat, restore.
  const opensOnAttempts = !record && flowExecution?.document.format === 'agents' && raceRoleId(flowExecution.document.flow) !== null
  const [open, setOpen] = useState<TeamFramePage | 'side-by-side' | SessionKey>(
    () => mount?.view.kind === 'room' && mount.view.chatMember ? mount.view.chatMember
      : mount?.view.kind === 'room' && mount.view.framePage ? mount.view.framePage === 'room' && (mount.view.chatLayout === 'side-by-side' || mount.view.chatLayout === undefined && grid.tiles.length > 0) ? 'side-by-side' : mount.view.framePage
        : mount?.view.kind === 'room' && mount.view.chatLayout ? mount.view.chatLayout === 'side-by-side' ? 'side-by-side' : 'room' : 'overview',
  )
  const chatLayout = useRef(mount?.view.kind === 'room' && mount.view.chatLayout ? mount.view.chatLayout : grid.tiles.length > 0 ? 'side-by-side' : 'thread')
  const selectedPage = useRef<TeamFramePage>(mount?.view.kind === 'room' && mount.view.framePage ? mount.view.framePage : mount?.view.kind === 'room' && mount.view.chatLayout ? 'room' : 'overview')
  const destination = useRef({ room, chosen: mount?.view.kind === 'room' && (mount.view.framePage !== undefined || mount.view.chatLayout !== undefined) })
  const changeGrid = useCallback((next: Parameters<typeof setGrid>[0]) => {
    destination.current.chosen = true
    store.setTeamFramePage(room, 'room', 'side-by-side')
    setGrid(next)
  }, [store, room])
  const roomView = mount?.view.kind === 'room' ? mount.view : undefined
  useEffect(() => {
    if (destination.current.room !== room) {
      const restored = mount?.view.kind === 'room' ? mount.view.framePage ?? (mount.view.chatLayout ? 'room' : undefined) : undefined
      destination.current = { room, chosen: restored !== undefined }
      chatLayout.current = mount?.view.kind === 'room' && mount.view.chatLayout ? mount.view.chatLayout : grid.tiles.length > 0 ? 'side-by-side' : 'thread'
      if (restored) {
        selectedPage.current = restored
        const chat = mount?.view.kind === 'room' ? mount.view.chatLayout : undefined
        setOpen(restored === 'room' && (chat === 'side-by-side' || chat === undefined && grid.tiles.length > 0) ? 'side-by-side' : restored)
        return
      }
    }
    // Runs are loaded after the Team opens. Apply its default only until the
    // person chooses a destination; a push must not take them away from Chat.
    if (destination.current.chosen) return
    const next = 'overview'
    selectedPage.current = next
    setOpen(next)
  }, [room, flowExecution?.id, record, opensOnAttempts])
  useEffect(() => {
    if (!roomView || roomView.room !== room) return
    chatLayout.current = roomView.chatLayout ?? (grid.tiles.length > 0 ? 'side-by-side' : 'thread')
    if (roomView.chatMember) {
      destination.current = { room, chosen: true }
      selectedPage.current = 'room'
      setOpen(roomView.chatMember)
      return
    }
    if (roomView.framePage || roomView.chatLayout) {
      const page = roomView.framePage ?? 'room'
      destination.current = { room, chosen: true }
      selectedPage.current = page
      setOpen(page === 'room' && (roomView.chatLayout === 'side-by-side' || roomView.chatLayout === undefined && grid.tiles.length > 0)
        ? 'side-by-side' : page)
      return
    }
    destination.current = { room, chosen: false }
    const next = 'overview'
    selectedPage.current = next
    setOpen(next)
  }, [room, roomView?.room, roomView?.chatMember, roomView?.framePage, roomView?.chatLayout,
    roomView?.framePage === 'room' ? grid.tiles.length : 0])
  const [chosenRun, setChosenRun] = useState<string | null>(null)
  const [retryCheck, setRetryCheck] = useState<{ run: string; card: number } | null>(null)
  useEffect(() => { setRetryCheck(null); setChosenRun(null); setAddressedSeat(null); setStoppingSeat(null) }, [room])
  const [selectedRunRows, setSelectedRunRows] = useState<ReadonlyMap<string, string>>(new Map())
  const runs = useMemo(() => [...snapshot.flowExecutions.values()].filter(one => one.goal === room)
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)), [snapshot.flowExecutions, room])
  const [runsReviewProblem, setRunsReviewProblem] = useState<{ room: string; text: string } | null>(null)
  useEffect(() => {
    if (open === 'run' && chosenRun === null) setRunsReviewProblem(null)
  }, [open, room, chosenRun])
  const onRunReviewVisibility = useCallback((run: string, visible: boolean) => {
    if (!visible) {
      store.releaseVisibleFindingRun(room, run)
      return
    }
    void store.loadVisibleFindingRun(room, run).catch(() => {
      setRunsReviewProblem({ room, text: 'Some reviewer results could not be read.' })
    })
  }, [store, room])
  const timelineRun = runs.find(one => one.id === chosenRun) ?? flowExecution
  const continuation = timelineRun ? continuedBy(timelineRun, runs) : undefined
  const timelineCards = timelineRun?.rounds.flatMap(one => one.cards).join(',') ?? ''
  const [timelinePending, setTimelinePending] = useState(false)
  const [timelineReadError, setTimelineReadError] = useState<string | null>(null)
  const [timelineRead, setTimelineRead] = useState(0)
  // What each check of the Run recorded each time it ran: read while the Run is on show, and again when a result lands.
  const detailsVisible = snapshot.workbench.frameTools[`team:${room}`]?.open === true && snapshot.workbench.frameTools[`team:${room}`]?.tool === 'details'
  const readingRun = open === 'run' || open === 'overview' || detailsVisible
  const checkAttempts = useCheckAttempts({ execution: timelineRun ?? undefined, evidence: snapshot.boardEvidence.get(room), active: readingRun, nonce: timelineRead })
  const [runHistoryProblem, setRunHistoryProblem] = useState<{ room: string; message: string } | null>(null)
  useEffect(() => {
    // A trigger Goal names no opener Run. Discover its history even when
    // this window has not received any execution pushes yet.
    if (!goalId && !run && !flowExecution) return
    let live = true
    setRunHistoryProblem(null)
    void store.loadTeamRuns(room).catch((error: unknown) => {
      if (live) setRunHistoryProblem({ room, message: `Run history is unavailable: ${error instanceof Error ? error.message : String(error)}` })
    })
    return () => { live = false }
  }, [store, room, goalId, run, flowExecution?.id, timelineRead])
  useEffect(() => {
    if (!readingRun || !timelineRun) return
    let live = true
    setTimelinePending(true)
    setTimelineReadError(null)
    const read = async (): Promise<void> => {
      await store.loadFindings(room, 'all')
      let cursor = store.getSnapshot().findings.get(room)?.next
      while (live && cursor) {
        await store.loadFindings(room, 'all', cursor)
        const next = store.getSnapshot().findings.get(room)?.next
        if (next === cursor) break
        cursor = next
      }
    }
    void Promise.all([store.loadBoardEvidence(room), read()]).catch((error: unknown) => {
      if (live) setTimelineReadError(error instanceof Error ? error.message : String(error))
    }).finally(() => { if (live) setTimelinePending(false) })
    const timer = window.setInterval(() => { void store.loadBoardEvidence(room) }, 30_000)
    return () => { live = false; window.clearInterval(timer) }
  }, [store, room, readingRun, timelineRun?.id, timelineCards, timelineRead])
  /** What the roster is filtered to. Empty is the whole room. */
  const [filter, setFilter] = useState('')
  /** The "add an agent" dialog, opened from the roster's own heading. */
  const [adding, setAdding] = useState(false)
  /** A finding opened from the wrapped Goal's receipt: its full history, read on its own. */
  const [receiptFinding, setReceiptFinding] = useState<string | null>(null)
  /**
   * What a member control could not do, said in the Details Seats.
   *
   * A third line rather than a share of either: the chat's `trouble` is what
   * the composer could not do and the bar's is what the top row could not do,
   * and a failed Remove reported at either of those is a sentence about a
   * control the reader is not looking at.
   */
  const [railTrouble, setRailTrouble] = useState<{ room: string; message: string } | null>(null)
  const [stoppingSeat, setStoppingSeat] = useState<string | null>(null)

  const show = (next: TeamFramePage | 'side-by-side' | SessionKey): void => {
    const tool = store.getSnapshot().workbench.frameTools[`team:${room}`]
    if (next !== 'overview' && next !== 'run' && tool?.open && tool.mode === 'run-details' && store.workSubject() === `team:${room}`) store.toggleWorkPanel()
    if (next !== 'board') setBoardTarget(null)
    destination.current.chosen = true
    if (isFramePage(next)) {
      selectedPage.current = next
      if (next === 'room') chatLayout.current = 'thread'
      store.setTeamFramePage(room, next, next === 'room' ? 'thread' : undefined)
      setOpen(next)
      return
    }
    selectedPage.current = 'room'
    if (next === 'side-by-side') chatLayout.current = 'side-by-side'
    if (next === 'side-by-side') store.setTeamFramePage(room, 'room', 'side-by-side')
    else store.openTeamMemberChat(room, next)
    setOpen(next)
  }

  const [boardTarget, setBoardTarget] = useState<{ room: string; card: number } | null>(null)
  const [recordRequest, setRecordRequest] = useState(0)
  useEffect(() => {
    const request = snapshot.teamFrameRequests[room]
    // A decision is opened below, where the Side by side choice it may be is known.
    if (!request || request.decision !== undefined || !store.consumeTeamFrame(room, request.serial)) return
    destination.current.chosen = true
    selectedPage.current = request.page
    store.setTeamFramePage(room, request.page)
    setOpen(request.page)
    if (request.runView === 'timeline') setRecordRequest(request.serial)
  }, [room, snapshot.teamFrameRequests, store])

  const watch = (key: SessionKey): void => {
    /* Every other tile pinned (or holding the keys): the grid has no place
       to give, and opening it unchanged would read as the member having
       gone up. The row's own Watch is greyed with the same reason. */
    if (!canPlace(grid, key)) {
      setRailTrouble({ room, message: `No tile is free: the others are pinned. Unpin one to make room for ${memberOf(key)?.nickname ?? 'this member'}.` })
      return
    }
    setGrid((was) => placeTile(was, key))
    show('side-by-side')
  }

  /**
   * Take a member out of the room.
   *
   * The conversation is untouched — it goes back to the project's own list in
   * the sidebar, keeps its transcript, and can be added again. Only the
   * membership ends, which is why the room is what has to be told and the
   * roster re-read: nothing else on screen changes.
   */
  const leave = (key: SessionKey): void => {
    const { runtime, id } = splitSessionKey(key)
    setRailTrouble(null)
    const seat = goal?.members.find((one) => one.closed === null && one.session.runtime === runtime && one.session.sessionId === id)
    const release = seat
      ? store.releaseGoal(room, seat.id)
      : Promise.reject(new Error(goal ? 'That Seat is no longer active.' : 'This compatibility room is read-only.'))
    void release
      /* The member is dropped from the answer already in hand, rather than
         the answer being thrown away. `null` means "not asked", and the rail
         draws nothing at all for it — so clearing it made the whole roster
         vanish for as long as the refetch took, and would have left it blank
         for good if the refetch had already landed by then. Filtering is both
         the smaller flicker and the one that cannot strand the rail. */
      .then(() => {
        // Its tile goes with it: a tile for someone no longer in the room
        // would read "Member" over a conversation the room let go of.
        setGrid((was) => removeTile(was, key))
        // Opened on its own, it goes back to the room's chat the same way.
        setOpen((was) => (was === key ? 'room' : was))
        setFetched((was) =>
          was === null || was.room !== room
            ? was
            : {
                room,
                peers: was.peers.filter(
                  (one) => sessionKey(one.runtime, one.sessionId as SessionId) !== key,
                ),
              },
        )
      })
      .catch((error: unknown) => {
        if (seat && store.getSnapshot().goals.get(room)?.retryRelease?.seat === seat.id) return
        setRailTrouble({ room, message: error instanceof Error && error.message ? sanitizeText(error.message) : 'The member could not be released.' })
      })
  }

  /**
   * What one member does with a message sent to it: accept, hold, refuse.
   *
   * The room already has board-only, which is this decision taken for
   * everybody at once. A room is rarely that uniform — one member is mid-
   * refactor and must not be interrupted while the other nine may talk — and
   * until now saying so meant silencing the room. `team/inbound` has carried
   * the per-conversation setting the whole time with nothing to press.
   *
   * Patched into the roster in hand rather than refetched, for the reason
   * `leave` gives: the rail draws nothing for a `null` roster, so throwing
   * the answer away to ask again empties the rail for the length of a round
   * trip.
   */
  const setInbound = (key: SessionKey, mode: TeamInbound): void => {
    const { runtime, id } = splitSessionKey(key)
    setRailTrouble(null)
    void store
      .setTeamInbound(runtime, id, mode)
      .then(() =>
        setFetched((was) =>
          was === null || was.room !== room
            ? was
            : {
                room,
                peers: was.peers.map((one) =>
                  sessionKey(one.runtime, one.sessionId as SessionId) === key
                    ? { ...one, inbound: mode }
                    : one,
                ),
              },
        ),
      )
      .catch(() =>
        setRailTrouble({ room, message: 'The host did not take that; the member is set as it was.' }),
      )
  }

  /* The other half of `restored`: what is up is written back to the view as it
     changes, because the view is what Back and the next launch will read. */
  const mountId = mount?.id
  useEffect(() => {
    if (mountId) store.setRoomWatching(mountId, [])
  }, [store, mountId])
  useEffect(() => {
    if (mountId) store.setRoomSideBySide(mountId, grid)
  }, [store, mountId, grid])

  /** Which column a pick would take, so the rail can say so before it happens. */
  const wouldReplace = (key: SessionKey): SessionKey | null => modelWouldReplace(grid, key)

  const team = snapshot.teams.get(room)
  const entries = team?.channel ?? NO_ENTRIES
  const intents = team?.intents ?? NO_INTENTS
  /* One host setting, shared by the Thread and side-by-side composers. */
  const messaging = team?.messaging ?? true
  const toggleMessaging = (): Promise<void> =>
    store
      .teamMessaging(room, !messaging)
      .then(() => setComposerTrouble(null))
      .catch(() => setComposerTrouble('The host did not take the change; the switch is as it was.'))
  /* Messages the board is holding: delivered nowhere until a person releases
     them, and the one thing in the channel that is waiting on the reader. */
  const held = entries.filter(
    (entry) => entry.kind === 'message' && entry.state === 'held',
  ).length

  /* The roster is the host's answer, not a guess from `cwd` prefixes — the
     same resolution the router uses, so a worktree is not mistaken for its
     parent. Re-read as the channel grows *and* as conversations open and
     close: both are how the set of people in the room changes, and a rail
     still listing an agent that has gone is worse than one that is a beat
     late.

     *Membership* is what this fetch answers. Whether a member is mid-turn is
     not asked here, because that changes without the set changing — the
     answer would be a roster fetched once and then wrong for the life of the
     room. It is read live from the session map instead, below.

     And it is re-read when the room's own membership moves, which is how it
     changes now: joining takes neither a new conversation nor a message, so
     with only those two triggers the rail said "Nobody here yet" beside a
     sidebar drawing the two members the room had just gained. The whole list
     rather than its length — one member leaving as another joins keeps the
     count and changes the room. */
  const sessionCount = snapshot.sessions.size
  const membership = (team?.members ?? []).join(' ')
  const root = team?.root ?? ''
  useEffect(() => {
    let live = true
    void store
      .teamPeers(room)
      .then((answer) => {
        if (live) setFetched({ room, peers: answer })
      })
      /* Same rule as the board's: a failed request is not an answer. Emptying
         the roster on one bad poll made the rail claim, in a full sentence,
         that nobody was in a room that was working a second ago. */
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [store, room, entries.length, sessionCount, membership])

  /* Narrowed once, here, so the provider below gets a `SessionKey` and not a
     union the compiler has to be argued with at the call site. */
  const singleMember: SessionKey | null = isFramePage(open) || open === 'side-by-side' ? null : open as SessionKey
  /**
   * Open the conversation behind any column that has one.
   *
   * Every other surface that puts a conversation on screen opens it first —
   * the sidebar row, the board's claim holder, the palette. This one never
   * had to, because the rail could only ever list a member the desk was
   * already holding, so `snapshot.sessions` always had it by the time a
   * column mounted. The rail lists members that are *not* open now, and
   * without this a click on one mounted `Conversation` over nothing: the
   * generic "what should we build" empty state, in a column headed by the
   * member's own name.
   *
   * Here rather than in `show` and `watch`, because there is a third way into
   * a column and it is the one that matters most — the view restores its
   * columns on the next launch, which is exactly when nothing is open.
   *
   * `reveal: false` because the column *is* the pane; revealing would replace
   * the room around it. Pending attempts are remembered so a re-render between the
   * request and its answer does not ask twice; a failure is `openSession`'s
   * own to report, and it does — a background notice — so nothing is said
   * again here, and the column falls back to the conversation's empty state.
   */
  const asked = useRef(new Set<SessionKey>())
  const upFor = [...grid.tiles, ...(singleMember ? [singleMember] : [])].join(' ')
  /* Closed Seats remain in the map as metadata. Only a loaded body is ready
     to draw; reconnect can unload one that this column already read. Depend
     on those columns' hydration flags, rather than the whole session map, so
     unrelated traffic does not retry a failed read. */
  const unloaded = (upFor === '' ? [] : (upFor.split(' ') as SessionKey[]))
    .filter(key => !snapshot.sessions.get(key)?.itemsLoaded).join(' ')
  useEffect(() => {
    if (snapshot.status !== 'open') return
    for (const key of unloaded === '' ? [] : (unloaded.split(' ') as SessionKey[])) {
      if (asked.current.has(key)) continue
      asked.current.add(key)
      const { runtime, id } = splitSessionKey(key)
      void store
        .openSession(id, { runtime, reveal: false, shown: true })
        /* `openSession` reports its own failures and resolves either way, so
           this is belt and braces — but it has to be a `catch` and not only a
           `finally`, which passes the rejection straight through to nobody. */
        .catch(() => undefined)
        /* A loaded body guards a successful read. Neither a success nor a
           failure may prevent a later column open or reconnect from retrying. */
        .finally(() => { asked.current.delete(key) })
    }
  }, [store, upFor, unloaded, snapshot.status])
  /* The roster as a list. `here` is already taken, by the count of
     conversations *in the folder* — which is the other half of the zero-state
     below and deliberately a different number. */
  const allSeats = useMemo(() => teamSeats(goal, team, flowExecution), [goal, team, flowExecution])
  const seatsInOrder = useMemo(() => [...allSeats].sort((a, b) => a.record.openedAt - b.record.openedAt), [allSeats])
  const seats = useMemo(() => allSeats.filter(hasConversation), [allSeats])
  const seatFaces = useMemo(() => new Map(seats.map(seat => {
    const runtime = snapshot.runtimes.find(one => one.id === seat.record.session.runtime)
    const brand = runtime ? brandForRuntime(runtime) : null
    return [seat.record.id, brand ? <BrandMark brand={brand} size={16} /> : <AgentIcon size={16} />]
  })), [seats, snapshot.runtimes])
  const waitingSeats = useMemo(() => new Set(seats
    .filter(seat => snapshot.approvals.some(approval => approval.key === seat.key))
    .map(seat => seat.record.id)), [seats, snapshot.approvals])
  const unlinked = useMemo(() => allSeats.filter(one => !hasConversation(one)), [allSeats])
  const receiptFaces = useMemo(() => new Map<string, SeatFaceIdentity>(teamSeats(goal, team, flowExecution, 'seat').map(seat => {
    const runtime = seat.record.session?.runtime
    const info = snapshot.runtimes.find(one => one.id === runtime)
    return [seat.record.id, { brand: info ? brandForRuntime(info) : null,
      tint: runtime ? runtimeTint(info) : 'blue' }]
  })), [goal, team, flowExecution, snapshot.runtimes, snapshot.accountsByRuntime, snapshot.accountPrefs])
  const members = useMemo(() => {
    return seats.filter(seat => !seat.record.closed).map(seat => {
      const peer = peers?.find(one => sessionKey(one.runtime, one.sessionId) === seat.key)
      if (peer) return peer
      const runtime = snapshot.runtimes.find(one => one.id === seat.record.session.runtime)
      const live = snapshot.sessions.get(seat.key)
      return {
        runtime: seat.record.session.runtime as RuntimeId, sessionId: seat.record.session.sessionId,
        title: live?.title ?? null, agent: runtime?.presentation.name ?? seat.name,
        nickname: team?.nicknames?.[seat.key] ?? seat.name,
        busy: live ? isBusy(live) : false, here: Boolean(live),
        inbound: team?.inbound?.[seat.key] ?? 'accept',
      }
    })
  }, [peers, seats, snapshot.runtimes, snapshot.sessions, team])
  /* Seats Details still lists, none of them open: not the same fact as a Team nobody has joined (#2322). */
  const everySeatStopped = allSeats.length > 0 && members.length === 0
  const modelRuntimes = [...new Set(members.map(peer => peer.runtime))].sort()
  const modelScope = JSON.stringify([room, snapshot.activeRuntime, snapshot.models.map(model => [model.id, model.displayName]), members.map(peer => [peer.runtime, peer.sessionId, peer.model ?? null])])
  const [seatModels, setSeatModels] = useState<{ scope: string; catalogs: ReadonlyMap<RuntimeId, readonly ModelInfo[]> } | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all(modelRuntimes.map(async runtime => [runtime, await store.modelsFor(runtime).catch(() => [])] as const))
      .then(catalogs => { if (live) setSeatModels({ scope: modelScope, catalogs: new Map(catalogs) }) })
    return () => { live = false }
  }, [store, modelScope])
  const seatModelName = (runtime: RuntimeId, model: string | null | undefined, fallback = 'Model not recorded'): string | null => {
    if (!model) return null
    const catalog = seatModels?.scope === modelScope ? seatModels.catalogs.get(runtime) : undefined
    return catalog?.find(one => one.id === model)?.displayName
      ?? (runtime === snapshot.activeRuntime ? snapshot.models.find(one => one.id === model)?.displayName : undefined)
      ?? fallback
  }
  const liveSeatModel = (seat: (typeof allSeats)[number]): string | null => {
    if (record || !hasConversation(seat) || seat.record.closed) return null
    const choice = teamSeatModelChoice(snapshot.sessions.get(seat.key))
    return choice ? sanitizeText(choice.name ?? seatModelName(seat.record.session.runtime as RuntimeId, choice.id, choice.id) ?? choice.id) : null
  }
  const [reportRead, setReportRead] = useState<{ store: typeof store; value: InsightReport } | null>(null)
  // A pane survives room and connection changes. Only its current owner may supply usage to the Run.
  const report = reportRead?.store === store && reportRead.value?.goal === room ? reportRead.value : null
  const newestUnreadSeatAt = Math.max(0, ...snapshot.inbox.filter(one => !one.read && one.from && seats.some(seat =>
    seat.record.session.runtime === one.from!.runtime && seat.record.session.sessionId === one.from!.sessionId)).map(one => one.at))
  useEffect(() => { store.markTeamSeen(room, newestUnreadSeatAt) }, [store, room, Boolean(goal), open, goal?.readyAt, flowExecution?.endedAt, newestUnreadSeatAt])
  const closedCards = intents.filter(one => one.state === 'done').map(one => one.id).join(',')
  useEffect(() => {
    let active = true
    if (!readingRun || (!goal && !timelineRun) || typeof store.readGoalInsight !== 'function') return
    // Keep the last report from this owner during a refresh or failure, just as a standalone Run does.
    let generation = 0
    const read = () => {
      const current = ++generation
      void store.readGoalInsight(room).then(answer => { if (active && current === generation) setReportRead({ store, value: answer }) }, () => {})
    }
    read()
    const timer = flowExecution?.state === 'running' || timelineRun?.state === 'running' ? window.setInterval(read, 60_000) : null
    return () => { active = false; if (timer !== null) window.clearInterval(timer) }
  }, [store, room, readingRun, Boolean(goal), Boolean(timelineRun), closedCards, flowExecution?.state, timelineRun?.state, timelineRead])
  useEffect(() => {
    if (flowExecution && typeof store.loadFindingRun === 'function') void store.loadFindingRun(room, flowExecution.id).catch(() => {})
  }, [store, room, flowExecution?.id])
  const heldClient = useMemo(() => clientSnapshot(snapshot), [snapshot])
  const overview = useMemo(() => teamOverviewOf(heldClient, room, {
    runtimes: snapshot.runtimes.map(one => ({ id: one.id, name: one.presentation.name, metered: one.capabilities.metered })),
    seats: seats.map(seat => ({
      // The compact role name with its ordinal, as the roster and inspector name it (interface: "Generated duplicate
      // roles receive stable ordinals"). The model-first form put "Model · Effort 2" here, where the ordinal read as
      // part of the model when two Seats share one.
      record: seat.record, name: compactTeamSeatName(seat, allSeats, goal, one => (one.key ? team?.nicknames?.[one.key]
        ?? members.find(peer => sessionKey(peer.runtime, peer.sessionId) === one.key)?.nickname : undefined) ?? one.name),
      runtime: snapshot.runtimes.find(one => one.id === seat.record.session.runtime) ?? null,
      session: snapshot.sessions.get(seat.key) ?? null,
      paused: snapshot.queues.get(seat.key)?.status === 'paused',
      stuck: seat.record.closed == null && !snapshot.runtimes.some(one => one.id === seat.record.session.runtime)
        ? { reason: RUNTIME_NOT_ADDED, since: seat.record.openedAt }
        : stuckOf(snapshot.seatCarryOn.get(seat.key)),
      unreadSince: snapshot.inbox.find(one => !one.read && one.from?.runtime === seat.record.session.runtime && one.from?.sessionId === seat.record.session.sessionId)?.at ?? null,
      approvals: snapshot.approvals.filter(one => one.key === seat.key).map(one => one.approval),
    })),
    run: flowExecution ? {execution: flowExecution, startedAt: flowExecution.startedAt ?? null} : null,
    findingRun: flowExecution ? snapshot.findingRuns.get(flowExecution.id) : null,
    publicationOn: goal?.goal.findingPublication !== false,
    report: report?.goal === room ? report : null,
  }), [heldClient, room, intents, entries, seats, allSeats, members, team?.nicknames, goal?.members, goal?.pastMembers, snapshot.runtimes, snapshot.sessions, snapshot.inbox, snapshot.approvals, snapshot.queues, snapshot.seatCarryOn, flowExecution, report, snapshot.findingRuns, goal?.goal.findingPublication])
  const wrapWaits = goal?.activity === 'ready-to-wrap'
  const overviewTimeline = useMemo(() => flowExecution ? runTimelineOf(heldClient, flowExecution, { sessions: snapshot.sessions, evidence: snapshot.boardEvidence.get(room), waitingSeats, wrapWaits }) : null,
  [heldClient, flowExecution, snapshot.sessions, snapshot.boardEvidence, room, waitingSeats, wrapWaits])
  const comparisonTimeline = useMemo(() => flowExecution ? runTimelineOf(heldClient, flowExecution, {
    sessions: snapshot.sessions, evidence: snapshot.boardEvidence.get(room), waitingSeats,
  }) : null, [heldClient, flowExecution, snapshot.sessions, snapshot.boardEvidence, waitingSeats, room])
  const comparison = comparisonTimeline && flowExecution ? comparisonVerdictOf(comparisonTimeline, flowExecution, intents) : null
  const comparisonId = comparison?.id ?? null
  const [comparisonDismissal, setComparisonDismissal] = useState({ id: comparisonId, hidden: false })
  if (comparisonDismissal.id !== comparisonId) setComparisonDismissal({ id: comparisonId, hidden: false })
  const hasComparison = Boolean(comparisonTimeline?.rows.some(one => one.attempt))
  const [comparisonChoice, setComparisonChoice] = useState<{id: string | null; card: number | null}>({id:comparisonId, card:null})
  const [mergedComparison, setMergedComparison] = useState<ComparisonMergeReceipt | null>(null)
  const [attemptsShown, setAttemptsShown] = useState<string | null>(null)
  const mergeReceipt = flowExecution ? comparisonMergeOf(flowExecution.id, intents.filter(card => flowStepOf(card, undefined, [flowExecution])?.kind === 'person')) ?? (mergedComparison?.run === flowExecution.id ? mergedComparison : null) : null
  /* A pick that merged nothing: the attempt left no change (none recorded, or none in its files) and the destination
     already held its commit. The record says which answer was chosen, in no Git words (UX round 12-15, sam-54). */
  const chosenChange = mergeReceipt ? comparisonTimeline?.rows.find(one => one.card === mergeReceipt.card)?.change : undefined
  const choseOnly = Boolean(mergeReceipt) && mergeReceipt!.commit === mergeReceipt!.revision && (!chosenChange || chosenChange.files === 0)
  const comparisonChecks = mergeReceipt ? comparisonTimeline?.rows.filter(one => one.kind === 'check') : undefined
  // The person step records what landed. The judge's earlier pick carries the reason.
  const agentJudge = mergeReceipt && comparisonTimeline ? [...comparisonTimeline.rows].reverse().find(one => one.kind === 'card'
    && one.pick?.attempts.some(attempt => attempt.card === mergeReceipt.card)) : undefined
  const judgeReason = agentJudge && (intents.find(card => card.id === agentJudge.card)?.note?.trim() || agentJudge.summary)
  const comparisonCosts = flowExecution ? runSeatCosts(flowExecution, overview.seats.map(one => ({id:one.seat, cost:one.cost}))) : null
  const chosenAttempt = comparison?.kind === 'picked' ? comparison.judge.pick?.attempts.find(one => one.card === (comparisonChoice.id === comparisonId ? comparisonChoice.card : null)) ?? comparison.attempt : null
  const comparisonLetters = new Map(comparisonTimeline?.rows.flatMap(row => {
    const seat = seats.find(one => one.record.id === row.seat)
    return seat && row.attempt ? [[seat.key, row.attempt.replace(/^Attempt /, '')] as const] : []
  }) ?? [])
  const comparisonKeeps = new Map(comparison?.kind === 'picked' ? [...comparison.keeps].flatMap(([card, keep]) => {
    const row = comparisonTimeline?.rows.find(one => one.card === card)
    const seat = seats.find(one => one.record.id === row?.seat)
    const selected = mergeReceipt?.card ?? chosenAttempt?.card
    return seat ? [[seat.key, selected === undefined ? keep : card === selected ? 'kept' as const : 'not-kept' as const] as const] : []
  }) : [])
  const [pickingComparison, setPickingComparison] = useState<string | null>(null)
  /* Opened at a waiting decision (an Inbox alert): the Side by side choice opens its picker over the attempts; any
     other card is shown on the board, where its menu answers it. */
  const decisionRequest = snapshot.teamFrameRequests[room]
  useEffect(() => {
    if (decisionRequest?.decision === undefined || !store.consumeTeamFrame(room, decisionRequest.serial)) return
    destination.current.chosen = true
    openDecision(decisionRequest.decision)
  })
  useEffect(() => {
    if (open !== 'side-by-side' || !flowExecution) return
    void store.loadBoardEvidence(room)
  }, [store, room, open, flowExecution?.id, flowExecution?.rounds.map(one => `${one.n}:${one.state}:${one.cards.join(',')}`).join('|')])
  const stoppingSessions = new Set(overviewTimeline?.rows.filter(row => row.status === 'Stopping').flatMap(row => {
    const claim = intents.find(card => card.id === row.card)?.claim
    return claim ? [sessionKey(claim.runtime, claim.sessionId)] : []
  }) ?? [])
  // What the Overview can do about what needs you: the same requests the board and the docked approval make.
  const needsYouAnswers = useNeedsYouAnswers({ room, execution: flowExecution ?? null, cards: intents, pickAttempt: card => openDecision(card) })
  const memberOf = (key: SessionKey): TeamPeerInfo | null =>
    members.find((peer) => sessionKey(peer.runtime, peer.sessionId as SessionId) === key) ?? null

  /**
   * Every member with the four facts the rail draws, resolved once.
   *
   * Resolved here rather than inside the row so the *head* can count them: a
   * roster that says "2 here" and a rail that shows one working agent are two
   * readings of the same list, and they must not be able to disagree.
   */
  const savedSeatName = (seat: (typeof allSeats)[number]): string => (seat.key ? team?.nicknames?.[seat.key]
    ?? peers?.find(peer => sessionKey(peer.runtime, peer.sessionId) === seat.key)?.nickname : undefined) ?? seat.name
  const seatIdentity = (seat: (typeof allSeats)[number]) => [...(goal?.members ?? []), ...(goal?.pastMembers ?? [])].find(one => one.id === seat.record.id)
  const compactSeatName = (seat: (typeof allSeats)[number]): string => compactTeamSeatName(seat, allSeats, goal, savedSeatName)
  const roster = useMemo(
    () =>
      members.map((peer) => {
        const key = sessionKey(peer.runtime, peer.sessionId as SessionId)
        const runtime = snapshot.runtimes.find((one) => one.id === peer.runtime) ?? null
        /* Live where we have it. A turn starting or ending changes this and
           changes nothing the roster fetch depends on, so the roster's own
           `busy` is a snapshot that goes stale the moment it is read. For a
           conversation this renderer has open, the session map is the truth and
           updates itself; for one it has never opened, the host's answer is all
           there is. */
        const live = snapshot.sessions.get(key)
        const seat = seats.find(one => one.key === key)!
        const health = snapshot.healthByRuntime[peer.runtime]
        /* What this agent is on *right now*, from the board — not the last
           thing it said. That is what makes the rail answer the question
           without anything being opened.

           Both halves of the identity: session ids are unique per runtime,
           not globally, so matching the id alone put one claimed intent on
           two agents' rows the moment two runtimes minted the same id — and
           only one of them held it. */
        const onTask =
          intents.find(
            (one: Intent) =>
              one.state === 'claimed' &&
              one.claim?.sessionId === peer.sessionId &&
              one.claim?.runtime === peer.runtime,
          ) ?? null
        return {
          peer,
          ...(health?.state === 'unavailable' ? { unavailable: health.message } : {}),
          displayName: compactSeatName(seat),
          key,
          runtime,
          here: peer.here,
          brand: runtime ? brandForRuntime(runtime) : null,
          /* The runtime's shared brand tint, matching its other tiles. */
          tint: runtimeTint(snapshot.runtimes.find(info => info.id === peer.runtime)),
          /* A seat whose turn is only saying its last words after its card was answered is done, as the board and
             the Run already say: the overview reads that from the cards, so the roster and the composer's count
             do not lag them (UX round 12-15). */
          busy: peer.here && (live ? isBusy(live) : peer.busy) && !(overview.seats.find(one => one.seat === seat?.record.id)?.done ?? false),
          done: overview.seats.find(one => seats.find(seat => seat.record.id === one.seat)?.key === key)?.done ?? false,
          /* Whether this member can use the board at all. HarnessDesk's tools
             reach an agent through a server the agent has to accept; one that
             refused it can see nothing here and can claim nothing. That used to
             be discoverable only by an agent trying and being refused — the
             person watched an empty board and had no way to learn the door was
             locked. */
          canUseBoard: runtime?.capabilities?.pluginTools !== false,
          /* And whether it has ever actually used them. The line above is the
             runtime's claim about itself; this is evidence. A member that
             advertised the tools, described them back accurately, and could not
             invoke one is why both are on the row: it read as able, took
             nothing, and nothing on screen said why. Only said once there has
             been something to take — a member that has done nothing on an empty
             board has proved nothing either way.

             And only about a member that is *here*: the evidence is what this
             run has seen, so a member nobody has opened this run has proved
             nothing either way by definition. Without the gate, the first
             launch of the day accused every member of every room of ignoring
             a board it had never been shown.

             And never about a member currently on a task: a claimed card is
             proof it can take work, and the accusation must not replace the
             task that disproves it (#375). */
          idleOnBoard:
            peer.here &&
            runtime?.capabilities?.pluginTools !== false &&
            peer.usedBoard === false &&
            !onTask &&
            (intents.length > 0 || entries.length > 0),
          onTask,
          /* The open conversation's own title comes first and the host's roster
             second: the roster is fetched when membership changes, and a rename
             does not change membership, so reading the roster alone left a
             conversation renamed while the room was open wearing its old name
             until something else moved. */
          title: live?.title ?? peer.title ?? null,
          ceiling: seatCeilingOf(live?.settings, snapshot.flowRuns.get(room) ?? [], peer.runtime, peer.sessionId),
        }
      }),
    [
      members,
      goal,
      seats,
      overview,
      snapshot.runtimes,
      snapshot.healthByRuntime,
      snapshot.sessions,
      snapshot.accountsByRuntime,
      snapshot.accountPrefs,
      snapshot.flowRuns,
      room,
      intents,
      entries.length,
    ],
  )

  /* New comparisons follow their attempt Seats as they arrive, until a
     person navigates or arranges a tile. An agent judge stays off this grid.
     Outside that default, removing the last tile returns to Chat. */
  useEffect(() => {
    if (open !== 'side-by-side') return
    if (opensOnAttempts && !destination.current.chosen) {
      const role = flowExecution?.document.format === 'agents' ? raceRoleId(flowExecution.document.flow) : null
      const attempts = seats.filter(seat => seat.record.role === role && !seat.record.closed)
      const keys = (attempts.length ? attempts.map(seat => seat.key) : roster.map(member => member.key)).slice(0, MAX_TILES)
      if (keys.some(key => !grid.tiles.includes(key))) setGrid(keys.reduce((state, key) => placeTile(state, key), grid))
      return
    }
    if (grid.tiles.length === 0) setOpen('room')
  }, [open, grid.tiles.length, opensOnAttempts, roster, seats, flowExecution])

  /* Every answer about who is in the room, not only the first: a member can
     leave from elsewhere — another window, the room's own Goal wrapping —
     and its tile must not outlive its membership. `peers` is null until the
     room has answered, and an unanswered room says nothing about anyone. */
  useEffect(() => {
    if (peers === null) return
    const present = new Set(roster.map((member) => member.key))
    setGrid((was) => forgetMissing(was, present))
    // A member opened on its own who has left takes the body back to the chat. A stopped Seat has not left: its
    // conversation is kept, and is what its row opens.
    const kept = new Set(seats.map((seat) => seat.key))
    setOpen((was) =>
      isFramePage(was) || was === 'side-by-side' || present.has(was as SessionKey) || kept.has(was as SessionKey) ? was : 'room',
    )
  }, [peers, roster, seats])

  /* The page's name: the Goal's own (`goalName` — for a trigger's Goal, its
     subject, "Issue #42", never the trigger's id the chip beside it already
     answers for), then the room's. Never the placeholder word "Room" for the
     beat before the board answers — a name that reads as real and then
     changes is worse than none. */
  const fullTitle = goal ? goalName(goal.goal) : team?.name ?? ''
  const title = fullTitle.match(/^.*?[.!?](?:\s|$)/)?.[0].trim() ?? fullTitle
  /**
   * The one member (if any) a runtime is waiting on a person for, in room
   * order — the header's own state chip pulses for this, the room's chat
   * carries its live line, and the composer's own slot is this member's
   * `Approvals`, not the room's plain one. A room rarely holds two pending
   * approvals at once; where it does, the first in roster order is shown and
   * the rest wait their turn exactly as they would in that member's own pane.
   */
  const pendingApproval = roster.find((one) => snapshot.approvals.some((entry) => entry.key === one.key)) ?? null
  /**
   * The header's own single state chip: what this Goal's run is doing right
   * now, in the same words as the details panel. `FlowRunStatus` used to draw a second chip under this one, in
   * a wordier vocabulary that never actually disagreed with it; it draws
   * neither now.
   */
  /* A trigger's own named waits count as a person being needed exactly as a
     member's approval does — a held message, a held action, a question —
     and a budget stop is a stop, whatever the run's own record says yet. */
  const personWaits = openTriggerWaits(originStatus).filter((wait) => wait.waitingOn.kind === 'person')
  /**
   * Everything beyond a member's own pending approval that makes this Goal
   * read "Needs you" — a named person-kind wait, the Goal's own activity, or
   * a stalled run. One rule, read by the header's chip below and handed to
   * the live line (`Room` → `RoomLiveLine`) as `needsYou`, so a stop reason
   * never shows on the live line while the header has already moved past it
   * to "Needs you" — the two surfaces disagreeing about the same run is
   * exactly the bug this constant exists to close.
   */
  // A stopped seat whose move is asked waits on the person as surely as an
  // approval does, though the run's own record knows nothing of it — and a
  // Seat's usage-limit card waiting for its answer is such a card (#2317).
  const seatAsked = (seat: { readonly key: string }) => snapshot.seatCarryOn.get(String(seat.key))?.state === 'asked'
  const needsSeat = teamNeedsSeat(goal, team, flowExecution)
  const needsYou = needsSeat || Boolean(overview.run?.needsYou) || personWaits.length > 0 || roster.some(seatAsked) || goal?.activity === 'needs-you' || flowExecution?.state === 'stalled' || (flowExecution?.end?.kind === 'unrouted' && !endedOnPersonAnswer(flowExecution)) || flowExecution?.end?.kind === 'budget' || seats.some(seatAsked)
  // That question is answered on the seat's own card above the list, so the
  // list does not ask it a second time.
  // A claim nobody is working on says why and offers its card, never only "Review the Board": the peer list is the
  // host's own test for it, and before that answers only a cause the window can see counts (`lib/stranded.ts`).
  const leftBehind = cardsLeftBehind(runs)
  const stranded = goal?.activity === 'needs-you' && team ? strandedCards(team.intents.filter(card => !leftBehind.has(card.id)), Date.now(), {
    runtimes: snapshot.runtimes, readiness: info => readinessOfRuntime(info, snapshot),
    seats: [...goal.members, ...(goal.pastMembers ?? [])],
  }, peers ? claim => peers.some(peer => peer.here && peer.runtime === claim.runtime && peer.sessionId === claim.sessionId) : null) : []
  const attentionRows = overviewAttention(overview, { needsYou, needsSeat, runReason: flowExecution?.reason ? runReasonWords(flowExecution.reason, flowExecution.document.flow.rules) : null, personWaits: personWaits.map(wait => ({summary: wait.waitingOn.label})), stranded,
    run: flowExecution ? teamRunStory(flowExecution, intents, overview.run) : null })
    .filter(row => !(row.kind === 'seat' && seats.some(seat => seat.record.id === row.seat && seatAsked(seat))))
  // Compatibility Teams can have a live requester before a durable Seat record arrives.
  // It is the same request store the Room and each conversation answer.
  for (const entry of snapshot.approvals) {
    if (!roster.some(member => member.key === entry.key) && !allSeats.some(seat => seat.key === entry.key)) continue
    if (attentionRows.some(row => row.kind === 'request' && row.item.sessionKey === entry.key && row.item.approval === entry.approval.id)) continue
    attentionRows.push({ kind: 'request', item: { kind: entry.approval.type === 'userInput' || entry.approval.type === 'elicitation' ? 'question' : 'approval',
      seat: null, card: null, summary: 'A request is waiting for your reply', since: entry.approval.requestedAt,
      sessionKey: entry.key, approval: entry.approval.id } })
  }
  const runHold = flowExecution?.state === 'running' ? flowExecution.intake?.heldFor : null
  const runState: { readonly label: string; readonly tone: Tone; readonly pulse: boolean } | null = !goal
    ? null
    : record ? { label: 'Wrapped', tone: 'success', pulse: false }
    : pendingApproval || needsYou
      ? { label: 'Needs you', tone: 'warning', pulse: true }
      : goal.goal.state === 'wrapped' || goal.goal.state === 'wrapping' || (goal.activity === 'ready-to-wrap' && !flowExecution) || (flowExecution?.state === 'settled' && !endedOnPersonAnswer(flowExecution))
        ? { label: 'Done', tone: 'success', pulse: false }
        // A Run the person's own answer ended ("disagree" on a plan) settled on the record, but it stopped there: not Done.
        : flowExecution?.state === 'stopped' || (flowExecution && endedOnPersonAnswer(flowExecution)) || originStatus?.budget?.stop
          ? { label: flowExecution?.state === 'stopped' && stoppingSessions.size ? 'Stopping' : 'Stopped', tone: 'neutral', pulse: false }
          : runHold ? { label: 'Paused', tone: 'neutral', pulse: false } : { label: 'Running', tone: 'info', pulse: false }
  /* Matched on everything a person might type: the room name, the harness, the
     model, the conversation's own title. A filter that only matched the
     nickname would be useless in the room it exists for — four Cursor
     conversations, told apart by model. */
  const needle = filter.trim().toLowerCase()
  const shown = needle
    ? roster.filter((one) =>
        [one.peer.nickname, one.peer.agent, one.peer.model, one.title]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(needle),
      )
    : roster
  /* Whether the board caution belongs to the group rather than to each row:
     every row shown would say it, so it is said once above them. */
  const idleShared = shown.length > 1 && shown.every((member) => member.idleOnBoard)

  // PR evidence is shared by every Team page and persistent Details.
  useEffect(() => { void store.loadBoardEvidence(room).catch(() => undefined) }, [store, room])
  const detailsRun = timelineRun ?? flowExecution
  const pullRequest = runPullRequest(open === 'run' || open === 'overview' ? timelineRun : flowExecution, snapshot.boardEvidence.get(room))
  const findingCount = isRecord(goal) && goal?.receipt?.findings
    ? goal.receipt.findings.findings.length
    : snapshot.findings.get(room)?.totals?.all ?? snapshot.findingRuns.get(flowExecution?.id ?? '')?.open
  const toggleSideBySide = () => {
    if (open === 'side-by-side') return show(selectedPage.current)
    if (roster.length === 0) return
    if (grid.tiles.length === 0) {
      const role = opensOnAttempts && flowExecution?.document.format === 'agents' ? raceRoleId(flowExecution.document.flow) : null
      const attempts = role ? seats.filter(seat => seat.record.role === role && !seat.record.closed) : []
      const keys = (attempts.length ? attempts.map(seat => seat.key) : roster.map(member => member.key)).slice(0, MAX_TILES)
      setGrid(keys.reduce((state, key) => placeTile(state, key), grid))
    }
    show('side-by-side')
  }
  const triggerSourceTitle = triggerControl.view?.definition
    ? teamTriggerLabel(originStatus, triggerControl.view)
    : triggerControl.view?.reason ?? (triggerControl.ready ? undefined : triggerControl.problem ?? 'Trigger declaration is being read')

  const teamChangesRefusal = teamChangesUnavailable(snapshot, room)
  const workOpen = open === 'overview' || open === 'run'
  const pendingReplies = attentionRows.filter(row => row.kind === 'request' && row.item.kind !== 'card').length
  const chatCount = held + pendingReplies
  const chatCountTitle = [pendingReplies ? `${pendingReplies} pending ${pendingReplies === 1 ? 'reply' : 'replies'}` : null, held ? `${held} held ${held === 1 ? 'message' : 'messages'}` : null].filter(Boolean).join(' · ') || undefined
  const teamTabs: TopBarTab[] = [
    { value: 'overview', label: 'Work', run: () => show('overview') },
    { value: 'board', label: 'Tasks', count: intents.length || undefined, run: () => show('board') },
    { value: 'room', label: 'Chat', count: chatCount || undefined, run: () => show(chatLayout.current === 'side-by-side' ? 'side-by-side' : 'room') },
  ]
  useTopBar(mainOwner, {
    lead: <WindowControls />,
    compact: { lead: <WindowControls history={false} />, more: close => <><WindowControls menu close={close} /><WorkTools menu close={close} changesRefusal={teamChangesRefusal} /></> },
    place: sanitizeText(title), placeTitle: sanitizeText(fullTitle), state: runState ? <Dot tone={runState.tone} pulse={runState.pulse} title={runState.label} aria-label={runState.label} /> : undefined,
    placeMenu: close => actions.items(close, pullRequest && <MenuItem icon={<PullRequestIcon />} label="Open pull request" onSelect={() => { void openExternal(pullRequest.url); close() }} />),
    tools: <WorkTools changesRefusal={teamChangesRefusal} />,
    terminal: true,
    more: close => <>
      {(triggerKind || runs.length > 0) && <MenuItem icon={<ClockIcon />} label="Run history" onSelect={() => { setChosenRun(null); show('runs'); close() }} />}
      {goal?.receipt && <MenuItem icon={<IssueIcon />} label="Receipt" onSelect={() => { show('receipt'); close() }} />}
      <MenuItem icon={<ExpandIcon size={16} />} label="Fill the window" onSelect={() => { store.zoomPanel('main', 'window'); close() }} />
    </>, corner: sidebarPlacement(snapshot) !== 'column',
  }, Boolean(mainOwner))

  const detailsAt = detailsRun?.target ? detailsRun.target.kind !== 'diff' && detailsRun.target.head
    ? [detailsRun.target.head, detailsRun.target.label].filter(Boolean).join(' on ') : detailsRun.target.label
    : (!detailsRun || detailsRun.id === flowExecution?.id) ? goal?.goal.at ?? null : null
  const detailsPullRequest = runPullRequest(detailsRun, snapshot.boardEvidence.get(room))
  const earlierRun = !!detailsRun && detailsRun.id !== flowExecution?.id
  const recorded = record || earlierRun || Boolean(continuation)
  const detailsSeatCosts = detailsRun ? runSeatCosts(detailsRun, allSeats.map(seat => ({
    id: seat.record.id, cost: teamSeatCost({ team: room, report: report?.goal === room ? report : null }, seat.record.id,
      snapshot.runtimes.find(info => info.id === seat.record.session?.runtime)?.capabilities.metered),
  }))) : null
  const detailsInput: RunTimelineInput | null = detailsRun ? {
    execution: detailsRun, cards: intents, sessions: snapshot.sessions,
    evidence: snapshot.boardEvidence.get(room), findings: snapshot.findings.get(room)?.rows,
    findingRun: snapshot.findingRuns.get(detailsRun.id), publicationOn: goal?.goal.findingPublication !== false,
    origin: runOrigin(detailsRun, goal?.goal.origin.kind),
    attempts: checkAttempts.attempts, incompleteAttempts: checkAttempts.incomplete,
    wrapWaits: wrapWaits && detailsRun.id === flowExecution?.id,
  } : null
  const runChooser = runs.length > 1 ? <NativeSelect controlSize="compact" aria-label="Run in Details"
    value={detailsRun?.id} onChange={event => setChosenRun(event.target.value)}>
    {runs.map((one, index) => <option key={one.id} value={one.id}>Run {index + 1}</option>)}
  </NativeSelect> : undefined
  const historicalSeats = earlierRun ? (detailsSeatCosts?.ids ?? []).map(id => {
    const seat = [...(goal?.members ?? []), ...(goal?.pastMembers ?? [])].find(one => one.id === id)
    const kept = goal?.receipt?.members?.find(one => one.seat === id)
    const session = seat?.session ?? kept?.session ?? goal?.receipt?.answers.find(one => one.seat === id)?.session
    const role = detailsRun.rounds.find(one => one.seats.includes(id))?.role
    return { id, name: sanitizeText(seat?.agent?.name ?? kept?.agent ?? seat?.seatLabel ?? kept?.seatLabel ?? role ?? id),
      key: session ? sessionKey(session.runtime, session.sessionId) : null }
  }) : []
  const seatRows: SeatListRow[] = seatsInOrder.map(seat => {
    const member = seat.key ? roster.find(one => one.key === seat.key) : undefined
    const key = seat.key
    const stopped = seat.record.closed != null
    // A Run that is stopped closes every Seat it had. One whose cards were all done had finished before that.
    // The seating itself says who held a card last: a Seat that took over from one out of quota is only added to its round.
    const cards = stopped ? runs.flatMap(run => run.rounds.flatMap(round => round.cards.filter((card, index) =>
      (run.operations.find(one => one.kind === 'seat' && one.card === card)?.seat ?? round.seats[index]) === seat.record.id))) : []
    const finished = cards.length > 0 && cards.every(id => intents.find(one => one.id === id)?.state === 'done')
    const stoppedReason = stopped ? 'This Seat is stopped. Open its conversation to read the kept history.' : undefined
    const refusal = key === null ? 'Conversation not kept' : member?.unavailable
    const nickname = member?.peer.nickname ?? seat.name
    const name = compactSeatName(seat)
    const runtimeInfo = snapshot.runtimes.find(info => info.id === seat.record.session?.runtime)
    const runtimeName = runtimeInfo?.presentation.name
    const missingRuntime = key !== null && !stopped && !runtimeInfo
    const savedModel = goal?.receipt?.members?.find(one => one.seat === seat.record.id)?.model
      ?? (stopped ? recordedSeatModel([...(goal?.members ?? []), ...(goal?.pastMembers ?? [])].find(one => one.id === seat.record.id)?.seatLabel, runtimeName) : null)
    const model = missingRuntime ? null
      : liveSeatModel(seat) ?? (savedModel ? sanitizeText(savedModel) : member ? seatModelName(member.peer.runtime, member.peer.model) : null)
    // A Seat that has stopped is no longer in the roster, and still has the agent it ran on.
    const brand = member?.brand ?? (runtimeInfo ? brandForRuntime(runtimeInfo) : null)
    return {
      id: seat.record.id, selected: open === key, name,
      // What it is here for, unless its name already says so; then what it runs on. The rest is in `context` and on its card.
      detail: missingRuntime ? RUNTIME_NOT_ADDED : [seat.role && stepName(sanitizeText(seat.role)), model, runtimeName]
        .find(one => one && !name.toLowerCase().startsWith(one.toLowerCase())) ?? '',
      wrapDetail: missingRuntime,
      mark: <MemberCard entry={member ?? null} side="bottom">{brand ? <BrandMark brand={brand} size={16} /> : <AgentIcon size={16} />}</MemberCard>,
      context: nickname + ' · ' + (member ? [snapshot.runtimes.find(info => info.id === member.peer.runtime)?.presentation.name ?? 'Agent', model, member.ceiling ? seatCeilingWords(member.ceiling.ceiling) : null].filter(Boolean).join(' · ') + [
        !member.canUseBoard ? 'cannot take jobs — tools not reachable' : member.peer.inbound !== 'accept'
          ? member.peer.inbound === 'hold' ? 'messages held' : 'messages refused' : member.onTask ? `#${member.onTask.id} ${member.onTask.title}`
          : member.idleOnBoard && !idleShared ? 'has not used the board' : !member.here ? 'not open — a message opens it' : null,
        member.title && member.title !== member.peer.nickname && (member.title !== member.onTask?.title || member.peer.inbound !== 'accept' || !member.canUseBoard) ? member.title : null,
        !member.here && member.onTask ? 'not open — a message opens it' : null,
      ].filter(Boolean).map(one => ` · ${one}`).join('') : [runtimeName, model].filter(Boolean).join(' · ') || (seat.role ?? 'Recorded Seat')),
      state: record ? 'Recorded' : missingRuntime ? 'Unavailable' : key && (snapshot.approvals.some(one => one.key === key) || seatAsked({ key })) ? 'Needs you' : finished ? 'Done' : stopped ? 'Stopped' : member?.busy ? 'Working' : member?.done ? 'Done' : member && !member.here ? 'Not open' : 'Idle',
      open: () => { if (key) show(key) }, watch: () => { if (key) watch(key) },
      message: () => { if (key) { show('room'); setAddressedSeat(key) } },
      inbound: member?.peer.inbound ?? 'accept', setInbound: mode => { if (key) setInbound(key, mode) },
      stop: stopped ? undefined : () => setStoppingSeat(seat.record.id), remove: () => { if (key) leave(key) }, refusal,
      // A stopped Seat or a wrapped Team refuses every action but reading, for one reason the menu says once.
      actionsRefusal: stoppedReason ?? (record ? RECORD_REASON : undefined),
      watchRefusal: key && !canPlace(grid, key) ? 'No tile is free; unpin one first' : undefined,
      messageRefusal: missingRuntime ? RUNTIME_NOT_ADDED : undefined,
      removeRefusal: !goal ? 'This compatibility room is read-only' : undefined,
    }
  })
  // Asked of one open Seat; it leaves the question on its own once the Seat is closed or the Team is wrapped.
  const seatToStop = record ? undefined : seatsInOrder.find(seat => seat.record.id === stoppingSeat && seat.record.closed == null)
  const stopSeatQuestion = goal && seatToStop && (() => {
    const session = seatToStop.record.session
    const held = intents.find(card => card.state !== 'done' && card.state !== 'abandoned' &&
      session && card.claim?.runtime === session.runtime && card.claim.sessionId === session.sessionId)
    return <StopSeatDialog key={seatToStop.record.id} name={compactSeatName(seatToStop)}
      busy={roster.find(one => one.key === seatToStop.key)?.busy ?? false}
      interrupt={snapshot.runtimes.find(info => info.id === session?.runtime)?.capabilities.interrupt === true}
      card={held && (flowExecution?.state === 'running' || flowExecution?.state === 'stalled') && flowExecution.rounds.some(round => round.cards.includes(held.id)) ? held.id : null}
      onStop={() => store.stopSeat(goal.goal.id, seatToStop.record.id)} onClose={() => setStoppingSeat(null)} />
  })()
  const restoreSeatRuntimes = seatRows.some(row => row.detail === RUNTIME_NOT_ADDED)
    ? <Button variant="link" size="inline-link" onClick={openAddRuntime ?? openRuntimes}>Add a runtime</Button> : null
  const filteredSeats = seatRows.filter(one => !needle || `${one.name} ${one.detail} ${one.context ?? ''}`.toLowerCase().includes(needle))
  const filteredHistory = historicalSeats.filter(one => !needle || one.name.toLowerCase().includes(needle))
  const seatCount = earlierRun ? historicalSeats.length : seatRows.length
  const attention = !recorded && detailsRun && (pendingApproval || needsYou) ? attentionRows[0] : undefined
  const detailState = detailsRun && runStateWord(detailsRun, false, Boolean(continuation))
  const sourceSubject = originStatus && originSubject(originStatus)
  const triggerState = triggerControl.view && (triggerControl.view.armed && triggerControl.prefs?.paused ? 'Paused'
    : ({ armed: 'Armed', off: 'Off', changed: 'Changed', refused: 'Refused', paused: 'Paused' } as const)[triggerControl.view.state])
  const runWord = detailsRun ? recorded ? 'Recorded' : runState?.label ?? detailState ?? 'Recorded' : 'No Run'
  // The page says what waits; the column names the state and keeps the reason on hover.
  const waits = attention ? sanitizeText(attention.kind === 'request' ? attention.item.summary : attention.reason ?? attention.title)
    : !recorded && runWord === 'Paused' && runHold ? sanitizeText(runHold) : null
  useWorkDetails(mainOwner, <ToolBody>
    <ToolSection label="Run" fold defaultOpen value={<StateMark>{runWord}</StateMark>} valueTitle={waits ? `${runWord}: ${waits}` : runWord}>
      <TeamRunFacts input={detailsInput} number={detailsRun ? runs.findIndex(one => one.id === detailsRun.id) + 1 : 0}
        chooser={runChooser} at={detailsAt}
        continuesNumber={detailsRun?.continues ? runs.findIndex(one => one.id === detailsRun.continues) + 1 || undefined : undefined}
        flowFile={detailsRun && <RunFlowFile root={goal?.goal.root ?? null} name={detailsRun.document.flow.name} flow={detailsRun.document.format === 'agents' ? detailsRun.document.flow : undefined} compact />}
        originNote={!earlierRun && originStatus ? originHoverWords(originStatus, triggerSourceTitle) : undefined}
        originAction={!earlierRun && originStatus?.url ? <Button variant="link" size="inline-link" onClick={() => void openExternal(originStatus.url!)}>Open</Button> : undefined}
        recordedResult={recorded ? detailState ?? undefined : undefined}
        pullRequest={detailsPullRequest} cost={detailsSeatCosts?.summary}
        trigger={!earlierRun && triggerKind ? <>
          <span title={originStatus ? originHoverWords(originStatus, triggerSourceTitle) : triggerSourceTitle}>{teamTriggerLabel(originStatus, triggerControl.view, true)}</span>
          {sourceSubject && <Text as="span" role="meta"> · {originStatus.source === 'pull-request' ? 'Pull request' : 'Issue'} {sourceSubject}</Text>}
          {!recorded && triggerState && <Text as="span" role="meta"> · {triggerState}</Text>}
          {!recorded && triggerControl.view?.reason && <Text as="span" role="meta"> · {sanitizeText(triggerControl.view.reason)}</Text>}
          {originStatus?.url && <Button variant="link" size="inline-link" onClick={() => void openExternal(originStatus.url!)}>Open</Button>}
        </> : undefined} />
    </ToolSection>
    <ToolSection label="Seats" fold defaultOpen={seatCount > 0} value={recorded ? `${seatCount} · Read only` : seatCount}
      action={!earlierRun && <Button variant="ghost" size={seatCount === 0 && goal && !record ? 'sm' : 'icon-sm'} edge="end" aria-label="Seat an Agent in this Team"
        disabled={record || !goal} title={record ? RECORD_REASON : !goal ? 'This compatibility room is read-only' : undefined}
        onClick={() => setAdding(true)}><PlusIcon />{seatCount === 0 && goal && !record ? 'Seat an agent' : null}</Button>}>
      {(seatCount > 4 || needle) && <ToolBodyControls><PanelFilter value={filter} onChange={setFilter} placeholder="Filter Seats" /></ToolBodyControls>}
      {restoreSeatRuntimes ?? (!recorded && idleShared && <ToolProse variant="note">None of these agents has used the board yet.</ToolProse>)}
      {seatCount > 0 && (earlierRun ? filteredHistory : filteredSeats).length === 0 && <EmptyState variant="inline" title={`No seat matches “${filter.trim()}”.`} />}
      {earlierRun ? <ListRows surface="panel">{filteredHistory.map(seat => <ListRow key={seat.id} size="sm"
        lead={<AgentIcon />} title={seat.name} wrapTitle trail={seat.key ? <Button variant="link" size="inline-link"
          onClick={() => show(seat.key!)}>Open</Button> : <Text role="meta">Recorded</Text>} />)}</ListRows> : <SeatList rows={filteredSeats} />}
    </ToolSection>
  </ToolBody>, Boolean(mainOwner))

  useTopBarView(mainOwner, {
    view: { label: open === 'side-by-side' ? 'Split' : 'Together', content: close => <Menu close={close}>
      <MenuItem label="Together" selected={open === 'room'} onSelect={() => { show('room'); close() }} />
      <MenuItem label="Split" selected={open === 'side-by-side'}
        disabled={record ? RECORD_REASON : roster.length === 0 ? 'There are no conversations to watch' : false}
        onSelect={() => { if (open !== 'side-by-side') toggleSideBySide(); close() }} />
    </Menu> },
  }, Boolean(mainOwner) && (open === 'room' || open === 'side-by-side'))

  useLayoutEffect(() => {
    if (open !== 'room' || !addressedSeat || !chatComposer.current) return
    chatComposer.current.address(addressedSeat)
    setAddressedSeat(null)
  }, [open, addressedSeat, pendingApproval?.key])

  const openRecordedCard = (card: number): void => {
    const execution = flowExecution?.rounds.some(round => round.cards.includes(card)) ? flowExecution
      : [...runs].reverse().find(run => run.rounds.some(round => round.cards.includes(card)))
    const timeline = execution === flowExecution ? overviewTimeline : execution ? runTimelineOf(heldClient, execution, {
      sessions: snapshot.sessions, evidence: snapshot.boardEvidence.get(room), waitingSeats,
    }) : null
    const row = timeline?.rows.find(row => row.card === card && ['card', 'person', 'check'].includes(row.kind))
    if (!execution || !row) {
      setBoardTarget({ room, card })
      show('board')
      return
    }
    setChosenRun(execution.id)
    setSelectedRunRows(was => new Map(was).set(execution.id, row.id))
    show('overview')
    store.chooseWorkTool('details', 'run-details')
  }
  /* A card a Team waits on the person for, opened where it is answered, from whatever view is showing: an Inbox alert
     or a #card link in Chat (sam-45). A choice between attempts opens its picker over this view; a step answered in
     words opens Work with its decision in Details; any other card opens as it always did. */
  const [deciding, setDeciding] = useState<{ room: string; card: number } | null>(null)
  const openDecision = (card: number): void => {
    if (comparison?.kind === 'waiting' && comparison.card.id === card) {
      setPickingComparison(comparison.id)
      return
    }
    const intent = intents.find(one => one.id === card)
    const execution = runs.find(run => run.rounds.some(round => round.cards.includes(card))) ?? flowExecution
    const door = intent && stepDoor(intent, execution)
    if (door && door.kind !== 'answer') {
      setDeciding({ room, card })
      return
    }
    openRecordedCard(card)
  }
  const [decidingFindings, setDecidingFindings] = useState<{ room: string; run: string } | null>(null)
  const findingDecision = decidingFindings?.room === room ? snapshot.findingRuns.get(decidingFindings.run) : undefined
  // Its review rounds ended without an answer: at their limit, with nothing new, or in repairs that keep failing.
  const stoppedForPerson = Boolean(flowExecution?.findings?.stopped)
  useEffect(() => {
    if (findingDecision && !findingDecision.pendingExceptions.length && !stoppedForPerson) setDecidingFindings(null)
  }, [findingDecision, stoppedForPerson])
  const canDecideFindings = (run: string): boolean => {
    const view = snapshot.findingRuns.get(run)
    return !record && run === flowExecution?.id && Boolean(view && !view.undecidable && view.waitingFindings?.length)
  }
  const canDecideRun = (run: string): boolean => {
    const view = snapshot.findingRuns.get(run)
    return !record && run === flowExecution?.id && stoppedForPerson && Boolean(view && !view.undecidable && !view.pendingExceptions.length)
  }
  const openFindingsDecision = (run: string) => setDecidingFindings({ room, run })
  const decidingCard = deciding?.room === room ? intents.find(one => one.id === deciding.card) : undefined
  const decidingStep = decidingCard ? flowStepOf(decidingCard, undefined, runs) : null
  const decidingDoor = decidingCard && decidingStep?.run ? stepDoor(decidingCard, runs.find(run => run.id === decidingStep.run)) : null
  // A stopped seat's question goes first on Work: over the summary, or over the Flow while a Run draws one.
  const seatNotices = <>{restoreSeatRuntimes}<SeatCarryOnNotices seats={seats.map(seat => ({ key: seat.key, name: overview.seats.find(row => row.seat === seat.record.id)?.name ?? seat.name }))} onOpen={key => show(key)} /></>
  const overviewSeats = new Map(overview.seats.map(row => [row.seat, row]))
  const workSeats = seatsInOrder.flatMap(seat => {
    const current = overviewSeats.get(seat.record.id)
    if (current) return [current]
    return hasConversation(seat) ? [] : [{ seat: seat.record.id, name: seat.name, role: seat.role, card: null, round: null,
      state: 'idle' as const, reason: 'Conversation not kept', doing: null, since: null, durationMs: null, cost: null, done: false }]
  })
  const workSummary = (
<TeamOverview pendingInChat defaultExpanded onTask={openRecordedCard} onSeatAgent={() => setAdding(true)} onBoardCard={card => { setBoardTarget({ room, card }); show('board') }}
              notices={timelineRun ? undefined : seatNotices} onChat={() => { const request = overview.needsYou.find(item => item.kind !== 'card'); show(pendingApproval ? 'room' : request?.sessionKey ?? 'room') }} compact={Boolean(timelineRun)} attention={attentionRows} uncheckedDone={goal?.uncheckedDone} onBoard={() => show('board')} model={{...overview,seats:workSeats}} unavailable={new Set(unlinked.map(seat=>seat.record.id))} answers={needsYouAnswers} onWrap={!record && goal?.activity === 'ready-to-wrap' && !wrapDisabled ? () => setWrapping(true) : undefined} onRun={() => { if (flowExecution) { setChosenRun(flowExecution.id); setSelectedRunRows(was => new Map(was).set(flowExecution.id, 'run')); store.chooseWorkTool('details', 'run-details') }; show('run') }}
              faces={seatFaces}
              metered={new Map(seats.flatMap(seat => {
                const runtime = snapshot.runtimes.find(one => one.id === seat.record.session.runtime)
                return runtime ? [[seat.record.id, runtime.capabilities.metered === true] as const] : []
              }))}
              runName={flowExecution?.document.flow.name}
              runNeedsYou={needsYou || Boolean(pendingApproval)}
              onFindings={goal ? () => show('findings') : undefined}
              onDecideFindings={flowExecution && canDecideFindings(flowExecution.id) ? () => openFindingsDecision(flowExecution.id) : undefined}
              runReason={flowExecution?.state === 'stalled' ? null : flowExecution?.reason}
              runRules={flowExecution?.document.flow.rules}
              runtimeNames={new Map(seats.flatMap(seat => {
                const runtime = snapshot.runtimes.find(one => one.id === seat.record.session.runtime)
                const model = liveSeatModel(seat)
                const label = model ? [runtime?.presentation.name, model].filter(Boolean).join(' · ')
                  : seatIdentity(seat)?.seatLabel?.trim() || runtime?.presentation.name
                return label ? [[seat.record.id, label]] : []
              }))}
              timeline={overviewTimeline}
              onStop={!record && flowExecution ? () => setStoppingRun(flowExecution.id) : undefined}
              statusLine={(now, includeRunReason) => <RoomLiveLine members={roster} snapshot={snapshot} now={now} triggerStatus={originStatus} flowExecution={flowExecution} needsYou={needsYou} room={room} includeRunReason={includeRunReason && flowExecution?.state !== 'stalled'} stoppingSessions={stoppingSessions} suppressWorking={Boolean(timelineRun)} stopSaidBelow={Boolean(timelineRun) && flowExecution?.end?.kind === 'stopped'} />}
              onOpen={id => { const seat = seats.find(one => one.record.id === id); if (seat) show(seat.key) }} />
  )

  return (
    <PaneSurface className={`${styles.pane} h-full`} data-slot="team-room">
      {actions.dialogs}
      {stopSeatQuestion}
      <PaneTabsRow title={title ? sanitizeText(title) : undefined} controls={<>
        {(open === 'board' || open === 'findings') && <span data-slot="task-navigation"><Button variant="ghost" size="sm"
          disabled={!goal} aria-label={`Findings${findingCount ? ` ${findingCount}` : ''}`} aria-pressed={open === 'findings'}
          title={!goal ? 'Findings are available for a Team with a goal' : undefined}
          onClick={() => show('findings')}>
          Findings{findingCount ? <Text role="meta" numeric>{findingCount}</Text> : null}
        </Button></span>}
        {flowExecution?.state === 'stalled' && (!workOpen || timelineRun?.id !== flowExecution.id) && <Button variant="ghost" size="sm"
          onClick={() => {
            if (canDecideFindings(flowExecution.id)) openFindingsDecision(flowExecution.id)
            else { setChosenRun(flowExecution.id); show('run') }
          }}>{canDecideFindings(flowExecution.id) ? 'Decide findings' : 'Review stopped Run'}</Button>}
        <WorkViewControlsOutlet owner={mainOwner} />
      </>}>
        <Tabs value={open === 'side-by-side' || singleMember ? 'room' : open === 'findings' ? 'board' : open === 'run' ? 'overview' : open}>
          <TabsList aria-label="Team views" data-look="quiet" scrollable className="justify-start">{teamTabs.map(tab => <TeamViewTab key={tab.value} tab={tab} title={tab.value === 'room' ? chatCountTitle : undefined} waiting={tab.value === 'room' && pendingReplies > 0}/>)}</TabsList>
        </Tabs>
      </PaneTabsRow>
      {workOpen && runs.length > 1 && <PaneColumn inset="reading"><NativeSelect aria-label="Choose a Run" value={timelineRun?.id ?? ''} onChange={event => setChosenRun(event.target.value)}>
        {runs.map((one, index) => <option key={one.id} value={one.id}>Run {index + 1}</option>)}
      </NativeSelect></PaneColumn>}
      {(open === 'runs' || open === 'receipt') && <PaneColumn inset="reading" className={styles.back}><Button variant="muted" size="sm" textEdge="start" aria-label="Back to Work" onClick={() => show('overview')}><ArrowLeftIcon />Work</Button></PaneColumn>}
      {adding && goal ? <AddMember room={room} root={root} onClose={() => setAdding(false)} /> : null}
      {/* Over whichever view is showing, so opening a decision never needs a trip through another tab first. */}
      {comparison?.kind === 'waiting' && pickingComparison === comparison.id && <PersonStepDialog key={comparison.id}
        room={room} intent={comparison.card} role={comparison.step} mode="review" onClose={() => setPickingComparison(null)} />}
      {findingDecision && (findingDecision.pendingExceptions.length || stoppedForPerson) ? <FindingDecision goal={room} view={findingDecision} onClose={() => setDecidingFindings(null)} /> : null}
      {decidingCard && decidingStep && <PersonStepDialog key={`decide-${decidingCard.id}`}
        room={room} intent={decidingCard} role={decidingStep} mode={decidingStep.review || decidingStep.unchanged ? 'review' : 'answer'}
        initialAnswer={decidingDoor?.kind === 'review' && decidingDoor.merge ? 'merged' : undefined} onClose={() => setDeciding(null)} />}
      {retryCheck && runs.some(one => one.id === retryCheck.run) && <RetryCheck run={retryCheck.run} card={retryCheck.card} onClose={() => setRetryCheck(null)} />}

      {goal ? <GoalHeader view={goal} coveredProblem={flowExecution?.reason ?? timelineRun?.reason} /> : null}
      {flowExecution ? <FlowRunStatus execution={flowExecution} checkRecovery={!workOpen} /> : null}
      {runs.map((execution, index) => {
        const failure = snapshot.flowStopProblems.get(execution.id)
        return failure ? <StopRunFailure key={execution.id} number={index + 1} message={failure.message}
          refusal={record ? RECORD_REASON : null} onRetry={() => setStoppingRun(execution.id)} /> : null
      })}
      {railTrouble?.room === room && <ToolPaneNotice tone="danger"><span role="alert">{railTrouble.message}</span></ToolPaneNotice>}

      {/* No inset reserved here, on purpose: a standing notice for the room
          lives inside `RoomComposer`'s own strip, below, over its composer —
          not above the page tabs or the reading side, which is why nothing in this
          split has to make room for one. */}
      <div className={styles.split}>
        <div className={styles.body} data-slot="room-body">
          {(triggerKind || open === 'runs') && <div hidden={open !== 'runs'} className={open !== 'runs' ? 'hidden' : 'flex min-h-0 min-w-0 flex-1 flex-col'}>
            <TeamRuns key={room} runs={runs} findings={snapshot.findingRuns} ledger={snapshot.findings.get(room)} origin={originStatus} triggerTeam={triggerKind} trigger={triggerControl}
              problem={runHistoryProblem?.room === room ? runHistoryProblem.message : runsReviewProblem?.room === room ? runsReviewProblem.text : timelineReadError ?? snapshot.findings.get(room)?.error ?? snapshot.findings.get(room)?.problem ?? null}
              onOpen={id => { setChosenRun(id); show('run') }} onEdit={() => store.openFile(`${goal!.goal.root}/.harnessdesk/triggers.yml`)}
              onRunVisibility={onRunReviewVisibility} waiting={!record && (pendingApproval || needsYou) ? flowExecution?.id : undefined} active={open === 'runs'} />
          </div>}
          {open === 'receipt' ? (
            // Its own scroll box, as the Runs and Overview tabs have: the body
            // clips, so a receipt taller than the pane lost its last lines.
            <Page width="wide" fill scroll>
              {goal?.receipt ? (
                <>
                  <GoalReceiptCost receipt={goal.receipt}>
                    {insight => <GoalReceipt receipt={goal.receipt!} root={goal.goal.root} faces={receiptFaces} onOpenFinding={setReceiptFinding} insight={insight} />}
                  </GoalReceiptCost>
                  <FindingCarry source={goal} />
                  {receiptFinding ? <FindingDetail goal={goal.goal.id} finding={receiptFinding} onClose={() => setReceiptFinding(null)} /> : null}
                </>
              ) : null}
            </Page>
          ) : workOpen && !timelineRun ? workSummary : open === 'runs' ? null : workOpen && timelineRun ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">

              <TeamRunView key={timelineRun.id} insight={report} execution={timelineRun} unified recordRequest={recordRequest} lead={seatNotices} introduction={timelineRun.id === flowExecution?.id ? workSummary : undefined}
                waitingSeats={waitingSeats}
                waiting={!record && !continuation && timelineRun.id === flowExecution?.id && (pendingApproval !== null || needsYou)}
                continued={Boolean(continuation)}
                continuationAction={continuation && <Button variant="outline" size="sm" onClick={() => setChosenRun(continuation.id)}>Open Run {runs.indexOf(continuation) + 1}</Button>}
                stopRefusal={record ? RECORD_REASON : undefined}
                onStop={!record && !continuation ? () => setStoppingRun(timelineRun.id) : undefined}
                continuesNumber={timelineRun.continues ? runs.findIndex(one => one.id === timelineRun.continues) + 1 || undefined : undefined}
                onDecideFindings={canDecideFindings(timelineRun.id) ? () => openFindingsDecision(timelineRun.id) : undefined}
                onDecideRun={canDecideRun(timelineRun.id) ? () => openFindingsDecision(timelineRun.id) : undefined}
                onRunAgain={goal?.goal.state === 'open' ? () => setAgain(timelineRun) : undefined}
                onWrap={!wrapDisabled ? () => setWrapping(true) : undefined}
                branchRoot={!record && goal?.goal.state === 'open' && timelineRun.id === flowExecution?.id ? goal.goal.cwd ?? goal.goal.root : undefined}
                onBoard={() => show('board')}
                onReviewCheck={() => { const check = timelineRun.operations.find(one => one.kind === 'check' && one.state === 'uncertain'); if (check?.card != null) setRetryCheck({ run: timelineRun.id, card: check.card }) }}
                origin={runOrigin(timelineRun, goal?.goal.origin.kind)}
                onOpenSeat={show} onPickAttempt={openDecision} number={runs.findIndex(one => one.id === timelineRun.id) + 1}
                model={runTimelineOf(heldClient, timelineRun, { continued: Boolean(continuation), sessions: snapshot.sessions, waitingSeats,
                  wrapWaits: wrapWaits && timelineRun.id === flowExecution?.id,
                  evidence: snapshot.boardEvidence.get(room),
                  findingRun: snapshot.findingRuns.get(timelineRun.id),
                  publicationOn: goal?.goal.findingPublication !== false,
                  findings: snapshot.findings.get(room)?.filter === 'all' ? snapshot.findings.get(room)?.rows : [],
                  origin: runOrigin(timelineRun, goal?.goal.origin.kind),
                  ...(checkAttempts.attempts ? { attempts: checkAttempts.attempts } : {}),
                  ...(checkAttempts.incomplete.size ? { incompleteAttempts: checkAttempts.incomplete } : {}),
                })}
                attempts={checkAttempts.attempts}
                incompleteAttempts={checkAttempts.incomplete}
                attemptsRead={checkAttempts.read}
                selectedRow={selectedRunRows.get(timelineRun.id) ?? null}
                onSelect={id => setSelectedRunRows(was => new Map(was).set(timelineRun.id, id))}
                doing={new Map(overview.seats.map(one => [one.seat, one.doing]))}
                pending={timelinePending}
                onRetry={() => setTimelineRead(was => was + 1)}
                drawFlow
                problem={snapshot.boardEvidenceFailed.has(room) ? 'Check evidence is unavailable.'
                  : timelineReadError ?? (runHistoryProblem?.room === room ? runHistoryProblem.message : null) ?? snapshot.findings.get(room)?.error ?? snapshot.findings.get(room)?.problem ?? (snapshot.findings.get(room)?.next ? 'More findings remain to be read.' : null)
                  ?? (checkAttempts.read === 'failed' ? 'Earlier attempts of a check could not be read.' : null)}
                faces={seatFaces}
                pullRequest={runPullRequest(timelineRun, snapshot.boardEvidence.get(room))} />
            </div>
          ) : open === 'board' ? (
            <TeamBoardPane room={room} {...(boardTarget?.room === room ? { focusCard: boardTarget.card } : {})} />
          ) : open === 'findings' ? (
            goal ? <GoalFindings goal={room} /> : null
          ) : open === 'side-by-side' && grid.tiles.length > 0 ? (
            mergeReceipt && attemptsShown !== mergeReceipt.run ? <ComparisonSummary
              title={choseOnly
                ? `You chose ${comparisonTimeline?.rows.find(one => one.card === mergeReceipt.card)?.attempt ?? 'an attempt'}`
                : `${comparisonTimeline?.rows.find(one => one.card === mergeReceipt.card)?.attempt?.replace(/^Attempt /, '') ?? 'The picked attempt'} is in ${sanitizeText(mergeReceipt.branch)}`}
              meta={<>
                {flowExecution?.startedAt != null && <span>{formatDuration(Math.max(0, mergeReceipt.at - flowExecution.startedAt))}</span>}
                <span>{comparisonCosts?.ids.length ?? seats.length} agents</span>
                <span>{comparisonCosts?.summary ?? 'Cost not recorded'}</span>
                <span>{new Date(mergeReceipt.at).toLocaleString(undefined, {dateStyle:'medium', timeStyle:'short'})}</span>
              </>}
              attempts={<>{mergeReceipt.note && <Banner measure="container">{sanitizeText(mergeReceipt.note)}</Banner>}<Rows>
                {comparisonTimeline?.rows.filter(one => one.attempt).map(one => {
                  const seat = allSeats.find(seat => seat.record.id === one.seat)
                  const peer = seat?.key ? memberOf(seat.key) : null
                  const runtimeName = snapshot.runtimes.find(runtime => runtime.id === seat?.record.session?.runtime)?.presentation.name
                  const agent = peer?.agent ?? runtimeName ?? seat?.name ?? one.attempt ?? 'Attempt'
                  const model = peer?.model ?? recordedSeatModel(seat && seatIdentity(seat)?.seatLabel, runtimeName)
                  const kept = one.card === mergeReceipt.card
                  return <Row key={one.id}
                    mark={<Chip size="sm" tone={kept ? 'brand' : 'neutral'}>{one.attempt?.replace(/^Attempt /, '')}</Chip>}
                    title={<>{sanitizeText(agent)}{model && ` · ${sanitizeText(model)}`} · {kept ? choseOnly ? 'chosen' : `${mergeReceipt.already ? 'approved, already in' : 'merged into'} ${sanitizeText(mergeReceipt.branch)}` : 'not kept'}</>}
                    desc={kept && choseOnly ? undefined : kept ? <>{shortSha(mergeReceipt.commit)}{one.change && <> · {one.change.files} {one.change.files === 1 ? 'file' : 'files'} · <ChangeStats added={one.change.added} removed={one.change.removed} /></>}</> : 'The attempt stays in this Run'}
                    control={<Button size="sm" variant="outline" onClick={() => {
                      setChosenRun(flowExecution!.id)
                      setSelectedRunRows(was => new Map(was).set(flowExecution!.id, one.id))
                      show('run')
                    }}>{kept && !choseOnly ? 'View change' : 'Open it'}</Button>}
                  />
                })}
              </Rows></>}
              checks={comparisonChecks?.length ? comparisonChecks.map(one => <Text key={one.id} role="meta" as="div">{one.on ? `${sanitizeText(one.on)}: ` : ''}{sanitizeText(one.title)} · {sanitizeText(one.status ?? 'Result not recorded')}</Text>) : null}
              judge={judgeReason ? <>
                <Text role="prose" as="div">“{sanitizeText(judgeReason)}”</Text>
                <Text role="meta">{choseOnly ? 'Chosen by a person' : mergeReceipt.already ? 'Approved by a person' : 'Merged by a person'}</Text>
              </> : comparison?.kind === 'picked' && comparison.reason ? <Text role="prose">“{sanitizeText(comparison.reason)}”</Text> : <Text role="meta">{comparison?.kind === 'picked' && comparison.judge.kind === 'person' ? 'Chosen by a person, who gave no reason' : 'Reason not recorded'}</Text>}
              onShowAttempts={() => setAttemptsShown(mergeReceipt.run)}
              onRaceAgain={flowExecution && goal?.goal.state === 'open' ? () => setAgain(flowExecution) : undefined}
            /> : <RoomMessagesHeld.Provider value={!messaging}><SideBySide
              state={grid}
              onChange={changeGrid}
              paneId={mount?.id ?? 'team-room'}
              memberOf={(key) => {
                const member = memberOf(key)
                return member ? { nickname: member.nickname, displayName: roster.find(one => one.key === key)?.displayName, agent: member.agent, model: member.model ?? undefined } : undefined
              }}
              entryOf={(key) => {
                const entry = roster.find((one) => one.key === key)
                if (!entry) return null
                return sideBySideTileEntry({
                  tint: entry.tint,
                  brand: entry.brand,
                  busy: entry.busy,
                  waitingForYou: snapshot.approvals.some((approval) => approval.key === key),
                  queued: entries.some((one) => one.kind === 'message' && one.from.kind === 'user' && one.state === 'queued' && one.to && sessionKey(one.to.runtime, one.to.sessionId as SessionId) === key),
                  ceiling: entry.ceiling,
                  lastTurnStatus: snapshot.sessions.get(key)?.turns.at(-1)?.status,
                  keep: comparisonKeeps.get(key),
                  label: comparisonLetters.get(key),
                })
              }}
              notice={hasComparison && comparison?.kind === 'waiting' && <>
                <ComparisonVerdict verdict={comparison}
                  dismissed={comparisonDismissal.id === comparisonId && comparisonDismissal.hidden}
                  onDismiss={() => setComparisonDismissal({ id: comparisonId, hidden: true })}
                  nameOfSeat={id => { const seat = seats.find(one => one.record.id === id); return members.find(one => sessionKey(one.runtime, one.sessionId) === seat?.key)?.nickname ?? seat?.name ?? 'Judge' }}
                  onOpenRun={row => {
                    if (!flowExecution) return
                    setChosenRun(flowExecution.id)
                    if (row) setSelectedRunRows(was => new Map(was).set(flowExecution.id, row))
                    show('run')
                  }}
                  onPick={() => { if (comparison?.kind === 'waiting') setPickingComparison(comparison.id) }} />
              </>}
              decision={!mergeReceipt && comparison?.kind === 'picked' && chosenAttempt && flowExecution && goal && <ComparisonActions key={comparison.id}
                room={room} root={goal.goal.root} execution={flowExecution} cards={intents} verdict={comparison} choice={chosenAttempt}
                onKeep={card => setComparisonChoice({id:comparisonId, card})} onMerged={setMergedComparison} />}
              onOpenMember={(key) => show(key)}
              conversationProps={{ onChooseProject, onSignIn, onOpenUsage, onOpenRuntimes }}
              composer={(shown) => <>
                {composerTrouble && <ActionError>{composerTrouble}</ActionError>}
                <FaultBoundary part="composer" subject={room} content={roster} frame={notice => <>{notice}<StopTurn keys={shown} /></>}><RoomComposer
                  key={room}
                  room={room}
                  members={peers === null ? null : roster}
                  stopped={everySeatStopped}
                  defaultAudience={shown}
                  tileLabels={new Map(grid.tiles.map((key, index) => [key, comparisonLetters.get(key) ?? String.fromCharCode(65 + index)]))}
                  draftState={roomDraft}
                  messaging={messaging}
                  onMessaging={toggleMessaging}
                  messagingReason={record ? RECORD_REASON : undefined}
                  onTrouble={setComposerTrouble}
                  onPosted={() => {}}
                /></FaultBoundary>
              </>}
              card={(key, who) => (
                <MemberCard
                  entry={roster.find((one) => one.key === key) ?? null}
                  side="bottom"
                  className={styles.columnWho}
                >
                  {who}
                </MemberCard>
              )}
            /></RoomMessagesHeld.Provider>
          ) : singleMember ? (
            (() => {
              const key = singleMember
              const member = memberOf(key)
              const entry = roster.find((one) => one.key === key) ?? null
              return (
                <div className={styles.columns} data-columns="1">
                  <section className={styles.column}>
                    <div className={styles.columnBody}>
                      <PaneProvider scope={{ paneId: `${mount?.id ?? 'team-room'}:${key}`, view: { kind: 'conversation', session: key }, sessionKey: key }}>
                        <HeldConversation header={false} teamMenuOwner={mainOwner} onChooseProject={onChooseProject} onSignIn={onSignIn} onOpenUsage={onOpenUsage} onOpenRuntimes={onOpenRuntimes} />
                        <Approvals />
                      </PaneProvider>
                    </div>
                  </section>
                </div>
              )
            })()
          ) : (
            <Room key={room} onOpenCard={openDecision} onMessaging={toggleMessaging} messagingReason={record ? RECORD_REASON : undefined} composerRef={chatComposer} room={room} draftState={roomDraft} trouble={composerTrouble} onTrouble={setComposerTrouble} members={roster} stopped={everySeatStopped} loaded={peers !== null} onShow={show} pendingApproval={pendingApproval} triggerStatus={originStatus} flowExecution={flowExecution} needsYou={needsYou} />
          )}
        </div>
      </div>
    </PaneSurface>
  )
}

import { seatCeilingOf, type SeatCeilingShown } from '../lib/ceilings'

/** One member of the room, as the rail draws it. */
type Member = {
  peer: TeamPeerInfo
  displayName?: string
  key: SessionKey
  brand: ReturnType<typeof brandForRuntime> | null
  /** The account's ring, shared with the column head and the name card. */
  tint: Tint
  busy: boolean
  done: boolean
  /**
   * Whether the desk has this member's conversation open right now.
   *
   * Not the same question as membership, and the rail draws both: a member
   * that is not open is still in the room, still holds its name and its job,
   * and is still reached — the message opens it. Everything on this row that
   * is a fact about a *live turn* has to be gated on it.
   */
  here: boolean
  canUseBoard: boolean
  /** Reachable, and yet nothing taken — the runtime's claim against evidence. */
  idleOnBoard: boolean
  onTask: Intent | null
  title: string | null
  ceiling: SeatCeilingShown | null
}

/**
 * A rail member, as the card reads it.
 *
 * One function rather than two identical object literals. The rail's row and
 * the chat's author both build these from the same `Member`, and review
 * pointed out the obvious: a field added to `MemberCardFacts` would have to
 * be remembered in two places, and the day it is not, the two surfaces
 * disagree about the same agent.
 */
const cardFacts = (entry: Member): MemberCardFacts => ({
  peer: entry.peer,
  key: entry.key,
  busy: entry.busy,
  here: entry.here,
  canUseBoard: entry.canUseBoard,
  idleOnBoard: entry.idleOnBoard,
  task: entry.onTask ? { id: entry.onTask.id, title: entry.onTask.title } : null,
  /* Only when it is a name of its own. A card whose second name repeats its
     first has spent a slot saying nothing. */
  title: entry.title && entry.title !== entry.peer.nickname ? entry.title : null,
})

/**
 * A member's name card, hung off whatever mark the caller draws.
 *
 * The rail row and the column head are two drawings of one member, so they
 * share this rather than each building a subject of their own — which is how
 * two surfaces come to disagree about whether an agent can take a job.
 *
 * The verbs are the room's, and only the ones that would work: `Open` and
 * `Watch` on the rail, `Close` on a head that is one of several. Messaging a
 * single member is a verb the room has, but it lives on the chat composer's
 * recipient rather than here, and a button that could not reach it would be
 * exactly the greyed verb the card refuses to draw.
 */
/**
 * The three things a member can do with a message addressed to it.
 *
 * A setting, not three verbs — which is a distinction the card had to learn.
 * They went in as actions first, and the row of verbs does not wrap: with Open,
 * Watch beside and Take out of the room already there, five of the seven were
 * off the card's edge and one was cut mid-word. Photographed on the real app,
 * which is how it was found. A thing with three states shows which state it is
 * in, so it is a segmented band beside the other instruments now.
 *
 * `label` is one word each, because the band above them says what they are
 * about. `state` is what the *row* says when the member is in that mode, and
 * `accept` has none: it is the default, and a row that announced the ordinary
 * case would announce it on every member of every room forever.
 */
const INBOUND_MODES: readonly {
  readonly value: TeamInbound
  readonly label: string
  readonly state: string | null
}[] = [
  { value: 'accept', label: 'Accept', state: null },
  { value: 'hold', label: 'Hold', state: 'messages held' },
  { value: 'refuse', label: 'Refuse', state: 'messages refused' },
]

const MemberCard = ({
  entry,
  onOpen,
  onWatch,
  onClose,
  onRemove,
  onInbound,
  children,
  side,
  as,
  className,
  openOnFocus,
}: {
  readonly entry: Member | null
  readonly onOpen?: () => void
  readonly onWatch?: () => void
  readonly onClose?: () => void
  /**
   * Take the member out of the room.
   *
   * The only way out, and it had to become one: membership used to end by
   * itself whenever a conversation stopped being open, which is exactly the
   * behaviour that emptied every room after a relaunch. Rooms keep their
   * members now, so leaving has to be something a person does — releasing its
   * durable Goal Seat is the explicit boundary.
   *
   * On the card rather than the row, with Open and Watch: a destructive verb
   * one pixel from the thing it destroys is how a roster gets emptied by
   * accident.
   */
  readonly onRemove?: () => void
  /**
   * Set what this member does with messages addressed to it.
   *
   * On the card for the same reason Open and Watch are: a per-member verb
   * belongs where the member is identified, not on a rail row that has one
   * click and spends it on opening the conversation.
   */
  readonly onInbound?: (mode: TeamInbound) => void
  readonly children: ReactNode
  readonly side?: 'top' | 'right' | 'bottom' | 'left'
  /** The trigger's element, class and focus rule, passed through — see `AgentHoverCard`. */
  readonly as?: 'span' | 'div'
  readonly className?: string
  readonly openOnFocus?: boolean
}) => {
  if (!entry) return <>{children}</>
  return (
    <MemberHoverCard
      member={cardFacts(entry)}
      {...(side ? { side } : {})}
      {...(as ? { as } : {})}
      {...(className ? { className } : {})}
      {...(openOnFocus !== undefined ? { openOnFocus } : {})}
    >
      {children}
    </MemberHoverCard>
  )
}

const sentence = (text: string): string => (text.length > 0 ? text[0]!.toUpperCase() + text.slice(1) : text)

const RoomLiveLine = ({
  members,
  snapshot,
  now,
  triggerStatus,
  flowExecution,
  needsYou,
  room,
  includeRunReason = false,
  stoppingSessions,
  suppressWorking = false,
  stopSaidBelow = false,
}: {
  readonly members: readonly Member[]
  readonly snapshot: AppSnapshot
  readonly now: number
  /** A trigger Goal's own status: its named waits and its stop reason live here, on this one line. */
  readonly triggerStatus: TriggerGoalStatus | null
  /** A stop reason for a run this Goal's own trigger never opened — a flow a person started. */
  readonly flowExecution: FlowExecution | null
  /** The header chip's own "Needs you" rule, beyond a member's pending approval — one rule, read by both surfaces. */
  readonly needsYou: boolean
  readonly room: string
  /** Overview keeps the Run's reason even when another live fact takes precedence. */
  readonly includeRunReason?: boolean
  /** Overview already reads these turns as Stopping on its current-step line. */
  readonly stoppingSessions?: ReadonlySet<SessionKey>
  readonly suppressWorking?: boolean
  /** The Run's page draws this stop's card under this line: the card says who stopped it and why, beside Run again…. */
  readonly stopSaidBelow?: boolean
}) => {
  const store = useStore()
  const runReason = includeRunReason && flowExecution?.reason
    ? checkoutWait(flowExecution)?.summary ?? sentence(runReasonWords(flowExecution.reason, flowExecution.document.flow.rules))
    : null
  let reasonOnLiveLine = false
  /*
   * The primary line, exactly as before, wrapped so a pending release's own
   * sentence — computed below, independent of which branch here fired — can
   * follow it rather than compete with it for the same line (review #1050
   * finding 3, round 3: the sentence must reach the screen whatever this run's
   * state is, and every branch below answers a different state).
   */
  const primary = (() => {
    /* Every member with a question for you now, roster order — not only the
       first. One is shown; the rest are counted on it and named in full on
       hover, the same rule the run's other waits already keep below. */
    const allWaiting = members.filter((one) => snapshot.approvals.some((entry) => entry.key === one.key))
    const waiting = allWaiting[0]
    /* The order a person needs them in: a member holding a question for you
       now; what else the run is waiting on, a person first; why the run
       stopped; and only then who is merely working. One line — the rest of the
       run's waits are counted on it, and named in full on its hover. */
    const waits = openTriggerWaits(triggerStatus)
    /* A stop reason from either source, said once: the host's own `detail` is
       already a full sentence (`Out of budget: …`, `Timed out: …`) with the
       label baked in, so it is shown alone rather than after
       `intakeStopWords`'s own label — which is only a fallback for a stop with
       no detail to give. A flow a person started carries no `TriggerGoalStatus`
       at all, so its own `reason` is read directly once there is no trigger
       stop to prefer. */
    const stopText = triggerStatus?.budget?.stop
      ? triggerStatus.budget.stop.detail || intakeStopWords(triggerStatus.budget.stop.reason)
      : flowExecution?.state === 'stopped' && flowExecution.reason
        ? sentence(runReasonWords(flowExecution.reason, flowExecution.document.flow.rules))
        : null
    /* The header's own chip (`runState`, above) answers "Needs you" before
       "Stopped" — a person wait, the Goal's own activity or a stalled run all
       outrank a stop the run has already settled into, because each is the
       more urgent fact. `needsYou` is that exact same rule, computed once by
       `TeamRoomPane` and handed down here, so the live line skips the stop
       line under precisely the conditions that moved the header off "Stopped"
       — never a narrower or wider one — and the two surfaces cannot disagree
       about the same run. */
    if (flowExecution?.state === 'stopped' && stoppingSessions?.size) {
      return <TurnWorkLive settled data-slot="room-live-line" data-kind="stop">Stopping</TurnWorkLive>
    }
    if (!waiting && stopText && !needsYou) {
      reasonOnLiveLine = stopText === runReason
      // A trigger's own stop says what the card does not, so that one stays.
      if (stopSaidBelow && !triggerStatus?.budget?.stop) return null
      return (
        <TurnWorkLive settled data-slot="room-live-line" data-kind="stop">
          {stopText}
        </TurnWorkLive>
      )
    }
    if (!waiting && waits.length > 0) {
      const wait = waits[0]!
      reasonOnLiveLine = sentence(wait.sentence) === runReason
      const open = wait.action === 'open-usage' || wait.action === 'open-trigger'
        ? () => store.askSettings('workspaces', wait.action === 'open-trigger' ? triggerRootOf(snapshot, room) : 'triggers')
        : wait.action === 'open-permissions'
          ? () => store.askSettings('permissions', 'ceilings')
          : null
      return (
        <TurnWorkLive
          settled
          data-slot="room-live-line"
          data-kind="wait"
          title={waits.length > 1 ? waits.map((one) => one.sentence).join('\n') : undefined}
          /* The way to act on it sits beside the words, outside the region: a
             control is not news. */
          {...(open ? { trail: <Button variant="link" size="inline" onClick={open}>Open</Button> } : {})}
        >
          {wait.waitingOn.kind === 'person' && <Dot state="limit" pulse />}
          <span>
            {wait.sentence}
            {waits.length > 1 && ` · ${waits.length - 1} more`}
          </span>
        </TurnWorkLive>
      )
    }
    /* A stalled run waits on a person as surely as a question does, and its
       reason is the only place that says why and what to do next — a Seat that
       would not open, the siblings its round held back with it. The header
       said "Needs you" and nothing here said for what, so the one visible way
       on was a card's own "Give this to…". Its lines are kept as written.
       An answer its Seat would not take is kept on the run, and sending it
       again is this line's own way on (#998). When that cannot work — the
       Seat is gone, the card finished — the action stays, greyed, and the
       line says why: a control that vanished would say nothing at all. */
    if (!waiting && flowExecution?.state === 'stalled' && flowExecution.reason && (includeRunReason || flowExecution.keptAnswer)) {
      reasonOnLiveLine = true
      const kept = flowExecution.keptAnswer
      const trail = kept ? (
        <Button
          variant="link"
          size="inline"
          disabled={!kept.canContinue}
          title={kept.refusal ?? `Sends “${sanitizeText(kept.answer)}” to the Seat for card #${kept.card} again.`}
          onClick={() => void store.continueFlowAnswer(flowExecution.id)}
        >
          Continue with this answer
        </Button>
      ) : null
      return (
        <TurnWorkLive settled data-slot="room-live-line" data-kind="stall" {...(trail ? { trail } : {})}>
          <Dot state="limit" pulse />
          <span className="whitespace-pre-line">
            {includeRunReason ? sentence(runReasonWords(flowExecution.reason, flowExecution.document.flow.rules)) : 'Your answer is kept on this Run.'}
            {kept?.refusal ? ` ${sentence(kept.refusal)}` : ''}
          </span>
        </TurnWorkLive>
      )
    }
    const busy = waiting || suppressWorking ? null : members.find((one) => one.busy && !stoppingSessions?.has(one.key)) ?? null
    const subject = waiting ?? busy
    if (!subject) return null
    const session = snapshot.sessions.get(subject.key)
    const turn = session ? currentTurn(session) : undefined
    const elapsed = !waiting && turn ? elapsedSince(turn.startedAt, now) : null
    /* One voice for the tail: every line is the transcript's own live line,
       at its size and in its ink. Working is motion, so its words shimmer, and
       its clock ticks beside them, outside the live region — a screen reader
       hears who is working when that changes, never the seconds. A line that
       waits on a person is a state, not motion, and leads with the one light
       the tail has, the pulsing one the header's "Needs you" chip wears: a
       leading light here always means you are needed. */
    if (!waiting) {
      return (
        <TurnWorkLive
          data-slot="room-live-line"
          {...(elapsed !== null ? { trail: ` · ${formatDuration(elapsed)}` } : {})}
        >
          <MemberName
            name={subject.displayName ?? subject.peer.nickname}
            tint={subject.tint}
            mark={subject.brand ? <BrandMark brand={subject.brand} size={10} /> : <AgentIcon size={10} />}
          />{' '}
          is working
        </TurnWorkLive>
      )
    }
    return (
      <TurnWorkLive
        settled
        data-slot="room-live-line"
        title={allWaiting.length > 1 ? allWaiting.map((one) => one.displayName ?? one.peer.nickname).join('\n') : undefined}
      >
        <Dot state="limit" pulse />
        <span>
          <MemberName
            name={subject.displayName ?? subject.peer.nickname}
            tint={subject.tint}
            mark={subject.brand ? <BrandMark brand={subject.brand} size={10} /> : <AgentIcon size={10} />}
          />{' '}
          is waiting for your approval
          {allWaiting.length > 1 && ` · ${allWaiting.length - 1} more`}
        </span>
      </TurnWorkLive>
    )
  })()
  /*
   * A release waiting on a Seat's turn to end says so on a line of its own,
   * whatever the run above it is doing — stopped, settled, stalled, or a
   * trigger's own stop — because none of those branches above ever reads
   * this field, and a stopped run started by a trigger shows the trigger's
   * own stop line in `stopText`, never this run's `reason` (review #1050
   * finding 3, round 3).
   */
  const pendingNote = flowExecution?.pendingReleaseNote ?? null
  const extraReason = runReason && !reasonOnLiveLine && (!pendingNote || sentence(pendingNote) !== runReason)
  if (!pendingNote && !extraReason) return primary
  return (
    <>
      {primary}
      {extraReason && <TurnWorkLive settled data-slot="room-run-reason" data-kind="reason">
        <span className="whitespace-pre-line">{runReason}</span>
      </TurnWorkLive>}
      {pendingNote && <TurnWorkLive settled data-slot="room-pending-release-line" data-kind="pending-release">
        <span className="whitespace-pre-line">{sentence(pendingNote)}</span>
      </TurnWorkLive>}
    </>
  )
}

/** The project a trigger Goal's room belongs to — what "open its trigger" opens. */
const triggerRootOf = (snapshot: AppSnapshot, room: string): string | null =>
  snapshot.goals.get(room)?.goal.root ?? snapshot.teams.get(room)?.root ?? null

/**
 * The composer's own footer: a small meter ring, filled with what is left —
 * the app's own convention, kept here too — plus the reading it rounds away.
 * Hovering opens the exact numbers: spend, rounds and time, each as used of
 * its own total, and the one footnote a trigger's budget always carries.
 */
export const BudgetFooter = ({ state, now }: { readonly state: TriggerBudgetState; readonly now: number }) => {
  const words = budgetMeterWords(state, now)
  /* Brand ink while there is plenty left, like the context bar: in grey a
     full meter is its track's own colour one step darker, and reads as empty
     at the very moment it is full. */
  const tone: Tone = words.percentLeft === null ? 'neutral' : words.percentLeft <= 0 ? 'danger' : words.percentLeft < 20 ? 'warning' : 'brand'
  /* A spend the host cannot read is not nothing spent: the host stops the run
     on it (`budgetRefusal`), so the meter says so — an unfilled, dashed bar
     and "Spend unknown" — rather than a full bar and the whole budget left.
     When a plan pays for the seats with no figure, the run goes on: the meter
     says who pays, and that the dollar limit is not what will stop it. */
  const byPlan = words.leftUsd === null && state.planBilled === true
  const reading = byPlan ? 'Billed by plan' : words.leftUsd === null ? 'Spend unknown' : `${formatMeterUsd(words.leftUsd)} left`
  return (
    <div data-slot="room-budget" className="mt-2 flex items-center justify-end gap-(--hd-space-2)">
      <InfoCard
        trigger={<Button variant="ghost" size="chip"><ProgressMark value={words.percentLeft} tone={tone} label="Budget left" /><Text role="meta">{reading}{words.roundNow !== null && ` · Round ${words.roundNow} of ${words.roundsTotal}`}</Text></Button>}
        title="Run budget"
        side="top"
        align="end"
        rows={[
          { id: 'spend', label: 'Spend', value: byPlan ? 'Not reported' : `${words.spentUsd === null ? 'Unknown' : formatMeterUsd(words.spentUsd)} of ${formatMeterUsd(words.totalUsd)}` },
          ...(words.roundNow === null ? [] : [{ id: 'round', label: 'Round', value: `${words.roundNow} of ${words.roundsTotal}` }]),
          { id: 'time', label: 'Time', value: `${words.minutesUsed} of ${words.minutesTotal} min` },
        ]}
        notes={[byPlan ? 'A plan pays for this run, so the dollar limit counts only a cost that is reported. The plan’s allowance, the rounds and the time still stop it.' : words.spentUsd === null ? 'The run stops while its spend cannot be read.' : state.budget.withoutProgress === 1 ? 'Stops after a round with no progress.' : `Stops after ${state.budget.withoutProgress} rounds with no progress.`]}
      />
    </div>
  )
}

/** The marks over an empty chat: enough to say who, never a second roster. */
const MARKS_SHOWN = 4

const nameOfMember = (member: Member): string => member.peer.nickname || member.displayName || 'Agent'

/** Who reads a message written to the whole Team, by name while the names fit in a sentence. */
const readersLine = (names: readonly string[]): string =>
  names.length === 1 ? `${names[0]} reads what you write here.`
    : names.length === 2 ? `${names[0]} and ${names[1]} both read what you write here.`
      : names.length === 3 ? `${names[0]}, ${names[1]} and ${names[2]} all read what you write here.`
        : `All ${names.length} agents read what you write here.`

const Room = ({
  onOpenCard,
  onMessaging,
  messagingReason,
  room,
  draftState,
  composerRef,
  trouble,
  onTrouble: setTrouble,
  members,
  stopped,
  loaded,
  onShow,
  pendingApproval,
  triggerStatus,
  flowExecution,
  needsYou,
}: {
  readonly room: string
  readonly onOpenCard: (card: number) => void
  readonly onMessaging: () => Promise<void>
  readonly messagingReason?: string
  readonly draftState: RoomComposerDraftState
  readonly composerRef: RefObject<RoomComposerHandle | null>
  readonly trouble: string | null
  readonly onTrouble: (message: string | null) => void
  /**
   * The rail's own resolved members, so a card opened from the chat is the
   * card the rail would draw, and the composer offers exactly who the rail
   * lists. The raw `peers` carry names and a `busy` that goes stale the moment
   * a turn starts; whether a member can take a job, and what it is holding, is
   * resolved once in the pane and shared from there.
   */
  readonly members: readonly Member[]
  /** The Team has Seats and every one of them has stopped; see `RoomComposer`'s own `stopped`. */
  readonly stopped: boolean
  /**
   * Whether the host has answered about the roster at all. An empty list from
   * a request still in flight is not the same fact as an empty room, and the
   * composer says different things about the two.
   */
  readonly loaded: boolean
  /** Put a member's own conversation up — the chat card's Open. */
  readonly onShow: (key: SessionKey) => void
  /**
   * The one member (if any) waiting on a person right now — the same fact
   * `TeamRoomPane`'s own header chip pulses for. While it is set, this
   * member's own `Approvals` appears in the thread; answering it, either
   * way, clears the question while the composer remains available.
   */
  readonly pendingApproval: Member | null
  /** For the composer's own budget meter — null off a plain room, or a Goal a person started. */
  readonly triggerStatus: TriggerGoalStatus | null
  /** For the live line's stop reason, on a run this Goal's own trigger never opened. */
  readonly flowExecution: FlowExecution | null
  /** The rest of the header's own "Needs you" rule, beyond a member's pending approval — see `TeamRoomPane`'s own `needsYou`. */
  readonly needsYou: boolean
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  /* The composer's own handle. The room has one surface that addresses a
     member from outside the box — a name card on a message, offering
     Message — and this is where it lands. */
  const composer = composerRef
  /* A tick every second, for the two readings on this page that move on
     their own between board mutations: the live line's elapsed seconds, and
     the budget meter's minutes. Local to the room, not a shared clock —
     nothing outside this page needs a second hand this fine. */
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  /* One request at a time, in room order. One that cannot be drawn cannot be
     answered either, so it keeps its place and the next is shown under it. */
  const [undrawn, setUndrawn] = useState<ReadonlySet<string>>(new Set())
  const waiting = members.flatMap((one) => {
    const id = snapshot.approvals.find((entry) => entry.key === one.key)?.approval.id
    return id === undefined ? [] : [{ one, id: `${one.key}:${id}` }]
  })
  const drawable = waiting.findIndex(({ id }) => !undrawn.has(id))
  const asking = drawable < 0 ? waiting : waiting.slice(0, drawable + 1)
  /* An inline question leaves the reader and the composer's caret where
     they are. Its shortcuts arm only after the person enters the card.
     Keep the id of the lowest for the thread's separate unread-request indicator. */
  const pendingId = asking.at(-1)?.id ?? null

  const team = snapshot.teams.get(room)
  const entries = team?.channel ?? NO_ENTRIES
  const messaging = team?.messaging ?? true
  const problem = team?.problem ?? null
  const record = isRecord(snapshot.goals.get(room))

  /* A chat window opens on the newest thing said, and stays there while new
     things are said — unless the reader has scrolled up, in which case they
     are reading something and must not be yanked away from it. `near` is the
     whole rule: within a couple of lines of the floor counts as being at the
     floor. */
  const stream = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  /**
   * What arrived while the reader was scrolled away.
   *
   * The other half of not yanking them back. Holding position is right and
   * silent is not: an agent answering a question the reader asked two minutes
   * ago arrived under the fold with nothing to say it had. The count is the
   * only thing that makes "stay where you are" a decision rather than a
   * failure to notice.
   *
   * Counted off the *rows the channel draws*, not the entries the host stored,
   * because those are not the same number. A post to everyone is stored once
   * per recipient and drawn once, so a single sentence to three agents used to
   * read as "3 new messages" above one new row. And a signal — a claim, a
   * completion — is an entry too, so the pill called a claim a message.
   */
  const rows = useMemo(() => readChannel(entries, channelSignalBatches(room, snapshot.flowExecutions.values())), [entries, room, snapshot.flowExecutions])
  const [firstRow, setFirstRow] = useState<{ id: string; index: number } | null>(null)
  const latestStart = Math.max(0, rows.length - CHANNEL_WINDOW)
  const start = useMemo(() => {
    if (firstRow === null) return latestStart
    const index = rows.findIndex(row => row.entry.id === firstRow.id)
    // If a retry absorbs the first row, keep its position in the record.
    return Math.min(index < 0 ? firstRow.index : index, latestStart)
  }, [firstRow, latestStart, rows])
  const visibleRows = useMemo(() => rows.slice(start, start + CHANNEL_WINDOW), [rows, start])
  const later = rows.length - start - visibleRows.length
  const earlierCount = Math.min(start, CHANNEL_STEP)
  const laterCount = Math.min(later, CHANNEL_STEP)
  const pageAnchor = useRef<{ node: Element; top: number; control: Element | null } | null>(null)
  const jumpToLatest = useRef(false)
  useLayoutEffect(() => {
    const box = stream.current
    if (!box) return
    if (jumpToLatest.current) {
      jumpToLatest.current = false
      box.scrollTop = box.scrollHeight
    } else if (pageAnchor.current?.node.isConnected) {
      const { node, top, control } = pageAnchor.current
      box.scrollTop += node.getBoundingClientRect().top - top
      if (control && !control.isConnected) box.focus({ preventScroll: true })
    }
    pageAnchor.current = null
  }, [visibleRows])

  const stepHistory = (direction: -1 | 1): void => {
    const next = Math.min(latestStart, Math.max(0, start + direction * CHANNEL_STEP))
    const target = rows[next]
    if (!target || next === start) return
    const rendered = stream.current?.querySelectorAll('[data-channel]')
    const edge = direction === -1 ? rendered?.[0] : rendered?.[rendered.length - 1]
    if (edge) {
      const node = edge.querySelector('[data-slot="channel-body"]') ?? edge
      pageAnchor.current = { node, top: node.getBoundingClientRect().top, control: document.activeElement }
    }
    following.current = false
    setFirstRow({ id: target.entry.id, index: next })
  }
  const [behind, setBehind] = useState<{ rows: number; onlyMessages: boolean }>(AT_THE_FLOOR)
  const counted = useRef(rows.length)
  const countedApproval = useRef(pendingId)
  const [unseenApproval, setUnseenApproval] = useState<string | null>(null)
  const approvalBehind = pendingId !== null && unseenApproval === pendingId
  useEffect(() => {
    const box = stream.current
    if (!box) return
    if (following.current) {
      box.scrollTop = box.scrollHeight
      /* Guarded rather than written unconditionally. A `setState` with a fresh
         object literal is a state *change* whatever the object says, so this
         line re-rendered on every run — and any dependency that churns then
         becomes an infinite loop rather than a wasted render. It was one:
         `entries` was a new `[]` per render before `NO_ENTRIES`. */
      setBehind((was) => (was.rows === 0 && was.onlyMessages ? was : AT_THE_FLOOR))
      setUnseenApproval(null)
    } else {
      // Requests are drawn after the channel, so a new request can arrive
      // below the fold without adding a channel row. Keep its own way down.
      if (pendingId !== countedApproval.current) setUnseenApproval(pendingId)
      /* A row can absorb a later one — a refusal is folded into the delivery
         that followed it — so the derived list can get *shorter* as entries
         arrive. Resync rather than counting a negative. */
      const fresh = rows.length < counted.current ? [] : rows.slice(counted.current)
      if (fresh.length > 0) {
        setBehind((was) => ({
          rows: was.rows + fresh.length,
          onlyMessages: was.onlyMessages && fresh.every((row) => row.kind === 'message'),
        }))
      }
    }
    counted.current = rows.length
    countedApproval.current = pendingId
    // The notice for a request that cannot be drawn takes its place a moment after the request does.
  }, [rows, pendingId, undrawn])

  const toFloor = (): void => {
    const box = stream.current
    if (!box) return
    following.current = true
    jumpToLatest.current = start !== latestStart
    setFirstRow(null)
    box.scrollTop = box.scrollHeight
    setUnseenApproval(null)
    setBehind((was) => (was.rows === 0 && was.onlyMessages ? was : AT_THE_FLOOR))
  }

  /**
   * Who spoke, off the author's name — Slack's move, with our facts.
   *
   * Built here rather than in `Channel` because this is where the two things
   * a chat card needs both exist: the rail's resolved members, and a way to
   * address one of them. That second one is why the chat card can offer
   * **Message** where the rail card cannot — and a verb that could not reach
   * it would be the greyed verb the card refuses to draw.
   *
   * It reached the recipient through `setTo` when it was written, because the
   * recipient was this component's state. It is the composer's now — the
   * audience belongs with the words — so the verb goes through the composer's
   * own handle, which is the same act as picking the member from `@`. Two
   * halves of one feature, built a branch apart: the card had no landing place
   * and the handle had no caller.
   *
   * A speaker who has since left the room matches nothing and gets no card.
   * The row still reads; there is simply nothing current to say about it.
   */
  const membersByKey = useMemo(() => new Map(members.map(member => [member.key, member])), [members])
  const memberForActor = useCallback((actor: TeamActor) => actor.kind === 'agent'
    ? membersByKey.get(sessionKey(actor.runtime, actor.sessionId))
    : undefined, [membersByKey])
  const displayName = useCallback((actor: TeamActor) => memberForActor(actor)?.displayName, [memberForActor])
  const identify = useCallback(
    (actor: TeamActor, node: ReactNode): ReactNode => {
      const entry = memberForActor(actor)
      if (!entry) return node
      return <>
        <MemberHoverCard source="member" member={cardFacts(entry)}>{node}</MemberHoverCard>
        <SubjectActionsMenu label={entry.peer.nickname} actions={[
          { label: 'Open', onSelect: () => onShow(entry.key) },
          { label: 'Message', onSelect: () => composer.current?.address(entry.key) },
        ]} />
      </>
    },
    [memberForActor, onShow, composer],
  )

  return (
    /*
     * No header.
     *
     * There was one, and it said "Chat / Everyone in this room reads this"
     * beside a rail row saying "Chat / Everyone in this room" — a title
     * repeating the row that had just been pressed to get here, in a 56px band
     * across the top of the stream. The rail names the destination; the room's
     * top row names the room and carries the one control this header had. What
     * is left is the thing a reader came for, starting at the top of its half.
     */
    <>
      <div className={styles.streamWrap}>
        <PaneColumn
          ref={stream}
          inset="reading"
          data-slot="room-stream"
          role="region" aria-label="Team chat history" tabIndex={-1}
          className={styles.stream}
          onScroll={(event) => {
            const box = event.currentTarget
            const near = box.scrollHeight - box.scrollTop - box.clientHeight < 64
            following.current = near && later === 0
            if (!following.current && firstRow === null && visibleRows[0]) setFirstRow({ id: visibleRows[0].entry.id, index: start })
            if (following.current) {
              setFirstRow(null)
              setBehind((was) => (was.rows === 0 && was.onlyMessages ? was : AT_THE_FLOOR))
              setUnseenApproval(null)
            }
          }}
        >
          {/* The reading column, which the transcript one keystroke away is
              also set in. The stream box scrolls; this is what is read in it,
              and holding the two apart is what lets the rows be centred on
              the same line as the composer below. */}
          <div className={styles.streamColumn}>
            {start > 0 && <Text as="div" role="meta" align="center">
              <Button variant="outline" size="sm" onClick={() => stepHistory(-1)}>
                Show {earlierCount} earlier {earlierCount === 1 ? 'update' : 'updates'}
              </Button>
            </Text>}
            {entries.length === 0 ? !pendingApproval && (
              /* Everyone: what a Seat holds or refuses is another agent's message, never the person's. */
              !record && messaging && members.length > 0
                ? <EmptyState
                    marks={members.slice(0, MARKS_SHOWN).map(one => one.brand ? <BrandMark key={one.key} brand={one.brand} size={24} /> : <AgentIcon key={one.key} size={24} />)}
                    title={members.length === 1 ? `Talk to ${nameOfMember(members[0]!)}` : 'Talk to the whole Team'}
                    description={readersLine(members.map(nameOfMember))}
                  />
                : <EmptyState
                    variant="inline" align="start"
                    title={record ? 'No messages' : messaging ? 'Nothing said yet' : 'Nothing said yet. Board-only: agents may claim and signal, but not message. Turn messaging back on in Send to.'}
                  />
            ) : (
              /* The request under it stays when what was said cannot be drawn. */
              <FaultBoundary part="channel" subject={room} content={entries}><ChannelStream
                onOpenCard={onOpenCard}
                displayName={displayName}
                rows={visibleRows}
                entries={entries}
                room={room}
                onTrouble={setTrouble}
                /* The same member card the rail draws, off the same roster —
                   so the chat and the rail can never disagree about whether an
                   agent can take a job. A speaker who has since left the room
                   finds no entry and gets no card, which is honest: the row
                   still reads, and there is nothing current to say. */
                identify={identify}
              /></FaultBoundary>
            )}
            {later > 0 && <Text as="div" role="meta" align="center">
              <Button variant="outline" size="sm" onClick={() => stepHistory(1)}>
                Show {laterCount} later {laterCount === 1 ? 'update' : 'updates'}
              </Button>
            </Text>}
            {asking.length > 0 && <PageStack spacing="compact">{asking.map(({ one, id }) => <PaneProvider key={one.key} scope={{
              paneId: `team-room:approval:${one.key}`,
              view: { kind: 'conversation', session: one.key }, sessionKey: one.key,
            }}><Approvals placement="docked" onFault={held => setUndrawn(was => {
              const next = new Set(was)
              if (held) next.add(id)
              else next.delete(id)
              return next
            })} requester={{
              name: one.displayName ?? one.peer.nickname ?? one.title,
              mark: one.brand ? <BrandMark brand={one.brand} size={16} /> : <AgentIcon size={16} />,
              open: () => onShow(one.key),
            }} /></PaneProvider>)}</PageStack>}
          </div>
        </PaneColumn>
        {(later > 0 || behind.rows > 0 || approvalBehind) && (
          /* "messages" only when that is all they are. A batch with a claim or
             a completion in it takes the plainer word, because a signal is not
             a message and a pill that says it is teaches the reader to distrust
             the count. */
          <Text as="div" role="meta" align="center" className={later > 0 ? undefined : styles.behind}>
            <Button type="button" variant="outline" size="chip" onClick={toFloor}>
            {approvalBehind ? 'Approval waiting' : behind.rows === 0 ? 'Back to latest' : behind.onlyMessages
              ? behind.rows === 1
                ? '1 new message'
                : `${behind.rows} new messages`
              : behind.rows === 1
                ? '1 new update'
                : `${behind.rows} new updates`}
            </Button>
          </Text>
        )}
      </div>

      {/* The conversation's composer dock, not a lookalike: the same inset
          off the pane's edge (`ComposerDock`), the same shell, the same 14px
          text well, the same ghost anchor on the left and the same round
          accent coin on the right — down to the weight that coin takes when
          the host will hold the message until a turn ends. It sits one click
          from the individual composer inside this very pane, and two boxes
          that nearly match read worse than two that plainly differ. What is
          different is what is genuinely different: the audience, which lives
          with the words because choosing it is part of writing the message. */}
      <ComposerDock>
        {/* The thread's own failures, docked with the composer in the same
            reading column the stream hangs in (its live line is the first
            line of the composer's tail, below). `problem` is the host's:
            it could not keep the board, so what is on screen may not survive
            a restart — the person needs to know before they act on it.
            `trouble` is this surface's: the last thing you pressed did not
            land. */}
        {(!record || trouble) && <div className={styles.tail}>
          {/* A failure is the conversation's own drawing for an action
              that did not land in the tail: one role, one drawing. */}
          {!record && problem && <ActionError>{problem}</ActionError>}
          {trouble && <ActionError>{trouble}</ActionError>}
        </div>}
        {/* The reading column, the same one the stream above hangs in. The
            wrapper rather than a prop: `RoomComposer` draws the shell and
            knows nothing about how wide the pane it sits in is, which is the
            caller's business — exactly as `.streamColumn` is. */}
        <div className={styles.composerShell}>
          {/* An approval arriving mid-sentence must not
              throw away the words or the audience being written — they are
              this component's own state. The composer remains visible below the request.
              The live line rides in with it (`statusLine`) so the tail over
              the box is one strip, and it stays visible under an approval,
              where it says who is waiting. */}
          <FaultBoundary part="composer" subject={room} content={members}><RoomComposer
            /* Keyed by the room, so moving between rooms is a new box rather
               than the old one being talked out of its state: a half-written
               line to one room would otherwise appear in another, one
               keystroke from being sent there. */
            key={room}
            ref={composer}
            room={room}
            draftState={draftState}
            members={loaded ? members : null}
            stopped={stopped}
            messaging={messaging}
            onMessaging={onMessaging}
            messagingReason={messagingReason}
            statusLine={suppressWorking => pendingApproval ? null : <RoomLiveLine suppressWorking={suppressWorking} members={members} snapshot={snapshot} now={now} triggerStatus={triggerStatus} flowExecution={flowExecution} needsYou={needsYou} room={room} />}
            /* The same card the rail and the chat draw, off the same one
               reader. `Open` is the only verb worth offering on a chip: the
               member is already addressed, so Message would be the greyed
               verb the card refuses to draw, and removing them is the ✕ they
               already carry. */
            card={(key, node) => {
              const entry = members.find((one) => one.key === key)
              if (!entry) return node
              return <>
                <MemberHoverCard source="member" member={cardFacts(entry)}>{node}</MemberHoverCard>
                <SubjectActionsMenu label={entry.peer.nickname} actions={[{ label: 'Open', onSelect: () => onShow(entry.key) }]} />
              </>
            }}
            onTrouble={setTrouble}
            onPosted={toFloor}
          /></FaultBoundary>
          {/* The footer strip stays put under whichever of the two holds the
              slot: what a run has left to spend is as true while it waits on
              a person as while it works. */}
          {triggerStatus?.budget && <BudgetFooter state={triggerStatus.budget} now={now} />}
        </div>
      </ComposerDock>
    </>
  )
}

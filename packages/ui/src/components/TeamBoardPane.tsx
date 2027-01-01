import { pendingFlowCards, shownOutcome } from '@harnessdesk/client/views'
import { FlowHostWork } from './FlowHostWork'
import { isRecord, RECORD_REASON } from '../lib/team-record'
import { useEffect, useMemo, useRef, useState } from 'react'

import {

  PERSON_ADDITIONS_LABEL,
  sessionKey,
  splitCardTitle,
  type BoardEvidence,
  type CardEvidence,
  type CheckUnseen,
  type Intent,
  type RuntimeInfo,
  type SessionId,
  type TeamPeerInfo,
} from '@harnessdesk/protocol'

import { ChangeStats, Chip, Dialog, Dot, Field, Input, Note, PreservedText, SummaryItem, SummaryList, TableCell, TableRow, TableRowActions, Text } from '../design'
import { teamBoardLayout } from '../lib/team-board-layout'
import { TeamBoardList, JOB_COLUMN_CLASS, type JobColumn } from './TeamBoardList'
import { chipOf, ciVerdict, evidenceSummary, isCurrent, standingWords } from '../lib/evidence'
import { openExternal } from '../lib/desktop'
import { cardReviewWords } from '../lib/card-review-words'
import { compactTeamSeatName, teamSeats, type TeamSeat } from '../lib/team-seats'
import { requestTaskChange } from '../lib/changes-reveal'
import { recordedTeamRange } from '../lib/team-changes'
import { FACT_COLUMNS, cardReview, cardsInPlay, flowStepOf, runOfCard, evidenceForCard, placeCard, type FactColumn, type Placement } from '../lib/board-facts'
import { brandForRuntime } from '../lib/brands'
import { stepName } from '../lib/flow-model'
import { namedGoalRun } from '../lib/goal-run'
import { shortSha } from '../lib/git-refs'
import { stepWords } from '../lib/run-timeline'
import { endsWithoutMerging, reviewDoorLabel, stepDoor } from '../lib/needs-you'
import { raceRoleId } from '../lib/flows'
import { readinessOfRuntime } from '../lib/readiness'
import { strandedAgent, strandedCause, strandedSentence, strandedTag } from '../lib/stranded'
import type { AppSnapshot } from '../state/store'
import { usePane, useSnapshot, useStore } from '../state/context'
import { useTopBarView } from '../panels/top-bar'
import { AddWork } from './AddWork'
import { PersonStepDialog } from './PersonStepDialog'
import { SEND_BACK_TO_WRITER, WriterFeedback } from './WriterFeedback'
import { EvidenceChips } from './EvidenceChips'
import { RetryCheck } from './RetryCheck'
import { RunCheck } from './RunCheck'
import { FrontDoor } from './FrontDoor'
import { HandOut } from './HandOut'
import { GoalAssign } from './GoalAssign'
import { BrandMark } from './BrandIcons'
import { SessionHoverCard } from './AgentCards'
import {
  AgentIcon,
  BranchIcon,
  HandoffIcon,
  MoreIcon,
  PlusIcon,
} from './Icons'
import {
  Board,
  BoardCard,
  BoardColumn,
  Banner,
  BannerAction,
  Button,
  EmptyState,
  IconTile,
  PaneColumn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  ActInPage,
  useBarPlaces,
  Menu,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  Popover,
  StateMark,
  ToolPane,
  ToolPaneBody,
} from '../design'

/**
 * The team board, as a board.
 *
 * The intents were already there — `TeamState.intents`, with a state, the file
 * patterns a claim owns, and the runtime and session holding it. What was
 * missing was a shape that showed them as work rather than as a list: the
 * Details panel drew one flat column, so "what is everyone on" meant reading
 * every row and holding the states in your head.
 *
 * Columns are the states, so no card repeats its own. What a card carries that
 * a list row could not is the **claiming harness as a pressable mark** — and
 * that press is the whole reason the board is next to the conversations rather
 * than in a tool of its own. `intent.claim` already names a runtime and a
 * session; pressing it opens exactly that conversation. The data supported the
 * triangle before anything drew it.
 *
 * A pane rather than a panel because a board needs width: the Details panel is
 * 360px and a column is 280, so putting it there would show one column at a
 * time, which is a list with extra steps — and a list is what this replaces.
 *
 * ---------------------------------------------------------------------------
 * The rebuild: what a card-and-column surface owes its reader
 *
 * Three things were missing, and every one of them was a thing the *data*
 * already had:
 *
 *   Moving work.       A board whose cards cannot be moved is a chart. The
 *                      verbs were on every card as a row of three ghost
 *                      buttons, which cost the width the title needed and
 *                      still made "this is done" a hunt for the right word.
 *                      Cards drag now, and the verbs live behind one ⋮.
 *
 *   Saying why.        `blockedReason`, `detail`, `note` and `handoff` are all
 *                      on `Intent` and none of them was drawn. A card that
 *                      says Blocked and not why sends the reader to the
 *                      channel to find out, which is the trip the board exists
 *                      to save.
 *
 *   Adding properly.   Work went on the board through a 40-character field in
 *                      the header, so `files` — the thing that makes parallel
 *                      claims safe — could only ever be set by an agent. The
 *                      dialog asks for what an intent actually has.
 *
 * Dragging is a *shortcut*, never the only way: every drop is a verb that is
 * also in the card's menu, because a drag is a mouse gesture and a keyboard
 * has to be able to do everything a mouse can.
 */

/**
 * The board's columns, in the order work moves through them — and why there
 * are five rather than four.
 *
 * `blocked` is two situations the engine has always told apart and the board
 * never did. `blockedBy: 'graph'` means the dependencies are unfinished —
 * nothing is wrong, nobody is needed, and it frees itself the moment the work
 * it waits on lands. `blockedBy: 'hand'` means somebody stopped it, and only a
 * deliberate reopen starts it again.
 *
 * Drawn as one column they read as one problem, so a person went to help with
 * work that was about to help itself and scrolled past the one thing that was
 * actually stuck. The distinction was in the data the whole time; this is a
 * projection change, not a schema change.
 */
const COLUMNS: readonly { id: FactColumn; title: string }[] = FACT_COLUMNS

/** How long ago, said the way a person would say it. */
const describeAge = (ms: number): string => {
  const minutes = Math.floor(ms / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

/**
 * A claim nobody is renewing.
 *
 * The chip means *this work can be taken over*, so it has to mean exactly what
 * the host means by it. The host's rule (`#stranded` in server/team.ts) is two
 * facts, not one: the lease is in the past **and** the holder is no longer a
 * live peer. Reading the clock alone put "stranded" on every card whose agent
 * was simply mid-thought past the deadline — a long attached turn — while the
 * server went on refusing the takeover the chip had just advertised.
 *
 * Liveness is not derivable here, so it is asked for: `attached` is the host's
 * own peer list for this board, which is the same list `#stranded` consults.
 * Until that answer exists, nothing is called stranded — a chip that arrives a
 * beat late is a smaller failure than one that is wrong.
 *
 * A stranded card stays in Claimed rather than moving: the work has an owner on
 * paper, and the point is that the paper has gone stale. Moving it would hide
 * the thing worth seeing.
 */
const strandedFor = (
  intent: Intent,
  now: number,
  attached: null | ((claim: { runtime: string; sessionId: string }) => boolean),
): number | null => {
  const claim = intent.claim
  const until = claim?.leaseUntil
  if (intent.state !== 'claimed' || !claim || !until || now < until) return null
  if (!attached || attached(claim)) return null
  return now - until
}

/**
 * A stranded card says why nobody is on it and what to do, never the host's
 * word for it: "stranded 23h" on a card whose agent was signed out told a
 * tester nothing (`lib/stranded.ts` reads the cause).
 */
const strandedCopy = (intent: Intent, room: string, snapshot: AppSnapshot, age: number) => {
  const goal = snapshot.goals.get(room)
  const view = {
    runtimes: snapshot.runtimes,
    readiness: (info: RuntimeInfo) => readinessOfRuntime(info, snapshot),
    seats: [...(goal?.members ?? []), ...(goal?.pastMembers ?? [])],
  }
  const cause = strandedCause(intent.claim!, view)
  const agent = strandedAgent(intent.claim!, view)
  const said = describeAge(age)
  return { tag: strandedTag(cause, said), sentence: strandedSentence(cause, agent), listed: strandedSentence(cause, agent, said === 'just now' ? undefined : said) }
}


/**
 * What the room calls the conversation holding a claim.
 *
 * The board's `nicknames` map is keyed by runtime and session with a NUL
 * between them, because session ids are unique per runtime and not globally —
 * two harnesses that mint the same id are two different members. The key is
 * built here and nowhere else: a separator typed at a call site is a separator
 * that will one day be typed as a space, and the lookup would then simply
 * return nothing, forever, silently.
 */
const nicknameOf = (
  nicknames: Readonly<Record<string, string>> | undefined,
  claim: { runtime: string; sessionId: string },
): string | undefined => nicknames?.[`${claim.runtime}\u0000${claim.sessionId}`]

/** A member by the name the Team has for it, and its Seat where it still has one. */
const memberCopy = (member: { runtime: string; sessionId: string }, room: string, snapshot: AppSnapshot) => {
  const team = snapshot.teams.get(room)
  const goal = snapshot.goals.get(room)
  const seats = teamSeats(goal, team, null)
  const identities = [...(goal?.members ?? []), ...(goal?.pastMembers ?? [])]
  const seat = goal ? seats.find(one => one.key === sessionKey(member.runtime, member.sessionId as SessionId) &&
    (goal.goal.state === 'wrapped' || identities.some(identity => identity.id === one.record.id))) : undefined
  const seatName = (one: TeamSeat): string => {
    const nickname = one.key ? team?.nicknames?.[one.key] : undefined
    if (nickname) return nickname
    const identity = identities.find(each => each.id === one.record.id)
    return identity?.agent?.name && identity.seatLabel ? `${identity.agent.name} · ${identity.seatLabel}` : one.name
  }
  const name = seat ? compactTeamSeatName(seat, seats, goal, seatName)
    : nicknameOf(team?.nicknames, member) ??
      snapshot.sessions.get(sessionKey(member.runtime, member.sessionId as SessionId))?.title ??
      snapshot.runtimes.find(one => one.id === member.runtime)?.presentation.name ?? '(untitled)'
  return { seat, name }
}

/** What the Team's review says of the card, when that is what placed it. */
const reviewLine = (placement: Placement | null | undefined, room: string, snapshot: AppSnapshot): string | null =>
  placement?.review
    ? cardReviewWords(placement.review, placement.review.by.map(member => memberCopy(member, room, snapshot).name).join(' and '))
    : null

/** One attribution and note rule for the card, list and its filter. */
const jobCopy = (intent: Intent, room: string, snapshot: AppSnapshot) => {
  const lifecycle = snapshot.teams.get(room)?.channel.slice().reverse().find(one =>
    one.kind === 'signal' && one.intent === intent.id && one.signal !== 'conflict')
  const former = lifecycle?.kind === 'signal' && lifecycle.by.kind === 'agent' &&
    ((intent.state === 'done' && lifecycle.signal === 'completed') ||
     (intent.state === 'blocked' && intent.blockedBy === 'hand' && lifecycle.signal === 'blocked'))
    ? lifecycle.by : null
  // A card the desk opened for one member shows whose it is before that member takes it.
  const assignee = intent.claim ?? former ?? (intent.state === 'open' && intent.ask?.for.length === 1 ? intent.ask.for[0] : undefined)
  const holder = assignee ? memberCopy(assignee, room, snapshot) : null
  const holderSeat = holder?.seat
  const holderName = holder?.name ?? (intent.state === 'done' || intent.state === 'abandoned' ? '—' : 'Unassigned')
  const team = snapshot.teams.get(room)
  const repairLead = (() => {
    const run = intent.dispatch?.split(':')[0]
    const round = intent.dispatch?.split(':')[1]
    const view = run ? snapshot.findingRuns.get(run) : undefined
    if (!view?.repair || String(view.round) !== round) return null
    return view.repair
      .map((lead) => {
        const claimed = lead.claimed.length > 0 ? lead.claimed.join(', ') : 'none'
        const unresolved = lead.unresolved.length > 0 ? lead.unresolved.join(', ') : 'none'
        return `Repair delta ${shortSha(lead.from)} → ${shortSha(lead.to)} — claims to close ${claimed}; still open ${unresolved}`
      })
      .join(' ')
  })()

  // A dependency trimmed from the room was already settled. The host waits
  // only for retained prerequisites whose state is still different from done.
  const blockers = intent.state === 'blocked' && intent.blockedBy !== 'hand'
    ? intent.dependsOn.flatMap(id => {
        const task = team?.intents.find(one => one.id === id)
        return task && task.state !== 'done' ? [task] : []
      })
    : []
  const dependency = blockers.length
    ? `Waiting for ${blockers.map(task => `#${task.id} ${task.title}`).join(' · ')}`
    : null
  const note =
    intent.blockedReason ??
    dependency ??
    repairLead ??
    (intent.state === 'done' || intent.state === 'abandoned' ? intent.note : null) ??
    stepWords(intent.detail) ??
    null

  return { assignee, holderName, holderSeat, note, dependency }
}

/** The user's verbs, as the host will take them. */
type Verb = 'reopen' | 'abandon' | 'done' | 'release' | 'block'

type BoardChecks = Pick<BoardEvidence, 'checks' | 'refused' | 'unreadable'>

const NO_CHECKS: BoardChecks = { checks: [], refused: [], unreadable: null }

const CHECKS_FILE_WORDS = '.harnessdesk/checks.yml'

export const TeamBoardPane = ({ room, focusCard }: { room: string; focusCard?: number }) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [preferredView, setView] = useState<'board' | 'list'>('board')
  const paneRef = useRef<HTMLElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [paneWidth, setPaneWidth] = useState<number | null>(null)
  const layout = teamBoardLayout(paneWidth ?? Infinity)
  const view = layout.compact ? 'list' : preferredView
  useEffect(() => {
    const pane = paneRef.current
    const body = bodyRef.current
    if (!pane || !body) return
    const measure = () => {
      const width = body.clientWidth
      if (width <= 0) return
      setPaneWidth(previous => previous === width ? previous : width)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [view])
  const [trouble, setTrouble] = useState<string | null>(null)
  /**
   * The long form, and the goal it was opened from.
   *
   * `null` is closed; `{ plan }` is open with that goal already chosen, so the
   * Add beside a goal does not make anybody pick it out of a menu they were
   * just looking at.
   */
  const [detailed, setDetailed] = useState(false)
  const [handing, setHanding] = useState(false)
  const [assigning, setAssigning] = useState<number | null>(null)
  /**
   * Who is on this board, from the host.
   *
   * Two things need it. The add dialog's last field asks one of them to pick
   * the job up — and the cards need to know which holders are still *attached*,
   * because that is half of what makes a claim strandable and the renderer
   * cannot work it out. `null` is "not asked yet", which is different from
   * "nobody is here": an empty answer would make every expired lease look
   * stranded during the first moments of a board.
   */
  const [roster, setRoster] = useState<{
    readonly room: string
    readonly peers: readonly TeamPeerInfo[]
  } | null>(null)
  /* Keyed by the room: this pane is reused when it is pointed at another one,
     so an answer about the last one must read as no answer about this one.
     Without the key, a failed fetch for Room B left Room A's members deciding
     which of Room B's claims looked stranded. */
  const peers = roster && roster.room === room ? roster.peers : null
  /** The job being stopped, while its reason is being written. */
  const [stopping, setStopping] = useState<Intent | null>(null)
  const [asking, setAsking] = useState<{ readonly card: number; readonly unseen: CheckUnseen } | null>(null)
  const [starting, setStarting] = useState(false)
  const [startingTeam, setStartingTeam] = useState(false)

  /* Boards are keyed by room, so a room that has gone — deleted, or named by
     a layout written before it existed — simply has no entry, which is the
     empty state below rather than an error. */
  const board = snapshot.teams.get(room)
  const goal = snapshot.goals.get(room)
  const record = isRecord(goal)
  const namedRun = namedGoalRun(goal)
  const intents = board?.intents ?? []
  /* The front door's own reusable-empty-Goal rule: no Seats yet. A Goal
     already carrying one is a live effort, not a blank slate — reusing it
     from here would start a second, unrelated run beside it rather than
     the fresh one this button promises. */
  const emptyGoal = goal !== undefined && goal.members.length === 0 ? goal : null

  /* Membership changes when a conversation opens or closes, and when somebody
     is added to or taken out of the room — that last one takes neither a new
     conversation nor a message, so watching only the first two left this
     answer stale for the life of the pane. A claim's holder going away is
     exactly the event a stranded chip is waiting for. */
  const sessionCount = snapshot.sessions.size
  const members = (board?.members ?? []).join(' ')
  /* The room's flow runs, once, when the pane opens. Every change after this
     arrives as `flow/changed` — the same shape the board's own state does —
     so this is only what a window that has just been opened is missing. */
  useEffect(() => {
    void store.loadFlowRuns(room)
  }, [store, room])

  // A board restored without its room pane must recover the same execution;
  // finished checks still need their role and operation to offer Run again.
  useEffect(() => {
    if (!namedRun || snapshot.flowExecutions.has(namedRun)) return
    void store.readFlowExecution(namedRun).catch(() => {})
  }, [snapshot.flowExecutions, namedRun, store])

  useEffect(() => {
    const read = (): void => void store.loadBoardEvidence(room)
    read()
    const timer = setInterval(read, 30_000)
    window.addEventListener('focus', read)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', read)
    }
  }, [store, room])
  const evidence = snapshot.boardEvidence.get(room)
  const evidenceFailed = snapshot.boardEvidenceFailed.has(room)
  useEffect(() => {
    let live = true
    void store
      .teamPeers(room)
      .then((answer) => {
        if (live) setRoster({ room, peers: answer })
      })
      /* A failed request is not an answer. Writing `[]` here would have been
         the same mistake `null` exists to prevent, one level down: an empty
         roster reads as "nobody is here", which makes every lapsed lease look
         abandonable — and the chip would say a takeover the host still
         refuses. So a failure keeps whatever was last known, and keeps
         "unknown" when nothing is. The next trigger asks again. */
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [store, room, intents.length, sessionCount, members])

  /* `here`, not merely on the roster: the host's `#stranded` asks whether the
     holder is a *live* peer, and this chip exists to mean exactly what the
     host means by it. The roster answers with every member of the room now,
     open or not — so testing membership alone would call a holder attached
     for as long as it stayed a member, and the chip that advertises "this can
     be taken over" would never appear again after a relaunch. */
  const attached = useMemo(
    () =>
      peers === null
        ? null
        : (claim: { runtime: string; sessionId: string }) =>
            peers.some(
              (peer) =>
                peer.here && peer.runtime === claim.runtime && peer.sessionId === claim.sessionId,
            ),
    [peers],
  )

  /**
   * The clock, for the one thing on this board that changes while nothing
   * happens: a lease running out.
   *
   * Read at render, a claim became visibly stranded only when some unrelated
   * state moved — so a board left open said "held" about work that had been
   * abandonable for twenty minutes. The tick runs only while there is a lease
   * to watch, because a board with nothing claimed has nothing to re-render
   * for, and it is cleared on the way out.
   */
  const watchingLeases = intents.some(
    (one: Intent) => one.state === 'claimed' && one.claim?.leaseUntil != null,
  )
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!watchingLeases && view !== 'list') return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [watchingLeases, view])

  const waiting = useMemo(() => new Set(snapshot.approvals.map((one) => one.key)), [snapshot.approvals])
  const flowRun = (snapshot.flowRuns.get(room) ?? []).find(
    (one) => one.state === 'running' || one.state === 'stalled',
  )
  const executions = useMemo(
    () => [...snapshot.flowExecutions.values()].filter((one) => one.goal === room),
    [snapshot.flowExecutions, room],
  )
  // What can be handed to a member: never a card an earlier Run left behind.
  const inPlay = useMemo(() => cardsInPlay(intents, executions), [intents, executions])
  const openCards = inPlay.filter((one) => one.state === 'open' && !one.claim).length
  const attempts = useMemo(() => {
    const labels = new Map<number, string>()
    for (const execution of executions) {
      if (execution.document.format !== 'agents') continue
      const policy = execution.document.flow
      const race = raceRoleId(policy)
      if (!policy.roles.some(role => role.id === race && role.kind === 'agent')) continue
      for (const round of execution.rounds) {
        if (round.role !== race || round.cards.length < 2) continue
        // The server records cards in lane order and keeps that order when a Seat is replaced.
        round.cards.forEach((card, index) => labels.set(card, `Attempt ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index] ?? index + 1}`))
      }
    }
    return labels
  }, [executions])
  const placed = useMemo(() => {
    const out = new Map<number, Placement>()
    const pending = new Set(executions.flatMap(run => [...pendingFlowCards(run, snapshot.pendingConsent)]))
    for (const intent of intents) {
      const role = flowStepOf(intent, flowRun, executions)
      // A live Run's completed card is an evidence verdict. Until the first
      // read succeeds, omitting it is honest; “nothing checked” is not.
      if (intent.state === 'done' && evidence === undefined && !role?.finished) continue
      out.set(
        intent.id,
        role?.kind === 'consent' && pending.has(intent.id)
          ? { column: 'needs', why: 'needs your answer' }
          : role?.kind === 'job' && role.live && !role.stopped && intent.state === 'open'
          ? { column: 'working', why: null }
          : placeCard({
          intent,
          evidence: evidenceForCard(intent, intents, evidence, flowRun, executions),
          flowStep: role,
          stranded: strandedFor(intent, now, attached) !== null,
          holderWaits: intent.claim
            ? waiting.has(sessionKey(intent.claim.runtime, intent.claim.sessionId as SessionId))
            : false,
          forPerson: role?.kind === 'person',
          live: role?.live ?? false,
          runStopped: role?.stopped ?? false,
          review: cardReview(intent, intents, snapshot.teams.get(room)?.members ?? [], evidence),
        }),
      )
    }
    return out
  }, [intents, evidence, now, attached, waiting, flowRun, executions, snapshot.pendingConsent])
  // Selection can arrive before evidence places a finished task, or before
  // a narrow pane switches from columns to the list. Focus each rendered
  // destination once so background evidence refreshes leave the keyboard alone.
  const lastFocus = useRef<string | null>(null)
  useEffect(() => {
    if (focusCard === undefined) {
      lastFocus.current = null
      return
    }
    if (view === 'board' && evidenceFailed && !placed.has(focusCard) && intents.some(task => task.id === focusCard)) {
      setView('list')
      return
    }
    const key = JSON.stringify([room, focusCard, view])
    if (lastFocus.current === key) return
    const frame = requestAnimationFrame(() => {
      const task = bodyRef.current?.querySelector<HTMLElement>(`[data-task-target="${focusCard}"]`)
      if (!task) return
      task.focus({ preventScroll: true })
      task.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      lastFocus.current = key
    })
    return () => cancelAnimationFrame(frame)
  }, [focusCard, room, view, evidenceFailed, placed, intents])

  const byColumn = useMemo(() => {
    const out = new Map<FactColumn, Intent[]>()
    for (const column of COLUMNS) out.set(column.id, [])
    for (const intent of intents) {
      const placement = placed.get(intent.id)
      if (placement) out.get(placement.column)?.push(intent)
    }
    return out
  }, [intents, placed])
  const shown = COLUMNS.filter(
    (column) => (column.id !== 'aside' && column.id !== 'done') || (byColumn.get(column.id)?.length ?? 0) > 0,
  )
  const waitingForEvidence = evidence === undefined && intents.some(intent => !placed.has(intent.id))

  /* The reason is only ever passed when there is one: `block` is the only verb
     that reads it, and handing the other four an explicit `undefined` makes
     every call site look like it might have meant something by it. */
  /**
   * The person's verb over a card. A step a flow addressed to them is answered
   * in `PersonStepDialog`, never here.
   *
   * Called with exactly the arguments that mean something — a trailing
   * `undefined` is dropped from the request either way, and sending one says
   * "I considered this and have nothing" where omitting it says nothing at
   * all, which is what the wire's optional fields are for.
   */
  const [retryCard, setRetryCard] = useState<{ run: string; card: number } | null>(null)
  const act = (id: number, verb: Verb, reason?: string): void => {
    if (verb === 'reopen') {
      const card = board?.intents.find((one) => one.id === id)
      const step = card ? flowStepOf(card, undefined, [...snapshot.flowExecutions.values()].filter((one) => one.goal === room)) : null
      if (step?.kind === 'check' && step.run) { setRetryCard({ run: step.run, card: id }); return }
    }
    void (reason !== undefined
      ? store.teamIntent(room, id, verb, reason)
      : store.teamIntent(room, id, verb)
    )
      .then(() => setTrouble(null))
      .catch((error: unknown) =>
        setTrouble(
          error instanceof Error && error.message
            ? error.message
            : `The host did not take “${verb}” on #${id}; the board is as it was.`,
        ),
      )
  }

  const openAdd = (): void => setDetailed(true)

  const runCheck = (
    card: number,
    name: string,
    answer?: { readonly seen: string; readonly digest: string },
  ): void => {
    setStarting(answer !== undefined)
    void (answer !== undefined
      ? store.runCheck(room, card, name, answer)
      : store.runCheck(room, card, name))
      .then((result) => {
        if (result.kind === 'unseen') {
          setAsking({ card, unseen: result.unseen })
          return
        }
        setAsking(null)
        setTrouble(null)
      })
      .catch((error: unknown) => {
        setAsking(null)
        setTrouble(
          error instanceof Error && error.message
            ? error.message
            : `${name} did not start on #${card}; nothing ran.`,
        )
      })
      .finally(() => setStarting(false))
  }

  const notices = trouble || waitingForEvidence ? <>
        {trouble && <Note tone="bad">{trouble}</Note>}
        {waitingForEvidence && (
          <Banner
            tone={evidenceFailed ? 'danger' : 'info'}
            title={evidenceFailed ? 'Evidence unavailable' : 'Checking current evidence'}
            role={evidenceFailed ? 'alert' : 'status'}
            actions={
              evidenceFailed ? (
                <BannerAction onClick={() => void store.loadBoardEvidence(room)}>Try again</BannerAction>
              ) : undefined
            }
          >
            {evidenceFailed
              ? 'The desk could not read the current facts for the remaining completed cards.'
              : 'The remaining completed cards will be placed after the desk reads their current facts.'}
          </Banner>
        )}
  </> : null

  const owner = usePane()?.paneId ?? ''
  // In a narrow window the bar has no room for New job, and it ends the list's filter row.
  const addAtFilter = view === 'list' && intents.length > 0, barGaveActs = useBarPlaces()?.given.acts ?? false
  const [addSeen, setAddSeen] = useState(true)
  useTopBarView(owner, {
    verb: { label: 'New job', icon: <PlusIcon />, disabled: record ? RECORD_REASON : false, run: openAdd }, verbInPage: addAtFilter, verbMark: addSeen ? undefined : <PlusIcon />,
    view: { content: close => <Menu close={close}>
      <MenuItem label="Board" disabled={layout.compact && 'Board needs at least 600px of content width'} onSelect={() => { setView('board'); close() }} />
      <MenuItem label="List" onSelect={() => { setView('list'); close() }} />
    </Menu> },
    // A wrapped Team refuses both for one reason, which More says once above them.
    moreRefusal: record && RECORD_REASON,
    more: [
      { label: 'Hand out', disabled: openCards === 0 ? 'There are no open cards' : !(peers?.some(peer => !peer.busy)) ? 'No member is idle' : false, run: () => setHanding(true) },
      { label: 'Start with a team', disabled: !emptyGoal || intents.length > 0 ? 'This Team already has work' : false, run: () => setStartingTeam(true) },
    ],
  }, Boolean(owner))

  return (
    /* The measured body owns Board/List admission independently of the shell's
       width, so a narrow Board can retain its compact list geometry. */
    <ToolPane ref={paneRef} variant="integrated" ground="page" className="@container/board">
      <ToolPaneBody ref={bodyRef} bleed={view === 'list'} inset="dense" className="[scrollbar-gutter:stable]">
        {notices && (view === 'list' ? <PaneColumn inset="reading" besideScrollbar className="flex flex-col gap-2">{notices}</PaneColumn> : notices)}
        {/* The goals on this board, above the work. A Room is permanent and a
            goal is not, so this is the only line that can ever say "finished" —
            and the refusal, when something is still live, is read here rather
            than thrown away, because it is an answer rather than a failure. */}
        {intents.length === 0 ? (
          <PaneColumn inset="reading">
            <EmptyState variant="inline" align="start" title="Nothing on the board yet" />
          </PaneColumn>
        ) : view === 'list' ? (
          <TeamBoardList focusCard={focusCard} intents={intents}
            add={barGaveActs && <ActInPage onSight={setAddSeen}><Tooltip>
              <TooltipTrigger render={<Button size="icon-sm" aria-label="New job" disabled={record} focusableWhenDisabled onClick={openAdd} />}><PlusIcon /></TooltipTrigger>
              <TooltipContent>{record ? RECORD_REASON : 'New job'}</TooltipContent>
            </Tooltip></ActInPage>} placed={placed} compact={layout.compact} grouped={layout.compact}
            unplacedTitle={evidenceFailed ? 'Evidence unavailable' : 'Checking current evidence'}
            defaultColumns={new Set<JobColumn>([
              'assignee', 'state', 'updated',
              ...(evidence?.cards.some(one => intents.some(intent => intent.id === one.card) && one.facts.some(fact => fact.record.fact.kind === 'pr')) ? ['pr' as const] : []),
              ...(evidence?.cards.some(one => intents.some(intent => intent.id === one.card) && (one.running.length > 0 || one.facts.some(fact => fact.record.fact.kind === 'check' || fact.record.fact.kind === 'ci'))) ? ['checks' as const] : []),
              ...(evidence?.cards.some(one => intents.some(intent => intent.id === one.card) && one.facts.some(fact => fact.record.fact.kind === 'diff')) ? ['changes' as const] : []),
            ])}
            searchText={intent => {
              const copy = jobCopy(intent, room, snapshot)
              const placement = placed.get(intent.id)
              const stranded = placement?.column === 'aside' ? null : strandedFor(intent, now, attached)
              const reviewSays = reviewLine(placement, room, snapshot)
              const reason = stranded !== null ? strandedCopy(intent, room, snapshot, stranded).listed
                : placement?.column === 'needs' ? reviewSays ?? placement.why : placement?.column === 'aside' ? placement.why : null
              const stateWords = placement ? FACT_COLUMNS.find(one => one.id === placement.column)!.title
                : snapshot.boardEvidenceFailed.has(room) ? 'Evidence unavailable' : 'Checking evidence'
              const outcome = intent.state === 'done' && !reason ? shownOutcome(intent, flowStepOf(intent, flowRun, executions)?.kind === 'person') : null
              // The words on the card keep a separator with what is before it; somebody typing them types a space.
              return [copy.holderName, copy.note, reason?.replaceAll('\u00a0', ' '), reviewSays?.replaceAll('\u00a0', ' '), stateWords, intent.role && stepName(intent.role),
                outcome, outcome && stepName(outcome), ...intent.files,
                ...(evidence?.cards.find(one => one.card === intent.id)?.facts.flatMap(one => one.record.fact.kind === 'pr' ? [`#${one.record.fact.number}`] : []) ?? [])]
            }} renderRow={(intent, columns) => (
            <IntentCard key={intent.id} listGrouped={layout.compact} listColumns={columns} intent={intent} room={room} attempt={attempts.get(intent.id)}
              placement={placed.get(intent.id) ?? null} now={now} attached={attached}
              evidence={evidenceForCard(intent, intents, evidence, flowRun, executions)} checks={evidence ?? NO_CHECKS}
              onRunCheck={name => runCheck(intent.id, name)}
              onAssign={goal && !intent.claim && intent.state === 'open' && inPlay.includes(intent) ? () => setAssigning(intent.id) : undefined}
              onAct={verb => verb === 'block' ? setStopping(intent) : act(intent.id, verb)} />
          )} />
        ) : (
          <Board derived data-layout="columns">
            {['needs', 'working', 'review', 'todo', 'ready', 'done', 'aside'].flatMap(id => shown.filter(column => column.id === id)).map((column) => {
              const cards = byColumn.get(column.id) ?? []
              return (
                <BoardColumn key={column.id} title={column.title} count={cards.length} data-column={column.id}>
                  {cards.map((intent) => (
                    <IntentCard
                      key={intent.id}
                      intent={intent}
                      room={room}
                      attempt={attempts.get(intent.id)}
                      placement={placed.get(intent.id) ?? null}
                      now={now}
                      attached={attached}
                      evidence={evidenceForCard(intent, intents, evidence, flowRun, executions)}
                      checks={evidence ?? NO_CHECKS}
                      onRunCheck={(name) => runCheck(intent.id, name)}
                      onAssign={goal && !intent.claim && intent.state === 'open' && inPlay.includes(intent) ? () => setAssigning(intent.id) : undefined}
                      onAct={(verb) =>
                        verb === 'block' ? setStopping(intent) : act(intent.id, verb)
                      }
                    />
                  ))}
                </BoardColumn>
              )
            })}
          </Board>
        )}
      </ToolPaneBody>
      {stopping && (
        <StopWork
          intent={stopping}
          record={record}
          onClose={() => setStopping(null)}
          onStop={(reason) => {
            act(stopping.id, 'block', reason)
            setStopping(null)
          }}
        />
      )}
      {asking && (
        <RunCheck
          unseen={asking.unseen}
          card={asking.card}
          busy={starting}
          record={record}
          onRun={() =>
            runCheck(asking.card, asking.unseen.check.name, {
              seen: asking.unseen.check.run,
              digest: asking.unseen.digest,
            })
          }
          onCancel={() => setAsking(null)}
        />
      )}
      {retryCard && <RetryCheck run={retryCard.run} card={retryCard.card} onClose={() => setRetryCard(null)} />}
      {handing && (
        <HandOut
          room={room}
          intents={inPlay}
          peers={peers ?? []}
          onClose={() => setHanding(false)}
          onTrouble={setTrouble}
        />
      )}
      {assigning !== null && goal && inPlay.some(one => one.id === assigning) ? (
        <GoalAssign view={goal} card={assigning} onClose={() => setAssigning(null)} />
      ) : null}
      {detailed && (
        <AddWork
          room={room}
          intents={intents}
          peers={peers ?? []}
          onClose={() => setDetailed(false)}
          onTrouble={setTrouble}
        />
      )}
      {startingTeam && emptyGoal && (
        <FrontDoor
          context={{ kind: 'project', root: emptyGoal.goal.root }}
          goal={{ id: emptyGoal.goal.id, revision: emptyGoal.goal.revision }}
          onClose={() => setStartingTeam(false)}
          onStarted={() => {
            // The same Goal, mid-start already — nothing here to navigate to
            // that this pane is not already showing.
            setStartingTeam(false)
          }}
        />
      )}
    </ToolPane>
  )
}

/**
 * Stopping a job, and the one field that makes the Blocked column worth having.
 *
 * The column existed before this verb did: an agent could put work down with
 * `release(blocked)` and a reason, and a person could only *abandon* it —
 * which is a different sentence, and a permanent one. So a person who knew a
 * job should not be worked right now had to say something they did not mean.
 *
 * The reason is asked for rather than hoped for. A card in Blocked that does
 * not say what stopped it is a card the next reader has to go to the channel
 * about, which is the trip the whole board exists to save — and the drag that
 * lands here is exactly the moment the person knows the answer.
 */
const StopWork = ({
  intent,
  record,
  onClose,
  onStop,
}: {
  intent: Intent
  /** The Team wrapped while this was open — a Run that ends wraps its Team, under whoever is stopping a card (#1317). */
  record: boolean
  onClose: () => void
  onStop: (reason: string) => void
}) => {
  const [reason, setReason] = useState('')
  return (
    <Dialog
      title={`Stop #${intent.id}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="default" disabled={record} title={record ? RECORD_REASON : undefined} onClick={() => onStop(reason)}>
            Stop it
          </Button>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
        </>
      }
    >
      <p>
        “{intent.title}” goes to Blocked. Any claim on it is released, and a finished dependency
        will not start it again — only a deliberate reopen will.
      </p>
      {/* Allowed through empty, and told what that costs. Refusing would put
          a modal between a person and a board they are allowed to change;
          saying nothing about it would produce the silent card this field
          exists to prevent. */}
      <Field
        label="Why it is stopped"
        optional
        hint={reason.trim()
          ? 'The card will say this, and so will the room.'
          : 'Without a reason the card says only that you stopped it.'}
      >
        {(control) => (
          <Input
            {...control}
            autoFocus
            value={reason}
            placeholder="Waiting on the rename"
            onChange={(event) => setReason(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !record) onStop(reason)
            }}
          />
        )}
      </Field>
      {record && <Note>{RECORD_REASON}</Note>}
    </Dialog>
  )
}

/**
 * One job, as a card.
 *
 * A card never repeats its own state — the column already said it, and that is
 * the whole claim a board makes over a list. What it does carry is everything
 * the column *cannot* say: who holds it, why it stopped, how long it has been
 * sitting there, and what it is waiting on.
 */
import { seatCeilingOf } from '../lib/ceilings'
import { CeilingChip } from './CeilingChip'

/** A reason standing on a line of its own starts as a sentence does. */
const sentence = <T extends string | null>(words: T): T => (words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : words) as T

const IntentCard = ({
  listColumns,
  listGrouped = false,
  intent,
  room,
  attempt,
  placement,
  now,
  attached,
  evidence,
  checks,
  onRunCheck,
  onAssign,
  onAct,
}: {
  listGrouped?: boolean
  listColumns?: ReadonlySet<JobColumn>
  intent: Intent
  room: string
  attempt?: string
  placement: Placement | null
  /** The pane's clock, so a lease runs out on screen and not only on re-render. */
  now: number
  /** The host's peer list, as a predicate. `null` until it has answered. */
  attached: null | ((claim: { runtime: string; sessionId: string }) => boolean)
  /** What the desk observed on this card; undefined when nothing. */
  evidence: CardEvidence | undefined
  /** The checks the room's project names: to run, refused, or none readable. */
  checks: BoardChecks
  onRunCheck: (name: string) => void
  onAssign?: () => void
  onAct: (verb: Verb) => void
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const [reviewDialog, setReviewDialog] = useState<'review' | 'answer' | 'revise' | null>(null)

  /* The role this card was addressed to, as the running flow defines it.
     A room with no flow has no entry here at all, which is every room that
     existed before flows — and then every branch below falls through to what
     the card has always drawn. */
  const role = useMemo(
    () =>
      flowStepOf(
        intent,
        (snapshot.flowRuns.get(room) ?? []).find(
          (one) => one.state === 'running' || one.state === 'stalled',
        ),
        [...snapshot.flowExecutions.values()].filter((one) => one.goal === room),
      ),
    [intent, room, snapshot.flowRuns, snapshot.flowExecutions],
  )

  const hostRun = runOfCard(intent, [...snapshot.flowExecutions.values()].filter(run => run.goal === room))
  const door = stepDoor(intent, hostRun)
  const sendBack = door?.kind === 'review' && door.sendBack
  const host = role?.kind === 'job' || role?.kind === 'consent'
  const restricted = host || Boolean(hostRun?.providers && (hostRun.state === 'stopped' || hostRun.state === 'stalled'))
  const hostWork = host && hostRun ? <FlowHostWork execution={hostRun} card={intent.id} /> : null
  const heading = splitCardTitle(intent.title)
  const cardTitle = attempt ?? heading.title
  const checkOperation = role?.kind === 'check' && role.run
    ? snapshot.flowExecutions.get(role.run)?.operations.find((one) => one.kind === 'check' && one.card === intent.id)
    : null
  const canRetryCheck = checkOperation?.state === 'finished' || checkOperation?.state === 'uncertain'

  const openReviewDialog = (): void => { if (role?.review && role.run) setReviewDialog('review') }
  const openAnswerDialog = (): void => { if (role && !record) setReviewDialog(role.unchanged ? 'review' : 'answer') }

  const { assignee, holderName, holderSeat, note: cardNote, dependency } = jobCopy(intent, room, snapshot)
  const note = [...new Set([cardNote, heading.body, role?.finished ? stepWords(intent.detail) : null].filter(Boolean))].join('\n\n') || null
  const record = isRecord(snapshot.goals.get(room))
  const session = assignee
    ? snapshot.sessions.get(sessionKey(assignee.runtime, assignee.sessionId as SessionId))
    : null
  const stranded = role?.continued ? null : strandedFor(intent, now, attached)
  const strandedWords = stranded !== null ? strandedCopy(intent, room, snapshot, stranded) : null
  const holderCeiling = intent.claim
    ? seatCeilingOf(session?.settings, snapshot.flowRuns.get(room) ?? [], intent.claim.runtime, intent.claim.sessionId)
    : null

  /* The referee's verbs. The user's word is final over any claim, which is why
     these are on every card rather than behind the holder — and why they are
     behind one glyph rather than spread across the foot: three ghost buttons
     cost the width the title needed, and named the same four actions on every
     card whether or not they applied. */
  const verbs: readonly {
    verb: Verb
    label: string
    danger?: boolean
    review?: true
    answer?: true
  }[] = restricted ? [] : [
    /* A card a flow addressed to *the person* is a step, not an absence: the
       round opened, the loop is waiting, and what they answer is what the next
       rule branches on. So the menu opens its question, which reads what is
       still open before it takes a word the role declared, rather than "Mark
       done", which would finish the card and leave the run with nothing to
       read. A person role that declares no outcomes at all — UC1's
       own referee (`kind: person`, no `outcomes:`) is exactly this shape —
       has nothing to "Answer", but the person still needs a way to finish the
       card, so this falls back to "Mark done" rather than leaving the menu
       with no finishing verb at all. */
    ...(role?.continued ? [] // Nothing reads an answer to a Run that a newer Run continues.
      : role?.kind === 'person' && role.review && role.outcomes.length > 0 && intent.state !== 'done' && intent.state !== 'abandoned'
      ? [{ verb: 'done' as const, label: reviewDoorLabel(door), review: true as const }]
      : role?.kind === 'person' && (role.unchanged || role.outcomes.length > 0) && intent.state !== 'done' && intent.state !== 'abandoned'
        ? [{ verb: 'done' as const, label: 'Answer…', answer: true as const }]
      : intent.state !== 'done' && intent.state !== 'abandoned'
        ? [{ verb: 'done' as const, label: 'Mark done' }]
        : []),
    ...(intent.state === 'claimed'
      ? [{ verb: 'release' as const, label: `Take it back off ${holderName}` }]
      : []),
    ...(role?.kind === 'check'
      ? canRetryCheck ? [{ verb: 'reopen' as const, label: 'Run this check again…' }] : []
      : intent.state === 'done' || intent.state === 'abandoned' || intent.state === 'blocked'
      ? [{ verb: 'reopen' as const, label: 'Put back in play' }]
      : []),
    /* Stopping is not finishing and not dropping: it says the work should not
       be worked *for now*, and only a deliberate reopen starts it again. It
       was an agent-only verb until the board grew a Blocked column the user
       could not put anything in. */
    ...(intent.state === 'open' || intent.state === 'claimed'
      ? [{ verb: 'block' as const, label: 'Stop it — say why' }]
      : []),
    /* Dropping work is not finishing it, and a board with only `Done` makes
       the reader lie to it to clear a card. Unclaimed work only: taking a card
       away from an agent mid-claim is `Release`. */
    ...(intent.state === 'open' || intent.state === 'blocked'
      ? [{ verb: 'abandon' as const, label: endsWithoutMerging(intent, hostRun) ? 'End run without merging' : 'Abandon', danger: true }]
      : []),
  ]

  const busy = evidence?.running[0]?.name ?? null
  const checkItems: readonly {
    readonly key: string
    readonly label: string
    readonly why: string | null
  }[] =
    intent.state === 'abandoned' || role?.continued
      ? []
      : [
          ...checks.checks.map((name) => ({
            key: name,
            label: `Run ${name}`,
            why:
              busy === null
                ? null
                : `${busy} is running on this card, and one check runs on a card at a time`,
          })),
          ...checks.refused.map((one) => ({
            key: one.name,
            label: `Run ${one.name}`,
            why: `${CHECKS_FILE_WORDS} refuses it; the project's page says why`,
          })),
          ...(checks.unreadable
            ? [{ key: '', label: 'Run a check', why: `${CHECKS_FILE_WORDS} cannot be read` }]
            : []),
        ]

  const primary = role?.continued ? undefined : intent.state === 'done' || intent.state === 'abandoned' || (intent.state === 'blocked' && intent.blockedBy === 'hand')
    ? verbs.find(one => one.verb === 'reopen')
    : intent.state !== 'claimed' && role?.kind === 'person' && role.outcomes.length > 0
      ? verbs.find(one => one.review || one.answer)
      // Nobody is working on it: taking it back is the one move, and it is on the card.
      : strandedWords ? verbs.find(one => one.verb === 'release')
      : undefined
  const menuVerbs = verbs.filter(one => !listColumns || record || one !== primary)
  const actions = restricted ? null : (
        menuVerbs.length > 0 || checkItems.length > 0 || onAssign ? (
          <Popover label={<MoreIcon />} triggerVariant={{ variant: 'muted', size: 'icon-xs' }} title={`What to do with #${intent.id}`} align="right" icons="none">
            {(close) => (
              <Menu close={close}>
                {/* A wrapped Team refuses every row for one reason, said once above them. */}
                <MenuGroup refusal={record && RECORD_REASON}>
                  {onAssign ? <MenuItem label="Give this to…" onSelect={onAssign} /> : null}
                  {sendBack && <MenuItem label={`${SEND_BACK_TO_WRITER}…`} onSelect={() => setReviewDialog('revise')} />}
                  {onAssign && (checkItems.length > 0 || verbs.length > 0) ? <MenuSeparator /> : null}
                  {checkItems.map((one) => (
                    <MenuItem
                      key={`check:${one.key}`}
                      label={one.label}
                      disabled={one.why ?? false}
                      onSelect={() => onRunCheck(one.key)}
                    />
                  ))}
                  {checkItems.length > 0 && menuVerbs.length > 0 && <MenuSeparator />}
                  {menuVerbs.map((one) => (
                    <MenuItem
                      key={one.verb}
                      label={one.label}
                      danger={one.danger}
                      onSelect={() => one.review ? openReviewDialog() : one.answer ? openAnswerDialog() : onAct(one.verb)}
                    />
                  ))}
                </MenuGroup>
              </Menu>
            )}
          </Popover>
        ) : undefined
  )
  const latest = (kind: 'pr' | 'diff') => [...evidence?.facts ?? []]
    .filter(one => one.record.fact.kind === kind).sort((a, b) => b.record.observedAt - a.record.observedAt)[0]
  const pr = latest('pr')
  const diff = latest('diff')
  // The commits this card's figures count. A Flow's Team has its own ways to a card's change.
  const recorded = diff?.record.fact.kind === 'diff' && diff.record.fact.files > 0 && diff.record.fact.from !== diff.record.fact.to
    && !recordedTeamRange(snapshot, room) ? { fact: diff.record.fact, checkout: diff.record.checkout } : null
  const openChanges = recorded && (() => {
    store.openDetailsTab('changes')
    const project = snapshot.goals.get(room)?.goal.root ?? snapshot.teams.get(room)?.root
    const { files, added, removed, from, to, commits } = recorded.fact
    requestTaskChange({ room, task: intent.id, title: intent.title, branch: recorded.checkout?.branch ?? null, from, to,
      counted: { files, added, removed }, ...(commits ? { commits } : {}),
      folders: [...new Set([recorded.checkout?.cwd, project].filter(path => typeof path === 'string'))] })
  })
  const checkFacts = [...evidence?.facts ?? []].filter(one => one.record.fact.kind === 'check' || one.record.fact.kind === 'ci')
  // The host normally folds facts; retain only the newest observation of each check here too.
  const latestChecks = new Map<string, typeof checkFacts[number]>()
  for (const one of [...checkFacts].sort((a, b) => a.record.observedAt - b.record.observedAt)) {
    const fact = one.record.fact
    latestChecks.set(fact.kind === 'check' ? `check:${fact.name}` : fact.kind, one)
  }
  const checksNow = [...latestChecks.values()]
  const checkWords = evidence?.running.length ? 'Running'
    : checksNow.length === 0 ? '—'
    : checksNow.some(one => !isCurrent(one.freshness)) ? 'Stale or unknown'
    : checksNow.some(one => chipOf(one).outcome === 'failed' || chipOf(one).outcome === 'timed out') ? 'Failed'
    : checksNow.some(one => one.record.fact.kind === 'ci' && ciVerdict(one.record.fact.checks) === 'running') ? 'Running'
    : checksNow.every(one => chipOf(one).outcome === 'passed') ? 'Passed' : 'Not passed'
  const stateWords = placement ? FACT_COLUMNS.find(one => one.id === placement.column)!.title
    : snapshot.boardEvidenceFailed.has(room) ? 'Evidence unavailable' : 'Checking evidence'
  const reviewSays = reviewLine(placement, room, snapshot)
  const reason = sentence((listColumns ? strandedWords?.listed : strandedWords?.tag) ?? (placement?.column === 'needs' ? reviewSays ?? placement.why : placement?.column === 'aside' ? placement.why : null))
  /* Where the card waits for nobody, the review is a fact rather than what it asks. A sentence, so it takes a line of
     its own and wraps: a chip would cut it. */
  const reviewed = placement?.column === 'needs' || !reviewSays ? null
    : <Text as="div" role="meta" className="whitespace-normal break-words" data-card-review="">{sentence(reviewSays)}</Text>
  const visibleOutcome = intent.state === 'done' && !reason && intent.outcome ? stepName(shownOutcome(intent, role?.kind === 'person')!) : null
  const needsOwner = !host && !role?.continued && !assignee && (intent.state === 'open' || intent.state === 'blocked')
  const forPerson = role?.kind === 'person' && role.live
  const attribution = assignee && intent.state === 'done' ? 'Completed by'
    : assignee && intent.state === 'blocked' && intent.blockedBy === 'hand' ? 'Stopped by' : null
  const holderDescription = intent.state === 'claimed' ? `Open the conversation ${holderName} is holding this in` : `Open ${holderName}'s conversation`
  const runtime = assignee && snapshot.runtimes.find(info => info.id === assignee.runtime)
  const brand = runtime ? brandForRuntime(runtime) : null
  const mark = brand ? <BrandMark brand={brand} size={16} /> : <AgentIcon size={16} />
  const face = assignee ? <IconTile variant="bare" shape="face" size="navigation">{mark}</IconTile> : null
  /* The card in columns: what it asks of a person, the answer it left, its age and the part it plays. */
  const asks = strandedWords?.tag ?? (placement?.column === 'needs' ? reviewSays ?? placement.why : null)
  const left = placement?.column === 'aside' && placement.why ? sentence(placement.why) : null
  const answer = !asks && intent.outcome ? stepName(shownOutcome(intent, role?.kind === 'person')!) : null
  const age = describeAge(now - intent.updatedAt)
  const summary = evidenceSummary(evidence, intent.state === 'done')
  const waitsOn = !dependency && intent.dependsOn.length > 0
  const part = intent.role ? <Text role="muted" ink="muted" truncate className="min-w-0" title={stepName(intent.role)}>{(assignee || needsOwner) && '· '}{stepName(intent.role)}</Text> : null
  const primaryButton = primary && !record ? (
    <Button variant="outline" size="sm" shorten title={primary.label} onClick={() => primary.answer ? openAnswerDialog() : primary.review ? openReviewDialog() : onAct(primary.verb)}>
      {/* A long agent name shortens here: the button never leaves its card. */}
      {primary.label}
    </Button>
  ) : null
  const personAdditions = intent.personAdditions && (
    <PreservedText compact label={PERSON_ADDITIONS_LABEL} value={intent.personAdditions} data-board-row />
  )

  return (
    <>
    {listColumns ? (
      <TableRow interactive tabIndex={-1} data-task-target={intent.id} data-job={intent.id}>
        <TableCell className="whitespace-normal min-w-0 max-w-0">
          <span><Text role="meta">#{intent.id}</Text>{' '}<Text role="row" className="break-words [overflow-wrap:anywhere]" title={intent.title}>{cardTitle}</Text>{intent.role && !attempt && <> <Chip tone="neutral">{stepName(intent.role)}</Chip></>}</span>
          {hostWork}
          {reviewed}
          {attempt && <Text as="div" role="muted" truncate title={intent.title}>{intent.title}</Text>}
          {note && note !== intent.title && <Text role="meta" className="whitespace-normal line-clamp-2 break-words [overflow-wrap:anywhere]" title={note}>{note}</Text>}
          {personAdditions}
          {intent.files.length > 0 && <Text role="meta" className="block min-w-0 truncate" title={`Owns ${intent.files.join(', ')} while claimed`}>{intent.files.join(', ')}</Text>}
          {!host && listColumns.has('assignee') && <span className="@[720px]/board:hidden">
            {assignee ? <Button variant="ghost" size="inline" onClick={() => void store.openSession(assignee.sessionId as SessionId, { runtime: assignee.runtime })}
              title={`Open ${holderName}'s conversation`} aria-label={`Open ${holderName}'s conversation`} className="max-w-full gap-1.5">
              {face}{holderName !== intent.title && <Text role="meta" className="min-w-0 truncate">{holderName}</Text>}
            </Button> : !listGrouped && <Text role="meta" className="block truncate" title={holderName}>{holderName}</Text>}
          </span>}
          {listGrouped && (reason || visibleOutcome) && <Text role="meta" className="block whitespace-normal break-words" data-card-review={reviewSays ? '' : undefined}>{reason ?? visibleOutcome}</Text>}
          {listColumns.has('state') && <span className="@[520px]/board:hidden"><Text role="meta">{stateWords}{reason ? ` · ${reason}` : visibleOutcome ? ` · ${visibleOutcome}` : ''}</Text></span>}
        </TableCell>
        {listColumns.has('assignee') && <TableCell className={`${JOB_COLUMN_CLASS.assignee} w-40 max-w-40`}>
          {host ? <Text role="meta">Plugin</Text> : assignee ? <Button variant="ghost" size="inline" bordered={false} edgePlate="line" onClick={() => void store.openSession(assignee.sessionId as SessionId, { runtime: assignee.runtime })} title={`Open ${holderName}'s conversation`} className="flex gap-2">{face}{holderName !== intent.title && <span className="min-w-0 truncate" title={holderName}>{holderName}</span>}</Button>
            : <span className="flex max-w-full items-center gap-2">{holderName !== '—' && face}<Text role="meta" className="min-w-0 truncate" title={holderName}>{holderName}</Text></span>}
        </TableCell>}
        {listColumns.has('state') && <TableCell className={`${JOB_COLUMN_CLASS.state} whitespace-normal`}>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <StateMark details={visibleOutcome ? [visibleOutcome] : []}>{stateWords}</StateMark>
          </span>
          {reason && <Text role="meta" className="block whitespace-normal break-words" title={reason} data-card-review={reviewSays ? '' : undefined}>{reason}</Text>}
        </TableCell>}
        {listColumns.has('pr') && <TableCell className={JOB_COLUMN_CLASS.pr}>
          {pr?.record.fact.kind === 'pr' ? <Button variant="link" size="inline" disabled={!pr.record.fact.url} title={standingWords(pr.freshness)} onClick={() => pr.record.fact.kind === 'pr' && pr.record.fact.url && openExternal(pr.record.fact.url)}>
            #{pr.record.fact.number}{!isCurrent(pr.freshness) && ' · stale or unknown'}
          </Button> : <Text role="meta">—</Text>}
        </TableCell>}
        {listColumns.has('checks') && <TableCell className={JOB_COLUMN_CLASS.checks}><span className="inline-flex items-center gap-1.5" title={checksNow.map(one => `${chipOf(one).label}: ${standingWords(one.freshness)}`).join(' · ')}>
          {checkWords !== '—' && <Dot tone={checkWords === 'Passed' ? 'success' : checkWords === 'Failed' ? 'danger' : 'neutral'} />}<Text role="meta">{checkWords}</Text>
        </span></TableCell>}
        {listColumns.has('changes') && <TableCell numeric className={JOB_COLUMN_CLASS.changes}>
          {diff?.record.fact.kind === 'diff' ? openChanges
            ? <Button variant="link" size="inline" aria-label={`See changes of #${intent.id}`} title={standingWords(diff.freshness)} onClick={openChanges}><ChangeStats added={diff.record.fact.added} removed={diff.record.fact.removed} />{!isCurrent(diff.freshness) && <Text role="meta"> · stale or unknown</Text>}</Button>
            : <span title={standingWords(diff.freshness)}><ChangeStats added={diff.record.fact.added} removed={diff.record.fact.removed} />{!isCurrent(diff.freshness) && <Text role="meta"> · stale or unknown</Text>}</span> : <Text role="meta">—</Text>}
        </TableCell>}
        {listColumns.has('updated') && <TableCell numeric className={JOB_COLUMN_CLASS.updated}><Text role="meta" numeric title={new Date(intent.updatedAt).toLocaleString()}>{describeAge(now - intent.updatedAt)}</Text></TableCell>}
        <TableCell align="end" className="w-px">
          {primaryButton}
        </TableCell>
        <TableCell align="end" className="w-px">
          <TableRowActions>{actions}</TableRowActions>
        </TableCell>
      </TableRow>
    ) : <BoardCard data-task-target={intent.id} tabIndex={-1}
      title={attempt ? <span title={intent.title}>{attempt}</span> : cardTitle}
      aside={`#${intent.id}`}
      attention={asks ? <span data-card-review={reviewSays ? '' : undefined}><StateMark state="needs" whole>{sentence(asks)}</StateMark></span> : reviewed}
      note={strandedWords?.sentence ?? (attempt ? note ?? intent.title : note !== intent.title ? note : null)}
      owner={hostWork ?? (
        assignee ? (
          <Button variant="ghost" size="inline" edgePlate="line"
            type="button"
            onClick={() => void store.openSession(assignee.sessionId as SessionId, { runtime: assignee.runtime })}
            /* Said once. With the conversation loaded, the card on the names
               says who holds this and opens it, and a native tooltip on the
               same rest stacks a second box on the card — so there the
               sentence is the description the platform *exposes* instead. With
               no card to show, it stays the tooltip.

               "Exposes" to the letter: what was measured is that Chromium 148
               reports `aria-description` and `title` alike as the button's
               description in the accessibility tree. What any one assistive
               technology then announces is its own business, and
               `aria-description` is still ARIA 1.3. */
            {...(session
              ? { 'aria-description': holderDescription }
              : { title: holderDescription })}
            className="min-w-0 justify-start text-left"
          >
            {/* The face and the names, as one trigger: the holder is who a
                reader rests on, and the name is where they rest. A *session*
                card rather than a member's: the board knows which
                conversation holds this and nothing about the room's roster,
                and the one fact a member card would add — the job — is the
                card this holder is sitting on. Only when the conversation is
                open here; a claim by one this renderer has never loaded has
                nothing to report, and an invented card is worse than none —
                and then the three fall back into the button's own row, which
                lays them out the same. */}
            <SessionHoverCard
              pointerMotionOnly
              session={session ?? null}
              className="flex min-w-0 flex-1 items-center gap-1.5"
            >
              <span aria-hidden="true" className="inline-flex shrink-0">{mark}</span>
              {/* Two names, and neither is allowed to starve the other.
                  `flex-1` on the left with `shrink-0` on the right meant the
                  right one kept every pixel it asked for and the left one paid
                  for all of it — so a Cursor conversation called "checkout
                  tests" drew as `Curs… checkout tests`, with the *harness* cut
                  to four letters to make room for a title that is the less
                  important of the two. Half the row each, both truncating, is
                  the only split that cannot produce that: when either is short
                  the other takes the slack, and when both are long they lose
                  the same amount. */}
              {/* Who holds it, then the part it plays: a role identifies a card,
                  and on a flow's board it is the fact a reader scans for. */}
              <Text role="navigation" truncate className="min-w-0">
                {/* A finished card's lane and age already say it is over; the
                    word stays for a reader who hears one card at a time. */}
                {attribution && <span className={intent.state === 'done' ? 'sr-only' : undefined}>{attribution} </span>}{holderName}
              </Text>
              {part}
              {/* The conversation's own title, when it is not already the name
                  on the left. Compared against what is *drawn*, not against the
                  nickname: with no nickname the left falls back to the title,
                  and comparing to the nickname printed it twice. No tooltip of
                  its own, though it truncates: it is drawn only when the
                  conversation is loaded, so always inside the card's trigger,
                  and the card's heading is this title, with a card's width to
                  draw it in — a tooltip as well would be the second box on one
                  rest that the button's sentence stopped being. The whole of a
                  long one is in the conversation the button opens. */}
              {!holderSeat && !attribution && session?.title && session.title !== holderName && session.title !== intent.title && (
                /* And below a column width of about thirteen rems it is not
                   drawn at all. Half a row each is the right split while there
                   is a row to split; at 176px — five columns inside a room —
                   half of one is four letters, and `Gam… check…` tells a reader
                   neither of the two things it was trying to say. The column is
                   the container that decides, because the pane's width is not
                   the card's width on a board of five. */
                <Text
                  role="muted"
                  ink="muted"
                  truncate
                  className="hidden min-w-0 @[13rem]/board-column:inline"
                >
                  · {session.title}
                </Text>
              )}
              {holderCeiling && <CeilingChip compact ceiling={holderCeiling.ceiling} note={holderCeiling.note} />}
            </SessionHoverCard>
          </Button>
        ) : needsOwner || part ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {needsOwner && <Text role="muted" ink="muted" truncate className="min-w-0">{forPerson ? 'Assigned to you' : 'Unassigned'}</Text>}
            {part}
          </span>
        ) : undefined
      )}
      /* How long since anything happened to it: the number a person is after on
         a board is "how long has that been sitting there". A lane of work in
         progress turns beside it, and an answer the flow recorded stands
         before it. */
      standing={
        <StateMark state={placement?.column === 'working' ? 'working' : 'quiet'}
          details={left || answer ? [age] : []}
          title={`Last changed ${new Date(intent.updatedAt).toLocaleString()}`}>
          {left ?? answer ?? age}
        </StateMark>
      }
      meta={summary || openChanges || intent.files.length > 0 || waitsOn || intent.handoff || personAdditions ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {personAdditions}
          <EvidenceChips id={intent.id} title={intent.title} card={evidence} finished={intent.state === 'done'} />
          {openChanges && <Button variant="outline" size="xs" title="Open the commits of this task in Changes" onClick={openChanges}>See changes</Button>}
          {/* The paths a claim owns: what makes parallel edits safe, and the
              reason a second claim on them is refused. */}
          {intent.files.length > 0 && (
            <span className="max-w-full min-w-0 truncate" title={`Owns ${intent.files.join(', ')} while claimed`}>{intent.files.join(', ')}</span>
          )}
          {waitsOn && (
            <span
              className="inline-flex items-center gap-1"
              title={`Depends on ${intent.dependsOn.map((one) => `#${one}`).join(', ')}`}
            >
              <BranchIcon size={14} />
              <Text role="meta" numeric>{intent.dependsOn.length}</Text>
            </span>
          )}
          {/* A finished job that left a context package says so, because the
              package is the whole point of finishing one here: it is what the
              next agent reads instead of asking. */}
          {intent.handoff && (
            <span
              className="inline-flex items-center gap-1"
              title={intent.handoff}
            >
              <HandoffIcon size={14} />
              <span>handoff</span>
            </span>
          )}
        </span>
      ) : undefined}
      nextAction={placement?.column === 'needs' && (intent.blockedBy === 'hand' || role?.live || canRetryCheck || strandedWords) ? primaryButton : null}
      actions={actions}
    />}
    {reviewDialog === 'revise' && sendBack && hostRun && !record && <WriterFeedback
      onSend={async feedback => { await store.reviewFlowAgain(hostRun.id, intent.id, feedback) }} onClose={() => setReviewDialog(null)} />}
    {reviewDialog && reviewDialog !== 'revise' && role && <PersonStepDialog room={room} intent={intent} role={role} mode={reviewDialog}
      initialAnswer={door?.kind === 'review' && door.merge ? 'merged' : undefined} onClose={() => setReviewDialog(null)} />}
    </>
  )
}

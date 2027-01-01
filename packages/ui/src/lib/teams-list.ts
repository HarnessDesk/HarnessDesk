/** Plain held facts in, project groups and host read marks out. */
import { endedOnPersonAnswer, type FlowExecution, type GoalView, type Session, type SessionKey, type TeamState } from '@harnessdesk/protocol'
import { stepName } from './flow-model'
import { runReasonWords } from './run-reason'
import { goalName } from './goals'
import type { SeatRow, teamOverview } from './team-overview'
import { reviewRound } from './team-run-facts'
import type { StrandedCard } from './stranded'
import { teamRunStory } from './run-story'

export interface TeamListInput {
 readonly team: TeamState
 readonly goal: GoalView | null
 readonly pendingConsent?: readonly import('@harnessdesk/client/views').LiveFlowConsent[] | null
 readonly execution: FlowExecution | null
 readonly sessions?: ReadonlyMap<SessionKey, Session>
 readonly overview: ReturnType<typeof teamOverview>
 /** Cards of a Run a newer Run continues: history, so they are not unfinished work. */
 readonly leftBehind?: ReadonlySet<number>
 /** The ended Run still owns a live original turn, as the timeline reads it. */
 readonly stopping?: boolean
 readonly total?: { readonly money: number | null; readonly turns: number | null }
 /** Claimed cards whose agent the window can see is not working on them (`lib/stranded.ts`). */
 readonly stranded?: readonly StrandedCard[]
}
export interface TeamsPrefs {
 readonly hidden: Readonly<Record<string, string>>
}
export type TeamFilter = 'active' | 'needs-you' | 'settled'
export type TeamListState = SeatRow['state'] | 'settled' | 'wrapped' | 'wrapping' | 'stopped' | 'stopping'
export interface TeamListRow {
 readonly id: string
 readonly project: string
 readonly sentence: string
 readonly seats: readonly SeatRow[]
 readonly state: TeamListState
 readonly since: number | null
 readonly detail: string | null
 readonly total: { readonly money: number | null; readonly turns: number | null }
 readonly active: boolean
 readonly ready: boolean
 readonly change: string
 readonly unread: boolean
 readonly hidden: boolean
}
/** The project keeps finished work reachable until it is wrapped. */
export const teamInSidebar = (row: TeamListRow | undefined): boolean => Boolean(row && (row.active || row.ready))

export interface TeamListGroup { readonly project: string; readonly rows: readonly TeamListRow[] }

const strings = (raw: unknown): Record<string,string> => Object.fromEntries(
 typeof raw === 'object' && raw !== null && !Array.isArray(raw)
  ? Object.entries(raw).filter((entry): entry is [string,string] => typeof entry[1] === 'string') : [])
export const readTeamsPrefs = (value: unknown): TeamsPrefs => {
 const raw = typeof value === 'object' && value !== null ? value as Record<string,unknown> : {}
 return {hidden:strings(raw.hidden)}
}
const emptyPrefs: TeamsPrefs = {hidden:{}}
const firstTime = (values: readonly (number | null | undefined)[]): number | null => {
 const known = values.filter((one): one is number => typeof one === 'number' && one > 0 && Number.isFinite(one))
 return known.length ? Math.min(...known) : null
}

export const teamNeedsSeat = (goal: GoalView | null | undefined, team: TeamState | null | undefined, execution: FlowExecution | null | undefined): boolean =>
 goal?.goal.state === 'open' && goal.goal.origin?.kind === 'person' && !goal.reservation && !execution
 && !goal.waitingOn?.length && !goal.problem && goal.members?.length === 0 && team?.members.length === 0
 && team.intents.some(card => card.state === 'open')

export const teamListRow = ({team,goal,execution,overview,total,stopping,leftBehind}: TeamListInput, prefs: TeamsPrefs = emptyPrefs): TeamListRow => {
 const seats = overview.seats
 const wrapped = goal?.goal.state === 'wrapped'
 const waiting = overview.needsYou[0]
 const blocked = seats.find(one => one.state === 'needs-you')
 const needsSeat = teamNeedsSeat(goal, team, execution)
 const needs = !wrapped && (needsSeat || Boolean(waiting || blocked || overview.run?.needsYou) || goal?.activity === 'needs-you' || execution?.state === 'stalled' || (execution?.end?.kind === 'unrouted' && !endedOnPersonAnswer(execution)) || Boolean(execution?.keptAnswer))
 const unreadSeats = seats.filter(one => one.state === 'unread')
 const workingSeats = seats.filter(one => one.state === 'working')
 const unfinished = team.intents.some(card => card.state !== 'done' && card.state !== 'abandoned' && !leftBehind?.has(card.id))
 const settled = !needs && workingSeats.length === 0 && !unfinished && !goal?.waitingOn?.length &&
  execution?.state !== 'running' && execution?.state !== 'stalled' && execution?.state !== 'stopped' &&
  (goal ? goal.activity === 'ready-to-wrap' : execution?.state === 'settled')
 const state: TeamListState = wrapped ? 'wrapped' : execution?.state === 'stopped' && stopping ? 'stopping' : needs ? 'needs-you' : unreadSeats.length ? 'unread'
  : goal?.goal.state === 'wrapping' ? 'wrapping' : execution?.state === 'stopped' ? 'stopped' : workingSeats.length ? 'working'
   : settled ? 'settled' : 'idle'
 const ready = settled && !wrapped && goal?.goal.state !== 'wrapping'
 const active = !wrapped && !ready
 // The Run has start/end stamps, but no per-round transition timestamps.
 // Use attention/claim observations when present; do not invent a round age.
 const since = state === 'needs-you' ? firstTime([...overview.needsYou.map(one => one.since), ...seats.filter(one => one.state === 'needs-you').map(one => one.since)]) ??
   (execution?.state === 'stalled' || execution?.end?.kind === 'unrouted' ? execution.endedAt ?? null : null)
  : state === 'unread' ? firstTime(unreadSeats.map(one => one.since))
   : state === 'working' ? firstTime(workingSeats.map(one => one.since))
    : state === 'settled' || state === 'stopped' ? execution?.endedAt ?? null
     : wrapped ? goal?.goal.updatedAt ?? null : null
 const round = overview.run
 const after = goal?.waitingOn?.length ? `After ${goal.waitingOn.map(one => one.sentence).join(' · ')}` : null
 // An ended Run tells its own story first: a review round's bookkeeping is not why it stopped.
 const story = execution ? teamRunStory(execution, team.intents, overview.run) : null
 // The person's own answer ended it: the card says that decision in the Work view's words, never the host's
 // routing note ("answered disagree; no rule continues from it"), so a declined plan never reads as a finished build.
 // An answer no step follows says what happened in its title, so the title leads.
 const ended = story && execution?.state !== 'running' && story.from === 'run' && story.state === 'needs-you'
  ? story.unrouted ? `${story.title}\n${story.detail}` : story.detail
  : story && execution && story.state === 'stopped' && endedOnPersonAnswer(execution) ? `${story.title}. ${story.detail ?? ''}`.trim() : null
 const rawDetail = wrapped ? null : waiting?.summary ?? blocked?.reason ?? ended ?? (overview.run?.needsYou ? overview.run.findingRun?.reason : null) ?? execution?.pendingReleaseNote ?? (execution?.state === 'running' ? execution.intake?.heldFor : null) ?? after ?? (execution?.reason ? runReasonWords(execution.reason, execution.document.flow.rules) : null) ?? (!settled && round?.round !== null && round?.round !== undefined
  ? `Round ${(execution ? reviewRound(execution, null, round.round)?.now : null) ?? round.round}${round.role ? ` · ${stepName(round.role)}` : ''} · ${workingSeats.length} of ${seats.length} seats working` : null)
 const detail = rawDetail ?? (needsSeat ? 'Seat an agent' : null)
 // Usage refreshes and clock ticks do not unhide work. Identity, lifecycle and
 // observed attention do; these marks contain no transcript or command text.
 // A wrapped Team's review is left out: nothing on its row follows one, so the
 // list never reads it, and the copy its room loads would mark it unread again.
 const change = JSON.stringify([team.updatedAt,goal?.goal.updatedAt ?? null,goal?.goal.state ?? null,goal?.activity ?? null,
  execution?.id ?? null,execution?.state ?? null,execution?.endedAt ?? null,execution?.reason ?? null,execution?.pendingReleaseNote ?? null,
  execution?.rounds.map(one => [one.n,one.state,one.cards,one.seats]) ?? [],
  wrapped ? null : [overview.run?.findingRun?.publication ?? null,overview.run?.publicationOn ?? null,overview.run?.findingRun?.reason ?? null],
  seats.map(one => [one.seat,one.state,one.since,one.card?.id ?? null]),
  overview.needsYou.map(one => [one.kind,one.seat,one.card,one.since])])
 return {id:team.id,project:team.root,sentence:goal ? goalName(goal.goal) : team.name,seats,state,since,detail,
  total:total ?? round?.total ?? {money:null,turns:null},active,ready,change,
  unread:!wrapped && Math.max(settled ? goal?.readyAt ?? Math.max(team.updatedAt, goal?.goal.updatedAt ?? 0) : 0,
    execution?.state !== 'running' && execution?.state !== 'stalled' ? execution?.endedAt ?? 0 : 0,
    ...unreadSeats.map(seat => seat.since ?? 0)) > (goal?.lastSeenAt ?? 0),hidden:ready && prefs.hidden[team.id] === change}
}
const precedence: Record<TeamListState,number> = {'needs-you':0,unread:1,working:2,wrapping:2,stopping:2,idle:3,stopped:3,settled:4,wrapped:5}
const grouped = (rows: readonly TeamListRow[]): TeamListGroup[] => {
 const groups = new Map<string,TeamListRow[]>()
 for (const row of rows) groups.set(row.project,[...(groups.get(row.project) ?? []),row])
 return [...groups].sort(([a],[b]) => a.localeCompare(b)).map(([project,rows]) => ({project,rows:rows.sort((a,b) => precedence[a.state]-precedence[b.state] || (a.since ?? Infinity)-(b.since ?? Infinity) || a.id.localeCompare(b.id))}))
}
export const teamsList = (input: readonly TeamListInput[], prefs: TeamsPrefs = emptyPrefs) => {
 const rows = input.map(one => teamListRow(one,prefs))
 const active = rows.filter(one => one.active)
 const needs = rows.filter(one => one.state === 'needs-you')
 const settled = rows.filter(one => one.ready || one.state === 'wrapped')
 return {active:grouped(active), 'needs-you':grouped(needs),settled:grouped(settled),ready:grouped(rows.filter(one => one.ready && !one.hidden)),
  counts:{active:active.length,'needs-you':needs.length,settled:settled.length}}
}

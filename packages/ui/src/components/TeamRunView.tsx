import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import { seatModelWords, sentBackCard, type FlowCheckAttempt, type Intent, type InsightReport, type SessionKey, type TeamSignal } from '@harnessdesk/protocol'
import { useSnapshot, useStore, usePane } from '../state/context'
import type { AppStore } from '../state/store'
import { runtimeTint } from '../lib/accounts'
import { hasConversation, seatSaidOf, teamSeats } from '../lib/team-seats'
import { sanitizeText } from '../lib/sanitize'
import { teamSeatCost } from '../lib/team-overview'
import { answerStep } from '../state/needs-you'
import { useFindingsLeft } from '../state/findings-left'
import type { FindingsListState } from '../lib/findings'
import { RunFlow, RunFlowFile } from './RunFlow'
import { rowsForStep, shownRow, stepForRow } from '../lib/flow-overlay'
import { RunWorkspace } from './RunWorkspace'
import { RunView } from './RunView'
import type { RunTimelineInput, RunTimelineRow } from '../lib/run-timeline'

/**
 * What the inspector may say of the Goal's findings when none is on show: that they are still `reading`,
 * that the read `failed` or the ledger could not be read whole, or (unset) that every one has been read.
 */
const findingsRead = (list: FindingsListState | undefined): 'reading' | 'failed' | undefined => {
  if (!list) return 'reading'
  if (list.error !== null || list.problem !== null) return 'failed'
  if (list.loadingMore || list.next !== null) return 'reading'
  // A reload keeps what an earlier read found, as the store does for its rows; only a first page still to come knows nothing.
  return list.loading && list.totals === null && list.rows.length === 0 ? 'reading' : undefined
}

/** For each window and Run: the row Details stood on, and the new card of its step, when there was one. */
const standingOn = new WeakMap<AppStore, Map<string, { readonly row: string | null; readonly next: string | null }>>()

/** The newest card of a person's step that was asked again after the chosen row's own card sent its work back. */
const askedAgain = (execution: RunTimelineInput['execution'], cards: readonly Intent[], rows: readonly RunTimelineRow[], chosen: string | null): string | null => {
  const row = rows.find(one => one.id === chosen)
  const from = row && (row.kind === 'person' || row.kind === 'round') ? execution.rounds.find(one => one.n === row.round) : undefined
  if (!from?.cards.some(id => { const card = cards.find(one => one.id === id); return card !== undefined && sentBackCard(card) })) return null
  return [...rows].reverse().find(one => one.kind === 'person' && one.round !== null && one.round > from.n &&
    execution.rounds.find(round => round.n === one.round)?.role === from.role)?.id ?? null
}

/** Reads only while the Run is mounted; the pane's rail owns conversation navigation. */
export const TeamRunView = ({ execution, origin, onOpenSeat, onPickAttempt, drawFlow, attempts, incompleteAttempts, attemptsRead, waitingSeats, waiting, continued, insight, ...view }: ComponentProps<typeof RunView> & {
  /** The page counts this Run as waiting on the person. */
  waiting?: boolean
  continued?: boolean
  execution: RunTimelineInput['execution']
  origin: string | null
  /** The room owns usage reads when supplied; null means it has no report yet. Omit for a standalone Run. */
  insight?: InsightReport | null
  onOpenSeat: (key: SessionKey) => void
  /** What the desk recorded each time a check card ran, by card, as the pane read it for the timeline beside this. */
  attempts?: ReadonlyMap<number, readonly FlowCheckAttempt[]>
  /** Cards whose readable evidence may omit earlier check results. */
  incompleteAttempts?: ReadonlySet<number>
  /** Why a check's attempts are not in `attempts`: still being read, or the read failed. */
  attemptsRead?: 'reading' | 'failed'
  /** The same pending-approval seats used by the Team Overview. */
  waitingSeats?: ReadonlySet<string>
  /** Opens the picker over a review step's attempts; without it a person's step reads as text. */
  onPickAttempt?: (card: number) => void
  drawFlow?: boolean
}) => {
  waitingSeats ??= new Set()
  const store = useStore()
  const owner = usePane()?.paneId
  const snapshot = useSnapshot()
  const goal = snapshot.goals.get(execution.goal)
  const team = snapshot.teams.get(execution.goal)
  // The Team's, as the timeline beside this reads them; the Goal's own board only while the Team has not been heard from.
  const cards = team?.intents ?? goal?.board.intents ?? []
  // The room asks for all of the findings; the Findings tab may be holding another filter's list, which is not them.
  const listed = snapshot.findings.get(execution.goal)
  const findingsList = listed?.filter === 'all' ? listed : undefined
  const seats = useMemo(() => teamSeats(goal, team, execution, 'seat'), [goal, team, execution])
  const seatDetail = (id: string): string | undefined => {
    const said = seatSaidOf(goal, id)
    const runtime = snapshot.runtimes.find(one => one.id === seats.find(seat => seat.record.id === id)?.record.session?.runtime)
    return said ? sanitizeText(seatModelWords(said, runtime?.presentation.name) ?? runtime?.presentation.name ?? said.seatLabel) : undefined
  }
  const [report, setReport] = useState<{ store: typeof store; value: InsightReport } | null>(null)
  const readsUsage = insight === undefined
  const [readAgain, setReadAgain] = useState(0)
  const [readProblem, setReadProblem] = useState<string | null>(null)
  const finished = cards.filter(card => card.state === 'done').map(card => card.id).join(',')
  useEffect(() => {
    let active = true
    setReadProblem(null)
    let generation = 0
    const read = () => {
      const current = ++generation
      // The last report stays on screen while the next is read, and when that read fails: a cost is "Not recorded"
      // only when none was ever read. A report of another Goal is never shown (below), so none is cleared here.
      if (readsUsage && typeof store.readGoalInsight === 'function') void store.readGoalInsight(execution.goal).then(value => { if (active && current === generation) setReport({ store, value }) }, () => {})
      if (typeof store.loadFindingRun === 'function') void store.loadFindingRun(execution.goal, execution.id).then(() => { if (active) setReadProblem(null) }, () => { if (active) setReadProblem('Review details could not be read.') })
    }
    read()
    const timer = execution.state === 'running' ? window.setInterval(read, 60_000) : null
    return () => { active = false; if (timer !== null) window.clearInterval(timer) }
  }, [store, execution.goal, execution.id, execution.state, Boolean(execution.findings), finished, readAgain, readsUsage])
  const supplied = readsUsage ? report?.store === store ? report.value : null : insight
  const usage = supplied?.goal === execution.goal ? supplied : null
  const costs = new Map(seats.map(seat => {
    // Usage may know a Seat's runtime even when an older receipt kept no session pointer. It does not grant Open.
    const runtimeId = seat.record.session?.runtime ?? usage?.breakdowns.find(one => one.dimension === 'seat')?.rows
      .find(row => row.goal === execution.goal && row.seat === seat.record.id)?.session?.runtime ??
      usage?.seats.find(record => record.id === seat.record.id)?.session.runtime
    const metered = snapshot.runtimes.find(runtime => runtime.id === runtimeId)?.capabilities.metered
    return [seat.record.id, teamSeatCost({ team: execution.goal, report: usage }, seat.record.id, metered)]
  }))
  /* Details, standing on a step that sent its work back, goes on to the new card as it appears. Only then: a row the
     person chose meanwhile, the old one included, is where they want to be. */
  const next = askedAgain(execution, cards, view.model.rows, view.selectedRow)
  const { selectedRow, onSelect } = view
  useEffect(() => {
    const runs = standingOn.get(store) ?? new Map<string, { readonly row: string | null; readonly next: string | null }>()
    standingOn.set(store, runs)
    const was = runs.get(execution.id)
    runs.set(execution.id, { row: selectedRow, next })
    if (next && was && was.row === selectedRow && was.next === null) onSelect(next)
  }, [store, execution.id, selectedRow, next])
  const selected = shownRow(execution, view.model.rows, view.selectedRow)
  const findingsLeft = useFindingsLeft(execution.goal, execution.findings && selected?.kind === 'person' ? execution.id : null)
  const selectedStep = view.selectedRow?.startsWith('step:') ? view.selectedRow.slice(5) : stepForRow(execution, view.model.rows, view.selectedRow)
  const stepRows = rowsForStep(execution, view.model.rows, selectedStep)
  const faceTints = new Map(seats.filter(hasConversation).map(seat => [seat.record.id, runtimeTint(snapshot.runtimes.find(info => info.id === seat.record.session.runtime))]))
  const openRoundSeat = (round: RunTimelineInput['execution']['rounds'][number] | undefined): boolean => {
    if (round?.seats.length !== 1) return false
    const seat = seats.find(one => one.record.id === round.seats[0])
    if (!seat || !hasConversation(seat)) return false
    onOpenSeat(seat.key)
    return true
  }
  const flow = drawFlow ? <RunFlow inline={view.unified} execution={execution} continued={continued} root={goal?.goal.root ?? null} seats={goal?.members ?? []}
    cards={cards} pendingConsent={snapshot.pendingConsent} sessions={snapshot.sessions} waitingSeats={waitingSeats} attempts={attempts ? new Map([...attempts].map(([id, history]) => [id, { attempts: history, complete: attemptsRead !== 'failed' && !incompleteAttempts?.has(id) }])) : undefined} selectedStep={selectedStep} onSelectStep={id => {
      if (view.unified && openRoundSeat(execution.rounds.filter(round => round.role === id).at(-1))) return
      const rows = rowsForStep(execution, view.model.rows, id)
      const person = [...rows].reverse().find(rowId => view.model.rows.find(row => row.id === rowId)?.kind === 'person')
      // The step itself, as the timeline chooses it: Details shows its newest card, and nothing at all for a bare round.
      view.onSelect(person ?? `step:${id}`)
      if (person && owner) store.chooseWorkTool('details', 'run-details')
    }} faces={view.faces} faceTints={faceTints} doing={view.doing} /> : view.flow
  return <RunWorkspace {...view} home={snapshot.home} seatNames={new Map(seats.map(seat => [seat.record.id, { name: seat.name,
    detail: seatDetail(seat.record.id) ?? null }]))} flow={flow} selectedRows={stepRows} onRetry={() => { setReadAgain(was => was + 1); view.onRetry?.() }} problem={view.problem ?? readProblem} inspector={{
    home: snapshot.home,
    teamState: goal?.goal.state,
    waiting,
    faces: view.faces,
    faceTints,
    pullRequest: view.pullRequest,
    flowFile: <RunFlowFile root={goal?.goal.root ?? null} name={execution.document.flow.name} flow={execution.document.format === 'agents' ? execution.document.flow : undefined} compact />,
    input: { execution, continued, cards, origin, pendingConsent: snapshot.pendingConsent, sessions: snapshot.sessions, waitingSeats,
      signals: (team?.channel ?? goal?.board.channel ?? []).filter((entry): entry is TeamSignal => entry.kind === 'signal'),
      evidence: snapshot.boardEvidence.get(execution.goal),
      findings: findingsList?.rows,
      findingRun: snapshot.findingRuns.get(execution.id),
      publicationOn: goal?.goal.findingPublication !== false,
      ...(attempts ? { attempts } : {}),
      ...(incompleteAttempts ? { incompleteAttempts } : {}),
    },
    findingsRead: findingsRead(findingsList),
    findingsLeft,
    ...(attemptsRead ? { attemptsRead } : {}),
    // The same requests the board makes, so a card answered or abandoned here is one thing to the host.
    onAbandon: card => store.teamIntent(execution.goal, card, 'abandon'),
    onStop: view.onStop,
    onAnswer: (card, outcome, note) => answerStep(store, execution.goal, card, outcome, note),
    onSendBack: async (card, feedback) => { await store.reviewFlowAgain(execution.id, card, feedback) },
    ...(onPickAttempt ? { onPickAttempt } : {}),
    reviewActions: {goal:execution.goal,run:execution.id,stamp:snapshot.findingRuns.get(execution.id)?.stamp ?? "reading"},
    seats: seats.map(seat => ({ id: seat.record.id, name: seat.name,
      override: seatDetail(seat.record.id),
      cost: costs.get(seat.record.id),
      onOpen: hasConversation(seat) ? () => onOpenSeat(seat.key) : undefined,
    })),
  }} />
}

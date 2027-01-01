import { useEffect, useRef, useState, type ReactNode } from 'react'
import { seatWorkedMs, turnOfflineMs, type GoalView, type TeamReviewStanding } from '@harnessdesk/protocol'

import {
  AvatarStack, Button, Card, Chip, DisclosureChevron, EmptyState, Section, SectionBody,
  MiddleTruncate, ListRow, ListRows, Page, Row, Rows, StateMark, Table, TableBody, TableCell,
  TableHead, TableHeader, TableRow, Text, InlineParts,
} from '../design'
import { useNarrowLayout } from '../lib/use-narrow-layout'
import { sanitizeHtml } from '../lib/sanitize'
import type { NeedsYouAnswers } from '../lib/needs-you'
import type { runTimeline } from '../lib/run-timeline'
import { OLDER_REVIEW, olderReviewTitle } from '../lib/flow-view'
import { doingLine, type DoingLine, type SeatRow, type teamOverview } from '../lib/team-overview'
import { overviewAttention, type OverviewAttention } from '../lib/overview-attention'
import { runPublication } from '../lib/review-publication'
import { stepName } from '../lib/flow-model'
import { comparisonProgress } from '../lib/team-run-words'
import { runReasonWords } from '../lib/run-reason'
import { RUN_WORDS } from '../lib/run-state'
import { AgentIcon, ChevronIcon } from './Icons'
import { NeedsYouRow } from './NeedsYouRow'
import { formatDuration } from '../lib/duration'

/** Agent words stay plain text, with the transcript's sanitation boundary. */
const words = (value: string): string => {
  const box = document.createElement('template')
  box.innerHTML = sanitizeHtml(value)
  return box.content.textContent ?? ''
}
const stateWords = { 'needs-you': 'Needs you', unread: 'Unread', working: 'Working', idle: 'Idle' } as const
const SeatState = ({ row }: { row: SeatRow }) => row.state === 'idle' || row.state === 'unread'
  ? <span data-slot="seat-state" data-resting><Text role="meta">{row.moved ? 'Moved' : row.done ? 'Done' : stateWords[row.state]}</Text></span>
  : <span data-slot="seat-state"><StateMark state={row.state === 'needs-you' ? 'needs' : 'working'}>{stateWords[row.state]}</StateMark></span>
const costTitle = (row: SeatRow, metered?: boolean): string => row.cost === null
  ? 'Recorded usage is unavailable'
  : `${row.cost.estimated ? 'Estimated. ' : ''}${row.cost.unit === 'money'
    ? 'This account is metered and a rate is known'
    : metered === false
      ? 'This account is not metered, so turns are counted'
      : 'A money rate is unavailable, so turns are counted'}`
const Cost = ({ row, metered }: { row: SeatRow; metered?: boolean }) => (
  <span data-slot="seat-cost" title={costTitle(row, metered)}>
    <Text role="meta" numeric>
      {row.cost === null ? '—' : row.cost.unit === 'money' ? `$${row.cost.value.toFixed(2)}` : `${row.cost.value} turns`}
    </Text>
  </span>
)

export const TeamOverview = ({ attention, uncheckedDone = 0, reviewed, onBoard, onTask, onBoardCard, onSeatAgent, model, timeline, faces, metered, unavailable, onOpen, answers, onRun, runName = 'Run', runReason, runRules, statusLine, defaultExpanded = false, onStop, onWrap, review, onAskReview, onTellFix, runNeedsYou = false, onFindings, onDecideFindings, runtimeNames, compact = false, pendingInChat = false, onChat, notices }: {
  compact?: boolean
  /** Questions and news about the seats themselves (a stopped seat's move), first in the body. */
  notices?: ReactNode
  pendingInChat?: boolean
  onChat?: () => void
  attention?: readonly OverviewAttention[]
  uncheckedDone?: number | undefined
  reviewed?: GoalView['reviewed']
  onBoard?: (() => void) | undefined
  onSeatAgent?: () => void
  onTask?: (card: number) => void
  /** Opens a card on the Board itself, where a claim nobody works on is taken back. */
  onBoardCard?: (card: number) => void
  model: ReturnType<typeof teamOverview>
  onFindings?: (() => void) | undefined
  onDecideFindings?: (() => void) | undefined
  runtimeNames?: ReadonlyMap<string, string>
  /** Run card presentation is shared with its timeline and inspector. */
  timeline?: ReturnType<typeof runTimeline> | null
  faces?: ReadonlyMap<string, ReactNode>
  metered?: ReadonlyMap<string, boolean>
  unavailable?: ReadonlySet<string>
  onOpen?: (seat: string) => void
  /** How what needs the person is answered from here; without it the rows only say what waits. */
  answers?: NeedsYouAnswers | undefined
  onRun?: () => void
  onStop?: (() => void) | undefined
  onWrap?: (() => void) | undefined
  /** A Team without a Flow: where the review of its commits stands. While one is owed, it stands where Wrap would. */
  review?: TeamReviewStanding | undefined
  /** Asks for it. Absent where the page only reads. */
  onAskReview?: (() => Promise<void>) | undefined
  /** Tells those the row names of the card that fixes what it found. */
  onTellFix?: ((card: number) => Promise<void>) | undefined
  runName?: string
  runReason?: string | null
  runRules?: readonly { readonly id: string }[] | undefined
  /** The Team's shared live line. Omit only the Run reason when an attention row owns it. */
  statusLine?: (now: number, includeRunReason: boolean) => ReactNode
  defaultExpanded?: boolean
  runNeedsYou?: boolean
}) => {
  const { ref: box, narrow } = useNarrowLayout<HTMLElement>(800)
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [now, setNow] = useState(Date.now)
  const held = useRef(new Map<string, DoingLine>())
  const stoppedCards = new Map(timeline?.rows.filter(row => row.card !== null && (row.status === 'Stopping' || row.status === 'Stopped'))
    .map(row => [row.card, row]) ?? [])
  const cardState = (row: SeatRow) => row.card ? stoppedCards.get(row.card.id) : undefined
  const seatState = (row: SeatRow) => cardState(row)
    ? <span data-slot="seat-state"><Text role="meta">{cardState(row)!.status}</Text></span> : model.run?.state === 'stopped' && row.round !== null
    ? <span data-slot="seat-state"><Text role="meta">Stopped</Text></span> : <SeatState row={row} />
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const done = model.seats.filter(row => row.done)
  const rows = expanded ? model.seats : model.seats.filter(row => !row.done)
  const face = (row: SeatRow) => <AvatarStack marksOnly aria-hidden="true" members={[{ id: row.seat, mark: faces?.get(row.seat) ?? <AgentIcon size={16} /> }]} />
  const doing = (row: SeatRow, wrap = false) => {
    if (unavailable?.has(row.seat) || cardState(row) || model.needsYou.some(item => item.seat === row.seat)) return null
    const next = doingLine(held.current.get(row.seat) ?? null, row.doing, now)
    held.current.set(row.seat, next)
    const line = words(next.line ?? row.reason ?? '')
    const path = /^Edit(?:ed|ing) (?:.*[\\/].+|[^.]+\.[\w-]+)$/.test(line)
    return line ? <div data-slot="seat-doing" title={line} className={wrap && !path ? 'whitespace-normal [overflow-wrap:anywhere]' : 'truncate'}><Text role="meta">{path ? <MiddleTruncate>{line}</MiddleTruncate> : line}</Text></div> : null
  }
  const name = (row: SeatRow) => <Text as="span" className="block" role="subject" truncate title={words(row.name)}>{words(row.name)}</Text>
  const openName = (row: SeatRow) => opens(row) ? <Button stretched hoverFill={false} variant="row" size="content-min" bordered={false} aria-label={`Open ${words(row.name)}`} onClick={() => onOpen?.(row.seat)} className="block max-w-full">{name(row)}</Button> : name(row)
  const unavailableReason = (row: SeatRow) => unavailable?.has(row.seat) && row.reason ? words(row.reason) : null
  const role = (row: SeatRow) => unavailableReason(row) ?? [row.role ? stepName(words(row.role)) : null, runtimeNames?.get(row.seat)].filter(Boolean).join(' · ')
  const narrowDetails = (row: SeatRow) => {
    const identity = role(row)
    const activity = row.done ? null : doing(row, true)
    return activity && runtimeNames?.has(row.seat) && identity
      ? <>{identity}{activity}</>
      : activity ?? identity
  }
  const opens = (row: SeatRow) => Boolean(onOpen && !unavailable?.has(row.seat))
  const showNow = model.seats.some(row => (row.state === 'working' || row.reason !== null)
    && !cardState(row) && !unavailable?.has(row.seat) && !model.needsYou.some(item => item.seat === row.seat))
  const showCost = model.seats.some(row => row.cost !== null)
  // The time the member worked, as its record has it; a running turn counts, less the time it had no connection.
  const elapsed = (row: SeatRow) => row.ran?.runningSince === undefined ? row.durationMs ?? null
    : seatWorkedMs(row.ran, now, turnOfflineMs({ status: 'inProgress', completedAt: null, connectionGaps: row.connectionGaps }, now))
  const progress = comparisonProgress(timeline?.rows)
  const run = model.run
  const publication = runPublication(run?.findingRun, run?.publicationOn !== false)
  const evidenceWait = run?.waitingEvidence === true
  const reason = runReason ? words(runReasonWords(runReason, runRules)) : evidenceWait ? 'The next step is waiting for its evidence.' : null
  const findingsWait = run?.waitingFindings === true
  const publicationReason = run?.findingRun?.reason ? words(run.findingRun.reason) : null
  const publicationWait = Boolean(publication?.needsYou)
  const reasonInWait = findingsWait || (publicationWait && reason === publicationReason)
  const attentionRows = attention ?? overviewAttention(model, {needsYou:runNeedsYou,runReason:reason})
  const owed = review && review.state !== 'sent-back' ? review : null
  const wrapAction = owed || (compact && timeline?.header.end) ? undefined : onWrap
  const [asking, setAsking] = useState(false)
  const [askTrouble, setAskTrouble] = useState<string | null>(null)
  const press = owed?.state === 'waiting' ? onAskReview : owed?.state === 'unheard' && onTellFix ? () => onTellFix(owed.card) : undefined
  const askReview = async (): Promise<void> => {
    setAsking(true)
    setAskTrouble(null)
    try { await press!() } catch (error) { setAskTrouble(words(error instanceof Error ? error.message : 'They could not be told.')) } finally { setAsking(false) }
  }
  const pendingRequests = pendingInChat ? attentionRows.filter(row => row.kind === 'request' && row.item.kind !== 'card').length : 0
  const visibleAttention = attentionRows.filter(row =>
    !(pendingInChat && row.kind === 'request' && row.item.kind !== 'card')
    && !(compact && timeline?.header.end && row.kind === 'run'))
  const attentionAction = (row: Exclude<OverviewAttention, {kind:'request'}>) => row.kind === 'seat' ? onOpen ? () => onOpen(row.seat) : undefined
    : row.kind === 'stranded' ? onBoardCard ? () => onBoardCard(row.card) : onBoard
    : row.kind === 'findings' ? onDecideFindings ?? onFindings : row.kind === 'publication' ? onFindings
      : row.kind === 'board' ? onBoard : row.kind === 'needs-seat' ? onSeatAgent : onRun
  const actionWords = (row: Exclude<OverviewAttention, {kind:'request'}>): string => row.kind === 'findings' && onDecideFindings ? 'Decide findings' : row.kind === 'publication' || row.kind === 'findings' ? 'Open findings'
    : row.kind === 'stranded' ? 'Open task' : row.kind === 'board' ? 'Open Board' : row.kind === 'seat' ? 'Open conversation' : row.kind === 'needs-seat' ? 'Seat an agent' : 'Open Run'
  // Beside a decision: the review it rests on read an earlier commit than the one that would merge.
  const olderReview = (item: Extract<OverviewAttention, {kind:'request'}>['item']) => item.olderReview
    ? <span title={olderReviewTitle(item.olderReview)}><Chip variant="quiet" tone="warning">{OLDER_REVIEW}</Chip></span> : null
  // Over the Flow, what waits is one line in one card: what it is, and the way
  // to it. The button already names the verb, so a wait whose title is that
  // verb ("Post the review") says its reason instead.
  const waitingRow = (row: OverviewAttention, index: number) => {
    if (row.kind === 'request') {
      const task = row.item.kind === 'card'
      return <Row kind="record" layout="record" key={`pending-${index}`} title={<InlineParts><StateMark state="needs" whole>{task ? 'A decision is waiting' : `${model.seats.find(one => one.seat === row.item.seat)?.name ?? 'An agent'} · ${row.item.kind === 'approval' ? 'Approval waiting' : 'Question waiting'}`}</StateMark>{olderReview(row.item)}</InlineParts>}
        control={<Button variant="outline" size="sm" onClick={task && row.item.card !== null && onTask ? () => onTask(row.item.card!) : onBoard}>{task ? 'Open task' : 'Open conversation'}</Button>} />
    }
    const why = row.reason ? words(row.reason) : null
    const named = row.kind === 'stranded' || row.kind === 'seat' || row.kind === 'needs-seat' || row.kind === 'board'
    const action = attentionAction(row)
    return <Row kind="record" layout="record" key={`${row.kind}-${index}`} title={<StateMark state="needs" whole>{named || !why ? [words(row.title), why].filter(Boolean).join(' · ') : why}</StateMark>}
      control={action && <Button variant="outline" size="sm" title={row.kind === 'findings' && !onDecideFindings ? 'You or the reviewer can resolve this wait in Findings.' : undefined} onClick={action}>{actionWords(row)}</Button>} />
  }
  // One line for what is left: a review still owed says so before anything about checks, and stands in for Wrap.
  const counted = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`
  const approved = reviewed?.approved ? `${counted(reviewed.approved)} approved by ${words(reviewed.by.join(' and '))}` : null
  // What no approval and no check answers for, each said as what it is.
  const partly = reviewed?.since ? `${counted(reviewed.since)} not fully reviewed` : null
  const loose = [
    reviewed?.sentBack ? `${counted(reviewed.sentBack)} sent back, nobody on ${reviewed.sentBack === 1 ? 'it' : 'them'}` : null,
    partly,
    uncheckedDone > 0 ? `${counted(uncheckedDone)} finished without a check` : null,
  ].filter(Boolean).join(' · ') || null
  const left = owed ? owed.state === 'waiting' ? 'Not reviewed yet' : owed.state === 'unheard' ? `${words(owed.by)} hasn’t heard of the review yet` : `${words(owed.by)} has the review`
    // The standing line says what was sent back, by name; what it does not say stays beside it.
    : review ? [`${words(review.by)} still asks for changes`, partly].filter(Boolean).join(' · ')
      : loose
  // The line is a sentence, so it wraps whole.
  const wrapRow = (left || approved || wrapAction) && <ListRow wrapTitle endInset={compact ? 'none' : undefined}
    data-unchecked-done={!review && uncheckedDone > 0 ? '' : undefined}
    data-review={review?.state}
    title={left ?? approved ? <Text role="meta">{left ?? approved}</Text> : null}
    subtitle={askTrouble} wrapSubtitle
    trail={<>
      {left && onBoard && <Button variant="link" size="inline-link" onClick={review && onBoardCard ? () => onBoardCard(review.card) : onBoard}>{review ? 'Open task' : 'Open Board'}</Button>}
      {owed && press && <Button variant="outline" disabled={asking} onClick={() => void askReview()}>{owed.state === 'waiting' ? 'Ask for the review' : `Tell ${words(owed.by)}`}</Button>}
      {wrapAction && <Button variant="outline" onClick={wrapAction}>Wrap</Button>}
    </>} />
  return (
    <div data-slot="team-overview" data-layout={narrow === null ? 'unmeasured' : narrow ? 'narrow' : 'table'} className={compact ? undefined : "min-w-0 overflow-y-auto"}>
      <Page width={compact ? "canvas" : "wide"} align="start" gutter={compact ? "none" : "page"}>
        {compact && pendingRequests === 0 && <section aria-label="Run">{statusLine?.(now, !reasonInWait && !timeline?.header.end)}</section>}
        {!compact && run && (
          <Card spacing="compact">
            <section aria-label="Run" className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span>{onRun ? <Button variant="link" size="inline-link" onClick={onRun}><Text role="subject">{words(runName)}</Text></Button> : <Text role="subject">{words(runName)}</Text>}</span>
                {!statusLine && (runNeedsYou || run.needsYou || run.state === 'stalled' || run.state === 'running'
                  ? <Chip variant="quiet" tone={runNeedsYou || run.needsYou || run.state === 'stalled' ? 'warning' : evidenceWait ? 'neutral' : 'info'}>{runNeedsYou || run.needsYou ? 'Needs you' : evidenceWait ? 'Waiting' : RUN_WORDS[run.state]}</Chip>
                  : <Text role="meta">{run.state === 'stopped' && [...stoppedCards.values()].some(row => row.status === 'Stopping') ? 'Stopping' : RUN_WORDS[run.state]}</Text>)}
                {statusLine && evidenceWait && !findingsWait && !runNeedsYou && !run.needsYou && <Chip variant="quiet" tone="neutral">Waiting</Chip>}
                {publication && <Chip variant="quiet" tone={publication.tone}>{publication.label}</Chip>}
              </div>
              <div className="flex flex-wrap gap-3">
                {progress ? <Text role="meta">{progress}</Text> : run.round !== null && <Text role="meta">Round {run.round}{run.role ? ` · ${stepName(words(run.role))}` : ''}</Text>}
                {run.startedAt !== null && <Text role="meta">Started {new Date(run.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>}
                {!progress && run.reviewRounds && <Text role="meta">Completed rounds {run.reviewRounds.used} of {run.reviewRounds.of}</Text>}
                <Text role="meta" numeric title={run.total.money === null && run.total.turns === null ? 'Recorded usage is unavailable' : undefined}>
                  {[run.total.money !== null ? `$${run.total.money.toFixed(2)}` : null,
                    run.total.turns !== null ? `${run.total.turns} turns` : null].filter(Boolean).join(' · ')}
                </Text>
              </div>
              {[...stoppedCards.values()].filter(row => row.round === run.round).map(row => <div key={row.id} data-slot="run-current-step"><Text role="meta">
                {words(row.title)} · {row.status}{row.durationMs !== null ? ` · ${formatDuration(row.durationMs)}` : ''}
              </Text></div>)}
              {!publicationWait && publication?.needsYou && publicationReason && (statusLine || publicationReason !== reason) && <Text role="meta" as="div">{publicationReason}</Text>}
              {statusLine ? statusLine(now, !reasonInWait) : !reasonInWait && reason && <Text role="meta" as="div">{reason}</Text>}
            </section>
          </Card>
        )}
        {notices}
        {compact && (pendingRequests > 0 || visibleAttention.length > 0) && <section aria-label={pendingInChat ? 'Pending' : 'Needs you'}><Rows>
          {pendingRequests > 0 && <Row title={<StateMark state="needs" whole>{`${pendingRequests} ${pendingRequests === 1 ? 'request needs' : 'requests need'} your reply`}</StateMark>}
            control={<Button variant="outline" size="sm" onClick={onChat}>Open Chat</Button>} />}
          {visibleAttention.map(waitingRow)}
        </Rows></section>}
        {!compact && pendingRequests > 0 && <ListRow title={`${pendingRequests} ${pendingRequests === 1 ? 'request needs' : 'requests need'} your reply`}
          trail={<Button variant="outline" size="sm" onClick={onChat}>Open Chat</Button>} />}
        {!compact && visibleAttention.length > 0 && (
          <Section level="heading" title={pendingInChat ? "Pending" : "Needs you"} inset="row" className="mt-0">
            <ListRows>
              {visibleAttention.map((row, index) => row.kind === 'request' && pendingInChat ? <ListRow key={`pending-${index}`}
                title={row.item.kind === 'card' ? <InlineParts>A decision is waiting{olderReview(row.item)}</InlineParts> : `${model.seats.find(one => one.seat === row.item.seat)?.name ?? 'An agent'} · ${row.item.kind === 'approval' ? 'Approval waiting' : 'Question waiting'}`}
                trail={<Button variant="outline" size="sm" onClick={row.item.kind === 'card' && row.item.card !== null && onTask ? () => onTask(row.item.card!) : onBoard}>{row.item.kind === 'card' ? 'Open task' : 'Open conversation'}</Button>} /> : row.kind === 'request' ? (
                <NeedsYouRow key={row.item.approval !== undefined
                  ? JSON.stringify([row.item.sessionKey ?? row.item.seat, row.item.approval])
                  : row.item.card !== null ? `card-${row.item.card}` : `${row.item.kind}-${row.item.seat}-${index}`} item={row.item}
                  name={model.seats.find(one => one.seat === row.item.seat)?.name ?? null} answers={answers} onOpenSeat={onOpen} />
              ) : <ListRow key={`${row.kind}-${index}`} title={words(row.title)}
                subtitle={row.kind === 'publication' && findingsWait && row.reason === reason ? null : row.reason ? words(row.reason) : null} wrapSubtitle
                trail={attentionAction(row) && <Button variant="outline" size="sm" title={row.kind === 'findings' ? 'You or the reviewer can resolve this wait in Findings.' : undefined} onClick={attentionAction(row)}>
                  {actionWords(row)}
                </Button>} />)}
            </ListRows>
          </Section>
        )}
        {wrapRow}
        {!compact && <Section level="heading" ref={box} title={`Agents · ${model.seats.length}`} aria-label="Seats" inset="row" className="mt-0"
          action={done.length > 0 && <Button variant="outline" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <DisclosureChevron open={expanded} />{done.length} done
          </Button>}>
          {model.seats.length === 0 ? (
            <SectionBody spacing="inline">
              <EmptyState variant="inline" align="start" title={run ? 'No agent conversations were kept for this Run' : 'No agents in this Team yet'} />
            </SectionBody>
          ) : rows.length === 0 || narrow === null ? null : narrow ? (
            <ListRows>
              {rows.map(row => (
                <ListRow key={row.seat} data-seat={row.seat} interactive={opens(row)} className="relative isolate" onClick={opens(row) ? event => { if (event.currentTarget.contains(event.target as Node) && !(event.target as Element).closest('button')) onOpen?.(row.seat) } : undefined} lead={face(row)}
                  title={openName(row)}
                  headingFacts={<>{seatState(row)}{showCost && <Cost row={row} metered={metered?.get(row.seat)} />}</>}
                  subtitle={narrowDetails(row)} wrapSubtitle subtitleLayout="below" trail={opens(row) ? <ChevronIcon /> : undefined} />
              ))}
            </ListRows>
          ) : (
            <Table variant="framed" inset="row" className="table-auto">
              <TableHeader><TableRow>
                <TableHead>Agent</TableHead>
                <TableHead className="w-[1%]">Card</TableHead>
                <TableHead numeric className="w-[1%]">Round</TableHead>
                <TableHead className="w-[1%]">State</TableHead>
                {showNow && <TableHead className="w-[1%]">Now</TableHead>}
                <TableHead numeric className="w-[1%]">Time</TableHead>
                {showCost && <TableHead numeric className="w-[1%]">Cost</TableHead>}
                <TableHead className="w-[1%]"><span className="sr-only">Open conversation</span></TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.map(row => (
                  <TableRow key={row.seat} data-seat={row.seat} interactive={opens(row)} className="relative isolate"
                    onClick={opens(row) ? event => { if (event.currentTarget.contains(event.target as Node) && !(event.target as Element).closest('button')) onOpen?.(row.seat) } : undefined}>
                    <TableCell className="max-w-0" lead={face(row)}><div className="min-w-0 flex-1">{openName(row)}{role(row) && <Text role="meta" as="div" truncate={!unavailableReason(row)} className={unavailableReason(row) ? 'whitespace-normal [overflow-wrap:anywhere]' : undefined}>{role(row)}</Text>}</div></TableCell>
                    <TableCell><div data-slot="seat-card" className="max-w-48 truncate" title={row.card ? words(row.card.title) : undefined}>
                      <Text role="meta">{row.card ? `#${row.card.id} · ${words(row.card.title)}` : '—'}</Text>
                    </div></TableCell>
                    <TableCell numeric><Text role="meta" numeric>{row.round ?? '—'}</Text></TableCell>
                    <TableCell>{seatState(row)}</TableCell>
                    {showNow && <TableCell><div className="max-w-48 truncate">{doing(row) ?? <Text role="meta">—</Text>}</div></TableCell>}
                    <TableCell numeric><Text role="meta" numeric>{elapsed(row) === null ? '—' : formatDuration(elapsed(row)!)}</Text></TableCell>
                    {showCost && <TableCell numeric><Cost row={row} metered={metered?.get(row.seat)} /></TableCell>}
                    <TableCell>{opens(row) && <ChevronIcon />}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>}
      </Page>
    </div>
  )
}

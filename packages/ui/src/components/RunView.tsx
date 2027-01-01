import { useEffect, useRef, useState, type ReactNode } from 'react'
import { endedOnPersonAnswer } from '@harnessdesk/protocol'
import { Banner, Button, Chip, CodeText, EmptyState, IconTile, ListRow, Page, PaneColumn, Progress, Section, Text, Timeline, TimelineItem, type Tint, type TimelineState } from '../design'
import { commandShown } from '../lib/projects'
import { commitDate } from '../lib/git-refs'
import { type RunTimelineInput, type RunTimelineRow, type runTimeline } from '../lib/run-timeline'
import { runReasonWords } from '../lib/run-reason'
import { shownRow } from '../lib/flow-overlay'
import { stepDoor } from '../lib/needs-you'
import { ownStopReason, runStopper, stoppedLine, stoppedTitle, stoppedWords } from '@harnessdesk/client/views'
import { sanitizeHtml, sanitizeText } from '../lib/sanitize'
import { doingLine, type DoingLine } from '../lib/team-overview'
import { roundWords } from '../lib/team-run-facts'
import { PluginIcon, ShieldIcon, AgentIcon, BlindIcon, CheckIcon, ReviewIcon } from './Icons'
import { RetryCheck } from './RetryCheck'
import { RunRoundCards, type SeatName } from './RunRoundCards'
import { mayBeDocument } from '../state/committed-document'
import { formatDuration } from '../lib/duration'
import { RunSteps } from './RunSteps'
import { RunBranchEnding } from './RunBranchEnding'
import styles from './RunView.module.css'

const words = (value: string): string => {
  const box = document.createElement('template')
  box.innerHTML = sanitizeHtml(value)
  return box.content.textContent ?? ''
}

/** One thing a stop keeps behind a press: what a command printed, or the host's own record with its ids and numbers. */
const Behind = ({ show, hide, text, note }: { show: string; hide: string; text: string; note?: string | undefined }) => {
  const [open, setOpen] = useState(false)
  return <div>
    <Button variant="link" size="inline-link" aria-expanded={open} onClick={() => setOpen(was => !was)}>{open ? hide : show}</Button>
    {open && note && <Text as="div" role="meta">{note}</Text>}
    {open && <CodeText block wrap>{sanitizeText(text)}</CodeText>}
  </div>
}
const StopRecord = ({ stop }: { stop: NonNullable<ReturnType<typeof runTimeline>['header']['unrouted']> }) => <>
  {stop.output && <Behind show="Show output" hide="Hide output" text={stop.output} note={stop.outputCut ? 'Only the end of the output was kept.' : undefined} />}
  {stop.record && <Behind show="Details" hide="Hide details" text={stop.record} />}
</>

/** The two halves of a Run: what happened, and the Flow it was started from. */
export type RunViewTab = 'timeline' | 'flow'

/** Read-only story. Selection belongs to the caller for the later inspector. */
export const RunView = ({ flowAction, home, model, execution, stepsInput, attemptsRead, faceTints, timelineDetail, selectedRow, selectedRows, onSelect, faces, seatNames, doing, pending = false, problem, onRetry, flow, view, onRunAgain, onDecideFindings, onDecideRun, onWrap, onBoard, onReviewCheck, onDetails, continuationAction, unified = false, lead, introduction, recordRequest, branchRoot }: {
  /** A Team reads its recorded path and recent events together. Other Run surfaces retain their view choice. */
  unified?: boolean
  recordRequest?: number
  /** What must be answered before the Run is read — a stopped seat's question — first, above the Flow. */
  lead?: ReactNode
  introduction?: ReactNode
  /** The current open Team's folder, where its finished revision can be reviewed. */
  branchRoot?: string
  home?: string | null
  stepsInput?: RunTimelineInput
  attemptsRead?: 'reading' | 'failed'
  faceTints?: ReadonlyMap<string, Tint>
  model: ReturnType<typeof runTimeline>
  execution?: RunTimelineInput['execution']
  /** Recorded Seat costs, qualified by the workspace when any Seat is missing. */
  cost?: string
  /** The standalone preview's inspector; the real workbench owns its sibling dock. */
  timelineDetail?: ReactNode
  number: number
  selectedRow: string | null
  selectedRows?: readonly string[]
  onSelect: (id: string) => void
  faces?: ReadonlyMap<string, ReactNode>
  /** What each Seat is called, and the model it ran: the headers of the cards a round of several cards draws. */
  seatNames?: ReadonlyMap<string, SeatName>
  doing?: ReadonlyMap<string, string | null>
  pullRequest?: { number: number; url: string } | null
  pending?: boolean
  problem?: string | null
  onRetry?: () => void
  /** What can be done to the Run, at the end of the Flow's heading while the window's bar has no room for it. */
  readonly flowAction?: ReactNode
  /** The Flow this Run started with, drawn: with it, the header offers it beside the timeline. */
  flow?: ReactNode
  /** Which half shows, when the caller chooses it; left out, the view keeps it itself. */
  view?: RunViewTab
  onView?: (view: RunViewTab) => void
  onStop?: (() => void) | undefined
  /** The parent permission boundary supplies its truthful refusal. */
  stopRefusal?: string | null
  onRunAgain?: () => void
  onDecideFindings?: (() => void) | undefined
  /** The run's review rounds stopped, and the person may let it go on. */
  onDecideRun?: (() => void) | undefined
  onWrap?: () => void
  onBoard?: () => void
  onReviewCheck?: () => void
  continuationAction?: ReactNode
  runChooser?: ReactNode
  /** Opens the Run summary from its header tool row. */
  onDetails?: () => void
  continuesNumber?: number
}) => {
  // Consent belongs to the Run view: an ending removes the row's retry control.
  const [retry, setRetry] = useState<{ run: string; card: number } | null>(null)
  useEffect(() => setRetry(null), [model.header.run])
  const [fullRecord, setFullRecord] = useState(false)
  const displayedRun = useRef(model.header.run)
  useEffect(() => {
    if (displayedRun.current === model.header.run) return
    displayedRun.current = model.header.run
    setFullRecord(false)
  }, [model.header.run])
  const revealedSelection = useRef<{ identity: string; handled: boolean } | null>(null)
  useEffect(() => {
    if (!unified || !selectedRow || !execution) { revealedSelection.current = null; return }
    const identity = JSON.stringify([model.header.run, selectedRow])
    if (revealedSelection.current?.identity === identity && revealedSelection.current.handled) return
    const recentRounds = execution.rounds.slice(-3)
    const selectedStep = selectedRow.startsWith('step:') ? selectedRow.slice(5) : null
    // The round Details shows decides, not every round the step ever had; a step with no card yet goes by its newest.
    const selectedRound = shownRow(execution, model.rows, selectedRow)?.round
      ?? execution.rounds.filter(round => round.role === selectedStep).at(-1)?.n
    // A pending row may still arrive; a handled selection never overrides a later manual collapse.
    revealedSelection.current = { identity, handled: selectedRound != null || selectedStep != null }
    if (selectedRound != null && !recentRounds.some(round => round.n === selectedRound)) setFullRecord(true)
  }, [unified, selectedRow, execution, model.header.run, model.rows])
  useEffect(() => { if (recordRequest) setFullRecord(true) }, [recordRequest])
  const showing: RunViewTab = flow ? view ?? 'timeline' : 'timeline'
  const [now, setNow] = useState(Date.now)
  const held = useRef(new Map<string, DoingLine>())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const header = model.header
  // Such a stop's title can quote a line a command printed, which is text: read as markup it would lose words.
  const titleWords = (title: string): string => header.unrouted ? sanitizeText(title) : words(title)
  const stopRecord = header.unrouted && <StopRecord key={header.run} stop={header.unrouted} />
  const ending = model.rows.find(row => row.kind === 'end')
  const waiting = !header.end ? model.rows.find(row => row.kind === 'person' && row.attention) : undefined
  const waitingCard = waiting && stepsInput?.cards.find(card => card.id === waiting.card)
  const waitingDoor = waitingCard ? stepDoor(waitingCard, execution) : null
  const needsYou = header.needsYou || Boolean(waiting)
  const need = waiting ?? ending ?? model.rows.find(row => row.attention)
  const decideFindings = onDecideFindings && <Button size="sm" onClick={onDecideFindings}>Decide findings</Button>
  const endActions = (primary = false) => stepsInput?.continued ? continuationAction : decideFindings || (header.end ? <>
    {onDecideRun && <Button size="sm" onClick={onDecideRun}>Decide this run…</Button>}
    {(header.end.kind === 'complete' || (execution && endedOnPersonAnswer(execution))) && onWrap && <Button size="sm" variant={primary ? "default" : "outline"} onClick={onWrap}>Wrap</Button>}
    {header.interruptedCheck !== null && onReviewCheck ? <Button size="sm" variant={primary ? "default" : "outline"} onClick={onReviewCheck}>Review and run again…</Button>
      : onRunAgain ? <Button size="sm" variant={primary && !onDecideRun && header.end.kind !== 'complete' ? "default" : "outline"} onClick={onRunAgain}>Run again…</Button> : null}
    {header.end.kind === 'unrouted' && onBoard && <Button size="sm" variant="outline" onClick={onBoard}>Board</Button>}
  </> : null)
  const needActions = decideFindings || (header.end ? endActions(true) : waiting ? <Button onClick={() => onSelect(waiting.id)}>
    {waitingDoor?.kind === 'review' && waitingDoor.merge ? 'Open review decision' : 'Answer…'}
  </Button>
    : onDetails ? <Button onClick={onDetails}>Review details</Button> : null)
  const round = Math.max(0, ...model.rows.flatMap(row => row.kind === 'round' && row.round !== null ? [row.round] : []))
  const steps: { row: typeof model.rows[number]; records: typeof model.rows }[] = []
  for (const row of model.rows) {
    if (['start', 'brief', 'round', 'ahead', 'end'].includes(row.kind)) steps.push({ row, records: [] })
    else steps.at(-1)?.records.push(row)
  }
  const stepState = (row: typeof model.rows[number], records: typeof model.rows): TimelineState => {
    if (row.kind === 'ahead') return 'pending'
    if (records.some(one => one.kind !== 'attempt' && ['fail', 'failed', 'timed out', 'did not finish', 'refused', 'withdrawn', 'expired', 'cancelled', 'interrupted'].includes(one.status?.toLowerCase() ?? ''))) return 'danger'
    if (row.attention || records.some(one => one.attention) || (!stepsInput?.continued && header.state === 'stalled' && row.kind === 'round' && row.round === round)) return 'warning'
    const recorded = execution?.rounds.find(one => one.n === row.round)
    if (header.state === 'running' && recorded?.state === 'waiting-evidence') return needsYou ? 'warning' : 'active'
    if (row.working || records.some(one => one.working)) return 'active'
    if (row.kind === 'round' && row.complete === false) return 'pending'
    if (row.kind !== 'round' || recorded?.state === 'closed' || row.durationMs !== null) return 'done'
    return 'pending'
  }
  // What a working card's Seat is doing now, held while it is between lines (a card and its row say it the same).
  const doingOf = (row: RunTimelineRow): { line: string | null } => {
    const previous = held.current.get(row.id) ?? null
    const next = row.working && row.seat ? doing?.get(row.seat) ?? null : null
    const line = doingLine(previous, next, now)
    held.current.set(row.id, line)
    return line
  }
  const seatOfCard = (card: number): string | null => model.rows.find(one => one.card === card && one.seat !== null)?.seat ?? null
  // Who stopped it is said once, beside when, so the ending's own title does not say it again.
  const stopper = runStopper(header.end)
  const stoppedBy = stopper ? words(stoppedLine(stopper)) : null
  // A stop's reason that only names who stopped it is left to that line.
  const endingReason = (detail: string | null): string | null => {
    const said = stopper ? ownStopReason(detail) : detail
    return said ? runReasonWords(said, execution?.document.flow.rules) : null
  }
  // Made safe to show once, as the last step: a second time would read what the first left as markup and drop it.
  const endingDetail = (detail: string | null): string | null => {
    const reason = endingReason(detail)
    return reason && words(reason)
  }
  const quietEnding = (title: string): boolean => ['Settled', 'Stopped', 'Needs you'].includes(title) || (stopper !== null && title === stoppedTitle(stopper))
  const time = (row: typeof model.rows[number]) => {
    const duration = row.durationMs ?? (row.working && row.since !== null ? Math.max(0, now - row.since) : null)
    const facts = [row.since === null ? null : commitDate(row.since, now), duration === null ? null : `${formatDuration(duration)}${row.working ? ' so far' : ''}`].filter(Boolean)
    return facts.length ? facts.join(' · ') : undefined
  }
  const renderTimelineStep = ({ row, records }: (typeof steps)[number]): ReactNode => {
            const isEnd = row.kind === 'end'
            const cards = records.filter(one => ['card', 'check', 'person'].includes(one.kind))
            const asCards = cards.length > 1 || cards.some(one => one.kind === 'person' || one.pick || mayBeDocument(one.change))
            const reason = needsYou || quietEnding(row.title) ? null : titleWords(row.title)
            const detail = isEnd ? !needsYou ? [reason, endingDetail(row.detail)].filter(Boolean).join('\n') || undefined : undefined : row.detail ? words(row.detail) : undefined
            const actions = isEnd && !needsYou ? endActions() : undefined
            const meta = [time(row), isEnd && stoppedBy].filter(Boolean).join(' · ') || undefined
            return <TimelineItem key={row.id} state={stepState(row, records)} data-row={row.id} data-kind={row.kind}
              {...(isEnd ? { 'data-slot': 'run-ending' } : {})}
              meta={meta} title={<span className="flex flex-wrap items-center gap-2">{isEnd ? 'End' : words(row.title)}
                {row.kind === 'round' && row.asked !== null && row.asked > 1 && <Progress as="span" className="w-40" size="sm" value={row.answered} max={row.asked} label={`${row.answered} of ${row.asked} answered`} aria-label={`${row.title} answers`} />}
              </span>} detail={row.kind === 'round' && row.asked !== null && row.asked > 1 ? undefined : detail}
              selected={selectedRow === row.id || selectedRows?.includes(row.id)} onSelect={() => onSelect(row.id)} actions={actions}>
              {asCards ? <RunRoundCards
                rows={cards} attempts={records.filter(one => one.kind === 'attempt')}
                context={{ home, now, needsYou, faces, seatNames, seatOfCard, selectedRow, selectedRows, onSelect,
                  onAgain: one => setRetry({ run: header.run, card: one.card! }), doingOf: one => doingOf(one).line }} /> : undefined}
              {row.blind && <Text as="div" role="meta" className="flex items-center gap-2 mt-2"><BlindIcon size={14} aria-hidden />Blind until the round closes</Text>}
              {records.length ? records.filter(one => !asCards || one.kind === 'findings').map(row => {
                if (row.kind === 'attempt') return <ListRow key={row.id} density="compact" data-row={row.id} data-kind="attempt" wrapTitle selected={selectedRows?.includes(row.id)}
                  lead={<IconTile size="sm" aria-hidden className="invisible" />}
                  title={<span className="flex min-w-0 flex-wrap items-center gap-2">
                    <Text role="meta" className="min-w-0 break-words whitespace-normal [overflow-wrap:anywhere]">{words(row.title)}</Text>
                    {row.status && <Chip tone="neutral">{words(row.status)}</Chip>}
                    {row.since !== null && <Text role="meta" numeric>{commitDate(row.since, now)}</Text>}
                  </span>} />
                const previous = held.current.get(row.id) ?? null
                const next = row.working && row.seat ? doing?.get(row.seat) ?? null : null
                const line = doingLine(previous, next, now)
                held.current.set(row.id, line)
                const duration = row.durationMs ?? (row.working && row.since !== null ? Math.max(0, now - row.since) : null)
                const rest = row.status === 'Done' || row.status === 'Not started' || row.status === 'Sent back' || row.status === 'Abandoned' || row.status === 'Stopped' || row.status === 'Waiting' || row.status === 'Result unavailable'
                const selectedChip = selectedRow === row.id && !row.attention
                const status = row.status && !(needsYou && row.attention && row.status === 'Needs you') && (rest ? <Text role="meta">{row.status}</Text> : <Chip tone={row.attention ? 'warning' : 'neutral'} variant={selectedChip ? 'outline' : 'default'} emphasis={selectedChip}>{words(row.status)}</Chip>)
                const title = <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <Text title={row.kind === 'check' ? sanitizeText(row.title) : undefined} role="row" className="min-w-0 break-words whitespace-normal [overflow-wrap:anywhere]">{words(row.kind === 'check' ? commandShown(row.title, home) : row.title)}</Text>
                  {status}
                  {row.publication && <Chip tone={row.publication.tone}>{row.publication.label}</Chip>}
                  {duration !== null && <Text role="meta" numeric>{formatDuration(duration)}{row.working ? ' so far' : ''}</Text>}
                </span>
                // The retry is a trailing control; the row remains keyboard-selectable without nesting buttons.
                const again = row.kind === 'check' && row.card !== null && row.retryRefusal === null
                const item = <ListRow density="compact" wrapTitle data-row={row.id} data-kind={row.kind} as={again ? "div" : "button"} interactive selected={selectedRow === row.id || selectedRows?.includes(row.id)}
                  onClick={event => { if (!event.currentTarget.contains(event.target as Node)) return; if (!(event.target as Element).closest('[data-slot="list-row-trail"]') && (!again || !(event.target as Element).closest('button'))) onSelect(row.id) }} title={again ? <Button stretched hoverFill={false} variant="row" size="content-min" bordered={false} onClick={() => onSelect(row.id)}>{title}</Button> : title}
                  trail={again ? <Button variant="link" size="xs" onClick={() => setRetry({ run: header.run, card: row.card! })}>Run again…</Button> : undefined}
                  className={again ? 'relative isolate min-w-0' : 'min-w-0'}
                  lead={row.kind === 'job' ? <IconTile size="sm"><PluginIcon /></IconTile> : row.kind === 'consent' ? <IconTile size="sm"><ShieldIcon /></IconTile> : row.kind === 'card' ? <IconTile shape="face" size="sm">{row.seat ? faces?.get(row.seat) ?? <AgentIcon /> : <AgentIcon />}</IconTile>
                    : row.kind === 'check' ? <IconTile size="sm"><CheckIcon /></IconTile>
                    : row.kind === 'findings' ? <IconTile size="sm"><ReviewIcon /></IconTile> : undefined}
                  subtitle={(row.detail || (row.working && line.line)) ? <span data-slot="run-detail" className="whitespace-pre-line">{words(row.detail ?? line.line ?? '')}</span> : undefined}
                  wrapSubtitle />
                return <div key={row.id} className="contents">{item}</div>
              }) : undefined}
            </TimelineItem>

  }
  const endingTitle = !ending || quietEnding(ending.title) ? undefined : titleWords(ending.title)
  const endingSummary = <Banner measure={unified ? 'container' : 'column'} title={endingTitle} actions={endActions()}>
    {stopper ? words(stoppedWords(stopper, endingReason(ending?.detail ?? null))) : endingDetail(ending?.detail ?? null)}
    {stopRecord}
  </Banner>
  // On the Team's own page the Flow above already shows every step done, so an ending with nothing to press adds nothing.
  const endsQuietly = unified && header.end?.kind === 'complete' && endingTitle === undefined && !onWrap && !onRunAgain && !continuationAction
    && !(header.interruptedCheck !== null && onReviewCheck)
  const latest = execution?.rounds.length ? Math.max(...execution.rounds.map(one => one.n)) : undefined
  const stepRecords = stepsInput ? <RunSteps doing={doing} recent={unified && !fullRecord ? 3 : undefined} input={stepsInput} selectedRow={selectedRow} selectedStep={selectedRow?.startsWith('step:') ? selectedRow.slice(5) : undefined} faces={faces} faceTints={faceTints} attemptsRead={attemptsRead} onSelect={onSelect}
    onSelectStep={id => onSelect(`step:${id}`)} timeline seatNames={seatNames} /> : (unified && !fullRecord ? steps.slice(-3) : steps).map(renderTimelineStep)
  const record = unified && !fullRecord && stepsInput ? stepRecords : <Timeline aria-label="Run timeline">{stepRecords}</Timeline>
  const standing = needsYou && (!introduction || Boolean(header.end)) && <div data-slot="run-need" className={unified ? undefined : styles.need}>
    <Banner tone="warning" measure={unified ? 'container' : 'column'} title={titleWords(waiting ? waiting.title : need?.title && need.title !== 'Needs you' ? need.title : 'This Run needs your attention')}
      actions={needActions}>
      {words(runReasonWords(need?.detail ?? execution?.reason ?? (waiting ? 'Waiting for your answer' : 'Review the recorded details to continue.'), execution?.document.flow.rules))}
      {stopRecord}
    </Banner>
  </div>
  return <div data-slot="run-view" data-unified={unified || undefined} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex min-h-0 min-w-0 flex-1">
    <div data-slot="run-scroll" className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
      <PaneColumn inset="reading" besideScrollbar underBar={unified}>
        {/* What stands above the Flow brings the step under it, and says nothing where it is empty. */}
        {unified ? <Page width="canvas" gutter="none">{lead}{standing}</Page> : <>{lead}{standing}</>}
        {introduction}
        {unified && flow && <div data-slot="run-flow-section"><Section title="Flow" level="heading" action={flowAction || latest !== undefined && execution ? <>{latest !== undefined && execution && <Text role="meta">{roundWords(execution, latest)}</Text>}{flowAction}</> : undefined}>{flow}</Section></div>}
        {!unified && showing === 'flow' ? flow : <div data-slot="run-reading" className={styles.reading}><div data-slot="run-steps">
        {pending && <Text role="meta" as="div">Reading checks and findings…</Text>}
        {problem && <Banner tone="warning" title="Some Run details could not be read">{words(problem)}{onRetry && ' '}{onRetry && <Button variant="link" size="inline-link" onClick={onRetry}>Try again</Button>}</Banner>}
        {stepsInput && (header.end || stepsInput.continued) && !needsYou && !endsQuietly && <div data-slot="run-ending">{branchRoot && !stepsInput.continued && header.end?.kind === 'complete'
          ? <RunBranchEnding key={header.run} run={header.run} root={branchRoot} actions={endActions()} fallback={endingSummary} />
          : endingSummary}</div>}
        {unified && <Section level="heading" title={fullRecord ? "Timeline" : "Recent activity"} action={<Button variant="outline" size="sm" aria-expanded={fullRecord} onClick={() => setFullRecord(!fullRecord)}>{fullRecord ? "Recent activity" : "Full record"}</Button>}>{record}</Section>}
        {!unified && record}</div>
        {!model.rows.some(row => row.kind === 'round') && <EmptyState title="No rounds have opened yet" />}
        </div>}
      </PaneColumn>
    </div>
    {retry?.run === header.run && <RetryCheck run={retry.run} card={retry.card}
      refusal={model.rows.find(row => row.kind === 'check' && row.card === retry.card)?.retryRefusal ?? null}
      onClose={() => setRetry(null)} />}
    {(unified || showing === 'timeline') && timelineDetail}
    </div>
  </div>
}

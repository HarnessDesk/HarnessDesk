import { useEffect, useMemo, useState } from 'react'
import { INSIGHT_ROW_NOTES, type InsightBreakdown, type InsightDimension, type InsightMetric, type InsightReport, type RuntimeId } from '@harnessdesk/protocol'

import { formatTokens } from '../lib/context-usage'
import { folderName } from '../lib/projects'
import { commonRowNote, metricWords } from '../lib/insight'
import { useDestinationActive } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'
import { DashboardStats, DashboardTable, Banner, Button, Chip, EmptyState, IconTile, Note, Row, Rows, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow, Text } from '../design'
import { GoalIcon, ArrowRightIcon } from './Icons'

export interface InsightUsageProps {
  readonly root: string | null
  readonly runtime: RuntimeId | null
  readonly view: 'goal' | 'agent'
  readonly onGoal: (goal: string) => void
  /**
   * Supplied once by `Usage.tsx`, which owns this fetch — keyed on scope and
   * root, not on `view` — so switching views on the Dashboard does not
   * refetch it (review of #1057, item 4). Omitted (never passed) falls back
   * to this component's own fetch, which is what keeps a bare mount (a
   * test) working.
   */
  readonly report?: InsightReport | null
  readonly problem?: string | null
  readonly onShorterRange?: () => void
  readonly rangeDays?: number
  readonly showSummary?: boolean
}

function ProjectSummary({ report, breakdown }: { report: InsightReport; breakdown?: InsightBreakdown }) {
  const useCost = report.totals.usd.value !== null || breakdown?.unattributed.usd.value != null
    || breakdown?.rows.some(row => row.amounts.usd.value !== null)
  const measure = useCost ? 'usd' : 'tokens'
  // Named historical Seats can exist without any measured usage in this range.
  const grouped = breakdown?.rows.filter(row => row.amounts[measure].value !== null
    || row.amounts.turns.value !== null || row.amounts[measure].sourceIds.length > 0)
    .map(row => row.amounts[measure]) ?? []
  const known = grouped.filter(metric => metric.value !== null)
  const first = known[0]
  // Sum only the visible grouping's recorded metrics. A Seat may belong to
  // no named Agent, so subtracting unassigned usage from total is unsafe.
  const attributed: InsightMetric | undefined = first && {
    ...first,
    value: known.reduce((sum, metric) => sum + metric.value!, 0),
    basis: known.every(metric => metric.basis === first.basis) ? first.basis : 'mixed',
    quality: known.some(metric => metric.quality === 'estimate') ? 'estimate'
      : known.some(metric => metric.quality === 'floor') ? 'floor' : 'exact',
    coverage: known.length < grouped.length || known.some(metric => metric.coverage !== 'complete') ? 'partial' : 'complete',
  }
  const entries = [
    { label: useCost ? 'Recorded cost' : 'Recorded tokens', metric: report.totals[measure] },
    { label: useCost ? 'Attributed' : 'Attributed tokens', metric: attributed },
    { label: useCost ? 'Unattributed' : 'Unattributed tokens', metric: breakdown?.unattributed[measure], note: 'No matching historical Seat' },
  ]
  const facts = entries.flatMap(({ label, metric, note }) => {
    if (!metric || metric.value === null) return []
    const words = metricWords(metric, [], report.generatedAt)
    const partial = report.scan === 'partial' || metric.coverage === 'partial'
    const basis = metric.basis === 'listPrice' ? 'List-price estimate' : words.qualifier
    const caption = [note, basis, partial ? 'Known subtotal' : null].filter(Boolean).join(' · ')
    const value = useCost ? words.value : <span title={words.value}>{formatTokens(metric.value)}</span>
    return [{ id: label, label, value, caption: caption || undefined }]
  })
  return facts.length > 0 && <DashboardStats facts={facts} />
}

export const InsightUsage = ({ root, runtime, view, onGoal, report: suppliedReport, problem: suppliedProblem, onShorterRange, rangeDays, showSummary }: InsightUsageProps) => {
  const active = useDestinationActive()
  const snapshot = useSnapshot()
  const [days, setDays] = useState(30)
  const store = useStore(); const [ownReport, setOwnReport] = useState<InsightReport | null>(null); const [ownProblem, setOwnProblem] = useState<string | null>(null)
  const owned = suppliedReport === undefined
  useEffect(() => {
    if (!active || !owned) return
    setOwnReport(null); setOwnProblem(null)
    if (!root) return
    let current = true; const to = Date.now(); const from = to - days * 86_400_000
    void store.readUsageInsight({ root, from, to, ...(runtime ? { runtime } : {}) }).then((next) => { if (current) setOwnReport(next) }).catch((error: unknown) => { if (current) setOwnProblem(error instanceof Error ? error.message : 'Recorded usage could not be read.') })
    return () => { current = false }
  }, [active, store, root, runtime, owned, days])
  const report = owned ? ownReport : (suppliedReport ?? null)
  const problem = owned ? ownProblem : (suppliedProblem ?? null)
  const dimension: InsightDimension = view
  const breakdown = report?.breakdowns.find((entry) => entry.dimension === dimension)
  // Cache belongs to this report and project, including reads still in flight
  // when the person switches dimensions. Each visible view awaits its own Teams.
  const history = useMemo(() => ({
    read: new Set<string>(), unavailable: new Set<string>(), retrying: new Set<string>(),
    pending: new Map<string, Promise<void>>(), goals: null as Promise<void> | null,
  }), [store, report, root])
  const [, redrawHistory] = useState(0)
  const [historyAttempt, retryHistory] = useState(0)
  // Entering either view retries refusals, while successful and in-flight
  // reads remain shared with the other view.
  useEffect(() => { history.unavailable.clear() }, [history, view])
  const readTeams = history.read
  const unavailableTeams = history.unavailable
  const teamIds = useMemo(() => {
    if (!report || !breakdown) return []
    const ids = new Set<string>()
    for (const row of breakdown.rows) {
      if (view === 'goal') {
        if (row.goal) ids.add(row.goal)
        continue
      }
      for (const seat of report.seats) {
        if (seat.agent === null || row.key !== `agent:${seat.agent.origin}:${seat.agent.id}`) continue
        if (seat.board) ids.add(seat.board)
      }
    }
    return [...ids]
  }, [report, breakdown, view])
  useEffect(() => {
    if (!active || !report || !root) return
    let current = true
    history.goals ??= store.loadGoals ? store.loadGoals(root).catch(() => undefined) : Promise.resolve()
    void (async () => {
      await history.goals
      if (!current) return
      const missing = teamIds.filter(team => !history.read.has(team) && (!history.unavailable.has(team) || history.retrying.has(team)) && !history.pending.has(team))
      if (missing.length > 0) {
        const batch = Promise.resolve().then(async () => {
          try {
            if (!store.loadTeamRunsBatch) throw new Error('Run history unavailable')
            const loaded = await store.loadTeamRunsBatch(missing)
            for (const team of loaded.loaded) { history.read.add(team); history.unavailable.delete(team) }
            for (const team of loaded.unavailable) history.unavailable.add(team)
          } catch {
            for (const team of missing) history.unavailable.add(team)
          } finally {
            for (const team of missing) { history.pending.delete(team); history.retrying.delete(team) }
          }
        })
        for (const team of missing) history.pending.set(team, batch)
      }
      await Promise.all(teamIds.map(team => history.pending.get(team)))
      if (current) redrawHistory(value => value + 1)
    })()
    return () => { current = false }
  }, [active, store, report, root, teamIds, history, historyAttempt])
  if (!root) return <Note>Open a project to see its Team usage.</Note>
  if (problem) return <Note tone="warn">{problem}</Note>
  if (!report) return <Note>Reading recorded usage…</Note>
  const hasRecords = report.recordedSpend.length > 0 || report.breakdowns.some(group => group.rows.length > 0) || Object.values(report.totals).some(value => value.value !== null && value.value > 0)
  if (!hasRecords && report.sources.every(source => source.problem === null) && report.scan !== 'partial') return <Text role="muted">{`No Team usage in ${folderName(root)} in the last ${(rangeDays ?? days) === 1 ? '24 hours' : `${rangeDays ?? days} days`}`}</Text>
  const failedSources = report.sources.filter((source) => source.problem !== null)
  const rowAmounts = (breakdown?.rows.some(row => row.amounts.usd.value !== null) ?? false) || breakdown?.unattributed.usd.value != null
  const hasAmounts = report.totals.usd.value !== null || rowAmounts
  const incomplete = report.scan === 'partial'
  const rangeWarning = !hasAmounts || incomplete
  const scanGap = report.gaps.find(gap => gap.startsWith('Insight stopped'))
  const reason = scanGap?.replace(/^Insight stopped/, 'Reading stopped').replace(/\. Choose a narrower range\.$/, '') ?? report.totals.usd.missing[0] ?? failedSources[0]?.problem ?? 'The sources do not report amounts for this range.'
  const shorter = () => { if (onShorterRange) onShorterRange(); else if (owned) setDays(1) }
  const cost = (value: InsightReport['totals']['usd']) => {
    const words = metricWords(value, report.sources, Date.now())
    const qualifier = value.quality === 'floor' ? 'At least' : value.quality === 'estimate' ? 'Estimate' : null
    const coverage = value.coverage === 'partial' ? 'Known subtotal' : words.coverage
    return <Text as="div" role="value" align="end" numeric title={[words.qualifier, words.coverage, words.source, words.freshness].filter(Boolean).join(' · ')}>{value.value === null ? <Text role="meta">—</Text> : <>{words.value}{qualifier && <Text as="div" role="meta" className="whitespace-normal">{qualifier}</Text>}{value.coverage !== 'complete' && coverage && <Text as="div" role="meta" className="whitespace-normal">{coverage}</Text>}</>}</Text>
  }
  const groupNote = commonRowNote(breakdown?.rows ?? [])
  const retrying = teamIds.some(team => history.retrying.has(team))
  const unattributedLabel = view === 'goal' ? 'Not attributed to a Team' : 'Not attributed to an Agent'
  const unattributedReason = breakdown?.reason ?? 'No unique historical Seat could be established.'
  const showReason = unattributedReason.replace(/[.]$/, '') !== unattributedLabel
  const emptyAttribution = !breakdown || breakdown.rows.length === 0
  const emptyTitle = `Recorded usage has no ${view === 'goal' ? 'Team' : 'agent'} attribution.`
  const summary = showSummary && <ProjectSummary report={report} breakdown={breakdown} />
  if (emptyAttribution && !incomplete && failedSources.length === 0 && report.gaps.length === 0) return <>{summary}<Text role="muted">{emptyTitle}</Text></>
  const emptyDescription = breakdown?.reason ?? 'Unknown historical usage remains unassigned.'
  return <>
    {summary}
    {rangeWarning ? <Banner tone="warning" measure="container" title={hasAmounts ? 'Amounts are incomplete for this range' : 'Amounts are unknown for this range'} actions={incomplete && (owned ? days !== 1 : rangeDays !== 1) && (owned || onShorterRange) && <Button variant="outline" size="sm" onClick={shorter}>Last 24 hours</Button>}>{reason}{emptyAttribution && <> {emptyTitle} {emptyDescription}</>}</Banner> : null}
    {emptyAttribution && !rangeWarning ? <Rows><EmptyState variant="row" title={emptyTitle} description={emptyDescription} /></Rows> : null}
    {breakdown && !emptyAttribution && <DashboardTable kind="insight">
      <TableHeader><TableRow>
        <TableHead>{view === 'goal' ? 'Team' : 'Agent'}</TableHead>
        <TableHead numeric>Runs</TableHead><TableHead numeric>Seats</TableHead>
        {rowAmounts && <TableHead numeric>Cost</TableHead>}
        {view === 'goal' && <TableHead><span className="sr-only">Open</span></TableHead>}
      </TableRow></TableHeader>
      <TableBody>{breakdown.rows.map(row => {
        const goal = row.goal ? snapshot.goals.get(row.goal) : undefined
        const historicalSeats = report.seats.filter(seat => view === 'goal' ? Boolean(row.goal) && seat.board === row.goal : seat.agent !== null && row.key === `agent:${seat.agent.origin}:${seat.agent.id}`)
        const seats = historicalSeats.filter(seat => seat.openedAt <= report.query.to
          && (seat.closed === null || seat.closed.at > report.query.from))
        const teams = new Set(view === 'goal' ? (row.goal ? [row.goal] : []) : historicalSeats.flatMap(seat => seat.board ? [seat.board] : []))
        const executions = [...snapshot.flowExecutions.values()].filter(run => teams.has(run.goal))
        const latest = executions.sort((a,b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0]
        const name = view === 'goal' ? goal?.board.name ?? row.label : row.label
        const branch = row.goal ? snapshot.lanes.find(lane => lane.goal === row.goal)?.branch ?? latest?.base?.branch : null
        const facts = view === 'goal' && goal ? [latest ? `${latest.document.flow.name} flow` : null, branch ? `branch ${branch}` : null].filter(Boolean).join(' · ') : null
        const runs = teams.size > 0 && [...teams].every(team => readTeams.has(team) && !unavailableTeams.has(team)) && executions.every(run => run.startedAt !== undefined) ? executions.filter(run => run.startedAt! >= report.query.from && run.startedAt! <= report.query.to && ((view === 'goal' && runtime === null) || run.rounds.some(round => round.seats.some(id => seats.some(seat => seat.id === id))))).length : null
        const open = view === 'goal' && row.goal ? () => onGoal(row.goal!) : null
        return <TableRow key={row.key} interactive={open !== null} onClick={open ?? undefined}>
          <TableCell lead={view === 'goal' ? <IconTile shape="face" tone="neutral"><GoalIcon /></IconTile> : undefined}>
            <div><Text as="div" role="subject" truncate title={name}>{name}</Text>
            {row.note && row.note !== groupNote && <Text as="div" role="meta" className="whitespace-normal">{row.note}</Text>}
            {facts && <Text as="div" role="meta" truncate title={facts}>{facts}</Text>}</div>
          </TableCell>
          <TableCell numeric><Text role="muted" numeric>{runs ?? '—'}</Text></TableCell>
          <TableCell numeric><Text role="muted" numeric>{seats.length}</Text></TableCell>
          {rowAmounts && <TableCell numeric>{cost(row.amounts.usd)}</TableCell>}
          {view === 'goal' && <TableCell align="end">{open && <Button variant="ghost" size="icon-sm" aria-label={`Open ${name}`} onClick={event => { event.stopPropagation(); open() }}><ArrowRightIcon size={14} /></Button>}</TableCell>}
        </TableRow>
      })}</TableBody>
      <TableFooter variant="plain"><TableRow>
        <TableCell colSpan={3}><div><Text role="muted">{unattributedLabel}</Text>{showReason && <Text as="div" role="meta" className="whitespace-normal">{unattributedReason}</Text>}</div></TableCell>
        {rowAmounts && <TableCell numeric>{cost(breakdown.unattributed.usd)}</TableCell>}
        {view === 'goal' && <TableCell />}
      </TableRow></TableFooter>
    </DashboardTable>}
    {groupNote && <Note>{groupNote === INSIGHT_ROW_NOTES.goal || groupNote === INSIGHT_ROW_NOTES.agent
      ? 'Usage is attributed using historical Seat records.' : groupNote}</Note>}
    {(retrying || teamIds.some(team => unavailableTeams.has(team))) && <Note tone="warn" action={<Button variant="outline" size="sm" disabled={retrying} focusableWhenDisabled onClick={() => {
      if (retrying) return
      for (const team of teamIds) if (unavailableTeams.has(team)) history.retrying.add(team)
      retryHistory(value => value + 1)
    }}>{retrying ? 'Trying again…' : 'Try again'}</Button>}>Run counts are unavailable for some Teams.</Note>}
    {failedSources.length > 0 && <Rows>{failedSources.map(source => <Row key={source.id} title={source.label} desc={source.problem ?? undefined} control={<Chip tone="warning">Unavailable</Chip>} />)}</Rows>}
    {report.gaps.filter(gap => gap !== scanGap).map(gap => gap === 'No recorded usage was found for this scope.'
      ? <EmptyState key={gap} variant="inline" align="start" title={gap} />
      : <Note key={gap} tone="warn">{gap}</Note>)}
  </>
}

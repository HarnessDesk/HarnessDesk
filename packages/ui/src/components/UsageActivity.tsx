import { useEffect, useMemo, useState } from 'react'

import type { LedgerReport, RuntimeId, RuntimeInfo } from '@harnessdesk/protocol'

import {
  agentLevels,
  buildHourGrid,
  busiestDay,
  busiestWeekday,
  buildAgentRows,
  buildCalendarGrid,
  dayLabelLong,
  hasPriceGap,
  leadingAgent,
  streaksFor,
  toGridCell,
  toHourGridCell,
  WEEKDAY_NAMES,
  yearLevels,
  type HeatCell,
  type HeatMetric,
  type HourMetric,
} from '../lib/heat'
import { costBasisWords, formatMoney } from '../lib/usage'
import { formatTokens } from '../lib/context-usage'
import { agentCoverage } from '../lib/overview-strip'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'
import { RuntimeMark } from './RuntimeBrandIcons'
import {
  ChartCard,
  ChartFoot,
  ChartFrame,
  DashboardBurn,
  PageStack,
  EmptyState,
  HeatGrid,
  HeatLegend,
  Section, PageOptions, DashboardStats, DashboardAgentReading,
  Text,
  type HeatGridRow,
} from '../design'

/** Activity derives every view from the same scoped year of history.
 * Calendar days, coverage and quartiles come from lib/heat. */
export type HeatView = 'recent' | 'year' | 'agent' | 'hour'

// A wide desk fits the year on one line. Smaller windows open on the recent quarter.
export const initialHeatView = (): HeatView => window.matchMedia?.('(min-width: 1280px)').matches ? 'year' : 'recent'

const VIEWS = [
  { value: 'recent', label: 'Recent weeks' },
  { value: 'year', label: 'Last 12 months' },
  { value: 'agent', label: 'By runtime' },
  { value: 'hour', label: 'By hour' },
] as const

const DAY_METRICS = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'cost', label: 'Cost' },
] as const

const HOUR_METRICS = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'calls', label: 'Calls' },
] as const

const AGENT_SPAN_DAYS = 91

export const UsageActivity = ({
  byId,
  scope,
  now,
  scanFinishedAt,
  report: suppliedReport,
  showHighlights = true,
  view: viewProp,
  onViewChange: onViewChangeProp,
  dayMetric: dayMetricProp,
  onDayMetricChange: onDayMetricChangeProp,
  hourMetric: hourMetricProp,
  onHourMetricChange: onHourMetricChangeProp,
}: {
  byId: ReadonlyMap<RuntimeId, RuntimeInfo>
  scope: RuntimeId | null
  now: number
  /**
   * Refetches the ledger once a scan finishes — the same signal the money
   * band above already refreshes on. Without it, opening the Dashboard
   * during the first scan left this band showing whatever partial (or
   * empty) report it queried at mount, while every other band on the
   * screen moved on (review #990, item 7).
   */
  scanFinishedAt?: number | null
  /**
   * Supplied by the Dashboard to reuse its scoped year report. An omitted
   * report falls back to this band's own fetch,
   * which is what keeps a bare mount (a test, the catalogue) working.
   */
  report?: LedgerReport | null
  showHighlights?: boolean
  view?: HeatView
  onViewChange?: (view: HeatView) => void
  dayMetric?: HeatMetric
  onDayMetricChange?: (metric: HeatMetric) => void
  hourMetric?: HourMetric
  onHourMetricChange?: (metric: HourMetric) => void
}) => {
  const active = useDestinationActive()
  const store = useStore()
  const [ownView, setOwnView] = useState<HeatView>(initialHeatView)
  const [ownDayMetric, setOwnDayMetric] = useState<HeatMetric>('tokens')
  const [ownHourMetric, setOwnHourMetric] = useState<HourMetric>('tokens')
  const [ownLedger, setOwnLedger] = useState<LedgerReport | null>(null)

  const view = viewProp ?? ownView
  const setView = onViewChangeProp ?? setOwnView
  const dayMetric = dayMetricProp ?? ownDayMetric
  const setDayMetric = onDayMetricChangeProp ?? setOwnDayMetric
  const hourMetric = hourMetricProp ?? ownHourMetric
  const setHourMetric = (next: string): void => {
    if (next === 'calls' || next === 'tokens') (onHourMetricChangeProp ?? setOwnHourMetric)(next)
  }
  const owned = suppliedReport === undefined

  useEffect(() => {
    if (!active || !owned) return
    let cancelled = false
    void store
      .ledger({ days: 365, groupBy: 'runtime', ...(scope ? { runtime: scope } : {}) })
      .then((report) => {
        if (!cancelled) setOwnLedger(report)
      })
    return () => {
      cancelled = true
    }
  }, [active, store, scope, scanFinishedAt, owned])

  const ledger = owned ? ownLedger : suppliedReport ?? null

  const currency = ledger?.currency ?? 'USD'
  const basis = ledger ? costBasisWords(ledger.provenance) : null
  const format = (value: number): string => (dayMetric === 'tokens' ? formatTokens(value) : (formatMoney(value, currency) ?? '—'))
  const nameOf = (id: RuntimeId): string => byId.get(id)?.presentation.name ?? String(id)
  // Skip the mark rather than draw one for a runtime `byId` has never heard
  // of: the earlier `as RuntimeInfo` cast built an object missing every
  // field the type promises `RuntimeMark` will find (review #990, item 16).
  const markOf = (id: RuntimeId): RuntimeInfo | undefined => byId.get(id)

  const span = view === 'year' || view === 'hour' ? 365 : AGENT_SPAN_DAYS
  const calendarView = view === 'year' || view === 'recent'
  const calendar = useMemo(() => buildCalendarGrid(ledger, now, span), [ledger, now, span])
  const inView = useMemo(() => calendar.weeks.flatMap(week => week.filter((cell): cell is HeatCell => cell !== null)), [calendar])
  const agentRows = useMemo(() => view === 'agent' ? buildAgentRows(inView, dayMetric) : [], [view, inView, dayMetric])
  const hourGrid = useMemo(() => buildHourGrid(ledger, hourMetric), [ledger, hourMetric])
  const hourRows: readonly HeatGridRow[] = hourGrid.cells.map((cells, weekday) => ({
    key: WEEKDAY_NAMES[weekday] ?? String(weekday),
    header: [0, 2, 4].includes(weekday) ? <Text role="meta">{WEEKDAY_NAMES[weekday]?.slice(0, 3)}</Text> : undefined,
    cells: cells.map((cell) => toHourGridCell(cell, hourGrid.levelOf)),
  }))
  const hourColumnLabels = [0, 6, 12, 18].map((hour) => ({
    index: hour,
    label: hour === 0 ? '12a' : hour === 12 ? '12p' : `${hour % 12}${hour < 12 ? 'a' : 'p'}`,
  }))

  // Year levels off the combined per-day totals; By agent has to level off
  // each agent's own cells instead, or a lighter agent's Busiest day almost
  // never clears the heaviest agent's first quartile (review #990, item 4).
  const levelOf = useMemo(
    () => (calendarView ? yearLevels(inView, dayMetric) : agentLevels(agentRows, dayMetric)),
    [calendarView, inView, agentRows, dayMetric],
  )

  const streaks = useMemo(() => streaksFor(inView, dayMetric), [inView, dayMetric])
  const busiest = useMemo(() => busiestDay(inView, dayMetric), [inView, dayMetric])
  const busiestDow = useMemo(() => busiestWeekday(inView, dayMetric), [inView, dayMetric])
  const leader = useMemo(() => leadingAgent(inView, dayMetric), [inView, dayMetric])
  const total = useMemo(
    () => inView.reduce((sum, cell) => sum + (dayMetric === 'tokens' ? cell.tokens : cell.cost), 0),
    [inView, dayMetric],
  )
  const scannedCount = useMemo(() => inView.filter((cell) => cell.scanned).length, [inView])
  const activeCount = useMemo(
    () => inView.filter((cell) => (dayMetric === 'tokens' ? cell.tokens : cell.cost) > 0).length,
    [inView, dayMetric],
  )

  // "Days with records" counts every day the history covers, "Active days" only the ones the measure is above zero
  // on, so a recorded day with nothing in it made the two disagree with no word why (UX round 12-15). The gap is said.
  const quietRecorded = scannedCount - activeCount

  const hourTotal = hourGrid.cells.flat().reduce((sum, cell) => sum + cell.value, 0)
  const tokensWithoutHour = Math.max(0, inView.reduce((sum, cell) => sum + cell.tokens, 0) - hourTotal)
  const busiestHour = hourGrid.cells.flat().reduce<(typeof hourGrid.cells)[number][number] | null>(
    (best, cell) => (cell.value > (best?.value ?? 0) ? cell : best), null,
  )
  const weekdayTotals = hourGrid.cells.map((row) => row.reduce((sum, cell) => sum + cell.value, 0))
  const busiestHourWeekday = weekdayTotals.some((value) => value > 0)
    ? weekdayTotals.indexOf(Math.max(...weekdayTotals))
    : null
  const hoursCoverage = agentCoverage(ledger?.coverage, ledger?.daily.map((entry) => entry.runtime) ?? [], 'hoursKnownFor')

  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const todayKey = today.getTime()

  // The figure the facts card leads with. A scope nothing in it can be
  // priced reads `ledger.totalCost === null`, the same signal the money
  // band already keys "unpriced" off — not a `$0` that reads as a real,
  // priced total of nothing (review #990, item 6).
  const hasUnpriced = dayMetric === 'cost' && inView.some(hasPriceGap)
  const unavailableCost = ledger?.totalCost === null ? 'unpriced' : 'price unknown'
  const totalUnpriced = dayMetric === 'cost' && (ledger?.totalCost === null || (total === 0 && hasUnpriced))
  const totalLabel = !scannedCount || (dayMetric === 'tokens' && ledger?.totalTokens === null) ? '—' : totalUnpriced ? unavailableCost : format(total)
  const period = span === 365 ? 'Last 12 months' : 'Last 13 weeks'
  const yearIncludesUnpriced = dayMetric === 'cost' && !totalUnpriced && (ledger?.coverage.unpriced ?? 0) > 0
  const periodCaption = yearIncludesUnpriced ? `${period} · ${span === 365 ? 'some unpriced' : 'year includes unpriced usage'}` : period

  const rows: readonly HeatGridRow[] = view === 'hour' ? hourRows : calendarView
      ? WEEKDAY_NAMES.map((name, weekday) => ({
          key: name,
          // Mon, Wed, Fri only — a label on every row crowds a 53-column grid,
          // and Sun would make four unevenly-spaced labels rather than three.
          header: [0, 2, 4].includes(weekday) ? <Text role="meta">{name.slice(0, 3)}</Text> : undefined,
          cells: calendar.weeks.map((week) => {
            const cell = week[weekday]
            return cell ? toGridCell(cell, dayMetric, levelOf, { currency, today: todayKey, nameOf, ...(basis ? { basis } : {}) }) : null
          }),
        }))
      : agentRows.map((row) => {
          const mark = markOf(row.runtime)
          return {
            key: String(row.runtime),
            header: (
              <DashboardAgentReading mark={mark ? <RuntimeMark runtime={mark} size={13} /> : undefined} name={nameOf(row.runtime)} value={dayMetric === 'cost' && row.total === 0 && row.cells.some(hasPriceGap) ? unavailableCost : format(row.total)} />
            ),
            cells: row.cells.map((cell) =>
              toGridCell(cell, dayMetric, levelOf, { currency, today: todayKey, rowKey: String(row.runtime), rowName: nameOf(row.runtime), nameOf, ...(basis ? { basis } : {}) }),
            ),
          }
        })

  const columns = calendarView ? calendar.weeks.length : AGENT_SPAN_DAYS

  const hasPlot = ledger !== null && (view !== 'hour' || hourGrid.available) && (view !== 'agent' || rows.length > 0)
  const summary = (
    <ChartCard>
      <DashboardStats facts={[
        view === 'hour'
          ? { id: 'total', label: hourMetric === 'calls' ? 'Calls, last 12 months' : tokensWithoutHour > 0 ? 'Tokens with a recorded hour' : 'Tokens, last 12 months',
              value: !hourGrid.available ? '—' : hourMetric === 'calls' ? hourTotal.toLocaleString() : formatTokens(hourTotal) }
          : { id: 'total', label: dayMetric === 'cost' ? 'Usage cost' : 'Tokens', value: totalLabel,
              caption: periodCaption },
        { id: 'coverage', label: 'Days with records', value: ledger ? `${scannedCount} / ${span}` : '—' },
      ]} />
    </ChartCard>
  )
  const plot = (
    <ChartCard>
      {ledger === null ? (
        <EmptyState tight title="Reading the ledger" />
      ) : view === 'hour' && !hourGrid.available ? (
        <EmptyState tight title="No hours recorded yet" />
      ) : view === 'agent' && rows.length === 0 ? (
        <EmptyState tight title="No runtime activity recorded in this period" />
      ) : (
        <HeatGrid
          key={view}
          calendar={calendarView ? view : undefined}
          inspectLabel={view === 'hour' ? 'Inspect local hour' : 'Inspect day'}
          label={view === 'recent' ? 'Tokens or cost per day, last 13 weeks' : view === 'year' ? 'Tokens or cost per day, last 12 months' : view === 'agent' ? 'Tokens or cost per day, per runtime, last 13 weeks' : 'Tokens or calls by local weekday and hour, last 12 months'}
          rows={rows}
          columns={view === 'hour' ? 24 : columns}
          columnLabels={
            calendarView ? calendar.monthLabels.map((entry) => ({ index: entry.week, label: entry.label })) : view === 'hour' ? hourColumnLabels : undefined
          }
        />
      )}
    </ChartCard>
  )
  const legend = (
    hasPlot && <ChartFoot>
      {view === 'hour' && hourMetric === 'tokens' && hourGrid.available && tokensWithoutHour > 0 && <Text role="meta">{formatTokens(tokensWithoutHour)} tokens have no recorded hour.</Text>}
      <HeatLegend
        levelTitle={(level) => levelTitle(level, view === 'hour' ? hourMetric : dayMetric)}
        showNotScanned={view !== 'hour' && rows.some(row => row.cells.some(cell => cell?.state === 'not-scanned'))}
        showUnpriced={view !== 'hour' && rows.some(row => row.cells.some(cell => cell?.state === 'unpriced'))}
      />
      {view === 'hour' && hoursCoverage.partial && hoursCoverage.known > 0 && (
        <Text role="meta">known for {hoursCoverage.known} of {hoursCoverage.total} runtimes</Text>
      )}
    </ChartFoot>
  )

  return (
    <Section level="heading" title="When it ran" description={view !== 'hour' && busiestDow !== null ? `Busiest on ${WEEKDAY_NAMES[busiestDow]}s` : undefined} action={<PageOptions choices={[
      {id:'view',label:'Show by',value:view,items:VIEWS,change:next=>setView(next as HeatView)},
      {id:'metric',label:'Measure',value:view === 'hour' ? hourMetric : dayMetric,items:view === 'hour' ? HOUR_METRICS : DAY_METRICS,change:next=>view === 'hour' ? setHourMetric(next) : setDayMetric(next as HeatMetric)},
    ]} />}>
      <ChartFrame surface="plain">
        {view === 'recent' && hasPlot
          ? <DashboardBurn readings={summary} plot={<PageStack spacing="compact">{plot}{legend}</PageStack>} />
          : <>{summary}{plot}{legend}</>}
        {showHighlights && (view === 'hour' ? hourGrid.available && <ChartCard>
          <DashboardStats facts={[
            { id: 'hour', label: 'Busiest hour', value: busiestHour ? `${WEEKDAY_NAMES[busiestHour.weekday]?.slice(0, 3)} ${busiestHour.hour % 12 || 12} ${busiestHour.hour < 12 ? 'AM' : 'PM'}` : '—' },
            { id: 'weekday', label: 'Busiest day of the week', value: busiestHourWeekday === null ? '—' : WEEKDAY_NAMES[busiestHourWeekday] },
          ]} />
        </ChartCard> : scannedCount > 0 && !totalUnpriced && <ChartCard>
          <DashboardStats facts={[
            { id: 'active', label: 'Active days', value: activeCount, ...(quietRecorded > 0 ? { caption: `${quietRecorded} ${quietRecorded === 1 ? 'day' : 'days'} on record had no ${dayMetric === 'tokens' ? 'tokens' : 'known cost'}` } : {}) },
            { id: 'streak', label: 'Recorded streak', value: `${streaks.current} ${streaks.current === 1 ? 'day' : 'days'}`, caption: `Best: ${streaks.best} ${streaks.best === 1 ? 'day' : 'days'}` },
            { id: 'busiest', label: 'Busiest day', value: busiest ? format(dayMetric === 'tokens' ? busiest.tokens : busiest.cost) : '—', caption: busiest ? dayLabelLong(busiest.day) : undefined },
            ...(calendarView && leader && total > 0 ? [{ id: 'leader', label: 'Did the most', value: nameOf(leader) }] : []),
          ]} />
        </ChartCard>)}
      </ChartFrame>
    </Section>
  )
}

const levelTitle = (level: number, metric: HeatMetric | 'calls'): string => {
  const noun = metric === 'tokens' ? 'tokens' : metric === 'calls' ? 'calls' : 'cost'
  if (level === 0) return `No ${noun}`
  return `Level ${level} of 4, by quartile`
}

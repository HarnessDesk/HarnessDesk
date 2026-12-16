import { useMemo, type ReactNode } from 'react'

import type { LedgerReport, RuntimeId, UsageReport } from '@harnessdesk/protocol'

import {
  agentCoverage,
  cacheHitRate,
  ledgerRuntimeIds,
  paidPerTurn,
  paidRatio,
  paidRatioCaption,
  paidScopeMatchesLedger,
  percentWords,
  perDay,
  tokenCoverage,
  tokenSplitCaption,
} from '../../lib/overview-strip'
import { cycleStartFromLanes, paidSummary, periodBounds } from '../../lib/paid'
import { ledgerCountedSoFar, countingProgress, windowMeasure, type ChartMetric } from '../../lib/ledger'
import { formatTokens } from '../../lib/context-usage'
import { costBasisShort, costBasisWords, formatMoney, provenanceLabel } from '../../lib/usage'
import { Button, DashboardOverviewStats, Delta, Text } from '../../design'

/** Which day-series the toggle picks — see `ChartMetric`. */
export type StripMetric = Exclude<ChartMetric, 'cost'> | 'value'

/** `StripMetric` in `ChartMetric` terms — the only place the naming differs. */
export const stripChartMetric = (metric: StripMetric): ChartMetric => (metric === 'value' ? 'cost' : metric)

/**
 * The Overview strip — Paid, Value, Turns and Tokens for the same window the
 * Spend chart below draws.
 *
 * Design: `docs/usage-dashboard.md`, "The Overview strip". One bordered
 * object (`ChartFrame`/`ChartCard`, the same matted card the money chart
 * sits in), four cells on hairlines (`Separator`). Paid is a plain figure
 * with a caption that may link to Settings and has no delta of its own —
 * there is no billing history yet to compare a past Paid against, so any
 * change would only be measuring today's fee applied to the past. Value,
 * Turns and Tokens are each a `Button` with `aria-pressed` that also
 * switches the chart underneath — clicking Turns is both "read the number"
 * and "now the chart plots turns per day". Every number here is read off
 * `LedgerReport`/`UsageReport` already loaded for the money band; nothing on
 * this component issues a query of its own.
 *
 * The three cells are `size="panel"` — `h-auto w-full p-4 whitespace-normal`,
 * a named `Button` size meant for exactly this shape (a bigger, auto-height
 * tile), not the `pattern` escape hatch: `pattern` leaves a control's whole
 * box to a design-system pattern's own stylesheet, which
 * `script/ui-architecture.mjs`'s `screen-pattern-button` rule refuses from a
 * screen for precisely that reason — a screen picks a named size, or
 * composes an existing pattern, but never reaches for the size that assumes
 * it *is* one. The caption's own inline link is `size="content"` instead
 * (`h-auto p-0 whitespace-normal`), the named size for a button with no box
 * of its own at all. `items-start` on each button overrides the box's own
 * `items-center` (`design/ui/button.tsx`'s `BOX`), so all four cells —
 * Paid included — read left-aligned rather than the buttons centring their
 * content against Paid's own flush-left text.
 */
export const OverviewStrip = ({
  reports,
  ledger,
  wideLedger,
  range,
  now,
  metric,
  onMetricChange,
  onOpenPlan,
  reading = false,
  progress = null,
}: {
  /** Every account in scope — already filtered by the header's account scope. */
  reports: readonly UsageReport[]
  ledger: LedgerReport | null
  /** Twice `range`'s window, for the previous-period comparison — the same query `Spend` reads. */
  wideLedger: LedgerReport | null
  range: number
  now: number
  metric: StripMetric
  onMetricChange: (metric: StripMetric) => void
  onOpenPlan: (runtime: RuntimeId) => void
  /** Transcripts are still being read for the first time (`ledgerStillReading`): no figure from them is a reading yet. */
  reading?: boolean
  /** How far that first read has got, for the partial figures it has already counted. */
  progress?: { readonly filesDone: number; readonly filesTotal: number } | null
}) => {
  const { start, end } = useMemo(() => periodBounds(range, now), [range, now])

  const billingOf = (report: UsageReport) => ({
    billing: report.billing,
    cycleStart: cycleStartFromLanes(report.lanes),
  })
  const currentPaid = useMemo(
    () => paidSummary(reports.map(billingOf), start, end, ledger?.currency ?? null),
    [reports, start, end, ledger?.currency],
  )

  // Each figure and its change come from `windowMeasure`, the same computation
  // the chart below reads for its headline and its change, so the two cannot
  // give one figure two answers.
  const value = useMemo(() => windowMeasure(ledger, wideLedger, now, range, 'cost'), [ledger, wideLedger, now, range])
  const turns = useMemo(() => windowMeasure(ledger, wideLedger, now, range, 'turns'), [ledger, wideLedger, now, range])
  const tokens = useMemo(() => windowMeasure(ledger, wideLedger, now, range, 'tokens'), [ledger, wideLedger, now, range])
  const currentCost = value.total
  const valueChange = value.change
  const currentTurns = turns.total
  const turnsChange = turns.change
  const currentTokens = tokens.total
  const tokensChange = tokens.change

  const turnsCoverage = useMemo(() => agentCoverage(ledger?.coverage,
    ledger?.daily.length ? ledger.daily.map((entry) => entry.runtime) : ledgerRuntimeIds(ledger)), [ledger])
  // Aggregate turns intentionally disappears for mixed coverage. The daily
  // entries retain their runtime attribution and can supply the known share.
  const knownTurns = useMemo(() => {
    if (!ledger || !turnsCoverage.partial || turnsCoverage.known === 0) return null
    const known = new Set(ledger.coverage.turnsKnownFor ?? [])
    const entries = ledger.daily.filter((entry) => known.has(entry.runtime))
    if (entries.length === 0 || entries.some((entry) => entry.turns === undefined)) return null
    return entries.reduce((sum, entry) => sum + (entry.turns ?? 0), 0)
  }, [ledger, turnsCoverage])
  const tokensCoverage = useMemo(() => tokenCoverage(ledger), [ledger])
  const cacheHit = cacheHitRate(ledger?.totals)
  const tokenSplit = tokenSplitCaption(ledger?.totals)
  // The basis in Spend's and Activity's words on hover; a word of it beside the figure, so the total never stands
  // beside Paid as if it were billed.
  const valuePricing = ledger ? costBasisWords(ledger.provenance) ?? provenanceLabel(ledger).replace(/^./, (letter) => letter.toLowerCase()) : null
  const valueBasis = ledger ? costBasisShort(ledger.provenance) : null

  // Value's ratio and Turns' per-turn price only mean what they claim when
  // Paid covers the same scope Value and Turns do — see
  // `paidScopeMatchesLedger`'s own doc comment. Otherwise they fall back to
  // a plain per-day average and the coverage caption, rather than dividing
  // numbers that answer different questions.
  const scopeMatches = paidScopeMatchesLedger(currentPaid, ledger?.currency ?? null)
  const ratio = scopeMatches ? paidRatio(currentCost, currentPaid.amount) : null
  const perTurn = scopeMatches && !turnsCoverage.partial ? paidPerTurn(currentPaid.amount, currentTurns) : null

  const missingFeeReport = useMemo(
    () => reports.find((report) => paidSummary([billingOf(report)], start, end).amount === null),
    [reports, start, end],
  )

  const linkFor = (runtime: RuntimeId | undefined): (() => void) | undefined =>
    runtime !== undefined ? () => onOpenPlan(runtime) : undefined

  const paidCaption: ReactNode[] = []
  if (currentPaid.missingFeeCount > 0) {
    paidCaption.push(
      <CaptionLink key="missing" onClick={linkFor(missingFeeReport?.runtime)}>
        fee not set for {currentPaid.missingFeeCount}
      </CaptionLink>,
    )
  }
  if (currentPaid.overageAside !== null && currentPaid.currency !== null) {
    paidCaption.push(
      <span key="overage">+ {formatMoney(currentPaid.overageAside, currentPaid.currency)} overage this cycle</span>,
    )
  }
  for (const other of currentPaid.otherCurrencyTotals) {
    paidCaption.push(<span key={`other-${other.currency}`}>+ {formatMoney(other.amount, other.currency)}</span>)
  }
  for (const other of currentPaid.otherCurrencyOverageAsides) {
    paidCaption.push(
      <span key={`overage-${other.currency}`}>
        + {formatMoney(other.amount, other.currency)} overage this cycle
      </span>,
    )
  }

  // Some transcripts are read already, but a sum of some of them is not the
  // total: shown bare it read as one, and jumped from $168 to $6,669 while the
  // read went on. Hidden behind "Counting…" instead, a first read on a long
  // history showed nothing for minutes (UX round 12-15). Each figure now shows
  // what is counted, marked "so far", with how far the read has got, and no
  // change against an earlier window, until the scan behind it finishes.
  const counting = reading && ledgerCountedSoFar(ledger, { running: true })
  if (reading && !counting) {
    // A desk that has never finished a read is on its first, the long one: it
    // says so, because a count of thousands of files that moves slowly looked
    // stalled, and nobody could tell it would not happen every time. With no
    // report yet nothing says which read this is, so it claims nothing.
    const first = ledger !== null && ledger.scannedAt === null
    const pending = (id: StripMetric, label: string) => ({ id, label, value: '—',
      caption: <Text role="meta">{first ? 'Reading transcripts for the first time…' : 'Reading transcripts…'}{progress && progress.filesTotal > 0 ? ` ${progress.filesDone.toLocaleString()} of ${progress.filesTotal.toLocaleString()} files` : ''}</Text>,
      title: `${label} — still reading the transcripts; the last ${range} days show as soon as they are read, newest first${first ? '. Only this first read takes long: after it, only what is new is read' : ''}`,
      selected: metric === id, run: () => onMetricChange(id) })
    return <DashboardOverviewStats paid={{
      value:currentPaid.amount === null ? '—' : formatMoney(currentPaid.amount, currentPaid.currency ?? 'USD'),
      caption:currentPaid.amount === null ? <CaptionLink onClick={linkFor(reports[0]?.runtime)}>Set plan prices</CaptionLink> : paidCaption,
    }} measures={[pending('value', 'Usage cost'), pending('turns', 'Turns'), pending('tokens', 'Tokens')]} />
  }

  const measures = [
    {id:'value',label:'Usage cost',value:ledger === null || currentCost === null ? '—' : formatMoney(currentCost,ledger.currency),
      ...(ledger !== null && currentCost !== null && valueBasis ? { qualifier: valueBasis } : {}),
      caption:<Text role="meta" tone={ratio === null ? undefined : ratio >= 1 ? 'neutral' : 'warning'}>{ratio !== null ? paidRatioCaption(ratio) : currentCost !== null ? `${formatMoney(perDay(currentCost,range) ?? 0,ledger?.currency ?? 'USD')} a day` : ''}</Text>,
      trend:valueChange !== null ? <Delta value={Math.round(valueChange)} better="down" tone="neutral" /> : undefined,
      title:valuePricing ? `Usage cost (${valuePricing}). Switch the chart below to cost per day` : 'Usage cost. Switch the chart below to cost per day',
      selected:metric === 'value',run:()=>onMetricChange('value')},
    ...(counting || currentTurns !== null || turnsCoverage.known > 0 ? [{id:'turns',label:'Turns',value:(turnsCoverage.partial ? knownTurns : currentTurns)?.toLocaleString() ?? '—',
      caption:turnsCoverage.partial ? `known for ${turnsCoverage.known} of ${turnsCoverage.total} runtimes` : perTurn !== null ? `${formatMoney(perTurn,currentPaid.currency ?? 'USD')} paid a turn` : '',
      trend:!turnsCoverage.partial && turnsChange !== null ? <Delta value={Math.round(turnsChange)} better="down" tone="neutral" /> : undefined,
      title:'Turns — switch the chart below to turns per day',selected:metric === 'turns',run:()=>onMetricChange('turns')}] : []),
    {id:'tokens',label:'Tokens',value:currentTokens !== null ? formatTokens(currentTokens) : '—',
      caption:ledger?.accounting === 'unreported' ? 'Tokens not reported'
        : ledger?.accounting === 'partial' ? 'Known subtotal'
          : tokensCoverage.partial ? `known for ${tokensCoverage.known} of ${tokensCoverage.total} runtimes` : undefined,
      captionParts: ledger?.accounting === undefined && !tokensCoverage.partial ? tokenSplit?.split(' · ') : undefined,
      trend:tokensChange !== null ? <Delta value={Math.round(tokensChange)} better="down" tone="neutral" /> : undefined,
      title:`Tokens${ledger?.accounting === 'unreported' ? ' not reported' : tokenCountsWords(ledger?.totals)}${cacheHit === null ? '' : `. ${percentWords(cacheHit)} of input came from cache`} — switch the chart below to tokens per day`,selected:metric === 'tokens',run:()=>onMetricChange('tokens')},
  ]
  return <DashboardOverviewStats paid={{
    value:currentPaid.amount === null ? '—' : formatMoney(currentPaid.amount, currentPaid.currency ?? 'USD'),
    caption:currentPaid.amount === null ? <CaptionLink onClick={linkFor(reports[0]?.runtime)}>Set plan prices</CaptionLink> : paidCaption,
  }} measures={counting ? measures.map(measure => ({ ...measure, trend: undefined, captionParts: undefined,
    ...(measure.value === '—' ? {} : { qualifier: 'so far' }),
    caption: <Text role="meta">{countingProgress(progress) ?? 'Still counting'}</Text>,
    title: `${measure.label} so far — still reading the transcripts, newest first; the figure grows until the last ${range} days are read` })) : measures} />
}

/** The counts a split caption's shares are of, for its hover: a rounded share never stands without them. */
const tokenCountsWords = (totals: LedgerReport['totals']): string => {
  if (!totals) return ''
  const cache = (totals.cacheRead ?? 0) + (totals.cacheWrite ?? 0)
  return `: ${formatTokens(totals.input)} input, ${formatTokens(totals.output)} output${cache > 0 ? `, ${formatTokens(cache)} from or into the cache` : ''}`
}

/** A caption's own actionable half — plain text everywhere else, an inline link only where it does something. */
const CaptionLink = ({ onClick, children }: { onClick?: () => void; children: ReactNode }) =>
  onClick ? (
    <Button variant="link" size="inline-link" onClick={onClick}>
      {children}
    </Button>
  ) : (
    <>{children}</>
  )

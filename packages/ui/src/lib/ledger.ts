import type { LedgerReport, LedgerRow, RuntimeId } from '@harnessdesk/protocol'

/**
 * What the ledger's daily rows are worth once someone asks a question of them.
 *
 * The band above these functions used to sum `ledger.daily` into one number
 * and one row of grey columns, which threw away both facts the ledger
 * actually carries: *which agent* spent each day — every `LedgerDay` names one
 * — and *how this window compares to the last one*, which is the only way a
 * total answers "is this a lot". CodexBar's comparison-periods design made the
 * second point plainly: a figure with no earlier figure beside it cannot be
 * read, and the earlier figure is already in the array you loaded.
 *
 * Everything here is a pure function of a report and a clock, so what the
 * chart claims is testable without a browser — the rule `lib/usage.ts`
 * already keeps for the cards.
 */

/** One bucket of the day chart: a local midnight and what each agent spent. */
export interface StackedDay {
  /** Local midnight, epoch milliseconds. */
  readonly day: number
  readonly total: number
  readonly tokens: number
  /** Per-agent cost for this day, in the series order of `StackedSeries.keys`. */
  readonly parts: readonly number[]
  /** No recorded row or no available selected metric; the zero total is a placeholder. */
  readonly unknown: boolean
  /** Explains an unknown value without changing its arithmetic or geometry. */
  readonly unknownReason?: 'no-record' | 'metric-unavailable' | 'not-reported'
  /** This day's figure is a known subtotal. */
  readonly partial?: true
}

export interface StackedSeries {
  readonly days: readonly StackedDay[]
  /** The agents that actually spent something, biggest total first. */
  readonly keys: readonly RuntimeId[]
  /** The tallest day, so a caller can scale without walking the array again. */
  readonly peak: number
  readonly total: number
}

/** Which of a `LedgerDay`'s own numbers a stack is built from — see `stackDailyMetric`. */
export type ChartMetric = 'cost' | 'tokens' | 'turns'

/**
 * Whether the figures in `report` are still being read: a scan is running and
 * no scan behind this report has finished yet. On a desk that has never
 * scanned, the store is empty and the report says 0 tokens; that zero means
 * "not read yet", and the Dashboard shows a read in progress instead. A
 * report from an earlier finished scan stays on screen while a later one
 * tops it up. A first scan reads newest first, so once it has read back past
 * the start of the report's window (`windowRead`) its figures are that
 * window's total, and they show while the older history is still read.
 */
export const ledgerStillReading = (report: LedgerReport | null, scan: { readonly running: boolean } | null | undefined): boolean =>
  scan?.running === true && (report === null || (report.scannedAt === null && report.windowRead !== true))

/**
 * A first read in progress that has already counted something. The scan
 * commits each transcript as it goes, so the chart can draw what it has, but
 * a sum of it is not the total: headline figures read as counting until the
 * scan finishes.
 */
export const ledgerCountedSoFar = (report: LedgerReport | null, scan: { readonly running: boolean } | null | undefined): boolean =>
  ledgerStillReading(report, scan) && report !== null && (report.daily.length > 0 || (report.totalTokens ?? 0) > 0)

/**
 * How far the first read has got, under a figure that already reads
 * "Counting…". It said "Still counting · 460 of 7,473 files" there, the same
 * fact twice (blind test round 24), so it is only the progress, and nothing
 * when the read has not counted its files yet.
 */
export const countingProgress = (scan: { readonly filesDone: number; readonly filesTotal: number } | null | undefined): string | null =>
  scan && scan.filesTotal > 0
    ? `${scan.filesDone.toLocaleString()} of ${scan.filesTotal.toLocaleString()} files read`
    : null

/** A comparison needs amounts measured on the same basis in both reports. */
export const comparableReports = (report: LedgerReport | null, wide: LedgerReport | null, metric: ChartMetric): boolean => {
  if (!report || !wide) return false
  // A window a first scan has finished reading is whole; the wider one it is
  // compared with may still be a sum so far.
  if (report.windowRead === true && wide.scannedAt === null && wide.windowRead !== true) return false
  if (metric !== 'turns' && (report.accounting || wide.accounting)) return false
  if (metric === 'cost') return report.totalCost !== null && wide.totalCost !== null
    && !report.coverage.unpriced && !wide.coverage.unpriced && report.currency === wide.currency
    && report.provenance !== 'unknown' && report.provenance === wide.provenance
  if (metric === 'turns') return report.totals?.turns !== undefined && wide.totals?.turns !== undefined
  return report.totalTokens !== null && wide.totalTokens !== null
}

/**
 * The window as a column per day, oldest first, split by agent.
 *
 * Every day in the window is present even when nothing was spent, because a
 * chart that closes ranks over its quiet days is drawing a different month
 * from the one it is labelled with. Series order is by total spend rather than
 * by roster order: the agent that dominates a stack should be the one at the
 * bottom of every column, so the columns can be compared to each other.
 */
export const stackDaily = (ledger: LedgerReport | null, now: number): StackedSeries =>
  stackDailyMetric(ledger, now, 'cost')

/**
 * `stackDaily`, generalised to any of the three quantities a `LedgerDay`
 * carries — cost, tokens or turns — so the Overview strip's chart toggle
 * (`docs/usage-dashboard.md`, "The Overview strip") can hand `DayColumns` a
 * turns-per-day or tokens-per-day stack with the same shape the money chart
 * already draws, rather than a second, parallel plotting path. `stackDaily`
 * is this with `metric: 'cost'` fixed, kept as its own export since every
 * existing caller names it and reads `StackedDay.total` as a cost.
 *
 * Series order is still by total *cost* regardless of `metric` — an agent's
 * rank in the stack is "how much of this window is theirs" by spend, the
 * same story whichever quantity is being drawn, so switching the toggle
 * does not reshuffle the legend under it.
 *
 * A day's `turns` metric sums only the agents `SpendCoverage.turnsKnownFor`
 * names; an agent absent from that list contributes nothing to the day
 * rather than a guessed zero, because a mixed day (one turn-known agent, one
 * not) is not free of turns, it is a day this chart cannot fully count —
 * `docs/usage-dashboard.md`'s "Turns" keeps the same rule for a row's own
 * total. It still draws a bar rather than an "unknown" hatch, since the
 * known share is a real, if partial, reading — the "known for N of M
 * agents" caption beside the figure is what says the rest.
 */
export const stackDailyMetric = (
  ledger: LedgerReport | null,
  now: number,
  metric: ChartMetric,
): StackedSeries => {
  if (!ledger) return { days: [], keys: [], peak: 0, total: 0 }

  const turnsKnownFor = new Set(ledger.coverage?.turnsKnownFor ?? [])
  const valueOf = (entry: LedgerReport['daily'][number]): number => {
    if (metric === 'cost') return entry.cost
    if (metric === 'tokens') return entry.tokens
    return turnsKnownFor.has(entry.runtime) ? (entry.turns ?? 0) : 0
  }

  const costByRuntime = new Map<RuntimeId, number>()
  const byDay = new Map<number, Map<RuntimeId, number>>()
  const tokensByDay = new Map<number, number>()
  const unreportedDays = new Set<number>()
  for (const entry of ledger.daily) {
    if (metric !== 'turns' && entry.accounting) {
      unreportedDays.add(entry.day)
      if (entry.accounting === 'unreported') continue
    }
    // Rank is always by cost — see the doc comment above.
    costByRuntime.set(entry.runtime, (costByRuntime.get(entry.runtime) ?? 0) + entry.cost)
    const bucket = byDay.get(entry.day) ?? new Map<RuntimeId, number>()
    bucket.set(entry.runtime, (bucket.get(entry.runtime) ?? 0) + valueOf(entry))
    byDay.set(entry.day, bucket)
    tokensByDay.set(entry.day, (tokensByDay.get(entry.day) ?? 0) + entry.tokens)
  }

  const keys = [...costByRuntime.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([runtime]) => runtime)

  // A rowless day a complete scan read through is a real zero; any other rowless day is unknown (#1580).
  // Scanned days vouch for tokens and cost only: a turn source may not have been read, so Turns keeps them unknown.
  const scanned = new Set(metric === 'turns' ? [] : ledger.coverage?.scannedDays ?? [])
  const start = midnight(now)
  const days: StackedDay[] = []
  let peak = 0
  let total = 0
  for (let index = ledger.days - 1; index >= 0; index -= 1) {
    const day = daysBefore(start, index)
    const bucket = byDay.get(day)
    const parts = keys.map((runtime) => bucket?.get(runtime) ?? 0)
    const dayTotal = parts.reduce((sum, part) => sum + part, 0)
    if (dayTotal > peak) peak = dayTotal
    total += dayTotal
    let unknown = !bucket && !scanned.has(day)
    let unknownReason: StackedDay['unknownReason'] = unknown ? 'no-record' : undefined
    const partial = unreportedDays.has(day) && bucket !== undefined
    if (unreportedDays.has(day) && !partial) {
      unknown = true
      unknownReason = 'not-reported'
    }
    // A turns day whose every runtime that actually spent that day is
    // turn-unknown has no honest total at all — not "0 turns", which a
    // turn-known day with genuinely nothing done would also read as. Only
    // when the bucket is *entirely* turn-unknown runtimes: a mixed day still
    // draws its (partial) bar, since the known share is a real reading —
    // see this function's own doc comment above.
    if (!unknown && metric === 'turns' && bucket && bucket.size > 0) {
      const allTurnUnknown = [...bucket.keys()].every((runtime) => !turnsKnownFor.has(runtime))
      if (allTurnUnknown) {
        unknown = true
        unknownReason = 'metric-unavailable'
      }
    }
    days.push({ day, total: dayTotal, tokens: tokensByDay.get(day) ?? 0, parts, unknown,
      ...(unknownReason ? { unknownReason } : {}), ...(partial ? { partial: true } : {}) })
  }
  return { days, keys, peak, total }
}

export interface PeriodTotal {
  readonly days: number
  /** "Today", "Last 7 days" — what the figure covers, in the band's own words. */
  readonly label: string
  readonly cost: number
  /** No day in this figure has an available value for the selected metric. */
  readonly unknown: boolean
  /** Metric-available days: recorded rows for Cost/Tokens; excludes all-turn-unknown recorded days for Turns. */
  readonly daysRead: number
}

/**
 * Today, and the shorter comparison periods that fit inside the window.
 *
 * Derived entirely from the days already loaded: no wider scan, no second
 * request, and a period longer than the window is simply not offered rather
 * than being silently truncated into a smaller number wearing a bigger label.
 *
 * All ranges include today, matching the host query and selected figure.
 * These inclusive ranges are still running. Their caller labels them "so far"
 * only when every day has an available value; partial periods use captions.
 * Comparisons belong to previousPeriod, which checks both windows.
 */
export const periodTotals = (
  series: StackedSeries,
  spans: readonly number[] = [1, 7, 30],
): readonly PeriodTotal[] => {
  const totals = series.days.map((day) => day.total)
  // Today is the last bucket and belongs to every selected range.
  const complete = totals
  const out: PeriodTotal[] = []
  for (const span of spans) {
    if (span === 1) {
      if (totals.length === 0) continue
      out.push({
        days: 1,
        label: 'Today',
        unknown: series.days.at(-1)?.unknown ?? true,
        daysRead: series.days.at(-1)?.unknown === false ? 1 : 0,
        cost: totals[totals.length - 1] ?? 0,
      })
      continue
    }
    if (span > complete.length) continue
    const recent = sum(complete.slice(complete.length - span))
    out.push({
      days: span,
      label: `Last ${span} days`,
      unknown: series.days.slice(-span).every(day => day.unknown),
      daysRead: series.days.slice(-span).filter(day => !day.unknown).length,
      cost: recent,
    })
  }
  return out
}

/**
 * The window immediately before the one on screen, as a single figure and a
 * change against it.
 *
 * `wide` is a series built over twice the days on screen — the host query the
 * band asks for beside its own — and this slices the *older* half out of it
 * and sums it. `range` is the length of the window on screen, not `wide`'s
 * own day count, because a short-lived ledger can answer a `days: range * 2`
 * query with fewer days than asked, and slicing by `range` rather than by
 * `wide.days.length / 2` is what keeps the two halves the same width the
 * screen's own window is.
 *
 * `complete` is false when the older half is not wholly loaded — a ledger
 * that only reaches back `range * 1.4` days has an honest current period and
 * a previous one that is not comparable, and `change` is null in exactly that
 * case. A gap in the current half also prevents a percentage comparison.
 */
export interface PreviousPeriod {
  readonly total: number
  /** The older half's own days, oldest first, for `alignGhost`. */
  readonly daily: readonly StackedDay[]
  readonly complete: boolean
  /** Against `currentTotal`. Null when incomplete, or when it was zero. */
  readonly change: number | null
}

export const previousPeriod = (
  wide: StackedSeries,
  range: number,
  currentTotal: number,
): PreviousPeriod => {
  const end = Math.max(0, wide.days.length - range)
  const start = Math.max(0, end - range)
  const daily = wide.days.slice(start, end)
  const complete = daily.length === range && wide.days.slice(-range).length === range
    && daily.every(day => !day.unknown) && wide.days.slice(-range).every(day => !day.unknown)
  const total = sum(daily.map((day) => day.total))
  const change = !complete || total === 0 ? null : ((currentTotal - total) / total) * 100
  return { total, daily, complete, change }
}

/**
 * `stackDailyMetric` as the Dashboard draws it. The ledger returns zero in a
 * day bucket even when none of its calls could be priced; without a daily
 * price-coverage count that zero is indeterminate, so a cost series marks it
 * unknown rather than drawing it as a quiet day.
 */
export const spendSeries = (report: LedgerReport | null, now: number, metric: ChartMetric): StackedSeries => {
  const series = stackDailyMetric(report, now, metric)
  if (!report || metric !== 'cost' || (report.totalCost !== null && !report.coverage.unpriced)) return series
  return { ...series, days: series.days.map(day => !day.unknown && day.total === 0
    ? { ...day, unknown: true, unknownReason: 'metric-unavailable' as const } : day) }
}

/**
 * One measure over the window on screen: its total, its days, and its change
 * against the window before it.
 *
 * The Overview strip and the chart under it (and the Spend page's chart) all
 * show this figure and this change, and they read it from here. They used to
 * compute it apart: the strip took the ledger's own total and its own
 * conditions for showing a change, the chart the sum of its day columns and
 * its conditions. The strip's tokens and turns trends skipped the check that a
 * wide report still being read by a first scan is not a previous period yet,
 * so one cell said "up" against a half-read previous month while the chart
 * beside it, rightly, said nothing — one figure with two answers. A page
 * cannot be trusted once any figure on it disagrees with itself.
 *
 * `total` is the host's own total for the window (`totalCost`, `totalTokens`,
 * `totals.turns`), null when the window has none to give — no price at all,
 * or a turn count some runtime in it cannot supply. `change` is null unless
 * both windows were measured on the same basis (`comparableReports`), every
 * day of the window on screen has a reading, the previous window is wholly
 * loaded, and — for turns — every runtime in it has a counted turn total.
 */
export interface WindowMeasure {
  readonly total: number | null
  readonly series: StackedSeries
  readonly previous: PreviousPeriod
  /** Every day of the window on screen is present and has a reading. */
  readonly complete: boolean
  /** Percent change against the previous window; null whenever the two cannot honestly be compared. */
  readonly change: number | null
}

const totalOf = (report: LedgerReport | null, metric: ChartMetric): number | null => {
  if (!report) return null
  if (metric === 'cost') return report.totalCost
  if (metric === 'tokens') return report.totalTokens
  return report.totals?.turns ?? null
}

/** Every runtime the wide report covers has a counted turn total on every one of its days. */
const turnsCountedThroughout = (report: LedgerReport): boolean => {
  const known = new Set(report.coverage?.turnsKnownFor ?? [])
  return report.daily.every((entry) => known.has(entry.runtime) && entry.turns !== undefined)
}

export const windowMeasure = (
  ledger: LedgerReport | null,
  wide: LedgerReport | null,
  now: number,
  range: number,
  metric: ChartMetric,
): WindowMeasure => {
  const series = spendSeries(ledger, now, metric)
  const total = totalOf(ledger, metric)
  const complete = series.days.length === range && series.days.every((day) => !day.unknown)
  const previous = previousPeriod(spendSeries(wide, now, metric), range, total ?? 0)
  const comparable = total !== null && complete && previous.complete
    && comparableReports(ledger, wide, metric)
    && (metric !== 'turns' || (wide !== null && turnsCountedThroughout(wide)))
  return { total, series, previous, complete, change: comparable ? previous.change : null }
}

/**
 * The previous period's per-agent totals, for the "Where it went" change chip
 * — computed off the same wide series `previousPeriod` slices, keyed by
 * `StackedSeries.keys` rather than recomputed from a second query.
 *
 * Only the *by agent* pivot can show this honestly: a model or a project can
 * gain or lose contributors between one period and the next, so "this model
 * cost 12% more" would really be saying "different work landed on it",
 * which is not what a change chip claims to measure. An agent is the one
 * pivot whose identity does not shift under it.
 */
export const previousByRuntime = (
  wide: StackedSeries,
  range: number,
): { readonly totals: ReadonlyMap<RuntimeId, number>; readonly complete: boolean } => {
  const end = Math.max(0, wide.days.length - range)
  const start = Math.max(0, end - range)
  const slice = wide.days.slice(start, end)
  const current = wide.days.slice(-range)
  const complete = slice.length === range && current.length === range
    && slice.every((day) => !day.unknown) && current.every((day) => !day.unknown)
  const totals = new Map<RuntimeId, number>()
  wide.keys.forEach((key, index) => {
    totals.set(
      key,
      slice.reduce((total, day) => total + (day.parts[index] ?? 0), 0),
    )
  })
  return { totals, complete }
}

/**
 * The previous period's daily totals, aligned to the current period's own
 * buckets by day *index within the period* — "same day last period" — rather
 * than by calendar day, so a 30-day window's first bucket always lines up
 * with the previous period's first bucket even when one of the two ran
 * short.
 *
 * Aligned from the end: index `currentLength − 1` (today) always reads the
 * previous period's own last day, walking backward from there. A previous
 * period the ledger cannot reach that far into — a young account, or a
 * window wider than its history — leaves the corresponding entries `null`,
 * which the chart draws as a gap in the ghost line rather than a plunge to
 * zero.
 */
export const alignGhost = (
  currentLength: number,
  previousDaily: readonly StackedDay[],
): readonly (number | null)[] =>
  Array.from({ length: currentLength }, (_, index) => {
    const fromEnd = currentLength - index
    const previousIndex = previousDaily.length - fromEnd
    if (previousIndex < 0 || previousIndex >= previousDaily.length) return null
    const previousDay = previousDaily[previousIndex]
    return previousDay && !previousDay.unknown ? previousDay.total : null
  })

/**
 * A y-axis's three ticks — 0, the midpoint, and a round ceiling above the
 * peak — so ticks read as scale marks rather than as one more figure to
 * parse.
 *
 * "Round" is 1, 2 or 5 times a power of ten: the peak is never the axis top,
 * because a bar allowed to touch the frame reads as if it were clipped, and a
 * ceiling of `$63` reads as an arbitrary stopping point where `$70` reads as a
 * ruler.
 */
export const niceCeiling = (peak: number): number => {
  if (peak <= 0) return 0
  const exponent = Math.floor(Math.log10(peak))
  const magnitude = 10 ** exponent
  const fraction = peak / magnitude
  const step = fraction < 1 ? 1 : fraction < 2 ? 2 : fraction < 5 ? 5 : 10
  return Math.max(step * magnitude, 0.02)
}

export const axisTicks = (peak: number): readonly [number, number, number] => {
  const top = niceCeiling(peak)
  return [0, top / 2, top]
}

/**
 * The tail beyond `limit` rows, folded into one "Other" row rather than
 * scrolling — the ranked table's own rule, applied once here so the band and
 * its tests share the arithmetic.
 *
 * The folded row's `cost` and `tokens` stay `null` when *every* folded row's
 * own figure was `null`, and sum only the ones that were not — the same
 * "unpriced is never $0" rule a single row keeps, kept for a row that stands
 * in for several. `hasUnpriced` is set when any folded row carried it, so the
 * table's own unpriced footnote still counts a row hiding inside "Other".
 */
export interface FoldedRows {
  readonly shown: readonly LedgerRow[]
  readonly other: LedgerRow | null
}

/** `foldOther`'s synthetic row key, so a caller never hand-writes the literal. */
export const OTHER_KEY = '__other__'

export const foldOther = (rows: readonly LedgerRow[], limit = 6): FoldedRows => {
  if (rows.length <= limit) return { shown: rows, other: null }
  const shown = rows.slice(0, limit)
  const tail = rows.slice(limit)
  const cost = tail.some((row) => row.cost !== null)
    ? tail.reduce((total, row) => total + (row.cost ?? 0), 0)
    : null
  const tokens = tail.some((row) => row.tokens !== null)
    ? tail.reduce((total, row) => total + (row.tokens ?? 0), 0)
    : null
  const other: LedgerRow = {
    key: OTHER_KEY,
    label: `Other · ${tail.length}`,
    runtime: null,
    tokens,
    ...(tail.some(row => row.accounting) ? { accounting: tokens === null ? 'unreported' : 'partial' } : {}),
    cost,
    hasUnpriced: tail.some((row) => row.hasUnpriced),
  }
  return { shown, other }
}

/** What one row is worth as a share of the whole, 0..100. */
export const shareOf = (value: number | null, total: number | null): number | null => {
  if (value === null || total === null || total <= 0) return null
  return (value / total) * 100
}

/** "Aug 24" — the axis label and the tooltip's heading use the same one. */
export const dayLabel = (day: number): string =>
  new Date(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

/** "Sun, Aug 24" — the tooltip has room for the weekday, and a week is read by it. */
export const dayLabelLong = (day: number): string =>
  new Date(day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })

/**
 * "Sun, Aug 24, 2026" — the money chart's own tooltip, which is the one place
 * on this band a bare month and day can name the wrong year: a 90-day range
 * crosses a January, and "Dec 28" beside "Jan 3" with no year is a tooltip
 * that has to be taken on faith.
 */
export const dayLabelWithYear = (day: number): string =>
  new Date(day).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })

const midnight = (at: number): number => {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * The local midnight `back` days before this one, stepped by the calendar.
 *
 * Not `at − back × 86_400_000`, which is the same thing for 363 days a year
 * and wrong for the other two. The host's `day` is a **local** midnight —
 * `ledger/scan.ts` buckets with `setHours(0, 0, 0, 0)` — and local midnights
 * are 23 or 25 hours apart across a daylight-saving transition, so a fixed
 * step lands an hour off and the exact-equality lookup in `stackDaily` misses
 * every bucket at or before it.
 *
 * The failure is silent and total: those columns come back as zero-spend days
 * while the legend beside them, built from the raw rows, still names every
 * agent — a month of empty chart under a full legend, twice a year, and
 * nothing in the diff that made it would look like the cause. The host gets
 * away with the same arithmetic in its range queries because there it is a
 * `from` bound, which tolerates being an hour out. A map key does not.
 */
const daysBefore = (at: number, back: number): number => {
  const date = new Date(at)
  date.setDate(date.getDate() - back)
  return date.getTime()
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)

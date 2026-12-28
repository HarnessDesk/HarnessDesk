import { type ReactNode, useMemo, useState } from 'react'

import type { AccountStatus, LedgerReport, LedgerRow, RuntimeId, RuntimeInfo, UsageReport } from '@harnessdesk/protocol'
import { hasStopWithoutFigures, isSilentUsage, keptReading } from '@harnessdesk/protocol'

import { dashboardReadLabel, resetSinceReadLine } from '../../lib/dashboard-read'
import { prefsForUsage, runtimeTint, type AccountPrefs, type AccountPrefsMap } from '../../lib/accounts'
import { formatTokens } from '../../lib/context-usage'
import { useAccountLabel } from '../../state/context'
import { useHostTime } from '../../state/host-time-context'
import { agentCoverage, ledgerRuntimeIds } from '../../lib/overview-strip'
import {
  alignGhost,
  comparableReports,
  axisTicks as axisTicksFor,
  dayLabel,
  dayLabelWithYear,
  foldOther,
  OTHER_KEY,
  periodTotals,
  previousByRuntime,
  shareOf,
  spendSeries,
  windowMeasure,
  ledgerCountedSoFar,
  ledgerStillReading,
  countingProgress,
  type ChartMetric,
} from '../../lib/ledger'
import { paletteTone, usageReadingTone, type Tone } from '../../lib/limits'
import {
  DEFAULT_RANGE,
  balanceOf,
  byUrgency,
  coverageLabel,
  describeLane,
  describeLaneReset,
  describeReport,
  describeHostReport,
  drawnReport,
  formatAge,
  formatCountdown,
  formatMoney,
  planLabel,
  provenanceLabel,
  costBasisWords,
  pricedNote,
  reportedCount,
  reportNeedsAttention,
  spendHint,
  standingSentence,
  formatWhen,
  STANDING_LABEL,
  STANDING_TITLE,
  NOT_CURRENT_LABEL,
  NOT_CURRENT_TITLE,
  NOT_REPORTING_LABEL,
  NOT_REPORTING_TITLE,
  UNAVAILABLE_LABEL,
  UNAVAILABLE_TITLE,
  STANDING_TONE,
  usageStandingOf,
  type Balance,
  type LaneView,
  type ReportView,
} from '../../lib/usage'
import { readinessOf, type Readiness } from '../../lib/readiness'
import { RuntimeMark } from '../RuntimeBrandIcons'
import { AlertIcon, CaretIcon, CheckIcon, InfoIcon, MoreIcon, RetryIcon, SignInIcon, SignOutIcon, UsageIcon } from '../Icons'
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertTitle,
  Button,
  Card as SurfaceCard,
  CardContent,
  Chip,
  EmptyState,
  UsageMeterRow,
  Progress,
  IconTile,
  Table, TableHeader, TableHead, TableBody, TableRow, TableCell,
  Section,
  PageOptions, PageStack,
  DashboardAccounts, DashboardAccountHead, DashboardAccountBody, DashboardAccountFoot, DashboardFigure, DashboardLanes, DashboardReadingNote, DashboardFact, DashboardTable, DashboardStats, DashboardBurn,
  Separator,
  Text,
  ToolFold,
  ToolbarGap,
  buttonVariants,
} from '../../design'
import {
  BurnDown,
  ChartAxis,
  ChartCard,
  ChartFoot,
  ChartFrame,
  ChartHead,
  ChartHint,
  ChartKey,
  ChartKeys,
  ChartTitle,
  ChartTools,
  DayColumns,
  Delta,
  PaceBadge,
  SegmentMeter,
  SeriesDot,
  tintFor,
  tintsFor,
  type Tint,
} from '../../design'
import { Menu, MenuItem, MenuSeparator, Popover } from '../../design'

/**
 * Pieces shared by more than one Dashboard view: `Usage.tsx` (the shell) holds
 * the data loading and destination controls; `components/usage/*View.tsx` each mount a
 * subset of what is drawn here. Nothing on this page decides what is true —
 * that is `lib/usage.ts`, tested without a browser — this file only draws it,
 * and only the parts more than one view draws the same way.
 */

export const PIVOTS = [
  { value: 'runtime', label: 'By runtime' },
  { value: 'model', label: 'By model' },
  { value: 'project', label: 'By project' },
] as const

export type Pivot = (typeof PIVOTS)[number]['value']

/** How far back the money band looks — see `RANGES` at its use. */
export const RANGES = [
  { value: '7', label: '7d' },
  { value: '30', label: '30d' },
  { value: '90', label: '90d' },
] as const

export { DEFAULT_RANGE }

/** One agent's colour, resolved once over the whole roster — see `Usage.tsx`. */
export type TintOf = (runtime: string) => Tint

export const tintsForRoster = (runtimes: readonly RuntimeInfo[]): TintOf => {
  const ids = runtimes.map((info) => String(info.id))
  const tints = tintsFor(ids)
  const map = new Map<string, Tint>()
  const taken = new Set<Tint>()
  // Reserve every brand first, so an earlier duplicate cannot take a later
  // runtime's own colour. Only duplicates borrow from the roster palette.
  for (const info of runtimes) {
    const tint = runtimeTint(info)
    if (taken.has(tint)) continue
    map.set(String(info.id), tint)
    taken.add(tint)
  }
  for (const [index, id] of ids.entries()) {
    if (map.has(id)) continue
    const tint = tints.find((candidate) => !taken.has(candidate)) ?? tints[index] as Tint
    map.set(id, tint)
    taken.add(tint)
  }
  return (runtime: string): Tint => map.get(runtime) ?? tintFor(runtime)
}

// `reportNeedsAttention` lives in `lib/usage.ts` now — the one rule the
// Plans table's own status chip reads too (review of #1069, B2) — and is
// re-exported below so this file's own callers, and `shared.attention.test.tsx`,
// keep reading `./shared` for it.
export { reportNeedsAttention }

/** Every tracked agent that has never answered `runtime/account`, or answered "nobody" — see `readinessOf`. */
export interface SilentAgent {
  readonly info: RuntimeInfo
  readonly reason: string
}

export const silentAgentsOf = (
  tracked: readonly RuntimeInfo[],
  snapshot: {
    readonly activeRuntime: RuntimeId | null
    readonly health: unknown
    readonly accountsByRuntime: Readonly<Partial<Record<RuntimeId, AccountStatus>>>
    readonly usage: readonly UsageReport[]
  },
): readonly SilentAgent[] =>
  tracked
    .filter(
      (info) =>
        readinessOf({
          registered: true,
          health: info.id === snapshot.activeRuntime ? (snapshot.health as never) : null,
          account: snapshot.accountsByRuntime[info.id],
          accounts: info.capabilities.account,
          usage: snapshot.usage.filter((report) => report.runtime === info.id),
        }) === 'signin',
    )
    .map((info) => ({ info, reason: 'It reports its plan once an account is connected.' }))

/* --- one account ----------------------------------------------------------- */

/**
 * Where a plan card's state comes from — a report, not an account.
 *
 * The chip sits beside the account's name, so only an account-wide limit may
 * turn it: `view.blocked`, never `report.reached`, which also names a window
 * scoped to one model. Exported for `Usage.chip.test.tsx`, the way `noteGlyph`
 * is.
 */
export const stateOf = (report: UsageReport, view: ReportView): Readiness => {
  if (report.error) return 'broken'
  if (view.blocked) return 'limit'
  return 'ready'
}

/** One account with one agent: what it has left, and how we know. */
export const HistoricalReading = ({ history, now }: { history: NonNullable<UsageReport['historical']>; now: number }) => {
  const hostTime = useHostTime()
  const age = hostTime === undefined ? formatAge(history.fetchedAt, now) : hostTime && formatAge(history.fetchedAt, hostTime.lowerMs) === formatAge(history.fetchedAt, hostTime.upperMs) ? formatAge(history.fetchedAt, hostTime.lowerMs) : 'read time unverified'
  return <DashboardLanes>
    <Separator />
    <Text as="div" role="meta">Earlier saved reading · {new Date(history.fetchedAt).toLocaleString()} · {age} · account unverified</Text>
    {history.lanes.map(lane => (
      <Text key={lane.id} as="div" role="muted">{lane.label}{lane.windowMinutes !== null ? ` (${lane.windowMinutes} min)` : ''}: {lane.usageKnown === false || lane.placeholder ? 'usage unknown' : `${lane.usedPercent}% used`}{lane.resetsAt !== null ? ` · recorded reset ${new Date(lane.resetsAt).toLocaleString()}` : ''}</Text>
    ))}
    {history.credits && <Text as="div" role="muted">Earlier balance: {history.credits.unlimited ? 'unlimited' : history.credits.remaining === null ? 'unknown' : `${history.credits.remaining} ${history.credits.unit}`}</Text>}
  </DashboardLanes>
}

export const Card = ({
  accountState,
  report,
  info,
  preference,
  now,
  onRefresh,
  onStopTracking,
  shapeChip,
  moneyRow,
  contentInset,
  onDetails,
  allWindows = false,
}: {
  report: UsageReport
  accountState?: { accounts: readonly unknown[]; refusal?: unknown; unchecked?: boolean } | undefined
  contentInset?: 'row'
  onDetails?: () => void
  allWindows?: boolean
  info: RuntimeInfo | null
  preference?: AccountPrefs
  now: number
  onRefresh: () => void
  onStopTracking: () => void
  /**
   * The Plans table's own shape chip ("Windows"), drawn beside the plan chip
   * in the header — the frame every shape shares (`docs/usage-dashboard.md`,
   * "The screen › Plans"). Omitted on Overview's grid, which has no filter to
   * name a shape for.
   */
  shapeChip?: ReactNode
  /** The frame's Paid · Value · Value÷Paid row, when `moneyRowOf` has one. */
  moneyRow?: ReactNode
}) => {
  // Another sign-in's figures are drawn, under its name; the chip is still the
  // agent's own, read from the report itself, so a spent `agy` account can
  // never put "Limit" on an agent that may be running as somebody else — and
  // a failing `agy` cannot put "Unavailable" on it either: that failure is
  // `report.unverified.error`, drawn in the note, never `report.error`.
  const drawn = drawnReport(report)
  const borrowed = drawn !== report
  const hostTime = useHostTime()
  const usageNow = hostTime === undefined ? now : hostTime?.lowerMs ?? report.fetchedAt
  now = usageNow
  const standing = usageStandingOf(report, now)
  const deciding = onDetails && !preference?.pinLaneId && (standing.status === 'short' || standing.status === 'low') ? standing.lane : null
  const options = { maxLanes: allWindows ? Infinity : onDetails ? 0 : 3, preference: deciding ? { ...preference, pinLaneId: deciding.id } : preference }
  const view = hostTime === undefined ? describeReport(drawn, { now, ...options }) : describeHostReport(drawn, hostTime, options)
  const readLabel = hostTime === undefined ? dashboardReadLabel(drawn.fetchedAt, now, performance.timeOrigin)
    : drawn.fetchedAt <= 0 || view.age === 'read time unverified' ? 'Read time unverified' : `Read ${view.age}`
  const plan = report.planLabel ?? planLabel(report.plan)
  const spend = report.spend
  // A prepaid balance is something to say, so an agent that has one is not
  // "not metered" — it is an account with nothing to run out of.
  const balance = balanceOf(report.credits)
  // The agent's own standing, read from its own report: a borrowed sign-in's
  // figures are drawn, never judged as this agent's.
  // A tracked agent nothing has read stands as not reporting, the word the Plans table and the phone use for it.
  const silent = isSilentUsage(report)
  const signedIn = silent && !report.error && accountState?.accounts.length && !accountState.refusal && !accountState.unchecked
  const ownStanding = silent ? { ...standing, status: 'unknown' as const } : standing
  const own = borrowed ? usageStandingOf(drawn, now) : ownStanding
  const upperOwn = hostTime ? usageStandingOf(drawn, hostTime.upperMs) : own
  const upperStanding = hostTime ? usageStandingOf(report, hostTime.upperMs) : ownStanding
  const uncertainStanding = hostTime !== undefined && (view.stale || own.status !== upperOwn.status || ownStanding.status !== upperStanding.status)
  // When the balance decided (the source hit its credits), a healthy window's figure, meter and reset would
  // contradict the chip: the balance is the headline then, and the window stays a row below.
  const balanceDecides = balance !== null && own.lane === null && (own.status === 'out' || own.status === 'overdrawn')
  const hero = balanceDecides ? null : view.hero
  // A pin picks the headline; the standing is the account's own. When the standing is about another window, the
  // sentence names that window rather than borrowing the headline's reset, and says only what is urgent about it.
  const elsewhere = Boolean(hero) && own.lane !== null && own.lane.id !== hero?.id
  const lowerSaid = hero && !uncertainStanding ? standingSentence(own, usageNow) : null
  const upperSaid = hero && hostTime && !uncertainStanding ? standingSentence(upperOwn, hostTime.upperMs) : lowerSaid
  const said = lowerSaid === upperSaid ? lowerSaid : null
  const sentence = !elsewhere
    ? said
    : said && (own.status === 'short' || own.status === 'out')
      ? `${own.lane?.label} ${said.charAt(0).toLowerCase()}${said.slice(1)}`
      : own.status === 'low'
        // A Low chip beside "90% left" has to say which window is low, even one past the drawn rows.
        ? own.left !== null ? `${own.lane?.label} ${own.left}% left` : `${own.lane?.label} is low`
        : null
  const headlineReset = hero
    ? (elsewhere
        ? [view.all.length > 1 && hero.title, describeLaneReset(hero), sentence]
        : [view.all.length > 1 && hero.title, sentence ?? describeLaneReset(hero)]
      ).filter(Boolean).join(' · ')
    : null
  const agent = info?.presentation.name ?? 'Runtime'
  // A stale or failed reading says where it came from; a current one does not
  // need to, on every card — the page says how fresh it is, once.
  const speaks = view.stale || Boolean(report.error) || borrowed
  const label = useAccountLabel()
  const account = drawn.account ? label(drawn.runtime, drawn.account) : null

  // The headline. It is not a second number: it is whichever row of the table
  // below has least left, promoted — which is why the word beside it is only
  // ever "left", and which window it belongs to is said on the line under the
  // bar rather than smuggled into the figure.
  const money = spend?.windowCost != null ? formatMoney(spend.windowCost, spend.currency) : null
  // A read that never answered has nothing to draw: no figure, no fill. A refresh that failed after a good reading
  // keeps that reading — its figures, its standing, marked stale, with the read time in the foot (#2094).
  // (Another sign-in's cached figures are labelled as such in the note.)
  const unread = !borrowed && ownStanding.status === 'unknown'
  // The host marked a window as refilled since this reading: no figure is current, and the card says when it was read.
  const resetSince = !borrowed && report.stale === 'reset'
  const kept = !borrowed && keptReading(report)
  const figure = unread
    ? '—'
    : hero
    ? hero.remainingPercent === null
      ? '—'
      : `${hero.remainingPercent}%`
    : balance
      ? amount(Math.abs(balance.remaining), balance.unit)
      : (money ?? '—')
  const word = hero
    ? resetSince ? 'not current' : unread ? 'not reporting' : view.all.length === 1 ? `left · ${hero.title}` : 'left'
    : balance && !unread
      ? balance.remaining < 0 ? 'overdrawn' : 'left on the balance'
      : !borrowed && hasStopWithoutFigures(report)
        ? money ? `spent in ${spend?.windowDays ?? 0}d` : ''
        : unread || report.error
        ? 'not reporting'
        : money
          ? `spent in ${spend?.windowDays ?? 0}d`
          : 'not metered'
  // A silent agent's chip already says Not reporting: its one line says why, and is true whether it never reports
  // or usually does and did not this time.
  const note = silent
    ? { text: signedIn ? (info?.capabilities.metered ? 'Waiting for plan usage' : 'No quota provided by this runtime') : 'Nothing came back when it was last asked.' }
    : resetSince
      ? {
          text: report.error ? `${resetSinceReadLine(report.fetchedAt, now)}. Couldn't read usage: ${report.error.message}` : resetSinceReadLine(report.fetchedAt, now),
          tone: 'warn' as const,
        }
    : uncertainStanding && !drawn.error
      ? { text: 'Last known figures — it may have used more since', title: NOT_CURRENT_TITLE, tone: 'warn' as const }
    : borrowed && !drawn.error && view.blocked
      ? {
          text: `Everything is spent on the ${account ?? 'other sign-in'} — ${agent} may be signed in as another account`,
          tone: 'warn' as const,
        }
      : (() => {
          const lower = noteOf(drawn, view, balance, Boolean(spend), now)
          if (!hostTime) return lower
          const upper = noteOf(drawn, view, balance, Boolean(spend), hostTime.upperMs)
          return JSON.stringify(lower) === JSON.stringify(upper) ? lower : null
        })()

  return (
    <SurfaceCard
      as="article"
      contentInset={contentInset}
      variant={onDetails || contentInset === 'row' || hero || balance || money ? 'default' : 'muted'}
    >
      {/* The canonical card inset holds the recorded heading and its state. */}
      <DashboardAccountHead mark={info ? <RuntimeMark runtime={info} size={15} /> : undefined}
        name={agent} agent={account ?? undefined}
        states={<>{shapeChip}{plan && <Chip tone="neutral" label={plan} title={report.plan ?? undefined} />}<Chip tone={uncertainStanding || resetSince ? 'warning' : STANDING_TONE[ownStanding.status]} label={onDetails && unread && report.error?.needsSignIn ? UNAVAILABLE_LABEL : signedIn ? 'Signed in' : silent ? NOT_REPORTING_LABEL : uncertainStanding || resetSince ? NOT_CURRENT_LABEL : STANDING_LABEL[ownStanding.status]}
          title={onDetails && unread && report.error?.needsSignIn ? UNAVAILABLE_TITLE : signedIn ? 'Signed in' : silent ? NOT_REPORTING_TITLE : uncertainStanding || resetSince ? NOT_CURRENT_TITLE : STANDING_TITLE[ownStanding.status]} stale={kept} /></>} />

      {moneyRow}

      <DashboardAccountBody>
        {/* A silent agent has no figure: a dash and "not reporting" were its chip said again. */}
        {!silent && <DashboardLanes>
          {figure === '—' && contentInset === 'row' ? <Text role="muted">{word === 'not metered' ? 'Not metered' : 'Usage unavailable'}</Text> : <DashboardFigure>
            <Text role="figure" tone={unread ? 'neutral' : hero ? usageReadingTone(hero.tone) : balance || money ? undefined : 'neutral'}>{figure}</Text>
            <Text role="muted" truncate>{word}</Text>
          </DashboardFigure>}
        {/* No lane, no meter: an empty track under a balance or a month's spend
            reads as "nothing left", which is the opposite of what those cards
            are saying. */}
          {hero && (
            <>
              {onDetails ? <Progress value={hero.known && !unread ? hero.remainingPercent : null} measure="remaining"
                size="sm" label={false} aria-label={`${hero.title} — what is left`} /> : <SegmentMeter
                percent={hero.known && !unread ? (hero.remainingPercent ?? 0) : null}
                tone={paletteTone(hero.tone)}
                label={`${hero.title} — what is left`}
              />}
              {headlineReset && <Text as="div" role="meta">{headlineReset}</Text>}
            </>
          )}
        </DashboardLanes>}

        {/* The rows are the lanes the headline does not already say: the
            promoted lane repeated as the first row was one fact twice. */}
        {view.lanes.length > 0 && (
          <DashboardLanes>
            <Separator />
          {view.lanes.map((lane) => (
            // Extra credit says what it is on its own line, and its hover says what an empty one means: "0%" under
            // an account that is Ready read as a fault with no word why.
            <UsageMeterRow key={lane.id} name={lane.extra ? `${lane.title} · extra credit` : lane.title} percent={lane.remainingPercent} countdown={lane.resetCountdown} countdownTitle={lane.note ? `${lane.note}${lane.resetClock ? ` Resets ${lane.resetClock}.` : ''}` : lane.resetClock ? `resets ${lane.resetClock}` : undefined} tone={paletteTone(lane.tone)}
              note={lane.resetSinceRead ? RESET_SINCE_READ_LANE : undefined} />
          ))}
          {view.overflow > 0 && (
            <Text as="div" role="meta">
              +{view.overflow} more {view.overflow === 1 ? 'limit' : 'limits'} reported
            </Text>
          )}
          </DashboardLanes>
        )}

        {!onDetails && report.historical && <HistoricalReading history={report.historical} now={now} />}

        {note && !(contentInset === 'row' && 'title' in note && note.title === NOT_CURRENT_TITLE) && (
          <DashboardReadingNote glyph={noteGlyph(note.tone)} text={<Text role="muted" tone={note.tone ? paletteTone(note.tone) : 'neutral'} title={'title' in note ? note.title : undefined}>{note.text}</Text>} />
        )}
      </DashboardAccountBody>

      <DashboardAccountFoot source={speaks ? report.source.label : ''} stale={view.stale || kept}
        age={(hero || kept) && (speaks || onDetails) ? <Text role="meta" tone={view.stale || kept ? 'warning' : 'neutral'}>{readLabel}</Text> : undefined}
        actions={<>{onDetails && <Button variant="link" size="content-min" aria-label={`View plan details for ${account ?? agent}`} onClick={onDetails}>Details</Button>}<Popover
          label={<MoreIcon />}
          title={`What to do about ${agent}`}
          triggerClassName={buttonVariants({ variant: 'muted', size: 'icon-xs' })}
          align="right"
         icons="all">
          {(close) => (
            <Menu close={close}>
              <MenuItem
                icon={<RetryIcon size={14} />}
                label="Refresh this account"
                onSelect={onRefresh}
              />
              <MenuItem
                icon={<SignOutIcon size={14} />}
                label="Stop tracking"
                hint="Nothing is asked of it. What it already spent is still counted."
                onSelect={onStopTracking}
              />
            </Menu>
          )}
        </Popover></>} />
    </SurfaceCard>
  )
}

/**
 * One window's standing against the rate that would make it last.
 *
 * The tone is not the lane's. A lane at 8% left is amber whatever it is
 * doing, and repeating that here would put two amber things on one card
 * saying the same thing; what this badge judges is the *rate*, so it is
 * neutral until the burn is actually going to cost something — which is the
 * moment the projection crosses the floor before the reset does.
 */
export const LanePace = ({ lane, now }: { lane: LaneView; now: number }) => {
  const burn = lane.burn
  if (!burn || !burn.forecast) return null
  const tone = burn.status === 'spent' ? 'danger' : burn.runsOut ? 'warning' : 'neutral'
  // Said as a time, never as a rate: "over pace" read as good news on this
  // badge and as bad news in the burn-down's own words.
  const word =
    burn.status === 'spent'
      ? 'spent'
      : burn.runsOut
        ? `runs out ~${formatWhen(now + (burn.etaMs ?? 0), now)}`
        : 'lasts to reset'
  return (
    <PaceBadge
      status={burn.status}
      tone={tone}
      word={word}
      title={`${lane.title}: ${describeMargin(burn.margin)}.`}
    />
  )
}

/** A window's row once it has refilled since the reading: its old figure is gone, and the row says why. */
const RESET_SINCE_READ_LANE = 'Reset since it was read'

const describeMargin = (margin: number): string => {
  const points = Math.abs(Math.round(margin))
  if (points === 0) return 'exactly on the sustainable rate'
  return margin > 0
    ? `${points}% more left than an even burn would have`
    : `${points}% less left than an even burn would have`
}

/* --- will it last -------------------------------------------------------- */

/**
 * The burn-down band: what is left against what an even burn would have left.
 *
 * Only when a view is scoped to one account — see `PlansView`, the one place
 * this mounts. Three of these across "All accounts" would be a wall of charts
 * answering a question nobody asked yet; scoping to an account *is* the
 * question "tell me more about this one", and this is the more.
 *
 * The lanes are the account's own, capped at three: past three the small
 * multiple stops being comparable and starts being a list.
 */
export const Runway = ({
  reports,
  now,
  accountsByRuntime,
  accountPrefs,
}: {
  reports: readonly UsageReport[]
  now: number
  accountsByRuntime: Readonly<Partial<Record<RuntimeId, AccountStatus>>>
  accountPrefs: AccountPrefsMap
}) => {
  const label = useAccountLabel()
  const hostTime = useHostTime()
  const many = reports.length > 1
  const cards = reports.flatMap((report) => {
    const options = { maxLanes: 8, preference: prefsForUsage(report.runtime, report.account, accountsByRuntime, accountPrefs) }
    const view = hostTime === undefined ? describeReport(report, { now, ...options }) : describeHostReport(report, hostTime, options)
    return view.all
      .filter((lane) => lane.burn !== null)
      .slice(0, many ? 2 : 3)
      .map((lane) => ({ lane, account: many && report.account ? label(report.runtime, report.account) : null, report }))
  })
  if (cards.length === 0) return null
  return (
    <Section level="heading" title="Will it last" description="What is left against an even burn to the reset. Above the dashed line is headroom; below it is borrowing from the rest of the window.">
      <DashboardAccounts accounts={cards.map(({ lane, account, report }) => (
          <BurnCard
            key={`${report.runtime}:${report.account ?? ''}:${lane.id}`}
            lane={lane}
            account={account}
            now={hostTime?.lowerMs ?? now}
          />
        ))} />
    </Section>
  )
}

const BurnCard = ({
  lane,
  account,
  now,
}: {
  lane: LaneView
  /** Whose window this is, when the agent has more than one account. */
  account: string | null
  now: number
}) => {
  const burn = lane.burn
  if (!burn) return null
  const tone = paletteTone(lane.tone)
  const untilReset = burn.resetsAt - now
  return (
    <ChartFrame surface="plain">
      <ChartCard>
        <ChartHead>
          <>
            <ChartTitle>{lane.title}</ChartTitle>
            <ChartHint>
              {windowLength(burn.windowMs)} window
              {account ? ` · ${account}` : ''}
            </ChartHint>
          </>
          <ChartTools>
            <LanePace lane={lane} now={now} />
          </ChartTools>
        </ChartHead>

        <DashboardBurn readings={<>
            <DashboardFigure>
              <Text role="figure">{Math.round(burn.left)}%</Text>
              <Text role="muted">left</Text>
            </DashboardFigure>
            <StatLine label="Resets in" value={formatCountdown(untilReset) ?? 'any moment'} />
            {/* "after reset" rather than a blank: the row is the answer to
                "will this run dry", and a row that disappears when the answer
                is no makes the reader check whether it failed to load. Past
                tense once it has: "Runs out in — budget spent" was a label
                and a value in two different tenses, and it wrapped. */}
            <StatLine
              label={burn.status === 'spent' ? 'Ran out' : burn.runsOut ? 'Runs out in' : 'Runs out'}
              value={
                burn.status === 'spent'
                  ? 'already'
                  : burn.runsOut
                    ? `~${formatCountdown(burn.etaMs ?? 0) ?? 'moments'}`
                    : 'after reset'
              }
              danger={burn.runsOut}
            />
          </>} plot={<>
            <BurnDown
              elapsed={burn.elapsed}
              left={burn.left}
              projectedAt={burn.projectedAt}
              projectedLeft={burn.projectedLeft}
              forecast={burn.forecast}
              tone={tone}
              label={`${lane.title}: ${Math.round(burn.left)}% left with ${Math.round(
                (1 - burn.elapsed) * 100,
              )}% of the window to go`}
            />
            <ChartAxis
              start={burnAxisLabel(burn.startsAt, burn.windowMs)}
              end={burnAxisLabel(burn.resetsAt, burn.windowMs)}
              now={burn.elapsed}
            />
          </>} />
      </ChartCard>
    </ChartFrame>
  )
}

const StatLine = ({
  label,
  value,
  danger,
}: {
  label: string
  value: string
  danger?: boolean
}) => (
  <DashboardFact label={label} value={<Text role="row" tone={danger ? 'danger' : 'neutral'} numeric>{value}</Text>} />
)

/**
 * The axis reads in whatever unit the window is measured in.
 *
 * A five-hour session wants clock times; anything a day or longer wants a
 * date. Weekdays were tried and are the one option that cannot work: a
 * seven-day window begins and ends on the same weekday, so both ends of the
 * axis read "Wed" — true, and no help at all in placing yourself on it.
 */
const burnAxisLabel = (at: number, windowMs: number): string =>
  new Date(at).toLocaleString(
    undefined,
    windowMs >= 86_400_000
      ? { month: 'short', day: 'numeric' }
      : { hour: 'numeric', minute: '2-digit' },
  )

/** "5-hour", "7-day" — the length in the unit a person would say it in. */
const windowLength = (ms: number): string => {
  const hours = Math.round(ms / 3_600_000)
  if (hours < 24) return `${hours}-hour`
  const days = Math.round(ms / 86_400_000)
  return `${days}-day`
}

// `balanceOf` and its `Balance` type live in `lib/usage.ts` now, the one
// reading every surface shares (review of #1069, B2) — re-exported below so
// `Usage.tsx`'s own re-export, and `Usage.balance.test.tsx`, keep working.
export { balanceOf, type Balance }

/** A balance in whatever unit the vendor keeps it in. */
const amount = (value: number, unit: string): string =>
  unit === 'USD' ? (formatMoney(value) ?? '—') : `${value.toLocaleString()} ${unit}`

/**
 * The glyph a note wears.
 *
 * The tone, not merely the presence of one. Every toned note used to draw a
 * warning triangle — including the pace line's good news, so three cards read
 * "lasts to reset" under a ⚠, beneath a heading saying "Nothing is close to a
 * limit". A warning that also means "you are fine" stops meaning anything.
 */
export const noteGlyph = (tone: Tone | undefined): ReactNode =>
  tone === undefined ? (
    <InfoIcon size={13} />
  ) : tone === 'good' ? (
    <CheckIcon size={13} />
  ) : (
    <AlertIcon size={13} />
  )

export const noteOf = (
  report: UsageReport,
  view: ReportView,
  balance: Balance | null,
  hasSpend: boolean,
  now: number,
): { text: string; tone?: Tone } | null => {
  // A refresh that failed after a good reading: the figures above are that reading, and the foot says how old.
  if (report.error && keptReading(report)) return { text: `Couldn't read usage: ${report.error.message}`, tone: 'warn' }
  if (report.error) return { text: report.error.message, tone: 'bad' }
  const standing = usageStandingOf(report, now)
  // The balance decides when there is no plan lane, or when the source says the credits are what it hit.
  const onBalance = !view.hero || (report.reached === 'credits' && !view.reachedLane)
  if (standing.status === 'overdrawn' || (onBalance && balance && balance.remaining < 0)) {
    return { text: 'New turns will fail until it is topped up', tone: 'bad' }
  }
  if (view.blocked) {
    if (hasStopWithoutFigures(report) && standing.backAt === null) return { text: 'The agent reported a limit was reached', tone: 'bad' }
    // A prepaid balance does not come back on its own; a window does.
    return onBalance && balance && balance.remaining <= 0
      ? { text: 'The balance is spent — new turns will fail until it is topped up', tone: 'bad' }
      : { text: 'Reached — new turns will fail until it resets', tone: 'bad' }
  }
  const gated = view.all.find((lane) => lane.gatedUntil !== null)
  if (gated) {
    return {
      text: `${gated.title} is held behind a spent window${gated.gatedFor ? ` for ${gated.gatedFor}` : ''}.`,
      tone: 'warn',
    }
  }
  // One model is out, not the account. Saying "new turns will fail" here would
  // send someone to another agent they do not need. The standing reads every
  // lane, so a spent model past the card's last drawn row is still said.
  const scopedLane = view.reachedLane?.scope ? null : standing.scopedOut
  const scopedOut = view.reachedLane?.scope ? view.reachedLane : scopedLane ? describeLane(scopedLane, now, report.lanes) : null
  if (scopedOut?.scope) {
    const back = scopedOut.resetClock ? ` until ${scopedOut.resetClock}` : ''
    return { text: `${scopedOut.scope} is out${back} — other models still work`, tone: 'warn' }
  }
  // A balance beside a plan lane, not instead of it: the headline percentage is
  // the plan's included usage, and a pay-as-you-go balance is a second pot.
  if (view.hero && balance) {
    const used = balance.used === null ? '' : `, ${amount(balance.used, balance.unit)} used`
    return { text: `${amount(balance.remaining, balance.unit)} left on top of the plan${used}` }
  }
  // The badge in the header carries the standing now, so this line is only
  // worth its height when there is a *consequence* the badge cannot state.
  // "−33% over pace" beside "33% ahead of pace · runs out in 12h" was one
  // fact in two vocabularies on one card, and the reader has to check whether
  // they are the same number before deciding they can ignore one of them.
  // A pace that will not last is said under the bar, as a time
  // ("Runs out ~2:47 PM, before its 4:43 PM reset") — `standingSentence`.
  if (!view.hero && !balance) {
    // A named plan is a subscription with windows, even when none was read:
    // "nothing to run out of" would tell its holder they cannot run out (#2411).
    if (report.planLabel || report.plan) {
      return { text: hasSpend ? 'Plan windows not reported yet. What it cost is below.' : 'Plan windows not reported yet.' }
    }
    return {
      text: report.billing?.kinds.includes('metered') && !report.billing.budget
        ? 'Pay as you go · No plan allowance'
        : hasSpend ? 'No plan quota reported. Cost is shown below.' : 'This runtime reports no plan usage here.',
    }
  }
  return null
}

/* --- what it cost -------------------------------------------------------- */

/**
 * The money band: what the window cost, its shape, and what the figure is
 * worth.
 */
const MODE_OPTIONS = [
  { value: 'bars', label: 'Bars' },
  { value: 'line', label: 'Line' },
] as const

/** Whose usage the history figures count: every agent's on this Mac, not only this app's. */
const HISTORY_SCOPE_WORDS = 'all agent use on this Mac'

/** What each of `Spend`'s three plottable quantities is called and drawn as. */
const METRIC_WORDS: Record<ChartMetric, { readonly title: string; readonly empty: string; readonly noun: string }> = {
  cost: { title: 'What it cost', empty: 'Nothing spent', noun: 'Spend' },
  turns: { title: 'Turns per day', empty: 'No turns yet', noun: 'Turns' },
  tokens: { title: 'Tokens per day', empty: 'No tokens yet', noun: 'Tokens' },
}

const MEASURES = [
  { value: 'tokens', label: 'Tokens' },
  { value: 'cost', label: 'Cost' },
  { value: 'turns', label: 'Turns' },
] as const


export const Spend = ({
  ledger,
  wideLedger,
  byId,
  tintOf,
  scan,
  now,
  range,
  mode,
  onModeChange,
  onScan,
  rangeControl,
  onRangeChange,
  detailFacts,
  metric = 'cost',
  onMetricChange,
  aggregate = false,
  showFooter = true,
}: {
  ledger: LedgerReport | null
  /** Twice `range`'s worth of the same window, for the previous period and its ghost line. */
  wideLedger: LedgerReport | null
  byId: ReadonlyMap<RuntimeId, RuntimeInfo>
  /** The roster's colours, resolved once — see `tintsForRoster`. */
  tintOf: TintOf
  scan: { running: boolean; filesDone: number; filesTotal: number } | null
  now: number
  range: number
  mode: 'bars' | 'line'
  onModeChange: (mode: 'bars' | 'line') => void
  onScan: () => void
  /** How far back to look. It belongs to this band: it changes nothing above it. */
  rangeControl?: ReactNode
  onRangeChange?: (range: number) => void
  detailFacts?: ReactNode
  metric?: ChartMetric
  onMetricChange?: (metric: ChartMetric) => void
  /** A neutral total for the Dashboard. Other chart callers keep their existing series. */
  aggregate?: boolean
  /** The interactive website omits scan accounting; the app keeps it. */
  showFooter?: boolean
}) => {
  const [showDaily, setShowDaily] = useState(false)
  // The figure, its days and its change are the Overview strip's own: one computation, one answer.
  const measure = useMemo(() => windowMeasure(ledger, wideLedger, now, range, metric), [ledger, wideLedger, now, range, metric])
  const { series, previous } = measure
  const currency = ledger?.currency ?? 'USD'
  const money = (value: number): string => formatMoney(value, currency) ?? '—'
  const words = METRIC_WORDS[metric]
  const unavailableLabel = metric === 'cost' ? 'Cost unavailable' : 'Turns unavailable'
  const notReportedLabel = metric === 'cost' ? 'Cost not reported' : 'Tokens not reported'
  const accounting = metric === 'turns' ? undefined : ledger?.accounting
  const compare = comparableReports(ledger, wideLedger, metric)
  const completeCurrent = measure.complete
  const format = metric === 'cost' ? money : metric === 'tokens' ? formatTokens : (value: number) => Math.round(value).toLocaleString()

  // A window that mixes a turn-known runtime with one that is not has no
  // honest sum at all (`LedgerReport.totals.turns` is `undefined` in exactly
  // that case) — the headline reads "—", the same word every other unknown
  // figure on this page uses, rather than a number that is quietly only
  // part of the truth.
  const turnsPartial = metric === 'turns' && ledger !== null && ledger.totals?.turns === undefined
  // A first read in progress: the empty store is not "no usage", it is not read yet.
  // Once it has counted something, its figures show as they grow, labelled
  // as still counting: `reading` is then only the read that has nothing yet.
  const counting = ledgerCountedSoFar(ledger, scan)
  const reading = ledgerStillReading(ledger, scan) && !counting
  const noRecordedUsage = ledger !== null && ledger.daily.length === 0 && (ledger.totalTokens ?? 0) === 0
  const hasTotal = ledger !== null && !turnsPartial && !reading
    && (metric !== 'cost' || ledger.totalCost !== null)
    && (metric !== 'tokens' || (ledger.totalTokens !== null && !noRecordedUsage))
  // A sum of the transcripts read so far is not the window's total, so it
  // says so: "$168 so far", growing as the read goes on, never bare.
  const headline = hasTotal && measure.total !== null ? counting ? `${format(measure.total)} so far` : format(measure.total) : counting ? 'Counting…' : '—'

  const showComparison = compare && (!detailFacts || completeCurrent)
  const ghost = useMemo(
    () => showComparison ? alignGhost(series.days.length, previous.daily) : undefined,
    [showComparison, series.days.length, previous.daily],
  )
  const ceiling = useMemo(() => {
    const previousPeak = showComparison ? previous.daily.reduce((high, day) => Math.max(high, day.total), 0) : 0
    return axisTicksFor(Math.max(series.peak, previousPeak))
  }, [showComparison, series.peak, previous.daily])

  const periods = useMemo(
    () => periodTotals(series, [1, 7, 30].filter((span) => span < series.days.length)),
    [series],
  )

  const turnsKnownSet = useMemo(() => new Set(ledger?.coverage?.turnsKnownFor ?? []), [ledger])
  const runtimes = useMemo(
    () =>
      series.keys.map((runtime) => ({
        key: String(runtime),
        runtime,
        label: byId.get(runtime)?.presentation.name ?? String(runtime),
        tint: tintOf(String(runtime)),
      })),
    [series.keys, byId, tintOf],
  )
  // The legend explains a series' colour; a turns-unknown runtime draws no
  // segment on a turns chart (`stackDailyMetric` zeroes its contribution), so
  // naming it in the legend would explain a colour that is not on the chart.
  const legendRuntimes = useMemo(
    () => (metric === 'turns' ? runtimes.filter((entry) => turnsKnownSet.has(entry.runtime)) : runtimes),
    [runtimes, metric, turnsKnownSet],
  )

  const buckets = useMemo(
    () =>
      series.days.map((day) => ({
        label: dayLabelWithYear(day.day),
        total: day.total,
        parts: day.parts,
        unknown: day.unknown,
        unknownLabel: day.unknownReason === 'not-reported' ? notReportedLabel : day.unknownReason === 'metric-unavailable' ? unavailableLabel : undefined,
        qualifier: day.partial && !day.unknown ? 'Known subtotal' : undefined,
      })),
    [series.days, unavailableLabel, notReportedLabel],
  )
  const todayIndex = buckets.length - 1
  const metricCoverage = metric === 'cost' ? 'known cost' : metric === 'tokens' ? 'reported tokens' : 'turn counts'
  const showPlot = !reading && (series.peak > 0 || (compare && previous.total > 0)
    || (aggregate && series.days.some(day => !day.unknown)))
  const emptyTitle = () => {
    if (scan?.running) return 'Reading transcripts'
    if (!ledger) return 'Reading usage history'
    if (noRecordedUsage && (aggregate || metric === 'cost')) return 'No usage recorded in this window'
    if (accounting === 'unreported') return `${notReportedLabel} in this window`
    if (metric === 'cost') return 'No priced usage in this window'
    if (metric === 'turns' && series.days.some(day => day.unknownReason === 'metric-unavailable')) return 'Turn counts unavailable in this window'
    return `${words.empty} in this window`
  }

  const periodFigures = <DashboardStats facts={periods.map(period => {
    const days = series.days.slice(-period.days)
    const unreported = days.some(day => day.unknownReason === 'not-reported')
    const metricUnavailable = days.some(day => day.unknownReason === 'metric-unavailable')
    const partial = days.some(day => day.partial)
    if (period.unknown && unreported) return { id: String(period.days), label: period.label, value: '—', caption: notReportedLabel }
    if (counting) return { id: String(period.days), label: period.label, value: period.unknown ? '—' : format(period.cost), qualifier: period.unknown ? undefined : 'so far', caption: 'Still counting' }
    return {
      id: String(period.days), label: period.label, value: period.unknown ? '—' : format(period.cost),
      caption: period.unknown
        ? metricUnavailable ? unavailableLabel : 'No record yet'
        : period.daysRead < period.days
          ? `${period.daysRead} of ${period.days} ${period.days === 1 ? 'day' : 'days'} with ${metricUnavailable || unreported ? metricCoverage : 'history'}`
          : partial ? 'Known subtotal' : undefined,
      qualifier: !period.unknown && period.daysRead === period.days ? 'so far' : undefined,
    }
  })} />
  const readTools = <>
    {showFooter && <ChartFoot>
      <Text role="meta">{noRecordedUsage || (detailFacts && metric === 'tokens') ? null : coverageSentence(ledger, metric)}</Text>
      {onMetricChange && buckets.length > 0 && !noRecordedUsage &&
        <Button size="sm" variant="ghost" aria-expanded={showDaily} onClick={() => setShowDaily(!showDaily)}>Daily values</Button>}
      <ToolbarGap />
      <Button size="sm" variant="ghost" disabled={scan?.running} onClick={onScan}>
        {scan?.running ? `Scanning ${scan.filesDone}/${scan.filesTotal}` : 'Rescan'}
      </Button>
    </ChartFoot>}
    {onMetricChange && showDaily && !noRecordedUsage && buckets.length > 0 && <ChartCard>
      <Table density="compact" aria-label="Daily values">
        <TableHeader><TableRow><TableHead>Date</TableHead><TableHead numeric>{`${metric === 'cost' ? 'Known cost' : words.noun}${counting ? ' so far' : ''}`}</TableHead></TableRow></TableHeader>
        <TableBody>{buckets.map(day => <TableRow key={day.label}>
          <TableCell>{day.label}</TableCell>
          <TableCell numeric>{day.unknown ? day.unknownLabel ?? 'No record yet' : reportedCount(
            metric === 'cost' ? money(day.total) : day.total.toLocaleString(), day.qualifier ? 'partial' : undefined,
          )}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    </ChartCard>}
  </>
  const modeChoice = { id: 'mode', label: 'Bars or line', value: mode, items: MODE_OPTIONS, change: (next: string) => onModeChange(next as 'bars' | 'line') }

  return (
    <Section level="heading" title={onMetricChange ? 'Usage by day' : words.title} action={<PageOptions choices={[
      ...(onMetricChange ? [{ id: 'metric', label: 'Measure', value: metric, items: MEASURES, change: (next: string) => onMetricChange(next as ChartMetric) }] : []),
      ...(onRangeChange ? [{ id: 'range', label: 'How far back', value: String(range), items: RANGES, change: (days: string) => onRangeChange(Number(days)) }] : []),
      ...(!detailFacts ? [modeChoice] : []),
    ]}>{rangeControl}</PageOptions>}>
      <ChartFrame surface="plain">
        <ChartCard>
          <ChartHead>
            <div>
              <ChartTitle figure>{headline}</ChartTitle>
              {counting && countingProgress(scan) && <ChartHint>{countingProgress(scan)}</ChartHint>}
              {ledger && !reading && !counting && <ChartHint>{[accounting === 'partial' && hasTotal && 'Known subtotal',
                coverageLabel(metric === 'turns' ? { coverage: ledger.coverage } : ledger)].filter(Boolean).join(' · ')}</ChartHint>}
              {/* The figures are every agent's history on this Mac, not only what ran in this app; a reader who
                  missed the page's explanation took them for this app's own spend (blind test round 24). */}
              <ChartHint>
                {(!detailFacts || (metric === 'cost' && ledger && ledger.provenance !== 'unknown'))
                  ? metric === 'cost' && ledger && ledger.provenance !== 'unknown'
                    ? `Last ${ledger?.days ?? range} days of ${HISTORY_SCOPE_WORDS} — ${spendHint(ledger?.provenance)}`
                    : `Last ${ledger?.days ?? range} days of ${HISTORY_SCOPE_WORDS}`
                  : `${HISTORY_SCOPE_WORDS.charAt(0).toUpperCase()}${HISTORY_SCOPE_WORDS.slice(1)}`}
              </ChartHint>
            </div>
            {!counting && measure.change !== null && (
              <Delta
                value={Math.round(measure.change)}
                better="down"
                caption={`vs the ${range} days before`}
                tone={metric === 'cost' ? undefined : 'neutral'}
              />
            )}
          </ChartHead>
          {!detailFacts && !reading && periodFigures}
        </ChartCard>

        {showPlot ? (
          <ChartCard>
            <>
              <DayColumns
                buckets={buckets}
                aggregate={aggregate}
                series={runtimes}
                format={format}
                label={`${words.noun} per day for the last ${series.days.length} days`}
                emptyLabel={words.empty}
                mode={mode}
                ghost={ghost}
                today={todayIndex}
                axisTicks={ceiling[2] > 0 ? ceiling : undefined}
                previousLabel="Previous"
              />
              <ChartAxis
                start={dayLabel(series.days[0]?.day ?? now)}
                end={dayLabel(series.days[series.days.length - 1]?.day ?? now)}
              />
              {aggregate && buckets.some(day => day.unknown) && <ChartHint>Hatched dates have no available reading.</ChartHint>}
              {!aggregate && mode === 'bars' && legendRuntimes.length > 1 && (
                <ChartKeys>
                  {legendRuntimes.map((entry) => (
                    <ChartKey key={entry.key} tint={entry.tint} label={entry.label} />
                  ))}
                </ChartKeys>
              )}
            </>
          </ChartCard>
        ) : (
          <ChartCard>
            <EmptyState
              tight
              title={emptyTitle()}
              description={scan?.running ? `${scan.filesDone} of ${scan.filesTotal} files` : undefined}
            />
          </ChartCard>
        )}

        {detailFacts ? <ToolFold label="Usage details" inset="frame">
          <PageStack spacing="compact">
            <ChartCard>{detailFacts}</ChartCard>
            <ChartCard>{periodFigures}</ChartCard>
            <ChartCard><PageOptions choices={[modeChoice]} /></ChartCard>
            {readTools}
          </PageStack>
        </ToolFold> : readTools}
      </ChartFrame>
    </Section>
  )
}

/**
 * The chart foot's own sentence — worded for whichever metric is on screen,
 * because "Metered and list-price · 44 of 30,096 calls carry no public
 * price" is a claim about cost, and sitting it under a turns or tokens chart
 * qualifies a number the chart is not drawing. Scan coverage belongs once
 * beside the headline; the footer adds only the metric’s other accounting facts.
 */
const coverageSentence = (ledger: LedgerReport | null, metric: ChartMetric): string => {
  if (!ledger) return ''
  const tokens = ledger.totalTokens === null ? '' : reportedCount(`${formatTokens(ledger.totalTokens)} tokens`, ledger.accounting)
  if (metric === 'tokens') return tokens
  if (metric === 'turns') {
    // A runtime-pivot row and a multi-agent project row both have a null
    // runtime. Daily entries preserve the actual contributors across pivots.
    const runtimes = ledger.daily.length ? ledger.daily.map(day => day.runtime) : ledgerRuntimeIds(ledger)
    const coverage = agentCoverage(ledger.coverage, runtimes)
    const parts: string[] = [`turns known for ${coverage.known} of ${coverage.total} runtimes`]
    return parts.join(' · ')
  }
  const parts: string[] = [provenanceLabel(ledger)]
  if (tokens) parts.push(tokens)
  const { priced, unpriced } = ledger.coverage
  if (unpriced > 0) {
    parts.push(
      `${unpriced.toLocaleString()} of ${(priced + unpriced).toLocaleString()} calls carry no public price`,
    )
  }
  return parts.join(' · ')
}

/* --- where it went ------------------------------------------------------- */

const RANKED_LIMIT = 6

export const rankedChange = (current: number | null, previous: number | null): number | null => {
  if (current === null || previous === null || previous === 0) return null
  return ((current - previous) / previous) * 100
}

export const Ranked = ({
  ledger,
  wideLedger,
  pivot,
  range,
  now,
  byId,
  tintOf,
  compact,
  metric,
  reading = false,
  counting = false,
}: {
  ledger: LedgerReport | null
  wideLedger: LedgerReport | null
  /** A first read in progress: an empty window is not read yet, not quiet. */
  reading?: boolean
  /** A first read that has counted some transcripts: the amounts are sums so far, and the table says so. */
  counting?: boolean
  pivot: Pivot
  range: number
  now: number
  byId: ReadonlyMap<RuntimeId, RuntimeInfo>
  tintOf: TintOf
  /** The bento's one-third column: mark, name and share only — a full row of
      six columns has no room to shrink into, and a name column squeezed to
      nothing is worse than three the reader can actually read. */
  compact?: boolean
  metric?: ChartMetric
}) => {
  const measure = metric ?? 'cost'
  const previous = useMemo(() => {
    if (pivot !== 'runtime' || !ledger || !comparableReports(ledger, wideLedger, measure)) return null
    if (ledger.coverage.daysCovered < range) return null
    return previousByRuntime(spendSeries(wideLedger, now, measure), range)
  }, [ledger, wideLedger, measure, pivot, range, now])

  if (!ledger || ledger.rows.length === 0) {
    return <EmptyState tight title={reading ? 'Reading transcripts' : ledger ? 'Nothing recorded in this window' : 'Reading usage history'} />
  }
  const measured = (row: LedgerRow): number | null => {
    if (measure === 'cost' && row.hasUnpriced && row.cost === 0) return null
    return row[measure] ?? null
  }
  const ordered = [...ledger.rows].sort((left, right) => (measured(right) ?? -1) - (measured(left) ?? -1))
  const { shown, other } = foldOther(ordered, RANKED_LIMIT)
  const tail = ordered.slice(shown.length)
  // A folded turn count is known only if every contributing row has one.
  const rows = other ? [...shown, {
    ...other,
    turns: tail.every(row => row.turns !== undefined) ? tail.reduce((sum, row) => sum + (row.turns ?? 0), 0) : undefined,
    requests: (other.accounting === 'partial' ? tail.some(row => row.requests !== undefined) : tail.every(row => row.requests !== undefined))
      ? tail.reduce((sum, row) => sum + (row.requests ?? 0), 0) : undefined,
  }] : shown
  const total = ordered.reduce((sum, row) => sum + (measured(row) ?? 0), 0)
  // Share uses the same known subtotal as its denominator, even when the
  // folded group has no complete turn count to display in its own column.
  const knownTail = tail.map(measured).filter((value): value is number => value !== null)
  const tailValue = knownTail.length ? knownTail.reduce((sum, value) => sum + value, 0) : null
  const unpriced = ledger.rows.filter(row => row.hasUnpriced).length
  const hasKnownCost = (row: LedgerRow) => row.cost !== null && !(row.hasUnpriced && row.cost === 0)
  const showCost = !metric || ordered.some(hasKnownCost)
  // The Known cost column says what kind of money it is, in the words Activity's day line uses: a column of
  // dollars under a tokens chart read as a bill when it was priced from the tokens (UX round 12-15).
  const basis = showCost ? costBasisWords(ledger.provenance) : null
  const costNote = !metric ? null
    : !showCost ? (unpriced > 0 ? 'No known cost for these groups.' : null)
    : basis ? `Known cost: ${basis}.${unpriced > 0 ? ' It excludes requests with unavailable pricing.' : ''}`
    : unpriced > 0 ? 'Known cost excludes requests with unavailable pricing.' : null
  const shareTitle = !metric ? 'Share' : metric === 'cost' ? 'Known cost share' : metric === 'turns' ? 'Known turns share' : 'Token share'
  const showChange = !compact && pivot === 'runtime' && (!metric || previous?.complete)
  const showCount = !compact && metric && (metric === 'turns' || rows.some(row => row.requests !== undefined || row.accounting === 'unreported'))
  const nameOf = (row: LedgerRow): string =>
    row.key === OTHER_KEY
      ? row.label
      : pivot === 'runtime'
        ? (byId.get(row.key as RuntimeId)?.presentation.name ?? row.label)
        : row.label
  const tints = tintsFor(rows.map((row) => row.key))
  const tintAt = (index: number, row: LedgerRow): Tint =>
    row.key !== OTHER_KEY && pivot === 'runtime' ? tintOf(row.key) : (tints[index] as Tint)

  return (
    <>
      {!metric && <SegmentMeter
        label="Where it went, by share"
        parts={rows
          .map((row, index) => ({ key: row.key, tint: tintAt(index, row), value: row.cost ?? 0 }))
          .filter((part) => part.value > 0)}
      />}

      <DashboardTable kind="ranked" compact={compact}>
        <TableHeader><TableRow>
          <TableHead>{!metric ? 'Name' : pivot === 'runtime' ? 'Agent' : pivot === 'model' ? 'Model' : 'Project'}</TableHead>
          {showChange && <TableHead numeric>Change</TableHead>}
          <TableHead numeric>{shareTitle}</TableHead>
          {!compact && <><TableHead numeric>Tokens</TableHead>
            {showCount && <TableHead numeric>{metric === 'turns' ? 'Turns' : 'Requests'}</TableHead>}
            {showCost && <TableHead numeric>{`${metric ? 'Known cost' : 'Cost'}${counting ? ' so far' : ''}`}</TableHead>}</>}
        </TableRow></TableHeader>
        <TableBody>{rows.map((row, index) => {
          const info = (row.runtime ? byId.get(row.runtime) : null) ?? byId.get(row.key as RuntimeId) ?? fallbackInfo(row.key)
          const label = nameOf(row)
          const share = shareOf(row.key === OTHER_KEY ? tailValue : measured(row), total)
          const count = metric === 'turns' ? row.turns : row.requests
          const change = row.key === OTHER_KEY ? null : rankedChange(measured(row), previous?.complete ? (previous.totals.get(row.key as RuntimeId) ?? null) : null)
          // A runtime breakdown totals all its accounts, so its face has no account initial.
          return <TableRow key={row.key}>
            <TableCell lead={pivot === 'runtime' && row.key !== OTHER_KEY ? <IconTile shape="face" size={compact ? 'sm' : 'default'} tint={tintAt(index, row)}><RuntimeMark runtime={info} /></IconTile> : <SeriesDot tint={tintAt(index, row)} />}>
              <Text role="subject" truncate title={label}>{label}</Text>
            </TableCell>
            {showChange && <TableCell numeric>{change === null ? <Text role="meta">—</Text> : <Delta value={Math.round(change)} better="down" tone={measure === 'cost' ? undefined : 'neutral'} />}</TableCell>}
            <TableCell numeric><Text role="muted" numeric>{share === null ? '—' : share > 0 && share < 1 ? '<1%' : `${Math.round(share)}%`}</Text></TableCell>
            {!compact && <>
              <TableCell numeric><Text role="muted" numeric>{reportedCount(row.tokens === null ? undefined : formatTokens(row.tokens), row.accounting)}</Text></TableCell>
              {showCount && <TableCell numeric><Text role="muted" numeric>{reportedCount(count?.toLocaleString(), metric === 'turns' ? undefined : row.accounting)}</Text></TableCell>}
              {showCost && <TableCell numeric><Text role="value" numeric>{hasKnownCost(row) ? formatMoney(row.cost, ledger.currency) : '—'}</Text></TableCell>}
            </>}
          </TableRow>
        })}</TableBody>
      </DashboardTable>
      {counting && <Text as="div" role="meta">Still counting: these grow until every transcript is read.</Text>}
      {(!metric || costNote) && <Text as="div" role="meta">{metric ? costNote : pricedNote(unpriced, ledger.provenance)}</Text>}
    </>
  )
}

const fallbackInfo = (id: string): { id: string; presentation: { name: string } } => ({
  id,
  presentation: { name: id },
})

/** The "N agents don't report usage" callout, drawn wherever a view needs one — Plans, in full, and Overview, as one line. */
export const AsleepAlert = ({
  silent,
  onSignIn,
}: {
  silent: SilentAgent
  onSignIn?: (runtime: RuntimeId) => void
}) => (
  <Alert tone="neutral">
    <SignInIcon size={18} />
    <AlertContent>
      <AlertTitle>{silent.info.presentation.name} has nothing to report</AlertTitle>
      <AlertDescription>
        {silent.reason} Until then this screen is missing its share.
      </AlertDescription>
    </AlertContent>
    {onSignIn && (
      <Button variant="default" onClick={() => onSignIn(silent.info.id)}>
        Sign in to {silent.info.presentation.name}
      </Button>
    )}
  </Alert>
)

export type { Tone }

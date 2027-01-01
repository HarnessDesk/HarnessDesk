import { useCallback, useEffect, useMemo, useState } from 'react'

import type { MainPageInput } from '../app/main-page-entries'
import type { LedgerQuery, LedgerReport, RuntimeId } from '@harnessdesk/protocol'
import { trackedUsage } from '@harnessdesk/protocol'

import { byUrgency, runway, usageStandingOf, usageAskedOf, formatAge, describeHostReport } from '../lib/usage'
import { useSnapshot, useStore } from '../state/context'
import { HostTimeProvider } from '../state/host-time-context'
import { Page, PageOptions, PageOptionsMenus, PageExplanation, EmptyState, Section } from '../design'
import { DashboardBar } from '../panels/dashboard-bar'
import { NoticeStripOutlet } from './Notices'
import { useDestinationPage } from '../panels/destination-page'
import {
  DEFAULT_RANGE,
  silentAgentsOf,
  tintsForRoster,
  type Pivot,
} from './usage/shared'
import { OverviewView } from './usage/OverviewView'
import { stripChartMetric, type StripMetric } from './usage/OverviewStrip'
import { PlansView } from './usage/PlansView'
import { SpendView } from './usage/SpendView'
import { ActivityView } from './usage/ActivityView'
import { ProjectsView } from './usage/ProjectsView'
import { localMidnight, type HeatMetric, type HourMetric } from '../lib/heat'
import { initialHeatView, type HeatView } from './UsageActivity'

/**
 * Dashboard readings are decided by the usage libraries and supplied sources.
 * This retained body owns chart choices and fetch cancellation; destination
 * history owns its five views and account scope. Names come from presentation.
 */
export type DashboardView = 'overview' | 'plans' | 'spend' | 'activity' | 'projects'

/** Start a read on first use. One promise per input shares pending reads on tab switches.
 * Only the current input may paint, even if a previous scope answers late. */
/**
 * One read, redone whenever `read` changes. `query` names what is asked,
 * apart from when: a read redone for the same question (a first scan
 * counting further, a refresh) keeps the last answer on screen until the new
 * one lands, rather than blanking every figure between two partial totals.
 * A different question (another range, grouping or account) starts blank.
 */
function useDashboardRead<T>(enabled: boolean, read: () => Promise<T | null>, query: string) {
  const request = useMemo(() => {
    let pending: Promise<T | null> | null = null
    return () => pending ??= read().then(value => {
      if (value === null) pending = null
      return value
    }, error => {
      pending = null
      throw error
    })
  }, [read])
  const [result, setResult] = useState<{ request: typeof request; query: string; value: T | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!enabled) return
    let current = true
    void request().then(value => {
      if (current) setResult({ request, query, value, error: null })
    }, (error: unknown) => {
      if (current) setResult({ request, query, value: null, error: error instanceof Error ? error.message : 'Recorded usage could not be read.' })
    })
    return () => { current = false }
  }, [enabled, request, query])
  return result?.request === request || (result?.query === query && result.value !== null) ? result : null
}

/** Controlled retained Dashboard body. View and account scope belong to destination history. */
export const DashboardPage = ({ view, scope, onView, onScope, onSignIn, onOpenPlanSettings }: {
  readonly view: DashboardView; readonly scope: RuntimeId | null
  readonly onView: (view: DashboardView) => void; readonly onScope: (scope: RuntimeId | null) => void
  readonly onSignIn?: (runtime: RuntimeId) => void
  readonly onOpenPlanSettings?: (runtime: RuntimeId) => void
}) => {
  const { active } = useDestinationPage()
  const store = useStore()
  const snapshot = useSnapshot()
  const [now, setNow] = useState(() => Date.now())
  const hostTime = store.hostTime?.() ?? null
  useEffect(() => setNow(Date.now()), [snapshot.usage])
  const [pivot, setPivot] = useState<Pivot>('runtime')
  const [range, setRange] = useState<number>(DEFAULT_RANGE)
  const [revision, setRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [insightRange, setInsightRange] = useState<{ root: string | null; days: number }>({ root: null, days: 30 })
  const [insightView, setInsightView] = useState<'goal' | 'agent'>('goal')
  const [heatView, setHeatView] = useState<HeatView>(initialHeatView)
  const [heatDayMetric, setHeatDayMetric] = useState<HeatMetric>('tokens')
  const [heatHourMetric, setHeatHourMetric] = useState<HourMetric>('tokens')
  /** The Overview strip's own chart toggle — see `OverviewStrip.tsx`. Owned here, not by the strip, the same reason `pivot` and `mode` are: it is one piece of state for a view that unmounts and remounts as the rail switches. */
  const [stripMetric, setStripMetric] = useState<StripMetric>('tokens')
  const [initialPlan, setInitialPlan] = useState<string | null>(null)
  useEffect(() => { if (view === 'plans') setInitialPlan(null) }, [view])

  // Countdowns are the point of half this screen, so the clock has to move.
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [active])

  useEffect(() => {
    if (!active) return
    let pending: Promise<void> | null = null
    const read = () => {
      if (document.visibilityState !== 'hidden' && !pending) {
        pending = store.loadUsage().finally(() => { pending = null })
      }
    }
    read()
    const timer = window.setInterval(read, 120_000)
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', read)
    }
  }, [active, store])

  const scanFinished = snapshot.scan?.finishedAt
  // One tick for the window, held by the store: see `AppSnapshot.scanRefresh`.
  const scanStep = snapshot.scan?.running ? snapshot.scanRefresh : -1
  const today = localMidnight(now)
  // A new scan, day or activation starts a fresh set of reports. The same
  // project or runtime query can be used by more than one Dashboard view.
  const ledgerCache = useMemo(() => new Map<string, Promise<LedgerReport | null>>(), [store, scanFinished, scanStep, today, revision, active])
  const readLedger = useCallback((days: number, groupBy: LedgerQuery['groupBy']) => {
    const key = JSON.stringify([days, groupBy, scope])
    const saved = ledgerCache.get(key)
    if (saved) return saved
    const pending = store.ledger({ days, groupBy, ...(scope ? { runtime: scope } : {}) })
    ledgerCache.set(key, pending)
    if (ledgerCache.size > 24) ledgerCache.delete(ledgerCache.keys().next().value!)
    const forget = () => { if (ledgerCache.get(key) === pending) ledgerCache.delete(key) }
    void pending.then(value => { if (value === null) forget() }, forget)
    return pending
  }, [store, scope, ledgerCache])
  const history = view === 'overview' || view === 'spend'
  const periodRead = useDashboardRead(active && history,
    useCallback(() => readLedger(range, pivot), [readLedger, range, pivot]), JSON.stringify(['period', range, pivot, scope]))
  const ledger = periodRead?.value ?? null
  const wideLedger = useDashboardRead(active && history,
    useCallback(() => readLedger(Math.min(365, range * 2), 'runtime'), [readLedger, range]), JSON.stringify(['wide', range, scope]))?.value ?? null
  const yearRead = useDashboardRead(active && view === 'activity',
    useCallback(() => readLedger(365, 'runtime'), [readLedger]), JSON.stringify(['year', scope]))
  const projectLedger = useDashboardRead(active && view === 'projects',
    useCallback(() => readLedger(range, 'project'), [readLedger, range]), JSON.stringify(['projects', range, scope]))?.value

  const projectRoot = snapshot.workspace?.repo?.root ?? snapshot.workspace?.path ?? null
  // A range belongs to its project. Reset before its new read, rather than
  // querying the new project once with the previous project's shorter range.
  if (insightRange.root !== projectRoot) setInsightRange({ root: projectRoot, days: 30 })
  const insightDays = insightRange.root === projectRoot ? insightRange.days : 30

  const insight = useDashboardRead(active && view === 'projects' && projectRoot !== null, useCallback(async () => {
    if (!projectRoot) return null
    const to = Date.now()
    return store.readUsageInsight({ root: projectRoot, from: to - insightDays * 86_400_000, to, ...(scope ? { runtime: scope } : {}) })
  }, [store, projectRoot, insightDays, scope, scanFinished, today, revision, active]), JSON.stringify(['insight', projectRoot, insightDays, scope]))

  const off = useMemo(() => new Set(snapshot.usageOff), [snapshot.usageOff])
  const tracked = useMemo(
    () => snapshot.runtimes.filter((info) => !off.has(info.id)),
    [snapshot.runtimes, off],
  )
  const untracked = useMemo(
    () => snapshot.runtimes.filter((info) => off.has(info.id)),
    [snapshot.runtimes, off],
  )

  // Scoping to an agent and then switching it off would leave the screen
  // showing one card that is not there any more.
  useEffect(() => {
    if (active && scope !== null && off.has(scope)) store.replaceDestination({ kind: 'dashboard', view, scope: null })
  }, [active, scope, off, view, store])

  const byId = useMemo(
    () => new Map(snapshot.runtimes.map((info) => [info.id, info] as const)),
    [snapshot.runtimes],
  )
  const nameOf = (id: RuntimeId): string => byId.get(id)?.presentation.name ?? 'Unavailable runtime'

  const agentTints = useMemo(() => tintsForRoster(snapshot.runtimes), [snapshot.runtimes])

  // Every registered agent gets a card, whether or not it reported anything.
  const everyReport = useMemo(() => {
    const readings = [...trackedUsage(snapshot.runtimes, snapshot.usage, snapshot.usageOff, hostTime?.lowerMs ?? now, usageAskedOf(snapshot.usageAsked))]
    if (!hostTime || readings.some(report => describeHostReport(report, hostTime).stale)) return readings
    const lower = byUrgency(readings, hostTime.lowerMs)
    const upper = byUrgency(readings, hostTime.upperMs)
    return lower.every((report, index) => report === upper[index]) ? lower : readings
  }, [snapshot.runtimes, snapshot.usage, snapshot.usageOff, snapshot.usageAsked, now, hostTime?.lowerMs, hostTime?.upperMs])

  // Every view reads the same scope, applied here once.
  const reports = useMemo(
    () => (scope === null ? everyReport : everyReport.filter((report) => report.runtime === scope)),
    [everyReport, scope],
  )

  const lowCount = useMemo(() => {
    if (!hostTime) return 0
    const lowAt = (report: typeof reports[number], at: number) => {
      const { status } = usageStandingOf(report, at)
      return status === 'low' || status === 'short' || status === 'out' || status === 'overdrawn'
    }
    return reports.filter(report => !describeHostReport(report, hostTime).stale &&
      lowAt(report, hostTime.lowerMs) && lowAt(report, hostTime.upperMs)).length
  }, [reports, hostTime?.lowerMs, hostTime?.upperMs])

  const summary = useMemo(() => {
    const empty = { exhausted: [], low: [], metered: 0, total: reports.length, nextReturn: null, headline: null, detail: '' }
    if (!hostTime || reports.some(report => describeHostReport(report, hostTime).stale)) return empty
    const lower = runway(reports, report => nameOf(report.runtime), hostTime.lowerMs)
    const upper = runway(reports, report => nameOf(report.runtime), hostTime.upperMs)
    return JSON.stringify(lower) === JSON.stringify(upper) ? lower : empty
  }, [reports, byId, hostTime?.lowerMs, hostTime?.upperMs])

  /** Every tracked agent nobody has signed in — Plans lists each; Overview counts them. */
  const silent = useMemo(
    () => silentAgentsOf(tracked, snapshot),
    [tracked, snapshot],
  )

  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await store.refreshUsage(scope ?? undefined)
      setRevision(previous => previous + 1)
    } finally { setRefreshing(false) }
  }

  /*
   * When the page was read, from the same reading each card dates itself by.
   * The header used to give only the oldest reading, unnamed, so a desk whose
   * Codex card said "Read just now" was headed "Read 5d ago" because another
   * agent's figures came from its own five-day-old cache (blind test round 9,
   * G12). It now gives the newest reading, and names an older one with the
   * same age its card shows.
   */
  const inScope = snapshot.usage.filter(report => !off.has(report.runtime) && (scope === null || report.runtime === scope))
  const ageOf = (at: number): string | null =>
    hostTime && at > 0 && at <= hostTime.lowerMs && formatAge(at, hostTime.lowerMs) === formatAge(at, hostTime.upperMs)
      ? formatAge(at, hostTime.lowerMs) : null
  const newest = inScope.reduce<typeof inScope[number] | null>((best, report) => (best === null || report.fetchedAt > best.fetchedAt ? report : best), null)
  const oldest = inScope.reduce<typeof inScope[number] | null>((best, report) => (best === null || report.fetchedAt < best.fetchedAt ? report : best), null)
  const readNote = (() => {
    if (!newest || !oldest) return null
    const latest = ageOf(newest.fetchedAt)
    if (latest === null) return 'Read time unverified'
    const earliest = ageOf(oldest.fetchedAt)
    if (earliest === latest) return `Read ${latest}`
    return `Read ${latest} · ${nameOf(oldest.runtime)} ${earliest ?? 'read time unverified'}`
  })()

  const scoped = scope === null ? null : (byId.get(scope) ?? null)

  const borrowed = reports.find(
    (report) => report.lanes.length === 0 && (report.unverified?.lanes.length ?? 0) > 0,
  )
  const blurb = borrowed?.unverified
    ? scoped
      ? `Its plan figures are the ${borrowed.unverified.whose}'s, which may not be the account ${scoped.presentation.name} runs as.`
      : 'A card headed by another sign-in shows that sign-in’s.'
    : undefined

  const scopeItems = [{ value: '', label: 'All runtimes' }, ...tracked.map(info => ({
    value: String(info.id), label: info.presentation.name,
  }))]
  // An unavailable route keeps its identity until the user chooses a scope.
  if (scope !== null && !scopeItems.some(item => item.value === scope)) scopeItems.push({ value: scope, label: 'Unavailable runtime' })
  const unreadHistory = <EmptyState tight title="Usage history unavailable" description="Refresh to try again." />
  // Every range, measure and chart choice here opens an in-page menu: a native popup is drawn outside the page,
  // where a view of the desk never shows it (`PageOptionsMenus`).
  return <HostTimeProvider interval={hostTime}><PageOptionsMenus><Page width="wide">
    <PageOptions title="Dashboard" about={HISTORY_SCOPE} choices={[{ id: 'scope', label: 'Scope the dashboard to one runtime', mode: 'menu',
      value: scope ?? '', items: scopeItems, change: value => onScope(value ? value as RuntimeId : null) }]}
      read={readNote}
      action={{ label: refreshing ? 'Refreshing…' : 'Refresh', quiet: true, disabled: refreshing, run: () => void refresh() }} />
    <DashboardBar view={view} attention={lowCount} changeView={onView} />
    {(blurb || newest && ageOf(newest.fetchedAt) === null) && <PageExplanation>{[newest && ageOf(newest.fetchedAt) === null && 'When these figures were read could not be verified.', blurb].filter(Boolean).join(' ')}</PageExplanation>}
    <NoticeStripOutlet host={active} area="main" placement="page" />
          {view === 'overview' && (
            <OverviewView
              historyProblem={periodRead?.value === null ? unreadHistory : undefined}
              reports={reports}
              byId={byId}
              agentTints={agentTints}
              snapshot={snapshot}
              now={now}
              summary={summary}
              scope={scope}
              onGoToPlans={report => {
                setInitialPlan(report ? `${report.runtime}:${report.account ?? ''}` : null)
                onView('plans')
              }}
              onRefreshAccount={(runtime) => void store.refreshUsage(runtime)}
              onStopTracking={(runtime) => store.setUsageTracked(runtime, false)}
              ledger={ledger}
              wideLedger={wideLedger}
              range={range}
              mode={snapshot.spendChartMode}
              onModeChange={(next) => store.setSpendChartMode(next)}
              onScan={() => void store.scanUsage()}
              stripMetric={stripMetric}
              onStripMetricChange={setStripMetric}
              onOpenPlan={(runtime) => store.askSettings('runtimes', String(runtime))}
            />
          )}

          {view === 'plans' && (
            <PlansView
              initialExpanded={initialPlan}
              reports={reports}
              byId={byId}
              snapshot={snapshot}
              now={now}
              summary={summary}
              scoped={scoped}
              silent={silent}
              untracked={untracked}
              onSignIn={onSignIn}
              onRefreshAccount={(runtime) => void store.refreshUsage(runtime)}
              onStopTracking={(runtime) => store.setUsageTracked(runtime, false)}
              onTrack={(runtime) => store.setUsageTracked(runtime, true)}
              onOpenPlanSettings={onOpenPlanSettings ?? (() => {})}
            />
          )}

          {view === 'spend' && (periodRead?.value === null ? <Section level="heading" title="Recorded spend">{unreadHistory}</Section> :
            <SpendView
              metric={stripChartMetric(stripMetric)}
              onMetricChange={next => setStripMetric(next === 'cost' ? 'value' : next)}
              ledger={ledger}
              wideLedger={wideLedger}
              byId={byId}
              agentTints={agentTints}
              scan={snapshot.scan}
              now={now}
              range={range}
              onRangeChange={setRange}
              mode={snapshot.spendChartMode}
              onModeChange={(next) => store.setSpendChartMode(next)}
              onScan={() => void store.scanUsage()}
              pivot={pivot}
              onPivotChange={setPivot}
            />
          )}

          {view === 'activity' && (yearRead?.value === null ? <Section level="heading" title="When it ran">{unreadHistory}</Section> :
            <ActivityView
              byId={byId}
              scope={scope}
              now={now}
              scanFinishedAt={snapshot.scan?.finishedAt}
              yearLedger={yearRead?.value ?? null}
              heatView={heatView}
              onHeatViewChange={setHeatView}
              heatDayMetric={heatDayMetric}
              onHeatDayMetricChange={setHeatDayMetric}
              heatHourMetric={heatHourMetric}
              onHeatHourMetricChange={setHeatHourMetric}
            />
          )}

          {view === 'projects' && (
            <ProjectsView
              root={projectRoot}
              scope={scope}
              insightView={insightView}
              onInsightViewChange={setInsightView}
              onGoal={(goal) => store.openGoal(goal)}
              ledger={projectLedger}
              range={range}
              onRangeChange={setRange}
              insightReport={insight?.value ?? null}
              insightProblem={insight?.error ?? null}
              rangeDays={insightDays}
              onInsightRangeChange={days => setInsightRange({ root: projectRoot, days })}
            />
          )}
  </Page></PageOptionsMenus></HostTimeProvider>
}

export const DashboardEntry = ({ page, visit, onSignIn }: MainPageInput) => {
  const store = useStore()
  return page.kind === 'dashboard' ? <DashboardPage view={page.view} scope={page.scope}
    onView={view => visit({ ...page, view })} onScope={scope => visit({ ...page, scope })}
    onSignIn={onSignIn} onOpenPlanSettings={runtime => store.askSettings('runtimes', String(runtime))} /> : null
}

// Re-exported so tests and other callers can keep reading `./Usage` for the
// pure helpers `lib/usage.ts` cannot own (they draw, rather than decide) —
// the implementations moved to `usage/shared.tsx` with the views that use them.
export {
  balanceOf,
  noteGlyph,
  noteOf,
  Ranked,
  rankedChange,
  stateOf,
  type Tone,
} from './usage/shared'

/**
 * Said once, at the top of every view: the figures are each agent's own
 * records on this Mac, so they include work done outside HarnessDesk — the
 * reading a newcomer least expects from a desk's dashboard.
 */
const HISTORY_SCOPE = 'Figures count each agent’s whole history on this Mac, not only work done in HarnessDesk.'

import type { ReactNode } from 'react'
import { useHostTime } from '../../state/host-time-context'
import type { AppSnapshot } from '../../state/store'
import type { LedgerReport, RuntimeId, RuntimeInfo, UsageReport } from '@harnessdesk/protocol'

import { prefsForUsage } from '../../lib/accounts'
import { ledgerStillReading } from '../../lib/ledger'
import { describeHostReport, pacingNote, rightNow, type RunwaySummary } from '../../lib/usage'
import { usageAccount } from '../../lib/usage-alerts'
import { Button, Text, Section, DashboardAccounts } from '../../design'
import { Card, Spend, type TintOf } from './shared'
import { OverviewStrip, stripChartMetric, type StripMetric } from './OverviewStrip'

export const OverviewView = ({
  reports,
  byId,
  agentTints,
  snapshot,
  now,
  summary,
  scope,
  onGoToPlans,
  onRefreshAccount,
  onStopTracking,
  ledger,
  historyProblem,
  wideLedger,
  range,
  mode,
  onModeChange,
  onScan,
  stripMetric,
  onStripMetricChange,
  onOpenPlan,
}: {
  reports: readonly UsageReport[]
  byId: ReadonlyMap<RuntimeId, RuntimeInfo>
  agentTints: TintOf
  snapshot: Pick<AppSnapshot, 'accountsByRuntime' | 'accountPrefs' | 'scan'>
  now: number
  summary: RunwaySummary
  scope: RuntimeId | null
  onGoToPlans: (report?: UsageReport) => void
  onRefreshAccount: (runtime: RuntimeId) => void
  onStopTracking: (runtime: RuntimeId) => void
  historyProblem?: ReactNode
  ledger: LedgerReport | null
  wideLedger: LedgerReport | null
  range: number
  mode: 'bars' | 'line'
  onModeChange: (mode: 'bars' | 'line') => void
  onScan: () => void
  /** The strip's own chart toggle — see `OverviewStrip.tsx`. */
  stripMetric: StripMetric
  onStripMetricChange: (metric: StripMetric) => void
  /** "fee not set" / "Set plan prices" — the strip's own link into Settings › Agents. */
  onOpenPlan: (runtime: RuntimeId) => void
}) => {
  // Which agent to start on, across every agent; scoped to one, there is no
  // choice to make and the page's own headline stands.
  // An allowance about to be lost outranks "most room": it is the one answer the person cannot get back later, and it
  // is the account the Lead names too (Q15).
  const nameFor = (report: UsageReport): string => byId.get(report.runtime)?.presentation.name ?? 'Runtime'
  const hostTime = useHostTime()
  const certain = hostTime && reports.every(report => !describeHostReport(report, hostTime).stale)
  const lowerStart = hostTime === undefined ? (pacingNote(reports, nameFor, now) ?? rightNow(reports, nameFor, now)) : certain ? pacingNote(reports, nameFor, hostTime.lowerMs) ?? rightNow(reports, nameFor, hostTime.lowerMs) : null
  const upperStart = hostTime === undefined ? lowerStart : certain ? pacingNote(reports, nameFor, hostTime.upperMs) ?? rightNow(reports, nameFor, hostTime.upperMs) : null
  const startOn = scope === null && lowerStart === upperStart ? lowerStart : null
  // Card positions follow the roster and account identity; only their readings change on refresh.
  const rosterOrder = new Map([...byId.keys()].map((id, index) => [id, index] as const))
  const orderedReports = [...reports].sort((a, b) =>
    (rosterOrder.get(a.runtime) ?? Infinity) - (rosterOrder.get(b.runtime) ?? Infinity) ||
    usageAccount(a).localeCompare(usageAccount(b)))
  return (
    <>
      <Section level="heading" title="What is left"
        action={<Button variant="outline" size="sm" onClick={() => onGoToPlans()}>See all in Plans</Button>}>
        {reports.length > 0 ? (
          <DashboardAccounts summary accounts={orderedReports.map((report) => (
            <Card
              key={JSON.stringify([report.runtime, usageAccount(report)])}
              onDetails={() => onGoToPlans(report)}
              report={report}
              accountState={snapshot.accountsByRuntime[report.runtime]}
              info={byId.get(report.runtime) ?? null}
              preference={prefsForUsage(report.runtime, report.account, snapshot.accountsByRuntime, snapshot.accountPrefs)}
              now={now}
              onRefresh={() => onRefreshAccount(report.runtime)}
              onStopTracking={() => onStopTracking(report.runtime)}
            />
          ))} />
        ) : <Text role="muted">No limits reported yet.</Text>}
        {(startOn ?? summary.headline) && <Text as="p" role="meta">{startOn ?? summary.headline}</Text>}
      </Section>

      <OverviewStrip
        reports={reports}
        ledger={ledger}
        wideLedger={wideLedger}
        range={range}
        now={now}
        metric={stripMetric}
        onMetricChange={onStripMetricChange}
        onOpenPlan={onOpenPlan}
        reading={ledgerStillReading(ledger, snapshot.scan)}
        progress={snapshot.scan}
      />

      {historyProblem ?? <Spend
        ledger={ledger}
        wideLedger={wideLedger}
        byId={byId}
        tintOf={agentTints}
        scan={snapshot.scan}
        now={now}
        range={range}
        mode={mode}
        onModeChange={onModeChange}
        onScan={onScan}
        aggregate
        metric={stripChartMetric(stripMetric)}
      />}
    </>
  )
}

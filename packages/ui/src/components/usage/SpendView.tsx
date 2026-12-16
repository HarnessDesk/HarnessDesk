import type { LedgerReport, RuntimeId, RuntimeInfo } from '@harnessdesk/protocol'

import { countingProgress, ledgerCountedSoFar, ledgerStillReading, type ChartMetric } from '../../lib/ledger'
import { formatMoney } from '../../lib/usage'
import { formatTokens } from '../../lib/context-usage'
import { DashboardStats, PageOptions, Section } from '../../design'
import { PIVOTS, RANGES, Ranked, Spend, type Pivot, type TintOf } from './shared'

const COST_LABEL: Record<LedgerReport['provenance'], string> = {
  vendorMetered: 'Vendor-reported cost',
  listPrice: 'List-price estimate',
  mixed: 'Metered and estimated cost',
  unknown: 'Usage cost',
}

export const SpendView = ({
  ledger,
  wideLedger,
  byId,
  agentTints,
  scan,
  now,
  range,
  onRangeChange,
  metric,
  onMetricChange,
  mode,
  onModeChange,
  onScan,
  pivot,
  onPivotChange,
}: {
  ledger: LedgerReport | null
  wideLedger: LedgerReport | null
  byId: ReadonlyMap<RuntimeId, RuntimeInfo>
  agentTints: TintOf
  scan: { running: boolean; filesDone: number; filesTotal: number } | null
  now: number
  range: number
  onRangeChange: (range: number) => void
  metric: ChartMetric
  onMetricChange: (metric: ChartMetric) => void
  mode: 'bars' | 'line'
  onModeChange: (mode: 'bars' | 'line') => void
  onScan: () => void
  pivot: Pivot
  onPivotChange: (pivot: Pivot) => void
}) => {
  const coverage = ledger?.coverage
  const requests = coverage ? coverage.priced + coverage.unpriced : null
  // A first read that has counted some transcripts: every figure here is a sum so far, and says so (UX round 12-15:
  // "Known cost" read as final while fewer than a fifth of the files were read).
  const counting = ledgerCountedSoFar(ledger, scan)
  const soFar = counting ? 'so far' : undefined
  const progress = counting ? countingProgress(scan) ?? 'Still counting' : null
  const accounting = ledger?.accounting
  const usageCaption = accounting === 'partial' ? 'Known subtotal' : undefined
  return <>
    <Spend
      ledger={ledger}
      wideLedger={wideLedger}
      byId={byId}
      tintOf={agentTints}
      scan={scan}
      now={now}
      range={range}
      mode={mode}
      onModeChange={onModeChange}
      onScan={onScan}
      metric={metric}
      onMetricChange={onMetricChange}
      aggregate
      onRangeChange={onRangeChange}
      detailFacts={<DashboardStats facts={[
        { id: 'cost', label: COST_LABEL[ledger?.provenance ?? 'unknown'] ?? 'Usage cost', value: ledger?.totalCost == null ? '—' : formatMoney(ledger.totalCost, ledger.currency),
          ...(ledger?.totalCost == null ? {} : { qualifier: soFar }),
          caption: progress ?? (ledger && (ledger.totalCost === null ? 'No known cost' : coverage?.unpriced || usageCaption ? 'Known subtotal' : ledger.currency)) },
        { id: 'priced', label: ledger?.provenance === 'vendorMetered' ? 'Requests with reported cost' : 'Requests with known cost',
          value: accounting === 'unreported' ? 'Not reported' : coverage && requests !== null ? `${coverage.priced.toLocaleString()} / ${requests.toLocaleString()}` : '—',
          caption: usageCaption,
          ...(coverage && requests !== null && accounting !== 'unreported' ? { qualifier: soFar } : {}) },
        { id: 'tokens', label: 'Recorded tokens', value: accounting === 'unreported' ? 'Not reported' : ledger?.totalTokens != null ? formatTokens(ledger.totalTokens) : '—',
          caption: usageCaption, ...(ledger?.totalTokens != null ? { qualifier: soFar } : {}) },
      ]} />}
    />

    <Section level="heading" title="Where it went" action={
      <PageOptions choices={[{id:'pivot',label:'Group spend by',value:pivot,items:PIVOTS,change:value=>onPivotChange(value as Pivot)}]} />
    }>
      <Ranked
        ledger={ledger}
        wideLedger={wideLedger}
        metric={metric}
        pivot={pivot}
        range={range}
        now={now}
        byId={byId}
        tintOf={agentTints}
        reading={ledgerStillReading(ledger, scan)}
        counting={counting}
      />
    </Section>
  </>
}

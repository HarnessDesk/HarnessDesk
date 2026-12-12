import type { LedgerReport, RuntimeId, RuntimeInfo } from '@harnessdesk/protocol'

import type { HeatMetric, HourMetric } from '../../lib/heat'
import { UsageActivity, type HeatView } from '../UsageActivity'

/** Activity: when it ran, full width — the heatmap alone, scoped like every other view. */
export const ActivityView = ({
  byId,
  scope,
  now,
  scanFinishedAt,
  yearLedger,
  showHighlights,
  heatView,
  onHeatViewChange,
  heatDayMetric,
  onHeatDayMetricChange,
  heatHourMetric,
  onHeatHourMetricChange,
}: {
  byId: ReadonlyMap<RuntimeId, RuntimeInfo>
  scope: RuntimeId | null
  now: number
  scanFinishedAt: number | null | undefined
  /** The scoped year report supplies all four views without further reads. */
  yearLedger: LedgerReport | null
  showHighlights?: boolean
  heatView: HeatView
  onHeatViewChange: (view: HeatView) => void
  heatDayMetric: HeatMetric
  onHeatDayMetricChange: (metric: HeatMetric) => void
  heatHourMetric: HourMetric
  onHeatHourMetricChange: (metric: HourMetric) => void
}) => (
  <UsageActivity
    byId={byId}
    scope={scope}
    now={now}
    scanFinishedAt={scanFinishedAt}
    report={yearLedger}
    showHighlights={showHighlights}
    view={heatView}
    onViewChange={onHeatViewChange}
    dayMetric={heatDayMetric}
    onDayMetricChange={onHeatDayMetricChange}
    hourMetric={heatHourMetric}
    onHourMetricChange={onHeatHourMetricChange}
  />
)

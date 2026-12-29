import {
  accountBackAt, bindingLane, hasReading, idleCap, isBlocked, laneDecides, onlyUnusedModels, overageCovering,
  reachedLaneOf, remainingOf, usageIsFresh, type ModelInfo, type UsageLane, type UsageReport,
} from '@harnessdesk/protocol'

/*
 * Interpret account limits for seating, unattended work and carry-on.
 * A model's limit that is not in force (`UsageLane.inactive`) is a figure here and never an answer.
 */

/**
 * Whether unattended work may draw on this account: a limit reached is spent; no reading, a stale one, or one that
 * failed with nothing to show is unknown, which refuses the work rather than guessing.
 */
export const allowanceOfReport = (
  report: UsageReport | null,
  now: number,
  seat?: ModelSelection,
): 'available' | 'spent' | 'unknown' => {
  if (!report) return 'unknown'
  const applicable = seat ? usageForModel(report, seat) : report
  // A spent allowance that on-demand overage with room covers still takes a turn (#2319).
  if (applicable.reached !== null || applicable.lanes.some((lane) => laneDecides(lane) && lane.usedPercent >= 100 && overageCovering(lane, applicable.lanes) === null)) return 'spent'
  if (report.stale === 'reset' || (report.fetchedAt <= 0 && !hasReading(report))) return 'unknown'
  if (now - report.fetchedAt > report.staleAfterMs) return 'unknown'
  if (onlyUnusedModels(report.lanes)) return 'unknown'
  return !report.credits && !report.lanes.some(laneDecides) && (report.error || report.lanes.length > 0) ? 'unknown' : 'available'
}

/** Whether a window that can stop this seat is used up to `percent` or more, with nothing beyond it to go on. */
export const nearlySpent = (report: UsageReport | null, seat: ModelSelection | null, percent: number): boolean => {
  if (!report) return false
  const { lanes } = seat ? usageForModel(report, seat) : report
  return lanes.some((lane) => laneDecides(lane) && lane.usedPercent >= percent && overageCovering(lane, lanes) === null)
}

export interface ModelSelection {
  readonly model: string | null
  readonly catalogue: readonly ModelInfo[] | null
}

/** Match an exact model id first, then every model with the reported display name. */
export const modelIdsForScope = (scope: string, catalogue: readonly ModelInfo[] | null): readonly string[] => {
  if (!catalogue) return []
  const exact = catalogue.find((model) => model.id === scope)
  const named = exact ? [exact] : catalogue.filter((model) => model.displayName === scope)
  const matches = new Set(named.map((model) => model.aliasOf ?? model.id))
  return catalogue.filter((model) => matches.has(model.aliasOf ?? model.id)).map((model) => model.id)
}

/** Keep the account's windows and any scoped window that could apply to this Seat. */
export const usageForModel = (report: UsageReport, { model, catalogue }: ModelSelection): UsageReport => {
  if (!model || !catalogue?.some((option) => option.id === model)) return report
  const lanes = report.lanes.filter((lane) => {
    if (!lane.scope) return true
    const ids = modelIdsForScope(lane.scope, catalogue)
    return ids.length === 0 || ids.includes(model)
  })
  if (lanes.length === report.lanes.length) return report
  const reached = reachedLaneOf(report)
  return { ...report, lanes, reached: reached && !lanes.includes(reached) ? null : report.reached }
}

/** Separate known model stops from the windows that can still decide whether the runtime takes work. */
export const modelLimitsOf = (report: UsageReport, catalogue: readonly ModelInfo[] | null, unattended: boolean) => {
  const reached = reachedLaneOf(report)
  const lanes: UsageLane[] = []
  let accountReached = report.reached
  const spentModels = new Set<string>()
  for (const lane of report.lanes) {
    if (!lane.scope || !laneDecides(lane) || idleCap(lane, report.lanes) ||
        (lane !== reached && (remainingOf(lane) ?? 1) > 0) || overageCovering(lane, report.lanes)) {
      lanes.push(lane)
      continue
    }
    const models = modelIdsForScope(lane.scope, catalogue)
    if (models.length === 0) {
      if (unattended) return { spent: true, spentModels: [] }
      // An unread catalogue still lets the chooser explain an exact id's refusal.
      if (catalogue === null) spentModels.add(lane.scope)
      // Keep an unplaced scope in the binding calculation. A reported stop counts even below 100%.
      lanes.push(lane === reached ? { ...lane, usedPercent: 100, usageKnown: true } : lane)
      continue
    }
    for (const model of models) spentModels.add(model)
    if (lane === reached) accountReached = null
  }
  return { spent: isBlocked({ lanes, reached: accountReached }), spentModels: [...spentModels] }
}

export interface LimitReading {
  /** A limit is reported reached. */
  readonly reached: boolean
  /** The account itself is out. */
  readonly blocked: boolean
  /** When what stopped the turn is over; of an account that is out, when all that keeps it out is, if that is known. */
  readonly resetsAt: number | null
  /** The reading is a current one, with figures. */
  readonly known: boolean
}

/** What a meter says about an account whose turn has just failed, or null when it says nothing. */
export const limitReadingOf = (report: Pick<UsageReport, 'lanes' | 'reached' | 'credits' | 'fetchedAt' | 'staleAfterMs' | 'error'> | null | undefined, now: number): LimitReading | null => {
  if (!report || report.error) return null
  const blocked = isBlocked(report)
  return { reached: report.reached !== null, blocked, resetsAt: blocked ? accountBackAt(report) : (reachedLaneOf(report) ?? bindingLane(report.lanes))?.resetsAt ?? null,
    known: hasReading(report) && usageIsFresh(report, now) }
}

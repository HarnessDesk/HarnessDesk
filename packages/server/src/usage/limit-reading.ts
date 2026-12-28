import {
  accountBackAt, bindingLane, hasReading, isBlocked, laneDecides, onlyUnusedModels, overageCovering, reachedLaneOf, usageIsFresh, type UsageReport,
} from '@harnessdesk/protocol'

/*
 * What one reading of an account's limits says to the two places in the host that act on it without asking anybody:
 * the gate in front of unattended work, and carry-on, which may move work to another account or wait for a reset.
 * A model's limit that is not in force (`UsageLane.inactive`) is a figure here and never an answer.
 */

/**
 * Whether unattended work may draw on this account: a limit reached is spent; no reading, a stale one, or one that
 * failed with nothing to show is unknown, which refuses the work rather than guessing.
 */
export const allowanceOfReport = (report: UsageReport | null, now: number): 'available' | 'spent' | 'unknown' => {
  if (!report) return 'unknown'
  // A spent allowance that on-demand overage with room covers still takes a turn (#2319).
  if (report.reached !== null || report.lanes.some((lane) => laneDecides(lane) && lane.usedPercent >= 100 && overageCovering(lane, report.lanes) === null)) return 'spent'
  if (report.stale === 'reset' || (report.fetchedAt <= 0 && !hasReading(report))) return 'unknown'
  if (now - report.fetchedAt > report.staleAfterMs) return 'unknown'
  if (onlyUnusedModels(report.lanes)) return 'unknown'
  return !report.credits && !report.lanes.some(laneDecides) && (report.error || report.lanes.length > 0) ? 'unknown' : 'available'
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

import { isLaneKnown, type UsageReport } from '@harnessdesk/protocol'

/**
 * Whether an account's own plan pays for its next turn, for a gate that has
 * to know what bounds the work when nobody can say what it costs.
 *
 * - `covered`: the vendor bills this account by a plan, one of the plan's
 *   windows was read and is still current, and none is used up.
 * - `unread`: billed by a plan, but nothing current says what is left of it,
 *   or the latest try to read it failed.
 * - `past`: a plan window is used up or a limit was hit. What runs now, if
 *   anything does, is paid on top of the plan — a cap on extra spend and
 *   on-demand room are that money, never the plan's.
 * - `none`: not known to be billed by a plan. A balance, a metered key and an
 *   account nobody has read are all this.
 *
 * Read from the shapes the source declared (`UsageReport.billing`), never
 * from which agent it is.
 */
export type PlanStanding = 'covered' | 'unread' | 'past' | 'none'

/** Extra use bought on top of a plan, by the id every source gives its lane: money, never one of the plan's windows. */
const EXTRA_USAGE = 'extra-usage'

export const planStandingOf = (report: UsageReport | null, now: number): PlanStanding => {
  const kinds = report?.billing?.kinds ?? []
  if (!report || !(kinds.includes('windows') || kinds.includes('allowance'))) return 'none'
  const windows = report.lanes.filter((lane) => lane.placeholder !== true && lane.beyondPlan !== true && lane.layer !== 'overage' && lane.id !== EXTRA_USAGE)
  if (windows.length === 0) return 'none'
  if (report.reached !== null || windows.some((lane) => isLaneKnown(lane) && lane.usedPercent >= 100)) return 'past'
  if (report.error !== null) return 'unread'
  // A window for one model says nothing of the account while the account's own windows are there to read.
  const wide = windows.filter((lane) => !lane.scope)
  const read = (wide.length > 0 ? wide : windows).some(isLaneKnown)
  return read && now - report.fetchedAt <= report.staleAfterMs ? 'covered' : 'unread'
}

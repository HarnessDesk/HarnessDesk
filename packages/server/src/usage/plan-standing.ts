import { isLaneKnown, laneDecides, onlyUnusedModels, type UsageReport } from '@harnessdesk/protocol'
import { modelIdsForScope, usageForModel, type ModelSelection } from './limit-reading.js'

/**
 * Whether an account's own plan pays for its next turn, for a gate that has
 * to know what bounds the work when nobody can say what it costs.
 *
 * - `covered`: the vendor bills this account by a plan, one of the plan's
 *   windows was read and is still current, and none is used up.
 * - `unread`: billed by a plan, but nothing current says what is left of it,
 *   or the latest try to read it failed.
 * - `past`: a plan window is used up or a limit was hit; one model's limit that is not in force is neither. What runs now, if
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

const paidByPlan = (report: UsageReport): boolean =>
  report.billing?.kinds.some((kind) => kind === 'windows' || kind === 'allowance') === true

const planWindows = (report: UsageReport): UsageReport['lanes'] =>
  report.lanes.filter((lane) => laneDecides(lane) && lane.beyondPlan !== true && lane.layer !== 'overage' && lane.id !== EXTRA_USAGE)

/**
 * When a reading that says who pays was made. Null for one that says nothing of it: none at all, a failed one, or one
 * an agent that was not up answered with no billing or no windows. Work is never judged on those.
 */
export const planReadAtOf = (report: UsageReport | null): number | null =>
  !report || report.error !== null || !report.billing?.kinds.length || (paidByPlan(report) && planWindows(report).length === 0)
    ? null : Math.ceil(report.fetchedAt)

export const planStandingOf = (report: UsageReport | null, now: number, seat?: ModelSelection): PlanStanding => {
  if (!report || !paidByPlan(report)) return 'none'
  const applicable = seat ? usageForModel(report, seat) : report
  const windows = planWindows(applicable)
  // Billed by a plan, and only models nobody uses were read: nothing says what is left of it, unless a limit was hit.
  if (windows.length === 0 && onlyUnusedModels(applicable.lanes)) return applicable.reached !== null ? 'past' : 'unread'
  if (windows.length === 0) return applicable !== report ? 'unread' : 'none'
  if (applicable.reached !== null || windows.some((lane) => isLaneKnown(lane) && lane.usedPercent >= 100)) return 'past'
  if (report.error !== null) return 'unread'
  // A window for one model says nothing of the account while the account's own windows are there to read.
  const wide = windows.filter((lane) => !lane.scope)
  const read = (wide.length > 0 ? wide : windows).some((lane) =>
    isLaneKnown(lane) && (!seat || !lane.scope || (seat.model !== null && modelIdsForScope(lane.scope, seat.catalogue).includes(seat.model))))
  return read && now - report.fetchedAt <= report.staleAfterMs ? 'covered' : 'unread'
}

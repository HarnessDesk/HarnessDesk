import { bindingLane, isBlocked, reachedLaneOf, remainingOf, type RateLimits, type UsageReport } from '@harnessdesk/protocol'
import { lanesFrom } from '../usage/service.js'

/**
 * Whether an account is out, and when what stopped it is over: the spent limit that holds the account, or else the one
 * its source names. One model's spent limit is not the account's, and a window with room says nothing about a reset.
 */
export const leadLimitOf = (report: Pick<UsageReport, 'lanes' | 'reached'>): { readonly out: boolean; readonly resetsAt: number | null } => {
  const out = isBlocked(report), lane = out ? bindingLane(report.lanes) : null, left = lane ? remainingOf(lane) : null
  return { out, resetsAt: (left !== null && left <= 0 ? lane : reachedLaneOf(report))?.resetsAt ?? null }
}

/** The same, of what an agent says about itself. `reached` names a limit by its id, or says only that one was reached. */
export const leadLimitIn = (limits: RateLimits | null | undefined): ReturnType<typeof leadLimitOf> =>
  limits ? leadLimitOf({ lanes: lanesFrom(limits), reached: limits.reached ?? null }) : { out: false, resetsAt: null }

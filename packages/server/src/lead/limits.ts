import { laneDecides, reachedLaneOf, type RateLimits, type UsageReport } from '@harnessdesk/protocol'
import { limitReadingOf } from '../usage/limit-reading.js'
import { lanesFrom } from '../usage/service.js'

/**
 * Whether an account is out, and when what stopped it is over, by the reading carry-on goes by (`limitReadingOf`). A
 * window with room says nothing about a reset, so with no limit reached there is none, and a model's limit that is not
 * in force reaches nothing. Figures kept from before a failed reading still count: how fresh they are is for who asks.
 */
export const leadLimitOf = ({ lanes, reached }: Pick<UsageReport, 'lanes' | 'reached'>): { readonly out: boolean; readonly resetsAt: number | null } => {
  const named = reachedLaneOf({ lanes, reached }), hit = named && !laneDecides(named) ? null : reached
  const reading = limitReadingOf({ lanes, reached: hit, credits: null, fetchedAt: 0, staleAfterMs: 0, error: null }, 0)
  return { out: reading?.blocked === true, resetsAt: reading?.reached || reading?.blocked ? reading.resetsAt : null }
}

/** The same, of what an agent says about itself. `reached` names a limit by its id, or says only that one was reached. */
export const leadLimitIn = (limits: RateLimits | null | undefined): ReturnType<typeof leadLimitOf> =>
  limits ? leadLimitOf({ lanes: lanesFrom(limits), reached: limits.reached ?? null }) : { out: false, resetsAt: null }

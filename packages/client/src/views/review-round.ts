import { automaticRoundNumber, writeReviewCheckOf, type FlowExecution } from '@harnessdesk/protocol'

/**
 * How many engine rounds one write-and-review round takes in this run's Flow:
 * the shortest way its rules lead from the step that writes (the seed's) back
 * to it — 1 for a writer that routes to itself, 2 for a write and a review, 3
 * with a check between them. Null when no rule leads back, so the Flow has no
 * review loop to count in.
 */
const loopLength = (execution: FlowExecution): number | null => {
  if (execution.document.format !== 'agents') return null
  const flow = execution.document.flow
  // A failed check returns early. A whole review cycle still includes the review.
  if (writeReviewCheckOf(flow)) return 3
  const writer = flow.seed.role
  let reached = new Set([writer])
  for (let steps = 1; steps <= flow.roles.length; steps++) {
    const next = new Set(flow.rules.filter(rule => reached.has(rule.on)).map(rule => rule.then.role))
    // A writer whose own rule routes back to it is a one-step loop (#2534).
    if (next.has(writer)) return steps
    reached = next
  }
  return null
}

/** A final repair or handoff outside the writer's loop needs its own engine round. */
const hasFinalStep = (execution: FlowExecution): boolean => {
  if (execution.document.format !== 'agents') return false
  const flow = execution.document.flow
  const reachable = (backwards: boolean): Set<string> => {
    const roles = new Set([flow.seed.role])
    let changed = true
    while (changed) {
      changed = false
      for (const rule of flow.rules) {
        const from = backwards ? rule.then.role : rule.on
        const to = backwards ? rule.on : rule.then.role
        if (roles.has(from) && !roles.has(to)) { roles.add(to); changed = true }
      }
    }
    return roles
  }
  const fromWriter = reachable(false), toWriter = reachable(true)
  // Only roles both reachable from the writer and able to return are on its loop.
  const inLoop = (role: string): boolean => fromWriter.has(role) && toWriter.has(role)
  return flow.rules.some(rule => inLoop(rule.on) && !inLoop(rule.then.role))
}

export const recordedRoundLimit = (execution: FlowExecution): number | null => {
  const budget = execution.findings?.budget
  const extra = execution.findings?.extraRound
  return budget ? Math.max(budget.rounds, extra ? automaticRoundNumber(extra.after, execution.rounds) + (extra.count ?? 1) : 0) : null
}

/**
 * Where a run is, counted the way its Flow's summary and the start dialog's
 * "Review rounds, at most" count it: one write and its review are one round,
 * and the person's card after a review closes that round rather than opening
 * one of its own (#2322). `upTo` is the engine round being read, the latest by
 * default. Null for a Flow with no review loop, whose engine rounds are what
 * there is to count.
 */
export const reviewRound = (execution: FlowExecution, limit: number | null, upTo?: number): { readonly now: number; readonly of: number | null } | null => {
  const length = loopLength(execution)
  if (length === null || execution.document.format !== 'agents') return null
  const writer = execution.document.flow.seed.role
  const at = upTo ?? execution.rounds.at(-1)?.n ?? 0
  const now = Math.max(1, execution.rounds.filter(round => round.role === writer && round.n <= at && round.personRequested === undefined).length)
  // Reserve a final round only when a rule leaves the loop for a repair or handoff.
  // A leftover write answers the final review rather than opening a further cycle.
  limit ??= recordedRoundLimit(execution)
  if (limit === null) return { now, of: null }
  const of = Math.max(1, Math.floor((limit - (hasFinalStep(execution) ? 1 : 0)) / length))
  return { now: Math.min(now, of), of }
}

/** The round a Run is in, as its Run card says it: its review round, or in a Flow with no review loop its own latest one. Null before the first. */
export const runRound = (execution: FlowExecution): { readonly now: number; readonly of: number | null } | null => {
  const latest = execution.rounds.at(-1)?.n, limit = recordedRoundLimit(execution)
  return latest === undefined ? null : reviewRound(execution, limit) ?? { now: latest, of: limit }
}

/**
 * An engine round (one step the Run took) named as the review round it
 * belongs to, the way the Run card counts: "Round 2". A Flow with no review
 * loop is counted in its own rounds. Every surface that says "Round" about a
 * step says it through this, so the Run card, Recent activity, the record
 * and Findings count the same thing.
 */
export const roundWords = (execution: FlowExecution, n: number): string =>
  `Round ${reviewRound(execution, null, n)?.now ?? n}`

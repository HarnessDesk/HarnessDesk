import type { FlowExecution } from '@harnessdesk/protocol'
import type { RunTimelineInput } from './run-timeline'
import { sanitizeText } from './sanitize'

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

const recordedRoundLimit = (execution: FlowExecution): number | null => {
  const budget = execution.findings?.budget
  const extra = execution.findings?.extraRound
  return budget ? Math.max(budget.rounds, extra ? extra.after + (extra.count ?? 1) : 0) : null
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
  const now = Math.max(1, execution.rounds.filter(round => round.role === writer && round.n <= at).length)
  // Reserve a final round only when a rule leaves the loop for a repair or handoff.
  // A leftover write answers the final review rather than opening a further cycle.
  limit ??= recordedRoundLimit(execution)
  if (limit === null) return { now, of: null }
  const of = Math.max(1, Math.floor((limit - (hasFinalStep(execution) ? 1 : 0)) / length))
  return { now: Math.min(now, of), of }
}
export const teamRunFacts = (input: RunTimelineInput) => {
  const execution = input.execution
  const budget = execution.findings?.budget
  const extra = execution.findings?.extraRound
  const limit = recordedRoundLimit(execution)
  const closed = execution.findings?.closedRounds.length ?? execution.rounds.filter(one => one.state === 'closed').length
  const ids = new Set(execution.rounds.flatMap(one => one.cards))
  const facts = (input.evidence?.cards ?? []).filter(one => ids.has(one.card)).flatMap(one => one.facts)
    .filter(one => !one.record.restored).sort((a, b) => b.record.observedAt - a.record.observedAt)
  const observation = facts.find(one => one.record.fact.kind === 'pr')
  const pr = observation?.record.fact.kind === 'pr' ? observation.record.fact : null
  const ci = facts.find(one => one.record.fact.kind === 'ci' && one.record.fact.at === pr?.head && one.freshness.state === 'fresh')?.record.fact
  const diff = facts.find(one => one.record.fact.kind === 'diff' && one.record.fact.to === pr?.head && !one.record.fact.dirty && one.freshness.state === 'fresh')?.record.fact
  return {
    checks: ci?.kind === 'ci' ? ci.checks : null, changes: diff?.kind === 'diff' ? {added:diff.added,removed:diff.removed} : null,
    flow: sanitizeText(execution.document.flow.name), revision: execution.revision,
    roundLimit: limit,
    budget: budget ? `${closed} of ${limit} rounds` : 'Not recorded',
    idle: budget ? `${execution.findings?.idleRounds ?? 0} of ${budget.withoutProgress} rounds` : 'Not recorded',
    origin: sanitizeText(input.origin ?? 'Not recorded'),
    branch: observation?.record.checkout?.branch ?? null,
    pr, stale: observation !== undefined && observation.freshness.state !== 'fresh',
    extra: extra ? `Authorized after round ${extra.after}: ${extra.count ?? 1} more rounds. ${extra.reason}` : null,
  }
}

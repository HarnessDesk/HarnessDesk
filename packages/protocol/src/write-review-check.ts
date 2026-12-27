import { DEFAULT_FLOW_BUDGET, type FlowPolicy, type FlowPolicyRole, type FlowPolicyRule } from './flow-policy.js'

const VERIFY = 'verify'
const START_CHECK = 'check-written-change'
const REPAIR_CHECK = 'fix-failed-check'
type CheckRole = Extract<FlowPolicyRole, { kind: 'check' }>

const isVerify = (role: FlowPolicyRole): role is CheckRole => role.kind === 'check' && role.id === VERIFY

/** The optional gate in the concrete Write and review policy. */
export const writeReviewCheckOf = (flow: FlowPolicy): CheckRole | undefined =>
  flow.rules.some(rule => rule.id === START_CHECK && rule.on === flow.seed.role && rule.then.role === VERIFY)
    ? flow.roles.find(isVerify) : undefined

const reviewRoute = (flow: FlowPolicy): FlowPolicyRule | undefined => {
  const writer = flow.seed.role
  const check = writeReviewCheckOf(flow)
  if (!check && flow.roles.some(role => role.kind === 'check' || role.id === VERIFY)) return undefined
  if (!flow.rules.some(rule => rule.id === 'fix-again' && rule.on === 'reviewer' && rule.then.role === writer)) return undefined
  return flow.rules.find(rule => rule.id === 'review-it' && rule.on === (check?.id ?? writer) && rule.then.role === 'reviewer')
}

export const supportsWriteReviewCheck = (flow: FlowPolicy): boolean => reviewRoute(flow) !== undefined

/** Freeze the chosen command as a regular check step. An empty command restores the direct review route. */
export function withWriteReviewCheck(flow: FlowPolicy, command: string): FlowPolicy {
  const review = reviewRoute(flow)
  if (!review) return flow
  const check = writeReviewCheckOf(flow)
  const run = command.trim() ? command : ''
  if (check && run) return { ...flow, roles: flow.roles.map(role => role === check ? { ...check, check: { ...check.check, run } } : role) }
  if (!check && !run) return flow

  const writer = flow.seed.role
  const budget = flow.budget ?? DEFAULT_FLOW_BUDGET
  const handoff = (rule: FlowPolicyRule): FlowPolicyRule => {
    if (rule.on !== 'reviewer' || rule.then.role !== 'referee') return rule
    const evidence = rule.when?.evidence?.filter(guard => !('check' in guard && guard.check === VERIFY)) ?? []
    if (run) evidence.push({ check: VERIFY })
    if (evidence.length) return { ...rule, when: { ...rule.when, evidence } }
    const { evidence: _evidence, ...when } = rule.when ?? {}
    return { ...rule, when }
  }
  if (!run) {
    const entry = flow.rules.find(rule => rule.id === START_CHECK)
    return {
      ...flow, budget: { ...budget, rounds: budget.rounds - Math.floor(budget.rounds / 3) },
      roles: flow.roles.filter(role => role !== check),
      rules: flow.rules.filter(rule => rule.id !== START_CHECK && rule.id !== REPAIR_CHECK).map(rule =>
        rule === review ? { ...review, on: writer, when: entry?.when } : handoff(rule)),
    }
  }
  const gate: CheckRole = { id: VERIFY, kind: 'check', check: { run, onRequest: true, timeout: 900, exits: { '0': 'pass' }, otherwise: 'fail' } }
  return {
    ...flow, budget: { ...budget, rounds: Math.min(100, budget.rounds + Math.floor(budget.rounds / 2)) },
    roles: flow.roles.flatMap(role => role.id === 'reviewer' ? [gate, role] : [role]),
    rules: flow.rules.flatMap(rule => rule === review ? [
      { id: START_CHECK, on: writer, ...(review.when ? { when: review.when } : {}), then: { role: VERIFY, title: 'Check the committed change' } },
      { ...review, on: VERIFY, when: { every: ['pass'] } },
      { id: REPAIR_CHECK, on: VERIFY, when: { every: ['fail'] }, then: { role: writer, title: 'Fix the failed check',
        detail: 'Use the check output to repair the change. Commit the repair with commit_work on the same branch so the check can run again.' } },
    ] : [handoff(rule)]),
  }
}

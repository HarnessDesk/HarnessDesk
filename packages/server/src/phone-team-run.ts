import type {
  EvidenceRecord, FlowExecution, FlowPolicy, Intent,
  PhoneAgentLabel, PhoneRunCheck, PhoneRunNeed, PhoneRunReview, PhoneRunState, PhoneRunStep, PhoneTeamRun, PhoneTeamRunLight,
} from '@harnessdesk/protocol'

import { scrub, scrubText } from './phone-redact.js'

/**
 * A Team's latest Flow run as a phone reads it, derived from what the host
 * recorded and nothing an agent said.
 *
 * Three records decide everything here. A `check` fact is a command the desk
 * ran: its exit status, the commit it ran at, whether the checkout was clean
 * and stayed on that commit. A `review` fact is a verdict a seat recorded
 * through the desk's tool, bound to the commit the desk offered it. And the
 * subject is the commit the Run's change is on now, read from git in the
 * writing seat's checkout. A check or a review counts only when its commit is
 * the subject: one made of an older commit is stale, however green it was.
 *
 * The function is pure: the host gathers the facts (`PhoneRunFacts`) and this
 * says what they mean, so the rule that a failing check never reads as ready
 * is tested without a desk.
 */

/** What a seat of the Run is, as the phone names it. */
export interface PhoneRunSeat {
  readonly role: string | null
  readonly agent: PhoneAgentLabel
}

export interface PhoneRunFacts {
  /** The Team's latest run, of the current Flow format. */
  readonly execution: FlowExecution
  /** The Team's board. */
  readonly cards: readonly Pick<Intent, 'id' | 'title' | 'state' | 'role' | 'outcome'>[]
  /** Every fact the desk recorded for the Team, in the order written. */
  readonly records: readonly EvidenceRecord[]
  /**
   * The commit the Run's change is on now, read from git. `commit` is null before a writer has committed, while its
   * checkout holds uncommitted changes, and when `candidates` is not one.
   */
  readonly subject: { readonly commit: string | null; readonly branch: string | null; readonly candidates: number }
  readonly seat: (id: string) => PhoneRunSeat | null
  /** What seats of the Team wait on the person for, that a phone can answer: approvals and questions. */
  readonly asks: readonly PhoneRunNeed[]
}

const STEPS = 40
const TAIL = 2000
/** The word a review must carry to approve when the Flow's own rules name none. */
const APPROVES = new Set(['approve', 'approved'])

const policyOf = (execution: FlowExecution): FlowPolicy | null => execution.document.format === 'agents' ? execution.document.flow : null

/** Whether the Flow declares the role independent of a role that writes. */
const independent = (policy: FlowPolicy, roleId: string | null): boolean => {
  const role = policy.roles.find(one => one.id === roleId)
  if (role?.kind !== 'agent') return false
  return role.independentOf.some(other => { const named = policy.roles.find(one => one.id === other); return named?.kind === 'agent' && named.grant !== 'read' })
}

/** The verdict words that approve for a role: the ones a rule leaving that role requires as recorded evidence. */
const approving = (policy: FlowPolicy, roleId: string | null): ReadonlySet<string> => {
  const words = new Set<string>()
  for (const rule of policy.rules) {
    if (rule.on !== roleId) continue
    for (const guard of rule.when?.evidence ?? []) if ('review' in guard) words.add(guard.review)
  }
  return words.size ? words : APPROVES
}

const stepKind = (policy: FlowPolicy, roleId: string): PhoneRunStep['kind'] => {
  const kind = policy.roles.find(one => one.id === roleId)?.kind
  return kind === 'agent' || kind === 'check' || kind === 'person' ? kind : 'host'
}

/**
 * What the Run's facts mean. Null for a run of the old format, which records none of this.
 */
export const phoneTeamRun = (facts: PhoneRunFacts): PhoneTeamRun | null => {
  const { execution, subject } = facts
  const policy = policyOf(execution)
  if (!policy) return null
  const cardOf = new Map(facts.cards.map(card => [card.id, card]))
  const mine = new Set(execution.rounds.flatMap(round => round.cards))
  const running = execution.state === 'running'
  // Only what this Run's own cards recorded, and never a fact a backup brought: that one is history, not a result.
  const records = facts.records.filter(record => record.card?.board === execution.goal && mine.has(record.card.id))

  const steps: PhoneRunStep[] = execution.rounds.slice(-STEPS).map(round => {
    const kind = stepKind(policy, round.role)
    const outcomes = [...new Set(round.cards.flatMap(id => { const word = cardOf.get(id)?.outcome; return word ? [word] : [] }))]
    const state: PhoneRunStep['state'] = round.state === 'closed' ? 'done' : !running ? 'stopped' : round.state === 'waiting-evidence' ? 'waiting' : 'running'
    const seat = kind === 'agent' && round.seats.length === 1 ? facts.seat(round.seats[0]!) : null
    const outcome = scrub(outcomes.join(', '), 60)
    return { n: round.n, role: scrub(round.role, 60) || 'step', kind, state, ...(outcome ? { outcome } : {}), ...(seat ? { agent: seat.agent } : {}) }
  })

  const checks: PhoneRunCheck[] = policy.roles.flatMap((role): PhoneRunCheck[] => {
    if (role.kind !== 'check') return []
    const own = new Set(execution.rounds.filter(round => round.role === role.id).flatMap(round => round.cards))
    const under = running && execution.operations.some(operation => operation.kind === 'check' && operation.card !== null && own.has(operation.card) &&
      (operation.state === 'prepared' || operation.state === 'started'))
    // The check step's own results: the role's name and its exact command. A seat's advisory run of it is never one.
    const latest = records.flatMap(record => {
      const fact = record.fact
      return fact.kind === 'check' && fact.advisory !== true && fact.name === role.id && fact.run === role.check.run && own.has(record.card!.id) ? [{ record, fact }] : []
    }).sort((a, b) => a.record.observedAt - b.record.observedAt).at(-1)
    const base = { name: scrub(role.id, 60) || 'check', command: role.check.run }
    if (!latest) return [{ ...base, state: under ? 'running' : 'not-run', exit: null, commit: null }]
    const { record, fact } = latest
    // About the subject only when it ran at that commit, on a clean checkout the desk proved stayed there.
    const current = subject.commit !== null && fact.at === subject.commit && !fact.dirty && fact.counted !== false && !record.restored
    const state: PhoneRunCheck['state'] = under ? 'running' : !current ? 'stale' : fact.exit === 0 && !fact.timedOut ? 'passed' : 'failed'
    const tail = scrubText(fact.tail.slice(-TAIL), TAIL)
    const outcome = scrub(role.check.exits[String(fact.exit)] ?? role.check.otherwise, 60)
    return [{
      ...base, state, exit: fact.exit, ...(fact.timedOut ? { timedOut: true as const } : {}), ...(outcome ? { outcome } : {}),
      commit: fact.at, at: record.observedAt, ...(tail ? { tail } : {}),
    }]
  })

  // The latest verdict each reviewing seat recorded. A person's own answer (a merge, a drop) is the landing, not a review.
  const bySeat = new Map<string, PhoneRunReview>()
  for (const record of [...records].sort((a, b) => a.observedAt - b.observedAt)) {
    const fact = record.fact
    if (fact.kind !== 'review' || !record.seat) continue
    const seat = facts.seat(fact.by)
    const role = seat?.role ?? execution.rounds.find(round => round.cards.includes(record.card!.id))?.role ?? null
    bySeat.set(fact.by, {
      role: scrub(role ?? '', 60) || 'reviewer',
      reviewer: seat?.agent ?? { name: 'Agent' },
      independent: independent(policy, role),
      verdict: scrub(fact.verdict, 60) || 'recorded',
      approves: approving(policy, role).has(fact.verdict),
      commit: fact.at, at: record.observedAt,
      stale: subject.commit === null || fact.at !== subject.commit || !!record.restored,
    })
  }
  const reviews = [...bySeat.values()]

  // What waits at the desk: a step that is the person's, a Flow step's consent, an answer the Run kept, a stall.
  const desk: PhoneRunNeed[] = []
  for (const round of execution.rounds) {
    if (round.state === 'closed' || !running) continue
    const kind = stepKind(policy, round.role)
    if (kind !== 'person' && kind !== 'host') continue
    for (const id of round.cards) {
      const card = cardOf.get(id)
      if (!card || card.state === 'done' || card.state === 'abandoned') continue
      desk.push({ kind: 'desk', title: scrub(card.title, 120) || 'A step that is yours', detail: 'This step is decided at the computer.' })
    }
  }
  if (execution.keptAnswer && !execution.keptAnswer.canContinue === false) desk.push({ kind: 'desk', title: 'An answer you gave is waiting to be sent again', detail: 'Continue it at the computer.' })
  if (execution.state === 'stalled') desk.push({ kind: 'desk', title: 'The Run stalled', detail: scrub(execution.reason ?? '', 200) || 'Look at it at the computer.' })
  const needs = [...facts.asks, ...desk]

  const merged = execution.rounds.some(round => stepKind(policy, round.role) === 'person' && round.cards.some(id => cardOf.get(id)?.outcome === 'merged'))
  const working = running && execution.rounds.some(round => round.state !== 'closed' && stepKind(policy, round.role) !== 'person' && stepKind(policy, round.role) !== 'host')
  const counted = reviews.filter(review => !review.stale)
  const ready = subject.commit !== null && !working &&
    checks.every(check => check.state === 'passed') &&
    counted.some(review => review.independent && review.approves) && counted.every(review => review.approves)
  const landing: PhoneTeamRun['landing'] = merged ? 'landed' : ready ? 'waiting-for-you' : 'not-ready'

  const state: PhoneRunState = facts.asks.length > 0 ? 'needs-you'
    : landing === 'landed' ? 'done'
    : landing === 'waiting-for-you' ? 'ready'
    : execution.end?.kind === 'stopped' ? 'stopped'
    : working ? 'running'
    : checks.some(check => check.state === 'failed') ? 'checks-failed'
    : counted.some(review => !review.approves) ? 'changes-requested'
    : desk.length > 0 ? 'needs-you'
    : running ? 'running'
    : 'done'

  const by = execution.startedBy
  const startedByName = by?.via === 'phone' ? scrub(by.name ?? '', 40) : ''
  const reason = !running || state === 'needs-you' ? scrub(execution.reason ?? '', 240) : ''
  const branch = subject.branch ? scrub(subject.branch, 120) : ''
  return {
    run: execution.id, team: execution.goal,
    flow: { name: scrub(policy.name, 80) || 'Flow' },
    startedBy: by?.via === 'phone' ? 'phone' : by || execution.intake || execution.requireHeld && !by ? otherOrDesk(execution) : 'desk',
    ...(startedByName ? { startedByName } : {}),
    ...(execution.startedAt !== undefined ? { startedAt: execution.startedAt } : {}),
    ...(!running && execution.currentEndedAt ? { endedAt: execution.currentEndedAt } : {}),
    state, ...(reason ? { reason } : {}),
    needs, steps,
    subject: { commit: subject.commit, ...(branch ? { branch } : {}), candidates: subject.candidates },
    checks, reviews, landing,
  }
}

/** A run that is not a phone's: `other` when another door or a trigger started it, `desk` for the window. */
const otherOrDesk = (execution: FlowExecution): 'desk' | 'other' => execution.startedBy || execution.intake ? 'other' : 'desk'

/** The light form a Team's item carries in the snapshot: the same derivation, so the list and the page agree. */
export const phoneTeamRunLight = (run: PhoneTeamRun): PhoneTeamRunLight =>
  ({ id: run.run, state: run.state, needs: run.needs.length, ...(run.startedBy === 'phone' ? { fromPhone: true as const } : {}) })

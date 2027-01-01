import type {
  EvidenceRecord, FlowExecution, FlowLanded, FlowPolicy, Intent,
  PhoneAgentLabel, PhoneRunCheck, PhoneRunNeed, PhoneRunPathStep, PhoneRunPlan, PhoneRunReview, PhoneRunState, PhoneRunStep, PhoneTeamRun, PhoneTeamRunLight,
} from '@harnessdesk/protocol'
import { UNROUTED_WORDS, endedOnPersonAnswer, landedWords, ruleTitleWords, splitCardTitle, stepName as wordOf, stepsWaitingAgain } from '@harnessdesk/protocol'
import { comparisonMergeOf, runReasonWords, runRound, runStopper, runStory, shownOutcome } from '@harnessdesk/client/views'

import { phoneTeamTitle, scrub, scrubText, scrubTextStrict } from './phone-redact.js'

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
  /** The conversation's phone address if it can be read. */
  readonly session?: string
}

export interface PhoneRunFacts {
  /** The Team's latest run, of the current Flow format. */
  readonly execution: FlowExecution
  /** The Team's board. */
  readonly cards: readonly Pick<Intent, 'id' | 'title' | 'state' | 'role' | 'outcome' | 'blockedBy' | 'blockedReason' | 'handoff' | 'note'>[]
  /** Every fact the desk recorded for the Team, in the order written. */
  readonly records: readonly EvidenceRecord[]
  /**
   * The commit the Run's change is on now, read from git. `commit` is null before a writer has committed, while its
   * checkout holds uncommitted changes, and when `candidates` is not one.
   */
  readonly subject: { readonly commit: string | null; readonly branch: string | null; readonly candidates: number }
  readonly seat: (id: string) => PhoneRunSeat | null
  /** The Lead started this Run. The Run's own record does not say so on the wire, so the host does. */
  readonly lead?: boolean
  /**
   * What seats of the Team wait on the person for: an approval or a question a phone can answer, and (as `desk`) one
   * it cannot.
   */
  readonly asks: readonly PhoneRunNeed[]
  /** The ids of the seats that wait for the person, whether they asked or not, so the step such a seat works on reads as waiting. */
  readonly waiting?: ReadonlySet<string>
  /** What holds up the seat an open card is with, by the card: its replies are held, its agent is at its limit or not added. */
  readonly holds?: ReadonlyMap<number, string>
  /** The cards of plugin steps whose question to the person is open now. That one was once asked says nothing of now. */
  readonly consents?: ReadonlySet<number>
  /** What of the Run's own is already on the branch the person's open step would merge into (#2932). */
  readonly landed?: FlowLanded | null
}

const STEPS = 40
const LINKS = 120
const COMMAND = 400
/** The words a recorded verdict approves with. */
const APPROVES = new Set(['approve', 'approved'])

const policyOf = (execution: FlowExecution): FlowPolicy | null => execution.document.format === 'agents' ? execution.document.flow : null

/** Whether the Flow declares the role independent of a role that writes. */
const independent = (policy: FlowPolicy, roleId: string | null): boolean => {
  const role = policy.roles.find(one => one.id === roleId)
  if (role?.kind !== 'agent') return false
  return role.independentOf.some(other => { const named = policy.roles.find(one => one.id === other); return named?.kind === 'agent' && named.grant !== 'read' })
}

/**
 * Whether a recorded verdict approves. The word must be the plain one, `approve` (or `approved`): a Flow may name any
 * word and route on it, and a request for changes that a rule also guards with evidence is still not an approval.
 * Where the Flow hands the reviewed work to a person on recorded evidence, the word must also be the one that rule
 * requires. A Flow whose approving word is its own invention reads as not approved here, and is settled at the desk.
 */
const approves = (policy: FlowPolicy, roleId: string | null, verdict: string): boolean => {
  if (!APPROVES.has(verdict)) return false
  const handOver = new Set<string>()
  for (const rule of policy.rules) {
    if (rule.on !== roleId || policy.roles.find(one => one.id === rule.then.role)?.kind !== 'person') continue
    for (const guard of rule.when?.evidence ?? []) if ('review' in guard) handOver.add(guard.review)
  }
  return handOver.size === 0 || handOver.has(verdict)
}

/**
 * Whether one of a person's step's answers lands the change: `merged`, or a word the Flow lists as an ending for that
 * step (`complete`) and routes nowhere. The engine reads its rules before `complete`, so a word a rule takes up is not
 * an ending whatever the list says.
 */
const landsChange = (policy: FlowPolicy, roleId: string): boolean => {
  const role = policy.roles.find(one => one.id === roleId)
  if (role?.kind !== 'person') return false
  const routed = (word: string): boolean => policy.rules.some(rule => rule.on === roleId &&
    (!(rule.when?.every?.length || rule.when?.any?.length) || !!rule.when.every?.includes(word) || !!rule.when.any?.includes(word)))
  return role.outcomes.some(word => word === 'merged' || ((policy.complete?.[roleId] ?? []).includes(word) && !routed(word)))
}

/**
 * The words by which an agent says its work was finished or approved, as the agents this desk ships with say it, and
 * the words by which they say no. A Run that settled on an agent's last word waits to be merged only when that word
 * says finished or approved, or is a word of the Flow's own that the Flow lists as an ending of that step
 * (`complete`). A word that refuses never does, listed or not; nor does a word the reading cannot judge.
 */
const FINISHED: ReadonlySet<string> = new Set(['approve', 'approved', 'agreed', 'committed', 'done', 'gathered', 'merged', 'met', 'picked', 'published'])
const REFUSING: ReadonlySet<string> = new Set(['refused', 'request-changes', 'disagree', 'neither', 'not-met'])
const endsWell = (policy: FlowPolicy, roleId: string, word: string): boolean =>
  FINISHED.has(word) || (!REFUSING.has(word) && (policy.complete?.[roleId] ?? []).includes(word))

const stepKind = (policy: FlowPolicy, roleId: string): PhoneRunStep['kind'] => {
  const kind = policy.roles.find(one => one.id === roleId)?.kind
  return kind === 'agent' || kind === 'check' || kind === 'person' ? kind : 'host'
}

/** A step's name as the desk's own drawing says it: `test_review` is "Test review". */
const stepName = (id: string): string => wordOf(scrub(id, 60)) || 'Step'

const personTitle = (title: string): string => scrub(splitCardTitle(title).title, 80)

/** Before a step opens, name its action only if all ways to it use the same words. */
const plannedPersonTitle = (policy: FlowPolicy, role: string): string | undefined => {
  const titles = new Set([policy.seed, ...policy.rules.map(rule => rule.then)]
    .filter(step => step.role === role).map(step => ruleTitleWords(step.title)))
  const title = titles.size === 1 ? titles.values().next().value : undefined
  return title && !title.includes('{{') ? personTitle(title) || undefined : undefined
}

/** The word on the way from one step to the next: the answers that take it, and nothing where the rule names none. */
const linkWord = (when: FlowPolicy['rules'][number]['when']): string => {
  const outcomes = [...new Set([...(when?.every ?? []), ...(when?.any ?? [])])]
  return outcomes.length ? scrub(`${outcomes.join(' / ')}${when?.findings ? ' + findings left open' : ''}`, 120) : ''
}

/**
 * The Flow's steps and what leads to what, so a page can draw the ones that have not opened. Only names, kinds, how
 * many work on a step, what a person decides and the answers that route it. A Flow over the limits
 * has no plan at all, since part of one would be drawn as the whole.
 */
const planOf = (policy: FlowPolicy): PhoneRunPlan | null => {
  if (policy.roles.length > STEPS || policy.rules.length > LINKS) return null
  const at = new Map(policy.roles.map((role, index) => [role.id, index]))
  const start = at.get(policy.seed.role)
  if (start === undefined) return null
  return {
    steps: policy.roles.map(role => {
      const listed = role.kind === 'agent' ? Math.max(role.uses.length, role.seats.length) : 0
      const count = role.kind === 'agent' ? listed > 1 ? listed : Math.max(1, role.count ?? 1) : 1
      const title = role.kind === 'person' ? plannedPersonTitle(policy, role.id) : undefined
      return { name: title ?? stepName(role.id), kind: stepKind(policy, role.id), ...(count > 1 ? { count } : {}) }
    }),
    links: policy.rules.flatMap(rule => {
      const from = at.get(rule.on), to = at.get(rule.then.role), word = linkWord(rule.when)
      return from === undefined || to === undefined ? [] : [{ from, to, ...(word ? { word } : {}) }]
    }),
    start,
  }
}

/**
 * Where each step of the Flow stands, by the rule the desk's own drawing and its Teams board follow (`flowOverlay` in
 * the window's code), so a Team never reads one way there and another here. A step that opened more than once is read
 * from its latest round. The desk's `stopping` is a detail of a live conversation and reads as `stopped`.
 */
const pathOf = (policy: FlowPolicy, facts: PhoneRunFacts): PhoneRunPathStep[] => {
  const { execution } = facts
  const cardOf = new Map(facts.cards.map(card => [card.id, card]))
  const over = (card: PhoneRunFacts['cards'][number] | undefined): boolean => card?.state === 'done' || card?.state === 'abandoned'
  const running = execution.state === 'running', ended = execution.state === 'settled' || execution.state === 'stopped'
  const checking = new Set(execution.operations.flatMap(one =>
    one.kind === 'check' && one.state === 'started' && one.card !== null && cardOf.has(one.card) && !over(cardOf.get(one.card)) ? [one.card] : []))
  const again = stepsWaitingAgain(execution, facts.cards)
  const stateOf = (role: FlowPolicy['roles'][number]): PhoneRunPathStep['state'] => {
    const visits = execution.rounds.filter(round => round.role === role.id)
    const latest = visits.at(-1)
    // Sent back and not opened again reads as not reached; a check being run again is at work.
    if (!latest || again.has(role.id) && !(role.kind === 'check' && visits.some(one => one.cards.some(id => checking.has(id))))) return 'future'
    if (role.kind === 'job' || role.kind === 'consent') {
      const events = (execution.steps ?? []).filter(event => event.role === role.id && latest.cards.includes(event.card))
      const last = events.findLast(event => event.phase === 'terminal')
      if (last?.phase === 'terminal') return last.output.outcome === 'yes' || last.output.outcome === 'succeeded' ? 'done' : 'stopped'
      if (latest.cards.some(id => facts.consents?.has(id))) return 'waiting'
      return ended ? 'stopped' : running ? 'working' : 'blocked'
    }
    // A check run again works on a card whose round had closed.
    const round = role.kind === 'check' ? visits.findLast(one => one.cards.some(id => checking.has(id))) ?? latest : latest
    const held = round.cards.map(id => cardOf.get(id))
    const active = held.some(card => card && !over(card) && (role.kind === 'check' ? checking.has(card.id) : card.state === 'claimed'))
    if (!running && (active || held.some(card => card?.state === 'claimed'))) return 'stopped'
    const answered = held.length > 0 && held.every(over)
    if (ended) return answered ? 'done' : 'stopped'
    if (round.state === 'waiting-evidence') return 'blocked'
    if (!(running && active) && (round.state === 'closed' || answered)) return 'done'
    if (role.kind === 'agent' && round.state === 'running' && round.seats.some(seat => facts.waiting?.has(seat))) return 'waiting'
    if (role.kind === 'person') return held.some(card => card && (card.state === 'open' || card.state === 'claimed' ||
      (card.blockedBy === 'hand' && !!card.blockedReason?.trim()))) ? 'waiting' : 'blocked'
    return running ? 'working' : 'blocked'
  }
  return policy.roles.slice(0, STEPS).map(role => {
    const last = role.kind === 'person' ? execution.rounds.findLast(round => round.role === role.id) : undefined
    const recorded = last?.cards.map(id => cardOf.get(id)?.title).find(Boolean)
    const title = recorded ? personTitle(recorded) : role.kind === 'person' ? plannedPersonTitle(policy, role.id) : undefined
    return { name: title || stepName(role.id), state: stateOf(role) }
  })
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

  // The engine opens a round only once the one before it was decided: every card of that one answered or abandoned,
  // and a rule held. So a round that a later one followed was settled by the Flow itself, whatever its cards read.
  const lastRound = execution.rounds.at(-1)
  const plan = planOf(policy)
  const steps: PhoneRunStep[] = execution.rounds.slice(-STEPS).map(round => {
    const kind = stepKind(policy, round.role)
    const outcomes = [...new Set(round.cards.flatMap(id => { const card = cardOf.get(id), word = card && shownOutcome(card, kind === 'person'); return word ? [word] : [] }))]
    // A step is done when its cards were answered, or the Flow went on past it. A Run that stopped closes every
    // round, so the last one, left unanswered there, reads as stopped, never as done.
    const complete = round !== lastRound || round.cards.every(id => { const card = cardOf.get(id); return card?.state === 'done' && !!card.outcome })
    const state: PhoneRunStep['state'] = round.state === 'closed' && (complete || running) ? 'done' : !running ? 'stopped' : round.state === 'waiting-evidence' ? 'waiting' : 'running'
    const seat = kind === 'agent' && round.seats.length === 1 ? facts.seat(round.seats[0]!) : null
    const outcome = scrub(outcomes.join(', '), 60)
    const at = plan ? policy.roles.findIndex(role => role.id === round.role) : -1
    const card = kind === 'agent' || kind === 'person' ? round.cards.map(id => cardOf.get(id)?.title).find(Boolean) : undefined
    const title = card ? (kind === 'agent' ? phoneTeamTitle(card) : personTitle(card)) : undefined
    return { n: round.n, ...(at >= 0 ? { at } : {}), role: scrub(round.role, 60) || 'step', ...(title ? { title } : {}), kind, state,
      ...(outcome ? { outcome } : {}), ...(seat ? { agent: seat.agent } : {}), ...(seat?.session ? { session: seat.session } : {}) }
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
    // Read tier, and a Run the window started may run any command: a path or a key in it is not sent.
    const base = { name: scrub(role.id, 60) || 'check', command: scrubTextStrict(role.check.run, COMMAND) }
    if (!latest) return [{ ...base, state: under ? 'running' : 'not-run', exit: null, commit: null }]
    const { record, fact } = latest
    // About the subject only when it ran at that commit, on a clean checkout the desk proved stayed there.
    const current = subject.commit !== null && fact.at === subject.commit && !fact.dirty && fact.counted !== false && !record.restored
    const state: PhoneRunCheck['state'] = under ? 'running' : !current ? 'stale' : fact.exit === 0 && !fact.timedOut ? 'passed' : 'failed'
    // What it printed stays on the desk. A phone is told whether it passed, at which commit, and the command it ran.
    const outcome = scrub(role.check.exits[String(fact.exit)] ?? role.check.otherwise, 60)
    return [{
      ...base, state, exit: fact.exit, ...(fact.timedOut ? { timedOut: true as const } : {}), ...(outcome ? { outcome } : {}),
      commit: fact.at, at: record.observedAt,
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
      approves: approves(policy, role, fact.verdict),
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
      // A plugin's step waits for the person while its question is open, and works on its own the rest of the time.
      if (kind === 'host' && !facts.consents?.has(id)) continue
      const there = kind === 'person' && facts.landed ? `${scrub(landedWords(facts.landed), 160)} ` : ''
      desk.push({ kind: 'desk', title: scrub(card.title, 120) || 'A step that is yours', detail: `${there}This step is decided at the computer.` })
    }
  }
  if (execution.keptAnswer) desk.push({ kind: 'desk', title: 'An answer you gave is waiting to be sent again', detail: 'Continue it at the computer.' })
  if (execution.state === 'stalled') desk.push({ kind: 'desk', title: 'The Run stalled', detail: scrub(execution.reason ?? '', 200) || 'Look at it at the computer.' })
  const answerable = facts.asks.filter(need => need.kind !== 'desk')
  const needs = [...facts.asks, ...desk]

  const landings = execution.rounds.flatMap(round => stepKind(policy, round.role) === 'person' ? round.cards : []).flatMap(id => {
    const card = cardOf.get(id)
    const receipt = card && comparisonMergeOf(execution.id, [card])
    return receipt ? [receipt] : []
  })
  const merged = landings.length > 0
  // Approved on the branch the Team worked on: the change is where it belongs, and nobody merged anything.
  const inPlace = merged && landings.every(receipt => receipt.already === true)
  // A round of agents or a check with a card nobody answered left work undone: a reviewer that had not spoken, a
  // repair that was asked for and not made. Stopped or stalled there, the Run is not ready, whatever was recorded
  // before. It is read from the cards, which keep their answers: a Run that stops has every round marked closed,
  // answered or not, so a round's own state says nothing about that. Only the last round's cards are read that way.
  // An earlier round was settled by the Flow when it opened the next: a card the person abandoned there, with the
  // Flow going on without that seat, leaves nothing undone, and reading it would hold the Run at not ready for good.
  const answered = (id: number): boolean => { const card = cardOf.get(id); return card?.state === 'done' && !!card.outcome }
  const unsettled = execution.rounds.some(round => stepKind(policy, round.role) !== 'person' && stepKind(policy, round.role) !== 'host' &&
    (round.state !== 'closed' || (round === lastRound && !round.cards.every(answered))))
  const working = running && unsettled
  const counted = reviews.filter(review => !review.stale)
  // The three facts are about one commit. Whether that commit waits for its person is the Flow's to say, so ready is
  // not what is left when nothing speaks against it. It is said in two cases, and in no other.
  //
  //  1. The Run is running and the Flow has opened a step of the person's that is still open: a card of it is neither
  //     done nor abandoned, and none is answered. And one of that step's answers lands the change (`landsChange`): a
  //     step whose only answer sends the work on is something the Run needs, not a change waiting to be merged.
  //  2. The engine settled the Run after a round that was an agent's, a check's or a plugin's, and every card of it
  //     was answered. The engine read every rule there and fired none, so nothing is owed. Where that round was an
  //     agent's, its last word must say the work was finished or approved, or be an ending the Flow lists that does
  //     not refuse (`endsWell`), however the engine named the ending.
  //
  // A Run that was stopped or stalled did not end by itself and waits for nobody: it says stopped or stalled, whatever
  // its checks and reviews say. So does one whose person abandoned their card, or answered it in the round that ended
  // the Run with anything but a merge, and one a plugin's step ended. An answer of theirs in an earlier round, which
  // the Flow went on from, declines nothing.
  const lastKind = lastRound ? stepKind(policy, lastRound.role) : null
  const lastCards = lastRound?.cards ?? []
  const open = (id: number): boolean => { const card = cardOf.get(id); return card !== undefined && card.state !== 'done' && card.state !== 'abandoned' }
  // However the engine settled it. With no rule and no list of endings for its last step, the engine ends a Run as
  // complete whatever the word was; and a word a person gave at the desk for an agent's card records no review.
  const refused = lastKind === 'agent' && !lastCards.every(id => endsWell(policy, lastRound!.role, cardOf.get(id)?.outcome ?? ''))
  // A check that ended the Run on an answer no step follows leaves it with nowhere to go, however its results read.
  const stranded = execution.end?.kind === 'unrouted' && lastKind === 'check'
  const handed = (running && lastKind === 'person' && lastCards.some(open) && !lastCards.some(answered) && landsChange(policy, lastRound!.role)) ||
    (execution.state === 'settled' && !stranded && lastKind !== null && lastKind !== 'person' && lastCards.length > 0 && lastCards.every(answered) && !refused)
  // A round before the last that is not closed is work under way, whoever's step it is but the person's.
  const earlier = execution.rounds.some(round => round !== lastRound && round.state !== 'closed' && stepKind(policy, round.role) !== 'person')
  const ready = subject.commit !== null && handed && !earlier && !unsettled &&
    checks.every(check => check.state === 'passed') &&
    counted.some(review => review.independent && review.approves) && counted.every(review => review.approves)
  const landing: PhoneTeamRun['landing'] = merged ? 'landed' : ready ? 'waiting-for-you' : 'not-ready'

  const state: PhoneRunState = answerable.length > 0 ? 'needs-you'
    : landing === 'landed' ? 'done'
    : landing === 'waiting-for-you' ? 'ready'
    : execution.end?.kind === 'stopped' ? 'stopped'
    : working ? 'running'
    : checks.some(check => check.state === 'failed') ? 'checks-failed'
    : stranded ? 'needs-you'
    : counted.some(review => !review.approves) ? 'changes-requested'
    : needs.length > 0 ? 'needs-you'
    : running ? 'running'
    : 'done'

  const by = execution.startedBy
  const startedByName = by?.via === 'phone' ? scrub(by.name ?? '', 40) : ''
  const stopper = runStopper(execution.end)
  const stoppedByName = scrub(stopper?.name ?? '', 40)
  // Where an answer no step follows ended it, the host's reason is its own record, with rule ids and card numbers:
  // `why` tells it instead.
  const reason = execution.end?.kind !== 'unrouted' && (!running || state === 'needs-you') ? scrub(execution.reason ?? '', 240) : ''
  // What is ready or landed waits for its person or for nobody, and `landing` says so.
  const why = landing === 'not-ready' ? scrubTextStrict(whyItStands(facts) ?? '', WHY_LIMIT) : ''
  const round = runRound(execution)
  const branch = subject.branch ? scrub(subject.branch, 120) : ''
  return {
    run: execution.id, team: execution.goal,
    flow: { name: scrub(policy.name, 80) || 'Flow' },
    startedBy: by?.via === 'phone' ? 'phone' : by || execution.intake || facts.lead ? 'other' : 'desk',
    ...(startedByName ? { startedByName } : {}),
    ...(execution.startedAt !== undefined ? { startedAt: execution.startedAt } : {}),
    ...(!running && execution.currentEndedAt ? { endedAt: execution.currentEndedAt } : {}),
    state, ...(reason ? { reason } : {}), ...(why ? { why } : {}), ...(round && round.of !== null ? { round: { now: round.now, of: round.of } } : {}),
    ...(stopper ? { stoppedBy: stopper.who, ...(stoppedByName ? { stoppedByName } : {}) } : {}),
    needs, path: pathOf(policy, facts), ...(plan ? { plan } : {}), steps,
    subject: { commit: subject.commit, ...(branch ? { branch } : {}), candidates: subject.candidates },
    checks, reviews, landing, ...(inPlace ? { landedInPlace: true as const } : {}),
  }
}

const WHY_LIMIT = 600
/**
 * Why a Run stands still, in the words the window has for it (`runStory`, `runReasonWords`), or null. A stall, a budget
 * that ran out, an answer no rule follows, a plugin's step that ended it and a stop somebody else made each have one.
 * So does a Run that says it is running and waits: for its findings, a checkout, evidence, a trigger on hold, or a
 * seat that is held up (`holds`). The person's own stop has none, `stoppedBy` says it; nor has a step of theirs or a
 * request, whose words are in `needs`.
 */
const whyItStands = ({ execution, cards, holds }: PhoneRunFacts): string | null => {
  const words = (reason: string): string => runReasonWords(reason, execution.document.flow.rules)
  // What a check printed stays on this computer, so the story is told from cards that do not carry it: a card keeps
  // its context only where it is the person's own step, whose receipt says what they merged.
  const theirs = new Set(execution.rounds.flatMap(round => execution.document.flow.roles.some(role => role.id === round.role && role.kind === 'person') ? round.cards : []))
  const story = runStory({ execution, cards: cards.map(card => theirs.has(card.id) ? card : { ...card, handoff: null, note: null }), reasonWords: words })
  if (execution.state !== 'running') return story.state === 'done' ? null
    : endedOnPersonAnswer(execution) ? `${story.title}. ${story.detail ?? ''}`
    // An answer no step follows says what happened in its title.
    : story.unrouted?.status === UNROUTED_WORDS['check-failed'] ? `${story.title} Its output is on the computer.\n${story.detail ?? ''}`
    : story.unrouted ? `${story.title}\n${story.detail ?? ''}` : story.detail
  if (story.state === 'needs-you') return story.detail
  const last = execution.rounds.at(-1)?.state
  const waits = execution.intake?.heldFor ?? (last === 'waiting-evidence' || last === 'opening' ? execution.reason : null)
  if (waits) return words(waits)
  // Its seat stands still while the Run goes on: the card's own words first, as on the seat's row in the window.
  for (const round of execution.rounds) {
    const left = round.state === 'running' ? cards.filter(card => round.cards.includes(card.id) && card.state !== 'done' && card.state !== 'abandoned') : []
    const held = left.find(card => card.blockedBy === 'hand' && card.blockedReason?.trim())?.blockedReason ?? left.map(card => holds?.get(card.id)).find(Boolean)
    if (held) return `${stepName(round.role)}: ${held}`
  }
  return null
}

/** A sentence of the desk's with nothing in it but the way to Run again, by the button's name as it is written. */
const ONLY_RUN_AGAIN = /^(?:(?:Next: c|C)hoose Run again(?: to go on)?|Wrap the Team, or Run again from the first step)[.!?]?$/
/** What can be done after an answer no step follows, which a device that acts on nothing here is told differently. */
const NEXT_AT_DESK = /^Run again from the first step, or decide the task yourself on the Board\.$/
/**
 * `why` for a device that is not offered Run again: the words that send its person there are left out, and the rest of
 * their sentence stays. Anyone else's words are never the button's name, and with nothing left it is said whole.
 */
export const withoutRunAgain = (why: string): string => why.split('\n').flatMap(line => {
  if (NEXT_AT_DESK.test(line)) return ['This goes on at the computer.']
  const said = line.split(/(?<=[.!?][”"’)]?)\s+/)
  const left = said.flatMap(one => ONLY_RUN_AGAIN.test(one) ? [] : [one
    .replace(/,? (?:(?:then|and) choose|or) Run again(?: to go on| from the first step)?(?=[.!?]?$)/, '')
    .replace(/^Run again from the first step, or (.)/, (_, next: string) => next.toUpperCase())])
  return left.length === said.length && left.every((one, at) => one === said[at]) ? [line] : left.length ? [left.join(' ')] : []
}).join('\n') || why

/** The light form a Team's item carries in the snapshot: the same derivation, so the list and the page agree. */
export const phoneTeamRunLight = (run: PhoneTeamRun): PhoneTeamRunLight =>
  ({ id: run.run, state: run.state, needs: run.needs.length, ...(run.path ? { path: run.path } : {}), ...(run.startedBy === 'phone' ? { fromPhone: true as const } : {}) })

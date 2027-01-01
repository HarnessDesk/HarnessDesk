import {
  WAITING_FINDINGS,
  WAITING_EXCEPTION,
  WAITING_LEDGER,
  NO_COMMITTED_CHANGE,
  checkPassed,
  ciVerdict,
  type EvidenceRecord,
  type EvidenceView,
  type FlowEvidenceGuard,
  type FlowRoundState,
  type ReviewCandidate,
  type ReviewInput,
  type ReviewTargetBinding,
  type SeatId,
} from '@harnessdesk/protocol'

import { AGAINST_LIMIT, evidenceRecordOf, isSha, mintId } from './evidence/records.js'
import type { TeamCallScope } from './team.js'

/**
 * A review's `against` list, checked and normalized by the exact rule
 * `lineOf`'s `review` case enforces when it reads one back — the same
 * predicate (`isSha`) and the same limit (`AGAINST_LIMIT`), imported from
 * where the reader keeps them, so a write-time refusal here and a read-time
 * skip there can never drift apart. `isSha` accepts either a SHA-1 (40 hex
 * characters) or a SHA-256 (64) repository's id — this names no fixed length
 * — and reads it lower case, exactly as git prints one, so an id copied from
 * a tool that prints it upper case is lowered before the check and stored
 * that way, rather than refused for a difference that carries no meaning.
 * What this refuses can never become a line the reader would silently skip
 * forever (#1029).
 */
const normalizedAgainst = (against: readonly string[] | undefined): readonly string[] | undefined => {
  if (against === undefined) return undefined
  if (against.length > AGAINST_LIMIT) {
    throw new Error(`against must name at most ${AGAINST_LIMIT} revisions; got ${against.length}.`)
  }
  return against.map((value, i) => {
    const lower = typeof value === 'string' ? value.toLowerCase() : value
    if (!isSha(lower)) {
      throw new Error(`against[${i}] must be a full commit id (run \`git rev-parse <rev>\` to get one); got a value that is not one.`)
    }
    return lower
  })
}

/** What `record` says when the reader would refuse some other field of an otherwise-built review — never a bad `against`, which is already refused by name before this is reached. */
const UNREADABLE_REVIEW = 'This review could not be recorded in a form the ledger reads.'

/**
 * Evidence guards: what a finished round's rule may read to decide whether to
 * move on, and the one narrow way a judgment becomes evidence.
 *
 * Every function here reads what the desk already observed — the evidence
 * store's append-only facts, each bound to the revision it was true at — and
 * never a message or a card's own `outcome`. A guard that cannot yet tell
 * waits; one with a fresh contradicting fact says so, so an explicit failure
 * route can fire; nothing here invents a revision or promotes a claim into a
 * fact.
 */

// -------------------------------------------------------------- the subject

/*
 * How a fact comes to speak for a finished round — the one invariant every
 * guard kind below obeys, and the one `FlowExecutions` builds its context to:
 *
 * 1. A guard judges subjects, never Seats. A subject is a revision: the head
 *    of a card that could change files (its binding's grant is above read)
 *    and does not judge (its Agent does not produce reviews), found by
 *    walking back from the finished round's own cards along `dependsOn` to
 *    the nearest such round — the finished round itself when it is one. A
 *    judge's or a reviewer's own checkout is never a subject, whatever its
 *    grant: a review is always of what the reviewer depends on. A
 *    writer whose checkout has no clean head right now is `unsettled`: it
 *    waits, and is never quietly left out.
 * 2. The facts that may speak for a subject are those filed on a card of that
 *    walk — the finished round's own cards (its checks, its reviews), every
 *    round between, and the subjects' own cards (what the desk observed about
 *    them: diff, pull request, CI, whose `round` is null). Card membership,
 *    not the round number a fact carries, is what scopes it to this run.
 * 3. A fact speaks for a subject only at the subject's own revision
 *    (`check.at`, `ci.at`, `review.at`, `pr.head`, `diff.to`), only while it
 *    is fresh, and only if this desk observed it (never a restored one).
 * 4. Each question — a check by its exact command, CI, a pull request by its
 *    number, the diff, a review by the Seat that wrote it — is decided by its
 *    last observation in append order: a later failure defeats an earlier
 *    pass, and a last observation that has gone stale waits.
 * 5. Every subject must pass every guard, unless the rule's review guards
 *    single out one subject every required reviewer chose; then that subject
 *    alone is judged by the rest. Required reviewers are the finished round's
 *    own Seats.
 *
 * A durable append wakes these guards. A run waiting on a pull request also
 * re-reads them after its branch look, even when the facts did not change.
 */

/** One candidate this guard judges: a writer's card, the round it belongs to, and the observed revision to judge it at. */
export interface FlowSubject {
  readonly card: number
  readonly round: number
  readonly checkout: { readonly cwd: string; readonly branch: string | null }
  readonly at: string
  readonly reviewTarget?: ReviewTargetBinding
  /** Agent name that held the attempt, used by a person's candidate chooser. */
  readonly holder?: string
  /** A named attempt branch offered while the shared checkout is on another branch. */
  readonly offBranch?: true
}

/** What a finished round's rule sees: its subjects, the cards whose facts may speak for them, and those facts. */
export interface FlowEvidenceContext {
  readonly goal: string
  readonly finished: FlowRoundState
  readonly subjects: readonly FlowSubject[]
  /** Writers in the closure with no clean head right now, and why: each one waits rather than being dropped. */
  readonly unsettled: readonly { readonly card: number; readonly why: string; readonly checkout?: FlowSubject['checkout']; readonly dirty?: true }[]
  /** Every card of the dependency walk: the finished round's own, those between, and the subjects'. */
  readonly cards: readonly number[]
  /** The Seats whose reviews a `review` guard needs: the finished round's own. */
  readonly reviewers: readonly string[]
  readonly facts: readonly EvidenceView[]
  readonly outcomes: readonly (string | null)[]
}

export type FlowGuardResult =
  | { readonly state: 'matched'; readonly evidence: readonly string[]; readonly subjects: readonly FlowSubject[] }
  /** `reason`, when there is one, says which fact contradicted the guard — for a run that ends on it. */
  /** `unchanged`: the card a `diff:` guard failed at, because it has no committed change. */
  | { readonly state: 'no-match'; readonly reason?: string; readonly unchanged?: number }
  | { readonly state: 'waiting'; readonly reason: string; readonly pullRequest?: { readonly subject: FlowSubject; readonly state: 'open' | 'merged' } }

export const MISSING_EVIDENCE = 'The evidence this card needs is missing or ambiguous. Observe it again.'
export const AMBIGUOUS_REVIEWS = 'These reviews name different revisions. Ask for one revision before continuing.'
export const NO_SUBJECT = 'Nothing in this step’s history changed any files, so there is no revision to judge.'
const WAITING_CHECK = 'Waiting for a passing check at this revision.'
const WAITING_CI = 'Waiting for CI to go green at this revision.'
const WAITING_REVIEW = 'Waiting for a structured review at this revision.'
const WAITING_DIFF = 'Waiting for an observed diff at this revision.'

// ----------------------------------------------------------------- chooseFact

/** One observation of one logical question, in canonical append order — never sorted by wall clock or id. */
export interface FactChoice {
  readonly id: string
  /** The question it answers: `check`, `ci`, `diff`, `pr:<number>`, `review:<seat>`. */
  readonly question: string
  readonly at: string
  readonly fresh: boolean
  /** Null when it is not a verdict yet: CI still running, a pull request still open when another state is wanted. */
  readonly passed: boolean | null
  readonly reviewTarget?: ReviewTargetBinding
  readonly checkout?: EvidenceRecord['checkout']
}

/**
 * The last observation of one question at one revision, judged. `pass` and
 * `fail` only for a fresh last observation; anything else — none at all, a
 * last one gone stale, one that is not a verdict yet — is `missing`, which
 * waits and never falls through to a later rule.
 */
export function chooseFact(
  facts: readonly FactChoice[],
  scope: { readonly question: string; readonly at: string; readonly reviewTarget?: ReviewTargetBinding },
): { readonly state: 'pass' | 'fail'; readonly fact: FactChoice } | { readonly state: 'missing' } {
  const latest = facts.filter((fact) => fact.question === scope.question && fact.at === scope.at).at(-1)
  if (!latest || !latest.fresh || latest.passed === null) return { state: 'missing' }
  if (scope.reviewTarget && !sameReviewTarget(scope.reviewTarget, latest.reviewTarget)) return { state: 'missing' }
  return { state: latest.passed ? 'pass' : 'fail', fact: latest }
}

// -------------------------------------------------------------- renderEvidence

const EVIDENCE_FIELD = /^(check\.(at|name|exit)|ci\.at|review\.(at|short|branch|verdict|by)|pr\.(head|number)|diff\.(from|to))$/

/** How many characters of a commit id `review.short` keeps: git's own default abbreviation. */
const SHORT_SHA = 7
/** `review.branch` for a review read on a checkout with no branch, so a card can still name where it was. */
const DETACHED = 'a detached HEAD'

/**
 * One-pass field substitution: `{{evidence.check.at}}` and the like, from a
 * flat map of already-resolved values. One level deep, no expressions, no
 * arrays, no computed access, no recursive substitution — a resolved value
 * that itself contains `{{` is inserted as literal bytes, never fed back
 * through this or any other pass.
 */
export function renderEvidence(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{\s*evidence\.([^{}]*?)\s*\}\}/g, (_whole, path: string) => evidenceField(path, values))
}

const evidenceField = (path: string, values: Readonly<Record<string, string>>): string => {
  if (!EVIDENCE_FIELD.test(path)) throw new Error('This evidence field is not supported. Use one kind and one field.')
  if (!Object.hasOwn(values, path)) throw new Error(MISSING_EVIDENCE)
  return values[path]!
}

/**
 * A v2 card's title or detail: its ordinary slots and its evidence fields, in
 * one pass over the template. Neither kind of value is ever read again as a
 * template, so an input or a fact that itself says `{{...}}` stays literal.
 * An unknown ordinary slot stays as written; an evidence field this rule has
 * no single value for refuses, so a merge card never names a guessed revision.
 */
export function renderCardTemplate(
  template: string,
  vars: Readonly<Record<string, string>>,
  evidence: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (whole, name: string) =>
    name.startsWith('evidence.') ? evidenceField(name.slice('evidence.'.length), evidence)
      : Object.hasOwn(vars, name) ? vars[name]! : whole)
}

/** Whether a template names any evidence field at all — the only case a card needs its round's facts read. */
export const namesEvidence = (template: string | null | undefined): boolean => /\{\{\s*evidence\./.test(template ?? '')

/**
 * The template values a set of facts supports: each field only when every
 * fact of its kind agrees on it. Two reviews naming two revisions give no
 * `review.at` at all rather than the first or the last of them.
 * `review.short` and `review.branch` are the host's own reading of the same
 * review: its commit abbreviated, and the branch its checkout was on.
 */
export function evidenceValues(records: readonly EvidenceRecord[]): Readonly<Record<string, string>> {
  const seen = new Map<string, Set<string>>()
  const put = (path: string, value: string | number | null): void => {
    if (value === null) return
    const set = seen.get(path) ?? new Set<string>()
    set.add(String(value))
    seen.set(path, set)
  }
  for (const { fact, checkout } of records) {
    if (fact.kind === 'check' && fact.advisory) continue
    if (fact.kind === 'check') { put('check.at', fact.at); put('check.name', fact.name); put('check.exit', fact.exit) }
    else if (fact.kind === 'ci') put('ci.at', fact.at)
    else if (fact.kind === 'review') {
      put('review.at', fact.at); put('review.short', fact.at.slice(0, SHORT_SHA)); put('review.verdict', fact.verdict); put('review.by', fact.by)
      put('review.branch', checkout ? checkout.branch ?? DETACHED : null)
    }
    else if (fact.kind === 'pr') { put('pr.head', fact.head); put('pr.number', fact.number) }
    else if (fact.kind === 'diff') { put('diff.from', fact.from); put('diff.to', fact.to) }
  }
  const out: Record<string, string> = {}
  for (const [path, values] of seen) if (values.size === 1) out[path] = [...values][0]!
  return out
}

// ---------------------------------------------------------------- the guard

const waitingFor = (guard: FlowEvidenceGuard, subject: FlowSubject): Extract<FlowGuardResult, { state: 'waiting' }> => {
  if ('pr' in guard) {
    const { branch } = subject.checkout
    const action = branch === null
      ? `Card #${subject.card} finished on a detached revision. Start the run on a branch that can have a pull request.`
      : guard.pr === 'open' ? `Push ${branch} and open a pull request for it.`
        : `Merge the pull request for ${branch}. Push the branch and open one first if needed.`
    return { state: 'waiting', pullRequest: { subject, state: guard.pr },
      reason: branch === null ? action : `${action} The run continues when the desk sees it ${guard.pr} at this revision.` }
  }
  return { state: 'waiting', reason: 'check' in guard ? WAITING_CHECK : 'ci' in guard ? WAITING_CI : 'review' in guard ? WAITING_REVIEW : WAITING_DIFF }
}

/** What a fresh, explicit contradiction of one guard at one subject was, in words. */
const failedFor = (guard: FlowEvidenceGuard, subject: FlowSubject): string =>
  'check' in guard ? `the check "${guard.check}" did not pass at card #${subject.card}'s revision`
    : 'ci' in guard ? `CI did not go green at card #${subject.card}'s revision`
      : 'pr' in guard ? `the pull request at card #${subject.card}'s revision is not ${guard.pr}`
          : `card #${subject.card}'s ${NO_COMMITTED_CHANGE}, so there is no diff`

/**
 * The facts this context lets speak (rule 2 and 3's scope: a card of the
 * walk, observed here), reduced to the questions this guard kind asks, in
 * append order. Freshness is carried, not filtered, so a stale last
 * observation still hides an older fresh one (rule 4).
 */
const choicesFor = (guard: FlowEvidenceGuard, context: FlowEvidenceContext): FactChoice[] => {
  const cards = new Set(context.cards)
  const out: FactChoice[] = []
  for (const view of context.facts) {
    const { record } = view
    if (record.restored || record.card?.board !== context.goal || !cards.has(record.card.id)) continue
    const fact = record.fact
    // A Seat's own `run_check` informs its review and is never a rule's evidence, for or against (#1082).
    if (fact.kind === 'check' && fact.advisory) continue
    const fresh = view.freshness.state === 'fresh'
    const one = (question: string, at: string, passed: boolean | null, reviewTarget?: ReviewTargetBinding): void => { out.push({ id: record.id, question, at, fresh, passed, reviewTarget, checkout: record.checkout }) }
    if ('check' in guard && fact.kind === 'check' && fact.run === guard.check) {
      one('check', fact.at, checkPassed(fact) && fact.counted !== false)
    } else if ('ci' in guard && fact.kind === 'ci') {
      const verdict = ciVerdict(fact.checks)
      one('ci', fact.at, verdict === 'passed' ? true : verdict === 'running' ? null : false)
    } else if ('review' in guard && fact.kind === 'review') {
      one(`review:${fact.by}`, fact.at, fact.verdict === guard.review, fact.reviewTarget)
    } else if ('pr' in guard && fact.kind === 'pr') {
      const settledOther = fact.state !== guard.pr && fact.state !== 'open'
      one(`pr:${fact.number}`, fact.head, fact.state === guard.pr ? true : settledOther || guard.pr === 'open' ? false : null)
    } else if ('diff' in guard && fact.kind === 'diff') {
      one('diff', fact.to, fact.files > 0)
    }
  }
  return out
}

/**
 * One non-review guard at one subject: a pass on any of its questions passes
 * (a pull request is any of its numbers), a fail on every one of them fails,
 * and anything else waits.
 */
const judgeAt = (choices: readonly FactChoice[], subject: FlowSubject): { readonly state: 'pass' | 'fail' | 'missing'; readonly id?: string } => {
  const questions = [...new Set(choices.filter((one) => one.at === subject.at).map((one) => one.question))]
  const verdicts = questions.map((question) => chooseFact(choices, { question, at: subject.at }))
  const pass = verdicts.find((one) => one.state === 'pass')
  if (pass && pass.state === 'pass') return { state: 'pass', id: pass.fact.id }
  if (verdicts.length > 0 && verdicts.every((one) => one.state === 'fail')) return { state: 'fail' }
  return { state: 'missing' }
}

/** A non-review guard over every subject still standing (rule 5): all pass, or one fails, or it waits. */
const everySubject = (guard: FlowEvidenceGuard, context: FlowEvidenceContext, subjects: readonly FlowSubject[]): FlowGuardResult => {
  const observed = choicesFor(guard, context)
  let choices = observed
  if ('pr' in guard) {
    // A pull request can move to another head. Its previous head no longer
    // answers the question, even when that revision is still checked out here.
    const latest = new Map<string, FactChoice>()
    for (const choice of choices) latest.set(JSON.stringify([choice.question, choice.checkout]), choice)
    choices = [...latest.values()]
  }
  const evidence: string[] = []
  let failed: FlowSubject | null = null
  let missing: FlowSubject | null = null
  for (const subject of subjects) {
    const verdict = judgeAt(choices, subject)
    if (verdict.state === 'pass') evidence.push(verdict.id!)
    else if (verdict.state === 'fail') failed ??= subject
    else missing ??= subject
  }
  if (failed) return { state: 'no-match', reason: failedFor(guard, failed), ...('diff' in guard ? { unchanged: failed.card } : {}) }
  if (missing) {
    const wait = waitingFor(guard, missing)
    if ('pr' in guard) {
      const { checkout: { cwd, branch }, at } = missing
      const moved = observed.findLast(choice => choice.checkout?.cwd === cwd && choice.checkout.branch === branch)
      if (branch !== null && moved && moved.at !== at) {
        return { ...wait, reason: `Pull request #${moved.question.slice(3)} for ${branch} is at a different revision (${moved.at.slice(0, SHORT_SHA)}). The run needs it ${guard.pr} at ${missing.at.slice(0, SHORT_SHA)}.` }
      }
    }
    return wait
  }
  return { state: 'matched', evidence, subjects }
}

/**
 * A review guard: which subject the required reviewers chose. Each
 * reviewer's last fresh review at a subject is its verdict there. More than
 * one subject chosen is ambiguous — never a partial match at each — and the
 * one chosen needs every required reviewer's pass at it: one reviewer's
 * explicit other verdict there is a no-match, one still to review waits.
 */
const reviewChoice = (answer: string, context: FlowEvidenceContext, subjects: readonly FlowSubject[]): FlowGuardResult => {
  const choices = choicesFor({ review: answer }, context)
  const required = context.reviewers.length > 0
    ? context.reviewers.map((seat) => `review:${seat}`)
    : [...new Set(choices.map((one) => one.question))]
  if (required.length === 0) return { state: 'waiting', reason: WAITING_REVIEW }
  const verdictsAt = (subject: FlowSubject) => {
    // Several independent attempts may answer without changing their common base commit.
    // Their recorded checkout distinguishes which answer the reviewer chose.
    const shared = subjects.some(one => one.card !== subject.card && one.at === subject.at)
    const scoped = shared ? choices.filter(one => one.checkout?.cwd === subject.checkout.cwd && one.checkout?.branch === subject.checkout.branch) : choices
    return required.map(question => chooseFact(scoped, { question, at: subject.at, reviewTarget: subject.reviewTarget }))
  }
  const chosen = subjects.filter((subject) => verdictsAt(subject).some((one) => one.state === 'pass'))
  if (chosen.length > 1) return { state: 'waiting', reason: AMBIGUOUS_REVIEWS }
  if (chosen.length === 0) {
    const refused = subjects.some((subject) => verdictsAt(subject).some((one) => one.state === 'fail'))
    return refused ? { state: 'no-match', reason: `no required reviewer answered ${answer}` } : { state: 'waiting', reason: WAITING_REVIEW }
  }
  const [subject] = chosen as [FlowSubject]
  const verdicts = verdictsAt(subject)
  if (verdicts.some((one) => one.state === 'fail')) return { state: 'no-match', reason: `not every required reviewer answered ${answer} at card #${subject.card}'s revision` }
  if (verdicts.some((one) => one.state === 'missing')) return { state: 'waiting', reason: WAITING_REVIEW }
  return { state: 'matched', evidence: verdicts.map((one) => (one.state === 'pass' ? one.fact.id : '')).filter(Boolean), subjects: [subject] }
}

/**
 * A rule's whole evidence list. Review guards are judged first, since they
 * may single out one subject; every other guard is then judged against the
 * subjects still standing. A writer with no clean head waits unless a review
 * already chose another subject. Empty guards match trivially.
 */
export function evidenceGuard(guards: readonly FlowEvidenceGuard[], context: FlowEvidenceContext): FlowGuardResult {
  if (guards.length === 0) return { state: 'matched', evidence: [], subjects: context.subjects }
  if (context.subjects.length === 0 && context.unsettled.length === 0) return { state: 'waiting', reason: NO_SUBJECT }
  let subjects = context.subjects
  const evidence = new Set<string>()
  const reviews = guards.filter((guard) => 'review' in guard)
  let narrowed = false
  for (const guard of reviews) {
    const result = reviewChoice(guard.review, context, subjects)
    if (result.state !== 'matched') return result
    subjects = result.subjects
    narrowed = true
    for (const id of result.evidence) evidence.add(id)
  }
  if (!narrowed && context.unsettled.length > 0) {
    const [first] = context.unsettled as [{ readonly card: number; readonly why: string }]
    return { state: 'waiting', reason: `Waiting for card #${first.card}: ${first.why}.` }
  }
  for (const guard of guards) {
    if ('review' in guard) continue
    const result = everySubject(guard, context, subjects)
    if (result.state !== 'matched') return result
    for (const id of result.evidence) evidence.add(id)
  }
  if (subjects.length === 0) return { state: 'waiting', reason: MISSING_EVIDENCE }
  return { state: 'matched', evidence: [...evidence], subjects }
}

// ------------------------------------------------------------ ready and findings

/**
 * What the findings ledger says about a run, for a ready rule: how many of
 * its admitted blocking findings are still unresolved, whether a regression
 * or security claim is waiting for a person, and whether the ledger could be
 * read whole. Missing evidence is never an empty blocking set.
 */
export interface FindingsGate {
  readonly blockers: number
  /** Readable, admitted blockers by the checkout they were raised against. Damage stays in the total only. */
  readonly byCheckout?: Readonly<Record<string, number>>
  readonly pending: boolean
  readonly unreadable: boolean
  /** Open findings of the whole run that no person declined: raised, not resolved, not turned away as an exception. */
  readonly open?: number
  /** The same, by the round whose review raised them. */
  readonly openByRound?: Readonly<Record<number, number>>
  /** Active security findings and regressions admitted for repair, by the round that raised them. */
  readonly repairsByRound?: Readonly<Record<number, number>>
}

export { WAITING_FINDINGS, WAITING_EXCEPTION, WAITING_LEDGER } from '@harnessdesk/protocol'

/**
 * A rule's evidence, with the findings ledger's say for a run that keeps one.
 * A ready rule — one with evidence guards — also needs zero unresolved
 * admitted blockers and no pending exception; with those clear, its guards
 * are judged exactly as before, so clearing findings never stands in for a
 * fresh check, CI or review. `findings` undefined is a run saved before the
 * ledger, judged as it always was.
 */
export function readyGuard(guards: readonly FlowEvidenceGuard[], context: FlowEvidenceContext, findings?: FindingsGate | null): FlowGuardResult {
  if (guards.length > 0 && findings !== undefined) {
    if (findings === null || findings.unreadable) return { state: 'waiting', reason: WAITING_LEDGER }
    if (findings.pending) return { state: 'waiting', reason: WAITING_EXCEPTION }
    let blockers = findings.blockers
    const reviews = guards.filter((guard) => 'review' in guard)
    if (reviews.length > 0 && findings.byCheckout) {
      const choice = evidenceGuard(reviews, context)
      if (choice.state === 'matched') {
        const kept = new Set(choice.subjects.map((one) => one.checkout.cwd))
        const checkouts = [...context.subjects.map((one) => one.checkout.cwd), ...context.unsettled.flatMap((one) => one.checkout ? [one.checkout.cwd] : [])]
        const others = new Set(checkouts.filter((cwd) => !kept.has(cwd)))
        for (const cwd of others) blockers -= findings.byCheckout[cwd] ?? 0
      }
    }
    if (blockers > 0) return { state: 'waiting', reason: WAITING_FINDINGS(blockers) }
  }
  return evidenceGuard(guards, context)
}

// ------------------------------------------------------------------- review

/**
 * What a `record_review` call binds to: the caller's own kept Seat, holding
 * this exact card now, and the round/candidates it may judge. Resolved fresh
 * on every call — the host's own gateway scope, never a caller-supplied id.
 */
export interface ReviewBinding {
  readonly refusal?: string
  readonly goal: string
  readonly seat: SeatId
  /** The Agent's declared answers; a verdict outside this list is refused. */
  readonly answers: readonly string[]
  readonly round: number
  readonly subjects: readonly FlowSubject[]
  /** Predecessor writers with no clean head right now: still owed a review, but not one that can be recorded yet. */
  readonly unsettled?: readonly { readonly card: number; readonly why: string }[]
  /** A `review: true` person step's opening review records — the approvals its round was opened on — for `reviewGap`. */
  readonly reviewed?: readonly EvidenceRecord[]
  readonly unchanged?: string
  readonly recommended?: number
}

/** What appending one review record found already durable: a fresh write, an identical repeat, or a genuine conflict. */
export type ReviewAppendOutcome =
  | { readonly outcome: 'added' | 'duplicate'; readonly record: EvidenceRecord }
  | { readonly outcome: 'conflict' }

/** What `flow-evidence.ts` asks of the host to resolve a review call. Server-only. */
export interface ReviewSubjectPort {
  /** Null when this scope holds no live claim a review may be recorded against. */
  bindingFor(intent: number, scope: TeamCallScope): Promise<ReviewBinding | null>
  /** Null unless this run's open card is a person step whose next rule requires a review. */
  personBindingFor?(run: string, card: number): Promise<ReviewBinding | null>
  /** Re-observe a held PR target, including after a person card has closed. */
  currentTarget?(goal: string, target: ReviewTargetBinding): Promise<boolean | string>
  /** This Goal's raw facts, each already carrying its computed freshness. */
  facts(goal: string): Promise<readonly EvidenceView[]>
  /**
   * Appends through the store's own compare-and-swap merge, so two callers
   * racing the same verdict can never both write, and a caller naming a
   * different one for the same `(round,card,seat,at)` is told so rather than
   * silently dropped or silently overwritten.
   */
  append(goal: string, record: EvidenceRecord): Promise<ReviewAppendOutcome>
  now(): number
}

const CANDIDATE_TTL_MS = 10 * 60_000
const movedCandidate = (bound: ReviewBinding, held: HeldCandidate): string =>
  bound.unsettled?.find(one => one.card === held.candidate.card)?.why ?? bound.refusal ?? 'That candidate has moved on. Ask for review candidates again.'
const targetProblem = (result: boolean | string | undefined): string | null =>
  result === true ? null : typeof result === 'string' ? result : 'That candidate has moved on. Ask for review candidates again.'

/** Valid stable evidence identity for a person reviewer; person decisions have no runtime Seat. */
export const PERSON_REVIEWER_ID: SeatId = '00000000-0000-4000-8000-000000000001'

/**
 * Whether a person review step's subject moved after the agent review that
 * approved it: the step's opening approvals read this checkout at another
 * commit, and no agent review has read its current head since. The answer is
 * the approved commit, for the person to see beside the head they would
 * publish; null when the head is what was approved or was reviewed again.
 * Shared by the candidate a person is offered and the engine's "Review
 * again", so the button and its refusal can never disagree. `facts` is the
 * Goal's evidence in append order, and `reviewed` is drawn from it.
 */
export const reviewGap = (
  subject: FlowSubject,
  reviewed: readonly EvidenceRecord[],
  facts: readonly EvidenceView[],
): { readonly approved: string } | null => {
  const approvals = reviewed.filter((record) => record.fact.kind === 'review' && record.fact.by !== PERSON_REVIEWER_ID &&
    !record.restored && record.checkout?.cwd === subject.checkout.cwd)
  const last = approvals.at(-1)
  if (last?.fact.kind !== 'review' || approvals.some((record) => record.fact.kind === 'review' && record.fact.at === subject.at)) return null
  // "Since" is read from the order the facts were appended, never from the
  // host clock's `observedAt`, which can move backward between reviews (#2547).
  const approvedAt = facts.findIndex((view) => view.record.id === last.id)
  const readSince = approvedAt >= 0 && facts.slice(approvedAt + 1).some((view) => {
    const { record } = view
    return record.fact.kind === 'review' && !record.restored && record.fact.by !== PERSON_REVIEWER_ID &&
      record.fact.at === subject.at && record.checkout?.cwd === subject.checkout.cwd
  })
  return readSince ? null : { approved: last.fact.at }
}

/** A diff belongs to one attempt even when several attempts share a revision. */
export const unchangedRefusal = (goal: string, subject: FlowSubject, facts: readonly EvidenceView[]): string | null => {
  if (subject.offBranch) return 'Check out the attempt’s branch before accepting its answer.'
  const view = facts.findLast(({ record }) => !record.restored && record.fact.kind === 'diff' &&
    record.card?.board === goal && record.card.id === subject.card &&
    record.checkout?.cwd === subject.checkout.cwd && record.checkout.branch === subject.checkout.branch)
  if (view?.freshness.state !== 'fresh' || view.record.fact.kind !== 'diff' || view.record.fact.to !== subject.at) {
    return 'The desk has not observed the attempt’s committed diff at this revision.'
  }
  return view.record.fact.files === 0 ? null : 'The attempt has committed changes since its card began.'
}

/** Accept and Merge are mutually exclusive for a confirmed unchanged attempt. */
const attemptOutcomes = (binding: ReviewBinding, unchanged: boolean): readonly string[] =>
  binding.answers.filter(outcome => unchanged ? outcome !== 'merged' : outcome !== binding.unchanged)

const candidateEvidence = (facts: readonly EvidenceView[], subject: FlowSubject, includeChecks = false): readonly string[] =>
  facts
    .filter(({ record: { restored, fact, checkout, card }, freshness }) => {
      if (restored) return false
      if (includeChecks && fact.kind === 'check') {
        if (fact.at !== subject.at || fact.dirty || fact.advisory || fact.counted === false) return false
        // A legacy check without a checkout still describes the exact commit it ran on.
        return !checkout || (freshness.state === 'fresh' && checkout.cwd === subject.checkout.cwd && checkout.branch === subject.checkout.branch)
      }
      return freshness.state === 'fresh' && card?.id === subject.card
    })
    .map((view) => view.record.id)

interface HeldCandidate {
  readonly candidate: ReviewCandidate
  readonly checkout: FlowSubject['checkout']
  readonly goal: string
  readonly card: number
  readonly round: number
  readonly seat: SeatId
  readonly run?: string
  readonly expires: number
}

/** A SHA alone cannot preserve a candidate after its checkout changed branches. */
const stillOffered = (subject: FlowSubject, held: HeldCandidate): boolean =>
  subject.card === held.candidate.card && subject.at === held.candidate.at &&
  sameReviewTarget(subject.reviewTarget, held.candidate.reviewTarget) &&
  subject.checkout.cwd === held.checkout.cwd && subject.checkout.branch === held.checkout.branch

const sameReviewTarget = (a: ReviewTargetBinding | undefined, b: ReviewTargetBinding | undefined): boolean =>
  a === undefined || b === undefined ? a === b :
    a.repository === b.repository && a.number === b.number && a.head === b.head && a.baseRef === b.baseRef && a.baseTip === b.baseTip

/** Server-only: the plugin bridge's two hooks land here, never in protocol. */
export interface FlowReviewPort {
  candidates(intent: number, scope: TeamCallScope): Promise<readonly ReviewCandidate[]>
  record(input: ReviewInput, scope: TeamCallScope): Promise<EvidenceRecord>
}

/**
 * Structured review, admitted only through the caller's own claimed card and
 * an observed candidate this process minted. Candidate ids are opaque and
 * bound to the frozen subject snapshot they were read from — never an
 * arbitrary Git revision a caller could name directly.
 *
 * Publishing and forge posting are absent by design: these records stay
 * local, judged by a claim and a candidate this process itself minted, never
 * by parsing what an agent said. The findings ledger (`findings/plane.ts`)
 * raises and decides against the same held candidates (`held`).
 */
export class FlowReview implements FlowReviewPort {
  readonly #port: ReviewSubjectPort
  readonly #candidates = new Map<string, HeldCandidate>()
  readonly #personCardLocks = new Map<string, Promise<void>>()

  constructor(port: ReviewSubjectPort) {
    this.#port = port
  }

  #sweep(): void {
    const now = this.#port.now()
    for (const [id, held] of this.#candidates) if (held.expires < now) this.#candidates.delete(id)
  }

  /**
   * Whether this caller's own Seat has already recorded a review on this
   * card, any verdict — the gate `complete_claim` checks for a role that
   * declares `produces: review`. Read from durable facts, never the
   * in-memory candidate map, so it survives a restart exactly as `record`
   * does.
   */
  async recorded(intent: number, scope: TeamCallScope): Promise<boolean> {
    const bound = await this.#port.bindingFor(intent, scope)
    if (!bound) return false
    const facts = await this.#port.facts(bound.goal)
    return facts.some((view) => {
      const fact = view.record.fact
      return fact.kind === 'review' && fact.by === bound.seat && view.record.card?.id === intent &&
        view.record.round === bound.round && !view.record.restored &&
        bound.subjects.some(subject => subject.at === fact.at && sameReviewTarget(subject.reviewTarget, fact.reviewTarget))
    })
  }

  /**
   * Whether this caller still owes a review before `complete_claim` may
   * finish its card: it holds the card, the card has predecessor work to
   * judge — a revision, or a writer whose checkout is not yet clean — and
   * its own Seat has recorded nothing on it. A step with nothing before it
   * to judge (a seed that proposes, say) owes none: there is no candidate a
   * review could name.
   */
  async owed(intent: number, scope: TeamCallScope): Promise<boolean> {
    const bound = await this.#port.bindingFor(intent, scope)
    if (!bound) return true
    if (bound.subjects.length === 0 && (bound.unsettled?.length ?? 0) === 0) return false
    return !(await this.recorded(intent, scope))
  }

  async candidates(intent: number, scope: TeamCallScope): Promise<readonly ReviewCandidate[]> {
    this.#sweep()
    const bound = await this.#port.bindingFor(intent, scope)
    if (!bound) return []
    if (bound.subjects.length === 0) throw new Error(bound.refusal ?? (bound.unsettled?.map((one) => `Card #${one.card}: ${one.why}`).join('\n') || NO_SUBJECT))
    const facts = await this.#port.facts(bound.goal)
    const current = await this.#port.bindingFor(intent, scope)
    if (!current || current.goal !== bound.goal || current.seat !== bound.seat || current.round !== bound.round) return []
    const out: ReviewCandidate[] = []
    for (const subject of bound.subjects) {
      if (!current.subjects.some((one) => one.card === subject.card && one.at === subject.at &&
        sameReviewTarget(one.reviewTarget, subject.reviewTarget) &&
        one.checkout.cwd === subject.checkout.cwd && one.checkout.branch === subject.checkout.branch)) continue
      const evidence = candidateEvidence(facts, subject)
      const id = mintId()
      const candidate: ReviewCandidate = {
        id, card: subject.card, at: subject.at, branch: subject.checkout.branch, evidence,
        ...(subject.reviewTarget ? { reviewTarget: subject.reviewTarget } : {}),
        ...(subject.holder ? { holder: subject.holder } : {}),
      }
      this.#candidates.set(id, {
        candidate, checkout: subject.checkout, goal: bound.goal, card: intent, round: bound.round, seat: bound.seat,
        expires: this.#port.now() + CANDIDATE_TTL_MS,
      })
      out.push(candidate)
    }
    return out
  }

  /** Candidates for an open person card that can choose an attempt. */
  async personCandidates(run: string, card: number): Promise<readonly ReviewCandidate[]> {
    this.#sweep()
    const choices = await this.#personChoices(run, card)
    return choices.map(({ bound, subject, choice }) => {
      const id = mintId()
      const candidate = { ...choice, id }
      this.#candidates.set(id, {
        candidate, checkout: subject.checkout, goal: bound.goal, card, round: bound.round, seat: bound.seat,
        run, expires: this.#port.now() + CANDIDATE_TTL_MS,
      })
      return candidate
    })
  }

  async personAttemptOutcomes(run: string, card: number) {
    return (await this.#personChoices(run, card)).map(({ choice }) => ({
      card: choice.card, outcomes: choice.outcomes ?? [], ...(choice.recommended ? { recommended: choice.recommended } : {}),
    }))
  }

  async #personChoices(run: string, card: number) {
    const bound = await this.#port.personBindingFor?.(run, card)
    if (!bound) return []
    const facts = await this.#port.facts(bound.goal)
    const current = await this.#port.personBindingFor?.(run, card)
    if (!current || current.goal !== bound.goal || current.seat !== bound.seat || current.round !== bound.round) return []
    const out: { bound: ReviewBinding; subject: FlowSubject; choice: Omit<ReviewCandidate, 'id'> }[] = []
    for (const offered of bound.subjects) {
      const subject = current.subjects.find(one => one.card === offered.card && one.at === offered.at &&
        sameReviewTarget(one.reviewTarget, offered.reviewTarget) &&
        one.checkout.cwd === offered.checkout.cwd && one.checkout.branch === offered.checkout.branch)
      if (!subject) continue
      const evidence = candidateEvidence(facts, subject, true)
      const gap = bound.reviewed ? reviewGap(subject, bound.reviewed, facts) : null
      const unchanged = !!current.unchanged && !unchangedRefusal(current.goal, subject, facts)
      const choice: Omit<ReviewCandidate, 'id'> = {
        card: subject.card, at: subject.at, branch: subject.checkout.branch, evidence,
        ...(subject.reviewTarget ? { reviewTarget: subject.reviewTarget } : {}),
        ...(subject.holder ? { holder: subject.holder } : {}),
        ...(gap ? { unreviewed: gap } : {}),
        ...(unchanged ? { unchanged: true } : {}),
        ...(current.unchanged ? { outcomes: attemptOutcomes(current, unchanged) } : {}),
        ...(subject.card === current.recommended ? { recommended: true } : {}),
      }
      out.push({ bound, subject, choice })
    }
    return out
  }

  /** Records a person’s verdict against a currently offered predecessor and returns the durable fact. */
  async recordPerson(run: string, card: number, candidate: string, verdict: string): Promise<EvidenceRecord> {
    this.#sweep()
    const held = this.#candidates.get(candidate)
    const bound = await this.#port.personBindingFor?.(run, card)
    const goal = bound?.goal ?? (held?.run === run && held.card === card ? held.goal : null)
    if (!goal) throw new Error('This card is not an open person review step of this run.')
    return this.#withPersonCardLock(goal, card, () => this.#recordPersonLocked(run, card, candidate, verdict, goal))
  }

  /** Records and answers under the same card lock, so a competing person decision cannot interleave between them. */
  async decidePerson<T>(
    goal: string,
    run: string,
    card: number,
    candidate: string,
    verdict: string,
    answer: (record: EvidenceRecord) => Promise<T>,
    beforeRecord?: (candidate: ReviewCandidate) => Promise<void>,
  ): Promise<T> {
    this.#sweep()
    return this.#withPersonCardLock(goal, card, async () => {
      const record = await this.#recordPersonLocked(run, card, candidate, verdict, goal, beforeRecord)
      return answer(record)
    })
  }

  /**
   * Runs another change to an open person card — "Review again" — under the
   * lock `decidePerson` holds, so a merge, its evidence and the card being set
   * aside can never interleave (#2556).
   */
  withPersonCard<T>(goal: string, card: number, operation: () => Promise<T>): Promise<T> {
    return this.#withPersonCardLock(goal, card, operation)
  }

  async #withPersonCardLock<T>(goal: string, card: number, operation: () => Promise<T>): Promise<T> {
    const key = `${goal}\u0000${card}`
    const previous = this.#personCardLocks.get(key)
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    this.#personCardLocks.set(key, current)
    if (previous) await previous
    try {
      return await operation()
    } finally {
      release()
      if (this.#personCardLocks.get(key) === current) this.#personCardLocks.delete(key)
    }
  }

  async #recordPersonLocked(run: string, card: number, candidate: string, verdict: string, goal: string, beforeRecord?: (candidate: ReviewCandidate) => Promise<void>): Promise<EvidenceRecord> {
    const bound = await this.#port.personBindingFor?.(run, card)
    const held = this.#candidates.get(candidate)
    if (!bound) {
      if (!held || held.goal !== goal || held.card !== card || held.run !== run) {
        throw new Error('This card is not an open person review step of this run.')
      }
      const facts = await this.#port.facts(goal)
      const existing = facts.find((view) =>
        view.record.fact.kind === 'review' &&
        view.record.fact.by === held.seat &&
        view.record.card?.id === card &&
        view.record.round === held.round &&
        !view.record.restored,
      )
      if (existing?.record.fact.kind === 'review' && existing.record.fact.at === held.candidate.at && existing.record.fact.verdict === verdict &&
          existing.record.checkout?.cwd === held.checkout.cwd && existing.record.checkout?.branch === held.checkout.branch &&
          sameReviewTarget(existing.record.fact.reviewTarget, held.candidate.reviewTarget)) {
        if (held.candidate.reviewTarget) { const why = targetProblem(await this.#port.currentTarget?.(goal, held.candidate.reviewTarget)); if (why) throw new Error(why) }
        return existing.record
      }
      if (existing) throw new Error('A different verdict is already recorded for this card. Reopen it in a new round to change it.')
      throw new Error('This card is not an open person review step of this run.')
    }
    if (!bound.answers.includes(verdict)) {
      throw new Error(`"${verdict}" is not an answer this step accepts. It accepts ${bound.answers.join(', ')}.`)
    }
    if (!held || held.goal !== bound.goal || held.card !== card || held.run !== run || held.seat !== bound.seat) {
      throw new Error('That candidate is no longer being offered. Ask for review candidates again.')
    }
    if (!bound.subjects.some((one) => stillOffered(one, held))) {
      throw new Error(movedCandidate(bound, held))
    }
    const facts = await this.#port.facts(bound.goal)
    const existing = facts.find((view) =>
      view.record.fact.kind === 'review' &&
      view.record.fact.by === bound.seat &&
      view.record.card?.id === card &&
      view.record.round === bound.round &&
      !view.record.restored,
    )
    if (existing?.record.fact.kind === 'review' && (existing.record.fact.at !== held.candidate.at || existing.record.fact.verdict !== verdict ||
      existing.record.checkout?.cwd !== held.checkout.cwd || existing.record.checkout?.branch !== held.checkout.branch ||
      !sameReviewTarget(existing.record.fact.reviewTarget, held.candidate.reviewTarget))) {
      throw new Error('A different verdict is already recorded for this card. Reopen it in a new round to change it.')
    }
    if (verdict === 'merged' && bound.unchanged) {
      const subject = bound.subjects.find(one => stillOffered(one, held))!
      if (!unchangedRefusal(goal, subject, facts)) throw new Error('This attempt made no changes. Accept its answer instead.')
    }
    if (beforeRecord) {
      await beforeRecord(held.candidate)
      // Git verification can yield while a Run stops or an attempt advances.
      const fresh = await this.#port.personBindingFor?.(run, card)
      if (!fresh || fresh.round !== bound.round) {
        throw new Error('This step or its attempt changed while verifying the merge. Nothing was recorded.')
      }
      if (!fresh.subjects.some(one => stillOffered(one, held))) throw new Error(fresh.unsettled?.find(one => one.card === held.candidate.card)?.why ?? fresh.refusal ?? 'This step or its attempt changed while verifying the merge. Nothing was recorded.')
    }
    if (held.candidate.reviewTarget) { const why = targetProblem(await this.#port.currentTarget?.(goal, held.candidate.reviewTarget)); if (why) throw new Error(why) }
    const fresh = await this.#port.personBindingFor?.(run, card)
    if (!fresh || fresh.round !== bound.round) throw new Error('That candidate has moved on. Ask for review candidates again.')
    const subject = fresh.subjects.find(one => stillOffered(one, held))
    if (!subject) throw new Error(movedCandidate(fresh, held))
    if (verdict === fresh.unchanged) {
      const why = unchangedRefusal(goal, subject, facts)
      if (why) throw new Error(why)
    }
    if (existing?.record.fact.kind === 'review') return existing.record
    const record: EvidenceRecord = {
      id: mintId(),
      fact: { kind: 'review', verdict, by: bound.seat, at: held.candidate.at, ...(held.candidate.reviewTarget ? { reviewTarget: held.candidate.reviewTarget } : {}) },
      card: { board: bound.goal, id: card },
      checkout: { cwd: held.checkout.cwd, branch: held.checkout.branch },
      seat: null,
      round: held.round,
      observedAt: this.#port.now(),
      posted: null,
    }
    if (evidenceRecordOf(JSON.parse(JSON.stringify(record))) === null) throw new Error(UNREADABLE_REVIEW)
    const outcome = await this.#port.append(bound.goal, record)
    if (outcome.outcome === 'conflict') {
      throw new Error('A different verdict is already recorded for this card. Reopen it in a new round to change it.')
    }
    return outcome.record
  }

  /**
   * A candidate this process minted for this caller's own card, still
   * offered, and still one of the card's current subjects — read again now,
   * so a head that moved since it was offered is no longer this candidate.
   * Null otherwise. The findings ledger raises and decides against exactly
   * what `record` would: never a revision a caller names.
   */
  async held(candidate: string, intent: number, scope: TeamCallScope): Promise<{
    readonly candidate: ReviewCandidate
    readonly checkout: FlowSubject['checkout']
    readonly goal: string
    readonly round: number
    readonly seat: SeatId
  } | null> {
    this.#sweep()
    const bound = await this.#port.bindingFor(intent, scope)
    if (!bound) return null
    const held = this.#candidates.get(candidate)
    if (!held || held.goal !== bound.goal || held.card !== intent || held.seat !== bound.seat) return null
    if (!bound.subjects.some((one) => stillOffered(one, held))) return null
    return { candidate: held.candidate, checkout: held.checkout, goal: held.goal, round: held.round, seat: held.seat }
  }

  /**
   * Records one verdict, idempotent through what is already durable rather
   * than a process-local cache: a retry after a restart finds the same
   * matching record instead of writing a second one, exactly as a Goal
   * operation's own journal makes a repeated step a no-op.
   */
  async record(input: ReviewInput, scope: TeamCallScope): Promise<EvidenceRecord> {
    const against = normalizedAgainst(input.against)
    this.#sweep()
    const bound = await this.#port.bindingFor(input.intent, scope)
    if (!bound) throw new Error('You do not hold this card, so no review can be recorded against it.')
    if (!bound.answers.includes(input.verdict)) {
      throw new Error(`"${input.verdict}" is not an answer this step accepts. It accepts ${bound.answers.join(', ')}.`)
    }
    const held = this.#candidates.get(input.candidate)
    if (!held || held.goal !== bound.goal || held.card !== input.intent || held.seat !== bound.seat) {
      throw new Error('That candidate is no longer being offered. Ask for review candidates again.')
    }
    if (!bound.subjects.some((one) => stillOffered(one, held))) {
      throw new Error(movedCandidate(bound, held))
    }
    const record: EvidenceRecord = {
      id: mintId(),
      fact: {
        kind: 'review', verdict: input.verdict, by: bound.seat, at: held.candidate.at,
        ...(held.candidate.reviewTarget ? { reviewTarget: held.candidate.reviewTarget } : {}),
        ...(against?.length ? { against } : {}),
      },
      card: { board: bound.goal, id: input.intent },
      checkout: { cwd: held.checkout.cwd, branch: held.checkout.branch },
      seat: bound.seat,
      round: held.round,
      observedAt: this.#port.now(),
      posted: null,
    }
    // A last check of the whole record, through the reader's own gate: `against` is already refused
    // by name above, but nothing else here — `verdict`, `at`, the checkout — has its own write-time
    // check, so this is what stands between a drift in any of them and a line the reader would skip
    // forever. A generic refusal, never the specific `against` sentence, since that field is already
    // sound by the time this runs.
    if (evidenceRecordOf(JSON.parse(JSON.stringify(record))) === null) throw new Error(UNREADABLE_REVIEW)
    const current = await this.#port.bindingFor(input.intent, scope)
    if (!current || current.goal !== bound.goal || current.seat !== bound.seat || current.round !== bound.round) {
      throw new Error('You do not hold this card, so no review can be recorded against it.')
    }
    if (!current.subjects.some((one) => stillOffered(one, held))) {
      throw new Error(movedCandidate(current, held))
    }
    if (held.candidate.reviewTarget) { const why = targetProblem(await this.#port.currentTarget?.(bound.goal, held.candidate.reviewTarget)); if (why) throw new Error(why) }
    const outcome = await this.#port.append(bound.goal, record)
    if (outcome.outcome === 'conflict') {
      throw new Error('A different verdict is already recorded for this card. Reopen it in a new round to change it.')
    }
    return outcome.record
  }
}

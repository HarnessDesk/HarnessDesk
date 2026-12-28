import { hasReading, isNoticeTurn, usageIsFresh, type AccountStatus, type RuntimeHealth, type RuntimeId, type RuntimeInfo, type Session, type SessionKey } from '@harnessdesk/protocol'
import type { UsageReport } from '@harnessdesk/protocol'

import type { Readiness } from './readiness-label'
export { READINESS_LABEL, type Readiness } from './readiness-label'

import { isBlocked, workingAccount } from './usage'

/** Rank for `worst`: a smaller number outranks a larger one. */
const RANK: Readonly<Record<Readiness, number>> = {
  broken: 0,
  signin: 1,
  limit: 2,
  missing: 3,
  available: 4,
  starting: 5,
  ready: 6,
  unknown: 7,
}

/**
 * The one thing to do about it, in the imperative. Empty for `ready`, which is
 * the state that asks nothing of anyone — and for `unknown`, which has
 * nothing to ask until it becomes one of the others.
 */
export const READINESS_ACTION: Readonly<Record<Readiness, string>> = {
  ready: '',
  starting: '',
  signin: 'Sign in',
  limit: 'Wait, or use another runtime',
  broken: 'Fix, with the command',
  missing: 'Install, with the command',
  available: 'Add',
  unknown: '',
}

export interface ReadinessInput {
  /** Absent when the agent is in the registry but not registered here. */
  readonly registered: boolean
  readonly health: RuntimeHealth | null | undefined
  readonly account: AccountStatus | null | undefined
  /**
   * Whether the agent does accounts through HarnessDesk at all —
   * `capabilities.account`. `false` means a sign-in is never the answer: the
   * agent keeps its own credential where the desk cannot see it, so an empty
   * account list is "not ours to know", not "nobody has signed in". Absent
   * means yes, which is what every caller assumed before the flag existed.
   *
   * Before this, the first-run screen answered the question for itself and
   * the seat, the header strip, the menu bar and the dashboard did not, so
   * one agent (Cline, which declares no account) read "Needs sign-in" in the
   * seat while the screen beside it offered "Use this agent".
   */
  readonly accounts?: boolean
  /**
   * Every usage report for this agent — one per account. Which of them
   * decides is `workingAccount`'s question, not the caller's.
   */
  readonly usage?: readonly UsageReport[]
  /**
   * Whether this agent has completed a turn here. A reply came back, so it
   * started, was signed in and accepted a request: that is the proof a
   * question about who is signed in could only guess at. It stands in for an
   * account answer that has not arrived (`unknown` becomes `ready`), and a
   * reading of the plan window that is too old to trust no longer takes the
   * agent back to `unknown` (`staleReading`). It never outranks what the
   * agent reports now: a dead host, a spent window or a signed-out answer
   * still say so.
   */
  readonly completedTurn?: boolean
  /**
   * When a limit a failed turn stated resets, while it holds
   * (`statedLimitUntil`). It reads `limit` only when no usage report decides:
   * a runtime that reports its usage is read from that report instead.
   */
  readonly statedLimitUntil?: number | null
}

/**
 * Whether an agent has completed a turn, from the conversations held. Only a
 * finished turn counts: one that failed or was interrupted proves nothing, and
 * neither does the desk's own notice turn.
 *
 * The proof is any finished turn on this runtime, and the conversation records
 * no account identity, so it cannot say which account answered. It therefore
 * stands for the runtime only when the runtime has one account (`accounts`
 * is how many it exposes): with several, a turn proves that some account works,
 * never that a given one does, and each keeps its own state. It only stands in
 * while the account read is unanswered or its usage reading is old; a
 * signed-out or spent answer the agent gives now still outranks it.
 */
export const hasCompletedTurn = (
  sessions: ReadonlyMap<SessionKey, Session> | undefined,
  runtime: RuntimeId,
  accounts: number,
): boolean => {
  if (!sessions || accounts > 1) return false
  for (const session of sessions.values()) {
    if (session.runtime !== runtime) continue
    if (session.turns.some((turn) => turn.status === 'completed' && !isNoticeTurn(turn))) return true
  }
  return false
}

/**
 * How many accounts a runtime exposes, for `hasCompletedTurn`: the larger of
 * the accounts it lists and the distinct identities its usage reports name, so
 * a runtime that reports two identities is never taken for a single one.
 */
export const accountsOnRuntime = (
  status: Pick<AccountStatus, 'accounts'> | null | undefined,
  usage: readonly Pick<UsageReport, 'runtime' | 'account'>[],
  runtime: RuntimeId,
): number => {
  const named = new Set<string>()
  for (const report of usage) if (report.runtime === runtime && report.account?.trim()) named.add(report.account.trim())
  return Math.max(status?.accounts.length ?? 0, named.size)
}

/** The failures that say the account was refused: its sign-in, its credit or its rate. */
const REFUSAL_CODES: ReadonlySet<string> = new Set(['auth', 'credits', 'rateLimit'])

/** The latest turn to have ended on a runtime, in any conversation: completed or failed, and not the desk's own notice. */
const latestEndedTurn = (sessions: ReadonlyMap<SessionKey, Session> | undefined, runtime: RuntimeId): Session['turns'][number] | null => {
  let latest: { readonly at: number; readonly turn: Session['turns'][number] } | null = null
  for (const session of sessions?.values() ?? []) {
    if (session.runtime !== runtime) continue
    for (const turn of session.turns) {
      if ((turn.status !== 'completed' && turn.status !== 'failed') || isNoticeTurn(turn)) continue
      const at = turn.completedAt ?? turn.startedAt ?? 0
      if (!latest || at >= latest.at) latest = { at, turn }
    }
  }
  return latest?.turn ?? null
}

/**
 * Whether a runtime that is up has named the one account it is signed in as,
 * and nothing it refused since says otherwise. That is the agent answering now,
 * so an old plan reading does not take it back to "Not checked yet"
 * (`staleReading`).
 *
 * The answer has to be a current one. One asked for before the agent started,
 * or kept because a later read failed, is `lastKnown` (the store marks both),
 * and a runtime that is not up may repeat what it saved on an earlier launch.
 * It stands for one account only, as a turn does (`hasCompletedTurn`).
 *
 * A refusal outranks it: a usage read the service turned away for its sign-in,
 * or a latest turn that failed for its sign-in, its credit or its rate. A limit
 * that said when it ends stops counting once that time is over.
 */
export const namesItsAccount = (view: RuntimeReadinessView, runtime: RuntimeId, now = Date.now()): boolean => {
  const account = view.accountsByRuntime[runtime]
  if (view.healthByRuntime[runtime]?.state !== 'ready' || !account?.accounts.length || account.lastKnown) return false
  if (accountsOnRuntime(account, view.usage, runtime) !== 1) return false
  if (view.usage.some((report) => report.runtime === runtime && report.error?.needsSignIn)) return false
  const last = latestEndedTurn(view.sessions, runtime)
  const error = last?.status === 'failed' ? last.error : null
  const code = error?.code ?? ''
  if (!REFUSAL_CODES.has(code)) return true
  return LIMIT_CODES.has(code) && error?.resetsAt !== undefined && error.resetsAt <= now
}

/**
 * What an agent reads as when its plan window was last read too long ago to
 * trust. The age of a reading says nothing about whether the agent works, so
 * an agent `proven` to work stays `ready`: it has completed a turn, or has just
 * named its account (`namesItsAccount`). A limit read from that reading is the
 * other way round: nothing proves it is current, so it is never drawn as one,
 * proven or not.
 */
export const staleReading = (state: Readiness, stale: boolean, proven: boolean): Readiness =>
  stale && (state === 'limit' || state === 'ready' && !proven) ? 'unknown' : state

/**
 * What an agent the host cannot start reads as. The host already says why, so
 * this only repeats it: `notInstalled` is no copy on this machine, and every
 * other reason is a copy that is there and does not run.
 */
export const unavailableReadiness = (health: Extract<RuntimeHealth, { readonly state: 'unavailable' }>): 'missing' | 'broken' =>
  health.reason === 'notInstalled' ? 'missing' : 'broken'

/**
 * Whether a turn sent to this agent right now would start.
 *
 * The order of the checks is the order of what stops a session: an agent the
 * host cannot launch is missing or broken whatever its credential says, an agent with no
 * credential cannot sign a request, and a spent plan window is the last thing
 * between a request and a reply. A limit is not inferred from a failed request
 * alone — `limit` is the agent's own report, because a 429 from a proxy is
 * not the same fact as a plan window that is over. The one failed request that
 * counts is one that said when its limit resets, from an agent with no usage
 * reading to ask instead (`statedLimitUntil`): it reads `limit` until that
 * time and clears on its own after it (#2317).
 *
 * The credential check itself has two outcomes, not one: `input.account` null
 * or undefined is *no answer yet* — `unknown` — while an account that has
 * answered with an empty list is the answer "nobody is signed in" —
 * `signin`. Both used to read the same, because a caller who had not heard
 * back yet passed the same `null` a definite empty answer would, and every
 * surface guessed `signin` for as long as the read took (or forever, if it
 * had failed silently).
 *
 * `limit` is an *account-wide* fact, so it is `isBlocked` that decides it and
 * never `reached` on its own: a spent model-scoped window is a limit you can
 * step around, and an agent whose Fable weekly is empty still answers on every
 * other model. And it is asked of the account that would run the turn, because
 * signed in to two, either one will do it.
 */
export const readinessOf = (input: ReadinessInput): Readiness => {
  if (!input.registered) return 'available'
  if (input.health?.state === 'unavailable') return unavailableReadiness(input.health)
  if (input.health?.state === 'starting') return 'starting'
  if (input.accounts !== false) {
    // A reply that came back is the answer a missing account read cannot give.
    if (!input.account && !input.completedTurn) return 'unknown'
    // An agent nobody has asked yet has not said it is signed out, and the
    // only thing that asks it is a session (#1759). So it reads as an agent
    // with no account surface always has — on to the plan window below, and
    // ready if nothing else stands in the way; the agent itself says if it
    // needs a sign-in. Not `unknown`, which waits for an answer that here
    // never comes without a session.
    if (input.account && input.account.accounts.length === 0 && !input.account.unchecked && !input.account.signInNotRequired) return 'signin'
  }
  const decided = workingAccount(input.usage ?? [])
  if (decided !== null && isBlocked(decided)) return 'limit'
  if ((decided === null || !hasReading(decided)) && input.statedLimitUntil != null) return 'limit'
  return 'ready'
}

/** The failures that say a usage limit was reached, and may say when it resets. */
const LIMIT_CODES: ReadonlySet<string> = new Set(['credits', 'rateLimit'])

/**
 * Until when a failed turn on this runtime said its usage limit holds, or null.
 *
 * Only for a runtime with no usage reading: one that reports its usage is read
 * from that report, which knows better than one refusal did. Only a stated
 * time counts — a failure that named no reset leaves the runtime as it was,
 * because a refusal with nothing more to it is not proof of a spent window
 * (`readinessOf`). And only while it is the runtime's latest word: a turn that
 * finished after it, in any conversation, says the runtime works again. Past
 * the stated time it is null, so the reading clears without anyone asking;
 * a surface that stays open re-reads it on its own clock (Settings › Runtimes
 * on its 30-second one).
 *
 * And only on a runtime with one account (`accounts`, from `accountsOnRuntime`):
 * a turn records no account, so with several a refusal cannot say which one was
 * spent, and another may well run the next turn (#2546).
 */
export const statedLimitUntil = (
  sessions: ReadonlyMap<SessionKey, Session> | undefined,
  runtime: RuntimeId,
  usage: readonly UsageReport[],
  now: number = Date.now(),
  accounts = 1,
): number | null => {
  if (!sessions || accounts > 1) return null
  const selected = workingAccount(usage.filter((report) => report.runtime === runtime))
  if (selected !== null && hasReading(selected)) return null
  const last = latestEndedTurn(sessions, runtime)
  const error = last?.status === 'failed' ? last.error : null
  if (!error?.code || !LIMIT_CODES.has(error.code) || error.resetsAt === undefined) return null
  return error.resetsAt > now ? error.resetsAt : null
}

/**
 * The most urgent of several — what a summary row for a whole agent shows.
 *
 * Seeded from the first state, not from `'ready'`: `unknown` outranks
 * nothing, including the seed, so seeding from `'ready'` turned a lone
 * `unknown` into `'ready'` — the one state `unknown` promises never to
 * assert. An empty list still answers `'ready'`, as it always has: nothing
 * to report is nothing standing in the way.
 */
export const worstReadiness = (states: readonly Readiness[]): Readiness => {
  if (states.length === 0) return 'ready'
  let worst: Readiness = states[0]!
  for (const state of states) if (RANK[state] < RANK[worst]) worst = state
  return worst
}

/** A table, not a test, so a state added later has to be answered here. */
const BLOCKING: Readonly<Record<Readiness, boolean>> = {
  signin: true,
  limit: true,
  broken: true,
  missing: true,
  available: false,
  unknown: false,
  ready: false,
  starting: false,
}

/**
 * Whether this state should pull the eye. `available` is a fact about the
 * registry rather than a problem with your setup, so it stays quiet —
 * and `unknown` has not said there is a problem at all.
 */
export const isBlocking = (state: Readiness): boolean => BLOCKING[state]

/**
 * Whether what stops a runtime is what its page sends a person to a terminal
 * for: a program that is missing, will not answer, or is too old. Those are
 * asked again when the person comes back; one that failed for a reason of its
 * own is not, since coming back changes nothing about it.
 */
export const canBeFixedInATerminal = (health: RuntimeHealth | null | undefined): boolean =>
  health?.state === 'unavailable' && (health.reason === 'notInstalled' || health.reason === 'unreadable' || health.reason === 'versionTooOld')

/** What a window's snapshot holds for `readinessOfRuntime`: the same fields its other callers assemble by hand. */
export interface RuntimeReadinessView {
  readonly healthByRuntime: Readonly<Record<string, RuntimeHealth | null | undefined>>
  readonly accountsByRuntime: Readonly<Partial<Record<RuntimeId, AccountStatus>>>
  readonly usage: readonly UsageReport[]
  readonly sessions?: ReadonlyMap<SessionKey, Session>
}

/** `readinessOf` for one registered runtime, read from a window's snapshot. */
export const readinessOfRuntime = (info: Pick<RuntimeInfo, 'id' | 'capabilities'>, view: RuntimeReadinessView, now = Date.now()): Readiness => {
  const account = view.accountsByRuntime[info.id] ?? null
  const usage = view.usage.filter((report) => report.runtime === info.id)
  const completedTurn = hasCompletedTurn(view.sessions, info.id, accountsOnRuntime(account, usage, info.id))
  const selected = workingAccount(usage)
  return staleReading(readinessOf({
    registered: true,
    health: view.healthByRuntime[info.id] ?? null,
    account,
    accounts: info.capabilities.account,
    usage,
    completedTurn,
  }), selected !== null && !usageIsFresh(selected, now), completedTurn || namesItsAccount(view, info.id, now))
}

/**
 * The runtime a new draft should run on instead of `active`, or null to keep
 * it (#2333). Only a runtime that cannot run now — out of its window, signed
 * out, not installed, or broken (`isBlocking`) — is stepped away from, and only to one that
 * reads `ready`, in the roster's own order. One still being answered for
 * (`unknown`, `starting`) is neither left nor taken: it has not said it
 * cannot run, nor that it can.
 */
export const readyInsteadOf = (
  active: RuntimeId | null,
  runtimes: readonly Pick<RuntimeInfo, 'id' | 'capabilities'>[],
  view: RuntimeReadinessView,
  now = Date.now(),
): RuntimeId | null => {
  const current = runtimes.find((entry) => entry.id === active)
  if (!current || !isBlocking(readinessOfRuntime(current, view, now))) return null
  return runtimes.find((entry) => entry.id !== active && readinessOfRuntime(entry, view, now) === 'ready')?.id ?? null
}

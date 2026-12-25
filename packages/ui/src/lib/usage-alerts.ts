import { laneDecides, usageCrossingKey, type Account, type RuntimeId, type RuntimeInfo, type UsageReport } from '@harnessdesk/protocol'

import {
  bindingLane,
  describeLane,
  describeReport,
  formatCountdown,
  isBlocked,
  remainingOf,
  usageStandingOf,
} from './usage'
import { accountKey, accountName, agentKeyOf, type AccountPrefsMap } from './accounts'

/**
 * When a plan is worth interrupting someone about.
 *
 * Three events, three volumes. Passing 80% and then 95% is a *toast*: news you
 * can act on later. Being out, or being on a pace that will not reach the
 * reset, is a *banner*: a condition, not an event, and it stays up while it is
 * true. Nothing else ever speaks.
 *
 * A crossing is only announced when the desk actually witnessed it — the reading
 * before it was under the line and the one after is over. An agent that was
 * already at 90% when the window opened says nothing, because "you crossed 80%"
 * would be a claim about something nobody saw, and because being greeted by
 * three toasts on launch teaches people to dismiss them without reading.
 */

/** The two lines worth a word. Below 80 is noise; above 95 the banner takes over. */
export const THRESHOLDS = [80, 95] as const

export interface UsageAlert {
  /** Stable across re-renders: agent, account, lane, reset cycle, line crossed. */
  readonly key: string
  readonly runtime: RuntimeId
  readonly message: string
  /**
   * The key the notice is kept under in the inbox. It carries whose window, which cycle and which line, so a newer
   * read can retire the notice once it no longer holds (#2111): the phone kept a three-day-old one.
   */
  readonly contentKey: string
}

const cycleOf = (resetsAt: number | null): string => (resetsAt === null ? 'none' : String(resetsAt))

/* The account is part of it, when a report names one: one agent can report
   for two, a personal and a work Codex, and keyed without it the two readings
   overwrote each other, so one account's reading was compared with the
   other's (#88). A report that names none, whether null, left out or empty,
   keys as it always did (review, round 1). */
const laneKey = (report: UsageReport, laneId: string, resetsAt: number | null): string =>
  `${report.runtime}${usageAccount(report) ? `@${JSON.stringify(usageAccount(report))}` : ''}:${laneId}:${cycleOf(resetsAt)}`

/**
 * The account a report names, or nothing. One that is only whitespace is
 * none, and one is quoted in a key, so a `:` in its name can't make it read as
 * another account's lane (review of #170).
 *
 * Exported so that every place asking "is this the same account" asks it this
 * way: the store kept two readings of one account when one arrived named
 * `null` and the next `"  "` (review of #216).
 */
export const usageAccount = (report: Pick<UsageReport, 'account'>): string => report.account?.trim() ?? ''

/** Every known lane in a set of reports, by agent, account, lane and reset cycle. */
const index = (reports: readonly UsageReport[]): Map<string, { report: UsageReport; usedPercent: number }> => {
  const map = new Map<string, { report: UsageReport; usedPercent: number }>()
  for (const report of reports) {
    for (const lane of report.lanes) {
      if (lane.usageKnown === false || lane.placeholder === true) continue
      map.set(laneKey(report, lane.id, lane.resetsAt), { report, usedPercent: lane.usedPercent })
    }
  }
  return map
}

/**
 * The lines crossed between two readings.
 *
 * Stateless on purpose: "was under, now over" is the whole rule, so there is no
 * set of announced keys to keep, invalidate, or get wrong when a window resets.
 */
export const crossings = (
  before: readonly UsageReport[],
  after: readonly UsageReport[],
  /** The agent's name, and the account's where one is given. */
  nameFor: (runtime: RuntimeId, account: string | null) => string,
  /** Which agent each runtime belongs to: an account of an agent is a runtime of its own. */
  runtimes: readonly RuntimeInfo[],
  now: number,
): readonly UsageAlert[] => {
  const previous = index(before)
  const alerts: UsageAlert[] = []
  /* An account is named only where its agent reports more than one. A lone
     account's toast reads as it always did, rather than carrying an address
     in the common case to settle the rare one (review of #216).

     By agent, not by runtime id. A second account of one agent *is* a second
     runtime — `accounts.add` returns a runtime of its own, and the host caches
     one report per runtime id — so a set keyed by the runtime id always held
     exactly one account and this gate could never open. Two Codex accounts
     crossing the same line both said "Codex — …", and `notice()` drops the
     second as a repeat (round 2 of #216). `agentKey` is how `runtimeLabel`
     answers the same question for the sidebar. */
  const accounts = new Map<RuntimeId, Set<string>>()
  for (const report of after) {
    const agent = agentKeyOf(report.runtime, runtimes)
    accounts.set(agent, (accounts.get(agent) ?? new Set<string>()).add(usageAccount(report)))
  }

  for (const report of after) {
    for (const lane of report.lanes) {
      // A model's limit that is not in force is a figure on the card, never news.
      if (lane.usageKnown === false || !laneDecides(lane)) continue
      const key = laneKey(report, lane.id, lane.resetsAt)
      const was = previous.get(key)
      // Nothing to compare against: the first sight of a lane is not an event.
      if (!was) continue
      for (const threshold of THRESHOLDS) {
        if (was.usedPercent >= threshold || lane.usedPercent < threshold) continue
        const view = describeLane(lane, now)
        const left = view.remainingPercent === null ? '' : `${view.remainingPercent}% left`
        const back = view.countdown ? `, back in ${view.countdown}` : ''
        alerts.push({
          key: `${key}:${threshold}`,
          runtime: report.runtime,
          contentKey: usageCrossingKey({ runtime: report.runtime, account: usageAccount(report) || null, lane: lane.id, resetsAt: lane.resetsAt, threshold }),
          // Named by account as well as agent when the agent has two: two
          // accounts crossing one line said the same sentence, and the toasts
          // dedupe on it (#179).
          message: `${nameFor(report.runtime, (accounts.get(agentKeyOf(report.runtime, runtimes))?.size ?? 0) > 1 && usageAccount(report) ? usageAccount(report) : null)} — ${view.title} is ${threshold}% used${left ? `, ${left}` : ''}${back}.`,
        })
      }
    }
  }
  return alerts
}

/**
 * How a toast names an agent, and the account when it has to: as the person
 * named the account in Settings, else by the address's own name, and by the
 * label the report carried when the desk doesn't hold the account. Settings
 * calls a renamed account by its new name, so a toast has to as well (review
 * of #216).
 */
export const toastName = (
  agent: string,
  runtime: RuntimeId,
  account: string | null,
  accounts: readonly Account[],
  prefs: AccountPrefsMap,
  hideAddresses = false,
): string => {
  if (!account) return agent
  const known = accounts.find((one) => one.label.trim() === account)
  // While addresses are hidden the report's own label is named the way
  // `shownAccountLabel` names one, never shown whole.
  const shown = known
    ? accountName(known, prefs[accountKey(runtime, known)], agent, hideAddresses)
    : hideAddresses ? accountName({ kind: 'oauth', label: account } as unknown as Account, undefined) : account
  /* An account the runtime cannot name is not an address. `accountName` hands
     back the agent's own name for an anonymous one, so the toast read "Claude
     Code (Claude Code)" — the agent twice and the account never (round 2 of
     #216). A nickname still wins, because then `shown` is the nickname. */
  return shown === agent ? agent : `${agent} (${shown})`
}

export interface UsageCondition {
  readonly runtime: RuntimeId
  /**
   * The sentence this is, with the agent and the window taken out — what a
   * reader who never wants to hear it again would be silencing. See
   * `lib/notice-policy.ts`; being out and being on course to run out are two
   * different pieces of news and are silenced separately.
   */
  readonly kind: 'usage:spent' | 'usage:pace'
  /**
   * What this condition *is*, stably, so a dismissal can be remembered
   * against it. Not the sentence: the sentence carries a countdown that moves
   * every minute, and a banner keyed on that would come back every minute.
   * The window it is about is in here, so the same warning stays dismissed
   * until the window turns over and the fact is genuinely new.
   */
  readonly key: string
  readonly tone: 'danger' | 'warning'
  readonly title: string
  readonly detail: string
  /** For a pace warning, what is left of the limit it names, 0 to 100: the composer asks it before it gives up space. */
  readonly left?: number
  /**
   * An agent with room, when this one has none. The desk knows both facts and
   * already knows how to move a conversation, so the banner is not a dead end.
   */
  readonly handoff: { readonly runtime: RuntimeId; readonly name: string } | null
}

/**
 * The window a reset time falls in, to the hour.
 *
 * Not the timestamp itself. Some sources report "resets in N seconds" and the
 * absolute time is computed at each poll, so it drifts by a second or two
 * every minute; keyed on the exact value, a dismissed banner would come back
 * on the next refresh. A reset that moves by a whole hour is a different
 * window, and that is the thing worth telling someone about twice.
 */
const windowOf = (resetsAt: number | null): string =>
  resetsAt === null ? 'open' : String(Math.round(resetsAt / 3_600_000))

/** How much of its binding lane an agent still has, or null when it cannot say. */
const leftOn = (report: UsageReport): number | null => {
  const lane = bindingLane(report.lanes)
  return lane ? remainingOf(lane) : null
}

/**
 * The condition the pane is in, if it is in one.
 *
 * Only ever about the agent the conversation actually talks to: a banner over
 * this transcript is a statement about *this* work, and another agent's weekly
 * limit is not that. The rest of the roster appears only as the way out.
 */
export const conditionFor = (
  runtime: RuntimeId | null,
  reports: readonly UsageReport[],
  nameFor: (runtime: RuntimeId) => string,
  now: number,
  /**
   * The agent's own other accounts, in the order its pool uses them
   * (`lib/account-pool.ts`), and whether to offer a way out at all. The optional
   * `confirmReport` qualifies the report that actually supports a handoff,
   * without changing the original ordering or substituting another account. Another
   * account of the same agent is the cheaper move — same models, same tools,
   * the conversation's own history format — so one with room is offered
   * before the roomiest agent of any kind. A pool whose rule is "Stop" offers
   * nothing: the person said they would rather wait. `canTake` says whether
   * an account could take a turn at all (`canTakeTurn`); a report is cached
   * past a sign-out, so a roomy reading alone is not somewhere to go.
   */
  pool: { readonly prefer?: readonly RuntimeId[]; readonly offer?: boolean; readonly canTake?: (runtime: RuntimeId) => boolean; readonly confirmReport?: (report: UsageReport) => boolean } = {},
): UsageCondition | null => {
  if (runtime === null) return null
  const report = reports.find((entry) => entry.runtime === runtime)
  if (!report) return null
  const view = describeReport(report, { now, maxLanes: 1 })
  const lane = view.hero
  if (!lane) return null

  // Somewhere else to go: the roomiest other agent, and only if it has real
  // room. Offering a hand-off to an agent at 3% would be a worse dead end.
  const alternatives = reports
    .filter((entry) => entry.runtime !== runtime && (pool.canTake?.(entry.runtime) ?? true))
    .map((entry) => ({ entry, left: leftOn(entry) }))
    .filter((option): option is { entry: UsageReport; left: number } => option.left !== null && option.left >= 20)
    .sort((a, b) => b.left - a.left)
  // The next sibling that is not out, in the pool's order — the account
  // "Use the next account" would move to, so "Ask me" offers the same one.
  // `prefer` names only accounts that could take a turn (`canTakeTurn`); one
  // with no report, or little room, is still not out, which is enough for the
  // same agent; a stranger agent has to show its room.
  // Searched from the account after this one, wrapping, as `nextInPool`
  // moves: with [A, B, C] and B spent, C is next and A comes after it.
  const order = pool.prefer ?? []
  const at = order.indexOf(runtime)
  const sibling = [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))]
    .filter((id) => id !== runtime)
    .find((id) => {
      const own = reports.filter((entry) => entry.runtime === id)
      return own.length === 0 || !own.every(isBlocked)
    })
  const best = sibling ?? alternatives[0]?.entry.runtime
  // Keep the original winner and its account identity; an uncertain winner
  // must not be replaced by a different account's fresher reading.
  const confirmed = !pool.confirmReport || (sibling
    ? reports.some((entry) => entry.runtime === sibling && !isBlocked(entry) && pool.confirmReport!(entry))
    : alternatives[0] !== undefined && pool.confirmReport(alternatives[0].entry))
  const handoff = pool.offer === false || !best || !confirmed ? null : { runtime: best, name: nameFor(best) }

  // Only an account-wide limit earns a banner. One model being spent is a
  // fact for the card, not a reason to offer someone another agent.
  const spent = isBlocked(report)
  if (spent) {
    const back = lane.resetsAt !== null ? formatCountdown(lane.resetsAt - now) : null
    return {
      runtime,
      kind: 'usage:spent',
      key: `usage:spent:${runtime}:${lane.id}:${windowOf(lane.resetsAt)}`,
      tone: 'danger',
      title: `${nameFor(runtime)} is out of quota`,
      detail: [
        // "resets", not "is back": a lane's title can be a plural ("Requests").
        back ? `${lane.title} resets in ${back}` : `${lane.title} is spent`,
        'past sessions are still readable',
      ].join(' — '),
      handoff,
    }
  }

  // On course to run out before it refills. The card says this in a line of
  // its own; here it earns a banner because it changes what to start next, not
  // just what to know. It is the card's own standing, **Short**: every limit of
  // the account counts, not only the headline, and the one that runs dry first
  // is named. A healthy session used to hide a weekly that was nearly gone.
  // A model's own limit says nothing about the agent: the others still work.
  const standing = usageStandingOf(report, now)
  if (standing.status === 'short' && standing.lane && !standing.lane.scope && standing.runsOutAt !== null) {
    const short = describeLane(standing.lane, now, report.lanes)
    const runsOut = formatCountdown(standing.runsOutAt - now)
    const back = short.resetsAt !== null ? formatCountdown(short.resetsAt - now) : null
    const remaining = remainingOf(standing.lane)
    if (runsOut && remaining !== null) {
      return {
        runtime,
        kind: 'usage:pace',
        key: `usage:pace:${runtime}:${short.id}:${windowOf(short.resetsAt)}`,
        tone: 'warning',
        title: `${nameFor(runtime)} will run out before it refills`,
        detail: [`${short.title} has ${Math.round(remaining)}% left. At the average pace this period it runs out in ${runsOut}.`, back ? `Resets in ${back}.` : null].filter(Boolean).join(' '),
        left: remaining,
        handoff,
      }
    }
  }

  return null
}

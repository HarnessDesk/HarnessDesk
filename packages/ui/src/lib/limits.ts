import { bindingLane, idleCap, isBlocked, remainingOf, usageIsFresh, type RateLimits, type UsageWindow } from '@harnessdesk/protocol'

/**
 * What a metered runtime's limits mean for the person using it.
 *
 * The backend hands over three unrelated facts — rolling usage windows, a
 * prepaid credit balance, and whether a limit has actually been hit — and
 * the UI used to collapse them into "out of credits" whenever the prepaid
 * flag was false, which it is for every plan user who never bought credits.
 * This reads them apart: `blocked` is the only thing that means turns will
 * fail; `usage` is what the vendor's own app shows as "usage remaining".
 */

export type Tone = 'good' | 'warn' | 'bad'

/**
 * The same three states, named the way the design layer names its six.
 *
 * Two vocabularies exist because they were asked different questions: this
 * file grades an allowance, and `design/ui/tone` grades anything at all. The
 * mapping is one line and it lives here, on the side that has the opinion,
 * so a screen never writes its own — which is how one card would end up amber
 * at 19% and another at 25%.
 *
 * **`good` is neutral, not green.** A plan with room is the ordinary case,
 * and the app has always drawn it in the ink it draws everything else in;
 * green would make "nothing is wrong" the loudest thing on the screen and
 * leave the two states that *are* claims — running low, spent — competing
 * with it.
 */
export const paletteTone = (tone: Tone): 'neutral' | 'warning' | 'danger' =>
  tone === 'bad' ? 'danger' : tone === 'warn' ? 'warning' : 'neutral'

/** A plain reading takes no judgement colour; only low and spent are claims. */
export const usageReadingTone = (tone: Tone | undefined): 'warning' | 'danger' | undefined =>
  tone === 'bad' ? 'danger' : tone === 'warn' ? 'warning' : undefined

export interface UsageSummary {
  /** "4% left" */
  readonly label: string
  /** "Weekly · resets 4:00 PM" */
  readonly detail: string
  readonly remainingPercent: number
  readonly tone: Tone
  readonly window: UsageWindow
}

export interface Blocked {
  readonly title: string
  readonly detail: string
}

export interface LimitsView {
  readonly blocked: Blocked | null
  readonly usage: UsageSummary | null
  readonly windows: readonly UsageWindow[]
  /** Prepaid balance, only when there is one to show. */
  readonly credits: { readonly label: string; readonly tone: Tone } | null
}

const BLOCKED: Record<string, Blocked> = {
  rate_limit_reached: {
    title: 'Usage limit reached',
    detail: 'New turns will fail until the window resets. Past sessions are still readable.',
  },
  workspace_owner_usage_limit_reached: {
    title: 'Usage limit reached',
    detail: "This workspace's usage limit has been reached. Past sessions are still readable.",
  },
  workspace_member_usage_limit_reached: {
    title: 'Usage limit reached',
    detail: 'Your usage limit in this workspace has been reached. Past sessions are still readable.',
  },
  workspace_owner_credits_depleted: {
    title: 'Credits depleted',
    detail: 'This workspace has used all of its credits, so new turns will fail. Past sessions are still readable.',
  },
  workspace_member_credits_depleted: {
    title: 'Credits depleted',
    detail: 'Your credits in this workspace are used up, so new turns will fail. Past sessions are still readable.',
  },
}

export const formatReset = (at: number | null, now = Date.now()): string | null => {
  if (at === null) return null
  const date = new Date(Math.round(at / 60_000) * 60_000)
  const sameDay = new Date(now).toDateString() === date.toDateString()
  const time = clockFormat('time', date)
  if (sameDay) return time
  return `${clockFormat('weekday', date)} ${time}`
}

const CLOCK_PARTS = {
  time: { hour: 'numeric', minute: '2-digit' },
  weekday: { weekday: 'short' },
  day: { month: 'short', day: 'numeric' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>

/**
 * `toLocaleTimeString` builds a formatter on every call, and the usage views
 * call it for every lane of every report each time they are drawn. Kept per
 * kind and per the zone's offsets (on the day, and in January and July of its
 * year), so a laptop that changes zone formats in the new one.
 */
const clockFormatters = new Map<string, Intl.DateTimeFormat>()
export const clockFormat = (kind: keyof typeof CLOCK_PARTS, date: Date): string => {
  const year = date.getFullYear()
  if (Number.isNaN(year)) return date.toString()
  const zone = [date, new Date(year, 0, 1), new Date(year, 6, 1)].map(at => at.getTimezoneOffset()).join(',')
  const key = `${kind}:${zone}`
  let format = clockFormatters.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(undefined, CLOCK_PARTS[kind])
    clockFormatters.set(key, format)
  }
  return format.format(date)
}

/** A spent plan window that a `beyondPlan` cap with room pays past is not what bites (#2564). */
const capCovers = (window: UsageWindow, windows: readonly UsageWindow[]): boolean =>
  window.beyondPlan !== true && window.usedPercent >= 100 && windows.some((other) => other.beyondPlan === true && other.usedPercent < 100)

const toneFor = (remaining: number): Tone => (remaining <= 0 ? 'bad' : remaining < 20 ? 'warn' : 'good')

export const describeLimits = (limits: RateLimits | null | undefined, now = Date.now()): LimitsView | null => {
  if (!limits) return null
  const lanes = limits.lanes
  const windowOf = (lane: NonNullable<RateLimits['lanes']>[number]): UsageWindow => ({
    label: lane.scope ? `${lane.label} · ${lane.scope}` : lane.label,
    usedPercent: Math.max(0, Math.min(100, lane.usedPercent)), resetsAt: lane.resetsAt, windowMinutes: lane.windowMinutes,
    ...(lane.beyondPlan ? { beyondPlan: true } : {}),
  })
  const windows = limits.windows ?? lanes?.map(windowOf) ?? []
  // Older adapters have no observation clock. An adapter that supplies one must
  // not turn an undated or previous-cycle reading into a current compact figure.
  if (limits.fetchedAt !== undefined && !usageIsFresh({ fetchedAt: limits.fetchedAt,
    staleAfterMs: limits.staleAfterMs ?? 120_000,
    lanes: lanes?.length ? lanes : windows.map((window, index) => ({ ...window, id: String(index) })),
  }, now)) return null
  const reached = limits.reached ?? null
  const blocked = (lanes?.length ? isBlocked({ lanes, reached }) : Boolean(reached))
    ? (BLOCKED[reached ?? ''] ?? {
        title: 'Limit reached',
        detail: 'New turns will fail for now. Past sessions are still readable.',
      })
    : null

  // The window with the least left is the one that will bite first.
  const binding = lanes?.length ? bindingLane(lanes) : null
  const tightest = lanes?.length
    ? binding && remainingOf(binding) !== null ? windowOf(binding) : null
    : // A spent cap on spend past the plan is not what bites while the plan has room (#2564).
      windows.filter((window) => !idleCap(window, windows) && !capCovers(window, windows)).reduce<UsageWindow | null>(
        (best, window) => (best === null || window.usedPercent > best.usedPercent ? window : best),
        null,
      )
  const usage: UsageSummary | null = tightest
    ? (() => {
        const remaining = Math.max(0, Math.round(100 - tightest.usedPercent))
        const reset = formatReset(tightest.resetsAt, now)
        return {
          label: `${remaining}% left`,
          detail: reset ? `${tightest.label} · resets ${reset}` : tightest.label,
          remainingPercent: remaining,
          tone: blocked ? 'bad' : toneFor(remaining),
          window: tightest,
        }
      })()
    : null

  const credits = limits.unlimited
    ? { label: 'unlimited', tone: 'good' as const }
    : // A balance of 0 is a balance: read as a truth value it was none at all (#85).
      // NaN is a number to typeof, and it's what Number() makes of a balance
      // string that isn't one; that's no balance either (review, round 1).
      limits.hasCredits && typeof limits.balance === 'number' && Number.isFinite(limits.balance)
      ? { label: `${limits.balance.toLocaleString()} credits`, tone: limits.balance > 0 ? ('good' as const) : ('bad' as const) }
      : null

  return { blocked, usage, windows, credits }
}

/** Keep the vendor's last figures even when their currentness cannot be verified. */
export const retainedLimits = (limits: RateLimits | null | undefined, now: number): LimitsView | null => {
  if (!limits) return null
  const { fetchedAt: _fetchedAt, ...reading } = limits
  return describeLimits(reading, now)
}

/** Both ends must regard a dated reading as current. */
export const hostLimits = (limits: RateLimits | null | undefined, interval: import('./host-clock').HostTimeInterval | null): LimitsView | null => {
  const fetchedAt = limits?.fetchedAt
  if (!interval || typeof fetchedAt !== 'number' || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return null
  const lower = describeLimits(limits, interval.lowerMs)
  const upper = describeLimits(limits, interval.upperMs)
  return lower && upper ? lower : null
}

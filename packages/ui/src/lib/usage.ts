import {
  formatCountdown,
  formatCountdownShort,
  formatElapsed,
  formatResetCountdown,
  type AccountActivity,
  bindingLane,
  isBlocked,
  isLaneKnown,
  LOW_PERCENT,
  type LedgerReport,
  pacingAdvice,
  reachedLaneOf,
  type RuntimeId,
  remainingOf,
  usageLaneNote,
  type SpendSummary,
  todaySpendSaid,
  type UsageLane,
  type UsagePreference,
  type UsageReport,
  type UsageStanding,
  type UsageStandingStatus,
  usageStandingOf,
  usageIsFresh,
  hasStopWithoutFigures,
} from '@harnessdesk/protocol'

import { burn, MARGIN_BAND, type BurnView } from './burn'
import { clockFormat, formatReset, type Tone } from './limits'

/**
 * The arithmetic behind the Usage screen. Design: `docs/usage-dashboard.md`.
 *
 * Everything here is a pure function of a report and a clock, so the rules that
 * matter — which lane is binding, whether a longer lane gates a shorter one,
 * whether the pace holds to the reset — are tested without a browser. The
 * component decides how to draw; it decides nothing about what is true.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The Dashboard's initial spend window, shared with per-row accounting. */
export const DEFAULT_RANGE = 30

export interface AccountActivitySummary {
  readonly last30: number | null
  readonly streak: number | null
  readonly lifetime: number | null
  /** Retained for a future chart; one value per local day, oldest first. */
  readonly series: number[]
}

/**
 * Summarize the vendor's account-wide activity over the last 30 local days.
 * Dates are normalized by local calendar fields so DST days remain one day.
 * The zero-filled series stays available for a later chart.
 */
export const accountActivitySummary = (
  activity: AccountActivity,
  now: number,
): AccountActivitySummary | null => {
  const today = new Date(now)
  const first = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DEFAULT_RANGE - 1))
  const buckets = new Map<number, number>()
  for (const entry of activity.days) {
    const date = new Date(entry.day)
    const key = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
    buckets.set(key, (buckets.get(key) ?? 0) + entry.tokens)
  }

  const series = Array.from({ length: DEFAULT_RANGE }, (_, index) => {
    const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + index)
    return buckets.get(date.getTime()) ?? 0
  })
  const last30 = activity.days.length === 0
    ? null
    : series.reduce((sum, tokens) => sum + tokens, 0)

  if (
    last30 === null &&
    activity.currentStreakDays === null &&
    activity.lifetimeTokens === null
  ) return null

  return {
    last30,
    streak: activity.currentStreakDays,
    lifetime: activity.lifetimeTokens,
    series,
  }
}

/** Below this, a lane is amber. At or below zero it is spent. */
const LOW_AT = 20

/*
 * How long a window has to have been open before its pace means anything is
 * `FORECAST_NEEDS_ELAPSED` in `lib/burn.ts`, which is where the arithmetic
 * behind both the chart and the sentence now lives. One threshold, so the
 * projection on the burn-down and the line under the card cannot disagree
 * about whether there is anything to say.
 */

export interface LaneView {
  readonly id: string
  readonly label: string
  /** The lane's own wording plus its scope: "Weekly · Fable only". */
  readonly title: string
  /** The model or feature this lane is limited to, when it is limited to one. */
  readonly scope: string | null
  /** Null when the source reported a window but no figure for it. */
  readonly remainingPercent: number | null
  /** The host marked this window as refilled since the reading (`UsageLane.resetSinceRead`): its figure is gone. */
  readonly resetSinceRead?: true
  /** Extra credit on top of the plan (`UsageLane.beyondPlan`), not a window the plan runs on. */
  readonly extra?: true
  /**
   * The one sentence for this window where its figure alone would mislead (`usageLaneNote`): an empty credit cap
   * under an account that is Ready, a model used up while others work. Null when the figure says it all.
   */
  readonly note: string | null
  readonly usedPercent: number | null
  readonly tone: Tone
  readonly resetsAt: number | null
  /** "2d 3h", "3h 20m" — two units, for the headline. */
  readonly countdown: string | null
  /** "3h", "Wed" — one unit, for a compact row. */
  readonly shortCountdown: string | null
  /** Shared meter-list countdown, including its prefix and missing value. */
  readonly resetCountdown: string
  /** "Wed 6:00 PM" — the clock time to plan around. */
  readonly resetClock: string | null
  readonly known: boolean
  readonly spent: boolean
  /**
   * The shape of this window's burn, for the surface that draws it.
   *
   * Carried on the view rather than recomputed at the point of drawing, so
   * the chart, the badge beside it and the sentence under the card are three
   * renderings of one value and cannot drift apart. Null for a lane with no
   * window to plot — see `burn()`.
   */
  readonly burn: BurnView | null
  /**
   * Set when a longer lane is spent, so this one cannot be used however much
   * it shows. A session at 71% behind a spent weekly is not 71% of anything.
   */
  readonly gatedUntil: number | null
  /** How long that hold lasts, in one unit, for the row that has to say it. */
  readonly gatedFor: string | null
  /** The clock time when the longer spent window releases this lane. */
  readonly gatedClock: string | null
}

export type PaceStage = 'onTrack' | 'ahead' | 'behind'

export interface PaceView {
  readonly stage: PaceStage
  /** How far ahead (positive) or behind (negative) the even burn, in points. */
  readonly deltaPercent: number
  readonly expectedUsedPercent: number
  /** Milliseconds until the lane is spent, when it will not last to the reset. */
  readonly etaMs: number | null
  readonly willLastToReset: boolean
  /** "14% ahead of pace · runs out in 2d 9h" */
  readonly text: string
  readonly tone: Tone
}

export interface ReportView {
  /** The lane with the least left — the one that decides whether work can happen. */
  readonly hero: LaneView | null
  /** The rest, in the source's own order, capped by `maxLanes`. */
  readonly lanes: readonly LaneView[]
  /**
   * Every lane the card draws, headline included, in the source's own order.
   *
   * A card that shows one figure at the top and a list of sentences below it
   * was answering on two scales at once — "10% left" over "24% used" — and a
   * reader had to convert one into the other to see which window was the one
   * that bit. So the card draws a single table where every row means what is
   * left, and the headline is whichever row of *that* table has least: it is
   * a promotion, not a second number. Which means the table has to contain
   * the promoted row too.
   */
  readonly all: readonly LaneView[]
  /** Which row of `all` was promoted to the headline. */
  readonly heroId: string | null
  /** Counted against every lane the source reported, not the subset drawn. */
  readonly overflow: number
  readonly tone: Tone
  readonly pace: PaceView | null
  /** True when any drawn lane is held behind a spent longer one. */
  readonly gated: boolean
  /** True when nothing can run: the account-wide lane is spent, not one model's. */
  readonly blocked: boolean
  readonly reached: string | null
  /** The lane `reached` names, resolved — a scoped one says which model. */
  readonly reachedLane: LaneView | null
  readonly stale: boolean
  readonly age: string
}

/*
 * Whether an account can work at all — `remainingOf`, `bindingLane`,
 * `reachedLaneOf`, `isBlocked` — is decided in `@harnessdesk/protocol`, beside
 * the report it reads, because the host asks it too before it seats an Agent.
 * Re-exported here so every surface keeps asking this module.
 */
export { bindingLane, isBlocked, reachedLaneOf, remainingOf, type UsagePreference }

const clamp = (value: number, low: number, high: number): number =>
  value < low ? low : value > high ? high : value

/** The Dashboard's countdown words live in the protocol, so the Lead is told a reset in the same words (#2174). */
export { formatCountdown, formatCountdownShort, formatResetCountdown }

export const toneForRemaining = (remaining: number | null): Tone => {
  if (remaining === null) return 'good'
  if (remaining <= 0) return 'bad'
  return remaining < LOW_AT ? 'warn' : 'good'
}

const severityTone = (lane: UsageLane): Tone | null => {
  if (lane.severity === 'critical') return 'bad'
  if (lane.severity === 'warning') return 'warn'
  return null
}

const worst = (a: Tone, b: Tone): Tone => {
  const rank: Record<Tone, number> = { good: 0, warn: 1, bad: 2 }
  return rank[a] >= rank[b] ? a : b
}

/** The Dashboard headline's reset words, shared by account readings. */
export const describeLaneReset = (lane: LaneView, name = false): string =>
  [name && lane.title, lane.resetClock && `resets ${lane.resetClock}`, lane.countdown && `in ${lane.countdown}`]
    .filter(Boolean)
    .join(' · ')

export const describeLane = (
  lane: UsageLane,
  now: number,
  siblings: readonly UsageLane[] = [],
): LaneView => {
  const remaining = remainingOf(lane)
  const untilReset = lane.resetsAt === null ? null : lane.resetsAt - now
  const known = isLaneKnown(lane)
  const gate = gatedUntil(lane, siblings, now)
  return {
    id: lane.id,
    label: lane.label,
    title: lane.scope ? `${lane.label} · ${lane.scope}` : lane.label,
    scope: lane.scope ?? null,
    remainingPercent: remaining === null ? null : Math.round(remaining),
    ...(lane.resetSinceRead ? { resetSinceRead: true as const } : {}),
    ...(lane.beyondPlan === true ? { extra: true as const } : {}),
    note: known ? usageLaneNote(lane, siblings.length > 0 ? siblings : [lane]) : null,
    usedPercent: known ? clamp(lane.usedPercent, 0, 100) : null,
    tone: severityTone(lane) ?? toneForRemaining(remaining),
    resetsAt: lane.resetsAt,
    countdown: untilReset === null ? (lane.resetText ?? null) : formatCountdown(untilReset),
    shortCountdown:
      untilReset === null ? (lane.resetText ?? null) : formatCountdownShort(untilReset),
    resetCountdown: untilReset === null ? (lane.resetText ?? '—') : formatResetCountdown(untilReset),
    // A reset already behind us is no time to wait for: a cached read past it would say "out until 10:00 AM" at noon.
    resetClock: untilReset !== null && untilReset > 0 ? formatReset(lane.resetsAt, now) : null,
    known,
    spent: remaining !== null && remaining <= 0,
    burn: burn(lane, now),
    gatedUntil: gate,
    gatedFor: gate === null ? null : formatCountdownShort(gate - now),
    gatedClock: formatReset(gate, now),
  }
}

/**
 * When a longer lane is spent, the shorter one cannot be used either, whatever
 * its own figure says — and it cannot come back before the last of those gates
 * resets. Returns null when nothing longer is blocking.
 *
 * An unknown reset on a live blocker withholds the date rather than promising
 * an earlier one we can see.
 */
export const gatedUntil = (
  subject: UsageLane,
  lanes: readonly UsageLane[],
  now: number,
): number | null => {
  const subjectMinutes = subject.windowMinutes ?? 0
  const blockers = lanes.filter((lane) => {
    if (lane.id === subject.id || lane.placeholder === true) return false
    // A model running out blocks that model, not the session: switch models and
    // the work continues. Only an account-wide lane gates anything.
    if (lane.scope) return false
    if ((lane.windowMinutes ?? 0) <= subjectMinutes) return false
    const remaining = remainingOf(lane)
    if (remaining === null || remaining > 0) return false
    return lane.resetsAt === null || lane.resetsAt > now
  })
  if (blockers.length === 0) return null
  if (blockers.some((lane) => lane.resetsAt === null)) return null
  return blockers.reduce((latest, lane) => Math.max(latest, lane.resetsAt ?? 0), 0)
}

/**
 * Share used against share of window elapsed, in words.
 *
 * A presenter over `burn()` rather than a second calculation. The two used to
 * be one function that returned a sentence, which meant the four coordinates
 * it computed on the way — how much is gone, how much should be gone, the
 * slope, where it crosses zero — existed for the length of one expression and
 * were then spent on eight words. They are a chart, so they are now a value,
 * and this is the sentence drawn from it. Sign convention: `margin` is what is
 * left *above* the sustainable rate, and `deltaPercent` is how far *ahead of*
 * it the burn is, which is its negation.
 *
 * Null when the arithmetic would be noise: no reset, no window length, a reset
 * further away than a whole window, or a window that has barely opened.
 */
export const pace = (lane: UsageLane, now: number): PaceView | null => {
  const view = burn(lane, now)
  if (view === null || !view.forecast) return null

  const delta = -view.margin
  const expected = 100 - view.ideal
  const willLastToReset = !view.runsOut
  const etaMs = willLastToReset ? null : view.etaMs

  const stage: PaceStage =
    Math.abs(delta) <= MARGIN_BAND ? 'onTrack' : delta > 0 ? 'ahead' : 'behind'
  const rounded = Math.round(Math.abs(delta))
  const lead =
    stage === 'onTrack'
      ? 'On pace'
      : stage === 'ahead'
        ? `${rounded}% ahead of pace`
        : `${rounded}% behind pace`
  const outcome = willLastToReset
    ? 'lasts to reset'
    : etaMs !== null && etaMs > 0
      ? `runs out in ${formatCountdown(etaMs)}`
      : 'spent'
  return {
    stage,
    deltaPercent: delta,
    expectedUsedPercent: expected,
    etaMs,
    willLastToReset,
    text: `${lead} · ${outcome}`,
    tone: willLastToReset ? 'good' : 'warn',
  }
}

/**
 * How old a reading is, in words: "just now", "2m ago", "14h ago". Rounded down by the protocol's one rule
 * (`formatElapsed`), as the phone and the Lead are given it: an age never reads longer than it is (#2150).
 */
export const formatAge = (fetchedAt: number, now: number): string =>
  Number.isFinite(fetchedAt) && fetchedAt > 0 && fetchedAt <= now ? formatElapsed(fetchedAt, now) : 'read time unknown'

/**
 * What the Dashboard draws for a report — and only the Dashboard.
 *
 * A report whose own lanes are empty but which carries another sign-in's
 * figures (`unverified`: Antigravity's, read through the separate `agy` CLI)
 * is drawn with those figures, under that sign-in's name, so the card can
 * show what it has without claiming it is this agent's account. The result is
 * for drawing: readiness, the chip, alerts, the strip and the tray keep
 * reading the report itself, whose lanes are empty, and so never decide
 * anything on an account the desk cannot tie to the agent.
 */
export const drawnReport = (report: UsageReport): UsageReport => {
  const other = report.unverified
  if (!other || report.lanes.length > 0) return report
  return {
    ...report,
    account: other.whose,
    lanes: other.lanes,
    reached: other.reached,
    fetchedAt: other.fetchedAt,
    staleAfterMs: other.staleAfterMs,
    // Its source's failure is what the card's note says; the agent's own
    // error, if it has one, still reaches the chip through the report.
    error: other.error ?? report.error,
  }
}

/**
 * Which of an agent's accounts decides whether it can work.
 *
 * Lanes inside one account are conjunctive — every window has to have room, so
 * the binding lane is the one with *least* left. Accounts are the opposite:
 * signed in to two, either one will run the turn, so the account that decides
 * is the one with the *most* left. It is the rule already kept for a
 * model-scoped lane — a limit you can step around is not a limit on the agent
 * — and without it a spent second account would put a red bar on an agent
 * that has a full one beside it.
 *
 * A measured account outranks an unmeasured one even when it is nearly spent:
 * "3% left" is evidence and silence is not, and a surface that let silence win
 * would go blank on the agent it had most to say about. When every account is
 * spent the one that comes back soonest decides, because when is the only
 * question left. Ties keep the source's own order.
 */
export const workingAccount = (
  reports: readonly UsageReport[],
  preferenceFor: (report: UsageReport) => UsagePreference = () => ({}),
): UsageReport | null => {
  let best: UsageReport | null = null
  for (const report of reports) {
    if (best === null || outbids(report, best, preferenceFor)) best = report
  }
  return best
}

/** 1 measured and usable, 2 usable but unmeasured, 3 spent. Lower decides. */
const accountRank = (report: UsageReport, preferenceFor: (report: UsageReport) => UsagePreference): 1 | 2 | 3 => {
  if (isBlocked(report)) return 3
  const lane = bindingLane(report.lanes, preferenceFor(report))
  return lane !== null && remainingOf(lane) !== null ? 1 : 2
}

const leftOf = (report: UsageReport, preferenceFor: (report: UsageReport) => UsagePreference): number => {
  const lane = bindingLane(report.lanes, preferenceFor(report))
  const remaining = lane === null ? null : remainingOf(lane)
  return remaining ?? 0
}

/** When it comes back, or infinity for a hold whose end nobody reported. */
const returnsAt = (report: UsageReport, preferenceFor: (report: UsageReport) => UsagePreference): number => {
  const lane = bindingLane(report.lanes, preferenceFor(report))
  return lane?.resetsAt ?? Number.POSITIVE_INFINITY
}

const outbids = (
  candidate: UsageReport,
  holder: UsageReport,
  preferenceFor: (report: UsageReport) => UsagePreference,
): boolean => {
  const rank = accountRank(candidate, preferenceFor)
  const held = accountRank(holder, preferenceFor)
  if (rank !== held) return rank < held
  if (rank === 1) return leftOf(candidate, preferenceFor) > leftOf(holder, preferenceFor)
  if (rank === 3) return returnsAt(candidate, preferenceFor) < returnsAt(holder, preferenceFor)
  return false
}

/**
 * One card's view of one account.
 *
 * `maxLanes` is how many rows beside the headline the card can draw; the
 * overflow count is measured against every reported lane, so a lane dropped by
 * the cap is still accounted for rather than silently gone.
 */
export const describeReport = (
  report: UsageReport,
  { now, maxLanes = 3, preference }: { now: number; maxLanes?: number; preference?: UsagePreference },
): ReportView => {
  const drawable = report.lanes.filter((lane) => lane.placeholder !== true)
  const heroLane = bindingLane(report.lanes, preference)
  const hero = heroLane ? describeLane(heroLane, now, report.lanes) : null
  const rest = drawable.filter((lane) => lane.id !== heroLane?.id)
  const shown = rest.slice(0, Math.max(0, maxLanes))
  const lanes = shown.map((lane) => describeLane(lane, now, report.lanes))
  // The same set the card is allowed to draw, but in the source's order and
  // with the headline back among its peers.
  const drawn = new Set<string>(shown.map((lane) => lane.id))
  if (heroLane) drawn.add(heroLane.id)
  const all = drawable
    .filter((lane) => drawn.has(lane.id))
    .map((lane) => describeLane(lane, now, report.lanes))
  const heroPace = heroLane ? pace(heroLane, now) : null
  const gated = [hero, ...lanes].some((view) => view !== null && view.gatedUntil !== null)

  const reachedRaw = reachedLaneOf(report)
  const reachedLane = reachedRaw ? describeLane(reachedRaw, now, report.lanes) : null
  const blocked = isBlocked(report)

  let tone: Tone = hero?.tone ?? 'good'
  if (blocked || gated) tone = 'bad'
  // A model that is out is worth amber on the card, and no more: the account
  // still works with a different one.
  else if (reachedLane) tone = worst(tone, 'warn')
  if (heroPace && !heroPace.willLastToReset) tone = worst(tone, 'warn')

  return {
    hero,
    lanes,
    all,
    heroId: heroLane?.id ?? null,
    overflow: Math.max(0, drawable.length - (heroLane ? 1 : 0) - shown.length),
    tone,
    pace: heroPace,
    gated,
    blocked,
    reached: report.reached,
    reachedLane,
    stale: !usageIsFresh(report, now),
    age: formatAge(report.fetchedAt, now),
  }
}

/**
 * Cards come in the order of what is about to bite, read on each account's
 * standing (`usageStandingOf`) so the order never disagrees with the word on
 * the card: in debt, then out, then running out before the reset, then low,
 * then ready, and last an account whose read failed — its figures are a
 * cached guess, so they never sort it ahead of one that answered. Within a
 * standing, least left first; an agent with no figure to sort on still sorts
 * by whether it has spend to show, so an empty card never outranks a real one.
 */
export const byUrgency = (reports: readonly UsageReport[], now: number): readonly UsageReport[] => {
  const ranks = new Map(reports.map((report) => [report, rank(report, now)] as const))
  return [...reports].sort((a, b) => ranks.get(a)! - ranks.get(b)!)
}

const STANDING_ORDER: Readonly<Record<UsageStandingStatus, number>> = {
  overdrawn: 0,
  out: 1,
  short: 2,
  low: 3,
  ready: 4,
  unknown: 5,
}

const rank = (report: UsageReport, now: number): number => {
  const standing = usageStandingOf(report, now)
  // A failed refresh keeps its last figures for the card to show, marked stale; the order never sorts on them.
  const failed = report.error !== null
  const status = failed ? 'unknown' : standing.status
  const left = status === 'unknown' ? null : standing.left
  // No measurable lane: after every metered account in its standing, but before an empty one.
  const within = left ?? (report.spend ? 1_000 : 1_001)
  return STANDING_ORDER[status] * 10_000 + within
}

/** A prepaid balance a card can actually print: every figure in it nameable. */
export interface Balance {
  readonly remaining: number
  /** Null where the source knows what is left but not what is gone. */
  readonly used: number | null
  readonly unit: string
}

/**
 * The balance a card may print, or none at all.
 *
 * `UsageCredits.remaining` is typed `number | null` and `NaN` is a number to
 * both `typeof` and that type, so a naive read would print "NaN credits" in
 * the place a figure goes. A balance nobody can name is no balance: this mutes
 * rather than captioning a figure as money. `used` is read on its own,
 * because a source may know what is left without knowing what is gone. A zero
 * balance is still a balance (#85) — only what is not finite is none.
 *
 * The one reading every surface shares — the Dashboard card, the Plans
 * table's own `runwayDaysOf`/`ownUnitOf`, and the shape bodies — so a fresh
 * rule (like B6's "unknown is never zero") only has to be written once.
 */
export const balanceOf = (credits: UsageReport['credits']): Balance | null => {
  if (!credits) return null
  const remaining = credits.remaining
  if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return null
  const used = typeof credits.used === 'number' && Number.isFinite(credits.used) ? credits.used : null
  return { remaining, used, unit: credits.unit }
}

/**
 * Whether an account's headline is worth attention: spent or low, in this
 * module's own words for it — the same tone `toneForRemaining` gives a card's
 * figure. A report with no plan lane at all (pay-as-you-go, a prepaid
 * balance) earns a place here only once its balance itself is spent; a quiet
 * balance sitting well above zero is not something to triage.
 *
 * Read on the report's own lanes, never a borrowed or unverified sign-in's:
 * alerts and the Plans table's status chip must never decide on another
 * sign-in's figures. Every account-wide lane counts, not only the headline —
 * a healthy Session hiding a low Weekly used to read as nothing wrong. A
 * model-scoped lane (`lane.scope`) counts only when it is the headline
 * itself — a spent model is not a spent account.
 *
 * The one rule both Overview's "N low" count and the Plans table's own status
 * chip read (`plans-table.ts`'s `statusOf`) — it used to be a second copy
 * there, disagreeing on `report.error`, `view.gated`, a `severity: 'critical'`
 * lane, and exactly this "healthy Session, low Weekly" case.
 */
export const reportNeedsAttention = (report: UsageReport, now: number): boolean =>
  usageStandingOf(report, now).status !== 'ready'

/**
 * An account the person has to act on: out of allowance, overdrawn, or signed out. Low, short and an unread figure are
 * notes the Dashboard shows; they move with every refresh and ask nothing of the person, so no badge counts them.
 */
export const reportNeedsYou = (report: UsageReport, now: number): boolean => {
  if (report.error) return report.error.needsSignIn === true
  const status = usageStandingOf(report, now).status
  return status === 'out' || status === 'overdrawn'
}

/*
 * Where an account stands, in one word every surface shares — decided in
 * `@harnessdesk/protocol` (`usageStandingOf`), because the host sends the same
 * word to the phone. Re-exported here so every surface keeps asking this module.
 */
export { usageStandingOf, type UsageStanding, type UsageStandingStatus }

export const STANDING_LABEL: Readonly<Record<UsageStandingStatus, string>> = {
  ready: 'Ready',
  low: 'Low',
  short: 'May run out early',
  out: 'Out',
  overdrawn: 'Overdrawn',
  // A read that answered without figures it could use, or failed: it reported, so it is not "Not reporting".
  unknown: 'Unknown',
}

/**
 * What each standing word means, for its chip's hover: the word is the same
 * on every card, so its explanation is a title, never a second line.
 */
export const STANDING_TITLE: Readonly<Record<UsageStandingStatus, string>> = {
  ready: 'Every limit has room, and lasts until it resets at the rate it is going.',
  low: `A limit is under ${LOW_PERCENT}% left, or the agent flagged one, but at this rate it lasts until it resets.`,
  short: 'At the rate it is going, a limit runs out before it resets. Slow down, or move work to another account, to keep going until then.',
  out: 'A limit is used up. The agent works again when it resets.',
  overdrawn: 'The balance is below zero.',
  unknown: 'The agent answered, but not with figures that say how much is left.',
}

/** A reading too old, or read at a time the clock cannot confirm, to say where an account stands now. */
export const NOT_CURRENT_LABEL = 'Not current'
export const NOT_CURRENT_TITLE = 'These are the last figures the agent reported, read too long ago to say where it stands now; it may have used more since. Refresh asks again.'

/** The word for a tracked agent nothing answered for (`isSilentUsage`): the same on every surface, the phone's included. */
export const NOT_REPORTING_LABEL = 'Not reporting'
export const NOT_REPORTING_TITLE = 'The agent has not said how much is left. Nothing is wrong; there is just no figure to show.'
/** An account whose figures need a sign-in: what the chip means and where to fix it. */
export const UNAVAILABLE_LABEL = 'Unavailable'
export const UNAVAILABLE_TITLE = 'The agent is not signed in, so it cannot say how much is left. Sign in from Agents.'

/**
 * Whether a usage read has finished for this agent, from the snapshot's `usageAsked`: only such an agent with no
 * reading is Not reporting. An absent list is a fixture's snapshot, where every agent counts as asked.
 */
export const usageAskedOf = (asked: readonly RuntimeId[] | undefined) => (runtime: RuntimeId): boolean =>
  asked === undefined || asked.includes(runtime)

export const STANDING_TONE: Readonly<Record<UsageStandingStatus, 'success' | 'warning' | 'danger' | 'neutral'>> = {
  ready: 'success',
  low: 'warning',
  short: 'warning',
  out: 'danger',
  overdrawn: 'danger',
  unknown: 'neutral',
}

/**
 * A moment to plan around, in the words a person would use: "2:47 PM" today,
 * "Thu 9:00 AM" this week, "Nov 14" past that — a weekday a month out names
 * four different days.
 */
export const formatWhen = (at: number, now: number): string => {
  const date = new Date(at)
  const time = clockFormat('time', date)
  if (new Date(now).toDateString() === date.toDateString()) return time
  if (at - now < 6 * DAY) return `${clockFormat('weekday', date)} ${time}`
  return clockFormat('day', date)
}

/**
 * The standing as a time, never as a rate: "Runs out ~2:47 PM, before its
 * 4:43 PM reset", "Lasts to its 3:53 PM reset", "Back Thu 9:00 AM". "Over
 * pace" and "under pace" are gone — the same words meant opposite things on
 * the badge and in the burn-down's own vocabulary, and a time needs no legend.
 *
 * Null when there is nothing true to say: no reset, or a window too new to
 * forecast and nothing spent.
 */
export const standingSentence = (standing: UsageStanding, now: number): string | null => {
  const resetsAt = standing.lane?.resetsAt ?? null
  switch (standing.status) {
    case 'out':
      // Past its reset the cached report is still Out until the next read; "Back 10:00 AM" at noon would be wrong.
      return standing.backAt !== null && standing.backAt > now ? `Back ${formatWhen(standing.backAt, now)}` : null
    case 'short':
      return standing.runsOutAt === null
        ? null
        : resetsAt !== null
          ? `Runs out ~${formatWhen(standing.runsOutAt, now)}, before its ${formatWhen(resetsAt, now)} reset`
          : `Runs out ~${formatWhen(standing.runsOutAt, now)}`
    case 'ready':
    case 'low':
      return resetsAt !== null && resetsAt > now && standing.lane !== null && burn(standing.lane, now)?.forecast
        ? `Lasts to its ${formatWhen(resetsAt, now)} reset`
        : resetsAt !== null && resetsAt > now
          ? `Resets ${formatWhen(resetsAt, now)}`
          : null
    case 'overdrawn':
      return 'Overdrawn — top up to use it'
    case 'unknown':
      return null
  }
}

export interface RunwaySummary {
  readonly exhausted: readonly UsageReport[]
  readonly low: readonly UsageReport[]
  readonly metered: number
  readonly total: number
  /** The soonest reset among the spent lanes, so the sentence can name it. */
  readonly nextReturn: number | null
  /** What needs saying about every plan at once, or null when nothing does — a calm page says nothing rather than "Nothing is close to a limit". */
  readonly headline: string | null
  readonly detail: string
}

/** Whether a report carries a balance a person could read — a finite one. */
const hasBalance = (report: UsageReport): boolean =>
  typeof report.credits?.remaining === 'number' && Number.isFinite(report.credits.remaining)

/** A report with no window at all: whatever it has spent is a balance, not a quota. */
const isBalanceOnly = (report: UsageReport): boolean => bindingLane(report.lanes) === null && hasBalance(report)

/**
 * What to call more than one spent account. Amp and Cline have only a
 * balance, so a plural sentence has to say "credits" when every one of them
 * is balance-only, "quota" when none is, and both when it is a mix — the
 * word a single spent account already gets, said for a group (review round 4:
 * this used to say "quota" even when every exhausted account was a balance).
 */
const exhaustedWord = (reports: readonly UsageReport[], onCredits: (report: UsageReport) => boolean): string => {
  const credits = reports.filter(onCredits).length
  if (credits === 0) return 'quota'
  if (credits === reports.length) return 'credits'
  return 'credits or quota'
}

/**
 * The one line above the cards.
 *
 * It answers "can I work?" before the reader has looked at a single card, and
 * it names the agent when there is only one to name — a count is worse than a
 * name when the count is one.
 */
export const runway = (
  reports: readonly UsageReport[],
  nameFor: (report: UsageReport) => string,
  now: number,
): RunwaySummary => {
  // A prepaid balance is usage reported as much as a window is: Amp's and
  // Cline's accounts have nothing else, and one of them at zero cannot run a
  // turn, which this line exists to say before anyone reads a card.
  const metered = reports.filter((report) => bindingLane(report.lanes) !== null || hasBalance(report) || hasStopWithoutFigures(report))
  // Figures for another sign-in (`unverified`) never count as an agent's own,
  // here or anywhere; they are only named, so the line above a card full of
  // them does not read as a contradiction of it.
  const borrowed = reports.filter(
    (report) => report.lanes.length === 0 && (report.unverified?.lanes.length ?? 0) > 0,
  )
  // Sorted by the one standing every card and the phone say, so the line above them never disagrees with them.
  const standings = new Map(metered.map((report) => [report, usageStandingOf(report, now)] as const))
  const statusOf = (report: UsageReport): UsageStandingStatus | undefined => standings.get(report)?.status
  const exhausted = metered.filter((report) => statusOf(report) === 'out' || statusOf(report) === 'overdrawn')
  const low = metered.filter((report) => statusOf(report) === 'low' || statusOf(report) === 'short')
  // Out of credits when the balance decided — no window at all, or the source said the credits are what it hit.
  const onCredits = (report: UsageReport): boolean =>
    isBalanceOnly(report) || (hasBalance(report) && standings.get(report)?.lane === null)

  const returns = exhausted
    .map((report) => standings.get(report)?.backAt ?? null)
    .filter((at): at is number => at !== null && at > now)
  const nextReturn = returns.length > 0 ? Math.min(...returns) : null

  const only = exhausted[0]
  const headline =
    exhausted.length === 1 && only
      ? statusOf(only) === 'overdrawn'
        ? `${nameFor(only)} is overdrawn.`
        : `${nameFor(only)} is out of ${onCredits(only) ? 'credits' : 'quota'}.`
      : exhausted.length > 1
        ? `${exhausted.length} runtimes are out of ${exhaustedWord(exhausted, onCredits)}.`
        : low.length === 1
          ? `${nameFor(low[0] as UsageReport)} is running low.`
          : low.length > 1
            ? `${low.length} runtimes are running low.`
            : metered.length > 0
              ? null
              : borrowed.length > 0
                ? `No runtime here reports its own plan usage — ${
                    borrowed.length === 1
                      ? `${nameFor(borrowed[0] as UsageReport)} shows`
                      : `${borrowed.length} runtimes show`
                  } another sign-in's.`
                : 'No runtime here reports plan usage.'

  const parts: string[] = []
  if (nextReturn !== null) {
    const back = formatCountdown(nextReturn - now)
    if (back) parts.push(`Back in ${back}`)
  }
  if (metered.length > 0) {
    parts.push(
      `${metered.length} of ${reports.length} ${reports.length === 1 ? 'runtime reports' : 'runtimes report'} usage`,
    )
  }

  return {
    exhausted,
    low,
    metered: metered.length,
    total: reports.length,
    nextReturn,
    headline,
    detail: parts.join(' · '),
  }
}

/**
 * "Right now": the one sentence above the cards that answers which agent to
 * start on, before anyone reads a card. "Start on Claude Code — 78% left, and
 * it lasts to its 3:53 PM reset. Codex is out until 4:50 PM."
 *
 * Read on each account's own standing (`usageStandingOf`), so it can never
 * recommend an account a card calls Out. Null when there is no choice to make
 * — fewer than two measured accounts — so the page falls back to `runway`'s
 * headline rather than telling someone with one agent to start on it.
 */
export const rightNow = (
  reports: readonly UsageReport[],
  nameFor: (report: UsageReport) => string,
  now: number,
): string | null => {
  const read = reports
    .filter((report) => bindingLane(report.lanes) !== null)
    .map((report) => ({ report, standing: usageStandingOf(report, now) }))
  if (read.length < 2) return null
  // A funded balance with no window is room this comparison cannot weigh, so it is no comparison either.
  const funded = (report: UsageReport): boolean =>
    bindingLane(report.lanes) === null && !report.error && report.credits !== null &&
    (report.credits.unlimited === true || (typeof report.credits.remaining === 'number' && report.credits.remaining > 0))
  if (reports.some(funded)) return null
  // Nor can it weigh an account whose read failed, windows or none: it may have more room than any it names.
  if (reports.some((report) => report.error)) return null
  // A window with no reading, or an account whose read failed, may have more room than any measured one, so there is
  // no comparison to make.
  if (read.some(({ standing }) => standing.status === 'unknown' || (standing.left === null && (standing.status === 'ready' || standing.status === 'low' || standing.status === 'short')))) return null
  // By the name said, not the runtime: two runtimes registered under one name are as ambiguous as one runtime's two accounts.
  const sameName = (report: UsageReport): number => reports.filter((other) => nameFor(other) === nameFor(report)).length
  const label = (report: UsageReport): string =>
    sameName(report) > 1 && report.account ? `${nameFor(report)} (${report.account})` : nameFor(report)
  // Two of one name with no account to tell them apart: "Start on Agent" would not say which, so say nothing.
  const ambiguous = (report: UsageReport | undefined): boolean =>
    report !== undefined && sameName(report) > 1 && !report.account

  const ORDER: Partial<Record<UsageStandingStatus, number>> = { ready: 0, low: 1, short: 2 }
  const usable = read
    .filter(({ standing }) => ORDER[standing.status] !== undefined && standing.left !== null)
    .sort((a, b) => (ORDER[a.standing.status] ?? 9) - (ORDER[b.standing.status] ?? 9) || (b.standing.left ?? 0) - (a.standing.left ?? 0))
  const out = read
    .filter(({ standing }) => standing.status === 'out' && standing.backAt !== null && standing.backAt > now)
    .sort((a, b) => (a.standing.backAt ?? 0) - (b.standing.backAt ?? 0))

  const best = usable[0]
  if (!best) {
    // "Nothing has room" and "back first" are claims about every account: an unknown reading may have room, and an
    // Out with no return time may come back sooner. Without that certainty, the page's own summary says it.
    // Every report counts here, not only the measured ones: a funded balance is room even with no window to read.
    // A debt has no return time to compare either — a top-up can restore it before any reset.
    const settled = reports.every((report) => {
      const standing = usageStandingOf(report, now)
      return standing.status === 'out' && standing.backAt !== null && standing.backAt > now
    })
    const first = settled ? out[0] : undefined
    return first && !ambiguous(first.report)
      ? `Nothing has room right now — ${label(first.report)} is back first, at ${formatWhen(first.standing.backAt ?? now, now)}.`
      : null
  }
  if (ambiguous(best.report)) return null
  const sentence = standingSentence(best.standing, now)
  const tail = sentence ? `, and it ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}` : ''
  const lead = `Start on ${label(best.report)} — ${best.standing.left}% left${tail}.`
  const firstOut = out[0]
  if (!firstOut || ambiguous(firstOut.report)) return lead
  const more = out.length > 1 ? ` (and ${out.length - 1} more)` : ''
  return `${lead} ${label(firstOut.report)}${more} is out until ${formatWhen(firstOut.standing.backAt ?? now, now)}.`
}

/**
 * The pacing note: which account to use first because its window is about to refill with most of it unspent, and
 * when. "Use Agent A (team@acme.dev) first — its Weekly has 70% left and resets Sun 8:00 AM." The same answer the
 * Lead gives (`pacingAdvice`, `@harnessdesk/protocol`), so the desk and the Lead never name different accounts.
 *
 * Only the use-first case is a note: "the one that refills soonest" is an order, not news, and `rightNow` already
 * says where to start. A failed or stale reading never decides it, and with one account there is no "first".
 */
export const pacingNote = (
  reports: readonly UsageReport[],
  nameFor: (report: UsageReport) => string,
  now: number,
): string | null => {
  if (reports.length < 2) return null
  const advice = pacingAdvice(reports.map((report, at) => ({ id: String(at), report })), now)
  if (!advice || advice.reason !== 'use-first') return null
  const chosen = reports[Number(advice.id)]
  if (!chosen) return null
  const sameName = reports.filter((other) => nameFor(other) === nameFor(chosen)).length
  // Two of one name with no account to tell them apart would not say which.
  if (sameName > 1 && !chosen.account) return null
  const label = sameName > 1 ? `${nameFor(chosen)} (${chosen.account})` : nameFor(chosen)
  return `Use ${label} first — its ${advice.laneLabel} has ${advice.remainingPercent}% left and resets ${formatWhen(advice.resetsAt, now)}.`
}

/** "$2.92", "$373", "$4,639" — cents only where they carry information. */
/**
 * A plan name fit to sit on a badge.
 *
 * Sources disagree about case for the same word — Cursor says `Pro`, Codex
 * reports its login method as `team` — and a badge that reads "team" next to
 * one that reads "Pro" looks like two different kinds of fact. Only a label
 * with no capitals at all is touched, so `Max 20x` is left exactly as its
 * source wrote it. An identifier written with underscores (`self_serve_team`)
 * reads as words, since an underscore is not a word break to `\b`.
 */
export const planLabel = (plan: string | null): string | null => {
  const trimmed = plan?.trim()
  if (!trimmed) return null
  if (/[A-Z]/.test(trimmed)) return trimmed
  // Underscores at the ends become spaces too, so trim again: a name that was
  // only underscores is no name, and must not reach a chip as a blank one.
  const words = trimmed.replace(/_+/g, ' ').trim()
  if (!words) return null
  return words.replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
}

export const formatMoney = (amount: number | null, currency = 'USD'): string | null => {
  if (amount === null || !Number.isFinite(amount)) return null
  // The tail of a model list is all fractions of a dollar, so a third digit
  // keeps those rows from reading "$0.00" — without forcing a trailing zero
  // onto the ones that do not need it.
  const most = amount === 0 ? 0 : Math.abs(amount) < 1 ? 3 : 2
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      minimumFractionDigits: Math.min(most, 2),
      maximumFractionDigits: most,
    }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}

/**
 * What the spend figure is worth saying about itself.
 *
 * Takes the two fields rather than a whole summary, so the card and the band
 * — which carry different shapes around the same two facts — say it the same
 * way.
 */
/**
 * What the figures in the money band are, after "Last 30 days —".
 *
 * The band said "what these tokens would have cost at public API rates. Not a
 * bill." of every total, which stopped being true the day an agent's own cost
 * could be counted: OpenCode's and Cline's figures are what they recorded, a
 * free model's zero included, and some of those are bills.
 */
export const spendHint = (provenance: SpendSummary['provenance'] | undefined): string => {
  switch (provenance) {
    case 'vendorMetered':
      return 'what the runtimes recorded these tokens cost.'
    case 'mixed':
      return 'what the runtimes recorded, where they did, and public API rates for the rest. Not all of it is a bill.'
    default:
      return 'what these tokens would have cost at public API rates. Not a bill.'
  }
}

/**
 * How the page's own sentence names what the work cost. "At public rates" was
 * all of it until agents recorded their own costs; where they do, it is only
 * part of it. Until the ledger arrives it reads as list price, as the band's
 * own subtitle does.
 */
export const costClause = (provenance: SpendSummary['provenance'] | undefined): string => {
  switch (provenance) {
    case 'vendorMetered':
      return 'what the work cost as the runtimes recorded it'
    case 'mixed':
      return 'what the work cost as the runtimes recorded it or at public rates'
    default:
      return 'what the work cost at public rates'
  }
}

/**
 * The caveat under the *Where it went* table.
 *
 * A row is short only when a call in it has no price at all. With none short,
 * it says where the prices came from: a public rate is no longer the only
 * source, since Cline and OpenCode record what each call cost them.
 */
export const pricedNote = (
  unpriced: number,
  provenance: SpendSummary['provenance'] | undefined,
): string => {
  if (unpriced === 1) {
    return 'One of these rows includes a model with no public price, so the real cost is higher than shown.'
  }
  if (unpriced > 1) {
    return `${unpriced} of these rows include models with no public price, so the real cost is higher than shown.`
  }
  switch (provenance) {
    case 'vendorMetered':
      return 'Every call in this window carries the cost its runtime recorded, so none is left out.'
    case 'mixed':
      return "Every call in this window carries a cost — its runtime's record or a public price — so none is left out."
    default:
      return 'Every call in this window has a public price, so these figures are exact.'
  }
}

/** What an agent's "$… today" counts, said where the figure stands. */
export const todaySpendTitle = todaySpendSaid

/**
 * What a cost figure is, said right after it on a line of its own: "$43.24 list-price equivalent". A day's line
 * gave a bare amount, and nothing said whether it was billed or priced from the tokens (UX round 12-15). Null when
 * the basis is unknown, which the figure's own unpriced words already say.
 */
export const costBasisWords = (provenance: SpendSummary['provenance']): string | null => {
  switch (provenance) {
    case 'listPrice':
      return 'list-price equivalent'
    case 'vendorMetered':
      return 'as the agents recorded'
    case 'mixed':
      return 'recorded or list-price'
    default:
      return null
  }
}

/**
 * The same basis in a word or two, for a tile where the figure has to stay on one line: "$11,539 list price". The
 * full words (`costBasisWords`) go on its hover. The Overview's total said only "Usage cost" beside Paid, with
 * nothing saying it was priced rather than billed (UX round 12-15).
 */
export const costBasisShort = (provenance: SpendSummary['provenance']): string | null => {
  switch (provenance) {
    case 'listPrice':
      return 'list price'
    case 'vendorMetered':
      return 'recorded'
    case 'mixed':
      return 'mixed'
    default:
      return null
  }
}

export const provenanceLabel = (spend: Pick<SpendSummary, 'provenance'>): string => {
  switch (spend.provenance) {
    case 'listPrice':
      return 'List-price equivalent'
    case 'vendorMetered':
      return 'Plan metered'
    case 'mixed':
      return 'Metered and list-price'
    case 'unknown':
      return 'Spend unavailable'
    default: {
      // A new `SpendProvenance` member fails to compile here; a value from
      // outside the union at run time says so rather than claiming a basis.
      const unhandled: never = spend.provenance
      void unhandled
      return 'Pricing method unknown'
    }
  }
}

export const coverageLabel = (spend: Pick<SpendSummary, 'coverage'> & Partial<Pick<LedgerReport, 'accounting' | 'daily'>>): string | null => {
  const coverage = spend.coverage
  if (!coverage) return null
  if (spend.accounting && spend.daily) {
    const reportedDays = new Set(spend.daily.filter(day => day.accounting !== 'unreported').map(day => day.day))
    return `${reportedDays.size} of ${coverage.daysRequested} days with reported usage`
  }
  return `${coverage.daysCovered} of ${coverage.daysRequested} days with usage`
}

export const reportedCount = (count: string | undefined, accounting: LedgerReport['accounting']): string =>
  accounting === 'unreported' ? 'Not reported' : count === undefined ? '—' : accounting === 'partial' ? `${count} known` : count

/** Describe only time claims that hold at both ends of the Host interval. */
export const describeHostReport = (
  report: UsageReport,
  interval: import('./host-clock').HostTimeInterval | null,
  options: { maxLanes?: number; preference?: UsagePreference } = {},
): ReportView => {
  const lower = describeReport(report, { ...options, now: interval?.lowerMs ?? report.fetchedAt })
  const upper = interval ? describeReport(report, { ...options, now: interval.upperMs }) : null
  const rounded = (value: number, scale: number) => Math.round(value * scale) / scale
  const stableBurn = (a: BurnView | null, b: BurnView | null): BurnView | null => {
    if (!interval || lower.stale || !upper || upper.stale || !a || !b) return null
    const sameGeometry = rounded(a.elapsed, 1000) === rounded(b.elapsed, 1000) &&
      rounded(a.projectedAt, 1000) === rounded(b.projectedAt, 1000) &&
      rounded(a.projectedLeft, 10) === rounded(b.projectedLeft, 10)
    const sameWords = a.status === b.status && a.forecast === b.forecast && a.runsOut === b.runsOut &&
      Math.round(a.margin) === Math.round(b.margin) &&
      formatCountdown(a.resetsAt - interval.lowerMs) === formatCountdown(b.resetsAt - interval.upperMs) &&
      formatCountdown(a.etaMs ?? 0) === formatCountdown(b.etaMs ?? 0) &&
      formatWhen(interval.lowerMs + (a.etaMs ?? 0), interval.lowerMs) === formatWhen(interval.upperMs + (b.etaMs ?? 0), interval.upperMs)
    if (!sameGeometry || !sameWords) return null
    return { ...a, elapsed: rounded(a.elapsed, 1000), projectedAt: rounded(a.projectedAt, 1000), projectedLeft: rounded(a.projectedLeft, 10) }
  }
  const lane = (first: LaneView | null): LaneView | null => {
    if (!first) return null
    const second = upper?.all.find(item => item.id === first.id) ?? (upper?.reachedLane && upper.reachedLane.id === first.id ? upper.reachedLane : null)
    const current = Boolean(second && upper && !lower.stale && !upper.stale)
    return {
      ...first,
      countdown: current && second && first.countdown === second.countdown ? first.countdown : null,
      shortCountdown: current && second && first.shortCountdown === second.shortCountdown ? first.shortCountdown : null,
      resetCountdown: current && second && first.resetCountdown === second.resetCountdown ? first.resetCountdown : '—',
      resetClock: current && second && first.resetClock === second.resetClock ? first.resetClock : null,
      gatedUntil: second && !lower.stale && !upper?.stale && first.gatedUntil === second.gatedUntil ? first.gatedUntil : null,
      gatedFor: second && !lower.stale && !upper?.stale && first.gatedFor === second.gatedFor ? first.gatedFor : null,
      gatedClock: second && !lower.stale && !upper?.stale && first.gatedClock === second.gatedClock ? first.gatedClock : null,
      burn: stableBurn(first.burn, second?.burn ?? null),
    }
  }
  const stablePace = upper && !lower.stale && !upper.stale && lower.pace && upper.pace &&
    lower.pace.stage === upper.pace.stage && lower.pace.tone === upper.pace.tone &&
    lower.pace.willLastToReset === upper.pace.willLastToReset && lower.pace.text === upper.pace.text ? lower.pace : null
  return {
    ...lower,
    hero: lane(lower.hero),
    lanes: lower.lanes.map(item => lane(item)!),
    all: lower.all.map(item => lane(item)!),
    reachedLane: lane(lower.reachedLane),
    pace: stablePace,
    // A source-reported stop has no freshness deadline. The host clears it when there is evidence it ended.
    stale: !hasStopWithoutFigures(report) && (!upper || lower.stale || upper.stale),
    age: upper && lower.age === upper.age ? lower.age : 'read time unverified',
  }
}

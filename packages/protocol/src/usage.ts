import type { RuntimeId } from './ids.js'

/**
 * What every plan has left, and what it cost.
 *
 * Design: `docs/usage-dashboard.md`. Four facts travel here and they must never
 * be collapsed into one another: the plan's rolling `lanes`, a prepaid
 * `credits` balance, the `reached` signal (the only one that means turns will
 * fail), and `spend`. A plan user who never bought credits has no balance and
 * is perfectly able to work.
 *
 * `RateLimits` on the session stays what it is — one runtime answering for
 * itself, live. This is the wider surface: several sources, several accounts,
 * money, and the freshness of each.
 */

/** One rolling allowance, as some source reported it. */
export interface UsageLane {
  /**
   * Stable across refreshes so a client can follow one lane over time:
   * `session`, `weekly`, `weekly:fable`. Not a display string.
   */
  readonly id: string
  /** The source's own wording for the window. Never invented here. */
  readonly label: string
  /**
   * Raw, and deliberately not clamped: an over-quota figure carries meaning
   * for pace. Clamp at the point of drawing, not here.
   */
  readonly usedPercent: number
  readonly windowMinutes: number | null
  /** Epoch milliseconds. */
  readonly resetsAt: number | null
  /** Some sources give words rather than a date ("tomorrow, 12:28 PM"). */
  readonly resetText?: string | null
  /** What this lane limits, when it is narrower than the plan: a model family, a surface. */
  readonly scope?: string | null
  /** The source's own severity, when it has an opinion. Overrides the one derived from what is left. */
  readonly severity?: 'normal' | 'warning' | 'critical' | null
  /**
   * False when the source gave reset metadata but no usage figure.
   *
   * Absent this flag a client draws 0% used, which reads as "plenty" — the
   * opposite of "we do not know". Defaults to true, so a source that says
   * nothing about it is taken at its word.
   */
  readonly usageKnown?: boolean
  /**
   * Set by the host (`markResetSinceRead`), never by a source: this lane's window has refilled since the reading, so
   * its figure is last cycle's and `usageKnown` is false. The other lanes of the report keep theirs.
   */
  readonly resetSinceRead?: true
  /**
   * Set by the host beside `resetSinceRead` when the source itself had said `usageKnown: false`, so taking the mark
   * off leaves the source's own word in place rather than removing it.
   */
  readonly unknownBeforeReset?: true
  /**
   * True when this lane was synthesized to stand in for one the source did not
   * actually report — a zeroed session window for an account with no live
   * session. A real lane freshly reset to zero is not a placeholder.
   */
  readonly placeholder?: boolean
  /**
   * The vendor's own unit for this lane, when it is worth saying beside
   * `usedPercent`. `usedPercent` stays the one scale every lane is compared
   * on — this never replaces it, only adds the unit a person would ask
   * "used out of what" in. Optional and unread by any binding today.
   */
  readonly unit?: 'percent' | 'requests' | 'credits' | 'acu' | 'usd'
  /** The raw figure `unit` is denominated in, when the source gives one — a request count, a credit balance. Never a second `usedPercent`. */
  readonly used?: number | null
  /** The ceiling `used` is measured against, in the same `unit`. */
  readonly limit?: number | null
  /**
   * Whether this lane is the plan's included allowance or metered overage on
   * top of it. Two lanes with the same `scope` and different `layer` are not
   * duplicates — they are the two halves of one figure — and must never be
   * summed into one bar.
   */
  readonly layer?: 'plan' | 'overage'
  /**
   * A cap on what may be spent once the plan's own windows are used up — a
   * workspace's monthly credit cap on one member. It is not a window the plan
   * runs on: spent on its own it stops nothing, because the plan's windows
   * still carry turns (#2564). It binds only when one of those windows is
   * spent too, or when the account reports no plan window at all (`idleCap`).
   */
  readonly beyondPlan?: boolean
  /**
   * Set on one model's limit (`scope`) that its source says is not the one in force. Its figure is real and is shown,
   * and it still speaks for that model. It says nothing about the account: another model is in use, so a spent one is
   * not a spent plan, a limit that was hit, or a reason to switch or to wait (`laneDecides`).
   */
  readonly inactive?: true
}

/**
 * The shape of a plan's billing, in words a card can build a layout from
 * without naming the vendor. Shared between `UsageReport` (the meter/ledger
 * path) and `RateLimits` (the live-runtime path, Codex's `getRateLimits`) so
 * the two never grow two different answers to the same question.
 *
 * A plan can be more than one shape at once — Claude Code is `windows` for
 * its lanes and also `balance` the moment it carries prepaid credit — so this
 * is a set, not a single kind, and it is never collapsed with `lanes`,
 * `credits`, `spend` or `turns`: each stays the one fact it already was, this
 * only says which shapes are present.
 *
 * Filled in the reader only where its shape is already known cheaply — see
 * `docs/usage-dashboard.md`, "The five shapes" — and left `undefined`
 * everywhere else rather than guessed.
 */
export interface UsageBilling {
  readonly kinds: readonly ('windows' | 'allowance' | 'balance' | 'metered' | 'free')[]
  /**
   * The vendor's own recurring charge for this plan — what the seat costs,
   * not what was used. `source: 'vendor'` when the plan reports its own
   * price, `'user'` when a person typed it in because the vendor does not
   * say. Never inferred from `spend`, which is tokens at list price or a
   * metered bill, not a subscription fee.
   */
  readonly fee?: { readonly amount: number; readonly currency: string; readonly period: 'month' | 'year'; readonly source: 'vendor' | 'user' } | null
  /** A person's own spending cap for this plan, separate from any vendor-reported limit. */
  readonly budget?: { readonly amount: number; readonly currency: string; readonly period: 'month' } | null
  /** Metered spend on top of an allowance or window plan, when the vendor allows it and says how much. */
  readonly overage?: { readonly enabled: boolean; readonly spent: number | null; readonly currency: string } | null
}

/** A prepaid balance. Separate from lanes: it does not refill on a clock. */
export interface UsageCredits {
  readonly remaining: number | null
  /**
   * How much of the same budget is already gone, when the source says.
   *
   * A balance answers "can I keep going"; this answers "what has this cost me
   * so far", which for an account with no local transcripts to price is the
   * only place that question gets an answer at all.
   */
  readonly used?: number | null
  /** "USD", or a vendor's own unit ("credits"). */
  readonly unit: string
  readonly unlimited?: boolean
}

/**
 * Account-wide token activity reported by the runtime, across machines.
 * Daily bucket days are local-midnight timestamps so they line up with the
 * ledger's day keys. This is advisory account history, not this machine's
 * transcript-derived spend.
 */
export interface AccountActivity {
  readonly days: readonly { readonly day: number; readonly tokens: number }[]
  readonly lifetimeTokens: number | null
  readonly peakDailyTokens: number | null
  readonly currentStreakDays: number | null
  readonly longestStreakDays: number | null
}

/** The host's own readings of one account's prepaid balance, in one unit. */
export interface UsageBalanceHistory {
  readonly unit: string
  readonly points: readonly { readonly at: number; readonly remaining: number }[]
}

/** How a cost figure was produced. Display-time accounting, never a bill. */
export type SpendProvenance =
  /** Token counts priced at public API rates. */
  | 'listPrice'
  /** The vendor reported the spend itself. */
  | 'vendorMetered'
  /** The window mixes both. */
  | 'mixed'
  | 'unknown'

/**
 * How much of a window we can actually account for.
 *
 * Kept as independent counts so a missing category reads as zero rather than
 * silently folding into another. An unpriced model is unpriced — never $0.
 */
export interface SpendCoverage {
  readonly priced: number
  readonly unpriced: number
  readonly unmetered: number
  readonly estimated: number
  /** Days in the requested window with recorded usage rows. */
  readonly daysCovered: number
  /** Local dates with usage rows; an absent date does not prove it was unscanned. */
  readonly coveredDays?: readonly number[]
  /**
   * Local dates in the window that a complete scan read through for every
   * runtime in scope, rows or none (#1580): a scanned date with no rows is a
   * real empty day, drawn as zero. A date in neither list is one no scan is
   * known to have reached, and stays unknown. Absent in a report from before
   * the ledger kept this calendar, which then reads every rowless day as
   * unknown, as it always did.
   */
  readonly scannedDays?: readonly number[]
  readonly daysRequested: number
  /**
   * The earliest day this runtime scope has any row for at all, unwindowed —
   * not clamped to the requested window the way `daysCovered` is. Local
   * midnight, epoch milliseconds; `null` when the ledger has nothing for this
   * scope yet.
   *
   * This is a row horizon, not evidence that rowless days were scanned.
   * Session-total runtimes may put a multi-day session on its last day.
   * Optional so reports written before this field still validate.
   */
  readonly earliestDay?: number | null
  /**
   * Which runtimes among the ones this window covers have a real turn count
   * behind them — see `LedgerRow.turns`. A runtime not listed here had no
   * readable turn boundary (`docs/usage-dashboard.md`, "Turns"), and a caller
   * says so ("turns known for N of M agents") rather than reading a missing
   * runtime as zero turns. Optional so an old report still validates.
   */
  readonly turnsKnownFor?: readonly RuntimeId[]
  /**
   * Which runtimes' calls have a recorded local hour. A runtime absent here
   * has unknown timing, not a confirmed zero in every weekday/hour bucket.
   * Optional so an old report still validates.
   */
  readonly hoursKnownFor?: readonly RuntimeId[]
}

export interface SpendSummary {
  readonly currency: string
  readonly todayCost: number | null
  readonly windowCost: number | null
  readonly windowDays: number
  readonly todayTokens: number | null
  readonly windowTokens: number | null
  readonly provenance: SpendProvenance
  readonly coverage: SpendCoverage | null
  /** Daily totals for the window, oldest first, for a sparkline. */
  readonly daily?: readonly SpendDay[]
}

export interface SpendDay {
  /** Local midnight of the bucket, epoch milliseconds, in the pinned zone. */
  readonly day: number
  readonly cost: number | null
  readonly tokens: number | null
}

/** Where a report came from, in words a person can act on. */
export interface UsageSource {
  readonly kind: 'runtime' | 'file' | 'api' | 'ledger'
  /** "from its own cache", "from its API" — shown in the card footer. */
  readonly label: string
}

export interface UsageError {
  readonly message: string
  /** True when signing in would fix it, so the card can offer that instead of a retry. */
  readonly needsSignIn?: boolean
}

/**
 * Figures for a sign-in the desk cannot tie to the account the agent runs as.
 *
 * Antigravity's come from the `agy` CLI, which signs in separately from the
 * ACP server the desk runs, so its quota may belong to another Google account.
 * They are kept out of `UsageReport.lanes` on purpose: readiness, the chip,
 * the alerts, the header strip and the tray all reduce over `lanes`, and none
 * of them can mistake these for the agent's own because they are not there.
 * Only the Dashboard card draws them, under their own name.
 */
export interface UnverifiedUsage {
  /** Whose figures these are, in words: "agy CLI sign-in". */
  readonly whose: string
  readonly lanes: readonly UsageLane[]
  /** The lane that sign-in has spent, when one is. */
  readonly reached: string | null
  readonly fetchedAt: number
  readonly staleAfterMs: number
  /**
   * Set when that sign-in's source failed and these are its last good
   * figures. It lives here and not on `UsageReport.error`, which is the
   * agent's own: a failing `agy` says nothing about whether the agent works.
   */
  readonly error?: UsageError | null
}

/**
 * One account's standing with one agent.
 *
 * An agent with two signed-in accounts produces two reports; the interface
 * shows two cards rather than merging figures that belong to different plans.
 */
export interface UsageReport {
  readonly runtime: RuntimeId
  /** Which account this is, when the agent has more than one. */
  readonly account: string | null
  readonly plan: string | null
  /** Adapter-authored label, with `plan` retained for the source detail title. */
  readonly planLabel?: string | null
  readonly lanes: readonly UsageLane[]
  readonly credits: UsageCredits | null
  /**
   * The host's own readings for this account over the last 30 days. They are
   * stored at most once an hour unless the balance changed; this is not a
   * vendor-provided history.
   */
  readonly balanceHistory?: UsageBalanceHistory
  readonly spend: SpendSummary | null
  /** Set when a limit has actually been hit, naming which. */
  readonly reached: string | null
  readonly source: UsageSource
  readonly fetchedAt: number
  readonly staleAfterMs: number
  /** Stays on this report; one failing source never blanks the others. */
  readonly error: UsageError | null
  /** Figures for another sign-in, drawn beside this account and never read as it. */
  readonly unverified?: UnverifiedUsage | null
  /** A dated earlier observation for an unverified account, for display only. */
  readonly historical?: { readonly lanes: readonly UsageLane[]; readonly credits: UsageCredits | null; readonly fetchedAt: number }
  /**
   * Set by the host, never derived by a surface: `'reset'` when no window of this reading is still inside the cycle
   * it was read in (`markResetSinceRead`), so nothing it says is current and the standing is Unknown. A reading where
   * only some windows refilled is not marked as a whole: those lanes alone carry `resetSinceRead` and
   * `usageKnown: false`. Absent on a current reading, and from a desk older than this field.
   */
  readonly stale?: 'reset'
  /**
   * A stand-in, not a reading: the agent is tracked, it has been asked since the desk started, and nothing answered for
   * it. Every surface says "Not reporting" for it and shows no figures. Set only by `trackedUsage`.
   */
  readonly notReporting?: true
  /** See `UsageBilling`, above `UsageCredits`. */
  readonly billing?: UsageBilling
  /**
   * How many turns this account has run and at what rate — filled from the
   * ledger's own turn count (`LedgerRow.turns`, "Turns" in
   * `docs/usage-dashboard.md`) whenever the runtime is one
   * `SpendCoverage.turnsKnownFor` names, whatever shape the plan's `lanes`
   * are otherwise. Absent, never zero, when the ledger has no readable turn
   * boundary for this runtime.
   *
   * `unitsPerTurn` prices one turn in the lane's own unit: ledger requests
   * per turn for a requests-based allowance (Cursor), Value per turn (list
   * price or the agent's own vendor cost) for a balance or a metered key, and
   * `null` for a plain percent window, which has no history of lane
   * snapshots to divide by turns yet. It is also `null` under ten turns in
   * the window — too few to call a rate. `since` bounds what the count
   * covers: the current billing cycle when the report knows one, else the
   * last 14 days — never a plan's whole lifetime. Distinct from `spend` and
   * `credits`, which price the same work in money; this counts the turns
   * themselves.
   */
  readonly turns?: { readonly count: number; readonly unitsPerTurn: number | null; readonly since: number } | null
  /** Account-wide activity across machines, when the runtime can report it. */
  readonly accountActivity?: AccountActivity
}

/** How the ledger should slice its history. */
export interface LedgerQuery {
  readonly days: number
  /** One agent, or every agent when absent. */
  readonly runtime?: RuntimeId
  readonly groupBy: 'runtime' | 'model' | 'project'
}

/** Some or all of this reading comes from records that count turns only. */
export type LedgerAccounting = 'unreported' | 'partial'

export interface LedgerRow {
  /** Stable key for the group: a runtime id, a model id, a project path. */
  readonly key: string
  readonly label: string
  /** Which agent this row belongs to, for a model or project row. */
  readonly runtime: RuntimeId | null
  readonly tokens: number | null
  readonly accounting?: LedgerAccounting
  readonly cost: number | null
  /** True when the group contains models we have no price for. */
  readonly hasUnpriced: boolean
  /**
   * The token split behind `tokens`. Optional so an old client or a fixture
   * that only ever set `tokens` is still a valid `LedgerRow` — nothing here
   * changes what `tokens` means, these are its parts, not a second total.
   *
   * `tokens` is `input + output + cacheRead + cacheWrite`, the four kinds a
   * model is billed for. `reasoning` is deliberately not a fifth addend:
   * every scanner in `ledger/scan.ts` folds a reasoning count into `output`
   * before it ever reaches a `UsageRow` — Codex's `output_tokens` already
   * includes it, and OpenCode adds its `tokens_reasoning` back onto `output`
   * explicitly — so `reasoning` here restates tokens already inside `output`,
   * kept only so a caller can show "of which N reasoning" without minting a
   * second total that would double-count if added in.
   *
   * All six scanners normalise `input` to exclude the cache before it is
   * stored: Codex subtracts `cached_input_tokens` out of `input_tokens`,
   * Claude's `input_tokens` already excludes both cache fields on arrival,
   * Gemini/Qwen subtract `cached` from `prompt` before adding the tool-use
   * tokens back in, OpenCode does the same (see `fromGeminiCounts` and the
   * Codex/Claude/OpenCode scans in `ledger/scan.ts`), and Cursor's own usage
   * events carry `inputTokens` disjoint from both cache counters already —
   * confirmed against the real endpoint (`usage/cursor-events.ts`), the same
   * shape as Claude's rather than Codex's. Cline is the sixth: its
   * `metadata_json.usage.inputTokens` is the FULL prompt Cline's own SDK
   * normalizes every provider format to (Anthropic, OpenAI, OpenAI-compatible
   * and Cline's own gateway alike — see the doc comment on
   * `scanClineDatabase` in `ledger/scan.ts` for the upstream evidence), cache
   * reads *and* cache writes both folded in, so `scanClineDatabase` nets both
   * out the same way Codex nets out its one cache field. For all six, a
   * cache-hit rate is always `cacheRead / (input + cacheRead)` — the share of
   * the *input* side that came from cache — never `cacheRead / tokens`, which
   * would dilute it with output that was never a cache candidate.
   *
   * `requests` is the call count the group's `tokens` and `cost` were summed
   * over — the same count `SpendCoverage.priced` / `unpriced` partition.
   *
   * `turns` is a different count again — see "Turns",
   * `docs/usage-dashboard.md` — one person-or-agent prompt answered by the
   * agent, never an API request. It is `undefined` unless *every* runtime
   * this row groups is one `SpendCoverage.turnsKnownFor` names: a row that
   * mixes a turn-known runtime with one that is not would otherwise read as
   * a real count that is actually only a partial one, which is the same lie
   * a missing runtime reading as zero would be.
   */
  readonly input?: number
  readonly output?: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly reasoning?: number
  readonly requests?: number
  readonly turns?: number
}

/** One agent's contribution to one day, for the stacked chart. */
export interface LedgerDay {
  readonly day: number
  readonly runtime: RuntimeId
  readonly cost: number
  readonly tokens: number
  /** When present, the numeric accumulators cover only the reported subset. */
  readonly accounting?: LedgerAccounting
  /**
   * The same split as `LedgerRow`'s — see there for what `tokens` sums and
   * how to read a cache-hit rate off these. Optional for the same reason.
   */
  readonly input?: number
  readonly output?: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly reasoning?: number
  readonly requests?: number
  /** `undefined` unless `runtime` is one `SpendCoverage.turnsKnownFor` names — see `LedgerRow.turns`. */
  readonly turns?: number
}

export interface LedgerReport {
  readonly days: number
  readonly currency: string
  readonly totalCost: number | null
  readonly totalTokens: number | null
  /** When partial, the token and request counts are known subtotals. */
  readonly accounting?: LedgerAccounting
  readonly provenance: SpendProvenance
  readonly coverage: SpendCoverage
  readonly rows: readonly LedgerRow[]
  readonly daily: readonly LedgerDay[]
  /** Calls and tokens by local weekday and hour; absent when no runtime has known hours. */
  readonly hourly?: readonly LedgerHour[]
  /** When the scan behind these figures last completed. */
  readonly scannedAt: number | null
  /**
   * A first scan still running has already read every transcript that could
   * hold a row in this window (it reads newest first), so these figures are
   * this window's whole total, not a sum so far. Absent otherwise.
   */
  readonly windowRead?: true
  /**
   * The token split for the whole window — `LedgerRow`'s six fields, summed
   * across every row rather than one group. Optional for the same reason as
   * theirs: an old report with only `totalTokens` is still valid, and this is
   * `totalTokens`'s parts, never a second total that could disagree with it.
   */
  readonly totals?: {
    readonly input: number
    readonly output: number
    readonly cacheRead: number
    readonly cacheWrite: number
    readonly reasoning: number
    readonly requests: number
    /** `undefined` unless every runtime this window covers is turn-known — see `LedgerRow.turns`. */
    readonly turns?: number
  }
}

/** A call bucket in local wall-clock time; Sunday is weekday zero. */
export interface LedgerHour {
  readonly runtime: RuntimeId
  readonly weekday: number
  readonly hour: number
  readonly requests: number
  readonly tokens: number
}

/** Progress of a ledger scan, so a three-gigabyte corpus is not a silent wait. */
export interface ScanProgress {
  readonly running: boolean
  readonly filesDone: number
  readonly filesTotal: number
  readonly bytesDone: number
  readonly bytesTotal: number
  readonly startedAt: number | null
  readonly finishedAt: number | null
  readonly error: string | null
}

// ---------------------------------------------------- whether an account can work

/*
 * The one rule for whether an account can take a turn, shared by every reader
 * of a report. It was the renderer's alone, which was right while only the
 * renderer asked; the host now asks it too, before it seats an Agent, and two
 * copies of this rule are two answers to "is this account spent" that will
 * disagree the first time one of them learns about a scoped lane. So it lives
 * here, beside the report it reads, and `lib/usage.ts` re-exports it.
 */

/** The account-local choice that changes which usage lane leads a summary. */
export interface UsagePreference {
  readonly pinLaneId?: string
}

const clamp = (value: number, low: number, high: number): number =>
  value < low ? low : value > high ? high : value

/** Whether the source reported a usage figure for this lane — see `UsageLane.usageKnown`. */
export const isLaneKnown = (lane: UsageLane): boolean => lane.usageKnown !== false

/** Whether a lane may decide anything about its account: a real one, and not a model's limit that is not in force. */
export const laneDecides = (lane: Pick<UsageLane, 'placeholder' | 'inactive'>): boolean =>
  lane.placeholder !== true && lane.inactive !== true

/**
 * An id for each lane of one reading, in the source's order: a base already taken gets the first free number after it.
 * Two limits that name their model alike, or not at all, must not share one, because `reached` is looked up by it.
 */
export const distinctLaneIds = (): ((base: string) => string) => {
  const taken = new Set<string>()
  return (base) => {
    let id = base
    for (let nth = 2; taken.has(id); nth += 1) id = `${base}-${nth}`
    taken.add(id)
    return id
  }
}

/** Whether a reading holds only figures of models that are not in use: they say nothing of the account, neither room nor a stop. */
export const onlyUnusedModels = (lanes: readonly UsageLane[]): boolean =>
  lanes.some((lane) => lane.inactive === true) && !lanes.some(laneDecides)

/**
 * The lanes worth keeping of one reading: a model nobody uses, at nothing, is left out beside limits that count. With
 * none that counts it stays, because it is then all that tells such a reading from an account that has no limits.
 */
export const lanesWorthKeeping = (lanes: readonly UsageLane[]): UsageLane[] =>
  lanes.some(laneDecides) ? lanes.filter((lane) => lane.inactive !== true || lane.usedPercent > 0) : [...lanes]

/** What a lane has left, or null when the source never said. */
export const remainingOf = (lane: UsageLane): number | null =>
  isLaneKnown(lane) ? 100 - clamp(lane.usedPercent, 0, 100) : null

type CapReading = Pick<UsageLane, 'usedPercent'> & Partial<Pick<UsageLane, 'scope' | 'placeholder' | 'beyondPlan' | 'usageKnown'>>

/**
 * Whether this lane is a `beyondPlan` cap that cannot stop anything yet: the
 * account has a plan window beside it, and none of them is spent. Such a cap
 * is not the binding lane, not a block and not a reason to call the account
 * low, however much of it is used — the plan's windows carry the next turn.
 * Once a plan window is spent the cap counts again, and a spent one holds the
 * account until it resets. With no plan window at all, the cap is the whole
 * allowance and always counts.
 */
export const idleCap = (lane: CapReading, lanes: readonly CapReading[]): boolean => {
  if (lane.beyondPlan !== true) return false
  const plan = lanes.filter((each) => each.placeholder !== true && !each.scope && each.beyondPlan !== true)
  return plan.length > 0 && !plan.some((each) => each.usageKnown !== false && clamp(each.usedPercent, 0, 100) >= 100)
}

/**
 * What a window is, where its figure alone would mislead: one plain sentence for under its row, or null when the
 * figure says it all. An account reads Ready on the window that decides its standing, and a list of every window
 * under it shows any other at whatever it holds: "0% left" under "Ready" with no word why reads as a fault, or as
 * work about to stop. The two cases that do this are named here, once, for every surface.
 *
 * A cap on spend past the plan (`beyondPlan`) is extra credit, not a window the plan runs on: empty, it stops
 * nothing while a plan window has room (`idleCap`). A window scoped to one model limits that model alone.
 */
export const usageLaneNote = (lane: UsageLane, lanes: readonly UsageLane[]): string | null => {
  if (lane.placeholder === true) return null
  const left = remainingOf(lane)
  if (lane.beyondPlan === true) {
    // With no plan window beside it the cap is the whole allowance, and its figure says so by itself.
    if (!lanes.some((each) => each.placeholder !== true && !each.scope && each.beyondPlan !== true)) return null
    if (!idleCap(lane, lanes)) return left !== null && left <= 0
      ? 'Extra credit on top of the plan. None is left, and the plan is used up too, so work waits until one of them refills.'
      : 'Extra credit on top of the plan. The plan is used up, so work draws on this now.'
    return left !== null && left <= 0
      ? 'Extra credit on top of the plan. None is left, which stops nothing while the plan still has room.'
      : 'Extra credit on top of the plan. It is used only after the plan runs out.'
  }
  if (lane.scope && left !== null && left <= 0 && lanes.some((other) => other !== lane && other.placeholder !== true && (remainingOf(other) ?? 1) > 0))
    return `Only ${lane.scope} is used up. Other models still work.`
  return null
}

/**
 * Whether a used-up window is what holds the account now: it is spent, it is not a cap the plan still pays ahead of
 * (`idleCap`), and it is account-wide or the one window that decided. A spent window that is none of these is a fact
 * about one model or about extra credit, and stops nothing.
 */
export const usageLaneBlocks = (lane: UsageLane, lanes: readonly UsageLane[], deciding: UsageLane | null): boolean => {
  const left = remainingOf(lane)
  return lane.placeholder !== true && left !== null && left <= 0 && !idleCap(lane, lanes) && (!lane.scope || lane === deciding)
}

/**
 * The standing in one sentence, naming the window it rests on: which window limits work now, and whether it stops it.
 * Null when no window decided (a prepaid balance, nothing read), where the standing's own word is the whole story.
 */
export const usageStandingSaid = (status: string, lane: UsageLane | null, left: number | null): string | null => {
  if (lane === null || left === null) return null
  const name = lane.scope ? `${lane.label} · ${lane.scope}` : lane.label
  if (status === 'out') return `${name} is used up, and work waits until it refills.`
  if (status === 'ready' || status === 'low' || status === 'short') return `${name} is the window that limits work now, with ${Math.round(left)}% left.`
  return null
}

/**
 * The metered overage that carries the work once this allowance lane is spent:
 * a `layer: 'overage'` lane of the same scope with room left, or null.
 *
 * An allowance with on-demand spend on top of it is not out when the allowance
 * is: the next turn is billed to the overage. Cursor's request quota with an
 * on-demand budget is the case — 503 of 500 requests is the included part spent
 * while turns still run on the budget beside it (#2319). An overage lane whose
 * usage is unknown carries nothing, because unknown is not room. A Codex
 * workspace's credit cap (`beyondPlan`) with room covers a spent 5-hour or
 * weekly window the same way: credits pay for use past the plan (#2564).
 */
export const overageCovering = (lane: UsageLane, lanes: readonly UsageLane[]): UsageLane | null => {
  // A `beyondPlan` cap with room pays for use past an account-wide plan window the same way (#2564).
  const coveredBy = (other: UsageLane): boolean =>
    lane.layer === 'plan' && other.layer === 'overage' && (other.scope ?? null) === (lane.scope ?? null) ||
    lane.beyondPlan !== true && lane.layer !== 'overage' && !lane.scope && other.beyondPlan === true && !other.scope
  return lanes.find((other) =>
    other !== lane && other.placeholder !== true && coveredBy(other) && (remainingOf(other) ?? 0) > 0) ?? null
}

/**
 * The binding lane: spent account-wide limits lead; otherwise an account pin
 * wins, then the shortest measurable account-wide window. Ties keep the
 * source's own order.
 *
 * A lane whose usage the source never reported can only be the headline when
 * nothing measurable exists, because "unknown" is not evidence of trouble.
 * Placeholders — lanes synthesized to stand in for one that was not reported —
 * are never candidates at all, and neither is one model's limit that is not in
 * force (`inactive`).
 *
 * **A lane scoped to one model is not the account's headline.** Claude Code
 * reports a weekly limit for the account and a second one for Fable alone;
 * with Fable spent and the account at 21%, "0% left" is false about the
 * account and true only about a model you can stop using. The account-wide
 * lanes decide the headline; scoped lanes do not replace them. A spent scope
 * does not spend the account. Its lane remains in the report, and a
 * source-reported reached scope can be identified separately.
 *
 * **With no account-wide lane, the scopes are alternatives.** Antigravity
 * reports a weekly limit for its Gemini models and another for its Claude and
 * GPT ones, and nothing for the account; Gemini CLI reports one per model.
 * Spend one scope and the agent still works on another, which is the rule
 * above in a different shape — so a spent scope is stepped around while any
 * other is not known to be spent. When every scope is spent, the account waits
 * for the one with the earliest reported reset; scopes with no reported reset
 * sort last, with source order breaking ties.
 *
 * **A spent allowance with overage room on top is not spent.** The overage
 * lane (`overageCovering`) is what the next turn draws on, so it leads.
 */
export const bindingLane = (
  lanes: readonly UsageLane[],
  preference: UsagePreference = {},
): UsageLane | null => {
  // A cap on spend past the plan, while the plan still has room, binds nothing (#2564).
  const real = lanes.filter((lane) => laneDecides(lane) && !idleCap(lane, lanes))
  if (real.length === 0) return null
  const isSpent = (lane: UsageLane): boolean => {
    const remaining = remainingOf(lane)
    return remaining !== null && remaining <= 0
  }
  const wide = real.filter((lane) => !lane.scope)
  if (wide.length === 0) {
    const open = real.filter((lane) => !isSpent(lane))
    if (open.length === 0) {
      // Every scope is spent. The account is back when the first of them is,
      // so the soonest reset decides; one nobody reported comes last.
      return real.reduce((best, lane) =>
        (lane.resetsAt ?? Number.POSITIVE_INFINITY) < (best.resetsAt ?? Number.POSITIVE_INFINITY) ? lane : best,
      )
    }
    return rankLive(open, preference)
  }
  // A spent account-wide limit is a hard block. It wins over a shorter live
  // window and over a pin because the shorter window cannot bypass it. When
  // several are spent, the hold lasts until the last of them refills, so the
  // latest reset explains it; where a reset is unknown, the longest window
  // stands in for it. Ties keep the provider's order. A monthly credit cap
  // has a reset and no window length, and must not lose to a 5-hour window
  // that refills weeks before it does.
  const spentWide = wide.filter(isSpent)
  const spent = spentWide.filter((lane) => overageCovering(lane, real) === null)
  if (spent.length === 0 && spentWide.length > 0) return overageCovering(spentWide[0]!, real)!
  if (spent.length > 0) {
    return spent.reduce((best, lane) => {
      if (best.resetsAt !== null && lane.resetsAt !== null) return lane.resetsAt > best.resetsAt ? lane : best
      const bestMinutes = best.windowMinutes ?? -1
      const laneMinutes = lane.windowMinutes ?? -1
      return laneMinutes > bestMinutes ? lane : best
    })
  }
  return rankLive(wide, preference)
}

/** Among lanes with room, a pin first, then the shortest measurable window. */
const rankLive = (candidates: readonly UsageLane[], preference: UsagePreference): UsageLane => {
  const pinned = preference.pinLaneId
    ? candidates.find((lane) => lane.id === preference.pinLaneId && isLaneKnown(lane))
    : undefined
  if (pinned) return pinned

  const measurable = candidates.filter((lane) => remainingOf(lane) !== null)
  const ranked = measurable.length > 0 ? measurable : candidates
  return ranked.reduce((best, lane) => {
    const bestMinutes = best.windowMinutes ?? Number.POSITIVE_INFINITY
    const laneMinutes = lane.windowMinutes ?? Number.POSITIVE_INFINITY
    return laneMinutes < bestMinutes ? lane : best
  }, ranked[0] as UsageLane)
}

/**
 * The lane a report's `reached` names, when it names one we can find.
 *
 * A source reports the id of the limit it hit, and that limit may be scoped to
 * a single model. Resolving it is how every surface avoids saying "out of
 * quota" about an account that has plenty left on every other model.
 */
export const reachedLaneOf = (report: Pick<UsageReport, 'lanes' | 'reached'>): UsageLane | null =>
  report.reached === null ? null : (report.lanes.find((lane) => lane.id === report.reached) ?? null)

/**
 * The limit a source says was hit, or null: a lane it calls critical, all used. A spent lane alone is not one, since
 * turns may still run. Of several, the one that holds the account is named, because its reset is the one to wait for:
 * an account-wide limit before a model's, and the last of them to refill (`bindingLane`).
 */
export const hitLimitOf = (lanes: readonly UsageLane[]): string | null =>
  bindingLane(lanes.filter((lane) => laneDecides(lane) && lane.severity === 'critical' && lane.usedPercent >= 100))?.id ?? null

/**
 * Whether this account cannot be worked with at all.
 *
 * True when the lane that decides — the account-wide binding lane — is spent,
 * or when the limit the source says it hit is an account-wide one. A spent
 * model-scoped lane is deliberately *not* blocking: switch models and the
 * work continues.
 *
 * An account that reports no account-wide lane at all — Antigravity's model
 * groups, Gemini CLI's models — is blocked only when every scope is spent,
 * because until then there is a model to switch to. `bindingLane` keeps that
 * rule and this reads it, so the chip, the headline and the host's seating
 * cannot disagree.
 *
 * A reached allowance that overage with room covers (`overageCovering`) is not
 * a block either: the turn is billed to the overage.
 */
export const isBlocked = (report: Pick<UsageReport, 'lanes' | 'reached'>): boolean => {
  const reached = reachedLaneOf(report)
  if (reached && !reached.scope && overageCovering(reached, report.lanes) === null) return true
  // A `reached` we cannot resolve is trusted as the source meant it.
  if (report.reached !== null && reached === null) return true
  const lane = bindingLane(report.lanes)
  const remaining = lane ? remainingOf(lane) : null
  return remaining !== null && remaining <= 0
}

/** What `reached` holds when a source says that one of the account's limits was hit, and not which. */
export const LIMIT_REACHED = 'rate_limit_reached'

/**
 * When an account that is out works again, or null: when it is not out, and when nothing says when it is back.
 *
 * Its own limits all have to refill, so it is back at the last of their resets, and with no time at all if one of them
 * gives none. The limit its source names is one of them and need not be the last: a source names the one it calls
 * critical, and a weekly that refills days later can be spent beside it without that word. A `reached` that is no lane
 * (a spend limit) has no reset, and a healthy window's reset is no answer to when that clears. `LIMIT_REACHED` leaves
 * it to the figures: the spent ones among them, and nothing when none is. With only models reported, any one of them
 * coming back is enough, so the first of their resets is the answer.
 */
export const accountBackAt = (given: Pick<UsageReport, 'lanes' | 'reached'>): number | null => {
  const report = { lanes: given.lanes, reached: given.reached === LIMIT_REACHED ? null : given.reached }
  if (!isBlocked(report)) return null
  const reached = reachedLaneOf(report)
  if (report.reached !== null && reached === null) return null
  const spent = report.lanes.filter((lane) => laneDecides(lane) && !idleCap(lane, report.lanes) && (remainingOf(lane) ?? 1) <= 0)
  const wide = spent.filter((lane) => !lane.scope && overageCovering(lane, report.lanes) === null)
  if (reached && !reached.scope && !wide.includes(reached) && overageCovering(reached, report.lanes) === null) wide.push(reached)
  const resets = (wide.length > 0 ? wide : spent.filter((lane) => lane.scope)).map((lane) => lane.resetsAt)
  const known = resets.filter((at): at is number => at !== null)
  if (known.length === 0) return null
  return wide.length === 0 ? Math.min(...known) : known.length === resets.length ? Math.max(...known) : null
}

// ---------------------------------------------------------------- standing

/**
 * One word for where an account stands, decided once.
 *
 * Overview's card, the Plans table, the seat menu and the phone each used to
 * judge this for themselves, and they disagreed: an account with an overdrawn
 * balance was "Out" in the table and "Ready" on the card above it. Every
 * surface now reads this and draws the word it returns.
 *
 * - `unknown` — nothing has been read: the refresh failed and there are no
 *   earlier figures to keep. A refresh that fails after a good reading keeps
 *   those figures (`keptReading`), and the standing is theirs, dated when they
 *   were read; every surface then says the refresh failed beside them. The one
 *   exception is a kept reading that was `out` whose blocking windows have
 *   since reset: its figures say 0% of windows that have refilled, so it is
 *   `unknown` until a refresh answers.
 * - `out` — the account-wide limit is spent (`isBlocked`), or a prepaid
 *   balance with nothing else to run on is at zero.
 * - `overdrawn` — a prepaid balance below zero. Said as a debt, never as a
 *   negative "left".
 * - `short` — at the rate it is going, the limit runs out before it resets.
 * - `low` — an account-wide limit is under `LOW_PERCENT`, or the source
 *   flagged one, but it lasts.
 * - `ready` — none of the above.
 *
 * Signed out is not here: that is the account's state, not its usage, and a
 * report only exists for an account that answered. Nor is a pinned lane: a
 * pin chooses which window a summary leads with, so it lives in the renderer
 * and never reaches the host — a standing that read it would be Short on the
 * desk and Ready on the phone for the same account.
 */
export type UsageStandingStatus = 'ready' | 'low' | 'short' | 'out' | 'overdrawn' | 'unknown'

export interface UsageStanding {
  readonly status: UsageStandingStatus
  /**
   * The lane the standing is about — the binding one (never a pin), or for Short and Low the account-wide one
   * that runs out first or is running low; null with none.
   */
  readonly lane: UsageLane | null
  /** What that lane has left, 0..100; null when unmeasured or there is no lane. */
  readonly left: number | null
  /** Epoch ms when the lane runs out at the current rate, when that lands before its reset. */
  readonly runsOutAt: number | null
  /** Epoch ms when a spent account works again, when the source said. */
  readonly backAt: number | null
  /** A model-scoped lane that is spent while the account is not; null once the account itself is out. */
  readonly scopedOut: UsageLane | null
}

/** Below this share left, an account-wide limit is low. The same 20 every surface uses. */
export const LOW_PERCENT = 20

/**
 * How much of a window has to be gone before its slope means anything. Below
 * it the rate is one sample, and extrapolating says "runs dry in minutes" at
 * 99% left. The burn-down chart reads the same constant.
 */
export const FORECAST_NEEDS_ELAPSED = 0.05

/**
 * When a lane runs out at its current rate, or null when it lasts to the reset
 * or there is not enough of the window gone to say.
 */
export const laneRunsOutAt = (lane: UsageLane, now: number): number | null => {
  if (!isLaneKnown(lane) || lane.resetsAt === null) return null
  if (lane.windowMinutes === null || lane.windowMinutes <= 0) return null
  const windowMs = lane.windowMinutes * 60_000
  const untilReset = lane.resetsAt - now
  if (untilReset <= 0 || untilReset > windowMs) return null
  const elapsed = clamp((windowMs - untilReset) / windowMs, 0.001, 0.999)
  if (elapsed < FORECAST_NEEDS_ELAPSED) return null
  const left = 100 - clamp(lane.usedPercent, 0, 100)
  if (left <= 0) return null
  const slope = (left - 100) / elapsed
  if (slope >= -0.01) return null
  const crossesAt = elapsed + left / -slope
  // A burn that lands on empty exactly at the reset is the sustainable rate.
  if (crossesAt >= 1) return null
  return now + Math.max(0, (crossesAt - elapsed) * windowMs)
}

/** Whether a report carries figures of its own: a measured window, or a prepaid balance. */
export const hasReading = (report: Pick<UsageReport, 'lanes' | 'credits'>): boolean =>
  report.lanes.some((lane) => laneDecides(lane) && isLaneKnown(lane)) ||
  (report.credits !== null &&
    (report.credits.unlimited === true || (typeof report.credits.remaining === 'number' && Number.isFinite(report.credits.remaining))))

/** An explicit stop can stand on its own, without a dated figure to go with it. */
export const hasStopWithoutFigures = (report: Pick<UsageReport, 'lanes' | 'credits' | 'reached'>): boolean =>
  report.reached !== null && !hasReading(report)

/**
 * A refresh failed and the last good figures stand: the report carries an error and figures of its own, still dated
 * (`fetchedAt`) when they were read. The usage service keeps them rather than blanking the account (#2094), and a
 * surface draws them as a stale reading that could not be refreshed, never as unknown (unless it was Out and its
 * windows have since reset: `usageStandingOf`).
 */
export const keptReading = (report: UsageReport): boolean => report.error !== null && hasReading(report)

/**
 * A current observation, rather than a recent read of an old cache or a window from a previous cycle. A model's limit
 * that is not in force refilling makes its own figure old (`resetSinceRead` on the lane), not the account's reading.
 */
export const usageIsFresh = (report: Pick<UsageReport, 'fetchedAt' | 'staleAfterMs' | 'lanes'>, now: number): boolean =>
  Number.isFinite(report.fetchedAt) && report.fetchedAt > 0 && report.fetchedAt <= now &&
  now - report.fetchedAt < report.staleAfterMs &&
  !report.lanes.some(lane => laneDecides(lane) && lane.resetsAt !== null && lane.resetsAt <= now)

/**
 * Whether a window this reading covers has refilled since it was read: its figure describes the previous cycle, not
 * what is left now. A reading taken after its window's reset (the source said a reset that had already passed) is not
 * one; a reading with no read time is.
 */
export const resetSinceRead = (report: Pick<UsageReport, 'fetchedAt' | 'lanes'>, now: number): boolean =>
  report.lanes.some((lane) => lanePassedSinceRead(lane, report.fetchedAt, now))

// A read time ahead of the clock (the clock was moved back) says nothing about when it was read: its age is unknown,
// so a reset that has passed counts as passed since.
const lanePassedSinceRead = (lane: UsageLane, fetchedAt: number, now: number): boolean =>
  lane.placeholder !== true && lane.resetsAt !== null && lane.resetsAt <= now &&
  (!Number.isFinite(fetchedAt) || fetchedAt <= 0 || fetchedAt > now || lane.resetsAt > fetchedAt)

/**
 * Each lane read at `fetchedAt` whose window has refilled since, marked (`resetSinceRead`, `usageKnown: false`, no
 * severity); a mark the clock no longer supports is taken off. The same array back when nothing changes. For a report,
 * `markResetSinceRead`; this is the lane half, which a dated earlier observation (`UsageReport.historical`) shares.
 */
export const markLanesResetSinceRead = (lanes: readonly UsageLane[], fetchedAt: number, now: number): readonly UsageLane[] => {
  let changed = false
  const marked = lanes.map((lane): UsageLane => {
    if (lanePassedSinceRead(lane, fetchedAt, now)) {
      if (lane.resetSinceRead) return lane
      changed = true
      return { ...lane, usageKnown: false, resetSinceRead: true, severity: null, ...(lane.usageKnown === false ? { unknownBeforeReset: true as const } : {}) }
    }
    if (!lane.resetSinceRead) return lane
    changed = true
    // Only what the mark added comes off: a source that said it had no figure keeps saying so.
    const { resetSinceRead: _mark, usageKnown: _known, unknownBeforeReset, ...unmarked } = lane
    return unknownBeforeReset ? { ...unmarked, usageKnown: false } : unmarked
  })
  return changed ? marked : lanes
}

/**
 * The host's one decision about a reading whose windows have refilled since it was read, made per lane: each lane
 * that refilled is marked `resetSinceRead` with `usageKnown: false` (and loses its severity, and a `reached` naming
 * it), so nothing draws last cycle's share as what is left; lanes still inside their window keep their figures and
 * decide the standing. Only when no lane still has a figure is the report itself marked (`stale: 'reset'`), and its
 * standing is Unknown. Idempotent, and a mark the clock no longer supports is taken off.
 */
export const markResetSinceRead = (report: UsageReport, now: number): UsageReport => {
  const passed = (lane: UsageLane) => lanePassedSinceRead(lane, report.fetchedAt, now)
  const historical = report.historical && markLanesResetSinceRead(report.historical.lanes, report.historical.fetchedAt, now)
  const withHistorical = historical && historical !== report.historical!.lanes ? { historical: { ...report.historical!, lanes: historical } } : {}
  if (!report.lanes.some(passed)) {
    if (report.stale === undefined && !report.lanes.some((lane) => lane.resetSinceRead)) {
      return 'historical' in withHistorical ? { ...report, ...withHistorical } : report
    }
    const { stale: _stale, ...current } = report
    return { ...current, ...withHistorical, lanes: markLanesResetSinceRead(report.lanes, report.fetchedAt, now) }
  }
  const lanes = markLanesResetSinceRead(report.lanes, report.fetchedAt, now)
  const refilled = new Set(lanes.filter((lane) => lane.resetSinceRead).map((lane) => lane.id))
  const current = lanes.some((lane) => laneDecides(lane) && isLaneKnown(lane))
  const { stale: _stale, ...rest } = report
  return {
    ...rest,
    ...withHistorical,
    ...(current ? {} : { stale: 'reset' as const }),
    // A limit hit in a window that has since refilled is not hit now.
    reached: report.reached !== null && refilled.has(report.reached) ? null : report.reached,
    lanes,
  }
}

export const usageStandingOf = (report: UsageReport, now: number): UsageStanding => {
  // A window has refilled since this was read: the figures are last cycle's, so nothing is known about now. Never
  // Ready (which would say there is room) and never Out (a spent window has since come back).
  if (report.stale === 'reset' && !hasStopWithoutFigures(report)) return { status: 'unknown', lane: null, left: null, runsOutAt: null, backAt: null, scopedOut: null }
  const lane = bindingLane(report.lanes)
  const left = lane ? remainingOf(lane) : null
  const reached = reachedLaneOf(report)
  // The model the source says it hit first, then any other spent one: the card names the reached lane too.
  const scopedOut =
    (reached?.scope ? reached : null) ??
    report.lanes.find((each) => each.scope && each.placeholder !== true && remainingOf(each) === 0)
  const base = { lane, left: left === null ? null : Math.round(left), scopedOut: scopedOut ?? null }

  // A failed or undated read with neither figures nor a stop says nothing about allowance.
  if ((report.error || report.fetchedAt <= 0) && report.reached === null && !hasReading(report)) return { ...base, scopedOut: null, status: 'unknown', runsOutAt: null, backAt: null }

  // A balance beside unused models' figures is no answer either: it is what may be spent on top of a plan nobody read.
  if (report.reached === null && onlyUnusedModels(report.lanes)) return { ...base, status: 'unknown', runsOutAt: null, backAt: null }

  // A prepaid balance with no measured plan lane beside it is the account's
  // whole allowance: below zero is a debt, at zero there is nothing to run on.
  // Ahead of `isBlocked`, which also trusts a source's "credits" reached. Beside a measured lane a balance is a
  // side figure, unless the source says the credits are what it hit.
  const credits = report.credits
  const balance =
    credits && typeof credits.remaining === 'number' && Number.isFinite(credits.remaining) ? credits.remaining : null
  const measured = lane !== null && left !== null
  const creditsReached = report.reached === 'credits' && reached === null
  if ((!measured || creditsReached) && balance !== null && !credits?.unlimited) {
    // The balance decided, not a window: no lane's figure or reset belongs beside it.
    const onBalance = { lane: null, left: null, scopedOut: null, runsOutAt: null, backAt: null }
    if (balance < 0) return { ...onBalance, status: 'overdrawn' }
    if (balance === 0) return { ...onBalance, status: 'out' }
  }

  if (isBlocked(report)) {
    const backAt = accountBackAt(report)
    // A kept reading that was Out stops being evidence once the windows that stopped it have refilled: it was read
    // before they reset, and the refresh that would say what is left now failed. Unknown, not Out with a Back time
    // already past, and not Ready on figures that still say 0% left.
    if (keptReading(report) && backAt !== null && backAt <= now) {
      return { ...base, scopedOut: null, status: 'unknown', runsOutAt: null, backAt: null }
    }
    // "One model is out, the others still work" is not true of an account that is out.
    return { ...base, scopedOut: null, status: 'out', runsOutAt: null, backAt }
  }

  // Every account-wide limit counts, not only the headline: a healthy session
  // hiding a weekly that is low, or that runs out before its reset, is not
  // Ready. A scoped one counts only as the headline.
  const wide = report.lanes.filter((each) => each.placeholder !== true && (!each.scope || each === lane) && overageCovering(each, report.lanes) === null && !idleCap(each, report.lanes))

  // Short is the lane that runs dry first — whichever window would stop the account soonest. A kept reading has no
  // current rate: its figures were read before the refresh failed, so nothing is forecast from them.
  let short: { lane: UsageLane; at: number } | null = null
  for (const each of report.error ? [] : wide) {
    const at = laneRunsOutAt(each, now)
    if (at !== null && (short === null || at < short.at)) short = { lane: each, at }
  }
  if (short !== null) {
    const shortLeft = remainingOf(short.lane)
    return { ...base, lane: short.lane, left: shortLeft === null ? null : Math.round(shortLeft), status: 'short', runsOutAt: short.at, backAt: null }
  }

  const low = wide.filter((each) => {
    if (each.severity === 'warning' || each.severity === 'critical') return true
    const remaining = remainingOf(each)
    return remaining !== null && remaining < LOW_PERCENT
  })
  if (low.length === 0) return { ...base, status: 'ready', runsOutAt: null, backAt: null }
  // Low says what is low: the binding lane when it is one, otherwise the tightest of the others — never "Low, 90%
  // left" from a healthy Session while the Weekly behind it is the one running low.
  const tightness = (each: UsageLane): number => remainingOf(each) ?? Number.POSITIVE_INFINITY
  const lowLane = lane !== null && low.includes(lane) ? lane : low.reduce((a, b) => (tightness(b) < tightness(a) ? b : a))
  const lowLeft = remainingOf(lowLane)
  return { ...base, lane: lowLane, left: lowLeft === null ? null : Math.round(lowLeft), status: 'low', runsOutAt: null, backAt: null }
}

// -------------------------------------------------------------- plan prices

/**
 * What a person set for one account's plan, kept in `~/.harnessdesk/plans.json`.
 *
 * `fee` makes `UsageBilling.fee` real for a plan the vendor never prices
 * itself — no rate is bundled here either: the amount is always what a person
 * clicked to confirm, `source` is always `'user'` (a vendor-reported fee, if a
 * reader ever has one, wins and keeps its own `'vendor'` source; this file
 * never produces one). `budget` is a person's own spending cap, unrelated to
 * any vendor limit, and is offered only for a key or metered account.
 * `setAt` is when the person confirmed it, for the row's own history.
 */
export interface PlanFeeEntry {
  readonly amount: number
  readonly currency: string
  readonly period: 'month' | 'year'
  readonly source: 'user'
  readonly setAt: number
}

export interface PlanBudgetEntry {
  readonly amount: number
  readonly currency: string
  readonly period: 'month'
  readonly setAt: number
}

/** One account's stored plan choices. Either field, or both, may be present. */
export interface PlanEntry {
  readonly fee?: PlanFeeEntry | null
  readonly budget?: PlanBudgetEntry | null
}

/**
 * A public price the person can confirm in one click — never applied on its
 * own. `planMatch` compares against the report's own `plan` string
 * case-insensitively; `sourceUrl` and `checkedAt` are what makes it an
 * accountable suggestion rather than a bundled rate (`docs/usage-dashboard.md`,
 * "No rates are bundled").
 */
export interface PlanSuggestion {
  readonly runtime: RuntimeId
  readonly planMatch: string
  readonly amount: number
  readonly currency: string
  readonly period: 'month' | 'year'
  readonly sourceUrl: string
  /** ISO date the price was last verified against the vendor's page. */
  readonly checkedAt: string
}

/** One stored account's row, named by the same key `usage/plan/set` takes. */
export interface PlanAccountEntry {
  readonly runtime: RuntimeId
  readonly account: string
  readonly entry: PlanEntry
}

/**
 * `plan` is the account's own plan string, when the card already knows one —
 * the caller's own report for this exact account, never a sibling
 * account's, so the suggestion this returns can never be for the wrong
 * account's plan.
 */
export interface PlanReadParams {
  readonly runtime: RuntimeId
  readonly account: string
  readonly plan?: string | null
}

/**
 * One account's own stored plan, looked up on the host by the same
 * `accountKeyFor` function `usage/plan/set` writes with — never a runtime's
 * single cached report, which only ever remembers one account per runtime.
 * `refusal` is `plans.json`'s own read failure, where and why, so a corrupt
 * file is shown rather than silently hiding the whole Plan card (BLOCKING 2).
 */
export interface PlanRead {
  readonly entry: PlanEntry | null
  readonly suggestion: PlanSuggestion | null
  readonly refusal: string | null
}

/**
 * The one suggestion, among a list, whose runtime and plan string match —
 * case-insensitively, since a vendor's own casing ("Pro" vs a report's own
 * wording) is not what changes what the plan means. Shared by the host (which
 * has the list) and the renderer (which has the report), so the two can never
 * decide "does this suggestion apply" two different ways.
 */
export const matchPlanSuggestion = (
  suggestions: readonly PlanSuggestion[],
  runtime: RuntimeId,
  plan: string | null,
): PlanSuggestion | null => {
  if (!plan) return null
  const trimmed = plan.trim().toLowerCase()
  if (trimmed === '') return null
  return suggestions.find((row) => row.runtime === runtime && row.planMatch.trim().toLowerCase() === trimmed) ?? null
}

/** `undefined` leaves the field as stored; `null` clears it. */
export interface PlanSetInput {
  readonly runtime: RuntimeId
  readonly account: string
  readonly fee?: { readonly amount: number; readonly currency: string; readonly period: 'month' | 'year' } | null
  readonly budget?: { readonly amount: number; readonly currency: string } | null
}

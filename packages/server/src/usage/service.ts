import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import {
  accountBackAt,
  bindingLane,
  hasReading,
  hasStopWithoutFigures,
  isLaneKnown,
  LIMIT_REACHED,
  markResetSinceRead,
  reachedLaneOf,
  resetSinceRead,
  usageIsFresh,
  usageStandingOf,
  type AgentRuntime,
  type AccountActivity,
  type RateLimits,
  type RuntimeId,
  type SpendSummary,
  type Turn,
  type UnverifiedUsage,
  type UsageBilling,
  type UsageLane,
  type UsageReport,
} from '@harnessdesk/protocol'
import { readRuntimeAccount } from '../account-reads.js'

import { MeterAuthError, type MeterReading, type UsageMeter } from './meter.js'
import { UsageHistory, type HistoricalUsage } from './history.js'
import { allowanceOfReport } from './limit-reading.js'

const DAY_MS = 86_400_000
const DEFAULT_BALANCE_HISTORY_DAYS = 30
/** "The current billing cycle when the report knows one, else the last 14 days" — "Turns", `docs/usage-dashboard.md`. */
const FALLBACK_TURNS_WINDOW_DAYS = 14
/** `UsageReport.turns.unitsPerTurn` needs this many turns in the window before it says a rate; fewer reports the count with a null rate. */
const MIN_TURNS_FOR_RATE = 10

/**
 * Every metered account's standing, kept warm.
 *
 * Three sources feed one shape, all of them ours. The runtime answers for
 * itself when it can (`getRateLimits`), a meter reads what the agent already
 * wrote down when it cannot, and the ledger supplies the money either way.
 * What comes out is a `UsageReport` per account, which is all the renderer
 * ever sees.
 *
 * Freshness is event-shaped rather than a poll: a finished turn refreshes its
 * own agent, and a file-backed meter is watched. The interval below is the
 * floor under those, not the mechanism.
 */

/** What the ledger has to answer for the money half of a report, and, where it knows one, the turns half. */
export interface SpendSource {
  spendFor(runtime: RuntimeId, days?: number): SpendSummary | null
  /**
   * How many turns this runtime ran since `sinceMs`, or `null` when the
   * ledger was never told this runtime has a real turn count at all
   * (`LedgerOptions.turnRuntimes`) — read as unknown, never as zero.
   * Optional so a `SpendSource` built before turns existed is still valid.
   */
  turnsFor?(runtime: RuntimeId, sinceMs: number): { readonly count: number; readonly since: number; readonly source: 'agent' | 'desk' } | null
  /** Ledger requests (priced or not) logged since `sinceMs`, the same window `turnsFor` counted — for a per-turn rate on a requests-based allowance. */
  requestsFor?(runtime: RuntimeId, sinceMs: number): number
  /** What the ledger's rows for this runtime are worth since `sinceMs`, the same window `turnsFor` counted — for a per-turn rate on a balance or a metered key. */
  valueFor?(runtime: RuntimeId, sinceMs: number): number
}

export interface UsageServiceOptions {
  readonly runtimes: () => readonly AgentRuntime[]
  /** Protect a live reading across its history check without waking the runtime or extending its idle deadline. */
  readonly withRuntimeRead?: (runtime: AgentRuntime, read: () => Promise<UsageReport | null>) => Promise<UsageReport | null>
  /**
   * Start a resting runtime and hold it as activity while `read` runs. Used only to replace a reading that is out of
   * date (`RECHECK_MS`, or a window refilled since): an agent that answers usage only while it runs would otherwise
   * keep its last reading for as long as nobody opens a conversation with it. Without it, no read wakes anything.
   */
  readonly wakeRuntime?: (runtime: AgentRuntime, read: () => Promise<UsageReport | null>) => Promise<UsageReport | null>
  /** Meters bound to a runtime id by the registry, or inferred at bootstrap. */
  readonly meters: ReadonlyMap<RuntimeId, UsageMeter>
  readonly spend?: SpendSource | null
  /** The host's own persisted balance readings, scoped to one account. */
  readonly balances?: {
    record(runtime: RuntimeId, account: string, at: number, remaining: number, unit: string, pruneAt: number): void
    history(runtime: RuntimeId, account: string, since: number): readonly { readonly at: number; readonly remaining: number; readonly unit: string }[]
  }
  /** Called for each report as it lands, so a slow source never delays a fast one. */
  readonly onReport: (report: UsageReport) => void
  /** Drops a cached account when its source goes silent or its replacement belongs to another account. */
  readonly onRemoved?: (runtime: RuntimeId, account: string | null) => void
  readonly log?: (message: string, details?: Record<string, unknown>) => void
  readonly now?: () => number
  readonly historyPath?: string
  readonly historyWarning?: (runtime: RuntimeId) => void
  readonly historyAllowed?: (runtime: RuntimeId) => boolean
  /**
   * Runs over every report before it is cached, returned or pushed —
   * `reports()`, `refresh()`, `cached()` and `onReport` all see whatever this
   * returns, and never the report without it. This is the one seam a stored
   * plan fee/budget folds in through (`host.ts`'s `planOverlay`), so a report
   * can never leave this service unmerged on one path and merged on another.
   */
  readonly overlay?: (report: UsageReport) => Promise<UsageReport>
}

const DEFAULT_STALE_AFTER_MS = 5 * 60_000
/** A reading older than this is asked again on its own, waking its agent if it rests; so is one whose window refilled. */
const RECHECK_MS = 60 * 60_000
/** At most one wake per agent in this long, whatever asks; only the person's own refresh (`byPerson`) is not held back. */
const WAKE_FLOOR_MS = 15 * 60_000
/** The words for a refresh that could not reach the agent at all: the figures shown are then the old ones. */
const COULD_NOT_ASK = 'the agent could not be asked for a newer reading'

const sameTurns = (left: UsageReport['turns'], right: UsageReport['turns']): boolean =>
  (!left && !right) || Boolean(left && right &&
    left.count === right.count && left.unitsPerTurn === right.unitsPerTurn && left.since === right.since)

/**
 * A runtime that meters itself gives us `RateLimits` and nothing about where
 * they came from, so the label is the honest general answer.
 */
const RUNTIME_SOURCE = { kind: 'runtime', label: 'from its own API' } as const
const LEDGER_SOURCE = { kind: 'ledger', label: 'from its transcripts' } as const

const laneFromWindow = (
  window: { label: string; usedPercent: number; windowMinutes: number | null; resetsAt: number | null; beyondPlan?: boolean },
  index: number,
): UsageLane => ({
  id: window.label.toLowerCase().replace(/[^a-z0-9]+/g, '-') || `lane-${index}`,
  label: window.label,
  usedPercent: window.usedPercent,
  windowMinutes: window.windowMinutes,
  resetsAt: window.resetsAt,
  ...(window.beyondPlan ? { beyondPlan: true } : {}),
})

/** The narrow legacy view, widened without inventing anything. */
export const lanesFrom = (limits: RateLimits): readonly UsageLane[] =>
  limits.lanes ?? (limits.windows ?? []).map(laneFromWindow)

const unknownAllowance = (report: UsageReport): UsageReport => ({
  ...report, lanes: [], credits: null, reached: null, fetchedAt: 0,
})

interface ReportedStop {
  readonly report: UsageReport
  readonly observedAt: number
  readonly accountIdentity?: string
  readonly recoveredAt?: number
  readonly key?: string
}

const stopKey = (report: Pick<UsageReport, 'reached' | 'lanes'>): string => {
  const lane = reachedLaneOf(report)
  return JSON.stringify([report.reached, lane?.label, lane?.resetsAt])
}

const newUndatedStop = (stop: ReportedStop | undefined, report: Pick<UsageReport, 'account' | 'reached' | 'lanes' | 'fetchedAt'>,
  accountIdentity: string | undefined): boolean => Boolean(stop?.recoveredAt !== undefined && stop.key &&
    report.reached !== null && report.fetchedAt <= 0 &&
    (accountIdentity && stop.accountIdentity ? accountIdentity === stop.accountIdentity : report.account === stop.report.account) &&
    stopKey(report) !== stop.key)

export class UsageService {
  readonly #options: UsageServiceOptions
  readonly #cache = new Map<RuntimeId, UsageReport>()
  /** One reported stop for the seat's account, dated by the host even when the source cannot date its figures. */
  readonly #reportedStops = new Map<RuntimeId, ReportedStop>()
  readonly #registrations = new Map<RuntimeId, number>()
  readonly #inFlight = new Map<RuntimeId, { report: Promise<UsageReport | null>; explicit: boolean; byPerson: boolean }>()
  readonly #history: UsageHistory | null
  readonly #historical = new Map<RuntimeId, HistoricalUsage>()
  readonly #historicalShell = new Map<RuntimeId, UsageReport>()
  readonly #fileHistoryIdentities = new Map<RuntimeId, string | null>()
  /** The agents a read has finished for since this service started, whether or not anything answered. */
  readonly #asked = new Set<RuntimeId>()
  readonly #watchers: FSWatcher[] = []
  readonly #nextRead = new Map<RuntimeId, number>()
  readonly #lastRead = new Map<RuntimeId, number>()
  readonly #credentialChanges = new Set<RuntimeId>()
  readonly #failures = new Map<RuntimeId, number>()
  readonly #readFailed = new Set<RuntimeId>()
  readonly #meterDenied = new Set<RuntimeId>()
  readonly #invalidations = new Map<RuntimeId, ReturnType<typeof setTimeout>>()
  /** One timer per metered agent: when its reading goes out of date, it is asked again without anyone looking. */
  readonly #rechecks = new Map<RuntimeId, ReturnType<typeof setTimeout>>()
  readonly #lastWake = new Map<RuntimeId, number>()
  /** true: ingest the file only; false: activity also asks the live source. Activity wins when coalesced. */
  readonly #dirty = new Map<RuntimeId, boolean>()
  #disposed = false

  constructor(options: UsageServiceOptions) {
    this.#options = options
    this.#history = options.historyPath ? new UsageHistory(options.historyPath, () => this.#now(), options.historyWarning) : null
    this.#watchMeterFiles()
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now()
  }

  /**
   * Every report we can produce, reading through the cache.
   *
   * A source that fails keeps its previous reading with its own age showing;
   * one provider being down never blanks the screen.
   */
  reports(): Promise<readonly UsageReport[]> {
    return this.#readReports('poll')
  }

  /**
   * Forces one agent, or every agent, to be asked again.
   *
   * `byPerson` is set only by the wire's `usage/refresh`, the person's own Refresh: it may wake a resting agent past
   * WAKE_FLOOR_MS, and one signed out. With no agent named that is the Dashboard's one Refresh, the person's act for
   * every agent it shows, so each of them is asked. Every other caller (a goal's allowance check, the Lead's meter
   * before a dispatch) is held to the same floor and the same sign-in rule as an automatic read.
   */
  refresh(runtime?: RuntimeId, options: { readonly byPerson?: boolean } = {}): Promise<readonly UsageReport[]> {
    return this.#readReports(options.byPerson ? 'person' : 'refresh', runtime)
  }

  async #readReports(reason: 'poll' | 'person' | 'refresh', id?: RuntimeId): Promise<readonly UsageReport[]> {
    const runtimes = this.#options
      .runtimes()
      .filter(runtime => id === undefined || runtime.info.id === id)
      .map(runtime => ({ runtime, current: this.#registrationGuard(runtime.info.id) }))
    const settled = await Promise.all(runtimes.map(async ({ runtime, current }) => ({
      report: await this.#reportFor(runtime, reason), current,
    })))
    // A finished read can lose its registration while the rest of the batch is still in flight.
    return settled.flatMap(({ report, current }) => report && current() ? [this.#display(report)] : [])
  }

  /**
   * Every report leaves this service through here or `cached()`, so a window that has refilled since its reading is
   * marked once, by the host (`markResetSinceRead`), and no surface re-derives it. The cache keeps the reading as read.
   */
  #display(report: UsageReport): UsageReport {
    const historical = this.#historical.get(report.runtime)
    const shown = historical && this.#options.historyAllowed?.(report.runtime) !== false && !report.lanes.length && !report.credits && !report.unverified ? { ...report, historical } : report
    return this.#currentReport(shown)
  }

  /** A cleanup failure cannot prevent logout; the store suppresses history and warns. */
  async forgetHistory(id: RuntimeId): Promise<void> {
    this.#historical.delete(id)
    this.#historicalShell.delete(id)
    this.#fileHistoryIdentities.delete(id)
    if (this.#options.historyAllowed?.(id) === false) {
      await this.#history?.forgetWithoutRead(id)
    } else await this.#history?.forget(id)
  }

  unregister(id: RuntimeId): Promise<void> {
    // A replacement can use this id before the old reads settle.
    this.#registrations.set(id, (this.#registrations.get(id) ?? 0) + 1)
    this.#inFlight.delete(id)
    this.#cache.delete(id)
    this.#reportedStops.delete(id)
    this.#asked.delete(id)
    this.#nextRead.delete(id)
    this.#lastRead.delete(id)
    this.#lastWake.delete(id)
    this.#credentialChanges.delete(id)
    this.#failures.delete(id)
    this.#readFailed.delete(id)
    this.#meterDenied.delete(id)
    this.#dirty.delete(id)
    clearTimeout(this.#invalidations.get(id))
    this.#invalidations.delete(id)
    clearTimeout(this.#rechecks.get(id))
    this.#rechecks.delete(id)
    return this.forgetHistory(id)
  }

  #registrationGuard(id: RuntimeId): () => boolean {
    const registration = this.#registrations.get(id)
    return () => this.#registrations.get(id) === registration
  }

  async flushHistory(): Promise<void> { await this.#history?.flush() }

  /**
   * The narrow view, for the surfaces that already read it — the sidebar
   * footer, the composer ring, the agent card in Settings. A meter's lanes
   * reach them through here without any of those learning a new shape.
   */
  async limitsFor(runtime: AgentRuntime): Promise<RateLimits | null> {
    const id = runtime.info.id
    const current = this.#registrationGuard(id)
    if (this.#options.meters.get(id)?.localBillingOnly) return null
    const coolingDown = (this.#failures.get(id) ?? 0) > 0 && this.#now() < this.#permittedRead(id)
    const limits = coolingDown ? null : await runtime.getRateLimits().catch(() => null)
    const { accountIdentity, ...publicLimits } = limits ?? {}
    const own = limits && publicLimits
    if (!current()) return null
    if (own?.planLimitsUnavailable) return own
    const cached = this.cached(runtime.info.id)
    const knownIdentity = this.#reportedStops.get(id)?.accountIdentity
    const newer = (!accountIdentity || !knownIdentity || accountIdentity === knownIdentity) && own?.fetchedAt !== undefined && cached && own.account !== undefined &&
      (own.account ?? '') === (cached.account ?? '') && !cached.error && usageIsFresh(cached, this.#now()) &&
      (!Number.isFinite(own.fetchedAt) || own.fetchedAt < cached.fetchedAt) ? cached : null
    if (!newer && own && (own.lanes?.length || own.windows?.length)) return own
    const read = newer ?? await this.#reportFor(runtime)
    if (!current()) return null
    const report = read && this.#currentReport(read)
    if (!report || (report.lanes.length === 0 && !this.#reportedStops.has(id))) return own
    return {
      planType: report.plan,
      ...(report.planLabel ? { planLabel: report.planLabel } : {}),
      lanes: report.lanes,
      // A window carries no "unknown": one that refilled since the reading is left out rather than drawn at last cycle's figure.
      windows: report.lanes.filter(isLaneKnown).map((lane) => ({
        label: lane.scope ? `${lane.label} · ${lane.scope}` : lane.label,
        usedPercent: lane.usedPercent,
        windowMinutes: lane.windowMinutes,
        resetsAt: lane.resetsAt,
        ...(lane.beyondPlan ? { beyondPlan: true } : {}),
      })),
      reached: report.reached,
      ...(report.credits
        ? { hasCredits: true, balance: report.credits.remaining, unlimited: report.credits.unlimited === true }
        : {}),
      source: report.source,
      fetchedAt: report.fetchedAt,
      staleAfterMs: report.staleAfterMs,
      account: report.account,
    }
  }

  /**
   * Whether a read of this agent has finished since the desk started. Until one has, an agent with no reading has not
   * been asked, which is not the same as having nothing to say: the cache is simply empty after a start.
   */
  asked(runtime: RuntimeId): boolean {
    return this.#asked.has(runtime)
  }

  /** A seat may start using another credential store while a reading is cached or in flight. */
  #canReport(id: RuntimeId): boolean {
    if (this.#options.meters.get(id)?.appliesToAccount?.() !== false) return true
    const previous = this.#cache.get(id) ?? this.#historicalShell.get(id)
    this.#cache.delete(id)
    this.#reportedStops.delete(id)
    this.#historicalShell.delete(id)
    this.#historical.delete(id)
    if (previous && !this.#disposed) this.#options.onRemoved?.(id, previous.account)
    return false
  }

  /** The last reading for one agent, without asking anyone. */
  cached(runtime: RuntimeId): UsageReport | null {
    const report = this.#canReport(runtime) ? this.#cache.get(runtime) ?? null : null
    return report && this.#currentReport(report)
  }

  #currentReport(report: UsageReport): UsageReport {
    const now = this.#now()
    const current = markResetSinceRead(report, now)
    const stop = this.#reportedStops.get(report.runtime)
    if (!stop || current.reached === null || (stop.recoveredAt !== undefined && !hasStopWithoutFigures(current))) return current
    const reset = accountBackAt(stop.report)
    const expired = reset === null ? now - stop.observedAt >= stop.report.staleAfterMs : reset <= now
    return stop.recoveredAt !== undefined || expired ? unknownAllowance(current) : current
  }

  /**
   * The one place a report is cached and pushed — every exit out of `#build`
   * and `settleLedger` funnels through here, so the overlay (a stored plan
   * fee/budget, when the host supplies one) is applied exactly once and
   * never skipped on one path while another remembers it.
   */
  async #finish(id: RuntimeId, report: UsageReport, current: () => boolean, deduplicate = false): Promise<UsageReport | null> {
    if (!current() || !this.#canReport(id)) return null
    const stop = this.#reportedStops.get(id)
    let complete = report
    const balances = this.#options.balances
    if (balances) {
      const { balanceHistory: _previousHistory, ...withoutHistory } = report
      complete = withoutHistory
      const credits = report.credits
      if (credits && typeof credits.remaining === 'number' && Number.isFinite(credits.remaining) && !credits.unlimited) {
        const now = this.#now()
        const account = report.account ?? ''
        try {
          balances.record(id, account, report.fetchedAt, credits.remaining, credits.unit, now)
        } catch (error) {
          this.#options.log?.('a prepaid balance could not be recorded', {
            runtime: id,
            error: error instanceof Error ? error.message : String(error),
          })
        }
        try {
          const since = now - DEFAULT_BALANCE_HISTORY_DAYS * DAY_MS
          const points = balances.history(id, account, since)
            .filter((point) => point.unit === credits.unit && point.at >= since)
            .map(({ at: pointAt, remaining }) => ({ at: pointAt, remaining }))
          if (points.length >= 2) complete = { ...complete, balanceHistory: { unit: credits.unit, points } }
        } catch (error) {
          this.#options.log?.('prepaid balance history could not be read', {
            runtime: id,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }
    const overlaid = this.#options.overlay ? await this.#options.overlay(complete) : complete
    if (!current() || !this.#canReport(id)) return null
    if (this.#reportedStops.get(id) !== stop) return this.#cache.get(id) ?? null
    const previous = this.#cache.get(id)
    if (deduplicate && previous && isDeepStrictEqual(previous, overlaid)) return previous
    this.#cache.set(id, overlaid)
    if (!this.#disposed) {
      // Silence may still earn a ledger-only report with no signed-in account.
      // Retire the former identity before clients merge the replacement.
      if (previous && (previous.account?.trim() ?? '') !== (overlaid.account?.trim() ?? '')) {
        this.#options.onRemoved?.(id, previous.account)
      }
      this.#options.onReport(this.#display(overlaid))
    }
    return overlaid
  }

  /**
   * Restates the ledger-derived parts after a scan has learned something new.
   *
   * A finished scan can change both spend and turns, so no account is asked
   * again — the readings already in hand are restated and re-emitted. The
   * exception is an agent that had nothing at all to say and so was never
   * cached: money alone now earns it a card, and that one is built properly.
   */
  async settleLedger(): Promise<void> {
    const runtimes = this.#options.runtimes().map(runtime => [runtime, this.#registrationGuard(runtime.info.id)] as const)
    for (const [runtime, current] of runtimes) {
      const id = runtime.info.id
      if (!current() || !this.#canReport(id)) continue
      const spend = this.#options.spend?.spendFor(id) ?? null
      const cached = this.#cache.get(id)
      if (!cached) {
        if (spend) await this.#reportFor(runtime, 'ledger').catch(() => null)
        continue
      }
      const turns = this.#turnsFor(id, cached.billing, cached.lanes)
      if (spend === null && cached.spend === null && sameTurns(cached.turns, turns)) continue
      const { turns: _previousTurns, ...withoutTurns } = cached
      const restated: UsageReport = { ...withoutTurns, spend, ...(turns ? { turns } : {}) }
      await this.#finish(id, restated, () => current() && this.#cache.get(id) === cached)
    }
  }

  dispose(): void {
    this.#disposed = true
    for (const watcher of this.#watchers) watcher.close()
    this.#watchers.length = 0
    for (const timer of this.#invalidations.values()) clearTimeout(timer)
    this.#invalidations.clear()
    for (const timer of this.#rechecks.values()) clearTimeout(timer)
    this.#rechecks.clear()
    this.#dirty.clear()
    this.#credentialChanges.clear()
  }

  /** A local billing change has no remote retry cost and must retire the previous mode immediately. */
  async refreshLocalBilling(id: RuntimeId): Promise<void> {
    if (!this.#options.meters.get(id)?.localBillingOnly) return
    const current = this.#registrationGuard(id)
    await this.#inFlight.get(id)?.report.catch(() => null)
    if (!this.#disposed && current()) await this.refresh(id, { byPerson: true })
  }

  /** Activity invalidates one source; bursts share a trailing read within its retry budget. */
  invalidate(id: RuntimeId, source: 'activity' | 'file' = 'activity', turn?: Pick<Turn, 'startedAt' | 'status' | 'error'>): void {
    if (this.#disposed) return
    if (turn) this.#holdTurnRefusal(id, turn)
    if (source === 'file' && this.#options.meters.get(id)?.source.kind !== 'file' && this.#asked.has(id) && this.#history) void this.forgetHistory(id)
    // Only a local file meter is an observation to ingest. A credential-file change for an HTTP/CLI meter
    // still asks its producer and must respect the network/process floor. New sign-in evidence
    // can shorten an authentication failure's backoff without allowing rewrite storms to bypass it.
    const fileOnly = source === 'file' && this.#options.meters.get(id)?.source.kind === 'file'
    if (source === 'file' && !fileOnly && this.#cache.get(id)?.error?.needsSignIn && !this.#credentialChanges.has(id)) {
      this.#credentialChanges.add(id)
      const pending = this.#invalidations.get(id)
      if (pending) { clearTimeout(pending); this.#invalidations.delete(id) }
    }
    this.#dirty.set(id, (this.#dirty.get(id) ?? true) && fileOnly)
    this.#scheduleInvalidation(id)
  }

  #holdTurnRefusal(id: RuntimeId, turn: Pick<Turn, 'startedAt' | 'status' | 'error'>): void {
    const stop = this.#reportedStops.get(id)
    const observedAt = this.#now()
    const startedAt = turn.startedAt ?? 0
    if (stop?.recoveredAt === undefined || !(startedAt > stop.recoveredAt && startedAt <= observedAt) ||
        turn.status !== 'failed' || turn.error?.retrying) return
    const reset = turn.error?.billing ? undefined : turn.error?.resetsAt
    const hasReset = reset !== undefined && Number.isFinite(reset) && reset > 0
    if (turn.error?.code !== 'credits' && !(turn.error?.code === 'rateLimit' && hasReset)) return
    if (!this.#canReport(id)) return
    const lane = hasReset ? { id: 'usage-limit', label: 'Usage limit', usedPercent: 0, usageKnown: false, resetsAt: reset, windowMinutes: null } : null
    const report: UsageReport = {
      ...(this.#cache.get(id) ?? stop.report), lanes: lane ? [lane] : [], credits: null,
      reached: lane?.id ?? LIMIT_REACHED, fetchedAt: 0, source: RUNTIME_SOURCE, error: null,
    }
    // Keep the usage reader's last key. The turn proves a new stop without changing what that reader said.
    this.#reportedStops.set(id, { report, observedAt, accountIdentity: stop.accountIdentity, key: stop.key })
    this.#cache.set(id, report)
    this.#options.onReport(this.#display(report))
  }

  #permittedRead(id: RuntimeId): number {
    const next = this.#nextRead.get(id) ?? 0
    return this.#credentialChanges.has(id) && this.#cache.get(id)?.error?.needsSignIn
      ? Math.min(next, (this.#lastRead.get(id) ?? this.#now()) + 60_000) : next
  }

  #scheduleInvalidation(id: RuntimeId): void {
    if (this.#disposed || !this.#dirty.has(id)) return
    if (this.#invalidations.has(id)) return
    const fileOnly = this.#dirty.get(id) === true
    const delay = fileOnly ? 150 : Math.max(150, this.#permittedRead(id) - this.#now())
    const timer = setTimeout(() => {
      this.#invalidations.delete(id)
      const runtime = this.#options.runtimes().find(entry => entry.info.id === id)
      const fromFile = this.#dirty.get(id) === true
      if (!fromFile && this.#now() < this.#permittedRead(id)) { this.#scheduleInvalidation(id); return }
      if (runtime && !this.#disposed) void this.#reportFor(runtime, 'poll', true, fromFile).catch(() => undefined)
      else this.#dirty.delete(id)
    }, delay)
    timer.unref()
    this.#invalidations.set(id, timer)
  }

  async #reportFor(runtime: AgentRuntime, reason: 'poll' | 'ledger' | 'refresh' | 'person' | 'recheck' = 'poll', invalidated = false, fileOnly = false): Promise<UsageReport | null> {
    const id = runtime.info.id
    const current = this.#registrationGuard(id)
    if (!this.#canReport(id)) return null
    const byPerson = reason === 'person'
    const force = reason === 'ledger' || reason === 'refresh' || byPerson
    const explicit = reason === 'refresh' || byPerson
    const cached = this.#cache.get(id)
    const running = this.#inFlight.get(id)
    if (running) {
      // The person's Refresh is not answered by an automatic read already under way, which may not have woken the agent.
      if ((explicit && !running.explicit && runtime.getAccountForPolling) || (byPerson && !running.byPerson)) {
        await running.report
        return this.#disposed || !current() ? null : this.#reportFor(runtime, reason)
      }
      return running.report
    }
    const coolingDown = !byPerson && (this.#failures.get(id) ?? 0) > 0
    if ((!force || coolingDown) && !fileOnly && this.#now() < this.#permittedRead(id)) return cached ?? this.#historicalShell.get(id) ?? null
    if (!force && !invalidated && cached && !cached.error && usageIsFresh(cached, this.#now())) return cached
    this.#dirty.delete(id)
    if (!fileOnly) this.#credentialChanges.delete(id)
    // Out of date (a window refilled since, older than RECHECK_MS, or read at a time the clock has not reached): ask for
    // a current reading, waking a resting agent that answers only while it runs. Only the person's own refresh always
    // asks. Nothing else wakes an agent more than once in WAKE_FLOOR_MS, or wakes one whose last answer was that it
    // needs signing in: starting it would not read anything, and it is the person's to sign in again.
    const now = this.#now()
    const outOfDate = cached !== undefined && !usageIsFresh(cached, now) &&
      (resetSinceRead(cached, now) || cached.fetchedAt <= 0 || cached.fetchedAt > now || now - cached.fetchedAt >= RECHECK_MS)
    const signedOut = cached?.error?.needsSignIn === true
    const meter = this.#options.meters.get(id)
    const state = runtime.health().state
    const headless = meter?.headlessRefresh && (!cached || !usageIsFresh(cached, now) || (!cached.lanes.length && !cached.credits))
    const wakeAllowed = now - (this.#lastWake.get(id) ?? Number.NEGATIVE_INFINITY) >= WAKE_FLOOR_MS
    const automatic = reason !== 'ledger' && !signedOut && (
      (headless && (state === 'ready' || wakeAllowed)) ||
      (wakeAllowed && (outOfDate || (reason === 'recheck' && cached === undefined))))
    const localOnly = meter?.localBillingOnly
    const refresh = !localOnly && !fileOnly && runtime.info.capabilities.metered && (byPerson || automatic)
    const waking = refresh && this.#options.wakeRuntime !== undefined && (state === 'idle' || state === 'ready')
    // The floor counts wakes, so only a wake starts it.
    if (waking) this.#lastWake.set(id, now)
    // Whether the refresh reaches the agent at all: woken here, or already running. One that cannot (starting, or not
    // available, or no host to start it) says so beside the old figures rather than show them as the answer.
    const reachable = waking || state === 'ready'
    const pending = this.#invalidations.get(id)
    if (pending) { clearTimeout(pending); this.#invalidations.delete(id) }

    // A read that throws past the runtime's own guards is that agent's failure, never every agent's: `reports()`
    // gathers with Promise.all, and one rejection there left the screen with no readings and nothing asked.
    this.#readFailed.delete(id)
    const epoch = this.#history?.epoch(id) ?? ''
    const historyAllowed = () => current() && this.#options.historyAllowed?.(id) !== false && !this.#disposed && this.#canReport(id)
    let historyToken: string | null = null
    const first = !this.#asked.has(id)
    const read = () => current() ? this.#build(runtime, current, fileOnly, explicit, refresh, reachable) : Promise.resolve(null)
    const build = () => this.#history && this.#options.historyAllowed?.(id) !== false
      ? this.#history.begin(id, historyAllowed).then(token => { historyToken = token; return historyAllowed() ? read() : null })
      : read()
    const needsRuntime = !localOnly && !fileOnly && (runtime.info.capabilities.metered || runtime.getAccountActivity)
    const building = needsRuntime && waking ? this.#options.wakeRuntime!(runtime, build)
      : needsRuntime && this.#options.withRuntimeRead ? this.#options.withRuntimeRead(runtime, build) : build()
    const work = building
      .catch((cause: unknown) => current() ? this.#failed(id, cause) : null)
      .then(async (report) => {
        if (!historyAllowed()) return null
        // A file meter can carry both quota and account data. Ordinary quota
        // writes keep history; a disappeared or changed account fences it.
        if (!this.#disposed && fileOnly && cached && this.#history?.epoch(id) === epoch && (!report || (cached.account?.trim() ?? '') !== (report.account?.trim() ?? ''))) {
          await this.forgetHistory(id)
          if (!current()) return null
        }
        if (!this.#disposed && !fileOnly && first && historyToken && this.#readFailed.has(id) && this.#options.historyAllowed?.(id) !== false && (!report || (!report.lanes.length && !report.credits && !report.unverified))) {
          const history = await this.#history?.read(id, historyAllowed)
          if (!current()) return null
          if (!this.#disposed && history && this.#history?.epoch(id) === epoch && this.#options.historyAllowed?.(id) !== false) this.#historical.set(id, history)
        } else if (report && !report.error && (report.lanes.length > 0 || report.credits)) {
          this.#historical.delete(id)
          this.#historicalShell.delete(id)
        }
        if (!this.#disposed && report && !report.error && !this.#readFailed.has(id) && this.#options.historyAllowed?.(id) !== false && (report.lanes.length > 0 || report.credits)) {
          await this.#history?.write(id, historyToken, { lanes: report.lanes, credits: report.credits, fetchedAt: report.fetchedAt }, historyAllowed)
          if (!current()) return null
        }
        if (!fileOnly) {
          this.#lastRead.set(id, this.#now())
          const failed = Boolean(report?.error) || this.#readFailed.has(id)
          const failures = failed ? (this.#failures.get(id) ?? 0) + 1 : 0
          this.#failures.set(id, failures)
          const cooldown = failed
            ? Math.min(60 * 60_000, 15 * 60_000 * 2 ** Math.min(failures - 1, 2) * (1 + Math.random() * 0.1))
            : 60_000
          this.#nextRead.set(id, this.#now() + cooldown)
        }
        this.#asked.add(id)
        const visible = report ?? (this.#historical.has(id) ? { runtime: id, account: null, plan: null, lanes: [], credits: null, spend: null,
          reached: null, source: RUNTIME_SOURCE, fetchedAt: this.#now(), staleAfterMs: DEFAULT_STALE_AFTER_MS, error: { message: 'Usage refresh failed.' } } : null)
        if (!report && visible) this.#historicalShell.set(id, visible)
        if (visible && this.#historical.has(id) && !this.#disposed) this.#options.onReport(this.#display(visible))
        this.#scheduleRecheck(id, visible)
        return visible
      })
      .finally(() => {
        if (!current()) return
        this.#inFlight.delete(id)
        if (this.#dirty.has(id)) this.#scheduleInvalidation(id)
      })
    this.#inFlight.set(id, { report: work, explicit, byPerson })
    return work
  }

  /**
   * The next time this agent's reading goes out of date — a minute after its next window refills, or RECHECK_MS from
   * now — it is asked again with nobody looking (`'recheck'`), so a desk left running keeps its readings current on
   * its own. One timer per agent, replaced by every read; only a host that can wake an agent (`wakeRuntime`) keeps one.
   */
  #scheduleRecheck(id: RuntimeId, report: UsageReport | null): void {
    const previous = this.#rechecks.get(id)
    if (previous) clearTimeout(previous)
    this.#rechecks.delete(id)
    if (this.#disposed || this.#options.meters.get(id)?.localBillingOnly || !this.#options.wakeRuntime) return
    if (!this.#options.runtimes().find(entry => entry.info.id === id)?.info.capabilities.metered) return
    const now = this.#now()
    const refills = (report?.lanes ?? []).flatMap(lane =>
      lane.placeholder !== true && lane.resetsAt !== null && lane.resetsAt > now ? [lane.resetsAt + 60_000] : [])
    const due = Math.min(now + RECHECK_MS, ...refills)
    const timer = setTimeout(() => {
      this.#rechecks.delete(id)
      const runtime = this.#options.runtimes().find(entry => entry.info.id === id)
      if (!runtime || this.#disposed) return
      void this.#reportFor(runtime, 'recheck')
        .then(next => { if (!this.#rechecks.has(id)) this.#scheduleRecheck(id, next) }, () => { if (!this.#rechecks.has(id)) this.#scheduleRecheck(id, null) })
    }, Math.max(60_000, due - now))
    timer.unref()
    this.#rechecks.set(id, timer)
  }

  /**
   * One agent's read that threw: its last good figures with the failure beside them, as a failed refresh keeps them,
   * or a report with nothing but the failure, which every surface reads as Unknown. Cached and pushed directly, not
   * through `#finish`, since the overlay there may be what threw.
   */
  #failed(id: RuntimeId, cause: unknown): UsageReport | null {
    if (!this.#canReport(id)) return null
    const observation = this.#reportedStops.get(id)
    const stop = observation?.recoveredAt === undefined ? observation?.report : undefined
    const previous = this.#cache.get(id) ?? stop ?? null
    // A throw says nothing about sign-in, so the last thing the meter said about it stands: a carried-on turn reads needsSignIn to pass over an account.
    const error = {
      message: cause instanceof Error ? cause.message : String(cause),
      ...(previous?.error?.needsSignIn === true ? { needsSignIn: true } : {}),
    }
    this.#options.log?.('a usage read failed', { runtime: id, error: error.message })
    const report: UsageReport = stop ? { ...stop, spend: previous?.spend ?? null, error }
      : previous && (previous.lanes.length > 0 || hasReading(previous) || previous.unverified)
      ? { ...previous, error }
      : {
          runtime: id, account: previous?.account ?? null, plan: null, lanes: [], credits: null, spend: null,
          reached: null, source: RUNTIME_SOURCE, fetchedAt: this.#now(), staleAfterMs: DEFAULT_STALE_AFTER_MS, error,
        }
    this.#cache.set(id, report)
    if (!this.#disposed) {
      try { this.#options.onReport(this.#display(report)) } catch { /* a listener failing is not this agent's read failing */ }
    }
    return report
  }

  #reconcileReportedStop(report: UsageReport, observedAt: number, accountIdentity: string | undefined,
    runtimeAccount: string | null, liveError: UsageReport['error']): UsageReport {
    const id = report.runtime
    const stop = this.#reportedStops.get(id)
    const now = this.#now()
    const current = !report.error && usageIsFresh(report, now)
    const different = newUndatedStop(stop, report, accountIdentity)
    const isStop = different || hasStopWithoutFigures(report)
    let key = stop?.key
    if (stop) {
      const later = current && report.fetchedAt > (stop.recoveredAt ?? stop.observedAt)
      const changedIdentity = accountIdentity && stop.accountIdentity && accountIdentity !== stop.accountIdentity
      const changedAccount = report.account !== stop.report.account && report.account !== null && (runtimeAccount === report.account || later)
      if (changedIdentity || changedAccount) {
        key = undefined
        if (!current || (!isStop && !hasReading(report))) {
          this.#reportedStops.set(id, { report, observedAt, accountIdentity, recoveredAt: observedAt })
          return unknownAllowance(report)
        }
      } else {
        const sameAccount = report.account === stop.report.account || Boolean(accountIdentity && accountIdentity === stop.accountIdentity)
        const fresh = later && sameAccount
        accountIdentity ??= stop.accountIdentity
        if (stop.recoveredAt !== undefined) {
          if (!different && (!fresh || (!isStop && !hasReading(report)))) {
            const previous = this.#cache.get(id)
            return previous && !previous.error && hasReading(previous) && usageIsFresh(previous, now)
              ? { ...previous, spend: report.spend } : unknownAllowance(report)
          }
        } else {
          const measured = fresh && hasReading(report)
          const standing = measured && allowanceOfReport(report, now) === 'available' ? usageStandingOf(report, now).status : null
          const hasRoom = standing === 'ready' || standing === 'low' || standing === 'short'
          const reset = this.#currentReport(stop.report).reached === null
          // An undated repeat does not move the observation clock. A later, dated stop can supply a new reset.
          if (!hasRoom && !(reset && measured) && !(fresh && isStop)) {
            const previous = this.#cache.get(id)
            return { ...stop.report, spend: report.spend, error: report.error ?? liveError ?? previous?.error ?? null }
          }
        }
      }
    }
    if (isStop && markResetSinceRead(report, now).reached !== null) {
      this.#reportedStops.set(id, { report, observedAt, accountIdentity, key: stopKey(report) })
    } else if (stop) {
      this.#reportedStops.set(id, { report, observedAt, accountIdentity, recoveredAt: report.fetchedAt, key })
    }
    return report
  }

  async #build(runtime: AgentRuntime, current: () => boolean, fileOnly: boolean, explicit: boolean, refresh = false, reachable = true): Promise<UsageReport | null> {
    const id = runtime.info.id
    const meter = this.#options.meters.get(id) ?? null
    const spend = this.#options.spend?.spendFor(id) ?? null
    const previous = this.#cache.get(id) ?? null
    // Figures worth keeping through a failed refresh: a window, or a prepaid balance (`hasReading`), not an error alone.
    const kept = previous !== null && (previous.lanes.length > 0 || hasReading(previous))
    const reportedStop = this.#reportedStops.get(id)
    // A failure that is not about sign-in says nothing about sign-in (#2141): the last report's needsSignIn stands on
    // every failure below, until a reading or a fresh answer from the source replaces it. A carried-on turn reads it.
    const signInStands = previous?.error?.needsSignIn === true

    let lanes: readonly UsageLane[] = []
    let plan: string | null = null
    let planLabel: string | null = null
    let account: string | null = null
    let runtimeAccount: string | null = null
    let accountIdentity: string | undefined
    let credits: UsageReport['credits'] = null
    let reached: string | null = null
    let source = RUNTIME_SOURCE as UsageReport['source']
    let fetchedAt = this.#now()
    let observedAt = fetchedAt
    let staleAfterMs = DEFAULT_STALE_AFTER_MS
    let error: UsageReport['error'] = null
    let unverified: UnverifiedUsage | null = null
    let billing: UsageBilling | undefined
    let accountActivity: AccountActivity | undefined
    // Another sign-in's source failing, kept apart from the agent's own error.
    let unverifiedFailure: string | null = null
    let meterAllowed = !this.#meterDenied.has(id)
    // The live source's own failure, kept apart: a file read below may clear `error`, but an old file is not recovery.
    let liveError: UsageReport['error'] = null

    // The runtime first: it is the only source that can be live.
    if (!meter?.localBillingOnly && !fileOnly && (runtime.info.capabilities.metered || runtime.getAccountActivity)) {
      const [limitsResult, activityResult] = await Promise.all([
        runtime.info.capabilities.metered
          ? Promise.resolve().then(() => refresh ? runtime.getRateLimits({ refresh: true }) : runtime.getRateLimits())
            .then((limits) => ({ limits }), (cause: unknown) => ({ error: cause }))
          : Promise.resolve({ limits: null as RateLimits | null }),
        runtime.getAccountActivity
          ? Promise.resolve().then(() => runtime.getAccountActivity!())
            .then((activity) => ({ activity }), () => ({ activity: null }))
          : Promise.resolve({ activity: null }),
      ])
      if (!current()) return null
      if ('error' in limitsResult) {
        this.#readFailed.add(id)
        const cause = limitsResult.error
        error = { message: cause instanceof Error ? cause.message : String(cause), ...(signInStands ? { needsSignIn: true } : {}) }
        liveError = error
      } else {
        const limits = limitsResult.limits
        // A successful check with no live reading retires old exclusion evidence. File-only ingestion and a
        // failed check cannot make that judgement; they retain it until the runtime can answer again.
        if (limits === null) { meterAllowed = true; this.#meterDenied.delete(id) }
        if (limits) {
          observedAt = this.#now()
          meterAllowed = limits.planLimitsUnavailable !== true
          if (meterAllowed) this.#meterDenied.delete(id)
          else this.#meterDenied.add(id)
          if (limits.account !== undefined) account = runtimeAccount = limits.account
          accountIdentity = limits.accountIdentity
          lanes = lanesFrom(limits)
          plan = limits.planType ?? null
          planLabel = limits.planLabel ?? null
          reached = limits.reached ?? null
          if (limits.unlimited || limits.hasCredits) {
            credits = { remaining: limits.balance ?? null, unit: 'credits', unlimited: limits.unlimited === true }
          }
          if (limits.credits) credits = limits.credits
          if (limits.source) source = limits.source
          if (limits.billing) billing = limits.billing
          if (limits.fetchedAt !== undefined) fetchedAt = limits.fetchedAt
          if (limits.staleAfterMs !== undefined) staleAfterMs = limits.staleAfterMs
        }
      }
      accountActivity = activityResult.activity ?? undefined
      // An idle runtime returns observations, not a fresh account reading.
      // A file-backed meter below can still supply its own newer timestamp.
      if (runtime.health().state === 'idle' && previous?.source.kind === 'runtime') {
        fetchedAt = previous.fetchedAt
        staleAfterMs = previous.staleAfterMs
      }
    }

    // A runtime reply without a current source time cannot outrank verified meter evidence taken after the stop.
    let answered = hasStopWithoutFigures({ lanes, credits, reached }) || Boolean(reportedStop && hasReading({ lanes, credits }))
    const competing = reportedStop && (answered || lanes.length > 0) && !usageIsFresh({ fetchedAt, staleAfterMs, lanes }, this.#now()) &&
      !newUndatedStop(reportedStop, { account, reached, lanes, fetchedAt }, accountIdentity)
    const take = async (candidate: UsageMeter | null): Promise<void> => {
      if (!candidate || !meterAllowed || (!competing && (lanes.length > 0 || answered))) return
      const read = await this.#readMeter(id, candidate)
      if (!current()) return
      // A meter that fails keeps the reading it had, below — but only one it
      // had. With nothing before it, a failure is still silence rather than a
      // card of its own, as it always was — unless the source said the key
      // or sign-in itself is wrong (`MeterAuthError`, `needsSignIn`): that is
      // never nothing to say, so it still becomes a card even with no prior
      // reading to keep. The failure belongs to whoever the figures belong
      // to: the agent's own, or the other sign-in's.
      if ('failure' in read) {
        this.#readFailed.add(id)
        const needsSignIn = read.needsSignIn === true || signInStands
        if (kept || reportedStop) {
          error = { message: read.failure, ...(needsSignIn ? { needsSignIn: true } : {}) }
        } else if (previous?.unverified) {
          unverifiedFailure = read.failure
        } else if (needsSignIn) {
          error = { message: read.failure, needsSignIn: true }
        }
        return
      }
      const reading = read.reading
      if (!reading) return
      if (reportedStop && runtimeAccount !== null && reading.account !== null && reading.account !== runtimeAccount) return
      const meterIdentity = reading.unverified === undefined ? reading.historyIdentity : null
      if (accountIdentity && meterIdentity && accountIdentity !== meterIdentity) return
      if (competing && (reading.unverified !== undefined || reading.account !== (runtimeAccount ?? reportedStop.report.account) ||
          reading.fetchedAt <= (reportedStop.recoveredAt ?? reportedStop.observedAt) || !usageIsFresh(reading, this.#now()))) return
      observedAt = this.#now()
      if (!this.#disposed && this.#history && candidate.source.kind === 'file' && 'historyIdentity' in reading) {
        const identity = reading.historyIdentity ?? null
        const previousIdentity = this.#fileHistoryIdentities.get(id)
        if (this.#fileHistoryIdentities.has(id) && previousIdentity !== null && previousIdentity !== identity) await this.forgetHistory(id)
        if (!current()) return
        this.#fileHistoryIdentities.set(id, identity)
      }
      answered = true
      // Reading an older file is not recovery from a failed live refresh. Keep the newer observation for this
      // account, including its source clock and the failure; a different account must still replace it.
      const changedIdentity = meterIdentity && reportedStop?.accountIdentity && meterIdentity !== reportedStop.accountIdentity
      if (previous && kept && !changedIdentity && reading.unverified === undefined && reading.account === previous.account &&
          (reading.fetchedAt < previous.fetchedAt || reading.fetchedAt === previous.fetchedAt && (error !== null || previous.error !== null))) {
        lanes = previous.lanes
        plan = previous.plan
        planLabel = previous.planLabel ?? null
        account = previous.account
        credits = previous.credits
        reached = previous.reached
        billing = previous.billing
        source = previous.source
        fetchedAt = previous.fetchedAt
        staleAfterMs = previous.staleAfterMs
        error ??= previous.error
        return
      }
      source = candidate.source
      fetchedAt = reading.fetchedAt
      staleAfterMs = reading.staleAfterMs
      error = null
      // Figures the source cannot tie to the account the agent runs as are
      // filed beside the report, never in `lanes`, so nothing that decides
      // whether the agent can run reads them — and the agent's own account
      // label stays its own rather than being lent to another sign-in's quota.
      if (reading.unverified !== undefined) {
        unverified = {
          whose: reading.unverified,
          lanes: reading.lanes,
          reached: reading.reached,
          fetchedAt: reading.fetchedAt,
          staleAfterMs: reading.staleAfterMs,
        }
        return
      }
      lanes = reading.lanes
      plan = reading.plan
      planLabel = null
      account = reading.account
      accountIdentity = meterIdentity ?? accountIdentity
      credits = reading.credits
      reached = reading.reached
      billing = reading.billing
    }

    await take(meter)
    if (!current()) return null

    // A refresh that failed, or one that could not reach the agent at all, leaves the figures it has out of date: say so
    // beside them ("Couldn't read usage: …") rather than show the old number as if it were the answer. A refresh that
    // reached its source and got the same figures back is no failure: they stand, with when they were read.
    if (error === null && unverified === null && (lanes.length > 0 || credits) &&
        !usageIsFresh({ fetchedAt, staleAfterMs, lanes }, this.#now())) {
      if (liveError) error = liveError
      else if (refresh && !reachable && fetchedAt > 0) error = { message: COULD_NOT_ASK, ...(signInStands ? { needsSignIn: true } : {}) }
    }

    // Another sign-in's source failing keeps its last figures with the failure
    // on them, and leaves the agent's own standing — and its error — alone.
    if (unverifiedFailure !== null && previous?.unverified && lanes.length === 0) {
      const lastGood: UsageReport = {
        ...previous,
        spend,
        error,
        unverified: { ...previous.unverified, error: { message: unverifiedFailure } },
      }
      return this.#finish(id, lastGood, current, fileOnly)
    }

    // One provider being down does not blank a card. The last good reading
    // stands with its own age, and the failure is shown beside it.
    if (!reportedStop && reached === null && lanes.length === 0 && !credits && !unverified && error && previous && (kept || previous.unverified)) {
      const lastGood: UsageReport = { ...previous, spend, error }
      return this.#finish(id, lastGood, current, fileOnly)
    }

    if (!reportedStop && reached === null && lanes.length === 0 && !credits && !spend && !error && !unverified && !accountActivity && !billing?.kinds.length) {
      // Nothing to say about this agent. A card with no content is worse than
      // no card, and the screen names the roster from the runtimes anyway. A
      // balance counts as something: pay-as-you-go has no window to run out
      // of, and "$4.58 left" is the whole answer for an account like that.
      this.#cache.delete(id)
      if (previous && !this.#disposed) this.#options.onRemoved?.(id, previous.account)
      return null
    }

    if (account === null && !meter?.localBillingOnly) {
      account = await this.#accountLabel(runtime, !explicit)
    }
    // The ledger's own label only when the ledger is genuinely all we have.
    if (lanes.length === 0 && !answered && spend) source = LEDGER_SOURCE

    const turns = this.#turnsFor(id, billing, lanes)

    const report: UsageReport = {
      runtime: id,
      account,
      plan,
      ...(planLabel ? { planLabel } : {}),
      lanes,
      credits,
      spend,
      reached,
      source,
      fetchedAt,
      staleAfterMs,
      error,
      ...(unverified ? { unverified } : {}),
      ...(billing ? { billing } : {}),
      ...(turns ? { turns } : {}),
      ...(accountActivity ? { accountActivity } : {}),
    }
    if (!current() || !this.#canReport(id)) return null
    return this.#finish(id, this.#reconcileReportedStop(report, observedAt, accountIdentity, runtimeAccount, liveError), current, fileOnly)
  }

  /**
   * A meter that throws is logged, and its failure handed back so a reading
   * the card already has can stand beside it. It is never a card of its own
   * — unless the meter threw `MeterAuthError`, which means the source itself
   * said the key or sign-in is wrong, carried through as `needsSignIn`.
   */
  async #readMeter(
    id: RuntimeId,
    meter: UsageMeter,
  ): Promise<{ readonly reading: MeterReading | null } | { readonly failure: string; readonly needsSignIn?: boolean }> {
    try {
      return { reading: await meter.read() }
    } catch (cause) {
      const failure = cause instanceof Error ? cause.message : String(cause)
      this.#options.log?.('a usage meter failed', { runtime: id, meter: meter.id, error: failure })
      return { failure, ...(cause instanceof MeterAuthError ? { needsSignIn: true } : {}) }
    }
  }

  /**
   * `UsageReport.turns`, filled from the ledger's own count — "Turns",
   * `docs/usage-dashboard.md` — for every runtime the ledger was told has one
   * (`SpendSource.turnsFor`), whatever shape `lanes` is otherwise. `null`
   * when the ledger knows nothing (never counted for this runtime) or counts
   * zero turns in the window.
   *
   * `unitsPerTurn` prices one turn in the lane's own unit, and needs at least
   * `MIN_TURNS_FOR_RATE` turns in the window before it says a rate at all:
   * - An allowance lane in requests (Cursor): ledger requests, over the same
   *   window `turnsFor` counted, divided by turns.
   * - A balance or a metered key: Value — vendor-reported cost where the
   *   ledger has it, list price otherwise, `SpendSummary.windowCost` over the
   *   same window — divided by turns, in the report's own currency.
   * - A plain percent window (Codex, Claude Code's plan lanes): `null`. That
   *   needs a history of lane snapshots this host does not keep yet.
   */
  #turnsFor(
    runtime: RuntimeId,
    billing: UsageBilling | undefined,
    lanes: readonly UsageLane[],
  ): UsageReport['turns'] {
    const known = this.#options.spend?.turnsFor?.(runtime, this.#turnsWindowStart(lanes))
    if (!known || known.count <= 0) return null
    let unitsPerTurn: number | null = null
    // A desk-sourced runtime's turns (Cursor, and any unrecognised ACP agent)
    // cover only what ran through this desk, while every other figure a
    // meter has for it — Cursor's own request quota, its balance — is
    // account-wide: a person's other machine, or Cursor used outside this
    // desk at all, adds requests and Value that these turns never saw.
    // Dividing one by the other is not a smaller-sample estimate, it is a
    // number with no relationship to the one being reported, so a
    // desk-sourced rate is always null here rather than exact-or-approximate
    // — the owner's decision, "Turns", `docs/usage-dashboard.md`. Codex,
    // Claude Code, Gemini CLI and Qwen Code are exempt: their own transcript
    // is the turn boundary, and it covers standalone use exactly as well as
    // desk use, so both sides of the rate already agree on what they cover.
    if (known.count >= MIN_TURNS_FOR_RATE && known.source === 'agent') {
      if (billing?.kinds.includes('allowance') && this.#options.spend?.requestsFor) {
        const requests = this.#options.spend.requestsFor(runtime, known.since)
        unitsPerTurn = requests > 0 ? requests / known.count : null
      } else if (billing?.kinds.includes('balance') || billing?.kinds.includes('metered')) {
        const value = this.#options.spend?.valueFor?.(runtime, known.since) ?? null
        unitsPerTurn = value !== null ? value / known.count : null
      }
      // A plain percent window has no per-turn figure yet — see the comment above.
    }
    return { count: known.count, unitsPerTurn, since: known.since }
  }

  /** The current billing cycle when a lane's own reset says one, else the last `FALLBACK_TURNS_WINDOW_DAYS`. */
  #turnsWindowStart(lanes: readonly UsageLane[]): number {
    const lane = bindingLane(lanes)
    if (lane?.resetsAt != null && lane.windowMinutes != null) {
      const start = lane.resetsAt - lane.windowMinutes * 60_000
      if (start < this.#now()) return start
    }
    return this.#now() - FALLBACK_TURNS_WINDOW_DAYS * DAY_MS
  }

  async #accountLabel(runtime: AgentRuntime, background: boolean): Promise<string | null> {
    try {
      const status = await readRuntimeAccount(runtime, background)
      const first = status.accounts[0]
      return first?.email ?? first?.label ?? null
    } catch {
      return null
    }
  }

  /**
   * A file the agent rewrites as it runs is the cheapest freshness there is:
   * watching costs nothing and beats any interval. A watch that cannot be
   * established is not an error — the interval still covers it.
   */
  #watchMeterFiles(): void {
    for (const [runtime, meter] of this.#options.meters) {
      for (const path of meter.watchPaths()) {
        try {
          // Watch the directory so an atomic rename does not strand us on the old inode.
          const watcher = watch(dirname(path), { persistent: false }, (_event, name) => {
            // The producer may have written this file in response to our last read. Ingest it without asking
            // the producer again, or its own cache write creates a permanent network-refresh loop.
            if (name === null || name.toString() === basename(path)) this.invalidate(runtime, 'file')
          })
          watcher.on('error', () => watcher.close())
          this.#watchers.push(watcher)
        } catch {
          // The file may not exist yet; the next read finds it.
        }
      }
    }
  }
}

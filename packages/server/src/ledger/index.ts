import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { runtimeId, type LedgerAccounting, type LedgerDay,
  type LedgerHour,
  type LedgerQuery,
  type LedgerReport,
  type LedgerRow,
  type RuntimeId,
  type ScanProgress,
  type SpendCoverage,
  type SpendSummary,
  type InsightQuery,
  type InsightSource,
} from '@harnessdesk/protocol'

import { Pricing, defaultPricingPaths, type ModelRates } from './pricing.js'
import { canonicalPath, sameCanonicalPath, withCanonicalPaths } from '../path-identity.js'
import { safeLedgerDiagnostic } from './diagnostics.js'
import type { RemoteEventsSource } from './remote.js'
import { HOUR_CAPABLE_KINDS, corpusCursorCurrent, cursorCallPrefix, isCallEvent, listTargets, scanFile, wholeFile, type CorpusSpec, type EventOwners, type ScanResult, type ScanTarget } from './scan.js'
import { LedgerStore, type FileCursor, type UsageRow } from './store.js'
import { INSIGHT_BYTE_LIMIT, INSIGHT_BYTE_LIMIT_MESSAGE, InsightBudgetExceededError, InsightSourceChangedError, type UsageDetail, type UsageSample } from './insight.js'
import { InsightCache, InsightCacheUnavailableError, type InsightReference } from './insight-cache.js'

/**
 * Tokens and money, read off the agents' own transcripts.
 *
 * Most of what the ledger says is a *list-price equivalent*: what these tokens
 * would have cost at public API rates. That is a useful number — it is how a
 * person decides whether a plan is worth keeping — and it is not an invoice,
 * which is why every total it produces carries its provenance and its coverage.
 * Where an agent records what it billed (OpenCode, Cline), that figure is used
 * as it stands and the total says so: `vendorMetered`, or `mixed` beside
 * list-priced rows.
 *
 * Design: `docs/usage-dashboard.md`.
 */

export interface LedgerOptions {
  readonly stateDir: string
  readonly corpora: readonly CorpusSpec[]
  /** Sources that live on a server rather than in a file — see `remote.ts`. */
  readonly remoteSources?: readonly RemoteEventsSource[]
  /**
   * Which runtimes have a real turn count behind them — see "Turns",
   * `docs/usage-dashboard.md`, and `TURN_CAPABLE_KINDS` (`scan.ts`) for the
   * scanners that can tell. Explicit rather than inferred from `corpora`'s
   * kinds alone, because the desk's own transcript (`desk-turns.ts`) also
   * earns a runtime a place here without a `CorpusSpec` at all — the host's
   * wiring computes the whole list once, for every source it registered.
   */
  readonly turnRuntimes?: ReadonlySet<RuntimeId>
  /**
   * Which of `turnRuntimes` earn their turn count from the desk's own
   * transcript (`ledger/desk-turns.ts`) rather than the agent's own records
   * -- Cursor today, and any unrecognised ACP agent. `Ledger.turnsFor`'s
   * `source` reads this, because a desk-sourced runtime's turns cover only
   * what ran through this desk, never standalone use the way an agent's own
   * transcript does -- see "Turns", `docs/usage-dashboard.md`.
   */
  readonly deskTurnRuntimes?: ReadonlySet<RuntimeId>
  readonly databasePath?: string
  readonly onProgress?: (progress: ScanProgress) => void
  readonly log?: (message: string, details?: Record<string, unknown>) => void
  readonly now?: () => number
  readonly pricing?: Pricing
  /**
   * How much source data one Insight read may spend in total, tracked against
   * bytes a scanner actually read rather than a source's size at discovery.
   * Defaults to `INSIGHT_BYTE_LIMIT`; narrowed only in tests, to exercise the
   * bound without fixtures sized in tens of megabytes.
   */
  readonly insightByteLimit?: number
  /** Soft budget for disposable Insight cache entries; overridden in bounded eviction tests. */
  readonly insightCacheLimit?: number
}

const DAY = 86_400_000
const HOUR = 3_600_000

const startOfDay = (at: number): number => {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** `day` stepped by whole local days — calendar arithmetic, since a DST day is 23 or 25 hours, never a fixed 86,400,000ms. */
const stepDay = (day: number, days: number): number => {
  const date = new Date(day)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

/**
 * How far back a remote source's first sync reaches, or how much of a local
 * source is replaced on each scan. Ninety days rather than the account's billing
 * cycle: the cycle boundary is a second network call away and this ledger
 * already bounds an Insight read to the same ninety days
 * (`INSIGHT_BYTE_LIMIT`'s sibling rule, `Ledger.readInsight`), so a remote
 * source's history starts no further back than everything else here can
 * already promise to explain.
 */
const REMOTE_INITIAL_DAYS = 90

/**
 * How far back one complete scan vouches for (#1580). A scan reads every
 * transcript still on disk, and the agents keep theirs for weeks (Claude Code
 * thirty days by default, Codex until removed), so a scan today has seen all
 * of the last week's activity. Older rowless days are said to be scanned only
 * by an earlier scan that was itself within a week of them.
 */
const SCAN_VOUCHES_DAYS = 7

/** The longest a running scan goes without saying how far it has got. */
const PROGRESS_EVERY_MS = 1_000
/** How many of a scan's first files are each reported, so the count leaves 0 at once. */
const REPORT_EACH_FIRST = 20

const IDLE: ScanProgress = {
  running: false,
  filesDone: 0,
  filesTotal: 0,
  bytesDone: 0,
  bytesTotal: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
}

export interface InsightSourceView {
  readonly sources: readonly InsightSource[]
  readonly gaps: readonly string[]
  readonly each: (visit: (sample: UsageSample) => void) => void
  readonly facts?: { readonly hasUsage: boolean; readonly unpriced: boolean }
  readonly select?: (sessions: readonly { readonly runtime: string; readonly session: string }[], visit: (sample: UsageSample, source: number, ordinal: number) => void) => void
}

/** One pass over the usage sources for a range, shared by every root read over it. */
interface InsightPass {
  readonly samples: readonly UsageSample[]
  readonly refs: readonly InsightReference[]
  readonly sources: readonly InsightSource[]
  readonly gaps: readonly string[]
  /** The samples by canonical folder, filed on the first root's read. */
  byProject: Map<string, UsageSample[]> | null
}

interface Priced {
  readonly cost: number
  readonly tokens: number
  readonly priced: number
  readonly unpriced: number
  /** Of `priced`, the requests whose cost the agent reported rather than we computed. */
  readonly vendor: number
}

/** What a set of priced requests is, said once for the card and the bands alike. */
const provenanceOf = (priced: number, vendor: number): SpendSummary['provenance'] => {
  if (priced === 0) return 'unknown'
  if (vendor === 0) return 'listPrice'
  return vendor === priced ? 'vendorMetered' : 'mixed'
}

const failedCorpusSource = (
  corpus: CorpusSpec | ScanTarget,
  checkedAt: number,
  problem: string,
): InsightSource => {
  const path = 'path' in corpus ? corpus.path : corpus.root
  return {
    id: `corpus:${corpus.kind}:${corpus.runtime}:${createHash('sha256').update(path).digest('hex').slice(0, 16)}`,
    runtime: corpus.runtime,
    kind: 'corpus',
    label: 'Recorded usage',
    observedAt: null,
    checkedAt,
    stale: false,
    problem,
  }
}

export class Ledger {
  readonly #options: LedgerOptions
  readonly #store: LedgerStore
  readonly #pricing: Pricing
  readonly #insightByteLimit: number
  readonly #turnRuntimes: ReadonlySet<string>
  readonly #deskTurnRuntimes: ReadonlySet<string>
  #progress: ScanProgress = IDLE
  /**
   * How far back a running scan has read every transcript, newest first:
   * every file this pass found that was touched after this moment is
   * counted, and the remote sources have answered. A file is only ever
   * appended to, so nothing in a file last touched before a window began
   * can fall inside it, and that window's figures are final before the
   * scan ends (`LedgerReport.windowRead`). Null until the remote sources
   * have settled, and outside a scan.
   */
  #readThrough: number | null = null
  #scanning: Promise<void> | null = null
  #warmed: Promise<void> | null = null
  readonly #insightCache: InsightCache
  #insightRead: Promise<unknown> = Promise.resolve()

  constructor(options: LedgerOptions) {
    this.#options = options
    this.#insightCache = new InsightCache(options.stateDir, options.insightCacheLimit)
    this.#insightByteLimit = options.insightByteLimit ?? INSIGHT_BYTE_LIMIT
    // The live set itself, never a copy: a runtime bound after this ledger
    // was built (`host.ts`'s `bindUsage`, called any time an agent is added)
    // must be turn-known the moment it is added, not only after a restart
    // that rebuilds a fresh copy from what existed at construction time.
    this.#turnRuntimes = options.turnRuntimes ?? new Set()
    this.#deskTurnRuntimes = options.deskTurnRuntimes ?? new Set()
    this.#store = new LedgerStore(options.databasePath ?? join(options.stateDir, 'usage.sqlite'))
    const paths = defaultPricingPaths(options.stateDir)
    this.#pricing =
      options.pricing ??
      new Pricing({
        ...paths,
        ...(options.log ? { log: (message, details) => this.#log(message, details) } : {}),
        ...(options.now ? { now: options.now } : {}),
      })
    // Buckets move if the zone changes, so the zone the history was built in is
    // recorded. Rebucketing is not attempted: it would shift midnight-adjacent
    // turns between days and change totals nobody asked to have changed.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const pinned = this.#store.meta('timezone')
    if (pinned === null) this.#store.setMeta('timezone', zone)
    else if (pinned !== zone) {
      this.#log('usage history was bucketed in another timezone; days may straddle', {
        pinned,
        current: zone,
      })
    }
  }

  close(): void {
    this.#insightCache.close()
    this.#store.close()
  }

  /** Store one balance reading without exposing the ledger's SQLite store. */
  recordBalance(runtime: RuntimeId, account: string, at: number, remaining: number, unit: string, pruneAt: number): void {
    this.#store.recordBalance(runtime, account, at, remaining, unit, pruneAt)
  }

  /** Read recent balance readings for one account, oldest first. */
  balanceHistory(runtime: RuntimeId, account: string, since: number): ReturnType<LedgerStore['balanceHistory']> {
    return this.#store.balanceHistory(runtime, account, since)
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now()
  }

  #log(message: string, details?: Record<string, unknown>): void {
    this.#options.log?.(message, safeLedgerDiagnostic(message, details))
  }

  get progress(): ScanProgress {
    return this.#progress
  }

  /**
   * Read the already-scanned ledger without changing it. Aggregated historical
   * rows deliberately retain no guessed session or turn identity; callers must
   * leave those amounts unattributed rather than manufacture a join.
   */
  async readInsight(query: InsightQuery, options: { readonly refresh?: boolean; readonly signal?: AbortSignal } = {}): Promise<UsageDetail> {
    return (await this.readInsights([query], options))[0]!
  }

  /**
   * Several roots' recorded usage, in order. Reading the usage sources is the
   * cost of a read whatever its root, so roots over the same range and
   * runtime share one pass: on a desk where every Team has a clone of its
   * own, one pass per root was one pass over every source per Team (#1567).
   *
   * A shared pass carries the source-data budget of every read it
   * replaces, `INSIGHT_BYTE_LIMIT` for each query, and spends it once. So
   * each query reads exactly as it would alone, or further where alone it
   * would have stopped at the budget. A query repeated for the same root
   * counts toward the budget but is answered once. One budget per pass,
   * or per distinct root, left a cold read of a large desk partial: Teams
   * that reuse a clone folder share a root.
   */
  async readInsights(queries: readonly InsightQuery[], options: { readonly refresh?: boolean; readonly signal?: AbortSignal } = {}): Promise<UsageDetail[]> {
    // Every sample's folder is compared with the root: one read resolves each
    // folder once, or a busy desk spends its main thread in realpath (#1567).
    const read = this.#insightRead.then(() => this.#insightCache.withLease(() => withCanonicalPaths(async () => {
      const keyOf = (query: InsightQuery) => `${query.from}\0${query.to}\0${query.runtime ?? ''}`
      const reads = new Map<string, number>()
      const roots = new Map<string, Set<string>>()
      for (const query of queries) {
        const key = keyOf(query)
        reads.set(key, (reads.get(key) ?? 0) + 1)
        const held = roots.get(key) ?? new Set<string>()
        held.add(canonicalPath(query.root)); roots.set(key, held)
      }
      const passes = new Map<string, Promise<InsightPass>>()
      const answered = new Map<string, UsageDetail>()
      const details: UsageDetail[] = []
      for (const query of queries) {
        const key = keyOf(query)
        const root = `${key}\0${canonicalPath(query.root)}`
        const known = answered.get(root)
        if (known) { details.push(known); continue }
        let pass = passes.get(key)
        if (!pass) { pass = this.#insightPass(query, options, this.#insightByteLimit * reads.get(key)!, undefined, roots.get(key)!); passes.set(key, pass) }
        const detail = await this.#readInsight(query, options, await pass)
        answered.set(root, detail)
        details.push(detail)
      }
      return details
    })))
    this.#insightRead = read.catch(() => undefined)
    return read
  }

  /**
   * One root's usage from named sessions only: of the sessions' runtimes, the sources whose path carries one of
   * their ids, and a database kind read whole as it always is. A meter that knows its sessions has no reason to
   * read every transcript the machine touched since they opened, which on a busy machine is more than any budget,
   * and an unread source is a gap that makes the meter's whole reading unknown.
   */
  async readSessions(query: InsightQuery, sessions: readonly { readonly runtime: string; readonly sessionId: string }[], options: { readonly signal?: AbortSignal } = {}): Promise<UsageDetail> {
    const read = this.#insightRead.then(() => this.#insightCache.withLease(() => withCanonicalPaths(async () =>
      this.#readInsight(query, {}, await this.#insightPass(query, options, this.#insightByteLimit, sessions)))))
    this.#insightRead = read.catch(() => undefined)
    return read
  }

  /** Consume an indexed pass while its source generations remain pinned. */
  async withInsightProjects<T>(queries: readonly InsightQuery[], consume: (views: readonly InsightSourceView[]) => T): Promise<T> {
    if (queries.length === 0) return consume([])
    const query = queries[0]!
    if (queries.some((one) => one.from !== query.from || one.to !== query.to || one.runtime !== query.runtime)) throw new Error('Insight project batch ranges must match.')
    const read = this.#insightRead.then(() => this.#insightCache.withLease(() => withCanonicalPaths(async () => {
      const roots = new Set(queries.map((one) => canonicalPath(one.root)))
      const pass = await this.#insightPass(query, {}, this.#insightByteLimit * queries.length, undefined, roots, true)
      const snapshot = this.#insightCache.snapshot(pass.refs)
      if (!snapshot) {
        const views = queries.map((one): InsightSourceView => ({ sources: pass.sources, gaps: pass.gaps, each: (visit) => {
          for (const ref of pass.refs) {
            const samples = this.#insightCache.resolve(ref, (project) => project !== null && canonicalPath(project) === canonicalPath(one.root))
            for (const sample of samples) {
              if (sample.from === null || !(sample.from >= one.from && sample.from < one.to)) continue
              visit(this.price({ ...sample, source: { ...sample.source, checkedAt: this.#now() } }))
            }
          }
        } }))
        return consume(views)
      }
      try {
        // Rates and project-wide unknown facts are captured before the post-read Seat/consult callbacks.
        const rates = new Map<string, ModelRates | null>()
        const price = (sample: UsageSample): UsageSample => {
          if (sample.usd.value !== null || !sample.model) return sample
          if (!rates.has(sample.model)) rates.set(sample.model, this.#pricing.rateObservation(sample.model).rates)
          const rate = rates.get(sample.model)
          if (!rate || [sample.input, sample.output, sample.cacheRead, sample.cacheWrite].some((part) => part.value === null)) return sample
          const value = sample.input.value! * rate.input + sample.output.value! * rate.output + sample.cacheRead.value! * rate.cacheRead + sample.cacheWrite.value! * rate.cacheWrite
          return { ...sample, usd: { value, quality: 'estimate' as const }, moneyBasis: 'listPrice' as const }
        }
        const facts = new Map([...roots].map((root) => [root, { hasUsage: false, unpriced: false }]))
        snapshot.each((sample) => {
          if (sample.project === null || sample.from === null || !(sample.from >= query.from && sample.from < query.to)) return
          const held = facts.get(canonicalPath(sample.project))
          if (!held) return
          held.hasUsage = true
          if (price(sample).usd.value === null) held.unpriced = true
        })
        // A Goal batch reports the validation time consistently for every source it selects.
        const verifiedAt = this.#now()
        const projects = snapshot.projects()
        const views = queries.map((one): InsightSourceView => {
          const root = canonicalPath(one.root); const aliases = projects.filter((project) => canonicalPath(project) === root)
          const convert = (sample: UsageSample): UsageSample => price({ ...sample, source: { ...sample.source, checkedAt: verifiedAt } })
          return { sources: pass.sources, gaps: pass.gaps, facts: facts.get(root)!,
            each: (visit) => snapshot.each((sample) => {
              if (sample.project !== null && canonicalPath(sample.project) === root && sample.from !== null && sample.from >= one.from && sample.from < one.to) visit(convert(sample))
            }),
            select: (sessions, visit) => snapshot.select(aliases, sessions, (sample, source, ordinal) => {
              if (sample.from !== null && sample.from >= one.from && sample.from < one.to) visit(convert(sample), source, ordinal)
            }),
          }
        })
        return await consume(views)
      } finally { snapshot.close() }
    })))
    this.#insightRead = read.catch(() => undefined)
    return read
  }

  async withInsightSources<T>(query: InsightQuery, multiplicity: number, consume: (view: InsightSourceView) => T): Promise<T> {
    return this.withInsightProjects(Array.from({ length: multiplicity }, () => query), (views) => consume(views[0]!))
  }

  /** Every usage source over a query's range and runtime, read once for every root that shares them, within `budget` bytes. */
  async #insightPass(query: InsightQuery, options: { readonly signal?: AbortSignal }, budget: number,
    sessions?: readonly { readonly runtime: string; readonly sessionId: string }[], roots: ReadonlySet<string> = new Set([canonicalPath(query.root)]), references = false): Promise<InsightPass> {
    if (!Number.isFinite(query.from) || !Number.isFinite(query.to) || query.from >= query.to) {
      throw new Error('Choose a valid Insight time range.')
    }
    if (query.to - query.from > 90 * DAY) throw new Error('Insight reads at most 90 days at once.')
    if (options.signal?.aborted) throw new DOMException('Insight read cancelled.', 'AbortError')
    /* Insight caches source records at their native granularity.
       The SQLite ledger remains the fast aggregate dashboard, but has already
       discarded the call identity needed for conservative historical joins. */
    await this.warm()
    const detailSamples: UsageSample[] = []
    const refs: InsightReference[] = []
    const detailSources: InsightSource[] = []
    const gaps: string[] = []
    let bytes = 0
    let targets: ScanTarget[] = []
    // A session id too short to be one would match the path of every source.
    const named = sessions?.filter((session) => session.sessionId.length >= 8)
    const corpora = (query.runtime === undefined
      ? this.#options.corpora
      : this.#options.corpora.filter((corpus) => corpus.runtime === query.runtime))
      .filter((corpus) => !named || named.some((session) => session.runtime === corpus.runtime))
    for (const corpus of corpora) {
      try {
        targets.push(...await listTargets([corpus], {
          unreadable: () => {
            // The source itself must say which runtime was unavailable, but
            // never expose the agent-owned corpus path or account details.
            detailSources.push(failedCorpusSource(corpus, this.#now(), 'Recorded usage source could not be discovered.'))
            gaps.push('A recorded usage source could not be discovered.')
          },
        }))
      }
      catch {
        // Discovery implementations can still fail outside their per-folder
        // callback. Preserve only the corpus identity and fixed public text;
        // their errors can include agent-owned paths or database details.
        detailSources.push(failedCorpusSource(corpus, this.#now(), 'Recorded usage source could not be discovered.'))
        gaps.push('Recorded usage source could not be discovered.')
      }
    }
    if (named) targets = targets.filter((target) => wholeFile(target.kind) || named.some((session) => session.runtime === target.runtime && target.path.includes(session.sessionId)))
    if (targets.length > 10_000) {
      gaps.push('Insight stopped before more than 10,000 source files. Choose a narrower range.')
      targets = targets.slice(0, 10_000)
    }
    for (const target of targets) {
      if (options.signal?.aborted) throw new DOMException('Insight read cancelled.', 'AbortError')
      // `bytes` is what scanners actually read, never a target's size at
      // discovery: a source rewritten or appended to after `listTargets` ran
      // can be larger now than that stale figure says, and trusting it here
      // would let such a source spend past what this read promises overall.
      if (target.mtime < query.from) continue
      try {
        if (references) {
          const result = await this.#insightCache.reference(target, budget - bytes, options.signal)
          bytes += result.bytesRead
          if (result.ref) refs.push(result.ref)
          if (result.limited && !gaps.includes(INSIGHT_BYTE_LIMIT_MESSAGE)) gaps.push(INSIGHT_BYTE_LIMIT_MESSAGE)
          continue
        }
        const result = await this.#insightCache.read(target, budget - bytes, options.signal, (project) => project !== null && roots.has(canonicalPath(project)))
        // Source byte usage counts bytes actually read, including rejected lines.
        bytes += result.bytesRead
        for (const sample of result.samples) {
          detailSamples.push({ ...sample, source: { ...sample.source, checkedAt: this.#now() } })
        }
        if (result.limited && !gaps.includes(INSIGHT_BYTE_LIMIT_MESSAGE)) gaps.push(INSIGHT_BYTE_LIMIT_MESSAGE)
      } catch (error) {
        if ((error as { name?: string }).name === 'AbortError' || error instanceof InsightCacheUnavailableError) throw error
        if (error instanceof InsightBudgetExceededError) { gaps.push(INSIGHT_BYTE_LIMIT_MESSAGE); break }
        // Read whole and then refused because it changed: what was read still counts.
        if (error instanceof InsightSourceChangedError) bytes += error.bytesRead
        detailSources.push(failedCorpusSource(target, this.#now(), 'Recorded usage source could not be read.'))
        // Database and filesystem errors often echo agent-owned paths. The
        // source carries the opaque identity; the rendered gap says only what
        // Insight can safely promise.
        gaps.push('A recorded usage source could not be read.')
      }
    }
    return { samples: detailSamples, refs, sources: detailSources, gaps, byProject: null }
  }

  /** The samples a pass holds for one root, filed by folder once per pass rather than compared per root. */
  #ofRoot(pass: InsightPass, root: string): readonly UsageSample[] {
    if (!pass.byProject) {
      pass.byProject = new Map()
      for (const sample of pass.samples) {
        if (sample.project === null) continue
        const project = canonicalPath(sample.project)
        const held = pass.byProject.get(project)
        if (held) held.push(sample); else pass.byProject.set(project, [sample])
      }
    }
    return pass.byProject.get(canonicalPath(root)) ?? []
  }

  /**
   * A sample with no dollar figure, priced at its model's list rates when
   * every token count is known — an estimate, marked `listPrice`. Anything
   * else comes back as it was.
   */
  price(sample: UsageSample): UsageSample {
    if (sample.usd.value !== null || !sample.model) return sample
    const rates = this.#pricing.rateObservation(sample.model).rates
    if (!rates) return sample
    const parts = [sample.input, sample.output, sample.cacheRead, sample.cacheWrite]
    if (parts.some((part) => part.value === null)) return sample
    const value = sample.input.value! * rates.input + sample.output.value! * rates.output + sample.cacheRead.value! * rates.cacheRead + sample.cacheWrite.value! * rates.cacheWrite
    return { ...sample, usd: { value, quality: 'estimate' as const }, moneyBasis: 'listPrice' as const }
  }

  async #readInsight(query: InsightQuery, options: { readonly refresh?: boolean }, pass: InsightPass): Promise<UsageDetail> {
    const { sources: detailSources, gaps } = pass
    const selected = this.#ofRoot(pass, query.root).filter((sample) => sample.from !== null && sample.from >= query.from && sample.from < query.to)
    const priced = selected.map((sample) => this.price(sample))
    const readSources = [...new Map([
      ...detailSources,
      ...priced.map((sample) => sample.source),
    ].map((source) => [source.id, source])).values()]
    return {
      samples: priced, sources: readSources, gaps: [...gaps, ...(priced.some((sample) => sample.usd.value === null) ? ['Some recorded usage has no known USD rate.'] : [])],
      complete: priced.length > 0 && gaps.length === 0 && priced.every((sample) => sample.usd.value !== null),
    }
    /* c8 ignore next -- retained below as the aggregate implementation's
       reference for migrations; normal Insight reads return from source rows. */
    if (options.refresh) await this.scan()
    const checkedAt = this.#now()
    const rows = this.#store.since(startOfDay(query.from)).filter((row) => row.day < query.to && sameCanonicalPath(row.project, query.root))
    const sources = new Map<string, InsightSource>()
    const samples: UsageSample[] = rows.map((row, index) => {
      const sourceId = `ledger:${index}:${row.runtime}:${row.day}`
      const source: InsightSource = {
        id: sourceId,
        runtime: row.runtime,
        kind: 'corpus',
        label: 'Recorded agent usage',
        observedAt: row.day,
        checkedAt,
        stale: false,
        problem: null,
      }
      sources.set(sourceId, source)
      const tokens = row.input + row.output + row.cacheRead + row.cacheWrite
      const observed = this.#pricing.rateObservation(row.model)
      const vendor = typeof row.vendorCost === 'number'
      const priced = vendor
        ? { value: row.vendorCost!, quality: 'exact' as const }
        : observed.rates === null
          ? { value: null, quality: 'unknown' as const }
          : { value: row.input * observed.rates.input + row.output * observed.rates.output + row.cacheRead * observed.rates.cacheRead + row.cacheWrite * observed.rates.cacheWrite, quality: 'estimate' as const }
      return {
        key: `aggregate:${row.file}:${row.day}:${row.runtime}:${row.model}:${row.project}`,
        source,
        runtime: row.runtime,
        sessionId: null,
        turnId: null,
        requestId: null,
        project: row.project || null,
        model: row.model || null,
        from: row.day,
        to: row.day + DAY,
        scope: 'session',
        includesChildren: null,
        input: { value: row.input, quality: 'exact' },
        output: { value: row.output, quality: 'exact' },
        cacheRead: { value: row.cacheRead, quality: 'exact' },
        cacheWrite: { value: row.cacheWrite, quality: 'exact' },
        usd: priced,
        moneyBasis: vendor ? 'vendorMetered' : observed.rates ? 'listPrice' : 'unknown',
      }
    })
    return {
      samples,
      sources: [...sources.values()],
      gaps: samples.some((sample) => sample.usd.value === null) ? ['Some recorded usage has no known USD rate.'] : [],
      complete: samples.length > 0 && samples.every((sample) => sample.usd.value !== null),
    }
  }

  /** Prices as this machine last knew them, for a choice between models. Fetches nothing. */
  async knownRates(): Promise<(model: string) => ModelRates | null> {
    await (this.#warmed ?? this.#pricing.recall())
    return (model) => this.#pricing.rateFor(model)
  }

  /** Prices load once, lazily: nothing is fetched for a screen nobody opened. */
  async warm(): Promise<void> {
    this.#warmed ??= this.#pricing.warm().catch(() => undefined)
    return this.#warmed
  }

  /**
   * Folds in everything written since the last pass.
   *
   * Concurrent callers join the running scan rather than starting a second one.
   */
  async scan(options: { full?: boolean } = {}): Promise<ScanProgress> {
    if (this.#scanning) {
      await this.#scanning
      return this.#progress
    }
    this.#scanning = this.#doScan(options.full === true).finally(() => {
      this.#scanning = null
    })
    await this.#scanning
    return this.#progress
  }

  /** Starts a scan without waiting for it; progress arrives through `onProgress`. */
  begin(options: { full?: boolean } = {}): ScanProgress {
    if (!this.#scanning) void this.scan(options).catch(() => undefined)
    return this.#progress
  }

  /**
   * Every configured remote source, each at most once an hour and each
   * resuming from the day after its last successful sync (minus one day,
   * for events Cursor files a little after the fact). A source that fails —
   * signed out, a short read, the page cap, an envelope it cannot make sense
   * of — is left exactly as it was; nothing here ever publishes a partial
   * window as if it were complete.
   */
  /**
   * Days each remote source answered for in this scan's sync, per runtime, one
   * set per source. A runtime is vouched for only on the days every one of its
   * sources answered for in this pass (Cursor has both an account-wide usage
   * API and the desk's own transcripts): one source reading fine says nothing
   * about another that was signed out, failed or waited out its throttle.
   */
  #remoteCovered = new Map<string, Set<number>[]>()

  async #syncRemote(): Promise<void> {
    for (const source of this.#options.remoteSources ?? []) {
      const answered = (days: Set<number>): void => {
        if (source.accounting === false) return // turns only: no tokens or cost were read
        const runtime = String(source.runtime)
        const sets = this.#remoteCovered.get(runtime) ?? []
        sets.push(days)
        this.#remoteCovered.set(runtime, sets)
      }
      let file: string | null
      try {
        file = await source.resolveFile()
      } catch {
        file = null
      }
      if (file === null) continue // signed out, or its credential could not be read

      const now = this.#now()
      const syncedKey = `remote:${file}:syncedAt`
      const lastSyncedAt = Number(this.#store.meta(syncedKey) ?? '')
      if (source.syncEveryScan !== true && Number.isFinite(lastSyncedAt) && now - lastSyncedAt < HOUR) continue

      const dayKey = `remote:${file}:day`
      const lastDay = Number(this.#store.meta(dayKey) ?? '')
      const to = stepDay(startOfDay(now), 1) // tomorrow's local midnight: today is included, in progress or not
      // A local source can revise yesterday (an overnight turn may finish
      // after today's first scan), so each successful scan must replace the
      // whole recent window. Network sources keep their advancing cursor.
      const from = source.syncEveryScan === true || !Number.isFinite(lastDay) || lastDay <= 0
        ? stepDay(startOfDay(now), -REMOTE_INITIAL_DAYS)
        : stepDay(lastDay, -1)

      try {
        const result = await source.sync({ from, to }, file)
        if (!result) {
          this.#log('a remote usage source could not be read; its rows stand as they were', { source: source.runtime })
          continue
        }
        if (result.missing) {
          if (lastSyncedAt > 0) this.#log('a transcript runtime directory disappeared; its rows stand as they were', { source: source.runtime })
          continue
        }
        this.#store.replaceWindow(file, from, to, result.rows)
        // The source answered for the whole window (#1580); its runtime is vouched for only where all its sources did.
        const covered = new Set<number>()
        for (let day = from; day < to; day = stepDay(day, 1)) covered.add(day)
        answered(covered)
        this.#store.setMeta(dayKey, String(to))
        this.#store.setMeta(syncedKey, String(now))
      } catch (error) {
        this.#log('a remote usage source failed', { source: source.runtime, error })
      }
    }
  }

  /**
   * The coverage calendar (#1580): each runtime this pass read completely has
   * its last `SCAN_VOUCHES_DAYS` local dates recorded as scanned, rows or
   * none. Only a runtime whose every source dates each call is recorded: a
   * session-total source files a whole session on its last day, so an empty
   * day there does not prove nothing happened on it. A runtime with no
   * records on disk at all is recorded whatever its kind: nothing to read
   * means nothing happened there.
   */
  #recordScannedDays(incomplete: ReadonlySet<string>, found: ReadonlySet<string>): void {
    const kinds = new Map<string, boolean>()
    for (const corpus of this.#options.corpora) {
      kinds.set(corpus.runtime, (kinds.get(corpus.runtime) ?? true) && HOUR_CAPABLE_KINDS.has(corpus.kind))
    }
    const today = startOfDay(this.#now())
    const days = Array.from({ length: SCAN_VOUCHES_DAYS + 1 }, (_, back) => stepDay(today, -back))
    for (const [runtime, dated] of kinds) {
      if (incomplete.has(runtime) || (!dated && found.has(runtime))) continue
      try {
        this.#store.markScanned(runtime, days)
      } catch (error) {
        this.#log('the scanned days could not be recorded; rowless days stay unknown', { runtime, error })
      }
    }
    // A runtime's remote days are vouched for only where every one of its sources answered in this pass;
    // a source that did not (signed out, failed, throttled) leaves the runtime's days as they were.
    const sourcesOf = new Map<string, number>()
    for (const source of this.#options.remoteSources ?? []) {
      if (source.accounting === false) continue
      sourcesOf.set(String(source.runtime), (sourcesOf.get(String(source.runtime)) ?? 0) + 1)
    }
    for (const [runtime, sets] of this.#remoteCovered) {
      if (incomplete.has(runtime) || sets.length < (sourcesOf.get(runtime) ?? 0)) continue
      const covered = [...sets[0]!].filter(day => sets.every(set => set.has(day)))
      if (covered.length === 0) continue
      try {
        this.#store.markScanned(runtime, covered)
      } catch (error) {
        this.#log('the scanned days could not be recorded; rowless days stay unknown', { runtime, error })
      }
    }
    this.#remoteCovered = new Map()
  }

  /**
   * The rowless dates in a window that every runtime in scope scanned: every
   * configured runtime, local or remote, and any other with rows in the window or a scanned
   * date of its own, all of which must vouch for the day — so a runtime this
   * desk could not read never drops out of the question. A runtime that has rows that day speaks
   * for itself; one with none must have scanned it.
   */
  #scannedDays(from: number, rows: ReadonlyMap<number, ReadonlySet<string>>, runtime?: string): number[] {
    let calendar: Map<string, Set<number>>
    try {
      calendar = this.#store.scannedDays(from, runtime)
    } catch {
      return []
    }
    // Every configured runtime must vouch for a day: a remote one records its dates only where all its
    // accounting sources answered, so until then its rowless days stay unknown.
    const scope = new Set<string>([...calendar.keys(), ...this.#options.corpora.map(corpus => corpus.runtime),
      ...(this.#options.remoteSources ?? []).map(source => String(source.runtime))])
    for (const runtimes of rows.values()) for (const one of runtimes) scope.add(one)
    // A runtime read only through turn counts (no corpus, no accounting source) adds no tokens or cost
    // to any day, so it has no say in whether the day's accounting is known.
    const accounted = new Set<string>([...this.#options.corpora.map(corpus => corpus.runtime),
      ...(this.#options.remoteSources ?? []).filter(source => source.accounting !== false).map(source => String(source.runtime))])
    for (const source of this.#options.remoteSources ?? []) {
      if (source.accounting === false && !accounted.has(String(source.runtime))) scope.delete(String(source.runtime))
    }
    if (runtime !== undefined) { scope.clear(); scope.add(runtime) }
    const candidates = new Set<number>()
    for (const days of calendar.values()) for (const day of days) candidates.add(day)
    return [...candidates].filter(day => [...scope].every(one => rows.get(day)?.has(one) || calendar.get(one)?.has(day)))
      .sort((a, b) => a - b)
  }

  async #doScan(full: boolean): Promise<void> {
    const startedAt = this.#now()
    try {
      await this.#scanAll(full, startedAt)
    } finally {
      this.#readThrough = null
      // Whatever ends this scan ends its running state: a throw after the
      // first report would otherwise leave every window reading transcripts.
      if (this.#progress.running) {
        this.#report({ ...this.#progress, running: false, finishedAt: this.#now(), error: 'Recorded usage could not be read.' })
      }
    }
  }

  async #scanAll(full: boolean, startedAt: number): Promise<void> {
    // Kicked off alongside the local scan, never awaited before it starts: a
    // cold 90-day Cursor sync (up to 200 pages x 15s) would otherwise delay
    // every local corpus's own progress for a source that isn't even the one
    // most scans are waiting on. The hourly throttle inside `#syncRemote`
    // still applies; only its own timing decides whether it does anything.
    // Running from the moment it is asked for, not from when discovery ends:
    // the first `usage/ledger` starts this scan and answers at once, and a
    // window told nothing would draw the empty store as "0 tokens" instead of
    // a read in progress.
    this.#report({ ...IDLE, running: true, startedAt })
    this.#readThrough = null
    this.#remoteCovered = new Map()
    let remoteSettled = false
    const remoteSync = this.#syncRemote().finally(() => { remoteSettled = true })
    let targets: ScanTarget[] = []
    let discoveryFailures = 0
    // Runtimes some of whose records this pass could not list or read: none of their days is said to be scanned.
    const incomplete = new Set<string>()
    try {
      for (const corpus of this.#options.corpora) {
        targets.push(...await listTargets([corpus], {
          // A walk cut short at its file limit read only part of the history: no day of it is said to be scanned.
          truncated: () => incomplete.add(corpus.runtime),
          unreadable: (_folder, error) => {
            incomplete.add(corpus.runtime)
            discoveryFailures += 1
            this.#log('a folder of transcripts could not be read, so the usage in it was not counted', {
              kind: corpus.kind,
              failures: discoveryFailures,
              error,
            })
          },
        }))
      }
    } catch (error) {
      await remoteSync
      this.#report({
        ...IDLE,
        startedAt,
        finishedAt: this.#now(),
        error: 'Recorded usage source discovery failed.',
      })
      return
    }

    // Newest first. A first scan of a long history reads tens of gigabytes,
    // and in the order the folders list it the oldest sessions came first:
    // the Dashboard's last thirty days waited behind last year. Read by
    // recency, the window people look at is counted within seconds and the
    // rest of the history fills in behind it.
    const needsRead = (target: ScanTarget, cursor: FileCursor | null): boolean =>
      cursor === null || target.size !== cursor.size || target.mtime !== cursor.mtime || !corpusCursorCurrent(target.kind, cursor.tail)
    const pending = targets.filter((target) => full || needsRead(target, this.#store.cursor(target.path))).sort((a, b) => b.mtime - a.mtime)
    const bytesTotal = pending.reduce((sum, target) => sum + target.size, 0)
    this.#report({
      running: true,
      filesDone: 0,
      filesTotal: pending.length,
      bytesDone: 0,
      bytesTotal,
      startedAt,
      finishedAt: null,
      error: null,
    })

    let filesDone = 0
    let bytesDone = 0
    let readFailures = 0
    const present = new Set(targets.map((target) => target.path))
    const owners: EventOwners = { ownerOf: (runtime, event) => this.#store.ownerOf(runtime, event) }
    // The newest transcript this pass could not read: a window it could hold
    // rows for is never said to be whole (`#readThrough`).
    let unreadFrom = Number.NEGATIVE_INFINITY
    let reportedAt = Date.now()
    for (const target of pending) {
      try {
        const cursor = this.#store.cursor(target.path)
        const prefix = cursorCallPrefix(target.kind)
        const legacyEvents = new Map<string, string[]>()
        const legacyOwners = new Map<string, string>()
        if (prefix !== null) {
          for (const { path, ids } of this.#store.legacyCandidates(target.path, target.runtime, present)) {
            const events = ids.map((id) => prefix + id)
            legacyEvents.set(path, events)
            for (const event of events) {
              if (!legacyOwners.has(event)) legacyOwners.set(event, path)
            }
          }
        }
        const readOwners: EventOwners = legacyOwners.size === 0 ? owners : {
          ownerOf: (runtime, event) => owners.ownerOf(runtime, event) ?? legacyOwners.get(event) ?? null,
        }
        // A changed backup can acquire a missing call, so reconsider its
        // entire inventory while a legacy transcript is still a candidate.
        const restart = full || legacyOwners.size > 0 || cursor === null || target.size < cursor.offset || wholeFile(target.kind)
        const from = restart ? 0 : cursor.offset
        const tail = restart ? [] : cursor.tail
        // A read from the start replaces whatever the file held, a file with
        // no cursor included: a ledger migrated to event identities keeps the
        // rows of every file it is about to read again.
        const result = await scanFile(target, from, tail, undefined, readOwners)
        // Another file that is gone, every event of which this one holds, was
        // an earlier copy of it (a home folder renamed, a history moved): this
        // file is read again counting those events itself, and the gone
        // file's rows go in the same commit, so the copy that is still here
        // is the one that counts — at its newest figures, for a database
        // whose sessions kept growing after the move.
        const candidates = new Map(legacyEvents)
        const seen = legacyEvents.size > 0 ? new Set(result.events) : null
        for (const [path, ids] of result.elsewhere ?? []) {
          if (seen) for (const id of ids) seen.add(id)
          if (!present.has(path) && !legacyEvents.has(path) && ids.size === this.#store.eventCount(path)) {
            candidates.set(path, [...ids])
          }
        }
        for (const [path, ids] of legacyEvents) {
          if (ids.some((id) => !seen?.has(id))) candidates.delete(path)
        }
        const superseded = [...candidates].filter(([path, ids]) =>
          ids.filter(isCallEvent).length === this.#store.requestCount(path))
        if (superseded.length === 0) {
          this.#commit(target, result, from === 0, [])
        } else {
          const gone = new Set(superseded.map(([path]) => path))
          const again = await scanFile(target, 0, [], undefined, {
            ownerOf: (runtime, event) => {
              const owner = readOwners.ownerOf(runtime, event)
              return owner !== null && gone.has(owner) ? null : owner
            },
          })
          // A call another file still holds (a fork read first, a longer older copy) stays counted there, not here.
          const counted = new Set(again.events)
          for (const [path, ids] of again.elsewhere ?? []) if (!gone.has(path)) for (const id of ids) counted.add(id)
          if (superseded.some(([, ids]) => ids.some((id) => !counted.has(id)))) {
            throw new Error('The usage source changed while counting its restored events.')
          }
          this.#commit(target, again, true, [...gone])
        }
      } catch (error) {
        readFailures += 1
        incomplete.add(target.runtime)
        unreadFrom = Math.max(unreadFrom, target.mtime)
        this.#log('a transcript could not be read', {
          kind: target.kind,
          failures: readFailures,
          error,
        })
      }
      filesDone += 1
      bytesDone += target.size
      if (remoteSettled) this.#readThrough = Math.max(pending[filesDone]?.mtime ?? Number.NEGATIVE_INFINITY, unreadFrom)
      // Reporting every file is noisy on a first run of three hundred; every
      // twentieth, and always the last, keeps a progress bar honest and cheap.
      // A second without a report is also one: a single transcript can be
      // gigabytes, and twenty of those said nothing for minutes. The first
      // files are each reported: newest first means the largest, liveliest
      // transcripts lead, and a count held at 0 while they were read looked
      // like a read that had stalled.
      const at = Date.now()
      if (filesDone <= REPORT_EACH_FIRST || filesDone % 20 === 0 || filesDone === pending.length || at - reportedAt >= PROGRESS_EVERY_MS) {
        reportedAt = at
        this.#report({
          running: true,
          filesDone,
          filesTotal: pending.length,
          bytesDone,
          bytesTotal,
          startedAt,
          finishedAt: null,
          error: null,
        })
      }
    }

    await remoteSync
    this.#readThrough = null
    this.#store.setMeta('scannedAt', String(this.#now()))
    // A scan just reached its own end, having read every pending target this
    // pass found (a fresh cursor for every file the migration's reset left
    // without one, among them) -- from here on, a turn-capable runtime's
    // count is trustworthy. See `LedgerStore.turnsReady`.
    this.#store.markTurnsReady()
    if (readFailures === 0 && discoveryFailures === 0) this.#store.markHoursReady()
    this.#recordScannedDays(incomplete, new Set(targets.map(target => target.runtime)))
    this.#report({
      running: false,
      filesDone,
      filesTotal: pending.length,
      bytesDone,
      bytesTotal,
      startedAt,
      finishedAt: this.#now(),
      error: null,
    })
  }

  #commit(target: ScanTarget, result: ScanResult, replace: boolean, superseded: readonly string[]): void {
    this.#store.commit(
      { path: target.path, size: target.size, mtime: target.mtime, offset: result.offset, tail: result.tail },
      result.rows,
      this.#now(),
      replace,
      result.hours,
      result.events ? { runtime: target.runtime, events: result.events } : undefined,
      superseded,
    )
  }

  #report(progress: ScanProgress): void {
    this.#progress = progress
    this.#options.onProgress?.(progress)
  }

  /**
   * `sum` when every runtime in `runtimes` is one this ledger was told has a
   * real turn count (`#turnRuntimes`); `undefined` otherwise — never a
   * partial number passed off as a whole one. `runtimes` empty (no row
   * contributed at all) is also undefined: there is nothing to know.
   */
  /**
   * Whether one runtime's turn count can be trusted at all: it has to be a
   * runtime this ledger was told has a real turn boundary, and the store
   * itself has to be past the gap a fresh `turns` column leaves — see
   * `LedgerStore.turnsReady`. A runtime that is turn-capable but asked for
   * before the first post-migration scan finishes is exactly as unknown as
   * one never configured at all, never a stale, too-low real count.
   */
  #turnKnown(runtime: string): boolean {
    return this.#turnRuntimes.has(runtime) && this.#store.turnsReady()
  }

  #turnsIfKnown(runtimes: ReadonlySet<string>, sum: number): number | undefined {
    if (runtimes.size === 0) return undefined
    for (const runtime of runtimes) {
      if (!this.#turnKnown(runtime)) return undefined
    }
    return sum
  }

  /**
   * How many turns one runtime ran since `sinceMs` — `null` when this ledger
   * was never told it has a real turn count at all (`LedgerOptions.turnRuntimes`),
   * or when the store has not finished a scan since the `turns` column was
   * added (`LedgerStore.turnsReady`) — both of which `UsageService` reads as
   * "unknown", never as zero. `since` is always local midnight of `sinceMs`,
   * the same rounding `#store.since` itself applies, so a caller cannot read
   * a window that starts earlier than what was actually counted.
   *
   * `source` says where the count came from: `'agent'` for a runtime whose
   * own transcript is the turn boundary (Codex, Claude Code, Gemini CLI,
   * Qwen Code — covering standalone use exactly as well as desk use),
   * `'desk'` for one that has no scanner of its own and is counted only from
   * what this desk itself recorded (Cursor, and any unrecognised ACP agent,
   * `ledger/desk-turns.ts`). The distinction matters because a desk-sourced
   * runtime's turns are desk-only while everything else a meter might report
   * about it is account-wide — see the owner's decision, "Turns",
   * `docs/usage-dashboard.md`.
   */
  turnsFor(runtime: RuntimeId, sinceMs: number): { readonly count: number; readonly since: number; readonly source: 'agent' | 'desk' } | null {
    if (!this.#turnKnown(runtime)) return null
    const since = startOfDay(sinceMs)
    const rows = this.#store.since(since, runtime)
    const count = rows.reduce((sum, row) => sum + (row.turns ?? 0), 0)
    return { count, since, source: this.#deskTurnRuntimes.has(runtime) ? 'desk' : 'agent' }
  }

  /** How many ledger requests (priced or not) one runtime logged since `sinceMs` — the same window `turnsFor` counted, for a per-turn rate. */
  requestsFor(runtime: RuntimeId, sinceMs: number): number {
    const rows = this.#store.since(startOfDay(sinceMs), runtime)
    return rows.reduce((sum, row) => sum + row.requests, 0)
  }

  /**
   * How much this runtime's ledger rows are worth since `sinceMs` — vendor
   * cost where a row carries one, list price otherwise, the same split
   * `#price` always applies — over exactly the window `requestsFor` and
   * `turnsFor` count, never `spendFor`'s own day-rounded window, which can
   * cover a different number of days for the same `sinceMs` (#1047 review).
   */
  valueFor(runtime: RuntimeId, sinceMs: number): number {
    const rows = this.#store.since(startOfDay(sinceMs), runtime)
    return rows.reduce((sum, row) => sum + this.#price(row).cost, 0)
  }

  #price(row: UsageRow): Priced {
    const tokens = row.input + row.output + row.cacheRead + row.cacheWrite
    // What the agent billed is what it cost, a free model's zero included.
    if (typeof row.vendorCost === 'number') {
      return { cost: row.vendorCost, tokens, priced: row.requests, unpriced: 0, vendor: row.requests }
    }
    // Nothing to price is not $0: a row with no tokens at all (Cursor's own
    // non-token completions, kept only for their request count) would
    // otherwise cost `0 x rates` on any catalogued model and be counted as
    // priced. Leave it unpriced instead.
    if (tokens === 0) return { cost: 0, tokens, priced: 0, unpriced: row.requests, vendor: 0 }
    const rates: ModelRates | null = this.#pricing.rateFor(row.model)
    if (!rates) return { cost: 0, tokens, priced: 0, unpriced: row.requests, vendor: 0 }
    const cost =
      row.input * rates.input +
      row.output * rates.output +
      row.cacheRead * rates.cacheRead +
      row.cacheWrite * rates.cacheWrite
    return { cost, tokens, priced: row.requests, unpriced: 0, vendor: 0 }
  }

  /** The money half of one agent's card. */
  spendFor(runtime: RuntimeId, days = 30): SpendSummary | null {
    const from = startOfDay(this.#now() - (days - 1) * DAY)
    const rows = this.#store.since(from, runtime)
    if (rows.length === 0) return null
    const today = startOfDay(this.#now())

    let windowCost = 0
    let windowTokens = 0
    let todayCost = 0
    let todayTokens = 0
    let priced = 0
    let unpriced = 0
    let vendor = 0
    const byDay = new Map<number, { cost: number; tokens: number }>()
    for (const row of rows) {
      const cost = this.#price(row)
      windowCost += cost.cost
      windowTokens += cost.tokens
      priced += cost.priced
      unpriced += cost.unpriced
      vendor += cost.vendor
      if (row.day === today) {
        todayCost += cost.cost
        todayTokens += cost.tokens
      }
      const bucket = byDay.get(row.day) ?? { cost: 0, tokens: 0 }
      byDay.set(row.day, { cost: bucket.cost + cost.cost, tokens: bucket.tokens + cost.tokens })
    }

    const anyPriced = priced > 0
    return {
      currency: 'USD',
      todayCost: anyPriced ? todayCost : null,
      windowCost: anyPriced ? windowCost : null,
      windowDays: days,
      todayTokens,
      windowTokens,
      provenance: provenanceOf(priced, vendor),
      coverage: {
        priced,
        unpriced,
        unmetered: 0,
        estimated: 0,
        daysCovered: this.#store.daysCovered(from, runtime),
        coveredDays: [...byDay.keys()].sort((a, b) => a - b),
        scannedDays: this.#scannedDays(from, new Map([...byDay.keys()].map(day => [day, new Set([String(runtime)])])), runtime),
        daysRequested: days,
        earliestDay: this.#store.earliestDay(runtime),
        turnsKnownFor: this.#turnKnown(runtime) ? [runtimeId(runtime)] : [],
      },
      daily: [...byDay.entries()]
        .sort(([a], [b]) => a - b)
        .map(([day, totals]) => ({ day, cost: anyPriced ? totals.cost : null, tokens: totals.tokens })),
    }
  }

  /** The Spend and *Where it went* bands. */
  query(request: LedgerQuery): LedgerReport {
    const days = Math.max(1, Math.min(365, Math.round(request.days)))
    const today = startOfDay(this.#now())
    const from = stepDay(today, 1 - days)
    const to = stepDay(today, 1)
    const rows = this.#store.since(from, request.runtime)

    let totalCost = 0
    let totalTokens = 0
    let priced = 0
    let unpriced = 0
    let vendor = 0
    // The split behind `totalTokens`, summed alongside it — never a second
    // pass over `rows`, and never a number that could disagree with the total
    // it is part of.
    const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 0, turns: 0 }
    // Every runtime any row in this window belongs to, so `totals.turns` can
    // be withheld the same way a mixed group's is — a window scanning one
    // turn-known agent and one that is not must not read as a real total.
    const allRuntimes = new Set<string>()
    let hasAccounting = false
    let hasTurnOnlyRows = false
    interface Group {
      label: string
      /** Distinct paths behind one basename, so a collision can be told apart. */
      path: string
      runtimes: Set<string>
      cost: number
      tokens: number
      unpriced: boolean
      input: number
      output: number
      cacheRead: number
      cacheWrite: number
      reasoning: number
      requests: number
      turns: number
      hasAccounting: boolean
      hasTurnOnlyRows: boolean
    }
    const groups = new Map<string, Group>()
    const daily = new Map<string, LedgerDay>()

    for (const row of rows) {
      const cost = this.#price(row)
      // Both the corpus scanners and the desk can record a turn without a
      // usage reading. A recorded request can carry zero tokens and is still known.
      const turnOnly = (row.turns ?? 0) > 0 && row.requests === 0 && cost.tokens === 0 && row.vendorCost == null
      hasAccounting ||= !turnOnly
      hasTurnOnlyRows ||= turnOnly
      totalCost += cost.cost
      totalTokens += cost.tokens
      priced += cost.priced
      unpriced += cost.unpriced
      vendor += cost.vendor
      totals.input += row.input
      totals.output += row.output
      totals.cacheRead += row.cacheRead
      totals.cacheWrite += row.cacheWrite
      totals.reasoning += row.reasoning
      totals.requests += row.requests
      totals.turns += row.turns ?? 0
      allRuntimes.add(row.runtime)

      // A model or a project is one thing however many agents touched it —
      // "what did this project cost" is the question the pivot is named for,
      // and the per-agent split is the pivot beside it.
      const key =
        request.groupBy === 'runtime' ? row.runtime : request.groupBy === 'model' ? row.model : row.project
      const group = groups.get(key) ?? {
        label:
          request.groupBy === 'runtime'
            ? row.runtime
            : request.groupBy === 'model'
              ? row.model
              : projectName(row.project),
        path: row.project,
        runtimes: new Set<string>(),
        cost: 0,
        tokens: 0,
        unpriced: false,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        requests: 0,
        turns: 0,
        hasAccounting: false,
        hasTurnOnlyRows: false,
      }
      group.cost += cost.cost
      group.tokens += cost.tokens
      group.unpriced = group.unpriced || cost.unpriced > 0
      group.runtimes.add(row.runtime)
      group.input += row.input
      group.output += row.output
      group.cacheRead += row.cacheRead
      group.cacheWrite += row.cacheWrite
      group.reasoning += row.reasoning
      group.requests += row.requests
      group.turns += row.turns ?? 0
      group.hasAccounting ||= !turnOnly
      group.hasTurnOnlyRows ||= turnOnly
      groups.set(key, group)

      const dayKey = `${row.day}:${row.runtime}`
      const bucket = daily.get(dayKey)
      const accounting = accountingOf(!turnOnly || (bucket !== undefined && bucket.accounting !== 'unreported'),
        turnOnly || bucket?.accounting !== undefined)
      const dayTurns = (bucket?.turns ?? 0) + (row.turns ?? 0)
      daily.set(dayKey, {
        day: row.day,
        runtime: runtimeId(row.runtime),
        cost: (bucket?.cost ?? 0) + cost.cost,
        tokens: (bucket?.tokens ?? 0) + cost.tokens,
        ...(accounting ? { accounting } : {}),
        ...(accounting !== 'unreported' ? {
          input: (bucket?.input ?? 0) + row.input,
          output: (bucket?.output ?? 0) + row.output,
          cacheRead: (bucket?.cacheRead ?? 0) + row.cacheRead,
          cacheWrite: (bucket?.cacheWrite ?? 0) + row.cacheWrite,
          reasoning: (bucket?.reasoning ?? 0) + row.reasoning,
          requests: (bucket?.requests ?? 0) + row.requests,
        } : {}),
        ...(this.#turnKnown(row.runtime) ? { turns: dayTurns } : {}),
      })
    }

    // Two checkouts can share a basename. Only the colliding ones are
    // lengthened; a row that is already unambiguous keeps the short name.
    if (request.groupBy === 'project') {
      const byName = new Map<string, Set<string>>()
      for (const group of groups.values()) {
        const paths = byName.get(group.label) ?? new Set<string>()
        paths.add(group.path)
        byName.set(group.label, paths)
      }
      for (const [key, group] of groups) {
        if ((byName.get(group.label)?.size ?? 0) > 1) {
          groups.set(key, { ...group, label: projectPath(group.path) })
        }
      }
    }

    const anyPriced = priced > 0
    const coverage: SpendCoverage = {
      priced,
      unpriced,
      unmetered: 0,
      estimated: 0,
      daysCovered: this.#store.daysCovered(from, request.runtime),
      coveredDays: [...new Set([...daily.values()].map(row => row.day))].sort((a, b) => a - b),
      scannedDays: this.#scannedDays(from, rowDays([...daily.values()].filter(day => day.accounting !== 'unreported')), request.runtime),
      daysRequested: days,
      earliestDay: this.#store.earliestDay(request.runtime),
      turnsKnownFor: [...allRuntimes]
        .filter((runtime) => this.#turnKnown(runtime))
        .sort()
        .map((runtime) => runtimeId(runtime)),
      hoursKnownFor: this.#store.hoursReady()
        ? [...new Set(this.#options.corpora.filter((corpus) => HOUR_CAPABLE_KINDS.has(corpus.kind)).map((corpus) => corpus.runtime))]
          .filter((runtime) => request.runtime === undefined || runtime === request.runtime)
          .sort()
          .map((runtime) => runtimeId(runtime))
        : [],
    }
    const hoursKnown = coverage.hoursKnownFor ?? []
    const hourly: LedgerHour[] = hoursKnown.length > 0
      ? this.#store.hourly(from, to, request.runtime).map((bucket) => ({ ...bucket, runtime: runtimeId(bucket.runtime) }))
      : []
    const ordered: LedgerRow[] = [...groups.entries()]
      .map(([key, group]) => {
        const turnsKnown = this.#turnsIfKnown(group.runtimes, group.turns)
        const accounting = accountingOf(group.hasAccounting, group.hasTurnOnlyRows)
        return {
          key,
          label: group.label,
          // Named only when one agent owns the row; a shared project belongs
          // to no single mark, and showing one of them would be a lie.
          runtime:
            request.groupBy === 'runtime'
              ? null
              : group.runtimes.size === 1
                ? runtimeId([...group.runtimes][0] as string)
                : null,
          tokens: group.hasAccounting ? group.tokens : null,
          cost: anyPriced && group.hasAccounting ? group.cost : null,
          hasUnpriced: group.unpriced,
          ...(accounting ? { accounting } : {}),
          ...(group.hasAccounting ? {
            input: group.input,
            output: group.output,
            cacheRead: group.cacheRead,
            cacheWrite: group.cacheWrite,
            reasoning: group.reasoning,
            requests: group.requests,
          } : {}),
          ...(turnsKnown !== undefined ? { turns: turnsKnown } : {}),
        }
      })
      .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0) || (b.tokens ?? 0) - (a.tokens ?? 0))

    const totalTurnsKnown = this.#turnsIfKnown(allRuntimes, totals.turns)
    const accounting = accountingOf(hasAccounting, hasTurnOnlyRows)
    const scannedAt = Number(this.#store.meta('scannedAt') ?? '')
    const windowRead = this.#progress.running && this.#readThrough !== null && this.#readThrough < from
    return {
      days,
      currency: 'USD',
      totalCost: anyPriced ? totalCost : null,
      totalTokens: accounting === 'unreported' ? null : totalTokens,
      ...(accounting ? { accounting } : {}),
      // List price, the agents' own figures, or both. A request that could
      // not be priced either way is a hole in the coverage, not a third kind
      // of source, and the counts below are where that is said.
      provenance: provenanceOf(priced, vendor),
      coverage,
      rows: ordered,
      daily: [...daily.values()].sort((a, b) => a.day - b.day),
      ...(hoursKnown.length > 0 ? { hourly } : {}),
      scannedAt: Number.isFinite(scannedAt) && scannedAt > 0 ? scannedAt : null,
      ...(windowRead ? { windowRead: true } : {}),
      totals: {
        input: totals.input,
        output: totals.output,
        cacheRead: totals.cacheRead,
        cacheWrite: totals.cacheWrite,
        reasoning: totals.reasoning,
        requests: totals.requests,
        ...(totalTurnsKnown !== undefined ? { turns: totalTurnsKnown } : {}),
      },
    }
  }
}

const accountingOf = (reported: boolean, turnOnly: boolean): LedgerAccounting | undefined =>
  turnOnly ? (reported ? 'partial' : 'unreported') : undefined

/** The last path segment is what a person calls a project. */
/** Which runtimes have rows on each date. */
const rowDays = (rows: Iterable<{ readonly day: number; readonly runtime: string }>): Map<number, Set<string>> => {
  const out = new Map<number, Set<string>>()
  for (const row of rows) {
    const runtimes = out.get(row.day) ?? new Set<string>()
    runtimes.add(String(row.runtime))
    out.set(row.day, runtimes)
  }
  return out
}

const projectName = (path: string): string => {
  if (path === '') return 'Unknown project'
  const parts = path.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

/** Enough of the path to tell two same-named projects apart. */
const projectPath = (path: string): string => {
  if (path === '') return 'Unknown project'
  const parts = path.split('/').filter(Boolean)
  return parts.slice(-2).join('/')
}

export { Pricing } from './pricing.js'
export type { RemoteEventsSource } from './remote.js'
export { corpusRoot, defaultCorpora, TURN_CAPABLE_KINDS, type CorpusKind, type CorpusSpec } from './scan.js'
export { LedgerStore } from './store.js'
export { DeskTranscriptTurnsSource, type DeskTranscriptExport, type DeskTranscriptReader } from './desk-turns.js'

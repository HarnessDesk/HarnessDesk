import { createHash } from 'node:crypto'

import { FAILED_CHECK_NAMES_LIMIT, validFailedCheckNames, type ObservedPullCheck, type TriggerAction, type TriggerCheck, type TriggerFact, type TriggerReview, type TriggerSource } from '@harnessdesk/protocol'

import { spawnGh, type GhApiRunner } from '../findings/forge.js'
import { isDeskPost, summonsOf } from '../findings/publication.js'
import { labelName } from './definition.js'
import { checkDisplayName } from './check-names.js'
import { eventKey } from './keys.js'
import { factOf } from './store.js'

/**
 * The forge, read for intake: new pull requests and changed heads, and issue
 * activity, with the person's own `gh` sign-in — never an agent's, and never
 * a poller that spends inference.
 *
 * Everything the forge answers is untrusted. Reads are only fixed
 * `gh api --method GET` endpoints assembled from the repository the arm was
 * bound to and validated integers — and one fixed GraphQL query, the edit
 * history of a comment that asks, by the node id its REST answer named,
 * which reads and never writes; a `Link` header or an address inside a
 * payload is never followed, and pagination is the desk's own page numbers.
 * Every read is bounded — 100 items a page, 10 pages a list, 4 MiB an answer,
 * 30 seconds a source's whole read — and a read that hits a bound is a gap,
 * never "nothing changed". What survives is the fixed set of fields a
 * `TriggerFact` has: ids, commit ids and times validated, the repository the
 * arm bound (never one a payload names), an address confined to that
 * repository or nothing, and titles, bodies and comments as clipped prose.
 * Raw answers are dropped once read.
 *
 * github.com is the first adapter, not a promise that any remote URL can be
 * fetched: a project on another host is refused by name.
 */

export interface SourceCursor {
  readonly version: 1
  readonly source: TriggerSource
  /** `owner/name` as bound when the source was first read; null for a schedule. */
  readonly repository: string | null
  /** When the source was first read: nothing that happened before it fires. */
  readonly baseline: number
  /** The newest forge update covered by a complete read. Only a complete read moves it. */
  readonly observedThrough: number
  /** Why the last read could not cover everything — a gap a person resumes past — or null. */
  readonly continuation: string | null
  /** Per pull request its last head; per issue its highest event and comment ids; per schedule its last slot. */
  readonly subjects: Readonly<Record<string, { readonly head: string | null; readonly event: string }>>
  /** Optional in version 1: bounded, normalized work deferred by the per-PR request budget. */
  readonly pulls?: Readonly<Record<string, PullWatchState>>
  /** The next watched PR, so a source deadline cannot starve later PRs. */
  readonly pullNext?: number
  /**
   * Optional in version 1: what the `@harnessdesk` request read has handled
   * inside its overlap window, so reading that window again never asks twice.
   */
  readonly requests?: RequestCoverage
  /** Review coverage for the open pull requests linked to mention work. */
  readonly mentionReviews?: MentionReviewCoverage
}

/** A Host-derived subscription snapshot; never read from forge content. */
export interface MentionSubscriber {
  readonly id: string
  readonly trigger: string
  readonly since: number
  readonly incarnation: string
}
export interface MentionPull {
  readonly number: number
  readonly since: number
  readonly subscriber?: MentionSubscriber
}

export interface MentionReviewCoverage {
  readonly next: number
  readonly pulls: Readonly<Record<string, { readonly through: number; readonly seen: Readonly<Record<string, number>>; readonly since?: number; readonly subscribers?: Readonly<Record<string, number>> }>>
}

export const mentionReviewCoverageOf = (value: unknown): MentionReviewCoverage | null => {
  if (!isMap(value) || !Number.isSafeInteger(value['next']) || (value['next'] as number) < 0 || !isMap(value['pulls'])) return null
  const pulls: Record<string, { through: number; seen: Record<string, number>; since?: number; subscribers?: Record<string, number> }> = {}
  const entries = Object.entries(value['pulls'])
  if (entries.length > FACT_LIMIT) return null
  let count = 0, subscriberCount = 0
  for (const [number, raw] of entries) {
    if (!/^[1-9][0-9]{0,15}$/.test(number) || !Number.isSafeInteger(Number(number)) || !isMap(raw) || !Number.isSafeInteger(raw['through']) || (raw['through'] as number) < 0 || !isMap(raw['seen'])) return null
    if (raw['since'] !== undefined && (!Number.isSafeInteger(raw['since']) || (raw['since'] as number) < 0)) return null
    const subscribers = raw['subscribers']
    if (subscribers !== undefined) {
      if (!isMap(subscribers)) return null
      const saved = Object.entries(subscribers)
      if ((subscriberCount += saved.length) > FACT_LIMIT) return null
      for (const [key, through] of saved) {
        if (key.length > 512 || !Number.isSafeInteger(through) || (through as number) < 0) return null
        try { const token: unknown = JSON.parse(key); if (!Array.isArray(token) || token.length !== 4 || typeof token[0] !== 'string' || typeof token[1] !== 'string' || !Number.isSafeInteger(token[2]) || token[2] < 0 || typeof token[3] !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(token[3])) return null } catch { return null }
      }
    }
    const seen: Record<string, number> = {}
    for (const [key, at] of Object.entries(raw['seen'])) {
      if (!/^[rc][1-9][0-9]{0,15}$/.test(key) || !Number.isSafeInteger(at) || (at as number) < 0 || ++count > SEEN_LIMIT) return null
      seen[key] = at as number
    }
    pulls[number] = { through: raw['through'] as number, seen, ...(raw['since'] === undefined ? {} : { since: raw['since'] as number }), ...(subscribers === undefined ? {} : { subscribers: subscribers as Record<string, number> }) }
  }
  return { next: value['next'] as number, pulls }
}

/**
 * The request read's coverage. It reads by time, so it keeps no
 * per-pull-request mark that could be forgotten: only what it handled inside
 * its windows, each by the time it was read under — `c<id>` a conversation
 * comment by its update, `r<id>` a review by its submission, `p<n>` a pull
 * request whose reviews were read at that update, and `u<n>` one read at an
 * update so recent that a review could still be submitted within that same
 * second: its reviews are read once more, a whole overlap later, from the
 * page that held the last of the `t<n>` reviews it listed then. `through` is the newest comment update a complete comment read
 * covered: the comment window moves with it, whether or not any pull request
 * moved. Entries older than their window are dropped; more than the windows
 * may hold is a gap, never a forgotten mark.
 */
export interface RequestCoverage { readonly seen: Readonly<Record<string, number>>; readonly through?: number }

/** Closed parser for the optional request coverage; older cursors omit it. */
export const requestCoverageOf = (value: unknown): RequestCoverage | null => {
  if (!isMap(value) || !isMap(value['seen']) || Object.keys(value).some((key) => key !== 'seen' && key !== 'through')) return null
  const through = value['through']
  if (through !== undefined && (!Number.isSafeInteger(through) || (through as number) < 0)) return null
  const entries = Object.entries(value['seen'])
  if (entries.length > SEEN_LIMIT) return null
  for (const [key, at] of entries) {
    if (!/^[clprtu][1-9][0-9]{0,15}$/.test(key) || (key.startsWith('u') && !Number.isSafeInteger(Number(key.slice(1)))) || !Number.isSafeInteger(at) || (at as number) < 0) return null
  }
  return { seen: Object.fromEntries(entries) as Record<string, number>, ...(through === undefined ? {} : { through: through as number }) }
}

/**
 * What a poll reads for `@harnessdesk` requests, present only when an arm on
 * the source names `mentioned`: `permissions` when one of those lets
 * collaborators ask, so a command comment's author is asked about once.
 */
export interface RequestReading {
  readonly permissions: boolean
  /** The earliest instant an arm that asks was armed: nothing written before it is a request, and no read reaches back past it. */
  readonly since?: number
}

/** Omit number for every open PR; explicit numbers also observe closed/merged PRs. */
export interface PullWatch {
  readonly number?: number
  readonly checks: boolean
  readonly reviews: boolean
  /** The interest’s own arming/ownership baseline; defaults to the source baseline. */
  readonly since?: number
}

interface CheckCounts {
  readonly total: number
  readonly failed: number
  readonly pending: number
  readonly failureAt?: number
  readonly failedCheckNames?: readonly string[]
}
interface PendingReview {
  readonly id: number
  readonly account: number
  readonly login: string
  readonly at: number
  readonly state: TriggerReview['state']
}
export interface PullWatchState {
  readonly head: string
  readonly phase: 'checks' | 'statuses' | 'reviews' | 'authors' | 'body'
  readonly page: number
  readonly counts: CheckCounts
  readonly pending: readonly PendingReview[]
  readonly aggregate?: string
  readonly idle?: { readonly interval: number; readonly next: number; readonly updated: number; readonly interest: string; readonly aggregate: string }
  readonly nonWriters?: readonly number[]
  readonly more: boolean
  readonly failed: boolean
  /** Shared across arms by design: one review event per head. */
  readonly reviewed: boolean
}

/** Closed parser for optional version-1 watch metadata; older cursors omit it. */
export const pullStatesOf = (value: unknown): Record<string, PullWatchState> | null => {
  if (!isMap(value) || Object.keys(value).length > FACT_LIMIT || Buffer.byteLength(JSON.stringify(value), 'utf8') > BATCH_BYTES) return null
  const parsed: Record<string, PullWatchState> = {}
  let pendingCount = 0
  for (const [number, entry] of Object.entries(value)) {
    if (!/^[1-9][0-9]{0,15}$/.test(number) || !Number.isSafeInteger(Number(number)) || !isMap(entry) || !SHA.test(String(entry['head'])) ||
      !['checks', 'statuses', 'reviews', 'authors', 'body'].includes(String(entry['phase'])) || !Number.isSafeInteger(entry['page']) ||
      (entry['page'] as number) < 1 || (entry['page'] as number) > 10 || !isMap(entry['counts']) ||
      !Array.isArray(entry['pending']) || entry['pending'].length > PER_PAGE ||
      typeof entry['more'] !== 'boolean' || typeof entry['failed'] !== 'boolean' || typeof entry['reviewed'] !== 'boolean') return null
    if (entry['nonWriters'] !== undefined && (!Array.isArray(entry['nonWriters']) || entry['nonWriters'].length > NON_WRITER_LIMIT ||
      entry['nonWriters'].some((id: unknown) => !Number.isSafeInteger(id) || (id as number) < 1) || new Set(entry['nonWriters']).size !== entry['nonWriters'].length)) return null
    if (entry['aggregate'] !== undefined && (typeof entry['aggregate'] !== 'string' || entry['aggregate'].length > 120)) return null
    const idle = entry['idle']
    if (idle !== undefined && (!isMap(idle) || !Number.isSafeInteger(idle['interval']) || (idle['interval'] as number) < WATCH_INTERVAL || (idle['interval'] as number) > WATCH_MAX_INTERVAL ||
      !Number.isSafeInteger(idle['next']) || (idle['next'] as number) < 0 || !Number.isSafeInteger(idle['updated']) || (idle['updated'] as number) < 0 ||
      typeof idle['interest'] !== 'string' || idle['interest'].length > 120 || typeof idle['aggregate'] !== 'string' || idle['aggregate'].length > 120)) return null
    const counts = entry['counts']
    for (const field of ['total', 'failed', 'pending']) {
      if (!Number.isSafeInteger(counts[field]) || (counts[field] as number) < 0 || (counts[field] as number) > 2000) return null
    }
    if (counts['failureAt'] !== undefined && (!Number.isSafeInteger(counts['failureAt']) || (counts['failureAt'] as number) < 0)) return null
    if (counts['failedCheckNames'] !== undefined && !validFailedCheckNames(counts['failedCheckNames'], counts['failed'] as number)) return null
    if ((counts['failed'] as number) + (counts['pending'] as number) > (counts['total'] as number)) return null
    const pending: PendingReview[] = []
    for (const raw of entry['pending']) {
      if (!isMap(raw) || typeof raw['login'] !== 'string' || !LOGIN.test(raw['login'])) return null
      // Read old version-1 cursors, but discard their unverified prose immediately.
      const old = raw['fact'] === undefined ? null : factOf(raw['fact'])
      if (raw['fact'] !== undefined && (!old || old.action !== 'review-commented' || old.subject !== number || old.head !== entry['head'] || old.author !== accountDigest(raw['id'] as number))) return null
      const candidate = { id: old?.review?.id ?? raw['id'], account: old ? raw['id'] : raw['account'], login: raw['login'], at: old?.at ?? raw['at'], state: old?.review?.state ?? raw['state'] }
      if (!Number.isSafeInteger(candidate.id) || (candidate.id as number) < 1 || !Number.isSafeInteger(candidate.account) || (candidate.account as number) < 1 ||
        !Number.isSafeInteger(candidate.at) || (candidate.at as number) < 0 || !['commented', 'changes-requested', 'approved'].includes(String(candidate.state))) return null
      pending.push(candidate as PendingReview)
    }
    pendingCount += pending.length
    if (pendingCount > PENDING_LIMIT) return null
    parsed[number] = { ...entry, pending } as unknown as PullWatchState
  }
  return parsed
}

/** A current lifecycle read, kept separate from the two opt-in trigger events. */
export interface PullObservation {
  readonly repository: string
  readonly number: number
  readonly head: string
  readonly state: 'open' | 'merged' | 'closed'
  readonly check: ObservedPullCheck | null
  readonly at: number
}

export interface PollBatch {
  readonly facts: readonly TriggerFact[]
  /** Internal route for a historical offer; never sourced from the forge. */
  readonly mentionRoutes?: ReadonlyMap<TriggerFact, MentionSubscriber>
  readonly observations?: readonly PullObservation[]
  readonly next: SourceCursor
  readonly complete: boolean
  readonly problem: string | null
  /** What was seen and deliberately not offered, with why: a stranger's head, a missed slot. */
  readonly skipped: readonly { readonly trigger: string | null; readonly subject: string; readonly reason: string; readonly count: number }[]
}

export type ForgeFailure = 'offline' | 'rate-limited' | 'signed-out' | 'unreadable'

/** A read that failed, by kind only: no command, environment, token or raw answer is carried. */
export class ForgeReadError extends Error {
  readonly kind: ForgeFailure
  /** The forge answered that the thing asked about is not there (HTTP 404): an answer, not a failed read. */
  readonly notFound: boolean
  /** The read ran out of its own time budget: the forge was slow, not necessarily down. */
  readonly budget: boolean
  constructor(kind: ForgeFailure, message: string, notFound = false, budget = false) {
    super(message)
    this.kind = kind
    this.notFound = notFound
    this.budget = budget
    this.name = 'ForgeReadError'
  }
}

const outOfTime = (): ForgeReadError => new ForgeReadError('offline', 'The forge did not answer in time.', false, true)

export const UNREADABLE = 'The forge answered with something the desk cannot read.'
const unreadable = (): ForgeReadError => new ForgeReadError('unreadable', UNREADABLE)

const PER_PAGE = 100
const OVERLAP_MS = 5 * 60_000
const TITLE_LIMIT = 4096
const BODY_LIMIT = 16384
const FACT_LIMIT = 1000
const WATCH_INTERVAL = 30_000
const WATCH_MAX_INTERVAL = 10 * 60_000
const NON_WRITER_LIMIT = 100
const PENDING_LIMIT = 1000
class PullWatchOverflow extends ForgeReadError {
  constructor(message: string) { super('unreadable', message) }
}

/** More pull requests named by request comments than one read may look up. */
class RequestBurst extends Error {}

const BATCH_BYTES = 2 * 1024 * 1024
const ISSUE_LIMIT = 100
const SUBJECT_LIMIT = 5000
/** What the request read may hold as handled inside one overlap window; more is a gap. */
const SEEN_LIMIT = 2000
/** The once-more review reads one poll makes, a whole overlap after a pull request's update; the rest wait for the next poll, never dropped. */
const SETTLE_LIMIT = 20
/** A request's edit history, read for every comment that asks — and only those — in reads of at most 100. */
const PROVENANCE = 'query($ids:[ID!]!){nodes(ids:$ids){__typename id ...on IssueComment{lastEditedAt includesCreatedEdit} ...on PullRequestReviewComment{lastEditedAt includesCreatedEdit}}}'
/** A forge node id as a REST answer names it: opaque, short, URL-safe. */
const NODE_ID = /^[A-Za-z0-9_=-]{1,128}$/
type Commented = 'IssueComment' | 'PullRequestReviewComment'
/** A request's edit history: never edited, edited, or not readable. */
type Provenance = true | false | null
const CLIPPED = '\n[clipped by HarnessDesk]'
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
/** A forge login as the permission read may spell it into a path: letters, digits and single dashes, or an app's `name[bot]`. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/
const WRITES = new Set(['admin', 'maintain', 'write'])

/**
 * An opaque digest of the forge and a numeric account id: what an arm binds
 * for the signed-in account, and what a comment's author is compared by —
 * never a login, an address or a display name.
 */
export const accountDigest = (id: number): string => createHash('sha256').update(JSON.stringify(['github.com', id])).digest('hex')
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const validRepo = (name: unknown): name is string =>
  typeof name === 'string' && name.length <= 200 && REPO.test(name) && !name.split('/').some((part) => part === '.' || part === '..')

/**
 * The fixed-field reader of one pull request. The adapter separately checks
 * `baseRepo` against the arm, and validates the optional body and address; no
 * external property survives it.
 */
export function readPullFact(raw: unknown): {
  number: number; head: string; baseRepo: string; headRepo: string; title: string
} {
  const object = (value: unknown): Record<string, unknown> => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('The forge returned an invalid pull request.')
    return value as Record<string, unknown>
  }
  const repo = (value: unknown): string => {
    const name = object(value).full_name
    if (!validRepo(name)) throw new Error('The forge returned an invalid repository.')
    return name
  }
  const row = object(raw)
  const head = object(row.head)
  const base = object(row.base)
  if (typeof row.number !== 'number' || !Number.isSafeInteger(row.number) || row.number < 1 ||
      typeof head.sha !== 'string' || !SHA.test(head.sha) ||
      typeof row.title !== 'string' || Buffer.byteLength(row.title, 'utf8') > TITLE_LIMIT) {
    throw new Error('The forge returned an invalid pull request.')
  }
  return {
    number: row.number, head: head.sha, baseRepo: repo(base.repo),
    headRepo: repo(head.repo), title: row.title.replace(/[\u0000-\u001f\u007f]/g, ' '),
  }
}

/** Prose, clipped to a byte bound at a character boundary, with a marker that says so. */
const prose = (value: unknown, limit = BODY_LIMIT): string => {
  if (value === null || value === undefined) return ''
  if (typeof value !== 'string') throw unreadable()
  const text = value.replace(/\u0000/g, '')
  if (Buffer.byteLength(text, 'utf8') <= limit) return text
  let used = 0
  let end = 0
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8')
    if (used + size > limit) break
    used += size
    end += char.length
  }
  return `${text.slice(0, end)}${CLIPPED}`
}

const time = (value: unknown): number => {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN
  if (!Number.isFinite(parsed) || parsed < 0) throw unreadable()
  return parsed
}

const positive = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw unreadable()
  return value
}

/** An address the forge gave, only when it is exactly the expected page of the bound repository. */
const confined = (value: unknown, path: string, hash = ''): string | null => {
  if (typeof value !== 'string') return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.host !== 'github.com' || url.username !== '' || url.password !== '' ||
    url.port !== '' || url.search !== '' || url.pathname !== path || url.hash !== hash) return null
  return url.href
}

/** What `gh` said went wrong, by kind only. */
const failureOf = (stderr: string): ForgeReadError => {
  if (/HTTP 401|gh auth login|not logged in|authentication|bad credentials/i.test(stderr)) {
    return new ForgeReadError('signed-out', 'The forge is not signed in.')
  }
  if (/rate limit|HTTP 429|abuse detection/i.test(stderr)) return new ForgeReadError('rate-limited', 'The forge’s rate limit was reached.')
  if (/HTTP 5\d\d|could not resolve|error connecting|connection|timed? ?out|network|ENOTFOUND|ECONN|EAI_AGAIN|ENOENT|spawn/i.test(stderr)) {
    return new ForgeReadError('offline', 'The forge could not be reached.')
  }
  if (/HTTP 404|Not Found/i.test(stderr)) return new ForgeReadError('unreadable', 'The forge has no such thing.', true)
  return unreadable()
}

interface PullRow {
  readonly number: number
  readonly head: string
  readonly headRepo: string | null
  readonly baseRepo: string
  readonly state: 'open' | 'closed'
  readonly merged: boolean
  readonly title: string
  readonly body: string
  readonly url: string | null
  readonly created: number
  readonly updated: number
}

interface IssueRow {
  readonly number: number
  readonly title: string
  readonly body: string
  readonly url: string | null
  readonly created: number
  readonly updated: number
}

export interface ForgeSourceOptions {
  readonly run?: GhApiRunner
  /** The wall clock a baseline is read from. */
  readonly now: () => number
  /** A whole source read's budget. */
  readonly timeoutMs?: number
  readonly maxBytes?: number
  readonly maxPages?: number
  /** Local remembered publication ids, never a forge read. */
  readonly posted?: (fact: TriggerFact) => Promise<boolean>
}

export class ForgeSource {
  readonly #run: GhApiRunner
  readonly #now: () => number
  readonly #timeoutMs: number
  readonly #maxBytes: number
  readonly #maxPages: number
  readonly #posted: (fact: TriggerFact) => Promise<boolean>

  constructor(options: ForgeSourceOptions) {
    this.#run = options.run ?? spawnGh()
    this.#now = options.now
    this.#timeoutMs = options.timeoutMs ?? 30_000
    this.#maxBytes = options.maxBytes ?? 4 * 1024 * 1024
    this.#maxPages = options.maxPages ?? 10
    this.#posted = options.posted ?? (async () => false)
  }

  /**
   * The forge repository a main checkout is observed on: what the signed-in
   * `gh` resolves for it, confirmed to be `owner/name` on github.com.
   */
  async repository(project: string): Promise<{ readonly repository: string } | { readonly refused: string; readonly fix: string }> {
    const none = { refused: 'This project has no GitHub repository the signed-in forge can read.', fix: 'Add a GitHub remote, and sign in with gh auth login.' }
    const result = await this.#run(['repo', 'view', '--json', 'nameWithOwner,url'], null, { cwd: project, timeoutMs: 15_000, maxBytes: 64 * 1024 })
    if (result.exitCode !== 0 || result.timedOut || result.overflow) return none
    let answer: unknown
    try {
      answer = JSON.parse(result.stdout)
    } catch {
      return none
    }
    if (!isMap(answer) || typeof answer['url'] !== 'string') return none
    let url: URL
    try {
      url = new URL(answer['url'])
    } catch {
      return none
    }
    if (url.host !== 'github.com') return { refused: 'This forge is not supported for triggers yet.', fix: 'Use a project whose remote is on github.com.' }
    const name = answer['nameWithOwner']
    if (!validRepo(name) || confined(answer['url'], `/${name}`) === null) return none
    return { repository: name }
  }

  /**
   * Who the forge is signed in as, as an opaque digest of the forge and its
   * numeric account id — never a login, an address or a token. An arm binds
   * it, so signing in as someone else lists the trigger as changed.
   */
  async account(project: string): Promise<{ readonly account: string } | { readonly refused: string; readonly fix: string }> {
    const refused = { refused: 'The forge is not signed in, so no trigger can read it.', fix: 'Sign in with gh auth login, then preview again.' }
    let answer: unknown
    try {
      answer = await this.#get(project, 'user', Date.now() + this.#timeoutMs, new AbortController().signal)
    } catch (error) {
      return error instanceof ForgeReadError && error.kind !== 'signed-out'
        ? { refused: 'The forge could not be asked who is signed in.', fix: 'Check the connection, then preview again.' }
        : refused
    }
    const id = isMap(answer) ? answer['id'] : null
    if (!Number.isSafeInteger(id) || (id as number) < 1) return refused
    return { account: accountDigest(id as number) }
  }

  /** One read, bounded in time and bytes; a failure by kind. */
  async #get(project: string, path: string, deadline: number, signal: AbortSignal): Promise<unknown> {
    if (signal.aborted) throw new ForgeReadError('offline', 'The read was stopped.')
    const left = deadline - Date.now()
    if (left <= 0) throw outOfTime()
    const result = await this.#run(['api', '--method', 'GET', '-H', 'Accept: application/vnd.github+json', path], null, {
      cwd: project, timeoutMs: left, maxBytes: this.#maxBytes,
    })
    if (signal.aborted) throw new ForgeReadError('offline', 'The read was stopped.')
    if (result.timedOut || Date.now() > deadline) throw outOfTime()
    if (result.overflow) throw new PullWatchOverflow('The forge response exceeded the read limit.')
    if (result.exitCode !== 0) throw failureOf(result.stderr)
    try {
      return JSON.parse(result.stdout) as unknown
    } catch {
      throw unreadable()
    }
  }

  /** One page of a list: an array of at most 100 items, or unreadable. */
  async #page(project: string, path: string, deadline: number, signal: AbortSignal): Promise<readonly unknown[]> {
    const answer = await this.#get(project, path, deadline, signal)
    if (!Array.isArray(answer) || answer.length > PER_PAGE) throw unreadable()
    return answer
  }

  /**
   * Whether each comment that asks is exactly as its author first wrote it,
   * on the forge's own edit history: one fixed GraphQL query, by node id, for
   * at most 100 comments a read — never a mutation, and never a comment that
   * does not ask. True only when the forge says it was never edited
   * (`lastEditedAt` null, `includesCreatedEdit` false); false when it was;
   * null when that cannot be read — any failure, any error the answer
   * carries, a node of another kind or a missing field — which never asks
   * either. Never throws but for a stopped read.
   */
  async #unedited(project: string, nodes: readonly { readonly id: string | null; readonly kind: Commented }[], deadline: number, signal: AbortSignal): Promise<Provenance[]> {
    const answers: Provenance[] = nodes.map(() => null)
    for (let start = 0; start < nodes.length; start += PER_PAGE) {
      const batch = nodes.slice(start, start + PER_PAGE)
      const ids = batch.flatMap((node) => node.id === null ? [] : [node.id])
      if (ids.length === 0) continue
      let answer: unknown
      try {
        if (signal.aborted) throw new ForgeReadError('offline', 'The read was stopped.')
        const left = deadline - Date.now()
        if (left <= 0) throw outOfTime()
        const result = await this.#run(['api', '--method', 'POST', '-H', 'Accept: application/vnd.github+json', '--input', '-', 'graphql'],
          JSON.stringify({ query: PROVENANCE, variables: { ids } }), { cwd: project, timeoutMs: left, maxBytes: this.#maxBytes })
        if (signal.aborted) throw new ForgeReadError('offline', 'The read was stopped.')
        if (result.timedOut || result.overflow || result.exitCode !== 0 || Date.now() > deadline) continue
        answer = JSON.parse(result.stdout) as unknown
      } catch (error) {
        if (signal.aborted) throw error
        continue
      }
      if (!isMap(answer) || answer['errors'] !== undefined || !isMap(answer['data']) || !Array.isArray(answer['data']['nodes']) || answer['data']['nodes'].length !== ids.length) continue
      const read = answer['data']['nodes'] as readonly unknown[]
      let at = 0
      for (const [index, node] of batch.entries()) {
        if (node.id === null) continue
        const one = read[at++]
        if (!isMap(one) || one['id'] !== node.id || one['__typename'] !== node.kind) continue
        const edited = one['lastEditedAt'], created = one['includesCreatedEdit']
        if (edited === null && created === false) answers[start + index] = true
        else if ((typeof edited === 'string' && edited !== '') || created === true) answers[start + index] = false
      }
    }
    return answers
  }

  #pull(raw: unknown): PullRow {
    if (!isMap(raw) || !isMap(raw['head'])) throw unreadable()
    // A deleted fork answers with no head repository: known unknown, refused per pull request, not a broken read.
    const lost = raw['head']['repo'] === null
    let read
    try {
      read = readPullFact(lost ? { ...raw, head: { ...raw['head'], repo: isMap(raw['base']) ? raw['base']['repo'] : null } } : raw)
    } catch {
      throw unreadable()
    }
    const state = raw['state']
    if (state !== 'open' && state !== 'closed') throw unreadable()
    if (raw['merged'] !== undefined && typeof raw['merged'] !== 'boolean') throw unreadable()
    if (raw['merged_at'] !== undefined && raw['merged_at'] !== null) time(raw['merged_at'])
    const merged = raw['merged'] === true || typeof raw['merged_at'] === 'string'
    if (merged && state !== 'closed') throw unreadable()
    return {
      number: read.number, head: read.head, headRepo: lost ? null : read.headRepo, baseRepo: read.baseRepo, state,
      merged,
      title: read.title, body: prose(raw['body']), url: null, created: time(raw['created_at']), updated: time(raw['updated_at']),
    }
  }

  #issue(raw: Record<string, unknown>, repository: string): IssueRow {
    const number = positive(raw['number'])
    const title = raw['title']
    if (typeof title !== 'string' || Buffer.byteLength(title, 'utf8') > TITLE_LIMIT) throw unreadable()
    return {
      number, title: title.replace(/[\u0000-\u001f\u007f]/g, ' '), body: prose(raw['body']),
      url: confined(raw['html_url'], `/${repository}/issues/${number}`),
      created: time(raw['created_at']), updated: time(raw['updated_at']),
    }
  }

  /** The repository a cursor was bound to, checked again before it is spelled into a path. */
  #repo(cursor: SourceCursor): string {
    if (!validRepo(cursor.repository)) throw unreadable()
    return cursor.repository
  }

  /**
   * The first read of a source after it is armed: open pull requests' heads,
   * or nothing for issues, and the instant it was taken. Nothing is offered.
   * More than ten pages of open pull requests refuses the arm with a reason.
   */
  async inventory(project: string, source: 'pull-request' | 'issue' | 'mention', repository: string, signal: AbortSignal): Promise<SourceCursor> {
    if (!validRepo(repository)) throw unreadable()
    const now = this.#now()
    const deadline = Date.now() + this.#timeoutMs
    const subjects: Record<string, { head: string | null; event: string }> = {}
    if (source === 'mention') {
      await this.#page(project, `repos/${repository}/issues/comments?sort=updated&direction=desc&per_page=${PER_PAGE}&page=1`, deadline, signal)
    } else if (source === 'issue') {
      await this.#page(project, `repos/${repository}/issues?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}&page=1`, deadline, signal)
    } else {
      for (let page = 1; ; page += 1) {
        if (page > this.#maxPages) {
          throw new ForgeReadError('unreadable', 'This repository has more open pull requests than a trigger can watch (1,000).')
        }
        const rows = await this.#page(project, `repos/${repository}/pulls?state=open&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`, deadline, signal)
        for (const raw of rows) {
          const row = this.#pull(raw)
          if (row.state === 'open' && row.baseRepo === repository) subjects[String(row.number)] = { head: row.head, event: '' }
        }
        if (rows.length < PER_PAGE) break
      }
    }
    return { version: 1, source, repository, baseline: now, observedThrough: now, continuation: null, subjects }
  }

  /** Proves a watched source still reads, for a second arm on it: one page, nothing kept. */
  async probe(project: string, cursor: SourceCursor, signal: AbortSignal): Promise<void> {
    const repository = this.#repo(cursor)
    const list = cursor.source === 'mention' ? 'issues/comments?sort=updated' : cursor.source === 'issue' ? 'issues?state=all' : 'pulls?state=open'
    await this.#page(project, `repos/${repository}/${list}${cursor.source === 'mention' ? '' : '&sort=updated'}&direction=desc&per_page=${PER_PAGE}&page=1`, Date.now() + this.#timeoutMs, signal)
  }

  /**
   * `permissions`: a trigger on this source lets collaborators' comments
   * fire it, so each new comment's author is asked about once — one bounded
   * read per comment, never for a desk post or an unreadable author. PR
   * `watches` opt into supplemental reads and always verify review authors.
   */
  async poll(project: string, cursor: SourceCursor, signal: AbortSignal, options: {
    readonly permissions?: boolean; readonly watches?: readonly PullWatch[]; readonly requests?: RequestReading
    readonly mentionPulls?: readonly MentionPull[]
  } = {}): Promise<PollBatch> {
    if (cursor.source === 'pull-request') return this.#pulls(project, cursor, signal, options.watches ?? [], options.requests ?? null)
    if (cursor.source === 'issue') return this.#issues(project, cursor, signal, options.permissions === true, options.requests ?? null)
    if (cursor.source === 'mention') return this.#mentions(project, cursor, signal, options.mentionPulls ?? [])
    throw unreadable()
  }

  /**
   * Whether an account can write to a repository, for a mention's gate: the
   * same bounded read as a comment trigger's, its answer's account compared
   * with the author's by digest. A read that fails throws, so the comment is
   * kept and judged again later.
   */
  async writes(project: string, repository: string, login: string, author: string, signal: AbortSignal): Promise<boolean> {
    if (!validRepo(repository) || !LOGIN.test(login)) return false
    let answer: unknown
    try {
      answer = await this.#get(project, `repos/${repository}/collaborators/${login}/permission`, Date.now() + this.#timeoutMs, signal)
    } catch (error) {
      if (!signal.aborted && error instanceof ForgeReadError && error.notFound) return false
      throw error
    }
    if (!isMap(answer) || !isMap(answer['user']) || !Number.isSafeInteger(answer['user']['id']) || typeof answer['permission'] !== 'string') return false
    if (accountDigest(answer['user']['id'] as number) !== author) return false
    return WRITES.has(answer['permission']) || (typeof answer['role_name'] === 'string' && WRITES.has(answer['role_name']))
  }

  /**
   * One issue or pull request as a mention's gate reads it: whether it is a
   * pull request, its state, its labels as validated names and its title as
   * clipped prose. Nothing else of the answer survives.
   */
  async thread(project: string, repository: string, number: number, signal: AbortSignal): Promise<MentionThread> {
    if (!validRepo(repository) || !Number.isSafeInteger(number) || number < 1) throw unreadable()
    const raw = await this.#get(project, `repos/${repository}/issues/${number}`, Date.now() + this.#timeoutMs, signal)
    if (!isMap(raw) || raw['number'] !== number || (raw['state'] !== 'open' && raw['state'] !== 'closed')) throw unreadable()
    const title = raw['title']
    if (typeof title !== 'string' || Buffer.byteLength(title, 'utf8') > TITLE_LIMIT) throw unreadable()
    const labels = Array.isArray(raw['labels'])
      ? raw['labels'].slice(0, 100).flatMap((one) => {
        const name = labelName(isMap(one) ? one['name'] : one)
        return name === null ? [] : [name]
      })
      : []
    return { number, pull: 'pull_request' in raw, state: raw['state'], labels, title: title.replace(/[\u0000-\u001f\u007f]/g, ' ') }
  }

  /**
   * Whether a login a trigger names is the account that wrote a comment: the
   * forge's account for that login, read by name, compared by stable id —
   * and, for a bot, the forge's own word that it is one. False when the forge
   * has no such account; any other failure throws, so the comment is judged
   * again later.
   */
  async isAccount(project: string, login: string, bot: boolean, author: string, signal: AbortSignal): Promise<boolean> {
    const name = bot ? `${login}[bot]` : login
    if (!LOGIN.test(name)) return false
    let answer: unknown
    try {
      answer = await this.#get(project, `users/${encodeURIComponent(name)}`, Date.now() + this.#timeoutMs, signal)
    } catch (error) {
      if (!signal.aborted && error instanceof ForgeReadError && error.notFound) return false
      throw error
    }
    if (!isMap(answer) || !Number.isSafeInteger(answer['id']) || (answer['id'] as number) < 1) throw unreadable()
    if (bot && answer['type'] !== 'Bot') return false
    return accountDigest(answer['id'] as number) === author
  }

  /** One comment as the forge holds it now, read again by id: what Re-evaluate judges. */
  async comment(project: string, repository: string, id: number, signal: AbortSignal): Promise<TriggerFact> {
    if (!validRepo(repository) || !Number.isSafeInteger(id) || id < 1) throw unreadable()
    const raw = await this.#get(project, `repos/${repository}/issues/comments/${id}`, Date.now() + this.#timeoutMs, signal)
    if (!isMap(raw) || raw['id'] !== id) throw unreadable()
    return mentionFact(project, repository, raw, id, time(raw['created_at']))
  }

  /** Re-read a linked review decision by its validated, namespaced identity. */
  async mentionReview(project: string, repository: string, number: number, identity: string, signal: AbortSignal): Promise<TriggerFact> {
    if (!validRepo(repository) || !Number.isSafeInteger(number) || number < 1) throw unreadable()
    const match = /^(review|review-comment):([1-9][0-9]{0,15})$/.exec(identity)
    if (!match) throw unreadable()
    const id = Number(match[2]), deadline = Date.now() + this.#timeoutMs
    const inline = match[1] === 'review-comment'
    const raw = await this.#get(project, inline ? `repos/${repository}/pulls/comments/${id}` : `repos/${repository}/pulls/${number}/reviews/${id}`, deadline, signal)
    if (!isMap(raw) || raw['id'] !== id) throw unreadable()
    if (!inline) {
      if (raw['state'] === 'PENDING' || raw['submitted_at'] == null) throw unreadable()
      return mentionReviewFact(project, repository, number, raw, id, time(raw['submitted_at']), 'review')
    }
    const review = positive(raw['pull_request_review_id'])
    const parent = await this.#get(project, `repos/${repository}/pulls/${number}/reviews/${review}`, deadline, signal)
    if (!isMap(parent) || parent['id'] !== review || parent['state'] === 'PENDING' || parent['submitted_at'] == null) throw unreadable()
    return mentionReviewFact(project, repository, number, raw, id, Math.max(time(raw['created_at']), time(parent['submitted_at'])), 'inline')
  }

  /** A pull request's lifecycle, for a thread of work that follows it: open, merged or closed. */
  async pullState(project: string, repository: string, number: number, signal: AbortSignal): Promise<'open' | 'merged' | 'closed'> {
    if (!validRepo(repository) || !Number.isSafeInteger(number) || number < 1) throw unreadable()
    const row = this.#pull(await this.#get(project, `repos/${repository}/pulls/${number}`, Date.now() + this.#timeoutMs, signal))
    if (row.number !== number) throw unreadable()
    return row.state === 'open' ? 'open' : row.merged ? 'merged' : 'closed'
  }

  /**
   * Whether the forge says an account can write to a repository: its
   * permission there read by login, and the answer's own account id checked
   * against the author's. False when the forge says it has no such
   * collaborator (HTTP 404); null when its answer names another account —
   * which never fires anything. Any other failure — offline, rate limited,
   * signed out, forbidden, garbled — throws: no answer, so the read keeps
   * its cursor and the fact is offered again, never consumed as a skip.
   */
  async #writes(project: string, repository: string, login: string, id: number, deadline: number, signal: AbortSignal): Promise<boolean | null> {
    if (!LOGIN.test(login)) return null
    let answer: unknown
    try {
      answer = await this.#get(project, `repos/${repository}/collaborators/${login}/permission`, deadline, signal)
    } catch (error) {
      // Only the forge saying there is no such collaborator is an answer; a 403, a garbled or a failed read is none.
      if (!signal.aborted && error instanceof ForgeReadError && error.notFound) return false
      throw error
    }
    if (!isMap(answer) || !isMap(answer['user']) || answer['user']['id'] !== id || typeof answer['permission'] !== 'string') return null
    return WRITES.has(answer['permission']) || (typeof answer['role_name'] === 'string' && WRITES.has(answer['role_name']))
  }

  /** A read that could not cover the whole window: nothing offered, the watermark kept, the reason said. */
  #gap(cursor: SourceCursor, problem: string): PollBatch {
    return { facts: [], next: cursor, complete: false, problem, skipped: [] }
  }

  #bounded(cursor: SourceCursor, facts: TriggerFact[], next: SourceCursor, skipped: PollBatch['skipped']): PollBatch {
    facts.sort((a, b) => a.at - b.at || Number(a.subject) - Number(b.subject) || a.event.localeCompare(b.event))
    if (facts.length > FACT_LIMIT || Buffer.byteLength(JSON.stringify(facts), 'utf8') > BATCH_BYTES) {
      return this.#gap(cursor, 'More changed than one read can hold.')
    }
    return { facts, next, complete: true, problem: null, skipped }
  }

  async #pulls(project: string, cursor: SourceCursor, signal: AbortSignal, watches: readonly PullWatch[], requests: RequestReading | null): Promise<PollBatch> {
    const repository = this.#repo(cursor)
    const deadline = Date.now() + this.#timeoutMs
    const floor = cursor.observedThrough - OVERLAP_MS
    const rows: PullRow[] = []
    let complete = false
    for (let page = 1; page <= this.#maxPages && !complete; page += 1) {
      const answer = await this.#page(project, `repos/${repository}/pulls?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`, deadline, signal)
      for (const raw of answer) {
        const row = this.#pull(raw)
        if (row.updated < floor) {
          complete = true
          break
        }
        rows.push({ ...row, url: confined(isMap(raw) ? raw['html_url'] : null, `/${repository}/pull/${row.number}`) })
      }
      if (answer.length < PER_PAGE) complete = true
    }
    if (!complete) return this.#gap(cursor, 'More pull requests changed than one read can cover.')
    const subjects: Record<string, { head: string | null; event: string }> = { ...cursor.subjects }
    const facts: TriggerFact[] = []
    const skipped: PollBatch['skipped'][number][] = []
    let through = cursor.observedThrough
    for (const row of [...rows].sort((a, b) => a.updated - b.updated || a.number - b.number)) {
      through = Math.max(through, row.updated)
      const subject = String(row.number)
      if (row.state !== 'open') {
        delete subjects[subject]
        continue
      }
      if (row.baseRepo !== repository) {
        skipped.push({ trigger: null, subject, reason: 'The forge named another repository as this pull request’s target, so it was not read.', count: 1 })
        continue
      }
      if (row.headRepo === null) {
        skipped.push({ trigger: null, subject, reason: 'This pull request’s head repository is unknown, so it was not read.', count: 1 })
        continue
      }
      const known = subjects[subject]
      let action: TriggerAction | null = null
      if (!known) action = row.created > cursor.baseline ? 'opened' : null
      else if (known.head !== row.head) action = 'pushed'
      if (action === null) {
        if (!known) subjects[subject] = { head: row.head, event: '' }
        continue
      }
      const event = eventKey([repository, row.number, action, row.head])
      subjects[subject] = { head: row.head, event }
      facts.push({
        source: 'pull-request', project, repository, subject, event, action,
        at: action === 'opened' ? row.created : row.updated, head: row.head, fork: row.headRepo !== repository,
        title: row.title, body: row.body, url: row.url, trigger: null,
      })
    }
    const watched = await this.#watch(project, repository, cursor, rows, watches, deadline, signal, facts, skipped)
    if (watched === null) return this.#gap(cursor, 'More watched pull request state than one read can cover.')
    for (const observation of watched.observations) {
      if (observation.state !== 'open') delete subjects[String(observation.number)]
    }
    let coverage = cursor.requests
    if (requests !== null) {
      const asked = await this.#requests(project, repository, cursor, rows, requests, deadline, signal)
      if (typeof asked === 'string') return this.#gap(cursor, asked)
      if (asked === null) {
        // Out of time before the requests were read: this window is read again, and no request in it is lost.
        through = cursor.observedThrough
      } else {
        facts.push(...asked.facts)
        // Only what the next windows can return again is kept; windows that hold more than that are a gap.
        const comments = Math.max(cursor.baseline, Math.max(through, asked.through) - OVERLAP_MS)
        const reviews = Math.max(cursor.baseline, through - OVERLAP_MS)
        const settling = Object.entries(asked.seen).filter(([key]) => key.startsWith('u')).map(([, at]) => at)
        const floors: Record<string, number> = { c: comments, l: 0, p: reviews, r: Math.min(reviews, ...settling), t: 0, u: 0 }
        const seen = Object.fromEntries(Object.entries(asked.seen).filter(([key, at]) => at >= floors[key[0]!]!))
        if (Object.keys(seen).length > SEEN_LIMIT) return this.#gap(cursor, 'More pull request comments changed than one read can cover.')
        coverage = { seen, through: asked.through }
      }
    }
    const next = { ...cursor, observedThrough: through, continuation: null, subjects, pulls: watched.pulls, pullNext: watched.next, ...(coverage === undefined ? {} : { requests: coverage }) }
    if (Buffer.byteLength(JSON.stringify([facts, watched.observations, watched.pulls]), 'utf8') > BATCH_BYTES) return this.#gap(cursor, 'More changed than one read can hold.')
    const batch = this.#bounded(cursor, facts, next, skipped)
    return batch.complete ? { ...batch, observations: watched.observations } : batch
  }

  /** Two supplemental requests per PR, including direct lifecycle and permission reads. */
  async #watch(
    project: string, repository: string, cursor: SourceCursor, rows: readonly PullRow[], watches: readonly PullWatch[],
    deadline: number, signal: AbortSignal, facts: TriggerFact[], skipped: PollBatch['skipped'][number][],
  ): Promise<{ pulls: Record<string, PullWatchState>; observations: PullObservation[]; next: number } | null> {
    for (const watch of watches) {
      if (watch.number !== undefined) positive(watch.number)
      if (watch.since !== undefined && (!Number.isSafeInteger(watch.since) || watch.since < 0)) throw unreadable()
      if (typeof watch.checks !== 'boolean' || typeof watch.reviews !== 'boolean') throw unreadable()
    }
    const all = watches.some((watch) => watch.number === undefined)
    const numbers = [...new Set([
      ...watches.flatMap((watch) => watch.number === undefined ? [] : [watch.number]),
      ...(all ? Object.keys(cursor.subjects).map(Number) : []),
      ...(all ? rows.filter((row) => row.state === 'open').map((row) => row.number) : []),
    ])].sort((a, b) => a - b)
    for (const number of numbers) positive(number)
    if (numbers.length > FACT_LIMIT) return null
    const ordered = [...numbers.filter((n) => n >= (cursor.pullNext ?? 0)), ...numbers.filter((n) => n < (cursor.pullNext ?? 0))]
    const pulls: Record<string, PullWatchState> = {}
    for (const number of numbers) if (cursor.pulls?.[number]) pulls[number] = cursor.pulls[number]!
    const observations: PullObservation[] = []
    let next = 0
    let progressed = false
    for (const number of ordered) {
      const interested = watches.filter((watch) => watch.number === undefined || watch.number === number)
      const checks = interested.some((watch) => watch.checks)
      const reviews = interested.some((watch) => watch.reviews)
      const checkFloor = Math.max(cursor.baseline, Math.min(...interested.filter((watch) => watch.checks).map((watch) => watch.since ?? cursor.baseline)))
      const reviewFloor = Math.max(cursor.baseline, Math.min(...interested.filter((watch) => watch.reviews).map((watch) => watch.since ?? cursor.baseline)))
      const interest = `${checks}:${reviews}:${checks ? checkFloor : 0}:${reviews ? reviewFloor : 0}`
      const listed = rows.find((one) => one.number === number)
      const previous = pulls[number]
      if (previous?.idle && previous.idle.next > this.#now() && previous.idle.interest === interest &&
        (!listed || (listed.head === previous.head && listed.state === 'open' && !listed.merged && listed.updated === previous.idle.updated))) continue
      let slots = 2
      let cycleComplete = false
      const factStart = facts.length
      const observationStart = observations.length
      try {
        let row = listed
        if (!row) {
          slots -= 1
          row = this.#pull(await this.#get(project, `repos/${repository}/pulls/${number}`, deadline, signal))
          if (row.number !== number) throw unreadable()
        }
        if (row.baseRepo !== repository || row.headRepo === null) {
          delete pulls[number]
          continue
        }
        if (row.state === 'closed') {
          delete pulls[number]
          observations.push({ repository, number, head: row.head, state: row.merged ? 'merged' : 'closed', check: null, at: this.#now() })
          progressed = true
          next = numbers[(numbers.indexOf(number) + 1) % numbers.length] ?? 0
          continue
        }
        let state: PullWatchState = pulls[number]?.head === row.head ? pulls[number]! : {
          head: row.head, phase: checks ? 'checks' : 'reviews', page: 1,
          counts: { total: 0, failed: 0, pending: 0 }, pending: [], more: false, failed: false, reviewed: false,
        }
        if (state.idle && (state.idle.updated !== row.updated || state.idle.interest !== interest)) state = { ...state, idle: undefined }
        if (!reviews && (state.phase === 'authors' || state.phase === 'body')) state = { ...state, phase: 'checks', pending: [], page: 1, more: false, counts: { total: 0, failed: 0, pending: 0 } }
        let check: ObservedPullCheck | null = null
        const writers = new Map<string, boolean | null>()
        const fact = (action: 'checks-failed' | 'review-commented', at: number): TriggerFact => ({
          source: 'pull-request', project, repository, subject: String(number),
          event: eventKey([repository, number, action, row.head]), action, at, head: row.head,
          fork: row.headRepo !== repository, title: row.title, body: '',
          url: `https://github.com/${repository}/pull/${number}`, trigger: null,
        })
        // Each successful step is retained only with the batch's eventual delivery acknowledgement.
        while (slots > 0) {
          if (state.phase === 'checks' || state.phase === 'statuses') {
            if (!checks) { state = { ...state, phase: 'reviews', page: 1 }; continue }
            const runs = state.phase === 'checks'
            slots -= 1
            const answer = await this.#get(project, `repos/${repository}/commits/${row.head}/${runs ? 'check-runs' : 'status'}?per_page=${PER_PAGE}&page=${state.page}`, deadline, signal)
            const list = isMap(answer) ? answer[runs ? 'check_runs' : 'statuses'] : null
            const total = isMap(answer) ? answer['total_count'] : null
            if (!Array.isArray(list) || list.length > PER_PAGE || !Number.isSafeInteger(total) || (total as number) < 0) throw unreadable()
            if ((total as number) > this.#maxPages * PER_PAGE) throw new PullWatchOverflow('Too many checks on this pull request; supplemental state was not read.')
            const expected = Math.min(PER_PAGE, Math.max(0, (total as number) - (state.page - 1) * PER_PAGE))
            if (list.length !== expected) throw unreadable()
            if (!runs && (!isMap(answer) || answer['sha'] !== row.head)) throw unreadable()
            const counts = { ...state.counts }
            for (const raw of list) {
              if (!isMap(raw)) throw unreadable()
              positive(raw['id'])
              if (runs && raw['head_sha'] !== row.head) throw unreadable()
              const name = runs ? raw['name'] : raw['context']
              if (typeof name !== 'string' || Buffer.byteLength(name, 'utf8') > TITLE_LIMIT) throw unreadable()
              const status = runs ? raw['status'] : raw['state']
              if (typeof status !== 'string' || (runs && !['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending'].includes(status)) ||
                (!runs && !['pending', 'success', 'failure', 'error'].includes(status))) throw unreadable()
              const conclusion = runs ? raw['conclusion'] : null
              if (runs && conclusion !== null && !['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure'].includes(String(conclusion))) throw unreadable()
              counts.total += 1
              if (runs ? status !== 'completed' || conclusion === null : status === 'pending') counts.pending += 1
              else if (runs ? !['success', 'neutral', 'skipped'].includes(String(conclusion)) : status !== 'success') {
                counts.failed += 1
                const names = counts.failedCheckNames ?? []
                if (names.length < FAILED_CHECK_NAMES_LIMIT) {
                  const display = checkDisplayName(name)
                  if (display && !names.includes(display)) counts.failedCheckNames = [...names, display]
                }
                const stamp = raw[runs ? 'completed_at' : 'updated_at']
                // Missing failure time cannot establish an event after arming.
                counts.failureAt = Math.max(counts.failureAt ?? 0, stamp == null ? 0 : time(stamp))
              }
            }
            const more = state.page * PER_PAGE < (total as number)
            if (more && (list.length !== PER_PAGE || state.page >= this.#maxPages)) throw new PullWatchOverflow('Too many checks on this pull request; supplemental state was not read.')
            state = { ...state, counts, page: more ? state.page + 1 : 1, phase: more ? state.phase : runs ? 'statuses' : 'reviews' }
            if (!runs && !more) {
              state = { ...state, aggregate: `${counts.total}:${counts.failed}:${counts.pending}:${counts.failureAt ?? 0}` }
              const aggregate: TriggerCheck = { head: row.head, state: counts.failed > 0 ? 'failed' : counts.pending > 0 ? 'pending' : counts.total > 0 ? 'passed' : 'absent', total: counts.total }
              const sample = counts.failedCheckNames ? { failedCheckNames: counts.failedCheckNames } : {}
              check = { ...aggregate, ...sample }
              if (aggregate.state === 'failed' && !state.failed) {
                if ((counts.failureAt ?? 0) > checkFloor) facts.push({ ...fact('checks-failed', counts.failureAt!), body: row.body, check: aggregate, ...sample })
                state = { ...state, failed: true }
              }
            }
          } else if (state.phase === 'reviews') {
            if (!reviews || (state.reviewed && state.page === 1)) {
              state = { ...state, phase: 'checks', page: 1, counts: { total: 0, failed: 0, pending: 0 } }
              cycleComplete = true
              break
            }
            slots -= 1
            const answer = await this.#page(project, `repos/${repository}/pulls/${number}/reviews?per_page=${PER_PAGE}&page=${state.page}`, deadline, signal)
            if (answer.length === PER_PAGE && state.page >= this.#maxPages) throw new PullWatchOverflow('Too many reviews on this pull request; supplemental state was not read.')
            const pending: PendingReview[] = []
            for (const raw of answer) {
              if (!isMap(raw)) throw unreadable()
              const id = positive(raw['id'])
              if (raw['state'] === 'PENDING' || raw['state'] === 'DISMISSED') continue
              const states: Record<string, TriggerReview['state']> = { COMMENTED: 'commented', CHANGES_REQUESTED: 'changes-requested', APPROVED: 'approved' }
              const kind = states[String(raw['state'])]
              if (!kind || !SHA.test(String(raw['commit_id']))) throw unreadable()
              const at = time(raw['submitted_at'])
              if (raw['commit_id'] !== row.head || at <= reviewFloor) continue
              const body = prose(raw['body'])
              if (kind === 'approved' && !body.trim()) continue
              const user = raw['user']
              if (!isMap(user) || !Number.isSafeInteger(user['id']) || (user['id'] as number) < 1 || typeof user['login'] !== 'string' || !LOGIN.test(user['login'])) continue
              if (isDeskPost(body) || state.reviewed || state.nonWriters?.includes(user['id'] as number)) continue
              // Remembered desk publications need no permission or body reread.
              if (await this.#posted({ ...fact('review-commented', at), review: { id, head: row.head, state: kind }, author: accountDigest(user['id'] as number),
                url: `https://github.com/${repository}/pull/${number}#pullrequestreview-${id}` })) continue
              pending.push({ id, account: user['id'] as number, login: user['login'], at, state: kind })
            }
            const otherPending = Object.entries(pulls).reduce((count, [key, value]) => count + (key === String(number) ? 0 : value.pending.length), 0)
            if (otherPending + pending.length > PENDING_LIMIT) throw new PullWatchOverflow('Too many pending reviews; this pull request’s supplemental state was not read.')
            state = { ...state, pending, phase: 'authors', more: answer.length === PER_PAGE }
          } else {
            if (state.reviewed) state = { ...state, pending: [], phase: 'authors' }
            if (state.pending.length === 0) {
              state = state.more ? { ...state, phase: 'reviews', page: state.page + 1 } :
                { ...state, phase: 'checks', page: 1, counts: { total: 0, failed: 0, pending: 0 } }
              if (!state.more) { cycleComplete = true; break }
              continue
            }
            const candidate = state.pending[0]!
            if (candidate.at <= reviewFloor || state.nonWriters?.includes(candidate.account)) {
              state = { ...state, pending: state.pending.slice(1), phase: 'authors' }
              continue
            }
            if (state.phase === 'body') {
              // Permission was verified before retaining or rereading any body.
              slots -= 1
              const raw = await this.#get(project, `repos/${repository}/pulls/${number}/reviews/${candidate.id}`, deadline, signal)
              if (!isMap(raw) || raw['id'] !== candidate.id || raw['commit_id'] !== row.head || !isMap(raw['user']) || raw['user']['id'] !== candidate.account ||
                raw['user']['login'] !== candidate.login || time(raw['submitted_at']) !== candidate.at) throw unreadable()
              const kinds: Record<string, TriggerReview['state']> = { COMMENTED: 'commented', CHANGES_REQUESTED: 'changes-requested', APPROVED: 'approved' }
              const kind = kinds[String(raw['state'])]
              const body = prose(raw['body'])
              const reviewed = { ...fact('review-commented', candidate.at), body, review: { id: candidate.id, head: row.head, state: candidate.state },
                author: accountDigest(candidate.account), authorWrites: true, desk: isDeskPost(body), url: `https://github.com/${repository}/pull/${number}#pullrequestreview-${candidate.id}` }
              if (kind === candidate.state && (kind !== 'approved' || body.trim()) && !reviewed.desk && !await this.#posted(reviewed)) {
                facts.push(reviewed)
                state = { ...state, reviewed: true }
              }
              state = { ...state, pending: state.pending.slice(1), phase: 'authors' }
            } else {
              const key = `${candidate.login}\u0000${candidate.account}`
              if (!writers.has(key)) {
                slots -= 1
                writers.set(key, await this.#writes(project, repository, candidate.login, candidate.account, deadline, signal))
              }
              if (writers.get(key) === true) state = { ...state, phase: 'body' }
              else {
                if (writers.get(key) === false) state = { ...state, nonWriters: [...(state.nonWriters ?? []), candidate.account].slice(-NON_WRITER_LIMIT) }
                skipped.push({ trigger: null, subject: String(number), reason: 'This review’s author does not have verified write access.', count: 1 })
                state = { ...state, pending: state.pending.slice(1) }
              }
            }
          }
          pulls[number] = state
          if (facts.length > FACT_LIMIT || Buffer.byteLength(JSON.stringify([facts, pulls, observations]), 'utf8') > BATCH_BYTES) throw new PullWatchOverflow('Too much supplemental state on this pull request; it was not read.')
          progressed = true
        }
        if (cycleComplete) {
          const aggregate = state.aggregate ?? ''
          const unchanged = state.idle?.aggregate === aggregate && state.idle.updated === row.updated && state.idle.interest === interest
          const interval = unchanged ? Math.min(WATCH_MAX_INTERVAL, state.idle!.interval * 2) : WATCH_INTERVAL
          state = { ...state, idle: { interval, next: this.#now() + (unchanged ? interval : 0), updated: row.updated, interest, aggregate } }
        }
        pulls[number] = state
        observations.push({ repository, number, head: row.head, state: row.merged ? 'merged' : row.state, check, at: this.#now() })
        if (Buffer.byteLength(JSON.stringify([facts, pulls, observations]), 'utf8') > BATCH_BYTES) throw new PullWatchOverflow('Too much supplemental state on this pull request; it was not read.')
        progressed = true
        next = numbers[(numbers.indexOf(number) + 1) % numbers.length] ?? 0
      } catch (error) {
        if (error instanceof PullWatchOverflow) {
          facts.splice(factStart)
          observations.splice(observationStart)
          delete pulls[number]
          skipped.push({ trigger: null, subject: String(number), reason: error.message, count: 1 })
          continue
        }
        if (!(error instanceof ForgeReadError) || !error.budget || signal.aborted) throw error
        if (!progressed) return null
        next = number
        break
      }
    }
    return { pulls, observations, next }
  }

  /**
   * `@harnessdesk` requests on pull requests, read by time — never a mark per
   * pull request, so nothing can be forgotten into looking new.
   *
   * Conversation comments come from one repository-wide list, by update, from
   * the comment window's start: one paged read however many pull requests
   * moved, each comment routed to its pull request by `issue_url` (an issue's
   * comments are the issue source's). The window moves with the newest
   * comment a complete read covered, whether or not a pull request moved.
   *
   * Reviews are read per pull request: every page for one the list read
   * shows as updated, and once more for one read so soon after its update
   * that a review could still be submitted within that same second — a whole
   * overlap later, never on the polls between, and only from the page that
   * held the last review it listed, so old reviews are never read again. At
   * most twenty of those a poll, counted with the pull requests that moved
   * against the hundred one read may cover: the rest wait for the next poll,
   * and are never dropped. A review is new by its submission time and its id,
   * never by the highest id read: a review left pending and submitted later
   * is still new. Its summary never asks, because the forge says nothing of
   * whether it was edited; its inline comments are read once it is submitted,
   * from that review alone — they carry the time they were drafted, so a read
   * by time would miss a review drafted before the window — and every inline
   * comment that starts with the word makes one request for the review.
   *
   * A request asks only as first written. A comment whose update differs from
   * its creation was edited, and is refused without another read; every other
   * one is asked about on the forge's edit history — one GraphQL read for
   * every request a poll finds — since an edit within the same second leaves
   * the two times equal. The answer rides on the fact as `unedited`, and
   * admission refuses anything but a clean one, by name.
   *
   * A list longer than one read may cover is a gap; running out of time
   * returns null, so the caller reads the same window again.
   */
  async #requests(
    project: string, repository: string, cursor: SourceCursor, rows: readonly PullRow[], requests: RequestReading,
    deadline: number, signal: AbortSignal,
  ): Promise<{ facts: TriggerFact[]; seen: Record<string, number>; through: number } | string | null> {
    const burst = 'More pull request comments changed than one read can cover.'
    // An arm that asks may be newer than the source: nothing from before it was armed is a request, and no read reaches back past it.
    const armed = Math.max(cursor.baseline, requests.since ?? cursor.baseline)
    const commentsFrom = Math.max(cursor.observedThrough, cursor.requests?.through ?? 0)
    const commentSince = Math.max(armed, commentsFrom - OVERLAP_MS)
    const reviewSince = Math.max(armed, cursor.observedThrough - OVERLAP_MS)
    const now = this.#now()
    const seen: Record<string, number> = { ...cursor.requests?.seen }
    let through = commentsFrom
    const listed = new Map(rows.map((row) => [row.number, row]))
    const extra = new Map<number, PullRow>()
    // One permission answer per author within one read.
    const writers = new Map<string, boolean | null>()
    const repo = repository.replace(/[.]/g, '\\.')
    const issueUrl = new RegExp(`^https://api\\.github\\.com/repos/${repo}/issues/([1-9][0-9]{0,15})$`)
    const author = (user: Record<string, unknown> | null): { id: number | null; login: string | null } => ({
      id: user && Number.isSafeInteger(user['id']) && (user['id'] as number) >= 1 ? user['id'] as number : null,
      login: user && typeof user['login'] === 'string' ? user['login'] : null,
    })
    const writes = async (who: { id: number | null; login: string | null }): Promise<boolean | null> => {
      if (!requests.permissions || who.id === null || who.login === null) return null
      const cached = `${who.login}\u0000${who.id}`
      if (!writers.has(cached)) writers.set(cached, await this.#writes(project, repository, who.login, who.id, deadline, signal))
      return writers.get(cached) ?? null
    }
    // A pull request the list did not show (it moved before the window, its comment inside it): read once by number.
    const pull = async (number: number): Promise<PullRow> => {
      const known = listed.get(number) ?? extra.get(number)
      if (known) return known
      if (extra.size >= ISSUE_LIMIT) throw new RequestBurst(burst)
      const raw = await this.#get(project, `repos/${repository}/pulls/${number}`, deadline, signal)
      const row = { ...this.#pull(raw), url: confined(isMap(raw) ? raw['html_url'] : null, `/${repository}/pull/${number}`) }
      if (row.number !== number) throw unreadable()
      extra.set(number, row)
      return row
    }
    /** A request found, its comments' edit history still to be read: `nodes` empty when the times already say it was edited. */
    interface Asked {
      readonly row: PullRow; readonly key: readonly (string | number)[]; readonly at: number; readonly words: string; readonly url: string | null
      readonly who: { id: number | null; login: string | null }; readonly nodes: readonly { readonly id: string | null; readonly kind: Commented }[]; readonly edited: boolean
    }
    const asked: Asked[] = []
    const facts: TriggerFact[] = []
    const node = (raw: Record<string, unknown>): string | null => typeof raw['node_id'] === 'string' && NODE_ID.test(raw['node_id']) ? raw['node_id'] : null
    try {
      const comments = await this.#all(project, `repos/${repository}/issues/comments?sort=updated&direction=asc&since=${new Date(commentSince).toISOString()}`, deadline, signal)
      if (comments === null) return burst
      for (const raw of comments) {
        if (!isMap(raw)) throw unreadable()
        const id = positive(raw['id'])
        const created = time(raw['created_at'])
        const updated = time(raw['updated_at'])
        through = Math.max(through, updated)
        const key = `c${id}`
        if (seen[key] !== undefined) continue
        const routed = typeof raw['issue_url'] === 'string' ? issueUrl.exec(raw['issue_url']) : null
        if (!routed) throw unreadable()
        const number = Number(routed[1])
        const url = confined(raw['html_url'], `/${repository}/pull/${number}`, `#issuecomment-${id}`)
        // An issue's comment, which the issue source reads.
        if (url === null) continue
        seen[key] = updated
        // From before an arm asked for requests: never a request.
        if (created <= armed) continue
        const user = isMap(raw['user']) ? raw['user'] : null
        const words = typeof raw['body'] === 'string' && !isBot(user) ? summonsOf(raw['body']) : null
        if (words === null) continue
        const row = await pull(number)
        if (row.baseRepo !== repository) continue
        const edited = updated !== created
        asked.push({ row, key: [id], at: created, words, url, who: author(user), edited, nodes: edited ? [] : [{ id: node(raw), kind: 'IssueComment' }] })
      }
      // Reviews: every page of each pull request that moved; and once more, a whole overlap later, the last pages of each read too soon after its update to be sure of that second.
      const settle = (number: number): number | null => seen[`u${number}`] ?? null
      const reading = new Map<number, { settling: number | null; from: number }>()
      for (const row of rows) {
        if (row.baseRepo === repository && row.updated > armed && seen[`p${row.number}`] !== row.updated) reading.set(row.number, { settling: settle(row.number), from: 1 })
      }
      if (reading.size > ISSUE_LIMIT) return burst
      const due = Object.entries(seen).flatMap(([key, at]) => {
        const number = Number(key.slice(1))
        return key.startsWith('u') && now >= at + OVERLAP_MS && !reading.has(number) ? [{ number, at }] : []
      }).sort((a, b) => a.at - b.at || a.number - b.number)
      for (const one of due.slice(0, Math.min(SETTLE_LIMIT, ISSUE_LIMIT - reading.size))) {
        // The page that held the last review listed then: a review appended since is on it or after it. Without that
        // review's id to check the page against, the whole list.
        const last = seen[`l${one.number}`]
        reading.set(one.number, { settling: one.at, from: last === undefined ? 1 : Math.max(1, Math.ceil((seen[`t${one.number}`] ?? 0) / PER_PAGE)) })
      }
      const order: { row: PullRow; settling: number | null; from: number }[] = []
      for (const [number, how] of reading) order.push({ row: await pull(number), ...how })
      let opened = 0
      for (const { row, settling: since, from: tail } of order.sort((a, b) => a.row.updated - b.row.updated || a.row.number - b.row.number)) {
        // A review submitted after the read before is never older than that read's update.
        const floor = since === null ? reviewSince : Math.min(reviewSince, since)
        const path = `repos/${repository}/pulls/${row.number}/reviews`
        let from = tail
        let reviews = await this.#all(project, path, deadline, signal, from)
        if (reviews === null) return 'A pull request has more reviews than one read can cover.'
        if (from > 1) {
          // Reviews are listed in the order they were created, so one created as a draft long before and submitted
          // since lands earlier in the list, not on its tail; and only a pending review — on this list, only the
          // desk's own — can be deleted. Either moves the review last listed then off the place it held: then the
          // whole list, once.
          const held = reviews[(seen[`t${row.number}`] ?? 0) - 1 - (from - 1) * PER_PAGE]
          if (!isMap(held) || held['id'] !== seen[`l${row.number}`]) {
            from = 1
            reviews = await this.#all(project, path, deadline, signal)
            if (reviews === null) return 'A pull request has more reviews than one read can cover.'
          }
        }
        let pending = false
        for (const raw of reviews) {
          if (!isMap(raw)) throw unreadable()
          const id = positive(raw['id'])
          // A pending review has not been submitted: nobody has said it yet, and it stays new until it is.
          if (raw['submitted_at'] === null || raw['submitted_at'] === undefined || raw['state'] === 'PENDING') { pending = true; continue }
          const submitted = time(raw['submitted_at'])
          const key = `r${id}`
          if (seen[key] !== undefined || submitted < floor || submitted <= armed) continue
          seen[key] = submitted
          if (row.baseRepo !== repository) continue
          const user = isMap(raw['user']) ? raw['user'] : null
          if (isBot(user)) continue
          const who = author(user)
          if (who.id === null) continue
          opened += 1
          if (opened > ISSUE_LIMIT) return burst
          const inline = await this.#all(project, `repos/${repository}/pulls/${row.number}/reviews/${id}/comments`, deadline, signal)
          if (inline === null) return 'A review has more comments than one read can cover.'
          const words: string[] = []
          const nodes: { id: string | null; kind: Commented }[] = []
          let edited = false
          for (const one of inline) {
            if (!isMap(one)) throw unreadable()
            positive(one['id'])
            time(one['created_at'])
            const written = isMap(one['user']) ? one['user'] : null
            // Only the review's own words.
            if (one['pull_request_review_id'] !== id || written?.['id'] !== who.id) continue
            const said = typeof one['body'] === 'string' ? summonsOf(one['body']) : null
            if (said === null) continue
            words.push(said)
            // Edited since it was submitted: a later edit may be anyone's who can write.
            if (time(one['updated_at']) > submitted) edited = true
            nodes.push({ id: node(one), kind: 'PullRequestReviewComment' })
          }
          if (words.length === 0) continue
          const url = confined(raw['html_url'], `/${repository}/pull/${row.number}`, `#pullrequestreview-${id}`)
          asked.push({ row, key: ['review', id], at: submitted, words: words.join('\n\n'), url, who, edited, nodes: edited ? [] : nodes })
        }
        seen[`p${row.number}`] = row.updated
        // Read within an overlap of its update: a review may yet be submitted within that same second, so read it once more, an overlap later, from where this read ended.
        if (now < row.updated + OVERLAP_MS) {
          seen[`u${row.number}`] = row.updated
          seen[`t${row.number}`] = (from - 1) * PER_PAGE + reviews.length
          // The id the next read checks its tail against — only from a whole list with no draft on it to be deleted.
          const last = reviews.length > 0 && from === 1 && !pending ? reviews[reviews.length - 1] : null
          if (isMap(last)) seen[`l${row.number}`] = positive(last['id'])
          else delete seen[`l${row.number}`]
        } else {
          delete seen[`u${row.number}`]
          delete seen[`t${row.number}`]
          delete seen[`l${row.number}`]
        }
      }
      if (asked.reduce((sum, one) => sum + one.nodes.length, 0) > ISSUE_LIMIT) return burst
      // Every request's edit history, in one read; only the ones it calls clean ask.
      const histories = await this.#unedited(project, asked.flatMap((one) => one.nodes), deadline, signal)
      let next = 0
      for (const one of asked) {
        const answers = histories.slice(next, next += one.nodes.length)
        const unedited: Provenance = one.edited || answers.includes(false) ? false : answers.length > 0 && answers.every((answer) => answer === true) ? true : null
        const { row, who } = one
        facts.push({
          source: 'pull-request', project, repository, subject: String(row.number), event: eventKey([repository, row.number, 'mentioned', ...one.key]),
          action: 'mentioned', at: one.at, head: row.head, fork: row.headRepo !== repository, title: row.title, body: prose(one.words), url: one.url, trigger: null,
          author: who.id === null ? null : accountDigest(who.id), authorWrites: unedited === true ? await writes(who) : null, desk: false, unedited,
        })
      }
    } catch (error) {
      if (error instanceof RequestBurst) return error.message
      if (!(error instanceof ForgeReadError) || !error.budget || signal.aborted) throw error
      return null
    }
    return { facts, seen, through }
  }

  /** Every page of one issue's list from `from`, or a gap: never a short list read as the whole. */
  async #all(project: string, path: string, deadline: number, signal: AbortSignal, from = 1): Promise<readonly unknown[] | null> {
    const all: unknown[] = []
    for (let page = from; page < from + this.#maxPages; page += 1) {
      const rows = await this.#page(project, `${path}${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`, deadline, signal)
      all.push(...rows)
      if (rows.length < PER_PAGE) return all
    }
    return null
  }

  /**
   * One read of a source's issues. Always makes progress: the list is read,
   * then each changed issue in `updated` order, and an issue already read at
   * this same update is not read again. A read that runs out of its time
   * budget part-way keeps what it covered — its facts offered, its cursor
   * moved to the first issue it did not finish — and the next read goes on
   * from there. Only a read that could cover nothing at all, or a burst
   * past what one read may ever hold, is a gap a person resumes from now.
   */
  async #issues(project: string, cursor: SourceCursor, signal: AbortSignal, permissions: boolean, requests: RequestReading | null): Promise<PollBatch> {
    const repository = this.#repo(cursor)
    const deadline = Date.now() + this.#timeoutMs
    const floor = cursor.observedThrough - OVERLAP_MS
    const burst = 'More issues changed than one read can cover.'
    const changed: IssueRow[] = []
    let complete = false
    let through = cursor.observedThrough
    try {
      for (let page = 1; page <= this.#maxPages && !complete; page += 1) {
        const answer = await this.#page(project, `repos/${repository}/issues?state=all&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`, deadline, signal)
        for (const raw of answer) {
          if (!isMap(raw)) throw unreadable()
          const updated = time(raw['updated_at'])
          if (updated < floor) {
            complete = true
            break
          }
          through = Math.max(through, updated)
          // The issue list also lists pull requests; they are the other source's, never read as issues.
          if ('pull_request' in raw) continue
          // Not touched since this source began watching: it can carry no fact, so it neither counts nor is read (a
          // source resumed after a gap is not stopped again by the very burst it skipped).
          if (updated <= cursor.baseline) continue
          changed.push(this.#issue(raw, repository))
        }
        if (answer.length < PER_PAGE) complete = true
      }
    } catch (error) {
      // Not even the list fits in one read: nothing can be covered, so the source stops at a gap, honestly.
      if (error instanceof ForgeReadError && error.budget && !signal.aborted) return this.#gap(cursor, burst)
      throw error
    }
    if (!complete || changed.length > ISSUE_LIMIT) return this.#gap(cursor, burst)
    const subjects: Record<string, { head: string | null; event: string }> = { ...cursor.subjects }
    const facts: TriggerFact[] = []
    // One permission answer per author within one read.
    const writers = new Map<string, boolean | null>()
    const ordered = [...changed].sort((a, b) => a.updated - b.updated || a.number - b.number)
    for (const [index, issue] of ordered.entries()) {
      const subject = String(issue.number)
      const known = marksOf(subjects[subject]?.event)
      // Read already at this very update: nothing new on it since.
      if (known !== null && known.u === issue.updated) continue
      const found: TriggerFact[] = []
      const asks: { readonly node: string | null; readonly edited: boolean; readonly writes: () => Promise<boolean | null>; readonly fact: TriggerFact }[] = []
      let events = known?.e ?? 0
      let comments = known?.c ?? 0
      const fresh = (id: number, created: number, mark: number): boolean => created > cursor.baseline && (known === null || id > mark)
      try {
        const listed = await this.#all(project, `repos/${repository}/issues/${issue.number}/events`, deadline, signal)
        if (listed === null) return this.#gap(cursor, 'An issue has more events than one read can cover.')
        for (const raw of listed) {
          if (!isMap(raw)) throw unreadable()
          const id = positive(raw['id'])
          const created = time(raw['created_at'])
          const kind = raw['event'] === 'labeled' ? 'labelled' : raw['event'] === 'closed' ? 'closed' : null
          if (kind && fresh(id, created, known?.e ?? 0)) {
            // The label a labelled event added, only as a validated name; its immutable event id already makes the fact one.
            const label = kind === 'labelled' && isMap(raw['label']) ? labelName(raw['label']['name']) : null
            found.push({
              source: 'issue', project, repository, subject, event: eventKey([repository, issue.number, kind, id]), action: kind,
              at: created, head: null, fork: false, title: issue.title, body: issue.body, url: issue.url, trigger: null,
              ...(label !== null ? { label } : {}),
            })
          }
          events = Math.max(events, id)
        }
        /* Comments since this issue's own last read (less the overlap), or since
           the source began watching for one never read — never the window's
           floor, which a read that ran short moved past comments on issues it
           did not reach (review #898). */
        const since = new Date(Math.max(0, known !== null ? known.u - OVERLAP_MS : cursor.baseline)).toISOString()
        const replies = await this.#all(project, `repos/${repository}/issues/${issue.number}/comments?since=${since}`, deadline, signal)
        if (replies === null) return this.#gap(cursor, 'An issue has more comments than one read can cover.')
        for (const raw of replies) {
          if (!isMap(raw)) throw unreadable()
          const id = positive(raw['id'])
          const created = time(raw['created_at'])
          if (fresh(id, created, known?.c ?? 0)) {
            // Who wrote it, by stable id only; whether the desk itself posted it, by its exact marker.
            const user = isMap(raw['user']) ? raw['user'] : null
            const authorId = user && Number.isSafeInteger(user['id']) && (user['id'] as number) >= 1 ? user['id'] as number : null
            const desk = typeof raw['body'] === 'string' && isDeskPost(raw['body'])
            const login = user && typeof user['login'] === 'string' ? user['login'] : null
            // A request is a comment that starts with the command word, from a person: a bot never asks. Whether it is
            // as first written is the forge's edit history's to say, below; differing times already say it was edited.
            // Nothing written before an arm asked for requests is one.
            const words = requests !== null && created > Math.max(cursor.baseline, requests.since ?? cursor.baseline) && typeof raw['body'] === 'string' && !isBot(user)
              ? summonsOf(raw['body']) : null
            const edited = time(raw['updated_at']) !== created
            const writesOf = async (): Promise<boolean | null> => {
              if (desk || authorId === null || login === null) return null
              const cached = `${login}\u0000${authorId}`
              if (!writers.has(cached)) writers.set(cached, await this.#writes(project, repository, login, authorId, deadline, signal))
              return writers.get(cached) ?? null
            }
            // A comment arm's own question; a request's waits for its edit history, below.
            const writes = permissions ? await writesOf() : null
            found.push({
              source: 'issue', project, repository, subject, event: eventKey([repository, issue.number, 'commented', id]), action: 'commented',
              at: created, head: null, fork: false, title: issue.title, body: prose(raw['body']),
              url: confined(raw['html_url'], `/${repository}/issues/${issue.number}`, `#issuecomment-${id}`), trigger: null,
              author: authorId === null ? null : accountDigest(authorId), authorWrites: writes, desk,
            })
            // The same comment as a request, under its own key: the two dedupe apart.
            if (words !== null) {
              asks.push({ node: edited ? null : typeof raw['node_id'] === 'string' && NODE_ID.test(raw['node_id']) ? raw['node_id'] : null, edited, writes: writesOf, fact: {
                source: 'issue', project, repository, subject, event: eventKey([repository, issue.number, 'mentioned', id]), action: 'mentioned',
                at: created, head: null, fork: false, title: issue.title, body: prose(words),
                url: confined(raw['html_url'], `/${repository}/issues/${issue.number}`, `#issuecomment-${id}`), trigger: null,
                author: authorId === null ? null : accountDigest(authorId), authorWrites: null, desk,
              } })
            }
          }
          comments = Math.max(comments, id)
        }
        // The requests' edit history, in one read for this issue: only one the forge calls never edited asks.
        const histories = await this.#unedited(project, asks.flatMap((ask) => ask.edited ? [] : [{ id: ask.node, kind: 'IssueComment' as const }]), deadline, signal)
        let next = 0
        for (const ask of asks) {
          const unedited: Provenance = ask.edited ? false : histories[next++] ?? null
          // Whether its author can write is asked only of a request the forge calls never edited: an edited one never costs that read.
          const authorWrites = unedited === true && (permissions || requests?.permissions === true) ? await ask.writes() : null
          found.push({ ...ask.fact, authorWrites, unedited })
        }
      } catch (error) {
        if (!(error instanceof ForgeReadError) || !error.budget || signal.aborted) throw error
        // Out of time part-way: nothing covered at all is a gap; otherwise keep what was covered, up to this issue.
        if (index === 0) return this.#gap(cursor, burst)
        const covered = Math.max(cursor.observedThrough, issue.updated - 1)
        return this.#bounded(cursor, facts, { ...cursor, observedThrough: covered, continuation: null, subjects: prune(subjects) }, [])
      }
      facts.push(...found)
      subjects[subject] = { head: null, event: JSON.stringify({ e: events, c: comments, u: issue.updated }) }
    }
    return this.#bounded(cursor, facts, { ...cursor, observedThrough: through, continuation: null, subjects: prune(subjects) }, [])
  }

  /**
   * Every new comment on the repository's issues and pull request
   * conversations, oldest first, from one bounded repository-wide list: each
   * an untrusted fact with its author by stable id, its login as validated,
   * whether the forge says it is a bot, and whether the desk posted it. A
   * comment is new once: its id above the highest one read. Whether it
   * addresses anyone is the gate's question, never this reader's.
   */
  async #mentions(project: string, cursor: SourceCursor, signal: AbortSignal, linked: readonly MentionPull[]): Promise<PollBatch> {
    const repository = this.#repo(cursor)
    const deadline = Date.now() + this.#timeoutMs
    const mark = Number(cursor.subjects[MENTION_MARK]?.event ?? '0')
    const seen = Number.isSafeInteger(mark) && mark >= 0 ? mark : 0
    const since = new Date(Math.max(cursor.baseline, cursor.observedThrough - OVERLAP_MS)).toISOString()
    const burst = 'More comments changed than one read can cover.'
    const facts: TriggerFact[] = []
    let through = cursor.observedThrough
    let highest = seen
    let complete = false
    try {
      for (let page = 1; page <= this.#maxPages && !complete; page += 1) {
        const answer = await this.#page(project, `repos/${repository}/issues/comments?sort=updated&direction=asc&since=${since}&per_page=${PER_PAGE}&page=${page}`, deadline, signal)
        for (const raw of answer) {
          if (!isMap(raw)) throw unreadable()
          const id = positive(raw['id'])
          const created = time(raw['created_at'])
          through = Math.max(through, time(raw['updated_at']))
          highest = Math.max(highest, id)
          // Edited, or from before this source began watching: read once already, or never this source's.
          if (id <= seen || created <= cursor.baseline) continue
          facts.push(mentionFact(project, repository, raw, id, created))
        }
        if (answer.length < PER_PAGE) complete = true
      }
    } catch (error) {
      if (error instanceof ForgeReadError && error.budget && !signal.aborted) return this.#gap(cursor, burst)
      throw error
    }
    if (!complete) return this.#gap(cursor, burst)
    let reviews: { facts: TriggerFact[]; routes: Map<TriggerFact, MentionSubscriber>; coverage: MentionReviewCoverage; retrying: boolean } | null
    let reviewProblem: string | null = null
    try { reviews = await this.#mentionReviewFacts(project, repository, cursor, linked, deadline, signal) }
    catch (error) {
      // A separate review read must not prevent already-covered issue
      // comments from being offered. Its own cursor stays put for retry.
      if (signal.aborted || facts.length === 0) throw error
      reviews = null
      reviewProblem = 'Linked pull request reviews could not be read and will be retried.'
    }
    if (reviews === null && facts.length === 0) return this.#gap(cursor, 'More linked pull request reviews changed than one read can cover.')
    if (reviews) facts.push(...reviews.facts)
    const batch = this.#bounded(cursor, facts, {
      ...cursor, observedThrough: through, continuation: null, subjects: { [MENTION_MARK]: { head: null, event: String(highest) } },
      ...(reviews ? { mentionReviews: reviews.coverage } : {}),
    }, [])
    if (!batch.complete) return batch
    if (!reviews) return { ...batch, problem: reviewProblem ?? 'More linked pull request reviews changed than one read can cover.' }
    return { ...batch, mentionRoutes: reviews.routes, ...(reviews.retrying ? { problem: 'Some linked pull request reviews could not be read and will be retried.' } : {}) }
  }

  /** Read only linked PRs, with independent per-PR watermarks and bounded overlap. */
  async #mentionReviewFacts(project: string, repository: string, cursor: SourceCursor,
    linked: readonly MentionPull[], deadline: number, signal: AbortSignal,
  ): Promise<{ facts: TriggerFact[]; routes: Map<TriggerFact, MentionSubscriber>; coverage: MentionReviewCoverage; retrying: boolean } | null> {
    const subscribers = new Map<number, MentionSubscriber[]>()
    const sinceByPull = new Map<number, number>()
    for (const one of linked) {
      if (!Number.isSafeInteger(one.number) || one.number < 1 || !Number.isSafeInteger(one.since) || one.since < 0) continue
      sinceByPull.set(one.number, Math.min(sinceByPull.get(one.number) ?? one.since, one.since))
      if (one.subscriber) subscribers.set(one.number, [...(subscribers.get(one.number) ?? []), one.subscriber])
    }
    if (sinceByPull.size > FACT_LIMIT) return null
    const numbers = [...sinceByPull.keys()].sort((a, b) => a - b), next = cursor.mentionReviews?.next ?? 0
    const ordered = [...numbers.filter(n => n >= next), ...numbers.filter(n => n < next)]
    const pulls: Record<string, { through: number; seen: Record<string, number>; since?: number; subscribers?: Record<string, number> }> = {}
    for (const n of new Set([...numbers, ...Object.keys(cursor.mentionReviews?.pulls ?? {}).map(Number)])) {
      const previous = cursor.mentionReviews?.pulls[String(n)]
      if (previous) pulls[String(n)] = { through: previous.through, seen: { ...previous.seen }, ...(previous.since === undefined ? {} : { since: previous.since }), ...(previous.subscribers === undefined ? {} : { subscribers: { ...previous.subscribers } }) }
    }
    const facts: TriggerFact[] = [], routes = new Map<TriggerFact, MentionSubscriber>(), offered = new Set<string>(), now = this.#now()
    let opened = 0, completed = 0, firstFailure: unknown
    for (const number of ordered.slice(0, SETTLE_LIMIT)) {
      const start = facts.length, openedBefore = opened
      try {
      const baseline = Math.max(cursor.baseline, sinceByPull.get(number)!), previous = pulls[String(number)]
      // Older version-1 cursors did not record this boundary. Treat their
      // coverage as starting at the source baseline: never invent a rewind
      // that could re-offer an already-consumed review.
      const coveredSince = previous ? previous.since ?? cursor.baseline : baseline
      const rewind = previous !== undefined && baseline < coveredSince && !subscribers.has(number)
      const floor = Math.max(baseline, (previous?.through ?? baseline) - OVERLAP_MS)
      const current = subscribers.get(number) ?? []
      const token = (one: MentionSubscriber) => JSON.stringify([one.id, one.trigger, one.since, one.incarnation])
      // Legacy coverage cannot prove which subscribers were previously served.
      const known = previous?.subscribers ?? Object.fromEntries(previous ? current.map(one => [token(one), previous.through]) : [])
      const fresh = previous ? current.filter(one => known[token(one)] === undefined) : []
      const nextSubscribers = { ...known }
      for (const one of current) nextSubscribers[token(one)] = Math.max(nextSubscribers[token(one)] ?? one.since, now)
      if (Object.keys(nextSubscribers).length > FACT_LIMIT) return null
      const readFloor = Math.min(rewind ? baseline : floor, ...fresh.map(one => Math.max(cursor.baseline, one.since)))
      const historical = (at: number) => fresh.filter(one => {
        const alreadyCovered = Object.entries(known).some(([key, through]) => { const saved = JSON.parse(key) as [string, string, number, string]; return saved[1] === one.trigger && at > saved[2] && at <= through })
        return at > Math.max(cursor.baseline, one.since) && at <= (previous?.through ?? 0) && !alreadyCovered
      }).filter((one, index, eligible) => eligible.findIndex(other => other.trigger === one.trigger) === index)
      const add = (fact: TriggerFact, normal: boolean, targets: MentionSubscriber[]) => {
        if (normal) facts.push(fact)
        for (const target of targets) { const key = JSON.stringify([fact.event, token(target)]); if (offered.has(key)) continue; offered.add(key); const copy = { ...fact, trigger: target.trigger }; facts.push(copy); routes.set(copy, target) }
      }
      const eligible = (at: number): boolean => at > baseline && (at >= floor || rewind && at <= coveredSince)
      const seen = { ...previous?.seen }
      const pull = this.#pull(await this.#get(project, `repos/${repository}/pulls/${number}`, deadline, signal))
      if (pull.number !== number || pull.baseRepo !== repository) throw unreadable()
      if (pull.state !== 'open') { pulls[String(number)] = { through: Math.max(previous?.through ?? 0, now), since: Math.min(baseline, coveredSince), seen: {}, subscribers: nextSubscribers }; completed++; continue }
      const reviews = await this.#all(project, `repos/${repository}/pulls/${number}/reviews`, deadline, signal)
      if (reviews === null) throw unreadable()
      const published = new Map<number, { at: number; author: number | null; desk: boolean }>()
      const freshReviews: number[] = []
      for (const raw of reviews) {
        if (!isMap(raw)) throw unreadable()
        const id = positive(raw['id'])
        if (raw['submitted_at'] === null || raw['submitted_at'] === undefined || raw['state'] === 'PENDING') continue
        const at = time(raw['submitted_at'])
        const user = isMap(raw['user']) ? raw['user'] : null
        const author = user && Number.isSafeInteger(user['id']) ? user['id'] as number : null
        const fact = mentionReviewFact(project, repository, number, raw, id, at, 'review')
        published.set(id, { at, author, desk: fact.desk === true || await this.#posted(fact) })
        const targets = historical(at)
        const normal = eligible(at) && seen[`r${id}`] === undefined
        if (!normal && targets.length === 0) continue
        if (normal) seen[`r${id}`] = at
        freshReviews.push(id)
        if (++opened > ISSUE_LIMIT) return null
        add(fact, normal, normal ? [] : targets)
      }
      const inline = await this.#all(project, `repos/${repository}/pulls/${number}/comments?sort=updated&direction=asc&since=${new Date(readFloor).toISOString()}`, deadline, signal)
      if (inline === null) throw unreadable()
      const all = [...inline]
      // Inline comments may have been drafted before their review was submitted.
      for (const id of freshReviews) {
        const drafted = await this.#all(project, `repos/${repository}/pulls/${number}/reviews/${id}/comments`, deadline, signal)
        if (drafted === null) throw unreadable()
        all.push(...drafted)
      }
      for (const raw of all) {
        if (!isMap(raw)) throw unreadable()
        if (raw['pull_request_review_id'] === null || raw['pull_request_review_id'] === undefined) continue
        const id = positive(raw['id']), review = positive(raw['pull_request_review_id'])
        const parent = published.get(review)
        if (parent === undefined) continue
        const at = Math.max(time(raw['created_at']), parent.at)
        const targets = historical(at)
        const normal = eligible(at) && seen[`c${id}`] === undefined
        if (!normal && targets.length === 0) continue
        if (normal) seen[`c${id}`] = at
        const fact = mentionReviewFact(project, repository, number, raw, id, at, 'inline')
        const author = isMap(raw['user']) ? raw['user']['id'] : null
        add(parent.desk && parent.author !== null && author === parent.author ? { ...fact, desk: true } : fact, normal, normal ? [] : targets)
      }
      pulls[String(number)] = { through: Math.max(previous?.through ?? 0, now), since: Math.min(baseline, coveredSince), subscribers: nextSubscribers, seen: Object.fromEntries(Object.entries(seen).filter(([, at]) => at >= Math.max(baseline, now - OVERLAP_MS))) }
      completed++
      } catch (error) {
        if (signal.aborted) throw error
        // A PR is atomic: discard its partial facts and keep its old cursor,
        // but allow other linked PRs to progress and rotate on the next poll.
        facts.length = start; opened = openedBefore
        firstFailure ??= error
      }
    }
    if (firstFailure && completed === 0 && ordered.length <= SETTLE_LIMIT) throw firstFailure
    const coverage = { next: ordered.length > SETTLE_LIMIT ? ordered[SETTLE_LIMIT]! : 0, pulls }
    if (!mentionReviewCoverageOf(coverage)) return null
    return { facts, routes, coverage, retrying: firstFailure !== undefined }
  }
}

/** One comment, as a mention fact: untrusted prose, its author by stable id and validated login, and where it was made. */
const mentionFact = (project: string, repository: string, raw: Record<string, unknown>, id: number, created: number): TriggerFact => {
  const where = typeof raw['html_url'] === 'string'
    ? new RegExp(`^https://github\\.com/${repository.replace(/[.]/g, '\\.')}/(issues|pull)/([1-9][0-9]{0,15})#issuecomment-${id}$`).exec(raw['html_url'])
    : null
  if (!where) throw unreadable()
  const number = Number(where[2])
  const thread = where[1] === 'pull' ? 'pull-request' as const : 'issue' as const
  const user = isMap(raw['user']) ? raw['user'] : null
  const authorId = user && Number.isSafeInteger(user['id']) && (user['id'] as number) >= 1 ? user['id'] as number : null
  const rawLogin = user && typeof user['login'] === 'string' && LOGIN.test(user['login']) ? user['login'] : null
  const bot = user?.['type'] === 'Bot' || (rawLogin?.endsWith('[bot]') ?? false)
  return {
    source: 'mention', project, repository, subject: String(number), event: eventKey([repository, number, 'mention', id]), action: 'commented',
    at: created, head: null, fork: false, title: '', body: prose(raw['body']),
    url: confined(raw['html_url'], `/${repository}/${where[1]}/${number}`, `#issuecomment-${id}`), trigger: null,
    author: authorId === null ? null : accountDigest(authorId),
    authorWrites: null, desk: typeof raw['body'] === 'string' && isDeskPost(raw['body']),
    thread, login: rawLogin === null ? null : rawLogin.replace(/\[bot\]$/, '').toLowerCase(), bot,
  }
}

const mentionReviewFact = (project: string, repository: string, number: number, raw: Record<string, unknown>, id: number, at: number, kind: 'review' | 'inline'): TriggerFact => {
  const user = isMap(raw['user']) ? raw['user'] : null
  const authorId = user && Number.isSafeInteger(user['id']) && (user['id'] as number) >= 1 ? user['id'] as number : null
  const rawLogin = user && typeof user['login'] === 'string' && LOGIN.test(user['login']) ? user['login'] : null
  const bot = user?.['type'] === 'Bot' || (rawLogin?.endsWith('[bot]') ?? false)
  const hash = kind === 'review' ? `#pullrequestreview-${id}` : `#discussion_r${id}`
  const url = confined(raw['html_url'], `/${repository}/pull/${number}`, hash)
  if (!url) throw unreadable()
  return { source: 'mention', project, repository, subject: String(number), event: eventKey([repository, number, 'mention', kind, id]), action: 'commented',
    at, head: null, fork: false, title: '', body: prose(raw['body']), url, trigger: null,
    author: authorId === null ? null : accountDigest(authorId), authorWrites: null,
    desk: typeof raw['body'] === 'string' && isDeskPost(raw['body']), thread: 'pull-request',
    login: rawLogin === null ? null : rawLogin.replace(/\[bot\]$/, '').toLowerCase(), bot }
}

/** One issue or pull request as a mention's gate reads it. */
export interface MentionThread {
  readonly number: number
  readonly pull: boolean
  readonly state: 'open' | 'closed'
  readonly labels: readonly string[]
  readonly title: string
}

/** The cursor entry a mention source keeps its highest comment id under. */
const MENTION_MARK = '_comments'

/** An issue's watermarks, as its cursor entry keeps them; null when the issue has not been read. */
const marksOf = (event: string | undefined): { readonly e: number; readonly c: number; readonly u: number } | null => {
  if (!event) return null
  try {
    const value = JSON.parse(event) as { e?: unknown; c?: unknown; u?: unknown }
    const number = (one: unknown): number => (Number.isSafeInteger(one) && (one as number) >= 0 ? one as number : 0)
    return { e: number(value.e), c: number(value.c), u: number(value.u) }
  } catch {
    return null
  }
}

/** The forge says an account is a bot: by its type, or an app's `name[bot]` login. */
const isBot = (user: Record<string, unknown> | null): boolean =>
  user?.['type'] === 'Bot' || (typeof user?.['login'] === 'string' && user['login'].endsWith('[bot]'))

/** At most 5,000 issues are remembered: the least recently updated are forgotten, and read by time if they return. */
const prune = (subjects: Record<string, { head: string | null; event: string }>): Record<string, { head: string | null; event: string }> => {
  const entries = Object.entries(subjects)
  if (entries.length <= SUBJECT_LIMIT) return subjects
  entries.sort((a, b) => (marksOf(b[1].event)?.u ?? 0) - (marksOf(a[1].event)?.u ?? 0))
  return Object.fromEntries(entries.slice(0, SUBJECT_LIMIT))
}

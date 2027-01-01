import { validPlay, type PlayEvent } from '../findings/play.js'
import { randomUUID } from 'node:crypto'
import { sameCanonicalPath } from '../path-identity.js'
import { CHECK_TAIL_LIMIT, COUNTED_COMMITS, isNativeServerName } from '@harnessdesk/protocol'
import { isRevisionName } from '../git-revision.js'
import { canonicalRepository } from '../git-gateway/record.js'
import type { UsageSample } from '../ledger/insight.js'

import type {
  CheckRun,
  Evidence,
  EvidenceRecord,
  Restored,
  SeatCandidate,
  SeatCeiling,
  SeatRan,
  SeatRecord,
  SeatRunningOn,
  StandingOrder,
} from '@harnessdesk/protocol'

/**
 * What a stored line may say, and the one set of rules that reads one.
 *
 * The evidence store is append-only NDJSON, and every reader of it — the store
 * reading its own files, a backup being restored — goes through `lineOf`, with
 * where the line is being read: which of a project's files, and whose.
 * One rule, used everywhere: a restore that admitted a line the store would
 * then skip, or the other way round, is two desks that disagree about what was
 * observed. So the rule is contextual — a Seat line read from the facts file,
 * or a Seat kept under another project than the one reading it, is no line at
 * all — and bounded: every string, list and line has a limit, so a record
 * cannot cost more to read than a record is worth.
 *
 * A line this build cannot read — damaged, too large, in the wrong file, or
 * written by a newer build in a shape it does not know — is skipped, and
 * counted by whoever read it. It is never rewritten: the store is
 * append-only, and a later build may read it.
 */

/** The only version of a line this build writes and reads. */
export const LINE_VERSION = 1

/** Play reports stay local and outside the review publication and backup readers. */
export type StoreFile = 'seats' | 'evidence' | 'play'

/** Where a line is being read: which file, of which project. */
export interface LineWhere {
  readonly file: StoreFile
  readonly project: string
}

/** The most one written line may weigh, in bytes: one record, never a document. */
export const LINE_LIMIT = 64 * 1024

/** The most of what a check printed that a record keeps: enough to say why it failed. */
export const TAIL_LIMIT = CHECK_TAIL_LIMIT

/** The longest command a record keeps. A flow's check step may say more than a checks file allows. */
const RUN_LIMIT = 8_192

/** Any other string a record holds — a name, a label, a path, a link. */
const TEXT_LIMIT = 4_096

/** The longest id: a UUID, with room to spare. */
const ID_LIMIT = 200

/** The most candidates one Seat may have passed over, checks one CI run may report, and revisions a review may name. */
const PASSED_OVER_LIMIT = 64
const CI_LIMIT = 500
/** The most revisions a review may name `against` — the one limit a write-time refusal and `lineOf`'s read-time skip both hold to. */
export const AGAINST_LIMIT = 64

/** The opening of a Seat: everything its record says but how it ended. */
export type SeatOpening = Omit<SeatRecord, 'closed' | 'ran'>

/** The one closing a Seat gets. */
export interface SeatClosing {
  readonly seat: string
  readonly at: number
  readonly why: string
}

/**
 * What a consult's live conversation reported it spent, read before it was
 * discarded: dollars — the runtime's own (`vendorMetered`) or its tokens at
 * list price (`listPrice`) — and the tokens behind them. Null when it
 * reported nothing a dollar figure could be made of.
 */
export interface ConsultUsage {
  readonly model: string | null
  readonly usd: number
  readonly basis: 'vendorMetered' | 'listPrice'
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  /** Null when the runtime does not report cache writes. */
  readonly cacheWrite: number | null
}

/** A consult's live usage sample as it is kept: only one with a dollar figure and every token count is. */
export const consultUsageOf = (sample: UsageSample | null): ConsultUsage | null => {
  if (!sample || sample.usd.value === null || sample.usd.quality === 'unknown' || sample.usd.quality === 'floor') return null
  if (sample.moneyBasis !== 'vendorMetered' && sample.moneyBasis !== 'listPrice') return null
  const count = (value: number | null): number | null => value !== null && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
  const input = count(sample.input.value)
  const output = count(sample.output.value)
  const cacheRead = count(sample.cacheRead.value)
  if (input === null || output === null || cacheRead === null || !Number.isFinite(sample.usd.value) || sample.usd.value < 0) return null
  return {
    model: sample.model, usd: sample.usd.value, basis: sample.moneyBasis, input, output, cacheRead,
    cacheWrite: sample.cacheWrite.quality === 'exact' ? count(sample.cacheWrite.value) : null,
  }
}

/**
 * A consult a Seat opened with `ask_agent`: the other agent's conversation
 * and the window it lived in. What that conversation spent is the asking
 * Seat's, so Insight folds it into that Seat's row; the consult is never a
 * Seat of its own.
 *
 * Written twice: opened (`closedAt` null) before the question is sent, so a
 * desk that stops mid-consult still knows whose it was; then closed, with
 * the usage its live conversation reported.
 */
export interface SeatConsult {
  readonly seat: string
  /** Which of the Seat's asks on its run this was, from 1. */
  readonly n: number
  readonly runtime: string
  readonly sessionId: string
  readonly openedAt: number
  readonly closedAt: number | null
  /** Only on the closing: what it spent, or null when that is unknown. */
  readonly usage?: ConsultUsage | null
}

/** A model a turn was on, as the desk learned it. */
export interface SeatTurnOn extends SeatRunningOn {
  /** When the desk learned it: words built from the record as of a time take no later knowledge. */
  readonly at: number
  /** The agent said, thought or did something while on it. */
  readonly did?: true
  /** It names what the entry before it was on, which the agent had not yet said. */
  readonly naming?: true
}

/**
 * One turn of a Seat: what it was on and how long it worked. Written when it
 * begins (`endedAt` null), so a desk that stops mid-turn still knows; again as
 * the agent does its first work on a model or moves to another; and when it
 * ends. Each writing holds the whole turn so far.
 */
export interface SeatTurn {
  readonly seat: string
  readonly turn: string
  readonly startedAt: number
  readonly endedAt: number | null
  /** The time it worked, without time it had no connection. Null while it runs. */
  readonly workedMs: number | null
  /** Each model it was on, in order. */
  readonly on: readonly SeatTurnOn[]
}

/** The most models one turn may have moved through, as a record keeps them. */
export const TURN_MODELS_LIMIT = 16

export const seatTurnOf = (value: unknown): SeatTurn | null =>
  isRecord(value) && isId(value['seat']) && isFilled(value['turn']) && isTime(value['startedAt']) &&
  orNull(value['endedAt'], isTime) && orNull(value['workedMs'], isTime) &&
  isListOf(value['on'], TURN_MODELS_LIMIT, (one) => isRecord(one) && orNull(one['model'], isText) && orNull(one['effort'], isText) && isTime(one['at']) &&
    (one['did'] === undefined || one['did'] === true) && (one['naming'] === undefined || one['naming'] === true))
    ? (value as unknown as SeatTurn)
    : null

/** How much a writing of a turn tells: an ending more than any beginning, and then the fuller one. */
const told = (turn: SeatTurn): number => (turn.endedAt === null ? 0 : 1e6) + turn.on.length * 100 + turn.on.filter((one) => one.did).length

/** Takes one writing of a turn into its Seat's turns; false where it adds nothing. An ending is never written over. */
export const foldTurn = (turns: Map<string, SeatTurn>, turn: SeatTurn): boolean => {
  const known = turns.get(turn.turn)
  if (known && (known.endedAt !== null || told(turn) <= told(known))) return false
  turns.set(turn.turn, turn)
  return true
}

/**
 * The models a turn counts for: those the agent did work on. Read as of `at`
 * while the turn was still running, also the one it was on then — whoever wrote
 * something at that moment was on it — and nothing learned later. A turn the
 * desk never saw end is running only where `here` says this process runs it:
 * one lost in a crash would else be running for ever, and name a model that
 * had done nothing in whatever is written after.
 */
const countedOn = (turn: SeatTurn, at: number | undefined, here: boolean): readonly SeatTurnOn[] => {
  const known = turn.on.filter((one) => at === undefined || one.at <= at).reduce<SeatTurnOn[]>((out, one) => {
    const last = out.at(-1)
    if (one.naming && last) out[out.length - 1] = { ...one, ...(last.did ? { did: true as const } : {}) }
    else out.push(one)
    return out
  }, [])
  const running = at !== undefined && (turn.endedAt === null ? here : turn.endedAt >= at)
  return known.filter((one, index) => one.did || (running && index === known.length - 1))
}

/**
 * A Seat's turns as its `ran`: the models they did work on, once each and the
 * last one last, and the time they worked. Time is null where any turn's is
 * unknown — one the desk never saw end, or any turn of a Seat older than this
 * record. `at` reads it as of then (`countedOn`).
 */
export const ranOf = (
  seat: Pick<SeatRecord, 'recordsTurns' | 'restored'>,
  turns: readonly SeatTurn[],
  running: (turn: SeatTurn) => boolean = () => false,
  at?: number,
): SeatRan | undefined => {
  if (turns.length === 0 && (!seat.recordsTurns || seat.restored)) return undefined
  const on = new Map<string, SeatRunningOn>()
  let workedMs: number | null = seat.recordsTurns ? 0 : null
  let runningSince: number | undefined
  for (const turn of [...turns].sort((a, b) => a.startedAt - b.startedAt)) {
    for (const { model, effort } of countedOn(turn, at, running(turn))) {
      const key = JSON.stringify([model, effort])
      on.delete(key)
      on.set(key, { model, effort })
    }
    if (turn.endedAt === null && running(turn)) runningSince = turn.startedAt
    else if (workedMs !== null) workedMs = turn.workedMs === null ? null : workedMs + turn.workedMs
  }
  return { on: [...on.values()], workedMs, ...(runningSince === undefined ? {} : { runningSince }) }
}

/** One line of a store, as this build reads it. */
export type StoredLine =
  | { readonly type: 'play'; readonly record: PlayEvent }
  | { readonly type: 'seat'; readonly record: SeatOpening }
  | { readonly type: 'seat-closed'; readonly closing: SeatClosing }
  | { readonly type: 'seat-consult'; readonly consult: SeatConsult }
  | { readonly type: 'seat-turn'; readonly turn: SeatTurn }
  | { readonly type: 'evidence'; readonly record: EvidenceRecord }

/** A new record's id. */
export const mintId = (): string => randomUUID()

/** A full commit id: 40 hex characters, or 64 in a SHA-256 repository. Lower case, as git prints it. */
export const isSha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= TEXT_LIMIT
const isFilled = (value: unknown): value is string => isText(value) && value.trim() !== ''
const isId = (value: unknown): value is string => isFilled(value) && value.length <= ID_LIMIT
const isListOf = (value: unknown, limit: number, read: (value: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length <= limit && value.every(read)
const isInteger = (value: unknown): value is number => Number.isInteger(value)
const isCount = (value: unknown): value is number => isInteger(value) && value >= 0
const isTime = (value: unknown): value is number => Number.isFinite(value) && (value as number) >= 0
const orNull = <T>(value: unknown, read: (value: unknown) => value is T): value is T | null =>
  value === null || read(value)
const optionalNull = <T>(value: unknown, read: (value: unknown) => value is T): value is T | null | undefined =>
  value === undefined || value === null || read(value)

const LEVELS = new Set(['read', 'edit', 'publish', 'merge'])
const HOLDS = new Set(['held', 'asked'])
const PERMISSIONS = new Set(['read', 'publish', 'merge'])
const ORIGINS = new Set(['project', 'user', 'builtin'])

const isCeiling = (value: unknown): value is SeatCeiling =>
  isRecord(value) && LEVELS.has(value['level'] as string) && HOLDS.has(value['hold'] as string)

/** Either generation of a standing order, as it said itself — and nothing that is neither. */
const isStanding = (value: unknown): value is StandingOrder =>
  isRecord(value) &&
  (value['kind'] === 'unknown' ||
    (value['kind'] === 'permission' && PERMISSIONS.has(value['permission'] as string)) ||
    (value['kind'] === 'ceiling' && LEVELS.has(value['level'] as string)))

const isRestored = (value: unknown): value is Restored => isRecord(value) && isTime(value['at'])

const isSeat = (value: unknown): boolean =>
  isRecord(value) &&
  isFilled(value['runtime']) &&
  optionalNull(value['model'], isText) &&
  optionalNull(value['effort'], isText) &&
  (value['thinking'] === undefined || typeof value['thinking'] === 'boolean')

/**
 * A candidate passed over, as far as a record needs to trust it: the words a
 * surface shows and the state. Its reason and fix are drawn only after a
 * surface reads them by kind, so a kind this build does not know is shown as
 * no reason rather than refused.
 */
const isCandidate = (value: unknown): value is SeatCandidate =>
  isRecord(value) && isSeat(value['seat']) && isText(value['label']) && isText(value['runtimeName']) && isText(value['state'])

/** The opening of a Seat, or null when the line does not hold one this build can read. */
export const seatOpeningOf = (value: unknown): SeatOpening | null => {
  if (!isRecord(value)) return null
  const agent = value['agent']
  const checkout = value['checkout']
  const session = value['session']
  const ok =
    isId(value['id']) &&
    (agent === null ||
      (isRecord(agent) && isId(agent['id']) && isText(agent['name']) && ORIGINS.has(agent['origin'] as string))) &&
    orNull(value['briefDigest'], isId) &&
    (value['runtimeServers'] === undefined || (
      isListOf(value['runtimeServers'], 64, isNativeServerName) &&
      new Set(value['runtimeServers'] as string[]).size === (value['runtimeServers'] as string[]).length
    )) &&
    isSeat(value['seat']) &&
    isText(value['seatLabel']) &&
    isListOf(value['passedOver'], PASSED_OVER_LIMIT, isCandidate) &&
    // The seam with phase 3: the standing order in either generation's words,
    // and the ceiling it ran under — present on every record, null until phase 3.
    isStanding(value['standing']) &&
    'ceiling' in value &&
    orNull(value['ceiling'], isCeiling) &&
    isRecord(checkout) &&
    isFilled(checkout['cwd']) &&
    isFilled(checkout['project']) &&
    orNull(checkout['branch'], isFilled) &&
    orNull(checkout['head'], isSha) &&
    isRecord(session) &&
    isFilled(session['runtime']) &&
    isFilled(session['sessionId']) &&
    orNull(value['board'], isFilled) &&
    orNull(value['role'], isFilled) &&
    isTime(value['openedAt']) &&
    (value['recordsTurns'] === undefined || value['recordsTurns'] === true) &&
    optionalNull(value['restored'], isRestored)
  return ok ? (value as unknown as SeatOpening) : null
}

export const seatClosingOf = (value: unknown): SeatClosing | null =>
  isRecord(value) && isId(value['seat']) && isTime(value['at']) && isFilled(value['why'])
    ? (value as unknown as SeatClosing)
    : null

const isUsd = (value: unknown): value is number => Number.isFinite(value) && (value as number) >= 0

const storedConsultUsage = (value: unknown): ConsultUsage | null =>
  isRecord(value) && orNull(value['model'], isId) && isUsd(value['usd']) && (value['basis'] === 'vendorMetered' || value['basis'] === 'listPrice') &&
  isCount(value['input']) && isCount(value['output']) && isCount(value['cacheRead']) && orNull(value['cacheWrite'], isCount)
    ? {
        model: value['model'] as string | null, usd: value['usd'] as number, basis: value['basis'] as ConsultUsage['basis'],
        input: value['input'] as number, output: value['output'] as number, cacheRead: value['cacheRead'] as number, cacheWrite: value['cacheWrite'] as number | null,
      }
    : null

export const seatConsultOf = (value: unknown): SeatConsult | null => {
  if (!isRecord(value) || !isId(value['seat']) || !Number.isSafeInteger(value['n']) || (value['n'] as number) < 1 ||
    !isId(value['runtime']) || !isId(value['sessionId']) || !isTime(value['openedAt'])) return null
  const opening = { seat: value['seat'] as string, n: value['n'] as number, runtime: value['runtime'] as string, sessionId: value['sessionId'] as string, openedAt: value['openedAt'] as number }
  if (value['closedAt'] === null) return value['usage'] === undefined ? { ...opening, closedAt: null } : null
  if (!isTime(value['closedAt']) || (value['closedAt'] as number) < opening.openedAt) return null
  const usage = value['usage'] === null || value['usage'] === undefined ? null : storedConsultUsage(value['usage'])
  if (usage === null && value['usage'] !== null && value['usage'] !== undefined) return null
  return { ...opening, closedAt: value['closedAt'] as number, usage }
}

const CHECK_STATES = new Set(['pending', 'passed', 'failed', 'skipped', 'cancelled'])
const isCheckRun = (value: unknown): value is CheckRun =>
  isRecord(value) && isText(value['name']) && CHECK_STATES.has(value['state'] as string) && orNull(value['url'], isText)

const isReviewTarget = (value: unknown): boolean => {
  if (!isRecord(value) || typeof value['repository'] !== 'string' || !isInteger(value['number']) || value['number'] < 1 ||
      !isSha(value['head']) || !isSha(value['baseTip']) || typeof value['baseRef'] !== 'string' || !isRevisionName(value['baseRef'])) return false
  try { return canonicalRepository(value['repository']) === value['repository'] } catch { return false }
}

/** One fact, by kind. A kind this build does not know is not a fact it can read. */
export const factOf = (value: unknown): Evidence | null => {
  if (!isRecord(value)) return null
  const ok = (() => {
    switch (value['kind']) {
      case 'check':
        return (
          isFilled(value['name']) &&
          typeof value['run'] === 'string' &&
          value['run'].trim() !== '' &&
          value['run'].length <= RUN_LIMIT &&
          orNull(value['exit'], isInteger) &&
          typeof value['timedOut'] === 'boolean' &&
          isSha(value['at']) &&
          (value['digest'] === undefined || isSha(value['digest'])) &&
          (value['counted'] === undefined || typeof value['counted'] === 'boolean') &&
          (value['advisory'] === undefined || (value['advisory'] === true && value['counted'] === false)) &&
          typeof value['dirty'] === 'boolean' &&
          typeof value['tail'] === 'string' &&
          value['tail'].length <= TAIL_LIMIT
        )
      case 'ci':
        return isListOf(value['checks'], CI_LIMIT, isCheckRun) && isSha(value['at'])
      case 'review':
        return (
          isFilled(value['verdict']) &&
          isId(value['by']) &&
          isSha(value['at']) &&
          (value['against'] === undefined || isListOf(value['against'], AGAINST_LIMIT, isSha)) &&
          (value['reviewTarget'] === undefined || isReviewTarget(value['reviewTarget']) && (value['reviewTarget'] as { head: string }).head === value['at'])
        )
      case 'pr':
        return (
          isCount(value['number']) &&
          isSha(value['head']) &&
          ['open', 'merged', 'closed'].includes(value['state'] as string) &&
          orNull(value['url'], isText)
        )
      case 'diff':
        return (
          isCount(value['files']) &&
          isCount(value['added']) &&
          isCount(value['removed']) &&
          isSha(value['from']) &&
          isSha(value['to']) &&
          (value['commits'] === undefined || isListOf(value['commits'], COUNTED_COMMITS, isSha)) &&
          (value['dirty'] === undefined || typeof value['dirty'] === 'boolean')
        )
      case 'finding':
        return (
          isId(value['id']) && ['open', 'repaired', 'withdrawn'].includes(value['state'] as string) && isSha(value['at'])
        )
      case 'spend':
        return Number.isFinite(value['usd']) && isCount(value['turns']) && typeof value['exact'] === 'boolean'
      default:
        return false
    }
  })()
  return ok ? (value as unknown as Evidence) : null
}

// ------------------------------------------------------------------ findings

/** The only version of finding metadata this build writes and reads. A later one is counted unreadable. */
export const FINDING_VERSION = 1
/** A finding's title, and any other finding text: a note, a body. */
export const FINDING_TITLE_LIMIT = 200
export const FINDING_TEXT_LIMIT = 4_096

const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}
const isPositive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0
const isFindingId = (value: unknown): value is string => isId(value) && value.startsWith('finding-')
const isBoundedText = (value: unknown, limit: number): value is string => typeof value === 'string' && value.length <= limit

/** A repository-relative path: forward slashes, no empty, `.` or `..` part, no drive, no NUL. */
export const isRelativePath = (value: unknown): value is string => {
  if (!isFilled(value) || value.includes('\0') || value.includes('\\') || /^[A-Za-z]:/.test(value) || value.startsWith('/')) return false
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

const isAnchor = (value: unknown): boolean =>
  isRecord(value) && hasExactly(value, ['path', 'line', 'side']) && isRelativePath(value['path']) &&
  isPositive(value['line']) && (value['side'] === 'LEFT' || value['side'] === 'RIGHT')

const isPost = (value: unknown): boolean =>
  isRecord(value) && hasExactly(value, ['repo', 'pr', 'comment', 'kind', 'url', 'operation']) &&
  isFilled(value['repo']) && isPositive(value['pr']) && isPositive(value['comment']) &&
  (value['kind'] === 'review-comment' || value['kind'] === 'issue-comment') &&
  isFilled(value['url']) && isId(value['operation'])

const FINDING_STATES = new Set(['open', 'repaired', 'withdrawn'])
const CATEGORIES = new Set(['ordinary', 'regression', 'security'])

const isFindingEvent = (value: unknown): boolean => {
  if (!isRecord(value)) return false
  switch (value['kind']) {
    case 'raise':
      return hasExactly(value, ['kind', 'title', 'body', 'category', 'blocking', 'related', 'anchor']) &&
        isFilled(value['title']) && (value['title'] as string).length <= FINDING_TITLE_LIMIT &&
        isBoundedText(value['body'], FINDING_TEXT_LIMIT) && CATEGORIES.has(value['category'] as string) &&
        typeof value['blocking'] === 'boolean' && orNull(value['related'], isFindingId) &&
        (value['anchor'] === null || isAnchor(value['anchor']))
    case 'repair':
      return hasExactly(value, ['kind', 'note']) && isBoundedText(value['note'], FINDING_TEXT_LIMIT)
    case 'verdict':
      return hasExactly(value, ['kind', 'state', 'note', 'by']) && FINDING_STATES.has(value['state'] as string) &&
        isBoundedText(value['note'], FINDING_TEXT_LIMIT) && (value['by'] === 'seat' || value['by'] === 'person')
    case 'carry':
      return hasExactly(value, ['kind', 'from', 'receipt', 'to']) && isId(value['from']) && isId(value['receipt']) && isId(value['to'])
    case 'post':
      return hasExactly(value, ['kind', 'location']) && isPost(value['location'])
    default:
      return false
  }
}

const isOrigin = (value: unknown): boolean =>
  isRecord(value) && hasExactly(value, ['goal', 'run', 'round', 'card', 'seat', 'at']) &&
  isId(value['goal']) && isId(value['run']) && isPositive(value['round']) && isPositive(value['card']) &&
  isId(value['seat']) && isSha(value['at'])

/**
 * A finding event's metadata, checked against the record it rides on: only
 * on a `finding` fact, exactly the keys its version says, bounded, with the
 * fact's state what the event says it is (a raise is open, a repair claims
 * repaired, a verdict is its own state) and phase 4's `posted` present on a
 * post — agreeing with where it says it posted — and on nothing else. Carry
 * and post keep the preceding state, which only the fold can check.
 */
const findingDetailFits = (detail: unknown, record: Record<string, unknown>): boolean => {
  if (!isRecord(detail) || detail['version'] !== FINDING_VERSION) return false
  if (!hasExactly(detail, ['version', 'sequence', 'operation', 'origin', 'event'])) return false
  if (!isPositive(detail['sequence']) || !isId(detail['operation']) || !isOrigin(detail['origin']) || !isFindingEvent(detail['event'])) return false
  const fact = record['fact'] as Record<string, unknown>
  if (fact['kind'] !== 'finding' || !isFindingId(fact['id'])) return false
  if (!Number.isSafeInteger(record['observedAt'])) return false
  const event = detail['event'] as Record<string, unknown>
  if (event['kind'] === 'raise' && (fact['state'] !== 'open' || detail['sequence'] !== 1)) return false
  if (event['kind'] !== 'raise' && detail['sequence'] === 1) return false
  if (event['kind'] === 'repair' && fact['state'] !== 'repaired') return false
  if (event['kind'] === 'verdict' && fact['state'] !== event['state']) return false
  const posted = record['posted']
  if (event['kind'] === 'post') {
    const location = event['location'] as Record<string, unknown>
    return isRecord(posted) && posted['pr'] === location['pr'] && posted['comment'] === location['comment']
  }
  return posted === undefined || posted === null
}

/**
 * A trigger firing's observation metadata, checked against the fact it rides
 * on: exactly its three keys, the firing's 64-hex key, and a part that names
 * the fact's own kind — a `pr` part on a pull-request fact, a `ci` part on a
 * CI fact, and nothing on any other kind.
 */
const intakeFits = (intake: unknown, record: Record<string, unknown>): boolean => {
  if (!isRecord(intake) || !hasExactly(intake, ['firing', 'part', 'goal'])) return false
  if (typeof intake['firing'] !== 'string' || !/^[0-9a-f]{64}$/.test(intake['firing']) || !isId(intake['goal'])) return false
  const kind = (record['fact'] as Record<string, unknown>)['kind']
  return (intake['part'] === 'pr' && kind === 'pr') || (intake['part'] === 'ci' && kind === 'ci')
}

export const evidenceRecordOf = (value: unknown): EvidenceRecord | null => {
  if (!isRecord(value)) return null
  const card = value['card']
  const checkout = value['checkout']
  const posted = value['posted']
  const finding = value['finding']
  const ok =
    isId(value['id']) &&
    factOf(value['fact']) !== null &&
    (card === undefined || card === null || (isRecord(card) && isId(card['board']) && isCount(card['id']))) &&
    (checkout === undefined ||
      checkout === null ||
      (isRecord(checkout) && isFilled(checkout['cwd']) && orNull(checkout['branch'], isFilled))) &&
    optionalNull(value['seat'], isId) &&
    optionalNull(value['round'], isCount) &&
    isTime(value['observedAt']) &&
    (posted === undefined || posted === null || (isRecord(posted) && isCount(posted['pr']) && isCount(posted['comment']))) &&
    optionalNull(value['restored'], isRestored) &&
    // Phase 7: a finding event's metadata, or none. Metadata a later build wrote in another version is not read.
    (finding === undefined || finding === null || findingDetailFits(finding, value)) &&
    // Phase 8: which trigger firing observed it, or none.
    (value['intake'] === undefined || value['intake'] === null || intakeFits(value['intake'], value))
  return ok ? (value as unknown as EvidenceRecord) : null
}

/** A card an unreadable line named, and which Goal it belongs to — the two evidence needs to name it safely. */
export interface CardHint {
  readonly board: string
  readonly id: number
}

/**
 * The card an evidence line names, read as loosely as a person hunting for a
 * bad line needs — never the validation `evidenceRecordOf` requires. A line
 * `lineOf` refuses whole (a UUID where `against` wants a SHA, a field over
 * its limit) still shaped its outer envelope and its `card`, so a person can
 * be told which card's review to redo instead of only how many lines were
 * skipped. The evidence file holds every Goal of a project, and card numbers
 * restart at #1 in each one, so the board is part of the hint too — naming a
 * card without it could name a different Goal's card by coincidence of
 * number. Null when even that much cannot be read, or when the line names no
 * board at all.
 */
export const cardHintOf = (value: unknown): CardHint | null => {
  if (!isRecord(value) || value['type'] !== 'evidence') return null
  const record = value['record']
  if (!isRecord(record)) return null
  const card = record['card']
  return isRecord(card) && isFilled(card['board']) && isCount(card['id'])
    ? { board: card['board'] as string, id: card['id'] as number }
    : null
}

/**
 * One stored line, parsed and checked where it is read, or null when this
 * build cannot read it there: a Seat's lines belong to the seats file, facts
 * to the evidence file, and a Seat's opening to the project its checkout
 * belongs to. The store reads with this, and so does a restore.
 */
export const lineOf = (value: unknown, where: LineWhere): StoredLine | null => {
  if (!isRecord(value) || value['v'] !== LINE_VERSION) return null
  switch (value['type']) {
    case 'play':
      return where.file === 'play' && validPlay(value['record']) ? { type: 'play', record: value['record'] } : null
    case 'seat': {
      if (where.file !== 'seats') return null
      const record = seatOpeningOf(value['record'])
      return record && sameCanonicalPath(record.checkout.project, where.project) ? { type: 'seat', record } : null
    }
    case 'seat-closed': {
      if (where.file !== 'seats') return null
      const closing = seatClosingOf(value['closing'])
      return closing ? { type: 'seat-closed', closing } : null
    }
    case 'seat-consult': {
      if (where.file !== 'seats') return null
      const consult = seatConsultOf(value['consult'])
      return consult ? { type: 'seat-consult', consult } : null
    }
    case 'seat-turn': {
      if (where.file !== 'seats') return null
      const turn = seatTurnOf(value['turn'])
      return turn ? { type: 'seat-turn', turn } : null
    }
    case 'evidence': {
      if (where.file !== 'evidence') return null
      const record = evidenceRecordOf(value['record'])
      return record ? { type: 'evidence', record } : null
    }
    default:
      return null
  }
}

/** A line as it is written: one JSON object and a line feed. */
export const lineText = (line: StoredLine): string => `${JSON.stringify({ v: LINE_VERSION, ...line })}\n`

/** The id a stored line is known by, for a restore that must not write one twice. */
export const idOfLine = (line: StoredLine): string =>
  line.type === 'seat-closed' ? `closed:${line.closing.seat}`
    : line.type === 'seat-consult' ? `${line.consult.closedAt === null ? 'consult' : 'consult-closed'}:${line.consult.runtime}:${line.consult.sessionId}`
      : line.type === 'seat-turn' ? `${line.turn.endedAt === null ? `turn-${told(line.turn)}` : 'turn-ended'}:${line.turn.seat}:${line.turn.turn}`
        : line.record.id

/**
 * Every Seat, with how it ended and what its turns ran on. A second closing of
 * the same seat changes nothing: the first one is when the desk let it go. No
 * turn read here is known to be running; the desk's own book knows that.
 */
export const foldSeats = (lines: readonly StoredLine[]): SeatRecord[] => {
  const closings = new Map<string, SeatClosing>()
  for (const line of lines) {
    if (line.type === 'seat-closed' && !closings.has(line.closing.seat)) closings.set(line.closing.seat, line.closing)
  }
  const turns = new Map<string, Map<string, SeatTurn>>()
  for (const line of lines) {
    if (line.type !== 'seat-turn') continue
    const held = turns.get(line.turn.seat) ?? new Map<string, SeatTurn>()
    foldTurn(held, line.turn)
    turns.set(line.turn.seat, held)
  }
  const seen = new Set<string>()
  const out: SeatRecord[] = []
  for (const line of lines) {
    if (line.type !== 'seat' || seen.has(line.record.id)) continue
    seen.add(line.record.id)
    const closing = closings.get(line.record.id)
    const ran = ranOf(line.record, [...turns.get(line.record.id)?.values() ?? []])
    out.push({ ...line.record, ...(ran ? { ran } : {}), closed: closing ? { at: closing.at, why: closing.why } : null })
  }
  return out
}

/**
 * What makes two facts about one card the same question: a check by name, a
 * review by Seat and revision, a finding by id, and other facts by kind.
 */
export const factKey = (fact: Evidence): string => {
  switch (fact.kind) {
    case 'check':
      return `check:${fact.name}`
    case 'review':
      return `review:${fact.by}:${fact.at}`
    case 'finding':
      return `finding:${fact.id}`
    default:
      return fact.kind
  }
}

/**
 * A project's run record: what happened there, newest first.
 *
 * One ledger per project, read-only to everyone. The plugin jobs that ended
 * there, with the commit each ran at and what it made, by reference; every
 * answer to a step a plugin waited on, with who gave it; every outcome that
 * left the machine through the desk's forge record; and, for each turn the
 * desk saw run, the files the agent delivered and the files it changed.
 *
 * It is a view. Answers and publications are read from the records that
 * already keep them (the consent record and the git record); jobs, turns and
 * deliveries, which had no home of their own, go into one small append-only
 * log per project. Nothing rewrites or removes an entry through any API.
 *
 * A project is its repository's main checkout, so every linked worktree of
 * one repository shares one record; a folder outside git is its own project.
 */

import type { ConsentAnsweredBy, ConsentMode, ConsentRecordEntry } from './plugin-actions.js'
import type { PluginJobStarter, PluginJobState } from './plugin-jobs.js'
import { arrayOf, isNumber, isObject, isString, literalUnion, optional, ValidationError, type Validator } from './validate.js'

export const RUN_RECORD_KINDS = ['job', 'consent', 'publication', 'delivered', 'turn'] as const
export type RunRecordKind = (typeof RUN_RECORD_KINDS)[number]

/** Bounds on what one entry and one read carry. */
export const RUN_RECORD_LIMITS = {
  /** Entries in one read when the reader names no limit. */
  defaultRead: 100,
  /** The most entries one read returns. */
  read: 500,
  /** The files one turn's entry names; the rest are counted. */
  changedFiles: 500,
  /** The files one delivery may name. */
  deliveredFiles: 20,
  /** The longest path an entry keeps. */
  pathChars: 1024,
} as const

/** A conversation's turn, as the desk knows it. */
export interface RunRecordTurnRef {
  readonly runtime: string
  readonly sessionId: string
  readonly turnId: string
}

interface RunRecordBase {
  /** Epoch milliseconds. */
  readonly at: number
}

/** A plugin job that ended in this project. */
export interface RunRecordJob extends RunRecordBase {
  readonly kind: 'job'
  readonly job: string
  readonly plugin: string
  /** The kind the plugin defined. */
  readonly jobKind: string
  readonly title: string
  readonly state: PluginJobState
  readonly startedBy: PluginJobStarter
  /** The commit checked out where it ran, when it started; null when the desk could not read one. */
  readonly commit: string | null
  /** What it made, as `artifact:<id>` references. */
  readonly artifacts: readonly string[]
  readonly error?: string
  readonly conversation?: { readonly runtime: string; readonly sessionId: string }
  readonly startedAt?: number
}

/** An answer to a step a plugin waited on, from the consent record. */
export interface RunRecordConsent extends RunRecordBase {
  readonly kind: 'consent'
  readonly plugin: string
  /** Null for a tool that asks before every call without naming an action. */
  readonly action: string | null
  readonly sentence: string
  readonly mode: ConsentMode
  readonly answer: ConsentRecordEntry['answer']
  readonly by: ConsentAnsweredBy
  readonly reason?: string
  readonly conversation?: { readonly runtime: string; readonly sessionId: string }
}

/** Something the desk published from this project, from the git record. */
export interface RunRecordPublication extends RunRecordBase {
  readonly kind: 'publication'
  /** `push`, `pr.create`, `pr.merge`, `pr.comment` and the rest of the git record's verbs. */
  readonly op: string
  /** Where it went: the repository on the forge, `owner/name`. */
  readonly repository: string
  readonly branch?: string
  readonly number?: number
  readonly sha?: string
  /** `ok`; `observed-merged` for a merge seen landed; `unknown` for a merge whose end the desk could not see. */
  readonly outcome: 'ok' | 'observed-merged' | 'unknown'
  /** Who asked: the person, a conversation, or a Lead goal. */
  readonly by: 'person' | 'session' | 'lead-goal'
  readonly conversation?: { readonly runtime: string; readonly sessionId: string }
  /** Who said yes to it, when anyone had to. */
  readonly approval: { readonly by: 'person' | 'standing' | 'ceiling' | 'steered'; readonly at?: number } | null
}

/** One file an agent delivered: a project file, kept by the desk as an artifact of the turn. */
export interface RunRecordFile {
  /** Relative to the checkout the turn worked in, with `/` between folders. */
  readonly path: string
  readonly artifact: string
  readonly size: number
  readonly sha256: string
}

/** The finished files a turn delivered. */
export interface RunRecordDelivered extends RunRecordBase {
  readonly kind: 'delivered'
  readonly turn: RunRecordTurnRef
  readonly commit: string | null
  readonly files: readonly RunRecordFile[]
}

/** How the agent said it changed a file. */
export type RunRecordChange = 'add' | 'delete' | 'update' | 'move'

/** The files a turn changed, as its agent reported them. */
export interface RunRecordTurn extends RunRecordBase {
  readonly kind: 'turn'
  readonly turn: RunRecordTurnRef
  /** Relative to the checkout the turn worked in. A move names where the file went, and `from`. */
  readonly changed: readonly { readonly path: string; readonly change: RunRecordChange; readonly from?: string }[]
  /** Changes past the ones listed. */
  readonly more?: number
  /** Changes the agent reported outside the checkout; their paths are not kept. */
  readonly outside?: number
}

export type RunRecordEntry = RunRecordJob | RunRecordConsent | RunRecordPublication | RunRecordDelivered | RunRecordTurn

/** What a read asks for. Every field narrows; none widens. */
export interface RunRecordQuery {
  /** At most this many entries: `RUN_RECORD_LIMITS.defaultRead` when left out, never more than `read`. */
  readonly limit?: number
  /** Only entries older than this (epoch ms): the `at` of the last entry of the page before. */
  readonly before?: number
  readonly kinds?: readonly RunRecordKind[]
  /** Only one conversation's entries. */
  readonly sessionId?: string
  /** Only one turn's entries: what it delivered and what it changed. */
  readonly turnId?: string
}

export interface RunRecordView {
  /** The project's key: its repository's main checkout, or the folder itself outside git. */
  readonly project: string
  readonly entries: readonly RunRecordEntry[]
  /** True when older entries are left: read again with `before` set to the last entry's `at`. */
  readonly more: boolean
}

const fail = (path: string, message: string): never => { throw new ValidationError(path, message) }
const at = (path: string, key: string): string => (path ? `${path}.${key}` : key)
const QUERY_KEYS = ['limit', 'before', 'kinds', 'sessionId', 'turnId']

const id: Validator<string> = (value, path = '') => {
  const text = isString(value, path)
  return text.length > 0 && text.length <= 200 ? text : fail(path, 'expected an id of 1 to 200 characters')
}

/**
 * A query as a reader sent it, checked: a field this version does not know is
 * refused rather than ignored, so a filter is never silently dropped.
 */
export const parseRunRecordQuery: Validator<RunRecordQuery> = (value, path = '') => {
  if (value === undefined || value === null) return {}
  const source = isObject(value, path)
  for (const key of Object.keys(source)) if (!QUERY_KEYS.includes(key)) fail(path, `unexpected field ${key}`)
  const limit = optional(isNumber)(source['limit'], at(path, 'limit'))
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > RUN_RECORD_LIMITS.read)) {
    fail(at(path, 'limit'), `expected a whole number from 1 to ${RUN_RECORD_LIMITS.read}`)
  }
  const before = optional(isNumber)(source['before'], at(path, 'before'))
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 0)) fail(at(path, 'before'), 'expected epoch milliseconds')
  const kinds = optional(arrayOf(literalUnion(...RUN_RECORD_KINDS)))(source['kinds'], at(path, 'kinds'))
  if (kinds !== undefined && (kinds.length === 0 || kinds.length > RUN_RECORD_KINDS.length)) fail(at(path, 'kinds'), 'expected one to five kinds')
  const sessionId = optional(id)(source['sessionId'], at(path, 'sessionId'))
  const turnId = optional(id)(source['turnId'], at(path, 'turnId'))
  return {
    ...(limit !== undefined ? { limit } : {}),
    ...(before !== undefined ? { before } : {}),
    ...(kinds !== undefined ? { kinds: [...new Set(kinds)] } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(turnId !== undefined ? { turnId } : {}),
  }
}

/** The conversation an entry belongs to, when it names one. */
export const runRecordConversation = (entry: RunRecordEntry): string | undefined => {
  if (entry.kind === 'delivered' || entry.kind === 'turn') return entry.turn.sessionId
  return entry.conversation?.sessionId
}

/** Whether an entry is one a query asks for, apart from its limit. */
export const runRecordMatches = (entry: RunRecordEntry, query: RunRecordQuery): boolean => {
  if (query.before !== undefined && entry.at >= query.before) return false
  if (query.kinds !== undefined && !query.kinds.includes(entry.kind)) return false
  if (query.sessionId !== undefined && runRecordConversation(entry) !== query.sessionId) return false
  if (query.turnId !== undefined && !((entry.kind === 'delivered' || entry.kind === 'turn') && entry.turn.turnId === query.turnId)) return false
  return true
}

/**
 * One page of a project's entries, newest first. A page never ends between
 * two entries made in the same millisecond, so reading on with `before` set
 * to the last entry's `at` misses nothing: such a page may run a few entries
 * past its limit.
 */
export const runRecordPage = (project: string, entries: readonly RunRecordEntry[], query: RunRecordQuery): RunRecordView => {
  const limit = query.limit ?? RUN_RECORD_LIMITS.defaultRead
  const matching = entries.filter((entry) => runRecordMatches(entry, query))
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.at - a.entry.at || b.index - a.index)
    .map(({ entry }) => entry)
  let end = Math.min(limit, matching.length)
  while (end > 0 && end < matching.length && matching[end]!.at === matching[end - 1]!.at) end += 1
  return { project, entries: matching.slice(0, end), more: end < matching.length }
}

import { CEILING_LEVELS, narrower, reaches } from './ceiling.js'
import type { CeilingLevel } from './evidence.js'

/**
 * What HarnessDesk lets one conversation do, whatever its agent's own modes say. `null` (no grant) is not a permissive
 * grant: it means nothing was ever narrowed, and every check that reads a grant returns before doing anything.
 */
export type GrantLevel = CeilingLevel | 'any'
export interface CapabilityGrant {
  readonly v: 1
  readonly level: GrantLevel
  /** Folders it may change, as real paths; `'any'` is not narrowed. Lists never grow except by the person. */
  readonly write: 'any' | readonly string[]
  /** `'write'`: it may read only inside its write list. */
  readonly read: 'any' | 'write'
  /** Agent ids it may ask; `'any'` is not narrowed. */
  readonly delegate: 'any' | readonly string[]
  /** Phase A has one approver. */
  readonly approvers: readonly ['person']
}
export type GrantSource = 'person' | 'seat' | 'carried' | 'parent' | 'consult'

export interface GrantDimHold {
  readonly hold: 'held' | 'asked'
  readonly how: string | null
  readonly why: string | null
  /** The runtime also writes its temporary folders; the UI says so. */
  readonly temporary?: boolean
}

/** A conversation's grant as the host resolved it, with how each narrowed dimension is held. */
export interface GrantView {
  readonly grant: CapabilityGrant | null
  readonly source: 'none' | GrantSource
  /**
   * Whether the person may change it here: a chat's own or carried row, never a Seat's, and only a conversation the host has a
   * folder for, since every limit a person can set here is a list of the folders it may change. Limits a conversation already stores
   * may be cleared whatever folders it has, since a clear names none: such a conversation is editable with no folder to choose.
   */
  readonly editable: boolean
  /** Why it cannot be changed, where the host has a sentence for it that a person can act on. Never set while `editable`. */
  readonly reason?: string
  /**
   * The folders a person may choose to limit it to, as the real paths the host stores a list in: the folders the host itself gave the
   * conversation, a link followed, each once, the one it was opened in first. Never what its agent says it works in. A list that is
   * stored is read against these as they are spelled, and one of them that lies inside another is still its own entry. Set whenever
   * `editable`, and only then; empty where the limits it stores may be cleared and the host has no folder to offer.
   */
  readonly folders?: readonly string[]
  /** A helper not yet placed under the conversation that started it. */
  readonly pending: boolean
  readonly dims: { readonly level?: GrantDimHold; readonly write?: GrantDimHold }
}

const MAX_ENTRIES = 64
const APPROVERS = Object.freeze(['person']) as unknown as readonly ['person']
const frozen = <T>(items: readonly T[]): readonly T[] => Object.freeze([...items])

export const NO_LIMITS: CapabilityGrant = Object.freeze({ v: 1, level: 'any', write: 'any', read: 'any', delegate: 'any', approvers: APPROVERS })
/** A consult reads and asks nobody. Its write list stays `'any'`: a held read level already bars every write. */
export const CONSULT_GRANT: CapabilityGrant = Object.freeze({ ...NO_LIMITS, level: 'read', delegate: frozen<string>([]) })
/** What a stored grant that no longer parses reads as: the narrowest there is, never no grant. */
export const UNREADABLE_GRANT: CapabilityGrant = Object.freeze({ ...NO_LIMITS, level: 'read', write: frozen<string>([]), read: 'write', delegate: frozen<string>([]) })
export const grantOfCeiling = (level: CeilingLevel): CapabilityGrant => Object.freeze({ ...NO_LIMITS, level })

const trimmed = (path: string): string => (path.length > 1 ? path.replace(/\/+$/, '') || '/' : path)

export const within = (path: string, root: string): boolean => {
  if (!path.startsWith('/') || !root.startsWith('/')) return false
  const p = trimmed(path)
  const r = trimmed(root)
  return r === '/' || p === r || p.startsWith(`${r}/`)
}

const canonicalPaths = (paths: readonly string[]): readonly string[] => {
  const unique = [...new Set(paths.map(trimmed))]
  return frozen(unique.filter((p) => !unique.some((other) => other !== p && within(p, other))).sort())
}
const canonicalAgents = (agents: readonly string[]): readonly string[] => frozen([...new Set(agents)].sort())

const meetPaths = (a: readonly string[], b: readonly string[]): readonly string[] =>
  canonicalPaths([...a.filter((p) => b.some((r) => within(p, r))), ...b.filter((p) => a.some((r) => within(p, r)))])

export const meet = (a: CapabilityGrant, b: CapabilityGrant): CapabilityGrant => Object.freeze({
  v: 1,
  level: a.level === 'any' ? b.level : b.level === 'any' ? a.level : narrower(a.level, b.level),
  write: a.write === 'any'
    ? (b.write === 'any' ? 'any' : canonicalPaths(b.write))
    : (b.write === 'any' ? canonicalPaths(a.write) : meetPaths(a.write, b.write)),
  read: a.read === 'write' || b.read === 'write' ? 'write' : 'any',
  delegate: a.delegate === 'any'
    ? (b.delegate === 'any' ? 'any' : canonicalAgents(b.delegate))
    : (b.delegate === 'any' ? canonicalAgents(a.delegate) : canonicalAgents(a.delegate.filter((agent) => (b.delegate as readonly string[]).includes(agent)))),
  approvers: APPROVERS,
})

export const isNarrowed = (g: CapabilityGrant | null): boolean =>
  g !== null && (g.level !== 'any' || g.write !== 'any' || g.read !== 'any' || g.delegate !== 'any')

export const allowsWrite = (g: CapabilityGrant | null, path: string): boolean => {
  if (g === null || g.write === 'any') return true
  return g.write.some((root) => within(path, root))
}
export const allowsLevel = (g: CapabilityGrant | null, needed: CeilingLevel): boolean =>
  g === null || g.level === 'any' || reaches(g.level, needed)
export const allowsDelegate = (g: CapabilityGrant | null, agent: string): boolean =>
  g === null || g.delegate === 'any' || g.delegate.includes(agent)

const KEYS = new Set(['v', 'level', 'write', 'read', 'delegate', 'approvers'])
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const stringList = (value: unknown, ok: (item: string) => boolean): readonly string[] | null =>
  Array.isArray(value) && value.length <= MAX_ENTRIES && value.every((item) => typeof item === 'string' && ok(item)) ? value as string[] : null

/** A stored or sent grant, checked and put in canonical form; null when it is not a version 1 grant. */
export const parseGrant = (value: unknown): CapabilityGrant | null => {
  if (!isRecord(value) || Object.keys(value).some((key) => !KEYS.has(key)) || value['v'] !== 1) return null
  const level = value['level']
  if (level !== 'any' && !(typeof level === 'string' && (CEILING_LEVELS as readonly string[]).includes(level))) return null
  const writeList = value['write'] === 'any' ? null : stringList(value['write'], (p) => p.startsWith('/') && p.length <= 4096)
  if (value['write'] !== 'any' && writeList === null) return null
  if (value['read'] !== 'any' && value['read'] !== 'write') return null
  const delegateList = value['delegate'] === 'any' ? null : stringList(value['delegate'], (a) => a.length > 0 && a.length <= 200)
  if (value['delegate'] !== 'any' && delegateList === null) return null
  const approvers = value['approvers']
  if (!Array.isArray(approvers) || approvers.length !== 1 || approvers[0] !== 'person') return null
  return Object.freeze({
    v: 1,
    level: level as GrantLevel,
    write: writeList === null ? 'any' : canonicalPaths(writeList),
    read: value['read'] as 'any' | 'write',
    delegate: delegateList === null ? 'any' : canonicalAgents(delegateList),
    approvers: APPROVERS,
  })
}

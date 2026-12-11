import { CONSULT_GRANT, grantOfCeiling, isNarrowed, meet, type CapabilityGrant, type CeilingLevel, type GrantSource } from '@harnessdesk/protocol'

export interface At {
  readonly runtime: string
  readonly sessionId: string
}

export type GrantResolution =
  | { readonly kind: 'none' }
  /**
   * A chain that cannot be read to its top, in a runtime that stores a grant: a helper not yet placed under the conversation
   * that started it, or a chain cut short. What lies above may narrow what was read, so nothing is said of it.
   */
  | { readonly kind: 'pending' }
  | { readonly kind: 'grant'; readonly grant: CapabilityGrant; readonly source: GrantSource; readonly stored: boolean }

/** What the resolver reads; the host answers each from its one store for that kind. */
export interface GrantPort {
  consult(at: At): boolean
  seat(at: At): { readonly grant: CapabilityGrant | null; readonly level: CeilingLevel } | null
  flowSeat(at: At): CeilingLevel | null
  row(at: At): { readonly grant: CapabilityGrant; readonly source: 'person' | 'carried' } | null
  parent(at: At): At | null
  registered(at: At): boolean
  /** Whether a live conversation of this runtime holds a stored, narrowed grant. */
  narrowsAny(runtime: string): boolean
  /** Whether any grant is stored in this runtime, a conversation's row or a Seat's, whether or not that conversation is live. */
  grantedIn(runtime: string): boolean
  /**
   * Whether a conversation nothing places could be under one that holds a limit. What started a helper is a conversation that is live,
   * so only a live one says so: one that holds a stored limit that narrows, or whose own limits cannot be read to their top, for what
   * lies above it may narrow what it started. A limit stored for a conversation that is not live, and one nobody holds, says nothing.
   * Where no grant is stored in the runtime, none does.
   */
  mayLimitUnplaced(runtime: string): boolean
}

export const MAX_GRANT_DEPTH = 8

export interface Own { readonly grant: CapabilityGrant; readonly source: GrantSource; readonly stored: boolean }

/**
 * What a conversation was opened with, apart from anything stored on it by a person and anything above it: a consult, a Seat or a
 * Flow seat, in that order. These keep the limits they were opened with, and held them before a grant could be stored at all.
 */
export const openedGrant = (port: GrantPort, at: At): Own | null => {
  if (port.consult(at)) return { grant: CONSULT_GRANT, source: 'consult', stored: false }
  const seat = port.seat(at)
  if (seat) return { grant: seat.grant ?? grantOfCeiling(seat.level), source: 'seat', stored: seat.grant !== null }
  const flow = port.flowSeat(at)
  return flow ? { grant: grantOfCeiling(flow), source: 'seat', stored: false } : null
}

/**
 * The one precedence rule: what it was opened with, narrowed by the row. A consult, a Seat and a Flow seat keep the limits they were
 * opened with whatever a row says, so a row stored for one is met with them and can only take more away: a person's, stored before it
 * was seated, or the one a conversation it was recorded under left it when that conversation was deleted. It reads as what it was
 * opened with, as it does when a conversation above narrows it, and it holds a stored limit, as any row is.
 */
const ownGrant = (port: GrantPort, at: At): Own | null => {
  const opened = openedGrant(port, at)
  const row = port.row(at)
  if (opened) return row ? { grant: meet(opened.grant, row.grant), source: opened.source, stored: true } : opened
  return row ? { grant: row.grant, source: row.source, stored: true } : null
}

export const resolveGrant = (port: GrantPort, at: At): GrantResolution => {
  let grant: CapabilityGrant | null = null
  let source: GrantSource | null = null
  let stored = false
  const seen = new Set<string>()
  let cursor: At | null = at
  for (let depth = 0; cursor !== null; depth += 1) {
    const key = `${cursor.runtime}\u0000${cursor.sessionId}`
    const loop = seen.has(key)
    if (depth > MAX_GRANT_DEPTH || loop) {
      // A chain that cannot be read to its end takes away no limit that nothing stored put there: what a Seat, a Flow seat or a
      // consult is held to is its own, and was before a grant could be stored at all. Only a stored grant, which what lies
      // above may narrow further, is left open. A loop leaves nothing unread: every conversation in it was met. A chain cut short
      // of its top does, and a grant stored beyond the cut may narrow what was read. Which conversation holds it, live or not, is
      // not known there, so a runtime that stores a grant anywhere reads as pending, whatever was met on the way.
      if (grant !== null && !stored && (loop || !port.grantedIn(at.runtime))) return { kind: 'grant', grant, source: source ?? 'parent', stored: false }
      return isNarrowed(grant) || port.narrowsAny(at.runtime) || (!loop && port.grantedIn(at.runtime)) ? { kind: 'pending' } : { kind: 'none' }
    }
    seen.add(key)
    const own = ownGrant(port, cursor)
    if (own) {
      grant = grant === null ? own.grant : meet(grant, own.grant)
      source ??= cursor === at ? own.source : 'parent'
      stored ||= own.stored
    }
    const parent = port.parent(cursor)
    // A conversation nobody placed may be under a conversation that holds a limit. For the one asked of, what started it is a conversation
    // that is live, so only a live one that holds a limit, or cannot be read to its top, makes it pending (`mayLimitUnplaced`): a limit
    // stored for a conversation nothing holds live is none of its business, and a helper of a conversation with no limit is none. One
    // that the chain names above another was recorded as its place and the desk has none for it, and what started it is not known to be
    // live or not, so a runtime that stores a grant anywhere cannot say that it is under none.
    if (parent === null && own === null && !port.registered(cursor) && (depth === 0 ? port.mayLimitUnplaced(cursor.runtime) : port.grantedIn(cursor.runtime))) return { kind: 'pending' }
    cursor = parent
  }
  return grant === null ? { kind: 'none' } : { kind: 'grant', grant, source: source ?? 'parent', stored }
}

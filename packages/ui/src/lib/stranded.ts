/**
 * Why a claim nobody is renewing is stuck, said so a person can act on it.
 *
 * "Stranded" is the host's word (`#stranded` in server/team.ts): the lease has
 * run out and the holder is no longer a live peer. Printed as it was — a
 * "stranded 23h" chip, a Teams card reading "Needs your attention" — it told a
 * tester nothing, on a card whose agent was signed out on the Mac. The cause
 * is read from facts the window already holds, most particular first: the
 * claim's own seat was closed, its agent is not on this desk, the agent is
 * signed out, out of its plan window or unavailable, and only then the plain
 * fact the host has, that the conversation holding it is not open. Whatever
 * the cause, the person's move is the board's existing Take it back, after
 * which the card can be given to another agent.
 *
 * Agent names come from `RuntimeInfo.presentation`, never a runtime id.
 */
import type { Intent, RuntimeInfo, SeatRecord } from '@harnessdesk/protocol'
import type { Readiness } from './readiness'

export type StrandedCause = 'seat-closed' | 'missing' | 'signed-out' | 'limit' | 'unavailable' | 'not-open'

type Claim = NonNullable<Intent['claim']>

export interface StrandedView {
  readonly runtimes: readonly RuntimeInfo[]
  /** The agent's readiness as the window reads it (`readinessOfRuntime`). */
  readonly readiness: (runtime: RuntimeInfo) => Readiness
  /** Seats the Team has had, open and closed. */
  readonly seats: readonly Pick<SeatRecord, 'session' | 'closed'>[]
}

/** A card claimed by a holder nobody has heard from, with what keeps that holder off it. */
export interface StrandedCard {
  readonly card: number
  readonly title: string
  /** When the lease ran out. */
  readonly since: number
  readonly cause: StrandedCause
  /** The holder's agent as the desk presents it; null when this desk does not have it. */
  readonly agent: string | null
}

/** What the window can see keeping a claim's holder off its card; null when nothing it holds says so. */
export const holderBlocked = (claim: Claim, view: StrandedView): Exclude<StrandedCause, 'not-open'> | null => {
  const same = (seat: Pick<SeatRecord, 'session'>) => seat.session.runtime === claim.runtime && seat.session.sessionId === claim.sessionId
  if (view.seats.some(seat => seat.closed != null && same(seat)) && !view.seats.some(seat => seat.closed == null && same(seat))) return 'seat-closed'
  const runtime = view.runtimes.find(one => one.id === claim.runtime)
  if (!runtime) return 'missing'
  const state = view.readiness(runtime)
  return state === 'signin' ? 'signed-out' : state === 'limit' ? 'limit' : state === 'broken' || state === 'missing' ? 'unavailable' : null
}

export const strandedCause = (claim: Claim, view: StrandedView): StrandedCause => holderBlocked(claim, view) ?? 'not-open'

export const strandedAgent = (claim: Claim, view: Pick<StrandedView, 'runtimes'>): string | null =>
  view.runtimes.find(one => one.id === claim.runtime)?.presentation.name ?? null

/**
 * Claimed cards whose lease has run out and whose holder is not working on them.
 *
 * `live` is the host's own peer answer (`here`), the test `#stranded` makes.
 * Without one (`null`, a surface that has not asked) only a cause the window
 * can see counts, because an overdue lease alone is also an agent that is
 * simply still thinking.
 */
export const strandedCards = (
  intents: readonly Intent[],
  now: number,
  view: StrandedView,
  live: ((claim: Claim) => boolean) | null,
): StrandedCard[] => intents.flatMap(intent => {
  const claim = intent.claim
  if (intent.state !== 'claimed' || !claim?.leaseUntil || now < claim.leaseUntil) return []
  const blocked = holderBlocked(claim, view)
  if (live ? live(claim) : blocked === null) return []
  return [{ card: intent.id, title: intent.title, since: claim.leaseUntil, cause: blocked ?? 'not-open', agent: strandedAgent(claim, view) }]
})

const TAGS: Readonly<Record<StrandedCause, string>> = {
  'seat-closed': 'Seat closed',
  missing: 'Agent missing',
  'signed-out': 'Signed out',
  limit: 'Out of usage',
  unavailable: 'Agent unavailable',
  'not-open': 'Not open',
}

/** The card's chip: the cause in a word or two, then how long the lease has been out. */
export const strandedTag = (cause: StrandedCause, age: string): string => `${TAGS[cause]} · ${age}`

/** Why nobody is working on the card, as a clause. */
export const strandedWhy = (cause: StrandedCause, agent: string | null): string => {
  const named = agent ?? 'Its agent'
  switch (cause) {
    case 'seat-closed': return agent ? `The ${agent} seat holding it was closed` : 'The seat holding it was closed'
    case 'missing': return 'The agent holding it is not on this desk any more'
    case 'signed-out': return `${named} is signed out on this Mac`
    case 'limit': return `${named} has used up its plan window`
    case 'unavailable': return `${named} is unavailable on this Mac`
    case 'not-open': return agent ? `The ${agent} conversation holding it is not open` : 'The conversation holding it is not open'
  }
}

/** The board's one move for it, as the card says it. */
export const STRANDED_NEXT = 'Take it back to give it to another agent.'

/**
 * The card's own explanation: why, and what to do. `age` (how long the lease
 * has been out, `23h`) is for a surface with no chip to carry it, the list.
 */
export const strandedSentence = (cause: StrandedCause, agent: string | null, age?: string): string =>
  `${strandedWhy(cause, agent)}, so nobody ${age ? `has worked on it for ${age}` : 'is working on it'}. ${STRANDED_NEXT}`

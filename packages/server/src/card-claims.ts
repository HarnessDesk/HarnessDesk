import type { Intent } from '@harnessdesk/protocol'

import { compareClaimCheckouts } from './claim-checkouts.js'

/** A deliberate agent block may be undone only by that same conversation. */
export const blockedByCaller = (card: Intent, caller: { readonly runtime: string; readonly sessionId: string }): boolean =>
  card.state === 'blocked' && card.blockedBy === 'hand' &&
  card.blockedByAgent?.runtime === caller.runtime && card.blockedByAgent.sessionId === caller.sessionId

// One day gives a restarted writer time to recover without retaining an idle checkout forever.
export const RETAINED_WORK_MS = 24 * 60 * 60 * 1000

/** Older snapshots have no release timestamp, so their claim time is the conservative bound. */
export const retainedWorkExpired = (claim: NonNullable<Intent['previousClaim']>): boolean =>
  Date.now() - (claim.releasedAt ?? claim.at) >= RETAINED_WORK_MS

/**
 * A claim taking a card is remembered on it: where the card's first claim began,
 * and every member that has held it. A card that had more than one claim is read
 * from that start with every holder a writer, whatever can be shown of what each
 * of them made.
 */
const remembering = (old: Intent | undefined, card: Intent): Intent => {
  const claim = card.claim
  if (!claim || (old && !isNewClaim(card, old))) return card
  // A card from before this was kept began where it already says its work did, else with the claim this one replaces.
  const first = card.committed ? { ...card.committed.by, head: card.committed.base, at: card.committed.at } : old?.claim ?? claim
  const began = card.began ?? { runtime: first.runtime, sessionId: first.sessionId, ...(first.head !== undefined ? { head: first.head } : {}), at: first.at }
  const holders = [...card.holders ?? [], ...card.committed ? [card.committed.by, ...card.committed.or ?? []] : [], ...old?.claim ? [old.claim] : [], claim]
    .filter((one, index, all) => all.findIndex((other) => other.runtime === one.runtime && other.sessionId === one.sessionId) === index)
    .map(({ runtime, sessionId }) => ({ runtime, sessionId }))
  return { ...card, began, holders }
}

/** Preserve the ownership baseline, never the current dirt, when the same card comes back. */
export const carryCardWork = (before: readonly Intent[], next: readonly Intent[], sameCheckout = compareClaimCheckouts(),
  confirmed: (card: Intent) => boolean = () => true): readonly Intent[] => {
  const prior = new Map(before.map((card) => [card.id, card]))
  const claimed = next.filter(card => isNewClaim(card, prior.get(card.id)))
  const carried = next.map((given) => {
    const old = prior.get(given.id)
    if (old === given) return given
    const card = remembering(old, given)
    if (!old) return card
    if (old.claim && !card.claim) {
      const shared = old.claim.cwd && next.some((other) => other.id !== card.id && other.claim?.cwd && confirmed(other) &&
        sameCheckout(other.claim.cwd, old.claim!.cwd!))
      return { ...card, previousClaim: !shared && (card.state === 'open' || card.state === 'blocked')
        ? { ...old.claim, releasedAt: Date.now() } : null,
      ...(card.state === 'done' && old.claim.dirtyPaths?.length ? { finishedBeside: old.claim.dirtyPaths } : {}) }
    }
    if (!old.claim && card.claim) {
      const previous = old.previousClaim
      const resumes = previous?.cwd && card.claim.cwd && previous.runtime === card.claim.runtime &&
        previous.sessionId === card.claim.sessionId && Array.isArray(previous.dirtyPaths) &&
        !retainedWorkExpired(previous) && sameCheckout(previous.cwd, card.claim.cwd)
      return {
        ...card, previousClaim: null,
        claim: resumes ? { ...card.claim, head: previous.head, upstream: previous.upstream, dirtyPaths: previous.dirtyPaths, resumed: true } : card.claim,
      }
    }
    // A patch inherits ownership from the old card, including a durable discard applied by the caller.
    return !old.claim && !card.claim && old.previousClaim !== card.previousClaim
      ? { ...card, previousClaim: old.previousClaim ?? null } : card
  }).map((card) => card.previousClaim && (card.state === 'done' || card.state === 'abandoned' ||
    retainedWorkExpired(card.previousClaim) || (card.previousClaim.cwd && claimed.some((one) =>
      one.id !== card.id && one.claim?.cwd && sameCheckout(one.claim.cwd, card.previousClaim!.cwd!),
    ))) ? { ...card, previousClaim: null } : card).map((card) => {
    if (!card.finishedBeside || card.state === 'done') return card
    const { finishedBeside: _finishedBeside, ...open } = card
    return open
  })
  return carried.every((card, index) => card === next[index]) ? next : carried
}

/** Host-only checkout ownership records, kept for the same recovery window as a released claim. */
export type CheckoutRetirements = readonly (readonly [string, number])[]

/** The same identity as the original host journal, including the exact generation of the claim. */
export const checkoutWorkKey = (room: string, id: number, claim: Intent['claim'] | Intent['previousClaim']): string =>
  JSON.stringify([room, id, claim?.runtime, claim?.sessionId, claim?.at, claim?.cwd])

export function isNewClaim(card: Intent, before: Intent | undefined): boolean {
  const claim = card.claim, old = before?.claim
  return Boolean(claim && (!old || claim.at !== old.at || claim.runtime !== old.runtime || claim.sessionId !== old.sessionId))
}

export function changedClaims(before: readonly Intent[], after: readonly Intent[]): Intent[] {
  const prior = new Map(before.map(card => [card.id, card]))
  return after.filter(card => isNewClaim(card, prior.get(card.id)))
}

/** Merge confirmed retirements without extending an expired release's lifetime. */
export function checkoutRetirements(before: CheckoutRetirements, added: CheckoutRetirements): CheckoutRetirements {
  if (!before.length && !added.length) return before
  const now = Date.now(), kept = new Map<string, number>()
  for (const [key, at] of [...before, ...added]) {
    if (now - at < RETAINED_WORK_MS) kept.set(key, Math.max(at, kept.get(key) ?? at))
  }
  return [...kept]
}

export const validCheckoutRetirements = (value: unknown): value is CheckoutRetirements =>
  Array.isArray(value) && value.every(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string' && Number.isFinite(row[1]))

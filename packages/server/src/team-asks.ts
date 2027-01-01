import { REVIEW_ANSWERS, type CardAsk, type CardMember, type Intent } from '@harnessdesk/protocol'

/**
 * How a Team without a Flow hands its own work on: who a finished card
 * concerns, and what each of them is told. `Team` decides when, and sends.
 */

/**
 * How many reviews of one piece of work the desk asks each reviewer for by
 * itself. After the last one that asks for changes nobody is woken, and the
 * person decides.
 */
export const REVIEW_ROUNDS = 3

/** A title inside another card's title. */
const QUOTED_TITLE_CHARS = 48

const cut = (text: string, limit: number): string => {
  const chars = Array.from(text.trim())
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('').trimEnd()}…` : chars.join('')
}

export const sameMember = (a: CardMember, b: CardMember): boolean => a.runtime === b.runtime && a.sessionId === b.sessionId

/**
 * Whose a card the desk opened is now: whoever holds it, whoever finished it,
 * else those it was opened for. A card the person gave to somebody else, or
 * that moved to a replacement Seat, is followed there by its claim.
 */
export const membersOfAsk = (card: Intent): readonly CardMember[] =>
  card.claim ? [card.claim] : card.ask?.doneBy ? [card.ask.doneBy] : card.ask?.for ?? []

/** This member's review of a commit: the card it was given for it, whoever read it, or one it read for another. */
export const reviewCardFor = (cards: readonly Intent[], commit: string, reviewer: CardMember): Intent | undefined =>
  cards.findLast((one) => one.ask?.kind === 'review' && one.ask.commit === commit &&
    [...one.ask.for, ...membersOfAsk(one)].some((member) => sameMember(member, reviewer)))

/** A fix for this commit was made and committed: what is said of the commit now is said of an older one. */
export const fixedSince = (cards: readonly Intent[], commit: string): boolean =>
  cards.some((one) => one.ask?.kind === 'fix' && one.ask.commit === commit && one.state === 'done' && one.committed !== undefined)

/** Reviews that asked this for changes and that no finished fix has taken up. What they found is still to be answered. */
export const unanswered = (cards: readonly Intent[], reviews: readonly number[]): number[] =>
  [...new Set(reviews)].filter((id) => {
    const card = cards.find((one) => one.id === id)
    return card?.ask?.kind === 'review' && card.outcome === 'request-changes' &&
      !cards.some((one) => one.ask?.kind === 'fix' && one.state === 'done' && one.dependsOn.includes(id))
  })

const at = (one: { readonly commit: string; readonly branch: string | null }): string => `${one.commit}${one.branch ? ` on ${one.branch}` : ''}`

/** What finishing a review card takes, wherever it has to be said. */
export const REVIEW_FINISH =
  `Finish it with complete_claim: outcome ${REVIEW_ANSWERS.join(' or ')}, and everything you found in context.`

/** The piece of work a card belongs to: a fix is for the card that was first reviewed. */
export const workOf = (card: Intent): number => (card.ask?.kind === 'fix' ? card.ask.card : card.id)

export const reviewCard = (cards: readonly Intent[], card: Intent, round: number): { readonly title: string; readonly detail: string } => {
  const work = cards.find((one) => one.id === workOf(card)) ?? card
  const { commit, base, branch } = card.committed!
  return {
    title: `Review “${cut(work.title, QUOTED_TITLE_CHARS)}”${round > 1 ? ' again' : ''}`,
    detail: [
      `Read commit ${at({ commit, branch })}, made for #${card.id}.${base ? ` The whole change is git diff ${base} ${commit}.` : ''}${card.committed!.or ? ' More than one member made it, or the desk cannot tell which of them did: what you find goes to each of them.' : ''}`,
      `${REVIEW_FINISH} What you write there reaches the member that made the commit. The finding tools are for Flows and do not take this card.`,
    ].join('\n\n'),
  }
}

export const fixCard = (work: Intent, ask: CardAsk): { readonly title: string; readonly detail: string } => ({
  title: `Fix “${cut(work.title, QUOTED_TITLE_CHARS)}” after its review`,
  detail: `A review of commit ${at(ask)} asked for changes. What it found comes with this card when you claim it. Commit the fix, then finish the card with complete_claim: the desk asks for the next review itself.`,
})

/*
 * What the desk says about a card, by itself and at the person's press alike:
 * its own fixed words, the cards' numbers and the commits. Nothing a member
 * wrote or chose is in it; whoever reads it opens the card for the rest.
 */

/** To a member that reviews, about its card for a commit. */
export const reviewWords = (review: Intent, holds = false): string =>
  `Card #${review.ask!.card} is finished. Card #${review.id} is yours: review commit ${review.ask!.commit}. ${holds ? 'You hold it already.' : 'Take it with claim_work.'} ${REVIEW_FINISH}`

/** To a member that is to fix what these reviews asked for. */
export const fixWords = (reviews: readonly Intent[], fix: Intent): string => {
  const late = reviews.filter((one) => one.ask!.commit !== fix.ask!.commit)
  const read = reviews.map((one) => `get_context(${one.id})`).join(' and ')
  return [
    ...reviews.map((one) => `The review on card #${one.id} asks for changes to ${late.includes(one) ? 'the older ' : ''}commit ${one.ask!.commit}.`),
    ...(late.length > 0 ? [`An older commit has been fixed since: what was found there belongs to card #${fix.id}, the open fix for ${fix.ask!.commit}. Leave what is fixed already.`] : []),
    fix.ask!.writers.length > 1
      ? `Card #${fix.id} is for whoever made that work: more than one did, or the desk cannot tell which of you did. If none of it is yours, leave it and end your turn. Otherwise take it with claim_work.`
      : `Card #${fix.id} is yours. Take it with claim_work if you do not hold it.`,
    `What was found comes with the claim, or read it with ${read}. Commit, then finish that card with complete_claim.`,
  ].join(' ')
}

/**
 * What an Agent is told as it joins a Team without a Flow. One that reviews
 * was asking what to read before anything was written, and then was never told.
 */
export const REVIEWER_JOINS =
  'You are on a Team without a Flow. When a member commits its work and finishes its card, the desk opens a review card for you on the Board and wakes you with it. If no card is yours yet, do not ask for one and do not wait: say so in one line and end your turn.'

export const MEMBER_JOINS =
  'You are on a Team without a Flow. Finish each card with complete_claim. If you committed, the desk asks the members that review by itself, and gives you a card if one of them asks for changes.'

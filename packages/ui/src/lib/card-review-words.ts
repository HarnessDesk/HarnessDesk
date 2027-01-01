import type { CardReview } from '@harnessdesk/protocol'

/** A separator that stays with the words before it, so a wrapped line never begins with it. */
const THEN = '\u00a0· '

/**
 * What a Team's review says of a finished card, in one line. `who` is the
 * reviewers by their names on the Team. It never says "checked": nothing ran.
 */
export const cardReviewWords = (review: CardReview, who: string): string => {
  const said: Record<CardReview['state'], string> = {
    approved: `Approved by ${who}`,
    reading: `Waiting for review by ${who}`,
    fixing: `${who} asked for changes`,
    changes: `${who} asked for changes${THEN}nobody on it`,
    'set-aside': `${who} asked for changes${THEN}fix set aside`,
    moved: `Approved by ${who}${THEN}changed since`,
    left: `Approved by ${who}${THEN}uncommitted changes not reviewed`,
    unread: `Approved by ${who}${THEN}uncommitted changes could not be read`,
    gap: `Approved by ${who}${THEN}commits before the fix not reviewed`,
    apart: `Approved by ${who}${THEN}earlier commits on this card not reviewed`,
    unknown: `Approved by ${who}${THEN}branch unknown`,
    unreviewed: 'not reviewed',
  }
  return review.fix === undefined ? said[review.state] : `Fixed in #${review.fix}${THEN}${said[review.state]}`
}

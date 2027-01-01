import type { BoardEvidence } from './evidence.js'
import { sessionKey, type SessionKey } from './ids.js'
import type { CardMember, Intent } from './team.js'

/**
 * What the reviews on a Team without a Flow say about a finished card's commit.
 *
 * A review is not a check: nothing ran. It is what another member of the Team
 * answered on the review card the desk opened for one commit, so it is read
 * from those cards and from nowhere else. An answer counts only when an agent
 * finished that card (`ask.doneBy`, which a card marked done by hand on its own
 * does not get) and the agent is not one that may have made the work.
 */
export type CardReviewState =
  /** Every review of this commit that was answered approved it, none is open, and nothing nobody read came after. */
  | 'approved'
  /** A review card for this commit is still open. */
  | 'reading'
  /** A review asked for changes and the card that fixes them is open. */
  | 'fixing'
  /** A review asked for changes and nobody is on them. */
  | 'changes'
  /** A review asked for changes and the person set the fix aside. */
  | 'set-aside'
  /** Approved, and then the work went on: commits nobody was asked about, a rewrite, or a newer commit of the card. */
  | 'moved'
  /** Approved, but the work was finished with changes not committed, which no review read. */
  | 'left'
  /** Approved, but whether changes were left uncommitted could not be read. */
  | 'unread'
  /** Approved, but the card had more than one claim and where the first began is not reached by the reviewed commit. */
  | 'apart'
  /** A fix was approved, but commits made before it was claimed are in neither review. */
  | 'gap'
  /** Approved, but where the branch stands now cannot be read. */
  | 'unknown'
  /** Replaced by a fix that no review has been asked about. */
  | 'unreviewed'

export interface CardReview {
  readonly state: CardReviewState
  /** Who approved, asked for changes or is reading. */
  readonly by: readonly CardMember[]
  /** A later fix replaced this card's commit: the state is about that card's commit. */
  readonly fix?: number
}

const same = (a: CardMember, b: CardMember): boolean => a.runtime === b.runtime && a.sessionId === b.sessionId

const open = (card: Intent): boolean => card.state !== 'done' && card.state !== 'abandoned'

/**
 * Null when no review says anything of this card: then it is read from the desk's own facts alone.
 * `members` are those on the Team now: a review or a fix that none of them holds or was given is not under way.
 */
export const cardReview = (card: Intent, cards: readonly Intent[], members: readonly SessionKey[], evidence: BoardEvidence | null | undefined): CardReview | null => {
  if (card.state !== 'done' || !card.committed || card.ask?.kind === 'review') return null
  const work = card.ask?.kind === 'fix' ? card.ask.card : card.id
  const made = cards.filter((one) => (one.id === work || (one.ask?.kind === 'fix' && one.ask.card === work)) && one.committed)
  // A fix made later on the same branch holds this card's commit, so what is said of the fix is said of the work.
  const head = made
    .filter((one) => one.state === 'done' && one.ask?.kind === 'fix' && one.committed!.branch === card.committed!.branch && one.committed!.at > card.committed!.at)
    .sort((one, two) => one.committed!.at - two.committed!.at)
    .at(-1) ?? card
  const { commit } = head.committed!
  const reviews = cards.filter((one) => one.ask?.kind === 'review' && one.ask.commit === commit)
  const writers = [
    ...made.flatMap((one) => [one.committed!.by, ...one.committed!.or ?? []]),
    ...reviews.flatMap((one) => one.ask!.writers),
  ]
  /** Who answered this review card, when the answer is one that counts. */
  const answered = (review: Intent): CardMember | null => {
    const by = review.state === 'done' ? review.ask?.doneBy : undefined
    return by && !writers.some((writer) => same(writer, by)) ? by : null
  }
  const about = (state: CardReviewState, by: readonly CardMember[]): CardReview =>
    ({ state, by, ...(head === card ? {} : { fix: head.id }) })
  /** Open, and somebody it belongs to is still on the Team. Otherwise nobody is coming to it. */
  const coming = (one: Intent): boolean => open(one) && (one.claim ? [one.claim] : one.ask?.doneBy ? [one.ask.doneBy] : one.ask?.for ?? [])
    .some((member) => members.includes(sessionKey(member.runtime, member.sessionId)))

  // One word per reviewer: its latest card for this commit.
  const latest = new Map(reviews.map((one) => [JSON.stringify(one.ask!.for[0]), one]))
  const approved: CardMember[] = []
  const asked: { readonly by: CardMember; readonly review: number }[] = []
  const reading: CardMember[] = []
  for (const review of latest.values()) {
    if (coming(review)) reading.push(review.claim ?? review.ask!.for[0]!)
    const by = answered(review)
    if (by && review.outcome === 'approve') approved.push(by)
    if (by && review.outcome === 'request-changes') asked.push({ by, review: review.id })
  }

  if (asked.length > 0) {
    const fixes = cards.filter((one) => one.ask?.kind === 'fix' && (one.ask.commit === commit || asked.some(({ review }) => one.dependsOn.includes(review))))
    const state = fixes.some(coming) ? 'fixing'
      : fixes.some((one) => one.state === 'abandoned') && !fixes.some((one) => one.state === 'done') ? 'set-aside'
        : 'changes'
    return about(state, asked.map(({ by }) => by))
  }
  if (reading.length > 0) return about('reading', reading)
  if (approved.length === 0) {
    // An approval of an earlier commit of this same card: it finished again with more.
    const before = cards.filter((one) => one.ask?.kind === 'review' && one.ask.card === head.id && one.ask.commit !== commit && one.outcome === 'approve')
      .flatMap((one) => answered(one) ?? [])
    if (before.length > 0) return about('moved', before)
    return head === card ? null : about('unreviewed', [])
  }
  // Every commit of this work on its branch, up to the one that was read.
  const line = made.filter((one) => one.state === 'done' && one.committed!.branch === head.committed!.branch && one.committed!.at <= head.committed!.at)
  /* An earlier card's leftovers stand until the checkout they are in ends clean under the fix. A reviewer read the
     fix's commits, not what was never committed. */
  const left = line.flatMap((one) => (one.committed!.left ?? []).filter((mark) => !(one !== head && head.committed!.clean === mark.in)))
  if (left.length > 0) return about(left.some((one) => !one.unread) ? 'left' : 'unread', approved)
  if (line.some((one) => one.committed!.apart)) return about('apart', approved)
  // A fix's range begins where it was claimed: commits made between the one sent back and there are in neither review.
  const gap = line.some((one) => {
    if (one.ask?.kind !== 'fix') return false
    const sent = made.find((each) => each.committed!.commit === one.ask!.commit && each.committed!.branch === one.committed!.branch)
    return sent !== undefined && !onward(sent, cards).includes(one) && !startsBefore(one, sent, cards)
  })
  if (gap) return about('gap', approved)
  return about(since(head, cards, evidence, writers), approved)
}

/**
 * A card and the finished cards whose commits follow its own with nothing
 * between, one card's base being the last one's commit: each has its own review.
 */
const onward = (from: Intent, cards: readonly Intent[]): readonly Intent[] => {
  const line = [from]
  for (;;) {
    const end = line.at(-1)!.committed!
    // The next card's own work, or a card whose range reaches back past this commit, as one that changed hands does.
    const next = cards.find((one) => !line.includes(one) && one.state === 'done' && one.ask?.kind !== 'review' &&
      one.committed?.branch === end.branch && (one.committed.base === end.commit || !!one.committed.over?.includes(end.commit)))
    if (!next) return line
    line.push(next)
  }
}

/**
 * Whether a later card's range is known to begin before an earlier one's commit,
 * and so holds it and everything after: its base is a base of that commit or of
 * one under it, or the repository's start. Two members who worked in one
 * checkout leave such a range. Where the cards do not show it, it is not known.
 */
const startsBefore = (later: Intent, earlier: Intent, cards: readonly Intent[]): boolean => {
  const { base } = later.committed!
  if (base === null) return true
  const seen = new Set<number>()
  for (let under: Intent | undefined = earlier; under && !seen.has(under.id);) {
    seen.add(under.id)
    const from: NonNullable<Intent['committed']> = under.committed!
    if (from.base === base) return true
    under = cards.find((one) => one.state === 'done' && one.ask?.kind !== 'review' &&
      one.committed?.commit === from.base && one.committed?.branch === from.branch)
  }
  return false
}

/**
 * Whether anything nobody reads came after an approved commit. Commits that are
 * another finished card's own have their own reviews, so they are followed
 * (`onward`). So are commits being made now under a claim a writer took at that
 * very place. Anything else moved the work on.
 */
const since = (from: Intent, cards: readonly Intent[], evidence: BoardEvidence | null | undefined,
  writers: readonly CardMember[]): 'approved' | 'moved' | 'unknown' => {
  if (!evidence) return 'unknown'
  const standing = (card: Intent) => {
    const read = evidence.cards.find((one) => one.card === card.id)?.commit
    return read && read.sha === card.committed!.commit ? read.freshness : null
  }
  const own = standing(from)
  // Nothing was read of the branch: an older host. The approval is still of this commit.
  if (!own || own.state === 'fresh' || own.state === 'final') return 'approved'
  const end = onward(from, cards).at(-1)!
  const last = standing(end) ?? own
  if (last.state === 'fresh' || last.state === 'final') return 'approved'
  if (last.state === 'unknown') return 'unknown'
  const underWay = last.state === 'behind' && cards.some((one) => one.state === 'claimed' && one.ask?.kind !== 'review' &&
    one.claim?.head === end.committed!.commit && writers.some((writer) => same(writer, one.claim!)))
  return underWay ? 'approved' : 'moved'
}

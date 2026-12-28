import type { SeatRecord } from './evidence.js'
import { followOf } from './flow-follow.js'
import type { FlowExecution, FlowLanded, FlowPolicy, ReviewCandidate } from './flow-policy.js'
import { landedWords, mergeBranchFor, type LandedRevision } from './merge-branch.js'
import type { GitRefsSummary } from './wire.js'

/*
 * What a person's step asks and what each answer does to Git. The window's dialog and the terminal of a host with no
 * window ask the same question, so both read it here.
 */

/** A step's or an answer's id, as a person reads it. */
export const stepName = (id: string): string => {
  const words = id.replace(/[_\-\s]+/g, ' ').trim()
  return words === '' ? '' : `${words[0]!.toUpperCase()}${words.slice(1)}`
}

/**
 * Where a person's merge answer merges: the branch checked out in the Team's
 * folder — unless the attempt itself sits on that branch, which is the Team
 * working on a branch of its own in the project's checkout. Merging there
 * would change nothing, so the answer offers the project's base branch
 * instead, which moves forward to the attempt without touching the checkout.
 * Null when there is no such branch to offer.
 *
 * When the Team worked on the base branch itself, that branch is the
 * destination and the attempt is already on it: `already`.
 */
export interface MergeDestination {
  readonly branch: string
  /** Checked out in the Team's folder, where the merge is made; otherwise only moved forward. */
  readonly checkedOut: boolean
  /** The attempt was made on this branch, so there is nothing to merge. */
  readonly already?: true
}

export const personMergeDestination = (refs: GitRefsSummary, attemptBranch: string | null | undefined): MergeDestination | null => {
  const branch = mergeBranchFor(refs.branch, refs.branches.map(one => one.name), attemptBranch)
  return branch === null ? null : { branch, checkedOut: branch === refs.branch, ...(branch === attemptBranch ? { already: true as const } : {}) }
}

/**
 * Where one attempt's merge answer lands, and what its Team already put there, as the host read it (#2932). A branch
 * checked out since that reading is another question, so what was read of the other one is left out.
 */
export const attemptDestination = (refs: GitRefsSummary, attempt: Pick<ReviewCandidate, 'branch' | 'landed'>): { readonly destination: MergeDestination | null; readonly landed?: FlowLanded } => {
  const lands = personMergeDestination(refs, attempt.branch)
  const landed = lands && attempt.landed?.branch === lands.branch ? attempt.landed : undefined
  return { destination: lands && landed?.inPlace ? { ...lands, already: true } : lands, ...(landed ? { landed } : {}) }
}

/** Where picking an attempt leaves Git, read before a merge answer is offered. */
export interface AttemptLanding {
  /** The destination's tip, which the attempt is compared with. */
  readonly landsOn: string | null
  /**
   * Attempts that wrote an answer rather than a change: every one is the same commit, so the ids tell them apart not
   * at all, and choosing one records its answer as it is (UX round 12-15, sam-46).
   */
  readonly sameCommit: boolean
  /** The picked attempt is already on its destination, so a merge answer has nothing to merge. */
  readonly nothingToMerge: boolean
}

export const attemptLanding = (refs: GitRefsSummary | null, candidates: readonly ReviewCandidate[], selected: ReviewCandidate | undefined, destination: MergeDestination | null, landed?: LandedRevision): AttemptLanding => {
  const landsOn = destination && !destination.checkedOut ? refs?.branches.find(one => one.name === destination.branch)?.sha ?? null : refs?.headSha ?? null
  const sameCommit = candidates.length > 1 && !candidates.some(one => one.reviewTarget) && new Set(candidates.map(one => one.at)).size === 1
  const nothingToMerge = selected !== undefined && !selected.reviewTarget && (Boolean(destination?.already) || Boolean(landed?.whole) || (landsOn !== null && selected.at === landsOn))
  return { landsOn, sameCommit, nothingToMerge }
}

const sameTarget = (a: ReviewCandidate['reviewTarget'], b: ReviewCandidate['reviewTarget']): boolean =>
  a === undefined && b === undefined || !!a && !!b && a.repository === b.repository && a.number === b.number &&
    a.head === b.head && a.baseRef === b.baseRef && a.baseTip === b.baseTip

/** Whether an attempt read again is the one the person was shown. Its id is minted at each read, so it never says. */
export const sameCandidate = (a: ReviewCandidate, b: ReviewCandidate): boolean =>
  a.card === b.card && a.at === b.at && a.branch === b.branch && sameTarget(a.reviewTarget, b.reviewTarget)

/** An attempt by its place among the cards of its round, or among those offered when that round is not known. */
export const attemptLabel = (execution: Pick<FlowExecution, 'rounds'> | undefined, candidates: readonly ReviewCandidate[], card: number): string => {
  const cards = execution?.rounds.find(one => one.cards.includes(card))?.cards ?? candidates.map(one => one.card).sort((a, b) => a - b)
  const index = cards.indexOf(card)
  return `Attempt ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[index] ?? index + 1}`
}

/**
 * The commit a Run's work on `branch` began from: what to compare a change
 * with when that branch is where it lands. It is the commit checked out when
 * the Run's first agent was seated, which its Seat's record keeps and nothing
 * later rewrites. The recorded changes cannot say it: a card taken up again
 * starts a new one, and a commit nobody recorded breaks the chain between
 * them, so work the person is about to approve would go unseen. Null when a
 * first Seat's record is missing or restored, or it opened on another branch.
 */
export const changeStart = (run: Pick<FlowExecution, 'document' | 'rounds'>, seats: readonly Pick<SeatRecord, 'id' | 'checkout' | 'restored'>[], branch: string | null): string | null => {
  const roles = run.document.format === 'agents' ? run.document.flow.roles : []
  const round = run.rounds.find((one) => roles.find((role) => role.id === one.role)?.kind === 'agent')
  const opened = round?.seats.map((id) => seats.find((seat) => String(seat.id) === id && !seat.restored)) ?? []
  // The round lists its Seats as they opened, a replacement after the one it replaced: that order, never a clock that may be set back.
  const first = opened.every((seat) => seat !== undefined) ? opened[0] : undefined
  return first && branch !== null && first.checkout.branch === branch ? first.checkout.head : null
}

/**
 * A merge card keeps the words it was made with, and the question asks what is left to answer now: `attempts` and
 * `refs` as they are read, or null before that. It names no branch, since where it lands is said beside it.
 */
export const mergeQuestion = (title: string, refs: GitRefsSummary | null, attempts: readonly Pick<ReviewCandidate, 'branch' | 'landed'>[]): string => {
  const read = refs !== null && attempts.length > 0
  const restLeft = attempts.some(one => one.landed && !one.landed.whole && !one.landed.apart)
  const madeThere = refs !== null && attempts.some(one => one.landed?.inPlace || personMergeDestination(refs, one.branch)?.already)
  return title
    .replace(/^Approve publishing the reviewed change[.!]?$/i, 'Merge the reviewed change')
    .replace(/^(Merge the (?:rest of the|reviewed|picked) change) into .+$/i, '$1')
    .replace(/^Merge the rest of the change$/, read && !restLeft ? 'Merge the reviewed change' : '$&')
    .replace(/^Approve the reviewed change$/, read && !madeThere ? 'Merge the reviewed change' : '$&')
}

/** What a person is told beside an attempt when part of its Team's work is on that branch already. `whole` says where the whole change is shown. */
export const landedNote = (landed: LandedRevision, attempt: string, whole: string): string =>
  landed.whole ? landedWords(landed) : `${landedWords(landed)} ${landed.apart ? `${attempt} was made without it.` : whole}`

/**
 * A person's answer in words that say what choosing it does. The outcome a
 * Flow names is past tense ("merged") because it is what gets recorded; the
 * choice in front of a person is the act, and whether Git changes with it.
 */
export const personAnswerWords = (outcome: string, merge: { readonly attempt: string | null; readonly destination: MergeDestination | null; readonly landed?: LandedRevision } | null): { readonly title: string; readonly desc?: string } => {
  // Part of the change is on that branch whatever is answered (#2932): merging adds the rest, and dropping takes nothing back.
  const landed = merge?.landed
  const stays = landed ? `Revision ${landed.at.slice(0, 7)} stays on ${landed.branch}` : null
  if (outcome === 'merged' && merge?.destination?.already) {
    return { title: 'Approve', desc: `Already on ${merge.destination.branch}, where the Team worked. Nothing is merged.` }
  }
  if (outcome === 'dropped' && merge?.destination?.already) {
    return { title: 'Drop it', desc: `Records dropped. ${stays ?? `The change stays on ${merge.destination.branch}`}.` }
  }
  if (outcome === 'merged' && merge) {
    const what = merge.attempt ?? 'the picked attempt'
    if (landed?.whole) return { title: 'Approve and merge', desc: `${what[0]!.toUpperCase()}${what.slice(1)} is already on ${landed.branch}. Records merged.` }
    return {
      title: 'Approve and merge',
      desc: merge.destination ? `Merges ${landed && !landed.apart ? 'the rest of ' : ''}${what} into ${merge.destination.branch}, then records merged.` : 'Records merged once the attempt is on the branch it merges into.',
    }
  }
  if (outcome === 'merged') return { title: 'Approve', desc: 'Records your approval. Merging is a separate action.' }
  if (outcome === 'accepted') return { title: 'Accept' }
  if (outcome === 'dropped' && stays) {
    return { title: 'Drop it', desc: landed?.whole ? `Records dropped. ${stays}.` : `Records dropped. ${stays}; ${landed?.apart ? 'the attempt is not merged, and its branch' : 'the rest is not merged, and the attempt’s branch'} is left as it is.` }
  }
  if (outcome === 'dropped') return { title: 'Drop it', desc: 'Records dropped. Nothing is merged, and the attempt’s branch is left as it is.' }
  if (outcome === 'request-changes') return { title: 'Request changes' }
  // A plan sent back is a decision with a next step, not a refusal: the proposer drafts it again from the feedback.
  if (outcome === 'revise') return { title: 'Ask for a revised plan' }
  if (outcome === 'agreed') return { title: 'Agree' }
  if (outcome === 'disagree') return { title: 'Disagree' }
  if (outcome === 'approve') return { title: 'Approve' }
  return { title: stepName(outcome) }
}

/** What opening a role is, in the words a person reads: an agent's round, a check, or a step that is theirs. */
export const opensWords = (flow: Pick<FlowPolicy, 'roles'>, role: string): string => {
  const kind = flow.roles.find((one) => one.id === role)?.kind
  return kind === 'person' ? 'a step for you' : kind === 'check' ? `the ${role} check` : `a ${role} round`
}

/** What a Run does after a person's answer, read from its own frozen Flow: the host's reply to the answer says nothing of it. */
export const answerEffect = (flow: FlowPolicy, role: string, outcome: string | null, state: FlowExecution['state']): string => {
  const said = outcome === null ? 'Marking it done' : outcome === 'merged' ? 'Approval' : stepName(outcome)
  // The engine decides a round only while its Run is running, so an answer to a Run that is not is only recorded.
  if (state === 'stalled') return `${said} is recorded, and no rule follows while this Run is stalled.`
  if (state !== 'running') return `${said} is recorded, and no rule follows: this Run is ${state}.`
  const follow = followOf(flow, role, [outcome])
  if (follow.kind === 'opens') {
    return follow.guarded
      ? `${said} may open ${opensWords(flow, follow.role)}, depending on the Run's evidence.`
      : `${said} opens ${opensWords(flow, follow.role)}.`
  }
  // The engine settles a Run as complete only when no rule starts from the role and the card carries an answer.
  return !follow.ruled && outcome !== null ? `${said} finishes the Run.` : `${said} ends the Run without a next step.`
}

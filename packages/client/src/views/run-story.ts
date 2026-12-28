import { checkoutWait, pullRequestWait, endedOnPersonAnswer, type FlowExecution, type Intent } from '@harnessdesk/protocol'
import { shownOutcome } from './answer-words.js'
import { waitingForFindings } from './run-attention.js'
import type { ReviewPublication } from './review-publication.js'
import { ownStopReason, runStopper, stoppedTitle } from './run-stopper.js'
import { wordOf } from './words.js'

/**
 * What a Run is, told once. The Teams list card, the Work view's banner and
 * end row, and the Run card all read this, so a Run that stopped reads as the
 * same story on every surface instead of one per surface (a review warning on
 * the list, "ended" on Work, "Ready" on the board).
 *
 * `state` is what the person owes it: `needs-you` while nothing moves until
 * they act, `working` while the desk is moving it, `stopped` and `done` once
 * nothing more will happen. `title` is one short line of what happened, and
 * `detail` says it in a sentence with what the person can do next.
 */
export type RunStoryState = 'working' | 'needs-you' | 'stopped' | 'done'
export interface RunStory {
  readonly state: RunStoryState
  readonly title: string
  readonly detail: string | null
  /** `review` when only the Run's review publication asks for the person; the Run itself is done. */
  readonly from: 'run' | 'review'
}
export interface RunStoryInput {
  readonly execution: FlowExecution
  /** The Run's cards, so the step that answered can be named by its card. */
  readonly cards?: readonly (Pick<Intent, 'id' | 'role' | 'title'> & Partial<Pick<Intent, 'state' | 'outcome' | 'handoff'>>)[]
  /** This Run's review publication, once it has been read. */
  readonly publication?: ReviewPublication | null
  /** Why the Run's findings wait on a person, as the host said it. */
  readonly findingReason?: string | null
  /** How a host reason is put into the window's words. */
  readonly reasonWords?: (reason: string) => string
}

/** A role id as a step name: `fix-and-review` is "Fix and review". */
const stepWord = (id: string): string => wordOf(id.trim())
const list = (names: readonly string[]): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/** The roles of this Run's Flow that no round of it ever opened, in the Flow's own order. */
export const stepsNotReached = (execution: FlowExecution): readonly string[] => {
  const opened = new Set(execution.rounds.map(round => round.role))
  return execution.document.flow.roles.map(role => role.id).filter(id => !opened.has(id))
}

export function runStory(input: RunStoryInput): RunStory {
  const { execution, publication } = input
  const reason = (text: string | null | undefined): string | null => {
    const trimmed = text?.trim()
    return trimmed ? input.reasonWords?.(trimmed) ?? trimmed : null
  }
  const end = execution.end
  if (execution.state === 'running') {
    if (waitingForFindings(execution)) return { state: 'needs-you', from: 'run', title: 'Findings wait for you', detail: reason(execution.reason) }
    const checkout = checkoutWait(execution)
    if (checkout) return { state: 'needs-you', from: 'run', title: 'Checkout needs attention', detail: checkout.summary }
    const pullRequest = pullRequestWait(execution)
    if (pullRequest) return { state: 'needs-you', from: 'run', title: 'Pull request needs attention', detail: reason(pullRequest.summary) }
    return { state: 'working', from: 'run', title: 'Working', detail: null }
  }
  if (execution.keptAnswer) return { state: 'needs-you', from: 'run', title: 'Your answer was not taken',
    detail: reason(execution.reason) ?? 'The Seat would not take your answer. Send it again, or Run again.' }
  if (end?.kind === 'unrouted') {
    const round = execution.rounds.find(one => one.cards.includes(end.card))
    const card = input.cards?.find(one => one.id === end.card)
    const role = round?.role ?? card?.role
    const step = role ? stepWord(role) : card ? `“${card.title}”` : `Card #${end.card}`
    const outcome = end.outcome
    const missed = stepsNotReached(execution).map(stepWord)
    const after = missed.length ? `, so ${list(missed)} ${missed.length === 1 ? 'was' : 'were'} not reached` : ''
    // The host's reason ends with why each rule did not apply, when it knows: a Flow's author needs that part.
    const why = execution.reason?.split(' — ').slice(1).join(' — ').trim()
    // The person's own answer stopped it: their decision, told as one, with nothing left for them to answer.
    if (endedOnPersonAnswer(execution)) {
      const answer = shownOutcome({ ...card, outcome }, true)
      return { state: 'stopped', from: 'run', title: `You answered ${answer}`,
        detail: `The Run stopped at your answer on ${step}${missed.length ? `, so ${list(missed)} ${missed.length === 1 ? 'was' : 'were'} not reached` : ''}. Wrap the Team, or Run again from the first step.` }
    }
    return { state: 'needs-you', from: 'run', title: `${step} answered ${outcome}`,
      detail: `Nothing in ${execution.document.flow.name} follows “${outcome}”${after}. Run again from the first step, or decide the task yourself on the Board.${why ? `\n${reason(why)}` : ''}` }
  }
  if (end?.kind === 'budget') {
    return { state: 'needs-you', from: 'run', title: end.which === 'rounds' ? 'Round budget reached' : 'Rounds without progress reached',
      detail: reason(execution.reason) }
  }
  if (execution.state === 'stalled') return { state: 'needs-you', from: 'run', title: 'Run needs attention', detail: reason(execution.reason) }
  if (publication?.needsYou) return { state: 'needs-you', title: publication.label, from: 'review',
    detail: reason(input.findingReason) ?? `${publication.label} still needs your attention.` }
  if (end?.kind === 'stopped' || execution.state === 'stopped') {
    const stopper = runStopper(end)
    // Their own reason is not read back to the person who gave it; anyone else's is what they need to know.
    return { state: 'stopped', from: 'run', title: stopper ? stoppedTitle(stopper) : 'Run stopped',
      detail: stopper?.who === 'person' ? null : reason(stopper ? ownStopReason(execution.reason) : execution.reason) }
  }
  return { state: 'done', from: 'run', title: 'Settled', detail: 'Nothing waits.' }
}

import type { BoardEvidence, FlowExecution, GoalView } from '@harnessdesk/protocol'
import { comparisonResults, runStory } from '@harnessdesk/client/views'

export type WrapDraft = {
  readonly summary: string
  readonly cards: ReadonlyMap<number, { readonly resolution: 'finished' | 'dropped' | null; readonly reason: string }>
}

/**
 * The same observed picks the Run shows seed an editable receipt, never a guessed merge.
 *
 * A Run that stopped short and waits on the person (an answer no rule follows,
 * a spent budget, a stall) has not accepted the work its cards did: the header
 * says Needs you, so its agents' done cards are not offered as Finished. They
 * start undecided, with `interrupted` saying why, and the person chooses.
 */
export const wrapDraft = (view: GoalView, execution: FlowExecution | null, evidence: BoardEvidence | undefined): WrapDraft & { readonly notKept: ReadonlySet<number>; readonly interrupted: string | null } => {
  const { rows, attempts, merged, notKept } = comparisonResults(execution, view.board.intents, evidence)
  const story = execution && execution.state !== 'running' ? runStory({ execution, cards: view.board.intents }) : null
  const interrupted = story?.state === 'needs-you' ? story.title : null
  const people = new Set(execution?.document.format === 'agents' ? execution.document.flow.roles.filter(one => one.kind === 'person').map(one => one.id) : [])
  const unaccepted = new Set(interrupted ? execution!.rounds.filter(round => !people.has(round.role)).flatMap(round => round.cards) : [])
  const cards = new Map(view.board.intents.map(intent => [intent.id, {
    resolution: notKept.has(intent.id) || intent.state === 'abandoned' ? 'dropped' as const
      // A verified merge is accepted work whatever the Run did after it.
      : intent.state === 'done' && (!unaccepted.has(intent.id) || merged.has(intent.id)) ? 'finished' as const : null,
    reason: notKept.has(intent.id) ? 'Not kept after comparing the attempts.' : intent.state === 'abandoned' ? intent.note ?? '' : '',
  }]))
  const summary = !execution ? '' : (attempts.length ? attempts : rows.filter(row => row.card !== null && row.kind !== 'attempt' && row.kind !== 'findings'))
    .map(row => {
      const intent = view.board.intents.find(intent => intent.id === row.card)
      if (!intent) return null
      const outcome = merged.has(intent.id) ? 'Merged' : notKept.has(intent.id) ? 'Not kept' : row.keep === 'kept' ? 'Kept' : row.status
      return outcome ? `#${intent.id} · ${intent.title} — ${outcome}` : null
    }).filter(Boolean).join('\n')
  return { summary, cards, notKept, interrupted }
}

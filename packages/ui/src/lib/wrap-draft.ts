import type { BoardEvidence, FlowExecution, GoalView } from '@harnessdesk/protocol'
import { comparisonResults, runStory } from '@harnessdesk/client/views'

export type WrapDraft = {
  readonly summary: string
  readonly cards: ReadonlyMap<number, { readonly resolution: 'finished' | 'dropped' | null; readonly reason: string }>
}

/**
 * The same observed picks the Run shows seed an editable receipt, never a guessed merge.
 *
 * A Run that stopped short (an answer no rule follows, a spent budget, a
 * stall, a stop, or the person's own answer ending it) has not accepted the
 * work its cards did, so its done cards are not offered as Finished. They
 * start undecided, with `interrupted` saying why, and the person chooses.
 * That is read per Run from the record: a Team run again after a stop keeps
 * the earlier Run's cards, and those were not accepted either. The card whose
 * answer ended a Run ("disagree" on a plan) is one of them.
 *
 * A Run that went on from a stopped one and finished did accept its work: its
 * own end speaks for both, and nobody is asked about the earlier cards one by
 * one. That holds where both worked in the project's own checkout, so that the
 * later work was made on the earlier. An attempt in a worktree of its own can
 * be left behind by the next one, and what went on from a declined plan went
 * on without it: those are asked about.
 */
export const wrapDraft = (view: GoalView, execution: FlowExecution | null, evidence: BoardEvidence | undefined,
  runs: readonly FlowExecution[] = []): WrapDraft & { readonly notKept: ReadonlySet<number>; readonly interrupted: string | null; readonly earlier: boolean } => {
  const { rows, attempts, merged, approved, notKept } = comparisonResults(execution, view.board.intents, evidence)
  const shortOf = (run: FlowExecution): string | null => {
    if (run.state === 'running') return null
    const story = runStory({ execution: run, cards: view.board.intents })
    return story.state === 'needs-you' || story.state === 'stopped' ? story.title : null
  }
  const all = [...runs.filter(one => one.id !== execution?.id && one.goal === (execution?.goal ?? one.goal)), ...(execution ? [execution] : [])]
  // Every Seat of a Team pinned to a commit works in a worktree, whatever its Flow says.
  const inProject = (run: FlowExecution): boolean => view.goal.at === undefined && run.document.format === 'agents' &&
    run.base === undefined && run.document.flow.base === undefined && !run.document.flow.roles.some(role => role.kind === 'agent' && role.isolate && role.grant !== 'read')
  const wentOn = new Set<string>()
  if (execution && execution.state !== 'running' && !shortOf(execution)) {
    const byId = new Map(all.map(one => [one.id, one]))
    for (let run: FlowExecution | undefined = execution; run && inProject(run) && run.continues && !wentOn.has(run.continues);) {
      const before: FlowExecution | undefined = byId.get(run.continues)
      if (before && inProject(before)) wentOn.add(before.id)
      run = before
    }
  }
  const unaccepted = new Set<number>()
  let interrupted: string | null = null
  let earlier = false
  for (const run of all) {
    const title = shortOf(run)
    if (!title || (wentOn.has(run.id) && run.end?.kind !== 'unrouted')) continue
    // The latest Run's reason leads; an earlier one speaks only when the latest finished.
    if (run === execution || interrupted === null) { interrupted = title; earlier = run !== execution }
    const people = new Set(run.document.format === 'agents' ? run.document.flow.roles.filter(one => one.kind === 'person').map(one => one.id) : [])
    for (const round of run.rounds) if (!people.has(round.role)) for (const card of round.cards) unaccepted.add(card)
    if (run.end?.kind === 'unrouted') unaccepted.add(run.end.card)
  }
  const cards = new Map(view.board.intents.map(intent => [intent.id, {
    resolution: notKept.has(intent.id) || intent.state === 'abandoned' ? 'dropped' as const
      // A verified merge is accepted work whatever the Run did after it.
      : intent.state === 'done' && (!unaccepted.has(intent.id) || merged.has(intent.id) || approved === intent.id) ? 'finished' as const : null,
    reason: notKept.has(intent.id) ? 'Not kept after comparing the attempts.' : intent.state === 'abandoned' ? intent.note ?? '' : '',
  }]))
  const summary = !execution ? '' : (attempts.length ? attempts : rows.filter(row => row.card !== null && row.kind !== 'attempt' && row.kind !== 'findings'))
    .map(row => {
      const intent = view.board.intents.find(intent => intent.id === row.card)
      if (!intent) return null
      const outcome = merged.has(intent.id) ? 'Merged' : approved === intent.id ? 'Approved' : notKept.has(intent.id) ? 'Not kept' : row.keep === 'kept' ? 'Kept' : row.status
      return outcome ? `#${intent.id} · ${intent.title} — ${outcome}` : null
    }).filter(Boolean).join('\n')
  return { summary, cards, notKept, interrupted, earlier }
}

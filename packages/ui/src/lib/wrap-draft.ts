import type { BoardEvidence, FlowExecution, GoalReceipt, GoalView, Lane } from '@harnessdesk/protocol'
import { comparisonResults, runStory } from '@harnessdesk/client/views'

import { reportsOf } from './archived'

export type WrapDraft = {
  readonly summary: string
  readonly cards: ReadonlyMap<number, { readonly resolution: 'finished' | 'dropped' | null; readonly reason: string }>
}

export type WrapFacts = WrapDraft & {
  readonly notKept: ReadonlySet<number>
  readonly interrupted: string | null
  readonly earlier: boolean
  /** The stop of the Run that did not accept each card. */
  readonly stopped: ReadonlyMap<number, string>
}

/**
 * The same observed picks the Run shows seed an editable receipt, never a guessed merge.
 *
 * A Run that stopped short (an answer no rule follows, a spent budget, a
 * stall, a stop, or the person's own answer ending it) has not accepted the
 * work its cards did, so its done cards are not offered as Finished. They
 * are left unanswered here, with `interrupted` saying why; `recordedDraft`
 * records them as Dropped with that reason unless the person says otherwise.
 * That is read per Run from the record: a Team run again after a stop keeps
 * the earlier Run's cards, and those were not accepted either. The card whose
 * answer ended a Run ("disagree" on a plan) is one of them.
 *
 * A Run that went on from a stopped one and finished did accept its work: its
 * own end speaks for both, and nobody is asked about the earlier cards one by
 * one. That holds where both worked in the project's own checkout, so that the
 * later work was made on the earlier. An attempt in a worktree of its own can
 * be left behind by the next one, and what went on from a declined plan went
 * on without it: those are left unanswered too.
 */
export const wrapDraft = (view: GoalView, execution: FlowExecution | null, evidence: BoardEvidence | undefined,
  runs: readonly FlowExecution[] = []): WrapFacts => {
  const { rows, attempts, merged, approved, notKept } = comparisonResults(execution, view.board.intents, evidence)
  const shortOf = (run: FlowExecution): string | null => {
    if (run.state === 'running') return null
    const story = runStory({ execution: run, cards: view.board.intents })
    // The dialog quotes this inside a sentence of its own, so a stop with a whole sentence for a title gives its short word.
    return story.state === 'needs-you' || story.state === 'stopped' ? story.unrouted?.status ?? story.title : null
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
  /* Card → the stop of the Run that did not accept it. */
  const unaccepted = new Map<number, string>()
  let interrupted: string | null = null
  let earlier = false
  for (const run of all) {
    const title = shortOf(run)
    if (!title || (wentOn.has(run.id) && run.end?.kind !== 'unrouted')) continue
    // The latest Run's reason leads; an earlier one speaks only when the latest finished.
    if (run === execution || interrupted === null) { interrupted = title; earlier = run !== execution }
    const people = new Set(run.document.format === 'agents' ? run.document.flow.roles.filter(one => one.kind === 'person').map(one => one.id) : [])
    for (const round of run.rounds) if (!people.has(round.role)) for (const card of round.cards) unaccepted.set(card, title)
    if (run.end?.kind === 'unrouted') unaccepted.set(run.end.card, title)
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
  return { summary, cards, notKept, interrupted, earlier, stopped: unaccepted }
}

/** The longest summary and card reason the wire takes. */
const SUMMARY_CHARS = 4000, REASON_CHARS = 2000

/**
 * What one press records: a card the facts answer for keeps that answer, and
 * every other one is Dropped with the reason the desk knows. Nothing is
 * recorded as Finished that was not accepted.
 */
export const recordedDraft = (view: GoalView, facts: WrapFacts): WrapDraft => {
  const cards = new Map(view.board.intents.map(intent => {
    const known = facts.cards.get(intent.id)
    if (known?.resolution === 'finished') return [intent.id, known]
    const stop = facts.stopped.get(intent.id)
    const why = known?.resolution === 'dropped' ? known.reason.trim() || 'Stopped before it finished.'
      : intent.state === 'blocked' && intent.blockedReason?.trim() ? `Blocked when the Team was put away: ${intent.blockedReason.trim()}`
      : stop ? `The Run stopped short (${stop}), so this was not accepted.`
      : 'Not finished when the Team was put away.'
    return [intent.id, { resolution: 'dropped' as const, reason: why.slice(0, REASON_CHARS) }]
  }))
  // The Run's own lines speak where the facts answered every card; elsewhere they could call a dropped card committed.
  const answered = view.board.intents.every(({ id }) => facts.cards.get(id)?.resolution)
  const lines = view.board.intents.map(({ id, title }) =>
    `#${id} · ${title} — ${cards.get(id)!.resolution === 'finished' ? 'Finished' : facts.notKept.has(id) ? 'Not kept' : 'Dropped'}`).join('\n')
  return { summary: ((answered && facts.summary) || lines || view.goal.sentence).slice(0, SUMMARY_CHARS), cards }
}

/**
 * Whether a member worked in a folder that is neither the project's nor one of
 * the Team's lanes, such as a conversation given to it with a worktree of its
 * own. What stays is looked at for lanes alone, so nothing is known here about
 * what becomes of it. A lane whose ports were released is still the Team's,
 * though the receipt no longer names it: `lanes` is the desk's own list.
 */
export const ownCheckouts = (receipt: Pick<GoalReceipt, 'revisions' | 'lanes'>,
  goal: Pick<GoalView['goal'], 'id' | 'cwd' | 'root'>, lanes: readonly Lane[]): boolean => {
  const known = new Set([goal.cwd, goal.root, ...receipt.lanes.map(lane => lane.cwd), ...lanes.filter(lane => lane.goal === goal.id).map(lane => lane.cwd)])
  return receipt.revisions.some(({ cwd }) => !known.has(cwd))
}

const SENTENCE_CHARS = 80

/** What the notice says once a Team is put away, and how much of each kind stayed. */
export const putAway = (receipt: GoalReceipt, own: boolean): { readonly message: string; readonly worktrees: number; readonly branches: number } => {
  const stayed = (what: 'worktree' | 'branch'): number => receipt.kept?.reduce((count, one) => one.what === what ? count + one.names.length : count, 0) ?? 0
  const worktrees = stayed('worktree'), branches = stayed('branch'), conversations = receipt.conversations?.stayed ?? 0, reports = receipt.conversations?.reports?.length ?? 0
  const things = [
    worktrees && `${worktrees} ${worktrees === 1 ? 'worktree' : 'worktrees'}`,
    branches && `${branches} ${branches === 1 ? 'branch' : 'branches'}`,
    conversations && `${conversations} member ${conversations === 1 ? 'conversation' : 'conversations'}`,
  ].filter(Boolean)
  const list = things.length > 2 ? `${things.slice(0, -1).join(', ')} and ${things.at(-1)}` : things.join(' and ')
  const name = receipt.sentence?.length > SENTENCE_CHARS ? `${receipt.sentence.slice(0, SENTENCE_CHARS - 1)}…` : receipt.sentence
  return {
    message: [name ? `“${name}” is put away.` : 'The Team is put away.',
      // Said only where the look covered every folder a member worked in.
      list ? `${list} stayed.` : receipt.kept && !own ? 'No branch or worktree stayed.' : '',
      reports && `${reportsOf(reports)} ${reports === 1 ? 'is' : 'are'} in the Trash.`].filter(Boolean).join(' '),
    worktrees, branches,
  }
}

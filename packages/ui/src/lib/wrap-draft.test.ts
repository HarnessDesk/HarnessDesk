import { expect, it } from 'vitest'
import type { FlowExecution, GoalReceipt, GoalView } from '@harnessdesk/protocol'
import { PREVIEW_GOAL } from '../preview/goal-fixture'
import { putAway, recordedDraft, wrapDraft } from './wrap-draft'
import { teamWordsFixture } from '../preview/team-words-fixture'
import { teamWordsRepairFixture } from '../preview/team-words-repairs-fixture'
import { encodeComparisonMerge } from './comparison-merge'

it.each([1, 2])('uses the verified person merge of attempt #%s over the referee pick', chosen => {
  const { input, view } = teamWordsRepairFixture(chosen)
  // The host stores the merge in the person card's handoff, without a review fact.
  expect(input.evidence!.cards.some(card => card.card === 6)).toBe(false)
  const draft = wrapDraft(view, input.execution, input.evidence)
  const other = chosen === 1 ? 2 : 1
  expect(draft.summary).toContain(`#${chosen} · Improve the session store — Merged`)
  expect(draft.summary).toContain(`#${other} · Improve the session store — Not kept`)
  expect(draft.notKept).toEqual(new Set([other]))
  expect(draft.cards.get(chosen)).toEqual({ resolution: 'finished', reason: '' })
  expect(draft.cards.get(other)).toEqual({ resolution: 'dropped', reason: 'Not kept after comparing the attempts.' })
  expect(wrapDraft(view, input.execution, undefined).summary).toBe(draft.summary)
})

it.each(['other run', 'agent card', 'unknown attempt'])('does not trust a merge receipt for %s', invalid => {
  const { input, view } = teamWordsRepairFixture()
  const cards = view.board.intents.map(card => {
    if (invalid === 'agent card' && card.id === 6) return { ...card, handoff: null }
    if (card.id !== (invalid === 'agent card' ? 5 : 6)) return card
    return { ...card, outcome: 'merged', handoff: encodeComparisonMerge({ version: 1,
      run: invalid === 'other run' ? 'other-run' : input.execution.id, card: invalid === 'unknown attempt' ? 99 : 2,
      revision: 'b'.repeat(40), commit: 'c'.repeat(40), branch: 'main', at: 1_800_000_000_000,
    }) }
  })
  const draft = wrapDraft({ ...view, board: { ...view.board, intents: cards } }, input.execution, input.evidence)
  expect(draft.summary).toContain('#1 · Improve the session store — Kept')
  expect(draft.summary).not.toContain('Merged')
  expect(draft.notKept).toEqual(new Set([2]))
})

it('never upgrades a referee pick to a merge without the merge observation', () => {
  const { input, view } = teamWordsFixture()
  const evidence = { ...input.evidence!, cards: input.evidence!.cards.filter(card => card.card !== 6) }
  const draft = wrapDraft(view, input.execution, evidence)
  expect(draft.summary).toContain('#1 · Improve the session store — Kept')
  expect(draft.summary).not.toContain('Merged')
  expect(draft.cards.get(2)).toEqual({ resolution: 'dropped', reason: 'Not kept after comparing the attempts.' })
})

it('keeps unknown picks unknown when the evidence is unavailable', () => {
  const { input, view } = teamWordsFixture()
  const draft = wrapDraft(view, input.execution, undefined)
  expect(draft.notKept.size).toBe(0)
  expect(draft.summary).not.toMatch(/Merged|Kept|Not kept/)
})

it('does not offer an agent’s card as Finished when its Run stopped short and waits on the person', () => {
  const { input, view } = teamWordsFixture()
  const execution = { ...input.execution, state: 'stalled' as const, end: { kind: 'budget' as const, which: 'rounds' as const, used: 3 } }
  const people = new Set(execution.document.format === 'agents' ? execution.document.flow.roles.filter(one => one.kind === 'person').map(one => one.id) : [])
  const agentDone = view.board.intents.filter(card => card.state === 'done' && execution.rounds.some(round => !people.has(round.role) && round.cards.includes(card.id)))
  expect(agentDone.length).toBeGreaterThan(0)
  const draft = wrapDraft(view, execution, undefined)
  expect(draft.interrupted).toBe('Round budget reached')
  for (const card of agentDone) expect(draft.cards.get(card.id)?.resolution).toBeNull()
  // The same cards are Finished once the Run reached its end.
  const settled = wrapDraft(view, { ...input.execution, state: 'settled', end: { kind: 'complete' } }, undefined)
  expect(settled.interrupted).toBeNull()
  for (const card of agentDone) expect(settled.cards.get(card.id)?.resolution).toBe('finished')
})

/*
 * Recorded on a desk before a person's answer ending a Run was its own story:
 * Runs 1 and 2 ended on Propose answering disagree, and Run 3 on the person
 * answering disagree at Align, so Build never ran. Nothing was accepted.
 */
it('starts every card of a declined plan and of the stopped Runs before it undecided', () => {
  const roles = [
    { id: 'propose', kind: 'agent' as const, uses: ['requirements-analyst'], seats: [], isolate: false, grant: 'read' as const, independentOf: [] },
    { id: 'align', kind: 'person' as const, outcomes: ['agreed', 'disagree'] },
    { id: 'build', kind: 'agent' as const, uses: ['implementer'], seats: [], isolate: false, grant: 'edit' as const, independentOf: [] },
  ]
  const run = (id: string, startedAt: number, rounds: [string, number][], card: number): FlowExecution => ({
    version: 2, id, goal: PREVIEW_GOAL.goal.id, state: 'settled', startedAt, legacyRun: null, operations: [],
    reason: `"Card" (#${card}) answered disagree; no rule continues from it, so this waits for you`,
    end: { kind: 'unrouted', card, outcome: 'disagree' },
    rounds: rounds.map(([role, one], index) => ({ n: index + 1, role, cards: [one], seats: [], evidence: [], state: 'closed', cause: index ? 'rule' : 'seed' })),
    document: { format: 'agents', flow: { version: 2, name: 'Alignment', inputs: [], roles, rules: [], seed: { role: 'propose', title: 'Plan' }, messaging: 'board-only', wait: 1 } },
  } as unknown as FlowExecution)
  const runs = [run('run-1', 1, [['propose', 1]], 1), run('run-2', 2, [['propose', 2]], 2), run('run-3', 3, [['propose', 3], ['align', 4]], 4)]
  const intents = [1, 2, 3, 4].map(id => ({ id, title: `Card ${id}`, state: 'done' as const, role: id === 4 ? 'align' : 'propose',
    files: [], dependsOn: [], createdAt: 1, updatedAt: 1, claim: null }))
  const view = { ...PREVIEW_GOAL, board: { ...PREVIEW_GOAL.board, intents } } as GoalView
  const draft = wrapDraft(view, runs[2]!, undefined, runs)
  expect(draft.interrupted).toBe('You answered disagree')
  for (const id of [1, 2, 3, 4]) expect(draft.cards.get(id)?.resolution, `#${id}`).toBeNull()
  // Without the earlier Runs, only the latest Run's own cards are read.
  const latest = wrapDraft(view, runs[2]!, undefined)
  expect([3, 4].map(id => latest.cards.get(id)?.resolution)).toEqual([null, null])
  expect([1, 2].map(id => latest.cards.get(id)?.resolution)).toEqual(['finished', 'finished'])
  // A completed Run accepts its cards.
  const complete = { ...runs[2]!, end: { kind: 'complete' as const }, reason: null }
  expect(wrapDraft(view, complete, undefined, [complete]).cards.get(3)?.resolution).toBe('finished')
})

it('takes a stopped Run’s cards as accepted once the Run that went on from it finished', () => {
  const roles = [
    { id: 'writer', kind: 'agent' as const, uses: ['implementer'], seats: [], isolate: false, grant: 'edit' as const, independentOf: [] },
    { id: 'reviewer', kind: 'agent' as const, uses: ['code-reviewer'], seats: [], isolate: false, grant: 'read' as const, independentOf: [] },
  ]
  const run = (id: string, startedAt: number, cards: [number, number], more: Partial<FlowExecution>): FlowExecution => ({
    version: 2, id, goal: PREVIEW_GOAL.goal.id, state: 'settled', startedAt, legacyRun: null, operations: [], reason: null, end: { kind: 'complete' },
    rounds: roles.map(({ id: role }, index) => ({ n: index + 1, role, cards: [cards[index]!], seats: [], evidence: [], state: 'closed', cause: index ? 'rule' : 'seed' })),
    document: { format: 'agents', flow: { version: 2, name: 'Write and review', inputs: [], roles, rules: [], seed: { role: 'writer', title: 'Write' }, messaging: 'board-only', wait: 1 } },
    ...more,
  } as unknown as FlowExecution)
  const intents = [1, 2, 3, 4].map(id => ({ id, title: `Card ${id}`, state: 'done' as const, role: id % 2 ? 'writer' : 'reviewer', files: [], dependsOn: [], createdAt: 1, updatedAt: 1, claim: null }))
  const view = { ...PREVIEW_GOAL, board: { ...PREVIEW_GOAL.board, intents } } as GoalView
  const stopped = run('run-1', 1, [1, 2], { state: 'stalled', end: null, reason: 'A Seat stopped without finishing its card.' })
  const resolutions = (draft: ReturnType<typeof wrapDraft>) => [1, 2, 3, 4].map(id => draft.cards.get(id)?.resolution)

  const wentOn = run('run-2', 2, [3, 4], { continues: 'run-1' })
  const draft = wrapDraft(view, wentOn, undefined, [stopped, wentOn])
  expect(draft.interrupted).toBeNull()
  expect(resolutions(draft)).toEqual(['finished', 'finished', 'finished', 'finished'])

  // Through a Run between them that stopped too.
  const third = wrapDraft(view, run('run-3', 3, [3, 4], { continues: 'run-2' }), undefined, [stopped, run('run-2', 2, [3, 4], { continues: 'run-1', state: 'stalled', end: null, reason: 'Stopped again.' })])
  expect(resolutions(third)).toEqual(['finished', 'finished', 'finished', 'finished'])

  // A separate Run accepts nothing of the stopped one, and the question names which Run it is about.
  const apart = run('run-2', 2, [3, 4], {})
  const separate = wrapDraft(view, apart, undefined, [stopped, apart])
  expect(separate).toMatchObject({ interrupted: 'Run needs attention', earlier: true })
  expect(resolutions(separate)).toEqual([null, null, 'finished', 'finished'])

  // Nor does a Run that itself stopped, or one that went on from an answer that ended the plan.
  const again = run('run-2', 2, [3, 4], { continues: 'run-1', state: 'stalled', end: null, reason: 'Stopped again.' })
  expect(wrapDraft(view, again, undefined, [stopped, again])).toMatchObject({ interrupted: 'Run needs attention', earlier: false })
  expect(resolutions(wrapDraft(view, again, undefined, [stopped, again]))).toEqual([null, null, null, null])
  // Nor for an attempt in a worktree of its own, which the next one can leave behind.
  const isolated = (one: FlowExecution, role = 'writer'): FlowExecution => ({ ...one, document: { format: 'agents', flow: { ...(one.document as { flow: object }).flow,
    roles: roles.map(each => ({ ...each, grant: each.id === 'writer' ? 'edit' : 'read', isolate: each.id === role })) } } }) as unknown as FlowExecution
  expect(resolutions(wrapDraft(view, isolated(wentOn), undefined, [isolated(stopped), isolated(wentOn)]))).toEqual([null, null, 'finished', 'finished'])
  // A reviewer's worktree holds nobody's work.
  expect(resolutions(wrapDraft(view, isolated(wentOn, 'reviewer'), undefined, [isolated(stopped, 'reviewer'), isolated(wentOn, 'reviewer')]))).toEqual(['finished', 'finished', 'finished', 'finished'])
  expect(resolutions(wrapDraft({ ...view, goal: { ...view.goal, at: 'a'.repeat(40) } } as GoalView, wentOn, undefined, [stopped, wentOn]))).toEqual([null, null, 'finished', 'finished'])
  const declined = run('run-1', 1, [1, 2], { end: { kind: 'unrouted', card: 2, outcome: 'disagree' } })
  expect(resolutions(wrapDraft(view, wentOn, undefined, [declined, wentOn]))).toEqual([null, null, 'finished', 'finished'])
})

it('records a stopped Run’s unaccepted cards as Dropped with that stop, and writes the summary from what it records', () => {
  const { input, view } = teamWordsFixture()
  const execution = { ...input.execution, state: 'stalled' as const, end: { kind: 'budget' as const, which: 'rounds' as const, used: 3 } }
  const facts = wrapDraft(view, execution, undefined)
  const undecided = view.board.intents.filter(card => !facts.cards.get(card.id)?.resolution)
  expect(undecided.length).toBeGreaterThan(0)
  const recorded = recordedDraft(view, facts)
  for (const card of undecided) expect(recorded.cards.get(card.id)).toEqual({ resolution: 'dropped', reason: 'The Run stopped short (Round budget reached), so this was not accepted.' })
  for (const card of view.board.intents) expect(recorded.cards.get(card.id)?.resolution).not.toBeNull()
  // The Run's own lines would call a dropped card committed.
  for (const card of undecided) expect(recorded.summary).toContain(`#${card.id} · ${card.title} — Dropped`)
  // Where the facts answer every card, the Run's lines stand.
  const settled = wrapDraft(view, input.execution, input.evidence ?? undefined)
  expect(recordedDraft(view, settled).summary).toBe(settled.summary)
})

it('says once a Team is put away that its test reports are in the Trash', () => {
  const receipt = { sentence: 'Ship', kept: [], conversations: { archived: 2, stayed: 0, reports: ['output/', 'output/'] } } as unknown as GoalReceipt
  expect(putAway(receipt, false).message).toBe('“Ship” is put away. No branch or worktree stayed. 2 test reports are in the Trash.')
  expect(putAway({ ...receipt, conversations: { archived: 2, stayed: 0 } }, false).message).toBe('“Ship” is put away. No branch or worktree stayed.')
})

import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ReviewCandidate } from '@harnessdesk/protocol'
import { shownOutcome } from '@harnessdesk/client/views'

import { builtinAgentRoot, builtinFlowRoot } from '../src/host.js'
import { answer, board, claimed, cwdOf, desk, E2E, execution, explained, git, person, review, scopeOf, settled, shipped, start, TASK, whenChanged, write } from './fixtures/flow-host-evidence.js'

/*
 * The remaining shipped flows — `alignment`, `mechanical-contest` and
 * `staged-relay` — each run once to their end, plus the census that every
 * flow this repository ships is one the `flow-host-evidence-*.test.ts`
 * files run. Split out of `flow-host-evidence.test.ts` (see that file's
 * sibling `-comparison`, `-investigation` and `-review` files) so no single
 * file's cases add up to the suite's `--test-timeout`; the rig they all
 * share lives in `test/fixtures/flow-host-evidence.ts`.
 */

test('the alignment flow reaches its end', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await shipped(d, 'alignment'), TASK)
  await answer(d, (await claimed(d, run.goal, 'propose', 1))[0]!, 'agreed')
  await person(d, run.goal, 'align', 'agreed')
  await write(d, (await claimed(d, run.goal, 'build', 1))[0]!, 'built')
  await settled(d, run.id)
})

test('the alignment flow sends a plan back with the person’s feedback, and ends on a disagree', E2E, async (t) => {
  const d = await desk(t)
  /* Every order a Seat was sent, as the agent reads it. A Seat's brief is a turn of its own, which ends here, so the
     order its card was held for is sent rather than left for `await_work`. */
  const sent: string[] = []
  for (const runtime of d.runtimes) runtime.onSend = (session, text, opts) => {
    sent.push(text)
    if (opts?.recordAs === 'notice' && text.startsWith('Do the ')) setTimeout(() => session.finish(), 0)
  }
  const run = await start(d, await shipped(d, 'alignment'), TASK)
  const proposed = (await claimed(d, run.goal, 'propose', 1))[0]!
  assert.doesNotMatch(await d.host.teamPlane.complete(proposed.id, { outcome: 'agreed', handoff: 'Plan: one importer, one parser.' }, scopeOf(proposed)), /^Refused/)
  const align = await explained(d, run.goal, whenChanged(d, async () => (await board(d, run.goal)).find((one) => one.role === 'align' && one.state !== 'done') ?? null, 'the align card'))
  await d.host.call('team/intent', { room: run.goal, id: align.id, action: 'done', outcome: 'revise', context: 'Split the importer from the parser.' })
  const revised = (await claimed(d, run.goal, 'propose', 1))[0]!
  assert.ok(revised.dependsOn.includes(align.id), 'the revised plan reads the feedback the person left on the align card')
  assert.equal((await board(d, run.goal)).find((one) => one.id === align.id)?.handoff, 'Split the importer from the parser.')
  /* The proposer reads it: the host claims the card for its Seat, so the order it is sent is the only place the
     feedback can reach the agent (sam-58: the next proposer said no feedback text was reachable). */
  const order = await whenChanged(d, () => sent.find((text) => text.startsWith(`Card #${revised.id} `)) ?? null, 'the revised proposer’s order')
  assert.match(order, /The person’s revision request on #\d+ — Agree the plan before anything is built, in their own words/, order)
  assert.ok(order.includes('Split the importer from the parser.'), 'the person’s feedback, verbatim')
  assert.ok(order.includes('Plan: one importer, one parser.'), 'and the plan it answers')
  // A Seat that asks for work instead, its card already claimed for it, is handed the same words.
  const asked = await d.host.teamPlane.awaitWork(scopeOf(revised), { blockMs: 1000 })
  assert.match(asked, new RegExp(`^work: #${revised.id} `))
  assert.ok(asked.includes('The person’s revision request on #') && asked.includes('Split the importer from the parser.'), asked)
  await answer(d, revised, 'agreed')
  await person(d, run.goal, 'align', 'disagree')
  const ended = await whenChanged(d, async () => { const now = await execution(d, run.id); return now.state === 'running' ? null : now }, 'the run to end')
  assert.equal(ended.end?.kind, 'unrouted')
  assert.deepEqual(ended.rounds.map(one => one.role), ['propose', 'align', 'propose', 'align'])
})

test('the mechanical contest flow reaches its end', E2E, async (t) => {
  const d = await desk(t)
  await assert.rejects(readFile(join(d.root, 'script', 'flow-contest.sh')), { code: 'ENOENT' })
  const run = await start(d, await shipped(d, 'mechanical-contest'), TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  const [first, second] = competitors
  const made = await write(d, first!, 'attempt 1')
  // Even one that started from the other is an attempt beside it, not its repair.
  await git(cwdOf(d, second!), 'reset', '-q', '--hard', made)
  await write(d, second!, 'attempt 2')
  await person(d, run.goal, 'referee', 'merged')
  const done = await settled(d, run.id)
  assert.deepEqual(done.rounds.map(one => one.role), ['competitor', 'referee'])
  assert.equal(done.operations.some(one => one.kind === 'check'), false)
  assert.equal(await d.host.call('flow/branch-work', { run: run.id }), null)
})

test('the staged relay flow reaches its end', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await shipped(d, 'staged-relay'), TASK)
  await answer(d, (await claimed(d, run.goal, 'analyze', 1))[0]!, 'agreed')
  await write(d, (await claimed(d, run.goal, 'build', 1))[0]!, 'built')
  await review(d, (await claimed(d, run.goal, 'test_review', 1))[0]!, 'approve')
  await person(d, run.goal, 'ship', 'shipped')
  await settled(d, run.id)
})

test('a finished plain person step offers the Team revision until it reaches the destination', E2E, async (t) => {
  const d = await desk(t)
  const base = await git(d.root, 'rev-parse', 'main')
  const run = await start(d, `
version: 2
name: Finish a change
inputs:
  work: { label: Work }
roles:
  writer: { kind: agent, uses: implementer, grant: edit }
  referee: { kind: person, outcomes: [merged, dropped] }
complete: { referee: [merged, dropped] }
seed: { role: writer, title: "{{work}}" }
rules:
  - id: ask
    on: writer
    then: { role: referee, title: Finish the change }
`, { work: TASK.task })
  const revision = await write(d, (await claimed(d, run.goal, 'writer', 1))[0]!, 'written', 'committed')
  const card = await person(d, run.goal, 'referee', 'merged')
  const done = await settled(d, run.id)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)?.outcome, 'merged')
  assert.match(done.reason ?? '', /answered approved/)
  assert.equal(await git(d.root, 'rev-parse', 'main'), base)
  const work = await d.host.call('flow/branch-work', { run: run.id })
  assert.deepEqual(work, { branch: 'work', revision, destination: 'main', base })
  await assert.rejects(d.host.call('flow/branch-work/merge', { run: run.id, ...work!, base: revision }), /destination changed/)
  assert.equal(await git(d.root, 'rev-parse', 'main'), base)
  await git(d.root, 'commit', '--allow-empty', '-m', 'Later work on the branch')
  const later = await git(d.root, 'rev-parse', 'work')
  assert.deepEqual(await d.host.call('flow/branch-work/merge', { run: run.id, ...work! }), { branch: 'main', commit: revision })
  assert.equal(await git(d.root, 'rev-parse', 'main'), revision)
  assert.equal(await git(d.root, 'rev-parse', 'work'), later)
  assert.equal(await git(d.root, 'branch', '--show-current'), 'work')
  assert.equal(await d.host.call('flow/branch-work', { run: run.id }), null)
  await assert.rejects(d.host.call('flow/branch-work/merge', { run: run.id, ...work! }), /destination changed/)
})

for (const answered of ['merged', 'dropped']) test(`a repair on a branch of its own is offered with the work it goes on from (${answered})`, E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, `
version: 2
name: Finish a change
inputs:
  work: { label: Work }
roles:
  writer: { kind: agent, uses: implementer, grant: edit }
  repair: { kind: agent, uses: implementer, grant: edit }
  referee: { kind: person, outcomes: [merged, dropped] }
complete: { referee: [merged, dropped] }
seed: { role: writer, title: "{{work}}" }
rules:
  - id: again
    on: writer
    then: { role: repair, title: Answer the review }
  - id: ask
    on: repair
    then: { role: referee, title: Finish the change }
`, { work: TASK.task })
  const first = await write(d, (await claimed(d, run.goal, 'writer', 1))[0]!, 'written', 'committed')
  const repair = (await claimed(d, run.goal, 'repair', 1))[0]!
  await git(cwdOf(d, repair), 'checkout', '-q', '-b', 'repair')
  const revision = await write(d, repair, 'repaired', 'committed')
  await person(d, run.goal, 'referee', answered)
  await settled(d, run.id)
  if (answered === 'dropped') return assert.equal(await d.host.call('flow/branch-work', { run: run.id }), null)
  const work = await d.host.call('flow/branch-work', { run: run.id })
  // The project was on `work` when the Run started, so that is where the repair goes back to.
  assert.deepEqual(work, { branch: 'repair', revision, destination: 'work', base: first })
  // The same files on the destination under another commit, as a squash leaves them: nothing is left to merge.
  await git(d.root, 'branch', '-f', 'work', await git(d.root, 'commit-tree', `${revision}^{tree}`, '-p', first, '-m', 'Squashed'))
  assert.equal(await d.host.call('flow/branch-work', { run: run.id }), null)
  await git(d.root, 'branch', '-f', 'work', first)
  assert.deepEqual(await d.host.call('flow/branch-work/merge', { run: run.id, ...work! }), { branch: 'work', commit: revision })
  assert.equal(await d.host.call('flow/branch-work', { run: run.id }), null)
})

for (const merge of [false, true]) test(`Write and review offers the reviewed attempt on the shared merge destination (${merge ? 'Merge' : 'I merged it'})`, E2E, async (t) => {
  const d = await desk(t)
  // Keep the shipped writer's answers and maximum; the Flow narrows it to
  // edit and routes on committed work without a pull request.
  const implementer = await readFile(join(builtinAgentRoot(), 'implementer', 'AGENT.md'), 'utf8')
  await writeFile(join(d.stateDir, 'agents', 'implementer', 'AGENT.md'), implementer.replace(/^prefer:.*$/m, 'prefer: [fake]'))
  const run = await start(d, await shipped(d, 'fix-and-review'), { work: TASK.task })
  const [fixer] = await claimed(d, run.goal, 'writer', 1)
  const branch = await git(cwdOf(d, fixer!), 'symbolic-ref', '--short', 'HEAD')
  const head = await write(d, fixer!, 'written', 'committed')
  assert.equal(d.host.registry.get(fixer!.claim!.runtime as never, fixer!.claim!.sessionId as never)?.seatedAs?.ceiling?.level, 'edit')
  const [reviewer] = await claimed(d, run.goal, 'reviewer', 1)
  assert.notEqual(reviewer!.claim!.runtime, fixer!.claim!.runtime, 'the reviewer is independent of the writer')
  await review(d, reviewer!, 'approve')
  const handoff = await whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'referee' && card.state === 'open') ?? null, 'the merge decision')
  // One destination in the title, the detail and the answer: this Team publishes nothing (UX round 12-15, sam-72).
  assert.equal(handoff.title, 'Merge the reviewed change into main')
  assert.match(handoff.detail ?? '', new RegExp(`^Merge revision ${head.slice(0, 7)} on ${branch} into main, or drop it\\.`))
  assert.doesNotMatch(`${handoff.title} ${handoff.detail}`, /publish|push|pull request/i)
  // Like the repository UI: leave the writer's shared checkout for the
  // destination; the person either merges externally or uses the dialog.
  await git(d.root, 'checkout', '-q', 'main')
  if (!merge) await git(d.root, 'merge', '-q', '--no-ff', branch, '-m', 'Merge the reviewed attempt')
  const candidates = await d.host.call('flow/review/candidates', { run: run.id, card: handoff.id }) as readonly ReviewCandidate[]
  assert.deepEqual(candidates.map(({ card, at, branch }) => ({ card, at, branch })), [
    { card: fixer!.id, at: head, branch },
  ], 'the publication referee offers exactly the committed attempt the independent reviewer approved')
  assert.equal(candidates[0]!.unreviewed, undefined)
  assert.ok(handoff.detail?.includes(`revision ${head.slice(0, 7)} on ${branch}`), `the person sees the short revision and its branch: ${handoff.detail}`)
  assert.ok(!handoff.detail?.includes(head), 'the card names a short revision, never the full one')
  assert.equal(await git(d.root, 'symbolic-ref', '--short', 'HEAD'), 'main')
  assert.equal(d.forge.open.size, 0, 'no pull request exists before the person answers')
  assert.equal(d.forge.pullRequests.size, 0)
  await d.host.call('flow/review/decide', { run: run.id, card: handoff.id, candidate: candidates[0]!.id, verdict: 'merged', expectedBranch: 'main', merge })
  const done = await settled(d, run.id)
  await git(d.root, 'merge-base', '--is-ancestor', head, 'main')
  assert.equal((await board(d, run.goal)).find(card => card.id === handoff.id)?.outcome, 'merged')
  assert.deepEqual(done.rounds.map((one) => one.role), ['writer', 'reviewer', 'referee'])
})

/* A new project has one branch and the Team works on it: there was no other branch to name, so the person could only
   drop reviewed work that was already where it belongs (the first Team with real agents, 2026-12-24). */
test('Write and review on the project\'s own branch asks for an answer, not a merge into itself', E2E, async (t) => {
  const d = await desk(t, undefined, { onMain: true })
  const implementer = await readFile(join(builtinAgentRoot(), 'implementer', 'AGENT.md'), 'utf8')
  await writeFile(join(d.stateDir, 'agents', 'implementer', 'AGENT.md'), implementer.replace(/^prefer:.*$/m, 'prefer: [fake]'))
  const run = await start(d, await shipped(d, 'fix-and-review'), { work: TASK.task })
  const [fixer] = await claimed(d, run.goal, 'writer', 1)
  assert.equal(await git(cwdOf(d, fixer!), 'symbolic-ref', '--short', 'HEAD'), 'main')
  const head = await write(d, fixer!, 'written', 'committed')
  await review(d, (await claimed(d, run.goal, 'reviewer', 1))[0]!, 'approve')
  const handoff = await whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'referee' && card.state === 'open') ?? null, 'the decision')
  assert.equal(handoff.title, 'Approve the reviewed change')
  assert.ok(handoff.detail?.startsWith(`Revision ${head.slice(0, 7)} is already on main, where this Team worked. Approve it, or drop it. Findings still open: 0.`), handoff.detail ?? '')
  const [candidate] = await d.host.call('flow/review/candidates', { run: run.id, card: handoff.id }) as readonly ReviewCandidate[]
  assert.equal(candidate?.branch, 'main')
  await d.host.call('flow/review/decide', { run: run.id, card: handoff.id, candidate: candidate!.id, verdict: 'merged', expectedBranch: 'main', merge: false })
  await settled(d, run.id)
  const answered = (await board(d, run.goal)).find(card => card.id === handoff.id)!
  assert.equal(answered.outcome, 'merged', 'the word a Flow routes on')
  assert.equal(shownOutcome(answered, true), 'approved', 'the word a person is told, since nothing was merged')
  const said = (await d.host.call('team/state', { room: run.goal }) as { channel: readonly { kind: string; intent?: number; signal?: string; detail?: string | null }[] }).channel
    .find((one) => one.kind === 'signal' && one.signal === 'completed' && one.intent === handoff.id)
  assert.equal(said?.detail, 'you answered approved', 'and what the Team’s chat keeps')
  const { reason } = await d.host.call('flow/execution', { run: run.id }) as { reason: string | null }
  assert.match(reason ?? '', /answered approved; /, 'and the reason the Run ended says the same')
  assert.equal(await git(d.root, 'rev-parse', 'main'), head, 'the branch is where the writer left it')
  assert.equal(await d.host.call('flow/branch-work', { run: run.id }), null)
})

test('Write and review offers another review when the branch moved after the approval', E2E, async (t) => {
  const d = await desk(t)
  const implementer = await readFile(join(builtinAgentRoot(), 'implementer', 'AGENT.md'), 'utf8')
  await writeFile(join(d.stateDir, 'agents', 'implementer', 'AGENT.md'), implementer.replace(/^prefer:.*$/m, 'prefer: [fake]'))
  const run = await start(d, await shipped(d, 'fix-and-review'), { work: TASK.task })
  const [fixer] = await claimed(d, run.goal, 'writer', 1)
  const cwd = cwdOf(d, fixer!)
  const branch = await git(cwd, 'symbolic-ref', '--short', 'HEAD')
  const approved = await write(d, fixer!, 'written', 'committed')
  await review(d, (await claimed(d, run.goal, 'reviewer', 1))[0]!, 'approve')
  const referee = await whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'referee' && card.state === 'open') ?? null, 'the first referee')
  const candidates = async (card: number): Promise<readonly ReviewCandidate[]> =>
    await d.host.call('flow/review/candidates', { run: run.id, card }) as readonly ReviewCandidate[]

  // 1. The approved head is the branch tip: nothing is unreviewed, and another review is refused.
  const [first] = await candidates(referee.id)
  assert.equal(first?.at, approved)
  assert.equal(first?.unreviewed, undefined, 'the approved head is the head the person sees')
  await assert.rejects(d.host.call('flow/review/again', { run: run.id, card: referee.id }), /has not moved/)

  // 2. The writer commits on top: the person is told which commit the review approved.
  await writeFile(join(cwd, 'attempt.txt'), 'written, then changed\n')
  await git(cwd, 'commit', '-q', '-am', 'changed after the review')
  const moved = await git(cwd, 'rev-parse', 'HEAD')
  const [later] = await candidates(referee.id)
  assert.equal(later?.at, moved)
  assert.deepEqual(later?.unreviewed, { approved })
  // Leaving the shared checkout for the destination still follows the
  // attempt's current branch tip, rather than freezing the old approval.
  await git(cwd, 'checkout', '-q', 'main')
  const [away] = await candidates(referee.id)
  assert.equal(away?.at, moved)
  assert.equal(away?.branch, branch)
  assert.deepEqual(away?.unreviewed, { approved })
  await git(cwd, 'checkout', '-q', branch)

  // 3. Review again: the referee card is set aside and a reviewer reads the moved head.
  await d.host.call('flow/review/again', { run: run.id, card: referee.id })
  const setAside = (await board(d, run.goal)).find(card => card.id === referee.id)
  assert.equal(setAside?.state, 'abandoned')
  const [second] = await claimed(d, run.goal, 'reviewer', 1)
  await review(d, second!, 'approve', moved)

  // 4. A second referee names the new short revision, and its answer ends the run.
  const again = await whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'referee' && card.state === 'open') ?? null, 'the second referee')
  assert.notEqual(again.id, referee.id)
  assert.ok(again.detail?.includes(`revision ${moved.slice(0, 7)} on ${branch}`), `the second referee names the moved head: ${again.detail}`)
  const [settledCandidate] = await candidates(again.id)
  assert.equal(settledCandidate?.unreviewed, undefined)
  await d.host.call('flow/review/decide', { run: run.id, card: again.id, candidate: settledCandidate!.id, verdict: 'dropped' })
  const done = await settled(d, run.id)
  assert.deepEqual(done.rounds.map((one) => one.role), ['writer', 'reviewer', 'referee', 'reviewer', 'referee'])
  assert.equal(done.findings?.closedRounds.length, 5, 'every round stays in the record')
  assert.deepEqual(done.rounds.map(one => one.personRequested), [undefined, undefined, 3, 3, 3])
})

test('a person can send the reviewed change back at the round limit and the writer and reviewer take another pass', E2E, async t => {
  const d = await desk(t)
  const implementer = await readFile(join(builtinAgentRoot(), 'implementer', 'AGENT.md'), 'utf8')
  await writeFile(join(d.stateDir, 'agents', 'implementer', 'AGENT.md'), implementer.replace(/^prefer:.*$/m, 'prefer: [fake]'))
  const orders: string[] = []
  for (const runtime of d.runtimes) runtime.onSend = (session, text, opts) => {
    orders.push(text)
    if (opts?.recordAs === 'notice' && !text.includes('Card #')) setTimeout(() => session.finish(), 0)
  }
  const flow = (await shipped(d, 'fix-and-review')).replace('rounds: 7', 'rounds: 3')
  const run = await start(d, flow, { work: TASK.task })
  const first = (await claimed(d, run.goal, 'writer', 1))[0]!
  const approved = await write(d, first, 'first change', 'committed')
  await review(d, (await claimed(d, run.goal, 'reviewer', 1))[0]!, 'approve')
  const gate = () => whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'referee' && card.state === 'open') ?? null, 'the person’s merge decision')
  const original = await gate()
  const feedback = 'Keep {{work}} literal.\n  Handle the retry error before merging.'
  await d.host.call('flow/review/again', { run: run.id, card: original.id, feedback })
  const writer = (await claimed(d, run.goal, 'writer', 1))[0]!
  assert.deepEqual(writer.dependsOn, [first.id])
  assert.equal(await git(cwdOf(d, writer), 'rev-parse', 'HEAD'), approved)
  assert.equal(writer.personAdditions, feedback)
  const order = await whenChanged(d, () => orders.find(text => text.includes(`Card #${writer.id} `)) ?? null, 'the writer’s revision order')
  assert.ok(order.includes(feedback))
  const revised = await write(d, writer, 'revised change', 'committed')
  await review(d, (await claimed(d, run.goal, 'reviewer', 1))[0]!, 'approve', revised)
  const next = await gate()
  assert.notEqual(next.id, original.id)
  assert.ok(next.detail?.includes(revised.slice(0, 7)))
  const [attempt] = await d.host.call('flow/review/candidates', { run: run.id, card: next.id })
  await d.host.call('flow/review/decide', { run: run.id, card: next.id, candidate: attempt!.id, verdict: 'dropped' })
  const done = await settled(d, run.id)
  assert.deepEqual(done.rounds.map(one => one.role), ['writer', 'reviewer', 'referee', 'writer', 'reviewer', 'referee'])
  assert.deepEqual(done.rounds.map(one => one.personRequested), [undefined, undefined, 3, 3, 3, 3])
  assert.equal(done.findings?.budget.rounds, 3)
})

test('every flow that ships is one the flow-host-evidence files run to its end', async () => {
  const ids = (await readdir(builtinFlowRoot())).filter((one) => one.endsWith('.yml')).map((one) => one.slice(0, -4)).sort()
  assert.deepEqual(ids, ['alignment', 'comparison', 'fan-out', 'fix-and-review', 'independent-review', 'investigation', 'mechanical-contest', 'review', 'review-pr', 'staged-relay'])
})

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { FlowExecution, Intent, PhoneTeamRun, ReviewCandidate } from '@harnessdesk/protocol'

import { goalFile } from '../src/goals/store.js'
import { builtinAgentRoot, Host } from '../src/host.js'
import { StateStore } from '../src/index.js'
import { asked, board, claimed, cwdOf, desk, E2E, execution, git, review, scopeOf, settled, shipped, start, TASK, terminal, write, type Desk } from './fixtures/flow-host-evidence.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/*
 * A Team in a project with one branch may commit its fix there and only make a branch of its own for a later repair.
 * The person was then asked about the repair alone, and told that nothing of the Team's was on the branch yet (#2932).
 */

/** The shipped "Write and review", with its shipped writer, on a project that has `main` and nothing else. */
const started = async (t: TestContext, source?: string): Promise<{ d: Desk; run: FlowExecution; before: string }> => {
  const d = await desk(t, undefined, { onMain: true })
  const implementer = await readFile(join(builtinAgentRoot(), 'implementer', 'AGENT.md'), 'utf8')
  await writeFile(join(d.stateDir, 'agents', 'implementer', 'AGENT.md'), implementer.replace(/^prefer:.*$/m, 'prefer: [fake]'))
  const before = await git(d.root, 'rev-parse', 'main')
  return { d, run: await start(d, source ?? await shipped(d, 'fix-and-review'), { work: TASK.task }), before }
}
const writer = async (d: Desk, run: FlowExecution): Promise<Intent> => (await claimed(d, run.goal, 'writer', 1))[0]!
const reviewer = async (d: Desk, run: FlowExecution): Promise<Intent> => (await claimed(d, run.goal, 'reviewer', 1))[0]!
const candidatesOf = async (d: Desk, run: FlowExecution, card: Intent): Promise<readonly ReviewCandidate[]> =>
  await d.host.call('flow/review/candidates', { run: run.id, card: card.id }) as readonly ReviewCandidate[]

/** The fix on `main` in the first round, its repair on a branch the writer makes in the second. */
const movedAway = async (t: TestContext) => {
  const { d, run, before } = await started(t)
  const first = await writer(d, run)
  const fix = await write(d, first, 'the fix', 'committed')
  await review(d, await reviewer(d, run), 'request-changes')
  const second = await writer(d, run)
  await git(cwdOf(d, second), 'checkout', '-q', '-b', 'repair')
  const repair = await write(d, second, 'the fix, repaired', 'committed')
  await review(d, await reviewer(d, run), 'approve')
  return { d, run, before, fix, repair, card: await asked(d, run, 'referee'), writers: [first, second] }
}

test('a Team that moves to its own branch in a later round says what it already put on main', E2E, async (t) => {
  const { d, run, before, fix, repair, card, writers } = await movedAway(t)
  assert.deepEqual((await execution(d, run.id)).startedOn, { branch: 'main', at: before }, 'the Run keeps where it began')
  assert.equal(card.title, 'Merge the rest of the change into main')
  assert.ok(card.detail?.startsWith(`This Team’s revision ${fix.slice(0, 7)} is already on main. ` +
    `Merge revision ${repair.slice(0, 7)} on repair to add the rest, or drop it: ${fix.slice(0, 7)} stays on main. Findings still open: 0.`), card.detail ?? '')
  const [candidate] = await candidatesOf(d, run, card)
  assert.deepEqual([candidate?.at, candidate?.branch], [repair, 'repair'])
  assert.deepEqual(candidate?.landed, { branch: 'main', at: fix, since: before }, 'what is there, and what to compare the whole change with')
  // A phone and an assistant read the same Run: neither answers this step, and both are told what is there.
  const away = async () => await d.host.call('workspace/team/run/read', { id: run.goal }) as PhoneTeamRun
  const phone = await away()
  assert.deepEqual(phone.needs.map(one => [one.title, one.detail]),
    [[card.title, `This Team’s revision ${fix.slice(0, 7)} is already on main. This step is decided at the computer.`]])
  const steps = phone.steps.filter(step => step.role === 'writer')
  assert.deepEqual(steps.map(step => [step.title, step.session]), writers.map(writer => [writer.title, `${writer.claim!.runtime}:${writer.claim!.sessionId}`]))
  for (const step of steps) assert.equal((await d.host.call('workspace/thread/read', { id: step.session! })).teamSeat, true)
  assert.equal((await d.host.call('flow/person-card', { room: run.goal, card: card.id }))?.detail, card.detail, 'a command line is sent the step’s own words')
  await d.host.call('flow/review/decide', { run: run.id, card: card.id, candidate: candidate!.id, verdict: 'dropped' })
  await settled(d, run.id)
  assert.ok((await away()).reason?.includes(`revision ${fix.slice(0, 7)} stays on main`), 'after the answer too')
  assert.match((await execution(d, run.id)).reason ?? '', new RegExp(`answered dropped; revision ${fix.slice(0, 7)} stays on main; this run is complete\\.$`))
  assert.equal(await git(d.root, 'rev-parse', 'main'), fix, 'dropping took nothing back')
})

test('merging the rest says nothing stays behind', E2E, async (t) => {
  const { d, run, repair, card } = await movedAway(t)
  const [candidate] = await candidatesOf(d, run, card)
  await d.host.call('flow/review/decide', { run: run.id, card: card.id, candidate: candidate!.id, verdict: 'merged', expectedBranch: 'main', merge: true })
  await settled(d, run.id)
  assert.equal(await git(d.root, 'rev-parse', 'main'), repair)
  assert.match((await execution(d, run.id)).reason ?? '', /answered merged; this run is complete\.$/)
})

test('a writer that commits on main and then makes a branch in the same card is told of the same way', E2E, async (t) => {
  const { d, run, before } = await started(t)
  const card = await writer(d, run)
  const cwd = cwdOf(d, card)
  await writeFile(join(cwd, 'first.txt'), 'the fix\n')
  await git(cwd, 'add', 'first.txt')
  await git(cwd, 'commit', '-q', '-m', 'the fix')
  const fix = await git(cwd, 'rev-parse', 'HEAD')
  await git(cwd, 'checkout', '-q', '-b', 'repair')
  await write(d, card, 'and its test', 'committed')
  await review(d, await reviewer(d, run), 'approve')
  const step = await asked(d, run, 'referee')
  assert.equal(step.title, 'Merge the rest of the change into main')
  assert.ok(step.detail?.startsWith(`This Team’s revision ${fix.slice(0, 7)} is already on main.`), step.detail ?? '')
  assert.deepEqual((await candidatesOf(d, run, step))[0]?.landed, { branch: 'main', at: fix, since: before })
})

/* The branch was made after the last commit, so the change under review is on main whole, whatever branch it is named by. */
test('a writer that names a branch after committing on main leaves nothing to merge', E2E, async (t) => {
  const { d, run, before } = await started(t)
  const card = await writer(d, run)
  const cwd = cwdOf(d, card)
  await writeFile(join(cwd, 'first.txt'), 'the fix\n')
  await git(cwd, 'add', 'first.txt')
  await git(cwd, 'commit', '-q', '-m', 'the fix')
  const fix = await git(cwd, 'rev-parse', 'HEAD')
  await git(cwd, 'checkout', '-q', '-b', 'named-later')
  await d.host.teamPlane.complete(card.id, { outcome: 'committed' }, scopeOf(card))
  await review(d, await reviewer(d, run), 'approve')
  const step = await asked(d, run, 'referee')
  assert.equal(step.title, 'Approve the reviewed change')
  assert.ok(step.detail?.startsWith(`Revision ${fix.slice(0, 7)} is already on main, where this Team worked. Approve it, or drop it.`), step.detail ?? '')
  const [candidate] = await candidatesOf(d, run, step)
  assert.deepEqual([candidate?.branch, candidate?.landed], ['named-later', { branch: 'main', at: fix, since: before, whole: true, inPlace: true }])
  await d.host.call('flow/review/decide', { run: run.id, card: step.id, candidate: candidate!.id, verdict: 'merged', expectedBranch: 'main' })
  await settled(d, run.id)
  assert.equal(JSON.parse((await board(d, run.goal)).find(one => one.id === step.id)!.handoff!).comparisonMerge.already, true, 'approved there, not merged')
})

/* What was approved in place is that commit on that branch. The same card answered for another branch is a merge there. */
test('a change merged into another branch than the one it was already on is recorded as merged', E2E, async (t) => {
  const { d, run, before } = await started(t)
  const card = await writer(d, run)
  const cwd = cwdOf(d, card)
  await writeFile(join(cwd, 'first.txt'), 'the fix\n')
  await git(cwd, 'add', 'first.txt')
  await git(cwd, 'commit', '-q', '-m', 'the fix')
  await git(cwd, 'checkout', '-q', '-b', 'named-later')
  await d.host.teamPlane.complete(card.id, { outcome: 'committed' }, scopeOf(card))
  await review(d, await reviewer(d, run), 'approve')
  const step = await asked(d, run, 'referee')
  assert.equal(step.title, 'Approve the reviewed change')
  await git(d.root, 'checkout', '-q', '-b', 'release', before)
  await git(d.root, 'merge', '-q', '--no-ff', '-m', 'Take the fix', 'named-later')
  const [candidate] = await candidatesOf(d, run, step)
  assert.equal(candidate?.landed, undefined, 'the answer lands on release now')
  await d.host.call('flow/review/decide', { run: run.id, card: step.id, candidate: candidate!.id, verdict: 'merged', expectedBranch: 'release' })
  await settled(d, run.id)
  assert.equal(JSON.parse((await board(d, run.goal)).find(one => one.id === step.id)!.handoff!).comparisonMerge.already, undefined)
})

/* The person merged the branch outside the question. That is a merge, and the answer still says so. */
test('a change the person merged by hand is said to be there, and is recorded as merged', E2E, async (t) => {
  const { d, run, before, fix, repair, card } = await movedAway(t)
  assert.equal((await candidatesOf(d, run, card))[0]?.landed?.at, fix)
  await git(d.root, 'checkout', '-q', 'main')
  await git(d.root, 'merge', '-q', '--no-ff', '-m', 'Take the repair', 'repair')
  const [candidate] = await candidatesOf(d, run, card)
  assert.deepEqual(candidate?.landed, { branch: 'main', at: repair, since: before, whole: true })
  await d.host.call('flow/review/decide', { run: run.id, card: card.id, candidate: candidate!.id, verdict: 'merged', expectedBranch: 'main' })
  await settled(d, run.id)
  assert.equal(JSON.parse((await board(d, run.goal)).find(one => one.id === card.id)!.handoff!).comparisonMerge.already, undefined)
})

test('an attempt made without what the Team put on main says so', E2E, async (t) => {
  const { d, run, before } = await started(t)
  const fix = await write(d, await writer(d, run), 'the fix', 'committed')
  await review(d, await reviewer(d, run), 'request-changes')
  const second = await writer(d, run)
  await git(cwdOf(d, second), 'checkout', '-q', '-b', 'again', before)
  await write(d, second, 'another way', 'committed')
  await review(d, await reviewer(d, run), 'approve')
  const step = await asked(d, run, 'referee')
  assert.equal(step.title, 'Merge the reviewed change into main', 'it is no rest of what is there')
  assert.match(step.detail ?? '', new RegExp(`^This Team’s revision ${fix.slice(0, 7)} is already on main\\. The change under review was made without it\\. .* ${fix.slice(0, 7)} stays on main\\.`))
  assert.deepEqual((await candidatesOf(d, run, step))[0]?.landed, { branch: 'main', at: fix, since: before, apart: true })
})

/* A step a pull request opened is about that request: where its base is, is not this desk's to say. */
test('a step opened by a pull request says nothing of the branch checked out here', E2E, async (t) => {
  const { d, run } = await started(t, [
    'version: 2', 'name: Publish a fix', 'inputs:', '  work: { label: Work }', 'roles:', '  writer: { kind: agent, uses: implementer, grant: edit }',
    '  referee: { kind: person, outcomes: [merged, dropped] }', 'complete: { referee: [merged, dropped] }',
    'seed: { role: writer, title: "{{work}}" }', 'rules:', '  - id: ask', '    on: writer', '    when: { evidence: [{ pr: open }] }',
    '    then: { role: referee, title: Merge the pull request }', '',
  ].join('\n'))
  const card = await writer(d, run)
  const cwd = cwdOf(d, card)
  await writeFile(join(cwd, 'first.txt'), 'the fix\n')
  await git(cwd, 'add', 'first.txt')
  await git(cwd, 'commit', '-q', '-m', 'the fix')
  await git(cwd, 'checkout', '-q', '-b', 'repair')
  d.forge.open.add('repair')
  await write(d, card, 'and its test', 'published')
  const step = await asked(d, run, 'referee')
  assert.deepEqual([step.title, step.detail?.includes('already on')], ['Merge the pull request', false])
  assert.deepEqual((await d.host.call('workspace/team/run/read', { id: run.goal }) as PhoneTeamRun).needs.map(one => one.detail), ['This step is decided at the computer.'])
  await d.host.call('team/intent', { room: run.goal, id: step.id, action: 'done', outcome: 'dropped' })
  await settled(d, run.id)
  assert.match((await execution(d, run.id)).reason ?? '', /answered dropped; this run is complete\.$/)
})

/* What somebody else put on main while the Team worked is not the Team's, even once the Team's branch holds it. */
test('a commit another person made on main is not called the Team’s', E2E, async (t) => {
  const { d, run } = await started(t)
  const card = await writer(d, run)
  const cwd = cwdOf(d, card)
  await git(cwd, 'checkout', '-q', '-b', 'fix')
  const head = await write(d, card, 'the fix', 'committed')
  // The person's own commit lands on main while the reviewer reads, and the writer takes it in for the second round.
  const reading = await reviewer(d, run)
  await git(cwd, 'checkout', '-q', 'main')
  await writeFile(join(cwd, 'theirs.txt'), 'theirs\n')
  await git(cwd, 'add', 'theirs.txt')
  await git(cwd, 'commit', '-q', '-m', 'theirs')
  await git(cwd, 'checkout', '-q', 'fix')
  await review(d, reading, 'request-changes', head)
  const second = await writer(d, run)
  await git(cwd, 'merge', '-q', '--no-ff', '-m', 'Take main in', 'main')
  await write(d, second, 'the fix, repaired', 'committed')
  await review(d, await reviewer(d, run), 'approve')
  const step = await asked(d, run, 'referee')
  assert.equal(step.title, 'Merge the reviewed change into main')
  assert.match(step.detail ?? '', /^Merge revision [0-9a-f]{7} on fix into main, or drop it\./)
  const [candidate] = await candidatesOf(d, run, step)
  assert.equal(candidate?.landed, undefined)
  await d.host.call('flow/review/decide', { run: run.id, card: step.id, candidate: candidate!.id, verdict: 'dropped' })
  await settled(d, run.id)
  assert.match((await execution(d, run.id)).reason ?? '', /answered dropped; this run is complete\.$/)
})

/** The desk stops, its one Run's file is changed, and another desk opens the same home. */
const reopened = async (t: TestContext, d: Desk, change: (kept: Record<string, unknown>) => void | Promise<void>): Promise<Desk> => {
  await d.host.dispose()
  const folder = join(d.stateDir, 'flows-v2')
  let changed = 0
  for (const name of await readdir(folder)) {
    if (!name.endsWith('.json')) continue
    const kept = JSON.parse(await readFile(join(folder, name), 'utf8')) as Record<string, unknown>
    if (!('startedOn' in kept)) continue
    await change(kept)
    await writeFile(join(folder, name), JSON.stringify(kept))
    changed += 1
  }
  assert.equal(changed, 1)
  const host = new Host({ logger: silent, state: new StateStore(join(d.stateDir, 'state.json')), builtinAgents: tempDir('hd-flow-host-builtins-'), catalogRefreshMs: 0, evidence: { gh: d.forge.gh } })
  for (const runtime of d.runtimes) host.register(runtime)
  await host.start()
  t.after(() => host.dispose())
  return { ...d, host }
}

const opening = (kept: Record<string, unknown>) => {
  const rounds = kept['rounds'] as Record<string, unknown>[]
  Object.assign(rounds.at(-1)!, { state: 'opening', cards: [] })
  for (const one of kept['operations'] as Record<string, unknown>[]) if (one['key'] === `round:${rounds.length}`) one['state'] = 'prepared'
}

for (const keptCard of [true, false]) test(`a restart on main while opening the person's step ${keptCard ? 'keeps the question' : 'says why it waits'} (#2945)`, E2E, async t => {
  const { d, run, before } = await started(t)
  const work = await writer(d, run)
  await git(cwdOf(d, work), 'checkout', '-q', '-b', 'repair')
  const repair = await write(d, work, 'the fix', 'committed')
  await review(d, await reviewer(d, run), 'approve')
  const card = await asked(d, run, 'referee')
  const later = await reopened(t, d, async kept => {
    opening(kept)
    if (!keptCard) {
      const path = join(d.stateDir, 'goals', goalFile(run.goal))
      const goal = JSON.parse(await readFile(path, 'utf8'))
      goal.board.intents = goal.board.intents.filter((one: Intent) => one.id !== card.id)
      await writeFile(path, JSON.stringify(goal))
    }
    await git(d.root, 'checkout', '-q', 'main')
  })
  // Reading the candidates queues behind the restart's advance.
  const candidates = await candidatesOf(later, run, card)
  const current = await execution(later, run.id)
  const round = current.rounds.at(-1)!
  const questions = async (desk: Desk) => (await board(desk, run.goal)).filter(one => one.role === 'referee')
  assert.equal(current.state, 'running')
  if (!keptCard) {
    assert.equal(current.reason, 'Rule hand-to-the-person: Waiting for a structured review at this revision.')
    assert.equal(round.state, 'waiting-evidence')
    assert.deepEqual(round.cards, [])
    assert.deepEqual(await questions(later), [])
    // The next fact kept on the Goal looks again, as it does for any wait.
    await git(d.root, 'checkout', '-q', 'repair')
    await later.host.flowsPlane.wakeEvidence(run.goal)
    const question = await asked(later, run, 'referee')
    assert.equal((await execution(later, run.id)).reason, null)
    assert.deepEqual((await questions(later)).map(one => one.id), [question.id])
    return
  }
  assert.deepEqual(round.cards, [card.id])
  assert.equal(round.state, 'running')
  assert.equal(current.reason, null)
  assert.deepEqual([candidates[0]?.branch, candidates[0]?.at], ['repair', repair])
  const again = await reopened(t, later, () => {})
  const [picked] = await candidatesOf(again, run, card)
  assert.deepEqual((await questions(again)).map(one => [one.id, one.title, one.detail]), [[card.id, card.title, card.detail]])
  const answer = { run: run.id, card: card.id, candidate: picked!.id, verdict: 'merged', expectedBranch: 'main' }
  await assert.rejects(again.host.call('flow/review/decide', answer), /not reachable from main/)
  assert.equal((await questions(again))[0]?.state, 'open')
  assert.equal(await git(d.root, 'rev-parse', 'main'), before)
  await again.host.call('flow/review/decide', { ...answer, merge: true })
  await settled(again, run.id)
  assert.equal(await git(d.root, 'rev-parse', 'main'), repair)
})

/* The desk stopped after the board kept the person's card and before the Run did, and main was put back meanwhile. The
   card is the one already asked, not another card for the same step. */
test('a card the desk had already asked is found again after a restart, whatever main says by then', E2E, async (t) => {
  const { d, run, before, card } = await movedAway(t)
  const later = await reopened(t, d, (kept) => {
    opening(kept)
    execFileSync('git', ['-C', d.root, 'branch', '-f', 'main', before])
  })
  const again = await asked(later, run, 'referee')
  assert.deepEqual([again.id, again.title, again.detail], [card.id, card.title, card.detail])
  assert.equal((await execution(later, run.id)).state, 'running')
  assert.equal((await candidatesOf(later, run, again))[0]?.landed, undefined, 'and the answer is read as main is now')
})

/* The same three questions at the terminal of a computer with no window, in the window's words (#2938). */
test('a terminal says what is on main already, merges the rest of it, and compares the whole change', E2E, async (t) => {
  const { d, run, before, fix, repair } = await movedAway(t)
  const said = terminal(d, '1', 'y')
  assert.equal(await said.run('answer'), 0)
  assert.match(said.shown(), /^\nMerge the rest of the change\n/, 'the branch is said below, with where it stands')
  assert.match(said.shown(), new RegExp(`Into: +main, now at ${fix.slice(0, 7)}\\n`))
  assert.match(said.shown(), new RegExp(`Change: +git -C .+ diff ${before.slice(0, 16)}\\.\\.\\.${repair.slice(0, 16)}\\n`), 'from where the Run began, not from what is on main')
  assert.match(said.shown(), new RegExp(`\\nThis Team’s revision ${fix.slice(0, 7)} is already on main\\. That command shows the whole change\\.\\n`))
  assert.match(said.shown(), /1\. Approve and merge\n {5}Merges the rest of Attempt A into main, then records merged\.\n/)
  assert.match(said.shown(), new RegExp(`Merged\\. main has ${repair.slice(0, 7)}\\.\\n$`))
  await settled(d, run.id)
  assert.equal(await git(d.root, 'rev-parse', 'main'), repair)
})

test('a terminal says which revision stays when the person drops the rest', E2E, async (t) => {
  const { d, run, fix, card } = await movedAway(t)
  const said = terminal(d, '3', 'y')
  assert.equal(await said.run('answer'), 0)
  assert.match(said.shown(), new RegExp(`3\\. Drop it\\n {5}Records dropped\\. Revision ${fix.slice(0, 7)} stays on main; the rest is not merged, and the attempt’s branch is left as it is\\.\\n`))
  await settled(d, run.id)
  assert.equal(await git(d.root, 'rev-parse', 'main'), fix)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)?.outcome, 'dropped')
})

test('a terminal asks for an answer, not a merge, where the whole change is on main under another name', E2E, async (t) => {
  const { d, run, before } = await started(t)
  const card = await writer(d, run)
  const cwd = cwdOf(d, card)
  await writeFile(join(cwd, 'first.txt'), 'the fix\n')
  await git(cwd, 'add', 'first.txt')
  await git(cwd, 'commit', '-q', '-m', 'the fix')
  const fix = await git(cwd, 'rev-parse', 'HEAD')
  await git(cwd, 'checkout', '-q', '-b', 'named-later')
  await d.host.teamPlane.complete(card.id, { outcome: 'committed' }, scopeOf(card))
  await review(d, await reviewer(d, run), 'approve')
  const step = await asked(d, run, 'referee')
  // `named-later` is checked out, so main is the base branch the answer is for.
  const said = terminal(d, '1', 'y')
  assert.equal(await said.run('answer'), 0)
  assert.match(said.shown(), /^\nApprove the reviewed change\n/)
  assert.match(said.shown(), new RegExp(`It has ${fix.slice(0, 7)} already\\.\\n`))
  assert.match(said.shown(), new RegExp(`Change: +git -C .+ diff ${before.slice(0, 16)}\\.\\.\\.${fix.slice(0, 16)}\\n`))
  assert.match(said.shown(), new RegExp(`1\\. Approve\\n {5}Already on main, where the Team worked\\. Nothing is merged\\.\\n {2}2\\. Drop it\\n {5}Records dropped\\. Revision ${fix.slice(0, 7)} stays on main\\.\\n`))
  await settled(d, run.id)
  assert.equal(await git(d.root, 'rev-parse', 'main'), fix)
  assert.equal(JSON.parse((await board(d, run.goal)).find(one => one.id === step.id)!.handoff!).comparisonMerge.already, true)
})

test('a terminal says that an attempt was made without what is on main, and how to read both', E2E, async (t) => {
  const { d, run, before } = await started(t)
  const fix = await write(d, await writer(d, run), 'the fix', 'committed')
  await review(d, await reviewer(d, run), 'request-changes')
  const second = await writer(d, run)
  await git(cwdOf(d, second), 'checkout', '-q', '-b', 'again', before)
  await write(d, second, 'another way', 'committed')
  await review(d, await reviewer(d, run), 'approve')
  await asked(d, run, 'referee')
  const said = terminal(d, '')
  assert.equal(await said.run('answer'), 1)
  assert.match(said.shown(), /^\nMerge the reviewed change\n/)
  assert.match(said.shown(), new RegExp(`This Team’s revision ${fix.slice(0, 7)} is already on main\\. Attempt A was made without it\\.\\n {4}Show ${fix.slice(0, 7)}: git -C .+ diff ${before.slice(0, 16)}\\.\\.\\.${fix.slice(0, 16)}\\n`))
  assert.match(said.shown(), /Merges Attempt A into main, then records merged\./)
})

/* A Run that began before the desk kept where it started reads as it did, and does not break. */
test('a Run without its start reads as before', E2E, async (t) => {
  const { d, run, fix, repair, card } = await movedAway(t)
  const later = await reopened(t, d, (kept) => { delete kept['startedOn'] })
  const old = await execution(later, run.id)
  assert.deepEqual([old.state, old.startedOn], ['running', undefined])
  const [candidate] = await candidatesOf(later, run, card)
  assert.deepEqual([candidate?.at, candidate?.landed], [repair, undefined])
  await later.host.call('flow/review/decide', { run: run.id, card: card.id, candidate: candidate!.id, verdict: 'dropped' })
  await settled(later, run.id)
  assert.match((await execution(later, run.id)).reason ?? '', /answered dropped; this run is complete\.$/)
  assert.equal(await git(d.root, 'rev-parse', 'main'), fix)
  assert.equal((await board(later, run.goal)).find(one => one.id === card.id)?.outcome, 'dropped')
})

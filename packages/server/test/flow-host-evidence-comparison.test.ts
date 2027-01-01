import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

import type { FlowPreview } from '@harnessdesk/protocol'
import { ExecutionFiles, type StoredFlowExecution } from '../src/flow-execution.js'
import {
  asked, board, claimed, comparison, cwdOf, desk, E2E, execution, git, person, review, scopeOf, settled, shipped, start, TASK, UNKNOWN, whenChanged, write,
} from './fixtures/flow-host-evidence.js'

/*
 * The shipped `comparison` flow: several competitors, a judge that picks
 * among their revisions, and the referee card that carries the pick to a
 * merge. Split out of `flow-host-evidence.test.ts` (see that file's sibling
 * `-investigation`, `-review` and `-flows` files) so no single file's cases
 * add up to the suite's `--test-timeout`; the rig they all share lives in
 * `test/fixtures/flow-host-evidence.ts`.
 */

for (const count of [1, 2]) {
  test(`comparison with ${count} competitor(s): the judge's recorded review carries the picked revision to the merge card`, E2E, async (t) => {
    const d = await desk(t)
    const run = await start(d, await comparison(d, count), TASK)
    const competitors = await claimed(d, run.goal, 'competitor', count)
    const heads: string[] = []
    for (const [index, card] of competitors.entries()) heads.push(await write(d, card, `attempt ${index + 1}`))
    assert.equal(new Set(competitors.map((one) => cwdOf(d, one))).size, count, 'each competitor has its own checkout')

    const [judge] = await claimed(d, run.goal, 'judge', 1)
    const verifies = (await board(d, run.goal)).filter((one) => one.role === 'verify')
    assert.equal(verifies.length, count, 'one check card per competitor revision')
    assert.ok(verifies.every((one) => one.outcome === 'pass'))
    const picked = heads.at(-1)!
    await review(d, judge!, 'picked', picked)

    const referee = await person(d, run.goal, 'referee', 'merged')
    assert.match(`${referee.title}\n${referee.detail ?? ''}`, new RegExp(picked), 'the merge card names the exact revision the judge picked')
    const done = await settled(d, run.id)
    const refereeRound = done.rounds.find((one) => one.role === 'referee')!
    assert.ok(refereeRound.evidence.length > 0, 'the merge round keeps the fact ids that authorized it')
  })
}

test('comparison advances when the judge picks between prose attempts at the same commit', E2E, async t => {
  const d = await desk(t)
  const run = await start(d, await comparison(d, 2, false), TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  for (const [index, card] of competitors.entries()) {
    const result = await d.host.teamPlane.complete(card.id, { handoff: `Recommendation ${index + 1}` }, scopeOf(card))
    assert.doesNotMatch(result, /^Refused/)
  }
  const [judge] = await claimed(d, run.goal, 'judge', 1)
  const scope = scopeOf(judge!)
  const candidates = await whenChanged(d, async () => {
    const offered = await d.host.teamPlane.reviewCandidates(judge!.id, scope)
    return offered.length === 2 ? offered : null
  }, 'both prose attempts to become reviewable')
  assert.equal(new Set(candidates.map(candidate => candidate.at)).size, 1)
  const picked = candidates.find(candidate => candidate.card === competitors[1]!.id)!
  await d.host.teamPlane.recordReview({ intent: judge!.id, candidate: picked.id, verdict: 'picked' }, scope)
  assert.doesNotMatch(await d.host.teamPlane.complete(judge!.id, { outcome: 'picked' }, scope), /^Refused/)
  const referee = await asked(d, run, 'referee')
  assert.equal(referee.title, 'Accept the picked answer')
  assert.match(referee.detail ?? '', new RegExp(`#${picked.card}.*made no changes`))
  assert.deepEqual((await d.host.call('flow/person-card', { room: run.goal, card: referee.id }))?.outcomes, ['accepted'])
  const answer = { room: run.goal, id: referee.id, action: 'done' as const, outcome: 'accepted' }
  const cwd = cwdOf(d, competitors[1]!)
  await writeFile(`${cwd}/unfinished.txt`, 'Untracked work')
  await assert.rejects(d.host.call('team/intent', answer), /uncommitted or untracked/)
  await git(cwd, 'clean', '-f', '--', 'unfinished.txt')
  await d.host.call('team/intent', answer)
  assert.deepEqual((await settled(d, run.id)).end, { kind: 'complete' })
})

test('a person card can be read as soon as it appears on the board', E2E, async t => {
  const d = await desk(t)
  const run = await start(d, `version: 2
name: Referee decision
roles:
  start: { kind: person, outcomes: [ready] }
  referee: { kind: person, outcomes: [accepted, rejected] }
seed: { role: start, title: Start the review }
rules:
  - { id: ask, on: start, when: { every: [ready] }, then: { role: referee, title: Decide } }
`, {})
  let resumeSave!: () => void
  const saveAllowed = new Promise<void>(resolve => { resumeSave = resolve })
  const save = ExecutionFiles.prototype.save
  t.mock.method(ExecutionFiles.prototype, 'save', async function (this: ExecutionFiles, current: StoredFlowExecution) {
    if (current.id === run.id && current.rounds.some(round => round.role === 'referee' && round.cards.length > 0)) {
      await saveAllowed
    }
    await save.call(this, current)
  })
  try {
    await person(d, run.goal, 'start', 'ready')
    const referee = await whenChanged(d, async () => (await board(d, run.goal)).find(one => one.role === 'referee') ?? null,
      'the referee card to appear on the board')
    assert.deepEqual((await execution(d, run.id)).rounds.find(round => round.role === 'referee')?.cards, [])
    const details = d.host.call('flow/person-card', { room: run.goal, card: referee.id })
    // Let the request reach the host while the board is still ahead of the journal.
    setImmediate(resumeSave)
    const decision = await details
    assert.deepEqual(decision?.outcomes, ['accepted', 'rejected'])
    assert.equal(decision?.open, true)
  } finally {
    resumeSave()
  }
})

test('comparison with picks at different revisions stops for the person', E2E, async t => {
  const d = await desk(t)
  const run = await start(d, await comparison(d, 2, false), TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  for (const [index, card] of competitors.entries()) await write(d, card, `Attempt ${index + 1}`)
  const [judge] = await claimed(d, run.goal, 'judge', 1)
  const scope = scopeOf(judge!)
  const candidates = await d.host.teamPlane.reviewCandidates(judge!.id, scope)
  assert.equal(new Set(candidates.map(candidate => candidate.at)).size, 2)
  for (const candidate of candidates) await d.host.teamPlane.recordReview({ intent: judge!.id, candidate: candidate.id, verdict: 'picked' }, scope)
  assert.doesNotMatch(await d.host.teamPlane.complete(judge!.id, { outcome: 'picked' }, scope), /^Refused/)
  const stopped = await whenChanged(d, async () => {
    const current = await execution(d, run.id)
    return current.state !== 'running' || current.rounds.at(-1)?.state === 'waiting-evidence' ? current : null
  }, 'the judge to open its next step or stop')
  assert.equal(stopped.state, 'stalled')
  assert.match(stopped.reason ?? '', /selected different revisions/)
})

for (const changed of [true, false]) test(`a person can keep the ${changed ? 'changed' : 'unchanged'} alternative to the judge’s unchanged pick`, E2E, async t => {
  const d = await desk(t)
  const run = await start(d, await comparison(d, 2, false), TASK)
  const [a, b] = await claimed(d, run.goal, 'competitor', 2)
  for (const card of changed ? [a!] : [a!, b!]) {
    assert.doesNotMatch(await d.host.teamPlane.complete(card.id, { handoff: `Answer from #${card.id}` }, scopeOf(card)), /^Refused/)
  }
  if (changed) await write(d, b!, 'Alternative change')
  const [judge] = await claimed(d, run.goal, 'judge', 1)
  const scope = scopeOf(judge!)
  const pick = await whenChanged(d, async () => {
    const choices = await d.host.teamPlane.reviewCandidates(judge!.id, scope)
    return choices.length === 2 ? choices.find(one => one.card === a!.id) ?? null : null
  }, 'both attempts')
  await d.host.teamPlane.recordReview({ intent: judge!.id, candidate: pick.id, verdict: 'picked' }, scope)
  assert.doesNotMatch(await d.host.teamPlane.complete(judge!.id, { outcome: 'picked' }, scope), /^Refused/)
  const referee = await asked(d, run, 'referee')
  const decision = await d.host.call('flow/person-card', { room: run.goal, card: referee.id })
  const verdict = changed ? 'merged' : 'accepted'
  assert.deepEqual(decision?.outcomes, ['accepted'])
  assert.deepEqual(decision?.attempts?.find(one => one.card === b!.id)?.outcomes, [verdict])
  await assert.rejects(d.host.call('team/intent', { room: run.goal, id: referee.id, action: 'done', outcome: 'merged' }), /made no changes/)
  const candidates = await d.host.call('flow/review/candidates', { run: run.id, card: referee.id })
  const alternative = candidates.find(one => one.card === b!.id)!
  assert.ok(alternative)
  const answer = { run: run.id, card: referee.id, candidate: alternative.id }
  if (changed) {
    await assert.rejects(d.host.call('flow/review/decide', { ...answer, verdict: 'accepted' }), /committed changes/)
    const expectedBranch = await git(d.root, 'branch', '--show-current')
    await d.host.call('flow/review/decide', { ...answer, verdict, expectedBranch, merge: true })
    await git(d.root, 'merge-base', '--is-ancestor', alternative.at, 'HEAD')
  } else {
    await writeFile(`${cwdOf(d, b!)}/unfinished.txt`, 'Untracked work on B')
    await assert.rejects(d.host.call('flow/review/decide', { ...answer, verdict }), /not committed|uncommitted|untracked/)
    await git(cwdOf(d, b!), 'clean', '-f', '--', 'unfinished.txt')
    await d.host.call('flow/review/decide', { ...answer, verdict })
  }
  assert.deepEqual((await settled(d, run.id)).end, { kind: 'complete' })
  const facts = await d.host.call('evidence/board', { room: run.goal })
  const saved = facts.cards.find(one => one.card === referee.id)?.facts.find(one => one.record.fact.kind === 'review')?.record
  assert.ok(saved?.fact.kind === 'review')
  assert.equal(saved.fact.verdict, verdict)
  assert.equal(saved.checkout?.branch, alternative.branch, 'the durable verdict belongs to B even when the commits are identical')
})

test('an empty project check skips the check round and hands both attempts directly to the judge', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await comparison(d, 2, false), TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  const heads: string[] = []
  for (const [index, card] of competitors.entries()) heads.push(await write(d, card, `attempt ${index + 1}`))
  const [judge] = await claimed(d, run.goal, 'judge', 1)
  assert.equal((await board(d, run.goal)).some(card => card.role === 'verify'), false)
  assert.deepEqual(judge!.dependsOn, competitors.map(card => card.id), 'the judge reads the attempts themselves')
  await review(d, judge!, 'picked', heads[1]!)
  const referee = await asked(d, run, 'referee')
  assert.equal(referee.title, 'Merge the picked change')
  await assert.rejects(d.host.call('team/intent', { room: run.goal, id: referee.id, action: 'done', outcome: 'accepted' }), /committed changes/)
  assert.deepEqual((await d.host.call('flow/person-card', { room: run.goal, card: referee.id }))?.outcomes, ['merged'])
  await person(d, run.goal, 'referee', 'merged')
  assert.match(referee.detail ?? '', new RegExp(heads[1]!))
  assert.equal((await settled(d, run.id)).state, 'settled')
})

/*
 * A judge that may change files is still a judge: the revision it is judged
 * on is the one it picked among its predecessors, never its own checkout's
 * head — the same walk its candidates came from.
 */
test('a judge granted edit is judged on the competitor it picked, never on its own checkout', E2E, async (t) => {
  const d = await desk(t)
  const text = await comparison(d, 1)
  assert.match(text, /uses: \[judge\]\n    grant: read\n/)
  const run = await start(d, text.replace('uses: [judge]\n    grant: read\n', 'uses: [editing-judge]\n    grant: edit\n'), TASK)
  const [competitor] = await claimed(d, run.goal, 'competitor', 1)
  const competing = cwdOf(d, competitor!)
  const picked = await write(d, competitor!, 'attempt 1')
  const [judge] = await claimed(d, run.goal, 'judge', 1)
  // Handed one competitor's work, the judge opens in a lane of its own cut at it (#1053); a note it commits there moves its head on.
  const lane = cwdOf(d, judge!)
  assert.equal(await git(lane, 'rev-parse', 'HEAD'), picked, 'the judge’s checkout holds the work it judges')
  assert.notEqual(lane, competing, 'in a lane of its own, never the competitor’s')
  await git(lane, 'commit', '-q', '--allow-empty', '-m', 'the judge’s own note')
  assert.notEqual(await git(lane, 'rev-parse', 'HEAD'), picked, 'the judge sits on a head of its own')
  await review(d, judge!, 'picked', picked)
  const referee = await person(d, run.goal, 'referee', 'merged')
  assert.match(referee.detail ?? '', new RegExp(picked))
  await settled(d, run.id)
})

/*
 * Independence is read from what each runtime's adapter reports about the
 * vendor behind it. A runtime that cannot rule out an override reports
 * none, and one that says nothing is unknown too — even one whose id names
 * a vendor. Either way the judge is never assumed independent: the start
 * asks the person once and starts nothing until they answer (#2316), and
 * the run records the answer, so the judge is seated when its step comes.
 */
for (const second of UNKNOWN) {
  test(`a judge on a runtime ${second.why} is never taken for independent unless the person says so at start`, E2E, async (t) => {
    const d = await desk(t, second)
    const source = (await comparison(d, 1)).replace('    grant: read\n    independentOf: []', '    grant: read\n    independentOf: [competitor]')
    const asked = await d.host.call('flow/preview', { root: d.root, source, vars: TASK, independent: [] }) as FlowPreview
    assert.equal(asked.token, null, 'nothing starts without an answer')
    const questions = asked.problems.flatMap((problem) => problem.confirm ? [problem.confirm] : [])
    assert.deepEqual(questions.map((one) => [one.kind, one.role, one.pair]), [['independent', 'judge', [second.id, 'fake']]])

    const run = await start(d, source, TASK, questions.map((one) => one.id))
    assert.deepEqual(run.independent, questions.map((one) => one.id), 'the run records the answer')
    const [competitor] = await claimed(d, run.goal, 'competitor', 1)
    await write(d, competitor!, 'attempt 1')
    const [judge] = await claimed(d, run.goal, 'judge', 1)
    assert.ok(judge, 'the judge the person confirmed is seated')
  })
}

test('a same-vendor judge reaches the referee with its recorded choice', E2E, async (t) => {
  const d = await desk(t, { id: 'fake-b', provider: 'vendor-a' })
  const run = await start(d, await comparison(d, 2, false), TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  const heads: string[] = []
  for (const [index, card] of competitors.entries()) heads.push(await write(d, card, `attempt ${index + 1}`))
  const [judge] = await claimed(d, run.goal, 'judge', 1)
  await review(d, judge!, 'picked', heads[1]!)
  const referee = await person(d, run.goal, 'referee', 'merged')
  assert.match(referee.detail ?? '', new RegExp(heads[1]!))
  await settled(d, run.id)
})

test('without an agent judge the referee offers both attempts and records the person’s choice', E2E, async (t) => {
  const d = await desk(t)
  const text = (await comparison(d, 2, false))
    .replace(/  judge:\n[\s\S]*?(?=  referee:)/, '')
    .replace('  referee:\n    kind: person\n', '  referee:\n    kind: person\n    review: true\n')
    .replace(/rules:\n[\s\S]*?(?=messaging:)/, 'rules:\n  - id: to-person\n    on: competitor\n    then: { role: referee, title: "Choose and merge an attempt" }\n')
  const run = await start(d, text, TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  const heads: string[] = []
  for (const [index, card] of competitors.entries()) heads.push(await write(d, card, `attempt ${index + 1}`))
  const referee = await asked(d, run, 'referee')
  assert.equal((await board(d, run.goal)).some(one => one.role === 'judge'), false)
  const offered = await d.host.call('flow/review/candidates', { run: run.id, card: referee.id })
  assert.deepEqual(new Set(offered.map(one => one.at)), new Set(heads))
  const chosen = offered.find(one => one.at === heads[1])!
  const destination = await git(d.root, 'branch', '--show-current')
  const answer = { run: run.id, card: referee.id, candidate: chosen.id, verdict: 'merged' }
  const onDestination = { ...answer, expectedBranch: destination }
  const onWrongBranch = { ...answer, expectedBranch: 'another-branch' }
  await assert.rejects(d.host.call('flow/review/decide', answer), /destination branch|verify/i)
  await assert.rejects(d.host.call('flow/review/decide', onDestination), /not.*reach|not.*merged/i)
  await assert.rejects(d.host.call('team/intent', { room: run.goal, id: referee.id, action: 'done', outcome: 'merged' }), /verif/i)
  assert.equal((await board(d, run.goal)).find(one => one.id === referee.id)?.state, 'open')
  assert.equal((await execution(d, run.id)).state, 'running')
  await d.host.call('git/merge', { root: d.root, ref: chosen.at, expectedBranch: destination })
  await assert.rejects(d.host.call('flow/review/decide', onWrongBranch), /no branch another-branch here/i)
  await d.host.call('flow/review/decide', onDestination)
  const receipt = JSON.parse((await board(d, run.goal)).find(one => one.id === referee.id)!.handoff!).comparisonMerge
  assert.equal(receipt.card, chosen.card)
  assert.equal(receipt.revision, chosen.at)
  assert.equal(receipt.branch, destination)
  assert.equal(receipt.commit, await git(d.root, 'rev-parse', 'HEAD'))
  assert.equal(receipt.already, undefined, 'a change that came from a branch of its own was merged')
  await git(d.root, 'merge-base', '--is-ancestor', chosen.at, `refs/heads/${destination}`)
  assert.equal((await board(d, run.goal)).find(one => one.id === referee.id)?.outcome, 'merged')
  assert.equal((await settled(d, run.id)).state, 'settled')
})

test('without an agent judge the person can accept only the selected unchanged attempt', E2E, async t => {
  const d = await desk(t)
  const source = (await comparison(d, 2, false))
    .replace(/  judge:\n[\s\S]*?(?=  referee:)/, '')
    .replace('  referee:\n    kind: person\n', '  referee:\n    kind: person\n    review: true\n')
    .replace(/rules:\n[\s\S]*?(?=messaging:)/, 'rules:\n  - id: to-person\n    on: competitor\n    then: { role: referee, title: "Choose an attempt" }\n')
  const run = await start(d, source, TASK)
  const [answer, change] = await claimed(d, run.goal, 'competitor', 2)
  assert.doesNotMatch(await d.host.teamPlane.complete(answer!.id, { handoff: 'Retry once after a gateway error.' }, scopeOf(answer!)), /^Refused/)
  await write(d, change!, 'Changed attempt')
  const referee = await asked(d, run, 'referee')
  const candidates = await d.host.call('flow/review/candidates', { run: run.id, card: referee.id })
  const unchanged = candidates.find(one => one.card === answer!.id)!
  const changed = candidates.find(one => one.card === change!.id)!
  assert.equal(unchanged.unchanged, true)
  assert.equal(changed.unchanged, undefined)
  const decision = { run: run.id, card: referee.id, verdict: 'accepted' }
  await assert.rejects(d.host.call('team/intent', { room: run.goal, id: referee.id, action: 'done', outcome: 'accepted' }), /Choose an attempt/)
  await assert.rejects(d.host.call('flow/review/decide', { ...decision, candidate: changed.id }), /committed changes/)
  const cwd = cwdOf(d, answer!)
  await writeFile(`${cwd}/unfinished.txt`, 'Untracked work')
  await assert.rejects(d.host.call('flow/review/decide', { ...decision, candidate: unchanged.id }), /not committed/)
  await git(cwd, 'clean', '-f', '--', 'unfinished.txt')
  await d.host.call('flow/review/decide', { ...decision, candidate: unchanged.id })
  assert.deepEqual((await settled(d, run.id)).end, { kind: 'complete' })
})

/*
 * Issue #1032, gap 1: a mixed check result has no rule that covers it, so the
 * run stalled before the judge round instead of letting the judge decide.
 * `to-judge` now fires on `any: [pass]`, so the judge round opens once every
 * competitor's check has finished and at least one passed — with every
 * competitor's own check result still on the board as the judge's evidence,
 * so it sees which one failed.
 * Only when nothing passed at all does no rule fire, which is how this flow
 * already stops a run for a person, plainly, rather than stalling.
 */
test('a mixed pass/fail race still reaches the judge, with every competitor’s check result as evidence', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await comparison(d, 2), TASK)
  const [passer, failer] = await claimed(d, run.goal, 'competitor', 2)
  const passingHead = await write(d, passer!, 'a real attempt')
  // The other competitor never writes attempt.txt, so its own isolated
  // checkout fails "test -s attempt.txt" — a real, distinct check result,
  // not a stand-in for one.
  const said = await d.host.teamPlane.complete(failer!.id, {}, scopeOf(failer!))
  assert.doesNotMatch(said, /^Refused/, said)

  const [judge] = await claimed(d, run.goal, 'judge', 1)
  const verifies = (await board(d, run.goal)).filter((one) => one.role === 'verify')
  assert.equal(verifies.length, 2, 'one check card per competitor, even though only one passed')
  assert.deepEqual(verifies.map((one) => one.outcome).sort(), ['fail', 'pass'], 'both results are on the board, not just the winner’s')

  await review(d, judge!, 'picked', passingHead)
  const referee = await person(d, run.goal, 'referee', 'merged')
  assert.match(`${referee.title}\n${referee.detail ?? ''}`, new RegExp(passingHead), 'the merge card names the passing attempt the judge picked')
  await settled(d, run.id)
})

/*
 * Issue #1032, gap 1's other half: when nothing passed, the run stops for a
 * person instead of opening a judge round with nothing to judge — and the
 * stop names the cards and their outcomes rather than leaving a person to
 * guess why the run went quiet.
 */
test('an all-fail race stops for the person, plainly, instead of opening a judge round', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await comparison(d, 2), TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  for (const card of competitors) {
    const said = await d.host.teamPlane.complete(card.id, {}, scopeOf(card))
    assert.doesNotMatch(said, /^Refused/, said)
  }
  const done = await settled(d, run.id)
  const finalBoard = await board(d, run.goal)
  const verifies = finalBoard.filter((one) => one.role === 'verify')
  assert.equal(verifies.length, 2, 'a check card ran for each competitor')
  assert.ok(verifies.every((one) => one.outcome === 'fail'), 'no competitor’s check passed')
  assert.equal(finalBoard.find((one) => one.role === 'judge'), undefined, 'no judge round opens when nothing passed')
  assert.match(done.reason ?? '', /fail/, 'the stop names what each card answered, not a silent halt')
})

test('a person review step lists the attempts, records the pick, and opens the referee on that revision', E2E, async (t) => {
  const d = await desk(t)
  const source = await readFile(fileURLToPath(new URL('./fixtures/comparison-person.yml', import.meta.url)), 'utf8')
  const run = await start(d, source, TASK)
  const competitors = await claimed(d, run.goal, 'competitor', 2)
  const heads = [] as string[]
  for (const [index, card] of competitors.entries()) heads.push(await write(d, card, `attempt ${index + 1}`))

  const personCard = await whenChanged(d, async () => {
    const next = (await board(d, run.goal)).find((one) => one.role === 'judge')
    return next?.state === 'open' ? next : null
  }, 'the open person judge card')
  const call = d.host.call.bind(d.host) as (method: string, params: Record<string, unknown>) => Promise<unknown>
  const offered = await call('flow/review/candidates', { run: run.id, card: personCard.id }) as readonly { id: string; card: number; at: string; branch: string | null; evidence: readonly string[] }[]
  assert.equal(offered.length, 2)
  assert.deepEqual(new Set(offered.map((one) => one.at)), new Set(heads))
  assert.ok(offered.every((one) => one.branch && one.evidence.length > 0), 'each attempt includes branch and check evidence')
  const picked = offered.find((one) => one.at === heads[1])!
  const decided = await call('flow/review/decide', { run: run.id, card: personCard.id, candidate: picked.id, verdict: 'picked' }) as import('@harnessdesk/protocol').FlowExecution
  assert.equal((await board(d, run.goal)).find((one) => one.id === personCard.id)?.outcome, 'picked')

  const referee = await person(d, run.goal, 'referee', 'merged')
  assert.match(`${referee.title}\n${referee.detail ?? ''}`, new RegExp(heads[1]!))
  const done = await settled(d, run.id)
  assert.equal(decided.state, 'running')
  assert.ok(done.rounds.find((one) => one.role === 'referee')?.evidence.length)
})

for (const [findingOn, dirtyLoser] of [['loser', false], ['loser', true], ['picked', false]] as const) {
  test(`comparison: a P1 on the ${findingOn} attempt ${findingOn === 'loser' ? 'does not block' : 'still blocks'} the person step${dirtyLoser ? ' after the losing checkout changes' : ''}`, E2E, async (t) => {
    const d = await desk(t)
    const run = await start(d, await comparison(d, 2), TASK)
    const competitors = await claimed(d, run.goal, 'competitor', 2)
    const heads: string[] = []
    for (const [index, card] of competitors.entries()) heads.push(await write(d, card, `attempt ${index + 1}`))
    const [judge] = await claimed(d, run.goal, 'judge', 1)
    const scope = scopeOf(judge!)
    const candidates = await d.host.teamPlane.reviewCandidates(judge!.id, scope)
    const candidate = candidates.find((one) => one.at === heads[findingOn === 'loser' ? 0 : 1])!
    const raised = await d.host.teamPlane.raiseFinding({
      intent: judge!.id, candidate: candidate.id, request: 'p1', title: 'P1: the retry never stops',
      body: 'A failed request retries forever.', blocking: true, category: 'ordinary',
    }, scope)
    await d.host.teamPlane.recordReview({ intent: judge!.id, candidate: candidates.find((one) => one.at === heads[0])!.id, verdict: 'neither' }, scope)
    if (dirtyLoser) await writeFile(`${cwdOf(d, competitors[0]!)}/losing-local.txt`, 'A local change on the unselected attempt.\n')
    await review(d, judge!, 'picked', heads[1]!)
    if (findingOn === 'loser') {
      await whenChanged(d, async () => {
        const now = await execution(d, run.id)
        return now.rounds.at(-1)?.state === 'waiting-evidence' || (await board(d, run.goal)).some((one) => one.role === 'referee') ? true : null
      }, 'the rule to select the person step or report its blocker')
      assert.ok((await board(d, run.goal)).some((one) => one.role === 'referee'), (await execution(d, run.id)).reason ?? 'no referee')
      const referee = await person(d, run.goal, 'referee', 'merged')
      assert.match(referee.detail ?? '', new RegExp(heads[1]!))
      await settled(d, run.id)
      const page = await d.host.call('finding/list', { goal: run.goal })
      const finding = page.rows.find((one) => one.id === raised.id)!
      assert.equal(finding.activeBlocking, false)
      assert.match(finding.inactiveReason ?? '', /The review selected revision/)
      assert.match(finding.inactiveReason ?? '', new RegExp(heads[1]!.slice(0, 12)))
      assert.equal(finding.lifecycle.state, 'open')
      assert.equal(page.totals?.blocking, 0)
      assert.equal((await d.host.call('finding/list', { goal: run.goal, filter: 'blocking' })).rows.length, 0)
      const detail = await d.host.call('finding/read', { goal: run.goal, finding: raised.id })
      assert.equal(detail.finding.inactiveReason, finding.inactiveReason)
    } else {
      const stalled = await whenChanged(d, async () => {
        const now = await execution(d, run.id)
        return now.rounds.at(-1)?.state === 'waiting-evidence' ? now : null
      }, 'picked attempt blocker to hold the rule')
      assert.match(stalled.reason ?? '', /1 open blocking finding/)
      assert.equal((await board(d, run.goal)).some((one) => one.role === 'referee'), false)
    }
    assert.equal(raised.lifecycle.state, 'open', 'selection never pretends the finding was repaired')
  })
}

test('an ordinary write and review flow with review evidence still holds its person step on an admitted blocker', E2E, async (t) => {
  const d = await desk(t)
  const source = (await shipped(d, 'independent-review')).replace('when: { every: [approve] }', 'when: { every: [approve], evidence: [{ review: approve }] }')
  const run = await start(d, source, TASK)
  await write(d, (await claimed(d, run.goal, 'build', 1))[0]!, 'built')
  const reviewers = await claimed(d, run.goal, 'specialists', 3)
  const first = reviewers[0]!
  const [candidate] = await d.host.teamPlane.reviewCandidates(first.id, scopeOf(first))
  await d.host.teamPlane.raiseFinding({
    intent: first.id, candidate: candidate!.id, request: 'ordinary-p1', title: 'P1: the retry never stops',
    body: 'A failed request retries forever.', category: 'ordinary', blocking: true,
  }, scopeOf(first))
  for (const card of reviewers) await review(d, card, 'approve')
  const waiting = await whenChanged(d, async () => {
    const now = await execution(d, run.id)
    return now.rounds.at(-1)?.state === 'waiting-evidence' ? now : null
  }, 'ordinary review blocker to hold the person step')
  assert.match(waiting.reason ?? '', /1 open blocking finding/)
  assert.equal((await board(d, run.goal)).some((one) => one.role === 'ship'), false)
})

import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { PhoneSim } from '@harnessdesk/phone-link/sim'
import { stepsWaitingAgain, withWriteReviewCheck, type FlowPreview } from '@harnessdesk/protocol'
import { test } from 'node:test'

import { EvidencePlane } from '../src/evidence/plane.js'
import { FlowExecutions } from '../src/flow-execution.js'
import { parseFlowPolicy, serializeFlowPolicy } from '../src/flow-policy.js'
import { Logger } from '../src/log.js'
import { startPhoneLink } from '../src/phone-link.js'

import {
  answer, board, claimed, cwdOf, desk, E2E, execution, git, person, review, scopeOf, settled, shipped, start, TASK, type Behaviour, whenChanged, workInsideTheBrief, write,
} from './fixtures/flow-host-evidence.js'

/** The steps a Run now draws as not reached because a person sent its work back. */
const waitingAgain = async (d: Parameters<typeof board>[0], run: { readonly id: string; readonly goal: string }): Promise<string[]> =>
  [...stepsWaitingAgain(await execution(d, run.id), await board(d, run.goal))].sort()

/*
 * Review shapes: the shipped `review`, `independent-review`, `fan-out` and `review-pr` flows, and
 * a hand-written flow whose `to-ship` rule waits on three evidence guards
 * at once (a check, green CI, an open pull request). Split out of
 * `flow-host-evidence.test.ts` (see that file's sibling `-comparison`,
 * `-investigation` and `-flows` files) so no single file's cases add up to
 * the suite's `--test-timeout`; the rig they all share lives in
 * `test/fixtures/flow-host-evidence.ts`.
 */

test('independent review with every Seat working inside its brief: each completion persists and the specialists open', E2E, async (t) => {
  const d = await desk(t, undefined, { refusesWhileBusy: true })
  // A reviewer asks for what it may judge until it is offered something, as an agent working its card does.
  const reviewInside: Behaviour = async (desk, card) => {
    await whenChanged(desk, async () => ((await desk.host.teamPlane.reviewCandidates(card.id, scopeOf(card))).length > 0 ? true : null), 'something to review')
    await review(desk, card, 'approve')
  }
  workInsideTheBrief(d, {
    build: async (desk, card) => { await write(desk, card, 'built') },
    specialists: reviewInside,
  })
  const run = await start(d, await shipped(d, 'independent-review'), TASK)
  await person(d, run.goal, 'ship', 'shipped')
  const done = await settled(d, run.id)
  assert.deepEqual(done.rounds.map((one) => one.role), ['build', 'specialists', 'ship'])
  const cards = await board(d, run.goal)
  assert.deepEqual(
    cards.map((one) => [one.role, one.state]),
    [['build', 'done'], ['specialists', 'done'], ['specialists', 'done'], ['specialists', 'done'], ['ship', 'done']],
  )
  // Nothing re-opened a finished card: no card was handed a second order after it was done.
  const reordered = done.operations.filter((one) => one.kind === 'turn' && one.state !== 'finished' && one.state !== 'prepared')
  assert.deepEqual(reordered, [])
})

test('a write-and-review run finishes in a project that had an untracked folder before it began', E2E, async (t) => {
  const d = await desk(t)
  // An installed dependency folder nobody told git to ignore, there before the run.
  await mkdir(join(d.root, 'node_modules', 'left'), { recursive: true })
  await writeFile(join(d.root, 'node_modules', 'left', 'index.js'), 'module.exports = 1\n')
  const run = await start(d, (await shipped(d, 'fix-and-review')).replace('    when: { every: [committed] }\n', ''), TASK)
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  const head = await write(d, writer!, 'written')
  const [reviewer] = await claimed(d, run.goal, 'reviewer', 1)
  const offered = async (): Promise<unknown> => d.host.teamPlane.reviewCandidates(reviewer!.id, scopeOf(reviewer!))

  // Work since the claim is still work somebody left out of the commit.
  await writeFile(join(d.root, 'later.txt'), 'not committed\n')
  await assert.rejects(offered(), /changes that are not committed/)
  await rm(join(d.root, 'later.txt'))
  // And a tracked file that differs from the commit is never passed over.
  await writeFile(join(d.root, 'attempt.txt'), 'changed after the commit\n')
  await assert.rejects(offered(), /changes that are not committed/)
  await git(d.root, 'checkout', '--', 'attempt.txt')

  await review(d, reviewer!, 'approve', head)
  assert.equal((await board(d, run.goal)).find((one) => one.id === reviewer!.id)?.outcome, 'approve')
  assert.equal(await git(d.root, 'status', '--porcelain=v1'), '?? node_modules/', 'the folder is left where it was')
})

test('the independent review flow reaches its end', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await shipped(d, 'independent-review'), TASK)
  await write(d, (await claimed(d, run.goal, 'build', 1))[0]!, 'built')
  for (const card of await claimed(d, run.goal, 'specialists', 3)) await review(d, card, 'approve')
  await person(d, run.goal, 'ship', 'shipped')
  await settled(d, run.id)
})

test('the review flow reaches its end: three read-only specialists, then the person', E2E, async (t) => {
  const d = await desk(t)
  // Started from the project, its bound inputs take their written defaults; a front-door start fills them from the target.
  const run = await start(d, await shipped(d, 'review'), {})
  // A seed round has no predecessor subject to be offered as a candidate, so its verdict is its card's own answer.
  for (const card of await claimed(d, run.goal, 'specialists', 3)) await answer(d, card, 'approve')
  await person(d, run.goal, 'decide', 'done')
  await settled(d, run.id)
})

test('the fan-out review flow reaches its end', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await shipped(d, 'fan-out'), TASK)
  await write(d, (await claimed(d, run.goal, 'build', 1))[0]!, 'built')
  for (const card of await claimed(d, run.goal, 'review', 3)) await review(d, card, 'approve')
  await person(d, run.goal, 'ship', 'shipped')
  await settled(d, run.id)
})

test('Write and review sends a failed check back to the writer and reviews the repaired commit', E2E, async (t) => {
  const d = await desk(t, undefined, { beforeHost: async stateDir => {
    await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'),
      '---\nname: implementer\nceiling: edit\nanswers: [committed]\nproduces: [diff]\nprefer: [fake]\n---\nWrite and commit the change.\n')
  } })
  await writeFile(join(d.root, '.gitignore'), 'node_modules/\n', { flag: 'a' })
  await git(d.root, 'add', '.gitignore')
  await git(d.root, 'commit', '-m', 'Ignore local dependencies')
  const { document } = parseFlowPolicy(await shipped(d, 'fix-and-review'))
  assert.equal(document?.format, 'agents')
  const policy = withWriteReviewCheck(document.flow, 'PATH="./node_modules/.bin:$PATH" cart-check')
  const run = await start(d, serializeFlowPolicy(policy), { work: 'Fix the cart total' })

  const prepare = async (card: Parameters<typeof cwdOf>[1]) => {
    const bin = join(cwdOf(d, card), 'node_modules', '.bin')
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, 'cart-check'), '#!/bin/sh\ncat attempt.txt\ngrep -qx "Cart check passed" attempt.txt\n', { mode: 0o755 })
  }
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  await prepare(writer!)
  const broken = await write(d, writer!, 'Cart total is wrong', 'committed')
  const [repair] = await claimed(d, run.goal, 'writer', 1)
  const failed = await board(d, run.goal)
  assert.deepEqual(failed.map(card => [card.role, card.outcome]), [['writer', 'committed'], ['verify', 'fail'], ['writer', null]])
  assert.match(failed[1]!.handoff ?? '', /Check output:\nCart total is wrong/)

  await prepare(repair!)
  const head = await write(d, repair!, 'Cart check passed', 'committed')
  const [reviewer] = await claimed(d, run.goal, 'reviewer', 1)
  const checked = await board(d, run.goal)
  assert.deepEqual(checked.map(card => card.role), ['writer', 'verify', 'writer', 'verify', 'reviewer'])
  assert.equal(checked[3]!.outcome, 'pass')
  const scope = scopeOf(reviewer!)
  assert.match(await d.host.teamPlane.runCheck(reviewer!.id, { name: 'verify', commit: broken }, scope), /was not handed/)
  const result = await d.host.teamPlane.runCheck(reviewer!.id, { name: 'verify', commit: head }, scope)
  assert.match(result, /^verify passed .*\n[\s\S]*Cart check passed/)
  assert.ok(result.includes(`Check card #${checked[3]!.id} ran`), result)
  assert.ok(result.includes(head), result)
  const evidence = await d.host.call('evidence/board', { room: run.goal })
  assert.ok(!evidence.cards.find(card => card.card === reviewer!.id)?.facts.some(view => view.record.fact.kind === 'check'))
  await review(d, reviewer!, 'approve', head)
  await person(d, run.goal, 'referee', 'dropped')
  await settled(d, run.id)
  const finished = await execution(d, run.id)
  assert.equal(finished.rounds.at(-1)!.evidence.length, 2, 'handoff is backed by the check and review')
})

test('a person sends a checked change back without spending another review round and still decides pending findings', E2E, async t => {
  const d = await desk(t, undefined, { beforeHost: async stateDir => {
    await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'),
      '---\nname: implementer\nceiling: edit\nanswers: [committed]\nproduces: [diff]\nprefer: [fake]\n---\nWrite and commit the change.\n')
  } })
  const { document } = parseFlowPolicy(await shipped(d, 'fix-and-review'))
  assert.equal(document?.format, 'agents')
  const checked = withWriteReviewCheck(document.flow, 'cat attempt.txt')
  const run = await start(d, serializeFlowPolicy({ ...checked, budget: { rounds: 4, withoutProgress: 4 } }), { work: TASK.task })
  const gate = () => whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'referee' && card.state === 'open') ?? null, 'the person’s merge decision')
  const [writer] = await claimed(d, run.goal, 'writer', 1)
  const approved = await write(d, writer!, 'first change', 'committed')
  const [reviewer] = await claimed(d, run.goal, 'reviewer', 1)
  await review(d, reviewer!, 'approve', approved)
  const original = await gate()

  const feedback = 'Handle retries before merging.\n  Keep the original error.'
  await d.host.call('flow/review/again', { run: run.id, card: original.id, feedback })
  const [revision] = await claimed(d, run.goal, 'writer', 1)
  assert.equal(revision!.personAdditions, feedback)
  assert.deepEqual(await waitingAgain(d, run), ['referee', 'reviewer', 'verify'])
  assert.equal(await git(cwdOf(d, revision!), 'rev-parse', 'HEAD'), approved)
  const revised = await write(d, revision!, 'revised change', 'committed')
  const [nextReviewer] = await claimed(d, run.goal, 'reviewer', 1)
  const revisedCheck = (await board(d, run.goal)).find(card => card.role === 'verify' && card.dependsOn.includes(revision!.id))
  assert.equal(revisedCheck?.outcome, 'pass')
  assert.deepEqual(nextReviewer!.dependsOn, [revisedCheck!.id])
  const checkedRevision = (await d.host.call('evidence/board', { room: run.goal })).cards
    .find(card => card.card === revisedCheck!.id)?.facts.find(view => view.record.fact.kind === 'check')?.record.fact
  assert.equal(checkedRevision?.kind === 'check' && checkedRevision.at, revised)
  const scope = scopeOf(nextReviewer!)
  const [candidate] = await d.host.teamPlane.reviewCandidates(nextReviewer!.id, scope)
  const finding = await d.host.teamPlane.raiseFinding({
    intent: nextReviewer!.id, candidate: candidate!.id, request: 'new-security-finding',
    title: 'Review the retry log', body: 'The error log may contain a session token.', blocking: false, category: 'security',
  }, scope)
  await review(d, nextReviewer!, 'approve', revised)

  await whenChanged(d, async () => (await execution(d, run.id)).state === 'stalled' || null, 'the person’s findings decision')
  assert.equal((await board(d, run.goal)).filter(card => card.role === 'referee').length, 1)
  const waiting = await d.host.call('finding/run', { goal: run.goal, run: run.id })
  assert.deepEqual(waiting.pendingExceptions, [finding.id])
  await d.host.call('finding/decide', {
    goal: run.goal, run: run.id, round: waiting.round, stamp: waiting.stamp, reason: '',
    action: { kind: 'decline-exceptions', findings: [finding.id] },
  })
  const next = await gate()
  assert.notEqual(next.id, original.id)
  assert.match(next.detail ?? '', new RegExp(revised.slice(0, 7)))
  const [attempt] = await d.host.call('flow/review/candidates', { run: run.id, card: next.id })
  await d.host.call('flow/review/decide', { run: run.id, card: next.id, candidate: attempt!.id, verdict: 'dropped' })
  const done = await settled(d, run.id)
  assert.deepEqual(done.rounds.map(round => [round.role, round.personRequested ?? null]), [
    ['writer', null], ['verify', null], ['reviewer', null], ['referee', 4],
    ['writer', 4], ['verify', 4], ['reviewer', 4], ['referee', 4],
  ])
  const record = await d.host.call('finding/run', { goal: run.goal, run: run.id })
  assert.equal(record.finished, 3)
  assert.deepEqual(record.pendingExceptions, [])
})

/**
 * A person's own Flow, with checks under names of its own: two before the reviewer, one of which failed once and was
 * tried again through a third, and one between the reviewer and the person. The first pass uses the whole budget.
 */
const OWN_CHECKS = (once: string): string => `version: 2
name: Write, test and review
roles:
  write: { kind: agent, uses: [implementer], grant: edit, isolate: true, independentOf: [] }
  lint: { kind: check, run: "test -s attempt.txt", exits: { 0: pass }, otherwise: fail }
  tests: { kind: check, run: "test -e '${once}' || { touch '${once}'; exit 1; }", exits: { 0: pass }, otherwise: fail }
  why: { kind: check, run: "cat attempt.txt", exits: { 0: pass }, otherwise: fail }
  review: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [write] }
  size: { kind: check, run: "test $(wc -c < attempt.txt) -lt 100", exits: { 0: pass }, otherwise: fail }
  merge: { kind: person, outcomes: [merged, dropped], review: true }
complete: { merge: [merged, dropped] }
seed: { role: write, title: Write the change }
rules:
  - { id: lint-it, on: write, when: { every: [committed] }, then: { role: lint, title: Lint it } }
  - { id: test-it, on: lint, when: { every: [pass] }, then: { role: tests, title: Run the tests } }
  - { id: ask-why, on: tests, when: { any: [fail] }, then: { role: why, title: Say why the tests fail } }
  - { id: test-again, on: why, when: { every: [pass] }, then: { role: tests, title: Run the tests once more } }
  - { id: review-it, on: tests, when: { every: [pass] }, then: { role: review, title: Review the change } }
  - { id: repair-work, on: review, when: { any: [request-changes] }, then: { role: write, title: Answer the review } }
  - { id: size-it, on: review, when: { every: [approve], evidence: [{ review: approve }] }, then: { role: size, title: Look at its size } }
  - { id: handoff, on: size, when: { every: [pass] }, then: { role: merge, title: Merge into main } }
budget: { rounds: 8, without-progress: 8 }
`

test('a saved Flow with checks of its own takes a change back from the person, and reviews a moved branch through them', E2E, async t => {
  const d = await desk(t, undefined, { beforeHost: async stateDir => {
    await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'),
      '---\nname: implementer\nceiling: edit\nanswers: [committed]\nproduces: [diff]\nprefer: [fake]\n---\nWrite and commit the change.\n')
  } })
  const run = await start(d, OWN_CHECKS(join(d.stateDir, 'tests-ran-once')), TASK)
  const gate = () => whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'merge' && card.state === 'open') ?? null, 'the person’s merge decision')
  const [writer] = await claimed(d, run.goal, 'write', 1)
  const approved = await write(d, writer!, 'first change', 'committed')
  await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', approved)
  const first = await gate()

  // The person sends it back: the writer, the checks and the reviewer take it again, past the budget the first pass used up.
  await d.host.call('flow/review/again', { run: run.id, card: first.id, feedback: 'Handle retries before merging.' })
  const [revision] = await claimed(d, run.goal, 'write', 1)
  assert.equal(revision!.personAdditions, 'Handle retries before merging.')
  // Not `why`: it only said why the first pass's tests failed, and does not run again.
  assert.deepEqual(await waitingAgain(d, run), ['lint', 'merge', 'review', 'size', 'tests'])
  const lane = cwdOf(d, revision!)
  const revised = await write(d, revision!, 'revised change', 'committed')
  await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', revised)
  const second = await gate()
  assert.notEqual(second.id, first.id)
  const [again] = await d.host.call('flow/review/candidates', { run: run.id, card: second.id })
  assert.equal(again?.at, revised)

  // The branch moves after that approval, twice: each time the checks read the moved head before the reviewer does.
  let asked = second, read = revised
  for (const text of ['moved by hand', 'moved again']) {
    await writeFile(join(lane, 'attempt.txt'), `${text}\n`)
    await git(lane, 'commit', '-qam', text)
    const moved = await git(lane, 'rev-parse', 'HEAD')
    const [later] = await d.host.call('flow/review/candidates', { run: run.id, card: asked.id })
    assert.deepEqual([later?.at, later?.unreviewed], [moved, { approved: read }])
    await d.host.call('flow/review/again', { run: run.id, card: asked.id })
    await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', moved)
    asked = await gate()
    read = moved
    const [settledAttempt] = await d.host.call('flow/review/candidates', { run: run.id, card: asked.id })
    assert.deepEqual([settledAttempt?.at, settledAttempt?.unreviewed], [moved, undefined])
  }
  const [attempt] = await d.host.call('flow/review/candidates', { run: run.id, card: asked.id })
  await d.host.call('flow/review/decide', { run: run.id, card: asked.id, candidate: attempt!.id, verdict: 'dropped' })

  const done = await settled(d, run.id)
  assert.deepEqual(done.rounds.map(round => [round.role, round.personRequested ?? null]), [
    ['write', null], ['lint', null], ['tests', null], ['why', null], ['tests', null], ['review', null], ['size', null], ['merge', 8],
    ['write', 8], ['lint', 8], ['tests', 8], ['review', 8], ['size', 8], ['merge', 8],
    ['lint', 14], ['tests', 14], ['review', 14], ['size', 14], ['merge', 14],
    ['lint', 19], ['tests', 19], ['review', 19], ['size', 19], ['merge', 19],
  ])
})

/** A Flow whose first check may skip the review, or names the diff it reads. */
const SKIPS_REVIEW = `version: 2
name: Review what needs it
roles:
  write: { kind: agent, uses: [implementer], grant: edit, isolate: true, independentOf: [] }
  scope: { kind: check, run: "grep -q small attempt.txt", exits: { 0: skip }, otherwise: pass }
  review: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [write] }
  merge: { kind: person, outcomes: [merged, dropped], review: true }
complete: { merge: [merged, dropped] }
seed: { role: write, title: Write the change }
rules:
  - { id: scope-it, on: write, when: { every: [committed] }, then: { role: scope, title: Look at its scope } }
  - { id: small, on: scope, when: { every: [skip] }, then: { role: merge, title: Merge a small change } }
  - { id: review-it, on: scope, when: { every: [pass] }, then: { role: review, title: Review the change } }
  - { id: repair-work, on: review, when: { any: [request-changes] }, then: { role: write, title: Answer the review } }
  - { id: handoff, on: review, when: { every: [approve], evidence: [{ review: approve }] }, then: { role: merge, title: Merge into main } }
budget: { rounds: 8, without-progress: 8 }
`
const NAMES_DIFF = SKIPS_REVIEW
  .replace('scope: { kind: check, run: "grep -q small attempt.txt", exits: { 0: skip }, otherwise: pass }', 'scope: { kind: check, run: "test -s attempt.txt", exits: { 0: pass }, otherwise: fail }')
  .replace(/^ {2}- \{ id: small,.*\n/m, '')
  .replace('when: { every: [committed] }, then: { role: scope, title: Look at its scope }', 'when: { every: [committed], evidence: [{ diff: true }] }, then: { role: scope, title: "Look at {{evidence.diff.to}}" }')

const ASKS_FIRST = SKIPS_REVIEW
  .replace('  merge: {', '  look: { kind: person, outcomes: [go, stop] }\n  merge: {')
  .replace('then: { role: merge, title: Merge a small change } }', 'then: { role: look, title: Look at a small change } }\n  - { id: looked, on: look, when: { every: [go] }, then: { role: merge, title: Merge a small change } }')

for (const [name, flow] of [['whose check may skip the review', SKIPS_REVIEW], ['whose check may ask a person instead', ASKS_FIRST], ['whose check names the diff it reads', NAMES_DIFF]] as const) {
  test(`Review again on a Flow ${name} always brings the reviewer`, E2E, async t => {
    const d = await desk(t, undefined, { beforeHost: async stateDir => {
      await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'),
        '---\nname: implementer\nceiling: edit\nanswers: [committed]\nproduces: [diff]\nprefer: [fake]\n---\nWrite and commit the change.\n')
    } })
    const run = await start(d, flow, TASK)
    const gate = () => whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'merge' && card.state === 'open') ?? null, 'the person’s merge decision')
    const [writer] = await claimed(d, run.goal, 'write', 1)
    const lane = cwdOf(d, writer!)
    const approved = await write(d, writer!, 'first change', 'committed')
    await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', approved)
    const first = await gate()

    await writeFile(join(lane, 'attempt.txt'), 'a small change by hand\n')
    await git(lane, 'commit', '-qam', 'a small change by hand')
    const moved = await git(lane, 'rev-parse', 'HEAD')
    await d.host.call('flow/review/again', { run: run.id, card: first.id })
    await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', moved)
    const second = await gate()
    const [attempt] = await d.host.call('flow/review/candidates', { run: run.id, card: second.id })
    assert.deepEqual([attempt?.at, attempt?.unreviewed], [moved, undefined])
    await d.host.call('flow/review/decide', { run: run.id, card: second.id, candidate: attempt!.id, verdict: 'dropped' })
    assert.deepEqual((await settled(d, run.id)).rounds.map(round => round.role), ['write', 'scope', 'review', 'merge', 'review', 'merge'])
  })
}

test('a paired phone starts built-in Write and review with the check it previewed', E2E, async (t) => {
  let link: Awaited<ReturnType<typeof startPhoneLink>> | undefined
  let phone: PhoneSim | undefined
  const d = await desk(t, undefined, {
    beforeHost: async stateDir => {
      await writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'),
        '---\nname: implementer\nceiling: edit\nanswers: [committed]\nproduces: [diff]\nprefer: [fake]\n---\nWrite and commit the change.\n')
    },
    registerHostCleanup: host => t.after(async () => { phone?.close(); await link?.close(); await host.dispose() }),
  })
  await writeFile(join(d.root, 'package.json'), JSON.stringify({ scripts: { test: 'grep -qx ready attempt.txt' } }))
  await git(d.root, 'add', 'package.json')
  await git(d.root, 'commit', '-m', 'Declare the project test')
  link = await startPhoneLink(d.host, new Logger('test', { console: false }), { home: d.stateDir, host: '127.0.0.1', includeLoopback: true, name: 'Studio' })
  const settings = await d.host.call('phone/starts/get', {})
  await d.host.call('phone/starts/set', { revision: settings.revision, mayStart: true })
  const pairing = await link.control.pairing()
  phone = await PhoneSim.fromCode(pairing.url)
  await phone.open(link.service.port, phone.offer!.deskPub)
  await phone.enroll(phone.offer!.enroll, 'Test phone')
  const request = await whenChanged(d, () => link!.control.state().pending[0] ?? null, 'the phone to ask to pair')
  link.control.allow(request.id)
  await phone.next(message => message.t === 'enroll.ok')

  const project = basename(d.root)
  const choice = (await phone.request('workspace/team/flows', { project })).result.flows.find((flow: { id: string }) => flow.id === 'fix-and-review')
  assert.ok(choice)
  const draft = { project, flow: choice.id, goal: 'Update the cart', key: '2a6b0035-98c4-4f53-8287-735b99e80002' }
  const preview = (await phone.request('workspace/team/preview', { ...draft, revision: choice.revision })).result
  assert.equal(preview.code, undefined, JSON.stringify(preview))
  assert.deepEqual(preview.checks, [{ name: 'verify', command: 'npm test' }])
  const run = (await phone.request('workspace/team/start', draft)).result
  assert.ok(run.id && run.run, JSON.stringify(run))
  d.runs.push(run.run)
  const [writer] = await claimed(d, run.id, 'writer', 1)
  assert.notEqual(cwdOf(d, writer!), d.root)
  const head = await write(d, writer!, 'ready', 'committed')
  const [reviewer] = await claimed(d, run.id, 'reviewer', 1)
  const cards = await board(d, run.id)
  assert.deepEqual(cards.map(card => [card.role, card.outcome]), [['writer', 'committed'], ['verify', 'pass'], ['reviewer', null]])
  await review(d, reviewer!, 'approve', head)
  await person(d, run.id, 'referee', 'dropped')
  await settled(d, run.run)
  assert.equal(await git(d.root, 'status', '--porcelain'), '')
})

test('a check, green CI and an open pull request, each observed at the build revision, open the ship card together', E2E, async (t) => {
  const d = await desk(t)
  const source = [
    'version: 2',
    'name: Guarded ship',
    'inputs:',
    '  task:',
    '    label: Task',
    'roles:',
    '  build: { kind: agent, uses: implementer, grant: edit, isolate: true }',
    '  verify: { kind: check, run: "test -s attempt.txt", exits: { "0": pass }, otherwise: fail, timeout: 60 }',
    '  ship: { kind: person, outcomes: [shipped] }',
    'seed: { role: build, title: "{{task}}" }',
    'rules:',
    '  - { id: to-verify, on: build, then: { role: verify, title: Check it } }',
    '  - id: to-ship',
    '    on: verify',
    '    when: { every: [pass], evidence: [{ check: "test -s attempt.txt" }, { ci: green }, { pr: open }] }',
    '    then: { role: ship, title: "Ship pull request {{evidence.pr.number}} at {{evidence.check.at}}" }',
    'messaging: board-only',
    'wait: 240',
    '',
  ].join('\n')
  const run = await start(d, source, TASK)
  const [build] = await claimed(d, run.goal, 'build', 1)
  d.forge.open.add(await git(cwdOf(d, build!), 'symbolic-ref', '--short', 'HEAD'))
  const head = await write(d, build!, 'the build')
  const ship = await person(d, run.goal, 'ship', 'shipped')
  assert.equal(ship.title, `Ship pull request 41 at ${head}`)
  const done = await settled(d, run.id)
  assert.equal(done.rounds.find((one) => one.role === 'ship')!.evidence.length, 3, 'one fact for each guard')
})

test('the review-pr flow reaches its end', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await shipped(d, 'review-pr'), TASK)
  const [fixer] = await claimed(d, run.goal, 'fixer', 1)
  d.forge.open.add(await git(cwdOf(d, fixer!), 'symbolic-ref', '--short', 'HEAD'))
  await write(d, fixer!, 'fixed')
  for (const card of await claimed(d, run.goal, 'reviewer', 2)) {
    const forge = await d.host.forgePlane.seat(scopeOf(card))
    assert.equal(forge?.role, 'reviewer')
    assert.equal(forge?.team, d.host.teamPlane.stateFor(run.goal).name)
    assert.equal(forge?.round, 1, 'this is the first review round in the run')
    await review(d, card, 'approve')
  }
  // The mechanical check runs by itself, the way mechanical-contest's `decide` does; no card to drive.
  await person(d, run.goal, 'referee', 'merged')
  await settled(d, run.id)
})

test('a pull request wait checks on its own, including when the remote changes without new evidence', { timeout: 25_000 }, async (t) => {
  t.mock.method(EvidencePlane.prototype, 'runFlowCheck', async () => ({
    result: { exit: 0, timedOut: false, tail: '' }, evidence: null, problem: null,
  }))
  let calls = 0
  let head: string | null = null
  const d = await desk(t, undefined, { evidenceGh: async () => {
    calls++
    return head === null ? { stdout: '', stderr: 'no pull requests found', exitCode: 1 }
      : { stdout: JSON.stringify({ number: 41, state: 'OPEN', headRefOid: head, url: 'https://github.com/acme/widgets/pull/41' }), stderr: '', exitCode: 0 }
  } })
  const run = await start(d, await shipped(d, 'review-pr'), TASK)
  const [fixer] = await claimed(d, run.goal, 'fixer', 1)
  const reviewed = await write(d, fixer!, 'fixed')
  const look = t.mock.method(FlowExecutions.prototype, 'lookForPullRequest')
  t.mock.timers.enable({ apis: ['setInterval'] })
  for (const card of await claimed(d, run.goal, 'reviewer', 2)) await review(d, card, 'approve')
  const reason = () => d.host.flowsPlane.executionOf(run.id)?.reason ?? ''
  await whenChanged(d, () => reason().includes('no GitHub remote') || null, 'the missing-remote wait')

  await git(d.root, 'remote', 'add', 'origin', 'git@github.com:acme/widgets.git')
  const tick = async () => {
    const before = look.mock.callCount()
    t.mock.timers.tick(60_000)
    assert.equal(look.mock.callCount(), before + 1)
    await look.mock.calls.at(-1)!.result
  }
  await tick()
  assert.match(reason(), /Push work/)
  const afterRemote = calls
  head = await git(d.root, 'rev-parse', 'HEAD^')
  await Promise.all([
    tick(),
    d.host.call('flow/execution', { run: run.id, lookForPullRequest: true }),
    d.host.call('flow/execution', { run: run.id, lookForPullRequest: true }),
  ])
  assert.match(reason(), /at a different revision/)
  assert.equal(calls, afterRemote + 1, 'the scheduled look and both immediate callers share one forge read')
  head = reviewed
  await tick()
  assert.equal(calls, afterRemote + 2, 'the next tick reads the forge again')
  await whenChanged(d, () => d.host.flowsPlane.executionOf(run.id)?.rounds.at(-1)?.role === 'referee' || null, 'the referee without a board read')
  const beforeSettle = look.mock.callCount()
  t.mock.timers.tick(60_000)
  assert.equal(look.mock.callCount(), beforeSettle)
  await person(d, run.goal, 'referee', 'dropped')
  await settled(d, run.id)
  const afterSettle = calls
  t.mock.timers.tick(120_000)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(calls, afterSettle)
})

/* The loop review-pr exists for: reviewers ask for changes, the fixer
   repairs — twice — they approve, the check runs, and the person referee
   still gets the card: the shipped budget has to reach that far. */
test('the review-pr flow reaches its person referee through two repairs', E2E, async (t) => {
  const d = await desk(t)
  /* Both fake runtimes mint `fake-session-<n>` from their own counters, so a
     third Seat on the first can be answered with an id the second already
     used, which the desk refuses as a conversation it holds. Real runtimes
     mint unique ids; this puts the first's counter out of the second's way. */
  for (let n = 0; n < 50; n += 1) await d.runtimes[0]!.createSession({ cwd: d.root })
  const run = await start(d, await shipped(d, 'review-pr'), TASK)
  const [fixer] = await claimed(d, run.goal, 'fixer', 1)
  d.forge.open.add(await git(cwdOf(d, fixer!), 'symbolic-ref', '--short', 'HEAD'))
  await write(d, fixer!, 'fixed')
  for (const [index, attempt] of ['repaired once', 'repaired twice'].entries()) {
    for (const card of await claimed(d, run.goal, 'reviewer', 2)) {
      const forge = await d.host.forgePlane.seat(scopeOf(card))
      assert.equal(forge?.round, index + 1, `review ${index + 1} counts earlier review rounds, not work rounds`)
      await review(d, card, 'request-changes')
    }
    const [repair] = await claimed(d, run.goal, 'fixer', 1)
    // Each repair is its own Seat's checkout: the pull request the forge reports is the one on its branch.
    d.forge.open.add(await git(cwdOf(d, repair!), 'symbolic-ref', '--short', 'HEAD'))
    await write(d, repair!, attempt)
  }
  for (const card of await claimed(d, run.goal, 'reviewer', 2)) {
    const forge = await d.host.forgePlane.seat(scopeOf(card))
    assert.equal(forge?.round, 3, 'the final review follows two earlier review rounds')
    await review(d, card, 'approve')
  }
  const referee = await person(d, run.goal, 'referee', 'merged')
  assert.equal(referee.role, 'referee', 'the person referee was reached, not a stop for the budget')
  const done = await settled(d, run.id)
  assert.equal(done.findings?.stopped ?? null, null)
})


test('a new review record wakes reviews-only readers before the round has a publication decision', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await shipped(d, 'independent-review'), TASK)
  await write(d, (await claimed(d, run.goal, 'build', 1))[0]!, 'built')
  const card = (await claimed(d, run.goal, 'specialists', 3))[0]!
  const goals: string[] = []
  d.host.addBroadcaster((notification) => {
    if (notification.method === 'finding/changed') goals.push(notification.params.goal)
  })
  const scope = scopeOf(card)
  const candidates = await d.host.teamPlane.reviewCandidates(card.id, scope)
  const input = { intent: card.id, candidate: candidates[0]!.id, verdict: 'approve' }
  await d.host.teamPlane.recordReview(input, scope)
  assert.deepEqual(goals, [run.goal])
  const view = await d.host.call('finding/run', { goal: run.goal, run: run.id })
  assert.equal(view.rounds.find((one) => one.cards.includes(card.id))?.state, 'none')
  await d.host.teamPlane.recordReview(input, scope)
  await d.host.call('finding/run', { goal: run.goal, run: run.id })
  assert.equal(goals.length, 1, 'duplicate review records and reads do not trigger another refresh')
})

test('a review released after binding is refused at the evidence append', E2E, async (t) => {
  const d = await desk(t)
  const run = await start(d, await shipped(d, 'independent-review'), TASK)
  await write(d, (await claimed(d, run.goal, 'build', 1))[0]!, 'built')
  const card = (await claimed(d, run.goal, 'specialists', 3))[0]!
  const scope = scopeOf(card)
  const [candidate] = await d.host.teamPlane.reviewCandidates(card.id, scope)
  const append = EvidencePlane.prototype.appendReview
  EvidencePlane.prototype.appendReview = async function (...args) {
    if (args[1].card?.id === card.id) await d.host.teamPlane.release(card.id, {}, scope)
    return append.apply(this, args)
  }
  t.after(() => { EvidencePlane.prototype.appendReview = append })
  await assert.rejects(d.host.teamPlane.recordReview({ intent: card.id, candidate: candidate!.id, verdict: 'approve' }, scope), /do not hold this card/)
})

/** A person looks before anything checks the change. One pass, five steps, is the whole budget. */
const LOOKS_FIRST = `version: 2
name: Look, check and review
roles:
  write: { kind: agent, uses: [implementer], grant: edit, isolate: true, independentOf: [] }
  look: { kind: person, outcomes: [go, stop] }
  lint: { kind: check, run: "test -s attempt.txt", exits: { 0: pass }, otherwise: fail }
  review: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [write] }
  merge: { kind: person, outcomes: [merged, dropped], review: true }
complete: { merge: [merged, dropped], look: [stop] }
seed: { role: write, title: Write the change }
rules:
  - { id: look-at-it, on: write, when: { every: [committed] }, then: { role: look, title: Look at the change } }
  - { id: lint-it, on: look, when: { every: [go] }, then: { role: lint, title: Lint it } }
  - { id: review-it, on: lint, when: { every: [pass] }, then: { role: review, title: Review the change } }
  - { id: repair-work, on: review, when: { any: [request-changes] }, then: { role: write, title: Answer the review } }
  - { id: handoff, on: review, when: { every: [approve], evidence: [{ review: approve }] }, then: { role: merge, title: Merge into main } }
budget: { rounds: 5, without-progress: 5 }
`

/** The check can bring a person instead of the reviewer, whose card names the commit that was checked. One step stands between the reviewer and the person, and one more for a large change. */
const NAMES_CHECK = `version: 2
name: Check, review and measure
roles:
  write: { kind: agent, uses: [implementer], grant: edit, isolate: true, independentOf: [] }
  lint: { kind: check, run: "test -s attempt.txt", exits: { 0: pass }, otherwise: fail }
  look: { kind: person, outcomes: [stop] }
  review: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [write] }
  size: { kind: check, run: "test $(wc -c < attempt.txt) -lt 100", exits: { 0: pass }, otherwise: fail }
  deep: { kind: check, run: "test -s attempt.txt", exits: { 0: pass }, otherwise: fail }
  merge: { kind: person, outcomes: [merged, dropped], review: true }
complete: { merge: [merged, dropped], look: [stop] }
seed: { role: write, title: Write the change }
rules:
  - { id: lint-it, on: write, when: { every: [committed] }, then: { role: lint, title: Lint it } }
  - { id: look-at-it, on: lint, when: { any: [fail] }, then: { role: look, title: Look at a change that fails } }
  - { id: review-it, on: lint, when: { every: [pass], evidence: [{ check: lint }] }, then: { role: review, title: "Review {{evidence.check.at}}", detail: "The check passed at {{evidence.check.at}}. Look at the error paths." } }
  - { id: repair-work, on: review, when: { any: [request-changes] }, then: { role: write, title: Answer the review } }
  - { id: size-it, on: review, when: { every: [approve], evidence: [{ review: approve }] }, then: { role: size, title: Look at its size } }
  - { id: handoff, on: size, when: { every: [pass] }, then: { role: merge, title: Merge into main } }
  - { id: larger, on: size, when: { any: [fail] }, then: { role: deep, title: Look at a large change } }
  - { id: large-handoff, on: deep, when: { every: [pass] }, then: { role: merge, title: Merge into main } }
budget: { rounds: 5, without-progress: 5 }
`

const committing = async (stateDir: string): Promise<void> => writeFile(join(stateDir, 'agents', 'implementer', 'AGENT.md'),
  '---\nname: implementer\nceiling: edit\nanswers: [committed]\nproduces: [diff]\nprefer: [fake]\n---\nWrite and commit the change.\n')

test('a change sent back goes past the person who looks before the checks, and is asked of them again', E2E, async t => {
  const d = await desk(t, undefined, { beforeHost: committing })
  const run = await start(d, LOOKS_FIRST, TASK)
  const open = (role: string) => whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === role && card.state === 'open') ?? null, `the person’s ${role} card`)
  const pass = async (text: string) => {
    const at = await write(d, (await claimed(d, run.goal, 'write', 1))[0]!, text, 'committed')
    await d.host.call('team/intent', { room: run.goal, id: (await open('look')).id, action: 'done', outcome: 'go' })
    await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', at)
    return { at, asked: await open('merge') }
  }
  const first = await pass('first change')
  await d.host.call('flow/review/again', { run: run.id, card: first.asked.id, feedback: 'Handle retries before merging.' })
  assert.equal((await claimed(d, run.goal, 'write', 1))[0]!.personAdditions, 'Handle retries before merging.')
  const second = await pass('revised change')
  const [attempt] = await d.host.call('flow/review/candidates', { run: run.id, card: second.asked.id })
  assert.equal(attempt?.at, second.at)
  await d.host.call('flow/review/decide', { run: run.id, card: second.asked.id, candidate: attempt!.id, verdict: 'dropped' })
  assert.deepEqual((await settled(d, run.id)).rounds.map(round => [round.role, round.personRequested ?? null]), [
    ['write', null], ['look', null], ['lint', null], ['review', null], ['merge', 5],
    ['write', 5], ['look', 5], ['lint', 5], ['review', 5], ['merge', 5],
  ])
})

test('Review again alone opens on the branch as it is now, and what follows belongs to the same request', E2E, async t => {
  const d = await desk(t, undefined, { beforeHost: committing })
  const run = await start(d, NAMES_CHECK, TASK)
  const gate = () => whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'merge' && card.state === 'open') ?? null, 'the person’s merge decision')
  const [writer] = await claimed(d, run.goal, 'write', 1)
  const lane = cwdOf(d, writer!)
  let approved = await write(d, writer!, 'first change', 'committed')
  const [reader] = await claimed(d, run.goal, 'review', 1)
  assert.equal(reader!.title, `Review ${approved}`)
  await review(d, reader!, 'approve', approved)
  let asked = await gate()
  const checked = approved
  for (const text of ['moved by hand', 'moved again '.repeat(12)]) {
    await writeFile(join(lane, 'attempt.txt'), `${text}\n`)
    await git(lane, 'commit', '-qam', 'move the branch')
    const moved = await git(lane, 'rev-parse', 'HEAD')
    await d.host.call('flow/review/again', { run: run.id, card: asked.id })
    const [again] = await claimed(d, run.goal, 'review', 1)
    assert.equal(again!.title, 'Review the change as it is now')
    // Asked for a second look alone: the writer and the first check stand as they were.
    assert.deepEqual(await waitingAgain(d, run), ['merge', 'size'])
    assert.match(again!.detail ?? '', new RegExp(`has moved since ${approved.slice(0, 7)} was approved`))
    // What the card named stays true of the commit it was said of.
    assert.match(again!.detail ?? '', new RegExp(`Review ${checked}\\n\\nThe check passed at ${checked}\\. Look at the error paths\\.`))
    await review(d, again!, 'approve', moved)
    asked = await gate()
    approved = moved
  }
  const [attempt] = await d.host.call('flow/review/candidates', { run: run.id, card: asked.id })
  assert.deepEqual([attempt?.at, attempt?.unreviewed], [approved, undefined])
  await d.host.call('flow/review/decide', { run: run.id, card: asked.id, candidate: attempt!.id, verdict: 'dropped' })
  assert.deepEqual((await settled(d, run.id)).rounds.map(round => [round.role, round.personRequested ?? null]), [
    ['write', null], ['lint', null], ['review', null], ['size', null], ['merge', 5],
    ['review', 5], ['size', 5], ['merge', 5], ['review', 8], ['size', 8], ['deep', 8], ['merge', 8],
  ])
})

const MERGES = `version: 2
name: Write, review, merge
roles:
  write: { kind: agent, uses: [implementer], grant: edit, isolate: true, independentOf: [] }
  review: { kind: agent, uses: [code-reviewer], grant: read, independentOf: [write] }
  merge: { kind: person, outcomes: [merged, dropped], review: true }
complete: { merge: [merged, dropped] }
seed: { role: write, title: Write the change }
rules:
  - { id: review-it, on: write, when: { every: [committed] }, then: { role: review, title: Review the change } }
  - { id: repair-work, on: review, when: { any: [request-changes] }, then: { role: write, title: Answer the review } }
  - { id: handoff, on: review, when: { every: [approve], evidence: [{ review: approve }] }, then: { role: merge, title: Merge into main } }
budget: { rounds: 8, without-progress: 8 }
`

test('a branch that moves past its review is said on the person’s step before anybody asks', E2E, async t => {
  const d = await desk(t, undefined, { beforeHost: committing })
  const run = await start(d, MERGES, TASK)
  const gate = () => whenChanged(d, async () => (await board(d, run.goal)).find(card => card.role === 'merge' && card.state === 'open') ?? null, 'the person’s merge decision')
  const [writer] = await claimed(d, run.goal, 'write', 1)
  const lane = cwdOf(d, writer!), scope = scopeOf(writer!) as { runtime: never; sessionId: never }
  const approved = await write(d, writer!, 'first change', 'committed')
  await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', approved)
  const asked = await gate()
  const said = async () => (await execution(d, run.id)).rounds.findLast(round => round.role === 'merge')!.unreviewed
  const says = (want: unknown, what: string) => whenChanged(d, async () => isDeepStrictEqual(await said() ?? null, want) || null, what)
  assert.equal(await said(), undefined)

  // The person asks the writer for one more thing: the turn commits, and its end is when the desk looks again.
  for (const runtime of d.runtimes) runtime.onSend = session => { setImmediate(() => session.finish('Done.')) }
  const commit = async (words: string) => {
    await writeFile(join(lane, 'attempt.txt'), `${words}\n`)
    await git(lane, 'commit', '-qam', words)
    return git(lane, 'rev-parse', 'HEAD')
  }
  const moved = await commit('one more thing')
  await d.host.call('turn/send', { ...scope, input: [{ type: 'text', text: 'One more thing, please.' }] })
  await says({ approved, at: moved }, 'the step saying that its branch moved')

  // Back where the review read it, nothing is said.
  await git(lane, 'reset', '-q', '--hard', approved)
  await d.host.call('turn/send', { ...scope, input: [{ type: 'text', text: 'Never mind, undo it.' }] })
  await says(null, 'the step saying nothing')

  // Committed with no turn to notice it by: opening the question says it.
  const later = await commit('by hand')
  const [attempt] = await d.host.call('flow/review/candidates', { run: run.id, card: asked.id })
  assert.equal(attempt?.unreviewed?.approved, approved)
  await says({ approved, at: later }, 'the step saying what its question says')

  await d.host.call('flow/review/again', { run: run.id, card: asked.id })
  await review(d, (await claimed(d, run.goal, 'review', 1))[0]!, 'approve', later)
  await gate()
  assert.equal(await said(), undefined, 'the new step was asked at the commit that was read')
})

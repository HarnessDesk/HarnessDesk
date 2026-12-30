import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setGitRunnerForTest } from '../src/git-actions.js'
import { EvidencePlane } from '../src/evidence/plane.js'
import { asked, board, claimed, comparison, cwdOf, desk, E2E, execution, git, settled, start, TASK, terminal, write } from './fixtures/flow-host-evidence.js'

const waiting = async (t: TestContext, answer = 'merged', review = true) => {
  const d = await desk(t)
  const source = (await comparison(d, 1, false))
    .replace(/  judge:\n[\s\S]*?(?=  referee:)/, '')
    .replace('  referee:\n    kind: person\n', `  referee:\n    kind: person\n${review ? '    review: true\n' : ''}`)
    .replace('    outcomes: [merged, accepted]\n    unchanged: accepted\n', answer ? `    outcomes: [${answer}]\n` : '')
    .replace('complete: { referee: [merged, accepted] }\n', answer ? `complete: { referee: [${answer}] }\n` : '')
    .replace(/rules:\n[\s\S]*?(?=messaging:)/, 'rules:\n  - id: to-person\n    on: competitor\n    then: { role: referee, title: "Choose and merge an attempt" }\n')
  const run = await start(d, source, TASK)
  const [writer] = await claimed(d, run.goal, 'competitor', 1)
  await write(d, writer!, 'chosen attempt')
  const card = await asked(d, run, 'referee')
  if (!review) return { d, run, card, writer: writer!, candidate: null as never, params: null as never }
  const [candidate] = await d.host.call('flow/review/candidates', { run: run.id, card: card.id })
  const params = { run: run.id, card: card.id, candidate: candidate!.id, verdict: 'merged', expectedBranch: await git(d.root, 'branch', '--show-current'), merge: true }
  return { d, run, card, candidate: candidate!, writer: writer!, params }
}

test('the person merge operation merges, verifies and saves the answer with its receipt', E2E, async t => {
  const { d, run, card, candidate, params } = await waiting(t)
  await d.host.call('flow/review/decide', params)
  await git(d.root, 'merge-base', '--is-ancestor', candidate.at, 'HEAD')
  const saved = (await board(d, run.goal)).find(one => one.id === card.id)!
  const receipt = JSON.parse(saved.handoff!).comparisonMerge
  assert.equal(saved.outcome, 'merged')
  assert.equal(receipt.card, candidate.card)
  assert.equal(receipt.revision, candidate.at)
  assert.equal(receipt.branch, params.expectedBranch)
  assert.equal(receipt.commit, await git(d.root, 'rev-parse', 'HEAD'))
  assert.equal((await settled(d, run.id)).state, 'settled')
})

test('a person merge that landed is saved as one, with where their own edits are beside it', E2E, async t => {
  const { d, run, card, candidate, params } = await waiting(t)
  await git(d.root, 'config', 'merge.autoStash', 'true')
  await writeFile(join(d.root, 'attempt.txt'), 'my own edits\n')
  await git(d.root, 'add', 'attempt.txt')
  await d.host.call('flow/review/decide', params)
  const saved = (await board(d, run.goal)).find(one => one.id === card.id)!
  assert.equal(saved.state, 'done')
  assert.equal(saved.outcome, 'merged')
  const receipt = JSON.parse(saved.handoff!).comparisonMerge
  assert.equal(receipt.commit, await git(d.root, 'rev-parse', 'HEAD'))
  assert.equal(receipt.revision, candidate.at)
  assert.match(receipt.note, /conflicted on coming back.*stash@\{0\}.*apply that stash/)
  assert.equal(await git(d.root, 'show', 'stash@{0}:attempt.txt'), 'my own edits')
  assert.equal((await settled(d, run.id)).state, 'settled')
})

test('a stopped person review cannot append its verdict after the final binding read', E2E, async t => {
  const { d, run, card, candidate } = await waiting(t, 'picked')
  const append = EvidencePlane.prototype.appendReview
  let stoppedAtAdmission = false
  EvidencePlane.prototype.appendReview = async function (...args) {
    if (args[1].seat === null && args[1].card?.id === card.id) {
      stoppedAtAdmission = true
      await d.host.call('flow/execution/stop', { run: run.id, reason: 'Stop before evidence admission' })
    }
    return append.apply(this, args)
  }
  t.after(() => { EvidencePlane.prototype.appendReview = append })
  await assert.rejects(d.host.call('flow/review/decide', { run: run.id, card: card.id, candidate: candidate.id, verdict: 'picked' }), /no longer|not.*open|stopped|already answered/i)
  assert.equal(stoppedAtAdmission, true)
  const facts = await d.host.call('evidence/board', { room: run.goal })
  assert.equal(facts.cards.flatMap(one => one.facts).some(one => one.record.card?.id === card.id && one.record.fact.kind === 'review'), false)
})

for (const changed of ['stopped', 'revision'] as const) test(`a person merge refuses a ${changed} change during Git preflight without moving the destination`, E2E, async t => {
  const { d, run, card, writer, params } = await waiting(t)
  const before = await git(d.root, 'rev-parse', 'HEAD')
  let entered!: () => void, release!: () => void
  const paused = new Promise<void>(resolve => { entered = resolve })
  const resumed = new Promise<void>(resolve => { release = resolve })
  let held = false
  setGitRunnerForTest(async (root, args) => {
    if (!held && args[0] === 'symbolic-ref') {
      held = true
      entered()
      await resumed
    }
    return git(root, ...args)
  })
  t.after(() => { release(); setGitRunnerForTest(null) })
  const merging = d.host.call('flow/review/decide', params)
  // Attach the rejection handler while the operation is paused.
  const refused = assert.rejects(merging, /changed|no longer waiting|not.*open/i)
  await paused
  if (changed === 'stopped') await d.host.call('flow/execution/stop', { run: run.id, reason: 'Stop during merge preparation' })
  else {
    const cwd = cwdOf(d, writer)
    await writeFile(join(cwd, 'attempt.txt'), 'new revision\n')
    await git(cwd, 'add', 'attempt.txt')
    await git(cwd, 'commit', '-qm', 'advance the attempt')
  }
  release()
  await refused
  assert.equal(await git(d.root, 'rev-parse', 'HEAD'), before)
  const saved = (await board(d, run.goal)).find(one => one.id === card.id)!
  assert.equal(saved.state, changed === 'stopped' ? 'abandoned' : 'open')
  assert.ok(!saved.handoff)
  const facts = await d.host.call('evidence/board', { room: run.goal })
  assert.equal(facts.cards.flatMap(one => one.facts).some(one => one.record.card?.id === card.id && one.record.fact.kind === 'review'), false)
})

test('a person merge refuses another branch checked out during its preparation, and merges into neither', E2E, async t => {
  const { d, run, card, params } = await waiting(t)
  const before = await git(d.root, 'rev-parse', 'HEAD')
  let read = 0
  setGitRunnerForTest(async (root, args) => {
    const said = await git(root, ...args)
    // The second reading is the last one before the attempt is read again.
    if (args[0] === 'symbolic-ref' && ++read === 2) await git(d.root, 'switch', '-qc', 'other')
    return said
  })
  t.after(() => setGitRunnerForTest(null))
  await assert.rejects(d.host.call('flow/review/decide', params), /destination branch changed/)
  assert.equal(read > 2, true, 'the branch was read again')
  for (const branch of ['other', params.expectedBranch]) assert.equal(await git(d.root, 'rev-parse', branch), before)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)!.state, 'open')
})

test('a conflicted person merge leaves its card unanswered and records no review', E2E, async t => {
  const { d, run, card, params } = await waiting(t)
  await writeFile(join(d.root, 'attempt.txt'), 'destination version\n')
  await git(d.root, 'add', 'attempt.txt')
  await git(d.root, 'commit', '-qm', 'destination change')
  await assert.rejects(d.host.call('flow/review/decide', params), /conflict/i)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)?.state, 'open')
  assert.equal((await execution(d, run.id)).state, 'running')
})

test('a person merges from a terminal, seeing the commit, the branch and the change first (#2938)', E2E, async t => {
  const { d, run, card, candidate, params: { expectedBranch: into } } = await waiting(t, 'merged, dropped')
  const before = await git(d.root, 'rev-parse', 'HEAD')
  const list = terminal(d)
  assert.equal(await list.run(), 0)
  assert.match(list.shown(), /-\d+ {2}Choose and merge an attempt\n.*\n {4}Team: Finish the change/)
  const id = /^ {2}(\S+) {2}/.exec(list.shown())![1]!

  const read = terminal(d, '')
  assert.equal(await read.run('answer', id), 1, 'Enter leaves it')
  assert.match(read.shown(), new RegExp(`Attempt A by implementer\\n {4}Commit: {2}${candidate.at.slice(0, 7)} on ${candidate.branch}\\n {4}Into: +${into}, now at ${before.slice(0, 7)}\\n`))
  assert.match(read.shown(), new RegExp(`Change: +git -C .+ diff ${before.slice(0, 16)}\\.\\.\\.${candidate.at.slice(0, 16)}\\n`))
  assert.match(read.shown(), new RegExp(`1\\. Approve and merge\\n {5}Merges Attempt A into ${into}, then records merged\\.\\n {2}2\\. I merged it\\n.*\\n {2}3\\. Drop it`))
  const refused = terminal(d, '1', 'n')
  assert.equal(await refused.run('answer'), 1, 'only a yes writes')
  assert.equal(await git(d.root, 'rev-parse', 'HEAD'), before)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)!.state, 'open')

  const merged = terminal(d, '1', 'y')
  assert.equal(await merged.run('answer', id), 0)
  assert.match(merged.shown(), new RegExp(`Merge ${candidate.at.slice(0, 7)} into ${into}\\? \\[y/N\\] Merged\\. ${into} has ${candidate.at.slice(0, 7)}\\.\\n$`))
  await git(d.root, 'merge-base', '--is-ancestor', candidate.at, 'HEAD')
  const saved = (await board(d, run.goal)).find(one => one.id === card.id)!
  assert.equal(saved.outcome, 'merged')
  assert.equal(JSON.parse(saved.handoff!).comparisonMerge.revision, candidate.at, 'the receipt a window leaves')
  assert.equal((await settled(d, run.id)).state, 'settled')
  const after = terminal(d)
  await after.run()
  assert.equal(after.shown(), 'No step of a Team waits for your answer.\n')
})

test('a merge that stops on conflicts says how to end it, and is then answered from the terminal', E2E, async t => {
  const { d, run, card, candidate } = await waiting(t)
  await writeFile(join(d.root, 'attempt.txt'), 'destination version\n')
  await git(d.root, 'add', 'attempt.txt')
  await git(d.root, 'commit', '-qm', 'destination change')
  await assert.rejects(terminal(d, '1', 'y').run('answer'), /conflict[\s\S]*Settle its files there and commit, then answer this step with "I merged it"\. To take the merge back instead: git -C .+ merge --abort$/)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)!.state, 'open')
  await writeFile(join(d.root, 'attempt.txt'), 'both\n')
  await git(d.root, 'commit', '-qam', 'settled by hand')
  const answered = terminal(d, '2', 'y')
  assert.equal(await answered.run('answer'), 0)
  assert.match(answered.shown(), /Answered: I merged it\. work has/)
  assert.equal(JSON.parse((await board(d, run.goal)).find(one => one.id === card.id)!.handoff!).comparisonMerge.revision, candidate.at)
})

test('an attempt that moves while the question stands is not answered for', E2E, async t => {
  const { d, run, card, writer } = await waiting(t, 'merged, dropped')
  const cwd = cwdOf(d, writer)
  const before = await git(d.root, 'rev-parse', 'HEAD')
  const moving = terminal(d, '1', async () => {
    await writeFile(join(cwd, 'attempt.txt'), 'new revision\n')
    await git(cwd, 'commit', '-qam', 'advance the attempt')
  })
  await assert.rejects(moving.run('answer'), /changed\. Nothing was answered/)
  assert.equal(await git(d.root, 'rev-parse', 'HEAD'), before)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)!.state, 'open')
})

test('a review step that names no answer is ended from the terminal too', E2E, async t => {
  const { d, run, card } = await waiting(t, '')
  assert.equal(await terminal(d, '1', '', 'y').run('answer'), 0)
  assert.equal((await board(d, run.goal)).find(one => one.id === card.id)!.state, 'done')
})

test('a step that is one word is answered from the terminal with what the next step reads', E2E, async t => {
  const { d, run, card } = await waiting(t, 'agreed, disagree', false)
  const said = terminal(d, '1', 'Keep the name', 'y')
  assert.equal(await said.run('answer'), 0)
  assert.match(said.shown(), /1\. Agree\n {5}Agreed finishes the Run\.\n {2}2\. Disagree\n/)
  const saved = (await board(d, run.goal)).find(one => one.id === card.id)!
  assert.equal(saved.outcome, 'agreed')
  assert.equal(saved.handoff, 'Keep the name')
})

import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { git, heldCard, LIMIT, settled } from './fixtures/held-card.js'

/*
 * A Team's writer works on a branch the desk recorded, and `commit_work` holds it to that name. Renamed in the desk's own
 * Git screen, the record goes with the branch, or the branch keeps its name.
 */

test('a lane’s branch renamed on the desk is committed on by its new name, and the card finishes', LIMIT, async (t) => {
  const { repo, stateDir, host, open, close, card, seat, lane, branch, board } = await heldCard(t)
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  // From the project’s own checkout: Git renames a branch any worktree is on.
  await host.call('git/renameBranch', { root: repo.dir, from: branch, to: 'feature/answer' })
  assert.equal(await git(lane, 'symbolic-ref', '--short', 'HEAD'), 'feature/answer')
  const view = await board()
  assert.equal(view.members[0]?.checkout.branch, 'feature/answer', 'the Seat’s record goes with it')

  const committed = await host.teamPlane.commitWork(card.id, 'Answer', seat)
  assert.match(committed, /^Committed 1 file as [0-9a-f]{40}\.$/)
  assert.match(committed, new RegExp(await git(repo.dir, 'rev-parse', 'feature/answer')))

  // The old name is no longer the Seat’s: a branch made with it is somebody else’s.
  await writeFile(join(lane, 'more.md'), '# More\n')
  await git(lane, 'switch', '-q', '-c', branch)
  assert.match(await host.teamPlane.commitWork(card.id, 'More', seat), /it is on .*, not feature\/answer/)
  await git(lane, 'switch', '-q', 'feature/answer')

  // Renamed once more, and read by a desk that starts again.
  await host.call('git/renameBranch', { root: lane, from: 'feature/answer', to: 'feature/final' })
  await close(host)
  assert.match(await readFile(join(stateDir, 'lanes', 'renames.json'), 'utf8'), /feature\/final/)
  const again = await open()
  assert.equal((await board(again)).members[0]?.checkout.branch, 'feature/final')
  assert.match(await again.teamPlane.commitWork(card.id, 'More', seat), /^Committed 1 file/)
  assert.match(await again.teamPlane.complete(card.id, {}, seat), /^Completed #1/)
})

test('a commit and a rename at the same moment leave both the commit and the new name', LIMIT, async (t) => {
  const { repo, host, card, seat, lane, branch } = await heldCard(t)
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  const [committed] = await Promise.all([
    host.teamPlane.commitWork(card.id, 'Answer', seat),
    host.call('git/renameBranch', { root: repo.dir, from: branch, to: 'renamed' }),
  ])
  assert.match(committed, /^Committed 1 file/)
  assert.equal(await git(repo.dir, 'log', '-1', '--format=%s', 'renamed'), 'Answer')
  assert.equal(await git(repo.dir, 'branch', '--list', branch), '', 'the old name did not come back')
  assert.match(await host.teamPlane.complete(card.id, {}, seat), /^Completed #1/)
})

test('a finished card’s branch renamed on the desk is still its final branch', LIMIT, async (t) => {
  const { repo, host, goal, card, seat, lane, branch, board } = await heldCard(t)
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  await host.teamPlane.commitWork(card.id, 'Answer', seat)
  // Once while it finishes, and once when it has.
  const [finished] = await Promise.all([
    host.teamPlane.complete(card.id, {}, seat),
    host.call('git/renameBranch', { root: repo.dir, from: branch, to: 'renaming' }),
  ])
  assert.match(finished, /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the person is asked')
  await host.call('git/renameBranch', { root: repo.dir, from: 'renaming', to: 'renamed' })
  const subjects = await host.flowsPlane.subjectsOf(goal, host.flowsPlane.executionsFor(goal)[0]!.rounds[0]!)
  assert.equal(subjects[0]?.checkout.branch, 'renamed')
})

test('a rename the desk cannot record is not made', LIMIT, async (t) => {
  const { repo, stateDir, host, card, seat, lane, branch } = await heldCard(t)
  // A folder where the record goes: it can be neither read nor written.
  await mkdir(join(stateDir, 'lanes', 'renames.json', 'in-the-way'), { recursive: true })
  await assert.rejects(host.call('git/renameBranch', { root: repo.dir, from: branch, to: 'renamed' }), /was not renamed/)
  assert.equal(await git(lane, 'symbolic-ref', '--short', 'HEAD'), branch)
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  assert.match(await host.teamPlane.commitWork(card.id, 'Answer', seat), /^Committed 1 file/)
  // A branch no Seat works on needs no record.
  await git(repo.dir, 'branch', 'loose')
  await host.call('git/renameBranch', { root: repo.dir, from: 'loose', to: 'free' })
  assert.notEqual(await git(repo.dir, 'branch', '--list', 'free'), '')
})

test('a name that is taken refuses the rename, and nothing of the record moves', LIMIT, async (t) => {
  const { repo, host, card, seat, lane, branch, board } = await heldCard(t)
  await git(repo.dir, 'branch', 'taken')
  await assert.rejects(host.call('git/renameBranch', { root: repo.dir, from: branch, to: 'taken' }), /Could not rename/)
  assert.equal((await board()).members[0]?.checkout.branch, branch)
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  assert.match(await host.teamPlane.commitWork(card.id, 'Answer', seat), /^Committed 1 file/)
})

for (const done of [true, false]) {
  test(`a desk that stopped ${done ? 'after' : 'before'} Git renamed the branch ${done ? 'finishes' : 'forgets'} the rename when it starts`, LIMIT, async (t) => {
    const { repo, stateDir, host, open, close, card, seat, lane, branch, board } = await heldCard(t)
    await close(host)
    const project = await realpath(repo.dir)
    await writeFile(join(stateDir, 'lanes', 'renames.json'), JSON.stringify({
      version: 1, renames: [], asked: [{ id: 'one', root: project, from: branch, to: 'renamed', folders: [project, repo.dir, lane] }],
    }))
    if (done) await git(repo.dir, 'branch', '-m', branch, 'renamed')
    const again = await open()
    const name = done ? 'renamed' : branch
    assert.equal((await board(again)).members[0]?.checkout.branch, name)
    await writeFile(join(lane, 'answer.md'), '# Answer\n')
    assert.match(await again.teamPlane.commitWork(card.id, 'Answer', seat), /^Committed 1 file/)
    assert.equal(await git(repo.dir, 'log', '-1', '--format=%s', name), 'Answer')
  })
}

test('the branch of a Team in the project’s own folder is renamed with what its Run and card recorded', LIMIT, async (t) => {
  const { repo, host, goal, card, seat, branch } = await heldCard(t, false)
  await writeFile(join(repo.dir, 'answer.md'), '# Answer\n')
  await host.call('git/renameBranch', { root: repo.dir, from: branch, to: 'trunk' })
  assert.match(await host.teamPlane.commitWork(card.id, 'Answer', seat), /^Committed 1 file/)
  assert.match(await host.teamPlane.complete(card.id, {}, seat), /^Completed #1/)
  await host.call('git/renameBranch', { root: repo.dir, from: 'trunk', to: 'stem' })
  const subjects = await host.flowsPlane.subjectsOf(goal, host.flowsPlane.executionsFor(goal)[0]!.rounds[0]!)
  assert.equal(subjects[0]?.checkout.branch, 'stem')
})

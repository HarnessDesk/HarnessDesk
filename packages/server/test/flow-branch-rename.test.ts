import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { EvidenceStore } from '../src/evidence/store.js'
import { withGitMutation } from '../src/git-mutation.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { git, LIMIT, openDesk, settled } from './fixtures/held-card.js'

/*
 * A Team's record keeps the branch it was made on, and its commits are held to that name. So the desk's own Git screen
 * does not rename a branch that a Team which is not wrapped has on record, and renames every other branch.
 */

const IN_USE = (team: string): RegExp => new RegExp(`^Error: “${team}” works on this branch\\. After you wrap the Team you can rename it, but its restored chats may then open in the main checkout\\.$`)

test('the branch of a Team is not renamed on the desk until the Team is wrapped, and its card goes on', LIMIT, async (t) => {
  const { repo, host, rename, team } = await openDesk(t)
  const { lane, branch, commit, finish, run, board, endTurn, wrap } = await team()
  await writeFile(join(lane, 'answer.md'), '# Answer\n')
  await assert.rejects(rename(branch, 'feature/answer'), IN_USE('Write it'))
  await assert.rejects(rename(branch, 'feature/answer', lane), IN_USE('Write it'), 'asked from the worktree itself')
  assert.equal(await git(lane, 'symbolic-ref', '--short', 'HEAD'), branch)
  assert.equal(await repo.git('branch', '--list', 'feature/answer'), '')

  assert.match(await commit('Answer'), /^Committed 1 file/)
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents.length === 2, 'the person is asked')
  assert.equal(run().state, 'running')
  await assert.rejects(rename(branch, 'feature/answer'), IN_USE('Write it'), 'finished work of a Team that is not wrapped')

  endTurn()
  await host().call('flow/execution/stop', { run: run().id, reason: 'Done.' })
  await assert.rejects(rename(branch, 'feature/answer'), IN_USE('Write it'), 'a stopped Team is not a wrapped one')
  await wrap()
  await rename(branch, 'feature/answer')
  assert.equal(await repo.git('log', '-1', '--format=%s', 'feature/answer'), 'Answer')
  assert.equal(await repo.git('branch', '--list', branch), '')
})

test('a branch of no Team, and another project’s branch of the same name, are renamed while a Team works', LIMIT, async (t) => {
  const { repo, host, rename, team } = await openDesk(t)
  const { branch } = await team()
  await repo.git('branch', 'loose')
  await rename('loose', 'tidy')
  assert.equal(await repo.git('branch', '--list', '--format=%(refname:short)', 'loose', 'tidy'), 'tidy')
  const other = await makeRepo('hd-other-project-')
  await other.git('branch', branch)
  await host().call('workspace/open', { path: other.dir })
  await rename(branch, 'renamed', other.dir)
  assert.equal(await other.git('branch', '--list', '--format=%(refname:short)', branch, 'renamed'), 'renamed')
})

test('a Team that starts on the branch after the rename was asked for stops it', LIMIT, async (t) => {
  const { repo, rename, team } = await openDesk(t)
  await repo.git('switch', '-q', '-c', 'work')
  let release!: () => void, held!: () => void
  const holding = new Promise<void>((resolve) => { held = resolve })
  // Another move of this checkout is under way: the rename is let in, and waits for it.
  const moving = withGitMutation(repo.dir, () => new Promise<void>((resolve) => { release = resolve; held() }))
  await holding
  const renaming = rename('work', 'feature/work').then(() => null, (error: unknown) => error)
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  try { await team('Start here', false) } finally { release() }
  await moving
  assert.match(String(await renaming), IN_USE('Start here'))
  assert.equal(await repo.git('symbolic-ref', '--short', 'HEAD'), 'work')
})

test('two Teams whose branches take each other’s names in a terminal are each still held to their own', LIMIT, async (t) => {
  const { repo, host, restart, rename, team } = await openDesk(t)
  const one = await team('First'), two = await team('Second')
  await assert.rejects(rename(one.branch, 'feature/x'), IN_USE('First'))
  await assert.rejects(rename(two.branch, 'feature/x'), IN_USE('Second'))
  await git(one.lane, 'branch', '-m', 'feature/x')
  await git(one.lane, 'branch', '-m', 'feature/old')
  await git(two.lane, 'branch', '-m', 'feature/x')
  await restart()
  await restart()
  // Its Seat comes back on its own a moment after the desk is up; asked for here, so that it is there.
  await host().call('session/resume', { runtime: runtimeId(two.seat.runtime), sessionId: sessionId(two.seat.sessionId) })
  await writeFile(join(two.lane, 'two.md'), 'two\n')
  const tip = await repo.git('rev-parse', 'feature/old')
  for (const branch of ['feature/x', 'feature/old']) {
    await git(two.lane, 'switch', '-q', '--ignore-other-worktrees', branch)
    assert.ok((await host().teamPlane.commitWork(1, 'Two', two.seat)).includes(`it is on ${branch}, not ${two.branch}`))
  }
  assert.equal(await repo.git('rev-parse', 'feature/old'), tip, 'the first Team’s branch did not move')
})

test('a later branch of the recorded name does not take the record with it', LIMIT, async (t) => {
  const { repo, rename, team } = await openDesk(t)
  const { lane, branch, board, commit } = await team()
  await git(lane, 'branch', '-m', 'mine')
  await repo.git('branch', branch)
  await assert.rejects(rename(branch, 'release'), IN_USE('Write it'))
  await repo.git('branch', '-m', branch, 'release')
  assert.equal((await board()).members[0]?.checkout.branch, branch)
  await writeFile(join(lane, 'a.md'), 'a\n')
  await git(lane, 'switch', '-q', 'release')
  assert.ok((await commit('On release')).includes(`it is on release, not ${branch}`))
})

test('the branch a card finished on is not renamed either, until the Team is wrapped', LIMIT, async (t) => {
  const { repo, host, rename, team } = await openDesk(t)
  const { board, commit, finish, run, endTurn, wrap } = await team('Write it here', false)
  await repo.git('switch', '-q', '-c', 'feature')
  await writeFile(join(repo.dir, 'answer.md'), '# Answer\n')
  assert.match(await commit('Answer'), /^Committed 1 file/)
  assert.match(await finish(), /^Completed #1/)
  await settled(async () => (await board()).board.intents[0]?.untilBranch === 'feature', 'the card says where it finished')
  assert.notEqual((await board()).members[0]?.checkout.branch, 'feature', 'its Seat’s record names another')
  await assert.rejects(rename('feature', 'better'), IN_USE('Write it here'))
  assert.equal(await repo.git('symbolic-ref', '--short', 'HEAD'), 'feature')
  endTurn()
  await host().call('flow/execution/stop', { run: run().id, reason: 'Done.' })
  await wrap()
  await rename('feature', 'better')
  assert.equal(await repo.git('symbolic-ref', '--short', 'HEAD'), 'better')
})

test('a desk that could not read its Seats names the file and renames nothing', LIMIT, async (t) => {
  const { repo, stateDir, restart, rename, team } = await openDesk(t)
  await team()
  await repo.git('branch', 'loose')
  const read = EvidenceStore.prototype.read
  const away = t.mock.method(EvidenceStore.prototype, 'read', function (this: EvidenceStore, ...args: Parameters<typeof read>) {
    return args[1] === 'seats' ? Promise.reject(new Error('the disk is away')) : read.apply(this, args)
  })
  await restart()
  away.mock.restore()
  const said = String(await rename('loose', 'tidy').then(() => null, (error: unknown) => error))
  assert.match(said, /^Error: loose was not renamed: HarnessDesk could not read /)
  assert.ok(said.includes(join(stateDir, 'evidence')) && said.includes('seats.ndjson'), said)
  assert.doesNotMatch(said, /restart/i)
  assert.equal(await repo.git('branch', '--list', '--format=%(refname:short)', 'loose', 'tidy'), 'loose')
})

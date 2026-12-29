import assert from 'node:assert/strict'
import { access, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import type { FlowExecution, Intent, Lane } from '@harnessdesk/protocol'

import { clearLanes, lookAtLanes, mergedInto, type LeftoversPort } from '../src/goals/leftovers.js'
import { removalsSettled } from '../src/worktree-removal.js'
import { create, deleteSessionBranch, remove } from '../src/worktree.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { tempDir } from './scratch.js'

/* Which branch of a lane may go, one reason to stay at a time, on real repositories and real worktrees. */

const TIMED = { timeout: 60_000 } as const
const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

const team = async () => {
  const repo = await makeRepo('hd-lane-leftovers-')
  const stateDir = await realpath(tempDir('hd-lane-leftovers-state-'))
  const port: LeftoversPort = { stateDir, keepsWorktrees: () => false,
    dropBranch: (root, branch, into) => deleteSessionBranch(root, branch, { stateDir, into, keepsCommits: true, isSession: name => name === branch.name }) }
  return {
    repo, port,
    lane: async (id: string, commit?: string): Promise<Lane> => {
      const tree = await create(repo.dir, { name: `lane-${id}`, stateDir })
      if (commit) {
        await writeFile(join(tree.path, `${id}.txt`), `${commit}\n`)
        await repo.git('-C', tree.path, 'add', '.')
        await repo.git('-C', tree.path, 'commit', '-q', '-m', commit)
      }
      return { id, goal: 'g1', seat: null, cwd: tree.path, branch: tree.branch!, ports: { start: 30000, end: 30019 }, browserProfile: null, state: 'retained', createdAt: 1 }
    },
    /** As archiving a member does. */
    archive: async (...lanes: Lane[]) => { for (const lane of lanes) await remove(lane.cwd, { stateDir, onlyOutput: true, keepDetached: true }) },
    exists: (branch: string) => repo.git('show-ref', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true, () => false),
    look: (...lanes: Lane[]) => lookAtLanes(repo.dir, lanes, ['main'], port),
    clear: (lanes: readonly Lane[], look: Awaited<ReturnType<typeof lookAtLanes>>, using = port) =>
      clearLanes(repo.dir, lanes, { into: ['main'], branches: look.branches }, using),
  }
}

test('merged lanes go, the main checkout being on another branch, and so does the empty folder', TIMED, async () => {
  const x = await team()
  const lanes = [await x.lane('a', 'Written'), await x.lane('b')]
  await x.repo.git('merge', '-q', '--no-ff', '-m', 'Merged', lanes[0]!.branch)
  await x.repo.git('checkout', '-q', '-b', 'elsewhere', 'HEAD~1')
  const look = await x.look(...lanes)
  assert.deepEqual(look.kept, [])
  assert.deepEqual(look.branches.map(one => [one.name, one.into]), lanes.map(one => [one.branch, 'main']))
  await x.archive(...lanes)
  assert.deepEqual(await x.clear(lanes, look), [])
  assert.deepEqual(await Promise.all(lanes.map(one => x.exists(one.branch))), [false, false])
  await removalsSettled()
  for (let left = 50; left && await exists(dirname(lanes[0]!.cwd)); left--) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(await exists(dirname(lanes[0]!.cwd)), false)
  assert.deepEqual(await x.clear(lanes, look), [], 'asked again after a stop, there is nothing left to do or to say')
})

test('a branch with a commit of its own stays, and so does every branch when no merge is known', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a', 'Never merged')
  const look = await x.look(lane)
  assert.deepEqual(look, { kept: [{ what: 'branch', names: [lane.branch], why: 'commits that were not merged' }], branches: [] })
  assert.deepEqual((await lookAtLanes(x.repo.dir, [lane], [], x.port)).kept.map(one => one.why), ['no merge of this Team’s change is on record'])
  assert.deepEqual((await lookAtLanes(x.repo.dir, [lane], ['gone'], x.port)).kept.map(one => one.why), ['Git could not be read'], 'the branch it went into is gone')
  await x.archive(lane)
  assert.deepEqual(await x.clear([lane], look), look.kept)
  assert.equal(await x.exists(lane.branch), true)
})

test('a branch that moved after it was looked at stays, even where the new commit is merged too', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  const look = await x.look(lane)
  assert.equal(look.branches.length, 1)
  await x.archive(lane)
  await x.repo.git('commit', '-q', '--allow-empty', '-m', 'Later')
  await x.repo.git('branch', '-f', lane.branch, 'main')
  assert.deepEqual(await x.clear([lane], look), [{ what: 'branch', names: [lane.branch], why: 'it could not be deleted safely' }])
  assert.equal(await x.exists(lane.branch), true)
})

test('a branch that is checked out stays, in its own worktree or in another', TIMED, async () => {
  const x = await team()
  const own = await x.lane('a'), other = await x.lane('b')
  const look = await x.look(own, other)
  assert.equal(look.branches.length, 2)
  // One worktree was not archived; the other branch the person has checked out elsewhere since.
  await x.archive(other)
  await x.repo.git('worktree', 'add', '-q', join(tempDir('hd-lane-elsewhere-'), 'tree'), other.branch)
  assert.deepEqual(await x.clear([own, other], look), [
    { what: 'worktree', names: [own.cwd], why: 'still in use' },
    { what: 'branch', names: [own.branch, other.branch], why: 'still checked out' },
  ])
})

test('a branch a person renamed or made in a lane is theirs, merged or not', TIMED, async () => {
  const x = await team()
  const renamed = await x.lane('a'), switched = await x.lane('b')
  await x.repo.git('branch', '-m', renamed.branch, 'harnessdesk/my-name')
  await x.repo.git('-C', switched.cwd, 'checkout', '-q', '-b', 'mine')
  const look = await x.look(renamed, switched)
  assert.deepEqual(look.kept, [{ what: 'branch', names: ['harnessdesk/my-name', 'mine'], why: 'renamed, or made by somebody else' }])
  assert.deepEqual(look.branches.map(one => one.name), [switched.branch], 'the one the desk cut is still the desk’s')
  await x.archive(renamed, switched)
  await x.clear([renamed, switched], look)
  assert.deepEqual([await x.exists('harnessdesk/my-name'), await x.exists('mine'), await x.exists(switched.branch)], [true, true, false])
  // The desk may follow the new name on its own record: that makes it no less the person's.
  assert.deepEqual(await x.look({ ...renamed, branch: 'harnessdesk/my-name' }),
    { kept: [{ what: 'branch', names: ['harnessdesk/my-name'], why: 'renamed, or made by somebody else' }], branches: [] })
})

test('a branch whose history alone still has a commit stays', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a', 'First words')
  await x.repo.git('-C', lane.cwd, 'commit', '-q', '--amend', '-m', 'Better words')
  await x.repo.git('merge', '-q', lane.branch)
  assert.deepEqual(await x.look(lane), { kept: [{ what: 'branch', names: [lane.branch], why: 'earlier versions of commits are nowhere else' }], branches: [] })
})

test('a remote branch of the same name is not touched', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  const remote = join(tempDir('hd-lane-remote-'), 'remote.git')
  await x.repo.git('clone', '-q', '--bare', x.repo.dir, remote)
  await x.repo.git('remote', 'add', 'origin', remote)
  await x.repo.git('fetch', '-q', 'origin')
  await x.repo.git('branch', '-q', '--set-upstream-to', `origin/${lane.branch}`, lane.branch)
  const look = await x.look(lane)
  await x.archive(lane)
  assert.deepEqual(await x.clear([lane], look), [])
  assert.equal(await x.exists(lane.branch), false)
  const tip = look.branches[0]!.tip
  assert.equal(await x.repo.git('-C', remote, 'rev-parse', `refs/heads/${lane.branch}`), tip)
  assert.equal(await x.repo.git('rev-parse', `refs/remotes/origin/${lane.branch}`), tip)
})

test('Git that cannot be read, or a deletion that fails, leaves everything and throws nothing', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  const look = await x.look(lane)
  await x.archive(lane)
  const refusing = { ...x.port, dropBranch: () => Promise.reject(new Error('EIO')) }
  assert.deepEqual(await x.clear([lane], look, refusing), [{ what: 'branch', names: [lane.branch], why: 'it could not be deleted safely' }])
  assert.equal(await x.exists(lane.branch), true)
  assert.deepEqual(await x.clear([lane], look), [], 'and the next try lets it go')
  const unread = [{ what: 'branch', names: [lane.branch], why: 'Git could not be read' }]
  await rm(join(x.repo.dir, '.git'), { recursive: true })
  assert.deepEqual((await x.look(lane)).kept, unread)
  assert.deepEqual(await x.clear([lane], look), unread)
})

test('a folder made again where a lane was goes only while it is empty', TIMED, async () => {
  const x = await team()
  const empty = await x.lane('a'), used = await x.lane('b')
  const look = await x.look(empty, used)
  await x.archive(empty, used)
  for (const lane of [empty, used]) await mkdir(lane.cwd)
  await writeFile(join(used.cwd, 'server.log'), 'a line\n')
  assert.deepEqual(await x.clear([empty, used], look), [{ what: 'worktree', names: [used.cwd], why: 'something was put there after its worktree went' }])
  await removalsSettled()
  assert.deepEqual([await exists(empty.cwd), await exists(join(used.cwd, 'server.log'))], [false, true])
})

test('the setting that keeps worktrees keeps their branches', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  assert.deepEqual(await lookAtLanes(x.repo.dir, [lane], ['main'], { ...x.port, keepsWorktrees: () => true }), { kept: [
    { what: 'worktree', names: [lane.cwd], why: 'Archive is set to keep worktrees' },
    { what: 'branch', names: [lane.branch], why: 'still checked out' },
  ], branches: [] })
})

test('the branch a change went into is the recorded one, or the one its Run began on once the work is there', TIMED, async () => {
  const x = await team()
  const at = await x.repo.git('rev-parse', 'main')
  const lanes = [await x.lane('a', 'Written'), await x.lane('b')]
  const run = { id: 'run-1', startedOn: { branch: 'main', at } } as FlowExecution
  assert.deepEqual(await mergedInto(x.repo.dir, lanes, [run], []), [], 'nothing of the Team’s is on main yet, though a branch without a commit is')
  const receipt = { version: 1, run: 'run-1', card: 1, revision: at, commit: at, branch: 'release', at: 1 }
  const answered = [{ state: 'done', outcome: 'merged', handoff: JSON.stringify({ comparisonMerge: receipt }) }] as Intent[]
  assert.deepEqual(await mergedInto(x.repo.dir, lanes, [run], answered), ['release'])
  await x.repo.git('merge', '-q', lanes[0]!.branch)
  assert.deepEqual(await mergedInto(x.repo.dir, lanes, [run], []), ['main'], 'merged by hand')
  assert.deepEqual(await mergedInto(x.repo.dir, lanes, [], []), [])
})

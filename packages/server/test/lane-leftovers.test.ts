import { beforeDeletion, gitStarts } from './fixtures/git-starts.js'

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { access, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import type { FlowExecution, GoalKept, Intent, Lane } from '@harnessdesk/protocol'

import { dropBranch } from '../src/branch-removal.js'
import { clearLanes, lookAtLanes, mergedInto, readRepository, type LeftoversPort } from '../src/goals/leftovers.js'
import { SessionWorktrees } from '../src/session-worktrees.js'
import { removalsSettled } from '../src/worktree-removal.js'
import { create, remove } from '../src/worktree.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { tempDir } from './scratch.js'

/* Which branch of a lane may go, one reason to stay at a time, on real repositories and real worktrees. */

const TIMED = { timeout: 60_000 } as const
const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

const team = async () => {
  const repo = await makeRepo('hd-lane-leftovers-')
  const stateDir = await realpath(tempDir('hd-lane-leftovers-state-'))
  // The desk's own deletion, for a desk that has no conversations.
  const index = { storageWorktrees: () => [], forgetWorktreeBranch: () => {} } as unknown as ConstructorParameters<typeof SessionWorktrees>[0]
  const desk = new SessionWorktrees(index, stateDir, () => [])
  const port: LeftoversPort = { stateDir, keepsWorktrees: () => false, dropBranches: (...asked) => desk.dropLaneBranches(...asked) }
  return {
    repo, port,
    /** Git, where nothing can be waited for. */
    now: (...args: string[]): string => execFileSync('git', ['-C', repo.dir, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(),
    /** The branches and tags that have a commit. */
    has: async (commit: string): Promise<string[]> => (await repo.git('for-each-ref', `--contains=${commit}`, '--format=%(refname:short)')).split('\n').filter(Boolean),
    lane: async (id: string, commit?: string): Promise<Lane> => {
      const tree = await create(repo.dir, { name: `lane-${id}`, stateDir })
      if (commit) {
        await writeFile(join(tree.path, `${id}.txt`), `${commit}\n`)
        await repo.git('-C', tree.path, 'add', '.')
        await repo.git('-C', tree.path, 'commit', '-q', '-m', commit)
      }
      return { id, goal: 'g1', seat: `seat-${id}`, cwd: tree.path, branch: tree.branch!, ports: { start: 30000, end: 30019 }, browserProfile: null, state: 'retained', createdAt: 1 }
    },
    /** As archiving a member does. */
    archive: async (...lanes: Lane[]) => { for (const lane of lanes) await remove(lane.cwd, { stateDir, onlyOutput: true, keepDetached: true }).catch(() => { /* One it may not take stays, as in the archive. */ }) },
    exists: (branch: string) => repo.git('show-ref', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true, () => false),
    into: async (...rest: [readonly Lane[], readonly FlowExecution[], readonly Intent[]]) => mergedInto(await readRepository(repo.dir, stateDir), ...rest),
    look: (...lanes: Lane[]) => lookAtLanes(repo.dir, lanes, ['main'], port),
    clear: (lanes: readonly Lane[], look: Awaited<ReturnType<typeof lookAtLanes>>, using = port) =>
      clearLanes(repo.dir, lanes, { into: ['main'], branches: look.branches, others: look.others }, using),
  }
}

/** The rows as the person reads them: what stays, and why. */
const said = (kept: readonly GoalKept[]): string[] => kept.map(({ what, names, why }) => `${names.length} ${what}: ${why}`)
const named = (kept: readonly GoalKept[]): string[] => kept.flatMap(({ names }) => names)

test('merged lanes go, the main checkout being on another branch, and so does the empty folder', TIMED, async () => {
  const x = await team()
  const lanes = [await x.lane('a', 'Written'), await x.lane('b')]
  await x.repo.git('merge', '-q', '--no-ff', '-m', 'Merged', lanes[0]!.branch)
  await x.repo.git('checkout', '-q', '-b', 'elsewhere', 'HEAD~1')
  const look = await x.look(...lanes)
  assert.deepEqual(look.kept, [])
  assert.deepEqual(look.branches.map(one => one.name), lanes.map(one => one.branch))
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
  assert.deepEqual([said(look.kept), named(look.kept), look.branches], [['1 branch: commits that were not merged'], [lane.branch], []])
  assert.deepEqual(said((await lookAtLanes(x.repo.dir, [lane], [], x.port)).kept), ['1 branch: no merge of this Team’s change is on record'])
  assert.deepEqual(said((await lookAtLanes(x.repo.dir, [lane], ['gone'], x.port)).kept), ['1 branch: the branch it was merged into is gone'])
  await x.archive(lane)
  assert.deepEqual(await x.clear([lane], look), look.kept, 'the receipt says what the review said')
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
  assert.deepEqual(said(await x.clear([lane], look)), ['1 branch: it changed after the review'])
  assert.equal(await x.exists(lane.branch), true)
})

/* What a deletion was decided on, changed after the look and right before the deletion. */

/** Merged lanes that were looked at and archived: what is left is to clear them. */
const ready = async (...ids: string[]) => {
  const x = await team(), lanes: Lane[] = []
  for (const id of ids) lanes.push(await x.lane(id, `Work ${id}`))
  for (const lane of lanes) await x.repo.git('merge', '-q', '--no-ff', '-m', 'Merged', lane.branch)
  const look = await x.look(...lanes)
  assert.equal(look.branches.length, lanes.length)
  await x.archive(...lanes)
  return { ...x, look, branch: lanes[0]!.branch, tip: look.branches[0]!.tip, branches: lanes.map(lane => lane.branch),
    clearing: () => x.clear(lanes, look), left: () => Promise.all(lanes.map(lane => x.exists(lane.branch))) }
}

test('a Reset of the branch they were merged into, right before the first goes, keeps every lane', TIMED, async () => {
  const x = await ready('a', 'b', 'c')
  beforeDeletion(() => { x.now('reset', '-q', '--hard', 'HEAD~3') })
  const kept = await x.clearing()
  assert.deepEqual(await x.left(), [true, true, true])
  assert.deepEqual([said(kept), named(kept)], [['3 branch: commits that were not merged'], x.branches])
  for (const { name, tip } of x.look.branches) assert.deepEqual(await x.has(tip), [name])
})

test('the branch it was merged into, deleted right before a lane goes, keeps the lane', TIMED, async () => {
  const x = await ready('a')
  await x.repo.git('checkout', '-q', '-b', 'elsewhere', 'HEAD~1')
  beforeDeletion(() => { x.now('branch', '-D', 'main') })
  const kept = await x.clearing()
  assert.deepEqual(await x.has(x.tip), [x.branch])
  assert.deepEqual(said(kept), ['1 branch: the branch it was merged into is gone'])
})

test('a commit made on a lane and taken back, right before it goes, keeps the lane', TIMED, async () => {
  const x = await ready('a'), ref = `refs/heads/${x.branch}`
  beforeDeletion(() => {
    x.now('update-ref', '--create-reflog', ref, x.now('commit-tree', `${x.tip}^{tree}`, '-p', x.tip, '-m', 'Only in its history'))
    x.now('update-ref', ref, x.tip)
  })
  const kept = await x.clearing()
  assert.deepEqual(await x.left(), [true])
  assert.deepEqual(said(kept), ['1 branch: earlier versions of commits are nowhere else'])
})

test('a lane whose earlier version another branch has goes only while that branch has it', TIMED, async () => {
  const x = await team()
  const lanes = [await x.lane('a', 'First words'), await x.lane('b', 'Other first words')] as const
  for (const lane of lanes) {
    await x.repo.git('branch', `before-${lane.id}`, lane.branch)
    await x.repo.git('-C', lane.cwd, 'commit', '-q', '--amend', '-m', 'Better words')
    await x.repo.git('merge', '-q', '--no-ff', '-m', 'Merged', lane.branch)
  }
  const look = await x.look(...lanes)
  assert.equal(look.branches.length, 2)
  await x.archive(...lanes)
  beforeDeletion(() => { x.now('branch', '-D', 'before-a') })
  const kept = await x.clear(lanes, look)
  assert.deepEqual(await Promise.all(lanes.map(lane => x.exists(lane.branch))), [true, false])
  assert.deepEqual([said(kept), named(kept)], [['1 branch: earlier versions of commits are nowhere else'], [lanes[0].branch]])
})

test('of two Teams, each merged into a lane of the other, one lane stays', TIMED, async () => {
  const x = await team()
  const a = await x.lane('a', 'Work'), b = await x.lane('b')
  await x.repo.git('-C', b.cwd, 'merge', '-q', a.branch)
  const looks = [await lookAtLanes(x.repo.dir, [a], [b.branch], x.port), await lookAtLanes(x.repo.dir, [b], [a.branch], x.port)]
  assert.deepEqual(looks.map(look => look.branches.length), [1, 1])
  await x.archive(a, b)
  const kept = (await Promise.all([a, b].map((lane, at) => clearLanes(x.repo.dir, [lane], looks[at]!, x.port)))).flat()
  assert.equal((await x.has(looks[0]!.branches[0]!.tip)).length, 1, 'the work is still on a branch')
  assert.deepEqual(said(kept), ['1 branch: the branch it was merged into is gone'])
  assert.deepEqual(await x.has(looks[0]!.branches[0]!.tip), named(kept))
})

/* The row of a lane that changed there says what is true of it now, and what to do about that. */
type Ready = Awaited<ReturnType<typeof ready>>
const inGap = (x: Ready): string => join(tempDir('hd-lane-gap-'), 'tree')
const changes: readonly (readonly [string, (x: Ready) => void, string, string | undefined])[] = [
  ['has new work', x => { x.now('update-ref', `refs/heads/${x.branch}`, x.now('commit-tree', `${x.tip}^{tree}`, '-p', x.tip, '-m', 'Later')) },
    'commits that were not merged', 'Merge the work, or delete it in History › Worktrees.'],
  ['was moved to a merged commit', x => { x.now('update-ref', `refs/heads/${x.branch}`, 'main') },
    'it changed after the review', 'Delete the branch in History › Worktrees when you do not need it.'],
  ['is checked out', x => { x.now('worktree', 'add', '-q', inGap(x), x.branch) }, 'checked out in another folder', undefined],
  ['is being rebased', x => {
    const tree = inGap(x)
    x.now('worktree', 'add', '-q', tree, x.branch)
    x.now('-C', tree, '-c', 'sequence.editor=sed -i.bak 1s/pick/edit/', 'rebase', '-q', '-i', 'HEAD~1')
  }, 'in the middle of a rebase', 'Finish or abort the rebase there.'],
]
for (const [what, change, why, todo] of changes) test(`a lane that ${what} right before it would go stays, and its row says so`, TIMED, async () => {
  const x = await ready('a')
  beforeDeletion(() => { change(x) })
  const kept = await x.clearing()
  assert.deepEqual([await x.left(), named(kept)], [[true], [x.branch]])
  assert.deepEqual([kept[0]!.why, kept[0]!.todo], [why, todo])
})

test('when the branch they were merged into only went on, one more look is enough, and they go', TIMED, async () => {
  const x = await ready('a', 'b', 'c', 'd')
  beforeDeletion(() => { x.now('commit', '-q', '--allow-empty', '-m', 'The next change') })
  const { value, starts } = await gitStarts(x.clearing)
  assert.deepEqual([value, await x.left()], [[], [false, false, false, false]])
  assert.equal(starts.filter(one => one.startsWith('update-ref')).length, 5, 'the first was refused once')
  assert.equal(starts.filter(one => one.startsWith('worktree list')).length, 2, 'and all were looked at together again')
})

test('one that is refused twice stays and is named', TIMED, async () => {
  const x = await ready('a')
  const goOn = (): void => { x.now('commit', '-q', '--allow-empty', '-m', 'Another change') }
  beforeDeletion(() => { goOn(); beforeDeletion(goOn) })
  assert.deepEqual(said(await x.clearing()), ['1 branch: it could not be deleted safely'])
  assert.deepEqual(await x.left(), [true])
  assert.deepEqual(await x.clearing(), [], 'and the next try lets it go')
})

test('a branch that is checked out stays: with its own worktree in one row, in another folder by itself', TIMED, async () => {
  const x = await team()
  const own = await x.lane('a'), other = await x.lane('b')
  const look = await x.look(own, other)
  assert.equal(look.branches.length, 2)
  // One worktree was not archived; the other branch the person has checked out elsewhere since.
  await x.archive(other)
  await x.repo.git('worktree', 'add', '-q', join(tempDir('hd-lane-elsewhere-'), 'tree'), other.branch)
  const kept = await x.clear([own, other], look)
  assert.deepEqual(said(kept), ['1 worktree: it could not be removed', '1 branch: checked out in another folder'])
  assert.deepEqual(named(kept), [own.cwd, other.branch])
  assert.deepEqual([await x.exists(own.branch), await x.exists(other.branch)], [true, true])
})

/* `git branch -d` refuses these, and `git worktree list` calls such a worktree detached. */
for (const doing of ['rebase', 'bisect'] as const) test(`a branch in the middle of a ${doing} stays, wherever that is`, TIMED, async () => {
  const x = await team()
  const lanes = [await x.lane('main', 'One'), await x.lane('own', 'One'), await x.lane('unknown', 'One')]
  for (const lane of lanes) {
    await x.repo.git('-C', lane.cwd, 'commit', '-q', '--allow-empty', '-m', 'Two')
    await x.repo.git('merge', '-q', '--no-ff', '-m', 'Merged', lane.branch)
  }
  const [inMain, own, unknown] = lanes as [Lane, Lane, Lane]
  const begin = async (folder: string): Promise<void> => {
    if (doing === 'bisect') await x.repo.git('-C', folder, 'bisect', 'start', 'HEAD', 'HEAD~2')
    else await x.repo.git('-C', folder, '-c', 'sequence.editor=sed -i.bak 1s/pick/edit/', 'rebase', '-q', '-i', 'HEAD~1')
  }
  const ready = await x.look(inMain, unknown)
  assert.equal(ready.branches.length, 2)
  await begin(own.cwd)
  const inOwn = await x.look(own)
  assert.deepEqual([said(inOwn.kept), inOwn.branches], [[`1 worktree: in the middle of a ${doing}`], []])
  await x.archive(...lanes)
  assert.deepEqual(said(await x.clear([own], inOwn)), said(inOwn.kept))
  const elsewhere = join(tempDir('hd-lane-foreign-'), 'tree')
  await x.repo.git('worktree', 'add', '-q', elsewhere, unknown.branch)
  await x.repo.git('checkout', '-q', inMain.branch)
  for (const folder of [elsewhere, x.repo.dir]) await begin(folder)
  assert.deepEqual(said(await x.clear([inMain, unknown], ready)), [`2 branch: in the middle of a ${doing}`])
  assert.deepEqual(await Promise.all(lanes.map(lane => x.exists(lane.branch))), [true, true, true])
  // Begun after the look, the deletion itself refuses.
  for (const { name, tip } of ready.branches) await assert.rejects(dropBranch(x.repo.dir, join(x.repo.dir, '.git'), { name, tip, on: [], history: null }, []), new RegExp(`in the middle of a ${doing}`))
  await x.repo.git('-C', elsewhere, doing, doing === 'bisect' ? 'reset' : '--abort')
  assert.equal(await x.repo.git('-C', elsewhere, 'branch', '--show-current'), unknown.branch, 'and the person can end it')
})

test('an alias stays, and so does the branch it stands for', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  const look = await x.look(lane)
  await x.archive(lane)
  await x.repo.git('branch', 'theirs', 'main')
  await x.repo.git('symbolic-ref', `refs/heads/${lane.branch}`, 'refs/heads/theirs')
  assert.deepEqual(said((await x.look(lane)).kept), ['1 branch: another name for a different branch'])
  assert.deepEqual(said(await x.clear([lane], look)), ['1 branch: another name for a different branch'])
  await assert.rejects(dropBranch(x.repo.dir, join(x.repo.dir, '.git'), { ...look.branches[0]!, on: [], history: null }, []), /another name for a branch/)
  assert.deepEqual([await x.exists(lane.branch), await x.exists('theirs')], [true, true])
})

test('a branch a person renamed or made in a lane is theirs, and the receipt still names it once the worktree is gone', TIMED, async () => {
  const x = await team()
  const renamed = await x.lane('a', 'Merged'), switched = await x.lane('b')
  await x.repo.git('merge', '-q', renamed.branch)
  await x.repo.git('branch', '-m', renamed.branch, 'harnessdesk/my-name')
  await x.repo.git('-C', switched.cwd, 'checkout', '-q', '-b', 'mine')
  await x.repo.git('-C', switched.cwd, 'commit', '-q', '--allow-empty', '-m', 'Not merged')
  const look = await x.look(renamed, switched)
  assert.deepEqual([said(look.kept), named(look.kept)], [['2 branch: renamed, or made by somebody else'], ['harnessdesk/my-name', 'mine']])
  assert.deepEqual(look.branches.map(one => one.name), [switched.branch], 'the one the desk cut is still the desk’s')
  await x.archive(renamed, switched)
  assert.deepEqual(await x.clear([renamed, switched], look), look.kept)
  assert.deepEqual([await x.exists('harnessdesk/my-name'), await x.exists('mine'), await x.exists(switched.branch)], [true, true, false])
})

test('a new name is found where the removal or the lane has it', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  await x.repo.git('branch', '-m', lane.branch, 'harnessdesk/my-name')
  await x.archive(lane)
  const look = { kept: [], into: ['main'], branches: [], others: [] }
  assert.deepEqual(await x.clear([lane], look), [], 'nothing knows the new name')
  const theirs = ['1 branch: renamed, or made by somebody else']
  assert.deepEqual(said(await x.clear([{ ...lane, branch: 'harnessdesk/my-name' }], look)), theirs)
  assert.deepEqual(said(await x.clear([lane], look, { ...x.port, branchLeft: cwd => cwd === lane.cwd ? 'harnessdesk/my-name' : null })), theirs)
})

test('a branch whose history alone still has a commit stays, and the others go', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a', 'First words'), other = await x.lane('b', 'Good words')
  await x.repo.git('-C', lane.cwd, 'commit', '-q', '--amend', '-m', 'Better words')
  for (const one of [lane, other]) await x.repo.git('merge', '-q', '--no-ff', '-m', 'Merged', one.branch)
  const look = await x.look(lane, other)
  assert.deepEqual([said(look.kept), named(look.kept)], [['1 branch: earlier versions of commits are nowhere else'], [lane.branch]])
  assert.deepEqual(look.branches.map(one => one.name), [other.branch])
})

test('a history that cannot be read is said to be that, before the press and after it', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  await rm(join(x.repo.dir, '.git', 'logs', 'refs', 'heads', lane.branch))
  const look = await x.look(lane)
  assert.deepEqual([said(look.kept), look.branches], [['1 branch: Git kept no history of it'], []])
  await x.repo.git('worktree', 'remove', lane.cwd)
  assert.deepEqual(await x.clear([lane], look), look.kept)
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
  await assert.rejects(x.repo.git('config', '--get', `branch.${lane.branch}.remote`), 'its settings go with it')
  const tip = look.branches[0]!.tip
  assert.equal(await x.repo.git('-C', remote, 'rev-parse', `refs/heads/${lane.branch}`), tip)
  assert.equal(await x.repo.git('rev-parse', `refs/remotes/origin/${lane.branch}`), tip)
})

test('Git that cannot be read, or a deletion that fails, leaves everything and throws nothing', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  const look = await x.look(lane)
  await x.archive(lane)
  const refusing: LeftoversPort = { ...x.port, dropBranches: () => Promise.reject(new Error('EIO')) }
  assert.deepEqual(said(await x.clear([lane], look, refusing)), ['1 branch: it could not be deleted safely'])
  assert.equal(await x.exists(lane.branch), true)
  assert.deepEqual(await x.clear([lane], look), [], 'and the next try lets it go')
  await rm(join(x.repo.dir, '.git'), { recursive: true })
  assert.deepEqual(said((await x.look(lane)).kept), ['1 branch: Git could not be read'])
  assert.deepEqual(said(await x.clear([lane], look)), ['1 branch: Git could not be read'])
})

test('a folder made again where a lane was goes only while it is empty', TIMED, async () => {
  const x = await team()
  const empty = await x.lane('a'), used = await x.lane('b')
  const look = await x.look(empty, used)
  await x.archive(empty, used)
  for (const lane of [empty, used]) await mkdir(lane.cwd)
  await writeFile(join(used.cwd, 'server.log'), 'a line\n')
  const kept = await x.clear([empty, used], look)
  assert.deepEqual([said(kept), named(kept)], [['1 worktree: something was put there after its worktree went'], [used.cwd]])
  await removalsSettled()
  assert.deepEqual([await exists(empty.cwd), await exists(join(used.cwd, 'server.log'))], [false, true])
})

test('a lane is one row, by the Seat it was, with what can be done about it', TIMED, async () => {
  const x = await team()
  const files = await x.lane('a'), first = await x.lane('b', 'Not merged'), second = await x.lane('c', 'Nor this')
  await writeFile(join(files.cwd, 'notes.txt'), 'only here\n')
  const look = await x.look(files, first, second)
  assert.deepEqual(look.kept, [
    { what: 'worktree', names: [files.cwd], seats: ['seat-a'], why: 'files that are nowhere else', todo: 'Commit or move the files, then remove the worktree in History › Worktrees.' },
    { what: 'branch', names: [first.branch, second.branch], seats: ['seat-b', 'seat-c'], why: 'commits that were not merged', todo: 'Merge the work, or delete it in History › Worktrees.' },
  ])
  assert.deepEqual(await lookAtLanes(x.repo.dir, [files], ['main'], { ...x.port, keepsWorktrees: () => true }), { into: ['main'], branches: [], others: [], kept: [
    { what: 'worktree', names: [files.cwd], seats: ['seat-a'], why: 'Archive is set to keep worktrees' },
  ] })
  await x.archive(files, first, second)
  assert.deepEqual(await x.clear([files, first, second], look), look.kept, 'and the receipt says the same')
})

test('a worktree somebody else uses is named before the press, as after it', TIMED, async () => {
  const x = await team()
  const chat = await x.lane('a'), busy = await x.lane('b')
  const port: LeftoversPort = { ...x.port, inUse: async (cwd, goal) => goal !== 'g1' ? null : cwd === chat.cwd ? 'conversation' : 'running' }
  const look = await lookAtLanes(x.repo.dir, [chat, busy], ['main'], port)
  assert.deepEqual(said(look.kept), ['1 worktree: another conversation uses it', '1 worktree: something still runs in it'])
  assert.deepEqual(look.branches, [])
  assert.deepEqual(await x.clear([chat, busy], look, port), look.kept)
})

test('a lane folder deleted by hand is no kept worktree', TIMED, async () => {
  const x = await team()
  const lane = await x.lane('a')
  await rm(lane.cwd, { recursive: true })
  const look = await x.look(lane)
  assert.deepEqual([said(look.kept), named(look.kept)], [['1 branch: its folder was deleted, and Git still lists it'], [lane.branch]])
  assert.deepEqual(await x.clear([lane], look), look.kept)
  await x.repo.git('worktree', 'prune')
  assert.deepEqual(await x.clear([lane], await x.look(lane)), [])
})

test('work that went on from the branch it was merged into is found where it is', TIMED, async () => {
  const x = await team()
  const at = await x.repo.git('rev-parse', 'main')
  const lane = await x.lane('a', 'Written')
  await x.repo.git('checkout', '-q', '-b', 'feature')
  await x.repo.git('merge', '-q', '--no-ff', '-m', 'Merged', lane.branch)
  const commit = await x.repo.git('rev-parse', 'HEAD')
  const answered = [{ state: 'done', outcome: 'merged', handoff: JSON.stringify({ comparisonMerge: { version: 1, run: 'run-1', card: 1, revision: at, commit, branch: 'feature', at: 1 } }) }] as Intent[]
  const runs = [{ id: 'run-1' }] as FlowExecution[]
  await x.repo.git('checkout', '-q', 'main')
  await x.repo.git('branch', '-m', 'feature', 'kept-by-somebody')
  assert.deepEqual(await x.into([lane], runs, answered), ['feature'], 'a branch nobody merged it into does not stand for it')
  assert.deepEqual(said((await lookAtLanes(x.repo.dir, [lane], ['feature'], x.port)).kept), ['1 branch: the branch it was merged into is gone'])
  await x.repo.git('merge', '-q', '--no-ff', '-m', 'On main', 'kept-by-somebody')
  const into = await x.into([lane], runs, answered)
  assert.deepEqual(into, ['main'])
  const look = await lookAtLanes(x.repo.dir, [lane], into, x.port)
  assert.deepEqual([look.kept, look.branches.map(one => one.name)], [[], [lane.branch]])
})

test('the branch a change went into is the recorded one, or the one its Run began on once the work is there', TIMED, async () => {
  const x = await team()
  const at = await x.repo.git('rev-parse', 'main')
  const lanes = [await x.lane('a', 'Written'), await x.lane('b')]
  const run = { id: 'run-1', startedOn: { branch: 'main', at } } as FlowExecution
  assert.deepEqual(await x.into(lanes, [run], []), [], 'nothing of the Team’s is on main yet, though a branch without a commit is')
  await x.repo.git('branch', 'release')
  const receipt = { version: 1, run: 'run-1', card: 1, revision: at, commit: at, branch: 'release', at: 1 }
  const answered = [{ state: 'done', outcome: 'merged', handoff: JSON.stringify({ comparisonMerge: receipt }) }] as Intent[]
  assert.deepEqual(await x.into(lanes, [run], answered), ['release'])
  await x.repo.git('merge', '-q', lanes[0]!.branch)
  assert.deepEqual(await x.into(lanes, [run], []), ['main'], 'merged by hand')
  assert.deepEqual(await x.into(lanes, [], []), [])
})

test('many lanes are looked at together: Git is started once more for each branch, to delete it', TIMED, async () => {
  const x = await team()
  const made = await x.lane('first'), home = dirname(made.cwd)
  const cost = async (count: number) => {
    // As the desk makes them, without its own checks of each.
    const lanes = Array.from({ length: count }, (_, at): Lane => ({ ...made, id: `${count}-${at}`, branch: `harnessdesk/lane-${count}-${at}`, cwd: join(home, `lane-${count}-${at}`) }))
    for (const lane of lanes) await x.repo.git('worktree', 'add', '-q', '-b', lane.branch, lane.cwd)
    const press = await gitStarts(() => lookAtLanes(x.repo.dir, lanes, ['main'], x.port, 'press'))
    assert.equal(press.value.branches.length, count)
    for (const lane of lanes) await x.repo.git('worktree', 'remove', lane.cwd)
    const clear = await gitStarts(() => x.clear(lanes, press.value))
    assert.deepEqual(clear.value, [])
    return { press: press.starts, clear: clear.starts }
  }
  const few = await cost(2), more = await cost(6)
  assert.deepEqual(more.press, few.press)
  assert.equal(more.clear.length - few.clear.length, 4, more.clear.join('\n'))
  assert.equal(more.clear.filter(one => one.startsWith('update-ref')).length, 6)
})

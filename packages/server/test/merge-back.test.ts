import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { mergeAbort } from '../src/git-actions.js'
import { trialMerge } from '../src/merge-back.js'
import { WorktreeDirtyError, Worktrees } from '../src/worktree.js'

/**
 * Merging a worktree back, against real repositories. The property that
 * matters most: a merge that would conflict never touches the main checkout —
 * the person may have their own edits open there — and lands in the worktree,
 * where it can be resolved or aborted.
 */

// The merges run as the person's own git, which needs an identity to commit.
for (const name of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[name] = 'Jane Doe'
for (const name of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[name] = 'dev@example.com'

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', ['-C', cwd, ...args])).stdout

const fixture = async (t: { after(fn: () => Promise<void>): void }) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'harnessdesk-merge-back-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  await run('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'shared.txt'), 'one\ntwo\nthree\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'init')
  const worktrees = new Worktrees(join(base, 'state'))
  const tree = await worktrees.create(repo, { name: 'retry the call' })
  return { repo, worktrees, tree: tree.path }
}

const commit = async (root: string, file: string, body: string, message: string): Promise<void> => {
  await writeFile(join(root, file), body)
  await git(root, 'add', '-A')
  await git(root, 'commit', '-q', '-m', message)
}

test('the state reads uncommitted work, and commits ahead of and behind the main checkout', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'retry.txt', 'retry\n', 'add retry')
  await commit(repo, 'other.txt', 'other\n', 'main moves')
  await writeFile(join(tree, 'notes.txt'), 'draft\n')

  const state = await worktrees.mergeState(tree)

  assert.equal(state.base, 'main')
  assert.equal(state.branch, 'harnessdesk/retry-the-call')
  assert.equal(state.ahead, 1)
  assert.equal(state.behind, 1)
  assert.deepEqual(state.uncommitted, ['notes.txt'])
  assert.equal(state.merging, false)
  assert.deepEqual(state.conflicts, [])
})

test('a clean merge lands in the main checkout', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'retry.txt', 'retry\n', 'add retry')
  await commit(repo, 'other.txt', 'other\n', 'main moves')

  const done = await worktrees.mergeBack(tree)

  assert.equal(done.kind, 'merged')
  if (done.kind !== 'merged') return
  assert.equal(done.base, 'main')
  assert.equal(done.root, repo)
  assert.equal(done.upToDate, false)
  assert.equal(done.commit, (await git(repo, 'rev-parse', 'HEAD')).trim())
  assert.equal(await readFile(join(repo, 'retry.txt'), 'utf8'), 'retry\n')
  assert.equal((await git(repo, 'log', '-1', '--format=%s')).trim(), "Merge branch 'harnessdesk/retry-the-call'")
  // The worktree stays: removing it is its own choice.
  assert.equal((await worktrees.mergeState(tree)).ahead, 0)
})

test('a merge back that landed is a success, with where the person’s own edits are beside it', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'shared.txt', 'one\ntwo\nretry\n', 'change the last line')
  await git(repo, 'config', 'merge.autoStash', 'true')
  await writeFile(join(repo, 'shared.txt'), 'one\ntwo\nmine\n')

  const done = await worktrees.mergeBack(tree)

  assert.equal(done.kind, 'merged')
  if (done.kind !== 'merged') return
  assert.equal(done.commit, (await git(repo, 'rev-parse', 'main')).trim())
  assert.equal(done.commit, (await git(tree, 'rev-parse', 'HEAD')).trim())
  assert.match(done.note ?? '', /conflicted on coming back.*stash@\{0\}.*apply that stash/)
  assert.equal(await git(repo, 'show', 'stash@{0}:shared.txt'), 'one\ntwo\nmine\n')
})

test('a merge that would conflict leaves the main checkout alone and stops in the worktree', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'shared.txt', 'one\nTWO from the branch\nthree\n', 'branch edits')
  await commit(repo, 'shared.txt', 'one\nTWO from main\nthree\n', 'main edits')
  // The person's own edit in the main checkout, which nothing may disturb.
  await writeFile(join(repo, 'mine.txt'), 'mine\n')
  const mainBefore = (await git(repo, 'rev-parse', 'HEAD')).trim()

  const stopped = await worktrees.mergeBack(tree)

  assert.equal(stopped.kind, 'conflicts')
  if (stopped.kind !== 'conflicts') return
  assert.deepEqual(stopped.conflicts, ['shared.txt'])
  assert.equal((await git(repo, 'rev-parse', 'HEAD')).trim(), mainBefore, 'main did not move')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'one\nTWO from main\nthree\n')
  assert.equal(await readFile(join(repo, 'mine.txt'), 'utf8'), 'mine\n')

  const state = await worktrees.mergeState(tree)
  assert.equal(state.merging, true)
  assert.deepEqual(state.conflicts, ['shared.txt'])
  await assert.rejects(worktrees.mergeBack(tree), /merge is underway in this worktree/)

  // Resolved and concluded there, the work merges back cleanly.
  await writeFile(join(tree, 'shared.txt'), 'one\nTWO from both\nthree\n')
  await git(tree, 'commit', '-q', '-am', 'resolve')
  const done = await worktrees.mergeBack(tree)
  assert.equal(done.kind, 'merged')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'one\nTWO from both\nthree\n')
})

test('aborting the merge in the worktree puts it back as it was', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'shared.txt', 'one\nbranch\nthree\n', 'branch edits')
  await commit(repo, 'shared.txt', 'one\nmain\nthree\n', 'main edits')
  const before = (await git(tree, 'rev-parse', 'HEAD')).trim()
  await worktrees.mergeBack(tree)
  const shown = await worktrees.mergeState(tree)
  assert.equal(shown.mergeHead, (await git(repo, 'rev-parse', 'main')).trim())

  await mergeAbort(tree, { mergeHead: shown.mergeHead!, branch: shown.branch! })

  assert.equal((await git(tree, 'rev-parse', 'HEAD')).trim(), before)
  assert.equal(await readFile(join(tree, 'shared.txt'), 'utf8'), 'one\nbranch\nthree\n')
  assert.equal((await worktrees.mergeState(tree)).merging, false)
  assert.equal((await worktrees.mergeState(tree)).mergeHead, null)
  await assert.rejects(mergeAbort(tree, { mergeHead: shown.mergeHead!, branch: shown.branch! }), /No merge is underway/)
})

test('aborting refuses a merge other than the one that was shown', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'shared.txt', 'one\nbranch\nthree\n', 'branch edits')
  await commit(repo, 'shared.txt', 'one\nmain\nthree\n', 'main edits')
  await worktrees.mergeBack(tree)
  const shown = await worktrees.mergeState(tree)
  // That merge is aborted elsewhere, main moves on, and a newer merge stops on conflicts.
  await git(tree, 'merge', '--abort')
  await commit(repo, 'shared.txt', 'one\nmain again\nthree\n', 'main edits again')
  await assert.rejects(git(tree, 'merge', 'main'))
  const newer = (await git(tree, 'rev-parse', 'MERGE_HEAD')).trim()

  await assert.rejects(mergeAbort(tree, { mergeHead: shown.mergeHead!, branch: shown.branch! }), /not the merge that was shown/)
  // The newer merge and its conflict are still there to resolve.
  assert.equal((await git(tree, 'rev-parse', 'MERGE_HEAD')).trim(), newer)
  await assert.rejects(mergeAbort(tree, { mergeHead: newer, branch: 'harnessdesk/elsewhere' }), /not the merge that was shown/)
  assert.equal((await git(tree, 'rev-parse', 'MERGE_HEAD')).trim(), newer)
})

test('aborting refuses a newer attempt at the same merge, the same commit into the same branch (#2558)', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'shared.txt', 'one\nbranch\nthree\n', 'branch edits')
  await commit(repo, 'shared.txt', 'one\nmain\nthree\n', 'main edits')
  await worktrees.mergeBack(tree)
  const shown = await worktrees.mergeState(tree)
  assert.equal(typeof shown.mergeAttempt, 'string')
  // Aborted elsewhere, then the very same commit merged into the very same branch again.
  await git(tree, 'merge', '--abort')
  await assert.rejects(git(tree, 'merge', shown.mergeHead!))
  const again = await worktrees.mergeState(tree)
  assert.equal(again.mergeHead, shown.mergeHead)
  assert.equal(again.branch, shown.branch)
  assert.notEqual(again.mergeAttempt, shown.mergeAttempt)
  // Some resolution work in the newer attempt, which a stale click must not throw away.
  await writeFile(join(tree, 'shared.txt'), 'one\nresolving\nthree\n')

  await assert.rejects(
    mergeAbort(tree, { mergeHead: shown.mergeHead!, branch: shown.branch!, attempt: shown.mergeAttempt! }),
    /not the merge that was shown/,
  )
  assert.equal((await git(tree, 'rev-parse', 'MERGE_HEAD')).trim(), shown.mergeHead)
  assert.equal(await readFile(join(tree, 'shared.txt'), 'utf8'), 'one\nresolving\nthree\n')
  // The attempt that is underway is still the one its own notice can abort.
  await mergeAbort(tree, { mergeHead: again.mergeHead!, branch: again.branch!, attempt: again.mergeAttempt! })
  assert.equal((await worktrees.mergeState(tree)).merging, false)
  assert.equal((await worktrees.mergeState(tree)).mergeAttempt, null)
})

test('merging back refuses uncommitted work, and says when there is nothing to merge', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  assert.deepEqual(await worktrees.mergeBack(tree), {
    kind: 'merged',
    base: 'main',
    commit: (await git(repo, 'rev-parse', 'HEAD')).trim(),
    root: repo,
    upToDate: true,
    summary: 'main already has everything on harnessdesk/retry-the-call.',
  })
  await writeFile(join(tree, 'notes.txt'), 'draft\n')
  await assert.rejects(worktrees.mergeBack(tree), (error: unknown) => error instanceof WorktreeDirtyError)
})

test('merging back refuses the main checkout and a detached one', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await assert.rejects(worktrees.mergeBack(repo), /is the main checkout/)
  await commit(tree, 'retry.txt', 'retry\n', 'add retry')
  await git(repo, 'checkout', '-q', '--detach')
  await assert.rejects(worktrees.mergeBack(tree), /is not on a branch, so there is nowhere to merge into/)
})

test('merging back refuses a main checkout that moved off the branch it was asked to merge into', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'retry.txt', 'retry\n', 'add retry')
  await git(repo, 'checkout', '-qb', 'release')

  await assert.rejects(worktrees.mergeBack(tree, 'main'), /on release now, not main/)
  // Neither branch took the work.
  const main = (await git(repo, 'rev-parse', 'main')).trim()
  assert.equal((await git(repo, 'rev-parse', 'release')).trim(), main)
  assert.equal((await git(repo, 'branch', '--contains', 'harnessdesk/retry-the-call')).includes('release'), false)
})

test('a conflicted file with a space in its name is named as it is', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(tree, 'my notes.txt', 'branch\n', 'branch notes')
  await commit(repo, 'my notes.txt', 'main\n', 'main notes')

  const stopped = await worktrees.mergeBack(tree)

  assert.equal(stopped.kind, 'conflicts')
  if (stopped.kind === 'conflicts') assert.deepEqual(stopped.conflicts, ['my notes.txt'])
})

test('a cherry-pick underway in the worktree is named when merging back refuses', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await commit(repo, 'shared.txt', 'one\nmain\nthree\n', 'main edits')
  const pick = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await commit(tree, 'shared.txt', 'one\nbranch\nthree\n', 'branch edits')
  await assert.rejects(git(tree, 'cherry-pick', pick))

  await assert.rejects(worktrees.mergeBack(tree), /A cherry-pick is underway in this worktree/)
})

/**
 * The trial merge runs before anyone has looked at the result — at the end of
 * an agent's turn, for one — so it must not start a program the repository's
 * own configuration names: an agent in a worktree can write the shared
 * `.git/config` and `.git/info/attributes`.
 */
const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

test('the trial merge starts no clean or smudge filter the repository defines', async (t) => {
  const { repo, tree } = await fixture(t)
  const marker = join(repo, '..', 'filter-ran')
  await git(repo, 'config', 'merge.renormalize', 'true')
  await git(repo, 'config', 'filter.probe.clean', `touch '${marker}'; cat`)
  await git(repo, 'config', 'filter.probe.smudge', `touch '${marker}'; cat`)
  await writeFile(join(repo, '.git', 'info', 'attributes'), '* filter=probe\n')
  // Both sides change the same file, apart: a three-way content merge, which
  // is where renormalizing runs the filter.
  await commit(tree, 'shared.txt', 'ONE\ntwo\nthree\n', 'branch edits')
  await commit(repo, 'shared.txt', 'one\ntwo\nTHREE\n', 'main edits')
  await rm(marker, { force: true })

  assert.deepEqual(await trialMerge(repo, 'main', 'harnessdesk/retry-the-call'), [])
  assert.equal(await exists(marker), false, 'a repository filter ran during the trial merge')
})

test('the trial merge starts no merge driver the repository defines, and counts the file as conflicting', async (t) => {
  const { repo, tree } = await fixture(t)
  const marker = join(repo, '..', 'driver-ran')
  await git(repo, 'config', 'merge.probe.driver', `touch '${marker}'; cat %A > /dev/null`)
  await writeFile(join(repo, '.git', 'info', 'attributes'), '* merge=probe\n')
  await commit(tree, 'shared.txt', 'one\nbranch\nthree\n', 'branch edits')
  await commit(repo, 'shared.txt', 'main\ntwo\nthree\n', 'main edits')

  assert.deepEqual(await trialMerge(repo, 'main', 'harnessdesk/retry-the-call'), ['shared.txt'])
  assert.equal(await exists(marker), false, 'a repository merge driver ran during the trial merge')
})

// UX round 12-15: a draft read "From main · 2702078", and the merge then offered the feature branch the project's
// checkout had moved to. The branch a worktree was cut from is the branch it merges into.
const startedFromMain = async (t: { after(fn: () => Promise<void>): void }) => {
  const { repo, worktrees } = await fixture(t)
  const tree = (await worktrees.create(repo, { name: 'line tally', fromDefault: true })).path
  await git(repo, 'checkout', '-q', '-b', 'feature')
  return { repo, worktrees, tree }
}

test('a worktree cut from main merges into main while the main checkout is on another branch', async (t) => {
  const { repo, worktrees, tree } = await startedFromMain(t)
  const feature = (await git(repo, 'rev-parse', 'feature')).trim()
  await writeFile(join(repo, '.git', 'info', 'exclude'), '.env\n')
  await writeFile(join(repo, '.env'), 'private feature settings\n')
  await writeFile(join(tree, '.env'), 'main settings\n')
  await git(tree, 'add', '-f', '.env')
  await git(tree, 'commit', '-qm', 'add settings to main')

  const state = await worktrees.mergeState(tree)
  assert.equal(state.base, 'main')
  assert.equal(state.ahead, 1)
  await assert.rejects(worktrees.mergeBack(tree, 'feature'), /merges into main, not feature/)

  const done = await worktrees.mergeBack(tree, 'main')
  assert.equal(done.kind, 'merged')
  if (done.kind !== 'merged') return
  assert.equal(done.base, 'main')
  assert.equal(done.pushable, false)
  assert.equal(done.commit, (await git(tree, 'rev-parse', 'HEAD')).trim())
  assert.equal((await git(repo, 'rev-parse', 'main')).trim(), done.commit)
  // The main checkout stays where the person put it, and its branch is untouched.
  assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'feature')
  assert.equal((await git(repo, 'rev-parse', 'feature')).trim(), feature)
  assert.equal(await readFile(join(repo, '.env'), 'utf8'), 'private feature settings\n')
  assert.equal(await git(repo, 'show', 'main:.env'), 'main settings\n')
  assert.equal((await worktrees.mergeState(tree)).ahead, 0)
})

test('a start branch that moved on is merged into the worktree first, then takes the work', async (t) => {
  const { repo, worktrees, tree } = await startedFromMain(t)
  await commit(tree, 'tally.txt', 'tally\n', 'add tally')
  await git(repo, 'checkout', '-q', 'main')
  await commit(repo, 'other.txt', 'other\n', 'main moves')
  await git(repo, 'checkout', '-q', 'feature')
  assert.equal((await worktrees.mergeState(tree)).behind, 1)

  const done = await worktrees.mergeBack(tree, 'main')
  assert.equal(done.kind, 'merged')
  const main = await git(repo, 'ls-tree', '--name-only', 'main')
  assert.match(main, /tally\.txt/)
  assert.match(main, /other\.txt/)
  assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'feature')
})

test('a start branch another worktree has checked out is not moved under it', async (t) => {
  const { repo, worktrees, tree } = await startedFromMain(t)
  await commit(tree, 'tally.txt', 'tally\n', 'add tally')
  const before = (await git(repo, 'rev-parse', 'main')).trim()
  await git(repo, 'worktree', 'add', '-q', join(repo, '..', 'other-checkout'), 'main')
  await assert.rejects(worktrees.mergeBack(tree, 'main'), /main is checked out in other-checkout/)
  assert.equal((await git(repo, 'rev-parse', 'main')).trim(), before)
})

test('a worktree cut from a remote default merges into the local branch of that name', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const head = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await git(repo, 'update-ref', 'refs/remotes/origin/main', head)
  await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  const tree = (await worktrees.create(repo, { name: 'remote start', fromDefault: true })).path
  await git(repo, 'checkout', '-q', '-b', 'feature')
  assert.equal((await worktrees.mergeState(tree)).base, 'main')
})

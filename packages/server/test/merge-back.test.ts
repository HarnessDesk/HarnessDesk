import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { mergeAbort } from '../src/git-actions.js'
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

  await mergeAbort(tree)

  assert.equal((await git(tree, 'rev-parse', 'HEAD')).trim(), before)
  assert.equal(await readFile(join(tree, 'shared.txt'), 'utf8'), 'one\nbranch\nthree\n')
  assert.equal((await worktrees.mergeState(tree)).merging, false)
  await assert.rejects(mergeAbort(tree), /No merge is underway/)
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

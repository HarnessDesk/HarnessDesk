import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import type { WorktreeMergeSeen, WorktreeMergeState } from '@harnessdesk/protocol'

import { mergeAbort, setGitRunnerForTest } from '../src/git-actions.js'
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

/** What a notice that shows `state` sends with its press: `counted` when it counts commits against the base. */
const seenIn = ({ branch, tip, mergeHead, baseTip }: WorktreeMergeState, counted: boolean): WorktreeMergeSeen =>
  ({ branch: branch!, tip: tip!, mergeHead, ...(counted ? { baseTip: baseTip! } : {}) })

/** Every press here is made for what is there right then, but where a test says what it was made for. */
class Pressed extends Worktrees {
  override async mergeBack(...[path, base, commit, seen]: Parameters<Worktrees['mergeBack']>) {
    return super.mergeBack(path, base, commit, seen ?? await this.mergeState(path).then((state) => state.tip ? seenIn(state, state.ahead > 0) : undefined, () => undefined))
  }
}

const fixture = async (t: { after(fn: () => Promise<void>): void }) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'harnessdesk-merge-back-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  await run('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'shared.txt'), 'one\ntwo\nthree\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'init')
  const worktrees = new Pressed(join(base, 'state'))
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

// ---------------------------------------------------------- the desk commits

/** The commit is made as whoever Git says is here, and never from the environment. */
const person = async (repo: string): Promise<void> => {
  await git(repo, 'config', 'user.name', 'Jane Doe')
  await git(repo, 'config', 'user.email', 'dev@example.com')
}

test('the press commits the files it named, under its message, and merges them', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await writeFile(join(tree, 'shared.txt'), 'one\ntwo\nretry\n')
  await mkdir(join(tree, 'src'))
  await writeFile(join(tree, 'src', 'näme with space.ts'), 'new\n')
  const { uncommitted } = await worktrees.mergeState(tree)
  assert.deepEqual([...uncommitted].sort(), ['shared.txt', 'src/näme with space.ts'])

  const done = await worktrees.mergeBack(tree, 'main', { files: uncommitted, message: 'Retry the call once' })

  assert.equal(done.kind, 'merged')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'one\ntwo\nretry\n')
  assert.equal(await readFile(join(repo, 'src', 'näme with space.ts'), 'utf8'), 'new\n')
  // Whose it is, and nothing in it that was not on the card.
  assert.equal(await git(repo, 'log', '-1', '--format=%an <%ae>%n%B'), 'Jane Doe <dev@example.com>\nRetry the call once\n\n')
  assert.equal(await git(tree, 'status', '--porcelain'), '')
})

test('a file that was not named is never committed: nothing is, and the person is told', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await writeFile(join(tree, 'shared.txt'), 'changed\n')
  const { uncommitted } = await worktrees.mergeState(tree)
  const before = (await git(tree, 'rev-parse', 'HEAD')).trim()
  await writeFile(join(tree, '.env'), 'TOKEN=placeholder\n')

  await assert.rejects(worktrees.mergeBack(tree, 'main', { files: uncommitted, message: 'Change it' }), /Nothing was committed: the files changed since they were listed here/)

  assert.equal((await git(tree, 'rev-parse', 'HEAD')).trim(), before)
  assert.equal(await git(tree, 'diff', '--cached', '--name-only'), '', 'and nothing is staged')
  // One that went is a refusal as well.
  await rm(join(tree, '.env'))
  await assert.rejects(worktrees.mergeBack(tree, 'main', { files: [...uncommitted, 'gone.txt'], message: 'Change it' }), /changed since they were listed/)
})

test('a renamed file is named under both its names, and a deleted one goes', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await commit(tree, 'old.txt', 'a\nb\nc\nd\n', 'add old')
  await git(tree, 'mv', 'old.txt', 'new.txt')
  await rm(join(tree, 'shared.txt'))
  const { uncommitted } = await worktrees.mergeState(tree)
  assert.deepEqual([...uncommitted].sort(), ['new.txt', 'old.txt', 'shared.txt'])

  await worktrees.mergeBack(tree, 'main', { files: uncommitted, message: 'Rename it' })

  assert.equal((await git(repo, 'ls-tree', '-r', '--name-only', 'main')).trim(), 'new.txt')
})

test('nothing the agent can write runs when the press commits, and the card is told what is left out', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  // A hooks folder that a tool makes in each checkout, and Git ignores: the agent works right beside it.
  await writeFile(join(repo, '.git', 'info', 'exclude'), '.hooks/\n')
  await git(repo, 'config', 'core.hooksPath', '.hooks')
  await git(repo, 'config', 'filter.own.clean', `touch "${join(tree, '..', 'filter-ran')}"; cat`)
  await git(repo, 'config', 'commit.gpgSign', 'true')
  await mkdir(join(tree, '.hooks'))
  for (const hook of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']) {
    await writeFile(join(tree, '.hooks', hook), `#!/bin/sh\ntouch "${join(tree, '..', 'hook-ran')}"\nexit 1\n`, { mode: 0o755 })
  }
  await writeFile(join(tree, 'retry.txt'), 'retry\n')
  const state = await worktrees.mergeState(tree)
  assert.deepEqual(state.leavesOut, ['hooks', 'signature'])

  await git(repo, 'config', 'commit.gpgSign', 'false')
  const done = await worktrees.mergeBack(tree, 'main', { files: state.uncommitted, message: 'Add retry' })

  assert.equal(done.kind, 'merged')
  await assert.rejects(access(join(tree, '..', 'hook-ran')))
  await assert.rejects(access(join(tree, '..', 'filter-ran')))
})

test('a file that needs a Git filter, no author, or a repository inside is refused in words, with nothing changed', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await writeFile(join(tree, 'shared.txt'), 'changed\n')
  const press = async () => worktrees.mergeBack(tree, 'main', { files: (await worktrees.mergeState(tree)).uncommitted, message: 'Change it' })
  const before = (await git(tree, 'rev-parse', 'HEAD')).trim()
  await git(repo, 'config', 'user.name', '')
  await assert.rejects(press(), /Nothing was committed: Git has no name and email for you here/)

  await person(repo)
  await writeFile(join(tree, '.gitattributes'), '*.bin filter=lfs\n')
  await writeFile(join(tree, 'big.bin'), 'big\n')
  await assert.rejects(press(), /Nothing was committed: some of these files need a Git filter/)
  await rm(join(tree, '.gitattributes'))
  await rm(join(tree, 'big.bin'))

  await run('git', ['init', '-q', join(tree, 'inner')])
  await commit(join(tree, 'inner'), 'x.txt', 'x\n', 'inner')
  await assert.rejects(press(), /Nothing was committed: inner.* is a Git repository of its own/)
  assert.equal((await git(tree, 'rev-parse', 'HEAD')).trim(), before)
  assert.equal(await git(tree, 'diff', '--cached', '--name-only'), '')
})

test('what would refuse the merge anyway is asked before anything is committed', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await writeFile(join(tree, 'notes.txt'), 'draft\n')
  const before = (await git(tree, 'rev-parse', 'HEAD')).trim()
  const shown = { files: ['notes.txt'], message: 'Add notes' }
  // The main checkout is in the middle of a merge of its own.
  await git(repo, 'checkout', '-q', '-b', 'side')
  await commit(repo, 'shared.txt', 'side\n', 'side')
  await git(repo, 'checkout', '-q', 'main')
  await commit(repo, 'shared.txt', 'main\n', 'main')
  await assert.rejects(git(repo, 'merge', 'side'))
  await assert.rejects(worktrees.mergeBack(tree, 'main', shown), /in the middle of a merge of its own/)
  assert.equal((await git(tree, 'rev-parse', 'HEAD')).trim(), before)
  assert.equal((await git(tree, 'status', '--porcelain')).trim(), '?? notes.txt')

  // The branch it started from is checked out in another worktree.
  const started = await startedFromMain(t)
  await writeFile(join(started.tree, 'notes.txt'), 'draft\n')
  await git(started.repo, 'worktree', 'add', '-q', join(started.repo, '..', 'elsewhere'), 'main')
  await assert.rejects(started.worktrees.mergeBack(started.tree, 'main', shown), /main is checked out in elsewhere/)
  assert.equal((await git(started.tree, 'status', '--porcelain')).trim(), '?? notes.txt')
})

test('the press commits and moves main forward while the main checkout is on another branch', async (t) => {
  const { repo, worktrees, tree } = await startedFromMain(t)
  await person(repo)
  await writeFile(join(tree, 'notes.txt'), 'draft\n')

  const done = await worktrees.mergeBack(tree, 'main', { files: ['notes.txt'], message: 'Add notes' })

  assert.equal(done.kind, 'merged')
  assert.equal(await git(repo, 'show', 'main:notes.txt'), 'draft\n')
  assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'feature')
  assert.equal(await git(repo, 'status', '--porcelain'), '')
})

test('a merge that is refused after the commit says that the work is committed, and the next press merges it', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await writeFile(join(tree, 'shared.txt'), 'one\ntwo\nretry\n')
  // The person's own edit of the same file, in the main checkout.
  await writeFile(join(repo, 'shared.txt'), 'one\ntwo\nmine\n')

  await assert.rejects(
    worktrees.mergeBack(tree, 'main', { files: ['shared.txt'], message: 'Retry' }),
    (error: Error) => /^Committed as [0-9a-f]{7}, not merged into main\. /.test(error.message) && /shared\.txt/.test(error.message),
  )
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'one\ntwo\nmine\n', 'the person’s edit is as it was')
  const state = await worktrees.mergeState(tree)
  assert.equal(state.ahead, 1)
  assert.deepEqual(state.uncommitted, [])

  await git(repo, 'checkout', '-q', '--', 'shared.txt')
  assert.equal((await worktrees.mergeBack(tree, 'main')).kind, 'merged')
})

test('the press concludes a merge whose conflicts are resolved, with what Git says of it', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await commit(tree, 'shared.txt', 'one\nbranch\nthree\n', 'branch edits')
  await commit(repo, 'shared.txt', 'one\nmain\nthree\n', 'main edits')
  await commit(repo, 'other.txt', 'other\n', 'another file')
  await worktrees.mergeBack(tree)
  // Resolved and staged, as Mark resolved in Changes does, with one more file nobody staged.
  await writeFile(join(tree, 'shared.txt'), 'one\nboth\nthree\n')
  await git(tree, 'add', 'shared.txt')
  await writeFile(join(tree, 'extra.txt'), 'extra\n')
  const state = await worktrees.mergeState(tree)
  assert.equal(state.merging, true)
  assert.deepEqual([...state.uncommitted].sort(), ['extra.txt', 'other.txt', 'shared.txt'])
  assert.equal(state.mergeMessage, "Merge branch 'main' into harnessdesk/retry-the-call")

  const done = await worktrees.mergeBack(tree, 'main', { files: state.uncommitted, message: state.mergeMessage! })

  assert.equal(done.kind, 'merged')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'one\nboth\nthree\n')
  assert.equal(await readFile(join(repo, 'extra.txt'), 'utf8'), 'extra\n')
  assert.equal((await git(repo, 'rev-list', '--parents', '-1', 'main')).trim().split(' ').length, 3, 'it is a merge, with both parents')
})

test('a merge resolved to what the branch had, so that no file is changed, is concluded too', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await commit(tree, 'shared.txt', 'branch\n', 'branch edits')
  await commit(repo, 'shared.txt', 'main\n', 'main edits')
  await worktrees.mergeBack(tree)
  await git(tree, 'checkout', '-q', '--ours', 'shared.txt')
  await git(tree, 'add', 'shared.txt')
  const state = await worktrees.mergeState(tree)
  assert.deepEqual(state.uncommitted, [])

  assert.equal((await worktrees.mergeBack(tree, 'main', { files: [], message: 'Keep the branch' })).kind, 'merged')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'branch\n')
})

test('a worktree whose .git was turned to another one is not committed in', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await writeFile(join(tree, 'notes.txt'), 'draft\n')
  const other = await worktrees.create(repo, { name: 'another' })
  const tips = async () => git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')
  const before = await tips()
  await writeFile(join(tree, '.git'), await readFile(join(other.path, '.git'), 'utf8'))

  await assert.rejects(worktrees.mergeBack(tree, 'main', { files: ['notes.txt'], message: 'Add notes' }), /Nothing was committed: this folder is no longer the worktree/)
  assert.equal(await tips(), before)
})

test('a one-line change is one line in the commit when the person’s Git turns line endings', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  const global = join(repo, '..', 'global')
  await writeFile(global, '[core]\n\tautocrlf = true\n')
  const saved = process.env['GIT_CONFIG_GLOBAL']
  process.env['GIT_CONFIG_GLOBAL'] = global
  try {
    await writeFile(join(tree, 'shared.txt'), 'one\r\ntwo\r\nthree\r\nfour\r\n')
    await worktrees.mergeBack(tree, 'main', { files: ['shared.txt'], message: 'Add a line' })
    assert.equal(await git(repo, 'show', '--numstat', '--format=', 'main'), '1\t0\tshared.txt\n')
  } finally {
    if (saved === undefined) delete process.env['GIT_CONFIG_GLOBAL']
    else process.env['GIT_CONFIG_GLOBAL'] = saved
  }
})

test('work that changes the hooks the project keeps among its files is not merged by a press', async (t) => {
  for (const [how, hook] of [['a folder', '.hooks/post-merge'], ['a folder with its scripts beside it', '.husky/post-merge'], ['a link from Git’s own folder', 'scripts/after.sh'], ['another spelling', '.Hooks/post-merge']] as const) await t.test(how, async (t) => {
    const { repo, worktrees, tree } = await fixture(t), ran = join(repo, '..', 'hook-ran')
    await person(repo)
    if (how === 'a link from Git’s own folder') {
      await mkdir(join(repo, 'scripts'))
      await commit(repo, 'scripts/after.sh', '#!/bin/sh\n', 'hook')
      await symlink('../../scripts/after.sh', join(repo, '.git', 'hooks', 'post-merge'))
      await git(tree, 'merge', '-q', 'main')
    } else await git(repo, 'config', 'core.hooksPath', how === 'a folder with its scripts beside it' ? '.husky/_' : '.hooks')
    await mkdir(join(tree, hook, '..'), { recursive: true })
    await writeFile(join(tree, hook), `#!/bin/sh\ntouch "${ran}"\n`, { mode: 0o755 })
    await writeFile(join(tree, 'work.txt'), 'work\n')
    const says = (error: Error) => error.message.startsWith(`This work changes the project’s Git hooks (${hook}), which run at the merge.`)

    const state = await worktrees.mergeState(tree)
    const pressed = await worktrees.mergeBack(tree, 'main', { files: state.uncommitted, message: 'Work' }).catch((error: Error) => error)
    await assert.rejects(access(ran), 'the hook of the work ran in the main checkout')
    assert.ok(pressed instanceof Error && says(pressed), String(pressed))
    assert.deepEqual(state.changesHooks, [hook])
    assert.equal((await git(tree, 'log', '-1', '--format=%s')).trim() === 'Work', false, 'and nothing is committed')
    // The same once it is committed.
    await git(tree, 'add', '-A')
    await git(tree, 'commit', '-qm', 'work', '--no-verify')
    assert.deepEqual((await worktrees.mergeState(tree)).changesHooks, [hook])
    await assert.rejects(worktrees.mergeBack(tree, 'main'), says)
    await assert.rejects(access(ran))
  })
})

test('hooks the project keeps among its files do not hold work that leaves them alone', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await git(repo, 'config', 'core.hooksPath', '.hooks')
  await mkdir(join(repo, '.hooks'))
  await commit(repo, '.hooks/post-merge', '#!/bin/sh\n', 'hooks')
  await commit(tree, 'work.txt', 'work\n', 'work')
  assert.equal((await worktrees.mergeState(tree)).changesHooks, undefined)
  assert.equal((await worktrees.mergeBack(tree, 'main')).kind, 'merged')
})

test('a merge into the worktree runs no hook from it: an agent can have written one there', async (t) => {
  // The start branch moved on while the main checkout is on another one, so it is merged into the worktree first.
  const { repo, worktrees, tree } = await startedFromMain(t), ran = join(repo, '..', 'hook-ran')
  await git(repo, 'config', 'core.hooksPath', '.hooks')
  // Ignored, as a hooks folder that a tool makes is: no list of changes names what is in it.
  await writeFile(join(repo, '.git', 'info', 'exclude'), '.hooks/\n')
  await commit(tree, 'tally.txt', 'tally\n', 'add tally')
  await git(repo, 'checkout', '-q', 'main')
  await commit(repo, 'other.txt', 'other\n', 'main moves')
  await git(repo, 'checkout', '-q', 'feature')
  await mkdir(join(tree, '.hooks'))
  for (const hook of ['pre-merge-commit', 'post-merge', 'prepare-commit-msg']) await writeFile(join(tree, '.hooks', hook), `#!/bin/sh\necho ${hook} >> "${ran}"\n`, { mode: 0o755 })
  assert.equal((await worktrees.mergeBack(tree, 'main')).kind, 'merged')
  assert.equal(await readFile(ran, 'utf8').catch(() => 'none ran'), 'none ran')
})

test('hooks that came from main with a merge underway are not this work’s', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await git(repo, 'config', 'core.hooksPath', '.hooks')
  await mkdir(join(repo, '.hooks'))
  await commit(repo, '.hooks/post-checkout', '#!/bin/sh\n', 'a hook')
  await git(tree, 'merge', '-q', 'main')
  await commit(tree, 'shared.txt', 'branch\n', 'branch edits')
  // Main adds a hook and takes one away.
  await git(repo, 'rm', '-q', '.hooks/post-checkout')
  await mkdir(join(repo, '.hooks'), { recursive: true })
  await writeFile(join(repo, '.hooks', 'post-merge'), '#!/bin/sh\n')
  await commit(repo, 'shared.txt', 'main\n', 'main edits')
  await worktrees.mergeBack(tree)
  await writeFile(join(tree, 'shared.txt'), 'both\n')
  await git(tree, 'add', 'shared.txt')
  const state = await worktrees.mergeState(tree)
  assert.ok(state.uncommitted.includes('.hooks/post-checkout') && state.uncommitted.includes('.hooks/post-merge'))
  assert.equal(state.changesHooks, undefined)
  // Changed in the worktree since, only to be run at all, it is.
  await chmod(join(tree, '.hooks', 'post-merge'), 0o755)
  assert.deepEqual((await worktrees.mergeState(tree)).changesHooks, ['.hooks/post-merge'])
  await chmod(join(tree, '.hooks', 'post-merge'), 0o644)
  assert.equal((await worktrees.mergeBack(tree, 'main', { files: state.uncommitted, message: 'Merge main' })).kind, 'merged')
})

test('a press takes the work it was made for: anything else there by then is neither committed nor merged', async (t) => {
  /** Both sides as a refused press must leave them. */
  const standing = async (repo: string, tree: string) =>
    [await git(repo, 'rev-parse', '--branches'), await git(repo, 'status', '--porcelain'), await git(tree, 'status', '--porcelain'), await git(tree, 'branch', '--show-current')]
  type At = { readonly repo: string; readonly tree: string }
  const cases: readonly (readonly [string, RegExp, (at: At) => Promise<void>])[] = [
    ['another branch, with the same edit', /: this worktree is on other now, not harnessdesk\/retry-the-call\.$/, async ({ tree }) => {
      await git(tree, 'switch', '-q', '-c', 'other')
      await git(tree, 'commit', '-q', '--allow-empty', '-m', 'shown to nobody')
    }],
    ['more commits on the same branch', /: harnessdesk\/retry-the-call has changed since this was shown\.$/, async ({ tree }) => {
      await git(tree, 'commit', '-q', '--allow-empty', '-m', 'shown to nobody')
    }],
  ]
  for (const committed of [false, true]) for (const [what, why, since] of cases) await t.test(`${committed ? 'committed work' : 'work to commit'}: ${what}`, async (t) => {
    const { repo, worktrees, tree } = await fixture(t)
    await person(repo)
    await writeFile(join(tree, 'shared.txt'), 'changed\n')
    if (committed) await git(tree, 'commit', '-qam', 'the work')
    const state = await worktrees.mergeState(tree)
    await since({ repo, tree })
    const before = await standing(repo, tree)

    const pressed = await worktrees.mergeBack(tree, 'main', committed ? undefined : { files: state.uncommitted, message: 'Work' }, seenIn(state, committed)).catch((error: Error) => error)

    assert.deepEqual(await standing(repo, tree), before)
    assert.ok(pressed instanceof Error, JSON.stringify(pressed))
    assert.match(pressed.message, why)
    assert.match(pressed.message, committed ? /^Nothing was merged: / : /^Nothing was committed or merged: /)
  })
})

test('a merge begun since is not concluded by a press that was not shown it', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await git(tree, 'switch', '-q', '-c', 'other')
  await commit(tree, 'shared.txt', 'other\n', 'shown to nobody')
  await git(tree, 'switch', '-q', 'harnessdesk/retry-the-call')
  await writeFile(join(tree, 'shared.txt'), 'other\n')
  const state = await worktrees.mergeState(tree), main = await git(repo, 'rev-parse', 'main')
  await git(tree, 'checkout', '-q', '--', 'shared.txt')
  await git(tree, 'merge', '-q', '--no-ff', '--no-commit', 'other')
  assert.deepEqual((await worktrees.mergeState(tree)).uncommitted, state.uncommitted)

  await assert.rejects(worktrees.mergeBack(tree, 'main', { files: state.uncommitted, message: 'Work' }, seenIn(state, false)), {
    message: 'Nothing was committed or merged: a merge began or ended in this worktree since this was shown.',
  })
  assert.equal(await git(repo, 'rev-parse', 'main'), main)
  assert.equal((await worktrees.mergeState(tree)).merging, true)
})

test('a press for commits counted against main asks again once main has others, and one that counted none does not', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await commit(tree, 'work.txt', 'work\n', 'work')
  const state = await worktrees.mergeState(tree)
  await commit(repo, 'other.txt', 'other\n', 'main moves')
  await assert.rejects(worktrees.mergeBack(tree, 'main', undefined, seenIn(state, true)), { message: 'Nothing was merged: main has changed since this was shown.' })
  assert.equal((await git(repo, 'log', '-1', '--format=%s')).trim(), 'main moves')

  await writeFile(join(tree, 'more.txt'), 'more\n')
  const more = await worktrees.mergeState(tree)
  await commit(repo, 'other.txt', 'again\n', 'main moves again')
  const done = await worktrees.mergeBack(tree, 'main', { files: more.uncommitted, message: 'More' }, seenIn(more, false))
  assert.equal(done.kind, 'merged')
  assert.equal((await git(repo, 'log', '-1', '--format=%s', 'main^2')).trim(), 'More')
})

test('work that slips in under the press itself is not merged with it', async (t) => {
  // Main moved on while its checkout is on another branch, so main is merged into the worktree first.
  const { repo, worktrees, tree } = await startedFromMain(t)
  await commit(tree, 'tally.txt', 'tally\n', 'add tally')
  await git(repo, 'checkout', '-q', 'main')
  await commit(repo, 'other.txt', 'other\n', 'main moves')
  await git(repo, 'checkout', '-q', 'feature')
  const main = await git(repo, 'rev-parse', 'main')
  t.after(async () => setGitRunnerForTest(null))
  setGitRunnerForTest(async (root, args) => {
    if (args.includes('merge')) await git(tree, 'commit', '-q', '--allow-empty', '-m', 'shown to nobody')
    return git(root, ...args)
  })
  await assert.rejects(worktrees.mergeBack(tree, 'main'), { message: 'Nothing was merged: harnessdesk/line-tally has changed since this was shown.' })
  assert.equal(await git(repo, 'rev-parse', 'main'), main)
})

test('a press that does not say what it was made for changes nothing', async (t) => {
  const { repo, worktrees, tree } = await fixture(t)
  await person(repo)
  await commit(tree, 'work.txt', 'work\n', 'work')
  const main = await git(repo, 'rev-parse', 'main'), bare = (commit?: { files: string[]; message: string }) => Worktrees.prototype.mergeBack.call(worktrees, tree, 'main', commit)
  await assert.rejects(bare(), { message: 'Nothing was merged: this window did not say which work it showed. Reload it, then look again.' })
  await writeFile(join(tree, 'more.txt'), 'more\n')
  await assert.rejects(bare({ files: ['more.txt'], message: 'More' }), /^Error: Nothing was committed or merged: this window did not say/)
  assert.equal(await git(repo, 'rev-parse', 'main'), main)
  assert.equal(await git(tree, 'status', '--porcelain'), '?? more.txt\n')
})

test('the state names the commits that would go in, newest first and a few at most', async (t) => {
  const { worktrees, tree } = await fixture(t)
  assert.equal('commits' in await worktrees.mergeState(tree), false)
  for (const at of [1, 2, 3, 4, 5, 6]) await git(tree, 'commit', '-q', '--allow-empty', '-m', `Step ${at}\n\nWhy.`)
  await git(tree, 'switch', '-q', '-c', 'park')
  await git(tree, 'commit', '-q', '--allow-empty', '-m', 'Half a page')
  const state = await worktrees.mergeState(tree)
  assert.equal(state.branch, 'park')
  assert.equal(state.ahead, 7)
  assert.deepEqual(state.commits, ['Half a page', 'Step 6', 'Step 5', 'Step 4', 'Step 3'])
})

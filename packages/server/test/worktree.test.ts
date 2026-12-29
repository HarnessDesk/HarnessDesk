import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { inventory } from '../src/git-worktree.js'
import {
  WorktreeDirtyError,
  Worktrees,
  bringHome,
  create,
  createDetached,
  worktreeHome,
  isManagedWorktree,
  managedWorktreePath,
  notMade,
  openRepositoryRoot,
  parseWorktreeList,
  putBack,
  repositoryOf,
  restore,
  samePath,
  shellCheckoutIdentity,
  slugify,
} from '../src/worktree.js'

/**
 * Worktrees against a real git repository in a temporary directory. The
 * property under test is the one that can destroy someone's work: removal
 * never discards uncommitted changes unless told to, and says what it would
 * discard first.
 */

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', ['-C', cwd, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } })).stdout

interface Fixture {
  readonly repo: string
  readonly stateDir: string
  readonly worktrees: Worktrees
}

const fixture = async (t: { after(fn: () => Promise<void>): void }): Promise<Fixture> => {
  // Real path, because git reports real paths and macOS's tmpdir is a symlink.
  const base = await realpath(await mkdtemp(join(tmpdir(), 'harnessdesk-worktree-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  const stateDir = join(base, 'state')
  await run('git', ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'shared.txt'), 'original\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'init')
  return { repo, stateDir, worktrees: new Worktrees(stateDir) }
}

test('restores a missing checkout through a saved alias of its managed parent', async t => {
  const { repo, stateDir, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'alias-return' })
  assert.ok(tree.branch)
  await worktrees.remove(tree.path)
  const alias = join(dirname(stateDir), 'saved-parent')
  await symlink(dirname(tree.path), alias, 'junction')
  await restore(repo, join(alias, basename(tree.path)), tree.branch, stateDir)
  assert.equal((await git(tree.path, 'branch', '--show-current')).trim(), tree.branch)
  await assert.rejects(restore(repo, join(dirname(stateDir), 'outside'), tree.branch, stateDir), /not a managed worktree/)
})

test('a predicted isolated lane path matches flow checkout creation from a repository subfolder', async (t) => {
  const { repo, stateDir, worktrees } = await fixture(t)
  const project = join(repo, 'packages', 'app')
  await mkdir(project, { recursive: true })
  const predicted = await managedWorktreePath(project, stateDir, 'lane-preview')
  const checkout = await worktrees.create(project, { name: 'lane-preview' })
  assert.equal(checkout.path, predicted)
  assert.equal(checkout.path.startsWith(join(stateDir, 'worktrees', 'repo-')), true)
})

test('automatic development checkouts start from the default branch and keep other sessions out', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const base = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await git(repo, 'checkout', '-q', '-b', 'another-session')
  await writeFile(join(repo, 'other.txt'), 'another task\n')
  await git(repo, 'add', 'other.txt')
  await git(repo, 'commit', '-q', '-m', 'another task')
  await writeFile(join(repo, 'shared.txt'), 'uncommitted\n')
  const options = { name: 'new-session', fromDefault: true } as Parameters<Worktrees['create']>[1]
  const first = await worktrees.create(repo, options)
  const second = await worktrees.create(repo, options)
  assert.equal(first.head, base)
  assert.equal(second.head, base)
  assert.notEqual(first.path, second.path)
  assert.notEqual(first.branch, second.branch)
  assert.equal(await readFile(join(first.path, 'shared.txt'), 'utf8'), 'original\n')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'uncommitted\n')
  assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'another-session')
})

test('checkouts asked for at once under one name each take their own', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const made = await Promise.all([1, 2, 3].map(() => worktrees.create(repo, { name: 'fix-the-build' })))
  assert.deepEqual(made.map(tree => tree.branch).sort(), ['harnessdesk/fix-the-build', 'harnessdesk/fix-the-build-2', 'harnessdesk/fix-the-build-3'])
  // A refusal does not keep the next one waiting.
  await assert.rejects(worktrees.create(repo, { name: 'lost', base: 'no-such-branch' }))
  assert.equal((await worktrees.create(repo, { name: 'lost' })).branch, 'harnessdesk/lost')
})

test('a worktree that cannot be made says why, not the git command', async (t) => {
  const { repo, worktrees } = await fixture(t)
  // A person's own branch of this name leaves no room for branches under it.
  await git(repo, 'branch', 'harnessdesk')
  for (const [options, why] of [
    [{ name: 'reviews' }, /^Could not make the worktree: .*harnessdesk/],
    [{ name: 'reviews', base: 'no-such-branch' }, /^Could not make the worktree: /],
  ] as const) {
    await assert.rejects(worktrees.create(repo, options), (error: Error) => {
      assert.match(error.message, why)
      assert.doesNotMatch(error.message, /Command failed|core\.hooksPath/)
      return true
    })
  }
})

for (const base of ['feature/review', 'refs/topic']) {
  test(`starting from the deleted branch ${base} names it`, async (t) => {
    const { repo, worktrees } = await fixture(t)
    await git(repo, 'branch', base)
    const start = await worktrees.startingPoint(repo, { base })
    assert.equal(start?.name, base)
    await git(repo, 'branch', '-d', start.name)

    await assert.rejects(worktrees.create(repo, { name: 'reviews', base: start.name }), {
      message: `Could not make the worktree: The branch "${base}" no longer exists.`,
    })
  })
}

for (const base of ['HEAD~99', 'deadbeef']) {
  test(`an unresolved revision ${base} keeps Git’s worktree error`, async (t) => {
    const { repo, worktrees } = await fixture(t)
    await assert.rejects(worktrees.create(repo, { name: 'reviews', base }), {
      message: 'Could not make the worktree: Needed a single revision',
    })
  })
}

test('a start whose folder cannot be made leaves no branch to take the name from the next try', { skip: process.platform === 'win32' }, async (t) => {
  const { repo, stateDir, worktrees } = await fixture(t)
  const home = await worktreeHome(repo, stateDir)
  await mkdir(home, { recursive: true })
  await chmod(home, 0o500)
  try {
    await assert.rejects(worktrees.create(repo, { name: 'reviews' }), /^Error: Could not make the worktree: .*Permission denied/)
  } finally { await chmod(home, 0o700) }
  assert.equal(await git(repo, 'branch', '--list', 'harnessdesk/*'), '')
  assert.equal((await worktrees.create(repo, { name: 'reviews' })).branch, 'harnessdesk/reviews')
})

test('a start that is refused never takes away a branch somebody else made under its name', async (t) => {
  const { repo, stateDir } = await fixture(t)
  const theirs = 'harnessdesk/reviews'
  // Another program makes the branch after the name was found free, at the same commit.
  const beforeAdd = () => { execFileSync('git', ['-C', repo, 'branch', theirs]) }
  await assert.rejects(create(repo, { name: 'reviews', stateDir, beforeAdd }), /^Error: Could not make the worktree: .*harnessdesk\/reviews/)
  assert.equal((await git(repo, 'branch', '--list', '--format=%(refname:short)', theirs)).trim(), theirs)
})

test('automatic checkouts prefer the remote default over a local main branch', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, 'shared.txt'), 'remote default\n')
  await git(repo, 'add', 'shared.txt')
  await git(repo, 'commit', '-q', '-m', 'remote default')
  const head = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await git(repo, 'update-ref', 'refs/remotes/origin/trunk', head)
  await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
  await git(repo, 'reset', '--hard', 'HEAD~1')
  const tree = await worktrees.create(repo, { name: 'remote-default', fromDefault: true })
  assert.equal(tree.head, head)
  assert.equal(await readFile(join(tree.path, 'shared.txt'), 'utf8'), 'remote default\n')
})

test('a lane cut from the remote default keeps the upstream a remote start point gives it', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, 'shared.txt'), 'remote default\n')
  await git(repo, 'add', 'shared.txt')
  await git(repo, 'commit', '-q', '-m', 'remote default')
  const head = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await git(repo, 'remote', 'add', 'origin', 'https://example.invalid/widgets.git')
  await git(repo, 'update-ref', 'refs/remotes/origin/trunk', head)
  await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
  await git(repo, 'reset', '--hard', 'HEAD~1')
  const tree = await worktrees.create(repo, { name: 'tracked', fromDefault: true })
  assert.equal(tree.head, head)
  assert.equal((await git(repo, 'config', '--get', `branch.${tree.branch}.remote`)).trim(), 'origin')
  assert.equal((await git(repo, 'config', '--get', `branch.${tree.branch}.merge`)).trim(), 'refs/heads/trunk')
  assert.equal((await git(tree.path, 'rev-parse', '--abbrev-ref', '@{upstream}')).trim(), 'origin/trunk')
  assert.deepEqual((await git(tree.path, 'rev-list', '--left-right', '--count', '@{upstream}...HEAD')).trim().split(/\s+/), ['0', '0'])
})

test('the starting point a draft is shown is the commit a worktree is then cut from', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const main = (await git(repo, 'rev-parse', 'HEAD')).trim()
  // The main checkout moves on to a feature branch, and a worktree of it
  // carries the feature; asked from that worktree, the default still is main.
  await git(repo, 'checkout', '-q', '-b', 'feature')
  await writeFile(join(repo, 'feature.txt'), 'feature\n')
  await git(repo, 'add', 'feature.txt')
  await git(repo, 'commit', '-q', '-m', 'feature')
  const feature = (await git(repo, 'rev-parse', 'HEAD')).trim()
  const inside = await worktrees.create(repo, { name: 'on-feature' })

  assert.deepEqual(await worktrees.startingPoint(inside.path, { fromDefault: true }), { name: 'main', sha: main })
  assert.deepEqual(await worktrees.startingPoint(inside.path, { base: 'feature' }), { name: 'feature', sha: feature })
  assert.deepEqual(await worktrees.startingPoint(repo, {}), { name: 'feature', sha: feature })
  const cut = await worktrees.create(inside.path, { name: 'smoke', fromDefault: true })
  assert.equal(cut.head, main)
})

test('a remote default is named as a person knows it', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const head = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await git(repo, 'update-ref', 'refs/remotes/origin/trunk', head)
  await git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk')
  assert.deepEqual(await worktrees.startingPoint(repo, { fromDefault: true }), { name: 'origin/trunk', sha: head })
})

/**
 * What the session list groups on. Every checkout of a repository has to name
 * the same project — otherwise a conversation in a worktree becomes a project
 * of its own — and only a linked checkout may be called a worktree, because
 * that is what the row's mark claims.
 */
test('every checkout of a repository names the same project, and only a linked one is a worktree', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'Fix the parser' })
  await mkdir(join(repo, 'packages', 'desktop'), { recursive: true })

  assert.deepEqual(await repositoryOf(repo), { root: repo, worktree: false })
  assert.deepEqual(
    await repositoryOf(join(repo, 'packages', 'desktop')),
    { root: repo, worktree: false },
    'a subfolder is the same working copy, not a worktree',
  )
  assert.deepEqual(await repositoryOf(tree.path), { root: repo, worktree: true })
  await mkdir(join(tree.path, 'packages', 'desktop'), { recursive: true })
  assert.deepEqual(
    await repositoryOf(join(tree.path, 'packages', 'desktop')),
    { root: repo, worktree: true },
    'and a subfolder of a worktree is still that worktree',
  )
  assert.equal(await repositoryOf(tmpdir()), null, 'nothing to say outside a repository')
})

/**
 * Two clones of one repository are two folders to git and one project to a
 * person, and nothing about the folders says so: only the remote does. The
 * host reads `origin` for every folder it lists and answers with its identity
 * — never the URL, which may carry a token — so the session list can put the
 * clones under one project.
 */
test('every clone of a repository names the same origin, spelled however its remote is', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const identity = 'github.com/acme/widgets'
  assert.deepEqual(await repositoryOf(repo), { root: repo, worktree: false }, 'no remote, nothing to say')

  await git(repo, 'remote', 'add', 'origin', 'git@github.com-work:Acme/Widgets.git')
  assert.deepEqual(await repositoryOf(repo), { root: repo, worktree: false, origin: identity })

  const clone = join(repo, '..', 'widgets-team-clone')
  await run('git', ['clone', '-q', repo, clone])
  await git(clone, 'remote', 'set-url', 'origin', 'https://jane:not-a-real-token@github.com/Acme/Widgets.git')
  assert.deepEqual(await repositoryOf(clone), { root: clone, worktree: false, origin: identity }, 'credentials never travel')

  const tree = await worktrees.create(repo, { name: 'Fix the parser' })
  assert.deepEqual(await repositoryOf(tree.path), { root: repo, worktree: true, origin: identity }, 'a linked checkout shares its repository’s remote')

  // The remote git would use, not the text in the config: an alias a person set up is still the same repository.
  const aliased = join(repo, '..', 'widgets-aliased')
  await run('git', ['clone', '-q', repo, aliased])
  await git(aliased, 'config', 'url.https://github.com/.insteadOf', 'gh:')
  await git(aliased, 'remote', 'set-url', 'origin', 'gh:Acme/Widgets')
  assert.deepEqual(await repositoryOf(aliased), { root: aliased, worktree: false, origin: identity })
})

/**
 * The root has to be a folder someone works in, not wherever git keeps its
 * state. `dirname(--git-common-dir)` is the checkout only for the ordinary
 * layout: a submodule's common dir is `<super>/.git/modules/<path>`, and
 * `git worktree list` names that same directory rather than the folder the
 * submodule is checked out at — so both shortcuts hand the interface a path
 * inside `.git` to name a project after and start conversations in.
 */
test('a submodule names the folder it is checked out at, not the git directory under it', async (t) => {
  const { repo: child, stateDir } = await fixture(t)
  const base = join(child, '..')
  const superRepo = join(base, 'super')
  await mkdir(superRepo, { recursive: true })
  await run('git', ['init', '-q', '-b', 'main', superRepo])
  await writeFile(join(superRepo, 'top.txt'), 'top\n')
  await git(superRepo, 'add', '-A')
  await git(superRepo, 'commit', '-q', '-m', 'init')
  // A file:// submodule needs the transport turned on explicitly since 2.38.
  await git(superRepo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', child, 'vendor/child')
  await git(superRepo, 'commit', '-q', '-m', 'add the submodule')
  const inside = join(superRepo, 'vendor', 'child')

  assert.deepEqual(await repositoryOf(inside), { root: inside, worktree: false })
  assert.deepEqual(
    await repositoryOf(superRepo),
    { root: superRepo, worktree: false },
    'and the superproject is a project of its own',
  )

  // The same again from a linked worktree of the submodule, where the answer
  // has to come from the listing rather than from where we are standing.
  const linked = join(base, 'submodule-worktree')
  await git(inside, 'worktree', 'add', '-q', linked, '-b', 'side')
  assert.deepEqual(await repositoryOf(linked), { root: inside, worktree: true })

  // And the listing names the main checkout by that folder, from either
  // checkout, where git names the git directory: the interface starts
  // conversations in the path it reads here.
  for (const from of [inside, linked]) {
    assert.deepEqual(
      (await new Worktrees(stateDir).list(from)).map((entry) => [entry.path, entry.isMain]),
      [
        [inside, true],
        [linked, false],
      ],
    )
  }
})

/** A repository whose git directory is somewhere else entirely. */
test('a checkout with a separate git directory names the checkout', async (t) => {
  const { repo, stateDir } = await fixture(t)
  const base = join(repo, '..')
  const work = join(base, 'work')
  const gitDir = join(base, 'elsewhere')
  await run('git', ['init', '-q', '-b', 'main', `--separate-git-dir=${gitDir}`, work])
  await writeFile(join(work, 'a.txt'), 'a\n')
  await git(work, 'add', '-A')
  await git(work, 'commit', '-q', '-m', 'init')

  assert.deepEqual(await repositoryOf(work), { root: work, worktree: false })

  // The listing names that checkout too, where git names the directory kept
  // apart. From a linked worktree nothing records the folder, and git's name
  // stands rather than a guess: never the worktree it was asked from.
  const linked = join(base, 'work-linked')
  await git(work, 'worktree', 'add', '-q', linked, '-b', 'side')
  const listed = async (from: string): Promise<(string | boolean)[][]> =>
    (await new Worktrees(stateDir).list(from)).map((entry) => [entry.path, entry.isMain])
  assert.deepEqual(await listed(work), [
    [work, true],
    [linked, false],
  ])
  assert.deepEqual(await listed(linked), [
    [gitDir, true],
    [linked, false],
  ])
})

test('two conversations in two worktrees edit the same path without seeing each other', async (t) => {
  const { repo, stateDir, worktrees } = await fixture(t)
  const a = await worktrees.create(repo, { name: 'Fix the parser' })
  const b = await worktrees.create(repo, { name: 'Fix the parser' })

  assert.notEqual(a.path, b.path)
  assert.equal(a.branch, 'harnessdesk/fix-the-parser')
  assert.equal(b.branch, 'harnessdesk/fix-the-parser-2', 'a second worktree of the same name gets its own branch')
  assert.ok(a.path.startsWith(join(stateDir, 'worktrees')), 'worktrees live outside the repository')

  await writeFile(join(a.path, 'shared.txt'), 'from a\n')
  await writeFile(join(b.path, 'shared.txt'), 'from b\n')
  assert.equal(await readFile(join(a.path, 'shared.txt'), 'utf8'), 'from a\n')
  assert.equal(await readFile(join(b.path, 'shared.txt'), 'utf8'), 'from b\n')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'original\n', 'the main checkout is untouched')

  const listed = await worktrees.list(repo)
  assert.deepEqual(
    listed.map((entry) => [entry.isMain, entry.managed]).sort(),
    [
      [false, true],
      [false, true],
      [true, false],
    ],
  )
})

test('a branch left behind by a removed worktree still counts as taken', async (t) => {
  // `worktree add -b` refuses an existing branch whether or not anything has
  // it checked out — so the collision check has to see every local branch,
  // not just the ones tied to a current worktree.
  const { repo, worktrees } = await fixture(t)
  await git(repo, 'branch', 'harnessdesk/left-behind')
  const wt = await worktrees.create(repo, { name: 'Left behind' })
  assert.equal(wt.branch, 'harnessdesk/left-behind-2', 'the bare branch was stepped around, not tripped over')
})

test('a folder left in the worktree home also counts as taken', async (t) => {
  // `worktree add` refuses a path that already exists, even with no branch
  // or worktree entry behind it.
  const { repo, stateDir, worktrees } = await fixture(t)
  const home = await worktreeHome(repo, stateDir)
  await mkdir(join(home, 'leftover'), { recursive: true })
  const wt = await worktrees.create(repo, { name: 'Leftover' })
  assert.equal(wt.branch, 'harnessdesk/leftover-2', 'the leftover folder was stepped around, not tripped over')
  assert.equal(basename(wt.path), 'leftover-2')
})

test('removing a worktree with uncommitted work is refused, naming what would be lost', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const wt = await worktrees.create(repo, { name: 'risky' })
  await writeFile(join(wt.path, 'shared.txt'), 'edited\n')
  await writeFile(join(wt.path, 'new.txt'), 'new\n')

  const pending = await worktrees.changes(wt.path)
  assert.equal(pending.modified, 1)
  assert.equal(pending.untracked, 1)
  assert.deepEqual([...pending.files].sort(), ['new.txt', 'shared.txt'])

  await assert.rejects(
    () => worktrees.remove(wt.path),
    (error: unknown) => {
      assert.ok(error instanceof WorktreeDirtyError)
      assert.match(error.message, /1 modified file, 1 untracked file/)
      assert.deepEqual([...error.changes.files].sort(), ['new.txt', 'shared.txt'])
      return true
    },
  )
  // Still there, edits intact: a refusal must not be half a removal.
  assert.equal(await readFile(join(wt.path, 'shared.txt'), 'utf8'), 'edited\n')
  assert.ok((await worktrees.list(repo)).some((entry) => entry.path === wt.path))

  // With force, gone — but the branch survives, because a branch is cheap to
  // keep and `git branch -d` is one command away.
  const removed = await worktrees.remove(wt.path, { force: true })
  assert.equal(removed.branch, 'harnessdesk/risky')
  await assert.rejects(() => stat(wt.path))
  assert.match(await git(repo, 'branch', '--list', 'harnessdesk/risky'), /harnessdesk\/risky/)
})

test('a clean worktree is removed without force, and its commits are noted first', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const wt = await worktrees.create(repo, { name: 'done' })
  await writeFile(join(wt.path, 'shared.txt'), 'committed\n')
  await git(wt.path, 'commit', '-q', '-am', 'work')

  const pending = await worktrees.changes(wt.path)
  assert.equal(pending.modified + pending.untracked, 0)
  assert.equal(pending.unpushedCommits, 1, 'a commit the main branch lacks is reported, not hidden')

  await worktrees.remove(wt.path)
  await assert.rejects(() => stat(wt.path))
  assert.match(await git(repo, 'branch', '--list', 'harnessdesk/done'), /harnessdesk\/done/)
})

test('only worktrees HarnessDesk created can be removed from here', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await assert.rejects(() => worktrees.remove(repo), /main checkout/)

  const theirs = join(repo, '..', 'theirs')
  await git(repo, 'worktree', 'add', '-q', '-b', 'theirs', theirs)
  await assert.rejects(() => worktrees.remove(theirs, { force: true }), /not created by HarnessDesk/)
  assert.ok((await stat(theirs)).isDirectory())

  await assert.rejects(() => worktrees.remove(join(repo, '..', 'nowhere')), /not a git worktree/)
})

test('a directory that is not a repository cannot get a worktree', async (t) => {
  const { worktrees } = await fixture(t)
  const plain = await mkdtemp(join(tmpdir(), 'harnessdesk-plain-'))
  t.after(() => rm(plain, { recursive: true, force: true }))
  await assert.rejects(() => worktrees.create(plain, { name: 'x' }), /not inside a git repository/)
  assert.deepEqual(await worktrees.list(plain), [])
})

test('names become branch-safe slugs', () => {
  assert.equal(slugify('Fix the parser!'), 'fix-the-parser')
  assert.equal(slugify('  ..weird/../name..  '), 'weird-.-name')
  assert.match(slugify(''), /^work-/)
  assert.equal(slugify('a'.repeat(80)).length, 48)
})

test('managed worktrees are recognized on Windows across separator and casing differences (#317)', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  // Control: POSIX paths pass both before and after.
  assert.equal(
    isManagedWorktree(
      '/Users/alice/.harnessdesk/worktrees/repo-abc/feature',
      '/Users/alice/.harnessdesk/worktrees/repo-abc',
    ),
    true,
  )

  // Windows: git reports forward slashes while Node produces backslashes (#317 reproduction).
  assert.equal(
    isManagedWorktree(
      'C:/Users/alice/.harnessdesk/worktrees/repo-abc/feature',
      'C:\\Users\\alice\\.harnessdesk\\worktrees\\repo-abc',
    ),
    true,
  )

  // Windows: git reports backslashes.
  assert.equal(
    isManagedWorktree(
      'C:\\Users\\alice\\.harnessdesk\\worktrees\\repo-abc\\feature',
      'C:\\Users\\alice\\.harnessdesk\\worktrees\\repo-abc',
    ),
    true,
  )

  // Windows: drive letter casing differences.
  assert.equal(
    isManagedWorktree(
      'c:/Users/alice/.harnessdesk/worktrees/repo-abc/feature',
      'C:\\Users\\alice\\.harnessdesk\\worktrees\\repo-abc',
    ),
    true,
  )

  // Unmanaged checkouts remain unmanaged.
  assert.equal(
    isManagedWorktree(
      'C:/Users/alice/projects/my-repo/feature',
      'C:\\Users\\alice\\.harnessdesk\\worktrees\\repo-abc',
    ),
    false,
  )

  // Sibling folder with same prefix remains unmanaged.
  assert.equal(
    isManagedWorktree(
      'C:/Users/alice/.harnessdesk/worktrees/repo-abc-extra/feature',
      'C:\\Users\\alice\\.harnessdesk\\worktrees\\repo-abc',
    ),
    false,
  )
})

test('samePath folds Windows separators and casing only on win32 (#317, #1235)', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  // Control: identical paths match.
  assert.equal(samePath('/repo/sample', '/repo/sample'), true)
  assert.equal(samePath('/repo/sample', '/repo/other'), false)

  // Windows: git forward slashes vs Node backslashes (putBack case).
  const gitEntryPath = 'C:/harnessdesk/worktrees/repo-abc/feature'
  const nodeTargetPath = 'C:\\harnessdesk\\worktrees\\repo-abc\\feature'
  assert.equal(
    samePath(gitEntryPath, nodeTargetPath),
    true,
    'putBack checks entry.path against target across git/node separator variations',
  )
  // Direct simulation of putBack finding the worktree entry in list
  const entries = [{ path: gitEntryPath }]
  assert.equal(entries.some((entry) => samePath(entry.path, nodeTargetPath)), true)

  // Windows: drive letter casing variation.
  assert.equal(
    samePath(
      'c:/harnessdesk/worktrees/repo-abc/feature',
      'C:\\harnessdesk\\worktrees\\repo-abc\\feature',
    ),
    true,
  )

  // Different paths do not match.
  assert.equal(
    samePath(
      'C:/harnessdesk/worktrees/repo-abc/feature',
      'C:\\harnessdesk\\worktrees\\repo-abc\\other',
    ),
    false,
  )
})

test('putBack recognizes the worktree on Windows across forward and backward slashes (#317)', async (t) => {
  const { repo } = await fixture(t)
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  const fakeWorktree = {
    path: 'C:/Users/alice/.harnessdesk/worktrees/repo-abc/feature',
    branch: 'feature',
    head: 'abc',
    isMain: false,
    managed: true,
  }
  const windowsTarget = 'C:\\Users\\alice\\.harnessdesk\\worktrees\\repo-abc\\feature'

  await assert.rejects(
    putBack(
      repo,
      windowsTarget,
      'feature',
      new Error('checkout failed'),
      repo,
      [],
      async () => [fakeWorktree],
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /so the worktree was put back from its branch/)
      assert.doesNotMatch(error.message, /could not be put back/)
      return true
    },
  )
})
test('a worktree starts from the branch it was told to, not from HEAD', async (t) => {
  const { repo, worktrees } = await fixture(t)
  // A second branch with a commit the main branch does not have, so "which
  // branch did this start from" has an answer the file system can give.
  await git(repo, 'checkout', '-q', '-b', 'feature')
  await writeFile(join(repo, 'only-on-feature.txt'), 'yes\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'feature work')
  await git(repo, 'checkout', '-q', 'main')

  const off = await worktrees.create(repo, { name: 'from feature', base: 'feature' })
  await stat(join(off.path, 'only-on-feature.txt'))

  // And without a base it is still whatever is checked out.
  const here = await worktrees.create(repo, { name: 'from head' })
  await assert.rejects(() => stat(join(here.path, 'only-on-feature.txt')))
})

// ------------------------------------------------------------- bringing home

for (const operation of ['bringHome', 'mergeBack'] as const) {
  test(`${operation} preserves private configuration in both checkouts when the branch tracks the main checkout's .env`, async (t) => {
    const { repo, worktrees } = await fixture(t)
    await writeFile(join(repo, '.gitignore'), '.env\n.env.local\n')
    await git(repo, 'add', '.gitignore')
    await git(repo, 'commit', '-qm', 'ignore local configuration')
    const original = (await git(repo, 'rev-parse', 'HEAD')).trim()
    const tree = await worktrees.create(repo, { name: 'configuration' })
    await writeFile(join(repo, '.env'), 'private main settings\n')
    await writeFile(join(tree.path, '.env.local'), 'private worktree settings\n')
    await writeFile(join(tree.path, '.env'), 'branch settings\n')
    await git(tree.path, 'add', '-f', '.env')
    await git(tree.path, 'commit', '-qm', 'add branch configuration')
    const incoming = (await git(tree.path, 'rev-parse', 'HEAD')).trim()

    const result = worktrees[operation](tree.path).catch((error: unknown) => error)
    const refusal = await result
    assert.equal(await readFile(join(repo, '.env'), 'utf8'), 'private main settings\n')
    assert.equal(await readFile(join(tree.path, '.env.local'), 'utf8'), 'private worktree settings\n')
    assert.ok(refusal instanceof Error)
    assert.match(refusal.message, /\.env\b/)
    assert.equal((await git(repo, 'rev-parse', 'HEAD')).trim(), original)
    assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'main')
    assert.equal((await git(tree.path, 'rev-parse', 'HEAD')).trim(), incoming)
    assert.equal((await worktrees.list(repo)).find((entry) => entry.path === tree.path)?.branch, tree.branch)
  })
}

test('bringing a worktree home keeps both checkouts when a mixed folder contains an ignored file', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, '.gitignore'), '.env\n')
  await git(repo, 'add', '.gitignore')
  await git(repo, 'commit', '-qm', 'ignore local settings')
  const tree = await worktrees.create(repo, { name: 'shared settings' })
  await mkdir(join(repo, 'local'))
  await writeFile(join(repo, 'local', '.env'), 'private main settings\n')
  await writeFile(join(repo, 'local', 'notes.txt'), 'private notes\n')
  await writeFile(join(tree.path, '.env'), 'private worktree settings\n')
  await mkdir(join(tree.path, 'local'))
  await writeFile(join(tree.path, 'local', '.env'), 'branch settings\n')
  await git(tree.path, 'add', '-f', 'local/.env')
  await git(tree.path, 'commit', '-qm', 'add shared settings')

  await assert.rejects(worktrees.bringHome(tree.path), /local\/\.env/)
  assert.equal(await readFile(join(repo, 'local', '.env'), 'utf8'), 'private main settings\n')
  assert.equal(await readFile(join(repo, 'local', 'notes.txt'), 'utf8'), 'private notes\n')
  assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'private worktree settings\n')
  assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'main')
  assert.equal((await git(tree.path, 'branch', '--show-current')).trim(), tree.branch)
})

test('bringing a worktree home keeps both checkouts when the incoming path list is incomplete',
  { skip: process.platform === 'win32' }, async (t) => {
    const { repo, worktrees } = await fixture(t)
    await writeFile(join(repo, '.gitignore'), '.env\n.env.local\n')
    await git(repo, 'add', '.gitignore')
    await git(repo, 'commit', '-qm', 'ignore local settings')
    const tree = await worktrees.create(repo, { name: 'shared settings' })
    await writeFile(join(repo, '.env'), 'private main settings\n')
    await writeFile(join(tree.path, '.env.local'), 'private worktree settings\n')
    await writeFile(join(tree.path, '.env'), 'branch settings\n')
    await git(tree.path, 'add', '-f', '.env')
    await git(tree.path, 'commit', '-qm', 'add shared settings')

    const realGit = (await run('which', ['git'])).stdout.trim()
    const bin = join(repo, '..', 'bin')
    await mkdir(bin)
    await writeFile(join(bin, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process')
const args = process.argv.slice(2)
if (args.includes('diff-tree')) process.stdout.write('.en')
else process.exitCode = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' }).status ?? 1
`, { mode: 0o755 })
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    const refusal = await worktrees.bringHome(tree.path).catch((error: unknown) => error)
      .finally(() => { process.env.PATH = path })

    assert.equal(await readFile(join(repo, '.env'), 'utf8'), 'private main settings\n')
    assert.equal(await readFile(join(tree.path, '.env.local'), 'utf8'), 'private worktree settings\n')
    assert.ok(refusal instanceof Error)
    assert.match(refusal.message, /No checkout files were changed\./)
    assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'main')
    assert.equal((await git(tree.path, 'branch', '--show-current')).trim(), tree.branch)
  })

test('bringing a worktree home keeps an ignored file in the way of an incoming directory', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, '.gitignore'), '/private/\n')
  await git(repo, 'add', '.gitignore')
  await git(repo, 'commit', '-qm', 'ignore local configuration')
  const tree = await worktrees.create(repo, { name: 'shared settings' })
  await mkdir(join(repo, 'private'))
  await writeFile(join(repo, 'private', 'settings'), 'private main settings\n')
  await mkdir(join(tree.path, 'private', 'settings'), { recursive: true })
  await writeFile(join(tree.path, 'private', 'settings', 'shared'), 'branch settings\n')
  await git(tree.path, 'add', '-f', 'private/settings/shared')
  await git(tree.path, 'commit', '-qm', 'add shared settings')
  await writeFile(join(tree.path, 'private', 'local'), 'private worktree settings\n')

  await assert.rejects(worktrees.bringHome(tree.path), /private\/settings/)
  assert.equal(await readFile(join(repo, 'private', 'settings'), 'utf8'), 'private main settings\n')
  assert.equal(await readFile(join(tree.path, 'private', 'local'), 'utf8'), 'private worktree settings\n')
})

/**
 * The ordinary hand-back: the branch ends up checked out in the main
 * checkout, the side checkout is gone, and every commit made out there is
 * reachable from where you now are. Nothing is merged into whatever the main
 * tree was on — that branch is simply left behind, and named so the interface
 * can say so.
 */
test('bringing a worktree home checks its branch out in the main checkout', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, '.gitignore'), '/private/\n')
  await git(repo, 'add', '.gitignore')
  await git(repo, 'commit', '-qm', 'ignore local configuration')
  await mkdir(join(repo, 'private'))
  await writeFile(join(repo, 'private', '.env'), 'private main settings\n')
  const tree = await worktrees.create(repo, { name: 'Fix the parser' })
  await mkdir(join(tree.path, 'private'))
  await writeFile(join(tree.path, 'private', 'parser.txt'), 'fixed\n')
  await git(tree.path, 'add', '-f', 'private/parser.txt')
  await git(tree.path, 'commit', '-q', '-m', 'fix the parser')
  const done = (await git(tree.path, 'rev-parse', 'HEAD')).trim()

  const home = await worktrees.bringHome(tree.path)

  assert.equal(home.branch, 'harnessdesk/fix-the-parser')
  assert.equal(home.from, 'main', 'and says which branch was left behind')
  assert.equal(home.root, repo)
  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'harnessdesk/fix-the-parser')
  assert.equal((await git(repo, 'rev-parse', 'HEAD')).trim(), done, 'the work is what is checked out')
  assert.equal(await readFile(join(repo, 'private', 'parser.txt'), 'utf8'), 'fixed\n')
  assert.equal(await readFile(join(repo, 'private', '.env'), 'utf8'), 'private main settings\n')
  await assert.rejects(stat(tree.path), 'the side checkout is gone')
  assert.equal(
    (await worktrees.list(repo)).length,
    1,
    'and git no longer lists it',
  )
})

/**
 * The refusal that protects work. Removing the worktree is not optional —
 * git will not check out a branch two trees hold — so uncommitted work there
 * would be destroyed by the move. It is refused with the same error and the
 * same file list `remove` gives, and there is no force: discarding the work
 * is the opposite of bringing it back.
 */
test('bringing home refuses uncommitted work rather than destroying it', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'half done' })
  await writeFile(join(tree.path, 'shared.txt'), 'half\n')
  await writeFile(join(tree.path, 'scratch.txt'), 'notes\n')

  await assert.rejects(worktrees.bringHome(tree.path), (error: unknown) => {
    assert.ok(error instanceof WorktreeDirtyError)
    assert.equal(error.changes.modified, 1)
    assert.equal(error.changes.untracked, 1)
    assert.deepEqual([...error.changes.files].sort(), ['scratch.txt', 'shared.txt'])
    return true
  })

  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'main', 'nothing moved')
  assert.equal(await readFile(join(tree.path, 'scratch.txt'), 'utf8'), 'notes\n', 'and nothing was lost')
})

/** What the main checkout holds when it would not take the branch, each after the branch changed `shared.txt` and added `added.txt`. */
const inTheWay: Readonly<Record<string, { readonly names: RegExp; readonly does: (repo: string) => Promise<unknown> }>> = {
  'an edit': { names: /shared\.txt/, does: repo => writeFile(join(repo, 'shared.txt'), 'mine\n') },
  'a staged edit': { names: /shared\.txt/, does: async repo => { await writeFile(join(repo, 'shared.txt'), 'mine\n'); await git(repo, 'add', '-A') } },
  'a staged rename': { names: /shared\.txt/, does: repo => git(repo, 'mv', 'shared.txt', 'renamed.txt') },
  'a deletion': { names: /shared\.txt/, does: repo => rm(join(repo, 'shared.txt')) },
  'a staged deletion': { names: /shared\.txt/, does: repo => git(repo, 'rm', '-q', 'shared.txt') },
  'a new file': { names: /added\.txt/, does: repo => writeFile(join(repo, 'added.txt'), 'mine\n') },
  'a staged new file': { names: /added\.txt/, does: async repo => { await writeFile(join(repo, 'added.txt'), 'mine\n'); await git(repo, 'add', '-A') } },
  'a staged new folder': { names: /added\.txt\/mine/, does: async repo => { await mkdir(join(repo, 'added.txt')); await writeFile(join(repo, 'added.txt', 'mine'), 'mine\n'); await git(repo, 'add', '-A') } },
  'a conflict elsewhere': { names: /notes\.txt/, does: async repo => {
    await git(repo, 'checkout', '-q', '-b', 'other', 'HEAD~1')
    await writeFile(join(repo, 'notes.txt'), 'other\n')
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '-q', '-m', 'other notes')
    await git(repo, 'checkout', '-q', 'main')
    await git(repo, 'merge', '-q', 'other').catch(() => {})
  } },
  'commits no branch has': { names: /2 commits no branch has/, does: async repo => {
    await git(repo, 'checkout', '-q', '--detach')
    for (const what of ['one', 'two']) await git(repo, 'commit', '-q', '--allow-empty', '-m', what)
  } },
  'a Git that stopped half way': { names: /index\.lock/, does: repo => writeFile(join(repo, '.git', 'index.lock'), '') },
  'the branch in one more worktree': { names: /twin/, does: repo => git(repo, 'worktree', 'add', '-q', '--force', join(repo, '..', 'twin'), 'harnessdesk/rewrite') },
}

for (const [what, { names, does }] of Object.entries(inTheWay)) test(`bringing home with ${what} in the main checkout is refused before the worktree goes`, async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, '.gitignore'), '.env\n')
  await writeFile(join(repo, 'notes.txt'), 'notes\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'notes')
  const tree = await worktrees.create(repo, { name: 'rewrite' })
  await writeFile(join(tree.path, 'shared.txt'), 'theirs\n')
  await writeFile(join(tree.path, 'added.txt'), 'theirs\n')
  await git(tree.path, 'add', '-A')
  await git(tree.path, 'commit', '-q', '-m', 'rewrite it')
  await writeFile(join(tree.path, '.env'), 'TOKEN=local\n')
  const stood = await stat(tree.path)
  await does(repo)
  const before = await git(repo, 'status', '--porcelain'), at = (await git(repo, 'rev-parse', 'HEAD')).trim()

  await assert.rejects(worktrees.bringHome(tree.path), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, names)
    assert.doesNotMatch(error.message, /put back|could not remove|Command failed/)
    return true
  })

  assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'TOKEN=local\n', 'what only this folder has is still there')
  assert.equal((await stat(tree.path)).ino, stood.ino, 'it is the same folder')
  assert.equal((await git(repo, 'rev-parse', 'HEAD')).trim(), at)
  assert.equal(await git(repo, 'status', '--porcelain'), before, 'and the main checkout is as it was')
})

test('an edit made in the main checkout while the worktree is looked at stops bringing it home too', async (t) => {
  const { repo, stateDir, worktrees } = await fixture(t)
  await writeFile(join(repo, '.gitignore'), '.env\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'ignore .env')
  const tree = await worktrees.create(repo, { name: 'rewrite' })
  await writeFile(join(tree.path, 'shared.txt'), 'theirs\n')
  await git(tree.path, 'commit', '-qam', 'rewrite it')
  await writeFile(join(tree.path, '.env'), 'TOKEN=local\n')

  let asked = 0
  await assert.rejects(bringHome(tree.path, { stateDir, assertUnused: () => {
    // The second time is right before the folder is moved aside, after the first look.
    if (++asked === 2) fs.writeFileSync(join(repo, 'shared.txt'), 'mine\n')
  } }), /shared\.txt/)

  assert.ok(asked >= 2)
  assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'TOKEN=local\n')
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'mine\n')
  assert.equal((await git(repo, 'branch', '--show-current')).trim(), 'main')
})

test('a file only touched in the main checkout is no reason to refuse bringing a worktree home', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'rewrite' })
  await writeFile(join(tree.path, 'shared.txt'), 'theirs\n')
  await git(tree.path, 'commit', '-qam', 'rewrite it')
  await utimes(join(repo, 'shared.txt'), new Date(), new Date())

  await worktrees.bringHome(tree.path)
  assert.equal(await readFile(join(repo, 'shared.txt'), 'utf8'), 'theirs\n')
})

/** A switch that fails for something nobody can know before it: a filter that writes `shared.txt` in a worktree and not in the main checkout. */
const switchFails = async (repo: string, smudge = 'test -f .git && cat'): Promise<void> => {
  await mkdir(join(repo, '.git', 'info'), { recursive: true })
  await writeFile(join(repo, '.git', 'info', 'attributes'), 'shared.txt filter=picky\n')
  await git(repo, 'config', 'filter.picky.clean', 'cat')
  await git(repo, 'config', 'filter.picky.smudge', smudge)
  await git(repo, 'config', 'filter.picky.required', 'true')
}

/**
 * The window this verb has to survive: the worktree must be removed before
 * the branch can be checked out, so a checkout that fails for a reason nobody
 * could know before would leave the work with no checkout at all. It is put
 * back on its branch, and git's own sentence — not "Command failed: git -C
 * /long/path" — is what comes out.
 */
test('a main checkout that fails at the switch keeps its worktree', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'rewrite' })
  await writeFile(join(tree.path, 'shared.txt'), 'theirs\n')
  await git(tree.path, 'add', '-A')
  await git(tree.path, 'commit', '-q', '-m', 'rewrite it')
  await switchFails(repo)

  await assert.rejects(worktrees.bringHome(tree.path), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /could not switch to harnessdesk\/rewrite/)
    assert.match(error.message, /filter/, "git's own words, not ours")
    return true
  })

  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'main')
  const listed = await worktrees.list(repo)
  assert.equal(listed.length, 2, 'the worktree is back')
  const back = listed.find((entry) => entry.path === tree.path)
  assert.equal(back?.branch, 'harnessdesk/rewrite', 'on its own branch, as it was')
  assert.equal(await readFile(join(tree.path, 'shared.txt'), 'utf8'), 'theirs\n', 'with its work intact')
})

/** The main checkout is already home, and a detached one has nothing to check out. */
test('bringing home refuses the main checkout and a detached worktree', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await assert.rejects(worktrees.bringHome(repo), /already home/)

  const tree = await worktrees.create(repo, { name: 'detached' })
  await git(tree.path, 'checkout', '-q', '--detach')
  await assert.rejects(worktrees.bringHome(tree.path), /not on a branch/)
  assert.equal((await worktrees.list(repo)).length, 2, 'and left it alone')
})

/**
 * The host method is the boundary, not the menu. The header offers this verb
 * only on HarnessDesk's own worktrees, but anything that can name a path on
 * the wire reaches it, and a checkout the person made is theirs to move — the
 * same line `remove` holds.
 */
test('bringing home refuses a worktree HarnessDesk did not create, and touches nothing', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const theirs = join(repo, '..', 'theirs')
  await git(repo, 'worktree', 'add', '-q', '-b', 'theirs', theirs)

  await assert.rejects(worktrees.bringHome(theirs), /not created by HarnessDesk/)

  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'main', 'the main checkout did not move')
  assert.ok((await stat(theirs)).isDirectory(), 'their checkout is still there')
  assert.equal((await worktrees.list(repo)).length, 2, 'and git still lists it')
})

/**
 * When putting it back fails as well, the error says so. A filter that cannot
 * write the branch's file fails in the main checkout, and then in the worktree
 * for the same reason. The folder is gone by then, and "left where it was"
 * would send the person looking for it.
 */
test('a worktree git will not put back is reported as gone, not as left in place', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'twice' })
  await writeFile(join(tree.path, 'shared.txt'), 'the work\n')
  await git(tree.path, 'commit', '-qam', 'the work')
  const done = (await git(tree.path, 'rev-parse', 'HEAD')).trim()
  await switchFails(repo, 'false')

  await assert.rejects(worktrees.bringHome(tree.path), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.doesNotMatch(error.message, /left where it was/, 'no recovery that did not happen')
    assert.match(error.message, /could not be put back/)
    assert.match(error.message, /filter/, "git's own words")
    return true
  })

  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'main', 'the main checkout did not move')
  assert.equal((await git(repo, 'rev-parse', 'harnessdesk/twice')).trim(), done, 'and the branch keeps its commit')
})

/**
 * Git runs a post-checkout hook after the switch and returns the hook's exit
 * status as checkout's own, so a failing hook reads as a refused checkout
 * that has in fact happened. Where the main checkout is afterwards decides
 * it: the branch is home, and there is nothing to put back. What git said is
 * not dropped, though: it reaches the caller as a warning.
 */
test('a failing post-checkout hook after the switch still brings the branch home, and says what git reported', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'hooked' })
  const hooks = join(repo, '..', 'hooks')
  await mkdir(hooks)
  await writeFile(join(hooks, 'post-checkout'), '#!/bin/sh\necho "the hook says no" >&2\nexit 1\n', { mode: 0o755 })
  await git(repo, 'config', 'core.hooksPath', hooks)

  const home = await worktrees.bringHome(tree.path)

  assert.equal(home.branch, 'harnessdesk/hooked')
  assert.equal(home.from, 'main')
  assert.match(home.warning ?? '', /the hook says no/, "git's words for the hook reach the caller")
  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'harnessdesk/hooked', 'the switch happened')
  await assert.rejects(stat(tree.path), 'the side checkout is gone')
  assert.equal((await worktrees.list(repo)).length, 1, 'and git no longer lists it')
})

/**
 * Putting a worktree back restores what git tracks. What it ignores — an
 * `.env`, `node_modules` — was in the folder `worktree remove` deleted, and
 * `git status` never counted it, so "left where it was" was untrue exactly
 * when the worktree had been used. The refusal names what did not come back.
 */
test('a worktree put back after a refused switch names what git ignores there, which did not come back', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, '.gitignore'), '.env\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'ignore .env')
  const tree = await worktrees.create(repo, { name: 'configured' })
  await writeFile(join(tree.path, '.env'), 'TOKEN=local\n')
  await writeFile(join(tree.path, 'shared.txt'), 'theirs\n')
  await git(tree.path, 'add', 'shared.txt')
  await git(tree.path, 'commit', '-q', '-m', 'rewrite it')
  await switchFails(repo)

  await assert.rejects(worktrees.bringHome(tree.path), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.doesNotMatch(error.message, /left where it was/, 'the folder was rebuilt, not left')
    assert.match(error.message, /put back from its branch/)
    assert.match(error.message, /\.env/, 'names what git ignores there')
    return true
  })

  assert.equal((await git(tree.path, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'harnessdesk/configured', 'the worktree is back on its branch')
  await assert.rejects(stat(join(tree.path, '.env')), 'and the .env did not come back, as the error says')
})

/**
 * The removal is the first thing that changes anything, and git can refuse it:
 * a locked worktree, a submodule, a file the agent wrote in between. Its
 * refusal is git's sentence like every other one this verb gives, not
 * "Command failed: git -C /long/path", and nothing has moved yet.
 */
test('a removal git refuses is said in its own words, and nothing moves', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'held' })
  await git(repo, 'worktree', 'lock', '--reason', 'kept for a reason', tree.path)

  await assert.rejects(worktrees.bringHome(tree.path), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.doesNotMatch(error.message, /Command failed/)
    assert.match(error.message, /could not remove the worktree/)
    assert.match(error.message, /locked/, "git's own reason")
    return true
  })
  await assert.rejects(worktrees.remove(tree.path), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.doesNotMatch(error.message, /Command failed/, 'and the same for a plain removal')
    assert.match(error.message, /locked/)
    return true
  })

  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'main', 'nothing moved')
  assert.ok((await stat(tree.path)).isDirectory(), 'the worktree is still there')
})

/** A main checkout on no branch takes the worktree's, and `from` says it was on none. */
test("a main checkout on no branch takes the worktree's branch, and says it was on none", async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'from detached' })
  await git(repo, 'checkout', '-q', '--detach')

  const home = await worktrees.bringHome(tree.path)

  assert.equal(home.from, null)
  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'harnessdesk/from-detached')
})

/**
 * Whether the worktree is back is read from git's listing, not from the exit
 * status of `worktree add`: a failing post-checkout hook makes the re-add exit
 * non-zero once the tree is already back. A refused switch with such a hook
 * is the case that tells the two apart.
 */
test('a worktree put back by a re-add whose hook failed is reported as put back', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const tree = await worktrees.create(repo, { name: 'hooked back' })
  await writeFile(join(tree.path, 'shared.txt'), 'theirs\n')
  await git(tree.path, 'add', 'shared.txt')
  await git(tree.path, 'commit', '-q', '-m', 'rewrite it')
  await switchFails(repo)
  const hooks = join(repo, '..', 'hooks')
  await mkdir(hooks)
  await writeFile(join(hooks, 'post-checkout'), '#!/bin/sh\necho "the hook says no" >&2\nexit 1\n', { mode: 0o755 })
  await git(repo, 'config', 'core.hooksPath', hooks)

  await assert.rejects(worktrees.bringHome(tree.path), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /put back from its branch/)
    assert.doesNotMatch(error.message, /could not be put back/)
    return true
  })
  assert.equal((await git(tree.path, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'harnessdesk/hooked-back', 'and it is back')
})

/**
 * The main checkout's own uncommitted work comes along: `git checkout` carries
 * edits the two branches do not disagree about, and the dialog says so. This
 * pins that the switch stays an ordinary checkout, with no `--force` to drop them.
 */
test("the main checkout's uncommitted edits come along onto the branch", async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, 'notes.txt'), 'notes\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'notes')
  const tree = await worktrees.create(repo, { name: 'carry' })
  await writeFile(join(repo, 'notes.txt'), 'notes, edited and not committed\n')

  await worktrees.bringHome(tree.path)

  assert.equal((await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), 'harnessdesk/carry')
  assert.equal(await readFile(join(repo, 'notes.txt'), 'utf8'), 'notes, edited and not committed\n', 'the edit came along')
})

test('a staged rename origin is not an ignored entry', async (t) => {
  const { repo, worktrees } = await fixture(t)
  await writeFile(join(repo, '!! source'), 'rename me\n')
  await writeFile(join(repo, '.gitignore'), 'ignored.txt\nignored-dir/\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '-m', 'prepare rename')
  const wt = await worktrees.create(repo, { name: 'rename-origin' })
  await git(wt.path, 'mv', '!! source', 'renamed.txt')
  await writeFile(join(wt.path, 'shared.txt'), 'modified\n')
  await writeFile(join(wt.path, 'untracked.txt'), 'untracked\n')

  const cleanIgnored = await worktrees.changes(wt.path)
  assert.equal(cleanIgnored.modified, 2)
  assert.equal(cleanIgnored.untracked, 1)
  assert.deepEqual([...cleanIgnored.files].sort(), ['renamed.txt', 'shared.txt', 'untracked.txt'])
  assert.equal(cleanIgnored.ignoredCount, 0)
  assert.deepEqual(cleanIgnored.ignored, [])

  await writeFile(join(wt.path, 'ignored.txt'), 'ignored\n')
  await mkdir(join(wt.path, 'ignored-dir'), { recursive: true })
  await writeFile(join(wt.path, 'ignored-dir', 'child.txt'), 'ignored\n')
  const withIgnored = await worktrees.changes(wt.path)
  assert.equal(withIgnored.modified, 2)
  assert.equal(withIgnored.untracked, 1)
  assert.equal(withIgnored.ignoredCount, 2)
  assert.deepEqual([...withIgnored.ignored].sort(), ['ignored-dir/', 'ignored.txt'])
})

test('what git ignores is named before the folder goes, and a file is told from a rebuildable folder', async (t) => {
  /* #209: `git status` counts none of this, so the checkout reads as clean and
     `git worktree remove` deletes it without being forced. An `.env` that was
     never in git is then unrecoverable, which is why the inventory the dialogs
     read has to carry it. */
  const { repo, worktrees } = await fixture(t)
  const wt = await worktrees.create(repo, { name: 'secrets' })
  await writeFile(join(wt.path, '.gitignore'), '.env\nnode_modules/\n')
  await git(wt.path, 'add', '.gitignore')
  await git(wt.path, 'commit', '-q', '-m', 'ignore them')
  await writeFile(join(wt.path, '.env'), 'TOKEN=never-in-git\n')
  await mkdir(join(wt.path, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(wt.path, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')

  const held = await worktrees.changes(wt.path)
  // The control, and the whole reason this was a bug: git calls the tree clean.
  assert.equal(held.modified + held.untracked, 0, 'status counts none of it')
  assert.deepEqual([...held.ignored].sort(), ['.env', 'node_modules/'], 'collapsed per directory')
  assert.equal(held.ignoredCount, 2)

  // And the removal takes them anyway, without force — the fact the dialogs
  // now say out loud before anyone presses it.
  await worktrees.remove(wt.path)
  await assert.rejects(() => stat(join(wt.path, '.env')))
})

/** A worktree whose project has a package, with these files put beside it. All of them are ignored. */
const withIgnored = async (t: Parameters<typeof fixture>[0], files: readonly string[]) => {
  const { repo, worktrees } = await fixture(t)
  const wt = await worktrees.create(repo, { name: 'ignored-work' })
  await writeFile(join(wt.path, 'package.json'), '{}\n')
  await writeFile(join(wt.path, '.gitignore'), '.env\nnode_modules/\ndist/\nuploads/\ndata/\n')
  await git(wt.path, 'add', '-A')
  await git(wt.path, 'commit', '-q', '-m', 'ignore them')
  for (const file of files) {
    await mkdir(dirname(join(wt.path, file)), { recursive: true })
    await writeFile(join(wt.path, file), 'made here\n')
  }
  return { path: wt.path, worktrees }
}

test('before the folder goes, only packages and build output are said to be made again', async (t) => {
  const { path, worktrees } = await withIgnored(t, ['node_modules/pkg/index.js', 'uploads/photo.png', 'data/records.csv', 'dist/index.js'])
  const asked = await worktrees.changes(path, undefined, { toAsk: true })
  assert.deepEqual([...asked.rebuildable ?? []].sort(), ['dist/', 'node_modules/'])
  assert.deepEqual([...asked.ignored.slice(0, 2)].sort(), ['data/', 'uploads/'], 'what is only here comes first')
  assert.equal(asked.ignoredCount, 4)
  assert.equal((await worktrees.changes(path)).rebuildable, undefined, 'nobody is asked, so nothing is looked at')
})

test('a file of the person’s own in a build folder is named, and the folder is not said to be made again', async (t) => {
  const { path, worktrees } = await withIgnored(t, ['node_modules/pkg/index.js', 'dist/index.js', 'dist/notes.txt'])
  const asked = await worktrees.changes(path, undefined, { toAsk: true })
  assert.deepEqual(asked.rebuildable, ['node_modules/'])
  assert.deepEqual(asked.ownInside, ['dist/notes.txt'])
})

test('what is only here is named though the list of what git ignores is cut', async (t) => {
  const { path, worktrees } = await withIgnored(t, ['uploads/photo.png'])
  const many = Array.from({ length: 60 }, (_, at) => `packages/p${String(at).padStart(2, '0')}`)
  for (const folder of many) {
    await mkdir(join(path, folder, 'dist'), { recursive: true })
    await writeFile(join(path, folder, 'package.json'), '{}\n')
    await writeFile(join(path, folder, 'dist', 'index.js'), '1\n')
  }
  await git(path, 'add', '-A')
  await git(path, 'commit', '-q', '-m', 'packages')
  const asked = await worktrees.changes(path, undefined, { toAsk: true })
  assert.equal(asked.ignored[0], 'uploads/')
  assert.equal(asked.ignoredCount, 61)
  assert.ok(asked.ignored.length < 61)
  assert.ok(asked.rebuildable?.every(entry => asked.ignored.includes(entry)))
})

test('what is only here is named also when the caller read what the worktree holds before', async (t) => {
  const { path, worktrees } = await withIgnored(t, [])
  for (let at = 0; at < 60; at += 1) {
    const folder = join(path, `packages/p${String(at).padStart(2, '0')}`)
    await mkdir(join(folder, 'dist'), { recursive: true })
    await writeFile(join(folder, 'package.json'), '{}\n')
    await writeFile(join(folder, 'dist', 'index.js'), '1\n')
  }
  await writeFile(join(path, 'packages/p59/dist/notes.txt'), 'mine\n')
  await git(path, 'add', '-A')
  await git(path, 'commit', '-q', '-m', 'packages')
  await mkdir(join(path, 'zz-uploads'), { recursive: true })
  await writeFile(join(path, 'zz-uploads', '.env'), 'KEY=1\n')
  const held = await inventory(path, { allChanges: true, allIgnored: true })
  const asked = await worktrees.changes(path, held, { toAsk: true })
  // Git names all sixty `dist/` folders before `zz-uploads/.env`.
  assert.ok(asked.ignored.includes('zz-uploads/.env'), asked.ignored.slice(0, 4).join())
  assert.ok(asked.ignored.includes('packages/p59/dist/'))
  assert.deepEqual(asked.ownInside, ['packages/p59/dist/notes.txt'])
  assert.equal(asked.ignoredCount, 61)
  assert.equal(asked.rebuildableCount, 59)
  assert.ok(asked.ignored.length < 61)
})

test('a question that gave up on a slow file holds up nothing that comes after it', async (t) => {
  const { path, worktrees } = await withIgnored(t, ['dist/server'])
  const readFile = fs.promises.readFile
  let release = (): void => {}
  const slow = new Promise<void>(done => { release = done })
  t.mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof readFile>) => {
    if (String(args[0]).endsWith('dist/server')) await slow
    return readFile(...args)
  })
  assert.equal((await worktrees.changes(path, undefined, { toAsk: true, deadlineMs: 400 })).rebuildable, undefined)
  // The person has pressed Remove meanwhile: its own look is asked of the disk, not refused on this one's word.
  assert.equal((await inventory(path)).ignoredCount, 1)
  release()
})

test('files of the person’s own beyond the list are still counted', async (t) => {
  const { path, worktrees } = await withIgnored(t, ['dist/index.js', ...Array.from({ length: 60 }, (_, at) => `dist/note-${at}.txt`)])
  const asked = await worktrees.changes(path, undefined, { toAsk: true })
  assert.equal(asked.ownInsideCount, 60)
  assert.ok(asked.ownInside!.length < 60)
})

test('when it cannot be told in time, nothing is said to be made again', async (t) => {
  const { path, worktrees } = await withIgnored(t, ['node_modules/pkg/index.js', 'uploads/photo.png'])
  const asked = await worktrees.changes(path, undefined, { toAsk: true, deadlineMs: 0 })
  assert.equal(asked.rebuildable, undefined)
  assert.equal(asked.ownInside, undefined)
  assert.deepEqual([...asked.ignored].sort(), ['node_modules/', 'uploads/'])
})

test('the removal dialog names ignored files when Git hides untracked files', async (t) => {
  const { repo, worktrees } = await fixture(t)
  const wt = await worktrees.create(repo, { name: 'local-settings' })
  await writeFile(join(wt.path, '.gitignore'), '.env.local\nnode_modules/\n')
  await git(wt.path, 'add', '.gitignore')
  await git(wt.path, 'commit', '-q', '-m', 'ignore local settings')
  await git(wt.path, 'config', '--local', 'status.showUntrackedFiles', 'no')
  await writeFile(join(wt.path, '.env.local'), 'local settings\n')
  await mkdir(join(wt.path, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(wt.path, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')

  const held = await worktrees.changes(wt.path)
  assert.equal(held.modified + held.untracked, 0)
  assert.deepEqual([...held.ignored].sort(), ['.env.local', 'node_modules/'])
  assert.equal(held.ignoredCount, 2, 'the dialog must still warn before removal')
  assert.equal(await readFile(join(wt.path, '.env.local'), 'utf8'), 'local settings\n')
})

test('parseWorktreeList handles CRLF line endings from git worktree list on Windows (#469)', () => {
  const porcelain = [
    'worktree C:/repo',
    'HEAD a1b2c3d4e5f6',
    'branch refs/heads/main',
    '',
    'worktree C:/repo/wt-feature',
    'HEAD 1234567890ab',
    'branch refs/heads/feature',
    '',
    'worktree C:/repo/wt-detached',
    'HEAD fedcba098765',
    'detached',
    '',
    '',
  ].join('\r\n')

  const parsed = parseWorktreeList(porcelain, 'C:/Users/dev/.harnessdesk/worktrees')
  assert.equal(parsed.length, 3)

  assert.deepEqual(parsed[0], {
    path: 'C:/repo',
    branch: 'main',
    head: 'a1b2c3d4e5f6',
    isMain: true,
    managed: false,
  })

  assert.deepEqual(parsed[1], {
    path: 'C:/repo/wt-feature',
    branch: 'feature',
    head: '1234567890ab',
    isMain: false,
    managed: false,
  })

  assert.deepEqual(parsed[2], {
    path: 'C:/repo/wt-detached',
    branch: null,
    head: 'fedcba098765',
    isMain: false,
    managed: false,
  })
})


test('samePath preserves literal POSIX backslashes, casing and Windows-looking names', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
  assert.equal(samePath('/x/a/b', '/x/a\\b'), false)
  assert.equal(samePath('/x/a\\b', '/x/a\\b'), true)
  assert.equal(samePath('/x/A', '/x/a'), false)
  assert.equal(samePath('/x/a/', '/x/a'), false)
  assert.equal(samePath('C:/a/b', 'c:/a/b'), false)
  assert.equal(samePath('C:/a/b', 'C:\\a\\b'), false)
})


test('managed worktree confinement preserves POSIX backslashes and Windows-looking names', { skip: process.platform === 'win32' }, () => {
  assert.equal(isManagedWorktree('/review/a\\b/child', '/review/a/b'), false)
  assert.equal(isManagedWorktree('/review/a/b/child', '/review/a\\b'), false)
  assert.equal(isManagedWorktree('/review/a\\b/child', '/review/a\\b'), true)
  assert.equal(isManagedWorktree('c:/review/child', 'C:/Review'), false)
})

test('open repository confinement refuses a POSIX slash/backslash collision', { skip: process.platform === 'win32' }, async (t) => {
  const { repo } = await fixture(t)
  const base = join(repo, '..')
  const admitted = join(base, 'a', 'b')
  const foreign = join(base, 'a\\b')
  await Promise.all([mkdir(admitted, { recursive: true }), mkdir(foreign)])
  await git(foreign, 'init', '-q', '-b', 'main')
  await git(admitted, 'init', '-q', '-b', 'main')
  assert.equal(await openRepositoryRoot(foreign, [foreign]), foreign)
  await assert.rejects(() => openRepositoryRoot(foreign, [admitted]), /not a project opened here/)
  await assert.rejects(() => openRepositoryRoot(admitted, [foreign]), /not a project opened here/)
})


/** Simulate a slow tree write after real Git has registered a partial checkout.
 * The default limits are scaled 1,000:1, so 40 ms stands for a 40 s write. */
const slowCheckout = (delay: number, started?: () => void): NonNullable<Parameters<typeof createDetached>[2]> =>
  async (command, args, options) => {
    assert.equal(command, 'git')
    const partial = await run(command, [...args.slice(0, -2), '--no-checkout', ...args.slice(-2)])
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => finish(Object.assign(new Error('checkout write killed at its limit'), { killed: true })), options.timeout >= 30_000 ? options.timeout / 1000 : options.timeout)
      const write = setTimeout(() => finish(), delay)
      const stopped = () => finish(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
      const finish = (error?: Error) => {
        clearTimeout(timeout)
        clearTimeout(write)
        options.signal?.removeEventListener('abort', stopped)
        if (error) reject(error)
        else resolve()
      }
      options.signal?.addEventListener('abort', stopped, { once: true })
      if (options.signal?.aborted) stopped()
      started?.()
    })
    const path = args.at(-2)!
    await run('git', ['-C', path, 'reset', '--hard', args.at(-1)!])
    return partial
  }

const assertNoCheckouts = async (repo: string, stateDir: string) => {
  assert.equal((await git(repo, 'worktree', 'list', '--porcelain')).split('worktree ').length - 1, 1, 'no partial worktree entry')
  assert.deepEqual(await readdir(await worktreeHome(repo, stateDir)), [], 'no partial checkout folder')
}

test('a detached check checkout slower than a Git read succeeds within its own limit (#1348)', async (t) => {
  const { repo, stateDir } = await fixture(t)
  const at = (await git(repo, 'rev-parse', 'HEAD')).trim()
  const path = await createDetached(repo, { name: 'check-slow', at, stateDir }, slowCheckout(40))
  assert.equal(await readFile(join(path, 'shared.txt'), 'utf8'), 'original\n')
})

for (const [timeoutMs, delay, limit] of [[20, 100, '20 ms'], [undefined, 220, '3 minutes']] as const) test(`a checkout timeout names its ${limit} limit and immediately removes its partial tree and entry (#1348)`, async (t) => {
  const { repo, stateDir } = await fixture(t)
  const at = (await git(repo, 'rev-parse', 'HEAD')).trim()
  await assert.rejects(createDetached(repo, { name: 'check-timeout', at, stateDir, timeoutMs }, slowCheckout(delay)), new RegExp(`cutting the checkout took longer than ${limit}`, 'i'))
  await assertNoCheckouts(repo, stateDir)
})

test('stopping a checkout interrupts its write and removes its partial tree and entry (#1348)', async (t) => {
  const { repo, stateDir } = await fixture(t)
  const at = (await git(repo, 'rev-parse', 'HEAD')).trim()
  const controller = new AbortController()
  await assert.rejects(createDetached(repo, { name: 'check-stopped', at, stateDir, signal: controller.signal }, slowCheckout(100, () => controller.abort())), /checkout.*stopped/i)
  await assertNoCheckouts(repo, stateDir)
})


test('aborted checkout cleanup waits for the Git child to exit (#1348)', { skip: process.platform === 'win32' }, async (t) => {
  const { repo, stateDir } = await fixture(t)
  const at = (await git(repo, 'rev-parse', 'HEAD')).trim()
  const realGit = (await run('which', ['git'])).stdout.trim()
  const bin = join(repo, '..', 'bin')
  const started = join(bin, 'started')
  const exited = join(bin, 'exited')
  await mkdir(bin)
  // A real child that registers a tree, then delays exit on SIGTERM. The
  // marker proves cleanup awaited termination rather than AbortError alone.
  await writeFile(join(bin, 'git'), `#!${process.execPath}
const { execFileSync } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('worktree') && args.includes('add')) {
  execFileSync(${JSON.stringify(realGit)}, [...args.slice(0, -2), '--no-checkout', ...args.slice(-2)])
  process.on('SIGTERM', () => setTimeout(() => { writeFileSync(${JSON.stringify(exited)}, 'exited'); process.exit(1) }, 100))
  writeFileSync(${JSON.stringify(started)}, 'started')
  setInterval(() => {}, 1000)
} else process.stdout.write(execFileSync(${JSON.stringify(realGit)}, args))
`, { mode: 0o755 })
  const configNames = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM'] as const
  const originalConfig = configNames.map((name) => [name, process.env[name]] as const)
  await writeFile(join(bin, 'system.gitconfig'), '')
  await writeFile(join(bin, 'global.gitconfig'), '')
  process.env['GIT_CONFIG_SYSTEM'] = join(bin, 'system.gitconfig')
  process.env['GIT_CONFIG_GLOBAL'] = join(bin, 'global.gitconfig')
  t.after(() => {
    for (const [name, value] of originalConfig) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  })
  const originalPath = process.env.PATH
  process.env.PATH = `${bin}:${originalPath}`
  const controller = new AbortController()
  const checkout = createDetached(repo, { name: 'check-child', at, stateDir, signal: controller.signal })
  const rejected = assert.rejects(checkout, /checkout.*stopped/i)
  try {
    const deadline = Date.now() + 10_000
    while (!(await stat(started).catch(() => null))) {
      assert.ok(Date.now() < deadline, 'Git stand-in started')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    controller.abort()
    await rejected
    assert.equal(await readFile(exited, 'utf8'), 'exited', 'the child exited before cleanup returned')
    await assertNoCheckouts(repo, stateDir)
  } finally {
    controller.abort()
    await rejected.catch(() => undefined)
    process.env.PATH = originalPath
  }
})

test('checkout identity reads a repository whose path holds a newline or trailing spaces exactly', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'harnessdesk-identity-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  for (const name of ['plain', 'two\nlines', 'trailing  ']) {
    const repo = join(base, name)
    await run('git', ['init', '-q', '-b', 'main', repo])
    const identity = await shellCheckoutIdentity(repo)
    assert.deepEqual(identity, { checkoutRoot: repo, gitCommonDir: join(repo, '.git'), gitDir: join(repo, '.git') }, JSON.stringify(name))
  }
  const linked = join(base, 'linked\ncheckout')
  await writeFile(join(base, 'plain', 'f.txt'), 'x\n')
  await git(join(base, 'plain'), 'add', '-A')
  await git(join(base, 'plain'), 'commit', '-q', '-m', 'init')
  await git(join(base, 'plain'), 'worktree', 'add', '-q', '-b', 'linked', linked)
  assert.deepEqual(await shellCheckoutIdentity(linked), {
    checkoutRoot: linked,
    gitCommonDir: join(base, 'plain', '.git'),
    // git names the worktree's own directory after the folder, with the newline replaced.
    gitDir: join(base, 'plain', '.git', 'worktrees', 'linked-checkout'),
  })
  assert.equal((await repositoryOf(linked))?.root, join(base, 'plain'))
})

test('git cut off for taking too long says what to do about it', () => {
  const cut = Object.assign(new Error('Command failed: git -C /repo read-tree'), { killed: true, code: null })
  assert.equal((notMade(cut) as Error).message, 'Could not make the worktree: git took too long. Try again when the disk is less busy.')
})

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import { checkoutMarkOf, DIRTY_PATHS_CAP, diffOf, dirtyAtClaim, freshnessOf, mergedAsItStands, projectOf, revisionOf, tipOf, upstreamTipOf } from '../src/evidence/revision.js'
import { RACY_MS } from '../src/evidence/tips.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { tempDir } from './scratch.js'
import './fixtures/own-git.js'

/*
 * What a fact is bound to, and how it stands later: the commit it was true
 * at, and how many commits its branch has taken since — or why nobody can say.
 */

const run = promisify(execFile)

test('checkout marks ignore commits, detect a switch and return, and stay local to a worktree', async () => {
  const { dir, git } = await makeRepo()
  const initial = await checkoutMarkOf(dir)
  assert.ok(initial)
  await writeFile(join(dir, 'README.md'), 'next\n')
  await git('commit', '-q', '-am', 'next')
  assert.equal(await checkoutMarkOf(dir), initial, 'ordinary work does not look like a branch switch')
  const lane = join(tempDir('hd-mark-lane-'), 'checkout')
  await git('worktree', 'add', '-q', '-b', 'lane', lane)
  const isolated = await checkoutMarkOf(lane)
  await git('switch', '-c', 'other')
  const moved = await checkoutMarkOf(dir)
  assert.notEqual(moved, initial)
  await git('switch', 'main')
  assert.notEqual(await checkoutMarkOf(dir), moved)
  assert.notEqual(await checkoutMarkOf(dir), initial, 'same branch and SHA do not hide the excursion')
  assert.equal(await checkoutMarkOf(lane), isolated, 'the person switch leaves a lane alone')
  await git('config', 'core.logAllRefUpdates', 'false')
  await rm(join(dir, '.git', 'logs', 'HEAD'))
  assert.equal(await checkoutMarkOf(dir), null, 'missing history is unknown')
})

test('an arrow is part of the name a person reads, and a claim snapshot keeps the spelling it has on disk', async () => {
  const { dir, git } = await makeRepo()
  await writeFile(join(dir, 'old -> name.md'), 'x\n')
  await git('add', '-A')
  await git('commit', '-q', '-m', 'named')
  await git('mv', 'old -> name.md', 'new -> name.md')
  await writeFile(join(dir, 'a -> b.md'), 'y\n')
  const revision = await revisionOf(dir)
  assert.deepEqual(revision?.dirtyNames, ['new -> name.md', 'a -> b.md'])
  // Claims already on disk are compared in this spelling, so it does not change under them.
  assert.deepEqual(revision?.dirtyPaths, ['name.md" -> "new -> name.md"', 'b.md"'])
})

test('a name Git quotes is read as it is, and a claim snapshot keeps Git’s spelling', async () => {
  const { dir, git } = await makeRepo()
  await git('config', 'core.quotePath', 'true')
  await writeFile(join(dir, 'café.md'), 'x\n')
  await git('add', '-A')
  await git('commit', '-q', '-m', 'named')
  await git('mv', 'café.md', '笔记.md')
  await writeFile(join(dir, 'a "quote"\t\\303.txt'), 'y\n')
  const revision = await revisionOf(dir)
  assert.deepEqual(revision?.dirtyNames, ['笔记.md', 'a "quote"\t\\303.txt'])
  assert.deepEqual(revision?.dirtyFrom, ['café.md', null])
  assert.deepEqual(revision?.dirtyPaths, ['"\\347\\254\\224\\350\\256\\260.md"', '"a \\"quote\\"\\t\\\\303.txt"'])
  assert.deepEqual(revision && dirtyAtClaim(revision), [...revision.dirtyPaths!, 'R  "caf\\303\\251.md" -> "\\347\\254\\224\\350\\256\\260.md"'], 'a claim keeps both names')
})

test('the two names of a rename are told apart by Git’s space, not by any blank in a name', async () => {
  const { dir, git } = await makeRepo()
  // Unquoted, an ideographic space or a no-break space is part of the name Git prints.
  await git('config', 'core.quotePath', 'false')
  await writeFile(join(dir, 'a\u3000b\u00a0c.md'), 'x\n')
  await git('add', '-A')
  await git('commit', '-q', '-m', 'named')
  await git('mv', 'a\u3000b\u00a0c.md', 'new.md')
  const revision = await revisionOf(dir)
  assert.deepEqual(revision?.dirtyNames, ['new.md'])
  assert.deepEqual(revision?.dirtyFrom, ['a\u3000b\u00a0c.md'])
  // Unquoted too, and a line break to a regular expression, though not to Git.
  await git('mv', 'new.md', 'new\u2028and\u2029newer.md')
  const again = await revisionOf(dir)
  assert.deepEqual(again?.dirtyNames, ['new\u2028and\u2029newer.md'])
  assert.deepEqual(again?.dirtyFrom, ['a\u3000b\u00a0c.md'])
})

test('a revision is the commit, the branch, and whether the tree holds changes not committed', async () => {
  const { dir, git } = await makeRepo()
  const head = await git('rev-parse', 'HEAD')
  assert.deepEqual(await revisionOf(dir), { head, branch: 'main', dirty: false, dirtyFiles: 0, dirtyPaths: [], dirtyNames: [], dirtyFrom: [], renames: [], gonePaths: [], trackedDirty: false })
  await writeFile(join(dir, 'new.txt'), 'x\n')
  assert.deepEqual(await revisionOf(dir), { head, branch: 'main', dirty: true, dirtyFiles: 1, dirtyPaths: ['new.txt'], dirtyNames: ['new.txt'], dirtyFrom: [null], renames: [], gonePaths: [], trackedDirty: false })
  await writeFile(join(dir, 'second.txt'), 'y\n')
  const both = await revisionOf(dir)
  assert.equal(both?.dirtyFiles, 2, 'each untracked file counts')
  assert.deepEqual([...(both?.dirtyPaths ?? [])].sort(), ['new.txt', 'second.txt'], 'named, not just counted')
  await git('checkout', '-q', '--detach')
  assert.equal((await revisionOf(dir))?.branch, null)
  // No commit to bind anything to: outside a repository, or before its first commit.
  assert.equal(await revisionOf(tempDir('hd-evidence-plain-')), null)
  const empty = tempDir('hd-evidence-empty-')
  await run('git', ['-C', empty, 'init', '-q'])
  assert.equal(await revisionOf(empty), null)
})

test('past the dirty-paths cap the list is dropped to null, but the real count and dirty flag still tell the truth', async () => {
  const { dir } = await makeRepo()
  const over = DIRTY_PATHS_CAP + 1
  await Promise.all(Array.from({ length: over }, (_, i) => writeFile(join(dir, `f${i}.txt`), 'x\n')))
  const revision = await revisionOf(dir)
  assert.equal(revision?.dirty, true)
  assert.equal(revision?.dirtyFiles, over, 'the count is real even past the cap')
  assert.equal(revision?.dirtyPaths, null, 'the list itself is dropped past the cap, never carried in full')
})

test('a fact is fresh at its branch tip, behind by the commits since, and moved when rewritten', async () => {
  const { dir, git } = await makeRepo()
  const at = await git('rev-parse', 'HEAD')
  const checkout = { cwd: dir, branch: 'main' }
  assert.deepEqual(await freshnessOf(checkout, at), { state: 'fresh' })
  for (const n of [2, 3]) {
    await writeFile(join(dir, 'README.md'), `${n}\n`)
    await git('commit', '-q', '-am', `change ${n}`)
  }
  assert.deepEqual(await freshnessOf(checkout, at), { state: 'behind', commits: 2 })
  // An amend rewrites history under the fact: it is no longer on the branch.
  const later = await git('rev-parse', 'HEAD')
  await git('commit', '-q', '--amend', '-m', 'changed again')
  assert.deepEqual(await freshnessOf(checkout, later), { state: 'moved' })
})

test('a fact that ran on uncommitted changes is stale whatever the branch does', async () => {
  const { dir, git } = await makeRepo()
  const at = await git('rev-parse', 'HEAD')
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'main' }, at, { dirty: true }), { state: 'uncommitted' })
})

test('unknown says why: the checkout is gone, the branch is gone, or it left the project', async () => {
  const { dir, git } = await makeRepo()
  const at = await git('rev-parse', 'HEAD')
  await git('checkout', '-q', '-b', 'work')
  await git('branch', '-q', '-D', 'main')
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'main' }, at), {
    state: 'unknown',
    why: 'the branch main is gone',
  })
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'work' }, at, { project: '/somewhere/else' }), {
    state: 'unknown',
    why: 'its checkout is no longer part of this project',
  })
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'work' }, at, { project: await projectOf(dir) }), { state: 'fresh' })
  await rm(dir, { recursive: true, force: true })
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'work' }, at), { state: 'unknown', why: 'its checkout is gone' })
})

test('a checkout that is gone is its own project without asking git, and callers asking at once share one answer', async (t) => {
  const { dir } = await makeRepo()
  const bin = tempDir('hd-evidence-bin-')
  const calls = join(bin, 'calls')
  const git = (await run('sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${calls}'\nexec '${git}' "$@"\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  t.after(() => { process.env.PATH = path })
  const asked = () => readFile(calls, 'utf8').catch(() => '')

  const gone = join(tempDir('hd-evidence-gone-'), 'trashed-checkout')
  assert.equal(await projectOf(gone), gone)
  assert.equal(await asked(), '', 'a folder that is not there is answered without git')
  // A subfolder, which is always asked: a checkout root's answer can stand on its mark (below).
  const sub = join(dir, 'sub')
  await mkdir(sub)
  assert.equal(await projectOf(join(sub, '.')), await realpath(dir))
  const once = (await asked()).split('\n').length
  assert.ok(once > 1, 'a folder that is there is still asked about')

  // Asked about at once, as every open Team's review read does: one set of questions.
  const answers = await Promise.all(Array.from({ length: 20 }, () => projectOf(sub)))
  assert.deepEqual(new Set(answers), new Set([await realpath(dir)]))
  assert.equal((await asked()).split('\n').length, 2 * once - 1, 'twenty callers at once start git as one does')
  await projectOf(sub)
  assert.equal((await asked()).split('\n').length, 3 * once - 2, 'and a later question is asked afresh')
})

test('a project answer is not kept for a folder that has gone since', async () => {
  const repo = await makeRepo()
  const cwd = join(tempDir('hd-project-settled-'), 'checkout')
  await repo.git('worktree', 'add', '-q', '-b', 'settled', cwd)
  assert.equal(await projectOf(cwd), await realpath(repo.dir))
  await rm(cwd, { recursive: true })
  assert.equal(await projectOf(cwd), cwd, 'a removed checkout is its own project at once')
})

test('a checkout root keeps its answer while its mark stands, and a moved, removed or re-created checkout is seen by the next read', async (t) => {
  const repo = await makeRepo()
  const other = await makeRepo()
  const cwd = join(tempDir('hd-project-kept-'), 'checkout')
  await repo.git('worktree', 'add', '-q', '-b', 'kept', cwd)
  const bin = tempDir('hd-evidence-bin-')
  const calls = join(bin, 'calls')
  const git = (await run('sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${calls}'\nexec '${git}' "$@"\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  t.after(() => { process.env.PATH = path })
  const asked = async () => (await readFile(calls, 'utf8').catch(() => '')).split('\n').length - 1
  /** Once git's own writes have stood for RACY_MS, a read marks the answer and the next starts no git. */
  const kept = async (folders: readonly string[], answer: string) => {
    await new Promise((resolve) => setTimeout(resolve, RACY_MS + 50))
    assert.deepEqual(await Promise.all(folders.map((folder) => projectOf(folder))), folders.map(() => answer))
    const before = await asked()
    assert.deepEqual(await Promise.all(folders.map((folder) => projectOf(folder))), folders.map(() => answer))
    assert.equal(await asked(), before, 'a checkout root whose mark stands is not asked again')
  }

  await kept([cwd, repo.dir], await realpath(repo.dir))
  // Moved: the main checkout goes elsewhere and its worktree is told where; where it was is gone.
  const moved = join(tempDir('hd-project-moved-'), 'project')
  await rename(repo.dir, moved)
  await run('git', ['-C', moved, 'worktree', 'repair', cwd])
  assert.equal(await projectOf(cwd), await realpath(moved), 'a moved project is seen by the next read')
  assert.equal(await projectOf(repo.dir), repo.dir, 'and a removed one too')

  // Re-created in the same place, as a worktree of another repository.
  await kept([cwd], await realpath(moved))
  await rm(cwd, { recursive: true })
  await run('git', ['-C', moved, 'worktree', 'prune'])
  await other.git('worktree', 'add', '-q', '-b', 'again', cwd)
  assert.equal(await projectOf(cwd), await realpath(other.dir), 'a re-created checkout is seen by the next read')

  // Its .git taken away without the folder moving: in no repository at once.
  await kept([cwd], await realpath(other.dir))
  await rm(join(cwd, '.git'))
  assert.equal(await projectOf(cwd), await realpath(cwd), 'a folder that loses its .git is its own project at once')

  // And a plain folder that becomes a checkout without moving is asked, never kept as it was.
  const plain = join(tempDir('hd-project-joins-'), 'later')
  await mkdir(plain)
  assert.equal(await projectOf(plain), await realpath(plain))
  await other.git('worktree', 'prune')
  await rm(plain, { recursive: true })
  await other.git('worktree', 'add', '-q', '-b', 'joins', plain)
  assert.equal(await projectOf(plain), await realpath(other.dir), 'a folder that becomes a checkout is seen by the next read')
})

test('a checkout another user owns, trusted only through safe.directory, is asked every time', async (t) => {
  if (process.getuid?.() !== 0) { t.skip('needs to make a checkout another user owns'); return }
  const repo = await makeRepo()
  const cwd = join(tempDir('hd-project-foreign-'), 'checkout')
  await repo.git('worktree', 'add', '-q', '-b', 'foreign', cwd)
  // Git trusts it only because this person's global configuration says so — configuration no mark covers.
  const home = tempDir('hd-project-home-')
  await writeFile(join(home, '.gitconfig'), '[safe]\n\tdirectory = *\n')
  const previousHome = process.env.HOME
  process.env.HOME = home
  t.after(() => { process.env.HOME = previousHome })
  await run('chown', ['-R', '4242:4242', repo.dir, cwd])
  const bin = tempDir('hd-evidence-bin-')
  const calls = join(bin, 'calls')
  const git = (await run('sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${calls}'\nexec '${git}' "$@"\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  t.after(() => { process.env.PATH = path })
  const asked = async () => (await readFile(calls, 'utf8').catch(() => '')).split('\n').length - 1
  await new Promise((resolve) => setTimeout(resolve, RACY_MS + 50))

  const root = await realpath(repo.dir)
  assert.equal(await projectOf(cwd), root)
  const first = await asked()
  assert.equal(await projectOf(cwd), root)
  assert.ok(await asked() > first, 'another user\'s checkout is asked again, never kept')
})

test('a link to a checkout root that is pointed at another checkout is seen by the next read', async () => {
  const first = await makeRepo()
  const second = await makeRepo()
  await new Promise((resolve) => setTimeout(resolve, RACY_MS + 50))
  const link = join(tempDir('hd-project-link-'), 'project')
  await symlink(first.dir, link)
  assert.equal(await projectOf(link), await realpath(first.dir))
  assert.equal(await projectOf(link), await realpath(first.dir))
  await rm(link)
  await symlink(second.dir, link)
  assert.equal(await projectOf(link), await realpath(second.dir))
})

test('concurrent project reads preserve traversal through a symlink before its parent', async () => {
  const first = await makeRepo()
  const second = await makeRepo()
  await mkdir(join(second.dir, 'child'))
  await symlink(join(second.dir, 'child'), join(first.dir, 'link'))
  // Joining or resolving this spelling would erase the symlink traversal.
  const throughLink = `${first.dir}/link/..`
  const expected = [await realpath(second.dir), await realpath(first.dir)]
  assert.deepEqual(await Promise.all([projectOf(throughLink), projectOf(first.dir)]), expected)
  assert.deepEqual(await Promise.all([projectOf(first.dir), projectOf(throughLink)]), [...expected].reverse())
})

test('a merged pull request is final only when its branch is gone; commits after the merge still leave it behind', async () => {
  const { dir, git } = await makeRepo()
  await git('checkout', '-q', '-b', 'work')
  await writeFile(join(dir, 'README.md'), 'work\n')
  await git('commit', '-q', '-am', 'the work')
  const head = await git('rev-parse', 'HEAD')
  const checkout = { cwd: dir, branch: 'work' }
  // Merged, and its branch still here and where it was: fresh, like any fact.
  assert.deepEqual(await freshnessOf(checkout, head, { merged: true }), { state: 'fresh' })
  // A commit on the branch after the merge is work the pull request never carried.
  await writeFile(join(dir, 'README.md'), 'after\n')
  await git('commit', '-q', '-am', 'after the merge')
  assert.deepEqual(await freshnessOf(checkout, head, { merged: true }), { state: 'behind', commits: 1 })
  // Its branch deleted after the merge: nothing can land on it now, so it stands as it is.
  await git('checkout', '-q', 'main')
  await git('branch', '-q', '-D', 'work')
  assert.deepEqual(await freshnessOf(checkout, head, { merged: true }), { state: 'final' })
  // Only a merged pull request is ever final: any other fact on a gone branch is unknown.
  assert.deepEqual(await freshnessOf(checkout, head), { state: 'unknown', why: 'the branch work is gone' })
  // And a detached checkout has no branch to be gone.
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: null }, head, { merged: true }), { state: 'moved' })
})

/** Every git command the code under test starts from now on, one line each. */
const countingGit = async (t: { after(fn: () => void): void }): Promise<() => Promise<string[]>> => {
  const bin = tempDir('hd-evidence-bin-')
  const calls = join(bin, 'calls')
  const git = (await run('sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${calls}'\nexec '${git}' "$@"\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  t.after(() => { process.env.PATH = path })
  return () => readFile(calls, 'utf8').then((text) => text.split('\n').filter(Boolean), () => [])
}

/** Long enough that the files a ref was just written to vouch for their marks. */
const still = () => new Promise((resolve) => setTimeout(resolve, RACY_MS + 100))

test('a branch tip is asked of git once while it stands, and the very next read after it moves sees the move', async (t) => {
  const { dir, git } = await makeRepo()
  const first = await git('rev-parse', 'HEAD')
  await still()
  const asked = await countingGit(t)
  const tips = () => asked().then((lines) => lines.filter((line) => line.includes('rev-parse --verify --quiet refs/heads/main')).length)

  assert.equal(await tipOf(dir, 'main'), first)
  assert.equal(await tips(), 1)
  assert.deepEqual(new Set(await Promise.all(Array.from({ length: 20 }, () => tipOf(dir, 'main')))), new Set([first]))
  assert.equal(await tips(), 1, 'readers while it stands share the one answer')

  // A commit moves it: the next read, at once, says where it is now.
  await writeFile(join(dir, 'README.md'), 'second\n')
  await git('commit', '-q', '-am', 'second')
  const second = await git('rev-parse', 'HEAD')
  assert.equal(await tipOf(dir, 'main'), second)
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'main' }, first), { state: 'behind', commits: 1 })

  // A ref packed away and then moved back, by plumbing that writes no commit, is seen just the same.
  await still()
  assert.equal(await tipOf(dir, 'main'), second)
  await git('pack-refs', '--all')
  assert.equal(await tipOf(dir, 'main'), second, 'packing changes the files, never the answer')
  await still()
  assert.equal(await tipOf(dir, 'main'), second)
  const settled = await tips()
  assert.equal(await tipOf(dir, 'main'), second)
  assert.equal(await tips(), settled, 'a packed branch is shared like a loose one')
  await git('update-ref', 'refs/heads/main', first)
  assert.equal(await tipOf(dir, 'main'), first)
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'main' }, second), { state: 'moved' })

  // A branch deleted is gone at the next read; one made again is back.
  await git('checkout', '-q', '--detach')
  await still()
  assert.equal(await tipOf(dir, 'main'), first)
  await git('branch', '-q', '-D', 'main')
  assert.equal(await tipOf(dir, 'main'), null)
  await git('branch', '-q', 'main', second)
  assert.equal(await tipOf(dir, 'main'), second)
})

test('HEAD is shared until it moves, whether it is detached or names a branch that moves under it', async (t) => {
  const { dir, git } = await makeRepo()
  const first = await git('rev-parse', 'HEAD')
  await writeFile(join(dir, 'README.md'), 'second\n')
  await git('commit', '-q', '-am', 'second')
  const second = await git('rev-parse', 'HEAD')
  await still()
  const asked = await countingGit(t)
  const heads = () => asked().then((lines) => lines.filter((line) => line.includes('HEAD^{commit}')).length)

  assert.equal(await tipOf(dir, null), second)
  assert.equal(await tipOf(dir, null), second)
  assert.equal(await heads(), 1)
  // The branch HEAD names moves, and HEAD's own file does not.
  await git('update-ref', 'refs/heads/main', first)
  assert.equal(await tipOf(dir, null), first)
  await git('checkout', '-q', '--detach', second)
  assert.equal(await tipOf(dir, null), second)
  await still()
  const before = await heads()
  assert.equal(await tipOf(dir, null), second)
  assert.equal(await tipOf(dir, null), second)
  assert.equal(await heads(), before + 1, 'a detached HEAD is shared too')
  await git('checkout', '-q', '--detach', first)
  assert.equal(await tipOf(dir, null), first)
})

test('a ref written moments ago is asked again on every read until it has been still long enough to vouch for itself', async (t) => {
  const { dir } = await makeRepo()
  const asked = await countingGit(t)
  const tips = () => asked().then((lines) => lines.filter((line) => line.includes('refs/heads/main^{commit}')).length)
  await tipOf(dir, 'main')
  await tipOf(dir, 'main')
  assert.equal(await tips(), 2, 'a mark younger than a filesystem tick is never trusted')
  await still()
  await tipOf(dir, 'main')
  await tipOf(dir, 'main')
  assert.equal(await tips(), 3)
})

test('how two commits stand is asked once per repository, and a linked checkout shares it', async (t) => {
  const { dir, git } = await makeRepo()
  const at = await git('rev-parse', 'HEAD')
  await writeFile(join(dir, 'README.md'), 'second\n')
  await git('commit', '-q', '-am', 'second')
  const lane = join(tempDir('hd-between-lane-'), 'checkout')
  await git('worktree', 'add', '-q', '--detach', lane)
  const asked = await countingGit(t)
  const between = () => asked().then((lines) => lines.filter((line) => / (merge-base|rev-list) /.test(line)).length)
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'main' }, at), { state: 'behind', commits: 1 })
  assert.equal(await between(), 2)
  assert.deepEqual(await freshnessOf({ cwd: dir, branch: 'main' }, at), { state: 'behind', commits: 1 })
  assert.deepEqual(await freshnessOf({ cwd: lane, branch: null }, at), { state: 'behind', commits: 1 })
  assert.equal(await between(), 2)
})

test('a branch that is a symbolic ref follows the branch it names, read through HEAD or by name', async () => {
  const { dir, git } = await makeRepo()
  await git('symbolic-ref', 'refs/heads/alias', 'refs/heads/main')
  await git('symbolic-ref', 'HEAD', 'refs/heads/alias')
  await still()
  const first = await git('rev-parse', 'HEAD')
  assert.equal(await tipOf(dir, 'alias'), first)
  assert.equal(await tipOf(dir, null), first)
  // Only main's file changes: neither alias's nor HEAD's does.
  await writeFile(join(dir, 'README.md'), 'second\n')
  await git('commit', '-q', '-am', 'second')
  const second = await git('rev-parse', 'refs/heads/main')
  assert.notEqual(second, first)
  assert.equal(await tipOf(dir, 'alias'), second)
  assert.equal(await tipOf(dir, null), second)
})

test('a replacement that gives a commit new parents changes how two commits stand at the next read', async () => {
  const { dir, git } = await makeRepo()
  const at = await git('rev-parse', 'HEAD')
  await git('checkout', '-q', '--orphan', 'other')
  await writeFile(join(dir, 'README.md'), 'unrelated\n')
  await git('commit', '-q', '-am', 'unrelated')
  const tip = await git('rev-parse', 'HEAD')
  await still()
  const checkout = { cwd: dir, branch: 'other' }
  assert.deepEqual(await freshnessOf(checkout, at), { state: 'moved' })
  assert.deepEqual(await freshnessOf(checkout, at), { state: 'moved' })
  await git('replace', '--graft', tip, at)
  assert.deepEqual(await freshnessOf(checkout, at), { state: 'behind', commits: 1 })
  await still()
  assert.deepEqual(await freshnessOf(checkout, at), { state: 'behind', commits: 1 })
  await git('replace', '-d', tip)
  assert.deepEqual(await freshnessOf(checkout, at), { state: 'moved' })
})

test('a branch name that could be read as an option never reaches git', async () => {
  const { dir } = await makeRepo()
  assert.equal(await tipOf(dir, '--output=/tmp/x'), null)
  assert.equal(await tipOf(dir, 'a..b'), null)
})

test("a branch's diff is its committed work against the base it came from", async () => {
  const { dir, git } = await makeRepo()
  await git('checkout', '-q', '-b', 'feature')
  await writeFile(join(dir, 'README.md'), 'hello\ntwo\nthree\n')
  await mkdir(join(dir, 'src'))
  await writeFile(join(dir, 'src', 'b.txt'), 'b\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'work')
  const from = await git('merge-base', 'main', 'HEAD')
  const to = await git('rev-parse', 'HEAD')
  assert.deepEqual(await diffOf(dir), { files: 2, added: 3, removed: 0, from, to })
  // Uncommitted edits are not the branch's work.
  await writeFile(join(dir, 'README.md'), 'changed\n')
  assert.deepEqual(await diffOf(dir), { files: 2, added: 3, removed: 0, from, to })
})

/*
 * Issue #1035, review round 2: a diff bounded to `since..until` is a card
 * that has stopped, never diffed against a live HEAD again. When that range
 * cannot be computed at all — here, standing in for history rewritten out
 * from under it — the answer must be null, not a diff against the base
 * branch: a different question, answered in the same shape, would be worse
 * than no answer.
 */
test('a diff bounded by `until` answers nothing when the range cannot be computed, never falling back to the base branch', async () => {
  const { dir, git } = await makeRepo()
  await git('checkout', '-q', '-b', 'a')
  await writeFile(join(dir, 'a.txt'), 'a\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'a work')
  const since = await git('rev-parse', 'HEAD')
  await git('checkout', '-q', 'main')
  await git('checkout', '-q', '-b', 'b')
  await writeFile(join(dir, 'b.txt'), 'b\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'b work')
  const until = await git('rev-parse', 'HEAD')
  // `since` is not an ancestor of `until` — an unrecoverable range, standing in for a rewritten one.
  assert.equal(await diffOf(dir, since, { until }), null)
  // The very same `since`, asked with no `until` at all, legitimately falls back to a diff against the base branch — proving the null above is `until`'s own doing, not a broken checkout or a broken `since`.
  assert.notEqual(await diffOf(dir, since), null)
})

/*
 * Work committed straight onto the default branch has no merge base behind
 * it — the branch *is* its base — so the diff is measured from where the work
 * began: the commit its Seat opened on. Without that, `{ diff: true }` could
 * never be satisfied for a step that stays on the default branch.
 */
test('work committed on the default branch is measured from the commit its step began at', async () => {
  const { dir, git } = await makeRepo()
  const began = await git('rev-parse', 'HEAD')
  // Nothing measured from nowhere: on the base branch with no starting point, there is no work to show.
  assert.equal((await diffOf(dir))?.files, 0)
  assert.equal((await diffOf(dir, began))?.files, 0, 'nothing committed since it began is no diff')
  await writeFile(join(dir, 'ANSWER.md'), 'the answer\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'answer')
  const to = await git('rev-parse', 'HEAD')
  assert.deepEqual(await diffOf(dir, began), { files: 1, added: 1, removed: 0, from: began, to, commits: [to] })
  // A starting point history does not lead from is never trusted: it measures nothing.
  await git('checkout', '-q', '--orphan', 'elsewhere')
  await git('commit', '-q', '-m', 'unrelated')
  await git('checkout', '-q', 'main')
  const stray = await git('rev-parse', 'elsewhere')
  assert.equal((await diffOf(dir, stray))?.files, 0)
  // A branch that left its base is measured the same way: from where the card began, its own commits.
  await git('checkout', '-q', '-b', 'feature')
  await writeFile(join(dir, 'MORE.md'), 'more\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'more')
  assert.deepEqual({ from: (await diffOf(dir, began))?.from, files: (await diffOf(dir, began))?.files }, { from: began, files: 2 })
  // With no starting point, against the base it came from, as before.
  assert.equal((await diffOf(dir))?.from, await git('merge-base', 'main', 'HEAD'))
})

test('with no base branch at all, a diff is measured from the commit its step began at', async () => {
  const { dir, git } = await makeRepo()
  await git('branch', '-m', 'main', 'trunk')
  const began = await git('rev-parse', 'HEAD')
  assert.equal(await diffOf(dir), null, 'nothing to measure from')
  await writeFile(join(dir, 'ANSWER.md'), 'the answer\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'answer')
  assert.equal((await diffOf(dir, began))?.files, 1)
})

/*
 * What a step's diff counts, from the commit its card began at: the step's
 * own commits on the checkout's first-parent line. Work pulled from the
 * remote's default branch is not the step's, and a merge brings nothing of
 * its own; a Seat that took a second card is measured from that card's start.
 */
test('a diff from where a card began counts only the step’s own commits, never a pull from upstream', async () => {
  const upstream = await makeRepo('hd-evidence-up-')
  const dir = tempDir('hd-evidence-clone-')
  await run('git', ['clone', '-q', upstream.dir, dir])
  const git = async (...args: string[]): Promise<string> =>
    (await run('git', ['-C', dir, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])).stdout.trim()
  const began = await git('rev-parse', 'HEAD')
  // Someone else's work lands upstream and is pulled: nothing of the step's own.
  await writeFile(join(upstream.dir, 'THEIRS.md'), 'theirs\n')
  await upstream.git('add', '.')
  await upstream.git('commit', '-q', '-m', 'theirs')
  await git('pull', '-q', '--ff-only')
  assert.equal((await diffOf(dir, began))?.files, 0, 'a pull is not the step’s work')
  // The step's own commit counts, and only it.
  await writeFile(join(dir, 'MINE.md'), 'one\ntwo\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'mine')
  const mine = await git('rev-parse', 'HEAD')
  assert.deepEqual(await diffOf(dir, began), { files: 1, added: 2, removed: 0, from: began, to: mine, commits: [mine] })
  // A pull that merges brings nothing of its own either.
  await writeFile(join(upstream.dir, 'MORE.md'), 'more\n')
  await upstream.git('add', '.')
  await upstream.git('commit', '-q', '-m', 'more of theirs')
  await git('pull', '-q', '--no-rebase', '--no-edit')
  assert.equal((await diffOf(dir, began))?.files, 1)
  // Another line of work merged in is not the step's own either: only its first-parent line is.
  await git('checkout', '-q', '-b', 'elsewhere', began)
  await writeFile(join(dir, 'ELSEWHERE.md'), 'elsewhere\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'elsewhere')
  await git('checkout', '-q', 'main')
  await git('merge', '-q', '--no-ff', '--no-edit', 'elsewhere')
  assert.equal((await diffOf(dir, began))?.files, 1)
  // A second card, begun where the first ended, is measured from its own start.
  const second = await git('rev-parse', 'HEAD')
  assert.equal((await diffOf(dir, second))?.files, 0, 'the first card’s work is not the second’s')
  await writeFile(join(dir, 'NEXT.md'), 'next\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'next')
  assert.equal((await diffOf(dir, second))?.files, 1)
})

/*
 * A commit made here by a front end other than `git commit` is still made
 * here: a patch applied with `git am`, and a cherry-pick finished by hand
 * after a conflict, whose reflog lines read `am:` and `commit (cherry-pick):`.
 */
test('a patch applied with git am and a cherry-pick committed after a conflict are the step’s own work', async () => {
  const { dir, git } = await makeRepo()
  const began = await git('rev-parse', 'HEAD')
  await git('checkout', '-q', '-b', 'side')
  await writeFile(join(dir, 'PATCHED.md'), 'one\ntwo\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'patched')
  const patches = tempDir('hd-evidence-patches-')
  await git('format-patch', '-q', '-1', '-o', patches)
  await git('checkout', '-q', 'main')
  await git('branch', '-q', '-D', 'side')
  // On a base of its own, so the applied commit is a new one and not the one committed on the side branch.
  await writeFile(join(dir, 'BASE.md'), 'base\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'base')
  const applied = await git('rev-parse', 'HEAD')
  await git('am', '-q', join(patches, (await readdir(patches))[0]!))
  assert.match(await git('log', '-g', '-1', '--format=%gs', 'HEAD'), /^am: /)
  assert.deepEqual({ files: (await diffOf(dir, applied))?.files, added: (await diffOf(dir, applied))?.added }, { files: 1, added: 2 },
    'an applied patch is the step’s own commit')
  // A cherry-pick that stops on a conflict, then is committed by hand.
  const second = await git('rev-parse', 'HEAD')
  await git('checkout', '-q', '-b', 'other', began)
  await writeFile(join(dir, 'README.md'), 'theirs\n')
  await git('commit', '-q', '-am', 'theirs')
  await git('checkout', '-q', 'main')
  await writeFile(join(dir, 'README.md'), 'ours\n')
  await git('commit', '-q', '-am', 'ours')
  const third = await git('rev-parse', 'HEAD')
  await git('cherry-pick', 'other').catch(() => {})
  await writeFile(join(dir, 'README.md'), 'both\n')
  await git('add', 'README.md')
  await git('commit', '-q', '--no-edit')
  assert.match(await git('log', '-g', '-1', '--format=%gs', 'HEAD'), /^commit \(cherry-pick\): /)
  assert.equal((await diffOf(dir, third))?.files, 1, 'a cherry-pick finished by hand is the step’s own commit')
  assert.equal((await diffOf(dir, second))?.files, 1)
})

/*
 * A step that rebases its own commits onto what it pulled keeps them: the
 * reflog says each rewritten commit was picked here. What it rebased onto is
 * still not its work.
 */
test('a step that rebases its own commits onto a pull still has them as its diff, and nothing of the pull', async () => {
  const upstream = await makeRepo('hd-evidence-up-')
  const dir = tempDir('hd-evidence-rebase-')
  await run('git', ['clone', '-q', upstream.dir, dir])
  const git = async (...args: string[]): Promise<string> =>
    (await run('git', ['-C', dir, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])).stdout.trim()
  const began = await git('rev-parse', 'HEAD')
  await writeFile(join(dir, 'MINE.md'), 'one\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'mine')
  await writeFile(join(upstream.dir, 'THEIRS.md'), 'theirs\n')
  await upstream.git('add', '.')
  await upstream.git('commit', '-q', '-m', 'theirs')
  await git('pull', '-q', '--rebase')
  assert.match(await git('log', '-g', '--format=%gs', 'HEAD'), /--rebase \(pick\): mine/)
  assert.equal((await diffOf(dir, began))?.files, 1, 'the rebased commit is the step’s own, the pulled one is not')
})

/*
 * A step that pushes its own commits keeps them: what tells the step's
 * commits from someone else's is how they came into the checkout — made
 * here (its own record of commits), or brought by a pull — never whether
 * the remote has them now.
 */
test('a step that pushes its own commits still has them as its diff, and a later pull still does not count', async () => {
  const upstream = await makeRepo('hd-evidence-up-')
  await upstream.git('config', 'receive.denyCurrentBranch', 'ignore')
  const dir = tempDir('hd-evidence-push-')
  await run('git', ['clone', '-q', upstream.dir, dir])
  const git = async (...args: string[]): Promise<string> =>
    (await run('git', ['-C', dir, '-c', 'user.email=dev@example.com', '-c', 'user.name=Jane Doe', ...args])).stdout.trim()
  const began = await git('rev-parse', 'HEAD')
  const tip = await upstreamTipOf(dir)
  assert.equal(tip, began, 'the remote’s copy of the base branch, as the card is taken')
  await writeFile(join(dir, 'MINE.md'), 'one\n')
  await git('add', '.')
  await git('commit', '-q', '-m', 'mine')
  await git('push', '-q', 'origin', 'main')
  assert.equal((await diffOf(dir, began, { upstream: tip }))?.files, 1, 'pushed, and still the step’s own')
  // Someone else's work, pulled after the push: not the step's.
  await upstream.git('reset', '-q', '--hard')
  await writeFile(join(upstream.dir, 'THEIRS.md'), 'theirs\n')
  await upstream.git('add', 'THEIRS.md')
  await upstream.git('commit', '-q', '-m', 'theirs')
  await git('pull', '-q', '--ff-only')
  assert.equal((await diffOf(dir, began, { upstream: tip }))?.files, 1)
  // With no record of how commits came in, the remote as it stood when the card was taken is what is set aside.
  await rm(join(dir, '.git', 'logs'), { recursive: true, force: true })
  assert.equal((await diffOf(dir, began, { upstream: tip }))?.files, 2, 'a pull cannot be told apart without that record')
})

test('the remote copy of the base branch is found by the branch’s own upstream, whatever it is called', async () => {
  const upstream = await makeRepo('hd-evidence-up-')
  await upstream.git('branch', '-m', 'main', 'trunk')
  const dir = tempDir('hd-evidence-trunk-')
  await run('git', ['clone', '-q', upstream.dir, dir])
  await run('git', ['-C', dir, 'remote', 'set-head', 'origin', '-d'])
  assert.equal(await upstreamTipOf(dir), await upstream.git('rev-parse', 'HEAD'))
})


test('a missing Team checkout uses its root project without changing ordinary project reads (#1572)', async () => {
  const repo = await makeRepo()
  const other = await makeRepo()
  const cwd = join(tempDir('hd-project-fallback-'), 'checkout')
  await repo.git('worktree', 'add', '-q', '-b', 'team', cwd)
  const root = await realpath(repo.dir)
  assert.equal(await projectOf(cwd, other.dir), root, 'a live checkout still supplies its own project')
  await rm(cwd, { recursive: true })
  assert.deepEqual(await Promise.all([
    projectOf(cwd, repo.dir), projectOf(cwd), projectOf(cwd, other.dir),
  ]), [root, cwd, await realpath(other.dir)], 'concurrent reads with different fallbacks stay separate')
  const plain = tempDir('hd-project-plain-')
  assert.equal(await projectOf(plain, repo.dir), await realpath(plain), 'an existing non-repository keeps its own identity')
  const gone = join(plain, 'gone')
  assert.equal(await projectOf(cwd, gone), gone, 'a missing root retains its lexical identity')
})

test('whether a commit is what was merged is asked once while nothing moves', async (t) => {
  const { dir, git } = await makeRepo('hd-merged-kept-')
  const main = await git('rev-parse', '--abbrev-ref', 'HEAD')
  await git('switch', '-q', '-c', 'topic')
  await git('commit', '-q', '--allow-empty', '-m', 'work')
  const work = await git('rev-parse', 'HEAD')
  await git('switch', '-q', main)
  await git('commit', '-q', '--allow-empty', '-m', 'meanwhile')
  await git('merge', '-q', '--no-ff', '--no-edit', 'topic')
  const bin = tempDir('hd-merged-bin-')
  const calls = join(bin, 'calls')
  const real = (await run('sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(join(bin, 'git'), `#!/bin/sh\necho "$*" >> '${calls}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  t.after(() => { process.env.PATH = path })
  const asked = async () => (await readFile(calls, 'utf8').catch(() => '')).split('\n').length - 1
  await new Promise((resolve) => setTimeout(resolve, RACY_MS + 50))
  assert.equal(await mergedAsItStands(dir, work), true)
  const before = await asked()
  assert.equal(await mergedAsItStands(dir, work), true)
  assert.equal(await asked(), before, 'no Git while HEAD and the history stand')
  await git('switch', '-q', 'topic')
  await git('commit', '-q', '--allow-empty', '-m', 'more')
  await git('switch', '-q', main)
  await git('merge', '-q', '--no-ff', '--no-edit', 'topic')
  assert.equal(await mergedAsItStands(dir, work), false, 'a HEAD that moved is asked again')
})

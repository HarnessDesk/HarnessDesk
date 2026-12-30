import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { commitCardWork } from '../src/card-commit.js'
import { diff as diffOf } from '../src/git.js'
import { dirtyAtClaim, pathsAddedSince, revisionOf } from '../src/evidence/revision.js'
import { repositoryOf } from '../src/worktree.js'

/**
 * Issue #1074, against real repositories. The host commits a card's own work
 * for its Seat (`commit_work`) instead of a sandbox being widened to `.git`,
 * which would hand the agent the repository's configuration and hooks. So the
 * commit takes only what changed since the claim, stores the agent's message
 * as text, and runs git so nothing the repository configures can run — and
 * the host's own git reads of a checkout an agent can write are held to the
 * same floor.
 */

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', ['-C', cwd, ...args])).stdout

/** Parse the stored message with Git's default divider handling, as the commit tool does. */
const parsedTrailers = async (cwd: string): Promise<string> => {
  const message = await git(cwd, 'log', '-1', '--format=%B')
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-C', cwd, 'interpret-trailers', '--parse'], (error, stdout) =>
      error ? reject(error) : resolve(stdout))
    child.stdin?.end(message)
  })
}

const repo = async (t: TestContext): Promise<string> => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'harnessdesk-card-commit-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'repo')
  await run('git', ['init', '-q', '-b', 'main', root])
  await git(root, 'config', 'user.name', 'Jane Doe')
  await git(root, 'config', 'user.email', 'dev@example.com')
  await writeFile(join(root, 'shared.txt'), 'original\n')
  await writeFile(join(root, 'a.txt'), 'a\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-q', '-m', 'init')
  return root
}

/** The claim's snapshot, read the way the desk reads it at claim. */
const snapshot = async (cwd: string): Promise<readonly string[]> => dirtyAtClaim((await revisionOf(cwd))!)!

/** What `complete_claim` counts as this card's uncommitted files. */
const uncommitted = async (cwd: string, before: readonly string[]): Promise<readonly string[]> => pathsAddedSince(await snapshot(cwd), before)

const exists = async (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

test('commit_work commits only what changed since the claim, and leaves what was already dirty', async (t) => {
  const root = await repo(t)
  // Somebody's own leftovers, there before the card was claimed.
  await writeFile(join(root, '.env'), 'SECRET=1\n')
  await writeFile(join(root, 'shared.txt'), 'edited by a person\n')
  const before = await snapshot(root)
  // The card's own work.
  await writeFile(join(root, 'notes.md'), '# Notes\n')
  await writeFile(join(root, 'a.txt'), 'a, changed\n')

  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal(done.commit, (await git(root, 'rev-parse', 'HEAD')).trim())
  assert.deepEqual((await git(root, 'show', '--name-only', '--format=', 'HEAD')).trim().split('\n').sort(), ['a.txt', 'notes.md'])
  const left = (await git(root, 'status', '--porcelain=v1')).split('\n').filter(Boolean).sort()
  assert.deepEqual(left, [' M shared.txt', '?? .env'], 'what was dirty at the claim is still dirty, and not committed')
  assert.equal((await git(root, 'log', '-1', '--format=%an <%ae>')).trim(), 'Jane Doe <dev@example.com>', 'the checkout’s configured author')
  assert.equal((await git(root, 'log', '-1', '--format=%cn <%ce>')).trim(), 'Jane Doe <dev@example.com>', 'the checkout’s configured committer')

  assert.deepEqual(await commitCardWork(root, before, 'Again'), {
    refused: 'Nothing to commit: no file changed since this card was claimed is uncommitted.',
  })
})

test('commit_work leaves out both halves of a rename staged before the claim, though it is unstaged since', async (t) => {
  const root = await repo(t)
  await git(root, 'mv', 'a.txt', 'renamed.txt')
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), '# Notes\n')
  await git(root, 'reset', '-q')
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['notes.md'])
  assert.equal(await git(root, 'status', '--porcelain=v1'), ' D a.txt\n?? renamed.txt\n', 'the rename is still the person’s to commit')
})

for (const unstaged of [false, true]) {
  test(`commit_work commits a file the card writes at the old name of a rename staged before the claim${unstaged ? ', unstaged since' : ''}`, async (t) => {
    const root = await repo(t)
    await git(root, 'mv', 'a.txt', 'renamed.txt')
    const before = await snapshot(root)
    if (unstaged) await git(root, 'reset', '-q')
    const still = (await revisionOf(root))!
    assert.deepEqual(pathsAddedSince(still.dirtyPaths!, before, still.gonePaths), [], 'the rename alone holds nothing up')
    await writeFile(join(root, 'a.txt'), 'export the new name\n')
    const now = (await revisionOf(root))!
    assert.deepEqual(pathsAddedSince(now.dirtyPaths!, before, now.gonePaths), ['a.txt'], 'a card cannot finish without it')
    const done = await commitCardWork(root, before, 'Keep the old name')
    assert.ok('commit' in done, JSON.stringify(done))
    assert.deepEqual(done.paths, ['a.txt'])
    assert.equal(await git(root, 'show', 'HEAD:a.txt'), 'export the new name\n')
    assert.equal(await git(root, 'status', '--porcelain=v1'), `${unstaged ? '??' : 'A '} renamed.txt\n`, 'the new name is still the person’s')
  })
}

for (const unstaged of [false, true]) {
  test(`commit_work commits a folder the card makes at the old name of a rename staged before the claim${unstaged ? ', unstaged since' : ''}`, async (t) => {
    const root = await repo(t)
    await git(root, 'mv', 'a.txt', 'renamed.txt')
    const before = await snapshot(root)
    if (unstaged) await git(root, 'reset', '-q')
    await mkdir(join(root, 'a.txt'))
    await writeFile(join(root, 'a.txt', 'part.txt'), 'part\n')
    const now = (await revisionOf(root))!
    assert.equal(pathsAddedSince(now.dirtyPaths!, before, now.gonePaths).length, 1, 'a card cannot finish without it')
    const done = await commitCardWork(root, before, 'Split the file')
    assert.ok('commit' in done, JSON.stringify(done))
    assert.equal((await git(root, 'ls-tree', '-r', '--name-only', 'HEAD', 'a.txt/')).trim(), 'a.txt/part.txt')
    assert.equal(await git(root, 'status', '--porcelain=v1'), `${unstaged ? '??' : 'A '} renamed.txt\n`, 'the new name is still the person’s')
  })
}

test('commit_work leaves out both halves of a rename whose names hold arrows, though it is unstaged since', async (t) => {
  const root = await repo(t)
  await writeFile(join(root, 'a -> b.md'), 'a person’s\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'Named')
  await git(root, 'mv', 'a -> b.md', 'c -> d.md')
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), '# Notes\n')
  await git(root, 'reset', '-q')
  const now = (await revisionOf(root))!
  assert.deepEqual(pathsAddedSince(now.dirtyPaths!, before, now.gonePaths), ['notes.md'])
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['notes.md'])
  assert.equal(await git(root, 'status', '--porcelain=v1'), ' D "a -> b.md"\n?? "c -> d.md"\n')
})

test('commit_work leaves out a rename staged before a claim already on disk, though its old name holds an arrow', async (t) => {
  const root = await repo(t)
  await writeFile(join(root, 'a -> b.md'), 'a person’s\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-q', '-m', 'arrow')
  await git(root, 'mv', 'a -> b.md', 'new.md')
  await writeFile(join(root, 'notes.md'), '# Notes\n')
  // What a claim taken by an earlier desk recorded for that rename, and a resumed card still holds.
  const done = await commitCardWork(root, ['b.md" -> new.md'], 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['notes.md'])
})

test('commit_work leaves staged renames of pre-card edits out of ordinary commits', async (t) => {
  for (const source of ['a.txt', 'a -> café.txt', 'a "quote"\ttab.txt']) {
    await t.test(JSON.stringify(source), async (t) => {
      const root = await repo(t)
      if (source !== 'a.txt') await git(root, 'mv', 'a.txt', source)
      await writeFile(join(root, source), 'one\ntwo\nthree\nfour\nfive\n')
      await git(root, 'add', source)
      await git(root, 'commit', '-q', '-m', 'prepare the named file')
      await writeFile(join(root, source), 'one\ntwo\nthree\nfour\nedited\n')
      const before = await snapshot(root)
      await git(root, 'mv', source, 'renamed.txt')
      await git(root, 'add', 'renamed.txt')
      assert.ok((await git(root, 'status', '--porcelain=v1', '-z')).includes(`R  renamed.txt\0${source}\0`))
      const staged = await git(root, 'diff', '--cached')
      await writeFile(join(root, 'notes.md'), 'card notes\n')

      const done = await commitCardWork(root, before, 'Write the notes')
      assert.ok('commit' in done, JSON.stringify(done))
      assert.deepEqual(done.paths, ['notes.md'])
      assert.equal(await git(root, 'show', `HEAD:${source}`), 'one\ntwo\nthree\nfour\nfive\n')
      assert.equal(await git(root, 'diff', '--cached'), staged)
    })
  }
})

test('commit_work leaves staged children of pre-card directories out of ordinary commits', async (t) => {
  for (const directory of ['drafts', 'drafts with spaces', 'drafts -> café']) {
    await t.test(directory, async (t) => {
      const root = await repo(t)
      await mkdir(join(root, directory, 'nested'), { recursive: true })
      const path = `${directory}/nested/private.txt`
      await writeFile(join(root, path), 'person’s draft\n')
      const before = await snapshot(root)
      assert.equal(before.length, 1, 'the claim names the directory, not its children')
      await git(root, 'add', path)
      const staged = await git(root, 'diff', '--cached')
      const sibling = `${directory}-public.txt`
      await writeFile(join(root, sibling), 'card notes\n')

      const done = await commitCardWork(root, before, 'Write the notes')
      assert.ok('commit' in done, JSON.stringify(done))
      assert.deepEqual(done.paths, [sibling])
      assert.equal(await git(root, 'diff', '--cached'), staged)
      assert.equal(await git(root, 'ls-tree', '-r', '--name-only', 'HEAD', '--', directory), '')
    })
  }
})

test('commit_work does not record a folder that is a repository of its own, wherever in the work it lies', async (t) => {
  for (const [name, place] of [
    ['a new folder', 'inner'],
    ['inside a new folder', 'vendor/lib/inner'],
    ['where a file was', 'a.txt'],
  ] as const) {
    await t.test(name, async (t) => {
      const root = await repo(t)
      const before = await snapshot(root)
      await writeFile(join(root, 'notes.md'), 'card notes\n')
      const at = join(root, place)
      await rm(at, { recursive: true, force: true })
      await mkdir(at, { recursive: true })
      await run('git', ['init', '-q', '-b', 'main', at])
      await writeFile(join(at, 'f.txt'), 'inner\n')
      await git(at, 'add', '-A')
      await git(at, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'Inner')
      const head = await git(root, 'rev-parse', 'HEAD'), staged = await git(root, 'diff', '--cached')

      assert.deepEqual(await commitCardWork(root, before, 'Write the notes'), {
        refused: `Refused: ${place} is a Git repository of its own, so nothing was committed. Move it out of the project, or delete the .git in it to commit its files.`,
      })
      assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
      assert.equal(await git(root, 'diff', '--cached'), staged, 'and nothing is left staged')

      await rm(join(at, '.git'), { recursive: true, force: true })
      const done = await commitCardWork(root, before, 'Write the notes')
      assert.ok('commit' in done, JSON.stringify(done))
      assert.equal((await git(root, 'show', `HEAD:${place}/f.txt`)).trim(), 'inner')
    })
  }
})

test('commit_work takes back a commit in which a file became a repository while it was being made', { skip: process.platform === 'win32' }, async (t) => {
  for (const born of [true, false]) {
    const root = await repo(t)
    if (!born) await git(root, 'update-ref', '-d', 'HEAD')
    const before = born ? await snapshot(root) : ['a.txt', 'shared.txt']
    await writeFile(join(root, 'inner'), 'a file so far\n')
    const made = join(root, '../made')
    await run('git', ['init', '-q', '-b', 'main', made])
    await git(made, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'Inner', '--allow-empty')
    // Git's own program, with a file of the work made a repository between the last look and the commit.
    const real = (await run('/bin/sh', ['-c', 'command -v git'])).stdout.trim()
    const bin = join(root, '../bin')
    await mkdir(bin)
    await writeFile(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" commit --no-verify "*) rm '${root}/inner'; mv '${made}' '${root}/inner';; esac\nexec '${real}' "$@"\n`)
    await chmod(join(bin, 'git'), 0o755)
    const path = process.env['PATH']
    process.env['PATH'] = `${bin}:${path}`
    const head = await git(root, 'rev-parse', '--verify', '-q', 'HEAD').catch(() => '')
    try {
      const said = await commitCardWork(root, before, 'Write the notes')
      assert.match('refused' in said ? said.refused : 'committed', /^Refused: inner is a Git repository of its own, so nothing was committed/)
    } finally {
      process.env['PATH'] = path
    }
    assert.equal(await git(root, 'rev-parse', '--verify', '-q', 'HEAD').catch(() => ''), head, 'the branch is where it was')
    assert.doesNotMatch(await git(root, 'ls-files', '--stage'), /^160000/m)
  }
})

test('commit_work commits a merge that brings in a submodule of the other side', async (t) => {
  const root = await repo(t)
  const at = join(root, 'inner')
  await git(root, 'checkout', '-qb', 'other')
  await run('git', ['init', '-q', '-b', 'main', at])
  await git(at, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'Inner', '--allow-empty')
  await git(root, '-c', 'advice.addEmbeddedRepo=false', 'add', 'inner')
  await git(root, 'commit', '-qm', 'Add the submodule')
  const pinned = await git(root, 'rev-parse', 'HEAD:inner')
  await git(root, 'checkout', '-q', 'main')
  await rm(at, { recursive: true, force: true })
  await writeFile(join(root, 'shared.txt'), 'ours\n')
  await git(root, 'commit', '-qam', 'Ours')
  const before = await snapshot(root)
  await git(root, 'merge', '-q', '--no-commit', 'other')
  const done = await commitCardWork(root, before, 'Bring in the submodule')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal(await git(root, 'rev-parse', 'HEAD:inner'), pinned)
})

/** A project with a submodule at `inner`, and a commit made in there since. `ignore` is what the project says of its changes. */
const movedSubmodule = async (t: TestContext, ignore: string | null = null) => {
  const root = await repo(t)
  const at = join(root, 'inner')
  const inside = (...args: string[]): Promise<string> => git(at, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args)
  await run('git', ['init', '-q', '-b', 'main', at])
  await writeFile(join(at, 'f.txt'), 'inner\n')
  await inside('add', '-A')
  await inside('commit', '-qm', 'Inner')
  await writeFile(join(root, '.gitmodules'), `[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n${ignore ? `\tignore = ${ignore}\n` : ''}`)
  await git(root, '-c', 'advice.addEmbeddedRepo=false', 'add', '-A')
  await git(root, 'commit', '-qm', 'Add the submodule')
  const before = await snapshot(root), pinned = await git(root, 'rev-parse', 'HEAD:inner')
  await writeFile(join(at, 'f.txt'), 'other\n')
  await inside('commit', '-qam', 'Inner moved')
  return { root, at, inside, before, pinned, moved: await inside('rev-parse', 'HEAD') }
}

test('commit_work records the commit a submodule of the project moved to, and the card can finish', async (t) => {
  for (const alone of [true, false]) {
    const { root, before, moved } = await movedSubmodule(t)
    if (!alone) await writeFile(join(root, 'notes.md'), 'card notes\n')
    assert.deepEqual(await uncommitted(root, before), alone ? ['inner'] : ['inner', 'notes.md'])

    const done = await commitCardWork(root, before, 'Move the submodule')
    assert.ok('commit' in done, JSON.stringify(done))
    assert.deepEqual(done.paths, alone ? ['inner'] : ['inner', 'notes.md'])
    assert.equal(await git(root, 'rev-parse', 'HEAD:inner'), moved)
    assert.deepEqual(await uncommitted(root, before), [])
  }
})

test('commit_work leaves a submodule that had moved before the claim', async (t) => {
  const { root, pinned } = await movedSubmodule(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'card notes\n')
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['notes.md'])
  assert.equal(await git(root, 'rev-parse', 'HEAD:inner'), pinned)
})

test('commit_work leaves a moved submodule the project says to ignore, which does not hold up the card either', async (t) => {
  const { root, before, pinned } = await movedSubmodule(t, 'all')
  assert.deepEqual(await uncommitted(root, before), [])
  assert.deepEqual(await commitCardWork(root, before, 'Nothing'), { refused: 'Nothing to commit: no file changed since this card was claimed is uncommitted.' })
  await writeFile(join(root, 'notes.md'), 'card notes\n')
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['notes.md'])
  assert.equal(await git(root, 'rev-parse', 'HEAD:inner'), pinned)
})

test('commit_work starts nothing a moved submodule names, and says what to do about changes inside it', async (t) => {
  const { root, at, inside, before, moved } = await movedSubmodule(t, 'none')
  // Its own settings name programs, which are only started by somebody who looks for changes in there.
  const ran = join(root, '../ran')
  await git(at, 'config', 'filter.own.clean', `sh -c 'echo ran >> "$1"; cat' - '${ran}'`)
  await git(at, 'config', 'core.fsmonitor', `sh -c 'echo ran >> "$1"' - '${ran}'`)
  await writeFile(join(at, '.gitattributes'), '*.txt filter=own\n')
  await writeFile(join(at, 'f.txt'), 'third\n')

  const done = await commitCardWork(root, before, 'Move the submodule')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['inner'])
  assert.equal(await git(root, 'rev-parse', 'HEAD:inner'), moved)

  assert.deepEqual(await uncommitted(root, before), ['inner'], 'its own files are still not committed')
  assert.deepEqual(await commitCardWork(root, before, 'Again'), {
    refused: 'Nothing to commit here: inner is a submodule with uncommitted changes of its own, which commit_work never commits. Commit them inside it with git and call commit_work again to record its new commit, or undo them. If you cannot, ask the person to.',
  })
  assert.equal(await exists(ran), false)

  await git(at, 'config', '--unset', 'filter.own.clean')
  await git(at, 'config', '--unset', 'core.fsmonitor')
  await inside('add', '-A')
  await inside('commit', '-qm', 'Inner once more')
  const again = await commitCardWork(root, before, 'Move the submodule again')
  assert.ok('commit' in again, JSON.stringify(again))
  assert.deepEqual(await uncommitted(root, before), [])
})

test('commit_work commits a file that became a folder, and a folder that became a file', async (t) => {
  for (const [name, change, tree] of [
    ['a file in it', async (root) => { await rm(join(root, 'a.txt')); await mkdir(join(root, 'a.txt')); await writeFile(join(root, 'a.txt/b.md'), 'b\n') }, ['.gitignore', 'a.txt/b.md', 'old/one.md', 'shared.txt']],
    ['the file deleted in the index', async (root) => { await git(root, 'rm', '-q', 'a.txt'); await mkdir(join(root, 'a.txt')); await writeFile(join(root, 'a.txt/b.md'), 'b\n') }, ['.gitignore', 'a.txt/b.md', 'old/one.md', 'shared.txt']],
    ['only ignored files in it', async (root) => { await rm(join(root, 'a.txt')); await mkdir(join(root, 'a.txt')); await writeFile(join(root, 'a.txt/b.log'), 'b\n') }, ['.gitignore', 'old/one.md', 'shared.txt']],
    ['a folder that became a file', async (root) => { await rm(join(root, 'old'), { recursive: true }); await writeFile(join(root, 'old'), 'old\n') }, ['.gitignore', 'a.txt', 'old', 'shared.txt']],
  ] as readonly (readonly [string, (root: string) => Promise<void>, readonly string[]])[]) {
    await t.test(name, async (t) => {
      const root = await repo(t)
      await writeFile(join(root, '.gitignore'), '*.log\n')
      await mkdir(join(root, 'old'))
      await writeFile(join(root, 'old/one.md'), 'one\n')
      await git(root, 'add', '-A')
      await git(root, 'commit', '-qm', 'More')
      // Somebody's own, staged before the claim: it stays staged and out of the commit.
      await writeFile(join(root, 'shared.txt'), 'edited by a person\n')
      await git(root, 'add', 'shared.txt')
      const before = await snapshot(root)
      await change(root)
      const done = await commitCardWork(root, before, 'Change the shape')
      assert.ok('commit' in done, JSON.stringify(done))
      assert.deepEqual((await git(root, 'ls-tree', '-r', '--name-only', 'HEAD')).trim().split('\n'), tree)
      assert.equal(await git(root, 'show', 'HEAD:shared.txt'), 'original\n')
      assert.equal(await git(root, 'status', '--porcelain=v1'), 'M  shared.txt\n')
      assert.deepEqual(await uncommitted(root, before), [])
    })
  }
})

test('commit_work refuses a filtered file in a folder that was a file', async (t) => {
  const root = await repo(t)
  await writeFile(join(root, '.gitattributes'), '*.bin filter=lfs\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'track binaries')
  const before = await snapshot(root), head = await git(root, 'rev-parse', 'HEAD')
  await rm(join(root, 'a.txt'))
  await mkdir(join(root, 'a.txt'))
  await writeFile(join(root, 'a.txt/model.bin'), 'raw\n')
  const said = await commitCardWork(root, before, 'Add the model')
  assert.match('refused' in said ? said.refused : 'committed', /go through a git filter/)
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
})

/** A project, and a library beside it to add as a submodule. */
const withLibrary = async (t: TestContext) => {
  const root = await repo(t)
  const library = join(root, '../library')
  await run('git', ['init', '-q', '-b', 'main', library])
  await git(library, '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'Library', '--allow-empty')
  return { root, add: () => git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'libs/inner') }
}

test('commit_work leaves a submodule somebody added or moved and did not commit yet staged, and commits the card’s own files', async (t) => {
  for (const [name, moves, staged] of [
    ['added', false, 'A  .gitmodules\nA  libs/inner\n'],
    ['moved', true, 'M  .gitmodules\nR  libs/inner -> moved\n'],
  ] as const) {
    await t.test(name, async (t) => {
      const { root, add } = await withLibrary(t)
      await add()
      if (moves) {
        await git(root, 'commit', '-qm', 'Add the submodule')
        await git(root, 'mv', 'libs/inner', 'moved')
      }
      assert.equal(await git(root, 'status', '--porcelain=v1'), staged)
      const before = await snapshot(root), index = await git(root, 'diff', '--cached', '--raw')
      await writeFile(join(root, 'notes.md'), 'card notes\n')
      const done = await commitCardWork(root, before, 'Write the notes')
      assert.ok('commit' in done, JSON.stringify(done))
      assert.deepEqual(done.paths, ['notes.md'])
      assert.equal((await git(root, 'show', '--name-only', '--format=', 'HEAD')).trim(), 'notes.md')
      assert.equal(await git(root, 'diff', '--cached', '--raw'), index, 'the submodule is still staged')
      assert.deepEqual(await uncommitted(root, before), [])
    })
  }
})

test('commit_work leaves a submodule the card itself added or moved to the person, and does not say to take it apart', async (t) => {
  const says = (path: string): string => `Refused: ${path} is a submodule this card added or moved, so nothing was committed. commit_work does not commit that: ask the person to commit ${path} together with .gitmodules, then call commit_work again for the rest.`
  const { root, add } = await withLibrary(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'card notes\n')
  await add()
  const head = await git(root, 'rev-parse', 'HEAD'), index = await git(root, 'diff', '--cached', '--raw')
  assert.deepEqual(await commitCardWork(root, before, 'Add the library'), { refused: says('libs/inner') })
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(root, 'diff', '--cached', '--raw'), index)

  // A repository .gitmodules does not name, beside it, keeps its own advice.
  await run('git', ['init', '-q', '-b', 'main', join(root, 'loose')])
  await git(join(root, 'loose'), '-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'Loose', '--allow-empty')
  assert.deepEqual(await commitCardWork(root, before, 'Add both'), {
    refused: `Refused: loose is a Git repository of its own, so nothing was committed. Move it out of the project, or delete the .git in it to commit its files. ${says('libs/inner')}`,
  })
  await rm(join(root, 'loose'), { recursive: true, force: true })

  // What the sentence says to do is what lets the card go on.
  await git(root, 'commit', '-qm', 'Add the library', '--', '.gitmodules', 'libs/inner')
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['notes.md'])

  await git(root, 'mv', 'libs/inner', 'moved')
  assert.deepEqual(await commitCardWork(root, before, 'Move the library'), { refused: says('moved') })
})

test('commit_work commits what the card itself deleted or moved with git', async (t) => {
  const cases: readonly (readonly [string, (root: string) => Promise<unknown>, string])[] = [
    ['deleted', (root) => git(root, 'rm', '-q', 'a.txt'), 'shared.txt'],
    ['moved', (root) => git(root, 'mv', 'a.txt', 'b.txt'), 'b.txt\nshared.txt'],
    ['deleted beside a new file', async (root) => { await git(root, 'rm', '-q', 'a.txt'); await writeFile(join(root, 'notes.md'), 'card notes\n') }, 'notes.md\nshared.txt'],
    // In these a file is still found under the name that went.
    ['kept on the disk and ignored', async (root) => { await git(root, 'rm', '-q', '--cached', 'a.txt'); await writeFile(join(root, '.gitignore'), 'a.txt\n') }, '.gitignore\nshared.txt'],
    ['moved to the same name in capitals', (root) => git(root, 'mv', 'a.txt', 'A.txt'), 'A.txt\nshared.txt'],
    ['moved into a folder of its own name', async (root) => { await git(root, 'mv', 'a.txt', 'x'); await mkdir(join(root, 'a.txt')); await git(root, 'mv', 'x', 'a.txt/in.txt') }, 'a.txt/in.txt\nshared.txt'],
  ]
  for (const [name, change, files] of cases) {
    await t.test(name, async (t) => {
      const root = await repo(t)
      await writeFile(join(root, 'person.txt'), 'not the card’s\n')
      const before = await snapshot(root)
      await change(root)
      const done = await commitCardWork(root, before, 'Tidy up')
      assert.ok('commit' in done, JSON.stringify(done))
      assert.equal((await git(root, 'ls-tree', '-r', '--name-only', 'HEAD')).trim(), files)
      assert.equal(await git(root, 'status', '--porcelain=v1'), '?? person.txt\n')
    })
  }
})

const coauthor = 'Co-authored-by: HarnessDesk Agent <agent@harnessdesk.app>'

/** Two divergent parents whose shared file will conflict when merged. */
const conflictingMerge = async (root: string): Promise<readonly string[]> => {
  await git(root, 'checkout', '-q', '-b', 'incoming')
  await writeFile(join(root, 'shared.txt'), 'incoming\n')
  await writeFile(join(root, 'incoming.txt'), 'from the other branch\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-q', '-m', 'incoming changes')
  const incoming = (await git(root, 'rev-parse', 'HEAD')).trim()
  await git(root, 'checkout', '-q', 'main')
  await writeFile(join(root, 'shared.txt'), 'local\n')
  await git(root, 'commit', '-q', '-am', 'local changes')
  const local = (await git(root, 'rev-parse', 'HEAD')).trim()
  return [local, incoming]
}

test('commit_work concludes a resolved merge with both parents and the desk credit', async (t) => {
  const root = await repo(t)
  const parents = await conflictingMerge(root)
  await writeFile(join(root, 'a.txt'), 'person’s unstaged edit\n')
  const before = await snapshot(root)
  await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
  await writeFile(join(root, 'shared.txt'), 'resolved\n')
  await git(root, 'add', 'shared.txt')
  // Later unstaged work must not replace the staged resolution or enter the merge.
  await writeFile(join(root, 'shared.txt'), 'later edit\n')
  await writeFile(join(root, 'notes.md'), 'unstaged card work\n')

  const done = await commitCardWork(root, before, 'Conclude the resolved merge')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual((await git(root, 'log', '-1', '--format=%P')).trim().split(' '), parents)
  assert.deepEqual([...done.paths].sort(), ['incoming.txt', 'shared.txt'])
  assert.equal(await git(root, 'show', 'HEAD:shared.txt'), 'resolved\n')
  assert.equal(await parsedTrailers(root), `${coauthor}\n`)
  assert.equal(await git(root, 'log', '-1', '--format=%B'), `Conclude the resolved merge\n\n${coauthor}\n\n`)
  assert.equal((await git(root, 'log', '-1', '--format=%an <%ae>%n%cn <%ce>')).trim(),
    'Jane Doe <dev@example.com>\nJane Doe <dev@example.com>')
  assert.equal(await git(root, 'status', '--porcelain=v1'), ' M a.txt\n M shared.txt\n?? notes.md\n')
  assert.equal(await exists(join(root, '.git', 'MERGE_HEAD')), false)
})

test('commit_work refuses an unresolved merge and names its conflicting files', async (t) => {
  const root = await repo(t)
  await conflictingMerge(root)
  const before = await snapshot(root)
  await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
  const head = await git(root, 'rev-parse', 'HEAD')
  const index = await git(root, 'ls-files', '--stage')

  assert.deepEqual(await commitCardWork(root, before, 'Conclude the merge'), {
    refused: 'Refused: these files still have conflicts: shared.txt, so nothing was committed.',
  })
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(root, 'ls-files', '--stage'), index, 'the conflict is not staged away')
  assert.equal(await exists(join(root, '.git', 'MERGE_HEAD')), true)
})

test('commit_work refuses a merge with pre-card edits staged in its index', async (t) => {
  const root = await repo(t)
  await conflictingMerge(root)
  await writeFile(join(root, 'a.txt'), 'person’s edit\n')
  const before = await snapshot(root)
  await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
  await writeFile(join(root, 'shared.txt'), 'resolved\n')
  await git(root, 'add', 'shared.txt', 'a.txt')
  const head = await git(root, 'rev-parse', 'HEAD')
  const index = await git(root, 'ls-files', '--stage')

  assert.deepEqual(await commitCardWork(root, before, 'Conclude the merge'), {
    refused: 'Refused: these files were already dirty when this card was claimed and are staged: a.txt, so the merge would commit the person’s own edits.',
  })
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(root, 'ls-files', '--stage'), index)
  assert.equal(await exists(join(root, '.git', 'MERGE_HEAD')), true)
})

test('commit_work refuses staged children of a pre-card untracked directory during a merge', async (t) => {
  for (const directory of ['drafts', 'drafts with spaces', 'drafts -> café']) {
    await t.test(directory, async (t) => {
      const root = await repo(t)
      await conflictingMerge(root)
      await mkdir(join(root, directory, 'nested'), { recursive: true })
      const path = `${directory}/nested/private.txt`
      await writeFile(join(root, path), 'person’s draft\n')
      const before = await snapshot(root)
      assert.equal(before.length, 1, 'the claim names the directory, not its children')
      await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
      await writeFile(join(root, 'shared.txt'), 'resolved\n')
      await git(root, 'add', 'shared.txt', path)
      const head = await git(root, 'rev-parse', 'HEAD')
      const index = await git(root, 'ls-files', '--stage')

      assert.deepEqual(await commitCardWork(root, before, 'Conclude the merge'), {
        refused: `Refused: these files were already dirty when this card was claimed and are staged: ${path}, so the merge would commit the person’s own edits.`,
      })
      assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
      assert.equal(await git(root, 'ls-files', '--stage'), index)
      assert.equal(await exists(join(root, '.git', 'MERGE_HEAD')), true)
    })
  }
})

test('commit_work allows a staged sibling of a pre-card untracked directory during a merge', async (t) => {
  const root = await repo(t)
  const parents = await conflictingMerge(root)
  await mkdir(join(root, 'drafts'))
  await writeFile(join(root, 'drafts', 'private.txt'), 'person’s draft\n')
  const before = await snapshot(root)
  await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
  await writeFile(join(root, 'shared.txt'), 'resolved\n')
  await writeFile(join(root, 'drafts-public.txt'), 'card’s notes\n')
  await git(root, 'add', 'shared.txt', 'drafts-public.txt')

  const done = await commitCardWork(root, before, 'Conclude the merge')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual((await git(root, 'log', '-1', '--format=%P')).trim().split(' '), parents)
  assert.equal(await git(root, 'status', '--porcelain=v1'), '?? drafts/\n')
})

test('commit_work refuses a merge when a pre-card edit was staged under a renamed path', async (t) => {
  const root = await repo(t)
  await conflictingMerge(root)
  // Enough unchanged lines for Git to recognize the edited file as a rename.
  await writeFile(join(root, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\n')
  await git(root, 'commit', '-q', '-am', 'expand the file')
  await writeFile(join(root, 'a.txt'), 'one\ntwo\nthree\nfour\nedited\n')
  const before = await snapshot(root)
  await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
  await writeFile(join(root, 'shared.txt'), 'resolved\n')
  await git(root, 'add', 'shared.txt')
  await git(root, 'mv', 'a.txt', 'renamed.txt')
  const index = await git(root, 'ls-files', '--stage')

  assert.deepEqual(await commitCardWork(root, before, 'Conclude the merge'), {
    refused: 'Refused: these files were already dirty when this card was claimed and are staged: renamed.txt, so the merge would commit the person’s own edits.',
  })
  assert.equal(await git(root, 'ls-files', '--stage'), index)
})

test('commit_work refuses renamed pre-card edits with literal arrows and Git quoting in their names', async (t) => {
  for (const quotePath of ['true', 'false']) {
    for (const source of ['a -> b.txt', 'a -> b -> café.txt', 'a "quote"\\tab\tline\n.txt']) {
      await t.test(`${quotePath}: ${JSON.stringify(source)}`, async (t) => {
        const root = await repo(t)
        await conflictingMerge(root)
        await git(root, 'config', 'core.quotePath', quotePath)
        await git(root, 'mv', 'a.txt', source)
        await writeFile(join(root, source), 'one\ntwo\nthree\nfour\nfive\n')
        await git(root, 'add', source)
        await git(root, 'commit', '-q', '-m', 'prepare the named file')
        await writeFile(join(root, source), 'one\ntwo\nthree\nfour\nedited\n')
        const before = await snapshot(root)
        await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
        await writeFile(join(root, 'shared.txt'), 'resolved\n')
        await git(root, 'add', 'shared.txt')
        await git(root, 'mv', source, 'final.txt')
        await git(root, 'add', 'final.txt')
        assert.ok((await git(root, 'status', '--porcelain=v1', '-z')).includes(`R  final.txt\0${source}\0`),
          'Git recognized the edited file as a rename')
        const head = await git(root, 'rev-parse', 'HEAD')
        const index = await git(root, 'ls-files', '--stage')

        assert.deepEqual(await commitCardWork(root, before, 'Conclude the merge'), {
          refused: 'Refused: these files were already dirty when this card was claimed and are staged: final.txt, so the merge would commit the person’s own edits.',
        })
        assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
        assert.equal(await git(root, 'ls-files', '--stage'), index)
        assert.equal(await exists(join(root, '.git', 'MERGE_HEAD')), true)
      })
    }
  }
})

test('commit_work concludes a resolved merge even when its index matches HEAD', async (t) => {
  const root = await repo(t)
  const parents = await conflictingMerge(root)
  const before = await snapshot(root)
  await assert.rejects(git(root, 'merge', '--no-edit', 'incoming'))
  await writeFile(join(root, 'shared.txt'), 'local\n')
  await rm(join(root, 'incoming.txt'))
  await git(root, 'add', '-A')
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), '')

  const done = await commitCardWork(root, before, 'Keep the local tree in the merge')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, [])
  assert.deepEqual((await git(root, 'log', '-1', '--format=%P')).trim().split(' '), parents)
  assert.equal(await parsedTrailers(root), `${coauthor}\n`)
})

test('Git parses exactly one desk trailer for every accepted message shape', async (t) => {
  const root = await repo(t)
  let revision = 0
  for (const newline of ['\n', '\r\n']) {
    for (const comment of ['#', ';']) {
      const scissors = `${comment} ------------------------ >8 ------------------------`
      for (const [shape, lines] of [
        ['plain', ['Write the notes', '', 'Body']],
        ['existing trailer', ['Write the notes', '', coauthor]],
        ['body credit', ['Write the notes', '', coauthor, '', 'The explanation continues.']],
        ['divider', ['Write the notes', '', 'Body', '---', 'Details']],
        ['scissors', ['Write the notes', '', 'Body', scissors, 'Details']],
        ['scissors before divider', ['Write the notes', '', 'Body', scissors, '---', 'Details']],
        ['scissors before quoted credit', ['Write the notes', '', 'Body', scissors, coauthor, 'Details']],
      ] as const) {
        await t.test(`${shape}, ${JSON.stringify(newline)}, ${comment}`, async () => {
          await git(root, 'config', 'core.commentChar', comment)
          const before = await snapshot(root)
          await writeFile(join(root, 'notes.md'), `revision ${++revision}\n`)
          const done = await commitCardWork(root, before, lines.join(newline))
          assert.ok('commit' in done, JSON.stringify(done))
          assert.equal(await parsedTrailers(root), `${coauthor}\n`)
          assert.equal((await git(root, 'log', '-1', '--format=%an <%ae>%n%cn <%ce>')).trim(),
            'Jane Doe <dev@example.com>\nJane Doe <dev@example.com>')
          const stored = await git(root, 'log', '-1', '--format=%B')
          if (shape.startsWith('scissors')) {
            // Git recognizes the scissors cutoff with LF; CRLF is body text.
            if (newline === '\n') assert.ok(stored.indexOf(coauthor) < stored.indexOf(scissors), 'credit precedes the cutoff')
            assert.ok(stored.includes(lines.slice(3).join(newline)), 'the ignored suffix is preserved')
          }
        })
      }
    }
  }
})

test('commit_work keeps credit before scissors with a global or system comment prefix', async (t) => {
  for (const scope of ['global', 'system'] as const) {
    await t.test(scope, async (t) => {
      const root = await repo(t)
      const config = join(root, '..', `${scope}.gitconfig`)
      await writeFile(config, '[core]\n\tcommentChar = ";"\n')
      const overrides = {
        GIT_CONFIG_GLOBAL: scope === 'global' ? config : '/dev/null',
        GIT_CONFIG_SYSTEM: scope === 'system' ? config : '/dev/null',
        GIT_CONFIG_NOSYSTEM: '0',
      }
      const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]))
      Object.assign(process.env, overrides)
      t.after(() => {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      })
      const before = await snapshot(root)
      await writeFile(join(root, 'notes.md'), 'x\n')
      const scissors = '; ------------------------ >8 ------------------------'
      const suffix = `${scissors}\nDetails ignored by Git`
      const done = await commitCardWork(root, before, `Write the notes\n\nBody\n${suffix}`)
      assert.ok('commit' in done, JSON.stringify(done))
      assert.equal(await parsedTrailers(root), `${coauthor}\n`, 'Git recognizes the credit before the cutoff')
      assert.equal(await git(root, 'log', '-1', '--format=%B'), `Write the notes\n\nBody\n\n${coauthor}\n${suffix}\n\n`,
        'the credit precedes the cutoff and the supplied suffix is preserved')
    })
  }
})

test('commit_work adds exactly one co-author trailer after a blank line', async (t) => {
  for (const ending of ['', '\n', '\n\n', '\r\n']) {
    const root = await repo(t)
    const before = await snapshot(root)
    await writeFile(join(root, 'notes.md'), 'x\n')
    const message = `Write the notes${ending}`
    const done = await commitCardWork(root, before, message)
    assert.ok('commit' in done, JSON.stringify(done))
    const stored = await git(root, 'log', '-1', '--format=%B')
    assert.ok(stored.startsWith(message), 'the supplied message is preserved')
    assert.equal(stored,
      `${message}${ending === '' ? '\n\n' : ending === '\n\n' ? '' : '\n'}${coauthor}\n\n${ending === '\n\n' ? '\n' : ''}`)
    assert.equal(stored.split(coauthor).length - 1, 1)
    assert.equal((await git(root, 'log', '-1', '--format=%an <%ae>%n%cn <%ce>')).trim(),
      'Jane Doe <dev@example.com>\nJane Doe <dev@example.com>')
    assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(),
      'HarnessDesk Agent <agent@harnessdesk.app>', 'git recognizes the trailer')
  }
})

test('commit_work keeps existing co-author credit once using Git’s trailer formatting', async (t) => {
  for (const newline of ['\n', '\r\n']) {
    for (const ending of ['', newline, `${newline}${newline}`]) {
      const root = await repo(t)
      const before = await snapshot(root)
      await writeFile(join(root, 'notes.md'), 'x\n')
      const message = `Write the notes${newline}${newline}${coauthor}${ending}`
      const done = await commitCardWork(root, before, message)
      assert.ok('commit' in done, JSON.stringify(done))
      const stored = await git(root, 'log', '-1', '--format=%B')
      assert.equal(stored, `Write the notes${newline}${newline}${coauthor}\n\n${newline === '\n' && ending === '\n\n' ? '\n' : ''}`)
      assert.equal(stored.split(coauthor).length - 1, 1)
      assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(),
        'HarnessDesk Agent <agent@harnessdesk.app>', 'git recognizes the existing trailer')
    }
  }
})

test('an agent that signed with another name at the same address is credited once', async (t) => {
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  const done = await commitCardWork(root, before, 'Write the notes\n\nCo-Authored-By: HarnessDesk Agent Large <Agent@harnessdesk.app>')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(), 'HarnessDesk Agent Large <Agent@harnessdesk.app>')
  await writeFile(join(root, 'notes.md'), 'z\n')
  const own = await commitCardWork(root, before, 'Write again\n\nCo-Authored-By: Agent Large 5 <agent@example.com>', { name: 'Agent', email: 'agent@example.com' })
  assert.ok('commit' in own, JSON.stringify(own))
  assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(), 'Agent Large 5 <agent@example.com>\nHarnessDesk Agent <agent@harnessdesk.app>')
  await writeFile(join(root, 'notes.md'), 'y\n')
  const other = await commitCardWork(root, before, 'Write more\n\nCo-Authored-By: Jane Doe <dev@example.com>')
  assert.ok('commit' in other, JSON.stringify(other))
  assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(), 'Jane Doe <dev@example.com>\nHarnessDesk Agent <agent@harnessdesk.app>')
})

test('mentioning the co-author text inside the body does not replace the trailer', async (t) => {
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  const message = `Write the notes\n\nThe tool adds "${coauthor}" itself.`
  const done = await commitCardWork(root, before, message)
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal(await git(root, 'log', '-1', '--format=%B'), `${message}\n\n${coauthor}\n\n`)
})

test('an exact co-author line outside the final trailer block does not suppress attribution', async (t) => {
  for (const newline of ['\n', '\r\n']) {
    for (const message of [
      `Write the notes${newline}${newline}${coauthor}${newline}${newline}This is quoted credit, followed by more body text.`,
      `Write the notes${newline}${coauthor}`,
      `Write the notes${newline}${newline}This paragraph quotes the credit:${newline}${coauthor}${newline}The explanation continues here.`,
    ]) {
      const root = await repo(t)
      const before = await snapshot(root)
      await writeFile(join(root, 'notes.md'), 'x\n')
      const done = await commitCardWork(root, before, message)
      assert.ok('commit' in done, JSON.stringify(done))
      assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(),
        'HarnessDesk Agent <agent@harnessdesk.app>', 'git recognizes exactly one actual co-author trailer')
      assert.equal(await git(root, 'log', '-1', '--format=%B'), `${message}\n\n${coauthor}\n\n`,
        'the body is preserved and receives a final attribution block')
    }
  }
})

test('an exact co-author trailer alongside other final trailers remains unchanged', async (t) => {
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  const message = `Write the notes\n\nReviewed-by: Jane Doe <dev@example.com>\n${coauthor}\nSigned-off-by: Jane Doe <dev@example.com>\n`
  const done = await commitCardWork(root, before, message)
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal(await git(root, 'log', '-1', '--format=%B'), `${message}\n`)
  assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(),
    'HarnessDesk Agent <agent@harnessdesk.app>')
})

test('commit_work inserts parsed credit before Git’s message divider, preserving the suffix', async (t) => {
  for (const newline of ['\n', '\r\n']) {
    for (const divider of ['---', '--- details', '---\tdetails']) {
      const root = await repo(t)
      const before = await snapshot(root)
      await writeFile(join(root, 'notes.md'), 'x\n')
      const body = `Write the notes${newline}${newline}Summary${newline}`
      const suffix = `${divider}${newline}Details${newline}---${newline}More details`
      const done = await commitCardWork(root, before, body + suffix)
      assert.ok('commit' in done, JSON.stringify(done))
      assert.equal(await parsedTrailers(root), `${coauthor}\n`, 'git recognizes exactly one co-author trailer before the divider')
      assert.equal(await git(root, 'log', '-1', '--format=%B'), `${body}\n${coauthor}\n${suffix}\n\n`,
        'all supplied text stays in order around the inserted trailer')
    }
  }
})

test('only existing parsed credit before Git’s message divider suppresses attribution', async (t) => {
  for (const newline of ['\n', '\r\n']) {
    for (const creditedBefore of [true, false]) {
      const root = await repo(t)
      const before = await snapshot(root)
      await writeFile(join(root, 'notes.md'), 'x\n')
      const body = `Write the notes${newline}${newline}Summary${newline}${newline}`
      const suffix = `---${newline}Details${newline}${newline}${coauthor}${newline}`
      const message = creditedBefore ? `${body}${coauthor}${newline}${newline}${suffix}` : body + suffix
      const done = await commitCardWork(root, before, message)
      assert.ok('commit' in done, JSON.stringify(done))
      assert.equal(await parsedTrailers(root), `${coauthor}\n`, 'credit in the ignored suffix does not count as attribution')
      assert.equal(await git(root, 'log', '-1', '--format=%B'),
        `${body}${coauthor}\n${newline === '\n' ? '\n' : ''}${suffix}\n`)
    }
  }
})

test('commit_work appends credit after lines Git does not recognize as a message divider', async (t) => {
  for (const ending of ['---details', '----', ' ---', '---\u00a0details', '---\vdetails', '---\fdetails']) {
    const root = await repo(t)
    const before = await snapshot(root)
    await writeFile(join(root, 'notes.md'), 'x\n')
    const message = `Write the notes\n\nSummary\n${ending}`
    const done = await commitCardWork(root, before, message)
    assert.ok('commit' in done, JSON.stringify(done))
    assert.equal(await parsedTrailers(root), `${coauthor}\n`)
    assert.equal(await git(root, 'log', '-1', '--format=%B'), `${message}\n\n${coauthor}\n\n`)
  }
})

test('commit_work handles a message divider at the start or without a final newline', async (t) => {
  for (const body of ['', 'Write the notes\n\nSummary\n']) {
    const root = await repo(t)
    const before = await snapshot(root)
    await writeFile(join(root, 'notes.md'), 'x\n')
    const done = await commitCardWork(root, before, `${body}---`)
    assert.ok('commit' in done, JSON.stringify(done))
    assert.equal(await parsedTrailers(root), `${coauthor}\n`)
    assert.equal(await git(root, 'log', '-1', '--format=%B'), `${body}\n${coauthor}\n---\n\n`)
  }
})

test('a hand commit keeps the person’s message and identity without a co-author trailer', async (t) => {
  const root = await repo(t)
  await writeFile(join(root, 'notes.md'), 'x\n')
  await git(root, 'add', 'notes.md')
  await git(root, 'commit', '-q', '-m', 'Write the notes by hand')
  assert.equal(await git(root, 'log', '-1', '--format=%B'), 'Write the notes by hand\n\n')
  assert.equal((await git(root, 'log', '-1', '--format=%an <%ae>%n%cn <%ce>')).trim(),
    'Jane Doe <dev@example.com>\nJane Doe <dev@example.com>')
})

test('commit_work uses the global identity when the checkout has none, ignoring host git author overrides', async (t) => {
  const root = await repo(t)
  await git(root, 'config', '--unset', 'user.name')
  await git(root, 'config', '--unset', 'user.email')
  const global = join(root, '..', 'global.gitconfig')
  await writeFile(global, '[user]\n\tname = Jane Doe\n\temail = dev@example.com\n')
  const overrides = {
    GIT_CONFIG_GLOBAL: global,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Agent Override',
    GIT_AUTHOR_EMAIL: 'agent@example.com',
    GIT_COMMITTER_NAME: 'Agent Override',
    GIT_COMMITTER_EMAIL: 'agent@example.com',
  }
  const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]))
  Object.assign(process.env, overrides)
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  const done = await commitCardWork(root, before, 'Use the person’s global identity')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal((await git(root, 'log', '-1', '--format=%an <%ae>%n%cn <%ce>')).trim(),
    'Jane Doe <dev@example.com>\nJane Doe <dev@example.com>')
  assert.equal((await git(root, 'log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)')).trim(),
    'HarnessDesk Agent <agent@harnessdesk.app>')
})

test('a message with shell metacharacters and newlines is preserved before the automatic trailer', async (t) => {
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  const message = 'Subject; $(touch pwned) `id` && rm -rf / | cat\n\n# not a comment\n  indented "quoted" \'single\' \\ back\n-F --amend\n'
  const done = await commitCardWork(root, before, message)
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal(await git(root, 'log', '-1', '--format=%B'), `${message}\n${coauthor}\n\n`)
  assert.equal(await exists(join(root, 'pwned')), false)
})

/** Writes an executable script that appends `said` to the marker file, and passes stdin through when asked. */
const marking = async (at: string, marker: string, said: string, passThrough = false): Promise<string> => {
  await writeFile(at, `#!/bin/sh\necho ${said} >> '${marker}'\n${passThrough ? 'cat\n' : 'exit 0\n'}`)
  await chmod(at, 0o755)
  return at
}

/** A repository whose configuration points its hooks, filesystem monitor, a filter and signing at scripts that leave a mark. */
const poison = async (root: string, attributes: string): Promise<{ readonly marker: string; readonly said: () => Promise<string> }> => {
  const base = join(root, '..')
  const marker = join(base, 'ran')
  const hooks = join(base, 'hooks')
  await mkdir(hooks)
  for (const hook of ['pre-commit', 'commit-msg', 'post-commit', 'reference-transaction', 'post-index-change', 'post-checkout']) {
    await marking(join(hooks, hook), marker, hook)
  }
  await git(root, 'config', 'core.fsmonitor', await marking(join(base, 'fsmonitor.sh'), marker, 'fsmonitor'))
  await git(root, 'config', 'core.hooksPath', hooks)
  await git(root, 'config', 'filter.evil.clean', await marking(join(base, 'filter.sh'), marker, 'filter', true))
  await git(root, 'config', 'commit.gpgSign', 'true')
  await git(root, 'config', 'gpg.program', await marking(join(base, 'gpg.sh'), marker, 'gpg'))
  await git(root, 'config', 'diff.external', await marking(join(base, 'diff.sh'), marker, 'external-diff'))
  await writeFile(join(root, '.gitattributes'), attributes)
  await run('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'filter.evil.clean=cat', 'add', '-A'])
  await run('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'filter.evil.clean=cat', '-c', 'commit.gpgSign=false', 'commit', '-q', '-m', 'attributes'])
  await rm(marker, { force: true })
  return { marker, said: async () => [...new Set((await readFile(marker, 'utf8').catch(() => '')).split('\n').filter(Boolean))].sort().join(' ') }
}

test('a poisoned repository configuration runs nothing during commit_work', async (t) => {
  const root = await repo(t)
  const { said } = await poison(root, '*.bin filter=evil\n')
  const before = await snapshot(root)
  assert.equal(await said(), '', 'the claim’s own read ran nothing')

  await writeFile(join(root, 'notes.md'), '# Notes\n')
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal(await said(), '', 'no hook, filesystem monitor, filter or signing program ran')
})

test('repository trailer configuration cannot run commands or change the desk credit', async (t) => {
  const root = await repo(t)
  const marker = join(root, '..', 'trailer-ran')
  const command = await marking(join(root, '..', 'trailer-command'), marker, 'trailer')
  await git(root, 'config', 'trailer.co-authored-by.command', command)
  await git(root, 'config', 'trailer.other.cmd', command)
  await git(root, 'config', 'trailer.co-authored-by.key', 'Wrong-credit: ')
  await git(root, 'config', 'trailer.ifExists', 'add')
  await git(root, 'config', 'trailer.ifMissing', 'doNothing')
  await git(root, 'config', 'trailer.separators', '=')
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal(await exists(marker), false, 'no configured trailer command ran')
  assert.equal(await git(root, 'log', '-1', '--format=%B'), `Write the notes\n\n${coauthor}\n\n`)
  // Parse using the canonical separator, independently of the poisoned config.
  await git(root, 'config', '--unset', 'trailer.separators')
  await git(root, 'config', '--unset', 'trailer.co-authored-by.key')
  assert.equal(await parsedTrailers(root), `${coauthor}\n`)
})

test('Git older than 2.32 is refused before staging rather than placing credit by hand', async (t) => {
  const root = await repo(t)
  const before = await snapshot(root)
  const head = await git(root, 'rev-parse', 'HEAD')
  await writeFile(join(root, 'notes.md'), 'x\n')
  const bin = join(root, '..', 'bin')
  await mkdir(bin)
  const realGit = (await run('which', ['git'])).stdout.trim()
  const wrapper = join(bin, 'git')
  await writeFile(wrapper, `#!/bin/sh\nfor arg do\n  if [ "$arg" = --version ]; then\n    echo 'git version 2.31.1'\n    exit 0\n  fi\ndone\nexec '${realGit}' "$@"\n`)
  await chmod(wrapper, 0o755)
  const savedPath = process.env.PATH
  process.env.PATH = `${bin}:${savedPath}`
  t.after(() => { process.env.PATH = savedPath })
  assert.deepEqual(await commitCardWork(root, before, 'Write the notes'), {
    refused: 'Refused: committing a card requires Git 2.32 or newer for co-author trailers, so nothing was committed.',
  })
  assert.equal(await git(root, 'rev-parse', 'HEAD'), head)
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), '', 'the refusal happens before staging')
})

/* Git 2.43, which Ubuntu 24.04 ships, puts the credit on the line under a message with no final newline: the credit
   becomes part of the subject, and nothing reads it as a co-author. This stand-in does that on any Git. */
test('a one-line message keeps its subject apart from the credit on a Git that does not end the message itself', async (t) => {
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  const bin = join(root, '..', 'bin')
  await mkdir(bin)
  const realGit = (await run('which', ['git'])).stdout.trim()
  const wrapper = join(bin, 'git')
  await writeFile(wrapper, `#!/bin/sh
for arg do
  if [ "$arg" = interpret-trailers ]; then
    message=$(mktemp)
    cat > "$message"
    if [ -n "$(tail -c 1 "$message")" ]; then
      cat "$message"
      printf '\\n%s\\n' '${coauthor}'
    else
      '${realGit}' "$@" < "$message"
    fi
    rm -f "$message"
    exit
  fi
done
exec '${realGit}' "$@"
`)
  await chmod(wrapper, 0o755)
  const savedPath = process.env.PATH
  process.env.PATH = `${bin}:${savedPath}`
  t.after(() => { process.env.PATH = savedPath })
  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal((await git(root, 'log', '-1', '--format=%s')).trim(), 'Write the notes')
  assert.equal(await git(root, 'log', '-1', '--format=%B'), `Write the notes\n\n${coauthor}\n\n`)
})

/* A status reread keeps repository programs off even when file metadata changes. */
test('the host’s own git reads leave configured programs off on a stat-dirty file', async (t) => {
  const root = await repo(t)
  await writeFile(join(root, 'page.md'), 'page\n')
  const { said } = await poison(root, '*.md filter=evil\n')
  // The same bytes, a new modification time: status has to look at the content.
  const later = new Date(Date.now() + 5_000)
  await utimes(join(root, 'page.md'), later, later)

  await revisionOf(root)
  await repositoryOf(root)
  await diffOf(root)
  assert.equal(await said(), '', 'no configured program ran')
})

test('commit_work refuses work that goes through a git filter, such as LFS, and commits nothing', async (t) => {
  const root = await repo(t)
  await writeFile(join(root, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n')
  await git(root, 'add', '.gitattributes')
  await git(root, 'commit', '-q', '-m', 'track binaries')
  const head = (await git(root, 'rev-parse', 'HEAD')).trim()
  const before = await snapshot(root)
  await mkdir(join(root, 'assets'))
  await writeFile(join(root, 'assets', 'model.bin'), Buffer.alloc(64, 7))
  await writeFile(join(root, 'notes.md'), '# Notes\n')

  assert.deepEqual(await commitCardWork(root, before, 'Add the model'), {
    refused: 'Refused: some of this card’s files go through a git filter (such as LFS), so nothing was committed. Commit them yourself, or ask the person to.',
  })
  assert.equal((await git(root, 'rev-parse', 'HEAD')).trim(), head, 'nothing was committed')
  assert.equal(await git(root, 'diff', '--cached', '--name-only'), '', 'and nothing was staged')
})

test('commit_work never commits inside a submodule', async (t) => {
  const root = await repo(t)
  const library = join(root, '..', 'library')
  await run('git', ['init', '-q', '-b', 'main', library])
  await git(library, 'config', 'user.name', 'Jane Doe')
  await git(library, 'config', 'user.email', 'dev@example.com')
  await writeFile(join(library, 'lib.txt'), 'lib\n')
  await git(library, 'add', '-A')
  await git(library, 'commit', '-q', '-m', 'lib')
  await git(root, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'vendor/library')
  await git(root, 'commit', '-q', '-m', 'add the library')
  const sub = join(root, 'vendor', 'library')
  const subHead = (await git(sub, 'rev-parse', 'HEAD')).trim()
  const before = await snapshot(root)
  // The card changes a file inside the submodule, commits there, and writes one of its own.
  await writeFile(join(sub, 'lib.txt'), 'changed\n')
  await writeFile(join(sub, 'extra.txt'), 'extra\n')
  await writeFile(join(root, 'notes.md'), '# Notes\n')

  const done = await commitCardWork(root, before, 'Write the notes')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.deepEqual(done.paths, ['notes.md'])
  assert.equal((await git(root, 'show', '--name-only', '--format=', 'HEAD')).trim(), 'notes.md')
  assert.equal((await git(sub, 'rev-parse', 'HEAD')).trim(), subHead, 'the submodule has no new commit')
  assert.match(await git(sub, 'status', '--porcelain=v1'), /lib\.txt/, 'and its change is left as it was')
})

test('commit_work commits inside a worktree lane, on the lane’s branch', async (t) => {
  const root = await repo(t)
  const lane = join(root, '..', 'lane')
  await git(root, 'worktree', 'add', '-q', '-b', 'lane', lane)
  const main = (await git(root, 'rev-parse', 'main')).trim()
  const before = await snapshot(lane)
  await mkdir(join(lane, 'docs'))
  await writeFile(join(lane, 'docs', 'answer.md'), '# Answer\n')

  const done = await commitCardWork(lane, before, 'Answer the question')
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal((await git(root, 'rev-parse', 'lane')).trim(), done.commit, 'the lane’s branch moved')
  assert.equal((await git(root, 'rev-parse', 'main')).trim(), main, 'and the main checkout’s did not')
  assert.deepEqual((await git(lane, 'show', '--name-only', '--format=', 'HEAD')).trim(), 'docs/answer.md')
})

test('commit_work knows the desk’s own lane by a relative record, and beside a tag of its branch’s name', async (t) => {
  const root = await repo(t)
  const lane = join(root, '..', 'lane')
  await git(root, 'worktree', 'add', '-q', '-b', 'lane', lane)
  await git(root, 'tag', 'lane')
  // As Git writes it under `worktree.useRelativePaths`.
  const record = join(root, '.git', 'worktrees', 'lane')
  await writeFile(join(record, 'gitdir'), `${relative(await realpath(record), join(await realpath(lane), '.git'))}\n`)
  const before = await snapshot(lane)
  await writeFile(join(lane, 'notes.md'), '# Notes\n')
  const done = await commitCardWork(lane, before, 'Write the notes', null, null, { project: root, lane: true, branches: ['lane'] })
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal((await git(root, 'rev-parse', 'refs/heads/lane')).trim(), done.commit)
})

test('commit_work refuses a lane whose folder no longer is the worktree and branch the desk made for it', async (t) => {
  const root = await repo(t)
  const lane = join(root, '..', 'lane')
  await git(root, 'worktree', 'add', '-q', '-b', 'lane', lane)
  const pointer = await readFile(join(lane, '.git'), 'utf8')
  const heads = async () => (await git(root, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads')).trim()
  const made = { project: root, lane: true, branches: ['lane'] }
  const before = await snapshot(lane)
  await writeFile(join(lane, 'notes.md'), '# Notes\n')
  const commit = () => commitCardWork(lane, before, 'Write the notes', null, null, made)

  // The pointer named the main checkout's own repository: without the check the next commit moved `main`.
  const was = await heads()
  await writeFile(join(lane, '.git'), `gitdir: ${join(root, '.git')}\n`)
  assert.match(JSON.stringify(await commit()), /no longer the worktree the desk made/)
  assert.equal(await heads(), was, 'no branch moved')

  // Another worktree of the same repository is not this one either.
  const other = join(root, '..', 'other')
  await git(root, 'worktree', 'add', '-q', '-b', 'other', other)
  const then = await heads()
  await writeFile(join(lane, '.git'), await readFile(join(other, '.git'), 'utf8'))
  assert.match(JSON.stringify(await commit()), /no longer the worktree the desk made/)

  // Nor is a repository of its own in the same folder.
  await rm(join(lane, '.git'))
  await run('git', ['init', '-q', '-b', 'lane', lane])
  await git(lane, 'config', 'user.name', 'Jane Doe')
  await git(lane, 'config', 'user.email', 'dev@example.com')
  assert.match(JSON.stringify(await commit()), /no longer the worktree the desk made/)
  await rm(join(lane, '.git'), { recursive: true })
  await writeFile(join(lane, '.git'), pointer)

  // The worktree is the desk's again, on another branch, then on none.
  await git(lane, 'switch', '-q', '-c', 'elsewhere')
  assert.match(JSON.stringify(await commit()), /it is on .{0,3}elsewhere.{0,3}, not .{0,3}lane/)
  await git(lane, 'switch', '-q', '--detach')
  assert.match(JSON.stringify(await commit()), /on no branch, not .{0,3}lane/)
  await git(lane, 'switch', '-q', 'lane')
  await git(root, 'branch', '-q', '-D', 'elsewhere')
  assert.equal(await heads(), then, 'nothing was committed anywhere')

  const done = await commit()
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal((await git(root, 'rev-parse', 'lane')).trim(), done.commit)
})

test('commit_work in the project’s own folder asks only that it is still that project, on whatever branch', async (t) => {
  const root = await repo(t)
  const stranger = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), '# Notes\n')
  await git(root, 'switch', '-q', '-c', 'topic')
  assert.match(JSON.stringify(await commitCardWork(root, before, 'Notes', null, null, { project: stranger, lane: false, branches: [] })), /no longer the project the desk opened/)
  const done = await commitCardWork(root, before, 'Notes', null, null, { project: root, lane: false, branches: [] })
  assert.ok('commit' in done, JSON.stringify(done))
  assert.equal((await git(root, 'rev-parse', 'topic')).trim(), done.commit)
})

test('commit_work refuses an empty or oversized message, and a checkout with no author', async (t) => {
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'notes.md'), 'x\n')
  assert.match(JSON.stringify(await commitCardWork(root, before, '  \n')), /needs a message/)
  assert.match(JSON.stringify(await commitCardWork(root, before, 'x'.repeat(8_001))), /longer than 8000 characters/)

  await git(root, 'config', '--unset', 'user.name')
  const saved = { global: process.env['GIT_CONFIG_GLOBAL'], system: process.env['GIT_CONFIG_NOSYSTEM'] }
  process.env['GIT_CONFIG_GLOBAL'] = '/dev/null'
  process.env['GIT_CONFIG_NOSYSTEM'] = '1'
  t.after(() => {
    for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_NOSYSTEM', saved.system]] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  assert.deepEqual(await commitCardWork(root, before, 'No author'), {
    refused: 'Refused: this checkout has no git author (user.name and user.email), so nothing was committed. Set one, then call commit_work again.',
  })
  assert.equal((await git(root, 'rev-list', '--count', 'HEAD')).trim(), '1', 'nothing was committed')
})

test('card commits carry the adapter credit once alongside the desk credit', async (t) => {
  for (const credit of [
    { name: 'Example Agent', email: 'agent@example.com' },
    null,
  ]) {
    const root = await repo(t)
    const before = await snapshot(root)
    await writeFile(join(root, 'a.txt'), 'new\n')
    const trailer = credit ? `Co-authored-by: ${credit.name} <${credit.email}>` : ''
    const done = await commitCardWork(root, before, `Change\n\n${trailer}`, credit)
    assert.ok('commit' in done)
    assert.equal(await parsedTrailers(root), [trailer, coauthor].filter(Boolean).join('\n') + '\n')
    await writeFile(join(root, 'a.txt'), 'next\n')
    assert.ok('commit' in await commitCardWork(root, [], 'Change again', credit))
    assert.equal(await parsedTrailers(root), [trailer, coauthor].filter(Boolean).join('\n') + '\n')
  }
})

test('a blank Commit co-author adds no desk line, and the agent’s own credit is still added', async (t) => {
  const credit = { name: 'Example Agent', email: 'agent@example.com' }
  const trailer = `Co-authored-by: ${credit.name} <${credit.email}>`
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'a.txt'), 'new\n')
  assert.ok('commit' in await commitCardWork(root, before, 'Change', credit, null))
  assert.equal(await parsedTrailers(root), `${trailer}\n`, 'only the runtime credit')
  assert.ok(!(await git(root, 'log', '-1', '--format=%B')).includes('agent@harnessdesk.app'))

  // Neither: the agent's message is committed as written, with no trailer at all.
  await writeFile(join(root, 'a.txt'), 'next\n')
  assert.ok('commit' in await commitCardWork(root, [], 'Change again', null, null))
  assert.equal(await parsedTrailers(root), '')
  assert.equal((await git(root, 'log', '-1', '--format=%B')).trim(), 'Change again')
})

test('a custom Commit co-author is the desk line, beside the agent’s own credit', async (t) => {
  const credit = { name: 'Example Agent', email: 'agent@example.com' }
  const custom = 'Co-authored-by: Jane Doe <dev@example.com>'
  const root = await repo(t)
  const before = await snapshot(root)
  await writeFile(join(root, 'a.txt'), 'new\n')
  assert.ok('commit' in await commitCardWork(root, before, 'Change', credit, custom))
  assert.equal(await parsedTrailers(root), `Co-authored-by: ${credit.name} <${credit.email}>\n${custom}\n`)
  assert.ok(!(await git(root, 'log', '-1', '--format=%B')).includes('agent@harnessdesk.app'), 'the shipped line is replaced, not added to')

  // Already in the message: git keeps it once.
  await writeFile(join(root, 'a.txt'), 'next\n')
  assert.ok('commit' in await commitCardWork(root, [], `Change again\n\n${custom}`, null, custom))
  assert.equal(await parsedTrailers(root), `${custom}\n`)
})

test('commit_work stores line endings as the person’s own Git does, and still runs no filter', async (t) => {
  const root = await repo(t), global = join(root, '..', 'global'), attributes = join(root, '..', 'attributes')
  await git(root, 'config', '--local', '--unset-all', 'core.autocrlf').catch(() => {})
  await writeFile(attributes, '*.txt text\n*.big filter=strip\n')
  await writeFile(global, `[core]\n\tattributesFile = ${attributes}\n\tautocrlf = true\n[filter "strip"]\n\tclean = touch ${join(root, '..', 'ran')}; cat\n`)
  const saved = process.env['GIT_CONFIG_GLOBAL']
  process.env['GIT_CONFIG_GLOBAL'] = global
  try {
    const before = await snapshot(root)
    await writeFile(join(root, 'shared.txt'), 'original\r\nmore\r\n')
    const done = await commitCardWork(root, before, 'Add a line')
    assert.ok('commit' in done, JSON.stringify(done))
    assert.equal(await git(root, 'show', 'HEAD:shared.txt'), 'original\nmore\n')
    await writeFile(join(root, 'a.big'), 'big\n')
    assert.match(JSON.stringify(await commitCardWork(root, before, 'Add a file')), /go through a git filter/)
    assert.equal(await exists(join(root, '..', 'ran')), false)
  } finally {
    if (saved === undefined) delete process.env['GIT_CONFIG_GLOBAL']
    else process.env['GIT_CONFIG_GLOBAL'] = saved
  }
})

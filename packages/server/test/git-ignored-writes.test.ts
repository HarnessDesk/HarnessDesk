import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'

import { checkoutCommit, cherryPick, commitAll, discardFiles, merge, mergeAbort, mergeVerified, pull, rebase, reset, revertCommit, stashApply, stashSave, verifyMerge } from '../src/git-actions.js'
import { assertIgnoredFilesPreserved } from '../src/git-ignored.js'
import { checkout } from '../src/git-ops.js'

/**
 * Every action that lets Git write in a person's checkout, met by a file of
 * theirs standing where it writes. Git counts an ignored file as nobody's: it
 * is in no commit and in no status, so once replaced it is gone. Real repositories,
 * one per case.
 */

// The product starts Git itself, and Git refuses a submodule on this disk unless told otherwise.
Object.assign(process.env, {
  GIT_CONFIG_COUNT: '3',
  GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always',
  GIT_CONFIG_KEY_1: 'user.name', GIT_CONFIG_VALUE_1: 'Jane Doe',
  GIT_CONFIG_KEY_2: 'user.email', GIT_CONFIG_VALUE_2: 'dev@example.com',
})

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> => (await run('git', ['-C', cwd, ...args])).stdout.trim()

const scratch: string[] = []
after(async () => { for (const dir of scratch) await rm(dir, { recursive: true, force: true }) })
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-ignored-writes-'))
  scratch.push(dir)
  return dir
}

const put = async (root: string, path: string, text: string): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
}
const read = (root: string, path: string): Promise<string> => readFile(join(root, path), 'utf8').catch(() => '(gone)')
const commit = async (root: string, message: string, ...paths: string[]): Promise<string> => {
  await git(root, 'add', '-f', ...(paths.length > 0 ? paths : ['-A']))
  await git(root, 'commit', '-qm', message)
  return git(root, 'rev-parse', 'HEAD')
}

const MINE = 'local settings\n'

/** Makes a repository once and hands each case a copy of it: most of a case's time was Git making the same one again. */
const copied = (make: () => Promise<string>): (() => Promise<string>) => {
  let made: Promise<string> | undefined
  return async () => {
    const dir = join(await tempDir(), 'app')
    await cp(await (made ??= make()), dir, { recursive: true, verbatimSymlinks: true })
    return dir
  }
}

/** `a.txt` and `conf` tracked; `.env`, `*.key` and `local` ignored. */
const seed = copied(async () => {
  const dir = join(await tempDir(), 'app')
  await mkdir(dir)
  await git(dir, 'init', '-q', '-b', 'main')
  await put(dir, 'a.txt', 'one\n')
  await put(dir, 'conf', 'shared\n')
  await put(dir, '.gitignore', '.env\n*.key\nlocal\n')
  await commit(dir, 'first')
  return dir
})

/** A project that once committed `.env` and stopped, with the person's own file there now. */
const seedDropped = async (): Promise<{ dir: string; older: string }> => {
  const dir = await seed()
  await put(dir, '.env', 'committed settings\n')
  const older = await commit(dir, 'settings', '.env')
  await git(dir, 'rm', '-q', '.env')
  await git(dir, 'commit', '-qm', 'stop tracking settings')
  await put(dir, '.env', MINE)
  return { dir, older }
}

/** The tracked `conf` is gone and a folder of that name holds an ignored file: putting `conf` back removes it. */
const folderInTheWay = async (dir: string): Promise<void> => {
  await rm(join(dir, 'conf'))
  await put(dir, 'conf/my.key', MINE)
}

type Refusal = Error & { wireCode?: string; wireData?: { seen: string; files: string[] } }
const refusalOf = async (acting: Promise<unknown>): Promise<Refusal> => {
  const refusal = await acting.then(() => null, (error: unknown) => error)
  assert.ok(refusal instanceof Error, 'the action went ahead')
  return refusal
}

// -------------------------------------------------------------------- reset

test('a hard reset names the ignored file it would replace, and replaces it only on the person’s word', async () => {
  const { dir, older } = await seedDropped()
  const before = await git(dir, 'rev-parse', 'HEAD')

  const refusal = await refusalOf(reset(dir, older, 'hard'))
  assert.equal(refusal.message, 'Files in app would be overwritten: .env.')
  assert.equal(refusal.wireCode, 'ignoredFilesInTheWay')
  assert.equal(await read(dir, '.env'), MINE)
  assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)

  await reset(dir, older, 'hard', refusal.wireData!.seen)
  assert.equal(await read(dir, '.env'), 'committed settings\n')
  assert.equal(await git(dir, 'rev-parse', 'HEAD'), older)
})

test('a yes to replacing one ignored file does not cover another that came since', async () => {
  const dir = await seed()
  await put(dir, '.env', 'committed settings\n')
  await put(dir, 'site.key', 'committed key\n')
  const older = await commit(dir, 'settings', '.env', 'site.key')
  await git(dir, 'rm', '-q', '.env', 'site.key')
  await git(dir, 'commit', '-qm', 'stop tracking them')
  await put(dir, '.env', MINE)
  const { wireData } = await refusalOf(reset(dir, older, 'hard'))

  await put(dir, 'site.key', MINE)
  const again = await refusalOf(reset(dir, older, 'hard', wireData!.seen))
  assert.match(again.message, /\.env, site\.key/)
  assert.equal(await read(dir, '.env'), MINE)
  assert.equal(await read(dir, 'site.key'), MINE)
})

test('a hard reset that stays on the same commit still asks about what it would replace', async () => {
  const dir = await seed()
  await put(dir, '.env', 'committed settings\n')
  await commit(dir, 'settings', '.env')
  await git(dir, 'rm', '-q', '--cached', '.env')
  await put(dir, '.env', MINE)
  assert.match((await refusalOf(reset(dir, 'HEAD', 'hard'))).message, /\.env/)
  assert.equal(await read(dir, '.env'), MINE)

  const other = await seed()
  await folderInTheWay(other)
  assert.match((await refusalOf(reset(other, 'HEAD', 'hard'))).message, /conf\/my\.key/)
  assert.equal(await read(other, 'conf/my.key'), MINE)
})

test('a reset asks nothing when no ignored file is in its way', async () => {
  const { dir, older } = await seedDropped()
  for (const mode of ['soft', 'mixed'] as const) await reset(dir, older, mode)
  assert.equal(await read(dir, '.env'), MINE)

  const other = await seed()
  await put(other, 'a.txt', 'two\n')
  await commit(other, 'second')
  await put(other, '.env', MINE)
  await put(other, 'a.txt', 'three\n')
  await reset(other, 'HEAD^', 'hard')
  assert.equal(await read(other, 'a.txt'), 'one\n')
  assert.equal(await read(other, '.env'), MINE)
})

// -------------------------------------------------------- merge, abort, commit

/** A merge of `work` that stops on `a.txt`. */
const divergedOn = async (dir: string, work: () => Promise<void>): Promise<void> => {
  await git(dir, 'checkout', '-qb', 'work')
  await put(dir, 'a.txt', 'theirs\n')
  await work()
  await git(dir, 'commit', '-qam', 'their work')
  await git(dir, 'checkout', '-q', 'main')
  await put(dir, 'a.txt', 'ours\n')
  await git(dir, 'commit', '-qam', 'our work')
}

test('aborting a merge stops before it replaces an ignored file, and the merge stays', async () => {
  const dir = await seed()
  await put(dir, '.env', 'committed settings\n')
  await commit(dir, 'settings', '.env')
  await divergedOn(dir, async () => { await git(dir, 'rm', '-q', '.env') })
  const { stopped } = await merge(dir, 'work')
  await put(dir, '.env', MINE)

  assert.equal((await refusalOf(mergeAbort(dir, stopped!))).message, 'Files in app would be overwritten: .env. Move them before trying again.')
  assert.equal(await read(dir, '.env'), MINE)
  assert.equal(await git(dir, 'rev-parse', 'MERGE_HEAD'), stopped!.mergeHead)

  await rm(join(dir, '.env'))
  await mergeAbort(dir, stopped!)
  assert.equal(await read(dir, '.env'), 'committed settings\n')
})

for (const end of ['aborting', 'committing'] as const) {
  test(`${end} a merge stops before the edits it set aside come back over an ignored file`, async () => {
    const dir = await seed()
    await divergedOn(dir, async () => {})
    await git(dir, 'config', 'merge.autoStash', 'true')
    await put(dir, '.env', 'set aside\n')
    await git(dir, 'add', '-f', '.env')
    const { stopped } = await merge(dir, 'work')
    await put(dir, '.env', MINE)
    await put(dir, 'a.txt', 'both\n')

    const refusal = await refusalOf(end === 'aborting' ? mergeAbort(dir, stopped!) : commitAll(dir, 'both'))
    assert.match(refusal.message, /Files in app would be overwritten: \.env\./)
    assert.equal(await read(dir, '.env'), MINE)
    assert.equal(await git(dir, 'rev-parse', 'MERGE_HEAD'), stopped!.mergeHead)
  })
}

test('a merge looks for ignored files after its preparation, not only before', async () => {
  const dir = await seed()
  await git(dir, 'checkout', '-qb', 'work')
  await put(dir, '.env', 'incoming settings\n')
  const work = await commit(dir, 'settings', '.env')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'commit', '--allow-empty', '-qm', 'our work')

  const refusal = await refusalOf(mergeVerified(dir, work, 'main', async () => {
    await put(dir, '.env', MINE)
    return () => {}
  }))
  assert.match(refusal.message, /\.env/)
  assert.equal(await read(dir, '.env'), MINE)
})

// --------------------------------------------------------- stash and autostash

test('stashing stops when putting a tracked file back would remove an ignored one', async () => {
  const dir = await seed()
  await folderInTheWay(dir)
  assert.match((await refusalOf(stashSave(dir))).message, /conf\/my\.key/)
  assert.equal(await read(dir, 'conf/my.key'), MINE)
  assert.equal(await git(dir, 'stash', 'list'), '')
})

test('stashing goes ahead when the stash itself keeps the file, and applying brings it back', async () => {
  const dir = await seed()
  await put(dir, '.env', 'committed settings\n')
  await commit(dir, 'settings', '.env')
  await git(dir, 'rm', '-q', '--cached', '.env')
  await put(dir, '.env', MINE)
  await stashSave(dir)
  await stashApply(dir, 'stash@{0}', true)
  assert.equal(await read(dir, '.env'), MINE)
})

for (const [verb, setting] of [['merge', 'merge.autoStash'], ['merge', 'branch.main.mergeOptions'], ['rebase', 'rebase.autoStash'], ['pull', 'pull.autoStash']] as const) {
  test(`${verb} with ${setting} stops when setting edits aside would remove an ignored file`, async () => {
    const origin = await seed()
    const dir = join(await tempDir(), 'app')
    await run('git', ['clone', '-q', origin, dir])
    await put(origin, 'b.txt', 'two\n')
    await commit(origin, 'second')
    await git(dir, 'fetch', '-q')
    await git(dir, 'config', setting, setting.endsWith('Options') ? '--autostash' : 'true')
    await folderInTheWay(dir)
    const before = await git(dir, 'rev-parse', 'HEAD')

    const acting = verb === 'merge' ? merge(dir, 'origin/main') : verb === 'rebase' ? rebase(dir, 'origin/main') : pull(dir)
    assert.match((await refusalOf(acting)).message, /conf\/my\.key/)
    assert.equal(await read(dir, 'conf/my.key'), MINE)
    assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)
  })
}

test('a merge that sets nothing aside is not held up by a folder it does not touch', async () => {
  const dir = await seed()
  await git(dir, 'checkout', '-qb', 'work')
  await put(dir, 'b.txt', 'two\n')
  await commit(dir, 'second')
  await git(dir, 'checkout', '-q', 'main')
  await folderInTheWay(dir)
  await merge(dir, 'work')
  assert.equal(await read(dir, 'b.txt'), 'two\n')
  assert.equal(await read(dir, 'conf/my.key'), MINE)
})

// ------------------------------------------------------------------ discard

test('discarding stops when a folder or a file of the person’s stands where the tracked file goes', async () => {
  const dir = await seed()
  await folderInTheWay(dir)
  await put(dir, 'new.txt', 'new\n')
  const trashed: string[] = []
  const trash = async (path: string): Promise<void> => { trashed.push(path); await rm(path) }
  assert.equal((await refusalOf(discardFiles(dir, ['new.txt', 'conf'], trash))).message, 'Files in app would be overwritten: conf/my.key. Move them before trying again.')
  assert.equal(await read(dir, 'conf/my.key'), MINE)
  assert.deepEqual(trashed, [])

  const other = await seed()
  await put(other, 'local/x', 'shared\n')
  await commit(other, 'a folder', 'local/x')
  await rm(join(other, 'local'), { recursive: true })
  await put(other, 'local', MINE)
  assert.match((await refusalOf(discardFiles(other, ['local/x'], trash))).message, /: local\./)
  assert.equal(await read(other, 'local'), MINE)
})

test('discarding everything still moves the new files to the Trash and puts the tracked one back', async () => {
  const dir = await seed()
  await rm(join(dir, 'conf'))
  await put(dir, 'conf/notes.txt', 'notes\n')
  const trashed: string[] = []
  await discardFiles(dir, ['conf', 'conf/notes.txt'], async (path) => { trashed.push(path); await rm(path) })
  assert.equal(trashed.length, 1)
  assert.equal(await read(dir, 'conf'), 'shared\n')
})

// --------------------------------------------------------------- submodules

/** `app` holds the submodule `lib`; upstream has since moved `lib` to a commit that adds `added`. */
const submoduleMoved = (added: string) => copied(async () => {
  const lib = await seed()
  const upstream = await seed()
  await git(upstream, 'submodule', '--quiet', 'add', lib, 'lib')
  await commit(upstream, 'a submodule')
  const dir = join(await tempDir(), 'app')
  await run('git', ['clone', '-q', '--recurse-submodules', upstream, dir])
  await git(dir, 'config', 'submodule.recurse', 'true')
  await put(lib, added, 'incoming\n')
  const at = await commit(lib, 'their work', added)
  await git(join(upstream, 'lib'), 'fetch', '-q')
  await git(join(upstream, 'lib'), 'checkout', '-q', at)
  await commit(upstream, 'move the submodule', 'lib')
  return dir
})
const seedSubmodule = submoduleMoved('b.txt')
const seedSubmoduleSettings = submoduleMoved('.env')
/** Whether the submodule is where the project's newest commit has it. */
const libFollows = async (dir: string): Promise<boolean> =>
  await git(join(dir, 'lib'), 'rev-parse', 'HEAD') === await git(dir, 'rev-parse', 'origin/main:lib')

test('pull brings a submodule along when submodule.recurse is on, as git pull does', async () => {
  const dir = await seedSubmodule()
  await pull(dir)
  assert.equal(await libFollows(dir), true)
  assert.equal(await git(dir, 'status', '--porcelain'), '')
})

test('pull brings a submodule along that an earlier pull left behind', async () => {
  const dir = await seedSubmodule()
  await git(dir, 'fetch', '-q')
  await git(dir, 'merge', '-q', '--ff-only', 'origin/main')
  assert.equal(await libFollows(dir), false)
  await pull(dir)
  assert.equal(await libFollows(dir), true)
})

test('pull leaves a submodule alone when submodule.recurse is off, as git pull does', async () => {
  const dir = await seedSubmodule()
  await git(dir, 'config', '--unset', 'submodule.recurse')
  await pull(dir)
  assert.equal(await libFollows(dir), false)
})

test('pull never starts the update command a repository’s settings name for a submodule', async () => {
  const dir = await seedSubmodule()
  const mark = join(await tempDir(), 'started')
  await git(dir, 'config', 'submodule.lib.update', `!touch '${mark}'; true`)
  await pull(dir)
  await assert.rejects(stat(mark), { code: 'ENOENT' })
  assert.equal(await libFollows(dir), true)
})

test('pull fetches a submodule’s commit when the fetch was told to leave submodules out', async () => {
  const dir = await seedSubmodule()
  await git(dir, 'config', 'fetch.recurseSubmodules', 'false')
  await pull(dir)
  assert.equal(await libFollows(dir), true)
})

test('pull stops before merging when a submodule’s ignored file is in the way', async () => {
  const dir = await seedSubmoduleSettings()
  await put(dir, 'lib/.env', MINE)
  const before = await git(dir, 'rev-parse', 'HEAD')
  assert.match((await refusalOf(pull(dir))).message, /Files in app would be overwritten: lib\/\.env\./)
  assert.equal(await read(dir, 'lib/.env'), MINE)
  assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)
  assert.equal(await git(dir, 'status', '--porcelain'), '')
})

for (const [verb, act] of [
  ['switching branches', (dir: string) => checkout(dir, 'next')],
  ['opening a new branch', async (dir: string) => checkout(dir, 'fresh', { create: true, at: await git(dir, 'rev-parse', 'next') })],
  ['checking out a commit', async (dir: string) => checkoutCommit(dir, await git(dir, 'rev-parse', 'next'))],
  ['bringing a worktree back', (dir: string) => assertIgnoredFilesPreserved(dir, ['refs/heads/next'])],
  ['a hard reset', (dir: string) => reset(dir, 'next', 'hard')],
] as const) {
  test(`${verb} keeps an ignored file inside a submodule it moves`, async () => {
    const dir = await seedSubmoduleSettings()
    await git(dir, 'fetch', '-q')
    await git(dir, 'branch', '-q', 'next', 'origin/main')
    await put(dir, 'lib/.env', MINE)
    const before = await git(dir, 'rev-parse', 'HEAD')
    assert.match((await refusalOf(act(dir))).message, /lib\/\.env/)
    assert.equal(await read(dir, 'lib/.env'), MINE)
    assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)
  })
}

// ------------------------------------------- what only the disk can answer

/** `work` brings `path`; `main`, checked out, does not have it. */
const incoming = async (path: string, text = 'incoming\n'): Promise<string> => {
  const dir = await seed()
  await git(dir, 'config', 'core.precomposeunicode', 'false')
  await git(dir, 'checkout', '-qb', 'work')
  await put(dir, path, text)
  await commit(dir, 'their work', path)
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'commit', '--allow-empty', '-qm', 'our work')
  return dir
}
/** Whether this disk opens the one name by the other. */
const oneName = async (a: string, b: string): Promise<boolean> => {
  const dir = await tempDir()
  await writeFile(join(dir, a), '')
  return stat(join(dir, b)).then(() => true, () => false)
}

for (const [what, theirs, mine] of [
  ['a decomposed name', 'cafe\u0301.key', 'caf\u00e9.key'],
  ['capitals', 'Site.KEY', 'site.key'],
  ['a letter written as two', 'strasse.key', 'stra\u00dfe.key'],
] as const) {
  test(`a file is found on the disk by ${what}`, async t => {
    if (!await oneName(mine, theirs)) return t.skip('this disk keeps the two names apart')
    for (const act of [
      (dir: string) => reset(dir, 'work', 'hard'),
      (dir: string) => merge(dir, 'work'),
      (dir: string) => rebase(dir, 'work'),
      async (dir: string) => cherryPick(dir, await git(dir, 'rev-parse', 'work')),
    ]) {
      const dir = await incoming(theirs)
      await git(dir, 'config', 'core.ignorecase', 'false')
      await put(dir, mine, MINE)
      assert.match((await refusalOf(act(dir))).message, /^Files in app would be overwritten: /)
      assert.equal(await read(dir, mine), MINE)
    }
  })
}

test('a repository of the person’s inside the checkout keeps its files', async () => {
  for (const act of [(dir: string) => reset(dir, 'work', 'hard'), (dir: string) => merge(dir, 'work'), (dir: string) => rebase(dir, 'work')]) {
    const dir = await incoming('own/.env')
    await mkdir(join(dir, 'own'))
    await git(join(dir, 'own'), 'init', '-q')
    await put(dir, 'own/.env', MINE)
    assert.match((await refusalOf(act(dir))).message, /own\/\.env/)
    assert.equal(await read(dir, 'own/.env'), MINE)
  }
})

test('a link standing in for a folder is kept when a merge is aborted', async () => {
  const dir = await seed()
  await put(dir, 'site/x', 'shared\n')
  await put(dir, '.gitignore', '.env\nsite\n')
  await commit(dir, 'a folder', '.gitignore', 'site/x')
  await divergedOn(dir, async () => { await git(dir, 'rm', '-q', 'site/x') })
  const { stopped } = await merge(dir, 'work')
  await symlink(await tempDir(), join(dir, 'site'))
  assert.match((await refusalOf(mergeAbort(dir, stopped!))).message, /: site\./)
  assert.equal(await read(dir, 'site/x'), '(gone)')
})

test('an ignored folder on both sides in which Git writes nothing raises no question', async () => {
  for (const act of [(dir: string) => reset(dir, 'work', 'hard'), (dir: string) => merge(dir, 'work'), (dir: string) => rebase(dir, 'work')]) {
    const dir = await incoming('site.key', 'theirs\n')
    await put(dir, 'local/out.js', MINE)
    await act(dir)
    assert.equal(await read(dir, 'site.key'), 'theirs\n')
    assert.equal(await read(dir, 'local/out.js'), MINE)
  }
})

test('a file with the very content Git would write is named like any other', async () => {
  for (const act of [
    (dir: string) => reset(dir, 'work', 'hard'), (dir: string) => merge(dir, 'work'), (dir: string) => rebase(dir, 'work'),
    (dir: string) => checkout(dir, 'work'), async (dir: string) => cherryPick(dir, await git(dir, 'rev-parse', 'work')),
  ]) {
    const dir = await incoming('site.key', MINE)
    await put(dir, 'site.key', MINE)
    assert.match((await refusalOf(act(dir))).message, /^Files in app would be overwritten: site\.key\./)
    assert.equal(await read(dir, 'site.key'), MINE)
  }
})

for (const [what, act] of [
  ['a rebase that undoes itself', async dir => { await rebase(dir, 'work') }],
  ['a merge that is aborted', async dir => { await mergeAbort(dir, (await merge(dir, 'work')).stopped!) }],
  ['a pull that is aborted', async dir => {
    await git(dir, 'config', 'branch.main.remote', '.')
    await git(dir, 'config', 'branch.main.merge', 'refs/heads/work')
    await pull(dir)
    await mergeAbort(dir, { mergeHead: await git(dir, 'rev-parse', 'work') })
  }],
  ['a hard reset and the one back', async dir => {
    const before = await git(dir, 'rev-parse', 'HEAD')
    await reset(dir, 'work', 'hard')
    await reset(dir, before, 'hard')
  }],
] satisfies [string, (dir: string) => Promise<void>][]) {
  test(`${what} does not take the person’s file of the same content along`, async () => {
    const dir = await seed()
    await divergedOn(dir, async () => { await put(dir, '.env', MINE); await git(dir, 'add', '-f', '.env') })
    await put(dir, '.env', MINE)
    await act(dir).catch(() => {})
    assert.equal(await read(dir, '.env'), MINE)
  })
}

test('edits Git was told not to look for are named before a hard reset or a stash drops them', async () => {
  const dir = await seed()
  await git(dir, 'update-index', '--assume-unchanged', 'conf')
  await put(dir, 'conf', MINE)
  await put(dir, 'a.txt', 'two\n')
  assert.match((await refusalOf(reset(dir, 'HEAD', 'hard'))).message, /: conf\./)
  assert.match((await refusalOf(stashSave(dir))).message, /: conf\./)
  assert.equal(await read(dir, 'conf'), MINE)
})

// ------------------------------------------------------- the yes to a reset

test('the yes to a hard reset names every file and holds for those files as they were', async () => {
  const dir = await seed()
  await rm(join(dir, 'conf'))
  const names = Array.from({ length: 8 }, (_, n) => `conf/${n}.key`)
  for (const name of names) await put(dir, name, MINE)

  const first = await refusalOf(reset(dir, 'HEAD', 'hard'))
  assert.match(first.message, /conf\/0\.key, .* and 3 more\.$/)
  assert.deepEqual(first.wireData!.files, names)

  await put(dir, 'conf/3.key', 'other settings\n')
  const changed = await refusalOf(reset(dir, 'HEAD', 'hard', first.wireData!.seen))
  await put(dir, 'conf/9.key', MINE)
  const added = await refusalOf(reset(dir, 'HEAD', 'hard', changed.wireData!.seen))
  assert.equal(await read(dir, 'conf/3.key'), 'other settings\n')
  assert.deepEqual(added.wireData!.files, [...names, 'conf/9.key'])

  await reset(dir, 'HEAD', 'hard', added.wireData!.seen)
  assert.equal(await read(dir, 'conf'), 'shared\n')
})

// ----------------------------------------------------------------- a rebase

test('a rebase stops for a file only a renamed folder leads to', async () => {
  const dir = await seed()
  for (const n of [1, 2, 3, 4]) await put(dir, `old/${n}`, `a file of some length, number ${n}\n`)
  await commit(dir, 'a folder', 'old')
  await git(dir, 'checkout', '-qb', 'work')
  await git(dir, 'mv', 'old', 'new')
  await git(dir, 'commit', '-qm', 'rename the folder')
  await git(dir, 'checkout', '-q', 'main')
  await put(dir, 'old/notes', 'committed\n')
  await commit(dir, 'notes', 'old/notes')
  await put(dir, '.git/info/exclude', 'new/\n')
  await put(dir, 'new/notes', MINE)
  assert.match((await refusalOf(rebase(dir, 'work'))).message, /: new\/notes\./)
  assert.equal(await read(dir, 'new/notes'), MINE)
})

test('a rebase stops for a renamed folder when its first commit is upstream already', async () => {
  const dir = await seed()
  await git(dir, 'config', 'merge.directoryRenames', 'true')
  await git(dir, 'branch', 'work')
  for (const name of ['1', '2', '3']) await put(dir, `old/${name}`, `${`file ${name}\n`.repeat(9)}`)
  const landed = await commit(dir, 'own files', 'old')
  await put(dir, 'old/notes', 'committed\n')
  await commit(dir, 'own notes', 'old/notes')
  await git(dir, 'checkout', '-q', 'work')
  await put(dir, 'b.txt', 'two\n')
  await commit(dir, 'upstream', 'b.txt')
  await git(dir, 'cherry-pick', landed)
  await git(dir, 'mv', 'old', 'new')
  await git(dir, 'commit', '-qm', 'rename')
  await git(dir, 'checkout', '-q', 'main')
  await put(dir, '.git/info/exclude', 'new/\n')
  await put(dir, 'new/notes', MINE)
  const said = await rebase(dir, 'work').then(() => 'went ahead', (error: Error) => error.message)
  assert.equal(await read(dir, 'new/notes'), MINE)
  assert.match(said, /overwritten: new\/notes\./)
})

test('a rebase names the renamed folder when a merge driver of the person’s decides where files go', async () => {
  const dir = await seed()
  await git(dir, 'config', 'merge.directoryRenames', 'true')
  await git(dir, 'config', 'merge.theirs.driver', 'cp %B %A')
  await put(dir, '.gitattributes', '*.gen merge=theirs\n')
  await put(dir, 'old/1.gen', Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join(''))
  await commit(dir, 'generated')
  await git(dir, 'branch', 'work')
  await put(dir, 'old/1.gen', 'made again\nall of it\n')
  await commit(dir, 'made again')
  await put(dir, 'old/notes', 'committed\n')
  await commit(dir, 'own notes', 'old/notes')
  await git(dir, 'checkout', '-q', 'work')
  await git(dir, 'mv', 'old', 'new')
  await put(dir, 'new/1.gen', (await read(dir, 'new/1.gen')).replace('line 3\n', 'line three\n'))
  await commit(dir, 'rename')
  await git(dir, 'checkout', '-q', 'main')
  await put(dir, '.git/info/exclude', 'new/\n')
  await put(dir, 'new/notes', MINE)
  const said = await rebase(dir, 'work').then(() => 'went ahead', (error: Error) => error.message)
  assert.equal(await read(dir, 'new/notes'), MINE)
  assert.match(said, /Git could not tell.*new\/.*Move/)
})

/** Lines of their own, `same` of them those of `numbered(100)`. */
const numbered = (count: number, same = count): string =>
  Array.from({ length: count }, (_, i) => i < same ? `line ${i}\n` : `other ${same} ${i}\n`).join('')

/**
 * `work` moves the one file of `from` elsewhere (`moved`), and `main` adds
 * `notes` to `from`. With `driver`, `main` first makes the file again, which
 * only a merge driver of the person's settles. Their own `notes` stands at `mine`.
 */
const movedFolder = async (how: { from: string; moved: Record<string, string>; mine: string; driver?: 'true' | 'conflict' }): Promise<{ dir: string; notes: string }> => {
  const dir = await seed()
  if (how.driver) {
    await git(dir, 'config', 'merge.directoryRenames', how.driver)
    await git(dir, 'config', 'merge.theirs.driver', 'cp %B %A')
    await put(dir, '.gitattributes', '*.gen merge=theirs\n')
  }
  await put(dir, `${how.from}/a.gen`, numbered(100))
  await commit(dir, 'generated')
  await git(dir, 'checkout', '-qb', 'work')
  await git(dir, 'rm', '-rq', how.from)
  for (const [path, text] of Object.entries(how.moved)) await put(dir, path, text)
  await commit(dir, 'moved')
  await git(dir, 'checkout', '-q', 'main')
  if (how.driver) {
    await put(dir, `${how.from}/a.gen`, 'made again\nall of it\n')
    await commit(dir, 'made again')
  }
  await put(dir, `${how.from}/notes`, 'committed\n')
  const notes = await commit(dir, 'own notes')
  await put(dir, '.git/info/exclude', `/${how.mine}\n`)
  return { dir, notes }
}

/** Runs `act` with a Git that answers as one from before 2.38 does: its merge-tree knows no --write-tree. */
const withOldGit = async (act: () => Promise<unknown>): Promise<void> => {
  const bin = await tempDir()
  const real = (await run('sh', ['-c', 'command -v git'])).stdout.trim()
  await writeFile(join(bin, 'git'), `#!/bin/sh
for a in "$@"; do case $a in
  --write-tree) echo "error: unknown option \\\`write-tree'" >&2; exit 129;;
  version) echo "git version 2.30.0"; exit 0;;
esac; done
exec '${real}' "$@"
`, { mode: 0o755 })
  const path = process.env['PATH']
  process.env['PATH'] = `${bin}:${path}`
  try { await act() } finally { process.env['PATH'] = path }
}

const near = numbered(100).replace('line 3\n', 'line three\n')
/** The folder went to `new` at about 72%, and a file of the old name elsewhere is about 55% alike. */
const PARTLY = { 'new/z.gen': numbered(100, 80), 'other/a.gen': numbered(100, 66) }

for (const [from, to, driver] of [['old', 'packages/old', 'true'], ['old', 'packages/app/old', 'conflict'], ['web', 'packages/web', 'conflict']] as const) {
  test(`a rebase past a driver’s conflict names the folder when ${from} moved to ${to}, directoryRenames=${driver}`, async () => {
    const { dir } = await movedFolder({ from, moved: { [`${to}/a.gen`]: near }, mine: `${to}/notes`, driver })
    await put(dir, `${to}/notes`, MINE)
    const said = await rebase(dir, 'work').then(() => 'went ahead', (error: Error) => error.message)
    assert.equal(await read(dir, `${to}/notes`), MINE)
    assert.match(said, /Git could not tell.*packages\/.*Move/)
  })
}

for (const driver of ['true', 'conflict'] as const) {
  test(`a rebase past a driver’s conflict names a renamed folder that is only partly alike, directoryRenames=${driver}`, async () => {
    const { dir } = await movedFolder({ from: 'old', moved: PARTLY, mine: 'new/notes', driver })
    await put(dir, 'new/notes', MINE)
    const said = await rebase(dir, 'work').then(() => 'went ahead', (error: Error) => error.message)
    assert.equal(await read(dir, 'new/notes'), MINE)
    assert.match(said, /Git could not tell.*new\/.*Move/)
  })
}

for (const [what, moved, mine] of [
  ['a folder moved into another', { 'packages/old/a.gen': near }, 'packages/old/notes'],
  ['a renamed folder that is only partly alike', PARTLY, 'new/notes'],
] as const) {
  for (const verb of ['merge', 'rebase', 'cherry-pick'] as const) {
    test(`${verb} with a Git too old to preview names ${what}`, async () => {
      const { dir, notes } = await movedFolder({ from: 'old', moved, mine })
      if (verb === 'cherry-pick') await git(dir, 'checkout', '-q', 'work')
      await put(dir, mine, MINE)
      await withOldGit(async () => {
        const acting = verb === 'merge' ? merge(dir, 'work') : verb === 'rebase' ? rebase(dir, 'work') : cherryPick(dir, notes)
        const said = await acting.then(() => 'went ahead', (error: Error) => error.message)
        assert.equal(await read(dir, mine), MINE)
        assert.match(said, /Git could not tell.*(?:new|packages)\/.*Move/)
      })
    })
  }
}

/** Both sides change `app.txt`, `work` moves `web` as well, and `main` has one more commit. An ignored file stands in `mine`. */
const clashing = async (to: string, mine: string): Promise<string> => {
  const dir = await seed()
  await put(dir, 'app.txt', 'one\n')
  await put(dir, 'web/index.ts', numbered(60))
  await put(dir, 'packages/ui/a.ts', 'a\n')
  await commit(dir, 'start')
  await git(dir, 'checkout', '-qb', 'work')
  await put(dir, 'app.txt', 'theirs\n')
  await git(dir, 'mv', 'web', to)
  await commit(dir, 'theirs')
  await git(dir, 'checkout', '-q', 'main')
  await put(dir, 'app.txt', 'mine\n')
  await commit(dir, 'mine')
  await put(dir, 'b.txt', 'b\n')
  await commit(dir, 'more')
  await put(dir, '.git/info/exclude', 'node_modules\n')
  await put(dir, mine, MINE)
  return dir
}

for (const [what, to, mine] of [
  ['moved into another', 'packages/web', 'packages/ui/node_modules/x/index.js'],
  ['was renamed', 'site', 'site/node_modules/x/index.js'],
] as const) {
  test(`a rebase that clashes names the file that clashed, also when a folder ${what}`, async () => {
    const dir = await clashing(to, mine)
    const before = await git(dir, 'rev-parse', 'HEAD')
    const said = (await refusalOf(rebase(dir, 'work'))).message
    assert.match(said, /would not apply cleanly and was aborted; nothing changed\. The file that clashed: app\.txt\./)
    assert.equal(await read(dir, mine), MINE)
    assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)
  })
}

test('a rebase that clashes names the file under settings that settle no clash', async () => {
  const dir = await clashing('packages/web', 'packages/ui/node_modules/x/index.js')
  for (const [key, value] of [['merge.renormalize', 'false'], ['diff.algorithm', 'histogram'], ['pull.twohead', 'ort'], ['rebase.backend', 'merge'],
    ['rerere.enabled', 'true'], ['rerere.autoUpdate', 'true'], ['filter.same.clean', 'cat'], ['filter.same.smudge', 'cat']] as const) await git(dir, 'config', key, value)
  // Settled once by hand, so that Git remembers how.
  const before = await git(dir, 'rev-parse', 'HEAD')
  await git(dir, 'rebase', 'work').catch(() => {})
  await put(dir, 'app.txt', 'both\n')
  await git(dir, 'add', 'app.txt')
  await git(dir, '-c', 'core.editor=true', 'rebase', '--continue')
  await git(dir, 'reset', '-q', '--hard', before)
  assert.match((await refusalOf(rebase(dir, 'work'))).message, /would not apply cleanly and was aborted; nothing changed\./)
  assert.equal(await read(dir, 'packages/ui/node_modules/x/index.js'), MINE)
  assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)
})

test('a merge that clashes goes ahead with edits set aside, which wait for its end', async () => {
  const dir = await clashing('packages/web', 'packages/ui/node_modules/x/index.js')
  await git(dir, 'config', 'merge.autoStash', 'true')
  await put(dir, 'web/index.ts', numbered(60).replace('line 3\n', 'line three\n'))
  assert.deepEqual((await merge(dir, 'work')).conflicts, ['app.txt'])
  assert.equal(await read(dir, 'packages/ui/node_modules/x/index.js'), MINE)
  assert.notEqual(await git(dir, 'rev-parse', 'MERGE_AUTOSTASH'), '')
})

const spelled = (letters: string): string => [...letters].map(letter => `s${letter}\n`).join('')
const UNION = '*.gen merge=union\n'
const CLASH = [numbered(12), numbered(12).replace('line 3\n', 'line three\n'), numbered(12).replace('line 3\n', 'line drei\n')] as const
/** What may settle a clash in earnest: `a.gen` before, on `work` and on `main`, and what is set. The marks of the clash hide from the next step that its folder was renamed. */
const SETTLES: readonly [what: string, texts: readonly string[], set: (dir: string) => Promise<unknown>, theirs?: readonly [path: string, text: string]][] = [
  ['merge.renormalize', [numbered(12), numbered(12).replaceAll('\n', '\r\n'), CLASH[2]], async dir => {
    await put(dir, '.git/info/attributes', '* text=auto\n')
    await git(dir, 'config', 'merge.renormalize', 'true')
  }],
  ['diff.algorithm', ['102410232404312', '12024102324043112410232404312', '10241023240221002'].map(spelled),
    dir => git(dir, 'config', 'diff.algorithm', 'patience')],
  ['pull.twohead', CLASH, dir => git(dir, 'config', 'pull.twohead', 'ours')],
  ['rebase.backend', ['043433304200313221', '0434324200313322143433304200313221', '043434042002221'].map(spelled),
    dir => git(dir, 'config', 'rebase.backend', 'apply')],
  ['a .gitattributes the other side brings', CLASH, async () => {}, ['.gitattributes', UNION]],
  ['core.attributesFile in the checkout', CLASH, dir => git(dir, 'config', 'core.attributesFile', join(dir, 'shared')), ['shared', UNION]],
  ['info/attributes linked into the checkout', CLASH, async dir => {
    await rm(join(dir, '.git/info/attributes'), { force: true })
    await symlink('../../shared', join(dir, '.git/info/attributes'))
  }, ['shared', UNION]],
]
for (const [what, [first, theirs, mine], set, brings] of SETTLES) {
  test(`a rebase still names the renamed folder when a clash may be settled by ${what}`, async () => {
    const dir = await seed()
    await git(dir, 'config', 'merge.directoryRenames', 'true')
    await put(dir, 'old/a.gen', first!)
    await commit(dir, 'start')
    await git(dir, 'checkout', '-qb', 'work')
    await git(dir, 'mv', 'old', 'new')
    await put(dir, 'new/a.gen', theirs!)
    if (brings) await put(dir, ...brings)
    await commit(dir, 'theirs')
    await git(dir, 'checkout', '-q', 'main')
    await put(dir, 'old/a.gen', mine!)
    await commit(dir, 'mine')
    await put(dir, 'old/notes', 'committed\n')
    await commit(dir, 'own notes')
    await set(dir)
    await put(dir, '.git/info/exclude', '/new/notes\n')
    await put(dir, 'new/notes', MINE)
    const said = await rebase(dir, 'work').then(() => 'went ahead', (error: Error) => error.message)
    assert.equal(await read(dir, 'new/notes'), MINE)
    assert.match(said, /Git could not tell.*new\/.*Move/)
  })
}

for (const verb of ['merge', 'rebase', 'cherry-pick', 'revert', 'stash', 'pull'] as const) {
  test(`${verb} stops for a file named as Git would name one side of a file against a folder`, async () => {
    const dir = await seed()
    await put(dir, '.git/info/exclude', '*~*\n')
    await git(dir, 'branch', 'work')
    if (verb !== 'revert' && verb !== 'stash') await git(dir, 'checkout', '-q', 'work')
    await put(dir, 'thing/x', 'x\n')
    let theirs = await commit(dir, 'their thing', 'thing')
    if (verb === 'stash') {
      await git(dir, 'reset', '-q', '--soft', 'HEAD^')
      await git(dir, 'stash', 'push', '-q')
    } else if (verb === 'revert') {
      await git(dir, 'rm', '-rq', 'thing')
      await git(dir, 'commit', '-qm', 'drop it')
      theirs = await git(dir, 'rev-parse', 'HEAD')
    } else await git(dir, 'checkout', '-q', 'main')
    await put(dir, 'thing', 'ours\n')
    const ours = await commit(dir, 'our thing', 'thing')
    const named = ['thing~HEAD', `thing~${ours.slice(0, 7)} (our thing)`, 'thing~Updated upstream']
    for (const name of named) await put(dir, name, MINE)
    if (verb === 'pull') {
      await git(dir, 'config', 'branch.main.remote', '.')
      await git(dir, 'config', 'branch.main.merge', 'refs/heads/work')
    }
    const acting: Promise<unknown> = verb === 'merge' ? merge(dir, 'work') : verb === 'rebase' ? rebase(dir, 'work')
      : verb === 'cherry-pick' ? cherryPick(dir, theirs) : verb === 'revert' ? revertCommit(dir, theirs)
      : verb === 'stash' ? stashApply(dir, 'stash@{0}') : pull(dir)
    const said = await acting.then(() => 'went ahead', (error: Error) => error.message)
    for (const name of named) assert.equal(await read(dir, name), MINE, name)
    assert.match(said, /overwritten: thing~/)
  })
}

test('an editor’s own copies beside a changed file raise no question', async () => {
  const dir = await seed()
  await put(dir, '.git/info/exclude', '*~\n')
  await divergedOn(dir, async () => { await put(dir, 'conf', 'theirs\n') })
  await put(dir, 'conf~', MINE)
  await put(dir, 'a.txt~', MINE)
  assert.deepEqual((await merge(dir, 'work')).conflicts, ['a.txt'])
  assert.equal(await read(dir, 'conf~'), MINE)
})

test('a merge set to Git’s own way is no other strategy', async () => {
  for (const [key, value, stops] of [
    ['pull.twohead', 'ort', false], ['branch.main.mergeOptions', '-s ort', false], ['branch.main.mergeOptions', '--strategy=ort --no-ff', false],
    ['branch.main.mergeOptions', '-s resolve', true],
  ] as const) {
    // The branch is from before `.env` was dropped here: only against this side does it seem to bring one.
    const { dir, older } = await seedDropped()
    await git(dir, 'branch', 'work', await git(dir, 'commit-tree', `${older}^{tree}`, '-p', older, '-m', 'their work'))
    await git(dir, 'config', key, value)
    const said = await merge(dir, 'work').then(({ summary }) => summary, (error: Error) => error.message)
    assert.match(said, stops ? /overwritten: \.env/ : /^Merged work/, `${key} ${value}`)
    assert.equal(await read(dir, '.env'), MINE)
  }
})

/** A clone that leaves out contents, where both sides changed `a.txt`; `far` is what it is a clone of. */
const leftOut = async (): Promise<{ dir: string; far: string }> => {
  const far = await seed()
  await put(far, 'a.txt', Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join(''))
  await commit(far, 'lines')
  await git(far, 'config', 'uploadpack.allowFilter', 'true')
  await git(far, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  const dir = join(await tempDir(), 'app')
  await run('git', ['clone', '-q', '--filter=blob:none', `file://${far}`, dir])
  await put(far, 'a.txt', (await read(far, 'a.txt')).replace('line 3\n', 'theirs\n'))
  await commit(far, 'their line')
  await put(dir, 'a.txt', (await read(dir, 'a.txt')).replace('line 20\n', 'ours\n'))
  await commit(dir, 'our line')
  await git(dir, 'fetch', '-q')
  return { dir, far }
}

test('a rebase in a clone that leaves out contents fetches what it needs, as git rebase does', async () => {
  const { dir } = await leftOut()
  await rebase(dir, 'origin/main')
  assert.match(await read(dir, 'a.txt'), /theirs\n[\s\S]*ours\n/)
})

test('a rebase in a clone that leaves out contents says how to go on when they cannot be had', async () => {
  const { dir, far } = await leftOut()
  await rename(far, `${far}-away`)
  const { message } = await refusalOf(rebase(dir, 'origin/main'))
  assert.match(message, /leaves out some of its contents.*[Tt]ry again when.*No checkout files were changed\./)
})

test('a merge stops for a file its automatic stash would come back over', async () => {
  const dir = await seed()
  for (const n of [1, 2, 3, 4]) await put(dir, `old/${n}`, `a file of some length, number ${n}\n`)
  await commit(dir, 'a folder', 'old')
  await git(dir, 'checkout', '-qb', 'work')
  await git(dir, 'mv', 'old', 'new')
  await git(dir, 'commit', '-qm', 'rename the folder')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'config', 'merge.autoStash', 'true')
  await put(dir, 'old/notes', 'staged\n')
  await git(dir, 'add', 'old/notes')
  await put(dir, '.git/info/exclude', 'new/\n')
  await put(dir, 'new/notes', MINE)
  assert.match((await refusalOf(merge(dir, 'work'))).message, /: new\/notes\./)
  assert.equal(await read(dir, 'new/notes'), MINE)
  assert.equal(await git(dir, 'stash', 'list'), '')
})

test('a rebase that would make merges again is refused, for their files cannot be told', async () => {
  const dir = await incoming('b.txt')
  await git(dir, 'checkout', '-qb', 'side', 'HEAD~1')
  await put(dir, 'c.txt', 'c\n')
  await commit(dir, 'side', 'c.txt')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'merge', '-q', '--no-edit', 'side')
  await git(dir, 'config', 'rebase.rebaseMerges', 'true')
  const before = await git(dir, 'rev-parse', 'HEAD')
  assert.match((await refusalOf(rebase(dir, 'work'))).message, /merges/)
  assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)
})

test('a rebase that leaves something behind does not say that nothing changed', async () => {
  const dir = await seed()
  await divergedOn(dir, async () => {})
  // The person’s own hook writes when the rebase checks out, and what it wrote stays.
  await put(dir, '.git/hooks/post-checkout', '#!/bin/sh\necho hook >> hook.txt\n')
  await run('chmod', ['+x', join(dir, '.git/hooks/post-checkout')])
  const { message } = await refusalOf(rebase(dir, 'work'))
  assert.match(message, /would not apply cleanly/)
  assert.doesNotMatch(message, /nothing changed/)
})

test('a rebase that took an ignored file along does not say that nothing changed', async () => {
  const dir = await seed()
  await divergedOn(dir, async () => {})
  await put(dir, '.env', MINE)
  await put(dir, '.git/hooks/post-checkout', '#!/bin/sh\nrm -f .env\n')
  await run('chmod', ['+x', join(dir, '.git/hooks/post-checkout')])
  const { message } = await refusalOf(rebase(dir, 'work'))
  assert.match(message, /would not apply cleanly/)
  assert.doesNotMatch(message, /nothing changed/)
})

test('a rebase undone with ignored files left alone says that nothing changed', async () => {
  const dir = await seed()
  await divergedOn(dir, async () => { await put(dir, 'far/x', 'x\n'); await git(dir, 'add', 'far') })
  await put(dir, '.env', MINE)
  await put(dir, 'local/out.js', MINE)
  assert.match((await refusalOf(rebase(dir, 'work'))).message, /nothing changed/)
})

// ------------------------------------------- an automatic stash that stays

test('a Team merge that landed is a success, with where the edits are beside it', async () => {
  const dir = await seed()
  await git(dir, 'checkout', '-qb', 'work')
  await put(dir, 'a.txt', 'theirs\n')
  const picked = await commit(dir, 'their work')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'config', 'merge.autoStash', 'true')
  await put(dir, 'a.txt', MINE)
  const landed = await mergeVerified(dir, picked, 'main', async () => () => {})
  assert.equal(landed.commit, picked)
  assert.equal(landed.branch, 'main')
  assert.match(landed.note ?? '', /^Your own uncommitted changes conflicted on coming back\. They are kept in stash@\{0\}.*apply that stash/)
  assert.equal(await git(dir, 'show', 'stash@{0}:a.txt'), MINE.trim())
  await verifyMerge(dir, picked, 'main')
  assert.deepEqual(await mergeVerified(dir, picked, 'main', async () => () => {}), { branch: 'main', commit: picked })
  assert.equal(await git(dir, 'show', 'stash@{0}:a.txt'), MINE.trim(), 'the stash stays until the person drops it')
})

for (const [verb, setting] of [['merge', 'merge.autoStash'], ['rebase', 'rebase.autoStash'], ['pull', 'pull.autoStash']] as const) {
  test(`${verb} says where the edits are that it could not put back`, async () => {
    const origin = await seed()
    const dir = join(await tempDir(), 'app')
    await run('git', ['clone', '-q', origin, dir])
    await put(origin, 'a.txt', 'theirs\n')
    await commit(origin, 'second')
    await git(dir, 'fetch', '-q')
    await git(dir, 'config', setting, 'true')
    await put(dir, 'a.txt', 'mine\n')
    const said = verb === 'merge' ? await merge(dir, 'origin/main') : verb === 'rebase' ? await rebase(dir, 'origin/main') : await pull(dir)
    assert.match(said.summary, /Your own uncommitted changes conflicted on coming back\. They are kept in stash@\{0\}.*apply that stash/)
    if (verb !== 'rebase') assert.deepEqual((said as { conflicts: readonly string[] }).conflicts, ['a.txt'])
    assert.equal(await git(dir, 'show', 'stash@{0}:a.txt'), 'mine')
  })

  test(`${verb} with ${setting} stops for plain new files in a tracked file’s place`, async () => {
    const origin = await seed()
    const dir = join(await tempDir(), 'app')
    await run('git', ['clone', '-q', origin, dir])
    await put(origin, 'b.txt', 'two\n')
    await commit(origin, 'second')
    await git(dir, 'fetch', '-q')
    await git(dir, 'config', setting, 'true')
    await rm(join(dir, 'conf'))
    await put(dir, 'conf/notes.txt', MINE)
    const acting = verb === 'merge' ? merge(dir, 'origin/main') : verb === 'rebase' ? rebase(dir, 'origin/main') : pull(dir)
    assert.match((await refusalOf(acting)).message, /conf\/notes\.txt/)
    assert.equal(await read(dir, 'conf/notes.txt'), MINE)
  })
}

test('a stash keeps plain new files in a tracked file’s place, and stops for a repository there', async () => {
  const dir = await seed()
  await rm(join(dir, 'conf'))
  await put(dir, 'conf/notes.txt', MINE)
  await stashSave(dir)
  assert.equal(await git(dir, 'show', 'stash@{0}^3:conf/notes.txt'), MINE.trim())

  const other = await seed()
  await rm(join(other, 'conf'))
  await mkdir(join(other, 'conf'))
  await git(join(other, 'conf'), 'init', '-q')
  await put(other, 'conf/notes.txt', MINE)
  await commit(join(other, 'conf'), 'mine')
  assert.match((await refusalOf(stashSave(other))).message, /conf\/notes\.txt/)
  assert.equal(await read(other, 'conf/notes.txt'), MINE)
})

// ------------------------------------------------------- submodules, further

/** `app` where `lib`, a submodule on `main`, is `before` on the branch `older`. */
const submoduleAfter = async (before: (dir: string) => Promise<void>): Promise<string> => {
  const lib = await seed()
  const dir = await seed()
  await git(dir, 'checkout', '-qb', 'older')
  await before(dir)
  await commit(dir, 'without the submodule')
  await git(dir, 'checkout', '-q', 'main')
  await git(dir, 'submodule', '--quiet', 'add', lib, 'lib')
  await commit(dir, 'a submodule')
  return dir
}
for (const recurse of ['true', 'false']) {
  test(`a commit where the submodule was plain files keeps an ignored file inside it, submodule.recurse ${recurse}`, async () => {
    for (const before of [(dir: string) => put(dir, 'lib', 'a file\n'), (dir: string) => put(dir, 'lib/.env', 'committed\n')]) {
      for (const act of [
        (dir: string) => reset(dir, 'older', 'hard'),
        async (dir: string) => checkoutCommit(dir, await git(dir, 'rev-parse', 'older')),
      ]) {
        const dir = await submoduleAfter(before)
        await git(dir, 'config', 'submodule.recurse', recurse)
        await put(dir, 'lib/.env', MINE)
        assert.match((await refusalOf(act(dir))).message, /lib\/\.env/)
        assert.equal(await read(dir, 'lib/.env'), MINE)
      }
    }
  })
}

test('a folder that becomes a submodule again keeps an ignored file inside it', async () => {
  const dir = await submoduleAfter(dir => put(dir, 'lib/x', 'a file\n'))
  await git(dir, 'submodule', '--quiet', 'deinit', '-f', 'lib')
  await git(dir, 'checkout', '-q', 'older')
  await git(dir, 'config', 'submodule.recurse', 'true')
  await git(dir, 'config', 'submodule.lib.url', await seed())
  await put(dir, 'lib/.env', MINE)
  for (const act of [() => reset(dir, 'main', 'hard'), () => checkout(dir, 'main')]) {
    assert.match((await refusalOf(act())).message, /lib\/\.env/)
    assert.equal(await read(dir, 'lib/.env'), MINE)
  }
})

test('a file or a link named like the submodule is kept', async () => {
  for (const make of [(dir: string) => put(dir, 'lib', MINE), (dir: string) => symlink('/nowhere', join(dir, 'lib'))]) {
    const dir = await submoduleAfter(dir => put(dir, 'b.txt', 'b\n'))
    await git(dir, 'checkout', '-q', 'older')
    await rm(join(dir, 'lib'), { recursive: true, force: true })
    await make(dir)
    assert.match((await refusalOf(reset(dir, 'main', 'hard'))).message, /: lib\./)
  }
})

test('aborting a merge keeps an ignored file inside a submodule it moves back', async () => {
  const dir = await seedSubmoduleSettings()
  await git(dir, 'fetch', '-q')
  await git(join(dir, 'lib'), 'checkout', '-q', await git(dir, 'rev-parse', 'origin/main:lib'))
  await commit(dir, 'move the submodule here', 'lib')
  await git(dir, 'checkout', '-qb', 'work', 'HEAD~1')
  await put(dir, 'a.txt', 'theirs\n')
  await commit(dir, 'their work', 'a.txt')
  await git(dir, 'checkout', '-q', 'main')
  await put(dir, 'a.txt', 'ours\n')
  await commit(dir, 'our work', 'a.txt')
  const { stopped } = await merge(dir, 'work')
  await git(join(dir, 'lib'), 'checkout', '-q', 'HEAD~1')
  await put(dir, 'lib/.env', MINE)
  await git(dir, 'add', 'lib')
  assert.match((await refusalOf(mergeAbort(dir, stopped!))).message, /lib\/\.env/)
  assert.equal(await read(dir, 'lib/.env'), MINE)
})

test('switching to a branch two remotes have follows checkout.defaultRemote to its submodule', async () => {
  const dir = await seedSubmoduleSettings()
  await git(dir, 'fetch', '-q')
  await git(dir, 'remote', 'add', 'zz', await git(dir, 'remote', 'get-url', 'origin'))
  await git(dir, 'update-ref', 'refs/remotes/origin/next', 'HEAD')
  await git(dir, 'update-ref', 'refs/remotes/zz/next', 'origin/main')
  await git(dir, 'config', 'checkout.defaultRemote', 'zz')
  await put(dir, 'lib/.env', MINE)
  assert.match((await refusalOf(checkout(dir, 'next'))).message, /lib\/\.env/)
  assert.equal(await read(dir, 'lib/.env'), MINE)
})

test('pull brings a commit no branch of the submodule has, as git pull does', async () => {
  const dir = await seedSubmodule()
  const lib = await git(join(dir, 'lib'), 'remote', 'get-url', 'origin')
  // The commit the project needs is left on no branch.
  await git(lib, 'config', 'uploadpack.allowAnySHA1InWant', 'true')
  await git(lib, 'reset', '-q', '--hard', 'HEAD~1')
  await git(dir, 'config', 'fetch.recurseSubmodules', 'false')
  const said = await pull(dir)
  assert.equal(await libFollows(dir), true)
  assert.match(said.summary, /Updated: lib\./)
})

test('pull looks once more after a submodule was fetched', async () => {
  const dir = await seedSubmoduleSettings()
  await git(dir, 'config', 'fetch.recurseSubmodules', 'false')
  const upload = join(await tempDir(), 'upload')
  await writeFile(upload, `#!/bin/sh\nprintf 'local settings\\n' > '${join(dir, 'lib/.env')}'\nexec git-upload-pack "$@"\n`, { mode: 0o755 })
  await git(join(dir, 'lib'), 'config', 'remote.origin.uploadpack', upload)
  const before = await git(dir, 'rev-parse', 'HEAD')
  assert.match((await refusalOf(pull(dir))).message, /lib\/\.env/)
  assert.equal(await read(dir, 'lib/.env'), MINE)
  assert.equal(await git(dir, 'rev-parse', 'HEAD'), before)
})

/** `app` holds the submodules `one` and `two`; upstream has since moved those in `moving`. */
const twoSubmodules = async (...moving: string[]): Promise<string> => {
  const lib = await seed()
  const upstream = await seed()
  for (const name of ['one', 'two']) await git(upstream, 'submodule', '--quiet', 'add', lib, name)
  await commit(upstream, 'two submodules')
  const dir = join(await tempDir(), 'app')
  await run('git', ['clone', '-q', '--recurse-submodules', upstream, dir])
  await git(dir, 'config', 'submodule.recurse', 'true')
  await put(lib, 'a.txt', 'moved\n')
  const at = await commit(lib, 'their work')
  for (const name of moving) {
    await git(join(upstream, name), 'fetch', '-q')
    await git(join(upstream, name), 'checkout', '-q', at)
  }
  await commit(upstream, 'move them')
  return dir
}

test('pull says which submodule moved and which did not', async () => {
  const dir = await twoSubmodules('one', 'two')
  await put(dir, 'two/a.txt', 'my edit\n')
  const { message } = await refusalOf(pull(dir))
  assert.match(message, /The pull is merged.*Updated: one\. Not updated: two\./)
  assert.equal(await read(dir, 'two/a.txt'), 'my edit\n')
})

test('pull asks no other submodule for anything when fetch.recurseSubmodules is false', async () => {
  const dir = await twoSubmodules('one')
  await git(dir, 'config', 'fetch.recurseSubmodules', 'false')
  const mark = join(await tempDir(), 'started')
  await git(join(dir, 'two'), 'config', 'remote.origin.uploadpack', `touch '${mark}'; git-upload-pack`)
  await pull(dir)
  assert.equal(await git(join(dir, 'one'), 'rev-parse', 'HEAD'), await git(dir, 'rev-parse', 'HEAD:one'))
  await assert.rejects(stat(mark), { code: 'ENOENT' })
})

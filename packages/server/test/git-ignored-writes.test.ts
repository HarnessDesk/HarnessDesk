import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'

import { checkoutCommit, commitAll, discardFiles, merge, mergeAbort, mergeVerified, pull, rebase, reset, stashApply, stashSave } from '../src/git-actions.js'
import { assertIgnoredFilesPreserved } from '../src/git-ignored.js'
import { checkout } from '../src/git-ops.js'

/**
 * Every action that lets Git write in a person's checkout, met by an ignored
 * file standing where it writes. Git counts such a file as nobody's: it is in
 * no commit and in no status, so once replaced it is gone. Real repositories,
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

type Refusal = Error & { wireCode?: string; wireData?: { seen: string } }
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
  assert.equal(refusal.message, 'Ignored files in app would be overwritten: .env.')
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

  assert.equal((await refusalOf(mergeAbort(dir, stopped!))).message, 'Ignored files in app would be overwritten: .env. Move them before trying again.')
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
    assert.match(refusal.message, /Ignored files in app would be overwritten: \.env\./)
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
  assert.match((await refusalOf(pull(dir))).message, /Ignored files in app would be overwritten: lib\/\.env\./)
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

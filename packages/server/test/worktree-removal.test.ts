import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawnSync } from 'node:child_process'
import fs, { appendFileSync, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync, writeSync, type Stats } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { delimiter, dirname, join } from 'node:path'
import { mock, test } from 'node:test'

import { bringHome, clearHalfRestored, list, remove, restore, Worktrees } from '../src/worktree.js'
import { finishRemovals, putBackAside, removalsSettled, setAsideOf, whileLooking, WorktreeAsideError } from '../src/worktree-removal.js'
import { worktreeContents } from '../src/worktree-contents.js'
import { inventory } from '../src/git-worktree.js'
import { mountedIn } from '../src/worktree-mounts.js'
import { until } from './fixtures/tidy-desk.js'
import { tempDir } from './scratch.js'

/*
 * Removing a worktree against real git: whatever ends it, and wherever, a
 * folder is whole or gone, and never half of one.
 */
const real = process.platform === 'darwin' ? execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  : execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
process.env['PATH'] = `${dirname(real)}${delimiter}${process.env['PATH'] ?? ''}`
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' })
const git = (cwd: string, ...args: string[]): string => execFileSync(real, ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const FILES = 400

const fixture = async (t: { after(fn: () => Promise<void>): void }) => {
  const base = realpathSync(tempDir('hd-removal-')), repo = join(base, 'repo'), state = join(base, 'state')
  mkdirSync(join(repo, 'src'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  for (let at = 0; at < FILES; at++) writeFileSync(join(repo, 'src', `${at}.txt`), `${at}\n`)
  writeFileSync(join(repo, '.gitignore'), '.env\nnode_modules\n'); writeFileSync(join(repo, 'package.json'), '{}')
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'Start')
  const worktrees = new Worktrees(state), tree = await worktrees.create(repo, { name: 'Task' })
  t.after(() => removalsSettled())
  const home = dirname(tree.path)
  return { base, repo, state, worktrees, tree, home,
    names: () => readdirSync(home).sort(),
    listed: () => git(repo, 'worktree', 'list', '--porcelain').includes(tree.path),
    whole: (path = tree.path) => { assert.equal(readdirSync(join(path, 'src')).length, FILES); assert.equal(git(path, 'status', '--porcelain'), '') } }
}

/** A `git` that does something of its own at one command, given as the text of a script with `git()`, `args` and `target`. */
const shim = (base: string, when: string, text: string): string => {
  const folder = join(base, 'shim')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process'), fs = require('node:fs')
const args = process.argv.slice(2), at = args.indexOf('worktree'), target = args.at(-1)
const git = () => spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' }).status ?? 1
if (at >= 0 && args[at + 1] === ${JSON.stringify(when)}) { ${text} }
process.exit(git())
`, { mode: 0o755 })
  return `${folder}${delimiter}${process.env['PATH']}`
}
const withPath = async <T>(path: string, work: () => Promise<T>): Promise<T> => {
  const before = process.env['PATH']
  process.env['PATH'] = path
  try { return await work() } finally { process.env['PATH'] = before }
}
/** Removes the worktree in a process of its own, which may be killed on the way. */
const removeElsewhere = (tree: string, state: string, path = process.env['PATH']!, then = ''): NodeJS.Signals | null =>
  spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { existsSync, readdirSync } from 'node:fs'
    import { remove } from '${new URL('../src/worktree.js', import.meta.url).href}'
    await remove(${JSON.stringify(tree)}, { stateDir: ${JSON.stringify(state)} })
    ${then}`], { env: { ...process.env, PATH: path }, encoding: 'utf8' }).signal

test('a removal takes the folder and Git’s entry, keeps the branch, and leaves nothing beside it', async t => {
  const { repo, state, tree, names, listed } = await fixture(t)
  mkdirSync(join(tree.path, 'node_modules')); writeFileSync(join(tree.path, 'node_modules', 'a.js'), 'a')
  assert.deepEqual(await remove(tree.path, { stateDir: state }), { branch: tree.branch, packages: false })
  assert.equal(existsSync(tree.path), false)
  assert.equal(listed(), false)
  assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
  await removalsSettled()
  assert.deepEqual(names(), [])
})

test('a folder that takes longer than any limit goes, and nobody waits for it', { timeout: 60_000 }, async t => {
  const { base, state, tree, names } = await fixture(t)
  // Git asked to delete the files itself gets half way and hangs, as on a busy Mac.
  const slow = shim(base, 'remove', `if (fs.existsSync(target)) { for (let at = 0; at < 200; at++) fs.rmSync(target + '/src/' + at + '.txt'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000) }`)
  let let_go = (): void => {}
  const rmdir = fsPromises.rmdir, held = new Promise<void>(resolve => { let_go = resolve })
  t.mock.method(fsPromises, 'rmdir', async (path: string) => { if (path.startsWith(dirname(tree.path))) await held; return rmdir(path) })
  try {
    await withPath(slow, () => remove(tree.path, { stateDir: state }))
    assert.equal(existsSync(tree.path), false)
    assert.equal(names().length, 1, 'its files are still being deleted')
  } finally { let_go() }
  await removalsSettled()
  assert.deepEqual(names(), [])
})

/** Holds every look at `tree` at its first read, until it is let go. */
const holdLook = (t: { mock: typeof mock }, tree: string) => {
  let letGo = (): void => {}, begun = (): void => {}
  const readFile = fsPromises.readFile, held = new Promise<void>(resolve => { letGo = resolve }), began = new Promise<void>(resolve => { begun = resolve })
  t.mock.method(fsPromises, 'readFile', async (...args: Parameters<typeof readFile>) => { if (args[0] === join(tree, '.git')) { begun(); await held } return readFile(...args) })
  return { letGo, began }
}
const under = (folder: string): number => readdirSync(folder, { recursive: true }).length

test('the files of what is gone wait while a worktree is looked at, also half-way through a folder', async t => {
  // The look of Archive and its batch, and the one of a single Discard and of Storage.
  for (const [name, lookInto] of [['a look', worktreeContents], ['an inventory', inventory]] as const) await t.test(name, async t => {
    const { repo, state, worktrees, tree, home, names } = await fixture(t), other = await worktrees.create(repo, { name: 'Other' }), looked = await worktrees.create(repo, { name: 'Looked at' })
    const look = holdLook(t, looked.path), unlink = fsPromises.unlink
    // The look begins when the first file of the first folder goes.
    let looking: Promise<unknown> | undefined
    t.mock.method(fsPromises, 'unlink', async (path: string) => { await unlink(path); if (path.includes('.hd-removing-')) { looking ??= lookInto(looked.path); await look.began } })
    await remove(tree.path, { stateDir: state }); await remove(other.path, { stateDir: state })
    await until('the look', () => !!looking)
    await new Promise(resolve => setTimeout(resolve, 100))
    const waiting = names().filter(name => name.startsWith('.hd-removing-')), left = waiting.map(name => under(join(home, name)))
    assert.equal(waiting.length, 2)
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.deepEqual(waiting.map(name => under(join(home, name))), left, 'nothing goes meanwhile')
    assert.ok(left.every(count => count > FILES / 2), String(left))
    look.letGo()
    await looking
    await removalsSettled()
    assert.deepEqual(names(), ['looked-at'])
  })
})

/** A folder whose removal is through, as a removal and the next start find it. */
const gone = (state: string): string => {
  const aside = join(state, 'worktrees', 'repo-1', '.hd-removing-0123456789abcdef-task')
  for (const [folder, ...files] of [['node_modules/first', 'index.js'], ['node_modules/shared/deep', 'index.js', 'x.js'], ['node_modules/shared', 'index.js', 'x.js'], ['dist/assets', 'index.js', 'x.js'], ['dist', 'index.js', 'x.js']] as const) {
    mkdirSync(join(aside, folder), { recursive: true })
    for (const file of files) writeFileSync(join(aside, folder, file), 'made')
  }
  return aside
}
/** The question for the system's list of mounts. */
const isMounts = (file: string, args: readonly string[]): boolean => file === '/sbin/mount' || file === 'cat' && args[0] === '/proc/self/mountinfo'
const STEPS = ['lstat', 'readdir', 'rename', 'rm', 'rmdir', 'stat', 'unlink'] as const

test('whatever folder a program replaces by a link, and whenever, nothing at the other end of it goes', async t => {
  // What the desk does not know works in there by the names it knows, as `npm link` does. Tried before every step of the deletion.
  const names = ['node_modules', 'shared', 'deep', 'dist', 'assets', 'first']
  let tried = 0
  for (let at = 0, reached = true; reached; at++) {
    const base = realpathSync(tempDir('hd-swap-')), state = join(base, 'state'), mine = join(base, 'mine')
    for (const folder of ['', ...names]) { mkdirSync(join(mine, folder), { recursive: true }); for (const file of ['index.js', 'x.js']) writeFileSync(join(mine, folder, file), 'mine') }
    const before = readdirSync(mine, { recursive: true }).sort(), aside = gone(state)
    const program = (folder: string): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith('was-')) continue
        const path = join(folder, entry.name)
        program(path)
        if (names.includes(entry.name)) { renameSync(path, join(folder, `was-${entry.name}`)); symlinkSync(mine, path) }
      }
    }
    let step = 0
    reached = false
    const mocks = STEPS.map(name => {
      const real = fsPromises[name] as (...args: unknown[]) => Promise<unknown>
      return t.mock.method(fsPromises, name, async (...args: unknown[]) => {
        if (String(args[0]).startsWith(aside) && step++ === at) { reached = true; program(aside) }
        return real(...args)
      })
    })
    try { await finishRemovals(state); await removalsSettled() } finally { for (const one of mocks) one.mock.restore() }
    assert.deepEqual(readdirSync(mine, { recursive: true }).sort(), before, `replaced before step ${at}`)
    // What the program left there goes as well, now or at the next start.
    await finishRemovals(state); await removalsSettled()
    assert.equal(existsSync(aside), false, `replaced before step ${at}`)
    if (reached) tried++
  }
  assert.ok(tried > 20, String(tried))
})

test('not even one that knows the names we gave them, while the deletion stands still', async t => {
  for (let at = 0, reached = true; reached; at++) {
    const base = realpathSync(tempDir('hd-swap-')), state = join(base, 'state'), mine = join(base, 'mine'), aside = gone(state)
    for (const folder of ['', 'shared', 'deep', 'assets']) { mkdirSync(join(mine, folder), { recursive: true }); for (const file of ['index.js', 'x.js']) writeFileSync(join(mine, folder, file), 'mine') }
    const before = readdirSync(mine, { recursive: true }).sort()
    const program = (folder: string): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const path = join(folder, entry.name)
        program(path)
        renameSync(path, join(folder, `was-${entry.name}`)); symlinkSync(mine, path)
      }
    }
    let step = 0, looking: Promise<void> | undefined
    const mocks = STEPS.map(name => {
      const real = fsPromises[name] as (...args: unknown[]) => Promise<unknown>
      return t.mock.method(fsPromises, name, async (...args: unknown[]) => {
        const found = await real(...args)
        // What was asked for before the look has its answer by then.
        if (String(args[0]).startsWith(aside) && step++ === at) looking = whileLooking(async () => { await new Promise(resolve => setTimeout(resolve, 10)); try { program(aside) } catch (error) { if (existsSync(aside)) throw error /* The last of it went meanwhile. */ } })
        return found
      })
    })
    try { await finishRemovals(state); await removalsSettled(); await looking } finally { for (const one of mocks) one.mock.restore() }
    reached = !!looking
    assert.deepEqual(readdirSync(mine, { recursive: true }).sort(), before, `replaced after step ${at}`)
    await finishRemovals(state); await removalsSettled()
    assert.equal(existsSync(aside), false, `replaced after step ${at}`)
  }
})

test('a folder of another disk is not gone into, and the rest goes; without it, all goes', async t => {
  for (const other of ['node_modules', 'node_modules/shared', 'dist/assets']) {
    const state = realpathSync(tempDir('hd-disk-')), aside = gone(state), { ino } = lstatSync(join(aside, other))
    const lstat = fs.lstatSync as (...args: unknown[]) => Stats, held = () => readdirSync(aside, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length
    const inside = readdirSync(join(aside, other), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length
    const mounted = t.mock.method(fs, 'lstatSync', (...args: unknown[]) => { const info = lstat(...args); if (info.ino === ino) info.dev++; return info })
    syncBuiltinESMExports()
    await finishRemovals(state); await removalsSettled()
    assert.equal(held(), inside, `${other}: its files, and no others`)
    mounted.mock.restore(); syncBuiltinESMExports()
    await finishRemovals(state); await removalsSettled()
    assert.equal(existsSync(aside), false)
  }
})

test('a worktree with another disk mounted in it is kept, says so, and nothing on the disk goes', { skip: process.platform !== 'darwin', timeout: 120_000 }, async t => {
  const { base, state, tree, worktrees, names, whole } = await fixture(t), image = join(base, 'disk.dmg'), run = (program: string, ...args: string[]) => execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  run('/usr/bin/hdiutil', 'create', '-size', '1m', '-fs', 'HFS+', '-volname', 'hd-test', image)
  for (const at of ['node_modules', 'node_modules/shared']) {
    const folder = join(tree.path, at)
    mkdirSync(folder, { recursive: true })
    const device = /\/dev\/disk\d+/.exec(run('/usr/bin/hdiutil', 'attach', '-nobrowse', '-mountpoint', folder, image))![0]
    try {
      writeFileSync(join(folder, 'notes.md'), 'mine')
      const reason = `another disk is mounted in it, at ${at}`, look = await worktreeContents(tree.path)
      assert.deepEqual([look.holds, look.reason, look.otherDisk], ['unknown', reason, true])
      // Also when the person said that everything in it may go.
      for (const options of [{ onlyOutput: true }, { force: true }]) await assert.rejects(remove(tree.path, { stateDir: state, ...options }), { message: `The worktree was kept, because ${reason}.` })
      await assert.rejects(worktrees.remove(tree.path, { force: true }), { message: `The worktree was kept, because ${reason}.` })
      await removalsSettled()
      assert.deepEqual(names(), ['task'])
      assert.equal(readFileSync(join(folder, 'notes.md'), 'utf8'), 'mine')
    } finally {
      // It comes off only where it was mounted, so a folder that did move goes back first.
      const moved = names().find(name => name.startsWith('.hd-'))
      if (moved && !existsSync(tree.path)) renameSync(join(dirname(tree.path), moved), tree.path)
      run('/usr/bin/hdiutil', 'detach', device, '-force')
    }
  }
  whole()
  await remove(tree.path, { stateDir: state, onlyOutput: true })
  await removalsSettled()
  assert.deepEqual(names(), [])
})

test('the list of mounts is read as each system writes it', async () => {
  const mac = ['/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled)', '/dev/disk9s1 on /work/a tree/node_modules/my disk (1) (hfs, local, nobrowse)', '//guest@server/on /work on /work/a tree-2/x (smbfs)', ''].join('\n')
  const linux = ['22 1 8:1 / / rw - ext4 /dev/sda1 rw', '40 22 8:1 /home/x /work/a\\040tree/node_modules/my\\040disk rw shared:5 - ext4 /dev/sda1 rw', '41 22 8:2 / /work/a\\040tree-2/x rw - ext4 /dev/sdb1 rw', ''].join('\n')
  assert.deepEqual(await mountedIn('/work/a tree', 'darwin', async () => mac), ['node_modules/my disk (1)'])
  assert.deepEqual(await mountedIn('/work/a tree', 'linux', async () => linux), ['node_modules/my disk'])
  assert.deepEqual(await mountedIn('/work/another', 'linux', async () => linux), [])
  await assert.rejects(mountedIn('/work/a tree', 'linux', async () => { throw new Error('no answer') }))
})

test('an empty list of mounts is no answer, and keeps the worktree', async t => {
  for (const platform of ['darwin', 'linux'] as const) for (const nothing of ['', '\n', ' \n\n']) {
    await assert.rejects(mountedIn('/work/a tree', platform, async () => nothing), `${platform} ${JSON.stringify(nothing)}`)
  }
  if (process.platform !== 'darwin' && process.platform !== 'linux') return
  const { state, tree, names, whole } = await fixture(t), real = childProcess.execFile
  // The program that lists them ends well and says nothing.
  const silent = t.mock.method(childProcess, 'execFile', ((file: string, args: readonly string[], ...rest: unknown[]) =>
    (real as (...all: unknown[]) => unknown)(...isMounts(file, args) ? ['/bin/sh', ['-c', ':']] : [file, args], ...rest)) as never)
  syncBuiltinESMExports()
  try {
    assert.equal((await worktreeContents(tree.path)).holds, 'unknown')
    for (const options of [{ onlyOutput: true }, { force: true }]) await assert.rejects(remove(tree.path, { stateDir: state, ...options }))
  } finally { silent.mock.restore(); syncBuiltinESMExports() }
  assert.deepEqual(names(), ['task'])
  whole()
})

test('a link in a folder that goes is taken away, and what it leads to stays', async t => {
  const { base, state, tree, names } = await fixture(t), mine = join(base, 'mine')
  mkdirSync(mine); writeFileSync(join(mine, 'notes.md'), 'mine')
  mkdirSync(join(tree.path, 'node_modules')); symlinkSync(mine, join(tree.path, 'node_modules', 'linked')); symlinkSync(join(mine, 'notes.md'), join(tree.path, 'node_modules', 'one'))
  await remove(tree.path, { stateDir: state })
  await removalsSettled()
  assert.deepEqual(names(), [])
  assert.equal(readFileSync(join(mine, 'notes.md'), 'utf8'), 'mine')
})

test('what waited to be deleted when the app was quit goes after the next start, which does not wait for it', async t => {
  const { repo, state, worktrees, tree, home, names } = await fixture(t), trees = [tree, await worktrees.create(repo, { name: 'Second' }), await worktrees.create(repo, { name: 'Third' })]
  const looked = await worktrees.create(repo, { name: 'Looked at' })
  // Quit with the first folder half gone and two in the line.
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import fs from 'node:fs/promises'
    import { remove } from '${new URL('../src/worktree.js', import.meta.url).href}'
    const unlink = fs.unlink
    let gone = 0
    fs.unlink = async path => { if (gone >= 20) await new Promise(() => {}); await unlink(path); gone++ }
    const alive = setInterval(() => {}, 1000), end = Date.now() + 20_000
    for (const path of ${JSON.stringify(trees.map(({ path }) => path))}) await remove(path, { stateDir: ${JSON.stringify(state)} })
    while (gone < 20 && Date.now() < end) await new Promise(resolve => setImmediate(resolve))
    process.kill(process.pid, 'SIGKILL')`], { env: process.env, encoding: 'utf8' }).signal, 'SIGKILL')
  const left = names().filter(name => name.startsWith('.hd-removing-'))
  assert.equal(left.length, 3)
  const files = left.map(name => under(join(home, name))).sort((a, b) => a - b)
  assert.ok(files[0]! < files[1]! && files[1] === files[2], `one half gone, two whole: ${files}`)
  const look = holdLook(t, looked.path), looking = worktreeContents(looked.path)
  await look.began
  assert.deepEqual([...(await finishRemovals(state)).removed].sort(), trees.map(({ path }) => path).sort())
  assert.equal(names().length, 4, 'the start is through and the files are still there')
  look.letGo(); await looking
  await removalsSettled()
  assert.deepEqual(names(), ['looked-at'])
})

test('killed after the folder was set aside, before Git’s part: it is put back whole at the next start', async t => {
  const { base, state, tree, names, whole, listed } = await fixture(t)
  writeFileSync(join(tree.path, '.env'), 'kept')
  const killed = removeElsewhere(tree.path, state, shim(base, 'remove', `process.kill(process.ppid, 'SIGKILL'); process.exit(1)`))
  assert.equal(killed, 'SIGKILL')
  assert.equal(existsSync(tree.path), false)
  assert.deepEqual(await finishRemovals(state), { removed: [], restored: [tree.path] })
  assert.deepEqual(names(), ['task'])
  whole(); assert.equal(listed(), true)
  assert.equal(readFileSync(join(tree.path, '.env'), 'utf8'), 'kept')
  assert.deepEqual(await finishRemovals(state), { removed: [], restored: [] })
})

test('killed after Git’s part, or in the middle of the deletion: the rest goes at the next start', async t => {
  for (const when of ['after Git’s part', 'in the middle of the deletion'] as const) await t.test(when, async t => {
    const { base, repo, state, tree, names, listed } = await fixture(t)
    const killed = when === 'after Git’s part'
      ? removeElsewhere(tree.path, state, shim(base, 'remove', `git(); process.kill(process.ppid, 'SIGKILL'); process.exit(0)`))
      : removeElsewhere(tree.path, state, undefined, `
        const home = ${JSON.stringify(dirname(tree.path))}, files = () => { try { return readdirSync(home + '/' + readdirSync(home)[0] + '/src').length } catch { return 0 } }
        while (files() > ${FILES - 20}) await new Promise(resolve => setImmediate(resolve))
        process.kill(process.pid, 'SIGKILL')`)
    assert.equal(killed, 'SIGKILL')
    assert.equal(names().length, 1)
    assert.equal(existsSync(tree.path), false)
    assert.equal(listed(), false)
    assert.deepEqual(await finishRemovals(state), { removed: [tree.path], restored: [] })
    await removalsSettled()
    assert.deepEqual(names(), [])
    assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
  })
})

test('a deletion the last start could not end is tried again at the next', async t => {
  const { state, tree, names } = await fixture(t)
  const rmdir = fsPromises.rmdir
  const mocked = t.mock.method(fsPromises, 'rmdir', async (path: string) => {
    if (path.startsWith(dirname(tree.path))) throw Object.assign(new Error('EBUSY: in use'), { code: 'EBUSY' })
    return rmdir(path)
  })
  await remove(tree.path, { stateDir: state })
  await removalsSettled()
  assert.equal(names().length, 1)
  mocked.mock.restore()
  await finishRemovals(state)
  await removalsSettled()
  assert.deepEqual(names(), [])
})

test('when Git’s part fails the folder is put back, and it says so', async t => {
  const { base, state, tree, names, whole, listed } = await fixture(t)
  const failing = shim(base, 'remove', `console.error('fatal: the entry could not be written'); process.exit(128)`)
  await assert.rejects(withPath(failing, () => remove(tree.path, { stateDir: state })), /so it was put back\. fatal: the entry could not be written$/)
  assert.deepEqual(names(), ['task'])
  whole(); assert.equal(listed(), true)
  await remove(tree.path, { stateDir: state })
  assert.equal(existsSync(tree.path), false)
})

test('when the folder cannot be set aside nothing was touched, and it says so', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const { state, tree, home, whole, listed } = await fixture(t)
  await fsPromises.chmod(home, 0o500)
  try { await assert.rejects(remove(tree.path, { stateDir: state }), /could not be moved aside, so nothing was deleted/) }
  finally { await fsPromises.chmod(home, 0o700) }
  whole(); assert.equal(listed(), true)
})

test('a worktree Git has locked is refused before anything moves', async t => {
  const { repo, state, tree, whole } = await fixture(t)
  git(repo, 'worktree', 'lock', tree.path)
  await assert.rejects(remove(tree.path, { stateDir: state }), /locked/)
  whole()
})

test('only our own names, directly in our own folder and never a link, are finished at start', async t => {
  const { base, state, home, tree } = await fixture(t)
  const name = '.hd-removing-0123456789abcdef-task', outside = join(base, 'outside')
  mkdirSync(outside); writeFileSync(join(outside, 'kept.txt'), 'kept')
  for (const own of ['.hd-removing-notes', 'hd-removing-0123456789abcdef-task', '.hd-removing-0123456789abcdef', '.hd-removing-FEDCBA9876543210-task']) {
    mkdirSync(join(home, own)); writeFileSync(join(home, own, 'kept.txt'), 'kept')
  }
  mkdirSync(join(tree.path, name)); writeFileSync(join(tree.path, name, 'kept.txt'), 'kept')
  mkdirSync(join(state, 'worktrees', name)); writeFileSync(join(state, 'worktrees', name, 'kept.txt'), 'kept')
  symlinkSync(outside, join(home, name), 'junction')
  symlinkSync(outside, join(state, 'worktrees', 'linked-home'), 'junction')
  mkdirSync(join(outside, name)); writeFileSync(join(outside, name, 'kept.txt'), 'kept')
  const before = readdirSync(home).sort()
  assert.deepEqual(await finishRemovals(state), { removed: [], restored: [] })
  await removalsSettled()
  assert.deepEqual(readdirSync(home).sort(), before)
  for (const path of [join(outside, 'kept.txt'), join(outside, name, 'kept.txt'), join(tree.path, name, 'kept.txt'), join(state, 'worktrees', name, 'kept.txt'), join(home, '.hd-removing-notes', 'kept.txt')]) assert.equal(readFileSync(path, 'utf8'), 'kept')
})

test('a folder set aside stays while its project is away, or while something else stands at its old path', async t => {
  const { base, repo, state, tree, names } = await fixture(t)
  removeElsewhere(tree.path, state, shim(base, 'remove', `process.kill(process.ppid, 'SIGKILL'); process.exit(1)`))
  const [aside] = names()
  renameSync(repo, `${repo}-away`)
  assert.deepEqual(await finishRemovals(state), { removed: [], restored: [] })
  renameSync(`${repo}-away`, repo)
  mkdirSync(tree.path); writeFileSync(join(tree.path, 'mine.txt'), 'mine')
  assert.deepEqual(await finishRemovals(state), { removed: [], restored: [] })
  assert.deepEqual(names(), [aside, 'task'])
})

test('a folder set aside whose new name Git has written down is not lost', async t => {
  const { base, repo, state, tree, names, whole } = await fixture(t)
  removeElsewhere(tree.path, state, shim(base, 'remove', `process.kill(process.ppid, 'SIGKILL'); process.exit(1)`))
  // Some versions of Git do this by themselves, for an entry they have not looked at for a day.
  const file = join(repo, '.git', 'worktrees', 'task', 'gitdir')
  git(repo, 'worktree', 'repair', join(dirname(tree.path), names()[0]!))
  assert.match(readFileSync(file, 'utf8'), /hd-removing/)
  assert.deepEqual(await finishRemovals(state), { removed: [], restored: [tree.path] })
  whole()
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').includes(`worktree ${tree.path}\n`), true)
})

test('deleted files are always the person’s, also after a removal that was cut off before it began', async t => {
  const { repo, state, tree } = await fixture(t)
  const killed = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    fs.renameSync = () => process.kill(process.pid, 'SIGKILL')
    syncBuiltinESMExports()
    const { remove } = await import('${new URL('../src/worktree.js', import.meta.url).href}')
    await remove(${JSON.stringify(tree.path)}, { stateDir: ${JSON.stringify(state)}, onlyOutput: true })`])
  assert.equal(killed.signal, 'SIGKILL')
  await finishRemovals(state)
  unlinkSync(join(tree.path, 'src', '1.txt'))
  assert.deepEqual((await worktreeContents(tree.path)).changed, ['src/1.txt'])
  await assert.rejects(remove(tree.path, { stateDir: state, onlyOutput: true }), /it has changes that are not committed: src\/1\.txt/)
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').includes(tree.path), true)
})

const PERSON = 'an hour of work\n'
/** The ways a removal is asked for that must not take an edit saved after everything was looked at. */
const UNFORCED = { 'nobody is asked': { onlyOutput: true }, 'Remove, not forced': {} } as const

test('an edit saved between the look and the rename stays, and the folder with it', async t => {
  for (const [way, options] of Object.entries(UNFORCED)) await t.test(way, async t => {
    const { state, tree, names, listed } = await fixture(t), file = join(tree.path, 'src', '1.txt')
    let asked = 0
    await assert.rejects(remove(tree.path, { ...options, stateDir: state, assertUnused: () => { if (!asked++) writeFileSync(file, PERSON) } }),
      way === 'nobody is asked' ? /it has changes that are not committed: src\/1\.txt/ : (error: Error) => error.name === 'WorktreeDirtyError')
    assert.equal(readFileSync(file, 'utf8'), PERSON)
    assert.deepEqual(names(), ['task'])
    assert.equal(listed(), true)
  })
})

test('a program that still has a file open, and saves while it is looked at, keeps the folder', async t => {
  const { state, tree, names } = await fixture(t), file = join(tree.path, 'src', '1.txt')
  mkdirSync(join(tree.path, 'node_modules', 'a'), { recursive: true }); writeFileSync(join(tree.path, 'node_modules', 'a', 'index.js'), 'a')
  const open = openSync(file, 'r+')
  t.after(() => closeSync(open))
  // After the first look at the packages, so after Git has read the files once.
  const real = fsPromises.readdir as unknown as (...args: unknown[]) => Promise<unknown>
  t.mock.method(fsPromises, 'readdir', async (...args: unknown[]) => {
    if (/\.hd-checking-[^/]*\/node_modules$/.test(String(args[0]))) writeSync(open, PERSON, 0)
    return real(...args)
  })
  await assert.rejects(remove(tree.path, { stateDir: state, onlyOutput: true }), /src\/1\.txt/)
  assert.equal(readFileSync(file, 'utf8'), PERSON)
  assert.deepEqual(names(), ['task'])
})

test('a folder a program makes again while the old one is looked at is left alone', async t => {
  const { state, tree, names, listed } = await fixture(t)
  let asked = 0
  await remove(tree.path, { stateDir: state, onlyOutput: true, assertUnused: () => {
    if (asked++) { mkdirSync(tree.path); writeFileSync(join(tree.path, 'notes.md'), PERSON) }
  } })
  await removalsSettled()
  assert.equal(readFileSync(join(tree.path, 'notes.md'), 'utf8'), PERSON)
  assert.deepEqual(names(), ['task'])
  assert.equal(listed(), false)
})

test('a folder that cannot be put back is said to be where it is, and every start tries and says it again', async t => {
  const { repo, state, tree, names, whole } = await fixture(t), entry = join(repo, '.git', 'worktrees', 'task')
  mkdirSync(join(tree.path, 'node_modules'))
  const readdir = fsPromises.readdir as unknown as (...args: unknown[]) => Promise<unknown>
  let made = false
  t.mock.method(fsPromises, 'readdir', async (...args: unknown[]) => {
    if (!made && /\.hd-checking-[^/]*\/node_modules$/.test(String(args[0]))) {
      made = true
      writeFileSync(join(dirname(String(args[0])), 'node_modules', 'notes.txt'), 'mine')
      mkdirSync(join(tree.path, 'node_modules'), { recursive: true }) // A watcher makes the folder it knew again.
    }
    return readdir(...args)
  })
  const error = await remove(tree.path, { stateDir: state, onlyOutput: true, keepDetached: true }).then(() => assert.fail('removed'), (error: unknown) => error as WorktreeAsideError)
  const folder = join(dirname(tree.path), names().find(name => name.startsWith('.hd-checking-'))!)
  assert.ok(error instanceof WorktreeAsideError, String(error))
  assert.equal(error.folder, folder)
  assert.ok(error.message.includes('notes.txt') && error.message.includes(tree.path) && error.message.includes(folder), error.message)
  assert.equal(existsSync(join(entry, 'locked')), true, 'so that Git’s clean-up leaves its entry')
  assert.equal(await setAsideOf(tree.path), folder)
  for (let start = 0; start < 2; start++) {
    assert.deepEqual(await finishRemovals(state), { removed: [], restored: [] })
    assert.equal(existsSync(join(entry, 'locked')), true)
  }
  await assert.rejects(putBackAside(tree.path), (error: unknown) => error instanceof WorktreeAsideError && error.folder === folder)
  rmSync(tree.path, { recursive: true })
  await putBackAside(tree.path)
  assert.equal(await setAsideOf(tree.path), null)
  assert.equal(existsSync(join(entry, 'locked')), false)
  whole()
  assert.equal(readFileSync(join(tree.path, 'node_modules', 'notes.txt'), 'utf8'), 'mine')
})

test('Git’s settings cannot point the look at another folder', async t => {
  const { base, repo, state, tree } = await fixture(t), other = join(base, 'other')
  git(repo, 'worktree', 'add', '-q', '--detach', other, 'main')
  writeFileSync(join(tree.path, 'src', '1.txt'), PERSON); writeFileSync(join(tree.path, '.env'), 'KEY=value')
  git(repo, 'config', 'extensions.worktreeConfig', 'true')
  git(tree.path, 'config', '--worktree', 'core.worktree', other)
  assert.deepEqual((await worktreeContents(tree.path)).changed, ['src/1.txt'])
  for (const options of Object.values(UNFORCED)) await assert.rejects(remove(tree.path, { ...options, stateDir: state }))
  assert.equal(readFileSync(join(tree.path, 'src', '1.txt'), 'utf8'), PERSON)
  assert.equal(readFileSync(join(tree.path, '.env'), 'utf8'), 'KEY=value')
})

test('a folder Git may not open is not nothing: the worktree stays, now and at the next start', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  for (const [way, options] of Object.entries(UNFORCED)) await t.test(way, async t => {
    const { state, tree, names } = await fixture(t), closed = join(tree.path, 'private')
    mkdirSync(closed); writeFileSync(join(closed, 'mine.txt'), PERSON); chmodSync(closed, 0)
    t.after(() => { if (existsSync(closed)) chmodSync(closed, 0o755) })
    await assert.rejects(remove(tree.path, { ...options, stateDir: state }), /private/)
    assert.deepEqual(names(), ['task'])
    await finishRemovals(state); await removalsSettled()
    chmodSync(closed, 0o755)
    assert.equal(readFileSync(join(closed, 'mine.txt'), 'utf8'), PERSON)
  })
})

test('killed while the renamed folder is looked at: it is back at the next start, also when Git has dropped its entry', async t => {
  for (const lost of [false, true]) await t.test(lost ? 'its entry is gone' : 'pruned meanwhile, which leaves it', async t => {
    const { repo, state, tree, names, whole, listed } = await fixture(t)
    writeFileSync(join(tree.path, '.env'), 'KEY=value')
    const killed = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import { remove } from '${new URL('../src/worktree.js', import.meta.url).href}'
      await remove(${JSON.stringify(tree.path)}, { stateDir: ${JSON.stringify(state)}, force: true, verifyRemoval: async () => process.kill(process.pid, 'SIGKILL') })`])
    assert.equal(killed.signal, 'SIGKILL')
    assert.equal(existsSync(tree.path), false)
    git(repo, 'worktree', 'prune')
    if (lost) rmSync(join(repo, '.git', 'worktrees', 'task'), { recursive: true })
    assert.deepEqual(await finishRemovals(state), { removed: [], restored: lost ? [] : [tree.path] })
    await removalsSettled()
    assert.deepEqual(names(), ['task'])
    assert.equal(readFileSync(join(tree.path, '.env'), 'utf8'), 'KEY=value')
    assert.equal(readdirSync(join(tree.path, 'src')).length, FILES)
    if (lost) return
    whole(); assert.equal(listed(), true)
    await remove(tree.path, { stateDir: state, force: true })
    assert.equal(existsSync(tree.path), false, 'nothing keeps it locked')
  })
})

test('Git’s clean-up while the renamed folder is looked at does not cost it its entry', async t => {
  const { repo, state, tree, whole, listed } = await fixture(t)
  await assert.rejects(remove(tree.path, { stateDir: state, force: true, verifyRemoval: async () => { git(repo, 'worktree', 'prune'); throw new Error('Changed.') } }), /Changed\./)
  whole(); assert.equal(listed(), true)
  assert.doesNotMatch(git(repo, 'worktree', 'list', '--porcelain'), /locked/)
})

/** A put-back that a crash cut off some minutes ago: some files whole, one begun, no index, and Git's own word for it. */
const halfRestored = async (t: Parameters<typeof fixture>[0]) => {
  const made = await fixture(t), { repo, state, tree } = made
  const file = join(tree.path, 'src', '1.txt')
  writeFileSync(join(tree.path, 'long.txt'), 'line\n'.repeat(500)); git(tree.path, 'add', '-A'); git(tree.path, 'commit', '-qm', 'Long')
  await remove(tree.path, { stateDir: state }); await removalsSettled()
  await restore(repo, tree.path, tree.branch!, state)
  const entry = join(repo, '.git', 'worktrees', 'task'), locked = join(entry, 'locked')
  for (let at = 200; at < FILES; at++) unlinkSync(join(tree.path, 'src', `${at}.txt`))
  writeFileSync(join(tree.path, 'long.txt'), 'line\n'.repeat(200))
  unlinkSync(join(entry, 'index'))
  const age = () => { const past = new Date(Date.now() - 4 * 60_000); writeFileSync(locked, 'initializing'); utimesSync(locked, past, past) }
  age()
  return { ...made, file, entry, locked }
}

test('what a cut-off put-back left goes when it holds nothing else', async t => {
  const { repo, state, tree, names, listed } = await halfRestored(t)
  assert.equal(await clearHalfRestored(repo, tree.path), true)
  await removalsSettled()
  assert.deepEqual(names(), []); assert.equal(listed(), false)
  await restore(repo, tree.path, tree.branch!, state)
  assert.equal(git(tree.path, 'status', '--porcelain'), '')
})

test('what a cut-off put-back left stays once somebody worked in it', async t => {
  await t.test('repaired and worked in: it is used as it stands', async t => {
    const { repo, tree, file, locked } = await halfRestored(t)
    git(tree.path, 'reset', '-q', '--hard')
    writeFileSync(file, PERSON); writeFileSync(join(tree.path, '.env'), 'KEY=value')
    assert.equal(await clearHalfRestored(repo, tree.path), false)
    assert.equal(readFileSync(file, 'utf8'), PERSON)
    assert.equal(readFileSync(join(tree.path, '.env'), 'utf8'), 'KEY=value')
    assert.equal(existsSync(locked), false, 'it is a worktree like any other again')
  })
  const works: Record<string, (at: { path: string; file: string; entry: string }) => void> = {
    'an edited file': ({ file }) => writeFileSync(file, PERSON),
    'a new file': ({ path }) => writeFileSync(join(path, 'notes.md'), PERSON),
    'an ignored file': ({ path }) => writeFileSync(join(path, '.env'), PERSON),
    'packages': ({ path }) => { mkdirSync(join(path, 'node_modules')); writeFileSync(join(path, 'node_modules', 'a.js'), PERSON) },
    'a longer beginning than the commit has': ({ path }) => appendFileSync(join(path, 'long.txt'), PERSON),
    'a commit in progress': ({ entry }) => writeFileSync(join(entry, 'MERGE_HEAD'), PERSON),
    'a repository in a folder of the project': ({ path }) => { git(path, 'init', '-q', join(path, 'src')) },
  }
  for (const [what, work] of Object.entries(works)) await t.test(what, async t => {
    const { repo, tree, file, entry, names } = await halfRestored(t)
    work({ path: tree.path, file, entry })
    await assert.rejects(clearHalfRestored(repo, tree.path), /was put back only in part, and it stays as it is, because /)
    assert.deepEqual(names(), ['task'])
    assert.equal(readdirSync(join(tree.path, 'src')).filter(name => name.endsWith('.txt')).length, 200)
  })
})

test('a switch that fails leaves a folder a program made again, and says where the worktree’s own is', async t => {
  const { repo, state, tree, names } = await fixture(t), notes = join(tree.path, 'notes.md')
  writeFileSync(join(tree.path, '.env'), PERSON)
  writeFileSync(join(tree.path, 'src', '1.txt'), 'on the branch\n'); git(tree.path, 'commit', '-qam', 'Work')
  // Git cannot write the branch's file in the main checkout, where .git is a folder, and nobody can know that before.
  mkdirSync(join(repo, '.git', 'info'), { recursive: true }); writeFileSync(join(repo, '.git', 'info', 'attributes'), 'src/1.txt filter=picky\n')
  for (const [name, value] of [['clean', 'cat'], ['smudge', 'test -f .git && cat'], ['required', 'true']] as const) git(repo, 'config', `filter.picky.${name}`, value)
  let asked = 0
  const error = await bringHome(tree.path, { stateDir: state, assertUnused: () => {
    // The third time is the last before the switch: the folder is aside, and has been looked at.
    if (++asked === 3) { mkdirSync(tree.path); writeFileSync(notes, PERSON) }
  } }).then(() => assert.fail('brought home'), (error: unknown) => error as WorktreeAsideError)
  const folder = join(dirname(tree.path), names().find(name => name.startsWith('.hd-checking-'))!)
  assert.ok(error instanceof WorktreeAsideError, String(error))
  assert.equal(error.folder, folder)
  assert.match(error.message, /could not switch to .*picky.*All its files are in /)
  assert.equal(readFileSync(notes, 'utf8'), PERSON)
  assert.equal(readFileSync(join(folder, '.env'), 'utf8'), PERSON)
  for (let start = 0; start < 2; start++) assert.deepEqual(await finishRemovals(state), { removed: [], restored: [] })
  rmSync(tree.path, { recursive: true })
  await putBackAside(tree.path)
  assert.equal(readFileSync(join(tree.path, '.env'), 'utf8'), PERSON)
  assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
  assert.equal(git(tree.path, 'status', '--porcelain'), '')
})

/** Brings the worktree home in a process of its own, that is killed at the switch in the main checkout: before Git has begun it, in the middle, or after. */
const killedAtSwitch = (base: string, tree: string, state: string, when: 'before' | 'after'): NodeJS.Signals | null => {
  const folder = join(base, 'killer')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'git'), `#!${process.execPath}
const { spawnSync } = require('node:child_process')
const args = process.argv.slice(2), git = () => spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' }).status ?? 1
if (!args.includes('checkout')) process.exit(git())
${when === 'after' ? 'git()' : ''}
process.kill(process.ppid, 'SIGKILL')
`, { mode: 0o755 })
  return spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { bringHome } from '${new URL('../src/worktree.js', import.meta.url).href}'
    await bringHome(${JSON.stringify(tree)}, { stateDir: ${JSON.stringify(state)} })`], { env: { ...process.env, PATH: `${folder}${delimiter}${process.env['PATH']}` }, encoding: 'utf8' }).signal
}

for (const [when, on] of [['before', 'main'], ['after', 'the branch']] as const) {
  test(`killed ${when} the main checkout was switched: the worktree is back at the next start with every file, and no clean-up takes it before`, async t => {
    const { base, repo, state, worktrees, tree, names, whole } = await fixture(t)
    writeFileSync(join(tree.path, '.env'), PERSON); mkdirSync(join(tree.path, 'node_modules')); writeFileSync(join(tree.path, 'node_modules', 'local.db'), PERSON)
    assert.equal(killedAtSwitch(base, tree.path, state, when), 'SIGKILL')
    assert.equal(git(repo, 'branch', '--show-current'), when === 'after' ? tree.branch : 'main', on)
    assert.match(names().join(), /^\.hd-checking-/, 'the folder is aside, and not one that may be deleted')
    git(repo, 'worktree', 'prune', '--expire=now')
    assert.equal(await setAsideOf(tree.path), join(dirname(tree.path), names()[0]!))

    assert.deepEqual(await finishRemovals(state), { removed: [], restored: [tree.path] })
    await removalsSettled()

    assert.deepEqual(names(), ['task'])
    whole()
    assert.equal(readFileSync(join(tree.path, '.env'), 'utf8'), PERSON)
    assert.equal(readFileSync(join(tree.path, 'node_modules', 'local.db'), 'utf8'), PERSON)
    // Two checkouts cannot have one branch, and the main one has it by then.
    assert.equal(git(tree.path, 'branch', '--show-current'), when === 'after' ? '' : tree.branch)
    assert.equal(git(tree.path, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', tree.branch!))
    assert.doesNotMatch(git(repo, 'worktree', 'list', '--porcelain'), /locked|prunable/)
    if (when === 'before') assert.equal((await worktrees.bringHome(tree.path)).warning, undefined, 'and it can be tried again')
  })
}

for (const [again, by] of [['the next start', async (state: string) => { await finishRemovals(state); await removalsSettled() }], ['opening its chat', (_: string, path: string) => putBackAside(path)]] as const) {
  test(`a worktree put back while Git still held the main checkout gets its branch at ${again}`, async t => {
    const { base, repo, state, worktrees, tree, whole } = await fixture(t), lock = join(repo, '.git', 'index.lock')
    assert.equal(killedAtSwitch(base, tree.path, state, 'before'), 'SIGKILL')
    writeFileSync(lock, '')
    assert.deepEqual((await finishRemovals(state)).restored, [tree.path])
    await by(state, tree.path)
    assert.equal(git(tree.path, 'branch', '--show-current'), '', 'nobody knows yet who gets it')
    rmSync(lock)
    await by(state, tree.path)
    assert.equal(git(tree.path, 'branch', '--show-current'), tree.branch)
    whole()
    assert.equal((await worktrees.bringHome(tree.path)).warning, undefined, 'and it can be tried again')
  })
}

test('a worktree somebody switched meanwhile keeps the branch they chose', async t => {
  const { base, repo, state, tree } = await fixture(t), lock = join(repo, '.git', 'index.lock')
  assert.equal(killedAtSwitch(base, tree.path, state, 'before'), 'SIGKILL')
  writeFileSync(lock, '')
  await finishRemovals(state)
  git(tree.path, 'switch', '-q', '-c', 'theirs')
  rmSync(lock)
  await finishRemovals(state); await removalsSettled()
  assert.equal(git(tree.path, 'branch', '--show-current'), 'theirs')
  // And the old one is not taken back later either.
  git(tree.path, 'switch', '-q', '--detach')
  await finishRemovals(state); await removalsSettled()
  assert.equal(git(tree.path, 'branch', '--show-current'), '')
})

test('after a cut-off switch a branch that moved since is not put under the old files', async t => {
  const { base, repo, state, tree, whole } = await fixture(t)
  assert.equal(killedAtSwitch(base, tree.path, state, 'before'), 'SIGKILL')
  git(repo, 'update-ref', `refs/heads/${tree.branch}`, git(repo, 'commit-tree', '-p', 'HEAD', '-m', 'Moved', 'HEAD^{tree}'))
  assert.deepEqual((await finishRemovals(state)).restored, [tree.path])
  whole()
  assert.equal(git(tree.path, 'branch', '--show-current'), '')
})

test('bringing a worktree back takes longer than an ordinary read may, and a slow one is not cut off', async t => {
  const { base, repo, state, tree, whole } = await fixture(t)
  await remove(tree.path, { stateDir: state })
  await withPath(shim(base, 'add', `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600)`), () => restore(repo, tree.path, tree.branch!, state, 60_000))
  whole()
})

test('a restore that is cut off leaves nothing, says one sentence, and can be tried again', async t => {
  const { base, repo, state, tree, names, whole, listed } = await fixture(t)
  await remove(tree.path, { stateDir: state })
  await removalsSettled()
  // Half the files, the entry marked as unfinished, and the progress Git draws.
  const half = `
    const made = spawnSync(${JSON.stringify(real)}, args.map(arg => arg === 'add' ? 'add' : arg)).status
    for (let at = 0; at < 200; at++) fs.rmSync(target.startsWith('/') && fs.existsSync(target) ? target + '/src/' + at + '.txt' : args.at(-2) + '/src/' + at + '.txt', { force: true })
    for (let at = 1; at < 67; at++) process.stderr.write('Updating files: ' + at + '% (' + at * 4 + '/400)\\r')`
  for (const [ending, said] of [[`Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000)`, /^The worktree could not be put back: git took too long\.$/],
    [`process.stderr.write('\\nfatal: No space left on device\\n'); process.exit(128)`, /^The worktree could not be put back: fatal: No space left on device$/]] as const) {
    await assert.rejects(withPath(shim(base, 'add', `${half}; ${ending}`), () => restore(repo, tree.path, tree.branch!, state, 1_500)), { message: said })
    await removalsSettled()
    assert.deepEqual(names(), [])
    assert.equal(listed(), false)
  }
  await restore(repo, tree.path, tree.branch!, state)
  whole()
})

test('bringing a worktree home removes it the same way', async t => {
  const { base, repo, worktrees, tree, names } = await fixture(t)
  const slow = shim(base, 'remove', `if (fs.existsSync(target)) { console.error('fatal: asked to delete the files itself'); process.exit(1) }`)
  assert.equal((await withPath(slow, () => worktrees.bringHome(tree.path))).branch, tree.branch)
  assert.equal(git(repo, 'branch', '--show-current'), tree.branch)
  await removalsSettled()
  assert.deepEqual(names(), [])
  assert.equal((await list(repo, dirname(dirname(dirname(tree.path))))).length, 1)
})

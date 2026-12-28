import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import fsPromises from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'

import { list, putBack, remove, restore, Worktrees } from '../src/worktree.js'
import { finishRemovals, removalsSettled } from '../src/worktree-removal.js'
import { worktreeContents } from '../src/worktree-contents.js'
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
  const rm = fsPromises.rm, held = new Promise<void>(resolve => { let_go = resolve })
  t.mock.method(fsPromises, 'rm', async (path: string, options?: { recursive?: boolean }) => { if (options?.recursive && path.startsWith(dirname(tree.path))) await held; return rm(path, options) })
  try {
    await withPath(slow, () => remove(tree.path, { stateDir: state }))
    assert.equal(existsSync(tree.path), false)
    assert.equal(names().length, 1, 'its files are still being deleted')
  } finally { let_go() }
  await removalsSettled()
  assert.deepEqual(names(), [])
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
  const rm = fsPromises.rm
  const mocked = t.mock.method(fsPromises, 'rm', async (path: string, options?: { recursive?: boolean }) => {
    if (options?.recursive && path.startsWith(dirname(tree.path))) throw Object.assign(new Error('EBUSY: in use'), { code: 'EBUSY' })
    return rm(path, options)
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

test('a folder that was half gone counts as empty only when a removal of ours had begun', async t => {
  const { repo, tree } = await fixture(t)
  mkdirSync(join(tree.path, 'node_modules')); writeFileSync(join(tree.path, 'node_modules', 'a.js'), 'a')
  for (let at = 0; at < 300; at++) await fsPromises.rm(join(tree.path, 'src', `${at}.txt`))
  await fsPromises.rm(join(tree.path, 'package.json'))
  assert.equal((await worktreeContents(tree.path)).holds, 'own', 'without a record the deletions are the person’s')
  writeFileSync(join(repo, '.git', 'worktrees', 'task', 'harnessdesk-removing'), '')
  assert.equal((await worktreeContents(tree.path)).holds, 'output')
  writeFileSync(join(tree.path, 'src', '399.txt'), 'edited')
  assert.equal((await worktreeContents(tree.path)).holds, 'own', 'an edit is still the person’s')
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

test('a put-back that fails names Git’s reason without its progress', async t => {
  const { base, repo, state, tree } = await fixture(t)
  await remove(tree.path, { stateDir: state })
  const failing = shim(base, 'add', `process.stderr.write('Updating files:  1% (4/400)\\rUpdating files: 66% (264/400)\\rfatal: No space left on device\\n'); process.exit(128)`)
  await assert.rejects(withPath(failing, () => putBack(repo, tree.path, tree.branch!, new Error('refused'), state, [])), (error: Error) => {
    assert.match(error.message, /fatal: No space left on device/)
    assert.doesNotMatch(error.message, /Updating files/)
    return true
  })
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

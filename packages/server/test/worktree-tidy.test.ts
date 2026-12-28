import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'

import type { RuntimeProcess } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'
import { Worktrees } from '../src/worktree.js'
import { removalsSettled } from '../src/worktree-removal.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'

/*
 * What Archive and its batch take without a question, on real git: packages
 * and build output, never a file of the person's own, and nothing in use.
 */
const real = process.platform === 'darwin' ? execFileSync('xcrun', ['--find', 'git'], { encoding: 'utf8' }).trim()
  : execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
process.env['PATH'] = `${dirname(real)}${delimiter}${process.env['PATH'] ?? ''}`
process.env['SHELL'] = '/bin/sh'
Object.assign(process.env, { GIT_AUTHOR_NAME: 'Jane Doe', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Jane Doe', GIT_COMMITTER_EMAIL: 'dev@example.com' })
const git = (cwd: string, ...args: string[]): string => execFileSync(real, ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)
const until = async (what: string, done: () => boolean | Promise<boolean>): Promise<void> => {
  for (let left = 400; !await done(); left--) { if (!left) throw new Error(`Never came: ${what}`); await new Promise(resolve => setTimeout(resolve, 25)) }
}
const put = async (root: string, files: Readonly<Record<string, string>>): Promise<void> => {
  for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text) }
}
const PACKAGES = { 'node_modules/some/index.js': 'one', 'dist/app.js': 'built', 'tsconfig.tsbuildinfo': '{}' }
type T = { after(fn: () => Promise<void>): void }

const fixture = async (t: T, runtime = new FakeRuntime()) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hd-tidy-'))), repo = join(root, 'repo'), home = join(root, 'home')
  execFileSync(real, ['init', '-q', '-b', 'main', repo])
  await put(repo, { 'tracked.txt': 'original\n', 'package.json': '{}', '.gitignore': 'node_modules\ndist\n*.tsbuildinfo\n.env\n*.log\noutput/\n' })
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'Start')
  const desk = () => {
    const host = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
      libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
    host.register(runtime)
    return host
  }
  const host = desk(), hosts = [host]
  t.after(async () => { for (const one of hosts) await one.dispose(); await removalsSettled(); await rm(root, { recursive: true, force: true }) })
  await host.start()
  await host.call('workspace/open', { path: repo })
  const worktrees = new Worktrees(home)
  const talk = async (cwd: string) => ({ runtime: runtime.info.id, sessionId: (await host.call('session/create', { runtime: runtime.info.id, options: { cwd } })).id })
  const open = async (name: string, files: Readonly<Record<string, string>> = {}) => {
    const tree = await worktrees.create(repo, { name })
    await put(tree.path, files)
    return { tree, chat: await talk(tree.path) }
  }
  /** Kept by an earlier look, and only packages by now. */
  const keep = async (name: string, files: Readonly<Record<string, string>>) => {
    const one = await open(name, { 'server.log': 'a line' })
    await host.call('session/archive', { ...one.chat, archived: true })
    await rm(join(one.tree.path, 'server.log'))
    await put(one.tree.path, files)
    return one
  }
  const state = async (chat: { sessionId: string }) =>
    (await host.call('session/index', { archived: 'only' })).data.find(row => row.id === chat.sessionId)?.worktree?.state
  return { root, repo, home, host, hosts, desk, runtime, worktrees, open, keep, talk, state }
}

test('Archive takes a copy with only packages and build output, says so, and Undo brings it back without them', async t => {
  const { host, repo, open, state } = await fixture(t)
  const { tree, chat } = await open('Built', PACKAGES)
  const result = await host.call('session/archive', { ...chat, archived: true })
  assert.deepEqual(result, { went: 'Its worktree was removed with its packages and build output; the branch stays.' })
  assert.equal(await exists(tree.path), false)
  assert.equal(await state(chat), 'removed')
  assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
  await host.call('session/archive', { ...chat, archived: false })
  assert.equal(await readFile(join(tree.path, 'tracked.txt'), 'utf8'), 'original\n')
  assert.equal(await exists(join(tree.path, 'node_modules')), false)
  const clean = await open('Clean')
  assert.equal(await host.call('session/archive', { ...clean.chat, archived: true }), null, 'nothing went but what Git has')
  assert.equal(await exists(clean.tree.path), false)
})

test('a copy with something of its own stays, and the sentence names it', async t => {
  const { host, open, state } = await fixture(t)
  for (const [name, files, said] of [
    ['Settings', { '.env': 'KEY=one' }, 'it holds .env.'],
    ['Log', { 'server.log': 'a line' }, 'it holds server.log.'],
    ['Inside', { 'dist/app.dmg': 'an installer' }, 'it holds dist/app.dmg.'],
    ['Several', { 'output/one.png': '1', '.env': '2', 'a.log': '3', 'b.log': '4' }, 'it holds .env, a.log, b.log and 1 more.'],
    ['Edited', { 'tracked.txt': 'edited\n', 'notes.md': 'mine' }, 'it has changes that are not committed: notes.md and tracked.txt.'],
    ['Both', { 'notes.md': 'mine', '.env': 'KEY=one' }, 'it has changes that are not committed: notes.md. It also holds .env.'],
  ] as const) {
    const { tree, chat } = await open(name, { ...PACKAGES, ...files })
    const result = await host.call('session/archive', { ...chat, archived: true })
    assert.equal(result?.warning, `The session’s separate copy of the project was kept, because ${said} Check it in Archive on the computer before deleting it.`)
    assert.equal(result?.went, undefined)
    for (const file of Object.keys(files)) assert.equal(await exists(join(tree.path, file)), true)
    assert.equal(await exists(join(tree.path, 'node_modules')), true, 'its packages stay with it')
    assert.equal(await state(chat), 'kept')
  }
})

test('the batch takes packages and build output only, and names what is of its own', async t => {
  const { host, keep, repo } = await fixture(t)
  const built = await keep('Built', PACKAGES), own = await keep('Own', { ...PACKAGES, '.env': 'KEY=one', 'output/a.png': '1' })
  const review = await host.call('session/keptWorktreeReview', built.chat)
  assert.ok(review.stamp)
  assert.deepEqual(review.own, [])
  const kept = await host.call('session/keptWorktreeReview', own.chat)
  assert.equal(kept.stamp, null)
  assert.deepEqual(kept.own, ['.env', 'output/'])
  assert.equal(kept.modified, false)
  await host.call('session/discardIgnoredWorktree', { ...built.chat, stamp: review.stamp })
  assert.equal(await exists(built.tree.path), false)
  assert.equal(git(repo, 'rev-parse', built.tree.branch!), built.tree.head)
  assert.equal(await exists(join(own.tree.path, '.env')), true)
})

test('an .env that appears between the question and the removal keeps the copy', async t => {
  await t.test('after the review', async t => {
    const { host, keep } = await fixture(t)
    const { tree, chat } = await keep('Built', PACKAGES)
    const { stamp } = await host.call('session/keptWorktreeReview', chat)
    await put(tree.path, { '.env': 'KEY=one' })
    await assert.rejects(host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamp! }), /was kept, because it holds \.env\./)
    assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'KEY=one')
    assert.deepEqual((await host.call('session/keptWorktreeReview', chat)).own, ['.env'], 'and it is looked at again')
  })
  await t.test('while Git prepares the removal', async t => {
    const { root, host, open } = await fixture(t)
    const { tree, chat } = await open('Built', PACKAGES), shim = join(root, 'shim')
    await put(shim, { git: `#!${process.execPath}
const args = process.argv.slice(2)
if (args.includes('worktree') || args.some(arg => arg.startsWith('^filter'))) require('node:fs').writeFileSync(${JSON.stringify(join(tree.path, '.env'))}, 'KEY=one')
process.exit(require('node:child_process').spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' }).status ?? 1)
` })
    execFileSync('chmod', ['755', join(shim, 'git')])
    const before = process.env['PATH']
    process.env['PATH'] = `${shim}${delimiter}${before}`
    try { assert.match((await host.call('session/archive', { ...chat, archived: true }))?.warning ?? '', /it holds \.env\./) } finally { process.env['PATH'] = before }
    assert.equal(await readFile(join(tree.path, '.env'), 'utf8'), 'KEY=one')
  })
})

test('an old folder several conversations used goes when all are archived and it holds only packages', async t => {
  const unmark = (repo: string, tree: { path: string }) => rm(join(git(tree.path, 'rev-parse', '--absolute-git-dir'), 'harnessdesk'))
  await t.test('with Archive, after the last one', async t => {
    const { host, repo, open, talk } = await fixture(t)
    const { tree, chat } = await open('Writer', PACKAGES), reader = await talk(tree.path)
    await host.call('storage/kept', {})
    await unmark(repo, tree)
    assert.match((await host.call('session/archive', { ...chat, archived: true }))?.warning ?? '', /another session still uses it/)
    assert.match((await host.call('session/archive', { ...reader, archived: true }))?.went ?? '', /packages and build output/)
    assert.equal(await exists(tree.path), false)
  })
  await t.test('in the batch, and not once one of them is back', async t => {
    const { host, repo, open, talk } = await fixture(t)
    const { tree, chat } = await open('Writer', { ...PACKAGES, 'server.log': 'a line' }), reader = await talk(tree.path)
    await host.call('storage/kept', {})
    await unmark(repo, tree)
    for (const one of [chat, reader]) await host.call('session/archive', { ...one, archived: true })
    const own = await host.call('session/keptWorktreeReview', chat)
    assert.equal(own.stamp, null)
    assert.deepEqual(own.own, ['server.log'], 'its files are named')
    await assert.rejects(host.call('session/worktreePreview', chat), /cannot confirm that this folder/, 'and the refusal stands')
    await rm(join(tree.path, 'server.log'))
    const { stamp } = await host.call('session/keptWorktreeReview', reader)
    assert.ok(stamp)
    await host.call('session/archive', { ...chat, archived: false })
    await assert.rejects(host.call('session/discardIgnoredWorktree', { ...reader, stamp }))
    assert.equal(await exists(tree.path), true)
    await host.call('session/archive', { ...chat, archived: true })
    assert.equal(await exists(tree.path), false)
  })
})

test('archiving a conversation that still works says so and leaves its worktree; Stop ends both', async t => {
  const { host, open, state } = await fixture(t)
  const { tree, chat } = await open('Working', PACKAGES)
  await host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'Keep working' }] })
  assert.deepEqual(await host.call('session/archive', { ...chat, archived: true }), { running: 'It is still working.', warning: 'Its worktree stays.' })
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  assert.equal(await state(chat), 'kept')
  const stopped = await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.match(stopped?.went ?? '', /packages and build output/)
  assert.equal(await exists(tree.path), false)
})

/** A runtime whose terminals are real ones: Python gives a command a terminal of its own. */
class RealTerminals extends FakeRuntime {
  readonly pids: number[] = []
  override readonly processes = { spawn: async (options: { cwd: string; command: readonly string[] }): Promise<RuntimeProcess> => {
    const child = spawn('python3', ['-c', 'import pty, sys; pty.spawn(sys.argv[1:])', ...options.command], { cwd: options.cwd, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ENV: '', PS1: '$ ' } })
    this.pids.push(child.pid!)
    return {
      write: async data => { child.stdin.write(data) }, resize: async () => {},
      kill: async () => { const gone = new Promise(resolve => child.once('exit', resolve)); if (child.exitCode === null && child.kill()) await gone },
      onOutput: listener => { child.stdout.on('data', data => listener('stdout', data)); return () => {} },
      onExit: listener => { child.on('exit', code => listener(code ?? -1)); return () => {} },
    }
  } }
}

test('a terminal at its prompt ends with the worktree; one that still runs something keeps it, by name', { skip: process.platform === 'win32' }, async t => {
  const { host, open, talk, repo } = await fixture(t, new RealTerminals())
  const shell = async (chat: { runtime: string; sessionId: string }, cwd: string, command?: string) =>
    (await host.call('terminal/open', { ...chat, cwd, size: { cols: 80, rows: 24 }, ...(command ? { command } : {}) } as never) as { terminalId: string }).terminalId
  const type = (terminalId: string, text: string) => host.call('terminal/write', { terminalId, data: Buffer.from(text).toString('base64') })
  const ready = async (terminalId: string, text: string) => until(text, async () =>
    Buffer.from((await host.call('terminal/attach', { terminalId })).scrollback, 'base64').toString().includes(text))

  const idle = await open('Idle', PACKAGES), prompt = await shell(idle.chat, idle.tree.path)
  await type(prompt, 'echo re""ady\n'); await ready(prompt, 'ready')
  const elsewhere = await shell(await talk(repo), repo)
  await type(elsewhere, 'echo re""ady; sleep 61\n'); await ready(elsewhere, 'ready')
  assert.match((await host.call('session/archive', { ...idle.chat, archived: true }))?.went ?? '', /packages and build output/, 'another terminal’s command is not its own')
  assert.equal(await exists(idle.tree.path), false)
  await assert.rejects(host.call('terminal/attach', { terminalId: prompt }), /was closed/)

  const busy = await open('Busy', PACKAGES), running = await shell(busy.chat, busy.tree.path)
  await type(running, 'echo re""ady; sleep 62\n'); await ready(running, 'ready')
  assert.deepEqual(await host.call('session/archive', { ...busy.chat, archived: true }), { running: 'Its terminal still runs sleep.', warning: 'Its worktree stays.' })
  assert.equal(await exists(busy.tree.path), true)
  await host.call('terminal/attach', { terminalId: running })
  assert.match((await host.call('session/archive', { ...busy.chat, archived: true, stop: true }))?.went ?? '', /packages and build output/)
  assert.equal(await exists(busy.tree.path), false)

  const served = await open('Served', PACKAGES)
  await shell(served.chat, served.tree.path, 'sleep 63')
  assert.equal((await host.call('session/archive', { ...served.chat, archived: true }))?.running, 'Its terminal still runs sleep 63.')
  await host.call('terminal/attach', { terminalId: elsewhere })
})

test('closing HarnessDesk in the middle of a batch leaves every folder whole or gone', async t => {
  const { root, home, host, hosts, desk, keep } = await fixture(t)
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, at) => [`node_modules/some/${at}.js`, 'x']))
  const trees = [await keep('One', many), await keep('Two', many), await keep('Three', many)], shim = join(root, 'shim')
  const stamps = await Promise.all(trees.map(({ chat }) => host.call('session/keptWorktreeReview', chat).then(review => review.stamp!)))
  // Git takes its time over the second, and the desk is closed meanwhile.
  await put(shim, { git: `#!${process.execPath}
const args = process.argv.slice(2), fs = require('node:fs')
if (args.includes('remove') && args.at(-1) === ${JSON.stringify(trees[1]!.tree.path)}) { fs.writeFileSync(${JSON.stringify(join(root, 'second'))}, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500) }
process.exit(require('node:child_process').spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' }).status ?? 1)
` })
  execFileSync('chmod', ['755', join(shim, 'git')])
  const before = process.env['PATH']
  process.env['PATH'] = `${shim}${delimiter}${before}`
  try {
    const batch = (async () => { for (const [at, { chat }] of trees.entries()) await host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamps[at]! }) })().catch(() => {})
    await until('the second removal', () => exists(join(root, 'second')))
    await host.dispose()
    await batch
  } finally { process.env['PATH'] = before }
  const again = desk(); hosts.push(again)
  await again.start(); await removalsSettled()
  const [one, two, three] = await Promise.all(trees.map(({ tree }) => exists(tree.path)))
  assert.deepEqual([one, two, three], [false, false, true], 'the one in hand is finished, the rest is untouched')
  assert.equal((await readdir(join(trees[2]!.tree.path, 'node_modules', 'some'))).length, 300)
  assert.deepEqual((await readdir(dirname(trees[0]!.tree.path))).filter(name => name.startsWith('.')), [])
  const rows = (await again.call('session/index', { archived: 'only' })).data
  assert.deepEqual(trees.map(({ chat }) => rows.find(row => row.id === chat.sessionId)?.worktree?.state), ['removed', 'removed', 'kept'])
  assert.equal(await exists(home), true)
})

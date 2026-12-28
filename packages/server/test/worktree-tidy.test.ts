import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fsPromises, { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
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
  const desk = (revealPath?: (path: string) => Promise<void>) => {
    const host = new Host({ ...(revealPath ? { revealPath } : {}), state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'),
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

test('a review stays good for as long as nothing on the disk changes, and no longer', async t => {
  const { host, keep } = await fixture(t), HOUR = 60 * 60_000
  const slow = await keep('Slow', PACKAGES), edited = await keep('Edited', PACKAGES), moved = await keep('Moved', PACKAGES)
  const stampOf = async (chat: typeof slow.chat) => (await host.call('session/keptWorktreeReview', chat)).stamp!
  const stamps = [await stampOf(slow.chat), await stampOf(edited.chat), await stampOf(moved.chat)]
  const now = Date.now
  Date.now = () => now() + HOUR
  try {
    await stampOf(slow.chat)
    await host.call('session/discardIgnoredWorktree', { ...slow.chat, stamp: stamps[0]! })
  } finally { Date.now = now }
  assert.equal(await exists(slow.tree.path), false, 'an hour later, and read again meanwhile')
  await put(edited.tree.path, { 'dist/app.js': 'built, then changed by hand' })
  await assert.rejects(host.call('session/discardIgnoredWorktree', { ...edited.chat, stamp: stamps[1]! }), { message: 'The worktree changed. Review it again.' })
  assert.equal(await readFile(join(edited.tree.path, 'dist/app.js'), 'utf8'), 'built, then changed by hand')
  await put(moved.tree.path, { 'tracked.txt': 'a commit since\n' }); git(moved.tree.path, 'commit', '-qam', 'Since the review')
  await assert.rejects(host.call('session/discardIgnoredWorktree', { ...moved.chat, stamp: stamps[2]! }), { message: 'The worktree changed. Review it again.' })
  await host.call('session/discardIgnoredWorktree', { ...edited.chat, stamp: await stampOf(edited.chat) })
  assert.equal(await exists(edited.tree.path), false)
})

test('the same batch in two windows: what the other one discarded is done', async t => {
  const { host, keep } = await fixture(t)
  const { tree, chat } = await keep('Built', PACKAGES), later = await keep('Later', PACKAGES)
  const { stamp } = await host.call('session/keptWorktreeReview', chat)
  await Promise.all([1, 2].map(() => host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamp! })))
  assert.equal(await exists(tree.path), false)
  await host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamp! })
  // Somebody has a folder there again: nothing about it is done, and it is not ours to take.
  await put(tree.path, { 'notes.md': 'mine' })
  await assert.rejects(host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamp! }))
  assert.equal(await readFile(join(tree.path, 'notes.md'), 'utf8'), 'mine')
  assert.equal(await exists(later.tree.path), true)
})

test('many are discarded side by side, each still looked at right before', async t => {
  const { root, host, keep, repo } = await fixture(t), many = [], shim = join(root, 'shim'), log = join(root, 'log')
  for (let at = 0; at < 8; at++) many.push(await keep(`Tree ${at}`, PACKAGES))
  const stamps = await Promise.all(many.map(({ chat }) => host.call('session/keptWorktreeReview', chat).then(review => review.stamp!)))
  await put(many[3]!.tree.path, { '.env': 'KEY=one' })
  // Every removal by Git notes when it began and ended.
  await put(shim, { git: `#!${process.execPath}
const args = process.argv.slice(2), fs = require('node:fs'), ours = args.includes('worktree') && args.includes('remove')
if (ours) { fs.appendFileSync(${JSON.stringify(log)}, '+'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200) }
const { status } = require('node:child_process').spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' })
if (ours) fs.appendFileSync(${JSON.stringify(log)}, '-')
process.exit(status ?? 1)
` })
  execFileSync('chmod', ['755', join(shim, 'git')])
  const before = process.env['PATH']
  process.env['PATH'] = `${shim}${delimiter}${before}`
  let ends
  try { ends = await Promise.allSettled(many.map(({ chat }, at) => host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamps[at]! }))) }
  finally { process.env['PATH'] = before }
  assert.deepEqual(ends.flatMap((end, at) => end.status === 'rejected' ? [[at, String(end.reason)]] : []), [[3, 'Error: The worktree was kept, because it holds .env.']])
  assert.deepEqual(await Promise.all(many.map(({ tree }) => exists(tree.path))), many.map((_, at) => at === 3))
  assert.match(await readFile(log, 'utf8'), /\+\+/, 'two at the same time')
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 2, 'Git lists the project and the one that stays')
  for (const { tree } of many) assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
})

test('Git that stumbles over another worktree going away is asked again', async t => {
  const { root, host, keep } = await fixture(t), shim = join(root, 'shim'), failed = join(root, 'failed')
  const { tree, chat } = await keep('Beside another', PACKAGES)
  const { stamp } = await host.call('session/keptWorktreeReview', chat)
  await put(shim, { git: `#!/bin/sh
case " $* " in *" worktree remove "*) if [ ! -e '${failed}' ]; then : > '${failed}'; echo 'fatal: failed to read .git/worktrees/other/commondir: No such file or directory' >&2; exit 128; fi;; esac
exec '${real}' "$@"
` })
  execFileSync('chmod', ['755', join(shim, 'git')])
  const before = process.env['PATH']
  process.env['PATH'] = `${shim}${delimiter}${before}`
  try { await host.call('session/discardIgnoredWorktree', { ...chat, stamp: stamp! }) } finally { process.env['PATH'] = before }
  assert.equal(await exists(failed), true)
  assert.equal(await exists(tree.path), false)
})

test('Stop on a conversation that is out of the archive by then only stops it', async t => {
  const { host, open, state } = await fixture(t)
  const { tree, chat } = await open('Working', PACKAGES)
  await host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'Keep working' }] })
  await host.call('session/archive', { ...chat, archived: true })
  assert.deepEqual((await host.call('session/archivedRunning', {})).map(({ sessionId, running }) => [sessionId, running]), [[chat.sessionId, 'It is still working.']])
  await host.call('session/archive', { ...chat, archived: false })
  assert.deepEqual(await host.call('session/archivedRunning', {}), [], 'the list shows it again')
  assert.equal(await host.call('session/archive', { ...chat, archived: true, stop: true }), null)
  assert.equal(await state(chat), undefined, 'it is not in the archive')
  assert.equal((await host.call('session/index', {})).data.some(row => row.id === chat.sessionId), true)
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  assert.equal(await host.call('session/archive', { ...chat, archived: true }).then(result => result?.running), undefined, 'and it was stopped')
})

test('what runs for an archived conversation is listed until it ends', async t => {
  const { host, open } = await fixture(t)
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
  const { chat } = await open('Working', PACKAGES)
  await host.call('session/setTitle', { ...chat, title: 'Tidy the shelf' })
  await host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'Keep working' }] })
  await host.call('session/archive', { ...chat, archived: true })
  assert.deepEqual(await host.call('session/archivedRunning', {}), [{ ...chat, title: 'Tidy the shelf', running: 'It is still working.' }])
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
})

test('Stop on an archived conversation holds what waits behind its turn', async t => {
  const { host, runtime, open } = await fixture(t)
  const { chat } = await open('Working', PACKAGES)
  await host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'Keep working' }] })
  // An agent may report the turn it stopped as one that ended by itself.
  const session = runtime.sessions.get(chat.sessionId)!
  session.interrupt = async () => session.finish('done')
  await host.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'And then the next one' }] })
  await host.call('session/archive', { ...chat, archived: true })
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  await new Promise(resolve => setTimeout(resolve, 200))
  const record = host.registry.get(chat.runtime, chat.sessionId)!
  assert.equal(record.running.size, 0, 'no turn begins where nobody sees it')
  assert.equal(record.queue.messages.length, 1, 'the message is kept, for when the conversation is back')
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
})

const TASK = { id: 't1', kind: 'command', label: 'npm run dev', state: 'running', stoppable: true } as const

test('a background task that still runs keeps the worktree, is listed, and ends with Stop', async t => {
  const { host, runtime, open, state } = await fixture(t)
  const { tree, chat } = await open('Serving', PACKAGES)
  runtime.tasks.put(chat.sessionId, [TASK])
  const running = 'A background task still runs: npm run dev.'
  assert.deepEqual(await host.call('session/archive', { ...chat, archived: true }), { running, warning: 'Its worktree stays.' })
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  assert.equal(await state(chat), 'kept')
  assert.deepEqual((await host.call('session/archivedRunning', {})).map(({ sessionId, running, detail }) => [sessionId, running, detail]), [[chat.sessionId, running, running]])
  const review = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual([review.stamp, review.usedBy.map(({ sessionId, archived }) => [sessionId, archived])], [null, [[chat.sessionId, true]]])
  await assert.rejects(host.call('session/worktreePreview', chat), /A background task still runs in this worktree/)
  assert.match((await host.call('session/archive', { ...chat, archived: true, stop: true }))?.went ?? '', /packages and build output/)
  assert.equal(runtime.taskLists.get(chat.sessionId)![0]!.state, 'stopped')
  assert.equal(await exists(tree.path), false)
})

test('a task that another conversation runs in the worktree keeps it too', async t => {
  const { host, repo, runtime, open, talk } = await fixture(t)
  const { tree, chat } = await open('Served', PACKAGES), other = await talk(repo)
  runtime.tasks.put(other.sessionId, [{ ...TASK, cwd: tree.path }])
  assert.match((await host.call('session/archive', { ...chat, archived: true }))?.warning ?? '', /because a background task still runs in it/)
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  assert.deepEqual((await host.call('session/keptWorktreeReview', chat)).usedBy.map(({ sessionId, archived }) => [sessionId, archived]), [[other.sessionId, false]])
})

test('an archived conversation that waits for an approval says that', async t => {
  const { host, runtime, open } = await fixture(t)
  const { chat } = await open('Asking', PACKAGES)
  await host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'Clean up' }] })
  void runtime.sessions.get(chat.sessionId)!.askApproval('a1' as never).catch(() => {})
  await until('the approval', () => host.registry.get(chat.runtime, chat.sessionId)!.approvals.size > 0)
  assert.equal((await host.call('session/archive', { ...chat, archived: true }))?.running, 'It waits for your approval.')
  assert.equal((await host.call('session/archivedRunning', {}))[0]?.detail, 'It waits for your approval.')
})

test('a message set for later keeps the worktree it will work in, and Stop holds it', async t => {
  const { host, open } = await fixture(t)
  const { tree, chat } = await open('Later', PACKAGES)
  await host.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'Run the tests again' }], sendAt: Date.now() + 60_000 })
  assert.equal((await host.call('session/archive', { ...chat, archived: true }))?.running, 'A message to it is still to go out.')
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  assert.equal((await host.call('session/archivedRunning', {})).length, 1)
  await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.deepEqual(await host.call('session/archivedRunning', {}), [])
  assert.equal(await exists(tree.path), false)
  const [message] = host.registry.get(chat.runtime, chat.sessionId)!.queue.messages
  assert.equal(message?.held, 'It was stopped in the archive.', 'it is kept, and waits for the person')
})

test('settings, keys and databases come first among what only the folder has', async t => {
  const { host, keep } = await fixture(t)
  const logs = Object.fromEntries(Array.from({ length: 30 }, (_, at) => [`a${at}.log`, 'a line']))
  const { chat } = await keep('Own', { ...logs, 'shop.sqlite': 'rows', 'server.pem': 'synthetic', '.env.local': 'KEY=synthetic', '.env': 'KEY=synthetic', 'plan.txt': 'x' })
  const review = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual(new Set(review.own.slice(0, 2).map(path => path.split('/').at(-1))), new Set(['.env', '.env.local']))
  assert.deepEqual(review.own.slice(2, 4), ['server.pem', 'shop.sqlite'])
  assert.deepEqual([review.own.length, review.ownCount], [20, 35])
})

test('Delete everywhere and Remove say what went with the worktree', async t => {
  const { root, home, hosts, host, desk, open } = await fixture(t)
  const deleted = await open('Deleted', PACKAGES), removed = await open('Removed', PACKAGES), clean = await open('Clean')
  assert.match((await host.call('session/delete', deleted.chat)).went ?? '', /^Its worktree was removed with its packages and build output; the branch stays\.$/)
  assert.equal((await host.call('session/delete', clean.chat)).went, undefined)
  await host.call('session/setTitle', { ...removed.chat, title: 'Tidy the shelf' })
  await host.call('session/remove', { ...removed.chat, removed: true })
  await host.dispose()
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  db.prepare('UPDATE sessions SET removed_at=1 WHERE id=?').run(removed.chat.sessionId); db.close()
  const again = desk(), said: string[] = []; hosts.push(again)
  again.addBroadcaster(event => { if (event.method === 'session/worktreeKept') said.push(event.params.message) })
  await again.start()
  await until('the sentence', () => said.length > 0)
  assert.deepEqual(said, ['The worktree of “Tidy the shelf” was removed with its packages and build output; the branch stays.'])
  assert.equal(await exists(removed.tree.path), false)
  assert.equal(await exists(root), true)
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

test('a worktree whose folder could not be put back is told where it stands, opens there, and Restore does not pretend', async t => {
  const { host, hosts, desk, repo, open, state } = await fixture(t), { tree, chat } = await open('Task', PACKAGES), home = dirname(tree.path)
  const revealed: string[] = [], readdirNow = fsPromises.readdir as unknown as (...args: unknown[]) => Promise<unknown>
  let made = false
  t.mock.method(fsPromises, 'readdir', async (...args: unknown[]) => {
    if (!made && /\.hd-checking-[^/]*\/dist$/.test(String(args[0]))) {
      made = true
      await writeFile(join(dirname(String(args[0])), 'tracked.txt'), 'an hour of work\n')
      await put(tree.path, { 'dist/app.js': 'built again' })
    }
    return readdirNow(...args)
  })
  const said = await host.call('session/archive', { ...chat, archived: true })
  const folder = join(home, (await readdir(home)).find(name => name.startsWith('.hd-checking-'))!)
  assert.equal(said?.aside, folder)
  assert.ok(said!.warning!.includes(folder) && said!.warning!.includes('tracked.txt'), said!.warning!)
  assert.equal(await state(chat), 'kept')

  const review = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual([review.aside, review.stamp, review.usedBy], [folder, null, []])
  assert.ok(review.unread!.includes('could not be put back'), review.unread!)
  const [row, ...more] = await host.call('storage/kept', {})
  assert.deepEqual([more.length, row!.sessionId, row!.path, row!.aside], [0, chat.sessionId, tree.path, folder])
  assert.deepEqual(await host.call('session/worktreesAside', {}), [{ ...chat, title: row!.title, path: tree.path, folder }])
  await assert.rejects(host.call('session/revealWorktree', chat), /needs the desktop app/)

  const refused = await host.call('session/archive', { ...chat, archived: false }).then(() => '', (error: Error) => error.message)
  assert.ok(refused.includes(folder) && refused.includes(tree.path), refused)
  assert.equal((await host.call('session/index', { archived: 'only' })).data.some(row => row.id === chat.sessionId), true, 'it is still in the archive')

  // The next start says it again, and shows the folder where it is.
  await host.dispose()
  const next = desk(path => { revealed.push(path); return Promise.resolve() }); hosts.push(next); await next.start()
  assert.equal((await next.call('session/worktreesAside', {}))[0]?.folder, folder)
  await next.call('session/revealWorktree', chat)
  assert.deepEqual(revealed, [folder])

  await rm(tree.path, { recursive: true })
  assert.equal(await next.call('session/archive', { ...chat, archived: false }), null)
  assert.equal(await readFile(join(tree.path, 'tracked.txt'), 'utf8'), 'an hour of work\n')
  assert.deepEqual(await readdir(home), ['task'])
  assert.deepEqual(await next.call('session/worktreesAside', {}), [])
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').includes('locked'), false)
})

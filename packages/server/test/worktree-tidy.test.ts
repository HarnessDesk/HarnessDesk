import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn } from 'node:child_process'
import fsPromises, { access, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import type { RuntimeProcess } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { Logger } from '../src/log.js'
import { StateStore } from '../src/state.js'
import { remove, Worktrees } from '../src/worktree.js'
import { removalsSettled } from '../src/worktree-removal.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { exists, fixture, git, PACKAGES, put, real, RealTerminals, TASK, until } from './fixtures/tidy-desk.js'

/*
 * What Archive and its batch take without a question, on real git: packages
 * and build output, never a file of the person's own, and nothing in use.
 */
test('Archive takes a copy with only packages and build output, says so, and Undo brings it back without them', async t => {
  const { host, repo, open, state } = await fixture(t)
  const { tree, chat } = await open('Built', PACKAGES)
  const result = await host.call('session/archive', { ...chat, archived: true })
  assert.deepEqual(result, { went: 'Its worktree was removed with its packages and build output; the branch stays.', worktree: { folder: 'removed', branch: tree.branch } })
  assert.equal(await exists(tree.path), false)
  assert.equal(await state(chat), 'removed')
  assert.equal(git(repo, 'rev-parse', tree.branch!), tree.head)
  await host.call('session/archive', { ...chat, archived: false })
  assert.equal(await readFile(join(tree.path, 'tracked.txt'), 'utf8'), 'original\n')
  assert.equal(await exists(join(tree.path, 'node_modules')), false)
  const clean = await open('Clean')
  assert.deepEqual(await host.call('session/archive', { ...clean.chat, archived: true }), { worktree: { folder: 'removed', branch: clean.tree.branch } }, 'nothing went but what Git has')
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
    assert.equal(result?.warning, `The session’s worktree was kept, because ${said} Check it in Archive on the computer before deleting it.`)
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
  assert.deepEqual(await host.call('session/archive', { ...chat, archived: true }), { running: 'It is still working.', runs: { kind: 'working' }, warning: 'Its worktree stays.', worktree: { folder: 'stays', branch: tree.branch, why: 'running' } })
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  assert.equal(await state(chat), 'kept')
  const stopped = await host.call('session/archive', { ...chat, archived: true, stop: true })
  assert.match(stopped?.went ?? '', /packages and build output/)
  assert.equal(await exists(tree.path), false)
})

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
  assert.deepEqual(await host.call('session/archive', { ...busy.chat, archived: true }), { running: 'Its terminal still runs sleep.', runs: { kind: 'working' }, warning: 'Its worktree stays.', worktree: { folder: 'stays', branch: busy.tree.branch, why: 'running' } })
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

test('one that could not be read in time says so apart from every other reason, and goes when it is asked for again', async t => {
  const { root, host, keep } = await fixture(t), { tree, chat } = await keep('Built', PACKAGES), shim = join(root, 'shim'), own = await keep('Own', { '.env': 'KEY=one' })
  const stamp = (await host.call('session/keptWorktreeReview', chat)).stamp!
  await put(shim, { git: `#!${process.execPath}
const args = process.argv.slice(2)
if (args.includes('status')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000)
process.exit(require('node:child_process').spawnSync(${JSON.stringify(real)}, args, { stdio: 'inherit' }).status ?? 1)
` })
  execFileSync('chmod', ['755', join(shim, 'git')])
  const before = process.env['PATH'], timer = globalThis.setTimeout
  process.env['PATH'] = `${shim}${delimiter}${before}`
  const quick = t.mock.method(globalThis, 'setTimeout', ((work: () => void, ms?: number, ...rest: []) => timer(work, ms === 20_000 ? 1_000 : ms, ...rest)) as typeof setTimeout)
  try {
    await assert.rejects(host.call('session/discardIgnoredWorktree', { ...chat, stamp }), { message: 'The worktree was kept, because its files could not be read in time.', wireCode: 'worktreeLate' })
  } finally { process.env['PATH'] = before; quick.mock.restore() }
  assert.equal(await exists(join(tree.path, 'node_modules')), true)
  await assert.rejects(host.call('session/discardIgnoredWorktree', { ...own.chat, stamp }), (error: Error) => /it holds \.env/.test(error.message) && !('wireCode' in error && error.wireCode))
  await host.call('session/discardIgnoredWorktree', { ...chat, stamp })
  assert.equal(await exists(tree.path), false)
})

test('a list of mounts that fails or hangs keeps the worktree in one plain sentence, and is asked for again', { skip: process.platform !== 'darwin' && process.platform !== 'linux' }, async t => {
  const { repo, host, keep } = await fixture(t), realExec = childProcess.execFile as (...all: unknown[]) => unknown, timer = globalThis.setTimeout
  const reason = 'it could not be told whether another disk is mounted in it', message = `The worktree was kept, because ${reason}.`
  for (const [how, script] of [['fails', 'echo no >&2; exit 64'], ['hangs', 'exec sleep 30']] as const) await t.test(how, async t => {
    const { tree, chat } = await keep(`List ${how}`, PACKAGES), stamp = (await host.call('session/keptWorktreeReview', chat)).stamp!
    let asked = 0
    const mocks = [t.mock.method(childProcess, 'execFile', ((file: string, args: readonly string[], ...rest: unknown[]) => {
      const mounts = file === '/sbin/mount' || file === 'cat' && args[0] === '/proc/self/mountinfo'
      if (mounts) asked++
      return realExec(...mounts ? ['/bin/sh', ['-c', script]] : [file, args], ...rest)
    }) as never), t.mock.method(globalThis, 'setTimeout', ((work: () => void, ms?: number, ...rest: []) => timer(work, ms === 20_000 ? 700 : ms, ...rest)) as typeof setTimeout)]
    syncBuiltinESMExports()
    try {
      const review = await host.call('session/keptWorktreeReview', chat)
      assert.deepEqual([review.unread, review.stamp], [reason, null])
      // `worktreeLate` is what the batch asks for once more at its end.
      await assert.rejects(host.call('session/discardIgnoredWorktree', { ...chat, stamp }), { message, wireCode: 'worktreeLate' })
      await assert.rejects(host.call('session/worktreePreview', chat), { message })
      await assert.rejects(remove(tree.path, { stateDir: join(repo, '..', 'home'), onlyOutput: true }), { message, wireCode: 'worktreeLate' })
      assert.ok(asked >= 4)
    } finally { for (const one of mocks) one.mock.restore(); syncBuiltinESMExports() }
    assert.equal(await exists(join(tree.path, 'node_modules')), true)
    await host.call('session/discardIgnoredWorktree', { ...chat, stamp })
    assert.equal(await exists(tree.path), false)
  })
})

test('a kept worktree on no branch goes when a branch or a tag of the project has its commit, and the question names that one', async t => {
  const { repo, host, keep } = await fixture(t), start = git(repo, 'rev-parse', '--short=10', 'HEAD')
  /** A commit of its own, on what `keeper` makes. */
  const loose = async (name: string, keeper: (path: string, branch: string) => void) => {
    const one = await keep(name, PACKAGES), { path, branch } = one.tree
    git(path, 'commit', '--allow-empty', '-qm', name); git(path, 'checkout', '-q', '--detach')
    keeper(path, branch!)
    return { ...one, id: git(path, 'rev-parse', '--short=10', 'HEAD') }
  }
  for (const way of ['batch', 'alone'] as const) {
    const main = await keep(`Main ${way}`, PACKAGES)
    git(main.tree.path, 'checkout', '-q', '--detach')
    const branch = await loose(`Branch ${way}`, () => {})
    const tag = await loose(`Tag ${way}`, (path, own) => { git(path, 'tag', '-a', '-m', 'One', `v-${way}`); git(path, 'branch', '-qD', own) })
    for (const { tree, chat, commit } of [{ ...main, commit: { id: start, on: 'main' } }, { ...branch, commit: { id: branch.id, on: branch.tree.branch! } }, { ...tag, commit: { id: tag.id, on: `v-${way}`, tag: true } }]) {
      const review = await host.call('session/keptWorktreeReview', chat)
      assert.deepEqual([review.detached, review.commit, review.own, typeof review.stamp], [true, commit, [], 'string'])
      if (way === 'batch') await host.call('session/discardIgnoredWorktree', { ...chat, stamp: review.stamp! })
      else {
        const preview = await host.call('session/worktreePreview', chat)
        assert.deepEqual([preview.commit, preview.changes.commits], [commit, undefined])
        assert.deepEqual(await host.call('session/discardWorktree', { ...chat, stamp: preview.stamp }), { discarded: true })
      }
      assert.equal(await exists(tree.path), false)
      assert.equal(git(repo, 'cat-file', '-t', commit.id), 'commit')
    }
  }
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 1)
})

test('a conversation whose worktree went on no branch opens in the main checkout, and is told that there was none', async t => {
  const { repo, host, keep } = await fixture(t), { tree, chat } = await keep('On none', PACKAGES)
  git(tree.path, 'checkout', '-q', '--detach')
  await host.call('session/discardIgnoredWorktree', { ...chat, stamp: (await host.call('session/keptWorktreeReview', chat)).stamp! })
  await host.call('session/archive', { ...chat, archived: false })
  const opened = await host.call('session/resume', chat)
  assert.deepEqual([opened.cwd, opened.worktreeWarning], [repo, 'The worktree had no branch; this conversation opens in the main checkout.'])
  assert.equal(git(repo, 'branch', '--list', tree.branch!).trim(), tree.branch, 'its first one is still there')
  // One whose branch did go still hears that.
  const other = await keep('On one', PACKAGES)
  await host.call('session/discardIgnoredWorktree', { ...other.chat, stamp: (await host.call('session/keptWorktreeReview', other.chat)).stamp! })
  git(repo, 'branch', '-qD', other.tree.branch!)
  await host.call('session/archive', { ...other.chat, archived: false })
  assert.equal((await host.call('session/resume', other.chat)).worktreeWarning, 'The worktree branch is gone; this conversation opens in the main checkout.')
})

test('where the history is in a form that is not read, a worktree on no branch says so like one on a branch', async t => {
  const { repo, host, keep } = await fixture(t)
  try { git(repo, 'refs', 'migrate', '--ref-format=reftable') } catch { return t.skip('This Git has no such form') }
  for (const detached of [false, true]) {
    const { tree, chat } = await keep(`Newer form ${detached}`, PACKAGES)
    if (detached) git(tree.path, 'checkout', '-q', '--detach')
    const review = await host.call('session/keptWorktreeReview', chat)
    assert.deepEqual([review.detached, review.unread, review.stamp], [detached, 'its repository keeps its history in a form that HarnessDesk does not read', null])
    assert.equal(await exists(join(tree.path, 'node_modules')), true)
  }
})

test('a kept worktree on no branch stays while no branch or tag has its commit, and names it', async t => {
  const { repo, host, keep } = await fixture(t), { tree, chat } = await keep('Loose', PACKAGES)
  git(tree.path, 'checkout', '-q', '--detach'); git(tree.path, 'commit', '--allow-empty', '-qm', 'Only here')
  const head = git(tree.path, 'rev-parse', 'HEAD'), id = head.slice(0, 10)
  for (const elsewhere of [false, true]) {
    // What was fetched from elsewhere can go with the next fetch.
    if (elsewhere) git(repo, 'update-ref', 'refs/remotes/origin/work', head)
    const review = await host.call('session/keptWorktreeReview', chat)
    assert.deepEqual([review.detached, review.commit, review.stamp], [true, { id }, null])
    const preview = await host.call('session/worktreePreview', chat)
    assert.deepEqual(preview.commit, { id })
    await assert.rejects(host.call('session/discardWorktree', { ...chat, stamp: preview.stamp }), (error: Error) => error.message.includes(id) && /no branch or tag/i.test(error.message))
    assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head)
  }
})

test('a commit that only the history of a worktree on no branch knows is its own', async t => {
  const { host, keep } = await fixture(t), { tree, chat } = await keep('Left behind', PACKAGES)
  git(tree.path, 'checkout', '-q', '--detach'); git(tree.path, 'commit', '--allow-empty', '-qm', 'Tried and left')
  const id = git(tree.path, 'rev-parse', '--short=10', 'HEAD')
  git(tree.path, 'checkout', '-q', '--detach', 'main')
  const review = await host.call('session/keptWorktreeReview', chat)
  assert.deepEqual([review.commit?.on, review.own, review.stamp], ['main', [`commit ${id}`], null])
  assert.deepEqual((await host.call('session/worktreePreview', chat)).changes.commits, [`${id} Tried and left`])
  assert.equal(await exists(tree.path), true)
})

test('a branch deleted since the question keeps the worktree on no branch whose commit it had, up to the last look', async t => {
  const { repo, host, keep } = await fixture(t)
  for (const way of ['batch', 'alone'] as const) for (const when of ['before the press', 'during the last look'] as const) await t.test(`${way}, ${when}`, async t => {
    const { tree, chat } = await keep(`${way} ${when}`, PACKAGES)
    git(tree.path, 'commit', '--allow-empty', '-qm', 'Work'); git(tree.path, 'checkout', '-q', '--detach')
    const head = git(tree.path, 'rev-parse', 'HEAD'), drop = () => { git(repo, 'branch', '-qD', tree.branch!) }
    const { stamp } = way === 'batch' ? await host.call('session/keptWorktreeReview', chat) : await host.call('session/worktreePreview', chat)
    assert.ok(stamp)
    let dropped = false
    if (when === 'before the press') { drop(); dropped = true }
    else for (const name of ['readdir', 'lstat'] as const) {
      const now = fsPromises[name] as (...args: unknown[]) => Promise<unknown>
      t.mock.method(fsPromises, name, async (...args: unknown[]) => {
        if (!dropped && /\.hd-checking-[^/]*(\/|$)/.test(String(args[0]))) { dropped = true; drop() }
        return now(...args)
      })
    }
    const said = await (way === 'batch' ? host.call('session/discardIgnoredWorktree', { ...chat, stamp }).then(() => 'went')
      : host.call('session/discardWorktree', { ...chat, stamp }).then(({ discarded, preview }) => discarded ? 'went' : JSON.stringify(preview?.commit))).catch((error: Error) => error.message)
    assert.equal(dropped, true)
    assert.ok(said.includes(head.slice(0, 10)), said)
    assert.equal(git(tree.path, 'rev-parse', 'HEAD'), head)
    assert.equal(await exists(join(tree.path, 'node_modules')), true)
  })
})

test('every kept worktree that is counted is listed, reviewed and discarded the same way, whatever became of its conversation', async t => {
  const { host, hosts, home, open, keep } = await fixture(t)
  const kept = async () => (await host.call('storage/usage', {})).worktrees.kept
  const archived = await keep('Archived', PACKAGES), gone = []
  for (const [name, method] of [['Removed', 'session/remove'], ['Deleted', 'session/delete']] as const) {
    const one = await open(name, { 'server.log': 'a line' })
    await host.call('session/archive', { ...one.chat, archived: true })
    if (method === 'session/remove') await host.call(method, { ...one.chat, removed: true }); else await host.call(method, one.chat)
    await rm(join(one.tree.path, 'server.log')); await put(one.tree.path, PACKAGES)
    gone.push(one)
  }
  const all = [archived, ...gone], paths = all.map(({ tree }) => tree.path).sort()
  // What the clean-up of a removed conversation leaves, once its Undo has run out.
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  try { db.prepare("UPDATE session_worktrees SET state='kept'").run() } finally { db.close() }
  assert.equal(await kept(), 3)
  assert.deepEqual((await host.call('storage/kept', {})).map(({ path }) => path), paths)
  // The next start has no agent at all.
  await host.dispose()
  const next = new Host({ state: new StateStore(join(home, 'state.json')), builtinAgents: join(home, 'agents'), libraryHome: join(home, 'library'), logger: new Logger('test', { level: 'error', console: false }) })
  hosts.push(next); await next.start()
  const rows = await next.call('storage/kept', {})
  assert.deepEqual(rows.map(({ path }) => path), paths)
  for (const { runtime, sessionId } of rows) {
    const { stamp } = await next.call('session/keptWorktreeReview', { runtime, sessionId })
    assert.ok(stamp, sessionId)
    await next.call('session/discardIgnoredWorktree', { runtime, sessionId, stamp })
  }
  for (const path of paths) assert.equal(await exists(path), false)
  assert.deepEqual([await next.call('storage/kept', {}), (await next.call('storage/usage', {})).worktrees.kept], [[], 0])
})

test('the desk tells at once which kept worktrees are in use, by the rule of the review and also while others are being discarded', async t => {
  const { host, keep, talk } = await fixture(t, new RealTerminals())
  const chatted = await keep('Chatted', PACKAGES), typed = await keep('Typed', PACKAGES), free = await keep('Free', PACKAGES), going = await keep('Going', PACKAGES)
  const inUse = async () => (await host.call('session/keptWorktreesInUse', {})).map(({ path, usedBy }) => [path, usedBy.map(({ sessionId, archived }) => [sessionId, archived])])
  assert.deepEqual(await inUse(), [])
  const stamp = (await host.call('session/keptWorktreeReview', going.chat)).stamp!
  // Nothing else that touches a worktree is answered while this one is looked at.
  let letGo = (): void => {}, begun = (): void => {}
  const readdirNow = fsPromises.readdir as unknown as (...args: unknown[]) => Promise<unknown>, held = new Promise<void>(resolve => { letGo = resolve }), began = new Promise<void>(resolve => { begun = resolve })
  const look = t.mock.method(fsPromises, 'readdir', async (...args: unknown[]) => { if (/\.hd-checking-/.test(String(args[0]))) { begun(); await held } return readdirNow(...args) })
  const discarding = host.call('session/discardIgnoredWorktree', { ...going.chat, stamp })
  await began
  try {
    const chat = await talk(chatted.tree.path)
    const { terminalId } = await host.call('terminal/open', { ...typed.chat, cwd: typed.tree.path, size: { cols: 80, rows: 24 } } as never) as { terminalId: string }
    assert.deepEqual(new Map(await inUse() as [string, unknown][]), new Map<string, unknown>([[chatted.tree.path, [[chat.sessionId, false]]], [typed.tree.path, [[typed.chat.sessionId, true]]]]))
    await host.call('terminal/close', { terminalId })
    await until('the terminal is closed', async () => (await inUse()).length === 1)
  } finally { letGo(); look.mock.restore() }
  await discarding
  const review = await host.call('session/keptWorktreeReview', chatted.chat)
  assert.deepEqual([review.stamp, review.usedBy], [null, (await host.call('session/keptWorktreesInUse', {}))[0]!.usedBy])
  assert.ok((await host.call('session/keptWorktreeReview', free.chat)).stamp)
})

test('the desk tells how many folders are still to be deleted', async t => {
  const { host, keep } = await fixture(t), { chat } = await keep('Built', PACKAGES)
  let letGo = (): void => {}
  const unlink = fsPromises.unlink, held = new Promise<void>(resolve => { letGo = resolve })
  t.mock.method(fsPromises, 'unlink', async (path: string) => { if (path.includes('.hd-removing-')) await held; return unlink(path) })
  assert.equal(await host.call('storage/deletionsWaiting', {}), 0)
  await host.call('session/discardIgnoredWorktree', { ...chat, stamp: (await host.call('session/keptWorktreeReview', chat)).stamp! })
  assert.equal(await host.call('storage/deletionsWaiting', {}), 1)
  letGo(); await removalsSettled()
  assert.equal(await host.call('storage/deletionsWaiting', {}), 0)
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
  assert.deepEqual(await host.call('session/archivedRunning', {}), [{ ...chat, title: 'Tidy the shelf', running: 'It is still working.', runs: { kind: 'working' } }])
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

test('a background task that still runs keeps the worktree, is listed, and ends with Stop', async t => {
  const { host, runtime, open, state } = await fixture(t)
  const { tree, chat } = await open('Serving', PACKAGES)
  runtime.tasks.put(chat.sessionId, [TASK])
  const running = 'A background task still runs: npm run dev.'
  assert.deepEqual(await host.call('session/archive', { ...chat, archived: true }), { running, runs: { kind: 'working' }, warning: 'Its worktree stays.', worktree: { folder: 'stays', branch: tree.branch, why: 'running' } })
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

test('a worktree whose folder could not be put back is told where it stands, opens there, and Restore brings the chat back without it', async t => {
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
  assert.deepEqual([more.length, row!.sessionId, row!.path], [0, chat.sessionId, tree.path])
  assert.deepEqual(await host.call('session/worktreesAside', {}), [{ ...chat, title: row!.title, path: tree.path, folder }])
  await assert.rejects(host.call('session/revealWorktree', chat), /needs the desktop app/)

  const back = await host.call('session/archive', { ...chat, archived: false })
  assert.equal(back?.aside, folder)
  assert.ok(back!.warning!.startsWith('This conversation opens in the main checkout, because ') && back!.warning!.includes(folder), back!.warning!)
  assert.equal((await host.call('session/index', { archived: 'only' })).data.some(row => row.id === chat.sessionId), false)
  assert.equal((await host.call('session/read', chat)).cwd, repo)
  assert.deepEqual((await host.call('storage/kept', {})).map(row => row.path), [tree.path], 'its files are still on the list')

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

test('a conversation in use is told too where its worktree’s folder stands, when a start could not put it back', async t => {
  const { host, hosts, desk, open } = await fixture(t), { tree, chat } = await open('Task', PACKAGES), home = dirname(tree.path)
  await host.dispose()
  // As a desk leaves it that ended while it brought the worktree back to the main checkout.
  const folder = join(home, `.hd-checking-0123456789abcdef-${basename(tree.path)}`)
  await fsPromises.rename(tree.path, folder)
  await put(tree.path, { 'dist/app.js': 'built again' })
  const next = desk(); hosts.push(next); await next.start()
  assert.deepEqual((await next.call('session/worktreesAside', {})).map(row => [row.sessionId, row.folder]), [[chat.sessionId, folder]])
  assert.equal(await exists(folder), true)
})

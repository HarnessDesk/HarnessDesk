import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('a worktree the desk made is told apart from a project, gone or not, in a list saved earlier', async t => {
  const dir = await realpath(tempDir('hd-desk-worktrees-'))
  const made = join(dir, 'worktrees', 'app-0123456789')
  const [present, gone, mine, app] = [join(made, 'say-goodbye'), join(made, 'touch-src-seats-js'), join(dir, 'app-by-hand'), join(dir, 'app')]
  for (const path of [present, mine, app]) await mkdir(path, { recursive: true })
  const file = join(dir, 'state.json')
  // As an earlier version saved them, with no word of which the desk made. The gone one is where the window was left.
  const saved = `${JSON.stringify({ version: 1, installId: 'one', preferences: {},
    workspaces: [gone, present, mine, app].map((path, index) => ({ path, name: path, lastOpenedAt: 4 - index, id: `${index}` })) }, null, 2)}\n`
  await writeFile(file, saved)
  const kernel = new ExtensionKernel()
  const host = new Host({ state: new StateStore(file), logger: silent, extensions: kernel, catalogRefreshMs: 0 })
  host.register(new FakeRuntime())
  t.after(async () => { await host.dispose(); await kernel.dispose() })
  await host.start()

  const listed = await host.call('workspace/recent', {})
  assert.deepEqual(listed.map(entry => [entry.path, entry.deskWorktree === true]),
    [[gone, true], [present, true], [mine, false], [app, false]])
  assert.equal(await readFile(file, 'utf8'), saved, 'reading the list writes nothing')

  // The window is told the same of the folder it opens.
  assert.equal((await host.call('workspace/open', { path: present })).deskWorktree, true)
  assert.equal((await host.call('workspace/open', { path: mine })).deskWorktree, undefined)
  assert.doesNotMatch(await readFile(file, 'utf8'), /deskWorktree/, 'worked out as the list is read, never saved')
})

test('a folder the person added with Open Folder is their project, also among the desk’s worktrees', async t => {
  const dir = await realpath(tempDir('hd-desk-added-'))
  const made = join(dir, 'worktrees', 'app-0123456789')
  const [inside, chat, outside, target] = [join(made, 'mine'), join(made, 'say-goodbye'), join(dir, 'app'), join(made, 'reached')]
  for (const path of [inside, chat, outside, target]) await mkdir(path, { recursive: true })
  // A link in there to a folder of the person's, and one of theirs that leads in there.
  const [linkedOut, linkedIn] = [join(made, 'linked-out'), join(dir, 'linked-in')]
  await symlink(outside, linkedOut)
  await symlink(target, linkedIn)
  const file = join(dir, 'state.json')
  const kernel = new ExtensionKernel()
  const host = new Host({ state: new StateStore(file), logger: silent, extensions: kernel, catalogRefreshMs: 0 })
  host.register(new FakeRuntime())
  t.after(async () => { await host.dispose(); await kernel.dispose() })
  await host.start()

  for (const path of [inside, linkedOut, linkedIn]) {
    assert.equal((await host.call('workspace/open', { path, chosen: true, added: true })).deskWorktree, undefined, path)
  }
  // Opened again from a list, or for a chat, it is still the one they added.
  const again = await host.call('workspace/open', { path: inside })
  assert.deepEqual([again.added, again.deskWorktree], [true, undefined])
  // A chat's own worktree, opened for its chat, is not.
  assert.equal((await host.call('workspace/open', { path: chat })).deskWorktree, true)

  const listed = await host.call('workspace/recent', {})
  assert.deepEqual(listed.map(entry => [entry.path, entry.deskWorktree === true]),
    [[chat, true], [inside, false], [linkedIn, false], [linkedOut, false]])
})

test('a folder the person added there is counted and kept as a project', async t => {
  const dir = await realpath(tempDir('hd-desk-added-kept-'))
  const made = join(dir, 'worktrees', 'app-0123456789')
  const mine = join(made, 'mine')
  const file = join(dir, 'state.json')
  const store = new StateStore(file)
  await store.load()
  await store.touchWorkspace({ path: mine, name: 'mine', lastOpenedAt: 1, added: true })
  for (let index = 0; index < 60; index += 1) await store.touchWorkspace({ path: join(made, `chat-${index}`), name: 'chat', lastOpenedAt: 2 + index })
  assert.ok(store.state.workspaces.some(entry => entry.path === mine), 'sixty chats do not push it out')

  // Not there at this start: it is still on the list, and says so when it is opened.
  const next = new StateStore(file)
  await next.load()
  assert.ok(next.state.workspaces.some(entry => entry.path === mine))
})

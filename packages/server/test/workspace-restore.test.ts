import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, realpath, rmdir, symlink, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { parseClientMessage, type WorkspaceFolderBinding } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { readWorkspaceFolder } from '../src/workspace.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

async function desk(t: TestContext, picked?: () => string) {
  const dir = await realpath(tempDir('hd-workspace-restore-'))
  const state = new StateStore(join(dir, 'state.json'))
  const kernel = new ExtensionKernel()
  const scopes: Parameters<ExtensionKernel['setWorkspace']>[0][] = []
  const setWorkspace = kernel.setWorkspace.bind(kernel)
  kernel.setWorkspace = scope => { scopes.push(scope); setWorkspace(scope) }
  const host = new Host({ state, logger: silent, extensions: kernel, catalogRefreshMs: 0, ...(picked ? { pickDirectory: async () => picked() } : {}) })
  const runtime = new FakeRuntime()
  host.register(runtime)
  t.after(async () => { await host.dispose(); await kernel.dispose() })
  await host.start()
  const makeFolder = async (name: string) => {
    const path = join(dir, name)
    await mkdir(path)
    return path
  }
  const open = (path: string) => host.call('workspace/open', { path })
  const restore = (expectedFolder: WorkspaceFolderBinding) => {
    const params = { path: expectedFolder.path, expectedFolder, restore: true as const }
    const request = parseClientMessage({ id: 1, method: 'workspace/open', params })
    return host.call('workspace/open', request.params as typeof params)
  }
  const fill = async () => {
    for (let i = 0; i < 49; i += 1) {
      const name = `project-${i}`
      await state.touchWorkspace({ path: join(dir, name), name, lastOpenedAt: Date.now() })
    }
  }
  return { host, state, dir, makeFolder, open, restore, fill,
    scope: () => scopes.at(-1),
    recent: async () => (await host.call('workspace/recent', {})).map(entry => entry.path),
    newChat: () => host.call('session/create', { runtime: runtime.info.id, options: {} }),
  }
}

test('restoring the window leaves a removed project out of recents until it is opened again', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  const other = await d.makeFolder('other')
  const folder = await readWorkspaceFolder(project)
  await d.open(project)
  await d.host.call('workspace/forget', { path: project })
  await d.open(other)
  await d.restore(folder)
  assert.deepEqual(await d.recent(), [other])
  assert.equal(d.scope()?.real, other)

  await d.open(project)
  await d.open(other)
  await d.restore(folder)
  assert.deepEqual(await d.recent(), [project, other])
  assert.equal(d.scope()?.real, project)
})

test('only a folder the person added says so, until they remove it', async t => {
  let choice = ''
  const d = await desk(t, () => choice)
  const [site, notes, chat] = [await d.makeFolder('site'), await d.makeFolder('notes'), await d.makeFolder('chat')]
  const added = async () => (await d.host.call('workspace/recent', {})).filter(entry => entry.added).map(entry => entry.path).sort()
  const add = { path: site, added: true as const }
  await d.host.call('workspace/open', parseClientMessage({ id: 1, method: 'workspace/open', params: add }).params as typeof add)
  choice = notes
  await d.host.call('workspace/pick', {})
  // As the window opens a chat's folder, and comes back to a project it has.
  await d.open(chat)
  await d.open(site)
  assert.deepEqual(await added(), [notes, site])
  await d.host.call('workspace/forget', { path: site })
  await d.open(site)
  assert.deepEqual(await added(), [notes])
})

test('a saved folder says which repository it is a clone of, as it did when it was opened', async t => {
  const d = await desk(t)
  const [first, second, plain] = [await d.makeFolder('site'), await d.makeFolder('site-2'), await d.makeFolder('plain')]
  for (const path of [first, second]) {
    execFileSync('git', ['init', '-q'], { cwd: path })
    execFileSync('git', ['remote', 'add', 'origin', 'https://example.com/acme/site.git'], { cwd: path })
  }
  for (const path of [first, second, plain]) await d.open(path)
  const saved = await d.host.call('workspace/recent', {})
  assert.deepEqual(saved.map(entry => [entry.path, entry.repo ?? null]), [[plain, null],
    ...[second, first].map(path => [path, { root: path, worktree: false, origin: 'example.com/acme/site' }])])
})

test('restoring a removed project is silent even if its directory is gone', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  const other = await d.makeFolder('other')
  const folder = await readWorkspaceFolder(project)
  await d.open(project)
  await d.host.call('workspace/forget', { path: project })
  await d.open(other)
  await rmdir(project)
  await assert.doesNotReject(d.restore(folder))
})

test('restoring an evicted project puts the host back on it', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  await d.open(project)
  await d.fill()
  const other = await d.makeFolder('other')
  await d.open(other)
  const recent = await d.recent()
  assert.equal(recent.length, 50)
  assert.ok(!recent.includes(project))
  await d.restore(await readWorkspaceFolder(project))
  assert.equal((await d.recent())[0], project)
  assert.equal(d.scope()?.real, project)
})

test('restoring an earlier chat puts the host back on its folder', async t => {
  const d = await desk(t)
  const first = (await d.newChat()).cwd
  await d.open(first)
  const second = (await d.newChat()).cwd
  await d.open(second)
  assert.deepEqual(await d.recent(), [second])
  await d.restore(await readWorkspaceFolder(first))
  assert.deepEqual(await d.recent(), [first])
  assert.equal(d.scope()?.real, first)
})

test('restoring a linked project retains its spelling and uses the captured directory', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  const other = await d.makeFolder('other')
  const link = join(d.dir, 'chosen')
  await symlink(project, link, 'dir')
  await d.open(link)
  const folder = await readWorkspaceFolder(project)
  await d.open(other)
  await unlink(link)
  await symlink(other, link, 'dir')
  await d.restore(folder)
  assert.deepEqual(await d.recent(), [link, other])
  assert.equal(d.scope()?.root, project)
  assert.equal(d.scope()?.real, project)

  await d.host.call('workspace/forget', { path: link })
  await d.open(other)
  await d.restore(folder)
  assert.deepEqual(await d.recent(), [other])
  assert.equal(d.scope()?.real, other)
})

test('a project removed after it fell off the list stays removed, under a link too', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  const linked = await d.makeFolder('linked')
  const other = await d.makeFolder('other')
  const link = join(d.dir, 'chosen')
  await symlink(linked, link, 'dir')
  await d.open(project)
  await d.open(link)
  await d.fill()
  await d.open(other)
  await d.open(await d.makeFolder('another'))
  const before = await d.recent()
  assert.ok(!before.includes(project) && !before.includes(link))
  for (const [listed, folder] of [[project, project], [link, linked]] as const) {
    await d.host.call('workspace/forget', { path: listed })
    await d.open(other)
    await d.restore(await readWorkspaceFolder(folder))
    const recent = await d.recent()
    assert.equal(recent[0], other)
    assert.ok(!recent.includes(listed) && !recent.includes(folder))
    assert.equal(d.scope()?.real, other)
  }
})

test('a project removed while its restore is still reading keeps the host where it is', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  const other = await d.makeFolder('other')
  await d.open(project)
  await d.open(other)
  const touch = d.state.touchWorkspace.bind(d.state)
  d.state.touchWorkspace = async record => {
    const list = await touch(record)
    await d.host.call('workspace/forget', { path: project })
    return list
  }
  await d.restore(await readWorkspaceFolder(project))
  assert.deepEqual(await d.recent(), [other])
  assert.equal(d.scope()?.real, other)
})

test('a folder listed under two names is removed only with the last of them', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  const other = await d.makeFolder('other')
  const link = join(d.dir, 'chosen')
  await symlink(project, link, 'dir')
  await d.open(project)
  await d.open(link)
  const folder = await readWorkspaceFolder(project)
  assert.deepEqual(await d.recent(), [link, project])

  await d.host.call('workspace/forget', { path: project })
  await d.open(other)
  await d.restore(folder)
  assert.deepEqual(await d.recent(), [link, other])
  assert.equal(d.scope()?.real, project)

  await d.host.call('workspace/forget', { path: link })
  await d.open(other)
  await d.restore(folder)
  assert.deepEqual(await d.recent(), [other])
  assert.equal(d.scope()?.real, other)
})

test('a linked project that fell off the list comes back under its own name', async t => {
  const d = await desk(t)
  const project = await d.makeFolder('project')
  const link = join(d.dir, 'chosen')
  await symlink(project, link, 'dir')
  await d.open(link)
  await d.fill()
  await d.open(await d.makeFolder('other'))
  assert.ok(!(await d.recent()).includes(link))
  await d.restore(await readWorkspaceFolder(project))
  const recent = await d.recent()
  assert.equal(recent[0], link)
  assert.ok(!recent.includes(project))
  assert.equal(d.scope()?.real, project)
})

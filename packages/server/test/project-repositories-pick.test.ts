import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { Host, type DirectoryPickOptions } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'

type After = { after: (fn: () => unknown) => void }

/**
 * A started host with `acme`, an ordinary folder, open as its project, and a native folder picker that answers what the
 * test says (`answer`, null for "cancelled") and remembers how each dialog was asked for (`asked`: where to start, what to say). `picker: false` is a
 * build with no native dialog. The extension kernel is real, and the calls that re-point it at a workspace are counted.
 */
const desk = async (t: After, picker = true) => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'hd-repository-pick-')))
  const anchor = join(scratch, 'acme')
  await mkdir(anchor)
  const picks = { answer: null as string | null, asked: [] as (DirectoryPickOptions | undefined)[] }
  const kernel = new ExtensionKernel()
  const scopes: unknown[] = []
  const setWorkspace = kernel.setWorkspace.bind(kernel)
  kernel.setWorkspace = state => { scopes.push(state); setWorkspace(state) }
  const host = new Host({
    state: new StateStore(join(scratch, 'state.json')), logger: silent, version: 'test', extensions: kernel,
    ...(picker ? { pickDirectory: async (options?: DirectoryPickOptions) => { picks.asked.push(options); return picks.answer } } : {}),
  })
  host.register(new FakeRuntime())
  await host.start()
  // Hooks run in the order they were given: the host stops writing before its folder goes.
  t.after(async () => { await host.dispose(); await kernel.dispose() })
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await host.call('workspace/open', { path: anchor })
  return { host, anchor, scratch, picks, scopes }
}

test('the picked folder is returned as it really is, and nothing is opened, remembered or linked by picking it', async t => {
  const { host, anchor, picks, scopes } = await desk(t)
  const outside = await makeRepo()
  await outside.git('commit', '--allow-empty', '-m', 'Initial fixture')
  const recent = await host.call('workspace/recent', {})
  const read = await host.call('workspace/repositories/read', { root: anchor })
  const scoped = scopes.length
  assert.equal(recent.length, 1)

  picks.answer = outside.dir
  assert.deepEqual(await host.call('workspace/repositories/pick', { root: anchor }), { path: await realpath(outside.dir) })
  // The dialog opened in the project's folder, and says what it is for.
  assert.deepEqual(picks.asked, [{ start: anchor, title: 'Choose a repository to link', buttonLabel: 'Link' }])

  // Not opened: the recent list is what it was, the plugins' scope was not moved, and the folder is still outside every
  // open workspace, so Git will not read it. Not linked either: that is what `set` is for.
  assert.deepEqual(await host.call('workspace/recent', {}), recent)
  assert.equal(scopes.length, scoped)
  await assert.rejects(host.call('git/status', { root: outside.dir }), /outside every open workspace/)
  assert.deepEqual(await host.call('workspace/repositories/read', { root: anchor }), read)

  // The same folder through a link: the answer is where it really is, so it can be compared with what is linked.
  const link = join(await realpath(join(anchor, '..')), 'link-to-repo')
  await symlink(outside.dir, link, 'dir')
  picks.answer = link
  assert.deepEqual(await host.call('workspace/repositories/pick', { root: anchor }), { path: await realpath(outside.dir) })
})

test('a cancelled dialog answers null and changes nothing', async t => {
  const { host, anchor, picks, scopes } = await desk(t)
  const recent = await host.call('workspace/recent', {})
  const scoped = scopes.length
  picks.answer = null
  assert.equal(await host.call('workspace/repositories/pick', { root: anchor }), null)
  assert.equal(picks.asked.length, 1)
  assert.deepEqual(await host.call('workspace/recent', {}), recent)
  assert.equal(scopes.length, scoped)
})

test('a build with no native dialog says so', async t => {
  const { host, anchor } = await desk(t, false)
  await assert.rejects(host.call('workspace/repositories/pick', { root: anchor }), { message: 'A native directory picker is not available in this build.' })
})

test('the host is the boundary: a relative answer from the dialog is refused, as workspace/pick refuses it', async t => {
  const { host, anchor, picks } = await desk(t)
  picks.answer = 'relative/folder'
  await assert.rejects(host.call('workspace/repositories/pick', { root: anchor }), { message: 'relative/folder is not an absolute path.' })
})

test('a folder that is not an open project is refused before any dialog is shown', async t => {
  const { host, scratch, picks } = await desk(t)
  const stranger = join(scratch, 'stranger')
  await mkdir(stranger)
  picks.answer = stranger
  await assert.rejects(host.call('workspace/repositories/pick', { root: stranger }), /outside every open workspace/)
  assert.deepEqual(picks.asked, [])
})

test('workspace/pick still opens what it picks', async t => {
  const { host, scratch, picks, scopes } = await desk(t)
  const other = join(scratch, 'other')
  await mkdir(other)
  const scoped = scopes.length
  picks.answer = other
  assert.equal((await host.call('workspace/pick', {}))?.path, other)
  // Its dialog is the one it always was: no folder to start in, and the words of opening a project.
  assert.deepEqual(picks.asked, [undefined])
  assert.equal((await host.call('workspace/recent', {})).some(entry => entry.path === other), true)
  assert.equal(scopes.length, scoped + 1)
})

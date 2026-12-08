import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'

/** A started host with `acme`, an ordinary folder, open as its project. */
const desk = async (t: { after: (fn: () => unknown) => void }) => {
  const scratch = await mkdtemp(join(tmpdir(), 'hd-linked-roots-'))
  const anchor = join(scratch, 'acme')
  await mkdir(anchor)
  const host = new Host({ state: new StateStore(join(scratch, 'state.json')), logger: silent, version: 'test' })
  host.register(new FakeRuntime())
  await host.start()
  // Hooks run in the order they were given: the host stops writing before its folder goes.
  t.after(() => host.dispose())
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await host.call('workspace/open', { path: anchor })
  return { host, anchor }
}

test('a linked repository outside the project folder becomes an open root once linked, and stops being one when the project is forgotten', async t => {
  const { host, anchor } = await desk(t)
  const outside = await makeRepo()
  await outside.git('commit', '--allow-empty', '-m', 'Initial fixture')
  await assert.rejects(host.call('git/status', { root: outside.dir }), /outside every open workspace/)
  await host.call('workspace/repositories/set', { root: anchor, paths: [outside.dir] })
  const status = await host.call('git/status', { root: outside.dir })
  assert.ok(status)
  // The link belongs to the project the person opened: forget the project and its repositories are closed again.
  await host.call('workspace/forget', { path: anchor })
  await assert.rejects(host.call('git/status', { root: outside.dir }), /outside every open workspace/)
})

test('a linked repository does not vouch for links recorded under its own path', async t => {
  const { host, anchor } = await desk(t)
  const linked = await makeRepo(), stranger = await makeRepo()
  await host.call('workspace/repositories/set', { root: anchor, paths: [linked.dir] })
  assert.ok(await host.call('git/status', { root: linked.dir }))
  // The person can name an open root here, and a linked repository is one; it is still not a project the person opened.
  await host.call('workspace/repositories/set', { root: linked.dir, paths: [stranger.dir] })
  await assert.rejects(host.call('git/status', { root: stranger.dir }), /outside every open workspace/)
})

test('a linked repository replaced by a link to the folder that holds it is no longer an open root', async t => {
  const { host, anchor } = await desk(t)
  const outside = await makeRepo()
  await outside.git('commit', '--allow-empty', '-m', 'Initial fixture')
  await host.call('workspace/repositories/set', { root: anchor, paths: [outside.dir] })
  assert.ok(await host.call('git/status', { root: outside.dir }))
  // Where the repository was now leads to the folder that holds it, which looks like a repository as well: only where
  // the link leads can say that it is not the folder that was linked.
  await mkdir(join(dirname(outside.dir), '.git'))
  await rm(outside.dir, { recursive: true })
  await symlink(dirname(outside.dir), outside.dir, 'dir')
  await assert.rejects(host.call('git/status', { root: outside.dir }), /outside every open workspace/)
})

test('a linked folder that has stopped being a repository is no longer an open root', async t => {
  const { host, anchor } = await desk(t)
  const outside = await makeRepo()
  await outside.git('commit', '--allow-empty', '-m', 'Initial fixture')
  await host.call('workspace/repositories/set', { root: anchor, paths: [outside.dir] })
  assert.ok(await host.call('git/status', { root: outside.dir }))
  await rm(join(outside.dir, '.git'), { recursive: true })
  await assert.rejects(host.call('git/status', { root: outside.dir }), /outside every open workspace/)
})

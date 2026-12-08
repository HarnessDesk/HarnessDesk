import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'

/** A started host with `acme`, an ordinary folder, open as its project. */
const desk = async (t: { after: (fn: () => unknown) => void }) => {
  const scratch = await mkdtemp(join(tmpdir(), 'hd-linked-roots-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const anchor = join(scratch, 'acme')
  await mkdir(anchor)
  const host = new Host({ state: new StateStore(join(scratch, 'state.json')), logger: silent, version: 'test' })
  host.register(new FakeRuntime())
  await host.start()
  t.after(() => host.dispose())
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

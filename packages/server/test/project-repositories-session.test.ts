import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runtimeId } from '@harnessdesk/protocol'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { makeRepo } from './fixtures/provenance-repo.js'

/**
 * A started host with two runtimes that differ only in whether they take extra folders, and `acme`, an ordinary
 * folder open as a project: two repositories inside it and one outside it, all three linked. `work` holds the
 * project, and is not itself one.
 */
const desk = async (t: { after: (fn: () => unknown) => void }) => {
  const scratch = await mkdtemp(join(tmpdir(), 'hd-linked-session-'))
  const work = join(scratch, 'work')
  const anchor = join(work, 'acme')
  const web = join(anchor, 'web'), api = join(anchor, 'api')
  for (const repository of [web, api]) await mkdir(join(repository, '.git'), { recursive: true })
  const outside = await makeRepo()
  const takes = new FakeRuntime({ id: runtimeId('fake-roots'), capabilities: { workspaceRoots: true } })
  const refuses = new FakeRuntime()
  const host = new Host({ state: new StateStore(join(scratch, 'state', 'state.json')), logger: silent, version: 'test' })
  host.register(takes)
  host.register(refuses)
  await host.start()
  // Hooks run in the order they were given: the host stops writing before its folder goes.
  t.after(() => host.dispose())
  t.after(() => rm(scratch, { recursive: true, force: true }))
  await host.call('workspace/open', { path: anchor })
  await host.call('workspace/repositories/set', { root: anchor, paths: [web, api, outside.dir] })
  return { host, work, anchor, web, api, outside: outside.dir, takes, refuses }
}

test('a conversation in a project gets its linked repositories as extra roots only where the runtime accepts them', async t => {
  const { host, anchor, outside, takes, refuses } = await desk(t)
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  // The repositories inside the folder are already reachable from it, so only the one outside it is added.
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, outside])
  await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor } })
  assert.equal(refuses.lastCreateOptions?.workspaceRoots, undefined)
})

test('a folder inside the project, or reached through a link to it, belongs to the project', async t => {
  const { host, work, anchor, web, api, outside, takes } = await desk(t)
  // Opened in one of its repositories, a conversation reaches the others, and does not list its own folder twice.
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: web } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [web, api, outside])
  // The project is judged where it really is, as it was recorded: a link to it is the same project, under the
  // spelling the caller gave.
  const alias = join(work, 'alias')
  await symlink(anchor, alias, 'dir')
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: alias } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [alias, outside])
})

test('a conversation in a folder that holds the project, or in one of its linked repositories, does not pick up its links', async t => {
  const { host, work, outside, takes } = await desk(t)
  // Only the project folder, and what is inside it, carries the project's links.
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: work } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: outside } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
})

test('links count only for a project the person has open, not a forgotten one and not a linked repository given links of its own', async t => {
  const { host, anchor, outside, takes } = await desk(t)
  const stranger = await makeRepo()
  // A linked repository is an open root, so links can be recorded under it; it is still not a project the person opened.
  await host.call('workspace/repositories/set', { root: outside, paths: [stranger.dir] })
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: outside } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
  // Forgetting the project closes its repositories, and a conversation in its folder is told of none of them.
  await host.call('workspace/forget', { path: anchor })
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor } })
  assert.equal(takes.lastCreateOptions?.workspaceRoots, undefined)
})

test('folders a caller asks for stay between the working folder and the linked repositories, and nothing is listed twice', async t => {
  const { host, work, anchor, outside, takes, refuses } = await desk(t)
  const notes = join(work, 'notes')
  await host.call('session/create', { runtime: takes.info.id, options: { cwd: anchor, workspaceRoots: [notes, outside] } })
  assert.deepEqual(takes.lastCreateOptions?.workspaceRoots, [anchor, notes, outside])
  // Where nothing is added, what the caller asked for goes through as it came.
  await host.call('session/create', { runtime: refuses.info.id, options: { cwd: anchor, workspaceRoots: [notes] } })
  assert.deepEqual(refuses.lastCreateOptions?.workspaceRoots, [notes])
})

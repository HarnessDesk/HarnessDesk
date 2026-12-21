import assert from 'node:assert/strict'
import { realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { Host, StateStore } from '../src/index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const openPlainFolder = async (t: TestContext, gitScript?: string) => {
  const root = await realpath(tempDir('hd-plain-project-'))
  const bin = tempDir('hd-git-path-')
  const previous = process.env.PATH
  process.env.PATH = bin
  const runtime = new FakeRuntime()
  const host = new Host({ state: new StateStore(join(tempDir('hd-git-desk-'), 'state.json')), logger: silent, catalogRefreshMs: 0 })
  t.after(async () => {
    try { await host.dispose() } finally {
      if (previous === undefined) delete process.env.PATH
      else process.env.PATH = previous
    }
  })
  host.register(runtime)
  await host.start()
  const project = await host.call('workspace/open', { path: root })
  if (gitScript) await writeFile(join(bin, 'git'), `#!${process.execPath}\n${gitScript}\n`, { mode: 0o755 })
  return { host, root, runtime: runtime.info.id, project }
}

test('Git reads say Git is not installed when the executable is missing', async t => {
  const { host, root } = await openPlainFolder(t)
  const missing = { wireCode: 'gitNotInstalled', message: 'Git is not installed.' }
  await assert.rejects(host.call('git/status', { root }), missing)
  await assert.rejects(host.call('git/refs', { root }), missing)
})

test('a project folder can read its settings and start a conversation without Git', async t => {
  const { host, root, runtime, project } = await openPlainFolder(t)
  assert.equal(project.repo, null)
  assert.equal(project.git, null)
  assert.deepEqual(await host.call('workspace/repositories/read', { root }), {
    anchor: root, kind: 'folder', members: [], found: [], decided: false,
  })
  assert.equal((await host.call('workspace/commands/read', { root })).run ?? null, null)
  const session = await host.call('session/create', { runtime, options: { cwd: root } })
  assert.equal(session.cwd, root)
  await host.call('turn/send', { runtime, sessionId: session.id, input: [{ type: 'text', text: 'Read this folder' }] })
})

test('a Git lookup that times out still advises retrying', { skip: process.platform === 'win32' }, async t => {
  const { host, root } = await openPlainFolder(t, 'setTimeout(() => {}, 5_000)')
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms: number) => timeout(ms === 20_000 ? 300 : ms))
  const retry = { message: 'Git could not confirm which repository this folder belongs to. Try again.' }
  await assert.rejects(host.call('git/status', { root }), retry)
  await assert.rejects(host.call('git/refs', { root }), retry)
})

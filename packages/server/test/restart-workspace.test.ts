import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ExtensionKernel } from '@harnessdesk/cordis-host'
import { Host } from '../src/host.js'
import { StateStore } from '../src/state.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent } from './fixtures/harness.js'

type After = { after: (fn: () => unknown) => void }
type Scope = { root: string | null; branch: string | null; real?: string; admitted?: readonly string[] }

/** One run of the desk over `state`, recording every project plugins are pointed at. */
const run = async (state: string) => {
  const kernel = new ExtensionKernel()
  const scopes: Scope[] = []
  const setWorkspace = kernel.setWorkspace.bind(kernel)
  kernel.setWorkspace = scope => { scopes.push(scope); setWorkspace(scope) }
  const host = new Host({ state: new StateStore(state), logger: silent, version: 'test', extensions: kernel })
  host.register(new FakeRuntime())
  await host.start()
  return { host, scopes, stop: async () => { await host.dispose(); await kernel.dispose() } }
}

const scratch = async (t: After) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'hd-restart-workspace-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const project = join(dir, 'acme')
  await mkdir(project)
  const state = join(dir, 'state.json')
  const first = await run(state)
  await first.host.call('workspace/open', { path: project })
  await first.stop()
  return { dir, project, state }
}

const settled = async (scopes: readonly Scope[], ms: number) => {
  const end = Date.now() + ms
  while (!scopes.length && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 20))
}

test('a restarted desk points plugins at the project it was left on, before anything opens it again', async t => {
  const { project, state } = await scratch(t)
  const second = await run(state)
  try {
    await settled(second.scopes, 5_000)
    assert.deepEqual(second.scopes, [{ root: project, branch: null, real: project, admitted: [project, project] }])
  } finally { await second.stop() }
})

test('another folder standing where the project was is not handed to plugins', async t => {
  const { dir, project, state } = await scratch(t)
  await rename(project, join(dir, 'acme-before'))
  await mkdir(project)
  const second = await run(state)
  try {
    await settled(second.scopes, 700)
    assert.deepEqual(second.scopes, [])
  } finally { await second.stop() }
})

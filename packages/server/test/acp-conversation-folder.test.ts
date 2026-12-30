import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { isFolderGone, type SessionId } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const peer = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

async function launch(root: string, env: Record<string, string> = {}) {
  const agent = new AcpRuntime({ id: 'agent', name: 'Test agent', command: process.execPath, args: [peer],
    env: { FAKE_ACP_STORE: join(root, 'peer.json'), FAKE_ACP_OPENS: join(root, 'opens.jsonl'), ...env } })
  const host = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  host.register(agent)
  await host.start()
  return { host, runtime: agent.info.id, agent }
}

async function send({ host, runtime }: Pick<Awaited<ReturnType<typeof launch>>, 'host' | 'runtime'>, sessionId: SessionId, text: string) {
  const { turnId } = await host.call('turn/send', { runtime, sessionId, input: [{ type: 'text', text }] })
  await until(() => host.registry.get(runtime, sessionId)?.session.turns.some(turn =>
    turn.id === turnId && turn.status === 'completed') === true, 10_000, 'the completed turn')
}

async function loadedFolders(root: string, sessionId: SessionId): Promise<string[]> {
  const calls = (await readFile(join(root, 'opens.jsonl'), 'utf8')).trim().split('\n').map(line =>
    JSON.parse(line) as { method: string; sessionId: string; cwd: string })
  return calls.filter(call => call.method === 'session/load' && call.sessionId === sessionId).map(call => call.cwd)
}

for (const folder of ['retargeted alias', 'replacement directory'] as const) {
  for (const route of ['resume', 'send', 'read then resume'] as const) {
    test(`after restart an ACP ${route} uses its saved folder with a ${folder}`, async t => {
      const root = await realpath(tempDir('hd-reopen-folder-'))
      const alpha = join(root, 'Alpha'), beta = join(root, 'Beta'), alias = join(root, 'selected')
      await Promise.all([mkdir(alpha), mkdir(beta)])
      await symlink(alpha, alias, 'dir')
      let desk = await launch(root)
      t.after(() => desk.host.dispose())
      const chosen = folder === 'retargeted alias' ? alias : alpha
      const session = await desk.host.call('session/create', { runtime: desk.runtime, options: { cwd: chosen } })
      assert.equal(session.folderBinding?.path, alpha)
      assert.ok(session.folderBinding.identity)
      await send(desk, session.id, 'First turn')
      await desk.host.dispose()
      if (folder === 'retargeted alias') {
        await unlink(alias)
        await symlink(beta, alias, 'dir')
      } else {
        await rename(alpha, join(root, 'Previous'))
        await rename(beta, alpha)
      }
      desk = await launch(root)
      const address = { runtime: desk.runtime, sessionId: session.id }
      const reopen = async () => {
        if (route === 'read then resume') {
          const read = await desk.host.call('session/read', address)
          assert.equal(read.id, session.id)
        }
        if (route !== 'send') {
          const live = await desk.host.call('session/resume', address)
          assert.deepEqual(live.folderBinding, session.folderBinding)
          assert.equal(live.folderBinding?.path, alpha)
        }
        await send(desk, session.id, 'Second turn')
      }
      if (folder === 'retargeted alias') await reopen()
      else await assert.rejects(reopen(), isFolderGone)
      const loads = await loadedFolders(root, session.id)
      if (folder === 'retargeted alias') {
        assert.ok(loads.length > 0)
        assert.deepEqual([...new Set(loads)], [alpha])
      } else {
        assert.deepEqual(loads, [])
        await rename(alpha, beta)
        await rename(join(root, 'Previous'), alpha)
        await reopen()
        assert.deepEqual([...new Set(await loadedFolders(root, session.id))], [alpha])
      }
    })
  }
}

test('an already live ACP conversation takes no reply in a folder put in the place of its own, and goes on when its own is back', async t => {
  const root = await realpath(tempDir('hd-open-folder-')), project = join(root, 'project')
  await mkdir(project)
  const desk = await launch(root)
  t.after(() => desk.host.dispose())
  const session = await desk.host.call('session/create', { runtime: desk.runtime, options: { cwd: project } })
  await send(desk, session.id, 'First')
  await rename(project, join(root, 'moved'))
  await mkdir(project)
  await desk.host.call('workspace/open', { path: project })
  const active = desk.host.registry.get(desk.runtime, session.id)?.live
  assert.ok(active)
  const resumed = await desk.host.call('session/resume', { runtime: desk.runtime, sessionId: session.id })
  assert.equal(resumed.folderGone, true, 'the live handle and the replacement directory have separate identities')
  assert.equal(desk.host.registry.get(desk.runtime, session.id)?.live, active)
  await assert.rejects(send(desk, session.id, 'Not here'), isFolderGone)
  assert.equal(JSON.parse(await readFile(join(root, 'peer.json'), 'utf8'))[session.id].turns.length, 1)
  await rename(project, join(root, 'another'))
  await rename(join(root, 'moved'), project)
  await send(desk, session.id, 'Still here')
  assert.deepEqual(await loadedFolders(root, session.id), [])
})

test('reading a saved conversation does not grant a later send in a replacement folder', async t => {
  const root = await realpath(tempDir('hd-preview-folder-')), project = join(root, 'project')
  await mkdir(project)
  let desk = await launch(root)
  t.after(() => desk.host.dispose())
  const { id } = await desk.host.call('session/create', { runtime: desk.runtime, options: { cwd: project } })
  await send(desk, id, 'First')
  await desk.host.dispose()
  desk = await launch(root)
  const address = { runtime: desk.runtime, sessionId: id }
  await desk.host.call('session/read', address)
  assert.deepEqual(await loadedFolders(root, id), [project])
  assert.ok(!desk.host.registry.get(desk.runtime, id)?.live)
  await rename(project, join(root, 'original'))
  await mkdir(project)
  await assert.rejects(send(desk, id, 'Next turn'), isFolderGone)
  await assert.rejects(desk.host.call('session/resume', address), isFolderGone)
  assert.equal(JSON.parse(await readFile(join(root, 'peer.json'), 'utf8'))[id].turns.length, 1)
  await rename(project, join(root, 'another'))
  await rename(join(root, 'original'), project)
  await send(desk, id, 'Restored')
})

test('a delayed ACP worker verifies the same folder when it is ready to load', async t => {
  const root = await realpath(tempDir('hd-open-worker-')), project = join(root, 'project')
  const gate = join(root, 'ready'), entered = join(root, 'starting')
  await mkdir(project)
  let desk = await launch(root)
  t.after(async () => { await writeFile(gate, ''); await desk.host.dispose() })
  const session = await desk.host.call('session/create', { runtime: desk.runtime, options: { cwd: project } })
  await send(desk, session.id, 'First')
  await desk.host.dispose()
  await writeFile(gate, '')
  desk = await launch(root, { FAKE_ACP_NO_CLOSE: '1', FAKE_ACP_START_GATE: gate, FAKE_ACP_START_ENTERED: entered })
  await desk.agent.start()
  await unlink(gate)
  await unlink(entered)
  const reopening = desk.host.call('session/resume', { runtime: desk.runtime, sessionId: session.id })
  const rejected = assert.rejects(reopening, isFolderGone)
  await until(() => existsSync(entered), 10_000, 'the session worker to enter initialization')
  await rename(project, join(root, 'original'))
  await mkdir(project)
  await writeFile(gate, '')
  await rejected
  assert.deepEqual(await loadedFolders(root, session.id), [])
})

test('a provider-owned folder with no local binding still reopens through its runtime', async t => {
  const root = tempDir('hd-provider-folder-'), agent = new FakeRuntime()
  const host = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  host.register(agent)
  t.after(() => host.dispose())
  await host.start()
  const runtime = agent.info.id
  // Made by the agent itself: the desk starts nothing in a folder that is not there.
  const session = await agent.createSession({ cwd: join(root, 'provider-only') })
  await session.close()
  const reopened = await host.call('session/resume', { runtime, sessionId: session.id })
  assert.equal(reopened.id, session.id)
  assert.equal(reopened.folderBinding, undefined)
  await host.call('turn/send', { runtime, sessionId: session.id, input: [{ type: 'text', text: 'Continue' }] })
})

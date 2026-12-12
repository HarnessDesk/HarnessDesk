import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { SessionId } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { silent, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const peer = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=dev@example.com', ...args], { cwd, encoding: 'utf8' }).trim()

const launch = async (root: string) => {
  const agent = new AcpRuntime({ id: 'agent', name: 'Test agent', command: process.execPath, args: [peer], env: { FAKE_ACP_STORE: join(root, 'peer.json') } })
  const host = new Host({ state: new StateStore(join(root, 'state.json')), logger: silent, catalogRefreshMs: 0 })
  host.register(agent)
  await host.start()
  return { host, runtime: agent.info.id }
}

const send = async ({ host, runtime }: Awaited<ReturnType<typeof launch>>, sessionId: SessionId, text: string) => {
  const { turnId } = await host.call('turn/send', { runtime, sessionId, input: [{ type: 'text', text }] })
  await until(() => host.registry.get(runtime, sessionId)?.session.turns.some(turn => turn.id === turnId && turn.status === 'completed') === true, 10_000, 'the completed turn')
}

test('the first real send records the commit it started on, and a commit made afterwards does not move it', async t => {
  const root = realpathSync(tempDir('hd-review-send-'))
  const project = join(root, 'project')
  execFileSync('mkdir', [project])
  git(project, 'init', '-q', '-b', 'main')
  writeFileSync(join(project, 'a.txt'), 'one\n')
  git(project, 'add', '-A')
  git(project, 'commit', '-q', '-m', 'One')
  const first = git(project, 'rev-parse', 'HEAD')
  const desk = await launch(root)
  t.after(() => desk.host.dispose())
  const { id } = await desk.host.call('session/create', { runtime: desk.runtime, options: { cwd: project } })
  const address = { runtime: desk.runtime, sessionId: id }
  await send(desk, id, 'First')
  writeFileSync(join(project, 'b.txt'), 'two\n')
  git(project, 'add', '-A')
  git(project, 'commit', '-q', '-m', 'Two')
  await send(desk, id, 'Second')
  assert.deepEqual(await desk.host.call('session/reviewBase', address), { sha: first, source: 'recorded' })
})

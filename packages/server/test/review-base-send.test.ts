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

test('a review can be narrowed to what is new since the person’s last message, and the desk’s own request moves nothing', async t => {
  const root = realpathSync(tempDir('hd-review-since-'))
  const project = join(root, 'project')
  execFileSync('mkdir', [project])
  git(project, 'init', '-q', '-b', 'main')
  writeFileSync(join(project, 'a.txt'), 'one\n')
  git(project, 'add', '-A')
  git(project, 'commit', '-q', '-m', 'One')
  const desk = await launch(root)
  t.after(() => desk.host.dispose())
  const { id } = await desk.host.call('session/create', { runtime: desk.runtime, options: { cwd: project } })
  const address = { runtime: desk.runtime, sessionId: id }
  const answer = (file: string, subject: string) => {
    writeFileSync(join(project, file), `${file}\n`)
    git(project, 'add', '-A')
    git(project, 'commit', '-q', '-m', subject)
  }
  const files = async () => {
    const { since } = await desk.host.call('session/reviewSince', address)
    return since?.state === 'new' ? [...since.diff.matchAll(/^diff --git a\/(.+) b\//gm)].map(found => found[1]) : since
  }
  await send(desk, id, 'First')
  answer('b.txt', 'First answer')
  assert.equal(await files(), null, 'the first message has nothing before it')
  await send(desk, id, 'Please also write c')
  answer('c.txt', 'Second answer')
  assert.deepEqual(await files(), ['c.txt'])
  const parts = await desk.host.call('session/reviewParts', address)
  assert.equal(parts.started, true)
  assert.equal(parts.marked, true)
  assert.equal(parts.shared, true, 'a folder anybody can commit in')
  const [second] = parts.commits
  assert.deepEqual(await desk.host.call('session/reviewCommit', { ...address, sha: second!.sha }), { standing: 'own' })
  assert.deepEqual(parts.commits.map(one => one.subject), ['Second answer', 'First answer'])
  const { change } = await desk.host.call('walkthrough/read', { ...address, staged: false })
  await desk.host.call('walkthrough/write', { ...address, staged: false, change: change! })
  await until(() => desk.host.registry.get(desk.runtime, id)?.session.turns.length === 3 && desk.host.registry.get(desk.runtime, id)?.session.turns.at(-1)?.status === 'completed', 10_000, 'the walkthrough’s turn')
  assert.deepEqual(await files(), ['c.txt'])
  // A message that waited is the person's all the same, and counts from the press: what was done until it went is new.
  await desk.host.call('turn/queue', { ...address, input: [{ type: 'text', text: 'And d' }], sendAt: Date.now() + 2_500 })
  await new Promise(resolve => setTimeout(resolve, 500))
  answer('d.txt', 'While it waited')
  await until(() => desk.host.registry.get(desk.runtime, id)?.session.turns.length === 4 && desk.host.registry.get(desk.runtime, id)?.session.turns.at(-1)?.status === 'completed', 10_000, 'the queued turn')
  assert.deepEqual(await files(), ['d.txt'])
})

test('a message that waits behind a running turn changes nothing until it goes, and nothing once it is taken back', async t => {
  const root = realpathSync(tempDir('hd-review-steer-'))
  const project = join(root, 'project')
  execFileSync('mkdir', [project])
  git(project, 'init', '-q', '-b', 'main')
  writeFileSync(join(project, 'a.txt'), 'one\n')
  git(project, 'add', '-A')
  git(project, 'commit', '-q', '-m', 'One')
  const desk = await launch(root)
  t.after(() => desk.host.dispose())
  const { id } = await desk.host.call('session/create', { runtime: desk.runtime, options: { cwd: project } })
  const address = { runtime: desk.runtime, sessionId: id }
  await send(desk, id, 'First')
  writeFileSync(join(project, 'b.txt'), 'two\n')
  await desk.host.call('turn/send', { ...address, input: [{ type: 'text', text: 'slow' }] })
  await until(() => desk.host.registry.get(desk.runtime, id)?.running.size === 1, 10_000, 'the running turn')
  const before = (await desk.host.call('session/reviewSince', address)).message
  const { queuedId } = await desk.host.call('turn/queue', { ...address, input: [{ type: 'text', text: 'And this' }] })
  assert.ok(queuedId)
  assert.equal((await desk.host.call('session/reviewSince', address)).message, before, 'it waits, so the one before is still the last')
  await desk.host.call('turn/queue/cancel', { ...address, id: queuedId })
  assert.equal((await desk.host.call('session/reviewSince', address)).message, before)
})

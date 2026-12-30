/**
 * What waits in a chat whose agent rests, or was not started yet: its time comes, or the person lets it go. The agent runs
 * behind its real adapter, which says that it is starting on every start, as each of them does.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { RuntimeHealth, SessionId } from '@harnessdesk/protocol'

import { Host, Logger, StateStore } from '../src/index.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const until = async (what: () => string, ready: () => boolean | Promise<boolean>): Promise<void> => {
  for (const end = Date.now() + 8_000; !(await ready()); await new Promise(resolve => setTimeout(resolve, 10))) assert.ok(Date.now() < end, `waited too long for ${what()}`)
}

const desk = async (t: TestContext, at?: string) => {
  const dir = at ?? await mkdtemp(join(tmpdir(), 'hd-rested-queue-')), ranOn = join(dir, 'ran-on.jsonl')
  const runtime = new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_RAN_ON: ranOn } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')), catalogRefreshMs: 0, idleStopMs: 200, sessionRestMs: 100 })
  host.register(runtime)
  const states: RuntimeHealth['state'][] = []
  runtime.onHealthChange(health => { states.push(health.state) })
  await host.start()
  t.after(async () => { await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) })
  const ran = async (): Promise<string[]> => (await readFile(ranOn, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => (JSON.parse(line) as { text: string }).text)
  const queue = (id: SessionId) => host.registry.get(runtime.info.id, id)?.queue
  const rests = (id: SessionId) => until(() => `the agent to rest: ${runtime.health().state}`, () => runtime.health().state === 'idle' && !host.registry.get(runtime.info.id, id)?.live)
  return { dir, host, runtime, states, ran, queue, rests }
}

/** A chat with one answered message, and `words` set for `ahead` ms from now. */
const chatWith = async (at: Awaited<ReturnType<typeof desk>>, words: string, ahead: number) => {
  const { id } = await at.host.call('session/create', { runtime: at.runtime.info.id, options: { cwd: at.dir } })
  const chat = { runtime: at.runtime.info.id, sessionId: id }
  await at.host.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until(() => 'the reply', () => at.host.registry.get(chat.runtime, id)!.session.turns.some(turn => turn.status === 'completed'))
  const { queuedId } = await at.host.call('turn/queue', { ...chat, input: [{ type: 'text', text: words }], sendAt: Date.now() + ahead })
  return { chat, queuedId: queuedId! }
}

test('a message set for later wakes its agent from a rest and goes at its time', async t => {
  const at = await desk(t), { chat } = await chatWith(at, 'at its time', 2_000)
  await at.rests(chat.sessionId)
  at.states.length = 0
  await until(() => `the message to go: ${JSON.stringify(at.queue(chat.sessionId))}`, async () => (await at.ran()).length === 2)
  assert.deepEqual([await at.ran(), at.states.slice(0, 2)], [['one', 'at its time'], ['starting', 'ready']])
})

test('a message set for later goes at its time after the app was opened again, with nobody in its chat', async t => {
  const first = await desk(t), { chat } = await chatWith(first, 'at its time', 2_500)
  await first.host.dispose()
  const second = await desk(t, first.dir)
  await until(() => `the message to go: ${JSON.stringify(second.queue(chat.sessionId))}`, async () => (await second.ran()).length === 2)
  assert.deepEqual(await second.ran(), ['one', 'at its time'])
})

for (const press of ['turn/queue/flush', 'turn/queue/now'] as const) test(`${press} lets a held message go also when its agent is not up`, async t => {
  const first = await desk(t), { chat, queuedId } = await chatWith(first, 'held', 50)
  // Quit before the time, opened again after it: the message waits for the person.
  await first.host.dispose()
  await new Promise(resolve => setTimeout(resolve, 100))
  const second = await desk(t, first.dir)
  await until(() => `the agent to stop: ${second.runtime.health().state}`, () => second.runtime.stopForIdle())
  assert.equal(second.runtime.health().state, 'idle')
  assert.equal(second.queue(chat.sessionId)?.status, 'paused')
  await (press === 'turn/queue/now' ? second.host.call(press, { ...chat, id: queuedId }) : second.host.call(press, chat))
  await until(() => `the message to go: ${JSON.stringify(second.queue(chat.sessionId))}`, async () => (await second.ran()).length === 2)
  assert.deepEqual([await second.ran(), second.queue(chat.sessionId)?.messages], [['one', 'held'], []])
})

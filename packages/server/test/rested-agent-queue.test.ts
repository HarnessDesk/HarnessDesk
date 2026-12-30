/**
 * What waits in a chat whose agent rests, or was not started yet: its time comes, or the person lets it go. The agent runs
 * behind its real adapter, which says that it is starting on every start, as each of them does.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { runtimeId, type AgentRuntime, type RuntimeHealth, type SessionId } from '@harnessdesk/protocol'

import { Host, Logger, StateStore } from '../src/index.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const CODEX = fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))
const until = async (what: () => string, ready: () => boolean | Promise<boolean>): Promise<void> => {
  for (const end = Date.now() + 8_000; !(await ready()); await new Promise(resolve => setTimeout(resolve, 10))) assert.ok(Date.now() < end, `waited too long for ${what()}`)
}

/** An agent, and what it was asked so far. The scripted Codex keeps no words: each turn it began counts as one. */
interface Agent { readonly runtime: AgentRuntime; ran(): Promise<string[]> }
const lines = async (file: string): Promise<string[]> => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean)
const reader = async (dir: string): Promise<Agent> => {
  const ranOn = join(dir, 'ran-on.jsonl'), start = join(dir, 'agent.mjs')
  // While `broken` is there, the agent ends as it starts.
  await writeFile(start, `import { existsSync } from 'node:fs'\nif (existsSync(${JSON.stringify(join(dir, 'broken'))})) process.exit(1)\nprocess.argv[1] = ${JSON.stringify(PEER)}\nawait import(${JSON.stringify(pathToFileURL(PEER).href)})\n`)
  return { runtime: new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [start], env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_RAN_ON: ranOn } }),
    ran: async () => (await lines(ranOn)).map(line => (JSON.parse(line) as { text: string }).text) }
}
const codex = async (dir: string): Promise<Agent> => ({
  runtime: new CodexRuntime({ id: runtimeId('codex'), codexHome: join(dir, 'codex-home'), binaryPath: CODEX, env: { FAKE_CODEX_COMPLETE_ON_START: '1', FAKE_CODEX_CALLS: join(dir, 'calls.txt') } }),
  ran: async () => (await lines(join(dir, 'calls.txt'))).filter(method => method === 'turn/start'),
})

const desk = async (t: TestContext, at?: string, agent = reader) => {
  const dir = at ?? await mkdtemp(join(tmpdir(), 'hd-rested-queue-')), { runtime, ran } = await agent(dir)
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')), catalogRefreshMs: 0, idleStopMs: 200, sessionRestMs: 100 })
  host.register(runtime)
  const states: RuntimeHealth['state'][] = []
  runtime.onHealthChange(health => { states.push(health.state) })
  await host.start()
  t.after(async () => { await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) })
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

test('a message set for later wakes a rested Codex and goes at its time', async t => {
  const at = await desk(t, undefined, codex), { chat } = await chatWith(at, 'at its time', 2_000)
  await at.rests(chat.sessionId)
  at.states.length = 0
  await until(() => `the message to go: ${JSON.stringify(at.queue(chat.sessionId))}`, async () => (await at.ran()).length === 2)
  assert.deepEqual([at.states.slice(0, 2), at.queue(chat.sessionId)?.messages], [['starting', 'ready'], []])
})

test('two chats of one rested agent, due in the same moment: each message goes, once', async t => {
  const at = await desk(t), sendAt = Date.now() + 3_500, chats: Awaited<ReturnType<typeof chatWith>>['chat'][] = []
  for (const words of ['for the first', 'for the second']) chats.push((await chatWith(at, words, sendAt - Date.now())).chat)
  for (const chat of chats) await at.rests(chat.sessionId)
  assert.ok(Date.now() < sendAt, 'both rest before the time')
  await until(() => `both to go: ${JSON.stringify(chats.map(chat => at.queue(chat.sessionId)))}`, async () => (await at.ran()).length === 4)
  await at.rests(chats[0]!.sessionId)
  assert.deepEqual((await at.ran()).slice(2).sort(), ['for the first', 'for the second'])
  assert.deepEqual(chats.map(chat => at.queue(chat.sessionId)?.messages), [[], []])
})

test('a message set for later is held where its agent ends as it starts, says why, and goes once the person asks', async t => {
  const at = await desk(t), { chat, queuedId } = await chatWith(at, 'at its time', 2_000)
  await at.rests(chat.sessionId)
  await writeFile(join(at.dir, 'broken'), '')
  await until(() => `the hold: ${JSON.stringify(at.queue(chat.sessionId))}`, () => at.queue(chat.sessionId)?.status === 'paused')
  const held = at.queue(chat.sessionId)!
  assert.deepEqual([await at.ran(), held.messages.map(message => message.id)], [['one'], [queuedId]])
  assert.match(held.reason ?? '', /^Reader is not running: /)
  await rm(join(at.dir, 'broken'))
  await at.host.call('turn/queue/now', { ...chat, id: queuedId })
  await until(() => `the message to go: ${JSON.stringify(at.queue(chat.sessionId))}`, async () => (await at.ran()).length === 2)
  assert.deepEqual([await at.ran(), at.queue(chat.sessionId)?.messages], [['one', 'at its time'], []])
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
  await until(() => `the agent to stop: ${second.runtime.health().state}`, () => second.runtime.stopForIdle!())
  assert.equal(second.runtime.health().state, 'idle')
  assert.equal(second.queue(chat.sessionId)?.status, 'paused')
  await (press === 'turn/queue/now' ? second.host.call(press, { ...chat, id: queuedId }) : second.host.call(press, chat))
  await until(() => `the message to go: ${JSON.stringify(second.queue(chat.sessionId))}`, async () => (await second.ran()).length === 2)
  assert.deepEqual([await second.ran(), second.queue(chat.sessionId)?.messages], [['one', 'held'], []])
})

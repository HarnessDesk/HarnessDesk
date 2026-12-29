/**
 * A chat keeps what the person chose for it (D118): the model, the effort and the permission mode. The scripted agent
 * answers every load with its own defaults, as an agent does that keeps none of them, and writes down what each
 * message really ran on (`FAKE_ACP_RAN_ON`), so the name on the screen and the run are checked apart.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentEvent, Session, SessionId } from '@harnessdesk/protocol'
import { Host, Logger, StateStore, serve, type HostOptions } from '../src/index.js'
import { Client } from './fixtures/harness.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const until = async (what: string, ready: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 8_000
  while (!(await ready())) {
    assert.ok(Date.now() < deadline, `waited too long for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const value = (session: Pick<Session, 'options'>, id: string) => session.options?.find(option => option.id === id)?.currentValue ?? null
/** What a window draws: the model, by both of its names, the permission mode and the effort. */
const shown = (session: Pick<Session, 'settings' | 'options'>) => ({ model: session.settings?.model ?? null, picker: value(session, 'model'), mode: value(session, 'mode'), effort: value(session, 'ponder') })
const CHOSEN = { model: 'large', picker: 'large', mode: 'terse', effort: 'long' }

const desk = async (t: TestContext, options: Partial<HostOptions> = {}, env: Record<string, string> = {}, at?: string) => {
  const dir = at ?? await mkdtemp(join(tmpdir(), 'hd-kept-model-'))
  const ranOn = join(dir, 'ran-on.jsonl')
  const runtime = new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_RAN_ON: ranOn, ...env } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 60_000, sessionRestMs: 60_000, ...options })
  host.register(runtime)
  await host.start()
  const server = await serve({ host, logger: new Logger('test', { console: false }), port: 0 })
  const client = await Client.connect(server)
  t.after(async () => { client.close(); await server.close(); await host.dispose().catch(() => {}); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) })
  const ran = async (): Promise<Array<{ sessionId: string; text: string; model: string; mode: string; options: Record<string, unknown> }>> =>
    (await readFile(ranOn, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(line => JSON.parse(line))
  const told = (id: SessionId) => client.events.filter((event): event is Extract<AgentEvent, { type: 'session/settings' | 'session/options' }> =>
    (event.type === 'session/settings' || event.type === 'session/options') && event.sessionId === id)
  return { dir, host, runtime, client, ran, told, record: (id: SessionId) => host.registry.get(runtime.info.id, id) }
}


/** A chat on the model, mode and effort the person chose, with one answered message. */
const chosen = async (at: Awaited<ReturnType<typeof desk>>) => {
  const created = await at.client.call('session/create', { runtime: at.runtime.info.id, options: { cwd: at.dir, model: 'large' } }) as Session
  const chat = { runtime: at.runtime.info.id, sessionId: created.id }
  await at.client.call('session/options/set', { ...chat, optionId: 'mode', value: 'terse' })
  await at.client.call('session/options/set', { ...chat, optionId: 'ponder', value: 'long' })
  await at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until('the reply', () => at.record(created.id)!.session.turns.some(turn => turn.status === 'completed'))
  return chat
}
const ranOn = async (at: Awaited<ReturnType<typeof desk>>) => (await at.ran()).map(one => ({ text: one.text, model: one.model, mode: one.mode, effort: one.options['ponder'] }))

test('a chat the desk let go reads as what was chosen for it, and the next message runs on that', async (t) => {
  const at = await desk(t, { sessionRestMs: 150, idleStopMs: 300 })
  const chat = await chosen(at)
  await until('the chat to be let go', () => !at.record(chat.sessionId)?.live)
  await until('the agent to stop', () => at.runtime.health().state === 'idle')
  // Somebody only looks: the agent loads the chat again and answers with its own defaults.
  assert.deepEqual(shown(await at.client.call('session/read', chat) as Session), CHOSEN)
  assert.deepEqual(shown(at.record(chat.sessionId)!.session), CHOSEN, 'and the desk holds no other word for it')
  await at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await at.ran()).length === 2)
  assert.deepEqual((await ranOn(at)).at(-1), { text: 'two', model: 'large', mode: 'terse', effort: 'long' })
})

test('after the app starts again a chat reads as the model and effort it ran on', async (t) => {
  const first = await desk(t)
  const chat = await chosen(first)
  await first.host.dispose()
  const second = await desk(t, {}, {}, first.dir)
  const read = shown(await second.client.call('session/read', chat) as Session)
  assert.deepEqual({ model: read.model, picker: read.picker, effort: read.effort }, { model: 'large', picker: 'large', effort: 'long' })
})

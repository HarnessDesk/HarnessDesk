/**
 * A chat keeps what the person chose for it (D118): the model, the effort and the permission mode. The scripted agent
 * answers every load with its own defaults, as an agent does that keeps none of them, and writes down what each
 * message really ran on (`FAKE_ACP_RAN_ON`), so the name on the screen and the run are checked apart.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import type { AgentEvent, Session, SessionId } from '@harnessdesk/protocol'
import { Host, Logger, StateStore, serve, type HostOptions } from '../src/index.js'
import { SessionIndex } from '../src/session-index.js'
import { Client, halt, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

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
/** The agent's permission list, ranked from careful to wide: default, auto_edit, yolo. */
const RANKED = { FAKE_ACP_CONFIG_MODE: '1', FAKE_ACP_MODE_RISKS: '1' }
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

test('a mode that cannot be told wider or more careful is not put back in silence after the app starts again', async (t) => {
  // The agent's two modes carry no order and no mark, and it brings the chat back on its own.
  const first = await desk(t)
  const chat = await chosen(first)
  await first.host.dispose()
  const second = await desk(t, {}, {}, first.dir)
  assert.deepEqual(shown(await second.client.call('session/read', chat) as Session), { ...CHOSEN, mode: 'chatty' }, 'the read says what the agent answered')
  await assert.rejects(second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }),
    (error: Error) => /This conversation was on Terse and Reader brought it back on Chatty\. Choose another, or send again to go on as it is\./.test(error.message))
  assert.equal((await second.ran()).length, 1)
  // Choosing that control is the answer: the message goes on what was chosen.
  await second.client.call('session/options/set', { ...chat, optionId: 'mode', value: 'terse' })
  await second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await second.ran()).length === 2)
  assert.deepEqual((await ranOn(second)).at(-1), { text: 'two', model: 'large', mode: 'terse', effort: 'long' })
})

test('what was chosen after the last message is kept when the app starts again', async (t) => {
  const first = await desk(t, {}, RANKED)
  const created = await first.client.call('session/create', { runtime: first.runtime.info.id, options: { cwd: first.dir } }) as Session
  const chat = { runtime: first.runtime.info.id, sessionId: created.id }
  await first.client.call('session/options/set', { ...chat, optionId: 'mode', value: 'yolo' })
  await first.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until('the reply', () => first.record(created.id)!.session.turns.some(turn => turn.status === 'completed'))
  await first.client.call('session/options/set', { ...chat, optionId: 'model', value: 'large' })
  await first.client.call('session/options/set', { ...chat, optionId: 'mode', value: 'default' })
  await first.client.call('session/options/set', { ...chat, optionId: 'ponder', value: 'long' })
  await first.host.dispose()
  // The agent restores the mode of its last turn, as one does that keeps it in its own record: wider than it was left.
  const second = await desk(t, {}, { ...RANKED, FAKE_ACP_LOAD_MODE: 'yolo' }, first.dir)
  assert.deepEqual(shown(await second.client.call('session/read', chat) as Session), { model: 'large', picker: 'large', mode: 'default', effort: 'long' })
  await second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await second.ran()).length === 2)
  const ran = (await second.ran()).at(-1)!
  assert.deepEqual({ model: ran.model, mode: ran.options['mode'], effort: ran.options['ponder'] }, { model: 'large', mode: 'default', effort: 'long' })
})

const leftOn = async (t: TestContext, mode: string, back: string, env: Record<string, string> = RANKED) => {
  const first = await desk(t, {}, env)
  const created = await first.client.call('session/create', { runtime: first.runtime.info.id, options: { cwd: first.dir } }) as Session
  const chat = { runtime: first.runtime.info.id, sessionId: created.id }
  await first.client.call('session/options/set', { ...chat, optionId: 'mode', value: mode })
  await first.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until('the reply', () => first.record(created.id)!.session.turns.some(turn => turn.status === 'completed'))
  assert.equal((await first.ran()).at(-1)?.options['mode'], mode)
  await first.host.dispose()
  // The agent brings the chat back on its own word for the mode, as one that restores it from its own record does.
  const second = await desk(t, {}, { ...env, FAKE_ACP_LOAD_MODE: back }, first.dir)
  const read = value(await second.client.call('session/read', chat) as Session, 'mode')
  await second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await second.ran()).length === 2)
  return { read, ran: (await second.ran()).at(-1)?.options['mode'] }
}

test('a chat its agent brings back wider than it was left is put back as careful as it was', async (t) => {
  assert.deepEqual(await leftOn(t, 'default', 'yolo'), { read: 'default', ran: 'default' })
  assert.deepEqual(await leftOn(t, 'auto_edit', 'yolo'), { read: 'auto_edit', ran: 'auto_edit' })
})

test('a chat its agent brings back more careful than the desk remembers is not made wider', async (t) => {
  assert.deepEqual(await leftOn(t, 'yolo', 'default'), { read: 'default', ran: 'default' })
  assert.deepEqual(await leftOn(t, 'yolo', 'auto_edit'), { read: 'auto_edit', ran: 'auto_edit' })
  // An agent that marks nothing itself: the adapter knows the mode that asks nothing, and the read says what the open does.
  assert.deepEqual(await leftOn(t, 'yolo', 'default', { FAKE_ACP_CONFIG_MODE: '1' }), { read: 'default', ran: 'default' })
})

test('a permission that cannot be put back holds the next message and says so', async (t) => {
  // The agent brings every chat it loads again back on its widest mode, with the control greyed.
  const at = await desk(t, { sessionRestMs: 150, idleStopMs: 300 }, { ...RANKED, FAKE_ACP_LOAD_MODE: 'yolo', FAKE_ACP_GREY_ON_LOAD: 'mode' })
  const created = await at.client.call('session/create', { runtime: at.runtime.info.id, options: { cwd: at.dir } }) as Session
  const chat = { runtime: at.runtime.info.id, sessionId: created.id }
  await at.client.call('session/options/set', { ...chat, optionId: 'mode', value: 'auto_edit' })
  await at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until('the reply', () => at.record(created.id)!.session.turns.some(turn => turn.status === 'completed'))
  await until('the chat to be let go', () => !at.record(created.id)?.live)
  await until('the agent to stop', () => at.runtime.health().state === 'idle')
  await assert.rejects(at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }),
    (error: Error) => /no longer offers the permission this conversation was on \(Auto Edit\)\. It is on YOLO now\. Choose another, or send again to go on as it is\./.test(error.message))
  assert.equal((await at.ran()).length, 1, 'nothing ran under a wider permission unseen')
  await at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await at.ran()).length === 2)
})

test('an agent that comes back without naming its permission is asked about once, not after every start of the app', async (t) => {
  const env = { FAKE_ACP_RESUME_ONLY: '1', FAKE_ACP_RESUME_NO_MODES: '1' }
  const first = await desk(t, {}, env)
  const chat = await chosen(first)
  await first.host.dispose()
  const second = await desk(t, {}, env, first.dir)
  const two = { ...chat, input: [{ type: 'text', text: 'two' }] }
  await assert.rejects(second.client.call('turn/send', two),
    (error: Error) => /Reader no longer offers the permission this conversation was on \(Terse\)\. Choose another, or send again to go on as it is\./.test(error.message))
  assert.equal((await second.ran()).length, 1, 'nothing ran on a permission nobody could name')
  await second.client.call('turn/send', two)
  await until('the second reply', () => second.record(chat.sessionId)!.session.turns.filter(turn => turn.status === 'completed').length === 2)
  await second.host.dispose()
  const third = await desk(t, {}, env, first.dir)
  await third.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'three' }] })
  await until('the third message', async () => (await third.ran()).length === 3)
})

/** A chat left on `auto_edit` that its agent brings back on its widest mode with the control greyed, after the app started again: opened, not yet sent to. */
const heldAfterRestart = async (t: TestContext, gate = false) => {
  const first = await desk(t, {}, RANKED)
  const created = await first.client.call('session/create', { runtime: first.runtime.info.id, options: { cwd: first.dir } }) as Session
  const chat = { runtime: first.runtime.info.id, sessionId: created.id }
  await first.client.call('session/options/set', { ...chat, optionId: 'mode', value: 'auto_edit' })
  await first.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until('the reply', () => first.record(created.id)!.session.turns.some(turn => turn.status === 'completed'))
  await first.host.dispose()
  const env = { ...RANKED, FAKE_ACP_LOAD_MODE: 'yolo', FAKE_ACP_GREY_ON_LOAD: 'mode', ...(gate ? { FAKE_ACP_LOAD_GATE: join(first.dir, 'gate') } : {}) }
  if (gate) await writeFile(join(first.dir, 'gate'), '')
  const second = await desk(t, {}, env, first.dir)
  assert.equal(value(await second.client.call('session/resume', chat) as Session, 'mode'), 'yolo')
  return { second, chat, env }
}
const PERMISSION_HELD = /no longer offers the permission this conversation was on \(Auto Edit\)\. It is on YOLO now\. Choose another, or send again to go on as it is\./

test('choosing a model does not settle a permission that could not be put back', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  await second.client.call('session/options/set', { ...chat, optionId: 'model', value: 'large' })
  await assert.rejects(second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }), (error: Error) => PERMISSION_HELD.test(error.message))
  assert.equal((await second.ran()).length, 1, 'nothing ran under the wider permission unseen')
})

test('a permission that could not be put back stays the one the desk keeps until the person has sent again', async (t) => {
  const { second, chat, env } = await heldAfterRestart(t)
  // Another control is set while the hold stands, and the app is quit before any message.
  await second.client.call('session/options/set', { ...chat, optionId: 'ponder', value: 'long' })
  await second.host.dispose()
  const third = await desk(t, {}, env, second.dir)
  await assert.rejects(third.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }), (error: Error) => PERMISSION_HELD.test(error.message))
  assert.equal((await third.ran()).length, 1, 'nothing ran under the wider permission unseen')
  // Sent again: the person has seen it, and the conversation goes on as it stands.
  await third.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await third.ran()).length === 2)
})

test('a mode the agent ranks nowhere is asked about, both ways, and a chat left planning comes back planning', async (t) => {
  // Marks only, no order: `auto_edit` and `plan` carry none, so neither is known to be the more careful.
  const env = { FAKE_ACP_CONFIG_MODE: '1', FAKE_ACP_MODE_PLAN: '1' }
  const back = async (mode: string, on: string) => {
    const first = await desk(t, {}, env)
    const created = await first.client.call('session/create', { runtime: first.runtime.info.id, options: { cwd: first.dir } }) as Session
    const chat = { runtime: first.runtime.info.id, sessionId: created.id }
    await first.client.call('session/options/set', { ...chat, optionId: 'mode', value: mode })
    await first.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
    await until('the reply', () => first.record(created.id)!.session.turns.some(turn => turn.status === 'completed'))
    await first.host.dispose()
    const second = await desk(t, {}, { ...env, FAKE_ACP_LOAD_MODE: on }, first.dir)
    const read = value(await second.client.call('session/read', chat) as Session, 'mode')
    const refusal = await second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }).then(() => null, (error: Error) => error.message)
    if (refusal === null) await until('the second message', async () => (await second.ran()).length === 2)
    return { read, refusal, ran: (await second.ran()).at(1)?.options['mode'] ?? null }
  }
  // Left on Auto Edit, set to Default in the agent's own window meanwhile: Auto Edit does not go over it unasked.
  const asked = await back('auto_edit', 'default')
  assert.equal(asked.read, 'default')
  assert.match(asked.refusal ?? '', /This conversation was on Auto Edit and Reader brought it back on Default\./)
  assert.equal(asked.ran, null)
  // Leaving the planning mode counts as wider: the chat stays planning, and nothing is asked.
  assert.deepEqual(await back('auto_edit', 'plan'), { read: 'plan', refusal: null, ran: 'plan' })
  // Going to it counts as not wider: a chat left planning comes back planning.
  assert.deepEqual(await back('plan', 'auto_edit'), { read: 'plan', refusal: null, ran: 'plan' })
})

test('a refresh that replaces the agent keeps every pick of a chat that was open', async (t) => {
  const at = await desk(t)
  const chat = await chosen(at)
  // Chosen after the last message, and nothing the desk writes to its file.
  await at.client.call('session/options/set', { ...chat, optionId: 'voice', value: 'pirate' })
  const answer = await at.client.call('runtime/refreshCatalog', { runtime: at.runtime.info.id }) as { refreshed: boolean; reason?: string }
  assert.equal(answer.refreshed, true, answer.reason ?? '')
  assert.equal(at.record(chat.sessionId)?.live ?? null, null, 'the handle went with the old process')
  await at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await at.ran()).length === 2)
  const ran = (await at.ran()).at(-1)!
  assert.deepEqual({ model: ran.model, mode: ran.mode, effort: ran.options['ponder'], voice: ran.options['voice'] }, { model: 'large', mode: 'terse', effort: 'long', voice: 'pirate' })
})

test('a message that waited does not pass a hold that only a typed message was told of', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  await assert.rejects(second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }), (error: Error) => PERMISSION_HELD.test(error.message))
  // A message timed for a moment later comes due by itself: nobody has said the chat may go on as it stands.
  const { queuedId } = await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 150 }) as { queuedId: string }
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(second.record(chat.sessionId)?.queue.reason ?? ''))
  assert.equal((await second.ran()).length, 1, 'nothing ran under the wider permission unseen')
  assert.ok(second.record(chat.sessionId)!.queue.messages.some(message => message.id === queuedId), 'and the message is still there')
  // Sending it from where it waits is the person's word.
  await second.client.call('turn/queue/now', { ...chat, id: queuedId })
  await until('the waiting message', async () => (await second.ran()).length === 2)
})

test('a waiting message refused for its permission is never taken off the disk', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  const { queuedId } = await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 1_000 }) as { queuedId: string }
  const save = SessionIndex.prototype.saveReplies, written: string[][] = []
  t.after(() => { SessionIndex.prototype.saveReplies = save })
  SessionIndex.prototype.saveReplies = function (...args) { written.push(args[2].messages.map(message => message.id)); return save.apply(this, args) }
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(second.record(chat.sessionId)?.queue.reason ?? ''))
  assert.ok(written.length > 0)
  assert.deepEqual(written.filter(ids => !ids.includes(queuedId)), [], 'every write still has it')
  await second.client.call('turn/queue/now', { ...chat, id: queuedId })
  await until('the waiting message', async () => (await second.ran()).length === 2)
  assert.deepEqual(written.at(-1), [], 'and it leaves as it goes')
})

const CODEX = fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))
test('a chat whose agent keeps permissions of its own comes back no wider than it was left', async (t) => {
  const home = tempDir('hd-kept-codex-')
  // After the restart the scripted agent answers a resumed thread from its configuration, not from the thread.
  const codex = (env: Record<string, string> = {}) => new CodexRuntime({ binaryPath: CODEX, codexHome: join(home, 'codex'), env: { HARNESSDESK_CODEX_PROCESS_GROUP: 'kept', ...env } })
  let rig = await start({ catalogRefreshMs: 0 }, home)
  t.after(() => stop(rig))
  let runtime = codex()
  rig.host.register(runtime)
  await rig.host.call('workspace/open', { path: home })
  const left = async (picks: Record<string, string>) => {
    const session = await rig.host.call('session/create', { runtime: runtime.info.id, options: { cwd: home } })
    const at = { runtime: session.runtime, sessionId: session.id }
    for (const [optionId, pick] of Object.entries(picks)) await rig.host.call('session/options/set', { ...at, optionId, value: pick })
    await rig.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'hello' }] })
    await until('the reply', () => rig.host.registry.get(at.runtime, at.sessionId)?.session.turns.at(-1)?.status === 'completed')
    return at
  }
  const careful = await left({ approvals: 'untrusted' }), wide = await left({ approvals: 'never' }), planning = await left({ mode: 'plan' })
  await halt(rig)
  rig = await start({ catalogRefreshMs: 0 }, home)
  runtime = codex({ FAKE_CODEX_RESUME_FROM_CONFIG: '1' })
  rig.host.register(runtime)
  const back = async (at: typeof careful, id: string) => value(await rig.host.call('session/resume', at) as Session, id)
  assert.equal(await back(careful, 'approvals'), 'untrusted', 'left more careful than the agent brings it back: put back')
  assert.equal(await back(wide, 'approvals'), 'on-request', 'left wider: it stays as careful as it came back')
  assert.equal(await back(planning, 'mode'), 'plan', 'left planning: it comes back planning')
})

test('a model the agent no longer offers is said in the chat, in the same run of the app too', async (t) => {
  // The agent greys its model control on every chat it loads again: the chosen model has no place there.
  const at = await desk(t, { sessionRestMs: 150, idleStopMs: 300 }, { FAKE_ACP_CONFIG_MODEL_ONLY: '1', FAKE_ACP_GREY_ON_LOAD: 'model' })
  const chat = await chosen(at)
  await until('the chat to be let go', () => !at.record(chat.sessionId)?.live)
  await until('the agent to stop', () => at.runtime.health().state === 'idle')
  await at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await at.ran()).length === 2)
  assert.equal((await ranOn(at)).at(-1)?.model, 'small')
  const said = at.client.events.filter(event => event.type === 'notice' && event.sessionId === chat.sessionId).map(event => event.type === 'notice' ? event.message : '')
  assert.deepEqual(said.filter(message => /no longer offers/.test(message)), ['This conversation was on large, which Reader no longer offers. It is on Small now. Choose a model to change it.'])
})

test('the person is asked once, whichever way their messages go', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  await assert.rejects(second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }), (error: Error) => PERMISSION_HELD.test(error.message))
  const { queuedId } = await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 150 }) as { queuedId: string }
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(second.record(chat.sessionId)?.queue.reason ?? ''))
  await second.client.call('turn/queue/cancel', { ...chat, id: queuedId })
  // They were told twice already. A message they type now is their word: it is not refused a third time.
  await second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] })
  await until('the second message', async () => (await second.ran()).length === 2)
})

test('a waiting message refused at Send now does not go by itself when its time comes', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  const { queuedId } = await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 1_500 }) as { queuedId: string }
  await second.client.call('turn/queue/now', { ...chat, id: queuedId }).catch(() => {})
  await until('the words', () => second.client.events.some(event => event.type === 'notice' && /send the waiting message to go on as it is/.test(event.message)) ||
    /send the waiting message/.test(second.record(chat.sessionId)?.queue.reason ?? ''))
  assert.equal((await second.ran()).length, 1)
  // Its time comes: a time is nobody's word.
  await new Promise(resolve => setTimeout(resolve, 2_200))
  assert.equal((await second.ran()).length, 1, 'nothing ran under the wider permission unseen')
  assert.ok(second.record(chat.sessionId)!.queue.messages.some(message => message.id === queuedId), 'and the message is still there')
  await second.client.call('turn/queue/now', { ...chat, id: queuedId })
  await until('the waiting message', async () => (await second.ran()).length === 2)
})

test('resuming the queue is the person\'s word for the message at its head', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 150 })
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(second.record(chat.sessionId)?.queue.reason ?? ''))
  assert.equal((await second.ran()).length, 1)
  await second.client.call('turn/queue/flush', chat)
  await until('the waiting message', async () => (await second.ran()).length === 2)
})

test('a Resume pressed before a hold existed is no word about it', async (t) => {
  // The agent brings every chat it loads again back on its widest mode, with the control greyed.
  const at = await desk(t, {}, { ...RANKED, FAKE_ACP_LOAD_MODE: 'yolo', FAKE_ACP_GREY_ON_LOAD: 'mode' })
  const created = await at.client.call('session/create', { runtime: at.runtime.info.id, options: { cwd: at.dir } }) as Session
  const chat = { runtime: at.runtime.info.id, sessionId: created.id }
  await at.client.call('session/options/set', { ...chat, optionId: 'mode', value: 'auto_edit' })
  await at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'one' }] })
  await until('the reply', () => at.record(created.id)!.session.turns.some(turn => turn.status === 'completed'))
  // Only a message timed for later waits, and Resume is pressed: there is nothing to send.
  const due = Date.now() + 5_000
  const { queuedId } = await at.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: due }) as { queuedId: string }
  await at.client.call('turn/queue/flush', chat)
  assert.equal((await at.ran()).length, 1)
  // The agent's process is replaced under the open chat, which keeps its record, and with it the queue that was resumed.
  const kept = at.record(created.id)
  assert.equal((await at.client.call('runtime/refreshCatalog', { runtime: at.runtime.info.id }) as { refreshed: boolean }).refreshed, true)
  assert.equal(at.record(created.id), kept)
  // The chat comes back with a hold, and the person is told by a typed message that is refused.
  await assert.rejects(at.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }), (error: Error) => /Choose another, or send again to go on as it is\./.test(error.message))
  // The timed message comes due by itself: the old Resume is not its word.
  await new Promise(resolve => setTimeout(resolve, Math.max(0, due - Date.now()) + 1_500))
  assert.equal((await at.ran()).length, 1, 'nothing ran under the wider permission unseen')
  assert.ok(at.record(created.id)!.queue.messages.some(message => message.id === queuedId), 'and the message is still there')
})

for (const from of ['the window', 'a phone'] as const) test(`a Resume from ${from} with nothing to send is no word about a hold nobody was told of yet`, async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  const due = Date.now() + 4_000
  const { queuedId } = await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: due }) as { queuedId: string }
  if (from === 'the window') await second.client.call('turn/queue/flush', chat)
  else await second.client.call('workspace/session/queue', { id: `${chat.runtime}:${chat.sessionId}`, action: 'continue' })
  await assert.rejects(second.client.call('turn/send', { ...chat, input: [{ type: 'text', text: 'two' }] }), (error: Error) => PERMISSION_HELD.test(error.message))
  assert.ok(Date.now() < due, 'told before the time')
  await until('its time', async () => second.record(chat.sessionId)?.queue.status === 'paused' || (await second.ran()).length > 1)
  assert.equal((await second.ran()).length, 1, 'nothing ran under the wider permission unseen')
  assert.ok(second.record(chat.sessionId)!.queue.messages.some(message => message.id === queuedId), 'and the message is still there')
})

test('continue from the person\'s phone or browser sends the message at the head past a hold it was told of', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 150 })
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(second.record(chat.sessionId)?.queue.reason ?? ''))
  assert.equal((await second.ran()).length, 1)
  await second.client.call('workspace/session/queue', { id: `${chat.runtime}:${chat.sessionId}`, action: 'continue' })
  await until('the waiting message', async () => (await second.ran()).length === 2)
})

test('a Resume whose message the disk will not let go holds the queue, and Send now sends it later without asking again', async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  const { queuedId } = await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 150 }) as { queuedId: string }
  const reason = () => second.record(chat.sessionId)?.queue.reason ?? ''
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(reason()))
  const save = SessionIndex.prototype.saveReplies
  t.after(() => { SessionIndex.prototype.saveReplies = save })
  SessionIndex.prototype.saveReplies = () => { throw new Error('disk full') }
  await second.client.call('turn/queue/flush', chat).catch(() => {})
  await until('the queue to name the disk', () => reason() === 'HarnessDesk could not write to the disk.')
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual([(await second.ran()).length, second.record(chat.sessionId)?.queue.status], [1, 'paused'], 'nothing went, and nothing tries by itself')
  SessionIndex.prototype.saveReplies = save
  await second.client.call('turn/queue/now', { ...chat, id: queuedId })
  await until('the waiting message', async () => (await second.ran()).length === 2)
  assert.equal(second.record(chat.sessionId)?.queue.messages.length, 0)
})

for (const press of ['turn/queue/flush', 'turn/queue/now'] as const) for (const by of ['the disk', 'the agent'] as const) test(`a yes for one message is none for the next where ${by} refuses it (${press})`, async (t) => {
  const { second, chat } = await heldAfterRestart(t)
  const queue = () => second.record(chat.sessionId)!.queue
  const later = async (text: string, ahead: number) => (await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text }], sendAt: Date.now() + ahead }) as { queuedId: string }).queuedId
  const first = await later('first', 150)
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(queue().reason ?? ''))
  const next = await later('next', 2_500)
  const save = SessionIndex.prototype.saveReplies
  t.after(() => { SessionIndex.prototype.saveReplies = save })
  const live = second.record(chat.sessionId)!.live!, send = live.send
  let asked = by === 'the disk'
  if (by === 'the disk') SessionIndex.prototype.saveReplies = () => { throw new Error('disk full') }
  else live.send = async () => { asked = true; throw Object.assign(new Error('Not now.'), { code: -32000 }) }
  await second.client.call(press, press === 'turn/queue/now' ? { ...chat, id: first } : chat).catch(() => {})
  await until('the refusal', () => asked && queue().status === 'paused' && queue().messages.every(one => one.state === 'queued'))
  assert.deepEqual([(await second.ran()).length, queue().messages.map(one => one.id)], [1, [first, next]], 'it did not go')
  SessionIndex.prototype.saveReplies = save
  live.send = send
  await second.client.call('turn/queue/cancel', { ...chat, id: first })
  assert.equal(queue().status, 'waiting', 'nothing else holds the next one')
  await until('its time', async () => queue().status === 'paused' || (await second.ran()).some(one => one.text === 'next'))
  assert.ok(!(await second.ran()).some(one => one.text === 'next'), 'nothing ran under the wider permission unseen')
  assert.match(queue().reason ?? '', /send the waiting message to go on as it is/)
  // Their yes for this one is asked for once, and it goes.
  await second.client.call('turn/queue/now', { ...chat, id: next })
  await until('the next message', async () => (await second.ran()).some(one => one.text === 'next'))
})

test('a typed yes the agent refuses is none for a message whose time comes', async (t) => {
  const { second, chat } = await heldAfterRestart(t), typed = { ...chat, input: [{ type: 'text' as const, text: 'two' }] }
  await assert.rejects(second.client.call('turn/send', typed), (error: Error) => PERMISSION_HELD.test(error.message))
  const live = second.record(chat.sessionId)!.live!, send = live.send
  live.send = async () => { throw Object.assign(new Error('Not now.'), { code: -32000 }) }
  await assert.rejects(second.client.call('turn/send', typed), /Not now\./)
  live.send = send
  await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'later' }], sendAt: Date.now() + 150 })
  await until('its time', async () => second.record(chat.sessionId)?.queue.status === 'paused' || (await second.ran()).length > 1)
  assert.equal((await second.ran()).length, 1, 'nothing ran under the wider permission unseen')
  // They were told already: typed again, it goes without another question.
  await second.client.call('turn/send', typed)
  await until('the typed message', async () => (await second.ran()).length === 2)
})

for (const from of ['the window', 'a phone'] as const) test(`a Resume from ${from} is the person's word for the words they saw, not for those changed while the chat opens`, async (t) => {
  const { second, chat } = await heldAfterRestart(t, true), gate = join(second.dir, 'gate')
  const queue = () => second.record(chat.sessionId)!.queue
  const { queuedId } = await second.client.call('turn/queue', { ...chat, input: [{ type: 'text', text: 'as seen' }], sendAt: Date.now() + 150 }) as { queuedId: string }
  await until('the queue to say why it waits', () => /send the waiting message to go on as it is/.test(queue().reason ?? ''))
  // The agent's process is replaced under the chat, so that the Resume has to open it again.
  assert.equal((await second.client.call('runtime/refreshCatalog', { runtime: chat.runtime }) as { refreshed: boolean }).refreshed, true)
  assert.equal(second.record(chat.sessionId)?.live, null)
  await rm(gate)
  const resumed = from === 'the window' ? second.client.call('turn/queue/flush', chat) : second.client.call('workspace/session/queue', { id: `${chat.runtime}:${chat.sessionId}`, action: 'continue' })
  await until('the queue to go on', () => queue().status === 'waiting')
  await second.client.call('turn/queue/update', { ...chat, id: queuedId, input: [{ type: 'text', text: 'changed' }] })
  await writeFile(gate, '')
  await resumed
  await until('the answer', async () => queue().status === 'paused' || (await second.ran()).length > 1)
  assert.equal((await second.ran()).length, 1, 'nothing ran under the wider permission unseen')
  assert.match(queue().reason ?? '', /send the waiting message to go on as it is/)
  await second.client.call('turn/queue/flush', chat)
  await until('the changed message', async () => (await second.ran()).at(-1)?.text === 'changed')
})

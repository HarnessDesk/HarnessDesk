import { readStored } from './fixtures/stored-transcripts.js'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentItem, Session } from '@harnessdesk/protocol'

import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * A turn an agent starts itself (#2467), as the desk holds it: a turn like
 * any other while it runs, and the same one, once, after a restart.
 */

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/own-turn-acp.mjs', import.meta.url))
const RUNTIME = 'rig-agent'
const peer = (env: Record<string, string>, tailMs = 100): FakeRuntime =>
  new AcpRuntime({ id: RUNTIME, name: 'Rig Agent', command: process.execPath, args: [PEER], env, ownTurnTimings: { tailMs, stoppedTailMs: tailMs, quietMs: 200 } }) as unknown as FakeRuntime

type Rig = Awaited<ReturnType<typeof start>>

const says = (text: string, messageId: string) => ({ update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } })
const step = (toolCallId: string, status: string, kind = 'tool_call') =>
  ({ update: { sessionUpdate: kind, toolCallId, title: 'npm test', kind: 'execute', status, rawInput: { command: 'npm test' } } })
const own = (...notices: string[]) => ({ own: { state: 'started', notices } })
const over = { own: { state: 'ended', stopReason: 'end_turn' } }
/** A loop that goes on twice after the prompt that started it was answered. */
const LOOP = [says('Waiting in the background.', 'm1'), { answer: 'end_turn' }, { wait: 150 },
  own('Wait 1 ended'), says('Iteration 2 is logged.', 'm2'), over, { wait: 50 },
  own('Wait 2 ended', 'The build ended'), step('t1', 'pending'), step('t1', 'completed', 'tool_call_update'), says('All done.', 'm3'), over]

const words = (items: readonly AgentItem[]) => items.map((item) =>
  item.type === 'notice' ? `notice: ${item.text}` : item.type === 'assistantMessage' ? item.text : item.type)
const shape = (session: Pick<Session, 'turns'>) => session.turns.map((turn) => [String(turn.id), turn.status, ...words(turn.items)])
const WHOLE = [
  ['turn-1', 'completed', 'userMessage', 'Waiting in the background.'],
  ['turn-2', 'completed', 'notice: Wait 1 ended', 'Iteration 2 is logged.'],
  ['turn-3', 'completed', 'notice: Wait 2 ended', 'notice: The build ended', 'command', 'All done.'],
]

const connect = async (rig: Rig, work: string): Promise<Client> => {
  const client = await Client.connect(rig.server)
  await client.call('workspace/open', { path: work })
  return client
}
const read = async (client: Client, sessionId: string): Promise<Session> => (await client.call('session/read', { runtime: RUNTIME, sessionId })) as Session
const settled = async (client: Client, sessionId: string, turns: number): Promise<Session> => {
  for (let tries = 0; tries < 200; tries += 1) {
    const session = await read(client, sessionId)
    if (session.turns.length >= turns && session.status.type === 'idle' && !session.turns.some((turn) => turn.status === 'inProgress')) return session
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`never settled: ${JSON.stringify(shape(await read(client, sessionId)))}`)
}
const begin = async (client: Client, work: string, script: object[]): Promise<string> => {
  const created = (await client.call('session/create', { runtime: RUNTIME, options: { cwd: work } })) as Session
  await client.call('turn/send', { runtime: RUNTIME, sessionId: created.id, input: [{ type: 'text', text: JSON.stringify(script) }] })
  return String(created.id)
}
const closing = (t: TestContext, client: Client): Client => { t.after(() => client.close()); return client }

test('each is a turn of its own, and after a restart it is still there once', async (t) => {
  const work = tempDir('hd-own-turns-work-')
  const env = { OWN_TURNS: '1', OWN_TURNS_STORE: join(tempDir('hd-own-turns-store-'), 'said.jsonl'), OWN_TURNS_CWD: work }
  const first = await start({}, undefined, peer(env))
  const client = await connect(first, work)
  const id = await begin(client, work, LOOP)
  const live = await settled(client, id, 3)
  assert.deepEqual(shape(live), WHOLE)
  assert.ok(live.turns.every((turn) => typeof turn.durationMs === 'number'))
  await until(() => readStored(first.stateDir, RUNTIME, id)?.turns.length === 3, 5_000, 'the transcript')
  client.close()
  await halt(first)

  const again = await start({}, first.stateDir, peer(env))
  t.after(() => stop(again))
  const reopened = closing(t, await connect(again, work))
  assert.deepEqual(shape(await read(reopened, id)), WHOLE, 'before the agent is asked for anything')
  await reopened.call('session/resume', { runtime: RUNTIME, sessionId: id })
  const replayed = await read(reopened, id)
  assert.deepEqual(shape(replayed), WHOLE, 'and after it replayed its own record')
  assert.deepEqual(replayed.turns.map((turn) => turn.durationMs), live.turns.map((turn) => turn.durationMs), 'with the time the desk measured')
  assert.ok(!replayed.historyPending)
  await reopened.call('turn/send', { runtime: RUNTIME, sessionId: id, input: [{ type: 'text', text: 'thanks' }] })
  assert.deepEqual(shape(await settled(reopened, id, 4)), [...WHOLE, ['turn-4', 'completed', 'userMessage', 'heard thanks']])
})

for (const thanks of [false, true]) test(`a replay that numbers the turns otherwise, as one after a stop does, shows each once${thanks ? ', with a message after them' : ''}`, async (t) => {
  const work = tempDir('hd-own-turns-work-')
  const env = { OWN_TURNS: '1', OWN_TURNS_STORE: join(tempDir('hd-own-turns-store-'), 'said.jsonl'), OWN_TURNS_CWD: work }
  const first = await start({}, undefined, peer(env))
  const client = await connect(first, work)
  const id = await begin(client, work, [says('Working.', 'm0'), { wait: 400 }])
  await until(() => client.events.some((event) => event.type === 'item/delta'), 5_000, 'its words')
  await client.call('turn/interrupt', { runtime: RUNTIME, sessionId: id })
  await until(() => client.events.some((event) => event.type === 'turn/completed'), 10_000, 'the stop')
  await client.call('turn/send', { runtime: RUNTIME, sessionId: id, input: [{ type: 'text', text: JSON.stringify(LOOP) }] })
  await settled(client, id, 4)
  if (thanks) {
    await client.call('turn/send', { runtime: RUNTIME, sessionId: id, input: [{ type: 'text', text: 'thanks' }] })
    await settled(client, id, 5)
  }
  await until(() => readStored(first.stateDir, RUNTIME, id)?.turns.length === (thanks ? 5 : 4), 5_000, 'the transcript')
  client.close()
  await halt(first)

  const again = await start({}, first.stateDir, peer(env))
  t.after(() => stop(again))
  const reopened = closing(t, await connect(again, work))
  await reopened.call('session/resume', { runtime: RUNTIME, sessionId: id })
  const turns = (await read(reopened, id)).turns
  const rows = turns.flatMap((turn) => words(turn.items)).filter((row) => row !== 'notice: Interrupted')
  assert.deepEqual(rows, ['userMessage', 'Working.', ...WHOLE.flatMap((turn) => turn.slice(2)), ...(thanks ? ['userMessage', 'heard thanks'] : [])])
})

const TALK = [says('Waiting in the background.', 'm1'), { answer: 'end_turn' }, { wait: 150 }, own('Wait 1 ended'), says('Both passed.', 'm2'), over]
for (const [what, script, later, turns] of [
  ['work', LOOP, ['Iteration 2 is logged.', 'command', 'All done.'], 3],
  ['words alone', TALK, ['Both passed.'], 2],
] as const) test(`a conversation kept before such turns were shown reads each answer once (${what})`, async (t) => {
  // As it was: the turns never shown live, and a replay that ran them all into the turn before. What the desk
  // had not seen is added behind it, and stays so once the agent tells it as turns of their own.
  const work = tempDir('hd-own-turns-work-')
  const said = { OWN_TURNS_STORE: join(tempDir('hd-own-turns-store-'), 'said.jsonl'), OWN_TURNS_CWD: work }
  const before = { ...said, OWN_TURNS_UNSAID: '1' }
  const first = await start({}, undefined, peer(before, 60_000))
  const client = await connect(first, work)
  const id = await begin(client, work, [...script])
  await settled(client, id, 1)
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal((await read(client, id)).turns.length, 1)
  client.close()
  await halt(first)

  const second = await start({}, first.stateDir, peer(before, 60_000))
  const reloaded = await connect(second, work)
  await reloaded.call('session/resume', { runtime: RUNTIME, sessionId: id })
  const whole = [['turn-1', 'completed', 'userMessage', 'Waiting in the background.'], ['record-turn-1', 'completed', ...later]]
  assert.deepEqual(shape(await read(reloaded, id)), whole)
  await until(() => readStored(second.stateDir, RUNTIME, id)?.turns[1]?.items.length === later.length, 5_000, 'the transcript')
  reloaded.close()
  await halt(second)

  const third = await start({}, first.stateDir, peer({ ...said, OWN_TURNS: '1' }))
  t.after(() => stop(third))
  const now = closing(t, await connect(third, work))
  await now.call('session/resume', { runtime: RUNTIME, sessionId: id })
  assert.deepEqual(shape(await read(now, id)), whole)
  await now.call('turn/send', { runtime: RUNTIME, sessionId: id, input: [{ type: 'text', text: 'thanks' }] })
  const next = await settled(now, id, whole.length + 1)
  assert.deepEqual(shape(next), [...whole, [`turn-${turns + 1}`, 'completed', 'userMessage', 'heard thanks']])
  assert.ok(!next.historyPending)
})

test('the desk treats one as work: it holds a waiting message, and its approval and Stop are its own', async (t) => {
  const rig = await start({}, undefined, peer({ OWN_TURNS: '1' }))
  t.after(() => stop(rig))
  const work = tempDir('hd-own-turns-work-')
  const client = closing(t, await connect(rig, work))
  const id = await begin(client, work, [{ answer: 'end_turn' }, { wait: 60 }, own('The build ended'), { ask: 'publish' }, says('Published.', 'm2'), over])
  await until(() => client.events.some((event) => event.type === 'turn/started' && event.turn.id === 'turn-2'), 5_000, 'the turn')
  assert.equal((await read(client, id)).status.type, 'active')
  await client.call('turn/queue', { runtime: RUNTIME, sessionId: id, input: [{ type: 'text', text: 'next' }] })
  await until(() => client.events.some((event) => event.type === 'approval/requested'), 5_000, 'the request')
  const asked = client.events.find((event) => event.type === 'approval/requested')
  assert.ok(asked?.type === 'approval/requested')
  assert.equal(asked.approval.turnId, 'turn-2')
  assert.equal((await read(client, id)).turns.length, 2, 'the waiting message waits')
  await client.call('approval/respond', { runtime: RUNTIME, sessionId: id, approvalId: asked.approval.id, decision: { type: 'option', optionId: 'yes' } })
  const done = await settled(client, id, 3)
  assert.deepEqual(shape(done).map((turn) => turn.slice(1)), [['completed', 'userMessage'], ['completed', 'notice: The build ended', 'Published.'], ['completed', 'userMessage', 'heard next']])
})

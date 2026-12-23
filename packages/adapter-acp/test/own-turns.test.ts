import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AgentEvent, AgentItem, AgentSession, Turn } from '@harnessdesk/protocol'
import { AcpRuntime, type AcpAgentConfig } from '../src/index.js'

/**
 * Work an agent goes back to with no prompt open (#2467): it is a turn of its
 * own. What an agent still says about a turn that just ended is not.
 *
 * Two kinds of agent: one that says when its own turns begin and end, and one
 * that only starts talking, which is all plain ACP has.
 */

const FAKE = fileURLToPath(new URL('./fixtures/own-turn-acp.mjs', import.meta.url))
const TAIL = 120
const STOPPED_TAIL = 300
const QUIET = 250

const open = async (t: TestContext, env: Record<string, string> = {}, config: Partial<AcpAgentConfig> = {}) => {
  const runtime = new AcpRuntime({
    id: 'own', name: 'Own Turns', command: process.execPath, args: [FAKE], env,
    ownTurnTimings: { tailMs: TAIL, stoppedTailMs: STOPPED_TAIL, quietMs: QUIET }, stopReopenTimings: { settleMs: 150 }, ...config,
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => { events.push(event) })
  await runtime.start()
  return { events, runtime, session: await runtime.createSession({ cwd: tmpdir() }) }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async <T>(what: string, read: () => T | undefined | false | null): Promise<T> => {
  for (let waited = 0; waited < 10_000; waited += 10) {
    const found = read()
    if (found) return found
    await pause(10)
  }
  throw new Error(`Waited too long for ${what}`)
}
const run = (session: AgentSession, ...steps: object[]) => session.send([{ type: 'text', text: JSON.stringify(steps) }])
const says = (text: string, messageId?: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...(messageId ? { messageId } : {}) } })
const step = (toolCallId: string, status: string, kind = 'tool_call') => ({ update: { sessionUpdate: kind, toolCallId, title: 'npm test', kind: 'execute', status, rawInput: { command: 'npm test' } } })
const completed = (events: readonly AgentEvent[]): Turn[] => events.flatMap((event) => (event.type === 'turn/completed' ? [event.turn] : []))
const started = (events: readonly AgentEvent[]): number => events.filter((event) => event.type === 'turn/started').length
const words = (items: readonly AgentItem[]) => items.map((item) => (item.type === 'assistantMessage' || item.type === 'notice' ? item.text : item.type))

test('an agent that says when its own turns begin and end is taken at its word', async (t) => {
  const { events, runtime, session } = await open(t, { OWN_TURNS: '1' })
  await run(session, says('Waiting.'), { answer: 'end_turn' }, { wait: 20 },
    { own: { state: 'started', notices: ['The build ended', 'The tests ended'] } }, step('a', 'pending'), step('a', 'completed', 'tool_call_update'), says('Both passed.'),
    { own: { state: 'ended', stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 } } })
  const [, own] = await until('two turns', () => completed(events).length === 2 && completed(events))
  assert.deepEqual(words(own!.items), ['The build ended', 'The tests ended', 'command', 'Both passed.'])
  assert.equal(own!.status, 'completed')
  const read = await runtime.readSession(session.id)
  assert.equal(read.status.type, 'idle')
  assert.equal(read.usage?.last.totalTokens, 12)
})

test('and what it sends with neither open is a late word, however late', async (t) => {
  const { events, session } = await open(t, { OWN_TURNS: '1' })
  await run(session, says('Done.'), { answer: 'end_turn' }, { wait: TAIL * 2 }, says(' Really.'), step('late', 'in_progress'), says('Still.'))
  await pause(TAIL * 2 + QUIET + 100)
  assert.equal(started(events), 1)
})

test('a turn it announces while a prompt is open is that prompt going on', async (t) => {
  const { events, session } = await open(t, { OWN_TURNS: '1' })
  await run(session, says('One.'), { own: { state: 'started', notices: ['A helper ended'] } }, says(' Two.'), { own: { state: 'ended', stopReason: 'end_turn' } }, { wait: 60 }, says(' Three.'))
  const [turn] = await until('its end', () => completed(events).length === 1 && completed(events))
  assert.deepEqual(words(turn!.items), ['userMessage', 'One. Two. Three.'])
  assert.equal(started(events), 1)
})

test('a turn it announces in the same breath as its answer keeps what follows', async (t) => {
  const { events, session } = await open(t, { OWN_TURNS: '1' })
  for (let round = 1; round <= 5; round += 1) {
    await run(session, says('Waiting.'), { answer: 'end_turn' }, { own: { state: 'started', notices: ['The build ended'] } }, says('It passed.'), { own: { state: 'ended' } })
    await until('two turns', () => completed(events).length === round * 2)
  }
  assert.deepEqual(completed(events).map((turn) => words(turn.items)), Array.from({ length: 5 }, () => [['userMessage', 'Waiting.'], ['The build ended', 'It passed.']]).flat())
})

test('one that ends in an error fails, with the error', async (t) => {
  const { events, session } = await open(t, { OWN_TURNS: '1' })
  await run(session, { answer: 'end_turn' }, { own: { state: 'started' } }, says('Trying.'), { own: { state: 'ended', stopReason: 'end_turn', error: { message: 'It broke' } } })
  const [, own] = await until('two turns', () => completed(events).length === 2 && completed(events))
  assert.equal(own!.status, 'failed')
  assert.match(own!.error!.message, /It broke/)
})

test('Stop ends an announced turn when the agent says so, and after a wait when it never does', async (t) => {
  for (const env of [{ OWN_TURNS: '1' }, { OWN_TURNS: '1', OWN_TURNS_DEAF: '1' }] as Record<string, string>[]) {
    const { events, session } = await open(t, env)
    await run(session, { answer: 'end_turn' }, { own: { state: 'started' } }, says('Working.'), { wait: 5_000 })
    await until('the turn', () => started(events) === 2)
    await session.interrupt()
    const [, own] = await until('two turns', () => completed(events).length === 2 && completed(events))
    assert.equal(own!.status, 'interrupted')
  }
})

test('a request that comes ahead of its turn waits for it', async (t) => {
  const { events, session } = await open(t, { OWN_TURNS: '1' })
  await run(session, { answer: 'end_turn' }, { wait: 20 }, { ask: 'nobody' }, { own: { state: 'started' } }, { ask: 'its-own' }, { own: { state: 'ended' } })
  const first = await until('the first request', () => events.find((event) => event.type === 'approval/requested'))
  assert.ok(first.type === 'approval/requested' && first.approval.turnId === undefined, 'with no turn coming, it is put as it came')
  assert.equal(started(events), 1)
  await session.respondToApproval(first.approval.id, { type: 'option', optionId: 'yes' })
  const second = await until('the second', () => events.filter((event) => event.type === 'approval/requested')[1])
  assert.ok(second.type === 'approval/requested')
  assert.equal(second.approval.turnId, 'turn-2')
  await session.respondToApproval(second.approval.id, { type: 'option', optionId: 'yes' })
})

// ------------------------------------------------- an agent that says nothing

test('an agent that only starts working again opens a turn, which ends once it has been quiet', async (t) => {
  const { events, session } = await open(t)
  await run(session, says('Waiting.', 'm1'), { answer: 'end_turn' }, { wait: TAIL + 60 },
    says('The build ended. ', 'm2'), step('b', 'pending'), { wait: QUIET * 2 }, step('b', 'completed', 'tool_call_update'), says('It passed.', 'm3'))
  const [first, own] = await until('two turns', () => completed(events).length === 2 && completed(events))
  assert.deepEqual(words(first!.items), ['userMessage', 'Waiting.'])
  assert.deepEqual(words(own!.items), ['The build ended. ', 'command', 'It passed.'], 'a step that takes long is not quiet')
  assert.equal(own!.status, 'completed')
  assert.equal(events.filter((event) => event.type === 'session/status').at(-1)?.type, 'session/status')
})

test('the tail of a turn that just ended is not a new turn', async (t) => {
  const { events, session } = await open(t)
  await run(session, says('Done', 'm1'), step('c', 'pending'), { answer: 'end_turn' },
    says('.', 'm1'), says(' And one more thing.', 'm2'), step('c', 'completed', 'tool_call_update'), { wait: TAIL + 60 },
    // Past the tail, and still about the turn that ended: its own step and message.
    step('c', 'completed'), step('c', 'completed', 'tool_call_update'), step('unheard-of', 'completed', 'tool_call_update'))
  await pause(TAIL + QUIET + 250)
  assert.equal(started(events), 1)
  assert.equal(completed(events).length, 1)
})

test('work that began in the tail and went on past it is a turn, and keeps its beginning', async (t) => {
  const { events, session } = await open(t)
  await run(session, says('Done.', 'm1'), { answer: 'end_turn' }, { wait: 20 }, says('Back ', 'm2'), { wait: TAIL }, says('again.', 'm2'))
  const [, own] = await until('two turns', () => completed(events).length === 2 && completed(events))
  assert.deepEqual(words(own!.items), ['Back again.'])
})

test('a step that began in the tail keeps how it ended', async (t) => {
  // The step ends in the tail, and then only after it.
  for (const wait of [20, TAIL + 40]) {
    const { events, session } = await open(t)
    await run(session, says('Waiting.', 'm1'), { answer: 'end_turn' }, { wait: 20 }, step('b', 'pending'), { wait }, step('b', 'completed', 'tool_call_update'), { wait: TAIL + 60 }, says('It passed.', 'm2'))
    const [, own] = await until('two turns', () => completed(events).length === 2 && completed(events))
    assert.deepEqual(own!.items.map((item) => ('status' in item ? `${item.type} ${item.status}` : item.type)), ['command completed', 'assistantMessage'])
  }
})

test('what an agent still says after a stop is not a new turn', async (t) => {
  const { events, session } = await open(t)
  await run(session, says('Working.'), { wait: 60 }, { answer: 'cancelled', anyway: true }, { wait: TAIL + 40, anyway: true }, { ...says('Oh, you stopped me.'), anyway: true })
  await until('its words', () => events.some((event) => event.type === 'item/delta'))
  await session.interrupt()
  await pause(TAIL + STOPPED_TAIL + QUIET)
  assert.equal(started(events), 1)
  assert.equal(completed(events)[0]!.status, 'interrupted')
})

test('its request for permission belongs to the turn, which waits for the answer; Stop ends the turn', async (t) => {
  const { events, session } = await open(t)
  await run(session, { answer: 'end_turn' }, { wait: TAIL + 40 }, { ask: 'pub' }, says('Published.'), { wait: 5_000 })
  const asked = await until('the request', () => events.find((event) => event.type === 'approval/requested'))
  assert.ok(asked.type === 'approval/requested')
  assert.equal(asked.approval.turnId, 'turn-2')
  await pause(QUIET * 2)
  assert.equal(completed(events).length, 1, 'a turn with a question open is not over')
  await session.respondToApproval(asked.approval.id, { type: 'option', optionId: 'yes' })
  await until('its words', () => events.some((event) => event.type === 'item/delta' && event.turnId === 'turn-2'))
  await session.interrupt()
  assert.deepEqual(completed(events).map((turn) => turn.status), ['completed', 'interrupted'])
})

test('a message sent while it works goes to the agent at once, and its answer ends the turn', async (t) => {
  const { events, session } = await open(t)
  await run(session, { answer: 'end_turn' }, { wait: TAIL + 40 }, says('Looking.'), { wait: 5_000 })
  await until('the turn', () => started(events) === 2)
  const id = await session.send([{ type: 'text', text: 'and the changelog' }])
  assert.equal(id, 'turn-2')
  const [, own] = await until('two turns', () => completed(events).length === 2 && completed(events))
  assert.deepEqual(words(own!.items), ['Looking.', 'userMessage', 'heard and the changelog'])
  assert.equal(started(events), 2)
})

test('nothing said before the first message is a turn', async (t) => {
  const { events, runtime, session } = await open(t)
  await runtime.readSession(session.id)
  await pause(TAIL)
  assert.equal(started(events), 0)
})

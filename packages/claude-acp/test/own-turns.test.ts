import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { scratch } from './scratch.js'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { sessionId, type AgentEvent, type AgentItem, type AgentSession, type Turn } from '@harnessdesk/protocol'

import { OwnTurns, storedOwnTurns } from '../src/own-turns.js'

/**
 * A turn Claude Code starts itself, when a command it left in the background
 * ends (#2467), end to end: the real bridge and the real adapter against the
 * fake CLI, which goes back to work with nobody asking.
 */

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))

type Completed = Extract<AgentEvent, { type: 'turn/completed' }>

const open = async (t: TestContext, env: Record<string, string> = {}) => {
  const runtime = new AcpRuntime({
    id: 'claude-code', name: 'Claude Code', command: process.execPath, args: [BRIDGE],
    env: {
      HOME: scratch('claude-own-home-'), CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: scratch('claude-own-config-'),
      CLAUDE_ACP_STATE_DIR: scratch('claude-own-state-'), CLAUDECODE: '', ...env,
    },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe((event) => { events.push(event) })
  await runtime.start()
  return { runtime, events }
}
const until = async <T>(what: string, read: () => T | undefined | false | null): Promise<T> => {
  for (let waited = 0; waited < 15_000; waited += 20) {
    const found = read()
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Waited too long for ${what}`)
}
const say = (session: AgentSession, script: object) => session.send([{ type: 'text', text: `wake ${JSON.stringify(script)}` }])
const completed = (events: readonly AgentEvent[]): Turn[] => events.filter((event): event is Completed => event.type === 'turn/completed').map((event) => event.turn)
const wordsOf = (items: readonly AgentItem[]) => items.map((item) =>
  item.type === 'notice' ? `notice: ${item.text}` : item.type === 'assistantMessage' ? item.text : item.type)

test('each time it goes back to work is a turn of its own, streamed and ended like any other', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-own-') })
  await say(session, { rounds: [{ reports: ['Wait 1 ended'], text: 'Iteration 2 is logged.' }, { reports: ['Wait 2 ended', 'The build ended'], text: 'All done: three lines.' }] })
  const turns = await until('three turns', () => completed(events).length >= 3 && completed(events))
  assert.deepEqual(turns.map((turn) => String(turn.id)), ['turn-1', 'turn-2', 'turn-3'])
  assert.deepEqual(turns.map((turn) => turn.status), ['completed', 'completed', 'completed'])
  assert.deepEqual(wordsOf(turns[0]!.items), ['userMessage', 'command', 'The wait is running in the background. I will go on when it ends.'], 'the first turn is left as it was')
  assert.deepEqual(wordsOf(turns[1]!.items), ['notice: Wait 1 ended', 'command', 'Iteration 2 is logged.'])
  assert.deepEqual(wordsOf(turns[2]!.items), ['notice: Wait 2 ended', 'notice: The build ended', 'command', 'All done: three lines.'],
    'reports answered together open one turn')
  assert.ok(turns.every((turn) => typeof turn.durationMs === 'number' && typeof turn.startedAt === 'number'))
  // Working from the moment it starts until the moment it ends, each time.
  const lived = events.flatMap((event) => event.type === 'turn/started' || event.type === 'turn/completed' ? [`${event.type} ${event.turn.id}`]
    : event.type === 'session/status' ? [event.status.type] : [])
  assert.deepEqual(lived, ['turn-1', 'turn-2', 'turn-3'].flatMap((id) => [`turn/started ${id}`, 'active', `turn/completed ${id}`, 'idle']))
  const usage = events.findLast((event) => event.type === 'usage/updated')
  assert.ok(usage?.type === 'usage/updated' && usage.usage.last.outputTokens > 0, 'and its tokens are counted')
})

test('an approval raised in it belongs to it, and its answer lets it finish', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-own-') })
  await say(session, { rounds: [{ ask: 'rm -rf build' }] })
  const asked = await until('an approval', () => events.find((event) => event.type === 'approval/requested'))
  assert.ok(asked.type === 'approval/requested' && asked.approval.type === 'permission')
  assert.equal(asked.approval.turnId, 'turn-2')
  assert.equal(completed(events).length, 1, 'it waits for the answer')
  await session.respondToApproval(asked.approval.id, { type: 'option', optionId: asked.approval.options.find((option) => option.intent === 'approve')!.id })
  const turn = await until('its end', () => completed(events)[1])
  assert.equal(turn.status, 'completed')
})

test('Stop ends it, and nothing of it becomes another turn', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-own-') })
  await say(session, { rounds: [{ hang: true, text: 'Still at it.' }] })
  await until('its words', () => events.some((event) => event.type === 'item/delta' && event.turnId === 'turn-2'))
  await session.interrupt()
  const turn = await until('its end', () => completed(events)[1])
  assert.equal(turn.status, 'interrupted')
  await session.send([{ type: 'text', text: 'hello again' }])
  const next = await until('the next turn', () => completed(events)[2])
  assert.equal(next.id, 'turn-3')
  assert.equal(next.status, 'completed')
})

test('one that fails says why', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-own-') })
  await say(session, { rounds: [{ error: 'API Error: 429 too many requests' }] })
  const turn = await until('its end', () => completed(events)[1])
  assert.equal(turn.status, 'failed')
  assert.equal(turn.error?.code, 'rateLimit')
})

test('one refused at a spent window says so, with its reset', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-own-') })
  const resetsAt = Math.floor(Date.now() / 1000) + 3_600
  await say(session, { rounds: [{ limit: { status: 'rejected', resetsAt }, kind: 'rate_limit', error: 'API Error: Request rejected (429) · Try again later.' }] })
  const turn = await until('its end', () => completed(events)[1])
  assert.deepEqual(turn.error, { message: 'Claude Code reached its usage limit.', code: 'credits', resetsAt: resetsAt * 1000 })
  assert.ok(!wordsOf(turn.items).some((words) => words.includes('API Error')))
})

test('a message sent while it works goes into it at once', async (t) => {
  const { runtime, events } = await open(t)
  const session = await runtime.createSession({ cwd: scratch('claude-own-') })
  await say(session, { rounds: [{ ask: 'npm publish', text: 'Finished the round.' }] })
  const asked = await until('an approval', () => events.find((event) => event.type === 'approval/requested'))
  await session.steer([{ type: 'text', text: 'and mind the changelog' }])
  assert.ok(events.some((event) => event.type === 'item/completed' && event.turnId === 'turn-2' && event.item.type === 'userMessage'), 'it is on screen in that turn')
  assert.ok(asked.type === 'approval/requested' && asked.approval.type === 'permission')
  await session.respondToApproval(asked.approval.id, { type: 'option', optionId: asked.approval.options.find((option) => option.intent === 'approve')!.id })
  const turn = await until('its end', () => completed(events)[1])
  assert.equal(turn.status, 'completed')
  assert.ok(wordsOf(turn.items).some((words) => words.includes('and mind the changelog')), 'and the answer to it is in the same turn')
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.equal(completed(events).length, 2)
})

// --------------------------------------------------------------- after a restart

const SID = '4a1c7f3e-2b5d-4c6e-9f80-1a2b3c4d5e6f'
const REPORT = (summary: string) => `<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>${summary}</summary>\n</task-notification>`

/** A stored conversation as Claude Code writes one: each entry with its place in the chain. */
const store = (config: string, cwd: string, entries: readonly Record<string, unknown>[]) => {
  const path = join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${SID}.jsonl`)
  mkdirSync(join(path, '..'), { recursive: true })
  let parentUuid: string | null = null
  writeFileSync(path, entries.map((entry, index) => {
    const uuid = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
    const line = JSON.stringify({ parentUuid, isSidechain: false, userType: 'external', cwd, sessionId: SID, version: '2.1.334',
      uuid, timestamp: new Date(1_700_000_000_000 + index * 1000).toISOString(), ...entry })
    parentUuid = uuid
    return line
  }).join('\n') + '\n')
}
const user = (content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra })
const report = (summary: string) => user(REPORT(summary), { origin: { kind: 'task-notification' } })
const assistant = (id: string, content: readonly object[], stop = 'end_turn') =>
  ({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model: 'fake', content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } } })
const text = (words: string) => ({ type: 'text', text: words })
const bash = (id: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } })
const result = (id: string) => user([{ type: 'tool_result', tool_use_id: id, content: 'ok' }])

test('read back after a restart, it is the same turns under the same ids', async (t) => {
  const config = scratch('claude-own-config-'), cwd = scratch('claude-own-')
  store(config, cwd, [
    user('run the loop'),
    assistant('m1', [bash('t1')], 'tool_use'), result('t1'),
    // A report that reached it in the middle of a turn is part of that turn.
    report('A side task ended'),
    assistant('m2', [text('Waiting in the background.')]),
    report('Wait 1 ended'), report('The build ended'),
    assistant('m3', [bash('t2')], 'tool_use'), result('t2'),
    assistant('m4', [text('Iteration 2 is logged.')]),
    report('Wait 2 ended'),
    assistant('m5', [text('All done.')]),
    user('thanks'),
    assistant('m6', [text('Any time.')]),
  ])
  const { runtime, events } = await open(t, { CLAUDE_CONFIG_DIR: config })
  const live = await runtime.resumeSession(sessionId(SID), { cwd })
  const read = await runtime.readSession(live.id)
  assert.deepEqual(read.turns.map((turn) => [String(turn.id), ...wordsOf(turn.items)]), [
    ['turn-1', 'userMessage', 'command', 'Waiting in the background.'],
    ['turn-2', 'notice: Wait 1 ended', 'notice: The build ended', 'command', 'Iteration 2 is logged.'],
    ['turn-3', 'notice: Wait 2 ended', 'All done.'],
    ['turn-4', 'userMessage', 'Any time.'],
  ])
  // The same rows a live turn gives them, so the desk's copy and this one are one.
  assert.deepEqual(read.turns[1]!.items.slice(0, 2).map((item) => String(item.id)), ['turn-2-notice', 'turn-2-n1'])
  assert.deepEqual(events.filter((event) => event.type.startsWith('turn/')), [], 'history opens no turn')
  await say(live, { rounds: [{ reports: ['Wait 3 ended'] }] })
  await until('two more turns', () => completed(events).length === 2)
  assert.deepEqual(completed(events).map((turn) => String(turn.id)), ['turn-5', 'turn-6'], 'and the next are numbered after them')
})

test('what counts as a turn it started itself', () => {
  const answered = [user('go'), assistant('a', [text('waiting')]), report('One ended'), assistant('b', [bash('t'), text('on it')])]
  const [turn, ...rest] = storedOwnTurns(answered, () => false)
  assert.deepEqual(rest, [])
  assert.deepEqual([...turn!.before], ['b', 't'])
  assert.deepEqual(turn!.notices, ['One ended'])
  assert.deepEqual(storedOwnTurns([user('go'), assistant('a', [text('waiting')]), report('One ended'), user('never mind')], () => false), [], 'a report nobody answered started nothing')
  assert.deepEqual(storedOwnTurns([user('go'), assistant('a', [bash('t')]), report('One ended'), result('t'), assistant('b', [text('ok')])], () => false), [], 'nor one that came mid-turn')
  assert.equal(storedOwnTurns([user('go'), assistant('a', [bash('t')]), user('[Request interrupted by user]'), report('One ended'), assistant('b', [text('ok')])],
    (words) => words.startsWith('[Request interrupted')).length, 1, 'one after a stop did')
})

test('how it ended is read from its result', () => {
  const ended = (message: object, cancelled = false) => { const own = new OwnTurns(); own.started(); own.observe(message); return own.ended(cancelled) }
  assert.equal(ended({ type: 'result', subtype: 'success', stop_reason: 'end_turn' }).stopReason, 'end_turn')
  assert.equal(ended({ type: 'result', subtype: 'success', stop_reason: 'max_tokens' }).stopReason, 'max_tokens')
  assert.equal(ended({ type: 'result', subtype: 'success', stop_reason: 'refusal', is_error: true }).stopReason, 'refusal')
  assert.equal(ended({ type: 'result', subtype: 'error_max_turns', is_error: false }).stopReason, 'max_turn_requests')
  assert.equal(ended({ type: 'result', subtype: 'error_during_execution', is_error: true }, true).stopReason, 'cancelled')
  assert.equal(ended({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['It broke'] }).error?.message, 'It broke')
  assert.match(ended({ type: 'system' }).error!.message, /without a result/)
  const own = new OwnTurns()
  own.observe({ type: 'system', subtype: 'task_notification', summary: 'The build ended' })
  assert.deepEqual(own.started(), ['The build ended'], 'a stream that never shows the report itself still says what ended')
  assert.deepEqual(own.started(), [], 'once')
})

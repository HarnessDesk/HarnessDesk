import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ClaudeAcpAgent } from '@agentclientprotocol/claude-agent-acp'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { AgentEvent, BackgroundTask } from '@harnessdesk/protocol'

import { HarnessDeskClaudeAgent, HOLDS_NEXT, HOLDS_WHEN_QUIET } from '../src/bridge.js'
import { scratch } from './scratch.js'

/**
 * A setting changed while the conversation works never ends that work.
 *
 * Effort, auto-compact and output style belong to the Claude Code process, and
 * a new value once meant a new process at once: a turn was cut, and a dev
 * server or a sub-agent went with the old process.
 */

const BRIDGE = fileURLToPath(new URL('../src/main.js', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))

const chat = async (t: TestContext) => {
  const log = join(scratch('claude-settings-log-'), 'fake.log')
  const cwd = scratch('claude-settings-')
  const runtime = new AcpRuntime({
    id: 'claude-code', name: 'Claude Code', command: process.execPath, args: [BRIDGE],
    env: {
      HOME: scratch('claude-home-'), CLAUDE_CODE_EXECUTABLE: FAKE, CLAUDE_CONFIG_DIR: scratch('claude-config-'),
      CLAUDE_ACP_STATE_DIR: scratch('claude-acp-state-'), CLAUDECODE: '', CLAUDE_ACP_CLI_VERSION: '', FAKE_CLAUDE_LOG: log,
    },
  })
  t.after(() => runtime.dispose())
  const events: AgentEvent[] = []
  runtime.subscribe(event => events.push(event))
  await runtime.start()
  const session = await runtime.createSession({ cwd })
  const until = async (what: string, holds: () => boolean) => {
    for (const end = Date.now() + 20_000; !holds();) {
      assert.ok(Date.now() < end, `waited for ${what}`)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  const ends = () => events.filter((event): event is Extract<AgentEvent, { type: 'turn/completed' }> => event.type === 'turn/completed' && event.sessionId === session.id)
  /** What it answered: the scripted agent names what its process runs with. */
  const answer = async (before: number) => {
    await until('the answer', () => ends().length > before)
    return ends()[before]!.turn.items.flatMap(item => item.type === 'assistantMessage' ? [item.text] : []).join('\n')
  }
  const ask = async (text: string) => {
    const before = ends().length
    await session.send([{ type: 'text', text }])
    return answer(before)
  }
  const processes = () => new Set([...readFileSync(log, 'utf8').matchAll(new RegExp(`spawn (\\d+) .*session=${String(session.id)}`, 'g'))].map(([, pid]) => pid)).size
  const shown = (id: string) => {
    const option = session.options().find(one => one.id === id)
    return [option?.currentValue, option?.description]
  }
  const tasks = async (): Promise<readonly BackgroundTask['state'][]> => (await runtime.tasks!.list(session.id)).map(task => task.state)
  /** Ends the scripted agent's process from outside, with no turn open. */
  const die = () => process.kill(Number([...readFileSync(log, 'utf8').matchAll(new RegExp(`spawn (\\d+) .*session=${String(session.id)}`, 'g'))].at(-1)![1]), 'SIGKILL')
  return { session, ask, answer, ends, processes, shown, tasks, events, until, die }
}

test('a new effort in the middle of a turn leaves the turn running, and holds from the next message', async t => {
  const { session, ask, answer, ends, processes, shown, events, until } = await chat(t)
  assert.match(await ask('one'), /effort=default/)
  const one = processes(), plain = shown('effort')[1], before = ends().length
  await session.send([{ type: 'text', text: 'bridge wait for steer' }])
  await until('its first words', () => events.some(event => JSON.stringify(event).includes('waiting for direction')))
  await session.setOption('effort', 'low')
  assert.equal(ends().length, before, 'the turn goes on')
  assert.deepEqual(shown('effort'), ['low', HOLDS_NEXT])
  assert.equal(processes(), one)
  await session.steer([{ type: 'text', text: 'go on' }])
  assert.match(await answer(before), /effort=default/, 'the turn ends as it began')
  assert.equal(ends()[before]!.turn.status, 'completed')
  assert.match(await ask('two'), /effort=low/)
  assert.deepEqual(shown('effort'), ['low', plain])
  assert.equal(processes(), one + 1)
})

test('settings changed beside a background command leave it running', async t => {
  const { session, ask, processes, shown, tasks } = await chat(t)
  const started = /started (\S+)/.exec(await ask('bg npm run dev'))![1]
  assert.deepEqual(await tasks(), ['running'])
  const one = processes(), plain = shown('output_style')[1]
  await session.setOption('effort', 'low')
  await session.setOption('autocompact', '200k')
  await session.setOption('output_style', 'Concise')
  assert.deepEqual([processes(), await tasks()], [one, ['running']], 'nothing was started anew, and nothing ended')
  assert.deepEqual([shown('effort'), shown('autocompact'), shown('output_style')],
    [['low', HOLDS_NEXT], ['200k', HOLDS_NEXT], ['Concise', HOLDS_WHEN_QUIET]])
  const next = await ask('two')
  assert.match(next, /effort=low; autocompact=200k; style=default; resumed=none/, 'the next turn has them, in the same process')
  assert.deepEqual([processes(), await tasks()], [one, ['running']])
  assert.deepEqual(shown('output_style'), ['Concise', HOLDS_WHEN_QUIET])
  await ask(`endbg ${started}`)
  assert.match(await ask('three'), /effort=low; autocompact=200k; style=Concise/)
  assert.deepEqual([processes(), shown('output_style')], [one + 1, ['Concise', plain]])
})

test('an output style chosen before the first message is written in from the second', async t => {
  const { session, ask, shown } = await chat(t)
  await session.setOption('output_style', 'Concise')
  await ask('one')
  assert.deepEqual(shown('output_style'), ['Concise', HOLDS_WHEN_QUIET])
  assert.match(await ask('two'), /style=Concise/)
})

test('a new effort leaves a sub-agent working after its turn, and one chosen when it is done starts the process anew', async t => {
  const id = 'effort-beside-a-child'
  const effort = { type: 'select', id: 'effort', name: 'Effort', currentValue: 'high', options: ['low', 'high'].map(value => ({ value, name: value })) }
  let resumed = 0
  t.mock.method(ClaudeAcpAgent.prototype, 'newSession', async function (this: ClaudeAcpAgent) {
    this.sessions[id] = { configOptions: [effort], query: {} } as unknown as (typeof this.sessions)[string]
    return { sessionId: id, configOptions: [effort] }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'closeSession', async function (this: ClaudeAcpAgent) { delete this.sessions[id]; return {} })
  t.mock.method(ClaudeAcpAgent.prototype, 'resumeSession', async function (this: ClaudeAcpAgent) {
    resumed++
    this.sessions[id] = { configOptions: [effort], query: {} } as unknown as (typeof this.sessions)[string]
    return { configOptions: [effort] }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'prompt', async () => ({ stopReason: 'end_turn' }))
  const client = { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }), extNotification: async (..._said: unknown[]) => {} }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-effort-child-'), log: () => {} })
  await agent.newSession({ cwd: scratch('claude-work-'), mcpServers: [] })
  await agent.prompt({ sessionId: id, prompt: [] })
  const observe = (message: unknown) => client.extNotification('_claude/sdkMessage', { sessionId: id, message })
  await observe({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'child', name: 'Agent', input: { subagent_type: 'Explore', prompt: 'Look around' } }] } })
  await observe({ type: 'user', tool_use_result: { status: 'async_launched', agentId: 'in-the-background' }, message: { content: [{ type: 'tool_result', tool_use_id: 'child', content: 'Async agent launched successfully' }] } })
  const choose = (value: string) => agent.setSessionConfigOption({ sessionId: id, configId: 'effort', value })
  await choose('low')
  assert.equal(resumed, 0, 'the process with the sub-agent in it goes on')
  await observe({ type: 'system', subtype: 'task_notification', task_id: 'in-the-background', status: 'completed' })
  assert.equal(resumed, 0, 'nor is it ended as the report comes in, which it is about to answer')
  await choose('high')
  assert.equal(resumed, 1)
})

test('a background command reads as stopped when Claude Code dies between turns, and after it is back', async t => {
  const { session, ask, tasks, events, until, die } = await chat(t)
  await ask('bg npm run dev')
  assert.deepEqual([await tasks(), session.outlasting!()], [['running'], ['Run npm run dev']])
  die()
  await until('the task to end', () => events.some(event => event.type === 'session/tasks' && event.tasks.some(task => task.state === 'stopped')))
  assert.deepEqual([await tasks(), session.outlasting!()], [['stopped'], []])
  assert.match(await ask('still there?'), /resumed=/)
  assert.deepEqual(await tasks(), ['stopped'])
})

/** The bridge over an adapter that only notes what it is sent. `refuse` is the start of what it will not take. */
const mocked = async (t: TestContext, refuse?: string) => {
  const id = 'noted-prompts'
  const effort = { type: 'select', id: 'effort', name: 'Effort', currentValue: 'high', options: ['low', 'high'].map(value => ({ value, name: value })) }
  const sent: string[] = [], logged: string[] = []
  let own = false
  t.mock.method(ClaudeAcpAgent.prototype, 'newSession', async function (this: ClaudeAcpAgent) {
    this.sessions[id] = { configOptions: [effort], query: {} } as unknown as (typeof this.sessions)[string]
    return { sessionId: id, configOptions: [effort] }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'closeSession', async function (this: ClaudeAcpAgent) { delete this.sessions[id]; return {} })
  t.mock.method(ClaudeAcpAgent.prototype, 'resumeSession', async function (this: ClaudeAcpAgent) {
    sent.push('new process')
    this.sessions[id] = { configOptions: [effort], query: {} } as unknown as (typeof this.sessions)[string]
    return { configOptions: [effort] }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'prompt', async ({ prompt }: { prompt: { text?: string }[] }) => {
    const text = prompt[0]?.text ?? ''
    if (refuse && text.startsWith(refuse)) throw new Error('synthetic refusal')
    sent.push(text)
    return { stopReason: 'end_turn' }
  })
  const told: { id: string; currentValue?: unknown; description?: string | null }[][] = []
  const client = {
    sessionUpdate: async ({ update }: { update: { sessionUpdate: string; configOptions?: (typeof told)[number] } }) => { if (update.configOptions) told.push(update.configOptions) },
    requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }), extNotification: async () => {},
  }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-noted-'), log: line => logged.push(line) })
  t.mock.method(agent as unknown as { runsAutonomousCycle(id: string): boolean }, 'runsAutonomousCycle', () => own)
  await agent.newSession({ cwd: scratch('claude-work-'), mcpServers: [] })
  const choose = async (value: string) => (await agent.setSessionConfigOption({ sessionId: id, configId: 'effort', value })).configOptions!.find(one => one.id === 'effort')
  /** The effort as the client was last told of it, without asking. */
  const shown = () => told.at(-1)?.find(one => one.id === 'effort')
  return { sent, logged, choose, shown, ask: (text: string) => agent.prompt({ sessionId: id, prompt: [{ type: 'text', text }] }), ownTurn: (runs: boolean) => { own = runs } }
}

test('a message sent into a turn Claude Code began itself leaves the choice waiting, and says so truly', async t => {
  const { sent, choose, ask, ownTurn } = await mocked(t)
  await ask('one')
  ownTurn(true)
  assert.partialDeepStrictEqual(await choose('low'), { currentValue: 'low', description: HOLDS_NEXT })
  assert.match(HOLDS_NEXT, /once no turn is running/, 'the words count the turn the message joins')
  await ask('two')
  assert.deepEqual(sent, ['one', 'two'])
  ownTurn(false)
  await ask('three')
  assert.deepEqual(sent, ['one', 'two', 'new process', 'three'])
})

test('a refused effort does not take the message with it, and shows as not taken', async t => {
  const { sent, logged, choose, ask, shown } = await mocked(t, '/effort')
  await choose('low')
  assert.equal((await ask('one')).stopReason, 'end_turn')
  assert.deepEqual(sent, ['one'])
  assert.ok(logged.some(line => /\/effort low was not taken/.test(line)))
  assert.partialDeepStrictEqual(shown()!, { currentValue: 'high', description: 'Claude Code did not take “low”.' })
  await ask('two')
  assert.deepEqual(sent, ['one', 'two'], 'and it is not tried again by itself')
})

/** A chat whose last turn ran on `ran`, put on `chosen` since, with an effort that waits for the next message. Each new process is back on `ran`. */
const modes = async (t: TestContext, ran: string, chosen: string, refusals: number) => {
  const id = 'modes-of-a-chat', sent: string[] = [], logged: string[] = [], state = { refusals, processes: 0 }
  const select = (id: string, currentValue: string, values: string[]) => ({ type: 'select', id, name: id, currentValue, options: values.map(value => ({ value, name: value === 'plan' ? 'Plan Mode' : value })) })
  const open = (agent: ClaudeAcpAgent, mode: string) => {
    state.processes++
    const configOptions = [select('mode', mode, ['default', 'acceptEdits', 'plan', 'bypassPermissions']), select('effort', 'high', ['low', 'high'])]
    agent.sessions[id] = { configOptions, modes: { currentModeId: mode, availableModes: [] }, query: {} } as unknown as (typeof agent.sessions)[string]
    return { sessionId: id, configOptions }
  }
  t.mock.method(ClaudeAcpAgent.prototype, 'newSession', async function (this: ClaudeAcpAgent) { return open(this, ran) })
  t.mock.method(ClaudeAcpAgent.prototype, 'closeSession', async function (this: ClaudeAcpAgent) { delete this.sessions[id]; return {} })
  t.mock.method(ClaudeAcpAgent.prototype, 'resumeSession', async function (this: ClaudeAcpAgent) { return open(this, ran) })
  const put = (agent: ClaudeAcpAgent, mode: string) => {
    if (state.processes > 1 && state.refusals-- > 0) throw new Error('synthetic refusal')
    const session = agent.sessions[id]!
    session.modes = { ...session.modes, currentModeId: mode }
    session.configOptions = session.configOptions.map(option => option.id === 'mode' ? { ...option, currentValue: mode } as typeof option : option)
    return { configOptions: session.configOptions }
  }
  t.mock.method(ClaudeAcpAgent.prototype, 'setSessionMode', async function (this: ClaudeAcpAgent, { modeId }: { modeId: string }) { put(this, modeId); return {} })
  t.mock.method(ClaudeAcpAgent.prototype, 'setSessionConfigOption', async function (this: ClaudeAcpAgent, { configId, value }: { configId: string; value: string }) {
    return configId === 'mode' ? put(this, value) : { configOptions: this.sessions[id]!.configOptions }
  })
  t.mock.method(ClaudeAcpAgent.prototype, 'prompt', async function (this: ClaudeAcpAgent, { prompt }: { prompt: { text?: string }[] }) {
    sent.push(`${prompt[0]?.text ?? ''} on ${this.sessions[id]!.modes.currentModeId}`)
    return { stopReason: 'end_turn' }
  })
  const told: { id: string; currentValue?: unknown; _meta?: { harnessdesk?: { collaboration?: unknown } } }[][] = []
  const client = { sessionUpdate: async ({ update }: { update: { configOptions?: (typeof told)[number] } }) => { if (update.configOptions) told.push(update.configOptions) },
    requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }), extNotification: async () => {} }
  const agent = new HarnessDeskClaudeAgent(client as never, { stateDir: scratch('claude-modes-'), log: line => logged.push(line) })
  let own = false
  t.mock.method(agent as unknown as { runsAutonomousCycle(id: string): boolean }, 'runsAutonomousCycle', () => own)
  await agent.newSession({ cwd: scratch('claude-work-'), mcpServers: [] })
  const ask = (text: string) => agent.prompt({ sessionId: id, prompt: [{ type: 'text', text }] })
  await ask('one')
  await agent.setSessionMode({ sessionId: id, modeId: chosen })
  own = true
  await agent.setSessionConfigOption({ sessionId: id, configId: 'effort', value: 'low' })
  own = false
  return { agent, ask, id, logged, sent, state, shown: () => { const mode = told.at(-1)?.find(one => one.id === 'mode'); return [mode?.currentValue, (mode?._meta?.harnessdesk?.collaboration as { actValue?: string } | undefined)?.actValue] } }
}

test('a message does not go out on a wider mode than the one chosen when a new process will not take that one', async t => {
  const { ask, sent, shown, state } = await modes(t, 'bypassPermissions', 'plan', 4)
  const refused = /^Claude Code did not go back to Plan Mode, so your message was not sent\. Send it again, or choose another mode\.$/
  await assert.rejects(ask('two'), (error: Error) => refused.test(error.message))
  assert.deepEqual([sent, state.processes, shown()], [['one on bypassPermissions'], 2, ['plan', 'default']], 'the mode shown is the one the next message goes on, and leaving it goes to the ordinary one')
  // What was chosen is kept, and tried again with the next message; the process is not started anew for it.
  state.refusals = 1
  await assert.rejects(ask('three'), (error: Error) => refused.test(error.message))
  await ask('four')
  assert.deepEqual([sent, state.processes], [['one on bypassPermissions', 'four on plan'], 2])
})

test('another mode chosen after that is the one the next message goes on', async t => {
  for (const by of ['mode', 'option'] as const) {
    const { agent, ask, id, sent, state } = await modes(t, 'bypassPermissions', 'plan', 9)
    await assert.rejects(ask('two'), /did not go back to Plan Mode/)
    state.refusals = 0
    if (by === 'mode') await agent.setSessionMode({ sessionId: id, modeId: 'acceptEdits' })
    else await agent.setSessionConfigOption({ sessionId: id, configId: 'mode', value: 'acceptEdits' })
    await ask('three')
    assert.deepEqual(sent, ['one on bypassPermissions', 'three on acceptEdits'], by)
    t.mock.restoreAll()
  }
})

test('a new process that asks more than the mode chosen, or takes it, holds nothing back', async t => {
  for (const [ran, chosen, refusals, on] of [['default', 'bypassPermissions', 9, 'default'], ['plan', 'default', 9, 'plan'], ['bypassPermissions', 'plan', 0, 'plan'], ['acceptEdits', 'default', 0, 'default']] as const) {
    const { ask, sent } = await modes(t, ran, chosen, refusals)
    await ask('two')
    assert.deepEqual(sent, [`one on ${ran}`, `two on ${on}`])
    t.mock.restoreAll()
  }
})

test('a bridge that cannot follow the end of a process says so once', t => {
  const held = Object.getOwnPropertyDescriptor(ClaudeAcpAgent.prototype, 'closeQueryStream')!
  t.after(() => Object.defineProperty(ClaudeAcpAgent.prototype, 'closeQueryStream', held))
  delete (ClaudeAcpAgent.prototype as unknown as { closeQueryStream?: unknown }).closeQueryStream
  const logged: string[] = []
  new HarnessDeskClaudeAgent({ sessionUpdate: async () => {}, requestPermission: async () => ({}) } as never, { stateDir: scratch('claude-no-end-'), log: line => logged.push(line) })
  assert.equal(logged.filter(line => /end of a Claude Code process cannot be followed/.test(line)).length, 1)
})

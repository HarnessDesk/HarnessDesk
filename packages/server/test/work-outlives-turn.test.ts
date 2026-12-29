import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cpSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime, type AcpAgentConfig } from '@harnessdesk/adapter-acp'
import type { AgentEvent, BackgroundTask, NoticeItem, Session, SubagentItem, Turn } from '@harnessdesk/protocol'

import type { HostOptions } from '../src/index.js'
import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop, until } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

/**
 * Work that outlives a turn is work.
 *
 * A dev server, a long test run or a sub-agent goes on after the turn that
 * started it, in the agent's own process. The desk ends that process by itself
 * in several places: the half-hourly question about models, a new install, a
 * changed key, the rest of a quiet conversation. None of them may end the work.
 */

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const savedTurns = (home: string): number => {
  const db = new DatabaseSync(join(home, 'sessions.sqlite'))
  try { return db.prepare("SELECT count(*) AS n FROM turns WHERE json_extract(payload,'$.turn.status')='completed'").get()!['n'] as number } finally { db.close() }
}
/** Quick enough that several rests pass within a pause. */
const SOON = 60
const SEVERAL = SOON * 8

const desk = async (t: TestContext, options: Partial<HostOptions> = {}, env: Record<string, string> = {}, config: Partial<AcpAgentConfig> = {}) => {
  const dir = tempDir('hd-outlives-')
  const spawns = join(dir, 'spawns.txt')
  const runtime = new AcpRuntime({
    id: 'outlives', name: 'Outlives', command: process.execPath, args: [PEER],
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_SPAWNS: spawns, FAKE_ACP_TASKS: '1', ...env }, ...config,
  })
  const rig = await start({ catalogRefreshMs: 0, idleStopMs: 60_000, sessionRestMs: 0, ...options }, undefined, runtime as unknown as FakeRuntime)
  const client = await Client.connect(rig.server)
  t.after(async () => { client.close(); await stop(rig) })
  const { id } = await client.call('session/create', { runtime: 'outlives', options: { cwd: dir } }) as Session
  const at = { runtime: 'outlives', sessionId: id }
  const record = () => rig.host.registry.get(runtime.info.id, id)!
  /** Says it, and waits for the turn to be over: what is left after that is what outlived it. */
  const say = async (text: string) => {
    const ended = () => client.events.filter((event: AgentEvent) => event.type === 'turn/completed').length
    const before = ended()
    await client.call('turn/send', { ...at, input: [{ type: 'text', text }] })
    await until(() => ended() > before && record().running.size === 0)
  }
  const starts = async () => (await readFile(spawns, 'utf8').catch(() => '')).split('\n').filter(Boolean).length
  const tasks = (): readonly Pick<BackgroundTask, 'label' | 'state'>[] => record().tasks.map(({ label, state }) => ({ label, state }))
  const helpers = () => record().session.turns.flatMap(turn => turn.items).filter((item): item is SubagentItem => item.type === 'subagent')
    .map(item => `${item.status} ${item.members[0]?.state}`)
  /** What the timer does each half-hour: a window that comes back asks through the same door. */
  const halfHour = async () => {
    const { refreshed, reason } = await client.call('runtime/refreshCatalog', { runtime: 'outlives', background: true }) as { refreshed: boolean; reason?: string }
    return { refreshed, ...(reason ? { reason } : {}) }
  }
  return { ...rig, halfHour, dir, agent: runtime, client, at, record, say, starts, tasks, helpers }
}

test('the half-hourly question about models leaves a background task running, and is asked once it has ended', async t => {
  const { say, starts, tasks, record, halfHour } = await desk(t)
  await say('bg npm run dev')
  const before = await starts()
  assert.deepEqual(await halfHour(), { refreshed: false, reason: 'Outlives still runs “Run npm run dev”; it will re-read once that finishes.' })
  assert.equal(await starts(), before, 'the agent was not started anew under the task')
  assert.deepEqual(tasks(), [{ label: 'Run npm run dev', state: 'running' }])
  assert.ok(record().live, 'the conversation is still open')
  await say('endbg t1')
  assert.deepEqual(await halfHour(), { refreshed: true }, 'the next one asks by itself')
  assert.equal(await starts(), before + 1)
})

test('the half-hourly question about models leaves a sub-agent running', async t => {
  const { say, starts, helpers, halfHour } = await desk(t)
  await say('deleg spawn')
  const before = await starts()
  assert.deepEqual(await halfHour(), { refreshed: false, reason: 'Outlives still runs “Explore”; it will re-read once that finishes.' })
  assert.equal(await starts(), before)
  assert.deepEqual(helpers(), ['inProgress running'])
  await say('deleg finish')
  assert.deepEqual(await halfHour(), { refreshed: true })
})

test('the half-hourly question about models does not take back a question to the person', async t => {
  const { say, starts, record, client, at, halfHour } = await desk(t)
  await say('ask for leave after the turn')
  await until(() => record().approvals.size === 1)
  const before = await starts()
  assert.deepEqual(await halfHour(), { refreshed: false, reason: 'Outlives waits for your answer; it will re-read once it has one.' })
  assert.equal(await starts(), before)
  const [ask] = [...record().approvals.keys()]
  await client.call('approval/respond', { ...at, approvalId: ask!, decision: { type: 'option', optionId: 'yes' } })
  await until(() => record().approvals.size === 0)
  assert.deepEqual(await halfHour(), { refreshed: true })
})

for (const reached of [true, false]) test(`a quiet conversation is not let go while its sub-agent works (Stop ${reached ? 'reaches' : 'does not reach'} it)`, async t => {
  const { say, helpers, record } = await desk(t, { sessionRestMs: SOON, idleStopMs: SOON }, {}, { cancelLeavesSubagents: reached })
  await say('deleg spawn')
  await pause(SEVERAL)
  assert.ok(record().live, 'still held')
  assert.deepEqual(helpers(), ['inProgress running'])
  await say('deleg finish')
  await until(() => record().live === null, 5_000, 'the rest that waited')
})

test('a refresh the person presses says what still runs, and a key or a new install waits for it too', async t => {
  let version = '1.0.0'
  const { say, starts, tasks, client, agent } = await desk(t, {}, {}, {
    secrets: [{ env: 'HD_FAKE_ONLY_KEY', label: 'Fake key' }],
    resolveLaunch: async () => ({ command: process.execPath, args: [PEER], version, env: { FAKE_ACP_AGENT_VERSION: version } }),
  })
  await say('bg npm run dev')
  await say('deleg spawn')
  const before = await starts()
  const pressed = await client.call('runtime/refreshCatalog', { runtime: 'outlives' }) as { refreshed: boolean; reason?: string }
  assert.deepEqual([pressed.refreshed, pressed.reason], [false, 'Outlives still runs “Run npm run dev” and one more; it will re-read once they finish.'])
  assert.equal(await agent.reloadSecrets(), 'busy')
  version = '2.0.0'
  assert.partialDeepStrictEqual(await agent.checkInstallation(), { changed: true, restarted: false })
  assert.equal(await starts(), before)
  await say('deleg finish')
  assert.equal(((await client.call('runtime/refreshCatalog', { runtime: 'outlives' })) as { reason?: string }).reason,
    'Outlives still runs “Run npm run dev”; it will re-read once that finishes.')
  assert.deepEqual(tasks(), [{ label: 'Run npm run dev', state: 'running' }])
  await say('endbg t1')
  assert.equal(await agent.reloadSecrets(), 'restarted')
})

test('nothing that said it runs for ever keeps an agent once its process has gone', async t => {
  const { say, starts, record, agent, dir } = await desk(t, { sessionRestMs: SOON, idleStopMs: SOON })
  await say('bg npm run dev')
  await say('deleg spawn')
  const pids = (await readFile(join(dir, 'spawns.txt'), 'utf8')).split('\n').filter(Boolean).map(Number)
  for (const pid of pids) try { process.kill(pid) } catch { /* it had ended */ }
  await until(() => agent.health().state === 'unavailable' && record().live === null)
  const before = await starts()
  await agent.refreshCatalog()
  assert.equal(agent.health().state, 'ready')
  assert.equal(await starts(), before + 1)
  await until(() => agent.health().state === 'idle', 5_000, 'the agent that has nothing to do')
})

/** The lines in the chat about work that stopped, and how its sub-agents ended. */
const told = (turns: readonly Turn[]) => {
  const items = turns.flatMap(turn => turn.items)
  return {
    lines: items.filter((item): item is NoticeItem => item.type === 'notice').map(item => item.text).filter(text => text.includes(' stopped when ')),
    helpers: items.filter((item): item is SubagentItem => item.type === 'subagent').map(item => `${item.status} ${item.members[0]?.state}`),
  }
}

test('a quit is asked about while a task or a sub-agent goes on, and not once they are over', async t => {
  const { say, host, client, at } = await desk(t)
  const working = () => [host.workInProgress(), host.workingConversations()]
  const run = { chats: 1, several: false }
  assert.deepEqual(working(), [0, 0])
  await say('bg npm run dev')
  assert.deepEqual(working(), [1, 1])
  assert.deepEqual(host.workLeftRunning(), { ...run, work: '“Run npm run dev”' })
  await say('deleg spawn')
  assert.deepEqual(host.workLeftRunning(), { chats: 1, several: true, work: '“Run npm run dev” and “Explore”' })
  await say('endbg t1')
  assert.deepEqual(working(), [1, 1])
  await client.call('turn/send', { ...at, input: [{ type: 'text', text: 'slow work please' }] })
  await until(() => host.workLeftRunning()?.chats === 0, 5_000, 'the turn, which can be continued')
  assert.deepEqual(host.workLeftRunning(), { chats: 0, several: false, work: '“Explore”' })
  await client.call('turn/interrupt', at)
  await until(() => host.workLeftRunning()?.chats === 1)
  await say('deleg finish')
  assert.deepEqual([...working(), host.workLeftRunning()], [0, 0, null])
})

test('a new key says what it waits for, and is used soon after the last work has ended', async t => {
  const { say, starts, client, tasks } = await desk(t, {}, {}, { secrets: [{ env: 'HD_FAKE_ONLY_KEY', label: 'Fake key', optional: true }] })
  const key = { runtime: 'outlives', methodId: 'apiKey:HD_FAKE_ONLY_KEY' }
  await say('bg npm run dev')
  const before = await starts()
  t.mock.timers.enable({ apis: ['setInterval'] })
  try {
    assert.deepEqual(await client.call('runtime/apiKey/store', { ...key, value: 'placeholder' }),
      { applied: 'busy', waits: 'Outlives still runs “Run npm run dev”; the new key is used once that ends or is stopped.' })
    assert.deepEqual(await client.call('runtime/apiKey/clear', key),
      { applied: 'busy', waits: 'Outlives still runs “Run npm run dev”; the old key is dropped once that ends or is stopped.' })
    t.mock.timers.tick(20_000)
    await pause(200)
    assert.deepEqual([await starts(), tasks()[0]?.state], [before, 'running'], 'not while it runs')
    await say('endbg t1')
    t.mock.timers.tick(5_000)
    await pause(200)
    assert.equal(await starts(), before, 'nor at once: the agent may go back to work to answer the report')
    t.mock.timers.tick(5_000)
    for (const end = Date.now() + 5_000; await starts() === before && Date.now() < end;) await pause(20)
    assert.equal(await starts(), before + 1)
    await until(() => client.events.some(event => event.type === 'account/changed'))
    t.mock.timers.tick(60_000)
    await pause(200)
    assert.equal(await starts(), before + 1, 'once')
  } finally { t.mock.timers.reset() }
})

test('a pressed refresh can be had all the same over background work, and only over that', async t => {
  const { say, starts, tasks, client, at, record } = await desk(t)
  const refresh = (extra: object = {}) => client.call('runtime/refreshCatalog', { runtime: 'outlives', ...extra }) as Promise<{ refreshed: boolean; reason?: string; anyway?: true }>
  const answer = async (extra?: object) => { const { refreshed, anyway } = await refresh(extra); return { refreshed, anyway } }
  await say('bg npm run dev')
  const before = await starts()
  assert.deepEqual(await answer(), { refreshed: false, anyway: true })
  assert.deepEqual(await answer({ background: true, anyway: true }), { refreshed: false, anyway: true }, 'never by itself')
  await client.call('turn/send', { ...at, input: [{ type: 'text', text: 'slow work please' }] })
  await until(() => record().running.size > 0)
  assert.deepEqual(await answer({ anyway: true }), { refreshed: false, anyway: undefined }, 'a turn is not given up this way')
  await client.call('turn/interrupt', at)
  await until(() => record().running.size === 0)
  assert.equal(await starts(), before)
  assert.deepEqual(await answer({ anyway: true }), { refreshed: true, anyway: undefined })
  assert.equal(await starts(), before + 1)
  await until(() => tasks()[0]?.state === 'stopped')
})

test('work that goes with an agent that died reads as stopped, until it is cleared', async t => {
  const { say, tasks, record, client, at, agent, dir } = await desk(t)
  await say('bg npm run dev')
  await say('deleg spawn')
  for (const pid of (await readFile(join(dir, 'spawns.txt'), 'utf8')).split('\n').filter(Boolean).map(Number)) try { process.kill(pid) } catch { /* it had ended */ }
  await until(() => agent.health().state === 'unavailable' && record().live === null && told(record().session.turns).lines.length > 0)
  const stopped = [{ label: 'Run npm run dev', state: 'stopped' }]
  assert.deepEqual(tasks(), stopped)
  const shown = () => client.events.filter((event): event is Extract<AgentEvent, { type: 'session/tasks' }> => event.type === 'session/tasks').at(-1)?.tasks
  await until(() => shown()?.[0]?.state === 'stopped', 5_000, 'the window to hear of it')
  assert.deepEqual(shown()?.map(task => task.stoppable), [false])
  assert.deepEqual(told(record().session.turns), { lines: ['“Run npm run dev” stopped when Outlives stopped.'], helpers: ['completed stopped'] })
  await agent.refreshCatalog()
  await say('hello')
  const listed = async () => (await client.call('tasks/list', at) as readonly BackgroundTask[]).map(({ label, state }) => ({ label, state }))
  assert.deepEqual(await listed(), stopped, 'the next process knows nothing of it')
  await client.call('tasks/clear', at)
  assert.deepEqual([tasks(), await listed()], [[], []])
})

for (const ending of ['a quit', 'a crash']) test(`work that ${ending} ended reads as stopped after the next start`, async t => {
  const dir = tempDir('hd-outlives-quit-')
  const agent = () => new AcpRuntime({
    id: 'outlives', name: 'Outlives', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_TASKS: '1' },
  }) as unknown as FakeRuntime
  const first = await start({ catalogRefreshMs: 0 }, undefined, agent())
  const client = await Client.connect(first.server)
  const { id } = await client.call('session/create', { runtime: 'outlives', options: { cwd: dir } }) as Session
  for (const [index, text] of ['bg npm run dev', 'deleg spawn'].entries()) {
    await client.call('turn/send', { runtime: 'outlives', sessionId: id, input: [{ type: 'text', text }] })
    await until(() => client.events.filter(event => event.type === 'turn/completed').length > index)
  }
  // Beside it, a message waits for its time and a new chat starts: the question counts the chat, and what it says of each holds.
  await client.call('turn/queue', { runtime: 'outlives', sessionId: id, input: [{ type: 'text', text: 'for later' }], sendAt: Date.now() + 3_600_000 })
  await client.call('session/startRecovery/begin', { id: randomUUID(), text: 'Fix the parser', input: [{ type: 'text', text: 'Fix the parser' }], runtime: 'outlives', routeId: null,
    place: { cwd: dir, whole: true }, detail: 'HarnessDesk was closed or reloaded before this message was sent.' })
  const { host } = first
  assert.deepEqual([host.workingConversations(), host.startsInWindows(), host.startsAreKept(), host.workLeftRunning()],
    [2, 1, true, { chats: 1, work: '“Run npm run dev” and “Explore”', several: true }])
  let home = first.stateDir
  if (ending === 'a crash') {
    // The home as it lies on the disk then, once the last answer is saved. The lock names a desk that would be gone.
    await until(() => { cpSync(first.stateDir, home = join(tempDir('hd-crashed-'), 'home'), { recursive: true }); return savedTurns(home) === 2 }, 10_000, 'both turns on the disk')
    rmSync(join(home, 'desk-writer.lock'), { recursive: true, force: true })
  }
  client.close()
  await halt(first)
  const again = await start({ catalogRefreshMs: 0 }, home, agent())
  t.after(() => stop(again))
  const reader = await Client.connect(again.server)
  t.after(() => reader.close())
  const { turns } = await reader.call('session/read', { runtime: 'outlives', sessionId: id }) as Session
  assert.deepEqual(told(turns), { lines: ending === 'a quit' ? ['“Run npm run dev” stopped when HarnessDesk quit.'] : [], helpers: ['completed stopped'] })
  const queue = again.host.registry.queues().find(one => one.sessionId === id)?.queue
  assert.deepEqual([queue?.status, queue?.messages.flatMap(one => one.input.map(part => part.type === 'text' ? part.text : ''))], ['waiting', ['for later']], 'the timed message is kept, and still goes at its time')
  assert.deepEqual((await reader.call('session/startRecovery/list', {}) as readonly { text: string }[]).map(one => one.text), ['Fix the parser'], 'and the new chat\'s message is in the Inbox')
})

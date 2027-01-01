import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { CodexRuntime } from '@harnessdesk/adapter-codex'
import { agentClosedMessage, approvalId, itemId, runtimeId, sessionId, stoppedTurnLine, turnId, type AgentItem, type Session, type Turn } from '@harnessdesk/protocol'

import { keepBody } from '../src/adopt-replay.js'
import { CLOSED_CUT_MESSAGE, closedTurns, cutTurn, isCutOff, QUIT_CUT_MESSAGE } from '../src/cut-turn.js'
import { TranscriptStore } from '../src/transcripts.js'
import { Client, halt, start, stop } from './fixtures/harness.js'
import { FAKE_RUNTIME_ID, type FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

const item = (id: string, type: string, extra: object = {}): AgentItem =>
  ({ id, type, text: 'x', command: 'ls', cwd: '/', origin: 'agent', actions: [], content: [], summary: [], status: 'completed', ...extra }) as unknown as AgentItem
const turn = (id: string, items: AgentItem[], extra: Partial<Turn> = {}): Turn => ({ id: turnId(id), items, status: 'completed', ...extra })
const session = (turns: Turn[]): Session => ({
  id: sessionId('s1'), runtime: runtimeId('claude'), cwd: '/repo', status: { type: 'idle' }, createdAt: 1, updatedAt: 2, turns, itemsLoaded: true,
})
const withStore = async (fn: (store: TranscriptStore) => Promise<void>): Promise<void> => {
  const home = await mkdtemp(join(tmpdir(), 'hd-quit-cut-'))
  const dir = join(home, 'transcripts')
  await mkdir(dir)
  const store = new TranscriptStore(dir)
  try { await fn(store) } finally { await store.close(); await rm(home, { recursive: true, force: true }) }
}

const T0 = 1_000_000

test('a cut turn is failed with the interrupted code, its steps no longer pending, and timed to the cut', () => {
  const running = turn('t1', [item('u', 'userMessage'), item('c', 'command', { status: 'inProgress' })], { status: 'inProgress', startedAt: T0 })
  const cut = cutTurn(running, T0 + 33_000)
  assert.ok(isCutOff(cut))
  assert.equal(cut.error?.message, QUIT_CUT_MESSAGE)
  assert.equal(cut.durationMs, 33_000)
  assert.equal(cut.completedAt, T0 + 33_000)
  assert.deepEqual(cut.interruptedItems, ['c'])
  assert.equal((cut.items[1] as { status: string }).status, 'failed')
})

test('a turn the quit cut reloads as cut, with the time it ran, when the backend replays it as finished', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('c', 'command')]
    store.record(session([cutTurn(turn('t1', items, { status: 'inProgress', startedAt: T0 }), T0 + 33_000)]), { now: true })
    await store.flush()
    // The backend saw a start and no end; it calls the turn complete and stamps it with the replay.
    const replayed = await store.enrich(session([turn('t1', items, { startedAt: T0, completedAt: T0 + 9_000_000, durationMs: 95_000 })]))
    const read = replayed.turns[0]!
    assert.equal(read.status, 'failed')
    assert.ok(isCutOff(read))
    assert.equal(read.durationMs, 33_000, 'the hours the app stayed closed are not work')
    assert.equal(read.completedAt, T0 + 33_000)
  })
})

test('a turn the quit cut is not a stop: nobody stopped the work, so the Lead does not count one', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('c', 'command')]
    const cut = session([cutTurn(turn('t1', items, { status: 'inProgress', startedAt: T0 }), T0 + 33_000)])
    store.record(cut, { now: true })
    await store.flush()
    assert.equal(store.lastTurnStopped(cut.runtime, cut.id), false)
  })
})

test('a turn whose agent, or whose app, closed by itself finished nothing: the Lead reads it as stopped', async () => {
  const running = turn('t1', [item('u', 'userMessage'), item('c', 'command')], { status: 'inProgress', startedAt: T0 })
  for (const [name, last] of Object.entries({
    'its agent closed': cutTurn(running, T0 + 1, agentClosedMessage('Fake')), 'the app was killed, and the chat opened since': cutTurn(running, T0 + 1, CLOSED_CUT_MESSAGE),
    'the app was killed': running, stopped: { ...running, status: 'interrupted' as const },
  })) await withStore(async (store) => {
    const kept = session([last])
    store.record(kept, { now: true })
    await store.flush()
    assert.equal(store.lastTurnStopped(kept.runtime, kept.id), true, name)
  })
})

test('a turn with a start and no end, left by a crash, reads as cut at the last save, not as finished', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('c', 'command')]
    store.record(session([turn('t1', items, { status: 'inProgress', startedAt: T0 })]), { now: true })
    await store.flush()
    const replayed = await store.enrich(session([turn('t1', items, { startedAt: T0, durationMs: 95_000 })]))
    const read = replayed.turns[0]!
    assert.ok(isCutOff(read), 'cut, not finished')
    assert.equal(read.error?.message, CLOSED_CUT_MESSAGE)
    assert.ok((read.durationMs ?? 0) >= 0 && read.durationMs !== 95_000)
  })
})

test('a turn left without an end that the backend replays as stopped reads as cut, and its time stays where it was cut (#2701)', async () => {
  await withStore(async (store) => {
    // A command waiting on its approval when the desk went; the backend's replay has no word of it and no end time.
    const items = [item('u', 'userMessage'), item('c', 'command', { status: 'inProgress' })]
    store.record(session([turn('t1', items, { status: 'inProgress', startedAt: T0 })]), { now: true })
    await store.flush()
    const replayed = await store.enrich(session([turn('t1', [item('u', 'userMessage')], { status: 'interrupted', startedAt: T0 })]))
    const read = replayed.turns[0]!
    assert.ok(isCutOff(read), 'cut, as the host saw it')
    assert.equal(read.error?.message, CLOSED_CUT_MESSAGE)
    assert.equal(typeof read.completedAt, 'number', 'an end, so nothing counts on')
    assert.equal(read.durationMs, read.completedAt! - T0)
    assert.deepEqual(read.interruptedItems, ['c'])
  })
})

test('a turn the quit cut stays cut, with its time, when the backend replays it as stopped (#2701)', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('c', 'command', { status: 'inProgress' })]
    store.record(session([cutTurn(turn('t1', items, { status: 'inProgress', startedAt: T0 }), T0 + 33_000)]), { now: true })
    await store.flush()
    const replayed = await store.enrich(session([turn('t1', [item('u', 'userMessage')], { status: 'interrupted', startedAt: T0 })]))
    const read = replayed.turns[0]!
    assert.ok(isCutOff(read))
    assert.equal(read.durationMs, 33_000)
    assert.equal(read.completedAt, T0 + 33_000)
    assert.deepEqual(read.interruptedItems, ['c'])
  })
})

test('a turn the person stopped is left as the backend read it', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('a', 'assistantMessage')]
    const stopped = turn('t1', items, { status: 'interrupted', startedAt: T0, completedAt: T0 + 5_000 })
    store.record(session([stopped]), { now: true })
    await store.flush()
    const read = (await store.enrich(session([turn('t1', items, { status: 'interrupted', startedAt: T0 })]))).turns[0]!
    assert.equal(read.status, 'interrupted')
    assert.equal(read.completedAt, T0 + 5_000)
  })
})

test('a turn the host still has running is never read as cut', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('c', 'command')]
    store.record(session([turn('t1', items, { status: 'inProgress', startedAt: T0 })]), { now: true })
    await store.flush()
    store.hasRunningTurn = () => true
    const read = (await store.enrich(session([turn('t1', items, { startedAt: T0 })]))).turns[0]!
    assert.equal(read.status, 'completed', 'a live turn is left as the backend read it')
    store.hasRunningTurn = () => false
    assert.ok(isCutOff((await store.enrich(session([turn('t1', items, { startedAt: T0 })]))).turns[0]!))
  })
})

test('a conversation whose record is not loaded here has no running turn, so its in-progress turn reads as cut', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('c', 'command')]
    store.record(session([turn('t1', items, { status: 'inProgress', startedAt: T0 })]), { now: true })
    await store.flush()
    // The host has a running turn for some other conversation only.
    store.hasRunningTurn = (_runtime, id) => String(id) === 'someone-else'
    assert.ok(isCutOff((await store.enrich(session([turn('t1', items, { startedAt: T0 })]))).turns[0]!))
  })
})

test('a turn that finished is left as the backend read it', async () => {
  await withStore(async (store) => {
    const items = [item('u', 'userMessage'), item('a', 'assistantMessage')]
    store.record(session([turn('t1', items, { startedAt: T0, completedAt: T0 + 5_000, durationMs: 5_000 })]), { now: true })
    await store.flush()
    const read = (await store.enrich(session([turn('t1', items, { startedAt: T0 })]))).turns[0]!
    assert.equal(read.status, 'completed')
  })
})

const CODEX = fileURLToPath(new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url))
const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

test('quitting the host mid-turn records the turn as cut, and it is still cut after a relaunch', { timeout: 30_000 }, async (t) => {
  const cwd = tempDir('hd-quit-cut-work-')
  const peerStore = join(tempDir('hd-quit-cut-store-'), 'sessions.json')
  const peer = () => new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: peerStore } }) as unknown as FakeRuntime
  const first = await start({}, undefined, peer())
  const client = await Client.connect(first.server)
  const created = await client.call('session/create', { runtime: 'reader', options: { cwd } }) as Session
  await client.call('turn/send', { runtime: 'reader', sessionId: created.id, input: [{ type: 'text', text: 'slow work please' }] })
  await client.until(() => client.events.some(event => event.type === 'turn/started'), 10_000)
  client.close()
  await halt(first)
  const again = await start({}, first.stateDir, peer())
  t.after(() => stop(again))
  const reader = await Client.connect(again.server)
  t.after(() => reader.close())
  const read = await reader.call('session/read', { runtime: 'reader', sessionId: created.id }) as Session
  const last = read.turns.at(-1)!
  assert.equal(last.status, 'failed')
  assert.equal(last.error?.code, 'interrupted')
  assert.equal(last.error?.message, QUIT_CUT_MESSAGE)
  assert.ok((last.durationMs ?? 0) < 20_000)
})

test('an answer whose agent closed by itself says so, on the desk, in the window and when it is opened again', { timeout: 30_000 }, async (t) => {
  const first = await start()
  const client = await Client.connect(first.server)
  const { id } = await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: tempDir('hd-agent-closed-') } }) as Session
  const running = turn('t1', [item('u', 'userMessage'), item('a', 'assistantMessage'), item('c', 'command', { status: 'inProgress' })], { status: 'inProgress', startedAt: Date.now() - 5_000 })
  first.runtime.emit({ type: 'turn/started', sessionId: id, turn: running })
  const at = Date.now()
  first.runtime.emit({ type: 'session/detached', sessionId: id, ended: { message: agentClosedMessage('Fake'), at } })
  await client.until(() => client.events.some(event => event.type === 'session/detached'), 10_000)
  const last = async () => (await client.call('session/read', { runtime: FAKE_RUNTIME_ID, sessionId: id }) as Session).turns
  const read = (await last()).at(-1)!
  // The next message opens it again, and the backend has its own word for how the turn ended.
  first.runtime.sessions.delete(id)
  first.runtime.stored.set(String(id), [turn('t1', [item('u', 'userMessage')], { status: 'interrupted' })])
  await client.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: id, input: [{ type: 'text', text: 'Continue' }] })
  const above = (await last()).find(one => String(one.id) === 't1')!
  client.close()
  await halt(first)
  t.after(() => rm(first.stateDir, { recursive: true, force: true }))
  const store = new TranscriptStore(join(first.stateDir, 'transcripts'))
  t.after(() => store.close())
  const kept = (await store.recover(FAKE_RUNTIME_ID, id))!
  // The backend saw a start and no end, and calls it stopped.
  const replayed = (await store.enrich({ ...kept, turns: [turn('t1', [item('u', 'userMessage')], { status: 'interrupted' })] })).turns.at(-1)!
  for (const [where, one] of Object.entries({ read, above, kept: kept.turns.find(one => String(one.id) === 't1')!, replayed })) {
    assert.equal(stoppedTurnLine(one), 'Fake closed unexpectedly. Send a message to continue.', where)
    assert.equal(one.completedAt, at, where)
    assert.deepEqual(one.interruptedItems, ['c'], where)
  }
})

test('a Codex process that is killed in the middle of an answer: the chat says it closed', { timeout: 60_000 }, async (t) => {
  const home = tempDir('hd-codex-killed-')
  const claims = join(home, 'servers')
  await writeFile(claims, '')
  const codex = new CodexRuntime({ id: runtimeId('codex'), codexHome: home, binaryPath: CODEX, env: { FAKE_CODEX_MODE: 'hold', FAKE_CODEX_CLAIMS: claims } })
  const rig = await start({}, undefined, codex as unknown as FakeRuntime)
  t.after(() => stop(rig))
  const client = await Client.connect(rig.server)
  t.after(() => client.close())
  const { id } = await client.call('session/create', { runtime: 'codex', options: { cwd: home } }) as Session
  await client.call('turn/send', { runtime: 'codex', sessionId: id, input: [{ type: 'text', text: 'A long answer' }] })
  await client.until(() => client.events.some(event => event.type === 'turn/started'), 10_000)
  process.kill(Number((await readFile(claims, 'utf8')).trim().split('\n')[0]), 'SIGKILL')
  await client.until(() => client.events.some(event => event.type === 'session/detached'), 10_000)
  const { turns } = await client.call('session/read', { runtime: 'codex', sessionId: id }) as Session
  assert.equal(stoppedTurnLine(turns.at(-1)!), 'Codex closed unexpectedly. Send a message to continue.')
})

test('quitting while a command waits for its approval records that it never started, and a replay keeps that (#2701)', { timeout: 30_000 }, async (t) => {
  const first = await start()
  const client = await Client.connect(first.server)
  const { id } = await client.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: tempDir('hd-quit-ask-') } }) as Session
  const command = (name: string, extra: object = {}) => item(name, 'command', { status: 'inProgress', ...extra })
  const running = turn('t1', [item('u', 'userMessage'), command('asked'), command('typed-into'), command('asked-again', { output: 'denied' }), command('running')], { status: 'inProgress', startedAt: Date.now() - 5_000 })
  first.runtime.emit({ type: 'turn/started', sessionId: id, turn: running })
  const ask = (name: string, extra: object = {}) => first.runtime.emit({ type: 'approval/requested', approval: {
    id: approvalId(`ask-${name}`), type: 'command', sessionId: id, turnId: running.id, itemId: itemId(name), requestedAt: Date.now(), command: 'ls', cwd: '/', actions: [], options: [], ...extra } })
  ask('asked')
  ask('typed-into', { kind: 'stdin', input: 'y' })
  ask('asked-again')
  await client.until(() => client.events.filter(event => event.type === 'approval/requested').length === 3, 10_000)
  client.close()
  await halt(first)
  t.after(() => rm(first.stateDir, { recursive: true, force: true }))
  const store = new TranscriptStore(join(first.stateDir, 'transcripts'))
  t.after(() => store.close())
  const kept = (await store.recover(FAKE_RUNTIME_ID, id))!
  const cut = kept.turns.at(-1)!
  assert.ok(isCutOff(cut))
  assert.deepEqual(cut.interruptedItems, ['asked', 'typed-into', 'asked-again', 'running'])
  assert.deepEqual(cut.unstartedItems, ['asked'], 'a command that was typed into, or already had output, did start')
  const replayed = (await store.enrich({ ...kept, turns: [turn('t1', [item('u', 'userMessage')], { status: 'interrupted' })] })).turns.at(-1)!
  assert.deepEqual(replayed.unstartedItems, ['asked'])
  assert.equal(replayed.durationMs, cut.durationMs)
})

test('a stop is told once: the line the agent’s own record has for it does not follow the turn the desk knows was stopped', async () => {
  const items = [item('u', 'userMessage', { content: [{ type: 'text', text: 'Read the page' }] }), item('toolu_01', 'command')]
  const line = (id: string): Turn => turn(id, [item(`${id}-notice`, 'notice', { text: 'Interrupted' })])
  const next = turn('t3', [item('u3', 'userMessage', { content: [{ type: 'text', text: 'Go on' }] }), item('a3', 'assistantMessage', { text: 'Done' })])
  const stopped = turn('t1', items, { status: 'interrupted', startedAt: T0, completedAt: T0 + 3_000 })
  const ends: [string, Turn, string][] = [
    ['stopped by hand', stopped, 'Stopped. Send a message to continue.'],
    ['quit', cutTurn(turn('t1', items, { status: 'inProgress', startedAt: T0 }), T0 + 3_000), QUIT_CUT_MESSAGE],
    ['killed', turn('t1', items, { status: 'inProgress', startedAt: T0 }), CLOSED_CUT_MESSAGE],
  ]
  for (const [how, held, says] of ends) await withStore(async (store) => {
    store.record(session([held]), { now: true })
    await store.flush()
    // Claude Code can write it more than once.
    const replay = session([turn('t1', items), line('t2'), line('t2b')])
    for (const read of [await store.enrich(replay), store.enrichReplay(replay, session([held])), keepBody(replay, { turns: closedTurns([held], T0 + 3_000) })]) {
      assert.deepEqual(read.turns.map(one => String(one.id)), ['t1'], how)
      assert.equal(stoppedTurnLine(read.turns[0]!), says, how)
    }
    // Read once more after the person went on, with what the desk then holds.
    const later = session([turn('t1', items), line('t2'), next])
    assert.deepEqual((await store.enrich(later)).turns.map(one => String(one.id)), ['t1', 't3'], how)
    assert.deepEqual(keepBody(later, { turns: closedTurns([held, next], T0 + 3_000) }).turns.map(one => String(one.id)), ['t1', 't3'], how)
  })
  // Where the desk saw no stop, the line is all that tells of one.
  await withStore(async (store) => {
    store.record(session([turn('t1', items)]), { now: true })
    await store.flush()
    assert.deepEqual((await store.enrich(session([turn('t1', items), line('t2')]))).turns.map(one => String(one.id)), ['t1', 't2'])
    assert.deepEqual(keepBody(session([turn('t1', items), line('t2')]), { turns: [turn('t1', items)] }).turns.map(one => String(one.id)), ['t1', 'record-t2'])
  })
})

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { Host, Logger, StateStore } from '../src/index.js'

const FAKE = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

test('host calls wait for an adapter-owned last-handle stop before reopening', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-release-race-'))
  const runtime = new AcpRuntime({ id: 'shared', name: 'Shared', command: process.execPath, args: [FAKE],
    sharedSessionProcess: true, env: { FAKE_ACP_NO_CLOSE: '1', FAKE_ACP_STORE: join(dir, 'store.json') } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 0, sessionRestMs: 0 })
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  t.after(async () => { release(); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  host.register(runtime)
  await host.start()
  await waitFor(() => runtime.health().state === 'ready')
  const session = await runtime.createSession({ cwd: dir })
  await runtime.listSkills()
  const connection = runtime.connectionFor(session.id)
  const stop = connection.stop.bind(connection)
  let entered!: () => void
  const entering = new Promise<void>(resolve => { entered = resolve })
  connection.stop = async () => {
    const stopped = stop()
    entered()
    await barrier
    await stopped
  }
  const closing = session.close()
  await entering
  const listing = host.call('session/list', { runtime: runtime.info.id })
  const opening = host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } })
  const results = Promise.allSettled([listing, opening])
  release()
  await closing
  assert.deepEqual((await results).map(result => result.status), ['fulfilled', 'fulfilled'])
  assert.equal(runtime.health().state, 'ready')
})

const waitFor = async (check: () => boolean, timeout = 3_000): Promise<void> => {
  const deadline = Date.now() + timeout
  while (!check()) {
    assert.ok(Date.now() < deadline, 'host lifecycle did not settle')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

const hello = (): { type: 'text'; text: string }[] => [{ type: 'text', text: 'Hello' }]

for (const shared of [true, false]) for (const release of ['quiet', 'explicit'] as const) {
  test(`ACP accepts another turn while the last ${shared ? 'shared' : 'worker'} handle closes (${release})`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-reopen-shared-'))
    const runtime = new AcpRuntime({ id: 'shared', name: 'Shared', command: process.execPath, args: [FAKE],
      sharedSessionProcess: shared, env: { FAKE_ACP_NO_CLOSE: '1', FAKE_ACP_STORE: join(dir, 'store.json') } })
    const host = new Host({ state: new StateStore(join(dir, 'state.json')), logger: new Logger('test', { console: false }),
      catalogRefreshMs: 0, idleStopMs: 60_000, sessionRestMs: release === 'quiet' ? 40 : 0 })
    let finishStop!: () => void
    const stopped = new Promise<void>(resolve => { finishStop = resolve })
    t.after(async () => { finishStop(); try { await host.dispose() } finally { await rm(dir, { recursive: true, force: true }) } })
    host.register(runtime)
    await host.start()
    const { id } = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } })
    const params = { runtime: runtime.info.id, sessionId: id }
    const completed = new Set<string>()
    host.addBroadcaster(note => {
      if (note.method !== 'event') return
      const event = note.params.event
      if (event.type === 'turn/completed' && event.sessionId === id && event.turn.status === 'completed') completed.add(event.turn.id)
    })
    const send = async (text: string) => {
      completed.clear()
      const { turnId } = await host.call('turn/send', { ...params, input: [{ type: 'text', text }] })
      await waitFor(() => completed.has(turnId), 20_000)
    }
    await send('First turn')
    await host.call('session/close', params)
    await send('Second turn')
    const connection = runtime.connectionFor(id)
    const stop = connection.stop.bind(connection)
    let stopping = false
    connection.stop = async () => { stopping = true; await stopped; await stop() }
    const closing = release === 'explicit' ? host.call('session/close', params) : undefined
    await waitFor(() => stopping)
    const third = send('Third turn')
    await waitFor(() => host.registry.opens(runtime.info.id, id).pending > 0)
    finishStop()
    await closing
    await third
    const restored = host.registry.get(runtime.info.id, id)
    assert.ok(restored?.live)
    assert.ok(!restored.transcriptIncomplete)
    assert.deepEqual(restored.session.turns.flatMap(turn => turn.items.flatMap(item => item.type === 'assistantMessage' ? [item.text] : [])),
      ['hearing: First turn done.', 'hearing: Second turn done.', 'hearing: Third turn done.'])
  })
}

for (const method of ['session/resume', 'turn/send'] as const) {
  test(`a closed chat can use ${method} while its sibling releases their shared ACP process`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-acp-sibling-release-'))
    const runtime = new AcpRuntime({ id: 'shared', name: 'Shared', command: process.execPath, args: [FAKE],
      sharedSessionProcess: true, env: { FAKE_ACP_NO_CLOSE: '1', FAKE_ACP_STORE: join(dir, 'store.json') } })
    const host = new Host({ state: new StateStore(join(dir, 'state.json')), logger: new Logger('test', { console: false }),
      catalogRefreshMs: 0, idleStopMs: 0, sessionRestMs: 0 })
    let stopping = false, finishStop!: () => void
    const barrier = new Promise<void>(resolve => { finishStop = resolve })
    t.after(async () => {
      finishStop()
      try { await host.dispose() } finally { await rm(dir, { recursive: true, force: true }) }
    })
    host.register(runtime)
    await host.start()
    const options = { runtime: runtime.info.id, options: { cwd: dir } }
    const first = await host.call('session/create', options), sibling = await host.call('session/create', options)
    const params = { runtime: runtime.info.id, sessionId: first.id }
    const completed = new Set<string>()
    host.addBroadcaster(note => {
      if (note.method !== 'event') return
      const event = note.params.event
      if (event.type === 'turn/completed' && event.sessionId === first.id && event.turn.status === 'completed') completed.add(event.turn.id)
    })
    const initial = await host.call('turn/send', { ...params, input: hello() })
    await waitFor(() => completed.has(initial.turnId))
    await host.call('session/close', params)
    await host.call('session/resume', params)
    await host.call('session/close', params)

    const connection = runtime.connectionFor(sibling.id)
    const stop = connection.stop.bind(connection)
    connection.stop = async () => { stopping = true; await barrier; await stop() }
    const closing = host.call('session/close', { runtime: runtime.info.id, sessionId: sibling.id })
    await waitFor(() => stopping)
    const reopening = method === 'session/resume' ? host.call(method, params)
      : host.call(method, { ...params, input: [{ type: 'text', text: 'A second turn' }] })
    await waitFor(() => host.registry.opens(runtime.info.id, first.id).pending > 0)
    finishStop()
    const [result] = await Promise.all([reopening, closing])
    if ('turnId' in result) await waitFor(() => completed.has(result.turnId))
    const record = host.registry.get(runtime.info.id, first.id)
    assert.ok(record?.live)
    assert.deepEqual(record.session.turns.flatMap(turn => turn.items.flatMap(item => item.type === 'assistantMessage' ? [item.text] : [])),
      method === 'turn/send' ? ['hearing: Hello done.', 'hearing: A second turn done.'] : ['hearing: Hello done.'])
  })
}

test('a conversation reopened during host idle shutdown waits for the new ACP owner', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-reopen-during-idle-'))
  const runtime = new AcpRuntime({ id: 'rested', name: 'Rested', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json') } })
  const host = new Host({ state: new StateStore(join(dir, 'state.json')), logger: new Logger('test', { console: false }),
    catalogRefreshMs: 0, idleStopMs: 25, sessionRestMs: 25 })
  let resumeStop!: () => void
  const gate = new Promise<void>(resolve => { resumeStop = resolve })
  let stopping = false
  const stop = runtime.stopForIdle.bind(runtime)
  runtime.stopForIdle = async () => { stopping = true; await gate; return stop() }
  t.after(async () => { resumeStop(); await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  host.register(runtime)
  await host.start()
  const { id } = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } })
  const params = { runtime: runtime.info.id, sessionId: id }
  await host.call('turn/send', { ...params, input: hello() })
  await waitFor(() => stopping)
  const reopened = host.call('session/resume', params)
  await waitFor(() => host.registry.opens(runtime.info.id, id).pending > 0)
  resumeStop()
  await reopened
  assert.ok(host.registry.get(runtime.info.id, id)?.live)
})

for (const door of ['session/resume', 'turn/send'] as const) {
  test(`personal rest restores model and mode before ${door} on a peer that forgets picks`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-acp-rest-picks-'))
    const runtime = new AcpRuntime({ id: 'picks', name: 'Picks', command: process.execPath, args: [FAKE],
      env: { FAKE_ACP_STORE: join(dir, 'store.json') } })
    const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
      catalogRefreshMs: 0, idleStopMs: 25, sessionRestMs: 25 })
    t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
    host.register(runtime)
    await host.start()
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
    const params = { runtime: runtime.info.id, sessionId: session.id as never }
    for (const [optionId, value] of [['model', 'large'], ['mode', 'terse']] as const) {
      await host.call('session/options/set', { ...params, optionId, value })
    }
    // The agent stores a conversation at its first message, so only a prompted one can be reopened.
    await host.call('turn/send', { ...params, input: hello() })
    const record = host.registry.get(runtime.info.id, params.sessionId)!
    await waitFor(() => record.live === null)
    await host.call(door, { ...params, ...(door === 'turn/send' ? { input: [{ type: 'text', text: 'Continue' }] } : {}) })
    assert.deepEqual(record.live!.options().filter(option => ['model', 'mode'].includes(option.id))
      .map(option => [option.id, option.currentValue]).sort(), [['mode', 'terse'], ['model', 'large']])
  })
}

test('the rest keeps a conversation the agent was never prompted in, which it could not reopen', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-rest-unprompted-'))
  // Stores a conversation at its first message and lists nothing before it, as most agents do.
  const runtime = new AcpRuntime({ id: 'unprompted', name: 'Unprompted', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json') } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 25, sessionRestMs: 25 })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  host.register(runtime)
  await host.start()
  const drafted = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
  const prompted = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
  await host.call('turn/send', { runtime: runtime.info.id, sessionId: prompted.id as never, input: hello() })
  const spoken = host.registry.get(runtime.info.id, prompted.id as never)!
  // The sweep has had its chance once it has rested the conversation it may rest.
  await waitFor(() => spoken.live === null)
  // Nothing is stored for a conversation with no turn, so its handle is the only way back to it.
  const completed = new Promise<void>(resolve => {
    const off = runtime.subscribe(event => {
      if ('sessionId' in event && event.sessionId === drafted.id && event.type === 'turn/completed') { off(); resolve() }
    })
  })
  await host.call('turn/send', { runtime: runtime.info.id, sessionId: drafted.id as never, input: hello() })
  await completed
})

test('the rest keeps a conversation whose first prompt the agent rejected, which it could not reopen', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-rest-rejected-'))
  // Stores a conversation at its first accepted message, so a prompt it refuses leaves nothing to list.
  const runtime = new AcpRuntime({ id: 'rejected', name: 'Rejected', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json') } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 25, sessionRestMs: 25 })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  host.register(runtime)
  await host.start()
  const refused = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
  const prompted = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
  await host.call('turn/send', { runtime: runtime.info.id, sessionId: refused.id as never, input: [{ type: 'text', text: 'reject this prompt' }] })
  const refusedRecord = host.registry.get(runtime.info.id, refused.id as never)!
  await waitFor(() => refusedRecord.session.turns.some(turn => turn.status === 'failed'))
  await host.call('turn/send', { runtime: runtime.info.id, sessionId: prompted.id as never, input: hello() })
  const spoken = host.registry.get(runtime.info.id, prompted.id as never)!
  // The sweep has had its chance once it has rested the conversation it may rest.
  await waitFor(() => spoken.live === null)
  // The turn is on the record, but nothing is stored for it, so its handle is the only way back.
  assert.ok(refusedRecord.live, 'the handle of a conversation the agent never stored is kept')
  const completed = new Promise<void>(resolve => {
    const off = runtime.subscribe(event => {
      if ('sessionId' in event && event.sessionId === refused.id && event.type === 'turn/completed' && event.turn.status === 'completed') { off(); resolve() }
    })
  })
  await host.call('turn/send', { runtime: runtime.info.id, sessionId: refused.id as never, input: hello() })
  await completed
})

for (const door of ['session/resume', 'turn/send'] as const) {
  test(`a held pick the agent now greys does not make the conversation unopenable through ${door}`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hd-acp-rest-greyed-'))
    // Cannot honour the voice control once a stored conversation is opened again.
    const runtime = new AcpRuntime({ id: 'greyed', name: 'Greyed', command: process.execPath, args: [FAKE],
      env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_GREY_ON_LOAD: 'voice' } })
    const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
      catalogRefreshMs: 0, idleStopMs: 25, sessionRestMs: 25 })
    t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
    host.register(runtime)
    await host.start()
    const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
    const params = { runtime: runtime.info.id, sessionId: session.id as never }
    await host.call('session/options/set', { ...params, optionId: 'voice', value: 'pirate' })
    await host.call('turn/send', { ...params, input: hello() })
    const record = host.registry.get(runtime.info.id, params.sessionId)!
    await waitFor(() => record.live === null)
    await host.call(door, { ...params, ...(door === 'turn/send' ? { input: hello() } : {}) })
    assert.equal(record.live!.options().find(option => option.id === 'voice')?.currentValue, 'plain',
      'the pick had no place in the reopened conversation and was dropped')
    assert.equal(record.restedOptions, undefined, 'the held picks are spent')
  })
}

test('host close of a refused handle clears it and the following send streams a reply', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-refused-host-'))
  const runtime = new AcpRuntime({ id: 'refusal', name: 'Refusal', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_CLOSE_FAIL: '1' } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 0, sessionRestMs: 0 })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  host.register(runtime)
  await host.start()
  const session = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } }) as { id: string }
  const params = { runtime: runtime.info.id, sessionId: session.id as never }
  const record = host.registry.get(runtime.info.id, params.sessionId)!
  const old = record.live
  await host.call('session/close', params)
  assert.equal(record.live, null)
  let items = 0
  const completed = new Promise<void>(resolve => {
    const off = runtime.subscribe(event => {
      if (!('sessionId' in event) || event.sessionId !== params.sessionId) return
      if (event.type === 'item/started' || event.type === 'item/completed') items++
      if (event.type === 'turn/completed') { off(); resolve() }
    })
  })
  await host.call('turn/send', { ...params, input: [{ type: 'text', text: 'Reply after reopening' }] })
  await completed
  assert.notEqual(record.live, old)
  assert.ok(items > 0, 'reopened handle routes reply items to the host')
})

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { sessionId, wireCodeOf, type Approval } from '@harnessdesk/protocol'
import { AcpRuntime } from '../src/index.js'

const peer = fileURLToPath(new URL('./fixtures/fake-unified-grok.mjs', import.meta.url))

async function setup(t: TestContext, env: Record<string, string> = {}, unified = true) {
  const cwd = mkdtempSync(join(tmpdir(), 'hd-unified-'))
  const log = join(cwd, 'requests.jsonl')
  const runtime = new AcpRuntime({
    id: 'cursor', name: 'Cursor', command: process.execPath,
    resolveLaunch: async () => ({ command: process.execPath, args: [peer, 'agent', 'stdio'], version: '2.0.6',
      ...(unified ? { unified: { account: {}, secrets: [] } } : {}) }),
    env: { ...env, FAKE_UNIFIED_LOG: log },
    toolServer: { name: 'harnessdesk', command: 'unused-test-bridge', args: [] },
  })
  t.after(async () => { await runtime.dispose(); rmSync(cwd, { recursive: true, force: true }) })
  await runtime.start()
  return { runtime, cwd, calls: () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) }
}

test('unified ACP uses declared model and effort controls and gates a tool on the session permission request', { timeout: 10_000 }, async t => {
  const { runtime, cwd, calls } = await setup(t)
  const session = await runtime.createSession({ cwd })
  assert.deepEqual((await runtime.listModels()).map(m => m.id), ['auto', 'grok-4.7'])
  assert.equal(session.settings().model, 'auto')
  await session.setOption('model', 'grok-4.7')
  await session.setOption('effort', 'high')
  const approval = new Promise<Approval>(resolve => {
    const off = runtime.subscribe(event => { if (event.type === 'approval/requested') { off(); resolve(event.approval) } })
  })
  const finished = new Promise<void>(resolve => {
    const off = runtime.subscribe(event => { if (event.type === 'turn/completed') { off(); resolve() } })
  })
  await session.send([{ type: 'text', text: 'Update the file.' }])
  const request = await approval
  await session.respondToApproval(request.id, { type: 'option', optionId: 'deny' })
  await finished
  assert.ok(calls().some(m => m.result?.outcome?.optionId === 'deny'))
  assert.deepEqual(calls().filter(m => m.method === 'session/set_config_option').map(m => [m.params.configId, m.params.value]),
    [['model', 'grok-4.7'], ['reasoning_effort', 'high']])
  assert.deepEqual(calls().find(m => m.method === 'session/new' && m.params.cwd === cwd).params.mcpServers.map((s: {name: string}) => s.name), ['harnessdesk'])
  assert.equal(calls().some(m => m.method === 'session/set_model'), false)
})

test('unified ACP keeps session/set_model for a peer with only the v1 model list', async t => {
  const { runtime, cwd, calls } = await setup(t, { FAKE_LEGACY_MODEL: '1' })
  const session = await runtime.createSession({ cwd })
  await session.setOption('model', 'fallback')
  assert.ok(calls().some(m => m.method === 'session/set_model' && m.params.modelId === 'fallback'))
})

test('unified ACP tries the saved id through load with its session tools and reports a refused legacy chat', async t => {
  const { runtime, cwd, calls } = await setup(t)
  const old = sessionId('old-cursor-chat')
  await assert.rejects(runtime.resumeSession(old, { knownCwd: cwd }), e => wireCodeOf(e) === 'sessionContinuationAvailable')
  const load = calls().find(m => m.method === 'session/load' && m.params.sessionId === old)
  assert.deepEqual(load.params.mcpServers.map((s: {name: string}) => s.name), ['harnessdesk'])
  assert.equal(calls().some(m => m.method === 'session/resume'), false)
  assert.equal(calls().some(m => m.method === 'session/new' && m.params.cwd === cwd), false)
})

test('an unlisted unified chat without a recorded folder offers continuation and ignores caller cwd', async t => {
  const { runtime, cwd, calls } = await setup(t)
  const old = sessionId('unlisted-chat')
  await assert.rejects(runtime.resumeSession(old, { cwd }), e => wireCodeOf(e) === 'sessionContinuationAvailable')
  assert.ok(calls().some(call => call.method === 'session/list'))
  assert.ok(!calls().some(call => call.method === 'session/load' && call.params.sessionId === old))
})

test('an accepted native load continues with the stored Cursor id', async t => {
  const old = sessionId('known-cursor-chat')
  const { runtime, cwd, calls } = await setup(t, { FAKE_KNOWN_CHAT: old })
  const session = await runtime.resumeSession(old, { knownCwd: cwd })
  assert.equal(session.id, old)
  await session.setOption('effort', 'high')
  assert.ok(calls().some(call => call.method === 'session/set_config_option' && call.params.sessionId === old))
  assert.ok(!calls().some(call => call.method === 'session/new' && call.params.cwd === cwd))
})

test('unified ACP reports authentication required on new and load without offering a transcript continuation', async t => {
  const { runtime, cwd } = await setup(t, { FAKE_UNIFIED_SIGNED_OUT: '1' })
  await assert.rejects(runtime.createSession({ cwd }), /Authentication required/)
  await assert.rejects(runtime.resumeSession(sessionId('old-chat'), { knownCwd: cwd }), e =>
    e instanceof Error && /Authentication required/.test(e.message) && wireCodeOf(e) !== 'sessionContinuationAvailable')
})

for (const [code, message, continuation] of [
  [-32000, 'Session not found', true], [-32000, 'Cannot load legacy chat id', true],
  [-32602, 'No such conversation', true], [-32002, 'history not found', true], [-32603, 'Internal error', true],
  [-32000, 'Invalid session configuration', true], [-32000, 'The MCP server for this session was not found', true],
  [-32000, 'Request cancelled', false], [-32000, 'Connection lost', false],
  [-32602, 'Working directory does not exist', false], [-32603, 'Unauthorized', false],
  [-32603, 'Forbidden', false], [-32603, 'Permission denied', false],
] as const) {
  test(`unified load refusal classification: ${message}`, async t => {
    const { runtime, cwd } = await setup(t, { FAKE_LOAD_CODE: String(code), FAKE_LOAD_MESSAGE: message })
    await assert.rejects(runtime.resumeSession(sessionId('old-chat'), { knownCwd: cwd }), error =>
      error instanceof Error && error.message.includes(message) &&
      (wireCodeOf(error) === 'sessionContinuationAvailable') === continuation)
  })
}

for (const [name, data, continuation] of [
  ['connection reset', { message: 'Unable to load', code: 'ECONNRESET' }, false],
  ['HTTP authorization status', { message: 'Unable to load', response: { status: 403 } }, false],
  ['invalid working directory', { message: 'Unable to load', code: 'INVALID_WORKING_DIRECTORY' }, false],
  ['nested authentication refusal', { message: 'Unable to load', cause: { code: 'AUTH_REQUIRED' } }, false],
  ['unknown saved identity', { message: 'Unable to load', code: 'HISTORY_NOT_FOUND' }, true],
  ['request cwd', { cwd: '/project/unauthenticated', reason: 'history not found' }, true],
] as const) {
  test(`structured unified load error: ${name}`, async t => {
    const { runtime, cwd } = await setup(t, { FAKE_LOAD_CODE: '-32603', FAKE_LOAD_MESSAGE: 'Internal error',
      FAKE_LOAD_DATA: JSON.stringify(data) })
    await assert.rejects(runtime.resumeSession(sessionId('old-chat'), { knownCwd: cwd }), error =>
      error instanceof Error && error.message.includes('Internal error') &&
      (wireCodeOf(error) === 'sessionContinuationAvailable') === continuation)
  })
}

test('an opaque load error from a legacy peer keeps its ordinary reopen failure', async t => {
  const { runtime, cwd } = await setup(t, { FAKE_LOAD_CODE: '-32603', FAKE_LOAD_MESSAGE: 'Internal error' }, false)
  await assert.rejects(runtime.resumeSession(sessionId('old-chat'), { knownCwd: cwd }), error =>
    error instanceof Error && error.message === 'Internal error' && wireCodeOf(error) === null)
})

test('unified inventory resolves the vendor home in the selected seat environment', async t => {
  const inherited = process.env.GROK_HOME
  delete process.env.GROK_HOME
  t.after(() => {
    if (inherited === undefined) delete process.env.GROK_HOME
    else process.env.GROK_HOME = inherited
  })
  const seat = join(tmpdir(), 'isolated-seat')
  const explicit = join(tmpdir(), 'isolated-vendor')
  for (const [env, expected] of [
    [{ HOME: seat }, join(seat, '.grok')],
    [{ HOME: seat, GROK_HOME: explicit }, explicit],
    [{}, undefined],
  ] as const) {
    const runtime = new AcpRuntime({
      id: 'saved-cursor', name: 'Cursor', command: process.execPath, env,
      accountDependsOnLaunch: true,
      resolveLaunch: async () => ({
        command: process.execPath, args: [], version: '2.0.6 [unified]', unified: { account: {}, secrets: [] },
      }),
    })
    t.after(() => runtime.dispose())
    await runtime.discoverProgram()
    assert.deepEqual(runtime.inventoryProfile, expected ? { brand: 'grok', home: expected } : { brand: 'grok' })
  }
})

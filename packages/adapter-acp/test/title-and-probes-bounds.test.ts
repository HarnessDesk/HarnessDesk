import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { AgentEvent } from '@harnessdesk/protocol'

import { AcpRuntime } from '../src/index.js'

const FAKE = fileURLToPath(new URL('./fixtures/fake-acp-agent.mjs', import.meta.url))

const until = async (check: () => boolean | Promise<boolean>, what: string): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!await check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const scratch = async (t: { after(fn: () => Promise<void>): void }): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-title-bounds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const read = async (file: string): Promise<string> => readFile(file, 'utf8').catch(() => '')
const lines = async (file: string): Promise<string[]> => (await read(file)).trim().split('\n').filter(Boolean)
const methodsOf = async (file: string): Promise<string[]> =>
  (await lines(file)).map((line) => (JSON.parse(line) as { method: string }).method)
const listCalls = async (file: string): Promise<number> => (await lines(file)).filter((line) => line === 'session/list').length
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('an agent that never names the conversation is asked once, plus one retry, however many turns follow', async (t) => {
  const dir = await scratch(t)
  const log = join(dir, 'sequence.log')
  const runtime = new AcpRuntime({
    id: 'unnamed', name: 'Unnamed', command: process.execPath, args: [FAKE], titleRetryMs: 30,
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_PLACEHOLDER_TITLE: '1', FAKE_ACP_LIST_LOG: log },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: '/tmp/acp-unnamed' })
  for (const text of ['one', 'two', 'three']) {
    await session.send([{ type: 'text', text }])
    await pause(150)
  }
  // The row is in the session's own folder, untitled: one walk each, never the whole listing.
  assert.equal(await listCalls(log), 2)
})

test('the title is announced once and the agent is asked once when it had already named the conversation', async (t) => {
  const dir = await scratch(t)
  const log = join(dir, 'sequence.log')
  const runtime = new AcpRuntime({
    id: 'named-once', name: 'Named', command: process.execPath, args: [FAKE], titleRetryMs: 20,
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_LIST_LOG: log },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const titles: (string | null)[] = []
  runtime.subscribe((event: AgentEvent) => { if (event.type === 'session/title') titles.push(event.title) })
  const session = await runtime.createSession({ cwd: '/tmp/acp-named-once' })
  await session.send([{ type: 'text', text: 'hello' }])
  await pause(100)
  await session.send([{ type: 'text', text: 'again' }])
  await pause(500)
  assert.deepEqual(titles, ['A chat about hello'])
  assert.equal(await listCalls(log), 1)
})

test('a listing that fails once is retried, and the name is found then', async (t) => {
  const dir = await scratch(t)
  const log = join(dir, 'sequence.log')
  const runtime = new AcpRuntime({
    id: 'flaky', name: 'Flaky', command: process.execPath, args: [FAKE], titleRetryMs: 30,
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_LIST_LOG: log, FAKE_ACP_LIST_FAILS: 'once' },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const titles: (string | null)[] = []
  runtime.subscribe((event: AgentEvent) => { if (event.type === 'session/title') titles.push(event.title) })
  const session = await runtime.createSession({ cwd: '/tmp/acp-flaky' })
  await session.send([{ type: 'text', text: 'hello' }])
  await until(() => titles.length > 0, 'the retried name')
  assert.deepEqual(titles, ['A chat about hello'])
  assert.equal(await listCalls(log), 2)
})

for (const how of ['close', 'dispose'] as const) {
  test(`a conversation ${how === 'close' ? 'closed' : 'disposed'} before its name arrived is never named`, async (t) => {
    const dir = await scratch(t)
    const runtime = new AcpRuntime({
      id: `gone-${how}`, name: 'Gone', command: process.execPath, args: [FAKE], titleRetryMs: 100,
      env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_LATE_TITLE: 'Too late' },
    })
    t.after(() => runtime.dispose())
    await runtime.start()
    const titles: (string | null)[] = []
    runtime.subscribe((event: AgentEvent) => { if (event.type === 'session/title') titles.push(event.title) })
    const session = await runtime.createSession({ cwd: '/tmp/acp-gone' })
    await session.send([{ type: 'text', text: 'hello' }])
    if (how === 'close') await session.close()
    else await runtime.dispose()
    await pause(400)
    assert.deepEqual(titles, [])
  })
}

test('a real conversation survives the deletion of the probe beside it (#2300)', async (t) => {
  const dir = await scratch(t)
  const store = join(dir, 'store.json')
  const runtime = new AcpRuntime({
    id: 'survive', name: 'Survive', command: process.execPath, args: [FAKE],
    probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_DELETE: '1' },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const session = await runtime.createSession({ cwd: dir })
  await session.send([{ type: 'text', text: 'keep me' }])
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await runtime.defaultSessionOptions(dir)
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => (await read(join(dir, 'probes.jsonl'))).trim() === '', 'the probe was deleted')
  assert.deepEqual(Object.keys(JSON.parse(await read(store))), [String(session.id)], 'only the probe went')
})

for (const resumeOnly of [false, true]) {
  test(`a spare probe the agent no longer knows falls back to a new session (${resumeOnly ? 'resume only' : 'load'}) (#2300)`, async (t) => {
    const dir = await scratch(t)
    const store = join(dir, 'store.json')
    const opens = join(dir, 'opens.ndjson')
    const closes = join(dir, 'closes.log')
    const runtime = new AcpRuntime({
      id: 'forgotten', name: 'Forgotten', command: process.execPath, args: [FAKE],
      probeSessionsFile: join(dir, 'probes.jsonl'),
      env: {
        FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: opens, FAKE_ACP_CLOSES: closes,
        ...(resumeOnly ? { FAKE_ACP_RESUME_ONLY: '1' } : {}),
      },
    })
    t.after(() => runtime.dispose())
    await runtime.start()
    t.mock.timers.enable({ apis: ['setTimeout'] })
    await runtime.defaultSessionOptions(dir)
    t.mock.timers.tick(5_000)
    t.mock.timers.reset()
    await until(async () => (await read(closes)).trim() !== '', 'the probe rests')
    // The agent forgets it.
    await rm(store, { force: true })
    await runtime.defaultSessionOptions(dir, { mode: 'terse' })
    assert.deepEqual(await methodsOf(opens), ['session/new', resumeOnly ? 'session/resume' : 'session/load', 'session/new'])
    const recorded = await lines(join(dir, 'probes.jsonl'))
    assert.equal(recorded.length, 1, 'the forgotten id is no longer kept')
  })
}

test('an agent that offers resume only reopens the rested probe with it', async (t) => {
  const dir = await scratch(t)
  const opens = join(dir, 'opens.ndjson')
  const closes = join(dir, 'closes.log')
  const runtime = new AcpRuntime({
    id: 'resume-only', name: 'Resume', command: process.execPath, args: [FAKE],
    probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_RESUME_ONLY: '1', FAKE_ACP_OPENS: opens, FAKE_ACP_CLOSES: closes },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await runtime.defaultSessionOptions(dir)
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => (await read(closes)).trim() !== '', 'the probe rests')
  await runtime.defaultSessionOptions(dir, { mode: 'terse' })
  assert.deepEqual(await methodsOf(opens), ['session/new', 'session/resume'])
})

test('a rested probe is only reopened under the folder it was opened in', async (t) => {
  const dir = await scratch(t)
  const opens = join(dir, 'opens.ndjson')
  const closes = join(dir, 'closes.log')
  const runtime = new AcpRuntime({
    id: 'folders', name: 'Folders', command: process.execPath, args: [FAKE],
    probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: opens, FAKE_ACP_CLOSES: closes },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await runtime.defaultSessionOptions(dir)
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => (await read(closes)).trim() !== '', 'the probe rests')
  await runtime.defaultSessionOptions(join(dir, 'elsewhere'), { mode: 'terse' })
  assert.deepEqual(await methodsOf(opens), ['session/new', 'session/new'])
})


for (const readHistory of ['list', 'search'] as const) {
  test(`a concurrent ${readHistory} caches the title without suppressing its live announcement (#2483)`, async (t) => {
    const dir = await scratch(t)
    const gate = join(dir, 'listing.gate')
    await writeFile(gate, '')
    const runtime = new AcpRuntime({
      id: 'title-race', name: 'Title race', command: process.execPath, args: [FAKE],
      env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_TITLE_LIST_GATE: gate },
    })
    t.after(() => runtime.dispose())
    await runtime.start()
    const titles: (string | null)[] = []
    let history: Promise<unknown> | undefined
    runtime.subscribe((event) => {
      if (event.type === 'session/title') titles.push(event.title)
      if (event.type === 'turn/completed') history = readHistory === 'list' ? runtime.listSessions() : runtime.searchSessions('hello')
    })
    const session = await runtime.createSession({ cwd: dir })
    await session.send([{ type: 'text', text: 'hello' }])
    await until(async () => await read(`${gate}.entered`) !== '', 'post-turn listing started')
    await history
    assert.equal(runtime.titleOf(session.id), 'A chat about hello')
    await rm(gate)
    await until(async () => await read(`${gate}.released`) !== '', 'post-turn listing released')
    await pause(50)
    assert.deepEqual(titles, ['A chat about hello'])
  })
}

test('a deleted conversation ignores a title snapshot still in flight (#2483)', async (t) => {
  const dir = await scratch(t)
  const gate = join(dir, 'listing.gate')
  await writeFile(gate, '')
  const runtime = new AcpRuntime({
    id: 'deleted-title', name: 'Deleted title', command: process.execPath, args: [FAKE],
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_DELETE: '1', FAKE_ACP_TITLE_LIST_GATE: gate },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const titles: (string | null)[] = []
  runtime.subscribe((event) => { if (event.type === 'session/title') titles.push(event.title) })
  const session = await runtime.createSession({ cwd: dir })
  await session.send([{ type: 'text', text: 'hello' }])
  await until(async () => await read(`${gate}.entered`) !== '', 'post-turn listing started')
  await runtime.deleteSession(session.id)
  await rm(gate)
  await until(async () => await read(`${gate}.released`) !== '', 'stale listing released')
  await pause(50)
  assert.equal(runtime.titleOf(session.id), null)
  assert.deepEqual(titles, [])
})

test('a reopened conversation gets another title lookup when closing cancelled its retry (#2483)', async (t) => {
  const dir = await scratch(t)
  const log = join(dir, 'listing.log')
  const store = join(dir, 'store.json')
  const runtime = new AcpRuntime({
    id: 'reopened-title', name: 'Reopened title', command: process.execPath, args: [FAKE], titleRetryMs: 5_000,
    env: { FAKE_ACP_STORE: store, FAKE_ACP_PLACEHOLDER_TITLE: '1', FAKE_ACP_LIST_LOG: log },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const titles: (string | null)[] = []
  runtime.subscribe((event) => { if (event.type === 'session/title') titles.push(event.title) })
  const session = await runtime.createSession({ cwd: dir })
  await session.send([{ type: 'text', text: 'hello' }])
  await until(async () => await listCalls(log) === 1, 'initial lookup')
  await pause(50)
  await session.close()
  const saved = JSON.parse(await read(store))
  saved[String(session.id)].title = 'Named while closed'
  await writeFile(store, JSON.stringify(saved))
  const reopened = await runtime.resumeSession(session.id, { cwd: dir })
  await reopened.send([{ type: 'text', text: 'again' }])
  await pause(100)
  assert.deepEqual(titles, ['Named while closed'])
})

test('a probe whose deletion failed is retried before another probe is opened (#2483)', async (t) => {
  const dir = await scratch(t)
  const gate = join(dir, 'delete.gate')
  const store = join(dir, 'store.json')
  const opens = join(dir, 'opens.ndjson')
  await writeFile(gate, '')
  const runtime = new AcpRuntime({
    id: 'retry-delete', name: 'Retry delete', command: process.execPath, args: [FAKE], probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_DELETE: '1', FAKE_ACP_DELETE_FAIL_WHILE: gate, FAKE_ACP_OPENS: opens },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await runtime.defaultSessionOptions(dir)
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => await read(`${gate}.attempted`) !== '', 'first deletion failed')
  const oldIds = Object.keys(JSON.parse(await read(store)))
  await rm(gate)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await runtime.defaultSessionOptions(dir, { mode: 'terse' })
  assert.deepEqual(await methodsOf(opens), ['session/new', 'session/new'])
  const newIds = Object.keys(JSON.parse(await read(store)))
  assert.equal(newIds.length, 1, 'the failed probe was deleted before its replacement')
  assert.ok(!oldIds.includes(newIds[0]!))
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => Object.keys(JSON.parse(await read(store))).length === 0, 'retried deletion succeeded')
  // The peer deletes the probe before answering. The host clears its
  // ledger after receiving that answer.
  await until(async () => (await read(join(dir, 'probes.jsonl'))).trim() === '', 'host cleared the deleted probe')
})

for (const attempt of ['initial lookup', 'retry'] as const) {
  test(`a process exit during the title ${attempt} allows naming after restart (#2568)`, async (t) => {
    const dir = await scratch(t)
    const gate = join(dir, 'listing.gate')
    const store = join(dir, 'store.json')
    if (attempt === 'initial lookup') await writeFile(gate, '')
    const runtime = new AcpRuntime({
      id: 'restart-title', name: 'Restart title', command: process.execPath, args: [FAKE], titleRetryMs: 1_000,
      env: {
        FAKE_ACP_STORE: store, FAKE_ACP_TITLE_LIST_GATE: gate,
        ...(attempt === 'retry' ? { FAKE_ACP_PLACEHOLDER_TITLE: '1' } : {}),
      },
    })
    t.after(() => runtime.dispose())
    const lookups: Promise<void>[] = []
    const refreshTitle = runtime.refreshTitle.bind(runtime)
    t.mock.method(runtime, 'refreshTitle', (...args: Parameters<AcpRuntime['refreshTitle']>) => {
      const pending = refreshTitle(...args)
      lookups.push(pending)
      return pending
    })
    await runtime.start()
    const titles: (string | null)[] = []
    runtime.subscribe(event => { if (event.type === 'session/title') titles.push(event.title) })
    const session = await runtime.createSession({ cwd: dir })
    await session.send([{ type: 'text', text: 'hello' }])
    if (attempt === 'retry') {
      await until(() => lookups.length === 1, 'initial title lookup started')
      await lookups[0]
      await writeFile(gate, '')
    }
    await until(async () => await read(`${gate}.entered`) !== '', 'title listing is in flight')
    runtime.connection.kill()
    await until(() => runtime.health().state === 'unavailable', 'the process exited')
    await lookups.at(-1)
    assert.deepEqual(titles, [], 'the failed lookup never announces a stale name')
    const saved = JSON.parse(await read(store))
    saved[String(session.id)].title = 'Named after restart'
    await writeFile(store, JSON.stringify(saved))
    await rm(gate)
    assert.deepEqual(await runtime.refreshCatalog(), { refreshed: true })
    const reopened = await runtime.resumeSession(session.id, { cwd: dir })
    await reopened.send([{ type: 'text', text: 'again' }])
    await until(() => titles.length > 0, 'a later turn announces the stored title')
    assert.deepEqual(titles, ['Named after restart'])
    assert.equal(runtime.titleOf(session.id), 'Named after restart')
  })
}

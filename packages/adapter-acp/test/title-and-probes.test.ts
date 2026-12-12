import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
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
  const dir = await mkdtemp(join(tmpdir(), 'hd-acp-title-probe-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const read = async (file: string): Promise<string> => readFile(file, 'utf8').catch(() => '')

test('a name the agent gives after the turn, without announcing it, is picked up from the listing (#2299)', async (t) => {
  const dir = await scratch(t)
  const runtime = new AcpRuntime({
    id: 'late', name: 'Late', command: process.execPath, args: [FAKE], titleRetryMs: 100,
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_LATE_TITLE: 'Corner shop cart bugs', FAKE_ACP_LIST_BY_CWD: '1' },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const titles: (string | null)[] = []
  runtime.subscribe((event: AgentEvent) => { if (event.type === 'session/title') titles.push(event.title) })

  // The folder the conversation ran in is a worktree, not the project root:
  // the agent lists only the folder it is asked about.
  const session = await runtime.createSession({ cwd: '/tmp/acp-worktree' })
  await session.send([{ type: 'text', text: 'fix the three cart bugs' }])
  await until(() => titles.length > 0, 'the agent name arrives')
  assert.deepEqual(titles, ['Corner shop cart bugs'])
  assert.equal(runtime.titleOf(session.id), 'Corner shop cart bugs')
})

test('the title is announced once, even when the agent already named the conversation', async (t) => {
  const dir = await scratch(t)
  const runtime = new AcpRuntime({
    id: 'named', name: 'Named', command: process.execPath, args: [FAKE], titleRetryMs: 50,
    env: { FAKE_ACP_STORE: join(dir, 'store.json') },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  const titles: (string | null)[] = []
  runtime.subscribe((event: AgentEvent) => { if (event.type === 'session/title') titles.push(event.title) })
  const session = await runtime.createSession({ cwd: '/tmp/acp-named' })
  await session.send([{ type: 'text', text: 'hello' }])
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.deepEqual(titles, ['A chat about hello'])
})

test('the draft probe is reopened after it rests, not opened again as a new session (#2300)', async (t) => {
  const dir = await scratch(t)
  const opens = join(dir, 'opens.ndjson')
  const runtime = new AcpRuntime({
    id: 'spare', name: 'Spare', command: process.execPath, args: [FAKE],
    probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: opens, FAKE_ACP_CLOSES: join(dir, 'closes.log') },
  })
  t.after(() => runtime.dispose())
  await runtime.start()

  t.mock.timers.enable({ apis: ['setTimeout'] })
  await runtime.defaultSessionOptions(dir)
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => (await read(join(dir, 'closes.log'))).trim() !== '', 'the probe rests')
  await runtime.defaultSessionOptions(dir, { mode: 'terse' })
  const rows = (await read(opens)).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { method: string })
  assert.equal(rows.filter((row) => row.method === 'session/new').length, 1, 'one new session in the agent\'s history')
  assert.equal(rows.filter((row) => row.method === 'session/load').length, 1, 'the second read reopened it')
  assert.deepEqual((await runtime.listSessions()).data, [], 'the probe is still hidden')
})

const restartKeepsDefault = async (t: TestContext, freshFirst: boolean): Promise<void> => {
  const dir = await scratch(t)
  const closes = join(dir, 'closes.log')
  const opens = join(dir, 'opens.ndjson')
  const runtime = new AcpRuntime({
    id: 'spare-default', name: 'Spare default', command: process.execPath, args: [FAKE],
    probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_OPENS: opens, FAKE_ACP_CLOSES: closes },
  })
  t.after(() => runtime.dispose())
  await runtime.start()

  t.mock.timers.enable({ apis: ['setTimeout'] })
  const marked = (await runtime.listModels()).find((model) => model.isDefault)?.id
  assert.ok(marked, 'the first process marks a default')
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => (await read(closes)).trim() !== '', 'the probe rests')
  // The peer writes its close log before the client receives the close response.
  await until(() => runtime.stopForIdle(), 'the client finished closing its probe and stopped')
  await runtime.start()
  if (freshFirst) await runtime.defaultSessionOptions(undefined, {}, { fresh: true })
  assert.equal((await runtime.listModels()).find((model) => model.isDefault)?.id, marked, 'the restarted process marks it too')
}

test('a probe reopened after an idle restart still marks the default model (#2315)', (t) => restartKeepsDefault(t, false))

test('a fresh read before the catalogue after an idle restart still leaves the default marked (#2315)', (t) => restartKeepsDefault(t, true))

test('a closed probe is deleted from the agent\'s history where the agent offers deletion (#2300)', async (t) => {
  const dir = await scratch(t)
  const store = join(dir, 'store.json')
  const runtime = new AcpRuntime({
    id: 'erase', name: 'Erase', command: process.execPath, args: [FAKE],
    probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: store, FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_DELETE: '1' },
  })
  t.after(() => runtime.dispose())
  await runtime.start()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await runtime.defaultSessionOptions(dir)
  await until(async () => Object.keys(JSON.parse(await read(store) || '{}')).length === 1, 'the draft is stored')
  t.mock.timers.tick(5_000)
  t.mock.timers.reset()
  await until(async () => Object.keys(JSON.parse(await read(store) || '{}')).length === 0, 'the agent deleted the probe')
  await until(async () => (await read(join(dir, 'probes.jsonl'))).trim() === '', 'the record of it is retired')
})

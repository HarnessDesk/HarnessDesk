import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import { findOption, runtimeId, type CatalogRefresh, type ConfigOption, type FlowSeat } from '@harnessdesk/protocol'
import { seatOptionsProblem } from '../src/seat-options.js'
import type { HostOptions } from '../src/host.js'
import { Client, halt, start, until } from './fixtures/harness.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const settle = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** A desk with an agent that keeps every conversation it is given, offers no way to delete one, and counts its starts. */
const desk = async (t: TestContext, options: Partial<HostOptions> = {}, env: Record<string, string> = {}, first = false, dir = tempDir('hd-quiet-agent-')) => {
  const started = join(dir, 'started.ndjson'), opened = join(dir, 'opened.ndjson'), gate = join(dir, 'gate')
  mkdirSync(gate, { recursive: true })
  const lines = (file: string): any[] => { try { return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch { return [] } }
  const agent = new AcpRuntime({
    id: 'keeper', name: 'Keeper', command: process.execPath, args: [PEER], probeSessionsFile: join(dir, 'probes.jsonl'),
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_STORE_DRAFTS: '1', FAKE_ACP_AGENT_VERSION: '1.0.0', FAKE_ACP_OPENS: opened,
      FAKE_ACP_CONFIG_MODEL_ONLY: '1', FAKE_ACP_CONFIG_MODEL_EFFORT: '1',
      FAKE_ACP_ASKED: join(dir, 'asked.ndjson'), FAKE_ACP_START_GATE: gate, FAKE_ACP_START_ENTERED: started, ...env },
  })
  // Beside the agent the desk starts on, or as that one.
  const state = join(dir, 'state')
  mkdirSync(state, { recursive: true })
  const rig = await start({ catalogRefreshMs: 0, idleStopMs: 0, ...options }, state, (first ? agent : new FakeRuntime()) as FakeRuntime)
  let down: Promise<void> | undefined
  const close = (): Promise<void> => down ??= halt(rig)
  t.after(close)
  if (!first) rig.host.register(agent)
  const client = await Client.connect(rig.server)
  t.after(() => client.close())
  const folder = (name: string): string => { const at = join(dir, name); mkdirSync(at, { recursive: true }); return at }
  return { agent, client, close, dir, folder, starts: () => lines(started).length,
    asked: () => lines(join(dir, 'asked.ndjson')).length,
    fresh: () => lines(opened).filter(row => row.method === 'session/new').length }
}

const ready = (agent: AcpRuntime): Promise<void> => until(() => agent.health().state === 'ready', 5_000, 'the agent to start')
const defaults = async (client: Client, cwd: string, values?: Record<string, string>, fresh = false) =>
  await client.call('runtime/sessionDefaults', { runtime: 'keeper', cwd, ...(values ? { values } : {}), ...(fresh ? { fresh } : {}) }) as readonly ConfigOption[]

test('the timer leaves an agent nobody uses alone, resting or running, and asks one in use', async t => {
  const { agent, client, starts, fresh, folder } = await desk(t, { catalogRefreshMs: 60 })
  await settle(400)
  assert.equal(starts(), 0, 'never started, it is not started by the timer')

  // "Refresh" on a resting agent is a start, and one start is enough.
  assert.equal((await client.call('runtime/refreshCatalog', { runtime: agent.info.id }) as CatalogRefresh).refreshed, true)
  await client.call('runtime/models', { runtime: agent.info.id })
  await settle(400)
  assert.deepEqual([starts(), fresh()], [1, 1], 'running with nothing open, its next start asks anyway')
  // Nor does a window that comes back ask for it.
  assert.equal((await client.call('runtime/refreshCatalog', { runtime: agent.info.id, background: true }) as CatalogRefresh).refreshed, false)
  assert.equal(starts(), 1)

  await client.call('session/create', { runtime: agent.info.id, options: { cwd: folder('work') } })
  await until(() => starts() === 2, 5_000, 'the agent in use to be asked')
  await settle(400)
  assert.equal(starts(), 2, 'asked by a restart, its quiet conversation rests, and it is in use no more')
  assert.equal(fresh(), 2, 'the conversation is new; the probe is the same one, however often it is asked')
})

for (const [kind, env] of [['closes a conversation', {}], ['has no close', { FAKE_ACP_NO_CLOSE: '1' }], ['cannot open one again', { FAKE_ACP_LIST_ONLY: '1' }]] as const)
  test(`a folder has one probe, however often it is asked, for an agent that ${kind}`, async t => {
    const { agent, client, starts, fresh, folder } = await desk(t, {}, env)
    const cwd = folder('work')
    await client.call('runtime/refreshCatalog', { runtime: agent.info.id })
    const models = await agent.listModels()
    const [one, other] = models.map(model => model.id) as [string, string]
    const plain = await defaults(client, cwd, undefined, true)
    const before = fresh()
    for (let seat = 0; seat < 10; seat++)
      await seatOptionsProblem(agent, { runtime: runtimeId('keeper'), model: seat % 2 ? one : other, effort: 'high' } as FlowSeat, cwd)
    // Together, as a Team's seats ask.
    const asked = await Promise.all([one, other, one].map(model => defaults(client, cwd, { model }, true)))
    assert.deepEqual(asked.map(options => findOption(options, 'model')?.currentValue), [one, other, one], 'each is answered for what it asked')
    assert.deepEqual([starts(), fresh()], [1, before], 'nothing was started and no conversation was added')
    assert.deepEqual(await defaults(client, cwd, undefined, true), plain, 'and nothing those seats picked is left on it')
  })

test('a new project costs one probe for all the window asks, and the desk uses it again after a restart', async t => {
  const first = await desk(t)
  const cwd = first.folder('work')
  await first.client.call('runtime/refreshCatalog', { runtime: first.agent.info.id })
  const plain = await defaults(first.client, cwd)
  const model = findOption(plain, 'model')
  assert.ok(model?.type === 'select')
  const other = model.choices.find(choice => choice.value !== model.currentValue)!.value
  await defaults(first.client, cwd, { model: other })
  await defaults(first.client, cwd, { model: other })
  const asked = first.fresh()
  assert.ok(asked <= 2, `the folder's own, and the home folder's: ${asked}`)
  await first.close()

  const again = await desk(t, {}, {}, false, first.dir)
  assert.equal(findOption(await defaults(again.client, cwd, undefined, true), 'model')?.currentValue, model.currentValue, 'what a new conversation starts with, not what was picked last')
  assert.equal(again.fresh(), asked)
  // A person who asks again is answered by the agent, not from what was kept.
  await again.client.call('runtime/refreshCatalog', { runtime: again.agent.info.id })
  await defaults(again.client, cwd, undefined, true)
  assert.ok(again.fresh() > asked)
})

test('an agent that asked for a sign-in is left alone until the person does something', async t => {
  const first = await desk(t, { catalogRefreshMs: 60 }, { FAKE_ACP_AUTH_REQUIRED: '1' }, true)
  const { agent, client, starts, folder } = first
  await ready(agent)
  await client.call('runtime/models', { runtime: agent.info.id })
  await until(() => agent.awaitsSignIn(), 5_000, 'the agent to ask for a sign-in')
  const refusals = first.asked()
  for (let n = 0; n < 5; n++) {
    await assert.rejects(defaults(client, folder(`f${n}`)), /sign in|authentication/i)
    await client.call('runtime/models', { runtime: agent.info.id })
    await client.call('runtime/warm', { runtime: agent.info.id })
  }
  await settle(300)
  assert.deepEqual([starts(), first.asked()], [1, refusals], 'it is not asked again by a menu, a folder or the timer')
  // The person's own message is always taken to the agent.
  await assert.rejects(client.call('session/create', { runtime: agent.info.id, options: { cwd: folder('mine') } }))
  assert.equal(first.asked(), refusals + 1)
  await client.call('runtime/account', { runtime: agent.info.id })
  await first.close()

  // The desk opened again does not start it only to be told the same.
  const again = await desk(t, {}, { FAKE_ACP_AUTH_REQUIRED: '1' }, true, first.dir)
  await again.client.call('runtime/warm', { runtime: agent.info.id })
  await assert.rejects(defaults(again.client, folder('mine')), /sign in|authentication/i)
  await settle(200)
  assert.equal(again.starts(), 1)
  // Refresh is the person asking.
  await again.client.call('runtime/refreshCatalog', { runtime: agent.info.id })
  assert.equal(again.starts(), 2)
})

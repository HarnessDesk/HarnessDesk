import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'
import type { SessionId } from '@harnessdesk/protocol'
import { Host, Logger, StateStore, type HostOptions } from '../src/index.js'

/**
 * Conversations opened only to be read (#2472). Each open starts an agent, so
 * the host keeps only the latest few and lets those go soon, while one the
 * person works in rests as it always did.
 */

const PEER = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))
const until = async (what: string, ready: () => boolean): Promise<void> => {
  const deadline = Date.now() + 8_000
  while (!ready()) {
    assert.ok(Date.now() < deadline, `waited too long for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const desk = async (t: TestContext, conversations: number, options: Partial<HostOptions>) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-opened-to-read-'))
  const runtime = new AcpRuntime({ id: 'reader', name: 'Reader', command: process.execPath, args: [PEER], env: { FAKE_ACP_STORE: join(dir, 'store.json') } })
  const host = new Host({ logger: new Logger('test', { console: false }), state: new StateStore(join(dir, 'state.json')),
    catalogRefreshMs: 0, idleStopMs: 60_000, sessionRestMs: 60_000, ...options })
  t.after(async () => { await host.dispose(); await rm(dir, { recursive: true, force: true }) })
  host.register(runtime)
  await host.start()
  const ids: SessionId[] = []
  for (let index = 0; index < conversations; index += 1) {
    const { id } = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } })
    const at = { runtime: runtime.info.id, sessionId: id }
    await host.call('turn/send', { ...at, input: [{ type: 'text', text: `words ${index}` }] })
    await until('the reply', () => host.registry.get(runtime.info.id, id)!.session.turns.some((turn) => turn.status === 'completed'))
    await host.call('session/close', at)
    ids.push(id)
  }
  const record = (id: SessionId) => host.registry.get(runtime.info.id, id)!
  return { host, record, ids, at: (id: SessionId) => ({ runtime: runtime.info.id, sessionId: id }), live: () => ids.filter((id) => record(id).live !== null) }
}

test('going through conversations keeps only the latest few open', async (t) => {
  const { host, ids, at, live } = await desk(t, 6, { readRestMs: 20_000, idleStopMs: 30 })
  for (const id of ids) await host.call('session/resume', { ...at(id), reading: true })
  await until('the rest to go', () => live().length <= 3)
  assert.deepEqual(live(), ids.slice(-3))
  await pause(150)
  assert.deepEqual(live(), ids.slice(-3), 'and those stay')
  // Reading one again makes it the latest.
  await host.call('session/resume', { ...at(ids[0]!), reading: true })
  await until('the oldest to go', () => live().length <= 3)
  assert.deepEqual(live(), [ids[0], ids[4], ids[5]])
})

test('one only read is let go soon; one somebody works in is not', async (t) => {
  const { host, record, ids, at, live } = await desk(t, 4, { readRestMs: 300 })
  const [read, reached, sent, plain] = ids as [SessionId, SessionId, SessionId, SessionId]
  for (const id of [read, reached, sent]) await host.call('session/resume', { ...at(id), reading: true })
  await host.call('session/resume', at(plain))
  // Reaching for the composer, or sending, is what makes it theirs.
  await host.call('session/resume', at(reached))
  await host.call('turn/send', { ...at(sent), input: [{ type: 'text', text: 'go on' }] })
  await until('the read one to go', () => record(read).live === null)
  await pause(700)
  assert.deepEqual(live(), [reached, sent, plain])
  // Looking at one already in use asks nothing new of it.
  await host.call('session/resume', { ...at(plain), reading: true })
  await pause(700)
  assert.ok(record(plain).live)
})

test('a conversation let go after a read answers the next message', async (t) => {
  const { host, record, ids, at } = await desk(t, 1, { readRestMs: 50 })
  const id = ids[0]!
  await host.call('session/resume', { ...at(id), reading: true })
  await until('it to go', () => record(id).live === null)
  await host.call('turn/send', { ...at(id), input: [{ type: 'text', text: 'still there?' }] })
  await until('the reply', () => record(id).session.turns.filter((turn) => turn.status === 'completed').length === 2)
})

test('a job in the background keeps it open until it ends', async (t) => {
  const { host, record, ids, at } = await desk(t, 1, { readRestMs: 50 })
  const id = ids[0]!
  await host.call('session/resume', { ...at(id), reading: true })
  const live = record(id).live
  record(id).tasks = [{ id: 'job', label: 'Build', state: 'running' } as never]
  await pause(400)
  assert.equal(record(id).live, live)
  record(id).tasks = []
  await until('it to go', () => record(id).live === null)
})

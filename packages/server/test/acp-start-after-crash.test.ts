import assert from 'node:assert/strict'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'

import { AcpRuntime } from '@harnessdesk/adapter-acp'

import { Host, Logger, StateStore } from '../src/index.js'
import { tempDir } from './scratch.js'

/*
 * An agent connected over ACP does not start itself again: its connection ends
 * with its program. The desk starts it, once, for each time a conversation is
 * opened again.
 */

const FAKE = fileURLToPath(new URL('../../../adapter-acp/dist/test/fixtures/fake-acp-agent.mjs', import.meta.url))

const until = async (check: () => boolean, what: string, timeout = 15_000): Promise<void> => {
  const deadline = Date.now() + timeout
  while (!check()) {
    assert.ok(Date.now() < deadline, `never happened: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** A conversation the agent is in the middle of a turn of, with its program's process ids as they are started. */
const midTurn = async (t: TestContext, startTimeoutMs?: number) => {
  const dir = tempDir('hd-acp-crash-')
  const spawns = join(dir, 'spawns')
  // A program that stops the moment it starts, for as long as this file is there.
  const broken = join(dir, 'broken')
  // A program that takes its time to come up, for as long as this file is there.
  const slow = join(dir, 'slow')
  const program = join(dir, 'agent.mjs')
  writeFileSync(program, `import { appendFileSync, existsSync } from 'node:fs'
if (existsSync(${JSON.stringify(broken)})) { appendFileSync(${JSON.stringify(spawns)}, 'broken\\n'); process.exit(3) }
while (existsSync(${JSON.stringify(slow)})) await new Promise((resolve) => setTimeout(resolve, 10))
await import(${JSON.stringify(FAKE)})
`)
  const runtime = new AcpRuntime({
    id: 'acme', name: 'Acme', command: process.execPath, args: [program], sharedSessionProcess: true,
    env: { FAKE_ACP_STORE: join(dir, 'store.json'), FAKE_ACP_SPAWNS: spawns },
  })
  const host = new Host({ state: new StateStore(join(dir, 'state.json')), logger: new Logger('test', { console: false }), catalogRefreshMs: 0, idleStopMs: 0,
    ...(startTimeoutMs === undefined ? {} : { startTimeoutMs }) })
  t.after(() => host.dispose())
  host.register(runtime)
  await host.start()
  const { id } = await host.call('session/create', { runtime: runtime.info.id, options: { cwd: dir } })
  const params = { runtime: runtime.info.id, sessionId: id }
  const completed = new Set<string>()
  host.addBroadcaster((note) => {
    if (note.method === 'event' && note.params.event.type === 'turn/completed' && note.params.event.turn.status === 'completed') completed.add(String(note.params.event.turn.id))
  })
  const send = (text: string) => host.call('turn/send', { ...params, input: [{ type: 'text', text }] })
  const answered = async (text: string) => { const { turnId } = await send(text); await until(() => completed.has(String(turnId)), `an answer to "${text}"`) }
  const started = () => existsSync(spawns) ? readFileSync(spawns, 'utf8').trim().split('\n') : []
  const kill = async () => {
    process.kill(Number(started().filter((one) => one !== 'broken').at(-1)), 'SIGKILL')
    await until(() => runtime.health().state === 'unavailable', 'the desk noticed')
  }
  await answered('Hello')
  await send('slow')
  return { host, runtime, params, broken, slow, started, kill, send, answered }
}

test('an ACP agent whose program is killed mid-turn is started again when its conversation is opened again', { timeout: 60_000 }, async (t) => {
  const { runtime, started, kill, answered } = await midTurn(t)
  assert.equal(started().length, 1)
  await kill()
  assert.equal(started().length, 1, 'nothing starts it until somebody needs it')
  await answered('Carry on')
  assert.equal(started().length, 2)
  assert.equal(runtime.health().state, 'ready')
})

test('an ACP agent that stops at every start is started once for each try, and the refusal says why', { timeout: 60_000 }, async (t) => {
  const { broken, started, kill, send, answered } = await midTurn(t)
  writeFileSync(broken, '')
  await kill()
  for (const tries of [1, 2]) {
    await assert.rejects(send('Carry on'), /Acme/)
    assert.equal(started().filter((one) => one === 'broken').length, tries)
  }
  // It works again: the next open finds that out by itself.
  unlinkSync(broken)
  await answered('Carry on')
})

test('an agent that was stopped on purpose stays stopped when its conversation is asked for', { timeout: 60_000 }, async (t) => {
  const { host, runtime, started, send } = await midTurn(t)
  await host.unregister(runtime.info.id)
  await assert.rejects(send('Carry on'))
  assert.equal(started().length, 1)
})

test('a conversation removed while its agent is starting again stays removed', { timeout: 60_000 }, async (t) => {
  const { host, runtime, params, slow, kill, send } = await midTurn(t)
  await kill()
  writeFileSync(slow, '')
  const asked = assert.rejects(send('Carry on'))
  await until(() => runtime.health().state === 'starting', 'it is starting')
  await host.call('session/remove', { ...params, removed: true })
  unlinkSync(slow)
  await asked
  await until(() => runtime.health().state === 'ready', 'it came up')
  assert.equal(host.registry.get(params.runtime, params.sessionId)?.live ?? null, null)
})

test('an agent that was stopped while the desk no longer waited for its start is not started again', { timeout: 60_000 }, async (t) => {
  const { runtime, kill, send } = await midTurn(t, 200)
  await kill()
  let starts = 0
  let settle = (): void => {}
  runtime.start = async () => { starts += 1; await new Promise<void>((resolve) => { settle = resolve }) }
  await assert.rejects(send('Carry on'), /is not running/)
  assert.equal(starts, 1)
  // The start ends, and what it ended in is a stop.
  runtime.health = () => ({ state: 'unavailable', reason: 'unknown', message: 'stopped' })
  settle()
  await new Promise((resolve) => setImmediate(resolve))
  await assert.rejects(send('Carry on'), /is not running: stopped/)
  assert.equal(starts, 1)
})

import assert from 'node:assert/strict'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client, start, stop } from './fixtures/harness.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { UsageHistory } from '../src/usage/history.js'

test('replacing a runtime drops its cached account and ignores an outstanding usage read', async t => {
  const agent = new FakeRuntime({ capabilities: { metered: true } })
  agent.getRateLimits = async () => ({ account: 'first', windows: [{ label: 'Day', usedPercent: 25, windowMinutes: 1440, resetsAt: null }] })
  const desk = await start({}, undefined, agent)
  let notify!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { notify = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(async () => { release(); await stop(desk) })
  const reports = () => desk.host.call('usage/reports', {})
  assert.equal((await reports())[0]?.account, 'first')
  const first = agent.getRateLimits
  agent.getRateLimits = async () => { notify(); await gate; return first() }
  const pending = desk.host.call('usage/refresh', { runtime: agent.info.id })
  await entered
  await desk.host.unregister(agent.info.id)
  const replacement = new FakeRuntime({ id: agent.info.id, capabilities: { metered: true } })
  replacement.getRateLimits = async () => ({ ...await first(), account: 'second' })
  desk.host.register(replacement)
  const fresh = reports()
  release()
  assert.deepEqual(await pending, [])
  assert.equal((await fresh)[0]?.account, 'second')
  assert.equal((await reports())[0]?.account, 'second')
})

test('unregister starts disposal before waiting for history cleanup', async t => {
  const desk = await start()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.after(async () => { release(); await stop(desk) })
  const forgetting = t.mock.method(UsageHistory.prototype, 'forgetWithoutRead', async () => { await gate })
  const disposal = t.mock.method(desk.runtime, 'dispose')
  const removing = desk.host.unregister(desk.runtime.info.id)
  try {
    assert.equal(forgetting.mock.callCount(), 1)
    assert.equal(disposal.mock.callCount(), 1, 'the runtime starts stopping even while disk cleanup is blocked')
  } finally { release(); await removing }
})

test('a history cleanup failure warns but does not turn a successful runtime logout into failure', async t => {
  const desk = await start()
  t.after(() => stop(desk))
  const client = await Client.connect(desk.server)
  t.after(() => client.close())
  const path = join(desk.stateDir, 'usage-last-observation.json.epoch')
  await rm(path, { force: true, recursive: true })
  await mkdir(path)
  const result = await client.call('runtime/logout', { runtime: desk.runtime.info.id })
  assert.equal(result, null)
  assert.equal(desk.runtime.loggedOut, true)
  const warning = client.notifications.find(item => 'method' in item && item.method === 'event' && item.params.event.type === 'notice' && item.params.event.message.includes('could not be cleared'))
  assert.ok(warning, 'a sanitized warning reaches the client')
  assert.doesNotMatch(JSON.stringify(warning), /EISDIR|usage-last-observation|harnessdesk-test/)
})

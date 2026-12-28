import assert from 'node:assert/strict'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { RateLimits } from '@harnessdesk/protocol'
import { Host, StateStore } from '../src/index.js'
import { UsageHistory } from '../src/usage/history.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, silent, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

test('replacing a runtime drops its cached account and ignores an outstanding usage read', async t => {
  const host = new Host({ logger: silent, state: new StateStore(join(tempDir('hd-usage-'), 'state.json')) })
  t.after(() => host.dispose())
  const first = new FakeRuntime({ capabilities: { metered: true } })
  const second = new FakeRuntime({ capabilities: { metered: true } })
  const runtime = first.info.id
  const limits = (account: string, usedPercent: number): RateLimits => ({
    account, windows: [{ label: 'Weekly', usedPercent, windowMinutes: 10_080, resetsAt: null }],
  })
  const firstLimits = limits('first', 25)
  const firstRead = t.mock.method(first, 'getRateLimits', async () => firstLimits)
  t.mock.method(second, 'getRateLimits', async () => limits('second', 70))
  const reports = async () => (await host.call('usage/reports', {})).map(report => [report.account, report.lanes[0]?.usedPercent])
  const pushed: (string | null)[] = []
  t.after(host.addBroadcaster(notification => {
    if (notification.method === 'usage/updated') pushed.push(notification.params.report.account)
  }))

  host.register(first)
  assert.deepEqual(await reports(), [['first', 25]])
  let release!: (limits: RateLimits) => void
  let entered!: () => void
  const reading = new Promise<RateLimits>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { entered = resolve })
  firstRead.mock.mockImplementation(async () => { entered(); return reading })
  const pending = host.call('usage/refresh', { runtime })
  await started
  try {
    await host.unregister(runtime)
    host.register(second)
    const replacement = reports()
    release(firstLimits)
    assert.deepEqual(await replacement, [['second', 70]])
    assert.deepEqual(await pending, [])
    assert.deepEqual(await reports(), [['second', 70]])
    assert.deepEqual(pushed, ['first', 'second'])
  } finally {
    release(firstLimits)
    await pending
  }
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

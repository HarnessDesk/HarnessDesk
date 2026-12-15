import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import test from 'node:test'
import type { Session } from '@harnessdesk/protocol'
import { FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { start, stop } from './fixtures/harness.js'

const until = async (condition: () => boolean, what: string): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

const working = async (t: test.TestContext) => {
  const h = await start({ catalogRefreshMs: 0 })
  t.after(async () => { await stop(h); await rm(h.stateDir, { recursive: true, force: true }) })
  const created = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } }) as Session
  const at = { runtime: FAKE_RUNTIME_ID, sessionId: created.id }
  await h.host.call('turn/send', { ...at, input: [{ type: 'text', text: 'Take your time.' }] })
  const live = h.runtime.sessions.get(String(created.id))!
  const record = h.host.registry.get(FAKE_RUNTIME_ID, created.id)!
  await until(() => record.running.size > 0, 'the turn to start')
  const closed: string[] = [], ended: string[] = []
  t.after(h.host.addBroadcaster(notification => {
    if (notification.method !== 'event') return
    const event = notification.params.event
    if (event.type === 'session/closed') closed.push(String(event.sessionId))
    if (event.type === 'turn/completed') ended.push(event.turn.status)
  }))
  return { h, at, live, record, closed, ended }
}

test('closing the pane of a working conversation lets its turn run on, and lets go once it ends', async t => {
  const { h, at, live, record, closed, ended } = await working(t)
  const handle = record.live
  await h.host.call('session/close', { ...at, keepWorking: true })
  assert.equal(record.live, handle, 'the handle is kept while the turn runs')
  assert.equal(live.busy, true, 'the turn was not stopped')
  assert.deepEqual(closed, [])
  live.finish('Done.')
  await until(() => record.live === null, 'the handle to be released after the turn ended')
  assert.deepEqual(ended, ['completed'], 'the turn finished on its own, not cut off')
  assert.deepEqual(closed, [String(at.sessionId)], 'and then the conversation was let go')
})

test('opening the conversation again before its turn ends keeps it open', async t => {
  const { h, at, live, record } = await working(t)
  const handle = record.live
  await h.host.call('session/close', { ...at, keepWorking: true })
  await h.host.call('session/resume', at)
  live.finish('Done.')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(record.live, handle, 'a conversation opened again is not closed when its turn ends')
})

test('a close that is not the person’s pane still ends the conversation at once', async t => {
  const { h, at, record, closed } = await working(t)
  await h.host.call('session/close', at)
  assert.equal(record.live, null)
  assert.deepEqual(closed, [String(at.sessionId)])
})

test('closing the pane of a quiet conversation releases it at once', async t => {
  const { h, at, live, record } = await working(t)
  live.finish('Done.')
  await until(() => record.running.size === 0, 'the turn to end')
  await h.host.call('session/close', { ...at, keepWorking: true })
  assert.equal(record.live, null)
})

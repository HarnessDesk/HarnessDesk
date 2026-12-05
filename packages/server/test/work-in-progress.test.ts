import assert from 'node:assert/strict'
import test from 'node:test'

import { FakeRuntime, FAKE_RUNTIME_ID, type FakeSession } from './fixtures/fake-runtime.js'
import { start, stop } from './fixtures/harness.js'

/**
 * What "Keep agents running after HarnessDesk quits" waits on. The shell
 * hides its windows on Quit while this is above zero, and quits for real once
 * it falls to zero, so a turn must count from the moment it is sent until the
 * agent answers, and nothing may count once it has.
 */
test('a sent turn counts as work in progress until the agent finishes it', async t => {
  const runtime = new FakeRuntime()
  const held: FakeSession[] = []
  runtime.onSend = session => { held.push(session) }
  const h = await start({ catalogRefreshMs: 0 }, undefined, runtime)
  t.after(() => stop(h))
  assert.equal(h.host.workInProgress(), 0)

  const first = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } })
  const second = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } })
  assert.equal(h.host.workInProgress(), 0, 'an open conversation with nothing sent is not work')

  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: first.id, input: [{ type: 'text', text: 'one' }] })
  await h.host.call('turn/send', { runtime: FAKE_RUNTIME_ID, sessionId: second.id, input: [{ type: 'text', text: 'two' }] })
  assert.equal(h.host.workInProgress(), 2)

  held[0]!.finish('done')
  await until(() => h.host.workInProgress() === 1)
  held[1]!.finish('done')
  await until(() => h.host.workInProgress() === 0)
})

const until = async (condition: () => boolean, ms = 5_000): Promise<void> => {
  const deadline = Date.now() + ms
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

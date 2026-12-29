import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { sessionKey, type UnsentMessage } from '@harnessdesk/protocol'

import { UNSENT_LIMITS, UnsentMessages } from '../src/unsent-messages.js'
import { FAKE_RUNTIME_ID, FakeRuntime } from './fixtures/fake-runtime.js'
import { Client, halt, start, stop } from './fixtures/harness.js'
import { tempDir } from './scratch.js'

const words = (text: string) => ({ live: { text, attachments: [] }, recoverable: [] })
const file = (home: string) => join(home, 'unsent.json')

test('words written and not sent are there after a quit, in a file only their owner reads', async t => {
  const first = await start({ catalogRefreshMs: 0 })
  let current = first
  t.after(() => stop(current))
  const client = await Client.connect(first.server)
  assert.deepEqual(await client.call('app/unsent/get', {}), [])
  await client.call('app/unsent/keep', { key: 'a', draft: words('half a sen') })
  await client.call('app/unsent/keep', { key: 'b', draft: words('another') })
  await client.call('app/unsent/keep', { key: 'a', draft: words('half a sentence') })
  client.close()
  await halt(first)
  if (process.platform !== 'win32') assert.equal((await stat(file(first.stateDir))).mode & 0o777, 0o600)

  current = await start({ catalogRefreshMs: 0 }, first.stateDir)
  const again = await Client.connect(current.server)
  const kept = await again.call('app/unsent/get', {}) as readonly UnsentMessage[]
  assert.deepEqual(Object.fromEntries(kept.map(one => [one.key, one.draft])), { a: words('half a sentence'), b: words('another') })

  await again.call('app/unsent/keep', { key: 'a', draft: null })
  assert.doesNotMatch(await readFile(file(first.stateDir), 'utf8'), /half a sentence/, 'sent or cleared, they are out of the file at once')
  assert.deepEqual((await again.call('app/unsent/get', {}) as readonly UnsentMessage[]).map(one => one.key), ['b'])
  again.close()
})

test('a killed desk has what was written a moment before', async () => {
  const home = tempDir('hd-unsent-'), one = new UnsentMessages(file(home))
  await one.keep('a', words('first'))
  await one.keep('a', words('and more'))
  await until(async () => /and more/.test(await readFile(file(home), 'utf8').catch(() => '')))
  assert.deepEqual((await new UnsentMessages(file(home)).list()).map(entry => entry.draft), [words('and more')])
})

test('there is a limit for one message, for all of them and for how long', async () => {
  const home = tempDir('hd-unsent-')
  let now = 1_000
  const one = new UnsentMessages(file(home), () => {}, () => now)
  assert.equal(await one.keep('long', words('short')), true)
  assert.equal(await one.keep('long', words('x'.repeat(UNSENT_LIMITS.each))), false)
  assert.deepEqual((await one.list()).map(entry => entry.draft), [words('short')], 'what fitted before stays')
  const most = Math.floor(UNSENT_LIMITS.all / (UNSENT_LIMITS.each - 1_000))
  for (let at = 0; at <= most; at += 1) { now += 1; await one.keep(`k${at}`, words('x'.repeat(UNSENT_LIMITS.each - 1_000))) }
  const keys = (await one.list()).map(entry => entry.key)
  assert.ok(!keys.includes('long') && keys.includes(`k${most}`), 'the one left alone longest goes first')
  now += UNSENT_LIMITS.days * 24 * 60 * 60_000 + 1
  assert.deepEqual(await one.list(), [])
  await one.close()
  assert.doesNotMatch(await readFile(file(home), 'utf8'), /xxx/)
})

test('a deleted conversation takes its unsent words along', async t => {
  const runtime = new FakeRuntime()
  const h = await start({ catalogRefreshMs: 0 }, undefined, runtime)
  t.after(() => stop(h))
  const session = await h.host.call('session/create', { runtime: FAKE_RUNTIME_ID, options: { cwd: h.stateDir } })
  await h.host.call('app/unsent/keep', { key: sessionKey(FAKE_RUNTIME_ID, session.id), draft: words('for this chat') })
  await h.host.call('session/delete', { runtime: FAKE_RUNTIME_ID, sessionId: session.id })
  assert.deepEqual(await h.host.call('app/unsent/get', {}), [])
})

const until = async (condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

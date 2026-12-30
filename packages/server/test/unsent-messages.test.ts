import assert from 'node:assert/strict'
import { chmod, mkdir, readFile, readdir, rmdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { sessionKey, unsentPrint, unsentText, type UnsentMessage } from '@harnessdesk/protocol'

import { UNSENT_LIMITS, UnsentMessages, unsentTrouble } from '../src/unsent-messages.js'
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

  await again.call('app/unsent/keep', { key: 'a', draft: null, over: [unsentPrint(unsentText(words('half a sentence')))] })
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
  assert.deepEqual(await one.list(), [], 'an older version of it would come back as if it were the last')
  assert.doesNotMatch(await readFile(file(home), 'utf8'), /short/)
  const most = Math.floor(UNSENT_LIMITS.all / (UNSENT_LIMITS.each - 1_000))
  for (let at = 0; at <= most; at += 1) { now += 1; await one.keep(`k${at}`, words('x'.repeat(UNSENT_LIMITS.each - 1_000))) }
  const keys = (await one.list()).map(entry => entry.key)
  assert.ok(!keys.includes('k0') && keys.includes(`k${most}`), 'the one left alone longest goes first')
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

test('words sent in one window do not come back from another that still has them', async t => {
  const h = await start({ catalogRefreshMs: 0 })
  t.after(() => stop(h))
  const one = await Client.connect(h.server), other = await Client.connect(h.server)
  await one.call('app/unsent/keep', { key: 'a', draft: words('hello') })
  await other.call('app/unsent/get', {})
  await one.call('app/unsent/keep', { key: 'a', draft: null, over: [unsentPrint(unsentText(words('hello')))] })
  assert.deepEqual(await other.call('app/unsent/keep', { key: 'a', draft: words('hello'), again: true }), { kept: false, gone: true })
  assert.deepEqual(await one.call('app/unsent/get', {}), [])

  assert.deepEqual(await other.call('app/unsent/keep', { key: 'a', draft: words('hello') }), { kept: true }, 'written there since, they are new words')
  assert.deepEqual(await one.call('app/unsent/keep', { key: 'b', draft: words('from before a restart'), again: true }), { kept: true }, 'the desk never let these go')
  one.close(); other.close()
})

test('an old copy another window still has does not replace newer words', async () => {
  const home = tempDir('hd-unsent-'), one = new UnsentMessages(file(home))
  await one.keep('a', words('old words'))
  await one.keep('a', words('old words, and newer ones'))
  assert.equal(await one.keep('a', words('old words'), { again: true }), 'gone')
  assert.deepEqual((await one.list()).map(entry => entry.draft), [words('old words, and newer ones')])
  assert.equal(await one.keep('a', words('written there since')), true)
  await one.close()
})

test('a window that connects again replaces only the words it knew of', async () => {
  const home = tempDir('hd-unsent-'), one = new UnsentMessages(file(home))
  const print = (draft: object) => unsentPrint(unsentText(draft)), typed = { recoverable: [], live: { attachments: [], text: 'typed while away' } }
  await one.keep('a', words('of another window'))
  assert.equal(await one.keep('a', typed, { again: true, over: [print(words('old words'))] }), 'gone')
  assert.deepEqual((await one.list()).map(entry => entry.draft), [words('of another window')])
  // The same content in another order has the same print.
  const same = Object.fromEntries(Object.entries(words('of another window')).reverse())
  assert.equal(await one.keep('a', typed, { again: true, over: [print(same)] }), true)
  // Sent there: the copy the desk had stays gone, new words do not, nor any that may never have come.
  await one.keep('a', null)
  assert.equal(await one.keep('a', typed, { again: true, over: [print(typed)] }), 'gone')
  assert.equal(await one.keep('a', typed, { again: true, over: ['', print(typed)] }), true)
  await one.keep('a', null)
  assert.equal(await one.keep('a', words('new since'), { again: true, over: [print(typed)] }), true)
  await one.close()
})

test('clearing a box takes only the words it names', async t => {
  const h = await start({ catalogRefreshMs: 0 })
  t.after(() => stop(h))
  const one = await Client.connect(h.server), held = async () => (await one.call('app/unsent/get', {}) as readonly UnsentMessage[]).map(entry => entry.draft)
  const old = words('the same words'), newer = words('the same words, and a paragraph'), over = [unsentPrint(unsentText(old))]
  await one.call('app/unsent/keep', { key: 'a', draft: old })
  await one.call('app/unsent/keep', { key: 'a', draft: newer })
  assert.deepEqual(await one.call('app/unsent/keep', { key: 'a', draft: null, over }), { kept: false, gone: true })
  assert.deepEqual(await one.call('app/unsent/keep', { key: 'a', draft: null }), { kept: false, gone: true }, 'an older window names none')
  assert.deepEqual(await held(), [newer])
  assert.deepEqual(await one.call('app/unsent/keep', { key: 'a', draft: null, over: [...over, unsentPrint(unsentText(newer))] }), { kept: true })
  assert.deepEqual(await held(), [])
  one.close()
})

test('a backup holds none of it', async t => {
  const h = await start({ catalogRefreshMs: 0 })
  t.after(() => stop(h))
  await h.host.call('app/unsent/keep', { key: 'a', draft: words('half a sentence') })
  await until(async () => /half a sentence/.test(await readFile(file(h.stateDir), 'utf8').catch(() => '')))
  assert.doesNotMatch(JSON.stringify(await h.host.call('backup/export', {})), /half a sentence|unsent/)
})

test('a damaged file is put aside and a new one begun', async () => {
  const home = tempDir('hd-unsent-')
  await writeFile(file(home), '{"version":1,"kept":[{"key"')
  const one = new UnsentMessages(file(home), () => assert.fail('nothing is wrong with the new one'))
  assert.deepEqual(await one.list(), [])
  assert.equal(await one.keep('a', words('new')), true)
  await one.close()
  assert.match(await readFile(file(home), 'utf8'), /new/)
  const aside = (await readdir(home)).find(name => name.startsWith('unsent.json.damaged-'))
  assert.match(await readFile(join(home, aside!), 'utf8'), /"kept":\[\{"key"$/)
})

test('a file that cannot be read is said once, left as it is, and the words are kept in memory until it can', async () => {
  const home = tempDir('hd-unsent-'), said: unknown[] = []
  await mkdir(file(home))
  const one = new UnsentMessages(file(home), error => said.push(unsentTrouble(error)))
  assert.deepEqual(await one.list(), [])
  for (const text of ['h', 'ha', 'half']) assert.equal(await one.keep('a', words(text)), true)
  assert.equal(await one.keep('b', words('sent')), true)
  assert.equal(await one.keep('b', null), true)
  assert.deepEqual((await one.list()).map(entry => entry.draft), [words('half')])
  assert.deepEqual(said, ['HarnessDesk could not read unsent.json. A folder is in its place. Move the folder away, then try again.'])

  // Back, with what it held before: this run's words win, and what was sent in it stays sent.
  await rmdir(file(home))
  await writeFile(file(home), JSON.stringify({ version: 1, kept: ['a', 'b', 'c'].map(key => ({ key, at: Date.now(), draft: words('older') })) }))
  await one.keep('d', words('more'))
  await one.close()
  const kept = await new UnsentMessages(file(home)).list()
  assert.deepEqual(Object.fromEntries(kept.map(entry => [entry.key, entry.draft])), { a: words('half'), c: words('older'), d: words('more') })
})

test('a disk that takes no writes is said once, and a window never hears of it', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const home = tempDir('hd-unsent-'), said: unknown[] = []
  const one = new UnsentMessages(file(home), error => said.push(error))
  await one.keep('a', words('first'))
  await until(async () => /first/.test(await readFile(file(home), 'utf8').catch(() => '')))
  await chmod(home, 0o500)
  t.after(() => chmod(home, 0o700))
  assert.equal(await one.keep('a', null), true)
  assert.equal(await one.keep('a', words('second')), true)
  assert.equal(await one.keep('a', null), true)
  assert.equal(said.length, 1)
  await chmod(home, 0o700)
  await one.close()
  assert.doesNotMatch(await readFile(file(home), 'utf8'), /first|second/, 'what was sent meanwhile is out of the file as soon as it can be')
})

const until = async (condition: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

test('two different drafts never read as the same one', async () => {
  const one = new UnsentMessages(file(tempDir('hd-unsent-'))), written = words('Review BB')
  await one.keep('a', written)
  assert.equal(await one.keep('a', words('Review Aa'), { again: true, over: [unsentPrint(unsentText(words('Review Aa')))] }), 'gone')
  assert.deepEqual(await one.list(), [{ key: 'a', draft: written }])
})

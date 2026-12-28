import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { inspect } from 'node:util'

import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { AccountSlots } from '../src/accounts.js'
import { SessionArchive } from '../src/archive.js'
import { CredentialBroker } from '../src/credentials.js'
import { Host, Logger, StateStore } from '../src/index.js'
import { SessionNames } from '../src/names.js'
import { SessionPicks } from '../src/session-picks.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

/**
 * One rule for every file the desk keeps for the person. Missing means new. A
 * file that is there and cannot be read is never written over, and the action
 * says which file and what to do. A damaged one is put aside under a dated
 * name before anything new is written, and the person is told where it is.
 */

const agent = runtimeId('fake')
const id = sessionId

interface Store {
  readonly file: string
  /** Opens the store afresh, the way a start of the desk does, and saves one more thing under `name`. */
  save(dir: string, name: string): Promise<unknown>
  /** What a fresh start reads back, by the names it was saved under. */
  read(dir: string): Promise<readonly string[]>
}

const STORES: readonly Store[] = [
  {
    file: 'credentials.json',
    save: (dir, name) => new CredentialBroker(join(dir, 'credentials.json')).store(name, `value of ${name}`, { kind: 'endpoint' }),
    read: async dir => (await new CredentialBroker(join(dir, 'credentials.json')).describe()).map(one => one.name),
  },
  {
    file: 'names.json',
    save: (dir, name) => new SessionNames(join(dir, 'names.json')).set(agent, id(name), name),
    read: async dir => (await new SessionNames(join(dir, 'names.json')).entries()).map(one => one.name),
  },
  {
    file: 'session-picks.json',
    save: (dir, name) => new SessionPicks(join(dir, 'session-picks.json')).set(agent, id(name), { picks: { model: name }, labels: {} }),
    read: async dir => {
      const picks = new SessionPicks(join(dir, 'session-picks.json'))
      await picks.load()
      return ['one', 'two'].filter(name => picks.of(agent, id(name))?.picks['model'] === name)
    },
  },
  {
    file: 'archive.json',
    save: (dir, name) => new SessionArchive(join(dir, 'archive.json')).set(agent, id(name), true),
    read: async dir => {
      const archive = new SessionArchive(join(dir, 'archive.json'))
      await archive.load()
      return ['one', 'two'].filter(name => archive.has(agent, id(name)))
    },
  },
  {
    // An account's id is made for it, so each is known here by the gateway it was added with.
    file: 'accounts.json',
    save: async (dir, name) => {
      mkdirSync(join(dir, 'agent'), { recursive: true })
      new AccountSlots(join(dir, 'accounts.json')).add(agent, join(dir, 'agent'), dir, { name, endpoint: 'http://127.0.0.1:1', credentialRef: name } as never)
    },
    read: async dir => new AccountSlots(join(dir, 'accounts.json')).list().map(slot => slot.gateway?.name ?? ''),
  },
  {
    file: 'state.json',
    save: async (dir, name) => {
      const state = new StateStore(join(dir, 'state.json'))
      await state.load()
      await state.setPreferences({ [name]: true })
    },
    read: async dir => Object.keys((await new StateStore(join(dir, 'state.json')).load()).preferences).filter(name => name === 'one' || name === 'two'),
  },
]

/** Removed once the file is done: a desk closed after its test still writes there. */
const home = (): string => tempDir('hd-saved-files-')

/** What was put aside for `file`, by its name. */
const asides = async (dir: string, file: string): Promise<string[]> =>
  (await readdir(dir)).filter(name => name.startsWith(`${file}.damaged-`)).sort()

for (const store of STORES) {
  test(`${store.file} without read permission is not written over, and all of it is back once it can be read`, async t => {
    const dir = home(), file = join(dir, store.file)
    await store.save(dir, 'one')
    const saved = await readFile(file, 'utf8')
    await chmod(file, 0)
    const refused = await store.save(dir, 'two').then(() => null, (error: unknown) => error)
    await chmod(file, 0o600)
    assert.equal(await readFile(file, 'utf8'), saved, 'the saved file is as it was')
    assert.ok(refused instanceof Error, 'the save says it did not happen')
    assert.ok(refused.message.includes(file), 'it names the file')
    assert.match(refused.message, /access to it/, 'and what to do')
    assert.deepEqual(await asides(dir, store.file), [], 'a file that only cannot be read is not damaged')

    await store.save(dir, 'two')
    assert.deepEqual([...await store.read(dir)].sort(), ['one', 'two'])
  })

  test(`a folder in the place of ${store.file} stays, and the save says so`, async t => {
    const dir = home(), file = join(dir, store.file)
    await mkdir(file)
    await writeFile(join(file, 'inside'), 'kept')
    await assert.rejects(store.save(dir, 'one'), (error: Error) => error.message.includes(file) && /A folder is in its place/.test(error.message))
    assert.equal(await readFile(join(file, 'inside'), 'utf8'), 'kept')
    assert.deepEqual(await asides(dir, store.file), [])
  })

  for (const [how, cut] of [
    ['cut short', (text: string) => text.slice(0, -5)],
    ['empty', () => ''],
    ['of another shape', () => '[1, 2'.concat(']')],
  ] as const) {
    test(`${store.file} ${how} is put aside under a dated name before the next save`, async t => {
      const dir = home(), file = join(dir, store.file)
      await store.save(dir, 'one')
      const damaged = cut(await readFile(file, 'utf8'))
      await writeFile(file, damaged)
      await store.save(dir, 'two')
      const kept = await asides(dir, store.file)
      assert.equal(kept.length, 1, 'put aside once')
      assert.match(kept[0]!, /\.damaged-\d{4}-\d{2}-\d{2}-\d{6}$/, 'the name says when')
      assert.equal(await readFile(join(dir, kept[0]!), 'utf8'), damaged, 'every byte that was there is there')
      assert.deepEqual(await store.read(dir), ['two'], 'saving works again')
      assert.equal((await asides(dir, store.file)).length, 1, 'and nothing more is put aside')
    })
  }

  test(`${store.file} is replaced whole, and a save that fails leaves no half file behind`, async t => {
    const dir = home()
    await store.save(dir, 'one')
    await store.save(dir, 'two')
    assert.deepEqual([...await store.read(dir)].sort(), ['one', 'two'])
    assert.deepEqual((await readdir(dir)).filter(name => /tmp/.test(name)), [])
  })
}

test('two files damaged in the same second are both kept', async t => {
  const dir = home(), file = join(dir, 'names.json')
  for (const text of ['first damage', 'second damage', 'third damage']) {
    await writeFile(file, text)
    await new SessionNames(file).set(agent, id('one'), 'one')
  }
  const kept = await Promise.all((await asides(dir, 'names.json')).map(name => readFile(join(dir, name), 'utf8')))
  assert.deepEqual(kept.sort(), ['first damage', 'second damage', 'third damage'])
})

test('names and keys saved by a newer HarnessDesk are left as they are', async t => {
  const dir = home(), file = join(dir, 'names.json')
  const newer = JSON.stringify({ version: 2, entries: { fake: 'another shape' } })
  await writeFile(file, newer)
  await assert.rejects(new SessionNames(file).set(agent, id('one'), 'one'), /newer HarnessDesk/)
  assert.equal(await readFile(file, 'utf8'), newer)

  const keys = join(dir, 'credentials.json')
  await writeFile(keys, JSON.stringify({ cred_later: { name: 'Later', sealed: { of: 'a newer shape' } } }))
  await new CredentialBroker(keys).store('One', 'value', { kind: 'endpoint' })
  assert.deepEqual(JSON.parse(await readFile(keys, 'utf8')).cred_later, { name: 'Later', sealed: { of: 'a newer shape' } }, 'an entry this build cannot use is carried through')
})

test('a store asked while its file cannot be read answers from the file once it can', async t => {
  const dir = home()
  const names = new SessionNames(join(dir, 'names.json')), keys = new CredentialBroker(join(dir, 'credentials.json'))
  await names.set(agent, id('one'), 'Release plan')
  const ref = await keys.store('One', 'value', { kind: 'endpoint' })
  for (const file of ['names.json', 'credentials.json']) await chmod(join(dir, file), 0)
  const again = new SessionNames(join(dir, 'names.json')), opened = new CredentialBroker(join(dir, 'credentials.json'))
  await again.load()
  assert.equal(again.nameOf(agent, id('one')), null, 'a listing goes on without names')
  await assert.rejects(opened.resolve(ref), /could not read .*credentials\.json/, 'a key is never called gone when its file cannot be read')
  for (const file of ['names.json', 'credentials.json']) await chmod(join(dir, file), 0o600)
  await again.load()
  assert.equal(again.nameOf(agent, id('one')), 'Release plan')
  assert.equal(await opened.resolve(ref), 'value')
})

test('Ask me, chosen while the file could not be read, is not undone by an older Allow in it', async t => {
  const dir = home(), file = join(dir, 'session-picks.json')
  await new SessionPicks(file).set(agent, id('one'), { picks: { approvals: 'allow' }, labels: {} })
  await new SessionPicks(file).set(agent, id('gone'), { picks: { approvals: 'allow' }, labels: {} })
  await chmod(file, 0)
  const picks = new SessionPicks(file)
  await picks.load()
  await assert.rejects(picks.set(agent, id('one'), { picks: { approvals: 'ask' }, labels: {} }), /could not read/)
  await assert.rejects(picks.forget(agent, id('gone')), /could not read/)
  await chmod(file, 0o600)
  await picks.flush()
  const next = new SessionPicks(file)
  await next.load()
  assert.equal(next.of(agent, id('one'))?.picks['approvals'], 'ask')
  assert.equal(next.of(agent, id('gone')), null)
})

/** Keeps every line and detail a log would show, whole. */
class Heard extends Logger {
  constructor(readonly lines: string[] = []) { super('test', { level: 'error', console: false }) }
  override child(): Logger { return new Heard(this.lines) }
  override warn(message: string, details?: unknown): void { this.lines.push(`${message} ${inspect(details, { depth: 9 })}`) }
  override error(message: string, details?: unknown): void { this.lines.push(`${message} ${inspect(details, { depth: 9 })}`) }
}

const desk = (t: TestContext, dir: string, logger: Logger = new Heard()): Host => {
  const host = new Host({ logger, state: new StateStore(join(dir, 'state.json')), version: '9.9.9', catalogRefreshMs: 0 })
  host.register(new FakeRuntime({ capabilities: { nameHistory: false } }))
  t.after(() => host.dispose())
  return host
}
const inboxOf = async (host: Host): Promise<readonly Record<string, unknown>[]> =>
  ((await host.call('app/state/get', {}))['inbox'] ?? []) as readonly Record<string, unknown>[]

test('the person is told once where each damaged file is, also after a restart, and no key is in a message or a log', async t => {
  const dir = home()
  await new CredentialBroker(join(dir, 'credentials.json')).store('Work key', 'not-a-real-key', { kind: 'endpoint' })
  const sealed = Buffer.from('not-a-real-key').toString('base64')
  // Cut in the middle of the key itself, which a parser quotes in its own error.
  const text = await readFile(join(dir, 'credentials.json'), 'utf8')
  await writeFile(join(dir, 'credentials.json'), text.slice(text.indexOf(sealed) - 1, text.indexOf(sealed) + sealed.length))
  await writeFile(join(dir, 'names.json'), '{"version":1,"entr')
  await writeFile(join(dir, 'state.json'), '{"version":1,"installId":"saved-install')

  const heard = new Heard(), first = desk(t, dir, heard)
  await first.start()
  await first.call('credentials/list', {}).catch(() => {})
  const told = await inboxOf(first)
  for (const file of ['credentials.json', 'names.json', 'state.json']) {
    const [kept] = await asides(dir, file)
    assert.ok(kept, `${file} is put aside`)
    const rows = told.filter(row => String(row['body']).includes(join(dir, kept)))
    assert.equal(rows.length, 1, `${file}: told once, with where it is`)
    assert.equal(rows[0]!['tone'], 'warning')
  }
  const said = JSON.stringify(told) + heard.lines.join('\n')
  assert.ok(!said.includes(sealed.slice(0, 8)) && !said.includes('not-a-real-key'), 'nothing of a key is said anywhere')
  await first.dispose()

  const second = desk(t, dir)
  await second.start()
  assert.equal((await inboxOf(second)).length, told.length, 'a restart does not say it again')
})

test('a rename says which file cannot be read, and the desk starts all the same', async t => {
  const dir = home()
  await new SessionNames(join(dir, 'names.json')).set(agent, id('one'), 'one')
  await chmod(join(dir, 'names.json'), 0)
  t.after(() => chmod(join(dir, 'names.json'), 0o600).catch(() => {}))
  const host = desk(t, dir)
  await host.start()
  const refused = await host.call('session/setTitle', { runtime: agent, sessionId: id('one'), title: 'two' }).then(() => null, (error: Error) => error)
  assert.match(refused?.message ?? '', /could not read .*names\.json/)
  assert.deepEqual(await inboxOf(host), [], 'nothing was put aside, so nothing is said to be')
})

test('a save that cannot be finished keeps the last whole file', async t => {
  const dir = home(), file = join(dir, 'names.json')
  const names = new SessionNames(file)
  await names.set(agent, id('one'), 'one')
  const away = join(dir, 'away')
  await rename(file, away)
  // A folder where the file goes makes the last step, the rename, fail.
  await mkdir(join(file, 'x'), { recursive: true })
  await assert.rejects(names.set(agent, id('two'), 'two'))
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')), [], 'no half file is left to pile up')
  await rm(file, { recursive: true })
  await rename(away, file)
  assert.deepEqual((await new SessionNames(file).entries()).map(one => one.name), ['one'])
})

test('a conversation is deleted although its name cannot be cleared, and the answer says so', async t => {
  const dir = home()
  await new SessionNames(join(dir, 'names.json')).set(agent, id('one'), 'one')
  await chmod(join(dir, 'names.json'), 0)
  t.after(() => chmod(join(dir, 'names.json'), 0o600).catch(() => {}))
  const runtime = new FakeRuntime({ capabilities: { nameHistory: false } })
  runtime.history.push({ id: id('one'), runtime: agent, title: 'one', preview: null, cwd: dir, status: { type: 'idle' }, createdAt: 1, updatedAt: 2 } as never)
  const host = new Host({ logger: new Heard(), state: new StateStore(join(dir, 'state.json')), version: '9.9.9', catalogRefreshMs: 0 })
  host.register(runtime)
  t.after(() => host.dispose())
  await host.start()
  const answer = await host.call('session/delete', { runtime: agent, sessionId: id('one') }) as { warning?: string }
  assert.match(answer.warning ?? '', /could not read names\.json\. Give your user access to it/)
  assert.deepEqual(runtime.deleted.map(String), ['one'])
})

import assert from 'node:assert/strict'
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { LibraryUpdates } from '../src/library-updates.js'
import { Host, Logger, StateStore } from '../src/index.js'
import { clearHalfSaves, setFileAside } from '../src/home-file.js'
import { SessionNames } from '../src/names.js'
import { FIRST, LINES, MORE, QUIET, type Store } from './fixtures/saved-stores.js'
import { FakeRuntime } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

/** The rest of the one rule, asked of every store: newer files, links, another shape, and what is said at a start. */

const home = (): string => tempDir('hd-saved-rule-')
const asides = async (path: string): Promise<string[]> =>
  (await readdir(dirname(path))).filter(name => name.startsWith(`${basename(path)}.damaged-`)).sort()
/** Whether it answers with a refusal or goes on without the save is the store's own; the file is what is asked about. */
const attempt = (store: Store, dir: string) => store.save(dir, 'two').then(() => null, (error: Error) => error)
const NEWER = [...FIRST, ...MORE, ...QUIET]
const LINKED = [...NEWER, LINES]

for (const store of NEWER) {
  test(`${store.name}: a file saved by a newer HarnessDesk stays as it is`, async () => {
    const dir = home(), path = join(dir, store.file)
    await store.save(dir, 'one')
    const value = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> | unknown[]
    const newer = JSON.stringify({ ...(Array.isArray(value) ? { ids: value } : value), ...('v' in value ? { v: 99 } : { version: 99 }), added: { by: 'a newer one' } })
    await writeFile(path, newer)
    await attempt(store, dir)
    assert.equal(await readFile(path, 'utf8'), newer)
    assert.deepEqual(await asides(path), [], 'it is not damaged')
  })
}

for (const store of LINKED) {
  test(`${store.name}: a link to a file that is not there is never replaced`, async () => {
    const dir = home(), path = join(dir, store.file)
    await store.save(dir, 'one')
    await rename(path, `${path}-real`)
    await symlink(`${path}-away`, path)
    await attempt(store, dir)
    assert.ok((await lstat(path)).isSymbolicLink(), 'the link is still there')
    assert.deepEqual(await asides(path), [])
    // What it leads to is back, a disk that was plugged in again.
    await rename(`${path}-real`, `${path}-away`)
    await store.save(dir, 'two')
    assert.deepEqual([...await store.read(dir)].sort(), ['one', 'two'])
  })

  test(`${store.name}: a link that works is followed, and a save keeps it a link`, async () => {
    const dir = home(), path = join(dir, store.file), elsewhere = join(home(), 'kept.json')
    await store.save(dir, 'one')
    await rename(path, elsewhere)
    await symlink(elsewhere, path)
    await store.save(dir, 'two')
    assert.deepEqual([...await store.read(dir)].sort(), ['one', 'two'])
    assert.ok((await lstat(path)).isSymbolicLink())
    assert.equal(await realpath(path), await realpath(elsewhere))
    assert.deepEqual(await asides(path), [])
  })
}

for (const [store, text] of [
  [FIRST.find(one => one.file === 'state.json')!, '{}'],
  [FIRST.find(one => one.file === 'state.json')!, '{"version":1,"data":{"workspaces":[],"preferences":{}}}'],
  [FIRST.find(one => one.file === 'state.json')!, '{"version":1,"workspaces":"saved text","preferences":"saved text"}'],
  [FIRST.find(one => one.file === 'credentials.json')!, '{"cred_1":"saved text"}'],
  [MORE.find(one => one.file === 'commands-seen.json')!, '{}'],
  [MORE.find(one => one.file === 'commands-seen.json')!, '{"version":1,"approvals":"saved text","before":"saved text"}'],
  [LINES, ''],
] as const) {
  test(`${store.file} that holds ${text || 'nothing'} is damaged: it is put aside before the next save`, async () => {
    const dir = home(), path = join(dir, store.file)
    await store.save(dir, 'one')
    await writeFile(path, text)
    await store.save(dir, 'two')
    const kept = await asides(path)
    assert.equal(kept.length, 1)
    assert.equal(await readFile(join(dirname(path), kept[0]!), 'utf8'), text)
    assert.deepEqual(await store.read(dir), ['two'])
  })
}

test('an empty list of keys is a list: the last key was deleted', async () => {
  const dir = home(), store = FIRST.find(one => one.file === 'credentials.json')!
  await writeFile(join(dir, store.file), '{}')
  await store.save(dir, 'one')
  assert.deepEqual(await asides(join(dir, store.file)), [])
})

class Quiet extends Logger {
  constructor() { super('test', { level: 'error', console: false }) }
  override child(): Logger { return this }
}
const agent = runtimeId('fake')
const desk = (t: TestContext, dir: string): Host => {
  const host = new Host({ logger: new Quiet(), state: new StateStore(join(dir, 'state.json')), version: '9.9.9', catalogRefreshMs: 0 })
  host.register(new FakeRuntime({ capabilities: { nameHistory: false } }))
  t.after(() => host.dispose())
  return host
}
type Row = { title: string; body: string; kind: string }
const inboxOf = async (host: Host): Promise<readonly Row[]> => ((await host.call('app/state/get', {}))['inbox'] ?? []) as readonly Row[]
/** What cannot be read is looked at beside the start, never in its way. */
const settled = async (host: Host, count: number): Promise<readonly Row[]> => {
  for (let i = 0; i < 100 && (await inboxOf(host)).length < count; i += 1) await new Promise(done => setTimeout(done, 20))
  await new Promise(done => setTimeout(done, 50))
  return inboxOf(host)
}

test('a file put aside before a start that failed is told at the next one, once', async t => {
  const dir = home()
  await new StateStore(join(dir, 'state.json')).load()
  await writeFile(join(dir, 'names.json'), '{"cut')
  await mkdir(join(dir, 'lead'))
  await writeFile(join(dir, 'lead', 'work.json'), '{"cut')
  // Moved by a desk that ended before it could say so: all that is left of it is on the disk.
  setFileAside(join(dir, 'names.json')); setFileAside(join(dir, 'lead', 'work.json'))
  await writeFile(join(dir, 'notes.txt.damaged-2026-01-02-030405'), 'not one of ours')
  const first = desk(t, dir)
  await first.start()
  const told = await settled(first, 2)
  assert.deepEqual(told.map(row => row.title).sort(), [
    'Conversation names: the file was damaged, so a new one was started.', 'The Lead’s work: the file was damaged, so a new one was started.'])
  assert.ok(told.some(row => row.body.includes(join(dir, 'names.json.damaged-'))))
  await first.call('app/state/set', { patch: { inbox: [] } })
  await first.dispose()
  const second = desk(t, dir)
  await second.start()
  assert.deepEqual(await settled(second, 0), [], 'read and cleared, it is not said again')
})

test('what cannot be read is said once at a start, and again only when it happens again', async t => {
  const dir = home(), files = ['accounts.json', 'names.json', 'archive.json', 'session-picks.json']
  await new StateStore(join(dir, 'state.json')).load()
  await new SessionNames(join(dir, 'names.json')).set(agent, sessionId('one'), 'one')
  for (const file of files.filter(one => one !== 'names.json')) await writeFile(join(dir, file), '{}')
  for (const file of files) await chmod(join(dir, file), 0)
  t.after(async () => { for (const file of files) await chmod(join(dir, file), 0o600).catch(() => {}) })
  const first = desk(t, dir)
  await first.start()
  const told = await settled(first, files.length)
  assert.equal(told.length, files.length)
  for (const file of files) assert.ok(told.some(row => row.body.includes(join(dir, file)) && /Give your user access to it/.test(row.body)), file)
  await first.dispose()
  const second = desk(t, dir)
  await second.start()
  assert.equal((await settled(second, files.length)).length, files.length, 'the same trouble is not said twice')
  await second.dispose()
  await chmod(join(dir, 'names.json'), 0o600)
  await new Promise(done => setTimeout(done, 20))
  await chmod(join(dir, 'names.json'), 0)
  const third = desk(t, dir)
  await third.start()
  assert.equal((await settled(third, files.length + 1)).length, files.length + 1)
})

test('triggers paused because their settings cannot be used say why', async t => {
  const dir = home()
  await writeFile(join(dir, 'triggers-preferences.json'), '{"version":1,"paus')
  const host = desk(t, dir)
  await host.start()
  const told = await settled(host, 1)
  assert.deepEqual(told.map(row => row.title), ['Triggers are paused: their settings could not be read.'])
  assert.match(told[0]!.body, /triggers-preferences\.json is damaged\..*Settings/)
  assert.equal(await readFile(join(dir, 'triggers-preferences.json'), 'utf8'), '{"version":1,"paus')
})

test('the Library opens while its own list cannot be read', async t => {
  const dir = home(), library = join(dir, 'library')
  await mkdir(library); await writeFile(join(library, 'manifest.json'), '{"version":1,"entries":[]}'); await chmod(join(library, 'manifest.json'), 0)
  t.after(() => chmod(join(library, 'manifest.json'), 0o600).catch(() => {}))
  const updates = new LibraryUpdates(library, { check: async () => { throw new Error('not asked') } }, dir)
  assert.deepEqual((await updates.read([], {})).entries, [])
  await assert.rejects(updates.check([]), /could not read .*manifest\.json/, 'a check for updates needs the list')
})

test('half saves of a desk that was killed are cleared at a start, and nothing else is', async t => {
  const dir = home(), uuid = '0c7e6a52-6f0e-4b5c-9d6e-0f6f8f1f2a3b'
  await new StateStore(join(dir, 'state.json')).load()
  await mkdir(join(dir, 'lead'))
  const left = [`credentials.json.4242.${uuid}.tmp`, `names.json.4242.${uuid}.tmp`, 'accounts.json.tmp-4242', `lead/work.json.${uuid}.tmp`]
  const others = [`notes.${uuid}.tmp`, 'credentials.json.tmp', `names.json.4243.${uuid}.tmp`]
  for (const name of [...left, ...others]) await writeFile(join(dir, name), 'half')
  // Left by an earlier desk; the last one is being written now.
  for (const name of [...left, ...others.slice(0, 2)]) await utimes(join(dir, name), 1, 1)
  const host = desk(t, dir)
  await host.start()
  for (let i = 0; i < 100 && (await readdir(dir)).includes('accounts.json.tmp-4242'); i += 1) await new Promise(done => setTimeout(done, 20))
  const now = [...await readdir(dir), ...(await readdir(join(dir, 'lead'))).map(name => `lead/${name}`)]
  assert.deepEqual(left.filter(name => now.includes(name)), [])
  assert.deepEqual(others.filter(name => now.includes(name)), others)
  for (const name of others) await unlink(join(dir, name))
})

test('the word about a damaged list of keys says a key deleted later stays in the copy', async t => {
  const dir = home()
  await new StateStore(join(dir, 'state.json')).load()
  await writeFile(join(dir, 'credentials.json'), '{"cut'); await writeFile(join(dir, 'names.json'), '{"cut')
  setFileAside(join(dir, 'credentials.json')); setFileAside(join(dir, 'names.json'))
  const host = desk(t, dir)
  await host.start()
  const told = await settled(host, 2), keys = told.find(row => row.title.startsWith('Saved keys'))!
  assert.match(keys.body, /A key you delete now stays in that copy until you move it to the Trash\.$/)
  assert.doesNotMatch(told.find(row => row !== keys)!.body, /Trash/)
})

test('an empty file of conversations is damaged: said once, with the daily copies there are, which stay', async t => {
  const dir = home(), good = ['sessions-2026-10-06.sqlite', 'sessions-2026-10-07.sqlite']
  await new StateStore(join(dir, 'state.json')).load()
  await writeFile(join(dir, 'sessions.sqlite'), '')
  await writeFile(join(dir, 'sessions.sqlite-wal'), 'what was not written back yet')
  for (const name of good) await writeFile(join(dir, name), name)
  const first = desk(t, dir)
  await first.start()
  const told = await settled(first, 1)
  assert.deepEqual(told.map(row => row.title), ['Conversations: the file was damaged, so a new one was started.'])
  const [kept] = await asides(join(dir, 'sessions.sqlite'))
  assert.ok(kept && told[0]!.body.includes(join(dir, kept)))
  assert.match(told[0]!.body, /daily copies.*sessions-2026-10-06\.sqlite \(October 6, 2026\), sessions-2026-10-07\.sqlite \(October 7, 2026\)/)
  assert.equal(await readFile(join(dir, `${kept}-wal`), 'utf8'), 'what was not written back yet', 'it goes with the file it belongs to')
  await first.dispose()
  assert.deepEqual((await readdir(dir)).filter(name => /^sessions-.*\.sqlite$/.test(name)).sort(), good)
  const second = desk(t, dir)
  await second.start()
  assert.equal((await settled(second, 1)).length, 1, 'the new file is not empty, and nothing is said twice')
})

test('a first start makes its file of conversations and says nothing', async t => {
  const dir = home(), host = desk(t, dir)
  await host.start()
  assert.deepEqual(await settled(host, 0), [])
  assert.deepEqual(await asides(join(dir, 'sessions.sqlite')), [])
})

test('a copy that was told of is not told again in another time zone', async t => {
  const dir = home(), zone = process.env['TZ']
  t.after(() => { if (zone === undefined) delete process.env['TZ']; else process.env['TZ'] = zone })
  process.env['TZ'] = 'Asia/Tokyo'
  await new StateStore(join(dir, 'state.json')).load()
  for (const name of ['names.json', 'archive.json']) { await writeFile(join(dir, name), '{"cut'); setFileAside(join(dir, name)) }
  const first = desk(t, dir)
  await first.start()
  const told = await settled(first, 2)
  assert.equal(told.length, 2)
  // One is cleared and one still stands.
  await first.call('app/state/set', { patch: { inbox: told.slice(1) } })
  await first.dispose()
  process.env['TZ'] = 'America/Los_Angeles'
  const second = desk(t, dir)
  await second.start()
  assert.deepEqual(await settled(second, 1), told.slice(1))
})

test('a whole new file beside one that is missing or empty is left: it may be the only good one', async () => {
  const dir = home(), tmp = '.4242.0c7e6a52-6f0e-4b5c-9d6e-0f6f8f1f2a3b.tmp'
  const files = { 'credentials.json': null, 'names.json': '', 'archive.json': '{"version":1}', 'session-picks.json': null, 'commands-seen.key': null }
  for (const [name, text] of Object.entries(files)) {
    if (text !== null) await writeFile(join(dir, name), text)
    await writeFile(join(dir, name + tmp), name === 'session-picks.json' ? '{"cut' : name.endsWith('.key') ? 'sealed' : '{"version":1}')
    await utimes(join(dir, name + tmp), 1, 1)
  }
  await clearHalfSaves(dir)
  assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.tmp')).sort(),
    ['commands-seen.key', 'credentials.json', 'names.json'].map(name => name + tmp))
})

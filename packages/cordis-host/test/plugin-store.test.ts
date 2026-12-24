import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { clearPluginStore, ExtensionKernel, mergePermissions, PLUGIN_STORE_LIMITS, PluginCapabilityHost, PluginStore, setPluginStore, type StoreApi } from '../src/index.js'

/**
 * `ctx.store`: a plugin's own data for each project. The host decides whose
 * it is and which project it belongs to; a caller names only a key.
 */

const folder = async (t: TestContext): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'hd-plugin-store-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

const files = async (directory: string): Promise<string[]> =>
  (await readdir(directory, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort()

test('a value outlives the store that kept it, and each plugin and project has its own', async (t) => {
  const directory = await folder(t)
  const store = new PluginStore({ directory })
  await store.set('one', '/work/a', 'cursor', '{"at":3}')
  await store.set('one', '/work/b', 'cursor', '"b"')
  await store.set('one', null, 'cursor', 'null')
  await store.set('two', '/work/a', 'cursor', '"other"')

  const again = new PluginStore({ directory })
  assert.equal(await again.get('one', '/work/a', 'cursor'), '{"at":3}')
  assert.equal(await again.get('one', '/work/b', 'cursor'), '"b"')
  assert.equal(await again.get('one', null, 'cursor'), 'null')
  assert.equal(await again.get('two', '/work/a', 'cursor'), '"other"')
  assert.equal(await again.get('two', '/work/b', 'cursor'), undefined)
})

test('whether anything is kept is answered for every project at once, and is an error when it cannot be read', async (t) => {
  const directory = await folder(t)
  const store = new PluginStore({ directory })
  assert.equal(await store.holds('one'), false)
  await store.set('one', '/work/a', 'cursor', '1')
  await store.set('one', '/work/b', 'cursor', '1')
  await store.delete('one', '/work/a', 'cursor')
  assert.equal(await store.holds('one'), true, 'another project still has something')
  assert.equal(await store.holds('two'), false)
  await store.delete('one', '/work/b', 'cursor')
  assert.equal(await store.holds('one'), false, 'records with nothing in them are nothing kept')

  await store.set('one', '/work/a', 'cursor', '1')
  const [record] = await files(directory)
  await writeFile(record!, JSON.stringify({ version: 99 }))
  await assert.rejects(new PluginStore({ directory }).holds('one'), /newer HarnessDesk/)
  // The copy kept of a damaged record goes with an uninstall too, so it counts.
  await writeFile(record!, 'not a record')
  const again = new PluginStore({ directory })
  assert.equal(await again.get('one', '/work/a', 'cursor'), undefined)
  await again.set('one', '/work/a', 'cursor', '1')
  await again.delete('one', '/work/a', 'cursor')
  assert.equal(await again.holds('one'), true)
})

test('two ids that differ only in case are two plugins, on a disk that would read them as one', async (t) => {
  const store = new PluginStore({ directory: await folder(t) })
  await store.set('notes', '/work', 'key', '1')
  assert.equal(await store.get('Notes', '/work', 'key'), undefined)
})

test('every checkout of a project shares one store, and a folder with no known project is refused', async (t) => {
  const store = new PluginStore({
    directory: await folder(t),
    projectOf: async (checkout) => checkout.startsWith('/work/repo') ? '/work/repo' : null,
  })
  await store.set('one', '/work/repo', 'state', '"kept"')
  assert.equal(await store.get('one', '/work/repo-lane-2', 'state'), '"kept"')
  await assert.rejects(store.get('one', '/elsewhere', 'state'), /could not tell which project/)
})

test('keys are listed in order, by prefix, and a deleted one is gone', async (t) => {
  const store = new PluginStore({ directory: await folder(t) })
  for (const key of ['run:2', 'cursor', 'run:1']) await store.set('one', '/work', key, 'true')
  assert.deepEqual(await store.keys('one', '/work'), ['cursor', 'run:1', 'run:2'])
  assert.deepEqual(await store.keys('one', '/work', 'run:'), ['run:1', 'run:2'])
  assert.equal(await store.delete('one', '/work', 'run:1'), true)
  assert.equal(await store.delete('one', '/work', 'run:1'), false)
  assert.deepEqual(await store.keys('one', '/work', 'run:'), ['run:2'])
})

test('writes made at once are all kept', async (t) => {
  const directory = await folder(t)
  const store = new PluginStore({ directory })
  await Promise.all(Array.from({ length: 40 }, (_, index) => store.set('one', '/work', `k${index}`, String(index))))
  assert.equal((await new PluginStore({ directory }).keys('one', '/work')).length, 40)
  assert.equal((await files(directory)).length, 1, 'no temporary file is left behind')
})

test('a key, a value and a whole store each have a limit, and a refused write changes nothing', async (t) => {
  const store = new PluginStore({ directory: await folder(t) })
  for (const key of ['', '../up', '__proto__', '.hidden', 'a b', 'k'.repeat(PLUGIN_STORE_LIMITS.keyChars + 1)]) {
    await assert.rejects(store.set('one', '/work', key, '1'), /A key is 1 to/, JSON.stringify(key))
  }
  await assert.rejects(store.set('one', '/work', 'big', JSON.stringify('x'.repeat(PLUGIN_STORE_LIMITS.valueBytes))), /at most 256 KB/)
  await assert.rejects(store.set('one', '/work', 'bad', '{not json'), /JSON values only/)
  // Measured as it is kept: each of these is written out in 21 digits.
  await assert.rejects(store.set('one', '/work', 'big', `[${Array(50_000).fill('1e20').join(',')}]`), /at most 256 KB/)

  const block = JSON.stringify('x'.repeat(PLUGIN_STORE_LIMITS.valueBytes - 2))
  for (let index = 0; index < 15; index += 1) await store.set('one', '/work', `block-${index}`, block)
  await assert.rejects(store.set('one', '/work', 'block-15', block), /at most 4 MB/)
  assert.equal((await store.keys('one', '/work')).length, 15)
})

test('the number of keys is limited', async (t) => {
  const directory = await folder(t)
  const seed = new PluginStore({ directory })
  await seed.set('one', '/work', 'seed', '1')
  const [file] = await files(directory)
  const record = JSON.parse(await readFile(file!, 'utf8')) as { entries: Record<string, unknown> }
  record.entries = Object.fromEntries(Array.from({ length: PLUGIN_STORE_LIMITS.keys }, (_, index) => [`k${index}`, index]))
  await writeFile(file!, JSON.stringify(record))
  const store = new PluginStore({ directory })
  await assert.rejects(store.set('one', '/work', 'one-more', '1'), /at most 1000 keys/)
  await store.set('one', '/work', 'k0', '"replaced"')
})

test('a record that is not whole is copied aside before anything is written over it', async (t) => {
  const directory = await folder(t)
  await new PluginStore({ directory }).set('one', '/work', 'key', '"kept"')
  const [file] = await files(directory)
  await writeFile(file!, '{"version":1,"plugin":"one","ent')

  const told: { plugin: string; saved: string }[] = []
  const store = new PluginStore({ directory, now: () => 42, onDamaged: (report) => told.push(report) })
  assert.equal(await store.get('one', '/work', 'key'), undefined)
  await store.set('one', '/work', 'key', '"new"')
  assert.equal(told.length, 1)
  assert.equal(told[0]!.plugin, 'one')
  assert.equal(await readFile(told[0]!.saved, 'utf8'), '{"version":1,"plugin":"one","ent')
  assert.equal(await new PluginStore({ directory }).get('one', '/work', 'key'), '"new"')
})

test('a record a newer version wrote is left as it is, and the call says so', async (t) => {
  const directory = await folder(t)
  await new PluginStore({ directory }).set('one', '/work', 'key', '"kept"')
  const [file] = await files(directory)
  const newer = (await readFile(file!, 'utf8')).replace('"version":1', '"version":2')
  await writeFile(file!, newer)
  const store = new PluginStore({ directory })
  await assert.rejects(store.get('one', '/work', 'key'), /newer HarnessDesk/)
  await assert.rejects(store.set('one', '/work', 'key', '1'), /newer HarnessDesk/)
  assert.equal(await readFile(file!, 'utf8'), newer)
})

test('only the person who runs the desk can read the record', { skip: process.platform === 'win32' }, async (t) => {
  const directory = await folder(t)
  await new PluginStore({ directory }).set('one', '/work', 'key', '1')
  const [file] = await files(directory)
  assert.equal((await stat(file!)).mode & 0o777, 0o600)
})

test('a write still finding its project when the plugin is cleared does not bring anything back', async (t) => {
  const directory = await folder(t)
  let find: (project: string) => void = () => undefined
  const found = new Promise<string>((resolve) => { find = resolve })
  let slow = false
  const store = new PluginStore({ directory, projectOf: (checkout) => (slow ? found : Promise.resolve(checkout)) })
  await store.set('one', '/work', 'key', '1')
  slow = true
  const late = [store.set('one', '/work', 'key', '2'), store.set('one', '/work', 'key', '3')]
  const cleared = store.clear('one')
  slow = false
  // Another plugin does not wait for it.
  await store.set('two', '/work', 'key', '1')
  find('/work')
  await Promise.all([...late, cleared])
  assert.equal((await files(directory)).length, 1, 'only the other plugin’s')
  assert.equal(await store.get('one', '/work', 'key'), undefined)
})

test('two writes keep the order they were made in, however long each takes to find its project', async (t) => {
  const waits = [30, 0]
  const store = new PluginStore({
    directory: await folder(t),
    projectOf: async (checkout) => { await new Promise((resolve) => setTimeout(resolve, waits.shift() ?? 0)); return checkout },
  })
  await Promise.all([store.set('one', '/work', 'key', '"first"'), store.set('one', '/work', 'key', '"second"')])
  assert.equal(await store.get('one', '/work', 'key'), '"second"')
})

test('clearing a plugin forgets every project of its own and nothing of another’s', async (t) => {
  const store = new PluginStore({ directory: await folder(t) })
  setPluginStore(store)
  t.after(() => setPluginStore(null))
  await store.set('one', '/work/a', 'key', '1')
  await store.set('one', '/work/b', 'key', '1')
  await store.set('two', '/work/a', 'key', '1')
  await clearPluginStore('one')
  assert.equal(await store.get('one', '/work/a', 'key'), undefined)
  assert.equal(await store.get('one', '/work/b', 'key'), undefined)
  assert.equal(await store.get('two', '/work/a', 'key'), '1')
})

// ------------------------------------------------------ through the plugin's gate

test('the parent refuses a store call from a plugin without the proposal, and from one without the grant', async (t) => {
  setPluginStore(new PluginStore({ directory: await folder(t) }))
  t.after(() => setPluginStore(null))
  const call = { kind: 'store', method: 'set', key: 'k', json: '1' }
  const unnamed = new PluginCapabilityHost('p', mergePermissions({ storage: true }))
  await assert.rejects(unnamed.serve(call, undefined), /ctx\.store is a proposed API/)
  const ungranted = new PluginCapabilityHost('p', mergePermissions({ workspace: { read: true, write: true } }), undefined, ['store'])
  await assert.rejects(ungranted.serve(call, undefined), /Permission denied: storage/)
  const granted = new PluginCapabilityHost('p', mergePermissions({ storage: true }), undefined, ['store'])
  await granted.serve(call, undefined)
  assert.equal(await granted.serve({ kind: 'store', method: 'get', key: 'k' }, undefined), '1')
})

test('the project is the lease’s checkout, and no field of the request names a plugin or a project', async (t) => {
  setPluginStore(new PluginStore({ directory: await folder(t) }))
  t.after(() => setPluginStore(null))
  const one = new PluginCapabilityHost('one', mergePermissions({ storage: true }), undefined, ['store'])
  const two = new PluginCapabilityHost('two', mergePermissions({ storage: true }), undefined, ['store'])
  const lane = { root: '/work/a', enterCheckout: true }
  await one.serve({ kind: 'store', method: 'set', key: 'k', json: '"a"' }, lane)
  assert.equal(await one.serve({ kind: 'store', method: 'get', key: 'k' }, { root: '/work/b', enterCheckout: true }), null)
  assert.equal(await two.serve({ kind: 'store', method: 'get', key: 'k', plugin: 'one', project: '/work/a' }, lane), null)
  assert.equal(await one.serve({ kind: 'store', method: 'get', key: 'k' }, lane), '"a"')
})

test('a request that is not one is refused as malformed', () => {
  const host = new PluginCapabilityHost('p', mergePermissions({ storage: true }), undefined, ['store'])
  for (const call of [
    { kind: 'store' }, { kind: 'store', method: 'clear', key: 'k' }, { kind: 'store', method: 'get' },
    { kind: 'store', method: 'set', key: 'k', json: 1 }, { kind: 'store', method: 'keys', prefix: 3 },
  ]) assert.throws(() => host.serve(call, undefined), /not a capability request/, JSON.stringify(call))
})

test('a built-in reaches its store through ctx, and a value it holds is not the one kept', async (t) => {
  setPluginStore(new PluginStore({ directory: await folder(t) }))
  t.after(() => setPluginStore(null))
  const kernel = new ExtensionKernel({ proposedApiAllowed: () => true })
  t.after(() => kernel.dispose())
  let store: StoreApi | undefined
  await kernel.load({
    manifest: { id: 'keeper', name: 'Keeper', permissions: mergePermissions({ storage: true }), proposedApi: ['store'] },
    plugin: { name: 'keeper', apply: (ctx: { store: StoreApi }) => { store = ctx.store } } as never,
  })
  assert.ok(store)
  const value = { seen: [1, 2] }
  await store.set('state', value)
  value.seen.push(3)
  assert.deepEqual(await store.get('state'), { seen: [1, 2] })
  assert.equal(await store.get('nothing'), undefined)
  await store.set('none', null)
  assert.equal(await store.get('none'), null)
  assert.deepEqual(await store.keys(), ['none', 'state'])
  await assert.rejects(store.set('gone', undefined), /JSON values only/)
  await assert.rejects(store.set('count', 1n), /JSON values only/)
})

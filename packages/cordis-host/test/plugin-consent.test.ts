import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { ConsentRecord, pluginSourceKey, rolledBack } from '../src/index.js'

/**
 * The consent record keys entries by plugin id, and an id is any safe
 * directory name — `constructor` and `toString` among them. An entry that
 * is not there has to read as absent, not as what every object inherits.
 */
test('a plugin named after an inherited property is recorded, then held to its record', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-consent-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const record = new ConsentRecord(join(dir, 'plugin-consent.json'))
  const manifest = new TextEncoder().encode('{"id":"constructor"}')

  for (const id of ['constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(await record.matches(id, manifest), false, `${id}: no entry is no agreement`)
    assert.equal(await record.check(id, manifest), 'recorded', `${id}: a first start records it`)
    assert.equal(await record.check(id, manifest), 'agreed', `${id}: and the next start agrees`)
    assert.equal(await record.check(id, new TextEncoder().encode('{}')), 'changed', `${id}: a changed manifest is refused`)
  }
})

const A = 'a'.repeat(64), B = 'b'.repeat(64)
const fresh = async (t: { after(fn: () => Promise<void>): void }) => {
  const dir = await mkdtemp(join(tmpdir(), 'hd-consent-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'plugin-consent.json')
  return { path, record: new ConsentRecord(path) }
}

test('a yes keeps where the package came from and which plugins it may call, through a rollback and back', async (t) => {
  const { record } = await fresh(t)
  await record.record('release', A, { source: 'npm:release', calls: { 'word-count': 'npm:word-count' } })
  await record.record('release', B, { source: 'local:/work/release', calls: { 'word-count': 'local:/work/word-count' } })
  const now = await record.entry('release')
  assert.deepEqual(now, {
    manifest: B, source: 'local:/work/release', calls: { 'word-count': 'local:/work/word-count' },
    previous: A, earlier: { source: 'npm:release', calls: { 'word-count': 'npm:word-count' } },
  })
  // The earlier copy comes back with the calls agreed to for it, not with the ones agreed to since.
  const back = rolledBack(now)!
  assert.deepEqual(back, {
    manifest: A, source: 'npm:release', calls: { 'word-count': 'npm:word-count' },
    previous: B, earlier: { source: 'local:/work/release', calls: { 'word-count': 'local:/work/word-count' } },
  })
  await record.put('release', back)
  assert.deepEqual(rolledBack(await record.entry('release')), now)
  assert.equal(rolledBack({ manifest: A }), null)
})

test('a call waiting for a plugin is bound once, and never moved to another package', async (t) => {
  const { record } = await fresh(t)
  await record.record('release', A, { source: 'npm:release' })
  await record.bindCall('release', 'word-count', 'npm:word-count')
  await record.bindCall('release', 'word-count', 'local:/tmp/other')
  await record.bindCall('nobody', 'word-count', 'npm:word-count')
  assert.deepEqual((await record.entry('release'))?.calls, { 'word-count': 'npm:word-count' })
  assert.equal(await record.entry('nobody'), undefined)
})

test('a binding that does not read is none, and an inherited name is not one', async (t) => {
  const { path, record } = await fresh(t)
  await record.record('release', A, { source: 'npm:release', calls: { 'word-count': 'npm:word-count' } })
  const file = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  const entries = (file['plugins'] ?? file) as Record<string, Record<string, unknown>>
  entries['release']!['calls'] = { 'word-count': 7, other: null }
  entries['release']!['source'] = ['npm:release']
  await writeFile(path, JSON.stringify(file))
  const read = await new ConsentRecord(path).entry('release')
  assert.deepEqual(read, { manifest: A })
  await record.bindCall('release', 'constructor', 'npm:constructor')
  assert.deepEqual((await record.entry('release'))?.calls, { constructor: 'npm:constructor' })
})

test('the same plugin is the same source at another version, and another place is not', () => {
  const npm = (specifier: string) => pluginSourceKey({ kind: 'npm', specifier } as never)
  assert.equal(npm('word-count@1.0.0'), npm('word-count@2.1.0'))
  assert.equal(npm('@acme/word-count@1.0.0'), 'npm:@acme/word-count')
  assert.notEqual(npm('word-count'), npm('@acme/word-count'))
  assert.notEqual(pluginSourceKey({ kind: 'git', url: 'https://example.com/a.git' } as never), pluginSourceKey({ kind: 'git', url: 'https://example.com/b.git' } as never))
  assert.notEqual(pluginSourceKey({ kind: 'git', url: 'https://example.com/a.git', directory: 'x' } as never), pluginSourceKey({ kind: 'git', url: 'https://example.com/a.git', directory: 'y' } as never))
  assert.equal(pluginSourceKey({ kind: 'builtin' }), 'builtin')
  assert.notEqual(pluginSourceKey({ kind: 'local', path: 'builtin' }), 'builtin')
})

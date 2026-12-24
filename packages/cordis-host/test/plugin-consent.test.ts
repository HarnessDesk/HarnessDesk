import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { agreedCopy, ConsentRecord, coversCopy, pluginSourceKey, rolledBack } from '../src/index.js'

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

const D = 'd'.repeat(64)
const to = (source: string, ...manifests: string[]) => ({ 'word-count': { source, manifests } })

test('a yes keeps where the package came from and which copies it may call, through a rollback and back', async (t) => {
  const { record } = await fresh(t)
  await record.record('release', A, { source: 'npm:release', calls: to('npm:word-count', D) })
  await record.record('release', B, { source: 'local:/work/release', calls: to('local:/work/word-count', D) })
  const now = await record.entry('release')
  assert.deepEqual(now, {
    manifest: B, source: 'local:/work/release', calls: to('local:/work/word-count', D),
    previous: A, earlier: { source: 'npm:release', calls: to('npm:word-count', D) },
  })
  // The earlier copy comes back with the calls agreed to for it, not with the ones agreed to since.
  const back = rolledBack(now)!
  assert.deepEqual(back, {
    manifest: A, source: 'npm:release', calls: to('npm:word-count', D),
    previous: B, earlier: { source: 'local:/work/release', calls: to('local:/work/word-count', D) },
  })
  await record.put('release', back)
  assert.deepEqual(rolledBack(await record.entry('release')), now)
  assert.equal(rolledBack({ manifest: A }), null)
})

test('a yes covers the copies it was given for, and no other one of the same package', () => {
  const agreed = { source: 'npm:word-count', manifests: [A, B] }
  assert.equal(coversCopy(agreed, { source: 'npm:word-count', manifest: A }), true)
  assert.equal(coversCopy(agreed, { source: 'npm:word-count', manifest: B }), true)
  assert.equal(coversCopy(agreed, { source: 'npm:word-count', manifest: D }), false, 'a version nobody was shown')
  assert.equal(coversCopy(agreed, { source: 'local:/tmp/word-count', manifest: A }), false, 'the same manifest from another place')
  assert.equal(coversCopy(agreed, undefined), false)
  assert.equal(coversCopy(undefined, { source: 'npm:word-count', manifest: A }), false)
  // A yes from before copies were kept says which package it was, and that is not enough.
  assert.equal(coversCopy({ source: 'npm:word-count' }, { source: 'npm:word-count', manifest: A }), false)
  // What is part of the desk changes with the desk, and has no copy of its own to be bound to.
  assert.equal(coversCopy(agreedCopy({ source: 'builtin' }), { source: 'builtin' }), true)
  assert.deepEqual(agreedCopy({ source: 'npm:word-count', manifest: A }), { source: 'npm:word-count', manifests: [A] })
})

test('a copy is added to a yes only for the caller that was shown, and never from another place', async (t) => {
  const { record } = await fresh(t)
  const first = { source: 'npm:word-count', manifest: D }
  const caller = { source: 'npm:release', manifest: A }
  await record.record('release', A, { source: 'npm:release' })
  await record.bindCall('release', 'word-count', first, { source: 'npm:release', manifest: B })
  assert.equal((await record.entry('release'))?.calls, undefined, 'another version of the caller than the one the review named')
  await record.bindCall('release', 'word-count', first, { source: 'local:/tmp/release', manifest: A })
  assert.equal((await record.entry('release'))?.calls, undefined, 'another package that says the same of itself')
  await record.bindCall('release', 'word-count', first, caller)
  await record.bindCall('release', 'word-count', first, caller)
  await record.bindCall('release', 'word-count', { source: 'local:/tmp/other', manifest: B }, caller)
  await record.bindCall('nobody', 'word-count', first, caller)
  assert.deepEqual((await record.entry('release'))?.calls, to('npm:word-count', D))
  await record.bindCall('release', 'word-count', { source: 'npm:word-count', manifest: B }, caller)
  assert.deepEqual((await record.entry('release'))?.calls, to('npm:word-count', D, B))
  assert.equal(await record.entry('nobody'), undefined)

  // The newest few are kept: a copy agreed to long ago is asked about again.
  const many = Array.from({ length: 9 }, (_, at) => at.toString(16).repeat(64))
  for (const manifest of many) await record.bindCall('release', 'word-count', { source: 'npm:word-count', manifest }, caller)
  assert.deepEqual((await record.entry('release'))?.calls, to('npm:word-count', ...many.slice(-8)))
})

test('a binding that does not read is none, and an inherited name is not one', async (t) => {
  const { path, record } = await fresh(t)
  await record.record('release', A, { source: 'npm:release', calls: to('npm:word-count', D) })
  const written = async (calls: unknown, source: unknown = ['npm:release']) => {
    const file = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    const entries = (file['plugins'] ?? file) as Record<string, Record<string, unknown>>
    Object.assign(entries['release']!, { calls, source })
    await writeFile(path, JSON.stringify(file))
    return new ConsentRecord(path).entry('release')
  }
  assert.deepEqual(await written({ 'word-count': 7, other: null, older: 'npm:word-count', third: { manifests: [D] } }), { manifest: A })
  // What is not a digest is dropped, so nothing written there can match a copy by accident.
  assert.deepEqual((await written({ 'word-count': { source: 'npm:word-count', manifests: [7, 'd', '', D.toUpperCase(), D] } }))?.calls, to('npm:word-count', D))
  assert.deepEqual((await written({ 'word-count': { source: 'npm:word-count', manifests: D } }))?.calls, { 'word-count': { source: 'npm:word-count' } })
  await written({})
  await record.bindCall('release', 'constructor', { source: 'npm:constructor', manifest: B }, { source: 'npm:release', manifest: A })
  assert.deepEqual((await record.entry('release'))?.calls, { constructor: { source: 'npm:constructor', manifests: [B] } })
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

test('two specifiers are one source only where they name one package', () => {
  const npm = (specifier: string) => pluginSourceKey({ kind: 'npm', specifier } as never)
  // What a registry is asked for by name keeps its key at every version.
  for (const wanted of ['word-count', 'word-count@latest', 'word-count@^1.0.0', 'word-count@1.0.0']) assert.equal(npm(wanted), 'npm:word-count', wanted)
  // Anything that takes the package from elsewhere is its own source, whatever name stands in front of it.
  const elsewhere = [
    'word-count@npm:other-count@1.0.0', 'word-count@https://example.com/word-count.tgz', 'word-count@file:../word-count',
    'word-count@../word-count', 'word-count@./word-count.tgz', './word-count', 'word-count.tgz', 'word-count@git+https://example.com/a.git', 'acme/word-count',
  ]
  const keys = elsewhere.map(npm)
  for (const [at, key] of keys.entries()) assert.match(key, /^npm:sha256:[0-9a-f]{64}$/, elsewhere[at] ?? '')
  assert.equal(new Set(keys).size, keys.length)
  // An address is compared as it is written: no two of them are taken for one.
  const git = (url: string) => pluginSourceKey({ kind: 'git', url } as never)
  assert.notEqual(git('https://example.com/a.git'), git('https://example.com/A.git'))
  assert.notEqual(git('https://example.com/a.git'), git('https://example.com/a.git/'))
})

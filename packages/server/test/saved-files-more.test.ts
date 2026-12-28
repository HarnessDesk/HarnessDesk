import assert from 'node:assert/strict'
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { LoadoutStore } from '../src/loadouts.js'
import { SeatHeldCards } from '../src/seat-held-cards.js'
import { MORE, type Store } from './fixtures/saved-stores.js'
import { tempDir } from './scratch.js'

/** The rule of `saved-files.test.ts`, held to the other stores that keep something a person chose. */

const asides = async (path: string): Promise<string[]> =>
  (await readdir(dirname(path))).filter(name => name.startsWith(`${basename(path)}.damaged-`))
const again = (store: Store, dir: string) => store.save(dir, 'two').then(() => null, (error: Error) => error)

for (const store of MORE) {
  test(`${store.name}: a file that cannot be read is not written over, and the change says so`, async t => {
    const dir = tempDir('hd-saved-more-'), path = join(dir, store.file)
    await store.save(dir, 'one')
    const before = await readFile(path, 'utf8')
    await chmod(path, 0)
    t.after(() => chmod(path, 0o600).catch(() => {}))
    const failure = await again(store, dir)
    await chmod(path, 0o600)
    // A phone is removed whatever its list answers; the account is asked at once instead.
    if (store.file === 'relay-unlinks.json') assert.equal(failure, null)
    else assert.match(failure?.message ?? '', /could not (?:be )?read/, 'the change must not look saved')
    assert.equal(await readFile(path, 'utf8'), before)
    await store.save(dir, 'two')
    assert.deepEqual([...await store.read(dir)].sort(), ['one', 'two'], 'and it goes through once the file can be read')
  })

  for (const [how, damage] of [['cut short', (text: string) => text.slice(0, Math.floor(text.length / 2))], ['empty', () => '']] as const) {
    test(`${store.name}: a file that is ${how} is kept under a dated name, and the change is saved`, async () => {
      const dir = tempDir('hd-saved-more-'), path = join(dir, store.file)
      await store.save(dir, 'one')
      const left = damage(await readFile(path, 'utf8'))
      await writeFile(path, left)
      assert.equal(await again(store, dir), null)
      const kept = await asides(path)
      assert.equal(kept.length, 1)
      assert.match(kept[0]!, /\.damaged-\d{4}-\d{2}-\d{2}-\d{6}$/)
      assert.equal(await readFile(join(dirname(path), kept[0]!), 'utf8'), left)
      assert.deepEqual(await store.read(dir), ['two'])
    })
  }
}

for (const [name, file, store] of [
  ['approved attachments', 'attachment-trust.key', MORE[2]!],
  ['approved commands', 'commands-seen.key', MORE[3]!],
  ['triggers', 'triggers-key.bin', MORE[4]!],
] as const) {
  test(`${name}: the key that vouches for them is never replaced while it cannot be read, and is kept when it is damaged`, async t => {
    const dir = tempDir('hd-saved-key-'), path = join(dir, file)
    await store.save(dir, 'one')
    const key = await readFile(path)
    await chmod(path, 0)
    t.after(() => chmod(path, 0o600).catch(() => {}))
    const failure = await again(store, dir)
    await chmod(path, 0o600)
    assert.match(failure?.message ?? '', /could not read/)
    assert.deepEqual(await readFile(path), key)
    assert.deepEqual(await store.read(dir), ['one'])

    await writeFile(path, 'cut')
    assert.equal(await again(store, dir), null)
    const kept = await asides(path)
    assert.equal(kept.length, 1)
    assert.equal(await readFile(join(dir, kept[0]!), 'utf8'), 'cut')
  })
}

test('attachments approved in a newer HarnessDesk are left as they are, with their key', async () => {
  const dir = tempDir('hd-saved-newer-'), file = join(dir, 'attachment-trust.json')
  await MORE[2]!.save(dir, 'one')
  const key = await readFile(join(dir, 'attachment-trust.key'))
  const newer = JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), version: 99 })
  await writeFile(file, newer)
  assert.deepEqual(await MORE[2]!.read(dir), [], 'nothing is permitted from a file this build cannot read')
  assert.match((await again(MORE[2]!, dir))?.message ?? '', /newer HarnessDesk/)
  assert.equal(await readFile(file, 'utf8'), newer)
  assert.deepEqual(await readFile(join(dir, 'attachment-trust.key')), key)
})

test('what a conversation was started with, past a damaged line, is kept beside it', async () => {
  const dir = tempDir('hd-saved-loadout-'), store = new LoadoutStore(dir), text = 'damaged line\n{"epoch":1}\n'
  const unknown = { reported: false as const, reason: 'This agent does not report it.' }
  await mkdir(join(dir, 'fake'))
  await writeFile(join(dir, 'fake', 's1.ndjson'), text)
  await store.append({ version: 1, runtime: runtimeId('fake'), session: sessionId('s1'), seat: null, build: '1', source: 'fake', approximate: false, observedAt: 1,
    skills: unknown, mcp: unknown, memory: unknown, agents: unknown })
  assert.equal((await store.history(runtimeId('fake'), sessionId('s1'))).length, 1)
  const [kept] = await asides(join(dir, 'fake', 's1.ndjson'))
  assert.ok(kept)
  assert.equal(await readFile(join(dir, 'fake', kept), 'utf8'), text)
})

test('which cards a Seat held is not written over while the file cannot be read', async t => {
  const dir = tempDir('hd-saved-held-'), file = join(dir, 'seat-held-cards.json')
  const text = JSON.stringify({ version: 1, seats: [{ seat: 'seat-1', cards: [{ id: 1, state: 'done', updatedAt: 5 }] }] })
  await writeFile(file, text); await chmod(file, 0)
  t.after(() => chmod(file, 0o600).catch(() => {}))
  const held = new SeatHeldCards(file)
  await held.load().catch(() => {})
  const seat = { id: 'seat-2', board: 'b', session: { runtime: 'fake', sessionId: 's1' }, openedAt: 1 }
  const board = { id: 'b', channel: [], intents: [{ id: 2, state: 'open', updatedAt: 6, claim: { runtime: 'fake', sessionId: 's1' } }] }
  await held.observe([seat] as never, board as never, () => null)
  await chmod(file, 0o600)
  assert.equal(await readFile(file, 'utf8'), text)
  await held.observe([seat] as never, board as never, () => null)
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).seats.map((one: { seat: string }) => one.seat).sort(), ['seat-1', 'seat-2'])
})

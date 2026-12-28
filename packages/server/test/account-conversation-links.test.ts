import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs, {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { linkHome, AccountSlots } from '../src/accounts.js'
import { conversationFoldersNamed, repairConversationLinks, type AgentLinks } from '../src/account-links.js'
import { FAKE_RUNTIME_ID } from './fixtures/fake-runtime.js'
import { tempDir } from './scratch.js'

/**
 * An agent writes down each conversation's file by the path it was opened
 * through, and for an added account that path goes through its folder of links.
 * Measured with the real CLI 0.173.0: with the folder gone every such
 * conversation is refused, with its one link back it opens.
 */

const RECORD = { database: 'state.sqlite', table: 'threads', column: 'rollout_path' }

const rig = (name = 'hd-links-') => {
  const root = tempDir(name)
  const primary = join(root, 'agent')
  mkdirSync(join(primary, 'sessions', '2026'), { recursive: true })
  mkdirSync(join(primary, 'archived_sessions'))
  mkdirSync(join(primary, 'skills'))
  writeFileSync(join(primary, 'sessions', '2026', 'one.jsonl'), 'one\n')
  writeFileSync(join(primary, 'archived_sessions', 'two.jsonl'), 'two\n')
  writeFileSync(join(primary, 'config.toml'), 'model = "x"\n')
  const links: AgentLinks = {
    home: primary, conversations: ['sessions', 'archived_sessions'], credentials: ['auth.json', '.credentials.json'], record: RECORD,
  }
  const file = join(root, 'accounts.json')
  const logged: { message: string; details: unknown }[] = []
  const open = () => new AccountSlots(file, (message, details) => logged.push({ message, details }), new Map([[FAKE_RUNTIME_ID, links]]))
  return { root, primary, links, file, logged, open, accounts: join(root, 'accounts') }
}

const id = (hex: string): string => `${FAKE_RUNTIME_ID}-${hex}`

/** The agent's record, in write-ahead mode as the real one is. */
const record = (path: string, paths: readonly string[], table = 'threads', column = 'rollout_path TEXT NOT NULL'): DatabaseSync => {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE ${table} (id TEXT PRIMARY KEY, ${column}, title TEXT)`)
  const insert = db.prepare(`INSERT INTO ${table} VALUES (?, ?, 'a title')`)
  db.exec('BEGIN')
  paths.forEach((entry, index) => insert.run(String(index), entry))
  db.exec('COMMIT')
  return db
}

test('removing an account keeps only the links its conversations are recorded through', () => {
  const { primary, accounts, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, join(accounts, '..'))
  writeFileSync(join(slot.home, 'auth.json'), '{"token":"second"}')
  writeFileSync(join(slot.home, '.credentials.json'), '{"token":"tool"}')
  mkdirSync(join(slot.home, 'tmp', 'arg0'), { recursive: true })
  const conversation = join(slot.home, 'sessions', '2026', 'one.jsonl')
  const archived = join(slot.home, 'archived_sessions', 'two.jsonl')

  slots.remove(slot.id)

  assert.equal(readFileSync(conversation, 'utf8'), 'one\n', 'the recorded path still leads to the conversation')
  assert.equal(readFileSync(archived, 'utf8'), 'two\n', 'and so does an archived one')
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions'], 'the sign-in and everything else is gone')
  assert.equal(readlinkSync(join(slot.home, 'sessions')), join(primary, 'sessions'))
})

test('a folder kept for its conversations is no account, and adding again works', () => {
  const { primary, accounts, open, root } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  slots.remove(slot.id)
  for (const roster of [slots, open()]) {
    assert.deepEqual(roster.list(), [])
    assert.equal(roster.find(slot.id), null)
    assert.deepEqual(roster.pruneEmpty(FAKE_RUNTIME_ID), [])
    assert.deepEqual(roster.pruneDuplicates(FAKE_RUNTIME_ID, primary), [])
    roster.relink(FAKE_RUNTIME_ID, primary)
  }
  assert.deepEqual(readdirSync(join(accounts, slot.id)).sort(), ['archived_sessions', 'sessions'], 'a start leaves it as it is')
  const again = slots.add(FAKE_RUNTIME_ID, primary, root)
  assert.notEqual(again.home, slot.home, 'a new account never takes a kept folder')
  assert.equal(existsSync(join(again.home, 'config.toml')), true)
  assert.equal(slots.list().length, 1)
})

test('a duplicate dropped at the start keeps its conversations readable', () => {
  const { primary, root, open } = rig()
  const key = JSON.stringify({ OPENAI_API_KEY: 'fixture' })
  writeFileSync(join(primary, 'auth.json'), key)
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  writeFileSync(join(slot.home, 'auth.json'), key)
  assert.deepEqual(slots.pruneDuplicates(FAKE_RUNTIME_ID, primary), [slot.id])
  assert.equal(readFileSync(join(slot.home, 'sessions', '2026', 'one.jsonl'), 'utf8'), 'one\n')
  assert.equal(existsSync(join(slot.home, 'auth.json')), false)
})

test('an account nothing ever ran as is dropped whole', () => {
  const { primary, root, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  slots.discard(slot)
  assert.equal(existsSync(slot.home), false)
  assert.deepEqual(slots.list(), [])
})

/** Makes the entry a real file in the account's folder, as one the agent or the person made there. */
const real = (folder: string, entry: string, text = entry): void => {
  rmSync(join(folder, entry), { recursive: true, force: true })
  writeFileSync(join(folder, entry), text)
}

test('only what may hold conversations stays when the account goes', () => {
  const { primary, root, open, logged } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  rmSync(join(slot.home, 'archived_sessions'))
  mkdirSync(join(slot.home, 'archived_sessions'))
  writeFileSync(join(slot.home, 'archived_sessions', 'mine.jsonl'), 'mine\n')
  for (const entry of ['state_9.sqlite', 'state_9.sqlite-wal', 'state_9.sqlite-shm']) real(slot.home, entry)
  // Nothing else does, whatever its name.
  for (const entry of ['auth.json', '.credentials.json', 'config.toml', 'notes.txt', '.hidden', 'anything', 'alone.sqlite-wal', 'auth_1.sqlite']) real(slot.home, entry)
  mkdirSync(join(slot.home, 'folder', 'deeper'), { recursive: true })
  writeFileSync(join(slot.home, 'folder', 'deeper', 'file'), 'x')
  mkdirSync(join(slot.home, 'named.sqlite'))

  slots.remove(slot.id)

  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions', 'state_9.sqlite', 'state_9.sqlite-shm', 'state_9.sqlite-wal'])
  assert.equal(readFileSync(join(slot.home, 'archived_sessions', 'mine.jsonl'), 'utf8'), 'mine\n')
  assert.equal(readFileSync(join(slot.home, 'state_9.sqlite'), 'utf8'), 'state_9.sqlite')
  assert.deepEqual(logged.find(entry => /may hold conversations/.test(entry.message))?.details,
    { home: slot.home, kept: ['archived_sessions', 'state_9.sqlite', 'state_9.sqlite-shm', 'state_9.sqlite-wal'] })
})

const BOTH = ['sessions', 'archived_sessions']
const HISTORY = 'history_1.sqlite'

/** A database as the agent makes it, with what it last wrote still in its log. Left open, so the log stays. */
const database = (path: string): DatabaseSync => {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, turns INTEGER, name TEXT, archived INTEGER)')
  return db
}
const add = (db: DatabaseSync, name: string): void => { db.prepare('INSERT INTO threads VALUES (?, 1, NULL, 0)').run(name) }
const rows = (path: string): unknown[] => {
  const db = new DatabaseSync(path)
  try { return db.prepare('SELECT id, turns, name, archived FROM threads ORDER BY id').all().map(row => ({ ...row })) } finally { db.close() }
}
/** Closes nothing cleanly: the files as they are now, put where the open ones were. */
const freeze = (db: DatabaseSync, path: string): void => {
  const files = [path, `${path}-wal`, `${path}-shm`].map(file => [file, readFileSync(file)] as const)
  db.close()
  for (const [file, bytes] of files) writeFileSync(file, bytes)
}

test('an account that made its own database first shares the one of the agent again after a start', () => {
  const { primary, root, open, logged } = rig()
  // 1. Added while the agent's home has no database, the account talks first and makes one.
  const slot = open().add(FAKE_RUNTIME_ID, primary, root)
  const own = database(join(slot.home, HISTORY))
  add(own, 'first words')
  freeze(own, join(slot.home, HISTORY))
  // 2. The first account talks, and has one of its own.
  const shared = database(join(primary, HISTORY))
  add(shared, 'theirs')
  add(shared, 'other')
  freeze(shared, join(primary, HISTORY))
  // 3. Two starts.
  for (const _start of [1, 2]) open().relink(FAKE_RUNTIME_ID, primary)
  assert.equal(lstatSync(join(slot.home, HISTORY)).isSymbolicLink(), true)
  assert.equal(readlinkSync(join(slot.home, HISTORY)), join(primary, HISTORY))
  assert.equal(readlinkSync(join(slot.home, `${HISTORY}-wal`)), join(primary, `${HISTORY}-wal`))
  // 4. A turn, a name and an archive of the account are seen from the first one.
  const used = new DatabaseSync(join(slot.home, HISTORY))
  used.exec("UPDATE threads SET turns = 2, name = 'Plan' WHERE id = 'theirs'; UPDATE threads SET archived = 1 WHERE id = 'other'")
  used.close()
  assert.deepEqual(rows(join(primary, HISTORY)), [
    { id: 'other', turns: 1, name: null, archived: 1 }, { id: 'theirs', turns: 2, name: 'Plan', archived: 0 },
  ])
  // Its own is aside, whole: also what was only in its log. One, after two starts, and never linked.
  assert.deepEqual(readdirSync(slot.home).filter(name => name.startsWith('set-aside-')).sort(),
    ['', '-shm', '-wal'].map(end => `set-aside-${HISTORY}${end}`))
  assert.equal(readdirSync(primary).some(name => name.startsWith('set-aside-')), false)
  assert.deepEqual(rows(join(slot.home, `set-aside-${HISTORY}`)), [{ id: 'first words', turns: 1, name: null, archived: 0 }])
  assert.deepEqual(open().list().map(one => one.id), [slot.id])
  assert.equal(logged.filter(entry => /set aside/.test(entry.message)).length, 1)
  // The removal keeps it by the same rule as any database, and nothing else.
  writeFileSync(join(slot.home, 'auth.json'), '{}')
  open().remove(slot.id)
  assert.equal(readdirSync(slot.home).every(name => BOTH.includes(name) || name.startsWith(`set-aside-${HISTORY}`)), true)
  assert.equal(existsSync(join(slot.home, `set-aside-${HISTORY}`)), true)
})

test("beside a conversations folder of its own an account's database stays, and never beside another one's log", () => {
  const { primary, root } = rig()
  for (const entry of ['state_9.sqlite', 'state_9.sqlite-wal', 'state_9.sqlite-shm', 'other_1.sqlite']) writeFileSync(join(primary, entry), 'shared')
  const slot = join(root, 'slot')
  mkdirSync(join(slot, 'sessions'), { recursive: true })
  writeFileSync(join(slot, 'sessions', 'mine.jsonl'), 'mine')
  writeFileSync(join(slot, 'state_9.sqlite'), 'own')
  writeFileSync(join(slot, 'state_9.sqlite-shm'), 'own')
  symlinkSync(join(primary, 'state_9.sqlite-wal'), join(slot, 'state_9.sqlite-wal'))
  writeFileSync(join(slot, 'config.toml'), 'diverged')
  for (const _start of [1, 2]) {
    linkHome(primary, slot, undefined, BOTH)
    assert.equal(readFileSync(join(slot, 'sessions', 'mine.jsonl'), 'utf8'), 'mine')
    assert.equal(readFileSync(join(slot, 'state_9.sqlite'), 'utf8'), 'own')
    assert.equal(readFileSync(join(slot, 'state_9.sqlite-shm'), 'utf8'), 'own')
    assert.equal(lstatSync(join(slot, 'state_9.sqlite-wal'), { throwIfNoEntry: false }), undefined, "the shared database's log is not this one's")
    assert.equal(readlinkSync(join(slot, 'other_1.sqlite')), join(primary, 'other_1.sqlite'))
    assert.equal(readlinkSync(join(slot, 'config.toml')), join(primary, 'config.toml'))
  }
})

test('only a sessions folder of its own holds the database there, not an archived one', () => {
  const { primary, root } = rig()
  writeFileSync(join(primary, HISTORY), 'shared')
  const slot = join(root, 'slot')
  mkdirSync(join(slot, 'archived_sessions'), { recursive: true })
  mkdirSync(join(slot, 'sessions')) // Empty, so it gives way to the link.
  writeFileSync(join(slot, 'archived_sessions', 'mine.jsonl'), 'mine')
  writeFileSync(join(slot, HISTORY), 'own')
  linkHome(primary, slot, undefined, BOTH)
  assert.equal(readFileSync(join(slot, HISTORY), 'utf8'), 'shared')
  assert.equal(readFileSync(join(slot, `set-aside-${HISTORY}`), 'utf8'), 'own')
  assert.equal(readFileSync(join(slot, 'archived_sessions', 'mine.jsonl'), 'utf8'), 'mine')
})

test('databases set aside never pile up', () => {
  const { primary, root } = rig()
  writeFileSync(join(primary, HISTORY), 'shared')
  writeFileSync(join(primary, 'other_1.sqlite'), 'shared')
  const slot = join(root, 'slot'), said: string[] = []
  const start = (): void => { linkHome(primary, slot, undefined, BOTH, message => said.push(message)) }
  const own = (text: string, name = HISTORY): void => { rmSync(join(slot, name), { force: true }); writeFileSync(join(slot, name), text) }
  start()
  for (const text of ['one', 'two', 'three', 'four']) { own(text); start(); start() }
  const read = (name: string): string => readFileSync(join(slot, name), 'utf8')
  assert.deepEqual([`set-aside-${HISTORY}`, `set-aside-2-${HISTORY}`, `set-aside-3-${HISTORY}`].map(read), ['one', 'two', 'three'], 'the older ones stay')
  assert.equal(readdirSync(slot).filter(name => name.startsWith('set-aside-')).length, 3)
  assert.equal(read(HISTORY), 'four', 'then the account keeps what it has')
  assert.match(said.at(-1)!, /three.*keeps its own/)
  own('else', 'other_1.sqlite')
  start()
  assert.equal(read('set-aside-other_1.sqlite'), 'else', 'and each database counts for itself')
  assert.equal(read('other_1.sqlite'), 'shared')
})

test('a database is set aside whole, or not at all', t => {
  const { primary, root } = rig()
  writeFileSync(join(primary, HISTORY), 'shared')
  const make = (name: string): string => {
    const slot = join(root, name)
    mkdirSync(slot)
    const db = database(join(slot, HISTORY))
    add(db, name)
    freeze(db, join(slot, HISTORY))
    return slot
  }
  // Cut off after the database had moved: the next start brings its log after it, to the newest.
  const cut = make('cut')
  writeFileSync(join(cut, `set-aside-${HISTORY}`), 'older')
  renameSync(join(cut, HISTORY), join(cut, `set-aside-2-${HISTORY}`))
  linkHome(primary, cut, undefined, BOTH)
  assert.deepEqual(rows(join(cut, `set-aside-2-${HISTORY}`)), [{ id: 'cut', turns: 1, name: null, archived: 0 }])
  assert.equal(readFileSync(join(cut, `set-aside-${HISTORY}`), 'utf8'), 'older')
  assert.equal(readFileSync(join(cut, HISTORY), 'utf8'), 'shared')
  // The log cannot be moved: the database goes back to it, and nothing is linked.
  const stuck = make('stuck'), said: string[] = []
  const rename = fs.renameSync
  const refused = t.mock.method(fs, 'renameSync', (...args: Parameters<typeof rename>) => {
    if (String(args[0]) === join(stuck, `${HISTORY}-wal`)) throw Object.assign(new Error('Resource busy'), { code: 'EBUSY' })
    return rename(...args)
  })
  syncBuiltinESMExports()
  try { linkHome(primary, stuck, undefined, BOTH, message => said.push(message)) } finally { refused.mock.restore(); syncBuiltinESMExports() }
  assert.equal(readdirSync(stuck).some(name => name.startsWith('set-aside-')), false)
  assert.deepEqual(rows(join(stuck, HISTORY)), [{ id: 'stuck', turns: 1, name: null, archived: 0 }])
  assert.match(said[0]!, /could not be set aside/)
})

test('what stays and what goes is decided by one look at the folder', t => {
  const { primary, root, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  real(slot.home, 'state_9.sqlite')
  const list = fs.readdirSync
  let looks = 0
  const counted = t.mock.method(fs, 'readdirSync', ((...args: Parameters<typeof list>) => {
    const found = list(...args)
    // The agent's last write: a log that appears once the folder has been listed.
    if (String(args[0]) === slot.home && ++looks === 1) writeFileSync(join(slot.home, 'state_9.sqlite-wal'), 'last words')
    return found
  }) as typeof list)
  syncBuiltinESMExports()
  try { slots.remove(slot.id) } finally { counted.mock.restore(); syncBuiltinESMExports() }
  assert.equal(readFileSync(join(slot.home, 'state_9.sqlite-wal'), 'utf8'), 'last words')
  assert.equal(readFileSync(join(slot.home, 'state_9.sqlite'), 'utf8'), 'state_9.sqlite')
})

test("a gateway account's own settings file goes with it", () => {
  const { primary, root, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root, { name: 'Acme', endpoint: 'https://gw.acme.dev', credentialRef: 'ref' })
  writeFileSync(join(slot.home, 'config.toml'), 'base_url = "http://127.0.0.1:1/token"\n')
  slots.remove(slot.id)
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions'])
})

test('a start never replaces a real conversations folder, and shares one from the first', () => {
  const { primary, root } = rig()
  const slot = join(root, 'slot')
  const conversations = ['sessions', 'archived_sessions']
  mkdirSync(join(slot, 'archived_sessions'), { recursive: true })
  writeFileSync(join(slot, 'archived_sessions', 'mine.jsonl'), 'mine\n')
  linkHome(primary, slot, undefined, conversations)
  assert.equal(readFileSync(join(slot, 'archived_sessions', 'mine.jsonl'), 'utf8'), 'mine\n')
  assert.equal(readlinkSync(join(slot, 'sessions')), join(primary, 'sessions'))

  // Before the agent has archived anything there is no folder to link to, and
  // an account would make a private one.
  const fresh = join(root, 'fresh')
  mkdirSync(fresh)
  linkHome(fresh, join(root, 'other'), undefined, conversations)
  assert.equal(readlinkSync(join(root, 'other', 'archived_sessions')), join(fresh, 'archived_sessions'))
})

test('folders an older version removed are made again with only their conversation links', () => {
  const { primary, accounts, open, root } = rig()
  mkdirSync(accounts)
  const kept = open().add(FAKE_RUNTIME_ID, primary, root)
  const before = readdirSync(kept.home).sort()
  mkdirSync(join(accounts, id('bbbbbb')))
  const slots = open()
  const named = [id('aaaaaa'), id('bbbbbb'), String(kept.id), 'someone-else', id('xyz'), `../${id('cccccc')}`, '..', '']
  assert.deepEqual(slots.restoreConversations(FAKE_RUNTIME_ID, named), { made: [id('aaaaaa'), id('bbbbbb')], missing: [] })
  assert.deepEqual(readdirSync(join(accounts, id('aaaaaa'))).sort(), ['archived_sessions', 'sessions'])
  assert.equal(readFileSync(join(accounts, id('aaaaaa'), 'sessions', '2026', 'one.jsonl'), 'utf8'), 'one\n')
  assert.deepEqual(readdirSync(join(accounts, id('bbbbbb'))).sort(), ['archived_sessions', 'sessions'], 'an empty folder is one the repair began')
  assert.deepEqual(readdirSync(kept.home).sort(), before)
  assert.deepEqual(readdirSync(accounts).sort(), [id('aaaaaa'), id('bbbbbb'), String(kept.id)].sort())
  assert.deepEqual(slots.list().map(slot => slot.id), [kept.id], 'none of them is an account')
  assert.deepEqual(slots.restoreConversations(FAKE_RUNTIME_ID, named), NOTHING, 'and there is nothing to do twice')
})

test('a folder the repair left half-way is finished, and no other', () => {
  const { primary, accounts, open } = rig()
  const folder = (hex: string): string => { mkdirSync(join(accounts, id(hex)), { recursive: true }); return join(accounts, id(hex)) }
  symlinkSync(join(primary, 'sessions'), join(folder('aaaaaa'), 'sessions'))
  symlinkSync(join(primary, 'skills'), join(folder('bbbbbb'), 'sessions'))
  symlinkSync(join(primary, 'sessions'), join(folder('cccccc'), 'sessions'))
  writeFileSync(join(folder('cccccc'), 'auth.json'), '{}')
  mkdirSync(join(folder('dddddd'), 'sessions'))
  writeFileSync(join(accounts, id('eeeeee')), 'a file')
  symlinkSync(folder('ffffff'), join(accounts, id('abcdef')))
  const names = ['aaaaaa', 'bbbbbb', 'cccccc', 'dddddd', 'eeeeee', 'abcdef'].map(id)
  assert.deepEqual(open().restoreConversations(FAKE_RUNTIME_ID, names), { made: [id('aaaaaa')], missing: [] })
  assert.deepEqual(readdirSync(join(accounts, id('aaaaaa'))).sort(), ['archived_sessions', 'sessions'])
  assert.deepEqual(readdirSync(join(accounts, id('bbbbbb'))), ['sessions'])
  assert.deepEqual(readdirSync(join(accounts, id('cccccc'))).sort(), ['auth.json', 'sessions'])
  assert.deepEqual(readdirSync(join(accounts, id('dddddd'))), ['sessions'])
  assert.deepEqual(readdirSync(join(accounts, id('ffffff'))), [])
})

const NOTHING = { made: [], missing: [] }

test('nothing is made again on any doubt', () => {
  const nowhere = rig()
  assert.deepEqual(nowhere.open().restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), NOTHING, 'no accounts folder')
  assert.equal(existsSync(nowhere.accounts), false)

  const elsewhere = rig()
  mkdirSync(join(elsewhere.root, 'other'))
  symlinkSync(join(elsewhere.root, 'other'), elsewhere.accounts)
  assert.deepEqual(elsewhere.open().restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), NOTHING, 'an accounts folder that is a link')
  assert.deepEqual(readdirSync(join(elsewhere.root, 'other')), [])

  const empty = rig()
  mkdirSync(empty.accounts)
  rmSync(empty.primary, { recursive: true })
  assert.deepEqual(empty.open().restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), { made: [], missing: [id('aaaaaa')] }, 'no home to point at')
  assert.deepEqual(readdirSync(empty.accounts), [])

  const inside = rig()
  mkdirSync(inside.accounts)
  renameSync(inside.primary, join(inside.accounts, 'agent'))
  const slots = new AccountSlots(inside.file, undefined, new Map([[FAKE_RUNTIME_ID, { ...inside.links, home: join(inside.accounts, 'agent') }]]))
  assert.deepEqual(slots.restoreConversations(FAKE_RUNTIME_ID, [id('aaaaaa')]), NOTHING, "a home that is one of the desk's own folders")
})

test("the agent's record is read for this desk's folders and nothing is written beside it", async () => {
  const { primary, links, accounts, root } = rig()
  mkdirSync(accounts)
  const path = join(primary, RECORD.database)
  const named = async (): Promise<string[]> => {
    const look = await conversationFoldersNamed(FAKE_RUNTIME_ID, links, accounts, join(root, 'copy'))
    assert.ok('folders' in look)
    assert.equal(existsSync(join(root, 'copy')), false, 'its copy is gone')
    return [...look.folders].sort()
  }
  const db = record(path, [
    join(primary, 'sessions', '2026', 'one.jsonl'),
    join(accounts, id('aaaaaa'), 'sessions', '2026', 'a.jsonl'),
    join(accounts, id('aaaaaa'), 'sessions', '2025', 'b.jsonl'),
    join(accounts, id('bbbbbb'), 'archived_sessions', 'c.jsonl'),
    join(accounts, id('cccccc'), 'elsewhere', 'd.jsonl'),
    join(accounts, id('dddddd'), 'sessions'),
    join(accounts, 'another-eeeeee', 'sessions', 'e.jsonl'),
    join(accounts, id('ffffff'), '..', 'sessions', 'f.jsonl'),
    `${accounts}-other/${id('abcdef')}/sessions/g.jsonl`,
    `/elsewhere/accounts/${id('abcdef')}/sessions/h.jsonl`,
  ])
  const state = () => readdirSync(primary).filter(name => name.startsWith(RECORD.database)).map(name => {
    const { size, mtimeMs } = statSync(join(primary, name))
    return [name, size, mtimeMs]
  })
  const open = state()
  assert.equal(open.length, 3, 'read while its owner has it open')
  assert.deepEqual(await named(), [id('aaaaaa'), id('bbbbbb')])
  assert.deepEqual(state(), open)
  db.close()
  const closed = state()
  assert.deepEqual(await named(), [id('aaaaaa'), id('bbbbbb')])
  assert.deepEqual(state(), closed)
})

test('a record in another form names nothing', async () => {
  const named = async (make: (path: string, paths: string[]) => void): Promise<readonly string[]> => {
    const { primary, links, accounts, root } = rig()
    mkdirSync(accounts)
    make(join(primary, RECORD.database), [join(accounts, id('aaaaaa'), 'sessions', 'a.jsonl')])
    const look = await conversationFoldersNamed(FAKE_RUNTIME_ID, links, accounts, join(root, 'copy'))
    assert.ok('folders' in look, 'another form is an answer, not a look that failed')
    return look.folders
  }
  assert.deepEqual(await named((path, paths) => record(path, paths).close()), [id('aaaaaa')], 'the form we know')
  assert.deepEqual(await named(() => {}), [], 'no record')
  assert.deepEqual(await named(path => writeFileSync(path, 'not a database at all, only some text')), [])
  assert.deepEqual(await named((path, paths) => record(path, paths, 'conversations').close()), [], 'another table')
  assert.deepEqual(await named((path, paths) => record(path, paths, 'threads', 'rollout_file TEXT').close()), [], 'another column')
  assert.deepEqual(await named((path, paths) => record(path, paths, 'threads', 'rollout_path BLOB').close()), [], 'another type')
})

/* A removal cut off between the row and the folder. */

const MARK = '.harnessdesk-removing'

test('a removal that was cut off is finished at the next start', () => {
  const { primary, root, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  writeFileSync(join(slot.home, 'auth.json'), '{"token":"second"}')
  slots.forgetDurably(slot.id, slot, true)
  assert.equal(existsSync(join(slot.home, MARK)), true)

  const next = open()
  next.finishRemovals()
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions'])
  assert.deepEqual(next.list(), [])
})

test('one entry that cannot be deleted holds up no other, and the next start tries it again', () => {
  const { primary, root, open, logged } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  // One in the way of the sign-ins, which go first, and one among the rest.
  const locked = ['auth.json', 'm-locked'].map(name => join(slot.home, name))
  for (const path of locked) {
    mkdirSync(path)
    writeFileSync(join(path, 'inside'), 'x')
    chmodSync(path, 0o500)
  }
  for (const name of ['.credentials.json', 'a-before.json', 'z-after.json']) writeFileSync(join(slot.home, name), '{}')
  try {
    slots.remove(slot.id)
    const left = [MARK, 'archived_sessions', 'auth.json', 'm-locked', 'sessions']
    assert.deepEqual(readdirSync(slot.home).sort(), left)
    assert.match(JSON.stringify(logged.at(-1)), /could not be removed.*auth\.json.*m-locked/)
    open().finishRemovals()
    assert.deepEqual(readdirSync(slot.home).sort(), left, 'still marked while anything is left')
    assert.equal(logged.some(entry => /is finished/.test(entry.message)), false)
  } finally { for (const path of locked) if (existsSync(path)) chmodSync(path, 0o700) }
  open().finishRemovals()
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions'])
})

test('the mark is there before the row goes, and goes with the clearing', () => {
  const { primary, root, open, file } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  writeFileSync(join(slot.home, 'auth.json'), '{}')
  // The list cannot be saved, so the row does not go: neither does the mark stay.
  chmodSync(root, 0o500)
  try { assert.throws(() => slots.forgetDurably(slot.id, slot, true)) } finally { chmodSync(root, 0o700) }
  assert.equal(existsSync(join(slot.home, MARK)), false)
  assert.deepEqual(open().list().map(one => one.id), [slot.id])

  slots.forgetDurably(slot.id, slot, true)
  slots.restoreDurably(slot)
  assert.equal(existsSync(join(slot.home, MARK)), false, 'an account whose sign-out failed is an account again')
  slots.forgetDurably(slot.id, slot, true)
  slots.purge(slot)
  assert.deepEqual(readdirSync(slot.home).sort(), ['archived_sessions', 'sessions'])
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).accounts, [])
})

test('only a marked folder without a row is cleared', () => {
  const { primary, root, open, accounts, file } = rig()
  const slots = open()
  const [kept, live, moved, foreign] = [1, 2, 3, 4].map(() => {
    const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
    writeFileSync(join(slot.home, 'auth.json'), '{}')
    return slot
  }) as [ReturnType<AccountSlots['add']>, ReturnType<AccountSlots['add']>, ReturnType<AccountSlots['add']>, ReturnType<AccountSlots['add']>]
  slots.forgetDurably(kept.id, kept) // One whose owner cannot be read keeps its folder.
  assert.equal(existsSync(join(kept.home, MARK)), false)
  for (const slot of [live, moved]) writeFileSync(join(slot.home, MARK), FAKE_RUNTIME_ID)
  slots.forgetDurably(foreign.id, foreign)
  writeFileSync(join(foreign.home, MARK), 'an agent nobody knows')
  // A row this desk cannot use is a row all the same.
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { accounts: { id: string; home: string }[] }
  saved.accounts.find(row => row.id === moved.id)!.home = '/elsewhere/accounts/' + moved.id
  writeFileSync(file, JSON.stringify(saved))

  const next = open()
  next.finishRemovals()
  for (const slot of [kept, live, moved, foreign]) assert.equal(readFileSync(join(slot.home, 'auth.json'), 'utf8'), '{}')
  assert.equal(existsSync(join(live.home, MARK)), false, 'its removal never happened')
  // And with a list that cannot be read nobody knows which are accounts.
  writeFileSync(join(kept.home, MARK), FAKE_RUNTIME_ID)
  chmodSync(file, 0o000)
  try { assert.throws(() => open().finishRemovals(), /could not read/) } finally { chmodSync(file, 0o600) }
  assert.equal(existsSync(join(accounts, String(kept.id), 'auth.json')), true)
})

/* The look at each start. */

const looking = () => {
  const desk = rig()
  mkdirSync(desk.accounts)
  const said: string[] = [], asked: (readonly string[])[] = []
  const path = join(desk.primary, RECORD.database)
  const look = (stopped = () => false) => repairConversationLinks({
    agent: FAKE_RUNTIME_ID, links: desk.links, stateDir: desk.root, stopped,
    log: { info: message => said.push(`info ${message}`), warn: message => said.push(`warn ${message}`) },
    restore: names => { asked.push(names); return desk.open().restoreConversations(FAKE_RUNTIME_ID, names) },
  })
  return { ...desk, said, asked, path, look, folder: join(desk.accounts, id('aaaaaa')),
    paths: [join(desk.accounts, id('aaaaaa'), 'sessions', 'a.jsonl')] }
}

test('a look that found nothing changed since the last one is not made', async () => {
  const { path, paths, look, folder, asked, said } = looking()
  const db = record(path, paths)
  await look()
  assert.equal(existsSync(join(folder, 'sessions')), true)
  assert.equal(said.length, 1)
  await look()
  assert.equal(asked.length, 1, 'the database is as it was')
  db.exec("INSERT INTO threads VALUES ('later', '/x', 't')")
  await look()
  assert.equal(asked.length, 2, 'only its log changed, and that counts')
  db.close()
  await look()
  assert.equal(asked.length, 3)
  await look()
  assert.equal(asked.length, 3)
  assert.equal(said.length, 1, 'nothing to do says nothing')
})

test('a look that could not be made says so, and the next start makes it', async () => {
  const busy = looking()
  const db = record(busy.path, busy.paths)
  db.exec("INSERT INTO threads SELECT 'big' || value, '/x', hex(randomblob(4000)) FROM generate_series(1, 2000)".replace('generate_series(1, 2000)', '(WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 2000) SELECT value FROM n)'))
  let working = true
  const work = (): void => { if (working) { const now = new Date(); utimesSync(busy.path, now, now); setImmediate(work) } }
  work()
  await busy.look()
  working = false
  assert.equal(busy.asked.length, 0)
  assert.equal(busy.said.length, 1)
  assert.match(busy.said[0]!, /^warn .*kept changing.*next start/)
  await busy.look()
  assert.equal(existsSync(join(busy.folder, 'sessions')), true)
  db.close()

  const broken = looking()
  record(broken.path, broken.paths).close()
  const whole = readFileSync(broken.path)
  writeFileSync(broken.path, Buffer.concat([whole.subarray(0, 100), Buffer.alloc(whole.length - 100, 1)]))
  await broken.look()
  assert.match(broken.said[0]!, /^warn .*could not be read.*next start/)
  writeFileSync(broken.path, whole)
  await broken.look()
  assert.equal(existsSync(join(broken.folder, 'sessions')), true)

  // Links that could not be made: the look is not finished either.
  const nowhere = looking()
  record(nowhere.path, nowhere.paths).close()
  for (const entry of ['sessions', 'archived_sessions']) renameSync(join(nowhere.primary, entry), join(nowhere.root, entry))
  await nowhere.look()
  assert.match(nowhere.said[0]!, /^warn .*next start/)
  for (const entry of ['sessions', 'archived_sessions']) renameSync(join(nowhere.root, entry), join(nowhere.primary, entry))
  await nowhere.look()
  assert.equal(existsSync(join(nowhere.folder, 'sessions')), true)
})

test('a copy a quit left is taken away by its own name only, and a quit desk says nothing', async () => {
  const { root, path, paths, look, said, asked } = looking()
  const copy = join(root, 'account-links-copy')
  const left = (): void => { mkdirSync(copy); writeFileSync(join(copy, 'db'), 'conversations') }
  left()
  writeFileSync(join(root, 'account-links-copy-of-mine'), 'mine')
  await look()
  assert.equal(existsSync(copy), false, 'also when there is no database to look in')
  assert.equal(readFileSync(join(root, 'account-links-copy-of-mine'), 'utf8'), 'mine')
  record(path, paths).close()
  await look(() => true)
  assert.deepEqual([asked, said], [[], []])
  await look()
  left()
  await look()
  assert.equal(existsSync(copy), false, 'and when nothing has changed')
})

/* The real wiring, with the scripted agent and a home of its own. */
const REMOVE = `
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
const root = process.env.HD_STATE
const codexHome = join(root, 'codex')
mkdirSync(join(codexHome, 'sessions'), { recursive: true })
writeFileSync(join(codexHome, 'sessions', 'one.jsonl'), 'one\\n')
const gone = join(root, 'accounts', 'codex-abc123')
const db = new DatabaseSync(join(codexHome, 'state_5.sqlite'))
db.exec('PRAGMA journal_mode = WAL; CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)')
db.prepare('INSERT INTO threads VALUES (?, ?)').run('one', join(gone, 'sessions', 'one.jsonl'))
db.close()
const { AccountSlots } = await import(process.env.HD_ACCOUNTS)
const extra = new AccountSlots(join(root, 'accounts.json')).add('codex', codexHome, root)
writeFileSync(join(extra.home, 'auth.json'), '{"OPENAI_API_KEY":"fixture"}')
const { createDefaultHost } = await import(process.env.HD_BOOTSTRAP)
const { host, extensions, pathReady } = createDefaultHost({
  stateDir: root, codexHome, codexBinaryPath: process.env.HD_NATIVE_FIXTURE, console: false, logLevel: 'error',
})
try {
  await pathReady
  await host.start()
  await host.call('runtime/account/remove', { runtime: extra.id })
  assert.equal(readFileSync(join(extra.home, 'sessions', 'one.jsonl'), 'utf8'), 'one\\n', 'a removed account keeps the way to its conversations')
  assert.deepEqual(readdirSync(extra.home).sort(), ['archived_sessions', 'sessions'])
  const until = Date.now() + 10_000
  while (!existsSync(join(gone, 'archived_sessions')) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(readFileSync(join(gone, 'sessions', 'one.jsonl'), 'utf8'), 'one\\n', 'the folder an older version removed is back')
  assert.deepEqual(readdirSync(gone).sort(), ['archived_sessions', 'sessions'])
  const ids = host.syncPayload().params.runtimes.map(info => info.id)
  assert.equal(ids.includes(extra.id) || ids.includes('codex-abc123'), false, 'neither is an account')
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'accounts.json'), 'utf8')).accounts, [])
} finally {
  await host.dispose()
  await extensions.dispose()
}
`

test('the desk keeps and restores the way to conversations of removed accounts', { timeout: 30_000 }, async () => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tempDir('hd-links-home-'),
    HARNESSDESK_NO_UPDATE_CHECK: '1',
    HD_STATE: tempDir('hd-links-desk-'),
    HD_BOOTSTRAP: new URL('../src/bootstrap.js', import.meta.url).href,
    HD_ACCOUNTS: new URL('../src/accounts.js', import.meta.url).href,
    HD_NATIVE_FIXTURE: new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url).pathname,
  }
  delete env['SHELL']
  delete env['CODEX_HOME']
  const child = spawn(process.execPath, ['--input-type=module', '-e', REMOVE], { env, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const code = await new Promise<number | null>(resolve => {
    const deadline = setTimeout(() => child.kill('SIGKILL'), 25_000)
    child.once('exit', value => { clearTimeout(deadline); resolve(value) })
  })
  assert.equal(code, 0, stderr)
})

test('a home that is itself a link is let go, and its conversations stay reachable', () => {
  const { primary, root, accounts, open } = rig()
  const slots = open()
  const slot = slots.add(FAKE_RUNTIME_ID, primary, root)
  const real = join(accounts, 'moved')
  renameSync(slot.home, real)
  symlinkSync(real, slot.home)
  slots.remove(slot.id)
  assert.equal(lstatSync(slot.home).isSymbolicLink(), false)
  assert.equal(readFileSync(join(slot.home, 'sessions', '2026', 'one.jsonl'), 'utf8'), 'one\n')
  assert.equal(existsSync(join(real, 'config.toml')), true, 'what it pointed at is not touched')
})

/* Killed the moment the row has left the list, then started again. */
const KILLED = `
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
const root = process.env.HD_STATE, codexHome = join(root, 'codex'), again = process.env.HD_AGAIN === '1'
const { AccountSlots } = await import(process.env.HD_ACCOUNTS)
let extra
if (!again) {
  fs.mkdirSync(join(codexHome, 'sessions'), { recursive: true })
  extra = new AccountSlots(join(root, 'accounts.json')).add('codex', codexHome, root)
  fs.writeFileSync(join(extra.home, 'auth.json'), process.env.HD_AUTH)
}
const { createDefaultHost } = await import(process.env.HD_BOOTSTRAP)
const { host, extensions, pathReady } = createDefaultHost({
  stateDir: root, codexHome, codexBinaryPath: process.env.HD_NATIVE_FIXTURE, console: false, logLevel: 'error',
})
await pathReady
if (!again) {
  await host.start()
  const rename = fs.renameSync
  fs.renameSync = (...args) => {
    rename(...args)
    if (String(args[1]) === join(root, 'accounts.json')) process.kill(process.pid, 'SIGKILL')
  }
  syncBuiltinESMExports()
  await host.call('runtime/account/remove', { runtime: extra.id })
}
await host.dispose()
await extensions.dispose()
`

for (const { name, auth, left } of [
  { name: 'a desk killed in a removal clears the folder at its next start', auth: '{"OPENAI_API_KEY":"fixture"}', left: ['archived_sessions', 'sessions'] },
  { name: 'a desk killed while forgetting an account of unknown owner leaves its folder as before', auth: '{}', left: ['archived_sessions', 'auth.json', 'mcp-oauth-locks', 'sessions', 'thread-writer-locks'] },
]) test(name, { timeout: 40_000 }, async () => {
  const state = tempDir('hd-links-killed-')
  const run = async (again: string): Promise<NodeJS.Signals | number | null> => {
    const env: NodeJS.ProcessEnv = {
      ...process.env, HOME: tempDir('hd-links-home-'), HARNESSDESK_NO_UPDATE_CHECK: '1', HD_STATE: state, HD_AGAIN: again, HD_AUTH: auth,
      HD_BOOTSTRAP: new URL('../src/bootstrap.js', import.meta.url).href,
      HD_ACCOUNTS: new URL('../src/accounts.js', import.meta.url).href,
      HD_NATIVE_FIXTURE: new URL('../../../adapter-codex/test/fixtures/fake-codex.mjs', import.meta.url).pathname,
    }
    delete env['SHELL']
    delete env['CODEX_HOME']
    const child = spawn(process.execPath, ['--input-type=module', '-e', KILLED], { env, stdio: 'ignore' })
    const deadline = setTimeout(() => child.kill('SIGTERM'), 18_000)
    return new Promise(resolve => child.once('exit', (code, signal) => { clearTimeout(deadline); resolve(signal ?? code) }))
  }
  assert.equal(await run('0'), 'SIGKILL')
  assert.deepEqual(JSON.parse(readFileSync(join(state, 'accounts.json'), 'utf8')).accounts, [])
  const [folder] = readdirSync(join(state, 'accounts'))
  const home = join(state, 'accounts', folder!)
  assert.equal(existsSync(join(home, 'auth.json')), true, 'the kill came before the clearing')
  assert.equal(await run('1'), 0)
  assert.deepEqual(readdirSync(home).sort(), left)
})

import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'
import { wrapContext } from '@harnessdesk/protocol'
import { openSessionDatabase } from '../src/session-database.js'

interface Opened {
  version: number
  marker: string
  worktreeColumns: string[]
}

const observeWalAttempt = (t: TestContext, buffer: SharedArrayBuffer): void => {
  const signal = new Int32Array(buffer)
  const exec = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
    if (sql === 'PRAGMA journal_mode = WAL') {
      // Start the peer's hold from the actual WAL attempt, not from a ready
      // message that the main thread may receive much later under load.
      Atomics.store(signal, 0, 1)
      Atomics.notify(signal, 0)
      assert.equal(Atomics.load(signal, 1), 0, 'the real reader still holds its transaction')
    }
    return exec.call(this, sql)
  })
}

const fixture = async (t: TestContext) => {
  const home = await mkdtemp(join(tmpdir(), 'hd-session-open-'))
  const file = join(home, 'sessions.sqlite')
  const seed = new DatabaseSync(file)
  seed.exec("CREATE TABLE fixture_marker(value TEXT); INSERT INTO fixture_marker VALUES('preserved')")
  seed.close()
  const exits: Promise<number>[] = []
  t.after(async () => {
    try {
      const codes = await Promise.all(exits)
      assert.deepEqual(codes, codes.map(() => 0), 'owned peers finish before scratch removal')
    } finally { await rm(home, { recursive: true, force: true }) }
  })
  const peer = (mode: 'reader' | 'initialize' | 'future-version', signal: SharedArrayBuffer, holdMs = 0) => {
    const worker = new Worker(new URL('./fixtures/session-database-peer.mjs', import.meta.url), {
      workerData: { file, mode, signal, holdMs, module: new URL('../src/session-database.js', import.meta.url).href },
    })
    exits.push(new Promise(resolve => { worker.once('exit', resolve) }))
    return new Promise<'locked' | Opened>((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', code => { if (code !== 0) reject(new Error(`Database peer exited with ${code}`)) })
    })
  }
  return { file, peer }
}

/** The v3 tables that the search indexes need when opening a partial migration fixture. */
const seedTranscriptTables = (db: DatabaseSync): void => db.exec(`
  CREATE TABLE sessions(runtime TEXT,id TEXT,origin TEXT,removed_at REAL,saved_at REAL);
  CREATE TABLE turns(runtime TEXT,id TEXT,seq INTEGER);
  CREATE TABLE items(runtime TEXT,id TEXT,turn_id TEXT,position INTEGER,seq INTEGER);`)

test('opening WAL mode waits for a short independent read lock', { timeout: 15_000 }, async t => {
  const { file, peer } = await fixture(t)
  const signal = new SharedArrayBuffer(8)
  assert.equal(await peer('reader', signal, 150), 'locked')
  observeWalAttempt(t, signal)
  const db = openSessionDatabase(file)
  try {
    assert.equal(Atomics.load(new Int32Array(signal), 1), 1, 'the peer finished its bounded hold')
    assert.equal(db.prepare('PRAGMA journal_mode').get()?.['journal_mode'], 'wal')
    assert.equal(db.prepare('PRAGMA user_version').get()?.['user_version'], 18)
    assert.equal(db.prepare('SELECT value FROM fixture_marker').get()?.['value'], 'preserved')
  } finally { db.close() }
})

test('concurrent initializers apply each migration only once after acquiring its write lock', { timeout: 15_000 }, async t => {
  const { file, peer } = await fixture(t)
  const seed = new DatabaseSync(file)
  seed.exec('PRAGMA journal_mode = WAL')
  seed.close()
  const signal = new SharedArrayBuffer(4)
  const opened = await Promise.all([peer('initialize', signal), peer('initialize', signal)])
  assert.equal(Atomics.load(new Int32Array(signal), 0), 2)
  for (const result of opened) {
    assert.notEqual(result, 'locked')
    const value = result as Opened
    assert.equal(value.version, 18)
    assert.equal(value.marker, 'preserved')
    assert.ok(value.worktreeColumns.includes('title'))
    assert.ok(value.worktreeColumns.includes('updated_at'))
  }
})

test('a desk the release before left gets the search indexes, and that release can still open it', async t => {
  const { file } = await fixture(t)
  openSessionDatabase(file).close()
  const earlier = new DatabaseSync(file)
  earlier.exec('DROP INDEX sessions_search_order; DROP INDEX turns_search_order; DROP INDEX items_search_order')
  assert.equal(earlier.prepare('PRAGMA user_version').get()?.['user_version'], 18)
  earlier.close()
  const db = openSessionDatabase(file)
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name LIKE '%_search_order'").get()?.['n'], 3)
    assert.equal(db.prepare('PRAGMA user_version').get()?.['user_version'], 18, 'a higher number would lock that release out')
  } finally { db.close() }
})

test('a newer schema committed while migration waits is rejected without modification', { timeout: 15_000 }, async t => {
  const { file, peer } = await fixture(t)
  const seed = new DatabaseSync(file)
  seed.exec('PRAGMA journal_mode = WAL')
  seed.close()
  const buffer = new SharedArrayBuffer(8)
  const signal = new Int32Array(buffer)
  assert.equal(await peer('future-version', buffer), 'locked')
  const exec = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
    if (sql === 'BEGIN IMMEDIATE') {
      Atomics.store(signal, 0, 1)
      Atomics.notify(signal, 0)
    }
    return exec.call(this, sql)
  })
  assert.throws(() => { openSessionDatabase(file).close() }, { code: 'SESSION_INDEX_TOO_NEW', message: /newer schema/ })
  const after = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(after.prepare('PRAGMA user_version').get()?.['user_version'], 20)
    assert.equal(after.prepare('SELECT value FROM fixture_marker').get()?.['value'], 'preserved')
    assert.equal(after.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'sessions'").get()?.['n'], 0)
  } finally { after.close() }
})

test('a lock that outlasts the busy budget still raises the real SQLite error', { timeout: 15_000 }, async t => {
  const { file, peer } = await fixture(t)
  const signal = new SharedArrayBuffer(8)
  assert.equal(await peer('reader', signal, 6000), 'locked')
  observeWalAttempt(t, signal)
  assert.throws(() => openSessionDatabase(file), (error: unknown) => (error as { errcode?: number }).errcode === 5)
})

test('database opening still rejects corrupted files and a newer schema', async t => {
  const { file } = await fixture(t)
  const newer = new DatabaseSync(file)
  newer.exec('PRAGMA user_version = 20')
  newer.close()
  assert.throws(() => openSessionDatabase(file), { code: 'SESSION_INDEX_TOO_NEW', message: /newer schema/ })
  await writeFile(file, 'not a SQLite database')
  assert.throws(() => openSessionDatabase(file), /not a database/)
})

test('v12 keeps pending context and leaves cleared history without a guessed receipt', async t => {
  const { file } = await fixture(t)
  const old = new DatabaseSync(file)
  seedTranscriptTables(old)
  old.exec(`CREATE TABLE conversation_switches(attempt_id TEXT PRIMARY KEY,runtime TEXT,id TEXT,target TEXT,allocated_id TEXT);
    CREATE TABLE conversation_segments(runtime TEXT,id TEXT,packet TEXT,sending INTEGER);
    CREATE TABLE conversation_restrictions(runtime TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(runtime,id));
    PRAGMA user_version=12`)
  const insert = old.prepare("INSERT INTO conversation_segments VALUES('agent',?,?,?)")
  insert.run('ready', wrapContext('handoff', '🚀'), 0)
  insert.run('uncertain', wrapContext('handoff', 'hello'), 1)
  insert.run('cleared', null, 0)
  old.close()
  const db = openSessionDatabase(file)
  try {
    assert.deepEqual(db.prepare('SELECT handoff_state,characters,recent_turns FROM conversation_segments ORDER BY id').all()
      .map(row => [row.handoff_state, row.characters, row.recent_turns]), [
      [null, null, null], ['ready', 1, null], ['unconfirmed', 5, null],
    ])
  } finally { db.close() }
})

test('v15 carries each restriction saved before it over as one a caller asked folders for, since none says why it was written', async t => {
  const { file } = await fixture(t)
  const old = new DatabaseSync(file)
  seedTranscriptTables(old)
  old.exec(`CREATE TABLE conversation_restrictions (runtime TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(runtime,id));
    INSERT INTO conversation_restrictions VALUES('agent','on-a-route'),('agent','named-folders'),('other','on-a-route');
    PRAGMA user_version=14`)
  old.close()
  const db = openSessionDatabase(file)
  try {
    // A conversation is held to the folders it holds, fewer and never more, until a caller names them again.
    assert.deepEqual(db.prepare('SELECT runtime,id FROM conversation_asked_folders ORDER BY runtime,id').all().map(row => [row.runtime, row.id]), [
      ['agent', 'named-folders'], ['agent', 'on-a-route'], ['other', 'on-a-route'],
    ])
    // What was saved is as it was.
    assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_restrictions').get()?.n, 3)
  } finally { db.close() }
})

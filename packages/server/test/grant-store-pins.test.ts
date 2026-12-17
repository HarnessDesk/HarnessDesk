import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { NO_LIMITS, UNREADABLE_GRANT, runtimeId, sessionId, type CapabilityGrant } from '@harnessdesk/protocol'

import { ConversationSegments } from '../src/conversation-segments.js'
import { EvidencePlane } from '../src/evidence/plane.js'
import { SeatBook } from '../src/evidence/seats.js'
import { EvidenceStore } from '../src/evidence/store.js'
import { canonical } from '../src/evidence/revision.js'
import { openSessionDatabase } from '../src/session-database.js'
import { makeRepo } from './fixtures/evidence-desk.js'
import { tempDir } from './scratch.js'

const address = (runtime: string, id: string) => ({ runtime: runtimeId(runtime), sessionId: sessionId(id) })
const narrowed: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w'] }

test('a second write replaces the whole row: the grant itself, its source and its time', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  const wider: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w', '/x'] }
  const tighter: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: ['/w'] }
  store.setGrant(address('fake', 's1'), wider, 'person', 1)
  store.setGrant(address('fake', 's1'), tighter, 'carried', 2)
  assert.deepEqual(store.grant(address('fake', 's1')), { grant: tighter, source: 'carried', setAt: 2 })
  store.setGrant(address('fake', 's1'), wider, 'person', 3)
  assert.deepEqual(store.grant(address('fake', 's1')), { grant: wider, source: 'person', setAt: 3 })
})

test('a grant belongs to one conversation: clearing it, or reading it, never touches another, on this runtime or another', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  for (const [runtime, id] of [['fake', 's1'], ['fake', 's2'], ['other', 's1']] as const) store.setGrant(address(runtime, id), narrowed, 'person', 1)
  assert.equal(store.clearGrant(address('fake', 's1')), true)
  assert.equal(store.grant(address('fake', 's1')), null)
  assert.notEqual(store.grant(address('fake', 's2')), null, 'another conversation of the runtime keeps its grant')
  assert.notEqual(store.grant(address('other', 's1')), null, 'the same id on another runtime is another conversation')
  assert.deepEqual(store.grantedIn(runtimeId('fake')), [address('fake', 's2')])
  assert.equal(store.grant(address('third', 's2')), null, 'a grant is read by runtime and id together')
  assert.equal(store.clearGrant(address('third', 's2')), false)
  assert.notEqual(store.grant(address('fake', 's2')), null)
})

test('a helper has one parent edge, found by runtime and id together; the first note stands and a later one never replaces it', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  store.noteParent(address('fake', 'child'), address('fake', 'narrow-parent'))
  store.noteParent(address('fake', 'child'), address('fake', 'wide-parent'))
  assert.deepEqual(store.parentOf(runtimeId('fake'), sessionId('child')), address('fake', 'narrow-parent'), 'a helper is never moved under another parent')
  assert.equal(store.parentOf(runtimeId('other'), sessionId('child')), null, 'the same id on another runtime has no edge')
  assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_parents').get()?.n, 1)
})

test('forgetting a conversation removes its grant and every edge it is on, as the helper and as the parent, and nothing of another conversation, on this runtime or another', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  for (const [runtime, id] of [['fake', 's1'], ['fake', 's2'], ['other', 's1']] as const) store.setGrant(address(runtime, id), narrowed, 'person', 1)
  store.noteParent(address('fake', 'under-s1'), address('fake', 's1'))
  store.noteParent(address('fake', 's1'), address('fake', 'top'))
  store.noteParent(address('fake', 'under-s2'), address('fake', 's2'))
  store.noteParent(address('other', 'under-s1'), address('other', 's1'))
  store.noteParent(address('other', 's1'), address('other', 'top'))
  store.forget(runtimeId('fake'), sessionId('s1'))
  assert.equal(store.grant(address('fake', 's1')), null, 'its grant')
  assert.equal(store.parentOf(runtimeId('fake'), sessionId('s1')), null, 'the edge it is on as a helper')
  assert.equal(store.parentOf(runtimeId('fake'), sessionId('under-s1')), null, 'the edge of a helper it was the parent of')
  assert.notEqual(store.grant(address('fake', 's2')), null, 'another conversation keeps its grant')
  assert.deepEqual(store.parentOf(runtimeId('fake'), sessionId('under-s2')), address('fake', 's2'), 'and the edge of its helper')
  assert.notEqual(store.grant(address('other', 's1')), null, 'the same id on another runtime is another conversation')
  assert.deepEqual(store.parentOf(runtimeId('other'), sessionId('under-s1')), address('other', 's1'))
  assert.deepEqual(store.parentOf(runtimeId('other'), sessionId('s1')), address('other', 'top'))
  assert.doesNotThrow(() => store.forget(runtimeId('fake'), sessionId('never-stored')), 'a conversation with nothing stored forgets nothing')
})

test('the helpers recorded under a conversation are the conversations with an edge to it, on any runtime, and of no other conversation', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  store.noteParent(address('fake', 'a'), address('fake', 's1'))
  store.noteParent(address('other', 'b'), address('fake', 's1'))
  store.noteParent(address('fake', 'c'), address('fake', 's2'))
  store.noteParent(address('fake', 'd'), address('other', 's1'))
  assert.deepEqual(store.helpersOf(runtimeId('fake'), sessionId('s1')), [address('fake', 'a'), address('other', 'b')])
  assert.deepEqual(store.helpersOf(runtimeId('fake'), sessionId('s2')), [address('fake', 'c')])
  assert.deepEqual(store.helpersOf(runtimeId('fake'), sessionId('a')), [], 'a helper with none of its own')
  assert.deepEqual(store.helpersOf(runtimeId('third'), sessionId('s1')), [], 'the same id on a runtime nothing is recorded under')
})

test('forgetting a conversation leaves the helpers it is handed the limits it held, in the same transaction, met with a row they already have: never a wider one', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  const folder: CapabilityGrant = { ...NO_LIMITS, write: ['/w/sub'] }
  const lower: CapabilityGrant = { ...NO_LIMITS, level: 'read', write: ['/w/sub'] }
  store.setGrant(address('fake', 'parent'), narrowed, 'person', 1)
  store.setGrant(address('fake', 'kept'), lower, 'person', 2)
  store.setGrant(address('fake', 'meets'), folder, 'person', 3)
  for (const child of ['bare', 'kept', 'meets']) store.noteParent(address('fake', child), address('fake', 'parent'))
  store.forget(runtimeId('fake'), sessionId('parent'), [
    { at: address('fake', 'bare'), grant: narrowed },
    { at: address('fake', 'kept'), grant: narrowed },
    { at: address('fake', 'meets'), grant: narrowed },
  ], 9)
  assert.deepEqual(store.grant(address('fake', 'bare')), { grant: narrowed, source: 'carried', setAt: 9 }, 'a helper with no row is given it')
  assert.deepEqual(store.grant(address('fake', 'meets')), { grant: { ...NO_LIMITS, level: 'edit', write: ['/w/sub'] }, source: 'carried', setAt: 9 }, 'a helper with a row has the meet of the two')
  assert.deepEqual(store.grant(address('fake', 'kept')), { grant: lower, source: 'person', setAt: 2 }, 'a row that what is carried does not narrow is left as it is: its source and its time too')
  assert.equal(store.grant(address('fake', 'parent')), null, 'the conversation itself is forgotten')
  for (const child of ['bare', 'kept', 'meets']) assert.equal(store.parentOf(runtimeId('fake'), sessionId(child)), null, `${child}: and no edge is left to it`)
})

test('forgetting a conversation that is handed a limit it cannot write forgets nothing and carries nothing: every row and every edge stays as it was', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const store = new ConversationSegments(db, () => {})
  store.setGrant(address('fake', 'parent'), narrowed, 'person', 1)
  store.noteParent(address('fake', 'good'), address('fake', 'parent'))
  store.noteParent(address('fake', 'bad'), address('fake', 'parent'))
  const unwritable = { ...narrowed, toJSON() { throw new Error('cannot be written') } } as CapabilityGrant
  assert.throws(() => store.forget(runtimeId('fake'), sessionId('parent'), [{ at: address('fake', 'good'), grant: narrowed }, { at: address('fake', 'bad'), grant: unwritable }]), /cannot be written/)
  assert.deepEqual(store.grant(address('fake', 'parent'))?.grant, narrowed, 'its own grant is still there')
  assert.equal(store.grant(address('fake', 'good')), null, 'the helper written first is not left a row')
  assert.deepEqual(store.helpersOf(runtimeId('fake'), sessionId('parent')), [address('fake', 'bad'), address('fake', 'good')], 'and both edges stay')
})

test('an index at schema 15 gains the two tables on opening and keeps what it held', () => {
  const file = join(tempDir('grant-upgrade-'), 'sessions.sqlite')
  const old = openSessionDatabase(file)
  old.exec("INSERT INTO conversation_restrictions(runtime,id) VALUES('fake','kept'); DROP TABLE conversation_grants; DROP TABLE conversation_parents; DROP TABLE session_tests; DROP TABLE brief_runs; PRAGMA user_version = 15")
  old.close()
  const db = openSessionDatabase(file)
  try {
    assert.equal(Number(db.prepare('PRAGMA user_version').get()?.user_version), 18)
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('conversation_grants','conversation_parents') ORDER BY name").all()
      .map((row) => row.name), ['conversation_grants', 'conversation_parents'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM conversation_grants').get()?.n, 0, 'no row is no limit: the upgrade invents none')
    assert.equal(db.prepare("SELECT count(*) AS n FROM conversation_restrictions WHERE id='kept'").get()?.n, 1)
  } finally { db.close() }
})

test('the tables refuse what a grant row and a parent edge cannot be: another source, or a second row for one conversation', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  const grantRow = (source: string) => db.prepare('INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES(?,?,?,?,?)').run('fake', 's1', '{}', source, 0)
  assert.throws(() => grantRow('seat'), /CHECK constraint failed/)
  assert.throws(() => grantRow('parent'), /CHECK constraint failed/)
  grantRow('person')
  assert.throws(() => grantRow('carried'), /UNIQUE constraint failed/)
  const edge = db.prepare('INSERT INTO conversation_parents(runtime,id,parent_runtime,parent_id) VALUES(?,?,?,?)')
  edge.run('fake', 'child', 'fake', 'p1')
  assert.throws(() => edge.run('fake', 'child', 'fake', 'p2'), /UNIQUE constraint failed/)
})

const opening = (id: string, over: Record<string, unknown> = {}) => ({
  type: 'seat' as const,
  record: {
    id,
    agent: { id: 'scout', name: 'Scout', origin: 'user' as const },
    briefDigest: 'digest',
    seat: { runtime: 'fake' },
    seatLabel: 'Fake Runtime',
    passedOver: [],
    standing: { kind: 'ceiling' as const, level: 'edit' as const },
    ceiling: { level: 'edit' as const, hold: 'asked' as const },
    checkout: { cwd: '/work/repo', project: '/work/repo', branch: 'main', head: null },
    session: { runtime: 'fake', sessionId: id },
    board: null,
    role: null,
    openedAt: 1,
    ...over,
  },
})

const plainPlane = (dir: string) => new EvidencePlane(
  { dir, seenFile: join(dir, 'seen.json') },
  { board: () => null, cwdOf: () => null, push: () => {}, log: () => {} },
)

test('a Seat’s grant is read back from the ledger and carried into SeatedAs; a Seat from before grants has no key', async () => {
  const plane = plainPlane(tempDir('hd-grant-seat-'))
  const project = '/work/repo'
  await plane.store.append(project, 'seats', [opening('narrowed', { grant: narrowed }), opening('plain')])
  await plane.load()
  assert.deepEqual(plane.seats.latestKeptOf('fake', 'narrowed')?.grant, narrowed)
  assert.deepEqual(plane.seatedAs('fake', 'narrowed')?.grant, narrowed)
  assert.equal('grant' in (plane.seatedAs('fake', 'plain') ?? {}), false, 'no grant is no key, not an undefined one')
  assert.equal('grant' in (plane.seats.latestKeptOf('fake', 'plain') ?? {}), false)
})

test('a Seat opened with a grant writes it on its opening line, and a later desk reads it back', async () => {
  const repo = await makeRepo()
  const dir = tempDir('hd-grant-seat-book-')
  const book = new SeatBook(new EvidenceStore(dir), () => 100)
  const record = await book.opened({
    agent: { id: 'scout', name: 'Scout', origin: 'user' }, briefDigest: 'digest-1', seat: { runtime: 'fake' }, seatLabel: 'Fake Runtime',
    passedOver: [], standing: { kind: 'ceiling', level: 'edit' }, ceiling: { level: 'edit', hold: 'asked' }, grant: narrowed,
    cwd: repo.dir, session: { runtime: 'fake', sessionId: 's1' }, board: null, role: null,
  })
  assert.deepEqual(record.grant, narrowed)
  const project = await canonical(repo.dir)
  const line = JSON.parse((await readFile(join(new EvidenceStore(dir).folderOf(project), 'seats.ndjson'), 'utf8')).trim().split('\n')[0] ?? '{}')
  assert.deepEqual(line.record.grant, narrowed)
  const later = new SeatBook(new EvidenceStore(dir))
  await later.load()
  assert.deepEqual(later.latestOf('fake', 's1')?.grant, narrowed)
})

test('a Seat whose stored grant cannot be read is seated under the narrowest grant, never under none', async () => {
  const plane = plainPlane(tempDir('hd-grant-seat-damaged-'))
  // What a damaged or hand-edited ledger line can hold where a grant belongs.
  const damaged: ReadonlyArray<readonly [string, unknown]> = [
    ['another-version', { v: 9 }],
    ['a-string', 'junk'],
    ['null', null],
    ['write-is-not-a-list', { v: 1, level: 'edit', write: { some: 1 }, read: 'any', delegate: 'any', approvers: ['person'] }],
  ]
  await plane.store.append('/work/repo', 'seats', damaged.map(([id, grant]) => opening(id, { grant })))
  await plane.load()
  assert.deepEqual(
    Object.fromEntries(damaged.map(([id]) => [id, plane.seatedAs('fake', id)?.grant])),
    Object.fromEntries(damaged.map(([id]) => [id, UNREADABLE_GRANT])),
    'a grant that cannot be read is seated as the narrowest grant: not as none, and not as it was written',
  )
})

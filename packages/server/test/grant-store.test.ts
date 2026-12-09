import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

import { NO_LIMITS, UNREADABLE_GRANT, runtimeId, sessionId, type CapabilityGrant } from '@harnessdesk/protocol'

import { ConversationSegments } from '../src/conversation-segments.js'
import { openSessionDatabase } from '../src/session-database.js'
import { tempDir } from './scratch.js'

const at = { runtime: runtimeId('fake'), sessionId: sessionId('s1') }
const child = { runtime: runtimeId('fake'), sessionId: sessionId('child') }
const narrowed: CapabilityGrant = { ...NO_LIMITS, level: 'edit', write: ['/w'] }

test('a stored grant and a parent edge survive reopening the index; no row is no grant', (t) => {
  const file = join(tempDir('grant-store-'), 'sessions.sqlite')
  let db = openSessionDatabase(file)
  t.after(() => { if (db.isOpen) db.close() })
  let store = new ConversationSegments(db, () => {})
  assert.equal(store.grant(at), null)
  assert.equal(store.parentOf(child.runtime, child.sessionId), null)
  store.setGrant(at, narrowed, 'person', 1)
  store.noteParent(child, at)
  db.close()
  db = openSessionDatabase(file)
  store = new ConversationSegments(db, () => {})
  assert.deepEqual(store.grant(at), { grant: narrowed, source: 'person', setAt: 1 })
  assert.deepEqual(store.parentOf(child.runtime, child.sessionId), at)
  assert.deepEqual(store.grantedIn(runtimeId('fake')), [at])
  assert.deepEqual(store.grantedIn(runtimeId('other')), [])
  store.setGrant(at, narrowed, 'carried', 2)
  assert.equal(store.grant(at)?.source, 'carried', 'a second write replaces the first')
  assert.equal(store.clearGrant(at), true)
  assert.equal(store.grant(at), null)
  assert.equal(store.clearGrant(at), false)
})

test('a row that no longer parses reads as the narrowest grant, never as none', (t) => {
  const db = openSessionDatabase(':memory:')
  t.after(() => db.close())
  db.prepare("INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES('fake','s1','{\"v\":9}','person',0)").run()
  db.prepare("INSERT INTO conversation_grants(runtime,id,body,source,set_at) VALUES('fake','s2','not json','person',0)").run()
  const store = new ConversationSegments(db, () => {})
  assert.deepEqual(store.grant(at)?.grant, UNREADABLE_GRANT)
  assert.deepEqual(store.grant({ runtime: runtimeId('fake'), sessionId: sessionId('s2') })?.grant, UNREADABLE_GRANT)
})

test('the index is schema 16, and an index from a newer schema is refused', () => {
  const file = join(tempDir('grant-schema-'), 'sessions.sqlite')
  const db = openSessionDatabase(file)
  assert.equal(Number(db.prepare('PRAGMA user_version').get()?.user_version), 16)
  db.close()
  const raw = new DatabaseSync(file)
  raw.exec('PRAGMA user_version = 17')
  raw.close()
  assert.throws(() => openSessionDatabase(file), /newer schema/)
})

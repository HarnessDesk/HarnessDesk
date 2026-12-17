import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CEILING_LEVELS, CONSULT_GRANT, NO_LIMITS, UNREADABLE_GRANT,
  allowsDelegate, allowsLevel, allowsWrite, grantOfCeiling, isNarrowed, meet, parseClientMessage, parseGrant, within,
  type CapabilityGrant,
} from '../src/index.js'

const grant = (over: Partial<CapabilityGrant>): CapabilityGrant => ({ ...NO_LIMITS, ...over })
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

const SAMPLES: readonly CapabilityGrant[] = [
  NO_LIMITS,
  grantOfCeiling('read'), grantOfCeiling('edit'), grantOfCeiling('merge'),
  grant({ write: ['/w'] }), grant({ write: ['/w/src', '/x'] }), grant({ write: [] }),
  grant({ read: 'write', write: ['/w'] }),
  grant({ delegate: ['reviewer'] }), grant({ delegate: [] }),
  CONSULT_GRANT, UNREADABLE_GRANT,
]
const PATHS = ['/w', '/w/src/a.ts', '/x/b', '/y', '/w2/c']
const AGENTS = ['reviewer', 'lander']

test('no grant, and a grant of all "any", narrow nothing; any narrowed dimension narrows', () => {
  assert.equal(isNarrowed(null), false)
  assert.equal(isNarrowed(NO_LIMITS), false)
  assert.equal(isNarrowed(grantOfCeiling('edit')), true)
  assert.equal(isNarrowed(grant({ write: ['/w'] })), true)
  assert.equal(isNarrowed(grant({ read: 'write' })), true)
  assert.equal(isNarrowed(grant({ delegate: [] })), true)
  assert.equal(allowsWrite(null, '/anywhere'), true)
  assert.equal(allowsLevel(null, 'merge'), true)
  assert.equal(allowsDelegate(null, 'reviewer'), true)
})

test('within is containment by whole path segments, never by string prefix', () => {
  assert.equal(within('/w', '/w'), true)
  assert.equal(within('/w/', '/w'), true)
  assert.equal(within('/w/src/a.ts', '/w'), true)
  assert.equal(within('/w2/a.ts', '/w'), false)
  assert.equal(within('/anything', '/'), true)
  assert.equal(within('relative/a.ts', '/w'), false)
  assert.equal(within('/w', 'relative'), false)
})

test('meet never widens: whatever the meet allows, both sides allow, and it is the same either way round', () => {
  for (const a of SAMPLES) for (const b of SAMPLES) {
    const m = meet(a, b)
    assert.deepEqual(meet(b, a), m, 'commutative')
    for (const path of PATHS) {
      if (allowsWrite(m, path)) assert.ok(allowsWrite(a, path) && allowsWrite(b, path), `write ${path}`)
    }
    for (const level of CEILING_LEVELS) {
      if (allowsLevel(m, level)) assert.ok(allowsLevel(a, level) && allowsLevel(b, level), `level ${level}`)
    }
    for (const agent of AGENTS) {
      if (allowsDelegate(m, agent)) assert.ok(allowsDelegate(a, agent) && allowsDelegate(b, agent), `delegate ${agent}`)
    }
    if (a.read === 'write' || b.read === 'write') assert.equal(m.read, 'write')
  }
  for (const a of SAMPLES) assert.deepEqual(meet(a, NO_LIMITS), a, 'no limits is the identity')
})

test('meet keeps the deeper folder and drops folders the other side does not allow', () => {
  assert.deepEqual(meet(grant({ write: ['/w'] }), grant({ write: ['/w/src'] })).write, ['/w/src'])
  assert.deepEqual(meet(grant({ write: ['/w'] }), grant({ write: ['/x'] })).write, [])
  assert.deepEqual(meet(grant({ delegate: ['reviewer', 'lander'] }), grant({ delegate: ['lander'] })).delegate, ['lander'])
  assert.equal(meet(grantOfCeiling('merge'), grantOfCeiling('edit')).level, 'edit')
})

test('a consult is read with no write list, so nothing has to read a write list back', () => {
  assert.equal(CONSULT_GRANT.level, 'read')
  assert.equal(CONSULT_GRANT.write, 'any')
  assert.equal(CONSULT_GRANT.read, 'any')
  assert.deepEqual(CONSULT_GRANT.delegate, [])
})

test('parseGrant takes only a well-formed version 1 grant, and gives it back in one canonical form', () => {
  const stored = grant({ level: 'edit', write: ['/x', '/w', '/w/src'], delegate: ['lander', 'reviewer', 'lander'] })
  assert.deepEqual(parseGrant(JSON.parse(JSON.stringify(stored))), grant({ level: 'edit', write: ['/w', '/x'], delegate: ['lander', 'reviewer'] }))
  assert.equal(parseGrant({ ...NO_LIMITS, v: 2 }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, level: 'admin' }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, write: ['relative'] }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, approvers: ['lead'] }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, extra: true }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, write: Array.from({ length: 65 }, (_, i) => `/f${i}`) }), null)
  assert.equal(parseGrant('not a grant'), null)
})

test('a client cannot open a conversation with a grant or the narrowed flag: the host sets both', () => {
  for (const method of ['session/create', 'session/resume', 'session/fork'] as const) {
    for (const key of ['grant', 'narrowed', 'grantWrite', 'testCheckout']) {
      assert.throws(() => request(method, { runtime: 'fake', sessionId: 's', options: { cwd: '/w', [key]: true } }), /host only/)
    }
    // An empty list is the host's way of saying no list narrows writes, which makes an agent forget the one it was given.
    assert.throws(() => request(method, { runtime: 'fake', sessionId: 's', options: { cwd: '/w', grantWrite: [] } }), /host only/, `${method}: an empty list`)
  }
})

test('allowsWrite, allowsLevel and allowsDelegate refuse what a narrowed grant does not list, and allow what it does', () => {
  const folders = grant({ write: ['/w', '/x/y'] })
  assert.equal(allowsWrite(folders, '/w'), true)
  assert.equal(allowsWrite(folders, '/w/src/a.ts'), true)
  assert.equal(allowsWrite(folders, '/x/y/z'), true)
  assert.equal(allowsWrite(folders, '/w2/c'), false)
  assert.equal(allowsWrite(folders, '/x'), false)
  assert.equal(allowsWrite(grant({ write: [] }), '/w'), false)
  assert.deepEqual(CEILING_LEVELS.filter((level) => allowsLevel(grantOfCeiling('edit'), level)), ['read', 'edit'])
  assert.deepEqual(CEILING_LEVELS.filter((level) => allowsLevel(NO_LIMITS, level)), [...CEILING_LEVELS])
  assert.equal(allowsDelegate(grant({ delegate: ['reviewer'] }), 'reviewer'), true)
  assert.equal(allowsDelegate(grant({ delegate: ['reviewer'] }), 'lander'), false)
  assert.equal(allowsDelegate(grant({ delegate: [] }), 'reviewer'), false)
})

test('within takes absolute paths on both sides: a relative candidate or an empty root is inside nothing', () => {
  assert.equal(within('relative', '/'), false)
  assert.equal(within('/w', ''), false)
})

test('a trailing slash on a root is the same folder', () => {
  assert.equal(within('/w/a', '/w/'), true)
})

test('parseGrant refuses a bad read word, an empty or oversized agent id, an oversized path, and null', () => {
  assert.equal(parseGrant({ ...NO_LIMITS, read: 'admin' }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, delegate: [''] }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, delegate: ['a'.repeat(201)] }), null)
  assert.equal(parseGrant({ ...NO_LIMITS, write: [`/${'a'.repeat(4096)}`] }), null)
  assert.equal(parseGrant(null), null)
})

test('UNREADABLE_GRANT is the narrowest grant there is', () => {
  assert.equal(UNREADABLE_GRANT.level, 'read')
  assert.deepEqual(UNREADABLE_GRANT.write, [])
  assert.equal(UNREADABLE_GRANT.read, 'write')
  assert.deepEqual(UNREADABLE_GRANT.delegate, [])
})

test('meet is the same either way round for lists of two, and hands back one canonical order', () => {
  const a = grant({ delegate: ['reviewer', 'lander'], write: ['/w', '/x'] })
  const b = grant({ delegate: ['lander', 'reviewer'], write: ['/x', '/w'] })
  assert.deepEqual(meet(a, b), meet(b, a))
  assert.deepEqual(meet(a, b).delegate, ['lander', 'reviewer'])
})

test('the shared no-limits grant and the lists a grant hands out are frozen, so no caller widens them in place', () => {
  assert.equal(Object.isFrozen(NO_LIMITS), true)
  assert.equal(Object.isFrozen(meet(grant({ write: ['/w'] }), NO_LIMITS).write), true)
})

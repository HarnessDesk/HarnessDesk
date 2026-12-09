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
    for (const key of ['grant', 'narrowed']) {
      assert.throws(() => request(method, { runtime: 'fake', sessionId: 's', options: { cwd: '/w', [key]: true } }), /host only/)
    }
  }
})

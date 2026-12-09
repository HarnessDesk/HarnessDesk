import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONSULT_GRANT, NO_LIMITS, UNREADABLE_GRANT, grantOfCeiling, type CapabilityGrant } from '@harnessdesk/protocol'

import { MAX_GRANT_DEPTH, openedGrant, resolveGrant, type At, type GrantPort } from '../src/grants/resolve.js'

const key = (at: At) => `${at.runtime}/${at.sessionId}`
const write = (...paths: string[]): CapabilityGrant => ({ ...NO_LIMITS, write: paths })
const port = (over: Partial<GrantPort> = {}): GrantPort => ({
  consult: () => false, seat: () => null, flowSeat: () => null, row: () => null, parent: () => null,
  registered: () => true, narrowsAny: () => false, grantedIn: () => false, ...over,
})
const chat: At = { runtime: 'fake', sessionId: 'chat' }
const helper: At = { runtime: 'fake', sessionId: 'helper' }

test('with nothing stored, every conversation resolves to none, registered or not', () => {
  assert.deepEqual(resolveGrant(port(), chat), { kind: 'none' })
  assert.deepEqual(resolveGrant(port({ registered: () => false }), helper), { kind: 'none' })
})

test('one precedence rule: consult, then Seat, then Flow seat, then the row', () => {
  const row = { grant: write('/w'), source: 'person' as const }
  const everything = port({ consult: () => true, seat: () => ({ grant: null, level: 'edit' }), flowSeat: () => 'publish', row: () => row })
  assert.deepEqual(resolveGrant(everything, chat), { kind: 'grant', grant: CONSULT_GRANT, source: 'consult', stored: false })
  assert.deepEqual(resolveGrant(port({ seat: () => ({ grant: null, level: 'edit' }), row: () => row }), chat),
    { kind: 'grant', grant: grantOfCeiling('edit'), source: 'seat', stored: false })
  const seatGrant: CapabilityGrant = { ...grantOfCeiling('edit'), write: ['/w'] }
  assert.deepEqual(resolveGrant(port({ seat: () => ({ grant: seatGrant, level: 'edit' }) }), chat),
    { kind: 'grant', grant: seatGrant, source: 'seat', stored: true })
  assert.deepEqual(resolveGrant(port({ flowSeat: () => 'publish', row: () => row }), chat),
    { kind: 'grant', grant: grantOfCeiling('publish'), source: 'seat', stored: false })
  assert.deepEqual(resolveGrant(port({ row: () => row }), chat), { kind: 'grant', grant: write('/w'), source: 'person', stored: true })
})

test('a helper is met with every conversation above it, and never gets more than its parent', () => {
  const rows = new Map<string, { grant: CapabilityGrant; source: 'person' | 'carried' }>([[key(chat), { grant: write('/w'), source: 'person' }]])
  const parents = new Map([[key(helper), chat]])
  const chain = port({ row: (at) => rows.get(key(at)) ?? null, parent: (at) => parents.get(key(at)) ?? null })
  assert.deepEqual(resolveGrant(chain, helper), { kind: 'grant', grant: write('/w'), source: 'parent', stored: true })
  rows.set(key(helper), { grant: write('/w', '/x'), source: 'carried' })
  assert.deepEqual(resolveGrant(chain, helper), { kind: 'grant', grant: write('/w'), source: 'carried', stored: true })
})

test('an unplaced conversation of a runtime that stores a grant anywhere is pending, never none, whether or not what holds the grant is live', () => {
  // `narrowsAny` is false throughout: the grant is stored by a conversation nothing holds live, which is the one a helper nobody
  // placed may be under, so only what is stored says there is something to find.
  const unplaced = port({ registered: () => false, grantedIn: (runtime) => runtime === 'fake' })
  assert.deepEqual(resolveGrant(unplaced, helper), { kind: 'pending' })
  assert.deepEqual(resolveGrant(unplaced, { runtime: 'other', sessionId: 'x' }), { kind: 'none' }, 'another runtime stores nothing')
  assert.deepEqual(resolveGrant(port({ registered: () => false }), helper), { kind: 'none' }, 'nothing is stored in the runtime')
  assert.deepEqual(resolveGrant(port({ grantedIn: () => true }), chat), { kind: 'none' }, 'a registered chat with nothing stored above it is none')
  // The conversation nobody placed may be a parent, not the one asked of: a helper whose recorded parent nothing holds.
  const ghost: At = { runtime: 'fake', sessionId: 'ghost' }
  const under = port({ registered: (at) => at.sessionId !== 'ghost', parent: (at) => (at.sessionId === 'helper' ? ghost : null), grantedIn: () => true })
  assert.deepEqual(resolveGrant(under, helper), { kind: 'pending' }, 'a helper whose parent nothing holds')
  assert.deepEqual(resolveGrant({ ...under, grantedIn: () => false }, helper), { kind: 'none' }, 'and none when nothing is stored in the runtime')
})

test('what a conversation was opened with is a consult, a Seat or a Flow seat, in that order, and never a stored row or what lies above it', () => {
  const row = { grant: write('/w'), source: 'person' as const }
  const seatGrant: CapabilityGrant = { ...grantOfCeiling('edit'), write: ['/w'] }
  const above = port({ parent: () => helper, row: () => row })
  assert.equal(openedGrant(above, chat), null, 'a stored row is not what it was opened with, and nothing above is read')
  assert.equal(openedGrant(port(), chat), null, 'a conversation that is none of the three')
  const all = port({ consult: () => true, seat: () => ({ grant: null, level: 'edit' }), flowSeat: () => 'publish', row: () => row })
  assert.deepEqual(openedGrant(all, chat), { grant: CONSULT_GRANT, source: 'consult', stored: false })
  assert.deepEqual(openedGrant(port({ seat: () => ({ grant: null, level: 'edit' }), flowSeat: () => 'publish', row: () => row }), chat), { grant: grantOfCeiling('edit'), source: 'seat', stored: false }, 'a Seat before a Flow seat')
  assert.deepEqual(openedGrant(port({ seat: () => ({ grant: seatGrant, level: 'merge' }) }), chat), { grant: seatGrant, source: 'seat', stored: true }, 'a Seat that carries a grant: the grant, not its ceiling')
  assert.deepEqual(openedGrant(port({ flowSeat: () => 'publish', row: () => row }), chat), { grant: grantOfCeiling('publish'), source: 'seat', stored: false })
})

test('a chain that loops or runs too deep is pending when anything narrowed is involved, and none otherwise', () => {
  const loop = (narrows: boolean) => port({ parent: (at) => (at.sessionId === 'a' ? { runtime: 'fake', sessionId: 'b' } : { runtime: 'fake', sessionId: 'a' }), narrowsAny: () => narrows })
  assert.deepEqual(resolveGrant(loop(true), { runtime: 'fake', sessionId: 'a' }), { kind: 'pending' })
  assert.deepEqual(resolveGrant(loop(false), { runtime: 'fake', sessionId: 'a' }), { kind: 'none' })
  const deep = port({
    parent: (at) => ({ runtime: 'fake', sessionId: `${at.sessionId}+` }),
    row: (at) => (at.sessionId === 'a' ? { grant: write('/w'), source: 'person' } : null),
  })
  assert.equal(MAX_GRANT_DEPTH, 8)
  assert.deepEqual(resolveGrant(deep, { runtime: 'fake', sessionId: 'a' }), { kind: 'pending' })
})

test('a chain that loops or runs too deep leaves a Seat, a Flow seat or a consult held to its own limit when nothing it met was stored, and is pending only when something stored was', () => {
  const a: At = { runtime: 'fake', sessionId: 'a' }
  const only = (id: string) => (at: At) => at.sessionId === id
  const loops = (over: Partial<GrantPort>) => port({ parent: (at) => ({ runtime: 'fake', sessionId: at.sessionId === 'a' ? 'b' : 'a' }), narrowsAny: () => true, ...over })
  const deep = (over: Partial<GrantPort>) => port({ parent: (at) => ({ runtime: 'fake', sessionId: `${at.sessionId}+` }), narrowsAny: () => true, ...over })
  const seat: Partial<GrantPort> = { seat: (at) => (at.sessionId === 'a' ? { grant: null, level: 'edit' } : null) }
  const asSeat = { kind: 'grant', grant: grantOfCeiling('edit'), source: 'seat', stored: false }
  assert.deepEqual(resolveGrant(loops(seat), a), asSeat, 'a Seat in a loop')
  assert.deepEqual(resolveGrant(deep(seat), a), asSeat, 'a Seat deeper than a grant is read')
  assert.deepEqual(resolveGrant(loops({ flowSeat: (at) => (at.sessionId === 'a' ? 'publish' : null) }), a), { kind: 'grant', grant: grantOfCeiling('publish'), source: 'seat', stored: false }, 'a Flow seat')
  assert.deepEqual(resolveGrant(loops({ consult: only('a') }), a), { kind: 'grant', grant: CONSULT_GRANT, source: 'consult', stored: false }, 'a consult')
  assert.deepEqual(resolveGrant(deep({ consult: only('a') }), a), { kind: 'grant', grant: CONSULT_GRANT, source: 'consult', stored: false }, 'a consult, deep')
  // A helper above which sits a Seat that is looped back to it is held to what the Seat is, as it is when nothing loops.
  const helperUnderSeat = port({ seat: (at) => (at.sessionId === 'seat' ? { grant: null, level: 'edit' } : null), parent: (at) => ({ runtime: 'fake', sessionId: at.sessionId === 'helper' ? 'seat' : 'helper' }), narrowsAny: () => true })
  assert.deepEqual(resolveGrant(helperUnderSeat, { runtime: 'fake', sessionId: 'helper' }), { kind: 'grant', grant: grantOfCeiling('edit'), source: 'parent', stored: false }, 'a helper over a looped Seat')
  // What a Seat's own line carries is stored, and a stored grant is one the chain above may narrow further: that stays unread, never none.
  const stored: Partial<GrantPort> = { seat: (at) => (at.sessionId === 'a' ? { grant: { ...grantOfCeiling('edit'), write: ['/w'] }, level: 'edit' } : null) }
  assert.deepEqual(resolveGrant(loops(stored), a), { kind: 'pending' }, 'a Seat that carries a grant, in a loop')
  assert.deepEqual(resolveGrant(deep({ ...seat, row: (at) => (at.sessionId === 'a+' ? { grant: write('/w'), source: 'person' } : null) }), a), { kind: 'pending' }, 'a Seat above which a stored grant sits, too deep')
})

test('a chain that runs too deep is pending when a grant is stored anywhere in the runtime, live or not, and keeps the limit read so far only when none is; a loop has no unread part and keeps it either way', () => {
  const a: At = { runtime: 'fake', sessionId: 'a' }
  // A stored row ten up, past the first place the walk stops (the ninth conversation), held by a conversation that is not live: nothing
  // narrows live, so only what is stored says there is something above to find.
  const beyond = `a${'+'.repeat(MAX_GRANT_DEPTH + 2)}`
  const row: Partial<GrantPort> = { row: (at) => (at.sessionId === beyond ? { grant: write('/w'), source: 'person' } : null) }
  const deep = (over: Partial<GrantPort>) => port({ parent: (at) => ({ runtime: 'fake', sessionId: `${at.sessionId}+` }), narrowsAny: () => false, ...over })
  const seat: Partial<GrantPort> = { seat: (at) => (at.sessionId === 'a' ? { grant: null, level: 'edit' } : null) }
  const stored: Partial<GrantPort> = { grantedIn: () => true }
  const asSeat = { kind: 'grant', grant: grantOfCeiling('edit'), source: 'seat', stored: false }
  assert.deepEqual(resolveGrant(deep({ ...seat, ...row, ...stored }), a), { kind: 'pending' }, 'a Seat at the bottom, a stored row ten up')
  assert.deepEqual(resolveGrant(deep({ flowSeat: (at) => (at.sessionId === 'a' ? 'publish' : null), ...row, ...stored }), a), { kind: 'pending' }, 'a Flow seat at the bottom')
  assert.deepEqual(resolveGrant(deep({ consult: (at) => at.sessionId === 'a', ...row, ...stored }), a), { kind: 'pending' }, 'a consult at the bottom')
  assert.deepEqual(resolveGrant(deep({ ...seat, ...stored }), a), { kind: 'pending' }, 'a grant stored somewhere in the runtime is not known to be above or not, so the cut says nothing of the Seat')
  assert.deepEqual(resolveGrant(deep({ ...seat, ...row }), a), asSeat, 'the same chain with nothing stored in the runtime is held to what the Seat is')
  assert.deepEqual(resolveGrant(deep({ ...row, ...stored }), a), { kind: 'pending' }, 'nothing met on the way up, a stored row ten up')
  assert.deepEqual(resolveGrant(deep({}), a), { kind: 'none' }, 'nothing met and nothing stored anywhere')
  const loops = (over: Partial<GrantPort>) => port({ parent: (at) => ({ runtime: 'fake', sessionId: at.sessionId === 'a' ? 'b' : 'a' }), narrowsAny: () => false, ...over })
  assert.deepEqual(resolveGrant(loops({ ...seat, ...stored }), a), asSeat, 'a loop has nothing unread above it: everything in it was met, so a grant stored elsewhere says nothing of it')
  assert.deepEqual(resolveGrant(loops({ ...stored }), a), { kind: 'none' }, 'and a loop that met nothing is none, as it was')
})

test('a parent that has no grant at all leaves its helper under its own, and under none when it has none', () => {
  const parents = new Map([[key(helper), chat]])
  const above = (own: boolean) => port({
    row: (at) => (own && key(at) === key(helper) ? { grant: write('/w'), source: 'person' as const } : null),
    parent: (at) => parents.get(key(at)) ?? null,
  })
  assert.deepEqual(resolveGrant(above(true), helper), { kind: 'grant', grant: write('/w'), source: 'person', stored: true })
  assert.deepEqual(resolveGrant(above(false), helper), { kind: 'none' }, 'a parent with no row and no Seat grant is no limit: nothing was ever narrowed')
})

test('a parent whose grant cannot be read holds its helper to the narrowest grant, never to none', () => {
  const rows = new Map<string, { grant: CapabilityGrant; source: 'person' | 'carried' }>([[key(chat), { grant: UNREADABLE_GRANT, source: 'person' }]])
  const parents = new Map([[key(helper), chat]])
  const chain = port({ row: (at) => rows.get(key(at)) ?? null, parent: (at) => parents.get(key(at)) ?? null })
  assert.deepEqual(resolveGrant(chain, helper), { kind: 'grant', grant: UNREADABLE_GRANT, source: 'parent', stored: true })
  rows.set(key(helper), { grant: write('/w'), source: 'person' })
  assert.deepEqual(resolveGrant(chain, helper), { kind: 'grant', grant: UNREADABLE_GRANT, source: 'person', stored: true }, 'a wide row of its own does not lift it')
})

const middle: At = { runtime: 'fake', sessionId: 'middle' }
const top: At = { runtime: 'fake', sessionId: 'top' }

test('whatever a row is labelled, a helper never has more than any conversation above it: a label names a grant, it never lifts one', () => {
  const wide = write('/w', '/x'), narrow = write('/w')
  for (const near of ['person', 'carried'] as const) for (const far of ['person', 'carried'] as const) {
    for (const [nearGrant, farGrant] of [[narrow, wide], [wide, narrow]] as const) {
      const rows = new Map([[key(helper), { grant: nearGrant, source: near }], [key(top), { grant: farGrant, source: far }]])
      const above = port({ row: (at) => rows.get(key(at)) ?? null, parent: (at) => (key(at) === key(helper) ? top : null) })
      assert.deepEqual(resolveGrant(above, helper), { kind: 'grant', grant: narrow, source: near, stored: true }, `${near} under ${far}, the helper ${nearGrant === narrow ? 'narrower' : 'wider'}`)
    }
  }
})

test('a chain is met all the way up, so every dimension of every conversation above it holds', () => {
  const rows = new Map<string, { grant: CapabilityGrant; source: 'person' | 'carried' }>([
    [key(middle), { grant: { ...NO_LIMITS, level: 'edit' }, source: 'person' }],
    [key(top), { grant: write('/w'), source: 'carried' }],
  ])
  const above = new Map([[key(helper), middle], [key(middle), top]])
  const chain = port({ row: (at) => rows.get(key(at)) ?? null, parent: (at) => above.get(key(at)) ?? null })
  assert.deepEqual(resolveGrant(chain, helper), { kind: 'grant', grant: { ...NO_LIMITS, level: 'edit', write: ['/w'] }, source: 'parent', stored: true })
})

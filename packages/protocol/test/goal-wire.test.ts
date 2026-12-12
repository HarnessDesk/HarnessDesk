import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseClientMessage, ValidationError, type HostParams } from '../src/index.js'

const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('Goal public writes reject host-owned data and unknown keys', () => {
  for (const field of ['origin', 'members', 'env', 'partition', 'ceiling', 'receipt']) {
    assert.throws(() => request('goal/create', { root: '/work/repo', sentence: 'Finish', [field]: {} }), ValidationError)
    assert.throws(() => request('goal/seat', { goal: 'g1', agent: 'reviewer', [field]: {} }), ValidationError)
    assert.throws(() => request('goal/update', { goal: 'g1', revision: 0, [field]: {} }), ValidationError)
  }
})

test('manual Team seating can name the exact catalogue entry shown to the person', () => {
  const params = { goal: 'g1', agent: 'reviewer' }
  const expected = { path: '/repo/.harnessdesk/agents/reviewer/AGENT.md', origin: 'project', digest: 'observed' }
  const parse = (input: unknown) => request('goal/seat', input).params as HostParams<'goal/seat'>
  assert.deepEqual(parse({ ...params, expected }).expected, expected)
  assert.equal(parse(params).expected, undefined)
  assert.throws(() => request('goal/seat', { ...params, expected: { ...expected, digest: null } }), ValidationError)
})

test('assignment and update accept only safe bounded ids and numbers', () => {
  const session = { runtime: 'fake', sessionId: 'one' }
  for (const card of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => request('goal/assign', { goal: 'g1', card, session }), ValidationError)
  }
  for (const revision of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => request('goal/update', { goal: 'g1', revision }), ValidationError)
  }
  assert.throws(() => request('goal/assign', { goal: '', card: 1, session }), ValidationError)
  assert.throws(() => request('goal/assign', { goal: 'g1', card: 1, session: { ...session, sessionId: 'x'.repeat(201) } }), ValidationError)
  assert.doesNotThrow(() => request('goal/assign', { goal: '/work/legacy', card: 1, session }))
})

test('both grant generations validate without accepting an effective ceiling from a client', () => {
  assert.doesNotThrow(() => request('goal/seat', { goal: 'g1', agent: 'reviewer', grant: { kind: 'permission', permission: 'read' } }))
  assert.doesNotThrow(() => request('goal/seat', { goal: 'g1', agent: 'reviewer', grant: { kind: 'ceiling', level: 'edit' } }))
  assert.throws(() => request('goal/seat', { goal: 'g1', agent: 'reviewer', grant: { kind: 'permission', permission: 'edit' } }), ValidationError)
  assert.throws(() => request('goal/seat', { goal: 'g1', agent: 'reviewer', grant: { kind: 'ceiling', level: 'edit', hold: 'held' } }), ValidationError)
})

test('sentences and dependency lists obey their public limits', () => {
  assert.throws(() => request('goal/create', { root: '/work/repo', sentence: '   ' }), ValidationError)
  assert.throws(() => request('goal/create', { root: '/work/repo', sentence: 'x'.repeat(2001) }), ValidationError)
  assert.throws(() => request('goal/create', { root: '/work/repo', sentence: 'Finish', dependsOn: Array(129).fill('g1') }), ValidationError)
  assert.doesNotThrow(() => request('goal/create', { root: '/work/repo', sentence: 'Finish', dependsOn: [] }))
})

test('wrap accepts bounded choices and never accepts a forged receipt', () => {
  const valid = {
    goal: 'g1',
    choices: { summary: 'Finished.', cards: [{ id: 1, resolution: 'finished', reason: null }] },
  }
  assert.doesNotThrow(() => request('goal/preview', valid))
  assert.doesNotThrow(() => request('goal/wrap', { ...valid, stamp: 'a'.repeat(64) }))
  assert.throws(() => request('goal/preview', { ...valid, choices: { ...valid.choices, cards: [
    { id: 1, resolution: 'dropped', reason: 'Prefer another attempt.', notKept: true },
  ] } }), ValidationError)
  for (const forged of ['receipt', 'id', 'wrappedAt', 'seats', 'evidence', 'answers', 'lanes', 'gaps', 'revisions']) {
    assert.throws(() => request('goal/wrap', { ...valid, stamp: 'a'.repeat(64), [forged]: [] }), ValidationError)
  }
  assert.throws(() => request('goal/preview', { ...valid, choices: { ...valid.choices, summary: 'x'.repeat(4001) } }), ValidationError)
  assert.throws(() => request('goal/preview', { ...valid, choices: { ...valid.choices, cards: [
    { id: 1, resolution: 'finished', reason: null },
    { id: 1, resolution: 'dropped', reason: 'duplicate' },
  ] } }), ValidationError)
  assert.throws(() => request('goal/wrap', { ...valid, stamp: 'short' }), ValidationError)
  // Phase 7: the one disposition of unsettled postings a person may give, and nothing else.
  assert.doesNotThrow(() => request('goal/wrap', { ...valid, stamp: 'a'.repeat(64), choices: { ...valid.choices, publicationGaps: 'record' } }))
  for (const other of ['skip', 'post', true, 1]) {
    assert.throws(() => request('goal/preview', { ...valid, choices: { ...valid.choices, publicationGaps: other } }), ValidationError)
  }
})

test('citation validates full revisions and literal relative paths without host fields', () => {
  const citation = { goal: 'source', receipt: 'receipt-1', project: '/work/repo', path: 'docs/result.md', at: 'a'.repeat(40) }
  assert.doesNotThrow(() => request('goal/cite', { goal: 'target', citation }))
  for (const at of ['a'.repeat(39), 'A'.repeat(40), 'a'.repeat(41), 'HEAD']) {
    assert.throws(() => request('goal/cite', { goal: 'target', citation: { ...citation, at } }), ValidationError)
  }
  for (const path of ['', '/absolute', '../outside', 'docs\\result.md', 'C:/result.md']) {
    assert.throws(() => request('goal/cite', { goal: 'target', citation: { ...citation, path } }), ValidationError)
  }
  assert.throws(() => request('goal/cite', { goal: 'target', citation, text: 'forged contents' }), ValidationError)
})


test('goal/seen accepts only a bounded Goal id and no client seen time', () => {
  assert.doesNotThrow(() => request('goal/seen', { goal: 'g1' }))
  for (const params of [null, [], {}, { goal: '' }, { goal: 1 }, { goal: 'x'.repeat(4097) }, { goal: 'g1', lastSeenAt: 100 }]) {
    assert.throws(() => request('goal/seen', params), ValidationError)
  }
})


test('goal/seen accepts a bounded news hint without accepting a client seen time', () => {
  assert.doesNotThrow(() => request('goal/seen', { goal: 'g1', newsAt: 15 }))
  assert.doesNotThrow(() => request('goal/seen', { goal: 'g1', newsAt: 0 }))
  assert.doesNotThrow(() => request('goal/seen', { goal: 'g1', newsAt: null })) // Optional fields treat null as omitted.
  for (const newsAt of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, '15']) {
    assert.throws(() => request('goal/seen', { goal: 'g1', newsAt }), ValidationError)
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientMessage, ValidationError } from '../src/index.js'

const search = (params: unknown) => parseClientMessage({ id: 1, method: 'phone/sessions/search', params }) as { params: { query: string; limit?: number } }

test('a phone search takes a trimmed query of 2 to 120 characters and caps its limit', () => {
  assert.equal(search({ v: 1, query: '  sign-in  ' }).params.query, 'sign-in')
  assert.equal(search({ v: 1, query: 'ab' }).params.query, 'ab')
  assert.equal(search({ v: 1, query: 'x'.repeat(120) }).params.query.length, 120)
  assert.equal(search({ v: 1, query: 'sign-in', limit: 500 }).params.limit, 50, 'more than the desk gives is capped, not refused')
  assert.equal(search({ v: 1, query: 'sign-in', limit: 5 }).params.limit, 5)
  assert.doesNotThrow(() => search({ v: 1, query: 'sign-in', archived: true }))
  for (const params of [{ v: 1, query: 'a' }, { v: 1, query: ' a ' }, { v: 1, query: '' }, { v: 1, query: 'x'.repeat(121) }, { v: 1, query: 3 },
    { query: 'sign-in' }, { v: 2, query: 'sign-in' }, { v: 1, query: 'sign-in', limit: 0 }, { v: 1, query: 'sign-in', limit: 2.5 },
    { v: 1, query: 'sign-in', archived: 'yes' }]) {
    assert.throws(() => search(params), ValidationError, JSON.stringify(params))
  }
})

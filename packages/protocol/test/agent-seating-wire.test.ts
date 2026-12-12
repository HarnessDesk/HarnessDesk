import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseClientMessage, type HostParams } from '../src/index.js'

test('agent/seating/set preserves an expected absent entry separately from an omitted check', () => {
  const params = { id: 'reviewer', seats: [{ runtime: 'test' }] }
  const parse = (params: unknown) => parseClientMessage({ id: 1, method: 'agent/seating/set', params }).params as HostParams<'agent/seating/set'>
  assert.equal(parse({ ...params, expected: null }).expected, null)
  assert.equal(parse(params).expected, undefined)
  assert.deepEqual(parse({ ...params, expected: params.seats }).expected, parse(params).seats)
})

test('an Agent seat can require the exact selected definition and still accepts older requests', () => {
  const params = { id: 'reviewer', cwd: '/project' }
  const parse = (params: unknown) => parseClientMessage({ id: 1, method: 'agent/seat', params }).params as HostParams<'agent/seat'>
  const expected = { path: '/project/.harnessdesk/agents/reviewer/AGENT.md', origin: 'project', digest: 'reviewed' }
  assert.deepEqual(parse({ ...params, expected }).expected, expected)
  assert.equal(parse(params).expected, undefined)
  assert.throws(() => parse({ ...params, expected: { path: expected.path } }))
})

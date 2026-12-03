import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientMessage, ValidationError } from '../src/index.js'

const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
const source = { runtime: 'first', sessionId: '会話' }
const change = { ...source, targetRuntime: 'second', attemptId: 'first-switch' }

test('a conversation is read by native reference and switched with a bounded retry identity', () => {
  assert.deepEqual(request('session/conversation', source).params, source)
  assert.deepEqual(request('session/switchAgent', change).params, change)
  for (const field of Object.keys(change)) {
    for (const value of [undefined, '', 13]) {
      assert.throws(() => request('session/switchAgent', { ...change, [field]: value }), ValidationError)
    }
  }
  assert.throws(() => request('session/switchAgent', { ...change, attemptId: 'x'.repeat(129) }), ValidationError)
})

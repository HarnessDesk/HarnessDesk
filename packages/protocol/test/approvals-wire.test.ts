import assert from 'node:assert/strict'
import test from 'node:test'
import { parseClientMessage } from '../src/wire-validators.js'
import { clientTierFor, HOST_APPROVALS_FOLDERS_PREFERENCE, HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE } from '../src/index.js'

test('remembering one project’s Approvals takes a path and a yes or no, nothing looser', () => {
  const check = (params: unknown) => parseClientMessage({ id: 1, method: 'app/approvals/remember', params })
  assert.doesNotThrow(() => check({ path: '/work/app', allow: true }))
  assert.doesNotThrow(() => check({ path: '/work/app', allow: false }))
  for (const params of [{ path: '/work/app' }, { allow: true }, { path: 1, allow: true }, { path: '/work/app', allow: 'allow' }]) assert.throws(() => check(params))
})

test('the Approvals list is a window’s own: no remote client may change it', () => {
  assert.equal(clientTierFor('app/approvals/remember'), null)
  assert.notEqual(HOST_APPROVALS_FOLDERS_SNAPSHOT_PREFERENCE, HOST_APPROVALS_FOLDERS_PREFERENCE)
})

test('marking a conversation unread takes a runtime and a session id, nothing looser', () => {
  const check = (params: unknown) => parseClientMessage({ id: 1, method: 'session/markUnread', params })
  assert.doesNotThrow(() => check({ runtime: 'demo', sessionId: 'one' }))
  for (const params of [{}, { runtime: 'demo' }, { sessionId: 'one' }, { runtime: 1, sessionId: 'one' }, { runtime: 'demo', sessionId: null }]) assert.throws(() => check(params))
})

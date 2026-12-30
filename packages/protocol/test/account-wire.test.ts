import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLIENT_METHODS, clientTierFor, parseClientMessage, ValidationError } from '../src/index.js'
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
test('app account controls validate desk names, phone ids and boolean preferences at the wire', () => {
  assert.doesNotThrow(() => request('account/status', {}))
  assert.doesNotThrow(() => request('account/signOut', { localOnly: true }))
  assert.throws(() => request('account/signOut', { localOnly: 'true' }), ValidationError)
  assert.doesNotThrow(() => request('account/renameDesk', { name: 'Studio Mac' }))
  assert.doesNotThrow(() => request('account/unlinkPhone', { deviceId: 'A'.repeat(22) }))
  for (const name of ['', ' ', 'x'.repeat(81), 1]) assert.throws(() => request('account/renameDesk', { name }), ValidationError)
  for (const deviceId of ['', 'short', 'A'.repeat(21) + 'B']) assert.throws(() => request('account/unlinkPhone', { deviceId }), ValidationError)
  assert.throws(() => request('account/setReachable', { reachable: 'true' }), ValidationError)
})
test('account deletion requires the sign-in and accepts an account ID when available', () => {
  assert.doesNotThrow(() => request('account/delete', { accountId: 'account-jane', signInGeneration: 'sign-in-1' }))
  assert.doesNotThrow(() => request('account/delete', { signInGeneration: 'sign-in-1' }))
  for (const params of [null, {}, { accountId: 'account-jane' },
    { accountId: '', signInGeneration: 'sign-in-1' }, { accountId: 'account-jane', signInGeneration: 1 }]) {
    assert.throws(() => request('account/delete', params), ValidationError)
  }
})
test('app account identity and controls are confined to the local renderer door', () => {
  for (const method of ['account/status', 'account/signIn', 'account/openSignIn', 'account/cancel', 'account/signOut', 'account/delete', 'account/phones', 'account/unlinkPhone', 'account/renameDesk', 'account/setReachable']) {
    assert.equal(clientTierFor(method), null, method)
    assert.equal(Object.hasOwn(CLIENT_METHODS, method), false, method)
  }
})

test('profile edits accept only a nickname or explicit reset', () => {
  assert.doesNotThrow(() => request('account/updateProfile', { nickname: ' Jane ' }))
  assert.doesNotThrow(() => request('account/updateProfile', { nickname: null }))
  for (const params of [{}, { nickname: '' }, { nickname: ' ' }, { nickname: 'x'.repeat(81) }, { nickname: 2 }, { nickname: 'Jane', email: 'dev@example.com' }, { nickname: 'Jane', id: 'someone' }]) {
    assert.throws(() => request('account/updateProfile', params), ValidationError)
  }
  assert.equal(clientTierFor('account/updateProfile'), null)
})

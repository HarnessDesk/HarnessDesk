import assert from 'node:assert/strict'
import test from 'node:test'
import { parseClientMessage } from '../src/wire-validators.js'
import { clientTierFor } from '../src/index.js'

test('computer settings require bounded exact bundle ids and reject unknown permission panes', () => {
  const check = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
  assert.doesNotThrow(() => check('computer/configure', { settings: { enabled: false, alwaysAllow: ['com.apple.TextEdit'], alwaysDeny: [] } }))
  for (const settings of [{ enabled: 'yes', alwaysAllow: [], alwaysDeny: [] }, { enabled: true, alwaysAllow: [''], alwaysDeny: [] }, { enabled: true, alwaysAllow: ['com.apple.TextEdit;open'], alwaysDeny: [] }, { enabled: true, alwaysAllow: Array(257).fill('com.acme.App'), alwaysDeny: [] }]) {
    assert.throws(() => check('computer/configure', { settings }))
  }
  assert.doesNotThrow(() => check('computer/openPermissionSettings', { permission: 'screenRecording' }))
  assert.throws(() => check('computer/openPermissionSettings', { permission: 'security' }))
})

test('computer settings are local renderer controls, never remote client grants', () => {
  for (const method of ['computer/state', 'computer/configure', 'computer/requestPermissions', 'computer/openPermissionSettings']) assert.equal(clientTierFor(method), null)
})

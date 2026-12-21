import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CLI_ONLY_METHODS, clientTierFor, parseClientMessage, PLUGIN_RELOAD_PREFERENCE, ValidationError } from '../src/index.js'

/**
 * The reload door `harnessdesk plugin dev` uses, and the switch that guards
 * it. The door takes an absolute folder and the fingerprint the command line
 * took of it, and nothing more: no digest, id or grant rides along. It is the
 * command line's alone, and the switch is the window's.
 */
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
const FINGERPRINT = 'a'.repeat(64)

test('the reload door takes an absolute folder and a fingerprint, and nothing else', () => {
  assert.doesNotThrow(() => request('plugin/reload', { folder: '/work/demo', fingerprint: FINGERPRINT }))
  assert.doesNotThrow(() => request('plugin/reload', { folder: 'C:\\work\\demo', fingerprint: FINGERPRINT }))
  for (const params of [
    { folder: 'relative/demo', fingerprint: FINGERPRINT },
    { folder: '', fingerprint: FINGERPRINT },
    { folder: '/work/demo\n', fingerprint: FINGERPRINT },
    { folder: `/${'a'.repeat(4096)}`, fingerprint: FINGERPRINT },
    { folder: '/work/demo', fingerprint: 'not-a-fingerprint' },
    { folder: '/work/demo', fingerprint: FINGERPRINT.toUpperCase() },
    { folder: '/work/demo', fingerprint: FINGERPRINT, manifestDigest: FINGERPRINT },
    { folder: '/work/demo', fingerprint: FINGERPRINT, pluginId: 'demo' },
    { folder: '/work/demo' },
  ]) {
    assert.throws(() => request('plugin/reload', params), ValidationError, JSON.stringify(params).slice(0, 80))
  }
})

test('the switch is a yes or no, and reading it takes nothing', () => {
  assert.doesNotThrow(() => request('plugin/reload/read', {}))
  assert.doesNotThrow(() => request('plugin/reload/allow', { allowed: true }))
  for (const allowed of ['true', 1, null, undefined]) {
    assert.throws(() => request('plugin/reload/allow', { allowed }), ValidationError, `${JSON.stringify(allowed)} is refused`)
  }
})

test('a window preference can never pass for Reload from the command line', () => {
  for (const value of [true, false]) {
    assert.throws(() => request('app/state/set', { patch: { [PLUGIN_RELOAD_PREFERENCE]: value } }), ValidationError)
  }
})

test('the door is the command line\'s alone, at the run tier, and the switch is not on the client surface', () => {
  assert.equal(Object.hasOwn(CLI_ONLY_METHODS, 'plugin/reload'), true)
  assert.equal(clientTierFor('plugin/reload'), 'run')
  assert.equal(clientTierFor('plugin/reload/read'), null)
  assert.equal(clientTierFor('plugin/reload/allow'), null)
})

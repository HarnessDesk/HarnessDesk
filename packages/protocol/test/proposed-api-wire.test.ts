import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseClientMessage, PROPOSED_API_PREFERENCE, ValidationError } from '../src/index.js'

/**
 * Allow proposed APIs has one method of its own, because setting it starts
 * and stops the plugins it decides. The wire holds it to a yes or no, and
 * refuses the same key written as an ordinary window preference.
 */
const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('the switch is a yes or no, and reading it takes nothing', () => {
  assert.doesNotThrow(() => request('plugin/proposedApi/read', {}))
  assert.doesNotThrow(() => request('plugin/proposedApi/set', { allowed: true }))
  assert.doesNotThrow(() => request('plugin/proposedApi/set', { allowed: false }))
  for (const allowed of ['true', 1, null, undefined]) {
    assert.throws(() => request('plugin/proposedApi/set', { allowed }), ValidationError, `${JSON.stringify(allowed)} is refused`)
  }
})

test('a window preference can never pass for Allow proposed APIs', () => {
  for (const value of [true, false]) {
    assert.throws(() => request('app/state/set', { patch: { [PROPOSED_API_PREFERENCE]: value } }), ValidationError)
  }
  assert.doesNotThrow(() => request('app/state/set', { patch: { clientsMayAnswer: true } }), 'other preferences still pass')
})

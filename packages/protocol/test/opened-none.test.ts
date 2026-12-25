import assert from 'node:assert/strict'
import { test } from 'node:test'

import { NoModelsAvailableError, openedNone, refusedToOpen } from '../src/index.js'

test('only an answer to the request itself says that no conversation was made', () => {
  const failed = (more: object) => Object.assign(new Error('no'), more)
  for (const refusal of [failed({ code: -32000 }), failed({ rpcCode: -32600 }), new NoModelsAvailableError('Agent A')]) {
    assert.equal(openedNone(refusal), false, 'not until the adapter says which request it answers')
    assert.equal(refusedToOpen(refusal), refusal)
    assert.equal(openedNone(refusal), true)
  }
  // A timeout, a lost link, a process that ended, and what is no error at all.
  for (const other of [new Error('timed out'), failed({ code: 'ECONNRESET' }), failed({ exitCode: 1, code: 1 }), null, undefined, 'no']) assert.equal(openedNone(refusedToOpen(other)), false)
})

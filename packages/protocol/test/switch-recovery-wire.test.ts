import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientMessage, ValidationError } from '../src/index.js'

test('switch recovery validates the explicit decision and exact allocation attempt', () => {
  const request = (fields: object) => parseClientMessage({ id: 1, method: 'session/switchRecovery', params: { runtime: 'source', sessionId: 'chat', ...fields } })
  assert.doesNotThrow(() => request({ action: 'releaseAllocation', attemptId: 'unknown' }))
  assert.doesNotThrow(() => request({ action: 'skipHandoff' }))
  for (const fields of [{}, { action: 'retry' }, { action: 'releaseAllocation' }, { action: 'releaseAllocation', attemptId: '' },
    { action: 'releaseAllocation', attemptId: 'x'.repeat(129) }, { action: 'skipHandoff', attemptId: 'unknown' }]) {
    assert.throws(() => request(fields), ValidationError)
  }
})

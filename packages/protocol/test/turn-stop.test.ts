import assert from 'node:assert/strict'
import { test } from 'node:test'

import { STOPPED_TURN_LINE, stoppedTurnLine } from '../src/index.js'

test('a stopped turn is marked from how the host recorded it ending', () => {
  assert.equal(stoppedTurnLine({ status: 'interrupted' }), STOPPED_TURN_LINE)
  assert.equal(stoppedTurnLine({ status: 'failed', error: { code: 'interrupted', message: 'Stopped when the app quit.' } }), 'Stopped when the app quit.')
})

test('a finished, failed or running turn carries no stop marker', () => {
  assert.equal(stoppedTurnLine({ status: 'completed' }), null)
  assert.equal(stoppedTurnLine({ status: 'inProgress' }), null)
  assert.equal(stoppedTurnLine({ status: 'failed', error: { code: 'network', message: 'Offline.' } }), null)
})

test('an earlier stopped turn says only that it stopped; the latest says how to carry on', () => {
  assert.equal(stoppedTurnLine({ status: 'interrupted' }, false), 'Stopped.')
  assert.equal(stoppedTurnLine({ status: 'failed', error: { code: 'interrupted', message: 'Stopped when HarnessDesk quit. Send a message to continue.' } }, false), 'Stopped when HarnessDesk quit.')
  assert.equal(stoppedTurnLine({ status: 'completed' }, false), null)
})

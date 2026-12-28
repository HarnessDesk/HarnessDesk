import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkoutWait, isFindingsWait, pullRequestWait, WAITING_EXCEPTION, WAITING_LEDGER, WAITING_FINDINGS, type FlowExecution } from '../src/index.js'

test('recognizes only the shared findings waits, with or without a routing rule', () => {
  for (const wait of [WAITING_FINDINGS(1), WAITING_FINDINGS(3), WAITING_EXCEPTION, WAITING_LEDGER]) {
    assert.equal(isFindingsWait(wait), true)
    assert.equal(isFindingsWait(`Rule after-review: ${wait}`), true)
    assert.equal(isFindingsWait(`Rule after:review: ${wait}`), true)
    assert.equal(isFindingsWait(`${wait} Different wait.`), false)
  }
  for (const wait of [null, 'Waiting for CI to go green at this revision.', 'Waiting for card #7: findings-check has not passed.', 'Waiting for its evidence.']) {
    assert.equal(isFindingsWait(wait), false)
  }
})

test('says what a person can supply for a step that waits, also one stopped while it opened, and not for one at work', () => {
  const run = (state: string, reason: string, more = {}) => ({ id: 'run', state: 'running', reason, rounds: [{ n: 1, state, ...more }] }) as unknown as FlowExecution
  const checkout = 'Rule review: Waiting for card #2: its checkout has no commit to judge.'
  for (const [state, waits] of [['waiting-evidence', true], ['opening', true], ['running', false], ['closed', false]] as const) {
    assert.equal(checkoutWait(run(state, checkout))?.card, waits ? 2 : undefined, state)
    assert.equal(pullRequestWait(run(state, 'Push work.', { pullRequestWait: 3 }))?.card, waits ? 3 : undefined, state)
    assert.equal(pullRequestWait(run(state, 'Push work.')), null, state)
  }
})

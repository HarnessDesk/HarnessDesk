import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AgyMeter } from '../../src/usage/agy.js'

test('local billing follows key changes without reporting a balance, identity or quota', async () => {
  let configured = false
  const meter = new AgyMeter(() => configured, () => 123)
  assert.deepEqual(meter.watchPaths(), [])
  assert.equal(await meter.read(), null)
  configured = true
  assert.deepEqual(await meter.read(), {
    account: null, plan: null, lanes: [], credits: null, reached: null,
    billing: { kinds: ['metered'] }, fetchedAt: 123, staleAfterMs: 300_000,
  })
  configured = false
  assert.equal(await meter.read(), null)
})

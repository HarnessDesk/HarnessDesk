import assert from 'node:assert/strict'
import { test } from 'node:test'
import { usageLimits } from '../src/usage.js'

test('the modern usage frame also supplies legacy windows and preserves severity and reached', () => {
  const result = usageLimits({ limits: { lanes: [{ id: 'weekly', label: 'Weekly', usedPercent: 100,
    windowMinutes: 10_080, resetsAt: 200_000, scope: 'Example model', severity: 'critical' }],
    reached: 'weekly', fetchedAt: 100_000, accountIdentity: 'fixture-organization' } })
  assert.deepEqual(result?.windows, [{ label: 'Weekly · Example model', usedPercent: 100, windowMinutes: 10_080, resetsAt: 200_000 }])
  assert.equal(result?.lanes?.[0]?.severity, 'critical')
  assert.equal(result?.reached, 'weekly')
  assert.equal(result?.accountIdentity, 'fixture-organization')
})

test('only one model\'s limit can be out of force: a frame never takes the account\'s own out of the count', () => {
  const lane = { label: 'Weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: 200_000, inactive: true }
  const result = usageLimits({ limits: { lanes: [{ ...lane, id: 'weekly' }, { ...lane, id: 'weekly:model', scope: 'Example model' }, { ...lane, id: 'other', scope: 'Other', inactive: 'yes' }], fetchedAt: 100_000 } })
  assert.deepEqual(result?.lanes?.map(one => one.inactive), [undefined, true, undefined])
})

test('a limit that is not in force is never the one that was hit, whatever the frame says', () => {
  const account = (usedPercent: number) => ({ id: 'weekly', label: 'Weekly', usedPercent, windowMinutes: 10_080, resetsAt: 200_000, severity: usedPercent >= 100 ? 'critical' : 'normal' })
  const model = { id: 'weekly:model', label: 'Weekly', scope: 'Example model', usedPercent: 100, windowMinutes: 10_080, resetsAt: 200_000, severity: 'critical', inactive: true }
  const reached = (own: number, said: string, one: object = model) => usageLimits({ limits: { lanes: [account(own), one], reached: said, fetchedAt: 100_000 } })?.reached
  assert.equal(reached(20, 'weekly:model'), null)
  assert.equal(reached(100, 'weekly:model'), 'weekly', 'the account may still be out by its own')
  assert.equal(reached(20, 'weekly:model', { ...model, inactive: false }), 'weekly:model')
  assert.equal(reached(20, 'spend_limit_reached'), 'spend_limit_reached')
  // Models nobody uses say nothing of the account, and are kept so that it does not read as one without limits.
  const alone = (said: string | null, lanes: readonly object[] = [model]) => usageLimits({ limits: { lanes, reached: said, fetchedAt: 100_000 } })
  assert.deepEqual([alone('weekly:model')?.reached, alone('weekly:model')?.lanes?.[0]?.inactive], [null, true])
  assert.equal(alone(null, []), null)
  assert.equal(alone('spend_limit_reached')?.reached, 'spend_limit_reached')
  assert.equal(alone('spend_limit_reached', [])?.reached, 'spend_limit_reached')
})

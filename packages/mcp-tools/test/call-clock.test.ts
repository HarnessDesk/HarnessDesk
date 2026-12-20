import assert from 'node:assert/strict'
import test from 'node:test'

import { CallClock } from '../src/call-clock.js'

/**
 * The bridge's clock for one call: it runs while the call works and stands
 * still only while a card of the person's for that call is open, with the
 * time it stands still capped as well.
 */

test('a call that never answers runs out at its limit', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let expired = 0
  const clock = new CallClock(1_000, 10_000, () => { expired += 1 })
  clock.start()
  t.mock.timers.tick(999)
  assert.equal(expired, 0)
  t.mock.timers.tick(1)
  assert.equal(expired, 1)
  t.mock.timers.tick(60_000)
  assert.equal(expired, 1, 'once')
})

test('it stands still while a card is open, and picks up where it left off when the card closes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let expired = 0
  const clock = new CallClock(1_000, 10_000, () => { expired += 1 })
  clock.start()
  t.mock.timers.tick(600)
  clock.waiting(true)
  t.mock.timers.tick(5_000)
  assert.equal(expired, 0, 'the person reading the card is not the tool hanging')
  clock.waiting(false)
  t.mock.timers.tick(399)
  assert.equal(expired, 0)
  t.mock.timers.tick(1)
  assert.equal(expired, 1, 'the 400 ms it had left')
})

test('the time a card may hold it is capped across the call, and a stopped clock never fires', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let expired = 0
  const clock = new CallClock(1_000, 3_000, () => { expired += 1 })
  clock.start()
  clock.waiting(true)
  t.mock.timers.tick(2_000)
  clock.waiting(false)
  clock.waiting(true)
  t.mock.timers.tick(999)
  assert.equal(expired, 0)
  t.mock.timers.tick(1)
  assert.equal(expired, 1, 'three seconds of cards in all')

  const stopped = new CallClock(1_000, 3_000, () => { expired += 1 })
  stopped.start()
  stopped.stop()
  t.mock.timers.tick(10_000)
  assert.equal(expired, 1)
})

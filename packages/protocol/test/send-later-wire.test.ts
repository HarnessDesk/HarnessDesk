import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isDueQueued, parseClientMessage, SEND_LATER_MAX_MS, SEND_LATER_SLACK_MS, ValidationError } from '../src/index.js'

const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })
const base = { runtime: 'fake', sessionId: 's1', input: [{ type: 'text', text: 'summarise what changed today' }] }

test('turn/queue takes an optional sendAt in the next seven days', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 })
  const now = Date.now()
  assert.doesNotThrow(() => request('turn/queue', base))
  assert.doesNotThrow(() => request('turn/queue', { ...base, sendAt: now + 60 * 60_000 }))
  assert.doesNotThrow(() => request('turn/queue', { ...base, sendAt: now + SEND_LATER_MAX_MS }))
  // A time picked a moment ago, a clock a little behind: still accepted.
  assert.doesNotThrow(() => request('turn/queue', { ...base, sendAt: now - SEND_LATER_SLACK_MS }))
})

test('turn/queue refuses a sendAt in the past, too far ahead, or not a number', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 })
  const now = Date.now()
  assert.throws(() => request('turn/queue', { ...base, sendAt: now - SEND_LATER_SLACK_MS - 1 }), /already passed/)
  assert.throws(() => request('turn/queue', { ...base, sendAt: now + SEND_LATER_MAX_MS + 1 }), /7 days/)
  for (const wrong of [Number.NaN, Number.POSITIVE_INFINITY, '2026-12-16T02:00']) {
    assert.throws(() => request('turn/queue', { ...base, sendAt: wrong }), ValidationError)
  }
})

test('a queued message without sendAt is due at once; a timed one from its time on', () => {
  const at = 1_800_000_000_000
  assert.equal(isDueQueued({ sendAt: undefined }, at), true)
  assert.equal(isDueQueued({ sendAt: at + 1 }, at), false)
  assert.equal(isDueQueued({ sendAt: at }, at), true)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { statedResetOf } from '../src/limit-reset.js'

const NOW = Date.UTC(2026, 10, 21, 22, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN

test('a relative reset in the agent’s words: "resets in 1h 54m" (#2331)', () => {
  assert.equal(statedResetOf('Usage limit reached for the 5 hour window. It resets in 1h 54m.', NOW), NOW + HOUR + 54 * MIN)
  assert.equal(statedResetOf('Try again in 2 hours and 5 minutes', NOW), NOW + 2 * HOUR + 5 * MIN)
  assert.equal(statedResetOf('limit reached, retry in 45 seconds', NOW), NOW + 45_000)
  assert.equal(statedResetOf('Your limit will reset in about 3 days', NOW), NOW + 72 * HOUR)
})

test('a compact duration with its parts run together: "1h54m", "1d3h"', () => {
  assert.equal(statedResetOf('Usage limit reached. It resets in 1h54m.', NOW), NOW + HOUR + 54 * MIN)
  assert.equal(statedResetOf('weekly limit reached, resets in 1d3h', NOW), NOW + 27 * HOUR)
  // A unit is still a whole word: "5 months" is not five minutes.
  assert.equal(statedResetOf('resets in 5 months', NOW), undefined)
})

test('an absolute reset: an ISO time, or a clock time today or tomorrow', () => {
  assert.equal(statedResetOf('Your quota resets at 2026-11-22T01:19:00Z.', NOW), Date.UTC(2026, 10, 22, 1, 19))
  const clock = statedResetOf('Usage limit reached. Your limit resets at 5pm.', NOW)!
  assert.ok(clock > NOW && clock - NOW <= 24 * HOUR, 'the next 5 PM, never one in the past')
  assert.equal(new Date(clock).getHours(), 17)
  assert.equal(new Date(clock).getMinutes(), 0)
  const minutes = statedResetOf('try again at 4:19 PM', NOW)!
  assert.equal(new Date(minutes).getHours(), 16)
  assert.equal(new Date(minutes).getMinutes(), 19)
})

test('a field in the provider’s JSON, when the sentences say nothing', () => {
  const body = 'Internal error: {"type":"error","error":{"type":"GoUsageLimitError","message":"Go usage limit exceeded"},"retryAfterMs":6840000}'
  assert.equal(statedResetOf(body, NOW), NOW + 6_840_000)
  assert.equal(statedResetOf('429 Too Many Requests (retry-after: 3600)', NOW), NOW + HOUR)
  assert.equal(statedResetOf('{"error":"rate_limited","resets_at":"2026-11-21T23:30:00Z"}', NOW), Date.UTC(2026, 10, 21, 23, 30))
  assert.equal(statedResetOf(`{"resetsAt":${Math.floor((NOW + HOUR) / 1000)}}`, NOW), NOW + HOUR)
})

test('nothing believable is no reset at all', () => {
  assert.equal(statedResetOf('You have hit your usage limit.', NOW), undefined)
  assert.equal(statedResetOf('', NOW), undefined)
  assert.equal(statedResetOf(undefined, NOW), undefined)
  assert.equal(statedResetOf('resets at 5', NOW), undefined, 'a bare number is not a clock time')
  assert.equal(statedResetOf('Your quota reset at 2026-11-20T10:00:00Z.', NOW), undefined, 'a reset already past')
  assert.equal(statedResetOf('resets in 400 days', NOW), undefined, 'past a month is a misread, not a window')
  assert.equal(statedResetOf('the 5 hour window', NOW), undefined)
})

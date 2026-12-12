import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CodexProtocol } from '@harnessdesk/codex'
import { keepObservedCap, mapRateLimits } from '../src/mapping/notifications.js'

for (const [raw, label] of [
  ['self_serve_business_prolite', 'Business Pro Lite'],
  ['self_serve_business_usage_based', 'Business Usage Based'],
  ['prolite', 'Pro Lite'],
  ['promax', 'Pro Max'],
  ['plus', 'Plus'],
  ['sci', 'Science'],
  ['sci_plus', 'Science Plus'],
  ['self_serve_future_plan', 'Future Plan'],
] as const) test(`plan presentation names ${raw} and preserves the raw type`, () => {
  const limits = mapRateLimits({ planType: raw, primary: null, secondary: null, credits: null } as unknown as CodexProtocol.v2.RateLimitSnapshot)
  assert.equal(limits.planType, raw)
  assert.equal(limits.planLabel, label)
})

test('a workspace monthly credit cap is a lane beside the plan windows, with its reset', () => {
  const limits = mapRateLimits({
    planType: 'team',
    primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_795_323_599 },
    secondary: { usedPercent: 82, windowDurationMins: 10_080, resetsAt: 1_795_808_003 },
    credits: null,
    individualLimit: { limit: '100', used: '100', remainingPercent: 0, resetsAt: 1_796_083_200 },
  } as unknown as CodexProtocol.v2.RateLimitSnapshot)
  assert.deepEqual(limits.windows?.map((window) => window.label), ['5-hour', 'Weekly', 'Monthly credits'])
  assert.deepEqual(limits.windows?.[2], { label: 'Monthly credits', usedPercent: 100, windowMinutes: null, resetsAt: 1_796_083_200_000, beyondPlan: true }, 'the cap is marked as spend past the plan, not a window of its own (#2564)')
})

test('no monthly credit cap, no extra lane', () => {
  const limits = mapRateLimits({ planType: 'plus', primary: null, secondary: null, credits: null, individualLimit: null } as unknown as CodexProtocol.v2.RateLimitSnapshot)
  assert.deepEqual(limits.windows, [])
})

test('a rolling update that leaves the cap out keeps the cap the last reading saw, until its reset', () => {
  const snapshot = (individualLimit: unknown) => mapRateLimits({
    planType: 'team',
    primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_795_323_599 },
    secondary: null,
    credits: null,
    individualLimit,
  } as unknown as CodexProtocol.v2.RateLimitSnapshot)
  const full = snapshot({ limit: '100', used: '100', remainingPercent: 0, resetsAt: 1_796_083_200 })
  const rolling = snapshot(null)
  const now = 1_795_000_000_000

  const kept = keepObservedCap(full, rolling, now)
  assert.deepEqual(kept.windows?.map((window) => window.label), ['5-hour', 'Monthly credits'], 'a sparse update does not clear the spent cap')
  assert.equal(kept.windows?.[1]?.usedPercent, 100)

  const fresh = snapshot({ limit: '100', used: '20', remainingPercent: 80, resetsAt: 1_796_083_200 })
  assert.equal(keepObservedCap(full, fresh, now), fresh, 'an update that carries the cap is taken as it is')
  assert.equal(keepObservedCap(null, rolling, now), rolling, 'nothing seen before, nothing kept')
  assert.equal(keepObservedCap(full, rolling, 1_796_083_200_000), rolling, 'a cap whose reset has passed is not carried on')
})

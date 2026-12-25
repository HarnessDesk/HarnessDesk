import assert from 'node:assert/strict'
import { test } from 'node:test'

import { accountBackAt, bindingLane, hitLimitOf, isBlocked, keptReading, laneRunsOutAt, markLanesResetSinceRead, markResetSinceRead, overageCovering, paceRankOf, resetSinceRead, runtimeId, usageIsFresh, usageStandingOf, type UsageLane, type UsageReport } from '../src/index.js'

const NOW = Date.UTC(2026, 10, 1, 12, 0)
const HOUR = 3_600_000

const lane = (over: Partial<UsageLane> = {}): UsageLane => ({
  id: 'session',
  label: 'Session',
  usedPercent: 10,
  windowMinutes: 300,
  resetsAt: NOW + 4 * HOUR,
  ...over,
})

const report = (over: Partial<UsageReport> = {}): UsageReport => ({
  runtime: 'claude' as UsageReport['runtime'],
  account: 'dev@example.com',
  plan: null,
  lanes: [lane()],
  credits: null,
  spend: null,
  reached: null,
  source: { kind: 'api', label: 'from the account' },
  fetchedAt: NOW,
  staleAfterMs: 600_000,
  error: null,
  ...over,
})

test('an account with room, burning slowly, is ready', () => {
  const standing = usageStandingOf(report(), NOW)
  assert.equal(standing.status, 'ready')
  assert.equal(standing.left, 90)
  assert.equal(standing.runsOutAt, null)
})

test('a failed refresh with no figures of its own is unknown', () => {
  const standing = usageStandingOf(report({ lanes: [], error: { message: 'no answer' } }), NOW)
  assert.equal(standing.status, 'unknown')
  assert.equal(keptReading(report({ lanes: [], error: { message: 'no answer' } })), false)
})

test('a failed refresh keeps the last good figures and their standing, dated when they were read (#2094)', () => {
  const kept = report({ lanes: [lane({ usedPercent: 38 })], fetchedAt: NOW - 25 * 60_000, error: { message: 'no answer' } })
  assert.equal(keptReading(kept), true)
  const standing = usageStandingOf(kept, NOW)
  assert.equal(standing.status, 'ready')
  assert.equal(standing.left, 62)
})

test('a kept reading never forecasts a run-out from figures it could not refresh', () => {
  // Fresh, this burn is Short; read before the refresh failed, the rate is not known, so it says only what is left.
  const burning = lane({ usedPercent: 60, resetsAt: NOW + 4 * HOUR })
  assert.equal(usageStandingOf(report({ lanes: [burning] }), NOW).status, 'short')
  const standing = usageStandingOf(report({ lanes: [burning], error: { message: 'no answer' } }), NOW)
  assert.equal(standing.status, 'ready')
  assert.equal(standing.runsOutAt, null)
})

test('a kept reading that was Out stops saying Out once its window has reset', () => {
  const out = report({ lanes: [lane({ id: 'weekly', usedPercent: 100, resetsAt: NOW + HOUR })] })
  assert.equal(usageStandingOf(out, NOW).status, 'out')
  assert.equal(usageStandingOf(out, NOW).backAt, NOW + HOUR)
  // The refresh after its reset fails, so the only figures are the ones read while it was out.
  const kept = { ...out, error: { message: 'no answer' } }
  const before = usageStandingOf(kept, NOW + HOUR / 2)
  assert.equal(before.status, 'out')
  assert.equal(before.backAt, NOW + HOUR)
  const after = usageStandingOf(kept, NOW + 2 * HOUR)
  assert.notEqual(after.status, 'out')
  assert.equal(after.status, 'unknown')
  assert.equal(after.backAt, null)
})

test('a kept balance is still a reading: a failed refresh of a prepaid account keeps its amount', () => {
  const kept = report({ lanes: [], credits: { remaining: 4.5, unit: 'USD', unlimited: false }, error: { message: 'no answer' } })
  assert.equal(keptReading(kept), true)
  assert.notEqual(usageStandingOf(kept, NOW).status, 'unknown')
})

test('a spent account-wide lane is out, and says when it is back', () => {
  const standing = usageStandingOf(report({ lanes: [lane({ usedPercent: 100 })] }), NOW)
  assert.equal(standing.status, 'out')
  assert.equal(standing.backAt, NOW + 4 * HOUR)
})

test('with two account-wide windows spent, it is back when the last of them resets', () => {
  const standing = usageStandingOf(
    report({
      lanes: [
        lane({ usedPercent: 100, resetsAt: NOW + 4 * HOUR }),
        lane({ id: 'weekly', label: 'Weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: NOW + HOUR }),
      ],
      reached: 'weekly',
    }),
    NOW,
  )
  assert.equal(standing.status, 'out')
  assert.equal(standing.backAt, NOW + 4 * HOUR)
})

test('with a monthly cap and a 5-hour window both spent, the cap that refills last binds', () => {
  const monthly = lane({ id: 'monthly-credits', label: 'Monthly credits', usedPercent: 100, windowMinutes: null, resetsAt: NOW + 200 * HOUR, beyondPlan: true })
  const lanes = [lane({ usedPercent: 100, resetsAt: NOW + 4 * HOUR }), lane({ id: 'weekly', label: 'Weekly', usedPercent: 82, windowMinutes: 10_080 }), monthly]
  assert.equal(bindingLane(lanes)?.id, 'monthly-credits')
  const standing = usageStandingOf(report({ lanes }), NOW)
  assert.equal(standing.status, 'out')
  assert.equal(standing.backAt, NOW + 200 * HOUR)
})

// #2564: a spent cap on credits past the plan did not stop turns while the plan's windows had room.
test('a spent cap on spend past the plan blocks nothing while every plan window has room', () => {
  const lanes = [
    lane({ usedPercent: 8, resetsAt: NOW + 4 * HOUR }),
    lane({ id: 'weekly', label: 'Weekly', usedPercent: 46, windowMinutes: 10_080, resetsAt: NOW + 24 * HOUR }),
    lane({ id: 'monthly-credits', label: 'Monthly credits', usedPercent: 100, windowMinutes: null, resetsAt: NOW + 200 * HOUR, beyondPlan: true }),
  ]
  assert.notEqual(bindingLane(lanes)?.id, 'monthly-credits')
  assert.equal(isBlocked({ lanes, reached: null }), false)
  const standing = usageStandingOf(report({ lanes }), NOW)
  assert.equal(standing.status, 'ready')
  assert.ok((standing.left ?? 0) > 0)
})

test('a cap on spend past the plan with room covers a spent plan window', () => {
  const lanes = [
    lane({ usedPercent: 100, resetsAt: NOW + 2 * HOUR }),
    lane({ id: 'weekly', label: 'Weekly', usedPercent: 40, windowMinutes: 10_080, resetsAt: NOW + 24 * HOUR }),
    lane({ id: 'monthly-credits', label: 'Monthly credits', usedPercent: 30, windowMinutes: null, resetsAt: NOW + 200 * HOUR, beyondPlan: true }),
  ]
  assert.equal(bindingLane(lanes)?.id, 'monthly-credits')
  assert.equal(isBlocked({ lanes, reached: null }), false)
  assert.notEqual(usageStandingOf(report({ lanes }), NOW).status, 'out')
})

test('a cap on spend past the plan still binds when it is the only lane there is', () => {
  const lanes = [lane({ id: 'monthly-credits', label: 'Monthly credits', usedPercent: 100, windowMinutes: null, resetsAt: NOW + 200 * HOUR, beyondPlan: true })]
  assert.equal(isBlocked({ lanes, reached: null }), true)
  assert.equal(usageStandingOf(report({ lanes }), NOW).status, 'out')
})

test('spent windows with no reset still bind by their length', () => {
  const lanes = [lane({ usedPercent: 100, resetsAt: null }), lane({ id: 'weekly', label: 'Weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: null })]
  assert.equal(bindingLane(lanes)?.id, 'weekly')
})

test('a spent window that gives no reset leaves the account without a Back time', () => {
  const standing = usageStandingOf(
    report({ lanes: [lane({ usedPercent: 100 }), lane({ id: 'weekly', label: 'Weekly', usedPercent: 100, resetsAt: null })] }),
    NOW,
  )
  assert.equal(standing.status, 'out')
  assert.equal(standing.backAt, null)
})

test('a reached limit no lane explains withholds the Back time, even beside a spent window', () => {
  const standing = usageStandingOf(report({ lanes: [lane({ usedPercent: 100 })], reached: 'spend_limit_reached' }), NOW)
  assert.equal(standing.status, 'out')
  assert.equal(standing.backAt, null)
})

test('with every model spent, it is back when the first of them resets', () => {
  const standing = usageStandingOf(
    report({
      lanes: [
        lane({ id: 'opus', label: 'Opus', scope: 'Opus', usedPercent: 100, resetsAt: NOW + 3 * HOUR }),
        lane({ id: 'sonnet', label: 'Sonnet', scope: 'Sonnet', usedPercent: 100, resetsAt: NOW + HOUR }),
      ],
    }),
    NOW,
  )
  assert.equal(standing.status, 'out')
  assert.equal(standing.backAt, NOW + HOUR)
})

test('a reached limit that names no lane is out, but borrows no reset from a healthy lane', () => {
  const standing = usageStandingOf(report({ reached: 'spend_limit_reached' }), NOW)
  assert.equal(standing.status, 'out')
  assert.equal(standing.backAt, null)
})

test('a spent model is not a spent account', () => {
  const standing = usageStandingOf(
    report({ lanes: [lane(), lane({ id: 'opus', label: 'Weekly', scope: 'Opus', usedPercent: 100, windowMinutes: 10_080 })] }),
    NOW,
  )
  assert.equal(standing.status, 'ready')
  assert.equal(standing.scopedOut?.id, 'opus')
})

test('a kept reading still names the model it last read as spent', () => {
  const standing = usageStandingOf(
    report({
      lanes: [lane(), lane({ id: 'opus', label: 'Weekly', scope: 'Opus', usedPercent: 100, windowMinutes: 10_080 })],
      error: { message: 'no answer' },
    }),
    NOW,
  )
  assert.equal(standing.status, 'ready')
  assert.equal(standing.scopedOut?.id, 'opus')
})

test('a rate that empties the window before its reset is short, with the time', () => {
  // One hour into a five-hour window with 60% gone: empty in 40 minutes.
  const burning = lane({ usedPercent: 60, resetsAt: NOW + 4 * HOUR })
  const standing = usageStandingOf(report({ lanes: [burning] }), NOW)
  assert.equal(standing.status, 'short')
  assert.equal(standing.runsOutAt, laneRunsOutAt(burning, NOW))
  assert.ok(standing.runsOutAt !== null && standing.runsOutAt - NOW === 40 * 60_000)
})

test('a weekly that runs out before its reset is short behind a healthy session, and is the lane named', () => {
  // A day before the weekly reset with 90% gone: it empties in about 2.3 hours.
  const weekly = lane({ id: 'weekly', label: 'Weekly', usedPercent: 90, windowMinutes: 10_080, resetsAt: NOW + 24 * HOUR })
  const standing = usageStandingOf(report({ lanes: [lane(), weekly] }), NOW)
  assert.equal(standing.status, 'short')
  assert.equal(standing.lane?.id, 'weekly')
  assert.equal(standing.left, 10)
  assert.equal(standing.runsOutAt, laneRunsOutAt(weekly, NOW))
})

test('when every model is spent the account is out, not one model out', () => {
  const scoped = (id: string) => lane({ id, label: id, scope: id, usedPercent: 100 })
  const standing = usageStandingOf(report({ lanes: [scoped('opus'), scoped('sonnet')] }), NOW)
  assert.equal(standing.status, 'out')
  assert.equal(standing.scopedOut, null)
})

test('a window too new to extrapolate is not short', () => {
  const fresh = lane({ usedPercent: 4, resetsAt: NOW + 5 * HOUR - 60_000 })
  assert.equal(laneRunsOutAt(fresh, NOW), null)
  assert.equal(usageStandingOf(report({ lanes: [fresh] }), NOW).status, 'ready')
})

test('a low weekly behind a healthy session is low', () => {
  const standing = usageStandingOf(
    report({
      lanes: [
        lane({ resetsAt: NOW + 4.5 * HOUR }),
        lane({ id: 'weekly', label: 'Weekly', usedPercent: 85, windowMinutes: 10_080, resetsAt: NOW + 160 * HOUR }),
      ],
    }),
    NOW,
  )
  assert.equal(standing.status, 'low')
  // It says the window that is low, not the healthy Session in front of it.
  assert.equal(standing.lane?.id, 'weekly')
  assert.equal(standing.left, 15)
})

test('a balance below zero is overdrawn; at zero it is out; above it is ready', () => {
  const credits = (remaining: number): UsageReport['credits'] => ({ remaining, unit: 'USD' })
  assert.equal(usageStandingOf(report({ lanes: [], credits: credits(-2.15) }), NOW).status, 'overdrawn')
  // A source that also says the credits limit was reached is still a debt, not a reset to wait for.
  assert.equal(usageStandingOf(report({ lanes: [], credits: credits(-0.016), reached: 'credits' }), NOW).status, 'overdrawn')
  assert.equal(usageStandingOf(report({ lanes: [], credits: credits(0) }), NOW).status, 'out')
  assert.equal(usageStandingOf(report({ lanes: [], credits: credits(8.8) }), NOW).status, 'ready')
})

test('a balance beside a measured plan lane does not decide the standing', () => {
  const standing = usageStandingOf(report({ credits: { remaining: -1, unit: 'USD' } }), NOW)
  assert.equal(standing.status, 'ready')
})

test('a debt beside a healthy key limit is overdrawn when the source says the credits are what it hit', () => {
  const standing = usageStandingOf(report({ credits: { remaining: -0.4, unit: 'USD' }, reached: 'credits' }), NOW)
  // Plans reads the same report as Overdrawn; the card and the phone must not say Out.
  assert.equal(standing.status, 'overdrawn')
  assert.equal(standing.backAt, null)
})

test('the scoped model the source reached is the one named out, ahead of an earlier spent one', () => {
  const standing = usageStandingOf(
    report({
      lanes: [
        lane(),
        lane({ id: 'sonnet', label: 'Weekly', scope: 'Sonnet', usedPercent: 100, windowMinutes: 10_080 }),
        lane({ id: 'opus', label: 'Weekly', scope: 'Opus', usedPercent: 100, windowMinutes: 10_080 }),
      ],
      reached: 'opus',
    }),
    NOW,
  )
  assert.equal(standing.status, 'ready')
  assert.equal(standing.scopedOut?.id, 'opus')
})

test('a standing the balance decided carries no lane figure or reset beside it', () => {
  for (const remaining of [-0.4, 0]) {
    const standing = usageStandingOf(report({ credits: { remaining, unit: 'USD' }, reached: 'credits' }), NOW)
    assert.equal(standing.status, remaining < 0 ? 'overdrawn' : 'out')
    assert.equal(standing.lane, null)
    assert.equal(standing.left, null)
  }
})

test('a spent allowance with overage room on top binds on the overage and does not block (#2319)', () => {
  const requests = lane({ id: 'requests', usedPercent: 100, windowMinutes: null, layer: 'plan' })
  const overage = lane({ id: 'overage', usedPercent: 5.6, windowMinutes: null, layer: 'overage' })
  assert.equal(overageCovering(requests, [requests, overage]), overage)
  assert.equal(bindingLane([requests, overage])?.id, 'overage')
  assert.equal(isBlocked({ lanes: [requests, overage], reached: 'requests' }), false)
  const standing = usageStandingOf(report({ lanes: [requests, overage], reached: 'requests' }), NOW)
  assert.equal(standing.status, 'ready')
  assert.equal(standing.lane, overage)
  assert.equal(standing.left, 94)
  // Spent overage, or overage of another scope, covers nothing.
  const spentOverage = { ...overage, usedPercent: 100 }
  assert.equal(overageCovering(requests, [requests, spentOverage]), null)
  assert.equal(isBlocked({ lanes: [requests, spentOverage], reached: 'requests' }), true)
  assert.equal(overageCovering(requests, [requests, { ...overage, scope: { kind: 'model', ids: ['m'], label: 'M' } as never }]), null)
  // Overage never covers itself or another overage lane.
  assert.equal(overageCovering(overage, [requests, overage]), null)
})

test('covered allowances do not supply low or short standing; the overage can still run low', () => {
  const requests = lane({ id: 'requests', usedPercent: 90, layer: 'plan', severity: 'warning' })
  const overage = lane({ id: 'overage', usedPercent: 10, windowMinutes: null, layer: 'overage' })
  assert.equal(usageStandingOf(report({ lanes: [requests, overage] }), NOW).status, 'ready')
  const lowOverage = { ...overage, usedPercent: 90 }
  const standing = usageStandingOf(report({ lanes: [requests, lowOverage] }), NOW)
  assert.equal(standing.status, 'low')
  assert.equal(standing.lane, lowOverage)
  assert.equal(standing.left, 10)
})

test('a reading whose window refilled since it was read is marked once and stands Unknown, never Ready (owner, 2026-12-09)', () => {
  const DAY = 86_400_000
  const read = 1_000 * DAY
  const report: UsageReport = {
    runtime: runtimeId('alpha'), account: null, plan: 'Max', lanes: [
      { id: 'weekly', label: 'Weekly', usedPercent: 3, windowMinutes: 10_080, resetsAt: read + 6 * DAY },
      { id: 'monthly', label: 'Monthly', usedPercent: 40, windowMinutes: 43_200, resetsAt: read + 20 * DAY },
    ], credits: null, spend: null, reached: null, source: { kind: 'file', label: 'from its own cache' },
    fetchedAt: read, staleAfterMs: 120_000, error: null,
  }
  assert.equal(resetSinceRead(report, read + 5 * DAY), false)
  assert.equal(markResetSinceRead(report, read + 5 * DAY), report, 'old but inside its window: unchanged')
  const marked = markResetSinceRead(report, read + 7 * DAY)
  assert.equal(marked.stale, undefined, 'the Monthly is still inside its window: the report as a whole is current')
  assert.equal(marked.lanes[0]?.usageKnown, false)
  assert.equal(marked.lanes[0]?.resetSinceRead, true)
  assert.equal(marked.lanes[1]?.usageKnown, undefined, 'a window still inside its cycle keeps its figure')
  assert.equal(usageStandingOf(marked, read + 7 * DAY).lane?.id, 'monthly')
  const whole = markResetSinceRead(report, read + 21 * DAY)
  assert.equal(whole.stale, 'reset', 'no window is still inside the cycle it was read in')
  assert.equal(usageStandingOf(whole, read + 21 * DAY).status, 'unknown')
  assert.equal(usageStandingOf(report, read + 7 * DAY).status, 'ready', 'the standing reads the host\'s mark, not the clock')
  assert.deepEqual(markResetSinceRead(whole, read + 21 * DAY), whole, 'idempotent')
  assert.equal(markResetSinceRead({ ...whole, fetchedAt: read + 21 * DAY }, read + 21 * DAY).stale, undefined, 'a newer read takes the mark off')
  assert.equal(resetSinceRead({ ...report, fetchedAt: read + 7 * DAY }, read + 7 * DAY), false, 'read after its reset: current')
})

test('a short window that refilled costs only its own figure: the Weekly still inside its window decides (review, 2026-12-09)', () => {
  const HOUR = 3_600_000
  const read = 1_000 * HOUR
  const report: UsageReport = {
    runtime: runtimeId('alpha'), account: null, plan: 'Max', lanes: [
      { id: 'session', label: 'Session', usedPercent: 100, windowMinutes: 300, resetsAt: read + 2 * HOUR, severity: 'critical' },
      { id: 'weekly', label: 'Weekly', usedPercent: 30, windowMinutes: 10_080, resetsAt: read + 72 * HOUR },
    ], credits: null, spend: null, reached: 'session', source: { kind: 'file', label: 'from its own cache' },
    fetchedAt: read, staleAfterMs: 120_000, error: null,
  }
  const now = read + 3 * HOUR
  assert.equal(usageStandingOf(report, now).status, 'out', 'unmarked, the spent Session still says Out')
  const marked = markResetSinceRead(report, now)
  assert.equal(marked.stale, undefined)
  assert.equal(marked.reached, null, 'a limit hit in a window that has since refilled is not hit now')
  assert.deepEqual(marked.lanes.map(lane => [lane.id, lane.usageKnown, lane.resetSinceRead ?? false, lane.severity ?? null]),
    [['session', false, true, null], ['weekly', undefined, false, null]])
  const standing = usageStandingOf(marked, now)
  assert.equal(standing.status, 'ready', 'the Weekly has 70% left and decides')
  assert.equal(standing.lane?.id, 'weekly')
  assert.equal(standing.left, 70)
})

test('taking a refill mark off removes only what the mark added: a source\'s own "no figure" stays', () => {
  const HOUR = 3_600_000, read = 1_000 * HOUR
  const lanes: UsageLane[] = [
    { id: 'session', label: 'Session', usedPercent: 0, windowMinutes: 300, resetsAt: read + 2 * HOUR, usageKnown: false },
    { id: 'weekly', label: 'Weekly', usedPercent: 30, windowMinutes: 10_080, resetsAt: read + 2 * HOUR },
  ]
  const marked = markLanesResetSinceRead(lanes, read, read + 3 * HOUR)
  assert.deepEqual(marked.map(lane => [lane.id, lane.usageKnown, lane.resetSinceRead ?? false]), [['session', false, true], ['weekly', false, true]])
  // The clock no longer supports the mark (it was read back to before the reset): the mark comes off.
  const unmarked = markLanesResetSinceRead(marked, read, read + HOUR)
  assert.deepEqual(unmarked.map(lane => [lane.id, lane.usageKnown, lane.resetSinceRead ?? false, Object.hasOwn(lane, 'unknownBeforeReset')]),
    [['session', false, false, false], ['weekly', undefined, false, false]])
})

test('a read time ahead of the clock is an unknown age: a passed reset still marks the lane (review, 2026-12-09)', () => {
  const DAY = 86_400_000
  const now = 1_000 * DAY
  const report: UsageReport = {
    runtime: runtimeId('alpha'), account: null, plan: null, lanes: [
      { id: 'weekly', label: 'Weekly', usedPercent: 3, windowMinutes: 10_080, resetsAt: now - DAY },
    ], credits: null, spend: null, reached: null, source: { kind: 'file', label: 'from its own cache' },
    fetchedAt: now + DAY, staleAfterMs: 120_000, error: null,
  }
  assert.equal(resetSinceRead(report, now), true)
  assert.equal(markResetSinceRead(report, now).stale, 'reset')
})

const inactiveModel = lane({ id: 'weekly:fable', label: 'Weekly', scope: 'Fable', usedPercent: 100, windowMinutes: 10_080, resetsAt: NOW + 90 * HOUR, severity: 'critical', inactive: true })

test('a model\'s limit that is not in force is shown as spent and decides nothing about the account', () => {
  const one = report({ lanes: [inactiveModel, lane()] })
  assert.equal(bindingLane(one.lanes)?.id, 'session')
  assert.equal(isBlocked(one), false)
  const standing = usageStandingOf(one, NOW)
  assert.equal(standing.status, 'ready')
  assert.equal(standing.scopedOut?.scope, 'Fable', 'the card may still say that this model is out')
  assert.equal(hitLimitOf(one.lanes), null)
  // Alone it is no reading of the account, spent or not.
  assert.equal(bindingLane([inactiveModel]), null)
  assert.equal(isBlocked({ lanes: [inactiveModel], reached: null }), false)
})

test('of several limits that were hit, the one that holds the account is named', () => {
  const hit = (over: Partial<UsageLane>): UsageLane => lane({ usedPercent: 100, severity: 'critical', ...over })
  const session = hit({ resetsAt: NOW + 2 * HOUR })
  const weekly = hit({ id: 'weekly', windowMinutes: 10_080, resetsAt: NOW + 70 * HOUR })
  const model = hit({ id: 'weekly:fable', scope: 'Fable', windowMinutes: 10_080, resetsAt: NOW + 90 * HOUR })
  assert.equal(hitLimitOf([model, session, weekly]), 'weekly', 'the last of the account\'s own to refill')
  assert.equal(hitLimitOf([model, session]), 'session', 'the account\'s own before a model\'s')
  assert.equal(hitLimitOf([model, lane()]), 'weekly:fable')
  assert.equal(hitLimitOf([lane({ usedPercent: 100 }), inactiveModel]), null, 'a spent lane its source does not call critical is no hit')
})

test('a model\'s limit that is not in force does not make the account\'s reading old when it refills', () => {
  const refilled = { ...inactiveModel, resetsAt: NOW - 10_000 }
  const weekly = lane({ id: 'weekly', usedPercent: 96, windowMinutes: 10_080, resetsAt: NOW + 100 * HOUR })
  const one = report({ lanes: [lane(), weekly, refilled], fetchedAt: NOW - 30_000 })
  assert.equal(usageIsFresh(one, NOW), true)
  const marked = markResetSinceRead(one, NOW)
  assert.equal(marked.lanes[2]?.resetSinceRead, true, 'its own figure is still the last cycle\'s')
  assert.equal(usageStandingOf(marked, NOW).status, 'short')
  assert.equal(usageStandingOf(marked, NOW).lane?.id, 'weekly')
  assert.equal(usageIsFresh({ ...one, lanes: [{ ...refilled, inactive: undefined }] }, NOW), false, 'one in force does')
})

test('an account that is out is back when the last limit that keeps it out refills, whichever one its source names', () => {
  const session = lane({ usedPercent: 100, severity: 'critical', resetsAt: NOW + 2 * HOUR })
  const weekly = lane({ id: 'weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: NOW + 70 * HOUR })
  const back = (lanes: readonly UsageLane[], reached: string | null = null) => accountBackAt({ lanes, reached })
  assert.equal(back([session, weekly], 'session'), NOW + 70 * HOUR)
  assert.equal(back([session], 'session'), NOW + 2 * HOUR)
  assert.equal(back([lane()], 'spend_limit_reached'), null, 'a healthy window does not say when the money is back')
  assert.equal(back([weekly], 'spend_limit_reached'), null, 'nor does a spent one')
  // One agent's word for a limit says only that one was reached. The spent ones among its figures say which.
  assert.equal(back([session, lane({ id: 'weekly', usedPercent: 60, windowMinutes: 10_080, resetsAt: NOW + 70 * HOUR })], 'rate_limit_reached'), NOW + 2 * HOUR)
  assert.equal(back([session, weekly], 'rate_limit_reached'), NOW + 70 * HOUR)
  assert.equal(back([{ ...session, resetsAt: null }, weekly], 'rate_limit_reached'), null)
  assert.equal(back([lane()], 'rate_limit_reached'), null, 'with nothing spent among them, nothing says when it is back')
  assert.equal(back([lane(), { ...inactiveModel, inactive: undefined }], 'rate_limit_reached'), null, 'nor does one model that is out')
  assert.equal(back([lane(), { ...inactiveModel, inactive: undefined }], 'weekly:fable'), null, 'the account is not out')
  assert.equal(back([{ ...session, resetsAt: null }, weekly], 'session'), null, 'one that gives no time leaves none to wait for')
  // With only models reported, the first one back is enough, and one that gives no time does not hide it.
  const model = (id: string, resetsAt: number | null) => lane({ id, scope: id, usedPercent: 100, resetsAt })
  assert.equal(back([model('a', NOW + 9 * HOUR), model('b', NOW + 3 * HOUR), model('c', null)]), NOW + 3 * HOUR)
  // A window whose overrun something else pays for keeps nobody out.
  const cap = (usedPercent: number) => lane({ id: 'cap', beyondPlan: true, windowMinutes: null, resetsAt: NOW + 400 * HOUR, usedPercent })
  assert.equal(back([session, cap(20)]), null)
  assert.equal(back([session, cap(100)]), NOW + 400 * HOUR)
})

test('the card, and the order of accounts, use that same time', () => {
  const session = lane({ usedPercent: 100, severity: 'critical', resetsAt: null })
  const weekly = lane({ id: 'weekly', usedPercent: 100, windowMinutes: 10_080, resetsAt: NOW - HOUR })
  // Read after the weekly's reset had passed: it says nothing of the session, which still keeps the account out.
  const one = report({ lanes: [session, weekly], reached: 'session', fetchedAt: NOW - 1_000 })
  assert.deepEqual([usageStandingOf(one, NOW).status, usageStandingOf(one, NOW).backAt], ['out', null])
  assert.deepEqual(paceRankOf([one], NOW), { tier: 3, resetsAt: null })
  assert.equal(paceRankOf([{ ...one, lanes: [{ ...session, resetsAt: NOW - 1 }, weekly] }], NOW).tier, 1)
})

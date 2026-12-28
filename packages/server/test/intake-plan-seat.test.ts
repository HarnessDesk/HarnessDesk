import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { FlowExecution, GoalView, RateLimits, TriggerArmPreview, TriggerGoalStatus, TriggerHistoryPage, UsageLane } from '@harnessdesk/protocol'

import type { UsageSample } from '../src/ledger/insight.js'
import type { FakeRuntime } from './fixtures/fake-runtime.js'
import { intakeDesk, until } from './fixtures/intake-host.js'

/*
 * An unattended scheduled run on a Seat its plan pays for (#2468). Its cost is
 * never known in dollars, so what may stop it is the plan's own allowance and
 * the run's rounds and hours. With the plan unread, used up, or no plan at
 * all, a missing figure still stops the Goal.
 */

const E2E = { timeout: 120_000 } as const
const TRIGGERS = `- id: sweep
  on: schedule
  every: 60
  opens: { flow: review-pr }
`
const HOUR = 3_600_000
const lane = (over: Partial<UsageLane> = {}): UsageLane => ({ id: 'session', label: '5-hour', usedPercent: 30, windowMinutes: 300, resetsAt: Date.now() + HOUR, ...over })

const priceless = (session: string, project: string, at: number): UsageSample => ({
  key: `k:${session}`, source: { id: 'corpus', kind: 'corpus', label: 'Recorded usage', observedAt: at, checkedAt: at, stale: false, problem: null },
  runtime: 'fake', sessionId: session, turnId: null, requestId: null, project, model: 'model-a', from: at - 1, to: at, scope: 'session', includesChildren: null,
  input: { value: 10, quality: 'exact' }, output: { value: 10, quality: 'exact' }, cacheRead: { value: 0, quality: 'exact' }, cacheWrite: { value: 0, quality: 'exact' },
  usd: { value: null, quality: 'unknown' }, moneyBasis: 'unknown',
})

/** One armed hourly schedule whose slot came due, with its Seat's cost read and never in dollars. */
const sweep = async (t: TestContext, limits: RateLimits, scopedStop?: { readonly prefer: string; readonly lane: UsageLane }) => {
  let runtime: FakeRuntime | null = null
  let project = ''
  const d = await intakeDesk({
    triggers: TRIGGERS,
    ...(scopedStop ? { prefer: scopedStop.prefer } : {}),
    usage: () => [...runtime?.sessions.keys() ?? []].map((id) => {
      const sample = priceless(String(id), project, d.clocks.wall)
      return scopedStop && !limits.billing ? { ...sample, usd: { value: 0, quality: 'exact' }, moneyBasis: 'vendorMetered' } : sample
    }),
    before: (one) => { runtime = one; one.getRateLimits = async () => limits },
  })
  t.after(() => d.stop())
  project = d.repo.dir
  const preview = await d.host.call('trigger/preview', { root: project, id: 'sweep' }) as TriggerArmPreview
  assert.deepEqual(preview.problems, [])
  await d.host.call('trigger/arm', { root: project, id: 'sweep', token: preview.token! })
  d.clocks.advance(HOUR)
  await d.host.intakePlane.tick()
  const goal = await until(async () => (await d.host.call('goal/list', {}) as readonly GoalView[]).find((one) => one.goal.origin.kind === 'trigger')?.goal.id, 'the slot’s Goal')
  const read = async (): Promise<FlowExecution | null> => {
    const history = await d.host.call('trigger/history', { root: project, id: 'sweep' }) as TriggerHistoryPage
    const id = history.items[0]?.run
    return id ? await d.host.call('flow/execution', { run: id }) as FlowExecution : null
  }
  // The pass that admits a slot does not wait for its Seat, so the Seat is waited for here.
  await until(async () => (await read())?.rounds[0]?.seats.length === 1 || null, 'its Seat')
  if (scopedStop) {
    d.runtime.getRateLimits = async () => ({ ...limits, lanes: [...limits.lanes ?? [], scopedStop.lane], reached: scopedStop.lane.id })
    await d.host.call('usage/refresh', { runtime: d.runtime.info.id })
  }
  // Two more passes of the meters and the sweep, as the timers make while its first turn runs.
  for (let pass = 0; pass < 2; pass += 1) { d.clocks.advance(30_000); await d.host.intakePlane.tick() }
  const run = (await read())!
  const status = await d.host.call('trigger/goal', { goal }) as TriggerGoalStatus
  return { d, preview, run, status, goal }
}

test('a scheduled Seat keeps running when another model reaches its limit', E2E, async (t) => {
  const s = await sweep(t, { lanes: [lane()] }, {
    prefer: 'fake=fake-2', lane: lane({ id: 'weekly:fake-1', scope: 'Fake One', usedPercent: 100 }),
  })
  assert.deepEqual([s.run.state, s.run.reason, s.status.budget?.stop ?? null], ['running', null, null])

  for (const scope of ['Fake Two', 'Unknown model', undefined]) {
    const spent = lane({ id: 'weekly', usedPercent: 100, ...(scope ? { scope } : {}) })
    s.d.runtime.getRateLimits = async () => ({ lanes: [lane(), spent], reached: spent.id })
    await s.d.host.call('usage/refresh', { runtime: s.d.runtime.info.id })
    const verdict = await s.d.host.intakePlane.beforeDispatch(s.goal)
    assert.deepEqual(verdict, { ok: false, reason: 'out of budget', detail: 'Out of budget: this plan has no allowance left.' })
  }
})

test('a scheduled Seat with no dollar reading can still use its plan when another model spends its own window', E2E, async (t) => {
  const s = await sweep(t, { billing: { kinds: ['windows'] }, lanes: [lane()] }, {
    prefer: 'fake', lane: lane({ id: 'weekly:fake-2', scope: 'Fake Two', usedPercent: 100 }),
  })
  assert.deepEqual([s.run.state, s.run.reason, s.status.budget?.stop ?? null], ['running', null, null])
  assert.equal(s.status.budget?.spentMicros, null)
})

test('a scheduled run on a plan-billed Seat goes on while its plan has room, though its cost has no figure', E2E, async (t) => {
  const s = await sweep(t, { billing: { kinds: ['windows'] }, lanes: [lane()] })
  assert.deepEqual([s.run.state, s.run.reason, s.status.budget?.stop ?? null], ['running', null, null])
  assert.equal(s.status.budget?.spentMicros, null, 'the missing figure is never read as zero')
  assert.equal(s.status.budget?.planBilled, true)
  assert.equal(s.preview.planBilled?.every, true, 'the arming review says which seats a plan pays for')
  assert.equal(s.preview.planBilled?.names.length, 1)

  // Its hours still end it.
  s.d.clocks.advance(5 * HOUR)
  await s.d.host.intakePlane.tick()
  const status = await s.d.host.call('trigger/goal', { goal: s.goal }) as TriggerGoalStatus
  assert.match(status.budget?.stop?.detail ?? '', /^Timed out/)
})

for (const [what, limits, reason] of [
  ['paid from a balance', { hasCredits: true, balance: 42 }, /^Spend is unknown\. Check usage before continuing this Goal\. This session reported no cost in dollars\.$/],
  ['whose plan could not be read', { billing: { kinds: ['windows'] }, lanes: [lane({ usageKnown: false })] }, /^Spend is unknown\. .*billed by its plan, and what is left of the plan could not be read\.$/],
  ['whose plan is used up and runs on extra spend', { billing: { kinds: ['allowance', 'metered'] },
    lanes: [lane({ layer: 'plan', usedPercent: 100 }), lane({ id: 'extra', layer: 'overage', usedPercent: 5 })] }, /^Spend is unknown\. .*its work is billed on top of the plan\.$/],
] as const) test(`a scheduled run on a Seat ${what} still stops when its cost has no figure`, E2E, async (t) => {
  const s = await sweep(t, limits)
  assert.notEqual(s.run.state, 'running')
  assert.match(s.run.reason ?? '', reason)
})

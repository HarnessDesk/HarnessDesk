import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runtimeId, type UsageBilling, type UsageLane, type UsageReport } from '@harnessdesk/protocol'
import { planReadAtOf, planStandingOf } from '../src/usage/plan-standing.js'

const NOW = 1_800_000_000_000
const lane = (over: Partial<UsageLane> = {}): UsageLane => ({ id: 'session', label: '5-hour', usedPercent: 40, windowMinutes: 300, resetsAt: NOW + 3_600_000, ...over })
const report = (kinds: UsageBilling['kinds'] | null, lanes: readonly UsageLane[], over: Partial<UsageReport> = {}): UsageReport => ({
  runtime: runtimeId('fake'), account: null, plan: null, lanes, credits: null, spend: null, reached: null,
  source: { kind: 'runtime', label: 'test' }, fetchedAt: NOW - 1000, staleAfterMs: 60_000, error: null,
  ...(kinds ? { billing: { kinds } } : {}), ...over,
})
const of = (one: UsageReport | null): string => planStandingOf(one, NOW)

test('a plan covers work only while one of its windows is read, current and not used up', () => {
  assert.equal(of(report(['windows'], [lane()])), 'covered')
  assert.equal(of(report(['windows', 'balance'], [lane()])), 'covered', 'credits beside a plan leave it a plan')
  assert.equal(of(report(['allowance', 'metered'], [lane({ layer: 'plan', unit: 'usd' }), lane({ id: 'extra', layer: 'overage', usedPercent: 0 })])), 'covered')
  assert.equal(of(report(['windows'], [lane({ usageKnown: false }), lane({ id: 'weekly', usedPercent: 9 })])), 'covered', 'a window that refilled since is not the only one read')
})

test('a window that is unread, out of date or known only for one model covers nothing', () => {
  assert.equal(of(report(['windows'], [lane({ usageKnown: false })])), 'unread')
  assert.equal(of(report(['windows'], [lane()], { fetchedAt: NOW - 60_001 })), 'unread')
  assert.equal(of(report(['windows'], [lane()], { error: { message: 'Usage refresh failed.' } })), 'unread', 'figures kept from before a failed read')
  assert.equal(of(report(['windows'], [lane({ usageKnown: false }), lane({ id: 'extra-usage', usedPercent: 5 })])), 'unread', 'extra use is money on top, not a window')
  assert.equal(of(report(['windows'], [lane({ usageKnown: false }), lane({ id: 'model', scope: 'Large' })])), 'unread')
})

test('a used-up plan is past itself, whatever extra room pays for the rest', () => {
  assert.equal(of(report(['windows'], [lane({ usedPercent: 100 })])), 'past')
  assert.equal(of(report(['allowance', 'metered'], [lane({ layer: 'plan', usedPercent: 100 }), lane({ id: 'extra', layer: 'overage', usedPercent: 5 })])), 'past')
  assert.equal(of(report(['windows'], [lane()], { reached: 'session' })), 'past')
  assert.equal(of(report(['windows'], [lane(), lane({ id: 'cap', beyondPlan: true, usedPercent: 100 })])), 'covered', 'a cap on extra spend is not a plan window')
})

test('a scoped window only proves plan coverage for the model it names', () => {
  const catalogue = [
    { id: 'large', displayName: 'Large', reasoningLevels: [], supportsImages: false },
    { id: 'small', displayName: 'Small', reasoningLevels: [], supportsImages: false },
  ]
  const large = lane({ id: 'large', scope: 'Large' })
  const small = lane({ id: 'small', scope: 'Small', usedPercent: 100 })
  const standing = (lanes: UsageLane[]) => planStandingOf(report(['windows'], lanes), NOW, { model: 'large', catalogue })
  assert.equal(standing([large, small]), 'covered')
  assert.equal(standing([small]), 'unread')
  assert.equal(standing([large, { ...small, scope: 'Unknown' }]), 'past')
})

test('an account not known to be billed by a plan is never read as one', () => {
  assert.equal(of(null), 'none')
  assert.equal(of(report(null, [lane()])), 'none', 'no declared shape is no answer')
  assert.equal(of(report(['balance'], [])), 'none')
  assert.equal(of(report(['metered'], [lane({ layer: 'plan' })])), 'none', 'a key’s own limit is not a plan')
  assert.equal(of(report(['windows'], [])), 'none')
  assert.equal(of(report(['windows'], [lane({ placeholder: true })])), 'none')
})

test('only a reading that says who pays is one work is judged on', () => {
  assert.equal(planReadAtOf(report(['windows'], [lane()], { fetchedAt: NOW - 0.5 })), NOW, 'a whole number, as the journal keeps it')
  assert.equal(planReadAtOf(report(['balance'], [])), NOW - 1000)
  for (const [what, one] of [['nothing read', null], ['an agent that was not up', report(null, [])], ['no windows', report(['windows'], [])],
    ['a failed read', report(['windows'], [lane()], { error: { message: 'Usage refresh failed.' } })]] as const) assert.equal(planReadAtOf(one), null, what)
})

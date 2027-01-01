import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CARRY_ON_PREFERENCE,
  DEFAULT_CARRY_ON,
  carryOnFor,
  carryOnMarker,
  carryOnMarkerLine,
  carryOnModelText,
  carryOnPolicyOf,
  parseClientMessage,
  ValidationError,
  type HostParams,
} from '../src/index.js'

const request = (method: string, params: unknown) => parseClientMessage({ id: 1, method, params })

test('the carry-on rule defaults to ask, with other agents allowed', () => {
  assert.deepEqual(carryOnPolicyOf(undefined), { onLimit: 'ask', otherAgents: true })
  assert.deepEqual(carryOnPolicyOf({}), DEFAULT_CARRY_ON)
  assert.deepEqual(carryOnPolicyOf({ [CARRY_ON_PREFERENCE]: 'switch' }), DEFAULT_CARRY_ON, 'a malformed value is the default')
  assert.deepEqual(carryOnPolicyOf({ [CARRY_ON_PREFERENCE]: { onLimit: 'later', otherAgents: 'yes' } }), DEFAULT_CARRY_ON, 'unknown fields read as their defaults')
  assert.deepEqual(carryOnPolicyOf({ [CARRY_ON_PREFERENCE]: { onLimit: 'wait', otherAgents: false } }), { onLimit: 'wait', otherAgents: false })
  assert.deepEqual(carryOnPolicyOf({ [CARRY_ON_PREFERENCE]: { onLimit: 'switch', otherAgents: false } }), { onLimit: 'ask', otherAgents: false },
    'the old rule that switched accounts by itself reads as asking')
})

test("an agent's own whenOut wins over the desk rule, and absent follows it", () => {
  const desk = { onLimit: 'ask' as const, otherAgents: true }
  assert.deepEqual(carryOnFor(desk, { whenOut: 'handoff' }), { choice: 'handoff', from: 'agent' })
  assert.deepEqual(carryOnFor(desk, { whenOut: 'wait' }), { choice: 'wait', from: 'agent' })
  assert.deepEqual(carryOnFor(desk, { whenOut: 'ask' }), { choice: 'ask', from: 'agent' })
  assert.deepEqual(carryOnFor({ onLimit: 'handoff', otherAgents: true }, {}), { choice: 'handoff', from: 'desk' })
  assert.deepEqual(carryOnFor({ onLimit: 'handoff', otherAgents: false }, {}), { choice: 'ask', from: 'desk' }, 'no other agent is allowed, so it asks')
  assert.deepEqual(carryOnFor(desk, undefined), { choice: 'ask', from: 'desk' })
  assert.deepEqual(carryOnFor(desk, { whenOut: 'sometimes' }), { choice: 'ask', from: 'desk' }, 'an unknown stored value is absent')
})

test('app/state/set accepts the carry-on rule whole and refuses anything else', () => {
  assert.doesNotThrow(() => request('app/state/set', { patch: { [CARRY_ON_PREFERENCE]: { onLimit: 'handoff', otherAgents: false } } }))
  assert.doesNotThrow(() => request('app/state/set', { patch: { [CARRY_ON_PREFERENCE]: { onLimit: 'switch', otherAgents: true } } }), 'an older backup still restores')
  for (const bad of [
    'switch',
    { onLimit: 'switch' },
    { onLimit: 'later', otherAgents: true },
    { onLimit: 'wait', otherAgents: 'no' },
    { onLimit: 'stop', otherAgents: true, gateway: true },
  ]) {
    assert.throws(() => request('app/state/set', { patch: { [CARRY_ON_PREFERENCE]: bad } }), ValidationError, JSON.stringify(bad))
  }
})

test('carryOn/list takes nothing', () => {
  assert.doesNotThrow(() => request('carryOn/list', {}))
  assert.throws(() => request('carryOn/list', { runtime: 'codex' }), ValidationError)
})

test('carryOn/decide takes an incident, a choice, an optional target and always', () => {
  const params = request('carryOn/decide', { incidentId: 'inc-1', choice: 'switch', target: 'codex-2', always: true }).params as HostParams<'carryOn/decide'>
  assert.deepEqual(params, { incidentId: 'inc-1', question: undefined, choice: 'switch', target: 'codex-2', always: true })
  assert.doesNotThrow(() => request('carryOn/decide', { incidentId: 'inc-1', choice: 'wait', always: false }))
  assert.doesNotThrow(() => request('carryOn/decide', { incidentId: 'inc-1', question: 2, choice: 'wait', always: false }))
  for (const bad of [
    { incidentId: '', choice: 'stop', always: false },
    { incidentId: 'inc-1', choice: 'ask', always: false },
    { incidentId: 'inc-1', question: -1, choice: 'stop', always: false },
    { incidentId: 'inc-1', choice: 'switch' },
    { incidentId: 'inc-1', choice: 'switch', always: 'yes' },
    { incidentId: 'x'.repeat(301), choice: 'stop', always: false },
    { incidentId: 'inc-1', choice: 'stop', always: false, state: 'moved' },
  ]) {
    assert.throws(() => request('carryOn/decide', bad), ValidationError, JSON.stringify(bad))
  }
})

test('a model that is only the agent’s default is not named', () => {
  for (const model of ['default', 'Default (recommended)']) {
    assert.equal(carryOnModelText(model), undefined)
    const from = { name: 'Alpha', model: 'Large 2' }, to = { name: 'Beta', model }
    assert.equal(carryOnMarker({ phase: 'left', cause: 'credits', from, to }, () => '').headline, 'Continued in a new conversation with Beta')
    assert.equal(carryOnMarker({ phase: 'arrived', cause: 'credits', from, to }, () => '').headline, 'Continued from Alpha · Large 2 on Beta')
  }
})

test('the old conversation says in one line where it went; why it stopped is kept beside it', () => {
  const item = { phase: 'left', cause: 'credits', from: { name: 'Alpha' }, to: { name: 'Beta' } } as const
  const text = carryOnMarker(item, () => '')
  assert.equal(text.detail, undefined)
  assert.equal(text.why, 'Alpha reached its usage limit.')
  assert.equal(carryOnMarkerLine(item, () => ''), 'Continued in a new conversation with Beta. Alpha reached its usage limit.')
  assert.equal(carryOnMarker({ ...item, note: 'could not reopen it' }, () => '').detail, 'Could not reopen it.')
})

test('a stop after a billing refusal names the model in words and says billing, not a usage limit (blind test kenji-18)', () => {
  // Some agents name a model by a list, provider first; its JSON once reached the transcript whole.
  assert.equal(carryOnModelText('["provider-official","model-flash"]'), 'model-flash')
  assert.equal(carryOnModelText('model-large'), 'model-large')
  assert.equal(carryOnModelText('[not json'), '[not json')
  const text = carryOnMarker({ phase: 'stopped', cause: 'billing', from: { name: 'Alpha', model: '["provider-official","model-flash"]' } }, () => '')
  assert.equal(text.headline, 'Stopped on Alpha · model-flash')
  assert.equal(text.detail, 'Alpha was refused for billing.')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BooleanOption, OptionChoice, OptionValue, SelectOption } from '@harnessdesk/protocol'
import { fallbackValue } from '../src/option-fallback.js'

/*
 * Where a control is put when the value it would hold is not one to start from. A chat moved to another account of the same agent
 * and a chat the Lead starts both ask this, and they ask it the same way: the setting the agent recommends, the one it opens on,
 * then each of its choices in the order it lists them, and the first that the caller takes. Nothing is returned that the caller
 * did not take, and `undefined` says there is nowhere to put it.
 */

const pick = (value: string, disabled?: string): OptionChoice => ({ value, label: value, ...(disabled ? { disabled } : {}) })

const list = (currentValue: string, values: readonly OptionChoice[], recommendedValue?: OptionValue): SelectOption =>
  ({ type: 'select', id: 'mode', label: 'Mode', currentValue, choices: values, ...(recommendedValue === undefined ? {} : { recommendedValue }) })

const toggle = (currentValue: boolean, recommendedValue?: OptionValue): BooleanOption =>
  ({ type: 'boolean', id: 'auto', label: 'Auto', currentValue, ...(recommendedValue === undefined ? {} : { recommendedValue }) })

/** What `fallbackValue` asked the caller about, in order, and what it returned. */
const run = (option: SelectOption | BooleanOption, takes: (value: OptionValue) => boolean) => {
  const asked: OptionValue[] = []
  const value = fallbackValue(option, candidate => { asked.push(candidate); return takes(candidate) })
  return { value, asked }
}

const modes = [pick('plan'), pick('default'), pick('acceptEdits'), pick('bypass')]

test('the recommendation is the first value asked about, and is returned when it is taken', () => {
  const { value, asked } = run(list('default', modes, 'acceptEdits'), () => true)
  assert.equal(value, 'acceptEdits')
  assert.deepEqual(asked, ['acceptEdits'])
})

test('the value the control opens on is tried next, when the recommendation is not taken', () => {
  const { value, asked } = run(list('default', modes, 'bypass'), candidate => candidate !== 'bypass')
  assert.equal(value, 'default')
  assert.deepEqual(asked, ['bypass', 'default'])
})

test('with no recommendation the value it opens on is the first one asked about', () => {
  const { value, asked } = run(list('acceptEdits', modes), () => true)
  assert.equal(value, 'acceptEdits')
  assert.deepEqual(asked, ['acceptEdits'])
})

test('its choices follow in the order they are listed, and the first one taken is returned', () => {
  const { value, asked } = run(list('bypass', modes, 'bypass'), candidate => candidate === 'default' || candidate === 'acceptEdits')
  assert.equal(value, 'default')
  assert.deepEqual(asked, ['bypass', 'plan', 'default'], 'a value is asked about once, though it is listed and also the one it opens on')
})

test('a value that is both recommended and the one it opens on is asked about once', () => {
  const { asked } = run(list('bypass', modes, 'bypass'), () => false)
  assert.deepEqual(asked, ['bypass', 'plan', 'default', 'acceptEdits'])
})

test('a choice that is switched off is never put forward as one of its choices', () => {
  const offered = [pick('plan', 'Set by policy.'), pick('default', 'Set by policy.'), pick('acceptEdits'), pick('bypass')]
  const { value, asked } = run(list('bypass', offered), () => true)
  assert.equal(value, 'bypass', 'the value it opens on is the caller’s to judge')
  const second = run(list('bypass', offered), candidate => candidate !== 'bypass')
  assert.equal(second.value, 'acceptEdits')
  assert.deepEqual(second.asked, ['bypass', 'acceptEdits'], 'the two switched-off choices were skipped, not asked about')
  assert.deepEqual(asked, ['bypass'])
})

test('a recommendation or an opening value the control does not list is the caller’s to judge, and is returned if taken', () => {
  assert.equal(run(list('default', modes, 'elsewhere'), candidate => candidate === 'elsewhere').value, 'elsewhere')
  assert.equal(run(list('default', modes, 'elsewhere'), candidate => candidate === 'plan').value, 'plan')
})

test('it returns undefined, having asked about every value once, when none is taken', () => {
  const { value, asked } = run(list('default', modes, 'acceptEdits'), () => false)
  assert.equal(value, undefined)
  assert.deepEqual(asked, ['acceptEdits', 'default', 'plan', 'bypass'])
})

test('a control with no choices at all has only the recommendation and the value it opens on to offer', () => {
  assert.equal(run(list('default', [], 'plan'), candidate => candidate === 'default').value, 'default')
  assert.deepEqual(run(list('default', [], 'plan'), () => false).asked, ['plan', 'default'])
})

test('a switch offers its recommendation, then the setting it holds, then the one it does not', () => {
  const { value, asked } = run(toggle(true, true), () => false)
  assert.equal(value, undefined)
  assert.deepEqual(asked, [true, false])
  assert.deepEqual(run(toggle(false), () => false).asked, [false, true])
  assert.deepEqual(run(toggle(true, false), () => false).asked, [false, true], 'a recommendation of off comes first, and off is not asked twice')
})

test('a switch that is on is turned off when only off is taken, and one that is off stays off', () => {
  assert.equal(run(toggle(true), candidate => candidate === false).value, false)
  assert.equal(run(toggle(true, true), candidate => candidate === false).value, false)
  assert.equal(run(toggle(false), candidate => candidate === false).value, false)
})

test('a switch is turned on only when nothing else is taken, and an off recommendation is a value to ask about, not a gap', () => {
  assert.equal(run(toggle(false), candidate => candidate === true).value, true)
  const recommendedOff = run(toggle(true, false), () => true)
  assert.equal(recommendedOff.value, false)
  assert.deepEqual(recommendedOff.asked, [false])
})

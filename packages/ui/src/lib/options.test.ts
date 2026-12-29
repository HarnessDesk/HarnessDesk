import { describe, expect, test } from 'vitest'

import type { ConfigOption, SelectOption } from '@harnessdesk/protocol'

import { recommendedValues, levelWorthNaming, riskTone, summarise, withoutRepeatedNames, withoutSharedProvider } from './options'

const select = (id: string, current: string, risk?: 'elevated' | 'high'): ConfigOption => ({
  type: 'select',
  id,
  label: id,
  currentValue: current,
  choices: [
    { value: 'safe', label: 'Safe' },
    { value: current === 'safe' ? 'other' : current, label: 'Risky', ...(risk ? { risk } : {}) },
  ],
})

describe('riskTone', () => {
  test('calm when every current choice is unmarked', () => {
    expect(riskTone([select('a', 'safe'), select('b', 'safe')])).toBe('calm')
  })

  test('the loudest current choice wins, wherever it sits', () => {
    expect(riskTone([select('a', 'safe'), select('b', 'x', 'elevated')])).toBe('warn')
    expect(riskTone([select('a', 'x', 'elevated'), select('b', 'y', 'high')])).toBe('alert')
  })

  test('a risky choice that is not current does not colour the control', () => {
    // The risk is on the "Risky" choice; the current value is "safe".
    expect(riskTone([select('a', 'safe', 'high')])).toBe('calm')
  })
})

describe('summarise', () => {
  test('names the current choice of each select and only the on toggles', () => {
    const options: ConfigOption[] = [
      select('a', 'safe'),
      { type: 'boolean', id: 'x', label: 'Shout', currentValue: true },
      { type: 'boolean', id: 'y', label: 'Whisper', currentValue: false },
    ]
    expect(summarise(options)).toBe('Safe · Shout')
  })
})

describe('withoutSharedProvider', () => {
  const models = (...labels: string[]): SelectOption => ({
    type: 'select',
    id: 'model',
    label: 'Model',
    category: 'model',
    currentValue: 'a',
    choices: labels.map((label, index) => ({ value: `route-${index}/${label}`, label })),
  })

  test('a provider every row repeats is said once, and only labels change', () => {
    const { option, provider } = withoutSharedProvider(models('go/Kimi K3.1 Pro', 'go/GLM-5.3'))
    expect(provider).toBe('go')
    expect(option.choices.map((choice) => choice.label)).toEqual(['Kimi K3.1 Pro', 'GLM-5.3'])
    expect(option.choices.map((choice) => choice.value)).toEqual(['route-0/go/Kimi K3.1 Pro', 'route-1/go/GLM-5.3'])
  })

  test('a list that mixes providers, or names one without a route, is left whole', () => {
    expect(withoutSharedProvider(models('go/Kimi', 'zen/Kimi')).provider).toBeNull()
    expect(withoutSharedProvider(models('go/Kimi', 'Sonnet')).provider).toBeNull()
    expect(withoutSharedProvider(models('Default (recommended)', 'Opus')).provider).toBeNull()
    expect(withoutSharedProvider(models('go/Kimi')).provider).toBeNull()
  })

  test('compacts a shared display provider with spaces around the slash', () => {
    const { option, provider } = withoutSharedProvider(models('Example Studio / Model A', 'Example Studio / Model B Free'))
    expect(provider).toBe('Example Studio')
    expect(option.choices.map(choice => choice.label)).toEqual(['Model A', 'Model B Free'])
  })
})

test('levelWorthNaming leaves a default level off the trigger', () => {
  expect(levelWorthNaming('Default')).toBe(false)
  expect(levelWorthNaming(null)).toBe(false)
  expect(levelWorthNaming('High')).toBe(true)
})

test('withoutRepeatedNames folds an agent-marked recommended row into the row it runs', () => {
  const option = (currentValue: string): SelectOption => ({
    type: 'select',
    id: 'model',
    label: 'Model',
    category: 'model',
    currentValue,
    choices: [
      { value: 'default', label: 'Sonnet 5.5', aliasOf: 'sonnet' },
      { value: 'sonnet', label: 'Sonnet 5.5' },
      { value: 'haiku', label: 'Haiku 4.5' },
    ],
  })
  expect(withoutRepeatedNames(option('default')).choices.map((choice) => choice.value)).toEqual(['default', 'haiku'])
  expect(withoutRepeatedNames(option('sonnet')).choices.map((choice) => choice.value)).toEqual(['sonnet', 'haiku'])
  // On neither: the alias, so picking it follows the recommendation.
  expect(withoutRepeatedNames(option('haiku')).choices.map((choice) => choice.value)).toEqual(['default', 'haiku'])
  expect([...recommendedValues(option('haiku').choices)]).toEqual(['default', 'sonnet'])
})

test('withoutRepeatedNames keeps two models that only share a name, both pickable', () => {
  const option: SelectOption = {
    type: 'select',
    id: 'model',
    label: 'Model',
    category: 'model',
    currentValue: 'b',
    choices: [
      { value: 'a', label: 'Model X' },
      { value: 'b', label: 'Model X' },
      { value: 'c', label: 'Model Y' },
    ],
  }
  expect(withoutRepeatedNames(option)).toBe(option)
  expect(recommendedValues(option.choices).size).toBe(0)
  // A marker naming a row under another name is no pair either.
  const named = { ...option, choices: [{ value: 'a', label: 'Model X', aliasOf: 'c' }, ...option.choices.slice(1)] }
  expect(withoutRepeatedNames(named)).toBe(named)
})

import { describe, expect, it } from 'vitest'

import type { ConfigOption } from '@harnessdesk/protocol'

import { optionsBySlot, slotForCategory } from './composer-slots'
import * as mapping from './composer-slots'
import { summarise } from './options'

it('projects planning into a valid acting permission summary without changing the agent option', () => {
  const option: ConfigOption = { id: 'mode', label: 'Mode', type: 'select', category: '_permissions', currentValue: 'planning',
    collaboration: { planValue: 'planning', actValue: 'manual' },
    choices: [{ value: 'manual', label: 'Manual' }, { value: 'planning', label: 'Plan' }],
  }
  const slots = optionsBySlot([option])
  expect(summarise(slots.permissions)).toBe('Manual')
  expect(summarise(slots.mode)).toBe('Plan')
  // Each half is headed by what it is, not by the agent's one word for both.
  expect(slots.permissions[0]?.label).toBe('Permissions')
  expect(slots.mode[0]?.label).toBe('Collaboration mode')
  expect(option.currentValue).toBe('planning')
  expect(option.label).toBe('Mode')
  expect(option.choices).toHaveLength(2)
})

it('keeps the permission levels\' note with Permissions, and says what Act and Plan mean on their own rows', () => {
  const note = 'Manual asks before edits and commands that change things.'
  const option: ConfigOption = { id: 'mode', label: 'Mode', type: 'select', category: '_permissions', currentValue: 'auto',
    collaboration: { planValue: 'plan', actValue: 'auto' }, notes: [note],
    choices: [{ value: 'default', label: 'Manual' }, { value: 'auto', label: 'Auto', description: 'A safety check approves routine actions.' }, { value: 'plan', label: 'Plan', description: 'Plans.' }],
  }
  const slots = optionsBySlot([option])
  expect(slots.permissions[0]?.notes).toEqual([note])
  expect(slots.mode[0]?.notes).toBeUndefined()
  const modes = slots.mode[0]?.type === 'select' ? slots.mode[0].choices : []
  expect(modes.map(choice => [choice.label, choice.description])).toEqual([['Act', mapping.ACT_MEANS], ['Plan', mapping.PLAN_MEANS]])
})

describe('composer option slots', () => {
  it.each([
    ['_permissions', 'permissions'],
    ['mode', 'mode'],
    ['model', 'model'],
    ['thought_level', 'model'],
    ['other', 'more'],
    ['model_config', 'more'],
    ['_x', 'more'],
    [undefined, 'more'],
  ] as const)('maps %s to %s', (category, expected) => {
    expect(slotForCategory(category)).toBe(expected)
  })

  it('keeps every option in its agent order, including options with the same category', () => {
    const one = { id: 'first', category: 'mode' }
    const two = { id: 'second', category: 'mode' }
    const three = { id: 'third', category: 'model' }

    const slots = optionsBySlot([one, two, three] as ConfigOption[])

    expect(slots.mode).toEqual([one, two])
    expect(slots.model).toEqual([three])
    expect(slots.permissions).toEqual([])
    expect(slots.more).toEqual([])
  })

  it.each([
    {
      shape: 'shape one',
      options: [
        { id: 'mode', category: 'mode' },
        { id: 'model', category: 'model' },
        { id: 'permissions', category: '_permissions' },
        { id: 'other', category: 'other' },
      ],
      expected: { permissions: ['permissions'], mode: ['mode'], model: ['model'], more: ['other'] },
    },
    {
      shape: 'shape two',
      options: [
        { id: 'mode', category: 'mode' },
        { id: 'model', category: 'model' },
        { id: 'config', category: 'model_config' },
        { id: 'reasoning', category: 'thought_level' },
      ],
      expected: { permissions: [], mode: ['mode'], model: ['model', 'reasoning'], more: ['config'] },
    },
    {
      shape: 'shape three',
      options: [
        { id: 'mode', category: 'mode' },
        { id: 'reasoning', category: 'thought_level' },
        { id: 'other', category: 'other' },
      ],
      expected: { permissions: [], mode: ['mode'], model: ['reasoning'], more: ['other'] },
    },
    {
      shape: 'shape four',
      options: [
        { id: 'mode', category: 'mode' },
        { id: 'model', category: 'model' },
        { id: 'reasoning', category: 'thought_level' },
        { id: 'permissions', category: '_permissions' },
        { id: 'other', category: 'other' },
      ],
      expected: { permissions: ['permissions'], mode: ['mode'], model: ['model', 'reasoning'], more: ['other'] },
    },
  ] as const)('places each option for $shape', ({ options, expected }) => {
    const slots = optionsBySlot(options as unknown as ConfigOption[])
    expect(Object.fromEntries(Object.entries(slots).map(([slot, entries]) => [slot, entries.map(({ id }) => id)])))
      .toEqual(expected)
  })
})

const before: ConfigOption[] = [
  { id: 'model', type: 'select', label: 'Model', category: 'model', currentValue: 'old', choices: [{ value: 'old', label: 'Old model' }] },
  { id: 'mode', type: 'select', label: 'Mode', category: 'mode', currentValue: 'plan', choices: [{ value: 'plan', label: 'Plan' }] },
]

it('describes missing options, removed choices and agent-rejected values with their saved value', () => {
  const options: ConfigOption[] = [
    { ...before[0]!, currentValue: 'current', choices: [{ value: 'current', label: 'Current model' }] } as ConfigOption,
    { id: 'effort', label: 'Effort', type: 'select', category: 'thought_level', currentValue: 'low', choices: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
    { id: 'accepted', label: 'Accepted', type: 'boolean', currentValue: false },
  ]
  expect(mapping.staleDefaults?.({ model: 'old', mode: 'plan', effort: 'high', accepted: false }, options, before)).toEqual([
    { id: 'model', label: 'Model', category: 'model', value: 'old', valueLabel: 'Old model', reason: 'This value is no longer offered.' },
    { id: 'mode', label: 'Mode', category: 'mode', value: 'plan', valueLabel: 'Plan', reason: 'This setting is no longer offered.' },
    { id: 'effort', label: 'Effort', category: 'thought_level', value: 'high', valueLabel: 'High', reason: 'The runtime returned a different value.' },
  ])
})

describe('a faster lane', () => {
  it('rides with the model', () => {
    expect(slotForCategory('_speed')).toBe('model')
  })

  it('stays in More when there is no model to sit beside', () => {
    const lane = { id: 'fast', type: 'boolean', label: 'Fast', category: '_speed', currentValue: false } as ConfigOption
    expect(optionsBySlot([lane]).more).toEqual([lane])
    expect(optionsBySlot([lane]).model).toEqual([])
    const model = { id: 'model', type: 'select', label: 'Model', category: 'model', currentValue: 'a', choices: [{ value: 'a', label: 'A' }] } as ConfigOption
    expect(optionsBySlot([model, lane]).model).toEqual([model, lane])
  })

  it.each([
    [{ type: 'boolean', label: 'Fast', currentValue: true }, 'Fast'],
    [{ type: 'boolean', label: 'Fast', currentValue: false }, null],
    [{ type: 'select', label: 'Speed', currentValue: 'std', choices: [{ value: 'std', label: 'Standard' }, { value: 'p', label: 'Priority' }] }, null],
    [{ type: 'select', label: 'Speed', currentValue: 'p', choices: [{ value: 'std', label: 'Standard' }, { value: 'p', label: 'Priority' }] }, 'Priority'],
    [{ type: 'select', label: 'Fast mode', currentValue: 'on', choices: [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }] }, 'Fast mode'],
    [{ type: 'select', label: 'Fast mode', currentValue: 'off', choices: [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }] }, null],
  ] as const)('is named only while in use: %j', (shape, expected) => {
    expect(mapping.speedInUse({ id: 'speed', category: '_speed', ...shape } as unknown as ConfigOption)).toBe(expected)
  })
})

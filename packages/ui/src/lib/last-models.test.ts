import { describe, expect, it } from 'vitest'

import type { ConfigOption } from '@harnessdesk/protocol'

import { readLastModels, startingModel, withLastModel } from './last-models'

const option = (currentValue: string, choices = [{ value: 'acme/large', label: 'Acme/Large' }, { value: 'acme/small', label: 'Acme/Small' }]): ConfigOption =>
  ({ id: 'model', label: 'Model', category: 'model', type: 'select', currentValue, choices })
const large = { option: 'model', id: 'acme/large', label: 'Large' }

describe('the model a project last started on', () => {
  it('is named as the loaded control names it, and not at all when the list does not hold it', () => {
    expect(startingModel([option('acme/large')])).toEqual(large)
    expect(startingModel([option('gone')])).toBeNull()
    expect(startingModel([])).toBeNull()
  })

  it('is kept per agent and project, and unchanged answers keep the same record', () => {
    const once = withLastModel({}, 'alpha', '/project-a', large)
    expect(withLastModel(once, 'alpha', '/project-a', { ...large })).toBe(once)
    const twice = withLastModel(once, 'alpha', '/project-b', { ...large, id: 'acme/small', label: 'Small' })
    expect(twice['alpha']!['/project-a']).toEqual(large)
    expect(twice['alpha']!['/project-b']!.label).toBe('Small')
  })

  it('keeps the fifty projects answered for last', () => {
    let models = {}
    for (let index = 0; index < 60; index += 1) models = withLastModel(models, 'alpha', `/project-${index}`, large)
    const kept = Object.keys((models as Record<string, object>)['alpha']!)
    expect(kept).toHaveLength(50)
    expect(kept[0]).toBe('/project-10')
  })

  it('reads back only the well-formed part of a saved value', () => {
    const saved = { alpha: { '/project-a': large, '/project-b': { id: 'x' }, '/project-c': null }, beta: 'no' }
    expect(readLastModels(saved)).toEqual({ alpha: { '/project-a': large } })
    expect(readLastModels(null)).toEqual({})
  })
})

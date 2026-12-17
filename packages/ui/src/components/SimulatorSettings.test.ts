import { expect, it } from 'vitest'
import { defaultSimulatorWords } from './SimulatorSettings'

it('describes private automatic selection and the default as a template only', () => {
  expect(defaultSimulatorWords(true)).toContain('model and iOS version')
  expect(defaultSimulatorWords(false)).toContain('only simulators it created')
})

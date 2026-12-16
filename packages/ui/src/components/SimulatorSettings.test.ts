import { expect, it } from 'vitest'
import { defaultSimulatorWords } from './SimulatorSettings'

it('explains which device a new conversation reserves', () => {
  expect(defaultSimulatorWords(true, 7)).toContain('preferred')
  expect(defaultSimulatorWords(false, 7)).toContain('7 booted')
  expect(defaultSimulatorWords(false, 1)).toContain('available')
  expect(defaultSimulatorWords(false, 0)).toContain('creates')
})

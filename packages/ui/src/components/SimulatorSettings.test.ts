import { expect, it } from 'vitest'

import { defaultSimulatorWords } from './SimulatorSettings'

it('says what a request with no device does when there is no default, by how many simulators are booted', () => {
  expect(defaultSimulatorWords(true, 7)).toBe('Used when an agent leaves the device unspecified.')
  // Several booted and no default: the host refuses rather than picking one.
  expect(defaultSimulatorWords(false, 7)).toContain('With no default and 7 simulators booted, such a request is refused until it names one.')
  expect(defaultSimulatorWords(false, 1)).toContain('With no default, the one booted simulator is used')
  expect(defaultSimulatorWords(false, 0)).toContain('with none or several booted, the request is refused until it names one')
})

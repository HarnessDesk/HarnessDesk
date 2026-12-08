import { expect, it } from 'vitest'

import { isTextSize, stepTextSize, textSizeLabel } from './text-size'

it('steps through the sizes and holds at either end', () => {
  expect(stepTextSize(1, 1)).toBe(1.1)
  expect(stepTextSize(1, -1)).toBe(0.9)
  expect(stepTextSize(1.5, 1)).toBe(1.5)
  expect(stepTextSize(0.8, -1)).toBe(0.8)
  expect(stepTextSize(1.25, 0)).toBe(1)
})

it('accepts only the offered sizes', () => {
  expect(isTextSize(1.25)).toBe(true)
  expect(isTextSize(1.3)).toBe(false)
  expect(isTextSize('1')).toBe(false)
})

it('names the default and the others by percentage', () => {
  expect(textSizeLabel(1)).toBe('Default')
  expect(textSizeLabel(1.25)).toBe('125%')
})

import { expect, it } from 'vitest'

import { answersAt, inTextField, SHORTCUTS } from './shortcuts'

it('knows where text is typed', () => {
  const input = document.createElement('input')
  const area = document.createElement('textarea')
  const editable = document.createElement('div')
  editable.setAttribute('contenteditable', 'true')
  const inner = document.createElement('span')
  editable.append(inner)
  document.body.append(editable)
  const plain = document.createElement('div')
  for (const field of [input, area, editable, inner]) expect(inTextField(field)).toBe(true)
  expect(inTextField(plain)).toBe(false)
  expect(inTextField(null)).toBe(false)
  editable.remove()
})

it('answers the step chords on the page but not in a field', () => {
  const step = SHORTCUTS.find(one => one.action === 'prompt-next')!
  const find = SHORTCUTS.find(one => one.action === 'find')!
  const input = document.createElement('input')
  expect(answersAt(step, document.body)).toBe(true)
  expect(answersAt(step, input)).toBe(false)
  expect(answersAt(find, input)).toBe(true)
})

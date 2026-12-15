import { expect, it } from 'vitest'

import { inTextField } from './shortcuts'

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

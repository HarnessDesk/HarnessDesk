import { expect, it } from 'vitest'
import { LINKED_WORD, linkedKind, linkedTitle, onlyPhones } from './linked-devices'

it('names the list by what it holds: phones as it always has, devices once anything else is in it', () => {
  expect(linkedTitle([])).toBe('Linked phones')
  expect(linkedTitle([{ kind: 'phone' }, { kind: 'phone' }])).toBe('Linked phones')
  expect(linkedTitle([{ kind: 'phone' }, { kind: 'browser' }])).toBe('Linked devices')
  expect(linkedTitle([{ kind: 'browser' }])).toBe('Linked devices')
  expect(linkedTitle([{ kind: 'phone' }, { kind: 'assistant' }])).toBe('Linked devices')
  // An entry this computer has no record of says nothing of its kind: it is not a phone.
  expect(linkedTitle([{ kind: 'phone' }, {}])).toBe('Linked devices')
  expect(onlyPhones([{}])).toBe(false)
})

it('calls an entry with no kind a device, never a phone', () => {
  expect([linkedKind({ kind: 'phone' }), linkedKind({ kind: 'browser' }), linkedKind({})]).toEqual(['phone', 'browser', 'device'])
  expect(LINKED_WORD[linkedKind({})]).toBe('Device')
  expect(LINKED_WORD[linkedKind({ kind: 'assistant' })]).toBe('Assistant')
})

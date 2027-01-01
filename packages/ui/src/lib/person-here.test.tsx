import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { PERSON_HERE_EVERY_MS, usePersonHere } from './person-here'
import { PERSON_LOOKING_MS, personIdleMs, personUsed } from './person-used'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const App = () => { usePersonHere(); return null }
let root: Root, personHere: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  personHere = vi.fn(async () => {})
  const snapshot = emptySnapshot()
  root = createRoot(document.createElement('div'))
  act(() => root.render(<StoreProvider store={{ subscribe: () => () => {}, getSnapshot: () => snapshot, personHere } as unknown as AppStore}><App /></StoreProvider>))
})
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.restoreAllMocks() })

const press = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))

it('an open window nobody touches says nothing; one in use says so at most once a minute', () => {
  vi.advanceTimersByTime(60 * PERSON_HERE_EVERY_MS)
  expect(personHere).not.toHaveBeenCalled()
  press(); press()
  expect(personHere).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(PERSON_HERE_EVERY_MS)
  expect(personHere, 'and not again until it is used again').toHaveBeenCalledTimes(1)
  press()
  expect(personHere).toHaveBeenCalledTimes(2)
})

it('a hidden window is not somebody there, and a clock set back does not silence one', () => {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  press()
  expect(personHere).not.toHaveBeenCalled()
  visible.mockReturnValue('visible')
  press()
  vi.setSystemTime(Date.now() - 3_600_000)
  press()
  expect(personHere).toHaveBeenCalledTimes(2)
})

it('focus moved by the page, or a page moving under a resting pointer, is nobody', () => {
  const field = document.body.appendChild(document.createElement('input'))
  field.focus()
  const move = (x: number) => window.dispatchEvent(new MouseEvent('pointermove', { screenX: x, screenY: 5 }))
  move(5); move(5)
  expect(personHere).not.toHaveBeenCalled()
  move(6)
  expect(personHere).toHaveBeenCalledTimes(1)
  field.remove()
})

it('somebody is at a window that is on the screen and was used not long ago, and at none that stands open', () => {
  personUsed(null)
  expect(personIdleMs()).toBeNull()
  press()
  vi.advanceTimersByTime(5_000)
  expect(personIdleMs()).toBe(5_000)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValueOnce('hidden')
  expect(personIdleMs()).toBeNull()
  vi.advanceTimersByTime(PERSON_LOOKING_MS)
  expect(personIdleMs()).toBeNull()
})

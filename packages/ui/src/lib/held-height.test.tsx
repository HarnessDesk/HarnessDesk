import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

import { useHeldHeight } from './held-height'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => { vi.useRealTimers() })

it('grows at once, and shrinks only after the smaller height has lasted', () => {
  vi.useFakeTimers()
  let seen = -1
  const Probe = ({ height }: { height: number }) => {
    seen = useHeldHeight(height, 4_000)
    return null
  }
  const root = createRoot(document.createElement('div'))
  const show = (height: number) => act(() => root.render(<Probe height={height} />))
  show(0)
  show(40)
  expect(seen).toBe(40)
  show(0)
  act(() => { vi.advanceTimersByTime(3_000) })
  expect(seen).toBe(40)
  // A line that comes back inside the wait moves nothing.
  show(40)
  act(() => { vi.advanceTimersByTime(3_000) })
  show(0)
  act(() => { vi.advanceTimersByTime(3_999) })
  expect(seen).toBe(40)
  act(() => { vi.advanceTimersByTime(1) })
  expect(seen).toBe(0)
  act(() => root.unmount())
})

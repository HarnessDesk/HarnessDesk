import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { SendLater } from './SendLater'

/**
 * Send later, through the DOM: each choice names the moment it asks for, and
 * that moment, read off a frozen clock, is exactly what reaches the caller.
 */

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const NOW = new Date(2026, 11, 15, 23, 10).getTime()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

const mount = (onSchedule: (sendAt: number) => void, disabled = false): void => {
  act(() => root.render(<SendLater onSchedule={onSchedule} disabled={disabled} />))
}

const open = (): void => {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Send later"]')
  if (!trigger) throw new Error('no Send later trigger')
  act(() => trigger.click())
}

const item = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) => row.textContent?.includes(label))
  if (!found) throw new Error(`no ${label} row`)
  return found
}

it('offers the three choices and says the message goes only while the app runs', () => {
  mount(() => {})
  open()
  for (const label of ['In 1 hour', 'Tomorrow at 9:00', 'At a time…']) expect(item(label)).toBeTruthy()
  expect(document.body.textContent).toContain('Sent only while HarnessDesk is running.')
})

it('In 1 hour asks for an hour from now', () => {
  const onSchedule = vi.fn()
  mount(onSchedule)
  open()
  act(() => item('In 1 hour').click())
  expect(onSchedule).toHaveBeenCalledWith(NOW + 60 * 60_000)
})

it('Tomorrow at 9:00 asks for 9:00 the next morning, local time', () => {
  const onSchedule = vi.fn()
  mount(onSchedule)
  open()
  act(() => item('Tomorrow at 9:00').click())
  expect(onSchedule).toHaveBeenCalledWith(new Date(2026, 11, 16, 9, 0).getTime())
})

it('At a time… asks for a date and time, refuses a past one, and schedules the picked one', () => {
  const onSchedule = vi.fn()
  mount(onSchedule)
  open()
  act(() => item('At a time…').click())
  const input = document.querySelector<HTMLInputElement>('input[type="datetime-local"]')
  expect(input).toBeTruthy()
  const set = (value: string): void => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const schedule = (): void => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent === 'Schedule')
    if (!button) throw new Error('no Schedule button')
    act(() => button.click())
  }
  set('2026-12-15T22:00')
  schedule()
  expect(onSchedule).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('That time has already passed.')
  set('2026-12-16T02:00')
  schedule()
  expect(onSchedule).toHaveBeenCalledWith(new Date(2026, 11, 16, 2, 0).getTime())
  expect(document.querySelector('input[type="datetime-local"]')).toBeNull()
})

it('is not offered while there is nothing to send', () => {
  mount(() => {}, true)
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Send later"]')?.disabled).toBe(true)
})

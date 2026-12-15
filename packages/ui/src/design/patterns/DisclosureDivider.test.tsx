import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, expect, test } from 'vitest'

import { DisclosureDivider } from '../index'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)

afterEach(async () => { await act(() => root.render(null)) })
afterAll(async () => {
  await act(() => root.unmount())
  host.remove()
})

test('an open fold handle rests unfilled; only hover fills it, and the chevron carries the state', async () => {
  await act(() => root.render(<DisclosureDivider label="Page navigation" defaultOpen><a href="#teams">Teams</a></DisclosureDivider>))
  const handle = host.querySelector<HTMLButtonElement>('button[aria-label="Page navigation"]')!
  expect(handle.getAttribute('aria-expanded')).toBe('true')
  // The ghost button's open-trigger fill is cancelled for a disclosure, and only for one.
  expect(handle.hasAttribute('data-disclosure')).toBe(true)
  const classes = handle.className.split(/\s+/)
  expect(classes).toContain('data-[disclosure]:aria-expanded:not-hover:bg-transparent')
  expect(handle.querySelector('[data-slot="disclosure-chevron"]')?.hasAttribute('data-open')).toBe(true)
  expect(host.querySelector<HTMLElement>(`#${CSS.escape(handle.getAttribute('aria-controls')!)}`)!.hidden).toBe(false)

  await act(async () => { handle.click() })
  expect(handle.getAttribute('aria-expanded')).toBe('false')
  expect(handle.querySelector('[data-slot="disclosure-chevron"]')?.hasAttribute('data-open')).toBe(false)
  expect(host.querySelector<HTMLElement>(`#${CSS.escape(handle.getAttribute('aria-controls')!)}`)!.hidden).toBe(true)
})

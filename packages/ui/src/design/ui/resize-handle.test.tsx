import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ResizeHandle } from './resize-handle'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('offers a full-line seam without changing separator semantics', () => {
  act(() => root.render(
    <ResizeHandle
      appearance="line"
      orientation="vertical"
      value={0.5}
      onChange={vi.fn()}
    />,
  ))

  const handle = container.querySelector<HTMLElement>('[data-slot="resize-handle"]')
  expect(handle?.dataset['appearance']).toBe('line')
  expect(handle?.getAttribute('role')).toBe('separator')
  expect(handle?.className).toContain('bg-(--seam-ink,transparent)')
  expect(handle?.className).toContain('hover:bg-(--hd-accent)')
  // No grip pill: the line is the handle. What it holds is its name, shown on keyboard focus.
  expect(handle?.querySelector('.rounded-full')).toBeNull()
})

it('names a line seam beside itself when Tab reaches it, instead of a bare full-height ring', () => {
  act(() => root.render(<ResizeHandle appearance="line" orientation="vertical" label="Resize the sidebar" value={0.5} onChange={vi.fn()} />))
  const handle = container.querySelector<HTMLElement>('[data-slot="resize-handle"]')!
  expect(handle.tabIndex).toBe(0)
  expect(handle.getAttribute('aria-label')).toBe('Resize the sidebar')
  expect(handle.dataset['focusRing']).toBe('inline')
  expect(handle.className).toContain('focus-visible:bg-(--hd-accent)')
  const name = handle.querySelector<HTMLElement>('[data-slot="resize-handle-name"]')!
  expect(name.getAttribute('aria-hidden')).toBe('true')
  expect(name.textContent).toBe('Resize the sidebar← →')
  expect(name.className).toContain('group-focus-visible/resize:flex')
  expect(name.className).toContain('left-full')
})

it('takes a press as a grab, not as the start of a text selection', () => {
  act(() => root.render(<ResizeHandle appearance="line" orientation="vertical" value={0.5} onChange={vi.fn()} />))
  const handle = container.querySelector<HTMLElement>('[data-slot="resize-handle"]')!
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  handle.dispatchEvent(press)
  expect(press.defaultPrevented).toBe(true)
})

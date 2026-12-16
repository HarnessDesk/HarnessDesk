import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { popoverBoundary, PopoverSurface } from './Popover'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let input: HTMLTextAreaElement | undefined

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  input?.remove()
  input = undefined
})

it('exposes the canonical floating surface to composite pickers', () => {
  act(() => root.render(<PopoverSurface role="listbox" limit="trigger">Commands</PopoverSurface>))
  const surface = container.querySelector('[data-slot="popover-surface"]')
  expect(surface?.getAttribute('role')).toBe('listbox')
  expect(surface?.getAttribute('data-limit')).toBe('trigger')
  expect(surface?.textContent).toBe('Commands')
})

it('positions an anchored picker outside its scrolling parent without taking typing focus', async () => {
  input = document.createElement('textarea')
  container.before(input)
  input.focus()
  const anchor = { current: input }
  await act(async () => root.render(
    <PopoverSurface {...{ anchor }} role="listbox" limit="trigger">Recipients</PopoverSurface>,
  ))
  expect(container.querySelector('[data-slot="popover-surface"]')).toBeNull()
  expect(document.body.querySelector('[data-slot="popover-surface"]')?.textContent).toBe('Recipients')
  expect(document.activeElement).toBe(input)
})

it('keeps a menu opened from a dialog’s body inside that body, so it never covers the footer, and any other menu inside the window', () => {
  container.innerHTML = '<div data-slot="app-window"><div data-slot="dialog-content"><div data-slot="modal-dialog-body"><button id="in-body"></button></div>'
    + '<div data-slot="dialog-footer"><button id="in-footer"></button></div></div><button id="in-window"></button></div>'
  const body = container.querySelector('[data-slot="modal-dialog-body"]')
  const window = container.querySelector('[data-slot="app-window"]')
  expect(popoverBoundary(container.querySelector('#in-body'))).toBe(body)
  expect(popoverBoundary(container.querySelector('#in-footer'))).toBe(window)
  expect(popoverBoundary(container.querySelector('#in-window'))).toBe(window)
  expect(popoverBoundary(null)).toBeUndefined()
})

it('keeps a menu opened from another menu’s panel in a dialog inside that dialog’s body, on both axes', () => {
  container.innerHTML = '<div data-slot="dialog-content"><div data-slot="modal-dialog-body"><button id="seat"></button></div>'
    + '<div data-slot="popover-portal"><div data-slot="popover-popup"><button id="runtime"></button></div></div></div>'
  expect(popoverBoundary(container.querySelector('#runtime'))).toBe(container.querySelector('[data-slot="modal-dialog-body"]'))
})

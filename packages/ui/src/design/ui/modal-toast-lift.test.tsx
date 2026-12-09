import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Dialog, DialogContent, DialogFooter, DialogTitle } from './dialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
const toastBottom = () => document.body.style.getPropertyValue('--hd-toast-bottom')

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // The dialog surface spans 100–700 of the window; its footer starts at 640.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset['slot'] === 'dialog-footer') return new DOMRect(300, 640, 400, 40)
    if (this.dataset['slot'] === 'dialog-content') return new DOMRect(300, 100, 400, 600)
    return new DOMRect(0, 0, 0, 0)
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('stands the result stack above an open dialog footer and lets it down on close', () => {
  const view = (open: boolean) => (
    <Dialog open={open}>
      <DialogContent>
        <DialogTitle>Question</DialogTitle>
        <DialogFooter>Hints</DialogFooter>
      </DialogContent>
    </Dialog>
  )
  act(() => root.render(view(true)))
  expect(toastBottom()).toBe(`calc(${window.innerHeight - 640}px + var(--hd-toast-gap))`)
  act(() => root.render(view(false)))
  act(() => root.render(<></>))
  expect(toastBottom()).toBe('var(--hd-toast-gap)')
})

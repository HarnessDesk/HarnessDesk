import { afterEach, expect, it, vi } from 'vitest'

import { setWindowZoom } from './desktop'

afterEach(() => {
  delete (window as { harnessdesk?: unknown }).harnessdesk
  document.documentElement.style.zoom = ''
})

it('hands the text size to the desktop shell as the page zoom', () => {
  const setZoomFactor = vi.fn()
  ;(window as { harnessdesk?: unknown }).harnessdesk = { platform: 'darwin', setZoomFactor }
  setWindowZoom(1.25)
  expect(setZoomFactor).toHaveBeenCalledWith(1.25)
  expect(document.documentElement.style.zoom).toBe('')
})

it('scales the document in the browser build, and clears it at the default', () => {
  setWindowZoom(1.1)
  expect(document.documentElement.style.zoom).toBe('1.1')
  setWindowZoom(1)
  expect(document.documentElement.style.zoom).toBe('')
})

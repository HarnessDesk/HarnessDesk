import { afterEach, expect, it, vi } from 'vitest'

import { guestPainter } from './guest-paint'

const rect = (left: number, width: number, height: number) =>
  ({ left, top: 0, right: left + width, bottom: height, width, height, x: left, y: 0 }) as DOMRect

/** A pane parked as the workbench parks one: hidden and translated off the window, the guest inside it. */
const pane = (left: number) => {
  document.body.innerHTML =
    '<div id="layer"><div id="tab" role="tabpanel" style="visibility: visible"><webview></webview></div></div>'
  const layer = document.getElementById('layer')!
  const tab = document.getElementById('tab')!
  const guest = document.querySelector('webview') as HTMLElement & { getWebContentsId(): number }
  guest.getWebContentsId = () => 7
  if (left < 0) layer.style.cssText = 'visibility: hidden; transform: translateX(-101%)'
  for (const element of [layer, tab, guest]) element.getBoundingClientRect = () => rect(left, 400, 600)
  Object.defineProperty(tab, 'offsetWidth', { value: 400 })
  Object.defineProperty(tab, 'offsetHeight', { value: 600 })
  return { layer, tab }
}

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

it('lays a parked tab out on the window, unseen and out of reach, and puts it back', () => {
  const { layer, tab } = pane(-500)
  const painter = guestPainter()
  expect(painter.hold(7, true)).toBe(true)
  expect(layer.style.transform).toBe('none')
  expect(layer.style.opacity).toBe('0')
  expect(layer.style.pointerEvents).toBe('none')
  expect(tab.style.position).toBe('fixed')
  expect([tab.style.left, tab.style.width, tab.style.height]).toEqual(['0px', '400px', '600px'])
  expect([tab.style.opacity, tab.style.visibility, tab.style.pointerEvents]).toEqual(['0', 'visible', 'none'])

  painter.hold(7, false)
  expect(layer.style.transform).toBe('translateX(-101%)')
  expect(layer.style.visibility).toBe('hidden')
  expect(layer.style.opacity).toBe('')
  expect(tab.style.position).toBe('')
  expect(tab.style.visibility).toBe('visible')
})

it('leaves a tab that is on screen, and a tab it does not hold, alone', () => {
  const { layer, tab } = pane(20)
  const painter = guestPainter()
  expect(painter.hold(7, true)).toBe(false)
  expect(painter.hold(8, true)).toBe(false)
  expect(layer.getAttribute('style')).toBeNull()
  expect(tab.style.position).toBe('')
})

it('puts a tab back itself when the release never comes', () => {
  vi.useFakeTimers()
  const { tab } = pane(-500)
  guestPainter().hold(7, true)
  vi.advanceTimersByTime(30_000)
  expect(tab.style.position).toBe('')
})

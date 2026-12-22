import { afterEach, expect, it, vi } from 'vitest'

import { guestPainter } from './guest-paint'

const rect = (left: number, width: number, height: number): DOMRect =>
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

/**
 * Two tabs behind one parked layer, as two agents' browsers behind a closed panel. A box is off the window while the
 * layer is translated, unless it is pinned: so one hold's lift changes what the other tab reads as, as it does in a page.
 */
const two = () => {
  document.body.innerHTML = '<div id="shell" style="transform: translateZ(0); container-type: size">'
    + '<div id="layer" style="visibility: hidden; transform: translateX(-101%)">'
    + '<div role="tabpanel" style="visibility: visible"><webview></webview></div>'
    + '<div role="tabpanel"><webview></webview></div></div></div>'
  const shell = document.getElementById('shell')!
  const layer = document.getElementById('layer')!
  const tabs = [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')]
  const guests = [...document.querySelectorAll('webview')] as (HTMLElement & { getWebContentsId(): number })[]
  guests.forEach((guest, at) => { guest.getWebContentsId = () => at + 1 })
  for (const element of [shell, layer, ...tabs, ...guests]) {
    element.getBoundingClientRect = () => {
      const parked = element !== shell && layer.style.transform !== 'none'
        && element.closest<HTMLElement>('[role="tabpanel"]')?.style.position !== 'fixed'
      return rect(parked ? -500 : 0, 400, 600)
    }
  }
  const styles = () => [shell, layer, ...tabs].map((element) => element.style.cssText)
  return { shell, layer, tabs, guests, styles }
}

it.each([[1, 2], [2, 1]])('gives two tabs under one layer their styles back, released %i then %i', (first, second) => {
  const { layer, tabs, styles } = two()
  const before = styles()
  const painter = guestPainter()
  expect(painter.hold(1, true)).toBe(true)
  // The first lift puts the second tab's box where it would read as on screen: it is held all the same.
  expect(painter.hold(2, true)).toBe(true)
  painter.hold(first, false)
  // The layer stays lifted for the capture still being taken.
  expect([layer.style.transform, layer.style.opacity]).toEqual(['none', '0'])
  expect(tabs[second - 1]!.style.position).toBe('fixed')
  expect(tabs[first - 1]!.style.position).toBe('')
  painter.hold(second, false)
  expect(styles()).toEqual(before)
})

it('releases a tab that leaves the page before its release arrives, and leaves the other held', async () => {
  const { layer, tabs, styles } = two()
  const before = styles()
  const painter = guestPainter()
  painter.hold(1, true)
  painter.hold(2, true)
  tabs[0]!.remove()
  await Promise.resolve()
  expect(layer.style.transform).toBe('none')
  painter.hold(2, false)
  // Both were let go: the layer has its own styles again.
  expect(layer.style.cssText).toBe(before[1])
})

it('lets everything go when the page does', () => {
  const { styles } = two()
  const before = styles()
  const painter = guestPainter()
  painter.hold(1, true)
  painter.hold(2, true)
  window.dispatchEvent(new Event('pagehide'))
  expect(styles()).toEqual(before)
})

it('changes nothing on an ancestor that is not parking the tab', () => {
  const { shell } = two()
  const own = shell.style.cssText
  guestPainter().hold(1, true)
  expect(shell.style.cssText).toBe(own)
})

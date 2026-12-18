import assert from 'node:assert/strict'
import { test } from 'node:test'

import { aboutWindowChrome, mainWindowChrome } from './window-chrome.mjs'

test('macOS keeps the inset traffic lights and the translucent sidebar', () => {
  const chrome = mainWindowChrome('darwin')
  assert.equal(chrome.titleBarStyle, 'hiddenInset')
  assert.deepEqual(chrome.trafficLightPosition, { x: 14, y: 12 })
  assert.equal(chrome.vibrancy, 'sidebar')
  assert.equal(aboutWindowChrome('darwin').titleBarStyle, 'hidden')
})

test('elsewhere the window keeps its system frame, so it can be moved, resized and closed', () => {
  for (const platform of ['win32', 'linux']) {
    const chrome = mainWindowChrome(platform)
    assert.equal('titleBarStyle' in chrome, false, 'a hidden title bar on Windows removes the caption buttons and the drag strip')
    assert.equal('vibrancy' in chrome, false)
    assert.equal('backgroundColor' in chrome, false, 'a transparent background without vibrancy paints black')
    assert.equal(chrome.autoHideMenuBar, true, 'the menu stays reachable with Alt, out of the way otherwise')
    assert.deepEqual(aboutWindowChrome(platform), {})
  }
})

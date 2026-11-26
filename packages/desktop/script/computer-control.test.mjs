import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createComputerControl } from '../electron/computer-control.mjs'

function rig({ registered = true } = {}) {
  const windows = [], shortcuts = new Map(), calls = []
  class Window {
    constructor(options) { this.options = options; windows.push(this) }
    isDestroyed() { return this.destroyed === true }
    setIgnoreMouseEvents(...args) { calls.push(['ignoreMouse', ...args]) }
    setContentProtection(value) { calls.push(['protected', value]) }
    setAlwaysOnTop(...args) { calls.push(['top', ...args]) }
    setVisibleOnAllWorkspaces(...args) { calls.push(['spaces', ...args]) }
    async loadURL(url) { this.url = url }
    showInactive() { calls.push(['showInactive']) }
    close() { this.destroyed = true; calls.push(['close']) }
  }
  const globalShortcut = {
    register(key, callback) { calls.push(['register', key]); if (registered) shortcuts.set(key, callback); return registered },
    unregister(key) { shortcuts.delete(key); calls.push(['unregister', key]) },
  }
  const screen = {
    getCursorScreenPoint: () => ({ x: 1400, y: 500 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 1200, y: 20, width: 1000, height: 800 } }),
  }
  let stopped = 0
  const control = createComputerControl({ BrowserWindow: Window, globalShortcut, screen, stop: () => stopped++ })
  return { control, windows, shortcuts, calls, stopped: () => stopped }
}

test('control is visible, mouse transparent, on the active display and Esc exists only during a lease', async () => {
  const r = rig()
  assert.equal(r.shortcuts.size, 0)
  r.control.show({ conversationId: 'demo', agentName: 'Example Agent' })
  await Promise.resolve()
  assert.equal(r.windows.length, 1)
  assert.equal(r.windows[0].options.focusable, false)
  assert.equal(r.windows[0].options.webPreferences.sandbox, true)
  assert.ok(r.windows[0].options.x >= 1200)
  assert.equal(r.windows[0].options.title, 'HarnessDesk Computer Control')
  assert.ok(r.calls.some(c => c[0] === 'ignoreMouse' && c[1] === true))
  assert.ok(r.calls.some(c => c[0] === 'protected' && c[1] === true))
  assert.match(decodeURIComponent(r.windows[0].url), /Example Agent is using your computer/)
  r.shortcuts.get('Escape')()
  assert.equal(r.stopped(), 1)
  assert.equal(r.shortcuts.size, 0)
  assert.equal(r.windows[0].destroyed, true)
})

test('agent names are text, stale window completion cannot show after release, and repeated release is safe', async () => {
  const r = rig()
  r.control.show({ conversationId: 'demo', agentName: '<img src=x onerror=alert(1)>' })
  const url = decodeURIComponent(r.windows[0].url)
  assert.ok(url.includes('&lt;img'))
  assert.ok(!url.includes('<img'))
  r.control.show(null)
  r.control.show(null)
  await Promise.resolve()
  assert.equal(r.calls.filter(c => c[0] === 'showInactive').length, 0)
  assert.equal(r.shortcuts.size, 0)
})

test('failure to reserve Esc refuses control without leaving a window or shortcut', () => {
  const r = rig({ registered: false })
  assert.throws(() => r.control.show({ conversationId: 'demo', agentName: 'Example Agent' }), /Esc to stop/)
  assert.equal(r.windows.length, 0)
  assert.equal(r.shortcuts.size, 0)
})

test('every display carries the stop indicator throughout a lease and display changes rebuild it safely', async () => {
  const r = rig()
  const displays = [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }, { workArea: { x: 1000, y: 0, width: 1200, height: 800 } }]
  const listeners = new Map()
  // Supply a new controller with a display-aware screen through the same fake window constructor.
  const controller = createComputerControl({ BrowserWindow: class {
    constructor(options) { this.options = options; r.windows.push(this) }
    isDestroyed() { return !!this.destroyed }
    setIgnoreMouseEvents() {} setContentProtection() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {}
    async loadURL() {} showInactive() {} close() { this.destroyed = true }
  }, globalShortcut: { register: () => true, unregister() {} }, screen: {
    getAllDisplays: () => displays,
    on: (event, handler) => listeners.set(event, handler),
    removeListener: event => listeners.delete(event),
  }, stop() {} })
  controller.show({ conversationId: 'demo', agentName: 'Example Agent' })
  assert.equal(r.windows.length, 2)
  assert.ok(r.windows[0].options.x < 1000)
  assert.ok(r.windows[1].options.x >= 1000)
  displays.push({ workArea: { x: -1000, y: 0, width: 1000, height: 800 } })
  listeners.get('display-added')()
  assert.equal(r.windows.length, 5)
  assert.ok(r.windows.slice(0, 2).every(w => w.destroyed))
  controller.dispose()
  assert.equal(listeners.size, 0)
  assert.ok(r.windows.every(w => w.destroyed))
})

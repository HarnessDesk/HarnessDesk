import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createComputerControl } from '../electron/computer-control.mjs'

/**
 * `load` decides what each window's page load does: by default it resolves at
 * once; a test can hold it open or fail it.
 */
function rig({ registered = true, displays = null, load = async () => {}, readyMs } = {}) {
  const windows = [], shortcuts = new Map(), calls = [], listeners = new Map()
  class Window {
    constructor(options) {
      this.options = options
      this.handlers = {}
      // Electron reports 'closed' after any close, ours included.
      this.webContents = { on: (event, handler) => { this.handlers[event] = handler } }
      windows.push(this)
    }
    once(event, handler) { this.handlers[event] = handler }
    isDestroyed() { return this.destroyed === true }
    setIgnoreMouseEvents(...args) { calls.push(['ignoreMouse', ...args]) }
    setContentProtection(value) { calls.push(['protected', value]) }
    setAlwaysOnTop(...args) { calls.push(['top', ...args]) }
    setVisibleOnAllWorkspaces(...args) { calls.push(['spaces', ...args]) }
    loadURL(url) { this.url = url; return load(this) }
    showInactive() { this.shown = true; calls.push(['showInactive']) }
    getMediaSourceId() { return this.sourceId ?? `window:${1000 + windows.indexOf(this)}:0` }
    close() { this.destroyed = true; calls.push(['close']); this.handlers.closed?.() }
    /** Closed by something other than the indicator itself. */
    vanish() { this.destroyed = true; this.handlers.closed?.() }
    crash() { this.handlers['render-process-gone']?.() }
  }
  const globalShortcut = {
    register(key, callback) { calls.push(['register', key]); if (registered) shortcuts.set(key, callback); return registered },
    unregister(key) { shortcuts.delete(key); calls.push(['unregister', key]) },
  }
  const screen = {
    getCursorScreenPoint: () => ({ x: 1400, y: 500 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 1200, y: 20, width: 1000, height: 800 } }),
    ...(displays ? { getAllDisplays: () => displays } : {}),
    on: (event, handler) => listeners.set(event, handler),
    removeListener: event => listeners.delete(event),
  }
  const stoppedConversations = []
  const control = createComputerControl({ BrowserWindow: Window, globalShortcut, screen, stop: id => stoppedConversations.push(id), ...(readyMs ? { readyMs } : {}) })
  return { control, windows, shortcuts, calls, listeners, stoppedConversations, stopped: () => stoppedConversations.length }
}

const settled = () => new Promise(resolve => setImmediate(resolve))
const agent = { conversationId: 'demo', agentName: 'Example Agent' }

test('disposing before the app is ready leaves Electron APIs untouched', () => {
  const control = createComputerControl({
    screen: {
      get removeListener() { throw new Error("The 'screen' module can't be used before the app 'ready' event") },
    },
    globalShortcut: {
      get unregister() { assert.fail('No shortcut was registered') },
    },
  })
  assert.doesNotThrow(() => control.dispose())
})

test('control is visible, mouse transparent, on the active display and Esc exists only during a lease', async () => {
  const r = rig()
  assert.equal(r.shortcuts.size, 0)
  await r.control.show(agent)
  assert.equal(r.windows.length, 1)
  assert.equal(r.windows[0].shown, true)
  assert.equal(r.windows[0].options.focusable, false)
  assert.equal(r.windows[0].options.webPreferences.sandbox, true)
  assert.ok(r.windows[0].options.x >= 1200)
  assert.equal(r.windows[0].options.title, 'HarnessDesk Computer Control')
  assert.ok(r.calls.some(c => c[0] === 'ignoreMouse' && c[1] === true))
  assert.ok(r.calls.some(c => c[0] === 'protected' && c[1] === true))
  assert.match(decodeURIComponent(r.windows[0].url), /Example Agent is using your computer/)
  r.shortcuts.get('Escape')()
  assert.equal(r.stopped(), 1)
  assert.deepEqual(r.stoppedConversations, [agent.conversationId])
  assert.equal(r.shortcuts.size, 0)
  assert.equal(r.windows[0].destroyed, true)
})

test('an older Escape callback leaves the new indicator and its lease alone', async () => {
  const r = rig()
  await r.control.show(agent)
  const oldEscape = r.shortcuts.get('Escape')
  const next = { conversationId: 'next', agentName: 'Example Agent' }
  await r.control.show(next)
  oldEscape()
  assert.equal(r.stopped(), 0)
  assert.equal(r.windows.at(-1).isDestroyed(), false)
  r.shortcuts.get('Escape')()
  assert.deepEqual(r.stoppedConversations, [next.conversationId])
})

test('agent names are text, a release before the page loads refuses control, and repeated release is safe', async () => {
  const r = rig()
  const shown = r.control.show({ conversationId: 'demo', agentName: '<img src=x onerror=alert(1)>' })
  const url = decodeURIComponent(r.windows[0].url)
  assert.ok(url.includes('&lt;img'))
  assert.ok(!url.includes('<img'))
  r.control.show(null)
  r.control.show(null)
  await assert.rejects(shown, /stopped before its indicator appeared/)
  assert.equal(r.calls.filter(c => c[0] === 'showInactive').length, 0)
  assert.equal(r.shortcuts.size, 0)
})

test('failure to reserve Esc refuses control without leaving a window or shortcut', () => {
  const r = rig({ registered: false })
  assert.throws(() => r.control.show(agent), /Esc to stop/)
  assert.equal(r.windows.length, 0)
  assert.equal(r.shortcuts.size, 0)
})

test('control is granted only once every display shows the indicator', async () => {
  const pending = []
  const r = rig({
    displays: [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }, { workArea: { x: 1000, y: 0, width: 1200, height: 800 } }],
    load: () => new Promise(resolve => pending.push(resolve)),
  })
  let granted = false
  const shown = r.control.show(agent).then(() => { granted = true })
  pending[0]()
  await settled()
  assert.equal(granted, false)
  assert.equal(r.windows.filter(w => w.shown).length, 0)
  pending[1]()
  await shown
  assert.equal(r.windows.filter(w => w.shown).length, 2)
})

test('a page that never loads refuses control and leaves no window or shortcut', async () => {
  const r = rig({ load: () => new Promise(() => {}), readyMs: 10 })
  await assert.rejects(r.control.show(agent), /did not appear/)
  assert.ok(r.windows.every(w => w.destroyed && !w.shown))
  assert.equal(r.shortcuts.size, 0)
  assert.equal(r.listeners.size, 0)
})

test('a display change keeps the indicator up until its replacement shows', async () => {
  const displays = [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }, { workArea: { x: 1000, y: 0, width: 1200, height: 800 } }]
  let held = null
  const r = rig({ displays, load: () => held ? new Promise(resolve => held.push(resolve)) : Promise.resolve() })
  await r.control.show(agent)
  assert.equal(r.windows.length, 2)
  assert.ok(r.windows[0].options.x < 1000)
  assert.ok(r.windows[1].options.x >= 1000)
  displays.push({ workArea: { x: -1000, y: 0, width: 1000, height: 800 } })
  held = []
  r.listeners.get('display-added')()
  assert.equal(r.windows.length, 5)
  await settled()
  // The old pair is still on screen while the new set loads.
  assert.ok(r.windows.slice(0, 2).every(w => w.shown && !w.destroyed))
  for (const resolve of held) resolve()
  await settled()
  assert.ok(r.windows.slice(0, 2).every(w => w.destroyed))
  assert.ok(r.windows.slice(2).every(w => w.shown && !w.destroyed))
  assert.equal(r.stopped(), 0)
  r.control.dispose()
  assert.equal(r.listeners.size, 0)
  assert.ok(r.windows.every(w => w.destroyed))
})

test('a replacement that cannot show takes control away rather than act unseen', async () => {
  const displays = [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }]
  let fail = false
  const r = rig({ displays, load: async () => { if (fail) throw new Error('load failed') } })
  await r.control.show(agent)
  fail = true
  displays.push({ workArea: { x: 1000, y: 0, width: 1000, height: 800 } })
  r.listeners.get('display-added')()
  await settled()
  assert.equal(r.stopped(), 1)
  assert.equal(r.shortcuts.size, 0)
  assert.ok(r.windows.every(w => w.destroyed))
})

test('a shown indicator that closes or whose page dies takes control away', async () => {
  for (const loss of ['vanish', 'crash']) {
    const r = rig({ displays: [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }, { workArea: { x: 1000, y: 0, width: 1000, height: 800 } }] })
    await r.control.show(agent)
    r.windows[1][loss]()
    assert.equal(r.stopped(), 1, loss)
    assert.equal(r.shortcuts.size, 0, loss)
    assert.equal(r.windows[0].destroyed, true, loss)
    assert.equal(r.listeners.size, 0, loss)
  }
})

test('closing the indicator ourselves never counts as losing it', async () => {
  const displays = [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }]
  const r = rig({ displays })
  await r.control.show(agent)
  displays.push({ workArea: { x: 1000, y: 0, width: 1000, height: 800 } })
  r.listeners.get('display-added')()
  await settled()
  assert.equal(r.windows[0].destroyed, true)
  r.control.show(null)
  await r.control.show(agent)
  r.control.dispose()
  assert.equal(r.stopped(), 0)
})

test('a page that dies before it shows refuses control', async () => {
  let resolve
  const r = rig({ load: () => new Promise(done => { resolve = done }) })
  const shown = r.control.show(agent)
  r.windows[0].crash()
  resolve()
  await assert.rejects(shown, /was closed, so control was not granted/)
  assert.equal(r.windows[0].shown, undefined)
  assert.equal(r.stopped(), 0)
  assert.equal(r.shortcuts.size, 0)
})

test('a phone using this computer shows its own name, and Esc stops it by the phone’s lease', async () => {
  const r = rig()
  const phone = { conversationId: 'phone:AAAAAAAAAAAAAAAAAAAAAA', agentName: 'Jane’s iPhone <b>' }
  await r.control.show(phone)
  const html = decodeURIComponent(r.windows[0].url.slice(r.windows[0].url.indexOf(',') + 1))
  assert.match(html, /aria-label="Jane’s iPhone &lt;b&gt; is using your computer · Esc to stop"/)
  assert.equal(html.includes('<b>'), false)
  r.shortcuts.get('Escape')()
  assert.deepEqual(r.stoppedConversations, ['phone:AAAAAAAAAAAAAAAAAAAAAA'])
})

test('the indicator names its windows by their system numbers, and only the ones on screen', async () => {
  const displays = [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }, { workArea: { x: 1000, y: 0, width: 1000, height: 800 } }]
  const r = rig({ displays })
  assert.deepEqual(r.control.windowNumbers(), [])
  await r.control.show({ conversationId: 'phone:1', agentName: 'Jane’s iPhone' })
  assert.deepEqual(r.control.windowNumbers(), [1000, 1001])
  // A window whose number cannot be read is not named, and so is not looked through.
  r.windows[1].sourceId = 'screen:0:0'
  assert.deepEqual(r.control.windowNumbers(), [1000])
  await r.control.show(null)
  assert.deepEqual(r.control.windowNumbers(), [])
})

test('the indicator claims its own windows, only while they are its own', async () => {
  const r = rig()
  assert.equal(r.control.owns({}), false)
  await r.control.show(agent)
  const [indicator] = r.windows
  assert.equal(r.control.owns(indicator), true)
  assert.equal(r.control.owns({}), false, 'an app window is not the indicator’s')
  r.control.show(null)
  assert.equal(r.control.owns(indicator), false, 'a released indicator is no longer claimed')
  assert.equal(r.stopped(), 0)
})

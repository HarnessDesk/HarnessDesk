import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')

test('the View menu zooms through the app’s Text size, on = as well as +, with the platform’s main modifier', () => {
  const calls = []
  const sandbox = { mainWindow: { webContents: { send: (...args) => calls.push(args) } },
    process: { platform: 'darwin' },
    updateMenuItem: null, commandLineTool: { available: false }, showAbout() {}, menuBarVisible: false,
    appPages: { owns: guest => guest.id === 16 },
    Menu: { buildFromTemplate: template => template, setApplicationMenu: template => { sandbox.menu = template } } }
  const menu = source.slice(source.indexOf('const buildMenu = () => {'), source.indexOf('/**', source.indexOf('const buildMenu = () => {')))
  const send = source.slice(source.indexOf('const sendShortcut = (name) => {'), source.indexOf('const browserEngine'))
  let focused = null
  sandbox.webContents = { getFocusedWebContents: () => focused }
  vm.runInNewContext(`${send}\n${menu}\nbuildMenu()`, sandbox)
  const view = sandbox.menu.find(item => item.label === 'View')
  assert.equal(view.submenu.some(item => ['zoomIn', 'zoomOut', 'resetZoom'].includes(item.role)), false)
  for (const [accelerator, name] of [['CmdOrCtrl+=', 'zoom-in'], ['CmdOrCtrl+Plus', 'zoom-in'], ['CmdOrCtrl+-', 'zoom-out'], ['CmdOrCtrl+0', 'zoom-reset']]) {
    const item = view.submenu.find(entry => entry.accelerator === accelerator)
    assert.ok(item, accelerator)
    item.click()
    assert.deepEqual(calls.at(-1), ['harnessdesk:shortcut', name])
  }
  // A focused page in the browser pane keeps its own zoom.
  focused = { id: 15, getType: () => 'webview', getZoomLevel: () => 0, setZoomLevel: () => assert.fail('The renderer owns preview zoom') }
  view.submenu.find(entry => entry.accelerator === 'CmdOrCtrl+=').click()
  assert.deepEqual(calls.at(-1), ['harnessdesk:shortcut', 'browser-zoom-in:15'])
  view.submenu.find(entry => entry.accelerator === 'CmdOrCtrl+0').click()
  assert.deepEqual(calls.at(-1), ['harnessdesk:shortcut', 'browser-zoom-reset:15'])
  // A plugin's own screen is no browser tab: its zoom keys are the app's Text size.
  focused = { id: 16, getType: () => 'webview' }
  view.submenu.find(entry => entry.accelerator === 'CmdOrCtrl+=').click()
  assert.deepEqual(calls.at(-1), ['harnessdesk:shortcut', 'zoom-in'])
})

for (const [platform, main, other] of [['darwin', 'meta', 'control'], ['win32', 'control', 'meta'], ['linux', 'control', 'meta']]) {
  test(`a page can consume other keys, but its zoom chords reach the owning window once (${platform})`, () => {
    const messages = []
    let agentTyping = false
    const handlers = new Map()
    const guest = {
      id: 47,
      on: (name, handler) => handlers.set(name, handler),
      setWindowOpenHandler() {},
    }
    const sandbox = {
      process: { platform },
      window: { webContents: {
        on: (_name, handler) => handler(null, guest),
        send: (...args) => messages.push(args),
      } },
      browserEngine: { profileOfSession: () => 'fixture' },
      // A key an agent types in the page is the page's alone.
      allowBrowserShortcuts: () => !agentTyping,
      // An app page is the app pages' to look after; this guest is a browser tab.
      appPages: { adopt: () => false },
      watchDownloads() {},
    }
    const start = source.indexOf("  window.webContents.on('did-attach-webview'")
    const end = source.indexOf('  // Nothing in this app should navigate', start)
    vm.runInNewContext(source.slice(start, end), sandbox)
    const onInput = handlers.get('before-input-event')
    assert.equal(typeof onInput, 'function')
    // Consuming the key here also keeps it from the menu, so one press is one step.
    const press = (key, overrides = {}) => {
      let consumed = 0
      onInput({ preventDefault: () => { consumed++ } }, { type: 'keyDown', key, [main]: true, ...overrides })
      return consumed
    }
    assert.equal(press('='), 1)
    assert.equal(press('+', { shift: true }), 1)
    assert.equal(press('-'), 1)
    assert.equal(press('0'), 1)
    assert.equal(press('=', { type: 'keyUp' }), 0)
    assert.equal(press('=', { [main]: false }), 0)
    // The other modifier is the page's: Control-= on macOS, the Windows or Super key elsewhere.
    assert.equal(press('=', { [main]: false, [other]: true }), 0)
    assert.equal(press('=', { [other]: true }), 0)
    // AltGr arrives as Control with Alt, and is typing.
    assert.equal(press('=', { alt: true }), 0)
    assert.equal(press('=', { isComposing: true }), 0)
    assert.equal(press('p'), 0)
    agentTyping = true
    assert.equal(press('='), 0)
    assert.deepEqual(messages, ['in', 'in', 'out', 'reset'].map(action => [
      'harnessdesk:shortcut', `browser-zoom-${action}:47`,
    ]))
  })
}

test('every zoom name the menu sends is one the app’s shortcut handler answers', () => {
  // The two ends live in different packages and nothing type-checks across
  // the bridge, so a renamed action would compile and never fire. The
  // renderer half of the behaviour is App.settings.test.tsx.
  const app = readFileSync(new URL('../../ui/src/app/App.tsx', import.meta.url), 'utf8')
  const sent = [...source.matchAll(/zoomShortcut\('([^']+)'/g)].map(match => match[1])
  assert.deepEqual([...new Set(sent)].sort(), ['zoom-in', 'zoom-out', 'zoom-reset'])
  for (const name of sent) assert.ok(app.includes(`case '${name}':`), `${name} has no case in App.tsx`)
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')

test('the View menu zooms through the app’s Text size, on ⌘= as well as ⌘+', () => {
  const calls = []
  const sandbox = { mainWindow: { webContents: { send: (...args) => calls.push(args) } },
    process: { platform: 'darwin' },
    updateMenuItem: null, commandLineTool: { available: false }, showAbout() {}, menuBarVisible: false,
    Menu: { buildFromTemplate: template => template, setApplicationMenu: template => { sandbox.menu = template } } }
  const menu = source.slice(source.indexOf('const buildMenu = () => {'), source.indexOf('/**', source.indexOf('const buildMenu = () => {')))
  const send = source.slice(source.indexOf('const sendShortcut = (name) => {'), source.indexOf('const browserEngine'))
  let focused = null
  sandbox.webContents = { getFocusedWebContents: () => focused }
  vm.runInNewContext(`${send}\n${menu}\nbuildMenu()`, sandbox)
  const view = sandbox.menu.find(item => item.label === 'View')
  assert.equal(view.submenu.some(item => ['zoomIn', 'zoomOut', 'resetZoom'].includes(item.role)), false)
  for (const [accelerator, name] of [['Cmd+=', 'zoom-in'], ['Cmd+Plus', 'zoom-in'], ['Cmd+-', 'zoom-out'], ['Cmd+0', 'zoom-reset']]) {
    const item = view.submenu.find(entry => entry.accelerator === accelerator)
    assert.ok(item, accelerator)
    item.click()
    assert.deepEqual(calls.at(-1), ['harnessdesk:shortcut', name])
  }
  // A focused page in the browser pane keeps its own zoom.
  let level = 0
  focused = { getType: () => 'webview', getZoomLevel: () => level, setZoomLevel: (next) => { level = next } }
  const before = calls.length
  view.submenu.find(entry => entry.accelerator === 'Cmd+=').click()
  assert.equal(level, 0.5)
  view.submenu.find(entry => entry.accelerator === 'Cmd+0').click()
  assert.equal(level, 0)
  assert.equal(calls.length, before)
})

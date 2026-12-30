import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { finishingMenuTemplate, finishingSummary } from './keep-running.mjs'
import { trayMenuTemplate } from './tray-menu.mjs'

const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))

test('application and tray Quit controls send an explicit request from the person', () => {
  const calls = []
  const sandbox = {
    process: { platform: 'darwin' }, menuBarVisible: true,
    updateMenuItem: null, commandLineTool: { available: false },
    Menu: { buildFromTemplate: value => value, setApplicationMenu: value => { sandbox.menu = value } },
    trayMenuTemplate, traySummary: { agents: [] }, glyph: () => null,
    quitController: { quitFromUser: () => calls.push('Quit'), force: () => calls.push('stop agents') },
    finishingSummary, finishingMenuTemplate, createTray() {},
    tray: { setTitle() {}, setToolTip() {}, setContextMenu: value => { sandbox.finishing = value } },
  }
  vm.runInNewContext(`${section('const buildMenu = () => {', '/**')}
    ${section('const buildTrayMenu = () =>', 'const setMenuBarVisible =')}
    ${section('const showFinishing =', 'const enterBackground =')}
    buildMenu(); globalThis.statusMenu = buildTrayMenu(); showFinishing(1)`, sandbox)
  const appQuit = sandbox.menu[0].submenu.find(item => item.label === 'Quit HarnessDesk')
  assert.equal(appQuit.accelerator, 'CmdOrCtrl+Q')
  assert.equal(appQuit.role, undefined, 'a native role would bypass our click handler')
  appQuit.click()
  sandbox.statusMenu.find(item => item.label === 'Quit HarnessDesk').click()
  sandbox.finishing.find(item => item.label === 'Quit Now (stops the agents)').click()
  assert.deepEqual(calls, ['Quit', 'Quit', 'stop agents', 'Quit'])
})

// Electron's own Quit item has no key on Windows, and a key there would quit at once when nothing runs.
for (const [platform, key] of [['darwin', 'CmdOrCtrl+Q'], ['linux', 'CmdOrCtrl+Q'], ['win32', undefined]]) {
  test(`the application menu's Quit ${key ? `answers ${key}` : 'has no key'} on ${platform}`, () => {
    const calls = []
    const sandbox = {
      process: { platform }, menuBarVisible: false,
      updateMenuItem: null, commandLineTool: { available: false },
      Menu: { buildFromTemplate: value => value, setApplicationMenu: value => { sandbox.menu = value } },
      quitController: { quitFromUser: () => calls.push('Quit') },
    }
    vm.runInNewContext(`${section('const buildMenu = () => {', '/**')}\nbuildMenu()`, sandbox)
    const quit = sandbox.menu[0].submenu.find(item => item.label === 'Quit HarnessDesk')
    assert.equal(quit.accelerator, key)
    quit.click()
    assert.deepEqual(calls, ['Quit'], 'the item itself still quits')
  })
}

test('View restores the menu bar item without requiring the missing item itself', () => {
  const choices = []
  const sandbox = {
    process: { platform: 'darwin' },
    menuBarVisible: false, setMenuBarVisible: value => choices.push(value),
    updateMenuItem: null, commandLineTool: { available: false },
    Menu: { buildFromTemplate: value => value, setApplicationMenu: value => { sandbox.menu = value } },
  }
  vm.runInNewContext(`${section('const buildMenu = () => {', '/**')}\nbuildMenu()`, sandbox)
  const choice = sandbox.menu.find(item => item.label === 'View').submenu.find(item => item.label === 'Show Menu Bar Icon')
  assert.ok(choice)
  assert.equal(choice.type, 'checkbox')
  assert.equal(choice.checked, false)
  choice.click({ checked: true })
  assert.deepEqual(choices, [true])
})

for (const platform of ['linux', 'win32']) test(`View omits the macOS status-item toggle on ${platform}`, () => {
  const sandbox = {
    process: { platform }, menuBarVisible: false,
    updateMenuItem: null, commandLineTool: { available: false },
    Menu: { buildFromTemplate: value => value, setApplicationMenu: value => { sandbox.menu = value } },
  }
  vm.runInNewContext(`${section('const buildMenu = () => {', '/**')}\nbuildMenu()`, sandbox)
  const items = sandbox.menu.find(item => item.label === 'View').submenu
  assert.equal(items.some(item => item.label === 'Show Menu Bar Icon'), false)
})

test('changing menu bar visibility saves the choice, disposes the item and refreshes the menu', () => {
  const calls = []
  const sandbox = {
    menuBarVisible: true, menuBarPreferenceFile: '/synthetic/menu-bar.json',
    tray: { destroy: () => calls.push('destroy') },
    writeMenuBarPreference: (_file, value) => calls.push(['save', value]),
    createTray: () => calls.push('create'), buildMenu: () => calls.push('menu'),
    logger: { warn: () => calls.push('warn') },
  }
  vm.runInNewContext(`${section('const setMenuBarVisible = (visible) => {', 'const createTray =')}\nsetMenuBarVisible(false)\nsetMenuBarVisible(true)`, sandbox)
  assert.equal(sandbox.menuBarVisible, true)
  assert.equal(sandbox.tray, null)
  assert.deepEqual(calls, [['save', false], 'destroy', 'menu', ['save', true], 'create', 'menu'])
})


test('native usage rows use a standard icon column with or without a reading', () => {
  const small = { getSize: () => ({ width: 16, height: 16 }) }
  // Retain the old compositor seam: putting it back in the real wiring must
  // fail this test rather than quietly reserve its transparent 95px canvas.
  const wide = { getSize: () => ({ width: 95, height: 16 }) }
  const sandbox = {
    Menu: { buildFromTemplate: value => value }, trayMenuTemplate,
    traySummary: { agents: [
      { id: 'signin', name: 'Workspace', detail: 'Sign in', needsSignIn: true, left: null, brand: 'agent' },
      { id: 'reading', name: 'Review', detail: '71% left', needsSignIn: false, left: 71, brand: 'agent' },
    ] },
    glyph: () => small, markFor: () => small, meterIcon: () => wide,
  }
  vm.runInNewContext(`${section('const buildTrayMenu = () =>', 'const setMenuBarVisible =')}\nresult = buildTrayMenu()`, sandbox)
  const usage = sandbox.result.find(item => item.label === 'Usage').submenu
  const rows = usage.filter(item => item.icon)
  assert.equal(rows.length, 3)
  for (const row of rows) assert.equal(row.icon.getSize().width, 16, row.label)
})

test('the actual native menu glyph assets fit the standard 16px column', () => {
  for (const directory of ['menu', 'brands']) {
    const root = new URL(`./assets/${directory}/`, import.meta.url)
    for (const file of readdirSync(root).filter(file => file.endsWith('.png') && !file.includes('@2x'))) {
      const png = readFileSync(new URL(file, root))
      assert.equal(png.readUInt32BE(16), 16, `${directory}/${file} width`)
      assert.equal(png.readUInt32BE(20), 16, `${directory}/${file} height`)
    }
  }
})

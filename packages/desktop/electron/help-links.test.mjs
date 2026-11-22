import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { helpLinks } from './help-links.mjs'

const source = readFileSync(new URL('./main.mjs', import.meta.url), 'utf8')

test('every help link is the project\'s own docs, changelog or issue form', () => {
  for (const packaged of [true, false]) {
    for (const url of Object.values(helpLinks({ version: '1.2.3', packaged }))) {
      const { protocol, hostname, pathname } = new URL(url)
      assert.equal(protocol, 'https:')
      assert.ok(hostname === 'harnessdesk.app' || (hostname === 'github.com' && pathname.startsWith('/HarnessDesk/HarnessDesk/')), url)
    }
  }
})

test('What\'s New is the running version\'s release, or the changelog for a build with no release', () => {
  assert.equal(helpLinks({ version: '1.2.3', packaged: true }).whatsNew, 'https://github.com/HarnessDesk/HarnessDesk/releases/tag/v1.2.3')
  assert.equal(helpLinks({ version: '1.2.3', packaged: false }).whatsNew, 'https://github.com/HarnessDesk/HarnessDesk/blob/main/CHANGELOG.md')
})

test('the Help menu lists documentation, shortcuts, what is new and a report, with diagnostics last', async () => {
  const calls = []
  const opened = []
  const sandbox = { mainWindow: { webContents: { send: (...args) => calls.push(args) } },
    process: { platform: 'darwin' }, app: { getVersion: () => '1.2.3', isPackaged: true },
    shell: { openExternal: url => opened.push(url), openPath: () => {} }, helpLinks, join: (...parts) => parts.join('/'), stateDir: '/state',
    showMainWindow: async () => {}, updateMenuItem: null, commandLineTool: { available: false }, showAbout() {}, menuBarVisible: false,
    Menu: { buildFromTemplate: template => template, setApplicationMenu: template => { sandbox.menu = template } } }
  const menu = source.slice(source.indexOf('const buildMenu = () => {'), source.indexOf('/**', source.indexOf('const buildMenu = () => {')))
  const send = source.slice(source.indexOf('const sendShortcut = (name) => {'), source.indexOf('/**', source.indexOf('const sendShortcut = (name) => {')))
  vm.runInNewContext(`${send}\n${menu}\nbuildMenu()`, sandbox)
  const help = sandbox.menu.find(item => item.role === 'help')
  assert.deepEqual(Array.from(help.submenu, item => item.label).filter(Boolean),
    ['Documentation', 'Keyboard Shortcuts', "What's New", 'Report an Issue…', 'Open Diagnostics Folder'])
  assert.equal(help.submenu.at(-2)?.type, 'separator')
  await help.submenu.find(item => item.label === 'Keyboard Shortcuts').click()
  assert.deepEqual(Array.from(calls, call => Array.from(call)), [['harnessdesk:shortcut', 'shortcuts']])
  for (const label of ['Documentation', "What's New", 'Report an Issue…']) help.submenu.find(item => item.label === label).click()
  const links = helpLinks({ version: '1.2.3', packaged: true })
  assert.deepEqual(Array.from(opened), [links.documentation, links.whatsNew, links.reportIssue])
})


test('Keyboard Shortcuts reopens a closed window and sends only once it is ready', async () => {
  const calls = []
  let ready
  let shown = 0
  const sandbox = { mainWindow: null,
    showMainWindow: () => {
      shown++
      return new Promise(resolve => { ready = () => {
        sandbox.mainWindow = { webContents: { send: (...args) => calls.push(args) } }
        resolve()
      } })
    },
    process: { platform: 'darwin' }, app: { getVersion: () => '1.2.3', isPackaged: true },
    shell: {}, helpLinks, stateDir: '/state', updateMenuItem: null,
    commandLineTool: { available: false }, showAbout() {}, menuBarVisible: false,
    Menu: { buildFromTemplate: template => template, setApplicationMenu: template => { sandbox.menu = template } } }
  const menu = source.slice(source.indexOf('const buildMenu = () => {'), source.indexOf('/**', source.indexOf('const buildMenu = () => {')))
  const send = source.slice(source.indexOf('const sendShortcut = (name) => {'), source.indexOf('/**', source.indexOf('const sendShortcut = (name) => {')))
  vm.runInNewContext(`${send}\n${menu}\nbuildMenu()`, sandbox)
  sandbox.menu.find(item => item.role === 'help').submenu.find(item => item.label === 'Keyboard Shortcuts').click()
  assert.equal(shown, 1)
  assert.deepEqual(calls, [])
  ready()
  await Promise.resolve()
  assert.deepEqual(Array.from(calls, call => Array.from(call)), [['harnessdesk:shortcut', 'shortcuts']])
})

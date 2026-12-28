import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

/**
 * The renderer bridge is a wire with two ends in different files, and
 * nothing type-checks across it: a channel renamed in `main.mjs` but not in
 * `preload.cjs` compiles, ships, and simply never fires. The browser pane
 * alone runs seven channels through it — the driven guest, the request to
 * front a tab, a screenshot, clearing data, a link a page tried to open —
 * and each silent failure looks like a different bug.
 *
 * So both ends are read as text and matched. This is a spelling test, not a
 * behaviour test; the behaviour needs a real Electron and belongs to the
 * app, not to `node --test`.
 */

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, name), 'utf8')

const main = [
  read('main.mjs'),
  read('app-updates.mjs'),
  read('prompt-link.mjs'),
  read('browser-engine.mjs'),
  read('browser-scopes.mjs').replaceAll('ipc.on(', 'ipcMain.on('),
  read('app-pages.mjs'),
].join('\n')
// A plugin's page has a preload of its own; its channels are part of the same wire.
const preload = [read('preload.cjs'), read('app-preload.cjs')].join('\n')

const found = (source, pattern) => [...source.matchAll(pattern)].map((match) => match[1]).sort()
const unique = (list) => [...new Set(list)]

const mainReceives = unique(found(main, /ipcMain\.(?:on|handle)\('([^']+)'/g))
const mainSends = unique(found(main, /(?:webContents\.send|guest\.postMessage)\('([^']+)'/g))
const preloadSends = unique(found(preload, /ipcRenderer\.(?:send|invoke)\('([^']+)'/g))
const preloadReceives = unique(found(preload, /(?:ipcRenderer\.on|shareIpc)\('([^']+)'/g))

test('every channel the renderer speaks on is one the shell listens to', () => {
  assert.deepEqual(preloadSends, mainReceives)
})

test('every channel the shell speaks on is one the renderer listens to', () => {
  assert.deepEqual(mainSends, preloadReceives)
})

test('the browser pane’s own channels are all present', () => {
  // Named rather than counted, so removing one is a failing test and not a
  // quietly smaller number.
  for (const channel of [
    'harnessdesk:browser-ready',
    'harnessdesk:browser-gone',
    'harnessdesk:browser-focused',
    'harnessdesk:browser-painting',
    'harnessdesk:browser-links',
  ]) {
    assert.ok(mainReceives.includes(channel), `${channel} is not handled in the shell`)
  }
  for (const channel of ['harnessdesk:browser-save-screenshot', 'harnessdesk:browser-clear-data']) {
    assert.ok(main.includes(`ipcMain.handle('${channel}'`), `${channel} must answer, not just listen`)
  }
  for (const channel of ['harnessdesk:browser-show', 'harnessdesk:browser-close', 'harnessdesk:browser-focus', 'harnessdesk:browser-paint', 'harnessdesk:browser-open-tab', 'harnessdesk:browser-download']) {
    assert.ok(mainSends.includes(channel), `${channel} is never sent`)
  }
  // A page's download is caught, not dropped: the guest sessions are watched
  // on attach, and the renderer may only reveal a file the shell saved.
  assert.match(main, /will-download/)
  assert.match(main.slice(main.indexOf("ipcMain.on('harnessdesk:browser-reveal-download'")), /downloadedPaths\.has\(path\)/)
})

test('the profile picture can request a native Dock icon', () => {
  assert.ok(preloadSends.includes('harnessdesk:set-dock-icon'), 'preload does not send the Dock icon channel')
  assert.ok(mainReceives.includes('harnessdesk:set-dock-icon'), 'main does not receive the Dock icon channel')
  assert.match(main, /ipcMain\.on\('harnessdesk:set-dock-icon'/)
})

test('the shell awaits a fronted profile before sending a command', () => {
  const engine = read('browser-scopes.mjs')
  const send = engine.slice(engine.indexOf('send: (method, params, options) =>'))
  assert.match(send, /await front\(profile, wc, input\)/)
  assert.ok(send.indexOf('await front(profile, wc, input)') < send.indexOf('sendToPage(wc, method'))
  assert.match(engine, /event\.sender === currentWindow\(\)\?\.webContents/)
  assert.match(engine, /wc\.hostWebContents !== currentWindow\(\)\?\.webContents/)
  assert.match(engine, /wc\.session === sessionForPartition/)
})

test('a screenshot can only be taken of a tab the pane itself named', () => {
  // Otherwise the renderer could point the debugger at the app's own window.
  const shell = read('main.mjs')
  const handler = shell.slice(shell.indexOf("ipcMain.handle('harnessdesk:browser-save-screenshot'"))
  assert.match(handler.slice(0, 400), /browserEngine\.knows\(id\)/)
})

/**
 * The window-drag region, from the renderer's side.
 *
 * `-webkit-app-region: drag` is what lets a person move the window by its
 * chrome, and Electron computes it geometrically rather than by ancestry:
 * the header contributes one draggable rectangle, and *anything* drawn over
 * that rectangle is visible but inert unless it declares its own `no-drag`.
 * A right-click menu on a browser tab opened, looked right, and did nothing
 * for exactly this reason. The rule lives in the renderer's stylesheets but
 * the consequence is the shell's, so it is checked here, where the shell's
 * other window concerns are.
 */
const ui = join(here, '..', '..', 'ui', 'src')

test('floating panels opt out of the window-drag region', () => {
  // S17 moved both floating plates to the shared popup contract.
  const file = 'design/ui/popup.css', rule = '[data-popup-kind]'
  const css = readFileSync(join(ui, file), 'utf8')
  const from = css.indexOf(rule)
  assert.ok(from !== -1, `${file} has no ${rule}`)
  const block = css.slice(from, css.indexOf('}', from))
  assert.match(block, /-webkit-app-region:\s*no-drag/, `${file} ${rule} must be no-drag`)
  const popover = readFileSync(join(ui, 'design/patterns/Popover.tsx'), 'utf8')
  assert.match(popover, /<PopoverPopup[\s\S]{0,200}data-popup-kind=/, 'the portalled Popover plate uses the checked contract')
  assert.match(popover, /data-slot="popover-surface"[\s\S]{0,100}data-popup-kind=/, 'the inline Popover plate uses the checked contract')
  const menu = readFileSync(join(ui, 'design/patterns/Menu.tsx'), 'utf8')
  assert.match(menu, /className=\{cn\(styles.surface, floatingMotion\)\}[\s\S]{0,100}data-popup-kind=/, 'the context-menu plate uses the checked contract')
  assert.match(readFileSync(join(ui, 'design/index.ts'), 'utf8'), /import '\.\/ui\/popup.css'/, 'the shared contract is loaded by the public design entrypoint')

})

test('the browser pane puts its tab strip in a no-drag box', () => {
  // Its native controls now live below the shell's one bar, in the canonical controls role.
  const browser = readFileSync(join(ui, 'components/BrowserPane.tsx'), 'utf8')
  const controls = readFileSync(join(ui, 'design/patterns/ToolBody.tsx'), 'utf8')
  assert.match(browser, /<ToolBodyControls>(?:(?!<\/ToolBodyControls>)[\s\S])*?<DocumentTabStrip\b/)
  assert.match(controls, /data-slot="tool-controls"[\s\S]{0,100}hd-no-drag/, 'the native control box must be no-drag')
})

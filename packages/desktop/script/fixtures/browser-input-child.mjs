import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { app, BrowserWindow, Menu, session, webContents } from 'electron'
import { allowBrowserShortcuts } from '../../electron/browser-input.mjs'
import { createProfileBrowserEngine } from '../../electron/browser-scopes.mjs'

const url = html => 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
const primary = process.platform === 'darwin' ? 4 : 2
const fieldState = id => `(() => {
  const field = document.getElementById('${id}')
  return {
    value: field.value, start: field.selectionStart, end: field.selectionEnd,
    active: document.activeElement.id, focused: document.hasFocus(),
    keys: window.keys ?? [],
  }
})()`
const key = async (sender, value, { key = value, code = 'Key' + value.toUpperCase(),
  vk = value.toUpperCase().charCodeAt(0), modifiers = 0, text, release = false } = {}) => {
  const params = { key, code, windowsVirtualKeyCode: vk, modifiers }
  await sender.send('Input.dispatchKeyEvent', { ...params, type: text === undefined ? 'rawKeyDown' : 'keyDown', text })
  const sendUp = release ? sender.release : sender.send
  await sendUp('Input.dispatchKeyEvent', { ...params, type: 'keyUp' })
}
const eventually = async (read, expected, message) => {
  const deadline = Date.now() + 2500
  while (true) {
    const actual = await read()
    try {
      assert.deepEqual(actual, expected, message)
      return
    } catch (error) {
      if (Date.now() >= deadline) throw error
      await pause(20)
    }
  }
}

async function run() {
  let shortcuts = 0
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Team', submenu: [{ label: 'New Team', accelerator: 'CommandOrControl+N', click: () => shortcuts++ }] },
  ]))
  const win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true } })
  const desk = win.webContents
  const ipc = new EventEmitter()
  const engine = createProfileBrowserEngine({
    ipc, contents: webContents, sessionForPartition: name => session.fromPartition(name),
    window: () => win, show: () => win, allowedProfile: () => false, keep: () => false,
  })
  const page = '<form id="login" onsubmit="event.preventDefault(); window.submits = (window.submits || 0) + 1"><input id="field"></form>' +
    '<button id="menu" style="display:block" onclick="this.textContent = document.hasFocus() ? \'Open\' : \'Closed\'">Menu</button>' +
    '<script>window.keys = []; addEventListener("keydown", e => keys.push(e.key)); addEventListener("blur", () => menu.textContent = "Closed")</script>'
  const attached = once(desk, 'did-attach-webview')
  await win.loadURL(url(`<textarea id="composer">draft</textarea>
    <script>window.keys = []; addEventListener('keydown', e => keys.push(e.key))</script>
    <webview id="pane" style="display:block;width:480px;height:320px"
      partition="${engine.partition(null)}" src="${url(page).replaceAll("'", "%27")}"></webview>`))
  const [, guest] = await attached
  if (guest.isLoadingMainFrame()) await once(guest, 'did-finish-load')
  let deskShortcuts = 0
  guest.on('before-input-event', (_event, input) => {
    if (allowBrowserShortcuts(guest) && input.type === 'keyDown' && (input.meta || input.control)) deskShortcuts++
  })
  ipc.emit('harnessdesk:browser-ready', { sender: desk }, { profile: null, webContentsId: guest.id })
  // Acknowledge fronting as the renderer would after making the tab visible.
  const send = desk.send.bind(desk)
  desk.send = (channel, params) => {
    if (channel === 'harnessdesk:browser-focus') ipc.emit('harnessdesk:browser-focused', { sender: desk }, params)
    else send(channel, params)
  }
  win.show()
  const focusDesk = async () => {
    desk.focus()
    await desk.executeJavaScript('composer.focus(); composer.setSelectionRange(2, 2)')
    await eventually(() => desk.executeJavaScript('document.hasFocus()'), true, 'the desk owns focus')
  }
  await focusDesk()
  await guest.executeJavaScript('field.focus()')
  const inPlace = await engine.ensure(null, { inPlace: true })
  const ordinary = await engine.ensure(null)
  for (const [sender, sample] of [[inPlace, ' page'], [ordinary, ' sign-in']]) {
    await key(sender, 'n', { modifiers: primary, release: true })
    await key(sender, 'a', { text: 'a' })
    await sender.send('Input.insertText', { text: sample })
  }
  const readDesk = () => desk.executeJavaScript(fieldState('composer'))
  const readPage = () => guest.executeJavaScript(fieldState('field'))
  const draft = { value: 'draft', start: 2, end: 2, active: 'composer', focused: true, keys: [] }
  assert.deepEqual(await readDesk(), draft, 'agent keys and text stay out of the desk')
  assert.equal(shortcuts, 0, 'the native New Team accelerator stays quiet')
  assert.equal(deskShortcuts, 0, 'the app shortcut handler ignores agent keys')
  await eventually(async () => (await readPage()).value, 'a pagea sign-in', 'both senders type in the page')
  await assert.rejects(inPlace.send('Input.imeSetComposition', {
    text: '字', selectionStart: 0, selectionEnd: 1,
  }), /Use Insert text/)

  // Saved sign-in focuses a field through the DOM and sends Enter with text.
  const { root } = await ordinary.send('DOM.getDocument')
  const { nodeId } = await ordinary.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#field' })
  await ordinary.send('DOM.focus', { nodeId })
  await key(ordinary, 'Enter', { code: 'Enter', vk: 13, text: '\r' })
  await eventually(() => guest.executeJavaScript('window.submits'), 1, 'Enter submits the page form once')

  const sendKey = (type, params) => inPlace.send('Input.dispatchKeyEvent', { ...params, type })
  const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }
  await sendKey('rawKeyDown', space)
  await sendKey('char', { ...space, text: ' ' })
  await sendKey('keyUp', space)
  await sendKey('char', { key: '字', text: '字' })
  for (let i = 0; i < 2; i++) await key(inPlace, 'b', { text: 'b' })
  await eventually(async () => (await readPage()).value, 'a pagea sign-in 字bb', 'Space, Unicode and repeated presses')

  await guest.executeJavaScript(`window.chord = [];
    for (const type of ['keydown', 'keyup']) addEventListener(type, e => {
      chord.push([e.type, e.code, e.shiftKey, e.timeStamp, e.isTrusted])
    })`)
  const shift = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, modifiers: 8 }
  const left = { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 8 }
  const right = { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, modifiers: 8 }
  for (const spec of [shift, left, right]) await sendKey('rawKeyDown', spec)
  await pause(80)
  for (const spec of [right, left, { ...shift, modifiers: 0 }]) {
    await inPlace.release('Input.dispatchKeyEvent', { ...spec, type: 'keyUp' })
  }
  const chord = await guest.executeJavaScript('window.chord')
  assert.deepEqual(chord.map(([type, code, shifted, , trusted]) => [type, code, shifted, trusted]), [
    ['keydown', 'ShiftLeft', true, true], ['keydown', 'ArrowLeft', true, true], ['keydown', 'ArrowRight', true, true],
    ['keyup', 'ArrowRight', true, true], ['keyup', 'ArrowLeft', true, true], ['keyup', 'ShiftLeft', false, true],
  ])
  assert.ok(chord[3][3] - chord[2][3] >= 60, 'the chord stays held until release')

  const text = 'a pagea sign-in 字bb'
  await key(inPlace, 'a', { modifiers: primary })
  await eventually(async () => {
    const { start, end } = await readPage()
    return [start, end]
  }, [0, text.length], 'Select All selects only the guest field')
  // Cancel clipboard events to keep this proof out of the person's clipboard.
  await guest.executeJavaScript(`window.edits = [];
    for (const type of ['copy', 'cut', 'paste']) addEventListener(type, e => {
      edits.push([type, e.isTrusted]); e.preventDefault()
    })`)
  for (const letter of ['c', 'x', 'v']) await key(inPlace, letter, { modifiers: primary })
  await eventually(() => guest.executeJavaScript('window.edits'), [['copy', true], ['cut', true], ['paste', true]])
  await inPlace.send('Input.insertText', { text: 'replacement' })
  await eventually(async () => (await readPage()).value, 'replacement')
  await key(inPlace, 'z', { modifiers: primary })
  await eventually(async () => (await readPage()).value, text, 'Undo restores the guest field')

  const click = async id => {
    const point = await guest.executeJavaScript(`(() => {
      const r = document.getElementById('${id}').getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await inPlace.send('Input.dispatchMouseEvent', { ...point, type, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 })
    }
  }
  await click('menu')
  await eventually(readDesk, draft, 'an agent click returns the composer and its caret')
  await eventually(() => guest.executeJavaScript('menu.textContent'), 'Open', 'the page menu stays open')
  // The desk debugger routes this as a window keystroke, like a person's key.
  desk.debugger.attach('1.3')
  await key({ send: (method, params) => desk.debugger.sendCommand(method, params) }, 'p', { text: 'p' })
  await eventually(async () => (await readDesk()).value, 'drpaft', 'the next key lands at the person’s caret')
  assert.equal((await readPage()).value, text)

  // A person who was already in the guest should stay there.
  await desk.executeJavaScript('pane.focus()')
  guest.focus()
  await eventually(() => desk.executeJavaScript('document.activeElement.id'), 'pane')
  await click('field')
  assert.equal(await desk.executeJavaScript('document.activeElement.id'), 'pane')
  assert.equal((await readPage()).active, 'field')
  await focusDesk()
  await desk.executeJavaScript('window.keys = []; composer.value = "draft"; composer.setSelectionRange(2, 2)')
  await guest.executeJavaScript(`new Promise(resolve => {
    const frame = document.createElement('iframe')
    frame.srcdoc = '<input id="nested">'
    frame.onload = () => { frame.contentDocument.querySelector('input').focus(); resolve() }
    document.body.append(frame)
  })`)
  const nested = guest.mainFrame.frames[0]
  await key(inPlace, 'q', { text: 'q' })
  await inPlace.send('Input.insertText', { text: '字' })
  await eventually(() => nested.executeJavaScript('nested.value'), 'q字', 'an iframe can take keys and text')
  assert.deepEqual(await readDesk(), draft, 'guest editing leaves the desk and its caret alone')

  win.destroy()
}

app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'))
app.commandLine.appendSwitch('disable-background-networking')
app.whenReady().then(async () => {
  await run()
  console.log('Browser input stayed in the page and the person kept their focus.')
  app.quit()
}).catch(error => {
  console.error(error)
  app.exit(1)
})

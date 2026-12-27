import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createServer } from 'node:http'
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

// Tab at either end of the page goes on into the desk. The person's typing must not follow it to a button there.
async function leavingThePage(desk, sender, focusEnd, modifiers) {
  await desk.executeJavaScript('composer.focus(); composer.value = ""; window.pressed = null')
  const person = { send: (method, params) => desk.debugger.sendCommand(method, params) }
  const typing = (async () => {
    for (let i = 0; i < 30; i++) { await key(person, ' ', { code: 'Space', vk: 32, text: ' ' }); await pause(5) }
  })()
  for (let i = 0; i < 6; i++) {
    await focusEnd()
    await key(sender, 'Tab', { code: 'Tab', vk: 9, modifiers, release: true })
  }
  await typing
  await pause(300)
  assert.deepEqual(await desk.executeJavaScript('[document.activeElement.id, composer.value.length, window.pressed]'),
    ['composer', 30, null], 'the person’s typing stays in the composer')
  // Their own Tab still moves on.
  await key(person, 'Tab', { code: 'Tab', vk: 9 })
  await eventually(() => desk.executeJavaScript('document.activeElement.id'), 'stop', 'the person’s own Tab moves the focus')
  // A field the app itself moves to meanwhile, as a dialog's, is where the person types next.
  await desk.executeJavaScript('composer.focus()')
  await focusEnd()
  await key(sender, 'Tab', { code: 'Tab', vk: 9, modifiers, release: true })
  await desk.executeJavaScript('new Promise(done => setTimeout(() => { after.focus(); done() }, 20))')
  await focusEnd()
  await key(sender, 'Tab', { code: 'Tab', vk: 9, modifiers, release: true })
  await pause(100)
  assert.equal(await desk.executeJavaScript('document.activeElement.id'), 'after', 'the app’s own move stays')
  await eventually(() => desk.executeJavaScript('globalThis.browserFocusHold === undefined'), true, 'nothing holds the focus afterwards')
}

async function crossSiteInput(desk, guest, inPlace, ordinary, readDesk, focusDesk) {
  const page = `<h1>Checkout</h1><input id="note" aria-label="Order note">
    <iframe id="preview" src="http://127.0.0.1:PORT/frame" hidden></iframe>
    <iframe id="checkout" width="350" height="180" src="http://127.0.0.1:PORT/frame"></iframe>`
  const frame = `<form onsubmit="event.preventDefault(); ++window.submits">
    <input id="account" aria-label="Account">
    <button id="confirm">Confirm</button>
    </form><script>
      window.submits = 0
      window.keys = []
      addEventListener('keydown', e => keys.push([e.key, e.target.id, e.isTrusted]))
    </script>`
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    response.end(request.url === '/frame' ? frame : page.replaceAll('PORT', server.address().port))
  })
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  const originalSend = guest.debugger.sendCommand
  try {
    await guest.loadURL(`http://localhost:${server.address().port}/page`)
    const [preview, child] = guest.mainFrame.frames
    assert.notEqual(child.processId, guest.mainFrame.processId, 'the checkout is in a different renderer process')
    assert.notEqual(child.origin, guest.mainFrame.origin, 'the checkout is served from a different site')
    await focusDesk()
    await desk.executeJavaScript(`window.keys = []; composer.value = 'draft'; composer.setSelectionRange(2, 2);
      window.composerBlurs = 0
      composer.addEventListener('blur', () => ++window.composerBlurs)`)
    // A desk debugger key takes the window's real focus, like a person's key.
    const person = { send: (method, params) => desk.debugger.sendCommand(method, params) }
    let typed = ''
    let expectedText = ''
    let nextKey
    let frameSession
    let detachOnRead = false
    let cancelOnRead
    let leaveFrameOnRead = false
    guest.debugger.sendCommand = async (method, params, sessionId) => {
      const send = () => originalSend.call(guest.debugger, method, params, sessionId)
      if (leaveFrameOnRead && !sessionId && method === 'Page.getFrameTree') {
        const result = await send()
        leaveFrameOnRead = false
        await guest.executeJavaScript('note.focus()')
        return result
      }
      if (cancelOnRead && sessionId && method === 'Runtime.evaluate') {
        const result = await send()
        cancelOnRead.abort(new Error('The iframe input stopped.'))
        cancelOnRead = undefined
        return result
      }
      if (detachOnRead && sessionId && method === 'Runtime.evaluate') {
        const result = await send()
        detachOnRead = false
        await originalSend.call(guest.debugger, 'Target.detachFromTarget', { sessionId })
        return result
      }
      if (!nextKey || !sessionId || !method.startsWith('Input.')) return send()
      frameSession = sessionId
      const letter = nextKey
      nextKey = undefined
      // Start the person's key in the same tick as the iframe input, trying
      // both orderings. Readiness checks before input do not count as overlap.
      const type = () => key(person, letter, { text: letter })
      if (typed.length % 2) {
        const [, result] = await Promise.all([type(), send()])
        return result
      }
      const [result] = await Promise.all([send(), type()])
      return result
    }
    for (let round = 0; round < 24; round++) {
      await child.executeJavaScript('account.focus(); account.setSelectionRange(account.value.length, account.value.length)')
      const sender = round % 2 ? ordinary : inPlace
      const concurrently = async agent => {
        const letter = String.fromCharCode(97 + typed.length % 26)
        typed += letter
        nextKey = letter
        await agent()
        assert.equal(nextKey, undefined, 'the desk typed alongside input sent to the frame')
      }
      const sample = `测试${round} `
      expectedText += sample
      await concurrently(() => sender.send('Input.insertText', { text: sample }))
      await concurrently(() => key(sender, 'Tab', { code: 'Tab', vk: 9, release: true }))
      await concurrently(() => key(sender, 'Enter', { code: 'Enter', vk: 13, text: '\r' }))
      assert.deepEqual(await child.executeJavaScript('[account.value, document.activeElement.id, submits]'),
        [expectedText, 'confirm', round + 1], `checkout round ${round + 1}`)
      await eventually(readDesk, {
        value: `dr${typed}aft`, start: 2 + typed.length, end: 2 + typed.length,
        active: 'composer', focused: true, keys: [...typed],
      }, `composer round ${round + 1}`)
      assert.equal(await desk.executeJavaScript('window.composerBlurs'), 0, 'the composer never lost focus')
    }
    assert.deepEqual(await child.executeJavaScript('window.keys'), Array.from({ length: 24 },
      () => [['Tab', 'account', true], ['Enter', 'confirm', true]]).flat())
    assert.equal(await preview.executeJavaScript('account.value'), '', 'the other iframe stayed empty')
    await key(ordinary, 'n', { modifiers: primary })
    assert.deepEqual(await child.executeJavaScript('window.keys.at(-1)'), ['n', 'confirm', true])

    const { frameTree: { frame: { id, loaderId } } } = await guest.debugger.sendCommand('Page.getFrameTree', {}, frameSession)
    await child.executeJavaScript('account.focus()')
    await assert.rejects(ordinary.send('Input.insertText', { text: 'stale sign-in' },
      { expectedFrame: { id, loaderId: 'old document' } }),
      /The text could not be typed in that frame/)
    assert.equal(await child.executeJavaScript('account.value'), expectedText)
    await ordinary.send('Input.insertText', { text: 'saved form' }, { expectedFrame: { id, loaderId } })
    expectedText += 'saved form'
    await eventually(() => child.executeJavaScript('account.value'), expectedText, 'the prepared form takes the text')

    const beforeCancel = await child.executeJavaScript('[account.value, document.activeElement.id, keys]')
    for (const [method, params] of [
      ['Input.insertText', { text: 'late text' }],
      ['Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }],
    ]) {
      const stop = new AbortController()
      cancelOnRead = stop
      const input = { dispatched: true }
      await assert.rejects(inPlace.send(method, params, { signal: stop.signal, input }), /The iframe input stopped/)
      assert.equal(input.dispatched, false)
    }
    assert.deepEqual(await child.executeJavaScript('[account.value, document.activeElement.id, keys]'), beforeCancel)

    const kept = await desk.executeJavaScript('composer.value')
    const blurs = await desk.executeJavaScript('window.composerBlurs')
    await leavingThePage(desk, inPlace, () => child.executeJavaScript('document.getElementById("confirm").focus()'), 0)
    await child.executeJavaScript('window.keys = []')
    await desk.executeJavaScript(`composer.value = ${JSON.stringify(kept)}; window.composerBlurs = ${blurs}`)
    await focusDesk()
    await child.executeJavaScript('account.focus()')

    leaveFrameOnRead = true
    await assert.rejects(ordinary.send('Input.insertText', { text: 'prepared elsewhere' },
      { expectedFrame: { id, loaderId } }), /The text could not be typed in that frame/)
    assert.equal(leaveFrameOnRead, false)
    assert.equal(await guest.executeJavaScript('note.value'), '')
    await key(inPlace, 'a', { text: 'a' })
    await inPlace.send('Input.insertText', { text: ' note' })
    await eventually(() => guest.executeJavaScript('note.value'), 'a note', 'the page itself can still take input')
    assert.equal(await child.executeJavaScript('account.value'), expectedText)
    assert.equal((await readDesk()).value, `dr${typed}aft`)

    await child.executeJavaScript('document.getElementById("confirm").focus()')
    detachOnRead = true
    await assert.rejects(key(ordinary, 'Enter', { code: 'Enter', vk: 13, text: '\r' }),
      /The key could not be typed in that frame/)
    assert.equal(detachOnRead, false, 'the frame session detached during the focus check')
    assert.equal(await child.executeJavaScript('submits'), 24)
    assert.equal((await readDesk()).value, `dr${typed}aft`)
    assert.equal(await desk.executeJavaScript('window.composerBlurs'), 0)
  } finally {
    guest.debugger.sendCommand = originalSend
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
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
  await win.loadURL(url(`<textarea id="composer">draft</textarea><button id="stop" onclick="window.pressed = 'Stop'">Stop</button>
    <script>window.keys = []; addEventListener('keydown', e => keys.push(e.key))</script>
    <webview id="pane" style="display:block;width:480px;height:320px"
      partition="${engine.partition(null)}" src="${url(page).replaceAll("'", "%27")}"></webview>
    <button id="after" onclick="window.pressed = 'After'">After</button>`))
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
  await eventually(() => guest.executeJavaScript('window.chord.length'), 6, 'every key of the chord arrives')
  const chord = await guest.executeJavaScript('window.chord')
  assert.deepEqual(chord.map(([type, code, shifted, , trusted]) => [type, code, shifted, trusted]), [
    ['keydown', 'ShiftLeft', true, true], ['keydown', 'ArrowLeft', true, true], ['keydown', 'ArrowRight', true, true],
    ['keyup', 'ArrowRight', true, true], ['keyup', 'ArrowLeft', true, true], ['keyup', 'ShiftLeft', false, true],
  ])
  assert.ok(chord[3][3] - chord[2][3] >= 60, 'the chord stays held until release')

  const text = 'a pagea sign-in 字bb'
  if (process.platform === 'darwin') {
    const stop = new AbortController()
    const originalEvaluate = guest.executeJavaScriptInIsolatedWorld
    const beforeCancel = await readPage()
    guest.executeJavaScriptInIsolatedWorld = async (world, scripts) => {
      const result = await originalEvaluate.call(guest, world, scripts)
      if (scripts[0].code.includes('globalThis.browserEditKey =')) stop.abort(new Error('The shortcut stopped.'))
      return result
    }
    try {
      const input = { dispatched: true }
      await assert.rejects(inPlace.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: primary,
      }, { signal: stop.signal, input }), /The shortcut stopped/)
      assert.equal(input.dispatched, false)
      assert.deepEqual(await readPage(), beforeCancel)
    } finally {
      guest.executeJavaScriptInIsolatedWorld = originalEvaluate
    }
  }
  await key(inPlace, 'a', { modifiers: primary })
  await eventually(async () => {
    const { start, end } = await readPage()
    return [start, end]
  }, [0, text.length], 'Select All selects only the guest field')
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
  // Text right after a key stays behind it, also while the page is slow to take its keys.
  await nested.executeJavaScript('nested.value = ""; window.released = []; document.addEventListener("keyup", e => released.push(e.key), true)')
  for (let i = 0; i < 40; i++) {
    await key(inPlace, 'q', { text: 'q' })
    await inPlace.send('Input.insertText', { text: '字' })
  }
  await eventually(() => nested.executeJavaScript('nested.value'), 'q字'.repeat(40), 'text stays behind the keys before it')
  assert.deepEqual(await nested.executeJavaScript('window.released'), Array(40).fill('q'), 'the page gets only the keys it was sent')
  // Two texts in a row keep their order, and an insert stopped on its way does not hold up the next.
  await nested.executeJavaScript('nested.value = ""')
  await key(inPlace, 'q', { text: 'q' })
  await Promise.all([inPlace.send('Input.insertText', { text: '一' }), inPlace.send('Input.insertText', { text: '二' })])
  await eventually(() => nested.executeJavaScript('nested.value'), 'q一二', 'texts keep their order')
  await key(inPlace, 'q', { text: 'q' })
  const stopped = new AbortController(), run = guest.executeJavaScriptInIsolatedWorld
  guest.executeJavaScriptInIsolatedWorld = async (...args) => {
    const result = await run.apply(guest, args)
    if (args[1][0].code.includes('browserKeys?.finish')) stopped.abort(new Error('The text stopped.'))
    return result
  }
  try {
    await assert.rejects(inPlace.send('Input.insertText', { text: '三' }, { signal: stopped.signal }), /The text stopped/)
  } finally { guest.executeJavaScriptInIsolatedWorld = run }
  await key(inPlace, 'q', { text: 'q' })
  const asked = Date.now()
  await inPlace.send('Input.insertText', { text: '四' })
  assert.ok(Date.now() - asked < 450, 'the next text does not wait for the stopped one')
  await eventually(() => nested.executeJavaScript('nested.value'), 'q一二qq四', 'a stopped text is not typed')
  // A page that keeps its key releases to itself does not hold up a Stop.
  const kept = new AbortController()
  await nested.executeJavaScript('addEventListener("keyup", window.keep = event => event.stopImmediatePropagation(), true)')
  await key(inPlace, 'q', { text: 'q' })
  const held = Date.now()
  setTimeout(() => kept.abort(new Error('The text stopped.')), 100)
  await assert.rejects(inPlace.send('Input.insertText', { text: '五' }, { signal: kept.signal }), /The text stopped/)
  assert.ok(Date.now() - held < 400, 'a stopped text gives way at once')
  await nested.executeJavaScript('removeEventListener("keyup", window.keep, true)')
  // A page that does not answer yet, as while it loads: Stop gives way at once, and text goes in after its short wait.
  guest.executeJavaScriptInIsolatedWorld = (...args) => args[1][0].code.includes('browserKeys?.finish') ? new Promise(() => {}) : run.apply(guest, args)
  try {
    const early = new AbortController()
    await key(inPlace, 'q', { text: 'q' })
    const loading = Date.now()
    setTimeout(() => early.abort(new Error('The text stopped.')), 100)
    await assert.rejects(inPlace.send('Input.insertText', { text: '六' }, { signal: early.signal }), /The text stopped/)
    assert.ok(Date.now() - loading < 400, 'a text stopped while the page loads gives way at once')
    await nested.executeJavaScript('nested.value = ""')
    await key(inPlace, 'q', { text: 'q' })
    await inPlace.send('Input.insertText', { text: '七' })
    await eventually(() => nested.executeJavaScript('nested.value'), 'q七', 'a page that does not answer yet still gets its text')
  } finally { guest.executeJavaScriptInIsolatedWorld = run }
  // The frame the last text went to shows another site: the page around it still takes keys and text.
  await guest.executeJavaScript(`new Promise(resolve => {
    const away = document.createElement('iframe')
    away.id = 'away'
    away.srcdoc = '<input>'
    away.onload = () => { away.contentDocument.querySelector('input').focus(); resolve() }
    document.body.append(away)
  })`)
  await key(inPlace, 'q', { text: 'q' })
  await inPlace.send('Input.insertText', { text: '字' })
  const around = await guest.executeJavaScript(`new Promise(resolve => {
    const before = field.value
    away.onload = () => { field.value = ''; field.focus(); resolve(before) }
    away.sandbox = 'allow-scripts'
    away.srcdoc = '<p>Another site</p>'
  })`)
  for (const times of [1, 2]) {
    await key(inPlace, 'q', { text: 'q' })
    await inPlace.send('Input.insertText', { text: '字' })
    await eventually(async () => (await readPage()).value, 'q字'.repeat(times), 'the page around a frame that went elsewhere takes text')
  }
  await guest.executeJavaScript(`away.remove(); field.value = ${JSON.stringify(around)}; document.querySelector('iframe').contentDocument.querySelector('input').focus()`)
  await nested.executeJavaScript('nested.value = "q字"')
  assert.deepEqual(await readDesk(), draft, 'guest editing leaves the desk and its caret alone')

  const { frameTree: { childFrames: [{ frame: expectedFrame }] } } = await inPlace.send('Page.getFrameTree')
  await inPlace.send('Input.insertText', { text: ' local' }, { expectedFrame })
  assert.equal(await nested.executeJavaScript('nested.value'), 'q字 local')
  await guest.executeJavaScript('field.focus()')
  await assert.rejects(inPlace.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r',
  }, { expectedFrame }), /The key could not be typed in that frame/)
  assert.equal(await guest.executeJavaScript('window.submits'), 1)

  await nested.executeJavaScript('nested.focus()')
  const sendCommand = guest.debugger.sendCommand
  guest.debugger.sendCommand = async (method, params, sessionId) => {
    if (method === 'Runtime.callFunctionOn' && params.arguments?.[0]?.value === 'late prepared text') {
      await guest.executeJavaScript('field.focus()')
    }
    return sendCommand.call(guest.debugger, method, params, sessionId)
  }
  try {
    await assert.rejects(inPlace.send('Input.insertText', { text: 'late prepared text' }, { expectedFrame }),
      /The text could not be typed in that frame/)
    assert.equal(await nested.executeJavaScript('nested.value'), 'q字 local')
    assert.equal((await readPage()).value, text)
  } finally {
    guest.debugger.sendCommand = sendCommand
  }

  await leavingThePage(desk, inPlace, () => nested.executeJavaScript('nested.focus()'), 0)
  await leavingThePage(desk, ordinary, () => guest.executeJavaScript('field.focus()'), 8)
  // A reload is the page's own: the window around it stays, with the words the person is writing.
  const written = await desk.executeJavaScript('(() => { const before = composer.value; composer.value = "half a sentence"; return before })()')
  for (const [sender, ignoreCache] of [[inPlace, false], [ordinary, true]]) {
    await guest.executeJavaScript('window.old = true')
    await sender.send('Page.reload', { ignoreCache })
    await eventually(() => guest.executeJavaScript('window.old === undefined && document.readyState === "complete" && !!document.getElementById("field")'), true, 'the page is loaded anew')
    assert.equal(await desk.executeJavaScript('composer.value'), 'half a sentence', 'the window around the page is not')
  }
  await assert.rejects(inPlace.send('Browser.close'), /Close the tab instead/)
  await desk.executeJavaScript(`composer.value = ${JSON.stringify(written)}`)
  await focusDesk()
  await crossSiteInput(desk, guest, inPlace, ordinary, readDesk, focusDesk)
  assert.equal(shortcuts, 0, 'the native menu ignores keys in both page processes')
  assert.equal(deskShortcuts, 0, 'the app shortcut handler ignores keys in both page processes')
  win.destroy()
}

app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('site-per-process')
app.whenReady().then(async () => {
  await run()
  console.log('Browser input stayed in the page and the person kept their focus.')
  app.quit()
}).catch(error => {
  console.error(error)
  app.exit(1)
})

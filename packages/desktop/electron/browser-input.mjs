import { answered } from './deadline.mjs'
import { createFrameInput } from './browser-frame-input.mjs'

const INPUT_WORLD = 1015
const modifierNames = ['alt', 'control', 'meta', 'shift']
const keyNames = new Map([
  ['ArrowLeft', 'Left'], ['ArrowRight', 'Right'], ['ArrowUp', 'Up'], ['ArrowDown', 'Down'],
  [' ', 'Space'],
])
const macEdits = new Map([
  ['a', 'selectAll'], ['z', 'undo'],
  // Chromium's editor handles these keys itself, including native clipboard
  // formats and paste events. The WebContents edit methods follow window focus.
  ['c', { keyCode: 'Insert', modifiers: ['control'] }],
  ['x', { keyCode: 'Delete', modifiers: ['shift'] }],
  ['v', { keyCode: 'Insert', modifiers: ['shift'] }],
])
const frameEdits = new Map([
  ['a', 'SelectAll'], ['c', 'Copy'], ['x', 'Cut'], ['v', 'Paste'], ['z', 'Undo'],
])
const sendingKeys = new WeakSet()
export function allowBrowserShortcuts(wc) {
  const allowed = !sendingKeys.has(wc)
  // Chromium can answer an unhandled key after sendInputEvent returns.
  // Keep native menu handling off until the next key from the person.
  wc.setIgnoreMenuShortcuts(!allowed)
  return allowed
}

function sendKey(wc, event, beforeInput) {
  beforeInput?.()
  sendingKeys.add(wc)
  try {
    wc.sendInputEvent(event)
  } finally {
    sendingKeys.delete(wc)
  }
}

// Wait for the page's keydown handlers before supplying the Mac editing
// default. The guest's own handler may already have taken care of the shortcut.
function watchEditKey(key, command) {
  let doc = document
  while (doc.activeElement?.contentDocument) doc = doc.activeElement.contentDocument
  const win = doc.defaultView
  globalThis.applyBrowserEdit = command ? () => doc.execCommand(command) : undefined
  globalThis.browserEditKey = new Promise(resolve => {
    const finish = allowed => {
      win.removeEventListener('keydown', observe, true)
      clearTimeout(timer)
      resolve(allowed)
    }
    const observe = event => {
      if (!event.isTrusted || !event.metaKey || event.ctrlKey || event.altKey ||
          event.shiftKey !== (command === 'redo') || event.key.toLowerCase() !== key) return
      win.removeEventListener('keydown', observe, true)
      // The event has finished propagating by the time the timer runs.
      setTimeout(() => finish(!event.defaultPrevented), 0)
    }
    const timer = setTimeout(() => finish(false), 500)
    win.addEventListener('keydown', observe, true)
  })
}

const evaluate = (wc, code) =>
  answered('browser input', wc.executeJavaScriptInIsolatedWorld(INPUT_WORLD, [{ code }]), 2000)

// sendInputEvent returns before the page has its keys, and text goes another
// way, on which it can overtake them. A key that no keyboard has goes behind
// them: once it has arrived, so have they. The page itself does not get it.
const LAST_KEY = 'F24'
const LAST_KEY_WAIT = 500
function watchLastKey(last, wait) {
  globalThis.browserKeys?.finish()
  let at = document.activeElement
  for (let inner; (inner = at?.shadowRoot?.activeElement ?? at?.contentDocument?.activeElement);) at = inner
  // The keys went to a frame this page cannot look into: there is nothing to wait for here.
  if (at?.contentWindow) return false
  const win = (at?.ownerDocument ?? document).defaultView
  let finish
  const arrived = new Promise(resolve => {
    finish = () => {
      globalThis.browserKeys = undefined
      clearTimeout(timer)
      resolve()
      // The frame may show another site by now, and then it has no listener of ours either.
      try { win.removeEventListener('keyup', observe, true) } catch {}
    }
    const observe = event => {
      if (!event.isTrusted || event.key !== last) return
      event.stopImmediatePropagation()
      finish()
    }
    const timer = setTimeout(finish, wait)
    win.addEventListener('keyup', observe, true)
  })
  globalThis.browserKeys = { arrived, finish }
  return true
}
async function keysArrived(wc, check) {
  let over = false, look, late
  // A page that is still loading or keeps its keys to itself gets its text anyway,
  // and a stopped action waits no longer: the keys it still holds are let go behind this.
  const enough = new Promise((resolve, reject) => {
    late = setTimeout(resolve, LAST_KEY_WAIT)
    look = setInterval(() => { try { check() } catch (cause) { reject(cause) } }, 20)
  })
  const arrived = async () => {
    if (!await evaluate(wc, `(${watchLastKey})(${JSON.stringify(LAST_KEY)}, ${LAST_KEY_WAIT})`) || over) return
    sendKey(wc, { type: 'keyUp', keyCode: LAST_KEY })
    await evaluate(wc, 'globalThis.browserKeys?.arrived')
  }
  try {
    await Promise.race([arrived().catch(() => {}), enough])
  } finally {
    over = true
    clearTimeout(late)
    clearInterval(look)
  }
  check()
}

async function dispatchKey(wc, params, check, beforeInput) {
  const { type, key = '', text, code, modifiers: mask = 0 } = params
  const char = type === 'char'
  const down = type === 'keyDown' || type === 'rawKeyDown'
  const keyCode = char ? text ?? key : keyNames.get(key) ?? key
  if (!keyCode || !(char || down || type === 'keyUp')) throw new Error('Give a key and a keyboard event type.')
  const modifiers = modifierNames.filter((_name, index) => mask & (1 << index))
  if (params.autoRepeat) modifiers.push('isautorepeat')
  if (params.isKeypad) modifiers.push('iskeypad')
  if (params.location === 1 || /^(Alt|Control|Meta|Shift)Left$/.test(code)) modifiers.push('left')
  if (params.location === 2 || /^(Alt|Control|Meta|Shift)Right$/.test(code)) modifiers.push('right')
  if (!char && !mask && /^[A-Z]$/.test(key)) modifiers.push('shift')

  const lower = key.toLowerCase()
  const edit = process.platform === 'darwin' && down &&
    (mask === 4 ? macEdits.get(lower) : mask === 12 && lower === 'z' ? 'redo' : undefined)
  if (edit) {
    await evaluate(wc, `(${watchEditKey})(${JSON.stringify(lower)}, ${JSON.stringify(typeof edit === 'string' ? edit : null)})`)
  }

  sendKey(wc, { type, keyCode, modifiers }, beforeInput)
  // Electron treats keyDown as rawKeyDown. Give Blink the character as well.
  if (type === 'keyDown' && text) sendKey(wc, { type: 'char', keyCode: text, modifiers }, beforeInput)

  if (!edit) return
  check()
  const useDefault = await evaluate(wc, 'globalThis.browserEditKey')
  check()
  if (!useDefault) return
  if (typeof edit === 'string') {
    await evaluate(wc, 'globalThis.applyBrowserEdit()')
  } else {
    sendKey(wc, { ...edit, type: 'keyDown' }, beforeInput)
    sendKey(wc, { ...edit, type: 'keyUp' })
  }
}

async function dispatchFrameKey(wc, send, params, beforeInput) {
  // A frame key has no corresponding OS event or app menu shortcut.
  const { nativeVirtualKeyCode: _native, isSystemKey: _system, ...event } = params
  if (process.platform === 'darwin' && !event.commands &&
      (event.type === 'keyDown' || event.type === 'rawKeyDown')) {
    const key = event.key?.toLowerCase()
    const edit = event.modifiers === 4 ? frameEdits.get(key)
      : event.modifiers === 12 && key === 'z' ? 'Redo' : undefined
    if (edit) event.commands = [edit]
  }
  sendingKeys.add(wc)
  try {
    return await send('Input.dispatchKeyEvent', event, beforeInput)
  } finally {
    sendingKeys.delete(wc)
  }
}

function saveDeskFocus(token) {
  globalThis.browserInputFocus ??= new Map()
  globalThis.browserInputFocus.set(token, document.activeElement)
}

function restoreDeskFocus(token, guestIds) {
  const previous = globalThis.browserInputFocus?.get(token)
  globalThis.browserInputFocus?.delete(token)
  const current = document.activeElement
  // If the person or the app moved on while the event was in flight, leave
  // that new focus alone. Focusing the old element keeps its DOM selection.
  if (!previous?.isConnected || previous === current || current?.tagName !== 'WEBVIEW') return
  let id
  try { id = current.getWebContentsId() } catch { return } // A tab still attaching has no guest yet.
  if (!guestIds.includes(id)) return
  previous.focus({ preventScroll: true })
  if (document.activeElement === current) current.blur()
}

// Tab at the end of a page moves on into the desk, where the person may be
// typing: their next Space would press whatever button it reached. Put the
// focus back in the same event, before another key can arrive. Every Tab holds
// it for itself, and lets go by itself should the desk never hear the end of it.
function holdDeskFocus(token) {
  let hold = globalThis.browserFocusHold
  if (!hold) {
    let held = document.activeElement
    const release = () => {
      for (const tab of hold.tabs.values()) clearTimeout(tab.timer)
      removeEventListener('focusin', moved, true)
      removeEventListener('pointerdown', release, true)
      removeEventListener('keydown', pressed, true)
      if (globalThis.browserFocusHold === hold) globalThis.browserFocusHold = undefined
    }
    const moved = event => {
      const to = event.target
      if (to === held) return
      // The app's own move, a dialog's field say, runs this under its script; a page's Tab has none. And a press
      // inside a page is heard of only here. Both are where the person is from now on.
      if (to.tagName === 'WEBVIEW' || new Error().stack.split('\n').length > 2) { held = to; return }
      if (held?.isConnected && held !== document.body) held.focus({ preventScroll: true })
      if (document.activeElement === to) to.blur()
    }
    // The person's own move is theirs. Plain typing is not a move.
    const pressed = event => {
      if (['Tab', 'Enter', 'Escape'].includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) release()
    }
    hold = globalThis.browserFocusHold = {
      tabs: new Map(),
      drop: token => {
        clearTimeout(hold.tabs.get(token)?.timer)
        hold.tabs.delete(token)
        if (hold.tabs.size === 0) release()
      },
    }
    addEventListener('focusin', moved, true)
    addEventListener('pointerdown', release, true)
    addEventListener('keydown', pressed, true)
  }
  hold.tabs.set(token, { timer: setTimeout(() => hold.drop(token), 15_000) })
}

// The move into the desk can arrive after the page has answered its key.
function releaseDeskFocus(token) {
  const hold = globalThis.browserFocusHold
  const tab = hold?.tabs.get(token)
  if (!tab) return
  clearTimeout(tab.timer)
  tab.timer = setTimeout(() => hold.drop(token), 250)
}

const leavesPage = ({ type, key, modifiers = 0 }) =>
  key === 'Tab' && (type === 'keyDown' || type === 'rawKeyDown') && !(modifiers & 7)

export function createBrowserInput() {
  const focusedFrameInput = createFrameInput()
  const emulating = new WeakMap()
  const typedKey = new WeakSet()
  const keyboards = new WeakMap()
  const pointers = new WeakMap()
  let nextFocus = 0
  const keepPageFocused = wc => {
    if (!emulating.has(wc)) {
      const command = 'Emulation.setFocusEmulationEnabled'
      const pending = answered(command, wc.debugger.sendCommand(command, { enabled: true }))
      emulating.set(wc, pending)
      const forget = () => emulating.delete(wc)
      wc.debugger.once('detach', forget)
      pending.catch(() => {
        wc.debugger.removeListener('detach', forget)
        forget()
      })
    }
    return emulating.get(wc)
  }

  async function pointer(wc, method, params, check, beforeInput) {
    const desk = wc.hostWebContents
    let work = pointers.get(desk)
    if (!work) {
      const token = ++nextFocus
      const ready = answered('the desk’s focus', desk.executeJavaScript(`(${saveDeskFocus})(${token})`), 2000)
      work = { token, ready, count: 0, guests: new Set() }
      pointers.set(desk, work)
    }
    work.count++
    work.guests.add(wc.id)
    try {
      await work.ready
      check()
      await keepPageFocused(wc)
      beforeInput()
      return await answered(method, wc.debugger.sendCommand(method, params))
    } finally {
      if (--work.count === 0) {
        pointers.delete(desk)
        if (!desk.isDestroyed()) {
          await answered('restoring the desk’s focus', desk.executeJavaScript(
            `(${restoreDeskFocus})(${work.token}, ${JSON.stringify([...work.guests])})`,
          ), 2000)
        }
      }
    }
  }

  async function holdingDesk(wc, check, type) {
    const desk = wc.hostWebContents
    const token = ++nextFocus
    try {
      await answered('holding the desk’s focus', desk.executeJavaScript(`(${holdDeskFocus})(${token})`), 2000)
      check()
      return await type()
    } finally {
      // Also after a hold that came too late: the desk runs both in order. The key has its own answer to give.
      if (!desk.isDestroyed()) {
        await answered('releasing the desk’s focus', desk.executeJavaScript(`(${releaseDeskFocus})(${token})`), 2000).catch(() => {})
      }
    }
  }

  // In particular, a release that arrives while a shortcut is being
  // prepared follows its down, and text the keys and the text before it.
  // Pointer work and captures do not wait for this queue.
  const inTurn = (wc, send) => {
    const work = (keyboards.get(wc) ?? Promise.resolve()).then(send)
    const settled = work.catch(() => {})
    keyboards.set(wc, settled)
    void settled.then(() => { if (keyboards.get(wc) === settled) keyboards.delete(wc) })
    return work
  }
  const keyboard = (wc, params, check, beforeInput, expectedFrame) => {
    const send = async () => {
      check()
      const error = frameError('key', check)
      const frame = await focusedFrameInput(wc, expectedFrame, check).catch(error)
      check()
      const type = async () => {
        if (frame) return dispatchFrameKey(wc, frame, params, beforeInput).catch(error)
        await dispatchKey(wc, params, check, () => {
          beforeInput()
          typedKey.add(wc)
        })
        return {}
      }
      return leavesPage(params) ? holdingDesk(wc, check, type) : type()
    }
    return inTurn(wc, send)
  }
  const frameError = (input, check) => cause => {
    check()
    throw new Error(`The ${input} could not be typed in that frame.`, { cause })
  }

  return async (wc, method, params, check, options) => {
    const beforeInput = () => {
      check()
      if (options?.input) options.input.dispatched = true
    }
    const expectedFrame = options?.expectedFrame
    if (method === 'Input.dispatchKeyEvent') return keyboard(wc, params, check, beforeInput, expectedFrame)
    if (method === 'Input.insertText') {
      if (typeof params.text !== 'string') throw new Error('Give text to type on the page.')
      return inTurn(wc, async () => {
        check()
        const error = frameError('text', check)
        const frame = await focusedFrameInput(wc, expectedFrame, check, true).catch(error)
        check()
        if (frame) return frame(method, params, beforeInput).catch(error)
        if (typedKey.delete(wc)) await keysArrived(wc, check)
        beforeInput()
        await answered(method, wc.insertText(params.text))
        return {}
      })
    }
    // Chromium's composition command follows window focus, like its insertText.
    if (method === 'Input.imeSetComposition') throw new Error('Use Insert text to type into a page in the Browser pane.')
    if (method.startsWith('Input.')) return pointer(wc, method, params, check, beforeInput)
    // Chromium reloads the window around an embedded page when it is asked to
    // reload that page here, and with it goes whatever the person was typing.
    if (method === 'Page.reload') {
      if (params.scriptToEvaluateOnLoad) throw new Error('A reload here runs no script. Add it with Page.addScriptToEvaluateOnNewDocument first.')
      check()
      if (params.ignoreCache) wc.reloadIgnoringCache()
      else wc.reload()
      return {}
    }
    // These speak of the whole browser, which here is HarnessDesk itself.
    if (/^Browser\.(close|crash|crashGpuProcess)$/.test(method)) throw new Error('This browser is part of HarnessDesk, so a page cannot close it. Close the tab instead.')
    return answered(method, wc.debugger.sendCommand(method, params))
  }
}

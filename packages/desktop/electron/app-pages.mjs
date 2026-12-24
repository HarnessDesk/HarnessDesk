import { fileURLToPath } from 'node:url'

import { createAppBridge } from './app-bridge.mjs'
import {
  APP_PLUGIN_ID,
  appPartition,
  appPluginOfPartition,
  appPluginOfUrl,
  appWebPreferences,
  guardAppGuest,
  hardenAppSession,
  readScheme,
  readTokens,
  serveAppRequest,
} from './app-sandbox.mjs'

/** How long a page the desk closed may take to go before its renderer is stopped. */
const CLOSE_WAIT_MS = 1500
/** How long a plugin's gate outlives its last page, so a reload does not start another. */
const GATE_IDLE_MS = 30_000
/** How many pages that are gone the desk can still say the end of. */
const ENDED_KEPT = 32
/** How long after a press in a page the page may ask to run a command. */
const PRESS_MS = 5000
/** The most of a command's own failure a page is told. */
const FAILURE_CHARS = 2000

/**
 * Each plugin's gate (`app-line.mjs`): one process per plugin with a page
 * open, and for a while after its last, so a reload does not start another.
 * `gate(pluginId, page, desk, onLost)` hands it a page's port and the desk's
 * end of that page's line, and returns the release; `onLost` is called if
 * the process stops while the line is held. A hand-over that fails holds
 * nothing: no line is counted and no `onLost` kept, so the process still
 * goes once its last real line is released.
 */
export const createGates = ({ utilityProcess, linePath, idleMs = GATE_IDLE_MS, logger }) => {
  const gates = new Map()
  const start = (pluginId) => {
    const child = utilityProcess.fork(linePath, [], {
      serviceName: 'HarnessDesk page line',
      // Nothing of the desk's environment: it reads pages, and needs none of it.
      env: Object.fromEntries(['SystemRoot', 'windir'].filter(key => process.env[key]).map(key => [key, process.env[key]])),
    })
    const made = { child, lines: 0, idle: null, losers: new Set() }
    child.once('exit', (code) => {
      clearTimeout(made.idle)
      if (gates.get(pluginId) === made) gates.delete(pluginId)
      if (made.losers.size > 0) logger?.warn?.("a screen's line process stopped", { plugin: pluginId, code })
      for (const lost of [...made.losers]) lost()
    })
    gates.set(pluginId, made)
    return made
  }
  /** Lets the process go once it has held no line for `idleMs`. */
  const idle = (held, pluginId) => {
    if (held.lines > 0) return
    clearTimeout(held.idle)
    held.idle = setTimeout(() => {
      if (held.lines > 0) return
      if (gates.get(pluginId) === held) gates.delete(pluginId)
      held.child.kill()
    }, idleMs)
    held.idle.unref?.()
  }
  const gate = (pluginId, page, desk, onLost) => {
    const held = gates.get(pluginId) ?? start(pluginId)
    clearTimeout(held.idle)
    held.idle = null
    try {
      held.child.postMessage('harnessdesk-app:line', [page, desk])
    } catch (error) {
      // Not handed over: nothing is held for it, and a process that holds
      // nothing else goes as if its last line had been released.
      idle(held, pluginId)
      throw error
    }
    held.lines += 1
    held.losers.add(onLost)
    let released = false
    return () => {
      if (released) return
      released = true
      held.losers.delete(onLost)
      held.lines -= 1
      idle(held, pluginId)
    }
  }
  return { gate, size: () => gates.size }
}

/**
 * Plugins' own screens, in the desk's window.
 *
 * The desk draws an app page as a `<webview>` on the plugin's partition. This
 * decides, in the main process and nowhere else, which plugin a web view
 * belongs to (from its session, never from anything the page says), what it
 * runs with, and the one line it gets to that plugin's process.
 *
 * A page's session is prepared before its web view is drawn: the desk's
 * window asks (`harnessdesk:app-prepare`), and a web view attaches only to a
 * session whose walls all stood. What the desk hears about a page (ready,
 * gone, closed and why) goes to the window that draws it, and no other. It is
 * also kept: a page says ready once, so a window that was not listening yet,
 * or did not yet know which guest it draws, asks and is answered.
 *
 * A page's walls on its own web contents (no windows, no navigation away,
 * WebRTC only through the proxy) are set when those contents are made,
 * before they load anything. Its port is read by a process of its own for
 * each plugin (`app-line.mjs`), never by this one.
 *
 * A page may ask the person to run one of its plugin's commands. The window
 * that draws the page puts the question, over it, and says how it ended;
 * the page's word is never the person's. That someone pressed something in
 * the page is read here, from the input the page was given, not from it.
 *
 * `extensions()` is the plugin host (`appPage`, `appArtifact`, `connectApp`); it is null
 * while the host is starting or stopped, and a page then gets nothing.
 */
export const createAppPages = ({
  app, session, ipcMain, MessageChannelMain, utilityProcess, kitDirectory, fonts, preload, extensions, logger,
  linePath = fileURLToPath(new URL('./app-line.mjs', import.meta.url)),
  closeWaitMs = CLOSE_WAIT_MS, gateIdleMs = GATE_IDLE_MS, now = Date.now,
}) => {
  const pluginOfSession = new WeakMap()
  /** Each plugin's session, once asked for: `{ ses, ready, sealed }`, `sealed` once every wall stood. */
  const prepared = new Map()
  /** App guests by id: the plugin each belongs to, and the guest. */
  const guests = new Map()
  /** How a page that is gone ended, for the window that drew it, should it ask late. */
  const ended = new Map()
  /** Web contents whose walls are set. */
  const guarded = new WeakSet()
  const guard = (contents, pluginId) => {
    if (guarded.has(contents)) return
    guarded.add(contents)
    guardAppGuest(contents, pluginId)
  }
  // Set as the contents are made, so the first thing a page loads already
  // meets them: the web view's own load comes after.
  app?.on('web-contents-created', (_event, contents) => {
    const pluginId = pluginOfSession.get(contents.session)
    if (pluginId !== undefined) guard(contents, pluginId)
  })

  /** Each plugin's gate, while it has a page open (and a while after, for a reload). */
  const { gate } = createGates({ utilityProcess, linePath, idleMs: gateIdleMs, logger })

  /** Tells the window that draws a page about it, and no other window. */
  const tell = (guest, message) => {
    const webContents = guest?.hostWebContents
    if (webContents && !webContents.isDestroyed?.()) webContents.send('harnessdesk:app-page', message)
  }
  const bridge = createAppBridge({
    connect: (pluginId, onEvent, onClosed, ticket) => {
      const host = extensions()
      if (!host?.connectApp) return { call: async (_method, _params, settled) => { settled?.(); throw new Error('Its plugin is not running.') }, close: () => {} }
      return host.connectApp(pluginId, onEvent, onClosed, ticket)
    },
    gate,
    notify: ({ guestId, pluginId, state }) => tell(guests.get(guestId)?.guest, { guestId, pluginId, state }),
    // A page the desk will not keep open: its window draws why in its place,
    // and the page itself is closed, so it cannot go on as it was.
    refuse: ({ guestId, pluginId, cause }) => {
      const entry = guests.get(guestId)
      if (!entry) return
      entry.end = { guestId, pluginId, state: 'closed', cause }
      tell(entry.guest, entry.end)
      closeGuest(entry.guest)
    },
    ask: ({ guestId, ...question }) => tell(guests.get(guestId)?.guest, { guestId, ...question, state: 'run' }),
    withdraw: ({ guestId, ...question }) => tell(guests.get(guestId)?.guest, { guestId, ...question, state: 'run-withdrawn' }),
    pressed: guestId => takePress(guests.get(guestId)),
    makeChannel: () => new MessageChannelMain(),
    logger,
  })

  /**
   * What a person did in a page: each press starts one, and letting go of the
   * mouse is still the same one. A key held down is one press.
   */
  const notePress = (entry, input) => {
    if (input?.isAutoRepeat) return
    if (input?.type === 'mouseUp' && entry.press) entry.press.at = now()
    else if (['mouseDown', 'mouseUp', 'rawKeyDown', 'keyDown', 'gestureTap', 'touchEnd'].includes(input?.type)) entry.press = { at: now(), used: false }
  }
  /** Whether a page was just pressed; each press answers yes once. */
  const takePress = (entry) => {
    const press = entry?.press
    if (!press || press.used || now() - press.at > PRESS_MS) return false
    press.used = true
    return true
  }

  /**
   * Ends a page: closed as if it had called `window.close()`, which its
   * window answers by taking the web view away. A page still standing after
   * `closeWaitMs` has its renderer stopped. Its line is already closed, so
   * meanwhile it reaches nothing.
   */
  const closeGuest = (guest) => {
    if (!guest || guest.isDestroyed()) return
    const timer = setTimeout(() => {
      if (!guest.isDestroyed()) try { guest.forcefullyCrashRenderer() } catch { /* already gone */ }
    }, closeWaitMs)
    timer.unref?.()
    guest.once('destroyed', () => clearTimeout(timer))
    try { guest.close() } catch { /* already going */ }
  }

  const sessionFor = (pluginId) => {
    const existing = prepared.get(pluginId)
    if (existing) return existing
    const ses = session.fromPartition(appPartition(pluginId), { cache: false })
    pluginOfSession.set(ses, pluginId)
    const entry = { ses, sealed: false, ready: null }
    entry.ready = hardenAppSession(ses, pluginId, request => serveAppRequest(request, {
      pluginId,
      page: id => extensions()?.appPage?.(id) ?? { ok: false, reason: 'HarnessDesk is starting.' },
      artifact: reference => extensions()?.appArtifact?.(pluginId, reference),
      kitDirectory,
      fonts,
      tokens: () => bridge.desk().tokens,
      scheme: () => bridge.desk().scheme,
    })).then(
      () => { entry.sealed = true; return true },
      (error) => {
        // Not sealed, so no page attaches to it; asked again, it is tried afresh.
        logger?.warn?.("a screen's session could not be sealed", { plugin: pluginId, error: String(error) })
        if (prepared.get(pluginId) === entry) prepared.delete(pluginId)
        return false
      },
    )
    prepared.set(pluginId, entry)
    return entry
  }

  /** Readies a plugin's session for its page; resolves to whether every wall stood. */
  const prepare = async (pluginId) => {
    if (typeof pluginId !== 'string' || !APP_PLUGIN_ID.test(pluginId)) return false
    return sessionFor(pluginId).ready
  }
  // Only the desk's own windows prepare a page; a page cannot.
  ipcMain.handle('harnessdesk:app-prepare', (event, pluginId) =>
    guests.has(event.sender.id) || event.sender.getType() !== 'window' ? false : prepare(pluginId))

  /**
   * `will-attach-webview` for an app page. Returns false for any other web
   * view, which the caller then handles as before; for an app page it either
   * sets its preferences or refuses it, and returns true. A page attaches
   * only to a session prepared and sealed beforehand, so its first request
   * meets every wall.
   */
  const attach = (event, webPreferences, params) => {
    const pluginId = appPluginOfPartition(params.partition) ?? appPluginOfPartition(webPreferences.partition)
    const claims = pluginId !== null || appPluginOfUrl(params.src ?? '') !== null
    if (!claims) return false
    if (pluginId === null || appPluginOfUrl(params.src ?? '') !== pluginId || prepared.get(pluginId)?.sealed !== true) {
      event.preventDefault()
      return true
    }
    appWebPreferences(webPreferences, { pluginId, preload })
    return true
  }

  /** `did-attach-webview` for an app page; false for any other guest. */
  const adopt = (guest) => {
    const pluginId = pluginOfSession.get(guest.session)
    if (pluginId === undefined) return false
    const page = { pluginId, guest, window: guest.hostWebContents, press: null }
    guests.set(guest.id, page)
    guest.on('input-event', (_event, input) => notePress(page, input))
    guard(guest, pluginId)
    const id = guest.id
    guest.on('render-process-gone', () => {
      bridge.close(id)
      const entry = guests.get(id)
      // A page the desk closed has already been told as closed, with why.
      if (!entry || entry.end?.state === 'closed') return
      entry.end = { guestId: id, pluginId, state: 'page-gone' }
      tell(guest, entry.end)
    })
    guest.on('did-start-navigation', (details) => {
      if (details?.isMainFrame === false || details?.isSameDocument) return
      bridge.close(id)
      page.press = null
      // Loading again after its renderer went: that end is no longer its state.
      const entry = guests.get(id)
      if (entry?.end?.state === 'page-gone') delete entry.end
    })
    guest.once('destroyed', () => {
      bridge.close(id)
      const entry = guests.get(id)
      guests.delete(id)
      if (!entry?.end) return
      ended.set(id, { end: entry.end, window: entry.window })
      if (ended.size > ENDED_KEPT) ended.delete(ended.keys().next().value)
    })
    return true
  }

  /**
   * A page's state now, for the window that draws it: how it ended, or ready
   * while the line it said so on is still open. Null otherwise, so a page
   * that was closed, crashed or loaded again is never answered as ready.
   */
  const stateOf = (guestId, window) => {
    const entry = guests.get(guestId)
    const known = entry ?? ended.get(guestId)
    if (!known || (entry?.guest.hostWebContents ?? known.window) !== window) return null
    if (known.end) return known.end
    return bridge.isReady(guestId) && !entry.guest.isDestroyed() ? { guestId, pluginId: entry.pluginId, state: 'ready' } : null
  }
  ipcMain.handle('harnessdesk:app-state', (event, guestId) =>
    guests.has(event.sender.id) || event.sender.getType() !== 'window' ? null : stateOf(guestId, event.sender))

  // The page's one request: its port. Only an app guest's own main frame, on
  // its own origin, for a plugin that may show a screen right now, gets one.
  const hello = async (event) => {
    const guest = event.sender
    const pluginId = guests.get(guest.id)?.pluginId
    if (pluginId === undefined || pluginOfSession.get(guest.session) !== pluginId) return
    const frame = event.senderFrame
    if (!frame || frame.parent !== null || appPluginOfUrl(frame.url) !== pluginId) return
    // The line binds to the plugin as `appPage` found it, not as it is by
    // the time this resumes: a plugin changed meanwhile closes the page.
    const served = await extensions()?.appPage?.(pluginId)
    if (!served?.ok || guest.isDestroyed()) return
    bridge.open({
      guestId: guest.id,
      pluginId,
      ticket: served.ticket,
      deliverPort: port => guest.postMessage('harnessdesk-app:port', null, [port]),
    })
  }
  ipcMain.on('harnessdesk-app:hello', event => { void hello(event).catch(error => logger?.warn?.('a screen could not connect', { error: String(error) })) })

  // The desk's own window lends its look and says whether it is online.
  ipcMain.on('harnessdesk:app-desk', (event, state) => {
    if (guests.has(event.sender.id) || event.sender.getType() !== 'window') return
    const next = {}
    if (state && typeof state.online === 'boolean') next.online = state.online
    if (state && state.tokens) next.tokens = readTokens(state.tokens)
    if (readScheme(state?.scheme)) next.scheme = state.scheme
    if (Object.keys(next).length > 0) bridge.setDesk(next)
  })

  // How a page's question ended, from the window that draws that page and no other.
  ipcMain.on('harnessdesk:app-ran', (event, answered) => {
    const { guestId, id, outcome } = answered ?? {}
    if (guests.has(event.sender.id) || event.sender.getType() !== 'window' || guests.get(guestId)?.guest.hostWebContents !== event.sender) return
    if (typeof outcome === 'boolean') bridge.ran(guestId, id, outcome)
    else bridge.ran(guestId, id, { error: typeof outcome?.error === 'string' ? outcome.error.slice(0, FAILURE_CHARS) : 'It could not be asked.' })
  })

  /** Whether a guest is an app page: its zoom keys are the desk's Text size, not a browser tab's. */
  const owns = (guest) => guests.has(guest.id)

  return { prepare, attach, adopt, owns, bridge }
}

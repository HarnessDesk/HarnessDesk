import { createAppBridge } from './app-bridge.mjs'
import {
  APP_PLUGIN_ID,
  appPartition,
  appPluginOfPartition,
  appPluginOfUrl,
  appWebPreferences,
  guardAppGuest,
  hardenAppSession,
  readTokens,
  serveAppRequest,
} from './app-sandbox.mjs'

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
 * gone, closed and why) goes to the window that draws it, and no other.
 *
 * `extensions()` is the plugin host (`appPage`, `connectApp`); it is null
 * while the host is starting or stopped, and a page then gets nothing.
 */
export const createAppPages = ({ session, ipcMain, MessageChannelMain, kitDirectory, preload, extensions, logger }) => {
  const pluginOfSession = new WeakMap()
  /** Each plugin's session, once asked for: `{ ses, ready, sealed }`, `sealed` once every wall stood. */
  const prepared = new Map()
  /** App guests by id: the plugin each belongs to, and the guest. */
  const guests = new Map()

  /** Tells the window that draws a page about it, and no other window. */
  const tell = (guest, message) => {
    const webContents = guest?.hostWebContents
    if (webContents && !webContents.isDestroyed?.()) webContents.send('harnessdesk:app-page', message)
  }
  const bridge = createAppBridge({
    connect: (pluginId, onEvent, onClosed) => {
      const host = extensions()
      if (!host?.connectApp) return { call: async () => { throw new Error('Its plugin is not running.') }, close: () => {} }
      return host.connectApp(pluginId, onEvent, onClosed)
    },
    notify: ({ guestId, pluginId, state }) => tell(guests.get(guestId)?.guest, { guestId, pluginId, state }),
    // A page the desk will not keep open: its window draws why in its place,
    // and the page itself is closed, so it cannot go on as it was.
    refuse: ({ guestId, pluginId, cause }) => {
      const entry = guests.get(guestId)
      if (!entry) return
      entry.refused = true
      tell(entry.guest, { guestId, pluginId, state: 'closed', cause })
      closeGuest(entry.guest)
    },
    makeChannel: () => new MessageChannelMain(),
    logger,
  })

  /**
   * Ends a page: closed as if it had called `window.close()`, and its
   * renderer stopped if that left it standing (a guest's own close is its
   * embedder's to act on, and the desk does not wait for it).
   */
  const closeGuest = (guest) => {
    if (!guest || guest.isDestroyed()) return
    try { guest.close() } catch { /* already going */ }
    if (!guest.isDestroyed()) {
      try { guest.forcefullyCrashRenderer() } catch { /* already gone */ }
    }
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
      kitDirectory,
      tokens: () => bridge.desk().tokens,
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
    guests.set(guest.id, { pluginId, guest })
    guardAppGuest(guest, pluginId)
    guest.on('render-process-gone', () => {
      bridge.close(guest.id)
      // A page the desk closed has already been told as closed, with why.
      if (!guests.get(guest.id)?.refused) tell(guest, { guestId: guest.id, pluginId, state: 'page-gone' })
    })
    guest.on('did-start-navigation', (details) => {
      if (details?.isMainFrame !== false && !details?.isSameDocument) bridge.close(guest.id)
    })
    guest.once('destroyed', () => {
      bridge.close(guest.id)
      guests.delete(guest.id)
    })
    return true
  }

  // The page's one request: its port. Only an app guest's own main frame, on
  // its own origin, for a plugin that may show a screen right now, gets one.
  const hello = async (event) => {
    const guest = event.sender
    const pluginId = guests.get(guest.id)?.pluginId
    if (pluginId === undefined || pluginOfSession.get(guest.session) !== pluginId) return
    const frame = event.senderFrame
    if (!frame || frame.parent !== null || appPluginOfUrl(frame.url) !== pluginId) return
    const served = await extensions()?.appPage?.(pluginId)
    if (!served?.ok || guest.isDestroyed()) return
    bridge.open({
      guestId: guest.id,
      pluginId,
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
    if (Object.keys(next).length > 0) bridge.setDesk(next)
  })

  /** Whether a guest is an app page: its zoom keys are the desk's Text size, not a browser tab's. */
  const owns = (guest) => guests.has(guest.id)

  return { prepare, attach, adopt, owns, bridge }
}

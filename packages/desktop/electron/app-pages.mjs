import { createAppBridge } from './app-bridge.mjs'
import {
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
 * `extensions()` is the plugin host (`appPage`, `connectApp`); it is null
 * while the host is starting or stopped, and a page then gets nothing.
 */
export const createAppPages = ({ session, ipcMain, MessageChannelMain, BrowserWindow, kitDirectory, preload, extensions, logger }) => {
  const pluginOfSession = new WeakMap()
  const prepared = new Map()
  const guests = new Map()

  const notify = (message) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('harnessdesk:app-page', message)
    }
  }
  const bridge = createAppBridge({
    connect: (pluginId, onEvent) => {
      const host = extensions()
      if (!host?.connectApp) return { call: async () => { throw new Error('Its plugin is not running.') }, close: () => {} }
      return host.connectApp(pluginId, onEvent)
    },
    notify: ({ pluginId, state }) => notify({ pluginId, state }),
    makeChannel: () => new MessageChannelMain(),
    logger,
  })

  const sessionFor = (pluginId) => {
    const existing = prepared.get(pluginId)
    if (existing) return existing
    const ses = session.fromPartition(appPartition(pluginId), { cache: false })
    hardenAppSession(ses, pluginId, request => serveAppRequest(request, {
      pluginId,
      page: id => extensions()?.appPage?.(id) ?? { ok: false, reason: 'HarnessDesk is starting.' },
      kitDirectory,
      tokens: () => bridge.desk().tokens,
    }))
    pluginOfSession.set(ses, pluginId)
    prepared.set(pluginId, ses)
    return ses
  }

  /**
   * `will-attach-webview` for an app page. Returns false for any other web
   * view, which the caller then handles as before; for an app page it either
   * sets its preferences or refuses it, and returns true.
   */
  const attach = (event, webPreferences, params) => {
    const pluginId = appPluginOfPartition(params.partition) ?? appPluginOfPartition(webPreferences.partition)
    const claims = pluginId !== null || appPluginOfUrl(params.src ?? '') !== null
    if (!claims) return false
    if (pluginId === null || appPluginOfUrl(params.src ?? '') !== pluginId) {
      event.preventDefault()
      return true
    }
    // The walls stand before the guest exists, so its first request meets them.
    sessionFor(pluginId)
    appWebPreferences(webPreferences, { pluginId, preload })
    return true
  }

  /** `did-attach-webview` for an app page; false for any other guest. */
  const adopt = (guest) => {
    const pluginId = pluginOfSession.get(guest.session)
    if (pluginId === undefined) return false
    guests.set(guest.id, pluginId)
    guardAppGuest(guest, pluginId)
    guest.on('render-process-gone', () => {
      bridge.close(guest.id)
      notify({ pluginId, state: 'page-gone' })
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
    const pluginId = guests.get(guest.id)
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

  return { attach, adopt, owns, bridge }
}

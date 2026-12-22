import { randomUUID } from 'node:crypto'
import { isAppNavigation } from './navigation.mjs'

export const remoteWindowOptions = name => ({
  title: `${name} — HarnessDesk`,
  width: 1120, height: 760, minWidth: 720, minHeight: 520,
  webPreferences: {
    partition: `machine-${randomUUID()}`,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
  },
})

const waiting = 'data:text/html;charset=utf-8,' + encodeURIComponent(
  '<!doctype html><meta charset="utf-8"><title>Connecting…</title><p role="status">Connecting to your machine…</p>',
)

export const createRemoteWindow = ({ BrowserWindow, name, origin, openExternal, onClose }) => {
  const window = new BrowserWindow(remoteWindowOptions(name))
  const contents = window.webContents
  const isolated = contents.session
  const webSocketOrigin = origin.replace(/^http:/, 'ws:')
  const inTunnel = url => isAppNavigation(origin, url) || isAppNavigation(webSocketOrigin, url)

  // Copy buttons write text to this Mac's clipboard. Every other permission,
  // reading the clipboard included, stays refused.
  const mayCopy = (permission, url, details) => permission === 'clipboard-sanitized-write' &&
    details?.isMainFrame === true && isAppNavigation(origin, url)
  isolated.setPermissionCheckHandler((_contents, permission, from, details) => mayCopy(permission, from, details))
  isolated.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(mayCopy(permission, details?.requestingUrl, details)))
  isolated.setDevicePermissionHandler(() => false)
  isolated.setDisplayMediaRequestHandler((_request, callback) => callback({}))
  isolated.on('will-download', (event) => event.preventDefault())
  isolated.webRequest.onBeforeRequest((details, callback) => callback({
    cancel: !inTunnel(details.url) && details.url !== waiting &&
      !(details.resourceType !== 'mainFrame' && /^(data|blob):/.test(details.url)),
  }))
  const external = raw => {
    try {
      const url = new URL(raw)
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password &&
          !inTunnel(url.href)) openExternal(url.href)
    } catch { /* Ignore malformed targets. */ }
  }
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (['foreground-tab', 'background-tab', 'new-window'].includes(disposition)) external(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (isAppNavigation(origin, url)) return
    event.preventDefault()
    external(url)
  })
  contents.on('will-redirect', (event, url) => {
    if (!isAppNavigation(origin, url)) event.preventDefault()
  })
  contents.on('will-attach-webview', event => event.preventDefault())
  window.on('page-title-updated', event => event.preventDefault())
  let connectedUrl = null
  let met = false
  let loadedUrl = null
  let loading = false
  let retry
  // A dropped tunnel can fail the page's scripts after its document arrived,
  // leaving a window that finished loading but never started. Any failed
  // page asset marks the load incomplete, so a reconnect loads it again.
  let incomplete = false
  const pageAsset = details => inTunnel(details.url) && ['mainFrame', 'script', 'stylesheet'].includes(details.resourceType)
  isolated.webRequest.onCompleted(details => { if (pageAsset(details) && details.statusCode >= 400) incomplete = true })
  isolated.webRequest.onErrorOccurred(details => { if (pageAsset(details) && details.error !== 'net::ERR_ABORTED') incomplete = true })
  const load = async () => {
    if (loading || window.isDestroyed() || !connectedUrl || connectedUrl === loadedUrl) return
    loading = true
    const url = connectedUrl
    incomplete = false
    try { await window.loadURL(url); if (!incomplete) loadedUrl = url }
    catch { /* Retry an interrupted top-level load while the tunnel is still open. */ }
    finally {
      loading = false
      if (!window.isDestroyed() && connectedUrl && loadedUrl !== connectedUrl) retry = setTimeout(() => void load(), 1000)
    }
  }
  window.on('closed', () => {
    clearTimeout(retry)
    onClose()
  })
  void window.loadURL(waiting).catch(() => {})
  return {
    focus: () => { if (window.isMinimized()) window.restore(); window.focus() },
    close: () => { if (!window.isDestroyed()) window.destroy() },
    update: event => {
      if (window.isDestroyed()) return
      clearTimeout(retry)
      connectedUrl = event.state === 'connected' ? event.url : null
      if (incomplete) loadedUrl = null
      if (connectedUrl) met = true
      window.setTitle(connectedUrl ? `${name} — HarnessDesk` : `${name} — ${met ? 'Reconnecting' : 'Connecting'}…`)
      if (connectedUrl) void load()
    },
  }
}

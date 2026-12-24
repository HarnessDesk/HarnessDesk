import { createReadStream } from 'node:fs'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import { Readable } from 'node:stream'

/**
 * A plugin's own screen: where its page comes from, and the walls around it.
 *
 * Each plugin granted `app` gets one origin, `harnessdesk-app://<plugin id>`,
 * in a session of its own that keeps nothing on disk. That session answers
 * the scheme for its own plugin's folder and nothing else, and refuses every
 * request that is not to its own origin, so the page has no network and
 * cannot load another plugin's files or the desk's. The page runs with no
 * Node, context isolation and the Chromium sandbox, under a content policy
 * that admits only its own origin. Its one way out is the message port the
 * desk hands it (`app-bridge.mjs`).
 *
 * Everything here takes Electron's objects as arguments, so the walls are
 * tested without starting Electron (`app-sandbox.test.mjs`), and proven with
 * it in `script/app-sandbox-proof.mjs`.
 */

export const APP_SCHEME = 'harnessdesk-app'

/** The kit's folder on every page's origin, versioned with the plugin API's major. */
export const APP_KIT_PATH = '/.harnessdesk/kit/1/'

/** Where a page finds its plugin's own artifacts, by the id in `artifact:<id>` (`app.artifact` in the kit). */
export const APP_ARTIFACT_PATH = '/.harnessdesk/artifact/'

const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
/** What a plugin id is: the plugin host's own rule. */
export const APP_PLUGIN_ID = PLUGIN_ID

/** No `persist:` prefix: an app page's session keeps nothing on disk. Its state lives in its plugin process. */
export const appPartition = (pluginId) => `harnessdesk-app-${pluginId}`

export const appPluginOfPartition = (partition) => {
  const match = /^harnessdesk-app-(.+)$/.exec(typeof partition === 'string' ? partition : '')
  return match && PLUGIN_ID.test(match[1]) ? match[1] : null
}

export const appOrigin = (pluginId) => `${APP_SCHEME}://${pluginId}`

/** The plugin whose origin a URL is on, or null for any other URL. */
export const appPluginOfUrl = (url) => {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== `${APP_SCHEME}:` || parsed.username || parsed.password || parsed.port) return null
    return PLUGIN_ID.test(parsed.hostname) ? parsed.hostname : null
  } catch {
    return null
  }
}

/** Registered before the app is ready: a standard, secure scheme, so the page has a real origin of its own. */
export const appSchemePrivileges = () => ({
  scheme: APP_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: false, allowServiceWorkers: false, bypassCSP: false, codeCache: false },
})

/**
 * The page's content policy: its own origin, and nothing else. Inline style
 * is allowed (the kit's controls and most page builders set it); inline
 * script is not.
 */
export const APP_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const HEADERS = {
  'Content-Security-Policy': APP_CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), display-capture=(), fullscreen=(), clipboard-read=()',
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
}

const answer = (status, body, type = 'text/plain; charset=utf-8') =>
  new Response(body, { status, headers: { ...HEADERS, 'Content-Type': type } })

const within = (root, path) => {
  const step = relative(root, path)
  return step === '' || (!step.startsWith('..') && !isAbsolute(step))
}

/** The manifest's name, as the installer writes it; never served. */
const APP_MANIFEST = 'harnessdesk.plugin.json'

/**
 * Whether a path inside a plugin's folder is never a page's to load: its
 * manifest, anything hidden (a name starting with a dot, which is also where
 * the host keeps what it writes there), and installed packages. `steps` is
 * the path relative to the plugin's folder.
 */
export const hiddenFromPage = (steps) => {
  const parts = steps.split(/[\\/]/).filter(Boolean)
  return parts.some(part => part.startsWith('.') || part.toLowerCase() === 'node_modules')
    || (parts.length === 1 && parts[0].toLowerCase() === APP_MANIFEST)
}

/**
 * The file a request path names inside a page's folder, followed through
 * links and refused when it lands outside, or on a file `hiddenFromPage`
 * keeps from it; null when there is none. `directory` is the plugin's own
 * folder, which the page's folder is inside.
 */
export const appFileFor = async (root, pathname, entry, directory = root) => {
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return null }
  if (decoded === '/' || decoded === '') decoded = `/${entry}`
  if (/[\0\\]/.test(decoded)) return null
  const parts = decoded.split('/').filter(Boolean)
  if (parts.some(part => part === '.' || part === '..')) return null
  try {
    const real = await realpath(join(root, ...parts))
    if (!within(await realpath(root), real)) return null
    const plugin = await realpath(directory)
    if (!within(plugin, real) || hiddenFromPage(relative(plugin, real))) return null
    return (await stat(real)).isFile() ? real : null
  } catch {
    return null
  }
}

/** A token's value, as the desk lends it: plain CSS, nothing that loads, nothing that escapes its declaration. */
const TOKEN_NAME = /^--hd-[a-z0-9-]{1,64}$/
// The font family names a face for each script it falls back to, over 300 characters in all.
const TOKEN_VALUE = /^[\w\s#%(),.+\-/'"*!]{0,1000}$/

/** The allowed characters leave only functions and strings that can span a declaration. */
const completeTokenValue = value => {
  let depth = 0
  let quote = ''
  for (let index = 0; index < value.length; index++) {
    const char = value[index]
    if (quote) {
      if (char === quote) quote = ''
      else if (char === '\n' || char === '\r' || char === '\f') return false
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '(') {
      depth++
    } else if (char === ')') {
      if (depth === 0) return false
      depth--
    } else if (char === '/' && value[index + 1] === '*') {
      return false
    }
  }
  return depth === 0 && quote === ''
}

export const readTokens = (raw) => {
  const tokens = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return tokens
  for (const [name, value] of Object.entries(raw).slice(0, 800)) {
    if (!TOKEN_NAME.test(name) || typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!TOKEN_VALUE.test(trimmed) || /url\s*\(|image\s*\(|image-set|expression|@|\\/i.test(trimmed) || !completeTokenValue(trimmed)) continue
    tokens[name] = trimmed
  }
  return tokens
}

/** Whether the desk is drawn light or dark; anything else is not said. */
export const readScheme = (raw) => raw === 'light' || raw === 'dark' ? raw : undefined

/** The desk's look as a style sheet, so a page's first paint already has it, native controls included. */
export const tokensCss = (tokens, scheme) =>
  `:root {\n${readScheme(scheme) ? `  color-scheme: ${scheme};\n` : ''}${Object.entries(readTokens(tokens)).map(([name, value]) => `  ${name}: ${value};`).join('\n')}\n}\n`

const ARTIFACT_ID = /^[A-Za-z0-9_-]{6,64}$/
/** How much of an artifact is read at a time: a long video is never held whole. */
const ARTIFACT_PIECE = 1024 * 1024

/**
 * An artifact is a file its plugin made or fetched, so it is data on the
 * page's origin and never a part of the page: opened on its own it runs
 * nothing and loads nothing.
 */
const ARTIFACT_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox"

/** What an artifact is served as: pictures, video and sound as themselves, words as plain text, and anything else as bytes. */
export const artifactType = (mimeType) => {
  const type = String(mimeType).split(';', 1)[0].trim().toLowerCase()
  if (/^(image|video|audio)\/[a-z0-9][a-z0-9.+-]{0,63}$/.test(type) || type === 'application/json') return type
  return type.startsWith('text/') ? 'text/plain; charset=utf-8' : 'application/octet-stream'
}

/** The one range a request asks for: null for the whole file, `false` for one the file does not have. */
export const readRange = (header, size) => {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec((header ?? '').trim())
  if (!match || (match[1] === '' && match[2] === '')) return null
  if (match[1] === '') {
    const last = Number(match[2])
    return last === 0 || size === 0 ? false : { start: Math.max(0, size - last), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  if (match[2] !== '' && Number(match[2]) < start) return null
  return start >= size ? false : { start, end }
}

/** An artifact's bytes from `start` to `end`, read as the page takes them. */
const artifactBody = (artifact, start, end) => {
  let at = start
  return new ReadableStream({
    pull: async (controller) => {
      const piece = await artifact.read(at, Math.min(ARTIFACT_PIECE, end + 1 - at))
      if (piece.length === 0) throw new Error('The artifact ended early.')
      at += piece.length
      controller.enqueue(piece)
      if (at > end) controller.close()
    },
  }, { highWaterMark: 0 })
}

const serveArtifact = async (request, id, artifact) => {
  const found = ARTIFACT_ID.test(id) ? await artifact?.(`artifact:${id}`) : null
  if (!found?.ok) return answer(404, found?.reason ?? 'Not found.')
  const { size } = found
  const range = readRange(request.headers.get('range'), size)
  const headers = { ...HEADERS, 'Content-Security-Policy': ARTIFACT_CSP, 'Content-Type': artifactType(found.mimeType), 'Accept-Ranges': 'bytes' }
  if (range === false) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
  const { start, end } = range ?? { start: 0, end: size - 1 }
  headers['Content-Length'] = String(end + 1 - start)
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  const body = request.method === 'HEAD' || end < start ? null : artifactBody(found, start, end)
  return new Response(body, { status: range ? 206 : 200, headers })
}

/** The faces `kit.css` names. */
const KIT_FONTS = ['geist-latin.woff2', 'geist-latin-ext.woff2']

/**
 * Where the interface's build put a face the kit names: it carries a content
 * hash there, and the plain name in the source tree.
 */
export const kitFontIn = assets => async name => {
  const stem = name.slice(0, -'.woff2'.length)
  const built = (await readdir(assets).catch(() => [])).find(file =>
    file.startsWith(`${stem}-`) && file.endsWith('.woff2') && !file.slice(stem.length + 1, -'.woff2'.length).startsWith('ext-'))
  return built ? join(assets, built) : null
}

/**
 * Answers one request on a plugin's origin.
 *
 * `page()` is asked every time: the plugin must be on, running and agreed to
 * as it is now, not as it was when the page first loaded. The kit's folder
 * is the desk's and cannot be shadowed by a file of the plugin's, and
 * neither can the path its artifacts are on, which `artifact(reference)`
 * answers under the same checks.
 */
export const serveAppRequest = async (request, { pluginId, page, artifact, kitDirectory, fonts, tokens, scheme }) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') return answer(405, 'Not allowed.')
  let url
  try { url = new URL(request.url) } catch { return answer(400, 'Not a page address.') }
  if (appPluginOfUrl(request.url) !== pluginId) return answer(404, 'Not found.')
  if (url.pathname.startsWith(APP_KIT_PATH)) {
    const name = url.pathname.slice(APP_KIT_PATH.length)
    if (name === 'tokens.css') return answer(200, tokensCss(tokens(), scheme?.()), TYPES['.css'])
    if (KIT_FONTS.includes(name)) {
      const font = await fonts?.(name)
      return font ? answer(200, await readFile(font), TYPES['.woff2']) : answer(404, 'Not found.')
    }
    if (name !== 'kit.css' && name !== 'kit.js') return answer(404, 'Not found.')
    return answer(200, await readFile(join(kitDirectory, name)), TYPES[extname(name)])
  }
  if (url.pathname.startsWith(APP_ARTIFACT_PATH)) return serveArtifact(request, url.pathname.slice(APP_ARTIFACT_PATH.length), artifact)
  const served = await page(pluginId)
  if (!served?.ok) return answer(403, served?.reason ?? 'This screen is not available.')
  const file = await appFileFor(served.root, url.pathname, served.entry, served.directory ?? served.root)
  if (!file) return answer(404, 'Not found.')
  const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
  if (request.method === 'HEAD') return answer(200, null, type)
  return answer(200, Readable.toWeb(createReadStream(file)), type)
}

/**
 * Where everything a page's session sends goes when it is not a request the
 * line below answers: a proxy that is not there. `<-loopback>` takes away
 * Chromium's own exception for this machine's addresses, so a socket to
 * this machine meets the same dead end as one to anywhere else.
 */
export const APP_PROXY = Object.freeze({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:1', proxyBypassRules: '<-loopback>' })

/** A page's session saves nothing to disk. */
const refuseDownload = event => event.preventDefault()

/**
 * The walls of one plugin's session. Resolves once every wall stands, the
 * proxy included, and rejects when one could not be put up; the desk lets a
 * page attach only to a session whose walls stood (`app-pages.mjs`).
 *
 * Safe to run again on the same session: Electron keeps a partition's
 * session for the life of the desk, so the desk asks again after a failure
 * on the session it already has, and each wall is put up afresh rather than
 * refused as one that is already there.
 */
export const hardenAppSession = async (ses, pluginId, serve) => {
  const own = appOrigin(pluginId)
  if (ses.protocol.isProtocolHandled(APP_SCHEME)) ses.protocol.unhandle(APP_SCHEME)
  ses.protocol.handle(APP_SCHEME, request => serve(request))
  // The network, every scheme of it: only its own origin is answered.
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !(details.url === own || details.url.startsWith(`${own}/`)) })
  })
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler?.(() => false)
  ses.setDisplayMediaRequestHandler?.((_request, callback) => callback({}))
  ses.setSpellCheckerEnabled?.(false)
  ses.removeListener('will-download', refuseDownload)
  ses.on('will-download', refuseDownload)
  // What sends without a request the line above sees, a WebRTC socket or a
  // preconnect, meets the proxy; WebRTC sends nothing that bypasses it
  // (`guardAppGuest`).
  await ses.setProxy(APP_PROXY)
}

/**
 * The web view's own settings for an app page, whatever the window's element
 * asked for: the plugin's own partition, the desk's minimal bridge preload
 * and nothing else; no Node, isolated, sandboxed, no popups, and no dialogs a
 * page could dress as the desk's.
 */
export const appWebPreferences = (webPreferences, { pluginId, preload }) => {
  for (const key of Object.keys(webPreferences)) delete webPreferences[key]
  Object.assign(webPreferences, {
    partition: appPartition(pluginId),
    preload,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    plugins: false,
    disablePopups: true,
    disableDialogs: true,
    navigateOnDragDrop: false,
    spellcheck: false,
    enableWebSQL: false,
    autoplayPolicy: 'document-user-activation-required',
    disableHtmlFullscreenWindowResize: true,
  })
  return webPreferences
}

/** Keeps a page on its own origin: no windows, no navigation away, no frames elsewhere. */
export const guardAppGuest = (guest, pluginId) => {
  const ownUrl = url => appPluginOfUrl(url) === pluginId
  guest.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Electron passes the address on the event; older builds passed it second.
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    guest.on(name, (event, url) => { if (!ownUrl(event?.url ?? url)) event.preventDefault() })
  }
  // WebRTC only through the proxy, which is not there: no UDP of its own.
  guest.setWebRTCIPHandlingPolicy?.('disable_non_proxied_udp')
}

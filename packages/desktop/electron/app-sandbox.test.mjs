import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import {
  APP_ARTIFACT_PATH,
  APP_CSP,
  APP_KIT_PATH,
  APP_PROXY,
  appFileFor,
  appOrigin,
  appPartition,
  appPluginOfPartition,
  appPluginOfUrl,
  appSchemePrivileges,
  appWebPreferences,
  artifactType,
  guardAppGuest,
  hardenAppSession,
  hiddenFromPage,
  kitFontIn,
  readRange,
  readTokens,
  serveAppRequest,
  tokensCss,
} from './app-sandbox.mjs'

/**
 * The walls around a plugin's page, held without Electron: which origin is a
 * plugin's, what its session answers and refuses, what its web view runs
 * with. `script/app-sandbox-proof.mjs` holds the same in a real Chromium.
 */

const kitDirectory = join(dirname(fileURLToPath(import.meta.url)), 'assets', 'app-kit')

const folder = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-app-sandbox-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const page = join(root, 'studio', 'app')
  await mkdir(join(page, 'parts'), { recursive: true })
  await writeFile(join(page, 'index.html'), '<!doctype html><title>Studio</title>')
  await writeFile(join(page, 'parts', 'main.js'), 'console.log(1)')
  await writeFile(join(root, 'studio', 'harnessdesk.plugin.json'), '{"secret":true}')
  await mkdir(join(root, 'other'), { recursive: true })
  await writeFile(join(root, 'other', 'private.txt'), 'another plugin')
  return { root, page }
}

test("a plugin's origin is its id on the app scheme, and nothing else is", () => {
  assert.equal(appOrigin('studio'), 'harnessdesk-app://studio')
  assert.equal(appPluginOfUrl('harnessdesk-app://studio/index.html'), 'studio')
  for (const url of [
    'https://studio/', 'harnessdesk-app://Studio_X/', 'harnessdesk-app://user@studio/', 'harnessdesk-app://studio:8080/',
    'file:///studio', 'not a url', 'harnessdesk-app://-studio/',
  ]) assert.equal(appPluginOfUrl(url), null, url)
  assert.equal(appPluginOfPartition(appPartition('studio')), 'studio')
  assert.equal(appPluginOfPartition('persist:harnessdesk-app-studio'), null, 'a page keeps nothing on disk')
  assert.equal(appPluginOfPartition('persist:browser'), null)
  const { privileges } = appSchemePrivileges()
  assert.equal(privileges.standard, true)
  assert.equal(privileges.bypassCSP, false)
  assert.equal(privileges.allowServiceWorkers, false)
})

test('the content policy admits its own origin only, and no inline script', () => {
  const rules = new Map(APP_CSP.split('; ').map(rule => [rule.split(' ')[0], rule.split(' ').slice(1)]))
  assert.deepEqual(rules.get('default-src'), ["'none'"])
  assert.deepEqual(rules.get('script-src'), ["'self'"])
  assert.deepEqual(rules.get('connect-src'), ["'self'"])
  assert.deepEqual(rules.get('frame-src'), ["'none'"])
  assert.deepEqual(rules.get('form-action'), ["'none'"])
  assert.doesNotMatch(APP_CSP, /unsafe-eval|https?:|\*/)
})

test("a request reaches only a file inside the page's own folder", async (t) => {
  const { page, root } = await folder(t)
  assert.equal(await appFileFor(page, '/', 'index.html'), await appFileFor(page, '/index.html', 'index.html'))
  assert.match(await appFileFor(page, '/parts/main.js', 'index.html') ?? '', /main\.js$/)
  for (const path of ['/../harnessdesk.plugin.json', '/%2e%2e/harnessdesk.plugin.json', '/parts/../../harnessdesk.plugin.json', '/..%2f..%2fother/private.txt', '/parts', '/a%00b', '/..\\harnessdesk.plugin.json', '/%E0%A4%A']) {
    assert.equal(await appFileFor(page, path, 'index.html'), null, path)
  }
  await symlink(join(root, 'other', 'private.txt'), join(page, 'link.txt'))
  await symlink(join(root, 'other'), join(page, 'elsewhere'))
  assert.equal(await appFileFor(page, '/link.txt', 'index.html'), null, 'a link out is not followed')
  assert.equal(await appFileFor(page, '/elsewhere/private.txt', 'index.html'), null)
})

test("a page whose entry is at its plugin's root is still not served its manifest, hidden files, packages or what the desk writes there", async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hd-app-root-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const plugin = join(root, 'studio')
  await mkdir(join(plugin, 'node_modules', 'left-pad'), { recursive: true })
  await mkdir(join(plugin, '.git'), { recursive: true })
  await mkdir(join(plugin, 'parts'), { recursive: true })
  await writeFile(join(plugin, 'index.html'), '<!doctype html><title>Studio</title>')
  await writeFile(join(plugin, 'parts', 'main.js'), 'console.log(1)')
  await writeFile(join(plugin, 'harnessdesk.plugin.json'), '{"secret":true}')
  await writeFile(join(plugin, '.harnessdesk-source.json'), '{"from":"npm"}')
  await writeFile(join(plugin, '.env'), 'TOKEN=placeholder')
  await writeFile(join(plugin, '.git', 'config'), '[core]')
  await writeFile(join(plugin, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1')
  await symlink(join(plugin, 'harnessdesk.plugin.json'), join(plugin, 'parts', 'manifest.json'))
  await symlink(join(plugin, 'node_modules'), join(plugin, 'parts', 'packages'))
  await symlink(join(plugin, '.harnessdesk-source.json'), join(plugin, 'source.json'))
  const serve = (path) => appFileFor(plugin, path, 'index.html', plugin)
  assert.match(await serve('/') ?? '', /index\.html$/)
  assert.match(await serve('/parts/main.js') ?? '', /main\.js$/)
  for (const path of [
    '/harnessdesk.plugin.json', '/HARNESSDESK.PLUGIN.JSON', '/.harnessdesk-source.json', '/.env', '/.git/config',
    '/node_modules/left-pad/index.js', '/Node_Modules/left-pad/index.js', '/parts/manifest.json', '/parts/packages/left-pad/index.js', '/source.json',
  ]) assert.equal(await serve(path), null, path)
  // A page in its own folder reaches nothing above it, the plugin's own files included.
  assert.equal(await appFileFor(join(plugin, 'parts'), '/../harnessdesk.plugin.json', 'main.js', plugin), null)
  assert.equal(hiddenFromPage('parts/harnessdesk.plugin.json'), false, 'only the manifest itself is kept back, not a file of the same name in a folder')
  assert.equal(hiddenFromPage('a/.b/c'), true)
  assert.equal(hiddenFromPage('a/node_modules'), true)
})

test('the scheme answers its own plugin, under the content policy, and refuses the rest', async (t) => {
  const { page } = await folder(t)
  let agreed = { ok: true, root: page, entry: 'index.html' }
  const serve = request => serveAppRequest(request, {
    pluginId: 'studio',
    page: async () => agreed,
    kitDirectory,
    tokens: () => ({ '--hd-background': '#fff', '--hd-evil': 'url(https://example.com/x)', '--hd-escape': 'red; } body { display: none' }),
  })
  const index = await serve(new Request('harnessdesk-app://studio/'))
  assert.equal(index.status, 200)
  assert.equal(index.headers.get('content-security-policy'), APP_CSP)
  assert.equal(index.headers.get('x-content-type-options'), 'nosniff')
  assert.match(await index.text(), /Studio/)

  assert.equal((await serve(new Request('harnessdesk-app://other/'))).status, 404, "another plugin's origin is not this session's")
  assert.equal((await serve(new Request('harnessdesk-app://studio/', { method: 'POST', body: 'x' }))).status, 405)

  const kit = await serve(new Request(`harnessdesk-app://studio${APP_KIT_PATH}kit.css`))
  assert.equal(kit.status, 200)
  assert.match(await kit.text(), /hd-button/)
  assert.equal((await serve(new Request(`harnessdesk-app://studio${APP_KIT_PATH}../../../index.html`))).status, 200, 'normalised by URL to the page itself')
  assert.equal((await serve(new Request(`harnessdesk-app://studio${APP_KIT_PATH}secret.json`))).status, 404)
  const tokens = await (await serve(new Request(`harnessdesk-app://studio${APP_KIT_PATH}tokens.css`))).text()
  assert.match(tokens, /--hd-background: #fff;/)
  assert.doesNotMatch(tokens, /url\(|display: none|--hd-evil|--hd-escape/)

  agreed = { ok: false, reason: 'It is turned off.' }
  const refused = await serve(new Request('harnessdesk-app://studio/'))
  assert.equal(refused.status, 403)
  assert.equal(await refused.text(), 'It is turned off.')
  assert.equal(refused.headers.get('content-security-policy'), APP_CSP)
})

/** A page's session over one artifact of its plugin's, noting what was read of it. */
const artifactRig = ({ bytes = Buffer.from('0123456789'), mimeType = 'video/mp4', read } = {}) => {
  const asked = []
  const reads = []
  const state = { found: null }
  const serve = (path, headers = {}, method = 'GET') => serveAppRequest(new Request(`harnessdesk-app://studio${path}`, { headers, method }), {
    pluginId: 'studio',
    page: async () => ({ ok: false, reason: 'not asked for a page' }),
    artifact: async (reference) => {
      asked.push(reference)
      return state.found ?? { ok: true, mimeType, size: bytes.length, read: read ?? (async (offset, length) => { reads.push([offset, length]); return bytes.subarray(offset, offset + length) }) }
    },
    kitDirectory,
    tokens: () => ({}),
  })
  return { serve, asked, reads, state }
}

test("a page is served its plugin's artifact by reference, whole or the part it asks for", async () => {
  const { serve, asked } = artifactRig()
  const whole = await serve(`${APP_ARTIFACT_PATH}abc123`)
  assert.equal(whole.status, 200)
  assert.deepEqual(asked, ['artifact:abc123'])
  assert.equal(await whole.text(), '0123456789')
  assert.deepEqual(['content-type', 'content-length', 'accept-ranges', 'cache-control'].map(name => whole.headers.get(name)), ['video/mp4', '10', 'bytes', 'no-store'])

  const part = await serve(`${APP_ARTIFACT_PATH}abc123`, { range: 'bytes=2-5' })
  assert.equal(part.status, 206)
  assert.deepEqual([part.headers.get('content-range'), part.headers.get('content-length'), await part.text()], ['bytes 2-5/10', '4', '2345'])
  const rest = await serve(`${APP_ARTIFACT_PATH}abc123`, { range: 'bytes=8-' })
  assert.deepEqual([rest.status, await rest.text()], [206, '89'])
  const past = await serve(`${APP_ARTIFACT_PATH}abc123`, { range: 'bytes=10-' })
  assert.deepEqual([past.status, past.headers.get('content-range')], [416, 'bytes */10'])
  const head = await serve(`${APP_ARTIFACT_PATH}abc123`, {}, 'HEAD')
  assert.deepEqual([head.status, head.headers.get('content-length'), await head.text()], [200, '10', ''])
  const empty = await artifactRig({ bytes: Buffer.alloc(0) }).serve(`${APP_ARTIFACT_PATH}abc123`)
  assert.deepEqual([empty.status, empty.headers.get('content-length'), await empty.text()], [200, '0', ''])
})

test('a range is read as a browser sends it; one that is not a single range is the whole file', () => {
  assert.deepEqual(readRange('bytes=0-', 10), { start: 0, end: 9 })
  assert.deepEqual(readRange('bytes=3-99', 10), { start: 3, end: 9 })
  assert.deepEqual(readRange('bytes=-4', 10), { start: 6, end: 9 })
  assert.deepEqual(readRange('bytes=-40', 10), { start: 0, end: 9 })
  for (const whole of [null, '', 'bytes=-', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=1e3-']) assert.equal(readRange(whole, 10), null, String(whole))
  for (const none of ['bytes=10-', 'bytes=-0']) assert.equal(readRange(none, 10), false, none)
  assert.equal(readRange('bytes=0-', 0), false)
})

test('an artifact is data on the page: it is never a script or a document of its own', async () => {
  for (const [given, served] of [
    ['image/png', 'image/png'], ['IMAGE/SVG+XML; charset=utf-8', 'image/svg+xml'], ['audio/mpeg', 'audio/mpeg'], ['application/json', 'application/json'],
    ['text/html', 'text/plain; charset=utf-8'], ['text/javascript', 'text/plain; charset=utf-8'], ['application/javascript', 'application/octet-stream'],
    ['application/xhtml+xml', 'application/octet-stream'], ['image/png\r\nX-Other: 1', 'application/octet-stream'], ['', 'application/octet-stream'], [undefined, 'application/octet-stream'],
  ]) assert.equal(artifactType(given), served, String(given))
  const page = await artifactRig({ mimeType: 'text/html', bytes: Buffer.from('<script>1</script>') }).serve(`${APP_ARTIFACT_PATH}abc123`)
  assert.equal(page.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff')
  assert.match(page.headers.get('content-security-policy'), /^default-src 'none';.*; sandbox$/)
})

test("an artifact that is not its plugin's, or a path that names none, is not found", async () => {
  const { serve, asked, state } = artifactRig()
  for (const path of ['', 'x', '../secret', 'abc123/more', 'abc%31%32%33', 'abc123%00']) assert.notEqual((await serve(`${APP_ARTIFACT_PATH}${path}`)).status, 200, path)
  assert.deepEqual(asked, [], 'nothing that is not an id is asked for')
  state.found = { ok: false, reason: 'It has no such artifact.' }
  const missing = await serve(`${APP_ARTIFACT_PATH}abc123`)
  assert.deepEqual([missing.status, await missing.text()], [404, 'It has no such artifact.'])
  // Before the plugin host is up, there is no one to ask.
  const none = await serveAppRequest(new Request(`harnessdesk-app://studio${APP_ARTIFACT_PATH}abc123`), { pluginId: 'studio', page: async () => ({ ok: false }), kitDirectory, tokens: () => ({}) })
  assert.equal(none.status, 404)
})

test('a large artifact is read a piece at a time, and one refused part way ends the answer', async () => {
  const size = 5 * 1024 * 1024 + 3
  const bytes = Buffer.alloc(size, 7)
  const { serve, reads } = artifactRig({ bytes })
  const served = await serve(`${APP_ARTIFACT_PATH}abc123`)
  assert.deepEqual(reads, [], 'nothing is read before the page takes it')
  assert.equal((await served.arrayBuffer()).byteLength, size)
  assert.ok(reads.every(([, length]) => length <= 1024 * 1024))
  assert.equal(reads.length, 6)

  let pieces = 0
  const stopped = await artifactRig({ bytes, read: async (_offset, length) => { if (pieces++ > 1) throw new Error('It is turned off.'); return new Uint8Array(length) } }).serve(`${APP_ARTIFACT_PATH}abc123`)
  await assert.rejects(stopped.arrayBuffer())
  assert.equal(pieces, 3)
})

test('the kit serves the faces its sheet names, from the interface\'s build', async t => {
  const { page } = await folder(t)
  const assets = await mkdtemp(join(tmpdir(), 'hd-kit-fonts-'))
  t.after(() => rm(assets, { recursive: true, force: true }))
  await writeFile(join(assets, 'geist-latin-ext-Dr5IBr7O.woff2'), 'extended')
  await writeFile(join(assets, 'geist-latin-BGnTDqni.woff2'), 'latin')
  const serve = fonts => request => serveAppRequest(new Request(`harnessdesk-app://studio${APP_KIT_PATH}${request}`), {
    pluginId: 'studio', page: async () => ({ ok: true, root: page, entry: 'index.html' }), kitDirectory, fonts, tokens: () => ({}),
  })
  const sheet = await (await serve(kitFontIn(assets))('kit.css')).text()
  const named = [...sheet.matchAll(/url\('(geist[^']+)'\)/g)].map(match => match[1])
  assert.deepEqual(named.toSorted(), ['geist-latin-ext.woff2', 'geist-latin.woff2'])
  for (const [name, body] of [['geist-latin.woff2', 'latin'], ['geist-latin-ext.woff2', 'extended']]) {
    const face = await serve(kitFontIn(assets))(name)
    assert.equal(face.status, 200)
    assert.equal(face.headers.get('content-type'), 'font/woff2')
    assert.equal(await face.text(), body)
  }
  assert.equal((await serve(kitFontIn(join(assets, 'missing')))('geist-latin.woff2')).status, 404)
  assert.equal((await serve(undefined)('geist-latin.woff2')).status, 404)
})

test('the desk\'s whole font family reaches a page', async () => {
  const sheet = await readFile(join(dirname(fileURLToPath(import.meta.url)), '../../ui/src/design/foundation/tokens.css'), 'utf8')
  const value = name => sheet.match(new RegExp(`${name}:([^;]+);`))[1].replace(/\s+/g, ' ').trim()
  const resolve = text => text.replace(/var\((--hd-font-[a-z-]+)\)/g, (_, name) => resolve(value(name)))
  const family = resolve(value('--hd-font-family'))
  assert.match(family, /^'Geist'/)
  assert.equal(readTokens({ '--hd-font-family': family })['--hd-font-family'], family)
})

test('the sheet of tokens says light or dark, so the first paint is already right', () => {
  assert.match(tokensCss({ '--hd-background': '#111' }, 'dark'), /^:root \{\n  color-scheme: dark;\n  --hd-background: #111;\n\}/)
  assert.doesNotMatch(tokensCss({ '--hd-background': '#111' }), /color-scheme/)
  assert.doesNotMatch(tokensCss({}, 'dark; } body { display: none'), /color-scheme|display/)
})

test('tokens lent to a page are plain values under the desk prefix', () => {
  assert.deepEqual(readTokens({
    '--hd-accent': 'oklch(0.6 0.1 250)',
    '--hd-font-family': '"Inter", system-ui, sans-serif',
    '--hd-shadow': '0 1px 2px rgb(0 0 0 / 0.1)',
    '--other': 'red',
    '--hd-image': 'image-set("x.png" 1x)',
    '--hd-import': '@import',
    '--hd-escape': 'a\\62 c',
    '--hd-brace': 'red}',
    '--hd-number': 3,
  }), {
    '--hd-accent': 'oklch(0.6 0.1 250)',
    '--hd-font-family': '"Inter", system-ui, sans-serif',
    '--hd-shadow': '0 1px 2px rgb(0 0 0 / 0.1)',
  })
  assert.deepEqual(readTokens(null), {})
  assert.equal(tokensCss({ '--hd-x': '1px' }), ':root {\n  --hd-x: 1px;\n}\n')
})

test('a malformed token is omitted and the following declaration stays independent', () => {
  const longFamily = Array.from({ length: 18 }, (_, index) => `"Example Sans ${index}"`).join(', ')
  assert.ok(longFamily.length > 300)
  for (const invalid of [
    `${longFamily}, "Unfinished`,
    `${longFamily}, calc(1px`,
    'rgb(0 0 0))',
    '"line\nbreak"',
    '1px /* unfinished',
  ]) {
    assert.equal(tokensCss({ '--hd-font-family': invalid, '--hd-accent': 'rgb(10 20 30)' }),
      ':root {\n  --hd-accent: rgb(10 20 30);\n}\n')
  }
  assert.deepEqual(readTokens({
    '--hd-font-family': `${longFamily}, "Sans (Display)"`,
    '--hd-reading-width': 'min(100%, calc(42ch + 2px))',
  }), {
    '--hd-font-family': `${longFamily}, "Sans (Display)"`,
    '--hd-reading-width': 'min(100%, calc(42ch + 2px))',
  })
})

const fakeSession = () => {
  const ses = new EventEmitter()
  ses.handlers = {}
  // As Electron's: a scheme handled already is refused, not replaced.
  ses.protocol = {
    handle: (scheme, handler) => {
      if (ses.handlers[scheme]) throw new Error(`The scheme has been registered: ${scheme}`)
      ses.handlers[scheme] = handler
    },
    isProtocolHandled: (scheme) => scheme in ses.handlers,
    unhandle: (scheme) => { delete ses.handlers[scheme] },
  }
  ses.webRequest = { onBeforeRequest: (listener) => { ses.beforeRequest = listener } }
  ses.setProxy = async (config) => { ses.proxy = config }
  ses.setPermissionRequestHandler = (handler) => { ses.permissionRequest = handler }
  ses.setPermissionCheckHandler = (handler) => { ses.permissionCheck = handler }
  ses.setDevicePermissionHandler = (handler) => { ses.devicePermission = handler }
  ses.setDisplayMediaRequestHandler = (handler) => { ses.displayMedia = handler }
  ses.setSpellCheckerEnabled = (on) => { ses.spellcheck = on }
  return ses
}

test("a plugin's session reaches its own origin and nothing else", async () => {
  const ses = fakeSession()
  await hardenAppSession(ses, 'studio', () => new Response('ok'))
  // Every request goes to a proxy that answers nothing, loopback included:
  // without `<-loopback>`, Chromium would let local addresses past it.
  assert.deepEqual(ses.proxy, APP_PROXY)
  assert.equal(APP_PROXY.proxyBypassRules, '<-loopback>')
  assert.equal(typeof ses.handlers['harnessdesk-app'], 'function')
  const cancelled = (url) => {
    let decision
    ses.beforeRequest({ url }, (answer) => { decision = answer })
    return decision.cancel
  }
  assert.equal(cancelled('harnessdesk-app://studio/index.html'), false)
  assert.equal(cancelled('harnessdesk-app://studio'), false)
  for (const url of [
    'harnessdesk-app://other/index.html', 'harnessdesk-app://studio.other/', 'https://example.com/', 'http://127.0.0.1:3000/',
    'ws://127.0.0.1:9000/', 'wss://example.com/', 'file:///etc/hosts', 'harnessdesk://new', 'devtools://devtools/',
  ]) assert.equal(cancelled(url), true, url)
  assert.equal(ses.proxy.mode, 'fixed_servers')
  let granted
  ses.permissionRequest(null, 'media', (answer) => { granted = answer })
  assert.equal(granted, false)
  for (const permission of ['clipboard-sanitized-write', 'notifications', 'fullscreen', 'pointerLock', 'geolocation']) {
    assert.equal(ses.permissionCheck(null, permission), false, permission)
  }
  assert.equal(ses.devicePermission({}), false)
  let shared
  ses.displayMedia({}, (answer) => { shared = answer })
  assert.deepEqual(shared, {})
  const download = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  ses.emit('will-download', download)
  assert.equal(download.defaultPrevented, true)
})

test("a session whose proxy could not be set is not ready, says so, and is sealed when asked again", async () => {
  const ses = fakeSession()
  const setProxy = ses.setProxy
  ses.setProxy = async () => { throw new Error('no proxy') }
  await assert.rejects(hardenAppSession(ses, 'studio', () => new Response('first')), /no proxy/)

  // Electron hands back the same session; its walls go up again on it.
  ses.setProxy = setProxy
  await hardenAppSession(ses, 'studio', () => new Response('second'))
  assert.deepEqual(ses.proxy, APP_PROXY)
  assert.equal(await (await ses.handlers['harnessdesk-app']()).text(), 'second', 'the handler is the one it was asked again with')
  assert.equal(ses.listenerCount('will-download'), 1, 'one refusal of downloads, however often it was asked')
})

test("the web view runs with the desk's settings, not the element's", () => {
  const asked = {
    partition: 'harnessdesk-app-other', preload: '/tmp/evil.js', nodeIntegration: true, contextIsolation: false,
    sandbox: false, webSecurity: false, enableBlinkFeatures: 'Something', nodeIntegrationInSubFrames: true, disablePopups: false,
  }
  const settled = appWebPreferences(asked, { pluginId: 'studio', preload: '/desk/app-preload.cjs' })
  assert.equal(settled, asked, 'changed in place, as will-attach-webview requires')
  assert.equal(settled.partition, 'harnessdesk-app-studio')
  assert.equal(settled.preload, '/desk/app-preload.cjs')
  assert.equal(settled.nodeIntegration, false)
  assert.equal(settled.nodeIntegrationInSubFrames, false)
  assert.equal(settled.contextIsolation, true)
  assert.equal(settled.sandbox, true)
  assert.equal(settled.webSecurity, true)
  assert.equal(settled.disablePopups, true)
  assert.equal(settled.disableDialogs, true)
  assert.equal('enableBlinkFeatures' in settled, false)
})

test('a page stays on its own origin', () => {
  const guest = new EventEmitter()
  guest.setWindowOpenHandler = (handler) => { guest.open = handler }
  guest.setWebRTCIPHandlingPolicy = (policy) => { guest.webrtc = policy }
  guardAppGuest(guest, 'studio')
  assert.deepEqual(guest.open({ url: 'harnessdesk-app://studio/x' }), { action: 'deny' })
  assert.equal(guest.webrtc, 'disable_non_proxied_udp')
  const navigate = (name, url) => {
    const event = { url, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    guest.emit(name, event, url)
    return event.defaultPrevented
  }
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
    assert.equal(navigate(name, 'harnessdesk-app://studio/next.html'), false, name)
    assert.equal(navigate(name, 'https://example.com/'), true, name)
    assert.equal(navigate(name, 'harnessdesk-app://other/'), true, name)
  }
})

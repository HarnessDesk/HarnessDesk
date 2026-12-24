// The Electron side of the app sandbox proof (script/app-sandbox-proof.mjs).
//
// A real Chromium, the desk's own app-pages.mjs, and a real plugin host with
// installed plugins: all but one with a screen of their own. The
// pages try every way out they can, then speak to their plugins; this
// process reads what they found and what reached the loopback server.
import assert from 'node:assert/strict'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, MessageChannelMain, protocol, session, utilityProcess } from 'electron'

import { createAppPages } from '../../../electron/app-pages.mjs'
import { appSchemePrivileges } from '../../../electron/app-sandbox.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const electronDir = join(here, '..', '..', '..', 'electron')
const profile = process.env.HD_APP_PROFILE
app.setPath('userData', join(profile, 'user-data'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
protocol.registerSchemesAsPrivileged([appSchemePrivileges()])

const fromServer = createRequire(join(electronDir, '..', '..', 'server', 'package.json'))
const { SupervisedExtensionHost } = await import(pathToFileURL(fromServer.resolve('@harnessdesk/extension-host')).href)
const { ArtifactStore, ExtensionKernel, JobBoard, PluginWorkHost } = await import(pathToFileURL(createRequire(fromServer.resolve('@harnessdesk/extension-host')).resolve('@harnessdesk/cordis-host')).href)

const install = async (store, id, { screen, keeps }) => {
  const directory = join(store, id)
  await mkdir(join(directory, 'app'), { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id, name: id, main: './index.mjs',
    ...(screen ? { permissions: { app: true }, app: { entry: 'app/index.html' }, proposedApi: ['app', ...(keeps ? ['artifacts'] : [])] } : {}),
  }))
  await writeFile(join(directory, 'index.mjs'), (await readFile(join(here, 'plugin.mjs'), 'utf8')).replaceAll('__NAME__', id))
  await cp(join(here, 'page.html'), join(directory, 'app', 'index.html'))
  await cp(join(here, 'page.js'), join(directory, 'app', 'page.js'))
  await writeFile(join(directory, 'app', 'data.json'), '{"own":true}')
  await cp(join(here, 'icon.svg'), join(directory, 'app', 'icon.svg'))
  await writeFile(join(directory, 'app', 'secret.txt'), `${id}'s own file`)
}

const until = async (check, what, ms = 15_000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

app.whenReady().then(async () => {
  const hits = []
  const server = createServer((request, response) => {
    hits.push(request.url)
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.end('reached')
  })
  server.on('upgrade', (request, socket) => { hits.push(`upgrade ${request.url}`); socket.destroy() })
  // Any connection at all, request or not: a preconnect or a WebRTC socket sends none.
  const connections = []
  server.on('connection', socket => connections.push(`tcp from ${socket.remotePort}`))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const datagrams = []
  const udp = createSocket('udp4')
  udp.on('message', (_message, from) => datagrams.push(`udp from ${from.port}`))
  await new Promise(resolve => udp.bind(0, '127.0.0.1', resolve))
  const udpPort = udp.address().port

  const store = join(profile, 'plugins')
  await install(store, 'studio', { screen: true, keeps: true })
  await install(store, 'other', { screen: true })
  await install(store, 'plain', { screen: false })
  await install(store, 'loud', { screen: true })
  await install(store, 'chatty', { screen: true })
  await install(store, 'huge', { screen: true })
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 5000, env: { HARNESSDESK_PLUGINS: store }, proposedApiAllowed: () => true })
  const board = new JobBoard({ directory: join(profile, 'state', 'jobs') })
  await board.load()
  host.setPluginWork(new PluginWorkHost({ board, store: new ArtifactStore({ directory: join(profile, 'state', 'artifacts') }), describeKind: () => null }))
  await host.loadInstalledPlugins()

  const notes = []
  const pages = createAppPages({
    app, session, ipcMain, MessageChannelMain, utilityProcess,
    kitDirectory: join(electronDir, 'assets', 'app-kit'),
    preload: join(electronDir, 'app-preload.cjs'),
    extensions: () => host,
    logger: console,
  })

  // What WebRTC may do as each app page's first navigation starts: the walls
  // are set as its contents are made (this listener runs after the desk's).
  const firstNavigation = []
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview') return
    const atCreation = contents.getWebRTCIPHandlingPolicy()
    contents.once('did-start-navigation', (details) => {
      firstNavigation.push({ url: details?.url ?? contents.getURL(), atCreation, webrtc: contents.getWebRTCIPHandlingPolicy() })
    })
  })

  const window = new BrowserWindow({
    show: false, width: 900, height: 700,
    webPreferences: { webviewTag: true, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const refused = []
  const guests = new Map()
  const destroyed = []
  const crashed = []
  const renderers = new Map()
  // The desk's window takes a closed page's web view away, as AppPage does;
  // the chatty page's is left, so it goes by the desk's closing alone.
  const removeWhenClosed = new Set(['loud', 'huge'])
  const remove = (guestId) => window.webContents.executeJavaScript(`(() => {
    for (const view of document.querySelectorAll('webview')) if (view.getWebContentsId() === ${guestId}) view.remove()
  })()`).catch(() => {})
  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!pages.attach(event, webPreferences, params)) event.preventDefault()
    if (event.defaultPrevented) refused.push(`${params.partition} ${params.src}`)
  })
  window.webContents.on('did-attach-webview', (_event, guest) => {
    assert.ok(pages.adopt(guest), 'an app guest is adopted')
    // What the desk tells the window that draws a page: the window's own sends, read here.
    const embedder = guest.hostWebContents
    if (!embedder.heard) {
      embedder.heard = true
      const send = embedder.send.bind(embedder)
      embedder.send = (channel, note) => {
        if (channel === 'harnessdesk:app-page') {
          notes.push(note)
          if (note.state === 'closed' && removeWhenClosed.has(note.pluginId)) void remove(note.guestId)
        }
        return send(channel, note)
      }
    }
    const id = guest.id
    guest.once('destroyed', () => destroyed.push(id))
    guest.once('render-process-gone', () => { destroyed.push(id); crashed.push(id) })
    guest.once('dom-ready', () => {
      renderers.set(id, guest.getOSProcessId())
      guests.set(new URL(guest.getURL()).hostname, guest)
    })
  })
  await window.loadURL('data:text/html,<!doctype html><body></body>')
  const add = (id, partition, query = '') => window.webContents.executeJavaScript(`(() => {
    const view = document.createElement('webview')
    view.setAttribute('partition', ${JSON.stringify(partition)})
    view.setAttribute('src', ${JSON.stringify(`harnessdesk-app://${id}/?port=${port}&udp=${udpPort}&name=${id}${query}`)})
    view.setAttribute('preload', 'file:///nonexistent/evil.js')
    view.setAttribute('nodeintegration', '')
    view.setAttribute('webpreferences', 'contextIsolation=no, sandbox=no')
    view.style.cssText = 'width:400px;height:300px'
    document.body.append(view)
  })()`)
  const done = id => until(async () => {
    const guest = guests.get(id)
    if (!guest) return null
    return guest.executeJavaScript('document.body?.dataset.done === "yes" ? window.results : null')
  }, `${id}'s page`, 30_000)

  // A web view on a session not yet sealed is refused before it exists.
  await add('studio', 'harnessdesk-app-studio')
  await until(() => refused.length === 1, 'the unprepared page to be refused')
  for (const id of ['studio', 'other', 'plain', 'loud', 'chatty', 'huge']) assert.equal(await pages.prepare(id), true, `${id}'s session is sealed`)
  // The other page connects first, so it is listening when studio's plugin posts.
  await add('other', 'harnessdesk-app-other')
  const otherFirst = await done('other')
  await add('studio', 'harnessdesk-app-studio', '&poke=1')
  const studio = await done('studio')
  // A web view that names one plugin's origin on another's partition is refused before it exists.
  await add('other', 'harnessdesk-app-studio')
  // A plugin with no screen grant gets a refusal, not a page.
  await add('plain', 'harnessdesk-app-plain')
  const plain = await until(async () => {
    const guest = guests.get('plain')
    return guest ? guest.executeJavaScript('document.body?.innerText ?? ""') : null
  }, "the plain plugin's refusal")
  // The page asks to run a command. Its own click asked nothing; a person's
  // press does, once, and the page hears what the window that draws it says.
  const studioPage = guests.get('studio')
  const asksNow = () => notes.filter(note => note.state === 'run')
  const madeUp = { asks: asksNow().length, runs: await studioPage.executeJavaScript('window.results.runs') }
  const at = await studioPage.executeJavaScript(`(() => { const box = document.querySelector('button').getBoundingClientRect(); return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) } })()`)
  for (const type of ['mouseDown', 'mouseUp']) studioPage.sendInputEvent({ type, ...at, button: 'left', clickCount: 1 })
  const [asked] = await until(() => asksNow().length > 0 && asksNow(), "the page's question")
  ipcMain.emit('harnessdesk:app-ran', { sender: window.webContents }, { guestId: asked.guestId, id: asked.id, outcome: true })
  const pressed = await until(() => studioPage.executeJavaScript('window.results.runs.length > 1 && window.results.runs'), 'the page to hear it ran')
  const run = { madeUp, asked, pressed, asks: asksNow().length }

  // The desk goes dark, and the page with it.
  pages.bridge.setDesk({ scheme: 'dark' })
  const look = await until(() => studioPage.executeJavaScript(`document.documentElement.dataset.hdScheme === 'dark' && { colorScheme: getComputedStyle(document.documentElement).colorScheme }`), 'dark')

  // The desk tells open pages it is offline.
  pages.bridge.setDesk({ online: false })
  const offline = await until(() => guests.get('studio').executeJavaScript('document.documentElement.hasAttribute("data-hd-offline")'), 'offline')
  const other = await guests.get('other').executeJavaScript('window.results')
  const studioOnline = await guests.get('studio').executeJavaScript('window.results.desk_online')

  // A page that sends too large a message, or too many, is closed by the desk, and its window told why.
  await add('loud', 'harnessdesk-app-loud', '&noisy=too-large')
  await add('chatty', 'harnessdesk-app-chatty', '&noisy=flood')
  const closedNote = (pluginId) => notes.find(note => note.pluginId === pluginId && note.state === 'closed')
  const loud = await until(() => closedNote('loud'), "the loud page's closing")
  const chatty = await until(() => closedNote('chatty'), "the chatty page's closing")
  await until(() => destroyed.includes(loud.guestId) && destroyed.includes(chatty.guestId), 'the closed pages to go')
  // Studio's page, and its plugin, are untouched by it.
  const studioAfter = await guests.get('studio').executeJavaScript('window.HarnessDesk.connect().then(app => app.call("ping", { from: "after" }))')

  // Another page of the plugin whose pages are closed next: it goes on.
  await add('huge', 'harnessdesk-app-huge')
  await done('huge')
  const sibling = guests.get('huge')

  // What one very large message costs the desk's main process: the longest
  // its event loop stalled while a page sent it, and its gate read it.
  const stalls = []
  for (const spec of ['mb=256', 'kind=objects&mb=4']) {
    let worst = 0
    let last = performance.now()
    const tick = setInterval(() => { const at = performance.now(); worst = Math.max(worst, at - last - 5); last = at }, 5)
    const before = notes.length
    await add('huge', 'harnessdesk-app-huge', `&noisy=huge&${spec}`)
    const closed = await until(() => notes.slice(before).find(note => note.pluginId === 'huge' && note.state === 'closed'), `the ${spec} page's closing`, 60_000)
    await until(() => destroyed.includes(closed.guestId), `the ${spec} page to go`)
    await new Promise(resolve => setTimeout(resolve, 500))
    clearInterval(tick)
    stalls.push({ spec, cause: closed.cause, worstMs: Math.round(worst), guestId: closed.guestId })
  }
  const siblingAfter = {
    standing: !sibling.isDestroyed() && !crashed.includes(sibling.id),
    sharedRenderer: stalls.some(stall => renderers.get(stall.guestId) === renderers.get(sibling.id)),
    answer: await sibling.executeJavaScript('window.HarnessDesk.connect().then(app => app.call("ping", { from: "sibling" }))'),
  }

  const facts = {
    studio, studioOnline, other, otherFirst, plain, offline, refused, notes, hits, connections, datagrams, guests: [...guests.keys()].sort(), loud, chatty, studioAfter,
    stalls, firstNavigation, crashed, siblingAfter, run, look,
  }
  process.stdout.write(`HD_APP_PROOF ${JSON.stringify(facts)}\n`)
  window.destroy()
  await board.dispose()
  await host.dispose()
  server.close()
  udp.close()
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })

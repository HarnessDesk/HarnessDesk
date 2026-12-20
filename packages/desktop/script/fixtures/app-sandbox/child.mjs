// The Electron side of the app sandbox proof (script/app-sandbox-proof.mjs).
//
// A real Chromium, the desk's own app-pages.mjs, and a real plugin host with
// three installed plugins: two with a screen of their own, one without. The
// pages try every way out they can, then speak to their plugins; this
// process reads what they found and what reached the loopback server.
import assert from 'node:assert/strict'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, BrowserWindow, ipcMain, MessageChannelMain, protocol, session } from 'electron'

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
const { ExtensionKernel } = await import(pathToFileURL(createRequire(fromServer.resolve('@harnessdesk/extension-host')).resolve('@harnessdesk/cordis-host')).href)

const install = async (store, id, { screen }) => {
  const directory = join(store, id)
  await mkdir(join(directory, 'app'), { recursive: true })
  await writeFile(join(directory, 'harnessdesk.plugin.json'), JSON.stringify({
    id, name: id, main: './index.mjs',
    ...(screen ? { permissions: { app: true }, app: { entry: 'app/index.html' } } : {}),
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
  await install(store, 'studio', { screen: true })
  await install(store, 'other', { screen: true })
  await install(store, 'plain', { screen: false })
  await install(store, 'loud', { screen: true })
  await install(store, 'chatty', { screen: true })
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 5000, env: { HARNESSDESK_PLUGINS: store } })
  await host.loadInstalledPlugins()

  const notes = []
  const pages = createAppPages({
    session, ipcMain, MessageChannelMain,
    kitDirectory: join(electronDir, 'assets', 'app-kit'),
    preload: join(electronDir, 'app-preload.cjs'),
    extensions: () => host,
    logger: console,
  })

  const window = new BrowserWindow({
    show: false, width: 900, height: 700,
    webPreferences: { webviewTag: true, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const refused = []
  const guests = new Map()
  const destroyed = []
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
      embedder.send = (channel, note) => { if (channel === 'harnessdesk:app-page') notes.push(note); return send(channel, note) }
    }
    const id = guest.id
    guest.once('destroyed', () => destroyed.push(id))
    guest.once('render-process-gone', () => destroyed.push(id))
    guest.once('dom-ready', () => guests.set(new URL(guest.getURL()).hostname, guest))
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
  for (const id of ['studio', 'other', 'plain', 'loud', 'chatty']) assert.equal(await pages.prepare(id), true, `${id}'s session is sealed`)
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

  const facts = { studio, studioOnline, other, otherFirst, plain, offline, refused, notes, hits, connections, datagrams, guests: [...guests.keys()].sort(), loud, chatty, studioAfter }
  process.stdout.write(`HD_APP_PROOF ${JSON.stringify(facts)}\n`)
  window.destroy()
  await host.dispose()
  server.close()
  udp.close()
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })

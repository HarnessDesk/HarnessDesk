// The Electron side of the app sandbox proof (script/app-sandbox-proof.mjs).
//
// A real Chromium, the desk's own app-pages.mjs, and a real plugin host with
// three installed plugins: two with a screen of their own, one without. The
// pages try every way out they can, then speak to their plugins; this
// process reads what they found and what reached the loopback server.
import assert from 'node:assert/strict'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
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
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  const store = join(profile, 'plugins')
  await install(store, 'studio', { screen: true })
  await install(store, 'other', { screen: true })
  await install(store, 'plain', { screen: false })
  const host = new SupervisedExtensionHost(new ExtensionKernel(), { invokeTimeoutMs: 5000, env: { HARNESSDESK_PLUGINS: store } })
  await host.loadInstalledPlugins()

  const notes = []
  const windows = { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (_channel, note) => notes.push(note) } }] }
  const pages = createAppPages({
    session, ipcMain, MessageChannelMain, BrowserWindow: windows,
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
  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!pages.attach(event, webPreferences, params)) event.preventDefault()
    if (event.defaultPrevented) refused.push(`${params.partition} ${params.src}`)
  })
  window.webContents.on('did-attach-webview', (_event, guest) => {
    assert.ok(pages.adopt(guest), 'an app guest is adopted')
    guest.once('dom-ready', () => guests.set(new URL(guest.getURL()).hostname, guest))
  })
  await window.loadURL('data:text/html,<!doctype html><body></body>')
  const add = (id, partition, query = '') => window.webContents.executeJavaScript(`(() => {
    const view = document.createElement('webview')
    view.setAttribute('partition', ${JSON.stringify(partition)})
    view.setAttribute('src', ${JSON.stringify(`harnessdesk-app://${id}/?port=${port}&name=${id}${query}`)})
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
  }, `${id}'s page`)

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

  const facts = { studio, studioOnline, other, otherFirst, plain, offline, refused, notes, hits, guests: [...guests.keys()].sort() }
  process.stdout.write(`HD_APP_PROOF ${JSON.stringify(facts)}\n`)
  window.destroy()
  await host.dispose()
  server.close()
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })

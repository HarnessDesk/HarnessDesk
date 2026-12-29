import { app, autoUpdater as nativeUpdater, BaseWindow, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, safeStorage, screen, session, shell, Tray, webContents } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { accountCloudUrl, accountStayCloudUrl, acquireDeskWriter, createDefaultHost, loadBuiltinPlugins, Logger, loginShellPath, packagedPath, recordCrash, serve, openClientDoor, sessionLabel, PROTOCOL_VERSION } from '@harnessdesk/server'
import electronUpdater from 'electron-updater'

import { createInlineBrowserEngine } from './browser-engine.mjs'
import { allowBrowserShortcuts } from './browser-input.mjs'
import { downloadOutcome, holdDownload, remember, uniqueName } from './downloads.mjs'
import { respondToCrash } from './crash-policy.mjs'
import { attachQuitSignals } from './quit-signals.mjs'
import { attachQuitConfirmation, confirmStalledQuit } from './quit-confirm.mjs'
import { createFinisher, createQuitController, finishingMenuTemplate, finishingSummary, keepsAgentsRunning, quitPlan, windowsToClose } from './keep-running.mjs'
import { attachAppUpdates, attachAppUpdateBridge } from './app-updates.mjs'
import { createUpdateLine } from './update-lines.mjs'
import { repairMissingInterface } from './installation-repair.mjs'
import { attachAppProtocol, loadMainWindow } from './main-window.mjs'
import { createPromptLinkInbox } from './prompt-link.mjs'
import { MENU_LABEL, createCommandLineTool, newTerminalPath, targetOf } from './cli-install.mjs'
import { decide, relevant } from './notifications.mjs'
import { createAskFront } from './assistant-ask.mjs'
import { createIntakeNotifier } from './intake-notifications.mjs'
import { createDockIconSetter, defaultIconPath } from './dock-icon.mjs'
import { menuBarItemDecision, readMenuBarPreference, writeMenuBarPreference } from './menu-bar-policy.mjs'
import { trayMenuTemplate } from './tray-menu.mjs'
import { systemDeskName } from './desk-name.mjs'
import { openKeystore } from './keystore.mjs'
import { leadEnabled } from './lead-feature.mjs'
import { syntheticScreen } from './synthetic-screen.mjs'
import { leadRuntimes } from './lead-runtime.mjs'
import { createComputerControl } from './computer-control.mjs'
import { MessageChannelMain, net, protocol, utilityProcess } from 'electron'
import { createAppPages } from './app-pages.mjs'
import { appSchemePrivileges, kitFontIn } from './app-sandbox.mjs'

import { readWindowState, writeWindowState } from './window-state.mjs'
import { aboutWindowChrome, mainWindowChrome } from './window-chrome.mjs'
import { isAppNavigation } from './navigation.mjs'
import { rendererLogEntry } from './renderer-log.mjs'
import { helpLinks } from './help-links.mjs'
import { createBrowserOpener } from './open-in-browser.mjs'
import { createMachines } from './machines.mjs'
import { createRemoteWindow } from './machines-window.mjs'

/**
 * The macOS shell.
 *
 * The host runs in this process rather than as a child: it is the only thing
 * that needs Node, keeping it here means one process tree to supervise, and the
 * renderer stays a sandboxed page that can only reach the host through an
 * authenticated loopback socket.
 */

// The PATH this app was started with, before anything adds to it: "Install
// command-line tool…" asks the person's shell from it off the Mac. A restart of the app
// inherits this process's environment, so the first answer is carried along.
if (process.env['PATH']) process.env['HARNESSDESK_LAUNCH_PATH'] ??= process.env['PATH']

const here = dirname(fileURLToPath(import.meta.url))
const defaultStateDir = join(homedir(), '.harnessdesk')
const stateDir = process.env['HARNESSDESK_HOME'] ?? defaultStateDir
const windowStateFile = join(stateDir, 'window.json')
const menuBarPreferenceFile = join(stateDir, 'menu-bar.json')
let menuBarVisible = menuBarItemDecision({ stateDir, defaultDir: defaultStateDir, env: process.env,
  preference: readMenuBarPreference(menuBarPreferenceFile) }).show

/**
 * An uncaught exception in this process is Electron's cue to put up a modal
 * error box and wait for a click — which freezes the whole desk, tools and
 * agents included, behind a dialog nobody asked for. Seen live: a helper's
 * stdin answered EPIPE after the helper had gone, and the window sat behind
 * "A JavaScript error occurred in the main process" until it was killed.
 *
 * The rule is in `crash-policy.mjs`: a pipe that went away is another
 * process's exit and the shell carries on; anything else is recorded and
 * the shell relaunches itself — the layout and the conversations are on
 * disk and come back — unless it just did, in which case it exits rather
 * than loop. Never a dialog, and never carrying on after an unknown failure.
 */
const relaunchMarker = join(stateDir, 'logs', 'last-relaunch')
const crashHooks = {
  record: (kind, error) => recordCrash(kind, error),
  log: (kind, error, decision) =>
    logger?.error(`${kind} in the shell`, {
      error: String(error instanceof Error ? error.stack : error),
      decision,
    }),
  readMarker: () => readFileSync(relaunchMarker, 'utf8'),
  writeMarker: (at) => {
    mkdirSync(dirname(relaunchMarker), { recursive: true })
    writeFileSync(relaunchMarker, String(at))
  },
  relaunch: () => app.relaunch(),
  exit: (code) => app.exit(code),
}
process.on('uncaughtException', (error) => respondToCrash('uncaughtException', error, crashHooks))
// A rejected promise nobody awaited goes the same way. Node's own default is
// to make it fatal; installing this listener suppresses that, so it has to
// answer for it rather than log and carry on.
process.on('unhandledRejection', (reason) => respondToCrash('unhandledRejection', reason, crashHooks))

/** UI assets: packaged under Resources, or the workspace build during development. */
const uiRoot = app.isPackaged
  ? join(process.resourcesPath, 'ui')
  : resolve(here, '../../ui/dist')

/** Rendered from assets/brand/svgs by `pnpm run icons`; packaged alongside the shell. */
const assetsDir = join(here, 'assets')
// A face goes on the Dock at the size the Dock draws: 128pt, doubled on a
// Retina screen, so 384 — the avatars' master — rather than the 128 the
// renderer bundles for a 44px tile. The mark's colourways come from the brand
// folder, the whales from theirs (`packages/ui/src/lib/avatars.ts`).
const avatarRoots = app.isPackaged
  ? { marks: join(process.resourcesPath, 'faces', '384'), portraits: join(process.resourcesPath, 'avatars', '384') }
  : { marks: resolve(here, '../../../assets/brand/faces/384'), portraits: resolve(here, '../../../assets/avatars/384') }
const setDockIcon = createDockIconSetter({
  platform: process.platform,
  app,
  nativeImage,
  avatarRoots,
  defaultIcon: defaultIconPath(assetsDir),
})
const sessionUrl = () => (running ? `${running.url}/?token=${running.token}` : null)

let mainWindow = null
const openExternalLink = url => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => {})
}
const machines = createMachines({
  directory: stateDir, sshOptions: { version: app.getVersion(), protocolVersion: PROTOCOL_VERSION, binary: '/usr/bin/ssh' },
  windowFor: options => createRemoteWindow({ ...options, BrowserWindow, openExternal: openExternalLink }),
  changed: rows => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('harnessdesk:machines-changed', rows)
  },
})
ipcMain.handle('harnessdesk:machines', async (event, operation, ...args) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
    return { error: 'Machines are managed in the main window.' }
  }
  try { return { value: await machines.invoke(operation, ...args) } }
  catch (error) { return { error: error instanceof Error ? error.message : 'The machine action failed.' } }
})
let aboutWindow = null
let tray = null
let running = null
let clientDoor = null
let host = null
let deskWriter = null
const computerIndicator = createComputerControl({ BrowserWindow, globalShortcut, screen,
  stop: conversationId => { void host?.stopComputerUse(conversationId) },
})
let logger = null
let extensions = null
// A plugin's own screen (`app-pages.mjs`). Its scheme is registered before the
// app is ready, as Chromium requires; its pages attach as web views below.
protocol.registerSchemesAsPrivileged([appSchemePrivileges()])
const appPages = createAppPages({
  app, session, ipcMain, MessageChannelMain, utilityProcess,
  kitDirectory: join(assetsDir, 'app-kit'),
  fonts: kitFontIn(join(uiRoot, 'assets')),
  preload: join(here, 'app-preload.cjs'),
  extensions: () => extensions,
  logger: { warn: (message, data) => logger?.warn(message, data) },
})
/** The app menu's update item — `app-updates.mjs` decides what it says. */
let updateMenuItem = null
let repairMode = false
let repairStopping = false
let repairActive = false
let repairResume = false
let repairCheckStatus = null
let appUpdates = null
const updateLine = createUpdateLine({ directory: stateDir, version: app.getVersion(), log: (message, data) => logger?.warn(message, data) })
const appUpdateBridge = attachAppUpdateBridge({ ipcMain, currentWindow: () => mainWindow, currentMenu: () => updateMenuItem,
  facts: () => ({ version: app.getVersion(), line: updateLine.get(), checkedAt: appUpdates?.checkedAt() ?? null, couldNotCheck: appUpdates?.couldNotCheck() ?? false, ready: appUpdates?.ready() ?? null }),
  setLine: async line => { await updateLine.set(line); appUpdates?.follow() } })

/** A prompt link waits here until the app window's renderer takes it, once. */
const promptLinks = createPromptLinkInbox({ currentWindow: () => mainWindow })
const primaryInstance = attachAppProtocol({ app, currentWindow: () => mainWindow, argv: process.argv, promptLinks })
// Draft text only: the renderer puts it in a new chat's composer, unsent.
ipcMain.handle('harnessdesk:prompt-link-take', event => promptLinks.take(event.sender))

/** The native folder dialog. Asked for nothing, it is the one that opens a project; the options re-word it for another choice. */
const pickDirectory = async ({ start, title = 'Choose a project folder', buttonLabel = 'Open' } = {}) => {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
    ...(start ? { defaultPath: start } : {}),
    title,
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel,
  })
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/** Finder, with the folder selected — what "Reveal in Finder" means on a Mac. */
const revealPath = async (path) => {
  shell.showItemInFolder(path)
}

/** The Trash, where a removed Agent can be dragged back out — what "Move to Trash" means on a Mac. */
const trashPath = async (path) => {
  await shell.trashItem(path)
}

const createWindow = async (url) => {
  const displays = screen.getAllDisplays()
  const state = await readWindowState(windowStateFile, displays)

  const window = new BrowserWindow({
    ...state.bounds,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: 'HarnessDesk',
    // Inset traffic lights and vibrancy on macOS; the system frame on Windows (`window-chrome.mjs`).
    ...mainWindowChrome(process.platform),
    // The click that brings the window forward is also a click on whatever it
    // landed on. Without this, the first click on an inactive window only
    // focuses it and the button, row or composer under the pointer does
    // nothing — every other Mac app, and Codex, act on that click.
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The browser pane is a <webview>: the one place the app shows a page
      // it did not write. Guests get no preload and no Node (enforced again
      // in will-attach-webview below) and their own session partition.
      webviewTag: true,
      spellcheck: true,
    },
  })

  window.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    if (appPages.attach(event, webPreferences, params)) return
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    if (
      !/^(https?|file|about):/i.test(params.src ?? '') ||
      browserEngine.profileForPartition(params.partition) === undefined
    ) {
      event.preventDefault()
    }
  })

  // Where a page's `target=_blank` goes. A guest is never allowed to open a
  // window of its own; the link either becomes a tab in the pane — which is
  // what a browser does, and the reason the pane has tabs — or leaves for the
  // OS browser. The renderer keeps `linksInPane` and tells us on every change.
  window.webContents.on('did-attach-webview', (_event, guest) => {
    if (appPages.adopt(guest)) return
    const profile = browserEngine.profileOfSession(guest.session)
    if (profile === undefined) {
      guest.close()
      return
    }
    // The focused page can handle a keystroke before it reaches the native
    // menu. Take zoom in the guest first, and let the renderer step its tab.
    guest.on('before-input-event', (event, input) => {
      if (!allowBrowserShortcuts(guest)) return
      // Command on macOS, where Control chords stay the page's; Control elsewhere.
      const [main, other] = process.platform === 'darwin' ? [input.meta, input.control] : [input.control, input.meta]
      if (input.type !== 'keyDown' || !main || other || input.alt || input.isComposing) return
      const action = input.key === '=' || input.key === '+' ? 'in'
        : input.key === '-' ? 'out'
        : input.key === '0' ? 'reset'
        : null
      if (!action) return
      event.preventDefault()
      window.webContents.send('harnessdesk:shortcut', `browser-zoom-${action}:${guest.id}`)
    })
    guest.setWindowOpenHandler(({ url: target }) => {
      if (!/^(https?|file):/i.test(target)) return { action: 'deny' }
      if (browserLinksInPane) {
        window.webContents.send('harnessdesk:browser-open-tab', { url: target, profile })
      }
      else if (/^https?:/i.test(target)) void shell.openExternal(target)
      return { action: 'deny' }
    })
    watchDownloads(guest.session, profile)
  })

  // Nothing in this app should navigate away from the host, and nothing should
  // open a window of its own. Links go to the user's browser instead.
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    openExternalLink(target)
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, target) => {
    // Origin, not prefix: `http://127.0.0.1:<port>@evil.com/` carries the app's
    // own prefix and goes to evil.com. See navigation.test.mjs.
    if (!isAppNavigation(url, target)) {
      event.preventDefault()
      openExternalLink(target)
    }
  })

  // Renderer trouble lands in the diagnostics log instead of vanishing with
  // the window's console, which nobody can open in a packaged app.
  window.webContents.on('render-process-gone', (_event, details) => {
    logger?.error('renderer gone', { reason: details.reason, exitCode: details.exitCode })
  })
  window.webContents.on('console-message', (event) => {
    const entry = rendererLogEntry(event)
    if (entry) logger?.warn(...entry)
  })

  window.once('ready-to-show', () => {
    window.show()
    if (state.maximized) window.maximize()
  })

  const persist = () => {
    if (!window || window.isDestroyed() || window.isMinimized()) return
    void writeWindowState(windowStateFile, {
      bounds: window.getNormalBounds(),
      maximized: window.isMaximized(),
    })
  }

  window.on('resize', debounce(persist, 400))
  window.on('move', debounce(persist, 400))
  window.on('close', persist)
  return loadMainWindow({ window, url, currentWindow: () => mainWindow, setCurrentWindow: value => { mainWindow = value } })
}

const debounce = (fn, ms) => {
  let timer = null
  return (...args) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}

/** Bring the window forward, or make one if the last was closed. */
const showMainWindow = async () => {
  if (quitController.reopen()) leaveBackground()
  // A status-item click never activates the app, and on macOS a window cannot
  // take focus while another app is active; this is the one place stealing it
  // is right, because the user just clicked us, or just asked an assistant
  // for something that needs their answer here.
  app.focus({ steal: true })
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    return
  }
  const url = sessionUrl()
  if (url) await createWindow(url)
}

/**
 * Our own About window. The standard macOS panel only ever shows the bundle
 * icon, and its `iconPath` option is honoured on Linux and Windows alone, so
 * the mark is drawn here instead — on the same tile the Dock icon bakes in.
 */
const showAbout = async () => {
  app.focus({ steal: true })
  if (aboutWindow && !aboutWindow.isDestroyed()) {
    aboutWindow.show()
    aboutWindow.focus()
    return
  }
  const preferences = await host?.call('app/state/get', {}).catch(() => ({})) ?? {}
  // Another request can finish while preferences are in flight. Recheck at
  // the creation boundary so both menu entries still address one window.
  if (aboutWindow && !aboutWindow.isDestroyed()) {
    aboutWindow.show()
    aboutWindow.focus()
    return
  }
  const palette = ['editorial', 'shadcn'].includes(preferences['palette']) ? preferences['palette'] : ''
  const accent = ['violet', 'green', 'rose', 'orange', 'mono'].includes(preferences['accent']) ? preferences['accent'] : ''
  const corners = ['square', 'round'].includes(preferences['corners']) ? preferences['corners'] : ''
  const interfaceName = preferences['look'] === 'studio' ? 'studio' : ''
  aboutWindow = new BrowserWindow({
    width: 300,
    height: 360,
    title: 'About HarnessDesk',
    show: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    ...aboutWindowChrome(process.platform),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  aboutWindow.setMenuBarVisibility(false)
  aboutWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  aboutWindow.once('ready-to-show', () => aboutWindow?.show())
  aboutWindow.on('closed', () => {
    aboutWindow = null
  })
  void aboutWindow.loadFile(join(assetsDir, 'about.html'), {
    query: {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      palette,
      accent,
      corners,
      interface: interfaceName,
    },
  })
}

/**
 * The menu-bar status item. The app keeps running with no windows, so this is
 * the way back in: either click drops the menu, whose first item raises the
 * window. The image is a template (black + alpha, `…Template.png`), which macOS
 * recolours itself for light and dark menu bars.
 */
/**
 * What the renderer last said every plan has left. The status item is drawn
 * from this and nothing else — the shell never asks the host itself, because
 * two sources for one number is two numbers.
 */
let traySummary = { title: '', tooltip: '', agents: [] }

/**
 * The images the menu draws beside its rows.
 *
 * A macOS menu item's image is a raster — `nativeImage` has no SVG decoder —
 * so the glyphs are rendered ahead of time by `pnpm run icons`, from the same
 * two collections the interface draws from: Lucide for the actions, lobe-icons
 * for the makers. Each is a template image, which is what lets macOS recolour
 * it for a light or a dark menu and invert it under the highlight.
 *
 * Read once and kept: the menu is rebuilt on every usage update, and going
 * back to disk each time for the same dozen glyphs is work nobody asked for.
 */
const glyphs = new Map()

const glyph = (file) => {
  if (glyphs.has(file)) return glyphs.get(file)
  const image = nativeImage.createFromPath(join(assetsDir, file))
  // A missing file must cost a row its picture and nothing else: a menu with
  // no way back into the app is a far worse failure than a menu with a gap.
  const drawn = image.isEmpty() ? null : image
  drawn?.setTemplateImage(true)
  glyphs.set(file, drawn)
  return drawn
}

/** The mark for an agent's row: its maker's, or the generic agent glyph. */
const markFor = (brand) => (brand ? glyph(`brands/${brand}.png`) : null) ?? glyph('brands/agent.png')

// Native menus share one icon column across every row. A composite meter
// would widen that column even for sign-in rows whose bar is transparent.
// Keep each mark at the standard glyph size; readings remain in the label.
const buildTrayMenu = () =>
  Menu.buildFromTemplate(trayMenuTemplate(traySummary, {
    iconFor: glyph,
    agentIcon: (agent) => markFor(agent.brand),
    actions: {
      show: () => void showMainWindow(),
      newSession: () => void showMainWindow().then(() => sendShortcut('new-session')),
      openFolder: () => void showMainWindow().then(() => sendShortcut('open-folder')),
      openUsage: (id) => void showMainWindow().then(() => sendShortcut(id ? `open-usage:${id}` : 'open-usage')),
      signIn: (id) => void showMainWindow().then(() => sendShortcut(id ? `sign-in:${id}` : 'sign-in')),
      settings: () => void showMainWindow().then(() => sendShortcut('settings')),
      quit: () => void quitController.quitFromUser(),
    },
  }))

const setMenuBarVisible = (visible) => {
  menuBarVisible = visible
  try { writeMenuBarPreference(menuBarPreferenceFile, visible) }
  catch (error) { logger?.warn('could not save menu bar visibility', { error: String(error) }) }
  if (visible) createTray()
  else { tray?.destroy(); tray = null }
  buildMenu()
}

const createTray = ({ force = false } = {}) => {
  if (process.platform !== 'darwin' || tray) return
  if (!menuBarVisible && !force) {
    logger?.debug('menu bar item hidden')
    return
  }
  const image = nativeImage.createFromPath(join(assetsDir, 'trayTemplate.png'))
  if (image.isEmpty()) return
  image.setTemplateImage(true)
  tray = new Tray(image)
  if (trayIsSaving()) return showSavingInTray()
  tray.setToolTip(traySummary.tooltip || 'HarnessDesk')
  tray.setTitle(traySummary.title)
  // A menu set this way is what macOS opens on either button, and it keeps the
  // status item highlighted while it is open — `popUpContextMenu` does neither.
  tray.setContextMenu(buildTrayMenu())
}

const trayIsSaving = () => ['closing', 'abandoning', 'exiting'].includes(quitController.state)

const showSavingInTray = () => {
  const status = 'Saving…'
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: status, enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => void quitController.quitFromUser() },
  ]))
  tray.setTitle('')
  tray.setToolTip(status)
}

/**
 * A message box answered with the index of the button pressed: how a menu
 * item says what it did. It is sheeted over the window when there is one and
 * stands alone when there is not, because the app outlives its window on a Mac.
 */
const showMessage = async (request) => {
  const shown = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
  // On macOS a parentless message box blocks and cannot be aborted. A tray
  // quit may have no desk window, so use a transparent native sheet parent.
  const owner = request.signal && !request.inPlace && process.platform === 'darwin' && (!shown?.isVisible() || shown.isMinimized())
    ? new BaseWindow({
      width: 1, height: 1, center: true, show: false, frame: false,
      transparent: true, backgroundColor: '#00000000', hasShadow: false, skipTaskbar: true,
    })
    : null
  try {
    if (owner) {
      app.focus({ steal: true })
      owner.show()
    }
    const parent = owner ?? shown
    const options = { type: 'info', ...request }
    const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
    return result.response
  } finally {
    if (owner && !owner.isDestroyed()) owner.destroy()
  }
}

/**
 * The command line this app carries. It is found the way any dependency is,
 * so a checkout and the packaged app reach it by the same line, and then named
 * where it landed: a program cannot be run from inside the archive, so the
 * path is the unpacked twin beside it (see `packagedPath`).
 */
const bundledCommandLine = () => {
  const manifest = createRequire(import.meta.url).resolve('@harnessdesk/cli/package.json')
  const entry = packagedPath(join(dirname(manifest), 'dist', 'src', 'bin.js'))
  return targetOf({ execPath: process.execPath, entry, packaged: app.isPackaged })
}

/** "Install command-line tool…": every decision is in `cli-install.mjs`. */
const commandLineTool = createCommandLineTool({
  target: bundledCommandLine,
  loginPath: () => newTerminalPath({ platform: process.platform, env: process.env, ask: loginShellPath }),
  showDialog: showMessage,
  copyText: (text) => clipboard.writeText(text),
  log: (message, data) => logger?.info(message, data),
})

const buildMenu = () => {
  const template = [
    {
      label: 'HarnessDesk',
      submenu: [
        { label: 'About HarnessDesk', click: () => void showAbout() },
        // Absent entirely when update checks are off — a disabled item would
        // read as broken rather than as a choice.
        ...(updateMenuItem
          ? [
              {
                label: updateMenuItem.label,
                enabled: updateMenuItem.enabled,
                click: updateMenuItem.click,
              },
            ]
          : []),
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'Cmd+,',
          click: () => sendShortcut('settings'),
        },
        // Absent where the launcher cannot work, rather than disabled: a
        // greyed item would read as broken, not as a choice.
        ...(commandLineTool.available
          ? [{ label: MENU_LABEL, click: () => void commandLineTool.run() }]
          : []),
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          label: 'Quit HarnessDesk',
          // No key on Windows, which gives Quit none: Ctrl+Q there would quit at once when nothing runs.
          ...(process.platform === 'win32' ? {} : { accelerator: 'CmdOrCtrl+Q' }),
          click: () => void quitController.quitFromUser(),
        },
      ],
    },
    {
      label: 'File',
      submenu: [
        {
          label: 'New Session',
          accelerator: 'Cmd+N',
          click: () => sendShortcut('new-session'),
        },
        {
          label: 'Open Folder…',
          accelerator: 'Cmd+O',
          click: () => sendShortcut('open-folder'),
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...(process.platform === 'darwin' ? [{
          label: 'Show Menu Bar Icon',
          type: 'checkbox',
          checked: menuBarVisible,
          click: (item) => setMenuBarVisible(item.checked),
        }, { type: 'separator' }] : []),
        {
          label: 'Toggle Sidebar',
          accelerator: 'Cmd+B',
          click: () => sendShortcut('toggle-sidebar'),
        },
        {
          label: 'Switch Conversation and Editor Mode',
          accelerator: 'Cmd+G',
          click: () => sendShortcut('toggle-editor-mode'),
        },
        {
          label: 'Show Changes',
          accelerator: 'Shift+Cmd+D',
          click: () => sendShortcut('show-changes'),
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        /* Zoom is Settings › Appearance › Text size, so it is remembered and
           the setting and the keys agree. Electron's zoomIn role answers only
           to ⌘+ (Shift held), so ⌘= did nothing; both are bound here. */
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => zoomShortcut('zoom-reset') },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => zoomShortcut('zoom-in') },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true, click: () => zoomShortcut('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => zoomShortcut('zoom-out') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        {
          label: 'Documentation',
          click: () => void shell.openExternal(helpLinks({ version: app.getVersion(), packaged: app.isPackaged }).documentation),
        },
        { label: 'Keyboard Shortcuts', click: () => void showMainWindow().then(() => sendShortcut('shortcuts')) },
        {
          label: "What's New",
          click: () => void shell.openExternal(helpLinks({ version: app.getVersion(), packaged: app.isPackaged }).whatsNew),
        },
        {
          label: 'Report an Issue…',
          click: () => void shell.openExternal(helpLinks({ version: app.getVersion(), packaged: app.isPackaged }).reportIssue),
        },
        { type: 'separator' },
        {
          label: 'Open Diagnostics Folder',
          click: () => void shell.openPath(join(stateDir, 'logs')),
        },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * Menu items drive the renderer's own handlers rather than duplicating their
 * behaviour, so there is exactly one implementation of each action.
 */
const sendShortcut = (name) => {
  mainWindow?.webContents.send('harnessdesk:shortcut', name)
}

/**
 * A zoom key. A page in the browser pane that has focus zooms itself, by the
 * step Electron's own zoom roles take; anywhere else, a plugin's own screen
 * included, it is the app's Text size, which the renderer remembers.
 */
const zoomShortcut = (name) => {
  const focused = webContents.getFocusedWebContents()
  sendShortcut(focused?.getType() === 'webview' && !appPages.owns(focused) ? `browser-${name}:${focused.id}` : name)
}

/**
 * Browser tools drive the pane inside this window, not a separate Chrome.
 * Kept in a binding as well as handed to the host, because the pane's own
 * *Save screenshot* photographs a tab through the very debugger session the
 * tools use — one attachment, not two.
 */
const browserEngine = createInlineBrowserEngine({
  allowedProfile: (profile) => host?.browserProfileAllowed(profile) === true,
  resolveProfile: (partition) => host?.browserProfileForPartition(partition),
  storedPartitions: async () => {
    try {
      return (await readdir(join(app.getPath('sessionData'), 'Partitions'), { withFileTypes: true }))
        .filter(entry => entry.isDirectory()).map(entry => entry.name)
    } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
  },
  window: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null),
  show: async () => {
    await showMainWindow()
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  },
})

/** The renderer's `linksInPane` preference, mirrored here because the guest's
 *  window-open handler runs in this process. */
let browserLinksInPane = true

/**
 * A page's downloads, for the pane's guests.
 *
 * A guest session nobody listens to drops a download on the floor — no
 * dialog, no file, no word, measured on 2026-09-06 with a plain
 * `Content-Disposition: attachment` link. The pane is a browser, so the
 * file goes where a browser puts it: the Downloads folder, under the name
 * the server gave, a second copy numbered rather than the first replaced,
 * and the renderer told when it lands so a notice can say so. One listener
 * per session — the kept partition and the throwaway one are two sessions,
 * and every attached guest passes through here.
 * @type {WeakSet<import('electron').Session>}
 */
const watchedSessions = new WeakSet()
/**
 * Every file the pane has downloaded — the only paths the renderer may ask
 * to reveal. Bounded: a desk that runs for weeks should not remember every
 * file it ever saved, and "Show in Finder" is for the download just made.
 */
const downloadedPaths = new Set()
const REMEMBERED_DOWNLOADS = 200
/** Destinations handed out but not yet written — two `report.csv` at once must not share one. */
const inFlightDownloads = new Set()
const watchDownloads = (guestSession, profile) => {
  if (watchedSessions.has(guestSession)) return
  watchedSessions.add(guestSession)
  guestSession.on('will-download', (_event, item) => {
    const dir = app.getPath('downloads')
    const name = uniqueName(dir, item.getFilename(), (candidate) => existsSync(candidate) || inFlightDownloads.has(candidate))
    const path = join(dir, name)
    inFlightDownloads.add(path)
    item.setSavePath(path)
    // A download while the conversation's agent is working waits, paused,
    // for the person's word on where the file comes from; any other is the
    // person's own and is never asked about. The path is set first, here,
    // because only this callback may set it.
    void holdDownload(item, (url, signal) => host?.browserDownloadAllowed(profile, url, signal) ?? null)
    item.once('done', (_done, state) => {
      inFlightDownloads.delete(path)
      const outcome = downloadOutcome({ name, path, state, bytes: item.getReceivedBytes() })
      if (outcome.ok) remember(downloadedPaths, path, REMEMBERED_DOWNLOADS)
      logger?.info('browser pane download', outcome)
      // The window of the moment, not the one the listener was made in: on
      // macOS the app outlives its window, and the session outlives both.
      const target = mainWindow
      if (target && !target.isDestroyed()) {
        target.webContents.send('harnessdesk:browser-download', { ...outcome, profile })
      }
    })
  })
}

/** Set up the same updater in ordinary and missing-interface startup, once. */
const startAppUpdates = () => {
  if (appUpdates) return appUpdates
  // The app keeping itself current: a check soon after launch and every few
  // hours, speaking through one menu item unless the person asked. All the
  // rules live in `app-updates.mjs`; this block only lends it the menu, the
  // dialog box and the log. electron-updater's own logger is ours too, so
  // its complaints land in the same NDJSON file the diagnostics bundle ships.
  electronUpdater.autoUpdater.logger = {
    info: (message) => logger?.debug('app updater', { message: String(message) }),
    warn: (message) => logger?.warn('app updater', { message: String(message) }),
    error: (message) => logger?.warn('app updater', { message: String(message) }),
    debug: (message) => logger?.debug('app updater', { message: String(message) }),
  }
  void updateLine.keep()
  appUpdates = attachAppUpdates({
    updater: electronUpdater.autoUpdater,
    env: process.env,
    packaged: app.isPackaged,
    platform: process.platform,
    version: app.getVersion(),
    line: updateLine.get,
    native: process.platform === 'darwin' ? nativeUpdater : null,
    quitting: () => ['deciding', 'closing', 'abandoning', 'exiting'].includes(quitController.state),
    confirmRestart: () => quitConfirmation.askToRestart(),
    // Chromium's network, as the updater uses: it follows the system's proxy, which Node's does not.
    fetch: (url, options) => net.fetch(url, { ...options, signal: AbortSignal.timeout(20_000) }),
    onMenu: (item) => {
      updateMenuItem = item
      if (!repairMode) { buildMenu(); appUpdateBridge.publish() }
    },
    showDialog: showMessage,
    onCheckResult: status => { if (repairMode) repairCheckStatus = status },
    onInstallFailed: () => { if (repairMode && !repairStopping) { repairResume = true; if (!repairActive) resumeInstallationRepair() } },
    log: (message, data) => logger?.info(message, data),
  })

  return appUpdates
}

/** The repair dialog owns its lifetime; install failure returns here only after the error is answered. */
const openInstallationRepair = async () => {
  if (repairStopping || repairActive) return
  repairMode = true
  repairActive = true
  repairResume = false
  let completed = false
  try {
    const updates = startAppUpdates()
    await repairMissingInterface({ updates, version: app.getVersion(), showDialog: showMessage, openExternal: url => shell.openExternal(url),
      quit: () => { repairStopping = true; app.quit() }, stopped: () => repairStopping,
      status: () => repairCheckStatus, onCheck: () => { repairCheckStatus = null } })
    completed = true
  } finally {
    repairActive = false
    if (completed && repairResume && !repairStopping) resumeInstallationRepair()
  }
}

// Resumes outlive the original startup promise, so own their failures here.
const resumeInstallationRepair = () => {
  void openInstallationRepair().catch(error => {
    if (repairStopping) return
    repairStopping = true
    try { logger?.error('Installation repair dialog failed', { error: String(error?.stack ?? error) }) } catch { /* Still quit if logging fails. */ }
    app.quit()
  })
}

const start = async () => {
  if (app.isPackaged && !existsSync(uiRoot)) {
    await openInstallationRepair()
    return
  }
  // Asked before the host, which reads stored credentials as it starts. On Linux this waits a few seconds at most
  // for a keyring that cannot answer, where the synchronous question would wait 20 to 28; see keystore.mjs.
  const keystore = await openKeystore({ safeStorage, platform: process.platform })
  if (repairStopping) return
  const writer = await acquireDeskWriter(stateDir)
  if (repairStopping) { await writer.release(); return }
  deskWriter = writer
  const bootstrap = createDefaultHost({
    leadEnabled: leadEnabled(process.env),
    mobileEnabled: process.env['HARNESSDESK_PHONE_LINK'] === '1',
    phoneLink: {
      port: Number(process.env['HARNESSDESK_PHONE_PORT'] ?? 0),
      includeLoopback: process.env['HARNESSDESK_PHONE_LOOPBACK'] === '1',
      ...(!app.isPackaged && process.env['HARNESSDESK_SIMULATOR_ONLY'] === '1' ? { host: '127.0.0.1', includeLoopback: true } : {}),
    },
    // This app's runtime first, then the bundled or fetched Node; the Lead probes each candidate.
    leadRuntimes: leadRuntimes({ execPath: process.execPath, versions: process.versions, resourcesPath: process.resourcesPath, packaged: app.isPackaged, arch: process.arch }),
    stateDir,
    deskWriter: writer,
    version: app.getVersion(),
    // A build run from source lets plugins use proposed APIs; a released one asks the person (Customize › Plugins).
    packaged: app.isPackaged,
    browserEngine,
    ...(app.isPackaged ? { iosHelperPath: join(process.resourcesPath, 'native/ios/hd-ios-control') } : {}),
    ...(app.isPackaged ? { macHelperPath: join(process.resourcesPath, 'native/mac/hd-mac-control') } : {}),
    // The phone screen's drawn test desk, for a build run out of a checkout; the packaged app never takes it.
    syntheticScreen: syntheticScreen({ packaged: app.isPackaged, env: process.env }),
    // Control is granted once every display shows the indicator.
    onComputerControl: control => computerIndicator.show(control),
    // The indicator takes no clicks: a phone using an app may click what is under it, and under nothing else of ours.
    computerIndicatorWindows: () => computerIndicator.windowNumbers(),
    // The host pins the service origin and sign-in path before calling this.
    // Cloud sign-in always leaves the embedded pane for the system browser,
    // and fails when no browser opened, so the card can offer its link instead.
    accountOpenExternal: createBrowserOpener({ platform: process.platform, openExternal: url => shell.openExternal(url) }),
    // A build run out of a checkout signs in to staging, and keeps a production sign-in it already has; a released app,
    // to production. HARNESSDESK_CLOUD_URL wins.
    accountCloudUrl: accountCloudUrl({ source: !app.isPackaged, env: process.env }),
    accountStayCloudUrl: accountStayCloudUrl({ source: !app.isPackaged, env: process.env }),
    deskName: systemDeskName(),
    // At-rest protection for stored credentials comes from the OS: the
    // macOS Keychain, or the keystore Windows or Linux provides. Only the
    // Electron main process may touch a keystore API; CI enforces that.
    credentialCipher: keystore.cipher,
    logLevel: process.env['HARNESSDESK_LOG_LEVEL'] ?? 'info',
    // Packaged apps have no terminal to write to, and the NDJSON file is what
    // the diagnostics bundle ships anyway.
    console: !app.isPackaged,
    pickDirectory,
    revealPath,
    trashPath,
  })
  host = bootstrap.host
  logger = bootstrap.logger
  extensions = bootstrap.extensions
  // Settings says it where Sign in is refused; this puts it in the diagnostics bundle.
  if (keystore.problem) {
    logger.warn('The keyring cannot be used: stored credentials have file permissions only, and Sign in is refused', {
      reason: keystore.problem, desktop: process.env['XDG_CURRENT_DESKTOP'] ?? null,
    })
  }
  void keystore.late?.then((open) => {
    if (open) logger?.info('The keyring was unlocked after start; HarnessDesk uses it from its next start')
  })

  // The built-in plugins are what give every agent its tools — browser,
  // simulators, tests, search. The standalone host loads them in bin.ts;
  // the shell has to do the same or the app ships with an empty toolbox.
  await loadBuiltinPlugins(bootstrap)
  if (repairStopping) return
  await host.start()
  if (repairStopping) return

  if (!existsSync(uiRoot)) {
    logger.error('UI assets are missing', { uiRoot })
    dialog.showErrorBox(
      'HarnessDesk is incomplete',
      `The interface files were not found at:\n${uiRoot}\n\nRun \`pnpm build\` and try again.`,
    )
    app.quit()
    return
  }

  running = await serve({ host, logger, uiRoot, port: 0 })
  clientDoor = await openClientDoor({ host, logger, home: stateDir, hostVersion: app.getVersion() })
  logger.info('desktop shell ready', { url: running.url })

  // macOS notifications for the moments worth leaving another app for: a
  // finished turn, a failed one, an approval, a question. `decide` owns the
  // rules (and is tested away from Electron); this block only looks up the
  // words and draws. Nothing while the window is focused — the pane already
  // shows everything — and each kind answers to Settings › Notifications.
  host.addBroadcaster((notification) => {
    // The broadcaster fires for every push, streaming deltas most of all.
    // The two cheap facts — the window has focus, or this is not one of the
    // kinds that can notify — filter nearly everything before the
    // preferences call below; `decide` still enforces both rules itself.
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return
    if (!relevant(notification)) return
    void (async () => {
      try {
        const preferences = await host.call('app/state/get', {})
        const plan = decide(notification, {
          focused: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
          prefs: preferences['systemNotifications'],
          agentName: (id) =>
            host
              .syncPayload()
              .params.runtimes.find((entry) => entry.id === id)?.presentation?.name ?? id,
          sessionTitle: (runtime, sessionId) => {
            const record = host.registry.get(runtime, sessionId)
            return record?.session ? sessionLabel(record.session.title, record.session.preview, '') || null : null
          },
        })
        if (!plan || !Notification.isSupported()) return
        const note = new Notification({ title: plan.title, body: plan.body })
        note.on('click', () => {
          void showMainWindow().then(() => {
            // The window opens on the conversation the notification is about,
            // not merely on the app.
            if (plan.sessionId && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('harnessdesk:open-session', {
                runtime: plan.runtime,
                sessionId: String(plan.sessionId),
              })
            } else if (plan.goal && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('harnessdesk:open-goal', { goal: String(plan.goal) })
            }
          })
        })
        note.show()
        logger?.debug('system notification shown', { kind: plan.kind, runtime: plan.runtime })
      } catch (error) {
        logger?.debug('system notification skipped', { error: String(error) })
      }
    })()
  })

  // Named waits on unattended work reach the person whether or not a window
  // is open: subscribed to the host itself, tried once per wait, and the host
  // told whether the OS showed it — never claimed when it did not.
  const notifyIntake = createIntakeNotifier({
    prefs: async () => (await host.call('app/state/get', {}))['systemNotifications'],
    supported: () => Notification.isSupported(),
    show: async ({ title, body, goal }) => {
      const note = new Notification({ title, body })
      note.on('click', () => {
        void showMainWindow().then(() => {
          if (goal && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('harnessdesk:open-goal', { goal: String(goal) })
        })
      })
      note.show()
    },
    report: (id, status) => host.intakeNotified(id, status),
  })
  host.addBroadcaster((notification) => {
    if (notification?.method !== 'trigger/attention') return
    void notifyIntake(notification).catch((error) => {
      logger?.debug('a trigger notification was not shown', { error: String(error) })
    })
  })
  // Waits that were raised before this subscription — at start, before the shell listened — are replayed by id.
  host.replayIntakeAttention()

  buildMenu()
  createTray()

  startAppUpdates()

  await createWindow(sessionUrl())
  // Subscribed once the first window is up: a question asked before that is on
  // the page this start opens, and a second window must not race it.
  host.addBroadcaster(createAskFront(() => void showMainWindow()))
  // Native UI-system verification opens the real auxiliary window without
  // scripting macOS's global menu bar (which would require controlling the
  // user's accessibility session). It is the same function the About menu
  // item calls and is isolated behind a test-only environment flag.
  if (process.env['HARNESSDESK_TEST_ABOUT'] === '1') void showAbout()
}

/**
 * *Save screenshot* from the browser pane's menu. The renderer names one of
 * its own tabs by `webContents` id; the engine refuses any id the pane never
 * reported, so this cannot be pointed at the app's own window. Returns the
 * path written, or null when the person cancelled the dialog.
 */
ipcMain.handle('harnessdesk:browser-save-screenshot', async (event, request) => {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error('Only the desk can capture its browser.')
  }
  const id = request?.id
  if (!Number.isInteger(id) || !browserEngine.knows(id)) throw new Error('That page is not open in the browser pane.')
  const png = await browserEngine.capture(id)
  const suggested = typeof request?.name === 'string' && request.name.trim() ? request.name.trim() : 'screenshot'
  const chosen = await dialog.showSaveDialog(mainWindow ?? undefined, {
    title: 'Save screenshot',
    defaultPath: join(app.getPath('downloads'), `${suggested.replace(/[/\\:]/g, '-').slice(0, 80)}.png`),
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  })
  if (chosen.canceled || !chosen.filePath) return null
  await writeFile(chosen.filePath, png)
  return chosen.filePath
})

ipcMain.on('harnessdesk:browser-links', (_event, inPane) => {
  browserLinksInPane = inPane !== false
})

/** "Show in Finder" on a download's notice — only for a file this shell saved. */
ipcMain.on('harnessdesk:browser-reveal-download', (_event, path) => {
  if (typeof path === 'string' && downloadedPaths.has(path)) shell.showItemInFolder(path)
})

/**
 * The isolated world the annotation overlay lives in. Any id above zero is
 * outside the page's own world; this one is fixed so repeated calls land in
 * the same world and find the overlay they installed last time.
 */
const ANNOTATE_WORLD = 1013

/**
 * The annotation overlay's calls, run in an isolated world of one of the
 * pane's own tabs. Isolated, so the page can neither see the overlay's state
 * nor answer in its place: what `list` returns comes from the overlay's
 * closure, not from anything the page planted on `window`. The gate is
 * structural — the id must name a `<webview>` guest embedded in this app's
 * window, which only the browser pane creates.
 */
ipcMain.handle('harnessdesk:browser-annotate', async (event, request) => {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error('Only the desk can annotate its browser.')
  }
  const id = request?.id
  const wc = Number.isInteger(id) ? webContents.fromId(id) : null
  // Any tab of the pane, not only the driven one: a person annotates their own tab too.
  if (!wc || !(browserEngine.knows(id) || browserEngine.ownsGuest(wc)) || wc.isDestroyed() || wc.getType() !== 'webview' || !mainWindow || wc.hostWebContents !== mainWindow.webContents) {
    throw new Error('That page is not open in the browser pane.')
  }
  const code = typeof request?.code === 'string' ? request.code : ''
  if (code.length === 0 || code.length > 200000) throw new Error('Not an annotation script.')
  return wc.executeJavaScriptInIsolatedWorld(ANNOTATE_WORLD, [{ code }])
})

/** Empties the pane's persistent partition — cookies, storage, caches. */
ipcMain.handle('harnessdesk:browser-clear-data', async (event, request) => {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error('Only the desk can clear a browser profile.')
  }
  if (request?.all === true) {
    await browserEngine.clearAllData()
    return
  }
  const partition = browserEngine.partition(request?.profile ?? null)
  await session.fromPartition(partition).clearStorageData()
})

ipcMain.on('harnessdesk:open-external', (event, url) => {
  if (event.sender === mainWindow?.webContents) openExternalLink(url)
})

ipcMain.on('harnessdesk:set-title', (_event, title) => {
  if (typeof title === 'string') mainWindow?.setTitle(title)
})

ipcMain.on('harnessdesk:set-dock-icon', (_event, avatar) => setDockIcon(avatar))

// The app's appearance choice, as the shell's native theme. The renderer can
// dress itself, but the browser pane's page is Chromium's, not ours: what a
// site reads from `prefers-color-scheme` comes from `themeSource` and nothing
// else. `system` leaves it to the OS, which is also what the renderer does.
ipcMain.on('harnessdesk:set-theme', (_event, theme) => {
  if (theme === 'light' || theme === 'dark' || theme === 'system') nativeTheme.themeSource = theme
})

// What the status item says, and what its menu lists. The title is the
// current agent's figure — the agent the next Send goes to — and the tooltip
// names whose it is.
ipcMain.on('harnessdesk:tray-summary', (_event, summary) => {
  if (trayIsSaving() || !summary || typeof summary !== 'object') return
  traySummary = {
    title: typeof summary.title === 'string' ? summary.title : '',
    tooltip: typeof summary.tooltip === 'string' ? summary.tooltip : '',
    agents: Array.isArray(summary.agents) ? summary.agents : [],
  }
  if (!tray || quitController.state === 'finishing') return
  tray.setTitle(traySummary.title)
  tray.setToolTip(traySummary.tooltip || 'HarnessDesk')
  tray.setContextMenu(buildTrayMenu())
})

if (primaryInstance) app.whenReady().then(start).catch(async (error) => {
  const title = 'HarnessDesk could not start'
  const detail = String(error?.stack ?? error)
  const newerSessions = error?.code === 'SESSION_INDEX_TOO_NEW'
  const unreadableState = error?.code === 'STATE_FILE_UNREADABLE'
  // Written down before the box: the box waits for a click, and a machine with no one at it would never say why.
  try {
    // The session index can refuse to open before the host hands back its logger.
    if (newerSessions) logger ??= new Logger('harnessdesk', { file: join(stateDir, 'logs', 'host.ndjson'), console: false })
    logger?.error(title, { error: detail })
    if (newerSessions) await logger.flush()
  } catch { /* The box still opens. */ }
  // A start cut off by a quit says nothing, but still gives the desk back.
  const stopping = repairStopping
  if (deskWriter) await disposeDesk()
  if (stopping) return
  process.stderr.write(`${title}: ${detail}\n`)
  dialog.showErrorBox(title, newerSessions
    ? 'A newer version of HarnessDesk saved these sessions. Nothing has to be deleted.\n\nOpen that version again or update this copy of HarnessDesk.'
    : unreadableState ? error.message : detail)
  app.quit()
})

app.on('activate', () => {
  if ((!mainWindow || mainWindow.isDestroyed()) && running) void showMainWindow()
})

// macOS convention: the app stays running with no windows. Quitting is explicit.
app.on('window-all-closed', () => {
  // The windows are gone, so there is nothing to ask in front of.
  if (process.platform !== 'darwin' && !repairStopping) { quitConfirmation.skip(); app.quit() }
})

// Quitting stops every agent turn in flight, so a quit over running work asks
// first. Registered ahead of the disposal below, which stands down while the
// question is open (its `asking()` is also what the signal listener reads)
// and runs when the answer is Quit.
const quitConfirmation = attachQuitConfirmation(app, {
  working: () => host?.workingConversations() ?? 0,
  starting: () => host?.startsInWindows() ?? 0,
  left: () => host?.workLeftRunning() ?? null,
  startsKept: () => host?.startsAreKept() === true,
  env: process.env,
  ask: showMessage,
  installing: () => appUpdates?.installing() === true,
  onStay: () => appUpdates?.stay(),
  // With "Keep agents running after HarnessDesk quits" on, this quit stops no
  // agent (`quitPlan` below decides the same way), only what a window is starting.
  finishesInBackground: async () => (await planQuit()) === 'finish',
})

/**
 * Quit. With "Keep agents running after HarnessDesk quits" on and work under
 * way, the windows close and the app waits in the menu bar until the host
 * has nothing left, then quits (`keep-running.mjs`). Otherwise, and for a
 * forced quit, the host is disposed as it always was.
 */
const disposeDesk = async (markStep = () => {}) => {
  repairStopping = true
  finisher?.cancel()
  finisher = null
  const closingDoor = clientDoor
  clientDoor = null
  const closing = running
  const closingHost = host
  const closingExtensions = extensions
  const closingWriter = deskWriter
  running = null
  host = null
  extensions = null
  deskWriter = null
  // Quit is a best-effort drain, never a crash/relaunch boundary. In
  // particular, refusing an unsafe transcript save must not skip extensions.
  const step = async (name, close) => {
    markStep(name)
    try {
      await close()
      return true
    } catch (error) {
      try { logger?.error(`Shutdown ${name} failed`, { error: String(error?.stack ?? error) }) }
      catch { /* A broken logger must not turn quitting into a crash either. */ }
      return false
    }
  }
  if (tray) await step('tray menu', showSavingInTray)
  await step('machines', () => machines.close())
  await step('client door', () => closingDoor?.close())
  await step('server', () => closing?.close())
  await step('host', () => closingHost?.dispose())
  await step('extensions', () => closingExtensions?.dispose())
  await step('log flush', () => logger?.flush())
  const removedTray = await step('tray', () => tray?.destroy())
  tray = null
  if (!removedTray) await step('tray failure log flush', async () => {
    // The tray stays up through the normal flush. Give an error from removing
    // it one last chance to reach the log without holding up exit indefinitely.
    let timer
    const deadline = new Promise(resolve => { timer = setTimeout(resolve, 1_000) })
    try { await Promise.race([logger?.flush(), deadline]) }
    finally { clearTimeout(timer) }
  })
  await step('desk writer', () => closingWriter?.release())
}

/** Counts the host's work every few seconds once the windows have gone. */
let finisher = null

const showFinishing = (working) => {
  const summary = finishingSummary(working)
  createTray({ force: true })
  if (!tray) return
  tray.setTitle(summary.title)
  tray.setToolTip(summary.tooltip)
  tray.setContextMenu(Menu.buildFromTemplate(finishingMenuTemplate(working, {
    open: () => void showMainWindow(),
    quitNow: () => { quitController.force(); void quitController.quitFromUser() },
  })))
}

const enterBackground = () => {
  const working = host?.workInProgress() ?? 0
  // A computer-control indicator stays up: closing it would stop the agent using the computer.
  for (const window of windowsToClose(BrowserWindow.getAllWindows(), computerIndicator.owns)) window.close()
  app.dock?.hide()
  // That quit stopped short of disposal, so a signal from now on must still stop the agents.
  quitSignals.rearm()
  showFinishing(working)
  logger?.info('finishing agents after quit', { working })
  try {
    const { title, body } = finishingSummary(working).notification
    new Notification({ title, body }).on('click', () => void showMainWindow()).show()
  } catch (error) { logger?.debug('the finishing notification was not shown', { error: String(error) }) }
  finisher = createFinisher({
    working: () => host?.workInProgress() ?? 0,
    onCount: showFinishing,
    quit: () => {
      logger?.info('agents finished after quit')
      void quitController.finished()
    },
  })
  finisher.start()
}

/** The window came back before the work finished: an open app again. */
const leaveBackground = () => {
  finisher?.cancel()
  finisher = null
  // The app is open again, so the next quit over running work asks again.
  quitConfirmation.reset()
  app.dock?.show()
  if (!menuBarVisible) { tray?.destroy(); tray = null }
  else if (tray) {
    tray.setTitle(traySummary.title)
    tray.setToolTip(traySummary.tooltip || 'HarnessDesk')
    tray.setContextMenu(buildTrayMenu())
  }
  logger?.info('reopened while agents were finishing')
}

/** What an unforced Quit does now: `finish` in the menu bar, or `quit` (`quitPlan`). */
async function planQuit() {
  if (!host || process.platform !== 'darwin') return 'quit'
  const preferences = await host.call('app/state/get', {})
  return quitPlan({ keepRunning: keepsAgentsRunning(preferences, process.platform), working: host.workInProgress(), forced: false })
}

const quitController = createQuitController({
  hasHost: () => !!(running || host),
  decide: planQuit,
  enterBackground,
  dispose: disposeDesk,
  quit: () => app.quit(),
  askToAbandon: signal => confirmStalledQuit(showMessage, signal),
  log: (message, error) => {
    try { logger?.error(message, { error: String(error?.stack ?? error) }) } catch { /* Quitting goes on. */ }
  },
  logAbandoned: async (step) => {
    // The normal log queue may itself be stalled. Write independently, within
    // the controller's wait for the quit the person has already confirmed.
    const file = logger?.file ?? join(stateDir, 'logs', 'host.ndjson')
    await mkdir(dirname(file), { recursive: true })
    await appendFile(file, `${JSON.stringify({
      time: new Date().toISOString(), level: 'warn', scope: 'harnessdesk',
      message: 'Quit stopped waiting for shutdown', details: { step },
    })}\n`, { mode: 0o600 })
  },
})

app.on('will-quit', (event) => {
  quitController.willQuit(event)
  if (!event.defaultPrevented) computerIndicator.dispose()
})

app.on('browser-window-created', (_event, window) => {
  window.webContents.on('will-prevent-unload', (event) => {
    // A shell window cannot cancel the final close after shutdown allows exit.
    if (quitController.state === 'exiting') event.preventDefault()
  })
})

app.on('before-quit', (event) => {
  // Native events have no source, including Quit from the system Dock menu.
  // An explicit menu or tray click uses quitFromUser instead.
  if (!event.defaultPrevented) quitController.beforeQuit(event)
})

// These quits stop the agents: installing an update, the Mac shutting down
// or logging out, and a termination signal. Each marks the quit as forced
// before requesting it. They wait for the drain to finish.
if (process.platform === 'darwin') nativeUpdater.on('before-quit-for-update', () => quitController.force())
app.whenReady().then(() => {
  // powerMonitor only exists once the app is ready. The system is shutting
  // down or logging out: nobody is there to answer the quit question either.
  powerMonitor.on('shutdown', () => { quitController.force(); quitConfirmation.skip(); app.quit() })
}).catch(() => { /* start() reports a failed launch. */ })

// SIGTERM must run the same disposal as the menu: ACP agents own separate groups.
// A signal is a forced quit: it neither asks nor leaves agents finishing.
const quitSignals = attachQuitSignals(app, process, {
  onSignal: () => { quitController.force(); quitConfirmation.signalled() },
  // Neither a quit waiting on the person's answer nor one the controller
  // ignores while agents finish is a quit under way.
  held: () => quitConfirmation.asking() || quitController.ignoring,
})

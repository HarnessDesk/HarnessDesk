const { contextBridge, ipcRenderer, webFrame } = require('electron')

/**
 * The renderer bridge.
 *
 * Deliberately tiny, and CommonJS because a sandboxed preload is not an ES
 * module. Everything the app actually does goes over the host's authenticated
 * loopback socket; the only things that genuinely need the main process are
 * window chrome, menu commands, and opening links in the real browser.
 */

const machineAction = async (operation, ...args) => {
  const response = await ipcRenderer.invoke('harnessdesk:machines', operation, ...args)
  if (response.error) throw new Error(response.error)
  return response.value
}

contextBridge.exposeInMainWorld('harnessdesk', {
  platform: process.platform,
  machines: {
    list: () => machineAction('list'),
    check: destination => machineAction('check', destination),
    add: (name, destination) => machineAction('add', name, destination),
    open: id => machineAction('open', id),
    start: id => machineAction('start', id),
    remove: id => machineAction('remove', id),
    onChange: handler => {
      const receive = (_event, rows) => handler(rows)
      ipcRenderer.on('harnessdesk:machines-changed', receive)
      return () => ipcRenderer.removeListener('harnessdesk:machines-changed', receive)
    },
  },
  readAppUpdate: () => ipcRenderer.invoke('harnessdesk:app-update-read'),
  onAppUpdate: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const receive = (_event, fact) => handler(fact)
    ipcRenderer.on('harnessdesk:app-update', receive)
    return () => ipcRenderer.removeListener('harnessdesk:app-update', receive)
  },
  appUpdateAction: () => ipcRenderer.send('harnessdesk:app-update-action'),
  setUpdateLine: (line) => ipcRenderer.invoke('harnessdesk:app-update-line', line),

  openExternal: (url) => {
    // Re-validated in main. Checking here keeps obvious mistakes local.
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return
    ipcRenderer.send('harnessdesk:open-external', url)
  },

  setTitle: (title) => {
    if (typeof title === 'string') ipcRenderer.send('harnessdesk:set-title', title.slice(0, 200))
  },

  // The profile stores an avatar id, never a path or image payload. Main
  // validates the id again before it touches the native Dock icon.
  setDockIcon: (avatar) => {
    if (avatar === null || (typeof avatar === 'string' && avatar.length <= 32)) {
      ipcRenderer.send('harnessdesk:set-dock-icon', avatar)
    }
  },

  // Appearance. Light and Dark are the app's own choice and have to reach
  // Chromium, or the browser pane's page follows the OS instead of the app.
  setTheme: (theme) => {
    if (theme === 'light' || theme === 'dark' || theme === 'system') ipcRenderer.send('harnessdesk:set-theme', theme)
  },

  // Settings › Appearance › Text size. The page's own zoom, kept inside the
  // range the setting offers.
  setZoomFactor: (factor) => {
    if (typeof factor === 'number' && Number.isFinite(factor) && factor >= 0.5 && factor <= 2) webFrame.setZoomFactor(factor)
  },

  /**
   * What the menu bar's status item says.
   *
   * The renderer already decides what every plan has left; the shell would
   * have to ask the host all over again to learn the same thing, and the two
   * answers would drift. So the renderer hands over the finished sentence and
   * the shell only draws it.
   */
  setTraySummary: (summary) => {
    if (!summary || typeof summary !== 'object') return
    const agents = Array.isArray(summary.agents) ? summary.agents : []
    // A percentage or nothing. NaN through a bridge becomes a bar of some
    // arbitrary length, which is a reading that was never taken.
    const percent = (value) =>
      typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null
    ipcRenderer.send('harnessdesk:tray-summary', {
      title: typeof summary.title === 'string' ? summary.title.slice(0, 12) : '',
      tooltip: typeof summary.tooltip === 'string' ? summary.tooltip.slice(0, 160) : '',
      agents: agents.slice(0, 12).map((agent) => ({
        id: String(agent?.id ?? '').slice(0, 64),
        name: String(agent?.name ?? '').slice(0, 60),
        detail: String(agent?.detail ?? '').slice(0, 80),
        needsSignIn: agent?.needsSignIn === true,
        current: agent?.current === true,
        // A key, never a path: the shell looks it up among the images it has.
        brand: typeof agent?.brand === 'string' && /^[a-z0-9-]{1,32}$/.test(agent.brand) ? agent.brand : null,
        left: percent(agent?.left),
      })),
    })
  },

  /** A clicked notification names the conversation it was about. */
  onOpenSession: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) => {
      if (typeof request?.runtime === 'string' && typeof request?.sessionId === 'string') {
        handler({ runtime: request.runtime, sessionId: request.sessionId })
      }
    }
    ipcRenderer.on('harnessdesk:open-session', listener)
    return () => ipcRenderer.removeListener('harnessdesk:open-session', listener)
  },

  /** A clicked Goal notification names the durable Goal it was about. */
  onOpenGoal: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) => {
      if (typeof request?.goal === 'string') handler({ goal: request.goal })
    }
    ipcRenderer.on('harnessdesk:open-goal', listener)
    return () => ipcRenderer.removeListener('harnessdesk:open-goal', listener)
  },

  /**
   * A prompt link the OS opened (`harnessdesk://new`), for a draft and
   * nothing else. Main keeps it until it is taken; subscribing takes once
   * at once, and again on every nudge, so a link that arrived before the
   * renderer was ready is delivered the moment it asks, and only once.
   */
  onPromptLink: (handler) => {
    if (typeof handler !== 'function') return () => {}
    // A link taken is handed on even if this subscription has ended since:
    // main has already emptied its slot, so dropping it here would lose it.
    const take = () => {
      void ipcRenderer.invoke('harnessdesk:prompt-link-take').then((link) => {
        if (!link || typeof link !== 'object') return
        if (typeof link.repo !== 'string' || typeof link.prompt !== 'string') return
        handler({
          repo: link.repo,
          prompt: link.prompt,
          pr: Number.isSafeInteger(link.pr) && link.pr > 0 ? link.pr : null,
          flow: typeof link.flow === 'string' ? link.flow : null,
        })
      }, () => {})
    }
    const listener = () => take()
    ipcRenderer.on('harnessdesk:prompt-link', listener)
    take()
    return () => ipcRenderer.removeListener('harnessdesk:prompt-link', listener)
  },

  /** Menu items dispatch here so the renderer owns one implementation of each action. */
  onShortcut: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, name) => handler(String(name))
    ipcRenderer.on('harnessdesk:shortcut', listener)
    return () => ipcRenderer.removeListener('harnessdesk:shortcut', listener)
  },

  // The browser pane ↔ the browser engine in main. The pane names its
  // <webview> by id so main can drive it over the DevTools protocol; main
  // asks for the pane when an agent tool needs a page and none is open.
  browserReady: (request) => {
    if (
      Number.isInteger(request?.webContentsId) &&
      (request.profile === null || typeof request.profile === 'string')
    ) {
      ipcRenderer.send('harnessdesk:browser-ready', {
        profile: request.profile,
        webContentsId: request.webContentsId,
      })
    }
  },
  browserGone: (request) => ipcRenderer.send('harnessdesk:browser-gone', request),
  // A plugin's own screen (app-pages.mjs). The desk prepares a page's sealed
  // session before drawing it, lends its pages its look and its online
  // state, hears when one is ready, gone, or closed and why, and answers a
  // page that asked the person to run one of its plugin's commands.
  appPages: {
    prepare: (pluginId) => ipcRenderer.invoke('harnessdesk:app-prepare', pluginId).then(sealed => sealed === true, () => false),
    setDesk: (state) => ipcRenderer.send('harnessdesk:app-desk', state),
    state: (guestId) => ipcRenderer.invoke('harnessdesk:app-state', guestId).then(known => known ?? null, () => null),
    ran: (guestId, id, outcome) => ipcRenderer.send('harnessdesk:app-ran', { guestId, id, outcome }),
    onEvent: (handler) => {
      if (typeof handler !== 'function') return () => {}
      const receive = (_event, message) => handler(message)
      ipcRenderer.on('harnessdesk:app-page', receive)
      return () => ipcRenderer.removeListener('harnessdesk:app-page', receive)
    },
  },
  browserFocused: (request) => {
    if (Number.isInteger(request)) {
      ipcRenderer.send('harnessdesk:browser-focused', { request })
    }
  },
  onBrowserViewport: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) => handler(request)
    ipcRenderer.on('harnessdesk:browser-viewport', listener)
    return () => ipcRenderer.removeListener('harnessdesk:browser-viewport', listener)
  },
  browserViewportReady: (reply) => ipcRenderer.send('harnessdesk:browser-viewport-ready', reply),
  // A screenshot of a tab parked out of sight needs it laid out where it can draw.
  onBrowserPaint: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) =>
      handler({ request: request?.request, webContentsId: request?.webContentsId, on: request?.on === true })
    ipcRenderer.on('harnessdesk:browser-paint', listener)
    return () => ipcRenderer.removeListener('harnessdesk:browser-paint', listener)
  },
  browserPainting: (request, moved) => {
    if (Number.isInteger(request)) {
      ipcRenderer.send('harnessdesk:browser-painting', { request, moved: moved === true })
    }
  },
  onBrowserShow: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) =>
      handler({
        profile: request?.profile ?? null,
        url: typeof request?.url === 'string' ? request.url : 'about:blank',
      })
    ipcRenderer.on('harnessdesk:browser-show', listener)
    return () => ipcRenderer.removeListener('harnessdesk:browser-show', listener)
  },
  onBrowserClose: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) => handler({ profile: request?.profile ?? null })
    ipcRenderer.on('harnessdesk:browser-close', listener)
    return () => ipcRenderer.removeListener('harnessdesk:browser-close', listener)
  },
  // Before the tools act, the driven tab has to be the tab on screen:
  // Chromium stops rasterising a <webview> nobody is looking at.
  onBrowserFocus: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) =>
      handler({ profile: request?.profile ?? null, request: request?.request })
    ipcRenderer.on('harnessdesk:browser-focus', listener)
    return () => ipcRenderer.removeListener('harnessdesk:browser-focus', listener)
  },
  /** Photographs one of the pane's own tabs and writes what the dialog names. */
  saveBrowserScreenshot: (id, name) =>
    ipcRenderer.invoke('harnessdesk:browser-save-screenshot', {
      id,
      name: typeof name === 'string' ? name.slice(0, 200) : '',
    }),
  clearAllBrowserData: () => ipcRenderer.invoke('harnessdesk:browser-clear-data', { all: true }),
  clearBrowserData: (profile = null) =>
    ipcRenderer.invoke('harnessdesk:browser-clear-data', { profile }),
  /**
   * The annotation overlay's calls, executed in an isolated world of one of
   * the pane's tabs — main checks the id names a guest of this window. The
   * page shares the DOM with that world but not the JavaScript, so it can
   * neither see the overlay nor answer in its place.
   */
  annotateInPage: (id, code) =>
    ipcRenderer.invoke('harnessdesk:browser-annotate', {
      id,
      code: typeof code === 'string' ? code.slice(0, 200000) : '',
    }),
  /** Where a guest's `target=_blank` goes; the handler for it lives in main. */
  setBrowserLinksInPane: (inPane) => ipcRenderer.send('harnessdesk:browser-links', inPane !== false),
  /** A download a page started has ended — where it went, and whether it finished. */
  onBrowserDownload: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, outcome) => {
      if (outcome && typeof outcome.name === 'string' && typeof outcome.path === 'string') {
        handler({
          name: outcome.name,
          path: outcome.path,
          ok: outcome.ok === true,
          message: String(outcome.message ?? ''),
          profile: outcome.profile ?? null,
        })
      }
    }
    ipcRenderer.on('harnessdesk:browser-download', listener)
    return () => ipcRenderer.removeListener('harnessdesk:browser-download', listener)
  },
  /** Shows a downloaded file in the Finder; the shell only reveals files it saved itself. */
  revealDownload: (path) => {
    if (typeof path === 'string' && path.length > 0) ipcRenderer.send('harnessdesk:browser-reveal-download', path)
  },
  onBrowserOpenTab: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, request) => {
      if (typeof request?.url === 'string') {
        handler({ url: request.url, profile: request.profile ?? null })
      }
    }
    ipcRenderer.on('harnessdesk:browser-open-tab', listener)
    return () => ipcRenderer.removeListener('harnessdesk:browser-open-tab', listener)
  },
})

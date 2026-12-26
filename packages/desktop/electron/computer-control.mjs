/**
 * A native shell indicator, outside the app's renderer. Its system colours and
 * system font belong to this non-interactive native boundary. It never loads
 * remote content or accepts a renderer message. The helper excludes its title
 * from display captures, and content protection is a second exclusion.
 *
 * `show(control)` settles only once every display shows the indicator, and the
 * engine grants control only then: nothing reaches the helper before the person
 * can see how to stop it. A display change paints a new set while the old one
 * stays up, so the indicator never leaves the screen during a lease. A shown
 * indicator that closes or whose page dies, other than by our own hand, takes
 * control away: the agent never keeps the computer with nothing on screen.
 */
const READY_MS = 5_000

const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const page = agentName => {
  const label = `${escape(agentName)} is using your computer · Esc to stop`
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>:root{color-scheme:light dark}body{margin:0;display:grid;place-items:center;height:44px;font:menu;color:CanvasText;background:transparent}p{display:flex;margin:0;padding:8px 16px;border-radius:12px;background:Canvas;border:1px solid GrayText;max-width:calc(100% - 40px);white-space:pre}.name{min-width:0;overflow:hidden;text-overflow:ellipsis}.instruction{flex-shrink:0}</style></head><body><p aria-label="${label}"><span class="name">${escape(agentName)}</span><span class="instruction"> is using your computer · Esc to stop</span></p></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export const createComputerControl = ({ BrowserWindow, globalShortcut, screen, stop, readyMs = READY_MS }) => {
  const windows = new Set()
  /** Windows on screen now; only losing one of these revokes control. */
  const shown = new Set()
  /** Windows whose page died before they could be shown. */
  const gone = new WeakSet()
  let active = null
  let registered = false
  let generation = 0
  let painting = 0
  let latest = Promise.resolve()
  const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed']
  const close = window => {
    windows.delete(window)
    shown.delete(window)
    if (!window.isDestroyed()) window.close()
  }
  const lost = window => {
    gone.add(window)
    if (!shown.has(window)) return
    stopCurrent()
  }
  const clear = () => {
    generation++
    // A second instance can quit before Electron makes screen available.
    if (active) {
      active = null
      for (const event of displayEvents) screen.removeListener?.(event, refreshDisplays)
    }
    if (registered) globalShortcut.unregister('Escape')
    registered = false
    for (const previous of [...windows]) close(previous)
  }
  const stopCurrent = () => {
    if (!active) return
    const { conversationId } = active
    clear()
    stop(conversationId)
  }
  /**
   * One indicator per display. The controlled app may move displays without
   * moving the pointer, so every display carries one.
   */
  const paint = control => {
    const own = generation
    const id = ++painting
    const batch = []
    const done = (async () => {
      const displays = screen.getAllDisplays?.() ?? [screen.getDisplayNearestPoint(screen.getCursorScreenPoint())]
      const url = page(control.agentName)
      for (const { workArea: display } of displays) {
        const width = Math.min(600, display.width)
        const window = new BrowserWindow({
          title: 'HarnessDesk Computer Control',
          width, height: 44, x: Math.round(display.x + (display.width - width) / 2), y: display.y + 12,
          show: false, frame: false, transparent: true, resizable: false,
          movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
          hasShadow: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
        })
        windows.add(window)
        batch.push(window)
        window.setIgnoreMouseEvents(true, { forward: true })
        window.setContentProtection(true)
        window.setAlwaysOnTop(true, 'screen-saver')
        window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        window.once('closed', () => lost(window))
        window.webContents.on('render-process-gone', () => lost(window))
      }
      let timer
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('The computer use indicator did not appear, so control was not granted.')), readyMs)
      })
      try { await Promise.race([Promise.all(batch.map(window => window.loadURL(url))), late]) }
      finally { clearTimeout(timer) }
      if (generation !== own) throw new Error('Computer use stopped before its indicator appeared.')
      // A newer display layout is being painted; control waits for that one.
      if (id !== painting) return latest
      if (batch.some(window => window.isDestroyed() || gone.has(window))) throw new Error('The computer use indicator was closed, so control was not granted.')
      for (const window of batch) { window.showInactive(); shown.add(window) }
      for (const previous of [...windows]) if (!batch.includes(previous)) close(previous)
    })()
    done.catch(() => { for (const window of batch) close(window) })
    latest = done
    return done
  }
  function refreshDisplays() {
    const control = active
    if (!control) return
    const own = generation
    // The indicator already up stays until its replacement shows. If the
    // replacement cannot show, the agent loses control rather than act unseen.
    paint(control).catch(() => { if (generation === own) stopCurrent() })
  }
  const controller = {
    show(control) {
      clear()
      if (!control) return Promise.resolve()
      const own = generation
      registered = globalShortcut.register('Escape', () => {
        // Withdraw the shell immediately, including if stopping a child fails.
        if (generation === own) stopCurrent()
      })
      if (!registered) throw new Error('Computer use could not register Esc to stop. Release the shortcut in the other app and try again.')
      active = control
      for (const event of displayEvents) screen.on?.(event, refreshDisplays)
      return paint(control).catch(error => {
        if (generation === own) clear()
        throw error
      })
    },
    /**
     * The system's window numbers of the indicators on screen now. The phone screen's cover check looks through
     * exactly these (they take no clicks) and through nothing else of this app's.
     */
    windowNumbers() {
      const numbers = []
      for (const window of shown) {
        if (window.isDestroyed()) continue
        // Electron names a window "window:<number>:0" for capture; the number is the system's.
        const number = Number(/^window:(\d+):/.exec(window.getMediaSourceId?.() ?? '')?.[1])
        if (Number.isInteger(number) && number > 0) numbers.push(number)
      }
      return numbers
    },
    /** Whether `window` is one of the indicator's own, which only its lease may close. */
    owns: window => windows.has(window),
    dispose: clear,
  }
  return controller
}

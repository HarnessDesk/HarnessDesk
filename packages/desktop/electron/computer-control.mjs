/**
 * A native shell indicator, outside the app's renderer. Its system colours and
 * system font belong to this non-interactive native boundary. It never loads
 * remote content or accepts a renderer message. The helper excludes its title
 * from display captures, and content protection is a second exclusion.
 */
export const createComputerControl = ({ BrowserWindow, globalShortcut, screen, stop }) => {
  const windows = new Set()
  let active = null
  let registered = false
  let generation = 0
  const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed']
  const refreshDisplays = () => {
    const control = active
    if (!control) return
    try { controller.show(control) } catch { clear(); stop() }
  }
  const clear = () => {
    generation++
    active = null
    for (const event of displayEvents) screen.removeListener?.(event, refreshDisplays)
    if (registered) globalShortcut.unregister('Escape')
    registered = false
    for (const previous of windows) if (!previous.isDestroyed()) previous.close()
    windows.clear()
  }
  const controller = {
    show(control) {
      clear()
      if (!control) return
      registered = globalShortcut.register('Escape', () => {
        // Withdraw the shell immediately, including if stopping a child fails.
        clear()
        stop()
      })
      if (!registered) throw new Error('Computer use could not register Esc to stop. Release the shortcut in the other app and try again.')
      try {
        active = control
        for (const event of displayEvents) screen.on?.(event, refreshDisplays)
        // The controlled app may move displays without moving the pointer.
        // Keeping one indicator per display makes its current display visible.
        const displays = screen.getAllDisplays?.() ?? [screen.getDisplayNearestPoint(screen.getCursorScreenPoint())]
        for (const { workArea: display } of displays) {
          const width = Math.min(600, display.width)
          const ownGeneration = generation
          const own = new BrowserWindow({
            title: 'HarnessDesk Computer Control',
            width, height: 44, x: Math.round(display.x + (display.width - width) / 2), y: display.y + 12,
            show: false, frame: false, transparent: true, resizable: false,
            movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
            hasShadow: false,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false },
          })
          windows.add(own)
          own.setIgnoreMouseEvents(true, { forward: true })
          own.setContentProtection(true)
          own.setAlwaysOnTop(true, 'screen-saver')
          own.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
          const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
          const label = `${escape(control.agentName)} is using your computer · Esc to stop`
          const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>:root{color-scheme:light dark}body{margin:0;display:grid;place-items:center;height:44px;font:menu;color:CanvasText;background:transparent}p{display:flex;margin:0;padding:8px 16px;border-radius:12px;background:Canvas;border:1px solid GrayText;max-width:calc(100% - 40px);white-space:pre}.name{min-width:0;overflow:hidden;text-overflow:ellipsis}.instruction{flex-shrink:0}</style></head><body><p aria-label="${label}"><span class="name">${escape(control.agentName)}</span><span class="instruction"> is using your computer · Esc to stop</span></p></body></html>`
          void own.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(() => {
            if (generation === ownGeneration && windows.has(own) && !own.isDestroyed()) own.showInactive()
          }).catch(() => {
            if (generation === ownGeneration) { clear(); stop() }
          })
        }
      } catch (error) { clear(); throw error }
    },
    dispose: clear,
  }
  return controller
}

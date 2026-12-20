const { contextBridge, ipcRenderer } = require('electron')

/**
 * The whole of what a plugin's page gets from the desk: a way to ask for its
 * message port. No Node, no desk API, no token. The port arrives as a window
 * message the page's own script receives (`assets/app-kit/kit.js` does this
 * for it); every message on it is JSON text, read by the desk before it goes
 * anywhere (`app-bridge.mjs`).
 */
let asked = false
ipcRenderer.on('harnessdesk-app:port', (event) => {
  const [port] = event.ports
  if (port) window.postMessage('harnessdesk-app:port', '*', [port])
})
contextBridge.exposeInMainWorld('harnessdeskApp', Object.freeze({
  connect: () => {
    if (asked) return false
    asked = true
    ipcRenderer.send('harnessdesk-app:hello')
    return true
  },
}))

import { spawn as spawnChild } from 'node:child_process'

/** How long `xdg-open` may still be running before the page counts as opened. */
export const XDG_OPEN_SETTLE_MS = 4000

/**
 * Opens the sign-in page in the person's browser, and fails when it could not, so the sign-in card can offer the link
 * to open elsewhere. On macOS and Windows the system's own call says so. On Linux, Electron starts `xdg-open` and
 * reports success whether or not a browser opened: a desktop with no browser shows its own error, and the desk never
 * hears of it. There `xdg-open` runs here instead, and its exit decides: a non-zero exit, a signal, or no `xdg-open`
 * at all is a page that did not open. One still running after a few seconds counts as opened, because some setups
 * keep it running until the browser closes; it is left to run, in a process group of its own, as Electron leaves it.
 */
export const createBrowserOpener = ({ platform, openExternal, spawn = spawnChild, settleMs = XDG_OPEN_SETTLE_MS, setTimer = setTimeout, clearTimer = clearTimeout }) => {
  if (platform !== 'linux') return url => openExternal(url)
  return url => new Promise((resolve, reject) => {
    let child
    try { child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true }) }
    catch (error) { reject(error); return }
    let settled = false
    let timer
    const finish = error => {
      if (settled) return
      settled = true
      clearTimer(timer)
      if (error) reject(error)
      else resolve()
    }
    timer = setTimer(() => { if (!settled) { settled = true; child.unref?.(); resolve() } }, settleMs)
    child.once('error', error => finish(error))
    child.once('exit', (code, signal) => finish(code === 0 ? undefined : new Error(signal ? `xdg-open stopped by ${signal}` : `xdg-open exited with ${code}`)))
  })
}

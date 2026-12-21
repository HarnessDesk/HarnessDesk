import { spawn as spawnChild } from 'node:child_process'

/**
 * Opens the sign-in page in the person's browser, and fails when it could not, so the sign-in card can offer the link
 * to open elsewhere. On macOS and Windows the system's own call says so. On Linux, Electron starts `xdg-open` and
 * reports success whether or not a browser opened: a desktop with no browser shows its own error, and the desk never
 * hears of it. There `xdg-open` runs here instead, and its exit decides: a non-zero exit, a signal, or no `xdg-open`
 * at all is a page that did not open. No timer guesses sooner. Some desktops keep the opener running while their own
 * error dialog is up, and in some setups it runs until the browser closes, so the answer can take a while; the host
 * never waits on it. The child runs in a process group of its own and never keeps the desk from quitting.
 */
export const createBrowserOpener = ({ platform, openExternal, spawn = spawnChild }) => {
  if (platform !== 'linux') return url => openExternal(url)
  return url => new Promise((resolve, reject) => {
    const child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(signal ? `xdg-open stopped by ${signal}` : `xdg-open exited with ${code}`))
    })
    child.unref()
  })
}

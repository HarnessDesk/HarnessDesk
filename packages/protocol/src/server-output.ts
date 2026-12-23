import { stripEscapes } from './escapes.js'

/** Plain text for the log and the ready line. Keep line breaks and tabs. */
export const plainServerOutput = (value: string): string =>
  stripEscapes(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')

export const isLoopback = (url: URL): boolean =>
  !url.username && !url.password && (url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname))

/**
 * The first loopback address a dev server printed, from raw terminal output:
 * colour codes stripped first, a bare
 * `localhost:5173` read as http. Null until one has been printed whole —
 * up to the whitespace after it, so a port split across two chunks is
 * never read short.
 */
export const firstLocalUrl = (output: string): string | null => {
  // An address starts a word: `https://evil.com/localhost:80` has a
  // loopback-looking path, not a loopback host, and is never read as one.
  for (const match of plainServerOutput(output).matchAll(/(?<![^\s<>"'(])(?:https?:\/\/)?(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]):\d{2,5}[^\s<>"']*(?=\s)/gi)) {
    try {
      const text = match[0].replace(/[.,;)]+$/, '')
      const url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`)
      // Listening on every address includes this machine's own, which is the one to open.
      if (url.hostname === '0.0.0.0') url.hostname = '127.0.0.1'
      else if (url.hostname === '[::]') url.hostname = 'localhost'
      if (isLoopback(url)) return url.href
    } catch { /* A partial printed URL is not an address yet. */ }
  }
  return null
}

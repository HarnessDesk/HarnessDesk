import { firstLocalUrl as readLocalUrl, isLoopback } from '@harnessdesk/protocol'
import type { BackgroundTask } from '@harnessdesk/protocol'
import { sanitizeText } from './sanitize'

export const firstLocalUrl = (output: string): string | null => readLocalUrl(sanitizeText(output))

/**
 * One base64 chunk of terminal output as text, through a decoder kept for
 * that terminal: a character of several bytes split between two chunks comes
 * out whole, where `atob` alone reads every byte as a Latin-1 character.
 */
export const decodeTerminalChunk = (decoder: TextDecoder, data: string): string => {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return decoder.decode(bytes, { stream: true })
}

/** Long enough for `sh: vite: command not found` and most of a stack trace's first line. */
const LAST_LINE_CHARS = 240

/**
 * The last thing a process printed, as one line: colour codes and control
 * characters gone, carriage-return redraws reduced to what was left on
 * screen, cut to a line's length. Empty when it printed nothing.
 */
export const lastPrintedLine = (output: string): string => {
  const lines = sanitizeText(output).split('\n').map(line => line.split('\r').filter(part => part.trim()).at(-1)?.trim() ?? '')
  const last = lines.filter(Boolean).at(-1) ?? ''
  return last.length > LAST_LINE_CHARS ? `${last.slice(0, LAST_LINE_CHARS - 1)}…` : last
}

const listenRefusal = /\blisten\b.*\b(?:EPERM|EACCES|permission denied|operation not permitted)\b|\b(?:EPERM|EACCES)\b.*\blisten\b/i

export const refusedServerListen = (output: string): string =>
  lastPrintedLine(sanitizeText(output).split('\n').filter(line => listenRefusal.test(line)).join('\n'))

/** An address on a refused port is part of the error, not a ready message. */
export const browserRunUrl = (output: string): string | null =>
  readLocalUrl(sanitizeText(output).split('\n').filter(line => !listenRefusal.test(line)).join('\n'))

/**
 * The address a serve command names on its own line, for a server whose
 * printed address is not in hand — a runtime that carries no output while a
 * task runs, or a tail cut after the ready line. Only an explicit port
 * (`--port 4178`, `--port=4178`, `python -m http.server 8000`) counts, and
 * only on a loopback or all-interfaces host: a port the command never named
 * would be a guess.
 */
export const commandLocalUrl = (command: string): string | null => {
  const text = sanitizeText(command)
  const port = /(?:^|\s)--port(?:=|\s+)(\d{2,5})(?=\s|$)/.exec(text)?.[1]
    ?? /(?:^|\s)python[\d.]*\s+-m\s+http\.server\s+(\d{2,5})(?=\s|$)/.exec(text)?.[1]
  if (!port || Number(port) > 65535) return null
  // A bare `--host` (the next word a flag) means every interface, as `0.0.0.0` does.
  const given = /(?:^|\s)--(?:host|bind)(?:=|\s+)(\S+)/.exec(text)?.[1]
  const host = given === undefined || given.startsWith('-') ? null : given
  const everywhere = host === null || host === '0.0.0.0' || host === '::' || host === '[::]'
  if (everywhere) return `http://localhost:${port}/`
  if (host === '::1' || host === '[::1]') return `http://[::1]:${port}/`
  return host === 'localhost' || /^127\.\d+\.\d+\.\d+$/.test(host) ? `http://${host}:${port}/` : null
}

// A parsed URL may have lost its default port. Check the address itself,
// even after the ready line has scrolled out of the log.
export const namedServerUrl = (task: BackgroundTask): string | null => {
  if (task.state !== 'running' || !task.server?.url) return null
  try {
    const url = new URL(sanitizeText(task.server.url))
    if (isLoopback(url) && (url.protocol === 'http:' || url.protocol === 'https:')) return url.href
  } catch { /* A malformed address has no Open action. */ }
  return null
}

/** Use only known tasks and the addresses they reported. */
export const conversationServers = (tasks: readonly BackgroundTask[]): readonly { task: BackgroundTask; urls: readonly string[] }[] => tasks.flatMap(task => {
  if (task.state !== 'running' || task.kind !== 'command' || !task.command) return []
  if (task.server) {
    const url = namedServerUrl(task)
    return [{ task, urls: url ? [url] : [] }]
  }
  const urls = new Set<string>()
  for (const match of sanitizeText(task.output ?? '').matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    try {
      const url = new URL(match[0].replace(/[.,;)]+$/, ''))
      if (isLoopback(url)) urls.add(url.href)
    } catch { /* A partial printed URL is not an address yet. */ }
  }
  // A known serve command can be shown before its first ready message. The
  // registry's live state is the only liveness evidence; no port is invented.
  const serving = /(?:^|\s)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|serve|start)(?:\s|$)|vite(?:\s|$)|(?:next|nuxt)\s+dev(?:\s|$)|python[\d.]*\s+-m\s+http\.server(?:\s|$))/.test(task.command)
  // Nothing printed yet (or cut away): the port the command itself names.
  const named = urls.size ? null : commandLocalUrl(task.command)
  if (named) urls.add(named)
  return urls.size || serving ? [{ task, urls: [...urls] }] : []
})

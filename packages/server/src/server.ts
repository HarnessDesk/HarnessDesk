import { constants as bufferLimits } from 'node:buffer'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'

import {
  BACKUP_CHUNK_CHARS,
  ValidationError,
  openedNone,
  parseClientMessage,
  wireCodeOf,
  wireDataOf,
  wireError,
  type HostMethodName,
  type HostParams,
  type HostToClient,
  type WireNotification,
  type WireResponse,
} from '@harnessdesk/protocol'
import { WebSocketServer, type WebSocket } from 'ws'

import { isForFirstMessage } from './failed-starts.js'
import { PreviewFileTooLargeError, type Host } from './host.js'
import type { Logger } from './log.js'
import type { ManagedDoor } from './managed-host.js'

/**
 * The loopback host server.
 *
 * Binds to 127.0.0.1 only and requires a token minted at launch. Both matter:
 * this process can spawn commands and read the filesystem on the user's behalf,
 * and any other local process could otherwise reach it.
 */

export interface ServeOptions {
  readonly host: Host
  readonly logger: Logger
  readonly port?: number
  /** Directory of built UI assets. Omit to run headless. */
  readonly uiRoot?: string | null
  /** Supply to pin the token, e.g. from the desktop shell. */
  readonly token?: string
  /** Additional renderer origins explicitly supplied by the desktop shell. */
  readonly allowedOrigins?: readonly string[]
  readonly management?: ManagedDoor
}

export interface RunningServer {
  readonly url: string
  readonly port: number
  readonly token: string
  close(): Promise<void>
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

/** How long a closing host waits for its windows to say goodbye. */
const closeGraceMs = 2_000

/**
 * Constant-time comparison so a caller cannot recover the token by timing
 * repeated guesses.
 */
const tokenMatches = (expected: string, provided: string | null): boolean => {
  if (!provided) return false
  const a = Buffer.from(expected)
  const b = Buffer.from(provided)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

const hostMatches = (request: IncomingMessage, port: number): boolean => {
  const hosts = request.headersDistinct['host']
  return hosts?.length === 1 &&
    (hosts[0] === `127.0.0.1:${port}` || hosts[0] === `localhost:${port}`)
}

const originMatches = (request: IncomingMessage, port: number, allowedOrigins: ReadonlySet<string>): boolean => {
  const origins = request.headersDistinct['origin']
  if (!origins) return true
  if (origins.length !== 1) return false
  const origin = origins[0]!
  return origin === `http://127.0.0.1:${port}` ||
    origin === `http://localhost:${port}` || allowedOrigins.has(origin)
}

export const serve = async (options: ServeOptions): Promise<RunningServer> => {
  const logger = options.logger.child('server')
  const token = options.token ?? randomBytes(32).toString('hex')
  const uiRoot = options.uiRoot ? resolve(options.uiRoot) : null
  const allowedOrigins = new Set(options.allowedOrigins)

  const http = createServer((request, response) => {
    if (!hostMatches(request, port) ||
      (!['GET', 'HEAD', 'OPTIONS'].includes(request.method ?? '') && !originMatches(request, port, allowedOrigins))) {
      response.writeHead(403).end('Forbidden')
      return
    }
    if (options.management && request.url?.startsWith('/__managed/')) {
      const authorized = options.management.authorize(request.headers['x-harnessdesk-control'] as string | undefined)
      const status = request.method === 'HEAD' && request.url === '/__managed/status'
      const stop = request.method === 'POST' && request.url === '/__managed/stop'
      if (!authorized || (!status && !stop)) { response.writeHead(404).end(); return }
      response.writeHead(204).end(() => { if (stop) options.management?.stop() })
      return
    }
    void handleHttp(request, response, { uiRoot, token, logger, host: options.host }).catch((error: unknown) => {
      logger.warn('HTTP request failed', { error: String(error) })
      response.destroy()
    })
  })

  const sockets = new WebSocketServer({ noServer: true })

  http.on('upgrade', (request, socket, head) => {
    if (!hostMatches(request, port) || !originMatches(request, port, allowedOrigins)) {
      socket.destroy()
      return
    }
    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1')
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname !== '/ws' || !tokenMatches(token, url.searchParams.get('token'))) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
      socket.destroy()
      return
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      attach(ws, options.host, logger)
    })
  })

  const port = await new Promise<number>((resolvePort, reject) => {
    http.once('error', reject)
    // Loopback only. This is a security boundary, not a convenience default.
    http.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = http.address()
      if (address && typeof address === 'object') resolvePort(address.port)
      else reject(new Error('server did not bind to a port'))
    })
  })

  logger.info('listening', { port, ui: uiRoot ?? '(headless)' })

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    token,
    close: async () => {
      for (const client of sockets.clients) client.close(1001, 'host shutting down')
      // A window that dropped off the network never answers the close, and
      // waiting for it would hold the shutdown for half a minute.
      const drop = setTimeout(() => {
        for (const client of sockets.clients) client.terminate()
        http.closeAllConnections()
      }, closeGraceMs)
      try {
        await new Promise<void>((done) => sockets.close(() => done()))
        await new Promise<void>((done) => http.close(() => done()))
      } finally { clearTimeout(drop) }
    },
  }
}

const attach = (socket: WebSocket, host: Host, logger: Logger): void => {
  const send = (message: HostToClient): void => {
    if (socket.readyState !== socket.OPEN) return
    socket.send(JSON.stringify(message))
  }

  const detach = host.addBroadcaster((notification: WireNotification) => send(notification))
  let upload: { id: string; length: number; received: number; pieces: string[] } | undefined
  const appendBackup = ({ upload: id, offset, length, text }: HostParams<'backup/importChunk'>): string | null => {
    if (length > bufferLimits.MAX_STRING_LENGTH || offset >= length ||
        text.length !== Math.min(BACKUP_CHUNK_CHARS, length - offset)) {
      throw new Error('The backup transfer could not be read.')
    }
    // One upload belongs to this connection. A retry can start a new one,
    // and an old upload can never append to it or finish on a new socket.
    if (offset === 0) upload = { id, length, received: 0, pieces: [] }
    const current = upload
    if (!current || current.id !== id || current.length !== length || current.received !== offset) {
      throw new Error('The backup transfer was interrupted. Choose the backup file again.')
    }
    current.pieces.push(text)
    current.received += text.length
    if (current.received !== current.length) return null
    upload = undefined
    return current.pieces.join('')
  }
  const connection = new AbortController()
  const disconnect = () => {
    connection.abort()
    upload = undefined
    detach()
  }

  // A client that reconnects mid-turn must be able to render immediately, and
  // must get back any approval that is still blocking the agent.
  send(host.syncPayload())
  // The editor plane is host state too: a plugin's marks were put on a file
  // before this window existed, and a window that only learned about them on
  // the next change would show the file bare until something moved.
  send(host.editorPlaneNotification())
  // The team plane replays the same way: a board was written before this
  // window existed, and a window that only learned on the next change would
  // show the tab empty until something moved.
  for (const replay of host.teamNotifications()) send(replay)
  for (const replay of host.pendingApprovalEvents()) send(replay)

  socket.on('message', (raw) => {
    void handleMessage(raw.toString(), host, send, logger, appendBackup, connection.signal)
  })

  socket.on('close', disconnect)
  socket.on('error', (error) => {
    logger.warn('socket error', { error: String(error) })
    disconnect()
  })
}

const handleMessage = async (
  raw: string,
  host: Host,
  send: (message: HostToClient) => void,
  logger: Logger,
  appendBackup: Parameters<Host['importBackupChunk']>[1],
  connection: AbortSignal,
): Promise<void> => {
  let parsed
  try {
    parsed = parseClientMessage(JSON.parse(raw))
  } catch (error) {
    // JSON errors can quote the raw frame, including a write-only credential.
    const failure = error instanceof SyntaxError ? new Error('Invalid JSON message.') : error
    // Without a valid id there is nobody to answer, so log and drop.
    logger.warn('rejected malformed client message', {
      error: failure instanceof ValidationError ? failure.message : String(failure),
    })
    const id = idOf(raw)
    if (id !== null) {
      send({ id, ok: false, error: wireError('badRequest', describeError(failure)) } as WireResponse)
    }
    return
  }

  try {
    const result = parsed.method === 'backup/importChunk'
      ? await host.importBackupChunk(parsed.params as HostParams<'backup/importChunk'>, appendBackup)
      // A first message is in the hands of the window that sends it, for as long as that one is connected, and a
      // window is known to be there by the connection it spoke over.
      : await host.call(parsed.method as HostMethodName, parsed.params as never, parsed.method === 'app/window' || isForFirstMessage(parsed.method, parsed.params) ? connection : undefined)
    send({ id: parsed.id, ok: true, result })
  } catch (error) {
    const details = detailsOf(error)
    const start = parsed.method === 'session/create' || parsed.method === 'runtime/sessionDefaults' ||
      parsed.method === 'worktree/create' || parsed.method.startsWith('session/startRecovery/')
    // Worktree names can come from the first message. An agent or Git error
    // may echo that name, its path, or arbitrary diagnostic text.
    const code = (error as { readonly code?: unknown } | null)?.code
    logger.warn('method failed', start ? {
      method: parsed.method,
      reason: code === 'timeout' || code === 'initializeTimeout' || code === 'ETIMEDOUT' ? 'timeout'
        : openedNone(error) || code === 'rpc' ? 'refused' : 'failed',
    } : {
      method: parsed.method,
      error: String(error),
      ...(details ? { details } : {}),
    })
    send({
      id: parsed.id,
      ok: false,
      error: wireError(wireCodeOf(error) ?? 'methodFailed', describeError(error), details, wireDataOf(error)),
    } as WireResponse)
  }
}

const idOf = (raw: string): number | null => {
  try {
    const value = (JSON.parse(raw) as { id?: unknown }).id
    return typeof value === 'number' ? value : null
  } catch {
    return null
  }
}

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * The half of a failure that says what happened, when the message only says
 * that something did. `AcpError` carries the agent's `error.data` here; it is
 * read structurally so the server keeps no dependency on the transport.
 */
const detailsOf = (error: unknown): string | null => {
  const details = error instanceof Error ? (error as { details?: unknown })['details'] : null
  return typeof details === 'string' && details.trim() ? details : null
}

const handleHttp = async (
  request: IncomingMessage,
  response: ServerResponse,
  context: { uiRoot: string | null; token: string; logger: Logger; host: Host },
): Promise<void> => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')

  if (url.pathname === '/healthz') {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ ok: true }))
    return
  }

  // Preview documents. The app's own CSP forbids inline scripts, and a
  // `srcdoc` iframe inherits it — which silently killed every previewed
  // page's <script>. So previews are real documents from this endpoint with
  // their own policy: inline is the point, the network is not — a previewed
  // file can run itself but cannot call out, and the single-use ticket it
  // was fetched with is spent before its scripts ever execute.
  if (url.pathname === '/preview-frame') {
    const ticket = url.searchParams.get('ticket') ?? ''
    let redeemed: { bytes: Uint8Array; contentType: string } | null
    try {
      redeemed = await context.host.redeemPreviewTicket(ticket)
    } catch (thrown) {
      if (thrown instanceof PreviewFileTooLargeError) {
        response.writeHead(413, { 'content-type': 'text/plain' })
        response.end(thrown.message)
        return
      }
      redeemed = null
    }
    if (!redeemed) {
      response.writeHead(410, { 'content-type': 'text/plain' })
      response.end('This preview link has expired. Reload the preview pane.')
      return
    }
    response.writeHead(200, {
      'content-type': redeemed.contentType,
      'cache-control': 'no-store',
      'content-security-policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; navigate-to 'none'",
    })
    response.end(Buffer.from(redeemed.bytes))
    return
  }

  if (!context.uiRoot) {
    response.writeHead(404).end('No UI is bundled with this host.')
    return
  }

  // The bootstrap document is gated; the static assets it then requests are not,
  // because the browser does not carry the query parameter forward and the
  // alternatives (a cookie, or rewriting the asset graph) buy nothing. The token
  // guards the WebSocket, which is where every capability actually lives — the
  // assets are the same open-source bundle anyone can read from this repo.
  if (
    (url.pathname === '/' || url.pathname === '/index.html') &&
    !tokenMatches(context.token, url.searchParams.get('token'))
  ) {
    response.writeHead(401).end('Unauthorized')
    return
  }

  const requested = url.pathname === '/' ? '/index.html' : url.pathname
  // Normalise before joining so `..` cannot escape the UI root.
  const safe = normalize(requested).replace(/^(\.\.[/\\])+/, '')
  const target = join(context.uiRoot, safe)
  if (!target.startsWith(context.uiRoot + sep) && target !== join(context.uiRoot, 'index.html')) {
    response.writeHead(403).end('Forbidden')
    return
  }

  try {
    const info = await stat(target)
    if (!info.isFile()) throw new Error('not a file')
    response.writeHead(200, {
      'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      // The renderer is a single-origin app with no external requests; the CSP
      // makes that a rule rather than a habit. `media-src blob:` is a plugin's
      // video artifact, read over the socket and played from memory.
      'content-security-policy':
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    })
    createReadStream(target).pipe(response)
  } catch {
    // Unknown paths fall back to the app shell so client routing works, but
    // the app shell is token-gated just like `/` and `/index.html`.
    if (!tokenMatches(context.token, url.searchParams.get('token'))) {
      response.writeHead(401).end('Unauthorized')
      return
    }
    try {
      const shell = join(context.uiRoot, 'index.html')
      await stat(shell)
      response.writeHead(200, { 'content-type': MIME['.html'] as string, 'cache-control': 'no-store' })
      createReadStream(shell).pipe(response)
    } catch {
      response.writeHead(404).end('Not found')
    }
  }
}

export type { Server }

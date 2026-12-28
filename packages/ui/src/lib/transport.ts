import {
  isNotification,
  parseSessionRemovedParams,
  type AgentEvent,
  type HostMethodName,
  type HostParams,
  type HostResult,
  type HostToClient,
  type RuntimeId,
  type WireError,
  type WireNotification,
} from '@harnessdesk/protocol'

/**
 * The renderer's side of the wire protocol.
 *
 * Reconnects on its own, because a host restart during development — or an
 * Electron window waking from sleep — should not require the user to reload.
 * Requests issued while disconnected queue rather than reject, so the UI does
 * not have to guard every call site.
 */

export type ConnectionStatus = 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface TransportEvents {
  onEvent(runtime: RuntimeId, event: AgentEvent, fence?: Extract<WireNotification, { method: 'event' }>['params']['transcriptFence']): void
  onNotification(notification: WireNotification): void
  onStatus(status: ConnectionStatus): void
  onRequest?(method: HostMethodName, params: unknown): (() => void) | void
}

interface Pending {
  resolve(value: unknown): void
  reject(error: Error): void
  signal?: AbortSignal
  abort?: () => void
  release?: () => void
}

interface QueuedRequest {
  id: number
  frame: string
  onSend?: () => void
}

const MAX_BACKOFF_MS = 10_000
const QUEUE_LIMIT = 200

export class Transport {
  #socket: WebSocket | null = null
  #nextId = 0
  #pending = new Map<number, Pending>()
  #queue: QueuedRequest[] = []
  #status: ConnectionStatus = 'closed'
  #attempt = 0
  #closed = false
  #reconnectTimer: number | null = null

  constructor(
    private readonly url: string,
    private readonly handlers: TransportEvents,
  ) {}

  get status(): ConnectionStatus {
    return this.#status
  }

  connect(): void {
    this.#closed = false
    this.#open()
  }

  close(): void {
    this.#closed = true
    if (this.#reconnectTimer !== null) window.clearTimeout(this.#reconnectTimer)
    this.#socket?.close()
    this.#socket = null
    this.#queue = []
    const pending = [...this.#pending.values()]
    this.#pending.clear()
    for (const entry of pending) {
      this.#removeAbortListener(entry)
      entry.reject(new Error('The connection to HarnessDesk was lost.'))
    }
    this.#setStatus('closed')
  }

  request<M extends HostMethodName>(
    method: M,
    params: HostParams<M>,
    /**
     * `onSend` is told when the frame is written to the socket: at once on an
     * open connection, or when a reconnect flushes the queue. That, not the
     * call, is the request's place in the host's order — a reconnect announces
     * Open before it flushes, so a request made on Open goes out ahead of
     * every one queued while the link was down.
     */
    options: { signal?: AbortSignal; onSend?: () => void } = {},
  ): Promise<HostResult<M>> {
    const id = ++this.#nextId
    const release = this.handlers.onRequest?.(method, params) || undefined
    let frame: string
    try { frame = JSON.stringify({ id, method, params }) }
    catch (error) { release?.(); throw error }
    return new Promise<HostResult<M>>((resolve, reject) => {
      const pending: Pending = { resolve: resolve as (value: unknown) => void, reject, signal: options.signal, release }
      const abort = () => {
        if (this.#pending.get(id) !== pending) return
        this.#pending.delete(id)
        this.#queue = this.#queue.filter((entry) => entry.id !== id)
        this.#removeAbortListener(pending)
        reject(Object.assign(new Error('The request was aborted.'), { name: 'AbortError' }))
      }
      pending.abort = abort
      if (options.signal?.aborted) {
        this.#removeAbortListener(pending)
        reject(Object.assign(new Error('The request was aborted.'), { name: 'AbortError' }))
        return
      }
      this.#pending.set(id, pending)
      options.signal?.addEventListener('abort', abort, { once: true })
      if (this.#socket?.readyState === WebSocket.OPEN) {
        try { this.#socket.send(frame) }
        catch (error) { this.#pending.delete(id); this.#removeAbortListener(pending); reject(error); return }
        options.onSend?.()
        return
      }
      if (this.#queue.length >= QUEUE_LIMIT) {
        this.#pending.delete(id)
        this.#removeAbortListener(pending)
        reject(new Error('Too many requests are queued while the host is unreachable.'))
        return
      }
      this.#queue.push({ id, frame, ...(options.onSend ? { onSend: options.onSend } : {}) })
    })
  }

  #open(): void {
    this.#setStatus(this.#attempt === 0 ? 'connecting' : 'reconnecting')
    const socket = new WebSocket(this.url)
    this.#socket = socket

    socket.addEventListener('open', () => {
      if (this.#socket !== socket) return
      this.#attempt = 0
      this.#setStatus('open')
      const queued = this.#queue
      this.#queue = []
      for (const entry of queued) {
        try { socket.send(entry.frame) }
        catch (error) {
          const pending = this.#pending.get(entry.id)
          if (pending) { this.#pending.delete(entry.id); this.#removeAbortListener(pending); pending.reject(error instanceof Error ? error : new Error(String(error))) }
          continue
        }
        entry.onSend?.()
      }
    })

    socket.addEventListener('message', (event) => {
      if (this.#socket !== socket) return
      let message: HostToClient
      try {
        message = JSON.parse(String(event.data)) as HostToClient
      } catch {
        return
      }
      if (isNotification(message)) {
        if (message.method === 'session/removed') {
          try {
            message = { ...message, params: parseSessionRemovedParams(message.params) }
          } catch {
            return
          }
        }
        if (message.method === 'event') this.handlers.onEvent(message.params.runtime, message.params.event, message.params.transcriptFence)
        this.handlers.onNotification(message)
        return
      }
      const pending = this.#pending.get(message.id)
      if (!pending) return
      this.#pending.delete(message.id)
      this.#removeAbortListener(pending)
      if (message.ok) {
        pending.resolve(message.result)
      } else {
        try {
          pending.reject(rejectionFor(message.error))
        } catch {
          pending.reject(
            Object.assign(new Error(String(message.error?.message ?? 'Request failed')), {
              code: message.error?.code,
            }),
          )
        }
      }
    })

    socket.addEventListener('close', () => {
      if (this.#socket !== socket) return
      this.#socket = null
      if (this.#closed) return
      // In-flight requests cannot be answered by a socket that is gone; failing
      // them is better than leaving spinners forever.
      const pending = [...this.#pending]
      const unsent = new Set(this.#queue.map(entry => entry.id))
      this.#pending.clear()
      this.#queue = []
      for (const [id, entry] of pending) {
        this.#removeAbortListener(entry)
        // One that went out may have been done, though its answer never came.
        entry.reject(Object.assign(new Error('The connection to HarnessDesk was lost.'), unsent.has(id) ? {} : { unanswered: true }))
      }
      this.#scheduleReconnect()
    })

    socket.addEventListener('error', () => socket.close())
  }

  #scheduleReconnect(): void {
    this.#attempt += 1
    const backoff = Math.min(300 * 2 ** (this.#attempt - 1), MAX_BACKOFF_MS)
    this.#setStatus('reconnecting')
    this.#reconnectTimer = window.setTimeout(() => this.#open(), backoff)
  }

  #removeAbortListener(pending: Pending): void {
    if (pending.signal && pending.abort) pending.signal.removeEventListener('abort', pending.abort)
    const release = pending.release
    pending.release = undefined
    release?.()
  }

  #setStatus(status: ConnectionStatus): void {
    if (this.#status === status) return
    this.#status = status
    this.handlers.onStatus(status)
  }
}

/**
 * A failed request as something a caller can both show and act on.
 *
 * The sentence is what a banner needs. The code is what a *choice* needs: a
 * conversation that is open elsewhere can still be copied, and the only way
 * for the interface to know it is looking at that failure rather than any
 * other is a name the host put on it. Reading English to decide would break
 * the first time either sentence was improved.
 */
export const rejectionFor = (error: WireError): Error =>
  Object.assign(new Error(sentenceOf(error)), {
    code: error.code,
    // A list the interface draws a way out from, when the failure has one (a seating's refusal).
    ...(error.data !== undefined ? { data: error.data } : {}),
  })

/**
 * A failed request as one sentence.
 *
 * The host sends the message and, when the agent gave one, the detail behind
 * it. A banner reading "Internal error" is not something a user can act on;
 * the same banner ending in why it failed is.
 */
export const sentenceOf = (error: WireError): string => {
  const message = typeof error?.message === 'string' ? error.message : 'Request failed'
  const details = detailWords(error?.details)
  if (!details || details === message) return message
  // The detail can open with the message's own words: print them once.
  if (details.startsWith(`${message} (`)) return details
  return `${message} — ${details}`
}

/**
 * The named fields of an error object cut short in transit: an agent's detail
 * is truncated after its JSON is written, so it no longer parses. Its readable
 * string fields are kept and the rest of the fragment is dropped.
 */
const salvaged = (text: string): Record<string, string> => {
  const fields: Record<string, string> = {}
  const named = new Set(['message', 'errorName', 'name', 'code', 'reason'])
  // Walk the fragment's own level only, as JSON.parse would: a nested object's fields are not the error's.
  let depth = 0, at = 0, key: string | null = null
  const stringAt = (from: number): [string, number] | null => {
    let end = from + 1
    while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
    if (end >= text.length) return null
    try { return [JSON.parse(text.slice(from, end + 1)) as string, end + 1] } catch { return null }
  }
  while (at < text.length) {
    const char = text[at]!
    if (char === '"') {
      const read = stringAt(at)
      if (!read) break
      const [value, next] = read
      at = next
      while (text[at] === ' ' || text[at] === '\n' || text[at] === '\t' || text[at] === '\r') at++
      if (depth === 1 && key === null && text[at] === ':') { key = value; at++; continue }
      if (depth === 1 && key !== null && named.has(key) && !(key in fields)) fields[key] = value
      key = null
      continue
    }
    if (char === '{' || char === '[') depth++
    else if (char === '}' || char === ']') depth--
    else if (char === ',') { if (depth === 1) key = null }
    // A value that is not a string (a number, true, null) ends this key at its own level.
    else if (depth === 1 && key !== null && !/\s/.test(char)) key = null
    at++
  }
  return fields
}

const wordOf = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''

/**
 * The readable part of an error's detail. An agent's error object reaches the
 * host as JSON text; people get its message and name, never the braces.
 */
const detailWords = (details: unknown): string => {
  if (typeof details === 'number' || typeof details === 'boolean') return String(details)
  let value: unknown = details
  if (typeof details === 'string') {
    const text = details.trim()
    if (!text.startsWith('{')) return text
    // Text that only opens with a brace, and holds no JSON field, is prose: kept as it is.
    try { value = JSON.parse(text) } catch { if (!/"\s*:/.test(text)) return text; value = salvaged(text) }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const fields = value as Record<string, unknown>
  const said = wordOf(fields.message)
  const named = wordOf(fields.errorName) || wordOf(fields.name)
  const code = wordOf(fields.code)
  const reason = wordOf(fields.reason)
  const lead = said || reason
  const tags = [named, code].filter((tag, at, all) => tag && tag !== lead && all.indexOf(tag) === at)
  if (!lead) return tags.join(', ')
  const body = said && reason && reason !== said ? `${said}: ${reason}` : lead
  return tags.length > 0 ? `${body} (${tags.join(', ')})` : body
}

/**
 * Builds the socket URL from the page URL.
 *
 * The host hands the renderer its token as a query parameter at load time; the
 * desktop shell does the same when it creates the window.
 */
export const transportUrl = (): string => {
  const page = new URL(window.location.href)
  const token = page.searchParams.get('token') ?? ''
  const protocol = page.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${page.host}/ws?token=${encodeURIComponent(token)}`
}

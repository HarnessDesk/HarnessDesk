import { request as httpsRequest } from 'node:https'
import type { MessagesTransport } from '@harnessdesk/lead'

/** What a send that failed proves about itself, for the host alone. */
export type LeadTransportFailure = 'unreachable' | 'timeout'
/** Errors a connection gives before it exists: the name did not resolve, or nothing answered at the address. */
const CONNECT_FAILURES: ReadonlySet<string> = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL', 'ETIMEDOUT'])
/**
 * What a transport error means. `unreachable`: the request was never handed to the network in full (`sent` is false)
 * and the system itself said no connection was made, so nothing left the machine. `timeout`: the time ran out,
 * whether or not the request had gone, so its billing is unknown. Anything else is null, unknown cause and unknown
 * billing: a reset, an abort (even one before the connection), an unreadable answer. Only the system's own word that
 * there was no connection is taken as proof; this host's clock and its aborts are not.
 */
export const leadTransportFailure = (code: string | undefined, sent: boolean, timedOut: boolean): LeadTransportFailure | null =>
  !sent && !timedOut && code !== undefined && CONNECT_FAILURES.has(code) ? 'unreachable' : timedOut || code === 'ETIMEDOUT' ? 'timeout' : null
/**
 * The errors a provider gives before it runs a request, by status and by the kind its own error object names: the
 * request did not validate, the key was not accepted or not permitted, the model was not found, the body was too
 * large, or the service was limiting or shedding load. Nothing else is on the list. A server error or a timeout (500,
 * 504), and a 408 or 409, can follow a request that was run and billed, so they are never read as unprocessed here.
 */
const REFUSED_BEFORE_PROCESSING: Readonly<Record<number, string>> = Object.freeze({
  400: 'invalid_request_error', 401: 'authentication_error', 403: 'permission_error', 404: 'not_found_error',
  413: 'request_too_large', 429: 'rate_limit_error', 529: 'overloaded_error',
})
/**
 * Whether a provider's answer proves the request was not processed: its status and the kind in its own error object
 * are a pair on the list above, and it reports no usage. A status alone proves nothing (a gateway's page, a cut
 * body), nor does a kind under another status, nor anything a 2xx carries.
 */
export const leadProviderProcessing = (status: number, decoded: unknown): 'not-started' | undefined => {
  if (!Object.hasOwn(REFUSED_BEFORE_PROCESSING, status) || decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) return undefined
  const { type, error, usage } = decoded as { type?: unknown; error?: unknown; usage?: unknown }
  return type === 'error' && error !== null && typeof error === 'object' && (error as { type?: unknown }).type === REFUSED_BEFORE_PROCESSING[status] && usage === undefined ? 'not-started' : undefined
}

/** Host-only fixed Messages destination. Redirects are returned, never followed. */
export const leadProviderTransport: MessagesTransport = {
  send: request => new Promise((resolve, reject) => {
    // `sent`: the whole request was handed to the operating system. Before that, a connection error means nothing left.
    let sent = false, timedOut = false
    const failed = (error?: unknown) => {
      const deadline = request.signal.aborted && (request.signal.reason as { name?: unknown } | undefined)?.name === 'TimeoutError'
      const kind = leadTransportFailure((error as { code?: string } | undefined)?.code, sent, timedOut || deadline)
      return Object.assign(new Error('lead-provider-failed'), kind ? { leadTransport: kind } : {})
    }
    const outgoing = httpsRequest({ hostname: 'api.anthropic.com', path: '/v1/messages', method: 'POST', headers: request.headers,
      signal: request.signal, timeout: 30_000 }, response => {
      const chunks: Uint8Array[] = []; let bytes = 0
      response.on('data', (chunk: Uint8Array) => {
        bytes += chunk.length
        if (bytes > request.maxResponseBytes) { outgoing.destroy(failed()); return }
        chunks.push(chunk)
      })
      response.once('error', () => reject(failed()))
      response.once('end', () => {
        const status = response.statusCode ?? 0, retryAfter = response.headers['retry-after']
        // Whether the request was processed is read from the answer by `leadProviderProcessing`, never from the status.
        resolve({ status, body: Buffer.concat(chunks).toString('utf8'), ...(typeof retryAfter === 'string' ? { retryAfter } : {}) })
      })
    })
    outgoing.once('finish', () => { sent = true })
    outgoing.once('timeout', () => { timedOut = true; outgoing.destroy(failed()) })
    outgoing.once('error', error => reject(failed(error)))
    outgoing.end(request.body)
  }),
}

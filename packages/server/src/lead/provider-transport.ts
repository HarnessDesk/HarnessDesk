import { request as httpsRequest } from 'node:https'
import type { MessagesTransport } from '@harnessdesk/lead'

/** What a send that failed proves about itself, for the host alone. */
export type LeadTransportFailure = 'unreachable' | 'timeout'
/** Errors a connection gives before it exists: the name did not resolve, or nothing answered at the address. */
const CONNECT_FAILURES: ReadonlySet<string> = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EADDRNOTAVAIL', 'ETIMEDOUT'])
/**
 * What a transport error means. `unreachable`: the request was never handed to the network in full (`sent` is false)
 * and the error is a connection that was never made, or the time ran out while still connecting, so nothing left the
 * machine. `timeout`: the request went out and no answer came in time, so its billing is unknown. Anything else (a
 * reset mid-flight, an unreadable answer) is null: unknown cause, unknown billing.
 */
export const leadTransportFailure = (code: string | undefined, sent: boolean, timedOut: boolean): LeadTransportFailure | null =>
  !sent && (timedOut || code !== undefined && CONNECT_FAILURES.has(code)) ? 'unreachable' : timedOut || code === 'ETIMEDOUT' ? 'timeout' : null
/**
 * Whether a provider's answer proves the request was not processed. An error status answered with the provider's own
 * error object, and no usage, is one: the provider bills the usage a completed message reports, and an error reports
 * none. A status alone proves nothing (a gateway's page, a cut body), and neither does anything a 2xx carries.
 */
export const leadProviderProcessing = (status: number, decoded: unknown): 'not-started' | undefined => {
  if (status < 400 || status > 599 || decoded === null || typeof decoded !== 'object' || Array.isArray(decoded)) return undefined
  const { type, error, usage } = decoded as { type?: unknown; error?: unknown; usage?: unknown }
  return type === 'error' && error !== null && typeof error === 'object' && typeof (error as { type?: unknown }).type === 'string' && usage === undefined ? 'not-started' : undefined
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
        resolve({ status, body: Buffer.concat(chunks).toString('utf8'), ...(typeof retryAfter === 'string' ? { retryAfter } : {}),
          ...(status === 429 || status === 529 ? { processing: 'not-started' as const } : {}) })
      })
    })
    outgoing.once('finish', () => { sent = true })
    outgoing.once('timeout', () => { timedOut = true; outgoing.destroy(failed()) })
    outgoing.once('error', error => reject(failed(error)))
    outgoing.end(request.body)
  }),
}

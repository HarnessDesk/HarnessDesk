import type { HttpTransport } from '@harnessdesk/cordis-host'

/** One request, as the service got it: what the host added to it is there too. */
export interface ServiceRequest {
  /** The host it was sent to, with its port when the address names one. */
  readonly service: string
  readonly method: string
  readonly url: string
  /** Its headers, their names in lowercase. */
  readonly headers: Readonly<Record<string, string>>
  readonly body: Buffer
  /** Whether it was stopped, by the job's Stop or its own deadline, before the service answered. */
  readonly stopped: boolean
}

/** What a scripted service answers. Left out: 200, and nothing in the body. */
export interface ServiceReply {
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  /** The body, as text or bytes. */
  readonly body?: string | Uint8Array
  /** The body as JSON, sent as `application/json`. In place of `body`. */
  readonly json?: unknown
}

/**
 * How a service answers: always the same, or from what it was asked. `stopped`
 * aborts when the plugin's request does, for a service that takes its time. A
 * function that answers `undefined` did not expect the request, which then
 * fails and is listed in `Kit.unexpectedRequests`.
 */
export type ServiceScript = ServiceReply | ((request: ServiceRequest, stopped: AbortSignal) => ServiceReply | undefined | Promise<ServiceReply | undefined>)

/** This machine's own addresses: a server the test started itself answers those. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

const responseOf = (reply: ServiceReply): Response => {
  const headers = new Headers(reply.headers)
  if (reply.json !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json')
  const body = reply.json !== undefined ? JSON.stringify(reply.json) : reply.body
  return new Response(body === undefined ? null : body as NonNullable<ConstructorParameters<typeof Response>[0]>, { status: reply.status ?? 200, headers })
}

/**
 * The services a plugin's requests reach, in place of the network. A request
 * gets here only once the host has allowed it: past the plugin's network
 * grant, with the secret it asked for already added, and for a redirect once
 * more for each hop. One to a host the test gave no script is refused rather
 * than sent, except to this machine.
 */
export class Services {
  readonly requests: ServiceRequest[] = []
  readonly unexpected: ServiceRequest[] = []
  readonly #scripts = new Map<string, ServiceScript>()

  constructor(scripts: Readonly<Record<string, ServiceScript>> = {}) {
    for (const [host, script] of Object.entries(scripts)) this.set(host, script)
  }

  set(host: string, script: ServiceScript): void {
    const named = URL.canParse(`https://${host}`) ? new URL(`https://${host}`) : null
    if (!named || named.href !== `https://${named.host}/` || named.host !== host.toLowerCase()) {
      throw new Error(`A service is named by its host, such as api.acme.dev or api.acme.dev:8443, and ${JSON.stringify(host)} is not one.`)
    }
    this.#scripts.set(named.host, script)
  }

  readonly send: HttpTransport = async (url, init) => {
    // Read as fetch reads it, so a request fetch refuses is refused here too.
    const request = new Request(url, init)
    const { host, hostname, origin, pathname } = new URL(request.url)
    const script = this.#scripts.get(host)
    if (script === undefined && LOOPBACK.has(hostname)) return fetch(url, init)
    // The signal the desk holds: the request's own follows it only until memory is next cleared.
    const signal = init.signal ?? request.signal
    signal.throwIfAborted()
    const got = {
      service: host,
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: Buffer.from(await request.arrayBuffer()),
      stopped: false,
    }
    this.requests.push(got)
    const unexpected = (reason: string): Error => {
      this.unexpected.push(got)
      return new Error(reason)
    }
    if (script === undefined) throw unexpected(`Nothing in this test answers for ${host}: give the kit a service of that name.`)
    const reply = await new Promise<ServiceReply | undefined>((resolve, reject) => {
      const stop = (): void => {
        got.stopped = true
        reject(signal.reason)
      }
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
      Promise.resolve()
        .then(() => typeof script === 'function' ? script(got, signal) : script)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', stop))
    })
    if (reply === undefined) throw unexpected(`Nothing is scripted for ${request.method} ${origin}${pathname}.`)
    return responseOf(reply)
  }
}

/** Sends one request of a plugin's, as `fetch` does. */
export type HttpTransport = (url: string | URL, init: RequestInit) => Promise<Response>

const network: HttpTransport = (url, init) => fetch(url, init)
let transport = network

/**
 * Who answers plugins' requests: the network, unless a test kit put services
 * of its own here. It is asked only after every check, for each hop of a
 * redirect again, and what it answers is read as an answer from the network
 * is. The host's own, one per process; null puts the network back.
 */
export const setHttpTransport = (next: HttpTransport | null): void => {
  transport = next ?? network
}

/** Sends a request a plugin was allowed, whoever answers it. */
export const sendHttp: HttpTransport = (url, init) => transport(url, init)

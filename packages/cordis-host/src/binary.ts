import { assertSecretsProposal, redactBytes, type HttpAuth } from './secrets.js'
import { capabilityBroker, exchange, seenHeaders, type BinaryCall, type OutgoingRequest } from './capabilities.js'
import { defineProposal, notNamedSentence } from './proposals.js'
import type { RegisteredPlugin } from './runtime.js'

/**
 * `ctx.binary`: a request whose body, answer or both are bytes.
 *
 * `ctx.http.fetch` carries text, so an image to upload or a clip to fetch
 * went through a program instead. This is the same request — the same
 * `network` grant, the same redirects, signing, time limit and Stop — with
 * bytes at either end, up to a limit each way.
 */
export const BINARY_PROPOSAL = 'binary'

/** The most bytes one request sends, or an answer may hold. */
export const BINARY_BYTES_LIMIT = 64 * 1024 * 1024

export interface BinaryRequestInit {
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  /** What to send, up to 64 MB. Set `content-type` yourself. */
  readonly body?: Uint8Array | string
  readonly timeoutMs?: number
  /** Sign the request with a declared secret, as on `ctx.http.fetch`. It needs the `secrets` proposal too. */
  readonly auth?: HttpAuth
  /** Refuse an answer longer than this. 64 MB, the most there is, when left out. */
  readonly maxBytes?: number
}

export interface BinaryResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly bytes: Uint8Array
}

export interface BinaryApi {
  /**
   * Sends a request to a host the manifest names, and answers with the bytes.
   * An answer past the limit is refused and its connection closed; ask for a
   * larger file in parts, with a `range` header.
   */
  fetch(url: string, init?: BinaryRequestInit): Promise<BinaryResponse>
}

const tooLong = (limit: number): Error => new Error(`The answer is longer than ${limit} bytes, the most this request takes.`)

/** The answer's bytes, read no further than the limit whatever its headers say. */
const readUpTo = async (response: Response, limit: number): Promise<Uint8Array> => {
  // A HEAD is told a length and sent nothing.
  if (!response.body) return new Uint8Array(0)
  if (Number(response.headers.get('content-length')) > limit && !response.headers.has('content-encoding')) {
    await response.body.cancel()
    throw tooLong(limit)
  }
  const parts: Uint8Array[] = []
  let length = 0
  // Leaving the loop by a throw cancels the stream, which closes the connection.
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    length += part.byteLength
    if (length > limit) throw tooLong(limit)
    parts.push(part)
  }
  return new Uint8Array(Buffer.concat(parts, length))
}

const checkLimits = (init: BinaryRequestInit | OutgoingRequest, maxBytes: number | undefined): number => {
  if (init.body !== undefined && typeof init.body !== 'string' && !(init.body instanceof Uint8Array)) throw new Error('A body is a Uint8Array or text.')
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > BINARY_BYTES_LIMIT)) {
    throw new Error('maxBytes is a number of bytes, at most 64 MB.')
  }
  if (init.body !== undefined && Buffer.byteLength(init.body) > BINARY_BYTES_LIMIT) throw new Error('One request sends at most 64 MB.')
  return maxBytes ?? BINARY_BYTES_LIMIT
}

/** The host's side, for a built-in here and for a plugin's process in the parent that serves its calls. */
export const binaryFetch = async (owner: RegisteredPlugin, url: string, init: OutgoingRequest & { readonly maxBytes?: number } = {}, stopped?: AbortSignal): Promise<BinaryResponse> => {
  if (!owner.proposedApi.has(BINARY_PROPOSAL)) throw new Error(notNamedSentence(BINARY_PROPOSAL))
  const limit = checkLimits(init, init.maxBytes)
  return exchange(owner, url, init, stopped, async (response, hidden) => ({
    status: response.status, headers: seenHeaders(response, hidden), bytes: redactBytes(await readUpTo(response, limit), hidden),
  }))
}

declare module './proposals.js' {
  interface ProposedApis {
    /** Requests whose body and answer are bytes, up to 64 MB each way, under the `network` grant. */
    readonly binary: BinaryApi
  }
}

defineProposal(
  BINARY_PROPOSAL,
  'Requests whose body and answer are bytes, up to 64 MB each way.',
  (scope): BinaryApi => ({
    async fetch(url, init = {}) {
      const owner = scope.registered
      if (init.auth !== undefined) assertSecretsProposal(owner)
      const broker = capabilityBroker()
      if (!broker) return binaryFetch(owner, url, init)
      checkLimits(init, init.maxBytes)
      const { body, ...rest } = init
      const call: BinaryCall = {
        ...rest,
        ...(body === undefined ? {} : typeof body === 'string' ? { body } : { body: Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('base64'), encoding: 'base64' as const }),
      }
      const answer = await broker.call({ kind: 'binary', url, init: call }) as { status: number; headers: Record<string, string>; bytes: string }
      return { status: answer.status, headers: answer.headers, bytes: new Uint8Array(Buffer.from(answer.bytes, 'base64')) }
    },
  }),
)

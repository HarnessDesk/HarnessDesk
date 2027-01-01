import { phoneJson } from './phone-json.js'
import { CloseCode, HEARTBEAT_PING, HEARTBEAT_PONG, RelayHeaders, RelayLimits, RelayToDesk, decodeDeskFrame, encodeDeskFrame } from '@harnessdesk/contract'
import WebSocket from 'ws'
import type { EndpointTransport } from './endpoint.js'
import { PHONE_SEND_BYTES, PHONE_SEND_FRAMES, SendBudget } from './send-budget.js'

/** What the account hands the relay for one connection. The desk key stays with the account: it only signs. */
export interface RelayCredentials {
  /** The relay's origin as the account service gave it, `wss://…`. */
  readonly url: string
  /** The desk's id on the account, which names its room. */
  readonly deskId: string
  readonly token: string
  /** Signs the relay's challenge with the desk key. Nothing else can be signed through it. */
  prove(challenge: string): Promise<string>
}

/**
 * Thrown by `credentials` when the account names no relay this desk can use. That is the account's answer rather than
 * a failure, so the link stops at `unavailable` instead of retrying against an account that will keep giving it.
 */
export class RelayUnavailableError extends Error {
  override readonly name = 'RelayUnavailableError'
}

/** One phone on the relay, as the phone link sees it. */
export interface RelayAttachment {
  receive(frame: Uint8Array): void
  gone(): void
}

/**
 * What the window shows beside Reachable from your phone. `connecting` covers the first few failures too, so a Mac
 * waking up or changing networks does not flash a warning; `unreachable` is the warning. `off` is a link that was not
 * started, or was stopped. The last three mean the desk stopped trying on purpose and will not come back until it is
 * started again; `unavailable` is the account naming no relay this desk can use.
 */
export type RelayState = 'off' | 'connecting' | 'connected' | 'unreachable' | 'replaced' | 'refused' | 'unavailable'

export interface RelayLinkOptions {
  /** Fresh asks for a new desk session rather than the saved one. Throws when the desk cannot use its account. */
  credentials(fresh: boolean): Promise<RelayCredentials>
  /** Opens one phone's encrypted session over the relay. `dev` is the device the account linked; the phone must be it. */
  attach(conn: number, dev: string, transport: EndpointTransport): RelayAttachment
  onState?(state: RelayState): void
  /**
   * The account ended phone `dev`'s link: unlinked from another device, or its account gone. The relay says so by
   * letting a connected phone go with `REVOKED`, by naming the phone (`revoked`, connected or not), or both; this is
   * said once for each revocation however many of those arrive. Nothing tells the desk otherwise, so this is when the
   * account's list of phones is worth reading again.
   */
  onPhoneRevoked?(dev: string): void
  log?(message: string, fields?: Record<string, unknown>): void
  /** For tests. */
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly random?: () => number
  readonly heartbeatMs?: number
  /** The most to wait before trying a relay that is away again (`AWAY_WAIT_MS`). */
  readonly maxBackoffMs?: number
  /** The most to wait after being turned away, by the relay or the account (`HELD_WAIT_MS`). */
  readonly maxHeldBackoffMs?: number
  readonly stableMs?: number
  readonly closeGraceMs?: number
  readonly readyMs?: number
  readonly framesPerSecond?: number
}

/** Failures in a row before the window says it cannot reach HarnessDesk. */
const QUIET_FAILURES = 3
/** Unanswered heartbeats in a row before a socket that looks open is taken for dead. */
const MISSED_HEARTBEATS = 3
const BASE_BACKOFF_MS = 1000
/**
 * The most a desk waits before it tries again a relay that is away: no answer, a timeout, an answer that it cannot
 * serve just now (5xx), a socket that dropped, a room that never said `ready`. A person who walks back to a phone
 * after the relay was gone for a minute should find the computer there again within seconds, not minutes. The wait is
 * still a random part of this, so the desks of one relay spread over it when the relay returns.
 */
export const AWAY_WAIT_MS = 15_000
/**
 * The most it waits where coming back sooner would change nothing, or would cost others something:
 *
 * - it was heard and turned away: the relay answered no (a 4xx), or let it go for what the desk itself sent (too
 *   much, too large, not a frame), or refused its token the first time;
 * - the account could not give it credentials, which is the account's trouble and not a relay that is away;
 * - its socket was let in and dropped again before it had lasted. Each such round has the relay tell every waiting
 *   phone that the computer is here and then away, so a desk on a bad line must not go round every few seconds.
 */
export const HELD_WAIT_MS = 300_000
/**
 * The most it waits after the account was asked for credentials, or may have been, and nothing came back in time.
 * The account may be busy or waking, so it is not asked again every few seconds; but nobody said no, and a desk that
 * stayed away for minutes after one slow answer would be away for no reason anyone gave. Twenty seconds, since the
 * usual cause is this computer's own internet being out behind a router that still works: the wait is a random part
 * of this, and a person back at their phone should find the computer within half a minute of the internet's return.
 * Silence only: an answer that refuses, or asks for a wait, keeps the long one.
 */
export const UNANSWERED_WAIT_MS = 20_000
/** The account service counts tries by the minute: told it has had too many, a desk waits that minute out. */
const ACCOUNT_WINDOW_MS = 60_000

/**
 * How long an answer asked the desk to wait (`Retry-After`: seconds, or a date), in milliseconds; 0 when it asked for
 * nothing it can read. Never more than the longest wait the desk has.
 */
export const retryAfterMs = (value: string | readonly string[] | null | undefined, now: number): number => {
  const said = (Array.isArray(value) ? value[0] : value as string | null | undefined)?.trim()
  if (!said) return 0
  // Seconds, or the one date form HTTP sends. Anything else is not read as a date: a loose parse finds one in "-5".
  const ms = /^\d{1,9}$/.test(said) ? Number(said) * 1000
    : /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(said) ? Date.parse(said) - now : Number.NaN
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, HELD_WAIT_MS) : 0
}

/** Why the next try waits: the relay is away, the desk was heard and held off, or the account was asked and did not answer. */
export type RelayWait = 'away' | 'held' | 'unanswered'

/** The most the try after `failures` failures in a row may wait. The wait itself is a random part of it. */
export const relayRetryCeilingMs = (failures: number, wait: RelayWait, most: { readonly away?: number; readonly held?: number } = {}): number =>
  Math.min(
    wait === 'away' ? most.away ?? AWAY_WAIT_MS : wait === 'held' ? most.held ?? HELD_WAIT_MS : Math.min(UNANSWERED_WAIT_MS, most.held ?? HELD_WAIT_MS),
    BASE_BACKOFF_MS * 2 ** Math.min(Math.max(failures, 1) - 1, 20))

/** The relay answered a request with a status that is not success. */
class RelayAnswered extends Error {
  override readonly name = 'RelayAnswered'
  /** `waitMs`: how long the answer asked the desk to wait, when it did. */
  constructor(readonly status: number, readonly waitMs = 0) { super(`relay answered ${status}`) }
  /** It heard the desk and said no, as opposed to being unable to serve just now. */
  get turnedAway(): boolean { return this.status >= 400 && this.status < 500 }
}
/** How long a socket has to stay up before its drop counts as a fresh start rather than one more failure. */
const STABLE_MS = 30_000
/** How long a second word that one phone was revoked is taken for the same revocation, told another way. */
const REVOKED_ECHO_MS = 10_000
/** How long an open socket has to say `ready` before it is taken for a room that will never let this desk in. */
const READY_MS = 15_000
/** Frames waiting for the relay's rate before the phone whose frame does not fit is let go. */
const MAX_QUEUED_FRAMES = 4096
const MAX_QUEUED_BYTES = 32 * 1024 * 1024
const MAX_SOCKET_BYTES = 2 * RelayLimits.maxFrameBytes
/** Under the relay's meter, with room for its pings and control messages on the same socket. */
const PACED_FRAMES_PER_SECOND = Math.floor(RelayLimits.framesPerSecond * 0.9)
const PACED_BURST = RelayLimits.frameBurst / 2

/** Close codes that end the relay on purpose: the window says why, and nothing retries until the person acts. */
const STOPS: ReadonlyMap<number, RelayState> = new Map([[CloseCode.REPLACED, 'replaced'], [CloseCode.REVOKED, 'refused']])

/**
 * The desk's one outbound socket to its relay room. Each phone the relay announces gets the same encrypted session
 * as a phone on the LAN, so the relay carries frames it cannot read. The socket comes back after a drop, with full
 * jitter between attempts: within seconds of a relay that was away returning, and slowly while the desk is being
 * turned away. A revoked desk, or another copy of this desk taking the room, stops it instead.
 */
export class RelayLink {
  readonly #options: RelayLinkOptions
  #state: RelayState = 'off'
  #running = false
  /** The open socket and everything that belongs to it; a late event from an older socket finds it gone. */
  #live: Live | null = null
  #timer: ReturnType<typeof setTimeout> | null = null
  /** Failed tries in a row, of either kind: what shows the desk as unreachable, and how far the short wait has climbed. */
  #failures = 0
  /**
   * Of those, the ones where the desk was heard and held off. Only these raise the long wait. A try that failed
   * because the relay was away says nothing about a relay that turns the desk away, so an outage, however long, leaves
   * the first drop after it waiting about a second, while a desk on a bad line still climbs from there.
   */
  #held = 0
  /**
   * Tries in a row where the account was asked for credentials, or may have been, and did not answer. A count of its
   * own: it raises the wait for silence and nothing else, and it starts over as soon as the account answers. An
   * account that was silent for ten minutes says nothing about a relay that holds the desk off, so the first drop
   * after it still waits about a second.
   */
  #unanswered = 0
  #refusals = 0
  #generation = 0
  /** Phones said to be revoked lately, and when: the relay may tell one revocation twice. */
  readonly #revoked = new Map<string, number>()

  constructor(options: RelayLinkOptions) { this.#options = options }

  get state(): RelayState { return this.#state }
  /** Connections the relay has open for phones right now. */
  get phones(): number { return this.#live?.phones.size ?? 0 }

  start(): void {
    if (this.#running) return
    this.#running = true
    this.#failures = 0
    this.#held = 0
    this.#unanswered = 0
    this.#refusals = 0
    this.#set('connecting')
    this.#attempt(++this.#generation)
  }

  stop(): void {
    this.#running = false
    ++this.#generation
    this.#clearTimer()
    this.#teardown(1000, 'desk stopped')
    this.#set('off')
  }

  #set(state: RelayState): void {
    if (this.#state === state) return
    this.#state = state
    this.#options.onState?.(state)
  }

  #current(generation: number): boolean { return this.#running && generation === this.#generation }

  /** One try at the socket. Anything it throws is one more failure, never a link left at connecting. */
  #attempt(generation: number): void {
    void this.#connect(generation).catch(error => {
      this.#options.log?.('relay connect failed', { error: error instanceof Error ? error.name : 'error' })
      this.#retry(generation)
    })
  }

  async #connect(generation: number): Promise<void> {
    let credentials: RelayCredentials
    let challenge: string
    try {
      credentials = await this.#options.credentials(this.#refusals > 0)
      if (!this.#current(generation)) return
      this.#unanswered = 0
    } catch (error) {
      this.#options.log?.('relay credentials failed', { error: error instanceof Error ? error.name : 'error' })
      if (error instanceof RelayUnavailableError && this.#current(generation)) {
        this.#running = false
        return this.#set('unavailable')
      }
      // The request never reached the account (`neverReached`, said by whoever asked it): this computer had no way
      // out. Nobody was asked, so asking again soon costs nobody, and it is what brings the desk back when its own
      // network does. It is a wait for something that is away, and it does not raise the long one.
      const neverReached = (error as { readonly neverReached?: unknown } | null)?.neverReached
      if (neverReached === true) return this.#retry(generation, 'away')
      // It was sent, or may have been, and nothing came back in time (`neverReached` said as false). The account may
      // be busy: it is not asked every few seconds, and the wait climbs, on a count of its own. But nobody said no,
      // so it climbs to twenty seconds and not to five minutes, and it does not raise the wait of a desk held off.
      if (neverReached === false) return this.#retry(generation, 'unanswered')
      // Otherwise the account answered and could not give them. That is the account's trouble, not a relay that is
      // away: asking it again every few seconds would wake it for nothing, so this keeps the long wait. Told it has
      // had too many tries, the desk waits out the minute the account counts by. It is an answer, so the count of
      // silent tries starts over.
      this.#unanswered = 0
      return this.#retry(generation, 'held', (error as { readonly status?: unknown } | null)?.status === 429 ? ACCOUNT_WINDOW_MS : 0)
    }
    try {
      challenge = await this.#challenge(credentials.url)
      if (!this.#current(generation)) return
    } catch (error) {
      this.#options.log?.('relay challenge failed', { error: error instanceof Error ? error.name : 'error' })
      return this.#retry(generation, error instanceof RelayAnswered && error.turnedAway ? 'held' : 'away', error instanceof RelayAnswered ? error.waitMs : 0)
    }
    let proof: string
    try { proof = await credentials.prove(challenge) } catch { return this.#retry(generation, 'held') }
    if (!this.#current(generation)) return
    // The constructor throws on a header it cannot send; that is a failed try like any other.
    const socket = new WebSocket(`${credentials.url}/v1/desk/${credentials.deskId}`, {
      headers: { authorization: `Bearer ${credentials.token}`, [RelayHeaders.challenge]: challenge, [RelayHeaders.proof]: proof },
      maxPayload: RelayLimits.maxFrameBytes + 4, handshakeTimeout: 10_000, followRedirects: false,
    })
    socket.binaryType = 'nodebuffer'
    const live = new Live(socket, this.#options.framesPerSecond ?? PACED_FRAMES_PER_SECOND)
    this.#live = live
    const end = (code: number, turnedAway = false, atLeastMs = 0) => {
      // Teardown already let this socket's phones go; only the socket still in use decides what happens next.
      if (this.#live !== live) return
      this.#live = null
      live.end()
      if (!this.#current(generation)) return
      const stop = STOPS.get(code)
      if (stop) {
        this.#options.log?.('relay stopped', { code })
        this.#running = false
        return this.#set(stop)
      }
      if (code === CloseCode.UNAUTHORIZED) return this.#refused(generation)
      // A socket that stayed up a while starts the backoff over; one that drops right after `ready` keeps climbing it.
      const lasted = live.readyAt === null ? null : Date.now() - live.readyAt
      const stable = lasted !== null && lasted >= (this.#options.stableMs ?? STABLE_MS)
      if (stable) { this.#failures = 0; this.#held = 0; this.#unanswered = 0 }
      // Heard and held off: answered no at the door, or let go for what the desk itself sent, which it would only send
      // again. And a socket that was let in and did not last: that one keeps climbing, as it always did, so a desk on
      // a bad line does not show as here and away every few seconds to everyone watching. Anything else is a relay
      // that is away: it never let the desk in, or the socket had lasted when it dropped.
      const sent = code === CloseCode.RATE_LIMITED || code === CloseCode.FRAME_TOO_LARGE || code === CloseCode.BAD_FRAME
      this.#retry(generation, turnedAway || sent || (lasted !== null && !stable) ? 'held' : 'away', atLeastMs)
    }
    // The relay answers a refused upgrade over HTTP, before there is a socket to carry a close code.
    socket.on('unexpected-response', (_request, response) => {
      const status = response.statusCode ?? 0
      response.resume()
      end(status === 401 || status === 403 ? CloseCode.UNAUTHORIZED : CloseCode.UNAVAILABLE, status >= 400 && status < 500, retryAfterMs(response.headers['retry-after'], Date.now()))
      socket.terminate()
    })
    socket.on('open', () => {
      if (!this.#current(generation) || this.#live !== live) return void socket.close(1000, 'desk stopped')
      this.#startHeartbeat(live)
      // A socket that answers pings but never says `ready` would hold the link at connecting for good.
      live.readyTimer = setTimeout(() => {
        if (live.readyAt !== null || this.#live !== live) return
        this.#options.log?.('relay never said ready')
        live.socket.terminate()
      }, this.#options.readyMs ?? READY_MS)
      live.readyTimer.unref()
    })
    socket.on('message', (data, isBinary) => {
      if (this.#live !== live || !this.#current(generation)) return
      live.missed = 0
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)
      if (isBinary) return this.#frame(live, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      this.#control(live, bytes.toString('utf8'))
    })
    socket.on('close', code => end(code))
    socket.on('error', () => end(CloseCode.PEER_DROPPED))
  }

  /** A fresh session once; a second refusal in a row means the account does not let this desk in, and it stops. */
  #refused(generation: number): void {
    if (!this.#current(generation)) return
    this.#refusals++
    if (this.#refusals >= 2) {
      this.#running = false
      return this.#set('refused')
    }
    this.#retry(generation, 'held')
  }

  async #challenge(relay: string): Promise<string> {
    const url = new URL('/v1/challenge', relay.replace(/^ws/, 'http'))
    const response = await (this.#options.fetch ?? fetch)(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new RelayAnswered(response.status, retryAfterMs(response.headers.get('retry-after'), Date.now()))
    const body = await response.json() as { challenge?: unknown }
    if (typeof body?.challenge !== 'string' || !/^[A-Za-z0-9_-]{40,64}$/.test(body.challenge)) throw new Error('relay challenge was not understood')
    return body.challenge
  }

  /** `atLeastMs`: a wait the other side asked for (`Retry-After`, the account's minute). It is obeyed over the random one. */
  #retry(generation: number, wait: RelayWait = 'away', atLeastMs = 0): void {
    if (!this.#current(generation)) return
    this.#failures++
    if (wait === 'held') this.#held++
    if (wait === 'unanswered') this.#unanswered++
    this.#set(this.#failures > QUIET_FAILURES ? 'unreachable' : 'connecting')
    const ceiling = relayRetryCeilingMs(wait === 'away' ? this.#failures : wait === 'held' ? this.#held : this.#unanswered, wait, { away: this.#options.maxBackoffMs, held: this.#options.maxHeldBackoffMs })
    const delay = Math.max(Math.min(atLeastMs, HELD_WAIT_MS), Math.floor((this.#options.random ?? Math.random)() * ceiling))
    this.#options.log?.('relay tries again', { wait, failures: this.#failures, held: this.#held, unanswered: this.#unanswered, ms: delay })
    this.#clearTimer()
    this.#timer = setTimeout(() => { this.#timer = null; this.#attempt(generation) }, delay)
    this.#timer.unref()
  }

  #control(live: Live, text: string): void {
    if (text === HEARTBEAT_PONG) return
    let message: RelayToDesk
    try {
      const parsed = RelayToDesk.safeParse(JSON.parse(text))
      if (!parsed.success) return void this.#options.log?.('relay sent a message this desk does not know')
      message = parsed.data
    } catch { return void this.#options.log?.('relay sent text that is not JSON') }
    if (message.t === 'ready') {
      this.#refusals = 0
      live.readyAt = Date.now()
      live.maxPhones = Math.max(1, Math.min(message.maxPhones, RelayLimits.maxPhonesPerDesk))
      live.maxFrame = Math.max(1024, Math.min(message.maxFrame, RelayLimits.maxFrameBytes))
      return this.#set('connected')
    }
    if (message.t === 'gone') {
      // A phone this desk closed itself is no longer attached; whoever waits for its socket to end hears it here.
      live.left(message.conn)
      const phone = live.phones.get(message.conn)
      const dev = live.devices.get(message.conn)
      live.phones.delete(message.conn)
      live.devices.delete(message.conn)
      live.forget(message.conn)
      phone?.gone()
      // Only a phone still attached counts: one this desk let go itself, such as a phone removed here and refused with
      // the same code, went because of something the desk already knows.
      if (phone && dev !== undefined && message.code === CloseCode.REVOKED) this.#phoneRevoked(dev)
      return
    }
    // A phone's link ended, whether or not it is connected; the relay lets a connected one go on its own.
    if (message.t === 'revoked') return this.#phoneRevoked(message.dev)
    const conn = message.conn
    if (live.phones.has(conn)) return
    if (live.phones.size >= live.maxPhones) return live.closePhone(conn, CloseCode.RATE_LIMITED, 'too many phones')
    // The phone link may refuse while it attaches, before there is an attachment to hold; the relay is told either way.
    let closed = false
    // The desk's own close follows what it already sent, so a sealed refusal still reaches the phone ahead of it; a
    // phone let go for sending too much loses what is still waiting.
    const close = (code: number, reason: string, dropQueued = false) => {
      if (closed) return
      closed = true
      const phone = live.phones.get(conn)
      live.phones.delete(conn)
      live.devices.delete(conn)
      if (dropQueued) live.forget(conn)
      live.closePhoneAfterSends(conn, code, reason)
      phone?.gone()
    }
    const transport: EndpointTransport = {
      send: bytes => {
        if (closed || this.#live !== live) return
        // The relay closes the whole desk socket over a frame larger than it allows, so only this phone is let go.
        if (bytes.length + 4 > live.maxFrame) return close(CloseCode.FRAME_TOO_LARGE, 'message too large', true)
        if (!live.send(conn, encodeDeskFrame(conn, bytes))) close(CloseCode.RATE_LIMITED, 'too much to send', true)
      },
      close: (code, reason) => close(code, reason, code === CloseCode.RATE_LIMITED),
      // The relay says `gone` for a phone's socket once it has ended, the desk's own close included.
      gone: () => new Promise<void>(resolve => { if (this.#live !== live) resolve(); else live.leaving(conn, resolve) }),
      // Every phone on this socket shares its pacing, so what waits for any of them is ahead of this phone's next frame.
      pressure: () => live.pressure(),
      maxFrameBytes: () => live.maxFrame - 4,
    }
    const attachment = this.#options.attach(conn, message.dev, transport)
    if (!closed) { live.phones.set(conn, attachment); live.devices.set(conn, message.dev) }
  }

  /** Says once that phone `dev`'s link was revoked, however many ways the relay tells it. */
  #phoneRevoked(dev: string): void {
    const now = (this.#options.now ?? Date.now)()
    for (const [seen, at] of this.#revoked) if (now - at >= REVOKED_ECHO_MS || now < at) this.#revoked.delete(seen)
    if (this.#revoked.has(dev)) return
    this.#revoked.set(dev, now)
    this.#options.onPhoneRevoked?.(dev)
  }

  #frame(live: Live, bytes: Uint8Array): void {
    const frame = decodeDeskFrame(bytes as Uint8Array<ArrayBuffer>)
    // A frame for a phone that has gone was in flight when it went; the relay has already been told.
    if (frame) live.phones.get(frame.conn)?.receive(frame.payload)
  }

  /**
   * The relay answers `ping` itself. A socket that stops answering is probed again rather than torn down at the first
   * silence, so one lost frame on a flaky network does not drop every phone.
   */
  #startHeartbeat(live: Live): void {
    live.missed = 0
    live.heartbeat = setInterval(() => {
      if (live.socket.readyState !== WebSocket.OPEN) return
      if (live.missed >= MISSED_HEARTBEATS) {
        this.#options.log?.('relay stopped answering')
        live.socket.terminate()
        return
      }
      live.missed++
      live.sendControl(HEARTBEAT_PING)
    }, this.#options.heartbeatMs ?? 20_000)
    live.heartbeat.unref()
  }

  #teardown(code: number, reason: string): void {
    const live = this.#live
    this.#live = null
    if (!live) return
    live.end()
    try { live.socket.close(code, reason) } catch { live.socket.terminate() }
    // A socket whose peer has gone can wait a long time for its close frame; this one is finished either way.
    setTimeout(() => live.socket.terminate(), this.#options.closeGraceMs ?? 5000).unref()
  }

  #clearTimer(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
  }
}

/** One relay socket: its phones, its heartbeat, its limits and its send pacing, all ended together. */
class Live {
  readonly phones = new Map<number, RelayAttachment>()
  /** The device each attached phone signed in as. */
  readonly devices = new Map<number, string>()
  heartbeat: ReturnType<typeof setInterval> | null = null
  readyTimer: ReturnType<typeof setTimeout> | null = null
  missed = 0
  readyAt: number | null = null
  maxPhones: number = RelayLimits.maxPhonesPerDesk
  maxFrame: number = RelayLimits.maxFrameBytes
  readonly #queue: ({ conn: number; frame: Uint8Array } | { conn: number; close: { code: number; reason: string } })[] = []
  readonly #queueBudget = new SendBudget(MAX_QUEUED_BYTES, MAX_QUEUED_FRAMES)
  readonly #phoneBudget = new Map<number, SendBudget>()
  #queuedBytes = 0
  /** Who waits to hear that a phone's socket has ended at the relay, by its connection. */
  readonly #leaving = new Map<number, (() => void)[]>()
  #tokens: number
  #filled = Date.now()
  #drain: ReturnType<typeof setTimeout> | null = null

  constructor(readonly socket: WebSocket, private readonly perSecond: number) { this.#tokens = PACED_BURST }

  /**
   * The relay meters each socket, and a desk over its rate loses the socket and every phone on it. Frames past the
   * rate wait here, in order, so a resume or a long reply arrives late rather than ending the connection.
   */
  send(conn: number, frame: Uint8Array): boolean {
    if (this.#queue.length === 0 && this.#hasRoom(frame) && this.#take()) { this.socket.send(frame); return true }
    if (!this.#queueBudget.take(frame.byteLength)) return false
    let budget = this.#phoneBudget.get(conn)
    if (!budget) this.#phoneBudget.set(conn, budget = new SendBudget(PHONE_SEND_BYTES, PHONE_SEND_FRAMES))
    if (!budget.take(frame.byteLength)) {
      this.#queueBudget.release(frame.byteLength)
      return false
    }
    this.#queue.push({ conn, frame })
    this.#queuedBytes += frame.byteLength
    this.#schedule()
    return true
  }

  /** Bytes waiting to go out on this socket: paced here, and buffered by the socket. */
  pressure(): number { return this.#queuedBytes + this.socket.bufferedAmount }

  /** Closes a phone once the frames already queued for it have gone out, in their order. */
  closePhoneAfterSends(conn: number, code: number, reason: string): void {
    if (!this.#queue.some(queued => queued.conn === conn)) return this.closePhone(conn, code, reason)
    this.#queue.push({ conn, close: { code, reason } })
  }

  /** A phone that has gone sends nothing more. */
  forget(conn: number): void {
    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const entry = this.#queue[i]!
      if (entry.conn !== conn) continue
      if ('frame' in entry) { this.#queueBudget.release(entry.frame.byteLength); this.#queuedBytes -= entry.frame.byteLength }
      this.#queue.splice(i, 1)
    }
    this.#phoneBudget.delete(conn)
  }

  /** Waits for the relay's word that this phone's socket has ended; a relay socket that ends first ends the wait too. */
  leaving(conn: number, heard: () => void): void {
    if (this.socket.readyState !== WebSocket.OPEN) return heard()
    this.#leaving.set(conn, [...(this.#leaving.get(conn) ?? []), heard])
  }

  left(conn: number): void {
    const waiting = this.#leaving.get(conn)
    this.#leaving.delete(conn)
    for (const heard of waiting ?? []) heard()
  }

  /** Control messages are not metered by frame count; they go straight out. */
  closePhone(conn: number, code: number, reason: string): void {
    if (this.socket.readyState !== WebSocket.OPEN) return
    const bounded = code >= 4000 && code <= 4999 ? code : CloseCode.PEER_DROPPED
    this.sendControl(phoneJson({ t: 'close', conn, code: bounded, reason: reason.slice(0, 120) }))
    this.#phoneBudget.delete(conn)
  }

  sendControl(text: string): void {
    if (this.socket.readyState !== WebSocket.OPEN) return
    // Leave room for close and heartbeat frames, including when data is paced.
    if (this.socket.bufferedAmount + Buffer.byteLength(text) > MAX_SOCKET_BYTES + 64 * 1024) {
      this.socket.terminate()
      return
    }
    this.socket.send(text)
  }

  end(): void {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    if (this.readyTimer) clearTimeout(this.readyTimer)
    this.readyTimer = null
    if (this.#drain) clearTimeout(this.#drain)
    this.#drain = null
    this.#queue.length = 0
    this.#queuedBytes = 0
    this.#phoneBudget.clear()
    const phones = [...this.phones.values()]
    this.phones.clear()
    this.devices.clear()
    for (const phone of phones) phone.gone()
    for (const conn of [...this.#leaving.keys()]) this.left(conn)
  }

  #take(): boolean {
    const now = Date.now()
    // A clock stepped back refills nothing rather than owing frames for the time it went back.
    this.#tokens = Math.min(PACED_BURST, this.#tokens + Math.max(0, now - this.#filled) * this.perSecond / 1000)
    this.#filled = now
    if (this.#tokens < 1) return false
    this.#tokens--
    return true
  }

  #hasRoom(frame: Uint8Array): boolean {
    return this.socket.readyState === WebSocket.OPEN && this.socket.bufferedAmount + frame.byteLength <= MAX_SOCKET_BYTES
  }

  #schedule(): void {
    if (this.#drain) return
    this.#drain = setTimeout(() => {
      this.#drain = null
      while (this.#queue.length > 0) {
        const next = this.#queue[0]!
        if ('close' in next) { this.#queue.shift(); this.closePhone(next.conn, next.close.code, next.close.reason); continue }
        if (!this.#hasRoom(next.frame) || !this.#take()) break
        this.#queue.shift()
        this.#queueBudget.release(next.frame.byteLength)
        this.#queuedBytes -= next.frame.byteLength
        this.#phoneBudget.get(next.conn)?.release(next.frame.byteLength)
        this.socket.send(next.frame)
      }
      if (this.#queue.length > 0) this.#schedule()
    }, Math.max(this.socket.bufferedAmount > 0 ? 25 : 0, Math.ceil(1000 / this.perSecond)))
    this.#drain.unref()
  }
}

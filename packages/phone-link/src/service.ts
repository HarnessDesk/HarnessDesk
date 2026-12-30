import { randomUUID } from 'node:crypto'
import { hostname, networkInterfaces } from 'node:os'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CloseCode, encodePairingOffer, type PairingOffer } from '@harnessdesk/contract'
import { b64u } from '@harnessdesk/crypto'
import { WebSocketServer, type WebSocket } from 'ws'
import { deskPlatform, PhoneEndpoint, surfaceOf, type DeviceSurfaces, type EndpointTransport, type Enrollment, type PhonePolicy } from './endpoint.js'
import { PHONE_REFUSALS_COUNTED, PHONE_REFUSAL_TTL_MS, type PhoneRefusalReason } from '@harnessdesk/protocol'
import { PHONE_SEND_BYTES } from './send-budget.js'
import { loadOrCreateDeskIdentity, type DeskIdentity } from './identity.js'
import { DeviceRegistry, kindOf, tiersOnAllow, type Device, type DeviceKind, type PhoneTier } from './registry.js'
import type { RelayAttachment } from './relay.js'
import { EventRing } from './ring.js'

export interface PhoneLinkOptions {
  /** Where the desk key and the device list live. */
  readonly dir: string
  readonly policy: PhonePolicy
  readonly call: (method: string, params: unknown, device: Device) => Promise<unknown>
  /** What this device's own earlier request came to, where a call is about to be refused (`EndpointDeps.earlier`). */
  readonly earlier?: (method: string, params: unknown, device: Device) => Promise<{ readonly answer: unknown } | null>
  /** The table of each kind of device that is not a phone (`DeviceSurface`). A kind with none can ask for nothing. */
  readonly surfaces?: DeviceSurfaces
  /** The interface to listen on. The default reaches the local network; `127.0.0.1` keeps it on this machine. */
  readonly host?: string
  /** 0 picks a free port. */
  readonly port?: number
  /** The name a phone shows for this desk. */
  readonly name?: string | (() => string)
  /** Put `127.0.0.1` in the pairing code, for a simulator on this machine. */
  readonly includeLoopback?: boolean
  readonly now?: () => number
  /** How long "Allow this phone?" waits for a person before it counts as no. */
  readonly confirmTimeoutMs?: number
  readonly maxSockets?: number
  /** How long removing a phone waits for its words to go out and for its socket to end; the endpoint's own by default. */
  readonly removedMs?: { readonly say?: number; readonly gone?: number }
  readonly log?: (message: string, fields?: Record<string, unknown>) => void
  /** Node's name for the platform this desk runs on, told to phones as a word they have; `process.platform` by default. */
  readonly platform?: string
}

export interface PendingEnrollment extends Omit<Enrollment, 'codeExpiresAt'> {
  readonly id: string
  readonly requestedAt: number
  /**
   * Set while the phone is not there to be let in: `away`, it may still come back to this question; `full`, the same, but
   * the desk has the most devices it allows, so it would be turned away; `gone`, it may not come back.
   */
  readonly left?: 'away' | 'full' | 'gone'
}

/** A question at the desk, and the link its phone waits on now. */
interface Asked extends Omit<PendingEnrollment, 'left'> {
  readonly codeExpiresAt: number
  link: { readonly endpoint: PhoneEndpoint; answer(tiers: readonly PhoneTier[] | null): void } | null
  gone: boolean
  /** Ends the wait, set once: a phone that comes back gets no more time. */
  readonly timer: ReturnType<typeof setTimeout>
  /** While the phone is away: ends the wait when its code expires, if that comes first. */
  codeTimer: ReturnType<typeof setTimeout> | null
}

/** How a phone is reaching this desk right now: on the same network, or through the account's relay. */
export type PhoneRoute = 'nearby' | 'account'

/** What the account adds to a pairing code so a phone away from this network can still pair. */
export interface AccountOffer {
  readonly invite: string
  /** The account service's origin. */
  readonly api: string
  /** The relay's origin. */
  readonly relay: string
  /** Epoch milliseconds: the invite's own expiry, which can come before the code's. */
  readonly expiresAt: number
}

export interface PairingCode {
  /** Names the code to the window, as `usedCodes()` lists it; not its secret. */
  readonly id: string
  readonly url: string
  readonly offer: PairingOffer
  readonly expiresAt: number
}

/** `codes`: a phone used a pairing code, or a new code replaced a live one. */
export type PhoneLinkChange = 'devices' | 'pending' | 'codes' | 'refusals'
/** Why the desk closed a phone's connection: the desk itself went away, or the person switched Mobile off on it. */
export type PhoneLinkCloseReason = 'desk-closed' | 'mobile-off'

/** A turned-away connection, as the desk keeps it for a few minutes. It holds no code, key or address. */
export interface PhoneRefusal {
  readonly reason: PhoneRefusalReason
  readonly at: number
  readonly name: string | null
}
/** How many refusals are kept, and for how long. */
export const REFUSALS_KEPT = 5
const REFUSAL_NAME_CHARS = 40
/**
 * Untrusted text from a phone: composed to NFC first (decomposed Vietnamese and the like come out whole), then control,
 * format (this also splits ZWJ emoji, which is accepted) and surrogate characters out, any run of more than two combining
 * marks cut to two (real scripts keep theirs; stacked-mark noise does not), double-quote marks turned into apostrophes so the name cannot close the quotes it is shown in, runs
 * of space folded, cut short.
 */
const cleanName = (name: string | null): string | null => {
  if (name === null) return null
  const text = [...name.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').replace(/(\p{Mn}{2})\p{Mn}+/gu, '$1').replace(/["“”„‟«»]/gu, "'").replace(/\s+/g, ' ').trim()].slice(0, REFUSAL_NAME_CHARS).join('').trim()
  return text === '' ? null : text
}

const PATH = '/phone'
const FAILURES_PER_MINUTE = 10
/** How often the desk looks for browsers that stayed away too long. */
const UNUSED_EVERY_MS = 6 * 60 * 60 * 1000
/** Remotes whose refusals are counted at once; the oldest goes first past it. */
const MAX_FAILURE_REMOTES = 1024

/**
 * The LAN half of the phone link. It listens for phones, runs each through the encrypted session, and keeps
 * the person in the loop for anything new: a phone that shows a valid pairing code still waits for "Allow this
 * phone?". Nothing here depends on the cloud.
 */
export class PhoneLinkService {
  #closed = false
  #closeReason: PhoneLinkCloseReason | null = null
  readonly #draining = new Set<Promise<void>>()
  readonly #endpoints = new Set<PhoneEndpoint>()
  readonly #sockets = new Map<PhoneEndpoint, WebSocket>()
  readonly #routes = new Map<PhoneEndpoint, PhoneRoute>()
  readonly #pressure = new Map<PhoneEndpoint, () => number>()
  /** When each endpoint signed in, in order, so the latest connection of a phone is the one it is reached on. */
  readonly #signedIn = new Map<PhoneEndpoint, number>()
  #signIns = 0
  readonly #pending = new Map<string, Asked>()
  /** The latest pairing code made, by id. */
  #latestCode: string | null = null
  readonly #listeners = new Set<(change: PhoneLinkChange) => void>()
  readonly #failures = new Map<string, { count: number; resetAt: number }>()
  #refusals: PhoneRefusal[] = []
  /** When each refusal the cap pushed off the list was made. */
  #dropped: number[] = []
  #refusalTimer: ReturnType<typeof setTimeout> | null = null
  #unusedTimer: ReturnType<typeof setInterval> | null = null

  private constructor(
    readonly identity: DeskIdentity,
    readonly registry: DeviceRegistry,
    readonly ring: EventRing,
    private readonly wss: WebSocketServer,
    readonly port: number,
    private readonly options: PhoneLinkOptions,
  ) {}

  static async start(options: PhoneLinkOptions): Promise<PhoneLinkService> {
    const identity = await loadOrCreateDeskIdentity(options.dir)
    const registry = await DeviceRegistry.open(join(options.dir, 'phone-devices.json'))
    const ring = new EventRing()
    // A paired phone remembers the port, so a desk asked for any port goes back to its last one when it is free.
    const saved = join(options.dir, 'phone-port.json')
    const last = options.port ? null : await readFile(saved, 'utf8').then(text => {
      const port: unknown = (JSON.parse(text) as { port?: unknown } | null)?.port
      return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536 ? port : null
    }).catch(() => null)
    const listen = async (port: number): Promise<WebSocketServer> => {
      const wss = new WebSocketServer({ host: options.host ?? '0.0.0.0', port, path: PATH, maxPayload: 1_048_576 })
      await new Promise<void>((resolve, reject) => { wss.once('listening', resolve); wss.once('error', error => { wss.close(); reject(error) }) })
      return wss
    }
    const wss = last && Number.isInteger(last) && last > 0 && last < 65536
      ? await listen(last).catch(() => listen(0)) : await listen(options.port ?? 0)
    const address = wss.address()
    if (typeof address !== 'object' || address === null) throw new Error('The phone link did not bind to a port.')
    // A chosen port is kept as well: a desk opened next without one stays where its phones look for it.
    if (address.port !== last) {
      try {
        const temporary = `${saved}.${process.pid}.${randomUUID()}.tmp`
        await writeFile(temporary, JSON.stringify({ port: address.port }), { mode: 0o600 })
        await rename(temporary, saved)
      } catch (error) { wss.close(); throw error }
    }
    const service = new PhoneLinkService(identity, registry, ring, wss, address.port, options)
    wss.on('connection', (socket, request) => service.#accept(socket, request.socket.remoteAddress ?? 'unknown'))
    // A browser that signs in is held to this as it does; this is for the row of one that is still away.
    await service.restUnused()
    if (!service.#closed) service.#unusedTimer = setInterval(() => void service.restUnused(), UNUSED_EVERY_MS).unref()
    return service
  }

  get deskId(): string { return this.identity.id }
  get deskPub(): string { return this.identity.pub }
  get name(): string { return (typeof this.options.name === 'function' ? this.options.name() : this.options.name) ?? hostname() }
  #now(): number { return (this.options.now ?? Date.now)() }
  #platform(): { platform?: NonNullable<ReturnType<typeof deskPlatform>> } {
    const platform = deskPlatform(this.options.platform ?? process.platform)
    return platform ? { platform } : {}
  }

  onChange(listener: (change: PhoneLinkChange) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  devices(): readonly Device[] { return this.registry.list() }
  pending(): readonly PendingEnrollment[] { return [...this.#pending.values()].map(({ link, gone, timer: _timer, codeTimer: _codeTimer, codeExpiresAt: _expiresAt, ...request }) =>
    ({ ...request, ...(link ? {} : { left: gone ? 'gone' as const : this.registry.full ? 'full' as const : 'away' as const }) })) }
  /** Connections the desk turned away in the last ten minutes, newest first (at most five). Gone once a phone pairs. */
  refusals(): readonly PhoneRefusal[] {
    const now = this.#now()
    return this.#refusals.filter(entry => now - entry.at < PHONE_REFUSAL_TTL_MS)
  }
  /** How many refusals the cap pushed off the list within the last ten minutes. */
  refusalsMore(): number {
    const now = this.#now()
    return this.#dropped.filter(at => now - at < PHONE_REFUSAL_TTL_MS).length
  }
  /** Records one turned-away attempt: for the endpoints, and for tests that cannot make a thousand sockets. */
  recordRefusal(reason: PhoneRefusalReason, name: string | null): void {
    // A sealed service records and announces nothing.
    if (this.#closed) return
    const now = this.#now(), clean = cleanName(name)
    // One line per kind and name: a phone that retries moves its line up rather than filling the list.
    const next = [{ reason, at: now, name: clean }, ...this.refusals().filter(entry => entry.reason !== reason || entry.name !== clean)]
    this.#dropped = [...this.#dropped.filter(at => now - at < PHONE_REFUSAL_TTL_MS), ...next.slice(REFUSALS_KEPT).map(entry => entry.at)].slice(-PHONE_REFUSALS_COUNTED)
    this.#refusals = next.slice(0, REFUSALS_KEPT)
    this.#armRefusals()
    this.#changed('refusals')
  }
  #armRefusals(): void {
    if (this.#refusalTimer) clearTimeout(this.#refusalTimer)
    this.#refusalTimer = null
    // Whichever is due first: the oldest line kept or the oldest attempt only counted.
    const dues = [this.#refusals[this.#refusals.length - 1]?.at, ...this.#dropped].filter((at): at is number => at !== undefined)
    if (dues.length === 0 || this.#closed) return
    const oldest = { at: dues.reduce((least, at) => Math.min(least, at)) }
    this.#refusalTimer = setTimeout(() => {
      this.#refusalTimer = null
      this.#refusals = [...this.refusals()]
      this.#dropped = this.#dropped.filter(at => this.#now() - at < PHONE_REFUSAL_TTL_MS)
      this.#armRefusals()
      this.#changed('refusals')
    }, Math.max(1, oldest.at + PHONE_REFUSAL_TTL_MS - this.#now()) + 50)
    this.#refusalTimer.unref?.()
  }
  /** The latest pairing codes a phone has used, by id, oldest first. A code is used once a phone shows it, before "Allow this phone?". */
  usedCodes(): readonly string[] { return this.registry.usedOffers }
  /** The latest pairing codes a newer code retired, by id, oldest first. Such a code pairs nothing from then on. */
  replacedCodes(): readonly string[] { return this.registry.replacedOffers }

  /** The addresses a phone on the same network can reach this desk at. */
  lanAddresses(): { host: string; port: number }[] {
    if (this.options.host === '127.0.0.1') return [{ host: this.options.host, port: this.port }]
    const hosts: string[] = []
    for (const list of Object.values(networkInterfaces())) {
      for (const entry of list ?? []) if (entry.family === 'IPv4' && !entry.internal) hosts.push(entry.address)
    }
    if (this.options.includeLoopback === true) hosts.push('127.0.0.1')
    return hosts.slice(0, 8).map(host => ({ host, port: this.port }))
  }

  /**
   * A new pairing code: single-use, short-lived, carrying the desk's public key for the phone to pin. With an account
   * offer it also carries a one-time invite, so a phone away from this network can pair through the relay; the phone
   * still has to show the code's secret, and the person still answers "Allow this phone?".
   */
  createPairingCode(ttlSeconds = 600, account?: AccountOffer, kind: DeviceKind = 'phone'): PairingCode {
    // Only a phone has a way in but the relay: any other kind's code is made only with the account's invite, and names no address here.
    if (kind !== 'phone' && !account) throw new Error('A code for a device that is not a phone needs the account’s invite.')
    // The desk holds the secret no longer than the code says, so a code past the invite's end is refused here too.
    const now = this.#now()
    const deadline = account ? Math.min(now + ttlSeconds * 1000, account.expiresAt) : now + ttlSeconds * 1000
    const issued = this.registry.issueOffer(Math.max(0, Math.floor(deadline / 1000) * 1000 - now), now, kind)
    const expiresAt = issued.expiresAt
    this.#latestCode = issued.id
    if (issued.replaced > 0) this.#changed('codes')
    // "It is gone, make a new code" has been answered.
    for (const [id, request] of this.#pending) if (request.gone) this.#settle(id, null)
    // The kind is written on every code, a phone's included: a code with none comes from a desk older than kinds.
    // An assistant's code is read by the service that holds its key, which is told no computer's name.
    const offer: PairingOffer = {
      v: 1, kind, deskPub: this.identity.pub, name: (kind === 'assistant' ? '' : this.name.slice(0, 80)) || 'Desk', enroll: b64u(issued.secret),
      ...(account ? { invite: account.invite, api: account.api, relay: account.relay } : {}),
      ...(kind === 'phone' ? { lan: this.lanAddresses() } : {}), exp: Math.floor(expiresAt / 1000),
    }
    return { id: issued.id, url: encodePairingOffer(offer), offer, expiresAt }
  }

  /** The way in through the account was closed: a code for a device that has no other pairs nothing from now on. */
  retireAccountCodes(): void {
    if (this.registry.retireOffers(kind => kind !== 'phone')) this.#changed('codes')
  }

  /**
   * The connection a phone has now: the open session it signed in on last. A phone that came back on a new connection
   * is reached there, never on one that has not noticed yet that it is gone.
   */
  #current(deviceId: string): PhoneEndpoint | null {
    let found: PhoneEndpoint | null = null
    let order = -1
    for (const endpoint of this.#endpoints) {
      if (!endpoint.open || endpoint.device?.id !== deviceId) continue
      const at = this.#signedIn.get(endpoint) ?? -1
      if (at > order) { found = endpoint; order = at }
    }
    return found
  }

  /**
   * One media frame for a phone, on the connection it has now. False when it was not taken (no connection, or that
   * connection is behind): the frame is dropped, and the session stays as it was.
   */
  sendMedia(deviceId: string, body: Uint8Array): boolean {
    if (this.#closed) return false
    return this.#current(deviceId)?.sendMedia(body) ?? false
  }

  /** What the phone's current connection holds that has not gone out yet, and how it is connected; null without one. */
  connection(deviceId: string): { readonly route: PhoneRoute; readonly pressure: number } | null {
    const endpoint = this.#current(deviceId)
    if (!endpoint) return null
    const route = this.#routes.get(endpoint)
    const pressure = this.#pressure.get(endpoint)
    if (!route || !pressure) return null
    return { route, pressure: pressure() }
  }

  /** How a paired phone is connected now, or null when it is not. The same network wins over the relay. */
  routeOf(deviceId: string): PhoneRoute | null {
    let found: PhoneRoute | null = null
    for (const [endpoint, route] of this.#routes) {
      if (!endpoint.open || endpoint.device?.id !== deviceId) continue
      if (route === 'nearby') return route
      found = route
    }
    return found
  }

  /**
   * One phone the relay has announced. It runs the same encrypted session as a phone on this network, and must prove
   * the key the account linked; the relay carries its frames and can read none of them.
   */
  attachRelay(conn: number, dev: string, transport: EndpointTransport): RelayAttachment {
    if (this.#closed) {
      transport.close(1001, this.#closeReason ?? 'desk-closed')
      return { receive: () => {}, gone: () => {} }
    }
    const remote = `relay:${dev}`
    const failures = this.#failures.get(remote)
    if (failures && failures.resetAt > this.#now() && failures.count >= FAILURES_PER_MINUTE) {
      transport.close(CloseCode.RATE_LIMITED, 'too many attempts')
      return { receive: () => {}, gone: () => {} }
    }
    const endpoint = this.#endpoint(remote, transport, 'account', dev)
    return {
      receive: frame => void endpoint.receive(frame),
      gone: () => this.#gone(endpoint),
    }
  }

  /**
   * Answer "Allow this phone?". An id that is no longer waiting is ignored. The person's defaults are a phone's alone:
   * a device of another kind is let in to read, with what was ticked beside it as far as its kind goes. A phone that is
   * away is not let in, and its question stays (`PendingEnrollment.left`).
   */
  allow(id: string, tiers?: readonly PhoneTier[]): boolean {
    const request = this.#pending.get(id)
    if (!request?.link) return false
    const { kind } = request
    return this.#settle(id, tiersOnAllow(kind, tiers ?? (kind === 'phone' ? this.options.policy.defaultTiers : [])))
  }
  deny(id: string): boolean { return this.#settle(id, null) }

  async setTiers(deviceId: string, tiers: readonly PhoneTier[]): Promise<boolean> {
    const device = await this.registry.setTiers(deviceId, tiers)
    if (device) this.#changed('devices')
    return device !== null
  }

  /** When a device last said anything on a connection it has now; null without one. */
  #heardAt(deviceId: string): number | null {
    let at: number | null = null
    for (const endpoint of this.#endpoints) {
      if (!endpoint.open || endpoint.device?.id !== deviceId) continue
      const heard = endpoint.heardAt(this.#now())
      if (heard !== null) at = Math.max(at ?? 0, heard)
    }
    return at
  }

  /** Turns off the switches of a browser that has not connected for thirty days (`BROWSER_UNUSED_MS`). */
  async restUnused(): Promise<void> {
    try {
      if (await this.registry.restUnused(this.#now(), id => this.#heardAt(id))) this.#changed('devices')
    } catch (error) { this.options.log?.('unused browsers not checked', { error: error instanceof Error ? error.name : 'error' }) }
  }

  /** One tier on or off, against what is kept at that moment. */
  async turnTier(deviceId: string, tier: PhoneTier, on: boolean): Promise<boolean> {
    const device = await this.registry.turnTier(deviceId, tier, on, this.#now(), this.#heardAt(deviceId))
    if (device) this.#changed('devices')
    return device !== null
  }

  /** The person agreed, at the desk, to today's words for a device they let in under older ones: it may read, and no more. */
  async agree(deviceId: string): Promise<boolean> {
    const held = this.registry.get(deviceId)
    const agreement = held ? surfaceOf(this.options.surfaces, held)?.agreement : undefined
    if (!held || agreement === undefined) return false
    const device = await this.registry.agree(deviceId, agreement)
    if (device) this.#changed('devices')
    return device !== null
  }

  /**
   * Forget a phone and end its sessions now. Each is told that it was removed before its socket closes, and this
   * returns once they were: what the caller does next (the account's own unlink, which ends the phone's way through
   * the relay) then comes after the desk's words, never before them.
   */
  async revoke(deviceId: string): Promise<boolean> {
    const device = await this.registry.revoke(deviceId, this.#now())
    if (!device) return false
    const told = Promise.all([...this.#endpoints].filter(endpoint => endpoint.device?.id === deviceId).map(endpoint => endpoint.removed()))
    this.#changed('devices')
    await told
    return true
  }

  /** Number an event and hand it to every phone that may hear it. */
  publish(topic: string, data: unknown): void {
    const event = this.ring.append(topic, data)
    for (const endpoint of this.#endpoints) endpoint.deliver(event)
  }

  /**
   * Whether a phone that is signed in right now may hear a topic, so a producer that is costly to run can wait until
   * somebody is there to read it.
   */
  listening(topic: string): boolean {
    return [...this.#endpoints].some(endpoint => {
      const device = endpoint.device !== null && endpoint.open ? this.registry.get(endpoint.device.id) : null
      if (!device) return false
      // Each kind hears its own table's topics.
      const topics = kindOf(device) === 'phone' ? this.options.policy.topics : surfaceOf(this.options.surfaces, device)?.topics
      const tier = topics && Object.hasOwn(topics, topic) ? topics[topic] : undefined
      return tier !== undefined && device.tiers.includes(tier)
    })
  }

  /**
   * Stop admission immediately, even while already-admitted controls still drain. `reason` is the close reason a
   * phone on this network receives: `mobile-off` when the person switched Mobile off on the computer, so the phone
   * can say so instead of taking the computer for asleep; `desk-closed` for everything else. A phone that does not
   * read the reason behaves as it always did.
   */
  seal(reason: PhoneLinkCloseReason = 'desk-closed'): void {
    // The first reason given stands: a close that follows a seal does not rename it.
    this.#closeReason ??= reason
    this.#closed = true
    if (this.#refusalTimer) { clearTimeout(this.#refusalTimer); this.#refusalTimer = null }
    if (this.#unusedTimer) { clearInterval(this.#unusedTimer); this.#unusedTimer = null }
    for (const id of [...this.#pending.keys()]) this.#settle(id, null)
    for (const socket of this.wss.clients) socket.close(1001, this.#closeReason)
    for (const endpoint of [...this.#endpoints]) this.#gone(endpoint)
  }

  async close(reason: PhoneLinkCloseReason = 'desk-closed'): Promise<void> {
    this.seal(reason)
    await new Promise<void>((resolve, reject) => this.wss.close(error => {
      if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING' && error.message !== 'The server is not running') reject(error)
      else resolve()
    }))
    while (this.#draining.size) await Promise.allSettled([...this.#draining])
    await this.registry.idle()
  }

  #accept(socket: WebSocket, remote: string): void {
    if (this.#closed) return void socket.close(1001, this.#closeReason ?? 'desk-closed')
    const limit = this.options.maxSockets ?? 16
    if (this.#sockets.size >= limit) return void socket.close(CloseCode.RATE_LIMITED, 'busy')
    const failures = this.#failures.get(remote)
    if (failures && failures.resetAt > this.#now() && failures.count >= FAILURES_PER_MINUTE) return void socket.close(CloseCode.RATE_LIMITED, 'too many attempts')
    const endpoint = this.#endpoint(remote, {
      send: bytes => {
        if (socket.readyState !== socket.OPEN || socket.bufferedAmount + bytes.byteLength > PHONE_SEND_BYTES) return false
        socket.send(bytes)
      },
      close: (code, reason) => { try { socket.close(code, reason) } catch { socket.terminate() } },
      pressure: () => socket.bufferedAmount,
      gone: () => new Promise<void>(resolve => { if (socket.readyState === socket.CLOSED) resolve(); else socket.once('close', () => resolve()) }),
    }, 'nearby')
    this.#sockets.set(endpoint, socket)
    socket.on('message', (data, isBinary) => {
      if (!isBinary) return void endpoint.kick(CloseCode.BAD_FRAME, 'binary frames only')
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)
      void endpoint.receive(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    })
    const gone = () => this.#gone(endpoint)
    socket.on('close', gone)
    socket.on('error', gone)
  }

  #endpoint(remote: string, transport: EndpointTransport, route: PhoneRoute, expectDevice?: string): PhoneEndpoint {
    // A link the desk ends is over for the question at the desk at once: the far end may take long to say it has gone.
    const ending: EndpointTransport = { ...transport, close: (code, reason) => { transport.close(code, reason); this.#left(endpoint) } }
    const endpoint: PhoneEndpoint = new PhoneEndpoint({
      identity: this.identity, registry: this.registry, ring: this.ring, policy: this.options.policy,
      ...(this.options.surfaces ? { surfaces: this.options.surfaces } : {}),
      call: this.options.call, ...(this.options.earlier ? { earlier: this.options.earlier } : {}), now: () => this.#now(), ...(expectDevice === undefined ? {} : { expectDevice }), ...(route === 'nearby' ? { nearby: true } : {}),
      ...(this.options.removedMs ? { removedMs: this.options.removedMs } : {}),
      ...this.#platform(),
      confirm: enrollment => this.#ask(enrollment, endpoint),
      onCodeUsed: () => this.#changed('codes'),
      onPaired: device => {
        // Let in with a newer code: the question it left under an older one has its answer.
        for (const [id, request] of this.#pending) if (!request.link && request.deviceId === device.id) this.#settle(id, null)
        if (this.#refusals.length > 0) { this.#refusals = []; this.#dropped = []; this.#armRefusals(); this.#changed('refusals') }
        this.#changed('devices')
      },
      onRefused: ({ reason, name }) => this.recordRefusal(reason, name),
      onFailure: reason => { this.#noteFailure(remote); this.options.log?.('phone link refused', { reason, route }) },
      onAuthenticated: device => {
        this.#signedIn.set(endpoint, ++this.#signIns)
        this.options.log?.('phone signed in', { device: device.id, route })
        this.#changed('devices')
      },
    }, ending)
    this.#endpoints.add(endpoint)
    this.#routes.set(endpoint, route)
    if (transport.pressure) this.#pressure.set(endpoint, () => transport.pressure!())
    return endpoint
  }

  #gone(endpoint: PhoneEndpoint): void {
    if (!this.#endpoints.delete(endpoint)) return
    const signedIn = endpoint.device !== null
    endpoint.dispose()
    this.#left(endpoint)
    const draining = endpoint.idle()
    this.#draining.add(draining)
    void draining.finally(() => this.#draining.delete(draining)).catch(() => {})
    this.#sockets.delete(endpoint)
    this.#routes.delete(endpoint)
    this.#pressure.delete(endpoint)
    this.#signedIn.delete(endpoint)
    // The window shows how each phone is connected, so a phone leaving is a change too.
    if (!signedIn) return
    this.#changed('devices')
    // "Last seen" is when the phone left, not when it signed in: a phone connected for an hour was seen an hour later.
    // Another connection of the same phone that is still open says it is connected, whatever this one writes.
    // A browser left when it last said something: what its switches count from is never the moment the desk noticed.
    const id = endpoint.device!.id, held = this.registry.get(id)
    // As the desk closes too, or the hours since it was last written down would be missing from a browser's thirty days.
    if (!held || (this.#closed && kindOf(held) !== 'browser')) return
    const saved = kindOf(held) === 'browser' ? this.registry.left(id, endpoint.heardAt(this.#now()) ?? 0, this.#now()) : this.registry.touch(id, this.#now())
    void saved.then(() => this.#changed('devices'), error => {
      this.options.log?.('phone last seen not saved', { error: error instanceof Error ? error.name : 'error' })
    })
  }

  #noteFailure(remote: string): void {
    const now = this.#now()
    const current = this.#failures.get(remote)
    if (!current || current.resetAt <= now) {
      // Remotes are whatever the network or the relay names, so the count is pruned rather than left to grow.
      if (this.#failures.size >= MAX_FAILURE_REMOTES) {
        for (const [key, entry] of this.#failures) if (entry.resetAt <= now) this.#failures.delete(key)
        if (this.#failures.size >= MAX_FAILURE_REMOTES) this.#failures.delete(this.#failures.keys().next().value!)
      }
      this.#failures.set(remote, { count: 1, resetAt: now + 60_000 })
    } else current.count++
  }

  #ask(enrollment: Enrollment, endpoint: PhoneEndpoint): Promise<readonly PhoneTier[] | null> {
    return new Promise(resolve => {
      const link = { endpoint, answer: resolve }
      // The same phone back with its code (`DeviceRegistry.redeemOffer`) takes its place in the question it left. A link
      // it still had is the older one, and is closed.
      const waiting = [...this.#pending.values()].find(one => one.code === enrollment.code)
      if (waiting) {
        const older = waiting.link
        if (waiting.codeTimer) clearTimeout(waiting.codeTimer)
        waiting.link = link
        waiting.codeTimer = null
        older?.endpoint.kick(CloseCode.REPLACED, 'this phone came back on a new connection')
        older?.answer(null)
      } else {
        const id = randomUUID()
        const timer = setTimeout(() => this.#ranOut(id), this.options.confirmTimeoutMs ?? 120_000)
        timer.unref()
        this.#pending.set(id, { ...enrollment, id, requestedAt: this.#now(), link, gone: false, timer, codeTimer: null })
      }
      this.#changed('pending')
    })
  }

  /**
   * A link ended before the person answered, so nobody can be let in on it. A phone may come back to the question while
   * it stands and its code lasts. Any other kind's question goes with its link.
   */
  #left(endpoint: PhoneEndpoint): void {
    for (const [id, request] of this.#pending) {
      if (request.link?.endpoint !== endpoint) continue
      if (request.kind !== 'phone') { this.#settle(id, null); continue }
      const { link } = request
      request.link = null
      link.answer(null)
      const codeLeft = request.codeExpiresAt - this.#now()
      if (codeLeft <= 0) { this.#ranOut(id); continue }
      request.codeTimer = setTimeout(() => this.#ranOut(id), codeLeft)
      request.codeTimer.unref()
      this.#changed('pending')
    }
  }

  /**
   * Nobody answered in time. A phone that is there is turned away, as by a no. One that is away cannot come back any
   * more: the desk says so and offers a new code, unless a newer one has been made already.
   */
  #ranOut(id: string): void {
    const request = this.#pending.get(id)
    if (!request) return
    this.registry.endWait(request.code, true)
    if (request.link || request.code !== this.#latestCode) return void this.#settle(id, null)
    clearTimeout(request.timer)
    if (request.codeTimer) clearTimeout(request.codeTimer)
    request.gone = true
    this.#changed('pending')
  }

  #settle(id: string, tiers: readonly PhoneTier[] | null): boolean {
    const request = this.#pending.get(id)
    if (!request) return false
    this.#pending.delete(id)
    clearTimeout(request.timer)
    if (request.codeTimer) clearTimeout(request.codeTimer)
    this.registry.endWait(request.code)
    request.link?.answer(tiers)
    this.#changed('pending')
    return true
  }

  #changed(change: PhoneLinkChange): void {
    for (const listener of this.#listeners) {
      try { listener(change) } catch (error) { this.options.log?.('phone link listener failed', { error: String(error) }) }
    }
  }
}

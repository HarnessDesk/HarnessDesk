import { phoneJson } from './phone-json.js'
import type { PhoneRefusalReason } from '@harnessdesk/protocol'
import { FirstPhoneMessage, PhoneToDesk, CloseCode, type DeskPlatform, type RefusalReason } from '@harnessdesk/contract'
import {
  E2eeError, HELLO_LENGTH, FRAME_HELLO, KIND_MEDIA, acceptHandshake, b64u, fromB64u, generatePushKey, handshakeDeviceMessage, handshakeEnrollMessage,
  idFromPub, utf8, verifyEd25519, type Session,
} from '@harnessdesk/crypto'
import type { DeskIdentity } from './identity.js'
import { BROWSER_UNUSED_MS, DeviceKindConflict, cappedTiers, kindOf, tiersOnAllow, type Device, type DeviceKind, type DeviceRegistry, type PhoneTier } from './registry.js'
import type { EventRing, RingEvent } from './ring.js'
import { PHONE_SEND_BYTES, PHONE_SEND_FRAMES, SendBudget } from './send-budget.js'

/** What a phone may ask for and hear, each with the tier it takes. The desk decides this, never the cloud. */
export interface PhonePolicy {
  readonly methods: Readonly<Record<string, PhoneTier>>
  readonly topics: Readonly<Record<string, PhoneTier>>
  /** Tiers a phone gets when its owner allows it without choosing. */
  readonly defaultTiers: readonly PhoneTier[]
}

/**
 * What a device that is not a phone may ask for and hear. A tier is not enough to hold a kind to less: each kind has a
 * table of its own, and a call outside it is not on its surface, whatever tiers the device holds.
 */
export interface DeviceSurface {
  readonly methods: Readonly<Record<string, PhoneTier>>
  readonly topics: Readonly<Record<string, PhoneTier>>
  /**
   * An event's payload as this kind is sent it. The ring holds one payload per event, the phone's, so a narrower
   * kind's is cut from it for each connection as it is sent and again on resume. Absent: the payload as it is.
   * What it answers is a state, said once: the same again is dropped. `undefined` says nothing.
   */
  readonly event?: (topic: string, data: unknown, device: Device) => unknown
  /** The topics whose event only says that something moved: each one is news, however alike two of them read. */
  readonly signals?: ReadonlySet<string>
  /** The words a person lets this kind in under now, by number, written on a device as it is let in (`Device.agreed`). */
  readonly agreement?: number
}
/** A kind's table, or the one each device of it is held to as the desk has it now. */
export type DeviceSurfaces = Partial<Readonly<Record<DeviceKind, DeviceSurface | ((device: Pick<Device, 'agreed'>) => DeviceSurface)>>>
/** The table this device is held to, or none for a kind with no table: it can ask for nothing and hears nothing. */
export const surfaceOf = (surfaces: DeviceSurfaces | undefined, device: Pick<Device, 'kind' | 'agreed'>): DeviceSurface | undefined => {
  const surface = surfaces?.[kindOf(device)]
  return typeof surface === 'function' ? surface(device) : surface
}

export interface Enrollment {
  readonly name: string
  readonly devicePub: string
  readonly deviceId: string
  /** What the code it showed pairs, from the desk's own record of that code: never what the device said of itself. */
  readonly kind: DeviceKind
  /** The pairing code it showed, by `PairingCode.id`. */
  readonly code: string
  /** When that code expires, in epoch milliseconds. */
  readonly codeExpiresAt: number
}

export interface EndpointDeps {
  readonly identity: DeskIdentity
  readonly registry: DeviceRegistry
  readonly ring: EventRing
  readonly policy: PhonePolicy
  /** The table of each kind that is not a phone. A kind with none here can ask for nothing and hears nothing. */
  readonly surfaces?: DeviceSurfaces
  /** Runs one allowed request. Throws `PhoneCallError` to give the phone a code. */
  call(method: string, params: unknown, device: Device): Promise<unknown>
  /**
   * What the desk has written down of this very request, sent by this device before, as that call would answer it again;
   * null when it holds nothing of it. Asked only where a call at the `run` tier is about to be refused to a device that
   * may still read: its first answer can have been lost, and `run` taken back since, and a bare "not allowed" would
   * read as "it was never taken". It does nothing and starts nothing, and with null the refusal is what it always was.
   */
  earlier?(method: string, params: unknown, device: Device): Promise<{ readonly answer: unknown } | null>
  /** Asks the person at the desk. Resolves the tiers granted, or null when the answer is no. */
  confirm(enrollment: Enrollment): Promise<readonly PhoneTier[] | null>
  now(): number
  readonly handshakeMs?: number
  readonly authMs?: number
  /** How long a removal waits for its words to go out, and then for the phone's socket to end (`removed`). */
  readonly removedMs?: { readonly say?: number; readonly gone?: number }
  readonly maxInFlight?: number
  /**
   * Set for a phone on the relay: the device the account linked to this desk. A phone that proves a different key is
   * refused, so an account link is never a way in for a key the account did not name.
   */
  readonly expectDevice?: string
  /**
   * True for a connection on this network. Only a phone comes in that way: every other kind's one way in is the
   * account's relay, so ending its account link ends its reading.
   */
  readonly nearby?: boolean
  /** What this desk runs on, told to a phone as it signs in or pairs. Left out on a platform the phone has no word for. */
  readonly platform?: DeskPlatform
  onFailure?(reason: string): void
  /** A phone was turned away at sign-in for a reason the person at the desk can be told. `name` is what it claimed. */
  onRefused?(refusal: { readonly reason: PhoneRefusalReason; readonly name: string | null }): void
  onAuthenticated?(device: Device): void
  /** A phone was allowed and added to the list. */
  onPaired?(device: Device): void
  /** A phone showed a valid pairing code, which is now spent. */
  onCodeUsed?(): void
}

export interface EndpointTransport {
  /** False when this transport cannot retain another frame. */
  send(bytes: Uint8Array): void | false
  close(code: number, reason: string): void
  /**
   * Bytes this transport holds that have not gone out yet, ahead of the next frame. The media lane reads it before
   * sealing a frame; a transport without it never carries media.
   */
  pressure?(): number
  /** The largest sealed frame this transport carries without closing; 1 MiB when absent. */
  maxFrameBytes?(): number
  /**
   * Asked after `close`: resolves once the far end is known to have gone. Nearby that is the socket's own end;
   * through the relay it is the relay's word that the phone's socket ended, which comes after the phone was sent
   * what the desk had sent it. A transport without it is taken as gone the moment it is closed.
   */
  gone?(): Promise<void>
}

/** The media lane's own budget, apart from the JSON lane's: frames being sealed, and what the transport may hold. */
export const MEDIA_IN_FLIGHT_FRAMES = 8
export const MEDIA_IN_FLIGHT_BYTES = 4 * 1024 * 1024
/** A media frame is sealed only while the transport holds less than this, so the transport can always take it. */
export const MEDIA_PRESSURE_LIMIT = 4 * 1024 * 1024
/** A sealed frame is its body plus the kind byte, the frame header and the tag. */
export const SEALED_OVERHEAD = 1 + 9 + 16
const DEFAULT_MAX_FRAME = 1_048_576

/** A refusal the phone should read: a short stable code and a sentence. */
export class PhoneCallError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

type Stage = 'hello' | 'auth' | 'open' | 'closed'

/** How long a removed phone's last words may wait behind what is already on its way out, before its socket closes anyway. */
const SAY_REMOVED_MS = 1_000
/** How long a removal waits to hear that the phone's socket has ended, before what follows it goes ahead anyway. */
const REMOVED_GONE_MS = 2_000
/** What a message is replaced with when it may not be sent any more, and nothing is to be said about it. */
const UNSENT = Symbol('unsent')

/**
 * One phone's encrypted session with this desk, the same over the LAN socket and the relay.
 * The first frame is the handshake, the first message inside it proves who the phone is, and nothing else is
 * answered until it has.
 */
export class PhoneEndpoint {
  #stage: Stage = 'hello'
  #session: Session | null = null
  #device: Device | null = null
  #heardAt: number | null = null
  #queue: Promise<void> = Promise.resolve()
  #outbound: Promise<void> = Promise.resolve()
  /** Set the moment this phone is removed: nothing more is taken for it or sent to it but the words that say so. */
  #removed = false
  #timer: ReturnType<typeof setTimeout> | null = null
  #liveFrom = 0
  readonly #requests = new Set<Promise<void>>()
  #inFlight = 0
  #queuedFrames = 0
  #queuedBytes = 0
  #confirming = false
  /** What this connection was last sent on each topic that is cut for its kind, so a repeat that changes nothing for it is not sent. */
  readonly #said = new Map<string, string>()
  readonly #sendBudget = new SendBudget(PHONE_SEND_BYTES, PHONE_SEND_FRAMES)
  readonly #mediaBudget = new SendBudget(MEDIA_IN_FLIGHT_BYTES, MEDIA_IN_FLIGHT_FRAMES)

  constructor(private readonly deps: EndpointDeps, private readonly transport: EndpointTransport) {
    this.#arm(deps.handshakeMs ?? 10_000, 'no handshake')
  }

  get device(): Device | null { return this.#device }
  /** When this device last said something here, its sign-in included; null before that. */
  heardAt(now: number): number | null {
    // Heard while the clock was ahead: as long ago as can be told is now, or that time would count again once it came.
    if (this.#heardAt !== null && this.#heardAt > now) this.#heardAt = now
    return this.#heardAt
  }
  get open(): boolean { return this.#stage === 'open' }
  get closed(): boolean { return this.#stage === 'closed' }

  /** One binary frame from the phone. Frames are taken one at a time, in the order they arrived. */
  receive(frame: Uint8Array): Promise<void> {
    if (this.closed) return Promise.resolve()
    if (this.#confirming || this.#queuedFrames >= 32 || frame.byteLength > 1_048_576 - this.#queuedBytes) {
      this.#close(CloseCode.BAD_FRAME, 'frames cannot wait here')
      return Promise.resolve()
    }
    this.#queuedFrames++; this.#queuedBytes += frame.byteLength
    this.#queue = this.#queue.then(() => this.#take(frame)).catch(error => this.#fail(error)).finally(() => {
      this.#queuedFrames--; this.#queuedBytes -= frame.byteLength
    })
    return this.#queue
  }

  /** A new event for this phone, if it is signed in and allowed to hear the topic. */
  deliver(event: RingEvent): void {
    if (this.#stage !== 'open' || this.#removed || event.seq <= this.#liveFrom) return
    this.#sendEvent(event)
  }

  /**
   * One media frame (plaintext kind 0x02), outside the JSON lane's budget. False when it was not taken: the session is
   * not open, the lane is full, the frame is too large for the transport, or the transport is behind. A frame that is
   * not taken is dropped, never queued, and never a reason to close the session. Media shares the session's counter
   * with JSON, so a frame is sealed only once the transport is known to take it: a sealed frame that went missing would
   * leave the phone unable to open the next.
   */
  sendMedia(body: Uint8Array): boolean {
    const session = this.#session
    const pressure = this.transport.pressure
    if (this.#stage !== 'open' || this.#removed || !session || !pressure) return false
    const limit = Math.min(this.transport.maxFrameBytes?.() ?? DEFAULT_MAX_FRAME, DEFAULT_MAX_FRAME)
    if (body.byteLength + SEALED_OVERHEAD > limit) return false
    if (pressure.call(this.transport) + body.byteLength + SEALED_OVERHEAD > MEDIA_PRESSURE_LIMIT) return false
    if (!this.#mediaBudget.take(body.byteLength)) return false
    // Copied now: the caller may reuse its buffer before this frame's turn.
    const plain = new Uint8Array(body)
    this.#outbound = this.#outbound.then(async () => {
      if (this.closed || this.#removed) return
      // Checked again in the frame's turn, before it takes a counter: what went ahead of it may still be waiting.
      if (pressure.call(this.transport) + plain.byteLength + SEALED_OVERHEAD > MEDIA_PRESSURE_LIMIT) return
      const frame = await session.seal(plain, KIND_MEDIA)
      // Below the pressure limit, a transport takes the frame. If one ever refuses a sealed frame, the counter has a gap
      // the phone cannot open past, so the session is ended the way a refused JSON frame ends it.
      if (!this.closed && this.transport.send(frame) === false) this.#close(CloseCode.RATE_LIMITED, 'too much to send')
    }).catch(error => this.#fail(error)).finally(() => this.#mediaBudget.release(plain.byteLength))
    return true
  }

  /** End the session with a code the device understands. */
  kick(code: number, reason: string): void { this.#close(code, reason) }

  /**
   * End the session of a device the desk removed. It is told first, in the desk's own sealed words (the message a
   * removed device gets when it signs in again), and then the socket closes with the same code, 4423. A close code
   * alone is only as good as the route it came by: a relay closes a phone's socket with codes of its own, so a phone
   * that came through one cannot take 4423 for the desk's word, and could only say that it is no longer linked.
   *
   * The words go behind whatever is already on its way to the phone, for at most `SAY_REMOVED_MS`. The close does not
   * wait longer, and it comes with or without them. They are not weighed against the send budget: a phone that is
   * owed too much to take one more message is still closed as removed, not as sent too much.
   *
   * It then waits, for at most `REMOVED_GONE_MS`, until the phone's socket is known to have ended. What follows a
   * removal is the account's unlink, which makes the relay end that socket itself, with its own close and no words:
   * sent too soon it can overtake the desk's. Waiting for the end is what keeps the order, on any line.
   */
  async removed(): Promise<void> {
    if (this.closed) return
    // From here on it is served nothing: what was waiting its turn to go is dropped in that turn, before it takes a
    // counter, so the words below are the next thing the phone reads and nothing of the desk's follows a removal.
    this.#removed = true
    const session = this.#session
    const reason = this.#device && kindOf(this.#device) !== 'phone' ? 'this device was removed' : 'this phone was removed'
    const within = async (work: Promise<void>, ms: number): Promise<void> => {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); timer.unref() })])
      clearTimeout(timer)
    }
    if (this.#stage === 'open' && session) {
      const plain = utf8(phoneJson({ t: 'error', code: CloseCode.REVOKED, message: reason, reason: 'removed' }))
      const said = this.#outbound.then(async () => {
        if (this.closed) return
        const frame = await session.seal(plain)
        if (!this.closed) this.transport.send(frame)
      }).catch(() => {})
      this.#outbound = said
      await within(said, this.deps.removedMs?.say ?? SAY_REMOVED_MS)
    }
    if (this.closed) return
    this.#close(CloseCode.REVOKED, reason)
    const gone = this.transport.gone?.()
    if (gone) await within(gone.catch(() => {}), this.deps.removedMs?.gone ?? REMOVED_GONE_MS)
  }

  async idle(): Promise<void> { await this.#queue; await Promise.allSettled([...this.#requests]); await this.#outbound }

  dispose(): void {
    this.#stage = 'closed'
    this.#disarm()
  }

  async #take(frame: Uint8Array): Promise<void> {
    // Nothing more is taken from a removed device while its last words go out. The same key may be let in again
    // meanwhile, on a connection of its own, and a request that came in here must not run as that one's.
    if (this.closed || this.#removed) return
    if (this.#stage === 'hello') return this.#hello(frame)
    const session = this.#session!
    const message = await session.openJson(frame as Uint8Array<ArrayBuffer>)
    if (this.closed || this.#removed) return
    const now = this.deps.now()
    // A browser silent for that long on a connection still open is one the computer slept through. It signs in again,
    // which is where its switches are looked at, before anything it asks for here is done.
    if (this.#heardAt !== null && now - this.#heardAt >= BROWSER_UNUSED_MS && this.#device && kindOf(this.#device) === 'browser') return this.#close(CloseCode.UNAVAILABLE, 'sign in again')
    this.#heardAt = now
    if (this.#stage === 'auth') return this.#first(message)
    return this.#message(message)
  }

  async #hello(frame: Uint8Array): Promise<void> {
    if (frame.length !== HELLO_LENGTH || frame[0] !== FRAME_HELLO) throw new E2eeError('format')
    const { ready, session } = await acceptHandshake(frame as Uint8Array<ArrayBuffer>, this.deps.identity.key)
    if (this.closed) return
    this.#session = session
    this.#stage = 'auth'
    if (this.transport.send(ready) === false) return this.#close(CloseCode.RATE_LIMITED, 'too much to send')
    this.#arm(this.deps.authMs ?? 10_000, 'no sign-in')
  }

  async #first(raw: unknown): Promise<void> {
    const parsed = FirstPhoneMessage.safeParse(raw)
    if (!parsed.success) return this.#refuse(CloseCode.BAD_FRAME, 'expected auth or enroll')
    const { registry, ring } = this.deps
    const th = this.#session!.th
    if (parsed.data.t === 'auth') {
      const id = parsed.data.dev
      if (!this.#expected(id)) return this.#refuse(CloseCode.UNAUTHORIZED, 'not the phone this account linked')
      // The list keeps a removed device's id and not its kind.
      if (registry.isRevoked(id)) return this.#refuse(CloseCode.REVOKED, 'this device was removed', 'removed')
      const device = registry.get(id)
      // Kept in the file by a newer build, of a kind this one does not know: not let in, and not told it is unpaired,
      // which would have it delete a key that is still good on the build that made it.
      if (!device && registry.isUnknownKind(id)) return this.#refuse(CloseCode.UNAUTHORIZED, 'this device needs a newer HarnessDesk on the computer')
      if (!device) return this.#refuse(CloseCode.UNAUTHORIZED, 'unknown phone', 'not-paired')
      const proven = await verifyEd25519(fromB64u(device.pub), fromB64u(parsed.data.sig), handshakeDeviceMessage(th))
      if (!proven) return this.#refuse(CloseCode.UNAUTHORIZED, 'bad signature', 'unknown-key')
      const wrongWay = (one: Device) => this.deps.nearby === true && kindOf(one) !== 'phone'
      // Not told it is unpaired: its key is still good the way it is meant to come in.
      const turnAway = () => this.#refuse(CloseCode.UNAUTHORIZED, 'this device comes in through the account only')
      if (wrongWay(device)) return turnAway()
      await registry.signedIn(id, this.deps.now())
      if (this.closed) return
      const now = registry.get(id)
      // Removed while it was signing in, when there was no open session yet for the removal to tell: the answer it
      // would have had a moment later.
      if (!now) return this.#refuse(CloseCode.REVOKED, 'this device was removed', 'removed')
      // Let in again meanwhile, it is what the desk holds now, whose key is the one proven above: its kind, its tiers
      // and its push key are that pairing's, as they would be had it signed in a moment later.
      if (wrongWay(now)) return turnAway()
      this.#device = now
      this.#signedIn()
      // The push key rides every sign-in too, so a phone paired before it kept one, or one that lost it, has it again.
      await this.#send({ t: 'auth.ok', ...(this.#hears(now) ? { pushKey: now.pushKey, kid: now.kid, ...this.#platform(), epoch: ring.epoch, seq: ring.seq } : {}), ...this.#held(now) })
      return
    }
    const devicePub = fromB64u(parsed.data.devicePub)
    const proven = await verifyEd25519(devicePub, fromB64u(parsed.data.sig), handshakeEnrollMessage(th))
    if (this.closed) return
    if (!proven) return this.#refuse(CloseCode.UNAUTHORIZED, 'bad enrollment signature')
    const deviceId = await idFromPub(devicePub)
    if (this.closed) return
    // Checked before the code is spent, so a wrong key on the relay leaves the code for the right phone.
    if (!this.#expected(deviceId)) return this.#refuse(CloseCode.UNAUTHORIZED, 'not the phone this account linked')
    // What the device says it is can only get it refused: compared after the secret matches and before the code is
    // spent, so the code stays good for the right device. The person is not asked and nothing is recorded for them:
    // the code names its kind, and the app or page that read it says which it is for. The same answer meets a code
    // that is not a phone's shown on this network, and a device already paired here as another kind.
    const taken = registry.redeemOffer(parsed.data.secret, this.deps.now(), parsed.data.kind, { device: deviceId, name: parsed.data.name, ...(this.deps.nearby ? { nearby: true } : {}) })
    if (taken === 'wrong-kind') return this.#refuse(CloseCode.UNAUTHORIZED, 'pairing code not accepted', undefined, null, 'code-rejected')
    if (taken === null) {
      // Used, expired, replaced and never-issued codes read alike to the phone; the desk's own notice tells them apart.
      // A code the desk never issued records no name: the caller chose it and has shown nothing the desk can vouch for.
      const why = registry.whyNotOffered(parsed.data.secret, deviceId)
      return this.#refuse(CloseCode.UNAUTHORIZED, 'pairing code not accepted', why === 'used' ? 'code-used' : why === 'unknown' ? 'code-unknown' : 'code-expired', why === 'unknown' ? null : parsed.data.name)
    }
    if (!taken.again) this.deps.onCodeUsed?.()
    // The person is asked about one name, and that is the one the phone is kept under, whatever it calls itself since.
    const name = taken.again?.name ?? parsed.data.name
    if (registry.full) {
      // Nobody is asked about a phone turned away here, so there is no wait for it to come back to.
      if (!taken.again) registry.endWait(taken.id)
      return this.#refuse(CloseCode.UNAUTHORIZED, 'this desk has the most devices it allows', 'desk-full', name)
    }
    const kind = taken.kind
    // Waiting here is the point: the phone has shown a valid code, and a person decides whether it is theirs.
    this.#disarm()
    this.#confirming = true
    const tiers = await this.deps.confirm({ name, devicePub: parsed.data.devicePub, deviceId, kind, code: taken.id, codeExpiresAt: taken.expiresAt })
    this.#confirming = false
    if (this.closed) return
    if (tiers === null) return this.#refuse(CloseCode.UNAUTHORIZED, 'the person at the desk said no')
    const pushKey = generatePushKey()
    // What the person granted, held to what this kind may ever have.
    const agreement = kind === 'phone' ? undefined : surfaceOf(this.deps.surfaces, { kind })?.agreement
    const device: Device = {
      id: deviceId, ...(kind === 'phone' ? {} : { kind }), pub: parsed.data.devicePub, name,
      tiers: tiersOnAllow(kind, tiers), pushKey: b64u(pushKey), kid: 1,
      ...(agreement === undefined ? {} : { agreed: agreement }),
      createdAt: this.deps.now(), lastSeenAt: this.deps.now(),
    }
    try { await registry.add(device) } catch (error) {
      if (!(error instanceof DeviceKindConflict)) throw error
      // Let in as another kind while the person decided: the answer a code of the wrong kind gets, and nothing changes.
      if (!this.closed) await this.#refuse(CloseCode.UNAUTHORIZED, 'pairing code not accepted', undefined, null, 'code-rejected')
      return
    }
    // Paired from here on, also when its connection went while it was written: it can sign in again, and whoever keeps
    // the devices' account links has to hear of it now.
    this.deps.onPaired?.(device)
    if (this.closed) return
    this.#device = device
    this.#signedIn()
    await this.#send({ t: 'enroll.ok', deviceId, ...(this.#hears(device) ? { pushKey: device.pushKey, kid: device.kid, ...this.#platform(), epoch: ring.epoch, seq: ring.seq } : {}), ...this.#held(device) })
  }

  /** What the desk holds this device as, said to it as it signs in or pairs: its kind, and the tiers it has. */
  #held(device: Device): { kind: DeviceKind; tiers: PhoneTier[] } {
    return { kind: kindOf(device), tiers: cappedTiers(kindOf(device), device.tiers) }
  }

  /** The table this device is held to: the phone's for a phone, its kind's own otherwise, and none for a kind with no table. */
  #surface(device: Device): DeviceSurface | undefined {
    return kindOf(device) === 'phone' ? this.deps.policy : surfaceOf(this.deps.surfaces, device)
  }

  /**
   * Whether events ever reach this device. One whose table names no topic (an assistant) is told its kind and what it
   * may do as it comes in, and no more: not the key its notifications would be sealed with, not what this desk runs
   * on, and not how many events there have been, which would say how busy the computer is.
   */
  #hears(device: Device): boolean {
    return kindOf(device) === 'phone' || Object.keys(this.#surface(device)?.topics ?? {}).length > 0
  }

  #platform(): { platform?: DeskPlatform } { return this.deps.platform ? { platform: this.deps.platform } : {} }

  #expected(deviceId: string): boolean { return this.deps.expectDevice === undefined || this.deps.expectDevice === deviceId }

  #signedIn(): void {
    this.#disarm()
    this.#stage = 'open'
    // Events after this point arrive live; a phone that wants the ones it missed before it asks to resume.
    this.#liveFrom = this.deps.ring.seq
    this.deps.onAuthenticated?.(this.#device!)
  }

  async #message(raw: unknown): Promise<void> {
    if (typeof raw === 'object' && raw !== null && (raw as { t?: unknown }).t === 'ping') return this.#send({ t: 'pong' })
    const parsed = PhoneToDesk.safeParse(raw)
    if (!parsed.success) return this.#close(CloseCode.BAD_FRAME, 'unrecognised message')
    const message = parsed.data
    // A device that hears nothing has nothing to resume, and its asking is not a message this desk knows.
    if (message.t === 'resume' && this.#hears(this.#device!)) return this.#resume(message.epoch, message.after)
    if (message.t !== 'req') return this.#close(CloseCode.BAD_FRAME, 'unexpected message')
    // Answer in the background: a slow call must not hold up the next frame, or a heartbeat.
    if (this.#inFlight >= (this.deps.maxInFlight ?? 32)) {
      return this.#send({ t: 'res', id: message.id, ok: false, error: { code: 'busy', message: 'Too many requests are waiting.' } })
    }
    this.#inFlight++
    const request = this.#request(message.id, message.method, message.params)
    this.#requests.add(request)
    void request.finally(() => { this.#inFlight--; this.#requests.delete(request) }).catch(() => {})
  }

  async #request(id: string, method: string, params: unknown): Promise<void> {
    const refusal = (code: string, text: string) => ({ t: 'res', id, ok: false, error: { code, message: text } })
    const refuse = (code: string, text: string) => this.#send(refusal(code, text))
    const called = kindOf(this.#device!) === 'phone' ? 'This phone' : 'This device'
    const device = this.deps.registry.get(this.#device!.id)
    // A removal that landed while the request waited wins.
    if (!device) return void refuse('revoked', `${called} was removed.`)
    // Chosen per call from the device as the registry holds it now, and before anything of the request is read.
    const surface = this.#surface(device)
    const tier = surface && Object.hasOwn(surface.methods, method) ? surface.methods[method] : undefined
    if (tier === undefined) return void refuse('notOnPhoneSurface', kindOf(device) === 'phone' ? 'That is not something a phone can ask for.' : 'That is not something this device can ask for.')
    if (!device.tiers.includes(tier)) return this.#notAllowed(id, method, params, device, tier, refusal('tierNotGranted', `${called} was not allowed to do that.`), refusal('revoked', `${called} was removed.`))
    // The person may remove the device, or take back what it may read, while the call runs or while its answer waits
    // behind others to be sent: the answer goes to neither. What a call did rather than read is done by then, and is
    // said to a device that may still do anything here. A sign-in's answer carries a page and a code, and one about
    // the screen names what is open there: those are read too.
    const withheld = () => {
      const now = this.deps.registry.get(device.id)
      if (!now) return refusal('revoked', `${called} was removed.`)
      return (tier === 'run' || tier === 'answer' ? now.tiers.length > 0 : now.tiers.includes(tier)) ? null : refusal('tierNotGranted', `${called} was not allowed to do that.`)
    }
    try {
      const result = await this.deps.call(method, params, device)
      await this.#send({ t: 'res', id, ok: true, result: result ?? null }, withheld)
    } catch (error) {
      const code = error instanceof PhoneCallError ? error.code : typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'methodFailed'
      await this.#send({ t: 'res', id, ok: false, error: { code, message: String(error instanceof Error ? error.message : error).slice(0, 500) } }, withheld)
    }
  }

  /**
   * A call this device may not make. One it made while it still might, whose answer it never got, is told what it came
   * to (`EndpointDeps.earlier`); the call itself is not made. The answer can name a conversation, so it is for a device
   * that may read, by the time the desk has looked and again as the answer's turn to be sent comes. With nothing to
   * tell, the refusal goes as it is.
   */
  async #notAllowed(id: string, method: string, params: unknown, device: Device, tier: PhoneTier, refused: unknown, removed: unknown): Promise<void> {
    let earlier: { readonly answer: unknown } | null = null
    if (tier === 'run' && device.tiers.includes('read')) {
      // A desk that cannot look has nothing to say of it.
      try { earlier = await this.deps.earlier?.(method, params, device) ?? null } catch { /* The refusal stands. */ }
    }
    if (!earlier) return this.#send(refused)
    await this.#send({ t: 'res', id, ok: true, result: earlier.answer ?? null }, () => {
      const now = this.deps.registry.get(device.id)
      return !now ? removed : now.tiers.includes('read') ? null : refused
    })
  }

  async #resume(epoch: string, after: number): Promise<void> {
    const { ring } = this.deps
    const read = ring.read(epoch, after, this.#liveFrom)
    if (!read.ok) return this.#send({ t: 'resume.reset', epoch: ring.epoch })
    const receipt = this.#send({ t: 'resume.ok', epoch: ring.epoch, from: after + 1, to: this.#liveFrom })
    for (const event of read.events) this.#sendEvent(event)
    await receipt
  }

  #sendEvent(event: RingEvent): void {
    const device = this.#device && this.deps.registry.get(this.#device.id)
    if (!device) return
    const surface = this.#surface(device)
    const tier = surface && Object.hasOwn(surface.topics, event.topic) ? surface.topics[event.topic] : undefined
    if (tier === undefined || !device.tiers.includes(tier)) return
    let data = event.data
    if (surface?.event) {
      // Cut for this kind from the one payload the ring holds, here and on resume alike. What it cuts to is all this
      // connection is ever sent, and a repeat that changes nothing for it is dropped.
      data = surface.event(event.topic, event.data, device)
      if (data === undefined) return
      if (!surface.signals?.has(event.topic)) {
        const said = JSON.stringify(data)
        if (this.#said.get(event.topic) === said) return
        this.#said.set(event.topic, said)
      }
    }
    // What it may hear can be taken back while the event waits behind others to be sent.
    void this.#send({ t: 'evt', epoch: this.deps.ring.epoch, seq: event.seq, topic: event.topic, data }, () => {
      if (this.deps.registry.get(device.id)?.tiers.includes(tier)) return null
      // Not said, so the same words are news again once it may hear them.
      this.#said.delete(event.topic)
      return UNSENT
    })
  }

  /** `instead`: asked as the message's turn comes, right before it is sealed; what it answers is sent in its place, and for `UNSENT` nothing is. */
  async #send(message: unknown, instead?: () => unknown): Promise<void> {
    const session = this.#session
    if (this.closed || this.#removed || !session) return
    try {
      const plain = utf8(phoneJson(message))
      if (!this.#sendBudget.take(plain.byteLength)) return this.#close(CloseCode.RATE_LIMITED, 'too much to send')
      const send = this.#outbound.then(async () => {
        if (this.closed || this.#removed) return
        const other = instead?.() ?? null
        if (other === UNSENT) return
        const frame = await session.seal(other === null ? plain : utf8(phoneJson(other)))
        if (!this.closed && this.transport.send(frame) === false) this.#close(CloseCode.RATE_LIMITED, 'too much to send')
      }).catch(error => this.#fail(error)).finally(() => this.#sendBudget.release(plain.byteLength))
      this.#outbound = send
      await send
    } catch (error) { this.#fail(error) }
  }

  /** `tell`: the reason said to the device where nothing is recorded for the person at the desk (`why` is what records). */
  async #refuse(code: number, reason: string, why?: PhoneRefusalReason, name: string | null = null, tell?: RefusalReason): Promise<void> {
    this.deps.onFailure?.(reason)
    if (why) this.deps.onRefused?.({ reason: why, name })
    const toPhone: RefusalReason | undefined = tell ?? (why === 'not-paired' || why === 'removed' ? why : why === 'code-used' || why === 'code-expired' || why === 'code-unknown' ? 'code-rejected' : undefined)
    await this.#send({ t: 'error', code, message: reason, ...(toPhone ? { reason: toPhone } : {}) })
    this.#close(code, reason)
  }

  #fail(error: unknown): void {
    this.deps.onFailure?.(error instanceof E2eeError ? error.code : 'error')
    this.#close(CloseCode.BAD_FRAME, error instanceof E2eeError ? error.code : 'bad frame')
  }

  #close(code: number, reason: string): void {
    if (this.#stage === 'closed') return
    this.#stage = 'closed'
    this.#disarm()
    this.transport.close(code, reason.slice(0, 120))
  }

  #arm(ms: number, reason: string): void {
    this.#disarm()
    this.#timer = setTimeout(() => this.#close(CloseCode.UNAUTHORIZED, reason), ms)
    this.#timer.unref()
  }

  #disarm(): void {
    if (this.#timer) clearTimeout(this.#timer)
    this.#timer = null
  }
}

/** What a phone calls a desk running on `platform` (Node's name for it), or undefined for one it has no word for. */
export const deskPlatform = (platform: string): DeskPlatform | undefined =>
  platform === 'darwin' ? 'mac' : platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : undefined

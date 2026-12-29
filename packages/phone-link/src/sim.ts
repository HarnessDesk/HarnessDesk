import { decodePairingOffer, type PairingOffer } from '@harnessdesk/contract'
import {
  E2eeError, KIND_JSON, KIND_MEDIA, b64u, fromB64u, generateSigningIdentity, handshakeDeviceMessage, handshakeEnrollMessage, idFromPub, startPhoneHandshake, utf8,
  type Session, type SigningIdentity,
} from '@harnessdesk/crypto'
import WebSocket from 'ws'

/** How long the sim waits for a frame by default: long enough for a loaded CI runner, never reached by a passing test. */
const SIM_WAIT_MS = 10_000

/** A stand-in phone for tests and local checks: the real one is the iOS app, which speaks the same bytes. */
export class PhoneSim {
  session: Session | null = null
  closed: { code: number; reason: string } | null = null
  readonly inbox: any[] = []
  /** Media frames (plaintext kind 0x02), their bodies in the order they arrived. */
  readonly media: Uint8Array[] = []
  #waiters: (() => void)[] = []
  #frames: Uint8Array<ArrayBuffer>[] = []
  #frameWaiters: (() => void)[] = []
  #socket: WebSocket | null = null
  #receiving: Promise<void> = Promise.resolve()

  private constructor(readonly key: SigningIdentity, readonly id: string, readonly offer: PairingOffer | null) {}

  static async create(key?: SigningIdentity, offer: PairingOffer | null = null): Promise<PhoneSim> {
    const identity = key ?? await generateSigningIdentity()
    return new PhoneSim(identity, await idFromPub(identity.pub), offer)
  }

  static fromCode(url: string): Promise<PhoneSim> { return PhoneSim.create(undefined, decodePairingOffer(url)) }

  get pub(): string { return b64u(this.key.pub) }

  open(port: number, deskPub: string, host = '127.0.0.1'): Promise<void> {
    return this.connect(`ws://${host}:${port}/phone`, deskPub)
  }

  /** The same session at any address: a relay's phone room takes the account's ticket as a bearer. */
  async connect(url: string, deskPub: string, headers?: Record<string, string>): Promise<void> {
    const socket = new WebSocket(url, headers ? { headers } : {})
    this.#socket = socket
    socket.binaryType = 'nodebuffer'
    socket.on('message', data => {
      const frame = new Uint8Array(data as Buffer) as Uint8Array<ArrayBuffer>
      if (this.session === null) { this.#frames.push(frame); this.#frameWaiters.splice(0).forEach(f => f()); return }
      this.#receiving = this.#receiving.then(async () => {
        const { kind, body } = await this.session!.open(frame as Uint8Array<ArrayBuffer>)
        if (kind === KIND_MEDIA) this.media.push(body)
        else if (kind === KIND_JSON) this.inbox.push(JSON.parse(new TextDecoder().decode(body)))
        else throw new E2eeError('format', 'unexpected plaintext kind')
        this.#waiters.splice(0).forEach(f => f())
      })
    })
    socket.on('close', (code, reason) => {
      // A final encrypted refusal arrives before close but may still be decrypting.
      void this.#receiving.finally(() => {
        this.closed = { code, reason: reason.toString() }
        this.#waiters.splice(0).forEach(f => f()); this.#frameWaiters.splice(0).forEach(f => f())
      })
    })
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    const handshake = await startPhoneHandshake(fromB64u(deskPub))
    socket.send(handshake.hello)
    while (this.#frames.length === 0) {
      if (this.closed) throw new Error(`closed before READY: ${this.closed.code}`)
      await new Promise<void>(resolve => this.#frameWaiters.push(resolve))
    }
    this.session = await handshake.finish(this.#frames.shift()!)
  }

  async send(message: unknown): Promise<void> {
    this.#socket!.send(await this.session!.sealJson(message))
  }

  sendRaw(bytes: Uint8Array): void { this.#socket!.send(bytes) }

  /** `kind`: what the device says it is. Left out, as an app from before kinds leaves it out, the code's kind applies. */
  async enroll(secret: string, name = 'Test phone', kind?: string): Promise<void> {
    const sig = b64u(await this.key.sign(handshakeEnrollMessage(this.session!.th)))
    await this.send({ t: 'enroll', secret, devicePub: this.pub, name, sig, ...(kind === undefined ? {} : { kind }) })
  }

  async auth(): Promise<void> {
    const sig = await this.key.sign(handshakeDeviceMessage(this.session!.th))
    await this.send({ t: 'auth', dev: this.id, sig: b64u(sig) })
  }

  // The default only has to outlast a loaded CI runner: a pass returns as soon as the frame arrives (#2612).
  async next(match: (m: any) => boolean = () => true, ms = SIM_WAIT_MS): Promise<any> {
    const deadline = Date.now() + ms
    for (;;) {
      const at = this.inbox.findIndex(match)
      if (at >= 0) return this.inbox.splice(at, 1)[0]
      if (this.closed) throw new Error(`closed ${this.closed.code} ${this.closed.reason}`)
      if (Date.now() > deadline) throw new Error(`timed out; inbox ${JSON.stringify(this.inbox)}`)
      await new Promise<void>(resolve => { this.#waiters.push(resolve); setTimeout(resolve, 25) })
    }
  }

  /** Waits for the nth media frame (from one) to have arrived. */
  async mediaCount(count: number, ms = SIM_WAIT_MS): Promise<Uint8Array[]> {
    const deadline = Date.now() + ms
    while (this.media.length < count) {
      if (this.closed) throw new Error(`closed ${this.closed.code} ${this.closed.reason}`)
      if (Date.now() > deadline) throw new Error(`timed out with ${this.media.length} media frames`)
      await new Promise<void>(resolve => { this.#waiters.push(resolve); setTimeout(resolve, 25) })
    }
    return this.media
  }

  async request(method: string, params?: unknown): Promise<any> {
    const id = Math.random().toString(36).slice(2)
    await this.send({ t: 'req', id, method, params })
    return this.next(m => m.t === 'res' && m.id === id)
  }

  async closedWith(ms = 3000): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + ms
    while (!this.closed) {
      if (Date.now() > deadline) throw new Error('did not close')
      await new Promise<void>(resolve => { this.#waiters.push(resolve); setTimeout(resolve, 25) })
    }
    return this.closed
  }

  close(): void { this.#socket?.close() }

  /** Stops reading, so a close from the desk is never answered: a phone put away with its link still up. Returns what ends that. */
  hold(): () => void { this.#socket?.pause(); return () => this.#socket?.resume() }
  utf8 = utf8
}

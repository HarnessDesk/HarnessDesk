import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** `screen` (this computer's apps on the phone) and `signIn` (its agents' accounts) are never default tiers: the person grants each per phone. */
export type PhoneTier = 'read' | 'run' | 'answer' | 'screen' | 'signIn'
export const PHONE_TIERS: readonly PhoneTier[] = ['read', 'run', 'answer', 'screen', 'signIn']

export interface Device {
  readonly id: string
  /** The device's Ed25519 public key, base64url. */
  readonly pub: string
  readonly name: string
  readonly tiers: readonly PhoneTier[]
  /** Key the desk seals this phone's push messages with; the service never has it. */
  readonly pushKey: string
  readonly kid: number
  readonly createdAt: number
  readonly lastSeenAt: number | null
}

interface Stored { readonly v: 1; readonly devices: readonly Device[]; readonly revoked: Readonly<Record<string, number>> }

/** The relay admits eight phones to a desk; the desk holds itself to the same number. */
export const MAX_DEVICES = 8
/**
 * How many used pairing codes, and how many replaced ones, the desk remembers (each list apart), so a window still
 * showing one can say why it no longer works. A code that falls off its list while its page is open reads as live
 * until its ten minutes end; that takes eight other codes used, or replaced, within those ten minutes.
 */
export const USED_OFFERS_KEPT = 8
/** How many spent, expired or retired secrets are remembered (as digests, in memory) to say why a code was refused. */
const SPENT_KEPT = 32
export type SpentKind = 'used' | 'expired' | 'replaced'
const digest = (secret: string): string => createHash('sha256').update(secret).digest('base64url')

export class DeviceRegistry {
  #devices = new Map<string, Device>()
  #revoked = new Map<string, number>()
  /** Each live secret, with the id the window knows its code by and when it expires. */
  #offers = new Map<string, { readonly id: string; readonly expiresAt: number }>()
  /** Ids of the codes a phone has used, oldest first. */
  #used: string[] = []
  /** Ids of the codes a newer code retired before they were used or expired, oldest first. */
  #replaced: string[] = []
  /** Digests of secrets that no longer work, newest last: only to tell "used" from "expired" from "never issued". */
  #spent = new Map<string, SpentKind>()
  #write: Promise<void> = Promise.resolve()

  private constructor(private readonly path: string) {}

  /** A file that exists but does not parse is an error: paired phones are never forgotten by starting over. */
  static async open(path: string): Promise<DeviceRegistry> {
    const registry = new DeviceRegistry(path)
    let text: string | null = null
    try { text = await readFile(path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`The device list at ${path} could not be read.`, { cause: error })
    }
    if (text !== null) {
      let stored: Stored
      try { stored = JSON.parse(text) as Stored; if (stored.v !== 1 || !Array.isArray(stored.devices)) throw new Error('unexpected shape') } catch (error) {
        throw new Error(`The device list at ${path} is not valid, and was left as it is.`, { cause: error })
      }
      for (const device of stored.devices) registry.#devices.set(device.id, device)
      for (const [id, at] of Object.entries(stored.revoked ?? {})) registry.#revoked.set(id, at)
    }
    return registry
  }

  /** All endpoint enrollment/touch and control mutations share this queue. */
  async idle(): Promise<void> { await this.#write }

  list(): readonly Device[] { return [...this.#devices.values()] }
  get(id: string): Device | null { return this.#devices.get(id) ?? null }
  isRevoked(id: string): boolean { return this.#revoked.has(id) }
  get full(): boolean { return this.#devices.size >= MAX_DEVICES }

  add(device: Device): Promise<void> {
    return this.#mutate((devices, revoked) => {
      if (devices.size >= MAX_DEVICES) throw new Error('This desk already has the most phones it allows.')
      devices.set(device.id, device)
      revoked.delete(device.id)
    })
  }

  /** The device is forgotten and its id remembered, so a phone that comes back is told it was removed. */
  revoke(id: string, now: number): Promise<Device | null> {
    return this.#mutate((devices, revoked) => {
      const device = devices.get(id)
      if (!device) return null
      devices.delete(id)
      revoked.set(id, now)
      return device
    })
  }

  touch(id: string, now: number): Promise<void> {
    return this.#mutate(devices => {
      const device = devices.get(id)
      if (device) devices.set(id, { ...device, lastSeenAt: now })
    })
  }

  setTiers(id: string, tiers: readonly PhoneTier[]): Promise<Device | null> {
    return this.#mutate(devices => {
      const device = devices.get(id)
      if (!device) return null
      const next = { ...device, tiers: [...new Set(tiers)] }
      devices.set(id, next)
      return next
    })
  }

  /**
   * A single-use secret for one pairing code. It lives in memory only: a restart voids every code. The id names the
   * code to the window; it is not the secret and opens nothing. A new code retires every other live one, so a code
   * no window shows any more pairs nothing; `replaced` says how many that was.
   */
  issueOffer(ttlMs: number, now: number): { id: string; secret: Uint8Array<ArrayBuffer>; expiresAt: number; replaced: number } {
    this.#sweepOffers(now)
    const retired = [...this.#offers.values()].map(offer => offer.id)
    for (const secret of this.#offers.keys()) this.#spend(secret, 'replaced')
    this.#offers.clear()
    if (retired.length > 0) this.#replaced = [...this.#replaced, ...retired].slice(-USED_OFFERS_KEPT)
    const secret = randomBytes(16)
    const id = randomUUID()
    const expiresAt = now + ttlMs
    this.#offers.set(secret.toString('base64url'), { id, expiresAt })
    return { id, secret: new Uint8Array(secret), expiresAt, replaced: retired.length }
  }

  /**
   * The code's id, once per secret and only before it expires; null otherwise. Taking it is what uses the code: from
   * then on it is spent, whatever the person answers or the desk refuses next.
   */
  takeOffer(secret: string, now: number): string | null {
    this.#sweepOffers(now)
    let found: string | null = null
    for (const known of this.#offers.keys()) {
      const a = Buffer.from(known), b = Buffer.from(secret)
      if (a.length === b.length && timingSafeEqual(a, b)) found = known
    }
    if (found === null) return null
    const { id } = this.#offers.get(found)!
    this.#offers.delete(found)
    this.#spend(found, 'used')
    this.#used = [...this.#used, id].slice(-USED_OFFERS_KEPT)
    return id
  }

  /**
   * Why `takeOffer` just said no: the secret was spent, was past its time or was replaced by a newer code (`expired`
   * and `replaced` are one answer to a phone), or is not one this desk issued. Call it right after a refused take.
   */
  whyNotOffered(secret: string): SpentKind | 'unknown' { return this.#spent.get(digest(secret)) ?? 'unknown' }

  #spend(secret: string, kind: SpentKind): void {
    const key = digest(secret)
    this.#spent.delete(key)
    this.#spent.set(key, kind)
    while (this.#spent.size > SPENT_KEPT) this.#spent.delete(this.#spent.keys().next().value!)
  }

  get liveOffers(): number { return this.#offers.size }
  /** The codes a phone has used, by id, oldest first: the latest few, used or since expired. */
  get usedOffers(): readonly string[] { return this.#used }
  /** The codes a newer code retired, by id, oldest first: the latest few. */
  get replacedOffers(): readonly string[] { return this.#replaced }

  #sweepOffers(now: number): void {
    for (const [secret, { expiresAt }] of this.#offers) if (expiresAt <= now) { this.#offers.delete(secret); this.#spend(secret, 'expired') }
  }

  #mutate<T>(change: (devices: Map<string, Device>, revoked: Map<string, number>) => T): Promise<T> {
    const next = this.#write.then(async () => {
      const devices = new Map(this.#devices), revoked = new Map(this.#revoked)
      const result = change(devices, revoked)
      const body: Stored = { v: 1, devices: [...devices.values()], revoked: Object.fromEntries(revoked) }
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      const temporary = `${this.path}.${process.pid}.tmp`
      await writeFile(temporary, JSON.stringify(body), { mode: 0o600 })
      await rename(temporary, this.path)
      this.#devices = devices
      this.#revoked = revoked
      return result
    })
    this.#write = next.then(() => {}, () => {})
    return next
  }
}

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** `screen` (this computer's apps on the phone) and `signIn` (its agents' accounts) are never default tiers: the person grants each per phone. */
export type PhoneTier = 'read' | 'run' | 'answer' | 'screen' | 'signIn'
export const PHONE_TIERS: readonly PhoneTier[] = ['read', 'run', 'answer', 'screen', 'signIn']

/**
 * What a paired device is. The person fixes it with the button they press at the desk; it travels in the code that
 * button made, is written on the device when it pairs, and never changes after. A stored device that names none is a
 * phone: every device paired before kinds existed.
 */
export type DeviceKind = 'phone' | 'browser' | 'assistant'
export const DEVICE_KINDS: readonly DeviceKind[] = ['phone', 'browser', 'assistant']
/**
 * The most a kind can ever hold. No caller and no restored file widens a device past it. A browser is let in to read;
 * starting work and answering are each turned on for it at the desk. An assistant looks, and starts work when the
 * person ticked that; it never answers for the person. Neither ever sees this computer's apps or signs an agent in.
 */
export const KIND_CEILING: Readonly<Record<DeviceKind, readonly PhoneTier[]>> = { phone: PHONE_TIERS, browser: ['read', 'run', 'answer'], assistant: ['read', 'run'] }
export const kindOf = (device: { readonly kind?: DeviceKind }): DeviceKind => device.kind ?? 'phone'
/**
 * The tiers a device of this kind may hold out of the ones asked for, each once, in the desk's own order. A phone's
 * tiers stand each on its own. Any other kind is let in to read, so one that may not read may do nothing at all.
 */
export const cappedTiers = (kind: DeviceKind, tiers: readonly PhoneTier[]): PhoneTier[] => {
  const held = KIND_CEILING[kind].filter(tier => tiers.includes(tier))
  return kind === 'phone' || held.includes('read') ? held : []
}
/**
 * What a device holds as the person lets it in. A phone has exactly the tiers that were ticked. Letting any other kind
 * in is letting it read: an assistant also has what was ticked for it then, and a browser never has more, whatever is
 * passed here. The rest of what a browser may hold is turned on for it afterwards, on its own row.
 */
export const tiersOnAllow = (kind: DeviceKind, ticked: readonly PhoneTier[]): PhoneTier[] =>
  cappedTiers(kind, kind === 'phone' ? ticked : kind === 'browser' ? ['read'] : ['read', ...ticked])

/** What a browser may be let do beside reading: a switch each, and each goes off again when the browser stays away. */
export type BrowserSwitch = 'run' | 'answer'
const isBrowserSwitch = (tier: unknown): tier is BrowserSwitch => tier === 'run' || tier === 'answer'
/** How long a browser may stay away before its switches go off. */
export const BROWSER_UNUSED_MS = 30 * 24 * 60 * 60 * 1000

/**
 * A browser that has not connected for thirty days, with its switches off: the same record otherwise. It goes on
 * reading when it comes back. The days count from when it was last here or from when the person last turned one on,
 * whichever is later, so a switch turned on for a browser that is away has its thirty days too.
 *
 * The computer's clock may have been wrong. A time that has not come yet says nothing of how long ago it was, so the
 * days start over now, once. A clock put forward cannot be told from a computer that slept: the switches go off then,
 * and the row says so.
 */
const restedWhenUnused = (device: Device, now: number): Device => {
  const on = kindOf(device) === 'browser' ? device.tiers.filter(isBrowserSwitch) : []
  if (on.length === 0) return device
  // The time of pairing tells one pairing from the next, so it is never put right, and counts only where there is no other.
  const last = Math.max(device.lastSeenAt ?? 0, device.turnedOnAt ?? 0) || device.createdAt
  if (last > now) return { ...device, lastSeenAt: device.lastSeenAt === null ? null : Math.min(device.lastSeenAt, now), turnedOnAt: now }
  if (now - last < BROWSER_UNUSED_MS) return device
  return { ...device, tiers: device.tiers.filter(tier => !isBrowserSwitch(tier)), unusedOff: [...new Set([...(device.unusedOff ?? []), ...on])] }
}
/**
 * A browser as it stands now: `heardAt` is when it last said anything on a connection. One that is connected is written
 * down as seen a few times a day, so thirty days between two such times is a computer that slept: what is heard as it
 * wakes does not make up for them.
 */
const settled = (device: Device, now: number, heardAt: number | null): Device => {
  if (kindOf(device) !== 'browser' || heardAt === null || heardAt > now || heardAt <= (device.lastSeenAt ?? 0)) return restedWhenUnused(device, now)
  return restedWhenUnused({ ...restedWhenUnused(device, heardAt), lastSeenAt: heardAt }, now)
}

export interface Device {
  readonly id: string
  /** Absent for a phone. */
  readonly kind?: DeviceKind
  /** The device's Ed25519 public key, base64url. */
  readonly pub: string
  readonly name: string
  readonly tiers: readonly PhoneTier[]
  /**
   * Which words the person agreed to when they let it in (`DeviceSurface.agreement`), for a kind whose words have
   * grown. Absent: the first ones. The desk writes it; the device never says it, and is held to it by its table.
   */
  readonly agreed?: number
  /** When the person last turned one of a browser's switches on. */
  readonly turnedOnAt?: number
  /** The switches that went off because the browser stayed away, until the person moves each again: the row says so. */
  readonly unusedOff?: readonly BrowserSwitch[]
  /** Key the desk seals this phone's push messages with; the service never has it. */
  readonly pushKey: string
  readonly kid: number
  readonly createdAt: number
  readonly lastSeenAt: number | null
}

/**
 * The device file. `devices` holds phones only: a build from before kinds reads that list alone and takes every entry
 * for a phone, so nothing that is not one may ever be in it. Every other device, and every entry of a kind this build
 * does not know, is in `others`. An older build that rewrites the file drops `others`: a downgrade forgets browsers and
 * assistants, and never turns one into a phone.
 */
interface Stored { readonly v: 1; readonly devices: readonly Device[]; readonly revoked: Readonly<Record<string, number>>; readonly others?: readonly unknown[] }

/** The relay admits eight devices to a desk; the desk holds itself to the same number, every kind together. */
export const MAX_DEVICES = 8

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
/** An entry of the second list as a device this build knows, or null: then it is kept as it is and given nothing. */
const knownOther = (entry: unknown): Device | null => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const raw = entry as Record<string, unknown>
  // Never a phone from this list, whatever the entry says: phones are read from `devices` alone.
  const kind = DEVICE_KINDS.find(one => one !== 'phone' && one === raw['kind'])
  if (!kind) return null
  if (!text(raw['id']) || !text(raw['pub']) || typeof raw['name'] !== 'string' || !Array.isArray(raw['tiers']) || !text(raw['pushKey']) ||
      typeof raw['kid'] !== 'number' || typeof raw['createdAt'] !== 'number' || (raw['lastSeenAt'] !== null && typeof raw['lastSeenAt'] !== 'number')) return null
  const device = raw as unknown as Device
  // A file from a backup, or one edited by hand, is cut to the kind's ceiling as it is read: a restore never widens.
  const { agreed, turnedOnAt, unusedOff, ...rest } = device
  const off = Array.isArray(unusedOff) ? unusedOff.filter(isBrowserSwitch) : []
  return { ...rest, kind, tiers: cappedTiers(kind, device.tiers), ...(Number.isSafeInteger(agreed) && agreed! > 0 ? { agreed } : {}),
    ...(Number.isSafeInteger(turnedOnAt) ? { turnedOnAt } : {}), ...(off.length ? { unusedOff: off } : {}) }
}
/**
 * How many used pairing codes, and how many replaced ones, the desk remembers (each list apart), so a window still
 * showing one can say why it no longer works. A code that falls off its list while its page is open reads as live
 * until its ten minutes end; that takes eight other codes used, or replaced, within those ten minutes.
 */
export const USED_OFFERS_KEPT = 8
/** How many spent, expired or retired secrets are remembered (as digests, in memory) to say why a code was refused. */
const SPENT_KEPT = 32
export type SpentKind = 'used' | 'expired' | 'replaced'
/** This key is paired here as another kind by now. It is removed first, then paired again: a kind never changes. */
export class DeviceKindConflict extends Error {
  constructor() { super('This device is already paired with this computer as something else.') }
}
const digest = (secret: string): string => createHash('sha256').update(secret).digest('base64url')

export class DeviceRegistry {
  #devices = new Map<string, Device>()
  #revoked = new Map<string, number>()
  /**
   * Entries this build cannot read as a device: a kind a newer build wrote. Kept as the JSON they were and written
   * back untouched; they get no access and no row, and are not counted. The one place data is kept without being understood.
   */
  #unknown: unknown[] = []
  /** Each live secret, with the id the window knows its code by, when it expires, and the kind of device it pairs. */
  #offers = new Map<string, { readonly id: string; readonly expiresAt: number; readonly kind: DeviceKind }>()
  /** Ids of the codes a phone has used, oldest first. */
  #used: string[] = []
  /** Ids of the codes a newer code retired before they were used or expired, oldest first. */
  #replaced: string[] = []
  /**
   * Digests of secrets that no longer work, newest last: only to tell "used" from "expired" from "never issued". `late`
   * is the phone nobody answered in time: for it alone its used code ran out.
   */
  #spent = new Map<string, { readonly kind: SpentKind; readonly late?: string }>()
  /**
   * Used codes whose phone is still being asked about, by the secret's digest, with the one key that may show that code
   * again. In memory only, like the codes: a restart ends every wait.
   */
  #asked = new Map<string, { readonly id: string; readonly expiresAt: number; readonly kind: DeviceKind; readonly device: string; readonly name: string }>()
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
      const later: Device[] = []
      for (const device of stored.devices) {
        const kind: unknown = (device as { kind?: unknown }).kind
        // A phone, with the tiers it has: nothing of a device paired before kinds is rewritten.
        if (kind === undefined || kind === 'phone') registry.#devices.set(device.id, device)
        // Not where it belongs (a file put together by hand): held to what it says it is, never read as a phone.
        else { const known = knownOther(device); if (known) later.push(known); else registry.#unknown.push(device) }
      }
      for (const entry of Array.isArray(stored.others) ? stored.others : []) {
        const known = knownOther(entry)
        if (known && !registry.#devices.has(known.id)) later.push(known)
        else registry.#unknown.push(entry)
      }
      for (const device of later) if (!registry.#devices.has(device.id)) registry.#devices.set(device.id, device)
      for (const [id, at] of Object.entries(stored.revoked ?? {})) registry.#revoked.set(id, at)
    }
    return registry
  }

  /** All endpoint enrollment/touch and control mutations share this queue. */
  async idle(): Promise<void> { await this.#write }

  list(): readonly Device[] { return [...this.#devices.values()] }
  get(id: string): Device | null { return this.#devices.get(id) ?? null }
  isRevoked(id: string): boolean { return this.#revoked.has(id) }
  /** Eight devices in all, every kind together. An entry of an unknown kind is not one of them. */
  get full(): boolean { return this.#devices.size >= MAX_DEVICES }
  /** Whether an id belongs to an entry this build keeps without understanding: it is not removed, and not let in. */
  isUnknownKind(id: string): boolean {
    return this.#unknown.some(entry => !!entry && typeof entry === 'object' && (entry as { id?: unknown }).id === id)
  }

  /** Whether the key is held here as another kind than `kind`, one this build does not know included. */
  #otherKind(held: Device | undefined, id: string, kind: DeviceKind): boolean {
    return held ? kindOf(held) !== kind : this.isUnknownKind(id)
  }

  add(device: Device): Promise<void> {
    return this.#mutate((devices, revoked) => {
      // Asked here as well as when the code was shown: a person takes their time, and the same key may have been let in
      // as another kind meanwhile. Inside this queue, so of two answers given at once the second meets the first.
      if (this.#otherKind(devices.get(device.id), device.id, kindOf(device))) throw new DeviceKindConflict()
      if (devices.size >= MAX_DEVICES) throw new Error('This desk already has the most devices it allows.')
      devices.set(device.id, { ...device, tiers: cappedTiers(kindOf(device), device.tiers) })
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

  /** A connection of this device ended, on which it last said something at `at`. A newer one may have been here since. */
  left(id: string, at: number, now: number): Promise<void> {
    return this.#mutate(devices => {
      const device = devices.get(id)
      if (device) devices.set(id, settled(device, now, at))
    })
  }

  /** A device signs in: a browser that stayed away too long comes back to its switches off, decided before it may ask for anything. */
  signedIn(id: string, now: number): Promise<void> {
    return this.#mutate(devices => {
      const device = devices.get(id)
      if (device) devices.set(id, { ...restedWhenUnused(device, now), lastSeenAt: now })
    })
  }

  /**
   * Turns the switches of every browser that stayed away too long off, so its row says so while it is still away. One
   * with a connection was last here when it last said something on it (`heardAt`), not now: a connection can look open
   * long after the browser went, on a computer that slept. True when a switch went off.
   */
  async restUnused(now: number, heardAt: (id: string) => number | null): Promise<boolean> {
    // Nothing to write is nothing written: this is asked a few times a day.
    if (!this.list().some(device => settled(device, now, heardAt(device.id)) !== device)) return false
    return this.#mutate(devices => {
      let off = false
      for (const [id, device] of devices) {
        const next = settled(device, now, heardAt(id))
        if (next !== device) devices.set(id, next)
        if (next.tiers.length < device.tiers.length) off = true
      }
      return off
    })
  }

  setTiers(id: string, tiers: readonly PhoneTier[]): Promise<Device | null> {
    return this.#mutate(devices => {
      const device = devices.get(id)
      if (!device) return null
      // Held to the kind's ceiling here too, so no caller can widen a device past what its kind may ever hold.
      const next = { ...device, tiers: cappedTiers(kindOf(device), tiers) }
      devices.set(id, next)
      return next
    })
  }

  /** One tier on or off, the others as they are kept here: whoever asks may have read the list before it last moved. */
  turnTier(id: string, tier: PhoneTier, on: boolean, now: number = Date.now(), heardAt: number | null = null): Promise<Device | null> {
    return this.#mutate(devices => {
      const kept = devices.get(id)
      if (!kept) return null
      // What was already over is settled first: turning one switch on gives the other no new thirty days.
      const device = settled(kept, now, heardAt)
      // The person has moved this switch, so why it was off is over; the other one's reason stands.
      const { unusedOff, ...rest } = device, off = (unusedOff ?? []).filter(one => one !== tier)
      const next: Device = { ...rest, tiers: cappedTiers(kindOf(device), [...device.tiers.filter(one => one !== tier), ...(on ? [tier] : [])]),
        ...(off.length ? { unusedOff: off } : {}), ...(on && kindOf(device) === 'browser' ? { turnedOnAt: now } : {}) }
      devices.set(id, next)
      return next
    })
  }

  /**
   * The person agreed to today's words for a device they had let in under older ones. Those words are about reading, so
   * it may read and no more: anything else it carried was turned on when it meant less. Agreed already, nothing moves.
   */
  agree(id: string, agreed: number): Promise<Device | null> {
    return this.#mutate(devices => {
      const device = devices.get(id)
      if (!device || (device.agreed ?? 0) >= agreed) return device ?? null
      const { unusedOff: _over, ...rest } = device
      const next = { ...rest, agreed, tiers: cappedTiers(kindOf(device), ['read']) }
      devices.set(id, next)
      return next
    })
  }

  /**
   * A single-use secret for one pairing code. It lives in memory only: a restart voids every code. The id names the
   * code to the window; it is not the secret and opens nothing. A new code retires every other live one, so a code
   * no window shows any more pairs nothing; `replaced` says how many that was.
   */
  issueOffer(ttlMs: number, now: number, kind: DeviceKind = 'phone'): { id: string; secret: Uint8Array<ArrayBuffer>; expiresAt: number; replaced: number } {
    this.#sweepOffers(now)
    const retired = [...this.#offers.values()].map(offer => offer.id)
    for (const secret of this.#offers.keys()) this.#spend(secret, 'replaced')
    this.#offers.clear()
    if (retired.length > 0) this.#replaced = [...this.#replaced, ...retired].slice(-USED_OFFERS_KEPT)
    const secret = randomBytes(16)
    const id = randomUUID()
    const expiresAt = now + ttlMs
    // The kind is kept beside the secret: a device that shows the secret becomes this kind, whatever it says of itself.
    this.#offers.set(secret.toString('base64url'), { id, expiresAt, kind })
    return { id, secret: new Uint8Array(secret), expiresAt, replaced: retired.length }
  }

  /**
   * Ends the live codes of some kinds before their time, because the way in they are for was closed. They read as
   * replaced ones do: pairing nothing, and gone from the page that shows them. True when there was one.
   */
  retireOffers(ends: (kind: DeviceKind) => boolean): boolean {
    const ended = [...this.#offers].filter(([, offer]) => ends(offer.kind))
    for (const [secret] of ended) { this.#offers.delete(secret); this.#spend(secret, 'replaced') }
    this.#replaced = [...this.#replaced, ...ended.map(([, offer]) => offer.id)].slice(-USED_OFFERS_KEPT)
    return ended.length > 0
  }

  /**
   * The code's id, once per secret and only before it expires; null otherwise. Taking it is what uses the code: from
   * then on it is spent, whatever the person answers or the desk refuses next.
   */
  takeOffer(secret: string, now: number, claim?: string): string | null {
    const taken = this.redeemOffer(secret, now, claim)
    return taken === null || taken === 'wrong-kind' ? null : taken.id
  }

  /**
   * `takeOffer`, saying what the code was for. `claim` is what the device says it is, when it says: it is compared
   * after the secret matches and before the code is spent, so a device of the wrong kind is turned away (`wrong-kind`)
   * and the code stays good for the right one. A device that claims nothing takes the code's kind.
   *
   * `from` is what the desk itself knows of the device showing the code, and turns it away the same way, the code
   * unspent: `nearby`, when it came in on this network, where only a phone pairs (every other kind's one way in is
   * the account's relay); and `device`, its id, when a device already paired here as another kind shows it. A kind
   * never changes after pairing: the device is removed first, then paired again.
   *
   * A phone's code that is used stays good for that phone alone, by its key, until the person has answered
   * (`endWait`) or the code expires: `again` says that this is that phone, back on a new link, and holds the name it
   * gave first (`from.name`), which is the one the person was asked about.
   */
  redeemOffer(secret: string, now: number, claim?: string, from: { readonly device?: string; readonly nearby?: boolean; readonly name?: string } = {}): { readonly id: string; readonly kind: DeviceKind; readonly expiresAt: number; readonly again?: { readonly name: string } } | 'wrong-kind' | null {
    this.#sweepOffers(now)
    let found: string | null = null
    for (const known of this.#offers.keys()) {
      const a = Buffer.from(known), b = Buffer.from(secret)
      if (a.length === b.length && timingSafeEqual(a, b)) found = known
    }
    const asked = found === null ? this.#asked.get(digest(secret)) : undefined
    if (found === null && (!asked || asked.device !== from.device)) return null
    const { id, kind, expiresAt } = asked ?? this.#offers.get(found!)!
    if (claim !== undefined && claim !== kind) return 'wrong-kind'
    if (from.nearby && kind !== 'phone') return 'wrong-kind'
    if (from.device !== undefined && this.#otherKind(this.#devices.get(from.device), from.device, kind)) return 'wrong-kind'
    if (asked) return { id, kind, expiresAt, again: { name: asked.name } }
    this.#offers.delete(found!)
    this.#spend(found!, 'used')
    this.#used = [...this.#used, id].slice(-USED_OFFERS_KEPT)
    if (kind === 'phone' && from.device !== undefined) this.#asked.set(digest(found!), { id, kind, expiresAt, device: from.device, name: from.name ?? '' })
    return { id, kind, expiresAt }
  }

  /**
   * The desk no longer asks about the phone that used this code, so the code is over for that phone too. `ranOut`: nobody
   * answered in time, so that phone, and no other, is told of as late (`expired`) when it shows the code again.
   */
  endWait(id: string, ranOut = false): void {
    for (const [secret, asked] of this.#asked) {
      if (asked.id !== id) continue
      this.#asked.delete(secret)
      if (ranOut && this.#spent.has(secret)) this.#spent.set(secret, { kind: 'used', late: asked.device })
    }
  }

  /**
   * Why `takeOffer` just said no: the secret was spent, was past its time or was replaced by a newer code (`expired`
   * and `replaced` are one answer to a phone), or is not one this desk issued. Call it right after a refused take.
   * `device` is the id of the one that showed it.
   */
  whyNotOffered(secret: string, device?: string): SpentKind | 'unknown' {
    const spent = this.#spent.get(digest(secret))
    return !spent ? 'unknown' : spent.late !== undefined && spent.late === device ? 'expired' : spent.kind
  }

  #spend(secret: string, kind: SpentKind): void {
    const key = digest(secret)
    this.#spent.delete(key)
    this.#spent.set(key, { kind })
    while (this.#spent.size > SPENT_KEPT) this.#spent.delete(this.#spent.keys().next().value!)
  }

  get liveOffers(): number { return this.#offers.size }
  /** The codes a phone has used, by id, oldest first: the latest few, used or since expired. */
  get usedOffers(): readonly string[] { return this.#used }
  /** The codes a newer code retired, by id, oldest first: the latest few. */
  get replacedOffers(): readonly string[] { return this.#replaced }

  #sweepOffers(now: number): void {
    for (const [secret, { expiresAt }] of this.#offers) if (expiresAt <= now) { this.#offers.delete(secret); this.#spend(secret, 'expired') }
    // Here too, not only on the service's timer: a computer that slept past the end hears from the phone first.
    for (const { id, expiresAt } of this.#asked.values()) if (expiresAt <= now) this.endWait(id, true)
  }

  #mutate<T>(change: (devices: Map<string, Device>, revoked: Map<string, number>) => T): Promise<T> {
    const next = this.#write.then(async () => {
      const devices = new Map(this.#devices), revoked = new Map(this.#revoked)
      const result = change(devices, revoked)
      // Phones alone in `devices`, which is all an older build reads. The rest, and what this build does not know, beside them.
      const all = [...devices.values()]
      const others = [...all.filter(device => kindOf(device) !== 'phone'), ...this.#unknown]
      const body: Stored = { v: 1, devices: all.filter(device => kindOf(device) === 'phone'), revoked: Object.fromEntries(revoked), ...(others.length ? { others } : {}) }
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

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { canonicalTranscriptBody, type Session, type Turn } from '@harnessdesk/protocol'

// Process-local hints are not exact equality proofs and must never be logged.
const hintKey = randomBytes(32)
const hint = (value: unknown): string => createHmac('sha256', hintKey).update(JSON.stringify(value)).digest('hex')

/** What makes a body the same one: its turns, whatever order their fields are in. */
export const bodyIdentity = (turns: readonly Turn[]): string => createHash('sha256').update(canonicalTranscriptBody(turns).canonical).digest('hex')

/**
 * What the desk keeps of a chat it lets go of, to know its saved copy again: no words of it, and nothing that could stand
 * in for the copy.
 */
export function recoveryDescriptor(session: Session, durableIdentity?: string) {
  return { titleHint: hint(session.title ?? null), identity: bodyIdentity(session.turns), ...(durableIdentity === undefined ? {} : { durableIdentity }) }
}

/** Whether a conversation was given another name since it was let go of. */
export const renamedSince = (descriptor: ReturnType<typeof recoveryDescriptor>, session: Pick<Session, 'title'>): boolean =>
  descriptor.titleHint !== hint(session.title ?? null)

/** Bounded structural facts; a refusal leaves every existing entry intact. */
export class DescriptorCache {
  readonly #entries = new Map<string, { encoded: string; bytes: number }>()
  readonly #reservations = new Map<symbol, { key: string; entry: { encoded: string; bytes: number }; charge: number }>()
  readonly #locked = new Set<string>()
  #bytes = 0
  constructor(readonly maxBytes: number) {}
  get size(): number { return this.#entries.size }
  /** Includes reservations so concurrent admissions cannot exceed the budget. */
  get bytes(): number { return this.#bytes }

  #entry(key: string, descriptor: ReturnType<typeof recoveryDescriptor>) {
    const encoded = JSON.stringify(descriptor)
    const bytes = Buffer.byteLength(`{"key":${JSON.stringify(key)},"descriptor":${encoded}}`, 'utf8')
    return { encoded, bytes }
  }

  put(key: string, descriptor: ReturnType<typeof recoveryDescriptor>): boolean {
    if (this.#locked.has(key)) return false
    const entry = this.#entry(key, descriptor), old = this.#entries.get(key)
    if (this.#bytes - (old?.bytes ?? 0) + entry.bytes > this.maxBytes) return false
    this.#entries.set(key, entry)
    this.#bytes += entry.bytes - (old?.bytes ?? 0)
    return true
  }

  reserve(key: string, descriptor: ReturnType<typeof recoveryDescriptor>): symbol | null {
    if (this.#locked.has(key)) return null
    const entry = this.#entry(key, descriptor), old = this.#entries.get(key)
    const charge = old?.encoded === entry.encoded ? 0 : entry.bytes
    if (this.#bytes + charge > this.maxBytes) return null
    const token = Symbol('descriptor reservation')
    this.#locked.add(key); this.#reservations.set(token, { key, entry, charge }); this.#bytes += charge
    return token
  }

  commit(token: symbol): boolean {
    const reserved = this.#reservations.get(token)
    if (!reserved) return false
    this.#reservations.delete(token); this.#locked.delete(reserved.key)
    if (reserved.charge) {
      const old = this.#entries.get(reserved.key)
      this.#bytes -= old?.bytes ?? 0
      this.#entries.set(reserved.key, reserved.entry)
    }
    return true
  }

  cancel(token: symbol): void {
    const reserved = this.#reservations.get(token)
    if (!reserved) return
    this.#bytes -= reserved.charge; this.#locked.delete(reserved.key); this.#reservations.delete(token)
  }

  get(key: string): ReturnType<typeof recoveryDescriptor> | undefined {
    const entry = this.#entries.get(key)
    return entry ? JSON.parse(entry.encoded) as ReturnType<typeof recoveryDescriptor> : undefined
  }

  remove(key: string): void {
    for (const [token, reservation] of this.#reservations) if (reservation.key === key) this.cancel(token)
    const entry = this.#entries.get(key)
    if (!entry) return
    this.#bytes -= entry.bytes
    this.#entries.delete(key)
  }
}

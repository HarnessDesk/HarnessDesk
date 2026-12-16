import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * The credential broker.
 *
 * Follows the design the architecture review rated best (DSH's
 * `ctx.credentials`): values go in, **references** come out, and nothing that
 * can be reached from the renderer — or from a plugin — ever returns a value.
 * `describe()` lists names and references; `resolve()` exists only host-side
 * and is called in exactly one place, where the loopback gateway is handed
 * its upstream key.
 *
 * Storage is pluggable. The desktop shell supplies an Electron
 * `safeStorage`-backed cipher (OS keychain material); standalone development
 * falls back to plain bytes with the fact recorded on the store, so the UI
 * can say which protection is in force rather than imply one.
 */

export interface CredentialCipher {
  /** A human answer to "how is this protected", e.g. `macOS Keychain`. */
  readonly protection: string
  encrypt(plaintext: string): Buffer
  decrypt(blob: Buffer): string
}

/** The development fallback: file permissions are the only protection. */
export const plainCipher: CredentialCipher = {
  protection: 'file permissions only',
  encrypt: (plaintext) => Buffer.from(plaintext, 'utf8'),
  decrypt: (blob) => blob.toString('utf8'),
}

/** Background hosts have no desktop keystore. Do not read or write clear bytes. */
export const unavailableCipher: CredentialCipher = {
  protection: 'Encrypted storage unavailable',
  encrypt: () => { throw new Error('Encrypted credential storage is not available on this machine.') },
  decrypt: () => { throw new Error('Encrypted credential storage is not available on this machine.') },
}

/**
 * Who is writing a secret, said by the writer at the moment it writes.
 *
 * Settings › Stored keys lists the keys the endpoint dialog wrote, and it used
 * to find them as whatever nobody else claimed. That is an absence, and a new
 * kind of writer read as one: twice a key something was still using was drawn
 * as an endpoint's leftover with a Remove beside it, first an agent's and then
 * a gateway account's. Every writer names itself now, and the compiler holds
 * each call site to it.
 */
export type CredentialWriter =
  | { readonly kind: 'agent'; readonly of: string }
  | { readonly kind: 'gateway' }
  | { readonly kind: 'endpoint' }
  | { readonly kind: 'lead'; readonly provider: LeadCredentialProvider }

/** Slice 1 has one provider. No agent credential is an implicit fallback. */
export type LeadCredentialProvider = 'anthropic'
export interface LeadCredentialStatus {
  readonly configured: boolean
  readonly protection: string
  /**
   * False only when a key is stored under another protection than this host's cipher: a blob one cipher wrote means
   * nothing to another, so entering the key again is the one fix. True whenever there is no key; a status without the
   * field (a test's stand-in broker) is read as readable.
   */
  readonly readable?: boolean
  /**
   * The cipher threw when asked for the key just now: a locked keystore, or one that allows no interaction after
   * sleep. Nothing is known about the key itself, so this is never remembered: the next call asks again.
   */
  readonly locked?: true
}
/**
 * Why `resolveLead` has no key to give. `missing`: none is stored. `unreadable`: it was stored under another
 * protection, which is final. `locked`: the cipher would not decrypt it this time, which may pass. A code, never a value.
 */
export type LeadKeyProblem = 'missing' | 'unreadable' | 'locked'
const leadKeyError = (problem: LeadKeyProblem, message: string) => Object.assign(new Error(message), { leadKey: problem })
/** The problem a `resolveLead` rejection names, or null for any other failure (the cipher is absent, the store is broken). */
export const leadKeyProblem = (error: unknown): LeadKeyProblem | null => {
  const problem = (error as { leadKey?: unknown } | null)?.leadKey
  return problem === 'missing' || problem === 'unreadable' || problem === 'locked' ? problem : null
}

export interface CredentialInfo {
  readonly ref: string
  readonly name: string
  readonly createdAt: number
  /**
   * The agent this secret signs in, when the broker minted it for one.
   *
   * The store holds two unrelated kinds: a key a *route* refers to, whose
   * only owner is the route, and a key an *agent* authenticates with, minted
   * by `secretName` and cleared through `runtime/apiKey/clear` — which also
   * reloads the runtime's secrets, as a plain delete does not.
   *
   * Told apart here rather than by the reader, because the name's shape is
   * this class's own invention. A surface that parsed it would be a second
   * copy of `secretName`, and the first surface to list credentials did
   * exactly that by accident: with no way to tell, it drew every agent's
   * sign-in key as an unused leftover with a Remove beside it.
   */
  readonly agent: string | null
  /**
   * The kind of writer recorded with it, or `null` for an entry older than the
   * record. Passed on as written: a kind this host does not know is a newer
   * host's, and belongs to nothing this one lists.
   */
  readonly writer: string | null
}

interface StoredEntry {
  readonly name: string
  readonly createdAt: number
  /**
   * The agent this secret signs in, when it was written through the agent
   * door. Absent on everything else, and on everything written before this
   * field existed — see `describe`.
   */
  readonly agent?: string
  /**
   * The kind of writer, as `store` was told it. Absent on entries written
   * before it was recorded — see `describe`. A string on disk rather than the
   * union, because a newer host may record a kind this one has never heard of.
   */
  readonly writer?: string
  readonly provider?: LeadCredentialProvider
  readonly blob: string
  /**
   * The cipher that wrote this blob, by its own name. The same file is read
   * by the desktop shell (OS keystore) and by a standalone host (plain
   * bytes), and a blob written by one is meaningless to the other — so the
   * reader checks before decrypting rather than throwing a cipher error at
   * whatever asked. Absent on entries written before this was recorded.
   */
  readonly protection?: string
}

export class CredentialBroker {
  readonly #path: string
  readonly #cipher: CredentialCipher
  #entries: Map<string, StoredEntry> | null = null
  #loading: Promise<Map<string, StoredEntry>> | null = null
  #writes: Promise<void> = Promise.resolve()

  constructor(path: string, cipher: CredentialCipher = plainCipher) {
    this.#path = path
    this.#cipher = cipher
  }

  get protection(): string {
    return this.#cipher.protection
  }

  /** Names and references. Never values — there is no method that returns one. */
  async describe(): Promise<readonly CredentialInfo[]> {
    const entries = await this.#load()
    return [...entries.entries()]
      .map(([ref, entry]) => ({
        ref,
        name: entry.name,
        createdAt: entry.createdAt,
        writer: entry.writer ?? null,
        /* What was recorded, and only for an entry older than the record what
           the name looks like. The fallback is for those entries alone:
           without it, every key already in a user's store would read as a
           route's on the first launch after `agent` was recorded, which is the
           reading that puts a Remove beside an agent's credentials. An entry
           whose writer is on record is not read by its name at all, so an
           endpoint key called `agent:codex:OPENAI_API_KEY` stays the
           endpoint's. */
        agent:
          entry.writer !== undefined
            ? (entry.agent ?? null)
            : (entry.agent ?? CredentialBroker.agentOf(entry.name)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * `writer` says what the secret is for, and is what tells the kinds of thing
   * in this store apart: a key an endpoint refers to, a key an agent signs in
   * with, and a gateway account's. Recorded at the moment of writing, because
   * that is the moment it is known for certain — the first attempt read an
   * agent's key back out of the name instead, and a route a user called
   * `agent:codex:OPENAI_API_KEY` was stored as `agent:codex:OPENAI_API_KEY
   * key` and classified as the agent's own. Review found it.
   */
  async store(name: string, value: string, writer: CredentialWriter): Promise<string> {
    if (writer.kind === 'lead') throw new Error('Lead keys must use the provider lifecycle.')
    const trimmed = name.trim()
    if (trimmed.length === 0) throw new Error('A credential needs a name.')
    if (value.length === 0) throw new Error('An empty credential protects nothing; not stored.')
    const entries = await this.#load()
    const ref = `cred_${randomBytes(9).toString('hex')}`
    entries.set(ref, {
      name: trimmed,
      createdAt: Date.now(),
      blob: this.#cipher.encrypt(value).toString('base64'),
      protection: this.#cipher.protection,
      writer: writer.kind,
      ...(writer.kind === 'agent' ? { agent: writer.of } : {}),
    })
    await this.#persist(entries)
    return ref
  }

  async delete(ref: string): Promise<void> {
    const entries = await this.#load()
    if (entries.get(ref)?.writer === 'lead') throw new Error('Lead keys must use the provider lifecycle.')
    if (entries.delete(ref)) await this.#persist(entries)
  }

  #leadProvider(provider: LeadCredentialProvider): void {
    if (provider !== 'anthropic') throw new Error('Unsupported Lead key provider.')
  }

  #leadProtection(): void {
    if (this.#cipher === unavailableCipher) throw new Error('Encrypted credential storage is not available on this machine.')
    if (this.#cipher.protection === plainCipher.protection) throw new Error('Lead key protection is unavailable. Configure the credential cipher.')
  }

  /** Renderer-safe projection: no key, reference, name, or decrypted value. */
  async leadStatus(provider: LeadCredentialProvider): Promise<LeadCredentialStatus> {
    this.#leadProvider(provider)
    const entry = [...(await this.#load()).values()].find(one => one.writer === 'lead' && one.provider === provider)
    const problem = entry === undefined ? null : this.#leadProblem(entry)
    return { configured: entry !== undefined, protection: entry?.protection ?? this.#cipher.protection, readable: problem !== 'unreadable', ...(problem === 'locked' ? { locked: true as const } : {}) }
  }

  /** Entries this host has decrypted. Only success is remembered: a failure is asked about again on the next call. */
  readonly #leadDecrypted = new WeakSet<StoredEntry>()
  /** A stored Lead key as its value, or why it cannot be had: written under another protection, or not released now. */
  #leadValue(entry: StoredEntry): { readonly value: string } | { readonly problem: 'unreadable' | 'locked' } {
    if ((entry.protection ?? plainCipher.protection) !== this.#cipher.protection) { this.#read(entry); return { problem: 'unreadable' } }
    let value: string
    try { value = this.#cipher.decrypt(Buffer.from(entry.blob, 'base64')) } catch { return { problem: 'locked' } }
    if (!value) return { problem: 'locked' }
    this.#leadDecrypted.add(entry)
    return { value }
  }
  #leadProblem(entry: StoredEntry): 'unreadable' | 'locked' | null {
    if (this.#leadDecrypted.has(entry)) return null
    const read = this.#leadValue(entry)
    return 'problem' in read ? read.problem : null
  }

  /** The service stops its old child before calling either provider mutation. */
  async storeLead(provider: LeadCredentialProvider, value: string): Promise<void> {
    this.#leadProvider(provider)
    this.#leadProtection()
    if (value.length === 0) throw new Error('An empty Lead key is not stored.')
    let blob: string
    try { blob = this.#cipher.encrypt(value).toString('base64') }
    catch { throw new Error('Lead key protection is unavailable. Configure the credential cipher.') }
    const entries = await this.#load()
    for (const [ref, entry] of entries) if (entry.writer === 'lead' && entry.provider === provider) entries.delete(ref)
    entries.set(`cred_${randomBytes(9).toString('hex')}`, {
      name: `lead:${provider}`, createdAt: Date.now(), writer: 'lead', provider,
      blob, protection: this.#cipher.protection,
    })
    await this.#persist(entries)
  }

  async deleteLead(provider: LeadCredentialProvider): Promise<void> {
    this.#leadProvider(provider)
    const entries = await this.#load()
    let changed = false
    for (const [ref, entry] of entries) if (entry.writer === 'lead' && entry.provider === provider) {
      entries.delete(ref)
      changed = true
    }
    if (changed) await this.#persist(entries)
  }

  /** Host-only: deliver directly over framed child stdin, never through the wire. */
  async resolveLead(provider: LeadCredentialProvider): Promise<string> {
    this.#leadProvider(provider)
    this.#leadProtection()
    const entry = [...(await this.#load()).values()].find(one => one.writer === 'lead' && one.provider === provider)
    if (!entry) throw leadKeyError('missing', 'No Lead key is configured for this provider.')
    const read = this.#leadValue(entry)
    if ('value' in read) return read.value
    throw read.problem === 'unreadable'
      ? leadKeyError('unreadable', 'Lead provider key is unavailable. Enter it again with the current protection.')
      : leadKeyError('locked', 'Lead provider key is unavailable. The keystore did not release it.')
  }

  /**
   * Host-internal only. The single caller is the gateway supervisor, which
   * feeds the value to the gateway child over stdin. Never dispatch this from
   * the wire, and never put its result in a log, an event, or an error.
   */
  /**
   * The name an agent's secret is stored under. Deterministic, so the shell
   * can store and clear one without tracking references, and readable in the
   * credential list: `agent:dsh:DEEPSEEK_API_KEY`.
   */
  static secretName(runtime: string, env: string): string {
    return `agent:${runtime}:${env}`
  }

  /**
   * The runtime a stored name belongs to, or `null` for anything else.
   *
   * The other half of `secretName`, and deliberately beside it: a caller that
   * needs to know what a credential is asks this class, which is the one that
   * decided. A runtime id has no colons, so the shape is exact — a route key
   * a user happened to call `agent:something` is not two colons deep and does
   * not match.
   */
  static agentOf(name: string): string | null {
    /* Only for entries written before `store` recorded it. Strict about the
       whole shape rather than the first two parts: a route key's name is the
       user's own with ` key` appended, so the environment half of a real
       agent secret never contains whitespace and a mis-shaped route key
       never matches. */
    const found = /^agent:([^\s:]+):[^\s:]+$/.exec(name)
    return found?.[1] ?? null
  }

  /** Loads the file so `peek` can answer without awaiting. */
  async warm(): Promise<void> {
    await this.#load()
  }

  /**
   * A stored value by name, synchronously, for the one caller that cannot
   * await: building a child process's environment at spawn. Host-side only —
   * nothing on the wire reaches this, and `warm()` must have run.
   */
  peek(name: string): string | undefined {
    for (const entry of this.#entries?.values() ?? []) {
      if (entry.name === name && entry.writer !== 'lead') return this.#read(entry)
    }
    return undefined
  }

  /**
   * A stored blob as a value, or nothing when this host cannot read it.
   *
   * Unreadable is a real state, not an error: a key stored by the standalone
   * host is protected by file permissions alone, and the desktop shell's
   * keystore cipher cannot decrypt it (nor the reverse). Reporting that as
   * "no key" makes the shell offer the field again, which fixes it; throwing
   * took down the whole account read instead.
   */
  #read(entry: StoredEntry): string | undefined {
    const wrote = entry.protection ?? plainCipher.protection
    if (wrote !== this.#cipher.protection) {
      if (!this.#warned.has(entry.name)) {
        this.#warned.add(entry.name)
        this.#onUnreadable?.(entry.name, wrote, this.#cipher.protection)
      }
      return undefined
    }
    try {
      return this.#cipher.decrypt(Buffer.from(entry.blob, 'base64'))
    } catch {
      return undefined
    }
  }

  readonly #warned = new Set<string>()
  #onUnreadable: ((name: string, wrote: string, reader: string) => void) | undefined

  /** Told once per name when a stored secret cannot be read here. */
  onUnreadable(listener: (name: string, wrote: string, reader: string) => void): void {
    this.#onUnreadable = listener
  }

  /** Stores an agent's secret under a fixed name, replacing whatever was there. */
  async put(name: string, value: string, agent: string): Promise<void> {
    const trimmed = name.trim()
    if (trimmed.length === 0) throw new Error('A credential needs a name.')
    if (value.length === 0) throw new Error('An empty credential protects nothing; not stored.')
    const entries = await this.#load()
    for (const [ref, entry] of entries) if (entry.name === trimmed && entry.writer !== 'lead') entries.delete(ref)
    const ref = `cred_${randomBytes(9).toString('hex')}`
    entries.set(ref, {
      name: trimmed,
      createdAt: Date.now(),
      blob: this.#cipher.encrypt(value).toString('base64'),
      protection: this.#cipher.protection,
      writer: 'agent',
      agent,
    })
    await this.#persist(entries)
  }

  /** Removes every entry with this name; absent is success. */
  async forget(name: string): Promise<void> {
    const entries = await this.#load()
    let changed = false
    for (const [ref, entry] of entries) {
      if (entry.name === name && entry.writer !== 'lead') {
        entries.delete(ref)
        changed = true
      }
    }
    if (changed) await this.#persist(entries)
  }

  async resolve(ref: string): Promise<string> {
    const entry = (await this.#load()).get(ref)
    if (!entry) throw new Error('That credential no longer exists. Add it again in Settings.')
    if (entry.writer === 'lead') throw new Error('Lead keys must use the provider lifecycle.')
    const value = this.#read(entry)
    if (value === undefined) {
      throw new Error(
        `${entry.name} was stored with different protection (${entry.protection ?? plainCipher.protection}) and cannot be read here. Enter it again.`,
      )
    }
    return value
  }

  async #load(): Promise<Map<string, StoredEntry>> {
    if (this.#entries) return this.#entries
    if (this.#loading) return this.#loading
    this.#loading = (async () => {
      try {
        const raw = JSON.parse(await readFile(this.#path, 'utf8')) as unknown
        const entries = new Map<string, StoredEntry>()
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [ref, entry] of Object.entries(raw)) {
            if (
              entry &&
              typeof entry === 'object' &&
              typeof (entry as StoredEntry).name === 'string' &&
              typeof (entry as StoredEntry).blob === 'string'
            ) {
              entries.set(ref, entry as StoredEntry)
            }
          }
        }
        this.#entries = entries
      } catch {
        this.#entries = new Map()
      } finally {
        this.#loading = null
      }
      return this.#entries
    })()
    return this.#loading
  }

  async #persist(entries: Map<string, StoredEntry>): Promise<void> {
    const snapshot = JSON.stringify(Object.fromEntries(entries), null, 2)
    const previous = this.#writes
    const current = (async () => {
      await previous.catch(() => {})
      await mkdir(dirname(this.#path), { recursive: true })
      const temp = `${this.#path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
      await writeFile(temp, snapshot, { mode: 0o600 })
      await chmod(temp, 0o600)
      await rename(temp, this.#path)
    })()
    this.#writes = current.catch(() => {})
    await current
  }
}

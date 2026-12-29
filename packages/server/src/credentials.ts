import { signInSite, type NewSignIn, type PluginSecretDeclaration, type PluginSecretKind, type PluginSecretOwner, type PluginSecretStatus, type PluginSecretValue, type PluginSecretsView, type SavedSignIn, type SignInsView } from '@harnessdesk/protocol'
import { decodeSeed } from './time-code.js'
import { randomUUID, randomBytes } from 'node:crypto'
import { readSavedFile, readSavedFileSync, savedRecord, writeHomeFile } from './home-file.js'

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
  /**
   * Set when this cipher is a fallback because the OS keystore cannot be used: a sentence that names what is missing
   * and what fixes it, such as an unlocked keyring. A refusal that needs the keystore says it in place of its own.
   */
  readonly unavailable?: string
  encrypt(plaintext: string): Buffer
  decrypt(blob: Buffer): string
}

/** The development fallback: file permissions are the only protection. */
export const plainCipher: CredentialCipher = {
  protection: 'file permissions only',
  encrypt: (plaintext) => Buffer.from(plaintext, 'utf8'),
  decrypt: (blob) => blob.toString('utf8'),
}

/** A background host with no passphrase set (`host-key.ts`). Do not read or write clear bytes. */
export const unavailableCipher: CredentialCipher = {
  protection: 'Encrypted storage unavailable',
  encrypt: () => { throw new Error('Encrypted credential storage is not available on this machine.') },
  decrypt: () => { throw new Error('Encrypted credential storage is not available on this machine.') },
}

/** What a store is asked to seal and open again. Fixed, harmless and written nowhere. */
const STORE_WORD = 'keystore check'
/**
 * A keystore that takes this long over one answer is waiting for something: a prompt, or a bus that does not reply. The
 * keystore is asked synchronously, so nothing can cut an answer short. What the desk asks by itself gets no second
 * question after a slow one; a person who pressed waits for the answer, however long it takes.
 */
const STORE_SLOW_MS = 500

/** Whether the store can seal a word and give the same word back now: it is open, whatever it says of one old blob. */
const askStore = (cipher: CredentialCipher, pressed: boolean): 'open' | 'closed' | 'slow' => {
  if (cipher.unavailable !== undefined) return 'closed'
  const began = performance.now()
  try {
    const sealed = cipher.encrypt(STORE_WORD)
    if (!pressed && performance.now() - began >= STORE_SLOW_MS) return 'slow'
    return cipher.decrypt(sealed) === STORE_WORD ? 'open' : 'closed'
  } catch { return 'closed' }
}
/** The same question for a press of its own. */
export const storeAnswers = (cipher: CredentialCipher): boolean => askStore(cipher, true) === 'open'

/**
 * Why a sealed blob gave no value. `locked`: the store does not open a word of its own either, which may pass. `lost`:
 * the store is open and this blob alone stays closed, sealed with a key it no longer has. `slow`: the store took too
 * long to be asked which of the two it is; only a press asks on.
 */
export type SealedProblem = 'lost' | 'locked' | 'slow'
/** `pressed`: the person asked for this and waits. A blob is tried once more before it is called lost, since the store may have been unlocked in between. */
export const openSealed = (cipher: CredentialCipher, blob: Buffer, pressed = false): { readonly value: string } | { readonly problem: SealedProblem } => {
  const open = () => { try { return cipher.decrypt(blob) } catch { return '' } }
  const began = performance.now()
  let value = open()
  if (value) return { value }
  if (!pressed && performance.now() - began >= STORE_SLOW_MS) return { problem: 'slow' }
  const store = askStore(cipher, pressed)
  if (store !== 'open') return { problem: store === 'slow' ? 'slow' : 'locked' }
  value = open()
  return value ? { value } : { problem: 'lost' }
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
  | { readonly kind: 'signIn' }
  | { readonly kind: 'gateway' }
  | { readonly kind: 'endpoint' }
  | { readonly kind: 'lead'; readonly provider: LeadCredentialProvider }

/** Slice 1 has one provider. No agent credential is an implicit fallback. */
export type LeadCredentialProvider = 'anthropic'
export interface LeadCredentialStatus {
  readonly configured: boolean
  readonly protection: string
  /**
   * False only when the stored key cannot be read here again: it is under another protection than this host's cipher,
   * or the keystore is open and this key alone stays closed (sealed with a key the keystore no longer has). Entering
   * it again is the one fix. True whenever there is no key; a status without the
   * field (a test's stand-in broker) is read as readable.
   */
  readonly readable?: boolean
  /**
   * The cipher threw when asked for the key just now, and does not answer otherwise either: a locked keystore, or one
   * that allows no interaction after sleep. Nothing is known about the key itself, so this is never remembered: the next call asks again.
   */
  readonly locked?: true
}
/**
 * Why `resolveLead` has no key to give. `missing`: none is stored. `unreadable`: it was stored under another
 * protection, or sealed with a key the open keystore no longer has, which is final. `locked`: the cipher would not
 * decrypt it this time, which may pass. A code, never a value.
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
  /** The password entry owns the record and the optional second secret. */
  readonly signIn?: Omit<SavedSignIn, 'hasCode'> & { readonly codeRef?: string }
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
  /** A plugin's secret: whose plugin, which declared secret, and what the person said about the account. */
  readonly plugin?: { readonly id: string; readonly secret: string; readonly kind: PluginSecretKind; readonly owner: PluginSecretOwner; readonly role: string }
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
  /** Entries of a shape this build does not know. Saved back as they were read. */
  #others: Record<string, unknown> = {}
  #loading: Promise<Map<string, StoredEntry>> | null = null
  #writes: Promise<void> = Promise.resolve()
  /** The save asked for last. The ones before it are the past: it carries their changes too. */
  #latest = 0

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
      .filter(([, entry]) => entry.writer !== 'signIn' && entry.writer !== 'pluginSecret')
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
    if (writer.kind === 'signIn') throw new Error('Use Saved sign-ins to manage this credential.')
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
    if (entries.get(ref)?.writer === 'signIn') throw new Error('Use Saved sign-ins to manage this credential.')
    if (entries.get(ref)?.writer === 'lead') throw new Error('Lead keys must use the provider lifecycle.')
    if (entries.get(ref)?.writer === 'pluginSecret') throw new Error("Use the plugin's settings to manage this secret.")
    if (entries.delete(ref)) await this.#persist(entries)
  }

  get #canSaveSignIns(): boolean {
    return this.#cipher.unavailable === undefined && this.protection !== plainCipher.protection && this.protection !== unavailableCipher.protection
  }

  /** The protection as a person reads it. A locked cipher keeps the name its entries carry, so the lock is said beside it. */
  get #shownProtection(): string {
    return this.#cipher.unavailable === undefined || this.protection === plainCipher.protection || this.protection === unavailableCipher.protection
      ? this.protection : `${this.protection}, locked`
  }

  /** Why nothing can be sealed now: what the cipher says would fix it, or the caller's own words. */
  #cannotSeal(otherwise: string): Error { return new Error(this.#cipher.unavailable ?? otherwise) }

  async signIns(): Promise<SignInsView> {
    const items: SavedSignIn[] = []
    for (const entry of (await this.#load()).values()) {
      if (entry.writer !== 'signIn' || !entry.signIn) continue
      const { id, site, label, username, createdAt, lastUsed, codeRef } = entry.signIn
      items.push({ id, site, label, username, createdAt, lastUsed, hasCode: !!codeRef })
    }
    return { items, protection: this.#shownProtection, available: this.#canSaveSignIns }
  }

  #encrypted(value: string): string {
    if (!this.#canSaveSignIns) throw this.#cannotSeal(`Cannot save a sign-in with this protection (${this.protection}).`)
    if (!value) throw new Error('Enter a password.')
    try { return this.#cipher.encrypt(value).toString('base64') }
    catch { throw new Error('Could not encrypt the sign-in. Check that secure storage is available.') }
  }

  async addSignIn(input: NewSignIn): Promise<SignInsView> {
    const site = signInSite(input.site, true)
    if (!site) throw new Error('Use an HTTPS or local site.')
    const username = input.username.trim()
    if (!username || /[\p{Cc}\p{Bidi_Control}]/u.test(username)) throw new Error('Enter a username without control characters.')
    if (input.seed !== undefined) decodeSeed(input.seed)
    const entries = await this.#load()
    for (const entry of entries.values()) {
      if (entry.signIn?.site === site.key && entry.signIn.username === username) throw new Error('That username is already saved for this site.')
    }
    const id = randomUUID()
    const createdAt = Date.now()
    const common = { writer: 'signIn', createdAt, protection: this.protection }
    const blob = this.#encrypted(input.password)
    const codeRef = input.seed ? 'cred_' + randomUUID() : undefined
    if (codeRef) entries.set(codeRef, { ...common, name: 'One-time-code key', blob: this.#encrypted(input.seed!) })
    entries.set('cred_' + randomUUID(), {
      ...common, name: 'Saved password', blob,
      signIn: { id, site: site.key, label: site.label, username, createdAt, codeRef },
    })
    await this.#persist(entries)
    return this.signIns()
  }

  #signIn(entries: Map<string, StoredEntry>, id: string) {
    for (const [ref, entry] of entries) {
      if (entry.writer === 'signIn' && entry.signIn?.id === id) return { ref, entry, record: entry.signIn }
    }
    throw new Error('This saved sign-in no longer exists.')
  }

  async replaceSignIn(id: string, password: string): Promise<SignInsView> {
    const entries = await this.#load()
    const { ref, entry } = this.#signIn(entries, id)
    entries.set(ref, { ...entry, protection: this.protection, blob: this.#encrypted(password) })
    await this.#persist(entries)
    return this.signIns()
  }

  async removeSignIn(id: string): Promise<SignInsView> {
    const entries = await this.#load()
    const { ref, record } = this.#signIn(entries, id)
    if (record.codeRef && entries.get(record.codeRef)?.writer === 'signIn') entries.delete(record.codeRef)
    entries.delete(ref)
    await this.#persist(entries)
    return this.signIns()
  }

  async usedSignIn(id: string): Promise<void> {
    const entries = await this.#load()
    const { ref, entry, record } = this.#signIn(entries, id)
    entries.set(ref, { ...entry, signIn: { ...record, lastUsed: Date.now() } })
    await this.#persist(entries)
  }

  /** Only the approved host action resolves a record. Generic credential references cannot. */
  async resolveSignIn(id: string) {
    if (!this.#canSaveSignIns) throw this.#cannotSeal(this.protection)
    const entries = await this.#load()
    const { entry, record } = this.#signIn(entries, id)
    const code = record.codeRef ? entries.get(record.codeRef) : undefined
    const password = this.#open(entry), seed = code && code.writer === 'signIn' && !code.signIn ? this.#open(code) : undefined
    // Replacing the password leaves a one-time-code key as it is, so the way out that always works is to add it again.
    if ('problem' in password && password.problem === 'lost' || seed && 'problem' in seed && seed.problem === 'lost')
      throw new Error('This saved sign-in can no longer be read on this computer. Ask the person to remove it in Settings › Browser › Saved sign-ins and add it again, or use browser_handoff.')
    if ('problem' in password || (record.codeRef && (!seed || 'problem' in seed))) throw new Error('Secure storage could not unlock this sign-in.')
    return { password: password.value, seed: seed && 'value' in seed ? seed.value : undefined }
  }

  // --------------------------------------------------------- plugin secrets
  //
  // A plugin's secrets are entries of their own kind (`writer: 'pluginSecret'`),
  // stored under the same cipher and the same rule as saved sign-ins: only
  // where the host can encrypt them. The value is the kind's fields as JSON,
  // encrypted as one blob. Nothing below returns a value except
  // `resolvePluginSecret`, which the host's signer alone calls.

  #pluginEntry(entries: Map<string, StoredEntry>, pluginId: string, name: string): [string, StoredEntry] | undefined {
    for (const pair of entries) if (pair[1].writer === 'pluginSecret' && pair[1].plugin?.id === pluginId && pair[1].plugin.secret === name) return pair
    return undefined
  }

  /** What each declared secret is: set or not, whose and its role. Never a value. */
  async pluginSecrets(pluginId: string, declared: readonly PluginSecretDeclaration[]): Promise<PluginSecretsView> {
    const entries = await this.#load()
    const items = declared.map((secret): PluginSecretStatus => {
      const stored = this.#pluginEntry(entries, pluginId, secret.name)?.[1].plugin
      const set = stored !== undefined && stored.kind === secret.kind
      return {
        name: secret.name,
        label: secret.label,
        kind: secret.kind,
        set,
        ...(set ? { owner: stored.owner, ...(stored.role ? { role: stored.role } : {}) } : {}),
        ...(secret.hosts ? { hosts: secret.hosts } : {}),
        ...(secret.read ? { read: true as const } : {}),
      }
    })
    // What uninstalling would also delete: stored under this id, but not as anything declared now.
    let undeclared = 0
    for (const entry of entries.values()) {
      const stored = entry.writer === 'pluginSecret' && entry.plugin?.id === pluginId ? entry.plugin : undefined
      if (stored && !declared.some(secret => secret.name === stored.secret && secret.kind === stored.kind)) undeclared++
    }
    return { pluginId, items, ...(undeclared ? { undeclared } : {}), protection: this.#shownProtection, available: this.#canSaveSignIns }
  }

  /** Stores or replaces one declared secret's value. The declaration is the host's record, never the caller's. */
  async putPluginSecret(
    pluginId: string,
    declared: PluginSecretDeclaration,
    value: PluginSecretValue,
    owner: PluginSecretOwner,
    role: string,
  ): Promise<void> {
    if (!this.#canSaveSignIns) throw this.#cannotSeal(`Cannot store a plugin secret with this protection (${this.protection}).`)
    if (value.kind !== declared.kind) throw new Error(`"${declared.label}" takes a ${declared.kind} secret.`)
    let blob: string
    try { blob = this.#cipher.encrypt(JSON.stringify(value)).toString('base64') }
    catch { throw new Error('Could not encrypt the secret. Check that secure storage is available.') }
    const entries = await this.#load()
    const existing = this.#pluginEntry(entries, pluginId, declared.name)
    if (existing) entries.delete(existing[0])
    entries.set(`cred_${randomBytes(9).toString('hex')}`, {
      name: `plugin:${pluginId}:${declared.name}`,
      createdAt: Date.now(),
      writer: 'pluginSecret',
      plugin: { id: pluginId, secret: declared.name, kind: declared.kind, owner, role: role.trim().slice(0, 120) },
      blob,
      protection: this.#cipher.protection,
    })
    await this.#persist(entries)
  }

  /** Forgets one secret, or every secret of a plugin when no name is given. Absent is success. */
  async removePluginSecret(pluginId: string, name?: string): Promise<void> {
    const entries = await this.#load()
    let changed = false
    for (const [ref, entry] of entries) {
      if (entry.writer === 'pluginSecret' && entry.plugin?.id === pluginId && (name === undefined || entry.plugin.secret === name)) {
        entries.delete(ref)
        changed = true
      }
    }
    if (changed) await this.#persist(entries)
  }

  /** The name and kind of each secret stored for a plugin id. Never a value. */
  async keptPluginSecrets(pluginId: string): Promise<readonly { readonly name: string; readonly kind: string }[]> {
    const kept: { name: string; kind: string }[] = []
    for (const entry of (await this.#load()).values()) {
      if (entry.writer === 'pluginSecret' && entry.plugin?.id === pluginId) kept.push({ name: entry.plugin.secret, kind: entry.plugin.kind })
    }
    return kept
  }

  /** Whether one secret is set, whose and its role: what a plugin may be told. */
  async pluginSecretStatus(pluginId: string, name: string): Promise<{ readonly set: boolean; readonly owner?: PluginSecretOwner; readonly role?: string }> {
    const stored = this.#pluginEntry(await this.#load(), pluginId, name)?.[1].plugin
    return stored ? { set: true, owner: stored.owner, ...(stored.role ? { role: stored.role } : {}) } : { set: false }
  }

  /**
   * Host-only: a plugin secret's value, for the signer that builds a
   * request's header. Never dispatched from the wire, and its result never
   * goes in a log, an event or an error. Null when nothing is stored, or when
   * this host cannot read what is.
   */
  async resolvePluginSecret(pluginId: string, name: string): Promise<PluginSecretValue | null> {
    if (!this.#canSaveSignIns) return null
    const found = this.#pluginEntry(await this.#load(), pluginId, name)
    if (!found) return null
    const text = this.#read(found[1])
    if (text === undefined) return null
    try {
      const value = JSON.parse(text) as PluginSecretValue
      return value && typeof value === 'object' && value.kind === found[1].plugin?.kind ? value : null
    } catch {
      return null
    }
  }

  #leadProvider(provider: LeadCredentialProvider): void {
    if (provider !== 'anthropic') throw new Error('Unsupported Lead key provider.')
  }

  #leadProtection(): void {
    if (this.#cipher.protection === unavailableCipher.protection) throw new Error('Encrypted credential storage is not available on this machine.')
    if (this.#cipher.protection === plainCipher.protection) throw new Error('Lead key protection is unavailable. Configure the credential cipher.')
  }

  /** Renderer-safe projection: no key, reference, name, or decrypted value. `pressed`: the person asked, and waits for a slow keystore. */
  async leadStatus(provider: LeadCredentialProvider, pressed = false): Promise<LeadCredentialStatus> {
    this.#leadProvider(provider)
    const entry = [...(await this.#load()).values()].find(one => one.writer === 'lead' && one.provider === provider)
    const problem = entry === undefined ? null : this.#leadProblem(entry, pressed)
    return { configured: entry !== undefined, protection: entry?.protection ?? this.#cipher.protection, readable: problem !== 'unreadable', ...(problem === 'locked' ? { locked: true as const } : {}) }
  }

  /** Entries this host has decrypted. Only success is remembered: a failure is asked about again on the next call. */
  readonly #leadDecrypted = new WeakSet<StoredEntry>()
  /** Entries the open keystore was found to have lost. It answers only for a store too slow to be asked again. */
  readonly #leadLost = new WeakSet<StoredEntry>()
  /**
   * A stored Lead key as its value, or why it cannot be had: lost to this host, or not released now. A key this host
   * has decrypted once is never called lost.
   */
  #leadValue(entry: StoredEntry, pressed = false): { readonly value: string } | { readonly problem: 'unreadable' | 'locked' } {
    const opened = this.#open(entry, pressed)
    if ('value' in opened) { this.#leadDecrypted.add(entry); return opened }
    if (opened.problem === 'lost' && !this.#leadDecrypted.has(entry)) this.#leadLost.add(entry)
    else if (opened.problem !== 'slow') this.#leadLost.delete(entry)
    return { problem: this.#leadLost.has(entry) ? 'unreadable' : 'locked' }
  }
  #leadProblem(entry: StoredEntry, pressed: boolean): 'unreadable' | 'locked' | null {
    if (this.#leadDecrypted.has(entry)) return null
    const read = this.#leadValue(entry, pressed)
    return 'problem' in read ? read.problem : null
  }

  /** The service stops its old child before calling either provider mutation. */
  async storeLead(provider: LeadCredentialProvider, value: string): Promise<void> {
    this.#leadProvider(provider)
    this.#leadProtection()
    if (value.length === 0) throw new Error('An empty Lead key is not stored.')
    let blob: string
    try { blob = this.#cipher.encrypt(value).toString('base64') }
    catch { throw this.#cannotSeal('Lead key protection is unavailable. Configure the credential cipher.') }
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
      if (entry.name === name && entry.writer !== 'lead' && entry.writer !== 'signIn' && entry.writer !== 'pluginSecret') return this.#read(entry)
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

  /** The same blob with the reason when there is no value. One another protection wrote is lost to this host. */
  #open(entry: StoredEntry, pressed = false): ReturnType<typeof openSealed> {
    if ((entry.protection ?? plainCipher.protection) !== this.#cipher.protection) { this.#read(entry); return { problem: 'lost' } }
    return openSealed(this.#cipher, Buffer.from(entry.blob, 'base64'), pressed)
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
    // Sealed before the old entry goes: a cipher that refuses, as a locked host's does, must leave what is stored.
    const blob = this.#cipher.encrypt(value).toString('base64')
    const entries = await this.#load()
    for (const [ref, entry] of entries) if (entry.name === trimmed && entry.writer !== 'lead' && entry.writer !== 'signIn' && entry.writer !== 'pluginSecret') entries.delete(ref)
    const ref = `cred_${randomBytes(9).toString('hex')}`
    entries.set(ref, {
      name: trimmed,
      createdAt: Date.now(),
      blob,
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
      if (entry.name === name && entry.writer !== 'lead' && entry.writer !== 'signIn' && entry.writer !== 'pluginSecret') {
        entries.delete(ref)
        changed = true
      }
    }
    if (changed) await this.#persist(entries)
  }

  async resolve(ref: string): Promise<string> {
    const entry = (await this.#load()).get(ref)
    if (!entry) throw new Error('That credential no longer exists. Add it again in Settings.')
    if (entry.writer === 'signIn') throw new Error('Use Saved sign-ins to manage this credential.')
    if (entry.writer === 'lead') throw new Error('Lead keys must use the provider lifecycle.')
    if (entry.writer === 'pluginSecret') throw new Error("Use the plugin's settings to manage this secret.")
    const value = this.#read(entry)
    if (value === undefined) {
      // Locked, not lost: this key store opens it again once it can, so entering it anew is not the fix.
      if (this.#cipher.unavailable && (entry.protection ?? plainCipher.protection) === this.#cipher.protection) throw new Error(this.#cipher.unavailable)
      throw new Error(
        `${entry.name} was stored with different protection (${entry.protection ?? plainCipher.protection}) and cannot be read here. Enter it again.`,
      )
    }
    return value
  }

  /** The stored keys. A file that cannot be read throws and is asked again next time: no key is called gone for it. */
  async #load(): Promise<Map<string, StoredEntry>> {
    if (this.#entries) return this.#entries
    this.#loading ??= readSavedFile(this.#path, text => this.#parse(text))
      .then(read => this.#keep(read)).finally(() => { this.#loading = null })
    return this.#loading
  }

  #parse(text: string): { entries: Map<string, StoredEntry>; others: Record<string, unknown> } {
    const entries = new Map<string, StoredEntry>(), others: Record<string, unknown> = {}
    for (const [ref, entry] of Object.entries(savedRecord(this.#path, text)) as [string, Partial<StoredEntry> | null][]) {
      if (typeof entry?.name === 'string' && typeof entry.blob === 'string') entries.set(ref, entry as StoredEntry)
      else others[ref] = entry
    }
    // An empty list is one whose last key was deleted, and a named entry this build cannot use is a newer one's. Anything else is damage.
    const unusable = Object.values(others) as (Partial<StoredEntry> | null)[]
    if (entries.size === 0 && unusable.length > 0 && !unusable.some(entry => typeof entry?.name === 'string')) throw new TypeError('Not a list of keys')
    return { entries, others }
  }

  #keep(read: { entries: Map<string, StoredEntry>; others: Record<string, unknown> } | undefined): Map<string, StoredEntry> {
    this.#others = read?.others ?? {}
    return this.#entries = read?.entries ?? new Map<string, StoredEntry>()
  }

  /** Rejects when the disk did not take it. The list is then read again, so it never shows what is not saved. */
  async #persist(entries: Map<string, StoredEntry>): Promise<void> {
    const snapshot = JSON.stringify({ ...this.#others, ...Object.fromEntries(entries) }, null, 2)
    const mine = this.#latest += 1
    const current = this.#writes.then(() => writeHomeFile(this.#path, snapshot, 0o600)).catch((error: unknown) => {
      // At once and in one step: a key can be asked for without a wait (`peek`).
      if (mine === this.#latest) {
        this.#entries = null
        try { this.#keep(readSavedFileSync(this.#path, text => this.#parse(text))) } catch { /* The next use reads it, and says why it cannot. */ }
      }
      throw error
    })
    this.#writes = current.catch(() => {})
    await current
  }
}

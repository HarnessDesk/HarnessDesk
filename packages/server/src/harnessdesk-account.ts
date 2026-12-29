import { loadAccountPicture, isAccountPictureDataUrl } from './account-picture.js'
import { mkdir, readFile, rename, writeFile, unlink, stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import {
  AccountProfile, UpdateAccountProfileRequest, CreateInviteResponse, DeskAccountResponse, DeskChallengeResponse, DeskId, DeskSessionResponse, DeviceId, Name, Ok, Secret32,
  PollDeskLinkResponse, RenameDeskResponse, SendPushRequest, SendPushResponse, StartDeskLinkResponse,
} from '@harnessdesk/contract'
import {
  b64u, fromB64u, generateSigningIdentity, idFromPub, randomBytes, relayDeskProofMessage, signingIdentityFromPkcs8,
  webDeskLinkProofMessage, webDeskProofMessage, type SigningIdentity,
} from '@harnessdesk/crypto'
import { RelayUnavailableError } from '@harnessdesk/phone-link'
import { ACCOUNT_SIGN_IN_LOST, accountUserActor, type HarnessDeskAccountStatus, type HostParams } from '@harnessdesk/protocol'
import { accountCloudUrl, accountRecordFile, accountSecretsFile } from './cloud-origin.js'
import { HomeFileReadError, readSavedFile, refuseNewerFile, writeHomeFile } from './home-file.js'
import { openSealed, storeAnswers, type CredentialCipher } from './credentials.js'
import type { StateStore } from './state.js'

/**
 * `relayUrl` and `relayToken` are absent from sessions saved before the relay was used; such a session, like one whose
 * relay token cannot be used (`reachesRelay`), is renewed when the relay needs it. `relayToken` is the only credential the relay sees: `token` works on the account API.
 */
interface Session { token: string; expiresAt: number; relayUrl?: string; relayToken?: string }

/** What the phone link needs to open the desk's relay socket. The desk key itself never leaves this class. */
export interface RelayAccess {
  readonly url: string
  readonly deskId: string
  readonly token: string
  /** Signs the relay's challenge, and nothing else, with the desk key. */
  prove(challenge: string): Promise<string>
}

/** A one-time invite for a pairing code, so a phone away from this network can link through the account. */
export interface PhoneInvite {
  readonly invite: string
  readonly api: string
  readonly relay: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

/** The relay origin an account session names, or undefined when it is not one this desk will connect to. */
export function relayOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  let url: URL
  try { url = new URL(value) } catch { return undefined }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'wss:' && !(loopback && url.protocol === 'ws:')) return undefined
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return undefined
  return url.origin
}

const RELAY_CHALLENGE = /^[A-Za-z0-9_-]{40,64}$/
/**
 * `deskId` is the record the account approved for this key when it is not the one the key names: an approval that
 * reused this computer's earlier record (`Pending.replaces`). Absent, the record is the key's own id.
 */
interface Secrets { version: 1; origin: string; key: string; deskId?: string; pending?: Pending; session?: Session; cached?: ReturnType<typeof DeskAccountResponse.parse>; picture?: { source: string; data: string } }
/** `replaces` is the earlier record this sign-in asked the account to reuse, and the only other id its approval may name. */
interface Pending { userCode: string; pollSecret: string; verifyUrl: string; expiresAt: number; intervalSeconds: number; replaces?: string }
/**
 * What this computer keeps of its account record outside the keystore (`#readRecord`): the record's id, once the
 * account named it, and a random secret whose hash the service keeps with the record.
 */
interface DeskRecordFile { deskId?: string; secret?: string }
interface Options {
  state: StateStore
  deskName?: string
  readPicture?: (url: string) => Promise<string | undefined>
  cipher?: CredentialCipher
  /** The service's origin, as the launcher chose it (`accountCloudUrl`); absent, `HARNESSDESK_CLOUD_URL` or production. */
  cloudUrl?: string
  /**
   * A service this desk stays on instead of `cloudUrl` while its sealed sign-in there holds a finished session and the
   * one for `cloudUrl` does not (`accountStayCloudUrl`). An identity saved by a sign-in that never finished does not
   * count. Signing out there returns the desk to `cloudUrl`.
   */
  staySignedInAt?: string
  openExternal?: (url: string) => Promise<void>
  changed: (status: HarnessDeskAccountStatus) => void
  fetch?: typeof fetch
  now?: () => number
  setTimer?: (fn: () => Promise<void>, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}
/** What a relay token may be: visible ASCII, so it fits an Authorization header as it is. */
const RELAY_TOKEN = /^[\x21-\x7e]{1,4096}$/
/**
 * Whether a session can reach the relay: it names one, with a token that is plain header text (any other could never be
 * sent) and is not the account token (which must never be). One test both asks the account again and refuses its
 * answer, so a saved session is never kept for a relay it would be turned down for.
 */
const reachesRelay = (session: Session): session is Session & { relayUrl: string; relayToken: string } =>
  !!session.relayUrl && !!session.relayToken && RELAY_TOKEN.test(session.relayToken) && session.relayToken !== session.token
/** The wait before a failed background read of the account is tried again; each failure in a row doubles it, up to the cap. */
const RETRY_SECONDS = 30
const RETRY_MAX_SECONDS = 15 * 60

class CloudUnreachableError extends Error {
  readonly wireCode = 'accountCloudUnreachable'
  /**
   * `neverReached`: the request did not get as far as the account service, because this computer had no way to it.
   * False when it may have been sent and nothing came back. The relay link reads it to tell a computer that is
   * offline, which it tries again soon, from an account that is not answering, which it leaves alone for longer.
   */
  constructor(message = 'HarnessDesk could not reach your account. Try again.', readonly neverReached = false) { super(message) }
}
class AccountConfirmationStaleError extends Error {
  readonly wireCode = 'accountConfirmationStale'
  constructor() { super('The signed-in account changed, so open Delete account again.') }
}
/** What a request fails with before any of it can have reached a server: no name, no route, nobody listening, no connection in time. */
const BEFORE_ANY_SERVER = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'EHOSTDOWN', 'ECONNREFUSED', 'EADDRNOTAVAIL', 'UND_ERR_CONNECT_TIMEOUT'])
/**
 * Whether a failed fetch never reached a server. Read from the cause the runtime gives: one of the codes above, or,
 * where several addresses were tried, every one of them. A failure that says nothing of the kind (a reset, a closed
 * socket, the request's own time limit) may have been sent, and is not taken for this.
 */
const neverReachedAServer = (error: unknown): boolean => {
  const cause = (error as { readonly cause?: unknown } | null)?.cause
  if (cause instanceof AggregateError) return cause.errors.length > 0 && cause.errors.every(one => BEFORE_ANY_SERVER.has(String((one as { readonly code?: unknown } | null)?.code)))
  return BEFORE_ANY_SERVER.has(String((cause as { readonly code?: unknown } | null)?.code))
}
class CloudError extends Error {
  constructor(readonly status: number) {
    super(status >= 500
      ? 'The HarnessDesk account service is unavailable. Try again later.'
      : 'HarnessDesk could not reach your account. Try again.')
  }
}
/** The HTTP status the account service refused a request with, or undefined when it was not reached or not refused. */
export const accountRefusalStatus = (error: unknown): number | undefined => error instanceof CloudError ? error.status : undefined

/** One sealed push for a phone the account linked to this desk: the service passes it on and can read none of it. */
export interface SealedPhonePush {
  readonly deviceId: string
  readonly kid: number
  readonly nonce: string
  readonly ciphertext: string
  readonly priority: 'high' | 'low'
  readonly collapse?: string
}
/** What the account service did with a push: handed to the phone's push service, no token for the phone, held back or refused. */
export type PhonePushStatus = 'sent' | 'unregistered' | 'throttled' | 'rejected'

/** Host-only account lifecycle. Nothing here depends on a runtime or gives a secret to a renderer. */
export class HarnessDeskAccount {
  readonly #options: Options
  /** The service in use: `cloudUrl`, or `staySignedInAt` while the desk is signed in there. */
  #base: URL
  readonly #configured: URL
  readonly #stay: URL | undefined
  readonly #fetch: typeof fetch
  #file: string
  /** This computer's record on the account, kept beside the sealed file and outside the keystore (`#readRecord`). */
  #recordFile: string
  #recordWrites: Promise<unknown> = Promise.resolve()
  #storageBlocked = false
  #unreadableFile: string | undefined
  /** The sealed bytes the open keystore was found to have lost. They answer only for a store too slow to be asked again. */
  #lostBytes: Buffer | undefined
  #loaded: Promise<void> | undefined
  #identity: SigningIdentity | undefined
  #secrets: Secrets | undefined
  #pictureSource: string | undefined
  #pending: Pending | undefined
  #snapshot: HarnessDeskAccountStatus
  /** The sign-in's next check on whether the browser approved it. */
  #timer: unknown
  /** A background read of the account waiting to run: Mobile's first read, or a failed read tried again. */
  #readTimer: unknown
  #watchPhones = false
  /** A restored sign-in whose first refresh failed keeps retrying until it reaches the account, whatever Mobile is. */
  #retryUntilConnected = false
  /** Background reads that failed in a row since the last one that reached the account: how long the next retry waits. */
  #failures = 0
  /** A read of the phones asked for and not started yet, which every later ask shares until it starts. */
  #nextRead: Promise<HarnessDeskAccountStatus> | undefined
  #generation = 0
  #closed = false
  #writes: Promise<void> = Promise.resolve()
  #mutations: Promise<unknown> = Promise.resolve()
  readonly #listeners = new Set<(status: HarnessDeskAccountStatus) => void>()

  constructor(options: Options) {
    this.#options = options
    this.#base = new URL(options.cloudUrl ?? accountCloudUrl({ source: false, env: process.env }))
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(this.#base.hostname)
    if ((this.#base.protocol !== 'https:' && !(loopback && this.#base.protocol === 'http:')) || this.#base.username || this.#base.password || this.#base.pathname !== '/' || this.#base.search || this.#base.hash) {
      throw new Error('HARNESSDESK_CLOUD_URL must be an HTTPS origin (HTTP loopback is allowed for local development).')
    }
    this.#configured = this.#base
    this.#stay = options.staySignedInAt === undefined ? undefined : new URL(options.staySignedInAt)
    this.#file = accountSecretsFile(options.state.directory, this.#base.origin)
    this.#recordFile = accountRecordFile(options.state.directory, this.#base.origin)
    this.#fetch = options.fetch ?? fetch
    this.#snapshot = this.#signedOut()
  }

  #desk() {
    const prefs = this.#options.state.state.preferences
    const savedName = Name.safeParse(prefs['accountDeskName'])
    return { name: savedName.success ? savedName.data : (Name.safeParse(this.#options.deskName).data ?? hostname().slice(0, 80)) || 'This desk', reachable: prefs['accountReachable'] === true }
  }
  /**
   * Signed out as it stands now. `held` says a sign-in is still saved here that this desk cannot use at the moment
   * (storage it could not open, a session it has not read the account with yet), so what rests on the sign-in having
   * ended, a paired browser's row for one, is left alone.
   */
  #signedOut(error?: string): HarnessDeskAccountStatus {
    return { status: 'signedOut', desk: this.#desk(), phones: [], ...(error ? { error } : {}), ...(this.#storageBlocked || this.#secrets?.session ? { held: true as const } : {}), ...(this.#unreadableFile ? { recoverableStorage: true as const } : {}) }
  }
  #emit(status: HarnessDeskAccountStatus) {
    this.#snapshot = status
    if (this.#closed) return
    this.#options.changed(status)
    for (const listener of this.#listeners) listener(status)
  }

  /** Status changes for the host's own use, such as the phone link starting or stopping its relay socket. */
  onChange(listener: (status: HarnessDeskAccountStatus) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
  #now() { return Math.floor((this.#options.now?.() ?? Date.now()) / 1000) }
  #encrypted() {
    const cipher = this.#options.cipher
    if (!cipher || cipher.protection === 'file permissions only') throw new Error(cipher?.unavailable ?? 'Sign in requires secure encrypted storage from the desktop app.')
    return cipher
  }
  async #persist() {
    const data = this.#secrets
    if (!data) return
    if (this.#storageBlocked) throw new Error(this.#blocked())
    const blob = this.#encrypted().encrypt(JSON.stringify(data))
    const file = this.#file
    const writing = this.#writes.catch(() => {}).then(() => writeHomeFile(file, blob, 0o600))
    this.#writes = writing
    await writing
  }
  /** `pressed`: the person asked for this and waits, so a slow keystore is asked all it takes (`openSealed`). */
  #load(remote = true, pressed = false) {
    return this.#loaded ??= (async () => {
      await this.#options.state.load()
      this.#snapshot = this.#signedOut()
      // No plaintext fallback, and no attempt to decrypt a desktop secret in a standalone host.
      if (!this.#options.cipher || this.#options.cipher.protection === 'file permissions only') {
        for (const file of [this.#file, join(this.#options.state.directory, 'account.sealed')]) {
          try { await stat(file); this.#blockStorage(); break }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { this.#blockStorage(); break } }
        }
        return
      }
      if (this.#stay && this.#stay.origin !== this.#base.origin) {
        const kept = accountSecretsFile(this.#options.state.directory, this.#stay.origin)
        if (!await this.#holdsSession(this.#file, this.#base.origin) && await this.#holdsSession(kept, this.#stay.origin)) this.#useService(this.#stay)
      }
      let bytes: Buffer
      let legacy = false
      try { bytes = await readFile(this.#file) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { this.#blockStorage(); return }
        const ignored = this.#options.state.state.preferences['accountLegacyIgnoredOrigins']
        if (Array.isArray(ignored) && ignored.includes(this.#base.origin)) return
        try { bytes = await readFile(join(this.#options.state.directory, 'account.sealed')); legacy = true }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.#blockStorage(); return }
      }
      // Lost: the store is open and this file is not a sign-in it can read. Only then may the person set the file aside.
      let lost = false
      try {
        const opened = openSealed(this.#encrypted(), bytes, pressed)
        if (!('problem' in opened) || opened.problem !== 'slow') this.#lostBytes = 'problem' in opened && opened.problem === 'lost' ? bytes : undefined
        lost = !('problem' in opened) || !!this.#lostBytes?.equals(bytes)
        if ('problem' in opened) throw new Error('sealed identity did not open')
        const data = JSON.parse(opened.value) as Secrets
        // A readable legacy identity belonging to another origin is left for that origin to migrate.
        if (legacy && typeof data?.origin === 'string' && data.origin !== this.#base.origin) return
        if (data.version !== 1 || data.origin !== this.#base.origin || typeof data.key !== 'string') throw new Error('invalid sealed identity')
        this.#identity = await signingIdentityFromPkcs8(fromB64u(data.key))
        lost = false
        this.#secrets = { version: 1, origin: data.origin, key: data.key,
          ...(DeskId.safeParse(data.deskId).success ? { deskId: data.deskId } : {}),
          ...(data.session && typeof data.session.token === 'string' && Number.isSafeInteger(data.session.expiresAt)
            ? { session: { token: data.session.token, expiresAt: data.session.expiresAt, ...(relayOrigin(data.session.relayUrl) ? { relayUrl: relayOrigin(data.session.relayUrl)! } : {}),
                ...(typeof data.session.relayToken === 'string' ? { relayToken: data.session.relayToken } : {}) } }
            : {}) }
        const pending = StartDeskLinkResponse.safeParse(data.pending)
        if (pending.success) {
          const replaces = DeskId.safeParse(data.pending?.replaces)
          this.#secrets.pending = { ...pending.data, ...(replaces.success ? { replaces: replaces.data } : {}) }
        }
        const cached = DeskAccountResponse.safeParse(data.cached)
        if (cached.success) this.#secrets.cached = cached.data
        if (typeof data.picture?.source === 'string' && isAccountPictureDataUrl(data.picture.data)) {
          this.#secrets.picture = data.picture
          this.#pictureSource = data.picture.source
        }
        if (legacy) {
          // Only a validated, decryptable blob moves. Never replace an existing origin's file.
          await writeFile(this.#file, bytes, { flag: 'wx', mode: 0o600, flush: true })
          await unlink(join(this.#options.state.directory, 'account.sealed')).catch(() => {})
        }
      } catch {
        this.#identity = undefined; this.#secrets = undefined
        if (lost) this.#unreadableFile = legacy ? join(this.#options.state.directory, 'account.sealed') : this.#file
        this.#blockStorage(); return
      }
      if (!legacy) await this.#removeLegacyDuplicate()
      if (this.#secrets?.session) {
        // A desk signed in before its record was kept outside the keystore keeps it now, while its key still opens.
        const recordError = this.#identity ? await this.#recordDeskId(this.#secrets.deskId ?? await idFromPub(this.#identity.pub)) : undefined
        const cached = this.#secrets.cached
        if (cached) this.#emit({ ...this.#signedIn(cached), ...(recordError ? { error: recordError } : {}) })
        if (!remote) return
        const generation = this.#generation
        try { await this.#refresh(generation) }
        catch {
          if (this.#current(generation) && this.#secrets?.session) {
            // With nothing cached the desk reads as signed out for now, said afresh so it carries that the session is still held.
            const unavailable = 'Your account is unavailable. Retrying when connected.'
            this.#emit(this.#snapshot.status === 'signedOut' ? this.#signedOut(unavailable) : { ...this.#snapshot, error: unavailable })
            this.#retryUntilConnected = true
            this.#retryLater(generation)
          }
        }
      } else if (this.#identity && remote) {
        // A process can quit after browser approval and before saving its first session.
        // Old sealed files have no pending record; proof of the existing key is sufficient to clean them up too.
        const generation = this.#generation
        const cleaned = await this.#cleanupUnfinished(this.#secrets?.pending, generation)
        if (cleaned && this.#current(generation) && this.#secrets) { delete this.#secrets.pending; await this.#persist() }
      }
    })()
  }
  /** Whether `file` is a readable sign-in to `origin` that finished: it holds a desk session, not only a saved key. */
  async #holdsSession(file: string, origin: string): Promise<boolean> {
    try {
      const data = JSON.parse(this.#encrypted().decrypt(await readFile(file))) as Partial<Secrets>
      return data?.version === 1 && data.origin === origin && typeof data.session?.token === 'string'
    } catch { return false }
  }
  async #removeLegacyDuplicate() {
    if (!this.#secrets) return
    const file = join(this.#options.state.directory, 'account.sealed')
    let bytes: Buffer
    try { bytes = await readFile(file) }
    catch { return } // Legacy cleanup cannot disable a valid origin identity.
    let data: Partial<Secrets>
    try { data = JSON.parse(this.#encrypted().decrypt(bytes)) as Partial<Secrets> }
    catch { return } // Opaque bytes are kept. The origin's sign-out marker prevents restoring them later.
    if (data?.version === 1 && data.origin === this.#base.origin && data.key === this.#secrets.key) await unlink(file).catch(() => {})
  }
  /**
   * This computer's record on the account, read from `#recordFile`: its id, once the account named it, and a random
   * secret. Neither is the desk key, so they live outside the keystore, where a desk whose sealed file can no longer
   * be opened still has them. Signing in again names that record (`StartDeskLinkRequest.replaces`) and shows the
   * secret, and the account reuses the record rather than add a second one of the same computer. The service keeps
   * only the secret's hash and decides; a record of another account is never reused.
   *
   * A damaged one is put aside and the computer signs in as a new one, except where `certain` asks for the record as it
   * was: then nothing is moved, and the action is refused.
   */
  async #readRecord(file = this.#recordFile, origin = this.#base.origin, certain = false): Promise<DeskRecordFile> {
    return await readSavedFile(file, raw => {
      try { return parseRecord(raw) }
      catch (error) {
        if (!certain || error instanceof HomeFileReadError) throw error
        throw new HomeFileReadError(file, undefined, 'is damaged, so it is not certain whose account this is. Sign out, sign in again, then try again.')
      }
    }) ?? {}
    function parseRecord(raw: string): DeskRecordFile {
      const data = JSON.parse(raw) as (DeskRecordFile & { version?: unknown; origin?: unknown }) | null
      refuseNewerFile(file, data?.version, 1)
      if (data?.version !== 1 || data.origin !== origin ||
          (data.deskId !== undefined && !DeskId.safeParse(data.deskId).success) ||
          (data.secret !== undefined && !Secret32.safeParse(data.secret).success)) {
        throw new TypeError('Invalid saved desk record')
      }
      const { deskId, secret } = data
      return { ...(deskId !== undefined ? { deskId } : {}), ...(secret !== undefined ? { secret } : {}) }
    }
  }
  /** Changes the record file one change at a time, best effort: a desk that cannot write it signs in as it did before. */
  #updateRecord(change: (record: DeskRecordFile) => DeskRecordFile | undefined): Promise<DeskRecordFile> {
    const file = this.#recordFile, origin = this.#base.origin
    const run = this.#recordWrites.catch(() => {}).then(async () => {
      // A change queued for a service this desk has since left is not made in the file of the one it is on now.
      if (file !== this.#recordFile) return {}
      const current = await this.#readRecord(file, origin)
      if (file !== this.#recordFile) return {}
      const next = change(current)
      if (next === undefined) {
        await unlink(file).catch(() => {})
        return {}
      }
      if (next.deskId === current.deskId && next.secret === current.secret) return current
      try {
        await writeHomeFile(file, JSON.stringify({ version: 1, origin, ...next }), 0o600)
        return next
      } catch { return current }
    })
    this.#recordWrites = run
    return run
  }
  /** The record this computer shows for sign-in, with a secret if it can be kept. */
  #ensureRecordSecret(): Promise<DeskRecordFile> {
    return this.#updateRecord(record => record.secret ? record : { ...record, secret: b64u(randomBytes(32)) })
  }
  /** Keeps the desk id, or reports why the record was left alone while the signed-in desk stays usable. */
  async #recordDeskId(deskId: string): Promise<string | undefined> {
    try {
      await this.#updateRecord(record => ({ ...record, deskId, secret: record.secret ?? b64u(randomBytes(32)) }))
    } catch (error) {
      if (!(error instanceof HomeFileReadError)) throw error
      return error.message
    }
  }
  /** An account deleted takes its records with it, so there is nothing left to reuse. */
  async #forgetRecord() { await this.#updateRecord(() => undefined) }
  /** The record this desk signs in as: the one an approval reused for this key, or the key's own. */
  async #deskId(): Promise<string> {
    const key = await this.#key()
    return this.#secrets?.deskId ?? await idFromPub(key.pub)
  }
  #blockStorage() {
    this.#storageBlocked = true
    this.#emit(this.#signedOut(this.#blocked()))
  }
  #storageAnswers(): boolean {
    try { return storeAnswers(this.#encrypted()) } catch { return false }
  }
  async #retryStorage(pressed: boolean) {
    if (!this.#storageBlocked) return
    this.#storageBlocked = false; this.#unreadableFile = undefined; this.#loaded = undefined
    await this.#load(true, pressed)
  }
  /** Recheck both the keystore and the file before preserving it under a unique name. */
  recoverStorage(): Promise<HarnessDeskAccountStatus> {
    return this.#serialize(async () => {
      await this.#retryStorage(true)
      const file = this.#unreadableFile
      if (!this.#storageBlocked) return this.#snapshot
      if (!file || !this.#storageAnswers()) {
        this.#unreadableFile = undefined
        this.#blockStorage()
        throw new Error('Secure storage is not ready. Try again when it is available.')
      }
      // A previously locked keystore may now open this file. Reload it before moving anything.
      this.#storageBlocked = false; this.#unreadableFile = undefined; this.#loaded = undefined
      await this.#load(true, true)
      if (this.#unreadableFile !== file || !this.#storageAnswers()) {
        if (this.#storageBlocked) throw new Error('Secure storage is not ready. Try again when it is available.')
        return this.#snapshot
      }
      try { await rename(file, `${file}.preserved-${randomUUID()}`) }
      catch { throw new Error('The saved account file could not be set aside. It was kept.') }
      this.#unreadableFile = undefined; this.#storageBlocked = false; this.#loaded = undefined
      await this.#load(false)
      if (!this.#storageBlocked && !this.#secrets) this.#emit(this.#signedOut())
      return this.#snapshot
    }, false)
  }
  /** Why the saved account cannot be opened, read when it is said: a keystore's reason can change while the app runs. */
  #blocked(): string | undefined {
    if (!this.#storageBlocked) return undefined
    if (this.#unreadableFile) return ACCOUNT_SIGN_IN_LOST
    const unavailable = this.#options.cipher?.unavailable
    return unavailable
      ? `Your encrypted account could not be opened, and the saved file was kept. ${unavailable}`
      : 'Your encrypted account could not be opened. The saved file was kept; restore access to secure storage before signing in again.'
  }
  async status(): Promise<HarnessDeskAccountStatus> { await this.#load(); if (this.#storageBlocked) return this.#serialize(async () => { await this.#retryStorage(false); return this.#snapshot }, false); return this.#snapshot }
  /**
   * Mobile on reads the account once, within a second, so the phone list starts current, and lets a failed read try
   * again. Nothing reads it on a timer after that: each read wakes the account's database, so the phone link asks for
   * a read when something says the list may have moved (`refreshPhones`). Turning Mobile off lets a retry already
   * waiting be the last.
   */
  watchPhones(on: boolean) {
    if (this.#watchPhones === on) return
    this.#watchPhones = on
    if (on) this.#readPhonesSoon()
  }
  /** Reads the account within a second, while phones are watched and the desk is signed in. */
  #readPhonesSoon() {
    if (!this.#watchPhones || this.#closed || !this.#secrets?.session || this.#pending) return
    const generation = this.#generation
    // A retry already waiting, perhaps for many minutes, gives way to this read, and the waits start again.
    this.#failures = 0
    this.#scheduleRead(generation, 1)
  }
  #serialize<T>(fn: () => Promise<T>, remote = true): Promise<T> {
    const next = this.#mutations.catch(() => {}).then(async () => {
      if (this.#closed) throw new Error('This desk is closing.')
      await this.#load(remote)
      return fn()
    })
    this.#mutations = next
    return next
  }
  async #request(path: string, body: unknown | undefined, token?: string): Promise<unknown> {
    let response: Response
    try {
      response = await this.#fetch(new URL(`/v1${path}`, this.#base).href, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch (error) { throw new CloudUnreachableError(undefined, neverReachedAServer(error)) }
    if (!response.ok) {
      if (path === '/desk-link/start' && response.status === 429) throw new Error('Too many attempts. Try again in a few minutes.')
      throw new CloudError(response.status)
    }
    try { return await response.json() } catch { throw new Error('HarnessDesk received an invalid account response.') }
  }
  #parse<T>(schema: { parse(value: unknown): T }, value: unknown): T {
    try { return schema.parse(value) }
    catch { throw new Error('HarnessDesk received an invalid account response.') }
  }
  #current(generation: number) { return !this.#closed && generation === this.#generation }
  #clear(timer: unknown): undefined {
    if (timer === undefined) return undefined
    if (this.#options.clearTimer) this.#options.clearTimer(timer)
    else clearTimeout(timer as ReturnType<typeof setTimeout>)
    return undefined
  }
  #stopTimer() { this.#timer = this.#clear(this.#timer) }
  #stopRead() { this.#readTimer = this.#clear(this.#readTimer) }
  /** Runs `fn` in `seconds`, after `fired` has said the timer is spent; undefined once the service is closed. */
  #start(fn: () => Promise<void>, seconds: number, fired: () => void): unknown {
    if (this.#closed) return undefined
    const safe = async () => {
      fired()
      if (this.#closed) return
      // Background metadata cannot overtake rename, unlink or sign out.
      await this.#serialize(fn).catch(() => {})
    }
    if (this.#options.setTimer) return this.#options.setTimer(safe, seconds * 1000)
    return setTimeout(() => { void safe() }, seconds * 1000).unref()
  }
  #schedule(fn: () => Promise<void>, seconds: number) {
    this.#stopTimer()
    this.#timer = this.#start(fn, seconds, () => { this.#timer = undefined })
  }
  #scheduleRead(generation: number, seconds: number) {
    this.#stopRead()
    this.#readTimer = this.#start(() => this.#refreshQuietly(generation), seconds, () => { this.#readTimer = undefined })
  }
  async #key() {
    if (this.#storageBlocked) throw new Error(this.#blocked())
    this.#encrypted()
    if (!this.#identity) {
      this.#identity = await generateSigningIdentity()
      this.#secrets = { version: 1, origin: this.#base.origin, key: b64u(await this.#identity.exportPkcs8()) }
      await this.#persist()
    }
    return this.#identity
  }
  signIn(): Promise<HarnessDeskAccountStatus> {
    const requestedGeneration = this.#generation
    return this.#serialize(async () => {
      await this.#retryStorage(true)
      if (requestedGeneration !== this.#generation) return this.#snapshot
      if (this.#snapshot.status === 'signedIn' || this.#pending || this.#secrets?.session) return this.#snapshot
      if (!this.#options.openExternal) throw new Error('Sign in is available in the desktop app.')
      const generation = ++this.#generation
      if (this.#storageBlocked) throw new Error(this.#blocked())
      this.#encrypted()
      const record = await this.#ensureRecordSecret()
      const key = await this.#key()
      const deskId = await idFromPub(key.pub)
      // The record this computer had before this key, if it had one, and the secret that shows it is this computer: the
      // account reuses that record when the account that owns it approves.
      const recordSecret = record.secret
      const recorded = this.#secrets?.deskId ?? record.deskId
      const replaces = recorded !== undefined && recorded !== deskId && recordSecret ? recorded : undefined
      if (!this.#current(generation)) return this.#snapshot
      const { challenge } = this.#parse(DeskChallengeResponse, await this.#request('/desk/challenge', {}))
      if (!this.#current(generation)) return this.#snapshot
      const started: Pending = { ...this.#parse(StartDeskLinkResponse, await this.#request('/desk-link/start', {
        deskPub: b64u(key.pub), name: this.#desk().name, challenge, sig: b64u(await key.sign(webDeskLinkProofMessage(deskId, challenge))),
        ...(replaces ? { replaces } : {}), ...(recordSecret ? { recordSecret } : {}),
      })), ...(replaces ? { replaces } : {}) }
      const page = new URL(started.verifyUrl)
      if (page.origin !== this.#base.origin || page.pathname !== '/link' || page.username || page.password || new URLSearchParams(page.hash.slice(1)).get('code') !== started.userCode) throw new Error('HarnessDesk returned an unexpected verification page.')
      if (!this.#current(generation)) return this.#snapshot
      if (started.expiresAt <= this.#now()) throw new Error('The sign-in code expired. Try again.')
      this.#pending = started
      this.#secrets!.pending = started
      await this.#persist()
      if (!this.#current(generation)) return this.#snapshot
      this.#emit({ status: 'pending', desk: this.#desk(), phones: [], pending: { userCode: started.userCode, verifyUrl: page.href, expiresAt: started.expiresAt } })
      this.#schedule(() => this.#poll(generation), Math.min(30, Math.max(1, started.intervalSeconds)))
      this.#open(page.href, generation)
      return this.#snapshot
    })
  }
  openSignIn() { return this.#serialize(async () => {
    if (this.#pending) this.#open(this.#pending.verifyUrl, this.#generation)
    return this.#snapshot
  }) }
  #opening = 0
  /**
   * Opens the sign-in page without holding the queue. Saying no browser opened can take the system a while (an
   * opener can wait on its own error dialog until the person closes it), and Cancel or a poll must not wait behind
   * it. A new attempt clears the mark while it runs; only the latest attempt's answer counts.
   */
  #open(url: string, generation: number) {
    const open = this.#options.openExternal
    if (!open) return
    const attempt = ++this.#opening
    this.#openFailed(false)
    const settle = (failed: boolean) => { if (attempt === this.#opening && this.#current(generation)) this.#openFailed(failed) }
    void Promise.resolve().then(() => open(url)).then(() => settle(false), () => settle(true))
  }
  /** Whether the page could be opened here. When it could not, the card offers its link to open on another device. */
  #openFailed(failed: boolean) {
    const pending = this.#snapshot.pending
    if (this.#snapshot.status !== 'pending' || !pending || !!pending.openFailed === failed) return
    const { openFailed: _, ...rest } = pending
    this.#emit({ ...this.#snapshot, pending: failed ? { ...rest, openFailed: true } : rest })
  }
  async #session(generation: number, fresh = false): Promise<Session | undefined> {
    if (!fresh && this.#secrets?.session && this.#secrets.session.expiresAt > this.#now() + 60) return this.#secrets.session
    const key = await this.#key(); const own = await idFromPub(key.pub); const deskId = this.#secrets?.deskId ?? own
    // A record approved before this computer kept a secret for it is given one by the key that holds it.
    const record = await this.#ensureRecordSecret().catch(error => {
      if (!(error instanceof HomeFileReadError)) throw error
      return undefined
    })
    const recordSecret = record?.secret
    const { challenge } = this.#parse(DeskChallengeResponse, await this.#request('/desk/challenge', {}))
    if (!this.#current(generation)) return
    // A reused record is named, since the key no longer names it; a desk on its own record sends what it always sent.
    const response = this.#parse(DeskSessionResponse, await this.#request('/desk/session', { deskPub: b64u(key.pub), challenge, sig: b64u(await key.sign(webDeskProofMessage(deskId, challenge))),
      ...(deskId === own ? {} : { deskId }), ...(recordSecret ? { recordSecret } : {}) }))
    if (!this.#current(generation)) return
    if (response.expiresAt <= this.#now()) throw new Error('The account session expired. Try again.')
    const relayUrl = relayOrigin(response.relayUrl)
    const session: Session = { token: response.deskToken, expiresAt: response.expiresAt, ...(relayUrl ? { relayUrl } : {}),
      ...(response.relayToken ? { relayToken: response.relayToken } : {}) }
    return session
  }
  /** The status this desk shows for what the account answered, now or when it was last read. */
  #signedIn({ account, phones, assistants }: NonNullable<Secrets['cached']>): HarnessDeskAccountStatus {
    // Keep the confirmation current while this sign-in is displayed, including after a failed local cleanup.
    const signInGeneration = this.#snapshot.signInGeneration ?? randomUUID()
    return { status: 'signedIn', account: this.#withPicture(account), signInGeneration, desk: this.#desk(), phones, ...(assistants ? { assistants } : {}) }
  }
  async #refresh(generation: number) {
    try {
      const session = await this.#session(generation)
      if (!session || !this.#current(generation)) return
      const response = this.#parse(DeskAccountResponse, await this.#request('/desk/account', undefined, session.token))
      if (!this.#current(generation)) return
      if (response.desk.deskId !== await this.#deskId()) throw new Error('The account response did not match this desk.')
      if (!this.#current(generation)) return
      await this.#options.state.setPreferences({ accountDeskName: response.desk.name })
      if (!this.#current(generation)) return
      this.#secrets = { ...this.#secrets!, session, cached: response }
      this.#retryUntilConnected = false
      // The account was reached: a retry waiting for it is not needed, and the next failure waits the shortest time.
      // A sign-in's own check on the browser is a different timer, and goes on.
      this.#failures = 0
      this.#stopRead()
      delete this.#secrets.pending
      if (this.#secrets.picture?.source !== response.account.pictureUrl) delete this.#secrets.picture
      if (this.#pictureSource !== response.account.pictureUrl) this.#pictureSource = undefined
      await this.#persist()
      if (!this.#current(generation)) return
      const recordError = await this.#recordDeskId(response.desk.deskId)
      this.#emit({ ...this.#signedIn(response), ...(recordError ? { error: recordError } : {}) })
      if (response.account.pictureUrl) void this.#loadPicture(response.account.pictureUrl, generation)
      // Nothing schedules the next read: the session is renewed when something uses it, and the phone list is read
      // again when something says it may have moved (docs/decisions.md, "The desk reads its account when something happened").
    } catch (error) {
      if (this.#current(generation) && error instanceof CloudError && error.status === 401) await this.#refusedHere(generation)
      throw error
    }
  }
  /**
   * The account refused this desk: it was signed out elsewhere, from the website, a phone or another desk. The saved
   * session goes and the desk says it is signed out, which stops whatever was using the session.
   */
  async #refusedHere(generation: number) {
    if (this.#secrets) { delete this.#secrets.session; delete this.#secrets.cached; delete this.#secrets.picture; this.#pictureSource = undefined; await this.#persist() }
    if (!this.#current(generation)) return
    if (this.#base.origin !== this.#configured.origin) {
      // The session it stayed on that service for has ended, so whatever was still working for it stops too.
      ++this.#generation; this.#stopTimer(); this.#stopRead(); this.#pending = undefined
      this.#identity = undefined; this.#secrets = undefined; this.#pictureSource = undefined
      this.#returnHome()
      // Read its own file now, without the network, so the reload a later call would make cannot replace this notice.
      await this.#load(false)
    }
    this.#emit(this.#signedOut('This desk was signed out. Sign in again.'))
  }
  /**
   * A session renewed for the relay, an invite or a push. Nothing reads the account on a timer, so a refusal here may
   * be the first the desk hears of being signed out elsewhere, and it is followed the way a refused read is.
   */
  async #renew(generation: number, fresh: boolean): Promise<Session | undefined> {
    try { return await this.#session(generation, fresh) }
    catch (error) {
      if (this.#current(generation) && error instanceof CloudError && error.status === 401) await this.#refusedHere(generation)
      throw error
    }
  }
  #withPicture(account: NonNullable<HarnessDeskAccountStatus['account']>) {
    const picture = this.#secrets?.picture
    return { ...account, ...(picture?.source === account.pictureUrl ? { pictureDataUrl: picture.data } : {}) }
  }
  async #loadPicture(source: string, generation: number) {
    if (this.#pictureSource === source) return
    this.#pictureSource = source
    const data = await (this.#options.readPicture ?? loadAccountPicture)(source).catch(() => undefined)
    if (!isAccountPictureDataUrl(data)) {
      if (this.#current(generation) && this.#pictureSource === source) this.#pictureSource = undefined
      return
    }
    if (!this.#current(generation)) return
    await this.#serialize(async () => {
      if (!this.#current(generation) || this.#snapshot.status !== 'signedIn' || this.#snapshot.account?.pictureUrl !== source || !this.#secrets) return
      this.#secrets.picture = { source, data }
      await this.#persist()
      if (this.#current(generation) && this.#snapshot.account?.pictureUrl === source) this.#emit({ ...this.#snapshot, account: this.#withPicture(this.#snapshot.account) })
    }).catch(() => {})
  }
  /**
   * Whether a failed background refresh tries again: while Mobile is on, or until a restored sign-in first connects.
   * Only failures set this timer, so a desk whose account answers, or whose Mobile is off, waits on nothing.
   */
  #retrying(generation: number) { return this.#current(generation) && !!this.#secrets?.session && (this.#watchPhones || this.#retryUntilConnected) }
  /**
   * 30 seconds after the first failure in a row, doubling with each one after it, and never more than 15 minutes: the
   * 15-minute read runs only while the account cannot be reached and Mobile is on (or a restored sign-in waits to
   * connect), and the first read that succeeds stops it.
   */
  #retryLater(generation: number) {
    const seconds = Math.min(RETRY_MAX_SECONDS, RETRY_SECONDS * 2 ** Math.min(this.#failures, 10))
    this.#failures++
    this.#scheduleRead(generation, seconds)
  }
  async #refreshQuietly(generation: number) {
    try { await this.#refresh(generation) }
    catch { if (this.#retrying(generation)) this.#retryLater(generation) }
  }
  async #poll(generation: number) {
    const pending = this.#pending
    if (!pending || !this.#current(generation)) return
    const expired = pending.expiresAt <= this.#now()
    try {
      const result = this.#parse(PollDeskLinkResponse, await this.#request('/desk-link/poll', { pollSecret: pending.pollSecret }))
      if (!this.#current(generation)) return
      if (result.status === 'denied') { await this.#endPending(generation, 'The sign-in request was declined.'); return }
      if (result.status === 'approved') {
        const deskId = await idFromPub((await this.#key()).pub)
        if (!this.#current(generation)) return
        // The account approved this key as its own record, or reused the earlier one this sign-in asked for: nothing else.
        if (result.deskId !== deskId && result.deskId !== pending.replaces) { await this.#endPending(generation, 'The approved desk did not match this desk.'); return }
        if (this.#secrets && (this.#secrets.deskId ?? deskId) !== result.deskId) {
          if (result.deskId === deskId) delete this.#secrets.deskId
          else this.#secrets.deskId = result.deskId
          await this.#persist()
          if (!this.#current(generation)) return
        }
        await this.#refresh(generation)
        if (this.#current(generation)) this.#pending = undefined
        return
      }
    } catch (error) {
      if (!this.#current(generation)) return
      if (error instanceof CloudError && [401, 404, 410].includes(error.status)) {
        await this.#endPending(generation, 'The sign-in code is no longer valid. Try again.'); return
      }
      this.#emit({ ...this.#snapshot, error: 'Waiting for your account. Check your connection.' })
    }
    if (expired) { await this.#endPending(generation, 'The sign-in code expired. Try again.'); return }
    if (this.#current(generation)) this.#schedule(() => this.#poll(generation), Math.min(30, Math.max(1, pending.intervalSeconds)))
  }
  async #endPending(generation: number, error: string) {
    if (!this.#current(generation)) return
    this.#pending = undefined
    if (this.#secrets) { delete this.#secrets.pending; await this.#persist() }
    if (this.#current(generation)) this.#emit(this.#signedOut(error))
  }
  /** Best effort, host-only cleanup: approval is never promoted to a local sign-in here. */
  async #cleanupUnfinished(pending: Pending | undefined, generation: number): Promise<boolean> {
    if (!this.#identity || !this.#current(generation)) return false
    try {
      if (pending) {
        try {
          const result = this.#parse(PollDeskLinkResponse, await this.#request('/desk-link/poll', { pollSecret: pending.pollSecret }))
          if (!this.#current(generation)) return false
          if (result.status === 'pending') return false
          if (result.status === 'denied') return true
          // An approval that reused this computer's earlier record is not undone: that record and the phones it links
          // were there before this sign-in, and the next sign-in reuses it again.
          if (pending.replaces !== undefined && result.deskId === pending.replaces) return true
          if (result.deskId !== await idFromPub(this.#identity.pub)) return false
          // The account approved this key as its own record, so that is the one to take back.
          if (this.#secrets) delete this.#secrets.deskId
        } catch (error) {
          // A link record may have expired out of storage while its approved desk still exists.
          if (!(error instanceof CloudError && [401, 404, 410].includes(error.status))) return false
        }
      }
      if (!this.#current(generation)) return false
      // A key on a reused record holds a record that was there before it, which is not taken off the account here.
      if (this.#secrets?.deskId !== undefined) return true
      const session = await this.#session(generation)
      if (!session || !this.#current(generation)) return false
      this.#parse(Ok, await this.#request('/desks/revoke', { deskId: await idFromPub(this.#identity.pub) }, session.token))
      return this.#current(generation)
    } catch (error) {
      return error instanceof CloudError && [401, 404].includes(error.status)
    }
  }
  /** Fence in-flight polls immediately; the cleanup joins the mutation queue before a new sign-in. */
  cancel(): Promise<HarnessDeskAccountStatus> {
    if (this.#snapshot.status === 'signedIn' && !this.#pending) return Promise.resolve(this.#snapshot)
    const generation = ++this.#generation
    const pending = this.#pending
    this.#pending = undefined; this.#stopTimer(); this.#stopRead()
    return this.#serialize(async () => {
      if (!this.#current(generation)) return this.#snapshot
      const cleaned = await this.#cleanupUnfinished(pending ?? this.#secrets?.pending, generation)
      if (!this.#current(generation)) return this.#snapshot
      if (this.#secrets) {
        delete this.#secrets.session; delete this.#secrets.cached; delete this.#secrets.picture
        this.#pictureSource = undefined
        if (cleaned) delete this.#secrets.pending
        await this.#persist()
      }
      if (this.#current(generation)) this.#emit(this.#signedOut(this.#blocked()))
      return this.#snapshot
    })
  }
  async #authorized() {
    if (!this.#secrets?.session || this.#snapshot.status !== 'signedIn') throw new Error('Sign in to HarnessDesk first.')
    const session = await this.#session(this.#generation)
    if (!session) throw new Error('Sign in to HarnessDesk first.')
    return { token: session.token, deskId: await this.#deskId() }
  }
  /** Synchronous host-known metadata; room authors never cause a cloud request. */
  userActor() { return accountUserActor(this.#snapshot.status === 'signedIn' ? this.#snapshot.account : undefined) }
  deskName(): string { return this.#desk().name }

  updateProfile(nickname: string | null): Promise<HarnessDeskAccountStatus> {
    const requestedGeneration = this.#generation
    return this.#serialize(async () => {
      const body = UpdateAccountProfileRequest.parse({ nickname })
      if (!this.#current(requestedGeneration)) return this.#snapshot
      const { token } = await this.#authorized()
      if (!this.#current(requestedGeneration)) return this.#snapshot
      const previousId = this.#snapshot.account?.id
      const account = this.#parse(AccountProfile, await this.#request('/account/profile', body, token))
      if (!this.#current(requestedGeneration)) return this.#snapshot
      if (previousId && account.id !== previousId) throw new Error('The account response did not match the signed-in person.')
      if (!this.#secrets?.cached || this.#snapshot.status !== 'signedIn') return this.#snapshot
      this.#secrets.cached = { ...this.#secrets.cached, account }
      if (this.#secrets.picture?.source !== account.pictureUrl) delete this.#secrets.picture
      if (this.#pictureSource !== account.pictureUrl) this.#pictureSource = undefined
      await this.#persist()
      if (!this.#current(requestedGeneration)) return this.#snapshot
      this.#emit({ ...this.#snapshot, account: this.#withPicture(account) })
      if (account.pictureUrl) void this.#loadPicture(account.pictureUrl, requestedGeneration)
      return this.#snapshot
    }, false)
  }
  renameDesk(name: string) { return this.#serialize(async () => {
    const trimmed = Name.parse(name)
    if (this.#snapshot.status === 'signedIn') {
      const { token } = await this.#authorized()
      this.#parse(RenameDeskResponse, await this.#request('/desk/rename', { name: trimmed }, token))
    }
    await this.#options.state.setPreferences({ accountDeskName: trimmed })
    this.#emit({ ...this.#snapshot, desk: this.#desk() }); return this.#snapshot
  }) }
  setReachable(reachable: boolean) { return this.#serialize(async () => {
    const was = this.#desk().reachable
    await this.#options.state.setPreferences({ accountReachable: reachable })
    this.#emit({ ...this.#snapshot, desk: this.#desk() })
    // Turned on, the relay starts listening again: what the account did while it was not, such as unlink a phone that
    // was not connected, is read now, as turning Mobile on does. The relay's first connect counts on this read.
    if (reachable && !was) this.#readPhonesSoon()
    return this.#snapshot
  }) }
  /**
   * The relay socket's credentials, while this desk is signed in and Reachable from your phone is on. `fresh` renews
   * the desk session first, which the relay link asks for after the relay refused the saved one.
   */
  relayAccess(fresh = false): Promise<RelayAccess> { return this.#serialize(async () => {
    if (!this.#desk().reachable) throw new Error('Reachable from your phone is off.')
    const generation = this.#generation
    const session = await this.#relaySession(generation, fresh)
    const key = await this.#key()
    const deskId = await this.#deskId()
    return {
      url: session.relayUrl, deskId, token: session.relayToken,
      prove: async challenge => {
        if (!this.#current(generation)) throw new Error('This desk signed out.')
        if (!RELAY_CHALLENGE.test(challenge)) throw new Error('The relay challenge was not understood.')
        return b64u(await key.sign(relayDeskProofMessage(deskId, challenge)))
      },
    }
  }, false) }

  /**
   * Reads the account again, for the phones it links to this desk, when something says they may have moved: a phone
   * linked a moment ago, one the account unlinked elsewhere, a relay that refused this desk or came back after a drop.
   * Nothing else reads it. Asks made before a read starts share it, so a burst of reasons costs one request; an ask
   * made while a read is under way gets a read of its own, since that one may have started before what it is about.
   * A read that fails is tried again as a background read is. Nothing while signed out.
   */
  refreshPhones(): Promise<HarnessDeskAccountStatus> {
    if (this.#nextRead) return this.#nextRead
    const read: Promise<HarnessDeskAccountStatus> = this.#serialize(async () => {
      if (this.#nextRead === read) this.#nextRead = undefined
      if (this.#snapshot.status !== 'signedIn' || !this.#secrets?.session) return this.#snapshot
      const generation = this.#generation
      try { await this.#refresh(generation) }
      catch (error) {
        if (this.#readTimer === undefined && this.#retrying(generation)) this.#retryLater(generation)
        throw error
      }
      return this.#snapshot
    }, false)
    this.#nextRead = read
    const started = () => { if (this.#nextRead === read) this.#nextRead = undefined }
    void read.then(started, started)
    return read
  }

  /** A one-time invite for the next pairing code. The phone redeems it with its own account, and the code still has to be allowed. */
  createPhoneInvite(kind?: 'browser' | 'assistant'): Promise<PhoneInvite> { return this.#serialize(async () => {
    if (!this.#desk().reachable) throw new Error('Reachable from your phone is off.')
    const generation = this.#generation
    let session = await this.#relaySession(generation, false)
    // A phone's invite is asked for as it always was. A browser's and an assistant's say so, so the account links the
    // device as what it is and gives that kind's ticket for it alone; an account service that does not take the word
    // yet refuses the invite.
    const ask = () => this.#request('/invites', kind ? { kind } : {}, session.token)
    const answer = await ask().catch(async error => {
      if (!this.#current(generation) || !(error instanceof CloudError) || error.status !== 401) throw error
      // Refused for who is asking, not for what. The session may only be one the account no longer takes, or this desk
      // was signed out elsewhere: renewing it says which, and a desk refused there is signed out here (`#renew`).
      session = await this.#relaySession(generation, true)
      return ask()
    })
    const invite = this.#parse(CreateInviteResponse, answer)
    if (!this.#current(generation)) throw new Error('This desk signed out.')
    return { invite: invite.token, api: this.#base.origin, relay: session.relayUrl, expiresAt: invite.expiresAt * 1000 }
  }, false) }

  /** A session that names a relay and carries its credential, saved so the account's own refresh reuses it. */
  async #relaySession(generation: number, fresh: boolean): Promise<Session & { relayUrl: string; relayToken: string }> {
    if (!this.#secrets?.session || this.#snapshot.status !== 'signedIn') throw new Error('Sign in to HarnessDesk first.')
    const saved = this.#secrets.session
    const session = await this.#renew(generation, fresh || !reachesRelay(saved))
    if (!session || !this.#current(generation)) throw new Error('This desk signed out.')
    if (!reachesRelay(session)) throw new RelayUnavailableError('The account did not name a relay this desk can use.')
    if (session !== this.#secrets.session && this.#secrets) { this.#secrets = { ...this.#secrets, session }; await this.#persist() }
    return session
  }

  /**
   * Hands one sealed push to the account for a phone it linked to this desk, while signed in with Reachable from your
   * phone on. It does not wait behind sign-in changes unless the saved session needs renewing first; the account
   * service checks the link and its own limits, and a refusal comes back as `accountRefusalStatus`.
   */
  async sendPush(push: SealedPhonePush): Promise<PhonePushStatus> {
    if (this.#snapshot.status !== 'signedIn' || !this.#secrets?.session) throw new Error('Sign in to HarnessDesk first.')
    if (!this.#desk().reachable) throw new Error('Reachable from your phone is off.')
    const body = SendPushRequest.parse(push)
    const generation = this.#generation
    const saved = this.#secrets.session
    const session = saved.expiresAt > this.#now() + 60 ? saved : await this.#serialize(() => this.#renew(generation, false), false)
    if (!session || !this.#current(generation)) throw new Error('This desk signed out.')
    // Renewal waits behind other account changes; Reachable may have been turned off meanwhile.
    if (!this.#desk().reachable) throw new Error('Reachable from your phone is off.')
    return this.#parse(SendPushResponse, await this.#request('/push/send', body, session.token)).status
  }

  unlinkPhone(deviceId: string) { return this.#serialize(async () => {
    DeviceId.parse(deviceId)
    const { token, deskId } = await this.#authorized()
    // A link that is already gone is the outcome asked for, so a repeated or late unlink is not an error.
    try { this.#parse(Ok, await this.#request('/links/revoke', { deskId, deviceId }, token)) }
    catch (error) { if (!(error instanceof CloudError && error.status === 404)) throw error }
    await this.#refresh(this.#generation); return this.#snapshot
  }) }
  async #clearLocal() {
    ++this.#generation; this.#stopTimer(); this.#stopRead(); this.#pending = undefined
    await this.#writes.catch(() => {})
    // An opaque file cannot safely be interpreted or replaced, even by a new sign-in.
    if (!this.#storageBlocked && this.#options.cipher && this.#options.cipher.protection !== 'file permissions only') {
      const ignored = this.#options.state.state.preferences['accountLegacyIgnoredOrigins']
      const origins = Array.isArray(ignored) ? ignored.filter((origin): origin is string => typeof origin === 'string') : []
      await this.#options.state.setPreferences({ accountLegacyIgnoredOrigins: [...new Set([...origins, this.#base.origin])] })
      await this.#removeLegacyDuplicate()
      try { await unlink(this.#file) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('HarnessDesk could not clear its encrypted account storage.') }
    }
    this.#identity = undefined; this.#secrets = undefined; this.#pictureSource = undefined
    this.#returnHome()
    this.#emit(this.#signedOut(this.#blocked()))
    return this.#snapshot
  }
  /**
   * Signed out of the service it stayed on, here or from elsewhere: the next sign-in is on its own service, read afresh
   * from its own file. The file it stayed on keeps its key, and holds no finished sign-in any more.
   */
  #returnHome() {
    if (this.#base.origin === this.#configured.origin) return
    this.#useService(this.#configured)
    this.#loaded = undefined
  }
  /**
   * Signs in to `base` from now on. Its sealed file and its record file go with it: a desk on production keeps
   * production's record, never staging's, and the record read for one service is not kept for another.
   */
  #useService(base: URL) {
    this.#base = base
    this.#file = accountSecretsFile(this.#options.state.directory, base.origin)
    this.#recordFile = accountRecordFile(this.#options.state.directory, base.origin)
  }
  /** Remove this desk's identity after deletion or a cloud rejection of its revoked credentials. */
  deleteAccount({ accountId, signInGeneration }: HostParams<'account/delete'>) { return this.#serialize(async () => {
    const generation = this.#generation
    const assertConfirmed = () => {
      if (!this.#current(generation) || this.#snapshot.status !== 'signedIn' || !this.#secrets?.session ||
          signInGeneration !== this.#snapshot.signInGeneration || (accountId !== undefined && accountId !== this.#snapshot.account?.id)) {
        throw new AccountConfirmationStaleError()
      }
    }
    assertConfirmed()
    try {
      // Before the session is renewed, which may put a damaged record aside and start another.
      await this.#readRecord(this.#recordFile, this.#base.origin, true)
      const session = await this.#session(generation)
      if (!session) throw new Error('Sign in to HarnessDesk first.')
      assertConfirmed()
      this.#parse(Ok, await this.#request('/account/delete', {}, session.token))
    } catch (error) {
      assertConfirmed()
      // The first delete may have committed even when its response never reached this desk.
      if (error instanceof CloudError && error.status === 429) throw new Error('Too many attempts. Try again in a few minutes.')
      if (error instanceof CloudUnreachableError || (error instanceof CloudError && error.status >= 500)) {
        throw new CloudUnreachableError("Can't reach HarnessDesk. Try again when you're online.")
      }
      if (!(error instanceof CloudError && error.status === 401)) throw error
    }
    try { await this.#forgetRecord() }
    finally { await this.#clearLocal() }
    return this.#snapshot
  }, false) }
  signOut(localOnly = false) { return this.#serialize(async () => {
    if (!localOnly && this.#identity) {
      try {
        const session = await this.#session(this.#generation)
        if (session) this.#parse(Ok, await this.#request('/desks/revoke', { deskId: this.#secrets?.deskId ?? await idFromPub(this.#identity.pub) }, session.token))
      } catch (error) {
        // A service that is down or unreachable cannot keep this desk signed in: it signs out here and stays
        // listed on the account until it is removed from another device, or this computer signs in again and the
        // account reuses that record (`#readRecord`).
        const unreachable = error instanceof CloudUnreachableError || (error instanceof CloudError && error.status >= 500)
        if (!unreachable && !(error instanceof CloudError && [401, 404].includes(error.status))) throw error
      }
    }
    return this.#clearLocal()
  }, !localOnly) }
  close() { this.#closed = true; ++this.#generation; this.#stopTimer(); this.#stopRead() }
}

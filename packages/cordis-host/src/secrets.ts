import { createHash, createPrivateKey, sign, type KeyObject } from 'node:crypto'

import { PLUGIN_SECRET_MIN_LENGTH, type PluginSecretDeclaration, type PluginSecretOwner, type PluginSecretValue } from '@harnessdesk/protocol'

import { capabilityBroker, withDeadline, type OutgoingRequest } from './capabilities.js'
import { sendHttp } from './http-transport.js'
import { PermissionDenied, type PermissionGate } from './permissions.js'
import { defineProposal, notNamedSentence } from './proposals.js'
import type { RegisteredPlugin } from './runtime.js'

/**
 * A plugin's secrets, used by the host on its behalf.
 *
 * The person enters a secret's value in the plugin's settings page; the host
 * keeps it encrypted (`PluginSecretVault`, which the server backs with its
 * credential store). A plugin never holds the value. It asks for a request to
 * be signed — `ctx.http.fetch(url, { auth: { secret: 'asc' } })` — and the
 * host checks the grant, reads the value, builds the `Authorization` header
 * and makes the request itself. The plugin sees the response, with the
 * credential taken out of anything that echoed it back.
 *
 * Everything here runs in the host: for a built-in plugin in its own
 * process, for an installed one in the parent that serves its process's
 * capability calls (`capability-host.ts`). The plugin's process never has a
 * vault to ask.
 */

// ------------------------------------------------------------ the proposal
// Secrets are the proposed API of that name (`proposals.ts`): `ctx.secrets`,
// and `auth` on `ctx.http.fetch`. A plugin reaches either only by naming
// `"secrets"` in its manifest's `proposedApi`.
export const SECRETS_PROPOSAL = 'secrets'

/**
 * Refuses a signed request for a plugin the host did not give the `secrets`
 * proposal, with the proposal's own sentence. Asked before anything is read
 * or sent.
 */
export const assertSecretsProposal = (owner: Pick<RegisteredPlugin, 'proposedApi'>): void => {
  if (!owner.proposedApi.has(SECRETS_PROPOSAL)) throw new Error(notNamedSentence(SECRETS_PROPOSAL))
}

/** What a plugin may be told about one of its secrets. Never the value. */
export interface PluginSecretDescription {
  readonly set: boolean
  readonly owner?: PluginSecretOwner
  /** The Lead's name as the person chose it, when the account is the Lead's. */
  readonly ownerName?: string
  readonly role?: string
}

/** The host's store of plugin secrets. Implemented by the server over its credential store. */
export interface PluginSecretVault {
  status(pluginId: string, name: string): Promise<{ readonly set: boolean; readonly owner?: PluginSecretOwner; readonly role?: string }>
  /** Host-only: the value, or null when none is stored or this host cannot read it. */
  value(pluginId: string, name: string): Promise<PluginSecretValue | null>
  /** The Lead's display name, from its presentation; null when there is none to give. */
  leadName?(): Promise<string | null>
}

let vault: PluginSecretVault | null = null
export const setPluginSecretVault = (next: PluginSecretVault | null): void => {
  vault = next
  googleTokens.clear()
}

/** The plugin's own id, from the instance the host registered it as (`id#n`). */
const pluginIdOf = (owner: SecretsOwner): string => String(owner.instanceId).replace(/#[^#]*$/, '')

const noVault = (): Error => new Error('This host keeps no plugin secrets.')

/** What `auth` in a request may say. */
export interface HttpAuth {
  /** The declared secret to sign with. */
  readonly secret: string
  /** OAuth scopes, for a `google-service-account` secret. */
  readonly scopes?: readonly string[]
}

/** `auth` read as nothing more than it claims, or null for a shape that is not one. */
export const readHttpAuth = (value: unknown): HttpAuth | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record['secret'] !== 'string' || record['secret'].length > 64) return null
  const scopes = record['scopes']
  if (scopes !== undefined && (!Array.isArray(scopes) || scopes.length > 32 || scopes.some((one) => typeof one !== 'string' || one.length > 512))) return null
  for (const key of Object.keys(record)) if (key !== 'secret' && key !== 'scopes') return null
  return { secret: record['secret'], ...(scopes === undefined ? {} : { scopes: scopes as string[] }) }
}

// ------------------------------------------------------------------- signing

const b64url = (data: Buffer | string): string => Buffer.from(data).toString('base64url')

/**
 * A PEM key laid out again, so that one pasted into a single-line field —
 * where the line breaks are lost — still reads.
 */
export const pemLayout = (text: string): string => {
  const match = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(text)
  if (!match) return text
  const body = match[2]!.replace(/\s+/g, '')
  return `-----BEGIN ${match[1]}-----\n${body.match(/.{1,64}/g)?.join('\n') ?? ''}\n-----END ${match[1]}-----\n`
}

/** A key read from what the person pasted, or a refusal that never repeats it. */
const privateKey = (pem: string, what: string): KeyObject => {
  try {
    return createPrivateKey({ key: pemLayout(pem), format: 'pem' })
  } catch {
    throw new Error(`The stored ${what} is not a private key the host can read. Enter it again in the plugin's settings.`)
  }
}

/** An App Store Connect token: ES256, twenty minutes at most, minted per request. */
export const appStoreConnectJwt = (
  value: Extract<PluginSecretValue, { kind: 'asc-jwt' }>,
  now: number = Date.now(),
): string => {
  const key = privateKey(value.privateKey, 'App Store Connect key')
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('The stored App Store Connect key is not a P-256 key. Enter the .p8 file again.')
  }
  const iat = Math.floor(now / 1000)
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: value.keyId, typ: 'JWT' }))
  const body = b64url(JSON.stringify({ iss: value.issuerId, iat, exp: iat + 15 * 60, aud: 'appstoreconnect-v1' }))
  const signature = sign('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' })
  return `${head}.${body}.${b64url(signature)}`
}

interface ServiceAccount {
  readonly clientEmail: string
  readonly privateKey: string
  readonly privateKeyId?: string
  readonly tokenUri: string
}

const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token'

const serviceAccount = (json: string): ServiceAccount => {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('The stored service account is not JSON. Enter the key file again.')
  }
  const record = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>
  const clientEmail = record['client_email'], key = record['private_key'], keyId = record['private_key_id'], tokenUri = record['token_uri']
  if (typeof clientEmail !== 'string' || typeof key !== 'string') {
    throw new Error('The stored service account has no client_email or private_key. Enter the key file again.')
  }
  return {
    clientEmail,
    privateKey: key,
    ...(typeof keyId === 'string' ? { privateKeyId: keyId } : {}),
    tokenUri: typeof tokenUri === 'string' ? tokenUri : GOOGLE_TOKEN_URI,
  }
}

/**
 * Where a service account's token exchange may go: Google's own HTTPS
 * endpoints. Replaceable for tests, which run a token endpoint on loopback.
 */
let tokenEndpointAllowed: (url: URL) => boolean = (url) =>
  url.protocol === 'https:' && (url.hostname === 'oauth2.googleapis.com' || url.hostname.endsWith('.googleapis.com'))
export const setTokenEndpointPolicy = (allow: ((url: URL) => boolean) | null): void => {
  tokenEndpointAllowed = allow ?? ((url) => url.protocol === 'https:' && (url.hostname === 'oauth2.googleapis.com' || url.hostname.endsWith('.googleapis.com')))
}

/** Access tokens, by plugin, secret, key and scopes, kept until a minute before they expire. */
const googleTokens = new Map<string, { readonly token: string; readonly until: number }>()
const TOKEN_MARGIN_MS = 60_000

/** How many token exchanges this host has made; tests read it to see the cache work. */
export let googleTokenExchanges = 0

const googleAccessToken = async (
  pluginId: string,
  name: string,
  json: string,
  scopes: readonly string[],
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<string> => {
  const fingerprint = createHash('sha256').update(json).digest('hex')
  const wanted = [...new Set(scopes)].sort()
  const cacheKey = [pluginId, name, fingerprint, ...wanted].join('\u0000')
  const cached = googleTokens.get(cacheKey)
  if (cached && cached.until > now()) return cached.token
  const account = serviceAccount(json)
  let endpoint: URL
  try {
    endpoint = new URL(account.tokenUri)
  } catch {
    throw new Error('The stored service account names a token endpoint that is not an address.')
  }
  if (!tokenEndpointAllowed(endpoint)) throw new Error(`The stored service account names a token endpoint the host does not use (${endpoint.host}).`)
  const key = privateKey(account.privateKey, 'service account key')
  if (key.asymmetricKeyType !== 'rsa') throw new Error('The stored service account key is not an RSA key. Enter the key file again.')
  const iat = Math.floor(now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(account.privateKeyId ? { kid: account.privateKeyId } : {}) }))
  const body = b64url(JSON.stringify({ iss: account.clientEmail, scope: wanted.join(' '), aud: account.tokenUri, iat, exp: iat + 3600 }))
  const assertion = `${head}.${body}.${b64url(sign('sha256', Buffer.from(`${head}.${body}`), key))}`
  googleTokenExchanges += 1
  let response: Response
  try {
    response = await sendHttp(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
      redirect: 'manual',
      signal,
    })
  } catch {
    throw new Error(`The token exchange with ${endpoint.host} did not complete.`)
  }
  const text = await response.text().catch(() => '')
  let answer: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed === 'object' && parsed !== null) answer = parsed as Record<string, unknown>
  } catch { /* answered below */ }
  const token = answer['access_token']
  if (!response.ok || typeof token !== 'string' || !token) {
    const why = typeof answer['error'] === 'string' && /^[a-z_]{1,64}$/.test(answer['error']) ? `: ${answer['error']}` : ''
    throw new Error(`The token exchange with ${endpoint.host} was refused (${response.status}${why}).`)
  }
  const lifetime = typeof answer['expires_in'] === 'number' && answer['expires_in'] > 0 ? answer['expires_in'] * 1000 : 3_600_000
  googleTokens.set(cacheKey, { token, until: now() + Math.max(0, lifetime - TOKEN_MARGIN_MS) })
  return token
}

/** What a stored value signs a request with: a header, or a query parameter. */
interface Signature {
  readonly header?: readonly [name: string, value: string]
  /** The value as the address carries it, already escaped. */
  readonly query?: readonly [name: string, value: string]
  /** The strings that must not be echoed back. */
  readonly hidden: readonly string[]
}

/**
 * A value escaped for a query, the characters `encodeURIComponent` leaves
 * included: the URL parser escapes one of those itself, and what is hidden
 * from the answer has to be exactly what was sent.
 */
const inQuery = (value: string): string => encodeURIComponent(value).replace(/[!'()*]/g, (one) => `%${one.charCodeAt(0).toString(16).toUpperCase()}`)

/** How a stored value signs a request, by its kind and where its declaration sends it. */
const signatureOf = async (
  pluginId: string,
  declared: PluginSecretDeclaration,
  value: PluginSecretValue,
  auth: HttpAuth,
  signal: AbortSignal,
): Promise<Signature> => {
  switch (value.kind) {
    // Each value is used as the header will carry it, without surrounding
    // spaces, so what is hidden from the answer is exactly what was sent.
    case 'bearer': {
      const token = value.token.trim()
      if (declared.query) {
        const sent = inQuery(token)
        return { query: [declared.query, sent], hidden: [token, sent] }
      }
      return { header: declared.header ? [declared.header, token] : ['authorization', `Bearer ${token}`], hidden: [token] }
    }
    case 'basic': {
      // Kept as entered: inside the encoding, a space is part of the credential.
      const encoded = Buffer.from(`${value.username}:${value.password}`).toString('base64')
      // The username too, when it is long enough to tell apart from ordinary
      // text (`PLUGIN_SECRET_MIN_LENGTH`); a short one would blank the answer.
      const pair = `${value.username}:${value.password}`
      const username = value.username.length >= PLUGIN_SECRET_MIN_LENGTH ? [value.username] : []
      return { header: ['authorization', `Basic ${encoded}`], hidden: [encoded, pair, value.password, ...username] }
    }
    case 'asc-jwt': {
      const jwt = appStoreConnectJwt({ ...value, issuerId: value.issuerId.trim(), keyId: value.keyId.trim() })
      return { header: ['authorization', `Bearer ${jwt}`], hidden: [jwt, value.privateKey.trim()] }
    }
    case 'google-service-account': {
      if (!auth.scopes || auth.scopes.length === 0) {
        throw new Error(`A request signed with ${declared.name} names the OAuth scopes it needs: auth: { secret, scopes: [...] }.`)
      }
      const token = await googleAccessToken(pluginId, declared.name, value.serviceAccount, auth.scopes, signal)
      return { header: ['authorization', `Bearer ${token}`], hidden: [token] }
    }
  }
}

const inHex = (code: number, width = 2): string =>
  code.toString(16).padStart(width, '0').replace(/[a-f]/g, (digit) => `[${digit}${digit.toUpperCase()}]`)

const literally = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')

const JSON_SHORT: Readonly<Record<string, string>> = { '"': '\\"', '/': '\\/', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' }
const HTML_NAMED: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

/**
 * The ways a service writes back one character that is not a letter or a
 * digit: as JSON, an address or HTML escapes it, or as it is. Which ones an
 * encoder escapes, and in which case it writes the digits, differs between
 * them, so each character is matched either way.
 */
const ESCAPES: readonly ((char: string) => readonly string[])[] = [
  (char) => [Array.from({ length: char.length }, (_, at) => `\\\\u${inHex(char.charCodeAt(at), 4)}`).join(''), ...(JSON_SHORT[char] ? [literally(JSON_SHORT[char])] : [])],
  (char) => [[...Buffer.from(char)].map((byte) => `%${inHex(byte)}`).join(''), ...(char === ' ' ? ['\\+'] : [])],
  (char) => [`&#0*(?:${char.codePointAt(0)}|[xX]0*${inHex(char.codePointAt(0) ?? 0, 1)});`, ...(HTML_NAMED[char] ? [HTML_NAMED[char]] : [])],
]

/** One such character in every form `escapes` writes it, and as it is: that form last, or first when `plainly`. */
const formsOf = (char: string, escapes: (char: string) => readonly string[], held: (text: string) => string, plainly: boolean): string => {
  // JSON always doubles a backslash, so there it is never as it is.
  const itself = char === '\\' && escapes === ESCAPES[0] ? '\\\\\\\\' : literally(held(char))
  return `(?:${(plainly ? [itself, ...escapes(char)] : [...escapes(char), itself]).join('|')})`
}

/** Reads one hidden value at a place in the text, and answers where it ends, or -1. */
type Reader = (text: string, at: number) => number

const readerOf = (value: string, escapes: (char: string) => readonly string[], held: (text: string) => string, plainly: boolean): Reader => {
  let parts: readonly (string | RegExp)[] | undefined
  const split = (): readonly (string | RegExp)[] => {
    const forms = new Map<string, RegExp>()
    return (value.match(/[A-Za-z0-9]+|[^A-Za-z0-9]/gu) ?? []).map((part) => {
      if (/^[A-Za-z0-9]/.test(part)) return part
      const form = forms.get(part) ?? new RegExp(formsOf(part, escapes, held, plainly), 'y')
      forms.set(part, form)
      return form
    })
  }
  return (text, at) => {
    parts ??= split()
    let place = at
    for (const part of parts) {
      if (typeof part === 'string') {
        if (!text.startsWith(part, place)) return -1
        place += part.length
      } else {
        part.lastIndex = place
        if (!part.test(text)) return -1
        place = part.lastIndex
      }
    }
    return place
  }
}

/** How much of a value is looked for first. Only where that is found is the rest read. */
const OPENING = 12

/**
 * Takes every hidden string out of a text, escaped or not, and its base64.
 * `held` is how the text holds a string.
 *
 * One pattern finds where a value may start, from its first characters, and
 * the rest is read a character at a time. So nothing here grows with a key:
 * a pattern of a whole one can be more than the runtime takes, and the error
 * it throws then quotes the pattern.
 */
const hide = (text: string, hidden: readonly string[], held: (text: string) => string): string => {
  const values = new Set<string>()
  for (const one of hidden) {
    if (!one) continue
    values.add(one)
    // And as a service would echo it encoded: base64, plain and URL-safe.
    values.add(Buffer.from(one).toString('base64'))
    values.add(Buffer.from(one).toString('base64').replace(/=+$/, ''))
    values.add(Buffer.from(one).toString('base64url'))
  }
  if (values.size === 0) return text
  const openings = new Set<string>()
  const readers: Reader[] = []
  for (const value of values) {
    const opening = [...value.slice(0, OPENING * 2)].slice(0, OPENING).join('')
    for (const escapes of ESCAPES) {
      openings.add(opening.replace(/[^A-Za-z0-9]/gu, (char) => formsOf(char, escapes, held, false)))
      readers.push(readerOf(value, escapes, held, false))
      // `%25` is a percent sign written for an address, or one followed by 25.
      if (/[%&]/.test(value)) readers.push(readerOf(value, escapes, held, true))
    }
  }
  const starts = new RegExp([...openings].join('|'), 'g')
  let out = ''
  let from = 0
  for (let start = starts.exec(text); start; start = starts.exec(text)) {
    // The longest, so a password inside a longer encoded form goes with it.
    let end = -1
    for (const read of readers) end = Math.max(end, read(text, start.index))
    if (end < 0) {
      starts.lastIndex = start.index + 1
      continue
    }
    out += `${text.slice(from, start.index)}[secret]`
    from = end
    starts.lastIndex = end
  }
  return from === 0 ? text : out + text.slice(from)
}

/**
 * Takes every hidden string out of text a plugin is about to see, whatever
 * its length: a value is stored only when it is long enough to tell apart
 * (`PLUGIN_SECRET_MIN_LENGTH`), so none is so short that this would blank
 * ordinary text.
 */
// It runs on the whole answer, read to its end before the plugin sees any of
// it, so a value the network split across chunks is whole again here.
export const redact = (text: string, hidden: readonly string[]): string => hide(text, hidden, (one) => one)

/** The same for bytes. Read as Latin-1, where a character is a byte, so every other byte comes back as it was. */
export const redactBytes = (bytes: Uint8Array, hidden: readonly string[]): Uint8Array => {
  if (!hidden.some(Boolean)) return bytes
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  const out = hide(text, hidden, (one) => Buffer.from(one).toString('latin1'))
  return out === text ? bytes : new Uint8Array(Buffer.from(out, 'latin1'))
}

/** What every runtime the host runs on undoes before an answer is read. */
const UNDONE_ENCODINGS = new Set(['gzip', 'x-gzip', 'deflate', 'br'])

/** Whether the body of an answer is in the clear by the time it is read here. */
const inTheClear = (response: Response): boolean => {
  const listed = (header: string): readonly string[] => (response.headers.get(header) ?? '').split(',').map((one) => one.trim().toLowerCase())
  // A runtime undoes sending in pieces, and no other way an answer is packed for the trip.
  if (!listed('transfer-encoding').every((one) => ['', 'identity', 'chunked'].includes(one))) return false
  const encodings = listed('content-encoding')
  return ['', 'identity'].includes(encodings.join()) || encodings.every((one) => UNDONE_ENCODINGS.has(one))
}

/**
 * An answer to a signed request is looked through for the credential, so it
 * must be in the clear by then. One still compressed would hand it over as
 * bytes only the plugin reads.
 */
const assertReadable = async (response: Response): Promise<void> => {
  if (!response.body || inTheClear(response)) return
  await response.body.cancel()
  throw new Error('The answer came in an encoding that cannot be read here, so it was not passed on: an answer to a signed request is searched for the credential first.')
}

/** Names a local dev server answers on; a request to one never leaves the machine. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * A request that carries a secret goes over https, so the header is never
 * readable on the way. A loopback address is the one exception, for a dev
 * server on this machine. Refused before the value is read or anything sent.
 */
const assertCarriesSafely = (url: string): void => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${url} is not an address.`)
  }
  if (parsed.protocol === 'https:') return
  if (parsed.protocol === 'http:' && LOOPBACK.has(parsed.hostname)) return
  throw new Error(`A request that carries a secret goes over https: ${parsed.protocol}//${parsed.host} was not sent.`)
}

/**
 * An answer is searched for the credential before the plugin sees it, which needs the whole of it: a part that starts or
 * ends inside an echo does not read as one. Refused rather than left out, so nobody takes the whole for the part.
 */
const assertWholeAnswer = (headers: Readonly<Record<string, string>> | undefined): void => {
  if (Object.keys(headers ?? {}).some((name) => name.toLowerCase() === 'range')) {
    throw new Error('A signed request is for the whole answer, which is searched for the credential first: leave out its Range header.')
  }
}

/** The stored value for a declaration, or a refusal saying what to do. */
const storedValue = async (pluginId: string, declared: PluginSecretDeclaration): Promise<PluginSecretValue> => {
  if (!vault) throw noVault()
  const value = await vault.value(pluginId, declared.name)
  if (!value) throw new Error(`The secret "${declared.label}" is not set. Enter it in this plugin's settings.`)
  if (value.kind !== declared.kind) {
    throw new Error(`The secret "${declared.label}" was stored for another kind of key. Enter it again in this plugin's settings.`)
  }
  return value
}

/** The address with the secret in the parameter its declaration names. The rest of the address stays as the plugin wrote it. */
const withQuery = (url: string, name: string, value: string): string => {
  const target = new URL(url)
  if (target.searchParams.has(name)) throw new Error(`The host adds "${name}" to this address; leave it out of the request.`)
  target.search = `${target.search ? `${target.search}&` : '?'}${encodeURIComponent(name)}=${value}`
  return target.href
}

/**
 * A request signed with one of the plugin's secrets.
 *
 * In this order, so nothing is read before every check has passed: the
 * `secrets` proposal, the secret's declaration, the network grant, the secret's own
 * hosts, https (or loopback), and no part of an answer asked for. Redirects are returned to the plugin rather than followed, so the
 * secret goes to the host that was checked and to no other. `read` turns the
 * answer into what the plugin gets, with the strings to take out of it.
 */
export const signedExchange = async <T>(
  owner: RegisteredPlugin,
  url: string,
  init: OutgoingRequest,
  stopped: AbortSignal | undefined,
  read: (response: Response, hidden: readonly string[]) => Promise<T>,
): Promise<T> => {
  const auth = readHttpAuth(init.auth)
  if (!auth) throw new Error('auth must be { secret, scopes? }.')
  assertSecretsProposal(owner)
  const pluginId = pluginIdOf(owner)
  const declared = owner.gate.assertSecretHost(auth.secret, url)
  assertCarriesSafely(url)
  assertWholeAnswer(init.headers)
  return withDeadline(init.timeoutMs, stopped, async (signal) => {
    let hidden: readonly string[] = []
    try {
      // Read under the deadline, so a Stop while the key is read ends the request before it is sent.
      const value = await storedValue(pluginId, declared)
      signal.throwIfAborted()
      const signedWith = await signatureOf(pluginId, declared, value, auth, signal)
      hidden = [...signedWith.hidden, ...(signedWith.header ? [signedWith.header[1]] : [])]
      const target = signedWith.query ? withQuery(url, ...signedWith.query) : url
      const headers: Record<string, string> = {}
      const own = signedWith.header?.[0].toLowerCase()
      // Which compression to accept is left to the runtime, which asks for what it undoes.
      for (const [key, one] of Object.entries(init.headers ?? {})) if (![own, 'accept-encoding', 'te'].includes(key.toLowerCase())) headers[key] = one
      if (signedWith.header) headers[signedWith.header[0]] = signedWith.header[1]
      const response = await sendHttp(target, {
        method: init.method ?? 'GET',
        headers,
        ...(init.body === undefined ? {} : { body: init.body as NonNullable<RequestInit['body']> }),
        redirect: 'manual',
        signal,
      })
      await assertReadable(response)
      return await read(response, hidden)
    } catch (error) {
      if (error instanceof PermissionDenied) throw error
      // A message from the network stack names the host, never the header; it
      // is redacted anyway, since this sentence reaches the plugin and the logs.
      const message = error instanceof Error ? error.message : 'the request failed'
      throw new Error(redact(message, hidden))
    }
  })
}

// -------------------------------------------------------------- ctx.secrets

/** Who a secret is described or read for: the plugin's instance and its permission gate. */
export interface SecretsOwner {
  readonly instanceId: RegisteredPlugin['instanceId']
  readonly gate: PermissionGate
}

/**
 * `ctx.secrets.describe`: whether a secret is set, whose and its role. Reached
 * only through the `secrets` proposal: the service it makes, or the parent
 * once it has checked the plugin was given it.
 */
export const describeSecret = async (owner: SecretsOwner, name: string): Promise<PluginSecretDescription> => {
  const pluginId = pluginIdOf(owner)
  const declared = owner.gate.assertSecret(name)
  if (!vault) throw noVault()
  const status = await vault.status(pluginId, declared.name)
  if (!status.set) return { set: false }
  const ownerName = status.owner === 'lead' ? await vault.leadName?.().catch(() => null) : null
  return {
    set: true,
    ...(status.owner ? { owner: status.owner } : {}),
    ...(ownerName ? { ownerName } : {}),
    ...(status.role ? { role: status.role } : {}),
  }
}

/** `ctx.secrets.read`: the value itself, for a declaration that carries the raw-read grant. */
export const readSecret = async (owner: SecretsOwner, name: string): Promise<PluginSecretValue> => {
  const declared = owner.gate.assertSecretRead(name)
  return storedValue(pluginIdOf(owner), declared)
}

export type SecretsMethod = 'describe' | 'read'

/** `ctx.secrets`, for a plugin that names the `secrets` proposal. */
export interface SecretsApi {
  /** Whether a declared secret is set, whose it is and its vendor role. Never the value. */
  describe(name: string): Promise<PluginSecretDescription>
  /** The value itself. Only for a secret declared with `read: true`. */
  read(name: string): Promise<PluginSecretValue>
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * The plugin's declared secrets. A request is signed with one through
     * `ctx.http.fetch(url, { auth: { secret } })`; this says whether it is
     * set, whose account it is and the role it holds, and reads the value
     * itself only for a secret declared with `read: true`.
     */
    readonly secrets: SecretsApi
  }
}

defineProposal(
  SECRETS_PROPOSAL,
  'Requests the host signs with the secrets a plugin declares, and whether each is set.',
  (scope): SecretsApi => {
    const owner: SecretsOwner = { instanceId: scope.instanceId, gate: scope.gate }
    // In a plugin's own process the parent serves both calls, and checks
    // there that it gave this plugin the proposal.
    return {
      async describe(name) {
        const broker = capabilityBroker()
        if (broker) return await broker.call({ kind: 'secrets', method: 'describe', name }) as PluginSecretDescription
        return describeSecret(owner, name)
      },
      async read(name) {
        const broker = capabilityBroker()
        if (broker) return await broker.call({ kind: 'secrets', method: 'read', name }) as PluginSecretValue
        return readSecret(owner, name)
      },
    }
  },
)

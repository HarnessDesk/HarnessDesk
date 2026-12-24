/**
 * A plugin's secrets: what its manifest declares, what the person stores for
 * it, and what either side may be told about them.
 *
 * The manifest names each secret and how it is used, never a value. The value
 * is entered once in the plugin's settings page, crosses to the host in that
 * one write, and is held there encrypted. From then on the renderer and the
 * plugin are told only whether it is set, whose it is and the vendor role it
 * holds. A plugin uses a secret by asking the host to sign a request with it;
 * reading the value itself is a separate grant with its own consent line.
 */

/**
 * How the host turns a stored secret into a request's `Authorization`:
 * - `bearer`: a token, sent as `Bearer <token>`, or as it is in the header or
 *   the query parameter its declaration names (`header`, `query`), which is
 *   how most services take an API key;
 * - `basic`: a username and password, sent as `Basic <base64>`;
 * - `asc-jwt`: an App Store Connect API key (issuer id, key id, `.p8` private
 *   key), sent as a short-lived ES256 JWT minted for each request;
 * - `google-service-account`: a service-account JSON key, exchanged for an
 *   OAuth access token with the scopes the request names, cached until it is
 *   near expiry.
 */
export const PLUGIN_SECRET_KINDS = ['bearer', 'basic', 'asc-jwt', 'google-service-account'] as const
export type PluginSecretKind = (typeof PLUGIN_SECRET_KINDS)[number]

export const isPluginSecretKind = (value: unknown): value is PluginSecretKind =>
  typeof value === 'string' && (PLUGIN_SECRET_KINDS as readonly string[]).includes(value)

/** One secret a manifest declares. */
export interface PluginSecretDeclaration {
  /** What the plugin calls it: `ctx.http.fetch(url, { auth: { secret: name } })`. */
  readonly name: string
  /** What the settings page calls it. The name when the manifest gives none. */
  readonly label: string
  readonly kind: PluginSecretKind
  /**
   * The hosts this secret may be sent to. Absent: any host the plugin's
   * network grant allows. A request to any other host is refused before the
   * value is read.
   */
  readonly hosts?: readonly string[]
  /** For a `bearer` secret: the header that carries the token as it is, in place of `Authorization: Bearer`. */
  readonly header?: string
  /** For a `bearer` secret: the query parameter that carries the token, in place of a header. Never with `header`. */
  readonly query?: string
  /**
   * The raw-read grant: the plugin may read the value itself with
   * `ctx.secrets.read`. It has its own consent line. Without it the plugin
   * can only have requests signed with the secret.
   */
  readonly read?: true
}

/** A secret's name: safe in a log line and in a settings row, and short. */
export const PLUGIN_SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

/** A header a secret may be sent in, as a manifest names it. */
const SECRET_HEADER = /^[A-Za-z][A-Za-z0-9-]{0,63}$/
/** A query parameter a secret may be sent in. */
const SECRET_QUERY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
/** Headers that say how the request itself travels, which the host's network stack writes. */
const TRANSPORT_HEADERS: ReadonlySet<string> = new Set([
  'connection', 'content-length', 'cookie', 'expect', 'host', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade',
])

/** Where a declaration sends its token, or why it does not say. Absent: `Authorization: Bearer`. */
const readPlacement = (declared: Record<string, unknown>, at: string): { readonly header?: string; readonly query?: string } | string => {
  const { kind, header, query } = declared
  if (header === undefined && query === undefined) return {}
  if (kind !== 'bearer') return `${at}: only a "bearer" secret names the header or query it is sent in`
  if (header !== undefined && query !== undefined) return `${at} names a header and a query; a secret is sent in one of them`
  if (header !== undefined) {
    if (typeof header !== 'string' || !SECRET_HEADER.test(header) || TRANSPORT_HEADERS.has(header.toLowerCase()) || /^proxy-/i.test(header)) {
      return `${at}.header must be the name of a header a service reads a key from, such as X-Api-Key`
    }
    return { header }
  }
  if (typeof query !== 'string' || !SECRET_QUERY.test(query)) return `${at}.query must be the name of a query parameter: letters, digits, ".", "_" or "-", at most 64`
  return { query }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The `secrets` a manifest declares, or why they are not declarations.
 *
 * Two shapes are read. The current one is a list of objects naming each
 * secret and its kind; the first one was a list of names, each read as a
 * `bearer` token so a manifest written for it still loads. Anything else —
 * an unknown kind, a name that is not one, a name listed twice — is a problem
 * the installer reports, not something to guess at.
 */
export const readPluginSecretDeclarations = (
  value: unknown,
): { readonly declarations: readonly PluginSecretDeclaration[]; readonly problem: string | null } => {
  if (value === undefined) return { declarations: [], problem: null }
  if (!Array.isArray(value)) return { declarations: [], problem: 'permissions.secrets must be a list' }
  const declarations: PluginSecretDeclaration[] = []
  const seen = new Set<string>()
  for (const [index, entry] of value.entries()) {
    const at = `permissions.secrets[${index}]`
    const declared = typeof entry === 'string' ? { name: entry, kind: 'bearer' } : entry
    if (!isRecord(declared)) return { declarations: [], problem: `${at} must be a name or an object with a name and a kind` }
    const name = declared['name']
    if (typeof name !== 'string' || !PLUGIN_SECRET_NAME.test(name)) {
      return { declarations: [], problem: `${at}.name must be letters, digits, ".", "_" or "-", at most 64, starting with a letter or digit` }
    }
    if (seen.has(name)) return { declarations: [], problem: `${at}: the secret "${name}" is declared twice` }
    seen.add(name)
    const kind = declared['kind']
    if (!isPluginSecretKind(kind)) {
      return { declarations: [], problem: `${at}.kind must be one of ${PLUGIN_SECRET_KINDS.join(', ')}` }
    }
    const label = typeof declared['label'] === 'string' && declared['label'].trim() ? declared['label'].trim().slice(0, 120) : name
    const hosts = declared['hosts']
    if (hosts !== undefined && (!Array.isArray(hosts) || hosts.length === 0 || hosts.some((one) => typeof one !== 'string' || !one.trim()))) {
      return { declarations: [], problem: `${at}.hosts must be a list of host names` }
    }
    if (declared['read'] !== undefined && typeof declared['read'] !== 'boolean') {
      return { declarations: [], problem: `${at}.read must be true or false` }
    }
    const placement = readPlacement(declared, at)
    if (typeof placement === 'string') return { declarations: [], problem: placement }
    declarations.push({
      name,
      label,
      kind,
      ...placement,
      ...(hosts === undefined ? {} : { hosts: (hosts as string[]).map((one) => one.trim()) }),
      ...(declared['read'] === true ? { read: true as const } : {}),
    })
  }
  return { declarations, problem: null }
}

/** Whose account a stored secret is: the person's own, or the one they gave the Lead. */
export type PluginSecretOwner = 'person' | 'lead'

/**
 * What the renderer is told about one declared secret. Never a value, and
 * nothing derived from one.
 */
export interface PluginSecretStatus {
  readonly name: string
  readonly label: string
  readonly kind: PluginSecretKind
  readonly set: boolean
  readonly owner?: PluginSecretOwner
  /** The vendor role the account holds, as the person wrote it ("App Manager"). */
  readonly role?: string
  readonly hosts?: readonly string[]
  readonly read?: true
}

export interface PluginSecretsView {
  readonly pluginId: string
  readonly items: readonly PluginSecretStatus[]
  /**
   * Secrets stored for this plugin id that it no longer declares as they are:
   * a name an earlier version declared, or one it now declares as another
   * kind. The plugin cannot use them; uninstalling deletes them with the rest
   * unless they are kept. Absent when there are none.
   */
  readonly undeclared?: number
  /** How stored values are protected, in words: "macOS Keychain". */
  readonly protection: string
  /** False where this host cannot store a value encrypted; the form is then read-only. */
  readonly available: boolean
}

/** A value, by kind. Crosses the wire once, renderer to host, in `plugin/secrets/set`. */
export type PluginSecretValue =
  | { readonly kind: 'bearer'; readonly token: string }
  | { readonly kind: 'basic'; readonly username: string; readonly password: string }
  | { readonly kind: 'asc-jwt'; readonly issuerId: string; readonly keyId: string; readonly privateKey: string }
  | { readonly kind: 'google-service-account'; readonly serviceAccount: string }

export interface PluginSecretWrite {
  readonly pluginId: string
  readonly name: string
  readonly value: PluginSecretValue
  readonly owner: PluginSecretOwner
  readonly role: string
}

/** The longest one field of a secret may be. A service-account JSON is a few KB. */
export const PLUGIN_SECRET_FIELD_LIMIT = 16_384

/** The fields each kind carries, in the order the form asks for them. */
export const PLUGIN_SECRET_FIELDS: Readonly<Record<PluginSecretKind, readonly string[]>> = {
  bearer: ['token'],
  basic: ['username', 'password'],
  'asc-jwt': ['issuerId', 'keyId', 'privateKey'],
  'google-service-account': ['serviceAccount'],
}

/**
 * The fields that are the secret itself, as against a name for it. Each must
 * be long enough that the host can take it out of whatever a service echoes
 * back.
 */
export const PLUGIN_SECRET_VALUE_FIELDS: ReadonlySet<string> = new Set(['token', 'password', 'privateKey', 'serviceAccount'])

/**
 * The fields kept exactly as entered. A Basic username and password travel
 * encoded, so a space at either end is part of the credential. Every other
 * field is stored without the spaces around it: a header drops them, a key
 * or JSON file does not need them, and an ID never has them.
 */
export const PLUGIN_SECRET_VERBATIM_FIELDS: ReadonlySet<string> = new Set(['username', 'password'])

/** The shortest a secret field may be. */
export const PLUGIN_SECRET_MIN_LENGTH = 8

/**
 * A value read as nothing more than its kind's fields, or why not. The reason
 * names a field and never repeats what was in it: these messages reach logs
 * and the renderer, and the thing being refused is a credential.
 */
export const readPluginSecretValue = (
  value: unknown,
): { readonly value: PluginSecretValue } | { readonly problem: string } => {
  if (!isRecord(value) || !isPluginSecretKind(value['kind'])) return { problem: 'expected a secret of a known kind' }
  const kind = value['kind']
  const fields = PLUGIN_SECRET_FIELDS[kind]
  for (const key of Object.keys(value)) {
    if (key !== 'kind' && !fields.includes(key)) return { problem: `unexpected field ${key}` }
  }
  const read: Record<string, string> = {}
  for (const field of fields) {
    const one = value[field]
    if (typeof one !== 'string' || one.trim() === '') return { problem: `${field} is required` }
    if (one.length > PLUGIN_SECRET_FIELD_LIMIT) return { problem: `${field} is too long` }
    if (/[\uD800-\uDFFF]/u.test(one)) return { problem: `${field} has characters that cannot be stored` }
    const kept = PLUGIN_SECRET_VERBATIM_FIELDS.has(field) ? one : one.trim()
    if (PLUGIN_SECRET_VALUE_FIELDS.has(field) && kept.length < PLUGIN_SECRET_MIN_LENGTH) {
      return { problem: `${field} must be at least ${PLUGIN_SECRET_MIN_LENGTH} characters` }
    }
    read[field] = kept
  }
  return { value: { kind, ...read } as PluginSecretValue }
}

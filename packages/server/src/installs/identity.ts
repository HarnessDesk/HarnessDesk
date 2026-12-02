import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Worker } from 'node:worker_threads'

import type { AcpAccountRecord } from '@harnessdesk/adapter-acp'
import { packagedPath } from '@harnessdesk/client/node'

import type { Account } from '@harnessdesk/protocol'

import type { KnownAgent } from './known-agents.js'

/**
 * Who an agent is signed in as, read from the agent's own files.
 *
 * ACP has no account query, and the agents below have no status command to
 * ask either — so a session that opened was all the desk had to go on, and
 * the account menu said "Signed in" for each of them. Each one does write
 * down how it authenticates, and some write down who as. These readers are
 * that record: read-only, read the way the agent itself reads it, and never
 * a write, a token refresh or a network call.
 *
 * Measured on 2026-09-09 against the vendors' own builds — Gemini CLI
 * 0.59.0, Cline 3.0.61 and the Antigravity ACP server 1.1.1 — not from their
 * documentation. A record a reader does not recognise names nobody, and the
 * adapter keeps saying "Signed in".
 */

export interface IdentityContext {
  /** The row's arguments, for an agent whose folder moves with a flag. */
  readonly args?: readonly string[]
  /** Where the agent is started; a relative folder in its arguments is relative to this. */
  readonly cwd?: string
  /** The environment the agent is started with. Defaults to the host's own. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** The home directory. Tests point it somewhere else. */
  readonly home?: string
}

export type IdentityReader = () => Account | null | Promise<Account | null>

/** Logout needs a complete record. Account reads may report a provider from either readable source. */
export type IdentityStatusReader = (purpose?: 'account' | 'logout', background?: boolean) => AcpAccountRecord | null | undefined | Promise<AcpAccountRecord | null | undefined>

export const identityStatusReaderFor = (
  known: Pick<KnownAgent, 'id'> | undefined,
  context: IdentityContext = {},
): IdentityStatusReader | undefined => known?.id === 'opencode' ? (purpose = 'logout', background) => openCodeIdentity(context, purpose, background) : undefined

/** The reader for the agent a row drives, when the desk knows where that agent writes it down. */
export const identityReaderFor = (
  known: Pick<KnownAgent, 'id'> | undefined,
  context: IdentityContext = {},
): IdentityReader | undefined => {
  switch (known?.id) {
    case 'gemini':
      return () => geminiIdentity(context)
    case 'antigravity-acp':
      return () => antigravityIdentity(context)
    case 'opencode':
      return async () => (await openCodeIdentity(context)) ?? null
    case 'cline':
      return () => clineIdentity(context)
    case 'devin':
      return () => devinIdentity(context)
    default:
      return undefined
  }
}

/** An address the agent recorded: the row says who. */
const signedInAs = (email: string): Account => ({ kind: 'agent', label: email, email })

/**
 * A method the agent recorded with no person attached: the row says how.
 * Anonymous in the protocol's sense — the label is not a person, so a
 * surface that names accounts names the agent instead.
 */
const signedInWith = (method: string): Account => ({ kind: 'agent', label: method, anonymous: true })

/**
 * Gemini CLI writes the method to `settings.json` —
 * `security.auth.selectedType`, or `selectedAuthType` at the top level in
 * files older than 0.3 — and, after a Google sign-in, the account to
 * `google_accounts.json` (`active`), the file its own `/about` reads.
 * `GEMINI_CLI_HOME` moves the home the `.gemini` folder sits in. With no
 * method chosen it takes one from the environment, in the order below.
 */
const geminiIdentity = (context: IdentityContext): Account | null => {
  const env = context.env ?? process.env
  const folder = join(nonEmpty(env['GEMINI_CLI_HOME']) ?? context.home ?? homedir(), '.gemini')
  const settings = readJson(join(folder, 'settings.json'))
  const method =
    nonEmpty(at(settings, 'security', 'auth', 'selectedType')) ??
    nonEmpty(at(settings, 'selectedAuthType')) ??
    geminiMethodFromEnv(env)
  switch (method) {
    case 'oauth-personal': {
      const email = nonEmpty(at(readJson(join(folder, 'google_accounts.json')), 'active'))
      return email ? signedInAs(email) : signedInWith('Google account')
    }
    case 'gemini-api-key':
      return signedInWith('Gemini API key')
    case 'vertex-ai':
      return signedInWith('Vertex AI')
    case 'compute-default-credentials':
    case 'cloud-shell':
      return signedInWith('Google Cloud credentials')
    case 'gateway':
      return signedInWith('Gemini gateway')
    default:
      return null
  }
}

/**
 * Gemini CLI's own fallback when no method is chosen — `getAuthTypeFromEnv`
 * in 0.59.0, branch for branch and in its order. `GOOGLE_API_KEY` is not in
 * it, and not by omission: Gemini reads that key only inside a method already
 * chosen (Vertex AI's express mode, or preferred over `GEMINI_API_KEY` once
 * the key method is), and on its own it chooses nothing — so no session opens
 * for there to be anyone to name.
 */
const geminiMethodFromEnv = (env: Readonly<Record<string, string | undefined>>): string | null => {
  if (env['GOOGLE_GENAI_USE_GCA'] === 'true') return 'oauth-personal'
  if (env['GOOGLE_GENAI_USE_VERTEXAI'] === 'true') return 'vertex-ai'
  if (nonEmpty(env['GOOGLE_GEMINI_BASE_URL'])) return 'gateway'
  if (nonEmpty(env['GEMINI_API_KEY'])) return 'gemini-api-key'
  if (env['CLOUD_SHELL'] === 'true' || env['GEMINI_CLI_USE_COMPUTE_ADC'] === 'true') return 'compute-default-credentials'
  return null
}

/**
 * The Antigravity ACP server records only the method — `auth.type` in its
 * own `settings.json` — and keeps the Google token in the macOS keychain
 * (`acp_token.json` where there is none), beside a refresh token and a
 * project id: never the address. So its row can say how it signed in and
 * not who as; learning that would mean reading the keychain or asking Google
 * with the token, and the desk does neither. `GEMINI_HOME`, when set, is the
 * `.gemini` folder itself.
 */
const antigravityIdentity = (context: IdentityContext): Account | null => {
  const env = context.env ?? process.env
  const folder = nonEmpty(env['GEMINI_HOME']) ?? join(context.home ?? homedir(), '.gemini')
  const method = nonEmpty(at(readJson(join(folder, 'antigravity-acp', 'settings.json')), 'auth', 'type'))
  switch (method) {
    case 'oauth-personal':
      return signedInWith('Google account')
    case 'oauth-business':
      return signedInWith('Gemini Enterprise')
    case 'gemini-api-key':
      return signedInWith('Gemini API key')
    // `vertex-ai` is the server's pre-rebrand spelling, still accepted.
    case 'agent-platform':
    case 'vertex-ai':
      return signedInWith('Agent Platform')
    default:
      return null
  }
}

/**
 * OpenCode has no account — it has providers, one credential each, all of
 * them in `auth.json` under its XDG data folder. `opencode auth list` draws
 * that file as a box of names and a count, which is why the row asks it
 * nothing (see `known-agents.ts`, and #749): the file is the record, and
 * this reads it the way OpenCode does.
 *
 * What comes back names the providers rather than a person, because that is
 * all there is to name — `anonymous`, so a surface that names accounts uses
 * OpenCode's own name and keeps this for the line beneath. An empty or
 * missing file is nobody, even when a session can open without a credential.
 * Measured against opencode 1.18.30 on 2026-09-17: `{"opencode":{"type":
 * "api","key":"…"}}`, one object per provider id, and `XDG_DATA_HOME` moves
 * the whole folder (checked by pointing it at an empty one, which listed
 * zero credentials).
 */
const openCodeIdentity = async (context: IdentityContext, purpose: 'display' | 'account' | 'logout' = 'display', background = false): Promise<AcpAccountRecord | null | undefined> => {
  const env = context.env ?? process.env
  const data = nonEmpty(env['XDG_DATA_HOME']) ?? join(context.home ?? homedir(), '.local', 'share')
  const path = join(data, 'opencode', 'auth.json')
  const files = openCodeFileProviders(path)
  if (files === null && purpose === 'logout') return undefined
  const fileNames = files === null ? null : JSON.stringify([...files].sort())
  const database = await openCodeSignIns(join(data, 'opencode', 'opencode.db'), purpose, background, fileNames)
  if (database === null && purpose === 'logout') return undefined
  // The provider can move between stores while the SQLite worker is reading.
  // An older file observation and a newer database result cannot prove sign-out.
  if (purpose !== 'display' && !isDeepStrictEqual(files, openCodeFileProviders(path))) return undefined
  const providers = [...new Set([...(files ?? []), ...(database ?? [])])]
    .filter((name) => name.trim() !== '')
  if (providers.length === 0) return purpose === 'account' && (files === null || database === null) ? undefined : null
  const account = signedInWith(
    providers.length > 3
      ? `${providers.slice(0, 3).join(', ')} +${providers.length - 3} more`
      : providers.join(', '),
  )
  // Sign-out follows the complete set, including providers omitted from the display label.
  return purpose === 'logout' ? { ...account, recordKey: JSON.stringify(providers.sort()) } : account
}

/** Only provider names leave this read. A missing file is empty, an unreadable file is inconclusive. */
const openCodeFileProviders = (path: string): string[] | null => {
  try {
    const auth: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return typeof auth === 'object' && auth !== null && !Array.isArray(auth) ? Object.keys(auth) : null
  } catch (error) {
    return isMissing(error) ? [] : null
  }
}

/**
 * OpenCode 2 keeps its sign-ins in `opencode.db` as well: a `credential`
 * table, one row per sign-in, `active` for the one each provider uses — an
 * OpenCode Console sign-in lands only there. Measured on opencode 2.0.32 on
 * 2026-10-17, reading the integration and time columns only (#1776). The
 * provider ids are read and nothing else: `value` is the credential.
 *
 * The file is OpenCode's, in WAL mode, and a plain read-only open would
 * create `-shm` and `-wal` beside it, so it is read the way the ledger reads
 * one: `readForeignDatabase` opens a quiet file without writing a byte and
 * copies a live one to read. The account is asked for on every read of a
 * row, so an answer is kept until the database changes size or time, or its
 * side files do and `LOG_INTERVAL_MS` has passed, so a live OpenCode's
 * database is not copied each time. A display read names nobody if the
 * database cannot be read. Explicit account reads and logout bypass the
 * delay. A periodic logout check must wait for a fresh answer before it can
 * use a changed log as proof that the outgoing account disappeared.
 */
const openCodeSignIns = async (path: string, purpose: 'display' | 'account' | 'logout', background: boolean, fileNames: string | null): Promise<readonly string[] | null> => {
  const status = purpose !== 'display'
  let stamp: OpenCodeStamp | null
  try { stamp = openCodeStamp(path, status) } catch { return status ? null : [] }
  if (stamp === null) return []
  const kept = openCodeRead.get(path)
  if (kept?.stamp === stamp.stamp) {
    kept.fileNames = fileNames
    return kept.providers
  }
  const active = openCodePending.get(path)
  if (active?.stamp === stamp.stamp) {
    const providers = await active.read
    const measured = openCodeRead.get(path)
    if (measured?.stamp === stamp.stamp) measured.fileNames = fileNames
    return providers ?? (status ? null : [])
  }
  // A provider disappearing from JSON may just have moved into this WAL.
  // Credential-value changes with the same provider names keep the budget.
  if (kept && (!status || background) && kept.database === stamp.database && kept.fileNames === fileNames && Date.now() - kept.at < LOG_INTERVAL_MS) {
    return purpose === 'logout' ? null : kept.providers
  }
  if (active) {
    await active.read
    return openCodeSignIns(path, purpose, background, fileNames)
  }
  const read = readOpenCodeProviders(path).then(providers => {
    if (providers !== null) openCodeRead.set(path, { ...stamp, fileNames, at: Date.now(), providers })
    return providers
  }).finally(() => openCodePending.delete(path))
  openCodePending.set(path, { stamp: stamp.stamp, read })
  return (await read) ?? (status ? null : [])
}

/** A live store can take seconds to copy. Only the database path and provider names cross this boundary. */
const readOpenCodeProviders = (path: string): Promise<readonly string[] | null> => new Promise<readonly string[] | null>(resolve => {
  const entry = packagedPath(fileURLToPath(new URL('./opencode-identity-worker.js', import.meta.url)))
  const worker = new Worker(entry, { workerData: path, execArgv: [] })
  worker.once('message', resolve)
  worker.once('error', () => resolve(null))
  worker.once('exit', () => resolve(null))
}).catch(() => null)

/**
 * A running OpenCode writes its log on every turn, so the log changing alone
 * re-reads (a copy, for a live database) at most this often; the database
 * itself changing always does. A sign-in that is still in the log shows
 * within it.
 */
const LOG_INTERVAL_MS = 30_000

interface OpenCodeStamp {
  /** The database and both side files, sizes and times. */
  readonly stamp: string
  /** The database alone. */
  readonly database: string
}

const openCodePending = new Map<string, { stamp: string; read: Promise<readonly string[] | null> }>()
const openCodeRead = new Map<string, OpenCodeStamp & { fileNames: string | null; readonly at: number; readonly providers: readonly string[] }>()

/** Sizes and times of the database and its side files; null when there is no database. */
const openCodeStamp = (path: string, status = false): OpenCodeStamp | null => {
  const parts: string[] = []
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      const stat = statSync(file)
      parts.push(`${stat.size}:${stat.mtimeMs}`)
    } catch (error) {
      if (status && !isMissing(error)) throw error
      if (file === path) return null
      parts.push('-')
    }
  }
  return { stamp: parts.join('|'), database: parts[0]! }
}

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'

/**
 * Cline writes every provider it has signed in to into
 * `data/settings/providers.json` and names the one in use
 * (`lastUsedProvider`); signed in to an account, that provider's
 * `auth.metadata.userInfo` carries the address. A provider signed in with a
 * bare key names nobody. `--data-dir` on the row moves the folder; a row
 * that moves only `--config` is not guessed at.
 */
/**
 * The folder `--data-dir` on the row points Cline at, resolved the way Cline
 * itself resolves it: relative to where Cline runs (the row's `cwd`, or the
 * desk's own directory, which an agent started without one inherits), `~`
 * expanded against the given home. Null when the row does not move it —
 * Cline has no environment variable for `--data-dir`, so this argument is
 * the only place a moved account is named. Shared with the usage binding
 * (`bootstrap.ts`), so a moved account is read the same way whichever asks.
 */
export const clineDataDirOverride = (context: Pick<IdentityContext, 'args' | 'cwd' | 'home'>): string | null => {
  const dataDir = flagValue(context.args ?? [], '--data-dir')
  if (dataDir === null) return null
  const home = context.home ?? homedir()
  return resolve(context.cwd ?? process.cwd(), dataDir.replace(/^~(?=$|\/)/, home))
}

const clineIdentity = (context: IdentityContext): Account | null => {
  const args = context.args ?? []
  const override = clineDataDirOverride(context)
  // A row that moves only `--config` is not guessed at: that flag says
  // nothing about where the data — and the account inside it — living.
  if (override === null && flagValue(args, '--config') !== null) return null
  const home = context.home ?? homedir()
  const folder = override ?? join(home, '.cline', 'data')
  const settings = readJson(join(folder, 'settings', 'providers.json'))
  const provider = flagValue(args, '--provider', '-P') ?? nonEmpty(at(settings, 'lastUsedProvider')) ?? 'cline'
  const auth = at(settings, 'providers', provider, 'settings', 'auth')
  const email = nonEmpty(at(auth, 'metadata', 'userInfo', 'email')) ?? nonEmpty(at(auth, 'email'))
  return email ? signedInAs(email) : null
}

const devinIdentity = (context: IdentityContext): Account | null => {
  const env = context.env ?? process.env
  const home = nonEmpty(env['DEVIN_HOME']) ?? context.home ?? homedir()
  const creds = readJson(join(home, '.devin', 'credentials.json'))
  const email =
    nonEmpty(at(creds, 'email')) ??
    nonEmpty(at(creds, 'user', 'email')) ??
    nonEmpty(at(creds, 'active', 'email'))
  return email ? signedInAs(email) : null
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown
  } catch {
    return null
  }
}

/** The value some keys down a parsed file, or undefined where any step is missing. */
const at = (value: unknown, ...keys: readonly string[]): unknown => {
  let here = value
  for (const key of keys) {
    if (typeof here !== 'object' || here === null || Array.isArray(here)) return undefined
    here = (here as Record<string, unknown>)[key]
  }
  return here
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null

/**
 * The value an option was last given — `--flag value`, `--flag=value`, or a
 * short spelling as `-f value` — or null. The last, and across every spelling
 * of the option, because that is how Cline reads its own arguments: its CLI
 * is built on commander (the binary embeds it), and commander 9.5 keeps the
 * last value of an option given twice and treats `-P` and `--provider` as one
 * option.
 */
const flagValue = (args: readonly string[], ...spellings: readonly string[]): string | null => {
  let value: string | null = null
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    for (const spelling of spellings) {
      if (arg === spelling) value = nonEmpty(args[index + 1])
      else if (spelling.startsWith('--') && arg.startsWith(`${spelling}=`)) value = nonEmpty(arg.slice(spelling.length + 1))
    }
  }
  return value
}

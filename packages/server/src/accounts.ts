import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { runtimeId, type RuntimeId } from '@harnessdesk/protocol'
import {
  besideDatabase, finishSetAside, isAccountFolderName, isDatabase, isUnfinishedRepair, linkConversations, makeRoomForLink, readLink,
  realConversations, setAside, type AgentLinks,
} from './account-links.js'
import { HomeFileReadError, readSavedFileSync, savedAtSync, savedRecord } from './home-file.js'

/** Whether a directory path is strictly a descendant of `parentDir`. */
const isUnder = (candidate: string, parentDir: string): boolean => {
  let resolvedParent = resolve(parentDir)
  let resolvedCandidate = resolve(candidate)
  try {
    resolvedParent = realpathSync.native(resolvedParent)
  } catch {}
  try {
    resolvedCandidate = realpathSync.native(resolvedCandidate)
  } catch {}
  const rel = relative(resolvedParent, resolvedCandidate)
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * More than one account of the same agent, on a machine whose agent keeps one.
 *
 * Codex holds exactly one credential in `$CODEX_HOME/auth.json`, so a second
 * sign-in overwrites the first — which is the bug this exists to fix. The only
 * lever the CLI offers is `CODEX_HOME`, and pointing a second process at an
 * empty directory would separate the credentials *and* the session history,
 * losing threads the user expects every Codex account to be able to open.
 *
 * So a slot's home is a **symlink farm**: one link per entry of the agent's
 * real home, for every entry except the credential. The account is private;
 * the sessions, the state database, the config, the skills and the plugins are
 * the same files on disk. Measured against Codex 0.149.0: two app-servers, one
 * signed in and one not, list the same threads with the same titles, and the
 * shared SQLite passes `pragma quick_check` afterwards — Codex already expects
 * its CLI and its desktop app to share a home, and this is the same shape.
 */

export interface AccountSlot {
  /** The runtime id this slot is registered under, e.g. `codex-7f3a91`. */
  readonly id: RuntimeId
  /** The runtime whose account this is another of — the primary's id. */
  readonly agent: RuntimeId
  /** This slot's `CODEX_HOME`: the symlink farm. */
  readonly home: string
  readonly createdAt: number
  /**
   * Set when this account pays its own way.
   *
   * A **plan account** signs into the vendor and keeps the credential in
   * `auth.json`. A **gateway account** never signs in at all: it reaches the
   * same agent and the same models through an endpoint of the user's own, and
   * what authorises it is a key in the credential broker, named here only by
   * reference. `endpoint` is the upstream the user typed — the agent is given
   * a loopback address instead, never this one.
   */
  readonly gateway?: {
    readonly name: string
    readonly endpoint: string
    readonly credentialRef: string
  }
}

/**
 * The provider name a gateway account's config defines. Deliberately not a
 * name any user would choose, because the whole file is ours to rewrite.
 */
const GATEWAY_PROVIDER = 'harnessdesk_gateway'

/**
 * What never gets a link.
 *
 * `auth.json` is the whole point. The rest are per-process by nature: `ipc`
 * carries the app-server daemon's sockets, and two homes sharing one socket
 * directory would have each process answering for the other's home.
 */
const PRIVATE_ENTRIES = new Set(['auth.json', 'ipc', 'tmp', '.tmp', '.DS_Store'])

/**
 * Directories that must be shared even before the agent has made them.
 *
 * A link can only be made to something that exists, and these do not exist
 * until the agent first needs them — which on a home that has never opened a
 * conversation is after the slot was farmed. Left alone, each account then
 * makes its *own* copy, and the whole point of the directory is lost.
 *
 * `thread-writer-locks` is where Codex keeps one `flock` per conversation so
 * that exactly one process is ever writing a thread's rollout. Two accounts
 * holding separate lock directories are two processes appending to one file,
 * each certain it is alone. That is worse than the refusal the sharing
 * causes: a refusal is a sentence, and this is a damaged transcript. Measured
 * on 0.149.0: farmed before the directory existed, both accounts took a lock
 * and both resumed the same thread.
 *
 * `mcp-oauth-locks` is here by the same structural argument rather than by
 * measurement: Codex names it in `rmcp-client/src/oauth/store_lock.rs` and
 * waits on it "for another process to finish updating MCP OAuth store state",
 * which is a lock over the token store the accounts already share. Two
 * private copies of a lock over one shared store is the same mistake; what
 * has not been reproduced here is what it costs.
 *
 * So the entries are created in the agent's own home in order to be linked.
 * They are directories the agent makes for itself the moment it needs them —
 * making them early costs nothing and is not a change to the user's data.
 */
const SHARED_ON_DEMAND = ['thread-writer-locks', 'mcp-oauth-locks']

/** Where a slot's home lives, given the directory HarnessDesk persists into. */
export const slotHome = (stateDir: string, id: RuntimeId): string =>
  join(stateDir, 'accounts', id)

/** The agent's own home — the one the slots are farmed from. */
export const codexPrimaryHome = (override?: string | null): string =>
  override ?? process.env['CODEX_HOME'] ?? join(homedir(), '.codex')

/**
 * Makes `slot` a mirror of `primary` in symlinks, minus the credential.
 *
 * Idempotent, and run on every start rather than only at creation: the agent
 * adds files to its home over time, and a file the agent rewrites atomically
 * lands as a real file where the link was — replacing it here is what keeps a
 * slot from quietly drifting into a private copy. Returns the entries linked.
 */
export const linkHome = (
  primary: string,
  slot: string,
  /**
   * Entries this slot keeps to itself on top of the usual ones. A gateway
   * account passes `config.toml`, because that file is how it is told which
   * endpoint to use — and a symlink there would mean writing the gateway
   * provider *into the user's own Codex config*, which is the one thing this
   * whole design exists to avoid.
   */
  alsoPrivate: ReadonlySet<string> = new Set(),
  /**
   * Entries that hold conversations (`AgentLinks.conversations`). Shared from
   * the first, like the locks: an account that archives before the agent ever
   * has would make a folder of its own. One that did keeps it: a link in its
   * place would delete conversations.
   */
  conversations: readonly string[] = [],
  log?: (message: string, details?: unknown) => void,
): readonly string[] => {
  mkdirSync(slot, { recursive: true })
  const linked: string[] = []
  let entries: readonly string[]
  try {
    entries = readdirSync(primary)
  } catch {
    return linked // No agent home yet: the slot is an empty directory, which is legal.
  }
  for (const entry of [...SHARED_ON_DEMAND, ...conversations]) {
    if (entries.includes(entry) || alsoPrivate.has(entry)) continue
    try {
      mkdirSync(join(primary, entry), { recursive: true })
      entries = [...entries, entry]
    } catch {
      // A directory we cannot make is one the agent will make itself, and the
      // next start links it. Never a reason to fail a sign-in.
    }
  }
  const wanted = new Set<string>()
  const link = (entry: string): void => {
    wanted.add(entry)
    const target = join(primary, entry)
    const path = join(slot, entry)
    const current = readLink(path)
    if (current !== target) {
      if (current !== null || existsSync(path)) rmSync(path, { recursive: true, force: true })
      // A link we cannot make is one entry the slot does without, not a
      // failed sign-in: the credential is what the slot is really for.
      try { symlinkSync(target, path) } catch { return }
    }
    linked.push(entry)
  }
  const shared = entries.filter(entry => !PRIVATE_ENTRIES.has(entry) && !alsoPrivate.has(entry))
  for (const entry of conversations) {
    if (shared.includes(entry) && (readLink(join(slot, entry)) !== null || makeRoomForLink(join(slot, entry)))) link(entry)
  }
  // An account that sees the shared conversations needs the shared databases:
  // what was said last, names and archives are in there. One it made itself, when
  // the agent had none yet, makes room. Beside conversations of its own it stays.
  if (conversations[0] !== undefined && readLink(join(slot, conversations[0])) !== null) {
    for (const entry of realConversations(readdirSync(slot, { withFileTypes: true }), [])) {
      if (!isDatabase(entry) || !shared.includes(entry)) continue
      const problem = setAside(slot, entry)
      log?.(problem === null ? "an account's own database was set aside for the shared one"
        : problem === 'full' ? 'an account has three databases of one name set aside, so it keeps its own'
          : "an account's own database could not be set aside, so it stays", { home: slot, database: entry })
    }
  }
  const listed = readdirSync(slot, { withFileTypes: true })
  const kept = realConversations(listed, conversations)
  // The log and index of a database belong to it alone. Beside an account's own
  // database, links to the shared one's would have SQLite read them into it.
  const notLinked = new Set([...finishSetAside(slot, listed), ...[...kept].flatMap(entry => [entry, ...besideDatabase(entry)])])
  for (const entry of shared) if (!wanted.has(entry) && !notLinked.has(entry)) link(entry)
  // Links to entries the agent no longer has would resolve to nothing, and a
  // dangling `config.toml` reads worse than an absent one.
  for (const entry of readdirSync(slot)) {
    if (wanted.has(entry) || PRIVATE_ENTRIES.has(entry) || alsoPrivate.has(entry)) continue
    if (readLink(join(slot, entry)) === null) continue
    rmSync(join(slot, entry), { force: true })
  }
  return linked
}

/** What a gateway slot keeps to itself, over and above `PRIVATE_ENTRIES`. */
export const gatewayPrivateEntries: ReadonlySet<string> = new Set(['config.toml'])

/**
 * Points a gateway account's Codex at its loopback address.
 *
 * Called on every start rather than only at creation, because `endpoint` is a
 * loopback port that a restart changes. `wire_api = "responses"` is the only
 * value Codex accepts, and the provider is keyless on purpose: the gateway
 * token rides in the path of `endpoint`, so the real key stays in the broker
 * and no part of it appears in this file, in `ps`, or in the agent's
 * environment.
 *
 * The file is written whole, and any symlink found at that path is removed
 * first — a slot promoted from an older roster could still have one pointing
 * at the user's own config, and writing through it would edit their Codex.
 */
export const writeGatewayConfig = (home: string, name: string, endpoint: string): void => {
  mkdirSync(home, { recursive: true })
  const path = join(home, 'config.toml')
  if (readLink(path) !== null) rmSync(path, { force: true })
  const body = [
    '# Written by HarnessDesk on every start; edits here are lost.',
    '# This is a gateway account: it reaches the model through the endpoint',
    '# below, and its key lives in HarnessDesk, not in this file.',
    `model_provider = "${GATEWAY_PROVIDER}"`,
    '',
    `[model_providers.${GATEWAY_PROVIDER}]`,
    `name = ${JSON.stringify(name)}`,
    `base_url = ${JSON.stringify(endpoint)}`,
    'wire_api = "responses"',
    '',
  ].join('\n')
  writeFileSync(path, body, 'utf8')
}

/** Whether a slot has been signed in — the one file the farm never links. */
export const slotHasCredential = (home: string): boolean => existsSync(join(home, 'auth.json'))

/**
 * Who a credential home is signed in as, as an opaque string to compare.
 *
 * Two accounts of one agent are two credentials, and two credentials naming
 * the same identity are not two accounts — they are one account signed in
 * twice, with two rows, two quotas that are really one, and two app-servers
 * competing for the same threads. The agent cannot tell us: Codex's
 * `account/read` answers an email and a plan, and an email is not an identity,
 * because one person can hold two ChatGPT workspaces and those *are* two
 * accounts, with separate limits, worth separate rows.
 *
 * The credential says it exactly. `auth.json` carries an OIDC id token whose
 * `sub` is the person and whose `chatgpt_account_id` is the workspace, so the
 * pair is the identity. The token is read, never verified — this is comparing
 * two files the user already has, not admitting anyone — and its claims are
 * never surfaced, only hashed into a comparison.
 *
 * Null means "cannot tell", which is deliberately not "the same": an
 * unreadable, absent, or unrecognised credential is never folded into another.
 * A gateway account has no `auth.json` at all and answers null for that reason.
 *
 * **Both halves are required, and a missing workspace is null rather than an
 * empty one.** Codex documents the claim as optional — "this may be `null`
 * when the prior auth state did not include a workspace identifier
 * (`chatgpt_account_id`)", `ChatgptAuthTokensRefreshParams` — so a token shape
 * that drops it is a real possibility, not a hypothetical. Fingerprinting
 * `sub` with an empty workspace would make every workspace of one person hash
 * alike, and the two accounts this whole function exists to keep apart would
 * be folded into one. The two failures are not symmetrical: folding wrongly
 * deletes an account the user has, while declining to fold leaves a duplicate
 * row, which is only the bug this change fixes still being visible. So the
 * uncertain case takes the visible failure.
 */
export const accountIdentity = (home: string): string | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const auth = parsed as { tokens?: unknown; OPENAI_API_KEY?: unknown }
  const tokens = typeof auth.tokens === 'object' && auth.tokens !== null ? (auth.tokens as Record<string, unknown>) : null
  const claims = tokens && typeof tokens['id_token'] === 'string' ? jwtClaims(tokens['id_token']) : null
  if (claims) {
    const subject = text(claims['sub'])
    // Codex copies the claim to `tokens.account_id` when it writes the file,
    // so either source is the same workspace; a credential carrying neither
    // is one this cannot answer for.
    const scoped = claims['https://api.openai.com/auth']
    const workspace =
      text(
        typeof scoped === 'object' && scoped !== null
          ? (scoped as Record<string, unknown>)['chatgpt_account_id']
          : undefined,
      ) ?? text(tokens?.['account_id'])
    if (subject !== null && workspace !== null) {
      return `chatgpt:${fingerprint(`${subject}:${workspace}`)}`
    }
  }
  // An API-key home has no token to read; the key itself is the identity, and
  // is hashed rather than held so that nothing above this line can leak it.
  const key = text(auth.OPENAI_API_KEY)
  if (key !== null) return `apiKey:${fingerprint(key)}`
  return null
}

/** A non-empty string, or null — the only shape worth putting in an identity. */
const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null

/** The claims of an unverified JWT, or null if it is not one. */
const jwtClaims = (token: string): Record<string, unknown> | null => {
  const payload = token.split('.')[1]
  if (payload === undefined) return null
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return typeof decoded === 'object' && decoded !== null ? (decoded as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Short, stable, and one-way: identities are compared, never read back. */
const fingerprint = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 32)

/**
 * Says that an account's folder is to be cleared, from before its row goes
 * until that is done. A desk that ends in between finds it at its next start.
 */
const REMOVING = '.harnessdesk-removing'

/**
 * Takes an account out of its folder: the sign-in first, then everything that
 * does not hold conversations, whatever it is called. Returns what stays
 * besides the links (see `realConversations`), and what could not be deleted:
 * one such entry holds up no other.
 */
const clearHome = (
  slot: AccountSlot, links: AgentLinks | undefined, keepLinks: boolean,
): { readonly kept: readonly string[]; readonly failed: readonly string[] } => {
  const credentials = links?.credentials ?? ['auth.json']
  // One that fails here is still in the listing, so it is tried again and counted there.
  for (const entry of credentials) try { rmSync(join(slot.home, entry), { recursive: true, force: true }) } catch {}
  const conversations = links?.conversations ?? []
  const listed = readdirSync(slot.home, { withFileTypes: true })
  const kept = realConversations(listed, conversations, credentials)
  const failed: string[] = []
  for (const { name: entry } of listed) {
    const path = join(slot.home, entry)
    if (entry === REMOVING || kept.has(entry)) continue
    if (keepLinks && conversations.includes(entry) && readLink(path) !== null) continue
    try { rmSync(path, { recursive: true, force: true }) } catch (error) { failed.push(`${entry}: ${String(error)}`) }
  }
  return { kept: [...kept].sort(), failed: failed.sort() }
}

/**
 * Whether a slot is finished, by whichever route it authorises.
 *
 * A gateway account is complete the moment it is made: the key was given up
 * front and is already in the broker, and there is no sign-in still to do. It
 * will never have an `auth.json`, so asking `slotHasCredential` about one is
 * asking the wrong question — and answering it would delete the account.
 */
export const slotConfigured = (slot: AccountSlot): boolean =>
  slot.gateway !== undefined || slotHasCredential(slot.home)

/**
 * The roster, on disk beside the agent registry.
 *
 * A plain file read synchronously for the same reason `agents.json` is: the
 * host is wired up before anything is awaited, and a slot that arrived one
 * tick late would be a runtime the first `sync` did not mention.
 */
export class AccountSlots {
  #slots: AccountSlot[] = []
  /** Rows this desk cannot use, as they were read: a home outside its folder, as when the desk moved. Saved back. */
  #others: readonly unknown[] = []
  #loaded = false
  readonly #uncertainRemovals = new Map<AccountSlot, number>()
  readonly #heldHomes = new Map<symbol, AccountSlot>()

  constructor(
    private readonly file: string,
    private readonly log?: (message: string, details?: unknown) => void,
    /** What each agent's adapter says of its home; see `AgentLinks`. */
    private readonly links: ReadonlyMap<string, AgentLinks> = new Map(),
  ) {
    this.list()
  }

  list(): readonly AccountSlot[] {
    if (!this.#loaded) {
      try { this.#readForWrite() }
      catch (error) {
        if (!(error instanceof HomeFileReadError)) throw error
      }
    }
    return this.#slots
  }

  find(id: RuntimeId): AccountSlot | null {
    return this.list().find((slot) => slot.id === id) ?? null
  }

  of(agent: RuntimeId): readonly AccountSlot[] {
    return this.list().filter((slot) => slot.agent === agent)
  }

  #readForWrite(): void {
    const saved = readRoster(this.file)
    // Once loaded, the host owns these slot objects. Keep their identities
    // through a read check so rollback can still find its exact owner.
    if (this.#loaded) return
    this.#slots = saved.slots
    this.#others = saved.others
    this.#loaded = true
  }

  positionOf(slot: AccountSlot): number {
    const index = this.#slots.indexOf(slot)
    return index < 0 ? (this.#uncertainRemovals.get(slot) ?? -1) : index
  }

  /** Protect one exact owner's home until its removal can safely release it. */
  holdHome(slot: AccountSlot): () => void {
    const token = Symbol('account home owner')
    this.#heldHomes.set(token, slot)
    return () => { this.#heldHomes.delete(token) }
  }

  /**
   * Allocates one more account of `agent` and builds its home.
   *
   * The id carries a random suffix rather than a counter: session keys are
   * runtime-scoped, so a recycled `codex-2` would inherit the deleted
   * account's rows the moment anything cached them.
   */
  add(
    agent: RuntimeId,
    primary: string,
    stateDir: string,
    gateway?: AccountSlot['gateway'],
    available: (id: RuntimeId) => boolean = () => true,
  ): AccountSlot {
    this.#readForWrite()
    let id: RuntimeId | undefined
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const candidate = runtimeId(`${agent}-${randomBytes(3).toString('hex')}`)
      if (!this.find(candidate) && available(candidate) &&
          !lstatSync(slotHome(stateDir, candidate), { throwIfNoEntry: false })) {
        id = candidate
        break
      }
    }
    if (id === undefined) throw new Error('Could not allocate an unused account id.')
    const home = slotHome(stateDir, id)
    const linked = linkHome(primary, home, gateway ? gatewayPrivateEntries : undefined, this.links.get(agent)?.conversations, this.log)
    const slot: AccountSlot = { id, agent, home, createdAt: Date.now(), ...(gateway ? { gateway } : {}) }
    this.#slots = [...this.#slots, slot]
    if (!this.#write()) {
      // It would look added and be gone after a restart, sign-in and all.
      this.#slots = this.#slots.filter(entry => entry !== slot)
      this.purge(slot, false)
      throw new Error(`The account was not added: HarnessDesk could not save ${this.file}. Check that your user can write there and that the disk has room, then try again.`)
    }
    this.log?.('account slot created', {
      runtime: id,
      home,
      linked: linked.length,
      ...(gateway ? { gateway: gateway.name } : {}),
    })
    return slot
  }

  /** Forgets one saved slot, purging its home only when no retained row uses it. */
  remove(id: RuntimeId, purge = true, selected?: AccountSlot): AccountSlot | null {
    this.#readForWrite()
    const slot = selected === undefined ? this.find(id)
      : this.#slots.find(entry => entry === selected && entry.id === id) ?? null
    if (!slot) return null
    // A registered owner can select the saved slot object even when another agent's
    // ignored row precedes it. The id-only API forgets just the first match.
    this.#slots = this.#slots.filter((entry) => entry !== slot)
    if (purge) this.#mark(slot)
    this.#write()
    if (purge) this.purge(slot)
    return slot
  }

  /** Forgets an account nothing ever ran as, so no conversation can lead through its folder. */
  discard(slot: AccountSlot): void {
    if (this.remove(slot.id, false, slot)) this.purge(slot, false)
  }

  /**
   * Persist an exact removal before the host stops its owner. `clears` says that
   * its folder is to be cleared after that, by this desk or by the next start.
   */
  forgetDurably(id: RuntimeId, selected: AccountSlot, clears = false): AccountSlot {
    this.#readForWrite()
    const slot = this.#slots.find(entry => entry === selected && entry.id === id)
      ?? (selected.id === id && this.#uncertainRemovals.has(selected) ? selected : undefined)
    if (!slot) throw new Error('The account slot is no longer owned by this runtime.')
    const position = this.positionOf(slot)
    const remaining = this.#slots.filter(entry => entry !== slot)
    const body = this.#body(remaining)
    if (clears) this.#mark(slot)
    else this.#unmark(slot.home)
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const target = savedAtSync(this.file), temporary = `${target}.tmp-${process.pid}`
      writeFileSync(temporary, body, { encoding: 'utf8', flush: true })
      renameSync(temporary, target)
    } catch (error) {
      // Some failures can be reported after the rename took effect. Reconcile
      // only an exact observed body and remember the owner so a retry can
      // confirm the removal; neither outcome authorizes a home purge here.
      try {
        if (readFileSync(this.file, 'utf8') === body) {
          this.#slots = remaining
          this.#uncertainRemovals.set(slot, position)
        }
      } catch {}
      if (this.#slots.includes(slot)) this.#unmark(slot.home)
      throw error
    }
    this.#slots = remaining
    this.#uncertainRemovals.delete(slot)
    return slot
  }

  /** Restore an exact row after a failed sign-out, without purging its home. */
  restoreDurably(slot: AccountSlot, position = this.#slots.length): void {
    if (this.#slots.includes(slot)) return
    // Keep the exact owner retryable even if writing the restoration fails.
    this.#uncertainRemovals.set(slot, position)
    this.#readForWrite()
    const restored = [...this.#slots]
    restored.splice(Math.max(0, Math.min(position, restored.length)), 0, slot)
    const body = this.#body(restored)
    mkdirSync(dirname(this.file), { recursive: true })
    const target = savedAtSync(this.file), temporary = `${target}.tmp-${process.pid}`
    writeFileSync(temporary, body, { encoding: 'utf8', flush: true })
    try { renameSync(temporary, target) } catch (error) {
      try { if (readFileSync(this.file, 'utf8') === body) { this.#slots = restored; this.#uncertainRemovals.delete(slot); this.#unmark(slot.home) } } catch {}
      throw error
    }
    this.#slots = restored
    this.#uncertainRemovals.delete(slot)
    this.#unmark(slot.home)
  }

  /** Written before the row goes. A folder that cannot be marked can still be removed, as before there were marks. */
  #mark(slot: AccountSlot): void {
    if (!this.links.has(slot.agent) || !this.#isOwnFolder(slot.home)) return
    try { writeFileSync(join(slot.home, REMOVING), slot.agent, { flush: true }) }
    catch (error) { this.log?.('account folder could not be marked for its removal', { home: slot.home, error: String(error) }) }
  }

  #unmark(home: string): void {
    if (!this.#isOwnFolder(home)) return
    try { rmSync(join(home, REMOVING), { force: true }) }
    catch (error) { this.log?.('account folder kept the mark of a removal', { home, error: String(error) }) }
  }

  /** A real folder in the desk's accounts folder, never one reached through a link. */
  #isOwnFolder(home: string): boolean {
    return isUnder(home, this.#accountsDir) && lstatSync(home, { throwIfNoEntry: false })?.isDirectory() === true
  }

  get #accountsDir(): string {
    return resolve(dirname(this.file), 'accounts')
  }

  /**
   * Finishes removals an earlier desk was cut off in: marked folders whose row
   * is gone. Before anything else reads the folders.
   *
   * A mark beside a row, also one this desk cannot use, is of a removal that
   * never happened. A folder without a mark is left as it is: an account whose
   * owner could not be read keeps its folder on purpose.
   */
  finishRemovals(): void {
    const accountsDir = this.#accountsDir
    if (!lstatSync(accountsDir, { throwIfNoEntry: false })?.isDirectory()) return
    const marked = readdirSync(accountsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && lstatSync(join(accountsDir, entry.name, REMOVING), { throwIfNoEntry: false })?.isFile())
    if (marked.length === 0) return
    this.#readForWrite()
    const rows = [...this.#slots, ...this.#others] as readonly (Partial<AccountSlot> | null)[]
    for (const { name } of marked) {
      const home = join(accountsDir, name)
      if (rows.some(row => row?.id === name || (typeof row?.home === 'string' && resolve(row.home) === home))) {
        this.#unmark(home)
        continue
      }
      try {
        const agent = readFileSync(join(home, REMOVING), 'utf8') as RuntimeId
        if (!this.links.has(agent)) continue
        this.purge({ id: runtimeId(name), agent, home, createdAt: 0 })
        if (!existsSync(join(home, REMOVING))) this.log?.('a removal that was cut off is finished', { home })
      } catch (error) {
        this.log?.('a removal that was cut off could not be finished', { home, error: String(error) })
      }
    }
  }

  /**
   * Purge only after the owner has stopped and the row has been persisted.
   *
   * What `realConversations` names stays, and so do the links to the
   * conversations, because the agent has their paths written down as leading
   * through this folder: without them it refuses to open its own files. What is
   * left is not an account. Accounts are the roster's rows, never the folders on
   * disk, and `add` takes no name that is in use here.
   */
  purge(slot: AccountSlot, keepLinks = true): void {
    if (this.#homeStillReferenced(slot.home)) {
      this.log?.('account slot home kept for a retained row')
      return
    }
    // `rm` of a symlink removes the link, never what it points at.
    try {
      if (isUnder(slot.home, this.#accountsDir)) {
        const links = this.links.get(slot.agent)
        let kept: readonly string[] = [], failed: readonly string[] = []
        // If slot.home itself is a symlink, delete the link without recursing into target
        if (readLink(slot.home) !== null) rmSync(slot.home, { force: true })
        else ({ kept, failed } = clearHome(slot, links, keepLinks))
        if (kept.length > 0) this.log?.('account folder kept what may hold conversations', { home: slot.home, kept })
        const linked = keepLinks && links ? linkConversations(slot.home, links) : []
        if (failed.length > 0) {
          // The mark stays, so the next start tries these again.
          this.log?.('account slot home could not be removed', { home: slot.home, failed })
          return
        }
        rmSync(join(slot.home, REMOVING), { force: true })
        if (linked.length === 0 && existsSync(slot.home) && readdirSync(slot.home).length === 0) rmdirSync(slot.home)
      } else {
        this.log?.('account slot home outside accounts directory, skipping removal', { home: slot.home })
      }
    } catch (error) {
      this.log?.('account slot home could not be removed', { home: slot.home, error: String(error) })
    }
  }

  /**
   * Makes the folders of removed accounts again, with their conversation links
   * and nothing else, for the names the agent's record still leads through.
   *
   * Older versions deleted those folders whole. Only a name this desk gives an
   * account is taken, only where nothing is or where a repair was cut off, and
   * only while the links lead to the agent's own home. Returns the folders made
   * or finished, and those nothing could be linked in.
   */
  restoreConversations(agent: RuntimeId, names: readonly string[]): { made: readonly string[]; missing: readonly string[] } {
    const made: string[] = [], missing: string[] = []
    if (names.length === 0) return { made, missing }
    const links = this.links.get(agent)
    const accountsDir = this.#accountsDir
    if (!links || !lstatSync(accountsDir, { throwIfNoEntry: false })?.isDirectory() || isUnder(links.home, accountsDir)) return { made, missing }
    // An unreadable roster cannot say which folders are accounts.
    this.#readForWrite()
    for (const name of names) {
      const home = join(accountsDir, name)
      if (!isAccountFolderName(agent, name) || this.find(runtimeId(name))) continue
      const there = lstatSync(home, { throwIfNoEntry: false }) !== undefined
      if (there && !isUnfinishedRepair(home, links)) continue
      const before = there ? readdirSync(home).length : 0
      const linked = linkConversations(home, links).length
      if (linked > before) made.push(name)
      // One entry the agent does not have yet is no failure: nothing can lead through it.
      if (linked === 0 || links.conversations.some(entry => existsSync(join(links.home, entry)) && readLink(join(home, entry)) === null)) missing.push(name)
      if (linked === 0) try { rmdirSync(home) } catch {} // Leave nothing that leads nowhere.
    }
    return { made, missing }
  }

  /** A hand-edited roster may share, alias or nest credential homes. */
  #homeStillReferenced(home: string): boolean {
    const retained = [...this.#slots, ...this.#uncertainRemovals.keys(), ...this.#heldHomes.values()]
    if (retained.length === 0) return false
    // An unreadable or missing path may conceal an alias. Keep the removed
    // home when either side cannot be resolved, even if that leaves an orphan.
    const physical = (path: string): string | null => {
      try { return realpathSync.native(path) } catch { return null }
    }
    const removed = physical(home)
    if (removed === null) return true
    return retained.some(entry => {
      const retained = physical(entry.home)
      return retained === null || retained === removed || isUnder(retained, removed) || isUnder(removed, retained)
    })
  }

  /** Re-mirrors every slot of `agent`. Called on start, before the runtimes come up. */
  relink(agent: RuntimeId, primary: string): void {
    for (const slot of this.of(agent)) {
      linkHome(primary, slot.home, slot.gateway ? gatewayPrivateEntries : undefined, this.links.get(agent)?.conversations, this.log)
    }
  }

  /**
   * Drops slots that never got a credential.
   *
   * A slot is made before the sign-in that fills it, so one abandoned halfway
   * leaves a home holding nothing but symlinks and a row saying "Not
   * connected". Keeping it across a restart would let those pile up, one per
   * change of mind; a start is late enough that anything still empty is
   * abandoned rather than in flight.
   */
  pruneEmpty(agent: RuntimeId): readonly RuntimeId[] {
    const empty = this.of(agent).filter((slot) => !slotConfigured(slot))
    for (const slot of empty) this.remove(slot.id, true, slot)
    if (empty.length > 0) this.log?.('abandoned account slots removed', { count: empty.length })
    return empty.map((slot) => slot.id)
  }

  /**
   * Drops slots signed in as somebody an earlier account already is.
   *
   * A second sign-in that lands on the same identity has not added an account
   * — it has made a copy of one, and the copy is worse than useless: it shows
   * a second row for one person, halves nothing and doubles nothing, and puts
   * a second app-server on the same threads so that opening one can be refused
   * by the other. Codex cannot refuse it, because at the point the browser
   * comes back there is nothing left to refuse; the roster is where it is
   * visible, so this is where it is undone.
   *
   * The agent's own account always wins, then the oldest slot: whoever was
   * here first keeps the row, so a fold never moves the account a user has
   * already named, tinted and been running turns as.
   *
   * Only the farm is deleted, never a sign-out. The identity being dropped is
   * one another account still holds, and revoking it there would sign the user
   * out of the account they kept — the opposite of the repair.
   */
  pruneDuplicates(agent: RuntimeId, primary: string): readonly RuntimeId[] {
    const seen = new Set<string>()
    const own = accountIdentity(primary)
    if (own !== null) seen.add(own)
    const folded: AccountSlot[] = []
    for (const slot of this.of(agent)) {
      const identity = accountIdentity(slot.home)
      if (identity === null) continue // Cannot tell is never the same.
      if (seen.has(identity)) folded.push(slot)
      else seen.add(identity)
    }
    for (const slot of folded) this.remove(slot.id, true, slot)
    if (folded.length > 0) {
      this.log?.('duplicate account slots removed', { count: folded.length, slots: folded.map(slot => slot.id) })
    }
    return folded.map(slot => slot.id)
  }

  #body(slots: readonly AccountSlot[]): string {
    return `${JSON.stringify({ accounts: [...slots, ...this.#others] }, null, 2)}\n`
  }

  /** False when the list could not be saved: the last one is still there, whole. */
  #write(): boolean {
    const body = this.#body(this.#slots)
    try {
      mkdirSync(join(this.file, '..'), { recursive: true })
      const target = savedAtSync(this.file), temporary = `${target}.tmp-${process.pid}`
      writeFileSync(temporary, body, { encoding: 'utf8', flush: true })
      renameSync(temporary, target)
      return true
    } catch (error) {
      this.log?.('the account roster could not be written', { file: this.file, error: String(error) })
      return false
    }
  }
}

/** Absent is legal; present and malformed is not. */
const isGateway = (value: AccountSlot['gateway']): boolean =>
  value === undefined ||
  (typeof value === 'object' &&
    value !== null &&
    typeof value.name === 'string' &&
    typeof value.endpoint === 'string' &&
    typeof value.credentialRef === 'string')

const readRoster = (file: string): { slots: AccountSlot[]; others: unknown[] } => readSavedFileSync(file, text => {
  const { accounts } = savedRecord(file, text)
  if (!Array.isArray(accounts)) throw new TypeError('Invalid account roster')
  const accountsDir = resolve(dirname(file), 'accounts')
  const usable = (entry: unknown): entry is AccountSlot =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as AccountSlot).id === 'string' &&
      typeof (entry as AccountSlot).agent === 'string' &&
      typeof (entry as AccountSlot).home === 'string' &&
      isUnder((entry as AccountSlot).home, accountsDir) &&
      // A half-written gateway is worse than none: the slot would be kept
      // through `pruneEmpty` as a gateway account and then have no endpoint
      // to reach. Not used here, and saved back as it was read.
      isGateway((entry as AccountSlot).gateway)
  return { slots: accounts.filter(usable), others: accounts.filter(entry => !usable(entry)) }
}) ?? { slots: [], others: [] }

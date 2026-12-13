import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import { promisify } from 'node:util'

import { whichOnPath } from './installs/which.js'

import type { AcpAgentConfig, AcpLaunchDecision } from '@harnessdesk/adapter-acp'
import type { AcpRegistryAgentInfo, AcpRegistryCatalogInfo } from '@harnessdesk/protocol'

/**
 * The public ACP registry, read and acted on.
 *
 * The Agent Client Protocol publishes its own list of agents — one JSON
 * document naming every agent that speaks the protocol and how each one is
 * distributed. This module is HarnessDesk's reading of it: fetch the document
 * (through a disk cache, because the list belongs on screen even offline),
 * say which entries this machine can actually run, and turn a chosen entry
 * into the same runnable config a hand-written `agents.json` row becomes.
 *
 * Three distribution channels exist and each asks something different of the
 * machine: `npx` and `uvx` entries name a package their runner fetches on
 * first start, so they only need that runner on PATH; `binary` entries name
 * an archive per platform, which the host downloads, verifies and unpacks
 * into its own state directory when the agent is added. Registering still
 * writes one entry to `agents.json` — with the registry id and version noted
 * beside the command, so the row says where it came from.
 */

const run = promisify(execFile)

// Mach-O images, including universal binaries, in either byte order.
const MACH_O = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca])

/** Registry download URLs can end in a query or redirect. Inspect the payload itself. */
const distributionFormat = async (path: string, platform: string): Promise<'binary' | 'zip' | 'archive'> => {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(64)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    const magic = header.readUInt32BE()
    if (platform.startsWith('linux-') && magic === 0x7f454c46) return 'binary'
    if (platform.startsWith('darwin-') && MACH_O.has(magic)) return 'binary'
    if (platform.startsWith('windows-') && bytesRead === header.length && header.readUInt16BE() === 0x4d5a) {
      const signature = Buffer.alloc(4)
      await file.read(signature, 0, signature.length, header.readUInt32LE(60))
      if (signature.readUInt32BE() === 0x50450000) return 'binary'
    }
    return [0x504b0304, 0x504b0506, 0x504b0708].includes(magic) ? 'zip' : 'archive'
  } finally {
    await file.close()
  }
}

/** Where the document lives. See `custom_registry` in the ACP repository. */
export const ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'

/** How long a fetched document is trusted before being re-asked for. */
const FRESH_MS = 6 * 60 * 60 * 1000

/**
 * One directory level, and nothing else: what a registry-written id or
 * version may name on disk. No separators, so it cannot walk anywhere, and
 * the leading letter rules out `.`, `..` and hidden names.
 */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,128}$/

// These Minion releases import different generations of the pre-1.0 Python
// SDK. Their open upper bounds select 1.x, which removed text_block.
const MINION_ACP_SDK = new Map([['0.1.44', '0.8.1'], ['0.1.45', '0.12.1']])

/** Whether a file path is strictly a descendant of `parentDir`, resolving symlinks. */
const isConfined = (candidate: string, parentDir: string): boolean => {
  try {
    const realParent = realpathSync(parentDir)
    const realCandidate = realpathSync(candidate)
    const rel = relative(realParent, realCandidate)
    return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
  } catch {
    return false
  }
}

/* --- the document, structurally ------------------------------------------ */

interface RegistryPackageRun {
  readonly package: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

interface RegistryBinaryRun {
  readonly archive: string
  readonly cmd: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  readonly sha256?: string
}

export interface RegistryAgent {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly description?: string
  readonly repository?: string
  readonly website?: string
  readonly license?: string
  readonly distribution: {
    readonly npx?: RegistryPackageRun
    readonly uvx?: RegistryPackageRun
    readonly binary?: Readonly<Record<string, RegistryBinaryRun>>
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

/** Version-specific launch fixes also apply to stock registry rows saved by older builds. */
export function compatibleRegistryArgs(
  entry: Readonly<Record<string, unknown>>,
  installDir: string,
  registryUrl: string,
): readonly string[] | undefined {
  const { registry, command, args } = entry
  if (
    registryUrl !== ACP_REGISTRY_URL || !isRecord(registry) || registry['custom'] || registry['deferred'] ||
    registry['id'] !== entry['id'] || typeof registry['version'] !== 'string' || !isStringArray(args)
  ) return undefined
  const version = registry['version']
  // The stock 0.1.7 CLI selects an Anthropic model but omits the provider package.
  if (entry['id'] === 'deepagents' && version === '0.1.7' && command === 'npx' &&
    args.length === 2 && args[0] === '-y' && args[1] === 'deepagents-acp@0.1.7') {
    return ['-y', '--package', args[1], '--package', '@langchain/anthropic@1.6.6', 'deepagents-acp']
  }
  if (
    entry['id'] === 'minion-code' && command === 'uvx' && args.length === 2 &&
    args[0] === `minion-code@${version}` && args[1] === 'acp'
  ) {
    const sdk = MINION_ACP_SDK.get(version)
    if (sdk) return ['--with', `agent-client-protocol==${sdk}`, ...args]
  }
  // Harn's launcher can admit standard ACP clients with only non-secret runtime essentials.
  if (entry['id'] === 'harn' && version === '0.10.204' && args.length === 2 && args[0] === 'serve' && args[1] === 'acp') {
    const binary = resolve(installDir, 'harn', version, 'harn')
    if (command === binary || command === `${binary}.exe`) return [...args, '--session-environment', 'isolated']
  }
  return undefined
}

/** The executable the registry installed, or the package runner it saved for this version. */
export function managedRegistryLaunch(
  entry: Readonly<Record<string, unknown>>,
  installDir: string,
  registryUrl: string,
): Extract<AcpLaunchDecision, { command: string }> | null {
  const { registry, command, cwd, env } = entry
  if (
    typeof command !== 'string' || !isRecord(registry) || registry['deferred'] ||
    typeof registry['id'] !== 'string' || !SAFE_SEGMENT.test(registry['id']) ||
    typeof registry['version'] !== 'string' || !SAFE_SEGMENT.test(registry['version'])
  ) return null
  const version = registry['version']
  const managedDir = resolve(installDir, registry['id'], version)
  const installedBinary = command === resolve(command) && command.startsWith(managedDir + sep)
  if (command !== 'npx' && command !== 'uvx' && !installedBinary) return null
  const args = compatibleRegistryArgs(entry, installDir, registryUrl) ?? entry['args'] ?? []
  if (!isStringArray(args)) return null
  return { command, args, version, ...(typeof cwd === 'string' ? { cwd } : {}), ...(isEnv(env) ? { env } : {}) }
}

const packageRunOf = (value: unknown): RegistryPackageRun | undefined => {
  if (!isRecord(value) || typeof value['package'] !== 'string') return undefined
  return {
    package: value['package'],
    ...(isStringArray(value['args']) ? { args: value['args'] } : {}),
    ...(isEnv(value['env']) ? { env: value['env'] } : {}),
  }
}

const binaryRunOf = (value: unknown): RegistryBinaryRun | undefined => {
  if (!isRecord(value) || typeof value['archive'] !== 'string' || typeof value['cmd'] !== 'string')
    return undefined
  return {
    archive: value['archive'],
    cmd: value['cmd'],
    ...(isStringArray(value['args']) ? { args: value['args'] } : {}),
    ...(isEnv(value['env']) ? { env: value['env'] } : {}),
    ...(typeof value['sha256'] === 'string' ? { sha256: value['sha256'] } : {}),
  }
}

export const isEnv = (value: unknown): value is Readonly<Record<string, string>> =>
  isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string')

/**
 * One agent as the document declares it, or null when the entry is not one.
 * Forgiving on purpose: the document is someone else's file and a malformed
 * entry should cost that entry, never the list.
 */
const agentOf = (value: unknown): RegistryAgent | null => {
  if (!isRecord(value)) return null
  const { id, name, version } = value
  if (typeof id !== 'string' || typeof name !== 'string' || typeof version !== 'string') return null
  const distribution = isRecord(value['distribution']) ? value['distribution'] : {}
  const binary = isRecord(distribution['binary'])
    ? Object.fromEntries(
        Object.entries(distribution['binary']).flatMap(([platform, entry]) => {
          const parsed = binaryRunOf(entry)
          return parsed ? [[platform, parsed] as const] : []
        }),
      )
    : undefined
  const npx = packageRunOf(distribution['npx'])
  const uvx = packageRunOf(distribution['uvx'])
  return {
    id,
    name,
    version,
    ...(typeof value['description'] === 'string' ? { description: value['description'] } : {}),
    ...(typeof value['repository'] === 'string' ? { repository: value['repository'] } : {}),
    ...(typeof value['website'] === 'string' ? { website: value['website'] } : {}),
    ...(typeof value['license'] === 'string' ? { license: value['license'] } : {}),
    distribution: {
      ...(npx ? { npx } : {}),
      ...(uvx ? { uvx } : {}),
      ...(binary && Object.keys(binary).length > 0 ? { binary } : {}),
    },
  }
}

export const parseRegistryDocument = (value: unknown): readonly RegistryAgent[] => {
  if (!isRecord(value) || !Array.isArray(value['agents'])) return []
  return value['agents'].flatMap((entry) => {
    const agent = agentOf(entry)
    return agent ? [agent] : []
  })
}

/** The registry's name for this machine, e.g. `darwin-aarch64`. */
export const registryPlatform = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string => {
  const os = platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'windows' : 'linux'
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : arch
  return `${os}-${cpu}`
}

/* --- what this machine can do with an entry ------------------------------- */

type Channel =
  | { readonly kind: 'npx'; readonly run: RegistryPackageRun }
  | { readonly kind: 'uvx'; readonly run: RegistryPackageRun }
  | { readonly kind: 'binary'; readonly run: RegistryBinaryRun }

/**
 * The channel this machine would use, or the reason there is none.
 *
 * Package runners are preferred over binaries — they pin the version without
 * the host managing an archive — and between them, whichever the entry
 * declares and the machine has. A binary needs a build for this platform and
 * nothing else; the download happens when the agent is added.
 */
const channelFor = (
  agent: RegistryAgent,
  machine: { readonly platform: string; readonly npx: boolean; readonly uvx: boolean },
): { channel: Channel } | { reason: string } => {
  const { npx, uvx, binary } = agent.distribution
  if (npx && machine.npx) return { channel: { kind: 'npx', run: npx } }
  if (uvx && machine.uvx) return { channel: { kind: 'uvx', run: uvx } }
  const build = binary?.[machine.platform]
  if (build) return { channel: { kind: 'binary', run: build } }
  if (npx) return { reason: 'Needs npx (Node.js), which is not on PATH.' }
  if (uvx) return { reason: 'Needs uvx (uv), which is not on PATH.' }
  if (binary) return { reason: `No build for this machine (${machine.platform}).` }
  return { reason: 'The registry entry does not say how to run it.' }
}

/** The channel an entry leads with, for the row's "how it runs" word. */
const declaredRun = (agent: RegistryAgent): AcpRegistryAgentInfo['run'] =>
  agent.distribution.npx ? 'npx' : agent.distribution.uvx ? 'uvx' : 'binary'

/* --- the client ----------------------------------------------------------- */

type Log = (message: string, details?: Record<string, unknown>) => void

export interface AcpRegistryOptions {
  /** Where the cache and downloaded binaries live — the host's state directory. */
  readonly stateDir: string
  readonly url?: string
  /** Fetches one JSON document. Injectable for tests; defaults to global fetch. */
  readonly fetchJson?: (url: string) => Promise<unknown>
  /** Downloads one file to a path. Injectable for tests; defaults to global fetch. */
  readonly download?: (url: string, to: string) => Promise<void>
  /**
   * Where a command on PATH is. Awaited by its callers, so the shared
   * implementation can be — and is — synchronous: it walks PATH with a few
   * `stat` calls rather than spawning anything. Tests still inject promises.
   */
  readonly which?: (command: string) => string | null | Promise<string | null>
  readonly platform?: string
  readonly freshMs?: number
  readonly warn?: Log
}

const fetchJsonWith = async (url: string): Promise<unknown> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

const downloadWith = async (url: string, to: string): Promise<void> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) })
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`)
  mkdirSync(dirname(to), { recursive: true })
  const tmp = `${to}.${process.pid}.tmp`
  // Streamed, not buffered: an agent build can be hundreds of megabytes.
  await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(tmp))
  renameSync(tmp, to)
}

/**
 * Every path `agents.json` rows hold that a download could live under: each
 * string anywhere in a row (command, working folder, arguments, a pinned
 * copy), and the folder a row's registry provenance names, which is where
 * its managed fallback launches from.
 */
export const storedAgentPaths = (rows: readonly Readonly<Record<string, unknown>>[], installDir: string): string[] => {
  const out: string[] = []
  const walk = (value: unknown, depth: number): void => {
    if (typeof value === 'string') { if (isAbsolute(value)) out.push(value); return }
    if (depth > 6 || !value || typeof value !== 'object') return
    for (const child of Array.isArray(value) ? value : Object.values(value)) walk(child, depth + 1)
  }
  for (const row of rows) {
    walk(row, 0)
    const registry = row['registry'] as { id?: unknown; version?: unknown } | undefined
    if (typeof registry?.id === 'string' && typeof registry.version === 'string'
      && SAFE_SEGMENT.test(registry.id) && SAFE_SEGMENT.test(registry.version)) {
      out.push(join(installDir, registry.id, registry.version))
    }
  }
  return out
}

interface CacheFile {
  readonly fetchedAt: number
  readonly url: string
  readonly document: unknown
}

export class AcpRegistry {
  readonly #url: string
  readonly #cachePath: string
  readonly #installDir: string
  readonly #fetchJson: (url: string) => Promise<unknown>
  readonly #download: (url: string, to: string) => Promise<void>
  readonly #which: (command: string) => string | null | Promise<string | null>
  readonly #platform: string
  readonly #freshMs: number
  readonly #warn: Log

  constructor(options: AcpRegistryOptions) {
    this.#url = options.url ?? ACP_REGISTRY_URL
    this.#cachePath = join(options.stateDir, 'acp-registry.json')
    this.#installDir = join(options.stateDir, 'acp-agents')
    this.#fetchJson = options.fetchJson ?? fetchJsonWith
    this.#download = options.download ?? downloadWith
    this.#which = options.which ?? whichOnPath
    this.#platform = options.platform ?? registryPlatform()
    this.#freshMs = options.freshMs ?? FRESH_MS
    this.#warn = options.warn ?? (() => {})
  }

  #readCache(): CacheFile | null {
    try {
      const parsed = JSON.parse(readFileSync(this.#cachePath, 'utf8')) as Partial<CacheFile>
      if (typeof parsed.fetchedAt !== 'number' || parsed.url !== this.#url) return null
      return { fetchedAt: parsed.fetchedAt, url: this.#url, document: parsed.document }
    } catch {
      return null
    }
  }

  #writeCache(entry: CacheFile): void {
    let tmp: string | undefined
    try {
      mkdirSync(dirname(this.#cachePath), { recursive: true })
      tmp = `${this.#cachePath}.${process.pid}.${randomUUID()}.tmp`
      writeFileSync(tmp, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', flag: 'wx' })
      renameSync(tmp, this.#cachePath)
    } catch (error) {
      this.#warn('the ACP registry cache could not be written', { error: String(error) })
    } finally {
      if (tmp) {
        try {
          rmSync(tmp, { force: true })
        } catch {
          // Already renamed or never created.
        }
      }
    }
  }

  /**
   * The document: the cache while it is fresh, the network when it is not,
   * and the stale cache again when the network says no — a list from last
   * week beats no list, and the row's job is to exist.
   */
  async #document(): Promise<{ agents: readonly RegistryAgent[]; fetchedAt: number | null; error?: string }> {
    const cached = this.#readCache()
    if (cached && Date.now() - cached.fetchedAt < this.#freshMs) {
      return { agents: parseRegistryDocument(cached.document), fetchedAt: cached.fetchedAt }
    }
    try {
      const document = await this.#fetchJson(this.#url)
      const fetchedAt = Date.now()
      this.#writeCache({ fetchedAt, url: this.#url, document })
      return { agents: parseRegistryDocument(document), fetchedAt }
    } catch (error) {
      this.#warn('the ACP registry could not be fetched', { url: this.#url, error: String(error) })
      if (cached) {
        return { agents: parseRegistryDocument(cached.document), fetchedAt: cached.fetchedAt }
      }
      return { agents: [], fetchedAt: null, error: String(error) }
    }
  }

  /** The registry as the interface shows it, judged against this machine. */
  async catalog(isRegistered: (id: string) => boolean): Promise<AcpRegistryCatalogInfo> {
    const { agents, fetchedAt, error } = await this.#document()
    if (agents.length === 0) {
      return {
        agents: [],
        fetchedAt,
        unavailable: error
          ? 'The ACP registry could not be reached. The list appears when it can be.'
          : 'The ACP registry answered with no agents.',
      }
    }
    const machine = {
      platform: this.#platform,
      npx: (await this.#which('npx')) !== null,
      uvx: (await this.#which('uvx')) !== null,
    }
    return {
      fetchedAt,
      agents: agents.map((agent): AcpRegistryAgentInfo => {
        const picked = channelFor(agent, machine)
        const run = 'channel' in picked ? picked.channel.kind : declaredRun(agent)
        const build =
          'channel' in picked && picked.channel.kind === 'binary'
            ? picked.channel.run
            : agent.distribution.binary?.[machine.platform]
        return {
          id: agent.id,
          name: agent.name,
          version: agent.version,
          ...(agent.description ? { description: agent.description } : {}),
          ...(agent.website ?? agent.repository
            ? { website: (agent.website ?? agent.repository)! }
            : {}),
          ...(agent.license ? { license: agent.license } : {}),
          run,
          ...(run === 'binary' ? { integrity: build?.sha256 ? 'sha256' : 'none' } : {}),
          available: 'channel' in picked,
          ...('reason' in picked ? { reason: picked.reason } : {}),
          registered: isRegistered(agent.id),
        }
      }),
    }
  }

  /**
   * The entries the document listed when it was last fetched: the cache on
   * disk, fresh or stale, and never the network — empty when nothing is
   * cached.
   *
   * For a caller that must answer now. A seating asks whether an id it cannot
   * seat is one the desk could still add, and what to call it if so, and
   * every read it makes before it chooses is held to its deadline, which a
   * fetch would not be. Last week's list says whether an agent exists, and
   * what it is called, as well as today's does.
   */
  cachedAgents(): readonly RegistryAgent[] {
    const cached = this.#readCache()
    return cached ? parseRegistryDocument(cached.document) : []
  }

  /** One entry as the document declares it, or null. No download, no side effect. */
  async describe(id: string): Promise<RegistryAgent | null> {
    const { agents } = await this.#document()
    return agents.find((candidate) => candidate.id === id) ?? null
  }

  /** The version the document currently names for an entry, or null. */
  async currentVersion(id: string): Promise<string | null> {
    return (await this.describe(id))?.version ?? null
  }

  /**
   * Deletes one unpacked version of one agent — what an update leaves
   * behind once the new build has answered a handshake. Confined the same
   * way the install is; a version that is not a plain directory name, or a
   * folder that is not there, is a no-op.
   */
  uninstallVersion(id: string, version: string): void {
    if (!SAFE_SEGMENT.test(id) || !SAFE_SEGMENT.test(version)) return
    const dir = join(this.#installDir, id, version)
    if (!dir.startsWith(this.#installDir + sep)) return
    rmSync(dir, { recursive: true, force: true })
  }

  /**
   * Deletes the unpacked versions nothing names any more: for each agent
   * folder that still holds a version some stored path lies inside (a row's
   * command or working folder, a pinned copy), every other version of that
   * agent goes. An agent folder no path names is left alone, so an
   * unreadable `agents.json` never empties the install folder; leftover
   * staging folders are left to the install that owns them. Run before any
   * agent starts, so no version still in use is removed. Returns the folders
   * removed.
   */
  pruneSuperseded(referenced: readonly string[]): string[] {
    const real = (path: string): string => {
      try { return realpathSync(path) } catch { return resolve(path) }
    }
    const named = referenced.filter((path) => isAbsolute(path)).flatMap((path) => [resolve(path), real(path)])
    const holds = (dir: string): boolean => {
      const roots = [dir, real(dir)]
      return named.some((path) => roots.some((root) => path === root || path.startsWith(root + sep)))
    }
    const list = (dir: string): string[] => {
      try {
        return readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && SAFE_SEGMENT.test(entry.name))
          .map((entry) => entry.name)
      } catch {
        return []
      }
    }
    const removed: string[] = []
    for (const id of list(this.#installDir)) {
      const versions = list(join(this.#installDir, id)).map((version) => join(this.#installDir, id, version))
      const kept = versions.filter(holds)
      if (kept.length === 0) continue
      for (const dir of versions) {
        if (kept.includes(dir)) continue
        try {
          rmSync(dir, { recursive: true, force: true })
          removed.push(dir)
        } catch (error) {
          this.#warn('a superseded agent download could not be removed', { dir, error: String(error) })
        }
      }
    }
    return removed
  }

  /**
   * One entry, made runnable: the `agents.json` row to store and the config
   * it stands for. A package-runner entry resolves to its runner; a binary
   * entry is downloaded, verified against its digest when the registry gives
   * one, and unpacked under the state directory — so the stored command is an
   * absolute path that outlives the registry document that named it.
   */
  async resolve(id: string): Promise<{
    entry: Record<string, unknown> & { readonly id: string }
    config: AcpAgentConfig
  }> {
    const { agents } = await this.#document()
    const agent = agents.find((candidate) => candidate.id === id)
    if (!agent) {
      throw new Error(`The ACP registry has no agent with the id ${JSON.stringify(id)}.`)
    }
    const machine = {
      platform: this.#platform,
      npx: (await this.#which('npx')) !== null,
      uvx: (await this.#which('uvx')) !== null,
    }
    const picked = channelFor(agent, machine)
    if ('reason' in picked) {
      throw new Error(`${agent.name} cannot run on this machine. ${picked.reason}`)
    }
    const started = await this.#launchOf(agent, picked.channel)
    const entry = {
      id: agent.id,
      name: agent.name,
      ...(agent.description ? { tagline: agent.description } : {}),
      command: started.command,
      ...(started.args.length > 0 ? { args: started.args } : {}),
      ...(started.env ? { env: started.env } : {}),
      ...(started.cwd ? { cwd: started.cwd } : {}),
      // Where the row came from, for anyone reading the file — and for a
      // future update story, which needs to know the version it replaced.
      registry: { id: agent.id, version: agent.version, ...(this.#url !== ACP_REGISTRY_URL ? { custom: true } : {}) },
    }
    const args = compatibleRegistryArgs(entry, this.#installDir, this.#url)
    const launch = args ? { ...entry, args } : entry
    return { entry: launch, config: launch as AcpAgentConfig }
  }

  async #launchOf(
    agent: RegistryAgent,
    channel: Channel,
  ): Promise<{
    command: string
    args: readonly string[]
    env?: Readonly<Record<string, string>>
    cwd?: string
  }> {
    if (channel.kind === 'npx') {
      return {
        command: 'npx',
        // `-y` because the runner otherwise stops to ask on first fetch, and
        // there is no terminal here to answer it.
        args: ['-y', channel.run.package, ...(channel.run.args ?? [])],
        ...(channel.run.env ? { env: channel.run.env } : {}),
      }
    }
    if (channel.kind === 'uvx') {
      return {
        command: 'uvx',
        args: [channel.run.package, ...(channel.run.args ?? [])],
        ...(channel.run.env ? { env: channel.run.env } : {}),
      }
    }
    const command = await this.#installBinary(agent, channel.run)
    return {
      command,
      args: channel.run.args ?? [],
      ...(channel.run.env ? { env: channel.run.env } : {}),
      cwd: dirname(command),
    }
  }

  /**
   * The binary, on disk: `<state>/acp-agents/<id>/<version>/` holds one
   * unpacked archive, and the resolved `cmd` inside it is the command. A
   * version already unpacked is reused — adding the same agent twice must
   * not download twice.
   *
   * Everything path-shaped here — the id, the version, the command — is a
   * string the registry wrote, so nothing touches the disk until each is
   * confined: id and version must be plain directory names, and the command
   * must resolve inside its own install folder. The download is unpacked in
   * a staging folder beside the destination and accepted with one rename, so
   * a failed or refused install never leaves a half-trusted tree where the
   * next run would find and reuse it. (`tar` and `unzip` both refuse
   * absolute and `..` member names by default, which the staging folder
   * backstops rather than trusts.)
   */
  async #installBinary(agent: RegistryAgent, build: RegistryBinaryRun): Promise<string> {
    for (const [field, value] of [
      ['id', agent.id],
      ['version', agent.version],
    ] as const) {
      if (!SAFE_SEGMENT.test(value)) {
        throw new Error(
          `The registry entry's ${field} ${JSON.stringify(value)} is not a plain directory name — refused.`,
        )
      }
    }
    const dir = join(this.#installDir, agent.id, agent.version)
    // The registry writes Windows commands with backslashes; the path is
    // relative either way — and must stay inside the install folder.
    const cmd = resolve(dir, build.cmd.replaceAll('\\', '/'))
    if (!cmd.startsWith(dir + sep)) {
      throw new Error(
        `The registry entry's command ${JSON.stringify(build.cmd)} points outside its own folder — refused.`,
      )
    }
    if (existsSync(cmd) && isConfined(cmd, dir)) return cmd
    mkdirSync(dirname(dir), { recursive: true })
    const staging = mkdtempSync(join(dirname(dir), `.staging-${agent.version}-`))
    try {
      const archive = join(staging, `.download-${randomUUID()}`)
      await this.#download(build.archive, archive)
      if (build.sha256) {
        const hash = createHash('sha256')
        await pipeline(createReadStream(archive), hash)
        const digest = hash.digest('hex')
        if (digest !== build.sha256.toLowerCase()) {
          throw new Error(
            `The ${agent.name} download does not match the registry's digest — refused. Expected ${build.sha256}, got ${digest}.`,
          )
        }
      }
      const staged = join(staging, relative(dir, cmd))
      await this.#extract(archive, staging, staged)
      if (!existsSync(staged)) {
        throw new Error(`The ${agent.name} archive unpacked, but ${build.cmd} was not inside it.`)
      }
      if (!isConfined(staged, staging)) {
        throw new Error(
          `The registry entry's command ${JSON.stringify(build.cmd)} points outside its own folder — refused.`,
        )
      }
      // The archive has served its purpose; some of these are hundreds of
      // megabytes, and leaving one beside its unpacked twin doubles the bill.
      rmSync(archive, { force: true })
      if (process.platform !== 'win32') chmodSync(staged, 0o755)
      if (existsSync(cmd) && isConfined(cmd, dir)) return cmd
      // A folder that exists here is a previous install the reuse check
      // above did not accept — a broken unpack; the fresh one replaces it.
      rmSync(dir, { recursive: true, force: true })
      renameSync(staging, dir)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
    return cmd
  }

  /**
   * Deletes what `#installBinary` downloaded for one agent — every version,
   * because they were all fetched on this agent's behalf. Called when the
   * agent is unregistered; an id the registry never named a folder for is a
   * no-op, and an id that is not a plain directory name is refused the same
   * way the install refused it.
   */
  uninstall(id: string): void {
    if (!SAFE_SEGMENT.test(id)) return
    const dir = join(this.#installDir, id)
    if (!dir.startsWith(this.#installDir + sep)) return
    rmSync(dir, { recursive: true, force: true })
  }

  /**
   * Unpacking without a dependency: `tar` first, which on macOS and Windows
   * is bsdtar and reads zips too; `unzip` as the fallback for a zip on the
   * one platform whose tar does not.
   */
  async #extract(archive: string, dir: string, command: string): Promise<void> {
    const format = await distributionFormat(archive, this.#platform)
    if (format === 'binary') {
      mkdirSync(dirname(command), { recursive: true })
      renameSync(archive, command)
      return
    }
    try {
      await run('tar', ['-xf', archive, '-C', dir], { timeout: 5 * 60_000 })
    } catch (error) {
      if (format !== 'zip') throw error
      await run('unzip', ['-o', archive, '-d', dir], { timeout: 5 * 60_000 })
    }
  }
}

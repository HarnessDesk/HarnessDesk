import { pluginInstanceId, type PluginPermissions } from '@harnessdesk/protocol'

import { ANDROID_METHODS, AndroidDevices, type AndroidMethod } from './android.js'
import { BINARY_BYTES_LIMIT, BINARY_PROPOSAL, binaryFetch } from './binary.js'
import {
  FILE_BYTES_LIMIT,
  fsExists,
  fsList,
  fsMkdir,
  fsRead,
  fsReadBytes,
  fsWrite,
  httpFetch,
  programRun,
  shellRun,
  type BinaryCall,
  type CapabilityRequest,
  type FileRange,
  type HttpRequestInit,
  type ProgramEnvironment,
  type ShellHost,
  type ShellOptions,
} from './capabilities.js'
import { FILES_PROPOSAL } from './files.js'
import { STORE_PROPOSAL, storeCall } from './plugin-store.js'
import type { ProgramOutput } from './program-output.js'
import { PROGRAMS_PROPOSAL } from './programs.js'
import { notNamedSentence, proposal } from './proposals.js'
import { HostRuntime, type RegisteredPlugin, type WorkspaceState } from './runtime.js'
import { inJobFolder, inJobSignal, inShellWorkspace } from './shell-workspace.js'
import { describeSecret, readHttpAuth, readSecret, SECRETS_PROPOSAL } from './secrets.js'
import { ContributionStore } from './store.js'

/**
 * The invocation a capability call belongs to, as the parent minted it: the
 * checkout the host admitted for it. A call with none is background work and
 * runs in the open workspace, as background work in the host always has.
 */
export interface CapabilityLease {
  readonly root?: string
  /** Why the call has no folder. It is set in place of `root`, and never read as the open one. */
  readonly noPlace?: string
  readonly enterCheckout: boolean
  /** The call is over, and this is what it left running: it keeps the folder, and nothing that takes a live call. */
  readonly ended?: true
  /** Set for a command and a job it started: the folder that was open when the command started (null for none), which every call keeps. */
  readonly folder?: string | null
  /** The own folder of the job the call belongs to, when it belongs to one (`files.ts`). */
  readonly jobFolder?: string
  /** Whether that job is still running; a call can outlast it. */
  readonly jobRunning?: () => boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const malformed = (): Error => new Error('That is not a capability request a plugin can make.')

const optionalString = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw malformed()
  return value
}

const optionalNumber = (value: unknown): number | undefined => {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw malformed()
  return value
}

const httpInit = (value: unknown): HttpRequestInit => {
  if (value === undefined) return {}
  if (!isRecord(value)) throw malformed()
  const headers = value['headers']
  if (headers !== undefined && (!isRecord(headers) || Object.values(headers).some((one) => typeof one !== 'string'))) throw malformed()
  const method = optionalString(value['method'])
  const body = optionalString(value['body'])
  const timeoutMs = optionalNumber(value['timeoutMs'])
  const auth = value['auth'] === undefined ? undefined : readHttpAuth(value['auth'])
  if (auth === null) throw malformed()
  return {
    ...(method === undefined ? {} : { method }),
    ...(headers === undefined ? {} : { headers: headers as Record<string, string> }),
    ...(body === undefined ? {} : { body }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(auth === undefined ? {} : { auth }),
  }
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

/** The longest base64 may be for this many bytes: it is read by its length before it is decoded. */
const base64Chars = (bytes: number): number => Math.ceil(bytes / 3) * 4

const binaryInit = (value: unknown): BinaryCall => {
  const init = httpInit(value)
  const { encoding, maxBytes } = isRecord(value) ? value : {} as Record<string, unknown>
  if (encoding !== undefined && (encoding !== 'base64' || init.body === undefined || !BASE64.test(init.body))) throw malformed()
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || (maxBytes as number) < 0)) throw malformed()
  return { ...init, ...(encoding === 'base64' ? { encoding } : {}), ...(maxBytes === undefined ? {} : { maxBytes: maxBytes as number }) }
}

const fileRange = (value: unknown): FileRange | undefined => {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw malformed()
  const part = (one: unknown): number | undefined => {
    if (one === undefined) return undefined
    if (!Number.isSafeInteger(one) || (one as number) < 0) throw malformed()
    return one as number
  }
  const offset = part(value['offset'])
  const length = part(value['length'])
  return { ...(offset === undefined ? {} : { offset }), ...(length === undefined ? {} : { length }) }
}

const shellOptions = (value: unknown): ShellOptions => {
  if (value === undefined) return {}
  if (!isRecord(value)) throw malformed()
  const cwd = optionalString(value['cwd'])
  const timeoutMs = optionalNumber(value['timeoutMs'])
  return { ...(cwd === undefined ? {} : { cwd }), ...(timeoutMs === undefined ? {} : { timeoutMs }) }
}

const programOptions = (value: unknown): ShellOptions & ProgramEnvironment => {
  const env = isRecord(value) ? value['env'] : undefined
  if (env !== undefined && (!isRecord(env) || Object.values(env).some((one) => typeof one !== 'string'))) throw malformed()
  return { ...shellOptions(value), ...(env === undefined ? {} : { env: env as Record<string, string> }) }
}

/**
 * One request from a plugin's process, read as nothing more than it claims:
 * every field is checked here, because the process that sent it runs code
 * the host does not trust.
 */
export const readCapabilityRequest = (value: unknown): CapabilityRequest => {
  if (!isRecord(value)) throw malformed()
  switch (value['kind']) {
    case 'fs': {
      const method = value['method']
      const path = optionalString(value['path'])
      if (method === 'write') {
        const { content, encoding, folders } = value
        if (path === undefined || typeof content !== 'string') throw malformed()
        if (encoding !== undefined && (encoding !== 'base64' || !BASE64.test(content))) throw malformed()
        if (folders !== undefined && typeof folders !== 'boolean') throw malformed()
        return { kind: 'fs', method, path, content, ...(encoding === 'base64' ? { encoding } : {}), ...(folders === true ? { folders } : {}) }
      }
      if (method === 'mkdir') {
        if (path === undefined) throw malformed()
        return { kind: 'fs', method, path }
      }
      if (method === 'readBytes') {
        if (path === undefined) throw malformed()
        const range = fileRange(value['range'])
        return { kind: 'fs', method, path, ...(range ? { range } : {}) }
      }
      if (method !== 'read' && method !== 'list' && method !== 'exists') throw malformed()
      if (path === undefined && method !== 'list') throw malformed()
      return { kind: 'fs', method, ...(path === undefined ? {} : { path }) }
    }
    case 'http': {
      if (typeof value['url'] !== 'string') throw malformed()
      return { kind: 'http', url: value['url'], init: httpInit(value['init']) }
    }
    case 'binary': {
      if (typeof value['url'] !== 'string') throw malformed()
      return { kind: 'binary', url: value['url'], init: binaryInit(value['init']) }
    }
    case 'shell':
    case 'programs': {
      const { kind, command, args = [], options, output } = value
      if (typeof command !== 'string') throw malformed()
      if (!Array.isArray(args) || args.some((one) => typeof one !== 'string')) throw malformed()
      if (kind === 'shell') return { kind, command, args: args as string[], options: shellOptions(options) }
      if (output !== undefined && (typeof output !== 'string' || output === '' || output.length > 64)) throw malformed()
      return { kind, command, args: args as string[], options: programOptions(options), ...(output === undefined ? {} : { output }) }
    }
    case 'android': {
      const method = value['method']
      const args = value['args'] ?? []
      if (typeof method !== 'string' || !(ANDROID_METHODS as readonly string[]).includes(method)) throw malformed()
      if (!Array.isArray(args) || args.length > 3) throw malformed()
      // JSON has no `undefined`: an argument left out in the middle arrives as null.
      return { kind: 'android', method, args: args.map((one: unknown) => (one === null ? undefined : one)) }
    }
    case 'secrets': {
      const method = value['method']
      if ((method !== 'describe' && method !== 'read') || typeof value['name'] !== 'string' || value['name'].length > 64) throw malformed()
      return { kind: 'secrets', method, name: value['name'] }
    }
    case 'store': {
      const { method, key, json, prefix } = value
      if (method === 'keys') {
        if (prefix !== undefined && typeof prefix !== 'string') throw malformed()
        return { kind: 'store', method, ...(prefix === undefined ? {} : { prefix }) }
      }
      if (typeof key !== 'string') throw malformed()
      if (method === 'get' || method === 'delete') return { kind: 'store', method, key }
      if (method !== 'set' || typeof json !== 'string') throw malformed()
      return { kind: 'store', method, key, json }
    }
    default:
      throw malformed()
  }
}

/** The proposed APIs a request belongs to: none for the stable services as they always were. */
const proposalsOf = (request: CapabilityRequest): readonly string[] => {
  switch (request.kind) {
    case 'secrets': return [SECRETS_PROPOSAL]
    case 'http': return request.init?.auth !== undefined ? [SECRETS_PROPOSAL] : []
    case 'binary': return request.init?.auth !== undefined ? [BINARY_PROPOSAL, SECRETS_PROPOSAL] : [BINARY_PROPOSAL]
    case 'store': return [STORE_PROPOSAL]
    case 'programs': return [PROGRAMS_PROPOSAL]
    case 'fs':
      return request.method === 'mkdir' || request.method === 'readBytes' || (request.method === 'write' && (request.encoding !== undefined || request.folders === true))
        ? [FILES_PROPOSAL] : []
    default: return []
  }
}

/**
 * The longest one call may take in the host: its own timeout where it has
 * one, three minutes for an Android device (an install waits that long), and
 * thirty seconds otherwise. The invocation's deadline waits this long for a
 * call in progress, and the plugin's process waits a little longer, so
 * neither cuts off what the other still allows.
 */
export const capabilityWorkMs = (call: CapabilityRequest): number => {
  switch (call.kind) {
    case 'http':
    case 'binary': return call.init?.timeoutMs ?? 30_000
    case 'shell':
    case 'programs': return call.options?.timeoutMs ?? 30_000
    case 'android': return 180_000
    default: return 30_000
  }
}

/**
 * A plugin's own reach, served by the parent for the plugin's process.
 *
 * The process runs under the Node permission model with no disk, network or
 * programs of its own (docs/plugin-isolation.md), so `ctx.fs`, `ctx.http`,
 * `ctx.shell` and `ctx.android` arrive here. Each call is checked against
 * the permissions the person agreed to — the host's record, never what the
 * process says — and runs in the checkout of the invocation it belongs to,
 * exactly as the same call made in the host would.
 */
export class PluginCapabilityHost {
  readonly #runtime = new HostRuntime(new ContributionStore())
  readonly #owner: RegisteredPlugin
  readonly #devices: AndroidDevices
  readonly #proposedApi: ReadonlySet<string>

  /** `proposedApi`: the proposed APIs the host gave this plugin; none when it gave it none. */
  constructor(
    pluginId: string,
    permissions: PluginPermissions,
    private readonly shellHost: () => ShellHost = () => ({}),
    proposedApi: readonly string[] = [],
  ) {
    this.#owner = this.#runtime.register(pluginInstanceId(`${pluginId}#installed`), permissions, undefined, proposedApi).entry
    this.#devices = new AndroidDevices(() => this.#owner.gate.assertAndroid(), () => this.shellHost().signal)
    this.#proposedApi = new Set(proposedApi)
  }

  /**
   * Refuses a request on behalf of a proposed API the host did not give this
   * plugin. A proposal whose service the parent serves checks here first: the
   * child's own refusal is the plugin's process, and the parent believes
   * none of it.
   */
  assertProposal(name: string): void {
    if (!this.#proposedApi.has(name) || !proposal(name)) throw new Error(`Refused: ${notNamedSentence(name)}`)
  }

  setWorkspace(state: WorkspaceState): void {
    this.#runtime.setWorkspace(state)
  }

  /** The folder this plugin's file reads are held to under a lease, as `fs` serves them here. */
  readsUnder(lease: CapabilityLease | undefined): string | undefined {
    return this.#in(lease, () => this.#runtime.workspace.root ?? undefined)
  }

  #in<T>(lease: CapabilityLease | undefined, run: () => T): T {
    if (lease?.noPlace !== undefined) return this.#runtime.withPlace({ noPlace: lease.noPlace }, run)
    return lease?.folder !== undefined
      ? this.#runtime.withFolder(lease.folder, run)
      : this.#runtime.withContextWorkspace(lease?.root, run, lease?.enterCheckout ?? false)
  }

  /** `job` is the signal of the job the call belongs to, when it belongs to one: its Stop ends the call's program. */
  serve(raw: unknown, lease: CapabilityLease | undefined, job?: AbortSignal, output?: ProgramOutput): Promise<unknown> {
    const request = readCapabilityRequest(raw)
    // Part of a proposed API, such as `ctx.secrets` or a signed request.
    // Whether this plugin was given it is the host's record, never the
    // child's word, and it is asked before anything is read or sent.
    for (const proposed of proposalsOf(request)) {
      try {
        this.assertProposal(proposed)
      } catch (error) {
        return Promise.reject(error)
      }
    }
    // A device acts for a conversation, so it is reached only while one of
    // the plugin's calls runs: never from startup, a timer or an ended call.
    if (request.kind === 'android' && (!lease || lease.ended)) {
      return Promise.reject(new Error('Refused: a plugin reaches Android devices only while one of its calls runs, not in the background.'))
    }
    const root = lease?.root
    const folder = lease?.jobFolder === undefined ? undefined : { path: lease.jobFolder, owner: this.#owner, running: lease.jobRunning ?? (() => true) }
    return this.#in(lease, () => inShellWorkspace(root, () => inJobSignal(job, () => inJobFolder(folder, () => this.#run(request, output)))))
  }

  async #run(request: CapabilityRequest, output: ProgramOutput | undefined): Promise<unknown> {
    const runtime = this.#runtime
    const owner = this.#owner
    switch (request.kind) {
      case 'fs':
        switch (request.method) {
          case 'read': return fsRead(runtime, owner, request.path!)
          case 'write': {
            if (request.encoding === 'base64' && request.content.length > base64Chars(FILE_BYTES_LIMIT)) throw new Error('One write is at most 64 MB.')
            const content = request.encoding === 'base64' ? Buffer.from(request.content, 'base64') : request.content
            return fsWrite(runtime, owner, request.path, content, request.folders === true ? { folders: true } : {})
          }
          case 'readBytes': return Buffer.from(await fsReadBytes(runtime, owner, request.path, request.range)).toString('base64')
          case 'mkdir': return fsMkdir(runtime, owner, request.path)
          case 'list': return fsList(runtime, owner, request.path)
          case 'exists': return fsExists(runtime, owner, request.path!)
        }
        break
      case 'http':
        return httpFetch(owner, request.url, request.init, this.shellHost().signal)
      case 'binary': {
        const { encoding, body, ...init } = request.init ?? {}
        if (encoding === 'base64' && (body?.length ?? 0) > base64Chars(BINARY_BYTES_LIMIT)) throw new Error('One request sends at most 64 MB.')
        const answer = await binaryFetch(owner, request.url, {
          ...init, ...(body === undefined ? {} : { body: encoding === 'base64' ? new Uint8Array(Buffer.from(body, 'base64')) : body }),
        }, this.shellHost().signal)
        return { ...answer, bytes: Buffer.from(answer.bytes.buffer, answer.bytes.byteOffset, answer.bytes.byteLength).toString('base64') }
      }
      case 'shell':
        return shellRun(runtime, owner, request.command, request.args, request.options, this.shellHost())
      case 'programs':
        return programRun(runtime, owner, request.command, request.args ?? [], request.options ?? {}, this.shellHost(), output)
      case 'android': {
        const verb = this.#devices[request.method as AndroidMethod] as (...args: unknown[]) => Promise<unknown>
        return verb.apply(this.#devices, [...request.args])
      }
      case 'secrets':
        return request.method === 'read' ? readSecret(owner, request.name) : describeSecret(owner, request.name)
      case 'store':
        return storeCall(runtime, owner, request)
    }
    throw malformed()
  }
}

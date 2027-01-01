import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdir, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, resolve } from 'node:path'

import { Service, type Context } from '@deepseek-ai/cordis'

import { assertFilesProposal, FILES_PROPOSAL } from './files.js'
import { sendHttp } from './http-transport.js'
import { PROGRAMS_PROPOSAL } from './programs.js'
import { notNamedSentence } from './proposals.js'
import { NoPlace, type HostRuntime, type RegisteredPlugin } from './runtime.js'
import { pathWithin, PermissionGate } from './permissions.js'
import { LiveOutput, type ProgramOutput } from './program-output.js'
import { VARIABLE } from './requirements.js'
import { currentJobFolder, currentJobSignal, currentShellWorkspace } from './shell-workspace.js'
import { assertSecretsProposal, redact, signedExchange, type HttpAuth, type SecretsMethod } from './secrets.js'
import { whichOnPath } from './which.js'

/**
 * Capability-scoped access to the outside world.
 *
 * A plugin never receives raw `fs` or `fetch`. It receives these, which consult
 * the permission gate on every call. That is the difference between a plugin
 * system and an arbitrary-code-execution system: the manifest is the boundary,
 * and it is checked at the point of use rather than at install time.
 */

const tracker = (name: string) => ({ associate: name, property: 'ctx' })

/** Resolves relative paths against the workspace, so a plugin cannot escape by default. */
const resolveInWorkspace = (runtime: HostRuntime, path: string): string => {
  if (isAbsolute(path)) return resolve(path)
  const root = runtime.workspace.root
  return root ? resolve(root, path) : resolve(path)
}

/**
 * Where a plugin's own reach is served from, when not from this process.
 *
 * A plugin host process runs one plugin under the Node permission model, with
 * no disk, network or programs of its own: its `ctx.fs`, `ctx.http`,
 * `ctx.shell` and `ctx.android` forward every call here, and the parent runs
 * it against the grants the person agreed to (docs/plugin-isolation.md). In
 * the host itself nothing is installed and the services below do the work.
 */
export type CapabilityRequest =
  | { readonly kind: 'fs'; readonly method: 'read' | 'list' | 'exists'; readonly path?: string }
  | { readonly kind: 'fs'; readonly method: 'write'; readonly path: string; readonly content: string; readonly encoding?: 'base64'; readonly folders?: boolean }
  | { readonly kind: 'fs'; readonly method: 'readBytes'; readonly path: string; readonly range?: FileRange }
  | { readonly kind: 'fs'; readonly method: 'mkdir'; readonly path: string }
  | { readonly kind: 'http'; readonly url: string; readonly init?: HttpRequestInit }
  | { readonly kind: 'binary'; readonly url: string; readonly init?: BinaryCall }
  | { readonly kind: 'shell'; readonly command: string; readonly args?: readonly string[]; readonly options?: ShellOptions }
  | { readonly kind: 'programs'; readonly command: string; readonly args?: readonly string[]; readonly options?: ShellOptions & ProgramEnvironment; readonly output?: string }
  | { readonly kind: 'android'; readonly method: string; readonly args: readonly unknown[] }
  | { readonly kind: 'secrets'; readonly method: SecretsMethod; readonly name: string }
  | ({ readonly kind: 'store' } & StoreRequest)

/** One `ctx.store` call: the key, and a value as its JSON text. The plugin and the project are never in it. */
export type StoreRequest =
  | { readonly method: 'get' | 'delete'; readonly key: string }
  | { readonly method: 'set'; readonly key: string; readonly json: string }
  | { readonly method: 'keys'; readonly prefix?: string }

/** Part of a file: `length` bytes from `offset`, or to its end. */
export interface FileRange {
  readonly offset?: number
  readonly length?: number
}

/** What a write may do besides writing: `folders` makes the ones above the file that are missing. */
export interface FileWriteOptions {
  readonly folders?: boolean
}

/** The most bytes one `ctx.fs.write` or `ctx.files.read` moves. */
export const FILE_BYTES_LIMIT = 64 * 1024 * 1024

export interface CapabilityBroker {
  /** `output` takes what a program writes while the call runs. */
  call(request: CapabilityRequest, output?: ProgramOutput): Promise<unknown>
}

let broker: CapabilityBroker | null = null

export const setCapabilityBroker = (next: CapabilityBroker | null): void => {
  broker = next
}

export const capabilityBroker = (): CapabilityBroker | null => broker

// The operations themselves, which the services run in the host, and the
// parent runs for a plugin's process with that plugin's own grants.

/**
 * True for a path in the folder of the job this call runs in, for a plugin
 * with the `files` proposal, or `programs` for where a program runs: that
 * folder is the job's own, outside the checkout, and takes the `storage` grant
 * instead of the workspace's. The folder is the host's record of the job, and
 * the path is resolved through the filesystem, so neither a name nor a link
 * reaches another one.
 */
const inJobFolder = (owner: RegisteredPlugin, target: string, proposal = FILES_PROPOSAL): boolean => {
  const folder = currentJobFolder()
  return folder !== undefined && folder.owner === owner && folder.running() && owner.proposedApi.has(proposal) && pathWithin(folder.path, target)
}

const assertRead = (owner: RegisteredPlugin, target: string): void =>
  inJobFolder(owner, target) ? owner.gate.assertStorage() : owner.gate.assertWorkspaceRead(target)

const assertWrite = (owner: RegisteredPlugin, target: string): void =>
  inJobFolder(owner, target) ? owner.gate.assertStorage() : owner.gate.assertWorkspaceWrite(target)

/** Makes a folder a write was already allowed in, then asks again: what the path leads to is decided by the disk as it is now. */
const makeFolder = async (owner: RegisteredPlugin, folder: string, target: string): Promise<void> => {
  const job = inJobFolder(owner, target) ? currentJobFolder() : undefined
  await mkdir(folder, { recursive: true })
  // The job ended meanwhile and its folder went with it: this one is not left in its place.
  if (job && !job.running()) await rm(job.path, { recursive: true, force: true })
  assertWrite(owner, target)
}

export const fsRead = async (runtime: HostRuntime, owner: RegisteredPlugin, path: string): Promise<string> => {
  const target = resolveInWorkspace(runtime, path)
  assertRead(owner, target)
  return readFile(target, 'utf8')
}

export const fsWrite = async (
  runtime: HostRuntime, owner: RegisteredPlugin, path: string, content: string | Uint8Array, options: FileWriteOptions = {},
): Promise<void> => {
  // Text into a folder that is there is `ctx.fs` as it always was; the rest is the `files` proposal.
  if (typeof content !== 'string' || options.folders === true) assertFilesProposal(owner)
  if (typeof content !== 'string' && content.byteLength > FILE_BYTES_LIMIT) throw new Error('One write is at most 64 MB.')
  const target = resolveInWorkspace(runtime, path)
  assertWrite(owner, target)
  if (options.folders === true) await makeFolder(owner, dirname(target), target)
  await writeFile(target, content)
}

export const fsMkdir = async (runtime: HostRuntime, owner: RegisteredPlugin, path: string): Promise<void> => {
  assertFilesProposal(owner)
  const target = resolveInWorkspace(runtime, path)
  assertWrite(owner, target)
  await makeFolder(owner, target, target)
}

export const fsReadBytes = async (runtime: HostRuntime, owner: RegisteredPlugin, path: string, range: FileRange = {}): Promise<Uint8Array> => {
  assertFilesProposal(owner)
  const target = resolveInWorkspace(runtime, path)
  assertRead(owner, target)
  const offset = range.offset ?? 0
  if (!Number.isSafeInteger(offset) || offset < 0 || (range.length !== undefined && (!Number.isSafeInteger(range.length) || range.length < 0))) {
    throw new Error('A range is { offset, length } in whole bytes.')
  }
  // Without waiting: a pipe opened to be read holds the open until something writes to it.
  const handle = await open(target, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`${path} is not a file.`)
    const length = Math.min(range.length ?? Infinity, Math.max(0, info.size - offset))
    if (length > FILE_BYTES_LIMIT) throw new Error('One read is at most 64 MB. Read a larger file in parts, with { offset, length }.')
    const bytes = Buffer.alloc(length)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await handle.read(bytes, filled, length - filled, offset + filled)
      if (bytesRead === 0) break
      filled += bytesRead
    }
    return new Uint8Array(bytes.buffer, bytes.byteOffset, filled)
  } finally {
    await handle.close()
  }
}

export const fsList = async (runtime: HostRuntime, owner: RegisteredPlugin, path = '.'): Promise<{ name: string; directory: boolean }[]> => {
  const target = resolveInWorkspace(runtime, path)
  assertRead(owner, target)
  const entries = await readdir(target, { withFileTypes: true })
  return entries.map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
}

export const fsExists = async (runtime: HostRuntime, owner: RegisteredPlugin, path: string): Promise<boolean> => {
  const target = resolveInWorkspace(runtime, path)
  assertRead(owner, target)
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

export class FsService extends Service {
  static [Service.tracker] = tracker('fs')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'fs')
  }

  async read(path: string): Promise<string> {
    if (broker) return await broker.call({ kind: 'fs', method: 'read', path }) as string
    return fsRead(this.runtime, this.runtime.owner(this.ctx), path)
  }

  async write(path: string, content: string | Uint8Array, options: FileWriteOptions = {}): Promise<void> {
    if (!broker) return fsWrite(this.runtime, this.runtime.owner(this.ctx), path, content, options)
    const bytes = typeof content === 'string' ? null : content
    // Refused here first, before the bytes cross; the parent asks again.
    if (bytes || options.folders === true) assertFilesProposal(this.runtime.owner(this.ctx))
    if (bytes && bytes.byteLength > FILE_BYTES_LIMIT) throw new Error('One write is at most 64 MB.')
    await broker.call({
      kind: 'fs', method: 'write', path,
      content: bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') : content as string,
      ...(bytes ? { encoding: 'base64' as const } : {}),
      ...(options.folders === true ? { folders: true } : {}),
    })
  }

  async list(path = '.'): Promise<{ name: string; directory: boolean }[]> {
    if (broker) return await broker.call({ kind: 'fs', method: 'list', path }) as { name: string; directory: boolean }[]
    return fsList(this.runtime, this.runtime.owner(this.ctx), path)
  }

  async exists(path: string): Promise<boolean> {
    if (broker) return await broker.call({ kind: 'fs', method: 'exists', path }) as boolean
    return fsExists(this.runtime, this.runtime.owner(this.ctx), path)
  }
}

export interface HttpRequestInit {
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
  readonly timeoutMs?: number
  /**
   * Sign this request with one of the plugin's declared secrets. The host
   * builds the `Authorization` header and makes the request; the plugin never
   * sees the value or the header. Part of the `secrets` proposed API: refused
   * unless the plugin names `"secrets"` in its manifest's `proposedApi`. See
   * `secrets.ts`.
   */
  readonly auth?: HttpAuth
}

export interface HttpResponse {
  status: number
  headers: Record<string, string>
  body: string
}

/** How many redirects one plugin request may follow before it is refused. */
export const MAX_PLUGIN_REDIRECTS = 5

const REDIRECTS = new Set([301, 302, 303, 307, 308])

/** A request on its way out: `ctx.http.fetch`'s, or one whose body is bytes (`binary.ts`). */
export interface OutgoingRequest extends Omit<HttpRequestInit, 'body'> {
  readonly body?: string | Uint8Array
}

/** A `ctx.binary.fetch` as it crosses the pipe: bytes in the body are base64. */
export interface BinaryCall extends HttpRequestInit {
  readonly encoding?: 'base64'
  readonly maxBytes?: number
}

/**
 * Runs a request, and the reading of its answer, until the first of three
 * ends: its own time limit, the plugin process that made it going, and the
 * Stop of the job it was made in.
 *
 * Timeouts are mandatory rather than optional: a plugin awaiting a hung
 * request inside a tool call would stall the agent's turn.
 */
export const withDeadline = async <T>(timeoutMs: number | undefined, stopped: AbortSignal | undefined, body: (signal: AbortSignal) => Promise<T>): Promise<T> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? 30_000)
  // A job already stopped may still send one, to cancel what it began elsewhere:
  // only what was under way ends with it, and the job's own time to wind down is short.
  const job = currentJobSignal()
  const signals = [controller.signal, stopped, job?.aborted ? undefined : job].filter((one) => one !== undefined)
  try {
    return await body(AbortSignal.any(signals))
  } finally {
    clearTimeout(timer)
  }
}

/** An answer's headers, with a secret it echoed taken out. */
export const seenHeaders = (response: Response, hidden: readonly string[]): Record<string, string> => {
  const seen: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    seen[key] = redact(value, hidden)
  })
  return seen
}

/**
 * Sends a request the plugin's manifest allows, and reads its answer with `read`.
 *
 * Redirects are followed here, one hop at a time, rather than by `fetch`:
 * each hop's address is held to the plugin's network grant before it is
 * requested, so a request never ends up at a host the plugin was not granted.
 * A hop to another origin drops the plugin's `Authorization` and `Cookie`
 * headers, as a browser does. A request signed with a secret is sent by
 * `secrets.ts`, which follows none.
 */
export const exchange = async <T>(
  owner: RegisteredPlugin, url: string, init: OutgoingRequest, stopped: AbortSignal | undefined,
  read: (response: Response, hidden: readonly string[]) => Promise<T>,
): Promise<T> => {
  if (init.auth !== undefined) return signedExchange(owner, url, init, stopped, read)
  owner.gate.assertNetwork(url)
  return withDeadline(init.timeoutMs, stopped, async (signal) => {
    let target = url
    let method = init.method ?? 'GET'
    let body = init.body
    let headers: Record<string, string> | undefined = init.headers ? { ...init.headers } : undefined
    for (let hops = 0; ; hops += 1) {
      const response = await sendHttp(target, {
        method,
        ...(headers ? { headers } : {}),
        ...(body === undefined ? {} : { body: body as NonNullable<RequestInit['body']> }),
        redirect: 'manual',
        signal,
      })
      const location = response.headers.get('location')
      if (!REDIRECTS.has(response.status) || location === null) return await read(response, [])
      await response.body?.cancel()
      if (hops >= MAX_PLUGIN_REDIRECTS) {
        throw new Error(`${new URL(url).host} redirected more than ${MAX_PLUGIN_REDIRECTS} times; the request was stopped.`)
      }
      let next: URL
      try {
        next = new URL(location, target)
      } catch {
        throw new Error(`${new URL(target).host} redirected to something that is not an address.`)
      }
      owner.gate.assertNetwork(next.href)
      // As fetch does: a 303 (except to a HEAD), or a 301 or 302 after a POST,
      // becomes a GET without its body, and without the headers that described it.
      const verb = method.toUpperCase()
      if ((response.status === 303 && verb !== 'HEAD') || ((response.status === 301 || response.status === 302) && verb === 'POST')) {
        method = 'GET'
        body = undefined
        if (headers) {
          headers = Object.fromEntries(Object.entries(headers).filter(([key]) => !['content-type', 'content-length'].includes(key.toLowerCase())))
        }
      }
      if (headers && next.origin !== new URL(target).origin) {
        headers = Object.fromEntries(Object.entries(headers).filter(([key]) => !['authorization', 'cookie'].includes(key.toLowerCase())))
      }
      target = next.href
    }
  })
}

/** `ctx.http.fetch`: a request, and its answer as text. */
export const httpFetch = (owner: RegisteredPlugin, url: string, init: HttpRequestInit = {}, stopped?: AbortSignal): Promise<HttpResponse> =>
  exchange(owner, url, init, stopped, async (response, hidden) => ({
    status: response.status, headers: seenHeaders(response, hidden), body: redact(await response.text(), hidden),
  }))

export class HttpService extends Service {
  static [Service.tracker] = tracker('http')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'http')
  }

  async fetch(url: string, init: HttpRequestInit = {}): Promise<HttpResponse> {
    const owner = this.runtime.owner(this.ctx)
    // A signed request is part of the `secrets` proposal: refused here, for a
    // plugin that did not name it, before anything leaves this process. The
    // parent asks again for a call that arrives from a plugin's process.
    if (init.auth !== undefined) assertSecretsProposal(owner)
    if (broker) return await broker.call({ kind: 'http', url, init }) as HttpResponse
    return httpFetch(owner, url, init)
  }

  async json<T = unknown>(url: string, init?: HttpRequestInit): Promise<T> {
    const response = await this.fetch(url, init)
    return JSON.parse(response.body) as T
  }
}

/** How much a command may write, to each of its two streams, before it is cut off. */
const MAX_OUTPUT = 16 * 1024 * 1024
/** How long a program asked to stop has before it is killed outright. */
const STOP_GRACE_MS = 2_000

/**
 * Ends a program and everything it started. A program runs as the leader of
 * its own process group (POSIX) so the group can be signalled as one: a
 * `sh -c "xcodebuild …"` stopped by its direct child alone left the build
 * running, holding the pipe the answer waits on. Asked first, then killed
 * after a grace. On Windows the tree is taken by `taskkill /T`.
 */
const endProgram = (child: ChildProcess): void => {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () => undefined)
    return
  }
  const group = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-pid, signal)
    } catch {
      // The group has gone already.
    }
  }
  group('SIGTERM')
  setTimeout(() => group('SIGKILL'), STOP_GRACE_MS).unref?.()
}

export interface ShellResult {
  readonly stdout: string
  readonly stderr: string
  /**
   * The command's own exit code, or -1 when it has none: stopped at its
   * timeout (whatever it exited with after), cut off past the 16 MB output
   * limit, killed by a signal, or never started. `stderr` then ends with a
   * line saying which, and naming the command (#161, review of #239, round 1).
   */
  readonly exitCode: number
}

export interface ShellOptions {
  readonly cwd?: string
  readonly timeoutMs?: number
}

/**
 * Where a program runs from when the parent runs it for a plugin's process:
 * that process's own environment, never the host's, and a signal that stops
 * it when the process goes. The same signal ends the requests and device
 * commands the parent makes for that process.
 */
export interface ShellHost {
  readonly env?: NodeJS.ProcessEnv
  readonly signal?: AbortSignal
}

/** The variables a plugin sets for a program it runs. */
export interface ProgramEnvironment {
  readonly env?: Readonly<Record<string, string>>
}

const MOST_VARIABLES = 64
const MOST_VARIABLES_BYTES = 32 * 1024

/** The variables as a program is given them, once the grant covers each. */
const ownVariables = (owner: RegisteredPlugin, env: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> => {
  const entries = Object.entries(env)
  for (const [name, value] of entries) {
    if (!VARIABLE.test(name)) throw new Error(`${JSON.stringify(name.slice(0, 80))} is not the name of a variable.`)
    if (typeof value !== 'string' || value.includes('\0')) throw new Error(`The value of ${name} is not text a program can be given.`)
  }
  if (entries.length > MOST_VARIABLES || entries.reduce((sum, [name, value]) => sum + name.length + Buffer.byteLength(value), 0) > MOST_VARIABLES_BYTES) {
    throw new Error(`A program is given at most ${MOST_VARIABLES} variables, and ${MOST_VARIABLES_BYTES / 1024} KB of them.`)
  }
  owner.gate.assertProgramEnvironment(entries.map(([name]) => name))
  return env
}

/**
 * Where a program a grant names is: the first of that name on the host's
 * PATH that is in none of `folders`, which the plugin may write to. An entry
 * that is not a full path is passed over too, since it would be read from
 * the folder the program runs in. With no path, `why` says which it was: a
 * person told only that it is missing would go and install what they have.
 */
const namedProgram = (command: string, env: NodeJS.ProcessEnv, folders: readonly string[]): { readonly at: string } | { readonly why: string } => {
  let inside = false
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  for (const entry of path.split(delimiter)) {
    if (!isAbsolute(entry.replace(/^"(.*)"$/, '$1'))) continue
    // On Windows, only what starts without a shell.
    const found = whichOnPath(command, { env: { PATH: entry, PATHEXT: '.COM;.EXE' } })
    if (found === null) continue
    if (!folders.some((folder) => pathWithin(folder, found))) return { at: found }
    inside = true
  }
  return { why: inside ? ': the only one on this computer’s PATH is inside the open folder, where a plugin may write' : ' (ENOENT)' }
}

/** Runs a program for a plugin that declares `shell`. */
export const shellRun = (
  runtime: HostRuntime,
  owner: RegisteredPlugin,
  command: string,
  args: readonly string[] = [],
  options: ShellOptions = {},
  host: ShellHost = {},
): Promise<ShellResult> => runProgram(runtime, owner, command, args, options, host)

/** The same for `ctx.programs`: with variables of its own, in the running job's folder too, and `output` as it comes. */
export const programRun = async (
  runtime: HostRuntime,
  owner: RegisteredPlugin,
  command: string,
  args: readonly string[],
  options: ShellOptions & ProgramEnvironment,
  host: ShellHost,
  output?: ProgramOutput,
): Promise<ShellResult> => {
  if (!owner.proposedApi.has(PROGRAMS_PROPOSAL)) throw new Error(notNamedSentence(PROGRAMS_PROPOSAL))
  return runProgram(runtime, owner, command, args, options, host, { env: options.env, output })
}

const runProgram = async (
  runtime: HostRuntime,
  owner: RegisteredPlugin,
  command: string,
  args: readonly string[],
  options: ShellOptions,
  host: ShellHost,
  own?: { readonly env: Readonly<Record<string, string>> | undefined; readonly output: ProgramOutput | undefined },
): Promise<ShellResult> => {
  const covers = owner.gate.assertProgram(command, args)
  const variables = ownVariables(owner, own?.env)

  // A lane may live outside the project's checkout. Its host-supplied root
  // is both the default and the boundary; an explicit cwd cannot widen it.
  const { noPlace } = runtime
  const root = noPlace === undefined ? currentShellWorkspace() ?? runtime.workspace.root : null
  const cwd = options.cwd ? resolve(root ?? '.', options.cwd) : root
  if (cwd && own && inJobFolder(owner, cwd, PROGRAMS_PROPOSAL)) owner.gate.assertStorage()
  else if (noPlace !== undefined) throw new NoPlace(noPlace)
  else if (cwd) new PermissionGate(owner.permissions, () => root, () => runtime.inOtherCheckout).assertWorkspaceRead(cwd)

  const timeoutMs = options.timeoutMs ?? 30_000
  /* The command as a sentence about it names it: its name, and its first
     argument when that is a word, a subcommand like `git push`. Never an
     argument that could carry a value, a path or a URL or a number. A
     timed-out `gh pr create` said only "stopped after 60 s" (review of #239,
     round 1). */
  const subcommand = args[0] !== undefined && /^[a-z][a-z-]*$/i.test(args[0]) ? args[0] : null
  const named = subcommand ? `${command} ${subcommand}` : command
  /* Anything that is no exit of the command's own came back as exit 1 with
     nothing said, which to ripgrep and grep means "nothing found", so a
     search that ran out of time or room read as an empty answer (#161). It
     is -1 now, with a line of its own saying why. */
  const without = (stdout: string, stderr: string, why: string): ShellResult => ({
    stdout,
    stderr: [stderr.trimEnd(), why].filter((part) => part !== '').join('\n'),
    exitCode: -1,
  })
  // Gateway credential configuration is never inherited by a plugin shell.
  const env = Object.fromEntries(Object.entries(host.env ?? process.env).filter(([key]) => !/^(?:GH_TOKEN|GITHUB_TOKEN|GIT_ASKPASS|SSH_ASKPASS|GIT_CONFIG.*|GIT_CREDENTIAL.*)$/i.test(key)))
  const program = covers === 'named'
    ? namedProgram(command, env, [root, noPlace === undefined ? runtime.workspace.root : null, cwd].filter((folder) => typeof folder === 'string'))
    : { at: command }
  if ('why' in program) return without('', '', `${named} could not be run${program.why}`)
  // A program a job started ends with the job, its Stop included, as well as with its process.
  const jobSignal = currentJobSignal()
  const signal = host.signal && jobSignal ? AbortSignal.any([host.signal, jobSignal]) : host.signal ?? jobSignal
  const stopped = (): string => jobSignal?.aborted ? `${named} was stopped with its job` : `${named} stopped after ${timeoutMs / 1000} s`
  // Over already: a program started to be ended may have done its work first.
  if (signal?.aborted) return without('', '', stopped())
  const live = own?.output && new LiveOutput(own.output)
  /* Its own process group, so a stop or a timeout ends what it started too.
     `spawn` rather than `execFile`, which takes no process group and whose
     deadline and signal end the direct child alone. */
  const child = spawn(program.at, [...args], {
    env: withVariables(env, variables),
    ...(cwd ? { cwd } : {}),
    ...(process.platform === 'win32' ? {} : { detached: true }),
  })
  let ended = false
  const end = (): void => {
    if (ended) return
    ended = true
    endProgram(child)
  }
  const deadline = setTimeout(end, timeoutMs)
  signal?.addEventListener('abort', end, { once: true })
  const ran = await collect(child, () => { end() }, live).finally(() => {
    clearTimeout(deadline)
    signal?.removeEventListener('abort', end)
  })
  await live?.end()
  const stdout = ran.stdout
  const stderr = ran.stderr
  // Past the output limit the program and what it started were ended, as at the deadline.
  if (ran.overflow) return without(stdout, stderr, `${named}'s output passed ${MAX_OUTPUT / (1024 * 1024)} MB and was cut there`)
  /* Stopped at its deadline, whatever it exited with: a child that traps
     SIGTERM exits with its own code, 0 included, and read as that code a
     command cut off at its timeout was an ordinary answer (review of
     #239, round 1). */
  if (ended) return without(stdout, stderr, stopped())
  if (ran.error) return without(stdout, stderr, `${named} could not be run${typeof ran.error.code === 'string' ? ` (${ran.error.code})` : ''}`)
  // A non-zero exit is information, not an exception: plugins routinely
  // run commands that legitimately fail.
  if (typeof ran.code === 'number') return { stdout, stderr, exitCode: ran.code }
  /* Said in a line of its own, not with Node's message, which repeats the
     command line and its stderr: an OOM-killed search answered with the
     whole ripgrep command line over its stderr twice (review of #239,
     round 1). */
  if (ran.signal) return without(stdout, stderr, `${named} was killed by ${ran.signal}`)
  return without(stdout, stderr, `${named} could not be run`)
}

/** On Windows a variable is the same in either case, so one the plugin sets replaces the host's of that name. */
const withVariables = (env: NodeJS.ProcessEnv, variables: Readonly<Record<string, string>>): NodeJS.ProcessEnv => {
  const set = new Set(Object.keys(variables).map((name) => name.toUpperCase()))
  const kept = process.platform === 'win32' ? Object.fromEntries(Object.entries(env).filter(([key]) => !set.has(key.toUpperCase()))) : env
  return { ...kept, ...variables }
}

/** What a program said and how it ended. */
interface Ran {
  readonly stdout: string
  readonly stderr: string
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  /** It wrote more than `MAX_OUTPUT` to one stream; `overflowed` was called and the rest was not kept. */
  readonly overflow: boolean
  readonly error?: NodeJS.ErrnoException
}

/** Collects a program's output, up to `MAX_OUTPUT` a stream, until its streams close. `live` is given it as it comes. */
const collect = (child: ChildProcess, overflowed: () => void, live?: LiveOutput): Promise<Ran> => new Promise((resolve) => {
  const out: Buffer[] = []
  const err: Buffer[] = []
  const sizes = { out: 0, err: 0 }
  let overflow = false
  let error: NodeJS.ErrnoException | undefined
  const take = (into: Buffer[], which: 'out' | 'err') => (chunk: Buffer): void => {
    if (overflow) return
    const room = MAX_OUTPUT - sizes[which]
    const kept = chunk.length > room ? chunk.subarray(0, room) : chunk
    into.push(kept)
    live?.write(which === 'out' ? 'stdout' : 'stderr', kept)
    sizes[which] += chunk.length
    if (sizes[which] > MAX_OUTPUT) {
      overflow = true
      overflowed()
    }
  }
  child.stdout?.on('data', take(out, 'out'))
  child.stderr?.on('data', take(err, 'err'))
  let settled = false
  const done = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (settled) return
    settled = true
    resolve({
      stdout: Buffer.concat(out).toString('utf8'),
      stderr: Buffer.concat(err).toString('utf8'),
      code,
      signal,
      overflow,
      ...(error ? { error } : {}),
    })
  }
  child.on('error', (failure: NodeJS.ErrnoException) => {
    error = failure
    // A program that never started has no streams to close.
    if (child.pid === undefined) done(null, null)
  })
  child.on('close', done)
})

/**
 * Running a program, for plugins that declare `shell`.
 *
 * `execFile`, never `exec`: arguments are passed as an array and no shell
 * interprets them, so a plugin that builds a command from model output cannot
 * be turned into an injection. The working directory is the open workspace.
 */
export class ShellService extends Service {
  static [Service.tracker] = tracker('shell')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'shell')
  }

  async run(
    command: string,
    args: readonly string[] = [],
    options: ShellOptions = {},
  ): Promise<ShellResult> {
    if (broker) return await broker.call({ kind: 'shell', command, args: [...args], options }) as ShellResult
    return shellRun(this.runtime, this.runtime.owner(this.ctx), command, args, options)
  }
}

export class WorkspaceService extends Service {
  static [Service.tracker] = tracker('workspace')

  constructor(
    ctx: Context,
    private readonly runtime: HostRuntime,
  ) {
    super(ctx, 'workspace')
  }

  get root(): string | null {
    // Reading which folder is open is not privileged; reading its contents is.
    return this.runtime.workspace.root
  }

  get branch(): string | null {
    return this.runtime.workspace.branch
  }
}

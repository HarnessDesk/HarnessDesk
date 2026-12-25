import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { connect as connectSocket } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { CLIENT_METHODS, type ClientMethodName, type HostParams, type HostToClient } from '@harnessdesk/protocol'
import { WireCallError, type ClientTransport } from './index.js'

/** The same path, as a process that is not Electron would have to open it. */
export const packagedPath = (entry: string): string =>
  entry.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`)

/** Keep Electron's archive path when the package does not carry an unpacked twin. */
export const preferUnpackedPath = (entry: string): string => {
  const unpacked = packagedPath(entry)
  return unpacked !== entry && existsSync(unpacked) ? unpacked : entry
}

export interface DeskPointer {
  readonly home: string
  readonly pid: number
  readonly startedAt: number
  readonly hostVersion: string
  readonly protocolVersion: number
  readonly socketPath: string
}
type Environment = Readonly<Record<string, string | undefined>>
/** Match the host's project identity: realpath when present, absolute path otherwise. */
export async function canonicalProject(project: string): Promise<string> {
  try { return await fs.realpath(project) }
  catch { return resolve(project) }
}
const uid = () => {
  if (!process.getuid) throw new WireCallError('noDesk', 'The local client door is not available on this platform.')
  return process.getuid()
}
const directoryOf = (env: Environment) => env['HARNESSDESK_CLIENT_DIR'] ?? `/tmp/harnessdesk-${uid()}`
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException)?.code
const directorySafe = async (directory: string) => {
  const stat = await fs.lstat(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid() || (stat.mode & 0o7777) !== 0o700) {
    throw new WireCallError('unsafeDirectory', 'The client directory must belong to this user, be mode 0700, and not be a link.')
  }
}
const fileSafe = async (path: string, kind: 'socket' | 'pointer') => {
  const stat = await fs.lstat(path)
  if (stat.isSymbolicLink() || stat.uid !== uid() || (stat.mode & 0o7777) !== 0o600 ||
      !(kind === 'socket' ? stat.isSocket() : stat.isFile())) {
    throw new WireCallError(kind === 'socket' ? 'unsafeSocket' : 'unsafePointer', `The client ${kind} must belong to this user, be mode 0600, and not be a link.`)
  }
}
const processAlive = (pid: number) => {
  try { process.kill(pid, 0); return true }
  catch (error) { if (codeOf(error) === 'EPERM') return true; if (codeOf(error) === 'ESRCH') return false; throw error }
}
const socketAlive = (path: string): Promise<boolean> => new Promise((resolve, reject) => {
  const socket = connectSocket(path)
  const done = (alive: boolean) => { socket.destroy(); resolve(alive) }
  socket.once('connect', () => done(true))
  socket.once('error', error => {
    socket.destroy()
    if (['ECONNREFUSED', 'ENOENT'].includes(codeOf(error) ?? '')) resolve(false)
    else reject(error)
  })
  socket.setTimeout(500, () => done(false))
})
const pointerOf = (value: unknown, socketPath: string): DeskPointer | null => {
  if (!value || typeof value !== 'object') return null
  const p = value as Record<string, unknown>
  if (typeof p['home'] !== 'string' || typeof p['pid'] !== 'number' || !Number.isSafeInteger(p['pid']) || p['pid'] <= 0 ||
      typeof p['startedAt'] !== 'number' || !Number.isFinite(p['startedAt']) || typeof p['hostVersion'] !== 'string' ||
      typeof p['protocolVersion'] !== 'number' || !Number.isSafeInteger(p['protocolVersion'])) return null
  return { home: p['home'], pid: p['pid'], startedAt: p['startedAt'], hostVersion: p['hostVersion'], protocolVersion: p['protocolVersion'], socketPath }
}
const socketFor = (home: string, directory: string) => join(directory, `${createHash('sha256').update(home).digest('hex').slice(0, 16)}.sock`)

/** Read-only discovery: stale, malformed and unsafe pointers are excluded, never removed. */
export async function findDesks(options: { env?: Environment } = {}): Promise<readonly DeskPointer[]> {
  const directory = directoryOf(options.env ?? process.env)
  try { await directorySafe(directory) }
  catch (error) { if (codeOf(error) === 'ENOENT') return []; throw error }
  const desks: DeskPointer[] = []
  for (const name of (await fs.readdir(directory)).sort()) {
    if (!/^[a-f0-9]{16}\.json$/.test(name)) continue
    try {
      const path = join(directory, name), socketPath = join(directory, name.replace(/\.json$/, '.sock'))
      await fileSafe(path, 'pointer')
      const desk = pointerOf(JSON.parse(await fs.readFile(path, 'utf8')), socketPath)
      if (!desk || socketFor(desk.home, directory) !== socketPath || !processAlive(desk.pid)) continue
      await fileSafe(socketPath, 'socket')
      if (await socketAlive(socketPath)) desks.push(desk)
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof WireCallError || ['ENOENT', 'ESRCH', 'ECONNREFUSED'].includes(codeOf(error) ?? '')) continue
      throw error
    }
  }
  return desks
}

/**
 * Explicit home, then HARNESSDESK_HOME, then ~/.harnessdesk; no fallback to another desk.
 * noDesk is an absence; unsafeDirectory/unsafeSocket/unsafePointer are permission refusals.
 */
export async function resolveDesk(options: { home?: string; env?: Environment } = {}): Promise<DeskPointer> {
  const env = options.env ?? process.env
  const directory = directoryOf(env)
  const requested = options.home ?? env['HARNESSDESK_HOME'] ?? join(homedir(), '.harnessdesk')
  const noDesk = async (): Promise<never> => {
    const found = await findDesks({ env })
    throw new WireCallError('noDesk', `No running desk for ${requested}. Desks found: ${found.length ? found.map(desk => desk.home).join(', ') : 'none'}.`)
  }
  try {
    await directorySafe(directory)
    const home = await fs.realpath(requested)
    const socketPath = socketFor(home, directory)
    const pointerPath = socketPath.replace(/\.sock$/, '.json')
    await fileSafe(pointerPath, 'pointer')
    await fileSafe(socketPath, 'socket')
    const desk = pointerOf(JSON.parse(await fs.readFile(pointerPath, 'utf8')), socketPath)
    if (!desk || desk.home !== home || !processAlive(desk.pid) || !await socketAlive(socketPath)) return noDesk()
    return desk
  } catch (error) {
    if (error instanceof SyntaxError || ['ENOENT', 'ESRCH', 'ECONNREFUSED'].includes(codeOf(error) ?? '')) return noDesk()
    throw error
  }
}

/** The macOS app this program ships inside, or `null` when it runs from anywhere else. */
export const packagedApp = (execPath = process.execPath, platform: NodeJS.Platform = process.platform): string | null => {
  const app = dirname(dirname(dirname(execPath)))
  return platform === 'darwin' && app.endsWith('.app') && basename(dirname(dirname(execPath))) === 'Contents' ? app : null
}

/**
 * The HarnessDesk build this program came with, or `null` when nothing here says: the app it is packed in, the
 * background host's archive, or a checkout. A desk says its own in the pointer; the two differ when one app is open
 * and another was installed since.
 */
export async function ownVersion(from: { readonly module?: string; readonly resources?: string | undefined } =
  { resources: (process as { resourcesPath?: string }).resourcesPath }): Promise<string | null> {
  const packages = resolve(dirname(from.module ?? fileURLToPath(import.meta.url)), '../../..')
  const read = async (path: string) => { try { return await fs.readFile(path, 'utf8') } catch { return null } }
  const packed = async (path: string) => {
    try { return (JSON.parse(await read(path) ?? '{}') as { version?: string }).version ?? null } catch { return null }
  }
  // Electron reads inside its archive as it reads a folder, also when it runs as Node.
  return (from.resources ? await packed(join(from.resources, 'app.asar', 'package.json')) : null)
    ?? ((await read(join(packages, 'server/host-version')))?.trim() || null)
    ?? await packed(join(packages, 'desktop/package.json'))
}

/** Which of two HarnessDesk versions was released first: below, at or above zero, or `null` when one cannot be read. */
export function versionOrder(a: string, b: string): number | null {
  const parts = (version: string) => /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(version)?.slice(1).map(part => part === undefined ? Infinity : Number(part))
  const one = parts(a), other = parts(b)
  if (!one || !other) return null
  const at = one.findIndex((part, index) => part !== other[index])
  return at < 0 ? 0 : Math.sign(one[at]! - other[at]!)
}

/**
 * What the app is opened with: the person's own basics, as opening it from the
 * Dock would give it. An assistant runs this program with settings, tokens and
 * switches of its own, and the agents on the desk must not inherit them.
 */
const launchEnvironment = (env: Environment): Environment =>
  Object.fromEntries(['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'LANG', 'TMPDIR', '__CF_USER_TEXT_ENCODING']
    .flatMap(name => env[name] === undefined ? [] : [[name, env[name]]]))

export interface OpenDeskOptions {
  readonly home?: string
  readonly env?: Environment
  readonly signal?: AbortSignal
  /** How long the app has to be ready. */
  readonly withinMs: number
  /** An assistant asks, so the step it is given is for the person it speaks to. */
  readonly assistant?: boolean
  /** Injected by tests; `null` when there is no app to open. */
  readonly app?: string | null
  readonly launch?: (app: string, args: readonly string[]) => Promise<void>
}

/**
 * The running desk, opening the app when there is none. Only the app this
 * program ships inside is ever opened, by its own path, never one found by
 * name or named by the caller. The home goes with it: an app opened by the
 * system does not inherit the environment this program was given.
 */
export async function openDesk(options: OpenDeskOptions): Promise<{ readonly desk: DeskPointer; readonly opened: boolean }> {
  const env = options.env ?? process.env
  const missing = async (): Promise<DeskPointer | null> => {
    try { return await resolveDesk({ home: options.home, env }) }
    catch (error) { if (error instanceof WireCallError && error.code === 'noDesk') return null; throw error }
  }
  const running = await missing()
  if (running) return { desk: running, opened: false }
  if (isSeat(env)) throw new WireCallError('noDesk', 'HarnessDesk is not running. One of its own agents does not open it.')
  const ask = options.assistant ? 'Ask the person to open HarnessDesk, then call again.' : 'Open HarnessDesk, then run this again.'
  const app = options.app === undefined ? packagedApp() : options.app
  if (app === null) throw new WireCallError('noDesk', `HarnessDesk is not running, and this copy of its command line cannot open it. ${ask}`)
  const home = options.home ?? env['HARNESSDESK_HOME']
  const until = Date.now() + options.withinMs
  try {
    await (options.launch ?? (async (path, args) => { await promisify(execFile)('/usr/bin/open', ['-a', path, ...args], { env: { ...launchEnvironment(env) } }) }))(
      app, home === undefined ? [] : ['--env', `HARNESSDESK_HOME=${resolve(home)}`])
  } catch (error) {
    throw new WireCallError('noDesk', `HarnessDesk could not be opened. ${ask} (${error instanceof Error ? error.message : String(error)})`)
  }
  while (Date.now() < until && !options.signal?.aborted) {
    await new Promise(wake => setTimeout(wake, 250))
    const desk = await missing()
    if (desk) return { desk, opened: true }
  }
  throw new WireCallError('noDesk', `HarnessDesk is still opening. ${options.assistant ? 'Call again' : 'Run this again'} in a moment.`)
}

/** One of the desk's own Seats, by the marks its environment carries. A local accident guard, not authentication: another process owned by the user can remove them. */
const isSeat = (env: Environment): boolean => env['HARNESSDESK_GOAL_ID'] !== undefined || env['HARNESSDESK_LANE_ID'] !== undefined

/** WebSocket over the private unix socket. Rechecks the boundary on every connection. */
export async function localTransport(desk: DeskPointer, options: { env?: Environment; signal?: AbortSignal } = {}): Promise<ClientTransport> {
  try {
    await directorySafe(dirname(desk.socketPath))
    await fileSafe(desk.socketPath, 'socket')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') throw new WireCallError('noDesk', 'The desk socket is no longer present.')
    throw error
  }
  const signal = options.signal
  signal?.throwIfAborted()
  const ws = new WebSocket(`ws+unix://${desk.socketPath}:/client`, { handshakeTimeout: 5000 })
  const abort = () => ws.terminate()
  try {
    await new Promise<void>((resolve, reject) => {
      const opened = () => { ws.off('error', failed); resolve() }
      const failed = (error: Error) => { ws.off('open', opened); reject(new WireCallError('noDesk', `The desk socket could not be opened: ${error.message}`)) }
      ws.once('open', opened); ws.once('error', failed)
      signal?.addEventListener('abort', abort, { once: true })
    })
  } finally { signal?.removeEventListener('abort', abort) }
  const messages = new Set<(message: HostToClient) => void>(), closes = new Set<() => void>()
  ws.on('message', raw => {
    let message: HostToClient
    try { message = JSON.parse(raw.toString()) as HostToClient }
    catch { ws.close(1002, 'invalid message'); return }
    // A malformed peer cannot crash callbacks or leave a pending call alive.
    if (!message || typeof message !== 'object' ||
      !('method' in message ? typeof message.method === 'string' && typeof message.params === 'object' :
        typeof message.id === 'number' && typeof message.ok === 'boolean' && (message.ok || typeof message.error?.code === 'string'))) {
      ws.close(1002, 'invalid message'); return
    }
    for (const listener of messages) listener(message)
  })
  ws.on('close', () => { for (const listener of closes) listener() })
  ws.on('error', () => { ws.terminate() })
  return {
    send: message => {
      // The supported Node client must not let a desk Seat spend around its board ceiling.
      const tier = CLIENT_METHODS[message.method as ClientMethodName]
      const seat = isSeat(options.env ?? process.env)
      if (tier && tier !== 'read' && seat) {
        throw new WireCallError('refused', 'This is one of the desk’s own Seats; use its board tools to run work.')
      }
      if (ws.readyState !== WebSocket.OPEN) throw new WireCallError('disconnected', 'The desk connection is closed.')
      if (message.method === 'client/hello') {
        const params = message.params as HostParams<'client/hello'>
        if (params.surface === 'mcp') {
          // A Seat that loaded an assistant's package is not that assistant, and nobody at the desk just asked for one.
          if (seat) throw new WireCallError('assistantOwnAgent', 'This is one of HarnessDesk’s own agents, at work on a task. It uses the tools of its task, not these.')
          // The desk looks for one of its own agents above this process, where the marks did not come through.
          ws.send(JSON.stringify({ ...message, params: { ...params, pid: process.pid } })); return
        }
      }
      ws.send(JSON.stringify(message))
    },
    onMessage: listener => { messages.add(listener); return () => { messages.delete(listener) } },
    onClose: listener => {
      closes.add(listener)
      if (ws.readyState === WebSocket.CLOSED) queueMicrotask(() => { if (closes.has(listener)) listener() })
      return () => { closes.delete(listener) }
    },
    close: () => { ws.close() },
  }
}

/** Caller-side I/O; none of these paths are handed to the desk to open. */
export const writeResultFile = (path: string, json: string): Promise<void> => fs.writeFile(path, json, { mode: 0o600 })
export const readTextFile = (path: string): Promise<string> => fs.readFile(path, 'utf8')
export async function repositoryRoot(cwd = process.cwd()): Promise<string> {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], { cwd })
  return canonicalProject(stdout.trim())
}
export async function readConfirmation(question: string): Promise<string> {
  const input = process.stdin
  const prompt = createInterface({ input, output: process.stderr })
  const closed = new AbortController()
  prompt.once('close', () => closed.abort())
  try { return await prompt.question(question, { signal: closed.signal }) }
  catch (error) {
    if (closed.signal.aborted) return ''
    throw error
  } finally { prompt.close() }
}

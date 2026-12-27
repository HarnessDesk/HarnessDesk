import { fork } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { chmod, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { PROTOCOL_VERSION } from '@harnessdesk/protocol'

import type { RunningServer } from './server.js'

const secret = () => randomBytes(32).toString('hex')
const secretFormat = /^[a-f0-9]{64}$/
const stateName = 'managed-host.json'
const lockName = 'managed-host.lock.sqlite'
const alreadyRunning = 'A host is already running or starting in this home.'
const startFailed = 'The host did not start. Check logs/host.ndjson in the host home.'
const keyWanted = 'key wanted'
const statusPath = '/__managed/status'
const stopPath = '/__managed/stop'

interface Status {
  readonly version: string
  readonly protocolVersion: number
  readonly port: number
  readonly token: string
  /** Whether it was started with its passphrase, so that its encrypted storage is open. */
  readonly unlocked: boolean
}
interface OwnerState extends Status {
  readonly pid: number
  readonly control: string
}
export interface ManagedDoor {
  readonly authorize: (value: string | undefined) => boolean
  readonly stop: () => void
}
interface Options {
  readonly command: string
  readonly home: string
  readonly version: string
  readonly entry: string
  readonly args: readonly string[]
  /**
   * Set for `start --unlock`: asks the person for the passphrase and answers with the key it opens (`host-key.ts`).
   * Only the command they ran calls it. The host it starts is handed the key, never the passphrase.
   */
  readonly unlock?: () => Promise<Buffer>
  /** Said after a start that worked, when there is something the person should know. */
  readonly started?: () => Promise<string | undefined>
  readonly serveHost: (management: ManagedDoor, key: Buffer | undefined) => Promise<RunningServer>
}

const readState = async (file: string): Promise<OwnerState | null> => {
  try {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.uid !== process.getuid?.() || info.size > 2048) return null
      const record = JSON.parse(await handle.readFile('utf8')) as OwnerState
      return typeof record.version === 'string' && Number.isSafeInteger(record.protocolVersion) &&
        Number.isInteger(record.port) && record.port > 0 && record.port <= 65535 && Number.isInteger(record.pid) &&
        typeof record.control === 'string' && secretFormat.test(record.control) &&
        typeof record.token === 'string' && secretFormat.test(record.token) ? record : null
    } finally { await handle.close() }
  } catch { return null }
}

const controlRequest = async (record: OwnerState, stop = false): Promise<boolean> => {
  try {
    const response = await fetch(`http://127.0.0.1:${record.port}${stop ? stopPath : statusPath}`, {
      method: stop ? 'POST' : 'HEAD',
      headers: { 'x-harnessdesk-control': record.control },
      redirect: 'error', signal: AbortSignal.timeout(1500),
    })
    return response.status === 204
  } catch { return false }
}

/** The host running in this home, as its own command line reaches it; null when none answers. */
export const runningManagedHost = async (home: string): Promise<{ readonly port: number; readonly token: string; readonly pid: number } | null> => {
  const record = await readState(join(home, stateName))
  return record && await controlRequest(record) ? { port: record.port, token: record.token, pid: record.pid } : null
}

/**
 * Whether a host holds this home, asked of the lock and not of the host: one that is starting, stopping or too busy to
 * answer holds it too.
 */
export const managedHomeInUse = (home: string): boolean => {
  const file = join(home, lockName)
  if (!existsSync(file)) return false
  const lease = new DatabaseSync(file)
  try { lease.exec('BEGIN EXCLUSIVE; ROLLBACK'); return false }
  catch (error) { if ((error as { errcode?: number }).errcode === 5) return true; throw error }
  finally { lease.close() }
}

const report = (message: string): number => {
  process.stderr.write(message + '\n')
  return 1
}

const start = async (options: Options): Promise<number> => {
  await mkdir(options.home, { recursive: true, mode: 0o700 })
  let key: Buffer | undefined
  if (options.unlock) {
    // Asked before a passphrase is typed for a host that is already up, which could not take it.
    if (await runningManagedHost(options.home)) return report(alreadyRunning)
    key = await options.unlock()
  }
  const child = fork(options.entry, [...options.args, '__managed-serve'], {
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    // CLI-only environment flags and the current working directory stay on the target.
    execArgv: [],
  })
  const result = await new Promise<string>((resolve) => {
    const timeout = setTimeout(() => { child.kill('SIGTERM'); resolve(startFailed) }, 30_000)
    child.on('message', message => {
      // The key crosses the private channel between these two processes, and only when the host asks for it.
      if (message === keyWanted && key) { child.send({ key: key.toString('hex') }); return }
      clearTimeout(timeout)
      resolve(typeof message === 'string' ? message : startFailed)
    })
    child.once('exit', () => { clearTimeout(timeout); resolve(startFailed) })
    child.once('error', () => { clearTimeout(timeout); resolve(startFailed) })
  })
  if (child.connected) child.disconnect()
  child.unref()
  if (result !== 'ready') return report(result)
  process.stdout.write('Host started.\n')
  const more = await options.started?.()
  if (more) process.stdout.write(more + '\n')
  return 0
}

/** The host's half of the same exchange: it asks the command that started it, and takes one key or none. */
const receiveKey = (): Promise<Buffer> => new Promise((resolve, reject) => {
  const failed = () => { done(); reject(new Error('The key did not arrive.')) }
  const timeout = setTimeout(failed, 10_000)
  const receive = (message: unknown) => {
    const key = (message as { key?: unknown } | null)?.key
    done()
    if (typeof key === 'string' && secretFormat.test(key)) resolve(Buffer.from(key, 'hex'))
    else reject(new Error('The key did not arrive.'))
  }
  const done = () => { clearTimeout(timeout); process.removeListener('message', receive); process.removeListener('disconnect', failed) }
  process.on('message', receive)
  process.once('disconnect', failed)
  process.send?.(keyWanted)
})

const serveDetached = async (options: Options, file: string): Promise<number> => {
  // Closing the home keeps everything in it private, whatever mode a file has.
  // The umask stays the person's own: agents inherit it, and one that installs
  // packages under a private umask fills shared caches with files only its
  // owner can read.
  // A home someone else owns cannot be closed, so there the umask is the guard.
  await chmod(options.home, 0o700).catch(() => { process.umask(0o077) })
  // SQLite's OS write lock is per home and releases even after SIGKILL. The
  // status file can be replaced under that lock without PID or unlink races.
  const lease = new DatabaseSync(join(options.home, lockName))
  // A start racing on a fresh home can see SQLITE_BUSY while the file is still
  // being created, so busy is retried briefly before it is read as "already
  // running". The bound keeps a second start prompt while the first holds the
  // lock for its whole life.
  const until = Date.now() + 1000
  let failure: unknown
  for (;;) {
    try { lease.exec('BEGIN EXCLUSIVE'); failure = undefined; break }
    catch (error) {
      failure = error
      if ((error as { errcode?: number }).errcode !== 5 || Date.now() >= until) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  if (failure !== undefined) {
    lease.close()
    const busy = (failure as { errcode?: number }).errcode === 5
    if (process.connected) process.send?.(busy ? alreadyRunning : startFailed)
    return 1
  }
  const control = secret()
  let running: RunningServer | undefined
  let published = false
  let stop: () => void = () => {}
  const stopping = new Promise<void>(resolve => { stop = resolve })
  const door: ManagedDoor = {
    authorize: header => typeof header === 'string' && secretFormat.test(header) &&
      timingSafeEqual(Buffer.from(header), Buffer.from(control)),
    stop,
  }
  const pending = `${file}.${process.pid}.tmp`
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    const key = options.unlock ? await receiveKey() : undefined
    running = await options.serveHost(door, key)
    const record: OwnerState = { version: options.version, protocolVersion: PROTOCOL_VERSION,
      port: running.port, token: running.token, unlocked: key !== undefined, pid: process.pid, control }
    await writeFile(pending, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(pending, file)
    published = true
    if (process.connected) process.send?.('ready', () => {})
    await stopping
    return 0
  } catch {
    if (process.connected) process.send?.(startFailed, () => {})
    return 1
  } finally {
    try { await running?.close() }
    finally {
      try {
        if (published) await rm(file, { force: true })
        await rm(pending, { force: true })
      } finally {
        lease.close()
        process.removeListener('SIGTERM', stop)
        process.removeListener('SIGINT', stop)
      }
    }
  }
}

export const managedHostCommand = async (options: Options): Promise<number> => {
  const file = join(options.home, stateName)
  if (options.command === 'start') return start(options)
  if (options.command === '__managed-serve' && process.connected) return serveDetached(options, file)
  if (options.command !== 'status' && options.command !== 'stop') return report('Use start, status or stop.')

  const record = await readState(file)
  const stopping = options.command === 'stop'
  if (!record || !await controlRequest(record, stopping)) {
    process.stdout.write('{"running":false}\n')
    return 3
  }
  if (stopping) {
    const until = Date.now() + 15_000
    while (Date.now() < until) {
      // Its file goes a moment before its hold on the home does; another host's file means that one has the home now.
      const now = await readState(file)
      if (now ? now.control !== record.control : !managedHomeInUse(options.home)) {
        process.stdout.write('Host stopped.\n')
        return 0
      }
      await wait(50)
    }
    return report('The host is still shutting down. Check its status again shortly.')
  }
  const { version, protocolVersion, port, token, unlocked } = record
  process.stdout.write(JSON.stringify({ version, protocolVersion, port, token, unlocked }) + '\n')
  return 0
}

import { fork } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { chmod, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'
import { PROTOCOL_VERSION } from '@harnessdesk/protocol'

import type { RunningServer } from './server.js'
import { acquireDeskWriter, DeskWriterHeld, type DeskWriter } from './goals/writer-lease.js'
import { openHostKey } from './host-key.js'

const secret = () => randomBytes(32).toString('hex')
const secretFormat = /^[a-f0-9]{64}$/
const stateName = 'managed-host.json'
const lockName = 'managed-host.lock.sqlite'
const alreadyRunning = 'A host is already running or starting in this home.'
const startFailed = 'The host did not start. Check logs/host.ndjson in the host home.'
const passphraseWanted = 'passphrase wanted'
const startStopped = 'The host was stopped before it finished starting.'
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
  /** Set for `start --unlock`. The command asks and the child opens the key while it owns the home. */
  readonly unlock?: (signal: AbortSignal) => Promise<string>
  /** Said after a start that worked, when there is something the person should know. */
  readonly started?: () => Promise<string | undefined>
  readonly serveHost: (management: ManagedDoor, key: Buffer | undefined, writer: DeskWriter) => Promise<RunningServer>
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
  const child = fork(options.entry, [...options.args, '__managed-serve'], {
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    // CLI-only environment flags and the current working directory stay on the target.
    execArgv: [],
  })
  const result = await new Promise<string>((resolve) => {
    const prompt = new AbortController()
    let asked = false
    let finished = false
    let unlockFailure: string | undefined
    const finish = (message: string) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      prompt.abort()
      resolve(message)
    }
    const deadline = () => setTimeout(() => { child.kill('SIGTERM'); finish(startFailed) }, 30_000)
    let timeout = deadline()
    child.on('message', message => {
      if (message !== passphraseWanted) { finish(typeof message === 'string' ? message : startFailed); return }
      if (finished || asked || !options.unlock) return
      asked = true
      // The child already owns the home. Give the person the time they need to type, then resume the startup deadline.
      clearTimeout(timeout)
      void options.unlock(prompt.signal).then(passphrase => {
        if (finished) return
        timeout = deadline()
        child.send({ passphrase }, error => { if (error) finish(startFailed) })
      }, (error: unknown) => {
        if (finished) return
        unlockFailure = error instanceof Error ? error.message : String(error)
        // Disconnecting cancels the child's passphrase wait. Report after it releases the home.
        if (child.connected) child.disconnect()
      })
    })
    child.once('exit', () => { finish(unlockFailure ?? startFailed) })
    child.once('error', () => { finish(unlockFailure ?? startFailed) })
  })
  if (child.connected) child.disconnect()
  child.unref()
  if (result !== 'ready') return report(result)
  process.stdout.write('Host started.\n')
  const more = await options.started?.()
  if (more) process.stdout.write(more + '\n')
  return 0
}

/** A signal or a closed launcher cancels the wait before anything opens the home. */
const receivePassphrase = (signal: AbortSignal): Promise<string> => new Promise((resolve, reject) => {
  const failed = () => { done(); reject(new Error('The passphrase did not arrive.')) }
  const receive = (message: unknown) => {
    const passphrase = (message as { passphrase?: unknown } | null)?.passphrase
    done()
    if (typeof passphrase === 'string') resolve(passphrase)
    else reject(new Error('The passphrase did not arrive.'))
  }
  const done = () => {
    process.removeListener('message', receive)
    process.removeListener('disconnect', failed)
    signal.removeEventListener('abort', failed)
  }
  if (!process.connected || signal.aborted) { failed(); return }
  process.on('message', receive)
  process.once('disconnect', failed)
  signal.addEventListener('abort', failed, { once: true })
  process.send?.(passphraseWanted, error => { if (error) failed() })
})

const serveDetached = async (options: Options, file: string): Promise<number> => {
  const shutdown = new AbortController()
  let stopped!: () => void
  const stopping = new Promise<void>(resolve => { stopped = resolve })
  const stop = () => { shutdown.abort(new Error(startStopped)); stopped() }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  let failure: string | null
  try { failure = await serveOwned(options, file, stop, stopping, shutdown.signal) }
  catch (error) {
    failure = error instanceof DeskWriterHeld ? alreadyRunning : error instanceof Error ? error.message : startFailed
  } finally {
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
  }
  if (failure === null) return 0
  if (process.connected) process.send?.(failure, () => {})
  return 1
}

const serveOwned = async (
  options: Options, file: string, stop: () => void, stopping: Promise<void>, signal: AbortSignal,
): Promise<string | null> => {
  // Take management first. A refused managed start must never replace a
  // writer whose process number is invisible here. The OS releases this lock on exit.
  const lease = new DatabaseSync(join(options.home, lockName))
  try {
    const until = Date.now() + 1000
    for (;;) {
      signal.throwIfAborted()
      try { lease.exec('BEGIN EXCLUSIVE'); break }
      catch (error) {
        if ((error as { errcode?: number }).errcode !== 5) throw error
        if (Date.now() >= until) return alreadyRunning
        await wait(20)
      }
    }
    const writer = await acquireDeskWriter(options.home)
    const control = secret()
    let running: RunningServer | undefined
    let published = false
    const door: ManagedDoor = {
      authorize: header => typeof header === 'string' && secretFormat.test(header) &&
        timingSafeEqual(Buffer.from(header), Buffer.from(control)),
      stop,
    }
    const pending = `${file}.${process.pid}.tmp`
    try {
      signal.throwIfAborted()
      // Close the home only once both leases are held. Agents inherit their usual umask.
      await chmod(options.home, 0o700).catch(() => { process.umask(0o077) })
      const key = options.unlock
        ? await openHostKey(options.home, await receivePassphrase(signal), signal)
        : undefined
      signal.throwIfAborted()
      try {
        running = await options.serveHost(door, key, writer)
        const record: OwnerState = { version: options.version, protocolVersion: PROTOCOL_VERSION,
          port: running.port, token: running.token, unlocked: key !== undefined, pid: process.pid, control }
        await writeFile(pending, JSON.stringify(record) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(pending, file)
        published = true
        if (process.connected) process.send?.('ready', () => {})
        await stopping
        return null
      } catch { return startFailed }
    } catch (error) {
      if (signal.aborted) return startStopped
      if (!process.connected) return startFailed
      throw error
    } finally {
      try { await running?.close() }
      finally {
        // Status disappearance is the stop acknowledgement. Leave it in place
        // until the writer is released, and retain management through cleanup.
        await writer.release()
        await rm(pending, { force: true })
        if (published) await rm(file, { force: true })
      }
    }
  } finally { lease.close() }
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
      if ((await readState(file))?.control !== record.control) {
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

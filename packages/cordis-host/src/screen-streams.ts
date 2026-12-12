import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { belowComputerUseFloor, macControlExecutable } from './computer-helper.js'

/*
 * The driver for `hd-mac-control --stream`, one process per phone session (docs/phone-screen.md, "The helper's stream
 * mode"). Commands go in as NDJSON; replies, events and video come out as length-prefixed records. The driver knows
 * the framing and the process, nothing of phones, leases or policy: those are the server's.
 *
 * Nothing that passes through here is logged. Input carries what the person types, passwords and one-time codes
 * included, and the helper's stderr is diagnostics only.
 */

/** `u32be length · u8 type · payload`; `length` counts the type byte and the payload. */
export const SCREEN_RECORD_MAX = 2 * 1024 * 1024
export const SCREEN_RECORD_JSON = 1
export const SCREEN_RECORD_MEDIA = 2
/** A command line the host writes is small; a bound keeps a bug from becoming a flood. */
const COMMAND_MAX = 256 * 1024
/** `start` may open an app and wait ten seconds for its window; everything else answers quickly. */
export const screenOpTimeoutMs = (op: string): number => op === 'start' ? 30_000 : op === 'apps' || op === 'windows' || op === 'icons' ? 20_000 : 10_000

/** A refusal from the helper: one of the contract's codes and a sentence, or the driver's own `failed`. */
export class ScreenHelperError extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

/** Splits stdout into records. Throws on a record it cannot accept; the stream cannot be trusted after that. */
export class ScreenRecordReader {
  #chunks: Buffer[] = []
  #length = 0

  push(chunk: Buffer): { type: number; payload: Buffer }[] {
    this.#chunks.push(chunk)
    this.#length += chunk.length
    const records: { type: number; payload: Buffer }[] = []
    for (;;) {
      if (this.#length < 4) return records
      const head = this.#take(4, false)
      const length = head.readUInt32BE(0)
      if (length < 1 || length > SCREEN_RECORD_MAX) throw new Error('The screen helper wrote a record of an impossible length.')
      if (this.#length < 4 + length) return records
      this.#take(4, true)
      const body = this.#take(length, true)
      records.push({ type: body[0]!, payload: body.subarray(1) })
    }
  }

  #take(bytes: number, consume: boolean): Buffer {
    const joined = this.#chunks.length === 1 ? this.#chunks[0]! : Buffer.concat(this.#chunks)
    if (!consume) { this.#chunks = [joined]; return joined.subarray(0, bytes) }
    const taken = joined.subarray(0, bytes)
    const rest = joined.subarray(bytes)
    this.#chunks = rest.length ? [rest] : []
    this.#length -= bytes
    return taken
  }
}

export interface ScreenStreamHandlers {
  /** `{"event": …}` records: fit, resized, gone, locked, error. */
  onEvent(event: Record<string, unknown>): void
  /** One video access unit: the media body without its leading stream id. */
  onFrame(unit: Uint8Array): void
  /**
   * The process is gone. `expected` when the host ended it (end of input or `stop`); otherwise it stopped by itself,
   * crashed, or broke the protocol, and whatever it fitted is still where it put it.
   */
  onExit(expected: boolean): void
  /**
   * A refusal that answers no request: a command with no reply (`credit`, `keyframe`, `rate`, `recorded`) that failed
   * validation, or a line the helper could not read an id from. The stream goes on; the code is all there is to record.
   */
  onRefused?(code: string): void
}

interface Pending { op: string; resolve(reply: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

/** One running `hd-mac-control --stream`. */
export class ScreenStream {
  #nextId = 0
  readonly #pending = new Map<number, Pending>()
  #ending = false
  #gone = false
  readonly #exited: Promise<void>
  #exit!: () => void

  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly handlers: ScreenStreamHandlers, private readonly timeoutMs?: (op: string) => number) {
    this.#exited = new Promise(resolve => { this.#exit = resolve })
    const reader = new ScreenRecordReader()
    // Diagnostics only: read so the pipe never fills, never parsed, never logged.
    child.stderr.resume()
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.#gone) return
      let records
      try { records = reader.push(chunk) } catch { return this.#fail() }
      for (const record of records) {
        if (this.#gone) return
        if (record.type === SCREEN_RECORD_MEDIA) { this.handlers.onFrame(new Uint8Array(record.payload)); continue }
        if (record.type !== SCREEN_RECORD_JSON) return this.#fail()
        let message: unknown
        try { message = JSON.parse(record.payload.toString('utf8')) } catch { return this.#fail() }
        if (!message || typeof message !== 'object' || Array.isArray(message)) return this.#fail()
        this.#message(message as Record<string, unknown>)
      }
    })
    child.stdin.on('error', () => this.#fail())
    child.stdout.on('error', () => this.#fail())
    child.once('error', () => this.#closed())
    child.once('exit', () => this.#closed())
  }

  get running(): boolean { return !this.#gone }
  /** Resolves once the process has exited, whichever way. */
  get exited(): Promise<void> { return this.#exited }

  /** A command with a reply. Rejects with `ScreenHelperError`, its `code` from the contract or `failed`. */
  request(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.#gone || this.#ending) return Promise.reject(new ScreenHelperError('failed', 'The screen helper has stopped.'))
    const id = this.#write(op, args)
    if (id === null) return Promise.reject(new ScreenHelperError('failed', 'The screen helper has stopped.'))
    // After `stop` the helper exits by itself, and that exit is the host's own, not a crash.
    if (op === 'stop') this.#ending = true
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new ScreenHelperError('failed', 'The screen helper did not answer in time.'))
        // A helper that does not answer cannot be trusted with the next command either.
        this.#fail()
      }, (this.timeoutMs ?? screenOpTimeoutMs)(op))
      timer.unref?.()
      this.#pending.set(id, { op, resolve, reject, timer })
    })
  }

  /** A command with no reply: `credit`, `keyframe`, `rate`, `recorded`. False once the helper is gone or ending. */
  send(op: string, args: Record<string, unknown> = {}): boolean {
    if (this.#gone || this.#ending) return false
    return this.#write(op, args) !== null
  }

  /** End of input: the helper restores every window it fitted and exits. */
  end(): void {
    if (this.#gone) return
    this.#ending = true
    try { this.child.stdin.end() } catch { /* already closed */ }
  }

  /** Ends the process now. What it fitted stays where it is; the caller restores it. */
  kill(): void {
    if (this.#gone) return
    try { this.child.stdin.destroy() } catch { /* already closed */ }
    this.child.kill('SIGTERM')
    const hard = setTimeout(() => { if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL') }, 500)
    hard.unref?.()
  }

  #write(op: string, args: Record<string, unknown>): number | null {
    const id = ++this.#nextId
    const line = `${JSON.stringify({ ...args, id, op })}\n`
    if (Buffer.byteLength(line, 'utf8') > COMMAND_MAX) throw new ScreenHelperError('badInput', 'The command is too large for the screen helper.')
    try { this.child.stdin.write(line) } catch { this.#fail(); return null }
    return id
  }

  #message(message: Record<string, unknown>): void {
    if (typeof message.event === 'string') return this.handlers.onEvent(message)
    const id = message.id
    const code = typeof message.code === 'string' && /^[A-Za-z]{1,32}$/.test(message.code) ? message.code : 'failed'
    const pending = typeof id === 'number' ? this.#pending.get(id) : undefined
    if (!pending) {
      // Only a refusal may answer no request, and only one of an id this host sent (or none it could read).
      const sent = id === undefined || (typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= this.#nextId)
      if (message.ok === false && sent) return this.handlers.onRefused?.(code)
      return this.#fail()
    }
    if (typeof message.ok !== 'boolean') return this.#fail()
    this.#pending.delete(id as number)
    clearTimeout(pending.timer)
    if (message.ok) {
      const { id: _id, ok: _ok, ...reply } = message
      pending.resolve(reply)
    } else {
      const text = typeof message.message === 'string' ? message.message.slice(0, 300) : 'The screen helper refused.'
      pending.reject(new ScreenHelperError(code, text))
    }
  }

  /** The helper broke the protocol or its pipes: it is stopped, and reported as gone by itself. */
  #fail(): void {
    if (this.#gone) return
    this.#ending = false
    this.kill()
    this.#closed()
  }

  #closed(): void {
    if (this.#gone) return
    this.#gone = true
    const expected = this.#ending
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(new ScreenHelperError('failed', 'The screen helper stopped.')) }
    this.#pending.clear()
    this.#exit()
    this.handlers.onExit(expected)
  }
}

export interface ScreenStreamsOptions {
  /** The bundled helper; the shell passes the packaged app's copy. */
  readonly executable?: string
  /** Arguments before `--stream`; tests run a fake helper as `node <script>`. */
  readonly args?: readonly string[]
  /** The helper's environment; this process's when absent. `HD_SCREEN_SYNTHETIC` in it is never passed on. */
  readonly env?: NodeJS.ProcessEnv
  /**
   * The helper's synthetic desk (docs/phone-screen.md): a drawn pattern in place of the real desk. Development and test
   * runs only; the shell passes it for a build that runs out of a checkout, never for the packaged app.
   */
  readonly synthetic?: boolean
  readonly spawn?: typeof spawn
  readonly platform?: string
  readonly release?: string
  readonly timeoutMs?: (op: string) => number
}

/** Starts stream-mode helpers: one per phone session, and short-lived ones to list or restore. */
export class ScreenStreams {
  constructor(private readonly options: ScreenStreamsOptions = {}) {}

  /** macOS 14 or later with the bundled helper present: the floor computer use has, for the same reasons. */
  supported(): boolean {
    const platform = this.options.platform ?? process.platform
    if (this.options.executable === undefined && platform !== 'darwin') return false
    if (belowComputerUseFloor(platform, this.options.release)) return false
    return existsSync(macControlExecutable(this.options.executable))
  }

  open(handlers: ScreenStreamHandlers): ScreenStream {
    if (!this.supported()) throw new ScreenHelperError('failed', 'This computer cannot stream its apps.')
    // The synthetic desk is this option or nothing: a variable the host was started with never reaches the helper.
    const { HD_SCREEN_SYNTHETIC: _inherited, ...env } = this.options.env ?? process.env
    const child = (this.options.spawn ?? spawn)(macControlExecutable(this.options.executable), [...(this.options.args ?? []), '--stream'], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: this.options.synthetic === true ? { ...env, HD_SCREEN_SYNTHETIC: '1' } : env,
    })
    return new ScreenStream(child, handlers, this.options.timeoutMs)
  }

  /** One command on a helper of its own, which then exits: `windows`, `apps`, `restore`. */
  async once(op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const stream = this.open({ onEvent: () => {}, onFrame: () => {}, onExit: () => {} })
    try { return await stream.request(op, args) }
    finally { stream.end(); await Promise.race([stream.exited, new Promise(resolve => setTimeout(resolve, 2000).unref?.())]); stream.kill() }
  }
}

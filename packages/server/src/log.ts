import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'

/**
 * Structured logging.
 *
 * Two sinks on purpose: a line-oriented console stream for development, and an
 * NDJSON file that the diagnostics bundle can ship verbatim. Nothing here
 * formats for humans twice.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

export interface LogRecord {
  readonly time: string
  readonly level: LogLevel
  readonly scope: string
  readonly message: string
  readonly details?: unknown
}

export interface LoggerOptions {
  readonly level?: LogLevel
  /** NDJSON destination. Omit to log only to the console. */
  readonly file?: string | null
  /** Bytes before the file is set aside; `LOG_FILE_LIMIT_BYTES` by default. Tests make it small. */
  readonly fileLimitBytes?: number
  readonly console?: boolean
}

/**
 * The console streams that have failed, and the ones the file has been told
 * about.
 *
 * A pipe does not refuse a write by throwing. Node dispatches the write, and
 * the EPIPE comes back afterwards as an `error` event on the stream — one per
 * later write, too, because stdio streams are never destroyed. With nobody
 * listening, each became an uncaught exception, which the shell's handler
 * logged through this same console, which failed again: measured 2026-09-23,
 * a desk whose launcher had exited died on the first refused request after
 * that (a refusal is logged as a warning), with exit code 1 and 26 crash
 * files written in 3 ms before the storm guard stopped it.
 *
 * So the logger listens on the streams it writes to. The first error retires
 * that stream for the rest of the process — a console that has gone does not
 * come back — and the file sink, which has every line anyway, says so once.
 * Module-level, because every child logger shares the same two streams.
 */
const watched = new WeakSet<NodeJS.WritableStream>()
const gone = new WeakSet<NodeJS.WritableStream>()
const announced = new WeakSet<NodeJS.WritableStream>()

const watch = (stream: NodeJS.WritableStream): void => {
  if (watched.has(stream)) return
  watched.add(stream)
  stream.on('error', () => {
    gone.add(stream)
  })
}

/**
 * How large the NDJSON file grows before it is set aside, and how many set-aside
 * files are kept beside it. Without a limit the file only ever grew: measured
 * 2026-11-21, one desk's `host.ndjson` had reached 89 MB, and the
 * diagnostics bundle read all of it to keep its last 500 lines. Now the newest
 * lines are in `host.ndjson`, the ones before in `host.1.ndjson`, then
 * `host.2.ndjson`, and nothing older: at most about 30 MB in all.
 */
export const LOG_FILE_LIMIT_BYTES = 10 * 1024 * 1024
export const LOG_FILES_KEPT = 2
/**
 * The most one record may take in the file. A caller that hands the logger a
 * huge message or details would otherwise write one line larger than the whole
 * file is meant to be; such a record keeps its time, level, scope and the
 * start of its message, and says how large it was.
 */
export const LOG_RECORD_LIMIT_BYTES = 64 * 1024

/** One record as an NDJSON line, cut down to `limit` bytes when it is larger. */
const recordLine = (record: LogRecord, limit: number): string => {
  const line = safeJson(record)
  const bytes = Buffer.byteLength(line)
  if (bytes <= limit) return line
  // At most four bytes a character in UTF-8, with room for the fields around it.
  const keep = Math.max(0, Math.floor((limit - 256) / 4))
  return safeJson({
    time: record.time,
    level: record.level,
    scope: record.scope,
    message: record.message.slice(0, keep),
    truncated: bytes,
  })
}

/** `host.ndjson` → `host.<n>.ndjson`: the name a set-aside file goes by. */
export const rotatedLogName = (file: string, n: number): string => {
  const ext = extname(file)
  return join(dirname(file), `${basename(file, ext)}.${n}${ext}`)
}

/**
 * One queue per file, shared by every logger that writes to it — the root and
 * all its children — so a line is never split by another, and the size that
 * decides a rotation counts every line, not one logger's share.
 */
interface Sink {
  queue: Promise<void>
  /** Bytes in the file now; null until the first write looks. */
  bytes: number | null
}
const sinks = new Map<string, Sink>()
const sinkFor = (path: string): Sink => {
  let sink = sinks.get(path)
  if (!sink) {
    sink = { queue: Promise.resolve(), bytes: null }
    sinks.set(path, sink)
  }
  return sink
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'

const appendRotating = async (sink: Sink, path: string, text: string, limit: number, kept: number): Promise<void> => {
  await mkdir(dirname(path), { recursive: true })
  if (sink.bytes === null) {
    sink.bytes = await stat(path).then((info) => info.size, (error: unknown) => {
      if (missing(error)) return 0
      throw error
    })
  }
  const size = Buffer.byteLength(text)
  if (sink.bytes > 0 && sink.bytes + size > limit) {
    // Oldest first, so each rename lands on a name that has just been freed.
    for (let n = kept; n >= 1; n -= 1) {
      const from = n === 1 ? path : rotatedLogName(path, n - 1)
      await rename(from, rotatedLogName(path, n)).catch((error: unknown) => {
        if (!missing(error)) throw error
      })
    }
    sink.bytes = 0
  }
  await appendFile(path, text)
  sink.bytes += size
}

/** The newest `lines` or more lines of `file` and its set-aside files, oldest first. */
const readHistory = async (file: string, lines: number): Promise<string> => {
  const parts: string[] = []
  let count = 0
  for (let n = 0; n <= LOG_FILES_KEPT && count < lines; n += 1) {
    const text = await readFile(n === 0 ? file : rotatedLogName(file, n), 'utf8').catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
    if (text === null) continue
    parts.unshift(text.endsWith('\n') || text === '' ? text : `${text}\n`)
    count += text.split('\n').filter(Boolean).length
  }
  return parts.join('')
}

export class Logger {
  readonly #level: number
  readonly #file: string | null
  readonly #console: boolean

  constructor(
    private readonly scope: string,
    private readonly options: LoggerOptions = {},
  ) {
    this.#level = ORDER[options.level ?? 'info']
    this.#file = options.file ?? null
    this.#console = options.console ?? true
  }

  child(scope: string): Logger {
    return new Logger(`${this.scope}:${scope}`, this.options)
  }

  /** Where the NDJSON log lives, for the diagnostics bundle. Null when console-only. */
  get file(): string | null {
    return this.#file
  }

  debug(message: string, details?: unknown): void {
    this.#write('debug', message, details)
  }
  info(message: string, details?: unknown): void {
    this.#write('info', message, details)
  }
  warn(message: string, details?: unknown): void {
    this.#write('warn', message, details)
  }
  error(message: string, details?: unknown): void {
    this.#write('error', message, details)
  }

  /**
   * The newest part of the NDJSON log as text, oldest line first, reaching into
   * the set-aside files until it holds at least `lines` lines or they run out.
   * Right after a rotation `host.ndjson` holds a line or two, so a reader that
   * wants the recent past — the diagnostics bundle — reads through this rather
   * than the one file. Empty when console-only or nothing was written.
   */
  async history(lines = 500): Promise<string> {
    const file = this.#file
    if (!file) return ''
    // In the file's own queue, so no rotation can move a file between two reads
    // and hand the same lines back twice.
    const sink = sinkFor(file)
    const read = sink.queue.then(() => readHistory(file, lines))
    sink.queue = read.then(
      () => undefined,
      () => undefined,
    )
    return read
  }

  /** Resolves once every queued line has hit disk. Used before exit. */
  async flush(): Promise<void> {
    if (this.#file) await sinkFor(this.#file).queue
  }

  #write(level: LogLevel, message: string, details?: unknown): void {
    if (ORDER[level] < this.#level) return
    const record: LogRecord = {
      time: new Date().toISOString(),
      level,
      scope: this.scope,
      message,
      ...(details === undefined ? {} : { details }),
    }

    let lost: LogRecord | null = null
    const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout
    if (this.#console && gone.has(stream)) {
      // Only a logger with a file can carry the note, so only one marks it said.
      if (this.#file && !announced.has(stream)) {
        announced.add(stream)
        lost = {
          time: record.time,
          level: 'warn',
          scope: this.scope,
          message: `the console behind ${stream === process.stderr ? 'stderr' : 'stdout'} went away; this log continues here only`,
        }
      }
    } else if (this.#console) {
      watch(stream)
      const line = `${record.time} ${level.toUpperCase().padEnd(5)} [${this.scope}] ${message}`
      /* A console that has gone away must not become the caller's problem.
         On a pipe it does not say so here: the write is dispatched and the
         EPIPE arrives later as an `error` event, which `watch` above answers.
         This try/catch is only for a write that throws synchronously — a file
         or a TTY. Measured 2026-09-13: a throw from here reached the shell's
         `uncaughtException` handler, which logged again, and wrote 267,665
         crash files and 1.0 GB of disk in six minutes before the process
         died. The file sink below still has the line. */
      try {
        stream.write(details === undefined ? `${line}\n` : `${line} ${safeJson(details)}\n`)
      } catch {
        // Nowhere to say so: saying so is what is broken.
      }
    }

    if (this.#file) {
      const path = this.#file
      const sink = sinkFor(path)
      const limit = this.options.fileLimitBytes ?? LOG_FILE_LIMIT_BYTES
      const text = `${lost === null ? '' : `${safeJson(lost)}\n`}${recordLine(record, Math.min(limit, LOG_RECORD_LIMIT_BYTES))}\n`
      // Serialise appends so interleaved writes cannot split a line.
      sink.queue = sink.queue
        .then(() => appendRotating(sink, path, text, limit, LOG_FILES_KEPT))
        .catch(() => {
          // A failing log sink must never take the host down with it. The next
          // write looks at the file again rather than trust a count it may have missed.
          sink.bytes = null
        })
    }
  }
}

const safeJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, replacer)
  } catch {
    return '"[unserialisable]"'
  }
}

const replacer = (_key: string, value: unknown): unknown =>
  value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value

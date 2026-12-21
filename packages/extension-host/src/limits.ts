import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'

/**
 * The limits an installed plugin's process is held to, and the readings they
 * are checked against (docs/plugin-isolation.md, "Lifecycle").
 *
 * Both are checked from the host's side, on a beat of its own: the memory a
 * process holds, as the operating system counts it, and whether the process
 * still answers the pipe. A process past either is stopped by the host and
 * restarted on the crash ladder, and the reason is what its callers, its jobs
 * and its page are told.
 */
export interface PluginLimits {
  /**
   * Resident memory, in bytes, past which the host stops the process. The
   * process's JavaScript heap is given the same limit at its start, so a
   * heap that grows faster than the beat is stopped by the runtime itself.
   */
  readonly memoryBytes: number
  /** How often the host reads the process's memory and asks it for a sign of life. */
  readonly heartbeatMs: number
  /**
   * Beats in a row that may pass with the last question unanswered, each kept
   * on time by the host and with nothing in flight to explain the silence,
   * before the process is stopped.
   */
  readonly missedHeartbeats: number
  /** Readings in a row over `memoryBytes` before the process is stopped: one passing peak is not a leak. */
  readonly overMemoryReadings: number
}

/**
 * The limits when the host is given none.
 *
 * Memory: an installed plugin's process at rest measured 72 to 88 MB resident
 * on macOS (arm64), every built-in and every sample plugin alike — the runtime
 * and the kernel are nearly all of it. 1 GiB is about twelve times the
 * largest, room for a plugin's real working set, and still far below what
 * starts to hurt a machine with 8 GB. The numbers are in
 * docs/plugin-isolation.md.
 *
 * Heartbeat: a question every 5 seconds, and six unanswered in a row — 30
 * seconds of silence — before a stop, the same patience a single call is
 * given before its process is judged wedged.
 */
export const DEFAULT_PLUGIN_LIMITS: PluginLimits = {
  memoryBytes: 1024 * 2 ** 20,
  heartbeatMs: 5_000,
  missedHeartbeats: 6,
  overMemoryReadings: 2,
}

/** Reads processes' resident memory from the operating system, in bytes, by pid; a pid it could not read is absent. */
export type ResidentReader = (pids: readonly number[]) => Promise<ReadonlyMap<number, number>>

type SettleReading = (bytes: number | undefined) => void
type ResidentReading = (pid: number, signal?: AbortSignal) => Promise<number | undefined>

/** Linux: each process's own status file, `VmRSS` in KiB. */
const procStatus: ResidentReader = async (pids) => {
  const read = await Promise.all(pids.map(async (pid) => {
    const status = await readFile(`/proc/${pid}/status`, 'utf8').catch(() => '')
    const kib = /^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1]
    return kib === undefined ? null : [pid, Number(kib) * 1024] as const
  }))
  return new Map(read.filter((entry): entry is readonly [number, number] => entry !== null))
}

/**
 * macOS: one `ps` for every pid, resident size in KiB. `ps` exits non-zero
 * when a pid is gone and still prints the others, so its output is read
 * either way.
 */
const ps: ResidentReader = (pids) => new Promise((resolve) => {
  execFile('/bin/ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], { timeout: 2_000, encoding: 'utf8' }, (_error, stdout) => {
    const readings = new Map<number, number>()
    for (const line of String(stdout ?? '').split('\n')) {
      const [pid, kib] = line.trim().split(/\s+/).map(Number)
      if (Number.isSafeInteger(pid) && Number.isFinite(kib) && pids.includes(pid!)) readings.set(pid!, kib! * 1024)
    }
    resolve(readings)
  })
})

/**
 * The operating system's reader on this platform, or null where none is
 * built (Windows): the host then goes by the process's own report, which
 * the heap limit backs.
 */
export const systemResidentReader = (platform: NodeJS.Platform = process.platform): ResidentReader | null =>
  platform === 'linux' ? procStatus : platform === 'darwin' ? ps : null

/**
 * One reading for every process that asks within the same moment: the
 * processes share a beat (`onBeat`), so a desk with ten plugins starts one
 * `ps` a beat, not ten. The gathering timer stays referenced while there
 * is a reading to deliver. A watch that stops before the batch starts
 * withdraws its read and receives undefined.
 */
export const coalescedResident = (reader: ResidentReader): ResidentReading => {
  let waiting: { readonly reads: Map<SettleReading, number>; readonly timer: ReturnType<typeof setTimeout> } | null = null
  return (pid, signal) => new Promise((resolve) => {
    if (signal?.aborted) return resolve(undefined)
    if (!waiting) {
      const reads = new Map<SettleReading, number>()
      const timer = setTimeout(() => {
        waiting = null
        reader([...new Set(reads.values())]).then(
          (readings) => { for (const [settle, one] of reads) settle(readings.get(one)) },
          () => { for (const settle of reads.keys()) settle(undefined) },
        )
      }, 10)
      waiting = { reads, timer }
    }
    const batch = waiting
    const settle = (bytes: number | undefined): void => {
      signal?.removeEventListener('abort', cancel)
      resolve(bytes)
    }
    const cancel = (): void => {
      if (waiting !== batch) return
      batch.reads.delete(settle)
      if (batch.reads.size === 0) {
        clearTimeout(batch.timer)
        waiting = null
      }
      settle(undefined)
    }
    batch.reads.set(settle, pid)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

/** The default reading, shared by every process in this host. */
let shared: ResidentReading | null | undefined
export const sharedResident = (): ResidentReading | null => {
  if (shared === undefined) {
    const reader = systemResidentReader()
    shared = reader ? coalescedResident(reader) : null
  }
  return shared
}

/**
 * One timer per beat length, shared by every process on it, so their
 * readings arrive together. Returns the way off; the timer goes with the
 * last listener, and never holds the host open.
 */
const beats = new Map<number, { readonly timer: ReturnType<typeof setInterval>; readonly listeners: Set<() => void> }>()
export const onBeat = (intervalMs: number, listener: () => void): (() => void) => {
  let beat = beats.get(intervalMs)
  if (!beat) {
    const listeners = new Set<() => void>()
    const timer = setInterval(() => { for (const one of [...listeners]) one() }, intervalMs)
    timer.unref?.()
    beat = { timer, listeners }
    beats.set(intervalMs, beat)
  }
  beat.listeners.add(listener)
  const own = beat
  return () => {
    own.listeners.delete(listener)
    if (own.listeners.size === 0 && beats.get(intervalMs) === own) {
      clearInterval(own.timer)
      beats.delete(intervalMs)
    }
  }
}

/** A moment, on both clocks: the monotonic one and the wall. */
export interface Instant {
  readonly mono: number
  readonly wall: number
}

/**
 * Whether a process still answers, judged only on beats the host itself kept.
 *
 * One question is out at a time. Each beat that finds it unanswered counts a
 * miss, except a beat when a call is in flight — a call explains a busy
 * process, and has its own deadline — and a beat that came late. A late beat
 * means the host itself was held up: the machine slept (the wall clock
 * jumps), or it was too loaded to run its own timer (both clocks do). Either
 * way the process was held up alike, so the silence says nothing about it,
 * and the count starts over. Any answer, however late, starts it over too.
 */
export class Heartbeat {
  #last: Instant | null = null
  #out = false
  #misses = 0

  constructor(readonly intervalMs: number, readonly limit: number) {}

  /** One beat: whether to ask (`ask`), to keep waiting for the answer (`wait`), or to stop the process (`stop`). */
  beat(now: Instant, busy: boolean): 'ask' | 'wait' | 'stop' {
    const last = this.#last
    this.#last = now
    const late = last !== null && Math.max(now.mono - last.mono, now.wall - last.wall) > 2 * this.intervalMs
    if (busy || late) {
      this.#misses = 0
      return this.#out ? 'wait' : 'ask'
    }
    if (!this.#out) return 'ask'
    this.#misses += 1
    return this.#misses >= this.limit ? 'stop' : 'wait'
  }

  /** The question went out. */
  asked(): void {
    this.#out = true
  }

  /** The process answered. */
  answered(): void {
    this.#out = false
    this.#misses = 0
  }

  /** On-time beats in a row that found the question unanswered. */
  get misses(): number {
    return this.#misses
  }
}

/** A size the way the sentence says it: megabytes below a gigabyte, gigabytes to one place above. */
export const memorySize = (bytes: number): string =>
  bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1).replace(/\.0$/, '')} GB` : `${Math.round(bytes / 2 ** 20)} MB`

/** What a runtime prints as it ends a process whose JavaScript heap reached its limit. */
export const HEAP_FULL = /JavaScript heap out of memory|Reached heap limit/

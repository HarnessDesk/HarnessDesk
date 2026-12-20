import { randomUUID } from 'node:crypto'
import { appendFile, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import {
  isFinishedJobState,
  type PluginJob,
  type PluginJobProgress,
  type PluginJobStarter,
  type PluginJobState,
  type ScopeQuery,
} from '@harnessdesk/protocol'

/**
 * The host's record of plugin jobs: what runs, what waits its turn, what
 * ended and how. Pure Node and no Cordis, so the server owns one, and the
 * kernel and the plugin processes reach it only through `PluginWork`.
 *
 * What it promises:
 *
 * - **A job outlives the turn.** `start` answers at once with the record; the
 *   work runs on, and every change is told to `onChange` and written to disk.
 * - **A restart is said, not hidden.** `load` reads what the last desk left,
 *   and anything still queued or running becomes `interrupted`, with the
 *   reason, because nothing here can resume a plugin's half-done work.
 * - **A plugin takes turns with itself.** At most `concurrency` jobs of one
 *   plugin run at a time (2 unless the host says otherwise); the rest are
 *   `queued`, first come first served.
 * - **Stop is the person's word.** A stopped job is `cancelled` at once and
 *   its signal aborts. A plugin that ignores the signal keeps its slot until
 *   its work returns or ten seconds pass, whichever is first.
 * - **The log is a file**, one per job, in the board's directory, capped, so a
 *   chatty job cannot fill the disk, and read back as a tail.
 */

/** What the board needs from whoever runs a plugin's code. */
export interface JobRun {
  readonly job: PluginJob
  readonly input: unknown
  /** The host's own scope for the job: the conversation that started it and its checkout. */
  readonly scope: ScopeQuery
  /** A folder the host made for this job alone, removed when it ends. */
  readonly workDir: string
  readonly signal: AbortSignal
}

export type JobRunner = (run: JobRun) => Promise<unknown>

export interface JobStart {
  readonly plugin: string
  readonly kind: string
  readonly title: string
  readonly input?: unknown
  readonly scope?: ScopeQuery
  readonly startedBy: PluginJobStarter
}

export interface JobBoardOptions {
  readonly directory: string
  /** Jobs one plugin may run at once. */
  readonly concurrency?: number
  /** Finished jobs kept in the record; older ones, and their logs, are forgotten. */
  readonly keepFinished?: number
  readonly now?: () => number
  readonly onChange?: (job: PluginJob) => void
  /** A running job wrote to its log. Its record did not change, so `onChange` is not told. */
  readonly onLog?: (job: PluginJob) => void
  /** Finished jobs were forgotten: the list is shorter, and no job is left to tell `onChange`. */
  readonly onForget?: (jobs: readonly PluginJob[]) => void
  /** Something went wrong that nobody waits on: a write of the record, or a record that could not be read. */
  readonly onError?: (message: string, error: unknown) => void
}

const FILE_VERSION = 1
const RESULT_LIMIT = 64 * 1024
const INPUT_LIMIT = 64 * 1024
const LOG_LIMIT = 4 * 1024 * 1024
const LINE_LIMIT = 4000
const MESSAGE_LIMIT = 200

export const RESTARTED_WHILE_RUNNING = 'The desk restarted while this job ran.'
export const RESTARTED_WHILE_QUEUED = 'The desk restarted before this job started.'
export const SHUT_DOWN_WHILE_RUNNING = 'The desk shut down while this job ran.'

/** Control characters out, one line, at most `limit` characters. */
const plainLine = (value: string, limit: number): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\r?\n/g, ' ').slice(0, limit)

interface Live {
  readonly controller: AbortController
  /**
   * Whose slot this is. Held here rather than read from the record, which a
   * Clear can forget while a stopped job's code is still returning.
   */
  readonly plugin: string
  /** True once the plugin's `run` has returned or thrown, or its process ended: only then is the slot free. */
  released: boolean
}

export class JobBoard {
  readonly #options: JobBoardOptions
  readonly #jobs = new Map<string, PluginJob>()
  readonly #inputs = new Map<string, { input: unknown; scope: ScopeQuery }>()
  readonly #live = new Map<string, Live>()
  readonly #queue: string[] = []
  readonly #waiters = new Map<string, Array<(job: PluginJob) => void>>()
  readonly #logs = new Map<string, Promise<void>>()
  readonly #logSizes = new Map<string, number>()
  #runner: JobRunner | null = null
  #writing: Promise<void> = Promise.resolve()
  #dirty: ReturnType<typeof setTimeout> | null = null
  #loaded = false
  #disposed = false

  constructor(options: JobBoardOptions) {
    this.#options = options
  }

  get #now(): number { return this.#options.now?.() ?? Date.now() }
  get #concurrency(): number { return Math.max(1, Math.trunc(this.#options.concurrency ?? 2)) }
  get #file(): string { return join(this.#options.directory, 'jobs.json') }
  #logPath(id: string): string { return join(this.#options.directory, 'logs', `${id}.log`) }
  #workDir(id: string): string { return join(this.#options.directory, 'work', id) }

  /** The folder the host made for one job alone. It exists only while the job runs. */
  workDir(id: string): string { return this.#workDir(id) }

  /** Who runs a job's code. Until one is set a started job waits, queued. */
  setRunner(runner: JobRunner | null): void {
    this.#runner = runner
    if (runner) for (const plugin of new Set(this.#queue.map((id) => this.#jobs.get(id)?.plugin))) if (plugin) this.#pump(plugin)
  }

  /**
   * Reads the record the last desk left. Anything it left queued or running
   * is marked `interrupted` now, with the reason, and written back at once.
   */
  async load(): Promise<void> {
    if (this.#loaded) return
    this.#loaded = true
    await mkdir(join(this.#options.directory, 'logs'), { recursive: true })
    let stored: unknown = null
    let damaged: unknown = null
    try {
      stored = JSON.parse(await readFile(this.#file, 'utf8'))
      if (!Array.isArray((stored as { jobs?: unknown } | null)?.jobs)) damaged = new Error('The record has no list of jobs.')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') damaged = error
    }
    const jobs = (stored as { jobs?: unknown } | null)?.jobs
    const read = Array.isArray(jobs) ? jobs.map(readStoredJob) : []
    // A job in it that cannot be read is damage too: the record is kept as it was, and so are the logs.
    const unread = read.filter((job) => job === null).length
    if (damaged === null && unread > 0) damaged = new Error(`${unread} of its jobs could not be read.`)
    let keptAsIs = false
    if (damaged !== null) {
      // Kept aside before anything writes over it; and its logs are kept too, since nothing here can say whose they are.
      const saved = `${this.#file}.damaged-${this.#now}`
      keptAsIs = await copyFile(this.#file, saved).then(() => true, () => false)
      this.#report(`the jobs record could not be read; it was copied to ${saved}`, damaged)
    }
    // Once the record is kept as it was, what could be read is written back at
    // once, so the next start does not keep the same record aside again.
    let changed = unread > 0 && keptAsIs
    for (const job of read) {
      if (!job || this.#jobs.has(job.id)) continue
      if (!isFinishedJobState(job.state)) {
        changed = true
        this.#jobs.set(job.id, {
          ...job,
          state: 'interrupted',
          endedAt: this.#now,
          error: job.state === 'queued' ? RESTARTED_WHILE_QUEUED : RESTARTED_WHILE_RUNNING,
        })
      } else {
        this.#jobs.set(job.id, job)
      }
    }
    // Work folders are a job's alone; none outlives the desk that made it.
    await rm(join(this.#options.directory, 'work'), { recursive: true, force: true }).catch(() => undefined)
    // A log no job names is one a forgotten job left behind — unless a record
    // that could not be read was kept aside, whose jobs may be the ones named.
    const keptAside = (await readdir(this.#options.directory).catch(() => [] as string[]))
      .some((name) => name.startsWith(`${basename(this.#file)}.damaged-`))
    if (damaged === null && !keptAside) {
      for (const name of await readdir(join(this.#options.directory, 'logs')).catch(() => [] as string[])) {
        const id = name.endsWith('.log') ? name.slice(0, -4) : null
        if (id !== null && !this.#jobs.has(id)) await rm(join(this.#options.directory, 'logs', name), { force: true }).catch(() => undefined)
      }
    }
    if (changed) await this.flush(true)
  }

  /** Starts a job, or queues it behind the plugin's running ones. Answers with the record at once. */
  start(request: JobStart): PluginJob {
    if (this.#disposed) throw new Error('The desk is shutting down.')
    const input = request.input === undefined ? {} : request.input
    let encoded: string
    try {
      encoded = JSON.stringify(input)
    } catch {
      throw new Error('A job’s input must be JSON.')
    }
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('A job’s input must be a JSON object.')
    if (encoded.length > INPUT_LIMIT) throw new Error('A job’s input must be at most 64 KB of JSON.')
    const scope = request.scope ?? {}
    const conversation = typeof scope.runtime === 'string' && typeof scope.sessionId === 'string'
      ? { runtime: String(scope.runtime), sessionId: String(scope.sessionId) }
      : undefined
    const job: PluginJob = {
      id: `job_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
      plugin: request.plugin,
      kind: request.kind,
      title: plainLine(request.title, 120) || request.kind,
      state: 'queued',
      ...(scope.workspaceRoot ? { project: scope.workspaceRoot } : {}),
      ...(conversation ? { conversation } : {}),
      startedBy: request.startedBy,
      createdAt: this.#now,
      artifacts: [],
    }
    this.#jobs.set(job.id, job)
    this.#inputs.set(job.id, { input: JSON.parse(encoded), scope })
    this.#queue.push(job.id)
    this.#changed(job)
    this.#pump(job.plugin)
    return this.#jobs.get(job.id)!
  }

  /** How many jobs' inputs the board holds: one for each job that has not run yet. */
  get heldInputs(): number {
    return this.#inputs.size
  }

  get(id: string): PluginJob | undefined {
    return this.#jobs.get(id)
  }

  /** Newest first; running and queued ones lead. */
  list(filter: { readonly plugin?: string; readonly project?: string; readonly runtime?: string; readonly sessionId?: string } = {}): PluginJob[] {
    return [...this.#jobs.values()]
      .filter((job) => filter.plugin === undefined || job.plugin === filter.plugin)
      .filter((job) => filter.project === undefined || job.project === filter.project)
      .filter((job) => filter.sessionId === undefined || (job.conversation?.sessionId === filter.sessionId && job.conversation.runtime === filter.runtime))
      .sort((left, right) => {
        const leftDone = isFinishedJobState(left.state), rightDone = isFinishedJobState(right.state)
        if (leftDone !== rightDone) return leftDone ? 1 : -1
        return (right.endedAt ?? right.createdAt) - (left.endedAt ?? left.createdAt)
      })
  }

  /**
   * Stops a job. A queued one never starts; a running one is told through its
   * signal and recorded as cancelled at once. Its slot stays taken until its
   * code returns, or its process ends (the runner's to see to, for a plugin
   * in its own process), so code that ignores Stop holds up only its own
   * plugin's queue, never more of the desk than its limit. False when there
   * was nothing to stop — an unknown id, or a job already over.
   */
  stop(id: string, reason = 'Stopped by the person.'): boolean {
    const job = this.#jobs.get(id)
    if (!job || isFinishedJobState(job.state)) return false
    const queued = this.#queue.indexOf(id)
    if (queued >= 0) this.#queue.splice(queued, 1)
    // A job that never ran never needs its input: the record keeps the rest.
    if (!this.#live.has(id)) this.#inputs.delete(id)
    this.#settle(id, { state: 'cancelled', error: reason })
    this.#live.get(id)?.controller.abort(new Error(reason))
    return true
  }

  /**
   * Forgets finished jobs and their logs: a conversation's Clear. A job still
   * queued or running is kept, whatever it was asked; the artifacts a job
   * made are the store's and stay. Answers how many went.
   */
  forget(ids: readonly string[]): number {
    const gone: PluginJob[] = []
    for (const id of ids) {
      const job = this.#jobs.get(id)
      if (!job || !isFinishedJobState(job.state)) continue
      this.#jobs.delete(id)
      this.#dropLog(id)
      gone.push(job)
    }
    if (gone.length > 0) {
      this.#forgotten(gone)
      this.#scheduleWrite(true)
    }
    return gone.length
  }

  /** How far along a running job is. Ignored once it has ended. */
  progress(id: string, progress: PluginJobProgress): void {
    const job = this.#jobs.get(id)
    if (!job || job.state !== 'running') return
    const fraction = progress.fraction === null ? null
      : typeof progress.fraction === 'number' && Number.isFinite(progress.fraction) ? Math.min(1, Math.max(0, progress.fraction)) : null
    const message = typeof progress.message === 'string' ? plainLine(progress.message, MESSAGE_LIMIT) : undefined
    this.#update(id, { progress: { fraction, ...(message ? { message } : {}) } })
  }

  /** One line of a running job's log. */
  log(id: string, line: string): void {
    const job = this.#jobs.get(id)
    if (!job || job.state !== 'running') return
    this.#append(id, `${plainLine(String(line), LINE_LIMIT)}\n`)
    try {
      this.#options.onLog?.(job)
    } catch {
      // As with `onChange`.
    }
  }

  /** Records an artifact a job made. */
  addArtifact(id: string, reference: string): void {
    const job = this.#jobs.get(id)
    if (!job || job.artifacts.includes(reference)) return
    this.#update(id, { artifacts: [...job.artifacts, reference] })
  }

  /** The end of a job's log, at most `bytes` of it, cut at a line. */
  async readLog(id: string, bytes = 64 * 1024): Promise<{ readonly text: string; readonly truncated: boolean }> {
    await this.#logs.get(id)
    let handle
    try {
      handle = await open(this.#logPath(id), 'r')
    } catch {
      return { text: '', truncated: false }
    }
    try {
      const size = (await handle.stat()).size
      const length = Math.min(size, Math.max(0, bytes))
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, size - length)
      let text = buffer.toString('utf8')
      if (length < size) {
        const newline = text.indexOf('\n')
        text = newline >= 0 ? text.slice(newline + 1) : text
      }
      return { text, truncated: length < size }
    } finally {
      await handle.close()
    }
  }

  /**
   * Settles when the job has ended, whichever way. The seam a Flow `job:`
   * step awaits: start it, then wait for this, then read its artifacts.
   */
  settled(id: string): Promise<PluginJob> {
    const job = this.#jobs.get(id)
    if (!job) return Promise.reject(new Error(`No job ${id}.`))
    if (isFinishedJobState(job.state)) return Promise.resolve(job)
    return new Promise((resolve) => {
      const list = this.#waiters.get(id) ?? []
      list.push(resolve)
      this.#waiters.set(id, list)
    })
  }

  /** Writes the record now. `force` writes even when nothing is pending. */
  async flush(force = false): Promise<void> {
    if (this.#dirty) {
      clearTimeout(this.#dirty)
      this.#dirty = null
      force = true
    }
    if (force) this.#writeNow()
    await this.#writing
    await Promise.all(this.#logs.values())
  }

  /**
   * The desk is going away. A running job is told to stop and recorded as
   * interrupted — it is not the person's stop, and it did not fail on its own.
   */
  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    for (const id of this.#queue) this.#inputs.delete(id)
    this.#queue.length = 0
    for (const job of this.#jobs.values()) {
      if (isFinishedJobState(job.state)) continue
      this.#settle(job.id, { state: 'interrupted', error: job.state === 'queued' ? RESTARTED_WHILE_QUEUED : SHUT_DOWN_WHILE_RUNNING })
      this.#live.get(job.id)?.controller.abort(new Error(SHUT_DOWN_WHILE_RUNNING))
    }
    await this.flush(true)
  }

  // ------------------------------------------------------------- the work

  #running(plugin: string): number {
    let count = 0
    for (const live of this.#live.values()) if (!live.released && live.plugin === plugin) count++
    return count
  }

  #pump(plugin: string): void {
    if (!this.#runner || this.#disposed) return
    while (this.#running(plugin) < this.#concurrency) {
      const index = this.#queue.findIndex((id) => this.#jobs.get(id)?.plugin === plugin)
      if (index < 0) return
      const [id] = this.#queue.splice(index, 1)
      void this.#launch(id!)
    }
  }

  async #launch(id: string): Promise<void> {
    const runner = this.#runner
    const job = this.#jobs.get(id)
    const held = this.#inputs.get(id)
    if (!runner || !job || !held || job.state !== 'queued') {
      this.#inputs.delete(id)
      return
    }
    const live: Live = { controller: new AbortController(), plugin: job.plugin, released: false }
    this.#live.set(id, live)
    const workDir = this.#workDir(id)
    let outcome: { state: PluginJobState; result?: unknown; error?: string }
    try {
      await mkdir(workDir, { recursive: true })
      // Stopped while its folder was made: it never ran.
      if (this.#jobs.get(id)?.state !== 'queued') throw new Error('Stopped before it started.')
      // Running from the moment its code is called, and not before.
      this.#update(id, { state: 'running', startedAt: this.#now })
      const value = await runner({ job: this.#jobs.get(id)!, input: held.input, scope: held.scope, workDir, signal: live.controller.signal })
      outcome = { state: 'succeeded', ...keptResult(value) }
    } catch (error) {
      outcome = { state: 'failed', error: plainLine(error instanceof Error ? error.message : String(error), 2000) || 'The job failed.' }
    }
    this.#inputs.delete(id)
    // The folder goes before the job reads as ended, so whoever waits on it finds it gone.
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
    // A stop or a shutdown already decided how it ended.
    if (!isFinishedJobState(this.#jobs.get(id)?.state ?? 'failed')) this.#settle(id, outcome)
    this.#release(id)
  }

  #release(id: string): void {
    const live = this.#live.get(id)
    if (!live || live.released) return
    live.released = true
    this.#live.delete(id)
    this.#pump(live.plugin)
  }

  #settle(id: string, outcome: { state: PluginJobState; result?: unknown; error?: string }): void {
    const job = this.#jobs.get(id)
    if (!job) return
    const { progress: _progress, ...rest } = job
    const next: PluginJob = {
      ...rest,
      // A finished job's progress bar is noise; a succeeded one is whole by definition.
      ...(outcome.state === 'succeeded' && job.progress ? { progress: { fraction: 1, ...(job.progress.message ? { message: job.progress.message } : {}) } } : {}),
      state: outcome.state,
      endedAt: this.#now,
      ...(outcome.result !== undefined ? { result: outcome.result } : {}),
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
    }
    this.#jobs.set(id, next)
    if (outcome.state !== 'succeeded' && outcome.error) this.#append(id, `${outcome.error}\n`, true)
    this.#forgetOld()
    this.#changed(next, true)
    for (const resolve of this.#waiters.get(id) ?? []) resolve(next)
    this.#waiters.delete(id)
  }

  #update(id: string, patch: Partial<PluginJob>): void {
    const job = this.#jobs.get(id)
    if (!job) return
    const next = { ...job, ...patch }
    this.#jobs.set(id, next)
    this.#changed(next, patch.state !== undefined)
  }

  #changed(job: PluginJob, soon = false): void {
    try {
      this.#options.onChange?.(job)
    } catch {
      // A listener that throws must not stop the record being kept.
    }
    this.#scheduleWrite(soon)
  }

  #scheduleWrite(soon: boolean): void {
    if (this.#dirty && !soon) return
    if (this.#dirty) clearTimeout(this.#dirty)
    this.#dirty = setTimeout(() => {
      this.#dirty = null
      this.#writeNow()
    }, soon ? 10 : 250)
    this.#dirty.unref?.()
  }

  /**
   * Writes the whole record after any write under way. The chain never
   * rejects: a write that fails (a full disk, a folder it may not write) is
   * reported, and the next change writes the whole record again.
   */
  #writeNow(): void {
    this.#writing = this.#writing.then(() => this.#write()).catch((error: unknown) => {
      this.#report('the jobs record could not be written; the next change writes it again', error)
    })
  }

  #report(message: string, error: unknown): void {
    try {
      this.#options.onError?.(message, error)
    } catch {
      // A listener that throws must not turn a report into a crash.
    }
  }

  /** Removes a forgotten job's log once the lines already on their way have landed; later ones are dropped. */
  #dropLog(id: string): void {
    this.#logSizes.delete(id)
    const pending = this.#logs.get(id) ?? Promise.resolve()
    void pending.then(() => rm(this.#logPath(id), { force: true })).catch(() => undefined)
  }

  #forgetOld(): void {
    const keep = Math.max(1, this.#options.keepFinished ?? 200)
    const finished = [...this.#jobs.values()].filter((job) => isFinishedJobState(job.state))
      .sort((left, right) => (right.endedAt ?? 0) - (left.endedAt ?? 0))
    const old = finished.slice(keep)
    for (const job of old) {
      this.#jobs.delete(job.id)
      this.#dropLog(job.id)
    }
    // Another conversation's card may be the one that went.
    if (old.length > 0) this.#forgotten(old)
  }

  #forgotten(jobs: readonly PluginJob[]): void {
    try {
      this.#options.onForget?.(jobs)
    } catch {
      // As with `onChange`: the record is kept whatever a listener does.
    }
  }

  #append(id: string, text: string, always = false): void {
    const previous = this.#logs.get(id) ?? Promise.resolve()
    const next = previous.then(async () => {
      // A job forgotten since this line was queued keeps no log.
      if (!this.#jobs.has(id)) return
      let size = this.#logSizes.get(id)
      if (size === undefined) size = await stat(this.#logPath(id)).then((info) => info.size, () => 0)
      if (size >= LOG_LIMIT && !always) return
      const bytes = Buffer.byteLength(text)
      const line = size + bytes > LOG_LIMIT && !always ? 'The log reached 4 MB; later lines were not kept.\n' : text
      await mkdir(join(this.#options.directory, 'logs'), { recursive: true })
      await appendFile(this.#logPath(id), line)
      this.#logSizes.set(id, size + (line === text ? bytes : LOG_LIMIT))
    }).catch(() => undefined)
    this.#logs.set(id, next)
    void next.then(() => { if (this.#logs.get(id) === next) this.#logs.delete(id) })
  }

  async #write(): Promise<void> {
    await mkdir(this.#options.directory, { recursive: true })
    const temporary = `${this.#file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify({ version: FILE_VERSION, jobs: [...this.#jobs.values()] }))
    await rename(temporary, this.#file)
  }
}

/** A result is kept when it is JSON and at most 64 KB of it; otherwise the job still succeeded, and says why it is missing. */
const keptResult = (value: unknown): { result?: unknown; error?: string } => {
  if (value === undefined) return {}
  let encoded: string | undefined
  try {
    encoded = JSON.stringify(value)
  } catch {
    encoded = undefined
  }
  if (encoded === undefined) return { error: 'The job’s result was not JSON, so it was not kept.' }
  if (encoded.length > RESULT_LIMIT) return { error: 'The job’s result was larger than 64 KB, so it was not kept. Put large output in an artifact.' }
  return { result: JSON.parse(encoded) as unknown }
}

const STATES: ReadonlySet<string> = new Set(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'])
const STARTERS: ReadonlySet<string> = new Set(['agent', 'person', 'plugin', 'flow'])

/** One stored job, or null when the file holds something this desk did not write. */
const readStoredJob = (raw: unknown): PluginJob | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const job = raw as Record<string, unknown>
  if (typeof job['id'] !== 'string' || !/^job_[a-f0-9]{8,32}$/.test(job['id'])) return null
  if (typeof job['plugin'] !== 'string' || typeof job['kind'] !== 'string' || typeof job['title'] !== 'string') return null
  if (typeof job['state'] !== 'string' || !STATES.has(job['state'])) return null
  if (typeof job['startedBy'] !== 'string' || !STARTERS.has(job['startedBy'])) return null
  if (typeof job['createdAt'] !== 'number') return null
  return {
    ...(job as unknown as PluginJob),
    artifacts: Array.isArray(job['artifacts']) ? (job['artifacts'] as unknown[]).filter((entry): entry is string => typeof entry === 'string') : [],
  }
}

import { join } from 'node:path'

import {
  ArtifactStore, JobBoard, PluginWorkHost, pluginIdOf,
  type JobRunRequest, type JobStopper, type PluginWork,
} from '@harnessdesk/cordis-host'
import {
  artifactIdOf, isFinishedJobState, NO_PERMISSIONS, sessionKey,
  type ArtifactFacts, type FlowArtifactFact, type BackgroundTask, type BackgroundTaskState, type CapabilityContribution, type PluginInstance,
  type ContributionId, type PluginJob, type PluginJobState, type PluginJobStatus, type RuntimeId, type ScopeQuery, type SessionId,
} from '@harnessdesk/protocol'

import { HostJobExpired, type FlowJobRequest, type FlowJobReservation } from './flow-host-steps.js'
import { ensureDirectory, syncDirectory } from './directory-sync.js'
import { readGit } from './git-read.js'
import type { HostContext } from './methods/context.js'

/**
 * Plugin jobs and artifacts, as the desk keeps them.
 *
 * The record, the logs and the artifact store live in the desk's data
 * folder, never in a checkout: `jobs/` holds the jobs' record and their logs,
 * `artifacts/` the files they made, one folder per project. A job's code
 * runs where its plugin runs — in the plugin's own process when it is
 * installed — and everything about it that outlives the call that started it
 * is here: its state, its Stop, its log, what it made.
 *
 * A job started in a conversation is listed among that conversation's
 * background tasks, as a development server is (`servers.ts`), and every job
 * is on the desk's Jobs list, which `jobs/changed` keeps current.
 */

type Owner = { readonly runtime: RuntimeId; readonly sessionId: SessionId }
const key = (owner: Owner): string => sessionKey(owner.runtime, owner.sessionId)

/** How much of a job's log its card carries. */
const CARD_LOG_BYTES = 16 * 1024
/** One read of an artifact's bytes from the window. A preview reads in steps. */
export const ARTIFACT_READ_LIMIT = 8 * 1024 * 1024
/** The cleanup pass's period, after the one at start. */
const CLEANUP_EVERY_MS = 60 * 60 * 1000
/** How long a burst of changes is gathered before it is announced. */
const ANNOUNCE_MS = 250
/** A busy log moves its card at most this often: each push carries the log's end, up to `CARD_LOG_BYTES` a job. */
const LOG_ANNOUNCE_MS = 1000

/** A job's state as a background task's: the task list has four words, a job six. */
export const jobTaskState = (state: PluginJobState): BackgroundTaskState =>
  state === 'queued' || state === 'running' ? 'running'
    : state === 'succeeded' ? 'completed'
      : state === 'failed' ? 'failed'
        : 'stopped'

/** The parts of the extension host jobs need; both kernels have them. */
export interface JobExtensions {
  list(kind: 'job'): readonly CapabilityContribution[]
  plugins(): readonly PluginInstance[]
  runJob?(request: JobRunRequest, signal: AbortSignal): Promise<unknown>
}

export interface PluginJobsOptions {
  /** The desk's data folder. */
  readonly directory: string
  readonly extensions: () => JobExtensions | null
  /** The checkout a person's start runs in, admitted as a tool call's would be. */
  readonly admit: (scope: ScopeQuery) => Promise<string | undefined>
  /** How many jobs each plugin may run at once; the rest wait their turn. */
  readonly concurrency?: number
  /** Told of every job's end, of an agent seeing one, and of the ends the last desk never told (`job-notices.ts`). */
  readonly ends?: JobEnds
  /**
   * Told of every job's end in a project, with the commit checked out where it ran when it started (null when that
   * could not be read): the run record's line for it (`run-record.ts`). A job the last desk left running is told at
   * start, when it is found interrupted.
   */
  readonly record?: (job: PluginJob, commit: string | null) => void
  /** How the commit a job starts at is read, given its checkout: Git's `HEAD` there when left out. */
  readonly commitOf?: (root: string) => Promise<string | null>
}

/** Who hears that jobs ended. */
export interface JobEnds {
  settled(job: PluginJob, stoppedBy?: JobStopper): void
  saw(job: PluginJob, reader: ScopeQuery): void
  restored(jobs: readonly PluginJob[]): void
}

/**
 * The person's own reads and starts go through the same record a plugin's do,
 * holding none of the plugin's grants: reading a job and starting one take
 * none, and nothing here reads a file on a plugin's behalf.
 */
export class PluginJobs {
  readonly #flowScopes = new WeakMap<ScopeQuery, { readonly registrationId: ContributionId; admit(): Promise<string> }>()
  #loaded = false
  #cleanupReady = false
  readonly board: JobBoard
  readonly store: ArtifactStore
  readonly work: PluginWork
  readonly #tails = new Map<string, { readonly text: string; readonly truncated: boolean }>()
  readonly #dirtyOwners = new Map<string, Owner>()
  #listDirty = false
  #announce: NodeJS.Timeout | null = null
  /** When the pending announcement goes; a change to a record brings a log's slower one forward. */
  #announceAt = 0
  #cleanup: NodeJS.Timeout | null = null
  #disposed = false
  /** The commit each running job's checkout was at when it started, read as it starts. */
  readonly #commits = new Map<string, Promise<string | null>>()
  /** Run record lines still waiting on that commit; `dispose` waits for them, so a job the quit ends is told. */
  readonly #recording = new Set<Promise<void>>()

  constructor(private readonly context: () => HostContext, private readonly options: PluginJobsOptions) {
    this.board = new JobBoard({
      directory: join(options.directory, 'jobs'),
      syncDirectory,
      ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
      onChange: (job) => this.#changed(job),
      // A log line changes no record, so the desk's list stays as it is; the conversation's card shows the log's end.
      onLog: (job) => this.#changed(job, false),
      onForget: (jobs) => { for (const job of jobs) { this.#tails.delete(job.id); this.#changed(job) } },
      onSettled: (job, stoppedBy) => {
        this.#recordEnd(job)
        if (!this.#disposed) options.ends?.settled(job, stoppedBy)
      },
      onError: (message, error) => this.context().logger.warn(message, { error: String(error) }),
    })
    this.store = new ArtifactStore({
      pinned: id => this.board.pinned(id),
      cleanupReady: () => this.#cleanupReady,
      directory: join(options.directory, 'artifacts'),
      // Its files stay where they are, unswept, until someone has looked.
      onDamaged: (report) => this.context().logger.warn('an artifact record could not be read; its folder is kept as it is', { ...report }),
    })
    this.work = new PluginWorkHost({
      board: this.board,
      store: this.store,
      describeKind: (plugin, kind) => this.#jobKind(plugin, kind) ?? null,
      commitOf: async (root) => {
        const { stdout } = await readGit(root, ['rev-parse', '--verify', 'HEAD'], { timeout: 5_000 })
        return stdout.trim() || undefined
      },
      onAgentSaw: (job, reader) => options.ends?.saw(job, reader),
    })
    this.board.setRunner(async (run) => {
      if (options.record && run.scope.workspaceRoot) this.#commits.set(run.job.id, this.#commitAt(run.scope.workspaceRoot))
      const extensions = this.options.extensions()
      if (!extensions?.runJob) throw new Error('Plugins are not running on this desk.')
      const flow = this.#flowScopes.get(run.scope)
      if (run.job.flow) {
        if (!flow) throw new Error('The Flow job has no live admission.')
        await flow.admit()
        run.signal.throwIfAborted()
      }
      return extensions.runJob({
        plugin: run.job.plugin, kind: run.job.kind, jobId: run.job.id, input: run.input,
        ...(flow ? { registrationId: flow.registrationId } : {}),
        scope: run.scope, workDir: run.workDir, startedBy: run.job.startedBy,
      }, run.signal)
    })
  }

  /** Restore interrupted jobs and their pins before the first cleanup pass. */
  async start(): Promise<void> {
    await ensureDirectory(join(this.options.directory, 'jobs'))
    const loading = Date.now()
    await this.board.load()
    await this.store.load()
    // What the last desk left running ended by the restart, here, and no end was told for it then.
    for (const job of this.board.list()) if (job.state === 'interrupted' && (job.endedAt ?? 0) >= loading) this.#recordEnd(job)
    this.options.ends?.restored(this.board.untold())
    this.#loaded = true
  }

  /** Until Flow recovery finishes, even cleanup inside put() must wait. */
  startCleanup(): void {
    if (!this.#loaded || !this.board.associationsTrusted || this.#disposed || this.#cleanupReady) return
    this.#cleanupReady = true
    const sweep = (): void => {
      void this.store.cleanup().catch((error: unknown) => this.context().logger.warn('the artifact cleanup did not finish', { error: String(error) }))
    }
    sweep()
    this.#cleanup = setInterval(sweep, CLEANUP_EVERY_MS)
    this.#cleanup.unref?.()
  }

  /** The exact object created below is the authority. A copied workspace hint has none. */
  flowWorkspace(scope: ScopeQuery): Promise<string> | undefined {
    return this.#flowScopes.get(scope)?.admit()
  }

  async reserveFlow(request: FlowJobRequest): Promise<FlowJobReservation> {
    const { role, identity, project, pins, input, signal, deadline } = request
    if (!this.#loaded || this.#disposed) throw new Error('The job record is unavailable.')
    const { plugin, kind } = role.job
    const registration = this.#jobKind(plugin, kind)
    if (!registration) throw new Error('This Flow job is unavailable.')
    const scope: ScopeQuery = { workspaceRoot: project }
    const live = (): void => {
      signal.throwIfAborted()
      if (this.#disposed) throw new Error('The job record is unavailable.')
      if (Date.now() >= deadline) throw new HostJobExpired()
    }
    live()
    const held = await this.board.reserveFlow({
      plugin, kind, title: registration.title, scope, input, startedBy: 'flow', flow: identity,
    })
    const jobId = held.job.id
    const cancel = (): void => { this.board.stop(jobId, 'The Flow stopped this job.', 'desk') }
    const admit = async (): Promise<string> => {
      try {
        live()
        await this.context().flowSteps.validate(project, pins, role, input)
        // Both dequeue and the extension's final workspace lookup await
        // provider reads. Recheck the hold after each, only once launched.
        if (request.admitTrigger && this.board.get(jobId)?.state === 'running') await request.admitTrigger()
        live()
        if (this.board.get(jobId)?.state !== 'running') throw new Error('The Flow job stopped.')
        return project
      } catch (error) {
        this.board.stop(jobId, error instanceof Error ? error.message : String(error), 'desk')
        throw error
      }
    }
    this.#flowScopes.set(scope, { registrationId: registration.id, admit })
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    const terminal = this.board.durableTerminal(jobId).finally(() => {
      signal.removeEventListener('abort', cancel)
      this.#flowScopes.delete(scope)
    })
    // The Flow journal may still be saving the association when Stop wins.
    void terminal.catch(() => {})
    return { jobId, terminal, cancel, launch: () => { live(); held.launch() } }
  }

  #jobKind(plugin: string, kind: string): Extract<CapabilityContribution, { kind: 'job' }> | undefined {
    return this.options.extensions()?.list('job')
      .find((one): one is Extract<CapabilityContribution, { kind: 'job' }> =>
        one.kind === 'job' && one.name === kind && pluginIdOf(String(one.owner)) === plugin)
  }

  // ---------------------------------------------------------- announcing

  /** Gathers changes for one announcement: the desk's list when `list`, and the job's conversation either way. */
  #changed(job: PluginJob, list = true): void {
    if (this.#disposed) return
    if (list) this.#listDirty = true
    if (job.conversation) {
      const owner = { runtime: job.conversation.runtime as RuntimeId, sessionId: job.conversation.sessionId as SessionId }
      this.#dirtyOwners.set(key(owner), owner)
    }
    const delay = list ? ANNOUNCE_MS : LOG_ANNOUNCE_MS
    const at = Date.now() + delay
    if (this.#announce && this.#announceAt <= at) return
    if (this.#announce) clearTimeout(this.#announce)
    this.#announceAt = at
    this.#announce = setTimeout(() => { this.#announce = null; void this.#flush() }, delay)
    this.#announce.unref?.()
  }

  async #flush(): Promise<void> {
    if (this.#disposed) return
    const ctx = this.context()
    if (this.#listDirty) {
      this.#listDirty = false
      ctx.push({ method: 'jobs/changed', params: { jobs: this.board.list() } })
    }
    const owners = [...this.#dirtyOwners.values()]
    this.#dirtyOwners.clear()
    await Promise.all(owners.map((owner) => this.#publish(owner)))
  }

  /** Puts a conversation's jobs into its task list, with each log's end read fresh, and tells the windows. */
  async #publish(owner: Owner): Promise<void> {
    const jobs = this.board.list({ runtime: owner.runtime, sessionId: owner.sessionId })
    await Promise.all(jobs.map(async (job) => {
      const tail = await this.board.readLog(job.id, CARD_LOG_BYTES).catch(() => null)
      if (tail) this.#tails.set(job.id, tail)
    }))
    const ctx = this.context()
    const record = ctx.registry.get(owner.runtime, owner.sessionId)
    if (!record || this.#disposed) return
    record.tasks = this.merge(owner, record.tasks)
    ctx.push({ method: 'event', params: { runtime: owner.runtime, event: { type: 'session/tasks', sessionId: owner.sessionId, tasks: record.tasks } } })
  }

  // ------------------------------------------------- a conversation's list

  #task(job: PluginJob): BackgroundTask {
    const tail = this.#tails.get(job.id)
    const artifacts = job.artifacts.flatMap((reference) => {
      const facts = this.store.get(artifactIdOf(reference) ?? '')
      return facts ? [{ reference: facts.reference, name: facts.name, kind: facts.kind }] : []
    })
    const live = !isFinishedJobState(job.state)
    return {
      id: job.id,
      label: job.title,
      kind: 'other',
      state: jobTaskState(job.state),
      job: {
        plugin: job.plugin, kind: job.kind, state: job.state,
        ...(job.progress ? { progress: job.progress } : {}),
        ...(artifacts.length ? { artifacts } : {}),
      },
      ...(job.project ? { cwd: job.project } : {}),
      startedAt: job.startedAt ?? job.createdAt,
      ...(job.endedAt !== undefined ? { endedAt: job.endedAt } : {}),
      ...(job.error ? { summary: job.error } : {}),
      ...(tail && tail.text ? { output: tail.text, outputTruncated: tail.truncated } : {}),
      stoppable: live,
    }
  }

  /**
   * Reads the log's end of each of a conversation's jobs it has not read yet:
   * after a restart the board has its jobs back, but nothing has changed to
   * read their logs for, and a card would say nothing was logged. Before a
   * `merge` that answers a read of the list.
   */
  async readTails(owner: Owner): Promise<void> {
    const missing = this.board.list({ runtime: owner.runtime, sessionId: owner.sessionId }).filter((job) => !this.#tails.has(job.id))
    await Promise.all(missing.map(async (job) => {
      const tail = await this.board.readLog(job.id, CARD_LOG_BYTES).catch(() => null)
      if (tail && !this.#tails.has(job.id) && this.board.get(job.id)) this.#tails.set(job.id, tail)
    }))
  }

  /** A conversation's task list with its jobs in it, replacing the ones it held. */
  merge(owner: Owner, tasks: readonly BackgroundTask[]): readonly BackgroundTask[] {
    const jobs = this.board.list({ runtime: owner.runtime, sessionId: owner.sessionId })
    if (!jobs.length && !tasks.some((task) => task.job)) return tasks
    return [...tasks.filter((task) => !task.job), ...jobs.map((job) => this.#task(job))]
  }

  /** Freeze only display facts while retention still protects this job. */
  flowArtifactFacts(job: PluginJob): readonly FlowArtifactFact[] {
    const result: FlowArtifactFact[] = []
    let remaining = 64 * 1024 - 2
    for (const reference of job.artifacts) {
      const facts = this.store.get(artifactIdOf(reference) ?? '')
      if (!facts || facts.job !== job.id || facts.plugin !== job.plugin || facts.project !== job.project) continue
      const { name, kind, size, sha256 } = facts
      const fact = { reference, name, kind, size, sha256 }
      remaining -= Buffer.byteLength(JSON.stringify(fact)) + 1
      if (remaining < 0) break
      result.push(fact)
    }
    return result
  }

  flowArtifactAvailable(fact: FlowArtifactFact): boolean {
    const current = this.store.get(artifactIdOf(fact.reference) ?? '')
    return current !== undefined && current.sha256 === fact.sha256 && current.size === fact.size
  }

  /** A job's artifacts, by reference, name and kind, as its card lists them. */
  artifactsOf(job: PluginJob): readonly { readonly reference: string; readonly name: string; readonly kind: string }[] {
    return job.artifacts.flatMap((reference) => {
      const facts = this.store.get(artifactIdOf(reference) ?? '')
      return facts ? [{ reference: facts.reference, name: facts.name, kind: facts.kind }] : []
    })
  }

  hasTask(id: string): boolean {
    return this.board.get(id) !== undefined
  }

  /** A Stop pressed on a conversation's card: only for a job that conversation started. */
  stopTask(owner: Owner, id: string): boolean {
    const job = this.board.get(id)
    if (!job?.conversation || key({ runtime: job.conversation.runtime as RuntimeId, sessionId: job.conversation.sessionId as SessionId }) !== key(owner)) return false
    return this.board.stop(id, 'Stopped by the person.')
  }

  /** A conversation's Clear: its finished jobs are forgotten. What they made stays in the store. */
  clear(owner: Owner): void {
    const finished = this.board.list({ runtime: owner.runtime, sessionId: owner.sessionId })
      .filter((job) => isFinishedJobState(job.state)).map((job) => job.id)
    for (const id of finished) this.#tails.delete(id)
    this.board.forget(finished)
  }

  // ------------------------------------------------------- the person's

  /** Every job on the desk, running and queued ones first. */
  list(): readonly PluginJob[] {
    return this.board.list()
  }

  /**
   * A job the person started from a plugin's panel. `owner` is the panel's
   * plugin, and the kind must be one it defined; the job runs in the checkout
   * the host admits for the conversation, or the open project.
   */
  async startByPerson(request: { readonly owner: string; readonly kind: string; readonly input?: unknown; readonly runtime?: RuntimeId; readonly sessionId?: SessionId }): Promise<PluginJob> {
    const plugin = this.#enabledPlugin(request.owner)
    const identity: ScopeQuery = request.runtime && request.sessionId ? { runtime: request.runtime, sessionId: request.sessionId } : {}
    const workspaceRoot = await this.options.admit(identity)
    return this.work.startJob({ id: plugin, permissions: NO_PERMISSIONS }, {
      kind: request.kind,
      ...(request.input !== undefined ? { input: request.input } : {}),
      scope: { ...identity, ...(workspaceRoot ? { workspaceRoot } : {}) },
      startedBy: 'person',
    })
  }

  stop(jobId: string): boolean {
    return this.board.stop(jobId, 'Stopped by the person.')
  }

  /**
   * The plugin a panel's `owner` names, when it is installed and turned on.
   * The window acts as the person, for whichever plugin's panel asks; a name
   * no running plugin answers to is refused rather than looked up.
   */
  #enabledPlugin(owner: string): string {
    const plugin = pluginIdOf(owner)
    const running = this.options.extensions()?.plugins()
      .some((one) => one.enabled && pluginIdOf(String(one.instanceId)) === plugin) === true
    if (!running) throw new Error(`No plugin ${plugin} is turned on.`)
    return plugin
  }

  async #commitAt(root: string): Promise<string | null> {
    if (this.options.commitOf) return this.options.commitOf(root).catch(() => null)
    try {
      const { stdout } = await readGit(root, ['rev-parse', '--verify', 'HEAD'], { timeout: 5_000 })
      return /^[0-9a-f]{7,64}$/.test(stdout.trim()) ? stdout.trim() : null
    } catch {
      return null
    }
  }

  /** A job's line in its project's run record: the commit read as it started, or the one its artifacts were made at. */
  #recordEnd(job: PluginJob): void {
    const record = this.options.record
    const started = this.#commits.get(job.id)
    this.#commits.delete(job.id)
    if (!record || !job.project) return
    const told: Promise<void> = (started ?? Promise.resolve(null))
      .then((commit) => {
        const made = job.artifacts.map((reference) => this.store.get(artifactIdOf(reference) ?? '')?.commit).find((one) => one !== undefined)
        record(job, commit ?? made ?? null)
      })
      .catch((error: unknown) => this.context().logger.warn('a job was not written to the run record', { error: String(error) }))
      .finally(() => this.#recording.delete(told))
    this.#recording.add(told)
  }

  /** One job, its log's end and the facts of what it made, for the person. */
  async read(jobId: string): Promise<PluginJobStatus> {
    const job = this.board.get(jobId)
    if (!job) throw new Error(`No job ${jobId}.`)
    return this.work.jobStatus({ id: job.plugin, permissions: NO_PERMISSIONS }, jobId)
  }

  /**
   * A piece of an artifact, for a panel's image or video block. `owner` is
   * the panel's plugin: a block shows only what its own plugin made.
   */
  async readArtifact(request: { readonly owner: string; readonly reference: string; readonly offset?: number; readonly length?: number }): Promise<{ readonly facts: ArtifactFacts; readonly offset: number; readonly data: string }> {
    const plugin = this.#enabledPlugin(request.owner)
    const id = artifactIdOf(request.reference)
    const facts = id ? this.store.get(id) : undefined
    if (!facts || facts.plugin !== plugin) throw new Error(`No artifact ${request.reference}.`)
    const offset = Math.max(0, Math.trunc(request.offset ?? 0))
    const length = Math.min(ARTIFACT_READ_LIMIT, Math.max(0, Math.trunc(request.length ?? ARTIFACT_READ_LIMIT)))
    const bytes = offset >= facts.size || length === 0 ? new Uint8Array() : await this.store.read(facts.id, { offset, length })
    return { facts, offset, data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') }
  }

  async dispose(): Promise<void> {
    this.#disposed = true
    if (this.#announce) clearTimeout(this.#announce)
    if (this.#cleanup) clearInterval(this.#cleanup)
    this.board.setRunner(null)
    await this.board.dispose()
    // The jobs the quit just ended, and any still waiting on the commit they started at, are told before the desk goes.
    await Promise.all([...this.#recording])
  }
}

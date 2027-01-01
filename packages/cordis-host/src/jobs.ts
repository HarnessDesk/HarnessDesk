import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'

import {
  artifactIdOf,
  contributionId,
  GLOBAL_SCOPE,
  isFinishedJobState,
  isJobKindName,
  pluginIdOfOwner,
  type ArtifactFacts,
  type ArtifactKind,
  type ArtifactRetention,
  type ContributionId,
  type JsonSchema,
  type PluginJob,
  type PluginJobProgress,
  type PluginJobStarter,
  type PluginJobStatus,
  type PluginPermissions,
  type ScopeQuery,
  type ToolResult,
} from '@harnessdesk/protocol'

import type { ArtifactStore } from './artifact-store.js'
import { begunBy, invocationScope, liveInvocationScope } from './forge-invocation.js'
import type { JobBoard } from './job-board.js'
import { PermissionDenied, pathWithin } from './permissions.js'
import { defineProposal } from './proposals.js'
import { currentActor } from './provenance.js'
import { NoPlace, type HostRuntime, type RegisteredPlugin } from './runtime.js'
import { inJobFolder, inJobSignal } from './shell-workspace.js'

/**
 * Plugin jobs and artifacts, the plugin's half and the host's.
 *
 * `ctx.jobs` and `ctx.artifacts` are thin: every decision is the host's,
 * behind `PluginWork`, which is told who is asking by whoever holds the
 * plugin's identity — the kernel for a plugin in the host's process, the
 * supervisor for one in its own — and never by the plugin. That is what
 * keeps the two paths one policy: a plugin in its own process reaches the
 * same `PluginWork`, over the pipe, with the pipe's identity attached.
 *
 * Both services are new plugin API, offered as proposals (`proposals.ts`):
 * a plugin gets `ctx.jobs` by naming `jobs` in its manifest's `proposedApi`,
 * and `ctx.artifacts` by naming `artifacts`. A job's own handle can keep
 * files without the second, since keeping what it made is part of a job.
 * The parent believes a plugin in its own process only as far as the
 * proposals the host gave it (`PluginCapabilityHost.assertProposal`).
 */

export const JOBS_PROPOSAL = 'jobs'
export const ARTIFACTS_PROPOSAL = 'artifacts'

/** The bytes one `put` or one `open` may carry. A larger file is put by its path. */
export const ARTIFACT_BYTES_LIMIT = 64 * 1024 * 1024

/** A plugin, as the host knows it: its manifest id and what the person granted. */
export interface PluginRef {
  readonly id: string
  readonly permissions: PluginPermissions
}

export interface JobStartRequest {
  readonly kind: string
  readonly input?: unknown
  /** The host's scope for the call that started it: its conversation and checkout. */
  readonly scope?: ScopeQuery
  readonly startedBy: PluginJobStarter
  /** How long to wait for it to end before answering, in milliseconds; at most `JOB_WAIT_LIMIT_MS`. */
  readonly waitMs?: number
}

/**
 * An agent's read of a job, which its tools make and nothing else does: the
 * plugin's own `ctx.jobs.status` and the person's read pass none, and move
 * nobody's place in the log.
 */
export interface AgentJobRead {
  /**
   * The conversation reading, from the host's scope for the agent's call,
   * never the plugin's say. Its place in the log is its own; without one,
   * every read is of the log's end.
   */
  readonly reader?: ScopeQuery
  /** How long to wait for the job to end before answering, in milliseconds; at most `JOB_WAIT_LIMIT_MS`. */
  readonly waitMs?: number
  /** The log's whole end again, rather than what came after this reader's last read. */
  readonly wholeLog?: boolean
}

/** A job as an agent's read answers it. */
export interface AgentJobStatus extends PluginJobStatus {
  /** True when `log` starts where this reader's last read ended. */
  readonly logSinceLastRead?: boolean
}

/**
 * The longest an agent's tool waits on a job before it answers: well under a
 * plugin tool call's deadline (30 seconds), so a wait answers with the job's
 * state either way and never as a failed call.
 */
export const JOB_WAIT_LIMIT_MS = 20_000

/** A wait asked for, held to the limit: a number of milliseconds from 0 to `JOB_WAIT_LIMIT_MS`. */
export const jobWaitMs = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(JOB_WAIT_LIMIT_MS, Math.max(0, Math.trunc(value))) : 0

/** The key a conversation's place in a log is kept under. */
const readerKey = (reader: ScopeQuery | undefined): string | undefined =>
  reader && typeof reader.runtime === 'string' && typeof reader.sessionId === 'string' ? JSON.stringify([String(reader.runtime), String(reader.sessionId)]) : undefined

/** What a plugin hands `ctx.artifacts.put`: a file it wrote, or bytes. */
export interface ArtifactPutSpec {
  /** The file name a person sees, extension included. */
  readonly name: string
  /** A file to copy in: inside the job's own folder, or, with `workspace.read`, one `ctx.fs` could read. */
  readonly path?: string
  readonly bytes?: Uint8Array
  /** Worked out from the name when left out. */
  readonly kind?: ArtifactKind
  readonly mimeType?: string
  /** A build number or name to keep with it. */
  readonly build?: string
  /** `{ keep: N }` newest of this kind, or `{ days: N }`. `{ keep: 10 }` unless said. */
  readonly retention?: ArtifactRetention
}

export interface ArtifactPut extends ArtifactPutSpec {
  /** The job it belongs to: the host checks the job is this plugin's and running. */
  readonly job?: string
}

export interface ArtifactRange {
  readonly offset?: number
  readonly length?: number
}

/**
 * The host's side of plugin jobs and artifacts. Every method takes the
 * plugin's identity first; the caller supplies it from what it holds, never
 * from the plugin's own say.
 */
export interface PluginWork {
  /** Answers with the record once it has ended, or when `waitMs` runs out: at once when none is asked. */
  startJob(plugin: PluginRef, request: JobStartRequest): Promise<PluginJob>
  /** `read` makes it an agent's read: see `AgentJobRead`. */
  jobStatus(plugin: PluginRef, jobId: string, read?: AgentJobRead): Promise<AgentJobStatus>
  listJobs(plugin: PluginRef): Promise<readonly PluginJob[]>
  /** `agent` is the conversation whose agent stopped it, from the host's scope for its call; without one the plugin did. */
  stopJob(plugin: PluginRef, jobId: string, agent?: ScopeQuery): Promise<boolean>
  jobProgress(plugin: PluginRef, jobId: string, progress: PluginJobProgress): Promise<void>
  jobLog(plugin: PluginRef, jobId: string, line: string): Promise<void>
  /**
   * `root` is the checkout the call runs in, as its caller admitted it.
   * `reads` is the folder the plugin's own file reads are held to in that
   * call, as `ctx.fs` holds them: the workspace as it was opened, which a
   * subfolder opened in a larger checkout keeps narrower than the checkout.
   * Without one, a file is put only from the job's own folder.
   */
  putArtifact(plugin: PluginRef, request: ArtifactPut, root?: string, reads?: string, noPlace?: string): Promise<ArtifactFacts>
  listArtifacts(plugin: PluginRef, filter?: { readonly kind?: ArtifactKind; readonly job?: string }): Promise<readonly ArtifactFacts[]>
  openArtifact(plugin: PluginRef, reference: string, range?: ArtifactRange): Promise<Uint8Array>
}

/** What runs a job's code: the kernel or the plugin's own process. */
export interface JobRunRequest {
  readonly plugin: string
  readonly kind: string
  /** The registration the host admitted, when a caller has already selected one. */
  readonly registrationId?: ContributionId
  readonly jobId: string
  readonly input: unknown
  readonly scope: ScopeQuery
  readonly workDir: string
  readonly startedBy: PluginJobStarter
}

/**
 * A job runs in the project it was started in, or not at all. One that waited
 * its turn is admitted again when its slot frees, and the open project may
 * have changed meanwhile: a job started with no conversation follows the open
 * project, and a conversation's checkout can be closed. Running it in another
 * would put that project's files under a record, and artifacts, that name the
 * first.
 */
export const JOB_PROJECT_MOVED = 'The project this job was started in is no longer the one it would run in. Open it again and start the job there.'
/** The same for a command's job, started while no project was open. */
export const JOB_PROJECT_OPENED = 'This job was started with no project open, and one is open now. Start it again to run it there.'

/**
 * Refuses a run whose admitted checkout is not the one the job was started
 * in. A job started in no project names none, and runs where the host admits.
 */
export const sameJobProject = (started: ScopeQuery, admitted: ScopeQuery): void => {
  if (started.workspaceRoot === undefined) return
  if (admitted.workspaceRoot === undefined || resolve(admitted.workspaceRoot) !== resolve(started.workspaceRoot)) throw new Error(JOB_PROJECT_MOVED)
}

/**
 * The scope of a job a command starts. A command keeps the folder it started in, and what it starts keeps it too: the
 * scope names that folder and is held to it, where the project alone would not tell two worktrees of one repository
 * apart. With another folder open by then, there is no job. A command that ran with no folder open is held to that: its
 * scope names none, and still says it is held. In a conversation the job is the conversation's, as ever.
 */
export const commandJobScope = (scope: ScopeQuery, folder: string | null, open: string | null): ScopeQuery => {
  if (scope.sessionId !== undefined) return scope
  assertCommandFolder(folder, open)
  const { workspaceRoot: _none, ...rest } = scope
  return { ...rest, ...(folder === null ? {} : { workspaceRoot: folder }), enterCheckout: true }
}

/** Whether a job is held to the folder its command ran in, or to there having been none (`commandJobScope`). */
export const keepsFolder = (request: Pick<JobRunRequest, 'scope' | 'startedBy'>): boolean =>
  request.startedBy === 'person' && request.scope.enterCheckout === true && request.scope.sessionId === undefined

/** Refuses a command's job when the folder open now is not the one its command ran in. */
export const assertCommandFolder = (folder: string | null, open: string | null): void => {
  if (folder !== open) throw new Error(folder === null ? JOB_PROJECT_OPENED : JOB_PROJECT_MOVED)
}

/** The manifest id an instance id belongs to: `acme.render#3` is `acme.render`. */
export const pluginIdOf = (instanceId: string): string => pluginIdOfOwner(instanceId)

// --------------------------------------------------------------- the host side

export interface PluginWorkHostOptions {
  readonly board: JobBoard
  readonly store: ArtifactStore
  /** The title of a job kind a plugin defines now, or null when it defines no such kind. */
  readonly describeKind: (plugin: string, kind: string) => { readonly title: string } | null
  /** The commit checked out in a folder, when it is a Git checkout. */
  readonly commitOf?: (root: string) => Promise<string | undefined>
  /**
   * An agent has seen that a job ended: its read answered with the end, or it
   * stopped the job itself. `reader` is the conversation its call came from.
   */
  readonly onAgentSaw?: (job: PluginJob, reader: ScopeQuery) => void
}

const STATUS_LOG_BYTES = 4 * 1024
const OPEN_LIMIT = 32 * 1024 * 1024

/**
 * `PluginWork` over a job board and an artifact store. A plugin reaches only
 * its own jobs and its own artifacts: another plugin's id reads as no such
 * job, so a plugin cannot even learn one exists.
 */
export class PluginWorkHost implements PluginWork {
  constructor(private readonly options: PluginWorkHostOptions) {}

  #ownJob(plugin: PluginRef, jobId: unknown): PluginJob {
    const job = typeof jobId === 'string' ? this.options.board.get(jobId) : undefined
    if (!job || job.plugin !== plugin.id) throw new Error(`No job ${String(jobId)}.`)
    return job
  }

  async startJob(plugin: PluginRef, request: JobStartRequest): Promise<PluginJob> {
    if (request.startedBy === 'flow') throw new Error('Only the host can reserve a Flow job.')
    if (!isJobKindName(request.kind)) throw new Error('A job kind is a lowercase name of letters, digits and underscores.')
    const kind = this.options.describeKind(plugin.id, request.kind)
    if (!kind) throw new Error(`This plugin defines no job kind ${request.kind}.`)
    const job = this.options.board.start({
      plugin: plugin.id,
      kind: request.kind,
      title: kind.title,
      input: request.input,
      ...(request.scope ? { scope: request.scope } : {}),
      startedBy: request.startedBy,
    })
    const wait = jobWaitMs(request.waitMs)
    return wait > 0 ? this.options.board.waitFor(job.id, wait) : job
  }

  async jobStatus(plugin: PluginRef, jobId: string, read?: AgentJobRead): Promise<AgentJobStatus> {
    let job = this.#ownJob(plugin, jobId)
    const wait = jobWaitMs(read?.waitMs)
    if (wait > 0 && !isFinishedJobState(job.state)) job = await this.options.board.waitFor(job.id, wait)
    const reader = read ? readerKey(read.reader) : undefined
    const log = read
      ? await this.options.board.readFor(job.id, reader, STATUS_LOG_BYTES, read.wholeLog === true)
      : { ...await this.options.board.readLog(job.id, STATUS_LOG_BYTES), since: false }
    // A read that waited answers with the record as it is now: it may have ended while the log was read.
    job = this.options.board.get(job.id) ?? job
    const artifacts = job.artifacts.map((reference) => this.options.store.get(artifactIdOf(reference) ?? ''))
      .filter((facts): facts is ArtifactFacts => facts !== undefined)
    if (read?.reader && reader !== undefined && isFinishedJobState(job.state)) this.#saw(job, read.reader)
    return { job, log: log.text, logTruncated: log.truncated, artifacts, ...(log.since ? { logSinceLastRead: true } : {}) }
  }

  #saw(job: PluginJob, reader: ScopeQuery): void {
    try {
      this.options.onAgentSaw?.(job, reader)
    } catch {
      // Bookkeeping: an answer is never refused for it.
    }
  }

  async listJobs(plugin: PluginRef): Promise<readonly PluginJob[]> {
    return this.options.board.list({ plugin: plugin.id })
  }

  async stopJob(plugin: PluginRef, jobId: string, agent?: ScopeQuery): Promise<boolean> {
    const job = this.#ownJob(plugin, jobId)
    const by = agent && readerKey(agent) !== undefined ? agent : undefined
    const stopped = by
      ? this.options.board.stop(job.id, 'Stopped by the agent.', 'agent')
      : this.options.board.stop(job.id, 'Stopped by the plugin.', 'plugin')
    if (stopped && by) this.#saw(this.options.board.get(job.id) ?? job, by)
    return stopped
  }

  async jobProgress(plugin: PluginRef, jobId: string, progress: PluginJobProgress): Promise<void> {
    const job = this.#ownJob(plugin, jobId)
    this.options.board.progress(job.id, progress)
  }

  async jobLog(plugin: PluginRef, jobId: string, line: string): Promise<void> {
    const job = this.#ownJob(plugin, jobId)
    this.options.board.log(job.id, typeof line === 'string' ? line : String(line))
  }

  async putArtifact(plugin: PluginRef, request: ArtifactPut, root?: string, reads?: string, noPlace?: string): Promise<ArtifactFacts> {
    const job = request.job === undefined ? undefined : this.#ownJob(plugin, request.job)
    if (job && isFinishedJobState(job.state)) throw new Error('That job has ended; an artifact is put while its job runs.')
    const project = job ? job.project : root
    const hasPath = typeof request.path === 'string'
    const hasBytes = request.bytes instanceof Uint8Array
    if (hasPath === hasBytes) throw new Error('Put an artifact from a `path` or from `bytes`, one of the two.')
    if (hasBytes && request.bytes!.byteLength > ARTIFACT_BYTES_LIMIT) throw new Error('Bytes are put up to 64 MB; write a larger file and put its path.')
    // A file is opened once, here, and copied from that handle: what is read is what was checked.
    const handle = hasBytes ? undefined : await this.#openReadable(plugin, request.path!, job, project, reads, noPlace)
    try {
      const commit = project ? await this.options.commitOf?.(project).catch(() => undefined) : undefined
      const facts = await this.options.store.put({
        plugin: plugin.id,
        ...(project ? { project } : {}),
        ...(job ? { job: job.id } : {}),
        name: request.name,
        ...(request.kind !== undefined ? { kind: request.kind } : {}),
        ...(request.mimeType !== undefined ? { mimeType: request.mimeType } : {}),
        ...(request.build !== undefined ? { build: request.build } : {}),
        ...(commit ? { commit } : {}),
        ...(request.retention !== undefined ? { retention: request.retention } : {}),
        source: handle ? { handle } : { bytes: request.bytes! },
      })
      if (job) this.options.board.addArtifact(job.id, facts.reference)
      return facts
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  /**
   * A file a plugin may hand over: one in the job's own folder, which the
   * host made for that job, or one it could read anyway: with
   * `workspace.read`, inside the project and inside the folder its reads are
   * held to, which for a subfolder opened in a larger checkout is that
   * subfolder. Both sides are resolved through the filesystem, so a link
   * cannot lead out.
   *
   * The file is opened without following a link at its end, and the path,
   * resolved again once it is open, must still name that same file inside the
   * same folder: a file swapped for a link between the check and the read is
   * refused, and one swapped after the open is not what gets read.
   */
  async #openReadable(plugin: PluginRef, path: string, job: PluginJob | undefined, project: string | undefined, reads: string | undefined, noPlace: string | undefined): Promise<FileHandle> {
    const workDir = job ? this.options.board.workDir(job.id) : undefined
    const base = workDir ?? reads
    const target = isAbsolute(path) ? path : base ? resolve(base, path) : null
    if (!target && noPlace === undefined) throw new PermissionDenied('workspace', 'a relative path needs a job or an open project')
    const inWorkDir = workDir !== undefined && target !== null && pathWithin(workDir, target)
    // Only the job's own folder is there to take a file from.
    if (!target || !inWorkDir && noPlace !== undefined) throw new NoPlace(noPlace!)
    if (!inWorkDir) {
      if (!plugin.permissions.workspace.read) {
        throw new PermissionDenied('workspace.read', 'this plugin cannot read the workspace; put the file in the job’s own folder, or put bytes')
      }
      if (!project || !reads || !pathWithin(project, target) || !pathWithin(reads, target)) {
        throw new PermissionDenied('workspace', `${path} is outside the project and outside the job’s own folder`)
      }
    }
    const root = inWorkDir ? workDir! : reads!
    const real = await realpath(target).catch(() => {
      throw new Error(`No file at ${path}.`)
    })
    // Without waiting: a pipe opened to be read holds the open until something writes to it.
    const handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'ELOOP' || error.code === 'EMLINK' ? changedUnderfoot(path) : new Error(`No file at ${path}.`)
    })
    try {
      const info = await handle.stat({ bigint: true })
      if (!info.isFile()) throw new Error(`${path} is not a file. Pack a folder into one file (a zip, say) first.`)
      const again = await realpath(target).catch(() => null)
      const named = again !== null && pathWithin(root, again) ? await stat(again, { bigint: true }).catch(() => null) : null
      if (!named || named.dev !== info.dev || named.ino !== info.ino) throw changedUnderfoot(path)
      return handle
    } catch (error) {
      await handle.close().catch(() => undefined)
      throw error
    }
  }

  async listArtifacts(plugin: PluginRef, filter: { readonly kind?: ArtifactKind; readonly job?: string } = {}): Promise<readonly ArtifactFacts[]> {
    return this.options.store.list({ plugin: plugin.id, ...(filter.kind ? { kind: filter.kind } : {}), ...(filter.job ? { job: filter.job } : {}) })
  }

  async openArtifact(plugin: PluginRef, reference: string, range: ArtifactRange = {}): Promise<Uint8Array> {
    const id = artifactIdOf(reference)
    const facts = id ? this.options.store.get(id) : undefined
    if (!facts || facts.plugin !== plugin.id) throw new Error(`No artifact ${String(reference)}.`)
    const length = range.length === undefined ? facts.size : range.length
    if (!Number.isSafeInteger(length) || length < 0) throw new Error('Read a length of zero or more bytes.')
    if (Math.min(length, facts.size) > OPEN_LIMIT) throw new Error('Read an artifact up to 32 MB at a time, with an offset and a length.')
    return this.options.store.read(facts.id, { ...(range.offset !== undefined ? { offset: range.offset } : {}), length })
  }
}

// ---------------------------------------------------------- the plugin's side

/** What a job's `run` is handed: its own id, its signal, and its ways of reporting. */
export interface JobHandle {
  readonly id: string
  /** Aborts when the person stops the job, or the desk shuts down. */
  readonly signal: AbortSignal
  /** A folder the host made for this job alone, removed when it ends. A file written here may be put as an artifact. */
  readonly workDir: string
  /** The project folder the job runs for, or null. */
  readonly project: string | null
  /** How far along it is: 0 to 1, or null for "working, unknown how far". */
  progress(fraction: number | null, message?: string): void
  log(line: string): void
  /** `ctx.artifacts`, with the artifact recorded as this job's. */
  readonly artifacts: { put(spec: ArtifactPutSpec): Promise<ArtifactFacts> }
}

export interface JobKindSpec {
  /** A declared action that a Flow must ask the host to decide before this job. */
  readonly flowAction?: string
  readonly title: string
  readonly description?: string
  /** The input's JSON Schema; the agent's start tool takes it as its own. */
  readonly inputSchema?: JsonSchema
  /**
   * How long an agent's start tool waits for the job to end, in milliseconds.
   * A job that ends in that time is answered in full, as `job_status` answers
   * it; one still going is answered with its id, as always. For work that is
   * usually quick and sometimes slow. None unless said; at most 20 000.
   */
  readonly waitMs?: number
  run(input: Record<string, unknown>, job: JobHandle): unknown
}

interface DefinedKind {
  readonly id: ContributionId
  readonly owner: RegisteredPlugin
  readonly spec: JobKindSpec
}

/**
 * The job a call runs in, so `ctx.artifacts.put` inside one is recorded as
 * that job's, and a job its code starts belongs to the same conversation and
 * project. The scope is the one the host admitted for the run, never one the
 * plugin named.
 */
const currentJob = new AsyncLocalStorage<{ readonly startedBy: PluginJobStarter; readonly id: string; readonly plugin: string; readonly scope: ScopeQuery }>()

/** Each kernel's wiring, by the runtime its proposals are given. */
const wirings = new WeakMap<HostRuntime, JobWiring>()

/** Ties a kernel's wiring to its runtime, where the `jobs` and `artifacts` proposals find it. */
export const attachJobWiring = (runtime: HostRuntime, wiring: JobWiring): void => {
  wirings.set(runtime, wiring)
}

const wiringOf = (runtime: HostRuntime): JobWiring => {
  const wiring = wirings.get(runtime)
  if (!wiring) throw new Error('Jobs and artifacts need a running host.')
  return wiring
}

/**
 * The kernel's part: the kinds defined in this process, the host's
 * `PluginWork`, and running a kind's code when the host says to.
 */
export class JobWiring {
  readonly kinds = new Map<string, DefinedKind>()
  readonly #statusTools = new Map<string, { count: number; dispose: () => void }>()
  work: PluginWork | null = null
  /**
   * The open project, as the host admits it for no conversation: what a job
   * started outside a person's or an agent's call names, so that it runs
   * there or not at all. The kernel sets it; none until then.
   */
  openProject: () => Promise<ScopeQuery | undefined> = async () => undefined

  static key(plugin: string, kind: string): string {
    return `${plugin}\u0000${kind}`
  }

  host(): PluginWork {
    if (!this.work) throw new Error('Jobs and artifacts need a running host.')
    return this.work
  }

  /** The two tools each plugin with jobs gets once, however many kinds it defines. */
  retainStatusTools(runtime: HostRuntime, owner: RegisteredPlugin): () => void {
    const key = String(owner.instanceId)
    const held = this.#statusTools.get(key)
    if (held) {
      held.count++
    } else {
      const added = statusTools(runtime, owner, this)
      this.#statusTools.set(key, { count: 1, dispose: () => added.forEach((entry) => entry.dispose()) })
    }
    return () => {
      const entry = this.#statusTools.get(key)
      if (!entry || --entry.count > 0) return
      this.#statusTools.delete(key)
      entry.dispose()
    }
  }

  /**
   * Runs a kind's code for a job the host started. `enter` runs the body in
   * the job's checkout and hands it the folder the plugin's reads are held
   * to there.
   */
  async run(request: JobRunRequest, signal: AbortSignal, enter: <T>(root: string | undefined, body: (reads: string | undefined) => T) => Promise<T>): Promise<unknown> {
    const key = JobWiring.key(request.plugin, request.kind)
    const defined = this.kinds.get(key)
    if (!defined) throw new Error(`The plugin no longer defines the job kind ${request.kind}.`)
    const ref = refOf(defined.owner)
    const work = this.host()
    const project = request.scope.workspaceRoot ?? null
    const quiet = (promise: Promise<unknown>): void => { promise.catch(() => undefined) }
    const handleFor = (reads: string | undefined): JobHandle => Object.freeze({
      id: request.jobId,
      signal,
      workDir: request.workDir,
      project,
      progress: (fraction: number | null, message?: string) => {
        quiet(work.jobProgress(ref, request.jobId, { fraction, ...(typeof message === 'string' ? { message } : {}) }))
      },
      log: (line: string) => { quiet(work.jobLog(ref, request.jobId, String(line))) },
      artifacts: Object.freeze({
        put: (spec: ArtifactPutSpec) => work.putArtifact(ref, { ...readPutSpec(spec), job: request.jobId }, project ?? undefined, reads, request.scope.noPlace),
      }),
    })
    const input = (typeof request.input === 'object' && request.input !== null ? request.input : {}) as Record<string, unknown>
    if (signal.aborted) throw new Error('Stopped before it started.')
    const running = { startedBy: request.startedBy, id: request.jobId, plugin: request.plugin, scope: request.scope }
    return enter(project ?? undefined, (reads) => {
      if (this.kinds.get(key) !== defined || (request.registrationId !== undefined && request.registrationId !== defined.id)) {
        throw new Error(`The job "${request.kind}" registration changed before it could run.`)
      }
      // What the job started and did not wait for ends with it, whether it was stopped or came to its own end.
      const over = new AbortController()
      const folder = { path: request.workDir, owner: defined.owner, running: () => !over.signal.aborted }
      return currentJob.run(running, () => inJobSignal(AbortSignal.any([signal, over.signal]), () => inJobFolder(folder, async () => {
        try {
          return await defined.spec.run(input, handleFor(reads))
        } finally {
          over.abort()
        }
      })))
    })
  }
}

/** A file that changed into something else while it was being handed over. */
const changedUnderfoot = (path: string): PermissionDenied =>
  new PermissionDenied('workspace', `${path} changed while it was being put, or is a link; put the file itself`)

const refOf = (owner: RegisteredPlugin): PluginRef => ({ id: pluginIdOf(String(owner.instanceId)), permissions: owner.permissions })

/** The starter the host records: who is calling, as the call's own provenance says. */
const starterNow = (): PluginJobStarter => {
  const actor = currentActor()
  return actor === 'agent' ? 'agent' : actor === 'human' ? 'person' : 'plugin'
}

/** The scope the host gave the call this runs in, or none: never one the plugin names. */
const trustedScope = (owner: RegisteredPlugin, claimed?: ScopeQuery): ScopeQuery | undefined => {
  try {
    return invocationScope(String(owner.instanceId), claimed).scope
  } catch {
    return undefined
  }
}

const readPutSpec = (spec: ArtifactPutSpec): ArtifactPutSpec => {
  if (typeof spec !== 'object' || spec === null) throw new Error('Put an artifact with { name, path } or { name, bytes }.')
  if (typeof spec.name !== 'string') throw new Error('Give the artifact a file name.')
  return {
    name: spec.name,
    ...(typeof spec.path === 'string' ? { path: spec.path } : {}),
    ...(spec.bytes instanceof Uint8Array ? { bytes: spec.bytes } : {}),
    ...(spec.kind !== undefined ? { kind: spec.kind } : {}),
    ...(spec.mimeType !== undefined ? { mimeType: spec.mimeType } : {}),
    ...(spec.build !== undefined ? { build: spec.build } : {}),
    ...(spec.retention !== undefined ? { retention: spec.retention } : {}),
  }
}

const text = (value: string): ToolResult => ({ ok: true, content: [{ type: 'text', text: value }] })

/** What an agent is told about an artifact: its reference and its facts, never its bytes. */
export const artifactForAgent = (facts: ArtifactFacts) => ({
  reference: facts.reference,
  name: facts.name,
  kind: facts.kind,
  mimeType: facts.mimeType,
  size: facts.size,
  sha256: facts.sha256,
  ...(facts.commit ? { commit: facts.commit } : {}),
  ...(facts.build ? { build: facts.build } : {}),
  createdAt: new Date(facts.createdAt).toISOString(),
})

/** A job as an agent reads it. */
export const jobForAgent = (status: AgentJobStatus) => ({
  job: status.job.id,
  kind: status.job.kind,
  title: status.job.title,
  state: status.job.state,
  ...(status.job.progress ? { progress: status.job.progress } : {}),
  ...(status.job.startedAt ? { startedAt: new Date(status.job.startedAt).toISOString() } : {}),
  ...(status.job.endedAt ? { endedAt: new Date(status.job.endedAt).toISOString() } : {}),
  ...(status.job.result !== undefined ? { result: status.job.result } : {}),
  ...(status.job.error ? { error: status.job.error } : {}),
  artifacts: status.artifacts.map(artifactForAgent),
  log: status.log,
  ...(status.logTruncated ? { logTruncated: true } : {}),
  // Said, so an empty log reads as "nothing new" rather than "nothing logged".
  ...(status.logSinceLastRead ? { logSince: 'your last read; pass wholeLog for the whole end' } : {}),
})

const statusTools = (runtime: HostRuntime, owner: RegisteredPlugin, wiring: JobWiring) => {
  const namespace = String(owner.instanceId)
  const ref = refOf(owner)
  const job = { type: 'string', description: 'The job id a start tool answered with.' }
  const jobOf = (args: unknown): string => {
    const value = (args as { job?: unknown } | null)?.job
    if (typeof value !== 'string') throw new Error('Name the job: { "job": "job_…" }.')
    return value
  }
  const base = {
    kind: 'tool' as const,
    owner: owner.instanceId,
    scope: GLOBAL_SCOPE,
    namespace,
    ...(owner.toolsDescription ? { namespaceDescription: owner.toolsDescription } : {}),
  }
  const limit = JOB_WAIT_LIMIT_MS / 1000
  return [
    runtime.store.add({
      ...base,
      name: 'job_status',
      title: 'Job status',
      description: `Reads one of this plugin’s background jobs: its state, progress, its log, its result, and the artifacts it made, by reference. The log is what is new since your last read of this job. Answers at once, or with wait, once the job ends or after that many seconds (at most ${limit}), with its state either way.`,
      inputSchema: {
        type: 'object',
        properties: {
          job,
          wait: { type: 'number', minimum: 0, maximum: limit, description: `Seconds to wait for the job to end before answering, at most ${limit}.` },
          wholeLog: { type: 'boolean', description: 'The end of the whole log, rather than what is new since your last read.' },
        },
        required: ['job'],
        additionalProperties: false,
      },
    }, {
      executor: async (args, scope) => {
        const given = (args ?? {}) as { wait?: unknown; wholeLog?: unknown }
        if (given.wait !== undefined && (typeof given.wait !== 'number' || !Number.isFinite(given.wait) || given.wait < 0)) throw new Error('wait is a number of seconds.')
        if (given.wholeLog !== undefined && typeof given.wholeLog !== 'boolean') throw new Error('wholeLog is true or false.')
        const reader = trustedScope(owner, scope)
        const status = await wiring.host().jobStatus(ref, jobOf(args), {
          ...(reader ? { reader } : {}),
          ...(typeof given.wait === 'number' ? { waitMs: given.wait * 1000 } : {}),
          ...(given.wholeLog === true ? { wholeLog: true } : {}),
        })
        return text(JSON.stringify(jobForAgent(status), null, 2))
      },
    }),
    runtime.store.add({
      ...base,
      name: 'job_stop',
      title: 'Stop job',
      description: 'Stops one of this plugin’s background jobs. A job that already ended is left as it is.',
      inputSchema: { type: 'object', properties: { job }, required: ['job'], additionalProperties: false },
    }, {
      executor: async (args, scope) => {
        const id = jobOf(args)
        const reader = trustedScope(owner, scope)
        const stopped = await wiring.host().stopJob(ref, id, reader)
        return text(stopped ? `Stopped ${id}.` : `${id} had already ended.`)
      },
    }),
  ]
}

/** What `ctx.jobs` offers a plugin that names the `jobs` proposal. */
export interface JobsApi {
  /**
   * Defines a kind of background job. An agent gets a `start_<kind>` tool
   * that answers with the job's id — at once, or after `waitMs` for a job
   * still going — and `job_status` and `job_stop` to follow it; a panel
   * button can start one too. Withdrawn by the function it returns, or when
   * the plugin stops.
   */
  define(kind: string, spec: JobKindSpec): () => void
  /** Starts one of this plugin's own kinds. Answers at once. */
  start(kind: string, input?: Record<string, unknown>): Promise<PluginJob>
  /** One of this plugin's jobs: its state, progress, the end of its log, its result and what it made. */
  status(jobId: string): Promise<PluginJobStatus>
  /** This plugin's jobs, newest first. */
  list(): Promise<readonly PluginJob[]>
  /** Stops one of this plugin's jobs; false when it had already ended. */
  stop(jobId: string): Promise<boolean>
}

/** What `ctx.artifacts` offers a plugin that names the `artifacts` proposal. */
export interface ArtifactsApi {
  /**
   * Keeps a file in the desk's artifact store and answers with its facts,
   * `reference` among them: what an agent is given and a panel block names.
   * Inside a job, the artifact is recorded as that job's.
   */
  put(spec: ArtifactPutSpec): Promise<ArtifactFacts>
  /** This plugin's artifacts, newest first. */
  list(filter?: { readonly kind?: ArtifactKind; readonly job?: string }): Promise<readonly ArtifactFacts[]>
  /** The bytes of one of this plugin's artifacts, or a range of them. */
  open(reference: string, range?: ArtifactRange): Promise<Uint8Array>
}

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * Background work that takes minutes, owned by the host: define a kind,
     * and an agent, a person or this plugin starts a job of it. Answers come
     * at once; the work goes on. Under the `jobs` proposal.
     */
    readonly jobs: JobsApi
    /**
     * Files this plugin made, kept by the desk outside the checkout. An agent
     * is given `artifact:<id>`, never the bytes. Under the `artifacts` proposal.
     */
    readonly artifacts: ArtifactsApi
  }
}

/** `ctx.jobs`, made for one plugin each time it starts. */
export class JobsService implements JobsApi {
  readonly #defined = new Set<() => void>()

  constructor(
    private readonly runtime: HostRuntime,
    private readonly owner: RegisteredPlugin,
    private readonly wiring: JobWiring,
  ) {}

  /** Withdraws every kind the plugin still defines: it has stopped. */
  static dispose(service: JobsService): void {
    for (const withdraw of [...service.#defined]) withdraw()
  }

  define(kind: string, spec: JobKindSpec): () => void {
    const owner = this.owner
    if (!isJobKindName(kind)) throw new Error('A job kind is a lowercase name of letters, digits and underscores, up to 40.')
    if (typeof spec?.run !== 'function') throw new Error('A job kind needs a `run(input, job)`.')
    if (typeof spec.title !== 'string' || !spec.title.trim()) throw new Error('A job kind needs a title.')
    const plugin = pluginIdOf(String(owner.instanceId))
    const key = JobWiring.key(plugin, kind)
    if (this.wiring.kinds.has(key)) throw new Error(`This plugin already defines the job kind ${kind}.`)
    if (spec.waitMs !== undefined && (typeof spec.waitMs !== 'number' || !Number.isFinite(spec.waitMs) || spec.waitMs < 0 || spec.waitMs > JOB_WAIT_LIMIT_MS)) {
      throw new Error(`A job kind waits from 0 to ${JOB_WAIT_LIMIT_MS} milliseconds.`)
    }
    const flowAction = spec.flowAction
    if (flowAction !== undefined && !owner.actionIds.has(flowAction)) {
      throw new Error('A job’s flowAction must name an action in the plugin manifest.')
    }
    const waitMs = jobWaitMs(spec.waitMs)
    const inputSchema: JsonSchema = spec.inputSchema ?? { type: 'object', properties: {} }
    const ref = refOf(owner)
    const wiring = this.wiring
    // A replacement (including in a restarted process) gets a fresh id even for an identical spec.
    const id = contributionId(`job:${randomUUID()}`)
    const defined = { id, owner, spec }
    wiring.kinds.set(key, defined)
    const contribution = this.runtime.store.add({
      kind: 'job',
      id,
      owner: owner.instanceId,
      scope: GLOBAL_SCOPE,
      name: kind,
      title: spec.title.trim().slice(0, 120),
      ...(flowAction ? { flowAction } : {}),
      ...(spec.description ? { description: spec.description } : {}),
      inputSchema,
    })
    const start = this.runtime.store.add({
      kind: 'tool',
      owner: owner.instanceId,
      scope: GLOBAL_SCOPE,
      namespace: String(owner.instanceId),
      ...(owner.toolsDescription ? { namespaceDescription: owner.toolsDescription } : {}),
      name: `start_${kind}`,
      title: `Start: ${spec.title.trim().slice(0, 100)}`,
      description: `${spec.description ? `${spec.description.trim()} ` : ''}Runs in the background: ${waitMs > 0 ? `answers in full if it ends within ${Math.ceil(waitMs / 1000)} seconds, otherwise` : 'answers at once'} with a job id, and the work goes on after this turn. When it ends, the desk adds a notice to this conversation. Follow it with job_status.`,
      inputSchema,
    }, {
      executor: async (args, scope) => {
        const trusted = trustedScope(owner, scope)
        const host = wiring.host()
        const job = await host.startJob(ref, {
          kind,
          input: args ?? {},
          ...(trusted ? { scope: trusted } : {}),
          startedBy: 'agent',
          ...(waitMs > 0 ? { waitMs } : {}),
        })
        // Over in the time it may wait: the whole answer now, as job_status gives it.
        if (isFinishedJobState(job.state)) {
          return text(JSON.stringify(jobForAgent(await host.jobStatus(ref, job.id, trusted ? { reader: trusted } : {})), null, 2))
        }
        return text(JSON.stringify({
          job: job.id,
          state: job.state,
          title: job.title,
          next: 'The job runs in the background. When it ends, the desk adds a notice to this conversation. To follow it now, call job_status with this id; pass wait to wait for its end.',
        }, null, 2))
      },
    })
    const releaseTools = this.wiring.retainStatusTools(this.runtime, owner)
    const withdraw = (): void => {
      if (!this.#defined.delete(withdraw)) return
      if (wiring.kinds.get(key) === defined) wiring.kinds.delete(key)
      contribution.dispose()
      start.dispose()
      releaseTools()
    }
    this.#defined.add(withdraw)
    return withdraw
  }

  start(kind: string, input: Record<string, unknown> = {}): Promise<PluginJob> {
    const running = currentJob.getStore()
    if (running?.startedBy === 'flow') return Promise.reject(new Error('Flow jobs must use declared Flow steps to start other jobs.'))
    const ref = refOf(this.owner)
    const host = this.wiring.host()
    const startedBy = starterNow()
    const started = (scope: ScopeQuery | undefined): Promise<PluginJob> =>
      host.startJob(ref, { kind, input, ...(scope ? { scope } : {}), startedBy })
    // A call's own scope first; inside this plugin's running job, whose call has ended, the job's; for a hook, and for what
    // a call left running, the conversation and the project of that call; outside all of them (its page's call, its own
    // background work), the open project and no conversation.
    const owner = String(this.owner.instanceId)
    const inJob = running?.plugin === ref.id && !liveInvocationScope(owner), begun = inJob ? undefined : begunBy(owner)
    let scope = inJob ? running.scope : begun?.scope ?? this.runtime.calledIn
    if (begun?.folder !== undefined) {
      try { scope = commandJobScope(begun.scope, begun.folder, this.runtime.openFolder) } catch (error) { return Promise.reject(error) }
    }
    return scope ? started(scope) : this.wiring.openProject().then(started)
  }

  status(jobId: string): Promise<PluginJobStatus> {
    return this.wiring.host().jobStatus(refOf(this.owner), jobId)
  }

  list(): Promise<readonly PluginJob[]> {
    return this.wiring.host().listJobs(refOf(this.owner))
  }

  stop(jobId: string): Promise<boolean> {
    return this.wiring.host().stopJob(refOf(this.owner), jobId)
  }
}

/** `ctx.artifacts`, made for one plugin each time it starts. */
export class ArtifactsService implements ArtifactsApi {
  constructor(
    private readonly runtime: HostRuntime,
    private readonly owner: RegisteredPlugin,
    private readonly wiring: JobWiring,
  ) {}

  put(spec: ArtifactPutSpec): Promise<ArtifactFacts> {
    const job = currentJob.getStore()?.id
    // The call's own workspace: where it runs, and the folder its reads are held to.
    const { noPlace } = this.runtime, root = noPlace === undefined ? this.runtime.workspace.root ?? undefined : undefined
    return this.wiring.host().putArtifact(refOf(this.owner), { ...readPutSpec(spec), ...(job ? { job } : {}) }, root, root, noPlace)
  }

  list(filter: { readonly kind?: ArtifactKind; readonly job?: string } = {}): Promise<readonly ArtifactFacts[]> {
    return this.wiring.host().listArtifacts(refOf(this.owner), filter)
  }

  open(reference: string, range: ArtifactRange = {}): Promise<Uint8Array> {
    return this.wiring.host().openArtifact(refOf(this.owner), reference, range)
  }
}

defineProposal(JOBS_PROPOSAL, 'Background jobs a plugin defines and agents, people and the plugin start: ctx.jobs.', (scope) => {
  const service = new JobsService(scope.runtime, scope.registered, wiringOf(scope.runtime))
  scope.onDispose(() => { JobsService.dispose(service) })
  return service
})

defineProposal(ARTIFACTS_PROPOSAL, 'Files a plugin keeps on the desk, outside the checkout, by reference: ctx.artifacts.', (scope) =>
  new ArtifactsService(scope.runtime, scope.registered, wiringOf(scope.runtime)))

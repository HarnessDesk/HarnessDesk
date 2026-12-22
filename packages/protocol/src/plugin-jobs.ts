/**
 * Plugin jobs and the artifacts they make.
 *
 * A job is plugin work that takes minutes — archiving a build, rendering a
 * video, exporting a set of screenshots — and so cannot be a tool call, which
 * holds the agent's turn and has a deadline. The plugin defines a kind of job;
 * an agent, a person or a Flow starts one; the host owns the record: its id,
 * its state, its progress, its log, its result and its timestamps. A job
 * outlives the turn and the conversation that started it, and a desk that
 * restarts while one runs says so, rather than leaving it "running" forever.
 *
 * An artifact is a file a plugin made and wants kept: kept by the desk, in its
 * own data directory, never in the checkout. An agent is told about one by
 * reference (`artifact:<id>`) and by its facts, never by its bytes. The bytes
 * reach the desk's own window over its token-gated channel and nowhere else.
 */

/**
 * Where a job is in its life. `interrupted` is its own state: the desk
 * stopped while the job ran, nobody decided it, and a reader must be able to
 * tell that apart from a job that failed on its own or one a person stopped.
 */
export type PluginJobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

/** Who asked for the job. A Flow step is its own kind of asker (`startedBy: 'flow'`). */
export type PluginJobStarter = 'agent' | 'person' | 'plugin' | 'flow'

export const isFinishedJobState = (state: PluginJobState): boolean =>
  state === 'succeeded' || state === 'failed' || state === 'cancelled' || state === 'interrupted'

export interface PluginJobProgress {
  /** 0 to 1, or null when the plugin can say what it is doing but not how far along it is. */
  readonly fraction: number | null
  readonly message?: string
}

export interface PluginJob {
  /** Assigned by the host only. The operation is stable across replay. */
  readonly flow?: import('./flow-steps.js').FlowStepIdentity
  /** `job_` and a random id; the handle every reader and Stop uses. */
  readonly id: string
  /** The manifest id of the plugin that defined the kind. */
  readonly plugin: string
  /** The kind, as the plugin defined it. */
  readonly kind: string
  /** The kind's title, for a person. */
  readonly title: string
  readonly state: PluginJobState
  readonly progress?: PluginJobProgress
  /** The project folder the job ran for, when it had one. */
  readonly project?: string
  /** The conversation that started it, whose details show its card. */
  readonly conversation?: { readonly runtime: string; readonly sessionId: string }
  readonly startedBy: PluginJobStarter
  /** Epoch milliseconds. */
  readonly createdAt: number
  readonly startedAt?: number
  readonly endedAt?: number
  /** What `run` returned: JSON, at most 64 KB of it. */
  readonly result?: unknown
  /** Why it failed, or why it was interrupted or cancelled. */
  readonly error?: string
  /** The artifacts it made, as references. */
  readonly artifacts: readonly string[]
}

export const isPluginJobId = (value: unknown): value is string =>
  typeof value === 'string' && /^job_[a-f0-9]{8,32}$/.test(value)

/** JSON.parse can produce infinite numbers. Do not let stringify silently change those to null. */
export function validJobResult(result: unknown): boolean {
  if (result === undefined) return true
  try {
    const encoded = JSON.stringify(result, (_key, value: unknown) => {
      if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value) ||
        (typeof value === 'object' && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null))) return value
      throw new Error('Invalid JSON job result.')
    })
    return new TextEncoder().encode(encoded).length <= 64 * 1024
  } catch { return false }
}

/** Both the job store and the recovering Flow check the durable association before using its output. */
export function validFlowJob(job: PluginJob): boolean {
  const flow = job.flow
  if (!flow || flow.kind !== 'job' || typeof flow.run !== 'string' || !flow.run || typeof flow.role !== 'string' || !flow.role ||
    !Number.isSafeInteger(flow.card) || flow.card < 1 || typeof flow.operation !== 'string') return false
  const prefix = flow.run + ':', suffix = ':' + flow.role + ':1'
  const round = flow.operation.slice(prefix.length, -suffix.length)
  if (!flow.operation.startsWith(prefix) || !flow.operation.endsWith(suffix) || !/^[1-9][0-9]*$/.test(round)) return false
  return job.startedBy === 'flow' && isPluginJobId(job.id) && typeof job.project === 'string' && !!job.project &&
    typeof job.plugin === 'string' && !!job.plugin && typeof job.kind === 'string' && !!job.kind && typeof job.title === 'string' &&
    Number.isFinite(job.createdAt) && (job.startedAt === undefined || Number.isFinite(job.startedAt)) &&
    (isFinishedJobState(job.state) ? job.endedAt !== undefined && Number.isFinite(job.endedAt) && job.endedAt >= 0 : (job.state === 'queued' || job.state === 'running') && job.endedAt === undefined) &&
    (job.error === undefined || typeof job.error === 'string') && validJobResult(job.result) &&
    Array.isArray(job.artifacts) && job.artifacts.every(reference => artifactIdOf(reference) !== null)
}

/** A job with the tail of its log, as a status read returns it. */
export interface PluginJobStatus {
  readonly job: PluginJob
  readonly log: string
  /** True when `log` is the end of something longer. */
  readonly logTruncated: boolean
  readonly artifacts: readonly ArtifactFacts[]
}

// ------------------------------------------------------------------ artifacts

export type ArtifactKind = 'image' | 'video' | 'audio' | 'archive' | 'document' | 'other'

export const ARTIFACT_KINDS: readonly ArtifactKind[] = ['image', 'video', 'audio', 'archive', 'document', 'other']

/**
 * How long an artifact is kept. `keep` holds the newest N of one kind from one
 * plugin in one project; `days` holds each for that many days. The default is
 * `{ keep: 10 }`.
 */
export type ArtifactRetention = { readonly keep: number } | { readonly days: number }

export const DEFAULT_ARTIFACT_RETENTION: ArtifactRetention = { keep: 10 }

export interface ArtifactFacts {
  readonly id: string
  /** `artifact:<id>` — what an agent is given, and what a panel block names. */
  readonly reference: string
  readonly kind: ArtifactKind
  readonly name: string
  readonly mimeType: string
  /** Bytes. */
  readonly size: number
  /** Hex SHA-256 of the content. */
  readonly sha256: string
  /** The manifest id of the plugin that put it. */
  readonly plugin: string
  readonly project?: string
  /** The job that made it, when one did. */
  readonly job?: string
  /** The commit checked out in the project when it was put, when it is a Git checkout. */
  readonly commit?: string
  /** A build number or name, when the plugin gave one. */
  readonly build?: string
  readonly createdAt: number
  readonly retention: ArtifactRetention
}

const ARTIFACT_ID = /^[A-Za-z0-9_-]{6,64}$/

export const artifactReference = (id: string): string => `artifact:${id}`

/** The id an `artifact:<id>` reference names, or null for anything else. */
export const artifactIdOf = (reference: unknown): string | null => {
  if (typeof reference !== 'string' || !reference.startsWith('artifact:')) return null
  const id = reference.slice('artifact:'.length)
  return ARTIFACT_ID.test(id) ? id : null
}

/** A job kind's name: what its start tool is called after, so it is held to a tool name's spelling. */
export const isJobKindName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(value)

/**
 * The plugin a contribution's owner names: an instance id is the plugin's id,
 * then `#` and which copy of it runs. Jobs and artifacts belong to the plugin,
 * so a reinstall or a restart keeps them.
 */
export const pluginIdOfOwner = (owner: string): string => {
  const hash = owner.indexOf('#')
  return hash < 0 ? owner : owner.slice(0, hash)
}

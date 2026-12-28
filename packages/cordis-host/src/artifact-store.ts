import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile, type FileHandle } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'

import {
  ARTIFACT_KINDS,
  artifactReference,
  DEFAULT_ARTIFACT_RETENTION,
  type ArtifactFacts,
  type ArtifactKind,
  type ArtifactRetention,
} from '@harnessdesk/protocol'

/**
 * Where the files plugins make are kept: the desk's data directory, one
 * folder per project, never the checkout.
 *
 * A project's folder holds its record (`artifacts.json`) and the bytes
 * (`blobs/<sha256>`), stored once however many artifacts share them. Each
 * artifact keeps its facts: kind, name, size, hash, the plugin and job that
 * made it, the commit the project was at, a build when the plugin named one,
 * when it was made, and how long it is kept.
 *
 * Retention is per artifact, decided when it is put: the newest N of one kind
 * from one plugin in one project (`{ keep }`, 10 unless the plugin says), or
 * a number of days (`{ days }`). `cleanup` applies it, and runs after every
 * put for that group and over everything when the desk starts. A blob no
 * record names is removed with the last record that named it.
 *
 * A record that is there but cannot be read is not an empty project: its
 * folder is marked damaged, the record is copied aside as
 * `artifacts.json.damaged-<time>` before anything writes over it, and no blob
 * in that folder is ever removed while a copy like that is there. Only a
 * missing record means an empty project.
 *
 * The store reads and copies whatever it is handed. Who may hand it what —
 * a plugin's grants, the job's own folder — is `PluginWork`'s to decide.
 */

export interface ArtifactPutRequest {
  readonly plugin: string
  readonly project?: string
  readonly job?: string
  readonly name: string
  readonly kind?: ArtifactKind
  readonly mimeType?: string
  readonly build?: string
  readonly commit?: string
  readonly retention?: ArtifactRetention
  /** Bytes, or a file already open: the store reads from the start of it and leaves closing it to the caller. */
  readonly source: { readonly handle: FileHandle } | { readonly bytes: Uint8Array }
}

export interface ArtifactStoreOptions {
  readonly pinned?: (job: string) => boolean
  readonly cleanupReady?: () => boolean
  readonly directory: string
  readonly now?: () => number
  /** The largest artifact kept, in bytes. 4 GiB unless the host says. */
  readonly maxBytes?: number
  /** Told of a project folder whose record could not be read, and where the record was copied, if it could be. */
  readonly onDamaged?: (report: { readonly folder: string; readonly reason: string; readonly saved?: string }) => void
}

/** The prefix of a damaged record's copy; while one is in a folder, nothing there is swept. */
const DAMAGED_PREFIX = 'artifacts.json.damaged-'

const FILE_VERSION = 1
const MAX_KEEP = 500
const MAX_DAYS = 3650
const DAY_MS = 24 * 60 * 60 * 1000

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.heic': 'image/heic',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac', '.ogg': 'audio/ogg',
  '.zip': 'application/zip', '.gz': 'application/gzip', '.tgz': 'application/gzip', '.tar': 'application/x-tar',
  '.ipa': 'application/octet-stream', '.apk': 'application/vnd.android.package-archive', '.aab': 'application/octet-stream',
  '.xcarchive': 'application/octet-stream', '.dmg': 'application/x-apple-diskimage',
  '.pdf': 'application/pdf', '.md': 'text/markdown', '.txt': 'text/plain', '.json': 'application/json',
  '.csv': 'text/csv', '.html': 'text/html',
}

const ARCHIVE_EXTENSIONS = new Set(['.zip', '.gz', '.tgz', '.tar', '.ipa', '.apk', '.aab', '.xcarchive', '.dmg'])

/** A media type from a name, for a plugin that did not say. */
export const artifactMimeType = (name: string): string =>
  MIME_BY_EXTENSION[extname(name).toLowerCase()] ?? 'application/octet-stream'

/** The kind a media type and name suggest, for a plugin that did not say. */
export const artifactKindOf = (name: string, mimeType: string): ArtifactKind => {
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('video/')) return 'video'
  if (mimeType.startsWith('audio/')) return 'audio'
  if (ARCHIVE_EXTENSIONS.has(extname(name).toLowerCase())) return 'archive'
  if (mimeType === 'application/pdf' || mimeType.startsWith('text/') || mimeType === 'application/json') return 'document'
  return 'other'
}

/** A retention the store will honour, or the default. Refuses nonsense rather than guessing. */
export const readRetention = (value: unknown): ArtifactRetention => {
  if (value === undefined || value === null) return DEFAULT_ARTIFACT_RETENTION
  const record = value as { keep?: unknown; days?: unknown }
  if (typeof value === 'object' && Number.isSafeInteger(record.keep) && (record.keep as number) >= 1 && (record.keep as number) <= MAX_KEEP && record.days === undefined) {
    return { keep: record.keep as number }
  }
  if (typeof value === 'object' && Number.isSafeInteger(record.days) && (record.days as number) >= 1 && (record.days as number) <= MAX_DAYS && record.keep === undefined) {
    return { days: record.days as number }
  }
  throw new Error(`Retention is { keep: 1 to ${MAX_KEEP} } or { days: 1 to ${MAX_DAYS} }.`)
}

/** A file name a person reads: no folders, no control characters, at most 200 characters. */
const plainName = (name: string): string =>
  // eslint-disable-next-line no-control-regex
  name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/]/g, '_').trim().slice(0, 200)

interface Project {
  readonly key: string
  readonly folder: string
  readonly artifacts: Map<string, ArtifactFacts>
  /** Why this folder's record could not be trusted; a damaged folder is never swept. */
  damaged?: string
  /** Its record could neither be read nor copied, so nothing is written over it. */
  unkept?: boolean
}

export class ArtifactStore {
  readonly #options: ArtifactStoreOptions
  readonly #projects = new Map<string, Project>()
  #serial: Promise<unknown> = Promise.resolve()
  #loaded: Promise<void> | null = null

  constructor(options: ArtifactStoreOptions) {
    this.#options = options
  }

  get #now(): number { return this.#options.now?.() ?? Date.now() }

  /** The folder a project's artifacts live in, named for its path's hash so no path is spelled on disk. */
  static projectKey(project: string | undefined): string {
    return project ? createHash('sha256').update(project).digest('hex').slice(0, 16) : 'desk'
  }

  /** Reads every project's record. Idempotent. */
  load(): Promise<void> {
    this.#loaded ??= (async () => {
      await mkdir(this.#options.directory, { recursive: true })
      for (const entry of await readdir(this.#options.directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^(?:[a-f0-9]{16}|desk)$/.test(entry.name)) continue
        await this.#read(this.#project(entry.name))
      }
    })()
    return this.#loaded
  }

  /** Reads one project's record. Anything but a missing or whole, readable record marks the project damaged. */
  async #read(project: Project): Promise<void> {
    const file = join(project.folder, 'artifacts.json')
    let problem: string | undefined
    try {
      const stored = JSON.parse(await readFile(file, 'utf8')) as unknown
      const record = typeof stored === 'object' && stored !== null ? stored as { version?: unknown; artifacts?: unknown } : null
      if (!record || !Array.isArray(record.artifacts)) problem = 'The record has no list of artifacts.'
      else if (typeof record.version === 'number' && record.version > FILE_VERSION) problem = 'A newer HarnessDesk wrote the record.'
      for (const raw of record && Array.isArray(record.artifacts) ? record.artifacts : []) {
        const facts = readStoredFacts(raw)
        if (facts) project.artifacts.set(facts.id, facts)
        else problem ??= 'The record names an artifact this HarnessDesk cannot read.'
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') problem = error instanceof SyntaxError ? 'The record is not whole.' : `The record could not be read (${(error as NodeJS.ErrnoException).code ?? 'error'}).`
    }
    if (problem !== undefined) {
      project.damaged = problem
      const saved = join(project.folder, `${DAMAGED_PREFIX}${this.#now}`)
      const copied = await copyFile(file, saved).then(() => true, () => false)
      if (!copied) project.unkept = true
      this.#tell({ folder: project.folder, reason: problem, ...(copied ? { saved } : {}) })
      return
    }
    // A record copied aside earlier keeps the folder from being swept until someone has looked at it.
    const entries = await readdir(project.folder).catch(() => [] as string[])
    if (entries.some((name) => name.startsWith(DAMAGED_PREFIX))) project.damaged = 'An earlier record of this folder could not be read; its copy is still here.'
  }

  #tell(report: { readonly folder: string; readonly reason: string; readonly saved?: string }): void {
    try {
      this.#options.onDamaged?.(report)
    } catch {
      // Telling is not keeping: the folder stays unswept whatever a listener does.
    }
  }

  #project(key: string): Project {
    let project = this.#projects.get(key)
    if (!project) {
      project = { key, folder: join(this.#options.directory, key), artifacts: new Map() }
      this.#projects.set(key, project)
    }
    return project
  }

  /** One at a time: two puts racing on one record would lose one of them. */
  #serially<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#serial.then(work, work)
    this.#serial = next.then(() => undefined, () => undefined)
    return next
  }

  async put(request: ArtifactPutRequest): Promise<ArtifactFacts> {
    await this.load()
    const name = plainName(request.name)
    if (!name) throw new Error('Give the artifact a file name.')
    const mimeType = typeof request.mimeType === 'string' && /^[a-z]+\/[a-z0-9.+-]+$/i.test(request.mimeType)
      ? request.mimeType.toLowerCase() : artifactMimeType(name)
    if (request.kind !== undefined && !ARTIFACT_KINDS.includes(request.kind)) throw new Error(`An artifact's kind is one of ${ARTIFACT_KINDS.join(', ')}.`)
    const kind = request.kind ?? artifactKindOf(name, mimeType)
    const retention = readRetention(request.retention)
    const build = typeof request.build === 'string' ? plainName(request.build).slice(0, 80) : undefined
    const project = this.#project(ArtifactStore.projectKey(request.project))
    const blobs = join(project.folder, 'blobs')
    await mkdir(blobs, { recursive: true })
    const limit = this.#options.maxBytes ?? 4 * 1024 ** 3
    const temporary = join(blobs, `.incoming-${randomUUID()}`)
    let sha256: string
    let size: number
    try {
      if ('bytes' in request.source) {
        const bytes = request.source.bytes
        if (bytes.byteLength > limit) throw new Error(`An artifact may be at most ${formatBytes(limit)}.`)
        sha256 = createHash('sha256').update(bytes).digest('hex')
        size = bytes.byteLength
        await writeFile(temporary, bytes)
      } else {
        const hash = createHash('sha256')
        let seen = 0
        await pipeline(
          request.source.handle.createReadStream({ start: 0, autoClose: false }),
          new Transform({
            transform(chunk: Buffer, _encoding, done) {
              seen += chunk.length
              if (seen > limit) { done(new Error(`An artifact may be at most ${formatBytes(limit)}.`)); return }
              hash.update(chunk)
              done(null, chunk)
            },
          }),
          createWriteStream(temporary),
        )
        sha256 = hash.digest('hex')
        size = seen
      }
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
    const id = `art_${randomUUID().replace(/-/g, '').slice(0, 20)}`
    const facts: ArtifactFacts = {
      id,
      reference: artifactReference(id),
      kind,
      name,
      mimeType,
      size,
      sha256,
      plugin: request.plugin,
      ...(request.project ? { project: request.project } : {}),
      ...(request.job ? { job: request.job } : {}),
      ...(request.commit && /^[0-9a-f]{7,64}$/.test(request.commit) ? { commit: request.commit } : {}),
      ...(build ? { build } : {}),
      createdAt: this.#now,
      retention,
    }
    // The bytes take their name and the record names them in one turn of the
    // queue a cleanup also waits in, so no sweep sees the one without the other.
    await this.#serially(async () => {
      try {
        this.#refuseUnkept(project)
        await rename(temporary, join(blobs, sha256))
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined)
        throw error
      }
      project.artifacts.set(id, facts)
      await this.#write(project)
    })
    await this.cleanup({ project: project.key, plugin: facts.plugin, kind: facts.kind })
    return project.artifacts.get(id) ?? facts
  }

  get(id: string): ArtifactFacts | undefined {
    for (const project of this.#projects.values()) {
      const found = project.artifacts.get(id)
      if (found) return found
    }
    return undefined
  }

  /** Newest first. */
  list(filter: { readonly plugin?: string; readonly project?: string; readonly kind?: ArtifactKind; readonly job?: string } = {}): ArtifactFacts[] {
    const projects = filter.project === undefined ? [...this.#projects.values()] : [this.#projects.get(ArtifactStore.projectKey(filter.project))].filter((entry): entry is Project => entry !== undefined)
    return newestFirst(projects.flatMap((project) => [...project.artifacts.values()])
      .filter((facts) => filter.plugin === undefined || facts.plugin === filter.plugin)
      .filter((facts) => filter.kind === undefined || facts.kind === filter.kind)
      .filter((facts) => filter.job === undefined || facts.job === filter.job))
  }

  /** Bytes of an artifact, all of them or a range. */
  async read(id: string, range: { readonly offset?: number; readonly length?: number } = {}): Promise<Uint8Array> {
    const facts = this.get(id)
    if (!facts) throw new Error(`No artifact ${id}.`)
    const offset = Math.max(0, Math.trunc(range.offset ?? 0))
    const length = Math.max(0, Math.min(Math.trunc(range.length ?? facts.size), facts.size - offset))
    const handle = await open(join(this.#options.directory, ArtifactStore.projectKey(facts.project), 'blobs', facts.sha256), 'r')
    try {
      const buffer = Buffer.alloc(length)
      if (length > 0) await handle.read(buffer, 0, length, offset)
      return buffer
    } finally {
      await handle.close()
    }
  }

  /**
   * Applies retention: to one group after a put, or to everything. Answers
   * with how many artifacts were removed.
   */
  cleanup(group?: { readonly project: string; readonly plugin: string; readonly kind: ArtifactKind }): Promise<number> {
    return this.#serially(async () => {
      await this.load()
      if (this.#options.cleanupReady?.() === false) return 0
      let removed = 0
      const now = this.#now
      const projects = group ? [this.#projects.get(group.project)].filter((entry): entry is Project => entry !== undefined) : [...this.#projects.values()]
      for (const project of projects) {
        const groups = new Map<string, ArtifactFacts[]>()
        for (const facts of project.artifacts.values()) {
          if (group && (facts.plugin !== group.plugin || facts.kind !== group.kind)) continue
          const key = JSON.stringify([facts.plugin, facts.kind])
          const list = groups.get(key) ?? []
          list.push(facts)
          groups.set(key, list)
        }
        const gone: ArtifactFacts[] = []
        for (const list of groups.values()) {
          newestFirst(list).forEach((facts, index) => {
            const expired = 'days' in facts.retention ? now - facts.createdAt > facts.retention.days * DAY_MS : index >= facts.retention.keep
            if (expired && !(facts.job && this.#options.pinned?.(facts.job))) gone.push(facts)
          })
        }
        for (const facts of gone) project.artifacts.delete(facts.id)
        removed += gone.length
        if (gone.length > 0 || !group) {
          if (gone.length > 0) await this.#write(project)
          await this.#sweep(project)
        }
      }
      return removed
    })
  }

  /** Removes blobs no record names, and leftovers of a put that never finished. Never in a damaged folder. */
  async #sweep(project: Project): Promise<void> {
    if (project.damaged !== undefined) return
    const named = new Set([...project.artifacts.values()].map((facts) => facts.sha256))
    let entries: string[]
    try {
      entries = await readdir(join(project.folder, 'blobs'))
    } catch {
      return
    }
    for (const entry of entries) {
      if (named.has(entry)) continue
      const path = join(project.folder, 'blobs', entry)
      // An incoming file younger than an hour may be a put in flight.
      if (entry.startsWith('.incoming-')) {
        const info = await stat(path).catch(() => null)
        if (info && this.#now - info.mtimeMs < 60 * 60 * 1000) continue
      }
      await rm(path, { force: true }).catch(() => undefined)
    }
  }

  #refuseUnkept(project: Project): void {
    if (project.unkept) throw new Error(`The list of what was kept here could not be read or copied, so it was left as it is. Give your user access to ${join(project.folder, 'artifacts.json')}, then start HarnessDesk again.`)
  }

  async #write(project: Project): Promise<void> {
    this.#refuseUnkept(project)
    await mkdir(project.folder, { recursive: true })
    const file = join(project.folder, 'artifacts.json')
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify({ version: FILE_VERSION, artifacts: [...project.artifacts.values()] }), { flush: true })
    await rename(temporary, file)
  }
}

/**
 * Newest first, from a list in the order its artifacts were kept. Two kept in
 * the same millisecond stay in the order they were kept, the later first: the
 * record holds them in that order, on disk and after a restart, so retention
 * never removes the one a put is about to answer with.
 */
const newestFirst = (kept: readonly ArtifactFacts[]): ArtifactFacts[] =>
  [...kept].reverse().sort((left, right) => right.createdAt - left.createdAt)

const formatBytes = (bytes: number): string =>
  bytes >= 1024 ** 3 ? `${Math.round(bytes / 1024 ** 3)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`

const readStoredFacts = (raw: unknown): ArtifactFacts | null => {
  if (typeof raw !== 'object' || raw === null) return null
  const facts = raw as Record<string, unknown>
  if (typeof facts['id'] !== 'string' || !/^art_[a-f0-9]{8,32}$/.test(facts['id'])) return null
  if (typeof facts['sha256'] !== 'string' || !/^[a-f0-9]{64}$/.test(facts['sha256'])) return null
  if (typeof facts['plugin'] !== 'string' || typeof facts['name'] !== 'string' || typeof facts['size'] !== 'number') return null
  if (typeof facts['kind'] !== 'string' || !ARTIFACT_KINDS.includes(facts['kind'] as ArtifactKind)) return null
  if (typeof facts['createdAt'] !== 'number') return null
  let retention: ArtifactRetention
  try {
    retention = readRetention(facts['retention'])
  } catch {
    retention = DEFAULT_ARTIFACT_RETENTION
  }
  return { ...(facts as unknown as ArtifactFacts), reference: artifactReference(facts['id']), retention }
}

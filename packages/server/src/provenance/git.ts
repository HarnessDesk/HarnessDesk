import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, rmSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { devNull } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'

import { HARDENED_GIT_CONFIG } from '../git-hardening.js'
import type { FilePatch, Patch } from './model.js'

export interface RepoHandle {
  readonly project: string
  readonly commonDir: string
  readonly objectDir: string
  readonly viewDir: string
  readonly checkouts: ReadonlyMap<string, string>
  readonly objectFormat: 'sha1' | 'sha256'
}

export interface RefSnapshot {
  readonly refs: ReadonlyMap<string, string>
  readonly heads: ReadonlyMap<string, string | null>
  readonly takenAt: number
}

export interface CommitObject {
  /** Commit clock for the passive history horizon; never attribution proof. */
  readonly committedAt?: number | null
  readonly sha: string
  readonly tree: string
  readonly parents: readonly string[]
}

export interface ReflogMove {
  readonly id: string
  readonly ref: string
  readonly checkout: string | null
  readonly before: string | null
  readonly after: string | null
  readonly recordedAt: number | null
}

export interface LogCursor {
  readonly fileId: string
  readonly offset: number
  readonly tailHash: string
}

export interface ReflogPage {
  readonly moves: readonly ReflogMove[]
  readonly cursors: ReadonlyMap<string, LogCursor>
  readonly gaps: readonly string[]
  readonly more: boolean
}

/** The process boundary every Git read goes through. */
export type ChildRunner = typeof runChild

/** What a caller may change about how a reader works. The host never sets any of it. */
export interface ReaderOptions {
  /** Starts each Git process. Tests count and shape the processes a read starts through this. */
  readonly run?: ChildRunner
  /** Told each time the repository's metadata is checked. Tests count the checks through this. */
  readonly validated?: () => void
}

export interface GitReader {
  snapshot(signal: AbortSignal): Promise<RefSnapshot>
  reflogs(cursors: ReadonlyMap<string, LogCursor>, signal: AbortSignal): Promise<ReflogPage>
  commit(sha: string, signal: AbortSignal): Promise<CommitObject | null>
  /** Bounded clock-only batches; scripted readers may omit this optimization. */
  commitTimes?(shas: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, number | null>>
  kinds(shas: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, string | null>>
  patch(from: string | null, to: string, signal: AbortSignal): Promise<Patch>
  files(from: string | null, to: string, signal: AbortSignal): Promise<readonly FilePatch[]>
  ancestors(tips: readonly string[], known: ReadonlySet<string>, limit: number, signal: AbortSignal): Promise<readonly string[]>
  batch<T>(signal: AbortSignal, work: (reader: GitReader) => Promise<T>): Promise<T>
  close(): Promise<void>
}

const OUTPUT_LIMIT = 8 * 1024 * 1024
const LOG_LIMIT = 2 * 1024 * 1024
const REF_LIMIT = 50_000
const hash = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex')
function fail(reason: string): never {
  throw new Error(reason)
}
const aborted = (signal: AbortSignal): void => {
  if (signal.aborted) fail('capture-aborted')
}
const missing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === 'ENOENT'
const inside = (root: string, path: string): boolean => {
  const part = relative(root, path)
  return part === '' || (!part.startsWith(`..${sep}`) && part !== '..' && !part.startsWith(sep))
}

export const oid = (value: string): string => {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) fail('Expected a full object id.')
  return value
}

/** Resolve a recorded working directory to its admitted checkout root, if any. */
export const checkoutRoot = async (handle: RepoHandle, cwd: string): Promise<string | null> => {
  if (!isAbsolute(cwd)) return null
  try {
    const resolved = await realpath(cwd)
    if (!(await lstat(resolved)).isDirectory()) return null
    return [...handle.checkouts.keys()]
      .sort((left, right) => right.length - left.length)
      .find((root) => inside(root, resolved)) ?? null
  } catch {
    return null
  }
}

/** A name is a map key. No name read here is passed to join or to a shell. */
const refName = (value: string): boolean =>
  value.startsWith('refs/') && !/[\x00-\x20\x7f~^:?*\[\\]/.test(value) &&
  !value.includes('..') && !value.includes('@{') &&
  value.split('/').every((part) => !!part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock'))

const utf8 = (bytes: Buffer): string => {
  const value = bytes.toString('utf8')
  if (!Buffer.from(value, 'utf8').equals(bytes)) fail('unsupported-path')
  return value
}

/** Two children across all readers; waiting cancellation never starts a child. */
let activeChildren = 0
const childWaiters = new Set<() => void>()
const childSlot = async (signal: AbortSignal): Promise<() => void> => {
  while (activeChildren >= 2) {
    aborted(signal)
    await new Promise<void>((resolve) => {
      const wake = () => {
        childWaiters.delete(wake)
        signal.removeEventListener('abort', wake)
        resolve()
      }
      childWaiters.add(wake)
      signal.addEventListener('abort', wake, { once: true })
      if (signal.aborted) wake()
    })
  }
  aborted(signal)
  activeChildren += 1
  return () => {
    activeChildren -= 1
    for (const wake of [...childWaiters]) wake()
  }
}

/** Internal process boundary, exposed to these tests; never a wire operation. */
export const runChild = async (
  executable: string,
  args: readonly string[],
  options: {
    signal: AbortSignal
    env?: NodeJS.ProcessEnv
    input?: Buffer
    timeoutMs?: number
    stdoutLimit?: number
    started?: () => void
    stopped?: () => void
  },
): Promise<Buffer> => {
  const release = await childSlot(options.signal)
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(executable, [...args], {
        shell: false,
        windowsHide: true,
        env: options.env ?? { PATH: process.env.PATH },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      options.started?.()
      let reason: string | null = null
      let bytes = 0
      let stderrBytes = 0
      const chunks: Buffer[] = []
      const stop = (why: string) => {
        reason ??= why
        child.kill('SIGKILL')
      }
      const abort = () => stop('capture-aborted')
      const timer = setTimeout(() => stop('git-timeout'), options.timeoutMs ?? 5000)
      options.signal.addEventListener('abort', abort, { once: true })
      if (options.signal.aborted) abort()
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > (options.stdoutLimit ?? OUTPUT_LIMIT)) stop('limit-exceeded')
        else chunks.push(chunk)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        // Drain everything, retain no repository text, account for at most 4 KiB.
        stderrBytes = Math.min(4096, stderrBytes + chunk.length)
      })
      child.stdin.on('error', () => {})
      child.on('error', () => { reason ??= 'git-unavailable' })
      child.on('close', (code) => {
        clearTimeout(timer)
        options.signal.removeEventListener('abort', abort)
        options.stopped?.()
        if (reason || code !== 0) reject(new Error(reason ?? 'git-failed'))
        else resolve(Buffer.concat(chunks))
      })
      child.stdin.end(options.input)
    })
  } finally {
    release()
  }
}

/** Refuse metadata links before opening bytes. The descriptor is checked too. */
const fileBytes = async (path: string, limit = OUTPUT_LIMIT): Promise<Buffer | null> => {
  const info = await lstat(path).catch((error: unknown) => {
    if (missing(error)) return null
    throw error
  })
  if (!info) return null
  if (info.isSymbolicLink()) fail('Linked metadata is not captured.')
  if (!info.isFile()) fail('Special metadata is not captured.')
  if (info.size > limit) fail('limit-exceeded')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = await file.stat()
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) fail('metadata-changed')
    const bytes = Buffer.alloc(limit + 1)
    let used = 0
    while (used < bytes.length) {
      const read = await file.read(bytes, used, bytes.length - used, used)
      if (!read.bytesRead) break
      used += read.bytesRead
    }
    if (used > limit) fail('limit-exceeded')
    return bytes.subarray(0, used)
  } finally {
    await file.close()
  }
}

/**
 * Initial admission checks every entry, yielding every 200. Later batches
 * recheck directory identities and enumerate only directories that changed.
 */
class MetadataWalk {
  readonly directories = new Map<string, { stamp: string; children: readonly string[] }>()
  private steps = 0

  async check(path: string, signal: AbortSignal): Promise<void> {
    aborted(signal)
    const info = await lstat(path)
    if (info.isSymbolicLink()) fail('Linked metadata is not captured.')
    if (!info.isFile() && !info.isDirectory()) fail('Special metadata is not captured.')
    if (++this.steps % 200 === 0) await setImmediate()
    if (!info.isDirectory()) return
    const stamp = `${info.dev}:${info.ino}:${info.mtimeMs}:${info.ctimeMs}`
    const cached = this.directories.get(path)
    if (cached?.stamp === stamp) {
      for (const child of cached.children) await this.check(child, signal)
      return
    }
    const children: string[] = []
    for (const name of await readdir(path)) {
      const child = join(path, name)
      const entry = await lstat(child).catch((error: unknown) => {
        if (missing(error)) return null
        throw error
      })
      if (!entry) continue
      if (entry.isSymbolicLink()) fail('Linked metadata is not captured.')
      if (!entry.isFile() && !entry.isDirectory()) fail('Special metadata is not captured.')
      if (++this.steps % 200 === 0) await setImmediate()
      if (entry.isDirectory()) {
        children.push(child)
        await this.check(child, signal)
      }
    }
    this.directories.set(path, { stamp, children })
  }
}

interface Admission {
  readonly walk: MetadataWalk
  readonly stamps: ReadonlyMap<string, string>
  readonly pointers: ReadonlyMap<string, string>
}
const admissions = new WeakMap<RepoHandle, Admission>()
const identity = async (path: string): Promise<string> => {
  const info = await lstat(path)
  if (info.isSymbolicLink()) fail('Linked metadata is not captured.')
  return `${info.dev}:${info.ino}`
}

/** Read storage declarations as data; never ask Git to expand project config. */
const storage = async (commonDir: string): Promise<'sha1' | 'sha256'> => {
  const config = utf8((await fileBytes(join(commonDir, 'config'))) ?? Buffer.alloc(0))
  let section = ''
  let format = 'sha1'
  for (const line of config.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]/.exec(line)
    if (header) {
      section = header[1]!.toLowerCase()
      continue
    }
    if (section !== 'extensions') continue
    const value = /^\s*([a-z]+)\s*=\s*([^#;]*?)\s*(?:[#;].*)?$/i.exec(line)
    if (!value) continue
    const key = value[1]!.toLowerCase()
    const text = value[2]!.replace(/^"(.*)"$/, '$1').toLowerCase()
    if (key === 'objectformat') format = text
    if (key === 'refstorage' && text !== 'files') fail('unsupported-ref-storage')
  }
  if (format !== 'sha1' && format !== 'sha256') fail('unsupported-object-format')
  for (const name of ['alternates', 'http-alternates']) {
    if (await fileBytes(join(commonDir, 'objects/info', name)) !== null) fail('external-objects')
  }
  return format
}

/** A view's folder name, ahead of the six characters `mkdtemp` adds; the pid says whose it is. */
const VIEW_PREFIX = 'provenance-view-'
const VIEW_NAME = /^provenance-view-(?:(\d{1,10})-)?[A-Za-z0-9]{6}$/

/**
 * Every view this process made and has not yet removed: what its exit removes
 * and what a sweep must leave alone. A view is a folder under the state
 * directory that only `close()` used to remove, so one that never saw
 * `close()` stayed.
 */
const viewsLive = new Set<string>()
let removeAtExit = false
const removeViewsNow = (): void => {
  for (const viewDir of viewsLive) {
    try {
      rmSync(viewDir, { recursive: true, force: true })
    } catch {
      // The next start sweeps it.
    }
  }
}

/** Remove a handle's view, once and for all; calling it again is harmless. */
export const releaseProject = async (handle: RepoHandle): Promise<void> => {
  viewsLive.delete(handle.viewDir)
  await rm(handle.viewDir, { recursive: true, force: true })
}

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Remove the views in `stateDir` that nothing owns: left behind by a process
 * that ended without closing them, or by an older build. It looks only at the
 * entries of that one folder, only at plain folders whose names a view's would
 * have, and leaves any that this process has open or that another running
 * process made. Answers the names it removed.
 */
export const sweepViews = async (stateDir: string): Promise<readonly string[]> => {
  const root = await realpath(stateDir).catch((error: unknown) => {
    if (missing(error)) return null
    throw error
  })
  if (root === null) return []
  const removed: string[] = []
  for (const name of await readdir(root)) {
    const owner = VIEW_NAME.exec(name)
    if (!owner) continue
    const folder = join(root, name)
    if (viewsLive.has(folder)) continue
    const pid = owner[1] === undefined ? null : Number(owner[1])
    if (pid !== null && pid !== process.pid && running(pid)) continue
    // A file or a link of that name is somebody else's; only a plain folder is a view.
    const info = await lstat(folder).catch(() => null)
    if (!info?.isDirectory()) continue
    try {
      await rm(folder, { recursive: true, force: true })
      removed.push(name)
    } catch {
      // Left for the next start.
    }
  }
  return removed.sort()
}

export class MissingGitMetadataError extends Error {
  constructor() { super('Commit capture needs a Git repository.') }
}

export const admitProject = async (
  root: string,
  stateDir: string,
  known: readonly string[],
): Promise<RepoHandle> => {
  const opened = await realpath(root)
  const roots = [...new Set((await Promise.all(known.map((path) =>
    realpath(path).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    }),
  ))).filter((path): path is string => path !== null))]
  if (!roots.includes(opened)) fail('unregistered-project')
  const mains = new Map<string, string>()
  const markers = new Set<string>()
  for (const path of roots) {
    const marker = join(path, '.git')
    const info = await lstat(marker).catch(async (error: unknown) => {
      if (missing(error)) {
        if (path !== opened) return null
        if ((await lstat(opened)).isDirectory()) throw new MissingGitMetadataError()
      }
      throw error
    })
    if (!info) continue
    if (info.isSymbolicLink()) {
      if (path === opened) fail('Linked metadata is not captured.')
      continue
    }
    if (info.isDirectory()) mains.set(path, marker)
    else if (info.isFile()) markers.add(path)
    else if (path === opened) fail('Special metadata is not captured.')
  }
  let project = opened
  let commonDir = mains.get(opened)
  const pointers = new Map<string, string>()
  const linked = async (path: string): Promise<{ common: string; gitdir: string } | null> => {
    const marker = join(path, '.git')
    const text = utf8((await fileBytes(marker, 4096)) ?? fail('missing-metadata'))
    const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(text)
    if (!match) return null
    const gitdir = resolve(path, match[1]!)
    // Lexical admission precedes reading any repository-supplied pointer target.
    const common = (commonDir ? [commonDir] : [...mains.values()]).find((candidate) =>
      dirname(gitdir) === join(candidate, 'worktrees'),
    )
    if (!common) return null
    if (await realpath(gitdir) !== gitdir) fail('Linked metadata is not captured.')
    const backPath = join(gitdir, 'gitdir')
    const back = utf8((await fileBytes(backPath, 4096)) ?? fail('metadata-changed'))
    if (resolve(gitdir, back.trim()) !== marker) fail('metadata-changed')
    const commonPath = join(gitdir, 'commondir')
    const commonText = utf8((await fileBytes(commonPath, 4096)) ?? fail('metadata-changed'))
    if (resolve(gitdir, commonText.trim()) !== common) fail('metadata-changed')
    pointers.set(marker, text)
    pointers.set(backPath, back)
    pointers.set(commonPath, commonText)
    return { common, gitdir }
  }
  if (!commonDir) {
    const link = await linked(opened)
    if (!link) fail('Open its main checkout to capture this project.')
    commonDir = link.common
    project = [...mains].find(([, common]) => common === commonDir)![0]
  }
  if (!inside(project, commonDir)) fail('external-metadata')
  const checkouts = new Map<string, string>([[project, commonDir]])
  for (const path of markers) {
    const link = await linked(path)
    if (link?.common === commonDir) checkouts.set(path, link.gitdir)
  }
  const walk = new MetadataWalk()
  await walk.check(commonDir, new AbortController().signal)
  const objectFormat = await storage(commonDir)
  const objectDir = join(commonDir, 'objects')
  const stamps = new Map<string, string>()
  for (const path of [commonDir, objectDir, ...checkouts.values()]) stamps.set(path, await identity(path))
  await mkdir(stateDir, { recursive: true })
  const viewDir = await mkdtemp(join(await realpath(stateDir), `${VIEW_PREFIX}${process.pid}-`))
  viewsLive.add(viewDir)
  if (!removeAtExit) {
    removeAtExit = true
    process.once('exit', removeViewsNow)
  }
  try {
    await mkdir(join(viewDir, 'refs'))
    await mkdir(join(viewDir, 'objects'))
    await writeFile(join(viewDir, 'HEAD'), 'ref: refs/heads/capture\n', { mode: 0o600 })
    await writeFile(join(viewDir, 'config'), objectFormat === 'sha256'
      ? '[core]\nrepositoryformatversion = 1\nbare = true\n[extensions]\nobjectFormat = sha256\n'
      : '[core]\nrepositoryformatversion = 0\nbare = true\n', { mode: 0o600 })
    const handle: RepoHandle = { project, commonDir, objectDir, viewDir, checkouts, objectFormat }
    admissions.set(handle, { walk, stamps, pointers })
    return handle
  } catch (error) {
    viewsLive.delete(viewDir)
    await rm(viewDir, { recursive: true, force: true })
    throw error
  }
}

/** A least-recently-used map: a hit moves its entry to the newest end, so the oldest is always first. */
class Recent<V> {
  readonly #entries = new Map<string, { value: V; weight: number }>()
  #weight = 0

  constructor(readonly limit: number, readonly weightLimit: number = Number.POSITIVE_INFINITY) {}

  get(key: string): V | undefined {
    const entry = this.#entries.get(key)
    if (!entry) return undefined
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: V, weight = 1): void {
    if (weight > this.weightLimit) return
    const old = this.#entries.get(key)
    if (old) {
      this.#weight -= old.weight
      this.#entries.delete(key)
    }
    this.#entries.set(key, { value, weight })
    this.#weight += weight
    for (const [oldest, entry] of this.#entries) {
      if (this.#entries.size <= this.limit && this.#weight <= this.weightLimit) break
      this.#entries.delete(oldest)
      this.#weight -= entry.weight
    }
  }

  clear(): void {
    this.#entries.clear()
    this.#weight = 0
  }
}

/** Object ids one `cat-file` process is asked about at a time. */
const KIND_BATCH = 500

export const gitReader = (handle: RepoHandle, options: ReaderOptions = {}): GitReader => {
  const admission = admissions.get(handle) ?? fail('unadmitted-project')
  const lifetime = new AbortController()
  let queue: Promise<unknown> = Promise.resolve()
  const width = handle.objectFormat === 'sha1' ? 40 : 64
  const objectId = (value: string) => {
    oid(value)
    if (value.length !== width) fail('wrong-object-format')
    return value
  }
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    LANG: 'C', LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull,
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1', GIT_ALTERNATE_OBJECT_DIRECTORIES: '',
    GIT_OBJECT_DIRECTORY: handle.objectDir,
  }
  const start = options.run ?? runChild
  const run = (args: readonly string[], signal: AbortSignal, input?: Buffer) => start('git', [
    '--no-pager', '--no-replace-objects', '--literal-pathspecs', '-C', handle.viewDir,
    ...HARDENED_GIT_CONFIG, '-c', 'core.quotePath=true', ...args,
  ], { signal, input, env })
  /*
   * An object id names its content for good, so what Git said about one is kept:
   * its type, a commit's parents, the patch between two commits. Nothing is kept
   * about an object that was missing, because one can be fetched. A kept answer is
   * only ever served inside a batch whose metadata check has passed, and a check
   * that fails empties all of it, so no answer outlives a change the check catches.
   */
  const types = new Recent<string>(8192)
  const commits = new Recent<CommitObject>(4096)
  const clocks = new Recent<number | null>(8192)
  const peeled = new Recent<string>(1024)
  const patches = new Recent<Patch>(4096, 50_000)
  const filePatches = new Recent<{ readonly stable: string; readonly exact: string }>(8192)
  const forget = () => {
    types.clear()
    commits.clear()
    clocks.clear()
    peeled.clear()
    patches.clear()
    filePatches.clear()
  }
  const validate = async (signal: AbortSignal) => {
    aborted(signal)
    options.validated?.()
    for (const [path, stamp] of admission.stamps) {
      if (await identity(path) !== stamp) fail('metadata-changed')
    }
    await admission.walk.check(handle.commonDir, signal)
    if (await storage(handle.commonDir) !== handle.objectFormat) fail('metadata-changed')
    for (const [path, text] of admission.pointers) {
      if ((await fileBytes(path, 4096))?.toString('utf8') !== text) fail('metadata-changed')
    }
  }
  const checked = async (signal: AbortSignal): Promise<void> => {
    try {
      await validate(signal)
    } catch (error) {
      forget()
      throw error
    }
  }
  /** The type of each object id, `null` for one that is missing; one process answers for up to KIND_BATCH ids. */
  const kindsOf = async (shas: readonly string[], signal: AbortSignal): Promise<Map<string, string | null>> => {
    const answer = new Map<string, string | null>()
    const unknown: string[] = []
    for (const sha of new Set(shas)) {
      const known = types.get(objectId(sha))
      if (known) answer.set(sha, known)
      else unknown.push(sha)
    }
    for (let at = 0; at < unknown.length; at += KIND_BATCH) {
      const chunk = unknown.slice(at, at + KIND_BATCH)
      const lines = utf8(await run(['cat-file', '--batch-check=%(objecttype)'], signal,
        Buffer.from(`${chunk.join('\n')}\n`))).split('\n')
      chunk.forEach((sha, index) => {
        const line = lines[index] || fail('invalid-object-answer')
        const type = line.endsWith(' missing') ? null : line
        if (type !== null) types.set(sha, type)
        answer.set(sha, type)
      })
    }
    return answer
  }
  const kind = async (sha: string, signal: AbortSignal): Promise<string | null> =>
    (await kindsOf([sha], signal)).get(sha) ?? null
  const commitTimes = async (shas: readonly string[], signal: AbortSignal): Promise<Map<string, number | null>> => {
    const answer = new Map<string, number | null>()
    const unknown: string[] = []
    for (const sha of new Set(shas)) {
      const id = objectId(sha)
      const known = clocks.get(id)
      if (known !== undefined) answer.set(id, known)
      else { answer.set(id, null); unknown.push(id) }
    }
    const types = await kindsOf(unknown, signal)
    const pending = unknown.filter((sha) => types.get(sha) === 'commit')
    for (let at = 0; at < pending.length; at += KIND_BATCH) {
      const chunk = pending.slice(at, at + KIND_BATCH)
      // --no-walk reads only the supplied objects. --stdin keeps even a large
      // frontier out of argv; neither messages nor ancestry leave Git.
      const lines = utf8(await run(['log', '--no-walk=unsorted', '--no-decorate', '--format=%H %ct', '--stdin'], signal,
        Buffer.from(`${chunk.join('\n')}\n`))).trim().split('\n')
      const remaining = new Set(chunk)
      for (const line of lines) {
        const match = /^([a-f0-9]+) (-?\d+)$/.exec(line)
        if (!match || !remaining.delete(objectId(match[1]!))) fail('invalid-commit-clock')
        const milliseconds = Number(match[2]) * 1000
        const clock = Number.isSafeInteger(milliseconds) ? milliseconds : null
        answer.set(match[1]!, clock)
        clocks.set(match[1]!, clock)
      }
      if (remaining.size) fail('invalid-commit-clock')
    }
    return answer
  }
  const commit = async (sha: string, signal: AbortSignal): Promise<CommitObject | null> => {
    const known = commits.get(objectId(sha))
    if (known) return known
    if (await kind(sha, signal) !== 'commit') return null
    const bytes = await run(['cat-file', 'commit', objectId(sha)], signal)
    const end = bytes.indexOf('\n\n')
    if (end < 0) fail('invalid-commit')
    const headers = utf8(bytes.subarray(0, end)).split('\n')
    const tree = headers.find((line) => line.startsWith('tree '))?.slice(5)
    if (!tree) fail('invalid-commit')
    const timestamp = /^committer .* (-?\d+) [+-]\d{4}$/.exec(headers.find((line) => line.startsWith('committer ')) ?? '')?.[1]
    const milliseconds = timestamp === undefined ? NaN : Number(timestamp) * 1000
    const parsed: CommitObject = Object.freeze({
      committedAt: Number.isSafeInteger(milliseconds) ? milliseconds : null,
      sha,
      tree: objectId(tree),
      parents: Object.freeze(headers.filter((line) => line.startsWith('parent ')).map((line) => objectId(line.slice(7)))),
    })
    commits.set(sha, parsed)
    clocks.set(sha, parsed.committedAt ?? null)
    return parsed
  }
  const peel = async (sha: string, signal: AbortSignal): Promise<string | null> => {
    const tip = objectId(sha)
    const known = peeled.get(tip)
    if (known) return known
    for (let depth = 0; depth < 8; depth += 1) {
      const type = await kind(sha, signal)
      if (type === 'commit') {
        peeled.set(tip, sha)
        return sha
      }
      if (type !== 'tag') return null
      const tag = utf8(await run(['cat-file', 'tag', objectId(sha)], signal))
      const target = /^object ([a-f0-9]+)\n/.exec(tag)?.[1]
      if (!target) fail('invalid-tag')
      sha = objectId(target)
    }
    return fail('tag-depth-exceeded')
  }
  const entries = async (root: string): Promise<readonly { path: string; name: string }[]> => {
    const found: { path: string; name: string }[] = []
    let visited = 0
    const visit = async (path: string, prefix: string) => {
      const names = await readdir(path).catch((error: unknown) => {
        if (missing(error)) return []
        throw error
      })
      for (const name of names.sort()) {
        if (name.endsWith('.lock')) continue
        if (++visited > REF_LIMIT) fail('limit-exceeded')
        const full = join(path, name)
        const info = await lstat(full)
        if (info.isSymbolicLink()) fail('Linked metadata is not captured.')
        if (info.isDirectory()) await visit(full, `${prefix}${name}/`)
        else if (info.isFile()) found.push({ path: full, name: `${prefix}${name}` })
        else fail('Special metadata is not captured.')
        if (found.length > REF_LIMIT) fail('limit-exceeded')
      }
    }
    await visit(root, '')
    return found
  }
  const snapshot = async (signal: AbortSignal): Promise<RefSnapshot> => {
    const values = new Map<string, string>()
    const packed = await fileBytes(join(handle.commonDir, 'packed-refs'))
    for (const line of packed?.toString('utf8').split('\n') ?? []) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue
      const split = line.indexOf(' ')
      const name = line.slice(split + 1)
      if (split < 0 || !refName(name)) fail('invalid-ref')
      values.set(name, objectId(line.slice(0, split)))
    }
    for (const entry of await entries(join(handle.commonDir, 'refs'))) {
      const name = `refs/${entry.name}`
      if (!refName(name)) fail('invalid-ref')
      const bytes = await fileBytes(entry.path, 4096)
      if (bytes) values.set(name, utf8(bytes).trim())
    }
    if (values.size > REF_LIMIT) fail('limit-exceeded')
    const resolveRef = (value: string): string | null => {
      const seen = new Set<string>()
      for (let depth = 0; depth < 8; depth += 1) {
        if (!value.startsWith('ref: ')) return objectId(value)
        const name = value.slice(5)
        if (!refName(name)) fail('invalid-ref')
        if (seen.has(name)) fail('symbolic-ref-cycle')
        seen.add(name)
        const next = values.get(name)
        if (!next) return null
        value = next
      }
      return fail('symbolic-ref-depth-exceeded')
    }
    const refs = new Map<string, string>()
    for (const [name, value] of values) {
      const sha = resolveRef(value)
      if (sha) refs.set(name, sha)
    }
    const heads = new Map<string, string | null>()
    for (const [cwd, gitdir] of handle.checkouts) {
      const head = await fileBytes(join(gitdir, 'HEAD'), 4096)
      const sha = head ? resolveRef(utf8(head).trim()) : null
      heads.set(cwd, sha ? await peel(sha, signal) : null)
    }
    return { refs, heads, takenAt: Date.now() }
  }
  const deltaArgs = (from: string | null, to: string, names: boolean, path?: string): string[] => [
    'diff-tree', '--no-commit-id', '-r', '--no-renames',
    ...(names ? ['--name-only', '-z'] : [
      '-p', '--binary', '--no-ext-diff', '--no-textconv', '--full-index',
      '--src-prefix=a/', '--dst-prefix=b/',
    ]),
    ...(from === null ? ['--root', objectId(to)] : [objectId(from), objectId(to)]),
    '--', ...(path === undefined ? [] : [path]),
  ]
  const patchId = async (mode: '--stable' | '--verbatim', bytes: Buffer, signal: AbortSignal): Promise<string> =>
    oid(utf8(await run(['patch-id', mode], signal, bytes)).trim().split(' ')[0]!)
  const copy = (patch: Patch): Patch => ({ stable: patch.stable, exact: patch.exact, files: [...patch.files] })
  const fingerprint = async (from: string | null, to: string, signal: AbortSignal): Promise<Patch> => {
    const key = `${from ?? '-'}:${to}`
    const known = patches.get(key)
    if (known) return copy(known)
    const found = await kindsOf(from === null ? [to] : [to, from], signal)
    if (found.get(to) !== 'commit' || (from !== null && found.get(from) !== 'commit')) fail('missing-object')
    if (from === null && (await commit(to, signal))!.parents.length > 1) fail('unsupported-merge')
    const bytes = await run(deltaArgs(from, to, false), signal)
    const names = utf8(await run(deltaArgs(from, to, true), signal)).split('\0').filter(Boolean).sort()
    const patch: Patch = names.length
      ? { stable: await patchId('--stable', bytes, signal), exact: await patchId('--verbatim', bytes, signal), files: names }
      : { stable: '', exact: '', files: [] }
    patches.set(key, patch, 1 + patch.files.length)
    return copy(patch)
  }
  /** What one path of a patch fingerprints to. The patch it belongs to has already been read, so its commits exist. */
  const fileFingerprint = async (from: string | null, to: string, path: string, signal: AbortSignal) => {
    const key = JSON.stringify([from, to, path])
    const known = filePatches.get(key)
    if (known) return known
    const bytes = await run(deltaArgs(from, to, false, path), signal)
    const result = bytes.length
      ? { stable: await patchId('--stable', bytes, signal), exact: await patchId('--verbatim', bytes, signal) }
      : { stable: '', exact: '' }
    filePatches.set(key, result)
    return result
  }
  const filesOf = async (from: string | null, to: string, signal: AbortSignal): Promise<FilePatch[]> => {
    const files: FilePatch[] = []
    for (const path of (await fingerprint(from, to, signal)).files) {
      const file = await fileFingerprint(from, to, path, signal)
      files.push({ path, stable: file.stable, exact: file.exact })
    }
    return files
  }
  const ancestorsOf = async (
    tips: readonly string[], known: ReadonlySet<string>, limit: number, signal: AbortSignal,
  ): Promise<readonly string[]> => {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail('limit-exceeded')
    const input = [...tips.map(objectId), ...[...known].map((sha) => `^${objectId(sha)}`)]
    const bytes = await run(['rev-list', '--topo-order', '--reverse', `--max-count=${limit}`, '--stdin'], signal,
      Buffer.from(`${input.join('\n')}\n`))
    return utf8(bytes).trim().split('\n').filter(Boolean).map(objectId)
  }
  const reflogs = async (previous: ReadonlyMap<string, LogCursor>, signal: AbortSignal): Promise<ReflogPage> => {
    const logs: { key: string; path: string; ref: string; checkout: string | null }[] = []
    for (const entry of await entries(join(handle.commonDir, 'logs/refs'))) {
      const ref = `refs/${entry.name}`
      if (!refName(ref)) fail('invalid-ref')
      logs.push({ key: `common:${ref}`, path: entry.path, ref, checkout: null })
    }
    for (const [checkout, gitdir] of handle.checkouts) {
      const path = join(gitdir, 'logs/HEAD')
      if (await lstat(path).catch((error: unknown) => missing(error) ? null : Promise.reject(error))) {
        logs.push({ key: `head:${checkout}`, path, ref: 'HEAD', checkout })
      }
    }
    const cursors = new Map(previous)
    const moves: ReflogMove[] = []
    const gaps = new Set<string>()
    for (const key of previous.keys()) {
      if (!logs.some((log) => log.key === key)) {
        gaps.add('reflog-missing')
        cursors.delete(key)
      }
    }
    let budget = LOG_LIMIT
    let more = false
    for (const log of logs.sort((a, b) => a.key.localeCompare(b.key))) {
      aborted(signal)
      if (budget <= 0) {
        more = true
        break
      }
      const info = await lstat(log.path)
      if (info.isSymbolicLink()) fail('Linked metadata is not captured.')
      if (!info.isFile()) fail('Special metadata is not captured.')
      const file = await open(log.path, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const opened = await file.stat()
        if (opened.dev !== info.dev || opened.ino !== info.ino) fail('metadata-changed')
        const prior = previous.get(log.key)
        const hasBirth = info.ino > 0 && info.birthtimeMs > 0
        const stamp = `${info.ino}:${info.birthtimeMs}`
        const observedId = hasBirth ? stamp : `${info.dev}:${stamp}`
        const priorId = hasBirth ? prior?.fileId.replace(/^-?\d+:(?=\d+:)/, '') : prior?.fileId
        const sameFile = priorId === observedId
        // Older cursors used the device in move ids too. Reuse that namespace
        // so a move persisted before its checkpoint still deduplicates.
        const fileId = prior && sameFile ? prior.fileId : observedId
        let offset = prior?.offset ?? 0
        const tail = async (at: number) => {
          const bytes = Buffer.alloc(Math.min(256, at))
          const read = await file.read(bytes, 0, bytes.length, at - bytes.length)
          return hash(bytes.subarray(0, read.bytesRead))
        }
        if (prior && (!sameFile || offset > info.size || prior.tailHash !== await tail(offset))) {
          gaps.add('reflog-replaced')
          offset = 0
        }
        const bytes = Buffer.alloc(Math.min(budget, Math.max(0, info.size - offset)))
        const read = await file.read(bytes, 0, bytes.length, offset)
        const page = bytes.subarray(0, read.bytesRead)
        const end = page.lastIndexOf(10) + 1
        if (end < page.length && offset + page.length === info.size) gaps.add('incomplete-reflog')
        let start = 0
        while (start < end) {
          const stop = page.indexOf(10, start)
          const line = page.subarray(start, stop)
          if (line.length > 64 * 1024) fail('limit-exceeded')
          const before = line.subarray(0, width).toString('ascii')
          const after = line.subarray(width + 1, 2 * width + 1).toString('ascii')
          if (line[width] !== 32 || line[2 * width + 1] !== 32) fail('invalid-reflog')
          objectId(before)
          objectId(after)
          const time = / (\d+) [+-]\d{4}\t/.exec(line.subarray(2 * width + 2).toString('utf8'))
          moves.push({
            id: hash(JSON.stringify([log.key, fileId, offset + start, hash(line)])),
            ref: log.ref,
            checkout: log.checkout,
            before: /^0+$/.test(before) ? null : before,
            after: /^0+$/.test(after) ? null : after,
            recordedAt: time ? Number(time[1]) * 1000 : null,
          })
          start = stop + 1
        }
        if (!end && page.length === budget && info.size - offset > page.length) fail('limit-exceeded')
        offset += end
        budget -= page.length
        cursors.set(log.key, { fileId, offset, tailHash: await tail(offset) })
        if (offset < info.size && end === page.length) more = true
        if (end < page.length && info.size > offset + page.length - end) more = true
      } finally {
        await file.close()
      }
    }
    return { moves, cursors, gaps: [...gaps].sort(), more }
  }
  /**
   * Reads run one at a time. A batch is one place in that line, and the
   * repository's metadata is checked once for everything the batch reads, at
   * the first read: a batch that reads nothing checks nothing, and a change
   * made while a batch runs is found by the next one. Every method of the
   * reader is a batch of one.
   */
  const batch = <T>(signal: AbortSignal, work: (reader: GitReader) => Promise<T>): Promise<T> => {
    const combined = AbortSignal.any([signal, lifetime.signal])
    const next = queue.then(async () => {
      aborted(combined)
      let checking: Promise<void> | null = null
      const check = (): Promise<void> => checking ??= checked(combined)
      const within = (own: AbortSignal): AbortSignal => own === signal ? combined : AbortSignal.any([own, combined])
      const inside: GitReader = {
        snapshot: async (own) => { await check(); return snapshot(within(own)) },
        reflogs: async (cursors, own) => { await check(); return reflogs(cursors, within(own)) },
        commit: async (sha, own) => { await check(); return commit(sha, within(own)) },
        commitTimes: async (shas, own) => { await check(); return commitTimes(shas, within(own)) },
        kinds: async (shas, own) => { await check(); return kindsOf(shas, within(own)) },
        patch: async (from, to, own) => { await check(); return fingerprint(from, to, within(own)) },
        files: async (from, to, own) => { await check(); return filesOf(from, to, within(own)) },
        ancestors: async (tips, known, limit, own) => { await check(); return ancestorsOf(tips, known, limit, within(own)) },
        batch: (_own, nested) => nested(inside),
        close: async () => {},
      }
      return work(inside)
    })
    queue = next.catch(() => {})
    return next
  }
  const reader: GitReader = {
    snapshot: (signal) => batch(signal, (inside) => inside.snapshot(signal)),
    reflogs: (cursors, signal) => batch(signal, (inside) => inside.reflogs(cursors, signal)),
    commit: (sha, signal) => batch(signal, (inside) => inside.commit(sha, signal)),
    commitTimes: (shas, signal) => batch(signal, (inside) => inside.commitTimes!(shas, signal)),
    kinds: (shas, signal) => batch(signal, (inside) => inside.kinds(shas, signal)),
    patch: (from, to, signal) => batch(signal, (inside) => inside.patch(from, to, signal)),
    files: (from, to, signal) => batch(signal, (inside) => inside.files(from, to, signal)),
    ancestors: (tips, known, limit, signal) => batch(signal, (inside) => inside.ancestors(tips, known, limit, signal)),
    batch,
    close: async () => {
      lifetime.abort()
      await queue
      forget()
      await releaseProject(handle)
    },
  }
  return reader
}

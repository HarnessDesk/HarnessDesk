import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { lstat, readdir, realpath, stat, watch as fsWatch } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import {
  sameWorkspaceFolderIdentity,
  type FileEntry,
  type FileMatch,
  type FileMetadata,
  type RuntimeFiles,
  type Unsubscribe,
  type WorkspaceFolderBinding,
} from '@harnessdesk/protocol'

import { errnoOf, NOTHING_HERE, NOTHING_YET } from './errno.js'
import { openAgentFile } from './agent-file-open.js'
import { canonicalTarget, isWithinPath } from './path-confinement.js'
import { within, type Within } from './seat-reads.js'

/**
 * Workspace file services.
 *
 * Two halves. `LocalFiles` is HarnessDesk's own reader, the declared fallback
 * for a runtime that offers no filesystem view of its own; a runtime that
 * does (`AgentRuntime.files`) is preferred, so the person sees what the agent
 * sees and `@` mentions rank the way its other clients rank them. The
 * confinement below applies to both: neither reader is a sandbox, and the
 * renderer must not be able to read the user's home directory through the
 * host just because the socket is open.
 */

/**
 * Refuses a path that is not absolute, before anything resolves it.
 *
 * `resolve` and `realpath` both read a relative path against the host's working
 * directory — wherever the app happened to be started — and that is no folder
 * anybody named. So this has to see the path as it arrived: asked after
 * resolving, every path is absolute and it never refuses anything.
 */
export const assertAbsolute = (path: string): void => {
  if (!isAbsolute(path)) throw new Error(`${path} is not an absolute path.`)
}

export const sameWorkspaceFolder = (actual: WorkspaceFolderBinding, expected: WorkspaceFolderBinding): boolean =>
  relative(expected.path, actual.path) === '' && (expected.identity === undefined || sameWorkspaceFolderIdentity(actual.identity, expected.identity))

/** macOS exposes these system directories at both names. A link beneath them still requires a recorded selection. */
export const directFolderPath = (path: string): string =>
  process.platform === 'darwin' && /^\/(?:var|tmp|etc)(?:\/|$)/.test(path) ? resolve('/private' + path) : path

/** Whether two identities are of different folders. A disk is given another device number when it is mounted again. */
export const otherFolderIdentity = (saved: string, read: string): boolean =>
  saved.split(':').slice(-2).join(':') !== read.split(':').slice(-2).join(':')

export const changedWorkspaceFolder = (cause?: unknown): Error =>
  new Error('The project folder changed or is no longer available. Open the intended folder again.', { cause })

/** Capture a chosen directory, or check an earlier capture immediately before using its physical cwd. */
export async function readWorkspaceFolder(path: string, expected?: WorkspaceFolderBinding): Promise<WorkspaceFolderBinding> {
  assertAbsolute(path)
  if (expected) assertAbsolute(expected.path)
  try {
    const physical = await realpath(path)
    const info = await stat(physical, { bigint: true })
    if (!info.isDirectory()) throw new Error(`${physical} is not a directory.`)
    const birth = info.birthtimeNs ?? 0n
    // Keep the three-part spelling for desks opened by an older build.
    const identity = info.ino === 0n ? undefined : `${info.dev}:${info.ino}:${birth}`
    const folder = { path: physical, ...(identity ? { identity } : {}) }
    if (expected && !sameWorkspaceFolder(folder, expected)) {
      throw new Error('The directory differs from the one originally opened.')
    }
    return folder
  } catch (cause) {
    if (!expected) throw cause
    throw changedWorkspaceFolder(cause)
  }
}

/** Concurrent requests share an outstanding directory read, including after the caller's deadline. */
const folderReads = new WeakMap<typeof readWorkspaceFolder, Map<string, Promise<WorkspaceFolderBinding>>>()
export const WORKSPACE_FOLDER_TIMEOUT_MS = 1_000
export const measureWorkspaceFolder = (path: string, reader = readWorkspaceFolder, deadlineMs = WORKSPACE_FOLDER_TIMEOUT_MS): Promise<Within<WorkspaceFolderBinding>> => {
  if (rootHeld(path)) return Promise.resolve({ settled: 'late' })
  let active = folderReads.get(reader)
  if (!active) {
    active = new Map()
    folderReads.set(reader, active)
  }
  let read = active.get(path)
  if (!read) {
    read = reader(path).finally(() => active.delete(path))
    active.set(path, read)
  }
  return within(() => read, deadlineMs)
}

/** A supplied binding restricts the input to the captured physical directory. */
export const workspaceActionPath = async (path: string, expected?: WorkspaceFolderBinding, deadlineMs = WORKSPACE_FOLDER_TIMEOUT_MS): Promise<string> => {
  if (!expected) return path
  assertAbsolute(path)
  assertAbsolute(expected.path)
  const checked = await measureWorkspaceFolder(path, readWorkspaceFolder, deadlineMs)
  if (checked.settled === 'late') throw volumeSilent(path)
  if (checked.settled === 'error') throw changedWorkspaceFolder(checked.error)
  if (!sameWorkspaceFolder(checked.value, expected)) throw changedWorkspaceFolder()
  return checked.value.path
}

/** Check a retained selection again after a queued operation or a preview. */
export const verifyWorkspaceSelection = async (expected?: WorkspaceFolderBinding, deadlineMs?: number): Promise<void> => {
  if (expected) await workspaceActionPath(expected.path, expected, deadlineMs)
}

/** A project Agent may live at the selected package's checkout top. Both the package and that relationship must hold. */
export const verifyAgentProject = async (
  project: string | undefined, expected: WorkspaceFolderBinding | undefined, topLevel: (folder: string) => Promise<string | null>,
  deadlineMs?: number,
): Promise<void> => {
  if (!expected) return
  const selected = await workspaceActionPath(expected.path, expected, deadlineMs)
  if (!project || project === selected) return
  assertAbsolute(project)
  if (await topLevel(selected) !== project) await workspaceActionPath(project, expected, deadlineMs)
}

/** Preserve a changed-folder refusal and recheck the captured directory after asynchronous repository admission. */
export const confineWorkspaceAction = async (
  path: string, expected: WorkspaceFolderBinding | undefined, confineRoot: (path: string) => Promise<string>,
): Promise<string> => {
  const target = await workspaceActionPath(path, expected)
  return workspaceActionPath(await confineRoot(target), expected)
}

/**
 * `assertAbsolute` for the folder a request names as its `cwd`, which most
 * requests may leave out. Nothing that takes one has a use for a relative one,
 * and most read it against this process's working directory: the library, for
 * its scans and for the roots its writes are held to; an agent, which is
 * spawned from here and has its working directory from this process; and the
 * confinement checks, once it is a conversation's cwd and so an open root.
 */
export const assertAbsoluteCwd = (params: { readonly cwd?: string } | undefined): void => {
  if (params?.cwd !== undefined) assertAbsolute(params.cwd)
}

/**
 * How long a path may take to be checked against the disk before it is refused.
 *
 * Confinement asks where a path really leads, and a volume that has stopped
 * answering — a network mount, a drive that went to sleep — never says. The
 * checks run off the host's thread, so the host goes on answering everything
 * else; this is how long the request that asked waits before it says so. The
 * call it was waiting for is not given up with it: it keeps a worker of the
 * thread pool until the volume answers, which is why a root with such a call
 * still out is not asked about again (`unanswered`, below).
 */
export const CONFINE_DEADLINE_MS = 10_000

export interface ConfineOptions {
  /** How long the disk may take to answer; `CONFINE_DEADLINE_MS` when left out. */
  readonly deadlineMs?: number
  /** The opened spelling covering this request, when it differs from the recorded directory. */
  readonly openedAlias?: (path: string) => { path: string; folder: WorkspaceFolderBinding } | undefined
  readonly physical?: boolean
}

/**
 * A path that could not be checked against the open workspaces, because the
 * disk would not say where it leads: a link that loops, a folder nobody may
 * search, a volume that did not answer in time.
 *
 * It is not a refusal. Nothing decided that the path is outside every
 * workspace, and a person asking for a file that cannot be read is owed the
 * reason in the file's own terms. So it is a kind of its own: `workspace/readFile`
 * answers it as the file's state, and anything else that confines a path
 * passes it on as the plain error it is. `code` is the errno the disk gave, so
 * the checks that read a failed `stat` read this the same way.
 */
export class PathUnresolvableError extends Error {
  readonly code: string

  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(cause instanceof Error && cause.message !== '' ? cause.message : `${path} could not be checked.`, { cause })
    this.name = 'PathUnresolvableError'
    this.code = errnoOf(cause)
  }
}

/**
 * Refuses a path that is not under one of the roots the user has opened.
 *
 * Both the spelling and the canonical target must be inside an admitted
 * root. Missing names are resolved through their deepest existing ancestor.
 * A root itself may be linked when the person opened it explicitly.
 *
 * Answers the spelling, which is what the caller keeps. The spelling is judged
 * first and costs nothing: a path outside every root's spelling is refused
 * before the disk is asked about it. The disk is asked only about the roots
 * that spell it, and not for longer than the deadline; a root whose volume
 * did not answer the last time is not asked at all while that call is out.
 */
export const confine = async (path: string, roots: readonly string[], options: ConfineOptions = {}): Promise<string> => {
  const physical = await confinedTarget(path, roots, options)
  return options.physical ? physical : resolve(path)
}

export const outsideEveryWorkspace = (target: string): Error =>
  new Error(`${target} is outside every open workspace. Open its folder first to read from it.`)

/** What a request is told when its volume did not say where a path leads. */
export const volumeSilent = (target: string): PathUnresolvableError =>
  new PathUnresolvableError(
    target,
    Object.assign(new Error(`${target} could not be checked: its volume did not answer in time.`), { code: 'ETIMEDOUT' }),
  )

/**
 * The roots a request gave up on, and how many of those requests still have a
 * call out on the disk.
 *
 * A request that reaches its deadline stops waiting and tells its walk to take
 * no further step, but the call the walk is waiting on cannot be taken back: it
 * keeps a worker of the thread pool until the volume answers or fails it. The
 * pool is four threads, shared by every file, folder and lookup the host asks
 * of any volume, so an editor that polls a silent volume every few seconds
 * would leave another call behind each time and, with four of them, nothing
 * else would be answered. A root in this table is therefore not walked again:
 * a request that names it is refused at once with the answer the deadline
 * gives, and the root is let go when the last call left behind has come back,
 * answered or failed.
 *
 * What it cannot do is tell a silent volume from a slow one before the
 * deadline, so the requests that arrived within a deadline of the first were
 * asked all the same. And it holds a root as a whole: a stall below it refuses
 * every path in it for as long as the call is out, which is the cost of not
 * walking into the same volume again to find which path it is.
 */
const unanswered = new Map<string, number>()

/** Holds `roots` until every one of `walks` has come back, whichever way it ends. */
export const holdRoots = (roots: readonly string[], walks: readonly Promise<unknown>[]): void => {
  const held = roots.map(root => directFolderPath(resolve(root)))
  for (const root of held) unanswered.set(root, (unanswered.get(root) ?? 0) + 1)
  void Promise.allSettled(walks).then(() => {
    for (const root of held) {
      const left = (unanswered.get(root) ?? 1) - 1
      if (left > 0) unanswered.set(root, left)
      else unanswered.delete(root)
    }
  })
}

export const rootHeld = (path: string): boolean => {
  if (unanswered.size === 0) return false
  const target = directFolderPath(resolve(path))
  for (const root of unanswered.keys()) if (isWithinPath(root, target)) return true
  return false
}

const confinedTarget = async (
  path: string,
  roots: readonly string[],
  options: ConfineOptions = {},
): Promise<string> => {
  assertAbsolute(path)
  const target = resolve(path)
  const alias = options.openedAlias?.(target)
  const admitted = new Set(roots.map(root => resolve(root)))
  const spelling = alias && resolve(alias.path)
  if (alias && spelling && admitted.has(resolve(alias.folder.path))) admitted.add(spelling)
  const named = [...admitted].filter(base => isWithinPath(base, target))
  if (named.length === 0) throw outsideEveryWorkspace(target)
  // A root with a call still out on its volume is not asked again.
  if (rootHeld(target)) throw volumeSilent(target)
  const stop = new AbortController()
  let walks: readonly Promise<string>[] = []
  const answered = await within(() => {
    const binding = alias && spelling ? readWorkspaceFolder(spelling, alias.folder) : undefined
    // A browser may narrow its request to a subtree of an admitted spelling.
    // Verify the selected folder without widening that subtree to its parent.
    const physical = canonicalTarget(target, stop.signal)
    walks = [binding ? Promise.all([physical, binding]).then(([path]) => path) : physical,
      ...named.map(root => root === spelling && binding ? binding.then(folder => folder.path) : canonicalTarget(root, stop.signal))]
    return Promise.all(walks)
  }, options.deadlineMs ?? CONFINE_DEADLINE_MS)
  if (answered.settled === 'late') {
    stop.abort()
    // The target belongs to its closest root; each root walk belongs to that root.
    const closest = named.reduce((inner, root) => root.length > inner.length ? root : inner)
    holdRoots([closest], [walks[0]!])
    named.forEach((root, index) => holdRoots([root], [walks[index + 1]!]))
    throw volumeSilent(target)
  }
  if (answered.settled === 'error') throw new PathUnresolvableError(target, answered.error)
  const [canonical = target, ...real] = answered.value
  if (!real.some((base) => isWithinPath(base, canonical))) throw outsideEveryWorkspace(target)
  return canonical
}

const IGNORED_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.turbo',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  'DerivedData',
  '.gradle',
  'Pods',
  '.idea',
  '.cache',
])

const MAX_FILES_SCANNED = 40_000
const MAX_DEPTH = 12

/**
 * Subsequence match with a bias toward matches on the file name and on segment
 * boundaries, which is what makes `usrsvc` find `src/user/service.ts`.
 */
export const fuzzyScore = (candidate: string, query: string): number | null => {
  if (query.length === 0) return 0
  const haystack = candidate.toLowerCase()
  const needle = query.toLowerCase()

  let score = 0
  let cursor = 0
  let previousIndex = -1

  for (const character of needle) {
    const index = haystack.indexOf(character, cursor)
    if (index === -1) return null
    // Consecutive characters are a much stronger signal than scattered ones.
    if (index === previousIndex + 1) score += 6
    const preceding = index > 0 ? haystack[index - 1] : sep
    if (preceding === sep || preceding === '-' || preceding === '_' || preceding === '.') score += 4
    if (index === 0) score += 4
    score += 1
    previousIndex = index
    cursor = index + 1
  }

  // Prefer shallower paths and shorter names among otherwise equal matches.
  const depth = candidate.split(sep).length
  return score - depth * 0.5 - candidate.length * 0.01
}

export interface SearchOptions {
  readonly limit?: number
  readonly signal?: AbortSignal
  /**
   * Told of a folder inside the tree that would not open. The search passes
   * over it for the rest of the tree; the root is different, and raised.
   */
  readonly unreadable?: (folder: string, error: unknown) => void
}

export const searchFiles = async (
  root: string,
  query: string,
  options: SearchOptions = {},
): Promise<FileMatch[]> => {
  const limit = options.limit ?? 40
  const results: FileMatch[] = []
  let scanned = 0

  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || scanned >= MAX_FILES_SCANNED) return
    if (options.signal?.aborted) return

    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      /* The root has to be a folder, so only a project that has gone is
         nothing there. One that will not open, or is a file, is raised — "no
         files match" over it is how a project macOS will not let the app read
         (EPERM, until Files and Folders is granted) looked empty. Below the
         root, a folder removed or replaced mid-walk is nothing, and anything
         else is passed over for the rest of the tree, and reported. */
      if (depth === 0) {
        if (NOTHING_YET.has(errnoOf(error))) return
        throw error
      }
      if (NOTHING_HERE.has(errnoOf(error))) return
      options.unreadable?.(directory, error)
      return
    }

    for (const entry of entries) {
      if (scanned >= MAX_FILES_SCANNED) return
      if (entry.name.startsWith('.') && entry.name !== '.github') continue
      const full = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(entry.name)) continue
        await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      scanned += 1
      const relativePath = relative(root, full)
      const score = fuzzyScore(relativePath, query)
      if (score === null) continue
      // A hit in the file name beats the same hit buried in a directory.
      const nameBonus = fuzzyScore(basename(relativePath), query) !== null ? 8 : 0
      results.push({ path: full, relativePath, score: score + nameBonus })
    }
  }

  await walk(resolve(root), 0)
  results.sort((a, b) => b.score - a.score)
  return results.slice(0, limit)
}

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

export interface LocalFilesOptions {
  /** Recheck the admitted roots immediately before opening local content. */
  readonly roots?: (mode: 'read' | 'write', path: string) => readonly string[] | Promise<readonly string[]>
  readonly openedAlias?: ConfineOptions['openedAlias']
  /** Where a folder a search had to pass over is named. */
  readonly log?: (message: string, details?: Record<string, unknown>) => void
}

/** HarnessDesk's own reader, with the same shape a runtime's view has. */
export class LocalFiles implements RuntimeFiles {
  readonly #log: NonNullable<LocalFilesOptions['log']>
  /** Folders a search has already named: a search runs per keystroke, the line once. */
  readonly #unreadable = new Set<string>()

  constructor(private readonly options: LocalFilesOptions = {}) {
    this.#log = options.log ?? (() => {})
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const target = await this.#target(path, 'write')
    const handle = await this.#open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      this.#assertFile(path, info)
      this.#assertOneName(info)
      await handle.truncate(0)
      await handle.writeFile(data)
    } finally {
      await handle.close()
    }
  }

  async #target(path: string, mode: 'read' | 'write'): Promise<string> {
    return this.options.roots ? confinedTarget(path, await this.options.roots(mode, path), this.options) : canonicalTarget(path)
  }

  /** Reads and saves both need a regular file. */
  #assertFile(path: string, info: Stats): void {
    if (!info.isFile()) throw new Error(`${path} is not a file`)
  }

  /** A save changes every name sharing these contents, including names outside the roots. */
  #assertOneName(info: Stats): void {
    if (info.nlink !== 1) {
      throw new Error('Workspace files need exactly one filesystem link to be saved, because a save would change every other name that shares them. Open a separate copy to edit this file.')
    }
  }

  async #open(path: string, flags: number) {
    try {
      return await openAgentFile(path, flags)
    } catch (error) {
      const code = errnoOf(error)
      if (code === 'ENOTSUP') {
        throw Object.assign(new Error('Workspace file reads and saves are supported on macOS and Linux.', { cause: error }), { code })
      }
      if (process.platform === 'linux' && code === 'EACCES') {
        throw Object.assign(new Error('Linux workspace files need readable ancestor folders and permission to open the file.', { cause: error }), { code })
      }
      throw error
    }
  }

  async search(roots: readonly string[], query: string, limit: number): Promise<readonly FileMatch[]> {
    const unreadable = (folder: string, error: unknown): void => {
      if (this.#unreadable.has(folder)) return
      this.#unreadable.add(folder)
      this.#log('a folder in the project could not be searched', {
        folder,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    const pages = await Promise.all(roots.map((root) => searchFiles(root, query, { limit, unreadable })))
    return pages
      .flat()
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }

  async read(path: string, maxBytes: number): Promise<Uint8Array> {
    const handle = await this.#open(await this.#target(path, 'read'), constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      this.#assertFile(path, info)
      // A second name can make a file outside the roots look like one inside them.
      if (info.nlink !== 1) throw new Error('This file has more than one name on disk, so HarnessDesk does not open it.')
      const buffer = Buffer.alloc(Math.max(0, maxBytes))
      const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0)
      return buffer.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  }

  async list(path: string): Promise<readonly FileEntry[]> {
    const found = await readdir(path, { withFileTypes: true })
    return found.map((entry) => ({
      name: entry.name,
      kind: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
    }))
  }

  async stat(path: string): Promise<FileMetadata> {
    /* `lstat` first, for the one thing only it can see: whether the path is a
       link. `stat` follows links, so `isSymbolicLink()` on its answer was
       always false (#77). The kind is still the target's — a link to a folder
       opens as a folder — and a link whose target is gone is 'other'. */
    const link = await lstat(path)
    const info = link.isSymbolicLink() ? await stat(path).catch(() => null) : link
    return {
      kind: info?.isDirectory() ? 'directory' : info?.isFile() ? 'file' : 'other',
      isSymlink: link.isSymbolicLink(),
      modifiedAt: (info ?? link).mtimeMs,
      ...(info?.isFile() ? { size: info.size } : {}),
    }
  }

  /** Non-recursive, to match what a runtime's watch offers. */
  async watch(
    path: string,
    listener: (changedPaths: readonly string[]) => void,
  ): Promise<Unsubscribe> {
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of fsWatch(path, { signal: controller.signal })) {
          if (event.filename) listener([join(path, String(event.filename))])
        }
      } catch {
        // Aborted, or the directory went away; either way the watch is over.
      }
    })()
    return () => controller.abort()
  }
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024

/** Decodes a read as UTF-8 text, truncating past `maxBytes` rather than refusing. */
export const asText = (
  raw: Uint8Array,
  maxBytes = DEFAULT_MAX_BYTES,
): { content: string; truncated: boolean } => {
  const buffer = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  if (buffer.byteLength <= maxBytes) return { content: buffer.toString('utf8'), truncated: false }
  return { content: buffer.subarray(0, maxBytes).toString('utf8'), truncated: true }
}

/** NUL bytes and invalid UTF-8 are binary; replacement decoding can look like editable text. */
export const isBinaryFile = (raw: Uint8Array): boolean => {
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
  return bytes.includes(0) || !isUtf8(bytes)
}

/** Local readers preserve ENOENT as a code; Codex's generic RPC error carries
 * its filesystem errno in the app-server message, translated here at the host boundary. */
export const isMissingWorkspaceFileError = (error: unknown): boolean => {
  const shaped = error as { code?: unknown; rpcCode?: unknown; message?: unknown } | null
  return shaped?.code === 'ENOENT' || (
    shaped?.rpcCode === -32600 && typeof shaped.message === 'string' && /os error 2\)?$/.test(shaped.message)
  )
}

/**
 * Lists the directories under a path, for the in-app folder picker.
 *
 * Directories only, and hidden ones omitted: this exists to choose a project
 * folder, not to browse a filesystem. Defaults to the user's home so the first
 * screen is somewhere they recognise. Deliberately not confined: its purpose
 * is to pick a root, and it reveals names only.
 */
export const browseDirectories = async (
  files: RuntimeFiles,
  path?: string,
): Promise<{
  path: string
  parent: string | null
  entries: { name: string; path: string }[]
}> => {
  const target = resolve(path && path.length > 0 ? path : homedir())
  const parent = dirname(target)
  let entries: { name: string; path: string }[] = []
  try {
    const found = await files.list(target)
    entries = found
      .filter((entry) => entry.kind === 'directory' && !entry.name.startsWith('.'))
      .map((entry) => ({ name: entry.name, path: join(target, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    // An unreadable directory lists as empty rather than failing the call —
    // the user can still navigate back out of it.
  }
  return { path: target, parent: parent === target ? null : parent, entries }
}

/**
 * A folder being opened, with its name. Every open folder is a root the
 * confinement checks trust, so a relative path is refused rather than
 * resolved: `resolve` would read it against the host's working directory and
 * open whatever it led to from there. `workspace/open` and `workspace/pick`
 * both come through here.
 *
 * Kept at the spelling it was opened at, deliberately not `realpath`'d: a
 * session's own reported `cwd` is not canonicalised either, and `#boardRootOf`
 * matches a folder with no git repository against the open workspace list by
 * that same raw spelling. Canonicalising here would resolve `/tmp/demo` to
 * `/private/tmp/demo` and put a room made in the folder as opened in one none
 * of its own sessions could be found under. Where two spellings of one folder
 * genuinely need to compare as the same project — a git repository reached
 * through a link — `repo.root` already answers that canonically; that is
 * `projectRootOf`'s job in the renderer, not this one's.
 */
export const describeWorkspace = async (
  path: string,
): Promise<{ path: string; name: string }> => {
  const { path: selected, name } = await captureWorkspace(path)
  return { path: selected, name }
}

export async function captureWorkspace(path: string, expected?: WorkspaceFolderBinding) {
  const folder = await readWorkspaceFolder(path, expected)
  const selected = resolve(path)
  return { path: selected, name: basename(selected) || selected, realPath: folder.path,
    ...(folder.identity ? { folderIdentity: folder.identity } : {}) }
}

/** Editor navigation opts in to files, inside an already admitted conversation root.
 * Runtime entries are names only: reject path-shaped names and unknown kinds.
 * Confinement checks the canonical target against the admitted root.
 */
export const browseWorkspaceEntries = async (
  files: RuntimeFiles,
  root: string,
  path = root,
): Promise<{
  path: string
  parent: string | null
  entries: { name: string; path: string; kind: 'file' | 'directory' }[]
}> => {
  const target = await confine(path, [root])
  const entries = (await files.list(target))
    .filter((entry): entry is FileEntry & { kind: 'file' | 'directory' } =>
      (entry.kind === 'file' || entry.kind === 'directory') && entry.name !== '.git' &&
      entry.name.length > 0 && entry.name !== '.' && entry.name !== '..' &&
      !entry.name.includes('/') && !entry.name.includes('\\') && !entry.name.includes('\0'))
    .map((entry) => ({ name: entry.name, path: join(target, entry.name), kind: entry.kind }))
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'directory' ? -1 : 1) || a.name.localeCompare(b.name))
  return { path: target, parent: target === root ? null : dirname(target), entries }
}

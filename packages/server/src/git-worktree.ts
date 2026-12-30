import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, readdir, readFile, realpath, rm } from './plain-fs.js'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

import { HARDENED_GIT_CONFIG } from './git-hardening.js'
import { withGitMutation } from './git-mutation.js'
import { gitDirOf, readCheckout, readGit, type CheckoutReader } from './git-read.js'
import { isRevisionName } from './git-revision.js'

import type { GitWorktree, GitWorktreeCheckout, GitWorktreeInventory } from '@harnessdesk/protocol'

import { assertGitWouldRemove, assertHead, assertWorktreeInPlace, changes, commitsOnlyAt, commitsSaid, holdsSubmodules, mainEntryFolder, partlyInGitAt, readGitWorktreeList, readyToAdd, repositoryRoot, unretainedWorktreeHeads, worktreeHome, WorktreeDirtyError, WorktreePartlyInGitError, samePath, worktreeRemovalBlock } from './worktree.js'

import { gitReason } from './git-reason.js'
import { onlyInRecord, ownInRecord, submoduleCommits } from './worktree-gone.js'
import { worktreeEntryOf, type Checkout } from './worktree-entry.js'
import { assertNoOtherDisk } from './worktree-mounts.js'
import { prepareRemoval, whileLooking, whileRemoving } from './worktree-removal.js'
import { COMMITS_NAMED } from './worktree-written.js'
import { parsePorcelain } from './porcelain.js'
import { isWithinPath } from './path-confinement.js'
import { holdRoots, isMissingWorkspaceFileError, rootHeld } from './workspace.js'

/**
 * Worktrees, as a git client manages them.
 *
 * `worktree.ts` is the session plane's: HarnessDesk cuts a disposable
 * checkout for a conversation, keeps it in its own directory, and refuses to
 * remove anything it did not make. This module is the repository's own view —
 * every checkout, whoever made it, with the verbs a person expects from a git
 * client: add, remove, prune, lock, move.
 *
 * The host checks what a worktree request may change:
 *
 * - **A new worktree lands beside the repository.** The destination resolves
 *   against the main checkout's parent directory and may not leave it. A path
 *   arriving over the wire is not a place this process will write just because
 *   it is well-formed, and "beside the repository" is where every git client
 *   suggests putting one anyway.
 * - **The main checkout is never removed.** Git already refuses it; saying so
 *   first means the person reads our sentence instead of git's.
 * - **Detached commits stay reachable.** When the checkout holds the only
 *   reference, removal and pruning keep its record so a branch can be made.
 *
 * Git's own refusals also come through, including a branch already checked
 * out elsewhere, a locked worktree that will not move, or a nonempty directory.
 */

const run = promisify(execFile)

/** Copying a tree out or deleting one is not a hang; give it room. */
const SLOW = 120_000

const personGit = async (cwd: string, args: readonly string[], timeout = 20_000): Promise<string> => {
  const { stdout } = await run('git', ['-C', cwd, ...args], { timeout, maxBuffer: 16 * 1024 * 1024 })
  return stdout
}

/** Read-only queries never run the repository's own programs. */
const git = async (cwd: string, args: readonly string[], timeout = 20_000, signal?: AbortSignal): Promise<string> =>
  (await readGit(cwd, args, { timeout, maxBuffer: 16 * 1024 * 1024, ...(signal ? { signal, killSignal: 'SIGKILL' as const } : {}) })).stdout

const fail = (doing: string, error: unknown): never => {
  throw new Error(`${doing}: ${gitReason(error)}`)
}

/**
 * Git reports real paths and the caller may not: on macOS `/var` is a link to
 * `/private/var`, and a worktree must not read as foreign over that.
 */
const canonical = async (path: string): Promise<string> => {
  try {
    return await realpath(path)
  } catch {
    return resolve(path)
  }
}

const under = (path: string, base: string): boolean => {
  const isWin = process.platform === 'win32'
  const normPath = (isWin ? path.replace(/\\/g, '/') : path).replace(/\/+$/, '')
  const normBase = (isWin ? base.replace(/\\/g, '/') : base).replace(/\/+$/, '')
  const prefix = `${normBase}/`
  if (isWin ? normPath.toLowerCase() === normBase.toLowerCase() : normPath === normBase) return true
  return isWin
    ? normPath.toLowerCase().startsWith(prefix.toLowerCase())
    : normPath.startsWith(prefix)
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await realpath(path)
    return true
  } catch {
    return false
  }
}

// -------------------------------------------------------------------- list

/**
 * Everything removing this checkout would delete, and a digest of it.
 *
 * Two things live here that a status count alone misses. **Ignored files go
 * too**: `git worktree remove` deletes them without being forced, so a
 * checkout holding `.env.local` reads as clean and is emptied silently — the
 * inventory names them instead. And the **digest** is what a removal is
 * confirmed against: the caller echoes back the one it was shown, so work
 * that appeared between the looking and the clicking cannot be discarded on
 * the strength of a number that is no longer true.
 *
 * Ignored directories stay collapsed in the displayed inventory. The digest
 * includes their descendants.
 *
 * **What the digest holds of a file depends on whose it is.** What git reports
 * as changed, tracked or not, is somebody's own work: it is held to the file's
 * mode, identity, size and both times, ctime among them because a write moves
 * it and setting mtime cannot put it back. Individually ignored files get
 * the same treatment. Inside an ignored folder, tools often rewrite caches
 * and build output while a person decides. The digest there holds path,
 * type, size and mode, and the folders it reads through by mode and identity.
 * Discarding a kept worktree asks for more (`exactIgnored`): nobody works in
 * that folder, so any write there since its review is news.
 *
 * **The whole reading has a deadline**, git and disk together. A stalled mount
 * under an ignored folder holds a git listing, or a call to the disk, for as
 * long as the mount stays silent, and a removal that waited for it would never
 * answer. At the deadline the git children are killed and the reading is
 * refused, so a removal refuses with it and takes nothing it did not list.
 */
const SHOWN = 40

/** The longest one reading may take in all, matching the timeout of every other read here. */
const INVENTORY_DEADLINE_MS = 20_000

export interface InventoryOptions {
  /** How long the whole reading may take; a test shortens it. */
  readonly deadlineMs?: number
  /** The conversation dialog lists every uncommitted path. */
  readonly allChanges?: boolean
  /** The caller sorts what is ignored before it shows a part of it. */
  readonly allIgnored?: boolean
  /**
   * Discarding a kept worktree treats any ignored file edited after its review
   * as changed, a tool's cache included, and says when a repository is inside.
   */
  readonly exactIgnored?: boolean
  /** Git's entry for the worktree in this folder, when a removal has moved the folder and the two no longer lead to each other. */
  readonly entry?: string
}

/** What a reading that ran out of time is refused with: the consequence, in the words a removal reports it. */
const unfinished = (): Error => new Error("Couldn't list what this worktree holds in time; nothing was removed.")

/** Rejects when the signal does. Work waiting on a call nobody can cancel is not waited for. */
const ended = (signal: AbortSignal): Promise<never> => new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason)
  else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
})

/**
 * How an inventory asks Git about one checkout. A worktree's folder and entry
 * are known, so Git is told both and finds neither: the reading holds in a
 * folder a removal has moved aside, and no setting leads it to another one.
 */
interface InventoryGit {
  readonly root: string
  readonly gitDir: string | null
  run(args: readonly string[]): Promise<string>
  command(args: readonly string[]): { readonly argv: readonly string[]; readonly env?: NodeJS.ProcessEnv }
}

/** NUL records arrive incrementally, without buffering a whole tree listing. */
const inventoryGitFields = async function* (source: InventoryGit, args: readonly string[], signal: AbortSignal): AsyncGenerator<string> {
  signal.throwIfAborted()
  const { argv, env } = source.command(args)
  const child = spawn('git', argv, {
    ...(env ? { env } : {}),
    // The consumer pauses this stream for metadata checks. A wall-clock
    // deadline of this child's own would charge that work to Git while its
    // pipe is blocked; the deadline is the whole reading's, and ends the child.
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  // Killed where it stands, not when the consumer next asks for a field: a
  // consumer waiting on the disk may never ask again.
  const stop = (): void => { if (child.exitCode === null && !child.killed) child.kill('SIGKILL') }
  signal.addEventListener('abort', stop, { once: true })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-8_192) })
  const finished = new Promise<Error | null>((resolve) => {
    child.once('error', resolve)
    // Of a folder it may not open Git only warns. A known checkout is read whole or not at all.
    child.once('close', (code, killedBy) => resolve(code === 0 && !(source.gitDir && stderr.trim()) ? null
      : new Error(stderr.trim() || `Git inventory listing stopped (${killedBy ?? code}).`)))
  })
  try {
    let pending: Buffer = Buffer.alloc(0)
    for await (const chunk of child.stdout) {
      const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk as Buffer
      let start = 0
      for (let end = bytes.indexOf(0); end !== -1; end = bytes.indexOf(0, start)) {
        signal.throwIfAborted()
        yield bytes.subarray(start, end).toString('utf8')
        start = end + 1
      }
      pending = Buffer.from(bytes.subarray(start))
    }
    signal.throwIfAborted()
    const error = await finished
    if (error) throw error
    if (pending.length) throw new Error('Git inventory listing ended before its last path was complete.')
  } finally {
    signal.removeEventListener('abort', stop)
    if (child.exitCode === null && !child.killed) child.kill()
    // After the deadline the child is not waited for: one stuck in the kernel on
    // a mount that stopped answering exits when the mount does, and nothing
    // here depends on that.
    if (!signal.aborted) await finished
  }
}

/** What of an entry the digest holds, and what of each folder the entry is read through. */
interface Holding {
  readonly entry: (info: BigIntStats | null) => string
  readonly folder: (info: BigIntStats | null) => string
  /** An entry that is no longer there stands for nothing, instead of standing for its absence. */
  readonly skipsAbsent: boolean
}

const metadataText = (info: BigIntStats | null): string => info
  ? `${info.mode}\0${info.dev}\0${info.ino}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}`
  : 'missing'

const kindOf = (info: BigIntStats): string =>
  info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'

/** Changed work: everything a write, a replacement or a chmod moves. */
const EXACT: Holding = { entry: metadataText, folder: metadataText, skipsAbsent: false }

/**
 * What an ignored folder holds, when discarding a kept worktree: as exact as
 * changed work, without the second look at the end that changed work gets. A
 * dependency folder read twice would run out the deadline.
 */
const EXACT_IGNORED: Holding = { ...EXACT }

/** Ignored files: what is there, its size and mode, never when something last touched it. */
const IGNORED: Holding = {
  // A folder's size and times move with every name made or removed in it.
  entry: (info) => !info ? 'missing' : info.isDirectory() ? `folder\0${info.mode}` : `${kindOf(info)}\0${info.size}\0${info.mode}`,
  folder: (info) => info ? `${info.mode}\0${info.dev}\0${info.ino}` : 'missing',
  skipsAbsent: true,
}

const inventoryMetadata = async (path: string, text: (info: BigIntStats | null) => string, disk: InventoryDisk) => {
  const info = await disk(() => lstat(path, { bigint: true })).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  })
  return { info, text: text(info) }
}
type ParentMetadata = Map<string, ReturnType<typeof inventoryMetadata>>

/** A replaced directory leaves its former descendants absent from this checkout. */
const inventoryEntry = async (root: string, path: string, parents: ParentMetadata, holding: Holding, disk: InventoryDisk) => {
  const parts = path.replace(/\/$/, '').split('/')
  let at = root
  for (const [index, part] of parts.entries()) {
    at = join(at, part)
    if (index === parts.length - 1) return inventoryMetadata(at, holding.entry, disk)
    let pending = parents.get(at)
    if (!pending) {
      pending = inventoryMetadata(at, holding.folder, disk)
      parents.set(at, pending)
    }
    const entry = await pending
    // Inspect each parent before reading below it. A link is an entry of its
    // own, never a directory through which to read a former child's contents.
    if (!entry.info?.isDirectory()) return { info: null, text: 'missing' }
  }
  return { info: null, text: 'missing' }
}

type InventoryDisk = <T>(read: () => Promise<T>) => Promise<T>

export class WorktreeInventoryChanged extends Error {
  readonly wireCode = 'worktreeChanged'
  constructor(message = 'The worktree changed while reading its inventory. Review it again.') { super(message) }
}

const ignoredFiles = ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']
const inventoryStatus = ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=dirty']

/** Keep empty gitlinks as well as initialized ones. Never follow a checkout symlink. */
const inventorySubmodules = async (source: InventoryGit, signal: AbortSignal, disk: InventoryDisk) => {
  const { root } = source
  const links = new Set<string>()
  for await (const record of inventoryGitFields(source, ['ls-files', '--stage', '-z'], signal)) {
    const tab = record.indexOf('\t')
    if (tab >= 0 && record.startsWith('160000 ')) links.add(record.slice(tab + 1))
  }
  const modules = new Map<string, string | null>()
  for (const link of links) {
    if (!link.split('/').every(part => part && part !== '..' && part !== '.') || !isWithinPath(root, join(root, link))) {
      throw new Error('The submodule checkout layout cannot be read.')
    }
    const { info, text } = await inventoryEntry(root, `${link}/.git`, new Map(), EXACT, disk)
    if (info && !info.isFile() && !info.isDirectory()) throw new Error('The submodule checkout layout cannot be read.')
    modules.set(link, info ? text : null)
  }
  return modules
}

const inventoryStaged = async (source: InventoryGit, signal: AbortSignal) => {
  const digest = createHash('sha256')
  // Compare only staged changes, then retain every conflict stage separately.
  for (const args of [
    ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv', '-z'],
    ['ls-files', '--unmerged', '-z'],
  ]) {
    digest.update('\0')
    for await (const field of inventoryGitFields(source, args, signal)) digest.update(field).update('\0')
  }
  return digest.digest('hex')
}

interface InventoryChecks {
  readonly listings: (() => Promise<void>)[]
  readonly final: (() => Promise<void>)[]
  /** The submodules in its folder, by their folder and their repository. */
  readonly submodules: { readonly folder: string; readonly entry: string }[]
}

/** Reads one checkout, and keeps its reader open until `then` has run the checks that come last. */
const withInventoryGit = async <T>(path: string, entry: string | null, signal: AbortSignal, then: (source: InventoryGit) => Promise<T>): Promise<T> => {
  if (entry) return readCheckout({ folder: path, entry }, { signal, killSignal: 'SIGKILL', timeout: 0, maxBuffer: 16 * 1024 * 1024 }, (git: CheckoutReader) => then(git))
  const root = await realpath(path)
  return then({ root, gitDir: null, run: args => git(root, args, undefined, signal), command: args => ({ argv: ['-C', root, ...HARDENED_GIT_CONFIG, ...args] }) })
}

const readCheckoutInventory = async <T>(
  path: string, entry: string | null, signal: AbortSignal, disk: InventoryDisk, checks: InventoryChecks,
  options: InventoryOptions, depth: number, then: (held: GitWorktreeInventory) => Promise<T>,
): Promise<T> => withInventoryGit(path, entry, signal, async source => {
  const root = await disk(() => realpath(path))
  if (depth >= 16 || (depth > 0 && !samePath(root, path))) throw new Error('The submodule checkout layout cannot be read.')
  const changes: { path: string; status: string }[] = []
  const ignored: string[] = []
  let holdsRepository = false

  // A rule that ignores a whole directory earns a folder entry. A directory
  // whose contents alone are ignored still names the individual files.
  const readRevision = async () => depth === 0 ? '' : source.gitDir
    ? `${await disk(() => readFile(join(source.gitDir!, 'HEAD'), 'utf8'))}${await source.run(['rev-parse', '--revs-only', 'HEAD'])}`
    : source.run(['rev-parse', '--revs-only', 'HEAD'])
  const [out, submodules, staged, revision] = await Promise.all([
    source.run(inventoryStatus),
    inventorySubmodules(source, signal, disk),
    inventoryStaged(source, signal),
    readRevision(),
  ])
  for (const entry of parsePorcelain(out)) {
    if (entry.index === '!' && entry.worktree === '!') ignored.push(entry.path)
    else changes.push({ path: entry.path, status: `${entry.index}${entry.worktree}` })
  }

  // Over the whole inventory, not the shown slice: a change beyond the cap
  // still has to invalidate a confirmation.
  const digest = createHash('sha256')
  digest.update(out).update('\0').update(staged).update('\0').update(revision)
  for (const change of changes) digest.update(`${change.status}\u0000${change.path}\u0000`)
  for (const entry of ignored) digest.update(`!!\u0000${entry}\u0000`)
  // Git can collapse wholly ignored directories even with all untracked
  // paths requested. Ask for every ignored file separately for the digest.
  const fingerprint = async (file: string, parents: ParentMetadata, holding: Holding) => {
    const { info, text } = await inventoryEntry(root, file, parents, holding, disk)
    if (options.exactIgnored && !holdsRepository && info) {
      if (/(?:^|\/)\.git(?:\/|$)/i.test(file)) holdsRepository = true
      else if (file.endsWith('/HEAD') && !info.isDirectory()) {
        // Bare repositories have no .git marker. Check for their object store
        // without opening HEAD or following links in the folder.
        const objects = await inventoryEntry(root, `${file.slice(0, -4)}objects`, parents, holding, disk)
        holdsRepository ||= objects.info?.isDirectory() === true || objects.info?.isSymbolicLink() === true
      }
    }
    // No contents need opening, including large, unreadable or replaced files:
    // what `holding` keeps of the metadata stands for them. For changed work
    // that includes ctime, which a write moves and setting mtime cannot restore.
    return {
      file,
      text: info === null && holding.skipsAbsent ? '' : `${file}\0${text}\0`,
      present: info !== null,
      directory: info?.isDirectory() ?? false,
    }
  }
  type Fingerprint = Awaited<ReturnType<typeof fingerprint>>
  const include = async (
    entry: Fingerprint, concurrency: number, parents: ParentMetadata, holding: Holding,
    onFile?: (file: Fingerprint) => void,
  ): Promise<string> => {
    if (!entry.directory) {
      if (entry.present) onFile?.(entry)
      return entry.text
    }
    // Each subtree has its own digest, so parallel siblings cannot reorder
    // the confirmation. Divide the batch's worker budget among its subtrees.
    const subtree = createHash('sha256').update(entry.text)
    // Git leaves nested repositories as a single directory. Include every
    // descendant's metadata; a symbolic link is never a directory to descend.
    const prefix = entry.file.replace(/\/$/, '')
    const names = (await disk(() => readdir(join(root, prefix))).catch((error: NodeJS.ErrnoException) => {
      // What a tool makes again may be gone by the time it is read: nothing of it is left to take.
      if (holding.skipsAbsent && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return []
      throw error
    })).sort()
    for (let start = 0; start < names.length; start += concurrency) {
      for (const text of await readBatch(names.slice(start, start + concurrency).map((name) => `${prefix}/${name}`), holding, concurrency, onFile)) {
        subtree.update(text)
      }
    }
    const again = (await fingerprint(entry.file, parents, holding)).text
    if (again === '' && holding.skipsAbsent) return ''
    if (again !== entry.text) throw new WorktreeInventoryChanged()
    checks.listings.push(async () => {
      if ((await fingerprint(entry.file, new Map(), holding)).text !== entry.text) throw new WorktreeInventoryChanged()
      const now = (await disk(() => readdir(join(root, prefix)))).sort()
      if (now.length !== names.length || now.some((name, index) => name !== names[index])) throw new WorktreeInventoryChanged()
    })
    return `${entry.text}${subtree.digest('hex')}\0`
  }
  const recheckParents = async (parents: ParentMetadata, holding: Holding, concurrency: number) => {
    const ancestors = [...parents]
    for (let start = 0; start < ancestors.length; start += concurrency) {
      await Promise.all(ancestors.slice(start, start + concurrency).map(async ([path, before]) => {
        if ((await inventoryMetadata(path, holding.folder, disk)).text !== (await before).text) throw new WorktreeInventoryChanged()
      }))
    }
  }
  const exactEntries = new Map<string, string>()
  const readBatch = async (
    files: string[], holding: Holding, concurrency = 64, onFile?: (file: Fingerprint) => void,
  ): Promise<string[]> => {
    // A reading that has run out of time asks nothing more of the disk.
    signal.throwIfAborted()
    // Cache promises as well as their metadata text: siblings share the
    // in-flight parent check, and every cached ancestor is checked again
    // after the batch (including any nested traversal) has finished.
    const parents: ParentMetadata = new Map()
    const entries = await Promise.all(files.map((file) => fingerprint(file, parents, holding)))
    if (holding === EXACT) for (const entry of entries) exactEntries.set(entry.file, entry.text)
    const share = Math.max(1, Math.floor(concurrency / Math.max(1, files.length)))
    const texts = await Promise.all(entries.map((entry) => include(entry, share, parents, holding, onFile)))
    await recheckParents(parents, holding, concurrency)
    return texts
  }
  const reportedChanges = new Set(changes.map((change) => change.path))
  const changedFiles = [...reportedChanges].filter(file => !submodules.has(file)).sort()
  for (let start = 0; start < changedFiles.length; start += 64) {
    for (const text of await readBatch(changedFiles.slice(start, start + 64), EXACT)) digest.update(text)
  }
  digest.update('\0ignored\0')
  // Bound metadata reads while retaining Git's record order in the digest.
  const ignoredPaths = createHash('sha256')
  const individuallyIgnored = new Set(ignored.filter(file => !file.endsWith('/')))
  let batch: string[] = []
  const flush = async (): Promise<void> => {
    const texts = await readBatch(batch, options.exactIgnored ? EXACT_IGNORED : IGNORED)
    for (const [index, text] of texts.entries()) {
      if (text) ignoredPaths.update(batch[index]!).update('\0')
      digest.update(text)
    }
    batch = []
  }
  for await (const file of inventoryGitFields(source, ignoredFiles, signal)) {
    if (individuallyIgnored.has(file)) {
      await flush()
      for (const text of await readBatch([file], EXACT)) digest.update(text)
      ignoredPaths.update(file).update('\0')
      continue
    }
    batch.push(file)
    if (batch.length === 64) await flush()
  }
  await flush()

  const finish = async (): Promise<T> => {
    if (holdsRepository) digest.update('\0nested repository\0')
    return then({
      changes,
      ignored,
      changeCount: changes.length,
      ignoredCount: ignored.length,
      ...(holdsRepository ? { holdsRepository } : {}),
      stateId: digest.digest('hex').slice(0, 32),
    })
  }
  // Each submodule's reader stays open inside the one before it, until the last checks are done.
  const links = [...submodules]
  const readLinks = async (at: number): Promise<T> => {
    const next = links[at]
    if (!next) return finish()
    const [link, identity] = next
    if (identity === null) {
      // Git reports the gitlink, but never lists files put in its empty directory.
      const files = new Map<string, string>()
      await readBatch([link], EXACT, 64, ({ file, text }) => files.set(file, text))
      for (const file of [...files.keys()].sort()) {
        if (!reportedChanges.has(file)) changes.push({ path: file, status: '??' })
        digest.update(files.get(file)!)
      }
      return readLinks(at + 1)
    }
    const folder = join(root, link), own = source.gitDir ? await disk(() => gitDirOf(folder)) : null
    if (own) checks.submodules.push({ folder, entry: own })
    return readCheckoutInventory(folder, own, signal, disk, checks, options, depth + 1, async child => {
      digest.update('\0submodule\0').update(link).update('\0').update(identity).update('\0').update(child.stateId)
      for (const change of child.changes) changes.push({ path: `${link}/${change.path}`, status: change.status })
      for (const file of child.ignored) ignored.push(`${link}/${file}`)
      if (options.exactIgnored) holdsRepository = true
      return readLinks(at + 1)
    })
  }

  const shownIgnoredPaths = ignoredPaths.digest('hex')
  checks.listings.push(async () => {
    if (!samePath(await disk(() => realpath(path)), root)) throw new WorktreeInventoryChanged()
    const paths = createHash('sha256')
    const listIgnored = async () => {
      for await (const file of inventoryGitFields(source, ignoredFiles, signal)) paths.update(file).update('\0')
    }
    const [modules] = await Promise.all([
      inventorySubmodules(source, signal, disk),
      listIgnored(),
    ])
    if (paths.digest('hex') !== shownIgnoredPaths || modules.size !== submodules.size ||
      [...submodules].some(([link, identity]) => modules.get(link) !== identity)) throw new WorktreeInventoryChanged()
  })
  checks.final.push(async () => {
    const [status, stagedNow, revisionNow] = await Promise.all([
      source.run(inventoryStatus), inventoryStaged(source, signal), readRevision(),
    ])
    if (out !== status || staged !== stagedNow || revision !== revisionNow) throw new WorktreeInventoryChanged()
    const files = [...exactEntries.keys()]
    for (let start = 0; start < files.length; start += 64) {
      const parents: ParentMetadata = new Map()
      const entries = await Promise.all(files.slice(start, start + 64).map(file => fingerprint(file, parents, EXACT)))
      if (entries.some(entry => exactEntries.get(entry.file) !== entry.text)) throw new WorktreeInventoryChanged()
      await recheckParents(parents, EXACT, 64)
    }
  })

  return readLinks(0)
})

const readInventory = async (path: string, signal: AbortSignal, disk: InventoryDisk, options: InventoryOptions): Promise<GitWorktreeInventory> => {
  const checks: InventoryChecks = { listings: [], final: [], submodules: [] }
  // Any checkout but a worktree (the main one, a folder Git lost) is found by Git as before.
  const entry = options.entry ?? await worktreeEntryOf(path).then(found => found.entry, () => null)
  const held = await readCheckoutInventory(path, entry, signal, disk, checks, options, 0, async found => {
    // Finish the slow listings for the entire tree before its last status,
    // staged records and exact fingerprints. Limit parallel checkout reads.
    for (const phase of [checks.listings, checks.final]) {
      for (let start = 0; start < phase.length; start += 4) {
        await Promise.all(phase.slice(start, start + 4).map(check => check()))
      }
    }
    return found
  })
  const shown = { ...held, changes: options.allChanges ? held.changes : held.changes.slice(0, SHOWN), ignored: options.allIgnored ? held.ignored : held.ignored.slice(0, SHOWN) }
  if (!entry) return shown
  // What only Git's entry for the worktree names goes with it as the files do, and no status lists it: a yes covers those that were shown.
  // One Git cannot read keeps this way out, and the question says so.
  const history = await commitsOnlyAt({ folder: path, entry }).catch(() => ({ commits: [], ids: [], unread: 'Git could not read its history' })), { ids, unread } = history
  // Discard says of any repository inside that its commits go.
  const top = await realpath(path), inside = options.exactIgnored ? { ids: [], named: [] }
    : await submoduleCommits({ folder: path, entry }, checks.submodules.map(({ folder, entry }) => ({ name: relative(top, folder), entry })))
  if (!ids.length && unread === undefined && !inside.ids.length) return shown
  return {
    ...shown,
    ...commitsSaid(history),
    ...(unread === undefined ? {} : { commitsUnread: unread }),
    ...(inside.ids.length ? { submoduleCommits: { named: inside.named, count: inside.ids.length } } : {}),
    // Of all of them, not of those it names: what comes beyond the list was not shown either.
    stateId: createHash('sha256').update(JSON.stringify([held.stateId, ids, unread ?? null, inside.ids])).digest('hex'),
  }
}

/** Our own deletions wait for it, as for every other look with a time limit. */
export const inventory = (path: string, options: InventoryOptions = {}): Promise<GitWorktreeInventory> => whileLooking(() => inventoryNow(path, options))

const inventoryNow = async (path: string, options: InventoryOptions): Promise<GitWorktreeInventory> => {
  if (rootHeld(path)) throw unfinished()
  const deadline = new AbortController()
  const pending = new Set<Promise<unknown>>()
  const disk: InventoryDisk = <T>(read: () => Promise<T>): Promise<T> => {
    deadline.signal.throwIfAborted()
    const call = read()
    pending.add(call)
    void call.then(() => pending.delete(call), () => pending.delete(call))
    return call
  }
  const timer = setTimeout(() => deadline.abort(unfinished()), options.deadlineMs ?? INVENTORY_DEADLINE_MS)
  try {
    const reading = readInventory(path, deadline.signal, disk, options)
    // Once the deadline has answered, what the stopped work says on its way down has no one to hear it.
    reading.catch(() => {})
    return await Promise.race([reading, ended(deadline.signal)])
  } catch (error) {
    // The deadline's own words, whatever the work it stopped reported.
    if (deadline.signal.aborted) {
      if (pending.size) holdRoots([resolve(path)], [...pending])
      throw deadline.signal.reason
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * How many files a checkout is holding uncommitted, untracked included.
 * Null when the tree could not be read at all — a prunable entry whose
 * directory is gone — because that is not the same fact as a clean tree.
 */
const dirtyCount = async (path: string): Promise<number | null> => {
  try {
    const out = await git(path, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
    return parsePorcelain(out).length
  } catch {
    return null
  }
}

/**
 * Every checkout of the repository `root` belongs to. Git lists the main
 * worktree first, which is how `isMain` is known; `managed` is asked of the
 * session plane's own directory, so a row can say what it is about to remove.
 *
 * The main row carries the folder someone works in, as the session plane's
 * listing does, where git names a git directory instead — a submodule's
 * `.git/modules/<name>`, the directory a `--separate-git-dir` checkout keeps
 * apart. That row is what "Open" opens, what a new worktree is made beside,
 * and the key the session plane's own directory is found by, so naming git's
 * bookkeeping there opened it as a workspace, put new worktrees inside
 * `.git/modules`, and read HarnessDesk's own as foreign.
 */
export const list = async (root: string, stateDir: string): Promise<GitWorktree[]> => {
  const records = await readGitWorktreeList(root)
  if (records.length === 0) return []
  const here = await canonical(root)
  const listed = records[0]!.path
  // Only a path that is not the folder is replaced, so an ordinary repository
  // answers byte for byte as git does.
  const folder = await repositoryRoot(root)
  if (folder === null && !records[0]!.bare) throw new Error('This repository has no valid main checkout to sit beside.')
  const main = folder === null ? listed : await mainEntryFolder(listed, folder)
  const home = await worktreeHome(main, stateDir)
  return Promise.all(
    records.map(async (record, index) => {
      const path = index === 0 ? main : record.path
      return {
        path,
        branch: record.branch,
        head: record.head,
        isMain: index === 0,
        isCurrent: samePath(await canonical(path), here),
        bare: record.bare,
        detached: record.detached,
        locked: record.locked,
        prunable: record.prunable,
        managed: under(path, home),
        // A bare repository has no working tree to be dirty, and a prunable
        // entry has no directory left to read; neither is worth a git call.
        dirty: record.bare || record.prunable ? null : await dirtyCount(path),
      }
    }),
  )
}

/** The one entry a verb is about, found by path however it was spelled. */
const find = async (worktrees: readonly GitWorktree[], path: string): Promise<GitWorktree | null> => {
  const target = await canonical(path)
  // A link left where another worktree was resolves to this one as well.
  const exact = worktrees.find(entry => samePath(entry.path, target))
  if (exact) return exact
  for (const entry of worktrees) {
    if (samePath(await canonical(entry.path), target)) return entry
  }
  return null
}

/**
 * What goes with Git's record of a worktree whose folder is gone. The folder
 * has nothing to lose any more, and the record can: what is staged in it, and
 * commits nothing else names. Its files keep the names they had there.
 */
const recordInventory = async (root: string, path: string): Promise<GitWorktreeInventory> => {
  const { entries, own, staged, unread } = await ownInRecord(root, path), names = (kind: string) => own.filter(one => one.startsWith(kind)).map(one => one.slice(kind.length))
  const changes = names('staged ').map(file => ({ path: file, status: 'M ' })), all = names('commit '), ids = all.filter(one => !one.includes(' in ')), inside = all.filter(one => one.includes(' in '))
  const said = ids.length ? (await Promise.all(entries.map(entry => commitsOnlyAt({ folder: root, entry })))).flatMap(({ commits }) => commits) : []
  const commits = ids.slice(0, COMMITS_NAMED).map(id => said.find(line => line.startsWith(`${id} `)) ?? id)
  return {
    changes, ignored: [], changeCount: changes.length, ignoredCount: 0, ...commitsSaid({ commits, ids }), ...(inside.length ? { submoduleCommits: { named: inside.slice(0, COMMITS_NAMED), count: inside.length } } : {}), ...(unread === undefined ? {} : { commitsUnread: unread }),
    stateId: own.length || unread !== undefined ? createHash('sha256').update(JSON.stringify([own, staged, unread ?? null])).digest('hex') : 'gone',
  }
}

/**
 * The inventory for one of this repository's worktrees, by path. The lookup
 * is the confinement: a path this repository does not claim is refused
 * before anything reads inside it.
 */
export const inventoryOf = async (
  root: string,
  path: string,
  stateDir: string,
): Promise<GitWorktreeInventory> => {
  assertWorktreeInPlace(path)
  const entry = await find(await list(root, stateDir), path)
  if (!entry) throw new Error(`${path} is not a worktree of this repository.`)
  const target = await canonical(entry.path)
  const held = entry.prunable
    ? await recordInventory(root, target)
    : await inventory(target)
  const removalBlocked = entry.isMain ? undefined : await worktreeRemovalBlock(root, target, stateDir)
  const partly = entry.isMain || entry.bare || entry.prunable ? null : await partlyInGitAt(await worktreeEntryOf(target))
  return { ...held, removalBlocked, ...(partly ? { partlyInGit: partly } : {}) }
}

// ------------------------------------------------------------- destinations

/**
 * Where a worktree may land: beside the repository, under the main
 * checkout's parent. A relative path is read against that parent — which is
 * how the dialog offers it — and an absolute one must already be inside it.
 * A path inside another checkout is refused separately: git allows it, but
 * each tree then shows the other as untracked clutter forever.
 */
/**
 * The real path a destination names, resolving the links along the way.
 *
 * `realpath` refuses a path that does not exist yet, and a new worktree's
 * folder never does — so resolving it means finding the deepest ancestor
 * that *is* there, resolving that, and putting the missing components back.
 * Without this the containment test is lexical again, and a symlinked
 * ancestor walks straight out of it: with `beside/link -> /elsewhere`,
 * `link/added` passes the test and materialises in `/elsewhere/added`.
 */
export const canonicalDestination = async (path: string): Promise<string> => {
  const target = resolve(path)
  const missing: string[] = []
  let walk = target
  for (;;) {
    try {
      return join(await realpath(walk), ...missing.reverse())
    } catch {
      const up = dirname(walk)
      // The root exists on any sane filesystem; this is the belt to that brace.
      if (up === walk) return target
      /* `basename`, not `walk.slice(up.length + 1)`: the arithmetic assumes the
         parent does not already end in a separator, and at the filesystem root
         it does — `dirname('/app')` is `'/'`, so the slice started one
         character late and `/app` resolved to `/pp`. A repository checked out
         at `/app` or `/workspace` has the root as its parent, so every worktree
         it makes walked through this. */
      missing.push(basename(walk))
      walk = up
    }
  }
}

const destination = async (
  worktrees: readonly GitWorktree[],
  path: string,
): Promise<string> => {
  const trimmed = path.trim()
  if (trimmed.length === 0) throw new Error('A worktree needs a folder to live in.')
  if (trimmed.startsWith('-')) throw new Error(`"${trimmed}" is not a usable folder name.`)
  const main = worktrees[0]?.path
  if (!main) throw new Error('This repository has no main checkout to sit beside.')
  const beside = dirname(await canonical(main))
  const target = await canonicalDestination(isAbsolute(trimmed) ? trimmed : resolve(beside, trimmed))
  if (samePath(target, beside) || !under(target, beside)) {
    throw new Error(`New worktrees are made beside the repository, under ${beside}.`)
  }
  for (const entry of worktrees) {
    const existing = await canonical(entry.path)
    if (under(target, existing)) {
      throw new Error(
        `${target} is inside the checkout at ${entry.path}; a worktree beside it keeps the two out of each other's status.`,
      )
    }
  }
  if (await exists(target)) throw new Error(`${target} already exists.`)
  return target
}

// --------------------------------------------------------------------- add

/** A branch name, judged by git itself. */
const checkBranchName = async (root: string, name: string): Promise<void> => {
  if (name.startsWith('-')) throw new Error(`"${name}" is not a usable branch name.`)
  try {
    await git(root, ['check-ref-format', '--branch', name])
  } catch {
    throw new Error(`"${name}" is not a usable branch name.`)
  }
}

/** A revision this module will hand to git, confirmed to name a commit. */
const resolveCommitish = async (root: string, ref: string): Promise<string> => {
  if (!isRevisionName(ref)) {
    throw new Error(`"${ref}" is not a usable revision name.`)
  }
  try {
    return (await git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim()
  } catch {
    throw new Error(`"${ref}" does not name a commit in this repository.`)
  }
}

/**
 * Adds a worktree: on a branch made for it, on one that already exists, or
 * detached at a commit. Git refuses a branch already checked out somewhere
 * else, and says where — that refusal is the right one, so it is passed on
 * rather than pre-empted.
 */
export const add = async (
  root: string,
  path: string,
  checkout: GitWorktreeCheckout,
  stateDir: string,
): Promise<{ path: string; branch: string | null }> => {
  const worktrees = await list(root, stateDir)
  const target = await destination(worktrees, path)

  let args: string[]
  let branch: string | null
  switch (checkout.kind) {
    case 'new': {
      await checkBranchName(root, checkout.branch)
      const base = checkout.base ? await resolveCommitish(root, checkout.base) : null
      args = ['worktree', 'add', '-b', checkout.branch, target, ...(base ? [base] : [])]
      branch = checkout.branch
      break
    }
    case 'existing': {
      await checkBranchName(root, checkout.branch)
      await resolveCommitish(root, checkout.branch)
      args = ['worktree', 'add', target, checkout.branch]
      branch = checkout.branch
      break
    }
    case 'detach': {
      const at = await resolveCommitish(root, checkout.at)
      args = ['worktree', 'add', '--detach', target, at]
      branch = null
      break
    }
    default:
      throw new Error('That is not a way to check a worktree out.')
  }

  // Checked again against the resolved path, immediately before the write:
  // between the test above and here, a link could have been laid down.
  if (!samePath(await canonicalDestination(target), target)) {
    throw new Error(`${target} moved while it was being checked; nothing was created.`)
  }
  await readyToAdd(root)
  try {
    await personGit(root, args, SLOW)
  } catch (error) {
    fail('Could not add the worktree', error)
  }
  return { path: target, branch }
}

/** What an inventory amounts to, in the words a refusal uses. */
const said = (held: GitWorktreeInventory): string => {
  const parts: string[] = []
  if (held.changeCount > 0) {
    parts.push(`${held.changeCount} uncommitted file${held.changeCount === 1 ? '' : 's'}`)
  }
  if (held.ignoredCount > 0) {
    parts.push(`${held.ignoredCount} ignored file${held.ignoredCount === 1 ? '' : 's'} or folder${held.ignoredCount === 1 ? '' : 's'}`)
  }
  const commits = held.commitCount ?? held.commits?.length ?? 0
  if (commits > 0) parts.push(`${commits} commit${commits === 1 ? '' : 's'} no branch has`)
  if (held.submoduleCommits) parts.push(`${held.submoduleCommits.count} commit${held.submoduleCommits.count === 1 ? '' : 's'} of a submodule that no branch it fetched has`)
  if (held.commitsUnread !== undefined) parts.push('commits that could not be looked for')
  return parts.join(' and ')
}

// ------------------------------------------------------------------ remove

/** `assertUnused` throws while something runs in the folder. It is asked with nothing between it and the removal. */
interface RemoveOptions extends InventoryOptions {
  readonly assertUnused?: (path: string) => void
  /** The `id` of the files Git has only in part that the person said may go. */
  readonly partlyInGit?: string
}

/**
 * Removes a worktree. The main checkout refuses always; a worktree holding
 * uncommitted work refuses unless `force`, with the files named — the same
 * bargain the session plane makes, and the same error class, so the two
 * surfaces say it the same way. The branch is kept: cheap to keep, expensive
 * to lose, and `git branch -d` is one gesture away for a person who decided.
 */
export const remove = async (
  root: string,
  path: string,
  force: boolean,
  expect: string | undefined,
  stateDir: string,
  options: RemoveOptions = {},
): Promise<{ branch: string | null }> => withGitMutation(await repositoryRoot(root) ?? root,
  () => removeInRepository(root, path, force, expect, stateDir, options))

const removeInRepository = async (
  root: string,
  path: string,
  force: boolean,
  expect: string | undefined,
  stateDir: string,
  { assertUnused, partlyInGit, ...inventoryOptions }: RemoveOptions,
): Promise<{ branch: string | null }> => {
  assertWorktreeInPlace(path)
  const worktrees = await list(root, stateDir)
  const entry = await find(worktrees, path)
  if (!entry) throw new Error(`${path} is not a worktree of this repository.`)
  if (entry.isMain) throw new Error('That is the repository’s main checkout; it cannot be removed.')
  if (entry.locked) {
    throw new Error(
      entry.locked.reason
        ? `That worktree is locked (${entry.locked.reason}). Unlock it first.`
        : 'That worktree is locked. Unlock it first.',
    )
  }

  const target = await canonical(entry.path)
  /** Everything that would be lost, against what the person was shown. `at` is where the folder stands now. */
  const look = async (at: Checkout | null): Promise<GitWorktreeInventory> => {
    const held = entry.prunable ? await recordInventory(root, target) : await inventory(at?.folder ?? target, at ? { ...inventoryOptions, entry: at.entry } : inventoryOptions)
    // Anything worth losing has to be confirmed against the inventory the
    // caller actually saw. `force` says "discard tracked work"; this says
    // "and here is exactly what I was shown" — without it, a boolean minted
    // from a stale count is standing authority over whatever is there now.
    if (held.changeCount === 0 && held.ignoredCount === 0 && !held.commits && !held.submoduleCommits && held.commitsUnread === undefined) return held
    if (!expect) {
      throw new Error(
        `${target} has ${said(held)} in it. Read what is there and confirm the removal against it.`,
      )
    }
    if (expect !== held.stateId) {
      throw new Error(
        `${target} changed since you looked — it now has ${said(held)}. Check again before removing it.`,
      )
    }
    return held
  }
  const assertRetained = async (): Promise<void> => {
    const blocked = await worktreeRemovalBlock(root, target, stateDir)
    if (blocked) throw new Error(blocked)
  }
  const assertClean = async (): Promise<void> => {
    const pending = force ? null : await changes(target).catch(() => null)
    if (pending && (pending.modified > 0 || pending.untracked > 0)) throw new WorktreeDirtyError(target, pending)
  }

  if (entry.managed && !entry.prunable) {
    const removeFolder = await prepareRemoval(worktrees.find(tree => tree.isMain)?.path ?? root, target)
    // Asked once where it stands, so that a refusal moves nothing, and again as the last look.
    const lookWhole = async (at: Checkout): Promise<void> => {
      const held = await look(at)
      // The yes to the commits covers no more than them.
      await assertGitWouldRemove(target, at, { force: force && held.changeCount > 0, commits: force, ...(partlyInGit === undefined ? {} : { partlyInGit }) })
      await assertRetained()
      await assertHead(entry, at)
    }
    const here = await worktreeEntryOf(target)
    await look(here)
    await assertClean()
    await lookWhole(here)
    await removeFolder(lookWhole, () => {
      assertUnused?.(target)
      assertWorktreeInPlace(path, target)
    })
    return { branch: entry.branch }
  }

  // A folder of the person's own is not renamed, so the files are looked at last, and Git looks once more itself.
  await assertRetained()
  // The yes to the commits covers no more than them here either.
  let discard = false
  if (!entry.prunable) {
    await assertNoOtherDisk(target)
    await assertClean()
    const here = await worktreeEntryOf(target)
    // Git looks at the rest itself, but it calls these clean. Comparing them can take long, so it is not the last look.
    const partly = await partlyInGitAt(here)
    if (partly && partly.id !== partlyInGit) throw new WorktreePartlyInGitError(partly.files)
    discard = (await look(null)).changeCount > 0 && force
    if (!discard && await holdsSubmodules(here)) {
      throw new Error(`The worktree at ${target} contains submodules, so nothing was deleted. To delete it all the same, run git worktree remove --force in a terminal.`)
    }
    await assertHead(entry, here)
  } else if ((await look(null)).changeCount > 0 && !force) throw new Error(`Only Git’s record of ${target} has files that were staged there. Confirm the removal against them.`)
  assertUnused?.(target)
  assertWorktreeInPlace(path, target)
  try {
    // Nor can what is cut off be finished, so Git is given all the time it needs: killed, it leaves half.
    await whileRemoving(target, () => personGit(root, ['worktree', 'remove', ...(discard ? ['--force'] : []), target], 0))
  } catch (error) {
    fail('Could not remove the worktree', error)
  }
  // Some git versions leave the emptied directory behind; nothing of value
  // is in it by now, and leaving it would make the folder look still-there.
  await rm(target, { recursive: true, force: true }).catch(() => {})
  return { branch: entry.branch }
}

// ------------------------------------------------------------------- prune

/** Removes the checked records individually. A missing folder can still have a valuable HEAD. */
export const prune = async (root: string, stateDir: string): Promise<{ summary: string; removed: string[]; warning?: string }> =>
  withGitMutation(await repositoryRoot(root) ?? root, () => pruneInRepository(root, stateDir))

const pruneInRepository = async (root: string, stateDir: string): Promise<{ summary: string; removed: string[]; warning?: string }> => {
  const records = await readGitWorktreeList(root).catch(error => fail('Could not check stale worktrees', error))
  const stale = records.filter(record => record.prunable && !record.locked)
  const lost = await unretainedWorktreeHeads(root, stale, records.filter(record => !record.prunable), stateDir)
    .catch(error => fail('Could not check stale worktree commits', error))
  const removed: string[] = []
  const kept: string[] = []

  for (const { path, head } of stale) {
    if (head && lost.has(head)) {
      kept.push(`Kept ${path}. To save its commits, search History by commit ID for ${head} and choose Create branch here…`)
      continue
    }
    try {
      const folderExists = await lstat(path).then(() => true, error => {
        if (isMissingWorkspaceFileError(error)) return false
        throw error
      })
      if (folderExists) {
        kept.push(`Kept ${path} because its folder exists.`)
        continue
      }
      // The same that Restore and Clear stop for. Nobody has said yes to it here, and Remove asks.
      const { own, unread } = await ownInRecord(root, path)
      if (own.length || unread !== undefined) {
        kept.push(`Kept ${path}, because ${own.length ? onlyInRecord(own, 'it') : unread}. To drop it all the same, choose Remove… for it.`)
        continue
      }
      await personGit(root, ['worktree', 'remove', '--', path], SLOW)
      removed.push(basename(path))
    } catch (error) {
      kept.push(`Could not prune ${path}. ${gitReason(error)}`)
    }
  }
  const summary = removed.length > 0
    ? `Pruned ${removed.length} stale worktree record${removed.length === 1 ? '' : 's'}: ${removed.join(', ')}.`
    : stale.length > 0 ? 'No stale worktree records were pruned.' : 'Nothing to prune — every worktree is where git left it.'
  return {
    summary, removed, ...(kept.length > 0 ? { warning: kept.join('\n') } : {}),
  }
}

// -------------------------------------------------------------------- lock

/**
 * Locks a worktree against pruning, or unlocks it. The reason is git's own
 * field and comes back on the listing, so a checkout on a removable drive
 * can say why it is pinned.
 */
export const setLock = async (
  root: string,
  path: string,
  locked: boolean,
  reason: string | undefined,
  stateDir: string,
): Promise<void> => {
  const entry = await find(await list(root, stateDir), path)
  if (!entry) throw new Error(`${path} is not a worktree of this repository.`)
  if (entry.isMain) throw new Error('The main checkout is never pruned, so it cannot be locked.')
  const target = await canonical(entry.path)
  const said = reason?.trim()
  try {
    await personGit(
      root,
      locked
        ? ['worktree', 'lock', ...(said && said.length > 0 ? ['--reason', said] : []), target]
        : ['worktree', 'unlock', target],
    )
  } catch (error) {
    fail(locked ? 'Could not lock the worktree' : 'Could not unlock the worktree', error)
  }
}

// -------------------------------------------------------------------- move

/**
 * Moves a worktree's directory, keeping git's record of it correct — which
 * is the whole reason this is a git verb and not a rename in Finder. The
 * destination obeys the same "beside the repository" rule an added one does.
 */
export const move = async (
  root: string,
  from: string,
  to: string,
  stateDir: string,
): Promise<{ path: string }> => {
  const worktrees = await list(root, stateDir)
  const entry = await find(worktrees, from)
  if (!entry) throw new Error(`${from} is not a worktree of this repository.`)
  if (entry.isMain) throw new Error('The main checkout is not moved with git worktree move.')
  const target = await destination(worktrees, to)
  if (!samePath(await canonicalDestination(target), target)) {
    throw new Error(`${target} moved while it was being checked; nothing was moved.`)
  }
  try {
    await personGit(root, ['worktree', 'move', await canonical(entry.path), target], SLOW)
  } catch (error) {
    fail('Could not move the worktree', error)
  }
  return { path: target }
}

/**
 * Marks each checkout something open already stands on, by real path. A
 * folder inside a listed checkout stands on its own checkout only, the
 * nearest one that holds it: linked worktrees kept beneath the main checkout
 * (`/repo/.worktrees/a`) do not make `/repo` open (#2594). A folder that no
 * listed checkout holds, such as a parent of several, stands on every
 * checkout inside it. Containment follows the platform's own path rules
 * (`\` on Windows), never a hard-coded separator.
 */
// One resolution per path stays in flight until it settles: a timed-out
// `realpath` cannot be cancelled, so asking again on a stalled mount would pile
// up work on libuv's fixed pool of fs workers.
const resolving = new Map<string, Promise<string | null>>()

export const markOpen = async (
  listed: readonly GitWorktree[],
  openRoots: readonly string[],
  realPath: (path: string) => Promise<string>,
  within: (root: string, path: string) => boolean = isWithinPath,
  limitMs = 2_000,
): Promise<GitWorktree[]> => {
  // Remembered folders include ones on a mount that may never answer: one
  // that does not within the limit is simply not counted as open.
  const bounded = async (path: string): Promise<string | null> => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), limitMs)
    })
    // An answer still outstanding from an earlier read is shared, with this
    // read's own limit: nothing new is started on a mount that never answers.
    let pending = resolving.get(path)
    if (!pending) {
      const started = realPath(path).catch(() => null)
      pending = started
      resolving.set(path, started)
      void started.finally(() => { if (resolving.get(path) === started) resolving.delete(path) })
    }
    try {
      return await Promise.race([pending, late])
    } finally {
      clearTimeout(timer)
    }
  }
  const opened = (await Promise.all(openRoots.map(bounded))).filter((path): path is string => path !== null)
  const reals = await Promise.all(listed.map(async (entry) => (await bounded(entry.path)) ?? entry.path))
  const open = new Set<number>()
  for (const path of opened) {
    // The deepest listed checkout holding the folder: one holding another
    // checkout that holds the folder is not the folder's own.
    let own = -1
    reals.forEach((real, index) => {
      if (within(real, path) && (own < 0 || within(reals[own]!, real))) own = index
    })
    if (own >= 0) open.add(own)
    else reals.forEach((real, index) => { if (within(path, real)) open.add(index) })
  }
  return listed.map((entry, index) => ({ ...entry, open: open.has(index) }))
}
